/**
 * Self-Organised Polymer (SOP) model of a protein: one bead per Cα.
 * Hyeon, Dima & Thirumalai, Structure 14, 1633 (2006).
 *
 *   bonds      |i-j| = 1   harmonic  V = k/2 (r-r0)²   (SOP uses FENE; its
 *                                     divergence is unstable at the large
 *                                     Brownian steps interactive pulling needs)
 *   native     |i-j| > 2   LJ 12-6   V = εh [ (r0/r)¹² - 2 (r0/r)⁶ ]   (r0 < Rc in the PDB)
 *   non-native |i-j| ≥ 2   soft wall V = εl (σ/r)⁶
 *
 * The chain is a polyprotein: `domains` copies of one domain template joined
 * N→C by a single 3.8 Å linker bond, like the (I27)n constructs used in AFM
 * experiments. Native contacts exist only inside a domain.
 *
 * Dynamics: overdamped Langevin (Brownian) dynamics, as in SOP-GPU:
 *   x(t+dt) = x(t) + (dt/ζ)·F + sqrt(2 kT dt/ζ)·ξ
 *
 * External forces:
 *   pins    up to MAX_PINS harmonic springs from chosen beads to targets that
 *           move linearly across a batch of substeps (hands, AFM tips);
 *           each spring force is capped so a fast hand cannot blow up the chain.
 *   home    a weak spring on the centre of mass (evaluated from the last
 *           readback), so a released chain drifts back to where it belongs.
 *   funnel  optional long-range pull on stretched native contacts
 *           (-εf·tanh((r-r0)/w)): a "time-lapse" bias that lets a released
 *           chain refold in seconds instead of milliseconds-to-minutes.
 *
 * Force evaluation is O(N) per step, like LAMMPS or SOP-GPU:
 *   bonds      i±1, explicit
 *   native     a fixed per-bead partner list (CSR), so the long-ranged funnel
 *              bias and the LJ tail need no distance search
 *   non-native repulsion only below 2σ: found through a spatial-hash cell
 *              list (cell edge 2σ, 27 neighbour cells), rebuilt every step
 *
 * Units: Å, kcal/mol. 1 kcal/(mol·Å) = 69.48 pN.
 */

export const KCAL_PER_MOL_A_TO_PN = 69.48;
export const KB_KCAL = 0.0019872;
export const MAX_PINS = 4;
/** No bead attached to this pin. */
export const PIN_NONE = -1;
export const LINKER_BOND = 3.8;
/** Hand colliders: capsules (bone segments) that push beads out of them. */
export const MAX_COLLIDERS = 48;
/** Bead radius seen by colliders (Å), collider stiffness and force cap. */
export const COLLIDER_BEAD_R = 1.5;
export const COLLIDER_K = 3; // kcal/(mol Å²)
export const COLLIDER_CAP = 40; // kcal/(mol Å)

/** Spatial hash of an integer cell, shared by the CPU and WGSL code. */
export function cellHash(cx: number, cy: number, cz: number, mask: number): number {
  return ((Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) >>> 0) & mask;
}
/** Hash table size: a power of two with room for every bead. */
export function hashSize(n: number): number {
  let h = 1024;
  while (h < 2 * n) h *= 2;
  return h;
}

export interface SopTopology {
  /** Total beads. */
  n: number;
  /** Beads per domain and number of domains. */
  domainLength: number;
  domains: number;
  /** Native bead positions, n × 4 (xyz + pad), chain axis along +x, centred. */
  native: Float32Array;
  /** domainLength² table: bonded or native-contact distance r0 inside a domain, 0 elsewhere. */
  domainR0: Float32Array;
  /** Native contacts over the whole chain as flattened i,j pairs. */
  contacts: Uint32Array;
  contactR0: Float32Array;
  /** Number of native contacts each bead takes part in. */
  contactsPerResidue: Uint16Array;
  /** Native partners per bead in CSR form: partners of i are natList[natStart[i]..natStart[i+1]) as (j, r0). */
  natStart: Uint32Array;
  natList: Float32Array;
  /** Native secondary structure per bead: 1 = β-strand or helix, 0 = coil. */
  ss: Uint8Array;
  /** Native N–C distance of the whole chain. */
  endToEnd0: number;
  /** Fully stretched length, (n-1) × mean bond length. */
  contourLength: number;
}

