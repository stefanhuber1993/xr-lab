/**
 * A floating force–extension chart, the readout of a real AFM experiment.
 * While anything pulls on the chain (hands or the AFM tips) every readback
 * adds a point; peaks in the trace are domains giving way, the "sawtooth"
 * that made I27 famous. The previous pull stays as a faint ghost trace.
 *
 * Background (grid, axes, labels) is drawn once into a canvas texture; the
 * traces are additive lines that glow over AR passthrough.
 */

import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  CustomBlending,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OneFactor,
  PlaneGeometry,
  SRGBColorSpace,
  ZeroFactor,
} from '@iwsdk/core';

const W = 0.34; // m
const H = 0.19;
const PAD_L = 0.045, PAD_R = 0.015, PAD_B = 0.035, PAD_T = 0.03;
const MAX_POINTS = 4096;
const FORCE_MAX = 800; // pN
const IDLE_NEW_TRACE_S = 1.5;

export class ForceChart {
  readonly root = new Object3D();
  private readonly trace: Line;
  private readonly ghost: Line;
  private readonly dot: Mesh;
  private readonly texture: CanvasTexture;
  private count = 0;
  private idle = Infinity;
  private readonly plotW = W - PAD_L - PAD_R;
  private readonly plotH = H - PAD_B - PAD_T;

  constructor(private readonly extMaxNm: number) {
    this.root.name = 'ForceChart';
    this.texture = new CanvasTexture(drawBackground(extMaxNm));
    this.texture.colorSpace = SRGBColorSpace;
    const panel = new Mesh(
      new PlaneGeometry(W, H),
      new MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, toneMapped: false }),
    );
    panel.renderOrder = -1;
    this.root.add(panel);
    this.trace = makeTrace(0x9ff5d0);
    this.ghost = makeTrace(0x3a5a66);
    this.ghost.position.z = 0.0005;
    this.trace.position.z = 0.001;
    this.dot = new Mesh(
      new CircleGeometry(0.0035, 20),
      new MeshBasicMaterial({ color: 0xfff2c4, toneMapped: false }),
    );
    this.dot.position.z = 0.0015;
    this.dot.visible = false;
    this.root.add(this.ghost, this.trace, this.dot);
  }

  /** Call once per readback. `pulling` = some pin is attached. */
  sample(pulling: boolean, extensionNm: number, forcePN: number, dt: number): void {
    if (!pulling) {
      this.idle += dt;
      this.dot.visible = false;
      return;
    }
    if (this.idle > IDLE_NEW_TRACE_S && this.count > 0) this.startNewTrace();
    this.idle = 0;
    const x = -W / 2 + PAD_L + this.plotW * clamp01(extensionNm / this.extMaxNm);
    const y = -H / 2 + PAD_B + this.plotH * clamp01(forcePN / FORCE_MAX);
    if (this.count >= MAX_POINTS) this.decimate();
    const pos = this.trace.geometry.getAttribute('position') as BufferAttribute;
    pos.setXYZ(this.count++, x, y, 0);
    pos.needsUpdate = true;
    this.trace.geometry.setDrawRange(0, this.count);
    this.dot.position.set(x, y, 0.0015);
    this.dot.visible = true;
  }

  clear(): void {
    this.count = 0;
    this.trace.geometry.setDrawRange(0, 0);
    this.ghost.geometry.setDrawRange(0, 0);
    this.dot.visible = false;
  }

  private startNewTrace(): void {
    const src = this.trace.geometry.getAttribute('position') as BufferAttribute;
    const dst = this.ghost.geometry.getAttribute('position') as BufferAttribute;
    (dst.array as Float32Array).set((src.array as Float32Array).subarray(0, this.count * 3));
    dst.needsUpdate = true;
    this.ghost.geometry.setDrawRange(0, this.count);
    this.count = 0;
  }

  private decimate(): void {
    const a = (this.trace.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
    for (let i = 0; i < this.count / 2; i++) a.copyWithin(3 * i, 6 * i, 6 * i + 3);
    this.count = Math.floor(this.count / 2);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.texture.dispose();
    this.root.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      (m.material as MeshBasicMaterial | undefined)?.dispose();
    });
  }
}

function makeTrace(color: number): Line {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(MAX_POINTS * 3), 3));
  g.setDrawRange(0, 0);
  const mat = new LineBasicMaterial({ color, transparent: true, depthWrite: false, toneMapped: false });
  mat.blending = CustomBlending;
  mat.blendSrc = OneFactor;
  mat.blendDst = OneFactor;
  mat.blendSrcAlpha = ZeroFactor;
  mat.blendDstAlpha = OneFactor;
  const line = new Line(g, mat);
  line.frustumCulled = false;
  return line;
}

function drawBackground(extMaxNm: number): HTMLCanvasElement {
  const px = 1600; // per metre
  const c = document.createElement('canvas');
  c.width = Math.round(W * px);
  c.height = Math.round(H * px);
  const g = c.getContext('2d')!;
  const X = (m: number) => (m + W / 2) * px;
  const Y = (m: number) => (H / 2 - m) * px;
  const x0 = -W / 2 + PAD_L, x1 = W / 2 - PAD_R, y0 = -H / 2 + PAD_B, y1 = H / 2 - PAD_T;

  g.fillStyle = 'rgba(14, 17, 26, 0.78)';
  roundRect(g, 0, 0, c.width, c.height, 22);
  g.fill();
  g.strokeStyle = 'rgba(159, 245, 208, 0.35)';
  g.lineWidth = 3;
  roundRect(g, 1.5, 1.5, c.width - 3, c.height - 3, 21);
  g.stroke();

  g.font = '600 17px system-ui, sans-serif';
  g.lineWidth = 1.5;
  for (let f = 0; f <= FORCE_MAX; f += 200) {
    const y = Y(y0 + ((y1 - y0) * f) / FORCE_MAX);
    g.strokeStyle = f === 0 ? 'rgba(220,230,240,0.6)' : 'rgba(220,230,240,0.13)';
    g.beginPath();
    g.moveTo(X(x0), y);
    g.lineTo(X(x1), y);
    g.stroke();
    g.fillStyle = 'rgba(220,230,240,0.7)';
    g.textAlign = 'right';
    g.fillText(String(f), X(x0) - 8, y + 6);
  }
  const step = extMaxNm > 300 ? 100 : extMaxNm > 120 ? 50 : 20;
  for (let e = 0; e <= extMaxNm; e += step) {
    const x = X(x0 + ((x1 - x0) * e) / extMaxNm);
    g.strokeStyle = e === 0 ? 'rgba(220,230,240,0.6)' : 'rgba(220,230,240,0.13)';
    g.beginPath();
    g.moveTo(x, Y(y0));
    g.lineTo(x, Y(y1));
    g.stroke();
    g.fillStyle = 'rgba(220,230,240,0.7)';
    g.textAlign = 'center';
    g.fillText(String(e), x, Y(y0) + 22);
  }
  g.fillStyle = 'rgba(159, 245, 208, 0.95)';
  g.font = '700 19px system-ui, sans-serif';
  g.textAlign = 'left';
  g.fillText('FORCE (pN)  vs  EXTENSION (nm)', X(x0), Y(y1) - 14);
  g.textAlign = 'right';
  g.fillStyle = 'rgba(220,230,240,0.55)';
  g.font = '600 15px system-ui, sans-serif';
  g.fillText('each peak = one domain giving way', X(x1) - 10, Y(y1) + 24);
  return c;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
