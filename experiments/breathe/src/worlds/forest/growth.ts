/**
 * Fractal Forest growth: pure TS (no three.js), so tools/forest-check.ts can run it in Node.
 *
 * Each tree slot owns a contiguous block of CAP segments. A whole tree is generated at
 * sprout time (breadth-first, so a full block trims the deepest level evenly) and written
 * into the shared typed arrays that the renderer uploads once. After that a tree is driven
 * by four scalars per slot (growth age, bloom, dissolve start, max depth), which go to the
 * shaders as uniforms: segment i is grown by clamp((age - birth_i) / dur_i, 0, 1).
 * Growth age only advances while inhaling.
 */

export const SLOTS = 6;
export const CAP = 1024; // segments per slot
export const N_SEG = SLOTS * CAP;
export const MAX_DEPTH = 9; // depth levels 0..9
export const ROOT_Y = -1.2;

export const enum Stage { Empty = 0, Grow = 1, Bloom = 2, Dissolve = 3 }
export const STAGE_NAMES = ['empty', 'grow', 'bloom', 'dissolve'];

/** Tunables (seconds / breaths). */
export const P = {
  breathsToGrow: 10, // full inhales (level swing ~1) for one tree
  restGrowth: 0.025, // level-units per second of slow growth outside inhales (never static)
  bloomWait: 12, // s: a finished tree waits at most this long for the top of an inhale to bloom
  bloomTime: 14,
  dissolveDelayPerDepth: 1.0, // tips go first, the trunk last
  dissolveJitter: 1.5,
  moteLife: 10, // a mote is gone 10 s after its segment dissolves
  restMin: 3,
  restMax: 8,
  splitEmitInterval: 0.35, // s between batched 'split' notes (world-wide)
};

export interface ForestAudio {
  emit(e: { type: string; intensity: number; position?: { x: number; y: number; z: number }; degree?: number }): void;
}

export interface BreathIn {
  level: number;
  phase: 'inhale' | 'exhale' | 'hold';
  depth: number;
}

export class ForestSim {
  // Per-segment render data (shared with the GPU attributes).
  readonly aStart = new Float32Array(N_SEG * 3);
  readonly aVec = new Float32Array(N_SEG * 3);
  /** depth, birthAge, durAge, slot */
  readonly aInfo = new Float32Array(N_SEG * 4);
  /** r0, r1, rand, terminal */
  readonly aRad = new Float32Array(N_SEG * 4);

  // Per-slot state.
  readonly stage = new Uint8Array(SLOTS);
  readonly age = new Float32Array(SLOTS);
  readonly maxAge = new Float32Array(SLOTS);
  readonly bloom = new Float32Array(SLOTS);
  readonly dissolveT0 = new Float32Array(SLOTS).fill(1e6);
  readonly treeDepth = new Float32Array(SLOTS);
  readonly count = new Uint16Array(SLOTS);
  readonly angle = new Float32Array(SLOTS);
  readonly top = new Float32Array(SLOTS * 3);
  /** Tree axis per slot: root x, y, z and trunk slope (dx/dy, dz/dy). */
  readonly root = new Float32Array(SLOTS * 3);
  readonly slope = new Float32Array(SLOTS * 2);
  private prevPhase = 'hold';
  private readonly stageT = new Float32Array(SLOTS); // time when stage began / rest end
  private readonly dissolveDur = new Float32Array(SLOTS);
  private readonly dissolveNotes = new Uint8Array(SLOTS);
  private readonly splitOrder = new Uint16Array(N_SEG); // per slot, local indices sorted by split age
  private readonly splitAge = new Float32Array(N_SEG); // per global index: age when it splits (or 1e9)
  private readonly splitN = new Uint16Array(SLOTS);
  private readonly splitPtr = new Uint16Array(SLOTS);
  private readonly pendCount = new Uint16Array(SLOTS);
  private readonly pendDepth = new Uint8Array(SLOTS);
  private readonly pendPos = new Float32Array(SLOTS * 3);
  private readonly nChildren = new Uint8Array(CAP);
  private splitTimer = 0;
  private prevLevel = 0.5;
  private seedCounter = 1;
  private readonly restRnd: () => number;

