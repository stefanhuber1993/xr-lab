/**
 * WebGPU LJ sim for the Breathing Crystal. Same equations as sim-cpu.ts.
 *
 * One compute pass per frame (ping-pong pos/vel A <-> B):
 *   clear  zero the GRID³ cell counters (direct grid, no hashing)
 *   bin    each atom appends itself to its cell (atomicAdd, CAP slots)
 *   build  Verlet list: neighbours within RL = rc + skin (27 cells), slot 0 = count
 *   force  × substeps: LJ over the list + pull + wall + coordination, Langevin update
 *   avg    exponential average of positions (lag ≤ 1.5σ): out[0,n) avg, out[2n,3n) current
 *   q6     on averaged positions: 13 normalised q6 components + q4 (list entries < 1.35σ)
 *   order  ten Wolde solid-like bonds + class (gas/liquid/solid/fcc/hcp) -> out w,
 *          up to 4 bonded partners j > i -> out[n, 2n)
 * The list is rebuilt every frame (≤ ~14 substeps): with |v| ≤ vmax a pair can
 * only be missed by atoms moving > skin/2 within one frame (fast gas atoms; harmless).
 * `out` is read back through a ReadbackRing.
 */
import { ReadbackRing } from '../../gpu/readback.js';
import { WGSL_COMMON } from '../../gpu/device.js';
import { Q4_WGSL, Q6_WGSL } from './q6.js';
import { CAP, CELL, GRID, ORIGIN, SIM, V2_SCALE } from './params.js';

const WG = 64;
/** Verlet list radius (rc + skin) and slots per atom (slot 0 = count). */
const RL = SIM.rc + 0.5;
const MAXNB = 160;
const NCELL = GRID * GRID * GRID;
const f = (v: number) => (Number.isInteger(v) ? `${v}.0` : `${v}`);

