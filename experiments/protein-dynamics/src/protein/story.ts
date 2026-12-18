/**
 * The guided story shown on the control panel. Plain ASCII only: the panel
 * font has no Angstrom, Greek or typographic punctuation glyphs.
 *
 * Arc: meet the molecule -> learn to read its shape -> break it with your
 * hands and feel why it is strong -> let it heal -> melt it -> see the engine.
 */

export interface Chapter {
  eyebrow: string;
  title: string;
  body: string;
  task: string;
  /** Glow the A'/G mechanical clamp strands gold. */
  clamp?: boolean;
}

export const BODY_TEMPERATURE = 310; // K, = "x1.0" thermal energy

export const CHAPTERS: readonly Chapter[] = [
  {
    eyebrow: '1 / 6   MEET TITIN',
    title: 'The spring in your muscles',
    body:
      'Titin is the largest protein in your body: one chain of about 34,000 amino acids, ' +
      'a micrometre long, running through every muscle fibre like a bungee cord. ' +
      'In front of you is a short piece of it: I27 domains, each a chain of 89 amino acids ' +
      'folded into a compact sandwich. Every bead of the tube is one amino acid.',
    task: 'Try it: push it around with an open hand, or pinch a bead.',
  },
  {
    eyebrow: '2 / 6   READ THE FOLD',
    title: 'Arrows, sheets and a clamp',
    body:
      'The flat arrows are beta strands. Neighbouring strands are glued edge to edge by ' +
      'hydrogen bonds into two sheets, packed face to face. Thin tubes are loops. ' +
      "The gold strands, A' and G, are the mechanical clamp: they run side by side in " +
      'parallel, so a pull on the ends must shear all their bonds at once.',
    task: 'Find the gold clamp in every domain.',
    clamp: true,
  },
  {
    eyebrow: '3 / 6   PULL',
    title: 'Feel the sawtooth',
    body:
      'Pinch a bead with each hand and pull slowly, or press AFM pull. The force climbs ' +
      'until a clamp shears, then the whole domain unravels at once and the force drops: ' +
      'one tooth on the chart. Atomic force microscopes measure about 200 pN for I27. ' +
      'Unfolding one domain at a time is how titin absorbs a shock without snapping.',
    task: 'Unfold the domains one by one. Watch the chart above.',
    clamp: true,
  },
  {
    eyebrow: '4 / 6   LET GO',
    title: 'Folding finds its way home',
    body:
      'Release it. Coral threads are native contacts that are broken but close: each one ' +
      'that snaps shut pulls the next pair nearer, so the fold zips itself up. The shape is ' +
      'written in the sequence and found downhill, in an energy funnel. Each domain that ' +
      'refolds rings a note. (Shown sped up: real refolding takes milliseconds to seconds.)',
    task: 'Unfold two domains, let go and listen.',
  },
  {
    eyebrow: '5 / 6   HEAT',
    title: 'Melting a protein',
    body:
      'Heat is random motion: every bead is kicked harder. Press Warmer a few times. Past a ' +
      'tipping point contacts break faster than they re-form and the domains fall apart: ' +
      'denaturation, as when you cook an egg. Cool it and they fold back. This simple model ' +
      'needs far more heat than a real protein, which also has water and side chains.',
    task: 'Warmer until it melts, then Cooler.',
  },
  {
    eyebrow: '6 / 6   UNDER THE HOOD',
    title: 'A lab in a headset',
    body:
      'Each bead is one C-alpha atom. Bonds, native contacts and repulsion act between ' +
      'them, and random kicks stand in for water: Brownian dynamics of the SOP model. ' +
      "The headset's GPU computes thousands of time steps per second, finding neighbours " +
      'through a spatial grid, the same trick big simulation codes use.',
    task: 'Press Benchmark to race the GPU against the CPU.',
  },
];
