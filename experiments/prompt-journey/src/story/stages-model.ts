/** Inside the language model: tokens, meaning space, attention, experts, 36 layers; then notes (KV cache) and batching. */
import { Vector3 } from '@iwsdk/core';
import { hash } from '../scene-assets/lib/kit.js';
import { ANSWER, ATTENTION, CAP, CLOCK, GUESSES, HINT, NEXT_USERS, SPACE, TOKENS, TOKEN_IDS, USERS } from './content.js';
import { Blocks, Chip, HOT, IDLE, MiniGpu, RowText, TEAL, TextLine, VIOLET, WEIGHT } from './parts.js';
import { C, Ctx, ease, fract, lerp, OTHERS, span, Stage, Step, V } from './stage.js';
import { Color } from '@iwsdk/core';

const G = CLOCK.gateway, MODEL = 'in het model  ·  inside the model';
const tokenX = (i: number) => -0.5 + i * 0.2;
const POS = new Color('#ff8a2a'), NEG = new Color('#2f7bff'), tmp = new Vector3();

// ------------------------------------------------------------------ tokens and meaning
export class TokenStage extends Stage {
  readonly ratio = 0;
  readonly where = MODEL;
  readonly place = V(0, 0.92, -0.82);
  readonly focus = V(0, 0.3, -0.05);
  private home = SPACE.map(([, x, y, z]) => V(x, y, z));
  private from = TOKENS.map((_, i) => V(tokenX(i), 0.44, 0.06));
  private spot = TOKENS.map((w) => SPACE.findIndex((s) => s[0] === w));
  readonly steps: Step[] = [
    { cap: CAP.tokens, dur: 10, clock: [G + 1, G + 1.5] },
    { cap: CAP.vectors, dur: 11, clock: [G + 1.5, G + 2] },
    { cap: CAP.space, clock: [G + 2, G + 2], pull: { path: [V(tokenX(3), -0.07, 0.12), this.home[0].clone().add(V(0, -0.045, 0.04))], hint: HINT.space } },
    { cap: CAP.constel, dur: 13, clock: [G + 2, G + 2.5] },
  ];
  private chips = TOKENS.map(() => new Chip(0.17));
  private words: Chip[] = [];
  private blocks = new Blocks(130, 0.05);
  private gpu = new MiniGpu(0, -0.02, 0.2, 0.32);

