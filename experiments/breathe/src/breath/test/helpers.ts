import { Breath } from '../breath.js';
import { SynthBreather, type SynthOpts } from '../synth.js';
import type { BreathEvent, BreathFrame } from '../types.js';

export interface Run {
  t: Float64Array;
  level: Float64Array;
  truth: Float64Array;
  conf: Float64Array;
  weight: Float64Array;
  rate: Float64Array;
  events: Array<{ t: number; e: BreathEvent }>;
  frames: BreathFrame[];
  breath: Breath;
}

export function run(opts: Partial<SynthOpts>, seconds: number, fps = 72): Run {
  const synth = new SynthBreather(opts);
  const b = new Breath();
  const n = Math.floor(seconds * fps);
  const r: Run = {
    t: new Float64Array(n), level: new Float64Array(n), truth: new Float64Array(n),
    conf: new Float64Array(n), weight: new Float64Array(n), rate: new Float64Array(n),
    events: [], frames: [], breath: b,
  };
  for (const e of ['inhaleStart', 'exhaleStart', 'peak', 'trough'] as BreathEvent[]) {
    b.on(e, (f) => r.events.push({ t: f.t, e }));
  }
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    b.push(synth.sample(t));
    const f = b.update(t);
    r.t[i] = t; r.level[i] = f.level; r.truth[i] = synth.truth;
    r.conf[i] = f.confidence; r.weight[i] = f.sensorWeight; r.rate[i] = f.rate;
  }
  return r;
}

/** True number of inhale onsets of the synthetic signal in [t0, t1). */
export function trueBreaths(r: Run, t0: number, t1: number): number {
  let n = 0;
  for (let i = 2; i < r.t.length; i++) {
    if (r.t[i] < t0 || r.t[i] >= t1) continue;
    // an inhale onset = truth starts rising after falling or resting
    const d1 = r.truth[i - 1] - r.truth[i - 2];
    const d2 = r.truth[i] - r.truth[i - 1];
    if (d1 <= 0 && d2 > 0 && r.truth[i - 1] < 0.5) n++;
  }
  return n;
}

export function count(r: Run, e: BreathEvent, t0: number, t1: number): number {
  return r.events.filter((x) => x.e === e && x.t >= t0 && x.t < t1).length;
}

/** Lag (s) of output level behind truth that maximises correlation, in [-1, 1.5] s. */
export function lag(r: Run, t0: number, t1: number, fps = 72): number {
  const i0 = Math.floor(t0 * fps), i1 = Math.floor(t1 * fps);
  let best = 0, bestC = -Infinity;
  for (let k = -fps; k <= 1.5 * fps; k++) {
    let c = 0;
    for (let i = i0; i < i1; i++) c += (r.level[i] - 0.5) * (r.truth[i - k] - 0.5);
    if (c > bestC) { bestC = c; best = k; }
  }
  return best / fps;
}

export function maxStep(a: Float64Array, i0 = 1): number {
  let m = 0;
  for (let i = Math.max(1, i0); i < a.length; i++) m = Math.max(m, Math.abs(a[i] - a[i - 1]));
  return m;
}

/** Events must strictly alternate between inhaleStart and exhaleStart. */
export function alternates(r: Run): boolean {
  let last = '';
  for (const { e } of r.events) {
    if (e !== 'inhaleStart' && e !== 'exhaleStart') continue;
    if (e === last) return false;
    last = e;
  }
  return true;
}

export function pct(a: Float64Array, i0: number, i1: number, p: number): number {
  const s = Array.from(a.subarray(i0, i1)).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
}