export interface SopParams {
  kT: number;
  contactEnergy: number; // εh
  repulsionEnergy: number; // εl
  sigma: number; // σ
  /** Harmonic bond constant, kcal/(mol Å²). */
  fenK: number;
  mobility: number; // dt/ζ, Å² per (kcal/mol)
  /** Per-bead home force (xyz, kcal/mol/Å), from the CoM spring; constant for a batch. */
  homeForce: Float32Array;
  /** Funnel bias strength εf (kcal/mol/Å per contact) and width w (Å); 0 = off. */
  funnel: number;
  funnelWidth: number;
  /** Bead index per pin, PIN_NONE if unused. */
  pinBead: Int32Array;
  /** Per pin: target xyz at the first substep, spring constant k. */
  pinTarget: Float32Array;
  /** Per pin: target velocity xyz per substep, force cap (kcal/mol/Å). */
  pinVel: Float32Array;
  /** Per collider: a.xyz, radius, b.xyz, 0 (local Å); the first colliderCount are live. */
  colliders: Float32Array;
  colliderCount: number;
}

export function createParams(): SopParams {
  return {
    kT: 0.6,
    contactEnergy: 1.5,
    repulsionEnergy: 1,
    sigma: 3.8,
    fenK: 20,
    mobility: 0.025,
    homeForce: new Float32Array(3),
    funnel: 0,
    funnelWidth: 8,
    pinBead: new Int32Array(MAX_PINS).fill(PIN_NONE),
    pinTarget: new Float32Array(4 * MAX_PINS),
    pinVel: new Float32Array(4 * MAX_PINS),
    colliders: new Float32Array(8 * MAX_COLLIDERS),
    colliderCount: 0,
  };
}

/** Pin targets at the last substep of a batch, for force readouts. */
export function pinTargetsAfter(p: SopParams, substeps: number, out: Float32Array): void {
  const s = Math.max(0, substeps - 1);
  for (let k = 0; k < MAX_PINS; k++) {
    for (let c = 0; c < 3; c++) out[4 * k + c] = p.pinTarget[4 * k + c] + p.pinVel[4 * k + c] * s;
    out[4 * k + 3] = p.pinTarget[4 * k + 3];
  }
}

/**
 * Build a chain of `domains` copies of one Cα trace. Each copy is turned about
 * the chain axis by the golden angle so the rod does not look stamped.
 */
