/**
 * WebGPU version of sim.ts (keep the physics in sync): MesoMem pair forces
 * and torques, Langevin BAOAB, hand colliders, pinch-grab springs and room
 * walls, all on the GPU. One compute pass per frame runs every MD sub-step:
 *
 *   [force (only right after upload)]  then per sub-step:  pre → force
 *   pre   = kick (F from the previous force pass) · drift ½ · O (noise) · drift ½ · wrap · walls
 *   force = O(N²) pair loop tiled through workgroup memory + hands + grabs
 *
 * The closing half-kick of a step is merged into the next step's kick, so
 * kick = ½ only for the very first step after an upload, 1 afterwards.
 * After the pass, positions/directors/energies are copied to a staging
 * buffer and read back asynchronously (one frame late) into the shared
 * MembraneSim arrays, which the renderer and the grab search use.
 */
import type { MembraneSim } from './sim.js';

export const MAX_SPH = 52;
export const MAX_PLANES = 24;
const MAX_STEPS = 60;
const PRIME_SLOT = 63;
const STEP_STRIDE = 256;
const WG = 64;

/** Word offsets into the Params uniform (see the WGSL struct). */
export const P = {
  n: 0, steps: 1, seed: 2, flags: 3,
  dt: 4, kT: 5, gamma: 6, gammaR: 7,
  mass: 8, inertia: 9, vmax: 10, wmax: 11,
  kTilt: 12, kSplay: 13, zeta: 14, c0: 15,
  rc: 16, wc: 17, splaySym: 18, R: 19,
  L: 20, per: 24,
  nSph: 28, nPlanes: 29,
  kh: 32, gh: 33, kg: 34, cg: 35,
  kr: 36, cr: 37,
  sphPrev: 40, sphCur: 40 + 4 * MAX_SPH, sphVel: 40 + 8 * MAX_SPH,
  plC: 40 + 12 * MAX_SPH, plN: 40 + 12 * MAX_SPH + 4 * MAX_PLANES, plU: 40 + 12 * MAX_SPH + 8 * MAX_PLANES,
  grabA: 40 + 12 * MAX_SPH + 12 * MAX_PLANES,
  grabB: 40 + 12 * MAX_SPH + 12 * MAX_PLANES + 8,
  grabV: 40 + 12 * MAX_SPH + 12 * MAX_PLANES + 16,
  grabD: 40 + 12 * MAX_SPH + 12 * MAX_PLANES + 24,
  words: 40 + 12 * MAX_SPH + 12 * MAX_PLANES + 32,
} as const;

