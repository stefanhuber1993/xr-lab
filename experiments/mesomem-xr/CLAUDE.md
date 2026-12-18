# MesoMem XR

Experiment-specific notes for Claude. Lab-wide rules are in the root CLAUDE.md.

## Goal

An AR replica of the user's lammps-live MesoMem demos (https://github.com/stefanhuber1993/lammps-live):
- MesoMem beads (Sillano, Marrink & Idema): one-particle-thick membrane, each bead with a director. Three pair terms: van der Waals (4-2 core + cos^2ζ attraction), tilt, splay, weighted by w(r); also c0 and splay_symmetry.
- Scene 1 "Patch 6+1" (done): 7 beads in a hex patch in front of you. Pinch a bead to move it and tilt its director with your wrist; open hands are soft colliders.
- Scene 2 "Assembly" (first version): 1500 beads fill the room box (scanned planes, else 3×2.4×3 m around you) as a gas; σ is chosen so the density matches the repo box (1500 in 20³ σ³), clamped to 7–20 cm. Room planes are the walls (the user changed the plan from periodic to room-bounded).
- Scene 3 "Sheet" (first version): 24×24 hex sheet (a = 0.8), periodic in x,y, at waist height centred on you, drawn with 5×5 periodic copies (coarse spheres) and distance fog; an opaque dark dome hides the passthrough ("VR" inside the AR session). Hands and grabs use the minimum image, so you can touch any copy.
- UI panel (UIKitML): scenes, play/pause, reset, recenter, −/+ rows for kT, k_tilt, k_splay, ζ, c0, steps/frame, live energy read-out.

## Architecture (src/mem/)

- `sim.ts` CPU MD: forces + torques analytic, Langevin BAOAB on positions and director angular velocity (ω ⊥ n), cell list for N ≥ 96 with per-axis periodicity, speed caps (vmax 6 σ/τ, ωmax 25) against hand impulses.
- `scenes.ts` initial configurations + per-scene defaults (kT, σ in metres, drawn diameter, inertia).
- `membrane-system.ts` glue: placement (local σ frame, world = origin + Ry(yaw)·σ_m·local), hands → local frame, interpolated over MD sub-steps, pinch grab = translational + angular springs to the hand pose, hand colliders.
- `sim-gpu.ts` WebGPU engine (Assembly + Sheet; Patch stays on the CPU): one compute pass per frame, per sub-step `pre` (kick·drift·O·drift·wrap·walls) and `force` (O(N²) pair loop tiled through workgroup memory + hands + grabs); closing half-kick merged into the next kick. Readback (pos, dir, energies, v²) one frame late into the shared MembraneSim arrays. Keep in sync with sim.ts and applyExternal.
- `hands.ts` copied from event-horizon (+ grip quaternion, thumb–index gap).
- `view.ts` InstancedMesh + ShaderMaterial replicating lammps-live's bead shading (theme.py colours, render_style DEFAULT_STYLE lighting). `images` offsets in `update()` are there for periodic copies.
- `membrane-component.ts` MembraneSim: every tunable + `stat*` read-outs (statCentroid is world m).
- `tools/check-ff.ts` Node harness: finite-difference force/torque check, NVE drift, patch stability. Run: `node_modules/.bin/esbuild experiments/mesomem-xr/tools/check-ff.ts --bundle --platform=node --outfile=/tmp/x.js && node /tmp/x.js`.

## Decisions and findings

- Room walls: copied event-horizon's `room.ts` (XRPlane → one-sided finite rectangles, refreshed every 36 frames). Beads are pushed out and their normal velocity reflected (restitution 0.8). Without a scan only the floor, except in Assembly, where the fill box itself becomes the walls. Not used in the sheet.
- Frame is world = origin + Ry(yaw)·Rx(tilt)·σ·local (tilt −90° for the sheet).
- The panel is the child of a yellow grab bar (`panel-handle`, OneHandGrabbable + DistanceGrabbable). It is placed once when XR starts (front-left, low) and never moved by scene changes (user request).
- CPU cost: 1500 beads ≈ 2.2 ms/step on the Mac (Node), sheet 576 beads ≈ 1.3 ms/step; Assembly defaults to 2 steps/frame. PE/bead goes −2.3 → −2.6 in 300 τ (tools/bench.ts). WebGPU would be the next speed-up.
- User on the Quest: style good, hand pushing works, Sheet smooth, Assembly (CPU, 1500) laggy → WebGPU.
- WebGPU check (headless emulator): Assembly kT_kin 0.199 at kT 0.2, PE/bead −2.15 → −2.64 in ~20 s at 12 steps/frame; Sheet PE −3.66, kT 0.021. Not yet measured on the Quest.
- Walls and the grab handle are still unverified in the emulator.

- Forces and torques match finite differences to 1e-9; NVE drift 6e-4 over 100 τ (dt 0.005). The 7-bead patch holds at kT ≤ 0.1, evaporates at 0.3.
- Drawn bead diameter is 1σ (repo particle_radius 0.5). The repo's patch "bead_diameter 2" is only for the rotational inertia I = 0.4 (kept). The user rejected 2σ-drawn beads and the first home-made colouring; the shader now copies the repo (blue poles 122,165,217; yellow equator 247,225,122, band |cos| < 0.30; white dot cos > 0.954; sky + sun + Blinn + fresnel + curvature AO + half ACES). The repo's SSAO, contact shadows and depth-edge outline are screen-space passes; the outline is approximated as a dark ring at r/R > 0.9.
- σ = 0.10 m for the patch (10 cm beads).
- Reaching to pinch knocked the patch away: thumb and index stop colliding once their gap is < 6 cm. Before the speed caps, a hand sweep blew the patch apart (centroid 26 m away).
- The free patch follows and rotates around a grabbed bead (nothing anchors it). A "pin rim" option could come later.
- The UIKit font has no −, ·, –, ζ, ₀, τ glyphs: use ASCII.
- Dev port 8083 (8081 is event-horizon's).
- Not yet seen in the headset. The new shader was not visually checked after the rewrite (the Mac was overloaded).

- Assembly box shrunk (user: overwhelming): ±1.25 m around the user horizontally, top at eye − 0.25 m (shoulders), min 1 m; always a wall, drawn as faint edges (`view.cage`). Bead σ adapts to the smaller volume.
- Panel handle: short horizontal bar (7 cm) under the panel, panel child at y 0.315 so they don't overlap.
