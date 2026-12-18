/**
 * Fractal Forest renderer: "enchanted night forest under an aurora".
 * Growth logic lives in growth.ts (pure TS). Four draw calls:
 *  - branches: tapered 6-sided segments (instanced), seasonal colours
 *  - sprites: growth sparks, blossoms/leaves/frost, dissolving motes (rise in spring, fall in autumn/winter)
 *  - sky: one horizontal plane high above with aurora curtains, faint stars and a shooting star
 *  - fireflies: ~40 points that follow the free controller's ray (pinch gathers them)
 * Seasons run over the world's 4 minutes: spring -> summer -> autumn -> winter.
 * Fast layer: controller flicks = wind gusts bending the canopy; belly jitter = a shimmer ripple up the trees.
 */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CylinderGeometry, DoubleSide, DynamicDrawUsage,
  InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, Points, ShaderMaterial, Vector2, Vector3, Vector4,
} from '@iwsdk/core';
import type { AudioMapping } from '../../audio/types.js';
import type { BreathFrame } from '../../breath/types.js';
import type { ControllerState, HandsState, World, WorldContext, WorldStats } from '../world.js';
import mapping from '../../audio/mappings/forest.json';
import { CAP, ForestSim, N_SEG, P, ROOT_Y, SLOTS } from './growth.js';

/** Seconds per season; winter is fully in at 3 * SEASON_LEN. */
const SEASON_LEN = 72;
const N_FLY = 40;
const SKY_Y = 15;

const UNIFORMS = /* glsl */ `
  uniform vec4 uTree[${SLOTS}]; // age, bloom, dissolveT0, maxDepth
  uniform float uTime, uSway, uVis, uSeason, uJitter, uVel;
  uniform vec3 uWind;   // gust, xz used
  uniform vec2 uRipple; // t0, strength
  uniform float uBreath; // eased breath level, zero lag: the canopy opens/closes with it
  uniform vec4 uAxis[${SLOTS}]; // tree root x, z and trunk slope dx/dy, dz/dy
  uniform float uExh0, uPetalLife, uPetalAmt;
`;

const COMMON = /* glsl */ `
  ${UNIFORMS}
  attribute vec3 aVec;
  attribute vec4 aInfo; // depth, birthAge, durAge, slot
  attribute vec4 aRad;  // r0, r1, rand, terminal
  // Smooth displacement field, a function of position only: joints stay joined.
  vec3 sway(vec3 p) {
    float h = max(p.y - (${ROOT_Y.toFixed(2)}), 0.0);
    float w = h * h * 0.006;
    vec3 calm = uSway * vec3(
      sin(uTime * 0.37 + p.y * 0.45 + p.z * 0.30) * 0.6 + sin(uTime * 0.21 + p.x * 0.50) * 0.4,
      0.0,
      sin(uTime * 0.29 + p.x * 0.35 + p.y * 0.25) * 0.6 + sin(uTime * 0.17 + p.z * 0.55) * 0.4);
    vec3 gust = uWind * (0.8 + 0.2 * sin(uTime * 2.3 + p.y * 0.9 + p.x * 0.4));
    return w * (calm + vec3(gust.x, 0.0, gust.z));
  }
  // Breath field per tree: branches spread out from the trunk axis on inhale (umbrella),
  // fold in on exhale; a function of position, so joints stay joined.
  vec3 breathe(vec3 p, int ti, float lv) {
    vec4 A = uAxis[ti];
    float h = max(p.y - (${ROOT_Y.toFixed(2)}), 0.0);
    vec2 q = p.xz - (A.xy + A.zw * h);
    float w = smoothstep(0.6, 4.5, h);
    float open = mix(-0.14, 0.40, lv);
    return vec3(q.x * open * w, (lv - 0.5) * 0.55 * w, q.y * open * w);
  }
  float segDelay(vec4 T) { return (T.w - aInfo.x) * ${P.dissolveDelayPerDepth.toFixed(2)} + aRad.z * ${P.dissolveJitter.toFixed(2)}; }
  vec3 season4(vec3 a, vec3 b, vec3 c, vec3 d) {
    float s = clamp(uSeason, 0.0, 3.0);
    return s < 1.0 ? mix(a, b, smoothstep(0.0, 1.0, s)) : s < 2.0 ? mix(b, c, smoothstep(1.0, 2.0, s)) : mix(c, d, smoothstep(2.0, 3.0, s));
  }
  // belly shimmer: a band of light travelling up from the roots
  float ripple(float y) {
    float age = uTime - uRipple.x;
    if (age < 0.0 || age > 3.5) return 0.0;
    float front = ${ROOT_Y.toFixed(2)} + age * 2.6;
    return uRipple.y * exp(-abs(y - front) * 1.6) * (1.0 - smoothstep(1.5, 3.5, age));
  }
`;

