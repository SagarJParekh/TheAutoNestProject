import { describe, expect, it } from 'vitest';
import { importFile } from '../src/loaders/pipeline';
import { getLoader } from '../src/loaders';
import { readXT, xtToStep } from '../src/loaders/xt';
import { BASE_SCHEMA } from '../src/loaders/xt/schema';
import { interpolateSurface, surfaceAt, type V3 } from '../src/loaders/xt/geom';
import { isWatertight, meshVolume } from '../src/geometry';

type Val = number | string | boolean | null | number[];
interface Spec {
  type: number;
  index: number;
  f: Record<string, Val>;
}

/**
 * Write a Parasolid text file from nodes, in the base schema's field order
 * (missing fields: 0, '+', F, null). With `edits`, the file names a later
 * schema: every node type says "unchanged" (255) the first time, and POINT
 * gains an appended int field, as files from SOLIDWORKS do.
 */
function writeXT(nodes: Spec[], edits = false): string {
  let s = '';
  const num = (v: number) => (s += `${v} `);
  const str = (t: string) => (s += `${t.length} ${t}`);
  const seen = new Set<number>();
  s += 'T';
  str(' : TRANSMIT FILE created by modeller version 3601228');
  str(edits ? 'SCH_3601228_36001_13006' : 'SCH_1300000_13006');
  if (edits) num(0);
  num(0);
  for (const n of nodes) {
    const lay = BASE_SCHEMA.get(n.type)!;
    num(n.type);
    if (edits && !seen.has(n.type)) {
      seen.add(n.type);
      if (n.type === 29) {
        num(lay.fields.length + 1);
        s += 'C'.repeat(lay.fields.length);
        s += 'A';
        str('extra');
        s += '0 0 1 d';
        s += 'Z';
      } else num(255);
    }
    num(n.index);
    for (const fd of lay.fields) {
      const v = n.f[fd.name];
      const one = (t: string, x: Val) => {
        if (t === 'c') s += typeof x === 'string' ? x : '+';
        else if (t === 'l') s += x ? 'T' : 'F';
        else if (t === 'v' || t === 'h') {
          if (Array.isArray(x)) x.forEach(num);
          else s += '?';
        } else if (t === 'f' && x === null) s += '?';
        else num(typeof x === 'number' ? x : 0);
      };
      if (fd.count > 1) for (let i = 0; i < fd.count; i++) one(fd.type, Array.isArray(v) ? (v as number[])[i] : 0);
      else one(fd.type, v ?? (fd.type === 'f' || fd.type === 'v' ? null : fd.type === 'c' ? '+' : 0));
    }
    if (edits && n.type === 29) num(7);
  }
  num(1);
  // wrap at 80 characters as Parasolid does: a separating space never ends a line (it starts the next one)
  const out: string[] = [];
  for (let i = 0; i < s.length; ) {
    let n = Math.min(80, s.length - i);
    while (n > 1 && s[i + n - 1] === ' ') n--;
    out.push(s.slice(i, i + n));
    i += n;
  }
  const lines = out.join('\r\n');
  return `**ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz**************************\n**PARASOLID !"#$%&'()*+,-./:;<=>?@[\\]^_\`{|}~0123456789**************************\n**PART1;\nFORMAT=text;\n**END_OF_HEADER*****************************************************************\n${lines}\n`;
}

