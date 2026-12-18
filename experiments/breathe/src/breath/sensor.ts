/**
 * Belly-controller position -> breath signal. Pipeline (fixed 50 Hz grid):
 *
 *   validity -> "effective position" (gaps and fast moves frozen out via an offset)
 *   -> resample to 50 Hz -> high-pass 0.05 Hz per axis -> PCA axis (20 s)
 *   -> projection -> low-pass 0.7 Hz -> mean/RMS normalisation -> level 0..1
 *
 * plus an internal cycle detector (rate, regularity) and a confidence 0..1.
 *
 * The offset trick: while samples are invalid (tracking lost, a jump, a
 * posture shift faster than any breath), the effective position is held. When
 * valid data returns, the offset absorbs the difference, so the filters see a
 * continuous signal and never ring from a step.
 */
import { Biquad } from './biquad.js';
import { MotionAxis } from './pca.js';
import { clamp, smoothstep, type RawSample } from './types.js';

export const FS = 50;
const DT = 1 / FS;

export interface SensorParams {
  hpHz: number;
  lpHz: number;
  /** Lowest adaptive low-pass cutoff, for slow breathing. */
  lpMinHz: number;
  pcaTau: number;
  /** One-frame jump that marks a sample invalid (m). */
  jumpM: number;
  /** Speed above which motion is "not breathing" (m/s), lower bound. */
  fastMinMps: number;
  /** A gap in samples longer than this re-seeds everything (s). */
  gapReseedS: number;
}

export const DEFAULT_SENSOR: SensorParams = {
  hpHz: 0.05,
  lpHz: 0.7,
  lpMinHz: 0.4,
  pcaTau: 20,
  jumpM: 0.02,
  fastMinMps: 0.04,
  gapReseedS: 1.0,
};

const RING = 32; // ~0.45 s at 72 Hz

export class BreathSensor {
  // ---- latest outputs (at the 50 Hz grid) ----
  /** Projection of the high-passed position on the breath axis (m), before low-pass. */
  raw = 0;
  /** Low-passed projection (m). */
  filtered = 0;
  level = 0.5;
  depthMm = 0;
  confidence = 0;
  /** EMA of sample validity (1 = all valid). */
  tracking = 0;
  /** Internal cycle-detector rate (bpm), 0 until two cycles were seen. */
  rate = 0;
  /**
   * Breath velocity in level units per second, from the derivative of the
   * low-passed position (no high-pass), projected on the axis. Unlike the
   * level it is ~0 during a pause, so phase detection uses it.
   */
  velLevel = 0;
  private readonly lpv: Biquad[];
  private readonly prevLp = new Float64Array(3);
  private velM = 0;
  /** Estimated noise std of `level` after filtering (level units). */
  levelNoise = 0;
  private resVar = 0;
  /** Coefficient of variation of the last periods. */
  cv = 1;
  valid = false;
  /** Time of the latest grid sample. */
  t = 0;

  // ---- tracking statistics (for the on-device report) ----
  totalS = 0;
  invalidS = 0;
  emulatedS = 0;
  lossEvents = 0;
  longestLossS = 0;
  private lossStart = -1;

  readonly axis: MotionAxis;
  private readonly hp: Biquad[];
  private readonly lp: Biquad;
  private started = false;
  private lastT = 0;
  private gridT = 0;
  private wasValid = false;
  // raw and effective positions
  private readonly lastRaw = new Float64Array(3);
  private readonly eff = new Float64Array(3);
  private readonly lastEff = new Float64Array(3);
  private readonly offset = new Float64Array(3);
  // ring of recent (t, raw xyz, eff xyz) for speed and roll-back
  private readonly ringT = new Float64Array(RING);
  private readonly ringRaw = new Float64Array(RING * 3);
  private readonly ringEff = new Float64Array(RING * 3);
  private ringN = 0;
  private ringHead = 0;
  // normalisation
  private mean = 0;
  private varr = 0;
  private normAge = 0;
  // cycle detector
  private cycleUp = false;
  private cycleSwitchT = -1e9;
  private lastUpT = -1e9;
  private readonly periods: number[] = [];

