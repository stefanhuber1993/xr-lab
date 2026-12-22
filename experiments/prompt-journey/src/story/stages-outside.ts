/** Science Park, the tower, the server room. */
import { Object3D, Vector3 } from '@iwsdk/core';
import {
  CITY_K, cityUniforms, floorY, OFFICE_AT, TOWER_AT, TOWER_FLOORS, TOWER_K, towerUniforms,
} from '../scene-assets/campus.scene-asset.js';
import { hash } from '../scene-assets/lib/kit.js';
import { RACK, rackX, STATIONS } from '../scene-assets/machine.scene-asset.js';
import { models } from '../scene-assets/models.js';
import { ANSWER, ANSWER_EN, CAP, CLOCK, HINT, PROMPT } from './content.js';
import { Board, FONT, label } from './draw.js';
import { C, comet, Ctx, ease, fract, lerp, OTHERS, Path, span, Stage, Step, V } from './stage.js';

const k = CITY_K;
const office = V(OFFICE_AT.x * k, (OFFICE_AT.top + 4) * k, OFFICE_AT.z * k);
const towerTop = V(TOWER_AT.x * k, 76 * k, TOWER_AT.z * k);
const towerFoot = V(TOWER_AT.x * k, 8 * k, TOWER_AT.z * k);
/** The real cable route is not public; this one simply follows the street. */
const FIBRE = [office, V(108 * k, 5 * k, -3 * k), V(40 * k, 5 * k, 0), V(-60 * k, 5 * k, -3 * k), V(-112 * k, 5 * k, -20 * k), towerFoot];

export class CityStage extends Stage {
  readonly ratio = 400;
  readonly place = V(0, 1.04, -1.12);
  readonly focus = towerFoot.clone().setY(36 * k);
  readonly steps: Step[];
  private fibre = new Path(FIBRE);
  private back = new Path([towerTop, V(-20 * k, 130 * k, -26 * k), office]);
  private arcs: Path[] = [];
  private bubble = new Board(1024, 330, 0.5);
  private officeTag = label('SURF', 'Science Park 140', '', 0.34, '#ffc98a');
  private towerTag = label('AMS17', 'datacenter', 'data center', 0.32, '#a9d4ff');
  private words = -2;

