import { describe, expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { alignPlanes, type FaceRef } from '../src/geometry';

/** Faces of a 20 × 10 × 6 block (+X, +Y, +Z, −X) as point and outward normal, moved by m. */
function blockFaces(m: Matrix4): FaceRef[] {
  const faces: [number[], number[]][] = [
    [[20, 5, 3], [1, 0, 0]],
    [[10, 10, 3], [0, 1, 0]],
    [[10, 5, 6], [0, 0, 1]],
    [[0, 5, 3], [-1, 0, 0]],
  ];
  const nm = new Matrix4().extractRotation(m);
  return faces.map(([p, n]) => {
    const pp = new Vector3(...p).applyMatrix4(m), nn = new Vector3(...n).applyMatrix4(nm).normalize();
    return { point: [pp.x, pp.y, pp.z], normal: [nn.x, nn.y, nn.z] };
  });
}

const apply = (mat: number[], p: number[]) => new Vector3(...p).applyMatrix4(new Matrix4().fromArray(mat));

describe('aligning a part by several plane pairs', () => {
  it('three flush pairs put a turned and moved copy back exactly', () => {
    const moved = new Matrix4().compose(new Vector3(37, -12, 8), new Quaternion().setFromEuler(new Euler(0.7, -1.1, 2.3)), new Vector3(1, 1, 1));
    const src = blockFaces(moved), tgt = blockFaces(new Matrix4());
    const r = alignPlanes([0, 1, 2].map((i) => ({ src: src[i], tgt: tgt[i], mode: 'flush' as const, offset: 0 })));
    expect(r.freeRotation).toBe(false);
    expect(r.freeTranslations).toBe(0);
    // every corner of the moved block lands on the original
    for (const c of [[0, 0, 0], [20, 0, 0], [20, 10, 6], [3, 7, 2]]) {
      const back = apply(r.matrix, new Vector3(...c).applyMatrix4(moved).toArray());
      expect(back.distanceTo(new Vector3(...c))).toBeLessThan(1e-9);
    }
    for (const res of r.residuals) {
      expect(Math.abs(res.angle)).toBeLessThan(1e-6);
      expect(Math.abs(res.distance)).toBeLessThan(1e-9);
    }
  });

  it('mate pairs put the faces against each other, with the gaps asked for', () => {
    // a second block to the right of the first: its −X face mates the first block's +X face with a 0.5 mm gap,
    // its +Y and +Z faces flush with the first block's
    const moved = new Matrix4().compose(new Vector3(-50, 30, 5), new Quaternion().setFromEuler(new Euler(1.2, 0.3, -0.8)), new Vector3(1, 1, 1));
    const src = blockFaces(moved), tgt = blockFaces(new Matrix4());
    const r = alignPlanes([
      { src: src[3], tgt: tgt[0], mode: 'mate', offset: 0.5 },
      { src: src[1], tgt: tgt[1], mode: 'flush', offset: 0 },
      { src: src[2], tgt: tgt[2], mode: 'flush', offset: 0 },
    ]);
    // the moved block's (0,0,0) corner goes to (20.5, 0, 0)
    expect(apply(r.matrix, new Vector3(0, 0, 0).applyMatrix4(moved).toArray()).distanceTo(new Vector3(20.5, 0, 0))).toBeLessThan(1e-9);
    expect(apply(r.matrix, new Vector3(20, 10, 6).applyMatrix4(moved).toArray()).distanceTo(new Vector3(40.5, 10, 6))).toBeLessThan(1e-9);
  });

  it('reports what one or two pairs leave free, and pairs that cannot all be met', () => {
    const moved = new Matrix4().makeTranslation(5, 5, 5);
    const src = blockFaces(moved), tgt = blockFaces(new Matrix4());
    const one = alignPlanes([{ src: src[2], tgt: tgt[2], mode: 'flush', offset: 0 }]);
    expect(one.freeRotation).toBe(true);
    expect(one.freeTranslations).toBe(2);
    const two = alignPlanes([0, 2].map((i) => ({ src: src[i], tgt: tgt[i], mode: 'flush' as const, offset: 0 })));
    expect(two.freeRotation).toBe(false);
    expect(two.freeTranslations).toBe(1);
    // +X onto +X and also −X onto +X: the second pair cannot be met (20 mm apart, and facing the other way)
    const bad = alignPlanes([
      { src: src[0], tgt: tgt[0], mode: 'flush', offset: 0 },
      { src: src[3], tgt: tgt[0], mode: 'flush', offset: 0 },
    ]);
    expect(bad.residuals[0].distance).toBeCloseTo(0, 9);
    expect(bad.residuals[1].angle).toBeCloseTo(180, 6);
  });
});