  /** Bitmask of slots whose segment block changed; the renderer uploads and clears it. */
  dirty = 0;
  // Observables for the drone and the harness.
  growthRate = 0; // canopy fraction per second, smoothed
  splitsTotal = 0;
  eventsTotal = 0;
  capacityScale = 1;

  constructor(private readonly rngFactory: (seed: number) => () => number, private readonly audio: ForestAudio, seed = 4) {
    this.seedCounter = seed * 1000 + 1;
    this.restRnd = rngFactory(seed * 77 + 5);
    for (let s = 0; s < SLOTS; s++) this.clearSlot(s);
  }

  /** Staggered start: one tree already blooming, others part-grown, one still a seed. */
  start(t: number): void {
    const fr = [1, 0.75, 0.5, 0.28, 0.06, -1];
    for (let s = 0; s < SLOTS; s++) {
      const a = (s / SLOTS) * Math.PI * 2 + 0.3;
      if (fr[s] < 0) { this.stage[s] = Stage.Empty; this.stageT[s] = t + 18; this.angle[s] = a; continue; }
      this.sprout(s, a, t);
      this.age[s] = fr[s] * this.maxAge[s];
      this.skipSplits(s);
      if (fr[s] >= 1) { this.stage[s] = Stage.Bloom; this.stageT[s] = t - P.bloomTime + 9; this.bloom[s] = 1; }
    }
  }

  private clearSlot(s: number): void {
    const base = s * CAP;
    this.aInfo.fill(0, base * 4, (base + CAP) * 4);
    for (let i = base; i < base + CAP; i++) { this.aInfo[i * 4 + 1] = 1e9; this.aInfo[i * 4 + 2] = 1; this.aInfo[i * 4 + 3] = s; }
    this.aStart.fill(0, base * 3, (base + CAP) * 3);
    this.aVec.fill(0, base * 3, (base + CAP) * 3);
    this.aRad.fill(0, base * 4, (base + CAP) * 4);
    this.count[s] = 0;
    this.dirty |= 1 << s;
  }

  /** Pick a ring angle away from the other living trees. */
  private freeAngle(s: number, rnd: () => number): number {
    let best = 0, bestD = -1;
    for (let k = 0; k < 16; k++) {
      const a = rnd() * Math.PI * 2;
      let dmin = 9;
      for (let o = 0; o < SLOTS; o++) {
        if (o === s || this.stage[o] === Stage.Empty) continue;
        let d = Math.abs(a - this.angle[o]) % (Math.PI * 2);
        if (d > Math.PI) d = Math.PI * 2 - d;
        if (d < dmin) dmin = d;
      }
      if (dmin > bestD) { bestD = dmin; best = a; }
    }
    return best;
  }

