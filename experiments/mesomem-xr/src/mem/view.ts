/**
 * Bead rendering: one InstancedMesh of spheres. Each instance's local +y is the
 * director, and the fragment shader paints it from the object-space normal:
 * blue body, yellow equator band, white cap on the +director pole (the colour
 * scheme of lammps-live).
 *
 * The frame group maps sim σ-units to the room: world = origin + Ry(yaw)·σ_m·local.
 */
import {
  Color,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  BoxGeometry,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  BackSide,
  SphereGeometry,
  Quaternion,
  ShaderMaterial,
  Vector3,
} from '@iwsdk/core';

/*
 * Shading replicates lammps-live's GL renderer (ui/gl3d.py + render_style.py
 * DEFAULT_STYLE, theme.py bead colours), per bead:
 *   albedo  blue poles (122,165,217) / yellow equator (247,225,122), band
 *           |cos lat| < 0.30 with 0.07 soft edge; white dot where cos lat > 0.954
 *   light   alb·(sky·ao + sun·diff·0.95) + Blinn spec (32, 0.20) + fresnel mix
 *           (0.55,0.70,0.95)·0.75; curvature AO pow 5.83; half-strength ACES
 *           (exposure 1.1, mix 0.25), gamma 2.2
 *   sun     world-fixed in the membrane frame, (0.45, −0.5, 0.75), +z = normal
 * The repo's screen-space passes (SSAO, contact shadows, depth-edge outline) do
 * not exist in a forward XR pass; the outline is approximated by a dark ring
 * over the outer 10 % of the projected radius.
 */
const VERT = /* glsl */ `
attribute float aTint;
varying vec3 vObjN;
varying vec3 vWorldN;
varying vec3 vWorldPos;
varying float vTint;
void main() {
  vObjN = normal;
  vTint = aTint;
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FRAG = /* glsl */ `
uniform vec3 uPole;
uniform vec3 uEquator;
uniform vec3 uWhite;
uniform vec3 uSun;
uniform vec3 uFog;
uniform vec3 uFogColor;
varying vec3 vObjN;
varying vec3 vWorldN;
varying vec3 vWorldPos;
varying float vTint;

