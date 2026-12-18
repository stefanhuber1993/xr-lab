/**
 * The garden's look: "bioluminescent deep sea / dark-field microscope".
 * Four additive draws: a caustic dome, drifting marine snow, the particles
 * (core + soft halo, bioluminescent twinkles, speed rims) and membranes (a
 * wobbling ring per creature, plus the pipette ring at the ray point).
 */
import {
  AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Group, InterleavedBuffer, InterleavedBufferAttribute, Mesh,
  Points, ShaderMaterial, SphereGeometry, Vector4,
} from '@iwsdk/core';
import type { Look } from './look.js';
import { CENTER_Y, HALF, SPECIES } from './params.js';

export const MAX_MEMBRANES = 48;
const SNOW = 1800;
const DOME_R = 30;

export interface FrameInput {
  t: number;
  level: number;
  /** Breath velocity mapped to -1..1. */
  flow: number;
  /** Fast-reaction envelope 0..1 (belly jitter, ripples). */
  shimmer: number;
  cursorX: number; cursorY: number; cursorZ: number;
  /** 0 = no controller, ~0.25 passive, 1 = full pinch. */
  cursorGlow: number;
  /** Eased breath 0..1 (zero lag): drives the direct whole-scene layer. */
  breath: number;
  /** Render-space radial scale of the garden about its centre. */
  scale: number;
  /** Overall luminance multiplier. */
  lum: number;
  /** Exhale wave: shell radius (m from centre, rendered) and amplitude. */
  waveR: number;
  waveA: number;
  /** Breath-paced time for drift (snow, caustics): slower on exhale. */
  flowT: number;
}

const blend = { transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending } as const;

export class GardenView {
  readonly group = new Group();
  private readonly pMat: ShaderMaterial;
  private readonly mMat: ShaderMaterial;
  private readonly sMat: ShaderMaterial;
  private readonly dMat: ShaderMaterial;
  private readonly geos: BufferGeometry[] = [];
  private readonly mats: ShaderMaterial[];
  private readonly colors: Color[] = [];
  /** Membrane slots: x y z rad species alpha (slot MAX_MEMBRANES = cursor). */
  readonly membraneData = new Float32Array((MAX_MEMBRANES + 1) * 6);
  private readonly mBuf: InterleavedBuffer;

