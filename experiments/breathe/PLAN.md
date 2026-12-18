# Breathe — plan

A meditative VR experience on the Quest 3. You lie on your back with one
controller on your belly; your breathing drives four worlds (crystal, flock,
particle life, forest), their light and their music. 4 × 4 min, slow
crossfades, then fade to black and silence.

Status: **Phase A (plan) — waiting for the user's OK.**

---

## 0. Findings from reading the lab

- No Lennard-Jones code exists in xr-lab or elsewhere in ~/Projects. The
  nearest is `protein-dynamics/src/protein/sop-gpu.ts`: a separate WebGPU
  device, 3 dispatches per step (clear / bin / force) over a spatial-hash cell
  list, ping-pong position buffers, MAP_READ staging + `mapAsync` readback.
  Quest 3: 5.7k beads at 2237 steps/s. The crystal, boids and particle-life
  kernels all reuse this pattern (written fresh, not imported: experiments
  must not import each other).
- event-horizon packs readback as unorm16 (8 B/particle) and feeds the bytes
  straight to a normalized vertex attribute. Reused for all GPU worlds.
- Nothing in the lab reads `XRPose.emulatedPosition` yet. The breath sensor
  reads the grip pose directly from the XRFrame
  (`renderer.xr.getFrame().getPose(gripSpace, refSpace)`), not from IWSDK's
  Object3D, because only the raw pose carries `emulatedPosition`.
- `npm run new` repoints `.active`; a parallel session owns it. Phase B
  scaffolds `experiments/breathe` by copying the template by hand. Dev port
  8085. The IWSDK tools are pointed at breathe with
  `XR_EXP=experiments/breathe`, never by touching `.active`.

## 1. Architecture

```
experiments/breathe/src/
  index.ts              World.create + system registration
  components.ts         BreatheState component (all readable/settable state)
  breathe-system.ts     the only ECS system: glue, runs everything per frame
  app/
    config.ts           URL params -> mode (xr|seated|desktop), breath source, world, durations
    stage.ts            anchoring: head pose -> "sky frame" Group, recenter
    controls.ts         other-controller buttons, belly-controller detection
    screens.ts          intro / calibrate / outro text (canvas-texture quads)
    fader.ts            global fade-to-black sphere, master brightness
  breath/               PURE TS, no three/IWSDK imports -> runs in Node
    types.ts            BreathFrame, BreathEvents, RawSample, Recording
    biquad.ts           hand-written RBJ/Butterworth biquads
    resample.ts         variable-dt samples -> fixed 50 Hz grid
    pca.ts              sliding covariance + power iteration, sign fix
    normaliser.ts       peak/trough envelopes -> level 0..1, depth
    phase.ts            Schmitt trigger + min dwell -> phase, progress, rate, events
    confidence.ts       tracking quality + regularity -> 0..1
    pacer.ts            guided breath at 5.5 bpm (same output shape)
    sensor.ts           pipeline: validity -> resample -> HP -> PCA -> LP -> norm
    breath.ts           Breath: sensor + pacer + blend + final phase detector (public API)
    synth.ts            synthetic breathing (rates, noise, drift, dropouts, posture shifts)
    recorder.ts         collect RawSamples -> Recording JSON
    test/*.test.ts      node:test suites (synthetic + replayed recordings)
  audio/
    engine.ts           AudioContext, master chain, listener, event bus entry point
    reverb.ts           generated impulse response
    drone.ts            breath-reactive bed
    voices.ts           voice pool (16), stealing, HRTF for <= 4 spatial voices
    instruments/        fm-bell.ts, pluck.ts (Karplus-Strong), pad.ts, swoosh.ts
    scheduler.ts        scale quantise, rate limit, breath-pulse soft quantise
    scales.ts           modes, key journey, pivot logic
    mappings/<world>.json   per-world key, scale, palette, event -> instrument maps
  gpu/
    device.ts           one shared GPUDevice for all worlds
    readback.ts         ReadbackRing: 2 staging buffers, never stalls
    hash.wgsl.ts        shared WGSL snippets (pcg, cell hash) as strings
  worlds/
    world.ts            World interface, WorldContext, SonicEvent
    conductor.ts        sequence, crossfades, skip, outro
    registry.ts         the 4 worlds + placeholder (fixed in Phase B)
    placeholder/        breathing sphere of points (Phase B)
    crystal/  murmuration/  particle-life/  forest/   (Phase C, one folder each)
  debug/
    perf-hud.ts         fps, frame ms, sim ms, readback ms, N, voices, tracking loss
    breath-plot.ts      live plot: raw projection, filtered, level, phase, confidence
tools/
  test-breath.mjs       bundles breath/test with esbuild, runs node --test
  bench-*.ts            per-world Node harness on a CPU reference of the sim
recordings/             raw breath recordings (JSON), also served for replay
```

