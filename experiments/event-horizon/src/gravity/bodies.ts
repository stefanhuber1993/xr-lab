/**
 * The few heavy bodies — planets and black holes — integrated on the CPU
 * with full mutual N-body gravity (≤ 12 bodies, trivially cheap). They also
 * feel the hands' pinch wells, bounce off room planes and get flicked by
 * finger colliders. The dust (on the GPU) feels them but not vice versa.
 *
 * Black-hole physics, stylised but with the right shapes:
 *  - horizon radius ∝ GM (Schwarzschild r_s = 2GM/c², with a fake c);
 *  - a BH pair loses orbital energy as if radiating gravitational waves:
 *    drag γ = κ/r⁴ gives da/dt ∝ −1/a³ (Peters 1964 scaling), so bound pairs
 *    inspiral ever faster and merge;
 *  - a merger keeps momentum, radiates 5 % of the mass, and sends out a
 *    gravitational-wave shell through the dust.
 */
import { HALO_RC, type FrameInputs } from './layout.js';

export const MAX_BH = 4;
export const MAX_PLANETS = 8;
export const MAX_STARS = 2;
const MAX_BODIES = MAX_BH + MAX_PLANETS + MAX_STARS;
const LIMIT: Record<BodyKind, number> = { bh: MAX_BH, planet: MAX_PLANETS, star: MAX_STARS };

/** Visual/physical horizon radius per unit GM (m per m³/s²). */
export const HORIZON_PER_GM = 1.6;
/** Escape speed at the jet launch radius (1.8 r_h): √(2/(1.8·HORIZON_PER_GM)), the same for every hole, like c. */
export const JET_SPEED = Math.sqrt(2 / (1.8 * HORIZON_PER_GM));
const VMAX = 3;
/**
 * Inspiral strength. Drag γ = κ·(m₁m₂(m₁+m₂)/ref)/r⁴ gives a⁴ = a₀⁴ − 8κ'·t, so
 * the binary scenario (2 × 0.008 at a = 0.22 m) merges after ~45 s and
 * heavier hand-forged pairs merge faster, as in Peters' formula.
 */
const KAPPA = 6.5e-6;
const KAPPA_REF = 0.008 * 0.008 * 0.016;

export type BodyKind = 'planet' | 'bh' | 'star';

export interface Body {
  kind: BodyKind;
  alive: boolean;
  x: Float64Array; // position
  v: Float64Array; // velocity
  gm: number;
  radius: number; // planets: sphere radius; BHs: horizon radius
  axis: Float64Array; // BH jet axis (unit)
  hue: number;
  /** Display colour (linear RGB). */
  color: Float32Array;
  /** Hand holding it, or -1. */
  heldBy: number;
  /** Seconds since birth (for grow-in animation). */
  age: number;
  /** Flash 0..1 after a hit / feeding. */
  flash: number;
  id: number;
}

export type BodyEvent =
  | { type: 'bounce'; x: number; y: number; z: number; strength: number; hue: number }
  | { type: 'merge'; x: number; y: number; z: number; gm: number }
  | { type: 'eat'; x: number; y: number; z: number; gm: number }
  | { type: 'birth'; x: number; y: number; z: number; gm: number };

export interface Well {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  gm: number;
}

export interface Plane {
  c: [number, number, number];
  n: [number, number, number];
  u: [number, number, number];
  halfU: number;
  halfV: number;
}

export interface Collider {
  x: number; y: number; z: number; r: number;
  vx: number; vy: number; vz: number;
}

export interface Wave {
  x: number; y: number; z: number;
  age: number;
  amp: number;
}

let nextId = 1;

function newBody(): Body {
  return {
    kind: 'planet', alive: false,
    x: new Float64Array(3), v: new Float64Array(3), axis: new Float64Array([0, 1, 0]),
    gm: 0, radius: 0.02, hue: 0, color: new Float32Array([1, 1, 1]), heldBy: -1, age: 0, flash: 0, id: 0,
  };
}

