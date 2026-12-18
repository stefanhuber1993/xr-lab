/** Record raw belly samples (+ head position) to a Recording; replay it later. */
import type { RawSample, Recording } from './types.js';

export class Recorder {
  private rows: number[][] = [];
  private t0 = -1;
  active = false;

  start(): void {
    this.rows = [];
    this.t0 = -1;
    this.active = true;
  }

  get seconds(): number {
    return this.rows.length ? this.rows[this.rows.length - 1][0] : 0;
  }

  add(s: RawSample, q: ArrayLike<number> | null, head: ArrayLike<number> | null): void {
    if (!this.active) return;
    if (this.t0 < 0) this.t0 = s.t;
    const r = (x: number) => Math.round(x * 1e6) / 1e6; // micrometres: plenty, keeps JSON small
    this.rows.push([
      r(s.t - this.t0), r(s.x), r(s.y), r(s.z),
      r(q?.[0] ?? 0), r(q?.[1] ?? 0), r(q?.[2] ?? 0), r(q?.[3] ?? 1),
      s.emulated ? 1 : 0,
      r(head?.[0] ?? 0), r(head?.[1] ?? 0), r(head?.[2] ?? 0),
    ]);
  }

  /** The recording so far, without stopping. */
  peek(notes = ''): Recording {
    return {
      version: 1,
      startedAt: new Date().toISOString(),
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'node',
      notes,
      samples: this.rows,
    };
  }

  stop(notes = ''): Recording {
    this.active = false;
    return {
      version: 1,
      startedAt: new Date().toISOString(),
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'node',
      notes,
      samples: this.rows,
    };
  }
}

/**
 * Plays a recording back as RawSamples on the caller's clock. Looping: when
 * the recording runs out it starts again, shifted by its duration, so time
 * keeps increasing (the sensor sees one short gap, which it bridges).
 */
export class Replayer {
  private i = 0;
  private offset = 0;
  private t0 = -1;
  constructor(readonly rec: Recording, public loop = true) {}

  get duration(): number {
    const s = this.rec.samples;
    return s.length ? s[s.length - 1][0] : 0;
  }

  /** Samples up to app time t (the first call defines t = recording start). */
  *until(t: number): Generator<RawSample> {
    const s = this.rec.samples;
    if (!s.length) return;
    if (this.t0 < 0) this.t0 = t;
    const tRel = t - this.t0;
    for (;;) {
      while (this.i < s.length && s[this.i][0] + this.offset <= tRel) {
        const r = s[this.i++];
        yield { t: this.t0 + r[0] + this.offset, x: r[1], y: r[2], z: r[3], emulated: r[8] === 1 };
      }
      if (this.i < s.length || !this.loop || this.duration <= 0) return;
      this.i = 0;
      this.offset += this.duration + 0.05;
    }
  }
}
