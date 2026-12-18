/**
 * Reads both hands (or controllers) once per frame: joint spheres with
 * velocities (colliders), pinch state with hysteresis, and a smoothed pinch
 * velocity for throwing. All positions are world metres.
 *
 * WebXR joint order: 0 wrist, 1–4 thumb, 5–9 index, 10–14 middle,
 * 15–19 ring, 20–24 pinky (metacarpal … tip).
 */
import type { Object3D } from '@iwsdk/core';
import { Quaternion, Vector3 } from '@iwsdk/core';
/** A moving sphere (world metres, m/s). */
export interface Collider { x: number; y: number; z: number; r: number; vx: number; vy: number; vz: number }

const PINCH_ON_M = 0.022;
const PINCH_OFF_M = 0.04;
/** Fist: at least 3 fingertips this close to the palm centre (hysteresis). */
const FIST_ON_M = 0.055;
const FIST_OFF_M = 0.07;
export const N_SPHERES = 26; // 25 joints + palm

/** Sphere radius per joint (m), a little fatter than flesh so beads feel it. */
const JOINT_R = [
  0.032,
  0.024, 0.016, 0.013, 0.011,
  0.024, 0.016, 0.013, 0.012, 0.011,
  0.024, 0.016, 0.013, 0.012, 0.011,
  0.024, 0.016, 0.013, 0.012, 0.011,
  0.022, 0.015, 0.012, 0.011, 0.010,
];

export interface HandAdapterLike {
  jointTransforms?: Float32Array | null;
}

export class HandState {
  tracked = false;
  isController = false;
  pinching = false;
  /** Rising/falling edges, valid for this frame only. */
  pinchStart = false;
  pinchEnd = false;
  /** Closed fist (or controller squeeze): grabs the whole system. */
  fist = false;
  readonly palm = new Float64Array(3);
  readonly pinch = new Float64Array(3);
  readonly pinchVel = new Float64Array(3);
  /** Thumb–index tip distance (m); Infinity for controllers / untracked. */
  gap = Infinity;
  /** World orientation of the grip (hand or controller). */
  readonly quat = new Quaternion();
  /** World-space sphere centres (x,y,z,r) and velocities. */
  readonly spheres = new Float32Array(N_SPHERES * 4);
  readonly prev = new Float32Array(N_SPHERES * 3);
  readonly vel = new Float32Array(N_SPHERES * 3);
  count = 0;
  hadPrev = false;
  readonly prevPinch = new Float64Array(3);
  readonly centre = new Float64Array(3);
  boundR = 0;

  /** Whether this hand's bones currently push beads. */
  collidersOn = true;
}

export class HandTracker {
  readonly hands: [HandState, HandState] = [new HandState(), new HandState()];
  private readonly v = new Vector3();
  private readonly pool: Collider[] = Array.from({ length: 2 * N_SPHERES }, () => ({ x: 0, y: 0, z: 0, r: 0, vx: 0, vy: 0, vz: 0 }));

