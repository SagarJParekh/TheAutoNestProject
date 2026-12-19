import { describe, expect, it } from 'vitest';
import { parseBinarySTL } from '../src/loaders/stl';
import { importFile } from '../src/loaders/pipeline';

/** Binary STL of `attrs.length` triangles (a strip of unit triangles along X), one attribute word each. */
function stl(attrs: number[], header = ''): ArrayBuffer {
  const buf = new ArrayBuffer(84 + attrs.length * 50);
  const dv = new DataView(buf);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i) & 255);
  dv.setUint32(80, attrs.length, true);
  attrs.forEach((a, i) => {
    const o = 84 + i * 50 + 12;
    const v = [i, 0, 0, i + 1, 0, 0, i, 1, 0];
    v.forEach((x, k) => dv.setFloat32(o + k * 4, x, true));
    dv.setUint16(o + 36, a, true);
  });
  return buf;
}

describe('coloured binary STL', () => {
  it('has no colours when the attribute bytes are empty', () => {
    expect(parseBinarySTL(stl([0, 0]), 'a').faceColors).toBeUndefined();
  });

  it('reads VisCAM / SolidView colours (top bit = has colour, red in the high bits)', () => {
    const red = 0x8000 | (31 << 10), green = 0x8000 | (31 << 5), blue = 0x8000 | 31;
    const c = parseBinarySTL(stl([red, green, blue, 0]), 'a').faceColors!;
    expect([...c.subarray(0, 9)]).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255]);
    // a facet without a colour among coloured ones is neutral grey
    expect([...c.subarray(9, 12)]).toEqual([179, 184, 191]);
  });

  it('reads Materialise colours (COLOR= default in the header, red in the low bits)', () => {
    const header = 'x COLOR=' + String.fromCharCode(10, 20, 30, 255);
    const c = parseBinarySTL(stl([31, 31 << 10, 0x8000], header), 'a').faceColors!;
    expect([...c]).toEqual([255, 0, 0, 0, 0, 255, 10, 20, 30]);
  });

  it('keeps the colours on their triangles through the import pipeline', async () => {
    const red = 0x8000 | (31 << 10), blue = 0x8000 | 31;
    const [b] = await importFile(stl([red, blue, red]), { fileName: 'a.stl', onProgress: () => {}, warn: () => {} });
    expect(b.mesh.indices.length).toBe(9);
    expect([...b.faceColors!]).toEqual([255, 0, 0, 0, 0, 255, 255, 0, 0]);
  });
});
