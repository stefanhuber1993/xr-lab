/**
 * WebGPU compute backend for the SOP model.
 *
 * Hybrid setup: IWSDK renders with WebGL, so this engine owns a *separate*
 * GPUDevice. The two APIs cannot share buffers, so after each batch of
 * substeps the positions (16 B per bead) are copied into a MAP_READ staging
 * buffer and read back asynchronously.
 *
 * One time step = three dispatches in one compute pass (each dispatch sees
 * the previous one's writes):
 *   clear  zero the spatial-hash bucket counters
 *   bin    every bead atomically appends itself to the bucket of its cell
 *          (cell edge 2σ = the repulsion cutoff)
 *   force  per bead: 2 bonds + its fixed native-partner list + the beads in
 *          the 27 neighbouring cells; then the Brownian update
 * That is O(N) work per step, the same neighbour-list idea as LAMMPS and
 * SOP-GPU, instead of the O(N²) all-pairs sum.
 */

import {
  COLLIDER_BEAD_R,
  COLLIDER_CAP,
  COLLIDER_K,
  hashSize,
  MAX_COLLIDERS,
  LINKER_BOND,
  MAX_PINS,
  pinTargetsAfter,
  PIN_NONE,
  type SopEngine,
  type SopParams,
  type SopTopology,
} from './sop-model.js';

const WG = 64;
export const MAX_SUBSTEPS = 256;
const STEP_STRIDE = 256; // dynamic-offset alignment for the per-substep uniform
const STAGING_RING = 1; // one batch in flight: physics never queues ahead of rendering
const PARAM_BYTES = 224;
/** Beads one hash bucket can hold; a folded domain has ~3 per 2σ cell. */
const CAP = 24;

