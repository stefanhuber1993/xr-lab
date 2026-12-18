# Fractal Forest notes

## Structure
- `growth.ts`: pure TS (no three.js). `ForestSim` owns 6 tree slots × 1024 segments
  (6144 instances total). A tree is generated whole at sprout time (breadth-first, so a
  full block trims the deepest level evenly) into shared typed arrays; afterwards each
  tree is just 4 scalars (growth age, bloom, dissolve start, max depth) → `uTree[6]` uniform.
  Segment i is grown by `clamp((age - birth_i) / dur_i)`, so per frame there is no attribute upload;
  attributes are re-uploaded (update ranges) only for slots that sprouted or were cleared.
- `forest.ts`: 2 draw calls. Branches: InstancedBufferGeometry of an open 6-sided cylinder,
  unlit, tapered (r = 0.05–0.07·0.7^d + 4 mm), facing-ratio core glow. Sprites: one additive
  point per segment = growth-front spark / blossom (terminal tips during bloom) / dissolving mote
  (analytic drift from t0, ~10 s life). Sway: d(p,t) in xz, weighted by (y - rootY)², a function
  of position only, applied to axis points (branches) and sprites, so joints stay joined.
- `tools/forest-check.ts`: Node harness.

## Parameters (growth.ts `P`)
- Growth: age += Δlevel (inhale only, Δlevel>0) × (0.6 + 0.7·depthNorm) × maxAge / 11, so a tree
  needs ~11 full inhales (depthNorm = depth/12 mm, 0.6 if no sensor depth).
- Branching: 2 children (10 % 3), length ratio 0.68–0.74 ± 0.08, spread 24–44°, depth 0..9,
  10 % pruning from depth 4; tropism up + towards (0, 4.8, 0) so canopies close overhead; no branch
  end within 1.6 m of the eyes. Roots on a ring r = 2.6–3.8 m, y ≈ -1.2, lean 0.22–0.37 inward.
- Lifecycle: grow → bloom 14 s → dissolve (tips first, 1 s per depth level + 1.5 s jitter, then
  10 s mote life ≈ 20 s) → rest 3–8 s → sprout at the ring angle furthest from living trees.
- Start is staggered: slot fractions [bloom, .75, .5, .28, .06, empty 18 s].

## Harness (260 s, sinusoidal breath, depth 10 mm)
- 6 bpm: always 4–5 trees growing, 1 dissolving most of the time (no tree growing 0 %, nothing
  fading 12.9 % of time). 2 completed cycles per slot (one slot 1). Max live segments 5766/6144.
  ~100–300 splits per breath (batched into ≤1 'split' note per 0.35 s: ~95 split notes/min),
  ~105–117 events/min total. 0 splits outside inhales.
- 10 bpm: 2–3 cycles per slot, nothing fading 6 % of time.

## Sound
- `split` (pluck): batched; degree = deepest depth in the batch (0..9), at that split's position.
- `bloom` (bell chord 0-2-4): at the mean of the tree's tip positions, degree per slot.
- `dissolve` (bell, release 6 s): 4 notes 1.3 s apart, degrees 9, 7, 5, 3 (descending).
- Drone: brightness = 0.25 + 0.75·canopy fraction, energy = 0.2 + smoothed growth rate.

## Round 2: "enchanted night forest / aurora"
- Seasons over the 4 min (`SEASON_LEN` = 72 s each): spring (pink/white blossoms, motes rise) → summer
  (green-gold leaves) → autumn (amber/red leaves, motes fall and tumble) → winter (frost-blue tips, snow
  motes that twinkle). Branch trunk/mid/tip colours follow the season too. Aurora strengthens towards winter.
- Sky plane (80×80 m at y = 15, discard beyond r = 38 m): 3 aurora curtains with fine rays, faint stars,
  a shooting star every 15–35 s (CPU-timed uniform, emits `star`).
- Fireflies (40 points, CPU spring sim): orbit the canopy; the free controller's ray (closest point to the
  canopy centre, 1.5–6 m out) attracts them gently; the trigger gathers them into a tight swarm (`gather`).
- Controller flick (|v| > 0.8 m/s) → wind gust: xz wind added to the sway field (still position-only, so joints
  hold), decays ~1.6 s, pushes fireflies (`gust` swoosh, ≤ 1 per 1.8 s).
- Belly jitter > 0.25 → shimmer ripple climbing the trees from the roots (~3 s), sprites/aurora brighten
  with jitter (`shimmer` bell). Blossom brightness follows positive breath velocity.
- 4 draw calls total; all materials share one uniforms object.

## Round 3: "feel my breath" (zero-lag breath layer)
- `uBreath` = smoothstep(level), set every frame, drives directly (no sim lag):
  - canopy umbrella: every point is pushed away from its tree's trunk axis by mix(-0.14, +0.40, L) × smoothstep(0.6, 4.5 m, height),
    plus a lift of (L - 0.5) × 0.55 m: a 2 m wide crown opens ~0.8 m outward on inhale and folds in on exhale.
    A function of position per tree (`uAxis[6]` = root xz + trunk slope), so joints stay joined.
  - branch luminance × (0.5 + 0.9 L); growth-tip glow × (0.3 + 0.9 L); blossoms size × (0.65 + 0.7 L), brightness × (0.45 + 0.95 L).
  - aurora × (0.4 + 0.9 L), curtains spread apart and widen with L; a deep-blue sky wash breathes (0.25 + 1.2 L).
  - fireflies rise 2.6 m peak-to-peak with the breath and their orbit widens on inhale.
- Exhale: at each exhale start, a drift of petals (season colour: blossom/leaf/amber/snow) leaves deep tips (depth ≥ 5, fully
  grown; 60 % of terminal tips, 22 % of other deep tips), staggered over 1.5 s, falls ~0.2 m/s and fades within 0.9 × breath period.
  Amount ∝ the depth of the preceding inhale. Separate Points draw over the sprite geometry (5 draws total).
- Growth never stops: slow growth outside inhales (`P.restGrowth` = 0.025 level-units/s); inhales still dominate. A finished tree
  waits for the top of an inhale to bloom (max `P.bloomWait` = 12 s). Split notes are sparse on exhale (≥ 1.5 s apart).
- Harness (10 s breath): 2 cycles per every slot, tree growing 100 % of time, nothing dissolving 10.8 %.
