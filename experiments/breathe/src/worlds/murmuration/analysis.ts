/**
 * CPU flock statistics from a subsample of the readback, for sound.
 * Pure TS: used at runtime and by the Node harness.
 */
export const SUB_MAX = 1024;

export class FlockAnalysis {
  /** Subsample: positions and unit headings. */
  readonly px = new Float32Array(SUB_MAX);
  readonly py = new Float32Array(SUB_MAX);
  readonly pz = new Float32Array(SUB_MAX);
  readonly hx = new Float32Array(SUB_MAX);
  readonly hy = new Float32Array(SUB_MAX);
  readonly hz = new Float32Array(SUB_MAX);
  private prevX = new Float32Array(SUB_MAX);
  private prevY = new Float32Array(SUB_MAX);
  private prevZ = new Float32Array(SUB_MAX);
  private hasPrev = false;
  count = 0;

  // results
  cx = 0; cy = 0; cz = 0;
  /** RMS distance from the centroid (m). */
  spread = 0;
  /** RMS angle of the flock from straight up, as seen by the viewer (rad). */
  angSpread = 0;
  /** |mean heading| 0..1. */
  polar = 0;
  mhx = 0; mhy = 0; mhz = 1;
  /** Angular velocity of the mean heading (rad/s). */
  turnRate = 0;
  /** Mean speed from displacement between analyses (m/s). */
  speed = 0;

  // k-means (3 clusters)
  readonly kx = new Float32Array([-10, 0, 10]);
  readonly ky = new Float32Array([27, 27, 27]);
  readonly kz = new Float32Array([0, 8, -4]);
  readonly kn = new Float32Array(3);
  readonly kr = new Float32Array(3);
  private lab = new Uint8Array(SUB_MAX);

  /** Call after filling px..hz[0..count). dtSince = seconds since the last analyse(). */
  analyse(dtSince: number): void {
    const n = this.count;
    if (n === 0) return;
    let sx = 0, sy = 0, sz = 0, hx = 0, hy = 0, hz = 0;
    for (let i = 0; i < n; i++) {
      sx += this.px[i]; sy += this.py[i]; sz += this.pz[i];
      hx += this.hx[i]; hy += this.hy[i]; hz += this.hz[i];
    }
    this.cx = sx / n; this.cy = sy / n; this.cz = sz / n;
    let s2 = 0, a2 = 0, disp = 0;
    for (let i = 0; i < n; i++) {
      const dx = this.px[i] - this.cx, dy = this.py[i] - this.cy, dz = this.pz[i] - this.cz;
      s2 += dx * dx + dy * dy + dz * dz;
      const r = Math.hypot(this.px[i], this.py[i], this.pz[i]) + 1e-6;
      const ang = Math.acos(Math.max(-1, Math.min(1, this.py[i] / r)));
      a2 += ang * ang;
      if (this.hasPrev) disp += Math.hypot(this.px[i] - this.prevX[i], this.py[i] - this.prevY[i], this.pz[i] - this.prevZ[i]);
    }
    this.spread = Math.sqrt(s2 / n);
    this.angSpread = Math.sqrt(a2 / n);
    if (this.hasPrev && dtSince > 1e-3) this.speed = disp / n / dtSince;
    this.prevX.set(this.px); this.prevY.set(this.py); this.prevZ.set(this.pz);
    this.hasPrev = true;
    const pl = Math.hypot(hx, hy, hz);
    this.polar = pl / n;
    const nx = hx / (pl + 1e-9), ny = hy / (pl + 1e-9), nz = hz / (pl + 1e-9);
    if (dtSince > 1e-3) {
      const dot = Math.max(-1, Math.min(1, nx * this.mhx + ny * this.mhy + nz * this.mhz));
      this.turnRate = Math.acos(dot) / dtSince;
    }
    this.mhx = nx; this.mhy = ny; this.mhz = nz;
  }

  /** A few Lloyd iterations, warm-started from the last centroids. */
  kmeans(iters = 3): void {
    const n = this.count;
    if (n < 3) return;
    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < n; i++) {
        let best = 0, bd = Infinity;
        for (let k = 0; k < 3; k++) {
          const d = (this.px[i] - this.kx[k]) ** 2 + (this.py[i] - this.ky[k]) ** 2 + (this.pz[i] - this.kz[k]) ** 2;
          if (d < bd) { bd = d; best = k; }
        }
        this.lab[i] = best;
      }
      for (let k = 0; k < 3; k++) this.kn[k] = 0;
      let ax0 = 0, ay0 = 0, az0 = 0, ax1 = 0, ay1 = 0, az1 = 0, ax2 = 0, ay2 = 0, az2 = 0;
      for (let i = 0; i < n; i++) {
        const k = this.lab[i];
        this.kn[k]++;
        if (k === 0) { ax0 += this.px[i]; ay0 += this.py[i]; az0 += this.pz[i]; }
        else if (k === 1) { ax1 += this.px[i]; ay1 += this.py[i]; az1 += this.pz[i]; }
        else { ax2 += this.px[i]; ay2 += this.py[i]; az2 += this.pz[i]; }
      }
      const upd = (k: number, x: number, y: number, z: number) => {
        if (this.kn[k] > 0) { this.kx[k] = x / this.kn[k]; this.ky[k] = y / this.kn[k]; this.kz[k] = z / this.kn[k]; }
        else { // empty cluster: re-seed at a random-ish member
          const j = (Math.floor(n * 0.37 * (k + 1))) % n;
          this.kx[k] = this.px[j]; this.ky[k] = this.py[j]; this.kz[k] = this.pz[j];
        }
      };
      upd(0, ax0, ay0, az0); upd(1, ax1, ay1, az1); upd(2, ax2, ay2, az2);
    }
    for (let k = 0; k < 3; k++) this.kr[k] = 0;
    for (let i = 0; i < n; i++) {
      const k = this.lab[i];
      this.kr[k] += (this.px[i] - this.kx[k]) ** 2 + (this.py[i] - this.ky[k]) ** 2 + (this.pz[i] - this.kz[k]) ** 2;
    }
    for (let k = 0; k < 3; k++) this.kr[k] = this.kn[k] > 0 ? Math.sqrt(this.kr[k] / this.kn[k]) : 0;
  }
}
