/** One prototype per model; src/assets.ts registers them, the stages clone them. */
import { createCity, createTower } from './campus.scene-asset.js';
import { createChip } from './chip.scene-asset.js';
import { createGpu, createNode, createRoom } from './machine.scene-asset.js';

export const models = {
  city: createCity(),
  tower: createTower(),
  room: createRoom(),
  server: createNode(),
  gpu: createGpu(),
  chip: createChip(),
};
