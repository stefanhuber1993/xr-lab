/** Tiny head-locked perf/breath read-out (debug only). Redrawn at 4 Hz. */
import { CanvasQuad } from './canvas-quad.js';

export interface HudData {
  fps: number; frameMs: number; simMs: number; cpuMs: number; particles: number; voices: number;
  peak: number; world: string; stage: string; source: string; conf: number; rate: number;
  depth: number; loss: number; lossEvents: number; rec: string;
}

export class PerfHud {
  readonly quad = new CanvasQuad(512, 220, 0.16);
  private acc = 0;

  update(dt: number, d: HudData): void {
    this.acc += dt;
    if (!this.quad.mesh.visible || this.acc < 0.25) return;
    this.acc = 0;
    const g = this.quad.g;
    g.clearRect(0, 0, 512, 220);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(0, 0, 512, 220);
    g.font = '22px monospace';
    g.fillStyle = d.fps < 68 ? '#e88' : '#9d9';
    const lines = [
      `${d.fps.toFixed(0)} fps  ${d.frameMs.toFixed(1)} ms  cpu ${d.cpuMs.toFixed(1)} ms`,
      `sim ${d.simMs.toFixed(1)} ms  N ${d.particles}  voices ${d.voices}  pk ${d.peak.toFixed(2)}`,
      `${d.stage} / ${d.world}`,
      `breath ${d.source} conf ${d.conf.toFixed(2)} ${d.rate.toFixed(1)} bpm ${d.depth.toFixed(1)} mm`,
      `tracking lost ${d.loss.toFixed(1)} % (${d.lossEvents}x)  ${d.rec}`,
    ];
    lines.forEach((l, i) => {
      g.fillStyle = i === 0 ? (d.fps < 68 ? '#e88' : '#9d9') : '#ccc';
      g.fillText(l, 10, 34 + i * 40);
    });
    this.quad.commit();
  }
}
