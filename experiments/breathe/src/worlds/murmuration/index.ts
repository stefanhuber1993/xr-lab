/**
 * World 2, Murmuration: ~8k boids on the GPU (spatial hash) 15-40 m above
 * the viewer, dark chevrons against a dusk dome. Inhale gathers the flock
 * into a dense swirl overhead; exhale lets it unfurl across the sky.
 * Notes: NOTES.md. Harness: tools/murmuration-check.ts.
 */
import type { Mesh, ShaderMaterial, Color, Vector3 } from '@iwsdk/core';
import type { AudioMapping } from '../../audio/types.js';
import type { BreathFrame } from '../../breath/types.js';
import type { ControllerState, HandsState, World, WorldContext, WorldStats } from '../world.js';
import mapping from '../../audio/mappings/murmuration.json';
import { FlockAnalysis, SUB_MAX } from './analysis.js';
import { GpuFlock } from './gpu.js';
import { PACK_MIN, PACK_RANGE, flockParams, newExtra, newParams, seedFlock, writeUniforms } from './params.js';
import { type Birds, makeBirds, makeSky, skyPalette } from './render.js';
import { CpuFlock } from './sim-cpu.js';

const N_GPU = 8192;
const N_CPU = 1200;
const SUBSTEP = 1 / 72;
const AUDIO_DIST = 5;
/** Seconds over which the sky moves from golden dusk to night. */
const EVO_SECONDS = 230;
const smooth01 = (a: number, b: number, x: number) => { const u = Math.max(0, Math.min(1, (x - a) / (b - a))); return u * u * (3 - 2 * u); }; // events are placed at this distance in the flock's direction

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

