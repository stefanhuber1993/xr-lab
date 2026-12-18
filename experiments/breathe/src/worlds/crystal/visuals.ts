/**
 * Crystal visuals: "cosmic jewel / laboratory of light".
 *  - atoms: additive point sprites, amber/rose gas -> iridescent ice -> gold, with a
 *    rim-angle colour shift (a jewel-like sheen) and a twinkle from belly jitter
 *  - bonds: LineSegments sharing the atoms' InterleavedBuffer; index = solid-like bonds
 *  - lance: a soft cursor sprite where the controller ray meets the cluster
 *  - nebula dome: far additive sphere; nebula computed per vertex (cheap), stars per pixel
 *  - palette keyframes over the world's 4 minutes ("movements")
 */
import {
  AdditiveBlending, BackSide, BufferAttribute, DynamicDrawUsage, BufferGeometry, Color, Float32BufferAttribute, InterleavedBuffer,
  InterleavedBufferAttribute, LineSegments, Mesh, Points, ShaderMaterial, SphereGeometry, Vector3,
} from '@iwsdk/core';

// ---------- palette movements ----------
interface Key { t: number; gasHot: number[]; gasCool: number[]; ice: number[]; iri: number; neb1: number[]; neb2: number[]; stars: number; bond: number }
const KEYS: Key[] = [
  { t: 0, gasHot: [1.0, 0.62, 0.3], gasCool: [0.75, 0.2, 0.16], ice: [0.35, 0.55, 1.0], iri: 0.2, neb1: [0.16, 0.035, 0.08], neb2: [0.04, 0.015, 0.06], stars: 0.35, bond: 0.15 },
  { t: 70, gasHot: [1.0, 0.55, 0.5], gasCool: [0.5, 0.18, 0.55], ice: [0.42, 0.5, 1.0], iri: 0.45, neb1: [0.09, 0.03, 0.15], neb2: [0.02, 0.025, 0.09], stars: 0.5, bond: 0.45 },
  { t: 135, gasHot: [0.85, 0.65, 1.0], gasCool: [0.3, 0.25, 0.7], ice: [0.45, 0.78, 1.0], iri: 0.8, neb1: [0.03, 0.06, 0.15], neb2: [0.0, 0.07, 0.09], stars: 0.75, bond: 0.8 },
  { t: 195, gasHot: [1.0, 0.85, 0.6], gasCool: [0.45, 0.45, 0.6], ice: [1.0, 0.82, 0.55], iri: 1.0, neb1: [0.04, 0.09, 0.09], neb2: [0.07, 0.045, 0.02], stars: 0.9, bond: 1.0 },
  { t: 250, gasHot: [1.0, 0.9, 0.8], gasCool: [0.5, 0.55, 0.7], ice: [0.85, 0.95, 1.0], iri: 1.0, neb1: [0.02, 0.08, 0.1], neb2: [0.06, 0.03, 0.08], stars: 1.0, bond: 1.0 },
];
const sm = (x: number) => x * x * (3 - 2 * x);

export class Palette {
  readonly gasHot = new Color(); readonly gasCool = new Color(); readonly ice = new Color();
  readonly neb1 = new Color(); readonly neb2 = new Color();
  iri = 0; stars = 0; bond = 0;
  update(t: number): void {
    let k = 0;
    while (k < KEYS.length - 2 && t > KEYS[k + 1].t) k++;
    const a = KEYS[k], b = KEYS[k + 1];
    const u = sm(Math.min(Math.max((t - a.t) / (b.t - a.t), 0), 1));
    const lerp3 = (c: Color, x: number[], y: number[]) => c.setRGB(x[0] + (y[0] - x[0]) * u, x[1] + (y[1] - x[1]) * u, x[2] + (y[2] - x[2]) * u);
    lerp3(this.gasHot, a.gasHot, b.gasHot); lerp3(this.gasCool, a.gasCool, b.gasCool); lerp3(this.ice, a.ice, b.ice);
    lerp3(this.neb1, a.neb1, b.neb1); lerp3(this.neb2, a.neb2, b.neb2);
    this.iri = a.iri + (b.iri - a.iri) * u;
    this.stars = a.stars + (b.stars - a.stars) * u;
    this.bond = a.bond + (b.bond - a.bond) * u;
  }
}

