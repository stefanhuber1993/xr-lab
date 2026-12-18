/**
 * Stylised, cheap rendering: no lights, no shadows, all unlit shaders.
 *
 * Dust: one THREE.Points draw. Positions come from the compute readback as a
 * normalized Uint16 attribute (x, y, z, heat). The vertex shader applies
 * point-mass gravitational lensing around each black hole: a source at
 * angle θ from the lens appears at θ± = (θ ± √(θ² + 4θ_E²))/2 with
 * θ_E² = 2 r_s (D_s − D_l)/(D_l D_s), brightened by the magnification μ±.
 * A second draw of the same buffer renders the inner (secondary) images,
 * so Einstein rings close up when dust passes behind a hole.
 */
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  GLSL3,
  Group,
  Mesh,
  MeshBasicMaterial,
  OneFactor,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  Vector4,
} from '@iwsdk/core';
import { BOUNDS_MIN, BOUNDS_SIZE } from './layout.js';
import type { Body } from './bodies.js';

const DUST_VERT = /* glsl */ `
in vec4 packed;
uniform vec3 uBMin;
uniform vec3 uBSize;
uniform float uSize;
uniform float uPixelScale;
uniform vec4 uBH[4];
uniform int uNBH;
uniform float uLens;
uniform float uSecondary;
out vec3 vColor;
out float vAlpha;

float hash(float n) { return fract(sin(n) * 43758.5453123); }

void main() {
  vec3 wp = uBMin + packed.xyz * uBSize;
  float heat = packed.w;
  vec3 pv = (modelViewMatrix * vec4(wp, 1.0)).xyz;
  float mag = 1.0;
  bool lensed = false;
  if (uLens > 0.5) {
    float Ds = length(pv);
    vec3 dP = pv / Ds;
    for (int k = 0; k < 4; k++) {
      if (k >= uNBH) break;
      vec3 bv = (modelViewMatrix * vec4(uBH[k].xyz, 1.0)).xyz;
      float Dl = length(bv);
      if (Ds <= Dl + uBH[k].w) continue;          // in front of the lens: unaffected
      vec3 dB = bv / Dl;
      float c = clamp(dot(dP, dB), -1.0, 1.0);
      float th = acos(c);
      if (th > 1.0) continue;
      float thE2 = 2.0 * uBH[k].w * (Ds - Dl) / (Dl * Ds);
      float root = sqrt(th * th + 4.0 * thE2);
      float thNew = uSecondary > 0.5 ? 0.5 * (th - root) : 0.5 * (th + root);
      vec3 perp = dP - dB * c;
      float pl = length(perp);
      perp = pl > 1e-6 ? perp / pl : normalize(cross(dB, vec3(0.0, 1.0, 0.0)));
      dP = dB * cos(thNew) + perp * sin(thNew);
      float u2 = th * th / thE2;
      float u = sqrt(u2);
      float base = (u2 + 2.0) / (2.0 * u * sqrt(u2 + 4.0) + 1e-3);
      mag *= uSecondary > 0.5 ? max(base - 0.5, 0.0) : base + 0.5;
      lensed = true;
    }
    pv = dP * Ds;
  }
  if (uSecondary > 0.5 && !lensed) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);   // clipped
    gl_PointSize = 0.0;
    return;
  }
  mag = min(mag, 6.0);
  float id = float(gl_VertexID);
  float r = hash(id * 0.1234 + 1.7);
  vec3 base = r < 0.62 ? vec3(1.0, 0.80, 0.52) : (r < 0.86 ? vec3(1.0, 0.42, 0.42) : vec3(0.55, 0.72, 1.0));
  base *= 0.55 + 0.45 * hash(id * 0.731);
  vec3 hot = vec3(0.8, 0.92, 1.0) * 1.6;
  vColor = mix(base, hot, heat * heat);
  vAlpha = (0.45 + 0.55 * heat) * mag;
  gl_Position = projectionMatrix * vec4(pv, 1.0);
  float px = uSize * (1.0 + 0.8 * heat) * uPixelScale * projectionMatrix[1][1] / max(-pv.z, 0.05);
  gl_PointSize = clamp(px * sqrt(min(mag, 4.0)), 1.5, 28.0);
}
`;

