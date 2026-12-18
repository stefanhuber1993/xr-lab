import { World } from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { GravitySystem } from './gravity/gravity-system.js';
import { PanelSystem } from './panel.js';

World.create(
  document.getElementById('scene-container') as HTMLDivElement,
  projectOptions,
).then((world) => {
  world.registerSystem(GravitySystem);
  world.registerSystem(PanelSystem);
});