const BRANCH_VS = /* glsl */ `
  ${COMMON}
  attribute vec3 aStart;
  varying vec3 vCol;
  void main() {
    int ti = int(aInfo.w + 0.5);
    vec4 T = uTree[ti];
    float g = clamp((T.x - aInfo.y) / aInfo.z, 0.0, 1.0);
    float td = uTime - T.z - segDelay(T);
    float alive = 1.0 - smoothstep(0.0, 2.0, td);
    if (g <= 0.0 || alive <= 0.0 || uVis <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    float y = position.y;
    vec3 axis = aStart + aVec * (g * y);
    vec3 dir = normalize(aVec);
    vec3 up = abs(dir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 e1 = normalize(cross(dir, up));
    vec3 e2 = cross(dir, e1);
    float r = mix(aRad.x, aRad.y, y) * (0.35 + 0.65 * smoothstep(0.0, 1.0, g)) * alive;
    vec3 n = e1 * position.x + e2 * position.z;
    vec3 p = axis + sway(axis) + breathe(axis, ti, uBreath) + n * r;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float facing = abs(dot(normalize(normalMatrix * n), normalize(-mv.xyz)));
    float k = aInfo.x / 9.0;
    vec3 trunk = season4(vec3(0.030, 0.060, 0.075), vec3(0.025, 0.060, 0.060), vec3(0.070, 0.045, 0.035), vec3(0.050, 0.060, 0.095));
    vec3 mid = season4(vec3(0.070, 0.160, 0.130), vec3(0.040, 0.170, 0.090), vec3(0.180, 0.100, 0.040), vec3(0.120, 0.150, 0.210));
    vec3 tip = season4(vec3(0.300, 0.300, 0.200), vec3(0.120, 0.340, 0.110), vec3(0.420, 0.220, 0.060), vec3(0.300, 0.360, 0.450));
    vec3 col = mix(trunk, mid, smoothstep(0.0, 0.5, k));
    col = mix(col, tip, smoothstep(0.45, 1.0, k));
    float front = (g < 1.0 ? (0.3 + 0.9 * uBreath) * smoothstep(0.6, 1.0, y) : 0.0);  // the growing tip glows
    float bloomLift = T.y * k * k * 0.35;
    float dis = smoothstep(-1.5, 0.0, td) * alive * 0.8;             // brightens as it lets go
    col *= (0.5 + 0.5 * facing) * (1.0 + front + bloomLift + dis) * (0.5 + 0.9 * uBreath);
    col += vec3(0.25, 0.30, 0.22) * ripple(axis.y);
    vCol = col * uVis;
  }
`;

const FLAT_FS = /* glsl */ `
  varying vec3 vCol;
  void main() { gl_FragColor = vec4(vCol, 1.0); }
`;

