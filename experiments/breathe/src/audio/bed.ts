/**
 * Generative "bed": the music that runs underneath a world's own events.
 *
 *  - Chords: voice-led pad chords in the world's mode, a new one every
 *    20-40 s, long cross-fading attacks/releases.
 *  - Breath phrases: on each inhale a slow rising figure spread over the
 *    expected inhale, on each exhale a falling answer.
 *  - Arc over the world's ~4 min: sparse -> fuller -> sparse (density,
 *    phrase length, register).
 *  - Texture: style-specific sparkles (glass glints, bubbles, kalimba, birds),
 *    a sub pulse, and a continuous noise layer (shimmer / wind / water /
 *    leaves) that follows the fast motion energy.
 *  - Breath level opens the bed's low-pass (slow LFO); motion opens it
 *    further and raises the noise layer (fast layer).
 *
 * Per-world style lives in STYLES below, keyed by mapping id; a mapping's
 * optional `bed` field overrides individual numbers.
 */
import type { BreathFrame } from '../breath/types.js';
import {
  playBell, playChirp, playFlute, playPad, playPluck, playSub, playTine, type Note,
} from './instruments.js';
import { midiToHz, type Tonality } from './scales.js';
import type { BedMapping } from './types.js';

type Lead = 'glass' | 'flute' | 'pluck' | 'tine';
type Sparkle = 'glass' | 'bubble' | 'tine' | 'none';

export interface BedStyle {
  padWave: OscillatorType;
  padOctave: number;
  padGain: number;
  padAttack: number;
  padDetune: number;
  /** Chord roots (scale degrees); walked mostly in order. */
  chords: number[];
  chordEvery: [number, number];
  lead: Lead;
  leadOctave: number;
  leadGain: number;
  sparkle: Sparkle;
  /** Sparkles per second at rest, and extra per second at full motion. */
  sparkleRate: number;
  sparkleMotion: number;
  sparkleOctave: number;
  sparkleGain: number;
  /** Continuous noise layer: filter type, centre Hz at rest / full motion, Q, gain at rest / full motion. */
  noiseType: BiquadFilterType;
  noiseHz: [number, number];
  noiseQ: number;
  noiseGain: [number, number];
  sub: number;
  birds: number;
  /** Bed low-pass (Hz) from exhale to inhale. */
  cutoff: [number, number];
  gain: number;
}

const BASE: BedStyle = {
  padWave: 'triangle', padOctave: 3, padGain: 0.09, padAttack: 7, padDetune: 6,
  chords: [0, 3, 5, 4], chordEvery: [24, 38],
  lead: 'glass', leadOctave: 5, leadGain: 0.05,
  sparkle: 'none', sparkleRate: 0, sparkleMotion: 0, sparkleOctave: 6, sparkleGain: 0.02,
  noiseType: 'bandpass', noiseHz: [500, 1500], noiseQ: 1, noiseGain: [0, 0.02],
  sub: 0, birds: 0, cutoff: [600, 2200], gain: 1,
};

