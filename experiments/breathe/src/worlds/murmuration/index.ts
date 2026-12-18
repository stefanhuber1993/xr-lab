/**
 * World 2, Murmuration: ~8k boids on the GPU (spatial hash) 15-40 m above
 * the viewer, dark chevrons against a dusk dome. Inhale gathers the flock
 * into a dense swirl overhead; exhale lets it unfurl across the sky.
 * Notes: NOTES.md. Harness: tools/murmuration-check.ts.
 */
import type { Mesh, InstancedBufferGeometry, InstancedInterleavedBuffer, ShaderMaterial } from '@iwsdk/core';
import type { AudioMapping } from '../../audio/types.js';
import type { BreathFrame } from '../../breath/types.js';
import type { HandsState, World, WorldContext, WorldStats } from '../world.js';
import mapping from '../../audio/mappings/murmuration.json';
import { FlockAnalysis, SUB_MAX } from './analysis.js';
import { GpuFlock } from './gpu.js';
import { CENTRE, PACK_MIN, PACK_RANGE, flockParams, newParams, seedFlock, writeUniforms } from './params.js';
import { makeBirds, makeSky } from './render.js';
import { CpuFlock } from './sim-cpu.js';

const N_GPU = 8192;
const N_CPU = 1200;
const SUBSTEP = 1 / 72;
const AUDIO_DIST = 5; // events are placed at this distance in the flock's direction

function octDecode(w: number, out: Float32Array): void {
  let x = (w & 255) / 255 * 2 - 1, y = (w >>> 8) / 255 * 2 - 1;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const t = Math.max(-z, 0);
  x += x >= 0 ? -t : t;
  y += y >= 0 ? -t : t;
  const l = Math.hypot(x, y, z) || 1;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
}

function octEncode(x: number, y: number, z: number): number {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let px = x / s, py = y / s;
  if (z < 0) {
    const ox = (1 - Math.abs(py)) * (px >= 0 ? 1 : -1);
    const oy = (1 - Math.abs(px)) * (py >= 0 ? 1 : -1);
    px = ox; py = oy;
  }
  const qx = Math.round((px * 0.5 + 0.5) * 255), qy = Math.round((py * 0.5 + 0.5) * 255);
  return qx | (qy << 8);
}

class MurmurationWorld implements World {
  readonly id = 'murmuration';
  readonly title = 'Murmuration';
  readonly mapping = mapping as unknown as AudioMapping;

  private ctx!: WorldContext;
  private n = 0;
  private gpu: GpuFlock | null = null;
  private cpu: CpuFlock | null = null;
  private data!: Uint16Array;
  private sky!: { mesh: Mesh; mat: ShaderMaterial };
  private birds!: { mesh: Mesh; mat: ShaderMaterial; geo: InstancedBufferGeometry; buf: InstancedInterleavedBuffer };
  private readonly params = newParams();
  private g = 0.5;
  private pendingDt = 0;
  private seenVersion = 0;
  private cpuMs = 0;
  private latest16: Uint16Array | null = null;

  // sound
  private readonly an = new FlockAnalysis();
  private readonly hd = new Float32Array(3);
  private tAn = 0;
  private tKm = 0;
  private tTurn = -10;
  private tCluster = 0;
  private clusterIdx = 0;
  private density = 0;
  private gathered = false;
  private readonly ev = { x: 0, y: 0, z: 0 };

