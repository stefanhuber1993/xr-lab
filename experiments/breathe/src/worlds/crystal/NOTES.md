# World 1: Breathing Crystal: notes

## What it is

Lennard-Jones atoms (reduced units σ = ε = m = 1, drawn with σ = 4 cm) in a soft
spherical wall (R = 18σ = 0.72 m) with a constant pull to the centre (0.1 ε/σ),
centred 2.3 m above the eyes. Langevin thermostat; breath sets the temperature:

    T_i = T_base(t) + heat · (coreHeat + (1 − coreHeat) · surf_i)
    heat = 0.4 · level^1.5                       (inhale heats)
    surf_i = 1 − clamp((coord_i − 4)/6, 0, 1)    (low-coordinated = surface: gets all the heat)
    dT_base/dt = −(0.0025 + 0.012 · calm · [exhale]),  T_base: 1.15 → floor 0.33
    calm = 0.35..1 from breath rate (≥ 14 bpm → 0.35, ≤ 6 bpm → 1), smoothed over ~5 s

So: start as warm amber gas; calm slow exhales cool it step by step; it condenses
(~60–90 s) and crystallises (~2–2.5 min); after that every inhale melts and
evaporates the surface (15–25 % of the solid atoms turn liquid/amber, hot atoms
fly off) and the exhale refreezes it.

## Files

- `params.ts`: all constants + `TempController` (breath → T).
- `sim-cpu.ts`: CPU reference (same equations, Verlet list), also the no-WebGPU
  fallback (384 atoms, 3 steps/frame; will not crystallise within 4 min, just glows).
- `gpu.ts`: WGSL. Per frame one pass: clear, bin (16³ direct grid, 2.5σ cells),
  build Verlet list (r < 2.9σ, ≤ 143 neighbours), `substeps` × force/Langevin
  (ping-pong), q6, order. Readback of `out` (x, y, z, bonds + speed) via ReadbackRing.