  /** Generate a whole tree into slot s (breadth-first). */
  sprout(s: number, ang: number, t: number): void {
    this.clearSlot(s);
    const rnd = this.rngFactory(this.seedCounter++);
    const cap = Math.max(256, Math.floor(CAP * Math.min(1, this.capacityScale)));
    const base = s * CAP;
    const S = this.aStart, V = this.aVec, I = this.aInfo, R = this.aRad;
    this.angle[s] = ang;
    const ringR = 2.6 + rnd() * 1.2;
    const rx = Math.cos(ang) * ringR, rz = Math.sin(ang) * ringR, ry = ROOT_Y + (rnd() - 0.5) * 0.3;
    const lean = 0.22 + rnd() * 0.15;
    let dx = -Math.cos(ang) * lean + (rnd() - 0.5) * 0.1, dy = 1, dz = -Math.sin(ang) * lean + (rnd() - 0.5) * 0.1;
    let n = Math.hypot(dx, dy, dz); dx /= n; dy /= n; dz /= n;
    this.root[s * 3] = rx; this.root[s * 3 + 1] = ry; this.root[s * 3 + 2] = rz;
    this.slope[s * 2] = dx / dy; this.slope[s * 2 + 1] = dz / dy;
    const L0 = 1.3 + rnd() * 0.4;
    const R0 = 0.05 + rnd() * 0.02;
    const spreadMin = (24 + rnd() * 6) * Math.PI / 180, spreadMax = spreadMin + (8 + rnd() * 6) * Math.PI / 180;
    const ratio = 0.68 + rnd() * 0.06;
    const rad = (d: number) => R0 * Math.pow(0.7, d) + 0.004;

    // trunk
    S[base * 3] = rx; S[base * 3 + 1] = ry; S[base * 3 + 2] = rz;
    V[base * 3] = dx * L0; V[base * 3 + 1] = dy * L0; V[base * 3 + 2] = dz * L0;
    I[base * 4] = 0; I[base * 4 + 1] = 0; I[base * 4 + 2] = L0; I[base * 4 + 3] = s;
    R[base * 4] = rad(0); R[base * 4 + 1] = rad(1); R[base * 4 + 2] = rnd(); R[base * 4 + 3] = 0;
    let cnt = 1, maxD = 0;
    this.nChildren.fill(0);

    for (let i = 0; i < cnt; i++) {
      const g = base + i;
      const d = I[g * 4];
      if (d >= MAX_DEPTH) continue;
      if (d >= 4 && rnd() < 0.1) continue; // a little pruning keeps the crown irregular
      const k = rnd() < 0.1 ? 3 : 2;
      if (cnt + k > cap) break;
      const L = Math.hypot(V[g * 3], V[g * 3 + 1], V[g * 3 + 2]);
      const ux = V[g * 3] / L, uy = V[g * 3 + 1] / L, uz = V[g * 3 + 2] / L;
      const ex0 = S[g * 3] + V[g * 3], ey0 = S[g * 3 + 1] + V[g * 3 + 1], ez0 = S[g * 3 + 2] + V[g * 3 + 2];
      // perpendicular basis e1, e2
      let ax = 0, ay = 1, az = 0;
      if (Math.abs(uy) > 0.9) { ax = 1; ay = 0; }
      let e1x = uy * az - uz * ay, e1y = uz * ax - ux * az, e1z = ux * ay - uy * ax;
      n = Math.hypot(e1x, e1y, e1z); e1x /= n; e1y /= n; e1z /= n;
      const e2x = uy * e1z - uz * e1y, e2y = uz * e1x - ux * e1z, e2z = ux * e1y - uy * e1x;
      const phi0 = rnd() * Math.PI * 2;
      const birth = I[g * 4 + 1] + I[g * 4 + 2];
      for (let j = 0; j < k; j++) {
        const phi = phi0 + (j * Math.PI * 2) / k + (rnd() - 0.5) * 0.5;
        const th = spreadMin + rnd() * (spreadMax - spreadMin);
        const ct = Math.cos(th), st = Math.sin(th), cp = Math.cos(phi), sp = Math.sin(phi);
        let cx = ux * ct + (e1x * cp + e2x * sp) * st;
        let cy = uy * ct + (e1y * cp + e2y * sp) * st;
        let cz = uz * ct + (e1z * cp + e2z * sp) * st;
        // tropism: up, and towards a point high above the viewer so the canopy closes over
        let tx = -ex0, ty = 4.8 - ey0, tz = -ez0;
        n = Math.hypot(tx, ty, tz) + 1e-6;
        cx += 0.12 * tx / n; cy += 0.12 * ty / n + 0.06; cz += 0.12 * tz / n;
        if (cy < -0.1) cy = -0.1;
        // keep away from the viewer's face: no branch ends within 1.6 m of the eyes
        n = Math.hypot(cx, cy, cz); cx /= n; cy /= n; cz /= n;
        const Lc = L * (ratio + (rnd() - 0.5) * 0.16);
        const fx = ex0 + cx * Lc, fy = ey0 + cy * Lc, fz = ez0 + cz * Lc;
        if (fx * fx + fy * fy + fz * fz < 1.6 * 1.6) { cx = ex0; cy = Math.max(ey0, 0.5) + 1; cz = ez0; n = Math.hypot(cx, cy, cz); cx /= n; cy /= n; cz /= n; }
        const c = base + cnt;
        const dc = d + 1;
        S[c * 3] = ex0; S[c * 3 + 1] = ey0; S[c * 3 + 2] = ez0;
        V[c * 3] = cx * Lc; V[c * 3 + 1] = cy * Lc; V[c * 3 + 2] = cz * Lc;
        I[c * 4] = dc; I[c * 4 + 1] = birth; I[c * 4 + 2] = Lc * (1 + 0.12 * dc); I[c * 4 + 3] = s;
        R[c * 4] = rad(dc); R[c * 4 + 1] = rad(dc + 1); R[c * 4 + 2] = rnd(); R[c * 4 + 3] = 0;
        if (dc > maxD) maxD = dc;
        cnt++;
      }
      this.nChildren[i] = k;
    }

    // terminals, split list, max age, top
    let maxAge = 0, tx = 0, ty = 0, tz = 0, nt = 0, ns = 0;
    for (let i = 0; i < cnt; i++) {
      const g = base + i;
      const end = I[g * 4 + 1] + I[g * 4 + 2];
      if (end > maxAge) maxAge = end;
      if (this.nChildren[i] === 0) {
        R[g * 4 + 3] = 1;
        R[g * 4 + 1] = R[g * 4] * 0.55;
        this.splitAge[g] = 1e9;
        tx += S[g * 3] + V[g * 3]; ty += S[g * 3 + 1] + V[g * 3 + 1]; tz += S[g * 3 + 2] + V[g * 3 + 2]; nt++;
      } else {
        this.splitAge[g] = end;
        this.splitOrder[base + ns++] = i;
      }
    }
    const sa = this.splitAge;
    this.splitOrder.subarray(base, base + ns).sort((a, b) => sa[base + a] - sa[base + b]);
    this.splitN[s] = ns;
    this.splitPtr[s] = 0;
    this.count[s] = cnt;
    this.maxAge[s] = maxAge;
    this.treeDepth[s] = maxD;
    this.top[s * 3] = tx / nt; this.top[s * 3 + 1] = ty / nt; this.top[s * 3 + 2] = tz / nt;
    this.age[s] = 0;
    this.bloom[s] = 0;
    this.dissolveT0[s] = 1e6;
    this.stage[s] = Stage.Grow;
    this.stageT[s] = 1e9; // set to the completion time once fully grown
    this.pendCount[s] = 0;
    this.pendDepth[s] = 0;
    // last mote gone: max delay + jitter + mote life
    this.dissolveDur[s] = maxD * P.dissolveDelayPerDepth + P.dissolveJitter + P.moteLife;
    this.dirty |= 1 << s;
  }

