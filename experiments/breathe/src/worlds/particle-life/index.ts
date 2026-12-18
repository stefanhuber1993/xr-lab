/**
 * World 3: Particle Life Garden ("bioluminescent deep sea / dark-field microscope").
 * Five species with a seeded, slowly drifting attraction matrix; inhale
 * strengthens the forces and lowers friction (creatures form), exhale loosens
 * them. WebGPU compute (gpu.ts) with a never-stalling readback; CPU fallback
 * (sim-cpu.ts) at small N. The free controller is a pipette: trigger draws
 * particles to the ray point, a flick makes a current. Belly jitter sends a
 * ripple through the garden. Four slow "movements" (look.ts) recolour it.
 */
import { InterleavedBuffer } from '@iwsdk/core';
import type { AudioMapping } from '../../audio/types.js';
import type { BreathFrame } from '../../breath/types.js';
import { ReadbackRing } from '../../gpu/readback.js';
import type { ControllerState, HandsState, World, WorldContext, WorldStats } from '../world.js';
import mapping from '../../audio/mappings/particle-life.json';
import { CreatureTracker } from './creatures.js';
import { ParticleLifeGpu } from './gpu.js';
import { lookAt, newLook } from './look.js';
import {
  breathParams, CENTER_Y, HALF, makeMatrix, MATRIX_SEEDS, matrixAt, N_CPU, N_GPU, newStepParams, radiusFor, SPECIES, SPEED_PACK,
} from './params.js';
import { GardenView, MAX_MEMBRANES, type FrameInput } from './render.js';
import { CpuSim } from './sim-cpu.js';

const ANALYSE_EVERY = 0.5;
const MAX_DT = 1 / 30;
const BLOB_MAX = 64;

class ParticleLifeWorld implements World {
  readonly id = 'particle-life';
  readonly title = 'Particle Life Garden';
  readonly mapping = mapping as unknown as AudioMapping;

  private ctx!: WorldContext;
  private n = 0;
  private radius = 1;
  private view!: GardenView;
  private packed!: Uint16Array;
  private attr!: InterleavedBuffer;
  private gpu: ParticleLifeGpu | null = null;
  private ring: ReadbackRing | null = null;
  private latest: Uint16Array | null = null;
  private seen = 0;
  private cpu: CpuSim | null = null;
  private cpuRnd!: () => number;
  private cpuAcc = 0;
  private mats: Float32Array[] = [];
  private readonly matNow = new Float32Array(SPECIES * SPECIES);
  private readonly params = newStepParams();
  private readonly tracker = new CreatureTracker(1);
  private readonly look = newLook();
  private readonly frame: FrameInput = {
    t: 0, level: 0.5, flow: 0, shimmer: 0, cursorX: 0, cursorY: CENTER_Y, cursorZ: 0, cursorGlow: 0,
    breath: 0.5, scale: 1, lum: 1, waveR: 0, waveA: 0, flowT: 0,
  };
  private hold = 0;
  private analyseAt = 0;
  private energy = 0;
  private cluster = 0;
  private cpuMs = 0;
  private readonly evPos = { x: 0, y: 0, z: 0 };
  // Membranes: target state per slot from the tracker, smoothed per frame.
  private readonly blobs = new Float32Array(BLOB_MAX * 7);
  private readonly slotId = new Int32Array(MAX_MEMBRANES).fill(-1);
  private readonly slotTarget = new Float32Array(MAX_MEMBRANES * 5); // x y z rad alphaTarget
  // Interaction state.
  private curStr = 0;
  private readonly curDir = new Float32Array(3);
  private flickCool = 0;
  private pinchWas = false;
  private feedAt = 0;
  private feedDeg = 0;
  private ripR = 0;
  private ripA = 0;
  private ripCool = 0;
  private shimmer = 0;
  private lastPhase = '';

