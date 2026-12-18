# Protein Dynamics: pull a titin polyprotein apart with your hands

An AR (passthrough) app for **Meta Quest 3** built on **IWSDK 1.2** (Meta's
Immersive Web SDK). A coarse-grained protein simulation runs live on the
headset's GPU through **WebGPU compute**. You grab any amino acid with your hands
or controllers, pull, feel it through the controller haptics, hear domains rip
and refold, and watch a live force–extension curve. It was built in roughly one
afternoon (2026-12-16), with Claude writing the code.

![Pulling the chain: both termini held, the end domains unfolding](media/protein-pulling-still.png)

Videos: [`media/protein-unfolding.mp4`](media/protein-unfolding.mp4) (5 s) and
`media/protein-unfolding-15s.mp4` (15 s, 1080p, no chart or panel).

---

## 1. The protein: titin I27

- **Titin** is the largest protein in the human body (~34,000 residues, ~1 µm
  long). It runs through every sarcomere and acts as the muscle's passive spring.
- **I27** (PDB **1TIT**) is one of its immunoglobulin-like domains: **89
  residues**, a β-sandwich of two sheets.
- The **mechanical clamp** is the parallel pair of strands **A′ and G**. When the
  termini are pulled, the hydrogen bonds between them must all shear at the same
  time, which makes I27 mechanically strong. AFM (atomic force microscopy)
  measures **~200 pN** unfolding forces at nm/s pulling speeds.
- The app builds a **polyprotein (I27)ₙ**, like the AFM constructs: `n` copies of
  the domain joined N→C by a 3.8 Å linker bond. The default is **4 domains = 356
  beads**. Each copy is turned about the chain axis by the golden angle, so the
  chain doesn't look stamped.
- The Cα trace is in `src/protein/i27-structure.ts`.

## 2. The simulation: SOP model, Brownian dynamics

This is the **Self-Organised Polymer (SOP)** model of Hyeon, Dima & Thirumalai,
*Structure* 14, 1633 (2006), the model behind SOP-GPU. It uses **one bead per
Cα**. Units are Å and kcal/mol; 1 kcal/(mol·Å) = 69.48 pN.

| Term | Pairs | Potential | Parameters |
|---|---|---|---|
| Bonds | \|i−j\| = 1 | harmonic ½k(r−r₀)² | k = 20 kcal/(mol Å²), r₀ from the PDB |
| Native contacts | \|i−j\| > 2, r₀ < 8 Å in the PDB | LJ 12-6: εh[(r₀/r)¹² − 2(r₀/r)⁶] | εh = 1.5 kcal/mol |
| Non-native | \|i−j\| ≥ 2 | soft wall εl(σ/r)⁶, cut at 2σ | εl = 1 kcal/mol, σ = 3.8 Å |

With 4 domains there are **1,020 native contacts**. Native contacts only exist
inside a domain.

**Dynamics:** overdamped Langevin (Brownian) dynamics:

    x(t+dt) = x(t) + (dt/ζ)·F + sqrt(2 kT dt/ζ)·ξ

with mobility dt/ζ = 0.025 Å²/(kcal/mol) and kT = 0.6 kcal/mol at 310 K. The
temperature can be changed live. Time is **not calibrated** to real seconds.
Pulling in VR is many orders of magnitude faster than AFM, so the force peaks
are higher than the experimental ~200 pN. Rupture force grows with loading rate
(Bell–Evans).

**Deviations from textbook SOP, and why:**
- **Harmonic bonds instead of FENE.** FENE's divergence at r → R₀ blew up at the
  large Brownian steps that interactive pulling needs.
- **The model melts near ~800 K**, far above a real protein, because it has no
  water and no side chains. The story panel says so.

**Extra forces for interaction:**
- **Pins:** up to 4 harmonic springs from chosen beads to moving targets (2
  hands + 2 AFM tips). Each target moves linearly across a batch of substeps.
  - Hand spring 0.6 kcal/(mol Å²) ≈ 420 pN/nm.
  - AFM "cantilever" 0.35 ≈ 240 pN/nm.
  - Every pin force is **capped at 20 kcal/(mol Å) ≈ 1,400 pN**, so a fast hand
    can't blow up the chain.
- **Home spring:** a weak spring (0.05 kcal/(mol Å²)) on the centre of mass, so a
  released chain drifts back. While a hand pushes the protein, home follows the
  hand.
- **Refold assist ("funnel"):** after you let go, a long-range pull acts on
  stretched native contacts, −εf·tanh((r−r₀)/w) with εf = 0.06 and w = 8 Å. It's
  a time-lapse bias: the chain refolds in seconds instead of ms-to-minutes.
