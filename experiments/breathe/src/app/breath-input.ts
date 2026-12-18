/**
 * Where breath samples come from, each frame:
 *   sensor  - the belly controller's raw grip pose from the XRFrame (carries
 *             emulatedPosition, which IWSDK's Object3Ds don't expose)
 *   synth   - SynthBreather (emulator / desktop)
 *   replay  - a recording from the dev server, looped
 *   pacer   - no samples; Breath runs on its pacer
 * Also records the raw belly samples and uploads them to the dev server in
 * chunks (POST /__breathe/rec), so a session survives a crash.
 */
import type { Breath } from '../breath/breath.js';
import { Recorder, Replayer } from '../breath/recorder.js';
import { SynthBreather } from '../breath/synth.js';
import type { RawSample, Recording } from '../breath/types.js';

export type Side = 'left' | 'right';

export interface GripPose {
  present: boolean;
  x: number; y: number; z: number;
  qx: number; qy: number; qz: number; qw: number;
  emulated: boolean;
  /** Target-ray direction (world). */
  rdx: number; rdy: number; rdz: number;
  /** A tracked hand instead of a controller (Quest multimodal): position = index tip. */
  isHand: boolean;
  /** Hand pinch 0..1 from the thumb-index gap (1 = touching). */
  handPinch: number;
}

const newPose = (): GripPose => ({ present: false, x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, emulated: false, rdx: 0, rdy: 0, rdz: -1, isHand: false, handPinch: 0 });

export class BreathInput {
  readonly poses: Record<Side, GripPose> = { left: newPose(), right: newPose() };
  belly: Side | null = null;
  mode: 'sensor' | 'pacer' | 'synth' | 'replay' = 'sensor';
  /** Ignore emulatedPosition (emulator testing only). */
  trustEmulated = false;
  readonly recorder = new Recorder();
  private synth = new SynthBreather({ bpm: (t) => 7 + 2 * Math.sin(t / 40), ampM: 0.008, seed: 3 });
  private replayer: Replayer | null = null;
  private readonly sample: RawSample = { t: 0, x: 0, y: 0, z: 0, emulated: false };
  readonly session = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  private uploaded = 0;
  private uploadAcc = 0;
  uploadStatus = '';
  /**
   * Fast belly motion: velocity band-passed 0.7-6 Hz (velocity minus its
   * 0.7 Hz low-pass, then a 6 Hz low-pass), energy smoothed ~0.3 s.
   */
  readonly bellyVel = new Float64Array(3);
  bellyJitter = 0;
  private readonly jPrev = new Float64Array(3);
  private readonly jSlow = new Float64Array(3);
  private readonly jFast = new Float64Array(3);
  private jT = -1;

  private updateJitter(t: number, x: number, y: number, z: number, valid: boolean): void {
    const dt = this.jT < 0 ? 0 : t - this.jT;
    this.jT = t;
    if (dt <= 0 || dt > 0.2 || !valid) { this.jPrev[0] = x; this.jPrev[1] = y; this.jPrev[2] = z; this.bellyJitter *= 0.97; return; }
    const aS = 1 - Math.exp(-dt * 2 * Math.PI * 0.7);
    const aF = 1 - Math.exp(-dt * 2 * Math.PI * 6);
    let e = 0;
    const p = [x, y, z];
    for (let k = 0; k < 3; k++) {
      const v = (p[k] - this.jPrev[k]) / dt;
      this.jPrev[k] = p[k];
      this.jSlow[k] += aS * (v - this.jSlow[k]);
      this.jFast[k] += aF * (v - this.jSlow[k] - this.jFast[k]);
      this.bellyVel[k] = this.jFast[k];
      e += this.jFast[k] * this.jFast[k];
    }
    // 1.5 cm/s of fast motion = full scale; breathing alone stays well below.
    const target = Math.min(1, Math.sqrt(e) / 0.015);
    this.bellyJitter += (1 - Math.exp(-dt / 0.3)) * (target - this.bellyJitter);
  }

  /** Fraction of frames with a belly pose present but emulated (lifetime). */
  bellyFrames = 0;
  bellyEmulated = 0;
  bellyMissing = 0;

  async loadReplay(name: string): Promise<void> {
    try {
      const r = await fetch(`./__breathe/rec/${encodeURIComponent(name)}`);
      if (!r.ok) throw new Error(`${r.status}`);
      const rec = (await r.json()) as Recording;
      this.replayer = new Replayer(rec, true);
      console.info(`[breathe] replay ${name}: ${rec.samples.length} samples, ${this.replayer.duration.toFixed(0)} s`);
    } catch (e) {
      console.warn(`[breathe] replay ${name} failed, using synth`, e);
      this.mode = 'synth';
    }
  }