const WGSL = /* wgsl */ `
struct Params {
  n: u32, steps: u32, seed: u32, flags: u32,
  dt: f32, kT: f32, gamma: f32, gammaR: f32,
  mass: f32, inertia: f32, vmax: f32, wmax: f32,
  kTilt: f32, kSplay: f32, zeta: f32, c0: f32,
  rc: f32, wc: f32, splaySym: f32, R: f32,
  L: vec4<f32>,
  per: vec4<u32>,
  nSph: u32, nPlanes: u32, _u0: u32, _u1: u32,
  kh: f32, gh: f32, kg: f32, cg: f32,
  kr: f32, cr: f32, _f0: f32, _f1: f32,
  sphPrev: array<vec4<f32>, ${MAX_SPH}>,
  sphCur: array<vec4<f32>, ${MAX_SPH}>,
  sphVel: array<vec4<f32>, ${MAX_SPH}>,
  plC: array<vec4<f32>, ${MAX_PLANES}>,
  plN: array<vec4<f32>, ${MAX_PLANES}>,
  plU: array<vec4<f32>, ${MAX_PLANES}>,
  grabA: array<vec4<f32>, 2>,
  grabB: array<vec4<f32>, 2>,
  grabV: array<vec4<f32>, 2>,
  grabD: array<vec4<f32>, 2>,
};
struct Step { frac: f32, kick: f32, step: u32, _p: u32 };

@group(0) @binding(0) var<uniform> Pm: Params;
@group(0) @binding(1) var<uniform> S: Step;
@group(0) @binding(2) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> dir: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> omg: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> frc: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> trq: array<vec4<f32>>;
@group(0) @binding(8) var<storage, read_write> ebuf: array<vec4<f32>>;
@group(0) @binding(9) var<storage, read_write> outb: array<vec4<f32>>;

fn mi(d: vec3<f32>) -> vec3<f32> {
  var r = d;
  if (Pm.per.x != 0u) { r.x = r.x - Pm.L.x * round(r.x / Pm.L.x); }
  if (Pm.per.y != 0u) { r.y = r.y - Pm.L.y * round(r.y / Pm.L.y); }
  if (Pm.per.z != 0u) { r.z = r.z - Pm.L.z * round(r.z / Pm.L.z); }
  return r;
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn rnd(a: u32) -> f32 { return (f32(pcg(a) >> 8u) + 0.5) / 16777216.0; }
fn gauss2(h: u32) -> vec2<f32> {
  let u1 = rnd(h);
  let u2 = rnd(h ^ 0x9e3779b9u);
  let m = sqrt(-2.0 * log(u1));
  return vec2<f32>(m * cos(6.2831853 * u2), m * sin(6.2831853 * u2));
}
fn clampLen(v: vec3<f32>, m: f32) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 > m * m) { return v * (m / sqrt(l2)); }
  return v;
}
fn rot(n: vec3<f32>, w: vec3<f32>, h: f32) -> vec3<f32> {
  let m = n + 0.5 * h * cross(w, n);
  return normalize(n + h * cross(w, m));
}

@compute @workgroup_size(${WG})
fn pre(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= Pm.n) { return; }
  let dt = Pm.dt;
  let hdt = 0.5 * dt;
  var v = clampLen(vel[i].xyz + S.kick * dt * frc[i].xyz / Pm.mass, Pm.vmax);
  var w = clampLen(omg[i].xyz + S.kick * dt * trq[i].xyz / Pm.inertia, Pm.wmax);
  var x = pos[i].xyz + hdt * v;
  var n = rot(dir[i].xyz, w, hdt);
  w = w - dot(w, n) * n;
  let c1 = exp(-Pm.gamma * dt);
  let c2 = sqrt(max(0.0, (1.0 - c1 * c1) * Pm.kT / Pm.mass));
  let r1 = exp(-Pm.gammaR * dt);
  let r2 = sqrt(max(0.0, (1.0 - r1 * r1) * Pm.kT / Pm.inertia));
  let h = pcg(i * 1664525u + pcg(S.step ^ Pm.seed));
  let g0 = gauss2(h);
  let g1 = gauss2(pcg(h + 1u));
  let g2 = gauss2(pcg(h + 2u));
  v = c1 * v + c2 * vec3<f32>(g0.x, g0.y, g1.x);
  w = r1 * w + r2 * vec3<f32>(g1.y, g2.x, g2.y);
  x = x + hdt * v;
  n = rot(n, w, hdt);
  w = w - dot(w, n) * n;
  if (Pm.per.x != 0u) { x.x = x.x - Pm.L.x * floor(x.x / Pm.L.x); }
  if (Pm.per.y != 0u) { x.y = x.y - Pm.L.y * floor(x.y / Pm.L.y); }
  if (Pm.per.z != 0u) { x.z = x.z - Pm.L.z * floor(x.z / Pm.L.z); }
  if ((Pm.flags & 1u) != 0u) {
    for (var p = 0u; p < Pm.nPlanes; p++) {
      let c = Pm.plC[p].xyz;
      let nn = Pm.plN[p].xyz;
      let u = Pm.plU[p].xyz;
      let ww = cross(nn, u);
      let r = x - c;
      let d = dot(r, nn);
      if (d >= Pm.R || d < -3.0) { continue; }
      if (abs(dot(r, u)) > Pm.plC[p].w || abs(dot(r, ww)) > Pm.plN[p].w) { continue; }
      x = x + (Pm.R - d) * nn;
      let vn = dot(v, nn);
      if (vn < 0.0) { v = v - 1.8 * vn * nn; }
    }
  }
  pos[i] = vec4<f32>(x, 0.0);
  vel[i] = vec4<f32>(v, 0.0);
  dir[i] = vec4<f32>(n, 0.0);
  omg[i] = vec4<f32>(w, 0.0);
}

var<workgroup> tp: array<vec4<f32>, ${WG}>;
var<workgroup> td: array<vec4<f32>, ${WG}>;

@compute @workgroup_size(${WG})
fn force(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let i = gid.x;
  let valid = i < Pm.n;
  var xi = vec3<f32>(0.0);
  var ni = vec3<f32>(0.0, 0.0, 1.0);
  if (valid) { xi = pos[i].xyz; ni = dir[i].xyz; }
  var F = vec3<f32>(0.0);
  var T = vec3<f32>(0.0);
  var eI = 0.0;
  var eTt = 0.0;
  var eSs = 0.0;
  let rc2 = Pm.rc * Pm.rc;
  let ntiles = (Pm.n + ${WG}u - 1u) / ${WG}u;
  for (var t = 0u; t < ntiles; t++) {
    let jl = t * ${WG}u + li;
    if (jl < Pm.n) { tp[li] = pos[jl]; td[li] = dir[jl]; } else { tp[li] = vec4<f32>(0.0); td[li] = vec4<f32>(0.0, 0.0, 1.0, 0.0); }
    workgroupBarrier();
    if (valid) {
      for (var k = 0u; k < ${WG}u; k++) {
        let j = t * ${WG}u + k;
        if (j == i || j >= Pm.n) { continue; }
        let d = mi(xi - tp[k].xyz);
        let r2 = dot(d, d);
        if (r2 >= rc2 || r2 < 1e-12) { continue; }
        let r = sqrt(r2);
        let ir = 1.0 / r;
        let h = d * ir;
        var dUdr = 0.0;
        var eIso = 0.0;
        if (r < 1.0) {
          let t2 = 1.0 / r2;
          eIso = t2 * t2 - 2.0 * t2;
          dUdr = (-4.0 * t2 * t2 + 4.0 * t2) * ir;
        } else if (Pm.rc > 1.0) {
          let kk = 1.5707963 / (Pm.rc - 1.0);
          let g = (r - 1.0) * kk;
          let c = max(cos(g), 1e-20);
          let cp = pow(c, 2.0 * Pm.zeta - 1.0);
          eIso = -cp * c;
          dUdr = 2.0 * Pm.zeta * cp * sin(g) * kk;
        }
        var f = -dUdr * h;
        if (Pm.wc > 0.0 && r < Pm.wc) {
          let wc2 = Pm.wc * Pm.wc;
          let x2 = r2 / wc2;
          let D = x2 * x2 - 1.0;
          if (D < -1e-6) {
            let a2 = 0.25 * wc2;
            let w = exp(r2 / (a2 * D));
            if (w > 1e-12) {
              let dlnw = 2.0 * r / (a2 * D) - 4.0 * r2 * r2 * r / (wc2 * wc2 * a2 * D * D);
              let dw = w * dlnw;
              let nj = td[k].xyz;
              let ai = dot(ni, h);
              let aj = dot(nj, h);
              let b = dot(ni, nj);
              let sym = Pm.splaySym;
              let beff = (1.0 - sym) * b + sym * abs(b);
              let dbeff = 1.0 - sym + sym * select(-1.0, 1.0, b >= 0.0);
              let s = 0.5 * r * Pm.c0;
              let ti = ai + s;
              let tj = aj - s;
              let sp = beff - 1.0 + 2.0 * s * s;
              let eT0 = 0.5 * Pm.kTilt * (ti * ti + tj * tj);
              let eS0 = 0.5 * Pm.kSplay * sp * sp;
              let phi = eT0 + eS0;
              let dai = Pm.kTilt * ti;
              let daj = Pm.kTilt * tj;
              let dPdr = 0.5 * Pm.c0 * (Pm.kTilt * (ti - tj) + 4.0 * Pm.kSplay * sp * s);
              let radial = w * dPdr + phi * dw;
              let wi = w * ir;
              let gg = wi * (dai * (ni - ai * h) + daj * (nj - aj * h)) + h * radial;
              f = f - gg;
              let ss = Pm.kSplay * sp * dbeff;
              let gi = -w * (dai * h + ss * nj);
              T = T + cross(ni, gi);
              eTt = eTt + 0.5 * eT0 * w;
              eSs = eSs + 0.5 * eS0 * w;
            }
          }
        }
        F = F + f;
        eI = eI + 0.5 * eIso;
      }
    }
    workgroupBarrier();
  }
  if (!valid) { return; }
  let vi = vel[i].xyz;
  for (var s = 0u; s < Pm.nSph; s++) {
    let c = mix(Pm.sphPrev[s].xyz, Pm.sphCur[s].xyz, S.frac);
    let reach = Pm.R + Pm.sphCur[s].w;
    let d = mi(xi - c);
    let d2 = dot(d, d);
    if (d2 >= reach * reach || d2 < 1e-12) { continue; }
    let dd = sqrt(d2);
    let nn = d / dd;
    let ov = min(reach - dd, 0.5);
    let vrel = dot(vi - Pm.sphVel[s].xyz, nn);
    F = F + (Pm.kh * ov - select(0.0, Pm.gh * max(vrel, -8.0), vrel < 0.0)) * nn;
  }
  for (var g = 0u; g < 2u; g++) {
    let a = Pm.grabA[g];
    if (a.w < 0.0 || u32(a.w) != i) { continue; }
    let tgt = mix(a.xyz, Pm.grabB[g].xyz, S.frac);
    F = F + Pm.kg * mi(tgt - xi) - Pm.cg * (vi - Pm.grabV[g].xyz);
    T = T + Pm.kr * cross(ni, Pm.grabD[g].xyz) - Pm.cr * omg[i].xyz;
  }
  frc[i] = vec4<f32>(F, eI + eTt + eSs);
  trq[i] = vec4<f32>(T, 0.0);
  ebuf[i] = vec4<f32>(eI, eTt, eSs, 0.0);
}

@compute @workgroup_size(${WG})
fn outk(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= Pm.n) { return; }
  let v = vel[i].xyz;
  outb[3u * i] = vec4<f32>(pos[i].xyz, frc[i].w);
  outb[3u * i + 1u] = vec4<f32>(dir[i].xyz, dot(v, v));
  outb[3u * i + 2u] = ebuf[i];
}
`;

