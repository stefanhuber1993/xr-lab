/** Inside one tensor unit, and the word that comes out. All arithmetic on the board is really computed. */
import { BoxGeometry, Color, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry } from '@iwsdk/core';
import { hash } from '../scene-assets/lib/kit.js';
import { CANDIDATES, CAP, CLOCK, HINT } from './content.js';
import { Board, FONT, label } from './draw.js';
import { C, Ctx, ease, fract, lerp, span, Stage, Step, V } from './stage.js';

const N = 6, CELL = 0.062, T = CLOCK.total;
const WORDS = ['Waarom', 'is', 'de', 'lucht', 'blauw', '?'];
const round1 = (x: number) => Math.round(x * 10) / 10;
/** Token vectors and learned weights: made-up values of a realistic size. */
export const A = Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, c) => round1((hash(r * 17 + c * 5 + 2) - 0.5) * 2)));
export const W = Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, c) => round1((hash(r * 13 + c * 7 + 60) - 0.5) * 2)));
export const product = (r: number, c: number): number => A[r].reduce((s, a, k) => s + a * W[k][c], 0);
const fmt = (x: number, d = 1) => (x < 0 ? '−' : '') + Math.abs(x).toFixed(d);

const X = { a: -0.235, c: 0.205 }, Y = { w: 0.625, c: 0.205 };
const cellX = (x0: number, c: number) => x0 + (c - (N - 1) / 2) * CELL;
const cellY = (y0: number, r: number) => y0 - (r - (N - 1) / 2) * CELL;

export class MatrixStage extends Stage {
  readonly ratio = 0;
  readonly where = 'in één tensor core  ·  inside one tensor core';
  readonly place = V(0, 0.86, -0.72);
  readonly focus = V(X.c, Y.c, 0);
  readonly steps: Step[] = [
    { cap: CAP.matIntro, dur: 11, clock: [T - 6, T - 5] },
    { cap: CAP.matSlide, clock: [T - 5, T - 4], pull: { path: [V(-0.38, -0.13, 0.12), V(0.38, -0.13, 0.12)], hint: HINT.slider } },
    { cap: CAP.matMany, dur: 12, clock: [T - 4, T - 1] },
  ];
  private cells = new InstancedMesh(new BoxGeometry(CELL * 0.93, CELL * 0.93, 0.02), new MeshLambertMaterial(), 3 * N * N);
  private faceC: Board;
  private line = new Board(1536, 150, 0.98);
  private many = new Board(1024, 260, 0.62);
  private wall: InstancedMesh;
  private done = -1;
  private count = -1;
  private m = new Matrix4();
  private col = new Color();
  private hot = new Color('#ffb347');
  private wallN = 2600;
  private wallXYZ = new Float32Array(2600 * 3);

  constructor() {
    super();
    this.root.scale.setScalar(0.88);
    this.cells.frustumCulled = false;
    const face = (x: number, y: number, M: number[][] | null) => {
      const b = new Board(768, 768, N * CELL);
      if (M) b.draw((c) => M.forEach((row, r) => row.forEach((v, k) => this.digit(c, r, k, fmt(v)))));
      this.add(b.mesh, x, y, 0.0125);
      return b;
    };
    for (let i = 0; i < N * N; i++) {
      const r = Math.floor(i / N), c = i % N;
      this.cells.setMatrixAt(i, this.m.makeTranslation(cellX(X.a, c), cellY(Y.c, r), 0));
      this.cells.setMatrixAt(N * N + i, this.m.makeTranslation(cellX(X.c, c), cellY(Y.w, r), 0));
      this.cells.setMatrixAt(2 * N * N + i, this.m.makeTranslation(cellX(X.c, c), cellY(Y.c, r), 0));
    }
    this.add(this.cells);
    face(X.a, Y.c, A);
    face(X.c, Y.w, W);
    this.faceC = face(X.c, Y.c, null);
    WORDS.forEach((w, r) => {
      const l = label(w, '', '', 0.17, '#ffc98a');
      l.userData.billboard = false;
      this.root.add(l);
      l.position.set(X.a - 0.27, cellY(Y.c, r), 0.01);
    });
    for (const [t1, t2, x, y] of [['woorden', 'words', X.a, 0.455], ['geleerd', 'learned', X.c + 0.3, Y.w], ['resultaat', 'result', X.c + 0.3, Y.c]] as const) {
      const l = label(t1, t2, '', 0.2, '#cfe2ff');
      l.userData.billboard = false;
      this.root.add(l);
      l.position.set(x, y, 0.01);
    }
    this.add(this.line.mesh, 0, -0.045, 0.06);
    this.many.mesh.userData.billboard = true;
    this.add(this.many.mesh, 0, -0.09, 0.14);

    // Thousands of the same little board, filling space around you
    const tile = new Board(128, 128, 1);
    tile.draw((c) => {
      for (let i = 0; i < 36; i++) {
        const v = product(Math.floor(i / 6), i % 6), a = Math.min(1, Math.abs(v) / 1.4);
        c.fillStyle = v > 0 ? `rgb(${60 + 195 * a},${50 + 110 * a},40)` : `rgb(25,${50 + 90 * a},${80 + 175 * a})`;
        c.fillRect((i % 6) * 21 + 2, Math.floor(i / 6) * 21 + 2, 18, 18);
      }
    });
    this.wall = new InstancedMesh(new PlaneGeometry(0.34, 0.34), new MeshBasicMaterial({ map: tile.tex, side: 2 }), this.wallN);
    for (let i = 0; i < this.wallN; i++) {
      const a = hash(i) * Math.PI * 2, r = 1.5 + 7 * hash(i + 5000) ** 0.7, x = Math.cos(a) * r;
      let y = 0.6 + Math.sin(a) * r * 0.75;
      if (Math.abs(x) < 1.75 && y > 0 && y < 2.3) y += 2.6; // never in front of the captions
      this.wallXYZ.set([x, y, hash(i + 9000)], 3 * i);
    }
    this.wall.frustumCulled = false;
    this.wall.visible = false;
    this.root.add(this.wall);
  }

