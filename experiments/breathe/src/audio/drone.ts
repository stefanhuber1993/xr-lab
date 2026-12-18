/**
 * Breath-reactive bed: detuned oscillators + "air" noise in stereo.
 * Inhale opens the low-pass, raises gain and widens the air; exhale darkens.
 */
import type { BreathFrame } from '../breath/types.js';
import { keyPc, midiToHz } from './scales.js';
import type { DroneMapping } from './types.js';

export class Drone {
  readonly out: GainNode;
  private readonly lp: BiquadFilterNode;
  private readonly airL: GainNode;
  private readonly airR: GainNode;
  private readonly airLp: BiquadFilterNode;
  private readonly srcs: AudioScheduledSourceNode[] = [];
  brightness = 0.5;
  energy = 0.5;

  constructor(private readonly ctx: AudioContext, private readonly m: DroneMapping, key: string, noise: AudioBuffer, dest: AudioNode) {
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.lp = ctx.createBiquadFilter();
    this.lp.type = 'lowpass';
    this.lp.Q.value = 0.7;
    this.lp.frequency.value = m.cutoff[0];
    this.lp.connect(this.out);
    const root = 12 * 3 + keyPc(key); // C3 octave; voices are offsets from here
    m.voices.forEach((semi, i) => {
      for (const sgn of [-1, 1]) {
        const o = ctx.createOscillator();
        o.type = m.wave;
        o.frequency.value = midiToHz(root + 12 + semi);
        o.detune.value = sgn * m.detuneCents * (0.6 + 0.4 * Math.random());
        // Very slow wobble so the bed breathes even when you hold still.
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 0.03 + 0.05 * Math.random();
        const lg = ctx.createGain();
        lg.gain.value = 3;
        lfo.connect(lg).connect(o.detune);
        const g = ctx.createGain();
        g.gain.value = 0.5 / (1 + i * 0.6);
        const pan = ctx.createStereoPanner();
        pan.pan.value = sgn * 0.3;
        o.connect(g).connect(pan).connect(this.lp);
        o.start();
        lfo.start();
        this.srcs.push(o, lfo);
      }
    });
    // Air: two independent noise streams, hard-panned, band-limited.
    this.airLp = ctx.createBiquadFilter();
    this.airLp.type = 'lowpass';
    this.airLp.frequency.value = 600;
    this.airL = ctx.createGain();
    this.airR = ctx.createGain();
    this.airL.gain.value = this.airR.gain.value = 0;
    for (const [g, p] of [[this.airL, -0.8], [this.airR, 0.8]] as const) {
      const n = ctx.createBufferSource();
      n.buffer = noise;
      n.loop = true;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 180;
      const pan = ctx.createStereoPanner();
      pan.pan.value = p;
      n.connect(hp).connect(g).connect(pan).connect(this.airLp);
      n.start(0, Math.random() * 3);
      this.srcs.push(n);
    }
    this.airLp.connect(this.out);
  }

  fadeTo(gain: number, seconds: number): void {
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(gain * this.m.gain, t, Math.max(seconds, 0.05) / 3);
  }

  breathe(f: BreathFrame): void {
    const t = this.ctx.currentTime;
    const L = f.level;
    const [c0, c1] = this.m.cutoff;
    const cut = c0 * Math.pow(c1 / c0, Math.pow(L, 1.2)) * (0.7 + 0.6 * this.brightness);
    this.lp.frequency.setTargetAtTime(cut, t, 0.25);
    const air = this.m.air * (0.25 + 0.75 * L) * (0.8 + 0.4 * this.energy);
    // Width: on inhale both sides, on exhale it narrows towards one soft centre.
    const w = 0.5 + 0.5 * L;
    this.airL.gain.setTargetAtTime(air * w, t, 0.3);
    this.airR.gain.setTargetAtTime(air * (1.5 - w), t, 0.3);
    this.airLp.frequency.setTargetAtTime(350 + 1300 * L, t, 0.3);
  }

  dispose(afterS: number): void {
    const t = this.ctx.currentTime + afterS;
    for (const s of this.srcs) { try { s.stop(t); } catch { /* ok */ } }
    setTimeout(() => this.out.disconnect(), (afterS + 0.5) * 1000);
  }
}
