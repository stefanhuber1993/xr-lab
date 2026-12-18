/**
 * Room boundaries as finite one-sided rectangles. On a Quest with a room
 * scan, they come from WebXR plane detection (IWSDK's XRPlane entities:
 * floor, walls, ceiling, tables). Otherwise a virtual 4.4 × 2.7 × 4.4 m box.
 *
 * WebXR plane convention: the plane's local +Y is its normal and the
 * boundary polygon lies in local XZ. Normals are flipped to face the viewer,
 * so the side you stand on is the side beads bounce back into.
 */
import type { Object3D } from '@iwsdk/core';
import { Quaternion, Vector3 } from '@iwsdk/core';
/** Finite one-sided rectangle: centre, normal (into the room), in-plane axis u, half extents along u and n×u. */
export interface Plane {
  c: [number, number, number];
  n: [number, number, number];
  u: [number, number, number];
  halfU: number;
  halfV: number;
}

export function virtualBox(cx: number, cz: number, half: number, height: number): Plane[] {
  const H = height / 2;
  return [
    { c: [cx, 0, cz], n: [0, 1, 0], u: [1, 0, 0], halfU: half, halfV: half },
    { c: [cx, height, cz], n: [0, -1, 0], u: [1, 0, 0], halfU: half, halfV: half },
    { c: [cx - half, H, cz], n: [1, 0, 0], u: [0, 0, 1], halfU: half, halfV: H },
    { c: [cx + half, H, cz], n: [-1, 0, 0], u: [0, 0, 1], halfU: half, halfV: H },
    { c: [cx, H, cz - half], n: [0, 0, 1], u: [1, 0, 0], halfU: half, halfV: H },
    { c: [cx, H, cz + half], n: [0, 0, -1], u: [1, 0, 0], halfU: half, halfV: H },
  ];
}

interface XRPlaneLike {
  polygon: ReadonlyArray<{ x: number; y: number; z: number }>;
  orientation?: string;
  semanticLabel?: string;
}

const q = new Quaternion();
const p = new Vector3();
const ax = new Vector3();
const ay = new Vector3();
const az = new Vector3();

/** Convert one detected plane (its Object3D pose + polygon) to a Plane, normal towards `eye`. */
export function planeFromXR(obj: Object3D, plane: XRPlaneLike, eye: Vector3): Plane | null {
  const poly = plane.polygon;
  if (!poly || poly.length < 3) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const pt of poly) {
    minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x);
    minZ = Math.min(minZ, pt.z); maxZ = Math.max(maxZ, pt.z);
  }
  obj.updateMatrixWorld();
  obj.matrixWorld.decompose(p, q, ax);
  ax.set(1, 0, 0).applyQuaternion(q);
  ay.set(0, 1, 0).applyQuaternion(q);
  az.set(0, 0, 1).applyQuaternion(q);
  const lx = (minX + maxX) / 2, lz = (minZ + maxZ) / 2;
  const c = p.clone().addScaledVector(ax, lx).addScaledVector(az, lz);
  const toEye = eye.clone().sub(c);
  const sgn = toEye.dot(ay) < 0 ? -1 : 1;
  return {
    c: [c.x, c.y, c.z],
    n: [ay.x * sgn, ay.y * sgn, ay.z * sgn],
    u: [ax.x, ax.y, ax.z],
    // |rel·w| with w = n × u is the extent along local ±Z either way.
    halfU: (maxX - minX) / 2,
    halfV: (maxZ - minZ) / 2,
  };
}
