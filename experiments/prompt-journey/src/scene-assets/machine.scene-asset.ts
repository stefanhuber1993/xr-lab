/** Server room (1:12), a generic 8-GPU server (life size) and a GPU card (3:1). Illustrative, not vendor CAD. */
import { BoxGeometry, CylinderGeometry, Group, InstancedMesh, Matrix4, MeshLambertMaterial, TorusGeometry } from '@iwsdk/core';
import { AMBER, Builder, hash } from './lib/kit.js';
import { bevelBox } from './lib/hardsurface.js';

// ---------------------------------------------------------------- server room
export const RACK = { w: 0.05, h: 0.175, d: 0.09, pitch: 0.0535, n: 19, front: 0.2 };
export const rackX = (i: number): number => (i - (RACK.n - 1) / 2) * RACK.pitch;
/** Racks in the front row that play a part in the story. */
export const STATIONS = [1, 4, 7, 10, 13, 16];

export function createRoom(): Group {
  const room = new Group();
  room.name = 'Room';
  const b = new Builder();
  b.bevel(0, -0.012, 0, 1.32, 0.022, 0.92, '#121a2c', 'matte', 0.004);
  for (let i = 0; i < 26; i++) for (let j = 0; j < 18; j++) b.box(-0.625 + i * 0.05, 0.0004, -0.425 + j * 0.05, 0.048, 0.001, 0.048, (i + j) % 2 ? '#27334f' : '#222d47');
  [RACK.front, -0.06, -0.3].forEach((z, r) => {
    for (let i = 0; i < RACK.n; i++) {
      const x = rackX(i), hero = r === 0 && STATIONS.includes(i), id = r * 50 + i;
      b.box(x, RACK.h / 2, z, RACK.w, RACK.h, RACK.d, hero ? '#31415f' : '#182035', 'matte', 0.4);
      b.box(x, RACK.h / 2, z + RACK.d / 2 + 0.0004, RACK.w * 0.9, RACK.h * 0.95, 0.0008, '#0a0f1c');
      for (let u = 0; u < 15; u++) {
        if (hash(id * 20 + u) < 0.25) continue;
        const y = 0.012 + u * 0.0108;
        b.box(x, y, z + RACK.d / 2 + 0.0012, RACK.w * 0.8, 0.0075, 0.0012, '#2b3856');
        const c = hash(id * 31 + u);
        b.box(x - RACK.w * 0.3 + c * 0.012, y, z + RACK.d / 2 + 0.0022, 0.0045, 0.0016, 0.0006, c > 0.45 ? '#4db2ff' : '#45d9a5', 'glow');
      }
    }
    // Cable tray above each row
    for (const dz of [-0.022, 0.022]) b.box(0, 0.232, z + dz, 1.1, 0.008, 0.002, '#8a96b0');
    for (let i = 0; i < 40; i++) b.box(-0.54 + i * 0.0277, 0.229, z, 0.0015, 0.0015, 0.044, '#8a96b0');
    for (let c = 0; c < 5; c++) b.box(0, 0.2325, z - 0.014 + c * 0.007, 1.09, 0.0035, 0.004, ['#d9a441', '#3a78c2', '#d9a441', '#2f9d8a', '#3a78c2'][c]);
    for (const x of [-0.5, 0, 0.5]) b.box(x, 0.205, z, 0.003, 0.055, 0.003, '#69758f');
  });
  // Cooling units along both ends
  for (const s of [-1, 1]) {
    for (const z of [-0.28, -0.02, 0.24]) {
      b.box(s * 0.6, 0.085, z, 0.075, 0.17, 0.2, '#52617f', 'matte', 0.35);
      for (let i = 0; i < 9; i++) b.box(s * 0.6 - s * 0.0385, 0.035 + i * 0.013, z, 0.002, 0.006, 0.17, '#1c2740');
      b.box(s * 0.6 - s * 0.039, 0.157, z + 0.06, 0.002, 0.008, 0.03, '#58c8ff', 'glow');
    }
  }
  room.add(b.build('Hall'));

  // The GPU node that you pull out of the last rack
  const n = new Builder();
  n.box(0, 0, 0, RACK.w * 0.84, 0.016, RACK.d * 0.86, '#6a7894', 'metal');
  n.box(0, 0, RACK.d * 0.435, RACK.w * 0.86, 0.0172, 0.002, '#c7d2e8', 'metal');
  for (let i = 0; i < 8; i++) n.box(-0.0168 + i * 0.0048, 0, RACK.d * 0.4475, 0.0034, 0.011, 0.0008, AMBER, 'glow');
  room.add(n.build('Node'));
  return room;
}

