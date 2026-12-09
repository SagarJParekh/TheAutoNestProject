import { describe, expect, it } from 'vitest';
import { boxMesh, mergeMeshes, autoRepair, weldVertices } from '../src/geometry';
import { trianglesAtNonManifoldEdges } from '../src/geometry/repair';

const weld = (m: { positions: Float32Array; indices: Uint32Array }) => weldVertices(m.positions, m.indices, 1e-6).mesh;

describe('auto repair of leftover non-manifold edges', () => {
  it('finds the triangles around a non-manifold edge', () => {
    const m = weld(mergeMeshes([boxMesh([0, 0, 0], [1, 1, 1]), boxMesh([1, 1, 0], [2, 2, 1])]));
    const t = trianglesAtNonManifoldEdges(m);
    expect(t.length).toBeGreaterThanOrEqual(4);
    expect(t.length).toBeLessThan(m.indices.length / 3);
    expect(trianglesAtNonManifoldEdges(boxMesh())).toEqual([]);
  });

  it('clears them on touching, overlapping and damaged boxes', () => {
    let seed = 1;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    let singlePassLeft = 0;
    for (let i = 0; i < 250; i++) {
      const boxes = [];
      for (let k = 2 + Math.floor(rnd() * 4); k > 0; k--) {
        const x = Math.floor(rnd() * 3), y = Math.floor(rnd() * 3), z = Math.floor(rnd() * 2);
        boxes.push(boxMesh([x, y, z], [x + 1, y + 1, z + 1]));
      }
      const w = weld(mergeMeshes(boxes));
      const nt = w.indices.length / 3;
      const drop = new Set<number>();
      if (rnd() < 0.6) for (let d = 1 + Math.floor(rnd() * 3); d > 0; d--) drop.add(Math.floor(rnd() * nt));
      const keep: number[] = [];
      for (let t = 0; t < nt; t++) if (!drop.has(t)) keep.push(w.indices[t * 3], w.indices[t * 3 + 1], w.indices[t * 3 + 2]);
      const m = { positions: w.positions, indices: Uint32Array.from(keep) };
      const single = autoRepair(m, { followUp: true }).summary.after;
      const full = autoRepair(m).summary.after;
      if (single.nonManifoldEdges) singlePassLeft++;
      expect(full.nonManifoldEdges, `case ${i}`).toBe(0);
      expect(full.openEdges, `case ${i}`).toBeLessThanOrEqual(single.openEdges);
    }
    // the cases exist: one pass alone leaves some behind
    expect(singlePassLeft).toBeGreaterThan(0);
  });
});
