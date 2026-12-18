# Breathe

Experiment-specific notes for Claude. Lab-wide rules are in the root CLAUDE.md.
The full design is in PLAN.md (architecture, World interface, audio, per-world briefs).

## Goal

A meditative VR experience. The user lies on their back with one controller on
the belly; breathing drives four worlds (crystal, murmuration, particle life,
fractal forest), light and music. 4 × 4 min, slow crossfades, fade to black.

## Status (2026-12-18, evening)

- All four worlds built (subagents, one per folder, each with a Node CPU harness
  in tools/<world>-check.ts and a NOTES.md), round 2 = per-world art style,
  slow 4-min evolution, free-controller interaction (ray point + trigger/grip +
  flick), fast belly-jitter layer. Generative music bed (src/audio/bed.ts) per world.
- Emulator: all four compile and run, 60 fps, simMs crystal 3.7 / murmuration 1.9 /
  particle-life 3.8 ms. NOT yet measured on the Quest (crystal compute is the risk).
- User verdict on headset: breath detection works perfectly; first visuals "boring".
- Free hand tracking is used opportunistically for the non-belly side (index tip +
  pinch) if the Quest reports a hand there; untested on device.

## How to run / test

- Dev server: port 8085, started headless with `npx @iwsdk/cli dev up --ai-mode agent`
  from this folder. `.active` belongs to another session: drive breathe with
  the CLI from this folder (`../../node_modules/.bin/iwsdk ...`), not the MCP tools.
- Breath tests (Node, no browser): `npm run test -w experiments/breathe`.
- Analyse a recording: build `tools/analyze-recording.ts` with esbuild (see its
  header) and run it on `recordings/<session>.json`.
- URL params: `?mode=xr|seated|desktop`, `?breath=sensor|pacer|synth|replay:<name>`,
  `?world=<i|id>`, `?worldMin=<min>`, `?debug=1`, `?rec=0`.
- Everything is drivable through the `BreatheState` component (entity 1):
  `breathMode`, `startCount`, `skipCount`, `recenterCount`, `worldIndex`,
  `worldDuration`, `xfadeDuration`, `calibrateDuration`, `showHud`, `showPlot`,
  `brightness`, `masterGain`. Read-outs: stage, level, phase, rate, depth,
  confidence, source, trackingLossPct, fps, simMs, particles, voices, audioPeak.
- Desktop keys: Space start, N next, R recenter, H HUD, P plot, M pacer, D download recording.

## Decisions and findings

- Breath pipeline (src/breath, pure TS): validity -> offset-absorbed effective
  position (gaps, jumps and moves faster than breathing are frozen out, so
  the filters never see a step) -> 50 Hz grid -> HP 0.05 Hz per axis -> PCA
  (20 s) -> LP (rate-adaptive 0.4-1.0 Hz) -> mean/RMS normalisation with
  soft clip -> blend with pacer by confidence -> one phase detector (velocity
  Schmitt + noise-aware excursion + 0.8 s dwell) on the final level.
- HP before PCA (approved deviation): on raw positions drift dominates the covariance.
- Fixed 0.7 Hz LP lagged 306 ms at 30 bpm and miscounted slow breaths at
  1.5 mm jitter; the rate-adaptive cutoff fixed both. Synthetic results:
  lag 0-194 ms over 4-30 bpm, no false flips up to 1.5 mm white jitter;
  breaks at 2 mm (then confidence drops and the pacer takes over).
- Event invariants: inhaleStart/exhaleStart strictly alternate, and peak/trough too;
  a hold that resumes the same direction fires nothing.
- WGSL: `target` is a reserved word.
- `this.input` on an IWSDK system is IWSDK's input manager: don't shadow it.
- Each CLI call takes ~3 s (direct binary) or ~9 s (npx) on the loaded Mac.
- A source edit reloads the page and resets all state (and ends an XR session).
- Pauses (end-expiratory pause, box breathing): the high-passed level relaxes
  during a pause, so phase detection from d(level)/dt fired inhales 1.7-3.4 s
  early. Phase now uses the derivative of the low-passed position (no HP),
  which is ~0 in a pause. Onset now +0.6..0.9 s late, never early; threshold
  0.15 x sinusoid peak velocity. Found via an emulator recording.
- The IWER emulator reports every controller pose as emulatedPosition=true:
  set BreatheState.trustEmulated=true to test the sensor path there.
- HandsState (world.ts): free controller pos/vel/ray/trigger/grip in the sky frame
  plus bellyJitter (belly velocity band-passed 0.7-6 Hz, 1.5 cm/s = 1) for fast reactions.
- WebGPU default limit: 8 storage buffers per stage (crystal hit 9). WGSL needs
  parentheses when mixing * and ^.
- Crystal: start T 0.85, kAlways 0.004 -> crystallises at ~60-90 s (was 105-150 s).
- Round 3 ("feel my breath", after headset feedback that worlds did not follow the
  breath enough): sims lag 2-3 s, so every world now has a zero-lag shader layer
  driven by smoothstep(level): whole-scene scale ±20-35 %, luminance ±40-60 %,
  sky breathes too, a held glow at the top, a long outward wave/petal fall on exhale.
- Crystal "weird after first breath": neighbour list rebuilt once per frame but
  atoms could move 0.48 sigma/frame at the speed cap (list skin covers 0.2) ->
  missed pairs, overlaps, ejections. Fixed: vmax 3, list radius 3.0 sigma.
- Free-hand tracking alongside a controller was not picked up on the Quest.
- Crystal round 4 (user wants the physics visible): solid/liquid/gas ladder from the
  harness (solid <=0.55, melts 0.6-0.7, liquid 0.7-0.85, evaporation >0.85); fcc
  (blue) vs hcp (violet) via q4/q6, liquid amber with diffusion trails, gas red;
  opaque shaded beads 0.6 sigma (additive sprites washed into one blob), sigma drawn
  7.2 cm, N 2048, 256-atom fcc seed held cold until 60 s. simMs ~3.6-3.9 in emulator.