  update(
    dt: number,
    sides: readonly ['left', 'right'],
    grips: Record<'left' | 'right', Object3D>,
    getAdapter: (side: 'left' | 'right') => HandAdapterLike | null,
    getPad: (side: 'left' | 'right') => { trigger: boolean; squeeze: boolean } | null,
  ): void {
    for (let k = 0; k < 2; k++) {
      const side = sides[k];
      const h = this.hands[k];
      const wasPinching = h.pinching;
      const grip = grips[side];
      grip.getWorldQuaternion(h.quat);
      const adapter = getAdapter(side);
      const jt = adapter?.jointTransforms;
      h.count = 0;
      if (jt && jt.length >= 25 * 16) {
        grip.updateMatrixWorld();
        const m = grip.matrixWorld;
        for (let j = 0; j < 25; j++) {
          this.v.set(jt[j * 16 + 12], jt[j * 16 + 13], jt[j * 16 + 14]).applyMatrix4(m);
          h.spheres[j * 4] = this.v.x; h.spheres[j * 4 + 1] = this.v.y; h.spheres[j * 4 + 2] = this.v.z; h.spheres[j * 4 + 3] = JOINT_R[j];
        }
        // Palm: between wrist and middle metacarpal… pushed a bit towards the knuckles.
        const s = h.spheres;
        s[100] = s[0] * 0.4 + s[11 * 4] * 0.6; s[101] = s[1] * 0.4 + s[11 * 4 + 1] * 0.6; s[102] = s[2] * 0.4 + s[11 * 4 + 2] * 0.6; s[103] = 0.038;
        h.count = N_SPHERES;
        h.tracked = true;
        h.isController = false;
        let curled = 0;
        const fistR = h.fist ? FIST_OFF_M : FIST_ON_M;
        for (const tip of [9, 14, 19, 24]) {
          if (Math.hypot(s[tip * 4] - s[100], s[tip * 4 + 1] - s[101], s[tip * 4 + 2] - s[102]) < fistR) curled++;
        }
        h.fist = curled >= 3;
        h.palm[0] = s[100]; h.palm[1] = s[101]; h.palm[2] = s[102];
        const gap = Math.hypot(s[16] - s[36], s[17] - s[37], s[18] - s[38]);
        h.gap = gap;
        h.pinching = !h.fist && gap > 0 && (h.pinching ? gap < PINCH_OFF_M : gap < PINCH_ON_M);
        h.pinch[0] = (s[16] + s[36]) / 2; h.pinch[1] = (s[17] + s[37]) / 2; h.pinch[2] = (s[18] + s[38]) / 2;
      } else {
        const pad = getPad(side);
        if (pad) {
          grip.getWorldPosition(this.v);
          h.spheres[0] = this.v.x; h.spheres[1] = this.v.y; h.spheres[2] = this.v.z; h.spheres[3] = 0.045;
          h.count = 1;
          h.tracked = true;
          h.isController = true;
          h.gap = Infinity;
          h.fist = pad.squeeze;
          h.pinching = pad.trigger && !pad.squeeze;
          h.pinch[0] = this.v.x; h.pinch[1] = this.v.y; h.pinch[2] = this.v.z;
          h.palm[0] = this.v.x; h.palm[1] = this.v.y; h.palm[2] = this.v.z;
        } else {
          h.tracked = false;
          h.pinching = false;
          h.fist = false;
        }
      }

      // Velocities (per sphere and smoothed pinch).
      const inv = dt > 1e-4 ? 1 / dt : 0;
      if (h.tracked && h.hadPrev) {
        for (let j = 0; j < h.count; j++) {
          for (let a = 0; a < 3; a++) {
            const vv = (h.spheres[j * 4 + a] - h.prev[j * 3 + a]) * inv;
            h.vel[j * 3 + a] = Math.max(-4, Math.min(4, vv));
          }
        }
        for (let a = 0; a < 3; a++) {
          const vv = (h.pinch[a] - h.prevPinch[a]) * inv;
          h.pinchVel[a] = h.pinchVel[a] * 0.6 + Math.max(-5, Math.min(5, vv)) * 0.4;
        }
      } else {
        h.vel.fill(0);
        h.pinchVel.fill(0);
      }
      for (let j = 0; j < h.count; j++) for (let a = 0; a < 3; a++) h.prev[j * 3 + a] = h.spheres[j * 4 + a];
      h.prevPinch.set(h.pinch);
      h.hadPrev = h.tracked;

      // Bounding sphere for the kernel's early-out.
      if (h.count > 0) {
        let cx = 0, cy = 0, cz = 0;
        for (let j = 0; j < h.count; j++) { cx += h.spheres[j * 4]; cy += h.spheres[j * 4 + 1]; cz += h.spheres[j * 4 + 2]; }
        cx /= h.count; cy /= h.count; cz /= h.count;
        let r = 0;
        for (let j = 0; j < h.count; j++) {
          r = Math.max(r, Math.hypot(h.spheres[j * 4] - cx, h.spheres[j * 4 + 1] - cy, h.spheres[j * 4 + 2] - cz) + h.spheres[j * 4 + 3]);
        }
        h.centre[0] = cx; h.centre[1] = cy; h.centre[2] = cz;
        h.boundR = r + 0.06; // margin for in-frame motion
      }

      h.pinchStart = h.pinching && !wasPinching;
      h.pinchEnd = !h.pinching && wasPinching;
    }
  }

  /** Colliders of both hands as plain objects for the CPU body solver. */
  colliders(out: Collider[]): void {
    out.length = 0;
    for (const h of this.hands) {
      if (!h.tracked || !h.collidersOn) continue;
      for (let j = 0; j < h.count; j++) {
        const c = this.pool[out.length];
        c.x = h.spheres[j * 4]; c.y = h.spheres[j * 4 + 1]; c.z = h.spheres[j * 4 + 2]; c.r = h.spheres[j * 4 + 3];
        c.vx = h.vel[j * 3]; c.vy = h.vel[j * 3 + 1]; c.vz = h.vel[j * 3 + 2];
        out.push(c);
      }
    }
  }
}
