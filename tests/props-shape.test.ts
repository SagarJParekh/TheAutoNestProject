import { describe, expect, it } from 'vitest';
import { contourEnds, isWatertight, meshVolume, propMesh, propNecks } from '../src/geometry';
import type { PropParams, Vec3 } from '../src/geometry';

const base: PropParams = { diameter: 2, spacing: 8, margin: 2, maxLength: 50, embed: 0.5 };

describe('propMesh', () => {
  it('builds closed, outward props for every shape', () => {
    for (const shape of ['circle', 'square', 'hexagon', 'triangle'] as const) {
      for (const thinEnds of [false, true]) {
        const m = propMesh([0, 0, 0], [0, 0, 1], 10, { ...base, shape, thinEnds, tipDiameter: 1, tipLength: 1 });
        expect(isWatertight(m)).toBe(true);
        expect(meshVolume(m)).toBeGreaterThan(0);
      }
    }
  });

  it('square prop has the given width across flats', () => {
    const m = propMesh([0, 0, 0], [0, 0, 1], 10, { ...base, shape: 'square' });
    expect(meshVolume(m)).toBeCloseTo(2 * 2 * 10, 3);
  });

  it('thin ends remove material at both ends', () => {
    const full = meshVolume(propMesh([0, 0, 0], [0, 0, 1], 10, { ...base, shape: 'square' }));
    const thin = meshVolume(propMesh([0, 0, 0], [0, 0, 1], 10, { ...base, shape: 'square', thinEnds: true, tipDiameter: 1, tipLength: 1 }));
    // ends: 2 × 1.5 mm at 1×1 instead of 2×2
    expect(thin).toBeCloseTo(full - 2 * 1.5 * (4 - 1), 3);
  });
});

describe('prop ends that follow the surfaces', () => {
  // start face: the plane z = 0; end face: a slope z = 10 + 0.5 x (not parallel to the start)
  const castStart = (o: Vec3, d: Vec3) => (d[2] < 0 ? o[2] / -d[2] : null);
  const castEnd = (o: Vec3, d: Vec3) => (d[2] > 0 ? (10 + 0.5 * o[0] - o[2]) / d[2] : null);

  it('a straight prop meets a sloping face all round', () => {
    for (const thinEnds of [false, true]) {
      const p = { ...base, thinEnds, tipDiameter: 1, tipLength: 1 };
      const full = 10 + 2 * p.embed;
      const m = propMesh([0, 0, -p.embed], [0, 0, 1], full, p, contourEnds([0, 0, 1], full, p, castStart, castEnd));
      expect(isWatertight(m)).toBe(true);
      const pos = m.positions;
      let top = 0;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], z = pos[i + 2];
        // nothing but the straight prop: every point stays within its width
        expect(Math.hypot(x, pos[i + 1])).toBeLessThanOrEqual(1.0001);
        // start end: flat, sunk into the flat face
        expect(z).toBeGreaterThanOrEqual(-p.embed - 1e-4);
        // end points sit `embed` inside the slope at their own place
        if (z > 9) {
          expect(z).toBeCloseTo(10 + 0.5 * x + p.embed, 3);
          top++;
        }
      }
      expect(top).toBeGreaterThan(4);
    }
  });

  it('keeps the flat end where the face is missed or far away', () => {
    const full = 10 + 2 * base.embed;
    const flat = propMesh([0, 0, -base.embed], [0, 0, 1], full, base);
    const missed = propMesh([0, 0, -base.embed], [0, 0, 1], full, base, contourEnds([0, 0, 1], full, base, () => null, () => 500));
    expect(Array.from(missed.positions)).toEqual(Array.from(flat.positions));
  });
});

import { analyzeMesh, errorGroups, trianglesOfGroup } from '../src/geometry';
import { gridCube } from './fixtures/meshes';

describe('errorGroups', () => {
  it('splits separate holes into separate problems', () => {
    const m = gridCube(10, 4);
    const nt = m.indices.length / 3;
    // drop two triangles far apart: two separate holes
    const drop = new Set([0, nt - 1]);
    const idx: number[] = [];
    for (let t = 0; t < nt; t++) if (!drop.has(t)) idx.push(m.indices[t * 3], m.indices[t * 3 + 1], m.indices[t * 3 + 2]);
    const holed = { positions: m.positions, indices: Uint32Array.from(idx) };
    const groups = errorGroups(holed, analyzeMesh(holed));
    const open = groups.filter((g) => g.kind === 'open' || g.kind === 'crack');
    expect(open.length).toBe(2);
    for (const g of open) {
      expect(g.count).toBe(3);
      expect(trianglesOfGroup(holed, g).length).toBeGreaterThan(0);
    }
  });
});

import { boxMesh, fixNonManifoldEdges, mergeMeshes } from '../src/geometry';

