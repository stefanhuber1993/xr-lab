/**
 * Synthesised instruments. Each `play*` builds a short-lived node graph that
 * ends in the returned Note's `out` (an envelope GainNode), schedules its own
 * stop, and never clicks: every envelope starts and ends at 0 with ramps.
 */

export interface Note {
  out: GainNode;
  start: number;
  end: number;
  peak: number;
  /** Fade out fast (voice stealing). */
  kill(at: number): void;
}

function env(ctx: BaseAudioContext, t: number, peak: number, attack: number, hold: number, release: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.setValueAtTime(peak, t + attack + hold);
  // Exponential-ish decay via setTargetAtTime; reaches ~0 by the end.
  g.gain.setTargetAtTime(0, t + attack + hold, release / 4);
  return g;
}

function makeNote(out: GainNode, start: number, end: number, peak: number, sources: AudioScheduledSourceNode[], extraStop?: () => void): Note {
  for (const s of sources) s.stop(end + 0.05);
  return {
    out, start, end, peak,
    kill(at: number) {
      out.gain.cancelScheduledValues(at);
      out.gain.setTargetAtTime(0, at, 0.03);
      for (const s of sources) { try { s.stop(at + 0.2); } catch { /* already stopped */ } }
      extraStop?.();
      this.end = at + 0.2;
    },
  };
}

/** 2-operator FM bell: inharmonic ratio, modulation index decays faster than the amplitude. */
export function playBell(ctx: BaseAudioContext, t: number, hz: number, peak: number, attack = 0.04, release = 4.5, ratio = 3.5, index = 2.2): Note {
  const car = ctx.createOscillator();
  car.frequency.value = hz;
  const mod = ctx.createOscillator();
  mod.frequency.value = hz * ratio;
  const idx = ctx.createGain();
  idx.gain.setValueAtTime(0, t);
  idx.gain.linearRampToValueAtTime(hz * index, t + attack);
  idx.gain.setTargetAtTime(hz * 0.15, t + attack, release / 6);
  mod.connect(idx).connect(car.frequency);
  // A quiet partial an octave up gives the shimmer.
  const car2 = ctx.createOscillator();
  car2.frequency.value = hz * 2.005;
  const g2 = ctx.createGain();
  g2.gain.value = 0.18;
  car2.connect(g2);
  const out = env(ctx, t, peak, attack, 0, release);
  car.connect(out);
  g2.connect(out);
  for (const o of [car, mod, car2]) o.start(t);
  return makeNote(out, t, t + attack + release * 1.2, peak, [car, mod, car2]);
}

/** Breathy pad: two detuned saws through a slowly opening low-pass, plus a little noise. */
export function playPad(ctx: BaseAudioContext, t: number, hz: number, peak: number, attack = 2, release = 4, hold = 1.5, noise?: AudioBuffer, wave: OscillatorType = 'sawtooth', detune = 7): Note {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 0.5;
  lp.frequency.setValueAtTime(hz * 1.2, t);
  lp.frequency.linearRampToValueAtTime(hz * 4, t + attack);
  lp.frequency.setTargetAtTime(hz * 1.5, t + attack + hold, release / 3);
  const srcs: AudioScheduledSourceNode[] = [];
  for (const d of [-detune, detune * 0.85]) {
    const o = ctx.createOscillator();
    o.type = wave;
    o.frequency.value = hz;
    o.detune.value = d;
    o.connect(lp);
    o.start(t);
    srcs.push(o);
  }
  if (noise) {
    const n = ctx.createBufferSource();
    n.buffer = noise;
    n.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = hz * 3;
    bp.Q.value = 2;
    const ng = ctx.createGain();
    ng.gain.value = 0.35;
    n.connect(bp).connect(ng).connect(lp);
    n.start(t, Math.random() * 1.5);
    srcs.push(n);
  }
  const out = env(ctx, t, peak * 0.35, attack, hold, release);
  lp.connect(out);
  return makeNote(out, t, t + attack + hold + release * 1.2, peak, srcs);
}

