/**
 * CPU reference of the particle-life step: the same equations as the WGSL in
 * gpu.ts (dense cell grid, CAP slots per cell, repulsion core + triangular
 * attraction, friction, Langevin noise, soft radial wall). Used by the Node
 * harness and as the no-WebGPU fallback (small N). Output is packed exactly
 * like the GPU readback: 4 x unorm16 per particle (x, y, z, speed).
 */
import { CURRENT_R, PIPETTE_CORE, PIPETTE_R, RIPPLE_W, BETA, REPEL, NSAT, CAP, CENTER_Y, GRID, HALF, RMAX, SPECIES, SPEED_PACK, VMAX, WALL_K, type StepParams } from './params.js';

export class CpuSim {
  readonly pos: Float32Array; // x y z species
  readonly vel: Float32Array;
  readonly packed: Uint16Array;
  private readonly counts = new Int32Array(GRID * GRID * GRID);
  private readonly items = new Int32Array(GRID * GRID * GRID * CAP);
  private readonly cellOfP: Int32Array;
  /** Particles that did not fit into their cell bucket last step. */
  overflow = 0;
  maxOccupancy = 0;

  constructor(readonly n: number, radius: number, rnd: () => number) {
    this.pos = new Float32Array(n * 4);
    this.vel = new Float32Array(n * 4);
    this.packed = new Uint16Array(n * 4);
    this.cellOfP = new Int32Array(n);
    initParticles(this.pos, n, radius, rnd);
  }

  step(p: StepParams, mat: Float32Array, rnd: () => number): void {
    const n = this.n, pos = this.pos, vel = this.vel, counts = this.counts, items = this.items;
    counts.fill(0);
    this.overflow = 0;
    // binInt: integrate positions, pack, bin.
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      pos[o] += vel[o] * p.dt;
      pos[o + 1] += vel[o + 1] * p.dt;
      pos[o + 2] += vel[o + 2] * p.dt;
      packOne(this.packed, i, pos[o], pos[o + 1], pos[o + 2], Math.hypot(vel[o], vel[o + 1], vel[o + 2]));
      const h = cellIndex(pos[o], pos[o + 1], pos[o + 2]);
      this.cellOfP[i] = h;
      const slot = counts[h]++;
      if (slot < CAP) items[h * CAP + slot] = i;
      else this.overflow++;
    }
    let mx = 0;
    for (let c = 0; c < counts.length; c++) if (counts[c] > mx) mx = counts[c];
    this.maxOccupancy = mx;
    // force: update velocities.
    const r2max = RMAX * RMAX;
    const sq3 = Math.sqrt(3) * p.noise * Math.sqrt(p.dt);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const px = pos[o], py = pos[o + 1], pz = pos[o + 2];
      const si = pos[o + 3] | 0;
      const h = this.cellOfP[i];
      const cx = h % GRID, cy = ((h / GRID) | 0) % GRID, cz = (h / (GRID * GRID)) | 0;
      let fx = 0, fy = 0, fz = 0, ax0 = 0, ay0 = 0, az0 = 0, nb = 0;
      for (let dz = -1; dz <= 1; dz++) {
        const z = cz + dz;
        if (z < 0 || z >= GRID) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const y = cy + dy;
          if (y < 0 || y >= GRID) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const x = cx + dx;
            if (x < 0 || x >= GRID) continue;
            const cell = x + GRID * (y + GRID * z);
            const cnt = Math.min(counts[cell], CAP);
            for (let s = 0; s < cnt; s++) {
              const j = items[cell * CAP + s];
              if (j === i) continue;
              const q = j * 4;
              const ddx = pos[q] - px, ddy = pos[q + 1] - py, ddz = pos[q + 2] - pz;
              const r2 = ddx * ddx + ddy * ddy + ddz * ddz;
              if (r2 >= r2max || r2 < 1e-10) continue;
              const r = Math.sqrt(r2);
              const x = r / RMAX;
              nb++;
              if (x < BETA) {
                const g = (REPEL * (x / BETA - 1)) / r;
                fx += ddx * g; fy += ddy * g; fz += ddz * g;
              } else {
                const g = (mat[si * SPECIES + (pos[q + 3] | 0)] * (1 - Math.abs(2 * x - 1 - BETA) / (1 - BETA))) / r;
                ax0 += ddx * g; ay0 += ddy * g; az0 += ddz * g;
              }
            }
          }
        }
      }
      const sat = p.attract * Math.min(1, NSAT / Math.max(1, nb));
      let ax = (fx + ax0 * sat) * p.k, ay = (fy + ay0 * sat) * p.k, az = (fz + az0 * sat) * p.k;
      const rx = px, ry = py - CENTER_Y, rz = pz;
      const rl = Math.hypot(rx, ry, rz);
      if (rl > p.radius) {
        const w = (WALL_K * (rl - p.radius)) / rl;
        ax -= rx * w; ay -= ry * w; az -= rz * w;
      }
      // Pipette attractor and current (same as WGSL).
      const ex = p.ax - px, ey = p.ay - py, ez = p.az - pz;
      const el = Math.hypot(ex, ey, ez);
      if (p.aStr > 0 && el < PIPETTE_R) {
        const u = Math.min(1, Math.max(0, (el - 0.08) / (PIPETTE_CORE - 0.08)));
        const g = (p.aStr * (1 - el / PIPETTE_R) * u * u * (3 - 2 * u)) / Math.max(el, 0.05);
        ax += ex * g; ay += ey * g; az += ez * g;
      }
      if (p.cStr > 0) {
        const fc = p.cStr * Math.exp(-(el * el) / (CURRENT_R * CURRENT_R));
        ax += p.cx * fc; ay += p.cy * fc; az += p.cz * fc;
      }
      if (p.ripA > 0 && rl > 0.01) {
        const q = (rl - p.ripR) / RIPPLE_W;
        const g = (p.ripA * Math.exp(-q * q)) / rl;
        ax += rx * g; ay += ry * g; az += rz * g;
      }
      let vx = vel[o] * p.fric + ax * p.dt + sq3 * (2 * rnd() - 1);
      let vy = vel[o + 1] * p.fric + ay * p.dt + sq3 * (2 * rnd() - 1);
      let vz = vel[o + 2] * p.fric + az * p.dt + sq3 * (2 * rnd() - 1);
      const sp = Math.hypot(vx, vy, vz);
      if (sp > VMAX) { const c = VMAX / sp; vx *= c; vy *= c; vz *= c; }
      vel[o] = vx; vel[o + 1] = vy; vel[o + 2] = vz;
    }
  }
}

