/**
 * Creature detection for sound, on the CPU every ~0.5 s: bin a subsample of
 * the packed readback into a coarse per-species grid, flood-fill dense cells
 * into blobs ("creatures"), track them by nearest centroid and report
 * form / split / merge events. Pure TS, no allocation per call except the
 * contact-pair Sets' internal growth.
 */
import { CENTER_Y, HALF, SPECIES } from './params.js';

export const AG = 16; // analysis grid per axis
const AG3 = AG * AG * AG;
const ACELL = (2 * HALF) / AG;
const MAXC = 48; // creatures per species
const MATCH_DIST = 0.5; // m
const BORN_AGE = 2;

export type CreatureEventType = 'form' | 'split' | 'merge';
export interface CreatureEvent {
  type: CreatureEventType;
  species: number;
  intensity: number;
  x: number; y: number; z: number;
}

interface Blobs {
  count: Int32Array; // per species
  cx: Float32Array; cy: Float32Array; cz: Float32Array; // [s * MAXC + k]
  mass: Float32Array;
  rad: Float32Array;
  id: Int32Array;
  parent: Int32Array; // matched previous id or -1
  age: Int32Array; // analyses survived
  split: Uint8Array; // born by splitting off a tracked creature
}

function newBlobs(): Blobs {
  const m = SPECIES * MAXC;
  return {
    count: new Int32Array(SPECIES),
    cx: new Float32Array(m), cy: new Float32Array(m), cz: new Float32Array(m),
    mass: new Float32Array(m), rad: new Float32Array(m),
    id: new Int32Array(m), parent: new Int32Array(m), age: new Int32Array(m), split: new Uint8Array(m),
  };
}

export class CreatureTracker {
  private readonly grid = new Uint16Array(SPECIES * AG3);
  private readonly label = new Int32Array(AG3);
  private readonly stack = new Int32Array(AG3);
  private cur = newBlobs();
  private prev = newBlobs();
  private nextId = 1;
  private contacts = new Set<number>();
  private prevContacts = new Set<number>();
  private first = true;
  /** Output of the last analyse(): events, best first (at most maxEvents). */
  readonly events: CreatureEvent[] = [];
  private readonly pool: CreatureEvent[] = [];
  private readonly oldUsed = new Uint8Array(SPECIES * MAXC);
  /** Stats of the last analysis. */
  creatures = 0;
  clusteredFraction = 0;

  constructor(private readonly maxEvents = 2) {
    for (let i = 0; i < 64; i++) this.pool.push({ type: 'form', species: 0, intensity: 0, x: 0, y: 0, z: 0 });
  }

  /**
   * Current creatures as 7 floats each: x, y, z, radius, species, mass, id.
   * Returns the count written (at most max).
   */
  copyBlobs(out: Float32Array, max: number): number {
    const c = this.cur;
    let k = 0;
    for (let s = 0; s < SPECIES; s++) {
      for (let q = 0; q < c.count[s] && k < max; q++) {
        const i = s * MAXC + q, o = k * 7;
        out[o] = c.cx[i]; out[o + 1] = c.cy[i]; out[o + 2] = c.cz[i];
        out[o + 3] = c.rad[i]; out[o + 4] = s; out[o + 5] = c.mass[i]; out[o + 6] = c.id[i];
        k++;
      }
    }
    return k;
  }

  /** packed: 4 x u16 per particle (x, y, z, speed); species = i % SPECIES. */
  analyse(packed: Uint16Array, n: number, stride: number, radius: number): CreatureEvent[] {
    const grid = this.grid;
    grid.fill(0);
    let samples = 0;
    for (let i = 0; i < n; i += stride) {
      const o = i * 4;
      const gx = Math.min(AG - 1, (packed[o] * AG) >> 16);
      const gy = Math.min(AG - 1, (packed[o + 1] * AG) >> 16);
      const gz = Math.min(AG - 1, (packed[o + 2] * AG) >> 16);
      const s = i % SPECIES;
      const c = s * AG3 + gx + AG * (gy + AG * gz);
      if (grid[c] < 65535) grid[c]++;
      samples++;
    }
    const perSpecies = samples / SPECIES;
    // Density threshold relative to the mean over the cells inside the garden sphere.
    const mean = perSpecies / Math.max(8, (4 / 3) * Math.PI * Math.pow(radius / ACELL, 3));
    const dense = Math.max(3, Math.ceil(4 * mean));
    const minMass = Math.max(8, Math.round(0.012 * perSpecies));

    // Swap buffers.
    const t = this.prev; this.prev = this.cur; this.cur = t;
    const cur = this.cur;
    let total = 0, clustered = 0;
    for (let s = 0; s < SPECIES; s++) {
      cur.count[s] = 0;
      const base = s * AG3;
      const label = this.label;
      label.fill(0);
      for (let c0 = 0; c0 < AG3; c0++) {
        if (label[c0] || grid[base + c0] < dense) continue;
        // Flood fill (6-connected).
        let sp = 0, mass = 0, sx = 0, sy = 0, sz = 0, cells = 0;
        this.stack[sp++] = c0;
        label[c0] = 1;
        while (sp > 0) {
          const c = this.stack[--sp];
          const x = c % AG, y = ((c / AG) | 0) % AG, z = (c / (AG * AG)) | 0;
          const w = grid[base + c];
          mass += w; sx += x * w; sy += y * w; sz += z * w; cells++;
          for (let d = 0; d < 6; d++) {
            const nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0);
            const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
            const nz = z + (d === 4 ? 1 : d === 5 ? -1 : 0);
            if (nx < 0 || ny < 0 || nz < 0 || nx >= AG || ny >= AG || nz >= AG) continue;
            const nc = nx + AG * (ny + AG * nz);
            if (label[nc] || grid[base + nc] < dense) continue;
            label[nc] = 1;
            this.stack[sp++] = nc;
          }
        }
        if (mass < minMass) continue;
        clustered += mass;
        const k = cur.count[s];
        if (k >= MAXC) continue;
        const idx = s * MAXC + k;
        cur.cx[idx] = -HALF + (sx / mass + 0.5) * ACELL;
        cur.cy[idx] = CENTER_Y - HALF + (sy / mass + 0.5) * ACELL;
        cur.cz[idx] = -HALF + (sz / mass + 0.5) * ACELL;
        cur.mass[idx] = mass / Math.max(1, perSpecies);
        cur.rad[idx] = Math.cbrt((3 * cells) / (4 * Math.PI)) * ACELL;
        cur.count[s] = k + 1;
        total++;
      }
    }
    this.creatures = total;
    this.clusteredFraction = samples > 0 ? clustered / samples : 0;

