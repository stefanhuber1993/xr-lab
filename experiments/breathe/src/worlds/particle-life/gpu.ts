/**
 * Particle-life step on WebGPU. Per substep, one compute pass:
 *   clear   zero the dense cell grid counts (GRID^3 cells, cell = RMAX)
 *   binInt  x += v dt, pack (4 x unorm16: x, y, z, speed), append to the cell bucket
 *   force   27-cell neighbour loop, kernel, friction, noise, soft wall -> v
 * Same equations as sim-cpu.ts (the harness reference).
 */
import { WGSL_COMMON } from '../../gpu/device.js';
import {
  BETA, CAP, CENTER_Y, CURRENT_R, PIPETTE_CORE, PIPETTE_R, RIPPLE_W, GRID, HALF, NSAT, REPEL, RMAX, SPECIES, SPEED_PACK, VMAX, WALL_K, type StepParams,
} from './params.js';

const WG = 64;
const f = (x: number) => x.toFixed(6);

const SHADER = /* wgsl */ `
${WGSL_COMMON}
struct U {
  dt: f32, fric: f32, k: f32, attract: f32,
  noise: f32, radius: f32, pad0: f32, pad1: f32,
  n: u32, frame: u32, pad2: u32, pad3: u32,
  ap: vec4f,   // pipette point xyz, strength
  cur: vec4f,  // current direction xyz, strength
  rip: vec4f,  // ripple radius, amplitude
  m: array<vec4f, 7>,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> packed: array<u32>;
@group(0) @binding(4) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> cellItems: array<u32>;

const G: i32 = ${GRID};
const CAP: u32 = ${CAP}u;
const RMAX: f32 = ${f(RMAX)};
const BETA: f32 = ${f(BETA)};
const REPEL: f32 = ${f(REPEL)};
const HALF: f32 = ${f(HALF)};
const CENTER = vec3f(0.0, ${f(CENTER_Y)}, 0.0);

fn cellOf(p: vec3f) -> vec3i {
  return clamp(vec3i(floor((p - CENTER + vec3f(HALF)) / RMAX)), vec3i(0), vec3i(G - 1));
}
fn cellIdx(c: vec3i) -> u32 { return u32(c.x + G * (c.y + G * c.z)); }
fn mat(k: u32) -> f32 { return u.m[k / 4u][k % 4u]; }

@compute @workgroup_size(${WG})
fn clear(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x < u32(G * G * G)) { atomicStore(&cellCount[gid.x], 0u); }
}

@compute @workgroup_size(${WG})
fn binInt(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let v = vel[i].xyz;
  let pw = pos[i];
  let p = pw.xyz + v * u.dt;
  pos[i] = vec4f(p, pw.w);
  let q = clamp((p - CENTER) / (2.0 * HALF) + vec3f(0.5), vec3f(0.0), vec3f(1.0));
  packed[2u * i] = pack2x16unorm(q.xy);
  packed[2u * i + 1u] = pack2x16unorm(vec2f(q.z, clamp(length(v) / ${f(SPEED_PACK)}, 0.0, 1.0)));
  let h = cellIdx(cellOf(p));
  let slot = atomicAdd(&cellCount[h], 1u);
  if (slot < CAP) { cellItems[h * CAP + slot] = i; }
}

@compute @workgroup_size(${WG})
fn force(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.n) { return; }
  let pw = pos[i];
  let pi = pw.xyz;
  let row = u32(pw.w + 0.5) * ${SPECIES}u;
  let c = cellOf(pi);
  var frep = vec3f(0.0);
  var fatt = vec3f(0.0);
  var nb = 0.0;
  let r2max = RMAX * RMAX;
  for (var dz = -1; dz <= 1; dz++) {
    let z = c.z + dz;
    if (z < 0 || z >= G) { continue; }
    for (var dy = -1; dy <= 1; dy++) {
      let y = c.y + dy;
      if (y < 0 || y >= G) { continue; }
      for (var dx = -1; dx <= 1; dx++) {
        let x = c.x + dx;
        if (x < 0 || x >= G) { continue; }
        let h = cellIdx(vec3i(x, y, z));
        let cnt = min(atomicLoad(&cellCount[h]), CAP);
        for (var s = 0u; s < cnt; s++) {
          let j = cellItems[h * CAP + s];
          if (j == i) { continue; }
          let qj = pos[j];
          let d = qj.xyz - pi;
          let r2 = dot(d, d);
          if (r2 >= r2max || r2 < 1e-10) { continue; }
          let r = sqrt(r2);
          let xr = r / RMAX;
          nb += 1.0;
          if (xr < BETA) {
            frep += d * (REPEL * (xr / BETA - 1.0) / r);
          } else {
            fatt += d * (mat(row + u32(qj.w + 0.5)) * (1.0 - abs(2.0 * xr - 1.0 - BETA) / (1.0 - BETA)) / r);
          }
        }
      }
    }
  }
  let sat = u.attract * min(1.0, ${f(NSAT)} / max(nb, 1.0));
  var a = (frep + fatt * sat) * u.k;
  let rel = pi - CENTER;
  let rl = length(rel);
  if (rl > u.radius) { a -= rel * (${f(WALL_K)} * (rl - u.radius) / rl); }
  let ea = u.ap.xyz - pi;
  let el = length(ea);
  if (u.ap.w > 0.0 && el < ${f(PIPETTE_R)}) {
    let sm = smoothstep(0.08, ${f(PIPETTE_CORE)}, el);
    a += ea * (u.ap.w * (1.0 - el / ${f(PIPETTE_R)}) * sm / max(el, 0.05));
  }
  if (u.cur.w > 0.0) { a += u.cur.xyz * (u.cur.w * exp(-(el * el) / ${f(CURRENT_R * CURRENT_R)})); }
  if (u.rip.y > 0.0 && rl > 0.01) {
    let qq = (rl - u.rip.x) / ${f(RIPPLE_W)};
    a += rel * (u.rip.y * exp(-qq * qq) / rl);
  }
  let r0 = pcg((i * 1664525u) ^ pcg(u.frame ^ bitcast<u32>(pi.x)));
  let r1 = pcg(r0);
  let r2 = pcg(r1);
  let xi = vec3f(u01(r0), u01(r1), u01(r2)) * 2.0 - vec3f(1.0);
  var v = vel[i].xyz * u.fric + a * u.dt + xi * (1.7320508 * u.noise * sqrt(u.dt));
  let sp = length(v);
  if (sp > ${f(VMAX)}) { v *= ${f(VMAX)} / sp; }
  vel[i] = vec4f(v, 0.0);
}
`;