  /** Read both grip poses from the current XR frame. */
  readPoses(frame: XRFrame | null, ref: XRReferenceSpace | null, session: XRSession | undefined): void {
    this.poses.left.present = this.poses.right.present = false;
    if (!frame || !ref || !session) return;
    for (const src of session.inputSources) {
      if (!src.gripSpace || (src.handedness !== 'left' && src.handedness !== 'right')) continue;
      const p = this.poses[src.handedness];
      if (src.hand) {
        // A free hand (never the belly): index tip as position, pinch from the thumb gap.
        if (src.handedness === this.belly) continue;
        const tip = src.hand.get('index-finger-tip'), th = src.hand.get('thumb-tip');
        const a = tip && frame.getJointPose ? frame.getJointPose(tip, ref) : null;
        const b = th && frame.getJointPose ? frame.getJointPose(th, ref) : null;
        if (!a) continue;
        const ap = a.transform.position;
        p.present = true; p.isHand = true; p.emulated = false;
        p.x = ap.x; p.y = ap.y; p.z = ap.z;
        if (b) {
          const bp = b.transform.position;
          const gap = Math.hypot(ap.x - bp.x, ap.y - bp.y, ap.z - bp.z);
          p.handPinch = Math.min(1, Math.max(0, (0.05 - gap) / 0.03));
        }
        const ray = src.targetRaySpace ? frame.getPose(src.targetRaySpace, ref) : null;
        if (ray) {
          const o = ray.transform.orientation;
          p.rdx = -2 * (o.x * o.z + o.w * o.y); p.rdy = -2 * (o.y * o.z - o.w * o.x); p.rdz = -(1 - 2 * (o.x * o.x + o.y * o.y));
        }
        continue;
      }
      const pose = frame.getPose(src.gripSpace, ref);
      if (!pose) continue;
      p.isHand = false;
      const { position: a, orientation: q } = pose.transform;
      p.present = true;
      p.x = a.x; p.y = a.y; p.z = a.z;
      p.qx = q.x; p.qy = q.y; p.qz = q.z; p.qw = q.w;
      p.emulated = pose.emulatedPosition;
      const ray = src.targetRaySpace ? frame.getPose(src.targetRaySpace, ref) : null;
      if (ray) {
        // -Z of the ray pose, rotated: q * (0,0,-1)
        const o = ray.transform.orientation;
        p.rdx = -2 * (o.x * o.z + o.w * o.y);
        p.rdy = -2 * (o.y * o.z - o.w * o.x);
        p.rdz = -(1 - 2 * (o.x * o.x + o.y * o.y));
      }
    }
  }

  /** Feed this frame's samples into `breath`. */
  feed(breath: Breath, t: number, head: { x: number; y: number; z: number }): void {
    const s = this.sample;
    if (this.mode === 'synth') {
      const v = this.synth.sample(t);
      breath.push(v);
      this.updateJitter(t, v.x, v.y, v.z, true);
      this.record(v, null, head);
    } else if (this.mode === 'replay' && this.replayer) {
      for (const v of this.replayer.until(t)) { breath.push(v); this.updateJitter(v.t, v.x, v.y, v.z, !v.emulated); }
    } else if (this.mode === 'sensor' && this.belly) {
      const p = this.poses[this.belly];
      this.bellyFrames++;
      if (!p.present) { this.bellyMissing++; return; }
      if (p.emulated) this.bellyEmulated++;
      this.updateJitter(t, p.x, p.y, p.z, !p.emulated || this.trustEmulated);
      s.t = t; s.x = p.x; s.y = p.y; s.z = p.z; s.emulated = p.emulated && !this.trustEmulated;
      breath.push(s);
      this.record(s, [p.qx, p.qy, p.qz, p.qw], head);
    }
  }

  private record(s: RawSample, q: number[] | null, head: { x: number; y: number; z: number }): void {
    if (this.recorder.active) this.recorder.add(s, q, [head.x, head.y, head.z]);
  }

  /** Upload new rows every 15 s (dev server only; on Pages this fails quietly). */
  tickUpload(dt: number, meta: Record<string, unknown>, force = false): void {
    this.uploadAcc += dt;
    if (!this.recorder.active || (!force && this.uploadAcc < 15)) return;
    this.uploadAcc = 0;
    const rec = this.recorder.peek();
    const rows = rec.samples.slice(this.uploaded);
    if (!rows.length) return;
    const from = this.uploaded;
    this.uploaded = rec.samples.length;
    fetch('./__breathe/rec', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: this.session, from, meta: { ...meta, userAgent: navigator.userAgent }, rows }),
    }).then(
      (r) => { this.uploadStatus = r.ok ? `rec ${this.session.slice(11)} ${(rec.samples.length / 72 / 60).toFixed(1)} min` : `upload ${r.status}`; },
      () => { this.uploadStatus = 'rec (no server)'; this.uploaded = from; },
    );
  }

  /** Download the recording as a file (desktop / when there is no dev server). */
  download(): void {
    const rec = this.recorder.peek();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec)], { type: 'application/json' }));
    a.download = `breathe-${this.session}.json`;
    a.click();
  }
}
