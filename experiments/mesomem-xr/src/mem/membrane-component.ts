/**
 * The one piece of authored + live state for the membrane lab. The panel and
 * the CLI (`ecs set-component`) both write these fields; MembraneSystem reads
 * them every frame. `stat*` fields are read-outs written by the system.
 */
import { createComponent, Types } from '@iwsdk/core';
import { SceneId } from './scenes.js';

export const ColorMode = { director: 'director', energy: 'energy' } as const;

export const MembraneSim = createComponent('MembraneSim', {
  scene: { type: Types.Enum, enum: SceneId, default: SceneId.patch, help: 'Scene loaded on reset' },
  resetCount: { type: Types.Int32, default: 0, help: 'Bump to (re)load the scene' },
  recenterCount: { type: Types.Int32, default: 0, help: 'Bump to place the membrane in front of the viewer' },
  running: { type: Types.Boolean, default: true },
  temperature: { type: Types.Float32, default: 0.03, min: 0, max: 0.6, step: 0.01, help: 'kT (ε); reset to the scene default on scene change' },
  kTilt: { type: Types.Float32, default: 12, min: 0, max: 50, step: 1 },
  kSplay: { type: Types.Float32, default: 1, min: 0, max: 3, step: 0.1 },
  zeta: { type: Types.Float32, default: 5, min: 0.5, max: 12, step: 0.5, help: 'attraction falloff (higher = shorter reach)' },
  c0: { type: Types.Float32, default: 0, min: 0, max: 0.4, step: 0.02, help: 'spontaneous curvature, 1/σ' },
  rc: { type: Types.Float32, default: 2.5, min: 1, max: 3, step: 0.1 },
  wc: { type: Types.Float32, default: 2, min: 0, max: 3, step: 0.1, help: 'clamped to rc' },
  friction: { type: Types.Float32, default: 1, min: 0.05, max: 10, step: 0.1, help: 'Langevin γ (1/τ), translation and rotation' },
  stepsPerFrame: { type: Types.Int32, default: 12, min: 1, max: 60, help: 'MD steps per rendered frame (sim speed)' },
  dt: { type: Types.Float32, default: 0.01, min: 0.001, max: 0.02, step: 0.001, help: 'MD time step (τ)' },
  sigmaM: { type: Types.Float32, default: 0.1, min: 0.02, max: 0.2, step: 0.005, help: 'Size of σ in metres; reset to scene default on scene change' },
  handCollide: { type: Types.Boolean, default: true, help: 'Open hands push beads' },
  origin: { type: Types.Vec3, default: [0, 1.3, -0.6], help: 'Membrane frame origin in the room (world m)' },
  yaw: { type: Types.Float32, default: 0, help: 'Frame rotation about the vertical, rad' },

  statBackend: { type: Types.String, default: '', help: 'read-only: cpu | webgpu' },
  statN: { type: Types.Int32, default: 0, help: 'read-only' },
  statPE: { type: Types.Float32, default: 0, help: 'read-only: potential energy per bead (ε)' },
  statIso: { type: Types.Float32, default: 0, help: 'read-only: van der Waals energy per bead' },
  statTilt: { type: Types.Float32, default: 0, help: 'read-only: tilt energy per bead' },
  statSplay: { type: Types.Float32, default: 0, help: 'read-only: splay energy per bead' },
  statKT: { type: Types.Float32, default: 0, help: 'read-only: measured kinetic temperature' },
  statSimRate: { type: Types.Float32, default: 0, help: 'read-only: simulated τ per real second' },
  statFps: { type: Types.Float32, default: 0, help: 'read-only' },
  statStepMs: { type: Types.Float32, default: 0, help: 'read-only: CPU ms per frame spent in MD' },
  statHands: { type: Types.String, default: '', help: 'read-only: per-hand state' },
  statCentroid: { type: Types.Vec3, default: [0, 0, 0], help: 'read-only: bead centroid, world m' },
  statGrabbed: { type: Types.String, default: '', help: 'read-only: grabbed bead per hand (-1 = none)' },
});