  /** The same model opens and closes the story. */
  constructor(readonly closing: boolean) {
    super();
    this.root.add(models.city.clone());
    this.add(this.officeTag, office.x + 0.03, office.y + 0.06, office.z);
    this.add(this.towerTag, towerTop.x, towerTop.y + 0.075, towerTop.z);
    this.bubble.mesh.userData.billboard = true;
    this.add(this.bubble.mesh, office.x - 0.02, office.y + 0.23, office.z);
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + hash(i), r = 1.09;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      this.arcs.push(new Path(Array.from({ length: 9 }, (_, j) => {
        const u = j / 8;
        return V(lerp(x, towerTop.x, u), lerp(0.01, towerTop.y * 0.8, u) + 0.32 * Math.sin(Math.PI * u) * (0.6 + 0.6 * hash(i + 50)), lerp(z, towerTop.z, u));
      })));
    }
    const T = CLOCK.total;
    this.steps = closing
      ? [
          { cap: CAP.home, dur: 6, clock: [T, T] },
          { cap: CAP.stream, dur: 12, clock: [T, T] },
          { cap: CAP.finale, dur: 15, clock: [T, T] },
          { cap: CAP.finale, clock: [T, T], pull: { path: [office.clone(), office.clone().add(V(0, 0.18, 0.05))], hint: HINT.again } },
        ]
      : [
          { cap: CAP.intro, dur: 13, clock: [0, 0] },
          { cap: CAP.fibre, clock: [0, 0], pull: { path: FIBRE, hint: HINT.fibre, gain: 1.15 } },
        ];
  }

  private write(n: number): void {
    if (n === this.words) return;
    this.words = n;
    const text = n < 0 ? PROMPT.nl : ANSWER.slice(0, n).join(' ');
    const sub = n < 0 ? PROMPT.en : n >= ANSWER.length ? ANSWER_EN : '';
    this.bubble.draw((c, w, h) => {
      c.fillStyle = 'rgba(38,24,8,0.92)';
      c.strokeStyle = '#ffb347';
      c.lineWidth = 5;
      c.beginPath();
      c.roundRect(6, 6, w - 12, h - 12, 46);
      c.fill();
      c.stroke();
      c.textAlign = 'center';
      c.fillStyle = '#fff3e0';
      c.font = `600 ${n >= 7 ? 54 : 66}px ${FONT}`;
      const words = text.split(' '), lines = [''];
      for (const q of words) {
        const t = `${lines[lines.length - 1]} ${q}`.trim();
        if (c.measureText(t).width > w - 90) lines.push(q);
        else lines[lines.length - 1] = t;
      }
      lines.forEach((l, i) => c.fillText(l, w / 2, (lines.length > 1 ? 100 : 145) + i * (n >= 7 ? 64 : 78)));
      c.font = `400 40px ${FONT}`;
      c.fillStyle = '#ffcf96';
      c.fillText(sub, w / 2, 285, w - 70);
    });
  }

  update(c: Ctx): void {
    const g = c.glow, t = c.time;
    cityUniforms.uTime.value = t;
    cityUniforms.uRise.value = this.closing ? 1 : ease(span(this.at(c, 0), 0.02, 0.4));
    // faint fibre line, always running
    const show = this.closing ? 1 : span(this.at(c, 0), 0.5, 0.8);
    for (let i = 0; i < 90; i++) {
      this.fibre.at(i / 90, tmp);
      g.p(tmp.x, tmp.y, tmp.z, 0.009, C.amber, show * (0.16 + 0.3 * Math.max(0, Math.sin(i * 0.35 - t * 5))));
    }
    if (!this.closing) {
      this.bubble.mesh.visible = c.step === 0 ? c.p > 0.45 : c.p < 0.12;
      this.write(-1);
      this.officeTag.visible = this.towerTag.visible = show > 0.1;
      if (c.step === 0 && c.p > 0.45) g.p(office.x, office.y, office.z, 0.07 + 0.02 * Math.sin(t * 4), C.amber, span(c.p, 0.45, 0.55));
      return;
    }
    const home = this.at(c, 0), stream = this.at(c, 1), all = this.at(c, 2);
    this.bubble.mesh.visible = home > 0.75;
    const f = stream * ANSWER.length, n = stream > 0 ? Math.min(ANSWER.length, 1 + Math.floor(f * 1.12)) : 1;
    if (n !== this.words && this.words > 0 && n > this.words) c.ping(n + 3);
    this.write(n);
    if (c.step === 0) comet(g, this.back, ease(span(home, 0.1, 0.75)), 0.06, C.amber, 22, 0.2);
    if (c.step === 1) for (let i = 0; i < 2; i++) comet(g, this.back, fract(f * 1.12 + i * 0.5), 0.045, C.amber, 14, 0.18);
    const n2 = Math.floor(this.arcs.length * span(all, 0, 0.5)) * (c.step >= 2 ? 1 : 0);
    for (let i = 0; i < n2; i++) {
      const u = fract(t * (0.16 + 0.12 * hash(i)) + hash(i + 9));
      comet(g, this.arcs[i], i % 3 ? u : 1 - u, 0.03, OTHERS[i % 3], 12, 0.14, 0.9);
    }
    g.p(office.x, office.y, office.z, 0.05, C.amber, home > 0.75 ? 0.8 : 0);
    g.p(towerTop.x, towerTop.y, towerTop.z, 0.07 + 0.015 * Math.sin(t * 6), C.blue, 0.6);
  }
}
const tmp = new Vector3();

export class TowerStage extends Stage {
  readonly ratio = 70;
  readonly place = V(0, 0.52, -1.05);
  private readonly floor = 6;
  private y = floorY(6) + 0.02;
  readonly focus = V(0.1, this.y, 0.05);
  private h = 73 * TOWER_K;
  readonly steps: Step[] = [
    { cap: CAP.facade, clock: [0, 0], pull: { path: [V(0.12, this.h * 0.97, 0.27), V(0.12, 0.12, 0.27)], hint: HINT.facade } },
    { cap: CAP.floor, dur: 10, clock: [0, 0] },
  ];
  private way = new Path([V(0.8, 0.02, 0.1), V(-0.3, 0.02, 0.1), V(-0.34, 0.05, 0.06), V(-0.34, this.y, 0.06), V(0.1, this.y, 0.06), this.focus]);
  private last = -1;

