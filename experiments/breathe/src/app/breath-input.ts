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
}

const newPose = (): GripPose => ({ present: false, x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, emulated: false });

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
      if (src.hand) continue; // a tracked hand is not a controller on the belly
      const pose = frame.getPose(src.gripSpace, ref);
      if (!pose) continue;
      const p = this.poses[src.handedness];
      const { position: a, orientation: q } = pose.transform;
      p.present = true;
      p.x = a.x; p.y = a.y; p.z = a.z;
      p.qx = q.x; p.qy = q.y; p.qz = q.z; p.qw = q.w;
      p.emulated = pose.emulatedPosition;
    }
  }

  /** Feed this frame's samples into `breath`. */
  feed(breath: Breath, t: number, head: { x: number; y: number; z: number }): void {
    const s = this.sample;
    if (this.mode === 'synth') {
      const v = this.synth.sample(t);
      breath.push(v);
      this.record(v, null, head);
    } else if (this.mode === 'replay' && this.replayer) {
      for (const v of this.replayer.until(t)) breath.push(v);
    } else if (this.mode === 'sensor' && this.belly) {
      const p = this.poses[this.belly];
      this.bellyFrames++;
      if (!p.present) { this.bellyMissing++; return; }
      if (p.emulated) this.bellyEmulated++;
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
