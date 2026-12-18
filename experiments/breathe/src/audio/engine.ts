/**
 * The audio engine.
 *
 *   voices -> bus -> dry ----------------\
 *                \-> convolver (5 s) -> wet -> compressor -> limiter -> master -> out
 *   drone(s) ---/
 *
 * Every parameter change uses ramps / setTargetAtTime: no clicks. Worlds talk
 * to it only through `WorldAudio` proxies (see worldAudio()).
 */
import type { BreathFrame } from '../breath/types.js';
import { Bed } from './bed.js';
import { Drone } from './drone.js';
import {
  loadPluck, makeImpulse, makeNoise, playBell, playPad, playPluck, playSwoosh, type Note,
} from './instruments.js';
import { midiToHz, Tonality } from './scales.js';
import type { AudioMapping, SonicEvent } from './types.js';

const MAX_VOICES = 16;
const MAX_HRTF = 4;
const GLOBAL_PER_SEC = 8;

interface Voice { note: Note; panner: AudioNode; hrtf: boolean }

export interface Vec3Like { x: number; y: number; z: number }

export class AudioEngine {
  ctx: AudioContext | null = null;
  readonly tonality = new Tonality();
  private bus!: GainNode;
  private master!: GainNode;
  private analyser!: AnalyserNode;
  private noise!: AudioBuffer;
  private readonly voices: Voice[] = [];
  private readonly drones = new Map<string, Drone>();
  private bed: Bed | null = null;
  private readonly oldBeds: Bed[] = [];
  private bedMapping: AudioMapping | null = null;
  private lastPhase = 'hold';
  private lastT = 0;
  private motionTarget = 0;
  private motionLevel = 0;
  private readonly buckets = new Map<string, { tokens: number; t: number }>();
  private global = { tokens: GLOBAL_PER_SEC, t: 0 };
  private breath: BreathFrame | null = null;
  private lastInhaleAt = 0;
  private readonly meter = new Float32Array(1024);
  /** Listener pose (world). */
  private readonly lp = { x: 0, y: 1.6, z: 0 };
  private readonly lr = { x: 1, y: 0, z: 0 };
  peak = 0;
  masterGain = 0.8;

  /** Create or resume the context. Call from a user gesture (Enter XR, start press). */
  start(): void {
    if (this.ctx) {
      if (this.ctx.state !== 'running') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.noise = makeNoise(ctx);
    this.bus = ctx.createGain();
    const dry = ctx.createGain();
    dry.gain.value = 0.55;
    const verb = ctx.createConvolver();
    verb.buffer = makeImpulse(ctx, 5);
    const wet = ctx.createGain();
    wet.gain.value = 0.5;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 12; comp.ratio.value = 2.5;
    comp.attack.value = 0.05; comp.release.value = 0.4;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -4; lim.knee.value = 0; lim.ratio.value = 20;
    lim.attack.value = 0.002; lim.release.value = 0.15;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.bus.connect(dry).connect(comp);
    this.bus.connect(verb).connect(wet).connect(comp);
    comp.connect(lim).connect(this.master).connect(ctx.destination);
    this.master.connect(this.analyser);
    void loadPluck(ctx);
    this.fadeMaster(this.masterGain, 3);
  }

  get running(): boolean { return !!this.ctx && this.ctx.state === 'running'; }
  get voiceCount(): number { return this.voices.length; }

  fadeMaster(gain: number, seconds: number): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(this.master.gain.value, t);
    this.master.gain.linearRampToValueAtTime(gain, t + Math.max(seconds, 0.05));
  }

  /** Listener at the head: position + right vector (world). */
  setListener(pos: Vec3Like, fwd: Vec3Like, up: Vec3Like, right: Vec3Like): void {
    this.lp.x = pos.x; this.lp.y = pos.y; this.lp.z = pos.z;
    this.lr.x = right.x; this.lr.y = right.y; this.lr.z = right.z;
    const L = this.ctx?.listener;
    if (!L || !L.positionX) return;
    const t = this.ctx!.currentTime;
    L.positionX.setTargetAtTime(pos.x, t, 0.05); L.positionY.setTargetAtTime(pos.y, t, 0.05); L.positionZ.setTargetAtTime(pos.z, t, 0.05);
    L.forwardX.setTargetAtTime(fwd.x, t, 0.05); L.forwardY.setTargetAtTime(fwd.y, t, 0.05); L.forwardZ.setTargetAtTime(fwd.z, t, 0.05);
    L.upX.setTargetAtTime(up.x, t, 0.05); L.upY.setTargetAtTime(up.y, t, 0.05); L.upZ.setTargetAtTime(up.z, t, 0.05);
  }

