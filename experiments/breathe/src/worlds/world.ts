/**
 * The contract between the Conductor and a world. A world is a plain class
 * (not an ECS system): the conductor calls it, in order, and owns its fades.
 *
 * Coordinates: everything is authored in the sky frame (ctx.scene's parent),
 * metres, +Y = above you (gaze direction at the start press), origin = eyes.
 */
import type { Group, WebGLRenderer } from '@iwsdk/core';
import type { AudioMapping, SonicEvent } from '../audio/types.js';
import type { BreathFrame } from '../breath/types.js';

export interface WorldAudio {
  /** Play a world event; quantised, rate-limited and spatialised by the engine. */
  emit(e: SonicEvent): void;
  /** Continuous drone controls of this world, 0..1 each (smoothed by the engine). */
  setDrone(brightness: number, energy: number): void;
}

export interface WorldContext {
  /** Add your objects here (a child of the sky frame). */
  scene: Group;
  /** Shared WebGPU device for compute, or null if unavailable. */
  gpu: GPUDevice | null;
  renderer: WebGLRenderer;
  audio: WorldAudio;
  /** Seeded RNG factory (mulberry32): same seed, same world. */
  rng: (seed: number) => () => number;
  /** 0..1 from the perf governor: scale your particle count / substeps by it. */
  quality: number;
}

/** One controller, sky frame (metres, m/s). */
export interface ControllerState {
  present: boolean;
  /** Grip position. */
  x: number; y: number; z: number;
  /** Grip velocity, smoothed (~0.08 s). */
  vx: number; vy: number; vz: number;
  /** Pointing ray (target-ray space): origin = grip-ish, unit direction. */
  dx: number; dy: number; dz: number;
  /** Trigger 0..1 (analog). */
  pinch: number;
  /** Grip/squeeze 0..1. */
  squeeze: number;
}

/**
 * Inputs besides the breath. The free ("hand") controller is the one that
 * pressed start; the other lies on the belly and is excluded here.
 * Use the trigger + ray to reach far content (attract / stir where it points),
 * the grip velocity for flicks and sweeps.
 */
export interface HandsState {
  left: ControllerState;
  right: ControllerState;
  /**
   * Fast motion of the belly controller beyond breathing (0.7-6 Hz band:
   * shifting, a laugh, a cough, heartbeat), 0..1, smoothed ~0.3 s. Use for
   * quick visual reactions on top of the slow breath.
   */
  bellyJitter: number;
  /** That fast belly velocity in the sky frame (m/s, band-passed): a direction for impulses. */
  bellyVx: number; bellyVy: number; bellyVz: number;
}

export interface WorldStats {
  particles: number;
  /** GPU submit -> readback round trip, ms (0 for CPU worlds). */
  simMs: number;
  /** CPU ms spent in update() incl. readback copy. */
  cpuMs: number;
}

export interface World {
  readonly id: string;
  readonly title: string;
  readonly mapping: AudioMapping;
  /** Build everything (compile pipelines, allocate). Called ~20 s before the world is needed. */
  init(ctx: WorldContext): Promise<void>;
  /**
   * Every frame while visible or fading. dt in s (clamped to 0.1), t = world time in s.
   * `simScale` < 1 while fading out: run fewer substeps.
   */
  update(dt: number, t: number, breath: BreathFrame, hands: HandsState, simScale: number): void;
  /** 0..1 overall visibility (fades, master brightness). Called every frame. */
  setVisibility(v: number): void;
  stats(): WorldStats;
  dispose(): void;
}

const emptyController = (): ControllerState => ({
  present: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, dx: 0, dy: 1, dz: 0, pinch: 0, squeeze: 0,
});

export function emptyHands(): HandsState {
  return { left: emptyController(), right: emptyController(), bellyJitter: 0, bellyVx: 0, bellyVy: 0, bellyVz: 0 };
}