  private digit(c: CanvasRenderingContext2D, r: number, k: number, s: string): void {
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `700 48px ${FONT}`;
    c.lineWidth = 7;
    c.strokeStyle = 'rgba(4,8,18,0.75)';
    c.strokeText(s, k * 128 + 64, r * 128 + 68);
    c.fillStyle = '#fff';
    c.fillText(s, k * 128 + 64, r * 128 + 68);
  }
  private tint(v: number, max: number, dim: number): Color {
    const a = Math.min(1, Math.abs(v) / max);
    return (v > 0 ? this.col.setRGB(0.1 + 0.75 * a, 0.09 + 0.3 * a, 0.08) : this.col.setRGB(0.05, 0.1 + 0.25 * a, 0.17 + 0.7 * a)).multiplyScalar(dim);
  }

  private paint(done: number, row: number, col: number): void {
    const n2 = N * N;
    for (let i = 0; i < n2; i++) {
      const r = Math.floor(i / N), c = i % N;
      this.cells.setColorAt(i, r === row ? this.tint(A[r][c], 1, 1.25) : this.tint(A[r][c], 1, row < 0 ? 0.8 : 0.35));
      this.cells.setColorAt(n2 + i, c === col ? this.tint(W[r][c], 1, 1.25) : this.tint(W[r][c], 1, col < 0 ? 0.8 : 0.35));
      this.cells.setColorAt(2 * n2 + i, i === done - 1 ? this.hot : i < done ? this.tint(product(r, c), 1.4, 0.9) : this.col.setRGB(0.025, 0.04, 0.08));
    }
    this.cells.instanceColor!.needsUpdate = true;
    this.faceC.draw((x) => { for (let i = 0; i < done; i++) this.digit(x, Math.floor(i / N), i % N, fmt(product(Math.floor(i / N), i % N), 2)); });
    this.line.draw((x, w, h) => {
      if (row < 0) return;
      x.fillStyle = 'rgba(9,14,28,0.9)';
      x.beginPath();
      x.roundRect(2, 2, w - 4, h - 4, 30);
      x.fill();
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.font = `600 42px ${FONT}`;
      x.fillStyle = '#eef3fc';
      const sum = A[row].map((a, k) => `${fmt(a)}×${fmt(W[k][col])}`).join(' + ');
      x.fillText(`${sum}  =  ${fmt(product(row, col), 2)}`, w / 2, h / 2, w - 50);
    });
  }