export function buildTopology(ca: readonly number[], domains = 1, contactCutoff = 8): SopTopology {
  const L = ca.length / 3;
  const n = L * domains;
  // Orthonormal frame with ex along the domain's N→C vector.
  const nx = ca[0], ny = ca[1], nz = ca[2];
  const cx = ca[3 * (L - 1)], cy = ca[3 * (L - 1) + 1], cz = ca[3 * (L - 1) + 2];
  let ex = [cx - nx, cy - ny, cz - nz];
  const domainEnd = Math.hypot(ex[0], ex[1], ex[2]);
  ex = ex.map((v) => v / domainEnd);
  const helper = Math.abs(ex[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
  const ez = normalize(cross(ex, helper));
  const ey = cross(ez, ex);

  // Domain template in its own frame, N terminus at the origin.
  const tpl = new Float32Array(L * 3);
  for (let i = 0; i < L; i++) {
    const px = ca[3 * i] - nx, py = ca[3 * i + 1] - ny, pz = ca[3 * i + 2] - nz;
    tpl[3 * i] = px * ex[0] + py * ex[1] + pz * ex[2];
    tpl[3 * i + 1] = px * ey[0] + py * ey[1] + pz * ey[2];
    tpl[3 * i + 2] = px * ez[0] + py * ez[1] + pz * ez[2];
  }

  const domainR0 = new Float32Array(L * L);
  const tplContacts: number[] = [];
  const tplContactR0: number[] = [];
  let bondSum = 0;
  for (let i = 0; i < L; i++) {
    for (let j = i + 1; j < L; j++) {
      const r = Math.hypot(tpl[3 * i] - tpl[3 * j], tpl[3 * i + 1] - tpl[3 * j + 1], tpl[3 * i + 2] - tpl[3 * j + 2]);
      const isBond = j === i + 1;
      const isContact = j > i + 2 && r < contactCutoff;
      if (isBond) bondSum += r;
      if (isBond || isContact) domainR0[i * L + j] = domainR0[j * L + i] = r;
      if (isContact) {
        tplContacts.push(i, j);
        tplContactR0.push(r);
      }
    }
  }

  const native = new Float32Array(n * 4);
  const pitch = domainEnd + LINKER_BOND;
  const offset = -((domains - 1) * pitch + domainEnd) / 2;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let d = 0; d < domains; d++) {
    const c = Math.cos(d * golden), s = Math.sin(d * golden);
    for (let i = 0; i < L; i++) {
      const k = 4 * (d * L + i);
      const y = tpl[3 * i + 1], z = tpl[3 * i + 2];
      native[k] = tpl[3 * i] + offset + d * pitch;
      native[k + 1] = c * y - s * z;
      native[k + 2] = s * y + c * z;
    }
  }

  const nc = tplContactR0.length;
  const contacts = new Uint32Array(2 * nc * domains);
  const contactR0 = new Float32Array(nc * domains);
  const contactsPerResidue = new Uint16Array(n);
  for (let d = 0; d < domains; d++) {
    for (let k = 0; k < nc; k++) {
      const i = d * L + tplContacts[2 * k], j = d * L + tplContacts[2 * k + 1];
      contacts[2 * (d * nc + k)] = i;
      contacts[2 * (d * nc + k) + 1] = j;
      contactR0[d * nc + k] = tplContactR0[k];
      contactsPerResidue[i]++;
      contactsPerResidue[j]++;
    }
  }

  const natStart = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) natStart[i + 1] = natStart[i] + contactsPerResidue[i];
  const natList = new Float32Array(2 * natStart[n]);
  const fill = new Uint32Array(n);
  for (let k = 0; k < contactR0.length; k++) {
    const i = contacts[2 * k], j = contacts[2 * k + 1];
    let a = 2 * (natStart[i] + fill[i]++);
    natList[a] = j;
    natList[a + 1] = contactR0[k];
    a = 2 * (natStart[j] + fill[j]++);
    natList[a] = i;
    natList[a + 1] = contactR0[k];
  }
  const tplSS = secondaryStructure(tpl, L);
  const ss = new Uint8Array(n);
  for (let d = 0; d < domains; d++) ss.set(tplSS, d * L);

  return {
    n,
    domainLength: L,
    natStart,
    natList,
    ss,
    domains,
    native,
    domainR0,
    contacts,
    contactR0,
    contactsPerResidue,
    endToEnd0: native[4 * (n - 1)] - native[0],
    contourLength: bondSum * domains + LINKER_BOND * (domains - 1),
  };
}

/** A simulation backend for one chain. */
export interface SopEngine {
  readonly kind: 'webgpu' | 'cpu';
  /**
   * Queue `substeps` integration steps. Returns false when the backend is still
   * busy with earlier work and nothing was queued.
   */
  advance(substeps: number, params: SopParams): boolean;
  /** Latest positions (n × 4 floats). */
  readonly latest: Float32Array;
  /** Increments every time `latest` receives new data. */
  readonly version: number;
  /** Pin beads and targets (xyz, k) that belong to the state in `latest`. */
  readonly latestPinBead: Int32Array;
  readonly latestPinTarget: Float32Array;
  /** Total integration steps completed. */
  readonly stepCount: number;
  /** Wall time of the last batch, ms (submit to readback). */
  readonly lastBatchMs: number;
  reset(positions: Float32Array): void;
  dispose(): void;
}

/** Plain-JS reference implementation; also the fallback when WebGPU is missing. */
export class CpuSopEngine implements SopEngine {
  readonly kind = 'cpu' as const;
  readonly latest: Float32Array;
  readonly latestPinBead = new Int32Array(MAX_PINS).fill(PIN_NONE);
  readonly latestPinTarget = new Float32Array(4 * MAX_PINS);
  version = 0;
  stepCount = 0;
  lastBatchMs = 0;
  private bufA: Float32Array;
  private bufB: Float32Array;
  private force: Float32Array;
  private readonly cellHead: Int32Array;
  private readonly cellNext: Int32Array;
  private readonly buckets = new Int32Array(27);

  constructor(private readonly topo: SopTopology) {
    this.cellHead = new Int32Array(hashSize(topo.n));
    this.cellNext = new Int32Array(topo.n);
    this.bufA = new Float32Array(topo.n * 4);
    this.bufB = new Float32Array(topo.n * 4);
    this.force = new Float32Array(topo.n * 3);
    this.latest = new Float32Array(topo.n * 4);
    this.reset(topo.native);
  }

  reset(positions: Float32Array): void {
    this.bufA.set(positions);
    this.latest.set(positions);
    this.latestPinBead.fill(PIN_NONE);
    this.version++;
  }

