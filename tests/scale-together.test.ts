import { beforeEach, describe, expect, it } from 'vitest';
import { getState, setState } from '../src/state/store';
import { scalePartsTogether } from '../src/state/actions';
import { undo } from '../src/state/store';
import type { Part } from '../src/state/types';

const tri = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) };
const part = (id: string, x: number, extra: Partial<Part> = {}): Part =>
  ({ id, name: id, mesh: tri, visible: true, locked: false, color: '#888', transform: { position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, ...extra }) as Part;

describe('scaling several parts at once', () => {
  beforeEach(() => setState({ parts: [part('a', 0), part('b', 10), part('c', 20, { locked: true })], selection: [] }));
  const t = (id: string) => getState().parts.find((p) => p.id === id)!.transform;

  it('scales every part where it stands', () => {
    scalePartsTogether(['a', 'b', 'c'], [2, 2, 2]);
    expect(t('a').scale).toEqual([2, 2, 2]);
    expect(t('b').scale).toEqual([2, 2, 2]);
    expect(t('a').position).toEqual([0, 0, 0]);
    expect(t('b').position).toEqual([10, 0, 0]);
    // a locked part is left alone
    expect(t('c').scale).toEqual([1, 1, 1]);
  });

  it('scales the gaps too about the common centre', () => {
    scalePartsTogether(['a', 'b'], [2, 2, 2], 'group');
    // the two boxes span x 0..11, centre 5.5: the origins move away from it
    expect(t('a').position[0]).toBeCloseTo(-5.5, 3);
    expect(t('b').position[0]).toBeCloseTo(14.5, 3);
    expect(t('b').scale).toEqual([2, 2, 2]);
  });

  it('scales one axis and is one undo step', () => {
    scalePartsTogether(['a', 'b'], [1, 1, 0.5]);
    expect(t('a').scale).toEqual([1, 1, 0.5]);
    expect(t('b').scale).toEqual([1, 1, 0.5]);
    undo();
    expect(t('a').scale).toEqual([1, 1, 1]);
    expect(t('b').scale).toEqual([1, 1, 1]);
  });

  it('ignores a factor of zero or less', () => {
    scalePartsTogether(['a', 'b'], [0, 0, 0]);
    expect(t('a').scale).toEqual([1, 1, 1]);
  });
});
