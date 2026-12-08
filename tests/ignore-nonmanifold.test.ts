import { describe, expect, it } from 'vitest';
import { analyzeMesh, boxMesh, isNonManifoldOnly, isWatertight, mergeMeshes, autoRepair, weldVertices } from '../src/geometry';

/** Two cubes that touch along one edge: closed, but that edge has four triangles' worth of faces. */
function touchingCubes() {
  const m = mergeMeshes([boxMesh([0, 0, 0], [1, 1, 1]), boxMesh([1, 1, 0], [2, 2, 1])]);
  return weldVertices(m.positions, m.indices, 1e-6).mesh;
}

describe('ignore non-manifold edges', () => {
  it('tells a mesh whose only problem is non-manifold edges', () => {
    const m = touchingCubes();
    const r = analyzeMesh(m);
    expect(r.nonManifoldEdges).toBeGreaterThan(0);
    expect(r.openEdges).toBe(0);
    expect(r.flippedTriangles).toBe(0);
    expect(r.watertight).toBe(false);
    expect(isWatertight(m)).toBe(false);
    expect(isNonManifoldOnly(m)).toBe(true);
  });

  it('is false for a clean mesh and for a mesh with a hole', () => {
    const box = boxMesh();
    expect(isNonManifoldOnly(box)).toBe(false);
    const m = touchingCubes();
    expect(isNonManifoldOnly({ positions: m.positions, indices: m.indices.slice(3) })).toBe(false);
  });

  it('auto repair leaves the edges alone when asked to', () => {
    const m = touchingCubes();
    const kept = autoRepair(m, { fixNonManifold: false });
    expect(kept.summary.after.nonManifoldEdges).toBeGreaterThan(0);
    expect(kept.summary.after.openEdges).toBe(0);
    const fixed = autoRepair(m);
    expect(fixed.summary.after.nonManifoldEdges).toBe(0);
  });
});
