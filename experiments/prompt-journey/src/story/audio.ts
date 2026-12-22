/** Tiny generative score: a drone per chapter, whooshes, ticks. No files. */
const ROOTS = [110, 98, 110, 130.8, 123.5, 98, 87.3, 130.8, 110];

export class Score {
  private ctx: AudioContext | null = null;
  private out!: GainNode;
  private pads: OscillatorNode[] = [];
  private noise!: AudioBuffer;
  enabled = true;

  /** Call from a user gesture (Enter VR). */
  start(): void {
    if (this.ctx) { void this.ctx.resume(); return; }
    const c = (this.ctx = new AudioContext());
    this.out = c.createGain();
    this.out.gain.value = this.enabled ? 0.5 : 0;
    this.out.connect(c.destination);
    const lp = c.createBiquadFilter();
    lp.frequency.value = 520;
    lp.connect(this.out);
    [1, 1.5, 2.003, 2.998].forEach((m, i) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = i ? 'triangle' : 'sine';
      o.frequency.value = ROOTS[0] * m;
      g.gain.value = [0.11, 0.05, 0.035, 0.018][i];
      o.connect(g).connect(lp);
      o.start();
      this.pads.push(o);
    });
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.ctx) this.out.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, 0.1);
  }
  chapter(i: number): void {
    if (!this.ctx) return;
    [1, 1.5, 2.003, 2.998].forEach((m, k) => this.pads[k].frequency.setTargetAtTime(ROOTS[i % ROOTS.length] * m, this.ctx!.currentTime, 0.5));
  }
  whoosh(up: boolean, dur = 1.6): void {
    const c = this.ctx;
    if (!c) return;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t = c.currentTime;
    s.buffer = this.noise;
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(up ? 200 : 1800, t);
    f.frequency.exponentialRampToValueAtTime(up ? 1800 : 200, t + dur);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.28, t + dur * 0.5);
    g.gain.linearRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(this.out);
    s.start(t);
    s.stop(t + dur);
  }
  /** Soft pluck on a pentatonic scale. */
  ping(step: number, vol = 0.12): void {
    const c = this.ctx;
    if (!c) return;
    const scale = [0, 2, 4, 7, 9], n = scale[((step % 5) + 5) % 5] + 12 * (Math.floor(step / 5) % 3);
    const o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
    o.frequency.value = 440 * 2 ** (n / 12);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.5);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.52);
  }
}