  constructor() {
    super();
    this.add(this.blocks.mesh);
    this.root.add(this.gpu.root);
    this.chips.forEach((k) => { k.mesh.userData.billboard = true; this.add(k.mesh); });
    SPACE.forEach(([w], i) => {
      const k = new Chip(0.145, 0.3, 0.72).set(w, 'plain');
      k.mesh.userData.billboard = true;
      this.words.push(k);
      this.add(k.mesh, this.home[i].x, this.home[i].y + 0.03, this.home[i].z);
    });
  }
  update(c: Ctx): void {
    const g = c.glow, t = c.time, cut = this.at(c, 0), vec = this.at(c, 1), pull = this.at(c, 2), all = this.at(c, 3);
    const down = c.step >= 2 ? 1 : ease(span(vec, 0.82, 0.96)), sky = c.step >= 2 ? 1 : span(vec, 0.88, 1);
    const b = this.blocks;
    b.begin();
    this.chips.forEach((k, i) => {
      // first one closed sentence, then six separate pieces
      const s = ease(span(cut, 0.12, 0.35)), f = this.from[i];
      k.set(TOKENS[i], 'you', cut > 0.5 && c.step < 2 ? `#${TOKEN_IDS[i]}` : '');
      const m = i === 3 ? ease(pull) : ease(span(all, 0.03 + i * 0.05, 0.25 + i * 0.05));
      k.mesh.position.set(lerp(f.x * (0.82 + 0.18 * s), this.home[this.spot[i]].x, m), lerp(lerp(f.y, -0.01, down), this.home[this.spot[i]].y + 0.03, m), lerp(f.z, this.home[this.spot[i]].z + 0.02, m));
      k.mesh.scale.setScalar(lerp(1, 0.68, m));
      if (c.step === 0 && s > 0 && s < 1) g.p(f.x + 0.1, f.y, f.z, 0.08, C.white, Math.sin(Math.PI * s));
      // the vector under each token
      const grow = c.step === 1 ? ease(span(vec, 0.04 + i * 0.06, 0.3 + i * 0.06)) * (1 - ease(span(vec, 0.74, 0.86))) : 0;
      for (let r = 0; r < 14; r++) {
        if (r / 14 >= grow) continue;
        const v = (hash(i * 31 + r * 3 + 5) - 0.5) * 2;
        b.put(f.x, 0.375 - r * 0.0225, f.z, 0.035 + 0.1 * Math.abs(v), 0.018, 0.014, v > 0 ? POS : NEG, 0.35 + 0.65 * Math.abs(v));
      }
    });
    b.end();
    // the space: groups of related words
    this.words.forEach((k, i) => {
      const seen = ease(sky * 1.6 - 0.6 * hash(i));
      k.mesh.visible = seen > 0.05 && !(this.spot.includes(i) && (c.step > 2 ? all > 0.2 : SPACE[i][0] === 'lucht'));
      k.mesh.scale.setScalar(seen);
      const h = this.home[i];
      g.p(h.x, h.y, h.z, 0.022 + 0.004 * Math.sin(t * 3 + i), this.spot.includes(i) ? C.amber : OTHERS[SPACE[i][4] % 3], seen * 0.9);
    });
    // neighbours: thin dotted links inside a group
    if (sky) for (let i = 0; i < SPACE.length; i++) for (let j = i + 1; j < SPACE.length; j++) {
      if (SPACE[i][4] !== SPACE[j][4]) continue;
      const a = this.home[i], z = this.home[j], strong = i === 0 && pull > 0.8;
      for (let k = 1; k < 7; k++) { tmp.lerpVectors(a, z, k / 7); g.p(tmp.x, tmp.y, tmp.z, 0.006, strong ? C.amber : C.white, (strong ? 0.9 : 0.22) * span(sky, 0.5, 1)); }
    }
    // the sentence as a constellation
    if (c.step === 3) for (let i = 0; i < 5; i++) {
      const a = this.home[this.spot[i]], z = this.home[this.spot[i + 1]], on = span(all, 0.4 + i * 0.06, 0.5 + i * 0.06);
      for (let k = 0; k < 30 * on; k++) { tmp.lerpVectors(a, z, k / 30); g.p(tmp.x, tmp.y, tmp.z, 0.011, C.amber, 0.45 + 0.4 * Math.sin(k * 0.6 - t * 6)); }
    }
    this.gpu.root.visible = c.step === 1 && vec < 0.8;
    if (this.gpu.root.visible) this.gpu.update(g, t, 0.9, 0, 0);
  }
}

// ------------------------------------------------------------------ the transformer
const LAYERS = 36, STACK_H = 0.5;
export class TransformerStage extends Stage {
  readonly ratio = 0;
  readonly where = MODEL;
  readonly place = V(0, 0.92, -0.8);
  readonly focus = V(0.1, 0.56, 0.1);
  readonly steps: Step[] = [
    { cap: CAP.stack, dur: 13, clock: [G + 2.5, G + 3] },
    { cap: CAP.attention, dur: 19, clock: [G + 3, G + 3.4] },
    { cap: CAP.mlp, dur: 16, clock: [G + 3.4, G + 4] },
    { cap: CAP.climb, clock: [G + 4, CLOCK.total - 12], pull: { path: [V(0.1, 0.02, 0.17), V(0.1, 0.02 + STACK_H, 0.17)], hint: HINT.climb } },
  ];
  private chips = TOKENS.map(() => new Chip(0.17));
  private pct = TOKENS.map(() => new Chip(0.1, 0.4, 0.75));
  private blocks = new Blocks(420, 0.05);
  private gpu = new MiniGpu(0, -0.03, 0.22, 0.32);
  private guess = new TextLine(640, 420, 0.42);
  private tags = [new TextLine(640, 130, 0.28), new TextLine(640, 130, 0.28)];
  private layer = -1;

