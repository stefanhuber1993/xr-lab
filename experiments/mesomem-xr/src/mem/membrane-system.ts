/**
 * Glue: reads MembraneSim, runs the MD, couples hands (colliders + pinch grab)
 * and draws the beads.
 *
 * Frames: the sim lives in a LOCAL σ-unit frame; world = origin + Ry(yaw)·σ_m·local.
 * Hands are converted to that frame once per frame and interpolated across
 * the MD sub-steps, so fast hand motion does not tunnel through beads.
 */
import {
  createSystem,
  Quaternion,
  Vector3,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { HandTracker, N_SPHERES } from './hands.js';
import { MembraneSim } from './membrane-component.js';
import { hexPatch, SCENE_DEFAULTS, SceneId, thermalize, type SceneIdT } from './scenes.js';
import { MembraneSim as Sim } from './sim.js';
import { BeadView } from './view.js';

const SIDES = ['left', 'right'] as const;
/** Thumb–index gap below which those two fingers stop pushing (reaching to pinch). */
const PRE_PINCH_M = 0.06;
/** Grab reach beyond the bead surface (m). */
const GRAB_SLACK_M = 0.03;
/** Distance in front of / below the eyes when placing the membrane (m). */
const PLACE_DIST = 0.55;
const PLACE_DROP = 0.25;
/** Panel position relative to the membrane frame (m, frame axes: +x right, +z to viewer). */
const PANEL_OFFSET = new Vector3(-0.42, -0.02, 0.12);

interface Grab {
  bead: number;
  /** Bead offset from the pinch point, in the hand's local frame (σ). */
  off: Vector3;
  /** Director in the hand's local frame. */
  dirH: Vector3;
}

export class MembraneSystem extends createSystem({
  sims: { required: [MembraneSim] },
}) {
  private sim = new Sim();
  private view!: BeadView;
  private readonly hands = new HandTracker();
  private entity: Entity | null = null;
  private building = false;
  private readonly seen = { reset: -1, scene: '', recenter: 0 };
  private recenterIn = 0;
  private wasImmersive = false;
  private frameNo = 0;
  private fps = 72;

  // frame transform
  private readonly origin = new Vector3();
  private yaw = 0;
  private cosY = 1;
  private sinY = 0;
  private sigmaM = 0.07;
  private radius = 1;

  // hand data in local σ units: previous and current sphere centres per hand
  private readonly hPrev = [new Float64Array(N_SPHERES * 3), new Float64Array(N_SPHERES * 3)];
  private readonly hCur = [new Float64Array(N_SPHERES * 3), new Float64Array(N_SPHERES * 3)];
  private readonly hVel = [new Float64Array(N_SPHERES * 3), new Float64Array(N_SPHERES * 3)];
  private readonly hRad = [new Float64Array(N_SPHERES), new Float64Array(N_SPHERES)];
  private readonly hCount = [0, 0];
  private readonly hOn = [false, false];
  private readonly hPre = [false, false];
  private readonly hHad = [false, false];
  /** Pinch point (local σ) previous/current, and hand orientation in the local frame. */
  private readonly pPrev = [new Vector3(), new Vector3()];
  private readonly pCur = [new Vector3(), new Vector3()];
  private readonly qLocal = [new Quaternion(), new Quaternion()];
  private readonly grabs: (Grab | null)[] = [null, null];
  private tint = new Float32Array(0);
  /** σ/τ per (m/s) for the current frame. */
  private velScale = 0;

  private readonly v = new Vector3();
  private readonly v2 = new Vector3();
  private readonly q = new Quaternion();
  private readonly qYawInv = new Quaternion();
  private readonly eye = new Vector3();
  private readonly target = new Vector3();
  private readonly tdir = new Vector3();
  private readonly yAxis = new Vector3(0, 1, 0);

  init(): void {
    this.view = new BeadView();
    this.world.createTransformEntity(this.view.frame);
    this.sim.external = (s, frac) => this.applyExternal(s, frac);
  }

  // ---------------------------------------------------------------- setup

  private rebuild(e: Entity): void {
    this.building = true;
    const scene = e.getValue(MembraneSim, 'scene') as SceneIdT;
    const sceneChanged = scene !== this.seen.scene;
    this.seen.reset = e.getValue(MembraneSim, 'resetCount') as number;
    this.seen.scene = scene;
    const def = SCENE_DEFAULTS[scene] ?? SCENE_DEFAULTS.patch;
    if (sceneChanged) {
      e.setValue(MembraneSim, 'temperature', def.kT);
      e.setValue(MembraneSim, 'sigmaM', def.sigmaM);
    }
    const sim = this.sim;
    if (scene !== SceneId.patch) console.warn(`[membrane] scene "${scene}" not built yet; loading the patch`);
    hexPatch(sim, 1, 1.0);
    sim.inertia = def.inertia;
    this.radius = def.drawDiameter / 2;
    this.readParams(e);
    thermalize(sim, sim.kT);
    sim.computeForces();
    this.tint = new Float32Array(sim.n);
    this.grabs[0] = this.grabs[1] = null;
    e.setValue(MembraneSim, 'statN', sim.n);
    if (this.world.visibilityState.peek() !== VisibilityState.NonImmersive) this.recenterIn = 1;
    console.info(`[membrane] ${scene}: ${sim.n} beads`);
    this.building = false;
  }

  private readParams(e: Entity): void {
    const s = this.sim;
    const ff = s.ff;
    ff.kTilt = e.getValue(MembraneSim, 'kTilt') as number;
    ff.kSplay = e.getValue(MembraneSim, 'kSplay') as number;
    ff.zeta = Math.max(0.5, e.getValue(MembraneSim, 'zeta') as number);
    ff.c0 = e.getValue(MembraneSim, 'c0') as number;
    ff.rc = Math.max(1.01, e.getValue(MembraneSim, 'rc') as number);
    ff.wc = Math.min(ff.rc, e.getValue(MembraneSim, 'wc') as number);
    s.kT = Math.max(0, e.getValue(MembraneSim, 'temperature') as number);
    const g = e.getValue(MembraneSim, 'friction') as number;
    s.gamma = g;
    s.gammaR = g;
    s.dt = e.getValue(MembraneSim, 'dt') as number;
  }

  private readPlacement(e: Entity): void {
    const o = e.getVectorView(MembraneSim, 'origin');
    this.origin.set(o[0], o[1], o[2]);
    this.yaw = e.getValue(MembraneSim, 'yaw') as number;
    this.cosY = Math.cos(this.yaw);
    this.sinY = Math.sin(this.yaw);
    this.sigmaM = Math.max(0.01, e.getValue(MembraneSim, 'sigmaM') as number);
    const fr = this.view.frame;
    fr.position.copy(this.origin);
    fr.rotation.set(0, this.yaw, 0);
    fr.scale.setScalar(this.sigmaM);
    this.qYawInv.setFromAxisAngle(this.yAxis, -this.yaw);
  }

  /** Level, in front of the viewer, local +z (the patch normal) facing them. */
  private recenter(e: Entity): void {
    const head = this.player.head;
    head.updateWorldMatrix(true, false);
    head.getWorldPosition(this.eye);
    head.getWorldQuaternion(this.q);
    this.v.set(0, 0, -1).applyQuaternion(this.q);
    this.v.y = 0;
    if (this.v.lengthSq() < 1e-6) this.v.set(0, 0, -1);
    this.v.normalize();
    const o = e.getVectorView(MembraneSim, 'origin');
    o[0] = this.eye.x + this.v.x * PLACE_DIST;
    o[1] = Math.max(0.6, this.eye.y - PLACE_DROP);
    o[2] = this.eye.z + this.v.z * PLACE_DIST;
    const yaw = Math.atan2(this.v.x, this.v.z) + Math.PI;
    e.setValue(MembraneSim, 'yaw', yaw);
    this.readPlacement(e);
    this.placePanel();
  }

  private placePanel(): void {
    const panel = this.world.getSceneObject('control-panel');
    if (!panel) return;
    this.v.copy(PANEL_OFFSET).applyAxisAngle(this.yAxis, this.yaw).add(this.origin);
    panel.position.copy(this.v);
    // face the viewer (the frame's +z), turned a little towards the centre
    panel.rotation.set(-0.15, this.yaw + 0.35, 0, 'YXZ');
  }

  // --------------------------------------------------------------- frames

  private toLocalP(x: number, y: number, z: number, out: Float64Array | Vector3, o = 0): void {
    this.toLocalV(x - this.origin.x, y - this.origin.y, z - this.origin.z, out, o);
  }

  private toLocalV(x: number, y: number, z: number, out: Float64Array | Vector3, o = 0): void {
    const inv = 1 / this.sigmaM;
    const lx = (this.cosY * x - this.sinY * z) * inv;
    const ly = y * inv;
    const lz = (this.sinY * x + this.cosY * z) * inv;
    if (out instanceof Vector3) out.set(lx, ly, lz);
    else {
      out[o] = lx; out[o + 1] = ly; out[o + 2] = lz;
    }
  }

  private readHands(dtReal: number): void {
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
    const collide = this.entity!.getValue(MembraneSim, 'handCollide') as boolean;
    for (let k = 0; k < 2; k++) {
      const h = this.hands.hands[k];
      const prev = this.hPrev[k], cur = this.hCur[k];
      prev.set(cur);
      this.pPrev[k].copy(this.pCur[k]);
      this.hCount[k] = h.tracked ? h.count : 0;
      for (let j = 0; j < this.hCount[k]; j++) {
        this.toLocalP(h.spheres[4 * j], h.spheres[4 * j + 1], h.spheres[4 * j + 2], cur, 3 * j);
        this.hRad[k][j] = h.spheres[4 * j + 3] / this.sigmaM;
        this.toLocalV(h.vel[3 * j], h.vel[3 * j + 1], h.vel[3 * j + 2], this.hVel[k], 3 * j);
      }
      this.toLocalP(h.pinch[0], h.pinch[1], h.pinch[2], this.pCur[k]);
      this.qLocal[k].copy(this.qYawInv).multiply(h.quat);
      if (!this.hHad[k] || !h.tracked) {
        prev.set(cur);
        this.pPrev[k].copy(this.pCur[k]);
      }
      this.hHad[k] = h.tracked;
      // a pinching / grabbing hand does not push (its fingers sit inside the bead)
      this.hOn[k] = collide && h.tracked && !h.pinching && this.grabs[k] === null;
      this.hPre[k] = h.gap < PRE_PINCH_M;
    }
  }

  private updateGrabs(): void {
    const sim = this.sim;
    for (let k = 0; k < 2; k++) {
      const h = this.hands.hands[k];
      if (h.pinchStart && !this.grabs[k]) {
        const p = this.pCur[k];
        const reach = this.radius + GRAB_SLACK_M / this.sigmaM;
        let best = -1, bd = reach * reach;
        for (let i = 0; i < sim.n; i++) {
          if (this.grabs[1 - k]?.bead === i) continue;
          const dx = sim.pos[3 * i] - p.x, dy = sim.pos[3 * i + 1] - p.y, dz = sim.pos[3 * i + 2] - p.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bd) {
            bd = d2;
            best = i;
          }
        }
        if (best >= 0) {
          this.q.copy(this.qLocal[k]).invert();
          const off = new Vector3(sim.pos[3 * best] - p.x, sim.pos[3 * best + 1] - p.y, sim.pos[3 * best + 2] - p.z).applyQuaternion(this.q);
          const dirH = new Vector3(sim.dir[3 * best], sim.dir[3 * best + 1], sim.dir[3 * best + 2]).applyQuaternion(this.q);
          this.grabs[k] = { bead: best, off, dirH };
        }
      }
      if (this.grabs[k] && (!h.pinching || !h.tracked)) this.grabs[k] = null;
    }
  }

  /** Hand colliders and grab springs, called by the sim after pair forces at each sub-step. */
  private applyExternal(sim: Sim, frac: number): void {
    const { pos, vel, frc, dir, omg, trq, n } = sim;
    const R = this.radius;
    // --- open-hand colliders: soft spheres, damped on approach
    const KH = 300, GH = 20;
    for (let k = 0; k < 2; k++) {
      if (!this.hOn[k]) continue;
      const prev = this.hPrev[k], cur = this.hCur[k], hv = this.hVel[k], hr = this.hRad[k];
      const cnt = this.hCount[k];
      const pre = this.hPre[k];
      for (let j = 0; j < cnt; j++) {
        if (pre && j >= 1 && j <= 9) continue; // thumb + index while closing a pinch
        const cx = prev[3 * j] + (cur[3 * j] - prev[3 * j]) * frac;
        const cy = prev[3 * j + 1] + (cur[3 * j + 1] - prev[3 * j + 1]) * frac;
        const cz = prev[3 * j + 2] + (cur[3 * j + 2] - prev[3 * j + 2]) * frac;
        const reach = R + hr[j];
        const ux = hv[3 * j] * this.velScale, uy = hv[3 * j + 1] * this.velScale, uz = hv[3 * j + 2] * this.velScale;
        for (let i = 0; i < n; i++) {
          const dx = pos[3 * i] - cx, dy = pos[3 * i + 1] - cy, dz = pos[3 * i + 2] - cz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= reach * reach || d2 < 1e-12) continue;
          const d = Math.sqrt(d2);
          const nx = dx / d, ny = dy / d, nz = dz / d;
          const overlap = Math.min(reach - d, 0.5);
          const vrel = (vel[3 * i] - ux) * nx + (vel[3 * i + 1] - uy) * ny + (vel[3 * i + 2] - uz) * nz;
          const f = KH * overlap - (vrel < 0 ? GH * Math.max(vrel, -8) : 0);
          frc[3 * i] += f * nx;
          frc[3 * i + 1] += f * ny;
          frc[3 * i + 2] += f * nz;
          this.tint[i] = Math.max(this.tint[i], 0.4);
        }
      }
    }
    // --- pinch grabs: translational + angular springs towards the hand pose
    const KG = 400, CG = 32;
    const KR = 200 * sim.inertia, CR = 1.6 * Math.sqrt(KR * sim.inertia);
    for (let k = 0; k < 2; k++) {
      const g = this.grabs[k];
      if (!g) continue;
      const i = g.bead;
      const q = this.qLocal[k];
      this.target.copy(g.off).applyQuaternion(q);
      this.v2.lerpVectors(this.pPrev[k], this.pCur[k], frac);
      this.target.add(this.v2);
      const pv = this.v.subVectors(this.pCur[k], this.pPrev[k]).multiplyScalar(1 / this.tauPerFrame);
      for (let a = 0; a < 3; a++) {
        const t = a === 0 ? this.target.x : a === 1 ? this.target.y : this.target.z;
        const u = a === 0 ? pv.x : a === 1 ? pv.y : pv.z;
        frc[3 * i + a] += KG * (t - pos[3 * i + a]) - CG * (vel[3 * i + a] - u);
      }
      this.tdir.copy(g.dirH).applyQuaternion(q);
      const nx = dir[3 * i], ny = dir[3 * i + 1], nz = dir[3 * i + 2];
      // τ = K n × n_target − C ω
      trq[3 * i] += KR * (ny * this.tdir.z - nz * this.tdir.y) - CR * omg[3 * i];
      trq[3 * i + 1] += KR * (nz * this.tdir.x - nx * this.tdir.z) - CR * omg[3 * i + 1];
      trq[3 * i + 2] += KR * (nx * this.tdir.y - ny * this.tdir.x) - CR * omg[3 * i + 2];
      this.tint[i] = 1;
    }
  }

  /** Simulated τ per rendered frame (per-frame displacement in σ ÷ this = σ/τ). */
  private tauPerFrame = 1;

  update(delta: number): void {
    if (!this.entity) for (const q of this.queries.sims.entities) this.entity = q;
    const e = this.entity;
    if (!e || this.building) return;
    if (e.getValue(MembraneSim, 'resetCount') !== this.seen.reset || e.getValue(MembraneSim, 'scene') !== this.seen.scene) {
      this.rebuild(e);
    }
    this.frameNo++;
    const dtReal = Math.min(Math.max(delta, 1e-4), 1 / 20);
    this.fps = this.fps * 0.95 + (1 / Math.max(delta, 1e-4)) * 0.05;

    const vis = this.world.visibilityState.peek();
    const immersive = vis !== VisibilityState.NonImmersive;
    if (immersive && !this.wasImmersive) this.recenterIn = 20;
    this.wasImmersive = immersive;
    const rc = e.getValue(MembraneSim, 'recenterCount') as number;
    if (rc !== this.seen.recenter) {
      this.seen.recenter = rc;
      this.recenterIn = 1;
    }
    this.readPlacement(e);
    if (this.recenterIn > 0 && --this.recenterIn === 0) this.recenter(e);
    if (this.frameNo === 1) this.placePanel();

    this.readParams(e);
    const sim = this.sim;
    const steps = Math.max(1, e.getValue(MembraneSim, 'stepsPerFrame') as number);
    const running = (e.getValue(MembraneSim, 'running') as boolean) && vis !== VisibilityState.VisibleBlurred;
    // m/s → σ/τ: (1/σ_m) m→σ, and real seconds → τ via the sim rate
    const simRate = (steps * sim.dt) / dtReal; // τ per real second
    this.velScale = 1 / (this.sigmaM * simRate);
    this.tauPerFrame = steps * sim.dt;
    this.readHands(dtReal);
    this.updateGrabs();

    for (let i = 0; i < this.tint.length; i++) this.tint[i] *= 0.9;
    const t0 = performance.now();
    if (running) {
      for (let s = 0; s < steps; s++) {
        sim.wantEnergy = s === steps - 1 && this.frameNo % 15 === 0;
        sim.step((s + 1) / steps);
      }
      sim.wantEnergy = false;
    }
    const ms = performance.now() - t0;

    this.view.update(sim.n, sim.pos, sim.dir, this.radius, this.tint);

    if (this.frameNo % 15 === 0) {
      const n = Math.max(1, sim.n);
      e.setValue(MembraneSim, 'statPE', (sim.eIso + sim.eTilt + sim.eSplay) / n);
      e.setValue(MembraneSim, 'statIso', sim.eIso / n);
      e.setValue(MembraneSim, 'statTilt', sim.eTilt / n);
      e.setValue(MembraneSim, 'statSplay', sim.eSplay / n);
      let ke = 0;
      for (let k = 0; k < 3 * sim.n; k++) ke += sim.vel[k] * sim.vel[k];
      e.setValue(MembraneSim, 'statKT', (sim.mass * ke) / (3 * n));
      e.setValue(MembraneSim, 'statSimRate', running ? simRate : 0);
      e.setValue(MembraneSim, 'statFps', this.fps);
      e.setValue(MembraneSim, 'statStepMs', ms);
      const hs = this.hands.hands.map((h, k) => `${SIDES[k]}:${h.tracked ? (h.isController ? 'ctrl' : 'hand') : '-'}${h.pinching ? '+pinch' : ''}`);
      e.setValue(MembraneSim, 'statHands', hs.join(' '));
      let cx = 0, cy = 0, cz = 0;
      for (let i = 0; i < sim.n; i++) { cx += sim.pos[3 * i]; cy += sim.pos[3 * i + 1]; cz += sim.pos[3 * i + 2]; }
      this.v.set(cx / n, cy / n, cz / n).multiplyScalar(this.sigmaM).applyAxisAngle(this.yAxis, this.yaw).add(this.origin);
      const cv = e.getVectorView(MembraneSim, 'statCentroid');
      cv[0] = this.v.x; cv[1] = this.v.y; cv[2] = this.v.z;
      e.setValue(MembraneSim, 'statGrabbed', this.grabs.map((g) => (g ? g.bead : -1)).join(','));
    }
  }
}
