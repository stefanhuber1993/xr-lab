/**
 * Runs the sequence: intro -> calibrating -> worlds 0..n-1 -> outro -> done.
 *
 * Crossfades are a "dip": the outgoing world fades to ~15 %, the incoming one
 * rises from there, so two worlds never overlap at full brightness (overdraw
 * and GPU budget). Audio overlaps fully: the engine swaps drones and limits
 * notes to the two keys' common tones until the fade ends.
 */
import type { AudioEngine } from '../audio/engine.js';
import type { BreathFrame } from '../breath/types.js';
import { PlaceholderWorld } from './placeholder/placeholder.js';
import { WORLDS } from './registry.js';
import type { HandsState, World, WorldContext } from './world.js';

export type StageName = 'intro' | 'calibrating' | 'running' | 'outro' | 'done';

const PREINIT_S = 20;
const SKIP_FADE_S = 8;
const OUTRO_S = 20;

interface Slot { world: World; ready: boolean; failed: boolean; promise: Promise<void> | null; t: number }

const ss = (a: number, b: number, x: number) => {
  const u = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return u * u * (3 - 2 * u);
};

export class Conductor {
  stage: StageName = 'intro';
  /** Index of the current (or incoming) world; -1 during calibration. */
  index = -1;
  worldTime = 0;
  /** 0..1 progress of the running crossfade, 0 if none. */
  xfade = 0;
  worldDuration = 240;
  xfadeDuration = 18;
  calibrateDuration = 25;
  brightness = 1;
  private stageTime = 0;
  private readonly slots = new Map<number, Slot>();
  private readonly calib: Slot;
  private from: Slot | null = null;
  private to: Slot | null = null;
  private fadeLen = 18;
  /** Called when the visible world changes (for the HUD / ECS). */
  onWorld: (index: number, title: string) => void = () => {};

  constructor(private readonly makeCtx: () => WorldContext, private readonly audio: AudioEngine) {
    this.calib = this.slot(new PlaceholderWorld('Calibration', 0.1, 'calibration', { key: 'D', scale: 'majorPentatonic' }));
    this.prepare(this.calib);
  }

  private slot(world: World): Slot {
    return { world, ready: false, failed: false, promise: null, t: 0 };
  }

  private prepare(s: Slot): Promise<void> {
    if (!s.promise) {
      s.promise = s.world.init(this.makeCtx()).then(
        () => { s.ready = true; },
        (e) => { console.error(`[conductor] ${s.world.id} failed to init`, e); s.failed = true; },
      );
    }
    return s.promise;
  }

  private worldSlot(i: number): Slot {
    let s = this.slots.get(i);
    if (!s) {
      let w: World;
      try { w = WORLDS[i].create(); } catch (e) {
        console.error(`[conductor] create ${WORLDS[i].id} failed`, e);
        w = new PlaceholderWorld(WORLDS[i].title, 0.1, WORLDS[i].id);
      }
      s = this.slot(w);
      this.slots.set(i, s);
      this.prepare(s);
    }
    return s;
  }

  get current(): World | null {
    return (this.to ?? this.from)?.world ?? null;
  }

  get title(): string {
    if (this.stage === 'calibrating') return 'Calibration';
    return this.index >= 0 ? WORLDS[this.index].title : '';
  }

  /** Begin: calibration (or jump straight to a world). */
  start(atWorld = -1): void {
    this.stageTime = 0;
    if (atWorld >= 0) {
      this.stage = 'running';
      this.goTo(atWorld, 6);
      return;
    }
    this.stage = 'calibrating';
    this.index = -1;
    this.crossfade(this.calib, 6);
    this.audio.enterWorld(this.calib.world.mapping, 6);
    this.worldSlot(0); // pre-init the first world while calibrating
  }

  skip(): void {
    if (this.stage === 'calibrating') { this.stage = 'running'; this.goTo(0, SKIP_FADE_S); return; }
    if (this.stage !== 'running') return;
    if (this.index + 1 < WORLDS.length) this.goTo(this.index + 1, SKIP_FADE_S);
    else this.beginOutro();
  }

