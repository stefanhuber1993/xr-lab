/**
 * CPU reference of the boid step in gpu.ts (same equations, same hash/CAP
 * cell list). Used by the Node harness and as the no-WebGPU fallback (small N).
 * Pure TS.
 */
import { CAP, HASH_SIZE, WAVE_WIDTH, type FlockExtra, type FlockParams } from './params.js';

const MASK = HASH_SIZE - 1;

export function hashCell(cx: number, cy: number, cz: number): number {
  const h = Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791);
  return (h >>> 0) & MASK;
}

/** Flow field: ABC flow (divergence-free, chaotic) with drifting phases. */
export function flow(x: number, y: number, z: number, f: number, t: number, out: Float32Array): void {
  const qx = x * f + 0.13 * t, qy = y * f + 0.21 * t, qz = z * f + 0.17 * t;
  out[0] = 0.5 * (Math.sin(qz) + Math.cos(qy));
  out[1] = 0.5 * (Math.sin(qx) + Math.cos(qz));
  out[2] = 0.5 * (Math.sin(qy) + Math.cos(qx));
}

export const A_MAX = 40;

export class CpuFlock {
  pos: Float32Array;
  vel: Float32Array;
  private pos2: Float32Array;
  private vel2: Float32Array;
  private counts = new Uint32Array(HASH_SIZE);
  private slots = new Uint32Array(HASH_SIZE * CAP);
  private seen = new Int32Array(27);
  private fl = new Float32Array(3);
  /** Mean neighbours counted per boid in the last step (diagnostic). */
  meanNb = 0;

  constructor(readonly n: number) {
    this.pos = new Float32Array(n * 4);
    this.vel = new Float32Array(n * 4);
    this.pos2 = new Float32Array(n * 4);
    this.vel2 = new Float32Array(n * 4);
  }

