/** What Willma does with your message: five stops as small machines, with simplified code. */
import { Vector3 } from '@iwsdk/core';
import { Builder } from '../scene-assets/lib/kit.js';
import { hash } from '../scene-assets/lib/kit.js';
import { CAP, CLOCK, STOPS } from './content.js';
import { Board, FONT, label } from './draw.js';
import { Blocks, HOT, IDLE, RED, TEAL, WEIGHT } from './parts.js';
import { C, comet, Ctx, ease, fract, lerp, OTHERS, Path, span, Stage, Step, V } from './stage.js';

const MONO = '"Roboto Mono", "SF Mono", Menlo, Consolas, monospace';
const SX = [-0.58, -0.29, 0, 0.29, 0.58];
const SZ = [0.1, 0.02, -0.01, 0.02, 0.1];
const TOP = 0.03;
/** Your message waits here at every stop. */
const seat = (i: number): Vector3 => V(SX[i], TOP + 0.055, SZ[i] + 0.02);

export class SoftwareStage extends Stage {
  readonly ratio = 0;
  readonly where = 'in de software  ·  inside the software';
  readonly place = V(0, 0.92, -0.8);
  readonly focus = seat(4);
  readonly steps: Step[] = [
    { cap: CAP.door, dur: 12, clock: [0, 30] }, { cap: CAP.check, dur: 12, clock: [30, 70] }, { cap: CAP.queue, dur: 11, clock: [70, 110] },
    { cap: CAP.plan, dur: 14, clock: [110, 165] }, { cap: CAP.engine, dur: 12, clock: [165, CLOCK.gateway] },
  ];
  private panel = new Board(1536, 640, 1.3);
  private shown = '';
  private blocks = new Blocks(260, 0.06);
  private lane: Path;
  private hops: Path[] = [];
  private lastHop = -1;

  constructor() {
    super();
    const b = new Builder();
    SX.forEach((x, i) => {
      b.bevel(x, 0.012, SZ[i], 0.245, 0.026, 0.23, '#141d33', 'matte', 0.006);
      b.box(x, 0.0262, SZ[i] + 0.108, 0.2, 0.0015, 0.004, '#3f8fd6', 'glow');
      if (i < 4) { // connecting rail
        const dx = SX[i + 1] - x, dz = SZ[i + 1] - SZ[i];
        for (let k = 0; k < 6; k++) b.box(x + dx * (0.44 + k * 0.024), 0.008, SZ[i] + dz * (0.44 + k * 0.024), 0.005, 0.006, 0.05, '#3a4c74');
      }
    });
    // 1 gate
    for (const s of [-1, 1]) b.bevel(SX[0] + s * 0.07, TOP + 0.06, SZ[0] - 0.02, 0.022, 0.12, 0.03, '#8fa2c6', 'metal', 0.003);
    b.bevel(SX[0], TOP + 0.13, SZ[0] - 0.02, 0.165, 0.022, 0.034, '#8fa2c6', 'metal', 0.003);
    // 3 conveyor
    b.bevel(SX[2], TOP + 0.012, SZ[2], 0.24, 0.012, 0.07, '#0b101d', 'matte', 0.004);
    for (const s of [-1, 1]) b.box(SX[2], TOP + 0.014, SZ[2] + s * 0.039, 0.242, 0.02, 0.006, '#8fa2c6', 'metal');
    // 5 server
    b.bevel(SX[4], TOP + 0.02, SZ[4] - 0.035, 0.2, 0.036, 0.12, '#5d6a87', 'metal', 0.003);
    this.root.add(b.build('Stops'));
    this.add(this.blocks.mesh);
    this.add(this.panel.mesh, 0, 0.395, -0.24);
    STOPS.forEach((s, i) => { const l = label(s.name, '', '', 0.22, '#cfe2ff'); this.add(l, SX[i], -0.035, SZ[i] + 0.13); });
    for (let i = 0; i < 4; i++) {
      const a = seat(i), z = seat(i + 1);
      this.hops.push(new Path(Array.from({ length: 9 }, (_, k) => V(lerp(a.x, z.x, k / 8), a.y + 0.07 * Math.sin((Math.PI * k) / 8), lerp(a.z, z.z, k / 8)))));
    }
    this.lane = new Path(SX.map((x, i) => V(x, TOP + 0.03, SZ[i] - 0.075)));
  }

  /** Code left, message right. `n` card rows and `hot` lines appear as the stop does its work. */
  private drawPanel(i: number, n: number, hot: boolean): void {
    const key = `${i}|${n}|${hot}`;
    if (key === this.shown) return;
    this.shown = key;
    const s = STOPS[i];
    this.panel.draw((c, w, h) => {
      const split = 910;
      c.fillStyle = 'rgba(8,12,24,0.95)';
      c.beginPath(); c.roundRect(4, 4, split - 24, h - 8, 30); c.fill();
      c.strokeStyle = 'rgba(90,130,200,0.45)'; c.lineWidth = 3; c.stroke();
      c.textBaseline = 'middle';
      c.font = `600 28px ${FONT}`; c.fillStyle = '#7fb4ec';
      c.fillText(`${s.file}   ·   vereenvoudigd · simplified`, 40, 46);
      s.code.forEach((line, k) => {
        const y = 116 + k * 64, lit = hot && s.hot.includes(k);
        if (lit) { c.fillStyle = 'rgba(255,154,46,0.2)'; c.fillRect(16, y - 31, split - 52, 62); c.fillStyle = '#ff9a2e'; c.fillRect(16, y - 31, 7, 62); }
        c.font = `${lit ? 600 : 400} 36px ${MONO}`;
        c.fillStyle = line.trim().startsWith('#') ? '#7f90b2' : lit ? '#ffe2b8' : '#c9d6ee';
        c.fillText(line, 40, y, split - 90);
      });
      c.fillStyle = '#2a1a07';
      c.beginPath(); c.roundRect(split, 4, w - split - 4, h - 8, 30); c.fill();
      c.strokeStyle = '#ffb347'; c.lineWidth = 5; c.stroke();
      c.font = `600 28px ${FONT}`; c.fillStyle = '#ffc98a';
      c.fillText('jouw bericht · your message', split + 34, 46);
      s.card.slice(0, n).forEach(([k, v], r) => {
        const y = 130 + r * 165;
        c.font = `500 32px ${FONT}`; c.fillStyle = '#d9b98c'; c.fillText(k, split + 34, y, w - split - 70);
        c.font = `700 46px ${FONT}`; c.fillStyle = v.startsWith('✕') ? '#ff8a8a' : '#fff3e0'; c.fillText(v, split + 34, y + 56, w - split - 70);
      });
    });
  }