    // Track: match each creature to the nearest previous one of its species.
    const prev = this.prev;
    this.oldUsed.fill(0);
    let ne = 0;
    const evs = this.pool;
    for (let s = 0; s < SPECIES; s++) {
      for (let k = 0; k < cur.count[s]; k++) {
        const idx = s * MAXC + k;
        let best = -1, bd = MATCH_DIST * MATCH_DIST;
        for (let q = 0; q < prev.count[s]; q++) {
          const pi = s * MAXC + q;
          const dx = cur.cx[idx] - prev.cx[pi], dy = cur.cy[idx] - prev.cy[pi], dz = cur.cz[idx] - prev.cz[pi];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bd) { bd = d2; best = pi; }
        }
        cur.parent[idx] = best;
        if (best >= 0 && !this.oldUsed[best]) {
          this.oldUsed[best] = 1;
          cur.id[idx] = prev.id[best];
          cur.age[idx] = prev.age[best] + 1;
          cur.split[idx] = prev.split[best];
        } else {
          cur.id[idx] = this.nextId++;
          cur.age[idx] = 0;
          cur.split[idx] = best >= 0 && prev.age[best] >= 2 ? 1 : 0;
        }
        // Announce a creature once it has persisted (~1 s): filters tracker flicker.
        if (cur.age[idx] === BORN_AGE && !this.first && ne < evs.length) {
          const e = evs[ne++];
          e.type = cur.split[idx] ? 'split' : 'form';
          e.species = s;
          e.intensity = Math.min(1, 0.35 + cur.mass[idx] * 6);
          e.x = cur.cx[idx]; e.y = cur.cy[idx]; e.z = cur.cz[idx];
        }
      }
      // Previous creatures that vanished: a soft 'split' (dissolve).
      for (let q = 0; q < prev.count[s]; q++) {
        const pi = s * MAXC + q;
        if (this.oldUsed[pi] || this.first || prev.age[pi] < 4 || ne >= evs.length) continue;
        const e = evs[ne++];
        e.type = 'split';
        e.species = s;
        e.intensity = Math.min(0.6, 0.2 + prev.mass[pi] * 3);
        e.x = prev.cx[pi]; e.y = prev.cy[pi]; e.z = prev.cz[pi];
      }
    }

    // Contacts between creatures of different species: new contact = merge.
    const tmp = this.prevContacts; this.prevContacts = this.contacts; this.contacts = tmp;
    this.contacts.clear();
    for (let s = 0; s < SPECIES; s++) {
      for (let s2 = s + 1; s2 < SPECIES; s2++) {
        for (let k = 0; k < cur.count[s]; k++) {
          const a = s * MAXC + k;
          for (let k2 = 0; k2 < cur.count[s2]; k2++) {
            const b = s2 * MAXC + k2;
            const dx = cur.cx[a] - cur.cx[b], dy = cur.cy[a] - cur.cy[b], dz = cur.cz[a] - cur.cz[b];
            const lim = 0.7 * (cur.rad[a] + cur.rad[b]);
            if (dx * dx + dy * dy + dz * dz > lim * lim) continue;
            const key = (cur.id[a] & 0xffff) * 65536 + (cur.id[b] & 0xffff);
            this.contacts.add(key);
            if (!this.first && cur.age[a] >= BORN_AGE && cur.age[b] >= BORN_AGE && !this.prevContacts.has(key) && ne < evs.length) {
              const e = evs[ne++];
              e.type = 'merge';
              const big = cur.mass[a] >= cur.mass[b];
              e.species = big ? s : s2;
              e.intensity = Math.min(1, 0.4 + (cur.mass[a] + cur.mass[b]) * 4);
              e.x = 0.5 * (cur.cx[a] + cur.cx[b]); e.y = 0.5 * (cur.cy[a] + cur.cy[b]); e.z = 0.5 * (cur.cz[a] + cur.cz[b]);
            }
          }
        }
      }
    }
    this.first = false;

    // Keep the best few: merge > form > split, then intensity. (Insertion sort, ne is small.)
    const rank = (e: CreatureEvent) => (e.type === 'merge' ? 2 : e.type === 'form' ? 1 : 0) + e.intensity * 0.5;
    for (let i = 1; i < ne; i++) {
      const e = evs[i];
      let j = i - 1;
      while (j >= 0 && rank(evs[j]) < rank(e)) { evs[j + 1] = evs[j]; j--; }
      evs[j + 1] = e;
    }
    this.events.length = 0;
    for (let i = 0; i < Math.min(ne, this.maxEvents); i++) this.events.push(evs[i]);
    return this.events;
  }
}