  private skipSplits(s: number): void {
    const base = s * CAP;
    while (this.splitPtr[s] < this.splitN[s] && this.splitAge[base + this.splitOrder[base + this.splitPtr[s]]] <= this.age[s]) this.splitPtr[s]++;
  }

  update(dt: number, t: number, b: BreathIn): void {
    // Growth drive: positive level change during an inhale, scaled by breath depth.
    let rise = b.level - this.prevLevel;
    this.prevLevel = b.level;
    if (b.phase !== 'inhale' || rise < 0) rise = 0;
    const dn = b.depth > 0 ? Math.min(b.depth / 12, 1.5) : 0.6;
    const drive = rise * (0.6 + 0.7 * dn) + (b.phase === 'inhale' ? 0 : P.restGrowth * dt);
    // top of an inhale: the moment finished trees burst into bloom
    const topOfBreath = this.prevPhase === 'inhale' && b.phase !== 'inhale';
    this.prevPhase = b.phase;
    let canopyRate = 0;

    for (let s = 0; s < SLOTS; s++) {
      const st = this.stage[s];
      if (st === Stage.Empty) {
        if (t >= this.stageT[s]) this.sprout(s, this.freeAngle(s, this.rngFactory(this.seedCounter * 7 + s)), t);
        continue;
      }
      if (st === Stage.Grow) {
        const dA = drive * this.maxAge[s] / P.breathsToGrow;
        this.age[s] = Math.min(this.age[s] + dA, this.maxAge[s]);
        canopyRate += dA / this.maxAge[s];
        this.collectSplits(s);
        if (this.age[s] >= this.maxAge[s]) this.stageT[s] = Math.min(this.stageT[s], t);
        if (this.age[s] >= this.maxAge[s] && (topOfBreath || t - this.stageT[s] > P.bloomWait)) {
          this.stage[s] = Stage.Bloom; this.stageT[s] = t;
          const k = s * 3;
          this.audio.emit({ type: 'bloom', intensity: 0.7, degree: [0, 3, 4, 1, 5, 2][s], position: { x: this.top[k], y: this.top[k + 1], z: this.top[k + 2] } });
          this.eventsTotal++;
        }
      } else if (st === Stage.Bloom) {
        this.bloom[s] = Math.min(1, this.bloom[s] + dt / 4);
        if (t - this.stageT[s] >= P.bloomTime) {
          this.stage[s] = Stage.Dissolve; this.stageT[s] = t; this.dissolveT0[s] = t; this.dissolveNotes[s] = 0;
        }
      } else if (st === Stage.Dissolve) {
        const el = t - this.stageT[s];
        // descending shimmer: four notes, 1.3 s apart
        const nd = this.dissolveNotes[s];
        if (nd < 4 && el >= nd * 1.3) {
          const k = s * 3;
          this.audio.emit({ type: 'dissolve', intensity: 0.55 - nd * 0.1, degree: 9 - nd * 2, position: { x: this.top[k], y: this.top[k + 1] + nd * 0.3, z: this.top[k + 2] } });
          this.eventsTotal++;
          this.dissolveNotes[s] = nd + 1;
        }
        if (el >= this.dissolveDur[s]) {
          this.clearSlot(s);
          this.stage[s] = Stage.Empty;
          this.dissolveT0[s] = 1e6;
          this.bloom[s] = 0;
          this.age[s] = 0;
          this.stageT[s] = t + P.restMin + this.restRnd() * (P.restMax - P.restMin);
        }
      }
    }
    const k = 1 - Math.exp(-dt / 2);
    this.growthRate += ((dt > 0 ? canopyRate / dt : 0) - this.growthRate) * k;

    // Batched split notes: every interval, the tree with the most pending splits sings once.
    this.splitTimer += dt;
    if (this.splitTimer >= (b.phase === 'inhale' ? P.splitEmitInterval : 1.5)) { // exhale: sparse notes
      let best = -1, bestN = 0;
      for (let s = 0; s < SLOTS; s++) if (this.pendCount[s] > bestN) { bestN = this.pendCount[s]; best = s; }
      if (best >= 0) {
        this.splitTimer = 0;
        const p = best * 3;
        this.audio.emit({
          type: 'split', intensity: Math.min(1, 0.35 + 0.15 * Math.log2(1 + bestN)), degree: this.pendDepth[best],
          position: { x: this.pendPos[p], y: this.pendPos[p + 1], z: this.pendPos[p + 2] },
        });
        this.eventsTotal++;
        this.pendCount[best] = 0; this.pendDepth[best] = 0;
      }
    }
  }