export class Bodies {
  readonly list: Body[] = Array.from({ length: MAX_BODIES }, newBody);
  readonly events: BodyEvent[] = [];
  readonly waves: Wave[] = [];
  merges = 0;
  /** Confinement (same as the dust's): halo v0², soft tether beyond tetherR. */
  haloV2 = 0;
  tetherR = 1.2;
  tetherK = 0.4;
  private readonly acc = new Float64Array(MAX_BODIES * 3);

  clear(): void {
    for (const b of this.list) b.alive = false;
    this.waves.length = 0;
  }

  count(kind: BodyKind): number {
    let c = 0;
    for (const b of this.list) if (b.alive && b.kind === kind) c++;
    return c;
  }

  add(kind: BodyKind, x: number[], v: number[], gm: number, hue = 0, radius = 0.025, color?: number[]): Body | null {
    if (this.count(kind) >= LIMIT[kind]) {
      if (kind !== 'bh') return null;
      // Too many black holes: the oldest evaporates (a Hawking-ish farewell).
      let oldest: Body | null = null;
      for (const b of this.list) if (b.alive && b.kind === 'bh' && b.heldBy < 0 && (!oldest || b.id < oldest.id)) oldest = b;
      if (!oldest) return null;
      oldest.alive = false;
      this.pushWave(oldest.x[0], oldest.x[1], oldest.x[2], 0.5);
    }
    const b = this.list.find((q) => !q.alive);
    if (!b) return null;
    b.kind = kind;
    b.alive = true;
    b.x.set(x);
    b.v.set(v);
    b.gm = gm;
    b.radius = kind === 'bh' ? gm * HORIZON_PER_GM : radius;
    b.axis.set([0, 1, 0]);
    b.hue = hue;
    if (color) b.color.set(color);
    else b.color.set(hslToRgb(hue, 0.75, 0.62));
    b.heldBy = -1;
    b.age = 0;
    b.flash = 1;
    b.id = nextId++;
    return b;
  }

  pushWave(x: number, y: number, z: number, amp: number): void {
    if (this.waves.length >= 4) this.waves.shift();
    this.waves.push({ x, y, z, age: 0, amp });
  }

  /** Nearest free body whose surface is within `reach` of p, or null. */
  pick(px: number, py: number, pz: number, reach: number): Body | null {
    let best: Body | null = null;
    let bestD = Infinity;
    for (const b of this.list) {
      if (!b.alive || b.heldBy >= 0) continue;
      const surf = b.kind === 'bh' ? b.radius * 1.6 : b.radius;
      const d = Math.hypot(b.x[0] - px, b.x[1] - py, b.x[2] - pz) - surf;
      if (d < reach && d < bestD) { best = b; bestD = d; }
    }
    return best;
  }