  async init(ctx: WorldContext): Promise<void> {
    this.ctx = ctx;
    const q = Math.max(0.25, Math.min(1, ctx.quality || 1));
    this.n = ctx.gpu ? Math.max(1024, Math.floor((N_GPU * q) / 64) * 64) : N_CPU;
    const rnd = ctx.rng(22);
    const pos = new Float32Array(this.n * 4), vel = new Float32Array(this.n * 4);
    seedFlock(this.n, rnd, pos, vel);
    this.data = new Uint16Array(this.n * 4);
    this.pack(pos, vel);

    this.sky = makeSky();
    this.birds = makeBirds(this.n, this.data);
    this.sky.mesh.visible = false;
    this.birds.mesh.visible = false;
    ctx.scene.add(this.sky.mesh, this.birds.mesh);

    if (ctx.gpu) {
      try {
        this.gpu = await GpuFlock.create(ctx.gpu, this.n, pos, vel);
      } catch (err) {
        console.warn('[murmuration] WebGPU init failed, CPU fallback:', err);
        this.gpu = null;
      }
    }
    if (!this.gpu) {
      if (this.n !== N_CPU) { // rebuild the bird buffer at the CPU size
        this.n = N_CPU;
        seedFlock(this.n, rnd, pos, vel);
        this.data = new Uint16Array(this.n * 4);
        this.birds.mesh.removeFromParent();
        this.birds.geo.dispose(); this.birds.mat.dispose();
        this.birds = makeBirds(this.n, this.data);
        this.birds.mesh.visible = false;
        ctx.scene.add(this.birds.mesh);
      }
      this.cpu = new CpuFlock(this.n);
      this.cpu.pos.set(pos.subarray(0, this.n * 4));
      this.cpu.vel.set(vel.subarray(0, this.n * 4));
      this.pack(this.cpu.pos, this.cpu.vel);
    }
  }

  /** CPU path: same 8-byte packing as the WGSL. */
  private pack(pos: Float32Array, vel: Float32Array): void {
    const d = this.data;
    for (let i = 0; i < this.n; i++) {
      const o = i * 4;
      for (let c = 0; c < 3; c++) {
        const u = (pos[o + c] - PACK_MIN[c]) / PACK_RANGE[c];
        d[o + c] = Math.round(Math.max(0, Math.min(1, u)) * 65535);
      }
      d[o + 3] = octEncode(vel[o], vel[o + 1], vel[o + 2]);
    }
  }

  update(dt: number, t: number, b: BreathFrame, _h: HandsState, simScale: number): void {
    const t0 = performance.now();
    this.g += (b.level - this.g) * (1 - Math.exp(-dt / 0.6));
    const p = flockParams(this.g, this.params);
    this.pendingDt = Math.min(this.pendingDt + dt, 0.1);

    if (this.gpu) {
      if (this.gpu.ring.free && simScale > 0) {
        const full = Math.max(1, Math.min(3, Math.round(this.pendingDt / SUBSTEP)));
        const sub = Math.max(1, Math.round(full * Math.min(1, simScale)));
        writeUniforms(this.gpu.uF, this.gpu.uU, this.pendingDt / sub, t, this.n, p, 1234);
        if (this.gpu.run(sub)) this.pendingDt = 0;
      }
      const ring = this.gpu.ring;
      if (ring.version !== this.seenVersion) {
        this.seenVersion = ring.version;
        this.latest16 ??= new Uint16Array(ring.latest);
        this.data.set(this.latest16);
        this.birds.buf.needsUpdate = true;
      }
    } else if (this.cpu && simScale > 0) {
      this.cpu.step(this.pendingDt, t, p, CENTRE.x, CENTRE.z);
      this.pendingDt = 0;
      this.pack(this.cpu.pos, this.cpu.vel);
      this.birds.buf.needsUpdate = true;
    }

    this.birds.mat.uniforms.uTime.value = t;
    this.sky.mat.uniforms.uLevel.value = this.g;

    if (t - this.tAn >= 0.25) {
      this.sound(t, t - this.tAn, b);
      this.tAn = t;
    }
    this.cpuMs = performance.now() - t0;
  }

