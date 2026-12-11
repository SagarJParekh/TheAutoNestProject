import { describe, expect, it } from 'vitest';
import { autoRepair, findFlippedTriangles } from '../src/geometry';
import { boxMesh } from '../src/geometry/primitives';
import { flipTriangles, mergeMeshes } from '../src/geometry/mesh';
import { meshVolume } from '../src/geometry/measure';
import type { MeshData } from '../src/geometry';

const all = (m: MeshData) => Uint32Array.from({ length: m.indices.length / 3 }, (_, i) => i);
const inverted = (m: MeshData) => flipTriangles(m, all(m));
const outer = () => boxMesh([0, 0, 0], [10, 10, 10]); // 1000
const inner = () => boxMesh([3, 3, 3], [7, 7, 7]); // 64
const beside = () => boxMesh([20, 0, 0], [25, 5, 5]); // 125

describe('repair of parts with shells inside shells', () => {
  it('does not call a cavity flipped', () => {
    const hollow = mergeMeshes([outer(), inverted(inner())]);
    expect(meshVolume(hollow)).toBeCloseTo(936, 6);
    expect(findFlippedTriangles(hollow).length).toBe(0);
  });

  it('a body inside the material is flagged, not added to the volume', () => {
    const doubled = mergeMeshes([outer(), inner()]);
    expect(meshVolume(doubled)).toBeCloseTo(1064, 6);
    expect(findFlippedTriangles(doubled).length).toBe(12);
  });

  it('makes the part solid by default: the inner shell goes, whichever way it faced', () => {
    for (const inside of [inner(), inverted(inner())]) {
      const r = autoRepair(mergeMeshes([outer(), inside, beside()]));
      expect(meshVolume(r.mesh)).toBeCloseTo(1125, 4);
      expect(r.summary.innerShellsRemoved).toBe(1);
      expect(r.summary.after.shells).toBe(2);
      expect(r.summary.after.watertight).toBe(true);
    }
  });

  it('keeps inner shells as cavities when asked, never as extra volume', () => {
    for (const inside of [inner(), inverted(inner())]) {
      const r = autoRepair(mergeMeshes([outer(), inside]), { innerShells: 'keep' });
      expect(meshVolume(r.mesh)).toBeCloseTo(936, 4);
      expect(r.summary.innerShellsRemoved).toBe(0);
      expect(r.summary.after.flippedTriangles).toBe(0);
    }
  });

  it('a shell inside a cavity is a body again (kept mode), and all go in solid mode', () => {
    const core = boxMesh([4.5, 4.5, 4.5], [5.5, 5.5, 5.5]); // 1
    const mesh = mergeMeshes([outer(), inner(), inverted(core)]);
    expect(meshVolume(autoRepair(mesh, { innerShells: 'keep' }).mesh)).toBeCloseTo(937, 4);
    const solid = autoRepair(mesh);
    expect(meshVolume(solid.mesh)).toBeCloseTo(1000, 4);
    expect(solid.summary.innerShellsRemoved).toBe(2);
  });

  it('removes a body that lies against the wall from inside', () => {
    const against = boxMesh([0, 3, 3], [4, 7, 7]);
    const r = autoRepair(mergeMeshes([outer(), against]));
    expect(meshVolume(r.mesh)).toBeCloseTo(1000, 4);
    expect(r.summary.innerShellsRemoved).toBe(1);
  });

  it('leaves shells that only overlap or sit beside each other alone', () => {
    const overlapping = boxMesh([8, 8, 8], [14, 14, 14]);
    const r = autoRepair(mergeMeshes([outer(), overlapping, beside()]));
    expect(r.summary.innerShellsRemoved).toBe(0);
    expect(r.summary.after.shells).toBe(3);
  });
});
