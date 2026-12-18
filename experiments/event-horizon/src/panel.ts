/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { createSystem, UIKit, UIKitMLAsset, VisibilityState } from '@iwsdk/core';
import { GravityField } from './gravity/gravity-component.js';

export class PanelSystem extends createSystem({ fields: { required: [GravityField] } }) {
  private status: UIKit.Text | null = null;
  private shown = '';
  private tick = 0;

  update(): void {
    if (!this.status || ++this.tick % 30) return;
    for (const e of this.queries.fields.entities) {
      const n = e.getValue(GravityField, 'statPlanes') as number;
      const txt = n > 0 ? `Room: ${n} surfaces from your room scan` : 'Room: floor only (no room scan found)';
      if (txt !== this.shown) {
        this.shown = txt;
        this.status.setProperties({ text: txt });
      }
    }
  }

  init(): void {
    const panel = this.world.getSceneObject<UIKitMLAsset>('welcome-panel');
    const bump = (field: 'resetCount' | 'recenterCount', scenario?: string) => {
      for (const e of this.queries.fields.entities) {
        if (scenario) e.setValue(GravityField, 'scenario', scenario);
        e.setValue(GravityField, field, ((e.getValue(GravityField, field) as number) ?? 0) + 1);
      }
    };
    const wire = (id: string, fn: () => void) => {
      const btn = panel?.getElementById(id);
      if (!btn) return;
      btn.addEventListener('click', fn);
      this.cleanupFuncs.push(() => btn.removeEventListener('click', fn));
    };
    for (const name of ['solar', 'hole', 'galaxy', 'binary', 'nebula'] as const) wire(`btn-${name}`, () => bump('resetCount', name));
    wire('btn-recenter', () => bump('recenterCount'));
    this.status = panel?.getElementById<UIKit.Text>('room-status') ?? null;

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
