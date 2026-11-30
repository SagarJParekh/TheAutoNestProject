/**
 * Parasolid (XT) model → STEP (AP214) B-rep, so OpenCascade can read and mesh
 * it like any STEP file.
 *
 * Topology conventions (checked against SOLIDWORKS-written files):
 * - a fin runs from its other fin's vertex to its own vertex; an edge runs the
 *   way its positive fin does; the edge follows its curve's natural direction
 *   when the curve's sense is '+';
 * - a face's outward normal is its surface's natural normal times the surface's
 *   sense times the face's sense; loops run counter-clockwise about it (outer).
 *
 * Geometry: planes, cylinders, cones, spheres, tori, swept (extruded) and spun
 * surfaces, offset surfaces and B-spline surfaces map to their STEP
 * counterparts. Rolling-ball fillets (blended edges), which STEP lacks, become
 * B-spline surfaces through points of the exact fillet. Intersection curves
 * become polylines through the file's own chart points (within its chordal
 * tolerance), curves on surfaces polylines through their evaluated points.
 */
import type { XTFile, XTNode } from './read';
import {
  add, closest, cross, deBoor, dist, dot, fullKnots, interpolateSurface, len, mul, norm, perp, sub, surfacePoint,
  type Analytic, type V3,
} from './geom';

export interface XTConversion {
  step: string;
  bodies: { name: string; sheet: boolean; faces: number; faceNodes: number[] }[];
  warnings: string[];
  /** largest distance (mm) between an edge's vertex and the end of its curve, where the curve was approximated */
  worstEnd: number;
  /** faces left out, and why (for checks) */
  skipped: string[];
  /** the same per kind of curve (for checks) */
  endGaps: Record<string, number>;
}

interface Xf {
  r: number[];
  t: V3;
  s: number;
}
const IDENT: Xf = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], s: 1 };
/** a ∘ b: b applied first */
function compose(a: Xf, b: Xf): Xf {
  const r = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a.r[i * 3 + k] * b.r[k * 3 + j];
  const t = add(mul(rot(a, b.t), a.s), a.t);
  return { r, t, s: a.s * b.s };
}
function rot(x: Xf, v: V3): V3 {
  const r = x.r;
  return [r[0] * v[0] + r[1] * v[1] + r[2] * v[2], r[3] * v[0] + r[4] * v[1] + r[5] * v[2], r[6] * v[0] + r[7] * v[1] + r[8] * v[2]];
}

/** STEP real: always with a decimal point. */
function real(x: number): string {
  if (!Number.isFinite(x)) x = 0;
  let s = Number(x.toPrecision(15)).toString().toUpperCase();
  if (!s.includes('.')) s = s.includes('E') ? s.replace('E', '.E') : s + '.';
  return s;
}
const strq = (s: string) => `'${s.replace(/'/g, "''").replace(/[^\x20-\x7e]/g, '_')}'`;

