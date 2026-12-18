/**
 * World 1: Breathing Crystal. Lennard-Jones atoms overhead; breath sets the temperature.
 * Notes (parameters, harness results, cost) are in NOTES.md in this folder.
 *
 * Files: params.ts (constants + breath->temperature controller), sim-cpu.ts (CPU reference
 * and no-WebGPU fallback), gpu.ts (WebGPU kernels), q6.ts (bond-order maths shared by both),
 * analysis.ts (cluster analysis + sound logic), visuals.ts (atoms, bonds, lance, nebula,
 * palette movements). Harness: tools/crystal-check.ts.
 *
 * Inputs: breath (slow T arc + per-breath surface melt), the free controller as a
 * heat lance (trigger) / cold finger (grip) where its ray passes the cluster, a flick
 * of the controller = shockwave, belly jitter = quick surface sparkle + twinkle.
 */
import { type Color, InterleavedBuffer } from '@iwsdk/core';
import type { AudioMapping, SonicEvent } from '../../audio/types.js';
import type { BreathFrame } from '../../breath/types.js';
import type { ControllerState, HandsState, World, WorldContext, WorldStats } from '../world.js';
import mapping from '../../audio/mappings/crystal.json';
import { CENTER_Y, SEED, SIGMA_M, SIM, TEMP, TempController } from './params.js';
import { CrystalCPU, initGas, placeSeed } from './sim-cpu.js';
import { CrystalGPU, type GpuStepParams } from './gpu.js';
import { Analyzer, SoundLogic } from './analysis.js';
import { CrystalVisuals, Palette } from './visuals.js';

const N_GPU = 2048;
const N_CPU = 384;
const SUB_DEFAULT = 8;
const SUB_MIN = 4;
const GAIN = 0.13; // 0.22 blew the dense core out to white

class CrystalWorld implements World {
  readonly id = 'crystal';
  readonly title = 'Breathing Crystal';
  readonly mapping = mapping as unknown as AudioMapping;

  private ctx!: WorldContext;
  private n = 0;
  private gpu: CrystalGPU | null = null;
  private cpu: CrystalCPU | null = null;
  private render!: Float32Array;
  private attr!: InterleavedBuffer;
  private vis!: CrystalVisuals;
  private readonly pal = new Palette();
  private readonly temp = new TempController();
  private analyzer!: Analyzer;
  private readonly sound = new SoundLogic();
  private rnd!: () => number;
  private seen = 0;
  private latestView: Float32Array | null = null;
  private snapAge = 99;
  private snapSeen = 0;
  private snapX = 0; private snapY = 0; private snapZ = 0;
  private rot = 0;
  private sub = SUB_DEFAULT;
  private busyFrames = 0;
  private frames = 0;
  private adaptT = 0;
  private analyseT = 0;
  private energy = 0;
  private cpuMs = 0;
  private visibility = 0;
  private ease = 0.5;
  private wave = 0;
  private lastPhase = '';
  // controller / fast layer
  private readonly sp: GpuStepParams = { tBase: 1, heat: 0, substeps: 1, jitter: 0, lx: 0, ly: 0, lz: 1000, lr: 3.5, lanceHeat: 0, lanceCool: 0, kick: 0, seedR: SEED.r, seedT: SEED.t };
  private aim = 0; // 0..1 smoothed "ray passes the cluster"
  private lx = 0; private ly = 0; private lz = 0;
  private wasPinch = false;
  private wasSqueeze = false;
  private kickCool = 0;
  private shimmer = 0;
  private shimmerCool = 0;
  private wasJitter = false;
  private readonly ev: SonicEvent = { type: '', intensity: 0, position: { x: 0, y: 0, z: 0 }, degree: 0 };
  private readonly emit = (e: SonicEvent) => this.ctx.audio.emit(e);