// ---------------------------------------------------------------- 8-GPU server, 1:1
export const NODE = { len: 0.8, wide: 0.44, tall: 0.175, gpuX: 0.175 };
export const gpuZ = (i: number): number => (i - 3.5) * 0.05;
export const HERO_GPU = 5;

function gpuCassette(name: string, hero: boolean): Group {
  const g = new Builder();
  g.geo(bevelBox(0.267, 0.111, 0.038, 0.003), new Matrix4(), hero ? '#aab7d1' : '#5d6a87', 'metal');
  for (const s of [-1, 1]) {
    g.box(0, 0, s * 0.0193, 0.235, 0.085, 0.0008, '#20283b');
    for (let i = 0; i < 15; i++) g.box(-0.105 + i * 0.015, 0, s * 0.02, 0.0045, 0.075, 0.0012, hero ? '#8796b8' : '#48546f', 'metal');
  }
  g.box(-0.02, 0.0558, 0, 0.13, 0.0012, 0.006, hero ? AMBER : '#3f8fd6', 'glow');
  g.box(-0.03, -0.06, 0, 0.085, 0.01, 0.002, '#d8a63c', 'metal');
  return g.build(name);
}

export function createNode(): Group {
  const node = new Group();
  node.name = 'Server';
  const { len, wide, tall } = NODE, b = new Builder();
  b.box(0, 0.002, 0, len, 0.004, wide, '#8593b0', 'metal');
  for (const s of [-1, 1]) b.box(0, tall / 2, (s * wide) / 2, len, tall, 0.003, '#77859f', 'metal');
  b.box(len / 2, tall / 2, 0, 0.003, tall, wide, '#5d6a85', 'metal');
  b.box(0, 0.006, 0, len - 0.02, 0.003, wide - 0.02, '#12432f');
  // Drive bays at the front (left end)
  for (let r = 0; r < 2; r++) for (let i = 0; i < 12; i++) {
    const z = -0.192 + i * 0.035, y = 0.045 + r * 0.08;
    b.box(-0.355, y, z, 0.09, 0.07, 0.03, '#39455f');
    b.box(-0.4015, y, z, 0.003, 0.068, 0.029, '#a8b4cc', 'metal');
    b.box(-0.4035, y + 0.024, z + 0.008, 0.001, 0.004, 0.004, hash(r * 12 + i) > 0.3 ? '#4fe0a8' : '#58b4ff', 'glow');
  }
  // Fan wall frame
  for (let i = 0; i <= 4; i++) b.box(-0.265, 0.09, -0.212 + i * 0.106, 0.045, 0.165, 0.006, '#232c42');
  b.box(-0.265, 0.17, 0, 0.045, 0.006, 0.43, '#232c42');
  // Two CPUs with fin stacks, memory modules on both sides
  for (const s of [-1, 1]) {
    const z = s * 0.108;
    b.box(-0.135, 0.018, z, 0.1, 0.02, 0.085, '#b08d57', 'metal');
    for (let i = 0; i < 16; i++) b.box(-0.135, 0.066, z - 0.039 + i * 0.0052, 0.096, 0.078, 0.0014, '#b9c4d8', 'metal');
    for (let i = 0; i < 6; i++) for (const q of [-1, 1]) {
      const zz = z + q * (0.052 + i * 0.0075);
      if (Math.abs(zz) > 0.212 || Math.abs(zz) < 0.004) continue;
      b.box(-0.135, 0.028, zz, 0.133, 0.031, 0.0014, '#1a5a44');
      for (let c = 0; c < 8; c++) b.box(-0.19 + c * 0.0158, 0.03, zz, 0.011, 0.012, 0.0032, '#10141f');
    }
  }
  // PCIe slots, power supplies, network card
  for (let i = 0; i < 8; i++) b.box(0.145, 0.013, gpuZ(i), 0.1, 0.012, 0.007, '#0d111b');
  for (let i = 0; i < 4; i++) {
    b.box(0.355, 0.045, -0.165 + i * 0.075, 0.07, 0.07, 0.066, '#2c3750');
    b.box(0.3915, 0.045, -0.165 + i * 0.075, 0.003, 0.05, 0.05, '#11182a');
  }
  b.box(0.355, 0.06, 0.17, 0.075, 0.095, 0.02, '#1a5a44');
  b.box(0.36, 0.06, 0.17, 0.05, 0.045, 0.032, '#c3cde0', 'metal');
  b.box(0.394, 0.06, 0.17, 0.004, 0.012, 0.024, AMBER, 'glow');
  node.add(b.build('Chassis'));

  const fans = new InstancedMesh(fanGeometry(), new MeshLambertMaterial({ color: '#8fa0c4' }), 4);
  fans.name = 'Fans';
  node.add(fans);

  const lid = new Builder();
  lid.box(0, 0, 0, len, 0.003, wide + 0.004, '#93a1bd', 'metal');
  for (let i = 0; i < 24; i++) for (let j = 0; j < 5; j++) lid.box(-0.28 + i * 0.024, 0.0018, -0.14 + j * 0.07, 0.015, 0.0008, 0.05, '#1a2235');
  lid.box(0.36, 0.006, 0, 0.02, 0.01, 0.12, '#2b3650');
  node.add(lid.build('Lid'));
  for (let i = 0; i < 8; i++) {
    const g = gpuCassette(`Gpu${i}`, i === HERO_GPU);
    g.position.set(NODE.gpuX, 0.082, gpuZ(i));
    node.add(g);
  }
  return node;
}

