/**
 * Initial conditions, in the system's local frame (origin = system centre,
 * +y = up; the frame is placed level in the room by GravitySystem).
 * Dust state is 8 floats per particle: pos.xyz, heat, vel.xyz, seed.
 */
import type { Bodies } from './bodies.js';
import { HALO_RC, HALO_V0 } from './layout.js';

export interface ScenarioField {
  /** Isothermal halo v0² (0 = none). */
  haloV2: number;
  /** Soft spring beyond this radius pulls strays back. */
  tetherR: number;
  tetherK: number;
  /** Velocity drag, 1/s: slowly feeds black holes; ~0 keeps orbits Keplerian. */
  drag: number;
}

const HALO_V2 = HALO_V0 * HALO_V0;

/** Circular speed² from a halo alone at radius r. */
const haloCirc2 = (v02: number, r: number) => (v02 * r * r) / (r * r + HALO_RC * HALO_RC);

/** Small deterministic RNG so a reset always looks the same. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(6.2831853 * r());
}

function put(s: Float32Array, i: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, seed: number): void {
  const o = i * 8;
  s[o] = x; s[o + 1] = y; s[o + 2] = z; s[o + 3] = 0;
  s[o + 4] = vx; s[o + 5] = vy; s[o + 6] = vz; s[o + 7] = seed;
}

/**
 * A thin disk in near-circular orbits around mass `gm` at the origin, in the
 * xz plane. `arms` > 0 seeds logarithmic spiral arms; `pow` shapes the
 * radial profile (larger = more concentrated inward). `thick` is the scale
 * height at the outer edge.
 */
function disk(
  s: Float32Array, i0: number, i1: number, gm: number, rIn: number, rOut: number,
  r: () => number, opts: { arms?: number; pow?: number; thick?: number; halo?: number; jitter?: number } = {},
): void {
  const arms = opts.arms ?? 0, pow = opts.pow ?? 1.6, thick = opts.thick ?? 0.012, halo = opts.halo ?? 0, jit = opts.jitter ?? 0.006;
  for (let i = i0; i < i1; i++) {
    const rad = rIn + (rOut - rIn) * Math.pow(r(), pow);
    let phi = r() * 6.2831853;
    if (arms > 0) {
      const arm = Math.floor(r() * arms);
      phi = (arm * 2 * Math.PI) / arms + Math.log(rad / rIn) * 2.2 + gauss(r) * (0.35 + 0.5 * r() * r());
    }
    const y = gauss(r) * thick * (0.4 + (0.6 * rad) / rOut);
    const vk = Math.sqrt(gm / rad + haloCirc2(halo, rad)) * (0.985 + 0.02 * r());
    put(s, i, Math.cos(phi) * rad, y, Math.sin(phi) * rad,
      -Math.sin(phi) * vk + gauss(r) * jit, gauss(r) * jit * 0.5, Math.cos(phi) * vk + gauss(r) * jit, r());
  }
}

/** Isotropic shell of circular orbits in random planes (a sparse star field). */
function shell(s: Float32Array, i0: number, i1: number, gm: number, rIn: number, rOut: number, r: () => number, halo = 0): void {
  for (let i = i0; i < i1; i++) {
    const rad = rIn + (rOut - rIn) * r();
    const z = r() * 2 - 1, ph = r() * 6.2831853, q = Math.sqrt(1 - z * z);
    const nx = q * Math.cos(ph), ny = z, nz = q * Math.sin(ph);
    // A random direction perpendicular to the radius for the velocity.
    let tx = -nz, ty = 0, tz = nx;
    if (Math.abs(ny) > 0.9) { tx = 1; ty = 0; tz = 0; }
    const tl = Math.hypot(tx, ty, tz);
    tx /= tl; ty /= tl; tz /= tl;
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    const a = r() * 6.2831853;
    const ux = Math.cos(a) * tx + Math.sin(a) * bx, uy = Math.cos(a) * ty + Math.sin(a) * by, uz = Math.cos(a) * tz + Math.sin(a) * bz;
    const v = Math.sqrt(gm / rad + haloCirc2(halo, rad));
    put(s, i, nx * rad, ny * rad, nz * rad, ux * v, uy * v, uz * v, r());
  }
}

