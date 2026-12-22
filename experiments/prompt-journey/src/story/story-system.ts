/** Plays the chapters: steps, pull handles, moving and scaling the model, zooms, captions. */
import {
  AmbientLight, BackSide, createSystem, DirectionalLight, Entity, Group, HemisphereLight, Mesh, MeshBasicMaterial, Quaternion,
  SphereGeometry, Vector2, Vector3, VisibilityState,
} from '@iwsdk/core';
import { hash } from '../scene-assets/lib/kit.js';
import { Score } from './audio.js';
import { Board, drawCaption, FONT, Glow, label } from './draw.js';
import { Hands } from './hands.js';
import { C, Ctx, ease, Path, span, Stage, V } from './stage.js';
import { ChipStage, GpuStage, NodeStage } from './stages-machine.js';
import { MatrixStage, WordStage } from './stages-math.js';
import { MemoryStage, TokenStage, TransformerStage } from './stages-model.js';
import { CityStage, RoomStage, TowerStage } from './stages-outside.js';
import { SoftwareStage } from './stage-software.js';
import { ANSWER, TOKENS } from './content.js';
import { Story } from './story-component.js';

const ZOOM_S = 2.2, REWIND_S = 0.85, EYE = 1.62;
/** Chapter numbers (order of this.stages). */
const TOKEN = 6, MATRIX = 9, WORD = 10, MEMORY = 11, HOME = 12;
/** The word's way back out, scene by scene. */
const WAY_OUT = [8, 5, 4, 2, 1, HOME];
const ACTS: [number, string][] = [[0, 'de reis · the trip'], [3, 'de software · the software'], [4, 'de hardware · the hardware'], [6, 'het model · the model'], [8, 'de chip · the chip'], [10, 'het woord · the word'], [11, 'met z’n allen · all together'], [12, 'thuis · home']];

export class StorySystem extends createSystem({ story: { required: [Story] } }) {
  readonly score = new Score();
  private stages: Stage[] = [];
  private e: Entity | null = null;
  private rig = new Group();
  /** user-controlled frame of the current model */
  private pivot = new Group();
  private glow = new Glow(2400);
  private stars = new Glow(700);
  private hands = new Hands();
  private capBoard = new Board(2048, 640, 2.7);
  private clockBoard = new Board(1536, 230, 1.95);
  /** The task, always in view: the sentence with its empty slot. */
  private ribbon = new Board(1536, 130, 1.75);
  private ribbonKey = '';
  private fade!: Mesh<SphereGeometry, MeshBasicMaterial>;
  private hints = new Map<object, Mesh>();
  private hint: Mesh | null = null;
  private paths = new Map<object, Path>();

  private ch = 0;
  private st = 0;
  private p = 0;
  private time = 0;
  private idle = 0;
  private seenGoto = 0;
  private shown: object | null = null;
  private shownClock = '';
  private recenterIn = 0;
  private wasImmersive = false;
  private kick = false;
  /** zoom between chapters */
  private zoom: { t: number; to: number; swapped: boolean; rewind: boolean } | null = null;
  /** which hand holds the handle, and the offset at the moment of the grab */
  private holder = -1;
  private grabOff = new Vector3();
  private grabGain = 1;
  /** hands that move the model */
  private moving = [false, false];
  private prev = [new Vector3(), new Vector3()];
  private ctx!: Ctx;
  private v1 = new Vector3(); private v2 = new Vector3(); private v3 = new Vector3(); private v4 = new Vector3();
  private q = new Quaternion();
  private size = new Vector2();

