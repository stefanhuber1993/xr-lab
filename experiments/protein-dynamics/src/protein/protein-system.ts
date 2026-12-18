/**
 * Runs the SOP polyprotein for every entity with a Protein component: backend
 * selection, hand/controller grabbing of any bead, haptics, the automatic AFM
 * pull, refold assist, readouts and the GPU-vs-CPU size benchmark.
 */

import { createSystem, type Entity, Matrix4, Vector3 } from '@iwsdk/core';
import { I27_CA, I27_RESIDUES } from './i27-structure.js';
import { Protein, SimBackend } from './protein-component.js';
import { ForceChart } from './force-chart.js';
import { ProteinView } from './protein-view.js';
import { Sonifier } from './sonify.js';
import { CHAPTERS } from './story.js';
import { GpuSopEngine, MAX_SUBSTEPS, requestComputeDevice } from './sop-gpu.js';
import {
  buildTopology,
  createParams,
  CpuSopEngine,
  KB_KCAL,
  KCAL_PER_MOL_A_TO_PN,
  COLLIDER_BEAD_R,
  MAX_COLLIDERS,
  PIN_NONE,
  type SopEngine,
  type SopParams,
  type SopTopology,
} from './sop-model.js';

const AFM_SPRING = 0.35; // kcal/(mol Å²) ≈ 240 pN/nm (1 kcal/(mol Å²) = 695 pN/nm)
const HAND_SPRING = 0.6; // a firmer grip for hands
const PIN_FORCE_CAP = 20; // kcal/(mol Å) ≈ 1400 pN
const HOME_SPRING = 0.05; // kcal/(mol Å²) on the centre of mass
const REFOLD_FUNNEL = 0.06;
const GRAB_RADIUS_M = 0.045;
const PINCH_ON_M = 0.022;
const PINCH_OFF_M = 0.04;
const STRETCH_LIMIT = 0.9;
/** Frame time above which we shed physics (≈ 80 fps; Quest 3 runs 72–120 Hz). */
const FRAME_DROP_S = 1 / 80;
const MIN_SUBSTEPS = 4;
const BENCH_DOMAINS = [1, 4, 16, 64, 128];
/** Display smoothing time constant, s. */
const SMOOTH_TAU = 0.15;
/** Hand bones used as colliders: joint a, joint b, radius (m). The thumb and
 * index tips are left out so a pinch can still close around a bead. */
const HAND_BONES: readonly (readonly [number, number, number])[] = [
  [1, 2, 0.011], [2, 3, 0.01],
  [5, 6, 0.012], [6, 7, 0.01], [7, 8, 0.009],
  [10, 11, 0.012], [11, 12, 0.01], [12, 13, 0.009], [13, 14, 0.008],
  [15, 16, 0.012], [16, 17, 0.01], [17, 18, 0.009], [18, 19, 0.008],
  [20, 21, 0.011], [21, 22, 0.009], [22, 23, 0.008], [23, 24, 0.007],
  [5, 10, 0.012], [10, 15, 0.012], [15, 20, 0.011],
  [6, 11, 0.012], [11, 16, 0.012], [16, 21, 0.011],
  [0, 10, 0.014],
];
const CONTROLLER_RADIUS_M = 0.02;
/** A hand is "about to pinch" (colliders off) when thumb and index tips are
 * this close while the index finger is extended (tip this far from the wrist);
 * a fist curls the index in, so it still pushes. */
const PINCH_READY_M = 0.05;
const INDEX_EXTENDED_M = 0.105;
/** Per-bead spring (kcal/mol/Å²) pulling the whole chain after a pushing hand: a uniform force translates it without tearing it. */
const PUSH_FOLLOW = 0.2;
const SIDES = ['left', 'right'] as const;
type Side = (typeof SIDES)[number];

