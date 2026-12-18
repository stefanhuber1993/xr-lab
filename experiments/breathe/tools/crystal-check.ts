/**
 * Node harness for the Breathing Crystal (CPU reference = same equations as the WGSL).
 *   node_modules/.bin/esbuild experiments/breathe/tools/crystal-check.ts --bundle --platform=node --outfile=/tmp/crystal-check.js
 *   node /tmp/crystal-check.js [N=600] [seconds=240] [stepsPerSec=720] [breathPeriod=10]
 * Real time is mapped to sim steps as in the headset: stepsPerSec = 72 fps × substeps.
 */
import { q6Add } from '../src/worlds/crystal/q6.js';
import { CrystalCPU, initGas } from '../src/worlds/crystal/sim-cpu.js';
import { Analyzer, SoundLogic } from '../src/worlds/crystal/analysis.js';
import { SIM, TEMP, TempController } from '../src/worlds/crystal/params.js';
import { newFrame } from '../src/breath/types.js';

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- 1. q6 sanity: single bond = 1, fcc = 0.575, hcp = 0.485, random 12 ≈ 0.29.
{
  const acc = new Float64Array(13);
  const q6 = (vs: number[][]) => {
    acc.fill(0);
    for (const v of vs) { const r = Math.hypot(v[0], v[1], v[2]); q6Add(v[0] / r, v[1] / r, v[2] / r, acc); }
    return Math.sqrt(acc.reduce((s, x) => s + x * x, 0)) / vs.length;
  };
  const fcc: number[][] = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) fcc.push([a, b, 0], [a, 0, b], [0, a, b]);
  const s3 = Math.sqrt(3);
  const hcp: number[][] = [];
  for (let k = 0; k < 6; k++) hcp.push([Math.cos((k * Math.PI) / 3), Math.sin((k * Math.PI) / 3), 0]);
  for (const zs of [-1, 1]) for (let k = 0; k < 3; k++) {
    const ang = (k * 2 * Math.PI) / 3 + Math.PI / 6;
    hcp.push([Math.cos(ang) / s3, Math.sin(ang) / s3, zs * Math.sqrt(2 / 3)]);
  }
  const r = mulberry32(3);
  let rnd = 0;
  for (let t = 0; t < 200; t++) {
    const vs: number[][] = [];
    for (let k = 0; k < 12; k++) vs.push([r() - 0.5, r() - 0.5, r() - 0.5]);
    rnd += q6(vs) / 200;
  }
  console.log(`q6: single ${q6([[0.3, -0.5, 0.8]]).toFixed(3)}  fcc ${q6(fcc).toFixed(3)} (0.575)  hcp ${q6(hcp).toFixed(3)} (0.485)  random12 ${rnd.toFixed(3)}`);
}

// ---- 2. Dynamics under synthetic breath.
// Overrides for tuning: SIM='{"pull":0.1}' TEMP='{"start":0.8}'
Object.assign(SIM, JSON.parse(process.env.SIM ?? '{}'));
Object.assign(TEMP, JSON.parse(process.env.TEMP ?? '{}'));
const N = Number(process.argv[2] ?? 600);
const SECONDS = Number(process.argv[3] ?? 240);
const SPS = Number(process.argv[4] ?? 720);
const PERIOD = Number(process.argv[5] ?? 10);
const rnd = mulberry32(11);
const sim = new CrystalCPU(N, rnd);
initGas(sim.pos, sim.vel, N, SIM.wallR - 2, TEMP.start, rnd);
const ctl = new TempController();
const an = new Analyzer(N);
const snd = new SoundLogic();
const b = newFrame();
b.rate = 60 / PERIOD;
const FRAME = 1 / 72;
const stepsPerFrame = SPS / 72;
let acc = 0, nextTick = 0, nextPrint = 0;
let inhSolid = 0, inhN = 0, exhSolid = 0, exhN = 0, inhHot = 0, exhHot = 0;
let nan = false, maxR = 0;
const t0 = Date.now();
console.log(`N=${N} ${SECONDS}s, ${SPS} steps/s (${(SPS * SIM.dt).toFixed(1)} τ/s), breath period ${PERIOD}s`);
console.log('   t  Tbase  heat  kinT  solid largest  hot   rg  maxR | solid(inh/exh)  hot(inh/exh) events');
for (let t = 0; t < SECONDS; t += FRAME) {
  b.level = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / PERIOD);
  b.velocity = (Math.PI / PERIOD) * Math.sin((2 * Math.PI * t) / PERIOD);
  b.phase = b.velocity > 0 ? 'inhale' : 'exhale';
  ctl.update(FRAME, b);
  acc += stepsPerFrame;
  // LANCE=1: from 5 s, heat lance (trigger) / cold finger (grip) alternating every 10 s at the
  // cluster top, a flick kick (2.5 σ/τ over one frame) every 2 s, and belly jitter 0.5 pulses.
  const lance = process.env.LANCE === '1' && t > 5;
  const heatOn = lance && Math.floor(t / 10) % 2 === 0;
  const kickFrame = lance && t % 2 < FRAME;
  while (acc >= 1) {
    sim.step({
      tBase: ctl.tBase, heat: ctl.heat, jitter: lance && t % 7 < 1 ? 0.15 : 0,
      lx: 0, ly: 6, lz: 0, lr: kickFrame ? 6 : 3.5,
      lanceHeat: heatOn ? 0.96 : 0.06, lanceCool: lance && !heatOn ? 0.85 : 0, kick: kickFrame ? 2.5 / stepsPerFrame : 0,
    });
    acc--;
  }

  if (t >= nextTick) {
    nextTick += 0.5;
    sim.computeOrder();
    for (let i = 0; i < N * 4; i++) if (!Number.isFinite(sim.out[i])) { nan = true; break; }
    for (let i = 0; i < N; i++) maxR = Math.max(maxR, Math.hypot(sim.out[i * 4], sim.out[i * 4 + 1], sim.out[i * 4 + 2]));
    const st = an.analyse(sim.out, N, rnd);
    snd.tick(st, b.phase, N, sim.out, rnd, () => {});
    // breath-phase contrast in the last 60 s window: compare at top vs bottom of breath
    if (b.level > 0.85) { inhSolid += st.solid; inhHot += st.hot; inhN++; }
    if (b.level < 0.15) { exhSolid += st.solid; exhHot += st.hot; exhN++; }
    if (t >= nextPrint) {
      nextPrint += 15;
      const c = snd.counts;
      console.log(`${t.toFixed(0).padStart(4)}  ${ctl.tBase.toFixed(2)}  ${ctl.heat.toFixed(2)}  ${st.kinT.toFixed(2)}  ${String(st.solid).padStart(5)} ${String(st.largest).padStart(6)} ${String(st.hot).padStart(5)} ${st.rg.toFixed(1).padStart(5)} ${maxR.toFixed(1).padStart(5)} | ` +
        `${(inhSolid / Math.max(inhN, 1)).toFixed(0).padStart(5)}/${(exhSolid / Math.max(exhN, 1)).toFixed(0).padEnd(5)} ${(inhHot / Math.max(inhN, 1)).toFixed(0).padStart(5)}/${(exhHot / Math.max(exhN, 1)).toFixed(0).padEnd(5)} ` +
        `n${c.nucleate} g${c.grow} m${c.melt} c${c.collide}${nan ? ' NaN!' : ''}`);
      inhSolid = inhN = exhSolid = exhN = inhHot = exhHot = 0;
      maxR = 0;
    }
  }
}
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s wall, NaN: ${nan}`);
