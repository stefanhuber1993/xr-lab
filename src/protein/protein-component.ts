import { createComponent, Types } from '@iwsdk/core';

export const SimBackend = { auto: 'auto', webgpu: 'webgpu', cpu: 'cpu' } as const;

/**
 * A pullable SOP polyprotein. Inputs are authored in the scene or set live with
 * `ecs set-component`; fields marked "readout" are written by ProteinSystem.
 */
export const Protein = createComponent(
  'Protein',
  {
    backend: {
      type: Types.Enum,
      enum: SimBackend,
      default: SimBackend.auto,
      help: 'auto = WebGPU compute if available, else CPU',
    },
    domains: { type: Types.Int32, default: 4, min: 1, max: 128, help: 'I27 domains in the chain' },
    substeps: { type: Types.Int32, default: 100, min: 1, max: 256, help: 'Max Brownian steps per frame (adapted down to fit the GPU budget)' },
    temperature: { type: Types.Float32, default: 310, min: 100, max: 1100, step: 5, help: 'Model temperature, K (the SOP model melts near 800 K)' },
    contactEnergy: { type: Types.Float32, default: 1.5, min: 0.1, max: 5, step: 0.05, help: 'εh, kcal/mol' },
    refoldAssist: {
      type: Types.Boolean,
      default: true,
      help: 'Time-lapse funnel bias while nobody holds the chain',
    },
    pullSpeed: { type: Types.Float32, default: 6, min: 0, max: 50, step: 0.5, help: 'AFM: Å per 1000 steps' },
    scale: { type: Types.Float32, default: 0.003, help: 'Metres per Å' },
    chapter: { type: Types.Int32, default: 0, min: 0, max: 5, help: 'Story chapter shown on the panel' },
    smoothing: { type: Types.Boolean, default: true, help: 'Display only: average out thermal jitter over ~0.15 s' },
    showChart: { type: Types.Boolean, default: true, help: 'Show the live force-extension chart above the chain' },
    handPush: { type: Types.Boolean, default: true, help: 'Hands and controllers push beads; pushing moves the protein home' },
    afmPulling: { type: Types.Boolean, default: false, help: 'Automatic AFM pull on the two termini' },
    reset: { type: Types.Boolean, default: false, help: 'Trigger: restore the native fold' },
    runBenchmark: { type: Types.Boolean, default: false, help: 'Trigger: GPU vs CPU benchmark' },

    // Readouts
    activeBackend: { type: Types.String, default: '', help: 'readout' },
    beads: { type: Types.Int32, default: 0, help: 'readout' },
    stepsPerSecond: { type: Types.Float32, default: 0, help: 'readout' },
    substepsUsed: { type: Types.Int32, default: 0, help: 'readout: adaptive substeps per frame' },
    force: { type: Types.Float32, default: 0, help: 'readout: largest pin force, pN' },
    extension: { type: Types.Float32, default: 0, help: 'readout: end-to-end minus native, Å' },
    nativeFraction: { type: Types.Float32, default: 1, help: 'readout: Q, fraction of native contacts' },
    held: { type: Types.String, default: '', help: 'readout: beads held by hands' },
    benchmarkReport: { type: Types.String, default: '', help: 'readout' },
  },
  'Coarse-grained SOP polyprotein simulated on the GPU (WebGPU) or CPU',
);
