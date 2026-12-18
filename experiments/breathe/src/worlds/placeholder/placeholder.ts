/**
 * Placeholder world (Phase B): a sphere of glowing points overhead that
 * breathes with you. Exercises the whole spine: WebGPU compute -> double-
 * buffered readback -> Points, sonic events, fades. CPU fallback if no WebGPU.
 * Also used as the calibration visual.
 */
import {
  AdditiveBlending, BufferGeometry, Color, InterleavedBuffer, InterleavedBufferAttribute, Points, ShaderMaterial,
} from '@iwsdk/core';
import type { AudioMapping } from '../../audio/types.js';
import type { BreathFrame } from '../../breath/types.js';
import { WGSL_COMMON } from '../../gpu/device.js';
import { ReadbackRing } from '../../gpu/readback.js';
import type { HandsState, World, WorldContext, WorldStats } from '../world.js';
import mapping from '../../audio/mappings/placeholder.json';

const N = 4096;
const WG = 64;
const CENTER_Y = 2.2;

const SHADER = /* wgsl */ `
${WGSL_COMMON}
struct U { dt: f32, t: f32, radius: f32, k: f32, damp: f32, noise: f32, n: u32, seed: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(3) var<storage, read> home: array<vec4f>;

@compute @workgroup_size(${WG})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let h = home[i];
  let wob = 1.0 + 0.06 * sin(u.t * 0.7 + h.w * 6.2831);
  let goal = vec3f(0.0, ${CENTER_Y}, 0.0) + h.xyz * u.radius * wob;
  var p = pos[i].xyz;
  var v = vel[i].xyz;
  var r = pcg(i ^ pcg(bitcast<u32>(u.t * 1000.0) + u.seed));
  let xi = vec3f(u01(r) - 0.5, u01(pcg(r)) - 0.5, u01(pcg(pcg(r))) - 0.5);
  let a = u.k * (goal - p) - u.damp * v + u.noise * xi;
  v += a * u.dt;
  p += v * u.dt;
  pos[i] = vec4f(p, length(v));
  vel[i] = vec4f(v, 0.0);
}
`;

export class PlaceholderWorld implements World {
  readonly id: string;
  readonly mapping: AudioMapping;
  private ctx!: WorldContext;
  private points!: Points;
  private mat!: ShaderMaterial;
  private geo!: BufferGeometry;
  private posArr = new Float32Array(N * 4);
  private velArr = new Float32Array(N * 4);
  private homeArr = new Float32Array(N * 4);
  // GPU
  private device: GPUDevice | null = null;
  private pipe!: GPUComputePipeline;
  private bind!: GPUBindGroup;
  private ubuf!: GPUBuffer;
  private pbuf!: GPUBuffer;
  private readonly uData = new ArrayBuffer(32);
  private readonly uF = new Float32Array(this.uData);
  private readonly uU = new Uint32Array(this.uData);
  private ring: ReadbackRing | null = null;
  private seenVersion = 0;
  private attr!: InterleavedBuffer;
  private cpuMs = 0;
  private lastPhase = '';

  /**
   * Phase B stand-in for every world slot: same sphere, its own hue, and the
   * slot's key/scale on the placeholder's instruments.
   */
  constructor(readonly title = 'Breathing sphere', private readonly hue = 0.08, id = 'placeholder', key?: { key: string; scale: string }) {
    this.id = id;
    this.mapping = { ...(mapping as unknown as AudioMapping), id, ...(key ?? {}) };
  }