function fanGeometry() {
  const b = new Builder();
  b.at(new CylinderGeometry(0.017, 0.017, 0.022, 20), 0, 0, 0, '#fff', 'matte', 0, 0, Math.PI / 2);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const m = new Matrix4().makeRotationX(a).multiply(new Matrix4().makeTranslation(0, 0.031, 0)).multiply(new Matrix4().makeRotationY(0.7));
    b.geo(new BoxGeometry(0.024, 0.034, 0.002), m, '#fff');
  }
  b.at(new TorusGeometry(0.0495, 0.002, 6, 40), 0, 0, 0, '#fff', 'matte', 0, Math.PI / 2);
  return (b.build('fan').children[0] as InstancedMesh).geometry;
}

// ---------------------------------------------------------------- GPU card, 3:1
export const GPU = { len: 0.8, deep: 0.333, thick: 0.12, dieX: -0.06, dieW: 0.093, dieD: 0.075, top: 0.026 };
/** 16 memory chips on the visible side of the board (16 more sit on the back). */
export const MEM: [number, number][] = [
  ...[0, 1, 2, 3, 4].map((i): [number, number] => [GPU.dieX - 0.096 + i * 0.048, -0.118]),
  ...[0, 1, 2, 3, 4].map((i): [number, number] => [GPU.dieX - 0.096 + i * 0.048, 0.118]),
  ...[0, 1, 2].map((i): [number, number] => [GPU.dieX - 0.128, -0.052 + i * 0.052]),
  ...[0, 1, 2].map((i): [number, number] => [GPU.dieX + 0.128, -0.052 + i * 0.052]),
];

