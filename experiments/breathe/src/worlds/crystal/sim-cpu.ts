/**
 * CPU reference of the crystal LJ sim: the same equations as the WGSL in
 * gpu.ts. Used by the Node harness and as the no-WebGPU fallback (small N).
 *
 * One step (per atom i, from the state at the start of the step):
 *   f   = Σ_j LJ(r_ij) (r < 2.5, r² clamped ≥ 0.64)  − pull·x̂  − wallK·(r − R)₊·x̂
 *   T_i = tBase + heat · (coreHeat + (1 − coreHeat) · surf_i),
 *         surf_i = 1 − clamp((coord_i − 4)/6, 0, 1), coord from the previous step
 *   v   = c1 · (v + f dt) + sqrt((1 − c1²) T_i) · ξ,   c1 = exp(−γ dt);  |v| ≤ vmax
 *   x  += v dt
 */
import { q6Add } from './q6.js';
import { SIM, V2_SCALE } from './params.js';

/** CPU-only grid for building the Verlet list (cell ≥ list radius). */
const SKIN = 0.35;
const RL = SIM.rc + SKIN;
const CELL = RL;
const ORIGIN = -21;
const GRID = Math.ceil(42 / CELL);

export interface StepParams {
  tBase: number;
  heat: number;
  /** Optional, as in GpuStepParams (kick is per step here). */
  jitter?: number;
  lx?: number; ly?: number; lz?: number; lr?: number;
  lanceHeat?: number; lanceCool?: number; kick?: number;
}

export class CrystalCPU {
  readonly pos: Float32Array; // x, y, z, _
  readonly vel: Float32Array; // vx, vy, vz, coord
  /** Same layout as the GPU readback: x, y, z, bonds + min(v²/V2_SCALE, 0.99). */
  readonly out: Float32Array;
  private readonly f: Float64Array;
  private readonly coord: Float32Array;
  private readonly head = new Int32Array(GRID * GRID * GRID);
  private readonly next: Int32Array;
  private readonly q: Float64Array; // 13 normalised components per atom
  private readonly nb: Int32Array;
  private readonly acc = new Float64Array(13);
  private list = new Int32Array(0); // half pairs (i, j)
  private nPairs = 0;
  private readonly xRef: Float32Array;
  private spare = 0;
  private hasSpare = false;

  constructor(readonly n: number, private readonly rnd: () => number) {
    this.pos = new Float32Array(n * 4);
    this.vel = new Float32Array(n * 4);
    this.out = new Float32Array(n * 4);
    this.f = new Float64Array(n * 3);
    this.coord = new Float32Array(n);
    this.next = new Int32Array(n);
    this.q = new Float64Array(n * 13);
    this.nb = new Int32Array(n);
    this.xRef = new Float32Array(n * 3);
    this.list = new Int32Array(n * 160);
  }

  private needRebuild(): boolean {
    if (this.nPairs === 0) return true;
    const p = this.pos, x = this.xRef, lim = (SKIN / 2) * (SKIN / 2);
    for (let i = 0; i < this.n; i++) {
      const dx = p[i * 4] - x[i * 3], dy = p[i * 4 + 1] - x[i * 3 + 1], dz = p[i * 4 + 2] - x[i * 3 + 2];
      if (dx * dx + dy * dy + dz * dz > lim) return true;
    }
    return false;
  }

  private rebuild(): void {
    this.bin();
    this.nPairs = 0;
    this.pairs(RL * RL, (i, j) => {
      if (this.nPairs * 2 + 2 > this.list.length) {
        const nl = new Int32Array(this.list.length * 2);
        nl.set(this.list);
        this.list = nl;
      }
      this.list[this.nPairs * 2] = i;
      this.list[this.nPairs * 2 + 1] = j;
      this.nPairs++;
    });
    for (let i = 0; i < this.n; i++) {
      this.xRef[i * 3] = this.pos[i * 4]; this.xRef[i * 3 + 1] = this.pos[i * 4 + 1]; this.xRef[i * 3 + 2] = this.pos[i * 4 + 2];
    }
  }

  gauss(): number {
    if (this.hasSpare) { this.hasSpare = false; return this.spare; }
    const u1 = Math.max(this.rnd(), 1e-12), u2 = this.rnd();
    const m = Math.sqrt(-2 * Math.log(u1));
    this.spare = m * Math.sin(2 * Math.PI * u2);
    this.hasSpare = true;
    return m * Math.cos(2 * Math.PI * u2);
  }

  private cellIdx(x: number): number {
    const c = Math.floor((x - ORIGIN) / CELL);
    return c < 0 ? 0 : c >= GRID ? GRID - 1 : c;
  }