  init(): void {
    this.world.createTransformEntity(this.rig, { persistent: true });
    this.rig.name = 'StoryRig';
    this.pivot.name = 'StoryPivot';
    this.stages = [new CityStage(false), new TowerStage(), new RoomStage(), new SoftwareStage(), new NodeStage(), new GpuStage(), new TokenStage(), new TransformerStage(), new ChipStage(), new MatrixStage(), new WordStage(), new MemoryStage(), new CityStage(true)];
    this.stages.forEach((s, i) => { s.root.visible = i === 0; s.root.name = `Stage${i}`; this.pivot.add(s.root); });
    const key = new DirectionalLight('#eef2ff', 1.7), rim = new DirectionalLight('#ffbe7a', 0.9);
    key.position.set(-1.2, 2.6, 1.6);
    rim.position.set(1.8, 0.9, -1.4);
    this.rig.add(this.pivot, key, rim, key.target, rim.target, new HemisphereLight('#b9cbf0', '#1c2233', 0.95), new AmbientLight('#ffffff', 0.12), this.stars.points);
    this.capBoard.mesh.position.set(0, 2.08, -2.25);
    this.capBoard.mesh.rotation.x = 0.13;
    this.clockBoard.mesh.position.set(0, 2.68, -2.15);
    this.clockBoard.mesh.rotation.x = 0.2;
    this.ribbon.mesh.position.set(0, 1.55, -2.22);
    this.rig.add(this.capBoard.mesh, this.clockBoard.mesh, this.ribbon.mesh);
    this.fade = new Mesh(new SphereGeometry(0.3, 16, 12), new MeshBasicMaterial({ color: '#02040a', side: BackSide, transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
    this.fade.renderOrder = 100;
    this.fade.frustumCulled = false;
    this.rig.add(this.fade);
    this.ctx = { glow: this.glow, step: 0, p: 0, time: 0, dt: 0, ping: (n, v) => this.score.ping(n, v) };
    for (const s of this.stages) for (const step of s.steps) if (step.pull) {
      this.paths.set(step, new Path(step.pull.path));
      const l = label(step.pull.hint.nl, step.pull.hint.en, '', 0.36, '#ffd79a', true);
      l.visible = false;
      this.rig.add(l);
      this.hints.set(step, l);
    }
    this.enter(0);

    // Desktop: Enter/Space or a click plays the current handle; arrows skip steps.
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === ' ' || ev.key === 'Enter') this.kick = true;
      else if (ev.key === 'ArrowRight') this.advance();
    };
    const onClick = () => { this.kick = true; };
    const canvas = this.world.renderer.domElement;
    window.addEventListener('keydown', onKey);
    canvas.addEventListener('click', onClick);
    this.cleanupFuncs.push(() => { window.removeEventListener('keydown', onKey); canvas.removeEventListener('click', onClick); });
  }

  /** Make chapter i the visible one, model back in its default place. */
  private enter(i: number, st = 0, p = 0): void {
    this.ch = i; this.st = st; this.p = p; this.idle = 0; this.holder = -1; this.kick = false;
    this.moving[0] = this.moving[1] = false;
    const s = this.stages[i];
    this.stages.forEach((o, k) => { o.root.visible = k === i; });
    s.root.add(this.glow.points);
    this.home(s);
    this.score.chapter(i);
  }
  private home(s: Stage): void {
    this.pivot.position.copy(s.place);
    this.pivot.quaternion.identity();
    this.pivot.scale.setScalar(1);
  }

  private startZoom(to: number, rewind = false): void {
    this.zoom = { t: 0, to, swapped: false, rewind };
    this.holder = -1;
    this.moving[0] = this.moving[1] = false;
    this.score.whoosh(!rewind, rewind ? REWIND_S : ZOOM_S);
  }

  private advance(): void {
    if (this.zoom) return;
    const s = this.stages[this.ch];
    this.idle = 0; this.kick = false; this.holder = -1;
    if (this.st < s.steps.length - 1) {
      this.st++; this.p = 0;
      this.score.ping(7, 0.14);
    } else if (this.ch === MEMORY) this.startZoom(WAY_OUT[0], true); // the word flies all the way back out
    else this.startZoom((this.ch + 1) % this.stages.length);
  }

  /** Scale about the focus point: into the old model, then out of a tiny new one (or the reverse). */
  private runZoom(dt: number): number {
    const z = this.zoom!;
    z.t += dt / (z.rewind ? REWIND_S : ZOOM_S);
    const s = this.stages[this.ch];
    if (z.t < 0.5) {
      const u = ease(z.t * 2), k = z.rewind ? 1 - 0.75 * u : Math.exp(1.7 * u * u);
      this.scaleAbout(s, s.focus, k);
      return span(z.t, 0.2, 0.5);
    }
    if (!z.swapped) {
      z.swapped = true;
      const last = z.rewind && z.to === HOME;
      this.enter(z.to);
      if (z.rewind && !last) { this.st = this.stages[z.to].steps.length - 1; this.p = 1; }
    }
    const n = this.stages[this.ch], u = ease(Math.min(1, z.t * 2 - 1));
    this.scaleAbout(n, z.rewind ? n.focus : ZERO, z.rewind ? 1 + 1.6 * (1 - u) : 0.3 + 0.7 * u);
    if (z.t >= 1) {
      this.home(n);
      this.zoom = null;
      if (z.rewind && this.ch !== HOME) this.startZoom(WAY_OUT[WAY_OUT.indexOf(this.ch) + 1], true);
    }
    return 1 - span(z.t, 0.5, 0.8);
  }
  private scaleAbout(s: Stage, focus: Vector3, k: number): void {
    this.v1.copy(focus).applyEuler(s.root.rotation);
    this.pivot.quaternion.identity();
    this.pivot.scale.setScalar(k);
    this.pivot.position.copy(s.place).addScaledVector(this.v1, 1 - k);
  }

  update(delta: number): void {
    if (!this.e) for (const e of this.queries.story.entities) this.e = e;
    const e = this.e;
    if (!e) return;
    const dt = Math.min(delta, 0.05), speed = e.getValue(Story, 'speed') as number;
    this.time += dt;
    const sound = e.getValue(Story, 'sound') as boolean;
    if (sound !== this.score.enabled) this.score.setEnabled(sound);
    const go = e.getValue(Story, 'gotoCount') as number;
    if (go !== this.seenGoto) {
      this.seenGoto = go;
      this.zoom = null;
      const c = Math.min(this.stages.length - 1, Math.max(0, e.getValue(Story, 'gotoChapter') as number));
      this.enter(c, Math.min(this.stages[c].steps.length - 1, e.getValue(Story, 'gotoStep') as number), e.getValue(Story, 'gotoProgress') as number);
    }

    const immersive = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (immersive && !this.wasImmersive) { this.recenterIn = 25; this.score.start(); this.enter(0); this.zoom = null; }
    if (!immersive && this.wasImmersive) { this.rig.position.set(0, 0, 0); this.rig.quaternion.identity(); }
    this.wasImmersive = immersive;
    if (this.recenterIn > 0 && --this.recenterIn === 0) this.recenter();

    this.rig.updateWorldMatrix(true, true);
    this.player.updateWorldMatrix(true, false);
    this.hands.update(this.world.xrFrame, this.world.xrReferenceSpace, this.world.xrSession, this.player.matrixWorld);
    this.player.head.getWorldPosition(this.v4);
    if (!immersive) this.world.camera.getWorldPosition(this.v4);

    let dark = 0;
    if (this.zoom) dark = this.runZoom(dt * Math.max(speed, 0.001));
    else this.playStep(dt, speed, immersive);

    const s = this.stages[this.ch], step = s.steps[this.st];
    let px = 900;
    if (!this.world.renderer.xr.isPresenting) { this.world.renderer.getDrawingBufferSize(this.size); px = this.size.y * 0.5; }
    this.glow.begin(px);
    this.ctx.step = this.st; this.ctx.p = this.p; this.ctx.time = this.time; this.ctx.dt = dt;
    s.update(this.ctx);
    if (step.pull && !this.zoom) this.drawHandle(step);
    this.glow.end();
    for (const b of s.billboards) if (b.visible) b.lookAt(this.v4);
    for (const [k, l] of this.hints) l.visible = k === step && !this.zoom && this.p < 0.5;
    if (this.hint?.visible) this.hint.lookAt(this.v4);
    this.drawStars(px, dt);

    this.fade.visible = dark > 0.003;
    this.fade.material.opacity = dark;
    this.fade.position.copy(this.rig.worldToLocal(this.v1.copy(this.v4)));
    this.captions(e, s, step);
  }

  private playStep(dt: number, speed: number, immersive: boolean): void {
    const s = this.stages[this.ch], step = s.steps[this.st];
    this.moveModel(s, step.pull ? step : null);
    if (step.dur) {
      this.p = Math.min(1, this.p + (dt * speed) / step.dur);
      if (this.p >= 1) this.advance();
      return;
    }
    // A pull step: by hand, or by itself after a while (or at once on the desktop page)
    if (this.holder >= 0) {
      this.idle = 0;
      const h = this.hands.list[this.holder];
      if (!h.pinch) this.holder = -1;
      else {
        this.v1.copy(h.p).sub(this.prev[this.holder]).multiplyScalar(this.grabGain);
        this.prev[this.holder].copy(h.p);
        this.grabOff.add(this.v1);
        s.root.worldToLocal(this.v2.copy(this.grabOff));
        this.p = this.paths.get(step)!.nearest(this.v2, this.p, 0.25, this.v3);
      }
    } else {
      this.idle += dt * speed;
      const wait = immersive ? (this.e!.getValue(Story, 'autoAfter') as number) : 5;
      if (this.idle > wait || this.kick) this.p = Math.min(1, this.p + (dt * Math.max(speed, 0.001)) / 3.2);
    }
    if (this.p >= 0.97) { this.p = 1; this.advance(); }
  }

  /** Pinch the handle to pull it; pinch anywhere else to move, turn and scale the whole model. */
  private moveModel(s: Stage, step: Stage['steps'][number] | null): void {
    const L = this.hands.list;
    if (step) this.handleWorld(s, step, this.v2);
    for (let k = 0; k < 2; k++) {
      const h = L[k];
      if (h.start) {
        this.prev[k].copy(h.p);
        if (step && this.holder < 0 && this.hands.reaches(h, this.v2)) {
          this.holder = k;
          this.grabGain = h.p.distanceTo(this.v2) < 0.16 ? 1 : 1.8;
          this.grabGain *= step.pull!.gain ?? 1;
          this.grabOff.copy(this.v2);
          this.score.ping(2, 0.14);
        } else this.moving[k] = true;
      }
      if (!h.pinch) this.moving[k] = false;
    }
    const [a, b] = this.moving;
    if (!a && !b) return;
    this.v1.copy(L[0].p); this.v3.copy(L[1].p);
    if (a && b) {
      const p0 = this.prev[0], p1 = this.prev[1];
      const d0 = Math.max(0.03, p0.distanceTo(p1)), d1 = Math.max(0.03, this.v1.distanceTo(this.v3));
      const now = this.pivot.scale.x, k = Math.min(6, Math.max(0.4, (now * d1) / d0)) / now;
      const turn = Math.atan2(p1.z - p0.z, p1.x - p0.x) - Math.atan2(this.v3.z - this.v1.z, this.v3.x - this.v1.x);
      const m0 = p0.clone().add(p1).multiplyScalar(0.5), m1 = this.v1.clone().add(this.v3).multiplyScalar(0.5);
      this.rig.worldToLocal(m0); this.rig.worldToLocal(m1);
      this.q.setFromAxisAngle(UP, Math.atan2(Math.sin(turn), Math.cos(turn)));
      this.pivot.position.sub(m0).multiplyScalar(k).applyQuaternion(this.q).add(m1);
      this.pivot.quaternion.premultiply(this.q);
      this.pivot.scale.multiplyScalar(k);
    } else {
      const i = a ? 0 : 1, now = i ? this.v3 : this.v1;
      this.v2.copy(now).sub(this.prev[i]).applyQuaternion(this.q.copy(this.rig.quaternion).invert());
      this.pivot.position.add(this.v2);
    }
    if (a) this.prev[0].copy(L[0].p);
    if (b) this.prev[1].copy(L[1].p);
  }

  private handleWorld(s: Stage, step: Stage['steps'][number], out: Vector3): Vector3 {
    return s.root.localToWorld(this.paths.get(step)!.at(this.p, out));
  }

  private drawHandle(step: Stage['steps'][number]): void {
    const path = this.paths.get(step)!, s = this.stages[this.ch], held = this.holder >= 0;
    path.at(this.p, this.v1);
    const beat = 0.5 + 0.5 * Math.sin(this.time * 4);
    this.glow.p(this.v1.x, this.v1.y, this.v1.z, held ? 0.09 : 0.06 + 0.02 * beat, C.amber, 0.8);
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + this.time * 1.2, r = held ? 0.028 : 0.034 + 0.008 * beat;
      this.glow.p(this.v1.x + Math.cos(a) * r, this.v1.y + Math.sin(a) * r, this.v1.z, 0.01, C.amber, 0.9);
    }
    // dots that run ahead show the way
    for (let i = 0; i < 26; i++) {
      const u = i / 26;
      if (u < this.p) continue;
      path.at(u, this.v2);
      this.glow.p(this.v2.x, this.v2.y, this.v2.z, 0.013, C.amber, 0.2 + 0.8 * Math.max(0, Math.sin(i * 0.5 - this.time * 6)) ** 4);
    }
    this.hint = this.hints.get(step)!;
    s.root.localToWorld(this.v1);
    this.rig.worldToLocal(this.v1);
    // below the handle, a bit towards the viewer
    this.hint.position.set(this.v1.x, this.v1.y - 0.1, this.v1.z + 0.04);
  }

