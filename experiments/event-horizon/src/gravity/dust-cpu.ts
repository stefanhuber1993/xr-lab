/**
 * CPU fallback with the same physics as the WGSL kernel in dust-gpu.ts
 * (keep them in sync). Used when WebGPU is unavailable, at a capped count.
 */
import { BOUNDS_MIN, BOUNDS_SIZE, HALO_RC, OFF_COL, OFF_COLVEL, OFF_PLANE, OFF_SRC, OFF_WAVE, OFF_WAVEP, type FrameInputs } from './layout.js';
import type { DustEngine } from './dust-gpu.js';

export const CPU_MAX = 12288;

function pcg(v: number): number {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
const u01 = (h: number) => ((h >>> 8) + 0.5) / 16777216;

export class CpuDustEngine implements DustEngine {
  readonly kind = 'cpu' as const;
  readonly latest: Uint16Array;
  version = 0;
  lastMs = 0;
  private readonly s: Float32Array;

  constructor(readonly n: number) {
    this.s = new Float32Array(n * 8);
    this.latest = new Uint16Array(n * 4);
  }

  upload(state: Float32Array): void {
    this.s.set(state.subarray(0, this.n * 8));
  }

  step(inp: FrameInputs): boolean {
    const t0 = performance.now();
    const F = inp.f;
    const U = inp.u;
    const sub = U[1], nSrc = U[2], nCol = U[3], nPlane = U[4], nWave = U[5], frame = U[6];
    const dt = F[8], drag = F[9], vmax = F[10], rest = F[11], heatDecay = F[12];
    const h0R = F[13], h1R = F[14];
    const n0 = F[19];
    const S = this.s;
    for (let i = 0; i < this.n; i++) {
      const o = i * 8;
      let x = S[o], y = S[o + 1], z = S[o + 2], heat = S[o + 3];
      let vx = S[o + 4], vy = S[o + 5], vz = S[o + 6];
      for (let s = 0; s < sub; s++) {
        const t = s * dt;
        let ax = 0, ay = 0, az = 0;
        for (let k = 0; k < nSrc; k++) {
          const b = OFF_SRC + k * 16;
          const dx = F[b] + F[b + 4] * t - x, dy = F[b + 1] + F[b + 5] * t - y, dz = F[b + 2] + F[b + 6] * t - z;
          const r2 = dx * dx + dy * dy + dz * dz + F[b + 7] * F[b + 7];
          const inv = 1 / Math.sqrt(r2);
          const g = F[b + 3] * inv * inv * inv;
          ax += g * dx; ay += g * dy; az += g * dz;
          if (F[b + 9] > 0 && r2 < F[b + 10] * F[b + 10]) {
            const nx = dx * inv, ny = dy * inv, nz = dz * inv;
            const vr = (vx - F[b + 4]) * nx + (vy - F[b + 5]) * ny + (vz - F[b + 6]) * nz;
            const k2 = vr * Math.min(1, F[b + 9] * dt);
            vx -= nx * k2; vy -= ny * k2; vz -= nz * k2;
          }
        }
        {
          const hx = F[24] - x, hy = F[25] - y, hz2 = F[26] - z;
          const rh2 = hx * hx + hy * hy + hz2 * hz2;
          let g = F[28] / (rh2 + HALO_RC * HALO_RC);
          const rh = Math.sqrt(rh2);
          if (rh > F[29]) g += (F[30] * (rh - F[29])) / rh;
          ax += hx * g; ay += hy * g; az += hz2 * g;
        }
        vx += ax * dt; vy += ay * dt; vz += az * dt;
        const damp = 1 - drag * dt;
        vx *= damp; vy *= damp; vz *= damp;
        const sp2 = vx * vx + vy * vy + vz * vz;
        if (sp2 > vmax * vmax) { const c = vmax / Math.sqrt(sp2); vx *= c; vy *= c; vz *= c; }
        const xo = x, yo = y, zo = z;
        x += vx * dt; y += vy * dt; z += vz * dt;

        for (let k = 0; k < nSrc; k++) {
          const b = OFF_SRC + k * 16;
          const hz = F[b + 8];
          if (hz <= 0) continue;
          const sx = F[b] + F[b + 4] * t, sy = F[b + 1] + F[b + 5] * t, sz = F[b + 2] + F[b + 6] * t;
          const dx = x - sx, dy = y - sy, dz = z - sz;
          if (dx * dx + dy * dy + dz * dz < hz * hz) {
            const h = pcg(i * 9781 + frame * 6271 + s);
            const side = h & 1 ? 1 : -1;
            const cz = u01(h) * 2 - 1, ca = u01(pcg(h ^ 0x9e3779b9)) * 6.2831853, cr = Math.sqrt(Math.max(0, 1 - cz * cz));
            const jx = cr * Math.cos(ca), jy = cr * Math.sin(ca), jz = cz;
            const sp = F[b + 15] * (0.8 + 0.18 * u01(pcg(h)));
            x = sx + F[b + 12] * side * hz * 1.8 + jx * hz * 0.4;
            y = sy + F[b + 13] * side * hz * 1.8 + jy * hz * 0.4;
            z = sz + F[b + 14] * side * hz * 1.8 + jz * hz * 0.4;
            vx = F[b + 4] + (F[b + 12] * side + jx * 0.12) * sp;
            vy = F[b + 5] + (F[b + 13] * side + jy * 0.12) * sp;
            vz = F[b + 6] + (F[b + 14] * side + jz * 0.12) * sp;
            heat = 1;
            break;
          }
        }

        if (nCol > 0) {
          const inHand = (j0: number, j1: number) => {
            for (let j = j0; j < j1; j++) {
              const c = OFF_COL + j * 4, cv = OFF_COLVEL + j * 4;
              const px = F[c] + F[cv] * t, py = F[c + 1] + F[cv + 1] * t, pz = F[c + 2] + F[cv + 2] * t, R = F[c + 3];
              const dx = x - px, dy = y - py, dz = z - pz;
              const r2 = dx * dx + dy * dy + dz * dz;
              if (r2 < R * R) {
                const r = Math.sqrt(Math.max(r2, 1e-10));
                const nx = dx / r, ny = dy / r, nz = dz / r;
                x = px + nx * R; y = py + ny * R; z = pz + nz * R;
                let rx = vx - F[cv], ry = vy - F[cv + 1], rz = vz - F[cv + 2];
                const vn = rx * nx + ry * ny + rz * nz;
                if (vn < 0) { rx -= 1.3 * vn * nx; ry -= 1.3 * vn * ny; rz -= 1.3 * vn * nz; }
                vx = F[cv] + rx * 0.8; vy = F[cv + 1] + ry * 0.8; vz = F[cv + 2] + rz * 0.8;
                heat = Math.max(heat, 0.55);
              }
            }
          };
          if (n0 > 0 && Math.hypot(x - F[16], y - F[17], z - F[18]) < h0R) inHand(0, n0);
          if (nCol > n0 && Math.hypot(x - F[20], y - F[21], z - F[22]) < h1R) inHand(n0, nCol);
        }

        for (let k = 0; k < nPlane; k++) {
          const b = OFF_PLANE + k * 12;
          const nx = F[b + 4], ny = F[b + 5], nz = F[b + 6];
          const rx = x - F[b], ry = y - F[b + 1], rz = z - F[b + 2];
          const dNew = rx * nx + ry * ny + rz * nz;
          if (dNew < 0 && (xo - F[b]) * nx + (yo - F[b + 1]) * ny + (zo - F[b + 2]) * nz >= -0.03) {
            const ux = F[b + 8], uy = F[b + 9], uz = F[b + 10];
            const wx = ny * uz - nz * uy, wy = nz * ux - nx * uz, wz = nx * uy - ny * ux;
            if (Math.abs(rx * ux + ry * uy + rz * uz) < F[b + 3] + 0.05 && Math.abs(rx * wx + ry * wy + rz * wz) < F[b + 7] + 0.05) {
              x -= 1.01 * dNew * nx; y -= 1.01 * dNew * ny; z -= 1.01 * dNew * nz;
              const vn = vx * nx + vy * ny + vz * nz;
              if (vn < 0) { vx -= (1 + rest) * vn * nx; vy -= (1 + rest) * vn * ny; vz -= (1 + rest) * vn * nz; }
              heat = 1;
            }
          }
        }

        for (let k = 0; k < nWave; k++) {
          const w = OFF_WAVE + k * 4, wp = OFF_WAVEP + k * 4;
          const dx = x - F[w], dy = y - F[w + 1], dz = z - F[w + 2];
          const r = Math.hypot(dx, dy, dz) + 1e-4;
          const zz = (r - F[wp + 1] * (F[w + 3] + t)) / F[wp + 2];
          if (Math.abs(zz) < 3) {
            const e = Math.exp(-zz * zz);
            const g = (F[wp] * e * Math.sin(zz * Math.PI) * dt) / Math.max(r, 0.15) / r;
            vx += dx * g; vy += dy * g; vz += dz * g;
            heat = Math.max(heat, 0.8 * e);
          }
        }
      }
      heat *= Math.exp(-heatDecay * dt * sub);

      let px = (x - BOUNDS_MIN[0]) / BOUNDS_SIZE[0], py = (y - BOUNDS_MIN[1]) / BOUNDS_SIZE[1], pz = (z - BOUNDS_MIN[2]) / BOUNDS_SIZE[2];
      if (!(px >= 0 && px <= 1 && py >= 0 && py <= 1 && pz >= 0 && pz <= 1)) {
        const h = pcg(i * 7919 + frame * 104729);
        const cz = u01(h) * 2 - 1, ca = u01(pcg(h ^ 0x9e3779b9)) * 6.2831853, cr = Math.sqrt(Math.max(0, 1 - cz * cz));
        x = F[24] + cr * Math.cos(ca) * F[27]; y = F[25] + cr * Math.sin(ca) * F[27]; z = F[26] + cz * F[27];
        vx = vy = vz = 0; heat = 0;
        px = (x - BOUNDS_MIN[0]) / BOUNDS_SIZE[0]; py = (y - BOUNDS_MIN[1]) / BOUNDS_SIZE[1]; pz = (z - BOUNDS_MIN[2]) / BOUNDS_SIZE[2];
      }
      S[o] = x; S[o + 1] = y; S[o + 2] = z; S[o + 3] = heat;
      S[o + 4] = vx; S[o + 5] = vy; S[o + 6] = vz;
      const L = this.latest, l = i * 4;
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const t = Math.min(1, Math.max(0, (sp - 0.22) / 0.53));
      const glow = Math.max(heat, t * t * (3 - 2 * t) * 0.75);
      L[l] = px * 65535; L[l + 1] = py * 65535; L[l + 2] = pz * 65535; L[l + 3] = Math.min(1, Math.max(0, glow)) * 65535;
    }
    this.lastMs = performance.now() - t0;
    this.version++;
    return true;
  }

  dispose(): void {}
}
