/**
 * Visual for a SOP chain, in an illustration style inspired by David
 * Goodsell's molecular watercolours: flat pastel colour per domain, cel
 * shading with a cool shadow tone, and coloured ink outlines.
 *
 * Geometry is a cartoon tube built entirely in the vertex shader. The mesh is
 * a static grid of (u, θ) pairs: u runs along the chain in residue units, θ
 * around the cross-section. Per frame only two small float textures change:
 *   uPos    Cα xyz + "sheetness" (0 = round coil, 1 = flat β-ribbon)
 *   uFrame  ribbon normal xyz + heat (0 folded, 1 native contacts broken)
 * plus one static texture, uInfo: strand flag, arrow-head flag, mechanical
 * clamp flag, domain index. The shader evaluates a Catmull-Rom spline through
 * four Cα, builds a frame, and places the vertex on an ellipse that blends
 * from a thin circle (coil) to a wide band (strand), flaring into an arrow
 * head at each strand's C-terminal end. Sheetness = native secondary
 * structure × how intact that residue's contacts are, so strands melt into
 * coil while you pull and flatten again as the domain refolds.
 *
 * The outline is the classic inverted hull: the same mesh drawn again,
 * slightly inflated, back faces only, in a dark shade of the domain colour.
 *
 * Native contacts are drawn only where they tell you something: invisible
 * while relaxed, warm white as they carry load (1.1–1.5 r0), a flash on
 * rupture, coral "reaching" threads while broken but near (< 2.2 r0).
 *
 * Domain events (a whole domain unfolding or refolding) are detected here so
 * the system can play sounds and haptics, and a refolded domain flashes.
 */

import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CustomBlending,
  DataTexture,
  FloatType,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NearestFilter,
  Object3D,
  OneFactor,
  Quaternion,
  RGBAFormat,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
  ZeroFactor,
} from '@iwsdk/core';
import { MAX_PINS, PIN_NONE, type SopTopology } from './sop-model.js';

const TEX_W = 1024;
const RING = 10; // vertices around the cross-section
const BROKEN_STRAIN = 1.5; // contact counts as broken beyond 1.5 r0
const REFORM_STRAIN = 1.2; // ...and as formed again below 1.2 r0
const NEAR_STRAIN = 2.2; // broken contacts are drawn until their partners are this far apart
const DOMAIN_UNFOLDED = 0.55; // domain Q below this: unfolded
const DOMAIN_REFOLDED = 0.85; // ...and back above this: refolded
const MAX_DOMAINS = 128;
/** I27 strands A' (11–15) and G (78–88), 1-based: the parallel pair that resists force. */
const CLAMP_RESIDUES: readonly [number, number][] = [[11, 15], [78, 88]];

/** One pastel per domain (sRGB), cycled. */
export const DOMAIN_PALETTE = [
  0x86cfc0, // seafoam
  0x93b5ec, // cornflower
  0xc5a6ea, // lavender
  0xf3ab8f, // apricot
  0xe9d585, // butter
  0x9fd69b, // mint
  0xf2a0bf, // rose
  0x8fd3ea, // sky
];

const COMMON = /* glsl */ `
uniform float uN;
uniform float uL;
uniform float uTime;
`;

