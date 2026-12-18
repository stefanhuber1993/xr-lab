/**
 * Murmuration visuals, "ink and dusk" (sumi-e / woodblock):
 * - a painted dome: dusk gradient, drifting ink-wash cloud bands (fbm), a low
 *   sun that sets over the world's 4 minutes, then night with stars and moon,
 *   washi-paper grain. Palette keyframes are blended on the CPU (skyPalette).
 * - the flock (and the hawk) as instanced chevrons with a faint trail streak,
 *   oriented along the heading, facing the viewer, decoded in the vertex
 *   shader from the 8-byte packed readback (unorm16 position + oct heading).
 */
import {
  BackSide, Color, DoubleSide, Float32BufferAttribute, InstancedBufferGeometry,
  InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh, ShaderMaterial, SphereGeometry, Vector3,
} from '@iwsdk/core';
import { PACK_MIN, PACK_RANGE } from './params.js';

/** Sky palette keyframes: golden dusk -> rose afterglow -> blue hour -> night. */
const KEYS = [
  { zen: [0.2, 0.16, 0.3], mid: [0.46, 0.3, 0.33], hor: [0.86, 0.5, 0.3], ink: [0.12, 0.08, 0.11], lit: [1.0, 0.62, 0.32] },
  { zen: [0.13, 0.1, 0.25], mid: [0.36, 0.19, 0.32], hor: [0.72, 0.32, 0.3], ink: [0.1, 0.06, 0.12], lit: [0.9, 0.4, 0.38] },
  { zen: [0.05, 0.06, 0.16], mid: [0.11, 0.12, 0.27], hor: [0.3, 0.2, 0.32], ink: [0.04, 0.04, 0.09], lit: [0.4, 0.3, 0.45] },
  { zen: [0.016, 0.022, 0.055], mid: [0.035, 0.045, 0.1], hor: [0.075, 0.075, 0.14], ink: [0.012, 0.014, 0.03], lit: [0.2, 0.22, 0.32] },
];
type Key = keyof (typeof KEYS)[0];

/** Write the palette for evolution e (0..1) into the sky uniforms. */
export function skyPalette(e: number, u: Record<string, { value: unknown }>): void {
  const x = Math.max(0, Math.min(0.9999, e)) * (KEYS.length - 1);
  const i = Math.floor(x), f = x - i;
  const s = f * f * (3 - 2 * f);
  const a = KEYS[i], b = KEYS[i + 1];
  const set = (name: string, k: Key) => (u[name].value as Color).setRGB(
    a[k][0] + (b[k][0] - a[k][0]) * s, a[k][1] + (b[k][1] - a[k][1]) * s, a[k][2] + (b[k][2] - a[k][2]) * s);
  set('uZenith', 'zen'); set('uMid', 'mid'); set('uHorizon', 'hor'); set('uInk', 'ink'); set('uLit', 'lit');
}

