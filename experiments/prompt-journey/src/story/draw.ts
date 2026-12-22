/** Canvas text panels and the shared glow-particle layer. */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, DynamicDrawUsage, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial,
  PlaneGeometry, Points, ShaderMaterial, SRGBColorSpace, Color,
} from '@iwsdk/core';
import type { Caption } from './content.js';

export const FONT = 'Inter, Roboto, "Helvetica Neue", Arial, sans-serif';

export class Board {
  readonly canvas = document.createElement('canvas');
  readonly ctx: CanvasRenderingContext2D;
  readonly tex: CanvasTexture;
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  constructor(readonly w: number, readonly h: number, metresWide: number, onTop = false) {
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new CanvasTexture(this.canvas);
    this.tex.colorSpace = SRGBColorSpace;
    this.tex.minFilter = LinearMipmapLinearFilter;
    this.tex.magFilter = LinearFilter;
    this.tex.anisotropy = 4;
    this.mesh = new Mesh(
      new PlaneGeometry(metresWide, (metresWide * h) / w),
      new MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, depthTest: !onTop }),
    );
    this.mesh.renderOrder = onTop ? 20 : 10;
  }
  draw(fn: (c: CanvasRenderingContext2D, w: number, h: number) => void): this {
    this.ctx.clearRect(0, 0, this.w, this.h);
    fn(this.ctx, this.w, this.h);
    this.tex.needsUpdate = true;
    return this;
  }
}

function wrap(c: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, lh: number): number {
  let line = '';
  for (const word of text.split(' ')) {
    const t = line ? `${line} ${word}` : word;
    if (c.measureText(t).width > max && line) {
      c.fillText(line, x, y);
      line = word;
      y += lh;
    } else line = t;
  }
  c.fillText(line, x, y);
  return y + lh;
}

/** Dutch on the left, English on the right, same size and weight. */
export function drawCaption(b: Board, cap: Caption): void {
  b.draw((c, w, h) => {
    c.fillStyle = 'rgba(9,14,28,0.86)';
    c.beginPath();
    c.roundRect(4, 4, w - 8, h - 8, 44);
    c.fill();
    c.fillStyle = 'rgba(120,160,220,0.35)';
    c.fillRect(w / 2 - 1, 70, 2, h - 140);
    const col = (lang: string, [title, body]: [string, string], x: number) => {
      const max = w / 2 - 120;
      c.textBaseline = 'alphabetic';
      c.font = `600 34px ${FONT}`;
      c.fillStyle = '#7fb4ec';
      c.fillText(lang, x, 88);
      let size = 74;
      do c.font = `700 ${size}px ${FONT}`; while (c.measureText(title).width > max && (size -= 2) > 40);
      c.fillStyle = '#ffc169';
      c.fillText(title, x, 172);
      c.font = `400 49px ${FONT}`;
      c.fillStyle = '#eef3fc';
      wrap(c, body, x, 250, max, 64);
    };
    col('NEDERLANDS', cap.nl, 64);
    col('ENGLISH', cap.en, w / 2 + 56);
  });
}

/** Small floating label: main line, Dutch line, English line. */
export function label(main: string, nl: string, en: string, metres: number, color = '#ffffff', onTop = false): Mesh {
  const one = !nl && !en;
  const b = new Board(768, one ? 160 : 288, metres, onTop);
  b.draw((c, w, h) => {
    c.textAlign = 'center';
    c.lineJoin = 'round';
    c.strokeStyle = 'rgba(5,8,18,0.9)';
    const put = (t: string, y: number, font: string, fill: string) => {
      c.font = font;
      c.lineWidth = 14;
      c.strokeText(t, w / 2, y, w - 24);
      c.fillStyle = fill;
      c.fillText(t, w / 2, y, w - 24);
    };
    put(main, one ? h * 0.66 : 92, `700 ${one ? 92 : 80}px ${FONT}`, color);
    if (nl) put(nl, 172, `500 56px ${FONT}`, '#dfe9fa');
    if (en) put(en, 246, `500 56px ${FONT}`, '#a9c8f0');
  });
  b.mesh.userData.billboard = true;
  return b.mesh;
}

/** Immediate-mode additive glow points: call p() for every dot, every frame. */
export class Glow {
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  private n = 0;
  private pos: Float32Array;
  private col: Float32Array;
  constructor(readonly cap = 1600) {
    this.pos = new Float32Array(cap * 4);
    this.col = new Float32Array(cap * 3);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(cap * 3), 3));
    g.setAttribute('aPos', new BufferAttribute(this.pos, 4).setUsage(DynamicDrawUsage));
    g.setAttribute('aCol', new BufferAttribute(this.col, 3).setUsage(DynamicDrawUsage));
    const mat = new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending,
      uniforms: { uPx: { value: 900 } },
      vertexShader: `attribute vec4 aPos; attribute vec3 aCol; varying vec3 vC; uniform float uPx;
        void main() {
          vec4 mv = modelViewMatrix * vec4(aPos.xyz, 1.0);
          float s = length(modelViewMatrix[0].xyz);
          gl_Position = projectionMatrix * mv;
          float px = uPx * projectionMatrix[1][1] * aPos.w * s / max(-mv.z, 0.03);
          gl_PointSize = clamp(px, 2.0, 220.0);
          vC = aCol * min(1.0, px * 0.5);
        }`,
      fragmentShader: `varying vec3 vC;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          if (r > 1.0) discard;
          float core = smoothstep(0.32, 0.0, r), halo = pow(1.0 - r, 2.5);
          gl_FragColor = vec4(vC * (halo * 0.75 + core) + vec3(core * 0.45), 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }
  begin(uPx: number): void {
    this.n = 0;
    this.points.material.uniforms.uPx.value = uPx;
  }
  /** size = diameter of the halo in model metres */
  p(x: number, y: number, z: number, size: number, c: Color, gain = 1): void {
    const i = this.n;
    if (i >= this.cap || gain <= 0.004) return;
    this.pos[4 * i] = x; this.pos[4 * i + 1] = y; this.pos[4 * i + 2] = z; this.pos[4 * i + 3] = size;
    this.col[3 * i] = c.r * gain; this.col[3 * i + 1] = c.g * gain; this.col[3 * i + 2] = c.b * gain;
    this.n++;
  }
  end(): void {
    const g = this.points.geometry;
    g.setDrawRange(0, this.n);
    (g.getAttribute('aPos') as BufferAttribute).needsUpdate = true;
    (g.getAttribute('aCol') as BufferAttribute).needsUpdate = true;
  }
}
