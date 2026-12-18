/**
 * GravitySystem: glue between hands, the CPU body solver, the GPU dust
 * engine and the view.
 *
 * Frames. The simulation runs in the system's LOCAL frame (origin = system
 * centre, +y up). The frame is placed in the room by a similarity transform
 * world = origin + yaw-rotation · scale · local, stored in the GravityField
 * component (origin, yaw, scale). Hands and room planes are converted into
 * the local frame every frame; the view draws everything under one Group with
 * that transform. Moving the whole system is therefore free: no particle is
 * touched.
 *
 * Gestures:
 *   pinch empty space      gravity well (dust settles into orbits around it)
 *   pinch a body           grab it; release to throw (speed scaled + capped)
 *   both pinches close     forge a black hole
 *   fist (or squeeze)      grab the whole system: one fist moves it,
 *                          two fists move, turn and scale it
 *
 * Per frame: hands → gestures → sources at frame start into the uniform
 * block → step bodies on the CPU → dispatch the dust kernel.
 */
import { createSystem, Quaternion, Vector2, Vector3, VisibilityState, XRPlane, type Entity } from '@iwsdk/core';
import { Bodies, HORIZON_PER_GM, JET_SPEED, type Body, type Collider, type Plane, type Well } from './bodies.js';
import { CpuDustEngine, CPU_MAX } from './dust-cpu.js';
import { GpuDustEngine, requestComputeDevice, type DustEngine } from './dust-gpu.js';
import { GravityField, SimBackend } from './gravity-component.js';
import { HandTracker, N_SPHERES } from './hands.js';
import { BOUNDS_MIN, BOUNDS_SIZE, FrameInputs, MAX_PLANES } from './layout.js';
import { planeFromXR } from './room.js';
import { loadScenario, type ScenarioField } from './scenarios.js';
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
const GRAB_REACH_M = 0.06;
const BODY_SUBSTEPS = 8;
/**
 * Hand speeds (~1 m/s) dwarf orbital speeds (~0.1–0.4 m/s). A throw keeps the
 * direction but is scaled down, then capped below the local escape speed so
 * a thrown planet stays in play.
 */
const THROW_GAIN = 0.35;
const THROW_MAX_ESCAPE = 0.9;
/** Placement in front of the viewer on entering XR / Recenter. */
const PLACE_DIST = 0.75;
const PLACE_DROP = 0.3;

