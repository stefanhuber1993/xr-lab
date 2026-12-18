/**
 * Breathing Crystal: shared constants and the breath -> temperature controller.
 * Pure TS (no three, no DOM): used by the GPU world, the CPU fallback and the
 * Node harness (tools/crystal-check.ts). Reduced LJ units: σ = ε = m = 1.
 */
import type { BreathFrame } from '../../breath/types.js';

/** σ in metres when drawn; cluster centre in the sky frame. */
export const SIGMA_M = 0.04;
export const CENTER_Y = 2.3;

export const SIM = {
  dt: 0.008,
  gamma: 1.0, // Langevin friction (1/τ): T relaxes in ~1 τ ≈ 0.25 s real time
  rc: 2.5,
  rMin2: 0.64, // force clamp: r² never below 0.8²
  coordR: 1.35, // coordination / q6 neighbour radius
  wallR: 18,
  wallK: 6,
  pull: 0.1, // constant-magnitude pull to the centre (ε/σ)
  vmax: 3, // ≤ skin/2 per frame at 10 substeps (list rebuilt once per frame)
  /** Fraction of the breath heat the fully-coordinated core gets (surface gets 1). */
  coreHeat: 0.25,
  /** ĉi·ĉj above this = solid-like bond; ≥ SOLID_BONDS bonds = solid-like atom. */
  bondDot: 0.7,
  solidBonds: 7,
};

/** Direct cell grid (no hashing): GRID³ cells of CELL σ starting at ORIGIN. */
export const GRID = 16;
export const CELL = 2.5;
export const ORIGIN = -20;
export const CAP = 32;

/** v² normalisation for the packed speed fraction in out.w. */
export const V2_SCALE = 12;

export const TEMP = {
  start: 0.85, // warm gas (was 1.15: 90 s of gas felt too long)
  floor: 0.33,
  /** Cooling per second, always on (so the arc completes even when breathing fast). */
  kAlways: 0.004,
  /** Extra cooling per second during exhale, × calm. */
  kExhale: 0.012,
  /** Peak extra temperature at full inhale (× level^1.5). */
  heat: 0.4,
};

export interface TempState {
  tBase: number;
  heat: number;
  calm: number;
}

/** T_i = tBase + heat · (coreHeat + (1 - coreHeat) · surface_i). */
export class TempController implements TempState {
  tBase = TEMP.start;
  heat = 0;
  calm = 0.5;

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
    this.tBase = Math.max(TEMP.floor, this.tBase - k * dt);
    const lv = Math.min(Math.max(b.level, 0), 1);
    this.heat = TEMP.heat * Math.pow(lv, 1.5);
  }
}
