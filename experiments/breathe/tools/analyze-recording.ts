/**
 * Analyse a breath recording offline:
 *   node_modules/.bin/esbuild experiments/breathe/tools/analyze-recording.ts --bundle --platform=node --outfile=/tmp/ar.js
 *   node /tmp/ar.js experiments/breathe/recordings/<file>.json
 *
 * Prints tracking quality (emulated/lost/jumps), the motion axis, depth and
 * rate over time, and compares the live phase events with an offline
 * zero-phase reference (filtfilt on the same projection).
 */
import { readFileSync } from 'node:fs';
import { Biquad } from '../src/breath/biquad.js';
import { Breath } from '../src/breath/breath.js';
import type { BreathEvent, Recording } from '../src/breath/types.js';

const file = process.argv[2];
const rec = JSON.parse(readFileSync(file, 'utf8')) as Recording & { meta?: Record<string, unknown> };
const S = rec.samples;
const n = S.length;
const T = S[n - 1][0] - S[0][0];
console.log(`${file}\n${n} samples, ${(T / 60).toFixed(1)} min, ${(n / T).toFixed(1)} Hz`);
if (rec.meta) console.log('meta', JSON.stringify(rec.meta));

// ---- raw tracking quality ----
let emu = 0, emuRuns = 0, longest = 0, run = 0, jumps = 0, maxGap = 0;
for (let i = 0; i < n; i++) {
  const e = S[i][8] === 1;
  if (e) { emu++; run++; if (run === 1) emuRuns++; longest = Math.max(longest, run); } else run = 0;
  if (i > 0) {
    const d = Math.hypot(S[i][1] - S[i - 1][1], S[i][2] - S[i - 1][2], S[i][3] - S[i - 1][3]);
    if (d > 0.02) jumps++;
    maxGap = Math.max(maxGap, S[i][0] - S[i - 1][0]);
  }
}
const dtm = T / n;
console.log(`emulated: ${(100 * emu / n).toFixed(1)} % of samples, ${emuRuns} episodes, longest ${(longest * dtm).toFixed(1)} s`);
console.log(`jumps > 2 cm: ${jumps}, largest sample gap ${(maxGap * 1000).toFixed(0)} ms`);
// Jitter: RMS of the second difference (removes breathing and drift).
let j2 = 0;
for (let i = 2; i < n; i++) for (let k = 1; k <= 3; k++) { const a = S[i][k] - 2 * S[i - 1][k] + S[i - 2][k]; j2 += a * a; }
console.log(`jitter ~ ${(1000 * Math.sqrt(j2 / (3 * (n - 2)) / 6)).toFixed(2)} mm per axis (white-noise estimate)`);

// ---- live pipeline ----
const b = new Breath();
const events: Array<{ t: number; e: BreathEvent }> = [];
for (const e of ['inhaleStart', 'exhaleStart'] as BreathEvent[]) b.on(e, (f) => events.push({ t: f.t, e }));
const proj: number[] = [];
const times: number[] = [];
const minute: Array<{ conf: number[]; w: number[]; depth: number; rate: number }> = [];
for (let i = 0; i < n; i++) {
  const r = S[i];
  b.push({ t: r[0], x: r[1], y: r[2], z: r[3], emulated: r[8] === 1 });
  const f = b.update(r[0]);
  proj.push(b.sensor.raw);
  times.push(r[0]);
  const m = Math.floor(r[0] / 60);
  minute[m] ??= { conf: [], w: [], depth: 0, rate: 0 };
  minute[m].conf.push(f.confidence);
  minute[m].w.push(f.sensorWeight);
  minute[m].depth = f.depth;
  minute[m].rate = f.rate;
}
const ax = b.sensor.axis.axis;
console.log(`axis (world): [${Array.from(ax).map((v) => v.toFixed(2)).join(', ')}]  linearity ${b.sensor.axis.linearity.toFixed(2)}`);
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(a.length, 1);
minute.forEach((m, i) => m && console.log(
  `  min ${i}: conf ${mean(m.conf).toFixed(2)}  sensor weight ${mean(m.w).toFixed(2)}  depth ${m.depth.toFixed(1)} mm  rate ${m.rate.toFixed(1)} bpm`,
));
const s = b.sensor;
console.log(`sensor: invalid ${(100 * s.invalidS / s.totalS).toFixed(1)} %, ${s.lossEvents} loss events, longest ${s.longestLossS.toFixed(1)} s`);

// ---- offline zero-phase reference on the same projection ----
const fs = n / T;
const zp = (x: number[], kind: 'lowpass' | 'highpass', fc: number) => {
  const f1 = new Biquad(kind, fc, fs), f2 = new Biquad(kind, fc, fs);
  f1.reset(x[0]);
  const y = x.map((v) => f1.step(v));
  f2.reset(y[n - 1]);
  const z = new Array<number>(n);
  for (let i = n - 1; i >= 0; i--) z[i] = f2.step(y[i]);
  return z;
};
const ref = zp(proj, 'lowpass', 0.5);
// Reference extrema with hysteresis of 30 % of the local amplitude.
let refInh = 0, dir = 0, ext = ref[0], amp = 1e-4;
for (let i = 1; i < n; i++) amp = Math.max(amp * 0.9995, Math.abs(ref[i]));
amp = 0;
for (const v of ref) amp += v * v;
amp = Math.sqrt(amp / n) * 2.8;
for (let i = 1; i < n; i++) {
  const v = ref[i];
  if (dir >= 0) { if (v > ext) ext = v; else if (ext - v > 0.3 * amp) { dir = -1; ext = v; } }
  else { if (v < ext) ext = v; else if (v - ext > 0.3 * amp) { dir = 1; ext = v; refInh++; } }
}
const inh = events.filter((e) => e.e === 'inhaleStart').length;
let alt = true;
for (let i = 1; i < events.length; i++) if (events[i].e === events[i - 1].e) alt = false;
console.log(`breaths: live ${inh} vs offline reference ${refInh}  (events alternate: ${alt})`);
void times;
