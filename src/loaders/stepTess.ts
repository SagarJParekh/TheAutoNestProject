/**
 * Reader for STEP files whose shapes are triangulated rather than exact
 * (AP242 tessellated geometry: TESSELLATED_SOLID / TESSELLATED_SHELL made of
 * TRIANGULATED_FACE, COMPLEX_TRIANGULATED_FACE and the surface-set forms).
 * OpenCascade's STEP reader in the browser does not read these, so they come
 * in through this reader instead: triangles, the file's length unit, and the
 * placements of an assembly's parts.
 */
import type { ImportedBody } from './types';

type Arg = number | string | null | Arg[] | { ref: number } | { enum: string } | { typed: string; args: Arg[] };

interface Raw {
  type: string;
  /** the text inside the outer brackets (simple entity), or the whole "(A(..) B(..))" text (complex entity) */
  body: string;
  complex: boolean;
}

/** Split the DATA section into entity instances: #id → type and raw text, without parsing the arguments yet. */
function index(text: string): Map<number, Raw> {
  const out = new Map<number, Raw>();
  const data = text.indexOf('DATA;');
  let i = data >= 0 ? data + 5 : 0;
  const n = text.length;
  while (i < n) {
    const hash = text.indexOf('#', i);
    if (hash < 0) break;
    // a statement: #id = … ;  (strings may hold ';')
    let j = hash + 1;
    while (j < n && text.charCodeAt(j) >= 48 && text.charCodeAt(j) <= 57) j++;
    const id = Number(text.slice(hash + 1, j));
    while (j < n && /\s/.test(text[j])) j++;
    if (text[j] !== '=' || !id) {
      i = j + 1;
      continue;
    }
    j++;
    const start = j;
    let inStr = false;
    for (; j < n; j++) {
      const c = text[j];
      if (inStr) {
        if (c === "'") {
          if (text[j + 1] === "'") j++;
          else inStr = false;
        }
      } else if (c === "'") inStr = true;
      else if (c === ';') break;
    }
    const stmt = text.slice(start, j).trim();
    i = j + 1;
    if (stmt.startsWith('(')) out.set(id, { type: '', body: stmt, complex: true });
    else {
      const p = stmt.indexOf('(');
      if (p < 0) continue;
      out.set(id, { type: stmt.slice(0, p).trim().toUpperCase(), body: stmt.slice(p + 1, stmt.lastIndexOf(')')), complex: false });
    }
  }
  return out;
}

/** Parse a comma-separated argument list. */
function parseArgs(s: string): Arg[] {
  let i = 0;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const value = (): Arg => {
    ws();
    const c = s[i];
    if (c === '(') {
      i++;
      const list: Arg[] = [];
      ws();
      if (s[i] === ')') {
        i++;
        return list;
      }
      for (;;) {
        list.push(value());
        ws();
        if (s[i] === ',') i++;
        else {
          i++;
          return list;
        }
      }
    }
    if (c === "'") {
      let out = '';
      i++;
      for (; i < s.length; i++) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            out += "'";
            i++;
          } else break;
        } else out += s[i];
      }
      i++;
      return out;
    }
    if (c === '#') {
      i++;
      const st = i;
      while (i < s.length && /\d/.test(s[i])) i++;
      return { ref: Number(s.slice(st, i)) };
    }
    if (c === '.') {
      const e = s.indexOf('.', i + 1);
      const v = s.slice(i + 1, e);
      i = e + 1;
      return { enum: v };
    }
    if (c === '$' || c === '*') {
      i++;
      return null;
    }
    if (/[A-Za-z]/.test(c)) {
      // a typed value: LENGTH_MEASURE(1.E-05)
      const st = i;
      while (i < s.length && /[\w]/.test(s[i])) i++;
      const typed = s.slice(st, i).toUpperCase();
      ws();
      const inner = s[i] === '(' ? (value() as Arg[]) : [];
      return { typed, args: inner };
    }
    const st = i;
    while (i < s.length && /[-+\d.eE]/.test(s[i])) i++;
    return Number(s.slice(st, i));
  };
  const out: Arg[] = [];
  ws();
  while (i < s.length) {
    out.push(value());
    ws();
    if (s[i] === ',') i++;
    else break;
  }
  return out;
}

/** The parts of a complex entity: "(A(..) B(..))" → { A: args, B: args }. */
function complexParts(body: string): Map<string, Arg[]> {
  const out = new Map<string, Arg[]>();
  const s = body.slice(1, body.lastIndexOf(')'));
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    const st = i;
    while (i < s.length && /[\w]/.test(s[i])) i++;
    const name = s.slice(st, i).toUpperCase();
    if (!name) break;
    while (i < s.length && /\s/.test(s[i])) i++;
    // the bracketed arguments (strings may hold brackets)
    let depth = 0, inStr = false;
    const a = i;
    for (; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (c === "'") {
          if (s[i + 1] === "'") i++;
          else inStr = false;
        }
      } else if (c === "'") inStr = true;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) {
        i++;
        break;
      }
    }
    out.set(name, parseArgs(s.slice(a + 1, i - 1)));
  }
  return out;
}

