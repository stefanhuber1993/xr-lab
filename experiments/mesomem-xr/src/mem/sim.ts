/**
 * MesoMem (Sillano, Marrink & Idema) one-particle-thick membrane model, CPU.
 *
 * Every bead i has a position r_i and a unit director n_i (the local membrane
 * normal). Pair energy, as in lammps-live `mesomem.py::energy_terms`:
 *
 *   U_iso   r < σ:  ε[(σ/r)^4 − 2(σ/r)^2]           (soft 4-2 core)
 *           σ ≤ r < rc: −ε cos(g)^(2ζ), g = (π/2)(r−σ)/(rc−σ)
 *   w(r)    exp(r² / (a² ((r/wc)^4 − 1))), a = wc/2, 0 outside wc
 *   U_tilt  (k_tilt/2)[(n_i·r̂ + s)² + (n_j·r̂ − s)²] w
 *   U_splay (k_splay/2)(n_i·n_j − 1 + 2s²)² w,  s = r c0 / 2
 *   r̂ = (r_i − r_j)/r
 *
 * Units: LJ-reduced (σ = ε = m = 1). Positions/velocities are in σ and σ/τ.
 *
 * Dynamics: Langevin (BAOAB splitting) on translations and on the director's
 * angular velocity ω (⊥ n, inertia I). The director is rotated by ω and
 * renormalised.
 */

export interface FFParams {
  kTilt: number;
  kSplay: number;
  zeta: number;
  c0: number;
  rc: number;
  wc: number;
  splaySym: number;
}

export const DEFAULT_FF: FFParams = { kTilt: 12, kSplay: 1, zeta: 5, c0: 0, rc: 2.5, wc: 2, splaySym: 0 };

const HALF_PI = Math.PI / 2;

/** Gaussian random numbers (Box–Muller, cached pair). */
let gaussSpare = 0;
let hasSpare = false;
export function gauss(): number {
  if (hasSpare) {
    hasSpare = false;
    return gaussSpare;
  }
  let u = 0;
  while (u < 1e-12) u = Math.random();
  const v = Math.random();
  const m = Math.sqrt(-2 * Math.log(u));
  gaussSpare = m * Math.sin(2 * Math.PI * v);
  hasSpare = true;
  return m * Math.cos(2 * Math.PI * v);
}

export class MembraneSim {
  n = 0;
  pos = new Float64Array(0);
  vel = new Float64Array(0);
  dir = new Float64Array(0);
  omg = new Float64Array(0);
  frc = new Float64Array(0);
  trq = new Float64Array(0);
  /** Per-bead potential energy (half of each pair), filled when `wantEnergy`. */
  epot = new Float64Array(0);

  /** Box edge lengths (σ) and which axes are periodic. Non-periodic axes are open. */
  readonly L = new Float64Array([0, 0, 0]);
  readonly periodic = [false, false, false];

  ff: FFParams = { ...DEFAULT_FF };
  mass = 1;
  inertia = 0.4;
  gamma = 1; // translational friction, 1/τ
  gammaR = 1; // rotational friction, 1/τ
  kT = 0.05;
  dt = 0.01;
  /** Safety caps on |v| (σ/τ) and |ω| (1/τ): hands can inject huge impulses. */
  vmax = 6;
  wmax = 25;

  /** Energy terms of the last force evaluation with wantEnergy (whole system). */
  eIso = 0;
  eTilt = 0;
  eSplay = 0;
  wantEnergy = false;

  /** Called after pair forces at every step; add external forces/torques here. */
  external: ((sim: MembraneSim, frac: number) => void) | null = null;

  // cell list
  private cellHead = new Int32Array(0);
  private cellNext = new Int32Array(0);
  private nc = [1, 1, 1];
  private cs = [1, 1, 1];
  private lo = [0, 0, 0];

  resize(n: number): void {
    this.n = n;
    this.pos = new Float64Array(3 * n);
    this.vel = new Float64Array(3 * n);
    this.dir = new Float64Array(3 * n);
    this.omg = new Float64Array(3 * n);
    this.frc = new Float64Array(3 * n);
    this.trq = new Float64Array(3 * n);
    this.epot = new Float64Array(n);
    this.cellNext = new Int32Array(n);
  }

  // --------------------------------------------------------------- forces

  computeForces(): void {
    const { n, frc, trq } = this;
    frc.fill(0);
    trq.fill(0);
    this.eIso = this.eTilt = this.eSplay = 0;
    if (this.wantEnergy) this.epot.fill(0);
    if (n < 2) return;
    if (!this.buildCells()) this.bruteForce();
    else this.cellForce();
  }

  private minImage(d: number, a: number): number {
    if (!this.periodic[a]) return d;
    const L = this.L[a];
    return d - L * Math.round(d / L);
  }