Rules: `breath/` and `audio/scales.ts` import nothing from three or IWSDK
(testable in Node). Worlds only see `WorldContext`; they never touch the
conductor, the audio graph or each other. One ECS system drives everything;
the worlds are plain classes it calls (a world is not an ECS system, so the
conductor controls update order and crossfades explicitly).

### State in ECS (`BreatheState` component)

So it can be read and jumped with `ecs query` / `ecs set-component`, from the
CLI, in the emulator and on a paired headset:

- flow: `stage` (intro | calibrating | running | outro | done), `worldIndex`,
  `worldTime`, `xfade` (0..1), `worldDuration`, `xfadeDuration`
- breath out: `level`, `phase`, `rate`, `depth`, `confidence`, `source`,
  `trackingLossPct`
- switches: `breathMode` (sensor | pacer | synth | replay), `showHud`,
  `showPlot`, `recording`, `masterGain`, `brightness`
- stats: `fps`, `frameMs`, `simMs`, `readbackMs`, `particles`, `voices`

## 2. Lying-down setup and comfort

- **Sky frame.** On the start press the head pose (p, q) is captured.
  `stage.ts` builds one Group: origin = eye position, local **+Y = gaze
  direction** (towards the ceiling when supine), local **−Z = top of the head**.
  Worlds author content in this frame as "above me = +Y". The same code gives
  "in front of me" when seated, so **seated/desktop mode needs no special
  geometry**, only a different start condition.
- Recenter (A/X) re-captures with a 3 s ease, not a jump.
- **Intro screen**: lazy-follow panel (eases towards gaze, not head-locked):
  "Lie down. Place one controller on your belly. Press the trigger on the other
  one." The controller that presses becomes the **hand controller**; the other
  one is the **belly controller**.
- **Calibration** (25 s): "Breathe normally" in soft text, the placeholder
  world breathes with the pacer while the filters settle, crossfading to the
  sensor as confidence rises. Then World 1 fades in.
- **Hand controller**: trigger = start; A/X = recenter; B/Y held 1 s = next
  world (no accidental skips); thumbstick click = debug HUD + plot; grip held
  2 s = toggle manual pacer.
- **Comfort**: no locomotion (feature off), nothing head-locked except the
  optional debug HUD, brightness ≤ ~0.35 of white, every change ≥ 1 s ramp, no
  flashes. Outro: 20 s fade to black and silence, a faint "thank you", trigger
  to restart.
- **Modes** (`?mode=`): `xr` (default), `seated` (same flow, upright),
  `desktop` (no XR, flat camera, click to start). `?breath=sensor|pacer|synth|replay:<file>`,
  `?world=2`, `?worldMin=1` (short worlds for quick runs), `?debug=1`.

## 3. Breath sensor (`breath/`)

### Public API

```ts
interface BreathFrame {
  level: number;        // 0..1, smoothed (0 = full exhale, 1 = full inhale)
  velocity: number;     // d level / dt, 1/s
  phase: 'inhale' | 'exhale' | 'hold';
  phaseProgress: number;// 0..1 within the current phase (predicted from last durations)
  rate: number;         // breaths/min
  depth: number;        // peak-to-trough, mm along the breath axis
  confidence: number;   // 0..1
  source: 'sensor' | 'pacer' | 'blend';
  t: number;            // s
}
class Breath {
  push(s: RawSample): void;          // {t, x, y, z, emulated} in local-floor metres
  update(t: number): BreathFrame;    // once per frame
  on(ev: 'inhaleStart'|'exhaleStart'|'peak'|'trough', fn): () => void;
  setMode(m: 'auto' | 'pacer'): void;
}
```

### Pipeline (all hand-written, fixed 50 Hz internal grid)

