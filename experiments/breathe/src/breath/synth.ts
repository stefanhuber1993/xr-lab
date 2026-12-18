/**
 * Synthetic belly-controller signal for tests and for the emulator
 * (?breath=synth). Asymmetric breathing (40 % in, 60 % out) along a tilted
 * axis, plus white tracking noise, heartbeat, slow drift, tracking dropouts
 * (emulated poses that wander) and sudden posture shifts.
 */
import type { RawSample } from './types.js';

type Sched = number | ((t: number) => number);
const val = (s: Sched, t: number) => (typeof s === 'function' ? s(t) : s);

export interface SynthOpts {
  bpm: Sched;
  /** Peak-to-trough excursion (m). */
  ampM: Sched;
  inhaleFrac: number;
  /** Pause after the inhale (s), e.g. box breathing. */
  pauseIn: number;
  /** Pause after the exhale (s): the natural end-expiratory pause. */
  pauseOut: number;
  axis: [number, number, number];
  base: [number, number, number];
  noiseM: number;
  heartAmpM: number;
  heartHz: number;
  driftMps: [number, number, number];
  /** [t0, t1] intervals of lost tracking. */
  dropouts: Array<[number, number]>;
  /** Posture shifts: displacement d (m) applied over dur seconds from t. */
  shifts: Array<{ t: number; d: [number, number, number]; dur: number }>;
  /** Intervals with no breathing at all (apnoea / sensor on a table). */
  still: Array<[number, number]>;
  seed: number;
}

export const DEFAULT_SYNTH: SynthOpts = {
  bpm: 6,
  ampM: 0.008,
  inhaleFrac: 0.4,
  pauseIn: 0,
  pauseOut: 0,
  axis: [0.25, 0.93, 0.27],
  base: [0.1, 0.55, -0.2],
  noiseM: 0.0004,
  heartAmpM: 0.00015,
  heartHz: 1.15,
  driftMps: [0.0002, -0.0001, 0.00015],
  dropouts: [],
  shifts: [],
  still: [],
  seed: 1,
};

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SynthBreather {
  readonly o: SynthOpts;
  private u = 0;
  private lastT = -1;
  private readonly rnd: () => number;
  private readonly imu = [0, 0, 0];
  /** Ground-truth breath level 0..1 of the last sample. */
  truth = 0.5;

  constructor(opts: Partial<SynthOpts> = {}) {
    this.o = { ...DEFAULT_SYNTH, ...opts };
    const a = this.o.axis;
    const n = Math.hypot(a[0], a[1], a[2]);
    this.o.axis = [a[0] / n, a[1] / n, a[2] / n];
    this.rnd = mulberry32(this.o.seed);
  }

  private gauss(): number {
    const u = Math.max(this.rnd(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.rnd());
  }

  private inAny(list: Array<[number, number]>, t: number): boolean {
    for (const [a, b] of list) if (t >= a && t < b) return true;
    return false;
  }

  sample(t: number): RawSample {
    const o = this.o;
    const dt = this.lastT < 0 ? 0 : t - this.lastT;
    this.lastT = t;
    const still = this.inAny(o.still, t);
    // The cycle u in [0,1) has four parts: inhale, pause-in, exhale, pause-out.
    // bpm sets the whole period; pauses take fixed seconds out of it.
    const period = 60 / val(o.bpm, t);
    if (!still) this.u = (this.u + dt / period) % 1;
    const pi = Math.min(o.pauseIn / period, 0.4), po = Math.min(o.pauseOut / period, 0.4);
    const move = 1 - pi - po;
    const fi = o.inhaleFrac * move, fe = (1 - o.inhaleFrac) * move;
    const u = this.u;
    let L: number;
    if (u < fi) L = 0.5 - 0.5 * Math.cos((Math.PI * u) / fi);
    else if (u < fi + pi) L = 1;
    else if (u < fi + pi + fe) L = 0.5 + 0.5 * Math.cos((Math.PI * (u - fi - pi)) / fe);
    else L = 0;
    this.truth = L;
    const disp = val(o.ampM, t) * (L - 0.5);
    const heart = o.heartAmpM * Math.sin(2 * Math.PI * o.heartHz * t);
    const p = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      p[k] = o.base[k] + o.driftMps[k] * t + (disp + heart) * o.axis[k] + o.noiseM * this.gauss();
    }
    for (const s of o.shifts) {
      const w = Math.min(Math.max((t - s.t) / s.dur, 0), 1);
      const e = w * w * (3 - 2 * w);
      for (let k = 0; k < 3; k++) p[k] += e * s.d[k];
    }
    const emulated = this.inAny(o.dropouts, t);
    if (emulated) {
      // IMU dead reckoning: the reported position wanders off.
      for (let k = 0; k < 3; k++) { this.imu[k] += dt * 0.02 * this.gauss(); p[k] += this.imu[k]; }
    } else {
      this.imu[0] = this.imu[1] = this.imu[2] = 0;
    }
    return { t, x: p[0], y: p[1], z: p[2], emulated };
  }
}
