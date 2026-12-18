/**
 * Soft text cards (canvas texture on a plane) and the global fade-to-black.
 * Text fades in and out slowly; nothing flashes.
 */
import {
  BackSide, CanvasTexture, Matrix4, Mesh, MeshBasicMaterial, Object3D, PlaneGeometry, SphereGeometry, Vector3,
} from '@iwsdk/core';

export class TextCard {
  readonly mesh: Mesh;
  private readonly canvas = document.createElement('canvas');
  private readonly tex: CanvasTexture;
  private readonly mat: MeshBasicMaterial;
  private opacity = 0;
  target = 0;
  private text = '';

  constructor(width = 1.1, private readonly fadeS = 1.5) {
    this.canvas.width = 1024;
    this.canvas.height = 384;
    this.tex = new CanvasTexture(this.canvas);
    this.mat = new MeshBasicMaterial({ map: this.tex, transparent: true, opacity: 0, depthWrite: false, depthTest: false });
    this.mesh = new Mesh(new PlaneGeometry(width, (width * 384) / 1024), this.mat);
    this.mesh.renderOrder = 900;
    this.mesh.visible = false;
  }

  set(lines: string[], small = false): void {
    const s = lines.join('\n') + small;
    if (s === this.text) return;
    this.text = s;
    const g = this.canvas.getContext('2d')!;
    g.clearRect(0, 0, 1024, 384);
    g.fillStyle = 'rgba(225, 215, 200, 1)';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const size = small ? 34 : 44;
    g.font = `300 ${size}px Georgia, 'Times New Roman', serif`;
    const lh = size * 1.45;
    const y0 = 192 - ((lines.length - 1) * lh) / 2;
    lines.forEach((l, i) => g.fillText(l, 512, y0 + i * lh));
    this.tex.needsUpdate = true;
  }

  update(dt: number, maxOpacity = 0.75): void {
    const k = Math.min(1, dt / this.fadeS);
    this.opacity += (this.target * maxOpacity - this.opacity) * k * 2;
    if (Math.abs(this.target * maxOpacity - this.opacity) < 0.002) this.opacity = this.target * maxOpacity;
    this.mat.opacity = this.opacity;
    this.mesh.visible = this.opacity > 0.003;
  }

  /** Place in sky-frame coords, `height` m above the eyes, facing down at you, top of text towards the top of your head. */
  placeOverhead(parent: Object3D, height: number, along = 0): void {
    parent.add(this.mesh);
    this.mesh.position.set(0, height, -along);
    this.mesh.quaternion.setFromRotationMatrix(
      new Matrix4().makeBasis(new Vector3(-1, 0, 0), new Vector3(0, 0, -1), new Vector3(0, -1, 0)),
    );
  }

  /** Lazy-follow the gaze in world space (before anchoring). */
  follow(headPos: Vector3, headFwd: Vector3, headUp: Vector3, dist: number, dt: number, tmp: Vector3): void {
    tmp.copy(headFwd).multiplyScalar(dist).add(headPos);
    const k = 1 - Math.exp(-dt / 0.8);
    this.mesh.position.lerp(tmp, k);
    this.mesh.up.copy(headUp);
    this.mesh.lookAt(headPos);
  }
}

/** Head-locked black sphere for fades. Uniform black, so head-locking is harmless. */
export class Fader {
  readonly mesh: Mesh;
  private readonly mat: MeshBasicMaterial;
  value = 1; // 1 = black
  target = 0;
  seconds = 4;

  constructor() {
    this.mat = new MeshBasicMaterial({ color: 0x000000, side: BackSide, transparent: true, opacity: 1, depthTest: false, depthWrite: false });
    this.mesh = new Mesh(new SphereGeometry(0.25, 16, 12), this.mat);
    this.mesh.renderOrder = 1000;
    this.mesh.frustumCulled = false;
  }

  update(dt: number): void {
    const step = dt / Math.max(this.seconds, 0.01);
    this.value = this.value < this.target ? Math.min(this.target, this.value + step) : Math.max(this.target, this.value - step);
    const v = this.value;
    this.mat.opacity = v * v * (3 - 2 * v);
    this.mesh.visible = this.mat.opacity > 0.002;
  }
}