export const CRYSTAL_WGSL = /* wgsl */ `
${WGSL_COMMON}
${Q6_WGSL}
${Q4_WGSL}
struct U {
  n: u32, seed: u32, dt: f32, c1: f32,
  tbase: f32, heat: f32, pull: f32, wallR: f32,
  wallK: f32, vmax: f32, seedR: f32, seedT: f32,
  lance: vec4f,          // xyz (reduced), radius
  lanceHeat: f32, lanceCool: f32, kick: f32, jitter: f32,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> posIn: array<vec4f>;
@group(0) @binding(2) var<storage, read> velIn: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> posOut: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> velOut: array<vec4f>;
// cells: [0, NCELL) = counts, then NCELL·CAP item slots (one buffer: ≤ 8 storage buffers per stage)
@group(0) @binding(5) var<storage, read_write> cells: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> qlm: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> outBuf: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> nbList: array<u32>;

const G = ${GRID};
const CAP = ${CAP}u;
const NCELL = ${NCELL}u;
const RC2 = ${f(SIM.rc * SIM.rc)};
const CR2 = ${f(SIM.coordR * SIM.coordR)};
const RMIN2 = ${f(SIM.rMin2)};
const HCORE = ${f(SIM.hCore)};
const HSHELL = ${f(SIM.hShell)};
const HSURF = ${f(SIM.hSurf)};
const RL2 = ${f(RL * RL)};
const MAXNB = ${MAXNB}u;

fn cellOf(x: vec3f) -> vec3i {
  return clamp(vec3i(floor((x - vec3f(${f(ORIGIN)})) / ${f(CELL)})), vec3i(0), vec3i(G - 1));
}
fn cellId(c: vec3i) -> u32 { return u32(c.x + G * (c.y + G * c.z)); }

@compute @workgroup_size(${WG})
fn clear(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x < NCELL) { atomicStore(&cells[gid.x], 0u); }
}

@compute @workgroup_size(${WG})
fn bin(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let h = cellId(cellOf(posIn[i].xyz));
  let slot = atomicAdd(&cells[h], 1u);
  if (slot < CAP) { atomicStore(&cells[NCELL + h * CAP + slot], i); }
}

@compute @workgroup_size(${WG})
fn build(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let xi = posIn[i].xyz;
  var k = 0u;
  let c = cellOf(xi);
  for (var oz = -1; oz <= 1; oz++) {
    for (var oy = -1; oy <= 1; oy++) {
      for (var ox = -1; ox <= 1; ox++) {
        let cc = c + vec3i(ox, oy, oz);
        if (any(cc < vec3i(0)) || any(cc >= vec3i(G))) { continue; }
        let h = cellId(cc);
        let cnt = min(atomicLoad(&cells[h]), CAP);
        for (var s = 0u; s < cnt; s++) {
          let j = atomicLoad(&cells[NCELL + h * CAP + s]);
          if (j == i) { continue; }
          let d = xi - posIn[j].xyz;
          if (dot(d, d) < RL2 && k < MAXNB - 1u) { k++; nbList[i * MAXNB + k] = j; }
        }
      }
    }
  }
  nbList[i * MAXNB] = k;
}

@compute @workgroup_size(${WG})
fn force(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let xi = posIn[i].xyz;
  let vi = velIn[i];
  var fo = vec3f(0.0);
  var coord = 0.0;
  let base = i * MAXNB;
  let cnt = nbList[base];
  for (var k = 1u; k <= cnt; k++) {
    let d = xi - posIn[nbList[base + k]].xyz;
    let r2 = dot(d, d);
    if (r2 >= RC2) { continue; }
    if (r2 < CR2) { coord += 1.0; }
    let ir2 = 1.0 / max(r2, RMIN2);
    let ir6 = ir2 * ir2 * ir2;
    fo += (24.0 * ir2 * ir6 * (2.0 * ir6 - 1.0)) * d;
  }
  let r = length(xi);
  if (r > 1e-3) {
    var fr = -u.pull;
    if (r > u.wallR) { fr -= u.wallK * (r - u.wallR); }
    fo += (fr / r) * xi;
  }
  if (xi.y < ${f(SIM.floorY)}) { fo.y += u.wallK * (${f(SIM.floorY)} - xi.y); }
  let surf = 1.0 - clamp((vi.w - 4.0) / 6.0, 0.0, 1.0);
  var T = u.tbase + (u.heat + u.jitter) * (HCORE + HSHELL * smoothstep(${f(SIM.rIn)}, ${f(SIM.rOut)}, r) + HSURF * surf);
  if (r < u.seedR) { T = min(T, u.seedT); } // seed crystal held cold early on
  // Controller lance: heat (trigger) or cold finger (grip) in a Gaussian spot; flicks kick.
  let dl = xi - u.lance.xyz;
  let wl = exp(-dot(dl, dl) / (u.lance.w * u.lance.w));
  T = mix(T + u.lanceHeat * wl, 0.12, u.lanceCool * wl);
  let kickV = (u.kick * wl) * dl * inverseSqrt(dot(dl, dl) + 1.0);
  // Gaussian noise from a per-(atom, state) hash: state bits change every step.
  var h = pcg((i * 0x9E3779B9u) ^ pcg(bitcast<u32>(xi.x) ^ (bitcast<u32>(vi.y) * 1664525u) ^ u.seed));
  let u1 = u01(h); h = pcg(h);
  let u2 = u01(h); h = pcg(h);
  let u3 = u01(h); h = pcg(h);
  let u4 = u01(h);
  let m1 = sqrt(-2.0 * log(u1));
  let m2 = sqrt(-2.0 * log(u3));
  let g = vec3f(m1 * cos(6.2831853 * u2), m1 * sin(6.2831853 * u2), m2 * cos(6.2831853 * u4));
  var v = u.c1 * (vi.xyz + fo * u.dt + kickV) + sqrt(max(1.0 - u.c1 * u.c1, 0.0) * T) * g;
  let sp = length(v);
  if (sp > u.vmax) { v *= u.vmax / sp; }
  posOut[i] = vec4f(xi + v * u.dt, 0.0);
  velOut[i] = vec4f(v, coord);
}

// Exponential average of positions (render + order); lag capped (= trail length).
@compute @workgroup_size(${WG})
fn avg(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let x = posIn[i].xyz;
  let o = outBuf[i];
  var a = mix(o.xyz, x, ${f(SIM.avgAlpha)});
  let d = x - a;
  let dl = length(d);
  if (dl > ${f(SIM.avgMaxLag)}) { a += d * ((dl - ${f(SIM.avgMaxLag)}) / dl); }
  outBuf[i] = vec4f(a, o.w);
  outBuf[2u * u.n + i] = vec4f(x, o.w);
}

@compute @workgroup_size(${WG})
fn q6(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let xi = outBuf[i].xyz;
  var a = vec4f(0.0); var b = vec4f(0.0); var cq = vec4f(0.0); var dq = vec4f(0.0);
  var a4 = vec4f(0.0); var b4 = vec4f(0.0); var c4 = 0.0;
  var nb = 0.0;
  let base = i * MAXNB;
  let cnt = nbList[base];
  for (var k = 1u; k <= cnt; k++) {
    let d = xi - outBuf[nbList[base + k]].xyz;
    let r2 = dot(d, d);
    if (r2 >= CR2 || r2 < 1e-6) { continue; }
    let e = d * inverseSqrt(r2);
    let q = q6vec(e);
    a += q.a; b += q.b; cq += q.c; dq += q.d;
    let q4 = q4vec(e);
    a4 += q4.a; b4 += q4.b; c4 += q4.c;
    nb += 1.0;
  }
  let s2 = dot(a, a) + dot(b, b) + dot(cq, cq) + dq.x * dq.x;
  let inv = select(0.0, inverseSqrt(s2), s2 > 1e-12);
  qlm[i * 4u] = a * inv;
  qlm[i * 4u + 1u] = b * inv;
  qlm[i * 4u + 2u] = cq * inv;
  let q4v = sqrt(dot(a4, a4) + dot(b4, b4) + c4 * c4) / max(nb, 1.0);
  qlm[i * 4u + 3u] = vec4f(dq.x * inv, nb, q4v, 0.0);
}

@compute @workgroup_size(${WG})
fn order(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let xi = outBuf[i].xyz;
  let qa = qlm[i * 4u]; let qb = qlm[i * 4u + 1u]; let qc = qlm[i * 4u + 2u]; let qd = qlm[i * 4u + 3u];
  var bonds = 0.0;
  var bl = vec4f(-1.0); // bonded partners j > i as exact floats (bitcast ints could be flushed as denormals)
  var nbl = 0u;
  let base = i * MAXNB;
  let cnt = nbList[base];
  for (var k = 1u; k <= cnt; k++) {
    let j = nbList[base + k];
    let d = xi - outBuf[j].xyz;
    if (dot(d, d) >= CR2) { continue; }
    let dd = dot(qa, qlm[j * 4u]) + dot(qb, qlm[j * 4u + 1u]) + dot(qc, qlm[j * 4u + 2u]) + qd.x * qlm[j * 4u + 3u].x;
    if (dd > ${f(SIM.bondDot)}) {
      bonds += 1.0;
      if (j > i && nbl < 4u) { bl[nbl] = f32(j); nbl++; }
    }
  }
  let v = velIn[i].xyz;
  // class: 0 gas, 1 liquid, 2 other solid, 3 fcc, 4 hcp (CLS in params.ts)
  var cls = select(1.0, 0.0, qd.y <= 3.0);
  if (bonds >= ${f(SIM.solidBonds)}) {
    cls = 2.0;
    if (qd.y >= 11.0) { cls = select(4.0, 3.0, qd.z >= ${f(SIM.q4Split)}); }
  }
  let w = cls * 16.0 + min(bonds, 12.0) + min(dot(v, v) / ${f(V2_SCALE)}, 0.99);
  outBuf[i] = vec4f(xi, w);
  outBuf[u.n + i] = bl;
  outBuf[2u * u.n + i] = vec4f(posIn[i].xyz, w);
}
`;