export const STYLES: Record<string, Partial<BedStyle>> = {
  // Glassy, high, sparkling, slow. D major pentatonic.
  crystal: {
    padWave: 'sine', padOctave: 4, padGain: 0.1, padAttack: 8, padDetune: 4,
    chords: [0, 3, 1, 4, 2], chordEvery: [26, 40],
    lead: 'glass', leadOctave: 5, leadGain: 0.045,
    sparkle: 'glass', sparkleRate: 0.18, sparkleMotion: 3.5, sparkleOctave: 6, sparkleGain: 0.022,
    noiseType: 'bandpass', noiseHz: [6500, 9500], noiseQ: 6, noiseGain: [0.006, 0.05],
    cutoff: [1400, 4500],
  },
  // Dusk winds and a low wooden flute. A aeolian: i - VI - III - VII.
  murmuration: {
    padWave: 'sawtooth', padOctave: 3, padGain: 0.07, padAttack: 9, padDetune: 9,
    chords: [0, 5, 2, 6], chordEvery: [22, 34],
    lead: 'flute', leadOctave: 4, leadGain: 0.07,
    sparkle: 'none',
    noiseType: 'bandpass', noiseHz: [280, 1600], noiseQ: 1.4, noiseGain: [0.03, 0.11],
    cutoff: [450, 1600],
  },
  // Watery plucks, bubbles, a soft sub pulse. E dorian: i - IV - VII - v.
  'particle-life': {
    padWave: 'triangle', padOctave: 3, padGain: 0.075, padAttack: 6, padDetune: 12,
    chords: [0, 3, 6, 4], chordEvery: [20, 30],
    lead: 'pluck', leadOctave: 4, leadGain: 0.1,
    sparkle: 'bubble', sparkleRate: 0.5, sparkleMotion: 6, sparkleOctave: 5, sparkleGain: 0.03,
    noiseType: 'lowpass', noiseHz: [250, 700], noiseQ: 4, noiseGain: [0.012, 0.05],
    sub: 0.11, cutoff: [500, 1900],
  },
  // Warm strings, kalimba, leaves and far birds. D ionian: I - vi - IV - V.
  forest: {
    padWave: 'sawtooth', padOctave: 3, padGain: 0.085, padAttack: 6, padDetune: 8,
    chords: [0, 5, 3, 4, 1], chordEvery: [22, 34],
    lead: 'tine', leadOctave: 5, leadGain: 0.06,
    sparkle: 'tine', sparkleRate: 0.08, sparkleMotion: 2.5, sparkleOctave: 6, sparkleGain: 0.025,
    noiseType: 'highpass', noiseHz: [2800, 4500], noiseQ: 0.7, noiseGain: [0.006, 0.045],
    birds: 0.05, cutoff: [700, 2600],
  },
};

const MAX_NOTES = 18;
const WORLD_S = 240;

export class Bed {
  readonly out: GainNode;
  private readonly lp: BiquadFilterNode;
  private readonly nGain: GainNode;
  private readonly nFilt: BiquadFilterNode;
  private readonly nSrc: AudioBufferSourceNode;
  private readonly s: BedStyle;
  private readonly notes: Note[] = [];
  private readonly pans: StereoPannerNode[] = [];
  private readonly born: number;
  private nextChordAt: number;
  private chordIdx = -1;
  private chordEnd = 0;
  private readonly voicing = [0, 0, 0, 0];
  private voicingN = 0;
  private topDegree = 4;
  private fading = false;
  private deadAt = Infinity;

  constructor(
    private readonly ctx: AudioContext,
    id: string,
    over: BedMapping | undefined,
    private readonly tonality: Tonality,
    private readonly noise: AudioBuffer,
    dest: AudioNode,
  ) {
    this.s = { ...BASE, ...(STYLES[id] ?? {}), ...(over ?? {}) } as BedStyle;
    const t = ctx.currentTime;
    this.born = t;
    this.nextChordAt = t + 1;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.lp = ctx.createBiquadFilter();
    this.lp.type = 'lowpass';
    this.lp.Q.value = 0.6;
    this.lp.frequency.value = this.s.cutoff[0];
    this.lp.connect(this.out);
    // Continuous noise layer (wind / shimmer / water / leaves), driven by motion.
    this.nSrc = ctx.createBufferSource();
    this.nSrc.buffer = noise;
    this.nSrc.loop = true;
    this.nFilt = ctx.createBiquadFilter();
    this.nFilt.type = this.s.noiseType;
    this.nFilt.frequency.value = this.s.noiseHz[0];
    this.nFilt.Q.value = this.s.noiseQ;
    this.nGain = ctx.createGain();
    this.nGain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    pan.pan.value = 0.2;
    this.nSrc.connect(this.nFilt).connect(this.nGain).connect(pan).connect(this.out);
    this.nSrc.start(t, Math.random() * 3);
  }

  get dead(): boolean { return this.ctx.currentTime > this.deadAt; }

  fadeTo(g: number, seconds: number): void {
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(g * this.s.gain, t, Math.max(seconds, 0.05) / 3);
  }

  /** Fade out, stop making notes, and free everything once the tails are gone. */
  retire(seconds: number): void {
    this.fading = true;
    this.fadeTo(0, seconds);
    const t = this.ctx.currentTime;
    this.deadAt = t + seconds + 2;
    try { this.nSrc.stop(this.deadAt); } catch { /* ok */ }
  }

  dispose(): void {
    for (let i = 0; i < this.notes.length; i++) {
      try { this.notes[i].out.disconnect(); this.pans[i].disconnect(); } catch { /* ok */ }
    }
    this.notes.length = 0;
    this.pans.length = 0;
    this.out.disconnect();
  }

