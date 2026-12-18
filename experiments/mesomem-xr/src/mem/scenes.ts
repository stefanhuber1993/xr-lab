/**
 * Initial configurations. Everything in σ units; the sim's local frame has the
 * membrane normal along +z for the patch (z points at the viewer after placement).
 */
import { gauss, type MembraneSim } from './sim.js';

export const SceneId = { patch: 'patch', assembly: 'assembly', sheet: 'sheet' } as const;
export type SceneIdT = (typeof SceneId)[keyof typeof SceneId];

/** Per-scene defaults that the UI may override. */
export interface SceneSetup {
  kT: number;
  /** Drawn bead diameter in σ (lammps-live: particle_radius 0.5 → diameter 1σ everywhere;
   *  the patch's 'diameter 2' there only sets the rotational inertia). */
  drawDiameter: number;
  /** Size of one σ in metres. */
  sigmaM: number;
  inertia: number;
}

export const SCENE_DEFAULTS: Record<SceneIdT, SceneSetup> = {
  // Repo patch: sphere radius σ (diameter 2σ) → I = (2/5) m σ².
  patch: { kT: 0.03, drawDiameter: 1, sigmaM: 0.1, inertia: 0.4 },
  assembly: { kT: 0.2, drawDiameter: 1, sigmaM: 0.06, inertia: 0.1 },
  sheet: { kT: 0.05, drawDiameter: 1, sigmaM: 0.06, inertia: 0.1 },
};

/** Hexagonal patch: centre + n_rings rings at spacing a, in the xy-plane, directors +z. */
export function hexPatch(sim: MembraneSim, nRings = 1, a = 1.0): void {
  const pts: number[] = [];
  for (let q = -nRings; q <= nRings; q++) {
    for (let r = -nRings; r <= nRings; r++) {
      const s = -q - r;
      if (Math.abs(s) > nRings) continue;
      pts.push(a * (q + r / 2), a * (r * Math.sqrt(3) / 2), 0);
    }
  }
  // centre first
  const n = pts.length / 3;
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (i, j) => Math.hypot(pts[3 * i], pts[3 * i + 1]) - Math.hypot(pts[3 * j], pts[3 * j + 1]),
  );
  sim.resize(n);
  sim.periodic[0] = sim.periodic[1] = sim.periodic[2] = false;
  order.forEach((src, k) => {
    sim.pos[3 * k] = pts[3 * src];
    sim.pos[3 * k + 1] = pts[3 * src + 1];
    sim.pos[3 * k + 2] = 0;
    sim.dir[3 * k + 2] = 1;
  });
}

/** Thermal velocities for temperature kT. */
export function thermalize(sim: MembraneSim, kT: number): void {
  const sv = Math.sqrt(kT / sim.mass), sw = Math.sqrt(kT / sim.inertia);
  for (let k = 0; k < 3 * sim.n; k++) {
    sim.vel[k] = sv * gauss();
    sim.omg[k] = sw * gauss();
  }
  // ω ⊥ n
  for (let i = 0; i < sim.n; i++) {
    const k = 3 * i;
    const d = sim.omg[k] * sim.dir[k] + sim.omg[k + 1] * sim.dir[k + 1] + sim.omg[k + 2] * sim.dir[k + 2];
    for (let a = 0; a < 3; a++) sim.omg[k + a] -= d * sim.dir[k + a];
  }
  sim.zeroMomentum();
}
