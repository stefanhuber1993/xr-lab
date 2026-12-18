/** The sequence of worlds. Each entry lives in its own folder. */
import { createWorld as crystal } from './crystal/index.js';
import { createWorld as forest } from './forest/index.js';
import { createWorld as murmuration } from './murmuration/index.js';
import { createWorld as particleLife } from './particle-life/index.js';
import type { World } from './world.js';

export interface WorldEntry {
  id: string;
  title: string;
  create: () => World;
}

export const WORLDS: WorldEntry[] = [
  { id: 'crystal', title: 'Breathing Crystal', create: crystal },
  { id: 'murmuration', title: 'Murmuration', create: murmuration },
  { id: 'particle-life', title: 'Particle Life Garden', create: particleLife },
  { id: 'forest', title: 'Fractal Forest', create: forest },
];

export function worldIndex(idOrIndex: string | null): number {
  if (idOrIndex == null) return -1;
  const n = Number(idOrIndex);
  if (Number.isInteger(n) && n >= 0 && n < WORLDS.length) return n;
  return WORLDS.findIndex((w) => w.id === idOrIndex);
}