  /** Arc over the world: 0 at start/end, 1 in the middle. */
  private arc(now: number): number {
    const x = Math.min(Math.max((now - this.born) / WORLD_S, 0), 1);
    return Math.pow(Math.sin(Math.PI * x), 0.8);
  }

  update(f: BreathFrame, motion: number, dt: number, inhale: boolean, exhale: boolean): void {
    const now = this.ctx.currentTime;
    // Reap finished notes.
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const n = this.notes[i];
      if (now > n.end + 0.1) {
        n.out.disconnect(); this.pans[i].disconnect();
        this.notes.splice(i, 1); this.pans.splice(i, 1);
      }
    }
    const s = this.s;
    // Slow layer: breath opens the low-pass; motion adds on top (fast).
    const [c0, c1] = s.cutoff;
    const drift = 1 + 0.25 * Math.sin((now - this.born) * 0.045);
    const cut = c0 * Math.pow(c1 / c0, f.level) * drift * (1 + 0.8 * motion);
    this.lp.frequency.setTargetAtTime(Math.min(cut, 12000), now, 0.2);
    const ng = s.noiseGain[0] * (0.6 + 0.6 * f.level) + (s.noiseGain[1] - s.noiseGain[0]) * motion;
    this.nGain.gain.setTargetAtTime(ng, now, motion > 0.05 ? 0.08 : 0.5);
    const gust = 0.5 + 0.5 * Math.sin((now - this.born) * 0.13) * Math.sin((now - this.born) * 0.031);
    this.nFilt.frequency.setTargetAtTime(s.noiseHz[0] + (s.noiseHz[1] - s.noiseHz[0]) * Math.max(motion, 0.3 * gust), now, 0.15);
    if (this.fading) return;

    const a = this.arc(now);
    const density = 0.25 + 0.75 * a;

    if (now >= this.nextChordAt) this.chord(now, density);

    const period = 60 / Math.max(f.rate || 6, 2);
    if (inhale) this.phrase(now, period * 0.4, true, density, a);
    if (exhale) this.phrase(now, period * 0.55, false, density, a);
    if (s.sub > 0 && (inhale || (exhale && a > 0.5))) {
      this.add(playSub(this.ctx, now + 0.05, midiToHz(this.midi(0, 1)), s.sub * (0.5 + 0.5 * density), 0.5, Math.min(period * 0.4, 3)), 0);
    }