const SPRITE_VS = /* glsl */ `
  ${COMMON}
  uniform float uScale;
  varying vec3 vCol;
  void main() {
    int ti = int(aInfo.w + 0.5);
    vec4 T = uTree[ti];
    float g = clamp((T.x - aInfo.y) / aInfo.z, 0.0, 1.0);
    float td = uTime - T.z - segDelay(T);
    float term = aRad.w;
    float rnd = aRad.z;
    float fall = smoothstep(1.4, 2.1, uSeason);   // autumn/winter: motes fall instead of rising
    float snow = smoothstep(2.2, 2.9, uSeason);
    vec3 p; float b; float size; vec3 c;
    if (td > 0.0) {
      vec3 base = position + aVec * (term > 0.5 ? 1.0 : 0.5);
      base += breathe(base, ti, uBreath);
      float s1 = fract(rnd * 17.31) - 0.5, s2 = fract(rnd * 31.77) - 0.5;
      float vy = mix((0.10 + 0.12 * rnd) * td + 0.004 * td * td, -(0.12 + 0.10 * rnd) * td, fall);
      float flutter = mix(0.05, 0.22, fall * (1.0 - snow));  // autumn leaves tumble widely
      p = base + vec3(s1 * 0.10 * td + flutter * sin(td * 0.9 + rnd * 20.0),
                      vy,
                      s2 * 0.10 * td + flutter * cos(td * 0.7 + rnd * 13.0));
      b = smoothstep(0.0, 0.8, td) * (1.0 - smoothstep(${(P.moteLife * 0.45).toFixed(1)}, ${P.moteLife.toFixed(1)}, td)) * (0.35 + 0.4 * term);
      b *= mix(1.0, 0.55 + 0.45 * sin(uTime * 5.0 + rnd * 40.0), snow); // snow twinkles softly
      size = 0.028 + 0.02 * term;
      c = season4(mix(vec3(0.55, 0.85, 0.45), vec3(1.0, 0.75, 0.40), rnd), vec3(0.65, 1.0, 0.35),
                  mix(vec3(1.0, 0.45, 0.12), vec3(0.85, 0.20, 0.08), rnd), vec3(0.75, 0.88, 1.0));
    } else {
      p = position + aVec * g;
      float front = (g > 0.0 && g < 1.0) ? sin(g * 3.14159) : 0.0;
      float blossom = term * T.y * step(0.999, g);
      b = (front * 0.35 + blossom * (0.55 + 0.25 * sin(uTime * 0.8 + rnd * 6.28))) * (0.45 + 0.95 * uBreath);
      size = mix(0.035, 0.075, blossom) * (0.65 + 0.7 * uBreath);
      p += breathe(p, ti, uBreath);
      vec3 bc = season4(mix(vec3(1.0, 0.55, 0.65), vec3(1.0, 0.90, 0.85), rnd), mix(vec3(0.55, 0.95, 0.35), vec3(0.95, 0.85, 0.30), rnd * 0.5),
                        mix(vec3(1.0, 0.50, 0.15), vec3(0.90, 0.25, 0.10), rnd), mix(vec3(0.70, 0.85, 1.0), vec3(1.0), rnd));
      c = blossom > 0.0 ? bc : vec3(0.5, 1.0, 0.55);
    }
    b *= 1.0 + uJitter * 0.8;
    b += ripple(p.y) * 0.5 * step(0.001, g);
    if (b < 0.003 || uVis <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    p += sway(p);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uScale * size / -mv.z;
    vCol = c * b * uVis * 0.6;
  }
`;

const SPRITE_FS = /* glsl */ `
  varying vec3 vCol;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float a = exp(-dot(q, q) * 18.0);
    gl_FragColor = vec4(vCol * a, 1.0);
  }
`;

// Exhale petals: on every exhale, a drift of petals/leaves/snow leaves the outer tips and falls slowly.
const PETAL_VS = /* glsl */ `
  ${COMMON}
  uniform float uScale;
  varying vec3 vCol;
  void main() {
    int ti = int(aInfo.w + 0.5);
    vec4 T = uTree[ti];
    float g = clamp((T.x - aInfo.y) / aInfo.z, 0.0, 1.0);
    float td = uTime - T.z - segDelay(T);
    float rnd = aRad.z, term = aRad.w;
    float te = uTime - uExh0 - rnd * 1.5;
    bool on = aInfo.x >= 5.0 && g >= 0.999 && td < -0.5 && te > 0.0 && rnd < (term > 0.5 ? 0.6 : 0.22);
    float b = on ? smoothstep(0.0, 1.2, te) * (1.0 - smoothstep(uPetalLife * 0.5, uPetalLife, te)) * uPetalAmt : 0.0;
    if (b < 0.003 || uVis <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    vec3 tip = position + aVec;
    tip += breathe(tip, ti, 1.0); // released from the opened canopy
    float fv = 0.16 + 0.14 * fract(rnd * 7.31);
    float spread = min(te, 2.0);
    vec3 p = tip + vec3(0.22 * sin(te * 0.8 + rnd * 30.0) * spread, -fv * te - 0.1 * spread, 0.22 * cos(te * 0.6 + rnd * 17.0) * spread);
    p += sway(p);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uScale * 0.04 / -mv.z;
    vec3 c = season4(mix(vec3(1.0, 0.60, 0.70), vec3(1.0, 0.92, 0.88), rnd), mix(vec3(0.60, 1.0, 0.40), vec3(0.95, 0.90, 0.40), rnd),
                     mix(vec3(1.0, 0.55, 0.15), vec3(0.95, 0.30, 0.10), rnd), vec3(0.80, 0.90, 1.0));
    vCol = c * b * uVis * 0.45;
  }
`;