  /** Jump to world i with a crossfade of `fade` seconds. */
  goTo(i: number, fade: number): void {
    if (i < 0 || i >= WORLDS.length) return;
    const prev = this.current;
    this.stage = 'running';
    this.index = i;
    this.worldTime = 0;
    const s = this.worldSlot(i);
    this.crossfade(s, fade);
    this.audio.enterWorld(s.world.mapping, fade, prev?.mapping);
    this.onWorld(i, WORLDS[i].title);
  }

  private crossfade(to: Slot, seconds: number): void {
    // A fade already running: the outgoing world is dropped at once.
    if (this.from && this.to) this.retire(this.from);
    this.from = this.to ?? this.from;
    if (this.from === to) this.from = null;
    this.to = to;
    to.t = 0;
    this.fadeLen = seconds;
    this.xfade = 1e-6;
  }

  private retire(s: Slot): void {
    s.world.setVisibility(0);
    if (s === this.calib) return; // keep: cheap, may be reused
    for (const [k, v] of this.slots) if (v === s) this.slots.delete(k);
    s.world.dispose();
  }

  private beginOutro(): void {
    this.stage = 'outro';
    this.stageTime = 0;
    this.audio.silence(OUTRO_S);
  }

  update(dt: number, breath: BreathFrame, hands: HandsState): void {
    this.stageTime += dt;
    const st = this.stage;
    if (st === 'intro' || st === 'done') return;

    if (st === 'calibrating' && this.stageTime > this.calibrateDuration) {
      this.goTo(0, this.xfadeDuration);
    } else if (st === 'running' && this.xfade === 0) {
      this.worldTime += dt;
      const left = this.worldDuration - this.worldTime;
      if (left < this.xfadeDuration + PREINIT_S && this.index + 1 < WORLDS.length) this.worldSlot(this.index + 1);
      if (left <= this.xfadeDuration) {
        if (this.index + 1 < WORLDS.length) this.goTo(this.index + 1, this.xfadeDuration);
        else if (left <= 0) this.beginOutro();
      }
    } else if (st === 'running') {
      this.worldTime += dt;
    }

    // ---- crossfade ----
    let vFrom = 0, vTo = 1;
    if (this.xfade > 0) {
      // Wait for the incoming world to be ready before its half of the fade.
      const toReady = this.to!.ready || this.to!.failed;
      const nx = this.xfade + dt / this.fadeLen;
      this.xfade = !toReady && nx > 0.45 ? 0.45 : nx;
      const x = Math.min(this.xfade, 1);
      vFrom = (1 - 0.85 * ss(0, 0.5, x)) * (1 - ss(0.5, 0.8, x));
      vTo = 0.15 * ss(0.2, 0.5, x) + 0.85 * ss(0.5, 1, x);
      if (this.xfade >= 1) {
        this.xfade = 0;
        if (this.from) this.retire(this.from);
        this.from = null;
        this.audio.settle();
      }
    }
    let outro = 1;
    if (this.stage === 'outro') {
      outro = 1 - ss(0, OUTRO_S, this.stageTime);
      if (this.stageTime > OUTRO_S + 2) {
        this.stage = 'done';
        if (this.to) this.retire(this.to);
        this.to = null;
      }
    }

    const b = this.brightness;
    if (this.from) this.run(this.from, dt, breath, hands, vFrom * b * outro, 0.5);
    if (this.to) this.run(this.to, dt, breath, hands, vTo * b * outro, 1);
  }

  private run(s: Slot, dt: number, breath: BreathFrame, hands: HandsState, vis: number, simScale: number): void {
    if (!s.ready) return;
    s.t += dt;
    try {
      s.world.update(dt, s.t, breath, hands, simScale);
      s.world.setVisibility(vis);
    } catch (e) {
      console.error(`[conductor] ${s.world.id} update failed`, e);
      s.ready = false;
      s.failed = true;
      s.world.setVisibility(0);
    }
  }

  stats(): { particles: number; simMs: number; cpuMs: number } {
    const w = this.to?.ready ? this.to.world : null;
    return w ? w.stats() : { particles: 0, simMs: 0, cpuMs: 0 };
  }
}
