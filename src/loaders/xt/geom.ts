/**
 * Geometry helpers for the Parasolid reader: vectors, the analytic surfaces'
 * closest points and normals (for rolling-ball fillets), B-spline evaluation
 * and cubic B-spline interpolation (fillet faces become B-spline surfaces).
 */
export type V3 = [number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: V3): V3 => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};
export const dist = (a: V3, b: V3) => len(sub(a, b));

/** A unit vector perpendicular to n. */
export function perp(n: V3): V3 {
  const a: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return norm(cross(n, a));
}

/** Analytic surfaces as the reader sees them (metres, the file's frame). */
export type Analytic =
  | { kind: 'plane'; p: V3; n: V3; x: V3 }
  | { kind: 'cylinder'; p: V3; a: V3; r: number; x: V3 }
  | { kind: 'cone'; p: V3; a: V3; r: number; sin: number; cos: number; x: V3 }
  | { kind: 'sphere'; c: V3; r: number; a: V3; x: V3 }
  | { kind: 'torus'; c: V3; a: V3; R: number; r: number; x: V3 };

/** Closest point on the surface to q, and the surface's own (natural) unit normal there. */
export function closest(s: Analytic, q: V3): { p: V3; n: V3 } {
  switch (s.kind) {
    case 'plane': {
      const d = dot(sub(q, s.p), s.n);
      return { p: sub(q, mul(s.n, d)), n: s.n };
    }
    case 'cylinder': {
      const h = dot(sub(q, s.p), s.a);
      const onAxis = add(s.p, mul(s.a, h));
      let rad = sub(q, onAxis);
      rad = len(rad) > 1e-15 ? norm(rad) : s.x;
      return { p: add(onAxis, mul(rad, s.r)), n: rad };
    }
    case 'cone': {
      // in the plane through the axis and q: the generator line, radius r + h·tan
      const h = dot(sub(q, s.p), s.a);
      const onAxis = add(s.p, mul(s.a, h));
      let rad = sub(q, onAxis);
      const rho = len(rad);
      rad = rho > 1e-15 ? norm(rad) : s.x;
      const t = s.sin / s.cos;
      // generator: (h', r + h'·t) in (axial, radial); its unit direction g, a point on it at h' = 0
      const g = norm([1, t, 0]);
      const rel: [number, number] = [h, rho - s.r];
      const k = rel[0] * g[0] + rel[1] * g[1];
      const ph = k * g[0], pr = s.r + k * g[1];
      const p = add(add(s.p, mul(s.a, ph)), mul(rad, pr));
      // outward normal: radial minus tan·axial, normalised
      const n = norm(sub(rad, mul(s.a, t)));
      return { p, n };
    }
    case 'sphere': {
      let d = sub(q, s.c);
      d = len(d) > 1e-15 ? norm(d) : s.a;
      return { p: add(s.c, mul(d, s.r)), n: d };
    }
    case 'torus': {
      const h = dot(sub(q, s.c), s.a);
      let rad = sub(sub(q, s.c), mul(s.a, h));
      rad = len(rad) > 1e-15 ? norm(rad) : s.x;
      const ring = add(s.c, mul(rad, s.R));
      let d = sub(q, ring);
      d = len(d) > 1e-15 ? norm(d) : rad;
      return { p: add(ring, mul(d, s.r)), n: d };
    }
  }
}

/** Point on an analytic surface at Parasolid parameters (u around, v along / up), for curves given on surfaces. */
export function surfacePoint(s: Analytic, u: number, v: number): V3 {
  switch (s.kind) {
    case 'plane': {
      const y = cross(s.n, s.x);
      return add(add(s.p, mul(s.x, u)), mul(y, v));
    }
    case 'cylinder': {
      const y = cross(s.a, s.x);
      return add(add(s.p, mul(s.a, v)), add(mul(s.x, s.r * Math.cos(u)), mul(y, s.r * Math.sin(u))));
    }
    case 'cone': {
      const y = cross(s.a, s.x);
      const r = s.r + v * (s.sin / s.cos);
      return add(add(s.p, mul(s.a, v)), add(mul(s.x, r * Math.cos(u)), mul(y, r * Math.sin(u))));
    }
    case 'sphere': {
      const y = cross(s.a, s.x);
      const c = Math.cos(v);
      return add(s.c, add(mul(s.a, s.r * Math.sin(v)), add(mul(s.x, s.r * c * Math.cos(u)), mul(y, s.r * c * Math.sin(u)))));
    }
    case 'torus': {
      const y = cross(s.a, s.x);
      const rr = s.R + s.r * Math.cos(v);
      return add(s.c, add(mul(s.a, s.r * Math.sin(v)), add(mul(s.x, rr * Math.cos(u)), mul(y, rr * Math.sin(u)))));
    }
  }
}

// ---------------------------------------------------------------- B-splines

/** Full knot vector from distinct knots and their multiplicities. */
export function fullKnots(knots: number[], mult: number[]): number[] {
  const out: number[] = [];
  knots.forEach((k, i) => {
    for (let j = 0; j < mult[i]; j++) out.push(k);
  });
  return out;
}

