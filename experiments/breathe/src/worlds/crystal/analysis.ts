/**
 * CPU analysis of the read-back state (every ~0.5 s) and the sound logic.
 * Pure TS: the harness runs exactly this code.
 *
 * out[i*4+3] = cls·16 + bonds + speedFrac (cls: CLS in params.ts, bonds = solid-like
 * q6 bonds 0..12, speedFrac = min(v²/V2_SCALE, 0.99)).
 */
import type { SonicEvent } from '../../audio/types.js';
import type { BreathPhase } from '../../breath/types.js';
import { CENTER_Y, SIGMA_M, V2_SCALE } from './params.js';

export interface CrystalStats {
  solid: number;
  largest: number;
  /** Centroid of the largest cluster, reduced units. */
  cx: number; cy: number; cz: number;
  /** Mean v²/3 over all atoms (kinetic temperature). */
  kinT: number;
  /** Atoms with < 2 bonds and v² above 2·3·T_floor: the visible "hot gas". */
  hot: number;
  /** Index of one hot atom (or -1), for a collide position. */
  hotIdx: number;
  /** RMS radius of all atoms (reduced). */
  rg: number;
  /** Class counts (CLS order: gas, liquid, other solid, fcc, hcp). */
  cls: Int32Array;
}

const LINK = 1.45; // σ: two solid atoms closer than this are in the same cluster
const G = 28, ORG = -20.3, CS = 1.45;

export class Analyzer {
  private readonly parent: Int32Array;
  private readonly size: Int32Array;
  private readonly sx: Float64Array; private readonly sy: Float64Array; private readonly sz: Float64Array;
  private readonly solidIdx: Int32Array;
  private readonly head = new Int32Array(G * G * G);
  private readonly next: Int32Array;
  readonly stats: CrystalStats = { solid: 0, largest: 0, cx: 0, cy: 0, cz: 0, kinT: 0, hot: 0, hotIdx: -1, rg: 0, cls: new Int32Array(5) };

  constructor(n: number) {
    this.parent = new Int32Array(n);
    this.size = new Int32Array(n);
    this.sx = new Float64Array(n); this.sy = new Float64Array(n); this.sz = new Float64Array(n);
    this.solidIdx = new Int32Array(n);
    this.next = new Int32Array(n);
  }

  private find(a: number): number {
    const p = this.parent;
    while (p[a] !== a) { p[a] = p[p[a]]; a = p[a]; }
    return a;
  }

  private cell(x: number): number {
    const c = Math.floor((x - ORG) / CS);
    return c < 0 ? 0 : c >= G ? G - 1 : c;
  }

  analyse(out: Float32Array, n: number, rnd: () => number): CrystalStats {
    const st = this.stats;
    let ns = 0, v2sum = 0, hot = 0, r2sum = 0;
    st.hotIdx = -1;
    st.cls.fill(0);
    this.head.fill(-1);
    for (let i = 0; i < n; i++) {
      const o = i * 4, w = out[o + 3];
      const cls = Math.floor(w / 16), rem = w - cls * 16;
      const bonds = Math.floor(rem), v2 = (rem - bonds) * V2_SCALE;
      st.cls[cls]++;
      v2sum += v2;
      r2sum += out[o] * out[o] + out[o + 1] * out[o + 1] + out[o + 2] * out[o + 2];
      if (bonds < 2 && v2 > 2.2) {
        hot++;
        if (rnd() * hot < 1) st.hotIdx = i; // reservoir sample
      }
      if (cls >= 2) {
        const k = ns++;
        this.solidIdx[k] = i;
        this.parent[k] = k; this.size[k] = 1;
        const id = this.cell(out[o]) + G * (this.cell(out[o + 1]) + G * this.cell(out[o + 2]));
        this.next[k] = this.head[id];
        this.head[id] = k;
      }
    }
    const L2 = LINK * LINK;
    for (let a = 0; a < ns; a++) {
      const ia = this.solidIdx[a] * 4;
      const x = out[ia], y = out[ia + 1], z = out[ia + 2];
      const cx = this.cell(x), cy = this.cell(y), cz = this.cell(z);
      for (let oz = -1; oz <= 1; oz++) for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const X = cx + ox, Y = cy + oy, Z = cz + oz;
        if (X < 0 || Y < 0 || Z < 0 || X >= G || Y >= G || Z >= G) continue;
        for (let b = this.head[X + G * (Y + G * Z)]; b >= 0; b = this.next[b]) {
          if (b <= a) continue;
          const ib = this.solidIdx[b] * 4;
          const dx = x - out[ib], dy = y - out[ib + 1], dz = z - out[ib + 2];
          if (dx * dx + dy * dy + dz * dz < L2) {
            const ra = this.find(a), rb = this.find(b);
            if (ra !== rb) {
              if (this.size[ra] < this.size[rb]) { this.parent[ra] = rb; this.size[rb] += this.size[ra]; }
              else { this.parent[rb] = ra; this.size[ra] += this.size[rb]; }
            }
          }
        }
      }
    }
    let best = -1, bestSize = 0;
    this.sx.fill(0, 0, ns); this.sy.fill(0, 0, ns); this.sz.fill(0, 0, ns);
    for (let a = 0; a < ns; a++) {
      const r = this.find(a), ia = this.solidIdx[a] * 4;
      this.sx[r] += out[ia]; this.sy[r] += out[ia + 1]; this.sz[r] += out[ia + 2];
      if (r === a && this.size[a] > bestSize) { bestSize = this.size[a]; best = a; }
    }
    st.solid = ns;
    st.largest = bestSize;
    if (best >= 0) { st.cx = this.sx[best] / bestSize; st.cy = this.sy[best] / bestSize; st.cz = this.sz[best] / bestSize; }
    else { st.cx = 0; st.cy = 0; st.cz = 0; }
    st.kinT = v2sum / Math.max(n, 1) / 3;
    st.hot = hot;
    st.rg = Math.sqrt(r2sum / Math.max(n, 1));
    return st;
  }
}

