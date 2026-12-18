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
  Group, InterleavedBufferAttribute, LineSegments, Mesh, Points, ShaderMaterial, SphereGeometry, Vector3,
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
// Direct, zero-lag breath layer (uBreath = eased level). The cluster (r < 10σ) scales
// uniformly (±15 %: the lattice stays regular); the gas beyond blooms out further on
// inhale and falls back on exhale. Exhale: a slow luminous wave travels outward.
const BREATH_GLSL = /* glsl */ `
uniform float uBreath; uniform float uWave; uniform float uN;
vec3 breathe(vec3 p) {
  float k = 0.3 + 0.35 * smoothstep(10.0, 16.0, length(p));
  return p * (1.0 + k * (uBreath - 0.5));
}
float exhaleWave(vec3 p) {
  float rw = 2.0 + uWave * 20.0;
  float d = (length(p) - rw) / 2.2;
  return exp(-d * d) * (1.0 - uWave) * step(0.001, uWave);
}
// w = cls·16 + bonds + speedFrac; cls 0 gas, 1 liquid, 2 solid, 3 fcc, 4 hcp
void decode(float w, out float cls, out float bonds, out float spd) {
  cls = floor(w / 16.0 + 0.001);
  float rem = w - cls * 16.0;
  bonds = floor(rem);
  spd = rem - bonds;
}
const vec3 C_GAS = vec3(0.95, 0.32, 0.12);
const vec3 C_LIQ = vec3(1.0, 0.62, 0.22);
const vec3 C_SOL = vec3(0.75, 0.85, 0.95);
const vec3 C_FCC = vec3(0.42, 0.72, 1.0);
const vec3 C_HCP = vec3(0.78, 0.48, 1.0);
vec3 classColor(float cls) {
  return cls < 0.5 ? C_GAS : cls < 1.5 ? C_LIQ : cls < 2.5 ? C_SOL : cls < 3.5 ? C_FCC : C_HCP;
}
`;

const ATOM_VERT = /* glsl */ `
attribute float aW;
uniform float uPx; uniform float uSize; uniform float uGain; uniform float uTime;
uniform float uIri; uniform float uShimmer;
uniform vec3 uTint;
uniform vec4 uLance;   // xyz local reduced, w = strength (+ heat, - cool)
${BREATH_GLSL}
varying vec3 vCol; varying float vSharp;
void main() {
  float cls, bonds, spd;
  decode(aW, cls, bonds, spd);
  float hot = clamp(spd * 4.0, 0.0, 1.0);
  vec3 bp = breathe(position);
  vec4 mv = modelViewMatrix * vec4(bp, 1.0);
  gl_Position = projectionMatrix * mv;
  float solid = step(1.5, cls);
  vec3 col = classColor(cls);
  // solid: crystalline sheen by rim angle; tinted by the movement palette
  vec3 nrm = normalize(normalMatrix * (position + vec3(0.0, 0.001, 0.0)));
  float fres = 1.0 - abs(dot(nrm, normalize(-mv.xyz)));
  vec3 irid = 0.6 + 0.4 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + 0.04 * uTime + 0.6 * fres));
  col = mix(col, col * irid * 1.3, uIri * 0.5 * solid);
  col = mix(col, uTint, 0.15);
  float glow;
  if (cls < 0.5) glow = (0.25 + 0.6 * hot) * (0.5 + 0.8 * uBreath);                 // gas: faint sparks
  else if (cls < 1.5) glow = (0.5 + 0.12 * bonds + 0.4 * hot) * (0.6 + 0.6 * uBreath); // liquid; interface (bonds 3-6) = melting front glows
  else glow = (0.65 + 0.3 * fres) * (0.85 + 0.25 * uBreath);                         // crystal: steady, crisp
  glow += 0.8 * exhaleWave(position);
  float tw = sin(uTime * 7.0 + float(gl_VertexID) * 2.399);
  glow *= 1.0 + uShimmer * 0.8 * tw * tw;
  vec3 dl = position - uLance.xyz;
  float wl = exp(-dot(dl, dl) / 12.0) * abs(uLance.w);
  col = mix(col, uLance.w > 0.0 ? vec3(1.0, 0.45, 0.15) : vec3(0.5, 0.85, 1.0), clamp(wl, 0.0, 0.8));
  vCol = col * glow * (1.0 + wl) * uGain;
  vSharp = solid;
  float size = cls < 0.5 ? 0.65 : 1.0;            // bead diameter 0.6σ (gas 0.4σ): gaps show the lattice
  gl_PointSize = max(uPx * uSize * size / -mv.z, 2.0);
}`;
// Opaque shaded spheres (point-sprite impostors, depth-written): discrete beads.
const ATOM_FRAG = /* glsl */ `
varying vec3 vCol; varying float vSharp;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * 2.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  vec3 n = vec3(p.x, -p.y, sqrt(1.0 - r2));
  float lam = max(dot(n, normalize(vec3(-0.35, 0.45, 0.82))), 0.0);
  float spec = pow(max(dot(n, normalize(vec3(-0.2, 0.3, 1.0))), 0.0), 24.0);
  float rim = pow(1.0 - n.z, 2.0);
  vec3 c = vCol * (0.28 + 0.8 * lam) + vec3(spec * 0.35 * (0.4 + 0.6 * vSharp)) + vCol * rim * 0.35;
  gl_FragColor = vec4(c, 1.0);
}`;

