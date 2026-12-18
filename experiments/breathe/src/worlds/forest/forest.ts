/**
 * Fractal Forest renderer. Growth logic lives in growth.ts (pure TS); this file owns
 * two draw calls: tapered 6-sided branch segments (instanced) and additive point
 * sprites (growth sparks, blossoms, dissolving motes). Per-segment data is uploaded
 * only when a tree sprouts; per frame only uniforms change.
 */
import {
  AdditiveBlending, BufferAttribute, DynamicDrawUsage, BufferGeometry, CylinderGeometry, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, Points, ShaderMaterial, Vector4,
} from '@iwsdk/core';
import type { AudioMapping } from '../../audio/types.js';
import type { BreathFrame } from '../../breath/types.js';
import type { HandsState, World, WorldContext, WorldStats } from '../world.js';
import mapping from '../../audio/mappings/forest.json';
import { CAP, ForestSim, N_SEG, P, ROOT_Y, SLOTS } from './growth.js';

const COMMON = /* glsl */ `
  uniform vec4 uTree[${SLOTS}]; // age, bloom, dissolveT0, maxDepth
  uniform float uTime, uSway, uVis;
  attribute vec3 aVec;
  attribute vec4 aInfo; // depth, birthAge, durAge, slot
  attribute vec4 aRad;  // r0, r1, rand, terminal
  // Smooth displacement field, a function of position only: joints stay joined.
  vec3 sway(vec3 p) {
    float h = max(p.y - (${ROOT_Y.toFixed(2)}), 0.0);
    float w = h * h * 0.006 * uSway;
    return w * vec3(
      sin(uTime * 0.37 + p.y * 0.45 + p.z * 0.30) * 0.6 + sin(uTime * 0.21 + p.x * 0.50) * 0.4,
      0.0,
      sin(uTime * 0.29 + p.x * 0.35 + p.y * 0.25) * 0.6 + sin(uTime * 0.17 + p.z * 0.55) * 0.4);
  }
  float segDelay(vec4 T) { return (T.w - aInfo.x) * ${P.dissolveDelayPerDepth.toFixed(2)} + aRad.z * ${P.dissolveJitter.toFixed(2)}; }
`;

const BRANCH_VS = /* glsl */ `
  ${COMMON}
  attribute vec3 aStart;
  varying vec3 vCol;
  void main() {
    vec4 T = uTree[int(aInfo.w + 0.5)];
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
    vec3 p = axis + sway(axis) + n * r;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float facing = abs(dot(normalize(normalMatrix * n), normalize(-mv.xyz)));
    float k = aInfo.x / 9.0;
    vec3 col = mix(vec3(0.030, 0.060, 0.075), vec3(0.060, 0.170, 0.120), smoothstep(0.0, 0.5, k));
    col = mix(col, vec3(0.260, 0.330, 0.110), smoothstep(0.45, 1.0, k));
    float front = (g < 1.0 ? 0.6 * smoothstep(0.6, 1.0, y) : 0.0);  // the growing tip glows
    float bloomLift = T.y * k * k * 0.35;
    float dis = smoothstep(-1.5, 0.0, td) * alive * 0.8;             // brightens as it lets go
    col *= (0.5 + 0.5 * facing) * (1.0 + front + bloomLift + dis);
    vCol = col * uVis;
  }
`;

const BRANCH_FS = /* glsl */ `
  varying vec3 vCol;
  void main() { gl_FragColor = vec4(vCol, 1.0); }
`;

