import { MembraneSim } from '../src/mem/sim.js';
import { randomFill, hexSheet, thermalize } from '../src/mem/scenes.js';
const s = new MembraneSim();
const L = Math.cbrt(1500 / 0.1875);
randomFill(s, 1500, L, L, L); s.inertia = 0.1; s.kT = 0.2; thermalize(s, 0.2); s.computeForces();
// confine with reflecting walls (cheap stand-in for room planes)
s.external = (m) => { for (let k = 0; k < 3 * m.n; k++) { const v = m.pos[k]; if (v < 0.5 && m.vel[k] < 0) m.vel[k] = -m.vel[k]; if (v > L - 0.5 && m.vel[k] > 0) m.vel[k] = -m.vel[k]; } };
let t0 = performance.now();
for (let i = 0; i < 200; i++) s.step();
console.log(`assembly n=${s.n} L=${L.toFixed(1)}: ${((performance.now() - t0) / 200).toFixed(2)} ms/step`);
for (let blk = 0; blk < 6; blk++) { for (let i = 0; i < 5000; i++) s.step(); console.log(`  t=${(blk + 1) * 50}τ PE/bead=${(s.potential() / s.n).toFixed(2)}`); }
const q = new MembraneSim(); hexSheet(q, 24, 24, 0.8); q.inertia = 0.1; q.kT = 0.05; thermalize(q, 0.05); q.computeForces();
t0 = performance.now(); for (let i = 0; i < 200; i++) q.step();
console.log(`sheet n=${q.n}: ${((performance.now() - t0) / 200).toFixed(2)} ms/step`);
for (let i = 0; i < 5000; i++) q.step();
let zmin = 1e9, zmax = -1e9; for (let i = 0; i < q.n; i++) { zmin = Math.min(zmin, q.pos[3*i+2]); zmax = Math.max(zmax, q.pos[3*i+2]); }
console.log(`  sheet after 50τ PE/bead=${(q.potential() / q.n).toFixed(2)} z-range=${zmin.toFixed(2)}..${zmax.toFixed(2)}`);