  advance(substeps: number, p: SopParams): boolean {
    const t0 = performance.now();
    for (let s = 0; s < substeps; s++) {
      this.step(p, s);
      const t = this.bufA;
      this.bufA = this.bufB;
      this.bufB = t;
      this.stepCount++;
    }
    this.latest.set(this.bufA);
    this.latestPinBead.set(p.pinBead);
    pinTargetsAfter(p, substeps, this.latestPinTarget);
    this.lastBatchMs = performance.now() - t0;
    this.version++;
    return true;
  }

  private step(p: SopParams, sub: number): void {
    const topo = this.topo;
    const n = topo.n, L = topo.domainLength, tbl = topo.domainR0;
    const { natStart, natList } = topo;
    const src = this.bufA, dst = this.bufB, f = this.force;
    const sigma2 = p.sigma * p.sigma;
    const repCut2 = 4 * sigma2;
    const cell = 2 * p.sigma;
    const noise = Math.sqrt(2 * p.kT * p.mobility);
    const head = this.cellHead, next = this.cellNext, mask = head.length - 1;
    const buckets = this.buckets;

    // Cell list: linked lists through a spatial hash.
    head.fill(-1);
    for (let i = 0; i < n; i++) {
      const h = cellHash(
        Math.floor(src[4 * i] / cell), Math.floor(src[4 * i + 1] / cell), Math.floor(src[4 * i + 2] / cell), mask,
      );
      next[i] = head[h];
      head[h] = i;
    }

    for (let i = 0; i < n; i++) {
      const xi = src[4 * i], yi = src[4 * i + 1], zi = src[4 * i + 2];
      const di = (i / L) | 0, li = i - di * L;
      let fx = p.homeForce[0], fy = p.homeForce[1], fz = p.homeForce[2];

      // Bonds.
      for (let j = i - 1; j <= i + 1; j += 2) {
        if (j < 0 || j >= n) continue;
        const dj = (j / L) | 0;
        const r0 = dj === di ? tbl[li * L + (j - dj * L)] : LINKER_BOND;
        const dx = xi - src[4 * j], dy = yi - src[4 * j + 1], dz = zi - src[4 * j + 2];
        const rr = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz), 1e-2);
        const fOverR = (-p.fenK * (rr - r0)) / rr;
        fx += fOverR * dx;
        fy += fOverR * dy;
        fz += fOverR * dz;
      }

      // Native contacts (LJ 12-6 + optional funnel bias), no distance search.
      for (let a = natStart[i]; a < natStart[i + 1]; a++) {
        const j = natList[2 * a], r0 = natList[2 * a + 1];
        const dx = xi - src[4 * j], dy = yi - src[4 * j + 1], dz = zi - src[4 * j + 2];
        const r2 = Math.max(dx * dx + dy * dy + dz * dz, 1e-4);
        const s2 = (r0 * r0) / Math.max(r2, 4);
        const s6 = s2 * s2 * s2;
        let fOverR = ((12 * p.contactEnergy) / r2) * (s6 * s6 - s6);
        if (p.funnel > 0) {
          const rr = Math.sqrt(r2);
          if (rr > r0) fOverR -= (p.funnel * Math.tanh((rr - r0) / p.funnelWidth)) / rr;
        }
        fx += fOverR * dx;
        fy += fOverR * dy;
        fz += fOverR * dz;
      }