  constructor() {
    super();
    this.root.add(models.tower.clone());
  }
  update(c: Ctx): void {
    const g = c.glow, t = c.time, open = this.at(c, 0), go = this.at(c, 1);
    towerUniforms.uCut.value = open >= 1 ? -1 : lerp(this.h * 1.03, 0.004, ease(open));
    // other traffic: data moving along every floor that is already visible
    for (let i = 0; i < 260; i++) {
      const f = i % TOWER_FLOORS, y = floorY(f) + 0.036;
      if (y < towerUniforms.uCut.value) continue;
      const u = fract(hash(i) + t * (0.05 + 0.09 * hash(i + 300)) * (i % 2 ? 1 : -1));
      g.p(lerp(-0.36, 0.36, u), y, (Math.floor(hash(i + 7) * 3) - 1) * 0.1 + 0.05, 0.012, OTHERS[i % 3], 0.75);
    }
    if (c.step === 1) {
      comet(g, this.way, ease(span(go, 0.02, 0.8)), 0.05, C.amber, 26, 0.16);
      const fl = Math.floor(ease(span(go, 0.02, 0.8)) * 12);
      if (fl !== this.last) c.ping((this.last = fl));
      const lit = span(go, 0.78, 0.9);
      for (let i = 0; i < 40; i++) g.p(lerp(-0.36, 0.36, i / 39), floorY(this.floor) + 0.003, 0.17, 0.02, C.amber, lit * 0.5);
      g.p(this.focus.x, this.focus.y, this.focus.z, 0.1 + 0.02 * Math.sin(t * 6), C.amber, lit);
    }
  }
}

export class RoomStage extends Stage {
  readonly ratio = 12;
  readonly place = V(0, 0.92, -0.82);
  private nodeX = rackX(STATIONS[3]);
  private nodeY = 0.095;
  readonly focus = V(this.nodeX, this.nodeY, 0.44);
  readonly steps: Step[] = [
    { cap: CAP.room, dur: 10, clock: [0, 0] },
    { cap: CAP.rack, clock: [0, 0], pull: { path: [V(this.nodeX, this.nodeY, 0.27), V(this.nodeX, this.nodeY + 0.01, 0.5)], hint: HINT.rack } },
  ];
  private node: Object3D;
  private trays: Path[] = [];
  private way = new Path([V(-0.6, 0.24, 0.2), V(this.nodeX, 0.24, 0.2), V(this.nodeX, 0.24, 0.257), V(this.nodeX, this.nodeY, 0.257)]);

  constructor() {
    super();
    const m = models.room.clone();
    this.root.add(m);
    this.node = m.getObjectByName('Node')!;
    for (const zz of [RACK.front, -0.06, -0.3]) this.trays.push(new Path([V(-0.54, 0.237, zz), V(0.54, 0.237, zz)]));
  }
  update(c: Ctx): void {
    const g = c.glow, t = c.time, pull = this.at(c, 1);
    this.node.position.set(this.nodeX, this.nodeY + 0.01 * pull, RACK.front + 0.005 + 0.25 * pull);
    this.trays.forEach((path, r) => {
      for (let i = 0; i < 34; i++) {
        path.at(fract(hash(i + r * 40) + t * (0.08 + 0.1 * hash(i + 90)) * (i % 3 ? 1 : -1)), tmp);
        g.p(tmp.x, tmp.y, tmp.z + (hash(i) - 0.5) * 0.03, 0.012, OTHERS[i % 3], 0.8);
      }
    });
    if (c.step === 0) comet(g, this.way, ease(span(c.p, 0.3, 0.85)), 0.045, C.amber, 18, 0.12);
    if (c.step === 1 || c.p > 0.85) g.p(this.node.position.x, this.node.position.y, this.node.position.z + 0.045, 0.05, C.amber, 0.5);
  }
}