// ---------- shaders ----------
const ATOM_VERT = /* glsl */ `
attribute float aW;
// Direct, zero-lag breath layer (uBreath = eased level 0..1): radial expansion about the
// cluster centre, more for loose/hot atoms (an evaporated shell that blooms out on
// inhale and rains back on exhale) than for the crystal (thermal-expansion look).
uniform float uBreath; uniform float uWave;
vec3 breathe(vec3 p, float bonds) {
  float s = smoothstep(2.0, 9.0, bonds);
  float k = mix(0.62, 0.32, s);                 // ±31 % loose, ±16 % crystal
  return p * (1.0 + k * (uBreath - 0.5));
}
// exhale: a slow luminous wave travelling outward through the cluster
float exhaleWave(vec3 p) {
  float rw = 2.0 + uWave * 20.0;
  float d = (length(p) - rw) / 2.2;
  return exp(-d * d) * (1.0 - uWave) * step(0.001, uWave) ;
}

uniform float uPx; uniform float uSize; uniform float uLevel; uniform float uGain; uniform float uTime;
uniform float uIri; uniform float uShimmer;
uniform vec3 uGasHot; uniform vec3 uGasCool; uniform vec3 uIce;
uniform vec4 uLance;   // xyz reduced, w = strength (+ heat, - cool)
varying vec3 vCol;
void main() {
  float bonds = floor(aW);
  float hot = clamp((aW - bonds) * 4.0, 0.0, 1.0);
  vec3 bp = breathe(position, bonds);
  vec4 mv = modelViewMatrix * vec4(bp, 1.0);
  gl_Position = projectionMatrix * mv;
  float s = smoothstep(2.0, 9.0, bonds);
  vec3 gas = mix(uGasCool, uGasHot, hot);
  // jewel sheen: hue shifts with the rim angle (radial "facet" normal vs view), position and time
  vec3 nrm = normalize(normalMatrix * (position + vec3(0.0, 0.001, 0.0)));
  float fres = 1.0 - abs(dot(nrm, normalize(-mv.xyz)));
  float ph = 0.05 * uTime + 0.03 * dot(position, vec3(0.6, 0.8, 0.3)) + 0.7 * fres + 0.04 * bonds;
  vec3 irid = 0.55 + 0.45 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + ph));
  vec3 ice = mix(uIce, uIce * irid * 1.5, uIri * (0.35 + 0.65 * fres));
  ice = mix(ice, vec3(1.0), 0.25 * smoothstep(10.0, 12.0, bonds));
  // inhale gathers warmth and light (loose atoms most); crystal keeps a calmer glow
  float glow = mix((0.3 + 0.9 * hot) * (0.45 + 0.9 * uBreath), (0.45 + 0.35 * fres) * (0.75 + 0.35 * uBreath), s);
  glow += 0.9 * exhaleWave(position);
  // twinkle on belly jitter: per-atom phase, gentle (no strobing)
  float tw = sin(uTime * 7.0 + float(gl_VertexID) * 2.399);
  glow *= 1.0 + uShimmer * 0.8 * tw * tw;
  // lance glow
  vec3 dl = position - uLance.xyz;
  float wl = exp(-dot(dl, dl) / 12.0) * abs(uLance.w);
  vec3 col = mix(gas, ice, s);
  col = mix(col, uGasHot, 0.25 * s * uBreath);   // crystal warms at the top of the breath
  col = mix(col, uLance.w > 0.0 ? vec3(1.0, 0.45, 0.15) : vec3(0.5, 0.85, 1.0), clamp(wl, 0.0, 0.8));
  vCol = col * glow * (1.0 + wl) * uGain;
  gl_PointSize = max(uPx * uSize * mix(1.2, 0.8, s) / -mv.z, 1.5);
}`;
const ATOM_FRAG = /* glsl */ `
varying vec3 vCol;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(vCol * a * a, 1.0);
}`;