      // Non-native repulsion from the 27 neighbour cells.
      const cx = Math.floor(xi / cell), cy = Math.floor(yi / cell), cz = Math.floor(zi / cell);
      let nb = 0;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (let oz = -1; oz <= 1; oz++) {
            const h = cellHash(cx + ox, cy + oy, cz + oz, mask);
            let seen = false;
            for (let q = 0; q < nb; q++) if (buckets[q] === h) seen = true;
            if (seen) continue; // two cells hashed to one bucket: visit it once
            buckets[nb++] = h;
            for (let j = head[h]; j >= 0; j = next[j]) {
              const dij = i > j ? i - j : j - i;
              if (dij <= 1) continue;
              const dj = (j / L) | 0;
              if (dj === di && tbl[li * L + (j - dj * L)] > 0) continue; // native pair
              const dx = xi - src[4 * j], dy = yi - src[4 * j + 1], dz = zi - src[4 * j + 2];
              const r2 = dx * dx + dy * dy + dz * dz;
              if (r2 >= repCut2) continue;
              const s2 = sigma2 / Math.max(r2, 4);
              const s6 = s2 * s2 * s2;
              const fOverR = ((6 * p.repulsionEnergy) / Math.max(r2, 4)) * s6;
              fx += fOverR * dx;
              fy += fOverR * dy;
              fz += fOverR * dz;
            }
          }
        }
      }

      // Hand colliders: push the bead out of every capsule it overlaps.
      for (let c = 0; c < p.colliderCount; c++) {
        const C = p.colliders, o = 8 * c;
        const abx = C[o + 4] - C[o], aby = C[o + 5] - C[o + 1], abz = C[o + 6] - C[o + 2];
        const apx = xi - C[o], apy = yi - C[o + 1], apz = zi - C[o + 2];
        const ab2 = abx * abx + aby * aby + abz * abz;
        const t = ab2 > 1e-6 ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / ab2)) : 0;
        const dx = apx - t * abx, dy = apy - t * aby, dz = apz - t * abz;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const pen = C[o + 3] + COLLIDER_BEAD_R - dist;
        if (pen <= 0 || dist < 1e-4) continue;
        const mag = Math.min(COLLIDER_K * pen, COLLIDER_CAP) / dist;
        fx += mag * dx;
        fy += mag * dy;
        fz += mag * dz;
      }

      for (let k = 0; k < MAX_PINS; k++) {
        if (p.pinBead[k] !== i) continue;
        const t = 4 * k;
        const kp = p.pinTarget[t + 3];
        let px = kp * (p.pinTarget[t] + p.pinVel[t] * sub - xi);
        let py = kp * (p.pinTarget[t + 1] + p.pinVel[t + 1] * sub - yi);
        let pz = kp * (p.pinTarget[t + 2] + p.pinVel[t + 2] * sub - zi);
        const mag = Math.hypot(px, py, pz);
        const cap = p.pinVel[t + 3];
        if (mag > cap) {
          px *= cap / mag;
          py *= cap / mag;
          pz *= cap / mag;
        }
        fx += px;
        fy += py;
        fz += pz;
      }
      f[3 * i] = fx;
      f[3 * i + 1] = fy;
      f[3 * i + 2] = fz;
    }
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        let dxs = p.mobility * f[3 * i + c] + noise * gaussian();
        if (dxs > 1) dxs = 1;
        else if (dxs < -1) dxs = -1;
        dst[4 * i + c] = src[4 * i + c] + dxs;
      }
    }
  }

  dispose(): void {}
}

let spare = 0;
let hasSpare = false;
function gaussian(): number {
  if (hasSpare) {
    hasSpare = false;
    return spare;
  }
  const u = Math.random() || 1e-12;
  const v = Math.random();
  const m = Math.sqrt(-2 * Math.log(u));
  spare = m * Math.sin(2 * Math.PI * v);
  hasSpare = true;
  return m * Math.cos(2 * Math.PI * v);
}

/**
 * Secondary structure from Cα geometry alone: a residue is in a β-strand when
 * the chain is extended there (d(i-1,i+1) > 6 Å) and another strand runs
 * alongside (a Cα within 5.5 Å, |i-j| > 2); helices from the i→i+3 / i→i+4
 * spacings. Runs shorter than 3 are dropped. On I27 this finds strands A'–G.
 */
function secondaryStructure(tpl: Float32Array, L: number): Uint8Array {
  const d = (a: number, b: number) =>
    Math.hypot(tpl[3 * a] - tpl[3 * b], tpl[3 * a + 1] - tpl[3 * b + 1], tpl[3 * a + 2] - tpl[3 * b + 2]);
  const ss = new Uint8Array(L);
  for (let i = 1; i < L - 1; i++) {
    if (d(i - 1, i + 1) <= 6) continue;
    for (let j = 0; j < L; j++) {
      if (Math.abs(i - j) > 2 && d(i, j) < 5.5) {
        ss[i] = 1;
        break;
      }
    }
  }
  for (let i = 0; i + 4 < L; i++) {
    const d3 = d(i, i + 3), d4 = d(i, i + 4);
    if (d3 > 4.6 && d3 < 5.6 && d4 > 5.5 && d4 < 6.6) ss.fill(1, i, i + 5);
  }
  for (let i = 0; i < L; ) {
    let j = i;
    while (j < L && ss[j] === ss[i]) j++;
    if (ss[i] && j - i < 3) ss.fill(0, i, j);
    i = j;
  }
  return ss;
}

function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(a: number[]): number[] {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}
