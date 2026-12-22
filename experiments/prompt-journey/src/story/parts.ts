/** Reusable story props: immediate-mode blocks, text chips, the little GPU that shows what the hardware does. */
import { BoxGeometry, Color, DynamicDrawUsage, Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, Vector3 } from '@iwsdk/core';
import { GPU, MEM } from '../scene-assets/machine.scene-asset.js';
import { models } from '../scene-assets/models.js';
import { Board, FONT, Glow } from './draw.js';
import { C, fract } from './stage.js';

export const VIOLET = new Color('#7a4dff'), WEIGHT = new Color('#2d62b5'), IDLE = new Color('#141d33'), HOT = new Color('#ff9a2e'), TEAL = new Color('#1fae9f'), RED = new Color('#a03040');

/** Coloured boxes, called every frame like Glow.p(). One draw call. */
export class Blocks {
  readonly mesh: InstancedMesh;
  private n = 0;
  private m = new Matrix4();
  private c = new Color();
  constructor(readonly cap: number, emissive = 0) {
    this.mesh = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshLambertMaterial({ emissive: '#ffffff', emissiveIntensity: emissive }), cap);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.c);
  }
  begin(): void { this.n = 0; }
  put(x: number, y: number, z: number, w: number, h: number, d: number, col: Color, gain = 1): void {
    if (this.n >= this.cap || w <= 0 || h <= 0) return;
    this.mesh.setMatrixAt(this.n, this.m.makeScale(w, h, d).setPosition(x, y, z));
    this.mesh.setColorAt(this.n++, this.c.copy(col).multiplyScalar(gain));
  }
  end(): void {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}

/** Rounded text tile. set() only redraws when something changed. */
export class Chip {
  readonly b: Board;
  get mesh(): Mesh { return this.b.mesh; }
  private key = '';
  constructor(metres: number, private aspect = 0.36, private font = 0.46) { this.b = new Board(320, Math.round(320 * aspect), metres); }
  set(text: string, style: 'you' | 'dim' | 'blue' | 'violet' | 'empty' | 'plain' = 'dim', sub = ''): this {
    const key = `${text}|${style}|${sub}`;
    if (key === this.key) return this;
    this.key = key;
    const [bg, line, ink] = { you: ['#ff9a2e', '#ffd08a', '#201203'], dim: ['#1a2540', '#4a6596', '#eaf1fd'], blue: ['#1d4a94', '#5a9bff', '#ffffff'], violet: ['#4a2fae', '#a48bff', '#ffffff'], empty: ['rgba(255,154,46,0.12)', '#ffb347', '#ffb347'], plain: ['rgba(0,0,0,0)', 'rgba(0,0,0,0)', '#dfe9fa'] }[style];
    this.b.draw((c, w, h) => {
      c.fillStyle = bg;
      c.strokeStyle = line;
      c.lineWidth = 5;
      c.beginPath();
      c.roundRect(5, 5, w - 10, h - 10, h * 0.24);
      c.fill();
      c.stroke();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = ink;
      c.font = `650 ${h * this.font * (sub ? 0.85 : 1)}px ${FONT}`;
      c.fillText(text, w / 2, h * (sub ? 0.38 : 0.53), w - 26);
      if (sub) { c.font = `500 ${h * 0.26}px ${FONT}`; c.fillText(sub, w / 2, h * 0.77, w - 26); }
    });
    return this;
  }
}

/** Free text line(s) that only redraw on change. */
export class TextLine {
  readonly b: Board;
  private key = '';
  constructor(w: number, h: number, metres: number) { this.b = new Board(w, h, metres); }
  set(lines: [string, number, string][], align: CanvasTextAlign = 'center'): void {
    const key = lines.join('|');
    if (key === this.key) return;
    this.key = key;
    this.b.draw((c, w) => {
      c.textAlign = align;
      c.textBaseline = 'top';
      let y = 6;
      for (const [t, px, col] of lines) {
        c.font = `600 ${px}px ${FONT}`;
        c.fillStyle = col;
        c.fillText(t, align === 'center' ? w / 2 : 8, y, w - 16);
        y += px * 1.24;
      }
    });
  }
}

/** A question and the answer that grows behind it, in two colours. */
export class RowText {
  readonly b: Board;
  private key = '';
  constructor(metres: number) { this.b = new Board(1024, 62, metres); }
  set(q: string, a: string, col: string): void {
    if (this.key === q + a) return;
    this.key = q + a;
    this.b.draw((c, w, h) => {
      c.textBaseline = 'middle';
      c.font = `500 38px ${FONT}`;
      c.fillStyle = '#b9c8e4';
      c.fillText(q, 8, h / 2);
      const x = 8 + c.measureText(q).width + 22;
      c.font = `700 40px ${FONT}`;
      c.fillStyle = col;
      c.fillText(a, x, h / 2, w - x - 8);
    });
  }
}

/** The real card, small: memory reads (blue), computing (amber), notes written (violet). */
export class MiniGpu {
  readonly root = new Group();
  private say = new TextLine(640, 150, 0.34);
  private v = new Vector3();
  private die = new Vector3();
  constructor(x: number, y: number, z: number, s = 0.4) {
    const card = models.gpu.clone();
    card.getObjectByName('Cooler')!.removeFromParent();
    card.scale.setScalar(s);
    card.rotation.set(0.75, 0, 0);
    this.root.add(card);
    this.root.position.set(x, y, z);
    this.say.b.mesh.position.set(0, -0.115, 0.06);
    this.root.add(this.say.b.mesh);
    card.updateMatrix();
    this.m.copy(card.matrix);
  }
  private m = new Matrix4();
  update(g: Glow, t: number, read: number, compute: number, write: number): void {
    const o = this.root.position;
    this.die.set(GPU.dieX, 0.03, 0).applyMatrix4(this.m).add(o);
    MEM.forEach(([mx, mz], i) => {
      this.v.set(mx, 0.014, mz).applyMatrix4(this.m).add(o);
      for (let j = 0; j < 2; j++) {
        const u = fract(t * 0.9 + j / 2 + i * 0.37);
        if (read > 0) g.p(this.v.x + (this.die.x - this.v.x) * u, this.v.y + (this.die.y - this.v.y) * u, this.v.z + (this.die.z - this.v.z) * u, 0.011, C.blue, read);
        if (write > 0) g.p(this.die.x + (this.v.x - this.die.x) * u, this.die.y + (this.v.y - this.die.y) * u, this.die.z + (this.v.z - this.die.z) * u, 0.013, C.violet, write);
      }
    });
    g.p(this.die.x, this.die.y, this.die.z, 0.05 + 0.012 * Math.sin(t * 11), C.amber, compute * 0.7);
    const nl = write > 0.3 ? ['GPU bewaart notities', 'GPU stores notes', '#b9a5ff'] : compute > 0.3 ? ['GPU leest gewichten en rekent', 'GPU reads weights and computes', '#ffc98a'] : ['GPU leest uit geheugen', 'GPU reads from memory', '#9cc8ff'];
    this.say.set([[nl[0], 44, nl[2]], [nl[1], 38, '#c5d6ee']]);
  }
}