const BOND_VERT = /* glsl */ `
attribute float aW;
// Direct, zero-lag breath layer (uBreath = eased level 0..1): radial expansion about the
// cluster centre, more for loose/hot atoms (an evaporated shell that blooms out on
// inhale and rains back on exhale) than for the crystal (thermal-expansion look).
uniform float uBreath; uniform float uWave;
vec3 breathe(vec3 p, float bonds) {
  float s = smoothstep(2.0, 9.0, bonds);
  float k = mix(0.62, 0.32, s);                 // ±31 % loose, ±16 % crystal
  return p * (1.0 + k * (uBreath - 0.5));
}
// exhale: a slow luminous wave travelling outward through the cluster
float exhaleWave(vec3 p) {
  float rw = 2.0 + uWave * 20.0;
  float d = (length(p) - rw) / 2.2;
  return exp(-d * d) * (1.0 - uWave) * step(0.001, uWave) ;
}

uniform float uGain; uniform float uTime; uniform float uLevel;
uniform vec3 uIce;
varying vec3 vCol;
void main() {
  float bonds = floor(aW);
  vec4 mv = modelViewMatrix * vec4(breathe(position, bonds), 1.0);
  gl_Position = projectionMatrix * mv;
  float s = smoothstep(6.0, 11.0, bonds);
  float pulse = 0.8 + 0.2 * sin(uTime * 0.5 + dot(position, vec3(0.3, 0.5, 0.2)));
  // bonds glow strongest at the bottom of the exhale: crystallised calm
  float calm = 1.0 - smoothstep(0.0, 0.85, uBreath);
  vCol = mix(uIce, vec3(1.0), 0.35) * s * pulse * (0.25 + 1.1 * calm + 0.8 * exhaleWave(position)) * uGain;
}`;
const BOND_FRAG = /* glsl */ `
varying vec3 vCol;
void main() { gl_FragColor = vec4(vCol, 1.0); }`;

const LANCE_VERT = /* glsl */ `
uniform float uPx; uniform float uSize;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uPx * uSize / -mv.z;
}`;
const LANCE_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uGain; uniform float uTime;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float d = length(p);
  float core = exp(-d * d * 60.0);
  float rr = (d - 0.3 - 0.03 * sin(uTime * 2.0)) * 22.0;
  float ring = exp(-rr * rr) * 0.5;
  gl_FragColor = vec4(uColor * (core + ring) * smoothstep(0.5, 0.4, d) * uGain, 1.0);
}`;

const HALO_VERT = /* glsl */ `
uniform float uPx; uniform float uSize;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = min(uPx * uSize / -mv.z, 1400.0);
}`;
const HALO_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uGain;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-d * d * 4.0) * smoothstep(1.0, 0.7, d);
  gl_FragColor = vec4(uColor * a * uGain, 1.0);
}`;

const DOME_VERT = /* glsl */ `
uniform float uTime; uniform vec3 uNeb1; uniform vec3 uNeb2; uniform float uGain;
varying vec3 vDir; varying vec3 vNeb;
float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
void main() {
  vDir = normalize(position);
  vec3 q = vDir * 2.2 + vec3(0.0, 0.0, uTime * 0.004);
  float n = vnoise(q) * 0.55 + vnoise(q * 2.3 + 4.1) * 0.3 + vnoise(q * 5.1 + 9.7) * 0.15;
  float bd = dot(vDir, normalize(vec3(0.4, 0.2, 1.0))) * 2.2;
  float band = exp(-bd * bd); // a milky band across the sky
  float dens = smoothstep(0.35, 0.85, n) * (0.35 + 0.65 * band);
  vNeb = (mix(uNeb2, uNeb1, smoothstep(0.4, 0.8, n)) * dens + uNeb2 * 0.25) * uGain;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const DOME_FRAG = /* glsl */ `
