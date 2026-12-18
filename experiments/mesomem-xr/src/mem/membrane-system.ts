/**
 * Glue: reads MembraneSim, runs the MD, couples hands (colliders + pinch grab)
 * and room walls, and draws the beads.
 *
 * Frames: the sim lives in a LOCAL σ-unit frame;
 *   world = origin + Ry(yaw)·Rx(tilt)·σ_m·local
 * (tilt = −90° for the sheet, so its local +z normal points up). Hands and
 * room planes are converted to that frame every frame; hands are interpolated
 * across the MD sub-steps so fast motion does not tunnel through beads.
 */
import {
  createSystem,
  Euler,
  Quaternion,
  Vector3,
  VisibilityState,
  XRPlane,
  type Entity,
} from '@iwsdk/core';
import { HandTracker, N_SPHERES } from './hands.js';
import { MembraneSim } from './membrane-component.js';
import { planeFromXR, virtualBox, type Plane } from './room.js';
import { hexPatch, hexSheet, randomFill, SCENE_DEFAULTS, SceneId, thermalize, type SceneIdT } from './scenes.js';
import { MembraneSim as Sim } from './sim.js';
import { GpuMembrane, MAX_PLANES as GPU_MAX_PLANES, MAX_SPH, P, requestComputeDevice } from './sim-gpu.js';
import { BeadView } from './view.js';

const SIDES = ['left', 'right'] as const;
/** Thumb–index gap below which those two fingers stop pushing (reaching to pinch). */
const PRE_PINCH_M = 0.06;
/** Grab reach beyond the bead surface (m). */
const GRAB_SLACK_M = 0.03;
/** Patch: distance in front of / below the eyes (m). */
const PLACE_DIST = 0.55;
const PLACE_DROP = 0.25;
/** Sheet: height below the eyes (waist). */
const SHEET_DROP = 0.7;
const MAX_PLANES = 24;
/** Assembly: bead number density of the lammps-live box (1500 in 20³ σ³). */
const ASSEMBLY_N = 1500;
const ASSEMBLY_DENSITY = 1500 / 8000;
/** Assembly box: at most this far from you horizontally (m), and up to shoulder height. */
const ASSEMBLY_HALF = 1.25;
const SHOULDER_DROP = 0.25;
/** Sheet: hex lattice and number of periodic copies per side (2 → 5×5 tiles). */
const SHEET_COLS = 24, SHEET_ROWS = 24, SHEET_A = 0.8, SHEET_IMG = 2;

interface Grab {
  bead: number;
  /** Bead offset from the pinch point, in the hand's local frame (σ). */
  off: Vector3;
  /** Director in the hand's local frame. */
  dirH: Vector3;
}