  async init(ctx: WorldContext): Promise<void> {
    this.ctx = ctx;
    this.mats = MATRIX_SEEDS.map((s) => makeMatrix(ctx.rng(s)));
    const q = Math.min(1, Math.max(0.4, ctx.quality));
    this.n = ctx.gpu ? Math.max(1024, Math.round((N_GPU * q) / 64) * 64) : N_CPU;
    this.radius = radiusFor(this.n);
    const rnd = ctx.rng(1003);

    if (ctx.gpu) {
      const init = new CpuSim(this.n, this.radius, rnd);
      const g = new ParticleLifeGpu(ctx.gpu, this.n, init.pos);
      try {
        await g.compile();
        this.gpu = g;
        this.ring = new ReadbackRing(ctx.gpu, g.packedBytes);
        this.latest = new Uint16Array(this.ring.latest);
        this.packed = new Uint16Array(this.n * 4);
        packInitial(init.pos, this.packed, this.n);
      } catch (err) {
        console.warn('[particle-life] WebGPU setup failed, CPU fallback:', err);
        g.dispose();
        this.gpu = null;
      }
    }
    if (!this.gpu) {
      this.n = N_CPU;
      this.radius = radiusFor(N_CPU);
      this.cpu = new CpuSim(this.n, this.radius, rnd);
      this.cpuRnd = ctx.rng(2003);
      this.packed = new Uint16Array(this.n * 4);
      packInitial(this.cpu.pos, this.packed, this.n);
    }

    this.attr = new InterleavedBuffer(this.packed, 4);
    this.view = new GardenView(this.attr, this.n, ctx.rng(4242));
    ctx.scene.add(this.view.group);
  }

  update(dt: number, t: number, b: BreathFrame, h: HandsState, simScale: number): void {
    const t0 = performance.now();
    const step = Math.min(dt, MAX_DT);
    const p = this.params;
    const f = this.frame;
    // Direct, zero-lag breath layer (eased level): scale, luminance, exhale wave.
    const lv = Math.min(1, Math.max(0, b.level));
    const e = lv * lv * (3 - 2 * lv);
    // The sim's wall also breathes (+-12 %), so the slow layer agrees with the fast one.
    breathParams(b.level, step, this.radius * (0.88 + 0.24 * e), p);
    matrixAt(this.mats, t, this.matNow);
    lookAt(t, this.look);

    this.input(dt, t, h);
    this.fastLayer(dt, h);

    if (this.gpu && this.ring && this.ctx.gpu) {
      if (simScale > 0.05) {
        // One substep per frame normally; every other frame while fading out.
        const run = simScale >= 0.75 || (Math.floor(t * 72) & 1) === 0;
        if (run && this.ring.free) {
          const enc = this.ctx.gpu.createCommandEncoder();
          this.gpu.encode(enc, p, this.matNow, 1);
          this.ring.encode(enc, this.gpu.packedBuf);
          this.ctx.gpu.queue.submit([enc.finish()]);
          this.ring.begin();
        }
      }
      if (this.ring.version !== this.seen) {
        this.seen = this.ring.version;
        this.packed.set(this.latest!);
        this.attr.needsUpdate = true;
      }
    } else if (this.cpu) {
      this.cpuAcc += dt * simScale;
      if (this.cpuAcc >= 1 / 36) {
        p.dt = Math.min(this.cpuAcc, MAX_DT);
        p.fric = Math.pow(p.fric, p.dt / step);
        this.cpuAcc = 0;
        this.cpu.step(p, this.matNow, this.cpuRnd);
        this.packed.set(this.cpu.packed);
        this.attr.needsUpdate = true;
      }
    }

    // Mean kinetic energy from a 1-in-16 subsample of the packed speeds.
    let ke = 0, cnt = 0;
    for (let i = 3; i < this.packed.length; i += 64) {
      const s = this.packed[i] / 65535;
      ke += s * s; cnt++;
    }
    const vrms = Math.sqrt(ke / Math.max(1, cnt)) * SPEED_PACK;
    this.energy += (Math.min(1, vrms / 0.35) - this.energy) * Math.min(1, dt * 2);

    if (t >= this.analyseAt) {
      this.analyseAt = t + ANALYSE_EVERY;
      const evs = this.tracker.analyse(this.packed, this.n, 2, this.radius);
      this.cluster += (this.tracker.clusteredFraction - this.cluster) * 0.5;
      for (const ev of evs) this.emitAt(ev.type, ev.intensity, ev.x, ev.y, ev.z, ev.species);
      this.retargetMembranes();
    }
    this.smoothMembranes(dt);

    // A soft low bell at the top of each breath, pitched by the current movement.
    if (b.phase !== this.lastPhase) {
      if (b.phase === 'exhale' && this.lastPhase === 'inhale') {
        this.ctx.audio.emit({ type: 'tide', intensity: 0.4 + 0.4 * b.level, degree: Math.floor(t / 65) % 4 * 2 });
      }
      this.lastPhase = b.phase;
    }

    const atTop = (b.phase === 'hold' && lv > 0.6) || lv > 0.93 ? 1 : 0;
    this.hold += (atTop - this.hold) * Math.min(1, dt * 1.5);
    if (b.phase === 'exhale') {
      const pp = Math.min(1, Math.max(0, b.phaseProgress));
      f.waveR = 0.15 + 2.3 * (1 - (1 - pp) * (1 - pp));
      const target = 0.85 * Math.sin(Math.PI * pp);
      f.waveA += (target - f.waveA) * Math.min(1, dt * 3);
    } else {
      f.waveA *= Math.exp(-dt / 0.8);
    }
    f.breath = e;
    f.scale = 0.76 + 0.5 * e;
    f.lum = 0.5 + 0.8 * e + 0.25 * this.hold;
    f.flowT += dt * (0.35 + 1.0 * e);
    f.t = t;
    f.level = b.level;
    f.flow = Math.max(-1, Math.min(1, b.velocity * 3));
    f.shimmer = this.shimmer;
    this.view.update(f, this.look);
    this.ctx.audio.setDrone(0.2 + 0.4 * b.level + 0.25 * this.cluster + 0.15 * this.shimmer, this.energy);
    this.cpuMs = performance.now() - t0;
  }