function cellIndex(x: number, y: number, z: number): number {
  const c = (v: number) => {
    const k = Math.floor((v + HALF) / RMAX);
    return k < 0 ? 0 : k >= GRID ? GRID - 1 : k;
  };
  return c(x) + GRID * (c(y - CENTER_Y) + GRID * c(z));
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function packOne(out: Uint16Array, i: number, x: number, y: number, z: number, speed: number): void {
  const o = i * 4;
  out[o] = Math.round(clamp01(x / (2 * HALF) + 0.5) * 65535);
  out[o + 1] = Math.round(clamp01((y - CENTER_Y) / (2 * HALF) + 0.5) * 65535);
  out[o + 2] = Math.round(clamp01(z / (2 * HALF) + 0.5) * 65535);
  out[o + 3] = Math.round(clamp01(speed / SPEED_PACK) * 65535);
}

/** Uniform in a ball of 0.9 * radius, species = i % SPECIES. */
export function initParticles(pos: Float32Array, n: number, radius: number, rnd: () => number): void {
  for (let i = 0; i < n; i++) {
    let x = 0, y = 0, z = 0;
    do {
      x = 2 * rnd() - 1; y = 2 * rnd() - 1; z = 2 * rnd() - 1;
    } while (x * x + y * y + z * z > 1);
    const o = i * 4;
    pos[o] = x * radius * 0.9;
    pos[o + 1] = CENTER_Y + y * radius * 0.9;
    pos[o + 2] = z * radius * 0.9;
    pos[o + 3] = i % SPECIES;
  }
}
