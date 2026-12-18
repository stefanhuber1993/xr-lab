/**
 * Live breath plot (debug): last 30 s of raw projection, filtered signal,
 * output level, phase band and confidence. Samples at 30 Hz, redraws at 10 Hz.
 */
import type { Breath } from '../breath/breath.js';
import { CanvasQuad } from './canvas-quad.js';

const W = 768, H = 384, SECONDS = 30, RATE = 30;
const N = SECONDS * RATE;

export class BreathPlot {
  readonly quad = new CanvasQuad(W, H, 0.26);
  private readonly raw = new Float32Array(N);
  private readonly filt = new Float32Array(N);
  private readonly level = new Float32Array(N);
  private readonly conf = new Float32Array(N);
  private readonly phase = new Uint8Array(N);
  private readonly valid = new Uint8Array(N);
  private head = 0;
  private acc = 0;
  private drawAcc = 0;

  update(dt: number, b: Breath): void {
    this.acc += dt;
    while (this.acc >= 1 / RATE) {
      this.acc -= 1 / RATE;
      const i = this.head;
      this.raw[i] = b.sensor.raw;
      this.filt[i] = b.sensor.filtered;
      this.level[i] = b.frame.level;
      this.conf[i] = b.frame.confidence;
      this.phase[i] = b.frame.phase === 'inhale' ? 1 : b.frame.phase === 'exhale' ? 2 : 0;
      this.valid[i] = b.sensor.valid ? 1 : 0;
      this.head = (i + 1) % N;
    }
    this.drawAcc += dt;
    if (!this.quad.mesh.visible || this.drawAcc < 0.1) return;
    this.drawAcc = 0;
    this.draw(b);
  }

  private draw(b: Breath): void {
    const g = this.quad.g;
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(0, 0, W, H);
    const x = (k: number) => (k / (N - 1)) * W;
    // Phase band + tracking loss along the bottom.
    for (let k = 0; k < N; k++) {
      const i = (this.head + k) % N;
      g.fillStyle = this.phase[i] === 1 ? 'rgba(120,180,255,0.25)' : this.phase[i] === 2 ? 'rgba(255,170,90,0.2)' : 'rgba(255,255,255,0.05)';
      g.fillRect(x(k), H - 24, W / N + 1, 14);
      if (!this.valid[i]) { g.fillStyle = 'rgba(255,60,60,0.8)'; g.fillRect(x(k), H - 8, W / N + 1, 8); }
    }
    // Raw and filtered share a symmetric mm scale.
    let m = 1e-4;
    for (let i = 0; i < N; i++) m = Math.max(m, Math.abs(this.raw[i]), Math.abs(this.filt[i]));
    const top = 40, h = H - 80;
    const line = (arr: Float32Array, color: string, yOf: (v: number) => number) => {
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.beginPath();
      for (let k = 0; k < N; k++) {
        const v = arr[(this.head + k) % N];
        if (k === 0) g.moveTo(x(k), yOf(v)); else g.lineTo(x(k), yOf(v));
      }
      g.stroke();
    };
    const mid = top + h / 2;
    line(this.raw, 'rgba(160,160,160,0.6)', (v) => mid - (v / m) * (h / 2));
    line(this.filt, 'rgba(255,220,120,0.95)', (v) => mid - (v / m) * (h / 2));
    line(this.level, 'rgba(120,200,255,0.95)', (v) => top + h - v * h);
    line(this.conf, 'rgba(140,255,140,0.7)', (v) => top + h - v * h);
    const f = b.frame;
    g.fillStyle = '#ddd';
    g.font = '20px monospace';
    g.fillText(
      `${f.phase.padEnd(7)} lvl ${f.level.toFixed(2)} ${f.rate.toFixed(1)} bpm  depth ${f.depth.toFixed(1)} mm  conf ${f.confidence.toFixed(2)} ${f.source}  ±${(m * 1000).toFixed(1)} mm`,
      10, 26,
    );
    this.quad.commit();
  }
}
