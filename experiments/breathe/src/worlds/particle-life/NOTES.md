# World 3: Particle Life Garden (notes)

## Files
- `params.ts` constants, breath -> parameter map, matrix seeds and drift (pure TS)
- `gpu.ts` WGSL: clear / binInt / force per substep, dense cell grid (cell = RMAX)
- `sim-cpu.ts` same equations on the CPU: harness reference and no-WebGPU fallback (N=1536)
- `creatures.ts` blob detection + tracking for sound
- `index.ts` the World (render, readback, audio)
- Harness: `tools/particle-life-check.ts`

## Model
- 5 species (species = i % 5), N = 12288 on GPU (scaled by ctx.quality, radius
  scaled to keep density), soft sphere R = 1.35 m centred 2.8 m above the eyes.
- Kernel (x = r/RMAX, RMAX = 0.2 m): x < BETA (0.4): REPEL (20) * (x/BETA - 1);
  else a_ij * triangle. Attraction is multiplied by `attract * min(1, NSAT/nb)`
  (NSAT = 80, nb = neighbours within RMAX): crowding saturation. Without it
  3D blobs collapse to >300 particles per 0.2 m cell and overflow the buckets.
- v = v * 0.5^(dt/tHalf) + k * F dt + Langevin noise; soft radial wall k = 20;
  |v| <= 1.2 m/s. One substep per frame (dt = frame dt, max 1/30 s).
- Breath (smoothstep of level): k 0.25 -> 0.7, tHalf 0.25 -> 0.45 s,
  attract 0.15 -> 1.0, noise 0.12 -> 0.03 (exhale -> inhale).
- Matrices: mulberry32(seed), a_ii in [0.3, 1], others in [-1, 1].
  Seeds [11, 3, 23, 8, 13, 17] picked by the harness; hold 40 s, blend 20 s.
  Rejected: 5 and 31 (collapse, bucket overflow), 42 and 7 (weak clustering).
- Readback: 4 x unorm16 per particle (x, y, z in the +-1.8 m cube, speed) = 8 B,
  used directly as a normalized vertex attribute (96 KB/frame at 12k).

## Harness (CPU reference, synthetic breath, 10 s period)
- 4 seeds x 30 s and 6 seeds x 30 s at N=3072 (same density): no NaN, bounded.
  Pair-clustering index (local density / uniform) inhale vs exhale:
  11: 3.5 vs 1.7, 23: 5.5 vs 1.8, 3: 4.2 vs 1.8, 8: 3.9 vs 1.8, 13: 4.6 vs 1.9, 17: 5.1 vs 1.9.
- Drift run, N=6144, 70 s, all seeds: clusterIdx 5.8 (inhale) vs 2.0 (exhale),
  creatures 43 vs 28, 57-76 % of particles in blobs at inhale peaks; clustering
  rises and falls with every breath and grows over the run. vrms 0.09 m/s
  (exhale) to 0.45 m/s (inhale). Max cell occupancy 340 at the densest
  inhale (CAP now 128: a few % of particles go unseen there; harmless).
- Raw tracker events ~12/s; the world keeps only the best one per 0.5 s
  analysis (merge > form > split), so <= 2 events/s reach the engine.

## Sound
- `form` (pluck, oct 4) when a new blob persists ~1 s, `split` (pluck, oct 5)
  when a blob splits off a tracked one or a tracked blob dissolves,
  `merge` (bell) on first contact of blobs of different species.
  degree = species, position = blob centroid.
- Drone: brightness 0.25 + 0.45 level + 0.3 clustered fraction; energy = vrms / 0.35 m/s.

## GPU cost (estimate, not measured)
- ~12k x (~250 candidate pairs in gas, ~1000+ in blobs) ~ 5-12 M pair checks per
  frame. Guess 1.5-3 ms on Quest 3. Knobs: N_GPU, RMAX (cell size), NSAT.
  Measure with ?bench / the perf HUD.

## Unverified
- WGSL never compiled (no browser in this session). A compile error falls back
  to the CPU sim with a console warning '[particle-life] WebGPU setup failed'.

## Round 2 (art + interaction)
- Look (render.ts, look.ts): caustic dome (r 30 m, fbm-ish warp, light from above),
  1800 marine-snow points drifting down from 3-14 m, particles with core + halo,
  bioluminescent twinkles (gl_VertexID hash), white speed rims (dark-field),
  membranes = wobbling ring sprite per tracked creature (<= 48, smoothed by id),
  pipette ring at the ray point. 4 draws, all additive, uVis shared.
- Movements (25 s blends): 0 Shallows (teal, caustics), 65 Bloom (amber/rose,
  big halos), 130 Abyss (electric on black), 195 Dark-field microscope (gold/white rims).
- Controller (free one): ray point closest to the garden centre (1.5-6 m out).
  Passive pull 0.12 m/s^2 + glow; trigger/squeeze > 0.2 -> pull 1.0*pinch within
  0.9 m (stops inside 0.3 m); |v| > 0.9 m/s -> current along v (<= 2.5 m/s^2,
  decays 0.7 s) within ~0.7 m. Events feed (pluck), current (swoosh).
- Belly jitter > 0.3 -> ripple shell from the centre (0.9 m/s, decays 1.2 s),
  twinkle shimmer, +noise. Event ripple (bell chord). Top of each breath: tide (pad).
- Overflow fix: NSAT 120 -> 80, CAP 128 -> 160. Harness (N=3072, 30 s): max
  cell 90-102, overflow 0, clustering 4.2-4.3 inhale vs 1.8-1.9 exhale.
  Pipette run: ~1000 particles gather within 0.35 m, flick scatters them, no NaN.

## Round 3 (feel the breath)
- Direct zero-lag layer from e = smoothstep(level): render scale about the garden
  centre 0.76 -> 1.26 (particles + membranes; membranes also contract slightly vs
  the garden on inhale), luminance 0.5 -> 1.3 (+0.25 soft glow held at the top),
  point size 0.85 -> 1.15, dome gradient and caustics 0.45 -> 1.2.
- Exhale wave: a luminous shell travels out from the centre over the exhale
  (radius 0.15 -> 2.45 m, ease-out, amplitude sin(pi * phaseProgress)), brightens,
  enlarges and whitens particles it passes, and continues as a widening ring
  around the zenith on the dome.
- Snow and caustics move on breath-paced time (rate 0.35 -> 1.35): slow, still on exhale.
- Sim wall radius breathes 0.88 -> 1.12 R; exhale attraction 0.15 -> 0.35 so creatures
  persist (harness: in blobs 45 % exhale vs 60 % inhale, clusterIdx 2.3 vs 3.5-4.5, no overflow).
- More saturated, well-separated species palettes in all four movements. Event gains x0.65.