interface PlanetDef { name: string; au: number; mass: number; radius: number; color: number[] }

/** Mass in solar masses; radius is the drawn size (m), not to scale. */
const PLANETS: PlanetDef[] = [
  { name: 'Mercury', au: 0.39, mass: 1.66e-7, radius: 0.004, color: [0.62, 0.6, 0.58] },
  { name: 'Venus', au: 0.72, mass: 2.45e-6, radius: 0.006, color: [0.97, 0.86, 0.62] },
  { name: 'Earth', au: 1.0, mass: 3.0e-6, radius: 0.0065, color: [0.3, 0.58, 1.0] },
  { name: 'Mars', au: 1.52, mass: 3.2e-7, radius: 0.005, color: [0.95, 0.42, 0.25] },
  { name: 'Jupiter', au: 5.2, mass: 9.5e-4, radius: 0.02, color: [0.92, 0.72, 0.52] },
  { name: 'Saturn', au: 9.5, mass: 2.86e-4, radius: 0.017, color: [0.96, 0.86, 0.6] },
  { name: 'Uranus', au: 19.2, mass: 4.4e-5, radius: 0.013, color: [0.58, 0.9, 0.95] },
  { name: 'Neptune', au: 30.1, mass: 5.15e-5, radius: 0.013, color: [0.32, 0.48, 1.0] },
];

/** Compressed distances: r = 0.12 m · (a / 1 AU)^0.45. Kepler's laws still hold in the model. */
const auToM = (au: number) => 0.12 * Math.pow(au, 0.45);
export const SUN_GM = 0.004;

