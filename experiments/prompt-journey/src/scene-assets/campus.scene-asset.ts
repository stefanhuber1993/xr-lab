/** Amsterdam Science Park at 1:400, and the AMS17 data tower at 1:70, from open geodata. */
import {
  BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group,
  IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, TorusGeometry, Vector3,
} from '@iwsdk/core';
import { CITY } from './city-data.js';
import { Builder, hash } from './lib/kit.js';

export const CITY_K = 1 / 400;
export const TOWER_K = 1 / 70;
/** Tower centre in city metres, and the turn that puts its long side in front of you. */
export const TOWER_AT = { x: -140.9, z: -36.9, turn: 0.801 };
export const OFFICE_AT = { x: 118, z: -10, top: 18 };
export const TOWER_FLOORS = 11;

const i16 = (s: string): Int16Array => {
  const bin = atob(s), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Int16Array(u.buffer);
};

/** Night facade: procedural lit windows (real size, 3 m storeys), a "rise" animation and a cut plane. */
function facadeMaterial(metre: number, plainKind: number): { mat: MeshLambertMaterial; u: { uRise: { value: number }; uCut: { value: number }; uTime: { value: number } } } {
  const u = { uRise: { value: 1 }, uCut: { value: 99 }, uTime: { value: 0 } };
  const mat = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aKind; varying vec3 vP; varying vec3 vNo; varying float vKind; uniform float uRise;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vP = position; vNo = normal; vKind = aKind;
        float dist = length(position.xz) * 0.55;
        transformed.y *= smoothstep(0.0, 1.0, clamp(uRise * 1.7 - dist, 0.0, 1.0));`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vP; varying vec3 vNo; varying float vKind; uniform float uCut; uniform float uTime;
        float h21(vec2 p){ p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 43.7); }`)
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n if (vP.y > uCut) discard;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (abs(vNo.y) < 0.3) {
          vec3 m = vP / ${metre.toFixed(8)};
          vec2 dir = normalize(vec2(-vNo.z, vNo.x) + 1e-5);
          vec2 w = vec2(dot(m.xz, dir) / 2.6, m.y / 3.2);
          vec2 fw = fwidth(w);
          float fade = 1.0 - smoothstep(0.25, 0.8, max(fw.x, fw.y));
          vec2 f = fract(w), id = floor(w);
          float on = step(0.62, h21(id + 7.0));
          float pane = smoothstep(0.12, 0.2, f.x) * smoothstep(0.88, 0.8, f.x) * smoothstep(0.2, 0.28, f.y) * smoothstep(0.86, 0.78, f.y);
          vec3 lit = mix(vec3(1.0, 0.72, 0.38), vec3(0.55, 0.75, 1.0), step(0.75, h21(id + 3.0)));
          float plain = step(${(plainKind - 0.5).toFixed(1)}, vKind) * step(vKind, ${(plainKind + 0.5).toFixed(1)});
          totalEmissiveRadiance += (1.0 - plain) * lit * mix(0.09, on * pane * 0.55 * (0.5 + h21(id)), fade);
          // The data center has no windows: only thin light lines between its storeys.
          float line = smoothstep(0.06 + fw.y, 0.02, abs(fract(m.y / 5.6) - 0.5));
          totalEmissiveRadiance += plain * vec3(0.16, 0.32, 0.55) * line * 0.8;
        }
        float edge = 1.0 - smoothstep(0.0, 0.012, uCut - vP.y);
        totalEmissiveRadiance += vec3(1.0, 0.48, 0.12) * edge * 1.4;`);
  };
  return { mat, u };
}

const cityFacade = facadeMaterial(CITY_K, 1);
const towerFacade = facadeMaterial(TOWER_K, 1);
export const cityUniforms = cityFacade.u;
export const towerUniforms = towerFacade.u;

const buildingXYZ = i16(CITY.b);
const buildingKind = (() => {
  const bin = atob(CITY.k), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
})();

/** Buildings of the chosen kinds (0 other, 1 AMS17, 2 SURF office) as flat-shaded triangles. */
function buildings(kinds: number[], k: number, at = { x: 0, z: 0, turn: 0 }): BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], kind: number[] = [];
  const cs = Math.cos(at.turn), sn = Math.sin(at.turn);
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3(), e = new Vector3();
  const tint = [new Color('#33435f'), new Color('#7f9ac4'), new Color('#c98f4a')], out = new Color();
  const read = (i: number, v: Vector3) => {
    const x = buildingXYZ[i] / CITY.scale - at.x, y = buildingXYZ[i + 1] / CITY.scale, z = buildingXYZ[i + 2] / CITY.scale - at.z;
    v.set((x * cs + z * sn) * k, Math.max(0, y) * k, (-x * sn + z * cs) * k);
  };
  for (let t = 0; t < buildingKind.length; t++) {
    if (!kinds.includes(buildingKind[t])) continue;
    read(t * 9, a); read(t * 9 + 3, b); read(t * 9 + 6, c);
    n.subVectors(b, a).cross(e.subVectors(c, a)).normalize();
    for (const v of [a, b, c]) {
      pos.push(v.x, v.y, v.z);
      nor.push(n.x, n.y, n.z);
      const f = 0.45 + 0.55 * Math.min(1, v.y / k / 18);
      out.copy(tint[buildingKind[t]]).multiplyScalar(n.y > 0.5 ? 0.6 : f);
      col.push(out.r, out.g, out.b);
      kind.push(buildingKind[t]);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.setAttribute('aKind', new Float32BufferAttribute(kind, 1));
  return g;
}

function flat(data: string, y: number, color: string, name: string): Mesh {
  const src = i16(data), n = src.length / 2, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[3 * i] = (src[2 * i] / CITY.scale) * CITY_K;
    pos[3 * i + 1] = y;
    pos[3 * i + 2] = (src[2 * i + 1] / CITY.scale) * CITY_K;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  const m = new Mesh(g, new MeshBasicMaterial({ color, side: DoubleSide }));
  m.name = name;
  return m;
}

export function createCity(): Group {
  const city = new Group();
  city.name = 'City';
  const R = CITY.radius * CITY_K;
  const base = new Builder();
  base.at(new CylinderGeometry(R + 0.012, R - 0.02, 0.03, 96), 0, -0.0155, 0, '#0d1424');
  base.at(new TorusGeometry(R + 0.012, 0.0022, 6, 128), 0, -0.001, 0, '#3c78c8', 'glow', Math.PI / 2);
  city.add(base.build('Base'));
  city.add(flat(CITY.green, 0.0006, '#0f2a28', 'Green'));
  city.add(flat(CITY.road, 0.0012, '#202b42', 'Roads'));
  city.add(flat(CITY.water, 0.0018, '#0f4a78', 'Water'));

  const rail = new Builder(), rl = i16(CITY.rail);
  for (let i = 0; i + 3 < rl.length; i += 4) {
    const [x0, z0, x1, z1] = [rl[i], rl[i + 1], rl[i + 2], rl[i + 3]].map((v) => (v / CITY.scale) * CITY_K);
    const len = Math.hypot(x1 - x0, z1 - z0);
    const m = new Matrix4().makeRotationY(-Math.atan2(z1 - z0, x1 - x0)).setPosition((x0 + x1) / 2, 0.0024, (z0 + z1) / 2);
    rail.geo(railBox(len), m, '#6d7f9f', 'glow');
  }
  city.add(rail.build('Rail'));

  const mesh = new Mesh(buildings([0, 1, 2], CITY_K), cityFacade.mat);
  mesh.name = 'Buildings';
  city.add(mesh);

  const tr = i16(CITY.trees), trees = new InstancedMesh(new IcosahedronGeometry(1, 0), new MeshLambertMaterial({ color: '#2f7a62' }), tr.length / 2);
  const m = new Matrix4();
  for (let i = 0; i < tr.length / 2; i++) {
    const s = (3 + 2.2 * hash(i)) * CITY_K;
    m.makeScale(s, s * 1.3, s).setPosition((tr[2 * i] / CITY.scale) * CITY_K, s * 1.4, (tr[2 * i + 1] / CITY.scale) * CITY_K);
    trees.setMatrixAt(i, m);
  }
  trees.name = 'Trees';
  city.add(trees);
  return city;
}
const railBox = (len: number) => new CylinderGeometry(0.0007, 0.0007, len, 4).rotateZ(Math.PI / 2);

export const floorY = (i: number): number => (6 + i * 5.7) * TOWER_K;

export function createTower(): Group {
  const tower = new Group();
  tower.name = 'Tower';
  const ground = new Builder();
  ground.at(new CylinderGeometry(0.86, 0.84, 0.03, 80), 0, -0.016, 0, '#0d1424');
  ground.at(new TorusGeometry(0.86, 0.0025, 6, 120), 0, -0.001, 0, '#3c78c8', 'glow', Math.PI / 2);
  tower.add(ground.build('Ground'));
  const skin = new Mesh(buildings([1], TOWER_K, TOWER_AT), towerFacade.mat);
  skin.name = 'Skin';
  tower.add(skin);

  // What is behind the facade is an illustration, not a floor plan.
  const W = 54 * TOWER_K, D = 23 * TOWER_K, b = new Builder();
  for (let f = 0; f <= TOWER_FLOORS; f++) b.box(0, floorY(f) - 0.004, 0, W, 0.006, D, '#45526e', 'matte');
  for (const x of [-0.48, -0.16, 0.16, 0.48]) for (const z of [-0.46, 0.46]) b.box(x * W * 2 * 0.5, floorY(5.5), z * D, 0.008, floorY(11) - floorY(0), 0.008, '#53648a');
  b.box(-W * 0.45, floorY(5.5), 0, W * 0.07, floorY(11) - floorY(0), D * 0.35, '#3b4a6c');
  for (let f = 0; f < TOWER_FLOORS; f++) {
    for (let r = 0; r < 3; r++) {
      for (let i = 0; i < 22; i++) {
        const x = (-0.36 + i * 0.038) * W, z = (-0.3 + r * 0.3) * D, id = f * 100 + r * 30 + i;
        if (hash(id) < 0.12) continue;
        b.box(x, floorY(f) + 0.0155, z, W * 0.03, 0.031, D * 0.1, '#1b2336');
        b.box(x, floorY(f) + 0.008 + 0.018 * hash(id + 1), z + D * 0.051, W * 0.022, 0.0022, 0.0006, hash(id + 2) > 0.5 ? '#54b4ff' : '#4fe0b0', 'glow');
      }
    }
  }
  tower.add(b.build('Inside'));
  return tower;
}