export function makeSky(): { mesh: Mesh; mat: ShaderMaterial } {
  const geo = new SphereGeometry(150, 48, 24);
  const mat = new ShaderMaterial({
    uniforms: {
      uVis: { value: 0 },
      uLevel: { value: 0.5 },
      uTime: { value: 0 },
      uNight: { value: 0 },
      uZenith: { value: new Color() },
      uMid: { value: new Color() },
      uHorizon: { value: new Color() },
      uInk: { value: new Color() },
      uLit: { value: new Color() },
      uSunDir: { value: new Vector3(0, 0.2, -1).normalize() },
      uMoonDir: { value: new Vector3(0.3, 0.5, 0.8).normalize() },
      uShimmer: { value: 0 },
      uGlow: { value: 0 },
      uRing: { value: 0 },
      uRingA: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uVis; uniform float uLevel; uniform float uTime; uniform float uNight; uniform float uShimmer;
      uniform float uGlow; uniform float uRing; uniform float uRingA;
      uniform vec3 uZenith; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uInk; uniform vec3 uLit;
      uniform vec3 uSunDir; uniform vec3 uMoonDir;
      varying vec3 vDir;
      float hash2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float vnoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 w = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash2(i), hash2(i + vec2(1, 0)), w.x), mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), w.x), w.y);
      }
      float fbm(vec2 p) {
        float s = 0.0, a = 0.5;
        for (int k = 0; k < 4; k++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
        return s;
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float a = clamp(h, 0.0, 1.0);
        vec3 c = mix(uHorizon, uMid, smoothstep(0.1, 0.6, a));
        c = mix(c, uZenith, smoothstep(0.55, 1.0, a));
        float sd = max(dot(d, uSunDir), 0.0);
        // sun glow + soft disc (kept dim; no hot spot)
        c += uLit * (0.28 * pow(sd, 6.0) + 0.12 * pow(sd, 40.0));
        c = mix(c, uLit * 0.9 + vec3(0.1, 0.06, 0.02), smoothstep(0.9993, 0.9997, sd) * (1.0 - uNight));
        // ink-wash cloud bands: projected onto a high plane, long horizontal strokes
        float hs = 0.5 * (h + sqrt(h * h + 0.02)); // smooth max(h, 0): no crease at the horizon
        vec2 uv = d.xz / (hs + 0.28);
        float drift = uTime * 0.02;
        vec2 q = vec2(uv.x * 1.6 + drift, uv.y * 5.0 - drift * 0.3);
        float n = fbm(q + 0.6 * vec2(fbm(q * 0.7 + 3.1), 0.0));
        float band = 0.55 + 0.45 * sin(uv.y * 4.0 + n * 2.5 + uTime * 0.01);
        float cl = smoothstep(0.42, 0.72, n * band) * (1.0 - 0.5 * smoothstep(0.8, 1.0, a)) * smoothstep(0.0, 0.25, h);
        float rim = smoothstep(0.36, 0.46, n * band) - smoothstep(0.46, 0.62, n * band);
        c = mix(c, uInk, cl * 0.72);
        c += uLit * rim * (0.08 + 0.35 * pow(sd, 3.0)) * (1.0 - 0.6 * uNight) * (0.5 + 1.0 * uLevel) * smoothstep(0.0, 0.25, h);
        // night: stars and moon
        if (uNight > 0.01) {
          vec3 g = d * 160.0;
          vec3 cell = floor(g);
          float r = hash3(cell);
          float st = step(0.975, r) * (1.0 - smoothstep(0.05, 0.32, length(fract(g) - 0.5)));
          float tw = 0.6 + 0.4 * sin(uTime * (0.6 + r * 2.0) + r * 40.0);
          c += vec3(0.75, 0.8, 1.0) * st * tw * uNight * (1.0 - cl) * smoothstep(0.05, 0.3, a) * 0.55;
          float md = dot(d, uMoonDir);
          c += vec3(0.6, 0.65, 0.75) * uNight * (smoothstep(0.99955, 0.9997, md) * 0.55 + 0.06 * pow(max(md, 0.0), 30.0));
        }
        // washi paper: soft mottling + fine grain
        c *= 0.94 + 0.08 * vnoise(d.xz * 40.0 + d.y * 13.0);
        // breath: whole-sky luminance, a gathered glow at the zenith at the top,
        // and on the exhale a soft ring of light travelling out to the edges
        c *= 0.62 + 0.5 * uLevel + 0.05 * uShimmer;
        c += uLit * 0.13 * uGlow * pow(a, 5.0);
        float ang = acos(clamp(h, -1.0, 1.0));
        float rg = (ang - uRing) / 0.16;
        c += uLit * 0.09 * uRingA * exp(-rg * rg) * (1.0 + 0.8 * cl);
        c = mix(c, uZenith * 0.3, (1.0 - smoothstep(-0.35, 0.0, h)));
        c += (hash2(gl_FragCoord.xy) - 0.5) / 255.0;
        gl_FragColor = vec4(c * uVis, 1.0);
      }`,
    side: BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new Mesh(geo, mat);
  mesh.renderOrder = -100;
  mesh.frustumCulled = false;
  return { mesh, mat };
}

export interface Birds { mesh: Mesh; mat: ShaderMaterial; geo: InstancedBufferGeometry; buf: InstancedInterleavedBuffer }

export function makeBirds(n: number, data: Uint16Array, size = 0.42): Birds {
  // per vertex: (along heading, across, wing weight, kind: 0 bird, 1..2 trail (1 = root, 2 = tip))
  const nose = [0.5, 0, 0, 0], tail = [-0.22, 0, 0, 0], lt = [-0.32, 1, 1, 0], rt = [-0.32, -1, 1, 0];
  const r0 = [-0.15, 0.1, 0, 1], r1 = [-0.15, -0.1, 0, 1], t0 = [-1, 0.04, 0, 2], t1 = [-1, -0.04, 0, 2];
  const v = [...nose, ...lt, ...tail, ...nose, ...tail, ...rt, ...r0, ...r1, ...t0, ...r1, ...t1, ...t0];
  const geo = new InstancedBufferGeometry();
  geo.setAttribute('aShape', new Float32BufferAttribute(v, 4));
  // three takes the draw count from 'position': a dummy of the same vertex count
  geo.setAttribute('position', new Float32BufferAttribute(new Float32Array((v.length / 4) * 3), 3));
  const buf = new InstancedInterleavedBuffer(data, 4, 1);
  geo.setAttribute('aPacked', new InterleavedBufferAttribute(buf, 4, 0, true));
  geo.instanceCount = n;
  const mat = new ShaderMaterial({
    uniforms: {
      uMin: { value: new Vector3(...PACK_MIN) },
      uRange: { value: new Vector3(...PACK_RANGE) },
      uSize: { value: size },
      uTime: { value: 0 },
      uVis: { value: 0 },
      uTrail: { value: 2.0 },
      uTrailA: { value: 0.22 },
      uFlap: { value: 10 },
      uC: { value: new Vector3(0, 27, 0) },
      uC2: { value: new Vector3(0, 27, 0) },
      uScale: { value: 1 },
      uSpread: { value: 8 },
      uGlow: { value: 0 },
      uGlowCol: { value: new Color(0.75, 0.48, 0.28) },
      uColor: { value: new Color(0.012, 0.01, 0.022) },
      uAlpha: { value: 0.95 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aPacked;
      attribute vec4 aShape;
      uniform vec3 uMin; uniform vec3 uRange; uniform float uSize; uniform float uTime; uniform float uVis;
      uniform float uTrail; uniform float uTrailA; uniform float uFlap; uniform float uAlpha;
      uniform vec3 uC; uniform vec3 uC2; uniform float uScale; uniform float uSpread; uniform float uGlow;
      uniform vec3 uColor; uniform vec3 uGlowCol;
      varying float vA;
      varying vec3 vCol;
      vec3 octDec(vec2 e) {
        e = e * 2.0 - 1.0;
        vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
        float t = max(-n.z, 0.0);
        n.x += n.x >= 0.0 ? -t : t;
        n.y += n.y >= 0.0 ? -t : t;
        return normalize(n);
      }
      void main() {
        float along = aShape.x, across = aShape.y, wing = aShape.z, kind = aShape.w;
        vec3 ps = uMin + aPacked.xyz * uRange;
        // direct breath layer: scale about the flock centre and move the centre (zero lag)
        vec3 p = uC2 + (ps - uC) * uScale;
        float edge = smoothstep(0.7, 1.6, length(ps - uC) / uSpread);
        vCol = mix(uColor, uGlowCol, uGlow * (0.25 + 0.75 * edge));
        float hw = floor(aPacked.w * 65535.0 + 0.5);
        float hy = floor(hw / 256.0);
        float hx = hw - hy * 256.0;
        vec3 f = octDec(vec2(hx, hy) / 255.0);
        vec3 wp = (modelMatrix * vec4(p, 1.0)).xyz;
        vec3 fw = normalize(mat3(modelMatrix) * f);
        vec3 toCam = cameraPosition - wp;
        float dist = length(toCam);
        vec3 s = cross(fw, toCam / dist);
        float sl = length(s);
        s = sl > 1e-3 ? s / sl : vec3(1.0, 0.0, 0.0);
        float id = float(gl_InstanceID);
        float ph = fract(id * 0.6180339) * 6.2831;
        float flap = 0.55 + 0.45 * sin(uTime * (uFlap + 3.0 * fract(id * 0.137)) + ph);
        float sz = uSize * max(1.0, dist / 22.0);
        vec3 off;
        if (kind < 0.5) {
          off = fw * along * sz * 1.2 + s * across * sz * mix(1.0, flap, wing);
          vA = uAlpha;
        } else {
          float tl = along < -0.5 ? uTrail : 0.0;  // tip vertices pulled back by the trail length
          off = fw * (along > -0.5 ? along * sz : -tl - 0.2 * sz) + s * across * sz;
          vA = kind < 1.5 ? uTrailA : 0.0;
        }
        gl_Position = projectionMatrix * viewMatrix * vec4(wp + off, 1.0);
        vA *= uVis * mix(1.0, 0.65, smoothstep(22.0, 60.0, dist));
      }`,
    fragmentShader: /* glsl */ `
      varying float vA;
      varying vec3 vCol;
      void main() { gl_FragColor = vec4(vCol, vA); }`,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
  const mesh = new Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -50;
  return { mesh, mat, geo, buf };
}