export class ParticleLifeGpu {
  readonly packedBuf: GPUBuffer;
  readonly packedBytes: number;
  private readonly ubuf: GPUBuffer;
  private readonly bufs: GPUBuffer[] = [];
  private bind!: GPUBindGroup;
  private pClear!: GPUComputePipeline;
  private pBin!: GPUComputePipeline;
  private pForce!: GPUComputePipeline;
  private readonly uData = new ArrayBuffer(96 + 7 * 16);
  private readonly uF = new Float32Array(this.uData);
  private readonly uU = new Uint32Array(this.uData);
  private frame = 0;

  constructor(private readonly device: GPUDevice, readonly n: number, pos: Float32Array) {
    const mk = (size: number, usage: number, label: string) => {
      const b = device.createBuffer({ size, usage, label });
      this.bufs.push(b);
      return b;
    };
    const S = GPUBufferUsage.STORAGE;
    const posBuf = mk(n * 16, S | GPUBufferUsage.COPY_DST, 'pl-pos');
    device.queue.writeBuffer(posBuf, 0, pos as Float32Array<ArrayBuffer>);
    const velBuf = mk(n * 16, S, 'pl-vel'); // zero-initialised
    this.packedBytes = n * 8;
    this.packedBuf = mk(this.packedBytes, S | GPUBufferUsage.COPY_SRC, 'pl-packed');
    const cells = GRID * GRID * GRID;
    const countBuf = mk(cells * 4, S, 'pl-cell-count');
    const itemBuf = mk(cells * CAP * 4, S, 'pl-cell-items');
    this.ubuf = mk(this.uData.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'pl-uniforms');
    this.gpuBuffers = [this.ubuf, posBuf, velBuf, this.packedBuf, countBuf, itemBuf];
  }

  private gpuBuffers: GPUBuffer[];

  async compile(): Promise<void> {
    const d = this.device;
    const layout = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        ...[1, 2, 3, 4, 5].map((binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' as const } })),
      ],
    });
    const pl = d.createPipelineLayout({ bindGroupLayouts: [layout] });
    const module = d.createShaderModule({ code: SHADER, label: 'particle-life' });
    [this.pClear, this.pBin, this.pForce] = await Promise.all(
      ['clear', 'binInt', 'force'].map((entryPoint) => d.createComputePipelineAsync({ layout: pl, compute: { module, entryPoint } })),
    );
    this.bind = d.createBindGroup({
      layout,
      entries: this.gpuBuffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  }

  /** Encode `substeps` steps into one compute pass. Writes the uniforms first. */
  encode(enc: GPUCommandEncoder, p: StepParams, mat: Float32Array, substeps: number): void {
    const F = this.uF, U = this.uU;
    F[0] = p.dt; F[1] = p.fric; F[2] = p.k; F[3] = p.attract;
    F[4] = p.noise; F[5] = p.radius;
    U[8] = this.n; U[9] = this.frame++;
    F[12] = p.ax; F[13] = p.ay; F[14] = p.az; F[15] = p.aStr;
    F[16] = p.cx; F[17] = p.cy; F[18] = p.cz; F[19] = p.cStr;
    F[20] = p.ripR; F[21] = p.ripA;
    for (let k = 0; k < mat.length; k++) F[24 + k] = mat[k];
    this.device.queue.writeBuffer(this.ubuf, 0, this.uData);
    const pass = enc.beginComputePass();
    pass.setBindGroup(0, this.bind);
    const cellGroups = Math.ceil((GRID * GRID * GRID) / WG);
    const groups = Math.ceil(this.n / WG);
    for (let s = 0; s < substeps; s++) {
      pass.setPipeline(this.pClear);
      pass.dispatchWorkgroups(cellGroups);
      pass.setPipeline(this.pBin);
      pass.dispatchWorkgroups(groups);
      pass.setPipeline(this.pForce);
      pass.dispatchWorkgroups(groups);
    }
    pass.end();
  }

  dispose(): void {
    for (const b of this.bufs) b.destroy();
  }
}
