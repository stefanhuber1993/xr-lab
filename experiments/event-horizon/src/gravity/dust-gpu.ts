/**
 * WebGPU compute engine for the dust.
 *
 * IWSDK renders with WebGL, so this owns a separate GPUDevice (as in
 * protein-dynamics). The dust are test particles: they feel the few massive
 * bodies (planets, black holes, pinch wells), collide with hand joints and
 * room planes, and get kicked by gravitational-wave shells — but not each
 * other. So every particle is independent and ONE dispatch per frame runs all
 * substeps inside the kernel, with the sources moving linearly within the frame.
 *
 * Readback: the kernel also writes a packed copy (4 × unorm16: x, y, z, heat
 * = 8 B/particle) that is copied to a MAP_READ staging buffer. Its bytes are
 * fed straight into a normalized Uint16 vertex attribute on the WebGL side.
 */
import {
  BOUNDS_MIN,
  BOUNDS_SIZE,
  HALO_RC,
  MAX_COLLIDERS,
  MAX_PLANES,
  MAX_SOURCES,
  MAX_WAVES,
  PLANE_VEC4,
  SRC_VEC4,
  UNIFORM_FLOATS,
  type FrameInputs,
} from './layout.js';

const WG = 128;

export interface DustEngine {
  readonly kind: 'webgpu' | 'cpu';
  readonly n: number;
  /** Latest packed render data, 4 u16 per particle. */
  readonly latest: Uint16Array;
  version: number;
  lastMs: number;
  upload(state: Float32Array): void;
  /** Returns false if the GPU is still busy (frame skipped). */
  step(inp: FrameInputs): boolean;
  dispose(): void;
}