  constructor() {
    super();
    this.add(this.blocks.mesh);
    this.root.add(this.gpu.root);
    this.chips.forEach((k, i) => this.add(k.mesh, tokenX(i), 0.06, 0.1));
    this.pct.forEach((k) => { k.mesh.userData.billboard = true; this.add(k.mesh); });
    this.add(this.guess.b.mesh, 0.47, 0.3, 0.12);
    this.tags[0].set([['1  overleggen · confer', 54, '#12062e'], ['attention', 46, '#12062e']]);
    this.tags[1].set([['2  nadenken · think', 54, '#041430'], ['MLP, 128 experts', 46, '#041430']]);
    this.add(this.tags[0].b.mesh, 0.62, 0.24, 0.05);
    this.add(this.tags[1].b.mesh, 0.62, 0.38, 0.05);
  }

  /** 36 pairs of plates: attention (violet) and MLP (blue). `at` = lit layer, `gap` opens one pair. */
  private stack(x: number, w: number, d: number, h: number, lit: number, y0 = 0, gap = 0): void {
    for (let l = 0; l < LAYERS; l++) {
      const y = y0 + (l / LAYERS) * h, on = Math.exp(-((l - lit) ** 2) * 0.35), up = gap * (l > 17 ? 1 : 0);
      this.blocks.put(x, y + up, 0, w, (h / LAYERS) * 0.24, d, VIOLET, 0.5 + 1.8 * on);
      this.blocks.put(x, y + (h / LAYERS) * 0.45 + up, 0, w * 0.97, (h / LAYERS) * 0.24, d + 0.012, WEIGHT, 0.6 + 1.8 * on);
    }
  }