function packOne(d: Uint16Array, o: number, x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    for (let c = 0; c < 3; c++) {
    const u = ((c === 0 ? x : c === 1 ? y : z) - PACK_MIN[c]) / PACK_RANGE[c];
    d[o + c] = Math.round(Math.max(0, Math.min(1, u)) * 65535);
  }
  d[o + 3] = octEncode(vx, vy, vz);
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
  private birds!: Birds;
  private hawk!: Birds;
  private readonly hawkData = new Uint16Array(4);
  private readonly params = newParams();
  private readonly extra = newExtra();
  // hawk / ray state
  private hawkOn = 0; // 0..1 smoothed presence
  private hx = 0; private hy = 27; private hz = 0;
  private hvx = 1; private hvy = 0; private hvz = 0;
  private hawkInit = false;
  private pinchPrev = 0;
  private tFlick = -10;
  private waveT = -10; private waveK = 0;
  private tFlutter = -10;
  private jitter = 0;
  // direct breath layer (zero lag, shader uniforms)
  private e = 0.5; // eased level
  private sc = 1; // radial scale about the flock centre
  private cx0 = 0; private cy0 = 27; private cz0 = 0; // smoothed sim centroid
  private cx2 = 0; private cy2 = 27; private cz2 = 0; // displayed centre
  private glow = 0;
  private ring = 0; private ringA = 0;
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
    this.hawk = makeBirds(1, this.hawkData, 1.5);
    this.hawk.mesh.visible = false;
    this.hawk.mat.uniforms.uFlap.value = 3;
    this.hawk.mat.uniforms.uTrail.value = 5;
    ctx.scene.add(this.sky.mesh, this.birds.mesh, this.hawk.mesh);
    skyPalette(0, this.sky.mat.uniforms);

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
    for (let i = 0; i < this.n; i++) {
      const o = i * 4;
      packOne(this.data, o, pos[o], pos[o + 1], pos[o + 2], vel[o], vel[o + 1], vel[o + 2]);
    }
  }

  update(dt: number, t: number, b: BreathFrame, h: HandsState, simScale: number): void {
    const t0 = performance.now();
    this.g += (b.level - this.g) * (1 - Math.exp(-dt / 0.6));
    const p = flockParams(this.g, this.params);
    const evo = Math.min(1, t / EVO_SECONDS);
    // movement 3 (blue hour): the flock turns into a slow wide vortex
    p.kSwirl *= 1 + 0.9 * smooth01(0.45, 0.6, evo) * (1 - smooth01(0.8, 0.95, evo));
    const x = this.extra;
    x.cx = 7 * Math.sin(t / 37); x.cz = 7 * Math.sin(t / 51 + 1.3);
    this.breathLayer(dt, b);
    this.interact(dt, t, h);
    this.pendingDt = Math.min(this.pendingDt + dt, 0.1);

    if (this.gpu) {
      if (this.gpu.ring.free && simScale > 0) {
        const full = Math.max(1, Math.min(3, Math.round(this.pendingDt / SUBSTEP)));
        const sub = Math.max(1, Math.round(full * Math.min(1, simScale)));
        writeUniforms(this.gpu.uF, this.gpu.uU, this.pendingDt / sub, t, this.n, p, x, 1234);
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
      this.cpu.step(this.pendingDt, t, p, x);
      this.pendingDt = 0;
      this.pack(this.cpu.pos, this.cpu.vel);
      this.birds.buf.needsUpdate = true;
    }

    this.look(t, evo, b);

    if (t - this.tAn >= 0.25) {
      this.sound(t, t - this.tAn, b);
      this.tAn = t;
    }
    this.cpuMs = performance.now() - t0;
  }

  /**
   * Free controller = a hawk. Its ray, at the flock's depth (closest approach
   * to the flock centroid), is where the hawk flies; the flock flees and
   * flows round it, strongly while the trigger/grip is held. A flick sends a
   * shockwave through the flock. Belly jitter adds a burst of fine turbulence.
   */
  private interact(dt: number, t: number, h: HandsState): void {
    const x = this.extra, an = this.an;
    const c: ControllerState | null = h.right.present ? h.right : h.left.present ? h.left : null;
    this.hawkOn += ((c ? 1 : 0) - this.hawkOn) * (1 - Math.exp(-dt / 0.5));
    if (c) {
      const fx = an.count ? an.cx : 0, fy = an.count ? an.cy : 27, fz = an.count ? an.cz : 0;
      const tr = Math.max(10, Math.min(55, (fx - c.x) * c.dx + (fy - c.y) * c.dy + (fz - c.z) * c.dz));
      const px = c.x + c.dx * tr, py = c.y + c.dy * tr, pz = c.z + c.dz * tr;
      if (!this.hawkInit) { this.hx = px; this.hy = py; this.hz = pz; this.hawkInit = true; }
      const k = 1 - Math.exp(-dt / 0.35);
      const ox = this.hx, oy = this.hy, oz = this.hz;
      this.hx += (px - this.hx) * k; this.hy += (py - this.hy) * k; this.hz += (pz - this.hz) * k;
      if (dt > 0) {
        const vx = (this.hx - ox) / dt, vy = (this.hy - oy) / dt, vz = (this.hz - oz) / dt;
        const kv = 1 - Math.exp(-dt / 0.4);
        // glide: blend towards the motion, keep some forward drift when still
        this.hvx += (vx + c.dx * 0.5 - this.hvx) * kv; this.hvy += (vy + c.dy * 0.5 - this.hvy) * kv; this.hvz += (vz + c.dz * 0.5 - this.hvz) * kv;
      }
      const grip = Math.max(c.pinch, c.squeeze);
      // the hawk is drawn through the breath transform: put it in sim space so it lands on the ray
      x.hx = this.cx0 + (this.hx - this.cx2) / this.sc;
      x.hy = this.cy0 + (this.hy - this.cy2) / this.sc;
      x.hz = this.cz0 + (this.hz - this.cz2) / this.sc;
      x.kPred = (8 + 34 * grip) * this.hawkOn;
      x.rPred = 5 + 5 * grip;
      if (grip > 0.5 && this.pinchPrev <= 0.5) {
        this.place(this.hx, this.hy, this.hz);
        this.ctx.audio.emit({ type: 'hawk', intensity: 0.7, position: this.ev, degree: -2 });
      }
      this.pinchPrev = grip;
      // flick -> shockwave from the hawk
      const sp = Math.hypot(c.vx, c.vy, c.vz);
      if (sp > 1.1 && t - this.tFlick > 1.3) {
        this.tFlick = t;
        this.waveT = t; this.waveK = 18 + 14 * Math.min(1, (sp - 1.1) / 1.2);
        x.wx = x.hx; x.wy = x.hy; x.wz = x.hz;
        this.place(this.hx, this.hy, this.hz);
        this.ctx.audio.emit({ type: 'shock', intensity: Math.min(1, 0.4 + (sp - 1.1) * 0.5), position: this.ev });
      }
      packOne(this.hawkData, 0, x.hx, x.hy, x.hz, this.hvx, this.hvy, this.hvz);
      this.hawk.buf.needsUpdate = true;
    } else {
      x.kPred = 0; x.hy = -100;
      this.hawkInit = false;
    }
    const wa = t - this.waveT;
    x.wR = 16 * wa;
    x.kWave = wa < 2.5 ? this.waveK * (1 - wa / 2.5) : 0;
    // belly jitter: quick shiver through the flock, decays with the input
    this.jitter += (h.bellyJitter - this.jitter) * (1 - Math.exp(-dt / 0.25));
    x.kJit = 9 * this.jitter;
    if (h.bellyJitter > 0.35 && t - this.tFlutter > 2.5) {
      this.tFlutter = t;
      this.place(an.cx, an.cy, an.cz);
      this.ctx.audio.emit({ type: 'flutter', intensity: Math.min(1, h.bellyJitter), position: this.ev, degree: 7 + ((t * 7) | 0) % 3 });
    }
  }

  /**
   * Zero-lag layer on top of the (2-3 s lagged) boid sim: every frame, from
   * the eased breath level. Inhale: the drawn flock contracts to 72 % about
   * its centre, the centre glides towards the zenith axis and 4 m closer,
   * edges glow warm at the top. Exhale: it widens to 130 %, drifts 5 m away
   * and out towards the edges, and a ring of light travels out across the sky.
   */
  private breathLayer(dt: number, b: BreathFrame): void {
    const l = Math.max(0, Math.min(1, b.level));
    this.e = l * l * (3 - 2 * l);
    const e = this.e;
    this.sc = 1.3 - 0.58 * e;
    const an = this.an;
    if (an.count) {
      const k = 1 - Math.exp(-dt / 1.5);
      this.cx0 += (an.cx - this.cx0) * k; this.cy0 += (an.cy - this.cy0) * k; this.cz0 += (an.cz - this.cz0) * k;
    }
    const pull = 1 - 0.65 * e;
    this.cx2 = this.cx0 * pull; this.cz2 = this.cz0 * pull;
    this.cy2 = this.cy0 + 5 - 9 * e;
    this.glow += (smooth01(0.55, 1, l) - this.glow) * (1 - Math.exp(-dt / 0.4));
    // exhale ring: from the zenith out to the edge of view over the exhale
    if (b.phase === 'exhale') {
      const pp = Math.max(0, Math.min(1, b.phaseProgress));
      this.ring = 0.08 + 1.25 * pp * pp * (3 - 2 * pp);
      this.ringA += (Math.sin(Math.PI * Math.min(1, pp * 1.1)) - this.ringA) * (1 - Math.exp(-dt / 0.3));
    } else {
      this.ringA *= Math.exp(-dt / 0.6);
    }
  }

  private setXform(u: Record<string, { value: unknown }>): void {
    (u.uC.value as Vector3).set(this.cx0, this.cy0, this.cz0);
    (u.uC2.value as Vector3).set(this.cx2, this.cy2, this.cz2);
    u.uScale.value = this.sc;
  }

  /** Slow evolution: sun sets, palette shifts, ink birds turn moonlit silver; trails. */
  private look(t: number, evo: number, b: BreathFrame): void {
    const su = this.sky.mat.uniforms, bu = this.birds.mat.uniforms, hu = this.hawk.mat.uniforms;
    skyPalette(evo, su);
    su.uTime.value = t;
    su.uLevel.value = this.e;
    su.uGlow.value = this.glow;
    su.uRing.value = this.ring;
    su.uRingA.value = this.ringA;
    su.uShimmer.value = this.jitter;
    const night = smooth01(0.62, 0.95, evo);
    this.setXform(bu);
    this.setXform(hu);
    bu.uSpread.value = Math.max(3, this.an.spread);
    bu.uGlow.value = this.glow;
    (bu.uGlowCol.value as Color).setRGB(0.75 - 0.15 * night, 0.48 + 0.2 * night, 0.28 + 0.55 * night);
    su.uNight.value = night;
    // sun: low on one edge of the view, sinking below the edge by ~60 % of the world
    const el = 0.75 - 0.95 * evo, az = 0.35 * evo;
    (su.uSunDir.value as Vector3).set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    const mel = -0.2 + 1.1 * smooth01(0.55, 1, evo);
    (su.uMoonDir.value as Vector3).set(0.55 * Math.cos(mel), Math.sin(mel), 0.83 * Math.cos(mel)).normalize();
    // birds: ink at dusk -> pale moonlit silver at night (so they still read)
    const col = bu.uColor.value as Color;
    col.setRGB(0.012 + 0.26 * night, 0.01 + 0.29 * night, 0.022 + 0.38 * night);
    bu.uAlpha.value = 0.95 - 0.2 * night;
    bu.uTrail.value = 1.0 + 3.0 * evo + 3.0 * (1 - this.e) + 2.0 * Math.max(0, -b.velocity);
    bu.uTrailA.value = 0.14 + 0.12 * evo + 0.1 * this.jitter;
    bu.uFlap.value = 9 + 4 * Math.min(1, Math.abs(b.velocity) * 2) + 6 * this.jitter;
    bu.uTime.value = t;
    (hu.uColor.value as Color).copy(col).multiplyScalar(0.6);
    hu.uAlpha.value = 0.95 * this.hawkOn;
    hu.uTime.value = t;
    this.hawk.mesh.visible = this.birds.mesh.visible && this.hawkOn > 0.02;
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
    this.hawk.mat.uniforms.uVis.value = v;
    if (!on) this.hawk.mesh.visible = false;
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
    this.hawk.mesh.removeFromParent();
    this.hawk.geo.dispose();
    this.hawk.mat.dispose();
    this.gpu?.dispose();
    this.gpu = null;
  }
}

export function createWorld(): World {
  return new MurmurationWorld();
}