const VERT = /* glsl */ `
${COMMON}
uniform sampler2D uPos;
uniform sampler2D uFrame;
uniform sampler2D uInfo;
uniform float uMarks[6];
uniform float uOutline;
attribute vec2 aSpline;
varying vec3 vNormal;
varying vec3 vViewPos;
varying float vU;
varying float vHeat;
varying float vMark;
varying float vSheet;
varying float vClamp;

vec4 fetch(sampler2D t, int i) {
  i = clamp(i, 0, int(uN) - 1);
  return texelFetch(t, ivec2(i % ${TEX_W}, i / ${TEX_W}), 0);
}

void main() {
  int n = int(uN);
  float u = aSpline.x;
  float th = aSpline.y;
  int i = int(floor(u));
  float t = u - float(i);
  if (i >= n - 1) { i = n - 2; t = 1.0; }

  vec4 P1 = fetch(uPos, i);
  vec4 P2 = fetch(uPos, i + 1);
  vec3 p1 = P1.xyz, p2 = P2.xyz;
  vec3 p0 = i > 0 ? fetch(uPos, i - 1).xyz : 2.0 * p1 - p2;
  vec3 p3 = i + 2 < n ? fetch(uPos, i + 2).xyz : 2.0 * p2 - p1;

  // Catmull-Rom position and tangent.
  vec3 c1 = -p0 + p2;
  vec3 c2 = 2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3;
  vec3 c3 = -p0 + 3.0 * p1 - 3.0 * p2 + p3;
  vec3 pos = 0.5 * (2.0 * p1 + c1 * t + c2 * t * t + c3 * t * t * t);
  vec3 T = normalize(c1 + 2.0 * c2 * t + 3.0 * c3 * t * t + 1e-6);

  float s = smoothstep(0.0, 1.0, t);
  vec4 F1 = fetch(uFrame, i);
  vec4 F2 = fetch(uFrame, i + 1);
  vec3 N = mix(F1.xyz, F2.xyz, s);
  N = normalize(N - T * dot(N, T) + 1e-5);
  vec3 B = cross(T, N);
  vec4 I1 = fetch(uInfo, i);
  vec4 I2 = fetch(uInfo, i + 1);

  float sheet = mix(P1.w, P2.w, s);
  float width = mix(0.7, 2.0, sheet);
  float thick = mix(0.7, 0.42, sheet);
  if (I1.g > 0.5) {
    // Arrow head: flare at the strand's last residue, taper to coil.
    float sh = P1.w;
    width = mix(0.7, 3.1, sh * (1.0 - t));
    thick = mix(0.7, 0.42, sh * (1.0 - smoothstep(0.6, 1.0, t)));
  }
  float heat = mix(F1.w, F2.w, t);
  float mark = 0.0;
  for (int k = 0; k < 6; k++) {
    float d = (u - uMarks[k]) / 0.9;
    mark = max(mark, exp(-d * d));
  }
  // Taper the two termini closed.
  float cap = smoothstep(0.0, 0.6, u) * smoothstep(0.0, 0.6, uN - 1.0 - u);
  float swell = (1.0 + 1.1 * mark) * mix(0.35, 1.0, cap);
  float a = width * swell + uOutline;
  float b = thick * swell + uOutline;

  vec3 off = cos(th) * a * B + sin(th) * b * N;
  vec3 nrm = normalize(cos(th) * b * B + sin(th) * a * N);
  vec4 mv = modelViewMatrix * vec4(pos + off, 1.0);
  vViewPos = mv.xyz;
  vNormal = normalize(normalMatrix * nrm);
  vU = u;
  vHeat = heat;
  vMark = mark;
  vSheet = sheet;
  vClamp = mix(I1.b, I2.b, s);
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
${COMMON}
uniform vec3 uPalette[${DOMAIN_PALETTE.length}];
uniform float uFlash[${MAX_DOMAINS}];
uniform float uClampGlow;
varying vec3 vNormal;
varying vec3 vViewPos;
varying float vU;
varying float vHeat;
varying float vMark;
varying float vSheet;
varying float vClamp;

const vec3 GOLD = vec3(1.0, 0.62, 0.12);
const vec3 HOT = vec3(1.0, 0.16, 0.05);

vec3 domainColour(out float flash) {
  int d = int(floor(clamp(vU, 0.0, uN - 1.0) / uL));
  flash = uFlash[d];
  return uPalette[d - (d / ${DOMAIN_PALETTE.length}) * ${DOMAIN_PALETTE.length}];
}

void main() {
  float flash;
  vec3 base = domainColour(flash);
  float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
  base = mix(base * 0.8, base * 1.05, vSheet); // strands a shade lighter than loops
  base = mix(base, GOLD, vClamp * uClampGlow * (0.65 + 0.35 * pulse));
  base = mix(base, HOT, vHeat * 0.85);

#ifdef OUTLINE
  vec3 col = base * 0.16 + vHeat * HOT * 0.25;
  gl_FragColor = vec4(col, 1.0);
#else
  vec3 n = normalize(vNormal);
  vec3 v = normalize(-vViewPos);
  vec3 l = normalize(vec3(-0.45, 0.8, 0.4));
  float ndl = dot(n, l);
  // Two-tone cel shading; shadows lean cool, like gouache.
  float lit = smoothstep(-0.08, 0.1, ndl);
  vec3 shade = base * vec3(0.52, 0.5, 0.68);
  vec3 col = mix(shade, base, lit);
  // Crisp highlight and a soft rim that separates it from any room.
  col += smoothstep(0.86, 0.9, dot(reflect(-l, n), v)) * 0.28;
  col += smoothstep(0.55, 0.85, 1.0 - max(dot(n, v), 0.0)) * 0.16 * (0.4 + 0.6 * lit);
  col *= 1.0 - smoothstep(0.9, 1.0, cos(6.2831853 * vU)) * 0.08; // residue ticks
  col += vHeat * HOT * (0.25 + 0.2 * sin(uTime * 6.0 + vU * 0.8)); // unfolded chain smoulders
  col += vMark * vec3(1.0, 0.95, 0.85) * 0.55;
  col += flash * vec3(0.9, 1.0, 0.85) * 0.8; // a domain that just refolded
  gl_FragColor = vec4(col, 1.0);
#endif
  #include <colorspace_fragment>
}
`;

