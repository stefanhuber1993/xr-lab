/**
 * Main axis of 3D motion: exponentially windowed covariance (window tau) of
 * zero-mean (high-passed) samples, and its dominant eigenvector by power
 * iteration, warm-started from the last answer so a couple of iterations per
 * sample are enough. Sign: continuous in time, and oriented so the axis points
 * along `upHint` (inhale = belly rises = +world up).
 */
export class MotionAxis {
  /** Covariance, symmetric: xx xy xz yy yz zz. */
  private c = new Float64Array(6);
  /** Current unit axis (sign-fixed). */
  readonly axis = new Float64Array([0, 1, 0]);
  private v = new Float64Array([0, 1, 0]);
  private sign = 1;
  private age = 0;
  readonly upHint = new Float64Array([0, 1, 0]);

  constructor(private readonly tau: number) {}

  reset(): void {
    this.c.fill(0);
    this.age = 0;
    this.v.set(this.upHint);
    this.axis.set(this.upHint);
    this.sign = 1;
  }

  /** Fraction of variance along the axis (1 = pure line motion). */
  linearity = 0;

  push(x: number, y: number, z: number, dt: number): void {
    this.age += dt;
    // Before the window fills, average uniformly; then exponential.
    const a = Math.max(dt / this.tau, dt / Math.max(this.age, dt));
    const c = this.c;
    c[0] += a * (x * x - c[0]);
    c[1] += a * (x * y - c[1]);
    c[2] += a * (x * z - c[2]);
    c[3] += a * (y * y - c[3]);
    c[4] += a * (y * z - c[4]);
    c[5] += a * (z * z - c[5]);
    if (this.age < 2) return; // keep the hint until there is some data
    const v = this.v;
    for (let it = 0; it < 2; it++) {
      const nx = c[0] * v[0] + c[1] * v[1] + c[2] * v[2];
      const ny = c[1] * v[0] + c[3] * v[1] + c[4] * v[2];
      const nz = c[2] * v[0] + c[4] * v[1] + c[5] * v[2];
      const n = Math.hypot(nx, ny, nz);
      if (n < 1e-18) return;
      // Continuity: never let the iteration flip the vector.
      const s = nx * v[0] + ny * v[1] + nz * v[2] < 0 ? -1 : 1;
      v[0] = (s * nx) / n; v[1] = (s * ny) / n; v[2] = (s * nz) / n;
    }
    const tr = c[0] + c[3] + c[5];
    const lam = v[0] * (c[0] * v[0] + c[1] * v[1] + c[2] * v[2]) +
      v[1] * (c[1] * v[0] + c[3] * v[1] + c[4] * v[2]) +
      v[2] * (c[2] * v[0] + c[4] * v[1] + c[5] * v[2]);
    this.linearity = tr > 0 ? lam / tr : 0;
    // Orientation: only re-decide the sign when the axis clearly has an up component.
    const up = v[0] * this.upHint[0] + v[1] * this.upHint[1] + v[2] * this.upHint[2];
    if (Math.abs(up) > 0.3) this.sign = up < 0 ? -1 : 1;
    this.axis[0] = this.sign * v[0];
    this.axis[1] = this.sign * v[1];
    this.axis[2] = this.sign * v[2];
  }
}
