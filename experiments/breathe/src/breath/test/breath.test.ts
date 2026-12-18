/**
 * Breath sensor tests on synthetic signals. Run: npm run test -w experiments/breathe
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alternates, count, lag, maxStep, pct, run, trueBreaths } from './helpers.js';

const NOISY = { noiseM: 0.0005, heartAmpM: 0.0002, driftMps: [0.0004, -0.0003, 0.0002] as [number, number, number] };
const SETTLE = 30;

for (const bpm of [4, 6, 12, 20, 30]) {
  test(`steady ${bpm} bpm with noise, heartbeat and drift`, () => {
    const T = Math.max(150, 12 * (60 / bpm) + SETTLE);
    const r = run({ ...NOISY, bpm, ampM: 0.008, seed: bpm }, T);
    const n = trueBreaths(r, SETTLE, T);
    const inh = count(r, 'inhaleStart', SETTLE, T);
    assert.ok(Math.abs(inh - n) <= 1, `inhaleStart ${inh} vs true ${n}`);
    assert.ok(alternates(r), 'inhale/exhale must alternate');
    const rate = r.rate[r.rate.length - 1];
    assert.ok(Math.abs(rate - bpm) / bpm < 0.1, `rate ${rate.toFixed(2)} vs ${bpm}`);
    const L = lag(r, SETTLE, T);
    assert.ok(L < 0.3, `lag ${L.toFixed(3)} s`);
    const i0 = SETTLE * 72;
    assert.ok(pct(r.conf, i0, r.conf.length, 0.1) > 0.6, 'confidence should be high');
    // Smooth: no frame-to-frame step much larger than the true signal's own.
    const lim = 1.5 * maxStep(r.truth, i0) + 0.01;
    assert.ok(maxStep(r.level, i0) < lim, `level step ${maxStep(r.level, i0).toFixed(3)} > ${lim.toFixed(3)}`);
    console.log(`  ${bpm} bpm: breaths ${n}, inhales ${inh}, rate ${rate.toFixed(2)}, lag ${(L * 1000).toFixed(0)} ms, depth ${r.breath.frame.depth.toFixed(1)} mm`);
  });
}

test('rate change 12 -> 6 bpm is followed', () => {
  const r = run({ ...NOISY, bpm: (t) => (t < 80 ? 12 : 6), seed: 7 }, 180);
  const rate = r.rate[r.rate.length - 1];
  assert.ok(Math.abs(rate - 6) / 6 < 0.1, `rate ${rate}`);
  assert.ok(Math.abs(count(r, 'inhaleStart', 30, 180) - trueBreaths(r, 30, 180)) <= 1);
  assert.ok(alternates(r));
});

test('shallow and deep breathing both span the level range', () => {
  // 15 mm for 80 s, then 2.5 mm for 80 s, then 10 mm
  const amp = (t: number) => (t < 80 ? 0.015 : t < 160 ? 0.0025 : 0.01);
  const r = run({ ...NOISY, noiseM: 0.0003, bpm: 8, ampM: amp, seed: 3 }, 240);
  for (const [a, b] of [[40, 80], [125, 160], [205, 240]]) {
    const lo = pct(r.level, a * 72, b * 72, 0.05), hi = pct(r.level, a * 72, b * 72, 0.95);
    assert.ok(lo < 0.2 && hi > 0.8, `segment ${a}-${b}: p5 ${lo.toFixed(2)} p95 ${hi.toFixed(2)}`);
  }
  assert.ok(Math.abs(count(r, 'inhaleStart', 30, 240) - trueBreaths(r, 30, 240)) <= 2);
});

test('tracking dropout: falls back to the pacer smoothly, recovers', () => {
  const r = run({ ...NOISY, bpm: 10, dropouts: [[60, 72]], seed: 4 }, 150);
  const at = (t: number) => Math.floor(t * 72);
  assert.ok(r.conf[at(59)] > 0.6, 'confident before');
  assert.ok(r.conf[at(63)] < 0.3, `confidence 3 s into dropout ${r.conf[at(63)].toFixed(2)}`);
  assert.ok(r.weight[at(70)] < 0.5, 'pacer has taken over');
  assert.ok(r.weight[at(110)] > 0.99, `sensor back after recovery (w ${r.weight[at(110)].toFixed(2)})`);
  assert.ok(maxStep(r.level, at(30)) < 0.04, `no jump: ${maxStep(r.level, at(30)).toFixed(3)}`);
  assert.ok(alternates(r));
  const s = r.breath.sensor;
  assert.ok(s.emulatedS > 11 && s.emulatedS < 13, `emulated time ${s.emulatedS}`);
});

test('sudden 3 cm posture shift causes no spurious breaths', () => {
  const r = run({ ...NOISY, bpm: 8, shifts: [{ t: 70, d: [0.01, 0.025, -0.012], dur: 0.4 }], seed: 5 }, 140);
  const n = trueBreaths(r, 60, 100), inh = count(r, 'inhaleStart', 60, 100);
  assert.ok(Math.abs(inh - n) <= 1, `around the shift: ${inh} vs ${n}`);
  assert.ok(alternates(r));
  assert.ok(maxStep(r.level, 30 * 72) < 0.06, `level step ${maxStep(r.level, 30 * 72).toFixed(3)}`);
  assert.ok(r.conf[100 * 72] > 0.6, 'confident again 30 s later');
});

test('slow 2 cm posture drift over 3 s does not break breathing', () => {
  const r = run({ ...NOISY, bpm: 8, shifts: [{ t: 70, d: [0, 0.02, 0.01], dur: 3 }], seed: 6 }, 140);
  const n = trueBreaths(r, 40, 140), inh = count(r, 'inhaleStart', 40, 140);
  assert.ok(Math.abs(inh - n) <= 2, `${inh} vs ${n}`);
  assert.ok(alternates(r));
});

test('no breathing: stays on the pacer at 5.5 bpm', () => {
  const r = run({ ...NOISY, still: [[0, 1e9]], seed: 8 }, 120);
  assert.ok(pct(r.conf, 20 * 72, r.conf.length, 0.95) < 0.3, 'low confidence');
  assert.ok(r.weight[r.weight.length - 1] === 0, 'pacer only');
  const rate = r.rate[r.rate.length - 1];
  assert.ok(Math.abs(rate - 5.5) < 0.3, `pacer rate ${rate}`);
  assert.ok(alternates(r));
});

test('breathing stops mid-session: hands over to the pacer', () => {
  const r = run({ ...NOISY, bpm: 10, still: [[70, 140]], seed: 9 }, 140);
  assert.ok(r.weight[69 * 72] > 0.99);
  assert.ok(r.weight[110 * 72] < 0.01, `w ${r.weight[110 * 72]}`);
  assert.ok(maxStep(r.level, 30 * 72) < 0.04);
  assert.ok(alternates(r));
});

test('frame rate independence: 60 and 90 Hz give the same rate', () => {
  for (const fps of [60, 90]) {
    const r = run({ ...NOISY, bpm: 12, seed: 10 }, 120, fps);
    const rate = r.rate[r.rate.length - 1];
    assert.ok(Math.abs(rate - 12) / 12 < 0.1, `${fps} Hz: rate ${rate}`);
  }
});

test('breath holds give a hold phase and no extra flips', () => {
  // 6 bpm; freeze the cycle for 4 s at t = 62.5 (just after a peak) and 4 s at 101 (trough).
  const r = run({ ...NOISY, bpm: 6, still: [[64.5, 68.5], [99, 103]], seed: 11 }, 150);
  const holds = r.breath.phases;
  assert.ok(alternates(r));
  const n = trueBreaths(r, 30, 150), inh = count(r, 'inhaleStart', 30, 150);
  assert.ok(Math.abs(inh - n) <= 1, `${inh} vs ${n}`);
  assert.ok(holds !== undefined);
  const peaks = count(r, 'peak', 30, 150), troughs = count(r, 'trough', 30, 150);
  assert.ok(Math.abs(peaks - n) <= 1 && Math.abs(troughs - n) <= 1, `peaks ${peaks} troughs ${troughs} breaths ${n}`);
});

test('noisy tracking (1.5 mm jitter) on 8 mm breaths', () => {
  const r = run({ ...NOISY, noiseM: 0.0015, bpm: 9, seed: 12 }, 150);
  const n = trueBreaths(r, 30, 150), inh = count(r, 'inhaleStart', 30, 150);
  assert.ok(Math.abs(inh - n) <= 1, `${inh} vs ${n}`);
  assert.ok(alternates(r));
  const rate = r.rate[r.rate.length - 1];
  assert.ok(Math.abs(rate - 9) / 9 < 0.1, `rate ${rate}`);
});

for (const [label, opts] of [
  ['end-expiratory pause 2.5 s at 6 bpm', { bpm: 6, pauseOut: 2.5 }],
  ['end-expiratory pause 4 s at 5 bpm', { bpm: 5, pauseOut: 4 }],
  ['box breathing 4-4-4-4 (3.75 bpm)', { bpm: 3.75, pauseIn: 4, pauseOut: 4, inhaleFrac: 0.5 }],
  ['short pauses 1 s at 12 bpm', { bpm: 12, pauseIn: 0.5, pauseOut: 1 }],
] as const) {
  test(`pauses: ${label}`, () => {
    const r = run({ ...NOISY, ...opts, seed: 13 }, 200);
    const n = trueBreaths(r, 40, 200), inh = count(r, 'inhaleStart', 40, 200);
    assert.ok(alternates(r));
    assert.ok(Math.abs(inh - n) <= 1, `${inh} inhales vs ${n} breaths`);
  });
}
