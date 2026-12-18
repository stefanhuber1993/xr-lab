/**
 * The one ECS system. Each frame:
 *   poses -> breath samples -> Breath.update -> controls -> stage/conductor
 *   -> worlds -> audio -> screens/debug -> BreatheState (ECS read-outs)
 *
 * Commands also arrive through BreatheState (startCount, skipCount,
 * recenterCount, worldIndex, breathMode, showHud, ...), so the CLI/MCP can
 * drive the app: `ecs set-component`.
 */
import { createSystem, InputComponent, Quaternion, Vector3, VisibilityState, type Entity } from '@iwsdk/core';
import { AudioEngine } from './audio/engine.js';
import { Breath } from './breath/breath.js';
import { mulberry32 } from './breath/synth.js';
import type { BreathEvent } from './breath/types.js';
import { BreathInput, type Side } from './app/breath-input.js';
import { readConfig, type Config } from './app/config.js';
import { Fader, TextCard } from './app/screens.js';
import { Stage } from './app/stage.js';
import { BreatheState } from './app/state.js';
import { BreathPlot } from './debug/breath-plot.js';
import { PerfHud } from './debug/perf-hud.js';
import { getComputeDevice } from './gpu/device.js';
import { Conductor } from './worlds/conductor.js';
import { worldIndex } from './worlds/registry.js';
import { emptyHands, type WorldContext } from './worlds/world.js';

const other = (s: Side): Side => (s === 'left' ? 'right' : 'left');

export class BreatheSystem extends createSystem({ state: { required: [BreatheState] } }) {
  private cfg!: Config;
  private entity!: Entity;
  private readonly stage = new Stage();
  private readonly audio = new AudioEngine();
  private readonly breath = new Breath();
  private readonly src = new BreathInput();
  private conductor!: Conductor;
  private gpu: GPUDevice | null = null;
  private readonly card = new TextCard(1.2);
  private readonly fader = new Fader();
  private readonly hud = new PerfHud();
  private readonly plot = new BreathPlot();
  private readonly hands = emptyHands();
  private handSide: Side | null = null;
  // scratch
  private readonly headPos = new Vector3();
  private readonly headQuat = new Quaternion();
  private readonly fwd = new Vector3();
  private readonly up = new Vector3();
  private readonly right = new Vector3();
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();
  private readonly skyInv = new Quaternion();
  // command edge detection
  private seen = { start: 0, skip: 0, recenter: 0, worldIndex: 0, breathMode: '' };
  private holdB = 0;
  private holdSqueeze = 0;
  private inhaleStarted = false;
  private fps = 72;
  private frameMs = 14;
  private cpuMs = 0;
  private stateAcc = 0;
  private t0 = performance.now() / 1000;
  private ready = false;