export function xtToStep(x: XTFile, baseName: string): XTConversion {
  const N = x.nodes;
  const node = (i: unknown): XTNode | undefined => (typeof i === 'number' && i > 0 ? N.get(i) : undefined);
  const must = (i: unknown, what: string): XTNode => {
    const n = node(i);
    if (!n) throw new Error(`Parasolid: missing ${what}`);
    return n;
  };
  const vec = (v: unknown): V3 => (Array.isArray(v) ? ([v[0], v[1], v[2]] as V3) : [0, 0, 0]);
  const num = (v: unknown, d = 0) => (typeof v === 'number' ? v : d);
  const warnings = new Set<string>();
  let worstEnd = 0;
  const endGaps: Record<string, number> = {};
  const skipped: string[] = [];

  const lines: string[] = [];
  let nextId = 0;
  const e = (s: string) => {
    const id = ++nextId;
    lines.push(`#${id}=${s};`);
    return id;
  };

  // ---- units and context (millimetres)
  const ctx = (() => {
    const mm = e('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))');
    const rad = e('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))');
    const sr = e('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())');
    const unc = e(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-04),#${mm},'distance_accuracy_value','')`);
    return e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc})) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${mm},#${rad},#${sr})) REPRESENTATION_CONTEXT('',''))`);
  })();
  const appCtx = e("APPLICATION_CONTEXT('automotive design')");
  e(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appCtx})`);
  const prodCtx = e(`PRODUCT_CONTEXT('',#${appCtx},'mechanical')`);
  const pdCtx = e(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtx},'design')`);

  // ---- which faces belong to which body
  const facesOfShell = new Map<number, XTNode[]>();
  for (const n of N.values())
    if (n.name === 'FACE')
      for (const sh of [n.f.shell, n.f.front_shell]) {
        if (typeof sh !== 'number' || !sh) continue;
        let l = facesOfShell.get(sh);
        if (!l) facesOfShell.set(sh, (l = []));
        if (!l.includes(n)) l.push(n);
      }
  // support faces of a surface (for fillet orientation)
  const facesOnSurface = new Map<number, XTNode[]>();
  for (const n of N.values())
    if (n.name === 'FACE' && typeof n.f.surface === 'number') {
      let l = facesOnSurface.get(n.f.surface);
      if (!l) facesOnSurface.set(n.f.surface, (l = []));
      l.push(n);
    }

  // ---- placements: bodies directly, or through (nested) instances
  const xfOf = (tn: XTNode | undefined): Xf => {
    if (!tn) return IDENT;
    const r = (tn.f.rotation_matrix as number[] | undefined) ?? IDENT.r;
    return { r: r.map((v) => num(v)), t: vec(tn.f.translation_vector), s: num(tn.f.scale, 1) || 1 };
  };
  const instancesOf = new Map<number, XTNode[]>();
  for (const n of N.values())
    if (n.name === 'INSTANCE' && typeof n.f.part === 'number') {
      let l = instancesOf.get(n.f.part);
      if (!l) instancesOf.set(n.f.part, (l = []));
      l.push(n);
    }
  const placements = (part: number, depth = 0): Xf[] => {
    const inst = instancesOf.get(part);
    if (!inst?.length || depth > 20) return [IDENT];
    return inst.flatMap((i) => placements(num(i.f.assembly), depth + 1).map((outer) => compose(outer, xfOf(node(i.f.transform)))));
  };

  const bodyNodes = [...N.values()].filter((n) => n.name === 'BODY');
  const out: XTConversion['bodies'] = [];
  const total = bodyNodes.reduce((k, b) => k + placements(b.index).length, 0);

  for (const body of bodyNodes) {
    const btype = num(body.f.body_type);
    if (btype === 2 || btype === 4) {
      warnings.add('wire / point bodies are left out');
      continue;
    }
    for (const X of placements(body.index)) {
      const res = convertBody(body, X, btype === 3);
      if (!res) continue;
      // a sheet body (a surface without thickness, e.g. a parting surface) comes in as a part of its own
      const name = (total > 1 ? `${baseName} ${out.length + 1}` : baseName) + (res.sheet ? ' (surface)' : '');
      if (res.sheet) warnings.add('surface (sheet) bodies come in as separate parts: they have no thickness to print');
      const prod = e(`PRODUCT(${strq(name)},${strq(name)},'',(#${prodCtx}))`);
      const pdf = e(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
      const pd = e(`PRODUCT_DEFINITION('design','',#${pdf},#${pdCtx})`);
      const pds = e(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
      e(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${res.rep})`);
      out.push({ name, sheet: res.sheet, faces: res.faces, faceNodes: res.faceNodes });
    }
  }

  function convertBody(body: XTNode, X: Xf, sheetType: boolean): { rep: number; sheet: boolean; faces: number; faceNodes: number[] } | null {
    const P = (p: V3): V3 => mul(add(mul(rot(X, p), X.s), X.t), 1000);
    const D = (v: V3): V3 => norm(rot(X, v));
    const L = (v: number) => v * X.s * 1000;
    const point = (p: V3) => e(`CARTESIAN_POINT('',(${P(p).map(real).join(',')}))`);
    const direction = (v: V3) => e(`DIRECTION('',(${D(v).map(real).join(',')}))`);
    const axis2 = (loc: V3, z: V3, xr: V3) => {
      const zz = norm(z);
      let xx = sub(xr, mul(zz, dot(xr, zz)));
      xx = len(xx) > 1e-9 ? norm(xx) : perp(zz);
      return e(`AXIS2_PLACEMENT_3D('',#${point(loc)},#${direction(zz)},#${direction(xx)})`);
    };
    const polyPts = new Map<number, V3[]>();
    const offCurve = (p: V3, q: V3[]) => {
      let best = Infinity;
      for (let i = 0; i + 1 < q.length; i++) {
        const d = sub(q[i + 1], q[i]), l2 = dot(d, d) || 1;
        const k = Math.max(0, Math.min(1, dot(sub(p, q[i]), d) / l2));
        best = Math.min(best, dist(p, add(q[i], mul(d, k))));
      }
      return best;
    };
    const polyline = (pts: V3[]): number => {
      const q: V3[] = [];
      for (const p of pts) if (!q.length || dist(q[q.length - 1], p) > 1e-12) q.push(p);
      if (q.length < 2) q.push(add(q[0], [1e-9, 0, 0]));
      const ids = q.map((p) => `#${point(p)}`);
      const mult = q.map((_, i) => (i === 0 || i === q.length - 1 ? 2 : 1));
      const id = e(`B_SPLINE_CURVE_WITH_KNOTS('',1,(${ids.join(',')}),.POLYLINE_FORM.,.F.,.F.,(${mult.join(',')}),(${q.map((_, i) => real(i)).join(',')}),.UNSPECIFIED.)`);
      polyPts.set(id, q);
      return id;
    };

    // ---------------- analytic views of surfaces (file frame, metres)
    const analytic = (s: XTNode | undefined): Analytic | null => {
      if (!s) return null;
      const f = s.f;
      switch (s.name) {
        case 'PLANE':
          return { kind: 'plane', p: vec(f.pvec), n: norm(vec(f.normal)), x: norm(vec(f.x_axis)) };
        case 'CYLINDER':
          return { kind: 'cylinder', p: vec(f.pvec), a: norm(vec(f.axis)), r: num(f.radius), x: norm(vec(f.x_axis)) };
        case 'CONE':
          return { kind: 'cone', p: vec(f.pvec), a: norm(vec(f.axis)), r: num(f.radius), sin: num(f.sin_half_angle), cos: num(f.cos_half_angle, 1), x: norm(vec(f.x_axis)) };
        case 'SPHERE':
          return { kind: 'sphere', c: vec(f.centre), r: num(f.radius), a: norm(vec(f.axis)), x: norm(vec(f.x_axis)) };
        case 'TORUS':
          return { kind: 'torus', c: vec(f.centre), a: norm(vec(f.axis)), R: num(f.major_radius), r: num(f.minor_radius), x: norm(vec(f.x_axis)) };
      }
      return null;
    };

    // ---------------- B-spline curves
    const nurbsCurve = (b: XTNode) => {
      const nc = must(b.f.nurbs, 'NURBS curve');
      const deg = num(nc.f.degree), dim = num(nc.f.vertex_dim), rational = !!nc.f.rational;
      const raw = (must(nc.f.bspline_vertices, 'B-spline vertices').f.vertices as number[]).map((v) => num(v));
      const mult = (must(nc.f.knot_mult, 'knot multiplicities').f.mult as number[]).map((v) => num(v));
      const knots = (must(nc.f.knots, 'knots').f.knots as number[]).map((v) => num(v));
      const cd = rational ? dim - 1 : dim;
      const ctrl: number[][] = [], w: number[] = [];
      for (let i = 0; i + dim <= raw.length; i += dim) {
        const wt = rational ? raw[i + dim - 1] : 1;
        // rational vertices are stored with the weight multiplied in
        ctrl.push(raw.slice(i, i + cd).map((c) => (rational ? c / wt : c)));
        w.push(wt);
      }
      if (nc.f.periodic) warnings.add('periodic B-spline curves were read as open curves');
      const U = fullKnots(knots, mult);
      return { deg, ctrl, w: rational ? w : null, U, mult, knots, dim: cd };
    };
    const curvePts = (b: XTNode, k = 0): V3[] => {
      const c = nurbsCurve(b);
      const n = k || Math.max(16, c.ctrl.length * 8);
      const t0 = c.U[c.deg], t1 = c.U[c.ctrl.length];
      return Array.from({ length: n + 1 }, (_, i) => deBoor(c.deg, c.U, c.ctrl, c.w, t0 + ((t1 - t0) * i) / n) as V3);
    };

    // ---------------- fillets (rolling-ball blends): a ball of the blend's radius rolls with its centre on the
    // spine, touching both supports; the fillet is the arc between the two contact points.
    interface Spine {
      at(t: number): V3;
      /** the spine parameter of the point nearest p */
      param(p: V3): number;
      periodic: boolean;
      period: number;
      /** length per unit of parameter (roughly) */
      scale: number;
    }
    const spineMemo = new Map<number, Spine | null>();
    const spineOf = (sp: XTNode): Spine | null => {
      if (spineMemo.has(sp.index)) return spineMemo.get(sp.index)!;
      spineMemo.set(sp.index, null);
      let s: Spine | null = null;
      if (sp.name === 'CIRCLE' || sp.name === 'ELLIPSE') {
        const ctr = vec(sp.f.centre), nn = norm(vec(sp.f.normal)), xx = norm(vec(sp.f.x_axis)), yy = cross(nn, xx);
        const ra = num(sp.name === 'CIRCLE' ? sp.f.radius : sp.f.major_radius), rb = num(sp.name === 'CIRCLE' ? sp.f.radius : sp.f.minor_radius);
        const at = (t: number): V3 => add(ctr, add(mul(xx, ra * Math.cos(t)), mul(yy, rb * Math.sin(t))));
        s = {
          at,
          param(p) {
            const x = dot(sub(p, ctr), xx), y = dot(sub(p, ctr), yy);
            let t = Math.atan2(y / rb, x / ra);
            if (ra !== rb)
              for (let k = 0; k < 6; k++) {
                // Newton on (c(t) − p)·c'(t) = 0
                const d1: V3 = add(mul(xx, -ra * Math.sin(t)), mul(yy, rb * Math.cos(t)));
                const d2: V3 = add(mul(xx, -ra * Math.cos(t)), mul(yy, -rb * Math.sin(t)));
                const q = sub(at(t), p);
                const f = dot(q, d1), df = dot(d1, d1) + dot(q, d2);
                if (!df) break;
                t -= f / df;
              }
            return t;
          },
          periodic: true,
          period: 2 * Math.PI,
          scale: Math.max(ra, rb),
        };
      } else if (sp.name === 'LINE') {
        const p0 = vec(sp.f.pvec), d = vec(sp.f.direction);
        s = { at: (t) => add(p0, mul(d, t)), param: (p) => dot(sub(p, p0), d) / (dot(d, d) || 1), periodic: false, period: 0, scale: len(d) };
      } else {
        let pts: V3[] = [];
        if (sp.name === 'INTERSECTION') pts = intersectionPts(sp);
        else if (sp.name === 'B_CURVE') pts = curvePts(sp, 200);
        else if (sp.name === 'SP_CURVE') pts = spPoints(sp) ?? [];
        if (pts.length >= 2) {
          const cum = [0];
          for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i], pts[i - 1]));
          s = {
            at(t) {
              let i = 0;
              while (i < pts.length - 2 && t > cum[i + 1]) i++;
              const seg = cum[i + 1] - cum[i] || 1;
              return add(pts[i], mul(sub(pts[i + 1], pts[i]), (t - cum[i]) / seg));
            },
            param(p) {
              let best = Infinity, bt = 0;
              for (let i = 0; i + 1 < pts.length; i++) {
                const d = sub(pts[i + 1], pts[i]), l2 = dot(d, d) || 1;
                let k = dot(sub(p, pts[i]), d) / l2;
                // the end segments reach on past the ends (for the extension)
                if (i > 0) k = Math.max(0, k);
                if (i < pts.length - 2) k = Math.min(1, k);
                const dd = dist(p, add(pts[i], mul(d, k)));
                if (dd < best) (best = dd), (bt = cum[i] + k * Math.sqrt(l2));
              }
              return bt;
            },
            periodic: false,
            period: 0,
            scale: 1,
          };
        }
      }
      spineMemo.set(sp.index, s);
      return s;
    };

    interface Support {
      node: XTNode;
      analytic: Analytic | null;
      closest(q: V3): { p: V3; n: V3 };
    }
    interface Blend {
      spine: Spine;
      r: number;
      s0: Support;
      s1: Support;
      /** the fillet at spine parameter u, v from 0 (on the first support) to 1 (on the second) */
      at(u: number, v: number): V3;
    }
    const supportOf = (sn: XTNode | undefined): Support | null => {
      if (!sn) return null;
      const an = analytic(sn);
      if (an) return { node: sn, analytic: an, closest: (q) => closest(an, q) };
      if (sn.name === 'BLENDED_EDGE') {
        // a fillet as a support: it is part of the pipe of its radius around its spine
        const b = blendOf(sn);
        if (!b) return null;
        return {
          node: sn,
          analytic: null,
          closest(q) {
            const c = b.spine.at(b.spine.param(q));
            const d = norm(sub(q, c));
            return { p: add(c, mul(d, b.r)), n: d };
          },
        };
      }
      return null;
    };
    const blendMemo = new Map<number, Blend | null>();
    function blendOf(bl: XTNode): Blend | null {
      if (blendMemo.has(bl.index)) return blendMemo.get(bl.index)!;
      blendMemo.set(bl.index, null);
      const f = bl.f;
      const sp = node(f.spine), spine = sp ? spineOf(sp) : null;
      const s0 = supportOf(node((f.surface as number[])[0])), s1 = supportOf(node((f.surface as number[])[1]));
      const r = Math.abs(num((f.range as number[])[0]));
      let b: Blend | null = null;
      // radius 0: a sharp edge (the spine itself), used as the support of a fillet rolling over that edge
      if ((f.blend_type === 'R' || f.blend_type === 'E') && spine && s0 && s1) {
        b = {
          spine,
          r,
          s0,
          s1,
          at(u, v) {
            const c = spine.at(u);
            const ua = norm(sub(s0.closest(c).p, c)), ub = norm(sub(s1.closest(c).p, c));
            const phi = Math.acos(Math.max(-1, Math.min(1, dot(ua, ub))));
            if (phi < 1e-9) return add(c, mul(ua, r));
            const k0 = Math.sin((1 - v) * phi) / Math.sin(phi), k1 = Math.sin(v * phi) / Math.sin(phi);
            return add(c, mul(add(mul(ua, k0), mul(ub, k1)), r));
          },
        };
      }
      blendMemo.set(bl.index, b);
      return b;
    }

    /** Point on a surface at its Parasolid parameters (for curves given on surfaces), null where unknown. */
    const pointOnSurface = (sn: XTNode | undefined, u: number, v: number): V3 | null => {
      const an = analytic(sn);
      if (an) return surfacePoint(an, u, v);
      if (sn?.name === 'BLENDED_EDGE') return blendOf(sn)?.at(u, v) ?? null;
      return null;
    };
    /** Nearest-point projection onto a surface node (analytic, offset, fillet), or onto a fillet's contact line. */
    const projector = (sn: XTNode | undefined, other?: XTNode): ((q: V3) => V3) | null => {
      if (!sn) return null;
      const an = analytic(sn);
      if (an) return (q) => closest(an, q).p;
      if (sn.name === 'OFFSET_SURF') {
        const base = analytic(node(sn.f.surface)), d = num(sn.f.offset);
        if (base)
          return (q) => {
            const c = closest(base, q);
            return add(c.p, mul(c.n, d));
          };
      }
      if (sn.name === 'BLENDED_EDGE') {
        const s = supportOf(sn);
        if (s) return (q) => s.closest(q).p;
      }
      if (sn.name === 'BLEND_BOUND') {
        // the line where a fillet touches one of its supports: exact for every spine point
        const bl = node(sn.f.blend), b = bl ? blendOf(bl) : null;
        if (b) {
          // on the support that is the curve's other surface (else the nearer one)
          const pick = other && b.s0.node.index === other.index ? b.s0 : other && b.s1.node.index === other.index ? b.s1 : null;
          return (q) => {
            const c = b.spine.at(b.spine.param(q));
            if (pick) return pick.closest(c).p;
            const p0 = b.s0.closest(c).p, p1 = b.s1.closest(c).p;
            return dist(p0, q) <= dist(p1, q) ? p0 : p1;
          };
        }
      }
      return null;
    };
    const interMemo = new Map<number, V3[]>();
    /** Points of an intersection curve: the file's chart, refined onto both surfaces between the chart points. */
    function intersectionPts(c: XTNode): V3[] {
      const known = interMemo.get(c.index);
      if (known) return known;
      const chart = ((node(c.f.chart)?.f.hvec as (V3 | null)[] | undefined) ?? []).filter((p): p is V3 => !!p);
      interMemo.set(c.index, chart);
      const [sa, sb] = (c.f.surface as number[]) ?? [];
      const A = projector(node(sa), node(sb)), B = projector(node(sb), node(sa));
      if (chart.length < 2 || (!A && !B)) return chart;
      const curveLike = (n: XTNode | undefined) => n?.name === 'BLEND_BOUND';
      const onBoth = (p: V3): V3 => {
        if (curveLike(node(sa)) && A) return A(p);
        if (curveLike(node(sb)) && B) return B(p);
        for (let k = 0; k < 24; k++) {
          const q = B ? B(A ? A(p) : p) : A!(p);
          const moved = dist(q, p);
          p = q;
          if (moved < 1e-13) break;
        }
        return p;
      };
      const out: V3[] = [chart[0]];
      for (let i = 0; i + 1 < chart.length; i++) {
        const a = chart[i], b = chart[i + 1];
        const k = Math.max(1, Math.min(16, Math.ceil(dist(a, b) / 0.00005)));
        for (let j = 1; j < k; j++) {
          const p = onBoth(add(a, mul(sub(b, a), j / k)));
          // keep only points that stayed between their neighbours (a failed projection is dropped)
          if (dist(p, add(a, mul(sub(b, a), j / k))) < 0.25 * dist(a, b) + 1e-9) out.push(p);
        }
        out.push(b);
      }
      interMemo.set(c.index, out);
      return out;
    }

    // ---------------- curves on surfaces: points
    function spPoints(sp: XTNode): V3[] | null {
      const sn = node(sp.f.surface);
      const b = node(sp.f.b_curve);
      if (!sn || !b || pointOnSurface(sn, 0, 0) === null) return null;
      const c = nurbsCurve(b);
      const t0 = c.U[c.deg], t1 = c.U[c.ctrl.length];
      const n = Math.max(32, c.ctrl.length * 16);
      return Array.from({ length: n + 1 }, (_, i) => {
        const uv = deBoor(c.deg, c.U, c.ctrl, c.w, t0 + ((t1 - t0) * i) / n);
        return pointOnSurface(sn, uv[0], uv[1])!;
      });
    }
    // ---------------- curves: STEP id in the curve's natural direction
    const curveMemo = new Map<number, number | null>();
    const curve = (c: XTNode): number | null => {
      if (curveMemo.has(c.index)) return curveMemo.get(c.index)!;
      let id: number | null = null;
      const f = c.f;
      switch (c.name) {
        case 'LINE':
          id = e(`LINE('',#${point(vec(f.pvec))},#${e(`VECTOR('',#${direction(vec(f.direction))},1.)`)})`);
          break;
        case 'CIRCLE':
          id = e(`CIRCLE('',#${axis2(vec(f.centre), vec(f.normal), vec(f.x_axis))},${real(L(num(f.radius)))})`);
          break;
        case 'ELLIPSE':
          id = e(`ELLIPSE('',#${axis2(vec(f.centre), vec(f.normal), vec(f.x_axis))},${real(L(num(f.major_radius)))},${real(L(num(f.minor_radius)))})`);
          break;
        case 'B_CURVE': {
          const b = nurbsCurve(c);
          if (b.dim !== 3) break;
          const ids = b.ctrl.map((p) => `#${point(p as V3)}`).join(',');
          const head = `${b.deg},(${ids}),.UNSPECIFIED.,.F.,.F.`;
          const knots = `(${b.mult.join(',')}),(${b.knots.map(real).join(',')}),.UNSPECIFIED.`;
          id = b.w
            ? e(`(BOUNDED_CURVE() B_SPLINE_CURVE(${head}) B_SPLINE_CURVE_WITH_KNOTS(${knots}) CURVE() GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_CURVE((${b.w.map(real).join(',')})) REPRESENTATION_ITEM(''))`)
            : e(`B_SPLINE_CURVE_WITH_KNOTS('',${head},${knots})`);
          break;
        }
        case 'INTERSECTION': {
          const pts = intersectionPts(c);
          if (pts.length >= 2) id = polyline(pts);
          break;
        }
        case 'SP_CURVE': {
          const pts = spPoints(c);
          if (pts) id = polyline(pts);
          else warnings.add('curves on B-spline or offset surfaces were replaced by straight lines');
          break;
        }
        case 'TRIMMED_CURVE': {
          const b = node(f.basis_curve);
          if (b) id = curve(b);
          break;
        }
        default:
          warnings.add(`${c.name.toLowerCase()} curves are not supported`);
      }
      curveMemo.set(c.index, id);
      return id;
    };
    /** Where a closed curve starts (for edges without vertices). */
    const curveStart = (c: XTNode): V3 => {
      const f = c.f;
      switch (c.name) {
        case 'CIRCLE':
          return add(vec(f.centre), mul(norm(vec(f.x_axis)), num(f.radius)));
        case 'ELLIPSE':
          return add(vec(f.centre), mul(norm(vec(f.x_axis)), num(f.major_radius)));
        case 'B_CURVE':
          return curvePts(c, 1)[0];
        case 'INTERSECTION':
          return intersectionPts(c)[0] ?? [0, 0, 0];
        case 'SP_CURVE':
          return spPoints(c)?.[0] ?? [0, 0, 0];
        case 'TRIMMED_CURVE':
          return vec(f.point_1);
        case 'LINE':
          return vec(f.pvec);
      }
      return [0, 0, 0];
    };

    // ---------------- vertices and edges
    const vertexMemo = new Map<number, number>();
    const vertexPoint = (v: number): number => {
      let id = vertexMemo.get(v);
      if (id === undefined) {
        const p = vec(must(must(v, 'vertex').f.point, 'point').f.pvec);
        vertexMemo.set(v, (id = e(`VERTEX_POINT('',#${point(p)})`)));
      }
      return id;
    };
    const vertexPos = (v: unknown): V3 | null => {
      const vn = node(v);
      return vn ? vec(node(vn.f.point)?.f.pvec) : null;
    };
    const edgeMemo = new Map<number, number | null>();
    /** STEP edge of a Parasolid edge, directed as the edge (from its negative fin's vertex to its positive fin's vertex). */
    const edgeCurve = (edge: XTNode): number | null => {
      if (edgeMemo.has(edge.index)) return edgeMemo.get(edge.index)!;
      let fp = must(edge.f.fin, 'fin');
      if (fp.f.sense !== '+') fp = must(fp.f.other, 'fin');
      const fm = node(fp.f.other);
      const vEnd = num(fp.f.vertex), vStart = num(fm?.f.vertex);
      let c = node(edge.f.curve);
      let flip = false;
      if (!c) {
        // tolerant edge: the fins carry the curves
        if (node(fp.f.curve)) c = node(fp.f.curve);
        else if (fm && node(fm.f.curve)) (c = node(fm.f.curve)), (flip = true);
      }
      let id: number | null = null;
      let geom = c ? curve(c) : null;
      let same = c ? (c.f.sense === '+') !== flip : true;
      if (c?.name === 'TRIMMED_CURVE' && geom !== null) {
        // which way the trimmed piece runs along its basis curve
        const a = vStart ? vertexPos(vStart) : null, p1 = vec(c.f.point_1), p2 = vec(c.f.point_2);
        const fwd = num(c.f.parm_2) >= num(c.f.parm_1);
        if (a) same = (dist(a, p1) <= dist(a, p2)) === fwd;
      }
      const s0 = vStart || vEnd, s1 = vEnd || vStart;
      if (!s0 || !s1) {
        // a ring: no vertices; one where the closed curve starts
        if (!c || geom === null) {
          edgeMemo.set(edge.index, null);
          return null;
        }
        const v = e(`VERTEX_POINT('',#${point(curveStart(c))})`);
        id = e(`EDGE_CURVE('',#${v},#${v},#${geom},${same ? '.T.' : '.F.'})`);
      } else {
        if (geom === null) {
          // no usable curve: a straight line between the vertices
          const a = vertexPos(s0)!, b = vertexPos(s1)!;
          geom = polyline([a, b]);
          same = true;
          if (c) warnings.add(`some ${c.name.toLowerCase()} edges were replaced by straight lines`);
        }
        const q = polyPts.get(geom);
        if (q) {
          const gap = L(Math.max(offCurve(vertexPos(s0)!, q), offCurve(vertexPos(s1)!, q)));
          const kind = c ? (c.name === 'TRIMMED_CURVE' ? `trimmed ${node(c.f.basis_curve)?.name}` : c.name) : 'none';
          endGaps[kind] = Math.max(endGaps[kind] ?? 0, gap);
          worstEnd = Math.max(worstEnd, gap);
        }
        id = e(`EDGE_CURVE('',#${vertexPoint(s0)},#${vertexPoint(s1)},#${geom},${same ? '.T.' : '.F.'})`);
      }
      edgeMemo.set(edge.index, id);
      return id;
    };

    /** Points along an edge (file frame), for the extent of fillet faces. */
    const edgeSamples = (edge: XTNode): V3[] => {
      const out: V3[] = [];
      let fp = must(edge.f.fin, 'fin');
      if (fp.f.sense !== '+') fp = must(fp.f.other, 'fin');
      const a = vertexPos(node(fp.f.other)?.f.vertex), b = vertexPos(fp.f.vertex);
      if (a) out.push(a);
      if (b) out.push(b);
      let c = node(edge.f.curve);
      if (c?.name === 'TRIMMED_CURVE') c = node(c.f.basis_curve);
      if (!c) return out;
      const f = c.f;
      if (c.name === 'CIRCLE' || c.name === 'ELLIPSE') {
        const ctr = vec(f.centre), nn = norm(vec(f.normal)), xx = norm(vec(f.x_axis)), yy = cross(nn, xx);
        const ra = num(c.name === 'CIRCLE' ? f.radius : f.major_radius), rb = num(c.name === 'CIRCLE' ? f.radius : f.minor_radius);
        const ang = (p: V3) => Math.atan2(dot(sub(p, ctr), yy) / rb, dot(sub(p, ctr), xx) / ra);
        const sgn = c.f.sense === '+' ? 1 : -1;
        let a0 = a ? ang(a) : 0, sweep = 2 * Math.PI;
        if (a && b) {
          const a1 = ang(b);
          sweep = (((a1 - a0) * sgn) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          if (sweep < 1e-9) sweep = 2 * Math.PI;
        } else a0 = 0;
        for (let i = 0; i <= 24; i++) {
          const t = a0 + (sgn * sweep * i) / 24;
          out.push(add(ctr, add(mul(xx, ra * Math.cos(t)), mul(yy, rb * Math.sin(t)))));
        }
      } else if (c.name === 'INTERSECTION') out.push(...intersectionPts(c));
      else if (c.name === 'B_CURVE') out.push(...curvePts(c, 24));
      else if (c.name === 'SP_CURVE') out.push(...(spPoints(c) ?? []));
      else if (c.name === 'LINE' && a && b) out.push(mul(add(a, b), 0.5));
      return out;
    };

    // ---------------- surfaces
    const surfMemo = new Map<number, number | null>();
    const surface = (s: XTNode): number | null => {
      if (surfMemo.has(s.index)) return surfMemo.get(s.index)!;
      let id: number | null = null;
      const f = s.f;
      switch (s.name) {
        case 'PLANE':
          id = e(`PLANE('',#${axis2(vec(f.pvec), vec(f.normal), vec(f.x_axis))})`);
          break;
        case 'CYLINDER':
          id = e(`CYLINDRICAL_SURFACE('',#${axis2(vec(f.pvec), vec(f.axis), vec(f.x_axis))},${real(L(num(f.radius)))})`);
          break;
        case 'CONE': {
          let ang = Math.atan2(num(f.sin_half_angle), num(f.cos_half_angle, 1));
          let ax = vec(f.axis);
          // STEP cones open along their axis with a positive angle; the outward normal is the same either way
          if (ang < 0) (ang = -ang), (ax = mul(ax, -1));
          id = e(`CONICAL_SURFACE('',#${axis2(vec(f.pvec), ax, vec(f.x_axis))},${real(L(Math.abs(num(f.radius))))},${real(ang)})`);
          break;
        }
        case 'SPHERE':
          id = e(`SPHERICAL_SURFACE('',#${axis2(vec(f.centre), vec(f.axis), vec(f.x_axis))},${real(L(num(f.radius)))})`);
          break;
        case 'TORUS': {
          const R = num(f.major_radius), r = num(f.minor_radius);
          if (r > R) warnings.add('self-intersecting tori were read as ordinary tori');
          id = e(`TOROIDAL_SURFACE('',#${axis2(vec(f.centre), vec(f.axis), vec(f.x_axis))},${real(L(R))},${real(L(r))})`);
          break;
        }
        case 'SWEPT_SURF': {
          const sec = node(f.section), cid = sec ? curve(sec) : null;
          if (cid !== null) id = e(`SURFACE_OF_LINEAR_EXTRUSION('',#${cid},#${e(`VECTOR('',#${direction(vec(f.sweep))},1.)`)})`);
          break;
        }
        case 'SPUN_SURF': {
          const pr = node(f.profile), cid = pr ? curve(pr) : null;
          if (cid !== null) id = e(`SURFACE_OF_REVOLUTION('',#${cid},#${e(`AXIS1_PLACEMENT('',#${point(vec(f.base))},#${direction(vec(f.axis))})`)})`);
          break;
        }
        case 'OFFSET_SURF': {
          const b = node(f.surface), bid = b ? surface(b) : null;
          if (bid !== null) id = e(`OFFSET_SURFACE('',#${bid},${real(L(num(f.offset)))},.F.)`);
          break;
        }
        case 'B_SURFACE': {
          const ns = node(f.nurbs);
          if (!ns) break;
          const g = ns.f;
          const pu = num(g.u_degree), pv = num(g.v_degree), nu = num(g.n_u_vertices), nv = num(g.n_v_vertices), dim = num(g.vertex_dim), rational = !!g.rational;
          const raw = ((node(g.bspline_vertices)?.f.vertices as number[]) ?? []).map((v) => num(v));
          const um = ((node(g.u_knot_mult)?.f.mult as number[]) ?? []).map((v) => num(v)), vm = ((node(g.v_knot_mult)?.f.mult as number[]) ?? []).map((v) => num(v));
          const uk = ((node(g.u_knots)?.f.knots as number[]) ?? []).map((v) => num(v)), vk = ((node(g.v_knots)?.f.knots as number[]) ?? []).map((v) => num(v));
          if (raw.length < nu * nv * dim) break;
          warnings.add('B-spline surfaces were converted without being checked against a sample file');
          const rows: string[] = [], ws: string[] = [];
          for (let i = 0; i < nu; i++) {
            const r: string[] = [], wr: string[] = [];
            for (let j = 0; j < nv; j++) {
              const k = (i * nv + j) * dim, wt = rational ? raw[k + dim - 1] : 1;
              r.push(`#${point([raw[k] / wt, raw[k + 1] / wt, raw[k + 2] / wt])}`);
              wr.push(real(wt));
            }
            rows.push(`(${r.join(',')})`);
            ws.push(`(${wr.join(',')})`);
          }
          const head = `${pu},${pv},(${rows.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.`;
          const kn = `(${um.join(',')}),(${vm.join(',')}),(${uk.map(real).join(',')}),(${vk.map(real).join(',')}),.UNSPECIFIED.`;
          id = rational
            ? e(`(BOUNDED_SURFACE() B_SPLINE_SURFACE(${head}) B_SPLINE_SURFACE_WITH_KNOTS(${kn}) GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_SURFACE((${ws.join(',')})) REPRESENTATION_ITEM('') SURFACE())`)
            : e(`B_SPLINE_SURFACE_WITH_KNOTS('',${head},${kn})`);
          break;
        }
        default:
          warnings.add(`faces on ${s.name.toLowerCase()} surfaces are left out`);
      }
      surfMemo.set(s.index, id);
      return id;
    };

    /** Outward normal of the material at p on an analytic support surface, from a face on it (null without one). */
    const supportOutward = (s: Support, p: V3): V3 | null => {
      if (!s.analytic) return null;
      const fs = facesOnSurface.get(s.node.index);
      if (!fs?.length) return null;
      const fc = fs[0];
      const sg = (s.node.f.sense === '+' ? 1 : -1) * (fc.f.sense === '+' ? 1 : -1);
      return mul(s.closest(p).n, sg);
    };

    /** A fillet face: a B-spline surface through points of the exact fillet, and its orientation. */
    const blendSurface = (face: XTNode, bl: XTNode): { id: number; same: boolean } | null => {
      const b = blendOf(bl);
      if (!b || !(b.r > 0)) {
        const ss = (bl.f.surface as number[]).map((i) => {
          const n = node(i);
          return n?.name === 'BLENDED_EDGE' && !blendOf(n) ? `failed-blend(${(n.f.surface as number[]).map((j) => node(j)?.name).join('+')} spine ${node(n.f.spine)?.name})` : n?.name;
        });
        skipped.push(`face ${face.index}: fillet ${bl.f.blend_type} r=${JSON.stringify(bl.f.range)} on ${ss.join('/')} spine ${node(bl.f.spine)?.name}${node(bl.f.spine) && !spineOf(node(bl.f.spine)!) ? ' (no spine)' : ''}`);
        warnings.add('fillets of variable radius, or between B-spline or offset faces, are left out');
        return null;
      }
      const { spine } = b;
      // the extent along the spine: from the face's boundary
      const ts: number[] = [];
      let ring = false;
      for (let loop = node(face.f.loop); loop; loop = node(loop.f.next)) {
        let fin = node(loop.f.fin);
        for (let g = 0; fin && g < 100000; g++) {
          const ed = node(fin.f.edge);
          if (ed) {
            if (!node(fin.f.vertex)) ring = true;
            for (const p of edgeSamples(ed)) ts.push(spine.param(p));
          }
          fin = node(fin.f.forward);
          if (!fin || fin.index === loop.f.fin) break;
        }
      }
      if (!ts.length) return null;
      let t0: number, t1: number;
      if (spine.periodic) {
        const period = spine.period;
        const a = ts.map((t) => ((t % period) + period) % period).sort((x, y) => x - y);
        let gap = a[0] + period - a[a.length - 1], at = a.length - 1;
        for (let i = 0; i + 1 < a.length; i++) if (a[i + 1] - a[i] > gap) (gap = a[i + 1] - a[i]), (at = i);
        if (ring || gap < 1e-3) (t0 = 0), (t1 = period);
        else {
          t0 = a[(at + 1) % a.length];
          t1 = a[at];
          if (t1 <= t0) t1 += period;
          const m = Math.min(0.05 * (t1 - t0), 0.5 * (period - (t1 - t0)), 0.05);
          (t0 -= m), (t1 += m);
        }
      } else {
        t0 = Math.min(...ts);
        t1 = Math.max(...ts);
        const m = 0.03 * (t1 - t0) + 1e-9;
        (t0 -= m), (t1 += m);
      }
      const arcLen = (t1 - t0) * spine.scale;
      const nu = Math.max(6, Math.min(spine.periodic ? 400 : 160, Math.ceil(arcLen / 0.0004) + 1), spine.periodic ? Math.ceil((t1 - t0) / (Math.PI / 24)) + 1 : 0);
      const nv = 9;
      const us = Array.from({ length: nu }, (_, i) => t0 + ((t1 - t0) * i) / (nu - 1));
      const vs = Array.from({ length: nv }, (_, j) => -0.04 + (1.08 * j) / (nv - 1));
      const grid: V3[][] = us.map((t) => vs.map((v) => b.at(t, v)));
      const bs = interpolateSurface(grid, us.map((t) => (t - t0) / (t1 - t0)), vs);
      const ids = bs.ctrl.map((row) => `(${row.map((p) => `#${point(p)}`).join(',')})`);
      const km = (U: number[]) => {
        const k: number[] = [], m: number[] = [];
        for (const u of U) {
          if (k.length && Math.abs(u - k[k.length - 1]) < 1e-12) m[m.length - 1]++;
          else (k.push(u), m.push(1));
        }
        return { k, m };
      };
      const ku = km(bs.U), kv = km(bs.V);
      const id = e(
        `B_SPLINE_SURFACE_WITH_KNOTS('',${bs.pu},${bs.pv},(${ids.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(${ku.m.join(',')}),(${kv.m.join(',')}),(${ku.k.map(real).join(',')}),(${kv.k.map(real).join(',')}),.UNSPECIFIED.)`,
      );
      // orientation: the fillet is tangent to its supports, so at a contact line its outward normal is theirs
      const i = Math.floor(nu / 2);
      let same = true, decided = false;
      for (const [s, j0, j1] of [[b.s0, 1, 2], [b.s1, nv - 3, nv - 2]] as const) {
        const out = supportOutward(s, grid[i][s === b.s0 ? 1 : nv - 2]);
        if (!out) continue;
        const du = sub(grid[Math.min(nu - 1, i + 1)][j0], grid[Math.max(0, i - 1)][j0]);
        const dv = sub(grid[i][j1], grid[i][j0]);
        same = dot(cross(du, dv), out) > 0;
        decided = true;
        break;
      }
      if (!decided) warnings.add('some fillet faces may face the wrong way');
      return { id, same };
    };
    // ---------------- faces
    const faceOf = (fc: XTNode, flip: boolean): number | null => {
      const sn = node(fc.f.surface);
      if (!sn) return null;
      let sid: number | null, same: boolean;
      if (sn.name === 'BLENDED_EDGE') {
        const b = blendSurface(fc, sn);
        if (!b) return null;
        sid = b.id;
        // the orientation comes from the supports' faces (their senses are already in it)
        same = b.same;
      } else if (sn.name === 'SPHERE') {
        // a sphere of its own for each face, its poles and seam turned away from the face: a small corner patch
        // with a pole or the seam inside it meshes badly (the shape and the outward normal are the same either way)
        const ctr = vec(sn.f.centre);
        let mid: V3 = [0, 0, 0];
        let n = 0;
        for (let loop = node(fc.f.loop); loop; loop = node(loop.f.next)) {
          let fin = node(loop.f.fin);
          for (let g = 0; fin && g < 100000; g++) {
            const ed = node(fin.f.edge);
            if (ed) for (const p of edgeSamples(ed)) (mid = add(mid, norm(sub(p, ctr)))), n++;
            fin = node(fin.f.forward);
            if (!fin || fin.index === loop.f.fin) break;
          }
        }
        const towards = n && len(mid) > 1e-9 ? norm(mid) : norm(vec(sn.f.x_axis));
        const axis = perp(towards);
        sid = e(`SPHERICAL_SURFACE('',#${axis2(ctr, axis, mul(towards, -1))},${real(L(num(sn.f.radius)))})`);
        same = (sn.f.sense === '+') === (fc.f.sense === '+');
      } else {
        sid = surface(sn);
        same = (sn.f.sense === '+') === (fc.f.sense === '+');
      }
      if (sid === null) return null;
      if (flip) same = !same;
      const bounds: string[] = [];
      for (let loop = node(fc.f.loop); loop; loop = node(loop.f.next)) {
        const oes: string[] = [];
        let fin = node(loop.f.fin), vertexOnly: number | null = null;
        for (let g = 0; fin && g < 100000; g++) {
          const ed = node(fin.f.edge);
          if (ed) {
            const ec = edgeCurve(ed);
            if (ec !== null) oes.push(`#${e(`ORIENTED_EDGE('',*,*,#${ec},${fin.f.sense === '+' ? '.T.' : '.F.'})`)}`);
          } else if (node(fin.f.vertex)) vertexOnly = num(fin.f.vertex);
          fin = node(fin.f.forward);
          if (!fin || fin.index === loop.f.fin) break;
        }
        if (oes.length) bounds.push(`#${e(`FACE_BOUND('',#${e(`EDGE_LOOP('',(${oes.join(',')}))`)},.T.)`)}`);
        else if (vertexOnly) bounds.push(`#${e(`FACE_BOUND('',#${e(`VERTEX_LOOP('',#${vertexPoint(vertexOnly)})`)},.T.)`)}`);
      }
      if (!bounds.length) return null;
      return e(`ADVANCED_FACE('',(${bounds.join(',')}),#${sid},${same ? '.T.' : '.F.'})`);
    };

    // the body's shells and their faces
    const shells: number[] = [];
    for (const n of N.values()) if (n.name === 'SHELL' && n.f.body === body.index) shells.push(n.index);
    const items: number[] = [];
    let faces = 0;
    const faceNodes: number[] = [];
    const solidShells: { id: number; size: number }[] = [];
    for (const sh of shells) {
      const fs = facesOfShell.get(sh) ?? [];
      const ids: number[] = [];
      for (const fc of fs) {
        // a face with the body's material on its front: reversed
        const flip = !sheetType && fc.f.shell !== sh;
        const id = faceOf(fc, flip);
        if (id !== null) (ids.push(id), faceNodes.push(fc.index));
      }
      if (!ids.length) continue;
      faces += ids.length;
      const list = ids.map((i) => `#${i}`).join(',');
      if (sheetType) items.push(e(`SHELL_BASED_SURFACE_MODEL('',(#${e(`OPEN_SHELL('',(${list}))`)}))`));
      else solidShells.push({ id: e(`CLOSED_SHELL('',(${list}))`), size: ids.length });
    }
    if (!sheetType && solidShells.length) {
      solidShells.sort((a, b) => b.size - a.size);
      const [outer, ...voids] = solidShells;
      items.push(
        voids.length
          ? e(`BREP_WITH_VOIDS('',#${outer.id},(${voids.map((v) => `#${e(`ORIENTED_CLOSED_SHELL('',*,#${v.id},.F.)`)}`).join(',')}))`)
          : e(`MANIFOLD_SOLID_BREP('',#${outer.id})`),
      );
    }
    if (!items.length) return null;
    const kind = sheetType ? 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION' : 'ADVANCED_BREP_SHAPE_REPRESENTATION';
    const origin = e(`AXIS2_PLACEMENT_3D('',#${e("CARTESIAN_POINT('',(0.,0.,0.))")},$,$)`);
    const rep = e(`${kind}('',(${[...items, origin].map((i) => `#${i}`).join(',')}),#${ctx})`);
    return { rep, sheet: sheetType, faces, faceNodes };
  }

  const date = new Date().toISOString().slice(0, 19);
  const step = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    `FILE_NAME(${strq(baseName + '.stp')},'${date}',(''),(''),'','','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  return { step, bodies: out, warnings: [...warnings], worstEnd, endGaps, skipped };
}
