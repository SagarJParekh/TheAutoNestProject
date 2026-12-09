import { describe, expect, it } from 'vitest';
import { planeNames, planesFromSettings, snapTo } from '../src/state/math';

const base = {
  axis: 'z', azimuth: 0, elevation: 0, flip: false, offset: 0,
  rows: { x: { on: true, offset: 3, flip: false }, y: { on: false, offset: 0, flip: false }, z: { on: false, offset: 0, flip: false } },
};

describe('plane rows: X / Y / Z / IF / VP', () => {
  it('snaps to multiples of the snap distance, or not at all', () => {
    expect(snapTo(12.3, 5)).toBe(10);
    expect(snapTo(12.6, 5)).toBe(15);
    expect(snapTo(-7.4, 2.5)).toBe(-7.5);
    expect(snapTo(0.34, 0.1)).toBeCloseTo(0.3, 9);
    expect(snapTo(12.3, 0)).toBe(12.3);
    expect(snapTo(12.3)).toBe(12.3);
  });

  it('adds the IF and VP planes that are on and have a direction', () => {
    const s = { ...base, face: { on: true, offset: 4, flip: false, normal: [0, 1, 0] as [number, number, number] }, view: { on: true, offset: 2, flip: true, normal: [0, 0, 1] as [number, number, number] } };
    expect(planeNames(s)).toEqual(['X', 'IF', 'VP']);
    const p = planesFromSettings(s);
    expect(p[1]).toEqual({ normal: [0, 1, 0], constant: 4 });
    // flipped: the other side is kept, the plane stays where it is
    expect(p[2]).toEqual({ normal: [-0, -0, -1], constant: -2 });
  });

  it('leaves out rows that are off or not set yet, and all rows for an angled plane', () => {
    const s = { ...base, face: { on: true, offset: 4, flip: false }, view: { on: false, offset: 2, flip: false, normal: [0, 0, 1] as [number, number, number] } };
    expect(planeNames(s)).toEqual(['X']);
    expect(planesFromSettings({ ...s, angled: true })).toHaveLength(1);
  });
});
