/** Audio-side types. Mappings are JSON (src/audio/mappings/<world>.json). */

export interface SonicEvent {
  /** World-specific name, looked up in the world's mapping: 'nucleate', 'split', ... */
  type: string;
  /** 0..1 -> velocity. */
  intensity: number;
  /** Sky-frame metres; if given (and the mapping says spatial), the voice is placed there. */
  position?: { x: number; y: number; z: number };
  /** Scale degree (0 = root; may be negative or > scale length: octaves wrap). */
  degree?: number;
}

export type InstrumentName = 'bell' | 'pluck' | 'pad' | 'swoosh';

export interface EventMapping {
  instrument: InstrumentName;
  /** Octave of degree 0 (MIDI octave: 4 = middle C's octave). */
  octave: number;
  /** Degrees are clamped/wrapped into this many octaves above `octave`. */
  octaves: number;
  /** Peak gain at intensity 1. */
  gain: number;
  /** Velocity curve exponent: gain * intensity^curve. */
  curve: number;
  maxPerSec: number;
  spatial: boolean;
  /** Snap to the breath pulse (soft quantise). */
  quantise: boolean;
  /** Seconds; instrument-specific defaults if omitted. */
  attack?: number;
  release?: number;
  /** Play these scale-degree offsets together (chords). */
  chord?: number[];
}

export interface DroneMapping {
  /** Semitones above the key root for the drone voices, e.g. [-24, -17, -12]. */
  voices: number[];
  detuneCents: number;
  /** Low-pass range (Hz) from exhale to inhale. */
  cutoff: [number, number];
  gain: number;
  /** Breath "air" noise gain. */
  air: number;
  wave: OscillatorType;
}

export interface AudioMapping {
  id: string;
  /** Key root, e.g. "D". */
  key: string;
  /** Mode name from scales.ts. */
  scale: string;
  drone: DroneMapping;
  events: Record<string, EventMapping>;
  /** Optional overrides of the generative bed style (bed.ts STYLES, picked by id). */
  bed?: BedMapping;
}

/** Any subset of bed.ts BedStyle numbers, e.g. { "gain": 0.8, "chordEvery": [30, 45] }. */
export interface BedMapping {
  gain?: number;
  padGain?: number;
  leadGain?: number;
  sparkleGain?: number;
  chordEvery?: [number, number];
  chords?: number[];
  cutoff?: [number, number];
  noiseGain?: [number, number];
}