/** A 20 × 20 × 10 mm block (metres in the file) with a Ø6 mm hole along Z, in Parasolid's topology conventions. */
function blockWithHole(): Spec[] {
  const nodes: Spec[] = [];
  let next = 1;
  const add = (type: number, f: Record<string, Val>) => {
    const n = { type, index: next++, f };
    nodes.push(n);
    return n;
  };
  const m = (x: number) => x / 1000;
  const body = add(12, { body_type: 1 });
  const shell = add(13, { body: body.index });
  const outside = add(13, { body: 0 });
  body.f.shell = shell.index;
  const P: Record<string, V3> = {
    A: [-10, -10, 0], B: [10, -10, 0], C: [10, 10, 0], D: [-10, 10, 0], E: [-10, -10, 10], F: [10, -10, 10], G: [10, 10, 10], H: [-10, 10, 10],
  };
  const vx: Record<string, number> = {};
  for (const [k, p] of Object.entries(P)) {
    const pt = add(29, { pvec: p.map(m) });
    vx[k] = add(18, { point: pt.index, tolerance: null }).index;
  }
  // edges: from → to, a line along it
  const edges: Record<string, { from: string; to: string; edge: number }> = {};
  const lines: [string, string, string][] = [
    ['e1', 'A', 'B'], ['e2', 'B', 'C'], ['e3', 'C', 'D'], ['e4', 'D', 'A'], ['e5', 'E', 'F'], ['e6', 'F', 'G'], ['e7', 'G', 'H'], ['e8', 'H', 'E'],
    ['e9', 'A', 'E'], ['e10', 'B', 'F'], ['e11', 'C', 'G'], ['e12', 'D', 'H'],
  ];
  for (const [k, a, b] of lines) {
    const d = P[b].map((x, i) => x - P[a][i]);
    const l = Math.hypot(...d);
    const line = add(30, { pvec: P[a].map(m), direction: d.map((x) => x / l), sense: '+' });
    edges[k] = { from: a, to: b, edge: add(16, { curve: line.index, tolerance: null }).index };
  }
  // the hole's two rings (circles without vertices)
  const ring = (z: number) => add(16, { curve: add(31, { centre: [0, 0, m(z)], normal: [0, 0, 1], x_axis: [1, 0, 0], radius: m(3), sense: '+' }).index, tolerance: null }).index;
  const top = ring(10), bottom = ring(0);
  const fins = new Map<number, Spec[]>();
  const loopOf = (face: Spec, items: [number, '+' | '-', number][]) => {
    const loop = add(15, { face: face.index });
    const fs = items.map(([edge, sense, vertex]) => {
      const fin = add(17, { loop: loop.index, edge, sense, vertex });
      (fins.get(edge) ?? fins.set(edge, []).get(edge)!).push(fin);
      return fin;
    });
    fs.forEach((fin, i) => {
      fin.f.forward = fs[(i + 1) % fs.length].index;
      fin.f.backward = fs[(i + fs.length - 1) % fs.length].index;
    });
    loop.f.fin = fs[0].index;
    return loop;
  };
  const face = (surface: Spec, sense: '+' | '-', loops: [string, '+' | '-'][][], rings: [number, '+' | '-'][] = []) => {
    const fc = add(14, { shell: shell.index, front_shell: outside.index, surface: surface.index, sense, tolerance: null });
    const ls = loops.map((items) =>
      loopOf(
        fc,
        items.map(([k, s]) => [edges[k].edge, s, vx[s === '+' ? edges[k].to : edges[k].from]]),
      ),
    );
    for (const [edge, s] of rings) ls.push(loopOf(fc, [[edge, s, 0]]));
    ls.forEach((l, i) => (l.f.next = ls[i + 1]?.index ?? 0));
    fc.f.loop = ls[0].index;
    return fc;
  };
  const plane = (p: number[], n: number[], x: number[]) => add(50, { pvec: p.map(m), normal: n, x_axis: x, sense: '+' });
  face(plane([0, 0, 10], [0, 0, 1], [1, 0, 0]), '+', [[['e5', '+'], ['e6', '+'], ['e7', '+'], ['e8', '+']]], [[top, '-']]);
  // the bottom: a plane facing up, the face reversed
  face(plane([0, 0, 0], [0, 0, 1], [1, 0, 0]), '-', [[['e4', '-'], ['e3', '-'], ['e2', '-'], ['e1', '-']]], [[bottom, '+']]);
  face(plane([0, -10, 0], [0, -1, 0], [1, 0, 0]), '+', [[['e1', '+'], ['e10', '+'], ['e5', '-'], ['e9', '-']]]);
  face(plane([10, 0, 0], [1, 0, 0], [0, 1, 0]), '+', [[['e2', '+'], ['e11', '+'], ['e6', '-'], ['e10', '-']]]);
  face(plane([0, 10, 0], [0, 1, 0], [1, 0, 0]), '+', [[['e3', '+'], ['e12', '+'], ['e7', '-'], ['e11', '-']]]);
  face(plane([-10, 0, 0], [-1, 0, 0], [0, 1, 0]), '+', [[['e4', '+'], ['e9', '+'], ['e8', '-'], ['e12', '-']]]);
  // the hole: a cylinder whose normal points away from its axis, into the material, so the face is reversed
  const cyl = add(51, { pvec: [0, 0, 0], axis: [0, 0, 1], radius: m(3), x_axis: [1, 0, 0], sense: '+' });
  face(cyl, '-', [], [[top, '+'], [bottom, '-']]);
  // edges: their positive fin, fins: the other one
  for (const [edge, fs] of fins) {
    const plus = fs.find((f) => f.f.sense === '+')!, minus = fs.find((f) => f.f.sense === '-')!;
    plus.f.other = minus.index;
    minus.f.other = plus.index;
    nodes.find((n) => n.index === edge)!.f.fin = plus.index;
  }
  return nodes;
}