describe('fixNonManifoldEdges', () => {
  it('separates two cubes that share an edge without losing triangles', () => {
    const a = boxMesh([0, 0, 0], [10, 10, 10]);
    const b = boxMesh([10, 10, 0], [20, 20, 10]);
    // weld them so the shared edge (x=y=10) is one non-manifold edge
    const m = mergeMeshes([a, b]);
    const key = (i: number) => `${m.positions[i * 3]},${m.positions[i * 3 + 1]},${m.positions[i * 3 + 2]}`;
    const first = new Map<string, number>();
    const idx = Uint32Array.from(m.indices, (v) => {
      const k = key(v);
      if (!first.has(k)) first.set(k, v);
      return first.get(k)!;
    });
    const welded = { positions: m.positions, indices: idx };
    expect(analyzeMesh(welded).nonManifoldEdges).toBeGreaterThan(0);
    const r = fixNonManifoldEdges(welded);
    expect(r.removed).toBe(0);
    expect(r.split).toBeGreaterThan(0);
    const a2 = analyzeMesh(r.mesh);
    expect(a2.nonManifoldEdges).toBe(0);
    expect(a2.openEdges).toBe(0);
    expect(r.mesh.indices.length).toBe(welded.indices.length);
  });

  it('removes an internal wall and keeps the outer skin closed', () => {
    const c = boxMesh([0, 0, 0], [10, 10, 10]);
    // a wall x=5 spanning the full box, welded into the box corners would need box edges there; use a cube split mesh instead
    const pos = Array.from(c.positions);
    const vi = (x: number, y: number, z: number) => {
      for (let i = 0; i < pos.length / 3; i++) if (pos[i * 3] === x && pos[i * 3 + 1] === y && pos[i * 3 + 2] === z) return i;
      pos.push(x, y, z);
      return pos.length / 3 - 1;
    };
    // fin from the box edge (0,0,0)-(10,0,0) inward diagonally: shares that edge
    const a = vi(0, 0, 0), b = vi(10, 0, 0), d = vi(5, 5, 5);
    const fin = { positions: Float32Array.from(pos), indices: Uint32Array.from([...c.indices, a, b, d]) };
    expect(analyzeMesh(fin).nonManifoldEdges).toBe(1);
    const r = fixNonManifoldEdges(fin);
    expect(r.removed).toBe(1);
    expect(isWatertight(r.mesh)).toBe(true);
  });
});

import { autoRepair } from '../src/geometry';

describe('auto repair keeps shells', () => {
  it('two boxes sharing a face stay two closed shells when inner shells are kept', () => {
    const m = mergeMeshes([boxMesh([0, 0, 0], [5, 10, 10]), boxMesh([5, 0, 0], [10, 10, 10])]);
    const r = autoRepair(m, { innerShells: 'keep' });
    expect(r.summary.after.shells).toBe(2);
    expect(r.summary.after.triangles).toBe(24);
    expect(r.summary.after.watertight).toBe(true);
  });
  it('two boxes sharing a face become one solid by default: the doubled wall inside goes', () => {
    const m = mergeMeshes([boxMesh([0, 0, 0], [5, 10, 10]), boxMesh([5, 0, 0], [10, 10, 10])]);
    const r = autoRepair(m);
    expect(r.summary.after.shells).toBe(1);
    expect(r.summary.after.triangles).toBe(20);
    expect(r.summary.after.watertight).toBe(true);
    expect(r.summary.innerShellsRemoved).toBe(1);
  });
  it('a box with a far-away small box keeps both', () => {
    const m = mergeMeshes([boxMesh([0, 0, 0], [50, 50, 50]), boxMesh([60, 0, 0], [61, 1, 1])]);
    const r = autoRepair(m);
    expect(r.summary.after.shells).toBe(2);
  });
});