- **Hand colliders:** finger and palm bones become capsules (and each controller
  a sphere) that push beads out. A flat hand shoves the protein. Colliders switch
  off while pinching, about to pinch, or holding.

**Readouts** (all ECS fields, readable with `npx @iwsdk/cli ecs query`):
- largest pin force (pN);
- extension (end-to-end distance minus native, Å);
- **Q**, the fraction of native contacts intact;
- steps/s and adaptive substeps;
- which residue each hand holds.

## 3. The GPU engine (WebGPU compute)

The GPU engine is in `src/protein/sop-gpu.ts`. The CPU reference implementation
is `src/protein/sop-model.ts`, and the benchmark compares the two.

**One time step = 3 compute dispatches** in one compute pass:
1. **clear**: zero the spatial-hash bucket counters.
2. **bin**: each bead atomically appends itself to its cell (cell edge 2σ, the
   repulsion cutoff).
3. **force + update**: per bead, compute 2 bonds, its fixed native-partner list
   (CSR format), and the beads in the 27 neighbouring cells, then take the
   Brownian step.

That makes the work **O(N) per step**, the same neighbour-list idea as LAMMPS
and SOP-GPU. The first version used an O(N²) all-pairs kernel and ran at 16 fps
on the Quest.

**Substeps:** many substeps (up to 256) are batched into one submit per frame.
The batch size adapts to the frame time: it shrinks by ×0.85 when a frame takes
longer than 1/80 s and grows by ×1.02 otherwise, so physics yields to
rendering.

**Hybrid architecture**, because IWSDK can't render with WebGPU:
- IWSDK always creates a WebGLRenderer, so the engine owns a separate GPUDevice.
- WebGL and WebGPU can't share buffers, so after each batch the positions (16 B
  per bead) are copied into a staging buffer and read back asynchronously.
- One batch is in flight at a time, so physics never queues ahead of rendering.
- What you see is up to one frame behind the simulation.

## 4. The demo as it runs on the Quest 3

The default scene is **4 I27 domains = 356 beads (Cα), 1,020 native contacts**,
simulated on the GPU.

Steps per frame are **adaptive**: at most `substeps` = 100, at least 4. The
count grows ×1.02 per frame while frames take under 1/80 s and shrinks ×0.85
when they take longer. Measured on the Quest 3 in an immersive AR session over
USB, foveation off, with the earlier simpler rendering (before the ink outline,
chart and story panel were added):

| Chain | fps | Steps per frame (settled) | Steps/s | GPU busy |
|---|---|---|---|---|
| **4 domains, 356 beads (the demo)** | **85–87** | **~40–48** | **~1,600–1,850** | ~81% |
| 16 domains, 1,424 beads | 83–86 | ~48 | ~1,830 | ~83% |
| 64 domains, 5,696 beads | 86–88 | ~37 | ~1,370 | ~86% |
| 8 domains, before the cell list (O(N²) kernel) | 16 | — | — | saturated |

**What this means:**
- Inside the app, steps per frame hardly depend on chain size. Up to ~1.4k beads
  the limit is the frame budget left after rendering, not the bead count.
- The demo could hold 16 domains at the same speed. 4 is the default because it
  reads well and fits the room.
- **Not yet measured:** the current build, with the outline, chart and story
  panel. Expect somewhat fewer steps per frame. The adaptive controller trades
  physics for frame rate, so the frame rate should hold.

The videos in `media/` don't show headset speed. They were rendered in the
emulator with 256 substeps × 2 steps per video frame (~512 steps/frame), so the
pull completes within the clip.

## 5. Benchmark results

Run them in the app with the **Benchmark** button, or
`ecs set-component … runBenchmark true` and then read `benchmarkReport`. One
chain, simulation only, no rendering:

| Beads (domains) | Quest 3 GPU | Quest 3 CPU | GPU speed-up | Mac GPU | Mac CPU | GPU speed-up |
|---|---|---|---|---|---|---|
| 89 (1) | 3,645 | 5,514 | ×0.7 | 6,806 | 11,000 | ×0.6 |
| 356 (4) | 3,370 | 1,249 | ×2.7 | 6,229 | 2,466 | ×2.5 |
| 1,424 (16) | 2,828 | 293 | ×9.6 | 5,093 | 551 | ×9.2 |
| 5,696 (64) | 2,237 | 70 | **×32** | 4,028 | 138 | ×29 |
| 11,392 (128) | 1,086 | 36 | ×30 | 3,036 | 70 | ×43 |