  update(c: Ctx): void {
    const g = c.glow, slide = this.at(c, 1), many = this.at(c, 2), n2 = N * N;
    const f = slide * n2, done = c.step === 0 ? 0 : Math.min(n2, Math.floor(f) + 1);
    const active = c.step === 1, row = active ? Math.floor((done - 1) / N) : -1, col = active ? (done - 1) % N : -1;
    const key = c.step * 100 + done;
    if (key !== this.done) {
      if (active && this.done >= 0) c.ping(done % 10, 0.1);
      this.done = key;
      this.paint(done, row, col);
    }
    if (active) {
      const u = fract(c.time * 1.1);
      for (let i = 0; i < N; i++) {
        const v = ease(fract(u + i / N));
        const cx = cellX(X.c, col), cy = cellY(Y.c, row);
        g.p(lerp(cellX(X.a, i), cx, v), cy, 0.03 + 0.05 * Math.sin(Math.PI * v), 0.034, C.amber, 0.9);
        g.p(cx, lerp(cellY(Y.w, i), cy, v), 0.03 + 0.05 * Math.sin(Math.PI * v), 0.034, C.blue, 0.9);
      }
    }
    this.wall.visible = c.step === 2;
    this.many.mesh.visible = c.step === 2;
    if (c.step === 2) {
      const vis = Math.floor(this.wallN * ease(span(many, 0.04, 0.6)));
      this.wall.count = vis;
      for (let i = 0; i < vis; i++) {
        // a slow tunnel around the viewer, away from the middle where you look
        const z = 5 - 16 * fract(this.wallXYZ[3 * i + 2] - many * 1.6);
        this.m.makeTranslation(this.wallXYZ[3 * i], this.wallXYZ[3 * i + 1], z);
        this.wall.setMatrixAt(i, this.m);
      }
      this.wall.instanceMatrix.needsUpdate = true;
      const n = Math.round(5.1e9 * ease(span(many, 0.05, 0.85)) ** 3 / 1e5) * 1e5;
      if (n !== this.count) {
        this.count = n;
        this.many.draw((x, w) => {
          x.textAlign = 'center';
          x.fillStyle = '#ffc169';
          x.font = `700 128px ${FONT}`;
          x.fillText(n.toLocaleString('nl-NL'), w / 2, 130, w - 20);
          x.fillStyle = '#dfe9fa';
          x.font = `500 48px ${FONT}`;
          x.fillText('vermenigvuldigingen  ·  multiplications', w / 2, 215, w - 20);
        });
      }
    }
  }
}

export class WordStage extends Stage {
  readonly ratio = 0;
  readonly where = 'de uitkomst  ·  the result';
  readonly place = V(0, 0.92, -0.78);
  readonly focus = V(-0.4, 0.75, 0.1);
  readonly steps: Step[] = [
    { cap: CAP.odds, dur: 10, clock: [T - 1, T] },
    { cap: CAP.word, clock: [T, T], pull: { path: [V(-0.4, 0.5, 0.07), V(0.16, 0.62, 0.05)], hint: HINT.word } },
  ];
  private bars: Mesh[] = [];
  private words: Mesh[] = [];
  private pct: Mesh[] = [];
  private flyTo = V(0.56, 0.12, -0.02);
  constructor() {
    super();
    CANDIDATES.forEach(([w, p], i) => {
      const bar = new Mesh(new BoxGeometry(0.13, 1, 0.13).translate(0, 0.5, 0), new MeshLambertMaterial({ color: i ? '#34558c' : '#ff9a2e', emissive: i ? '#0a1a33' : '#6b3500' }));
      this.bars.push(bar);
      this.add(bar, -0.4 + i * 0.2, 0, 0);
      const l = label(w, '', '', 0.3, i ? '#cfe2ff' : '#ffc169', true), q = label(`${p}%`, '', '', 0.24, '#ffffff', true);
      this.words.push(l);
      this.pct.push(q);
      this.add(l, -0.4 + i * 0.2, 0, 0.08);
      this.add(q, -0.4 + i * 0.2, -0.035, 0.1);
    });
  }
  update(c: Ctx): void {
    const grow = this.at(c, 0), fly = this.at(c, 1);
    CANDIDATES.forEach(([, p], i) => {
      // the odds jitter before they settle
      const s = ease(span(grow, 0.05, 0.7)), wob = (1 - s) * 0.08 * span(grow, 0, 0.05) * Math.sin(c.time * 9 + i * 2);
      const h = Math.max(0.004, 0.0068 * p * s + Math.abs(wob));
      this.bars[i].scale.y = h;
      this.pct[i].visible = grow > 0.7;
      this.words[i].position.y = h + 0.06 + (i ? 0 : this.flyTo.y * fly);
      if (i === 0) this.words[i].position.x = -0.4 + this.flyTo.x * fly;
      if (i === 0) this.words[i].scale.setScalar(1 + 0.8 * fly);
      if (i) this.words[i].visible = fly < 0.5;
    });
    const y = this.words[0].position.y;
    if (grow > 0.75) for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + c.time * 1.5;
      c.glow.p(this.words[0].position.x + Math.cos(a) * 0.15, y + Math.sin(a) * 0.06, 0.08, 0.03, C.amber, 0.7);
    }
  }
}
