/** Pinch point and pointing ray per side, for bare hands and for controllers. */
import { Matrix4, Vector3 } from '@iwsdk/core';

export interface Hand { tracked: boolean; isHand: boolean; pinch: boolean; start: boolean; p: Vector3; ray: Vector3; o: Vector3 }
const make = (): Hand => ({ tracked: false, isHand: false, pinch: false, start: false, p: new Vector3(), ray: new Vector3(0, 0, -1), o: new Vector3() });

export class Hands {
  readonly list = [make(), make()];
  private gapOn = [false, false];
  private tmp = new Vector3();

  update(frame: XRFrame | null | undefined, ref: XRReferenceSpace | null | undefined, session: XRSession | null | undefined, rig: Matrix4): void {
    for (const h of this.list) { h.tracked = false; h.start = false; }
    if (frame && ref && session) {
      for (const src of session.inputSources) {
        const k = src.handedness === 'left' ? 0 : src.handedness === 'right' ? 1 : -1;
        if (k < 0) continue;
        const h = this.list[k], was = h.pinch;
        let on = false;
        if (src.hand && frame.getJointPose) {
          const i = src.hand.get('index-finger-tip'), t = src.hand.get('thumb-tip');
          const a = i && frame.getJointPose(i, ref), b = t && frame.getJointPose(t, ref);
          if (!a || !b) continue;
          const p = a.transform.position, q = b.transform.position;
          h.p.set((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
          const gap = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
          this.gapOn[k] = on = gap < (this.gapOn[k] ? 0.035 : 0.02); // hysteresis
          h.isHand = true;
        } else if (src.gripSpace) {
          const g = frame.getPose(src.gripSpace, ref);
          if (!g) continue;
          const p = g.transform.position;
          h.p.set(p.x, p.y, p.z);
          on = (src.gamepad?.buttons[0]?.value ?? 0) > 0.5 || (src.gamepad?.buttons[1]?.value ?? 0) > 0.5;
          h.isHand = false;
        } else continue;
        const r = frame.getPose(src.targetRaySpace, ref);
        if (r) {
          const o = r.transform.position, q = r.transform.orientation;
          h.o.set(o.x, o.y, o.z).applyMatrix4(rig);
          h.ray.set(-2 * (q.x * q.z + q.w * q.y), -2 * (q.y * q.z - q.w * q.x), -(1 - 2 * (q.x * q.x + q.y * q.y))).transformDirection(rig);
        }
        h.p.applyMatrix4(rig);
        h.tracked = true;
        h.pinch = on;
        h.start = on && !was;
      }
    }
    for (const h of this.list) if (!h.tracked) h.pinch = false;
  }

  /** Can this hand take hold of a point: close by, or pointing at it from afar? */
  reaches(h: Hand, at: Vector3, near = 0.13): boolean {
    if (h.p.distanceTo(at) < near) return true;
    this.tmp.subVectors(at, h.o);
    const d = this.tmp.length();
    return d > 0.2 && this.tmp.dot(h.ray) / d > 0.978;
  }
}