interface HandState {
  held: number; // bead index or -1
  hover: number;
  pinched: boolean;
  wasPressed: boolean;
  isController: boolean;
  target: Vector3; // local Å
  prevTarget: Vector3;
  force: number; // pN
  /** Colliders of this hand: params.colliders[colStart, colEnd). */
  colStart: number;
  colEnd: number;
  /** Wrist (or controller) in local Å, now and at the last frame; NaN = untracked. */
  wrist: Vector3;
  prevWrist: Vector3;
}

interface ProteinState {
  topo: SopTopology;
  view: ProteinView;
  chart: ForceChart;
  engine: SopEngine | null;
  backend: string;
  params: SopParams;
  afmHalfSep: number;
  lastVersion: number;
  rateSteps: number;
  rateClock: number;
  benchmarking: boolean;
  /** Adaptive substeps per batch, grown while frames stay on time. */
  substeps: number;
  frameEma: number;
  hands: Record<Side, HandState>;
  hover: Int32Array;
  /** Smoothed positions that are drawn and picked. */
  display: Float32Array;
  /** Where the centre-of-mass spring pulls (local Å); follows the protein while a hand pushes it. */
  home: Vector3;
  touching: boolean;
}

const newHand = (): HandState => ({
  held: -1,
  hover: -1,
  pinched: false,
  wasPressed: false,
  isController: false,
  target: new Vector3(),
  prevTarget: new Vector3(),
  force: 0,
  colStart: 0,
  colEnd: 0,
  wrist: new Vector3(NaN, NaN, NaN),
  prevWrist: new Vector3(NaN, NaN, NaN),
});