const SKY_VS = /* glsl */ `
  varying vec2 vXZ;
  void main() {
    vXZ = position.xy; // plane is rotated to horizontal; its own xy are metres across the sky
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FS = /* glsl */ `
  ${UNIFORMS}
  uniform float uAurora;
  uniform vec4 uStar; // x0, z0, angle, t0
  varying vec2 vXZ;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    vec2 p = vXZ;
    float r = length(p);
    float edge = 1.0 - smoothstep(22.0, 38.0, r);
    if (edge <= 0.0 || uVis <= 0.0) discard;
    float t = uTime;
    vec3 col = vec3(0.0);
    // aurora: three wavering curtains with fine vertical rays
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float zc = ((fi - 1.0) * 8.0 * (0.8 + 0.35 * uBreath)) + 4.5 * sin(p.x * 0.07 + t * 0.045 + fi * 2.1) + 2.5 * sin(p.x * 0.15 - t * 0.03 * (fi + 1.0));
      float d = p.y - zc;
      float w = (1.3 + 0.8 * uBreath) * (1.0 + 0.6 * sin(p.x * 0.05 + fi + t * 0.02));
      float band = exp(-d * d / (w * w));
      float rays = 0.55 + 0.45 * sin(p.x * 1.9 + 3.0 * sin(p.x * 0.27 + t * 0.15 + fi) + fi * 5.0);
      float pulse = 0.65 + 0.35 * sin(t * 0.11 + p.x * 0.04 + fi * 1.7);
      vec3 lo = mix(vec3(0.10, 0.85, 0.55), vec3(0.20, 0.55, 1.0), fract(fi * 0.37 + 0.2) * (1.0 - smoothstep(1.5, 3.0, uSeason)));
      vec3 hi = mix(vec3(0.70, 0.20, 0.80), vec3(0.95, 0.35, 0.50), fi * 0.5);
      col += band * rays * pulse * mix(lo, hi, smoothstep(-0.3, 1.8, d / w));
    }
    col *= uAurora * (0.4 + 0.9 * uBreath) * (1.0 + 0.6 * uJitter);
    col += vec3(0.010, 0.020, 0.045) * (0.25 + 1.2 * uBreath); // the whole night sky breathes
    // faint stars
    vec2 cell = floor(p * 0.9);
    float h = hash(cell);
    if (h > 0.9) {
      vec2 sp = (cell + vec2(hash(cell + 7.1), hash(cell + 3.3))) / 0.9;
      float sd = length(p - sp);
      col += vec3(0.75, 0.8, 1.0) * exp(-sd * sd * 120.0) * (0.12 + 0.08 * sin(t * 0.7 + h * 60.0));
    }
    // shooting star: a soft streak, 1.6 s
    float su = (t - uStar.w) / 1.6;
    if (su > 0.0 && su < 1.0) {
      vec2 sdir = vec2(cos(uStar.z), sin(uStar.z));
      vec2 head = uStar.xy + sdir * su * 26.0;
      vec2 rel = p - head;
      float along = dot(rel, sdir);
      float across = dot(rel, vec2(-sdir.y, sdir.x));
      float tail = along < 0.0 ? exp(along / 3.5) : exp(-along * along * 8.0);
      col += vec3(0.9, 0.95, 1.0) * tail * exp(-across * across * 30.0) * sin(su * 3.14159) * 0.7;
    }
    gl_FragColor = vec4(col * edge * uVis * 0.5, 1.0);
  }