// Faint additive glow around liquid and gas atoms only (solid ones are culled).
const GLOW_VERT = /* glsl */ `
attribute float aW;
uniform float uPx; uniform float uSize; uniform float uGain;
${BREATH_GLSL}
varying vec3 vCol;
void main() {
  float cls, bonds, spd;
  decode(aW, cls, bonds, spd);
  vec4 mv = modelViewMatrix * vec4(breathe(position), 1.0);
  gl_Position = projectionMatrix * mv;
  float on = 1.0 - step(1.5, cls);
  float hot = clamp(spd * 4.0, 0.0, 1.0);
  vCol = classColor(cls) * (0.25 + 0.5 * hot) * (0.5 + 0.7 * uBreath) * uGain * on;
  gl_PointSize = on * uPx * uSize / -mv.z;
}`;
const GLOW_FRAG = /* glsl */ `
varying vec3 vCol;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-d * d * 3.5) * (1.0 - smoothstep(0.8, 1.0, d));
  gl_FragColor = vec4(vCol * a, 1.0);
}`;

// Lattice bonds between solid-like neighbours (averaged positions): crisp, brightest at
// the bottom of the exhale; a "snap" ripple of light runs outward along them when a
// domain grows.
const BOND_VERT = /* glsl */ `
attribute float aW;
uniform float uGain; uniform float uTime;
uniform vec4 uSnap;   // xyz local centre, w = age (s); < 0 = off
${BREATH_GLSL}
varying vec3 vCol;
void main() {
  float cls, bonds, spd;
  decode(aW, cls, bonds, spd);
  vec4 mv = modelViewMatrix * vec4(breathe(position), 1.0);
  gl_Position = projectionMatrix * mv;
  float calm = 1.0 - smoothstep(0.0, 0.85, uBreath);
  float snap = 0.0;
  if (uSnap.w >= 0.0) {
    float d = (length(position - uSnap.xyz) - uSnap.w * 7.0) / 1.6;
    snap = exp(-d * d) * exp(-uSnap.w * 0.7) * 1.6;
  }
  vec3 c = mix(classColor(cls), vec3(1.0), 0.4);
  vCol = c * smoothstep(5.0, 10.0, bonds) * (0.45 + 0.9 * calm + 0.7 * exhaleWave(position) + snap) * uGain;
}`;
const LINE_FRAG = /* glsl */ `
varying vec3 vCol;
void main() { gl_FragColor = vec4(vCol, 1.0); }`;