    // Sparkles: base rate grows with the arc, motion adds a lot (fast layer).
    if (s.sparkle !== 'none' && dt > 0) {
      const rate = s.sparkleRate * (0.4 + density) + s.sparkleMotion * motion * motion;
      if (Math.random() < rate * dt) this.sparkle(now, 0.4 + 0.6 * Math.max(motion, Math.random() * 0.6));
    }
    if (s.birds > 0 && dt > 0 && Math.random() < s.birds * (0.3 + a) * dt) this.bird(now);
  }

  private midi(degree: number, octave: number): number {
    return this.tonality.degreeToMidi(degree, octave);
  }

  private add(n: Note | null, pan: number): void {
    if (!n) return;
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    n.out.connect(p).connect(this.lp);
    this.notes.push(n);
    this.pans.push(p);
  }

  private full(): boolean { return this.notes.length >= MAX_NOTES; }

  private chord(now: number, density: number): void {
    const s = this.s;
    const [lo, hi] = s.chordEvery;
    const dur = lo + Math.random() * (hi - lo);
    this.nextChordAt = now + dur;
    // Mostly walk forward through the progression, sometimes jump.
    const n = s.chords.length;
    this.chordIdx = Math.random() < 0.75 ? (this.chordIdx + 1) % n : Math.floor(Math.random() * n);
    const root = s.chords[this.chordIdx];
    const sevenths = this.tonality.scale.length >= 7 && density > 0.6;
    const degs = sevenths ? [root, root + 2, root + 4, root + 6] : [root, root + 2, root + 4];
    // Voice-lead: each tone goes to the octave nearest the pad's centre.
    const centre = 12 * (s.padOctave + 1) + this.tonality.root + 9;
    this.voicingN = 0;
    for (const d of degs) {
      let m = this.midi(d, s.padOctave);
      while (m - centre > 6) m -= 12;
      while (centre - m > 6) m += 12;
      this.voicing[this.voicingN++] = m;
    }
    this.chordEnd = now + dur;
    const hold = Math.max(dur - s.padAttack, 2);
    for (let i = 0; i < this.voicingN; i++) {
      if (this.notes.length >= MAX_NOTES + 4) break; // pads may exceed the sparkle cap a little
      const hz = midiToHz(this.voicing[i]);
      const g = s.padGain / Math.sqrt(this.voicingN) * (0.7 + 0.3 * density);
      this.add(playPad(this.ctx, now + i * 0.6, hz, g, s.padAttack, 9, hold, s.padWave === 'sawtooth' ? this.noise : undefined, s.padWave, s.padDetune), (i / Math.max(this.voicingN - 1, 1) - 0.5) * 0.8);
    }
  }

  /** Rising figure on inhale, falling answer on exhale, spread across the breath phase. */
  private phrase(now: number, dur: number, up: boolean, density: number, a: number): void {
    const s = this.s;
    // Leave space: skip some breaths, more often when sparse.
    if (Math.random() > 0.35 + 0.6 * density) return;
    const k = Math.max(1, Math.min(5, Math.round(1 + 3.2 * density * (0.6 + 0.4 * Math.random()))));
    const step = this.tonality.scale.length >= 7 ? 2 : 1;
    const octave = s.leadOctave + (a > 0.75 && Math.random() < 0.35 ? 1 : 0);
    const root = this.chordIdx >= 0 ? s.chords[this.chordIdx] : 0;
    let deg = up ? root + (Math.random() < 0.5 ? 0 : step) : this.topDegree - 1;
    const gap = Math.max(0.18, (dur * 0.85) / k);
    for (let i = 0; i < k; i++) {
      if (this.full()) break;
      const t = now + 0.05 + i * gap + Math.random() * 0.04;
      const hz = midiToHz(this.midi(deg, octave));
      const v = s.leadGain * (0.6 + 0.4 * Math.random()) * (up ? 0.75 + 0.25 * (i / k) : 1 - 0.3 * (i / k));
      const pan = (Math.random() - 0.5) * 0.7;
      this.add(this.lead(t, hz, v, gap), pan);
      if (i < k - 1) deg += up ? (Math.random() < 0.7 ? step : step + 1) : -(Math.random() < 0.7 ? 1 : step);
    }
    if (up) this.topDegree = deg;
  }

  private lead(t: number, hz: number, v: number, gap: number): Note | null {
    switch (this.s.lead) {
      case 'glass': return playBell(this.ctx, t, hz, v, 0.02, 5, 1.0007 * 2.76, 1.2);
      case 'flute': return playFlute(this.ctx, t, hz, v, 0.3, Math.max(gap * 0.6, 0.2), 1.8, this.noise);
      case 'pluck': return playPluck(this.ctx, t, hz, v, 2.5);
      case 'tine': return playTine(this.ctx, t, hz, v, 2.2, 5.4, 0.3);
    }
  }

  private sparkle(now: number, intensity: number): void {
    if (this.full()) return;
    const s = this.s;
    const deg = Math.floor(Math.random() * this.tonality.scale.length * 2);
    const hz = midiToHz(this.midi(deg, s.sparkleOctave));
    const g = s.sparkleGain * intensity;
    const pan = (Math.random() - 0.5) * 1.6;
    const t = now + 0.02;
    switch (s.sparkle) {
      case 'glass': this.add(playTine(this.ctx, t, hz, g, 3.5, 2.756, 0.5), pan); break;
      case 'tine': this.add(playTine(this.ctx, t, hz, g, 1.6, 5.4, 0.4), pan); break;
      case 'bubble': {
        const f0 = hz * (0.5 + Math.random() * 0.3);
        this.add(playChirp(this.ctx, t, f0, f0 * (1.8 + Math.random()), 0.06 + Math.random() * 0.08, g), pan);
        break;
      }
      case 'none': break;
    }
  }

  private bird(now: number): void {
    if (this.full()) return;
    const pan = (Math.random() - 0.5) * 1.8;
    const f0 = 2300 + Math.random() * 1500;
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n && !this.full(); i++) {
      const t = now + 0.05 + i * (0.13 + Math.random() * 0.05);
      this.add(playChirp(this.ctx, t, f0 * (1 + 0.1 * i), f0 * (1.35 + 0.1 * i), 0.09, 0.012), pan);
    }
  }
}
