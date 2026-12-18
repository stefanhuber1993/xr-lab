/**
 * Steinhardt q6 bond-orientational order, shared by the CPU reference and the
 * WGSL kernels (the WGSL is generated from the same coefficients).
 *
 * Y_6m(r̂) ∝ D_m(z) · (x + i y)^m for a unit vector, where D_m = d^m P_6/dz^m.
 * Each D_m is pre-multiplied by K_m = sqrt(2 (6-m)!/(6+m)!) (K_0 = 1), so for one
 * unit vector the 13 real components c = (D_0, Re/Im of m = 1..6) satisfy |c| = 1,
 * and q6 = |Σ_neighbours c| / Nb. Normalised c-vectors give the ten Wolde bond
 * order: ĉ_i · ĉ_j > BOND_DOT means i-j is a "solid-like" bond.
 */
const RAW: number[][] = [
  [-5, 0, 105, 0, -315, 0, 231],
  [0, 210, 0, -1260, 0, 1386],
  [210, 0, -3780, 0, 6930],
  [0, -7560, 0, 27720],
  [-7560, 0, 83160],
  [0, 166320],
  [166320],
];
const fact = (k: number): number => (k <= 1 ? 1 : k * fact(k - 1));
export const Q6_COEF: number[][] = RAW.map((c, m) => {
  const K = m === 0 ? 1 : Math.sqrt((2 * fact(6 - m)) / fact(6 + m));
  return c.map((v) => (v / 16) * K);
});

/** Add the 13 components of unit vector (x, y, z) into acc[0..12]. */
export function q6Add(x: number, y: number, z: number, acc: Float64Array): void {
  let pr = 1, pi = 0;
  for (let m = 0; m <= 6; m++) {
    const c = Q6_COEF[m];
    let d = 0;
    for (let k = c.length - 1; k >= 0; k--) d = d * z + c[k];
    if (m === 0) { acc[0] += d; continue; }
    const nr = pr * x - pi * y, ni = pr * y + pi * x;
    pr = nr; pi = ni;
    acc[2 * m - 1] += d * pr;
    acc[2 * m] += d * pi;
  }
}

const lit = (v: number) => {
  const s = v.toExponential(9);
  return s.replace('e+', 'e');
};
const horner = (c: number[]) => {
  let s = lit(c[c.length - 1]);
  for (let k = c.length - 2; k >= 0; k--) s = `(${s}) * z + ${lit(c[k])}`;
  return s;
};

/**
 * WGSL: `fn q6vec(e: vec3f) -> Q6` for a unit vector. Layout of the four vec4s:
 * a = (c0, re1, im1, re2), b = (im2, re3, im3, re4), c = (im4, re5, im5, re6), d = (im6, 0, 0, 0).
 */
export const Q6_WGSL = /* wgsl */ `
struct Q6 { a: vec4f, b: vec4f, c: vec4f, d: vec4f };
fn q6vec(e: vec3f) -> Q6 {
  let z = e.z;
  ${Q6_COEF.map((c, m) => `let d${m} = ${horner(c)};`).join('\n  ')}
  let p1 = e.xy;
  let p2 = vec2f(p1.x * e.x - p1.y * e.y, p1.x * e.y + p1.y * e.x);
  let p3 = vec2f(p2.x * e.x - p2.y * e.y, p2.x * e.y + p2.y * e.x);
  let p4 = vec2f(p3.x * e.x - p3.y * e.y, p3.x * e.y + p3.y * e.x);
  let p5 = vec2f(p4.x * e.x - p4.y * e.y, p4.x * e.y + p4.y * e.x);
  let p6 = vec2f(p5.x * e.x - p5.y * e.y, p5.x * e.y + p5.y * e.x);
  var q: Q6;
  q.a = vec4f(d0, d1 * p1.x, d1 * p1.y, d2 * p2.x);
  q.b = vec4f(d2 * p2.y, d3 * p3.x, d3 * p3.y, d4 * p4.x);
  q.c = vec4f(d4 * p4.y, d5 * p5.x, d5 * p5.y, d6 * p6.x);
  q.d = vec4f(d6 * p6.y, 0.0, 0.0, 0.0);
  return q;
}
`;

// ---- q4 (fcc 0.191, hcp 0.097): separates fcc from hcp among solid atoms ----
const RAW4: number[][] = [[3, 0, -30, 0, 35], [0, -60, 0, 140], [-60, 0, 420], [0, 840], [840]];
export const Q4_COEF: number[][] = RAW4.map((c, m) => {
  const K = m === 0 ? 1 : Math.sqrt((2 * fact(4 - m)) / fact(4 + m));
  return c.map((v) => (v / 8) * K);
});

/** Add the 9 q4 components of unit vector (x, y, z) into acc[0..8]. */
export function q4Add(x: number, y: number, z: number, acc: Float64Array): void {
  let pr = 1, pi = 0;
  for (let m = 0; m <= 4; m++) {
    const c = Q4_COEF[m];
    let d = 0;
    for (let k = c.length - 1; k >= 0; k--) d = d * z + c[k];
    if (m === 0) { acc[0] += d; continue; }
    const nr = pr * x - pi * y, ni = pr * y + pi * x;
    pr = nr; pi = ni;
    acc[2 * m - 1] += d * pr;
    acc[2 * m] += d * pi;
  }
}

/** WGSL: `fn q4vec(e) -> Q4`, a = (c0, re1, im1, re2), b = (im2, re3, im3, re4), c = im4. */
export const Q4_WGSL = /* wgsl */ `
struct Q4 { a: vec4f, b: vec4f, c: f32 };
fn q4vec(e: vec3f) -> Q4 {
  let z = e.z;
  ${Q4_COEF.map((c, m) => `let d${m} = ${horner(c)};`).join('\n  ')}
  let p1 = e.xy;
  let p2 = vec2f(p1.x * e.x - p1.y * e.y, p1.x * e.y + p1.y * e.x);
  let p3 = vec2f(p2.x * e.x - p2.y * e.y, p2.x * e.y + p2.y * e.x);
  let p4 = vec2f(p3.x * e.x - p3.y * e.y, p3.x * e.y + p3.y * e.x);
  var q: Q4;
  q.a = vec4f(d0, d1 * p1.x, d1 * p1.y, d2 * p2.x);
  q.b = vec4f(d2 * p2.y, d3 * p3.x, d3 * p3.y, d4 * p4.x);
  q.c = d4 * p4.y;
  return q;
}
`;