  async init(ctx: WorldContext): Promise<void> {
    this.ctx = ctx;
    const rnd = ctx.rng(7);
    for (let i = 0; i < N; i++) {
      // Fibonacci sphere + jitter: even coverage.
      const y = 1 - (2 * (i + 0.5)) / N;
      const r = Math.sqrt(1 - y * y);
      const th = i * 2.399963 + rnd() * 0.05;
      const s = 0.85 + 0.15 * rnd();
      this.homeArr.set([Math.cos(th) * r * s, y * s, Math.sin(th) * r * s, rnd()], i * 4);
      this.posArr.set([this.homeArr[i * 4] * 0.5, CENTER_Y + this.homeArr[i * 4 + 1] * 0.5, this.homeArr[i * 4 + 2] * 0.5, 0], i * 4);
    }
    this.geo = new BufferGeometry();
    this.attr = new InterleavedBuffer(this.posArr, 4);
    this.geo.setAttribute('position', new InterleavedBufferAttribute(this.attr, 3, 0));
    this.geo.setAttribute('aSpeed', new InterleavedBufferAttribute(this.attr, 1, 3));
    this.mat = new ShaderMaterial({
      uniforms: {
        uColor: { value: new Color().setHSL(this.hue, 0.7, 0.6) },
        uVis: { value: 0 },
        uLevel: { value: 0.5 },
        uScale: { value: 700 },
      },
      vertexShader: /* glsl */ `
        attribute float aSpeed;
        uniform float uScale; uniform float uLevel;
        varying float vGlow;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = uScale * 0.018 / -mv.z;
          vGlow = 0.55 + 0.45 * uLevel + min(aSpeed * 2.0, 0.6);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uVis;
        varying float vGlow;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(uColor * vGlow * a * a * uVis * 0.5, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    this.points = new Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    ctx.scene.add(this.points);

    const device = ctx.gpu;
    if (device) {
      this.device = device;
      const mk = (data: Float32Array) => {
        const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
        device.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer>);
        return b;
      };
      this.pbuf = mk(this.posArr);
      const vbuf = mk(this.velArr);
      const hbuf = mk(this.homeArr);
      this.ubuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const module = device.createShaderModule({ code: SHADER });
      this.pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
      this.bind = device.createBindGroup({
        layout: this.pipe.getBindGroupLayout(0),
        entries: [this.ubuf, this.pbuf, vbuf, hbuf].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
      this.ring = new ReadbackRing(device, N * 16);
    }
  }

  update(dt: number, t: number, b: BreathFrame, _h: HandsState, simScale: number): void {
    const t0 = performance.now();
    const radius = 0.45 + 0.55 * b.level;
    const k = 3.0, damp = 2.2, noise = 0.25 * (0.4 + b.level);
    if (this.device && this.ring) {
      if (this.ring.free && simScale > 0) {
        const f = this.uF, u = this.uU;
        f[0] = dt; f[1] = t; f[2] = radius; f[3] = k; f[4] = damp; f[5] = noise; u[6] = N; u[7] = 1234;
        this.device.queue.writeBuffer(this.ubuf, 0, this.uData);
        const enc = this.device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(this.pipe);
        pass.setBindGroup(0, this.bind);
        pass.dispatchWorkgroups(Math.ceil(N / WG));
        pass.end();
        this.ring.encode(enc, this.pbuf);
        this.device.queue.submit([enc.finish()]);
        this.ring.begin();
      }
      if (this.ring.version !== this.seenVersion) {
        this.seenVersion = this.ring.version;
        this.posArr.set(new Float32Array(this.ring.latest));
        this.attr.needsUpdate = true;
      }
    } else {
      this.cpuStep(dt, t, radius, k, damp, noise);
      this.attr.needsUpdate = true;
    }
    this.mat.uniforms.uLevel.value = b.level;

    // Sound: a bell at the top of each breath, a low pad at the bottom.
    if (b.phase !== this.lastPhase) {
      const top = { x: 0, y: CENTER_Y + radius, z: 0 };
      if (b.phase === 'exhale') this.ctx.audio.emit({ type: 'peak', intensity: 0.6 + 0.4 * Math.min(b.depth / 10, 1), position: top, degree: 2 + Math.floor(t / 20) % 3 });
      if (b.phase === 'inhale') this.ctx.audio.emit({ type: 'trough', intensity: 0.7, degree: 0 });
      this.lastPhase = b.phase;
    }
    this.ctx.audio.setDrone(b.level, 0.5);
    this.cpuMs = performance.now() - t0;
  }

  private cpuStep(dt: number, t: number, radius: number, k: number, damp: number, noise: number): void {
    const p = this.posArr, v = this.velArr, h = this.homeArr;
    for (let i = 0; i < N; i++) {
      const o = i * 4;
      const wob = 1 + 0.06 * Math.sin(t * 0.7 + h[o + 3] * 6.2831);
      const tx = h[o] * radius * wob, ty = CENTER_Y + h[o + 1] * radius * wob, tz = h[o + 2] * radius * wob;
      for (let c = 0; c < 3; c++) {
        const tc = c === 0 ? tx : c === 1 ? ty : tz;
        v[o + c] += (k * (tc - p[o + c]) - damp * v[o + c] + noise * (Math.random() - 0.5)) * dt;
        p[o + c] += v[o + c] * dt;
      }
      p[o + 3] = Math.hypot(v[o], v[o + 1], v[o + 2]);
    }
  }

  setVisibility(v: number): void {
    this.mat.uniforms.uVis.value = v;
    this.points.visible = v > 0.002;
  }

  stats(): WorldStats {
    return { particles: N, simMs: this.ring?.lastMs ?? 0, cpuMs: this.cpuMs };
  }

  dispose(): void {
    this.points.removeFromParent();
    this.geo.dispose();
    this.mat.dispose();
    this.ring?.dispose();
  }
}