export async function requestComputeDevice(): Promise<GPUDevice | null> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) return null;
  try {
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 3000));
    const adapter = await Promise.race([navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), timeout]);
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    device.lost.then((info) => console.warn('[membrane] WebGPU device lost:', info.message));
    return device;
  } catch (err) {
    console.warn('[membrane] WebGPU unavailable:', err);
    return null;
  }
}

export class GpuMembrane {
  readonly params = new ArrayBuffer(P.words * 4);
  readonly pf = new Float32Array(this.params);
  readonly pu = new Uint32Array(this.params);
  /** Whole-system energies of the last readback. */
  eIso = 0;
  eTilt = 0;
  eSplay = 0;
  v2sum = 0;
  lastMs = 0;

  private readonly layout: GPUBindGroupLayout;
  private readonly pPre: GPUComputePipeline;
  private readonly pForce: GPUComputePipeline;
  private readonly pOut: GPUComputePipeline;
  private readonly uParams: GPUBuffer;
  private readonly uStep: GPUBuffer;
  private readonly stepData = new ArrayBuffer(64 * STEP_STRIDE);
  private bufs: GPUBuffer[] = [];
  private staging: GPUBuffer[] = [];
  private busy = [false, false];
  private bindGroup: GPUBindGroup | null = null;
  private n = 0;
  private cap = 0;
  private primed = false;
  private stepCount = 0;
  private generation = 0;
  private sim: MembraneSim | null = null;

