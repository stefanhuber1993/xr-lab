/**
 * Fractal Forest growth harness (Node). From the repo root:
 *   node_modules/.bin/esbuild experiments/breathe/tools/forest-check.ts --bundle --platform=node --outfile=/tmp/fc.js && node /tmp/fc.js [period_s]
 */
import { CAP, ForestSim, N_SEG, SLOTS, STAGE_NAMES, Stage } from '../src/worlds/forest/growth.js';

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const period = Number(process.argv[2] ?? 10);
const counts: Record<string, number> = {};
let exhaleSplits = 0;
let phase: 'inhale' | 'exhale' | 'hold' = 'hold';
const sim = new ForestSim(mulberry32, { emit: (e) => { counts[e.type] = (counts[e.type] ?? 0) + 1; } });
const dt = 1 / 72;
const T = 260;
sim.start(0);
let lastSplits = 0, lastEvents = 0, breaths = 0, prevPhase = phase;
let maxSeg = 0, noGrowFrames = 0, noFadeFrames = 0, frames = 0;
const cycles = new Array(SLOTS).fill(0);
const prevStage = Array.from(sim.stage);
console.log(`period ${period} s (${(60 / period).toFixed(1)} bpm), cap ${N_SEG} (${SLOTS} x ${CAP})`);
for (let i = 1; i * dt <= T; i++) {
  const t = i * dt;
  const level = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / period);
  const vel = Math.sin((2 * Math.PI * t) / period);
  phase = vel > 0.05 ? 'inhale' : vel < -0.05 ? 'exhale' : phase;
  if (phase === 'inhale' && prevPhase !== 'inhale') breaths++;
  prevPhase = phase;
  const before = sim.splitsTotal;
  sim.update(dt, t, { level, phase, depth: 10 });
  if (phase !== 'inhale' && sim.splitsTotal > before) exhaleSplits++;
  maxSeg = Math.max(maxSeg, sim.liveSegments());
  let growing = 0, fading = 0;
  for (let s = 0; s < SLOTS; s++) {
    if (sim.stage[s] === Stage.Grow) growing++;
    if (sim.stage[s] === Stage.Dissolve) fading++;
    if (prevStage[s] === Stage.Dissolve && sim.stage[s] === Stage.Empty) cycles[s]++;
    prevStage[s] = sim.stage[s];
  }
  frames++;
  if (!growing) noGrowFrames++;
  if (!fading) noFadeFrames++;
  if (i % Math.round(20 / dt) === 0) {
    const st = [0, 0, 0, 0];
    for (let s = 0; s < SLOTS; s++) st[sim.stage[s]]++;
    const dSplit = sim.splitsTotal - lastSplits, dEv = sim.eventsTotal - lastEvents;
    lastSplits = sim.splitsTotal; lastEvents = sim.eventsTotal;
    console.log(
      `t=${t.toFixed(0).padStart(3)}s ` + STAGE_NAMES.map((n, k) => `${n}:${st[k]}`).join(' ') +
      ` seg=${sim.liveSegments()} splits/breath=${(dSplit / (20 / period)).toFixed(0)} events/min=${(dEv * 3).toFixed(0)}` +
      ` canopy=${sim.canopy(t).toFixed(2)} ages=${Array.from(sim.age, (a, s) => (sim.maxAge[s] ? a / sim.maxAge[s] : 0).toFixed(2)).join(',')}`,
    );
  }
}
console.log(`breaths ${breaths}, max live segments ${maxSeg} / ${N_SEG}, splits during exhale frames: ${exhaleSplits}`);
console.log(`no tree growing ${(100 * noGrowFrames / frames).toFixed(1)}% of time, no tree fading ${(100 * noFadeFrames / frames).toFixed(1)}%`);
console.log(`completed cycles per slot: ${cycles.join(',')}; events: ${JSON.stringify(counts)}`);
console.log(`tree sizes: ${Array.from(sim.count).join(',')}, depth ${Array.from(sim.treeDepth).join(',')}`);