const SHADER = /* wgsl */ `
struct Params {
  n: u32, domainLen: u32, seed: u32, hashMask: u32,
  mobility: f32, noise: f32, eh: f32, el: f32,
  sigma2: f32, fenK: f32, cell: f32, repCut2: f32,
  homeForce: vec3f, funnel: f32,
  funnelW: f32, linker: f32, nCol: u32, _p2: f32,
  pinBead: vec4<i32>,
  pinTarget: array<vec4f, ${MAX_PINS}>,  // xyz at substep 0, w = spring k
  pinVel: array<vec4f, ${MAX_PINS}>,     // xyz per substep, w = force cap
};
struct Step { sub: u32, step: u32 };

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> domainR0: array<f32>;
@group(0) @binding(2) var<storage, read> posIn: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> posOut: array<vec4f>;
@group(0) @binding(4) var<uniform> S: Step;
@group(0) @binding(5) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> cellItems: array<u32>;
@group(0) @binding(7) var<storage, read> natStart: array<u32>;
@group(0) @binding(8) var<storage, read> natList: array<vec2f>; // (j, r0)
struct Capsule { a: vec4f, b: vec4f }; // a.w = radius
@group(0) @binding(9) var<uniform> COL: array<Capsule, ${MAX_COLLIDERS}>;

const CAP = ${CAP}u;

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn u01(h: u32) -> f32 { return (f32(h >> 8u) + 0.5) / 16777216.0; }
fn cellOf(x: vec3f) -> vec3i { return vec3i(floor(x / P.cell)); }
fn hashCell(c: vec3i) -> u32 {
  let h = (bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u);
  return h & P.hashMask;
}

@compute @workgroup_size(${WG})
fn clear(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x <= P.hashMask) { atomicStore(&cellCount[gid.x], 0u); }
}

@compute @workgroup_size(${WG})
fn bin(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.n) { return; }
  let h = hashCell(cellOf(posIn[i].xyz));
  let slot = atomicAdd(&cellCount[h], 1u);
  if (slot < CAP) { cellItems[h * CAP + slot] = i; }
}

@compute @workgroup_size(${WG})
fn force(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  let n = P.n;
  if (i >= n) { return; }
  let L = P.domainLen;
  let xi = posIn[i].xyz;
  let di = i / L;
  let li = i - di * L;
  var f = P.homeForce;

  // Bonds to i-1 and i+1.
  for (var s = 0; s < 2; s++) {
    let jj = i32(i) + select(-1, 1, s == 1);
    if (jj < 0 || jj >= i32(n)) { continue; }
    let j = u32(jj);
    let dj = j / L;
    var r0 = P.linker;
    if (dj == di) { r0 = domainR0[li * L + (j - dj * L)]; }
    let d = xi - posIn[j].xyz;
    let rr = max(length(d), 0.01);
    f += (-P.fenK * (rr - r0) / rr) * d;
  }

  // Native contacts: fixed partner list, LJ 12-6 + optional funnel bias.
  for (var a = natStart[i]; a < natStart[i + 1u]; a++) {
    let e = natList[a];
    let d = xi - posIn[u32(e.x)].xyz;
    let r0 = e.y;
    let r2 = max(dot(d, d), 1e-4);
    let s2 = r0 * r0 / max(r2, 4.0);
    let s6 = s2 * s2 * s2;
    var fOverR = 12.0 * P.eh / r2 * (s6 * s6 - s6);
    if (P.funnel > 0.0) {
      let rr = sqrt(r2);
      if (rr > r0) { fOverR -= P.funnel * tanh((rr - r0) / P.funnelW) / rr; }
    }
    f += fOverR * d;
  }

  // Non-native repulsion: beads in the 27 neighbouring cells.
  let c = cellOf(xi);
  var seen: array<u32, 27>;
  var nb = 0u;
  for (var ox = -1; ox <= 1; ox++) {
    for (var oy = -1; oy <= 1; oy++) {
      for (var oz = -1; oz <= 1; oz++) {
        let h = hashCell(c + vec3i(ox, oy, oz));
        var dup = false;
        for (var q = 0u; q < nb; q++) { if (seen[q] == h) { dup = true; } }
        if (dup) { continue; } // two cells hashed into one bucket
        seen[nb] = h;
        nb++;
        let cnt = min(atomicLoad(&cellCount[h]), CAP);
        for (var s = 0u; s < cnt; s++) {
          let j = cellItems[h * CAP + s];
          let dij = select(j - i, i - j, i > j);
          if (dij <= 1u) { continue; }
          let dj = j / L;
          if (dj == di && domainR0[li * L + (j - dj * L)] > 0.0) { continue; } // native pair
          let d = xi - posIn[j].xyz;
          let r2 = dot(d, d);
          if (r2 >= P.repCut2) { continue; }
          let rc = max(r2, 4.0);
          let s2 = P.sigma2 / rc;
          let s6 = s2 * s2 * s2;
          f += (6.0 * P.el / rc * s6) * d;
        }
      }
    }
  }

  // Hand colliders: push the bead out of every capsule it overlaps.
  for (var c = 0u; c < P.nCol; c++) {
    let a = COL[c].a.xyz;
    let ab = COL[c].b.xyz - a;
    let t = clamp(dot(xi - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    let d = xi - (a + t * ab);
    let dist = length(d);
    let pen = COL[c].a.w + ${COLLIDER_BEAD_R} - dist;
    if (pen > 0.0 && dist > 1e-4) { f += min(${COLLIDER_K}.0 * pen, ${COLLIDER_CAP}.0) / dist * d; }
  }

  for (var k = 0u; k < ${MAX_PINS}u; k++) {
    if (P.pinBead[k] == i32(i)) {
      let tgt = P.pinTarget[k].xyz + P.pinVel[k].xyz * f32(S.sub);
      var fp = P.pinTarget[k].w * (tgt - xi);
      let mag = length(fp);
      if (mag > P.pinVel[k].w) { fp *= P.pinVel[k].w / mag; }
      f += fp;
    }
  }

  // Box-Muller from a per-(bead, step) hash: stateless and reproducible.
  var h = pcg(i ^ pcg(S.step * 0x9E3779B9u + P.seed));
  let u1 = u01(h); h = pcg(h);
  let u2 = u01(h); h = pcg(h);
  let u3 = u01(h); h = pcg(h);
  let u4 = u01(h);
  let m1 = sqrt(-2.0 * log(u1));
  let m2 = sqrt(-2.0 * log(u3));
  let xi3 = vec3f(m1 * cos(6.2831853 * u2), m1 * sin(6.2831853 * u2), m2 * cos(6.2831853 * u4));
  let dx = clamp(P.mobility * f + P.noise * xi3, vec3f(-1.0), vec3f(1.0));
  posOut[i] = vec4f(xi + dx, 0.0);
}
`;

export async function requestComputeDevice(): Promise<GPUDevice | null> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
    return null;
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    device.lost.then((info) => console.warn('[SOP] WebGPU device lost:', info.message));
    return device;
  } catch (err) {
    console.warn('[SOP] WebGPU unavailable:', err);
    return null;
  }
}

export class GpuSopEngine implements SopEngine {
  readonly kind = 'webgpu' as const;
  readonly latest: Float32Array;
  readonly latestPinBead = new Int32Array(MAX_PINS).fill(PIN_NONE);
  readonly latestPinTarget = new Float32Array(4 * MAX_PINS);
  version = 0;
  stepCount = 0;
  /** Wall time from submit to readback of the last batch, ms. */
  lastBatchMs = 0;

