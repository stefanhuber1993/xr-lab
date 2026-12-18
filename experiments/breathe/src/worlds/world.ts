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

/** Hands or the free controller, sky frame, metres. Optional input. */
export interface HandsState {
  left: { present: boolean; x: number; y: number; z: number; pinch: number };
  right: { present: boolean; x: number; y: number; z: number; pinch: number };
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

export function emptyHands(): HandsState {
  return {
    left: { present: false, x: 0, y: 0, z: 0, pinch: 0 },
    right: { present: false, x: 0, y: 0, z: 0, pinch: 0 },
  };
}