describe('props through walls, and filleted shoulders', () => {
  const thin = { ...base, shape: 'square' as const, thinEnds: true, tipDiameter: 1, tipLength: 1 };
  /** widest half-width of the prop at a height (square prop along Z, flats on X / Y) */
  const widthAt = (m: { positions: Float32Array; indices: Uint32Array }, z: number) => {
    // the rings just below and above z, by interpolation along the side edges
    let w = 0;
    const p = m.positions, idx = m.indices;
    for (let t = 0; t < idx.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = idx[t + e] * 3, b = idx[t + ((e + 1) % 3)] * 3;
        const za = p[a + 2], zb = p[b + 2];
        if ((za - z) * (zb - z) > 0 || za === zb) continue;
        const k = (z - za) / (zb - za);
        w = Math.max(w, Math.abs(p[a] + (p[b] - p[a]) * k), Math.abs(p[a + 1] + (p[b + 1] - p[a + 1]) * k));
      }
    }
    return w;
  };

  it('is thin on both sides of every surface it passes through', () => {
    // a 2 mm wall from z = 9.5 to 11.5 (heights along the prop), prop 30 mm long
    const m = propMesh([0, 0, 0], [0, 0, 1], 30, { ...thin, necks: propNecks([{ h: 9.5, enters: true }, { h: 11.5, enters: false }], 1.5, 0.5) });
    expect(isWatertight(m)).toBe(true);
    expect(widthAt(m, 5)).toBeCloseTo(1, 4); // full width before the wall
    expect(widthAt(m, 8.5)).toBeCloseTo(0.5, 4); // thin 1.5 mm before the entry
    expect(widthAt(m, 10.5)).toBeCloseTo(0.5, 4); // thin through the wall
    expect(widthAt(m, 12.5)).toBeCloseTo(0.5, 4); // thin after the exit
    expect(widthAt(m, 14)).toBeCloseTo(1, 4);
    expect(widthAt(m, 20)).toBeCloseTo(1, 4);
    // ends as before
    expect(widthAt(m, 0.7)).toBeCloseTo(0.5, 4);
    expect(widthAt(m, 29.3)).toBeCloseTo(0.5, 4);
    const plain = meshVolume(propMesh([0, 0, 0], [0, 0, 1], 30, thin));
    // thin from 8 to 13: 5 mm at 1×1 instead of 2×2
    expect(meshVolume(m)).toBeCloseTo(plain - 5 * 3, 3);
  });

  it('several walls, necks next to the ends and without thin ends', () => {
    const m = propMesh([0, 0, 0], [0, 0, 1], 40, { ...thin, necks: [[9, 13], [19, 23], [29, 33], [-1, 0.2], [39.9, 41], [5, 5]] });
    expect(isWatertight(m)).toBe(true);
    for (const z of [5, 16, 26, 36]) expect(widthAt(m, z)).toBeCloseTo(1, 4);
    for (const z of [11, 21, 31]) expect(widthAt(m, z)).toBeCloseTo(0.5, 4);
    const off = propMesh([0, 0, 0], [0, 0, 1], 40, { ...thin, thinEnds: false, necks: [[9, 13]] });
    expect(meshVolume(off)).toBeCloseTo(2 * 2 * 40, 3);
  });

  it('fillets the shoulder between thin and thick', () => {
    for (const shape of ['circle', 'square', 'hexagon', 'triangle'] as const) {
      const p = { ...thin, shape, necks: [[14, 16] as [number, number]], filletTips: true, tipFillet: 0.3 };
      const m = propMesh([0, 0, 0], [0, 0, 1], 30, p);
      const sharp = propMesh([0, 0, 0], [0, 0, 1], 30, { ...p, filletTips: false });
      expect(isWatertight(m)).toBe(true);
      // rounding takes a little material off the shoulders, nothing else
      expect(meshVolume(m)).toBeLessThan(meshVolume(sharp));
      expect(meshVolume(m)).toBeGreaterThan(meshVolume(sharp) * 0.97);
    }
    const m = propMesh([0, 0, 0], [0, 0, 1], 30, { ...thin, filletTips: true, tipFillet: 0.3 });
    // shoulder at z = 1.5: a quarter circle of 0.3 mm from 0.7 wide at the step to the full width 0.3 mm further on
    const q = Math.SQRT1_2;
    expect(widthAt(m, 1.5 + 0.3 * (1 - q))).toBeCloseTo(0.7 + 0.3 * q, 4);
    expect(widthAt(m, 1.85)).toBeCloseTo(1, 4);
    expect(widthAt(m, 1.2)).toBeCloseTo(0.5, 4);
    // a radius larger than the step is cut down to it
    const big = propMesh([0, 0, 0], [0, 0, 1], 30, { ...thin, filletTips: true, tipFillet: 5 });
    expect(isWatertight(big)).toBe(true);
    expect(widthAt(big, 1.5 + 0.5 * (1 - q))).toBeCloseTo(0.5 + 0.5 * q, 4);
    expect(widthAt(big, 2.05)).toBeCloseTo(1, 4);
  });

  it('pairs entries and exits into thin stretches', () => {
    // a wall (in at 10, out at 12), then a lone entry and a lone exit
    expect(propNecks([{ h: 10, enters: true }, { h: 12, enters: false }], 1, 0.5)).toEqual([[9, 13]]);
    expect(propNecks([{ h: 10, enters: true }, { h: 20, enters: true }, { h: 22, enters: false }], 1, 0.5)).toEqual([[9, 10.5], [19, 23]]);
    expect(propNecks([{ h: 10, enters: false }, { h: 20, enters: true }], 1, 0.5)).toEqual([[9.5, 11], [19, 20.5]]);
    expect(propNecks([], 1, 0.5)).toEqual([]);
  });
});
