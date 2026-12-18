/**
 * Fractal Forest (World 4). Growth in growth.ts (pure TS), rendering in forest.ts.
 * Only files in this folder and audio/mappings/forest.json belong to this world.
 */
import type { World } from '../world.js';
import { ForestWorld } from './forest.js';

export function createWorld(): World {
  return new ForestWorld();
}
