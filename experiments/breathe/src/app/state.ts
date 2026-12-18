/**
 * All app state that a person or an agent wants to read or jump: query it with
 * `ecs query`, change it with `ecs set-component` (e.g. worldIndex, skipCount,
 * breathMode). System-free module: declarations only.
 */
import { createComponent, Types } from '@iwsdk/core';

export const BreatheState = createComponent('BreatheState', {
  // ---- flow ----
  /** intro | calibrating | running | outro | done */
  stage: { type: Types.String, default: 'intro' },
  worldIndex: { type: Types.Int32, default: 0 },
  worldTime: { type: Types.Float32, default: 0 },
  /** 0..1 progress of the running crossfade (0 when none). */
  xfade: { type: Types.Float32, default: 0 },
  worldDuration: { type: Types.Float32, default: 240 },
  xfadeDuration: { type: Types.Float32, default: 18 },
  calibrateDuration: { type: Types.Float32, default: 25 },
  /** Increment to: start / skip to the next world / recenter. */
  startCount: { type: Types.Int32, default: 0 },
  skipCount: { type: Types.Int32, default: 0 },
  recenterCount: { type: Types.Int32, default: 0 },
  // ---- breath (read-outs) ----
  level: { type: Types.Float32, default: 0.5 },
  phase: { type: Types.String, default: 'hold' },
  rate: { type: Types.Float32, default: 0 },
  depth: { type: Types.Float32, default: 0 },
  confidence: { type: Types.Float32, default: 0 },
  source: { type: Types.String, default: 'pacer' },
  trackingLossPct: { type: Types.Float32, default: 0 },
  lossEvents: { type: Types.Int32, default: 0 },
  bellyHand: { type: Types.String, default: '' },
  /**
   * One-call test setups (emulator / agents). 'quick': synth breath, 8 s
   * calibration, 40 s worlds, 10 s fades, HUD + plot, start. 'solo': same but
   * worlds last 1 h (stay in the current world). Reset to '' after applying.
   */
  testPreset: { type: Types.String, default: '' },
  // ---- switches ----
  /** sensor | pacer | synth | replay */
  breathMode: { type: Types.String, default: 'sensor' },
  /**
   * The IWER emulator reports every controller pose as emulatedPosition. Set
   * true there to test the sensor path; never on the headset.
   */
  trustEmulated: { type: Types.Boolean, default: false },
  showHud: { type: Types.Boolean, default: false },
  showPlot: { type: Types.Boolean, default: false },
  recording: { type: Types.Boolean, default: false },
  masterGain: { type: Types.Float32, default: 0.8 },
  brightness: { type: Types.Float32, default: 1 },
  // ---- stats ----
  fps: { type: Types.Float32, default: 0 },
  frameMs: { type: Types.Float32, default: 0 },
  simMs: { type: Types.Float32, default: 0 },
  readbackMs: { type: Types.Float32, default: 0 },
  particles: { type: Types.Int32, default: 0 },
  voices: { type: Types.Int32, default: 0 },
  audioPeak: { type: Types.Float32, default: 0 },
});