  private bin(): void {
    this.head.fill(-1);
    const p = this.pos;
    for (let i = 0; i < this.n; i++) {
      const id = this.cellIdx(p[i * 4]) + GRID * (this.cellIdx(p[i * 4 + 1]) + GRID * this.cellIdx(p[i * 4 + 2]));
      this.next[i] = this.head[id];
      this.head[id] = i;
    }
  }

  /** Visit each pair (i<j) with r² < r2max once. */
  private pairs(r2max: number, fn: (i: number, j: number, dx: number, dy: number, dz: number, r2: number) => void): void {
    const p = this.pos, G = GRID;
    for (let cz = 0; cz < G; cz++) for (let cy = 0; cy < G; cy++) for (let cx = 0; cx < G; cx++) {
      for (let i = this.head[cx + G * (cy + G * cz)]; i >= 0; i = this.next[i]) {
        const xi = p[i * 4], yi = p[i * 4 + 1], zi = p[i * 4 + 2];
        for (let oz = -1; oz <= 1; oz++) {
          const z = cz + oz; if (z < 0 || z >= G) continue;
          for (let oy = -1; oy <= 1; oy++) {
            const y = cy + oy; if (y < 0 || y >= G) continue;
            for (let ox = -1; ox <= 1; ox++) {
              const x = cx + ox; if (x < 0 || x >= G) continue;
              for (let j = this.head[x + G * (y + G * z)]; j >= 0; j = this.next[j]) {
                if (j <= i) continue;
                const dx = xi - p[j * 4], dy = yi - p[j * 4 + 1], dz = zi - p[j * 4 + 2];
                const r2 = dx * dx + dy * dy + dz * dz;
                if (r2 < r2max) fn(i, j, dx, dy, dz, r2);
              }
            }
          }
        }
      }
    }
  }

