/**
 * Tiny WebAudio sound design, all synthesized (no files):
 *  - a soft drone whose brightness follows how much the hands stir things;
 *  - pentatonic bells for bounces;
 *  - a rising chirp + low boom for black-hole mergers (the LIGO shape);
 *  - a swell when a black hole is born.
 */
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16];

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private droneFilter!: BiquadFilterNode;
  private droneGain!: GainNode;
  private lastBell = 0;
  enabled = true;

  /** Must be called from (or after) a user gesture. */
  start(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(ctx.destination);

    this.droneFilter = ctx.createBiquadFilter();
    this.droneFilter.type = 'lowpass';
    this.droneFilter.frequency.value = 300;
    this.droneGain = ctx.createGain();
    this.droneGain.gain.value = 0.0;
    this.droneFilter.connect(this.droneGain).connect(this.master);
    for (const [f, g] of [[55, 0.5], [82.4, 0.35], [110.3, 0.2], [164.6, 0.12]] as const) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.05 + Math.random() * 0.1;
      const lg = ctx.createGain();
      lg.gain.value = f * 0.004;
      lfo.connect(lg).connect(o.frequency);
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(this.droneFilter);
      o.start();
      lfo.start();
    }
    this.droneGain.gain.linearRampToValueAtTime(0.12, ctx.currentTime + 4);
  }

  /** activity 0..1: how much the hands are stirring. */
  setActivity(a: number): void {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    this.droneFilter.frequency.setTargetAtTime(250 + 1400 * a, t, 0.3);
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.ctx) this.master.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, 0.2);
  }

  bell(strength: number, hue: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.enabled) return;
    const t = ctx.currentTime;
    if (t - this.lastBell < 0.06) return;
    this.lastBell = t;
    const note = PENTA[Math.floor(hue * 97) % PENTA.length];
    const f = 440 * Math.pow(2, (note - 3) / 12);
    for (const [mult, g] of [[1, 1], [2.76, 0.35], [5.4, 0.12]] as const) {
      const o = ctx.createOscillator();
      o.frequency.value = f * mult;
      const gn = ctx.createGain();
      gn.gain.setValueAtTime(0.0001, t);
      gn.gain.exponentialRampToValueAtTime(0.12 * strength * g + 0.0001, t + 0.005);
      gn.gain.exponentialRampToValueAtTime(0.0001, t + 1.8 / mult);
      o.connect(gn).connect(this.master);
      o.start(t);
      o.stop(t + 2);
    }
  }

  chirp(): void {
    const ctx = this.ctx;
    if (!ctx || !this.enabled) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(35, t);
    o.frequency.exponentialRampToValueAtTime(320, t + 0.7);
    o.frequency.exponentialRampToValueAtTime(260, t + 1.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35, t + 0.65);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 1.7);
    this.boom(0.7, 0.7);
  }

  boom(strength: number, delay = 0): void {
    const ctx = this.ctx;
    if (!ctx || !this.enabled) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(70, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 2.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5 * strength, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 3.1);
  }

  swell(): void {
    const ctx = this.ctx;
    if (!ctx || !this.enabled) return;
    const t = ctx.currentTime;
    for (const f of [110, 164.8, 220]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.08, t + 0.4);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.5);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 2.6);
    }
  }
}