/** Reduced -> sky-frame metres. */
export function toSky(x: number, y: number, z: number, o: { x: number; y: number; z: number }) {
  o.x = x * SIGMA_M; o.y = CENTER_Y + y * SIGMA_M; o.z = z * SIGMA_M;
  return o;
}

const NUCLEUS = 25;
const GROW_FACTOR = 1.3;

/**
 * Turns successive stats into sonic events:
 *  - nucleate: the largest solid cluster first exceeds NUCLEUS atoms (re-arms below 10)
 *  - grow: it passes the next ×1.3 size level (one level of hysteresis), bigger = lower degree
 *  - melt: during an inhale the solid count drops ≥ 8 % below the last exhale's peak (once per inhale)
 *  - collide: random plucks at a hot gas atom, probability ∝ hot-gas fraction
 */
export class SoundLogic {
  private nucleated = false;
  private level = -1;
  private peakSolid = 0;
  private meltFired = false;
  private lastPhase: BreathPhase = 'hold';
  private readonly ev: SonicEvent = { type: '', intensity: 0, position: { x: 0, y: 0, z: 0 }, degree: 0 };
  private prevHot = 0;
  private evapCool = 0;
  /** Increments on nucleate/grow: the world starts a "snap" light ripple along the bonds. */
  snaps = 0;
  counts: Record<string, number> = { nucleate: 0, grow: 0, melt: 0, collide: 0, evaporate: 0 };

  tick(st: CrystalStats, phase: BreathPhase, n: number, out: Float32Array, rnd: () => number, emit: (e: SonicEvent) => void): void {
    const ev = this.ev, pos = ev.position!;
    const L = st.largest;
    toSky(st.cx, st.cy, st.cz, pos);
    if (!this.nucleated && L >= NUCLEUS) {
      this.nucleated = true;
      this.level = 0;
      this.fire('nucleate', 0.7, 4, emit);
      this.snaps++;
    } else if (this.nucleated && L < 10) {
      this.nucleated = false;
      this.level = -1;
    }
    if (this.nucleated) {
      const lv = Math.floor(Math.log(L / NUCLEUS) / Math.log(GROW_FACTOR));
      if (lv > this.level) {
        this.level = lv;
        const frac = Math.min(L / n, 1);
        this.fire('grow', 0.35 + 0.5 * frac, Math.max(0, 9 - Math.round(lv * 0.6)), emit);
        this.snaps++;
      } else if (lv < this.level - 1) {
        this.level = lv + 1;
      }
    }
    // Melt, against the peak of the preceding exhale/hold.
    if (phase !== this.lastPhase) {
      if (phase === 'exhale') { this.peakSolid = st.solid; this.meltFired = false; }
      this.lastPhase = phase;
    }
    if (phase !== 'inhale') this.peakSolid = Math.max(this.peakSolid, st.solid);
    else if (!this.meltFired && this.peakSolid > 40 && st.solid < this.peakSolid * 0.92) {
      this.meltFired = true;
      const loss = 1 - st.solid / this.peakSolid;
      this.fire('melt', Math.min(0.3 + loss * 4, 1), 2, emit);
    }
    // Evaporate: a burst of new gas atoms (top of an inhale).
    this.evapCool -= 0.5;
    if (st.hot - this.prevHot > 0.025 * n && this.evapCool <= 0) {
      this.evapCool = 3;
      pos.x = 0; pos.y = CENTER_Y + 0.4; pos.z = 0;
      this.fire('evaporate', Math.min(0.3 + ((st.hot - this.prevHot) / n) * 8, 1), 3, emit);
    }
    this.prevHot = st.hot;
    // Collide: gas plucks.
    const hotFrac = st.hot / Math.max(n, 1);
    if (st.hotIdx >= 0 && rnd() < Math.min(hotFrac * 1.5, 0.4)) {
      const o = st.hotIdx * 4;
      toSky(out[o], out[o + 1], out[o + 2], pos);
      this.fire('collide', Math.min(0.3 + hotFrac * 2, 0.9), Math.floor(rnd() * 5), emit);
    }
  }

  private fire(type: string, intensity: number, degree: number, emit: (e: SonicEvent) => void): void {
    this.ev.type = type;
    this.ev.intensity = intensity;
    this.ev.degree = degree;
    this.counts[type]++;
    emit(this.ev);
  }
}