export function createGpu(): Group {
  const card = new Group();
  card.name = 'GpuCard';
  const { len, deep, dieX, dieW, dieD } = GPU, b = new Builder();
  b.bevel(0, 0, 0, len, 0.007, deep, '#0f3a2e', 'matte', 0.0015);
  b.box(-0.08, 0, deep / 2 + 0.011, 0.255, 0.005, 0.024, '#0f3a2e');
  for (let i = 0; i < 40; i++) if (i !== 9) b.box(-0.2 + i * 0.0062, 0.0028, deep / 2 + 0.012, 0.004, 0.0012, 0.02, '#e0b04a', 'metal');
  b.box(-len / 2 - 0.006, 0.03, 0, 0.006, 0.11, deep + 0.03, '#b7c2d6', 'metal');
  // GPU package: substrate, stiffener ring, die
  b.bevel(dieX, 0.0075, 0, 0.165, 0.008, 0.165, '#1b5c49', 'matte', 0.0015);
  for (const s of [-1, 1]) {
    b.box(dieX + s * 0.077, 0.014, 0, 0.01, 0.006, 0.164, '#aeb9cc', 'metal');
    b.box(dieX, 0.014, s * 0.077, 0.164, 0.006, 0.01, '#aeb9cc', 'metal');
  }
  b.bevel(dieX, 0.0175, 0, dieW, 0.012, dieD, '#7384a8', 'metal', 0.001);
  for (let i = 0; i < 60; i++) {
    const a = hash(i) * Math.PI * 2, r = 0.058 + 0.008 * hash(i + 99);
    b.box(dieX + Math.max(-0.066, Math.min(0.066, Math.cos(a) * r * 1.4)), 0.0125, Math.max(-0.066, Math.min(0.066, Math.sin(a) * r * 1.4)), 0.004, 0.003, 0.0025, '#c9a77a');
  }
  for (const [x, z] of MEM) {
    const side = Math.abs(z) < 0.1;
    b.bevel(x, 0.007, z, side ? 0.036 : 0.042, 0.008, side ? 0.042 : 0.036, '#151a26', 'matte', 0.001);
    b.box(x - 0.013, 0.0113, z - 0.012, 0.003, 0.0005, 0.003, '#9aa7c0');
  }
  // Voltage regulators: inductors, power stages, capacitors
  for (const [cx, n] of [[0.135, 9], [0.185, 9], [-0.27, 8], [-0.315, 8]] as const) {
    for (let i = 0; i < n; i++) {
      const z = (i - (n - 1) / 2) * 0.033;
      b.bevel(cx, 0.014, z, 0.028, 0.021, 0.026, '#3a4256', 'matte', 0.002);
      b.box(cx + 0.022, 0.006, z, 0.012, 0.005, 0.014, '#10141e');
    }
  }
  const cap = new CylinderGeometry(0.008, 0.008, 0.022, 14);
  for (let i = 0; i < 10; i++) b.at(cap, 0.245, 0.014, -0.135 + i * 0.03, '#8a97b0', 'metal');
  for (let i = 0; i < 90; i++) b.box(0.27 + 0.11 * hash(i), 0.0045, -0.15 + 0.3 * hash(i + 200), 0.006, 0.003, 0.0035, hash(i + 5) > 0.5 ? '#c9a77a' : '#2a3142');
  b.bevel(0.36, 0.018, -0.1, 0.05, 0.03, 0.075, '#0c1019', 'matte', 0.002);
  card.add(b.build('Board'));

  // Passive cooler: base plate, fins, shroud
  const c = new Builder();
  c.box(0, 0.004, 0, len * 0.96, 0.008, deep * 0.96, '#b98b5e', 'metal');
  for (let i = 0; i < 46; i++) c.box(0, 0.045, -deep * 0.465 + i * (deep * 0.93) / 45, len * 0.94, 0.074, 0.0016, '#c5cfe0', 'metal');
  for (const s of [-1, 1]) c.box(0, 0.045, (s * deep) / 2, len, 0.09, 0.006, '#46536f', 'metal');
  for (const x of [-0.33, 0.33]) c.bevel(x, 0.088, 0, 0.14, 0.008, deep, '#46536f', 'metal', 0.002);
  c.bevel(0, 0.09, 0, 0.16, 0.008, deep, '#56658a', 'metal', 0.002);
  c.box(0, 0.0945, 0.12, 0.13, 0.001, 0.006, AMBER, 'glow');
  card.add(c.build('Cooler'));
  return card;
}