uniform float uStars; uniform float uGain; uniform float uTime;
varying vec3 vDir; varying vec3 vNeb;
float h2(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
void main() {
  vec3 d = normalize(vDir) * 160.0;
  vec3 c = floor(d);
  float h = h2(c);
  float st = 0.0;
  if (h > 0.985) {
    vec3 sp = c + 0.5 + 0.3 * (vec3(h2(c + 1.3), h2(c + 2.7), h2(c + 5.1)) - 0.5);
    float r = length(d - sp);
    float tw = 0.75 + 0.25 * sin(uTime * (0.5 + h * 2.0) + h * 40.0);
    st = smoothstep(0.42, 0.0, r) * (h - 0.985) * 66.0 * tw;
  }
  vec3 starCol = mix(vec3(1.0, 0.85, 0.7), vec3(0.7, 0.85, 1.0), fract(h * 91.0));
  gl_FragColor = vec4(vNeb + starCol * st * uStars * 0.55 * uGain, 1.0);
}`;

export class CrystalVisuals {
  readonly atoms: Points;
  readonly bonds: LineSegments;
  readonly lance: Points;
  readonly dome: Mesh;
  readonly halo: Points;
  readonly haloMat: ShaderMaterial;
  readonly atomMat: ShaderMaterial;
  readonly bondMat: ShaderMaterial;
  readonly lanceMat: ShaderMaterial;
  readonly domeMat: ShaderMaterial;
  readonly bondIndex: Uint32Array;
  private readonly bondAttr: BufferAttribute;
  private readonly geos: BufferGeometry[] = [];
  readonly lancePos = new Vector3();

  constructor(attr: InterleavedBuffer, n: number, sigma: number, centerY: number) {
    const add = (g: BufferGeometry) => { this.geos.push(g); return g; };
    const common = { transparent: true, depthWrite: false, blending: AdditiveBlending } as const;
    // atoms
    const ag = add(new BufferGeometry());
    ag.setAttribute('position', new InterleavedBufferAttribute(attr, 3, 0));
    ag.setAttribute('aW', new InterleavedBufferAttribute(attr, 1, 3));
    this.atomMat = new ShaderMaterial({
      uniforms: {
        uPx: { value: 700 }, uSize: { value: 0.05 }, uLevel: { value: 0.5 }, uGain: { value: 0 }, uTime: { value: 0 },
        uIri: { value: 0 }, uShimmer: { value: 0 },
        uGasHot: { value: new Color() }, uGasCool: { value: new Color() }, uIce: { value: new Color() },
        uLance: { value: [0, 0, 1000, 0] }, uBreath: { value: 0.5 }, uWave: { value: 0 },
      },
      vertexShader: ATOM_VERT, fragmentShader: ATOM_FRAG, ...common,
    });
    this.atoms = new Points(ag, this.atomMat);
    // bonds share the same vertex buffer, indexed by bonded pairs
    const bg = add(new BufferGeometry());
    bg.setAttribute('position', new InterleavedBufferAttribute(attr, 3, 0));
    bg.setAttribute('aW', new InterleavedBufferAttribute(attr, 1, 3));
    this.bondIndex = new Uint32Array(n * 8);
    this.bondAttr = new BufferAttribute(this.bondIndex, 1);
    this.bondAttr.setUsage(DynamicDrawUsage);
    bg.setIndex(this.bondAttr);
    bg.setDrawRange(0, 0);
    this.bondMat = new ShaderMaterial({
      uniforms: { uGain: { value: 0 }, uTime: { value: 0 }, uLevel: { value: 0.5 }, uIce: { value: new Color() }, uBreath: { value: 0.5 }, uWave: { value: 0 } },
      vertexShader: BOND_VERT, fragmentShader: BOND_FRAG, ...common,
    });
    this.bonds = new LineSegments(bg, this.bondMat);
    // lance cursor
    const lg = add(new BufferGeometry());
    lg.setAttribute('position', new Float32BufferAttribute([0, 0, 0], 3));
    this.lanceMat = new ShaderMaterial({
      uniforms: { uPx: { value: 700 }, uSize: { value: 0.35 }, uColor: { value: new Color(1, 0.5, 0.2) }, uGain: { value: 0 }, uTime: { value: 0 } },
      vertexShader: LANCE_VERT, fragmentShader: LANCE_FRAG, ...common,
    });
    this.lance = new Points(lg, this.lanceMat);
    // breathing halo around the cluster
    const hg = add(new BufferGeometry());
    hg.setAttribute('position', new Float32BufferAttribute([0, 0, 0], 3));
    this.haloMat = new ShaderMaterial({
      uniforms: { uPx: { value: 700 }, uSize: { value: 1.6 }, uColor: { value: new Color() }, uGain: { value: 0 } },
      vertexShader: HALO_VERT, fragmentShader: HALO_FRAG, ...common,
    });
    this.halo = new Points(hg, this.haloMat);
    this.halo.position.set(0, centerY, 0);
    this.halo.frustumCulled = false;
    this.halo.renderOrder = -5;
    // nebula dome
    const dg = add(new SphereGeometry(80, 64, 32));
    this.domeMat = new ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uNeb1: { value: new Color() }, uNeb2: { value: new Color() }, uGain: { value: 0 }, uStars: { value: 0 } },
      vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, side: BackSide, ...common,
    });
    this.dome = new Mesh(dg, this.domeMat);
    this.dome.renderOrder = -10;

    for (const o of [this.atoms, this.bonds]) {
      o.frustumCulled = false;
      o.position.set(0, centerY, 0);
      o.scale.setScalar(sigma);
    }
    this.lance.frustumCulled = false;
    this.dome.frustumCulled = false;
  }

  /** Bonds from the readback tail (4 partner indices per atom, -1 = none). */
  setBonds(tail: Float32Array, n: number): void {
    const idx = this.bondIndex;
    let k = 0;
    for (let i = 0; i < n; i++) {
      for (let s = 0; s < 4; s++) {
        const j = tail[i * 4 + s];
        if (j < 0) break;
        idx[k++] = i; idx[k++] = j;
      }
    }
    this.bonds.geometry.setDrawRange(0, k);
    this.bondAttr.clearUpdateRanges();
    this.bondAttr.addUpdateRange(0, k);
    this.bondAttr.needsUpdate = true;
  }

  /** e = eased breath level 0..1 (zero lag), wave = exhale wave progress (0 = off). */
  apply(pal: Palette, t: number, e: number, wave: number, gain: number, shimmer: number): void {
    const level = e;
    const a = this.atomMat.uniforms;
    a.uBreath.value = e; a.uWave.value = wave;
    const bu = this.bondMat.uniforms;
    bu.uBreath.value = e; bu.uWave.value = wave;
    // halo: swells and warms on inhale, settles cool and faint on exhale
    const h = this.haloMat.uniforms;
    h.uSize.value = 1.3 + 1.1 * e;
    (h.uColor.value as Color).copy(pal.ice).lerp(pal.gasHot, 0.25 + 0.5 * e);
    h.uGain.value = gain * (0.12 + 0.45 * e);
    a.uTime.value = t; a.uLevel.value = level; a.uGain.value = gain; a.uIri.value = pal.iri; a.uShimmer.value = shimmer;
    (a.uGasHot.value as Color).copy(pal.gasHot); (a.uGasCool.value as Color).copy(pal.gasCool); (a.uIce.value as Color).copy(pal.ice);
    const b = this.bondMat.uniforms;
    b.uTime.value = t; b.uLevel.value = level; b.uGain.value = gain * 0.55 * pal.bond; (b.uIce.value as Color).copy(pal.ice);
    const d = this.domeMat.uniforms;
    // the whole sky breathes: nebula brightness ±45 %
    d.uTime.value = t; d.uGain.value = (gain / 0.22) * (0.55 + 0.9 * e); d.uStars.value = pal.stars;
    (d.uNeb1.value as Color).copy(pal.neb1); (d.uNeb2.value as Color).copy(pal.neb2);
    this.dome.rotation.y = t * 0.003;
    this.lanceMat.uniforms.uTime.value = t;
  }

  setVisible(v: boolean): void {
    this.atoms.visible = v; this.bonds.visible = v; this.dome.visible = v; this.halo.visible = v;
    if (!v) this.lance.visible = false;
  }

  dispose(): void {
    for (const o of [this.atoms, this.bonds, this.lance, this.dome, this.halo]) o.removeFromParent();
    for (const g of this.geos) g.dispose();
    for (const m of [this.atomMat, this.bondMat, this.lanceMat, this.domeMat, this.haloMat]) m.dispose();
  }
}