  update(c: Ctx): void {
    const g = c.glow, t = c.time, b = this.blocks, s0 = c.step === 0, p = c.p;
    b.begin();
    const focus = c.step === 1 ? (p < 0.45 ? 4 : 5) : c.step === 2 ? Math.min(5, Math.floor(p * 6)) : 5;
    const single = c.step === 1 || c.step === 2;
    this.gpu.root.visible = single;
    this.tags.forEach((k) => { k.b.mesh.visible = s0 && p > 0.45; });
    this.guess.b.mesh.visible = c.step === 3;

    if (s0) {
      // the whole tower; halfway one layer opens and shows its two parts
      const open = ease(span(p, 0.42, 0.55)) * 0.17;
      this.stack(0, 1.12, 0.16, 0.38, p < 0.42 ? fract(t * 0.3) * 40 - 2 : 99, 0.11, open);
      if (open > 0) {
        const y = 0.11 + 0.19;
        b.put(0, y + open * 0.32, 0.03, 1.15, 0.01, 0.2, VIOLET, 1.5);
        b.put(0, y + open * 0.72, 0.03, 1.15, 0.01, 0.2, WEIGHT, 1.7);
        this.tags[0].b.mesh.position.set(0.02, y + open * 0.32 + 0.028, 0.16);
        this.tags[1].b.mesh.position.set(0.02, y + open * 0.72 + 0.03, 0.16);
      }
      for (let i = 0; i < 6; i++) for (let k = 0; k < 5; k++) { const u = fract(t * 0.25 + k / 5 + i * 0.13); g.p(tokenX(i), 0.08 + u * 0.55, 0.13, 0.028, C.amber, Math.sin(Math.PI * u)); }
    }
    this.chips.forEach((k, i) => {
      const lift = c.step === 3 && i === 5;
      k.set(TOKENS[i], single && i === focus ? 'you' : s0 || lift ? 'you' : 'dim');
      k.mesh.visible = c.step !== 3 || lift;
      if (lift) k.mesh.position.set(0.1, 0.02 + STACK_H * p, 0.15);
      else k.mesh.position.set(tokenX(i), s0 ? 0.03 : 0.1, s0 ? 0.17 : 0.1);
    });
    this.pct.forEach((k, i) => {
      const w = c.step === 1 ? ATTENTION[focus][i] : undefined, q = focus === 4 ? span(p, 0.06, 0.16) : span(p, 0.5, 0.6);
      k.mesh.visible = w !== undefined && q > 0.9 && i !== focus;
      if (k.mesh.visible) { k.set(`${w}%`, 'plain'); k.mesh.position.set(tokenX(i), 0.185, 0.12); k.mesh.scale.setScalar(0.7 + w! / 80); }
    });

    if (c.step === 1) {
      // information flows along arcs from earlier words into the word that looks
      const w = ATTENTION[focus], q = focus === 4 ? span(p, 0.03, 0.14) : span(p, 0.47, 0.58);
      for (let i = 0; i < focus; i++) {
        const x0 = tokenX(i), x1 = tokenX(focus), h = 0.11 + 0.055 * (focus - i), n = 34;
        for (let k = 0; k <= n * q; k++) {
          const u = 1 - k / n, pulse = Math.max(0, Math.sin(u * 14 - t * 5)) ** 3;
          g.p(lerp(x0, x1, u), 0.215 + h * Math.sin(Math.PI * u), 0.1, 0.008 + 0.00055 * w[i], w[i] > 20 ? C.amber : C.violet, 0.12 + w[i] / 130 + pulse * w[i] / 80);
        }
      }
      for (let i = 0; i < 6; i++) b.put(tokenX(i), 0.04, 0.1, 0.165, 0.008, 0.05, VIOLET, i === focus ? 1.6 : 0.5);
      g.p(tokenX(focus), 0.1, 0.1, 0.2, C.amber, 0.12);
      this.gpu.update(g, t, 0.6, 0.8, 0);
    }
    if (c.step === 2) {
      // 128 experts, 4 chosen for each token
      const u = fract(p * 6), up = ease(span(u, 0.05, 0.3)), on = span(u, 0.25, 0.4) * (1 - span(u, 0.85, 1));
      const pick = [0, 1, 2, 3].map((k) => Math.floor(hash(focus * 9 + k * 5 + 3) * 32) + k * 32);
      for (let e = 0; e < 128; e++) {
        const x = -0.6 + (e % 32) * 0.0387, y = 0.31 + Math.floor(e / 32) * 0.058, hot = pick.includes(e);
        b.put(x, y, 0, 0.03, 0.046, 0.03 + (hot ? 0.03 * on : 0), hot && on > 0.05 ? HOT : WEIGHT, hot && on > 0.05 ? 0.4 + on : 0.55);
        if (!hot) continue;
        for (let k = 0; k < 16; k++) {
          const v = k / 16, back = u > 0.6;
          if (!back && v > up) continue;
          const flow = 0.35 + 0.65 * Math.max(0, Math.sin(v * 12 - t * (back ? -7 : 7)));
          g.p(lerp(tokenX(focus), x, v), lerp(0.14, y, v), lerp(0.12, 0.03, v), 0.014, C.amber, flow * (1 - span(u, 0.88, 1)));
        }
      }
      this.gpu.update(g, t, 0.9, 0.9, 0);
    }
    if (c.step === 3) {
      const lit = Math.min(35, Math.floor(p * 36));
      this.stack(-0.12, 0.66, 0.16, STACK_H, lit, 0.02);
      if (lit !== this.layer) {
        if (lit > this.layer && this.layer >= 0) c.ping(Math.floor(lit / 3), 0.09);
        this.layer = lit;
        let k = 0;
        while (k < GUESSES.length - 1 && GUESSES[k + 1][0] <= lit) k++;
        const a = GUESSES[k], z = GUESSES[Math.min(k + 1, GUESSES.length - 1)], u = z[0] > a[0] ? (lit - a[0]) / (z[0] - a[0]) : 0;
        this.guess.set([[`laag · layer ${lit + 1}`, 40, '#b9a5ff'], ['volgende woord? · next word?', 36, '#c5d6ee'],
          ...a[1].map(([w, q]): [string, number] => [w, Math.round(lerp(q, z[1].find((r) => r[0] === w)?.[1] ?? Math.max(2, q * 0.7), u))])
            .sort((m, n) => n[1] - m[1]).map(([w, q], i): [string, number, string] => [`${w}   ${q}%`, i ? 54 : 74, i ? '#dfe9fa' : '#ffc169'])], 'left');
      }
      this.guess.b.mesh.position.y = 0.08 + STACK_H * p * 0.72;
      g.p(0.1, 0.02 + STACK_H * p, 0.13, 0.2, C.amber, 0.3);
    } else this.layer = -1;
    b.end();
  }
}