  constructor(readonly p: SensorParams = DEFAULT_SENSOR) {
    this.axis = new MotionAxis(p.pcaTau);
    this.hp = [0, 1, 2].map(() => new Biquad('highpass', p.hpHz, FS));
    this.lp = new Biquad('lowpass', p.lpHz, FS);
    this.lpv = [0, 1, 2].map(() => new Biquad('lowpass', p.lpHz, FS));
  }

  /** Breath period estimate (s) used for adaptive time constants. */
  get period(): number {
    return this.rate > 0 ? clamp(60 / this.rate, 1.5, 20) : 8;
  }

  private reseed(x: number, y: number, z: number): void {
    this.eff[0] = x; this.eff[1] = y; this.eff[2] = z;
    this.lastEff.set(this.eff);
    this.hp[0].reset(x); this.hp[1].reset(y); this.hp[2].reset(z);
    this.lp.reset(0);
    this.lpv[0].reset(x); this.lpv[1].reset(y); this.lpv[2].reset(z);
    this.prevLp[0] = x; this.prevLp[1] = y; this.prevLp[2] = z;
  }

  private ringPush(t: number, raw: ArrayLike<number>, eff: ArrayLike<number>): void {
    const i = this.ringHead;
    this.ringT[i] = t;
    for (let k = 0; k < 3; k++) { this.ringRaw[i * 3 + k] = raw[k]; this.ringEff[i * 3 + k] = eff[k]; }
    this.ringHead = (i + 1) % RING;
    this.ringN = Math.min(this.ringN + 1, RING);
  }

  /** Index of the ring entry closest to (but not after) time t, or -1. */
  private ringAt(t: number): number {
    let best = -1;
    for (let n = 1; n <= this.ringN; n++) {
      const i = (this.ringHead - n + RING) % RING;
      best = i;
      if (this.ringT[i] <= t) break;
    }
    return best;
  }

  push(s: RawSample): void {
    const raw = [s.x, s.y, s.z];
    if (!Number.isFinite(s.x + s.y + s.z)) return;
    if (!this.started) {
      this.started = true;
      this.lastT = this.gridT = this.t = s.t;
      this.lastRaw.set(raw);
      this.offset.fill(0);
      this.reseed(s.x, s.y, s.z);
      this.axis.reset();
      this.ringPush(s.t, raw, this.eff);
      return;
    }
    const dtRaw = s.t - this.lastT;
    if (dtRaw <= 0) return;

    if (dtRaw > this.p.gapReseedS) {
      // No samples for a while (app paused, controller asleep): keep the held
      // effective position and continue from the new raw position.
      for (let k = 0; k < 3; k++) this.offset[k] = raw[k] - this.eff[k];
      this.gridT = s.t - DT;
      this.lastEff.set(this.eff);
      this.markInvalid(s.t, dtRaw, false);
    }

    // ---- validity ----
    const jump = Math.hypot(raw[0] - this.lastRaw[0], raw[1] - this.lastRaw[1], raw[2] - this.lastRaw[2]);
    let speed = 0;
    const j = this.ringAt(s.t - 0.2);
    if (j >= 0) {
      const dtj = s.t - this.ringT[j];
      if (dtj > 0.05) {
        speed = Math.hypot(
          raw[0] - this.ringRaw[j * 3], raw[1] - this.ringRaw[j * 3 + 1], raw[2] - this.ringRaw[j * 3 + 2],
        ) / dtj;
      }
    }
    // Fastest plausible breathing: pi * depth / period, with a 3x margin.
    const breathSpeed = (Math.PI * this.depthMm * 1e-3) / this.period;
    const fast = speed > Math.max(this.p.fastMinMps, 3 * breathSpeed);
    const valid = !s.emulated && jump < this.p.jumpM && !fast;

    if (valid) {
      if (!this.wasValid) for (let k = 0; k < 3; k++) this.offset[k] = raw[k] - this.eff[k];
      for (let k = 0; k < 3; k++) this.eff[k] = raw[k] - this.offset[k];
    } else if (this.wasValid && fast) {
      // The speed test sees a move ~0.2 s late: roll the held value back to
      // before it, so the leaked part becomes a short blip, not a step.
      const r = this.ringAt(s.t - 0.25);
      if (r >= 0) for (let k = 0; k < 3; k++) this.eff[k] = this.ringEff[r * 3 + k];
    }
    if (!valid) this.markInvalid(s.t, dtRaw, s.emulated);
    else this.markValid(s.t);
    this.totalS += dtRaw;
    this.wasValid = valid;
    this.valid = valid;

    // ---- resample effective position onto the 50 Hz grid ----
    while (this.gridT + DT <= s.t + 1e-9) {
      this.gridT += DT;
      const u = clamp((this.gridT - this.lastT) / dtRaw, 0, 1);
      this.stepGrid(
        this.lastEff[0] + u * (this.eff[0] - this.lastEff[0]),
        this.lastEff[1] + u * (this.eff[1] - this.lastEff[1]),
        this.lastEff[2] + u * (this.eff[2] - this.lastEff[2]),
        valid,
        this.gridT,
      );
    }
    this.lastEff.set(this.eff);
    this.lastRaw.set(raw);
    this.lastT = s.t;
    this.ringPush(s.t, raw, this.eff);
  }