1. **Validity**: drop samples with `emulatedPosition` or a jump > 2 cm in one
   frame; hold the last value and lower tracking quality. Gap > 2 s → the
   filters are re-seeded on return (no step response).
2. **Resample** to a fixed 50 Hz grid (linear interpolation), so filter
   coefficients are valid at 72, 90 or the emulator's 60 Hz and through
   dropped frames.
3. **High-pass per axis first** (2nd-order Butterworth, 0.05 Hz), *then* PCA.
   Deviation from the brief, on purpose: on raw positions the drift and posture
   shifts dominate the covariance and PCA would pick the drift axis.
4. **PCA** over 20 s: running covariance (exponential window), power iteration
   (3 iterations/frame, warm-started). The axis is slewed slowly and kept
   sign-continuous, so the projection never jumps. Sign: inhale = +world up
   (dot with +Y > 0); if the axis is nearly horizontal the previous sign is kept.
5. **Low-pass** 2nd-order Butterworth 0.7 Hz on the projection. Lag check: at
   15 bpm the LP lags ~330 ms and the HP leads ~180 ms, net ≈ 150 ms; at
   6 bpm the HP lead dominates. The tests measure the real lag against the
   synthetic ground truth, and it must stay < 300 ms.
6. **Normaliser**: peak and trough envelopes (attack instantly at a new
   extreme, decay towards the signal with τ ≈ 2 breaths), level =
   (x − trough)/(peak − trough), clamped, then one gentle one-pole smoother.
   Adapts to shallow and deep breathing within ~2 breaths.
7. **Confidence** = tracking quality (valid fraction, last 5 s) × amplitude
   gate (depth > ~1.5 mm) × regularity (CV of the last 4 periods) × rate in
   3–40 bpm.
8. **Blend**: weight w → sensor when confidence > 0.6, → pacer when < 0.3
   (hysteresis), w slewed over ~4 s. The pacer (5.5 bpm, 40 % inhale / 60 %
   exhale, cosine-eased) starts phase-aligned to the sensor's last state, so the
   handover is not a jump.
9. **Phase detector on the final output** (sensor, pacer or blend alike):
   Schmitt trigger on velocity normalised by depth, thresholds ±k, minimum
   dwell 0.8 s; `hold` when |velocity| stays under threshold > 1.2 s. Rate =
   median of the last 4 inhale-to-inhale periods. Events fire from here only,
   so no source can make them chatter.

### Recorder and replay

- Raw samples (t, xyz, quaternion, emulated flag, plus head pose) at frame
  rate, as JSON. On a dev-server session they are POSTed to a small Vite
  middleware that writes `recordings/<date>.json`; on Pages the file is
  downloaded instead (and kept in IndexedDB as backup). Start/stop from the
  debug menu; every session records by default during the first test round.
- Replay: `?breath=replay:<file>` feeds the recording through the same
  `push()`; the emulator then behaves as if you were breathing.

### Tests (`npm run test -w experiments/breathe`, Node, no browser)

Synthetic signals: sine and realistic asymmetric breathing at 4, 6, 12, 20,
30 bpm; amplitude 2–15 mm on a tilted axis; + white noise 0.5 mm + 50 Hz-ish
tracking jitter + 1 Hz heartbeat + slow drift + dropouts (0.5–5 s) + a sudden
3 cm posture shift + a rate change mid-run. Assertions:
- zero false phase flips (phase changes = 2 × true breaths ± 1);
- rate within 10 % after settling;
- lag of level vs truth < 300 ms;
- smoothness: max |Δlevel| per frame and jerk bounded, no step at
  pacer↔sensor handover;
- confidence < 0.3 within 3 s of losing tracking and source → pacer;
- after a posture shift, level recovers in < 2 breaths with no spurious phase.
Replayed recordings: same checks once your first recording exists (truth =
offline zero-phase filtfilt of the same data).

### Debug plot

A 512×256 canvas texture, redrawn at 15 Hz, placed at the side of the view
(world-anchored): raw projection, filtered, level, phase band, confidence,
tracking-loss ticks.

### Tracking risks to test first (on-device, Phase B)

1. The headset cameras may not see a controller on your belly while you look
   up. The sensor reports the fraction of `emulatedPosition` samples; if it is
   high, try the controller higher on the chest / sternum, rings facing up.
