import { Vec3 } from './mesh';
import { quaternionFromUnitVectors, matrixFromQuaternion } from './transform';

export interface FaceRef {
  /** world-space point on the face (e.g. centroid) */
  point: Vec3;
  /** world-space outward normal */
  normal: Vec3;
  /** the face's long direction in its plane (unit, world), and how elongated it is (≥ 1; ~1: no clear direction) */
  axis?: Vec3;
  elongation?: number;
}

export interface AlignOptions {
  /** mate: faces touch, facing each other; flush: faces coplanar, same direction */
  mode: 'mate' | 'flush';
  /** gap along the target normal, mm */
  offset: number;
  /** also slide so the face centres line up */
  center: boolean;
}

const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/**
 * World-space delta transform (column-major 4x4) that moves the source face
 * onto the target face's plane. Apply it on top of the moving part's
 * current world matrix: newWorld = delta × oldWorld.
 */
export function alignMatrix(src: FaceRef, tgt: FaceRef, opts: AlignOptions): number[] {
  const ns = norm(src.normal);
  const nt = norm(tgt.normal);
  const want: Vec3 = opts.mode === 'mate' ? [-nt[0], -nt[1], -nt[2]] : nt;
  const R = matrixFromQuaternion(quaternionFromUnitVectors(ns, want));
  const sp = src.point;
  // after rotating about sp, sp stays fixed; now translate
  const d: Vec3 = [tgt.point[0] - sp[0], tgt.point[1] - sp[1], tgt.point[2] - sp[2]];
  let t: Vec3;
  if (opts.center) {
    t = [d[0] + nt[0] * opts.offset, d[1] + nt[1] * opts.offset, d[2] + nt[2] * opts.offset];
  } else {
    const s = d[0] * nt[0] + d[1] * nt[1] + d[2] * nt[2] + opts.offset;
    t = [nt[0] * s, nt[1] * s, nt[2] * s];
  }
  // M = T(sp + t) · R · T(-sp)
  const out = R.slice();
  for (let r = 0; r < 3; r++) {
    const rotSp = R[r] * sp[0] + R[4 + r] * sp[1] + R[8 + r] * sp[2];
    out[12 + r] = sp[r] + t[r] - rotSp;
  }
  return out;
}

/** One pair for a multi-plane alignment: a face of the moving part and the face it goes to. */
export interface PlanePair {
  src: FaceRef;
  tgt: FaceRef;
  /** mate: facing each other; flush: same direction */
  mode: 'mate' | 'flush';
  /** gap along the target normal, mm */
  offset: number;
}

