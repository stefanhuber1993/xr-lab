/**
 * The one piece of authored + live state for the gravity sandbox.
 * Tunables are authored in the scene JSON; the `stat*` fields are written by
 * GravitySystem every frame so the CLI / MCP can read them.
 */
import { createComponent, Types } from '@iwsdk/core';

export const SimBackend = { auto: 'auto', webgpu: 'webgpu', cpu: 'cpu' } as const;
export const Scenario = { solar: 'solar', hole: 'hole', galaxy: 'galaxy', binary: 'binary', nebula: 'nebula' } as const;

export const GravityField = createComponent(
  'GravityField',
  {
    scenario: { type: Types.Enum, enum: Scenario, default: Scenario.solar, help: 'Initial condition loaded on reset' },
    resetCount: { type: Types.Int32, default: 0, help: 'Bump to (re)load the scenario' },
    backend: { type: Types.Enum, enum: SimBackend, default: SimBackend.auto, help: 'auto = WebGPU compute if available, else CPU' },
    particles: { type: Types.Int32, default: 65536, min: 4096, max: 262144, help: 'Dust particles (GPU); CPU fallback caps at 12k' },
    substeps: { type: Types.Int32, default: 4, min: 1, max: 16, help: 'Integration substeps per frame' },
    timeScale: { type: Types.Float32, default: 1, min: 0, max: 4, step: 0.05, help: 'Simulation speed' },
    lensing: { type: Types.Boolean, default: true, help: 'Gravitational lensing of the dust around black holes' },
    roomDim: { type: Types.Float32, default: 0.5, min: 0, max: 1, step: 0.05, help: 'Darken the passthrough room (0 = off)' },
    pointSize: { type: Types.Float32, default: 0.0035, min: 0.001, max: 0.02, step: 0.0005, help: 'Dust sprite size, m' },
    sound: { type: Types.Boolean, default: true },
    origin: { type: Types.Vec3, default: [0, 1.25, -0.75], help: 'System centre in the room (world m); fists move it' },
    yaw: { type: Types.Float32, default: 0, help: 'System rotation about the vertical, rad' },
    scale: { type: Types.Float32, default: 1, min: 0.25, max: 4, help: 'System scale (two-fist pinch-zoom)' },
    recenterCount: { type: Types.Int32, default: 0, help: 'Bump to place the system in front of the viewer' },
    showPlanes: { type: Types.Boolean, default: false, help: 'Debug: draw detected room planes' },

    statBackend: { type: Types.String, default: '', help: 'read-only' },
    statParticles: { type: Types.Int32, default: 0, help: 'read-only' },
    statBlackHoles: { type: Types.Int32, default: 0, help: 'read-only' },
    statPlanets: { type: Types.Int32, default: 0, help: 'read-only' },
    statPlanes: { type: Types.Int32, default: 0, help: 'read-only: detected room planes in use (0 = floor only)' },
    statHands: { type: Types.String, default: '', help: 'read-only: per-hand state' },
    statGpuMs: { type: Types.Float32, default: 0, help: 'read-only: submit→readback latency, ms' },
    statFps: { type: Types.Float32, default: 0, help: 'read-only' },
    statMerges: { type: Types.Int32, default: 0, help: 'read-only: black-hole mergers so far' },
  },
);