  step(dt: number, t: number, p: FlockParams, x: FlockExtra): void {
    const cx = x.cx, cz = x.cz;
    const n = this.n, P = this.pos, V = this.vel, P2 = this.pos2, V2 = this.vel2;
    const cell = p.rNb, inv = 1 / cell;
    this.counts.fill(0);
    for (let i = 0; i < n; i++) {
      const h = hashCell(Math.floor(P[i * 4] * inv), Math.floor(P[i * 4 + 1] * inv), Math.floor(P[i * 4 + 2] * inv));
      const s = this.counts[h]++;
      if (s < CAP) this.slots[h * CAP + s] = i;
    }
    const rNb2 = p.rNb * p.rNb, rSep2 = p.rSep * p.rSep;
    let nbSum = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const px = P[o], py = P[o + 1], pz = P[o + 2];
      let vx = V[o], vy = V[o + 1], vz = V[o + 2];
      const ix = Math.floor(px * inv), iy = Math.floor(py * inv), iz = Math.floor(pz * inv);
      let nb = 0, ax = 0, ay = 0, az = 0, mx = 0, my = 0, mz = 0, sx = 0, sy = 0, sz = 0;
      let ns = 0;
      outer: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const h = hashCell(ix + dx, iy + dy, iz + dz);
        let dup = false;
        for (let q = 0; q < ns; q++) if (this.seen[q] === h) dup = true;
        if (dup) continue;
        this.seen[ns++] = h;
        const cnt = Math.min(this.counts[h], CAP);
        for (let s = 0; s < cnt; s++) {
          const j = this.slots[h * CAP + s];
          if (j === i) continue;
          const ddx = P[j * 4] - px, ddy = P[j * 4 + 1] - py, ddz = P[j * 4 + 2] - pz;
          const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
          if (d2 >= rNb2) continue;
          nb++;
          ax += V[j * 4]; ay += V[j * 4 + 1]; az += V[j * 4 + 2];
          mx += ddx; my += ddy; mz += ddz;
          if (d2 < rSep2) {
            const w = 1 / (d2 + 0.01);
            sx -= ddx * w; sy -= ddy * w; sz -= ddz * w;
          }
          if (nb >= p.maxNb) break outer;
        }
      }
      nbSum += nb;
      let fx = 0, fy = 0, fz = 0;
      if (nb > 0) {
        const r = 1 / nb;
        fx += p.kAlign * (ax * r - vx) + p.kCoh * mx * r;
        fy += p.kAlign * (ay * r - vy) + p.kCoh * my * r;
        fz += p.kAlign * (az * r - vz) + p.kCoh * mz * r;
      }
      fx += p.kSep * sx; fy += p.kSep * sy; fz += p.kSep * sz;
      flow(px, py, pz, p.noiseF, t, this.fl);
      fx += p.kNoise * this.fl[0]; fy += p.kNoise * this.fl[1]; fz += p.kNoise * this.fl[2];
      // belly jitter: fine turbulence
      if (x.kJit > 0) {
        flow(px, py, pz, p.noiseF * 4, t * 3, this.fl);
        fx += x.kJit * this.fl[0]; fy += x.kJit * this.fl[1]; fz += x.kJit * this.fl[2];
      }
      // hawk: radial flee + flow round it
      {
        const hx = px - x.hx, hy = py - x.hy, hz = pz - x.hz;
        const hd = Math.sqrt(hx * hx + hy * hy + hz * hz) + 1e-3;
        if (hd < x.rPred) {
          const w = 1 - hd / x.rPred, k = x.kPred * w * w / hd;
          fx += k * hx; fy += k * hy; fz += k * hz;
        }
      }
      // shockwave shell
      if (x.kWave > 0) {
        const sx2 = px - x.wx, sy2 = py - x.wy, sz2 = pz - x.wz;
        const sd = Math.sqrt(sx2 * sx2 + sy2 * sy2 + sz2 * sz2) + 1e-3;
        const sh = Math.abs(sd - x.wR);
        if (sh < WAVE_WIDTH) {
          const k = x.kWave * (1 - sh / WAVE_WIDTH) / sd;
          fx += k * sx2; fy += k * sy2; fz += k * sz2;
        }
      }
      // gather + swirl
      const tx = cx - px, ty = p.cy - py, tz = cz - pz;
      fx += p.kGather * tx; fy += p.kGather * ty; fz += p.kGather * tz;
      const hl = Math.sqrt(tx * tx + tz * tz) + 1;
      fx += p.kSwirl * (-tz / hl); fz += p.kSwirl * (tx / hl);
      // soft ellipsoid bound
      const ex = -tx / p.boundR, ey = -ty / p.boundH, ez = -tz / p.boundR;
      const q = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (q > 1) {
        const gx = ex / p.boundR, gy = ey / p.boundH, gz = ez / p.boundR;
        const gl = Math.sqrt(gx * gx + gy * gy + gz * gz) + 1e-6;
        const k = p.kBound * (q - 1) * 10;
        fx -= k * gx / gl; fy -= k * gy / gl; fz -= k * gz / gl;
      }
      // preferred speed
      let sp = Math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-5;
      const ks = p.kSpeed * (p.speed0 - sp) / sp;
      fx += ks * vx; fy += ks * vy; fz += ks * vz;
      const fa = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (fa > A_MAX) { const c = A_MAX / fa; fx *= c; fy *= c; fz *= c; }
      vx += fx * dt; vy += fy * dt; vz += fz * dt;
      sp = Math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-5;
      const lo = 0.5 * p.speed0, hi = 2 * p.speed0;
      const c = sp < lo ? lo / sp : sp > hi ? hi / sp : 1;
      vx *= c; vy *= c; vz *= c;
      P2[o] = px + vx * dt; P2[o + 1] = py + vy * dt; P2[o + 2] = pz + vz * dt; P2[o + 3] = 0;
      V2[o] = vx; V2[o + 1] = vy; V2[o + 2] = vz; V2[o + 3] = nb;
    }
    this.meanNb = nbSum / n;
    this.pos = P2; this.pos2 = P; this.vel = V2; this.vel2 = V;
  }
}