const SHADER = /* wgsl */ `
struct U {
  h0: vec4u,     // n, sub, nSrc, nCol
  h1: vec4u,     // nPlane, nWave, frame, 0
  h2: vec4f,     // dt, drag, vmax, restitution
  h3: vec4f,     // heatDecay, hand0R, hand1R, 0
  hb0: vec4f,    // hand0 centre, w = hand0 collider count
  hb1: vec4f,
  home: vec4f,
  field: vec4f,  // halo v0², tether radius, tether k, 0
  src: array<vec4f, ${MAX_SOURCES * SRC_VEC4}>,
  col: array<vec4f, ${MAX_COLLIDERS}>,
  colVel: array<vec4f, ${MAX_COLLIDERS}>,
  plane: array<vec4f, ${MAX_PLANES * PLANE_VEC4}>,
  wave: array<vec4f, ${MAX_WAVES}>,
  waveP: array<vec4f, ${MAX_WAVES}>,
};

@group(0) @binding(0) var<uniform> P: U;
@group(0) @binding(1) var<storage, read_write> dust: array<vec4f>;   // 2 per particle: pos(w heat), vel(w seed)
@group(0) @binding(2) var<storage, read_write> packed: array<vec2u>;

const BMIN = vec3f(${BOUNDS_MIN.join(', ')});
const BSIZE = vec3f(${BOUNDS_SIZE.join(', ')});

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn u01(h: u32) -> f32 { return (f32(h >> 8u) + 0.5) / 16777216.0; }
fn randDir(h: u32) -> vec3f {
  let z = u01(h) * 2.0 - 1.0;
  let a = u01(pcg(h ^ 0x9e3779b9u)) * 6.2831853;
  let r = sqrt(max(0.0, 1.0 - z * z));
  return vec3f(r * cos(a), r * sin(a), z);
}

fn collide(x: ptr<function, vec3f>, v: ptr<function, vec3f>, heat: ptr<function, f32>, j: u32, t: f32) {
  let c = P.col[j];
  let cv = P.colVel[j].xyz;
  let cp = c.xyz + cv * t;
  let d = *x - cp;
  let r2 = dot(d, d);
  if (r2 < c.w * c.w) {
    let r = sqrt(max(r2, 1e-10));
    let nrm = d / r;
    *x = cp + nrm * c.w;
    var vrel = *v - cv;
    let vn = dot(vrel, nrm);
    if (vn < 0.0) { vrel -= 1.3 * vn * nrm; }
    *v = cv + vrel * 0.8;
    *heat = max(*heat, 0.55);
  }
}

@compute @workgroup_size(${WG})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.h0.x) { return; }
  var p = dust[2u * i];
  var q = dust[2u * i + 1u];
  var x = p.xyz;
  var v = q.xyz;
  var heat = p.w;
  let seed = bitcast<u32>(q.w);
  let dt = P.h2.x;
  let nSrc = P.h0.z;
  let nCol = P.h0.w;
  let nPlane = P.h1.x;
  let nWave = P.h1.y;
  let n0 = u32(P.hb0.w);

  for (var s = 0u; s < P.h0.y; s++) {
    let t = f32(s) * dt;
    // --- gravity from the few massive sources (+ capture damping near wells)
    var a = vec3f(0.0);
    for (var k = 0u; k < nSrc; k++) {
      let b = k * 4u;
      let sp = P.src[b].xyz + P.src[b + 1u].xyz * t;
      let gm = P.src[b].w;
      let soft = P.src[b + 1u].w;
      let d = sp - x;
      let r2 = dot(d, d) + soft * soft;
      let inv = inverseSqrt(r2);
      a += gm * d * (inv * inv * inv);
      let ex = P.src[b + 2u];
      if (ex.y > 0.0 && r2 < ex.z * ex.z) {
        // Damp radial motion relative to the well: dust settles into orbits around it.
        let nr = d * inv;
        let vr = v - P.src[b + 1u].xyz;
        v -= nr * dot(vr, nr) * min(1.0, ex.y * dt);
      }
    }
    let dh = P.home.xyz - x;
    let rh2 = dot(dh, dh);
    a += dh * (P.field.x / (rh2 + ${HALO_RC * HALO_RC}));
    let rh = sqrt(rh2);
    if (rh > P.field.y) { a += dh * (P.field.z * (rh - P.field.y) / rh); }
    v += a * dt;
    v *= 1.0 - P.h2.y * dt;
    let sp2 = dot(v, v);
    if (sp2 > P.h2.z * P.h2.z) { v *= P.h2.z * inverseSqrt(sp2); }
    let xo = x;
    x += v * dt;

    // --- black-hole horizons: swallow, re-emit along the spin axis as a jet
    for (var k = 0u; k < nSrc; k++) {
      let b = k * 4u;
      let hz = P.src[b + 2u].x;
      if (hz <= 0.0) { continue; }
      let sp = P.src[b].xyz + P.src[b + 1u].xyz * t;
      let d = x - sp;
      if (dot(d, d) < hz * hz) {
        let h = pcg(i * 9781u + P.h1.z * 6271u + s);
        let ax = P.src[b + 3u];
        let side = select(-1.0, 1.0, (h & 1u) == 1u);
        let jit = randDir(h);
        x = sp + ax.xyz * side * hz * 1.8 + jit * hz * 0.4;
        v = P.src[b + 1u].xyz + (ax.xyz * side + jit * 0.12) * ax.w * (0.8 + 0.18 * u01(pcg(h)));
        heat = 1.0;
        break;
      }
    }

    // --- hands: sphere colliders per joint, skipped unless inside a hand's bound
    if (nCol > 0u) {
      if (n0 > 0u && distance(x, P.hb0.xyz) < P.h3.y) {
        for (var j = 0u; j < n0; j++) { collide(&x, &v, &heat, j, t); }
      }
      if (nCol > n0 && distance(x, P.hb1.xyz) < P.h3.z) {
        for (var j = n0; j < nCol; j++) { collide(&x, &v, &heat, j, t); }
      }
    }

    // --- room planes (finite rectangles): reflect on crossing from the front
    for (var k = 0u; k < nPlane; k++) {
      let b = k * 3u;
      let c = P.plane[b];
      let nn = P.plane[b + 1u];
      let uu = P.plane[b + 2u].xyz;
      let dNew = dot(x - c.xyz, nn.xyz);
      if (dNew < 0.0 && dot(xo - c.xyz, nn.xyz) >= -0.03) {
        let rel = x - c.xyz;
        let vv = cross(nn.xyz, uu);
        if (abs(dot(rel, uu)) < c.w + 0.05 && abs(dot(rel, vv)) < nn.w + 0.05) {
          x -= (1.0 + 0.01) * dNew * nn.xyz;
          let vn = dot(v, nn.xyz);
          if (vn < 0.0) { v -= (1.0 + P.h2.w) * vn * nn.xyz; }
          heat = 1.0;
        }
      }
    }

    // --- gravitational-wave shells: a travelling radial kick
    for (var k = 0u; k < nWave; k++) {
      let w = P.wave[k];
      let wp = P.waveP[k];
      let d = x - w.xyz;
      let r = length(d) + 1e-4;
      let R = wp.y * (w.w + t);
      let z = (r - R) / wp.z;
      if (abs(z) < 3.0) {
        let g = exp(-z * z) * sin(z * 3.14159);
        v += (d / r) * wp.x * g * dt / max(r, 0.15);
        heat = max(heat, 0.8 * exp(-z * z));
      }
    }
  }

  heat *= exp(-P.h3.x * dt * f32(P.h0.y));

  // --- escaped the packing box: respawn on the home shell
  let rel = (x - BMIN) / BSIZE;
  if (any(rel < vec3f(0.0)) || any(rel > vec3f(1.0)) || any(x != x)) {
    let h = pcg(i * 7919u + P.h1.z * 104729u);
    x = P.home.xyz + randDir(h) * P.home.w;
    v = vec3f(0.0);
    heat = 0.0;
  }

  dust[2u * i] = vec4f(x, heat);
  dust[2u * i + 1u] = vec4f(v, q.w);
  let r01 = clamp((x - BMIN) / BSIZE, vec3f(0.0), vec3f(1.0));
  // Brightness channel: impact heat, or speed (fast inner-disk dust glows hot).
  let glow = max(heat, smoothstep(0.22, 0.75, length(v)) * 0.75);
  packed[i] = vec2u(pack2x16unorm(r01.xy), pack2x16unorm(vec2f(r01.z, clamp(glow, 0.0, 1.0))));
}
`;

