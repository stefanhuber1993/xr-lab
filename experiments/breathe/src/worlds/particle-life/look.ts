/**
 * The garden's slow evolution: four "movements" across the ~4 min, blended
 * smoothly (25 s). Shallows -> Bloom -> Abyss -> Dark-field microscope.
 * Pure TS; lookAt() fills a preallocated Look without allocation.
 */
import { SPECIES } from './params.js';

export interface Look {
  /** 5 species colours, linear-ish RGB 0..1. */
  colors: Float32Array;
  deep: Float32Array; // background rgb
  caustic: Float32Array; // caustic light rgb (times amount)
  snow: Float32Array; // marine snow rgb (times amount)
  halo: number;
  membrane: number;
  rim: number;
  size: number;
}

interface Movement {
  colors: number[];
  deep: number;
  caustic: number;
  causticAmt: number;
  snow: number;
  snowAmt: number;
  halo: number;
  membrane: number;
  rim: number;
  size: number;
}

const MOVEMENTS: Movement[] = [
  // Shallows: teal/aqua, sunlit caustics overhead.
  { colors: [0x30d0b0, 0x4a80ff, 0xb0e060, 0xc070ff, 0xffb050], deep: 0x03161f, caustic: 0x4aa0b8, causticAmt: 1.0,
    snow: 0xa0c8d0, snowAmt: 0.6, halo: 0.55, membrane: 0.5, rim: 0.2, size: 1.0 },
  // Bloom: warm amber, rose and violet; membranes and halos swell.
  { colors: [0xffa030, 0xff5080, 0x40c0d0, 0x9a60ff, 0xf0e050], deep: 0x120a18, caustic: 0xb07850, causticAmt: 0.55,
    snow: 0xe0c0a0, snowAmt: 0.8, halo: 0.85, membrane: 0.9, rim: 0.3, size: 1.1 },
  // Abyss: electric bioluminescence on near black, no sunlight.
  { colors: [0x30e0ff, 0xff40c0, 0x5060ff, 0x40ff90, 0xffd040], deep: 0x02040e, caustic: 0x3040a0, causticAmt: 0.15,
    snow: 0x7090ff, snowAmt: 1.0, halo: 1.0, membrane: 1.0, rim: 0.5, size: 1.0 },
  // Dark-field microscope: pale gold/white rims on black, cell-like rings.
  { colors: [0xfff0d0, 0xffb040, 0x80e0ff, 0xd0a0ff, 0xff8070], deep: 0x000000, caustic: 0x000000, causticAmt: 0.0,
    snow: 0xd0c8b0, snowAmt: 0.3, halo: 0.35, membrane: 0.75, rim: 1.0, size: 0.8 },
];
/** Start time (s) of each movement; blends end at these times. */
export const MOVEMENT_STARTS = [0, 65, 130, 195];
const BLEND = 25;

export function newLook(): Look {
  return {
    colors: new Float32Array(SPECIES * 3), deep: new Float32Array(3), caustic: new Float32Array(3), snow: new Float32Array(3),
    halo: 0, membrane: 0, rim: 0, size: 1,
  };
}

const ch = (hex: number, c: number) => ((hex >> (16 - 8 * c)) & 255) / 255;
const mix = (a: number, b: number, f: number) => a + (b - a) * f;

export function lookAt(t: number, out: Look): Look {
  let i = 0;
  while (i + 1 < MOVEMENT_STARTS.length && t >= MOVEMENT_STARTS[i + 1]) i++;
  let f = 0;
  if (i + 1 < MOVEMENT_STARTS.length) {
    const x = Math.min(1, Math.max(0, (t - (MOVEMENT_STARTS[i + 1] - BLEND)) / BLEND));
    f = x * x * (3 - 2 * x);
  }
  const a = MOVEMENTS[i], b = MOVEMENTS[Math.min(i + 1, MOVEMENTS.length - 1)];
  for (let s = 0; s < SPECIES; s++) {
    for (let c = 0; c < 3; c++) out.colors[s * 3 + c] = mix(ch(a.colors[s], c), ch(b.colors[s], c), f);
  }
  for (let c = 0; c < 3; c++) {
    out.deep[c] = mix(ch(a.deep, c), ch(b.deep, c), f);
    out.caustic[c] = mix(ch(a.caustic, c) * a.causticAmt, ch(b.caustic, c) * b.causticAmt, f);
    out.snow[c] = mix(ch(a.snow, c) * a.snowAmt, ch(b.snow, c) * b.snowAmt, f);
  }
  out.halo = mix(a.halo, b.halo, f);
  out.membrane = mix(a.membrane, b.membrane, f);
  out.rim = mix(a.rim, b.rim, f);
  out.size = mix(a.size, b.size, f);
  return out;
}