const DUST_FRAG = /* glsl */ `
in vec3 vColor;
in float vAlpha;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float a = exp(-r2 * 3.5) * vAlpha;
  outColor = vec4(vColor * a, a * 0.22);
}
`;

const BILLBOARD_VERT = /* glsl */ `
uniform float uScale;
varying vec2 vUv;
void main() {
  vUv = position.xy;
  vec4 c = viewMatrix * modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  c.xy += position.xy * uScale;
  gl_Position = projectionMatrix * c;
}
`;

const RING_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uInner;
uniform float uTime;
uniform float uFlash;
varying vec2 vUv;
void main() {
  float r = length(vUv);
  float a = atan(vUv.y, vUv.x);
  float ring = exp(-pow((r - uInner) / 0.03, 2.0));
  float halo = step(uInner, r) * exp(-(r - uInner) * 5.0) * 0.28;
  float dop = 1.0 + 0.75 * sin(a - uTime * 0.9);   // Doppler-beamed side
  float i = (ring * 1.3 * dop + halo) * (1.0 + 2.5 * uFlash) * smoothstep(1.0, 0.75, r);
  gl_FragColor = vec4(uColor * i, i * 0.4);
}
`;

const HALO_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uFlash;
uniform float uStrength;
varying vec2 vUv;
void main() {
  float r2 = dot(vUv, vUv);
  float i = exp(-r2 * 6.0) * uStrength * (1.0 + 2.0 * uFlash) * smoothstep(1.0, 0.7, sqrt(r2));
  gl_FragColor = vec4(uColor * i, i * 0.3);
}
`;

const PLANET_VERT = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