  constructor(private readonly device: GPUDevice) {
    const storage = (b: number): GPUBindGroupLayoutEntry => ({ binding: b, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } });
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 } },
        ...[2, 3, 4, 5, 6, 7, 8, 9].map(storage),
      ],
    });
    const module = device.createShaderModule({ code: WGSL });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) if (m.type === 'error') console.error('[membrane] WGSL', m.lineNum, m.message);
    });
    const pl = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    const mk = (entryPoint: string) => device.createComputePipeline({ layout: pl, compute: { module, entryPoint } });
    this.pPre = mk('pre');
    this.pForce = mk('force');
    this.pOut = mk('outk');
    this.uParams = device.createBuffer({ size: P.words * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.uStep = device.createBuffer({ size: 64 * STEP_STRIDE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  private ensure(n: number): void {
    if (n <= this.cap && this.bindGroup) return;
    for (const b of this.bufs) b.destroy();
    for (const b of this.staging) b.destroy();
    this.cap = Math.max(n, 64);
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.bufs = [0, 1, 2, 3, 4, 5, 6].map(() => this.device.createBuffer({ size: this.cap * 16, usage }));
    this.bufs.push(this.device.createBuffer({ size: this.cap * 48, usage }));
    this.staging = [0, 1].map(() => this.device.createBuffer({ size: this.cap * 48, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    this.busy = [false, false];
    this.bindGroup = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.uParams } },
        { binding: 1, resource: { buffer: this.uStep, size: 16 } },
        ...this.bufs.map((buffer, k) => ({ binding: k + 2, resource: { buffer } })),
      ],
    });
  }

  /** Copy a freshly built system (positions, velocities, directors, ω) to the GPU. */
  upload(sim: MembraneSim): void {
    this.sim = sim;
    this.n = sim.n;
    this.ensure(sim.n);
    const tmp = new Float32Array(4 * sim.n);
    const put = (src: Float64Array, buf: GPUBuffer) => {
      for (let i = 0; i < sim.n; i++) {
        tmp[4 * i] = src[3 * i]; tmp[4 * i + 1] = src[3 * i + 1]; tmp[4 * i + 2] = src[3 * i + 2]; tmp[4 * i + 3] = 0;
      }
      this.device.queue.writeBuffer(buf, 0, tmp);
    };
    put(sim.pos, this.bufs[0]);
    put(sim.vel, this.bufs[1]);
    put(sim.dir, this.bufs[2]);
    put(sim.omg, this.bufs[3]);
    this.primed = false;
    this.generation++;
  }

  /** Run `steps` MD steps with the params already written into `pf`/`pu`, and start a readback. */
  frame(steps: number): void {
    const sim = this.sim;
    if (!sim || !this.bindGroup || this.n === 0) return;
    steps = Math.min(Math.max(1, steps), MAX_STEPS);
    this.pu[P.n] = this.n;
    this.pu[P.steps] = steps;
    this.device.queue.writeBuffer(this.uParams, 0, this.params);
    const sf = new Float32Array(this.stepData), su = new Uint32Array(this.stepData);
    const W = STEP_STRIDE / 4;
    for (let s = 0; s < steps; s++) {
      sf[s * W] = (s + 1) / steps;
      sf[s * W + 1] = s === 0 && !this.primed ? 0.5 : 1;
      su[s * W + 2] = this.stepCount + s;
    }
    sf[PRIME_SLOT * W] = 0;
    sf[PRIME_SLOT * W + 1] = 0;
    su[PRIME_SLOT * W + 2] = 0;
    this.device.queue.writeBuffer(this.uStep, 0, this.stepData);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    const groups = Math.ceil(this.n / WG);
    if (!this.primed) {
      pass.setPipeline(this.pForce);
      pass.setBindGroup(0, this.bindGroup, [PRIME_SLOT * STEP_STRIDE]);
      pass.dispatchWorkgroups(groups);
    }
    for (let s = 0; s < steps; s++) {
      pass.setBindGroup(0, this.bindGroup, [s * STEP_STRIDE]);
      pass.setPipeline(this.pPre);
      pass.dispatchWorkgroups(groups);
      pass.setPipeline(this.pForce);
      pass.dispatchWorkgroups(groups);
    }
    pass.setPipeline(this.pOut);
    pass.setBindGroup(0, this.bindGroup, [0]);
    pass.dispatchWorkgroups(groups);
    pass.end();
    this.primed = true;
    this.stepCount += steps;
    const slot = this.busy.indexOf(false);
    const bytes = this.n * 48;
    if (slot >= 0) enc.copyBufferToBuffer(this.bufs[7], 0, this.staging[slot], 0, bytes);
    this.device.queue.submit([enc.finish()]);
    if (slot < 0) return;
    const staging = this.staging[slot];
    this.busy[slot] = true;
    const gen = this.generation;
    const n = this.n;
    const t0 = performance.now();
    staging.mapAsync(GPUMapMode.READ, 0, bytes).then(
      () => {
        if (gen === this.generation && sim.n === n) {
          const o = new Float32Array(staging.getMappedRange(0, bytes));
          let ei = 0, et = 0, es = 0, v2 = 0;
          for (let i = 0; i < n; i++) {
            const b = 12 * i;
            sim.pos[3 * i] = o[b]; sim.pos[3 * i + 1] = o[b + 1]; sim.pos[3 * i + 2] = o[b + 2];
            sim.dir[3 * i] = o[b + 4]; sim.dir[3 * i + 1] = o[b + 5]; sim.dir[3 * i + 2] = o[b + 6];
            v2 += o[b + 7];
            ei += o[b + 8]; et += o[b + 9]; es += o[b + 10];
          }
          this.eIso = ei; this.eTilt = et; this.eSplay = es; this.v2sum = v2;
          this.lastMs = performance.now() - t0;
        }
        staging.unmap();
        this.busy[slot] = false;
      },
      () => {
        this.busy[slot] = false;
      },
    );
  }

  dispose(): void {
    for (const b of this.bufs) b.destroy();
    for (const b of this.staging) b.destroy();
    this.uParams.destroy();
    this.uStep.destroy();
  }
}