  /** Free controller = pipette: ray point near the garden, trigger attracts, flick = current. */
  private input(dt: number, t: number, h: HandsState): void {
    const p = this.params, f = this.frame;
    const c: ControllerState | null = h.right.present ? h.right : h.left.present ? h.left : null;
    this.flickCool -= dt;
    this.curStr *= Math.exp(-dt / 0.7);
    if (!c) {
      p.aStr = 0;
      f.cursorGlow += (0 - f.cursorGlow) * Math.min(1, dt * 3);
    } else {
      // Point on the ray closest to the garden centre (at least 1.5 m out).
      const tc = Math.min(6, Math.max(1.5, (0 - c.x) * c.dx + (CENTER_Y - c.y) * c.dy + (0 - c.z) * c.dz));
      const px = c.x + c.dx * tc, py = c.y + c.dy * tc, pz = c.z + c.dz * tc;
      const k = Math.min(1, dt * 8);
      f.cursorX += (px - f.cursorX) * k; f.cursorY += (py - f.cursorY) * k; f.cursorZ += (pz - f.cursorZ) * k;
      const pinch = Math.max(c.pinch, c.squeeze);
      const held = pinch > 0.2;
      p.ax = f.cursorX; p.ay = f.cursorY; p.az = f.cursorZ;
      p.aStr = held ? 1.0 * pinch : 0.12;
      f.cursorGlow += ((held ? 0.5 + 0.5 * pinch : 0.22) - f.cursorGlow) * Math.min(1, dt * 4);
      if (held && (!this.pinchWas || t >= this.feedAt)) {
        this.feedAt = t + 1.4;
        this.emitAt('feed', this.pinchWas ? 0.35 : 0.6, f.cursorX, f.cursorY, f.cursorZ, this.feedDeg);
        this.feedDeg = (this.feedDeg + 2) % 7;
      }
      this.pinchWas = held;
      const sp = Math.hypot(c.vx, c.vy, c.vz);
      if (sp > 0.9 && this.flickCool <= 0) {
        this.flickCool = 0.6;
        this.curStr = Math.min(2.5, sp * 1.2);
        this.curDir[0] = c.vx / sp; this.curDir[1] = c.vy / sp; this.curDir[2] = c.vz / sp;
        this.emitAt('current', Math.min(1, sp / 2), f.cursorX, f.cursorY, f.cursorZ, 0);
      }
    }
    p.cx = this.curDir[0]; p.cy = this.curDir[1]; p.cz = this.curDir[2];
    p.cStr = this.curStr > 0.02 ? this.curStr : 0;
    // Membrane slot MAX_MEMBRANES = pipette ring.
    const m = this.view.membraneData, o = MAX_MEMBRANES * 6;
    m[o] = f.cursorX; m[o + 1] = f.cursorY; m[o + 2] = f.cursorZ;
    m[o + 3] = 0.12 + 0.1 * f.cursorGlow; m[o + 4] = 5; m[o + 5] = f.cursorGlow * 0.8;
  }