`;

const FLY_VS = /* glsl */ `
  ${UNIFORMS}
  uniform float uScale, uGlow;
  attribute float aPhase;
  varying vec3 vCol;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float blink = 0.2 + 0.8 * pow(0.5 + 0.5 * sin(uTime * (0.9 + aPhase) + aPhase * 40.0), 3.0);
    gl_PointSize = uScale * 0.05 / -mv.z;
    vCol = mix(vec3(0.85, 1.0, 0.35), vec3(1.0, 0.8, 0.35), aPhase) * blink * (0.35 + 0.5 * uGlow) * uVis;
  }
`;

export class ForestWorld implements World {
  readonly id = 'forest';
  readonly title = 'Fractal Forest';
  readonly mapping = mapping as unknown as AudioMapping;
  private ctx!: WorldContext;
  private sim!: ForestSim;
  private geos: BufferGeometry[] = [];
  private mats: ShaderMaterial[] = [];
  private objs: (Mesh | Points)[] = [];
  private attrs: (BufferAttribute | InstancedBufferAttribute)[] = [];
  private treeU: Vector4[] = [];
  private U!: Record<string, { value: unknown }>;
  private sway = 0.6;
  private cpuMs = 0;
  private started = false;
  // fast layer
  private readonly wind = new Vector3();
  private readonly windTarget = new Vector3();
  private gustCool = 0;
  private rippleT0 = -100;
  private rippleS = 0;
  private readonly ripple = new Vector2(-100, 0);
  private jitter = 0;
  private starNext = 12;
  private starRnd!: () => number;
  private readonly star = new Vector4(0, 0, 0, -100);
  // fireflies
  private flyPos = new Float32Array(N_FLY * 3);
  private flyVel = new Float32Array(N_FLY * 3);
  private flyPhase = new Float32Array(N_FLY);
  private flyAttr!: BufferAttribute;
  private glow = 0;
  private axisU: Vector4[] = [];
  private lastPhase = '';
  private inhaleMin = 0;
  private prevPinch = 0;

  async init(ctx: WorldContext): Promise<void> {
    this.ctx = ctx;
    this.sim = new ForestSim(ctx.rng, ctx.audio, 4);
    this.sim.capacityScale = Math.max(0.4, ctx.quality);
    this.starRnd = ctx.rng(4711);
    for (let s = 0; s < SLOTS; s++) { this.treeU.push(new Vector4(0, 0, 1e6, 9)); this.axisU.push(new Vector4()); }
    // One set of uniform objects shared by all materials: update once per frame.
    this.U = {
      uTree: { value: this.treeU }, uTime: { value: 0 }, uSway: { value: 0.6 }, uVis: { value: 0 },
      uSeason: { value: 0 }, uJitter: { value: 0 }, uVel: { value: 0 }, uWind: { value: this.wind },
      uRipple: { value: this.ripple }, uScale: { value: 800 }, uAurora: { value: 0.4 },
      uStar: { value: this.star }, uGlow: { value: 0 },
      uBreath: { value: 0.5 }, uAxis: { value: this.axisU }, uExh0: { value: -100 }, uPetalLife: { value: 8 }, uPetalAmt: { value: 0 },
    };
    const s = this.sim;

    // Branches: open 6-sided cylinder, y in [0, 1], radius 1; one instance per segment.
    const cyl = new CylinderGeometry(1, 1, 1, 6, 1, true);
    cyl.translate(0, 0.5, 0);
    const bg = new InstancedBufferGeometry();
    bg.index = cyl.index;
    bg.setAttribute('position', cyl.getAttribute('position'));
    const iStart = new InstancedBufferAttribute(s.aStart, 3);
    const iVec = new InstancedBufferAttribute(s.aVec, 3);
    const iInfo = new InstancedBufferAttribute(s.aInfo, 4);
    const iRad = new InstancedBufferAttribute(s.aRad, 4);
    bg.setAttribute('aStart', iStart); bg.setAttribute('aVec', iVec); bg.setAttribute('aInfo', iInfo); bg.setAttribute('aRad', iRad);
    bg.instanceCount = N_SEG;
    const bm = new ShaderMaterial({ uniforms: this.U, vertexShader: BRANCH_VS, fragmentShader: FLAT_FS });
    const branches = new Mesh(bg, bm);

    // Sprites: one point per segment, same arrays.
    const sg = new BufferGeometry();
    const pPos = new BufferAttribute(s.aStart, 3);
    const pVec = new BufferAttribute(s.aVec, 3);
    const pInfo = new BufferAttribute(s.aInfo, 4);
    const pRad = new BufferAttribute(s.aRad, 4);
    sg.setAttribute('position', pPos); sg.setAttribute('aVec', pVec); sg.setAttribute('aInfo', pInfo); sg.setAttribute('aRad', pRad);
    const add = { transparent: true, depthWrite: false, blending: AdditiveBlending } as const;
    const sm = new ShaderMaterial({ uniforms: this.U, vertexShader: SPRITE_VS, fragmentShader: SPRITE_FS, ...add });
    const sprites = new Points(sg, sm);
    sprites.renderOrder = 2;
    const pm = new ShaderMaterial({ uniforms: this.U, vertexShader: PETAL_VS, fragmentShader: SPRITE_FS, ...add });
    const petals = new Points(sg, pm);
    petals.renderOrder = 2;

    // Sky plane (aurora, stars, shooting star), facing down at the viewer.
    const kg = new PlaneGeometry(80, 80, 1, 1);
    const km = new ShaderMaterial({ uniforms: this.U, vertexShader: SKY_VS, fragmentShader: SKY_FS, side: DoubleSide, ...add });
    const sky = new Mesh(kg, km);
    sky.rotation.x = Math.PI / 2;
    sky.position.y = SKY_Y;
    sky.renderOrder = 1;

    // Fireflies.
    const rnd = ctx.rng(99);
    for (let i = 0; i < N_FLY; i++) {
      const a = rnd() * Math.PI * 2, rr = 1 + rnd() * 2.5;
      this.flyPos[i * 3] = Math.cos(a) * rr; this.flyPos[i * 3 + 1] = 1.5 + rnd() * 3; this.flyPos[i * 3 + 2] = Math.sin(a) * rr;
      this.flyPhase[i] = rnd();
    }
    const fg = new BufferGeometry();
    this.flyAttr = new BufferAttribute(this.flyPos, 3);
    this.flyAttr.setUsage(DynamicDrawUsage);
    fg.setAttribute('position', this.flyAttr);
    fg.setAttribute('aPhase', new BufferAttribute(this.flyPhase, 1));
    const fm = new ShaderMaterial({ uniforms: this.U, vertexShader: FLY_VS, fragmentShader: SPRITE_FS, ...add });
    const flies = new Points(fg, fm);
    flies.renderOrder = 3;

    this.geos = [bg, sg, kg, fg];
    this.mats = [bm, sm, km, fm, pm];
    this.objs = [branches, sky, sprites, petals, flies];
    this.attrs = [iStart, iVec, iInfo, iRad, pPos, pVec, pInfo, pRad];
    for (const a of this.attrs) a.setUsage(DynamicDrawUsage);
    for (const o of this.objs) { o.frustumCulled = false; o.visible = false; ctx.scene.add(o); }
  }

  private pickController(h: HandsState): ControllerState | null {
    if (h.right.present) return h.right;
    if (h.left.present) return h.left;
    return null;
  }

  update(dt: number, t: number, b: BreathFrame, h: HandsState, _simScale: number): void {
    const t0 = performance.now();
    const sim = this.sim;
    const U = this.U;
    if (!this.started) { sim.start(t); this.started = true; }
    sim.update(dt, t, b);

    // Upload only the slots that were re-generated.
    if (sim.dirty) {
      for (const a of this.attrs) {
        a.clearUpdateRanges();
        for (let s = 0; s < SLOTS; s++) if (sim.dirty & (1 << s)) a.addUpdateRange(s * CAP * a.itemSize, CAP * a.itemSize);
        a.needsUpdate = true;
      }
      sim.dirty = 0;
    }
    for (let s = 0; s < SLOTS; s++) {
      const u = this.treeU[s];
      u.x = sim.age[s]; u.y = sim.bloom[s]; u.z = sim.dissolveT0[s]; u.w = sim.treeDepth[s];
      this.axisU[s].set(sim.root[s * 3], sim.root[s * 3 + 2], sim.slope[s * 2], sim.slope[s * 2 + 1]);
    }
    // Zero-lag breath layer: eased level drives the canopy opening, light, aurora.
    const L = smooth(0, 1, b.level);
    U.uBreath.value = L;
    if (b.phase === 'inhale' && this.lastPhase !== 'inhale') this.inhaleMin = b.level;
    if (b.phase === 'exhale' && this.lastPhase !== 'exhale') {
      // each exhale releases a drift of petals; amount ~ how deep the inhale was
      U.uExh0.value = t;
      U.uPetalAmt.value = Math.min(1, 0.4 + 0.9 * Math.max(0, b.level - this.inhaleMin));
      const period = b.rate > 1 ? 60 / b.rate : 10;
      U.uPetalLife.value = Math.min(12, Math.max(4, period * 0.9));
    }
    this.lastPhase = b.phase;

    // Slow layer: sway (more on exhale), seasons, aurora.
    const target = b.phase === 'exhale' ? 1.0 : 0.6;
    this.sway += (target - this.sway) * (1 - Math.exp(-dt / 3));
    const season = Math.min(3, t / SEASON_LEN);
    const aurora = (0.35 + 0.65 * smooth(1.2, 3, season)) * (0.85 + 0.15 * b.level);

    // Fast layer 1: controller flick -> wind gust.
    const c = this.pickController(h);
    const kw = 1 - Math.exp(-dt / 0.35);
    this.windTarget.multiplyScalar(Math.exp(-dt / 1.6));
    this.gustCool -= dt;
    if (c) {
      const sp = Math.hypot(c.vx, c.vy, c.vz);
      if (sp > 0.8) {
        const g = Math.min(sp, 2.5) * 0.9 * dt * 6;
        this.windTarget.x += c.vx * g; this.windTarget.z += c.vz * g;
        const m = Math.hypot(this.windTarget.x, this.windTarget.z);
        if (m > 3) this.windTarget.multiplyScalar(3 / m);
        if (this.gustCool <= 0) {
          this.gustCool = 1.8;
          this.ctx.audio.emit({ type: 'gust', intensity: Math.min(1, sp / 2.2), position: { x: c.x + c.dx * 4, y: c.y + c.dy * 4, z: c.z + c.dz * 4 } });
        }
      }
    }
    this.wind.x += (this.windTarget.x - this.wind.x) * kw;
    this.wind.z += (this.windTarget.z - this.wind.z) * kw;

    // Fast layer 2: belly jitter -> shimmer ripple climbing the trees.
    this.jitter += (h.bellyJitter - this.jitter) * (1 - Math.exp(-dt / 0.25));
    if (h.bellyJitter > 0.25 && t - this.rippleT0 > 2.5) {
      this.rippleT0 = t; this.rippleS = Math.min(1, 0.4 + h.bellyJitter);
      this.ctx.audio.emit({ type: 'shimmer', intensity: this.rippleS * 0.7, degree: 7 + Math.floor(season) * 2, position: { x: 0, y: 3, z: 0 } });
    }

    // Shooting stars every 15-35 s.
    if (t >= this.starNext) {
      const r = this.starRnd;
      const a = r() * Math.PI * 2, rr = 6 + r() * 10;
      this.star.set(Math.cos(a) * rr, Math.sin(a) * rr, a + Math.PI + (r() - 0.5) * 1.2, t);
      this.starNext = t + 15 + r() * 20;
      // plane (x, y) -> sky (x, z): rotation.x = +90° maps plane y to sky +z
      this.ctx.audio.emit({ type: 'star', intensity: 0.5, degree: 11 + Math.floor(r() * 3), position: { x: this.star.x, y: SKY_Y, z: this.star.y } });
    }

    this.updateFireflies(dt, t, c, L);

    this.ripple.set(this.rippleT0, this.rippleS);
    U.uTime.value = t;
    U.uSway.value = this.sway;
    U.uSeason.value = season;
    U.uJitter.value = this.jitter;
    U.uVel.value = b.velocity;
    U.uAurora.value = aurora;
    U.uGlow.value = this.glow;

    this.ctx.audio.setDrone(Math.min(1, 0.25 + 0.75 * sim.canopy(t)), Math.min(1, 0.2 + sim.growthRate * 12 + 0.3 * this.jitter));
    this.cpuMs = performance.now() - t0;
  }

  /** Fireflies drift around the canopy; the controller ray draws them, the trigger gathers them. */
  private updateFireflies(dt: number, t: number, c: ControllerState | null, L: number): void {
    const pinch = c ? c.pinch : 0;
    let att = 0, tx = 0, ty = 3.2, tz = 0;
    if (c) {
      // point on the ray closest to the canopy centre (0, 3.2, 0), 1.5..6 m out
      const ox = c.x, oy = c.y, oz = c.z;
      let s = -ox * c.dx + (3.2 - oy) * c.dy - oz * c.dz;
      s = Math.max(1.5, Math.min(6, s));
      tx = ox + c.dx * s; ty = oy + c.dy * s; tz = oz + c.dz * s;
      att = 0.25 + 0.75 * pinch;
      if (pinch > 0.3 && this.prevPinch <= 0.3) this.ctx.audio.emit({ type: 'gather', intensity: 0.6, degree: 9, position: { x: tx, y: ty, z: tz } });
    }
    this.prevPinch = pinch;
    this.glow += (att - this.glow) * (1 - Math.exp(-dt / 0.6));
    const P3 = this.flyPos, V = this.flyVel;
    const damp = Math.exp(-dt * 1.2);
    for (let i = 0; i < N_FLY; i++) {
      const ph = this.flyPhase[i] * 6.283;
      // home: slow orbits around the canopy
      const a = ph + t * (0.05 + 0.04 * this.flyPhase[i]);
      const hr = 1.2 + 2.2 * this.flyPhase[i];
      let gx = Math.cos(a) * hr * (0.8 + 0.4 * L), gy = 2.0 + 2.5 * this.flyPhase[i] + 0.5 * Math.sin(t * 0.3 + ph) + (L - 0.5) * 2.6, gz = Math.sin(a) * hr * (0.8 + 0.4 * L);
      if (att > 0) {
        const or = 0.25 + 0.5 * (1 - pinch) + 0.3 * this.flyPhase[i];
        const fx = tx + Math.cos(a * 4) * or, fy = ty + Math.sin(t * 0.9 + ph) * or * 0.6, fz = tz + Math.sin(a * 4) * or;
        gx += (fx - gx) * att; gy += (fy - gy) * att; gz += (fz - gz) * att;
      }
      const o = i * 3;
      const k = 1.6 + 2.0 * att;
      V[o] = (V[o] + ((gx - P3[o]) * k + this.wind.x * 0.4 + 0.3 * Math.sin(t * 1.3 + ph * 3)) * dt) * damp;
      V[o + 1] = (V[o + 1] + ((gy - P3[o + 1]) * k + 0.3 * Math.sin(t * 1.1 + ph * 5)) * dt) * damp;
      V[o + 2] = (V[o + 2] + ((gz - P3[o + 2]) * k + this.wind.z * 0.4 + 0.3 * Math.cos(t * 1.7 + ph * 2)) * dt) * damp;
      P3[o] += V[o] * dt; P3[o + 1] += V[o + 1] * dt; P3[o + 2] += V[o + 2] * dt;
    }
    this.flyAttr.needsUpdate = true;
  }

  setVisibility(v: number): void {
    this.U.uVis.value = v;
    const on = v > 0.002;
    for (const o of this.objs) o.visible = on;
  }

  stats(): WorldStats {
    return { particles: this.sim ? this.sim.liveSegments() + N_FLY : 0, simMs: 0, cpuMs: this.cpuMs };
  }

  dispose(): void {
    for (const o of this.objs) o.removeFromParent();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}

function smooth(a: number, b: number, x: number): number {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}
