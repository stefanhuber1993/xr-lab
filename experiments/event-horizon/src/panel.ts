/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { createSystem, UIKitMLAsset, VisibilityState } from '@iwsdk/core';
import { GravityField } from './gravity/gravity-component.js';

export class PanelSystem extends createSystem({ fields: { required: [GravityField] } }) {
  init(): void {
    const panel = this.world.getSceneObject<UIKitMLAsset>('welcome-panel');
    for (const name of ['galaxy', 'binary', 'nebula'] as const) {
      const btn = panel?.getElementById(`btn-${name}`);
      if (!btn) continue;
      const onClick = () => {
        for (const e of this.queries.fields.entities) {
          e.setValue(GravityField, 'scenario', name);
          e.setValue(GravityField, 'resetCount', ((e.getValue(GravityField, 'resetCount') as number) ?? 0) + 1);
        }
      };
      btn.addEventListener('click', onClick);
      this.cleanupFuncs.push(() => btn.removeEventListener('click', onClick));
    }
    const xrButton = panel?.getElementById('xr-button');
    const exitButton = panel?.getElementById('exit-button');
    if (xrButton == null || exitButton == null) {
      return;
    }
    if (!this.world.xrEnabled) {
      xrButton.setProperties({ display: 'none' });
      exitButton.setProperties({ display: 'none' });
      return;
    }
    // A native APK (built with build:metavr) has no browser to exit to: its
    // runtime would start a new session at once. Leave quitting to the system
    // menu there.
    const canExit = !navigator.userAgent.includes('IWERNative');

    const launchXR = () => this.world.launchXR();
    const exitXR = () => this.world.exitXR();
    xrButton.addEventListener('click', launchXR);
    exitButton.addEventListener('click', exitXR);
    this.cleanupFuncs.push(
      () => xrButton.removeEventListener('click', launchXR),
      () => exitButton.removeEventListener('click', exitXR),
      this.world.visibilityState.subscribe((visibilityState) => {
        const is2D = visibilityState === VisibilityState.NonImmersive;
        xrButton.setProperties({ display: is2D ? 'flex' : 'none' });
        exitButton.setProperties({
          display: canExit && !is2D ? 'flex' : 'none',
        });
      }),
    );
  }
}