  init(): void {
    this.cfg = readConfig();
    const scene = this.world.scene;
    scene.add(this.stage.sky);
    this.world.camera.add(this.fader.mesh);
    this.world.camera.add(this.hud.quad.mesh);
    this.world.camera.add(this.plot.quad.mesh);
    this.hud.quad.mesh.position.set(-0.13, -0.17, -0.5);
    this.plot.quad.mesh.position.set(0.1, -0.18, -0.55);
    scene.add(this.card.mesh);

    this.entity = this.world.createEntity();
    this.entity.addComponent(BreatheState, {
      worldDuration: this.cfg.worldSeconds,
      breathMode: this.cfg.breath,
      showHud: this.cfg.debug,
      showPlot: this.cfg.debug,
      recording: this.cfg.record,
    });
    this.seen.breathMode = this.cfg.breath;
    this.src.mode = this.cfg.breath;
    if (this.cfg.breath === 'pacer') this.breath.mode = 'pacer';
    if (this.cfg.breath === 'replay') void this.src.loadReplay(this.cfg.replayName);

    for (const e of ['inhaleStart'] as BreathEvent[]) {
      this.breath.on(e, () => { this.inhaleStarted = true; });
    }

    // Before anything is anchored: the sky frame sits where the camera looks.
    this.world.camera.getWorldPosition(this.headPos);
    this.world.camera.getWorldQuaternion(this.headQuat);
    this.stage.capture(this.headPos, this.headQuat, 0);
    this.stage.anchored = false;

    void getComputeDevice().then((gpu) => {
      this.gpu = gpu;
      console.info(`[breathe] compute: ${gpu ? 'WebGPU' : 'CPU fallback'}`);
      this.conductor = new Conductor(() => this.makeCtx(), this.audio);
      this.conductor.worldDuration = this.cfg.worldSeconds;
      this.conductor.onWorld = (i, title) => console.info(`[breathe] world ${i}: ${title}`);
      this.ready = true;
      if (this.cfg.mode === 'desktop' || this.cfg.startWorld != null) this.showIntro();
    });

    this.card.set(['Lie down on your back.', 'Place one controller on your belly,', 'then press the trigger on the other.']);
    this.card.target = 0;

    // Entering XR: start audio (needs a gesture), foveation, fade in.
    this.cleanupFuncs.push(
      this.world.visibilityState.subscribe((v) => {
        if (v === VisibilityState.NonImmersive) return;
        this.audio.start();
        this.world.renderer.xr.setFoveation(1);
        this.showIntro();
      }),
    );

    // Desktop keys (also handy in the emulator window).
    const onKey = (ev: KeyboardEvent) => {
      const k = ev.key.toLowerCase();
      if (k === ' ' || k === 'enter') this.bump('startCount');
      else if (k === 'n') this.bump('skipCount');
      else if (k === 'r') this.bump('recenterCount');
      else if (k === 'h') this.toggle('showHud');
      else if (k === 'p') this.toggle('showPlot');
      else if (k === 'm') this.entity.setValue(BreatheState, 'breathMode', this.src.mode === 'pacer' ? this.cfg.breath : 'pacer');
      else if (k === 'd') this.src.download();
    };
    window.addEventListener('keydown', onKey);
    this.cleanupFuncs.push(() => window.removeEventListener('keydown', onKey));
  }

  /** Called by the panel's desktop button too. */
  showIntro(): void {
    if (this.entity.getValue(BreatheState, 'stage') !== 'intro') return;
    this.fader.target = 0;
    this.fader.seconds = 3;
    this.card.target = 1;
  }

  private bump(field: 'startCount' | 'skipCount' | 'recenterCount'): void {
    this.entity.setValue(BreatheState, field, (this.entity.getValue(BreatheState, field) as number) + 1);
  }

  private toggle(field: 'showHud' | 'showPlot'): void {
    this.entity.setValue(BreatheState, field, !this.entity.getValue(BreatheState, field));
  }

  private makeCtx(): WorldContext {
    const audio = this.audio;
    const sky = this.stage.sky;
    const conductor = () => this.conductor;
    const world = { x: 0, y: 0, z: 0 };
    const v = new Vector3();
    return {
      scene: sky,
      gpu: this.gpu,
      renderer: this.world.renderer,
      rng: mulberry32,
      quality: 1,
      audio: {
        // Each world gets its own proxy; mapping looked up at emit time.
        emit: function (this: void, e) {
          const w = conductor()?.current;
          if (!w) return;
          let pos = null;
          if (e.position) {
            v.set(e.position.x, e.position.y, e.position.z);
            sky.localToWorld(v);
            world.x = v.x; world.y = v.y; world.z = v.z;
            pos = world;
          }
          audio.emit(w.mapping, e, pos);
        },
        setDrone: (b, en) => {
          const w = conductor()?.current;
          if (w) audio.setDrone(w.mapping.id, b, en);
        },
      },
    };
  }

  private start(): void {
    const e = this.entity;
    if (e.getValue(BreatheState, 'stage') !== 'intro' || !this.ready) return;
    this.audio.start();
    this.world.camera.getWorldPosition(this.headPos);
    this.world.camera.getWorldQuaternion(this.headQuat);
    this.stage.capture(this.headPos, this.headQuat, 0);
    this.card.target = 0;
    this.fader.target = 0;
    this.fader.seconds = 3;
    if (this.cfg.record && this.src.mode === 'sensor') this.src.recorder.start();
    const c = this.conductor;
    c.start(worldIndex(this.cfg.startWorld));
    // Calibration prompt, overhead, after the start text has faded.
    if (c.stage === 'calibrating') {
      setTimeout(() => {
        this.card.set(['Breathe normally.', 'Let the light follow you.'], false);
        this.card.placeOverhead(this.stage.sky, 1.6);
        this.card.target = 1;
        setTimeout(() => { this.card.target = 0; }, (c.calibrateDuration - 8) * 1000);
      }, 2500);
    }
  }