export interface PlaneAlignResult {
  /** world-space delta transform (column-major 4x4): newWorld = matrix × oldWorld */
  matrix: number[];
  /** per pair after the move: angle between the faces (degrees), distance from the wanted plane (mm) and between the face centres (mm) */
  residuals: { angle: number; distance: number; centres: number }[];
  /** what the pairs leave free: rotation about the first pair's normal, and translation directions left */
  freeRotation: boolean;
  freeTranslations: number;
  /** how what the planes leave free was settled: by the face centres, by the faces' long direction, or not (null) */
  linedUpBy: 'centres' | 'outline' | null;
}

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
/** 3×3 rotation (row-major) times vector */
const rot = (R: number[], v: Vec3): Vec3 => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
const mul33 = (A: number[], B: number[]) => {
  const C = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j];
  return C;
};
/** rotation (row-major 3×3) about a unit axis by an angle (Rodrigues) */
function axisAngle(a: Vec3, ang: number): number[] {
  const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
  const [x, y, z] = a;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
}
/** the smallest rotation taking unit vector a to unit vector b */
function between(a: Vec3, b: Vec3): number[] {
  const c = Math.max(-1, Math.min(1, dot3(a, b)));
  let ax = cross3(a, b);
  const l = Math.hypot(...ax);
  if (l < 1e-12) {
    if (c > 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    // opposite: half a turn about any perpendicular axis
    ax = Math.abs(a[0]) < 0.9 ? cross3(a, [1, 0, 0]) : cross3(a, [0, 1, 0]);
    return axisAngle(norm(ax), Math.PI);
  }
  return axisAngle(scale3(ax, 1 / l), Math.atan2(l, c));
}

/**
 * Move a part so several of its faces line up with target faces, the pairs in
 * order of priority, like assembly constraints: the first pair sets the
 * direction fully and the distance along its normal; the second turns the part
 * about the first normal and fixes the distance across it; the third fixes
 * what is left. Pairs that cannot be met as well (over-constrained) are
 * reported in the residuals. With `center`, directions no pair fixes slide so
 * the first pair's face centres meet.
 */
export function alignPlanes(pairs: PlanePair[], center = false): PlaneAlignResult {
  if (!pairs.length) return { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], residuals: [], freeRotation: true, freeTranslations: 3, linedUpBy: null };
  const P = pairs.map((p) => {
    const tn = norm(p.tgt.normal);
    return { sn: norm(p.src.normal), sp: p.src.point, tn, tp: p.tgt.point, want: p.mode === 'mate' ? scale3(tn, -1) : tn, offset: p.offset };
  });
  // rotation: the first pair fully, then about its normal for the first pair that is not parallel to it
  const w1 = P[0].want;
  let R = between(P[0].sn, w1);
  let freeRotation = true;
  for (let k = 1; k < P.length && freeRotation; k++) {
    const v = rot(R, P[k].sn), w = P[k].want;
    const pv = sub3(v, scale3(w1, dot3(v, w1))), pw = sub3(w, scale3(w1, dot3(w, w1)));
    const lv = Math.hypot(...pv), lw = Math.hypot(...pw);
    if (lv < 0.15 || lw < 0.15) continue;
    const ang = Math.atan2(dot3(cross3(pv, pw), w1), dot3(pv, pw));
    R = mul33(axisAngle(w1, ang), R);
    freeRotation = false;
  }
  // the part turns about the first source face's centre
  const pivot = P[0].sp;
  // left free to turn about the first normal: turn so the faces line up in their planes, by all the face centres
  // (several pairs) or else by the long direction of the first pair's faces
  let linedUpBy: PlaneAlignResult['linedUpBy'] = null;
  if (freeRotation && center) {
    const flat = (v: Vec3) => sub3(v, scale3(w1, dot3(v, w1)));
    const A = P.map((p) => flat(rot(R, sub3(p.sp, pivot)))), B = P.map((p) => flat(sub3(p.tp, P[0].tp)));
    const mean = (vs: Vec3[]) => scale3(vs.reduce(add3, [0, 0, 0] as Vec3), 1 / vs.length);
    const ca = mean(A), cb = mean(B);
    let sd = 0, sc = 0, spread = 0;
    A.forEach((a, i) => {
      const a1 = sub3(a, ca), b1 = sub3(B[i], cb);
      sd += dot3(a1, b1);
      sc += dot3(cross3(a1, b1), w1);
      spread += Math.min(Math.hypot(...a1), Math.hypot(...b1));
    });
    let turn: number | null = null;
    if (P.length >= 2 && spread > 1e-3) {
      turn = Math.atan2(sc, sd);
      linedUpBy = 'centres';
    } else {
      const sa = pairs[0].src.axis, ta = pairs[0].tgt.axis;
      if (sa && ta && (pairs[0].src.elongation ?? 1) > 1.15 && (pairs[0].tgt.elongation ?? 1) > 1.15) {
        const a = flat(rot(R, sa)), b = flat(ta);
        if (Math.hypot(...a) > 0.1 && Math.hypot(...b) > 0.1) {
          // a direction has no sign: the smaller of the two turns
          const ang = (u: Vec3, v: Vec3) => Math.atan2(dot3(cross3(u, v), w1), dot3(u, v));
          const t1 = ang(a, b), t2 = ang(a, scale3(b, -1));
          turn = Math.abs(t1) <= Math.abs(t2) ? t1 : t2;
          linedUpBy = 'outline';
        }
      }
    }
    if (turn !== null) R = mul33(axisAngle(w1, turn), R);
  }
  const moved = (p: Vec3) => add3(rot(R, sub3(p, pivot)), pivot);
  // translation: each pair fixes the distance along its target normal, in a direction independent of the earlier ones
  let t: Vec3 = [0, 0, 0];
  const basis: Vec3[] = [];
  for (const p of P) {
    let u = p.tn;
    for (const b of basis) u = sub3(u, scale3(b, dot3(u, b)));
    const lu = Math.hypot(...u);
    if (lu < 0.15) continue;
    const uh = scale3(u, 1 / lu);
    const r = p.offset - dot3(p.tn, sub3(add3(moved(p.sp), t), p.tp));
    t = add3(t, scale3(uh, r / dot3(p.tn, uh)));
    basis.push(uh);
  }
  if (center && basis.length < 3) {
    // the free directions: bring the face centres together along them (all pairs, on average)
    let d: Vec3 = [0, 0, 0];
    for (const p of P) d = add3(d, sub3(p.tp, add3(moved(p.sp), t)));
    d = scale3(d, 1 / P.length);
    for (const b of basis) d = sub3(d, scale3(b, dot3(d, b)));
    t = add3(t, d);
    if (!linedUpBy) linedUpBy = 'centres';
  }
  const residuals = P.map((p) => {
    const n = rot(R, p.sn);
    const angle = (Math.acos(Math.max(-1, Math.min(1, dot3(n, p.want)))) * 180) / Math.PI;
    const gap = sub3(add3(moved(p.sp), t), p.tp);
    const distance = dot3(p.tn, gap) - p.offset;
    const centres = Math.hypot(...sub3(gap, scale3(p.tn, dot3(gap, p.tn))));
    return { angle, distance, centres };
  });
  // M = T(pivot + t) · R · T(-pivot), column-major
  const m = [R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0, 0, 0, 0, 1];
  const rp = rot(R, pivot);
  m[12] = pivot[0] + t[0] - rp[0];
  m[13] = pivot[1] + t[1] - rp[1];
  m[14] = pivot[2] + t[2] - rp[2];
  return { matrix: m, residuals, freeRotation, freeTranslations: 3 - basis.length, linedUpBy };
}

