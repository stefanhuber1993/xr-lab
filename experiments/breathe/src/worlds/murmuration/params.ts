/**
 * Murmuration: shared constants and the breath -> flock-parameter mapping.
 * Pure TS (no three.js, no DOM): used by the GPU world, the CPU fallback and
 * the Node harness (tools/murmuration-check.ts).
 */

/** Spatial hash. Cell size = neighbour radius. */
export const HASH_BITS = 16;
export const HASH_SIZE = 1 << HASH_BITS;
export const CAP = 12; // boids stored per bucket

/** Flock home: centre of the soft bounding ellipsoid, sky frame (m). */
export const CENTRE = { x: 0, y: 27, z: 0 };
/** Packing box for the unorm16 readback (m). */
export const PACK_MIN = [-80, -20, -80] as const;
export const PACK_RANGE = [160, 100, 160] as const;

/** Number of floats in the uniform block (keep in sync with the WGSL struct U). */
export const U_FLOATS = 36;

export interface FlockParams {
  rNb: number; // neighbour radius (alignment, cohesion), = cell size
  rSep: number; // separation radius
  kAlign: number;
  kCoh: number;
  kSep: number;
  kNoise: number;
  noiseF: number; // spatial frequency of the flow field (1/m)
  kGather: number; // global spring towards the centre
  kSwirl: number; // tangential vortex acceleration around the vertical axis
  speed0: number; // preferred speed m/s
  kSpeed: number;
  kBound: number;
  boundR: number; // ellipsoid horizontal radius
  boundH: number; // ellipsoid vertical half-height
  maxNb: number; // neighbours considered per boid
  cy: number; // centre height
}

const mix = (a: number, b: number, g: number) => a + (b - a) * g;

/**
 * g = smoothed breath level (0 = fully out, 1 = fully in).
 * Inhale: alignment + cohesion + a gentle global gather and swirl -> a dense
 * vortex overhead. Exhale: separation + flow noise up, cohesion down, bounds
 * wide -> the flock unfurls across the sky.
 */
export function flockParams(g: number, out: FlockParams): FlockParams {
  const g2 = g * g;
  out.rNb = 1.8;
  out.rSep = 0.9;
  out.kAlign = mix(0.6, 2.6, g);
  out.kCoh = mix(0.15, 1.3, g);
  out.kSep = mix(5.0, 1.6, g);
  out.kNoise = mix(4.0, 0.8, g);
  out.noiseF = 0.09;
  out.kGather = mix(0.0, 0.22, g2);
  out.kSwirl = mix(0.3, 1.5, g);
  out.speed0 = mix(5.0, 5.5, g);
  out.kSpeed = 1.2;
  out.kBound = 2.5;
  out.boundR = mix(32, 16, g);
  out.boundH = mix(12, 7, g);
  out.maxNb = 20;
  out.cy = mix(CENTRE.y, CENTRE.y - 3, g);
  return out;
}

export function newParams(): FlockParams {
  return flockParams(0.5, {} as FlockParams);
}

/** Initial state: a loose cloud around the centre, heading round the vertical axis. */
export function seedFlock(n: number, rnd: () => number, pos: Float32Array, vel: Float32Array): void {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 4 + 14 * Math.sqrt(rnd());
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const y = CENTRE.y + (rnd() - 0.5) * 10;
    pos[i * 4] = x; pos[i * 4 + 1] = y; pos[i * 4 + 2] = z; pos[i * 4 + 3] = 0;
    const s = 5;
    vel[i * 4] = -Math.sin(a) * s + (rnd() - 0.5);
    vel[i * 4 + 1] = (rnd() - 0.5) * 0.5;
    vel[i * 4 + 2] = Math.cos(a) * s + (rnd() - 0.5);
    vel[i * 4 + 3] = 0;
  }
}

/** Fast-timescale inputs: hawk (controller ray), shockwave (flick), jitter (belly). */
export interface FlockExtra {
  cx: number; cz: number; // wandering flock centre (horizontal)
  hx: number; hy: number; hz: number; kPred: number; rPred: number;
  wx: number; wy: number; wz: number; wR: number; kWave: number;
  kJit: number;
}
export function newExtra(): FlockExtra {
  return { cx: CENTRE.x, cz: CENTRE.z, hx: 0, hy: -100, hz: 0, kPred: 0, rPred: 1, wx: 0, wy: -100, wz: 0, wR: 0, kWave: 0, kJit: 0 };
}
export const WAVE_WIDTH = 3;

/** Fill the uniform block (same order as the WGSL struct U). */
export function writeUniforms(f: Float32Array, u: Uint32Array, dt: number, t: number, n: number, p: FlockParams, x: FlockExtra, seed: number): void {
  f[0] = dt; f[1] = t; u[2] = n; u[3] = HASH_SIZE - 1;
  f[4] = p.rNb; f[5] = p.rSep; f[6] = p.kAlign; f[7] = p.kCoh;
  f[8] = p.kSep; f[9] = p.kNoise; f[10] = p.noiseF; f[11] = p.kGather;
  f[12] = p.kSwirl; f[13] = p.speed0; f[14] = p.kSpeed; f[15] = p.kBound;
  f[16] = x.cx; f[17] = p.cy; f[18] = x.cz; f[19] = p.boundR;
  f[20] = p.boundH; u[21] = p.maxNb; u[22] = seed; f[23] = p.noiseF * 4;
  f[24] = x.hx; f[25] = x.hy; f[26] = x.hz; f[27] = x.kPred;
  f[28] = x.rPred; f[29] = x.wx; f[30] = x.wy; f[31] = x.wz;
  f[32] = x.wR; f[33] = x.kWave; f[34] = x.kJit; f[35] = 0;
}