  update(delta: number): void {
    const t0 = performance.now();
    const dt = Math.min(Math.max(delta, 0), 0.1);
    const t = performance.now() / 1000 - this.t0;
    const e = this.entity;
    const xr = this.world.xrSession;

    // ---- head pose ----
    const cam = this.world.camera;
    cam.getWorldPosition(this.headPos);
    cam.getWorldQuaternion(this.headQuat);
    this.fwd.set(0, 0, -1).applyQuaternion(this.headQuat);
    this.up.set(0, 1, 0).applyQuaternion(this.headQuat);
    this.right.set(1, 0, 0).applyQuaternion(this.headQuat);

    // ---- poses & breath ----
    this.src.readPoses(this.world.xrFrame, this.world.xrReferenceSpace, xr);
    const mode = e.getValue(BreatheState, 'breathMode') as string;
    if (mode !== this.seen.breathMode) {
      this.seen.breathMode = mode;
      this.src.mode = mode as BreathInput['mode'];
      this.breath.mode = mode === 'pacer' ? 'pacer' : 'auto';
      if (mode === 'replay' && this.cfg.replayName) void this.src.loadReplay(this.cfg.replayName);
    }
    this.src.trustEmulated = e.getValue(BreatheState, 'trustEmulated') as boolean;
    this.src.feed(this.breath, t, this.headPos);
    this.inhaleStarted = false;
    const f = this.breath.update(t);

    // ---- controls ----
    this.controls(dt);
    if (!this.ready) return;

    // ---- ECS commands ----
    const preset = e.getValue(BreatheState, 'testPreset') as string;
    if (preset) {
      e.setValue(BreatheState, 'testPreset', '');
      e.setValue(BreatheState, 'breathMode', 'synth');
      e.setValue(BreatheState, 'calibrateDuration', 8);
      e.setValue(BreatheState, 'worldDuration', preset === 'solo' ? 3600 : 40);
      e.setValue(BreatheState, 'xfadeDuration', 10);
      e.setValue(BreatheState, 'showHud', true);
      e.setValue(BreatheState, 'showPlot', true);
      this.bump('startCount');
    }
    const start = e.getValue(BreatheState, 'startCount') as number;
    if (start !== this.seen.start) { this.seen.start = start; this.start(); }
    const skip = e.getValue(BreatheState, 'skipCount') as number;
    if (skip !== this.seen.skip) { this.seen.skip = skip; this.conductor.skip(); }
    const rc = e.getValue(BreatheState, 'recenterCount') as number;
    if (rc !== this.seen.recenter) { this.seen.recenter = rc; this.stage.capture(this.headPos, this.headQuat, 3); }
    const wi = e.getValue(BreatheState, 'worldIndex') as number;
    if (wi !== this.seen.worldIndex) {
      this.seen.worldIndex = wi;
      if (wi !== this.conductor.index) {
        if (this.conductor.stage === 'intro') this.start();
        this.conductor.goTo(wi, 8);
      }
    }
    // Durations and brightness follow BreatheState live (settable from the CLI).
    const c = this.conductor;
    c.brightness = e.getValue(BreatheState, 'brightness') as number;
    c.worldDuration = e.getValue(BreatheState, 'worldDuration') as number;
    c.xfadeDuration = e.getValue(BreatheState, 'xfadeDuration') as number;
    c.calibrateDuration = e.getValue(BreatheState, 'calibrateDuration') as number;

    // ---- world ----
    this.stage.update(dt);
    this.updateHands(dt);
    this.conductor.update(dt, f, this.hands);
    if (this.conductor.stage === 'running' && this.conductor.index !== this.seen.worldIndex) {
      this.seen.worldIndex = this.conductor.index;
      e.setValue(BreatheState, 'worldIndex', this.conductor.index);
    }

    // ---- audio ----
    this.audio.masterGain = e.getValue(BreatheState, 'masterGain') as number;
    this.audio.setListener(this.headPos, this.fwd, this.up, this.right);
    {
      const h = this.hands;
      let sp = 0;
      for (const c of [h.left, h.right]) if (c.present) sp = Math.max(sp, Math.hypot(c.vx, c.vy, c.vz));
      // calm ~0, deliberate sweep (~0.8 m/s) ~0.5, vigorous (>1.6 m/s) 1
      this.audio.motion(Math.min(1, Math.max(h.bellyJitter, sp / 1.6)));
    }
    this.audio.update(f, this.inhaleStarted);

    // ---- screens ----
    if (!this.stage.anchored && this.card.target > 0) {
      this.card.follow(this.headPos, this.fwd, this.up, 1.4, dt, this.tmp);
    }
    this.card.update(dt);
    if (this.conductor.stage === 'outro') { this.fader.target = 1; this.fader.seconds = 22; }
    if (this.conductor.stage === 'done' && this.card.target === 0 && this.fader.value >= 1) {
      this.card.set(['Thank you.'], false);
      this.card.placeOverhead(this.stage.sky, 1.6);
      this.card.target = 0.6;
    }
    this.fader.update(dt);

    // ---- stats & debug ----
    this.fps += 0.05 * (1 / Math.max(delta, 1e-3) - this.fps);
    this.frameMs += 0.05 * (delta * 1000 - this.frameMs);
    const ws = this.conductor.stats();
    const s = this.breath.sensor;
    const lossPct = s.totalS > 0 ? (100 * s.invalidS) / s.totalS : 0;
    this.hud.quad.mesh.visible = e.getValue(BreatheState, 'showHud') as boolean;
    this.plot.quad.mesh.visible = e.getValue(BreatheState, 'showPlot') as boolean;
    this.hud.update(dt, {
      fps: this.fps, frameMs: this.frameMs, simMs: ws.simMs, cpuMs: this.cpuMs, particles: ws.particles,
      voices: this.audio.voiceCount, peak: this.audio.peak, world: this.conductor.title, stage: this.conductor.stage,
      source: f.source, conf: f.confidence, rate: f.rate, depth: f.depth, loss: lossPct, lossEvents: s.lossEvents,
      rec: this.src.recorder.active ? this.src.uploadStatus || 'rec' : '',
    });
    this.plot.update(dt, this.breath);
    this.src.tickUpload(dt, {
      belly: this.src.belly, lossPct, lossEvents: s.lossEvents, longestLossS: s.longestLossS,
      emulatedS: s.emulatedS, totalS: s.totalS, bellyFrames: this.src.bellyFrames,
      bellyMissing: this.src.bellyMissing, bellyEmulated: this.src.bellyEmulated,
    });

    this.cpuMs += 0.05 * (performance.now() - t0 - this.cpuMs);
    this.stateAcc += dt;
    if (this.stateAcc > 0.1) {
      this.stateAcc = 0;
      e.setValue(BreatheState, 'stage', this.conductor.stage);
      e.setValue(BreatheState, 'worldTime', this.conductor.worldTime);
      e.setValue(BreatheState, 'xfade', this.conductor.xfade);
      e.setValue(BreatheState, 'level', f.level);
      e.setValue(BreatheState, 'phase', f.phase);
      e.setValue(BreatheState, 'rate', f.rate);
      e.setValue(BreatheState, 'depth', f.depth);
      e.setValue(BreatheState, 'confidence', f.confidence);
      e.setValue(BreatheState, 'source', f.source);
      e.setValue(BreatheState, 'trackingLossPct', lossPct);
      e.setValue(BreatheState, 'lossEvents', s.lossEvents);
      e.setValue(BreatheState, 'bellyHand', this.src.belly ?? '');
      e.setValue(BreatheState, 'fps', this.fps);
      e.setValue(BreatheState, 'frameMs', this.frameMs);
      e.setValue(BreatheState, 'simMs', ws.simMs);
      e.setValue(BreatheState, 'readbackMs', ws.cpuMs);
      e.setValue(BreatheState, 'particles', ws.particles);
      e.setValue(BreatheState, 'voices', this.audio.voiceCount);
      e.setValue(BreatheState, 'audioPeak', this.audio.peak);
    }
  }

