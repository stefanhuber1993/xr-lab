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
  /** MD steps per rendered frame (CPU budget). */
  steps: number;
  /** MD steps per rendered frame on WebGPU. */
  gpuSteps: number;
}

export const SCENE_DEFAULTS: Record<SceneIdT, SceneSetup> = {
  // Repo patch: sphere radius σ (diameter 2σ) → I = (2/5) m σ²; drawn at diameter 1σ.
  patch: { kT: 0.03, drawDiameter: 1, sigmaM: 0.1, inertia: 0.4, steps: 12, gpuSteps: 12 },
  // σ is recomputed from the room volume (repo density); 1500 beads ≈ 2 ms/step on a Mac.
  assembly: { kT: 0.2, drawDiameter: 1, sigmaM: 0.12, inertia: 0.1, steps: 2, gpuSteps: 12 },
  // 24×24 at a = 0.8 (repo mesomem_sheet); cell ≈ 1.5 m at σ = 8 cm.
  sheet: { kT: 0.02, drawDiameter: 1, sigmaM: 0.08, inertia: 0.1, steps: 4, gpuSteps: 12 },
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

/** Random gas of n beads in the box [0,Lx]×[0,Ly]×[0,Lz] (σ), min separation `minSep`, random directors. */
export function randomFill(sim: MembraneSim, n: number, Lx: number, Ly: number, Lz: number, minSep = 0.9): void {
  sim.resize(n);
  const cell = minSep;
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number, z: number) => (Math.floor(x / cell) * 73856093) ^ (Math.floor(y / cell) * 19349663) ^ (Math.floor(z / cell) * 83492791);
  let placed = 0;
  for (let tries = 0; placed < n && tries < n * 400; tries++) {
    const x = 0.5 + Math.random() * (Lx - 1), y = 0.5 + Math.random() * (Ly - 1), z = 0.5 + Math.random() * (Lz - 1);
    let ok = true;
    for (let dx = -1; dx <= 1 && ok; dx++)
      for (let dy = -1; dy <= 1 && ok; dy++)
        for (let dz = -1; dz <= 1 && ok; dz++) {
          const list = grid.get(key(x + dx * cell, y + dy * cell, z + dz * cell));
          if (!list) continue;
          for (const j of list) {
            const ex = x - sim.pos[3 * j], ey = y - sim.pos[3 * j + 1], ez = z - sim.pos[3 * j + 2];
            if (ex * ex + ey * ey + ez * ez < minSep * minSep) { ok = false; break; }
          }
        }
    if (!ok) continue;
    sim.pos[3 * placed] = x; sim.pos[3 * placed + 1] = y; sim.pos[3 * placed + 2] = z;
    let a = gauss(), b = gauss(), c = gauss();
    const l = Math.hypot(a, b, c) || 1;
    a /= l; b /= l; c /= l;
    sim.dir[3 * placed] = a; sim.dir[3 * placed + 1] = b; sim.dir[3 * placed + 2] = c;
    const k = key(x, y, z);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(placed);
    placed++;
  }
  if (placed < n) sim.resize(placed); // (resize clears; refill would be needed — only hit at absurd densities)
  sim.periodic[0] = sim.periodic[1] = sim.periodic[2] = false;
}

/**
 * Flat hexagonal sheet in the xy-plane, periodic in x and y, directors +z.
 * nRows must be even for the hex lattice to tile. Box Lx = nCols·a, Ly = nRows·a·√3/2.
 */
export function hexSheet(sim: MembraneSim, nCols: number, nRows: number, a: number): void {
  const n = nCols * nRows;
  sim.resize(n);
  const dy = (a * Math.sqrt(3)) / 2;
  let k = 0;
  for (let r = 0; r < nRows; r++)
    for (let c = 0; c < nCols; c++, k++) {
      sim.pos[3 * k] = (c + 0.5 * (r % 2) + 0.25) * a;
      sim.pos[3 * k + 1] = (r + 0.5) * dy;
      sim.pos[3 * k + 2] = 0;
      sim.dir[3 * k + 2] = 1;
    }
  sim.L[0] = nCols * a;
  sim.L[1] = nRows * dy;
  sim.L[2] = 1e9;
  sim.periodic[0] = sim.periodic[1] = true;
  sim.periodic[2] = false;
}