  private readonly pipes: GPUComputePipeline[];
  private readonly hashBufs: GPUBuffer[];
  private readonly hashSize: number;
  private readonly hashGroups: number;
  private readonly pos: [GPUBuffer, GPUBuffer];
  private readonly tableBuf: GPUBuffer;
  private readonly paramBuf: GPUBuffer;
  private readonly colliderBuf: GPUBuffer;
  private readonly stepBuf: GPUBuffer;
  private readonly bindGroups: [GPUBindGroup, GPUBindGroup];
  private readonly staging: GPUBuffer[] = [];
  private readonly stagingBusy: boolean[] = [];
  private readonly stagingPinBead: Int32Array[] = [];
  private readonly stagingPinTarget: Float32Array[] = [];
  private readonly paramData = new ArrayBuffer(PARAM_BYTES);
  private readonly paramU32 = new Uint32Array(this.paramData);
  private readonly paramI32 = new Int32Array(this.paramData);
  private readonly paramF32 = new Float32Array(this.paramData);
  private readonly stepData = new Uint32Array((MAX_SUBSTEPS * STEP_STRIDE) / 4);
  private readonly bytes: number;
  private readonly workgroups: number;
  /** Index of the buffer that holds the current state. */
  private cur = 0;
  private disposed = false;
  private readonly seed = (Math.random() * 0xffffffff) >>> 0;