2. **Quest "auto-switch between hands and controllers"**: a controller set down
   and still can make the Quest switch to hand tracking and drop it. If that
   happens, turn the setting off (Settings → Movement tracking).
3. Breath motion is only ~5–15 mm. The Quest's controller jitter is in the
   ~1 mm range, so it should resolve, but that is the main unknown.
4. Fallback if the belly controller is hopeless: the head itself moves slightly
   with breathing when supine (pitch), and the pacer is always there.

## 4. Audio engine (`audio/`)

- **Chain**: voices → bus → (dry + ConvolverNode reverb, 5 s generated stereo
  impulse: exponentially decaying noise, low-passed over time so the tail is
  soft) → DynamicsCompressor (gentle) → second compressor as limiter
  (ratio 20, fast attack) → master gain → out. All parameter changes via
  `setTargetAtTime` / ramps; nodes are never stopped abruptly (release ramps,
  then `stop` in the future).
- **Drone bed**: 3 detuned oscillators + low-passed noise "air" →
  lowpass + StereoPanner pair for width. `breath.level` → cutoff (inhale
  opens/brightens), gain, width; `depth` → slight extra brightness. World-
  specific drone parameters come from the mapping JSON.
- **Event bus**: `audio.emit({ type, intensity, position?, pitchClass?, degree? })`.
  The scheduler quantises to the active scale, intensity → velocity, rate-limits
  (default ≤ 6 notes/s, per-type limits), soft-quantises to a breath pulse
  (grid = current breath period / 8, notes delayed up to 150 ms to the next
  grid point, else played as is), then allocates a voice (pool 16, steal the
  quietest/oldest). Up to 4 voices are HRTF-spatialised from `position`; the
  rest use equal-power stereo panning (HRTF is the expensive part). The
  listener follows the head pose each frame.
- **Instruments**: FM bell (2-op, long decay), Karplus-Strong pluck (an
  AudioWorklet, one per voice slot, reused), breathy pad (filtered saw +
  noise, slow attack), swoosh (band-passed noise with moving centre). All with
  long attacks/releases.
- **Key journey** (each step keeps common tones, the drone pivots on a shared
  note):
  1. Crystal — **D major pentatonic** (D E F♯ A B), drone D–A
  2. Murmuration — **A aeolian** (dusk), drone A–E; pivot on A
  3. Particle Life — **E dorian**, drone E–B; pivot on E
  4. Forest — **D ionian/lydian**: same pitch set as E dorian, so the last
     transition is a re-centring home to D, closing the circle.
  During a crossfade the scheduler quantises to the intersection of the two
  scales, so no note clashes with either drone.
- **Mappings as data**: `mappings/<world>.json` holds key, scale, drone
  settings, and per event type: instrument, octave range, velocity curve, rate
  limit, spatial yes/no. Edit and reload.
- AudioContext is created/resumed on the Enter-XR gesture and again on the
  start trigger. Budget: ≤ 16 voices, 1 convolver, ≤ 4 HRTF panners.

## 5. Worlds

### Shared interface

```ts
interface WorldContext {
  scene: Group;            // child of the sky frame (+Y = above you)
  gpu: GPUDevice | null;   // shared compute device
  renderer: WebGLRenderer;
  audio: AudioBus;         // emit() + setDrone() only
  rng: (seed: number) => () => number;
  quality: number;         // 0..1 from the perf governor (particle count scale)
}
interface HandsState {      // optional input: hand/controller tips in sky frame
  left?: Vector3; right?: Vector3; leftPinch: number; rightPinch: number;
}
interface World {
  readonly id: string;
  readonly mapping: AudioMapping;       // the JSON
  init(ctx: WorldContext): Promise<void>;
  update(dt: number, breath: BreathFrame, hands: HandsState, t: number): void;
  setVisibility(v: number): void;       // 0..1, called each frame during fades
  stats(): WorldStats;                  // { particles, simMs, readbackMs }
  dispose(): void;
}
interface SonicEvent {
  type: string;            // world-specific, mapped in JSON: 'nucleate', 'split', ...
  intensity: number;       // 0..1
  position?: Vector3Like;  // sky frame, metres -> spatialised
  degree?: number;         // scale degree (quantised by the engine)
}
```