// ------------------------------------------------------------------ KV cache, batching, paging
const PEOPLE = ['#ff9a2e', '#3fd0c8', '#8f7bff', '#ff6f91', '#6fdc7a', '#e8d25a', '#58a8ff', '#d98cff'].map((h) => new Color(h));
const ROUNDS = 5, BATCH_CYCLES = 5;

export class MemoryStage extends Stage {
  readonly ratio = 0;
  readonly where = 'geheugen en rekenkracht  ·  memory and compute';
  readonly place = V(0, 0.92, -0.8);
  readonly focus = V(0, 0.25, 0);
  readonly steps: Step[] = [
    { cap: CAP.notes, dur: 15, clock: [CLOCK.total, CLOCK.total] },
    { cap: CAP.kv, dur: 20, clock: [CLOCK.total, CLOCK.total] },
    { cap: CAP.batch, dur: 24, clock: [CLOCK.total, CLOCK.total] },
    { cap: CAP.users, clock: [CLOCK.total, CLOCK.total], pull: { path: [V(-0.5, -0.05, 0.16), V(0.5, -0.05, 0.16)], hint: HINT.users } },
  ];
  private seq = [...TOKENS, ...ANSWER.slice(0, 4)];
  private chips = this.seq.slice(0, 7).map(() => new Chip(0.155));
  private kvText = [new TextLine(800, 170, 0.5), new TextLine(800, 170, 0.5)];
  private head = this.seq.flatMap((w) => [0, 1].map(() => new Chip(0.066, 0.42, 0.62).set(w, 'plain')));
  private sums = [new TextLine(768, 210, 0.5), new TextLine(768, 210, 0.5)];
  private rows = USERS.map(() => new RowText(0.9));
  private next = USERS.map(() => new Chip(0.15, 0.28, 0.66));
  private weights = new TextLine(512, 120, 0.26);
  private meter = new TextLine(1024, 150, 0.7);
  private blocks = new Blocks(420, 0.05);
  private gpu = new MiniGpu(0, -0.03, 0.22, 0.32);
  private lastRound = -1;

  constructor() {
    super();
    this.add(this.blocks.mesh);
    this.root.add(this.gpu.root);
    this.chips.forEach((k, i) => this.add(k.mesh, -0.54 + i * 0.18, 0.5, 0.04));
    this.kvText[0].set([['key = label', 60, '#b9a5ff'], ['waar ga ik over? · what am I about?', 42, '#dfe9fa']]);
    this.kvText[1].set([['value = inhoud · content', 60, '#7fe6da'], ['wat vertel ik? · what do I tell?', 42, '#dfe9fa']]);
    this.kvText.forEach((k, i) => this.add(k.b.mesh, i ? 0.3 : -0.3, 0.195, 0.05));
    this.head.forEach((k, i) => this.add(k.mesh, this.gridX(i % 2, Math.floor(i / 2)), 0.5, 0.03));
    this.sums.forEach((k, i) => this.add(k.b.mesh, i ? 0.4 : -0.4, 0.0, 0.05));
    this.rows.forEach((k, i) => this.add(k.b.mesh, -0.27, this.rowY(i), 0.02));
    this.next.forEach((k, i) => this.add(k.mesh, 0.62, this.rowY(i), 0.04));
    this.weights.set([['gewichten', 46, '#9cc8ff'], ['weights', 42, '#dfe9fa']]);
    this.add(this.weights.b.mesh, 0, 0.58, 0.02);
    this.add(this.meter.b.mesh, 0, 0.055, 0.06);
  }
  private gridX(side: number, col: number): number { return (side ? 0.4 : -0.4) + (col - 4.5) * 0.068; }
  private rowY(i: number): number { return 0.51 - i * 0.056; }

