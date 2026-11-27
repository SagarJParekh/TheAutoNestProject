import { describe, expect, it } from 'vitest';
import { supportColors } from '../src/state/buildActions';
import { PALETTE } from '../src/state/palette';

describe('support colours', () => {
  it('draws supports blue, and never in a colour like the part', () => {
    expect(supportColors('#d6dbe2').supports).toBe('#86c3ea');
    for (const c of PALETTE) expect(supportColors(c).supports).toBe('#86c3ea');
    for (const blue of ['#3fa7ff', '#86c3ea', '#6c8cff', '#00e5ff', '#1b4f99']) expect(supportColors(blue).supports).toBe('#f0b429');
  });
});

describe('support file names', () => {
  it('s_ before the part name, or _s after it', async () => {
    const { supportName } = await import('../src/state/buildActions');
    expect(supportName('Bracket')).toBe('s_Bracket');
    expect(supportName('Bracket_2', 'prefix')).toBe('s_Bracket_2');
    expect(supportName('Bracket_2', 'suffix')).toBe('Bracket_2_s');
  });
});

describe('copies raised by hand on supports', () => {
  it('stand that much higher, the supports reaching down to the platform; and keep the height when moved', async () => {
    const { boxMesh } = await import('../src/geometry');
    const { getState, setState } = await import('../src/state/store');
    const { copyLift } = await import('../src/state/buildSupports');
    const { editPlacements } = await import('../src/state/buildActions');
    const mesh = boxMesh([-5, -5, -5], [5, 5, 5]);
    const part = { id: 'a', name: 'A', color: '#d6dbe2', mesh, quantity: 1, supportsOn: true } as never;
    const q: [number, number, number, number] = [0, 0, 0, 1];
    // resting on the platform (z 0): the box's centre at 5, the placement without the lift
    const pl = { key: 'a#0', partId: 'a', copy: 0, position: [0, 0, 5] as [number, number, number], quaternion: q };
    const g0 = getState().buildGen;
    setState({
      settings: { ...getState().settings, supports: { ...getState().settings.supports, lift: 3 } },
      buildGen: { ...g0, printerId: 'm2', zOffset: 0, parts: [part], builds: [{ placements: [pl] } as never], active: 0 },
    });
    const g = () => getState().buildGen;
    expect(copyLift(part, pl, g())).toBe(3);
    // moved up 7 mm by hand (the viewer stores the height without the lift)
    editPlacements([{ key: 'a#0', position: [0, 0, 12], quaternion: [0, 0, 0, 1] }]);
    const raised = g().builds[0].placements[0];
    expect(raised.position[2]).toBeCloseTo(12, 6);
    expect(copyLift(part, raised, g())).toBe(10);
    // pushed below the platform: it stops with the part on the platform (no supports below it)
    editPlacements([{ key: 'a#0', position: [0, 0, -20], quaternion: [0, 0, 0, 1] }]);
    const low = g().builds[0].placements[0];
    expect(copyLift(part, low, g())).toBe(0);
  });
});
