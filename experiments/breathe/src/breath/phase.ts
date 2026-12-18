/**
 * Phase detector on the final level: Schmitt trigger on the velocity, with the
 * threshold scaled to the breath period, a minimum dwell of 0.8 s and a "hold"
 * state for a pause. Events fire only here, so they cannot chatter whatever
 * the source.
 */
import { clamp, type BreathEvent, type BreathPhase } from './types.js';

export class PhaseDetector {
  phase: BreathPhase = 'hold';
  phaseStart = 0;
  velocity = 0;
  rate = 5.5;
  private prevLevel = -1;
  /** Extremes of the level since the last switch (for the excursion test). */
  private hi = 0;
  private lo = 1;
  /** Minimum excursion from the last extreme for a flip (level units). */
  excursion = 0.015;
  private quietS = 0;
  private lastInhaleT = -1;
  private readonly periods: number[] = [];
  private readonly durs: Record<BreathPhase, number[]> = { inhale: [], exhale: [], hold: [] };
  readonly fired: BreathEvent[] = [];

  minDwell = 0.8;
  holdAfter = 1.2;

  /**
   * `velocity` (level units/s) is supplied by the caller: the sensor's
   * position derivative, which, unlike d(level)/dt, is ~0 during a pause.
   * Returns events fired this step (array reused).
   */
  update(level: number, velocity: number, dt: number, t: number, periodHint: number): BreathEvent[] {
    this.fired.length = 0;
    if (dt <= 0) return this.fired;
    if (this.prevLevel < 0) this.prevLevel = level;
    const v = velocity;
    this.prevLevel = level;
    const T = clamp(this.periods.length >= 2 ? 60 / this.rate : periodHint, 1.5, 20);
    // Velocity smoothing scales with the period: ~1 % phase lag at any rate.
    const tauV = clamp(0.02 * T, 0.08, 0.3);
    this.velocity += (1 - Math.exp(-dt / tauV)) * (v - this.velocity);

    const vth = (0.15 * Math.PI) / T; // 15 % of a sinusoid's peak velocity
    const vel = this.velocity;
    this.quietS = Math.abs(vel) < 0.35 * vth ? this.quietS + dt : 0;
    if (level > this.hi) this.hi = level;
    if (level < this.lo) this.lo = level;
    if (t - this.phaseStart < this.minDwell) return this.fired;

    const ex = this.excursion;
    if (this.phase !== 'inhale' && vel > vth && level > this.lo + ex) {
      if (this.phase === 'exhale' || this.lastStart === 'exhaleStart') this.fireExtreme('trough');
      this.switchTo('inhale', t);
      if (this.fireStart('inhaleStart')) this.countInhale(t);
    } else if (this.phase !== 'exhale' && vel < -vth && level < this.hi - ex) {
      if (this.phase === 'inhale' || this.lastStart === 'inhaleStart') this.fireExtreme('peak');
      this.switchTo('exhale', t);
      this.fireStart('exhaleStart');
    } else if (this.phase !== 'hold' && this.quietS > this.holdAfter) {
      this.fireExtreme(this.phase === 'inhale' ? 'peak' : 'trough');
      this.switchTo('hold', t);
    }
    return this.fired;
  }

  // Invariants: inhaleStart/exhaleStart strictly alternate, and so do
  // peak/trough. A hold that resumes in the same direction fires nothing.
  private lastStart: 'inhaleStart' | 'exhaleStart' | null = null;
  private lastExtreme: 'peak' | 'trough' | null = null;

  private fireStart(e: 'inhaleStart' | 'exhaleStart'): boolean {
    if (this.lastStart === e) return false;
    this.lastStart = e;
    this.fired.push(e);
    return true;
  }

  private fireExtreme(e: 'peak' | 'trough'): void {
    if (this.lastExtreme === e) return;
    this.lastExtreme = e;
    this.fired.push(e);
  }

  private countInhale(t: number): void {
    if (this.lastInhaleT >= 0) {
      const per = t - this.lastInhaleT;
      if (per > 1.4 && per < 30) {
        this.periods.push(per);
        if (this.periods.length > 4) this.periods.shift();
        const s = [...this.periods].sort((a, b) => a - b);
        this.rate = 60 / s[Math.floor(s.length / 2)];
      }
    }
    this.lastInhaleT = t;
  }

  private switchTo(p: BreathPhase, t: number): void {
    const d = this.durs[this.phase];
    d.push(t - this.phaseStart);
    if (d.length > 3) d.shift();
    this.phase = p;
    this.phaseStart = t;
    this.hi = this.lo = this.prevLevel;
  }

  progress(t: number, periodHint: number): number {
    const T = this.periods.length >= 2 ? 60 / this.rate : periodHint;
    const d = this.durs[this.phase];
    const def = this.phase === 'inhale' ? 0.4 * T : this.phase === 'exhale' ? 0.6 * T : 2;
    const exp = d.length ? d.reduce((a, b) => a + b, 0) / d.length : def;
    return clamp((t - this.phaseStart) / Math.max(exp, 0.5), 0, 0.999);
  }
}
