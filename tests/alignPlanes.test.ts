import { describe, expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { alignPlanes, alignPlanesAuto, type FaceRef } from '../src/geometry';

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
  it('Auto picks mate or flush per pair: all pairs fit and each face lands on its target face', () => {
    // a lid stacked on a block, flush at the front and left: the parts saved in different orientations
    const base = new Matrix4().compose(new Vector3(4, -7, 2), new Quaternion().setFromEuler(new Euler(0.4, 0.2, -0.9)), new Vector3(1, 1, 1));
    const lid = new Matrix4().compose(new Vector3(60, 40, -20), new Quaternion().setFromEuler(new Euler(-1.3, 2.1, 0.6)), new Vector3(1, 1, 1));
    const want = base.clone().multiply(new Matrix4().makeTranslation(0, 0, 6));
    const s = blockFaces(lid), t = blockFaces(base);
    // faces: [+X, +Y, +Z, −X]; the lid's −X onto the base's −X, its +Y onto +Y, its bottom (−Z, from +Z of a block below) …
    const bottom = (m: Matrix4): FaceRef => {
      const p = new Vector3(10, 5, 0).applyMatrix4(m), n = new Vector3(0, 0, -1).transformDirection(m);
      return { point: p.toArray() as never, normal: n.toArray() as never };
    };
    const pairs = [
      { src: bottom(lid), tgt: t[2], offset: 0 },
      { src: s[1], tgt: t[1], offset: 0 },
      { src: s[3], tgt: t[3], offset: 0 },
    ];
    // everything mated: the planes are met, but with the lid turned round and off the base, beside the faces it was paired with
    const allMate = alignPlanes(pairs.map((p) => ({ ...p, mode: 'mate' as const })));
    const Mm = new Matrix4().fromArray(allMate.matrix).multiply(lid);
    expect(new Vector3(10, 5, 3).applyMatrix4(Mm).distanceTo(new Vector3(10, 5, 3).applyMatrix4(want))).toBeGreaterThan(5);
    const auto = alignPlanesAuto(pairs.map((p) => ({ ...p, mode: 'auto' as const })));
    expect(auto.modes).toEqual(['mate', 'flush', 'flush']);
    for (const r of auto.residuals) expect(Math.abs(r.angle) + Math.abs(r.distance)).toBeLessThan(1e-6);
    const M = new Matrix4().fromArray(auto.matrix).multiply(lid);
    for (const c of [[0, 0, 0], [20, 10, 6], [5, 2, 1]]) expect(new Vector3(...c).applyMatrix4(M).distanceTo(new Vector3(...c).applyMatrix4(want))).toBeLessThan(1e-9);
    // a pair set by hand is kept as set
    const forced = alignPlanesAuto([{ ...pairs[0], mode: 'mate' }, { ...pairs[1], mode: 'auto' }, { ...pairs[2], mode: 'auto' }]);
    expect(forced.modes[0]).toBe('mate');
  });
  it('faces in parallel planes line up by their centres; a single long face by its direction', () => {
    // two pads on top of a part (both facing +Z, 30 mm apart, different heights), the part turned about Z and moved
    const pads = (m: Matrix4): FaceRef[] =>
      [[0, 0, 5], [30, 10, 8]].map((p) => ({ point: new Vector3(...p).applyMatrix4(m).toArray() as never, normal: new Vector3(0, 0, 1).transformDirection(m).toArray() as never }));
    const moved = new Matrix4().compose(new Vector3(40, -25, 3), new Quaternion().setFromEuler(new Euler(0, 0, 1.1)), new Vector3(1, 1, 1));
    const s = pads(moved), t = pads(new Matrix4());
    const r = alignPlanes(s.map((src, i) => ({ src, tgt: t[i], mode: 'flush' as const, offset: 0 })), true);
    expect(r.freeRotation).toBe(true);
    expect(r.linedUpBy).toBe('centres');
    for (const q of r.residuals) expect(q.centres + Math.abs(q.distance)).toBeLessThan(1e-9);
    const M = new Matrix4().fromArray(r.matrix).multiply(moved);
    expect(new Vector3(7, 3, 1).applyMatrix4(M).distanceTo(new Vector3(7, 3, 1))).toBeLessThan(1e-9);

    // one rectangular face (long along its X), turned 35° about its normal: it lines up with the target's direction
    const face = (m: Matrix4): FaceRef => ({
      point: new Vector3(10, 4, 0).applyMatrix4(m).toArray() as never,
      normal: new Vector3(0, 0, 1).transformDirection(m).toArray() as never,
      axis: new Vector3(1, 0, 0).transformDirection(m).toArray() as never,
      elongation: 2.5,
    });
    const turned = new Matrix4().compose(new Vector3(5, 5, 9), new Quaternion().setFromEuler(new Euler(0, 0, 0.61)), new Vector3(1, 1, 1));
    const one = alignPlanes([{ src: face(turned), tgt: face(new Matrix4()), mode: 'flush', offset: 0 }], true);
    expect(one.linedUpBy).toBe('outline');
    const M1 = new Matrix4().fromArray(one.matrix).multiply(turned);
    for (const c of [[0, 0, 0], [20, 8, 0]]) expect(new Vector3(...c).applyMatrix4(M1).distanceTo(new Vector3(...c))).toBeLessThan(1e-9);
    // without lining up, only the plane is met
    expect(alignPlanes([{ src: face(turned), tgt: face(new Matrix4()), mode: 'flush', offset: 0 }], false).linedUpBy).toBe(null);
  });
});