export class MembraneSystem extends createSystem({
  sims: { required: [MembraneSim] },
  planes: { required: [XRPlane] },
}) {
  private sim = new Sim();
  /** WebGPU engine (Assembly, Sheet); null → CPU everywhere. */
  private gpu: GpuMembrane | null = null;
  private gpuTried = false;
  private useGpu = false;
  private view!: BeadView;
  private readonly hands = new HandTracker();
  private entity: Entity | null = null;
  private readonly seen = { reset: -1, scene: '', recenter: 0 };
  private wasImmersive = false;
  private xrSettleIn = 0;
  private panelPlaced = false;
  private frameNo = 0;
  private fps = 72;
  private sceneId: SceneIdT = SceneId.patch;

  // frame transform
  private readonly origin = new Vector3();
  private yaw = 0;
  private tilt = 0;
  private readonly frameQ = new Quaternion();
  private readonly frameQInv = new Quaternion();
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private sigmaM = 0.1;
  private radius = 0.5;
  private images = new Float32Array(3);

  // room
  private worldPlanes: Plane[] = [];
  private realPlanes = 0;
  private boxPlanes: Plane[] = [];
  private readonly localPlanes: Plane[] = Array.from({ length: MAX_PLANES }, () => ({ c: [0, 0, 0], n: [0, 1, 0], u: [1, 0, 0], halfU: 1, halfV: 1 }));
  private nLocalPlanes = 0;
  private wallsOn = true;

  // hand data in local σ units: previous and current sphere centres per hand
  private readonly hPrev = [new Float64Array(N_SPHERES * 3), new Float64Array(N_SPHERES * 3)];
  private readonly hCur = [new Float64Array(N_SPHERES * 3), new Float64Array(N_SPHERES * 3)];
  private readonly hVel = [new Float64Array(N_SPHERES * 3), new Float64Array(N_SPHERES * 3)];
  private readonly hRad = [new Float64Array(N_SPHERES), new Float64Array(N_SPHERES)];
  private readonly hCount = [0, 0];
  private readonly hOn = [false, false];
  private readonly hPre = [false, false];
  private readonly hHad = [false, false];
  private readonly pPrev = [new Vector3(), new Vector3()];
  private readonly pCur = [new Vector3(), new Vector3()];
  private readonly qLocal = [new Quaternion(), new Quaternion()];
  private readonly grabs: (Grab | null)[] = [null, null];
  private tint = new Float32Array(0);
  /** σ/τ per (m/s) for the current frame. */
  private velScale = 0;
  /** Simulated τ per rendered frame. */
  private tauPerFrame = 1;

  private readonly v = new Vector3();
  private readonly v2 = new Vector3();
  private readonly q = new Quaternion();
  private readonly eye = new Vector3();
  private readonly fwd = new Vector3();
  private readonly target = new Vector3();
  private readonly tdir = new Vector3();
  private readonly yAxis = new Vector3(0, 1, 0);

  init(): void {
    this.view = new BeadView();
    this.world.createTransformEntity(this.view.frame);
    this.world.createTransformEntity(this.view.dome);
    this.world.createTransformEntity(this.view.cage);
    this.sim.external = (s, frac) => this.applyExternal(s, frac);
    void requestComputeDevice().then((d) => {
      if (d) this.gpu = new GpuMembrane(d);
      this.gpuTried = true;
      console.info(`[membrane] compute: ${d ? 'WebGPU' : 'CPU only'}`);
    });
  }

  // ---------------------------------------------------------------- setup

  private headPose(): void {
    const head = this.player.head;
    head.updateWorldMatrix(true, false);
    head.getWorldPosition(this.eye);
    head.getWorldQuaternion(this.q);
    this.fwd.set(0, 0, -1).applyQuaternion(this.q);
    this.fwd.y = 0;
    if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1);
    this.fwd.normalize();
  }

  private rebuild(e: Entity): void {
    const scene = e.getValue(MembraneSim, 'scene') as SceneIdT;
    const sceneChanged = scene !== this.seen.scene;
    this.seen.reset = e.getValue(MembraneSim, 'resetCount') as number;
    this.seen.scene = scene;
    this.sceneId = scene;
    const def = SCENE_DEFAULTS[scene] ?? SCENE_DEFAULTS.patch;
    if (sceneChanged) {
      e.setValue(MembraneSim, 'temperature', def.kT);
      e.setValue(MembraneSim, 'sigmaM', def.sigmaM);
    }
    const sim = this.sim;
    this.headPose();
    if (scene === SceneId.assembly) {
      if (this.wasImmersive) this.refreshPlanes();
      this.buildAssembly(e);
      this.tilt = 0;
      this.images = new Float32Array(3);
      this.wallsOn = true;
      this.view.setDetail(2);
    } else if (scene === SceneId.sheet) {
      hexSheet(sim, SHEET_COLS, SHEET_ROWS, SHEET_A);
      this.tilt = -Math.PI / 2;
      const img: number[] = [0, 0, 0];
      for (let i = -SHEET_IMG; i <= SHEET_IMG; i++)
        for (let j = -SHEET_IMG; j <= SHEET_IMG; j++) if (i || j) img.push(i * sim.L[0], j * sim.L[1], 0);
      this.images = new Float32Array(img);
      this.wallsOn = false;
      this.view.setDetail(2);
    } else {
      hexPatch(sim, 1, 1.0);
      this.tilt = 0;
      this.images = new Float32Array(3);
      this.wallsOn = true;
      this.view.setDetail(4);
    }
    const vr = scene === SceneId.sheet;
    this.view.dome.visible = vr;
    if (scene !== SceneId.assembly) this.view.setCage(0, 0, 0, 0, 0, 0);
    this.view.setFog(vr, 2.5, 9);
    sim.inertia = def.inertia;
    this.radius = def.drawDiameter / 2;
    this.useGpu = this.gpu !== null && scene !== SceneId.patch;
    if (sceneChanged) e.setValue(MembraneSim, 'stepsPerFrame', this.useGpu ? def.gpuSteps : def.steps);
    e.setValue(MembraneSim, 'statBackend', this.useGpu ? 'webgpu' : 'cpu');
    this.readParams(e);
    thermalize(sim, sim.kT);
    sim.computeForces();
    if (this.useGpu) this.gpu!.upload(sim);
    this.tint = new Float32Array(sim.n);
    this.grabs[0] = this.grabs[1] = null;
    e.setValue(MembraneSim, 'statN', sim.n);
    if (scene !== SceneId.assembly) this.place(e);
    this.readPlacement(e);
    console.info(`[membrane] ${scene}: ${sim.n} beads, σ = ${(e.getValue(MembraneSim, 'sigmaM') as number).toFixed(3)} m`);
  }

  /** Fill the room (scanned planes, else a 3×2.4×3 m box around you) with a gas at the repo's density. */
  private buildAssembly(e: Entity): void {
    let x0 = this.eye.x - 1.5, x1 = this.eye.x + 1.5, z0 = this.eye.z - 1.5, z1 = this.eye.z + 1.5, y1 = 2.4;
    if (this.realPlanes > 0) {
      x0 = z0 = Infinity; x1 = z1 = -Infinity; y1 = 0;
      for (const p of this.worldPlanes.slice(0, this.realPlanes)) {
        const w = [p.n[1] * p.u[2] - p.n[2] * p.u[1], p.n[2] * p.u[0] - p.n[0] * p.u[2], p.n[0] * p.u[1] - p.n[1] * p.u[0]];
        for (const su of [-1, 1]) for (const sv of [-1, 1]) {
          const cx = p.c[0] + su * p.halfU * p.u[0] + sv * p.halfV * w[0];
          const cy = p.c[1] + su * p.halfU * p.u[1] + sv * p.halfV * w[1];
          const cz = p.c[2] + su * p.halfU * p.u[2] + sv * p.halfV * w[2];
          x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); z0 = Math.min(z0, cz); z1 = Math.max(z1, cz); y1 = Math.max(y1, cy);
        }
      }
    }
    // A cage around you, not the whole room: ±1.25 m and up to the shoulders.
    x0 = Math.max(x0, this.eye.x - ASSEMBLY_HALF); x1 = Math.min(x1, this.eye.x + ASSEMBLY_HALF);
    z0 = Math.max(z0, this.eye.z - ASSEMBLY_HALF); z1 = Math.min(z1, this.eye.z + ASSEMBLY_HALF);
    y1 = Math.min(Math.max(y1, 1.0), Math.max(1.0, this.eye.y - SHOULDER_DROP));
    const m = 0.05;
    x0 += m; x1 -= m; z0 += m; z1 -= m;
    const y0 = 0.02;
    y1 -= m;
    const V = (x1 - x0) * (y1 - y0) * (z1 - z0);
    const sigma = Math.min(0.2, Math.max(0.07, Math.cbrt((V * ASSEMBLY_DENSITY) / ASSEMBLY_N)));
    e.setValue(MembraneSim, 'sigmaM', sigma);
    randomFill(this.sim, ASSEMBLY_N, (x1 - x0) / sigma, (y1 - y0) / sigma, (z1 - z0) / sigma);
    const o = e.getVectorView(MembraneSim, 'origin');
    o[0] = x0; o[1] = y0; o[2] = z0;
    e.setValue(MembraneSim, 'yaw', 0);
    // The box is always a wall (it is smaller than the room); scanned planes still apply too.
    const half = Math.max(x1 - x0, z1 - z0) / 2;
    this.boxPlanes = virtualBox((x0 + x1) / 2, (z0 + z1) / 2, half, y1).map((p, k) => {
      // virtualBox is square; make the side walls match the real extents
      if (k === 2) p.c[0] = x0; if (k === 3) p.c[0] = x1; if (k === 4) p.c[2] = z0; if (k === 5) p.c[2] = z1;
      return p;
    });
    this.view.setCage(x0, y0, z0, x1, y1, z1);
  }

  /** Patch: in front of the viewer, facing them. Sheet: centred on the viewer at waist height. */
  private place(e: Entity): void {
    this.headPose();
    const o = e.getVectorView(MembraneSim, 'origin');
    const yaw = Math.atan2(this.fwd.x, this.fwd.z) + Math.PI;
    e.setValue(MembraneSim, 'yaw', yaw);
    if (this.sceneId === SceneId.sheet) {
      const s = e.getValue(MembraneSim, 'sigmaM') as number;
      this.euler.set(this.tilt, yaw, 0, 'YXZ');
      this.q.setFromEuler(this.euler);
      this.v.set(this.sim.L[0] / 2, this.sim.L[1] / 2, 0).multiplyScalar(s).applyQuaternion(this.q);
      o[0] = this.eye.x - this.v.x;
      o[1] = Math.max(0.5, this.eye.y - SHEET_DROP) - this.v.y;
      o[2] = this.eye.z - this.v.z;
    } else {
      o[0] = this.eye.x + this.fwd.x * PLACE_DIST;
      o[1] = Math.max(0.6, this.eye.y - PLACE_DROP);
      o[2] = this.eye.z + this.fwd.z * PLACE_DIST;
    }
    this.readPlacement(e);
  }

  /** The control panel (its grab handle) goes to the viewer's front-left, once per XR session start. */
  private placePanel(): void {
    const handle = this.world.getSceneObject('panel-handle');
    if (!handle) return;
    this.headPose();
    // left = up × fwd
    const lx = this.fwd.z, lz = -this.fwd.x;
    handle.position.set(this.eye.x + this.fwd.x * 0.45 + lx * 0.38, this.eye.y - 0.55, this.eye.z + this.fwd.z * 0.45 + lz * 0.38);
    handle.rotation.set(0, Math.atan2(this.fwd.x, this.fwd.z) + Math.PI - 0.5, 0, 'YXZ');
    this.panelPlaced = true;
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
    this.sigmaM = Math.max(0.01, e.getValue(MembraneSim, 'sigmaM') as number);
    this.euler.set(this.tilt, this.yaw, 0, 'YXZ');
    this.frameQ.setFromEuler(this.euler);
    this.frameQInv.copy(this.frameQ).invert();
    const fr = this.view.frame;
    fr.position.copy(this.origin);
    fr.quaternion.copy(this.frameQ);
    fr.scale.setScalar(this.sigmaM);
  }

  // ----------------------------------------------------------------- room

  private refreshPlanes(): void {
    this.headPose();
    const out: Plane[] = [];
    for (const pe of this.queries.planes.entities) {
      const obj = pe.object3D;
      const xp = pe.getValue(XRPlane, '_plane') as unknown as { polygon: { x: number; y: number; z: number }[] } | undefined;
      if (!obj || !xp) continue;
      obj.visible = false;
      const p = planeFromXR(obj, xp, this.eye);
      if (p) out.push(p);
    }
    this.realPlanes = out.length;
    if (!out.some((p) => p.n[1] > 0.9 && p.c[1] < 0.3)) {
      out.push({ c: [this.eye.x, 0, this.eye.z], n: [0, 1, 0], u: [1, 0, 0], halfU: 20, halfV: 20 });
    }
    this.worldPlanes = out.slice(0, MAX_PLANES - 6);
  }

  private planesToLocal(): void {
    const list = this.sceneId === SceneId.assembly ? this.boxPlanes.concat(this.worldPlanes) : this.worldPlanes;
    const inv = 1 / this.sigmaM;
    let k = 0;
    for (const w of list) {
      if (k >= MAX_PLANES) break;
      const l = this.localPlanes[k++];
      this.v.set(w.c[0] - this.origin.x, w.c[1] - this.origin.y, w.c[2] - this.origin.z).applyQuaternion(this.frameQInv).multiplyScalar(inv);
      l.c[0] = this.v.x; l.c[1] = this.v.y; l.c[2] = this.v.z;
      this.v.set(w.n[0], w.n[1], w.n[2]).applyQuaternion(this.frameQInv);
      l.n[0] = this.v.x; l.n[1] = this.v.y; l.n[2] = this.v.z;
      this.v.set(w.u[0], w.u[1], w.u[2]).applyQuaternion(this.frameQInv);
      l.u[0] = this.v.x; l.u[1] = this.v.y; l.u[2] = this.v.z;
      l.halfU = w.halfU * inv;
      l.halfV = w.halfV * inv;
    }
    this.nLocalPlanes = k;
  }

  // ---------------------------------------------------------------- hands

  private toLocalP(x: number, y: number, z: number, out: Float64Array | Vector3, o = 0): void {
    this.toLocalV(x - this.origin.x, y - this.origin.y, z - this.origin.z, out, o);
  }

  private toLocalV(x: number, y: number, z: number, out: Float64Array | Vector3, o = 0): void {
    this.v2.set(x, y, z).applyQuaternion(this.frameQInv).multiplyScalar(1 / this.sigmaM);
    if (out instanceof Vector3) out.copy(this.v2);
    else {
      out[o] = this.v2.x; out[o + 1] = this.v2.y; out[o + 2] = this.v2.z;
    }
  }

  /** Minimum image along a periodic axis of the sim. */
  private mi(d: number, a: number): number {
    if (!this.sim.periodic[a]) return d;
    const L = this.sim.L[a];
    return d - L * Math.round(d / L);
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
      this.qLocal[k].copy(this.frameQInv).multiply(h.quat);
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
        let bx = 0, by = 0, bz = 0;
        for (let i = 0; i < sim.n; i++) {
          if (this.grabs[1 - k]?.bead === i) continue;
          const dx = this.mi(sim.pos[3 * i] - p.x, 0), dy = this.mi(sim.pos[3 * i + 1] - p.y, 1), dz = this.mi(sim.pos[3 * i + 2] - p.z, 2);
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bd) {
            bd = d2; best = i; bx = dx; by = dy; bz = dz;
          }
        }
        if (best >= 0) {
          this.q.copy(this.qLocal[k]).invert();
          const off = new Vector3(bx, by, bz).applyQuaternion(this.q);
          const dirH = new Vector3(sim.dir[3 * best], sim.dir[3 * best + 1], sim.dir[3 * best + 2]).applyQuaternion(this.q);
          this.grabs[k] = { bead: best, off, dirH };
        }
      }
      if (this.grabs[k] && (!h.pinching || !h.tracked)) this.grabs[k] = null;
    }
  }

  /** Hand colliders, grab springs and room walls; called by the sim after pair forces at each sub-step. */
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
          const dx = this.mi(pos[3 * i] - cx, 0), dy = this.mi(pos[3 * i + 1] - cy, 1), dz = this.mi(pos[3 * i + 2] - cz, 2);
          if (dx > reach || dx < -reach || dy > reach || dy < -reach) continue;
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
      const ex = this.mi(this.target.x - pos[3 * i], 0), ey = this.mi(this.target.y - pos[3 * i + 1], 1), ez = this.mi(this.target.z - pos[3 * i + 2], 2);
      frc[3 * i] += KG * ex - CG * (vel[3 * i] - pv.x);
      frc[3 * i + 1] += KG * ey - CG * (vel[3 * i + 1] - pv.y);
      frc[3 * i + 2] += KG * ez - CG * (vel[3 * i + 2] - pv.z);
      this.tdir.copy(g.dirH).applyQuaternion(q);
      const nx = dir[3 * i], ny = dir[3 * i + 1], nz = dir[3 * i + 2];
      trq[3 * i] += KR * (ny * this.tdir.z - nz * this.tdir.y) - CR * omg[3 * i];
      trq[3 * i + 1] += KR * (nz * this.tdir.x - nx * this.tdir.z) - CR * omg[3 * i + 1];
      trq[3 * i + 2] += KR * (nx * this.tdir.y - ny * this.tdir.x) - CR * omg[3 * i + 2];
      this.tint[i] = 1;
    }
    // --- room walls: push out and reflect the normal velocity
    if (this.wallsOn) {
      for (let p = 0; p < this.nLocalPlanes; p++) {
        const pl = this.localPlanes[p];
        const [pnx, pny, pnz] = pl.n, [pux, puy, puz] = pl.u;
        const wx = pny * puz - pnz * puy, wy = pnz * pux - pnx * puz, wz = pnx * puy - pny * pux;
        for (let i = 0; i < n; i++) {
          const rx = pos[3 * i] - pl.c[0], ry = pos[3 * i + 1] - pl.c[1], rz = pos[3 * i + 2] - pl.c[2];
          const d = rx * pnx + ry * pny + rz * pnz;
          if (d >= R || d < -3) continue;
          if (Math.abs(rx * pux + ry * puy + rz * puz) > pl.halfU || Math.abs(rx * wx + ry * wy + rz * wz) > pl.halfV) continue;
          const push = R - d;
          pos[3 * i] += push * pnx; pos[3 * i + 1] += push * pny; pos[3 * i + 2] += push * pnz;
          const vn = vel[3 * i] * pnx + vel[3 * i + 1] * pny + vel[3 * i + 2] * pnz;
          if (vn < 0) {
            vel[3 * i] -= 1.8 * vn * pnx; vel[3 * i + 1] -= 1.8 * vn * pny; vel[3 * i + 2] -= 1.8 * vn * pnz;
          }
        }
      }
    }
  }

  /** Same inputs as applyExternal, packed into the GPU uniform (hands, grabs, walls, params). */
  private packGpu(steps: number): void {
    const g = this.gpu!;
    const f = g.pf, u = g.pu, sim = this.sim, ff = sim.ff;
    u[P.steps] = steps;
    u[P.seed] = (Math.random() * 0xffffffff) >>> 0;
    u[P.flags] = this.wallsOn ? 1 : 0;
    f[P.dt] = sim.dt; f[P.kT] = sim.kT; f[P.gamma] = sim.gamma; f[P.gammaR] = sim.gammaR;
    f[P.mass] = sim.mass; f[P.inertia] = sim.inertia; f[P.vmax] = sim.vmax; f[P.wmax] = sim.wmax;
    f[P.kTilt] = ff.kTilt; f[P.kSplay] = ff.kSplay; f[P.zeta] = ff.zeta; f[P.c0] = ff.c0;
    f[P.rc] = ff.rc; f[P.wc] = ff.wc; f[P.splaySym] = ff.splaySym; f[P.R] = this.radius;
    for (let a = 0; a < 3; a++) {
      f[P.L + a] = sim.periodic[a] ? sim.L[a] : 1;
      u[P.per + a] = sim.periodic[a] ? 1 : 0;
    }
    f[P.kh] = 300; f[P.gh] = 20; f[P.kg] = 400; f[P.cg] = 32;
    f[P.kr] = 200 * sim.inertia; f[P.cr] = 1.6 * Math.sqrt(200 * sim.inertia * sim.inertia);
    // hand spheres
    let ns = 0;
    for (let k = 0; k < 2; k++) {
      if (!this.hOn[k]) continue;
      const prev = this.hPrev[k], cur = this.hCur[k], hv = this.hVel[k], hr = this.hRad[k];
      for (let j = 0; j < this.hCount[k] && ns < MAX_SPH; j++) {
        if (this.hPre[k] && j >= 1 && j <= 9) continue;
        const o = 4 * ns;
        f[P.sphPrev + o] = prev[3 * j]; f[P.sphPrev + o + 1] = prev[3 * j + 1]; f[P.sphPrev + o + 2] = prev[3 * j + 2]; f[P.sphPrev + o + 3] = hr[j];
        f[P.sphCur + o] = cur[3 * j]; f[P.sphCur + o + 1] = cur[3 * j + 1]; f[P.sphCur + o + 2] = cur[3 * j + 2]; f[P.sphCur + o + 3] = hr[j];
        f[P.sphVel + o] = hv[3 * j] * this.velScale; f[P.sphVel + o + 1] = hv[3 * j + 1] * this.velScale; f[P.sphVel + o + 2] = hv[3 * j + 2] * this.velScale;
        ns++;
      }
    }
    u[P.nSph] = ns;
    // walls
    const np = Math.min(this.nLocalPlanes, GPU_MAX_PLANES);
    for (let p = 0; p < np; p++) {
      const pl = this.localPlanes[p], o = 4 * p;
      f[P.plC + o] = pl.c[0]; f[P.plC + o + 1] = pl.c[1]; f[P.plC + o + 2] = pl.c[2]; f[P.plC + o + 3] = pl.halfU;
      f[P.plN + o] = pl.n[0]; f[P.plN + o + 1] = pl.n[1]; f[P.plN + o + 2] = pl.n[2]; f[P.plN + o + 3] = pl.halfV;
      f[P.plU + o] = pl.u[0]; f[P.plU + o + 1] = pl.u[1]; f[P.plU + o + 2] = pl.u[2];
    }
    u[P.nPlanes] = np;
    // grabs: target at frame start/end (the hand's rotation is held for the frame)
    for (let k = 0; k < 2; k++) {
      const gr = this.grabs[k], o = 4 * k;
      if (!gr) {
        f[P.grabA + o + 3] = -1;
        continue;
      }
      const q = this.qLocal[k];
      this.target.copy(gr.off).applyQuaternion(q);
      f[P.grabA + o] = this.pPrev[k].x + this.target.x; f[P.grabA + o + 1] = this.pPrev[k].y + this.target.y; f[P.grabA + o + 2] = this.pPrev[k].z + this.target.z;
      f[P.grabA + o + 3] = gr.bead;
      f[P.grabB + o] = this.pCur[k].x + this.target.x; f[P.grabB + o + 1] = this.pCur[k].y + this.target.y; f[P.grabB + o + 2] = this.pCur[k].z + this.target.z;
      this.v.subVectors(this.pCur[k], this.pPrev[k]).multiplyScalar(1 / this.tauPerFrame);
      f[P.grabV + o] = this.v.x; f[P.grabV + o + 1] = this.v.y; f[P.grabV + o + 2] = this.v.z;
      this.tdir.copy(gr.dirH).applyQuaternion(q);
      f[P.grabD + o] = this.tdir.x; f[P.grabD + o + 1] = this.tdir.y; f[P.grabD + o + 2] = this.tdir.z;
    }
  }

  // --------------------------------------------------------------- update

  update(delta: number): void {
    if (!this.entity) for (const q of this.queries.sims.entities) this.entity = q;
    const e = this.entity;
    if (!e || !this.gpuTried) return;
    if (e.getValue(MembraneSim, 'resetCount') !== this.seen.reset || e.getValue(MembraneSim, 'scene') !== this.seen.scene) {
      this.rebuild(e);
    }
    this.frameNo++;
    const dtReal = Math.min(Math.max(delta, 1e-4), 1 / 20);
    this.fps = this.fps * 0.95 + (1 / Math.max(delta, 1e-4)) * 0.05;

    const vis = this.world.visibilityState.peek();
    const immersive = vis !== VisibilityState.NonImmersive;
    if (immersive && !this.wasImmersive) this.xrSettleIn = 40; // head pose and room planes arrive late
    this.wasImmersive = immersive;
    if (immersive && this.frameNo % 36 === 0) this.refreshPlanes();
    if (this.xrSettleIn > 0 && --this.xrSettleIn === 0) {
      this.refreshPlanes();
      if (!this.panelPlaced) this.placePanel();
      if (this.sceneId === SceneId.assembly) this.rebuild(e);
      else this.place(e);
    }
    const rc = e.getValue(MembraneSim, 'recenterCount') as number;
    if (rc !== this.seen.recenter) {
      this.seen.recenter = rc;
      if (this.sceneId === SceneId.assembly) this.rebuild(e);
      else this.place(e);
    }
    this.readPlacement(e);
    this.planesToLocal();

    this.readParams(e);
    const sim = this.sim;
    const steps = Math.max(1, e.getValue(MembraneSim, 'stepsPerFrame') as number);
    const running = (e.getValue(MembraneSim, 'running') as boolean) && vis !== VisibilityState.VisibleBlurred;
    const simRate = (steps * sim.dt) / dtReal; // τ per real second
    this.velScale = 1 / (this.sigmaM * simRate);
    this.tauPerFrame = steps * sim.dt;
    this.readHands(dtReal);
    this.updateGrabs();

    for (let i = 0; i < this.tint.length; i++) this.tint[i] *= 0.9;
    const t0 = performance.now();
    if (running && this.useGpu) {
      this.packGpu(steps);
      this.gpu!.frame(steps);
      for (let k = 0; k < 2; k++) if (this.grabs[k]) this.tint[this.grabs[k]!.bead] = 1;
    } else if (running) {
      for (let s = 0; s < steps; s++) {
        sim.wantEnergy = s === steps - 1 && this.frameNo % 15 === 0;
        sim.step((s + 1) / steps);
      }
      sim.wantEnergy = false;
    }
    const ms = performance.now() - t0;

    this.view.update(sim.n, sim.pos, sim.dir, this.radius, this.tint, this.images);

    if (this.frameNo % 15 === 0) {
      const n = Math.max(1, sim.n);
      const src = this.useGpu ? this.gpu! : sim;
      if (running) {
        e.setValue(MembraneSim, 'statPE', (src.eIso + src.eTilt + src.eSplay) / n);
        e.setValue(MembraneSim, 'statIso', src.eIso / n);
        e.setValue(MembraneSim, 'statTilt', src.eTilt / n);
        e.setValue(MembraneSim, 'statSplay', src.eSplay / n);
      }
      let ke = 0;
      if (this.useGpu) ke = this.gpu!.v2sum;
      else for (let k = 0; k < 3 * sim.n; k++) ke += sim.vel[k] * sim.vel[k];
      e.setValue(MembraneSim, 'statKT', (sim.mass * ke) / (3 * n));
      e.setValue(MembraneSim, 'statSimRate', running ? simRate : 0);
      e.setValue(MembraneSim, 'statFps', this.fps);
      e.setValue(MembraneSim, 'statStepMs', ms);
      const hs = this.hands.hands.map((h, k) => `${SIDES[k]}:${h.tracked ? (h.isController ? 'ctrl' : 'hand') : '-'}${h.pinching ? '+pinch' : ''}`);
      e.setValue(MembraneSim, 'statHands', `${hs.join(' ')} | room ${this.realPlanes ? `${this.realPlanes} planes` : 'no scan'}`);
      let cx = 0, cy = 0, cz = 0;
      for (let i = 0; i < sim.n; i++) { cx += sim.pos[3 * i]; cy += sim.pos[3 * i + 1]; cz += sim.pos[3 * i + 2]; }
      this.v.set(cx / n, cy / n, cz / n).multiplyScalar(this.sigmaM).applyQuaternion(this.frameQ).add(this.origin);
      const cv = e.getVectorView(MembraneSim, 'statCentroid');
      cv[0] = this.v.x; cv[1] = this.v.y; cv[2] = this.v.z;
      e.setValue(MembraneSim, 'statGrabbed', this.grabs.map((g) => (g ? g.bead : -1)).join(','));
    }
  }
}