export class ProteinView {
  readonly root = new Object3D();
  nativeFraction = 1;
  /** Contacts that broke / re-formed during the last update. */
  ruptures = 0;
  reformations = 0;
  /** Domains that unfolded / refolded during the last update. */
  domainUnfolds = 0;
  domainRefolds = 0;
  /** Index of the last domain that refolded in the last update (-1 = none). */
  refoldedDomain = -1;
  /** Per-domain fraction of intact native contacts. */
  readonly domainQ: Float32Array;

  private readonly tube: Mesh;
  private readonly outline: Mesh;
  private readonly material: ShaderMaterial;
  private readonly outlineMaterial: ShaderMaterial;
  private readonly uniforms: Record<string, { value: unknown }>;
  private readonly posTex: DataTexture;
  private readonly frameTex: DataTexture;
  private readonly infoTex: DataTexture;
  private readonly marks: Float32Array;
  private readonly flash: Float32Array;
  private readonly contactLines: LineSegments;
  private readonly tethers: LineSegments;
  private readonly tips: InstancedMesh;
  private readonly termini: [Sprite, Sprite];
  private readonly intact: Uint16Array;
  private readonly residueQ: Float32Array;
  private readonly normal: Float32Array;
  private readonly contactBroken: Uint8Array;
  private readonly contactFlash: Float32Array;
  private readonly domainIntact: Uint16Array;
  private readonly domainTotal: Uint16Array;
  private readonly domainUnfolded: Uint8Array;
  private time = 0;
  private clampGlow = 0;
  private clampTarget = 0;

  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly a = new Vector3();
  private readonly s = new Vector3();