  private bruteForce(): void {
    const { n, pos } = this;
    const rc = this.ff.rc;
    const rc2 = rc * rc;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = this.minImage(pos[3 * i] - pos[3 * j], 0);
        const dy = this.minImage(pos[3 * i + 1] - pos[3 * j + 1], 1);
        const dz = this.minImage(pos[3 * i + 2] - pos[3 * j + 2], 2);
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 < rc2 && r2 > 1e-12) this.pair(i, j, dx, dy, dz, r2);
      }
    }
  }

  /** Builds a cell list if worthwhile; false → caller uses brute force. */
  private buildCells(): boolean {
    const { n, pos } = this;
    if (n < 96) return false;
    const rc = Math.max(this.ff.rc, this.ff.wc, 1e-3);
    let total = 1;
    for (let a = 0; a < 3; a++) {
      let lo: number, len: number;
      if (this.periodic[a]) {
        lo = 0;
        len = this.L[a];
      } else {
        lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i < n; i++) {
          const v = pos[3 * i + a];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        len = Math.max(hi - lo, 1e-6);
      }
      let nc = Math.max(1, Math.floor(len / rc));
      if (this.periodic[a] && nc < 3) return false;
      nc = Math.min(nc, 64);
      this.nc[a] = nc;
      this.cs[a] = len / nc;
      this.lo[a] = lo;
      total *= nc;
    }
    if (this.cellHead.length < total) this.cellHead = new Int32Array(total);
    this.cellHead.fill(-1, 0, total);
    for (let i = 0; i < n; i++) {
      const c = this.cellOf(i);
      this.cellNext[i] = this.cellHead[c];
      this.cellHead[c] = i;
    }
    return true;
  }

  private cellIdx(v: number, a: number): number {
    let k = Math.floor((v - this.lo[a]) / this.cs[a]);
    const nc = this.nc[a];
    if (this.periodic[a]) k = ((k % nc) + nc) % nc;
    else k = k < 0 ? 0 : k >= nc ? nc - 1 : k;
    return k;
  }

  private cellOf(i: number): number {
    const p = this.pos;
    const cx = this.cellIdx(p[3 * i], 0);
    const cy = this.cellIdx(p[3 * i + 1], 1);
    const cz = this.cellIdx(p[3 * i + 2], 2);
    return (cz * this.nc[1] + cy) * this.nc[0] + cx;
  }

  private cellForce(): void {
    const { pos, nc, cellHead, cellNext } = this;
    const rc = this.ff.rc;
    const rc2 = rc * rc;
    const [nx, ny, nz] = nc;
    for (let cz = 0; cz < nz; cz++)
      for (let cy = 0; cy < ny; cy++)
        for (let cx = 0; cx < nx; cx++) {
          const c = (cz * ny + cy) * nx + cx;
          for (let i = cellHead[c]; i >= 0; i = cellNext[i]) {
            const xi = pos[3 * i], yi = pos[3 * i + 1], zi = pos[3 * i + 2];
            for (let oz = -1; oz <= 1; oz++) {
              let z = cz + oz;
              if (z < 0 || z >= nz) {
                if (!this.periodic[2] || nz < 3) continue;
                z = (z + nz) % nz;
              }
              for (let oy = -1; oy <= 1; oy++) {
                let y = cy + oy;
                if (y < 0 || y >= ny) {
                  if (!this.periodic[1] || ny < 3) continue;
                  y = (y + ny) % ny;
                }
                for (let ox = -1; ox <= 1; ox++) {
                  let x = cx + ox;
                  if (x < 0 || x >= nx) {
                    if (!this.periodic[0] || nx < 3) continue;
                    x = (x + nx) % nx;
                  }
                  const c2 = (z * ny + y) * nx + x;
                  for (let j = cellHead[c2]; j >= 0; j = cellNext[j]) {
                    if (j <= i) continue;
                    const dx = this.minImage(xi - pos[3 * j], 0);
                    const dy = this.minImage(yi - pos[3 * j + 1], 1);
                    const dz = this.minImage(zi - pos[3 * j + 2], 2);
                    const r2 = dx * dx + dy * dy + dz * dz;
                    if (r2 < rc2 && r2 > 1e-12) this.pair(i, j, dx, dy, dz, r2);
                  }
                }
              }
            }
          }
        }
  }

  /** One pair; d = r_i − r_j (minimum image). Adds forces and torques. */
  private pair(i: number, j: number, dx: number, dy: number, dz: number, r2: number): void {
    const p = this.ff;
    const frc = this.frc, trq = this.trq, dir = this.dir;
    const r = Math.sqrt(r2);
    const ir = 1 / r;
    const hx = dx * ir, hy = dy * ir, hz = dz * ir;

    // isotropic
    let dUdr = 0;
    let eIso = 0;
    if (r < 1) {
      const t2 = 1 / r2;
      eIso = t2 * t2 - 2 * t2;
      dUdr = (-4 * t2 * t2 + 4 * t2) * ir;
    } else if (p.rc > 1) {
      const k = HALF_PI / (p.rc - 1);
      const g = (r - 1) * k;
      const c = Math.cos(g);
      const cp = Math.pow(c, 2 * p.zeta - 1);
      eIso = -cp * c;
      dUdr = 2 * p.zeta * cp * Math.sin(g) * k;
    }
    let fx = -dUdr * hx, fy = -dUdr * hy, fz = -dUdr * hz;

    // orientational
    let eT = 0, eS = 0;
    const wc = p.wc;
    if (wc > 0 && r < wc) {
      const wc2 = wc * wc;
      const x2 = r2 / wc2;
      const D = x2 * x2 - 1;
      if (D < -1e-12) {
        const a2 = 0.25 * wc2;
        const w = Math.exp(r2 / (a2 * D));
        if (w > 1e-12) {
          // d ln w / dr = 2r/(a² D) − r²·(4r³/wc⁴)/(a² D²)
          const dlnw = (2 * r) / (a2 * D) - (4 * r2 * r2 * r) / (wc2 * wc2 * a2 * D * D);
          const dw = w * dlnw;
          const i3 = 3 * i, j3 = 3 * j;
          const nix = dir[i3], niy = dir[i3 + 1], niz = dir[i3 + 2];
          const njx = dir[j3], njy = dir[j3 + 1], njz = dir[j3 + 2];
          const ai = nix * hx + niy * hy + niz * hz;
          const aj = njx * hx + njy * hy + njz * hz;
          const b = nix * njx + niy * njy + niz * njz;
          const sym = p.splaySym;
          const beff = (1 - sym) * b + sym * Math.abs(b);
          const dbeff = 1 - sym + sym * (b >= 0 ? 1 : -1);
          const s = 0.5 * r * p.c0;
          const ti = ai + s, tj = aj - s;
          const sp = beff - 1 + 2 * s * s;
          eT = 0.5 * p.kTilt * (ti * ti + tj * tj);
          eS = 0.5 * p.kSplay * sp * sp;
          const phi = eT + eS;
          const dai = p.kTilt * ti, daj = p.kTilt * tj;
          const dPdr = 0.5 * p.c0 * (p.kTilt * (ti - tj) + 4 * p.kSplay * sp * s);
          const radial = w * dPdr + phi * dw;
          const wi = w * ir;
          // dV/dd
          const gx = wi * (dai * (nix - ai * hx) + daj * (njx - aj * hx)) + hx * radial;
          const gy = wi * (dai * (niy - ai * hy) + daj * (njy - aj * hy)) + hy * radial;
          const gz = wi * (dai * (niz - ai * hz) + daj * (njz - aj * hz)) + hz * radial;
          fx -= gx; fy -= gy; fz -= gz;
          // generalized forces on directors: −∂V/∂n
          const ss = p.kSplay * sp * dbeff;
          const gix = -w * (dai * hx + ss * njx), giy = -w * (dai * hy + ss * njy), giz = -w * (dai * hz + ss * njz);
          const gjx = -w * (daj * hx + ss * nix), gjy = -w * (daj * hy + ss * niy), gjz = -w * (daj * hz + ss * niz);
          trq[i3] += niy * giz - niz * giy;
          trq[i3 + 1] += niz * gix - nix * giz;
          trq[i3 + 2] += nix * giy - niy * gix;
          trq[j3] += njy * gjz - njz * gjy;
          trq[j3 + 1] += njz * gjx - njx * gjz;
          trq[j3 + 2] += njx * gjy - njy * gjx;
          eT *= w;
          eS *= w;
        } else {
          eT = 0;
        }
      }
    }
    frc[3 * i] += fx; frc[3 * i + 1] += fy; frc[3 * i + 2] += fz;
    frc[3 * j] -= fx; frc[3 * j + 1] -= fy; frc[3 * j + 2] -= fz;
    if (this.wantEnergy) {
      this.eIso += eIso;
      this.eTilt += eT;
      this.eSplay += eS;
      const e = 0.5 * (eIso + eT + eS);
      this.epot[i] += e;
      this.epot[j] += e;
    }
  }

  // ----------------------------------------------------------- integration

  private rotateDirectors(h: number): void {
    const { n, dir, omg } = this;
    for (let i = 0; i < n; i++) {
      const k = 3 * i;
      const nx = dir[k], ny = dir[k + 1], nz = dir[k + 2];
      const wx = omg[k], wy = omg[k + 1], wz = omg[k + 2];
      // n += (ω × n) h, twice for a better rotation (midpoint), then normalise
      const mx = nx + 0.5 * h * (wy * nz - wz * ny);
      const my = ny + 0.5 * h * (wz * nx - wx * nz);
      const mz = nz + 0.5 * h * (wx * ny - wy * nx);
      let ox = nx + h * (wy * mz - wz * my);
      let oy = ny + h * (wz * mx - wx * mz);
      let oz = nz + h * (wx * my - wy * mx);
      const inv = 1 / Math.hypot(ox, oy, oz);
      ox *= inv; oy *= inv; oz *= inv;
      dir[k] = ox; dir[k + 1] = oy; dir[k + 2] = oz;
      // keep ω ⊥ n (spin about the axis does nothing for an axisymmetric bead)
      const par = wx * ox + wy * oy + wz * oz;
      omg[k] = wx - par * ox; omg[k + 1] = wy - par * oy; omg[k + 2] = wz - par * oz;
    }
  }

  private wrap(): void {
    const { n, pos, L } = this;
    for (let a = 0; a < 3; a++) {
      if (!this.periodic[a]) continue;
      const La = L[a];
      for (let i = 0; i < n; i++) {
        const v = pos[3 * i + a];
        if (v < 0 || v >= La) pos[3 * i + a] = v - La * Math.floor(v / La);
      }
    }
  }

  /** Forces must be current before the first step (call computeForces once after setup). */
  step(frac = 1): void {
    const { n, pos, vel, omg, frc, trq, dt } = this;
    const hdt = 0.5 * dt;
    const im = 1 / this.mass, iI = 1 / this.inertia;
    // B
    for (let k = 0; k < 3 * n; k++) {
      vel[k] += hdt * im * frc[k];
      omg[k] += hdt * iI * trq[k];
    }
    // A
    for (let k = 0; k < 3 * n; k++) pos[k] += hdt * vel[k];
    this.rotateDirectors(hdt);
    // O
    const c1 = Math.exp(-this.gamma * dt);
    const c2 = Math.sqrt(Math.max(0, (1 - c1 * c1) * this.kT * im));
    const r1 = Math.exp(-this.gammaR * dt);
    const r2 = Math.sqrt(Math.max(0, (1 - r1 * r1) * this.kT * iI));
    const noisy = this.kT > 0;
    for (let k = 0; k < 3 * n; k++) {
      vel[k] = c1 * vel[k] + (noisy ? c2 * gauss() : 0);
      omg[k] = r1 * omg[k] + (noisy ? r2 * gauss() : 0);
    }
    // A
    for (let k = 0; k < 3 * n; k++) pos[k] += hdt * vel[k];
    this.rotateDirectors(hdt);
    this.wrap();
    // forces
    this.computeForces();
    if (this.external) this.external(this, frac);
    // B
    for (let k = 0; k < 3 * n; k++) {
      vel[k] += hdt * im * frc[k];
      omg[k] += hdt * iI * trq[k];
    }
    this.clampSpeeds();
  }

  private clampSpeeds(): void {
    const { n, vel, omg } = this;
    const v2 = this.vmax * this.vmax, w2 = this.wmax * this.wmax;
    for (let i = 0; i < n; i++) {
      const k = 3 * i;
      const a = vel[k] * vel[k] + vel[k + 1] * vel[k + 1] + vel[k + 2] * vel[k + 2];
      if (a > v2) {
        const f = this.vmax / Math.sqrt(a);
        vel[k] *= f; vel[k + 1] *= f; vel[k + 2] *= f;
      }
      const b = omg[k] * omg[k] + omg[k + 1] * omg[k + 1] + omg[k + 2] * omg[k + 2];
      if (b > w2) {
        const f = this.wmax / Math.sqrt(b);
        omg[k] *= f; omg[k + 1] *= f; omg[k + 2] *= f;
      }
    }
  }

  kinetic(): number {
    let e = 0;
    const { n, vel, omg } = this;
    for (let k = 0; k < 3 * n; k++) e += 0.5 * this.mass * vel[k] * vel[k] + 0.5 * this.inertia * omg[k] * omg[k];
    return e;
  }

  potential(): number {
    const was = this.wantEnergy;
    this.wantEnergy = true;
    this.computeForces();
    this.wantEnergy = was;
    return this.eIso + this.eTilt + this.eSplay;
  }

  /** Remove centre-of-mass drift (useful after setup). */
  zeroMomentum(): void {
    const { n, vel } = this;
    for (let a = 0; a < 3; a++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += vel[3 * i + a];
      s /= Math.max(1, n);
      for (let i = 0; i < n; i++) vel[3 * i + a] -= s;
    }
  }
}