  step(sp: StepParams): void {
    const n = this.n, p = this.pos, v = this.vel, f = this.f, coord = this.coord;
    const cR2 = SIM.coordR * SIM.coordR;
    if (this.needRebuild()) this.rebuild();
    f.fill(0);
    coord.fill(0);
    const L = this.list, rc2 = SIM.rc * SIM.rc;
    for (let k = 0; k < this.nPairs; k++) {
      const i = L[2 * k], j = L[2 * k + 1];
      const dx = p[i * 4] - p[j * 4], dy = p[i * 4 + 1] - p[j * 4 + 1], dz = p[i * 4 + 2] - p[j * 4 + 2];
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 >= rc2) continue;
      if (r2 < cR2) { coord[i]++; coord[j]++; }
      const ir2 = 1 / Math.max(r2, SIM.rMin2);
      const ir6 = ir2 * ir2 * ir2;
      const s = 24 * ir2 * ir6 * (2 * ir6 - 1);
      f[i * 3] += s * dx; f[i * 3 + 1] += s * dy; f[i * 3 + 2] += s * dz;
      f[j * 3] -= s * dx; f[j * 3 + 1] -= s * dy; f[j * 3 + 2] -= s * dz;
    }
    const dt = SIM.dt, c1 = Math.exp(-SIM.gamma * dt);
    const jit = sp.jitter ?? 0, lx = sp.lx ?? 0, ly = sp.ly ?? 0, lz = sp.lz ?? 0;
    const lr = Math.max(sp.lr ?? 3, 0.5), lr2 = lr * lr;
    const lh = sp.lanceHeat ?? 0, lc = sp.lanceCool ?? 0, kick = sp.kick ?? 0;
    const lanceOn = lh > 0 || lc > 0 || kick !== 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const x = p[o], y = p[o + 1], z = p[o + 2];
      let fx = f[i * 3], fy = f[i * 3 + 1], fz = f[i * 3 + 2];
      const r = Math.sqrt(x * x + y * y + z * z);
      if (r > 1e-3) {
        let fr = -SIM.pull;
        if (r > SIM.wallR) fr -= SIM.wallK * (r - SIM.wallR);
        fx += (fr * x) / r; fy += (fr * y) / r; fz += (fr * z) / r;
      }
      const surf = 1 - Math.min(Math.max((v[o + 3] - 4) / 6, 0), 1);
      let T = sp.tBase + (sp.heat + jit) * (SIM.coreHeat + (1 - SIM.coreHeat) * surf);
      let kx = 0, ky = 0, kz = 0;
      if (lanceOn) {
        const dx = x - lx, dy = y - ly, dz = z - lz, d2 = dx * dx + dy * dy + dz * dz;
        const wl = Math.exp(-d2 / lr2);
        T += lh * wl;
        T += (0.12 - T) * lc * wl;
        const kk = (kick * wl) / Math.sqrt(d2 + 1);
        kx = kk * dx; ky = kk * dy; kz = kk * dz;
      }
      fx += kx / dt; fy += ky / dt; fz += kz / dt;
      const nz = Math.sqrt(Math.max(1 - c1 * c1, 0) * T);
      let vx = c1 * (v[o] + fx * dt) + nz * this.gauss();
      let vy = c1 * (v[o + 1] + fy * dt) + nz * this.gauss();
      let vz = c1 * (v[o + 2] + fz * dt) + nz * this.gauss();
      const s = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (s > SIM.vmax) { const k = SIM.vmax / s; vx *= k; vy *= k; vz *= k; }
      v[o] = vx; v[o + 1] = vy; v[o + 2] = vz; v[o + 3] = coord[i];
      p[o] = x + vx * dt; p[o + 1] = y + vy * dt; p[o + 2] = z + vz * dt;
    }
  }

  /** q6 + ten Wolde bonds -> out (same as the GPU order kernels). */
  computeOrder(): void {
    const n = this.n, p = this.pos, v = this.vel, q = this.q, nb = this.nb, out = this.out;
    const cR2 = SIM.coordR * SIM.coordR;
    this.bin();
    q.fill(0);
    nb.fill(0);
    const acc = this.acc;
    this.pairs(cR2, (i, j, dx, dy, dz, r2) => {
      const r = Math.sqrt(r2);
      acc.fill(0);
      q6Add(dx / r, dy / r, dz / r, acc);
      // c(-r̂): Y_6m is even (l = 6), so both atoms get the same contribution.
      for (let k = 0; k < 13; k++) { q[i * 13 + k] += acc[k]; q[j * 13 + k] += acc[k]; }
      nb[i]++; nb[j]++;
    });
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = 0; k < 13; k++) s += q[i * 13 + k] * q[i * 13 + k];
      const inv = s > 1e-12 ? 1 / Math.sqrt(s) : 0;
      for (let k = 0; k < 13; k++) q[i * 13 + k] *= inv;
    }
    const bonds = this.coord; // reuse as scratch
    bonds.fill(0);
    this.pairs(cR2, (i, j) => {
      let d = 0;
      for (let k = 0; k < 13; k++) d += q[i * 13 + k] * q[j * 13 + k];
      if (d > SIM.bondDot) { bonds[i]++; bonds[j]++; }
    });
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const v2 = v[o] * v[o] + v[o + 1] * v[o + 1] + v[o + 2] * v[o + 2];
      out[o] = p[o]; out[o + 1] = p[o + 1]; out[o + 2] = p[o + 2];
      out[o + 3] = Math.min(bonds[i], 12) + Math.min(v2 / V2_SCALE, 0.99);
    }
    // coord is rebuilt in the next step(); restore it from vel.w meanwhile.
    for (let i = 0; i < n; i++) this.coord[i] = v[i * 4 + 3];
  }

  /** q6 of atom i from the last computeOrder (for tests). */
  neighbours(i: number): number { return this.nb[i]; }
}

/** Jittered cubic lattice inside a sphere of radius R, Maxwell velocities at T. */
export function initGas(pos: Float32Array, vel: Float32Array, n: number, R: number, T: number, rnd: () => number): void {
  const spacing = Math.cbrt(((4 / 3) * Math.PI * R * R * R) / n) * 0.97;
  const m = Math.ceil((2 * R) / spacing) + 1;
  const cand: number[] = [];
  for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) for (let c = 0; c < m; c++) {
    const x = -R + a * spacing, y = -R + b * spacing, z = -R + c * spacing;
    if (x * x + y * y + z * z <= R * R) cand.push(x, y, z);
  }
  // Shuffle candidates; take n (fallback: wrap with a small offset).
  const k = cand.length / 3;
  const idx = new Int32Array(k);
  for (let i = 0; i < k; i++) idx[i] = i;
  for (let i = k - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
  const s = Math.sqrt(T);
  const g = () => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd());
  for (let i = 0; i < n; i++) {
    const c = idx[i % k] * 3, off = i >= k ? 0.5 * spacing : 0;
    const j = 0.15 * spacing;
    pos[i * 4] = cand[c] + off + (rnd() - 0.5) * j;
    pos[i * 4 + 1] = cand[c + 1] + (rnd() - 0.5) * j;
    pos[i * 4 + 2] = cand[c + 2] + (rnd() - 0.5) * j;
    pos[i * 4 + 3] = 0;
    vel[i * 4] = s * g(); vel[i * 4 + 1] = s * g(); vel[i * 4 + 2] = s * g(); vel[i * 4 + 3] = 0;
  }
}