const float BAND_HALF = 0.30;
const float BAND_SOFT = 0.07;
const float WHITE_MIN = 0.954;
const float WHITE_SOFT = 0.03;
const vec3 SUN_COLOR = vec3(1.0, 0.96, 0.88);
const float SUN_GAIN = 0.95;
const vec3 SKY = vec3(0.30, 0.38, 0.52);
const float SPEC_POWER = 32.0;
const float SPEC_GAIN = 0.20;
const vec3 FRESNEL_COLOR = vec3(0.55, 0.70, 0.95);
const float FRESNEL_GAIN = 0.75;
const float AO_STRENGTH = 5.83;
const float OUTLINE_EDGE = 0.90;
const vec3 OUTLINE_COLOR = vec3(0.01, 0.015, 0.02);
const float EXPOSURE = 1.1;
const float TONEMAP_MIX = 0.25;

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  float s = normalize(vObjN).y;              // signed cos-latitude (+ = +n pole)
  float cosl = abs(s);
  float tt = clamp((cosl - (BAND_HALF - BAND_SOFT)) / (2.0 * BAND_SOFT), 0.0, 1.0);
  vec3 alb = mix(uEquator, uPole, tt);
  alb = mix(alb, uWhite, smoothstep(WHITE_MIN - WHITE_SOFT, WHITE_MIN + WHITE_SOFT, s));

  vec3 N = normalize(vWorldN);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSun);
  float nv = max(dot(N, V), 0.0);
  // curvature AO (the repo's SSAO term is 1 for an isolated bead)
  float ao = 0.55 + 0.45 * smoothstep(0.0, 0.55, nv);
  ao = pow(ao, AO_STRENGTH);
  float diff = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), SPEC_POWER);
  float fres = pow(1.0 - nv, 5.0);
  vec3 col = alb * (SKY * ao + SUN_COLOR * diff * SUN_GAIN);
  col += vec3(1.0) * spec * SPEC_GAIN;
  col = mix(col, FRESNEL_COLOR, fres * FRESNEL_GAIN * ao);
  // outline: projected radius fraction r/R = sqrt(1 - nv²) > 0.90
  float rr = sqrt(max(1.0 - nv * nv, 0.0));
  float aa = fwidth(rr) * 1.5;
  col = mix(col, OUTLINE_COLOR, smoothstep(OUTLINE_EDGE - aa, OUTLINE_EDGE + aa, rr));
  // grabbed / touched: a warm rim inside the outline
  col += vTint * (0.25 + 0.75 * smoothstep(0.6, 0.88, rr)) * vec3(0.35, 0.28, 0.08) * (1.0 - smoothstep(OUTLINE_EDGE - aa, OUTLINE_EDGE + aa, rr));
  col = mix(col, aces(col * EXPOSURE), TONEMAP_MIX);
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
  if (uFog.z > 0.5) {
    float dist = length(cameraPosition - vWorldPos);
    col = mix(col, uFogColor, smoothstep(uFog.x, uFog.y, dist));
  }
  gl_FragColor = vec4(col, 1.0);
}`;

/** Display-space 0..255 colour → linear light (gamma 2.2), as the repo's to_linear. */
function lin(r: number, g: number, b: number): Color {
  return new Color(Math.pow(r / 255, 2.2), Math.pow(g / 255, 2.2), Math.pow(b / 255, 2.2));
}

/** Sun direction in the membrane frame (toward the light). */
const SUN_LOCAL = new Vector3(0.45, -0.5, 0.75).normalize();

/** One instanced sphere layer (own geometry, so its per-instance tint attribute is its own). */
class Layer {
  mesh: InstancedMesh | null = null;
  tint: InstancedBufferAttribute | null = null;
  geometry: IcosahedronGeometry;
  capacity = 0;
  constructor(private readonly parent: Group, private readonly material: ShaderMaterial, public detail: number, private readonly name: string) {
    this.geometry = new IcosahedronGeometry(1, detail);
  }
  setDetail(d: number): void {
    if (d === this.detail) return;
    this.detail = d;
    this.drop();
    this.geometry.dispose();
    this.geometry = new IcosahedronGeometry(1, d);
  }
  private drop(): void {
    if (this.mesh) {
      this.parent.remove(this.mesh);
      this.mesh.dispose();
      this.mesh = null;
      this.capacity = 0;
    }
  }
  ensure(count: number): InstancedMesh {
    if (!this.mesh || count > this.capacity) {
      this.drop();
      this.capacity = Math.max(count, 8);
      const mesh = new InstancedMesh(this.geometry, this.material, this.capacity);
      mesh.name = this.name;
      mesh.frustumCulled = false;
      this.tint = new InstancedBufferAttribute(new Float32Array(this.capacity), 1);
      this.geometry.setAttribute('aTint', this.tint);
      this.mesh = mesh;
      this.parent.add(mesh);
    }
    return this.mesh;
  }
}

export class BeadView {
  readonly frame = new Group();
  /** Opaque backdrop for the "VR" sheet scene (hides passthrough). World space, not in `frame`. */
  readonly dome: Mesh;
  /** Faint edges of the Assembly box (world space). */
  readonly cage = new LineSegments(
    new EdgesGeometry(new BoxGeometry(1, 1, 1)),
    new LineBasicMaterial({ color: 0x9ab4e0, transparent: true, opacity: 0.35 }),
  );
  private readonly material: ShaderMaterial;
  private readonly near: Layer;
  private readonly far: Layer;
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly up = new Vector3(0, 1, 0);
  private readonly d = new Vector3();
  private readonly p = new Vector3();
  private readonly s = new Vector3();

  constructor() {
    this.frame.name = 'membrane-frame';
    this.material = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uPole: { value: lin(122, 165, 217) },
        uEquator: { value: lin(247, 225, 122) },
        uWhite: { value: lin(245, 246, 250) },
        uSun: { value: SUN_LOCAL.clone() },
        uFog: { value: new Vector3(0, 1, 0) },
        uFogColor: { value: new Color(0.07, 0.07, 0.094) },
      },
    });
    this.near = new Layer(this.frame, this.material, 4, 'beads');
    this.far = new Layer(this.frame, this.material, 1, 'bead-images');
    this.dome = new Mesh(
      new SphereGeometry(80, 32, 16),
      new ShaderMaterial({
        side: BackSide,
        depthWrite: false,
        vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `varying vec3 vP; void main(){ float h = normalize(vP).y;
          vec3 top = vec3(0.07,0.07,0.094); vec3 bot = vec3(0.13,0.14,0.19);
          gl_FragColor = vec4(mix(bot, top, smoothstep(-0.4, 0.5, h)), 1.0); }`,
      }),
    );
    this.dome.name = 'vr-dome';
    this.dome.renderOrder = -10;
    this.dome.frustumCulled = false;
    this.dome.visible = false;
    this.cage.name = 'assembly-cage';
    this.cage.visible = false;
  }

  /** Show the box [x0,x1]×[y0,y1]×[z0,z1] (world m); a zero-size box hides it. */
  setCage(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    const on = x1 > x0;
    this.cage.visible = on;
    if (!on) return;
    this.cage.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    this.cage.scale.set(x1 - x0, y1 - y0, z1 - z0);
  }

  /** Sphere tessellation of the main copy (images always use the coarse one). */
  setDetail(d: number): void {
    this.near.setDetail(d);
  }

  /** Distance fog towards the backdrop colour (metres); near ≥ far switches it off. */
  setFog(on: boolean, near = 2, far = 9): void {
    (this.material.uniforms.uFog.value as Vector3).set(near, far, on ? 1 : 0);
  }

  /**
   * Write instances from sim arrays. `images` lists σ-unit offsets; the first
   * must be [0,0,0] (the real cell, drawn fine), the rest are periodic copies.
   */
  update(n: number, pos: Float64Array, dir: Float64Array, radius: number, tint: Float32Array, images: Float32Array = ZERO): void {
    (this.material.uniforms.uSun.value as Vector3).copy(SUN_LOCAL).applyQuaternion(this.frame.quaternion);
    const nImg = images.length / 3;
    const near = this.near.ensure(n);
    const far = nImg > 1 ? this.far.ensure(n * (nImg - 1)) : null;
    const tn = this.near.tint!.array as Float32Array;
    const tf = far ? (this.far.tint!.array as Float32Array) : null;
    this.s.setScalar(radius);
    let k = 0;
    for (let i = 0; i < n; i++) {
      this.d.set(dir[3 * i], dir[3 * i + 1], dir[3 * i + 2]);
      this.q.setFromUnitVectors(this.up, this.d);
      this.p.set(pos[3 * i] + images[0], pos[3 * i + 1] + images[1], pos[3 * i + 2] + images[2]);
      this.m.compose(this.p, this.q, this.s);
      near.setMatrixAt(i, this.m);
      tn[i] = tint[i];
      if (far && tf) {
        for (let im = 1; im < nImg; im++, k++) {
          this.p.set(pos[3 * i] + images[3 * im], pos[3 * i + 1] + images[3 * im + 1], pos[3 * i + 2] + images[3 * im + 2]);
          this.m.compose(this.p, this.q, this.s);
          far.setMatrixAt(k, this.m);
          tf[k] = tint[i];
        }
      }
    }
    near.count = n;
    near.instanceMatrix.needsUpdate = true;
    this.near.tint!.needsUpdate = true;
    if (far) {
      far.count = k;
      far.visible = true;
      far.instanceMatrix.needsUpdate = true;
      this.far.tint!.needsUpdate = true;
    } else if (this.far.mesh) this.far.mesh.visible = false;
  }
}

const ZERO = new Float32Array(3);