  async init(ctx: WorldContext): Promise<void> {
    this.ctx = ctx;
    this.rnd = ctx.rng(2024);
    const q = Math.min(Math.max(ctx.quality, 0.5), 1);
    this.n = ctx.gpu ? Math.round((N_GPU * q) / 64) * 64 : N_CPU;
    const pos = new Float32Array(this.n * 4), vel = new Float32Array(this.n * 4);
    initGas(pos, vel, this.n, SIM.wallR - 2, TEMP.start, this.rnd);
    placeSeed(pos, vel, Math.min(SEED.n, this.n >> 3));

    if (ctx.gpu) {
      try {
        const g = new CrystalGPU(ctx.gpu, this.n, pos, vel);
        await g.compile();
        this.gpu = g;
      } catch (err) {
        console.warn('[crystal] GPU init failed, CPU fallback:', err);
        this.gpu = null;
      }
    }
    if (!this.gpu) {
      this.n = N_CPU;
      this.cpu = new CrystalCPU(this.n, this.rnd);
      initGas(this.cpu.pos, this.cpu.vel, this.n, SIM.wallR - 2, TEMP.start, this.rnd);
      placeSeed(this.cpu.pos, this.cpu.vel, Math.min(SEED.n, this.n >> 3));
      this.cpu.updateAvg();
      this.render = new Float32Array(this.cpu.out);
    } else {
      // readback layout: [0,n) averaged atoms, [n,2n) bond partners (-1 = none), [2n,3n) current atoms
      this.render = new Float32Array(this.n * 12);
      this.render.set(pos, 0);
      this.render.fill(-1, this.n * 4, this.n * 8);
      this.render.set(pos, this.n * 8);
    }
    this.analyzer = new Analyzer(this.n);

    this.attr = new InterleavedBuffer(this.render, 4);
    this.vis = new CrystalVisuals(this.attr, this.n, SIGMA_M, CENTER_Y);
    this.vis.setVisible(false);
    this.vis.setFrame(this.render);
    ctx.scene.add(this.vis.dome, this.vis.halo, this.vis.cluster, this.vis.lance);
    this.pal.update(0);
  }