  update(c: Ctx): void {
    const g = c.glow, t = c.time, p = c.p, b = this.blocks, k = c.step;
    this.chips.forEach((q) => { q.mesh.visible = k === 0; });
    this.kvText.forEach((q) => { q.b.mesh.visible = k === 0 && p > 0.3; });
    this.head.forEach((q) => { q.mesh.visible = k === 1; });
    this.sums.forEach((q) => { q.b.mesh.visible = k === 1; });
    this.rows.forEach((q) => { q.b.mesh.visible = k === 2; });
    this.next.forEach((q) => { q.mesh.visible = k === 2; });
    this.weights.b.mesh.visible = k === 2;
    this.meter.b.mesh.visible = k === 3;
    this.gpu.root.visible = k !== 3 && k !== 1;
    b.begin();
    if (k === 0) this.notes(c); else if (k === 1) this.compare(p, c); else if (k === 2) this.batch(p, c); else this.pages(p);
    b.end();
    if (k === 0) this.gpu.update(g, t, 0, p < 0.45 ? 0.8 : 0.2, p >= 0.45 ? 0.9 : 0);
    if (k === 2) this.gpu.update(g, t, 0.9, 0.9, 0);
  }

  /** Every token leaves a label and its content in GPU memory. */
  private notes(c: Ctx): void {
    const { p, glow: g } = c;
    this.chips.forEach((q, i) => {
      q.set(this.seq[i], i === 6 ? 'you' : 'dim');
      const x = -0.54 + i * 0.18, a = ease(span(p, 0.2 + i * 0.025, 0.32 + i * 0.025)), fall = ease(span(p, 0.5 + i * 0.03, 0.75 + i * 0.03));
      if (i === 6) return; // the new word has just been written; its note comes next round
      for (const s of [0, 1]) {
        const y = lerp(0.48, 0.39 - s * 0.09, a);
        // tiles stay readable above, a copy travels to the memory chips
        b2(this.blocks, x, y, 0.03, 0.12 * a, 0.055, s ? TEAL : VIOLET);
        if (fall > 0 && fall < 1) for (let k = 0; k < 6; k++) { const u = Math.max(0, fall - k * 0.03); g.p(lerp(x, 0, u), lerp(y, -0.1, u), lerp(0.05, 0.25, u), 0.03, s ? C.cyan : C.violet, 0.9 - k * 0.13); }
      }
    });
  }

  /** Same five words, with and without notes. The totals are simply counted. */
  private compare(p: number, c: Ctx): void {
    const f = Math.min(ROUNDS, span(p, 0.06, 0.8) * ROUNDS), round = Math.min(ROUNDS - 1, Math.floor(f));
    if (round !== this.lastRound) { this.lastRound = round; c.ping(round * 2, 0.12); }
    const total = [0, 0];
    for (let side = 0; side < 2; side++) {
      for (let r = 0; r <= round; r++) {
        const u = f - r, len = TOKENS.length + r, y = 0.44 - r * 0.066;
        for (let col = 0; col < len; col++) {
          const compute = side === 0 || r === 0 || col === len - 1;
          // without notes the columns light up one after another; with notes it is done at once
          const done = side === 0 || r === 0 ? u > ((col + 1) / len) * 0.8 : u > 0.12;
          if (compute && done) total[side]++;
          const pulse = done && u < 1 ? 1.15 : 0.8;
          b2(this.blocks, this.gridX(side, col), y, 0, 0.058, 0.052, !done ? IDLE : compute ? HOT : VIOLET, done ? pulse : 1.5);
        }
      }
    }
    for (const s of [0, 1]) this.sums[s].set([[s ? 'met notities · with notes' : 'zonder notities · without notes', 50, s ? '#b9a5ff' : '#dfe9fa'], [`${total[s]} × rekenen · compute`, 74, '#ffc169']]);
    this.head.forEach((q, i) => { q.mesh.visible = Math.floor(i / 2) < TOKENS.length + round; });
  }