/** Wind swoosh: band-passed noise whose centre sweeps (up for rising, down for falling). */
export function playSwoosh(ctx: BaseAudioContext, t: number, peak: number, noise: AudioBuffer, dur = 3, fromHz = 300, toHz = 1400): Note {
  const n = ctx.createBufferSource();
  n.buffer = noise;
  n.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(fromHz, t);
  bp.frequency.exponentialRampToValueAtTime(toHz, t + dur * 0.55);
  bp.frequency.exponentialRampToValueAtTime(fromHz * 0.8, t + dur);
  const out = ctx.createGain();
  out.gain.setValueAtTime(0, t);
  out.gain.linearRampToValueAtTime(peak, t + dur * 0.45);
  out.gain.linearRampToValueAtTime(0, t + dur);
  n.connect(bp).connect(out);
  n.start(t, Math.random() * 1.5);
  return makeNote(out, t, t + dur, peak, [n]);
}

/**
 * Tine (kalimba / glass sparkle / music box): sine fundamental plus one
 * inharmonic partial that dies much faster than the body.
 */
export function playTine(ctx: BaseAudioContext, t: number, hz: number, peak: number, release = 2.5, ratio = 5.4, partial = 0.35): Note {
  const a = ctx.createOscillator();
  a.frequency.value = hz;
  const b = ctx.createOscillator();
  b.frequency.value = hz * ratio;
  const gb = ctx.createGain();
  gb.gain.setValueAtTime(0, t);
  gb.gain.linearRampToValueAtTime(partial, t + 0.004);
  gb.gain.setTargetAtTime(0, t + 0.004, release / 14);
  b.connect(gb);
  const out = env(ctx, t, peak, 0.006, 0, release);
  a.connect(out);
  gb.connect(out);
  a.start(t); b.start(t);
  return makeNote(out, t, t + release * 1.2, peak, [a, b]);
}

/**
 * Soft wooden flute: sine + a little triangle, delayed vibrato, and a breath
 * "chiff" of band-passed noise at the onset plus a thin breath bed.
 */
export function playFlute(ctx: BaseAudioContext, t: number, hz: number, peak: number, attack = 0.35, hold = 0.6, release = 1.6, noise?: AudioBuffer): Note {
  const a = ctx.createOscillator();
  a.frequency.value = hz;
  const b = ctx.createOscillator();
  b.type = 'triangle';
  b.frequency.value = hz * 2;
  const gb = ctx.createGain();
  gb.gain.value = 0.12;
  b.connect(gb);
  const vib = ctx.createOscillator();
  vib.frequency.value = 4.6 + Math.random() * 0.8;
  const vg = ctx.createGain();
  vg.gain.setValueAtTime(0, t);
  vg.gain.linearRampToValueAtTime(7, t + attack + 0.4);
  vib.connect(vg);
  vg.connect(a.detune); vg.connect(b.detune);
  const out = env(ctx, t, peak, attack, hold, release);
  a.connect(out);
  gb.connect(out);
  const srcs: AudioScheduledSourceNode[] = [a, b, vib];
  if (noise) {
    const n = ctx.createBufferSource();
    n.buffer = noise;
    n.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = Math.min(hz * 2.5, 6000);
    bp.Q.value = 3;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0, t);
    ng.gain.linearRampToValueAtTime(0.5, t + attack * 0.5);
    ng.gain.setTargetAtTime(0.12, t + attack * 0.5, 0.15);
    n.connect(bp).connect(ng).connect(out);
    n.start(t, Math.random() * 3);
    srcs.push(n);
  }
  for (const o of [a, b, vib]) o.start(t);
  return makeNote(out, t, t + attack + hold + release * 1.2, peak, srcs);
}

/** Pitch-gliding sine blip: a water bubble (short, upward) or a far bird (high, quick). */
export function playChirp(ctx: BaseAudioContext, t: number, f0: number, f1: number, dur: number, peak: number): Note {
  const o = ctx.createOscillator();
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const out = ctx.createGain();
  out.gain.setValueAtTime(0, t);
  out.gain.linearRampToValueAtTime(peak, t + Math.min(0.01, dur * 0.2));
  out.gain.setTargetAtTime(0, t + dur * 0.4, dur * 0.3);
  o.connect(out);
  o.start(t);
  return makeNote(out, t, t + dur * 2.2, peak, [o]);
}