  constructor(private readonly topo: SopTopology) {
    const n = topo.n;
    const L = topo.domainLength;
    this.root.name = 'ProteinView';
    this.residueQ = new Float32Array(n).fill(1);
    this.intact = new Uint16Array(n);
    this.normal = new Float32Array(3 * n);
    const nc = topo.contactR0.length;
    this.contactBroken = new Uint8Array(nc);
    this.contactFlash = new Float32Array(nc);
    this.domainQ = new Float32Array(topo.domains).fill(1);
    this.domainIntact = new Uint16Array(topo.domains);
    this.domainTotal = new Uint16Array(topo.domains);
    this.domainUnfolded = new Uint8Array(topo.domains);
    for (let k = 0; k < nc; k++) this.domainTotal[Math.floor(topo.contacts[2 * k] / L)]++;

    const rows = Math.ceil(n / TEX_W);
    const tex = () => {
      const t = new DataTexture(new Float32Array(TEX_W * rows * 4), TEX_W, rows, RGBAFormat, FloatType);
      t.minFilter = t.magFilter = NearestFilter;
      t.generateMipmaps = false;
      t.needsUpdate = true;
      return t;
    };
    this.posTex = tex();
    this.frameTex = tex();
    this.infoTex = tex();
    const info = this.infoTex.image.data as Float32Array;
    for (let i = 0; i < n; i++) {
      const li = i % L;
      info[4 * i] = topo.ss[i];
      info[4 * i + 1] = topo.ss[i] && (li === L - 1 || !topo.ss[i + 1]) ? 1 : 0;
      info[4 * i + 2] = L === 89 && CLAMP_RESIDUES.some(([a, b]) => li + 1 >= a && li + 1 <= b) ? 1 : 0;
      info[4 * i + 3] = Math.floor(i / L);
    }

    this.marks = new Float32Array(6).fill(-100);
    this.flash = new Float32Array(MAX_DOMAINS);
    const palette = DOMAIN_PALETTE.map((hex) => new Color(hex));
    this.uniforms = {
      uPos: { value: this.posTex },
      uFrame: { value: this.frameTex },
      uInfo: { value: this.infoTex },
      uN: { value: n },
      uL: { value: L },
      uMarks: { value: this.marks },
      uTime: { value: 0 },
      uPalette: { value: palette },
      uFlash: { value: this.flash },
      uClampGlow: { value: 0 },
    };
    // Exact designed colours: no tone mapping on the cartoon.
    this.material = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { ...this.uniforms, uOutline: { value: 0 } },
      toneMapped: false,
    });
    this.outlineMaterial = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { ...this.uniforms, uOutline: { value: 0.32 } },
      defines: { OUTLINE: '' },
      side: BackSide,
      toneMapped: false,
    });
    const geometry = tubeGeometry(n);
    this.tube = new Mesh(geometry, this.material);
    this.tube.name = 'CartoonTube';
    this.outline = new Mesh(geometry, this.outlineMaterial);
    this.outline.name = 'CartoonOutline';

    this.contactLines = makeLines('NativeContacts', nc);
    this.tethers = makeLines('Tethers', MAX_PINS);
    const tc = this.tethers.geometry.getAttribute('color') as BufferAttribute;
    for (let k = 0; k < tc.count; k++) tc.setXYZ(k, 1.0, 0.85, 0.6);

    this.tips = new InstancedMesh(
      new SphereGeometry(1, 16, 12),
      new MeshBasicMaterial({ color: new Color(1.0, 0.85, 0.6), transparent: true, opacity: 0.85 }),
      MAX_PINS,
    );
    this.tips.name = 'PinTips';

    this.termini = [terminusBadge('N'), terminusBadge('C')];

    for (const o of [this.outline, this.tube, this.contactLines, this.tethers, this.tips, ...this.termini]) {
      o.frustumCulled = false; // the shader moves vertices far beyond any static bounds
      this.root.add(o);
    }
  }

  /** Fade the gold highlight of the mechanical clamp strands in (1) or out (0). */
  setClampHighlight(on: boolean): void {
    this.clampTarget = on ? 1 : 0;
  }

  /** Nearest bead to `p` (local Å) within `radius`, or -1. */
  pick(pos: Float32Array, p: Vector3, radius: number): number {
    let best = -1, bestD2 = radius * radius;
    for (let i = 0; i < this.topo.n; i++) {
      const dx = pos[4 * i] - p.x, dy = pos[4 * i + 1] - p.y, dz = pos[4 * i + 2] - p.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = i;
      }
    }
    return best;
  }

  resetContacts(): void {
    this.residueQ.fill(1);
    this.contactBroken.fill(0);
    this.contactFlash.fill(0);
    this.domainUnfolded.fill(0);
    this.domainQ.fill(1);
  }

  /**
   * @param pinBead  bead per pin (PIN_NONE = unused)
   * @param pinTarget  pin target xyz,k per pin (local Å)
   * @param hover  beads to highlight (-1 = none)
   */
  update(pos: Float32Array, pinBead: Int32Array, pinTarget: Float32Array, hover: Int32Array, dt: number): void {
    const { n, contacts, contactR0, contactsPerResidue, ss, domainLength: L } = this.topo;
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.clampGlow += (this.clampTarget - this.clampGlow) * (1 - Math.exp(-dt * 3));
    this.uniforms.uClampGlow.value = this.clampGlow;

    // Native contacts: track broken/formed with hysteresis; draw only the telling ones.
    this.intact.fill(0);
    this.domainIntact.fill(0);
    let intactTotal = 0;
    let drawn = 0;
    this.ruptures = 0;
    this.reformations = 0;
    const decay = Math.exp(-dt * 4);
    const cPos = this.contactLines.geometry.getAttribute('position') as BufferAttribute;
    const cCol = this.contactLines.geometry.getAttribute('color') as BufferAttribute;
    for (let k = 0; k < contactR0.length; k++) {
      const i = contacts[2 * k], j = contacts[2 * k + 1];
      const dx = pos[4 * i] - pos[4 * j], dy = pos[4 * i + 1] - pos[4 * j + 1], dz = pos[4 * i + 2] - pos[4 * j + 2];
      const strain = Math.sqrt(dx * dx + dy * dy + dz * dz) / contactR0[k];
      if (strain >= BROKEN_STRAIN && !this.contactBroken[k]) {
        this.contactBroken[k] = 1;
        this.contactFlash[k] = 1;
        this.ruptures++;
      } else if (strain < REFORM_STRAIN && this.contactBroken[k]) {
        this.contactBroken[k] = 0;
        this.reformations++;
      }
      const fl = (this.contactFlash[k] *= decay);
      let r = 0, g = 0, b = 0;
      if (!this.contactBroken[k]) {
        this.intact[i]++;
        this.intact[j]++;
        this.domainIntact[Math.floor(i / L)]++;
        intactTotal++;
        // Relaxed contacts stay invisible; loaded ones light up as they stretch.
        const w = 0.9 * smooth((strain - 1.18) / (BROKEN_STRAIN - 1.18));
        r = w; g = 0.88 * w; b = 0.7 * w;
      } else if (strain < NEAR_STRAIN) {
        const w = 0.6 * (1 - smooth((strain - REFORM_STRAIN) / (NEAR_STRAIN - REFORM_STRAIN)));
        r = w; g = 0.45 * w; b = 0.35 * w; // coral: these partners are about to snap back together
      }
      r += 1.5 * fl; g += 1.4 * fl; b += 1.2 * fl;
      if (r + g + b < 0.01) continue;
      cPos.setXYZ(2 * drawn, pos[4 * i], pos[4 * i + 1], pos[4 * i + 2]);
      cPos.setXYZ(2 * drawn + 1, pos[4 * j], pos[4 * j + 1], pos[4 * j + 2]);
      cCol.setXYZ(2 * drawn, r, g, b);
      cCol.setXYZ(2 * drawn + 1, r, g, b);
      drawn++;
    }
    cPos.needsUpdate = true;
    cCol.needsUpdate = true;
    this.contactLines.geometry.setDrawRange(0, 2 * drawn);
    this.nativeFraction = contactR0.length ? intactTotal / contactR0.length : 1;

    // Whole-domain events, with hysteresis; a refolded domain flashes.
    this.domainUnfolds = 0;
    this.domainRefolds = 0;
    this.refoldedDomain = -1;
    const flashDecay = Math.exp(-dt * 2.5);
    for (let d = 0; d < this.topo.domains; d++) {
      const q = this.domainTotal[d] ? this.domainIntact[d] / this.domainTotal[d] : 1;
      this.domainQ[d] = q;
      if (!this.domainUnfolded[d] && q < DOMAIN_UNFOLDED) {
        this.domainUnfolded[d] = 1;
        this.domainUnfolds++;
      } else if (this.domainUnfolded[d] && q > DOMAIN_REFOLDED) {
        this.domainUnfolded[d] = 0;
        this.domainRefolds++;
        this.refoldedDomain = d;
        if (d < MAX_DOMAINS) this.flash[d] = 1;
      }
      if (d < MAX_DOMAINS) this.flash[d] *= flashDecay;
    }

    // Ribbon normals: the Cα bisector, sign-aligned with the previous residue
    // (β-strands zig-zag, so it flips every residue), then smoothed.
    const nrm = this.normal;
    let px = 0, py = 1, pz = 0;
    for (let i = 0; i < n; i++) {
      let x = px, y = py, z = pz;
      if (i > 0 && i < n - 1) {
        const bx = 2 * pos[4 * i] - pos[4 * i - 4] - pos[4 * i + 4];
        const by = 2 * pos[4 * i + 1] - pos[4 * i - 3] - pos[4 * i + 5];
        const bz = 2 * pos[4 * i + 2] - pos[4 * i - 2] - pos[4 * i + 6];
        const len = Math.hypot(bx, by, bz);
        if (len > 0.4) {
          x = bx / len; y = by / len; z = bz / len;
          if (x * px + y * py + z * pz < 0) { x = -x; y = -y; z = -z; }
        }
      }
      nrm[3 * i] = px = x;
      nrm[3 * i + 1] = py = y;
      nrm[3 * i + 2] = pz = z;
    }
    if (n > 1) {
      nrm[0] = nrm[3]; nrm[1] = nrm[4]; nrm[2] = nrm[5];
    }

    // Residue order parameters relax over ~0.25 s so the cartoon morphs, never pops.
    const relax = 1 - Math.exp(-dt / 0.25);
    const pd = this.posTex.image.data as Float32Array;
    const fd = this.frameTex.image.data as Float32Array;
    for (let i = 0; i < n; i++) {
      const total = contactsPerResidue[i];
      const qi = total ? this.intact[i] / total : 1;
      this.residueQ[i] += relax * (qi - this.residueQ[i]);
      const q = this.residueQ[i];
      pd[4 * i] = pos[4 * i];
      pd[4 * i + 1] = pos[4 * i + 1];
      pd[4 * i + 2] = pos[4 * i + 2];
      pd[4 * i + 3] = ss[i] * smooth((q - 0.35) / 0.45);
      const h = i > 0 ? i - 1 : i, k = i < n - 1 ? i + 1 : i;
      fd[4 * i] = nrm[3 * h] + 2 * nrm[3 * i] + nrm[3 * k];
      fd[4 * i + 1] = nrm[3 * h + 1] + 2 * nrm[3 * i + 1] + nrm[3 * k + 1];
      fd[4 * i + 2] = nrm[3 * h + 2] + 2 * nrm[3 * i + 2] + nrm[3 * k + 2];
      fd[4 * i + 3] = smooth((0.75 - q) / 0.55);
    }
    this.posTex.needsUpdate = true;
    this.frameTex.needsUpdate = true;

    // Highlights: hovered beads and every pinned bead swell and glow.
    this.marks[0] = hover[0] >= 0 ? hover[0] : -100;
    this.marks[1] = hover[1] >= 0 ? hover[1] : -100;
    for (let k = 0; k < MAX_PINS; k++) this.marks[2 + k] = pinBead[k] !== PIN_NONE ? pinBead[k] : -100;

    // N and C badges sit just beyond the chain ends, along the chain direction.
    for (const [badge, end, inner] of [[this.termini[0], 0, 1], [this.termini[1], n - 1, n - 2]] as const) {
      this.a.set(pos[4 * end] - pos[4 * inner], pos[4 * end + 1] - pos[4 * inner + 1], pos[4 * end + 2] - pos[4 * inner + 2]);
      this.a.normalize().multiplyScalar(5.5);
      badge.position.set(pos[4 * end] + this.a.x, pos[4 * end + 1] + this.a.y, pos[4 * end + 2] + this.a.z);
    }

    // Pin tethers and tips.
    const tp = this.tethers.geometry.getAttribute('position') as BufferAttribute;
    let used = 0;
    for (let k = 0; k < MAX_PINS; k++) {
      const bead = pinBead[k];
      if (bead === PIN_NONE) continue;
      const tx = pinTarget[4 * k], ty = pinTarget[4 * k + 1], tz = pinTarget[4 * k + 2];
      tp.setXYZ(2 * used, tx, ty, tz);
      tp.setXYZ(2 * used + 1, pos[4 * bead], pos[4 * bead + 1], pos[4 * bead + 2]);
      this.s.setScalar(1.6);
      this.m.compose(this.a.set(tx, ty, tz), this.q.identity(), this.s);
      this.tips.setMatrixAt(used, this.m);
      used++;
    }
    tp.needsUpdate = true;
    this.tethers.geometry.setDrawRange(0, 2 * used);
    this.tips.count = used;
    this.tips.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.posTex.dispose();
    this.frameTex.dispose();
    this.infoTex.dispose();
    this.outlineMaterial.dispose();
    for (const t of this.termini) t.material.map?.dispose();
    this.root.traverse((o) => {
      const mesh = o as Mesh;
      mesh.geometry?.dispose();
      (mesh.material as MeshBasicMaterial | undefined)?.dispose();
    });
  }
}