const isRef = (a: Arg | undefined): a is { ref: number } => !!a && typeof a === 'object' && 'ref' in a;
const nums = (a: Arg | undefined): number[] => (Array.isArray(a) ? a.map((x) => (typeof x === 'number' ? x : 0)) : []);

/** Does this file hold tessellated shapes? (cheap check before OpenCascade) */
export function hasTessellation(text: string): boolean {
  return /TRIANGULATED_(FACE|SURFACE_SET)\s*\(/i.test(text);
}

/** Read the tessellated shapes of a STEP file into bodies (millimetres). */
export function readTessellatedStep(text: string, baseName: string): ImportedBody[] {
  const raw = index(text);
  const parsed = new Map<number, Arg[]>();
  const args = (id: number): Arg[] => {
    let a = parsed.get(id);
    if (!a) {
      const r = raw.get(id);
      a = r && !r.complex ? parseArgs(r.body) : [];
      parsed.set(id, a);
    }
    return a;
  };
  const type = (id: number) => raw.get(id)?.type ?? '';
  const byType = (t: string) => [...raw].filter(([, r]) => r.type === t).map(([id]) => id);

  // ---- length unit of a representation context (mm per unit)
  const unitScale = (unitId: number): number | null => {
    const r = raw.get(unitId);
    if (!r) return null;
    if (r.complex) {
      const parts = complexParts(r.body);
      if (!parts.has('LENGTH_UNIT')) return null;
      const si = parts.get('SI_UNIT');
      if (si) {
        const pre = (si[0] as { enum: string } | null)?.enum?.toUpperCase();
        const base = pre === 'MILLI' ? 1 : pre === 'CENTI' ? 10 : pre === 'DECI' ? 100 : pre === 'KILO' ? 1e6 : pre === 'MICRO' ? 1e-3 : 1000;
        return base;
      }
      const conv = parts.get('CONVERSION_BASED_UNIT');
      if (conv) {
        const name = String(conv[0] ?? '').toUpperCase();
        if (name.includes('INCH')) return 25.4;
        if (name.includes('FOOT') || name.includes('FEET')) return 304.8;
        // the conversion factor: a length measure × a unit
        const mwu = isRef(conv[1]) ? args(conv[1].ref) : [];
        const f = mwu[0] && typeof mwu[0] === 'object' && 'typed' in mwu[0] ? Number((mwu[0] as { args: Arg[] }).args[0]) : NaN;
        const base = isRef(mwu[1]) ? unitScale(mwu[1].ref) : null;
        if (Number.isFinite(f) && base) return f * base;
      }
    }
    return null;
  };
  const contextScale = new Map<number, number>();
  const scaleOf = (ctx: number): number => {
    const known = contextScale.get(ctx);
    if (known !== undefined) return known;
    let s = 1;
    const r = raw.get(ctx);
    if (r?.complex) {
      const units = complexParts(r.body).get('GLOBAL_UNIT_ASSIGNED_CONTEXT');
      const list = Array.isArray(units?.[0]) ? (units![0] as Arg[]) : [];
      for (const u of list) {
        const v = isRef(u) ? unitScale(u.ref) : null;
        if (v) {
          s = v;
          break;
        }
      }
    }
    contextScale.set(ctx, s);
    return s;
  };

  // ---- placements: an AXIS2_PLACEMENT_3D as a 4×4 (column-major)
  const point = (id: number | undefined): number[] => (id ? nums(args(id)[1]) : [0, 0, 0]);
  const direction = (id: number | undefined, def: number[]) => {
    if (!id) return def;
    const d = nums(args(id)[1]);
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    return d.map((x) => x / l);
  };
  const placement = (id: number): number[] => {
    const a = args(id);
    const o = point(isRef(a[1]) ? a[1].ref : undefined);
    const z = direction(isRef(a[2]) ? a[2].ref : undefined, [0, 0, 1]);
    let x = direction(isRef(a[3]) ? a[3].ref : undefined, [1, 0, 0]);
    const dz = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
    x = [x[0] - dz * z[0], x[1] - dz * z[1], x[2] - dz * z[2]];
    const lx = Math.hypot(x[0], x[1], x[2]) || 1;
    x = x.map((v) => v / lx);
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, o[0], o[1], o[2], 1];
  };
  const mul = (a: number[], b: number[]) => {
    const r = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) for (let k = 0; k < 4; k++) r[c * 4 + rr] += a[k * 4 + rr] * b[c * 4 + k];
    return r;
  };
  const invRigid = (m: number[]) => {
    // rotation transposed, translation −Rᵀt
    const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
    const t = [m[12], m[13], m[14]];
    r[12] = -(r[0] * t[0] + r[4] * t[1] + r[8] * t[2]);
    r[13] = -(r[1] * t[0] + r[5] * t[1] + r[9] * t[2]);
    r[14] = -(r[2] * t[0] + r[6] * t[1] + r[10] * t[2]);
    return r;
  };
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  // ---- the representation graph: same-frame links and placed children
  const same = new Map<number, number[]>();
  const children = new Map<number, { child: number; m: number[] }[]>();
  const placedChild = new Set<number>();
  const link = (a: number, b: number) => {
    (same.get(a) ?? same.set(a, []).get(a)!).push(b);
    (same.get(b) ?? same.set(b, []).get(b)!).push(a);
  };
  for (const [id, r] of raw) {
    if (r.type === 'SHAPE_REPRESENTATION_RELATIONSHIP' || r.type === 'REPRESENTATION_RELATIONSHIP') {
      const a = args(id);
      if (isRef(a[2]) && isRef(a[3])) link(a[2].ref, a[3].ref);
    } else if (r.complex && r.body.includes('REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')) {
      const parts = complexParts(r.body);
      const rr = parts.get('REPRESENTATION_RELATIONSHIP') ?? [];
      const tr = parts.get('REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION') ?? [];
      const child = isRef(rr[2]) ? rr[2].ref : 0, parent = isRef(rr[3]) ? rr[3].ref : 0;
      const idt = isRef(tr[0]) ? tr[0].ref : 0;
      if (!child || !parent || type(idt) !== 'ITEM_DEFINED_TRANSFORMATION') continue;
      const ta = args(idt);
      const p1 = isRef(ta[2]) && type(ta[2].ref) === 'AXIS2_PLACEMENT_3D' ? placement(ta[2].ref) : I;
      const p2 = isRef(ta[3]) && type(ta[3].ref) === 'AXIS2_PLACEMENT_3D' ? placement(ta[3].ref) : I;
      (children.get(parent) ?? children.set(parent, []).get(parent)!).push({ child, m: mul(p2, invRigid(p1)) });
      placedChild.add(child);
    }
  }

  // ---- triangles of the tessellated items
  const coords = new Map<number, Float64Array>();
  const coordsOf = (id: number) => {
    let c = coords.get(id);
    if (!c) {
      const a = args(id);
      const list = Array.isArray(a[2]) ? (a[2] as Arg[]) : [];
      c = new Float64Array(list.length * 3);
      list.forEach((p, k) => {
        const v = nums(p);
        c![k * 3] = v[0] ?? 0;
        c![k * 3 + 1] = v[1] ?? 0;
        c![k * 3 + 2] = v[2] ?? 0;
      });
      coords.set(id, c);
    }
    return c;
  };
  /** one face / surface set: its coordinates and triangles (0-based indices into them) */
  const faceTris = (id: number): { pts: Float64Array; tris: number[] } | null => {
    const t = type(id);
    const a = args(id);
    if (!isRef(a[1])) return null;
    const pts = coordsOf(a[1].ref);
    // faces have a geometric link before the point index list; surface sets do not
    const isFace = t === 'TRIANGULATED_FACE' || t === 'COMPLEX_TRIANGULATED_FACE';
    const pn = nums(a[isFace ? 5 : 4]);
    const at = (k: number) => (pn.length ? pn[k - 1] : k) - 1;
    const tris: number[] = [];
    const add = (i: number, j: number, k: number) => {
      if (i !== j && j !== k && i !== k) tris.push(at(i), at(j), at(k));
    };
    if (t === 'TRIANGULATED_FACE' || t === 'TRIANGULATED_SURFACE_SET') {
      for (const tri of (a[isFace ? 6 : 5] as Arg[]) ?? []) {
        const v = nums(tri);
        add(v[0], v[1], v[2]);
      }
    } else {
      const strips = (a[isFace ? 6 : 5] as Arg[]) ?? [], fans = (a[isFace ? 7 : 6] as Arg[]) ?? [];
      for (const st of strips) {
        const v = nums(st);
        for (let k = 0; k + 2 < v.length; k++) if (k % 2 === 0) add(v[k], v[k + 1], v[k + 2]);
        else add(v[k + 1], v[k], v[k + 2]);
      }
      for (const fan of fans) {
        const v = nums(fan);
        for (let k = 1; k + 1 < v.length; k++) add(v[0], v[k], v[k + 1]);
      }
    }
    return { pts, tris };
  };
  const FACE_TYPES = new Set(['TRIANGULATED_FACE', 'COMPLEX_TRIANGULATED_FACE', 'TRIANGULATED_SURFACE_SET', 'COMPLEX_TRIANGULATED_SURFACE_SET']);
  /** the faces of an item: a face itself, or the faces of a tessellated solid / shell */
  const facesOf = (id: number): number[] => {
    const t = type(id);
    if (FACE_TYPES.has(t)) return [id];
    if (t === 'TESSELLATED_SOLID' || t === 'TESSELLATED_SHELL' || t === 'TESSELLATED_GEOMETRIC_SET') {
      const list = args(id)[1];
      return Array.isArray(list) ? list.filter(isRef).map((r) => r.ref).filter((r) => FACE_TYPES.has(type(r))) : [];
    }
    return [];
  };

  // ---- representations holding tessellated items, and where they are placed
  const reps = [...raw].filter(([, r]) => !r.complex && r.type.endsWith('REPRESENTATION')).map(([id]) => id);
  const worlds = new Map<number, number[][]>();
  const visit = (rep: number, m: number[], seen: Set<string>) => {
    const key = `${rep}:${m.map((v) => v.toFixed(6)).join(',')}`;
    if (seen.has(key)) return;
    seen.add(key);
    (worlds.get(rep) ?? worlds.set(rep, []).get(rep)!).push(m);
    for (const o of same.get(rep) ?? []) visit(o, m, seen);
    for (const c of children.get(rep) ?? []) visit(c.child, mul(m, c.m), seen);
  };
  const seen = new Set<string>();
  const roots = reps.filter((r) => !placedChild.has(r) && !(same.get(r) ?? []).some((o) => placedChild.has(o)));
  for (const r of roots) visit(r, I, seen);
  for (const r of reps) if (!worlds.has(r)) visit(r, I, seen);

  const nameOfRep = new Map<number, string>();
  for (const id of byType('SHAPE_DEFINITION_REPRESENTATION')) {
    const a = args(id);
    if (!isRef(a[0]) || !isRef(a[1])) continue;
    // product definition shape → product definition → formation → product name
    const pds = args(a[0].ref), pd = isRef(pds[2]) ? args(pds[2].ref) : [], pdf = isRef(pd[2]) ? args(pd[2].ref) : [], prod = isRef(pdf[2]) ? args(pdf[2].ref) : [];
    const nm = String(prod[1] || prod[0] || '');
    if (nm) nameOfRep.set(a[1].ref, nm);
  }
  const repName = (rep: number): string => nameOfRep.get(rep) ?? (same.get(rep) ?? []).map((o) => nameOfRep.get(o)).find(Boolean) ?? '';

  const bodies: ImportedBody[] = [];
  for (const rep of reps) {
    const a = args(rep);
    const items = Array.isArray(a[1]) ? (a[1] as Arg[]).filter(isRef).map((r) => r.ref) : [];
    // a tessellated solid / shell is a part; loose faces of the representation together make one more
    const groups: number[][] = [];
    const loose: number[] = [];
    for (const it of items) {
      const f = facesOf(it);
      if (!f.length) continue;
      if (FACE_TYPES.has(type(it))) loose.push(...f);
      else groups.push(f);
    }
    if (loose.length) groups.push(loose);
    if (!groups.length) continue;
    const scale = isRef(a[2]) ? scaleOf(a[2].ref) : 1;
    const ms = worlds.get(rep) ?? [I];
    for (const m of ms)
      groups.forEach((faces) => {
        const pos: number[] = [], idx: number[] = [];
        for (const f of faces) {
          const r = faceTris(f);
          if (!r) continue;
          const base = pos.length / 3;
          const n = r.pts.length / 3;
          for (let k = 0; k < n; k++) {
            const x = r.pts[k * 3], y = r.pts[k * 3 + 1], z = r.pts[k * 3 + 2];
            pos.push(
              (m[0] * x + m[4] * y + m[8] * z + m[12]) * scale,
              (m[1] * x + m[5] * y + m[9] * z + m[13]) * scale,
              (m[2] * x + m[6] * y + m[10] * z + m[14]) * scale,
            );
          }
          for (const t of r.tris) if (t >= 0 && t < n) idx.push(base + t);
          // a face with a bad index is dropped rather than read wrong
          if (idx.length % 3) idx.length -= idx.length % 3;
        }
        if (idx.length < 3) return;
        const nm = repName(rep) || String(a[0] || '') || baseName;
        bodies.push({ name: groups.length > 1 || ms.length > 1 ? `${nm} ${bodies.length + 1}` : nm, positions: Float32Array.from(pos), indices: Uint32Array.from(idx) });
      });
  }
  return bodies;
}
