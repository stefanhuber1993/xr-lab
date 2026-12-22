/** Server, GPU card, chip. */
import { BoxGeometry, Color, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, Object3D } from '@iwsdk/core';
import { chipUniforms, HERO_CORE, tensorPos } from '../scene-assets/chip.scene-asset.js';
import { hash } from '../scene-assets/lib/kit.js';
import { GPU, gpuZ, HERO_GPU, MEM, NODE } from '../scene-assets/machine.scene-asset.js';
import { models } from '../scene-assets/models.js';
import { CAP, CLOCK, HINT } from './content.js';
import { Board, FONT, label } from './draw.js';
import { C, comet, Ctx, ease, fract, lerp, OTHERS, Path, span, Stage, Step, V } from './stage.js';

const G = CLOCK.gateway;

export class NodeStage extends Stage {
  readonly ratio = 1;
  readonly place = V(0, 0.88, -0.62);
  readonly focus = V(NODE.gpuX, 0.4, gpuZ(HERO_GPU));
  readonly steps: Step[] = [
    { cap: CAP.lid, clock: [G, G], pull: { path: [V(0, NODE.tall + 0.012, 0.21), V(0, NODE.tall + 0.34, 0.16)], hint: HINT.lid } },
    { cap: CAP.bus, dur: 14, clock: [G, G + 1] },
    { cap: CAP.gpu, clock: [G + 1, G + 1], pull: { path: [V(NODE.gpuX, 0.15, gpuZ(HERO_GPU)), V(NODE.gpuX, 0.42, gpuZ(HERO_GPU))], hint: HINT.gpu } },
  ];
  private lid: Object3D;
  private fans: InstancedMesh;
  private gpu: Object3D;
  private way = new Path([V(0.42, 0.06, 0.17), V(0.33, 0.12, 0.17), V(0.0, 0.19, 0.16), V(-0.135, 0.13, 0.108), V(-0.03, 0.05, 0.1), V(0.03, 0.03, gpuZ(HERO_GPU)), V(NODE.gpuX, 0.15, gpuZ(HERO_GPU))]);
  private others: Path[] = [];
  private m = new Matrix4();

  constructor() {
    super();
    const s = models.server.clone();
    this.root.add(s);
    this.lid = s.getObjectByName('Lid')!;
    this.fans = s.getObjectByName('Fans') as InstancedMesh;
    this.fans.frustumCulled = false;
    this.gpu = s.getObjectByName(`Gpu${HERO_GPU}`)!;
    for (let i = 0; i < 8; i++) if (i !== HERO_GPU) this.others.push(new Path([V(0.42, 0.06, 0.17), V(0.33, 0.13, 0.12), V(-0.135, 0.125, i % 2 ? 0.108 : -0.108), V(0.02, 0.03, gpuZ(i)), V(NODE.gpuX, 0.15, gpuZ(i))]));
  }
  update(c: Ctx): void {
    const g = c.glow, t = c.time, open = this.at(c, 0), run = this.at(c, 1), out = this.at(c, 2);
    const away = c.step >= 1 ? ease(span(run, 0, 0.12)) : 0;
    this.lid.position.set(0, NODE.tall + 0.002 + 0.33 * open - 0.42 * away, -0.42 * away);
    this.lid.rotation.x = -1.35 * away - 0.25 * open * (1 - away);
    for (let i = 0; i < 4; i++) {
      this.m.makeRotationX(t * (22 + i) + i).setPosition(-0.265, 0.09, -0.159 + i * 0.106);
      this.fans.setMatrixAt(i, this.m);
    }
    this.fans.instanceMatrix.needsUpdate = true;
    this.gpu.position.y = 0.082 + 0.27 * out;
    if (open < 0.3) return;
    this.others.forEach((p, i) => { for (let j = 0; j < 2; j++) comet(g, p, fract(t * (0.22 + 0.05 * hash(i)) + j * 0.5 + hash(i)), 0.016, OTHERS[i % 3], 8, 0.07, 0.8 * open); });
    for (let i = 0; i < 8; i++) if (i !== HERO_GPU) g.p(NODE.gpuX, 0.145, gpuZ(i), 0.03 + 0.01 * Math.sin(t * 7 + i), OTHERS[i % 3], 0.6 * open);
    if (c.step === 1) comet(g, this.way, ease(span(run, 0.12, 0.8)), 0.04, C.amber, 20, 0.12);
    if (c.step === 2 || run > 0.8) g.p(NODE.gpuX, this.gpu.position.y + 0.06, gpuZ(HERO_GPU), 0.09 + 0.02 * Math.sin(t * 5), C.amber, 0.9);
  }
}