const PLANET_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uFlash;
uniform float uStar;
varying vec3 vN;
varying vec3 vV;
void main() {
  float ndv = max(dot(normalize(vN), normalize(vV)), 0.0);
  if (uStar > 0.5) {
    // A star: bright core, limb darkening towards a warm rim.
    vec3 c = mix(uColor * 1.2, vec3(1.0, 0.97, 0.9) * 1.6, pow(ndv, 1.5));
    gl_FragColor = vec4(c + uFlash, 1.0);
    return;
  }
  float band = 0.5 + 0.5 * sin(vN.y * 9.0);
  vec3 c = uColor * (0.25 + 0.55 * ndv + 0.15 * band);
  c += pow(1.0 - ndv, 3.0) * vec3(1.0, 0.95, 0.85) * 0.9;
  c += uFlash * vec3(1.0);
  gl_FragColor = vec4(c, 1.0);
}
`;

function additive(mat: ShaderMaterial): ShaderMaterial {
  mat.transparent = true;
  mat.depthWrite = false;
  mat.blending = CustomBlending;
  mat.blendSrc = OneFactor;
  mat.blendDst = OneFactor;
  mat.blendSrcAlpha = OneFactor;
  mat.blendDstAlpha = OneFactor;
  return mat;
}

class HoleVisual {
  readonly group = new Group();
  readonly shadow: Mesh;
  readonly ring: Mesh;
  readonly ringMat: ShaderMaterial;
  constructor(sphere: SphereGeometry, quad: PlaneGeometry, black: MeshBasicMaterial) {
    this.shadow = new Mesh(sphere, black);
    this.shadow.renderOrder = 1;
    this.ringMat = additive(new ShaderMaterial({
      uniforms: {
        uScale: { value: 0.1 }, uColor: { value: new Color(1.0, 0.78, 0.45) },
        uInner: { value: 1 / 2.6 }, uTime: { value: 0 }, uFlash: { value: 0 },
      },
      vertexShader: BILLBOARD_VERT,
      fragmentShader: RING_FRAG,
    }));
    this.ring = new Mesh(quad, this.ringMat);
    this.ring.renderOrder = 3;
    this.ring.frustumCulled = false;
    this.group.add(this.shadow, this.ring);
    this.group.visible = false;
  }
  set(x: number, y: number, z: number, horizon: number, flash: number, time: number, grow: number, sc: number): void {
    this.group.visible = true;
    this.group.position.set(x, y, z);
    const shadowR = horizon * 2.2 * grow;
    this.shadow.scale.setScalar(shadowR);
    this.ringMat.uniforms.uScale.value = shadowR * 2.6 * sc;
    this.ringMat.uniforms.uTime.value = time;
    this.ringMat.uniforms.uFlash.value = flash;
  }
}

class PlanetVisual {
  readonly group = new Group();
  readonly mat: ShaderMaterial;
  readonly haloMat: ShaderMaterial;
  constructor(sphere: SphereGeometry, quad: PlaneGeometry) {
    this.mat = new ShaderMaterial({
      uniforms: { uColor: { value: new Color() }, uFlash: { value: 0 }, uStar: { value: 0 } },
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_FRAG,
    });
    const ball = new Mesh(sphere, this.mat);
    this.haloMat = additive(new ShaderMaterial({
      uniforms: { uScale: { value: 0.1 }, uColor: { value: new Color() }, uFlash: { value: 0 }, uStrength: { value: 0.5 } },
      vertexShader: BILLBOARD_VERT,
      fragmentShader: HALO_FRAG,
    }));
    const halo = new Mesh(quad, this.haloMat);
    halo.renderOrder = 3;
    halo.frustumCulled = false;
    this.group.add(ball, halo);
    this.group.visible = false;
  }
}

export class GravityView {
  /** Scene root: the veil (room-fixed) and the system frame. */
  readonly root = new Group();
  /** The system's local frame: placed, turned and scaled in the room. */
  readonly frame = new Group();
  readonly dustMat: ShaderMaterial;
  readonly dustMat2: ShaderMaterial;
  readonly veilMat: MeshBasicMaterial;
  private readonly geom = new BufferGeometry();
  private attr!: BufferAttribute;
  private readonly holes: HoleVisual[] = [];
  private readonly planets: PlanetVisual[] = [];
  private readonly wells: { mesh: Mesh; mat: ShaderMaterial }[] = [];
  private readonly bh = Array.from({ length: 4 }, () => new Vector4());


  constructor() {
    const sphere = new SphereGeometry(1, 32, 16);
    const quad = new PlaneGeometry(2, 2);
    const black = new MeshBasicMaterial({ color: 0x000000 });

    const uniforms = {
      uBMin: { value: new Vector3(...BOUNDS_MIN) },
      uBSize: { value: new Vector3(...BOUNDS_SIZE) },
      uSize: { value: 0.0035 },
      uPixelScale: { value: 500 },
      uBH: { value: this.bh },
      uNBH: { value: 0 },
      uLens: { value: 1 },
      uSecondary: { value: 0 },
    };
    this.dustMat = additive(new ShaderMaterial({ glslVersion: GLSL3, uniforms, vertexShader: DUST_VERT, fragmentShader: DUST_FRAG }));
    this.dustMat2 = additive(new ShaderMaterial({
      glslVersion: GLSL3,
      uniforms: { ...uniforms, uSecondary: { value: 1 } },
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
    }));
    this.setCount(0, new Uint16Array(4));
    for (const [mat, order] of [[this.dustMat, 2], [this.dustMat2, 2]] as const) {
      const pts = new Points(this.geom, mat);
      pts.frustumCulled = false;
      pts.renderOrder = order;
      this.frame.add(pts);
    }

    // Darkens the passthrough so the dust glows (alpha only matters in AR).
    this.veilMat = new MeshBasicMaterial({ color: 0x000000, side: BackSide, transparent: true, opacity: 0.5, depthWrite: false });
    const veil = new Mesh(new SphereGeometry(40, 16, 8), this.veilMat);
    veil.renderOrder = -10;
    veil.frustumCulled = false;
    this.root.add(veil, this.frame);

    for (let k = 0; k < 5; k++) {
      const h = new HoleVisual(sphere, quad, black);
      this.holes.push(h);
      this.frame.add(h.group);
    }
    for (let k = 0; k < 10; k++) {
      const p = new PlanetVisual(sphere, quad);
      this.planets.push(p);
      this.frame.add(p.group);
    }
    for (let k = 0; k < 2; k++) {
      const mat = additive(new ShaderMaterial({
        uniforms: { uScale: { value: 0.05 }, uColor: { value: new Color(0.7, 0.85, 1.0) }, uFlash: { value: 0 }, uStrength: { value: 0 } },
        vertexShader: BILLBOARD_VERT,
        fragmentShader: HALO_FRAG,
      }));
      const mesh = new Mesh(quad, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.wells.push({ mesh, mat });
      this.frame.add(mesh);
    }
  }

  /** Bind the engine's readback array as the vertex attribute (no copy). */
  setCount(n: number, data: Uint16Array): void {
    this.attr = new BufferAttribute(data, 4, true);
    this.geom.setAttribute('packed', this.attr);
    // three needs a 'position' attribute to know the draw count.
    this.geom.setAttribute('position', new BufferAttribute(new Float32Array(3 * Math.max(n, 1)), 3));
    this.geom.setDrawRange(0, n);
  }

  dustChanged(): void {
    this.attr.needsUpdate = true;
  }

  update(
    bodies: readonly Body[], time: number, opts: { size: number; pixelScale: number; lensing: boolean; dim: number; scale: number },
    wells: readonly { x: number; y: number; z: number; strength: number }[],
    forge: { x: number; y: number; z: number; horizon: number; on: boolean },
  ): void {
    const u = this.dustMat.uniforms;
    const sc = opts.scale;
    u.uSize.value = opts.size * sc;
    u.uPixelScale.value = opts.pixelScale;
    u.uLens.value = opts.lensing ? 1 : 0;
    const u2 = this.dustMat2.uniforms;
    u2.uSize.value = opts.size * sc;
    u2.uPixelScale.value = opts.pixelScale;
    u2.uLens.value = opts.lensing ? 1 : 0;
    this.veilMat.opacity = opts.dim;
    this.veilMat.visible = opts.dim > 0.01;

    let nh = 0, np = 0;
    for (const b of bodies) {
      if (!b.alive) continue;
      const grow = Math.min(1, 0.3 + b.age * 1.5);
      if (b.kind === 'bh' && nh < 4) {
        this.holes[nh].set(b.x[0], b.x[1], b.x[2], b.radius, b.flash, time, grow, sc);
        this.bh[nh].set(b.x[0], b.x[1], b.x[2], b.radius * sc);
        nh++;
      } else if (b.kind !== 'bh' && np < 10) {
        const p = this.planets[np++];
        const star = b.kind === 'star';
        p.group.visible = true;
        p.group.position.set(b.x[0], b.x[1], b.x[2]);
        p.group.children[0].scale.setScalar(b.radius * grow);
        p.mat.uniforms.uColor.value.setRGB(b.color[0], b.color[1], b.color[2]);
        p.mat.uniforms.uFlash.value = b.flash * 0.5;
        p.mat.uniforms.uStar.value = star ? 1 : 0;
        p.haloMat.uniforms.uColor.value.setRGB(b.color[0], b.color[1], b.color[2]);
        p.haloMat.uniforms.uFlash.value = b.flash;
        p.haloMat.uniforms.uStrength.value = star ? 1.4 : 0.5;
        // Small planets get a relatively larger glow so you can find (and grab) them.
        p.haloMat.uniforms.uScale.value = (star ? b.radius * 5 : Math.max(b.radius * 4, 0.035)) * sc;
      }
    }
    let nLens = nh;
    if (forge.on) {
      this.holes[4].set(forge.x, forge.y, forge.z, forge.horizon, 0.5 + 0.5 * Math.sin(time * 12), time, 1, sc);
      if (nLens < 4) this.bh[nLens++].set(forge.x, forge.y, forge.z, forge.horizon * sc);
    } else {
      this.holes[4].group.visible = false;
    }
    for (let k = nh; k < 4; k++) this.holes[k].group.visible = false;
    for (let k = np; k < 10; k++) this.planets[k].group.visible = false;
    u.uNBH.value = nLens;
    u2.uNBH.value = nLens;

    for (let k = 0; k < 2; k++) {
      const w = wells[k];
      const v = this.wells[k];
      v.mesh.visible = !!w && w.strength > 0.01;
      if (w && v.mesh.visible) {
        v.mesh.position.set(w.x, w.y, w.z);
        v.mat.uniforms.uStrength.value = 0.25 + 0.75 * w.strength;
        v.mat.uniforms.uScale.value = (0.03 + 0.05 * w.strength) * sc;
        v.mat.uniforms.uFlash.value = 0.3 * Math.sin(time * 6) * w.strength;
      }
    }
  }
}