  step(dt: number, sub: number, wells: readonly Well[], planes: readonly Plane[], colliders: readonly Collider[]): void {
    const h = dt / sub;
    const L = this.list;
    for (const w of this.waves) w.age += dt;
    while (this.waves.length && this.waves[0].age > 8) this.waves.shift();
    for (const b of L) {
      if (!b.alive) continue;
      b.age += dt;
      b.flash = Math.max(0, b.flash - dt * 1.5);
    }

    for (let s = 0; s < sub; s++) {
      // Accelerations: mutual (softened), wells, BH-pair inspiral drag.
      this.acc.fill(0);
      for (let i = 0; i < L.length; i++) {
        const a = L[i];
        if (!a.alive) continue;
        for (let j = i + 1; j < L.length; j++) {
          const b = L[j];
          if (!b.alive) continue;
          const dx = b.x[0] - a.x[0], dy = b.x[1] - a.x[1], dz = b.x[2] - a.x[2];
          const soft = 0.6 * (a.radius + b.radius);
          const r2 = dx * dx + dy * dy + dz * dz + soft * soft;
          const inv3 = 1 / (r2 * Math.sqrt(r2));
          this.acc[i * 3] += b.gm * dx * inv3; this.acc[i * 3 + 1] += b.gm * dy * inv3; this.acc[i * 3 + 2] += b.gm * dz * inv3;
          this.acc[j * 3] -= a.gm * dx * inv3; this.acc[j * 3 + 1] -= a.gm * dy * inv3; this.acc[j * 3 + 2] -= a.gm * dz * inv3;
          if (a.kind === 'bh' && b.kind === 'bh') {
            const r = Math.sqrt(r2);
            const gamma = (KAPPA * ((a.gm * b.gm * (a.gm + b.gm)) / KAPPA_REF)) / (r * r * r * r);
            const g = Math.min(gamma, 0.35); // cap: a plunge takes seconds, not one frame
            const rvx = b.v[0] - a.v[0], rvy = b.v[1] - a.v[1], rvz = b.v[2] - a.v[2];
            const mt = a.gm + b.gm;
            // Relative-velocity drag shared so momentum is conserved.
            this.acc[i * 3] += g * rvx * (b.gm / mt); this.acc[i * 3 + 1] += g * rvy * (b.gm / mt); this.acc[i * 3 + 2] += g * rvz * (b.gm / mt);
            this.acc[j * 3] -= g * rvx * (a.gm / mt); this.acc[j * 3 + 1] -= g * rvy * (a.gm / mt); this.acc[j * 3 + 2] -= g * rvz * (a.gm / mt);
          }
        }
        {
          // Halo + soft tether towards the local origin (the system centre).
          const hx = -a.x[0], hy = -a.x[1], hz = -a.x[2];
          const r2 = hx * hx + hy * hy + hz * hz;
          let g = this.haloV2 / (r2 + HALO_RC * HALO_RC);
          const r = Math.sqrt(r2);
          if (r > this.tetherR) g += (this.tetherK * (r - this.tetherR)) / r;
          this.acc[i * 3] += hx * g; this.acc[i * 3 + 1] += hy * g; this.acc[i * 3 + 2] += hz * g;
        }
        // Hand wells tug black holes only weakly (grab them to move them),
        // otherwise every pinch would drag the galaxy's centre to your hand.
        const wellK = a.kind === 'bh' ? 0.08 : 1;
        for (const w of wells) {
          const dx = w.x - a.x[0], dy = w.y - a.x[1], dz = w.z - a.x[2];
          const r2 = dx * dx + dy * dy + dz * dz + 0.04 * 0.04;
          const inv3 = (wellK * w.gm) / (r2 * Math.sqrt(r2));
          this.acc[i * 3] += dx * inv3; this.acc[i * 3 + 1] += dy * inv3; this.acc[i * 3 + 2] += dz * inv3;
        }
      }
      for (let i = 0; i < L.length; i++) {
        const b = L[i];
        if (!b.alive || b.heldBy >= 0) continue;
        for (let k = 0; k < 3; k++) b.v[k] += this.acc[i * 3 + k] * h;
        const sp = Math.hypot(b.v[0], b.v[1], b.v[2]);
        if (sp > VMAX) for (let k = 0; k < 3; k++) b.v[k] *= VMAX / sp;
        for (let k = 0; k < 3; k++) b.x[k] += b.v[k] * h;
        this.collidePlanes(b, planes);
        this.collideHands(b, colliders);
      }
      this.collideBodies();
    }
  }

  private collidePlanes(b: Body, planes: readonly Plane[]): void {
    const r = b.kind === 'bh' ? b.radius * 1.4 : b.radius;
    for (const p of planes) {
      const rx = b.x[0] - p.c[0], ry = b.x[1] - p.c[1], rz = b.x[2] - p.c[2];
      const d = rx * p.n[0] + ry * p.n[1] + rz * p.n[2];
      if (d >= r || d < -0.15) continue;
      const wx = p.n[1] * p.u[2] - p.n[2] * p.u[1], wy = p.n[2] * p.u[0] - p.n[0] * p.u[2], wz = p.n[0] * p.u[1] - p.n[1] * p.u[0];
      if (Math.abs(rx * p.u[0] + ry * p.u[1] + rz * p.u[2]) > p.halfU || Math.abs(rx * wx + ry * wy + rz * wz) > p.halfV) continue;
      for (let k = 0; k < 3; k++) b.x[k] += (r - d) * p.n[k];
      const vn = b.v[0] * p.n[0] + b.v[1] * p.n[1] + b.v[2] * p.n[2];
      if (vn < 0) {
        for (let k = 0; k < 3; k++) b.v[k] -= 1.8 * vn * p.n[k];
        if (-vn > 0.05) {
          b.flash = 1;
          this.events.push({ type: 'bounce', x: b.x[0], y: b.x[1], z: b.x[2], strength: Math.min(1, -vn), hue: b.hue });
        }
      }
    }
  }