/** Colours of eight people sharing the GPU; number 0 is you. */
const USERS = ['#ff9a2e', '#3fd0c8', '#8f7bff', '#ff6f91', '#6fdc7a', '#e8d25a', '#58a8ff', '#d98cff'].map((h) => new Color(h));

export class GpuStage extends Stage {
  readonly ratio = 1 / 3;
  readonly place = V(0, 0.98, -0.72);
  readonly focus = V(GPU.dieX, GPU.top, 0);
  readonly steps: Step[] = [
    { cap: CAP.cooler, clock: [G + 1, G + 1], pull: { path: [V(0, 0.11, 0.15), V(0, 0.42, 0.1)], hint: HINT.cooler } },
    { cap: CAP.memory, dur: 15, clock: [G + 1, G + 2] },
    { cap: CAP.batch, dur: 16, clock: [G + 2, G + 4] },
    { cap: CAP.die, clock: [G + 4, G + 4], pull: { path: [V(GPU.dieX + 0.05, 0.27, 0.16), V(GPU.dieX, GPU.top + 0.01, 0)], hint: HINT.die } },
  ];
  private cooler: Object3D;
  private tiles: InstancedMesh;
  private weights: Path[] = [];
  private lanes: Path[] = [];
  private col = new Color();
  private slate = new Color('#2d62b5');
  private empty = new Color('#1a2338');
  private drawn = -1;
  private tag: Mesh;

  constructor() {
    super();
    const m = models.gpu.clone();
    this.root.add(m);
    this.root.rotation.x = 0.3;
    this.cooler = m.getObjectByName('Cooler')!;
    // 96 tiles of 1 GB: 63 for the model, 33 for conversations
    this.tiles = new InstancedMesh(new BoxGeometry(0.036, 0.02, 0.008), new MeshLambertMaterial(), 96);
    const mat = new Matrix4();
    for (let i = 0; i < 96; i++) {
      this.tiles.setMatrixAt(i, mat.makeTranslation(-0.32 + (i % 16) * 0.0405, 0.36 - Math.floor(i / 16) * 0.0245, -0.21));
      this.tiles.setColorAt(i, this.empty);
    }
    this.add(this.tiles);
    this.tag = label('96 GB', '', '', 0.2, '#cfe2ff');
    this.add(this.tag, 0.4, 0.3, -0.2);
    for (const [x, z] of MEM) this.weights.push(new Path([V(x, 0.014, z), V(lerp(x, GPU.dieX, 0.5), 0.05, z * 0.5), V(GPU.dieX, 0.026, 0)]));
    for (let u = 0; u < 8; u++) this.lanes.push(new Path([V(0.52, 0.07, -0.12 + u * 0.034), V(0.16, 0.07, -0.09 + u * 0.026), V(GPU.dieX, 0.03, -0.028 + u * 0.008)]));
  }
  update(c: Ctx): void {
    const g = c.glow, t = c.time, off = this.at(c, 0), mem = this.at(c, 1), bat = this.at(c, 2);
    const away = c.step >= 1 ? ease(span(mem, 0, 0.1)) : 0;
    this.cooler.position.set(0.1 * away, 0.03 + 0.31 * off - 0.36 * away, -0.52 * away);
    this.cooler.rotation.x = -1.2 * away;
    this.cooler.scale.setScalar(1 - 0.999 * away);
    this.tiles.visible = this.tag.visible = c.step >= 1 && mem > 0.1;
    const loaded = Math.floor(63 * span(mem, 0.12, 0.85)), kv = Math.floor(29 * span(bat, 0.05, 0.95));
    if (loaded * 100 + kv !== this.drawn) {
      this.drawn = loaded * 100 + kv;
      for (let i = 0; i < 96; i++) {
        let col = this.empty;
        if (i < loaded) col = this.slate;
        else if (i >= 63 && i - 63 < kv) col = USERS[Math.floor(hash(i) * 8) % 8];
        // Your pages sit wherever there was room: that is what paged attention is about.
        if (i >= 63 && i - 63 < kv && [2, 9, 17, 25].includes(i - 63)) col = USERS[0];
        this.tiles.setColorAt(i, this.col.copy(col));
      }
      this.tiles.instanceColor!.needsUpdate = true;
    }
    if (c.step === 1 || c.step === 2) {
      this.weights.forEach((p, i) => { for (let j = 0; j < 4; j++) comet(g, p, fract(t * 0.6 + j / 4 + hash(i)), 0.013, C.blue, 5, 0.12, 0.4); });
    }
    if (c.step === 2) {
      this.lanes.forEach((p, u) => {
        const n = u === 0 ? 1 : 1 + (u % 3);
        for (let j = 0; j < n + 2; j++) comet(g, p, fract(t * 0.32 + j / (n + 2) + hash(u)), u === 0 ? 0.032 : 0.02, USERS[u], 7, 0.07, u === 0 ? 0.9 : 0.55);
      });
    }
    if (off > 0.4) g.p(GPU.dieX, 0.035, 0, 0.13 + 0.02 * Math.sin(t * 9), C.amber, 0.22 + 0.12 * bat);
  }
}

