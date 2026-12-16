/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { AudioUtils, createSystem, Pressed, Vector3 } from '@iwsdk/core';
import { Robot } from './robot-component.js';

/**
 * Starter-only behavior for the sample robot: face the player and play its
 * configured audio when pressed. It is safe to delete with the robot scene
 * node, Robot component declaration, and registration in src/index.ts.
 */
export class RobotSystem extends createSystem({
  robot: { required: [Robot] },
  robotClicked: { required: [Robot, Pressed] },
}) {
  private lookAtTarget = new Vector3();
  private robotPosition = new Vector3();
  // NaN = not recorded yet. The scene applies the authored transform after
  // 'qualify' fires, so the base height is taken on the first frame instead.
  private baseY = NaN;

  init(): void {
    this.queries.robotClicked.subscribe('qualify', (entity) => {
      AudioUtils.play(entity);
    });
  }

  update(_delta: number, time: number): void {
    this.queries.robot.entities.forEach((entity) => {
      const robot = entity.object3D;
      if (robot == null) {
        return;
      }
      if (Number.isNaN(this.baseY)) {
        this.baseY = robot.position.y;
      }
      robot.position.y = this.baseY + 0.1 * Math.sin(10.0 * time);
      this.player.head.updateWorldMatrix(true, false);
      robot.updateWorldMatrix(true, false);
      this.lookAtTarget.setFromMatrixPosition(this.player.head.matrixWorld);
      this.robotPosition.setFromMatrixPosition(robot.matrixWorld);
      this.lookAtTarget.y = this.robotPosition.y;
      robot.lookAt(this.lookAtTarget);
    });
  }
}