export async function requestComputeDevice(): Promise<GPUDevice | null> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) return null;
  try {
    // Some headless/emulated browsers never settle this promise: give up after 3 s.
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 3000));
    const adapter = await Promise.race([navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), timeout]);
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    device.lost.then((info) => console.warn('[gravity] WebGPU device lost:', info.message));
    return device;
  } catch (err) {
    console.warn('[gravity] WebGPU unavailable:', err);
    return null;
  }
}

const STAGING = 2;

export class GpuDustEngine implements DustEngine {
  readonly kind = 'webgpu' as const;
  readonly latest: Uint16Array;
  version = 0;
  lastMs = 0;

  private readonly dust: GPUBuffer;
  private readonly packed: GPUBuffer;
  private readonly uniform: GPUBuffer;
  private readonly pipeline: GPUComputePipeline;
  private readonly bindGroup: GPUBindGroup;
  private readonly staging: GPUBuffer[] = [];
  private readonly busy: boolean[] = [];
  private readonly packedBytes: number;
  private disposed = false;

  constructor(private readonly device: GPUDevice, readonly n: number) {
    this.packedBytes = n * 8;
    this.latest = new Uint16Array(n * 4);
    this.dust = device.createBuffer({ size: n * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.packed = device.createBuffer({ size: this.packedBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.uniform = device.createBuffer({ size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    for (let s = 0; s < STAGING; s++) {
      this.staging.push(device.createBuffer({ size: this.packedBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
      this.busy.push(false);
    }
    const module = device.createShaderModule({ code: SHADER });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) if (m.type === 'error') console.error('[gravity] WGSL', m.lineNum, m.message);
    });
    this.pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    this.bindGroup = device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: { buffer: this.dust } },
        { binding: 2, resource: { buffer: this.packed } },
      ],
    });
  }

  upload(state: Float32Array): void {
    this.device.queue.writeBuffer(this.dust, 0, state.buffer, state.byteOffset, this.n * 32);
  }

  step(inp: FrameInputs): boolean {
    if (this.disposed) return false;
    const slot = this.busy.indexOf(false);
    if (slot < 0) return false;
    this.device.queue.writeBuffer(this.uniform, 0, inp.f.buffer, 0, UNIFORM_FLOATS * 4);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(Math.ceil(this.n / WG));
    pass.end();
    const staging = this.staging[slot];
    enc.copyBufferToBuffer(this.packed, 0, staging, 0, this.packedBytes);
    this.device.queue.submit([enc.finish()]);
    this.busy[slot] = true;
    const t0 = performance.now();
    staging.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.disposed) return;
        this.latest.set(new Uint16Array(staging.getMappedRange()));
        staging.unmap();
        this.busy[slot] = false;
        this.lastMs = performance.now() - t0;
        this.version++;
      },
      () => {
        this.busy[slot] = false;
      },
    );
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.dust.destroy();
    this.packed.destroy();
    this.uniform.destroy();
    for (const s of this.staging) s.destroy();
  }
}
