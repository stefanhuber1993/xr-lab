/**
 * Tiny synthesised sound design, no audio files:
 *   rip    a whole domain unravels: a filtered noise sweep over a low thump
 *   chime  a domain refolds: a soft bell, one pentatonic note per domain, so
 *          a chain refolding plays a little melody
 *   tick   single native contacts snapping, quiet and rate-limited
 *
 * Browsers only allow audio after a user gesture, so the context is created
 * on the first click or tap on the page (the Enter XR button is one).
 */

const PENTATONIC = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];

export class Sonifier {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private tickBudget = 0;
  private lastTime = 0;
  enabled = true;

  /** Arm on the first user gesture; returns a cleanup function. */
  armOnGesture(): () => void {
    const arm = () => {
      this.ensure();
      void this.ctx?.resume();
    };
    window.addEventListener('pointerdown', arm);
    window.addEventListener('keydown', arm);
    return () => {
      window.removeEventListener('pointerdown', arm);
      window.removeEventListener('keydown', arm);
      void this.ctx?.close();
    };
  }

  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
    const len = Math.floor(this.ctx.sampleRate * 0.4);
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return this.ctx;
  }

  private ready(): AudioContext | null {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  rip(strength = 1): void {
    const ctx = this.ready();
    if (!ctx || !this.master || !this.noise) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 2.5;
    bp.frequency.setValueAtTime(2600, t);
    bp.frequency.exponentialRampToValueAtTime(350, t + 0.25);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.55 * strength, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.32);

    const thump = ctx.createOscillator();
    thump.frequency.setValueAtTime(140, t);
    thump.frequency.exponentialRampToValueAtTime(55, t + 0.2);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.exponentialRampToValueAtTime(0.5 * strength, t + 0.01);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    thump.connect(tg).connect(this.master);
    thump.start(t);
    thump.stop(t + 0.27);
  }

  chime(domain: number): void {
    const ctx = this.ready();
    if (!ctx || !this.master) return;
    const t = ctx.currentTime;
    const f = PENTATONIC[domain % PENTATONIC.length];
    for (const [mult, amp] of [[1, 0.22], [2.76, 0.07], [5.4, 0.03]] as const) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(amp, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4 / mult);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 1.5);
    }
  }

  tick(count: number): void {
    const ctx = this.ready();
    if (!ctx || !this.master || !this.noise) return;
    const t = ctx.currentTime;
    this.tickBudget = Math.min(4, this.tickBudget + (t - this.lastTime) * 12);
    this.lastTime = t;
    if (this.tickBudget < 1) return;
    this.tickBudget -= 1;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2500 + Math.random() * 2500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.25, 0.06 + 0.03 * count), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
    src.connect(hp).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.3);
    src.stop(t + 0.035);
  }
}