The brief's `crossfadeIn(t)/crossfadeOut(t)` become one `setVisibility(v)`;
the conductor owns the curve. Breath events (`inhaleStart` …) reach worlds via
`breath.phase` changes; the bus is for world → audio only.

### Conductor

- intro → calibrate → W1 → W2 → W3 → W4 → outro. Each world 4 min
  (`worldDuration`), crossfade 18 s.
- Visual crossfade is a **dip**: the outgoing world fades to ~15 % before the
  incoming one rises, so two worlds' overdraw never overlap at full brightness.
  Audio overlaps fully (scale intersection, drone pivot).
- Two GPU worlds during a crossfade: the next world is `init`ed 20 s ahead
  (pipelines compiled, no hitch), and the outgoing one runs at half its
  substeps while fading.
- Skip = start the crossfade now (8 s).

### World 1 — Breathing Crystal (LJ MD, WebGPU)

- N ≈ 4000 LJ atoms (r_c = 2.5σ), velocity-Verlet + Langevin thermostat,
  cell list as in sop-gpu. σ = 4 cm; a soft spherical wall at R ≈ 20σ plus a
  weak central pull, so cold atoms condense into one cluster ~0.8 m across,
  centred 2.2 m above you.
- T_target = T_base(t) + ΔT · f(level). Inhale heats (surface melts and
  evaporates into glowing gas), exhale cools. A long slow exhale (low rate,
  long exhale duration) lowers T_base step by step. **Honest constraint**:
  crystallising 4k LJ atoms takes hundreds of τ, longer than one breath, so
  order accumulates over several calm breaths: each breath melts and refreezes
  the surface, the core grows over minutes. The arc of the 4 min is gas → a
  glowing ordered crystal.
- Colour by local order: coordination number + neighbour-distance regularity
  computed in the force kernel (q6 if the budget allows), packed with the
  position (unorm16 × 4). Warm amber gas → cool blue-white crystal.
- Sound: solid-like cluster analysis on the CPU every 0.5 s (union-find on the
  readback). Growth past thresholds → `nucleate` bells, pitch by cluster size
  (bigger = lower); gas kinetic energy → soft granular noise; T → drone
  brightness.

### World 2 — Murmuration (boids, WebGPU)

- 6–10k boids in a spatial hash: separation, alignment, cohesion, plus a curl-
  noise field and a soft bounding volume 15–40 m above you. Small dark
  instanced triangles oriented along velocity (position + heading packed in
  8 B) against a dusk gradient dome (one unlit shader sphere).
- Inhale: cohesion and alignment up → dense swirl overhead. Exhale: separation
  and noise up → the flock unfurls across the sky.
- Sound (CPU stats from a 1-in-8 subsample): density and speed → swoosh
  filter; sharp collective turns (angular velocity of the mean heading) →
  spatial `turn` swoosh from that side; 3 k-means clusters → 3 soft pad voices
  following their centroids.

### World 3 — Particle Life Garden (WebGPU)

- 5 species, N chosen by benchmark (target 12–16k). Standard particle-life
  force (repel inside β, triangular attraction a_ij out to r_max), cell list,
  friction. Seeded a_ij that random-walk slowly (reproducible). Domain: a soft
  sphere ~3 m across, centred 2.5 m above you.
- Breath: inhale raises force strength and lowers friction → clustering,
  creatures form; exhale loosens.
- Additive glowing point sprites, one hue per species, small, distance-faded.
- Sound: species → scale degree. Coarse grid (16³) density per species on the
  CPU every 0.5 s; connected components give "creatures"; formation, split and
  merge → plucks in that species' pitch; total kinetic energy → drone.

### World 4 — Fractal Forest (CPU growth)

- 5–7 trees rooted on a ring around and below you, growing along +Y and
  slightly inward, so the canopy closes over your view. A segment grows, then
  splits into 2 (10 % 3) children, length ratio ~0.7 ± jitter, spread ±25–40°,
  depth up to 9–10. Seeded per tree.
- Growth happens during inhale (rate ∝ level velocity × depth); exhale pauses.
- Lifecycle per tree: grow → bloom (glowing tips at the final depth) →
  dissolve (segments turn into drifting motes) → fade → a new seed elsewhere.
  Trees are staggered, so something is always growing and something fading.
