import { World } from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { MembraneSystem } from './mem/membrane-system.js';
import { PanelSystem } from './panel.js';

World.create(
  document.getElementById('scene-container') as HTMLDivElement,
  projectOptions,
).then((world) => {
  world.registerSystem(MembraneSystem);
  world.registerSystem(PanelSystem);
});
