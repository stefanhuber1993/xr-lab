/**
 * WebGPU boids: clear -> bin -> step (ping-pong) per substep, with the
 * spatial-hash cell list of protein-dynamics/sop-gpu (CAP slots per bucket,
 * 27 cells, duplicate-bucket check). The step also packs each boid into 8 B
 * (unorm16 x,y,z in PACK box + oct-encoded heading 8+8 bit) for the readback,
 * used directly as a normalized instanced vertex attribute.
 * Same equations as sim-cpu.ts.
 */
import { WGSL_COMMON } from '../../gpu/device.js';
import { ReadbackRing } from '../../gpu/readback.js';
import { CAP, HASH_SIZE, PACK_MIN, PACK_RANGE, U_FLOATS, WAVE_WIDTH } from './params.js';
import { A_MAX } from './sim-cpu.js';

const WG = 64;

const SHADER = /* wgsl */ `
${WGSL_COMMON}
struct U {
  dt: f32, t: f32, n: u32, mask: u32,
  rNb: f32, rSep: f32, kAlign: f32, kCoh: f32,
  kSep: f32, kNoise: f32, noiseF: f32, kGather: f32,
  kSwirl: f32, speed0: f32, kSpeed: f32, kBound: f32,
  cx: f32, cy: f32, cz: f32, boundR: f32,
  boundH: f32, maxNb: u32, seed: u32, jitF: f32,
  hx: f32, hy: f32, hz: f32, kPred: f32,
  rPred: f32, wx: f32, wy: f32, wz: f32,
  wR: f32, kWave: f32, kJit: f32, pad: f32,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> posIn: array<vec4f>;
@group(0) @binding(2) var<storage, read> velIn: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> posOut: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> velOut: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> cellItems: array<u32>;
@group(0) @binding(7) var<storage, read_write> packed: array<vec2u>;

const CAP = ${CAP}u;
const PMIN = vec3f(${PACK_MIN.map((v) => v.toFixed(1)).join(', ')});
const PRANGE = vec3f(${PACK_RANGE.map((v) => v.toFixed(1)).join(', ')});

fn cellOf(p: vec3f) -> vec3i { return vec3i(floor(p / u.rNb)); }

@compute @workgroup_size(${WG})
fn clear(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x <= u.mask) { atomicStore(&cellCount[gid.x], 0u); }
}

@compute @workgroup_size(${WG})
fn bin(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let h = hashCell(cellOf(posIn[i].xyz), u.mask);
  let slot = atomicAdd(&cellCount[h], 1u);
  if (slot < CAP) { cellItems[h * CAP + slot] = i; }
}

fn flowField(p: vec3f) -> vec3f {
  let q = p * u.noiseF + vec3f(0.13, 0.21, 0.17) * u.t;
  return 0.5 * vec3f(sin(q.z) + cos(q.y), sin(q.x) + cos(q.z), sin(q.y) + cos(q.x));
}

fn octEnc(n: vec3f) -> vec2f {
  var p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
  if (n.z < 0.0) {
    p = (vec2f(1.0) - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  }
  return p * 0.5 + 0.5;
}

@compute @workgroup_size(${WG})
fn boidStep(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let p = posIn[i].xyz;
  var v = velIn[i].xyz;
  let c = cellOf(p);
  let rNb2 = u.rNb * u.rNb;
  let rSep2 = u.rSep * u.rSep;
  var nb = 0u;
  var al = vec3f(0.0);
  var co = vec3f(0.0);
  var se = vec3f(0.0);
  var seen: array<u32, 27>;
  var ns = 0u;
  var full = false;
  for (var ox = -1; ox <= 1; ox++) {
    for (var oy = -1; oy <= 1; oy++) {
      for (var oz = -1; oz <= 1; oz++) {
        if (full) { continue; }
        let h = hashCell(c + vec3i(ox, oy, oz), u.mask);
        var dup = false;
        for (var q = 0u; q < ns; q++) { if (seen[q] == h) { dup = true; } }
        if (dup) { continue; }
        seen[ns] = h;
        ns++;
        let cnt = min(atomicLoad(&cellCount[h]), CAP);
        for (var s = 0u; s < cnt; s++) {
          let j = cellItems[h * CAP + s];
          if (j == i) { continue; }
          let d = posIn[j].xyz - p;
          let d2 = dot(d, d);
          if (d2 >= rNb2) { continue; }
          nb++;
          al += velIn[j].xyz;
          co += d;
          if (d2 < rSep2) { se -= d / (d2 + 0.01); }
          if (nb >= u.maxNb) { full = true; break; }
        }
      }
    }
  }
  var f = vec3f(0.0);
  if (nb > 0u) {
    let r = 1.0 / f32(nb);
    f += u.kAlign * (al * r - v) + u.kCoh * co * r;
  }
  f += u.kSep * se;
  f += u.kNoise * flowField(p);
  if (u.kJit > 0.0) {
    let qj = p * u.jitF + vec3f(0.13, 0.21, 0.17) * u.t * 3.0;
    f += u.kJit * 0.5 * vec3f(sin(qj.z) + cos(qj.y), sin(qj.x) + cos(qj.z), sin(qj.y) + cos(qj.x));
  }
  let hd3 = p - vec3f(u.hx, u.hy, u.hz);
  let hd = length(hd3) + 1e-3;
  if (hd < u.rPred) {
    let w = 1.0 - hd / u.rPred;
    f += u.kPred * w * w / hd * hd3;
  }
  if (u.kWave > 0.0) {
    let s3 = p - vec3f(u.wx, u.wy, u.wz);
    let sd = length(s3) + 1e-3;
    let sh = abs(sd - u.wR);
    if (sh < ${WAVE_WIDTH.toFixed(1)}) { f += u.kWave * (1.0 - sh / ${WAVE_WIDTH.toFixed(1)}) / sd * s3; }
  }
  let toC = vec3f(u.cx, u.cy, u.cz) - p;
  f += u.kGather * toC;
  let hl = length(toC.xz) + 1.0;
  f += u.kSwirl * vec3f(-toC.z / hl, 0.0, toC.x / hl);
  let R = vec3f(u.boundR, u.boundH, u.boundR);
  let e = -toC / R;
  let qe = length(e);
  if (qe > 1.0) {
    let g = normalize(e / R);
    f -= u.kBound * (qe - 1.0) * 10.0 * g;
  }
  var sp = length(v) + 1e-5;
  f += u.kSpeed * (u.speed0 - sp) / sp * v;
  let fa = length(f);
  if (fa > ${A_MAX.toFixed(1)}) { f *= ${A_MAX.toFixed(1)} / fa; }
  v += f * u.dt;
  sp = length(v) + 1e-5;
  v *= clamp(sp, 0.5 * u.speed0, 2.0 * u.speed0) / sp;
  let pn = p + v * u.dt;
  posOut[i] = vec4f(pn, 0.0);
  velOut[i] = vec4f(v, f32(nb));
  // pack for the readback
  let pq = vec3u(clamp((pn - PMIN) / PRANGE, vec3f(0.0), vec3f(1.0)) * 65535.0 + 0.5);
  let oq = vec2u(octEnc(v / sp) * 255.0 + 0.5);
  packed[i] = vec2u(pq.x | (pq.y << 16u), pq.z | ((oq.x | (oq.y << 8u)) << 16u));
}
`;