  /** Call every frame even without samples, so confidence decays if the controller vanished. */
  idle(t: number): void {
    if (!this.started) return;
    const gap = t - this.lastT;
    if (gap > 0.3) {
      // No samples at all: tracking quality and confidence fall.
      const a = 1 - Math.exp(-DT / 1.0);
      while (this.gridT + DT <= t) {
        this.gridT += DT;
        this.tracking += a * (0 - this.tracking);
        this.updateConfidence(this.gridT, false);
      }
      this.valid = false;
    }
  }

  private markInvalid(t: number, dt: number, emulated: boolean): void {
    this.invalidS += dt;
    if (emulated) this.emulatedS += dt;
    if (this.lossStart < 0) { this.lossStart = t; this.lossEvents++; }
    this.longestLossS = Math.max(this.longestLossS, t - this.lossStart);
  }

  private markValid(_t: number): void {
    this.lossStart = -1;
  }

  private stepGrid(x: number, y: number, z: number, valid: boolean, t: number): void {
    this.t = t;
    const hx = this.hp[0].step(x);
    const hy = this.hp[1].step(y);
    const hz = this.hp[2].step(z);
    if (valid) this.axis.push(hx, hy, hz, DT);
    const a = this.axis.axis;
    const p = a[0] * hx + a[1] * hy + a[2] * hz;
    this.raw = p;
    // Low-pass cutoff follows the breath rate: 0.4 Hz for slow breathing (more
    // jitter rejection, where slow breaths have the smallest velocities), lpHz
    // around 15-20 bpm, up to 1 Hz for fast breathing (a fixed 0.7 Hz lags
    // > 300 ms at 30 bpm).
    if (this.rate > 0) {
      const fc = clamp(2.5 * (this.rate / 60) + 0.15, this.p.lpMinHz, 1.0);
      if (Math.abs(fc - this.lp.fc) > 0.02) this.lp.design(this.lp.fc + 0.25 * (fc - this.lp.fc));
    }
    const f = this.lp.step(p);
    this.filtered = f;

    // Velocity: d/dt of the low-passed position per axis, then projected.
    let vp = 0;
    const pos = [x, y, z];
    for (let k = 0; k < 3; k++) {
      if (Math.abs(this.lpv[k].fc - this.lp.fc) > 1e-6) this.lpv[k].design(this.lp.fc);
      const l = this.lpv[k].step(pos[k]);
      vp += a[k] * (l - this.prevLp[k]) * FS;
      this.prevLp[k] = l;
    }
    this.velM = valid ? vp : 0;

    // Mean and RMS over ~2.5 breaths (uniform average while warming up).
    this.normAge += DT;
    const tau = clamp(2.5 * this.period, 8, 30);
    const al = Math.max(DT / tau, DT / this.normAge);
    if (valid) {
      this.mean += al * (f - this.mean);
      const d = f - this.mean;
      this.varr += al * (d * d - this.varr);
    }
    const rms = Math.sqrt(this.varr);
    // Noise: what the low-pass removed (white jitter, mostly). The part that
    // survives the low-pass scales with sqrt(fc / Nyquist).
    const res = p - f;
    this.resVar += (DT / 5) * (res * res - this.resVar);
    const passed = Math.sqrt(this.resVar * (this.lp.fc / (FS / 2)));
    this.levelNoise = passed / (2 * 1.25 * rms + 1e-4);
    this.depthMm = 2 * Math.SQRT2 * rms * 1000;
    const xn = (f - this.mean) / (1.25 * rms + 5e-5);
    this.velLevel = this.velM / (2.5 * rms + 1e-4);
    this.level = 0.5 + 0.5 * softclip(xn);

    // Cycle detector on the normalised signal: Schmitt +-0.4, 0.8 s dwell.
    if (t - this.cycleSwitchT > 0.8) {
      if (!this.cycleUp && xn > 0.4) {
        this.cycleUp = true;
        this.cycleSwitchT = t;
        const per = t - this.lastUpT;
        if (per > 1.4 && per < 25) {
          this.periods.push(per);
          if (this.periods.length > 5) this.periods.shift();
        }
        this.lastUpT = t;
        this.updateRate();
      } else if (this.cycleUp && xn < -0.4) {
        this.cycleUp = false;
        this.cycleSwitchT = t;
      }
    }

    const ta = 1 - Math.exp(-DT / 1.0);
    this.tracking += ta * ((valid ? 1 : 0) - this.tracking);
    this.updateConfidence(t, valid);
  }

