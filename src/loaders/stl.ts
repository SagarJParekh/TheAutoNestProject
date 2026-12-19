import type { ImportedBody, LoaderModule } from './types';
import { ImportError } from './types';
import { decodeText } from './text';

function isBinary(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 84) return false;
  const n = new DataView(buf).getUint32(80, true);
  if (84 + n * 50 === buf.byteLength) return true;
  const head = decodeText(new Uint8Array(buf, 0, Math.min(buf.byteLength, 512))).trimStart();
  if (!head.toLowerCase().startsWith('solid')) return true;
  // "solid" header but binary content: look for "facet" in the first KB
  const probe = decodeText(new Uint8Array(buf, 0, Math.min(buf.byteLength, 1024)));
  return !/facet/i.test(probe);
}

/** Colour of facets that carry none of their own, when other facets of the file do. */
const NO_COLOR: [number, number, number] = [179, 184, 191];
const up5 = (v: number) => Math.round(((v & 31) * 255) / 31);

/**
 * Binary STL. The two "attribute" bytes after every facet hold a colour in the two usual
 * conventions:
 *  - Materialise Magics: the header has `COLOR=` followed by the default colour (R G B A bytes);
 *    top bit set = the facet takes that default, top bit clear = its own colour, red in the low bits;
 *  - VisCAM / SolidView: top bit set = the facet has a colour, blue in the low bits.
 * `faceColors` (R G B per facet, 0-255) is returned only when the file has colours.
 */
export function parseBinarySTL(buf: ArrayBuffer, name: string): ImportedBody {
  const dv = new DataView(buf);
  const n = dv.getUint32(80, true);
  if (84 + n * 50 > buf.byteLength) throw new ImportError('Binary STL is truncated');
  const positions = new Float32Array(n * 9);
  const attrs = new Uint16Array(n);
  let any = 0;
  let o = 84;
  for (let i = 0; i < n; i++) {
    o += 12; // skip normal
    for (let k = 0; k < 9; k++) {
      positions[i * 9 + k] = dv.getFloat32(o, true);
      o += 4;
    }
    any |= attrs[i] = dv.getUint16(o, true);
    o += 2;
  }
  const body: ImportedBody = { name, positions };
  if (!n) return body;
  // Magics header: "COLOR=" + R G B A
  const head = new Uint8Array(buf, 0, 80);
  let magics = -1;
  for (let i = 0; i + 10 <= 80; i++) {
    if (head[i] === 67 && head[i + 1] === 79 && head[i + 2] === 76 && head[i + 3] === 79 && head[i + 4] === 82 && head[i + 5] === 61) {
      magics = i + 6;
      break;
    }
  }
  if (magics < 0 && !(any & 0x8000)) return body;
  const rgb = new Uint8Array(n * 3);
  if (magics >= 0) {
    const def = [head[magics], head[magics + 1], head[magics + 2]];
    // every attribute zero: the file only has its one default colour
    for (let i = 0; i < n; i++) {
      const a = attrs[i];
      if (a & 0x8000 || !any) rgb.set(def, i * 3);
      else rgb.set([up5(a), up5(a >> 5), up5(a >> 10)], i * 3);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = attrs[i];
      if (a & 0x8000) rgb.set([up5(a >> 10), up5(a >> 5), up5(a)], i * 3);
      else rgb.set(NO_COLOR, i * 3);
    }
  }
  body.faceColors = rgb;
  return body;
}

export function parseAsciiSTL(text: string, fallbackName: string): ImportedBody[] {
  const bodies: ImportedBody[] = [];
  const solidRe = /solid\s*([^\r\n]*)([\s\S]*?)endsolid/gi;
  const vRe = /vertex\s+([-+0-9.eEinfINF]+)\s+([-+0-9.eEinfINF]+)\s+([-+0-9.eEinfINF]+)/g;
  let m: RegExpExecArray | null;
  let any = false;
  while ((m = solidRe.exec(text))) {
    any = true;
    const coords: number[] = [];
    let v: RegExpExecArray | null;
    vRe.lastIndex = 0;
    while ((v = vRe.exec(m[2]))) coords.push(+v[1], +v[2], +v[3]);
    if (coords.length % 9 !== 0) throw new ImportError('ASCII STL has an incomplete facet');
    const nm = m[1].trim() || fallbackName;
    if (coords.length) bodies.push({ name: nm, positions: Float32Array.from(coords) });
  }
  // one solid: the part is named after its file (the name written after `solid` is often
  // only the exporting program's); several solids keep their own names to tell them apart
  if (bodies.length === 1) bodies[0].name = fallbackName;
  if (!any) {
    // tolerate missing endsolid
    const coords: number[] = [];
    let v: RegExpExecArray | null;
    while ((v = vRe.exec(text))) coords.push(+v[1], +v[2], +v[3]);
    if (coords.length >= 9) bodies.push({ name: fallbackName, positions: Float32Array.from(coords.slice(0, coords.length - (coords.length % 9))) });
  }
  return bodies;
}

export const stlLoader: LoaderModule = {
  id: 'stl',
  label: 'STL',
  extensions: ['stl'],
  async load(buffer, ctx) {
    const base = ctx.fileName.replace(/\.[^.]+$/, '');
    const bodies = isBinary(buffer) ? [parseBinarySTL(buffer, base)] : parseAsciiSTL(decodeText(buffer), base);
    if (bodies.length === 0 || bodies.every((b) => b.positions.length === 0)) throw new ImportError('STL contains no triangles');
    return bodies;
  },
};