/** Soft sub bloom: a low sine swelling in and out (heartbeat-like pulse). */
export function playSub(ctx: BaseAudioContext, t: number, hz: number, peak: number, attack = 0.4, release = 2.2): Note {
  const o = ctx.createOscillator();
  o.frequency.setValueAtTime(hz * 1.04, t);
  o.frequency.setTargetAtTime(hz, t, 0.15);
  const out = env(ctx, t, peak, attack, 0, release);
  o.connect(out);
  o.start(t);
  return makeNote(out, t, t + attack + release * 1.2, peak, [o]);
}

// ---- Karplus-Strong pluck (AudioWorklet) ----

const KS_SOURCE = `
class KS extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const p = o.processorOptions;
    const L = sampleRate / p.freq - 0.5;      // the 2-tap average adds half a sample
    this.N = Math.max(2, Math.floor(L));
    const d = L - this.N;                      // fractional part -> allpass tuning
    this.C = (1 - d) / (1 + d);
    this.buf = new Float32Array(this.N);
    let s = 0;
    for (let i = 0; i < this.N; i++) {         // soft excitation: low-passed noise
      s += p.soft * ((Math.random() * 2 - 1) - s);
      this.buf[i] = s;
    }
    this.i = 0; this.apx = 0; this.apy = 0;
    this.damp = p.damp;
    this.life = Math.floor(sampleRate * p.seconds);
  }
  process(_in, outs) {
    const out = outs[0][0];
    const N = this.N, b = this.buf, damp = this.damp, C = this.C;
    for (let n = 0; n < out.length; n++) {
      const i = this.i, j = i + 1 === N ? 0 : i + 1;
      const x = damp * 0.5 * (b[i] + b[j]);
      const y = C * x + this.apx - C * this.apy;
      this.apx = x; this.apy = y;
      b[i] = y;
      out[n] = y;
      this.i = j;
    }
    for (let c = 1; c < outs[0].length; c++) outs[0][c].set(out);
    this.life -= out.length;
    return this.life > 0;
  }
}
registerProcessor('ks-pluck', KS);
`;

let ksReady: Promise<void> | null = null;
export function loadPluck(ctx: AudioContext): Promise<void> {
  if (!ksReady) {
    const url = URL.createObjectURL(new Blob([KS_SOURCE], { type: 'application/javascript' }));
    ksReady = ctx.audioWorklet.addModule(url).catch((e) => console.warn('[audio] pluck worklet failed', e));
  }
  return ksReady;
}

export function playPluck(ctx: AudioContext, t: number, hz: number, peak: number, release = 3): Note | null {
  let node: AudioWorkletNode;
  try {
    node = new AudioWorkletNode(ctx, 'ks-pluck', {
      numberOfInputs: 0,
      outputChannelCount: [1],
      processorOptions: { freq: hz, damp: Math.pow(0.001, 1 / (hz * release)), soft: 0.35, seconds: release + 0.5 },
    });
  } catch {
    return null; // worklet not loaded yet
  }
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(hz * 6, 5000);
  const out = ctx.createGain();
  out.gain.setValueAtTime(0, t);
  out.gain.linearRampToValueAtTime(peak, t + 0.006);
  out.gain.setTargetAtTime(0, t + 0.5, release / 3);
  node.connect(lp).connect(out);
  const end = t + release + 0.5;
  return makeNote(out, t, end, peak, [], () => node.disconnect());
}

/** 4 s of white noise, shared by every noise-based voice. */
export function makeNoise(ctx: BaseAudioContext, seconds = 4): AudioBuffer {
  const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

/**
 * Soft reverb impulse: stereo noise, -60 dB at `seconds`, low-passed more and
 * more over time (a dark tail), 15 ms pre-delay.
 */
export function makeImpulse(ctx: BaseAudioContext, seconds = 5): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.floor(sr * seconds);
  const b = ctx.createBuffer(2, n, sr);
  const tau = seconds / 6.9;
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let s = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      if (t < 0.015) { d[i] = 0; continue; }
      const a = 0.6 * Math.exp(-t / 1.2) + 0.03; // low-pass coefficient: bright early, dark late
      s += a * ((Math.random() * 2 - 1) - s);
      d[i] = s * Math.exp(-t / tau) * (1 - Math.exp(-(t - 0.015) / 0.04));
    }
  }
  return b;
}
