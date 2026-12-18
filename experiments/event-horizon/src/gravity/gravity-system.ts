/**
 * GravitySystem: glue between hands, the CPU body solver, the GPU dust
 * engine and the view.
 *
 * Per frame:
 *   1. read hands → colliders, pinch edges
 *   2. gestures: pinch empty space = gravity well; pinch a body = grab;
 *      second hand pinches close to the first = forge a black hole
 *   3. write sources (bodies at frame start + their velocity) into the uniform
 *      block, then step the bodies on the CPU
 *   4. dispatch the dust kernel; when a readback lands, flag the attribute
 */
import { createSystem, Vector3, VisibilityState, XRPlane, type Entity } from '@iwsdk/core';
import { Bodies, HORIZON_PER_GM, JET_SPEED, type Body, type Collider, type Plane, type Well } from './bodies.js';
import { CpuDustEngine, CPU_MAX } from './dust-cpu.js';
import { GpuDustEngine, requestComputeDevice, type DustEngine } from './dust-gpu.js';
import { GravityField, SimBackend } from './gravity-component.js';
import { HandTracker } from './hands.js';
import { BOUNDS_MIN, BOUNDS_SIZE, FrameInputs, HALO_V0 } from './layout.js';
import { planeFromXR, virtualBox } from './room.js';
import { loadScenario } from './scenarios.js';
import { Sound } from './sound.js';
import { GravityView } from './view.js';

const SIDES = ['left', 'right'] as const;
type Mode = 'none' | 'well' | 'grab' | 'forge' | 'spent';

const WELL_GM = 0.004;
const WELL_CAPTURE_RATE = 2.5;
const WELL_CAPTURE_R = 0.14;
const FORGE_JOIN_M = 0.3;
const FORGE_MAX_GM = 0.025;
const FORGE_MIN_GM = 0.003;
const GRAB_REACH_M = 0.05;
const BODY_SUBSTEPS = 8;

