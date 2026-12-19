import { describe, expect, it } from 'vitest';
import { brushSelect } from '../src/geometry';
import type { MeshData } from '../src/geometry';

/** A flat strip of four big triangles along X (two 10 x 10 squares side by side). */
const strip: MeshData = {
  positions: new Float32Array([0, 0, 0, 10, 0, 0, 20, 0, 0, 0, 10, 0, 10, 10, 0, 20, 10, 0]),
  indices: new Uint32Array([0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]),
};

describe('brush touches triangles, not only their corners', () => {
  it('marks a neighbour whose corners are all outside the brush when the brush lies on it', () => {
    // centre on the diagonal between triangles 0 and 1, far from every corner
    const t = Array.from(brushSelect(strip, 0, [5, 5.2, 0], 1)).sort();
    expect(t).toEqual([0, 1]);
  });

  it('leaves out triangles the brush does not reach', () => {
    const t = Array.from(brushSelect(strip, 0, [5, 2, 0], 1)).sort();
    expect(t).toEqual([0]);
    // reaches over the shared edge at x = 10 into the next square
    const u = Array.from(brushSelect(strip, 0, [9.5, 2, 0], 1)).sort();
    expect(u).toContain(3);
    expect(u).not.toContain(2);
    expect(u).not.toContain(1);
  });
});