- `q6.ts`: Steinhardt q6 (13 real components, coefficients shared by CPU and WGSL).
- `visuals.ts`: atoms (iridescent rim sheen), bonds (LineSegments indexed by the
  read-back solid bonds, sharing the atoms' vertex buffer), lance cursor, nebula dome
  (nebula per vertex on a 64×32 sphere, stars per pixel), palette keyframes.
- `analysis.ts`: every 0.5 s, union-find of solid atoms → largest crystal; sound logic.
- Harness: `tools/crystal-check.ts`.

## Order parameter

q6 vectors from neighbours < 1.35σ; bond i–j is solid-like if ĉ_i·ĉ_j > 0.7
(ten Wolde); atom is solid-like with ≥ 7 such bonds. Harness check: q6 single
bond 1.000, fcc 0.575, hcp 0.485, random 12 neighbours 0.281 (textbook values).
Colour: `smoothstep(2, 9, bonds)` mixes amber gas → blue → blue-white (12 bonds).

## Harness (N = 3000, 720 steps/s = 72 fps × 10 substeps, dt 0.008 → 5.8 τ/s)

Breath = 0.5 − 0.5 cos(2πt/10) (6 bpm). No NaN in any run; max radius ≤ 19.7σ
(wall at 18σ, wallK 6); rg of the condensed state 7.0σ (sphere ≈ 0.7 m across).
Tuning runs (start T 0.6, same breath):

| floor | coreHeat | solid at 90 s | solid at 135 s (inhale peak / exhale trough) |
|---|---|---|---|
| 0.36 | 0.30 | 1448 | 1750 / 2371 (26 % melts per breath) |
| 0.30 | 0.30 | 2348 | 2027 / 2406 |
| 0.30 | 0.12 | 2352 | 2080 / 2385 |

Hot evaporated gas atoms: ~190 at inhale peak vs ~20 at exhale trough once crystalline.
Chosen: floor 0.33, coreHeat 0.25 (between the first two rows). Full run from gas
(start 1.15, final params, 6 bpm): T_base 0.65 at 60 s, 0.39 at 90 s, floor at ~100 s;
largest crystal 25 atoms at 105 s, 1521 at 120 s, 1929/2484 at 135/150 s (inhale
peak 1736 vs exhale trough 2175 solid atoms; hot gas 150 vs 28). No NaN, max r 19.4σ.
Lance stress test (LANCE=1, heat/cool spot, 2.5 σ/τ kicks every 2 s, N 800): stable, max r 19.1σ.

At 12 bpm (period 5 s) calm ≈ 0.6, so cooling is slower (T_base 0.65 at 90 s vs 0.39).

## Cost estimate (not measured on a Quest yet)

Per frame for 3072 atoms: one 27-cell scan (~430 candidates/atom) to build the
list, then 10 × ~110 list entries for forces, plus two list passes for q6/order:
~1.9k pair evaluations per atom per frame ≈ 6 M per frame. protein-dynamics ran
~1 G candidate tests/s on the Quest 3, so guess 4–6 ms/frame at 10 substeps:
**over the 3 ms budget**. Adaptive substeps (4..14) back off when the readback
ring stays busy; the conductor's quality scale can drop N to 1536. Fewer
substeps slow sim time, so the crystal arrives later. Bench on the headset.

## Round 2: style, interaction, fast layer

- Movements (palette keyframes at 0 / 70 / 135 / 195 / 250 s, smoothstep between):
  ember gas (amber/rose, warm nebula) → violet condensation → iridescent ice jewel
  (teal nebula, bonds bright) → gold/white jewel with a full star field.
- Controller (free one; `HandsState.left/right`): the point of its ray closest to the
  cluster centre is the lance spot (Gaussian, r = 3.5σ = 14 cm). Aiming within 0.5 m
  of the centre = gentle passive heat (0.06) + cursor; trigger = heat lance (+0.9 T,
  melts and evaporates locally); grip = cold finger (T → 0.12 locally, seeds crystal).
  A flick (|v| > 0.9 m/s) = radial kick up to 2.5 σ/τ within 6σ (shockwave), 0.8 s cooldown.
- Belly jitter: extra heat 0.3·jitter (surface-weighted, decays 0.7/s) + per-atom twinkle.
- Sounds added: lance (swoosh), freeze (bell dyad), shock (swoosh), shimmer (high bell triad).
- GPU: uniform grew to 80 B; `out` is now 2N vec4: atoms, then up to 4 bonded partners
  j > i per atom (as floats, -1 = none). Bonds drawn ≤ 4N segments (~6-9k when crystalline).

## Round 3: feel the breath

- Bug behind "weird after the first breath": the GPU Verlet list is rebuilt once per
  frame, but with vmax 6 and 10 substeps a fast atom moved up to 0.48σ per frame, more
  than skin/2 (0.2σ). Pairs were missed, atoms overlapped, the clamped LJ force threw them
  out at vmax: sparking, jittery motion. The CPU harness rebuilt its list on displacement,
  so it never showed it. Fix: vmax 3 (0.24σ/frame) and list radius 3.0σ (skin/2 = 0.25σ), MAXNB 160.
- Zero-lag layer (shader uniforms from eased level e = smoothstep(level), every frame):
  radial expansion about the centre ±31 % for loose/gas atoms (shell blooms out on inhale,
  rains back on exhale), ±16 % for crystal atoms (thermal-expansion look); loose atoms'
  glow ×0.45..1.35, crystal ×0.75..1.1 and warms at the top; halo sprite 1.3→2.4 m and
  ×0.12..0.57; nebula/sky ×0.55..1.45. Bonds glow most at the bottom of the exhale
  (×0.25 at the top → ×1.35 at the bottom). Each exhale sends a luminous wave outward
  through the cluster (radius 2σ → 22σ over the exhale's phaseProgress).

## Round 4: the physics of the phases, made visible

Phase ladder (harness MODE=ladder: a perfect fcc ball of 3000 atoms with the 0.1 central
pull, heated in 30 τ steps at uniform T; counts at the end of each step):

| T | solid | fcc | hcp | liquid | gas | D_core (σ²/τ) |
|---|---|---|---|---|---|---|
| 0.40 | 2758 | 2196 | 3 | 234 | 8 | 0.0004 |
| 0.50 | 2347 | 2006 | 61 | 614 | 39 | 0.0003 |
| 0.55 | 2011 | 1734 | 118 | 924 | 65 | 0.0004 |
| 0.60 | 1026 | 904 | 91 | 1861 | 113 | 0.0007 |
| 0.70 | 1 | 1 | 0 | 2797 | 202 | 0.026 |
| 0.85 | 0 | 0 | 0 | 2575 | 425 | 0.041 |
| 1.00 | 0 | 0 | 0 | 2306 | 694 | 0.061 |

So: solid ≤ 0.55 (surface premelting from ~0.45), melting 0.60-0.70, liquid droplet
0.7-0.85 (D ≈ 0.03-0.04: an atom wanders ~1σ in ~5 τ ≈ 1 s real time), evaporation
grows from ~0.85. The leftover "solid" atoms at 0.40 are the surface layer (< 11 neighbours).
q4 splits fcc (≥ 0.14) from hcp cleanly: the perfect fcc ball classifies 2196 fcc / 3 hcp.

Temperature: T_i = tBase + heat·(0.15 + 0.55·smoothstep(3, 9, r) + 0.4·surf), heat =
0.45·level^1.5. tBase: start 0.85 → floor 0.30 (quench: nucleation needs ~0.5 Tm), then
the floor rises to 0.40 as the solid fraction goes 0.3 → 0.7 (anneal: domains grow, the
breath's melting front stays at the surface). At the top of a breath the shell (r ≥ 9)
sits at ~0.65-0.8 (liquid), the outermost atoms at ~1.0 (evaporation), the core ≤ 0.47.

Classes (GPU, from time-averaged positions, α = 0.07 per frame ≈ 0.2 s): gas (≤ 3 nbrs,
red-orange sparks), liquid (amber; the interface with 3-6 solid bonds glows brighter: the
melting front), solid other (pale; surface/defects), fcc (ice blue), hcp (violet: stacking
faults / hcp planes show up as violet sheets). Solid atoms are drawn at their averaged
position (crisp lattice, uniform breath scale), others at the current one with a trail
from the averaged position (diffusion = short wandering streaks, gas = long faint ones).
Bonds only between solid-like neighbours, brightest at the bottom of the exhale; a
"snap" ripple of light runs outward along them on every nucleate/grow event. The cluster
group rotates once per ~9 min.

Harness, breath run (N 3000, 6 bpm, from gas at 0.85; counts gas/liquid/solid/fcc/hcp,
averaged at the top of the inhale vs the bottom of the exhale):
- 90 s: nucleation, largest domain 1031. 120 s: one domain of 2531 atoms.
- 150 s: top 170/1381/76/892/480, bottom 36/480/383/1171/932 (fcc:hcp 56:44).
- 210 s after annealing: top 168/1354/83/1049/346, bottom 32/415/430/1425/698
  (largest 2579 = 86 % of all atoms; fcc:hcp 67:33, the hcp fraction keeps falling).
- Every breath: ~1100 solid atoms melt into the liquid shell and refreeze, ~140 boil
  off as gas and condense again. 10 bpm (6 s period) behaves the same (fcc 1092 / hcp 864 at 210 s).

## Round 4b: readable beads, deterministic crystal, cost

- Drawn σ 7.2 cm, centre 2.2 m, N 2048 (cluster ≈ 1.1 m across). Wall 13σ plus a soft
  floor at y = −9σ, so even gas at full breath expansion stays ≥ ~1.4 m from the eyes.
- Atoms are opaque, depth-written, shaded sphere impostors (diameter 0.6σ: gaps show the
  lattice); a faint additive glow only around liquid/gas atoms; bonds/trails additive lines.
- Seed crystal: a 256-atom fcc ball at the centre, held ≤ 0.25 inside r < 5.5σ until 60 s,
  released over 15 s. Harness (2048, 6 bpm): solid 525 at 15 s, 1285 at 30 s, bottom of
  exhale 1587-1675 (≈ 80 %) from 45 s on, top of inhale ~1130-1190; stays after release.
  Without the seed the 2048 cluster nucleated stochastically (often > 100 s).
- Cost: N 3072 → 2048, substeps 10 → 8 (4.6 τ/s), q6/order every 2nd frame, adaptive
  substeps back off when the readback round trip > 5 ms (min 4).
