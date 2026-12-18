# Murmuration notes

## Files
- `params.ts` breath -> flock parameters (`flockParams(g)`), constants, seed, uniform packing.
- `gpu.ts` WGSL clear / bin / boidStep (ping-pong pos/vel, hash cell list as sop-gpu:
  2^16 buckets, CAP 12, 27 cells with duplicate-bucket check, max 20 neighbours) and
  8-byte packing (unorm16 xyz in box [-80,-20,-80]+[160,100,160], oct heading 8+8 bit).
- `sim-cpu.ts` CPU reference, same equations; also the no-WebGPU fallback (1200 boids).
- `analysis.ts` subsample stats (centroid, RMS spread, polarisation, mean-heading turn
  rate, speed from displacement, 3-means) for sound.
- `render.ts` dusk dome (r = 150 m, BackSide, unlit gradient by angle to +Y, dithered) and
  instanced dark chevrons decoded from the packed readback in the vertex shader
  (face the viewer, wing flap, min size ~0.7 deg).

## Model
Acceleration = align kA(<v_nb> - v) + cohesion kC<d_nb> + separation kS sum(-d/(d^2+0.01)) (r < 0.9 m)
+ ABC flow field kN (divergence-free, drifting phases, 1/f ~ 11 m) + gather kG (c - p)
+ swirl kW (tangential round the vertical axis) + soft ellipsoid wall + speed spring; |a| <= 30,
speed clamped to [0.5, 2] x speed0. Neighbour radius 1.8 m = cell size.
g = breath.level smoothed with tau 0.6 s. Inhale (g -> 1): kA 2.6, kC 1.3, kG 0.22 g^2,
kW 1.5, walls 16 x 7 m; exhale (g -> 0): kS 5, kN 4, walls 32 x 12 m, no gather.

## Harness (tools/murmuration-check.ts, level = 0.5 - 0.5 cos(2 pi t / 10))
| N | phase window | RMS spread | angular RMS from zenith | polar |
|---|---|---|---|---|
| 4096 | just after peak | 5.6 m | 20 deg | 0.76 |
| 4096 | just after trough | 17.0 m | 40 deg | 0.74 |
| 8192 | just after peak | 6.3 m | 21 deg | 0.70 |
| 8192 | just after trough | 15.8 m | 40 deg | 0.69 |

No NaNs, y stays in 10.5..44 m, speed 5-10 m/s (never freezes), mean neighbours 12-20.
The flock lags the breath by ~2-3 s (gathering takes time); that reads as natural.
CPU harness uses dt = 1/36; GPU uses ~1/72 per frame.

## Sound
- drone: brightness = 0.25 + 0.55 density + 0.2 g, energy from mean speed.
  density = (16 m - spread) / 11 m.
- `turn` (swoosh): mean-heading angular rate > 0.5 rad/s with polarisation > 0.3, 4 s cooldown
  (harness: ~1 per 6-10 s at 4k).
- `gather` (bell): density > 0.72 while level > 0.7; re-arms below 0.45 (about once per breath).
- `cluster` (pad): k-means every 1 s; every 6 s one of the 3 clusters plays degree 0/2/4 by
  height rank. Event positions are the flock direction pulled in to 5 m (the engine's inverse
  distance model would make 27 m nearly silent).

## GPU cost (estimate, not measured)
8192 boids, 1 substep per frame: 3 dispatches (clear 64k buckets, bin, step). The step is
<= 20 accepted neighbours but scans up to 27 x 12 slots: similar to sop-gpu per particle,
estimate 0.5-1 ms on Quest 3. Readback 64 KB/frame. Render: 16k tiny triangles + one dome.
If too slow: lower N_GPU or quality, or CAP to 8.

## Round 2: "ink and dusk"
- Dome: ink-wash cloud bands (4-octave value-noise fbm projected on a high plane, domain
  warped, stretched into horizontal strokes, drifting), warm lit rims towards the sun,
  washi grain. Palette keyframes (render.ts KEYS) golden dusk -> rose -> blue hour -> night
  over EVO_SECONDS = 230 s; sun starts ~43 deg off zenith and sets; stars + moon from evo 0.62.
- Birds: chevron + faint trail streak (one draw, 4 triangles/bird). Ink at dusk -> pale
  moonlit silver at night so they keep reading. Trail length grows with evo and on exhale;
  flap speed up with breath velocity and belly jitter.
- Slow sim evolution: flock centre wanders +-7 m; blue-hour movement adds a wide vortex.
- Controller = hawk (a big chevron where the ray meets the flock's depth, 10-55 m):
  passive flee radius 5 m (k 8); trigger/grip -> radius 10 m, k 42 -> the flock splits round
  it. Flick (|v| > 1.1 m/s, 1.3 s cooldown) -> expanding shockwave shell (16 m/s, 2.5 s).
  Belly jitter -> fine turbulence (kJit = 9 x jitter, 4x the flow frequency) + sky shimmer.
- Events added: hawk (pluck, low), shock (swoosh), flutter (pluck, high, quiet).
- Harness: hawk at the centroid empties a 5 m sphere (27 -> 0 sampled boids at 4k);
  shockwave + jitter: no NaN, bounded.

## Round 3: "feel my breath" (zero-lag layer)
- index.ts breathLayer(): e = smoothstep(level). The bird vertex shader draws every boid at
  C2 + (p - C) * S, with C = the sim centroid (smoothed 1.5 s), S = 1.30 -> 0.72 (exhale -> inhale),
  C2 pulled 65 % towards the zenith axis and 4 m closer on inhale, 5 m farther on exhale.
  The sim keeps its slower gather/unfurl underneath.
- Top of breath: warm luminous edge on the outer birds (uGlow, smoothstep(0.55..1) of level,
  0.4 s ease) + a gathered glow at the sky zenith. Night: the glow turns silver-blue.
- Exhale: trails lengthen (+3 m, + 2 m x falling velocity), a soft ring of light travels from the
  zenith out to the edge of view over the exhale (phaseProgress), clouds lit in the ring.
- Sky luminance x0.62 (out) .. x1.12 (in); cloud rims 0.5x .. 1.5x.
- Hawk is drawn through the same transform; its sim-space point is inverse-mapped so it
  stays on the controller ray.
- Fixed a crease at the horizon: cloud projection used max(h, 0); now a smooth max.
