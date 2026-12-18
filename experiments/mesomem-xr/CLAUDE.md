# MesoMem XR

Experiment-specific notes for Claude. Lab-wide rules are in the root CLAUDE.md.

## Goal

An AR replica of the user's lammps-live MesoMem demos (https://github.com/stefanhuber1993/lammps-live):
- MesoMem beads (Sillano, Marrink & Idema): one-particle-thick membrane, each bead with a director. Three pair terms: van der Waals (4-2 core + cos^2ζ attraction), tilt, splay, weighted by w(r); also c0 and splay_symmetry.
- Scene 1 "Patch 6+1" (done): 7 beads in a hex patch in front of you. Pinch a bead to move it and tilt its director with your wrist; open hands are soft colliders.
- Scene 2 "Assembly" (todo): 1500 beads in a fully periodic box that self-assemble; periodic images drawn faded around it so it looks infinite.
- Scene 3 "Sheet" (todo): a periodic hex sheet at waist height, tiled to the horizon; opaque VR-like backdrop inside the AR session (render an opaque dome) instead of a separate VR app.
- UI panel (UIKitML): scenes, play/pause, reset, recenter, −/+ rows for kT, k_tilt, k_splay, ζ, c0, steps/frame, live energy read-out.

## Architecture (src/mem/)

- `sim.ts` CPU MD: forces + torques analytic, Langevin BAOAB on positions and director angular velocity (ω ⊥ n), cell list for N ≥ 96 with per-axis periodicity, speed caps (vmax 6 σ/τ, ωmax 25) against hand impulses.
- `scenes.ts` initial configurations + per-scene defaults (kT, σ in metres, drawn diameter, inertia).
- `membrane-system.ts` glue: placement (local σ frame, world = origin + Ry(yaw)·σ_m·local), hands → local frame, interpolated over MD sub-steps, pinch grab = translational + angular springs to the hand pose, hand colliders.
- `hands.ts` copied from event-horizon (+ grip quaternion, thumb–index gap).
- `view.ts` InstancedMesh + ShaderMaterial replicating lammps-live's bead shading (theme.py colours, render_style DEFAULT_STYLE lighting). `images` offsets in `update()` are there for periodic copies.
- `membrane-component.ts` MembraneSim: every tunable + `stat*` read-outs (statCentroid is world m).
- `tools/check-ff.ts` Node harness: finite-difference force/torque check, NVE drift, patch stability. Run: `node_modules/.bin/esbuild experiments/mesomem-xr/tools/check-ff.ts --bundle --platform=node --outfile=/tmp/x.js && node /tmp/x.js`.

## Decisions and findings

- Forces and torques match finite differences to 1e-9; NVE drift 6e-4 over 100 τ (dt 0.005). The 7-bead patch holds at kT ≤ 0.1, evaporates at 0.3.
- Drawn bead diameter is 1σ (repo particle_radius 0.5). The repo's patch "bead_diameter 2" is only for the rotational inertia I = 0.4 (kept). The user rejected 2σ-drawn beads and the first home-made colouring; the shader now copies the repo (blue poles 122,165,217; yellow equator 247,225,122, band |cos| < 0.30; white dot cos > 0.954; sky + sun + Blinn + fresnel + curvature AO + half ACES). The repo's SSAO, contact shadows and depth-edge outline are screen-space passes; the outline is approximated as a dark ring at r/R > 0.9.
- σ = 0.10 m for the patch (10 cm beads).
- Reaching to pinch knocked the patch away: thumb and index stop colliding once their gap is < 6 cm. Before the speed caps, a hand sweep blew the patch apart (centroid 26 m away).
- The free patch follows and rotates around a grabbed bead (nothing anchors it). A "pin rim" option could come later.
- The UIKit font has no −, ·, –, ζ, ₀, τ glyphs: use ASCII.
- Dev port 8083 (8081 is event-horizon's).
- Not yet seen in the headset. The new shader was not visually checked after the rewrite (the Mac was overloaded).