  /** Once per frame: drone follows the breath, voices are reaped, meter read. */
  update(f: BreathFrame, inhaleStarted: boolean): void {
    this.breath = f;
    if (!this.ctx) return;
    if (inhaleStarted) this.lastInhaleAt = this.ctx.currentTime;
    for (const d of this.drones.values()) d.breathe(f);
    const now = this.ctx.currentTime;
    // Generative bed: exhale start from the phase edge, motion smoothed (fast up, slow down).
    const exhaleStarted = f.phase === 'exhale' && this.lastPhase !== 'exhale';
    this.lastPhase = f.phase;
    const dt = Math.min(Math.max(now - this.lastT, 0), 0.25);
    this.lastT = now;
    const k = this.motionTarget > this.motionLevel ? 10 : 1.5;
    this.motionLevel += (this.motionTarget - this.motionLevel) * (1 - Math.exp(-k * dt));
    if (!this.bed && this.bedMapping && this.ctx.state === 'running') this.makeBed(this.bedMapping, 6);
    if (this.bed && this.ctx.state === 'running') this.bed.update(f, this.motionLevel, dt, inhaleStarted, exhaleStarted);
    for (let i = this.oldBeds.length - 1; i >= 0; i--) {
      const b = this.oldBeds[i];
      b.update(f, 0, dt, false, false);
      if (b.dead) { b.dispose(); this.oldBeds.splice(i, 1); }
    }
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const v = this.voices[i];
      if (now > v.note.end + 0.1) {
        v.note.out.disconnect();
        v.panner.disconnect();
        this.voices.splice(i, 1);
      }
    }
    this.analyser.getFloatTimeDomainData(this.meter);
    let p = 0;
    for (let i = 0; i < this.meter.length; i++) p = Math.max(p, Math.abs(this.meter[i]));
    this.peak = Math.max(p, this.peak * 0.97);
  }

  /**
   * A world becomes the tonal centre: its key/scale (intersection with the
   * previous one until settle()), its drone fades in, others fade out.
   */
  enterWorld(m: AudioMapping, fadeS: number, previous?: AudioMapping): void {
    this.tonality.set(m.key, m.scale, previous ? { key: previous.key, mode: previous.scale } : undefined);
    this.bedMapping = m; // if the context starts later, update() builds the bed then
    if (!this.ctx) return;
    for (const [id, d] of this.drones) {
      if (id === m.id) continue;
      d.fadeTo(0, fadeS);
      d.dispose(fadeS + 1);
      this.drones.delete(id);
    }
    let d = this.drones.get(m.id);
    if (!d) {
      d = new Drone(this.ctx, m.drone, m.key, this.noise, this.bus);
      this.drones.set(m.id, d);
    }
    d.fadeTo(1, fadeS);
    if (this.bed) { this.bed.retire(fadeS); this.oldBeds.push(this.bed); this.bed = null; }
    if (this.ctx.state === 'running') this.makeBed(m, fadeS);
  }

  private makeBed(m: AudioMapping, fadeS: number): void {
    try {
      this.bed = new Bed(this.ctx!, m.id, m.bed, this.tonality, this.noise, this.bus);
      this.bed.fadeTo(1, Math.max(fadeS, 3));
    } catch (err) {
      console.warn('[audio] bed failed', err);
      this.bedMapping = null;
    }
  }

  /**
   * Fast layer: 0..1 motion energy (belly jitter / free controller speed),
   * call every frame. Opens the bed filter, raises the wind/shimmer/water
   * noise and triggers style sparkles (glints, bubbles, kalimba).
   */
  motion(energy01: number): void {
    this.motionTarget = Math.min(Math.max(Number.isFinite(energy01) ? energy01 : 0, 0), 1);
  }

  settle(): void { this.tonality.settle(); }

  setDrone(id: string, brightness: number, energy: number): void {
    const d = this.drones.get(id);
    if (d) { d.brightness = brightness; d.energy = energy; }
  }

  /** Fade everything to silence (outro). */
  silence(seconds: number): void {
    this.fadeMaster(0, seconds);
  }

  private allow(key: string, perSec: number, now: number): boolean {
    let b = this.buckets.get(key);
    if (!b) { b = { tokens: perSec, t: now }; this.buckets.set(key, b); }
    b.tokens = Math.min(perSec, b.tokens + (now - b.t) * perSec);
    b.t = now;
    const g = this.global;
    g.tokens = Math.min(GLOBAL_PER_SEC, g.tokens + (now - g.t) * GLOBAL_PER_SEC);
    g.t = now;
    if (b.tokens < 1 || g.tokens < 1) return false;
    b.tokens -= 1;
    g.tokens -= 1;
    return true;
  }

  /** Soft-quantise: snap to the breath pulse (period / 8) if the next grid point is < 150 ms away. */
  private when(quantise: boolean): number {
    const now = this.ctx!.currentTime + 0.03;
    if (!quantise || !this.breath) return now;
    const period = 60 / Math.max(this.breath.rate || 6, 2);
    const grid = period / 8;
    const k = Math.ceil((now - this.lastInhaleAt) / grid);
    const next = this.lastInhaleAt + k * grid;
    return next - now < 0.15 ? next : now;
  }

  /** Play a world event. `pos` is already in world coordinates. */
  emit(m: AudioMapping, e: SonicEvent, pos: Vec3Like | null): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const map = m.events[e.type];
    if (!map) return;
    const now = ctx.currentTime;
    if (!this.allow(`${m.id}:${e.type}`, map.maxPerSec, now)) return;
    const vel = map.gain * Math.pow(Math.min(Math.max(e.intensity, 0), 1), map.curve);
    if (vel < 1e-4) return;
    const t = this.when(map.quantise);
    const degrees = map.chord ? map.chord.map((c) => (e.degree ?? 0) + c) : [e.degree ?? 0];
    const n = this.tonality.scale.length;
    for (const deg of degrees) {
      const span = Math.max(1, map.octaves) * n;
      const d = ((deg % span) + span) % span;
      const hz = midiToHz(this.tonality.degreeToMidi(d, map.octave));
      let note: Note | null = null;
      const share = vel / Math.sqrt(degrees.length);
      switch (map.instrument) {
        case 'bell': note = playBell(ctx, t, hz, share, map.attack, map.release); break;
        case 'pad': note = playPad(ctx, t, hz, share, map.attack, map.release, 1.5, this.noise); break;
        case 'pluck': note = playPluck(ctx, t, hz, share, map.release); break;
        case 'swoosh': note = playSwoosh(ctx, t, share, this.noise, map.release ?? 3, 250 + 300 * e.intensity, 900 + 1500 * e.intensity); break;
      }
      if (note) this.route(note, map.spatial ? pos : null);
    }
  }

  private route(note: Note, pos: Vec3Like | null): void {
    const ctx = this.ctx!;
    if (this.voices.length >= MAX_VOICES) {
      // Steal the oldest voice (it is the most decayed one).
      let oldest = 0;
      for (let i = 1; i < this.voices.length; i++) if (this.voices[i].note.start < this.voices[oldest].note.start) oldest = i;
      this.voices[oldest].note.kill(ctx.currentTime);
    }
    let panner: AudioNode;
    let hrtf = false;
    if (pos && this.voices.filter((v) => v.hrtf && ctx.currentTime < v.note.end).length < MAX_HRTF) {
      const p = ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 2;
      p.rolloffFactor = 0.4;
      p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z;
      panner = p;
      hrtf = true;
    } else {
      const sp = ctx.createStereoPanner();
      if (pos) {
        const dx = pos.x - this.lp.x, dy = pos.y - this.lp.y, dz = pos.z - this.lp.z;
        const d = Math.hypot(dx, dy, dz) || 1;
        sp.pan.value = Math.max(-0.9, Math.min(0.9, (dx * this.lr.x + dy * this.lr.y + dz * this.lr.z) / d));
      }
      panner = sp;
    }
    note.out.connect(panner).connect(this.bus);
    this.voices.push({ note, panner, hrtf });
  }
}
