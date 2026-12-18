# Protein dynamics

Pull a titin I27 polyprotein apart with your hands, in AR on the Quest 3. See
README.md for the science and the user-facing description.

## Model

- Coarse-grained SOP model (Hyeon/Thirumalai) with breakable native contacts, on
  titin I27 (PDB 1TIT). An elastic network model (ENM) was tried first, but a
  harmonic ENM cannot unfold, so it was replaced.
- Harmonic bonds instead of FENE, because FENE was unstable at mobility 0.025.
- After release, a refold-assist funnel bias pulls the chain back toward the
  native state.
- The model melts at about 800 K. Present that honestly as a model limitation.

## GPU implementation

- IWSDK renders with WebGL. A separate WebGPU device runs the simulation (WGSL
  compute), and positions are read back each frame.
- O(N) spatial-hash cell list plus a CSR native-contact list: 3 dispatches per
  step, with adaptive substeps based on frame time.
- The cartoon tube is built in the shader: a Cα spline in the vertex shader,
  with ribbon width from native secondary structure × local Q. No shadows.
- Quest 3 numbers: 5696 beads ran at 2237 steps/s on the GPU (32× the CPU). In
  the app, 64 domains ran at 86 fps and ~1370 steps/s. The earlier O(N²) kernel
  ran at only 16 fps.

## Look and story

- Goodsell-inspired cel-shaded cartoon: pastel colour per domain, an ink outline
  (inverted hull), strand arrowheads, the gold A′/G mechanical clamp, vermilion
  for unfolded heat, and a flash on refold. The user disliked teal-violet.
- Story panel with 6 chapters (`src/protein/story.ts`), a live force–extension
  chart (`force-chart.ts`), and WebAudio rip/chime/tick sounds (`sonify.ts`).
- Hand bone capsule colliders plus a guided push: the home position follows the
  touching hand.
- Defaults: scale 0.003, 4 domains, AFM pullSpeed 6.

## Open

- Not yet verified on the Quest: fps with the outline and the chart, and the
  user's feedback on the visual style.