// Motion trails for liquid and gas atoms: from the averaged (lagging) position to the
// current one, so diffusion reads as short wandering streaks; gas as long faint ones.
const TRAIL_VERT = /* glsl */ `
attribute float aW;
uniform float uGain;
${BREATH_GLSL}
varying vec3 vCol;
void main() {
  float cls, bonds, spd;
  decode(aW, cls, bonds, spd);
  vec4 mv = modelViewMatrix * vec4(breathe(position), 1.0);
  gl_Position = projectionMatrix * mv;
  float head = step(2.0 * uN - 0.5, float(gl_VertexID));   // current end bright, lagging end dark
  vCol = classColor(cls) * head * (cls < 0.5 ? 0.35 : 0.55) * (0.6 + 0.6 * uBreath) * uGain;
}`;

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
  gl_FragColor = vec4(uColor * (core + ring) * (1.0 - smoothstep(0.4, 0.5, d)) * uGain, 1.0);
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
  float a = exp(-d * d * 4.0) * (1.0 - smoothstep(0.7, 1.0, d));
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
    st = (1.0 - smoothstep(0.0, 0.42, r)) * (h - 0.985) * 66.0 * tw;
  }
  vec3 starCol = mix(vec3(1.0, 0.85, 0.7), vec3(0.7, 0.85, 1.0), fract(h * 91.0));
  gl_FragColor = vec4(vNeb + starCol * st * uStars * 0.55 * uGain, 1.0);
}`;

export class CrystalVisuals {
  /** Atoms, bonds and trails live in this group: centred, scaled by σ, slowly rotating. */
  readonly cluster = new Group();
  readonly atoms: Points;
  readonly glow: Points;
  readonly glowMat: ShaderMaterial;
  readonly bonds: LineSegments;
  readonly trails: LineSegments;
  readonly lance: Points;
  readonly dome: Mesh;
  readonly halo: Points;
  readonly haloMat: ShaderMaterial;
  readonly atomMat: ShaderMaterial;
  readonly bondMat: ShaderMaterial;
  readonly trailMat: ShaderMaterial;
  readonly lanceMat: ShaderMaterial;
  readonly domeMat: ShaderMaterial;
  private readonly atomIdx: Uint32Array;
  private readonly bondIdx: Uint32Array;
  private readonly trailIdx: Uint32Array;
  private readonly atomAttr: BufferAttribute;
  private readonly bondAttr: BufferAttribute;
  private readonly trailAttr: BufferAttribute;
  private readonly geos: BufferGeometry[] = [];

  /** attr: InterleavedBuffer over the 3n-vec4 readback (avg | bonds | current). */
  constructor(attr: InterleavedBuffer, private readonly n: number, sigma: number, centerY: number) {
    const add = (g: BufferGeometry) => { this.geos.push(g); return g; };
    const common = { transparent: true, depthWrite: false, blending: AdditiveBlending } as const;
    const breathU = () => ({ uBreath: { value: 0.5 }, uWave: { value: 0 }, uN: { value: n } });
    const indexed = (count: number): [BufferGeometry, Uint32Array, BufferAttribute] => {
      const g = add(new BufferGeometry());
      g.setAttribute('position', new InterleavedBufferAttribute(attr, 3, 0));
      g.setAttribute('aW', new InterleavedBufferAttribute(attr, 1, 3));
      const idx = new Uint32Array(count);
      const ia = new BufferAttribute(idx, 1);
      ia.setUsage(DynamicDrawUsage);
      g.setIndex(ia);
      g.setDrawRange(0, 0);
      return [g, idx, ia];
    };
    let g: BufferGeometry;
    [g, this.atomIdx, this.atomAttr] = indexed(n);
    this.atomMat = new ShaderMaterial({
      uniforms: {
        uPx: { value: 700 }, uSize: { value: 0.043 }, uGain: { value: 0 }, uTime: { value: 0 },
        uIri: { value: 0 }, uShimmer: { value: 0 }, uTint: { value: new Color() },
        uLance: { value: [0, 0, 1000, 0] }, ...breathU(),
      },
      vertexShader: ATOM_VERT, fragmentShader: ATOM_FRAG,
      transparent: false, depthWrite: true, depthTest: true,
    });
    this.atoms = new Points(g, this.atomMat);
    this.glowMat = new ShaderMaterial({
      uniforms: { uPx: { value: 700 }, uSize: { value: 0.16 }, uGain: { value: 0 }, ...breathU() },
      vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, ...common,
    });
    this.glow = new Points(g, this.glowMat);
    this.glow.renderOrder = 2;
    [g, this.bondIdx, this.bondAttr] = indexed(n * 8);
    this.bondMat = new ShaderMaterial({
      uniforms: { uGain: { value: 0 }, uTime: { value: 0 }, uSnap: { value: [0, 0, 0, -1] }, ...breathU() },
      vertexShader: BOND_VERT, fragmentShader: LINE_FRAG, ...common,
    });
    this.bonds = new LineSegments(g, this.bondMat);
    [g, this.trailIdx, this.trailAttr] = indexed(n * 2);
    this.trailMat = new ShaderMaterial({
      uniforms: { uGain: { value: 0 }, ...breathU() },
      vertexShader: TRAIL_VERT, fragmentShader: LINE_FRAG, ...common,
    });
    this.trails = new LineSegments(g, this.trailMat);
    for (const o of [this.atoms, this.glow, this.bonds, this.trails]) { o.frustumCulled = false; this.cluster.add(o); }
    this.cluster.position.set(0, centerY, 0);
    this.cluster.scale.setScalar(sigma);
    // lance cursor
    const lg = add(new BufferGeometry());
    lg.setAttribute('position', new Float32BufferAttribute([0, 0, 0], 3));
    this.lanceMat = new ShaderMaterial({
      uniforms: { uPx: { value: 700 }, uSize: { value: 0.35 }, uColor: { value: new Color(1, 0.5, 0.2) }, uGain: { value: 0 }, uTime: { value: 0 } },
      vertexShader: LANCE_VERT, fragmentShader: LANCE_FRAG, ...common,
    });
    this.lance = new Points(lg, this.lanceMat);
    this.lance.frustumCulled = false;
    // breathing halo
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
    this.dome.frustumCulled = false;
  }

  /**
   * Rebuild the three index buffers from the readback `r` (3n vec4):
   * solid atoms drawn at their averaged position (vertex i), others at the current one
   * (vertex 2n+i); trails (i, 2n+i) for non-solid atoms; bonds (i, j) from section 2.
   */
  setFrame(r: Float32Array): void {
    const n = this.n, ai = this.atomIdx, ti = this.trailIdx, bi = this.bondIdx;
    let nt = 0, nb = 0;
    for (let i = 0; i < n; i++) {
      const w = r[i * 4 + 3];
      const solid = w >= 32; // cls ≥ 2
      ai[i] = solid ? i : 2 * n + i;
      if (!solid) {
        const c = (2 * n + i) * 4, o = i * 4;
        const dx = r[c] - r[o], dy = r[c + 1] - r[o + 1], dz = r[c + 2] - r[o + 2];
        if (dx * dx + dy * dy + dz * dz > 0.01) { ti[nt++] = i; ti[nt++] = 2 * n + i; }
      }
      const b = (n + i) * 4;
      for (let s = 0; s < 4; s++) {
        const j = r[b + s];
        if (j < 0) break;
        bi[nb++] = i; bi[nb++] = j;
      }
    }
    const upd = (g: BufferGeometry, a: BufferAttribute, count: number) => {
      g.setDrawRange(0, count);
      a.clearUpdateRanges();
      a.addUpdateRange(0, count);
      a.needsUpdate = true;
    };
    upd(this.atoms.geometry, this.atomAttr, n);
    upd(this.trails.geometry, this.trailAttr, nt);
    upd(this.bonds.geometry, this.bondAttr, nb);
  }

  /** e = eased breath level 0..1 (zero lag), wave = exhale wave progress (0 = off). */
  apply(pal: Palette, t: number, e: number, wave: number, gain: number, shimmer: number, snapAge: number, snapX: number, snapY: number, snapZ: number): void {
    for (const m of [this.atomMat, this.glowMat, this.bondMat, this.trailMat]) { m.uniforms.uBreath.value = e; m.uniforms.uWave.value = wave; }
    const a = this.atomMat.uniforms;
    // opaque beads: gain is a plain brightness (visibility fades them to black)
    a.uTime.value = t; a.uGain.value = (gain / 0.22) * 0.85; a.uIri.value = pal.iri; a.uShimmer.value = shimmer;
    (a.uTint.value as Color).copy(pal.ice);
    const b = this.bondMat.uniforms;
    b.uTime.value = t; b.uGain.value = gain * 1.6 * (0.5 + 0.5 * pal.bond);
    const sn = b.uSnap.value as number[];
    sn[0] = snapX; sn[1] = snapY; sn[2] = snapZ; sn[3] = snapAge < 6 ? snapAge : -1;
    this.trailMat.uniforms.uGain.value = gain * 1.5;
    this.glowMat.uniforms.uGain.value = gain * 0.5;
    const h = this.haloMat.uniforms;
    h.uSize.value = 1.3 + 1.1 * e;
    (h.uColor.value as Color).copy(pal.ice).lerp(pal.gasHot, 0.25 + 0.5 * e);
    h.uGain.value = gain * (0.05 + 0.2 * e);
    const d = this.domeMat.uniforms;
    d.uTime.value = t; d.uGain.value = (gain / 0.22) * (0.55 + 0.9 * e); d.uStars.value = pal.stars;
    (d.uNeb1.value as Color).copy(pal.neb1); (d.uNeb2.value as Color).copy(pal.neb2);
    this.dome.rotation.y = t * 0.003;
    this.cluster.rotation.y = t * 0.012; // one turn in ~9 min: planes catch the eye
    this.lanceMat.uniforms.uTime.value = t;
  }

  setVisible(v: boolean): void {
    this.cluster.visible = v; this.dome.visible = v; this.halo.visible = v;
    if (!v) this.lance.visible = false;
  }

  dispose(): void {
    for (const o of [this.cluster, this.lance, this.dome, this.halo]) o.removeFromParent();
    for (const g of this.geos) g.dispose();
    for (const m of [this.atomMat, this.glowMat, this.bondMat, this.trailMat, this.lanceMat, this.domeMat, this.haloMat]) m.dispose();
  }
}
