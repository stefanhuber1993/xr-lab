/**
 * The "sky frame": one Group all worlds live in. Captured from the head pose
 * at the start press: origin = eyes, local +Y = gaze direction (the ceiling
 * when lying on your back), local -Z = top of the head. Worlds author "above
 * me" as +Y. Seated, the same code puts the content in front of you.
 */
import { Group, Matrix4, Quaternion, Vector3 } from '@iwsdk/core';

// Columns: local X = -headX, local Y = -headZ (gaze), local Z = -headY.
const REL = new Quaternion().setFromRotationMatrix(
  new Matrix4().set(
    -1, 0, 0, 0,
    0, 0, -1, 0,
    0, -1, 0, 0,
    0, 0, 0, 1,
  ),
);

export class Stage {
  readonly sky = new Group();
  private readonly fromP = new Vector3();
  private readonly fromQ = new Quaternion();
  private readonly toP = new Vector3();
  private readonly toQ = new Quaternion();
  private ease = 1;
  private easeS = 3;
  anchored = false;

  constructor() {
    this.sky.name = 'sky-frame';
  }

  /** Anchor to a head pose; eases over `seconds` (0 = jump). */
  capture(headPos: Vector3, headQuat: Quaternion, seconds: number): void {
    this.toP.copy(headPos);
    this.toQ.copy(headQuat).multiply(REL);
    this.fromP.copy(this.sky.position);
    this.fromQ.copy(this.sky.quaternion);
    this.easeS = seconds;
    this.ease = seconds > 0 && this.anchored ? 0 : 1;
    if (this.ease >= 1) {
      this.sky.position.copy(this.toP);
      this.sky.quaternion.copy(this.toQ);
    }
    this.anchored = true;
  }

  update(dt: number): void {
    if (this.ease >= 1) return;
    this.ease = Math.min(1, this.ease + dt / this.easeS);
    const u = this.ease * this.ease * (3 - 2 * this.ease);
    this.sky.position.lerpVectors(this.fromP, this.toP, u);
    this.sky.quaternion.slerpQuaternions(this.fromQ, this.toQ, u);
  }
}