  private updateRate(): void {
    const n = this.periods.length;
    if (n < 2) return;
    const last = this.periods.slice(-4);
    const sorted = [...last].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    this.rate = 60 / med;
    const m = last.reduce((s, v) => s + v, 0) / last.length;
    const sd = Math.sqrt(last.reduce((s, v) => s + (v - m) * (v - m), 0) / last.length);
    this.cv = sd / m;
  }

  private updateConfidence(t: number, valid: boolean): void {
    const qTrack = smoothstep(0.5, 0.9, this.tracking);
    const qAmp = smoothstep(0.5, 1.5, this.depthMm);
    const qReg = this.periods.length >= 2 ? 1 - smoothstep(0.25, 0.6, this.cv) : 0.3;
    const since = t - this.lastUpT;
    const qAlive = 1 - smoothstep(1.6 * this.period, 3 * this.period, since);
    const qRate = this.rate === 0 ? 0.5 : smoothstep(2.5, 3.5, this.rate) * (1 - smoothstep(38, 45, this.rate));
    const target = qTrack * qAmp * qAlive * qRate * (0.4 + 0.6 * qReg) * (valid ? 1 : 0.5);
    // Fall fast, rise slowly.
    const tau = target < this.confidence ? 0.4 : 1.5;
    this.confidence += (1 - Math.exp(-DT / tau)) * (target - this.confidence);
  }
}

/** Smooth saturation to (-1, 1), ~identity for |x| < 0.6. */
export function softclip(x: number): number {
  return x / Math.pow(1 + Math.pow(Math.abs(x), 4), 0.25);
}