export class GpuFlock {
  readonly ring: ReadbackRing;
  private readonly uBuf: GPUBuffer;
  private readonly uData = new ArrayBuffer(U_FLOATS * 4);
  readonly uF = new Float32Array(this.uData);
  readonly uU = new Uint32Array(this.uData);
  private readonly bufs: GPUBuffer[] = [];
  private readonly packedBuf: GPUBuffer;
  private clearPipe!: GPUComputePipeline;
  private binPipe!: GPUComputePipeline;
  private stepPipe!: GPUComputePipeline;
  private clearBG!: GPUBindGroup;
  private binBG: GPUBindGroup[] = [];
  private stepBG: GPUBindGroup[] = [];
  private cur = 0; // 0: A is current, 1: B is current

  private constructor(private readonly device: GPUDevice, readonly n: number, pos: Float32Array, vel: Float32Array) {
    const mk = (size: number, data?: Float32Array, label?: string) => {
      const b = device.createBuffer({ size, label, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      if (data) device.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer>);
      this.bufs.push(b);
      return b;
    };
    this.posA = mk(n * 16, pos, 'murm-posA');
    this.velA = mk(n * 16, vel, 'murm-velA');
    this.posB = mk(n * 16, undefined, 'murm-posB');
    this.velB = mk(n * 16, undefined, 'murm-velB');
    this.counts = mk(HASH_SIZE * 4, undefined, 'murm-counts');
    this.items = mk(HASH_SIZE * CAP * 4, undefined, 'murm-items');
    this.packedBuf = mk(n * 8, undefined, 'murm-packed');
    this.uBuf = device.createBuffer({ size: U_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.ring = new ReadbackRing(device, n * 8);
  }
  private posA: GPUBuffer; private velA: GPUBuffer; private posB: GPUBuffer; private velB: GPUBuffer;
  private counts: GPUBuffer; private items: GPUBuffer;

  static async create(device: GPUDevice, n: number, pos: Float32Array, vel: Float32Array): Promise<GpuFlock> {
    const g = new GpuFlock(device, n, pos, vel);
    const module = device.createShaderModule({ code: SHADER, label: 'murmuration' });
    const [c, b, s] = await Promise.all(['clear', 'bin', 'boidStep'].map((entryPoint) =>
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } })));
    g.clearPipe = c; g.binPipe = b; g.stepPipe = s;
    const bg = (pipe: GPUComputePipeline, entries: [number, GPUBuffer][]) =>
      device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })) });
    g.clearBG = bg(c, [[0, g.uBuf], [5, g.counts]]);
    g.binBG = [bg(b, [[0, g.uBuf], [1, g.posA], [5, g.counts], [6, g.items]]), bg(b, [[0, g.uBuf], [1, g.posB], [5, g.counts], [6, g.items]])];
    const st = (pi: GPUBuffer, vi: GPUBuffer, po: GPUBuffer, vo: GPUBuffer) =>
      bg(s, [[0, g.uBuf], [1, pi], [2, vi], [3, po], [4, vo], [5, g.counts], [6, g.items], [7, g.packedBuf]]);
    g.stepBG = [st(g.posA, g.velA, g.posB, g.velB), st(g.posB, g.velB, g.posA, g.velA)];
    return g;
  }

  /**
   * Run `substeps` steps (uniforms already in uF/uU; one uniform write, so all
   * substeps share dt/t) and queue the packed readback. Returns false if the
   * readback ring was busy (nothing submitted).
   */
  run(substeps: number): boolean {
    if (!this.ring.free || substeps <= 0) return false;
    const d = this.device;
    d.queue.writeBuffer(this.uBuf, 0, this.uData);
    const enc = d.createCommandEncoder();
    const groupsN = Math.ceil(this.n / WG);
    for (let k = 0; k < substeps; k++) {
      const pass = enc.beginComputePass();
      pass.setPipeline(this.clearPipe);
      pass.setBindGroup(0, this.clearBG);
      pass.dispatchWorkgroups(HASH_SIZE / WG);
      pass.setPipeline(this.binPipe);
      pass.setBindGroup(0, this.binBG[this.cur]);
      pass.dispatchWorkgroups(groupsN);
      pass.setPipeline(this.stepPipe);
      pass.setBindGroup(0, this.stepBG[this.cur]);
      pass.dispatchWorkgroups(groupsN);
      pass.end();
      this.cur ^= 1;
    }
    this.ring.encode(enc, this.packedBuf);
    d.queue.submit([enc.finish()]);
    this.ring.begin();
    return true;
  }

  dispose(): void {
    this.ring.dispose();
    for (const b of this.bufs) b.destroy();
    this.uBuf.destroy();
  }
}