/** A pair whose mode may be left to the solver ('auto': mate or flush, whichever fits). */
export type PlanePairAuto = Omit<PlanePair, 'mode'> & { mode: 'mate' | 'flush' | 'auto' };

/**
 * Like alignPlanes, with 'auto' pairs decided here: every mate / flush
 * combination of them is tried and the one kept where all pairs fit (a rigid
 * move cannot meet every combination: three faces at right angles cannot all
 * be mated, for one) and each picked face ends up nearest its target face.
 * On a tie the first pair mates and the others are flush, as parts in an
 * assembly usually sit.
 */
export function alignPlanesAuto(pairs: PlanePairAuto[], center = false): PlaneAlignResult & { modes: ('mate' | 'flush')[] } {
  const auto = pairs.map((p, i) => (p.mode === 'auto' ? i : -1)).filter((i) => i >= 0);
  const n = Math.min(auto.length, 10);
  let best: (PlaneAlignResult & { modes: ('mate' | 'flush')[] }) | null = null, bestScore = Infinity;
  const size = Math.max(
    1,
    ...pairs.flatMap((p) => [p.src.point, p.tgt.point]).map((q) => Math.hypot(q[0] - pairs[0].tgt.point[0], q[1] - pairs[0].tgt.point[1], q[2] - pairs[0].tgt.point[2])),
  );
  for (let mask = 0; mask < 1 << n; mask++) {
    const modes = pairs.map((p, i) => {
      if (p.mode !== 'auto') return p.mode;
      const bit = auto.indexOf(i);
      // bit clear: the usual choice (first pair mates, the others flush)
      const usual = i === 0 ? 'mate' : 'flush';
      return bit >= 0 && bit < n && mask & (1 << bit) ? (usual === 'mate' ? 'flush' : 'mate') : usual;
    }) as ('mate' | 'flush')[];
    const r = alignPlanes(pairs.map((p, i) => ({ ...p, mode: modes[i] })), center);
    const M = r.matrix;
    // how far each picked face lands from its target face (its centre), and how badly pairs miss
    let near = 0, miss = 0;
    pairs.forEach((p, i) => {
      const q = p.src.point;
      const x = M[0] * q[0] + M[4] * q[1] + M[8] * q[2] + M[12], y = M[1] * q[0] + M[5] * q[1] + M[9] * q[2] + M[13], z = M[2] * q[0] + M[6] * q[1] + M[10] * q[2] + M[14];
      near += Math.hypot(x - p.tgt.point[0], y - p.tgt.point[1], z - p.tgt.point[2]);
      miss += r.residuals[i].angle / 180 + Math.abs(r.residuals[i].distance) / size;
    });
    // fitting counts first, then nearness, then the usual choice (fewer flipped bits)
    const flips = mask.toString(2).replace(/0/g, '').length;
    const score = miss * 1e6 + near / size + flips * 1e-6;
    if (score < bestScore) (bestScore = score), (best = { ...r, modes });
  }
  return best!;
}