const SPRITE_VS = /* glsl */ `
  ${COMMON}
  uniform float uScale;
  varying vec3 vCol;
  void main() {
    vec4 T = uTree[int(aInfo.w + 0.5)];
    float g = clamp((T.x - aInfo.y) / aInfo.z, 0.0, 1.0);
    float td = uTime - T.z - segDelay(T);
    float term = aRad.w;
    float rnd = aRad.z;
    vec3 p; float b; float size; vec3 c;
    if (td > 0.0) {
      // mote: rises slowly (away from the viewer) and drifts, analytically in time
      vec3 base = position + aVec * (term > 0.5 ? 1.0 : 0.5);
      float s1 = fract(rnd * 17.31) - 0.5, s2 = fract(rnd * 31.77) - 0.5;
      p = base + vec3(s1 * 0.10 * td + 0.05 * sin(td * 0.9 + rnd * 20.0),
                      (0.10 + 0.12 * rnd) * td + 0.004 * td * td,
                      s2 * 0.10 * td + 0.05 * cos(td * 0.7 + rnd * 13.0));
      b = smoothstep(0.0, 0.8, td) * (1.0 - smoothstep(${(P.moteLife * 0.45).toFixed(1)}, ${P.moteLife.toFixed(1)}, td)) * (0.35 + 0.4 * term);
      size = 0.028 + 0.02 * term;
      c = mix(vec3(0.55, 0.85, 0.45), vec3(1.0, 0.75, 0.40), rnd);
    } else {
      p = position + aVec * g;
      float front = (g > 0.0 && g < 1.0) ? sin(g * 3.14159) : 0.0;
      float blossom = term * T.y * step(0.999, g);
      b = front * 0.35 + blossom * (0.55 + 0.25 * sin(uTime * 0.8 + rnd * 6.28));
      size = mix(0.035, 0.075, blossom);
      c = blossom > 0.0 ? mix(vec3(1.0, 0.55, 0.45), vec3(1.0, 0.80, 0.35), rnd) : vec3(0.5, 1.0, 0.55);
    }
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

export class ForestWorld implements World {
  readonly id = 'forest';
  readonly title = 'Fractal Forest';
  readonly mapping = mapping as unknown as AudioMapping;
  private ctx!: WorldContext;
  private sim!: ForestSim;
  private branchGeo!: InstancedBufferGeometry;
  private spriteGeo!: BufferGeometry;
  private branchMat!: ShaderMaterial;
  private spriteMat!: ShaderMaterial;
  private branches!: Mesh;
  private sprites!: Points;
  private attrs: (BufferAttribute | InstancedBufferAttribute)[] = [];
  private treeU: Vector4[] = [];
  private sway = 0.6;
  private cpuMs = 0;
  private started = false;

  async init(ctx: WorldContext): Promise<void> {
    this.ctx = ctx;
    this.sim = new ForestSim(ctx.rng, ctx.audio, 4);
    this.sim.capacityScale = Math.max(0.4, ctx.quality);
    for (let s = 0; s < SLOTS; s++) this.treeU.push(new Vector4(0, 0, 1e6, 9));
    const uniforms = () => ({
      uTree: { value: this.treeU }, uTime: { value: 0 }, uSway: { value: 0.6 }, uVis: { value: 0 }, uScale: { value: 800 },
    });

    // Branches: open 6-sided cylinder, y in [0, 1], radius 1; one instance per segment.
    const cyl = new CylinderGeometry(1, 1, 1, 6, 1, true);
    cyl.translate(0, 0.5, 0);
    this.branchGeo = new InstancedBufferGeometry();
    this.branchGeo.index = cyl.index;
    this.branchGeo.setAttribute('position', cyl.getAttribute('position'));
    const s = this.sim;
    const iStart = new InstancedBufferAttribute(s.aStart, 3);
    const iVec = new InstancedBufferAttribute(s.aVec, 3);
    const iInfo = new InstancedBufferAttribute(s.aInfo, 4);
    const iRad = new InstancedBufferAttribute(s.aRad, 4);
    this.branchGeo.setAttribute('aStart', iStart);
    this.branchGeo.setAttribute('aVec', iVec);
    this.branchGeo.setAttribute('aInfo', iInfo);
    this.branchGeo.setAttribute('aRad', iRad);
    this.branchGeo.instanceCount = N_SEG;
    this.branchMat = new ShaderMaterial({ uniforms: uniforms(), vertexShader: BRANCH_VS, fragmentShader: BRANCH_FS });
    this.branches = new Mesh(this.branchGeo, this.branchMat);

    // Sprites: one point per segment, same arrays.
    this.spriteGeo = new BufferGeometry();
    const pPos = new BufferAttribute(s.aStart, 3);
    const pVec = new BufferAttribute(s.aVec, 3);
    const pInfo = new BufferAttribute(s.aInfo, 4);
    const pRad = new BufferAttribute(s.aRad, 4);
    this.spriteGeo.setAttribute('position', pPos);
    this.spriteGeo.setAttribute('aVec', pVec);
    this.spriteGeo.setAttribute('aInfo', pInfo);
    this.spriteGeo.setAttribute('aRad', pRad);
    this.spriteMat = new ShaderMaterial({
      uniforms: uniforms(), vertexShader: SPRITE_VS, fragmentShader: SPRITE_FS,
      transparent: true, depthWrite: false, blending: AdditiveBlending,
    });
    this.sprites = new Points(this.spriteGeo, this.spriteMat);
    this.sprites.renderOrder = 1;

    this.attrs = [iStart, iVec, iInfo, iRad, pPos, pVec, pInfo, pRad];
    for (const a of this.attrs) a.setUsage(DynamicDrawUsage);
    for (const o of [this.branches, this.sprites]) { o.frustumCulled = false; o.visible = false; ctx.scene.add(o); }
  }

  update(dt: number, t: number, b: BreathFrame, _h: HandsState, _simScale: number): void {
    const t0 = performance.now();
    const sim = this.sim;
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
    }
    // Sway: gentle, a little more while exhaling (growth paused).
    const target = b.phase === 'exhale' ? 1.0 : 0.6;
    this.sway += (target - this.sway) * (1 - Math.exp(-dt / 3));
    for (const m of [this.branchMat, this.spriteMat]) {
      m.uniforms.uTime.value = t;
      m.uniforms.uSway.value = this.sway;
    }
    this.ctx.audio.setDrone(Math.min(1, 0.25 + 0.75 * sim.canopy(t)), Math.min(1, 0.2 + sim.growthRate * 12));
    this.cpuMs = performance.now() - t0;
  }

  setVisibility(v: number): void {
    this.branchMat.uniforms.uVis.value = v;
    this.spriteMat.uniforms.uVis.value = v;
    const on = v > 0.002;
    this.branches.visible = on;
    this.sprites.visible = on;
  }

  stats(): WorldStats {
    return { particles: this.sim ? this.sim.liveSegments() : 0, simMs: 0, cpuMs: this.cpuMs };
  }

  dispose(): void {
    this.branches.removeFromParent();
    this.sprites.removeFromParent();
    this.branchGeo.dispose();
    this.spriteGeo.dispose();
    this.branchMat.dispose();
    this.spriteMat.dispose();
  }
}
