/**
 * Particle Life Garden: shared constants, breath -> parameter mapping and the
 * slowly drifting attraction matrix. Pure TS (no three, no WebGPU) so the
 * Node harness (tools/particle-life-check.ts) uses exactly the same numbers.
 */

export const SPECIES = 5;
/** Default particle count on the GPU (multiple of 64). */
export const N_GPU = 12288;
/** CPU fallback (no WebGPU): fewer particles in a smaller sphere, same density. */
export const N_CPU = 1536;

/** Garden centre in the sky frame (m) and soft wall radius at N_GPU. */
export const CENTER_Y = 2.8;
export const RADIUS = 1.35;
/** Half-size of the cube used for the cell grid and the unorm16 packing (m). */
export const HALF = 1.8;
/** Interaction range (m); also the grid cell size. */
export const RMAX = 0.2;
/** Repulsion core as a fraction of RMAX. */
export const BETA = 0.4;
/** Strength of the repulsion core relative to attraction (keeps blobs from collapsing). */
export const REPEL = 20;
/**
 * Crowding limit: attraction is scaled by min(1, NSAT / neighbours within RMAX),
 * so blobs saturate instead of collapsing (and cell buckets do not overflow).
 */
export const NSAT = 80;
export const GRID = Math.ceil((2 * HALF) / RMAX); // 18
/** Bucket capacity per cell. */
export const CAP = 160;
/** Speed (m/s) that maps to 1 in the packed speed channel. */
export const SPEED_PACK = 0.6;
export const VMAX = 1.2;
export const WALL_K = 20;

/** Radius that keeps the GPU density for n particles. */
export function radiusFor(n: number): number {
  return RADIUS * Math.cbrt(n / N_GPU);
}

export interface StepParams {
  dt: number;
  /** Velocity multiplier per step, 0.5^(dt / tHalf). */
  fric: number;
  /** Force scale (m/s^2 per unit of summed kernel). */
  k: number;
  /** Multiplies the attractive part only. */
  attract: number;
  /** Langevin noise (m/s per sqrt(s)). */
  noise: number;
  radius: number;
  /** Pipette (ray point) attractor: position and strength (m/s^2). */
  ax: number; ay: number; az: number; aStr: number;
  /** Current at the pipette point: unit direction and strength (m/s^2). */
  cx: number; cy: number; cz: number; cStr: number;
  /** Ripple shell from the garden centre: radius (m) and amplitude (m/s^2). */
  ripR: number; ripA: number;
}

/** Pipette reach: attraction acts within this radius, stops inside PIPETTE_CORE. */
export const PIPETTE_R = 0.9;
export const PIPETTE_CORE = 0.3;
export const CURRENT_R = 0.7;
export const RIPPLE_W = 0.18;

// Breath mapping endpoints: [exhale (level 0), inhale (level 1)].
export const K_RANGE = [0.25, 0.7];
export const THALF_RANGE = [0.25, 0.45]; // s; longer half-life = less friction
export const ATTRACT_RANGE = [0.35, 1.0];
export const NOISE_RANGE = [0.12, 0.03];

const lerp = (a: number, b: number, x: number) => a + (b - a) * x;

/** Fill `out` from the smooth breath level (0 out .. 1 in). */
export function breathParams(level: number, dt: number, radius: number, out: StepParams): StepParams {
  const x = level < 0 ? 0 : level > 1 ? 1 : level;
  const s = x * x * (3 - 2 * x);
  out.dt = dt;
  out.k = lerp(K_RANGE[0], K_RANGE[1], s);
  out.fric = Math.pow(0.5, dt / lerp(THALF_RANGE[0], THALF_RANGE[1], s));
  out.attract = lerp(ATTRACT_RANGE[0], ATTRACT_RANGE[1], s);
  out.noise = lerp(NOISE_RANGE[0], NOISE_RANGE[1], s);
  out.radius = radius;
  return out;
}

export function newStepParams(): StepParams {
  return { dt: 0, fric: 1, k: 0, attract: 1, noise: 0, radius: RADIUS, ax: 0, ay: CENTER_Y, az: 0, aStr: 0, cx: 0, cy: 0, cz: 0, cStr: 0, ripR: 0, ripA: 0 };
}

/**
 * Matrix seeds checked with the harness to form creatures. The garden drifts
 * from one to the next: hold MATRIX_HOLD s, then blend over MATRIX_BLEND s.
 */
export const MATRIX_SEEDS = [11, 3, 23, 8, 13, 17];
export const MATRIX_HOLD = 40;
export const MATRIX_BLEND = 20;

/** a_ij in [-1, 1], with self-attraction biased positive (blobs form). */
export function makeMatrix(rnd: () => number): Float32Array {
  const m = new Float32Array(SPECIES * SPECIES);
  for (let i = 0; i < SPECIES; i++) {
    for (let j = 0; j < SPECIES; j++) {
      m[i * SPECIES + j] = i === j ? 0.3 + 0.7 * rnd() : 2 * rnd() - 1;
    }
  }
  return m;
}

/** Interpolated matrix at world time t (s). No allocation. */
export function matrixAt(mats: Float32Array[], t: number, out: Float32Array): Float32Array {
  const period = MATRIX_HOLD + MATRIX_BLEND;
  const k = Math.floor(t / period);
  const local = t - k * period;
  const a = mats[k % mats.length];
  const b = mats[(k + 1) % mats.length];
  let f = local <= MATRIX_HOLD ? 0 : (local - MATRIX_HOLD) / MATRIX_BLEND;
  f = f * f * (3 - 2 * f);
  for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * f;
  return out;
}
