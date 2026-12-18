# Event Horizon

Our solar system, a galaxy or a black hole in your room: 65,000 particles
simulated on the Quest's GPU with WebGPU compute. Sweep the stardust with your open hands, pinch the air to hold
a gravity well in your fingers, grab planets and black holes and throw them,
and pinch with both hands together to forge a new black hole. Black holes
bend the light of the dust behind them (gravitational lensing), swallow
what falls in and fire it back out as jets. Two black holes spiral together,
merge, and send a gravitational wave rippling through the dust. In a scanned
room, everything bounces off your real walls, floor and furniture.

Live: https://stefanhuber1993.github.io/xr-lab/event-horizon/

## How to play

- **Open hand**: your fingers push and sweep the dust (and flick planets).
- **Pinch the air**: a gravity well grows between thumb and index finger; dust
  settles into orbits around your fingertips. Let go to release it.
- **Pinch a planet or black hole**: grab it; let go while moving to throw it.
- **Pinch with both hands close together**: forge a black hole. The longer you
  hold, the heavier it gets. Let go to set it free.
- **Fist**: grab the whole system and move it. **Two fists**: move, turn and
  scale it (like Google Earth VR). **Recenter** puts it back in front of you.
- **Panel presets**:
  - **Solar**: the Sun and eight planets with their real mass ratios, the
    asteroid belt, the Kuiper belt and a shell of comets. It is stable until
    you perturb it.
  - **Black hole**: one big black hole with a thin accretion disk, at eye
    height. Walk around it to watch the lensing change.
  - **Galaxy**, **Binary** (two black holes that merge after ~45 s) and
    **Nebula** (a cloud that settles into a disk; you add the black holes).
- Throws are gentle on purpose: your hand speed is scaled down and capped
  below the local escape speed, so a thrown planet stays in play.

## The physics, honestly

- Solar distances are compressed: r = 0.12 m · (a/AU)^0.45. Orbits are still
  Keplerian, but the planets sit closer together than in reality, so
  Jupiter perturbs Mars visibly. That is a free lesson in how fragile
  orbital spacing is.

- Dust are massless test particles. They feel the planets, black holes,
  your pinch wells and a dark-matter halo, but not each other.
- Planets and black holes are a full N-body system (on the CPU).
- The halo is an isothermal sphere with a core, a = −v0²·r/(r² + rc²). It gives
  a flat rotation curve far out and keeps scattered dust bound.
- The horizon radius scales with mass, as r_s = 2GM/c² does (with a much
  smaller "c"), so the escape speed at the jet base is the same for every hole.
  Jets launch just below it and fall back like fountains.
- Black-hole pairs lose energy with the a⁴ ∝ (t_merge − t) shape of
  Peters' formula. A merger keeps momentum and radiates 5 % of the mass.
- Lensing is the point-mass lens equation, applied per particle in the
  vertex shader: θ± = (θ ± √(θ² + 4θ_E²))/2, including the faint inner image.