The numbers are steps per second. Quest 3 = Snapdragon XR2 Gen 2 / Adreno 740,
Quest Browser. Mac = the development laptop's Chromium.

**What the numbers say:**
- **Small systems: the CPU wins.** At 89 beads the GPU is slower: each step costs
  a fixed dispatch overhead (~0.3 ms) whatever its size. The GPU starts to pay
  off at a few hundred beads.
- **GPU throughput is nearly flat up to ~5k beads**, then falls once the GPU
  saturates. The CPU falls roughly as 1/N.
- **In the app with rendering:** 64 domains (5,696 beads) at **86 fps and ~1,370
  steps/s**, about 16 steps per frame.
- **Rendering costs more than physics.** The first look, clearcoat beads with
  shadows, used ~81% of the GPU on its own. The shader-built cartoon tube without
  shadows is what freed room for the simulation.
- **Readback is negligible** at these sizes: 5.7k beads × 16 B ≈ 90 KB per frame.
- **Earlier replica experiment** (many independent single-domain chains, one
  workgroup each): GPU ×74 over CPU at 128 replicas on the Mac. For 1 replica
  the two tied, again because of dispatch overhead.

**Rules of thumb for Quest 3 + WebGPU** (extrapolated: about 8 million
bead-steps per second while rendering at 72–90 fps):

| Workload | Interactive limit |
|---|---|
| Coarse-grained or short-range particles, ≥10 steps/frame | ~5–10k particles |
| Same, 1–2 steps/frame | ~50k particles |
| All-atom MD | a few thousand atoms is possible, but at fs timesteps nothing visible happens. **Timescale is the wall, not FLOPs.** |
| Particle effects without physics | 100k–1M+ |
| AI models | small networks are fine (classifiers, small ML potentials). LLMs (0.5–1.5B, 4-bit, perhaps 5–15 tok/s) fight rendering for ~50 GB/s of shared memory bandwidth; WebGPU can't reach the NPU. Run LLMs in the cloud. |

Possible 2× compute speedup not used yet: `shader-f16`, i.e. half-precision
floats in WGSL.

## 6. What IWSDK not supporting WebGPU costs

- **Two GPU APIs.** Data takes the GPU → CPU → GPU round trip every frame, which
  adds one frame of display lag.
- **No zero-copy and no GPU-driven rendering.** We can't draw straight from the
  simulation buffer, and can't use compute for culling or indirect draws.
- **The two APIs contend** for the GPU without any coordination.
- **The upside:** IWSDK's WebGL path in XR is mature (multiview stereo,
  foveation). WebGPU in WebXR only shipped in **Quest Browser 156 (Nov 2026)**.
- **Verdict:** a negligible cost at ~6k beads. It becomes a wall at ~50–100k+
  particles, or when you want simulation and rendering to share one buffer.
  Options then: wait for IWSDK, patch its renderer creation, or switch to
  three.js's `WebGPURenderer` + TSL and lose IWSDK's tooling.

## 7. Rendering and experience

- **Goodsell-inspired cartoon** (`protein-view.ts`):
  - The whole tube is built in the vertex shader: a Catmull-Rom spline through
    the Cα positions, fed by small float textures.
  - It blends from a round coil to a flat β-ribbon with arrowheads.
  - "Sheetness" = native secondary structure × local Q, so strands melt into
    coil as you pull and flatten again as the domain refolds.
  - Flat pastel colour per domain, cel shading, and an ink outline drawn with
    the inverted-hull trick.
- **Contacts tell the story:**
  - invisible while relaxed;
  - warm white under load (1.1–1.5 r₀);
  - a flash on rupture;
  - coral "reaching" threads while broken but close (< 2.2 r₀);
  - vermilion heat on unfolded parts;
  - the A′/G clamp glows gold in chapters 2–3.
- **Force–extension chart** above the chain (`force-chart.ts`): each peak is one
  domain giving way.
- **Sound** (`sonify.ts`, WebAudio): rip, tick, and a refold chime.
  **Haptics:** controller pulses on grab and rupture.
- **Story panel** (`story.ts`), 6 chapters: meet titin → read the fold (clamp) →
  pull (sawtooth) → let go (folding funnel) → heat (denaturation) → under the
  hood (benchmark).
- **Controls:** temperature in units of body heat, display smoothing (averages
  out thermal jitter over ~0.15 s), hand push on/off, AFM auto-pull, reset,
  benchmark, chart on/off (`showChart`).

## 8. Code map