  /** The free ("hand") controller: trigger = start, A/X = recenter, B/Y held = next world, stick click = debug, grip held = pacer. */
  private controls(dt: number): void {
    if (!this.world.xrSession) return;
    const pads = this.input.xr.gamepads;
    const stage = this.entity.getValue(BreatheState, 'stage') as string;
    if (stage === 'intro') {
      for (const side of ['left', 'right'] as Side[]) {
        if (pads[side]?.getButtonDown(InputComponent.Trigger)) {
          this.handSide = side;
          this.src.belly = other(side);
          this.bump('startCount');
          return;
        }
      }
      return;
    }
    const side = this.handSide;
    const pad = side ? pads[side] : undefined;
    if (!pad) return;
    const a = side === 'right' ? InputComponent.A_Button : InputComponent.X_Button;
    const b = side === 'right' ? InputComponent.B_Button : InputComponent.Y_Button;
    if (pad.getButtonDown(a)) this.bump('recenterCount');
    this.holdB = pad.getButtonPressed(b) ? this.holdB + dt : 0;
    if (this.holdB > 1 && this.holdB - dt <= 1) this.bump('skipCount');
    if (pad.getButtonDown(InputComponent.Thumbstick)) {
      const on = !(this.entity.getValue(BreatheState, 'showHud') as boolean);
      this.entity.setValue(BreatheState, 'showHud', on);
      this.entity.setValue(BreatheState, 'showPlot', on);
    }
    this.holdSqueeze = pad.getButtonPressed(InputComponent.Squeeze) ? this.holdSqueeze + dt : 0;
    if (this.holdSqueeze > 2 && this.holdSqueeze - dt <= 2) {
      const m = this.src.mode === 'pacer' ? this.cfg.breath : 'pacer';
      this.entity.setValue(BreatheState, 'breathMode', m === 'pacer' ? 'pacer' : m === 'replay' ? 'replay' : m);
    }
  }