export interface GpuStepParams {
  tBase: number;
  heat: number;
  substeps: number;
  /** Extra heat for everything (belly jitter reaction). */
  jitter: number;
  /** Lance centre (reduced units), radius (σ), heat, cool 0..1, kick (σ/τ, one frame). */
  lx: number; ly: number; lz: number; lr: number;
  lanceHeat: number; lanceCool: number; kick: number;
  /** Seed crystal: radius (σ, 0 = off) and its max temperature. */
  seedR: number; seedT: number;
}

export class CrystalGPU {
  readonly ring: ReadbackRing;
  private readonly pos: GPUBuffer[];
  private readonly vel: GPUBuffer[];
  private readonly ubuf: GPUBuffer;
  private readonly outBuf: GPUBuffer;
  private readonly others: GPUBuffer[];
  private groups: GPUBindGroup[] = [];
  private pipes!: { clear: GPUComputePipeline; bin: GPUComputePipeline; build: GPUComputePipeline; force: GPUComputePipeline; avg: GPUComputePipeline; q6: GPUComputePipeline; order: GPUComputePipeline };
  private readonly uData = new ArrayBuffer(80);
  private readonly uF = new Float32Array(this.uData);
  private readonly uU = new Uint32Array(this.uData);
  private cur = 0;
  private frame = 0;
  private readonly wgAtoms: number;
  private readonly wgCells = Math.ceil(NCELL / WG);

