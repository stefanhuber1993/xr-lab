/** Scales, keys and the harmonic journey. Pure TS (testable in Node). */

export const MODES: Record<string, number[]> = {
  majorPentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
};

const NAMES: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

export const keyPc = (key: string): number => NAMES[key] ?? 2;
export const midiToHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

/** Absolute pitch classes (0..11) of a key + mode. */
export function pitchClasses(key: string, mode: string): number[] {
  const r = keyPc(key);
  return (MODES[mode] ?? MODES.majorPentatonic).map((s) => (r + s) % 12);
}

/**
 * The active tonality. During a crossfade between two keys, `allowed` is the
 * intersection of both pitch-class sets, so a note never clashes with either
 * drone. Degrees index the *current target* scale.
 */
export class Tonality {
  root = 2;
  scale: number[] = MODES.majorPentatonic;
  allowed = new Set<number>(pitchClasses('D', 'majorPentatonic'));

  set(key: string, mode: string, previous?: { key: string; mode: string }): void {
    this.root = keyPc(key);
    this.scale = MODES[mode] ?? MODES.majorPentatonic;
    const now = pitchClasses(key, mode);
    if (previous) {
      const before = new Set(pitchClasses(previous.key, previous.mode));
      const common = now.filter((pc) => before.has(pc));
      this.allowed = new Set(common.length >= 3 ? common : now);
    } else {
      this.allowed = new Set(now);
    }
  }

  /** End of a crossfade: allow the full target scale. */
  settle(): void {
    this.allowed = new Set(this.scale.map((s) => (this.root + s) % 12));
  }

  /** MIDI note for a scale degree in a given octave, snapped to an allowed pitch class. */
  degreeToMidi(degree: number, octave: number): number {
    const n = this.scale.length;
    const oct = Math.floor(degree / n);
    const idx = ((degree % n) + n) % n;
    let m = 12 * (octave + 1) + this.root + this.scale[idx] + 12 * oct;
    // Snap upwards to the nearest allowed pitch class (at most a few semitones).
    for (let k = 0; k < 12 && !this.allowed.has(((m % 12) + 12) % 12); k++) m += k % 2 === 0 ? k + 1 : -(k + 1);
    return m;
  }
}

/** The four-world key journey (see PLAN.md §4). */
export const JOURNEY = [
  { key: 'D', mode: 'majorPentatonic' },
  { key: 'A', mode: 'aeolian' },
  { key: 'E', mode: 'dorian' },
  { key: 'D', mode: 'ionian' },
];