  constructor(
    private readonly device: GPUDevice,
    private readonly topo: SopTopology,
  ) {
    this.bytes = topo.n * 16;
    this.workgroups = Math.ceil(topo.n / WG);
    this.latest = new Float32Array(topo.n * 4);

    this.hashSize = hashSize(topo.n);
    this.hashGroups = Math.ceil(this.hashSize / WG);
    const module = device.createShaderModule({ code: SHADER, label: 'sop' });
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        {
          binding: 4,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 8 },
        },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    this.pipes = ['clear', 'bin', 'force'].map((entryPoint) =>
      device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint } }),
    );
    const storage = (data: ArrayBufferView, label: string) => {
      const buf = device.createBuffer({
        size: Math.max(16, Math.ceil(data.byteLength / 4) * 4),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        label,
      });
      device.queue.writeBuffer(buf, 0, data as Float32Array<ArrayBuffer>);
      return buf;
    };
    this.hashBufs = [
      device.createBuffer({ size: this.hashSize * 4, usage: GPUBufferUsage.STORAGE, label: 'sop-cell-count' }),
      device.createBuffer({ size: this.hashSize * CAP * 4, usage: GPUBufferUsage.STORAGE, label: 'sop-cell-items' }),
      storage(topo.natStart, 'sop-nat-start'),
      storage(topo.natList, 'sop-nat-list'),
    ];

    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.pos = [
      device.createBuffer({ size: this.bytes, usage, label: 'sop-pos-a' }),
      device.createBuffer({ size: this.bytes, usage, label: 'sop-pos-b' }),
    ];
    this.tableBuf = device.createBuffer({
      size: topo.domainR0.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.tableBuf, 0, topo.domainR0 as Float32Array<ArrayBuffer>);
    this.paramBuf = device.createBuffer({
      size: PARAM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.colliderBuf = device.createBuffer({
      size: MAX_COLLIDERS * 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.stepBuf = device.createBuffer({
      size: MAX_SUBSTEPS * STEP_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const group = (src: GPUBuffer, dst: GPUBuffer) =>
      device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.paramBuf } },
          { binding: 1, resource: { buffer: this.tableBuf } },
          { binding: 2, resource: { buffer: src } },
          { binding: 3, resource: { buffer: dst } },
          { binding: 4, resource: { buffer: this.stepBuf, size: 8 } },
          ...this.hashBufs.map((buffer, k) => ({ binding: 5 + k, resource: { buffer } })),
          { binding: 9, resource: { buffer: this.colliderBuf } },
        ],
      });
    this.bindGroups = [group(this.pos[0], this.pos[1]), group(this.pos[1], this.pos[0])];

    for (let k = 0; k < STAGING_RING; k++) {
      this.staging.push(
        device.createBuffer({ size: this.bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      );
      this.stagingBusy.push(false);
      this.stagingPinBead.push(new Int32Array(MAX_PINS));
      this.stagingPinTarget.push(new Float32Array(4 * MAX_PINS));
    }
    this.reset(topo.native);
  }

  reset(positions: Float32Array): void {
    this.device.queue.writeBuffer(this.pos[this.cur], 0, positions as Float32Array<ArrayBuffer>);
    this.latest.set(positions);
    this.latestPinBead.fill(PIN_NONE);
    this.version++;
  }

  private writeParams(p: SopParams): void {
    const u = this.paramU32, f = this.paramF32;
    u[0] = this.topo.n;
    u[1] = this.topo.domainLength;
    u[2] = this.seed;
    u[3] = this.hashSize - 1;
    f[4] = p.mobility;
    f[5] = Math.sqrt(2 * p.kT * p.mobility);
    f[6] = p.contactEnergy;
    f[7] = p.repulsionEnergy;
    f[8] = p.sigma * p.sigma;
    f[9] = p.fenK;
    f[10] = 2 * p.sigma; // cell edge = repulsion cutoff
    f[11] = 4 * p.sigma * p.sigma;
    f[12] = p.homeForce[0];
    f[13] = p.homeForce[1];
    f[14] = p.homeForce[2];
    f[15] = p.funnel;
    f[16] = p.funnelWidth;
    f[17] = LINKER_BOND;
    u[18] = p.colliderCount;
    if (p.colliderCount > 0) {
      this.device.queue.writeBuffer(this.colliderBuf, 0, p.colliders as Float32Array<ArrayBuffer>, 0, 8 * p.colliderCount);
    }
    this.paramI32.set(p.pinBead, 20);
    f.set(p.pinTarget, 24);
    f.set(p.pinVel, 24 + 4 * MAX_PINS);
    this.device.queue.writeBuffer(this.paramBuf, 0, this.paramData);
  }

  /** Encode `substeps` dispatches (one per time step) into one compute pass. */
  private encodeSteps(encoder: GPUCommandEncoder, substeps: number): void {
    const words = STEP_STRIDE / 4;
    for (let s = 0; s < substeps; s++) {
      this.stepData[s * words] = s;
      this.stepData[s * words + 1] = this.stepCount + s;
    }
    this.device.queue.writeBuffer(this.stepBuf, 0, this.stepData, 0, substeps * words);
    const pass = encoder.beginComputePass();
    const [clear, bin, force] = this.pipes;
    for (let s = 0; s < substeps; s++) {
      pass.setBindGroup(0, this.bindGroups[this.cur], [s * STEP_STRIDE]);
      pass.setPipeline(clear);
      pass.dispatchWorkgroups(this.hashGroups);
      pass.setPipeline(bin);
      pass.dispatchWorkgroups(this.workgroups);
      pass.setPipeline(force);
      pass.dispatchWorkgroups(this.workgroups);
      this.cur ^= 1;
    }
    pass.end();
    this.stepCount += substeps;
  }

  advance(substeps: number, p: SopParams): boolean {
    if (this.disposed) return false;
    const slot = this.stagingBusy.indexOf(false);
    if (slot < 0) return false; // GPU still working on earlier frames: throttle.
    substeps = Math.max(1, Math.min(substeps, MAX_SUBSTEPS));
    this.writeParams(p);
    const encoder = this.device.createCommandEncoder();
    this.encodeSteps(encoder, substeps);
    const staging = this.staging[slot];
    encoder.copyBufferToBuffer(this.pos[this.cur], 0, staging, 0, this.bytes);
    this.device.queue.submit([encoder.finish()]);
    this.stagingBusy[slot] = true;
    const submitted = performance.now();
    this.stagingPinBead[slot].set(p.pinBead);
    pinTargetsAfter(p, substeps, this.stagingPinTarget[slot]);
    staging.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.disposed) return;
        this.latest.set(new Float32Array(staging.getMappedRange()));
        staging.unmap();
        this.latestPinBead.set(this.stagingPinBead[slot]);
        this.latestPinTarget.set(this.stagingPinTarget[slot]);
        this.stagingBusy[slot] = false;
        this.lastBatchMs = performance.now() - submitted;
        this.version++;
      },
      () => {
        this.stagingBusy[slot] = false;
      },
    );
    return true;
  }

  /** Benchmark helper: run `steps` steps and resolve when the GPU is done. */
  async runBlocking(steps: number, p: SopParams): Promise<void> {
    this.writeParams(p);
    while (steps > 0) {
      const k = Math.min(steps, MAX_SUBSTEPS);
      const encoder = this.device.createCommandEncoder();
      this.encodeSteps(encoder, k); // writeBuffer + submit keep queue order per chunk
      this.device.queue.submit([encoder.finish()]);
      steps -= k;
    }
    await this.device.queue.onSubmittedWorkDone();
  }

  dispose(): void {
    this.disposed = true;
    for (const b of [...this.pos, ...this.hashBufs, this.tableBuf, this.paramBuf, this.colliderBuf, this.stepBuf]) b.destroy();
    for (const s of this.staging) s.destroy();
  }
}
