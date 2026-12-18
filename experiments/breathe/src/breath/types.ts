/** Shared types of the breath module. Pure TS: no three.js, no IWSDK. */

export type BreathPhase = 'inhale' | 'exhale' | 'hold';
export type BreathSource = 'sensor' | 'pacer' | 'blend';

/** One controller pose sample, local-floor metres, world +Y up. */
export interface RawSample {
  t: number; // seconds
  x: number;
  y: number;
  z: number;
  /** XRPose.emulatedPosition: tracking lost, position is IMU dead-reckoning. */
  emulated: boolean;
}

/** What the rest of the app sees, once per frame. */
export interface BreathFrame {
  t: number;
  /** 0 = fully out, 1 = fully in. Smooth. */
  level: number;
  /** d level / dt (1/s). */
  velocity: number;
  phase: BreathPhase;
  /** 0..1 within the current phase (time-based, from recent phase durations). */
  phaseProgress: number;
  /** Breaths per minute. */
  rate: number;
  /** Peak-to-trough breath excursion of the sensor, mm (0 when only the pacer runs). */
  depth: number;
  /** 0..1, how much the sensor is trusted. */
  confidence: number;
  source: BreathSource;
  /** 0..1 weight of the sensor in the output (1 = sensor only). */
  sensorWeight: number;
}

export type BreathEvent = 'inhaleStart' | 'exhaleStart' | 'peak' | 'trough';

/**
 * Recorded session. Each sample row:
 * [t, x, y, z, qx, qy, qz, qw, emulated(0|1), headX, headY, headZ]
 */
export interface Recording {
  version: 1;
  startedAt: string;
  userAgent: string;
  notes?: string;
  samples: number[][];
}

export function newFrame(): BreathFrame {
  return {
    t: 0, level: 0.5, velocity: 0, phase: 'hold', phaseProgress: 0,
    rate: 5.5, depth: 0, confidence: 0, source: 'pacer', sensorWeight: 0,
  };
}

export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const smoothstep = (a: number, b: number, x: number) => {
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};
