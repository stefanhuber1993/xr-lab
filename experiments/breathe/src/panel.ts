/**
 * Flat-page panel: Enter VR, or start without a headset. Hidden in XR (the
 * experience has its own soft text cards).
 */
import { createSystem, UIKitMLAsset, VisibilityState } from '@iwsdk/core';
import { BreatheState } from './app/state.js';

export class PanelSystem extends createSystem({ state: { required: [BreatheState] } }) {
  init(): void {
    const panel = this.world.getSceneObject<UIKitMLAsset>('welcome-panel');
    if (!panel) return;
    const wire = (id: string, fn: () => void) => {
      const btn = panel.getElementById(id);
      if (!btn) return;
      btn.addEventListener('click', fn);
      this.cleanupFuncs.push(() => btn.removeEventListener('click', fn));
    };
    wire('xr-button', () => this.world.launchXR());
    wire('desktop-button', () => {
      for (const e of this.queries.state.entities) {
        e.setValue(BreatheState, 'startCount', (e.getValue(BreatheState, 'startCount') as number) + 1);
      }
    });
    const xrButton = panel.getElementById('xr-button');
    if (!this.world.xrEnabled) xrButton?.setProperties({ display: 'none' });
    this.cleanupFuncs.push(
      this.world.visibilityState.subscribe((v) => {
        panel.visible = v === VisibilityState.NonImmersive;
      }),
    );
  }

  update(): void {
    const panel = this.world.getSceneObject<UIKitMLAsset>('welcome-panel');
    if (!panel) return;
    for (const e of this.queries.state.entities) {
      if (e.getValue(BreatheState, 'stage') !== 'intro') panel.visible = false;
    }
  }
}
