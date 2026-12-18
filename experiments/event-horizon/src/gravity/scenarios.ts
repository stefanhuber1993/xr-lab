/**
 * Initial conditions. Dust state is 8 floats per particle:
 * pos.xyz, heat, vel.xyz, seed.
 */
import type { Bodies } from './bodies.js';
import { HALO_RC, HALO_V0 } from './layout.js';

/** Circular speed² from the halo alone at radius r. */
const haloV2 = (r: number) => (HALO_V0 * HALO_V0 * r * r) / (r * r + HALO_RC * HALO_RC);

type V3 = [number, number, number];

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

/**
 * A thin two-armed disk in near-circular orbits around mass `gm` at `c`.
 * Orbital speed uses the central mass plus `extraGm` of enclosed mass so
 * a binary's circumbinary disk orbits correctly.
 */
function disk(
  s: Float32Array, i0: number, i1: number, c: V3, gm: number, rIn: number, rOut: number,
  r: () => number, arms = 2, tilt = 0, vc: V3 = [0, 0, 0],
): void {
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  for (let i = i0; i < i1; i++) {
    // Exponential-ish radial profile between rIn and rOut.
    const u = r();
    const rad = rIn + (rOut - rIn) * Math.pow(u, 1.6);
    const arm = Math.floor(r() * arms);
    const spiral = Math.log(rad / rIn) * 2.2; // logarithmic spiral
    const spread = 0.35 + 0.5 * r() * r();
    const phi = (arm * 2 * Math.PI) / arms + spiral + gauss(r) * spread;
    const h = gauss(r) * 0.012 * (0.4 + rad / rOut);
    const x = Math.cos(phi) * rad;
    let z = Math.sin(phi) * rad, y = h;
    const vk = Math.sqrt(gm / rad + haloV2(rad)) * (0.97 + 0.04 * r());
    let vx = -Math.sin(phi) * vk + gauss(r) * 0.006, vz = Math.cos(phi) * vk + gauss(r) * 0.006, vy = gauss(r) * 0.003;
    // Tilt around x.
    [y, z] = [y * ct - z * st, y * st + z * ct];
    [vy, vz] = [vy * ct - vz * st, vy * st + vz * ct];
    const o = i * 8;
    s[o] = c[0] + x; s[o + 1] = c[1] + y; s[o + 2] = c[2] + z; s[o + 3] = 0;
    s[o + 4] = vx + vc[0]; s[o + 5] = vy + vc[1]; s[o + 6] = vz + vc[2]; s[o + 7] = r();
  }
}

export function loadScenario(name: string, s: Float32Array, n: number, bodies: Bodies, c: V3): void {
  const r = rng(1234 + name.length);
  bodies.clear();
  const tilt = 0.3; // lean the disk towards the viewer a little
  if (name === 'binary') {
    // Two black holes in a circular orbit; a circumbinary disk around them.
    // The inspiral drag merges them after about a minute.
    const gm = 0.008, a = 0.22;
    const v = Math.sqrt((2 * gm) / a) / 2;
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    for (const sgn of [1, -1]) {
      const b = bodies.add('bh', [c[0] + (sgn * a) / 2, c[1], c[2]], [0, -sgn * v * st, sgn * v * ct], gm);
      if (b) { b.axis[0] = 0; b.axis[1] = ct; b.axis[2] = st; }
    }
    disk(s, 0, n, c, 2 * gm, 0.5, 0.85, r, 3, tilt);
    bodies.add('planet', [c[0] + 1.0, c[1], c[2]], [0, -Math.sqrt((2 * gm) / 1.0) * st, Math.sqrt((2 * gm) / 1.0) * ct], 0.0002, 0.08, 0.026);
  } else if (name === 'nebula') {
    // A cold, slowly turning cloud with planets drifting through it. You
    // make the black holes.
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      const rad = 0.55 * Math.cbrt(r());
      const z = r() * 2 - 1, ph = r() * 6.2831853, q = Math.sqrt(1 - z * z);
      const x = q * Math.cos(ph) * rad, y = q * Math.sin(ph) * rad * 0.7, zz = z * rad;
      // Rotation about y at 80 % of the halo's circular speed, plus curl-ish
      // noise: the cloud slowly collapses towards a disk, like a protogalaxy.
      const rc = Math.hypot(x, zz) + 1e-3;
      const w = (0.8 * Math.sqrt(haloV2(rc))) / rc;
      s[o] = c[0] + x; s[o + 1] = c[1] + y; s[o + 2] = c[2] + zz; s[o + 3] = 0;
      s[o + 4] = -zz * w + Math.sin(y * 9) * 0.006;
      s[o + 5] = Math.sin(x * 7 + zz * 5) * 0.005;
      s[o + 6] = x * w + Math.cos(y * 8) * 0.006;
      s[o + 7] = r();
    }
    const hues = [0.02, 0.1, 0.55, 0.9, 0.14];
    for (let k = 0; k < 5; k++) {
      const ph = (k / 5) * 6.2831853;
      bodies.add('planet', [c[0] + Math.cos(ph) * 0.4, c[1] + (k - 2) * 0.08, c[2] + Math.sin(ph) * 0.4],
        [-Math.sin(ph) * 0.03, 0, Math.cos(ph) * 0.03], 0.0005, hues[k], 0.022 + 0.008 * (k % 3));
    }
  } else {
    // Galaxy: a supermassive black hole with a two-armed disk and a few
    // planets plowing through it.
    const gm = 0.012;
    const bh = bodies.add('bh', [...c], [0, 0, 0], gm);
    if (bh) { bh.axis[0] = 0; bh.axis[1] = Math.cos(tilt); bh.axis[2] = Math.sin(tilt); }
    disk(s, 0, n, c, gm, 0.07, 0.6, r, 2, tilt);
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    const hues = [0.02, 0.55, 0.12];
    [0.24, 0.4, 0.68].forEach((rad, k) => {
      const ph = k * 2.1;
      const vk = Math.sqrt(gm / rad + haloV2(rad));
      const x = Math.cos(ph) * rad, z = Math.sin(ph) * rad;
      const vx = -Math.sin(ph) * vk, vz = Math.cos(ph) * vk;
      bodies.add('planet', [c[0] + x, c[1] - z * st, c[2] + z * ct], [vx, -vz * st, vz * ct], 0.00015, hues[k], 0.02 + 0.006 * k);
    });
  }
  zeroMomentum(s, n, bodies);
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
