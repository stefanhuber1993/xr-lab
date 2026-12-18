/**
 * Guided breathing: a smooth cycle at a fixed rate (default 5.5 breaths/min,
 * "resonance breathing"), 40 % inhale and 60 % exhale, cosine-eased.
 * `syncTo` lets it shadow another signal so a handover has no jump.
 */
export class Pacer {
  /** Position in the cycle, 0..1. Inhale is [0, inhaleFrac). */
  u = 0;
  constructor(public bpm = 5.5, public inhaleFrac = 0.4) {}

  get period(): number { return 60 / this.bpm; }

  advance(dt: number): void {
    this.u = (this.u + dt / this.period) % 1;
  }

  get inhaling(): boolean { return this.u < this.inhaleFrac; }

  get level(): number {
    const f = this.inhaleFrac;
    return this.u < f
      ? 0.5 - 0.5 * Math.cos((Math.PI * this.u) / f)
      : 0.5 + 0.5 * Math.cos((Math.PI * (this.u - f)) / (1 - f));
  }

  /** Jump the cycle to the point where level = L, rising or falling. */
  syncTo(level: number, rising: boolean): void {
    const L = Math.min(Math.max(level, 0), 1);
    const th = Math.acos(1 - 2 * L) / Math.PI; // 0..1, where the inhale curve reaches L
    const f = this.inhaleFrac;
    this.u = rising ? th * f : f + (1 - th) * (1 - f);
  }
}