  /** Free controller -> lance spot (reduced units) + flick kick + sounds. */
  private controller(dt: number, h: HandsState): void {
    const sp = this.sp;
    const c: ControllerState | null = h.right.present ? h.right : h.left.present ? h.left : null;
    let aimT = 0;
    sp.lanceHeat = 0; sp.lanceCool = 0; sp.kick = 0; sp.lr = 3.5;
    if (c) {
      // closest point of the ray to the cluster centre
      const cx = -c.x, cy = CENTER_Y - c.y, cz = -c.z;
      const t = Math.max(0, cx * c.dx + cy * c.dy + cz * c.dz);
      const px = c.x + c.dx * t, py = c.y + c.dy * t - CENTER_Y, pz = c.z + c.dz * t;
      const miss = Math.hypot(px, py, pz);
      aimT = t > 0.3 ? 1 - Math.min(Math.max((miss - 0.5) / 0.5, 0), 1) : 0; // full within 0.5 m, none beyond 1 m
      let rx = px / SIGMA_M, ry = py / SIGMA_M, rz = pz / SIGMA_M;
      const rr = Math.hypot(rx, ry, rz), lim = SIM.wallR - 2;
      if (rr > lim) { rx *= lim / rr; ry *= lim / rr; rz *= lim / rr; }
      const k = Math.min(dt * 12, 1);
      this.lx += (rx - this.lx) * k; this.ly += (ry - this.ly) * k; this.lz += (rz - this.lz) * k;
      const pinch = c.pinch > 0.2 ? c.pinch : 0;
      const squeeze = c.squeeze > 0.2 ? c.squeeze : 0;
      sp.lanceHeat = this.aim * (0.06 + 0.9 * pinch);
      sp.lanceCool = this.aim * 0.85 * squeeze;
      const pos = this.ev.position!;
      pos.x = this.lx * SIGMA_M; pos.y = CENTER_Y + this.ly * SIGMA_M; pos.z = this.lz * SIGMA_M;
      if (pinch > 0 && !this.wasPinch && this.aim > 0.3) this.fire('lance', 0.4 + 0.5 * pinch, 3);
      if (squeeze > 0 && !this.wasSqueeze && this.aim > 0.3) this.fire('freeze', 0.5 + 0.4 * squeeze, 0);
      this.wasPinch = pinch > 0; this.wasSqueeze = squeeze > 0;
      // flick: shockwave from the lance spot
      const speed = Math.hypot(c.vx, c.vy, c.vz);
      this.kickCool -= dt;
      if (speed > 0.9 && this.kickCool <= 0 && this.aim > 0.2) {
        this.kickCool = 0.8;
        const total = Math.min((speed - 0.9) * 2.5, 2.5) * this.aim; // σ/τ
        sp.kick = total / Math.max(this.sub, 1);
        sp.lr = 6;
        this.fire('shock', Math.min(0.3 + (speed - 0.9) * 0.5, 1), 1);
      }
    }
    this.aim += (aimT - this.aim) * Math.min(dt * 4, 1);
    // the cluster group rotates slowly: lance spot into the rotating (simulation) frame
    const cr = Math.cos(this.rot), sr = Math.sin(this.rot);
    sp.lx = cr * this.lx - sr * this.lz; sp.ly = this.ly; sp.lz = c ? sr * this.lx + cr * this.lz : 1000;
    // lance cursor
    const l = this.vis.lance;
    l.visible = this.visibility > 0.002 && this.aim > 0.02;
    const bs = 1 + 0.32 * (this.ease - 0.5);
    l.position.set(this.lx * SIGMA_M * bs, CENTER_Y + this.ly * SIGMA_M * bs, this.lz * SIGMA_M * bs);
    const lm = this.vis.lanceMat.uniforms;
    const heatish = 0.06 + sp.lanceHeat - sp.lanceCool;
    (lm.uColor.value as Color).setRGB(
      heatish >= 0 ? 1.0 : 0.45, heatish >= 0 ? 0.5 : 0.8, heatish >= 0 ? 0.22 : 1.0);
    lm.uGain.value = GAIN * this.visibility * this.aim * (0.5 + 1.2 * Math.abs(heatish)) * 1.4;
    const lu = this.vis.atomMat.uniforms.uLance.value as number[];
    lu[0] = sp.lx; lu[1] = sp.ly; lu[2] = sp.lz; lu[3] = c ? Math.max(-1, Math.min(1, heatish * 1.2)) * this.aim : 0;

    // belly jitter: quick sparkle (heat on the surface) + twinkle, decays in ~1-2 s
    const j = Math.min(Math.max(h.bellyJitter, 0), 1);
    this.shimmer = Math.max(j, this.shimmer - dt * 0.7);
    sp.jitter = 0.3 * this.shimmer;
    this.shimmerCool -= dt;
    const on = j > 0.35;
    if (on && !this.wasJitter && this.shimmerCool <= 0) {
      this.shimmerCool = 2;
      const pos = this.ev.position!;
      pos.x = 0; pos.y = CENTER_Y; pos.z = 0;
      this.fire('shimmer', 0.3 + 0.6 * j, 5 + Math.floor(this.rnd() * 3));
    }
    this.wasJitter = on;
  }

  private fire(type: string, intensity: number, degree: number): void {
    this.ev.type = type; this.ev.intensity = intensity; this.ev.degree = degree;
    this.ctx.audio.emit(this.ev);
  }

