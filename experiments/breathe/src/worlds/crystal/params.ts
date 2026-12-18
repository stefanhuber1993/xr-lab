/**
 * Breathing Crystal: shared constants and the breath -> temperature controller.
 * Pure TS (no three, no DOM): used by the GPU world, the CPU fallback and the
 * Node harness (tools/crystal-check.ts). Reduced LJ units: σ = ε = m = 1.
 */
import type { BreathFrame } from '../../breath/types.js';

/** σ in metres when drawn; cluster centre in the sky frame. */
export const SIGMA_M = 0.072;
export const CENTER_Y = 2.2;

export const SIM = {
  dt: 0.008,
  gamma: 1.0, // Langevin friction (1/τ): T relaxes in ~1 τ ≈ 0.25 s real time
  rc: 2.5,
  rMin2: 0.64, // force clamp: r² never below 0.8²
  coordR: 1.35, // coordination / q6 neighbour radius
  wallR: 13,
  /** Soft floor (σ below the centre): keeps the gas ≥ 1.4 m from the eyes even at full breath expansion. */
  floorY: -9,
  wallK: 6,
  pull: 0.1, // constant-magnitude pull to the centre (ε/σ)
  vmax: 3, // ≤ skin/2 per frame at 10 substeps (list rebuilt once per frame)
  /**
   * Heat profile: T_i = tBase + heat · (hCore + hShell · w_r + hSurf · surf_i),
   * w_r = smoothstep(rIn, rOut, |x|) (a melting front that moves inward with the breath),
   * surf_i = 1 − clamp((coord_i − 4)/6, 0, 1) (the outermost atoms boil off as gas).
   */
  hCore: 0.15, hShell: 0.55, hSurf: 0.4, rIn: 3, rOut: 9,
  /** ĉi·ĉj above this = solid-like bond; ≥ SOLID_BONDS bonds = solid-like atom. */
  bondDot: 0.7,
  solidBonds: 7,
  /** Among solid atoms with ≥ 11 neighbours: q4 ≥ q4Split → fcc, else hcp. */
  q4Split: 0.14,
  /** Exponential average of positions per frame (render + order use it). */
  avgAlpha: 0.07,
  /** Max lag of the averaged position behind the current one (trail length cap, σ). */
  avgMaxLag: 1.5,
};

/** Structure classes packed into out.w = cls·16 + bonds + speedFrac. */
/** Seed crystal: an fcc ball of SEED_N atoms at the centre, held ≤ SEED_T inside SEED_R until SEED_END s. */
export const SEED = { n: 400, r: 5.5, t: 0.25, end: 60, fade: 15 };

export const CLS = { GAS: 0, LIQUID: 1, SOLID: 2, FCC: 3, HCP: 4 } as const;

export function heatWeight(r: number, coord: number): number {
  const u = Math.min(Math.max((r - SIM.rIn) / (SIM.rOut - SIM.rIn), 0), 1);
  const surf = 1 - Math.min(Math.max((coord - 4) / 6, 0), 1);
  return SIM.hCore + SIM.hShell * u * u * (3 - 2 * u) + SIM.hSurf * surf;
}

/** Direct cell grid (no hashing): GRID³ cells of CELL σ starting at ORIGIN. */
export const GRID = 16;
export const CELL = 2.5;
export const ORIGIN = -20;
export const CAP = 32;

/** v² normalisation for the packed speed fraction in out.w. */
export const V2_SCALE = 12;

export const TEMP = {
  start: 0.85, // warm gas (was 1.15: 90 s of gas felt too long)
  floor: 0.30, // quench: nucleation needs ~0.5 Tm (Tm ≈ 0.62-0.68 for this cluster, see NOTES)
  /** Once crystalline, the floor rises to this (anneal just below Tm: domains grow, defects heal). */
  annealFloor: 0.40,
  /** Cooling per second, always on (so the arc completes even when breathing fast). */
  kAlways: 0.008,
  /** Extra cooling per second during exhale, × calm. */
  kExhale: 0.012,
  /** Peak extra temperature at full inhale (× level^1.5). */
  heat: 0.45,
};

export interface TempState {
  tBase: number;
  heat: number;
  calm: number;
}

/** T_i = tBase + heat · heatWeight(r_i, coord_i). */
export class TempController implements TempState {
  tBase = TEMP.start;
  heat = 0;
  calm = 0.5;
  /** Solid fraction from the analysis (0..1), set every ~0.5 s. */
  solidFrac = 0;

  reset(): void {
    this.tBase = TEMP.start;
    this.heat = 0;
  }

  update(dt: number, b: BreathFrame): void {
    // calm: 1 at ≤ 6 bpm, 0.35 at ≥ 14 bpm.
    const r = Math.min(Math.max((14 - b.rate) / 8, 0), 1);
    const calmTarget = 0.35 + 0.65 * r;
    this.calm += (calmTarget - this.calm) * Math.min(dt * 0.2, 1);
    let k = TEMP.kAlways;
    if (b.phase === 'exhale') k += TEMP.kExhale * this.calm;
    // quench to nucleate, then anneal: the floor rises as the crystal takes over
    const u = Math.min(Math.max((this.solidFrac - 0.3) / 0.4, 0), 1);
    const floor = TEMP.floor + (TEMP.annealFloor - TEMP.floor) * u * u * (3 - 2 * u);
    this.tBase = this.tBase - k * dt;
    if (this.tBase < floor) this.tBase = Math.min(floor, this.tBase + Math.max(floor - this.tBase, 0) * dt * 0.1 + k * dt);
    const lv = Math.min(Math.max(b.level, 0), 1);
    this.heat = TEMP.heat * Math.pow(lv, 1.5);
  }
}