  update(c: Ctx): void {
    const g = c.glow, t = c.time, i = c.step, p = c.p, b = this.blocks;
    this.drawPanel(i, Math.min(3, Math.floor(span(p, 0.22, 0.7) * 3.3)), p > 0.15);
    // other people's messages keep flowing behind yours
    for (let k = 0; k < 7; k++) comet(g, this.lane, fract(t * 0.09 + k / 7), 0.02, OTHERS[k % 3], 6, 0.03, 0.75);
    // your message: rests, then hops to the next stop
    const hop = span(p, 0.9, 1);
    if (i < 4 && hop > 0) this.hops[i].at(ease(hop), at); else at.copy(seat(i));
    if (i !== this.lastHop) { this.lastHop = i; c.ping(i * 2, 0.16); }
    b.begin();
    const locked = i === 0 && p < 0.35;
    b.put(at.x, at.y, at.z, 0.05, 0.036, 0.036, locked ? IDLE : HOT, locked ? 3 : 1);
    if (locked) { b.put(at.x, at.y, at.z + 0.02, 0.014, 0.014, 0.006, HOT); }
    g.p(at.x, at.y, at.z, 0.11, C.amber, locked ? 0.15 : 0.45);
    // 1: the gate opens
    const open = i > 0 ? 1 : ease(span(p, 0.25, 0.45));
    for (const s of [-1, 1]) b.put(SX[0] + s * (0.03 + 0.05 * open), TOP + 0.06, SZ[0] - 0.02, 0.058 * (1 - 0.8 * open), 0.11, 0.006, WEIGHT, 1.2);
    // 2: three checks
    for (let k = 0; k < 3; k++) {
      const ok = i > 1 || (i === 1 && p > 0.25 + k * 0.18);
      b.put(SX[1] - 0.06 + k * 0.06, TOP + 0.1, SZ[1] - 0.04, 0.036, 0.036, 0.014, ok ? TEAL : IDLE, ok ? 1.5 : 1.6);
      b.put(SX[1] - 0.06 + k * 0.06, TOP + 0.04, SZ[1] - 0.04, 0.005, 0.09, 0.005, IDLE, 3);
      if (ok) g.p(SX[1] - 0.06 + k * 0.06, TOP + 0.1, SZ[1] - 0.03, 0.06, C.cyan, 0.5);
    }
    // 3: messages in order on the belt
    for (let k = 0; k < 6; k++) {
      const u = fract(k / 6 + t * 0.06), x = SX[2] - 0.12 + u * 0.24;
      if (i === 2 && Math.abs(x - at.x) < 0.045) continue;
      b.put(x, TOP + 0.03, SZ[2], 0.026, 0.02, 0.024, OTHERS[k % 3], 0.7);
    }
    for (let k = 0; k < 11; k++) b.put(SX[2] - 0.12 + fract(k / 11 + t * 0.06) * 0.24, TOP + 0.0188, SZ[2], 0.003, 0.001, 0.066, IDLE, 3);
    // 4: the cluster, 3 nodes x 4 small GPUs and 1 node x 8 large ones
    const scan = i === 3 ? span(p, 0.12, 0.6) : i > 3 ? 1 : 0, look = Math.floor(scan * 20);
    for (let k = 0; k < 20; k++) {
      const small = k < 12, col = small ? k % 4 : (k - 12) % 4, row = small ? Math.floor(k / 4) : 3 + Math.floor((k - 12) / 4) * 1.35;
      const x = SX[3] - 0.066 + col * 0.044, z = SZ[3] - 0.085 + row * 0.029, tall = small ? 0.022 : 0.044;
      const chosen = k === 17 && scan >= 1, passed = i >= 3 && k < look;
      b.put(x, TOP + tall / 2, z, 0.034, tall, small ? 0.018 : 0.026, chosen ? HOT : passed && small ? RED : small ? IDLE : WEIGHT, chosen ? 1.2 : passed && small ? 0.8 : small ? 2.4 : 1);
      if (i === 3 && k === look) g.p(x, TOP + tall + 0.01, z, 0.05, C.white, 0.8);
      if (chosen) g.p(x, TOP + tall + 0.012, z, 0.09 + 0.02 * Math.sin(t * 6), C.amber, 0.9);
    }
    // 5: the engine, eight GPUs, answers run back along the lane
    for (let k = 0; k < 8; k++) b.put(SX[4] - 0.077 + k * 0.022, TOP + 0.05, SZ[4] - 0.035, 0.016, 0.03, 0.1, k === 5 && i === 4 ? HOT : WEIGHT, 0.7 + 0.4 * Math.sin(t * 5 + hash(k) * 9));
    if (i === 4 && p > 0.45) comet(g, this.lane, 1 - fract(t * 0.35), 0.03, C.amber, 10, 0.05, 0.9);
    b.end();
  }
}
const at = new Vector3();
