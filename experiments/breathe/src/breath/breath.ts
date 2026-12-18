/**
 * Public API of the breath module.
 *
 *   const breath = new Breath();
 *   every frame:  breath.push(sample)   (if the belly controller has a pose)
 *                 const f = breath.update(t)
 *   events:       breath.on('inhaleStart', () => ...)
 *
 * Sensor and pacer are blended by confidence (hysteresis 0.3/0.6, 4 s slew).
 * While the sensor is trusted the pacer shadows the output, so a handover to
 * the pacer continues from the same level and direction.
 */
import { PhaseDetector } from './phase.js';
import { Pacer } from './pacer.js';
import { BreathSensor } from './sensor.js';
import { newFrame, type BreathEvent, type BreathFrame, type RawSample } from './types.js';

export type BreathMode = 'auto' | 'pacer';

export class Breath {
  readonly sensor = new BreathSensor();
  readonly pacer = new Pacer(5.5);
  readonly phases = new PhaseDetector();
  readonly frame: BreathFrame = newFrame();
  mode: BreathMode = 'auto';
  /** Seconds for the sensor weight to go 0 -> 1. */
  blendS = 4;
  confOn = 0.6;
  confOff = 0.3;

  private w = 0;
  private prevPacer = -1;
  private wTarget = 0;
  private lastT = -1;
  private readonly handlers: Record<BreathEvent, Array<(f: BreathFrame) => void>> = {
    inhaleStart: [], exhaleStart: [], peak: [], trough: [],
  };

  push(s: RawSample): void {
    this.sensor.push(s);
  }

  on(ev: BreathEvent, fn: (f: BreathFrame) => void): () => void {
    this.handlers[ev].push(fn);
    return () => {
      const a = this.handlers[ev];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    };
  }

  update(t: number): BreathFrame {
    const dt = this.lastT < 0 ? 0 : Math.min(Math.max(t - this.lastT, 0), 0.1);
    this.lastT = t;
    const s = this.sensor;
    s.idle(t);

    if (this.mode === 'pacer') this.wTarget = 0;
    else if (s.confidence > this.confOn) this.wTarget = 1;
    else if (s.confidence < this.confOff) this.wTarget = 0;
    const step = dt / this.blendS;
    this.w = this.w < this.wTarget ? Math.min(this.wTarget, this.w + step) : Math.max(this.wTarget, this.w - step);

    this.pacer.advance(dt);
    const f = this.frame;
    if (this.w >= 1) {
      // Shadow: keep the pacer on the sensor's level and direction.
      const rising = this.phases.phase === 'inhale' || (this.phases.phase === 'hold' && f.level < 0.5);
      this.pacer.syncTo(s.level, rising);
    }
    const level = this.w * s.level + (1 - this.w) * this.pacer.level;
    const pl = this.pacer.level;
    const pacerVel = this.prevPacer < 0 || dt === 0 ? 0 : (pl - this.prevPacer) / dt;
    this.prevPacer = pl;
    const velocity = this.w * s.velLevel + (1 - this.w) * pacerVel;

    const periodHint = this.w > 0.5 && s.rate > 0 ? 60 / s.rate : this.pacer.period;
    // Flips need the level to move several noise-sigmas from the last extreme.
    this.phases.excursion = Math.min(Math.max(4 * this.w * s.levelNoise, 0.015), 0.1);
    const events = this.phases.update(level, velocity, dt, t, periodHint);

    f.t = t;
    f.level = level;
    f.velocity = this.phases.velocity;
    f.phase = this.phases.phase;
    f.phaseProgress = this.phases.progress(t, periodHint);
    f.rate = this.phases.rate;
    f.depth = s.depthMm;
    f.confidence = s.confidence;
    f.sensorWeight = this.w;
    f.source = this.w >= 1 ? 'sensor' : this.w <= 0 ? 'pacer' : 'blend';
    for (const e of events) for (const fn of this.handlers[e]) fn(f);
    return f;
  }
}
