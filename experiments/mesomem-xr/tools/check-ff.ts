// Node harness: finite-difference force/torque check, NVE energy drift, patch stability.
import { MembraneSim } from '../src/mem/sim.js';
import { hexPatch, thermalize } from '../src/mem/scenes.js';

const sim = new MembraneSim();
sim.ff.c0 = 0.15; sim.ff.splaySym = 0.3;
// random-ish cluster of 5 beads
sim.resize(5);
const rnd = (a: number) => (Math.random() - 0.5) * a;
for (let i = 0; i < 5; i++) {
  sim.pos[3*i] = i * 0.9 + rnd(0.3); sim.pos[3*i+1] = rnd(1.2); sim.pos[3*i+2] = rnd(1.2);
  let x = rnd(1), y = rnd(1), z = 1 + rnd(1); const l = Math.hypot(x, y, z);
  sim.dir[3*i] = x/l; sim.dir[3*i+1] = y/l; sim.dir[3*i+2] = z/l;
}
sim.computeForces();
const F = sim.frc.slice(), T = sim.trq.slice();
const h = 1e-6;
let maxF = 0, maxT = 0, scale = 0;
for (let k = 0; k < 15; k++) {
  const x0 = sim.pos[k];
  sim.pos[k] = x0 + h; const ep = sim.potential();
  sim.pos[k] = x0 - h; const em = sim.potential();
  sim.pos[k] = x0;
  const fd = -(ep - em) / (2 * h);
  maxF = Math.max(maxF, Math.abs(fd - F[k])); scale = Math.max(scale, Math.abs(F[k]));
}
// torque: rotate director i about axis e by ±h → dE = −τ·e h
for (let i = 0; i < 5; i++) for (let a = 0; a < 3; a++) {
  const n0 = [sim.dir[3*i], sim.dir[3*i+1], sim.dir[3*i+2]];
  const e = [0, 0, 0]; e[a] = 1;
  const rot = (s: number) => { // n + s e×n, normalised
    const c = [e[1]*n0[2]-e[2]*n0[1], e[2]*n0[0]-e[0]*n0[2], e[0]*n0[1]-e[1]*n0[0]];
    const v = n0.map((x, m) => x + s * c[m]); const l = Math.hypot(...v);
    for (let m = 0; m < 3; m++) sim.dir[3*i+m] = v[m] / l;
  };
  rot(h); const ep = sim.potential(); rot(-h); const em = sim.potential();
  for (let m = 0; m < 3; m++) sim.dir[3*i+m] = n0[m];
  maxT = Math.max(maxT, Math.abs(-(ep - em) / (2*h) - T[3*i+a]));
}
console.log(`force  max|FD−analytic| = ${maxF.toExponential(2)}  (max |F| ${scale.toFixed(2)})`);
console.log(`torque max|FD−analytic| = ${maxT.toExponential(2)}`);

// NVE: patch, no thermostat, perturbed
const p = new MembraneSim();
hexPatch(p, 1, 1.0);
p.kT = 0; p.gamma = 0; p.gammaR = 0; p.dt = 0.005;
p.pos[2] = 0.3; p.dir[0] = 0.3; { const l = Math.hypot(p.dir[0], p.dir[1], p.dir[2]); for (let m = 0; m < 3; m++) p.dir[m] /= l; }
p.computeForces();
const E0 = p.potential() + p.kinetic();
let maxDrift = 0;
for (let s = 0; s < 20000; s++) {
  p.step();
  if (s % 500 === 0) maxDrift = Math.max(maxDrift, Math.abs(p.potential() + p.kinetic() - E0));
}
console.log(`NVE patch: E0 = ${E0.toFixed(4)}, max drift over 100 τ = ${maxDrift.toExponential(2)}`);

// Langevin patch stability at a few temperatures
for (const kT of [0.03, 0.1, 0.3]) {
  const q = new MembraneSim();
  hexPatch(q, 1, 1.0);
  q.kT = kT; q.dt = 0.01; q.inertia = 0.4;
  thermalize(q, kT);
  q.computeForces();
  let maxR = 0, tilt = 0;
  for (let s = 0; s < 6000; s++) {
    q.step();
  }
  for (let i = 1; i < 7; i++) maxR = Math.max(maxR, Math.hypot(q.pos[3*i]-q.pos[0], q.pos[3*i+1]-q.pos[1], q.pos[3*i+2]-q.pos[2]));
  for (let i = 0; i < 7; i++) tilt += Math.abs(q.dir[3*i] * q.dir[2] + q.dir[3*i+1]*q.dir[1] + q.dir[3*i+2]*q.dir[2]);
  console.log(`kT=${kT}: after 60 τ max dist from centre = ${maxR.toFixed(2)} σ, PE/bead=${(q.potential()/7).toFixed(2)}, mean|n_i·n_0|=${(tilt/7).toFixed(3)}`);
}
