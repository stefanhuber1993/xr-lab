import { Color, Group, Mesh, Object3D, Vector3 } from '@iwsdk/core';
import type { Caption } from './content.js';
import type { Glow } from './draw.js';

export const C = {
  amber: new Color('#ff9a2e'), blue: new Color('#3f9dff'), cyan: new Color('#48d6d0'), violet: new Color('#8f7bff'), white: new Color('#cfe2ff'), dim: new Color('#24507f'),
};
export const OTHERS = [C.blue, C.cyan, C.violet];

export interface Step {
  cap: Caption;
  /** seconds, for steps that play by themselves */
  dur?: number;
  /** a handle to pull along this path (model metres); the step ends when it is pulled through */
  pull?: { path: Vector3[]; hint: { nl: string; en: string }; gain?: number };
  /** story clock at start and end, ms */
  clock: [number, number];
}

export interface Ctx { glow: Glow; step: number; p: number; time: number; dt: number; ping: (n: number, v?: number) => void }

export abstract class Stage {
  readonly root = new Group();
  readonly billboards: Mesh[] = [];
  abstract readonly steps: Step[];
  /** "1 : n"; how much smaller than reality the model is */
  abstract readonly ratio: number;
  /** shown instead of a size when the place is not physical */
  readonly where: string = '';
  /** model origin relative to the viewer's floor point */
  abstract readonly place: Vector3;
  /** where the zoom goes into */
  abstract readonly focus: Vector3;
  abstract update(c: Ctx): void;

  protected add(o: Object3D, x = 0, y = 0, z = 0): void {
    o.position.set(x, y, z);
    this.root.add(o);
    if (o.userData.billboard) this.billboards.push(o as Mesh);
  }
  /** Progress of step k given the current step and its progress. */
  protected at(c: Ctx, k: number): number { return c.step > k ? 1 : c.step === k ? c.p : 0; }
}

export const V = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
export const ease = (t: number): number => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };
export const span = (t: number, a: number, b: number): number => Math.min(1, Math.max(0, (t - a) / (b - a)));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const fract = (x: number): number => x - Math.floor(x);

/** Polyline with constant-speed sampling and nearest-point lookup. */
export class Path {
  private len: number[] = [0];
  readonly total: number;
  constructor(readonly pts: Vector3[]) {
    for (let i = 1; i < pts.length; i++) this.len.push(this.len[i - 1] + pts[i].distanceTo(pts[i - 1]));
    this.total = this.len[pts.length - 1];
  }
  at(t: number, out: Vector3): Vector3 {
    const s = Math.min(1, Math.max(0, t)) * this.total;
    let i = 1;
    while (i < this.pts.length - 1 && this.len[i] < s) i++;
    return out.lerpVectors(this.pts[i - 1], this.pts[i], (s - this.len[i - 1]) / Math.max(1e-6, this.len[i] - this.len[i - 1]));
  }
  /** Nearest parameter to q, searched only around t0 so the handle cannot jump. */
  nearest(q: Vector3, t0: number, window: number, tmp: Vector3): number {
    let best = t0, bd = Infinity;
    for (let k = -24; k <= 24; k++) {
      const t = Math.min(1, Math.max(0, t0 + (k / 24) * window));
      const d = this.at(t, tmp).distanceToSquared(q);
      if (d < bd - 1e-9) { bd = d; best = t; }
    }
    return best;
  }
}

/** A comet running along a path. */
const cometTmp = new Vector3();
export function comet(g: Glow, path: Path, t: number, size: number, color: Color, tail = 14, tailLen = 0.12, gain = 1): void {
  for (let i = 0; i < tail; i++) {
    const u = t - (i / tail) * tailLen;
    if (u < 0 || u > 1) continue;
    path.at(u, cometTmp);
    const f = 1 - i / tail;
    g.p(cometTmp.x, cometTmp.y, cometTmp.z, size * (0.35 + 0.65 * f), color, gain * f * f);
  }
}