- Rendering: one InstancedMesh of tapered 6-sided segments (unlit, emissive,
  thinner with depth). Sway in the vertex shader as a smooth displacement field
  d(p, t) weighted by height above the root: it is a function of position, so
  connected segments stay connected. Dissolving motes move analytically in the
  vertex shader (start, velocity, t0), with no per-frame CPU work.
- Sound: each split → a note, depth → pitch (deeper = higher), spatialised at
  the split; bloom → bell chord; dissolve → descending shimmer.

## 6. Performance

- 72 fps = 13.9 ms. Compute and rendering share the **same GPU**, so compute
  time comes out of the render budget. Target ≤ 3 ms compute per frame,
  ≤ 7 ms render.
- Unlit everything, instanced draws only, no shadows, no post-processing,
  foveation level 1, small sprites, additive content kept ≥ 1.5 m from the
  eyes, distance fade.
- **ReadbackRing**: 2 staging buffers; each frame, submit into a free one and
  render the newest completed one (1–2 frames latency, never `await`s).
  Physics is throttled when both are busy, as in sop-gpu.
- **Perf governor**: if the 2 s average frame time > 13 ms, reduce substeps,
  then `quality` (particle count) of the active world.
- **Bench mode** `?bench=<world>`: ramps N (or substeps) until frame time
  exceeds 12 ms, prints the ceiling. You run it once per world on the
  headset (or I drive it over ADB if the Quest is connected) and the safe
  counts go into the world defaults and CLAUDE.md.
- Perf HUD (toggle): fps, frame ms, sim ms, readback ms, particles, voices,
  tracking loss %.

## 7. Work plan

**Phase B — the spine (me, sequential)**
1. Scaffold `experiments/breathe` by hand (no `.active` change), VR mode,
   locomotion off, port 8085; headless agent-mode dev session.
2. `breath/` + Node tests green.
3. Audio engine + drone + one instrument per type, mappings JSON.
4. Stage/anchoring, intro → calibrate flow, controls, pacer, recorder (POST
   middleware), debug plot, perf HUD, ReadbackRing, shared GPU device.
5. Conductor + placeholder world (a breathing sphere of GPU points), so the
   whole loop runs: breath → visuals + audio, crossfade, skip, outro.
6. Verify: typecheck, Node tests, emulator in seated mode with `synth` and
   `pacer` breath, screenshots, ECS state, console clean.
7. **Stop. You test lying down on the headset** and record 3–5 min of
   breathing (including some deliberately slow, some shallow, a cough, a
   posture shift). I evaluate tracking loss and the sensor on the recording,
   and tell you whether belly tracking is a real problem.

**Phase C — worlds (4 subagents in parallel)**
- Each owns only `src/worlds/<name>/` and `src/audio/mappings/<name>.json`
  (stub files and registry entries exist from Phase B, so nobody edits shared
  files). Each builds a CPU reference of its sim in `tools/` for a Node
  statistics harness (stability over 60 s, as the lab knowledge recommends),
  then the GPU version, a solo test mode (`?world=<name>&breath=synth`), and
  emulator screenshots.
- The emulator is one managed browser; agents take turns through a lock
  (`mkdir` mutex in the scratchpad, ≤ 10 min per hold). Only one dev server.
- Each reports: what works, Mac-side sim/readback ms, its bench numbers, open
  issues. I review each world's diff before integration.

**Phase D — integration (me)**
- Tune crossfades, the key journey and the overall brightness/loudness arc.
- Full 16-minute run in the emulator with your recording replayed: ECS state
  sampled every 10 s, a filmstrip, console clean, no audio clipping (an
  AnalyserNode peak meter in the HUD stats).
- Headset checklist for you: fps per world from the HUD, comfort, sound levels.

At every checkpoint I report what works, what I verified and how, what I'm
unsure of, and what you need to test in the headset.

## 8. Open questions for you

1. **LJ code**: I found no Lennard-Jones code on this Mac. Is it somewhere
   else (another repo, a gist)? Otherwise I'll write the crystal kernel fresh on
   the sop-gpu pattern.
2. OK to deviate from the brief where noted: high-pass before PCA;
   `setVisibility(v)` instead of `crossfadeIn/Out`; dip-crossfades visually.
3. Agent mode (headless) for the dev session, because the other session is
   running. Fine?