  /** Free controller(s) in the sky frame + fast belly motion (world inputs). */
  private updateHands(dt: number): void {
    const sky = this.stage.sky;
    const pads = this.world.xrSession ? this.input.xr.gamepads : null;
    for (const side of ['left', 'right'] as Side[]) {
      const h = this.hands[side];
      const p = this.src.poses[side];
      const was = h.present;
      h.present = p.present && side !== this.src.belly;
      if (!h.present) { h.pinch = h.squeeze = 0; h.vx = h.vy = h.vz = 0; continue; }
      this.tmp2.set(p.x, p.y, p.z);
      sky.worldToLocal(this.tmp2);
      if (was && dt > 0) {
        const k = 1 - Math.exp(-dt / 0.08);
        h.vx += k * ((this.tmp2.x - h.x) / dt - h.vx);
        h.vy += k * ((this.tmp2.y - h.y) / dt - h.vy);
        h.vz += k * ((this.tmp2.z - h.z) / dt - h.vz);
      }
      h.x = this.tmp2.x; h.y = this.tmp2.y; h.z = this.tmp2.z;
      // Ray direction into the sky frame (rotation only).
      this.tmp.set(p.rdx, p.rdy, p.rdz).applyQuaternion(this.skyInv.copy(sky.quaternion).invert());
      h.dx = this.tmp.x; h.dy = this.tmp.y; h.dz = this.tmp.z;
      const pad = pads?.[side];
      h.pinch = p.isHand ? p.handPinch : pad ? pad.getButtonValue(InputComponent.Trigger) : 0;
      h.squeeze = p.isHand ? 0 : pad ? pad.getButtonValue(InputComponent.Squeeze) : 0;
    }
    this.hands.bellyJitter = this.src.bellyJitter;
    const bv = this.src.bellyVel;
    this.tmp.set(bv[0], bv[1], bv[2]).applyQuaternion(this.skyInv.copy(sky.quaternion).invert());
    this.hands.bellyVx = this.tmp.x; this.hands.bellyVy = this.tmp.y; this.hands.bellyVz = this.tmp.z;
  }
}