const ctx = (fileName: string) => {
  const warnings: string[] = [];
  return { fileName, onProgress: () => {}, warn: (w: string) => warnings.push(w), warnings, cadQuality: 'fine' as const };
};
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const EXPECTED = 20 * 20 * 10 - Math.PI * 9 * 10;

describe('Parasolid (.x_t) import', () => {
  it('is a loader for .x_t files', () => {
    expect(getLoader('part.x_t')?.load).toBeTypeOf('function');
    expect(getLoader('part.X_T')?.id).toBe('parasolid');
  });

  it('reads the nodes of a text file, its schema edits too', () => {
    for (const edits of [false, true]) {
      const x = readXT(writeXT(blockWithHole(), edits));
      const count = (name: string) => [...x.nodes.values()].filter((n) => n.name === name).length;
      expect(count('FACE')).toBe(7);
      expect(count('EDGE')).toBe(14);
      expect(count('FIN')).toBe(28);
      expect(count('POINT')).toBe(8);
      if (edits) expect([...x.nodes.values()].find((n) => n.name === 'POINT')!.f.extra).toBe(7);
    }
  });

  it('turns a block with a hole into the exact solid (volume, closed mesh)', async () => {
    for (const edits of [false, true]) {
      const c = ctx('block.x_t');
      const [b, ...rest] = await importFile(bytes(writeXT(blockWithHole(), edits)), c);
      expect(rest).toHaveLength(0);
      expect(meshVolume(b.mesh)).toBeCloseTo(EXPECTED, 0);
      expect(isWatertight(b.mesh)).toBe(true);
      expect(b.name).toBe('block');
      expect(c.warnings).toEqual([]);
    }
  }, 60000);

  it('converts to STEP with the faces facing out (a reversed face is written reversed)', () => {
    const conv = xtToStep(readXT(writeXT(blockWithHole())), 'block');
    expect(conv.bodies).toEqual([expect.objectContaining({ name: 'block', sheet: false, faces: 7 })]);
    expect(conv.step).toMatch(/MANIFOLD_SOLID_BREP/);
    expect(conv.step).toMatch(/CYLINDRICAL_SURFACE\('',#\d+,3\.\)/);
    // the bottom (plane up, face reversed) and the hole (face reversed) go in as reversed faces
    expect((conv.step.match(/ADVANCED_FACE\([^;]*,\.F\.\);/g) ?? []).length).toBe(2);
  });

  it('explains binary and broken files', async () => {
    await expect(importFile(bytes('PS\0\0binary'), ctx('part.x_b'))).rejects.toThrow(/text \(\.x_t\)/);
    await expect(importFile(bytes('**PARASOLID\n**END_OF_HEADER***\nT5 hello3 xyz'), ctx('bad.x_t'))).rejects.toThrow(/Parasolid/);
  });
});

describe('fillet surfaces', () => {
  it('a cubic B-spline through a grid follows the shape closely between the points', () => {
    // a quarter of a torus-like pipe, radius 0.3 around a circle of radius 4
    const us = Array.from({ length: 20 }, (_, i) => i / 19), vs = Array.from({ length: 9 }, (_, j) => j / 8);
    const at = (u: number, v: number): V3 => {
      const a = (u * Math.PI) / 2, b = v * Math.PI;
      const r = 4 + 0.3 * Math.cos(b);
      return [r * Math.cos(a), r * Math.sin(a), 0.3 * Math.sin(b)];
    };
    const s = interpolateSurface(us.map((u) => vs.map((v) => at(u, v))), us, vs);
    let worst = 0;
    for (let i = 0; i <= 50; i++)
      for (let j = 0; j <= 20; j++) {
        const p = surfaceAt(s, i / 50, j / 20), q = at(i / 50, j / 20);
        worst = Math.max(worst, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
      }
    // 0.3 mm fillet on a 4 mm radius, 20 × 9 points: well under a micrometre in real sizes
    expect(worst).toBeLessThan(3e-4);
  });
});
