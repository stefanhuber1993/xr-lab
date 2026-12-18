/**
 * Particle Life Garden harness: CPU reference of the GPU step under a
 * synthetic breath (level = 0.5 - 0.5 cos(2 pi t / 10)).
 *
 *   node_modules/.bin/esbuild experiments/breathe/tools/particle-life-check.ts --bundle --platform=node --outfile=/tmp/pl.js
 *   node /tmp/pl.js [N=3072] [seconds=60] [seed list, e.g. 11,23 | drift] [dt=0.0139] [mode=breath|in|out]
 *
 * N < N_GPU runs in a smaller sphere with the same density (same physics).
 */
import { mulberry32 } from '../src/breath/synth.js';
import { CreatureTracker } from '../src/worlds/particle-life/creatures.js';
import {
  breathParams, CENTER_Y, HALF, makeMatrix, MATRIX_SEEDS, matrixAt, newStepParams, radiusFor, SPECIES, SPEED_PACK,
} from '../src/worlds/particle-life/params.js';
import { CpuSim } from '../src/worlds/particle-life/sim-cpu.js';

const N = Number(process.argv[2] ?? 3072);
const T = Number(process.argv[3] ?? 60);
const drift = process.argv[4] === 'drift';
const seeds = drift ? [0] : (process.argv[4] ?? MATRIX_SEEDS.join(',')).split(',').map(Number);
const DT = Number(process.argv[5] ?? 1 / 72);
const mode = process.argv[6] ?? 'breath';
const R = radiusFor(N);

function clusterIndex(packed: Uint16Array, n: number, cnt: Uint16Array): number {
  // Pair density on a 0.1 m grid relative to a uniform gas: sum n_c^2 / sum n_c / mean.
  const G = 36;
  cnt.fill(0);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const c = ((packed[o] * G) >> 16) + G * (((packed[o + 1] * G) >> 16) + G * ((packed[o + 2] * G) >> 16));
    cnt[c]++;
  }
  let s2 = 0;
  for (let c = 0; c < cnt.length; c++) s2 += cnt[c] * cnt[c];
  const cellsInside = (4 / 3) * Math.PI * Math.pow(R / ((2 * HALF) / G), 3);
  return s2 / n / (n / cellsInside);
}

for (const seed of seeds) {
  const rnd = mulberry32(1000 + seed);
  const sim = new CpuSim(N, R, rnd);
  // One fixed matrix per seed (scan), or 'drift': the world's matrix sequence.
  const mats = drift ? MATRIX_SEEDS.map((s) => makeMatrix(mulberry32(s))) : [makeMatrix(mulberry32(seed))];
  const mat = new Float32Array(SPECIES * SPECIES);
  const p = newStepParams();
  const tracker = new CreatureTracker(64);
  const cnt = new Uint16Array(36 * 36 * 36);
  const steps = Math.round(T / DT);
  let nan = false, maxR = 0, maxOcc = 0, overflow = 0;
  const rows: string[] = [];
  const hiIdx: number[] = [], loIdx: number[] = [], hiCre: number[] = [], loCre: number[] = [];
  let forms = 0, splits = 0, merges = 0;
  const t0 = Date.now();
  let nextA = 0.5, nextRow = 0;
  for (let s = 0; s < steps; s++) {
    const t = s * DT;
    const level = mode === 'in' ? 1 : mode === 'out' ? 0 : mode === 'pipette' ? 0.5 : 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 10);
    const le = level * level * (3 - 2 * level);
    breathParams(level, DT, R * (0.88 + 0.24 * le), p); // wall breathes as in the world
    matrixAt(mats, t, mat);
    if (mode === 'pipette') {
      // Trigger held at a point inside the garden from t=10 s, a flick at 18 s, a belly ripple at 22 s.
      p.ax = 0.3; p.ay = CENTER_Y + 0.2; p.az = 0; p.aStr = t > 10 ? 1.4 : 0;
      p.cx = 1; p.cy = 0; p.cz = 0; p.cStr = t > 18 ? 2.5 * Math.exp(-(t - 18) / 0.7) : 0;
      p.ripR = t > 22 ? 0.15 + 0.9 * (t - 22) : 0; p.ripA = t > 22 ? 1.2 * Math.exp(-(t - 22) / 1.2) : 0;
    }
    sim.step(p, mat, rnd);
    maxOcc = Math.max(maxOcc, sim.maxOccupancy);
    overflow = Math.max(overflow, sim.overflow);
    if (t >= nextA) {
      nextA += 0.5;
      for (let i = 0; i < N; i++) {
        const o = i * 4;
        const x = sim.pos[o], y = sim.pos[o + 1] - CENTER_Y, z = sim.pos[o + 2];
        if (!Number.isFinite(x + y + z + sim.vel[o])) nan = true;
        maxR = Math.max(maxR, Math.hypot(x, y, z));
      }
      const evs = tracker.analyse(sim.packed, N, 2, R);
      for (const e of evs) { if (e.type === 'form') forms++; else if (e.type === 'split') splits++; else merges++; }
      const ci = clusterIndex(sim.packed, N, cnt);
      if (t > 10) {
        if (level > 0.75) { hiIdx.push(ci); hiCre.push(tracker.creatures); }
        if (level < 0.25) { loIdx.push(ci); loCre.push(tracker.creatures); }
      }
      if (t >= nextRow) {
        nextRow += 2;
        let ke = 0;
        for (let i = 0; i < N; i++) { const sp = (sim.packed[i * 4 + 3] / 65535) * SPEED_PACK; ke += sp * sp; }
        let near = 0;
        for (let i = 0; i < N; i++) if (Math.hypot(sim.pos[i * 4] - 0.3, sim.pos[i * 4 + 1] - CENTER_Y - 0.2, sim.pos[i * 4 + 2]) < 0.35) near++;
        rows.push(`near=${String(near).padStart(4)} t=${t.toFixed(0).padStart(3)} lvl=${level.toFixed(2)} clusterIdx=${ci.toFixed(2).padStart(6)} creatures=${String(tracker.creatures).padStart(3)} inBlobs=${(tracker.clusteredFraction * 100).toFixed(0).padStart(3)}% vrms=${Math.sqrt(ke / N).toFixed(3)} maxR=${maxR.toFixed(2)} occ=${sim.maxOccupancy}`);
      }
    }
  }
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  console.log(`\n=== seed ${seed}  N=${N} R=${R.toFixed(2)} T=${T}s dt=${DT.toFixed(4)} mode=${mode}  (${((Date.now() - t0) / 1000).toFixed(1)} s wall)`);
  console.log(Array.from(mats[0], (v) => v.toFixed(2)).join(' '));
  for (const r of rows) console.log(r);
  console.log(`NaN=${nan} maxR=${maxR.toFixed(2)} maxCellOcc=${maxOcc} maxOverflow=${overflow}`);
  console.log(`inhale(level>.75): clusterIdx=${avg(hiIdx).toFixed(2)} creatures=${avg(hiCre).toFixed(1)} | exhale(<.25): clusterIdx=${avg(loIdx).toFixed(2)} creatures=${avg(loCre).toFixed(1)}`);
  console.log(`events (uncapped): form=${forms} split=${splits} merge=${merges} -> ${((forms + splits + merges) / T).toFixed(2)}/s`);
}