export class ProteinSystem extends createSystem({
  proteins: { required: [Protein] },
}) {
  private readonly states = new Map<number, ProteinState>();
  /** Entities whose engine is being (re)built. */
  private readonly building = new Set<number>();
  private devicePromise: Promise<GPUDevice | null> | null = null;
  private readonly sound = new Sonifier();
  private readonly world3 = new Vector3();
  private readonly tmp = new Vector3();
  private readonly toLocal = new Matrix4();
  private readonly ja = new Vector3();
  private readonly jb = new Vector3();

  init(): void {
    this.cleanupFuncs.push(
      this.queries.proteins.subscribe('disqualify', (entity) => this.drop(entity.index)),
      () => {
        for (const key of [...this.states.keys()]) this.drop(key);
      },
      this.sound.armOnGesture(),
    );
  }

  private drop(key: number): void {
    const st = this.states.get(key);
    st?.engine?.dispose();
    st?.view.dispose();
    st?.chart.dispose();
    this.states.delete(key);
  }

  private getDevice(): Promise<GPUDevice | null> {
    this.devicePromise ??= requestComputeDevice();
    return this.devicePromise;
  }

  /** (Re)create topology, view and engine for the requested size and backend. */
  private async build(entity: Entity, backend: string, domains: number): Promise<void> {
    this.building.add(entity.index);
    const device = backend === SimBackend.cpu ? null : await this.getDevice();
    this.drop(entity.index);
    const topo = buildTopology(I27_CA, domains);
    const view = new ProteinView(topo);
    entity.object3D?.add(view.root);
    const chart = new ForceChart(Math.round((0.9 * topo.contourLength) / 10));
    chart.root.position.set(0, 0.2, 0);
    entity.object3D?.add(chart.root);
    const engine = device ? new GpuSopEngine(device, topo) : new CpuSopEngine(topo);
    this.states.set(entity.index, {
      topo,
      view,
      chart,
      engine,
      backend,
      params: createParams(),
      afmHalfSep: topo.endToEnd0 / 2,
      lastVersion: -1,
      rateSteps: 0,
      rateClock: 0,
      benchmarking: false,
      substeps: 16,
      frameEma: 1 / 90,
      hands: { left: newHand(), right: newHand() },
      hover: new Int32Array([-1, -1]),
      display: new Float32Array(topo.native),
      home: new Vector3(),
      touching: false,
    });
    this.building.delete(entity.index);
    entity.setValue(Protein, 'activeBackend', engine.kind);
    entity.setValue(Protein, 'beads', topo.n);
    console.info(
      `[SOP] ${engine.kind} backend, ${domains} domain(s), ${topo.n} beads, ${topo.contactR0.length} native contacts`,
    );
  }

  update(delta: number): void {
    for (const entity of this.queries.proteins.entities) {
      if (entity.object3D == null || this.building.has(entity.index)) continue;
      const backend = entity.getValue(Protein, 'backend') as string;
      const domains = Math.max(1, Number(entity.getValue(Protein, 'domains') ?? 1));
      const st = this.states.get(entity.index);
      if (st == null || st.backend !== backend || st.topo.domains !== domains) {
        void this.build(entity, backend, domains);
        continue;
      }
      const engine = st.engine!;

      const scale = Number(entity.getValue(Protein, 'scale') ?? 0.002);
      st.view.root.scale.setScalar(scale);
      st.view.root.updateMatrixWorld();
      st.chart.root.visible = Boolean(entity.getValue(Protein, 'showChart') ?? true);

      if (entity.getValue(Protein, 'reset')) {
        entity.setValue(Protein, 'reset', false);
        entity.setValue(Protein, 'afmPulling', false);
        st.afmHalfSep = st.topo.endToEnd0 / 2;
        st.view.resetContacts();
        for (const side of SIDES) st.hands[side].held = -1;
        engine.reset(st.topo.native);
        st.display.set(st.topo.native);
        st.chart.clear();
        st.home.set(0, 0, 0);
      }
      if (entity.getValue(Protein, 'runBenchmark')) {
        entity.setValue(Protein, 'runBenchmark', false);
        if (!st.benchmarking) void this.benchmark(entity, st);
      }

      const push = Boolean(entity.getValue(Protein, 'handPush'));
      this.updateHands(st, st.display, scale, push);
      const anyHeld = st.hands.left.held >= 0 || st.hands.right.held >= 0;
      let afm = Boolean(entity.getValue(Protein, 'afmPulling'));
      if (afm && anyHeld) {
        afm = false; // your hands take over from the machine
        entity.setValue(Protein, 'afmPulling', false);
      }

      if (!st.benchmarking) {
        const p = st.params;
        const maxSub = Math.min(MAX_SUBSTEPS, Math.max(1, Number(entity.getValue(Protein, 'substeps') ?? 1)));
        // Frame-time controller: frames are the real budget. Grow slowly
        // while we hold the display rate, back off fast when frames drop.
        st.frameEma += 0.1 * (delta - st.frameEma);
        if (st.frameEma > FRAME_DROP_S) st.substeps *= 0.85;
        else st.substeps *= 1.02;
        st.substeps = Math.min(maxSub, Math.max(MIN_SUBSTEPS, st.substeps));
        const substeps = Math.round(st.substeps);
        const pullV = Number(entity.getValue(Protein, 'pullSpeed') ?? 0) / 2000;
        p.kT = KB_KCAL * Number(entity.getValue(Protein, 'temperature') ?? 300);
        p.contactEnergy = Number(entity.getValue(Protein, 'contactEnergy') ?? 1.5);
        p.funnel = entity.getValue(Protein, 'refoldAssist') && !anyHeld && !afm ? REFOLD_FUNNEL : 0;
        this.setHomeForce(st, engine.latest);
        p.pinBead.fill(PIN_NONE);

        // Pins 0/1: AFM tips on the termini, moving apart at pullSpeed.
        if (afm) {
          if (2 * st.afmHalfSep >= STRETCH_LIMIT * st.topo.contourLength) {
            entity.setValue(Protein, 'afmPulling', false);
          }
          const { x, y, z } = st.home;
          setPin(p, 0, 0, x - st.afmHalfSep, y, z, -pullV, 0, 0, AFM_SPRING);
          setPin(p, 1, st.topo.n - 1, x + st.afmHalfSep, y, z, pullV, 0, 0, AFM_SPRING);
        } else {
          st.afmHalfSep = st.topo.endToEnd0 / 2;
        }
        // Pins 2/3: hands, interpolated from last frame's target to this one.
        SIDES.forEach((side, k) => {
          const h = st.hands[side];
          if (h.held < 0) return;
          const t = h.prevTarget;
          const d = this.tmp.subVectors(h.target, h.prevTarget).divideScalar(substeps);
          setPin(p, 2 + k, h.held, t.x, t.y, t.z, d.x, d.y, d.z, HAND_SPRING);
        });

        if (engine.advance(substeps, p)) {
          if (afm) st.afmHalfSep += pullV * substeps;
          st.rateSteps += substeps;
          for (const side of SIDES) st.hands[side].prevTarget.copy(st.hands[side].target);
        }
      }

      st.rateClock += delta;
      if (st.rateClock >= 0.5) {
        entity.setValue(Protein, 'stepsPerSecond', st.rateSteps / st.rateClock);
        entity.setValue(Protein, 'substepsUsed', Math.round(st.substeps));
        st.rateSteps = 0;
        st.rateClock = 0;
      }

      // Display: every frame, either the latest state or an exponential
      // moving average of it (thermal jitter averages out, motion stays).
      const fresh = engine.version !== st.lastVersion;
      st.lastVersion = engine.version;
      const pos = engine.latest;
      const disp = st.display;
      const alpha = entity.getValue(Protein, 'smoothing') ? 1 - Math.exp(-delta / SMOOTH_TAU) : 1;
      for (let i = 0; i < disp.length; i++) disp[i] += alpha * (pos[i] - disp[i]);
      st.hover[0] = st.hands.left.held < 0 ? st.hands.left.hover : -1;
      st.hover[1] = st.hands.right.held < 0 ? st.hands.right.hover : -1;
      const chapter = CHAPTERS[Math.max(0, Math.min(CHAPTERS.length - 1, Number(entity.getValue(Protein, 'chapter') ?? 0)))];
      st.view.setClampHighlight(Boolean(chapter.clamp));
      st.view.update(disp, engine.latestPinBead, engine.latestPinTarget, st.hover, delta);
      this.haptics(st, fresh);
      if (st.view.domainUnfolds > 0) this.sound.rip(Math.min(1, 0.6 + 0.2 * st.view.domainUnfolds));
      if (st.view.refoldedDomain >= 0) this.sound.chime(st.view.refoldedDomain);
      if (st.view.ruptures > 0) this.sound.tick(st.view.ruptures);
      if (fresh) {
        const fMax = this.pinForces(st, pos, engine.latestPinBead, engine.latestPinTarget);
        const n = st.topo.n;
        const dx = pos[4 * (n - 1)] - pos[0], dy = pos[4 * (n - 1) + 1] - pos[1], dz = pos[4 * (n - 1) + 2] - pos[2];
        entity.setValue(Protein, 'extension', Math.sqrt(dx * dx + dy * dy + dz * dz) - st.topo.endToEnd0);
        entity.setValue(Protein, 'force', fMax);
        let pulling = false;
        for (let k = 0; k < engine.latestPinBead.length; k++) if (engine.latestPinBead[k] !== PIN_NONE) pulling = true;
        const ext = Math.sqrt(dx * dx + dy * dy + dz * dz) - st.topo.endToEnd0;
        st.chart.sample(pulling, ext / 10, fMax, delta);
        entity.setValue(Protein, 'nativeFraction', st.view.nativeFraction);
      }
      entity.setValue(Protein, 'held', this.heldLabel(st));
    }
  }

  /** Hover, pinch/squeeze, grab and release for both hands. */
  private updateHands(st: ProteinState, pos: Float32Array, scale: number, push: boolean): void {
    const xr = this.input.xr;
    st.params.colliderCount = 0;
    this.toLocal.copy(st.view.root.matrixWorld).invert();
    for (const side of SIDES) {
      const h = st.hands[side];
      h.colStart = h.colEnd = st.params.colliderCount;
      h.prevWrist.copy(h.wrist);
      h.wrist.set(NaN, NaN, NaN);
      const grip = this.player.gripSpaces[side];
      const handAdapter = xr.visualAdapters.hand[side];
      const isHand = xr.visualAdapters[side].peek() === handAdapter && handAdapter.jointTransforms != null;
      let pressed = false;
      let tracked = false;
      if (isHand) {
        // Joint poses are relative to the grip space: thumb tip = 4, index tip = 9.
        const jt = handAdapter.jointTransforms!;
        const tx = jt[4 * 16 + 12], ty = jt[4 * 16 + 13], tz = jt[4 * 16 + 14];
        const ix = jt[9 * 16 + 12], iy = jt[9 * 16 + 13], iz = jt[9 * 16 + 14];
        const gap = Math.hypot(tx - ix, ty - iy, tz - iz);
        h.pinched = h.pinched ? gap < PINCH_OFF_M : gap < PINCH_ON_M;
        pressed = h.pinched;
        this.world3.set((tx + ix) / 2, (ty + iy) / 2, (tz + iz) / 2);
        grip.localToWorld(this.world3);
        tracked = gap > 0;
        h.isController = false;
        grip.updateMatrixWorld();
        h.wrist.set(jt[12], jt[13], jt[14]).applyMatrix4(grip.matrixWorld).applyMatrix4(this.toLocal);
        // Bones become colliders, unless this hand is pinching, about to pinch, or holding.
        const indexReach = Math.hypot(ix - jt[12], iy - jt[13], iz - jt[14]);
        const pinchReady = gap < PINCH_READY_M && indexReach > INDEX_EXTENDED_M;
        if (push && !h.pinched && !pinchReady && h.held < 0) {
          for (const [ja, jb, r] of HAND_BONES) {
            this.ja.set(jt[ja * 16 + 12], jt[ja * 16 + 13], jt[ja * 16 + 14]).applyMatrix4(grip.matrixWorld).applyMatrix4(this.toLocal);
            this.jb.set(jt[jb * 16 + 12], jt[jb * 16 + 13], jt[jb * 16 + 14]).applyMatrix4(grip.matrixWorld).applyMatrix4(this.toLocal);
            this.addCollider(st, r / scale);
          }
        }
      } else {
        const pad = xr.gamepads[side];
        if (pad) {
          pressed =
            (pad.getButtonValue('xr-standard-squeeze') ?? 0) > 0.5 ||
            (pad.getButtonValue('xr-standard-trigger') ?? 0) > 0.5;
          grip.getWorldPosition(this.world3);
          tracked = true;
          h.isController = true;
          h.wrist.copy(this.world3).applyMatrix4(this.toLocal);
          if (push && !pressed && h.held < 0) {
            this.ja.copy(this.world3).applyMatrix4(this.toLocal);
            this.jb.copy(this.ja);
            this.addCollider(st, CONTROLLER_RADIUS_M / scale);
          }
        }
      }
      h.colEnd = st.params.colliderCount;
      if (!tracked) {
        h.held = -1;
        h.hover = -1;
        continue;
      }
      st.view.root.worldToLocal(h.target.copy(this.world3));
      h.hover = h.held >= 0 ? h.held : st.view.pick(pos, h.target, GRAB_RADIUS_M / scale);
      if (pressed && h.held < 0 && h.hover >= 0 && !h.wasPressed) {
        h.held = h.hover;
        h.prevTarget.copy(h.target);
        this.pulse(side, 0.6, 40);
      } else if (!pressed && h.held >= 0) {
        h.held = -1;
      }
      h.wasPressed = pressed;
    }
  }

  /** Append the capsule ja–jb (local Å) with radius r (Å). */
  private addCollider(st: ProteinState, r: number): void {
    const p = st.params;
    if (p.colliderCount >= MAX_COLLIDERS) return;
    const o = 8 * p.colliderCount++;
    const c = p.colliders;
    c[o] = this.ja.x; c[o + 1] = this.ja.y; c[o + 2] = this.ja.z; c[o + 3] = r;
    c[o + 4] = this.jb.x; c[o + 5] = this.jb.y; c[o + 6] = this.jb.z; c[o + 7] = 0;
  }

  /** True if any bead overlaps any collider in [from, to). */
  private touching(st: ProteinState, pos: Float32Array, from: number, to: number): boolean {
    const p = st.params;
    for (let c = from; c < to; c++) {
      const C = p.colliders, o = 8 * c;
      const ax = C[o], ay = C[o + 1], az = C[o + 2], r = C[o + 3] + COLLIDER_BEAD_R + 1;
      const abx = C[o + 4] - ax, aby = C[o + 5] - ay, abz = C[o + 6] - az;
      const ab2 = Math.max(abx * abx + aby * aby + abz * abz, 1e-6);
      for (let i = 0; i < st.topo.n; i++) {
        const px = pos[4 * i] - ax, py = pos[4 * i + 1] - ay, pz = pos[4 * i + 2] - az;
        const t = Math.min(1, Math.max(0, (px * abx + py * aby + pz * abz) / ab2));
        const dx = px - t * abx, dy = py - t * aby, dz = pz - t * abz;
        if (dx * dx + dy * dy + dz * dz < r * r) return true;
      }
    }
    return false;
  }

  private setHomeForce(st: ProteinState, pos: Float32Array): void {
    const n = st.topo.n;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) {
      cx += pos[4 * i];
      cy += pos[4 * i + 1];
      cz += pos[4 * i + 2];
    }
    cx /= n; cy /= n; cz /= n;
    // While a hand touches the protein its home moves with that hand, and a
    // stiff uniform spring makes the whole chain follow: push it anywhere.
    const wasTouching = st.touching;
    st.touching = false;
    for (const side of SIDES) {
      const h = st.hands[side];
      if (!this.touching(st, pos, h.colStart, h.colEnd)) continue;
      if (!wasTouching && !st.touching) st.home.set(cx, cy, cz); // contact starts here
      st.touching = true;
      if (Number.isFinite(h.prevWrist.x) && Number.isFinite(h.wrist.x)) {
        st.home.add(this.tmp.subVectors(h.wrist, h.prevWrist));
      }
    }
    const k = st.touching ? PUSH_FOLLOW : HOME_SPRING / n;
    st.params.homeForce[0] = -k * (cx - st.home.x);
    st.params.homeForce[1] = -k * (cy - st.home.y);
    st.params.homeForce[2] = -k * (cz - st.home.z);
  }

  /** Spring force on each pin, capped like in the kernel; returns the largest (pN). */
  private pinForces(st: ProteinState, pos: Float32Array, beads: Int32Array, targets: Float32Array): number {
    let fMax = 0;
    for (const side of SIDES) st.hands[side].force = 0;
    for (let k = 0; k < beads.length; k++) {
      const b = beads[k];
      if (b === PIN_NONE) continue;
      const d = Math.hypot(
        targets[4 * k] - pos[4 * b],
        targets[4 * k + 1] - pos[4 * b + 1],
        targets[4 * k + 2] - pos[4 * b + 2],
      );
      const f = Math.min(targets[4 * k + 3] * d, PIN_FORCE_CAP) * KCAL_PER_MOL_A_TO_PN;
      if (k >= 2) st.hands[SIDES[k - 2]].force = f;
      fMax = Math.max(fMax, f);
    }
    return fMax;
  }

  /** Controllers buzz with tension and kick on every contact rupture. */
  private haptics(st: ProteinState, fresh: boolean): void {
    for (const side of SIDES) {
      const h = st.hands[side];
      if (h.held < 0 || !h.isController) continue;
      if (st.view.domainUnfolds > 0) this.pulse(side, 1, 140);
      else if (st.view.ruptures > 0) this.pulse(side, Math.min(1, 0.5 + 0.1 * st.view.ruptures), 60);
      else if (fresh) this.pulse(side, Math.min(0.8, h.force / 1500), 25);
    }
  }

  private pulse(side: Side, intensity: number, ms: number): void {
    const session = this.world.renderer.xr.getSession();
    if (session == null || intensity <= 0.01) return;
    for (const source of session.inputSources) {
      if (source.handedness !== side) continue;
      const actuator = source.gamepad?.hapticActuators?.[0] as
        | { pulse?: (value: number, duration: number) => Promise<boolean> }
        | undefined;
      void actuator?.pulse?.(intensity, ms);
    }
  }

  private heldLabel(st: ProteinState): string {
    const L = st.topo.domainLength;
    const parts: string[] = [];
    for (const side of SIDES) {
      const h = st.hands[side];
      const i = h.held >= 0 ? h.held : h.hover;
      if (i < 0) continue;
      const res = `${I27_RESIDUES[i % L]}${(i % L) + 1} dom ${Math.floor(i / L) + 1}`;
      parts.push(`${side === 'left' ? 'L' : 'R'} ${h.held >= 0 ? 'holds' : 'near'} ${res}`);
    }
    return parts.join(', ');
  }

  /** GPU vs CPU for one chain of growing size; work per step grows as n². */
  private async benchmark(entity: Entity, st: ProteinState): Promise<void> {
    st.benchmarking = true;
    entity.setValue(Protein, 'benchmarkReport', 'Benchmark running...');
    const device = await this.getDevice();
    const p: SopParams = { ...st.params, pinBead: new Int32Array(st.params.pinBead).fill(PIN_NONE) };
    const rows: string[] = [];
    const yieldToFrame = () => new Promise((r) => setTimeout(r, 0));
    const timeIt = async (run: (k: number) => Promise<void> | void, minS: number, maxK: number) => {
      for (let k = 1; ; k *= 2) {
        const t0 = performance.now();
        await run(k);
        const dt = (performance.now() - t0) / 1000;
        if (dt > minS || k >= maxK) return k / dt;
        await yieldToFrame();
      }
    };
    for (const D of BENCH_DOMAINS) {
      const topo = buildTopology(I27_CA, D);
      let gpu = NaN;
      if (device) {
        const eng = new GpuSopEngine(device, topo);
        await eng.runBlocking(4, p);
        gpu = await timeIt((k) => eng.runBlocking(k, p), 0.25, 8192);
        eng.dispose();
      }
      await yieldToFrame();
      const cpuEng = new CpuSopEngine(topo);
      const cpu = await timeIt((k) => void cpuEng.advance(k, p), 0.15, 4096);
      const speedup = Number.isNaN(gpu) ? '' : `, GPU x${(gpu / cpu).toFixed(1)}`;
      rows.push(`${topo.n} beads: GPU ${fmt(gpu)} / CPU ${fmt(cpu)} steps/s${speedup}`);
      entity.setValue(Protein, 'benchmarkReport', `${device ? 'WebGPU' : 'no WebGPU'}, one chain:\n${rows.join('\n')}`);
      await yieldToFrame();
    }
    console.info(`[SOP] benchmark\n${rows.join('\n')}`);
    st.benchmarking = false;
  }
}

function setPin(
  p: SopParams, k: number, bead: number,
  x: number, y: number, z: number, vx: number, vy: number, vz: number, spring: number,
): void {
  p.pinBead[k] = bead;
  p.pinTarget[4 * k] = x;
  p.pinTarget[4 * k + 1] = y;
  p.pinTarget[4 * k + 2] = z;
  p.pinTarget[4 * k + 3] = spring;
  p.pinVel[4 * k] = vx;
  p.pinVel[4 * k + 1] = vy;
  p.pinVel[4 * k + 2] = vz;
  p.pinVel[4 * k + 3] = PIN_FORCE_CAP;
}

function fmt(v: number): string {
  if (Number.isNaN(v)) return '-';
  return v >= 1e4 ? `${(v / 1e3).toFixed(0)}k` : v >= 100 ? v.toFixed(0) : v.toFixed(1);
}