  /** Belly jitter: a ripple shell from the centre, twinkles and a little turbulence. */
  private fastLayer(dt: number, h: HandsState): void {
    const p = this.params;
    const j = h.bellyJitter;
    this.ripCool -= dt;
    if (j > 0.3 && this.ripCool <= 0 && this.ripA < 0.1) {
      this.ripR = 0.15;
      this.ripA = Math.min(1.2, 1.5 * j);
      this.ripCool = 2.5;
      this.emitAt('ripple', Math.min(1, j * 1.2), 0, CENTER_Y, 0, 0);
    }
    this.ripR += 0.9 * dt;
    this.ripA *= Math.exp(-dt / 1.2);
    if (this.ripR > this.radius + 0.6) this.ripA = 0;
    p.ripR = this.ripR;
    p.ripA = this.ripA > 0.02 ? this.ripA : 0;
    p.noise += 0.08 * j;
    const target = Math.min(1, Math.max(j, this.ripA / 1.2, this.curStr / 2.5));
    this.shimmer += (target - this.shimmer) * Math.min(1, dt * (target > this.shimmer ? 4 : 0.8));
  }

  private emitAt(type: string, intensity: number, x: number, y: number, z: number, degree: number): void {
    this.evPos.x = x; this.evPos.y = y; this.evPos.z = z;
    this.ctx.audio.emit({ type, intensity, position: this.evPos, degree });
  }

  /** Assign tracked creatures to membrane slots by id; vanished ones fade out. */
  private retargetMembranes(): void {
    const nb = this.tracker.copyBlobs(this.blobs, BLOB_MAX);
    const tg = this.slotTarget;
    for (let s = 0; s < MAX_MEMBRANES; s++) tg[s * 5 + 4] = 0;
    for (let k = 0; k < nb; k++) {
      const o = k * 7;
      const id = this.blobs[o + 6];
      let slot = -1;
      for (let s = 0; s < MAX_MEMBRANES; s++) if (this.slotId[s] === id) { slot = s; break; }
      if (slot < 0) {
        // A free slot: unused or fully faded.
        for (let s = 0; s < MAX_MEMBRANES; s++) {
          if (tg[s * 5 + 4] === 0 && (this.slotId[s] < 0 || this.view.membraneData[s * 6 + 5] < 0.01)) { slot = s; break; }
        }
        if (slot < 0) continue;
        this.slotId[slot] = id;
        const m = this.view.membraneData, mo = slot * 6;
        m[mo] = this.blobs[o]; m[mo + 1] = this.blobs[o + 1]; m[mo + 2] = this.blobs[o + 2];
        m[mo + 3] = this.blobs[o + 3]; m[mo + 4] = this.blobs[o + 4]; m[mo + 5] = 0;
      }
      const so = slot * 5;
      tg[so] = this.blobs[o]; tg[so + 1] = this.blobs[o + 1]; tg[so + 2] = this.blobs[o + 2];
      tg[so + 3] = this.blobs[o + 3] * 1.15;
      tg[so + 4] = Math.min(1, 0.4 + this.blobs[o + 5] * 8);
      this.view.membraneData[slot * 6 + 4] = this.blobs[o + 4];
    }
  }

  private smoothMembranes(dt: number): void {
    const m = this.view.membraneData, tg = this.slotTarget;
    const kp = Math.min(1, dt * 2.5), ka = Math.min(1, dt * 1.2);
    for (let s = 0; s < MAX_MEMBRANES; s++) {
      const o = s * 6, q = s * 5;
      if (this.slotId[s] < 0) { m[o + 5] = 0; continue; }
      m[o] += (tg[q] - m[o]) * kp;
      m[o + 1] += (tg[q + 1] - m[o + 1]) * kp;
      m[o + 2] += (tg[q + 2] - m[o + 2]) * kp;
      m[o + 3] += (tg[q + 3] - m[o + 3]) * kp;
      m[o + 5] += (tg[q + 4] - m[o + 5]) * ka;
    }
  }

  setVisibility(v: number): void {
    this.view.setVisibility(v);
  }

  stats(): WorldStats {
    return { particles: this.n, simMs: this.ring?.lastMs ?? 0, cpuMs: this.cpuMs };
  }

  dispose(): void {
    this.view.dispose();
    this.ring?.dispose();
    this.gpu?.dispose();
  }
}

function packInitial(pos: Float32Array, out: Uint16Array, n: number): void {
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    out[o] = Math.round((pos[o] / (2 * HALF) + 0.5) * 65535);
    out[o + 1] = Math.round(((pos[o + 1] - CENTER_Y) / (2 * HALF) + 0.5) * 65535);
    out[o + 2] = Math.round((pos[o + 2] / (2 * HALF) + 0.5) * 65535);
    out[o + 3] = 0;
  }
}

export function createWorld(): World {
  return new ParticleLifeWorld();
}