/** A small round "N" or "C" badge, about 6 Å across. */
function terminusBadge(letter: string): Sprite {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(20, 18, 30, 0.85)';
  g.beginPath();
  g.arc(48, 48, 44, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = 'rgba(255, 240, 210, 0.9)';
  g.lineWidth = 5;
  g.stroke();
  g.fillStyle = '#fff3d6';
  g.font = '800 54px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(letter, 48, 52);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map: tex, toneMapped: false, depthWrite: false }));
  sprite.scale.setScalar(6);
  sprite.name = `Terminus-${letter}`;
  return sprite;
}

/** Static (u, θ) grid for the shader-built tube; finer for short chains. */
function tubeGeometry(n: number): BufferGeometry {
  const sub = n > 3000 ? 3 : n > 1000 ? 4 : 6;
  const rings = (n - 1) * sub + 1;
  const spline = new Float32Array(rings * RING * 2);
  for (let r = 0; r < rings; r++) {
    for (let v = 0; v < RING; v++) {
      spline[2 * (r * RING + v)] = r / sub;
      spline[2 * (r * RING + v) + 1] = (v / RING) * Math.PI * 2;
    }
  }
  const index = new Uint32Array((rings - 1) * RING * 6);
  let o = 0;
  for (let r = 0; r < rings - 1; r++) {
    for (let v = 0; v < RING; v++) {
      const a = r * RING + v, b = a + RING;
      const c = r * RING + ((v + 1) % RING), d = c + RING;
      index[o++] = a; index[o++] = b; index[o++] = c;
      index[o++] = c; index[o++] = b; index[o++] = d;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('aSpline', new BufferAttribute(spline, 2));
  // three.js needs a position attribute to size the draw; the shader ignores it.
  g.setAttribute('position', new BufferAttribute(new Float32Array(rings * RING * 3), 3));
  g.setIndex(new BufferAttribute(index, 1));
  return g;
}

function makeLines(name: string, segments: number): LineSegments {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(segments * 6), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(segments * 6), 3));
  // Additive glow that leaves destination alpha alone: over AR passthrough
  // (alpha 0) the lines add light instead of punching black holes.
  const mat = new LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
  mat.blending = CustomBlending;
  mat.blendSrc = OneFactor;
  mat.blendDst = OneFactor;
  mat.blendSrcAlpha = ZeroFactor;
  mat.blendDstAlpha = OneFactor;
  const line = new LineSegments(g, mat);
  line.name = name;
  return line;
}

function smooth(x: number): number {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
}
