/**
 * 2nd-order Butterworth biquads (RBJ cookbook, Q = 1/sqrt 2), transposed
 * direct form II, float64. Like scipy.signal.butter(2, fc, fs=fs) + lfilter,
 * one sample at a time.
 */
export class Biquad {
  private b0 = 0; private b1 = 0; private b2 = 0;
  private a1 = 0; private a2 = 0;
  private z1 = 0; private z2 = 0;
  private dcGain = 1;

  fc = 0;

  constructor(readonly kind: 'lowpass' | 'highpass', fc: number, readonly fs: number) {
    this.design(fc);
  }

  /** (Re)compute coefficients; the state is kept, so slow changes are seamless. */
  design(fc: number): void {
    this.fc = fc;
    const fs = this.fs;
    const kind = this.kind;
    const w0 = (2 * Math.PI * fc) / fs;
    const cw = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    if (kind === 'lowpass') {
      this.b0 = (1 - cw) / 2 / a0;
      this.b1 = (1 - cw) / a0;
      this.b2 = this.b0;
      this.dcGain = 1;
    } else {
      this.b0 = (1 + cw) / 2 / a0;
      this.b1 = -(1 + cw) / a0;
      this.b2 = this.b0;
      this.dcGain = 0;
    }
    this.a1 = (-2 * cw) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  /** Put the filter in steady state for a constant input x0 (no transient). */
  reset(x0: number): void {
    const y = this.dcGain * x0;
    this.z2 = this.b2 * x0 - this.a2 * y;
    this.z1 = y - this.b0 * x0;
  }

  step(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}