export class GravitySystem extends createSystem({
  fields: { required: [GravityField] },
  planes: { required: [XRPlane] },
}) {
  private entity: Entity | null = null;
  private engine: DustEngine | null = null;
  private building = false;
  private device: GPUDevice | null | undefined;
  private n = 0;
  private seen = { reset: -1, scenario: '', backend: '', particles: 0 };
  private lastVersion = -1;
  private frame = 0;

  private readonly bodies = new Bodies();
  private readonly hands = new HandTracker();
  private readonly inp = new FrameInputs();
  private readonly sound = new Sound();
  private view!: GravityView;

  private readonly mode: Mode[] = ['none', 'none'];
  private readonly wellStrength = [0, 0];
  private readonly grabbed: (Body | null)[] = [null, null];
  private readonly forge = { on: false, gm: 0, t: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };

  private planes: Plane[] = virtualBox(0, -0.5, 2.2, 2.7);
  private realPlanes = 0;
  private readonly colliders: Collider[] = [];
  private readonly wells: Well[] = [
    { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, gm: 0 },
    { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, gm: 0 },
  ];
  private readonly activeWells: Well[] = [];
  private readonly wellViews = [
    { x: 0, y: 0, z: 0, strength: 0 },
    { x: 0, y: 0, z: 0, strength: 0 },
  ];
  private readonly eye = new Vector3();
  private readonly tmp = new Vector3();
  private fps = 72;
  private activity = 0;

  init(): void {
    this.view = new GravityView();
    this.world.createTransformEntity(this.view.root);
    this.queries.fields.subscribe('qualify', (e) => {
      this.entity = e;
    });
    this.cleanupFuncs.push(
      this.world.visibilityState.subscribe((v) => {
        if (v !== VisibilityState.NonImmersive) this.sound.start();
      }),
    );
    const onDown = () => this.sound.start();
    window.addEventListener('pointerdown', onDown);
    this.cleanupFuncs.push(() => window.removeEventListener('pointerdown', onDown));
  }

  /** (Re)create the engine and load the scenario. Async because of WebGPU. */
  private async rebuild(e: Entity): Promise<void> {
    this.building = true;
    const want = e.getValue(GravityField, 'backend') as string;
    let count = e.getValue(GravityField, 'particles') as number;
    this.seen.backend = want;
    this.seen.particles = count;
    this.seen.reset = e.getValue(GravityField, 'resetCount') as number;
    this.seen.scenario = e.getValue(GravityField, 'scenario') as string;

    this.engine?.dispose();
    this.engine = null;
    if (want !== SimBackend.cpu && this.device === undefined) this.device = await requestComputeDevice();
    let engine: DustEngine;
    if (want !== SimBackend.cpu && this.device) {
      engine = new GpuDustEngine(this.device, count);
    } else {
      count = Math.min(count, CPU_MAX);
      engine = new CpuDustEngine(count);
    }
    this.n = count;
    const state = new Float32Array(count * 8);
    const c = e.getVectorView(GravityField, 'center');
    loadScenario(this.seen.scenario, state, count, this.bodies, [c[0], c[1], c[2]]);
    engine.upload(state);
    packInto(engine.latest, state, count);
    this.view.setCount(count, engine.latest);
    this.view.dustChanged();
    this.lastVersion = engine.version;
    for (let k = 0; k < 2; k++) {
      this.mode[k] = 'none';
      this.grabbed[k] = null;
    }
    this.forge.on = false;
    this.engine = engine;
    this.building = false;
    e.setValue(GravityField, 'statBackend', engine.kind);
    e.setValue(GravityField, 'statParticles', count);
    console.info(`[gravity] ${this.seen.scenario}: ${count} dust on ${engine.kind}`);
  }

  update(delta: number, time: number): void {
    if (!this.entity) for (const q of this.queries.fields.entities) this.entity = q;
    const e = this.entity;
    if (!e || this.building) return;
    if (
      !this.engine ||
      e.getValue(GravityField, 'resetCount') !== this.seen.reset ||
      e.getValue(GravityField, 'scenario') !== this.seen.scenario ||
      e.getValue(GravityField, 'backend') !== this.seen.backend ||
      e.getValue(GravityField, 'particles') !== this.seen.particles
    ) {
      void this.rebuild(e);
      return;
    }
    const engine = this.engine;
    this.frame++;
    const dtReal = Math.min(Math.max(delta, 1e-4), 1 / 20);
    this.fps = this.fps * 0.95 + (1 / Math.max(delta, 1e-4)) * 0.05;
    const timeScale = e.getValue(GravityField, 'timeScale') as number;
    const dt = dtReal * timeScale;
    const sub = e.getValue(GravityField, 'substeps') as number;

    // 1. hands
    const xr = this.input.xr;
    this.hands.update(
      dtReal,
      SIDES,
      this.player.gripSpaces,
      (side) => {
        const ad = xr.visualAdapters.hand[side];
        return xr.visualAdapters[side].peek() === ad ? (ad as unknown as { jointTransforms?: Float32Array | null }) : null;
      },
      (side) => {
        const pad = xr.gamepads[side];
        if (!pad) return null;
        const p = (pad.getButtonValue('xr-standard-trigger') ?? 0) > 0.5 || (pad.getButtonValue('xr-standard-squeeze') ?? 0) > 0.5;
        return { pressed: p };
      },
    );

    // 2. gestures
    this.gestures(dtReal);

    // Room planes: refresh twice a second.
    if (this.frame % 36 === 1) this.refreshPlanes();

    // 3. sources at frame start → uniform block, then advance the bodies
    const inp = this.inp;
    inp.begin();
    this.bodies.writeSources(inp);
    this.activeWells.length = 0;
    for (let k = 0; k < 2; k++) {
      const h = this.hands.hands[k];
      const wv = this.wellViews[k];
      wv.strength = 0;
      if (this.mode[k] !== 'well') continue;
      const w = this.wells[k];
      w.x = h.pinch[0]; w.y = h.pinch[1]; w.z = h.pinch[2];
      w.vx = h.pinchVel[0]; w.vy = h.pinchVel[1]; w.vz = h.pinchVel[2];
      w.gm = WELL_GM * this.wellStrength[k];
      this.activeWells.push(w);
      inp.addSource(w.x, w.y, w.z, w.gm, w.vx, w.vy, w.vz, 0.02, 0, WELL_CAPTURE_RATE, WELL_CAPTURE_R, 0, 1, 0, 0);
      wv.x = w.x; wv.y = w.y; wv.z = w.z; wv.strength = this.wellStrength[k];
    }
    const f = this.forge;
    if (f.on) {
      const hz = f.gm * HORIZON_PER_GM;
      // Pulls dust only; planets feel it once it is born.
      inp.addSource(f.x, f.y, f.z, f.gm, f.vx, f.vy, f.vz, hz * 0.6, hz, 2, 0.15, 0, 1, 0, JET_SPEED);
    }

    // Hand colliders: hand 0 first, then hand 1, each with a bounding sphere.
    const [h0, h1] = this.hands.hands;
    let c0 = 0;
    for (const [hi, h] of [[0, h0], [1, h1]] as const) {
      const before = inp.nCol;
      if (h.tracked && h.collidersOn) {
        for (let j = 0; j < h.count; j++) {
          inp.addCollider(h.spheres[j * 4], h.spheres[j * 4 + 1], h.spheres[j * 4 + 2], h.spheres[j * 4 + 3], h.vel[j * 3], h.vel[j * 3 + 1], h.vel[j * 3 + 2]);
        }
      }
      if (hi === 0) c0 = inp.nCol;
      inp.setHandBounds(hi, h.centre[0], h.centre[1], h.centre[2], inp.nCol > before ? h.boundR : 0, c0);
    }
    for (const p of this.planes) inp.addPlane(p.c[0], p.c[1], p.c[2], p.n[0], p.n[1], p.n[2], p.u[0], p.u[1], p.u[2], p.halfU, p.halfV);
    for (const w of this.bodies.waves) inp.addWave(w.x, w.y, w.z, w.age, w.amp, 0.7, 0.06);
    const c = e.getVectorView(GravityField, 'center');
    inp.setHome(c[0], c[1], c[2], 0.6);
    inp.finish(this.n, sub, this.frame, dt / sub, HALO_V0 * HALO_V0);

    this.hands.colliders(this.colliders);
    this.bodies.halo[0] = c[0]; this.bodies.halo[1] = c[1]; this.bodies.halo[2] = c[2];
    if (dt > 0) this.bodies.step(dt, BODY_SUBSTEPS, this.activeWells, this.planes, this.colliders);
    this.drainEvents();

    // 4. dust
    if (dt > 0) engine.step(inp);
    if (engine.version !== this.lastVersion) {
      this.lastVersion = engine.version;
      this.view.dustChanged();
    }

    // View
    const renderer = this.world.renderer;
    let pixelScale = 900;
    if (!renderer.xr.isPresenting) {
      renderer.getDrawingBufferSize(this.tmp as unknown as import('@iwsdk/core').Vector2);
      pixelScale = this.tmp.y * 0.5;
    }
    this.view.update(
      this.bodies.list,
      time,
      {
        size: e.getValue(GravityField, 'pointSize') as number,
        pixelScale,
        lensing: e.getValue(GravityField, 'lensing') as boolean,
        dim: renderer.xr.isPresenting ? (e.getValue(GravityField, 'roomDim') as number) : 0,
      },
      this.wellViews,
      { x: f.x, y: f.y, z: f.z, horizon: f.gm * HORIZON_PER_GM, on: f.on },
    );

    // Sound: drone brightness follows hand speed.
    let a = 0;
    for (const h of this.hands.hands) if (h.tracked) a = Math.max(a, Math.hypot(h.pinchVel[0], h.pinchVel[1], h.pinchVel[2]));
    this.activity = this.activity * 0.9 + Math.min(1, a) * 0.1;
    this.sound.setEnabled(e.getValue(GravityField, 'sound') as boolean);
    this.sound.setActivity(this.activity);

    if (this.frame % 15 === 0) {
      e.setValue(GravityField, 'statBlackHoles', this.bodies.count('bh'));
      e.setValue(GravityField, 'statPlanets', this.bodies.count('planet'));
      e.setValue(GravityField, 'statPlanes', this.realPlanes);
      e.setValue(GravityField, 'statGpuMs', Math.round(engine.lastMs * 10) / 10);
      e.setValue(GravityField, 'statFps', Math.round(this.fps));
      e.setValue(GravityField, 'statMerges', this.bodies.merges);
      e.setValue(
        GravityField,
        'statHands',
        `L:${this.hands.hands[0].tracked ? this.mode[0] : '-'} R:${this.hands.hands[1].tracked ? this.mode[1] : '-'}`,
      );
    }
  }

  private gestures(dt: number): void {
    const H = this.hands.hands;
    const f = this.forge;
    for (let k = 0; k < 2; k++) {
      const h = H[k];
      const o = 1 - k;
      if (h.pinchStart) {
        const body = this.bodies.pick(h.pinch[0], h.pinch[1], h.pinch[2], GRAB_REACH_M);
        if (body) {
          body.heldBy = k;
          this.grabbed[k] = body;
          this.mode[k] = 'grab';
        } else if (
          this.mode[o] === 'well' &&
          Math.hypot(h.pinch[0] - H[o].pinch[0], h.pinch[1] - H[o].pinch[1], h.pinch[2] - H[o].pinch[2]) < FORGE_JOIN_M
        ) {
          this.mode[k] = this.mode[o] = 'forge';
          f.on = true;
          f.t = 0;
          f.gm = FORGE_MIN_GM * 0.6;
        } else {
          this.mode[k] = 'well';
          this.wellStrength[k] = 0;
        }
      }
      const released = h.pinchEnd || (!h.tracked && this.mode[k] !== 'none');
      if (released) {
        if (this.mode[k] === 'grab' && this.grabbed[k]) {
          const b = this.grabbed[k]!;
          if (b.alive) {
            b.heldBy = -1;
            for (let a = 0; a < 3; a++) b.v[a] = h.pinchVel[a] * 1.2;
          }
          this.grabbed[k] = null;
        } else if (this.mode[k] === 'forge' && f.on) {
          f.on = false;
          if (f.gm >= FORGE_MIN_GM) {
            const b = this.bodies.add('bh', [f.x, f.y, f.z], [f.vx, f.vy, f.vz], f.gm);
            if (b) {
              // Spin axis: the line between the hands, as if you wrung it into being.
              const ax = H[1].pinch[0] - H[0].pinch[0], ay = H[1].pinch[1] - H[0].pinch[1], az = H[1].pinch[2] - H[0].pinch[2];
              const l = Math.hypot(ax, ay, az) || 1;
              b.axis[0] = ax / l; b.axis[1] = ay / l; b.axis[2] = az / l;
              this.sound.swell();
              this.sound.boom(0.4);
            }
          }
          this.mode[o] = H[o].pinching ? 'spent' : 'none';
        }
        this.mode[k] = 'none';
      }
      if (this.mode[k] === 'spent' && !h.pinching) this.mode[k] = 'none';

      if (this.mode[k] === 'well') this.wellStrength[k] = Math.min(1, this.wellStrength[k] + dt / 1.2);
      if (this.mode[k] === 'grab') {
        const b = this.grabbed[k];
        if (!b || !b.alive) {
          this.mode[k] = 'spent';
          this.grabbed[k] = null;
        } else {
          b.x[0] = h.pinch[0]; b.x[1] = h.pinch[1]; b.x[2] = h.pinch[2];
          for (let a = 0; a < 3; a++) b.v[a] = h.pinchVel[a];
        }
      }
      h.collidersOn = !h.pinching && this.mode[k] !== 'grab';
    }
    if (f.on) {
      f.t += dt;
      f.gm = Math.min(FORGE_MAX_GM, FORGE_MIN_GM * 0.6 + 0.005 * f.t);
      f.x = (H[0].pinch[0] + H[1].pinch[0]) / 2;
      f.y = (H[0].pinch[1] + H[1].pinch[1]) / 2;
      f.z = (H[0].pinch[2] + H[1].pinch[2]) / 2;
      f.vx = (H[0].pinchVel[0] + H[1].pinchVel[0]) / 2;
      f.vy = (H[0].pinchVel[1] + H[1].pinchVel[1]) / 2;
      f.vz = (H[0].pinchVel[2] + H[1].pinchVel[2]) / 2;
    }
  }

  private refreshPlanes(): void {
    this.player.head.getWorldPosition(this.eye);
    const out: Plane[] = [];
    for (const pe of this.queries.planes.entities) {
      const obj = pe.object3D;
      const xp = pe.getValue(XRPlane, '_plane') as unknown as { polygon: { x: number; y: number; z: number }[] } | undefined;
      if (!obj || !xp) continue;
      const p = planeFromXR(obj, xp, this.eye);
      if (p) out.push(p);
    }
    this.realPlanes = out.length;
    if (out.length >= 3) {
      this.planes = out.slice(0, 16);
    } else {
      // Room not scanned: a virtual box around the player.
      this.planes = virtualBox(this.eye.x, this.eye.z - 0.5, 2.2, 2.7);
      // Keep a real floor if there is one.
      for (const p of out) if (p.n[1] > 0.9) this.planes[0] = p;
    }
  }

  private drainEvents(): void {
    for (const ev of this.bodies.events) {
      if (ev.type === 'bounce') this.sound.bell(ev.strength, ev.hue);
      else if (ev.type === 'merge') this.sound.chirp();
      else if (ev.type === 'eat') this.sound.boom(0.3);
    }
    this.bodies.events.length = 0;
  }
}

/** Initial render data before the first readback (same packing as the kernel). */
function packInto(out: Uint16Array, s: Float32Array, n: number): void {
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      const r = (s[i * 8 + a] - BOUNDS_MIN[a]) / BOUNDS_SIZE[a];
      out[i * 4 + a] = Math.max(0, Math.min(1, r)) * 65535;
    }
    out[i * 4 + 3] = 0;
  }
}