```
iwsdk.config.json            AR mode, hand tracking, emulator = Quest 3
public/scenes/main.iwsdk.scene.json   Protein entity (all parameters), panel, lights
src/index.ts                 World.create + system registration
src/components.ts            component manifest (Protein, …)
src/panel.ts                 UIKit control panel wiring
src/protein/
  i27-structure.ts           1TIT Cα coordinates, residue names
  sop-model.ts               topology builder, parameters, CPU reference engine
  sop-gpu.ts                 WGSL kernels + WebGPU engine (cell list, CSR, pins)
  protein-component.ts       Protein ECS component: inputs + readouts
  protein-system.ts          backend choice, hands/grab/colliders, AFM, haptics, benchmark
  protein-view.ts            shader-built cartoon tube, contacts, events
  force-chart.ts             live force–extension plot
  sonify.ts                  WebAudio cues
  story.ts                   the 6 chapters
```

All simulation inputs and readouts live in the `Protein` component. Change them
live, without code edits:

```sh
npx @iwsdk/cli ecs find  --input-json '{"withComponents":["Protein"]}'
npx @iwsdk/cli ecs set-component --input-json '{"entityIndex":13,"componentId":"Protein","field":"domains","value":16}'
npx @iwsdk/cli ecs query --input-json '{"entityIndex":13,"components":["Protein"]}'
```

## 9. Running it

```sh
npm install
npm run typecheck                         # also run before every test
npx @iwsdk/cli dev up --ai-mode agent     # headless; or --ai-mode collaborate to watch
```

On the Quest 3 over USB:

```sh
adb reverse tcp:8081 tcp:8081
```

Then open `https://localhost:8081/` in Quest Browser. On the same Wi-Fi network,
use the network URL from `npx @iwsdk/cli dev status` and accept the local
certificate warning.

## 10. Lessons learned

**Physics and GPU**
- Pick the model for the question. A harmonic elastic network can't unfold;
  breakable native contacts (SOP) can. All-atom MD is limited by timescale, not
  by GPU power.
- GPU compute pays off only at scale: below ~300 beads, dispatch overhead
  dominates. Batch many substeps per submit.
- Neighbour lists (cell list + fixed native list) turn O(N²) into O(N). That was
  the difference between 16 fps and 86 fps with 16× more beads.
- On Quest the GPU budget is shared, and rendering eats it first. Keep shading
  simple (no shadows, no clearcoat) so physics has room.
- WGSL gotchas: `active` and `target` are reserved words. Shader errors show up
  only at runtime in the browser console; `tsc` doesn't see them. TypeScript also
  needs a `Float32Array<ArrayBuffer>` (not `ArrayBufferLike`) for
  `writeBuffer`.

**Measuring on Quest**
- Measure on the device: the Mac/emulator was smooth while the Quest ran at
  16 fps.
- Unplug USB (use ADB over Wi-Fi) for honest numbers, because a charger raises
  the clock ceilings.
- Foveated rendering blurs the periphery, so keep the subject centred when
  judging visuals.
- Headless emulator frame rates mean nothing; use `browser profile` or the
  device.

**Agentic XR development with IWSDK**
- What works well: ECS state is readable and writable from the CLI/MCP, IWER
  (the emulator) is scriptable (controllers, hands, XR sessions), headsets pair
  over ADB, and the bundled API reference matches the installed version.
- Bottlenecks:
  - device-only performance;
  - a headset that must be worn and tracking;
  - things only a human can judge (feel, beauty, comfort, foveation);
  - context size on long sessions;
  - small CLI schema errors.
- Improvements: add a WGSL validator (e.g. naga) to `typecheck`, make a
  one-command Quest benchmark, use smaller files, and commit checkpoints.

**Making videos of it** (how `media/` was produced)
1. Run headless with `dev up --screenshot-width 1920 --screenshot-height 1080`.
2. Enter emulated XR and set mono view and FOV with `xr set-device-state`.
   Orientations must be quaternions there.
3. Pause the ECS. Per frame: move the controllers, `ecs step` (two calls so the
   asynchronous GPU batch completes), `browser screenshot`. Join the frames with
   ffmpeg.
4. **The IWER grip point is ~5 cm behind the controller origin** (controller
   +z). Offset the controllers by that, or the grabs miss.
5. Turn `handPush` off before grabbing, or the controller colliders push the
   termini away.
6. For a fast 5–15 s pull, raise `substeps` to 256 so the chain keeps up.
7. Hide the panel (`Visibility.isVisible`) and the chart (`showChart`) for clean
   shots.

## Status / next ideas

- Not yet verified on the Quest: the outline + chart + story build (the headset
  had lost tracking).
- Ideas: `shader-f16`, a sequential sawtooth at slower hand speeds, multi-user
  sessions, an in-headset benchmark HUD.