  private collideHands(b: Body, cols: readonly Collider[]): void {
    const rb = b.kind === 'bh' ? b.radius * 1.4 : b.radius;
    for (const c of cols) {
      const dx = b.x[0] - c.x, dy = b.x[1] - c.y, dz = b.x[2] - c.z;
      const R = rb + c.r;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= R * R) continue;
      const d = Math.sqrt(Math.max(d2, 1e-10));
      const nx = dx / d, ny = dy / d, nz = dz / d;
      b.x[0] = c.x + nx * R; b.x[1] = c.y + ny * R; b.x[2] = c.z + nz * R;
      const rvn = (b.v[0] - c.vx) * nx + (b.v[1] - c.vy) * ny + (b.v[2] - c.vz) * nz;
      if (rvn < 0) {
        // Bounce off the moving finger (the hand is infinitely heavy).
        b.v[0] -= 1.7 * rvn * nx; b.v[1] -= 1.7 * rvn * ny; b.v[2] -= 1.7 * rvn * nz;
        this.clampToBound(b, 0.85); // a flick should not launch it out of the room
        if (-rvn > 0.15) {
          b.flash = 1;
          this.events.push({ type: 'bounce', x: b.x[0], y: b.x[1], z: b.x[2], strength: Math.min(1, -rvn * 0.5), hue: b.hue });
        }
      }
    }
  }

  private collideBodies(): void {
    const L = this.list;
    for (let i = 0; i < L.length; i++) {
      const a = L[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < L.length; j++) {
        const b = L[j];
        if (!b.alive || !a.alive) continue;
        const dx = b.x[0] - a.x[0], dy = b.x[1] - a.x[1], dz = b.x[2] - a.x[2];
        const d = Math.hypot(dx, dy, dz);
        const absA = a.kind !== 'planet', absB = b.kind !== 'planet';
        if (absA || absB) {
          const big = absA && (!absB || a.gm >= b.gm) ? a : b;
          const small = big === a ? b : a;
          if (d > big.radius + (small.kind === 'bh' ? small.radius : small.radius * 0.5)) continue;
          if (big.heldBy >= 0 && small.heldBy >= 0) continue;
          this.absorb(big, small);
        } else if (d < a.radius + b.radius && d > 1e-6) {
          // Planet–planet: elastic, mass-weighted.
          const nx = dx / d, ny = dy / d, nz = dz / d;
          const rvn = (b.v[0] - a.v[0]) * nx + (b.v[1] - a.v[1]) * ny + (b.v[2] - a.v[2]) * nz;
          const overlap = a.radius + b.radius - d;
          const wa = a.heldBy >= 0 ? 0 : b.gm / (a.gm + b.gm), wb = b.heldBy >= 0 ? 0 : a.gm / (a.gm + b.gm);
          a.x[0] -= nx * overlap * wa; a.x[1] -= ny * overlap * wa; a.x[2] -= nz * overlap * wa;
          b.x[0] += nx * overlap * wb; b.x[1] += ny * overlap * wb; b.x[2] += nz * overlap * wb;
          if (rvn < 0) {
            const j2 = 1.9 * rvn;
            a.v[0] += j2 * nx * wa; a.v[1] += j2 * ny * wa; a.v[2] += j2 * nz * wa;
            b.v[0] -= j2 * nx * wb; b.v[1] -= j2 * ny * wb; b.v[2] -= j2 * nz * wb;
            if (-rvn > 0.05) {
              a.flash = b.flash = 1;
              this.events.push({ type: 'bounce', x: (a.x[0] + b.x[0]) / 2, y: (a.x[1] + b.x[1]) / 2, z: (a.x[2] + b.x[2]) / 2, strength: Math.min(1, -rvn), hue: a.hue });
            }
          }
        }
      }
    }
  }

  private absorb(big: Body, small: Body): void {
    const mt = big.gm + small.gm;
    const merge = small.kind === 'bh' && big.kind === 'bh';
    if (big.heldBy < 0) {
      for (let k = 0; k < 3; k++) big.v[k] = (big.v[k] * big.gm + small.v[k] * small.gm) / mt;
    }
    if (merge) {
      // New spin axis ~ orbital angular momentum of the pair.
      const rx = small.x[0] - big.x[0], ry = small.x[1] - big.x[1], rz = small.x[2] - big.x[2];
      const vx = small.v[0] - big.v[0], vy = small.v[1] - big.v[1], vz = small.v[2] - big.v[2];
      let lx = ry * vz - rz * vy, ly = rz * vx - rx * vz, lz = rx * vy - ry * vx;
      const ll = Math.hypot(lx, ly, lz);
      if (ll > 1e-9) {
        lx /= ll; ly /= ll; lz /= ll;
        big.axis[0] = lx; big.axis[1] = ly; big.axis[2] = lz;
      }
      for (let k = 0; k < 3; k++) big.x[k] = (big.x[k] * big.gm + small.x[k] * small.gm) / mt;
      big.gm = mt * 0.95; // 5 % radiated away
      this.merges++;
      this.pushWave(big.x[0], big.x[1], big.x[2], 1.2);
      this.events.push({ type: 'merge', x: big.x[0], y: big.x[1], z: big.x[2], gm: big.gm });
    } else {
      big.gm = mt;
      this.events.push({ type: 'eat', x: big.x[0], y: big.x[1], z: big.x[2], gm: small.gm });
    }
    if (big.kind === 'bh') big.radius = big.gm * HORIZON_PER_GM;
    big.flash = 1;
    small.alive = false;
    if (small.heldBy >= 0) small.heldBy = -1;
  }

  /** Feed this frame's sources into the dust kernel's uniform block. */
  writeSources(inp: FrameInputs): void {
    for (const b of this.list) {
      if (!b.alive) continue;
      if (b.kind === 'bh') {
        inp.addSource(b.x[0], b.x[1], b.x[2], b.gm, b.v[0], b.v[1], b.v[2], b.radius * 0.6,
          b.radius, 0, 0, b.axis[0], b.axis[1], b.axis[2], JET_SPEED);
      } else {
        inp.addSource(b.x[0], b.x[1], b.x[2], b.gm, b.v[0], b.v[1], b.v[2], b.radius * (b.kind === 'star' ? 0.8 : 1.2),
          0, 0, 0, 0, 1, 0, 0);
      }
    }
  }

  /** Escape speed at p from all bodies (ignoring `skip`), plus the halo's share. */
  escapeSpeed(px: number, py: number, pz: number, skip: Body | null): number {
    let phi = 0;
    for (const b of this.list) {
      if (!b.alive || b === skip) continue;
      const r = Math.max(Math.hypot(b.x[0] - px, b.x[1] - py, b.x[2] - pz), b.radius * 2, 0.03);
      phi += b.gm / r;
    }
    return Math.sqrt(2 * phi + 2 * this.haloV2);
  }

  /** Keep hand-made velocities playable: at most `frac` of the local escape speed. */
  clampToBound(b: Body, frac: number): void {
    const vmax = Math.max(0.05, frac * this.escapeSpeed(b.x[0], b.x[1], b.x[2], b));
    const sp = Math.hypot(b.v[0], b.v[1], b.v[2]);
    if (sp > vmax) for (let k = 0; k < 3; k++) b.v[k] *= vmax / sp;
  }
}

function hslToRgb(h: number, s: number, l: number): number[] {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