  /** Quiet starfield; during a zoom it rushes past. */
  private drawStars(px: number, dt: number): void {
    this.warp += dt * (this.zoom ? (this.zoom.rewind ? -5 : 4) : 0.02);
    this.stars.begin(px);
    for (let i = 0; i < 420; i++) {
      const a = hash(i) * Math.PI * 2, r = 5 + 9 * hash(i + 1000), z = -14 + 28 * (((hash(i + 2000) + this.warp / 28) % 1 + 1) % 1);
      const y = 1 + Math.sin(a) * r;
      if (y < -1.5) continue;
      this.stars.p(Math.cos(a) * r, y, z, this.zoom ? 0.1 : 0.05, C.white, (this.zoom ? 0.9 : 0.4) * (0.3 + 0.7 * hash(i + 3000)));
    }
    this.stars.end();
  }
  private warp = 0;

  private captions(e: Entity, s: Stage, step: Stage['steps'][number]): void {
    if (step.cap !== this.shown && !(this.zoom?.rewind)) { this.shown = step.cap; drawCaption(this.capBoard, step.cap); }
    this.capBoard.mesh.visible = !this.zoom?.rewind;
    const ms = step.clock[0] + (step.clock[1] - step.clock[0]) * this.p;
    // The rewind is story-telling, the clock stays at the end time.
    const shownMs = this.zoom?.rewind || this.ch >= MEMORY ? 227.2 : ms;
    const tall = 1.7 * s.ratio;
    const you = s.ratio === 0 ? s.where : 'jij bent  ·  you are  ' + ( tall >= 10 ? `${Math.round(tall)} m` : tall >= 1 ? `${tall.toFixed(1).replace('.', ',')} m` : `${Math.round(tall * 100)} cm`);
    const text = `${shownMs.toFixed(1)}|${you}|${this.ch}`;
    if (text !== this.shownClock) {
      this.shownClock = text;
      this.clockBoard.draw((c, w, h) => {
        c.textBaseline = 'middle';
        c.textAlign = 'left';
        c.fillStyle = '#ffb347';
        c.font = `700 84px ${FONT}`;
        c.fillText(`${shownMs.toFixed(1).replace('.', ',')} ms`, 30, 62);
        c.textAlign = 'right';
        c.fillStyle = '#cfe2ff';
        c.font = `500 46px ${FONT}`;
        c.fillText(you, w - 30, 64, w - 480);
        // where are we in the story?
        const n = this.stages.length, act = ACTS.filter(([k]) => k <= this.ch).length - 1, gap = 12, bw = (w - 60 - gap * (n - 1)) / n;
        for (let k = 0; k < n; k++) {
          c.fillStyle = k === this.ch ? '#ffb347' : k < this.ch ? '#5a7fb8' : '#22304f';
          c.beginPath();
          c.roundRect(30 + k * (bw + gap), 134, bw, 14, 7);
          c.fill();
        }
        c.textAlign = 'left';
        c.fillStyle = '#9fb8de';
        c.font = `500 38px ${FONT}`;
        const x0 = 30 + ACTS[act][0] * (bw + gap);
        c.fillText(ACTS[act][1], Math.min(x0, w - 30 - c.measureText(ACTS[act][1]).width), 190);
      });
      e.setValue(Story, 'statClockMs', shownMs);
    }
    this.drawRibbon();
    if (e.getValue(Story, 'chapter') !== this.ch) e.setValue(Story, 'chapter', this.ch);
    if (e.getValue(Story, 'step') !== this.st) e.setValue(Story, 'step', this.st);
    e.setValue(Story, 'progress', this.p);
    e.setValue(Story, 'statPull', !!step.pull && !this.zoom);
    const h = this.hands.list, hs = `${this.holder}|${h[0].tracked ? 'L' : '-'}${h[0].pinch ? '*' : ''}${h[1].tracked ? 'R' : '-'}${h[1].pinch ? '*' : ''}`;
    if (e.getValue(Story, 'statHands') !== hs) e.setValue(Story, 'statHands', hs);
  }

