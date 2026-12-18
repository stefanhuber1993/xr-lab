/** A small canvas-texture quad for debug read-outs (redraw sparingly). */
import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry } from '@iwsdk/core';

export class CanvasQuad {
  readonly canvas = document.createElement('canvas');
  readonly g: CanvasRenderingContext2D;
  readonly mesh: Mesh;
  private readonly tex: CanvasTexture;

  constructor(pxW: number, pxH: number, width: number) {
    this.canvas.width = pxW;
    this.canvas.height = pxH;
    this.g = this.canvas.getContext('2d')!;
    this.tex = new CanvasTexture(this.canvas);
    this.mesh = new Mesh(
      new PlaneGeometry(width, (width * pxH) / pxW),
      new MeshBasicMaterial({ map: this.tex, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false }),
    );
    this.mesh.renderOrder = 950;
    this.mesh.visible = false;
  }

  commit(): void {
    this.tex.needsUpdate = true;
  }
}
