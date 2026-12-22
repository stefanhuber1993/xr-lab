/**
 * The GPU die as a city, about 36:1. Unit counts follow the published full
 * layout of the chip family (12 clusters x 16 cores, 4 tensor units per core;
 * 188 of 192 cores enabled on this card). The floor plan is an illustration.
 */
import { BoxGeometry, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshLambertMaterial } from '@iwsdk/core';
import { Builder, hash } from './lib/kit.js';
import { bevelBox } from './lib/hardsurface.js';

export const CHIP = { w: 1.12, d: 0.88, cores: 192, disabled: [37, 88, 121, 170] };
export const chipUniforms = { uSweep: { value: -1 }, uPower: { value: 0 }, uTime: { value: 0 } };

export function corePos(i: number): [number, number] {
  const c = Math.floor(i / 16), s = i % 16;
  const cx = (c % 6) - 2.5, bank = c < 6 ? -1 : 1;
  return [cx * 0.172 + ((s % 4) - 1.5) * 0.039, bank * 0.225 + (Math.floor(s / 4) - 1.5) * 0.078];
}
/** The tensor unit that you lift out. */
export const HERO_CORE = 134;
export const tensorPos = (core: number, k: number): [number, number, number] => {
  const [x, z] = corePos(core);
  return [x - 0.0085 + (k % 2) * 0.017, 0.032, z - 0.017 + Math.floor(k / 2) * 0.03];
};

function litMaterial(rest: string, hot: string): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ color: rest });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, chipUniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aUnit; varying float vHot; uniform float uSweep; uniform float uPower; uniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float px = instanceMatrix[3].x / 0.56 * 0.5 + 0.5;
        float d = px - uSweep;
        float band = exp(-d * d * 60.0);
        float flick = 0.5 + 0.5 * sin(uTime * (5.0 + 6.0 * aUnit.x) + aUnit.x * 40.0);
        vHot = aUnit.y * uPower * (0.12 + 0.22 * flick + 1.1 * band);`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHot;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n totalEmissiveRadiance += ${hot} * vHot;`);
  };
  return m;
}

export function createChip(): Group {
  const chip = new Group();
  chip.name = 'Chip';
  const b = new Builder();
  b.bevel(0, -0.01, 0, CHIP.w + 0.05, 0.018, CHIP.d + 0.05, '#18233c', 'matte', 0.004);
  // Shared cache and crossbar in the middle
  for (let i = 0; i < 48; i++) for (let j = 0; j < 2; j++) b.box(-0.5 + i * 0.0213, 0.01, -0.02 + j * 0.04, 0.018, 0.02, 0.034, i % 2 ? '#2f6f86' : '#2a5f78');
  // Memory interfaces around the rim
  for (let i = 0; i < 32; i++) for (const s of [-1, 1]) b.box(-0.527 + i * 0.034, 0.006, s * 0.425, 0.028, 0.012, 0.03, '#6b5a8e');
  for (let i = 0; i < 20; i++) for (const s of [-1, 1]) b.box(s * 0.548, 0.006, -0.36 + i * 0.038, 0.022, 0.012, 0.03, '#6b5a8e');
  for (let c = 0; c < 12; c++) {
    const x = ((c % 6) - 2.5) * 0.172, z = c < 6 ? -0.225 : 0.225;
    b.box(x, 0.0008, z, 0.164, 0.003, 0.325, '#26365a');
  }
  for (let i = 0; i < 60; i++) b.box(-0.55 + 1.1 * hash(i), 0.0006, 0, 0.0012, 0.002, 0.82, '#3d6ea8', 'glow');
  chip.add(b.build('Floorplan'));

  const unit = (n: number, per: number) => {
    const a = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      a[2 * i] = hash(i + 1);
      a[2 * i + 1] = CHIP.disabled.includes(Math.floor(i / per)) ? 0 : 1;
    }
    return new InstancedBufferAttribute(a, 2);
  };
  const m = new Matrix4();
  const coreGeo = bevelBox(0.034, 0.012, 0.071, 0.002);
  coreGeo.setAttribute('aUnit', unit(CHIP.cores, 1));
  const cores = new InstancedMesh(coreGeo, litMaterial('#1d2b4a', 'vec3(0.03, 0.16, 0.5)'), CHIP.cores);
  cores.name = 'Cores';
  const tGeo = new BoxGeometry(0.0125, 0.03, 0.022);
  tGeo.setAttribute('aUnit', unit(CHIP.cores * 4, 4));
  const tensor = new InstancedMesh(tGeo, litMaterial('#8a4a12', 'vec3(1.0, 0.36, 0.04)'), CHIP.cores * 4);
  tensor.name = 'TensorUnits';
  for (let i = 0; i < CHIP.cores; i++) {
    const [x, z] = corePos(i);
    cores.setMatrixAt(i, m.makeTranslation(x, 0.009, z));
    for (let k = 0; k < 4; k++) {
      const p = tensorPos(i, k), gone = i === HERO_CORE && k === 1 ? 0.001 : 1;
      tensor.setMatrixAt(i * 4 + k, m.makeScale(gone, gone, gone).setPosition(p[0], p[1], p[2]));
    }
  }
  chip.add(cores, tensor);

  const h = new Builder();
  h.geo(bevelBox(0.0125, 0.03, 0.022, 0.0012), m.identity(), '#c9a05c', 'metal');
  for (let i = 0; i < 4; i++) for (let j = 0; j < 6; j++) h.box(-0.0045 + i * 0.003, 0.0153, -0.0085 + j * 0.0034, 0.0021, 0.0008, 0.0024, '#ffb347', 'glow');
  for (let j = 0; j < 6; j++) for (let k = 0; k < 7; k++) h.box(0, -0.0115 + k * 0.0038, 0.0112, 0.009, 0.0012, 0.0006, '#ffb347', 'glow');
  chip.add(h.build('HeroUnit'));
  return chip;
}