  private drawRibbon(): void {
    const show = !this.zoom?.rewind && ((this.ch >= TOKEN && this.ch <= MEMORY && this.ch !== MATRIX) || (this.ch === 5 && this.st === 2));
    this.ribbon.mesh.visible = show;
    if (!show) return;
    const filled = this.ch === MEMORY || (this.ch === WORD && this.st === 1 && this.p > 0.9);
    const blink = Math.floor(this.time * 1.6) % 2, key = `${filled}|${blink}`;
    if (key === this.ribbonKey) return;
    this.ribbonKey = key;
    this.ribbon.draw((c, w, h) => {
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      c.font = `600 62px ${FONT}`;
      const words = [`${TOKENS.slice(0, 5).join(' ')}?`, ...(filled ? [ANSWER[0]] : [])];
      const widths = words.map((t) => c.measureText(t).width), slot = 190, total = widths.reduce((a, b) => a + b + 26, 0) + slot;
      let x = (w - total) / 2;
      words.forEach((t, i) => { c.fillStyle = i ? '#ffc169' : '#eef3fc'; c.fillText(t, x, h / 2); x += widths[i] + 26; });
      c.strokeStyle = '#ffb347';
      c.fillStyle = blink ? 'rgba(255,154,46,0.38)' : 'rgba(255,154,46,0.1)';
      c.lineWidth = 6;
      c.beginPath();
      c.roundRect(x, 18, slot, h - 36, 24);
      c.fill();
      c.stroke();
      c.textAlign = 'center';
      c.fillStyle = '#ffd79a';
      c.fillText('?', x + slot / 2, h / 2 + 3);
    });
  }

  /** Turn the stage to face the viewer and fit it to their eye height (standing or seated). */
  private recenter(): void {
    const head = this.player.head;
    head.updateWorldMatrix(true, false);
    head.getWorldPosition(this.v1);
    this.v2.set(0, 0, -1).applyQuaternion(head.getWorldQuaternion(this.q)).setY(0);
    if (this.v2.lengthSq() < 1e-5) this.v2.set(0, 0, -1);
    this.rig.position.set(this.v1.x, Math.max(-0.75, Math.min(0.3, this.v1.y - EYE)), this.v1.z);
    this.rig.quaternion.setFromAxisAngle(UP, Math.atan2(-this.v2.x, -this.v2.z));
  }
}
const UP = V(0, 1, 0), ZERO = V(0, 0, 0);
