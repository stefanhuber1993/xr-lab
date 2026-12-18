/**
 * Murmuration harness: CPU reference of the boid sim under a synthetic breath.
 *   node_modules/.bin/esbuild experiments/breathe/tools/murmuration-check.ts --bundle --platform=node --outfile=/tmp/mc.js && node /tmp/mc.js [N] [seconds]
 */
import { FlockAnalysis } from '../src/worlds/murmuration/analysis.js';
import { flockParams, newExtra, newParams, seedFlock } from '../src/worlds/murmuration/params.js';
import { CpuFlock } from '../src/worlds/murmuration/sim-cpu.js';

const N = Number(process.argv[2] ?? 4096);
const T = Number(process.argv[3] ?? 80);
const DT = 1 / 36; // GPU runs 1/72; coarser here for speed

let s = 12345;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const f = new CpuFlock(N);
seedFlock(N, rnd, f.pos, f.vel);
const p = newParams();
const an = new FlockAnalysis();
const x = newExtra();
let hawkNear = 0, hawkNearN = 0, preNear = 0, preNearN = 0, waveT = -10;
const stride = Math.max(1, Math.floor(N / 1024));

let g = 0.5;
let nan = false;
let minY = 1e9, maxY = -1e9, maxR = 0;
const inh = { spread: 0, ang: 0, polar: 0, nb: 0, n: 0 };
const exh = { spread: 0, ang: 0, polar: 0, nb: 0, n: 0 };
let turns = 0, lastTurn = -10;
let tAn = 0, tPrint = 0;
console.log('  t   level  g     spread  angSpr(deg) polar  speed  turn(rad/s) meanNb  centY  clusterR');
for (let step = 0, t = 0; t < T; step++, t += DT) {
  const level = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 10);
  g += (level - g) * (1 - Math.exp(-DT / 0.6));
  flockParams(g, p);
  x.cx = 6 * Math.sin(t / 40); x.cz = 6 * Math.cos(t / 53);
  // hawk 30-40 s: at the (lagged) centroid, pinch strength
  const hawk = t > 30 && t < 40;
  if (t > 29.9 && t < 30) { x.hx = an.cx; x.hy = an.cy; x.hz = an.cz; }
  x.kPred = hawk ? 30 : 0; x.rPred = 9;
  if (!hawk) x.hy = -100;
  // shockwave at 45 s; jitter 50-52 s
  if (t >= 45 && waveT < 0) { waveT = t; x.wx = an.cx; x.wy = an.cy; x.wz = an.cz; }
  const wa = t - waveT;
  x.wR = 15 * wa; x.kWave = waveT > 0 && wa < 2.5 ? 25 * (1 - wa / 2.5) : 0;
  x.kJit = t > 50 && t < 52 ? 6 : 0;
  if (t > 27 && t < 30 || t > 31 && t < 40) {
    let c = 0; const hx = t < 30 ? an.cx : x.hx, hy = t < 30 ? an.cy : x.hy, hz = t < 30 ? an.cz : x.hz;
    for (let i = 0; i < N; i += 8) if (Math.hypot(f.pos[i * 4] - hx, f.pos[i * 4 + 1] - hy, f.pos[i * 4 + 2] - hz) < 5) c++;
    if (t < 30) { preNear += c; preNearN++; } else { hawkNear += c; hawkNearN++; }
  }
  f.step(DT, t, p, x);
  if (t - tAn >= 0.25) {
    let k = 0;
    for (let i = 0; i < N && k < 1024; i += stride, k++) {
      const o = i * 4;
      an.px[k] = f.pos[o]; an.py[k] = f.pos[o + 1]; an.pz[k] = f.pos[o + 2];
      const sp = Math.hypot(f.vel[o], f.vel[o + 1], f.vel[o + 2]) + 1e-9;
      an.hx[k] = f.vel[o] / sp; an.hy[k] = f.vel[o + 1] / sp; an.hz[k] = f.vel[o + 2] / sp;
      if (!Number.isFinite(f.pos[o] + f.pos[o + 1] + f.pos[o + 2])) nan = true;
      minY = Math.min(minY, f.pos[o + 1]); maxY = Math.max(maxY, f.pos[o + 1]);
      maxR = Math.max(maxR, Math.hypot(f.pos[o], f.pos[o + 2]));
    }
    an.count = k;
    an.analyse(t - tAn);
    tAn = t;
    if (t > 20) {
      const ph = (t % 10) / 10; const b = ph > 0.55 && ph < 0.75 ? inh : ph > 0.05 && ph < 0.25 ? exh : null; // just after peak / trough (flock lags)
      if (b) { b.spread += an.spread; b.ang += an.angSpread; b.polar += an.polar; b.nb += f.meanNb; b.n++; }
      if (an.turnRate > 0.5 && an.polar > 0.25 && t - lastTurn > 4) { turns++; lastTurn = t; }
    }
    if (t >= tPrint) {
      tPrint += 2;
      an.kmeans(4);
      const cr = (an.kr[0] + an.kr[1] + an.kr[2]) / 3;
      console.log(`${t.toFixed(0).padStart(3)}  ${level.toFixed(2)}  ${g.toFixed(2)}  ${an.spread.toFixed(1).padStart(6)}  ${(an.angSpread * 57.3).toFixed(1).padStart(8)}  ${an.polar.toFixed(2)}  ${an.speed.toFixed(2)}  ${an.turnRate.toFixed(2).padStart(6)}  ${f.meanNb.toFixed(1).padStart(6)}  ${an.cy.toFixed(1)}  ${cr.toFixed(1)}`);
    }
  }
}
const avg = (b: typeof inh) => `spread ${(b.spread / b.n).toFixed(1)} m, angular rms ${(b.ang / b.n * 57.3).toFixed(1)} deg, polar ${(b.polar / b.n).toFixed(2)}, meanNb ${(b.nb / b.n).toFixed(1)}`;
console.log(`\nN=${N}  NaN: ${nan}  y range ${minY.toFixed(1)}..${maxY.toFixed(1)} m  max horizontal r ${maxR.toFixed(1)} m`);
console.log(`inhale (level>0.85): ${avg(inh)}`);
console.log(`exhale (level<0.15): ${avg(exh)}`);
console.log(`boids (1/8) within 5 m of the point: before hawk ${(preNear / preNearN).toFixed(0)}, with hawk ${(hawkNear / hawkNearN).toFixed(0)}`);
console.log(`turn events (rate>0.5 rad/s, polar>0.25, 4 s cooldown) after 20 s: ${turns}`);