  private collectSplits(s: number): void {
    const base = s * CAP;
    const a = this.age[s];
    while (this.splitPtr[s] < this.splitN[s]) {
      const g = base + this.splitOrder[base + this.splitPtr[s]];
      if (this.splitAge[g] > a) break;
      this.splitPtr[s]++;
      this.splitsTotal++;
      this.pendCount[s]++;
      const d = this.aInfo[g * 4];
      if (d >= this.pendDepth[s]) {
        this.pendDepth[s] = d;
        this.pendPos[s * 3] = this.aStart[g * 3] + this.aVec[g * 3];
        this.pendPos[s * 3 + 1] = this.aStart[g * 3 + 1] + this.aVec[g * 3 + 1];
        this.pendPos[s * 3 + 2] = this.aStart[g * 3 + 2] + this.aVec[g * 3 + 2];
      }
    }
  }

  /** 0..1: how much canopy is up (drone brightness). */
  canopy(t: number): number {
    let c = 0;
    for (let s = 0; s < SLOTS; s++) {
      const st = this.stage[s];
      if (st === Stage.Grow) c += this.age[s] / this.maxAge[s];
      else if (st === Stage.Bloom) c += 1;
      else if (st === Stage.Dissolve) c += Math.max(0, 1 - (t - this.stageT[s]) / this.dissolveDur[s]);
    }
    return c / SLOTS;
  }

  liveSegments(): number {
    let n = 0;
    for (let s = 0; s < SLOTS; s++) n += this.count[s];
    return n;
  }
}