export function loadScenario(name: string, s: Float32Array, n: number, bodies: Bodies): ScenarioField {
  const r = rng(1234 + name.length);
  bodies.clear();
  let field: ScenarioField;

  if (name === 'solar') {
    // The Sun, eight planets with real mass ratios on circular orbits, the
    // asteroid belt, the Kuiper belt and a faint shell of comets.
    bodies.add('star', [0, 0, 0], [0, 0, 0], SUN_GM, 0.11, 0.024, [1.0, 0.82, 0.5]);
    PLANETS.forEach((p, k) => {
      const rad = auToM(p.au);
      const ph = r() * 6.2831853;
      const v = Math.sqrt(SUN_GM / rad);
      bodies.add('planet', [Math.cos(ph) * rad, 0, Math.sin(ph) * rad], [-Math.sin(ph) * v, 0, Math.cos(ph) * v],
        SUN_GM * p.mass, k / PLANETS.length, p.radius, p.color);
    });
    const nAst = Math.floor(n * 0.3), nKui = Math.floor(n * 0.45), nZod = Math.floor(n * 0.1);
    let i = 0;
    disk(s, i, (i += nAst), SUN_GM, auToM(2.1), auToM(3.3), r, { pow: 1, thick: 0.004, jitter: 0.004 });
    disk(s, i, (i += nKui), SUN_GM, auToM(30), auToM(50), r, { pow: 1.2, thick: 0.02, jitter: 0.002 });
    disk(s, i, (i += nZod), SUN_GM, 0.04, auToM(1.6), r, { pow: 1, thick: 0.002, jitter: 0.002 });
    shell(s, i, n, SUN_GM, 0.8, 1.05, r);
    field = { haloV2: 0, tetherR: 1.2, tetherK: 0.3, drag: 0.0003 };
  } else if (name === 'hole') {
    // One big black hole, a thin dense accretion disk and a sparse shell of
    // background stars far out, so lensing shows from every side.
    const gm = 0.03;
    bodies.add('bh', [0, 0, 0], [0, 0, 0], gm);
    const nDisk = Math.floor(n * 0.86);
    disk(s, 0, nDisk, gm, 0.17, 0.75, r, { pow: 1.9, thick: 0.004, jitter: 0.003 });
    shell(s, nDisk, n, gm, 1.3, 1.9, r);
    field = { haloV2: 0, tetherR: 2.1, tetherK: 0.3, drag: 0.0015 };
  } else if (name === 'binary') {
    // Two black holes in a circular orbit; a circumbinary disk beyond the
    // unstable zone (≥ 2.2 a). The inspiral merges them after ~45 s.
    const gm = 0.008, a = 0.22;
    const v = Math.sqrt((2 * gm) / a) / 2;
    for (const sgn of [1, -1]) bodies.add('bh', [(sgn * a) / 2, 0, 0], [0, 0, sgn * v], gm);
    disk(s, 0, n, 2 * gm, 0.5, 0.85, r, { arms: 3, halo: HALO_V2 });
    bodies.add('planet', [1.0, 0, 0], [0, 0, Math.sqrt((2 * gm) / 1.0 + haloCirc2(HALO_V2, 1.0))], 0.0002, 0.08, 0.02);
    field = { haloV2: HALO_V2, tetherR: 1.4, tetherK: 0.3, drag: 0.004 };
  } else if (name === 'nebula') {
    // A cold, slowly turning cloud; it settles towards a disk, like a
    // protogalaxy. You make the black holes.
    for (let i = 0; i < n; i++) {
      const rad = 0.55 * Math.cbrt(r());
      const z = r() * 2 - 1, ph = r() * 6.2831853, q = Math.sqrt(1 - z * z);
      const x = q * Math.cos(ph) * rad, y = q * Math.sin(ph) * rad * 0.7, zz = z * rad;
      const rc = Math.hypot(x, zz) + 1e-3;
      const w = (0.8 * Math.sqrt(haloCirc2(HALO_V2, rc))) / rc;
      put(s, i, x, y, zz, -zz * w + Math.sin(y * 9) * 0.006, Math.sin(x * 7 + zz * 5) * 0.005, x * w + Math.cos(y * 8) * 0.006, r());
    }
    const hues = [0.02, 0.1, 0.55, 0.9, 0.14];
    for (let k = 0; k < 5; k++) {
      const ph = (k / 5) * 6.2831853;
      bodies.add('planet', [Math.cos(ph) * 0.4, (k - 2) * 0.08, Math.sin(ph) * 0.4],
        [-Math.sin(ph) * 0.03, 0, Math.cos(ph) * 0.03], 0.0005, hues[k], 0.02 + 0.006 * (k % 3));
    }
    field = { haloV2: HALO_V2, tetherR: 1.4, tetherK: 0.3, drag: 0.004 };
  } else {
    // Galaxy: a supermassive black hole with a two-armed disk and a few
    // planets that open gaps in it.
    const gm = 0.012;
    bodies.add('bh', [0, 0, 0], [0, 0, 0], gm);
    disk(s, 0, n, gm, 0.07, 0.6, r, { arms: 2, halo: HALO_V2 });
    const hues = [0.02, 0.55, 0.12];
    [0.24, 0.4, 0.68].forEach((rad, k) => {
      const ph = k * 2.1;
      const vk = Math.sqrt(gm / rad + haloCirc2(HALO_V2, rad));
      bodies.add('planet', [Math.cos(ph) * rad, 0, Math.sin(ph) * rad], [-Math.sin(ph) * vk, 0, Math.cos(ph) * vk],
        0.00015, hues[k], 0.02 + 0.006 * k);
    });
    field = { haloV2: HALO_V2, tetherR: 1.4, tetherK: 0.3, drag: 0.004 };
  }
  zeroMomentum(s, n, bodies);
  bodies.haloV2 = field.haloV2;
  bodies.tetherR = field.tetherR;
  bodies.tetherK = field.tetherK;
  return field;
}

/** Put the bodies' centre of mass at rest (dust are massless, shift them too). */
function zeroMomentum(s: Float32Array, n: number, bodies: Bodies): void {
  let m = 0;
  const p = [0, 0, 0];
  for (const b of bodies.list) {
    if (!b.alive) continue;
    m += b.gm;
    for (let k = 0; k < 3; k++) p[k] += b.gm * b.v[k];
  }
  if (m <= 0) return;
  for (const b of bodies.list) if (b.alive) for (let k = 0; k < 3; k++) b.v[k] -= p[k] / m;
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) s[i * 8 + 4 + k] -= p[k] / m;
}
