/**
 * Murmuration visuals: a dusk gradient dome (one unlit BackSide sphere) and
 * the flock as instanced dark chevrons, oriented along their heading and
 * turned to face the viewer, decoded in the vertex shader from the 8-byte
 * packed readback (unorm16 position + oct heading).
 */
import {
  BackSide, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, InstancedBufferGeometry,
  InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh, ShaderMaterial, SphereGeometry, Vector3,
} from '@iwsdk/core';
import { PACK_MIN, PACK_RANGE } from './params.js';

export function makeSky(): { mesh: Mesh; mat: ShaderMaterial } {
  const geo = new SphereGeometry(150, 48, 24);
  const mat = new ShaderMaterial({
    uniforms: {
      uVis: { value: 0 },
      uLevel: { value: 0.5 },
      uZenith: { value: new Color(0.085, 0.075, 0.19) },
      uMid: { value: new Color(0.2, 0.12, 0.24) },
      uHorizon: { value: new Color(0.46, 0.22, 0.17) },
      uGlowDir: { value: new Vector3(0, 0.05, -1).normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uVis; uniform float uLevel;
      uniform vec3 uZenith; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uGlowDir;
      varying vec3 vDir;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;                       // cos(angle to straight up)
        float a = clamp(h, 0.0, 1.0);
        vec3 c = mix(uHorizon, uMid, smoothstep(0.0, 0.45, a));
        c = mix(c, uZenith, smoothstep(0.35, 1.0, a));
        // warm afterglow on one side, low in the view
        float gl = max(dot(d, uGlowDir), 0.0);
        c += uHorizon * 0.35 * pow(gl, 6.0) * (1.0 - smoothstep(0.0, 0.6, a));
        // below the "horizon": fade to deep dusk
        c = mix(c, uZenith * 0.35, smoothstep(0.0, -0.35, h));
        c *= 0.88 + 0.14 * uLevel;           // a touch brighter on inhale
        c += (hash(gl_FragCoord.xy) - 0.5) / 255.0; // dither against banding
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

export function makeBirds(n: number, data: Uint16Array): { mesh: Mesh; mat: ShaderMaterial; geo: InstancedBufferGeometry; buf: InstancedInterleavedBuffer } {
  // Chevron: (along heading, across, wing weight)
  const nose = [0.5, 0, 0], tail = [-0.25, 0, 0], lt = [-0.3, 1, 1], rt = [-0.3, -1, 1];
  const verts = [...nose, ...lt, ...tail, ...nose, ...tail, ...rt];
  const base = new BufferGeometry();
  base.setAttribute('position', new Float32BufferAttribute(verts, 3));
  const geo = new InstancedBufferGeometry();
  geo.setAttribute('position', base.getAttribute('position'));
  const buf = new InstancedInterleavedBuffer(data, 4, 1);
  geo.setAttribute('aPacked', new InterleavedBufferAttribute(buf, 4, 0, true));
  geo.instanceCount = n;
  const mat = new ShaderMaterial({
    uniforms: {
      uMin: { value: new Vector3(...PACK_MIN) },
      uRange: { value: new Vector3(...PACK_RANGE) },
      uSize: { value: 0.32 },
      uTime: { value: 0 },
      uVis: { value: 0 },
      uColor: { value: new Color(0.012, 0.01, 0.022) },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aPacked;
      uniform vec3 uMin; uniform vec3 uRange; uniform float uSize; uniform float uTime; uniform float uVis;
      varying float vA;
      vec3 octDec(vec2 e) {
        e = e * 2.0 - 1.0;
        vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
        float t = max(-n.z, 0.0);
        n.x += n.x >= 0.0 ? -t : t;
        n.y += n.y >= 0.0 ? -t : t;
        return normalize(n);
      }
      void main() {
        vec3 p = uMin + aPacked.xyz * uRange;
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
        float flap = 0.6 + 0.4 * sin(uTime * (9.0 + 3.0 * fract(id * 0.137)) + ph);
        // never smaller than ~0.7 deg, so far birds stay readable
        float sz = uSize * max(1.0, dist / 26.0);
        vec3 off = fw * position.x * sz * 1.2 + s * position.y * sz * mix(1.0, flap, position.z);
        gl_Position = projectionMatrix * viewMatrix * vec4(wp + off, 1.0);
        vA = uVis * mix(0.95, 0.6, smoothstep(22.0, 60.0, dist));
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vA;
      void main() { gl_FragColor = vec4(uColor, vA); }`,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
  const mesh = new Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -50;
  base.dispose();
  return { mesh, mat, geo, buf };
}