export class GravitySystem extends createSystem({
  fields: { required: [GravityField] },
  planes: { required: [XRPlane] },
}) {
  private entity: Entity | null = null;
  private engine: DustEngine | null = null;
  private building = false;
  private device: GPUDevice | null | undefined;
  private n = 0;
  private seen = { reset: -1, scenario: '', backend: '', particles: 0, recenter: 0 };
  private lastVersion = -1;
  private frame = 0;
  private field: ScenarioField = { haloV2: 0, tetherR: 1.2, tetherK: 0.3, drag: 0.004 };

  private readonly bodies = new Bodies();
  private readonly hands = new HandTracker();
  private readonly inp = new FrameInputs();
  private readonly sound = new Sound();
  private view!: GravityView;

  private readonly mode: Mode[] = ['none', 'none'];
  private readonly wellStrength = [0, 0];
  private readonly grabbed: (Body | null)[] = [null, null];
  private readonly forge = { on: false, gm: 0, t: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };

  // Hands in the local frame.
  private readonly lSph = [new Float32Array(N_SPHERES * 4), new Float32Array(N_SPHERES * 4)];
  private readonly lVel = [new Float32Array(N_SPHERES * 3), new Float32Array(N_SPHERES * 3)];
  private readonly lPinch = [new Float64Array(3), new Float64Array(3)];
  private readonly lPinchVel = [new Float64Array(3), new Float64Array(3)];
  private readonly lCentre = [new Float64Array(3), new Float64Array(3)];
  private readonly lBound = [0, 0];

  // Placement: world = origin + Ry(yaw) · scale · local.
  private readonly origin = new Vector3();
  private yaw = 0;
  private scale = 1;
  private cosY = 1;
  private sinY = 0;
  private wasImmersive = false;
  private recenterIn = -1;
  private readonly worldGrab = {
    count: 0, origin: new Vector3(), yaw: 0, scale: 1,
    p0: new Vector3(), p1: new Vector3(), mid: new Vector3(), local: new Vector3(), angle: 0, dist: 1,
  };
  private readonly l3 = new Float64Array(3);

  // Room: planes in world (refreshed twice a second) and their local copies.
  private worldPlanes: Plane[] = [];
  private readonly localPlanes: Plane[] = Array.from({ length: MAX_PLANES }, () => ({
    c: [0, 0, 0], n: [0, 1, 0], u: [1, 0, 0], halfU: 1, halfV: 1,
  }));
  private readonly planes: Plane[] = [];
  private realPlanes = 0;

  private readonly colliders: Collider[] = [];
  private readonly colliderPool: Collider[] = Array.from({ length: 2 * N_SPHERES }, () => ({ x: 0, y: 0, z: 0, r: 0, vx: 0, vy: 0, vz: 0 }));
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
  private readonly tmp2 = new Vector2();
  private readonly q = new Quaternion();
  private fps = 72;
  private activity = 0;

  init(): void {
    this.view = new GravityView();
    this.world.createTransformEntity(this.view.root);
    this.cleanupFuncs.push(
      this.world.visibilityState.subscribe((v) => {
        if (v !== VisibilityState.NonImmersive) this.sound.start();
      }),
    );
    const onDown = () => this.sound.start();
    window.addEventListener('pointerdown', onDown);
    this.cleanupFuncs.push(() => window.removeEventListener('pointerdown', onDown));
  }

  // ---------------------------------------------------------------- frames

  private readPlacement(e: Entity): void {
    const o = e.getVectorView(GravityField, 'origin');
    this.origin.set(o[0], o[1], o[2]);
    this.yaw = e.getValue(GravityField, 'yaw') as number;
    this.scale = Math.max(0.05, e.getValue(GravityField, 'scale') as number);
    this.cosY = Math.cos(this.yaw);
    this.sinY = Math.sin(this.yaw);
    const fr = this.view.frame;
    fr.position.copy(this.origin);
    fr.rotation.set(0, this.yaw, 0);
    fr.scale.setScalar(this.scale);
  }

  private writePlacement(e: Entity, o: Vector3, yaw: number, scale: number): void {
    const v = e.getVectorView(GravityField, 'origin');
    v[0] = o.x; v[1] = o.y; v[2] = o.z;
    e.setValue(GravityField, 'yaw', yaw);
    e.setValue(GravityField, 'scale', scale);
  }

  /** World point → local. Inverse of three's rotation about +y: x' = c x − s z, z' = s x + c z. */
  private toLocalP(x: number, y: number, z: number, out: Float32Array | Float64Array, o: number): void {
    this.toLocalV(x - this.origin.x, y - this.origin.y, z - this.origin.z, out, o);
  }

  private toLocalV(x: number, y: number, z: number, out: Float32Array | Float64Array, o: number): void {
    const inv = 1 / this.scale;
    out[o] = (this.cosY * x - this.sinY * z) * inv;
    out[o + 1] = y * inv;
    out[o + 2] = (this.sinY * x + this.cosY * z) * inv;
  }

  // --------------------------------------------------------------- rebuild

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
    this.field = loadScenario(this.seen.scenario, state, count, this.bodies);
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
    // In XR, a new scenario is placed afresh in front of you (each has its own height).
    if (this.world.visibilityState.peek() !== VisibilityState.NonImmersive) this.recenterIn = 1;
    e.setValue(GravityField, 'statBackend', engine.kind);
    e.setValue(GravityField, 'statParticles', count);
    console.info(`[gravity] ${this.seen.scenario}: ${count} dust on ${engine.kind}`);
  }

  /**
   * Put the system level, in front of the viewer, turned to face them. The
   * black-hole showcase sits just below eye level and a bit further away, so
   * you see the disk almost edge-on (the classic lensed view) and can walk
   * around it.
   */
  private recenter(e: Entity): void {
    const head = this.player.head;
    head.updateWorldMatrix(true, false);
    head.getWorldPosition(this.eye);
    head.getWorldQuaternion(this.q);
    this.tmp.set(0, 0, -1).applyQuaternion(this.q);
    this.tmp.y = 0;
    if (this.tmp.lengthSq() < 1e-6) this.tmp.set(0, 0, -1);
    this.tmp.normalize();
    const hole = this.seen.scenario === 'hole';
    const o = this.eye.clone().addScaledVector(this.tmp, hole ? 1.0 : PLACE_DIST);
    o.y = Math.max(0.5, this.eye.y - (hole ? 0.1 : PLACE_DROP));
    const yaw = Math.atan2(this.tmp.x, this.tmp.z) + Math.PI;
    this.writePlacement(e, o, yaw, 1);
  }

  // ---------------------------------------------------------------- update

  update(delta: number): void {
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
    const time = performance.now() / 1000;

    // Recenter on entering XR (after a few frames, once the head pose is real) or on request.
    const immersive = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (immersive && !this.wasImmersive) this.recenterIn = 20;
    this.wasImmersive = immersive;
    const rc = e.getValue(GravityField, 'recenterCount') as number;
    if (rc !== this.seen.recenter) {
      this.seen.recenter = rc;
      this.recenterIn = 1;
    }
    if (this.recenterIn > 0 && --this.recenterIn === 0) this.recenter(e);

    // 1. hands (world), then the whole-system fist grab, then local copies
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
        return {
          trigger: (pad.getButtonValue('xr-standard-trigger') ?? 0) > 0.5,
          squeeze: (pad.getButtonValue('xr-standard-squeeze') ?? 0) > 0.5,
        };
      },
    );
    this.readPlacement(e);
    this.fistGrab(e);
    this.readPlacement(e);
    this.handsToLocal();

    // 2. gestures (local frame)
    this.gestures(dtReal);

    // Room planes: refresh twice a second; convert to local every frame.
    if (this.frame % 36 === 1) this.refreshPlanes(e.getValue(GravityField, 'showPlanes') as boolean);
    this.planesToLocal();

    // 3. sources at frame start → uniform block, then advance the bodies
    const inp = this.inp;
    inp.begin();
    this.bodies.writeSources(inp);
    this.activeWells.length = 0;
    for (let k = 0; k < 2; k++) {
      const wv = this.wellViews[k];
      wv.strength = 0;
      if (this.mode[k] !== 'well') continue;
      const w = this.wells[k];
      const p = this.lPinch[k], pv = this.lPinchVel[k];
      w.x = p[0]; w.y = p[1]; w.z = p[2];
      w.vx = pv[0]; w.vy = pv[1]; w.vz = pv[2];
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
    let c0 = 0;
    this.colliders.length = 0;
    for (const hi of [0, 1] as const) {
      const h = this.hands.hands[hi];
      const before = inp.nCol;
      if (h.tracked && h.collidersOn) {
        const s = this.lSph[hi], v = this.lVel[hi];
        for (let j = 0; j < h.count; j++) {
          inp.addCollider(s[j * 4], s[j * 4 + 1], s[j * 4 + 2], s[j * 4 + 3], v[j * 3], v[j * 3 + 1], v[j * 3 + 2]);
          const c = this.colliderPool[this.colliders.length];
          c.x = s[j * 4]; c.y = s[j * 4 + 1]; c.z = s[j * 4 + 2]; c.r = s[j * 4 + 3];
          c.vx = v[j * 3]; c.vy = v[j * 3 + 1]; c.vz = v[j * 3 + 2];
          this.colliders.push(c);
        }
      }
      if (hi === 0) c0 = inp.nCol;
      const cc = this.lCentre[hi];
      inp.setHandBounds(hi, cc[0], cc[1], cc[2], inp.nCol > before ? this.lBound[hi] : 0, c0);
    }
    for (const p of this.planes) inp.addPlane(p.c[0], p.c[1], p.c[2], p.n[0], p.n[1], p.n[2], p.u[0], p.u[1], p.u[2], p.halfU, p.halfV);
    for (const w of this.bodies.waves) inp.addWave(w.x, w.y, w.z, w.age, w.amp, 0.7, 0.06);
    inp.setHome(0, 0, 0, 0.6);
    inp.setField(this.field.haloV2, this.field.tetherR, this.field.tetherK);
    inp.drag = this.field.drag;
    inp.finish(this.n, sub, this.frame, dt / sub);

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
      renderer.getDrawingBufferSize(this.tmp2);
      pixelScale = this.tmp2.y * 0.5;
    }
    this.view.update(
      this.bodies.list,
      time,
      {
        size: e.getValue(GravityField, 'pointSize') as number,
        pixelScale,
        lensing: e.getValue(GravityField, 'lensing') as boolean,
        dim: renderer.xr.isPresenting ? (e.getValue(GravityField, 'roomDim') as number) : 0,
        scale: this.scale,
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
      const H = this.hands.hands;
      const st = (k: number) => (!H[k].tracked ? '-' : H[k].fist ? 'fist' : this.mode[k]);
      e.setValue(GravityField, 'statHands', `L:${st(0)} R:${st(1)}`);
    }
  }

  // ------------------------------------------------------------- gestures

  /**
   * Fists grab the whole system (the standard AR "grab the world" gesture):
   * one fist translates; two fists translate, turn about the vertical and
   * scale, keeping the point between your hands fixed under them.
   */
  private fistGrab(e: Entity): void {
    const H = this.hands.hands;
    const g = this.worldGrab;
    const fists = (H[0].tracked && H[0].fist ? 1 : 0) + (H[1].tracked && H[1].fist ? 2 : 0);
    if (fists !== g.count) {
      // (Re)capture the start state whenever the set of fists changes.
      g.count = fists;
      g.origin.copy(this.origin);
      g.yaw = this.yaw;
      g.scale = this.scale;
      if (fists === 1 || fists === 2) {
        const a = fists === 2 ? H[1] : H[0];
        g.p0.set(a.palm[0], a.palm[1], a.palm[2]);
      } else if (fists === 3) {
        g.p0.set(H[0].palm[0], H[0].palm[1], H[0].palm[2]);
        g.p1.set(H[1].palm[0], H[1].palm[1], H[1].palm[2]);
        g.mid.copy(g.p0).add(g.p1).multiplyScalar(0.5);
        g.angle = Math.atan2(g.p1.x - g.p0.x, g.p1.z - g.p0.z);
        g.dist = Math.max(0.05, Math.hypot(g.p1.x - g.p0.x, g.p1.z - g.p0.z));
        // The point between the hands keeps its local coordinates: it stays under them.
        this.toLocalP(g.mid.x, g.mid.y, g.mid.z, this.l3, 0);
        g.local.set(this.l3[0], this.l3[1], this.l3[2]);
      }
      return;
    }
    if (!fists) return;
    if (fists !== 3) {
      const a = fists === 2 ? H[1] : H[0];
      this.tmp.set(a.palm[0] - g.p0.x, a.palm[1] - g.p0.y, a.palm[2] - g.p0.z).add(g.origin);
      this.writePlacement(e, this.tmp, g.yaw, g.scale);
      return;
    }
    const p0x = H[0].palm[0], p0y = H[0].palm[1], p0z = H[0].palm[2];
    const p1x = H[1].palm[0], p1y = H[1].palm[1], p1z = H[1].palm[2];
    const ang = Math.atan2(p1x - p0x, p1z - p0z);
    const dist = Math.max(0.05, Math.hypot(p1x - p0x, p1z - p0z));
    const yaw = g.yaw + (ang - g.angle);
    const scale = Math.min(4, Math.max(0.25, g.scale * (dist / g.dist)));
    // origin = mid − Ry(yaw)·scale·local, with three's Ry: (x, z) → (c x + s z, −s x + c z)
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const lx = g.local.x * scale, ly = g.local.y * scale, lz = g.local.z * scale;
    this.tmp.set(
      (p0x + p1x) / 2 - (c * lx + s * lz),
      (p0y + p1y) / 2 - ly,
      (p0z + p1z) / 2 - (-s * lx + c * lz),
    );
    this.writePlacement(e, this.tmp, yaw, scale);
  }

  private handsToLocal(): void {
    for (let k = 0; k < 2; k++) {
      const h = this.hands.hands[k];
      const s = this.lSph[k], v = this.lVel[k];
      for (let j = 0; j < h.count; j++) {
        this.toLocalP(h.spheres[j * 4], h.spheres[j * 4 + 1], h.spheres[j * 4 + 2], s, j * 4);
        s[j * 4 + 3] = h.spheres[j * 4 + 3] / this.scale;
        this.toLocalV(h.vel[j * 3], h.vel[j * 3 + 1], h.vel[j * 3 + 2], v, j * 3);
      }
      this.toLocalP(h.pinch[0], h.pinch[1], h.pinch[2], this.lPinch[k], 0);
      this.toLocalV(h.pinchVel[0], h.pinchVel[1], h.pinchVel[2], this.lPinchVel[k], 0);
      this.toLocalP(h.centre[0], h.centre[1], h.centre[2], this.lCentre[k], 0);
      this.lBound[k] = h.boundR / this.scale;
    }
  }

  private gestures(dt: number): void {
    const H = this.hands.hands;
    const P = this.lPinch, PV = this.lPinchVel;
    const f = this.forge;
    for (let k = 0; k < 2; k++) {
      const h = H[k];
      const o = 1 - k;
      if (h.pinchStart) {
        const body = this.bodies.pick(P[k][0], P[k][1], P[k][2], GRAB_REACH_M / this.scale);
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
            for (let a = 0; a < 3; a++) b.v[a] = PV[k][a] * THROW_GAIN;
            this.bodies.clampToBound(b, THROW_MAX_ESCAPE);
          }
          this.grabbed[k] = null;
        } else if (this.mode[k] === 'forge' && f.on) {
          f.on = false;
          if (f.gm >= FORGE_MIN_GM) {
            const b = this.bodies.add('bh', [f.x, f.y, f.z], [f.vx * THROW_GAIN, f.vy * THROW_GAIN, f.vz * THROW_GAIN], f.gm);
            if (b) {
              // Spin axis: the line between the hands, as if you wrung it into being.
              const ax = P[1][0] - P[0][0], ay = P[1][1] - P[0][1], az = P[1][2] - P[0][2];
              const l = Math.hypot(ax, ay, az) || 1;
              b.axis[0] = ax / l; b.axis[1] = ay / l; b.axis[2] = az / l;
              this.bodies.clampToBound(b, THROW_MAX_ESCAPE);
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
          b.x[0] = P[k][0]; b.x[1] = P[k][1]; b.x[2] = P[k][2];
          for (let a = 0; a < 3; a++) b.v[a] = PV[k][a];
        }
      }
      h.collidersOn = !h.pinching && !h.fist && this.mode[k] !== 'grab';
    }
    if (f.on) {
      f.t += dt;
      f.gm = Math.min(FORGE_MAX_GM, FORGE_MIN_GM * 0.6 + 0.005 * f.t);
      f.x = (P[0][0] + P[1][0]) / 2; f.y = (P[0][1] + P[1][1]) / 2; f.z = (P[0][2] + P[1][2]) / 2;
      f.vx = (PV[0][0] + PV[1][0]) / 2; f.vy = (PV[0][1] + PV[1][1]) / 2; f.vz = (PV[0][2] + PV[1][2]) / 2;
    }
  }

  // ------------------------------------------------------------------ room

  private refreshPlanes(show: boolean): void {
    this.player.head.getWorldPosition(this.eye);
    const out: Plane[] = [];
    for (const pe of this.queries.planes.entities) {
      const obj = pe.object3D;
      const xp = pe.getValue(XRPlane, '_plane') as unknown as { polygon: { x: number; y: number; z: number }[] } | undefined;
      if (!obj || !xp) continue;
      obj.visible = show;
      const p = planeFromXR(obj, xp, this.eye);
      if (p) out.push(p);
    }
    this.realPlanes = out.length;
    // No room scan: only the real floor (local-floor y = 0), no invisible walls.
    if (!out.some((p) => p.n[1] > 0.9 && p.c[1] < 0.3)) {
      out.push({ c: [this.eye.x, 0, this.eye.z], n: [0, 1, 0], u: [1, 0, 0], halfU: 20, halfV: 20 });
    }
    this.worldPlanes = out.slice(0, MAX_PLANES);
    if (show && this.frame % 360 === 1) {
      const f = (a: number[]) => a.map((v) => v.toFixed(2)).join(',');
      console.info('[gravity] planes', this.worldPlanes.map((p) => `c(${f(p.c)}) n(${f(p.n)}) ${(2 * p.halfU).toFixed(2)}x${(2 * p.halfV).toFixed(2)}`).join(' | '));
    }
  }

  private planesToLocal(): void {
    const t = this.l3;
    this.planes.length = 0;
    for (let i = 0; i < this.worldPlanes.length; i++) {
      const w = this.worldPlanes[i], l = this.localPlanes[i];
      this.toLocalP(w.c[0], w.c[1], w.c[2], t, 0);
      l.c[0] = t[0]; l.c[1] = t[1]; l.c[2] = t[2];
      // Directions: rotate only (undo the 1/scale of toLocalV).
      this.toLocalV(w.n[0], w.n[1], w.n[2], t, 0);
      l.n[0] = t[0] * this.scale; l.n[1] = t[1] * this.scale; l.n[2] = t[2] * this.scale;
      this.toLocalV(w.u[0], w.u[1], w.u[2], t, 0);
      l.u[0] = t[0] * this.scale; l.u[1] = t[1] * this.scale; l.u[2] = t[2] * this.scale;
      l.halfU = w.halfU / this.scale;
      l.halfV = w.halfV / this.scale;
      this.planes.push(l);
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
