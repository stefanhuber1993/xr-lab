import { VisibilityState, World } from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { StorySystem } from './story/story-system.js';

World.create(document.getElementById('scene-container') as HTMLDivElement, projectOptions).then((world) => {
  world.registerSystem(StorySystem);
  const button = document.getElementById('enter-vr') as HTMLButtonElement;
  if (!world.xrEnabled) button.textContent = 'Open deze pagina op een VR-bril  ·  Open this page on a VR headset';
  else button.addEventListener('click', () => {
    world.getSystem(StorySystem)?.score.start(); // browsers only allow sound after a click
    world.launchXR();
  });
  world.visibilityState.subscribe((v) => { button.style.display = v === VisibilityState.NonImmersive ? '' : 'none'; });
});