  update(dt: number, t: number, b: BreathFrame, h: HandsState, simScale: number): void {
    if (!this.vis) return;
    const t0 = performance.now();
    this.temp.update(dt, b);
    this.controller(dt, h);
    const sp = this.sp;
    sp.tBase = this.temp.tBase; sp.heat = this.temp.heat;
    // seed crystal held cold for the first minute, then released (radius shrinks to 0)
    const sf = Math.min(Math.max((SEED.end + SEED.fade - t) / SEED.fade, 0), 1);
    sp.seedR = SEED.r * sf; sp.seedT = SEED.t;
    sp.substeps = Math.max(1, Math.round(this.sub * simScale));

    if (this.gpu) {
      this.frames++;
      if (simScale > 0 && !this.gpu.advance(sp)) this.busyFrames++;
      const ring = this.gpu.ring;
      if (ring.version !== this.seen) {
        this.seen = ring.version;
        this.latestView ??= new Float32Array(ring.latest);
        this.render.set(this.latestView);
        this.attr.needsUpdate = true;
        this.vis.setFrame(this.render);
      }
      // Adaptive substeps: back off when the GPU can't keep up.
      this.adaptT += dt;
      if (this.adaptT > 2) {
        const busy = this.busyFrames / Math.max(this.frames, 1);
        const rt = ring.lastMs; // submit -> mapped round trip
        if (busy > 0.2 || rt > 5) this.sub = Math.max(SUB_MIN, this.sub - 1); // budget ≈ 4 ms
        else if (busy < 0.03 && rt < 3.5 && this.sub < SUB_DEFAULT) this.sub++;
        this.adaptT = 0; this.busyFrames = 0; this.frames = 0;
      }
    } else if (this.cpu && simScale > 0) {
      const steps = Math.max(1, Math.round(3 * simScale));
      const kick = sp.kick;
      sp.kick = (kick * sp.substeps) / steps;
      for (let s = 0; s < steps; s++) this.cpu.step(sp);
      sp.kick = kick;
      this.cpu.updateAvg();
      this.render.set(this.cpu.out);
      this.attr.needsUpdate = true;
      this.vis.setFrame(this.render);
    }

    this.analyseT += dt;
    if (this.analyseT >= 0.5) {
      this.analyseT = 0;
      if (this.cpu) {
        this.cpu.computeOrder();
        this.render.set(this.cpu.out);
      }
      const st = this.analyzer.analyse(this.render, this.n, this.rnd);
      this.temp.solidFrac = st.solid / this.n;
      this.sound.tick(st, b.phase, this.n, this.render, this.rnd, this.emit);
      if (this.sound.snaps !== this.snapSeen) {
        this.snapSeen = this.sound.snaps;
        this.snapAge = 0; this.snapX = st.cx; this.snapY = st.cy; this.snapZ = st.cz;
      }
      this.energy = Math.min(Math.max((st.kinT - 0.3) / 1.0, 0), 1) * 0.6 + Math.min((st.hot / this.n) * 2, 0.4);
    }

    const tEff = this.temp.tBase + 0.6 * this.temp.heat + sp.lanceHeat * 0.3;
    this.ctx.audio.setDrone(Math.min(Math.max((tEff - TEMP.floor) / 0.9, 0), 1), Math.min(this.energy + this.shimmer * 0.3, 1));
    // zero-lag breath layer: eased level + exhale wave (0 = off, runs 0 -> 1 over the exhale)
    const lv = Math.min(Math.max(b.level, 0), 1);
    this.ease = lv * lv * (3 - 2 * lv);
    if (b.phase === 'exhale' && this.lastPhase !== 'exhale') this.wave = 0.001; // new exhale: new wave
    this.lastPhase = b.phase;
    if (b.phase === 'exhale') this.wave = Math.max(this.wave, Math.min(Math.max(b.phaseProgress, 0.001), 1));
    else if (this.wave > 0) { this.wave += dt * 0.25; if (this.wave >= 1) this.wave = 0; }
    this.pal.update(t);
    this.snapAge += dt;
    this.rot = t * 0.012;
    this.vis.apply(this.pal, t, this.ease, this.wave, GAIN * this.visibility, this.shimmer, this.snapAge, this.snapX, this.snapY, this.snapZ);
    this.cpuMs = performance.now() - t0;
  }

  setVisibility(v: number): void {
    this.visibility = v;
    if (!this.vis) return;
    this.vis.setVisible(v > 0.002);
    // gains are set every frame in update() -> vis.apply(); just hide at 0
    if (v <= 0.002) this.vis.lance.visible = false;
  }

  stats(): WorldStats {
    return { particles: this.n, simMs: this.gpu?.ring.lastMs ?? 0, cpuMs: this.cpuMs };
  }

  dispose(): void {
    this.vis?.dispose();
    this.gpu?.dispose();
  }
}

export function createWorld(): World {
  return new CrystalWorld();
}