  constructor(packed: InterleavedBuffer, n: number, rnd: () => number) {
    for (let i = 0; i < SPECIES; i++) this.colors.push(new Color(1, 1, 1));
    const shared = {
      uVis: { value: 0 }, uTime: { value: 0 }, uLevel: { value: 0.5 }, uScale: { value: 700 },
      uBreathScale: { value: 1 }, uLum: { value: 1 }, uWaveR: { value: 0 }, uWaveA: { value: 0 }, uFlowT: { value: 0 },
      uCenterY: { value: CENTER_Y },
      uColors: { value: this.colors },
    };

    // --- particles
    const pg = new BufferGeometry();
    pg.setAttribute('position', new InterleavedBufferAttribute(packed, 3, 0, true));
    pg.setAttribute('aSpeed', new InterleavedBufferAttribute(packed, 1, 3, true));
    const species = new Float32Array(n);
    for (let i = 0; i < n; i++) species[i] = i % SPECIES;
    pg.setAttribute('aSpecies', new BufferAttribute(species, 1));
    this.pMat = new ShaderMaterial({
      uniforms: {
        ...shared,
        uHalf: { value: HALF }, uSize: { value: 0.03 }, uRim: { value: 0.2 },
        uHalo: { value: 0.5 }, uShimmer: { value: 0 }, uFlow: { value: 0 }, uCursor: { value: new Vector4(0, CENTER_Y, 0, 0) },
      },
      vertexShader: /* glsl */ `
        attribute float aSpeed;
        attribute float aSpecies;
        uniform vec3 uColors[${SPECIES}];
        uniform float uScale, uLevel, uHalf, uCenterY, uSize, uRim, uShimmer, uFlow, uTime;
        uniform float uBreathScale, uLum, uWaveR, uWaveA;
        uniform vec4 uCursor;
        varying vec3 vCol;
        float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
        void main() {
          // Direct breath layer: the whole garden swells about its centre with the breath.
          vec3 rel = (position - 0.5) * (2.0 * uHalf) * uBreathScale;
          vec3 p = rel + vec3(0.0, uCenterY, 0.0);
          float wq = (length(rel) - uWaveR) / 0.22;
          float wave = uWaveA * exp(-wq * wq);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float h = hash(float(gl_VertexID) * 0.618 + 1.3);
          // Slow bioluminescent twinkles; the shimmer envelope wakes them up.
          float tw = pow(0.5 + 0.5 * sin(uTime * (0.4 + 1.2 * h) + h * 60.0), 8.0);
          vec3 dc = p - uCursor.xyz;
          float cg = uCursor.w * exp(-dot(dc, dc) / 0.12);
          float dist = length(p);
          gl_PointSize = uScale * uSize * (0.85 + 0.3 * uLevel + 0.5 * cg + 0.6 * wave) / max(-mv.z, 0.1);
          float nearFade = smoothstep(1.4, 1.8, dist);
          float farFade = 1.0 - 0.45 * smoothstep(3.0, 5.0, dist);
          vec3 base = uColors[int(aSpecies + 0.5)];
          vec3 col = mix(base, vec3(1.0, 0.96, 0.88), clamp(uRim * aSpeed * 1.6 + 0.35 * wave, 0.0, 0.85));
          float glow = (0.45 + 0.45 * aSpeed) * uLum * (1.0 + tw * (0.35 + 2.0 * uShimmer) + 1.5 * cg + 1.6 * wave);
          vCol = col * glow * nearFade * farFade;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uVis, uHalo;
        varying vec3 vCol;
        void main() {
          vec2 q = gl_PointCoord - 0.5;
          float d2 = dot(q, q) * 4.0;
          if (d2 > 1.0) discard;
          float core = exp(-d2 * 16.0);
          float halo = exp(-d2 * 4.0) * uHalo * 0.3;
          gl_FragColor = vec4(vCol * ((core + halo) * (1.0 - d2) * uVis * 0.26), 1.0);
        }`,
      ...blend,
    });
    const pts = new Points(pg, this.pMat);
    pts.frustumCulled = false;
    pts.renderOrder = 2;

    // --- membranes (+ cursor ring in the last slot)
    const mg = new BufferGeometry();
    this.mBuf = new InterleavedBuffer(this.membraneData, 6);
    this.mBuf.setUsage(DynamicDrawUsage);
    mg.setAttribute('position', new InterleavedBufferAttribute(this.mBuf, 3, 0));
    mg.setAttribute('aRad', new InterleavedBufferAttribute(this.mBuf, 1, 3));
    mg.setAttribute('aSpecies', new InterleavedBufferAttribute(this.mBuf, 1, 4));
    mg.setAttribute('aAlpha', new InterleavedBufferAttribute(this.mBuf, 1, 5));
    this.mMat = new ShaderMaterial({
      uniforms: { ...shared, uMembrane: { value: 0.5 }, uCursorCol: { value: new Color(0.75, 0.9, 1.0) } },
      vertexShader: /* glsl */ `
        attribute float aRad, aSpecies, aAlpha;
        uniform vec3 uColors[${SPECIES}];
        uniform vec3 uCursorCol;
        uniform float uScale, uBreathScale, uCenterY, uLum;
        varying vec3 vCol;
        varying float vSeed;
        void main() {
          bool cursor = aSpecies > 4.5;
          float sc = cursor ? 1.0 : uBreathScale;
          vec3 p = vec3(0.0, uCenterY, 0.0) + (position - vec3(0.0, uCenterY, 0.0)) * sc;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          // Membranes contract a little relative to the garden on inhale (gathering), loosen on exhale.
          float rs = cursor ? 1.0 : sc * (1.15 - 0.25 * smoothstep(0.85, 1.25, uBreathScale));
          gl_PointSize = min(uScale * 2.6 * aRad * rs / max(-mv.z, 0.3), 700.0);
          float nearFade = smoothstep(1.4, 1.9, length(p));
          vec3 c = aSpecies > 4.5 ? uCursorCol : uColors[int(min(aSpecies, 4.0) + 0.5)];
          vCol = c * aAlpha * (cursor ? 1.0 : nearFade * uLum);
          vSeed = float(gl_VertexID) * 1.7;
          if (aAlpha < 0.002) gl_PointSize = 0.0;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uVis, uTime, uMembrane;
        varying vec3 vCol;
        varying float vSeed;
        void main() {
          vec2 q = gl_PointCoord - 0.5;
          float d = length(q) * 2.0;
          if (d > 1.0) discard;
          float ang = atan(q.y, q.x);
          float rr = 0.74 + 0.05 * sin(ang * 5.0 + uTime * 0.5 + vSeed) + 0.03 * sin(ang * 9.0 - uTime * 0.8 + vSeed * 2.0);
          float x = (d - rr) / 0.07;
          float ring = exp(-x * x);
          float inner = 0.22 * smoothstep(rr, 0.0, d);
          gl_FragColor = vec4(vCol * ((ring * 0.6 + inner) * (1.0 - d * d) * uVis * uMembrane * 0.32), 1.0);
        }`,
      ...blend,
    });
    const mem = new Points(mg, this.mMat);
    mem.frustumCulled = false;
    mem.renderOrder = 1;

    // --- marine snow: drifts slowly down onto you from far above
    const sg = new BufferGeometry();
    const seed = new Float32Array(SNOW * 3);
    for (let i = 0; i < SNOW; i++) {
      const a = rnd() * Math.PI * 2, r = 2 + 10 * Math.sqrt(rnd());
      seed[i * 3] = Math.cos(a) * r; seed[i * 3 + 1] = rnd() * 12; seed[i * 3 + 2] = Math.sin(a) * r;
    }
    sg.setAttribute('position', new BufferAttribute(seed, 3));
    this.sMat = new ShaderMaterial({
      uniforms: { ...shared, uSnow: { value: new Color(0, 0, 0) } },
      vertexShader: /* glsl */ `
        uniform float uFlowT, uScale, uLum;
        uniform vec3 uSnow;
        varying vec3 vCol;
        void main() {
          vec4 s = vec4(position.xyz, 0.0);
          float h = fract(position.x * 0.37 + position.z * 0.71);
          s.y = 2.5 + mod(s.y - uFlowT * (0.03 + 0.05 * h), 12.0);
          s.x += 0.35 * sin(uFlowT * 0.07 + h * 30.0);
          s.z += 0.35 * cos(uFlowT * 0.05 + h * 20.0);
          s.w = 1.0;
          vec4 mv = modelViewMatrix * s;
          gl_Position = projectionMatrix * mv;
          gl_PointSize = uScale * 0.035 / max(-mv.z, 0.5);
          float fade = smoothstep(2.5, 4.0, s.y) * (1.0 - smoothstep(11.0, 14.5, s.y));
          vCol = uSnow * fade * (0.5 + 0.5 * sin(uFlowT * 0.3 + h * 50.0)) * (0.5 + 0.5 * uLum);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uVis;
        varying vec3 vCol;
        void main() {
          vec2 q = gl_PointCoord - 0.5;
          float d2 = dot(q, q) * 4.0;
          gl_FragColor = vec4(vCol * exp(-d2 * 5.0) * (1.0 - min(d2, 1.0)) * uVis * 0.12, 1.0);
        }`,
      ...blend,
    });
    const snow = new Points(sg, this.sMat);
    snow.frustumCulled = false;
    snow.renderOrder = 0;

    // --- dome: deep-water gradient with caustic light from above
    const dg = new SphereGeometry(DOME_R, 40, 20);
    this.dMat = new ShaderMaterial({
      uniforms: { ...shared, uDeep: { value: new Color(0, 0, 0) }, uCaustic: { value: new Color(0, 0, 0) } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uVis, uFlowT, uLevel, uLum, uWaveA, uWaveR;
        uniform vec3 uDeep, uCaustic;
        varying vec3 vDir;
        void main() {
          vec3 n = normalize(vDir);
          float up = n.y;
          vec3 col = uDeep * (0.5 + 0.8 * smoothstep(-0.3, 1.0, up)) * (0.45 + 0.75 * uLevel);
          // The exhale wave reaches the sky as a soft ring widening around the zenith.
          float ringQ = (acos(clamp(up, -1.0, 1.0)) - uWaveR * 0.45) / 0.12;
          col += uDeep * 2.5 * uWaveA * exp(-ringQ * ringQ);
          vec2 p = n.xz / max(up + 0.3, 0.12) * 3.2;
          float c = 0.0;
          for (int i = 0; i < 3; i++) {
            float fi = float(i);
            p += 0.55 * vec2(sin(p.y * 1.6 + uFlowT * 0.21 + fi * 1.3), cos(p.x * 1.4 - uFlowT * 0.17 + fi * 2.1));
            c += 1.0 / (1.0 + 9.0 * abs(sin(p.x * 0.9) * sin(p.y * 0.9)));
          }
          c = c / 3.0;
          c = c * c * c;
          col += uCaustic * c * smoothstep(0.05, 0.7, up) * (0.35 + 0.75 * uLevel) * 0.55;
          gl_FragColor = vec4(col * uVis, 1.0);
        }`,
      side: BackSide,
      ...blend,
    });
    const dome = new Mesh(dg, this.dMat);
    dome.frustumCulled = false;
    dome.renderOrder = -1;

    this.geos.push(pg, mg, sg, dg);
    this.mats = [this.pMat, this.mMat, this.sMat, this.dMat];
    this.group.add(dome, snow, mem, pts);
    this.group.visible = false;
  }

  /** Call every frame after updating membraneData. */
  update(f: FrameInput, look: Look): void {
    for (let s = 0; s < SPECIES; s++) this.colors[s].setRGB(look.colors[s * 3], look.colors[s * 3 + 1], look.colors[s * 3 + 2]);
    const pu = this.pMat.uniforms;
    pu.uTime.value = f.t;
    pu.uLevel.value = f.breath; // shared: eased breath
    pu.uBreathScale.value = f.scale;
    pu.uLum.value = f.lum;
    pu.uWaveR.value = f.waveR;
    pu.uWaveA.value = f.waveA;
    pu.uFlowT.value = f.flowT;
    pu.uSize.value = 0.03 * look.size;
    pu.uRim.value = look.rim;
    pu.uHalo.value = look.halo;
    pu.uShimmer.value = f.shimmer;
    pu.uFlow.value = f.flow;
    (pu.uCursor.value as Vector4).set(f.cursorX, f.cursorY, f.cursorZ, f.cursorGlow);
    const mu = this.mMat.uniforms;
    mu.uMembrane.value = look.membrane;
    const su = this.sMat.uniforms;
    (su.uSnow.value as Color).setRGB(look.snow[0], look.snow[1], look.snow[2]);
    const du = this.dMat.uniforms;
    (du.uDeep.value as Color).setRGB(look.deep[0], look.deep[1], look.deep[2]);
    (du.uCaustic.value as Color).setRGB(look.caustic[0], look.caustic[1], look.caustic[2]);
    this.mBuf.needsUpdate = true;
  }

  setVisibility(v: number): void {
    this.pMat.uniforms.uVis.value = v; // uVis is shared by all four materials
    this.group.visible = v > 0.002;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}
