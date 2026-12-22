/** Small modelling kit: many coloured parts → one mesh per material (few draw calls on Quest). */
import {
  BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, Group, Matrix4, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, MeshStandardMaterial, Quaternion, Euler, Vector3,
} from '@iwsdk/core';
import { bevelBox } from './hardsurface.js';

export const AMBER = '#ffb347';
export const BLUE = '#5ab8ff';

export const matte = new MeshLambertMaterial({ vertexColors: true });
export const metal = new MeshStandardMaterial({ vertexColors: true, metalness: 0.75, roughness: 0.36 });
export const glow = new MeshBasicMaterial({ vertexColors: true });

type Bucket = 'matte' | 'metal' | 'glow';
const MATERIALS = { matte, metal, glow };
const unitBox = new BoxGeometry(1, 1, 1).toNonIndexed();

export class Builder {
  private data: Record<Bucket, { p: number[]; n: number[]; c: number[] }> = {
    matte: { p: [], n: [], c: [] }, metal: { p: [], n: [], c: [] }, glow: { p: [], n: [], c: [] },
  };
  private v = new Vector3();
  private col = new Color();
  private m = new Matrix4();
  private q = new Quaternion();
  private s = new Vector3();

  /** Any geometry, moved by a matrix. */
  geo(g: BufferGeometry, m: Matrix4, color: string, bucket: Bucket = 'matte', shade = 0): this {
    const src = g.index ? g.toNonIndexed() : g;
    const P = src.getAttribute('position'), N = src.getAttribute('normal');
    const d = this.data[bucket];
    this.col.set(color);
    src.computeBoundingBox();
    const y0 = src.boundingBox!.min.y, h = Math.max(1e-6, src.boundingBox!.max.y - y0);
    for (let i = 0; i < P.count; i++) {
      const f = 1 - shade * (1 - (P.getY(i) - y0) / h);
      this.v.fromBufferAttribute(P, i).applyMatrix4(m);
      d.p.push(this.v.x, this.v.y, this.v.z);
      this.v.fromBufferAttribute(N, i).transformDirection(m);
      d.n.push(this.v.x, this.v.y, this.v.z);
      d.c.push(this.col.r * f, this.col.g * f, this.col.b * f);
    }
    return this;
  }

  /** Box by centre and size; `shade` darkens its lower edge (cheap contact shading). */
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: string, bucket: Bucket = 'matte', shade = 0): this {
    this.m.compose(this.v.set(x, y, z), this.q.identity(), this.s.set(w, h, d));
    return this.geo(unitBox, this.m, color, bucket, shade);
  }

  /** Bevelled box, for parts you see up close. */
  bevel(x: number, y: number, z: number, w: number, h: number, d: number, color: string, bucket: Bucket = 'matte', b = 0.002): this {
    return this.geo(bevelBox(w, h, d, b), new Matrix4().makeTranslation(x, y, z), color, bucket);
  }

  at(g: BufferGeometry, x: number, y: number, z: number, color: string, bucket: Bucket = 'matte', rx = 0, ry = 0, rz = 0): this {
    return this.geo(g, new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromEuler(new Euler(rx, ry, rz)), new Vector3(1, 1, 1)), color, bucket);
  }

  build(name: string): Group {
    const group = new Group();
    group.name = name;
    for (const key of ['matte', 'metal', 'glow'] as const) {
      const d = this.data[key];
      if (!d.p.length) continue;
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(d.p, 3));
      g.setAttribute('normal', new Float32BufferAttribute(d.n, 3));
      g.setAttribute('color', new Float32BufferAttribute(d.c, 3));
      const mesh = new Mesh(g, MATERIALS[key]);
      mesh.name = `${name}-${key}`;
      group.add(mesh);
    }
    return group;
  }
}

/** Deterministic hash in [0,1): the editor and the app must build identical models. */
export const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};
