/**
 * Shared layout of the per-frame uniform block, used by both the WebGPU and
 * the CPU dust engines. Everything is packed as vec4 (16 B) for WGSL.
 *
 * Units: metres, seconds. "GM" values are in m³/s² (gravitational parameter).
 */

export const MAX_SOURCES = 20;
export const MAX_COLLIDERS = 64;
export const MAX_PLANES = 16;
export const MAX_WAVES = 4;

/**
 * Packing box for the 16-bit render positions, in the system's local frame
 * (the system centre is the local origin; the whole frame is placed in the
 * room by a transform, see GravitySystem).
 */
export const BOUNDS_MIN = [-4, -4, -4] as const;
export const BOUNDS_SIZE = [8, 8, 8] as const;

/**
 * Dark-matter halo around the scene centre: an isothermal sphere with a core,
 * a = −v0² r/(r² + rc²). Flat rotation curve v0 far out; keeps flung dust bound.
 */
export const HALO_V0 = 0.07;
export const HALO_RC = 0.25;

// Header: 4 vec4 = 16 floats.
//   [0] n, sub, nSrc, nCol      (u32)
//   [1] nPlane, nWave, frame, 0 (u32)
//   [2] dt, drag, vmax, restitution
//   [3] heatDecay, hand0Radius, hand1Radius, 0
//   [4] hand0 bound centre xyz, colliders in hand0 (w, as f32)
//   [5] hand1 bound centre xyz, 0
//   [6] home centre xyz (respawn), home radius
//   [7] halo v0², tether radius, tether stiffness, 0
export const H_VEC4 = 8;
// Source: 4 vec4 — pos(w=GM), vel(w=soft), extra(x=horizon, y=capture rate, z=capture radius, w=0), axis(xyz, w=jet speed)
export const SRC_VEC4 = 4;
// Plane: 3 vec4 — c(w=halfU), n(w=halfV), u(w=0)
export const PLANE_VEC4 = 3;

export const OFF_SRC = H_VEC4 * 4;
export const OFF_COL = OFF_SRC + MAX_SOURCES * SRC_VEC4 * 4;
export const OFF_COLVEL = OFF_COL + MAX_COLLIDERS * 4;
export const OFF_PLANE = OFF_COLVEL + MAX_COLLIDERS * 4;
export const OFF_WAVE = OFF_PLANE + MAX_PLANES * PLANE_VEC4 * 4;
export const OFF_WAVEP = OFF_WAVE + MAX_WAVES * 4;
export const UNIFORM_FLOATS = OFF_WAVEP + MAX_WAVES * 4;

/** CPU-side view of one frame's inputs; GravitySystem fills it, engines read it. */
export class FrameInputs {
  readonly f = new Float32Array(UNIFORM_FLOATS);
  readonly u = new Uint32Array(this.f.buffer);
  nSrc = 0;
  nCol = 0;
  nPlane = 0;
  nWave = 0;
  hand0Count = 0;

  begin(): void {
    this.nSrc = this.nCol = this.nPlane = this.nWave = 0;
    this.hand0Count = 0;
  }

  addSource(
    x: number, y: number, z: number, gm: number,
    vx: number, vy: number, vz: number, soft: number,
    horizon: number, captureRate: number, captureR: number,
    ax: number, ay: number, az: number, jetSpeed: number,
  ): void {
    if (this.nSrc >= MAX_SOURCES) return;
    const o = OFF_SRC + this.nSrc * SRC_VEC4 * 4;
    const f = this.f;
    f[o] = x; f[o + 1] = y; f[o + 2] = z; f[o + 3] = gm;
    f[o + 4] = vx; f[o + 5] = vy; f[o + 6] = vz; f[o + 7] = soft;
    f[o + 8] = horizon; f[o + 9] = captureRate; f[o + 10] = captureR; f[o + 11] = 0;
    f[o + 12] = ax; f[o + 13] = ay; f[o + 14] = az; f[o + 15] = jetSpeed;
    this.nSrc++;
  }

  addCollider(x: number, y: number, z: number, r: number, vx: number, vy: number, vz: number): void {
    if (this.nCol >= MAX_COLLIDERS) return;
    let o = OFF_COL + this.nCol * 4;
    this.f[o] = x; this.f[o + 1] = y; this.f[o + 2] = z; this.f[o + 3] = r;
    o = OFF_COLVEL + this.nCol * 4;
    this.f[o] = vx; this.f[o + 1] = vy; this.f[o + 2] = vz; this.f[o + 3] = 0;
    this.nCol++;
  }

  addPlane(
    cx: number, cy: number, cz: number, nx: number, ny: number, nz: number,
    ux: number, uy: number, uz: number, halfU: number, halfV: number,
  ): void {
    if (this.nPlane >= MAX_PLANES) return;
    const o = OFF_PLANE + this.nPlane * PLANE_VEC4 * 4;
    const f = this.f;
    f[o] = cx; f[o + 1] = cy; f[o + 2] = cz; f[o + 3] = halfU;
    f[o + 4] = nx; f[o + 5] = ny; f[o + 6] = nz; f[o + 7] = halfV;
    f[o + 8] = ux; f[o + 9] = uy; f[o + 10] = uz; f[o + 11] = 0;
    this.nPlane++;
  }

  /** A gravitational-wave shell: centre, age (s), amplitude, speed, width. */
  addWave(x: number, y: number, z: number, age: number, amp: number, speed: number, width: number): void {
    if (this.nWave >= MAX_WAVES) return;
    let o = OFF_WAVE + this.nWave * 4;
    this.f[o] = x; this.f[o + 1] = y; this.f[o + 2] = z; this.f[o + 3] = age;
    o = OFF_WAVEP + this.nWave * 4;
    this.f[o] = amp; this.f[o + 1] = speed; this.f[o + 2] = width; this.f[o + 3] = 0;
    this.nWave++;
  }

  /** Hand bounding spheres let the kernel skip all finger tests for far dust. */
  setHandBounds(hand: 0 | 1, x: number, y: number, z: number, r: number, count: number): void {
    const o = (4 + hand) * 4;
    this.f[o] = x; this.f[o + 1] = y; this.f[o + 2] = z; this.f[o + 3] = hand === 0 ? count : 0;
    this.f[12 + 1 + hand] = r;
  }

  setHome(x: number, y: number, z: number, r: number): void {
    this.f[24] = x; this.f[25] = y; this.f[26] = z; this.f[27] = r;
  }

  /** Confinement: isothermal halo (v0²) and a soft spring beyond tetherR. */
  setField(haloV2: number, tetherR: number, tetherK: number): void {
    this.f[28] = haloV2; this.f[29] = tetherR; this.f[30] = tetherK; this.f[31] = 0;
  }

  drag = 0.004;

  finish(n: number, sub: number, frame: number, dt: number): void {
    const u = this.u;
    const f = this.f;
    u[0] = n; u[1] = sub; u[2] = this.nSrc; u[3] = this.nCol;
    u[4] = this.nPlane; u[5] = this.nWave; u[6] = frame; u[7] = 0;
    f[8] = dt; f[9] = this.drag; f[10] = 2.5; f[11] = 0.55;
    f[12] = 1.4; f[15] = 0;
  }
}