  constructor(private readonly device: GPUDevice, readonly n: number, pos0: Float32Array, vel0: Float32Array) {
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const mk = (bytes: number, data?: Float32Array) => {
      const b = device.createBuffer({ size: bytes, usage: S, label: 'crystal' });
      if (data) device.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer>);
      return b;
    };
    this.pos = [mk(n * 16, pos0), mk(n * 16, pos0)];
    this.vel = [mk(n * 16, vel0), mk(n * 16, vel0)];
    this.outBuf = mk(n * 48);
    device.queue.writeBuffer(this.outBuf, 0, pos0 as Float32Array<ArrayBuffer>);
    device.queue.writeBuffer(this.outBuf, n * 32, pos0 as Float32Array<ArrayBuffer>);
    this.others = [mk(NCELL * (CAP + 1) * 4), mk(n * 64), mk(n * MAXNB * 4)];
    this.ubuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.ring = new ReadbackRing(device, n * 48); // avg atoms, bonds (4 × f32 index, -1 = none), current atoms
    this.wgAtoms = Math.ceil(n / WG);
  }

  async compile(): Promise<void> {
    const d = this.device;
    const ro: GPUBufferBindingLayout = { type: 'read-only-storage' };
    const rw: GPUBufferBindingLayout = { type: 'storage' };
    const types: GPUBufferBindingLayout[] = [{ type: 'uniform' }, ro, ro, rw, rw, rw, rw, rw, rw];
    const bgl = d.createBindGroupLayout({
      entries: types.map((buffer, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer })),
    });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const module = d.createShaderModule({ code: CRYSTAL_WGSL, label: 'crystal' });
    const mkp = (entryPoint: string) => d.createComputePipelineAsync({ layout, compute: { module, entryPoint } });
    const [clear, bin, build, force, avg, q6, order] = await Promise.all(['clear', 'bin', 'build', 'force', 'avg', 'q6', 'order'].map(mkp));
    this.pipes = { clear, bin, build, force, avg, q6, order };
    const [cells, ql, nl] = this.others;
    for (let k = 0; k < 2; k++) {
      const bufs = [this.ubuf, this.pos[k], this.vel[k], this.pos[1 - k], this.vel[1 - k], cells, ql, this.outBuf, nl];
      this.groups.push(d.createBindGroup({ layout: bgl, entries: bufs.map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    }
  }

  /** Encode substeps + order + readback. Returns false (nothing done) if the ring is busy. */
  advance(p: GpuStepParams): boolean {
    if (!this.ring.free || !this.pipes) return false;
    const f = this.uF, u = this.uU;
    u[0] = this.n; u[1] = (this.frame++ * 2654435761) >>> 0;
    f[2] = SIM.dt; f[3] = Math.exp(-SIM.gamma * SIM.dt);
    f[4] = p.tBase; f[5] = p.heat; f[6] = SIM.pull; f[7] = SIM.wallR;
    f[8] = SIM.wallK; f[9] = SIM.vmax; f[10] = p.seedR; f[11] = p.seedT;
    f[12] = p.lx; f[13] = p.ly; f[14] = p.lz; f[15] = Math.max(p.lr, 0.5);
    f[16] = p.lanceHeat; f[17] = p.lanceCool; f[18] = p.kick; f[19] = p.jitter;
    this.device.queue.writeBuffer(this.ubuf, 0, this.uData);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    const P = this.pipes;
    pass.setBindGroup(0, this.groups[this.cur]);
    pass.setPipeline(P.clear); pass.dispatchWorkgroups(this.wgCells);
    pass.setPipeline(P.bin); pass.dispatchWorkgroups(this.wgAtoms);
    pass.setPipeline(P.build); pass.dispatchWorkgroups(this.wgAtoms);
    pass.setPipeline(P.force);
    for (let s = 0; s < p.substeps; s++) {
      pass.setBindGroup(0, this.groups[this.cur]);
      pass.dispatchWorkgroups(this.wgAtoms);
      this.cur ^= 1;
    }
    pass.setBindGroup(0, this.groups[this.cur]);
    pass.setPipeline(P.avg); pass.dispatchWorkgroups(this.wgAtoms);
    if ((this.frame & 1) === 0) { // structure analysis every 2nd frame (cost)
      pass.setPipeline(P.q6); pass.dispatchWorkgroups(this.wgAtoms);
      pass.setPipeline(P.order); pass.dispatchWorkgroups(this.wgAtoms);
    }
    pass.end();
    this.ring.encode(enc, this.outBuf);
    this.device.queue.submit([enc.finish()]);
    this.ring.begin();
    return true;
  }

  dispose(): void {
    this.ring.dispose();
    for (const b of [...this.pos, ...this.vel, this.outBuf, ...this.others, this.ubuf]) b.destroy();
  }
}