  /** Eight people, one table. The plate of weights passes once per round; every row gains one piece. */
  private batch(p: number, c: Ctx): void {
    const f = span(p, 0.08, 0.97) * BATCH_CYCLES, n = Math.min(BATCH_CYCLES - 1, Math.floor(f)), u = f - n, sweep = ease(span(u, 0.05, 0.6));
    const x = lerp(-0.8, 0.5, sweep);
    if (n !== this.lastRound) this.lastRound = n;
    this.weights.b.mesh.position.x = x;
    USERS.forEach((user, i) => {
      let who = user, have = n;
      const end = user[1].indexOf('✓'), later = NEXT_USERS[i];
      const swapped = end >= 0 && n > end;
      if (swapped) { who = later; have = n - end - 1; }
      const col = PEOPLE[i], y = this.rowY(i), said = who[1].slice(0, have).join(' ');
      this.rows[i].set(swapped && have === 0 ? `＋ ${who[0]}` : who[0], said, `#${col.getHexString()}`);
      b2(this.blocks, -0.755, y + 0.002, 0.02, 0.014, 0.04, col, 1);
      b2(this.blocks, -0.02, y - 0.024, 0, 1.45, 0.0025, IDLE, 2.5);
      const out = u > 0.62, piece = who[1][have] ?? '';
      this.next[i].set(out ? piece : '▯', out ? (i ? 'blue' : 'you') : 'empty');
      if (out && u < 0.75) c.glow.p(0.62, y, 0.06, 0.12, i ? C.blue : C.amber, 1 - span(u, 0.62, 0.75));
      if (sweep > 0 && sweep < 1) c.glow.p(x, y, 0.04, 0.05, i ? C.blue : C.amber, 0.9);
    });
    if (sweep > 0 && sweep < 1) for (let r = 0; r < 14; r++) for (let q = 0; q < 2; q++) b2(this.blocks, x + (q - 0.5) * 0.012, 0.535 - r * 0.034, 0.02, 0.009, 0.028, WEIGHT, 0.9 + hash(r * 2 + q));
    if (u > 0.62 && u - c.dt < 0.65) c.ping(n + 5, 0.03);
  }

  /** 96 GB: the model, and pages with notes for a growing number of people. */
  private pages(p: number): void {
    const people = 1 + Math.round(p * 39), pages = Math.min(31, Math.round(people * 0.78));
    for (let i = 0; i < 96; i++) {
      const x = -0.52 + (i % 16) * 0.0693, y = 0.47 - Math.floor(i / 16) * 0.052;
      if (i < 63) b2(this.blocks, x, y, 0, 0.062, 0.044, WEIGHT, 0.85);
      else for (let q = 0; q < 4; q++) { // each tile holds pages of several conversations
        const used = i - 63 < pages, who = Math.floor(hash(i * 4 + q) * Math.min(8, people));
        b2(this.blocks, x - 0.0235 + q * 0.0157, y, 0, 0.0135, 0.044, used ? PEOPLE[who] : IDLE, used ? 0.9 : 1.5);
      }
    }
    for (let i = 0; i < 40; i++) b2(this.blocks, -0.5 + i * 0.0256, 0.135, 0.05, 0.014, i < people ? 0.034 : 0.012, i < people ? PEOPLE[i % 8] : IDLE, i < people ? 1 : 2);
    this.meter.set([[`${people} ${people === 1 ? 'gesprek tegelijk · conversation' : 'gesprekken tegelijk · conversations at once'}`, 58, '#ffc169'], ['blauw = model, kleur = notities per persoon · blue = model, colour = notes per person', 34, '#dfe9fa']]);
  }
}
const b2 = (b: Blocks, x: number, y: number, z: number, w: number, h: number, col: Color, gain = 1) => b.put(x, y, z, w, h, 0.014, col, gain);