  /** Flock statistics from a 1-in-8 subsample -> drone and events. */
  private sound(t: number, since: number, b: BreathFrame): void {
    const an = this.an, d = this.data;
    const stride = Math.max(1, Math.ceil(this.n / SUB_MAX));
    let k = 0;
    for (let i = 0; i < this.n && k < SUB_MAX; i += stride, k++) {
      const o = i * 4;
      an.px[k] = PACK_MIN[0] + (d[o] / 65535) * PACK_RANGE[0];
      an.py[k] = PACK_MIN[1] + (d[o + 1] / 65535) * PACK_RANGE[1];
      an.pz[k] = PACK_MIN[2] + (d[o + 2] / 65535) * PACK_RANGE[2];
      octDecode(d[o + 3], this.hd);
      an.hx[k] = this.hd[0]; an.hy[k] = this.hd[1]; an.hz[k] = this.hd[2];
    }
    an.count = k;
    an.analyse(since);
    if (t < 1) return; // first readbacks may still be the seed

    // Density 0..1 from the RMS spread (harness: ~5 m gathered, ~16 m unfurled).
    const dens = Math.max(0, Math.min(1, (16 - an.spread) / 11));
    this.density += (dens - this.density) * 0.3;
    const energy = Math.max(0, Math.min(1, (an.speed - 4) / 6));
    this.ctx.audio.setDrone(0.25 + 0.55 * this.density + 0.2 * this.g, 0.3 + 0.7 * energy);

    // Sharp collective turn -> swoosh from the flock's side.
    if (an.turnRate > 0.5 && an.polar > 0.3 && t - this.tTurn > 4) {
      this.tTurn = t;
      this.place(an.cx, an.cy, an.cz);
      this.ctx.audio.emit({ type: 'turn', intensity: Math.min(1, 0.3 + (an.turnRate - 0.5) * 0.6), position: this.ev });
    }

    // Deep inhale gathers the flock -> one bell (hysteresis).
    if (!this.gathered && this.density > 0.72 && b.level > 0.7) {
      this.gathered = true;
      this.place(an.cx, an.cy, an.cz);
      this.ctx.audio.emit({ type: 'gather', intensity: 0.4 + 0.5 * this.density, position: this.ev, degree: 4 + 3 * ((t / 30) & 1) });
    } else if (this.gathered && this.density < 0.45) {
      this.gathered = false;
    }

    // k-means every ~1 s; every ~6 s one cluster sings a pad note.
    if (t - this.tKm >= 1) {
      this.tKm = t;
      an.kmeans(3);
      if (t - this.tCluster >= 6) {
        this.tCluster = t;
        const c = this.clusterIdx = (this.clusterIdx + 1) % 3;
        const share = an.kn[c] / Math.max(1, an.count);
        if (share > 0.1) {
          // cluster rank by height: lowest -> root, then third, fifth
          let rank = 0;
          for (let j = 0; j < 3; j++) if (j !== c && an.ky[j] < an.ky[c]) rank++;
          const tight = Math.max(0, Math.min(1, (12 - an.kr[c]) / 10));
          this.place(an.kx[c], an.ky[c], an.kz[c]);
          this.ctx.audio.emit({ type: 'cluster', intensity: 0.35 + 0.35 * tight + 0.3 * share, position: this.ev, degree: [0, 2, 4][rank] });
        }
      }
    }
  }

  /** Event position: the flock direction, pulled in to AUDIO_DIST metres. */
  private place(x: number, y: number, z: number): void {
    const l = Math.hypot(x, y, z) || 1;
    this.ev.x = (x / l) * AUDIO_DIST; this.ev.y = (y / l) * AUDIO_DIST; this.ev.z = (z / l) * AUDIO_DIST;
  }

  setVisibility(v: number): void {
    this.sky.mat.uniforms.uVis.value = v;
    this.birds.mat.uniforms.uVis.value = v;
    const on = v > 0.002;
    this.sky.mesh.visible = on;
    this.birds.mesh.visible = on;
  }

  stats(): WorldStats {
    return { particles: this.n, simMs: this.gpu?.ring.lastMs ?? 0, cpuMs: this.cpuMs };
  }

  dispose(): void {
    this.sky.mesh.removeFromParent();
    this.sky.mesh.geometry.dispose();
    this.sky.mat.dispose();
    this.birds.mesh.removeFromParent();
    this.birds.geo.dispose();
    this.birds.mat.dispose();
    this.gpu?.dispose();
    this.gpu = null;
  }
}

export function createWorld(): World {
  return new MurmurationWorld();
}