/** Point of a (possibly rational, weights separate) B-spline curve at t: de Boor. ctrl: dim-vectors. */
export function deBoor(degree: number, U: number[], ctrl: number[][], w: number[] | null, t: number): number[] {
  const n = ctrl.length;
  const lo = U[degree], hi = U[n];
  t = Math.min(hi, Math.max(lo, t));
  let k = degree;
  while (k < n - 1 && t >= U[k + 1]) k++;
  const dim = ctrl[0].length;
  const d: number[][] = [];
  for (let j = 0; j <= degree; j++) {
    const c = ctrl[k - degree + j], ww = w ? w[k - degree + j] : 1;
    const v = new Array(dim + 1);
    for (let i = 0; i < dim; i++) v[i] = c[i] * ww;
    v[dim] = ww;
    d.push(v);
  }
  for (let r = 1; r <= degree; r++)
    for (let j = degree; j >= r; j--) {
      const i = k - degree + j;
      const den = U[i + degree - r + 1] - U[i];
      const a = den > 0 ? (t - U[i]) / den : 0;
      for (let q = 0; q <= dim; q++) d[j][q] = (1 - a) * d[j - 1][q] + a * d[j][q];
    }
  const res = d[degree];
  return res.slice(0, dim).map((x) => x / res[dim]);
}

/** Basis functions N_{i,p}(t) for all i (dense row), for interpolation. */
function basisRow(p: number, U: number[], n: number, t: number): number[] {
  const row = new Array(n).fill(0);
  if (t >= U[n]) {
    row[n - 1] = 1;
    return row;
  }
  let k = p;
  while (k < n - 1 && t >= U[k + 1]) k++;
  const N = new Array(p + 1).fill(0);
  N[0] = 1;
  const left = new Array(p + 1).fill(0), right = new Array(p + 1).fill(0);
  for (let j = 1; j <= p; j++) {
    left[j] = t - U[k + 1 - j];
    right[j] = U[k + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const tmp = N[r] / (right[r + 1] + left[j - r]);
      N[r] = saved + right[r + 1] * tmp;
      saved = left[j - r] * tmp;
    }
    N[j] = saved;
  }
  for (let j = 0; j <= p; j++) row[k - p + j] = N[j];
  return row;
}

/** Solve A X = B (A n×n dense, B n×m) by Gaussian elimination with partial pivoting. */
function solve(A: number[][], B: number[][]): number[][] {
  const n = A.length, m = B[0].length;
  const a = A.map((r) => r.slice()), b = B.map((r) => r.slice());
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r;
    [a[c], a[piv]] = [a[piv], a[c]];
    [b[c], b[piv]] = [b[piv], b[c]];
    const d = a[c][c] || 1e-300;
    for (let r = c + 1; r < n; r++) {
      const f = a[r][c] / d;
      if (!f) continue;
      for (let k = c; k < n; k++) a[r][k] -= f * a[c][k];
      for (let k = 0; k < m; k++) b[r][k] -= f * b[c][k];
    }
  }
  const x = b.map((r) => r.slice());
  for (let c = n - 1; c >= 0; c--) {
    for (let k = 0; k < m; k++) {
      let s = b[c][k];
      for (let j = c + 1; j < n; j++) s -= a[c][j] * x[j][k];
      x[c][k] = s / (a[c][c] || 1e-300);
    }
  }
  return x;
}

/** Clamped knots for interpolation at the parameters (averaging), degree p. */
function interpKnots(params: number[], p: number): number[] {
  const n = params.length;
  const U = new Array(p + 1).fill(params[0]);
  for (let j = 1; j < n - p; j++) {
    let s = 0;
    for (let i = j; i < j + p; i++) s += params[i];
    U.push(s / p);
  }
  for (let i = 0; i <= p; i++) U.push(params[n - 1]);
  return U;
}

/**
 * A B-spline surface (degree pu × pv, clamped) through a grid of points
 * grid[i][j] (i along u, j along v) at the given parameters.
 */
export function interpolateSurface(grid: V3[][], us: number[], vs: number[]): { pu: number; pv: number; U: number[]; V: number[]; ctrl: V3[][] } {
  const nu = grid.length, nv = grid[0].length;
  const pu = Math.min(3, nu - 1), pv = Math.min(3, nv - 1);
  const U = interpKnots(us, pu), V = interpKnots(vs, pv);
  const Au = us.map((t) => basisRow(pu, U, nu, t));
  const Av = vs.map((t) => basisRow(pv, V, nv, t));
  // along u for every column j: rhs n_u × (3·n_v)
  const rhs = grid.map((row) => row.flat());
  const R = solve(Au, rhs);
  // then along v for every row i
  const ctrl: V3[][] = [];
  const Bv: number[][] = Array.from({ length: nv }, (_, j) => R.flatMap((r) => [r[3 * j], r[3 * j + 1], r[3 * j + 2]]));
  const Cv = solve(Av, Bv);
  for (let i = 0; i < nu; i++) {
    const row: V3[] = [];
    for (let j = 0; j < nv; j++) row.push([Cv[j][3 * i], Cv[j][3 * i + 1], Cv[j][3 * i + 2]]);
    ctrl.push(row);
  }
  return { pu, pv, U, V, ctrl };
}

/** Evaluate a non-rational B-spline surface (for checks). */
export function surfaceAt(s: { pu: number; pv: number; U: number[]; V: number[]; ctrl: V3[][] }, u: number, v: number): V3 {
  const rows = s.ctrl.map((row) => deBoor(s.pv, s.V, row, null, v));
  return deBoor(s.pu, s.U, rows, null, u) as V3;
}
