# Event Horizon

Experiment-specific notes for Claude. Lab-wide rules are in the root CLAUDE.md.

## Goal

A meditative, playful gravity sandbox in AR for scientists:
- 65k WebGPU dust particles (test particles) around planets and black holes, rendered as additive glowing points, with the room passthrough dimmed 50 %.
- Hands: open hand = joint-sphere colliders that sweep dust and flick bodies; pinch = gravity well; pinch a body = grab and throw; both hands pinching close = forge a black hole.
- Black holes: lensing of the dust in the vertex shader, jets from swallowed dust, inspiral and merger with a GW shell kicking the dust.
- Room: WebXR plane detection (XRPlane entities) as one-sided finite rectangles; virtual 4.4 m box if there is no room scan.
- "Working" = stable scenarios for minutes, hand interactions responsive, and 72 fps on the Quest 3.

## Architecture (src/gravity/)

- `gravity-system.ts` glue; `gravity-component.ts` holds tunables and `stat*` read-outs (query them with `ecs query`).
- `dust-gpu.ts` is one WGSL kernel. All substeps run inside a single dispatch per frame, because the particles are independent and the sources move linearly within the frame. The readback packs x, y, z, heat as unorm16 (8 B per particle), and those bytes are used directly as a normalized Uint16 vertex attribute.
- `dust-cpu.ts` is the same physics in JS (keep in sync), capped at 12k particles.
- `bodies.ts` is the CPU N-body for planets and black holes: mergers, eating, plane and hand collisions.
- `view.ts` holds the shaders: dust with lensing (two draws, primary and secondary images), the black-hole shadow and photon ring, planets and wells.
- `layout.ts` defines the uniform block, shared by both engines.

## Decisions and findings

- Physics is tuned with a Node harness: bundle a TS script that imports the engine modules with esbuild (`node_modules/.bin/esbuild x.ts --bundle --platform=node`), step for 60 s, and print radius percentiles. This found every stability bug faster than screenshots did:
  - The bodies' net momentum made everything drift, so it is zeroed at load.
  - Planets of 0.0005 GM scattered the disk. 0.00015 opens gaps instead.
  - A circumbinary disk must start at ≥ 2.2 × the binary separation.
  - A drag of 0.02/s fed the black hole constantly. Now 0.004/s.
  - Jets at ≥ escape speed filled the room with dust. Now 0.80–0.98 × escape speed, so they fall back like fountains.
  - Without self-gravity a cloud just disperses. Fixed with the halo, plus rotation at 0.8 × the halo's circular speed.
- Hand wells pull black holes at only 8 % strength. At full strength (equivalence principle) one pinch drags the galaxy centre to your hand.
- IWSDK's hand visual is alpha 0 but writes depth: in AR it occludes dust correctly behind your real hand. Keep it.
- The emulator: WebGPU works in the headless managed browser (about 1 ms GPU round trip on the Mac).
- Simulation in a LOCAL frame: world = origin + Ry(yaw)·scale·local, stored in GravityField (origin, yaw, scale), drawn by one Group (`view.frame`). Hands and planes are converted to local each frame, so moving or scaling the system costs nothing.
- AR placement: on entering XR (20 frames later, once the head pose is real), on a preset change and on Recenter, the system is placed level in front of the viewer, 0.3 m below the eyes (the black hole only 0.1 m below, 1 m away, for the edge-on lensed view). A fist grabs the system; two fists translate, yaw and scale it about the point between the hands.
- User feedback 1 (on the Quest):
  - Walls were 1 m off. The cause was the invisible 4.4 m virtual-box fallback (no planes arrived). The box is gone: without a room scan only the real floor is used, and the panel shows the room status.
  - Throws were far too fast. Now the throw is 0.35 × the hand speed and is capped at 0.9 × the local escape speed. Flicks are capped at 0.85 ×.
  - The user wanted a stable solar system and a black-hole showcase. Both are added.
- The emulator can simulate a scanned room: `dev.emulator.environment: "sunlit_living_room"` in iwsdk.config.json gives 15 XRPlanes. Set `showPlanes` to draw them and log their geometry. The plane conversion matched the room.
- Solar tuning: with r ∝ √a, Venus and Earth were 1.5 cm apart and collided, and Mercury fell into the Sun. Now r = 0.12 m·a^0.45 with smaller inner planets, and drag is set per preset (solar 0.0003/s). All 8 planets survive 60 s; Mars wanders (Jupiter is too close in the compressed model).
- Open: not yet measured on the Quest 3 (fps, statGpuMs). Plane detection on the real room is unverified; the panel now shows the room status.

## Next (open, 2026-12-18)

- **Lensing gap bug** (user report: a horizontal band without particles in the black-hole preset). Found so far: the shader in `view.ts` uses Ds − Dl (difference of distances from the eye) as the distance behind the lens and skips when Ds ≤ Dl + r_s, so θE jumps from 0 to √2·r_s/Dl there. Candidate fix: Dls = dot(pv, dB) − Dl (depth along the lens axis), skip when Dls ≤ 0, θE² = 2 r_s·Dls/(Dl·(Dl+Dls)). A numpy replica of the shader is in the session scratchpad (lens.py/lens2.py). From one viewpoint (0.1 m above, 1 m away) both versions look alike, so the gap still needs to be reproduced from the user's viewpoint (eye in the disk plane? from above?) before fixing.
- **Throws:** the user finds the 0.35 × hand-speed gain awkward. Wanted: full hand velocity, capped only at ~1.5 × the local escape speed (the tether brings escapers back), plus visual feedback: an arrow for the real hand direction and speed, and, when capped, a ghost overshoot that retracts to the applied length, so the user sees the throw was registered and limited. Idea: a dotted predicted path while holding a planet (integrate the body in the current field on the CPU).