export class ChipStage extends Stage {
  /** larger than life */
  readonly ratio = 1 / 36;
  readonly place = V(0, 0.98, -0.78);
  private hero = tensorPos(HERO_CORE, 1);
  readonly focus = V(this.hero[0], this.hero[1] + 0.27, this.hero[2] + 0.06);
  readonly steps: Step[] = [
    { cap: CAP.chip, dur: 12, clock: [G + 4, G + 5] },
    { cap: CAP.layers, dur: 20, clock: [G + 5, CLOCK.total - 6] },
    { cap: CAP.unit, clock: [CLOCK.total - 6, CLOCK.total - 6], pull: { path: [V(this.hero[0], this.hero[1] + 0.02, this.hero[2]), this.focus.clone()], hint: HINT.unit } },
  ];
  private unit: Object3D;
  private counter = new Board(768, 200, 0.42);
  private layer = -1;

  constructor() {
    super();
    const m = models.chip.clone();
    this.root.add(m);
    this.root.rotation.x = 0.16;
    this.unit = m.getObjectByName('HeroUnit')!;
    this.counter.mesh.userData.billboard = true;
    this.add(this.counter.mesh, 0, 0.3, -0.42);
  }
  update(c: Ctx): void {
    const g = c.glow, t = c.time, intro = this.at(c, 0), run = this.at(c, 1), lift = this.at(c, 2);
    chipUniforms.uTime.value = t;
    chipUniforms.uPower.value = ease(span(intro, 0.1, 0.6));
    const L = run * 36, layer = Math.min(36, Math.floor(L) + 1);
    chipUniforms.uSweep.value = c.step === 1 ? lerp(-0.25, 1.25, fract(L)) : c.step === 2 ? -1 : lerp(-0.3, 1.3, fract(t * 0.18));
    this.counter.mesh.visible = c.step === 1;
    if (c.step === 1 && layer !== this.layer) {
      this.layer = layer;
      if (layer % 2) c.ping(Math.floor(layer / 3), 0.09);
      this.counter.draw((x, w, h) => {
        x.textAlign = 'center';
        x.fillStyle = '#ffc169';
        x.font = `700 120px ${FONT}`;
        x.fillText(`${layer} / 36`, w / 2, 112);
        x.fillStyle = '#dfe9fa';
        x.font = `500 50px ${FONT}`;
        x.fillText('laag  ·  layer', w / 2, h - 18);
      });
    }
    if (c.step === 1) {
      const x = lerp(-0.7, 0.7, fract(L));
      for (let i = 0; i < 46; i++) g.p(x + 0.03 * Math.sin(i * 2.1 + t * 6), 0.06 + 0.03 * Math.sin(i * 1.3 + t * 4), lerp(-0.42, 0.42, i / 45), 0.022, i % 5 ? C.blue : C.amber, 0.4);
    }
    const s = 1 + 3.2 * ease(lift);
    this.unit.scale.setScalar(s);
    this.unit.position.set(this.hero[0], this.hero[1] + 0.27 * lift, this.hero[2] + 0.06 * lift);
    this.unit.rotation.y = lift * 1.2;
    if (c.step === 2) g.p(this.unit.position.x, this.unit.position.y, this.unit.position.z, 0.05 + 0.1 * lift, C.amber, 0.4);
  }
}
