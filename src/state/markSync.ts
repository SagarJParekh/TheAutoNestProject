import { getState, setState, useStore } from './store';
import type { AppState } from './store';
import type { FaceSelection, PickSlot } from './types';
import type { MeshData, Vec3 } from '../geometry';

/**
 * The Mark row works with every function that takes a surface: the marked
 * triangles are that function's surface as soon as it is open, and follow the
 * marking while it stays open. Extrude, Perforate, Surface to solid and Remesh
 * take them as their picked faces; Offset (face), Texture (face) and Repair →
 * flip as their own pick. Picking with the function's own button afterwards
 * replaces them as before.
 */
const PRIMARY = new Set(['extrude', 'perforate', 'solidify', 'remesh']);
const SLOT: Partial<Record<string, Exclude<PickSlot, 'primary'>>> = { offset: 'offset', texture: 'texture', repair: 'flip' };

const cache = new WeakMap<number[], FaceSelection>();

/** The marked triangles as a surface pick: area, middle and average normal in the part's own space. */
function selectionOf(partId: string, mesh: MeshData, tris: number[]): FaceSelection {
  const hit = cache.get(tris);
  if (hit && hit.mesh === mesh) return hit;
  const P = mesh.positions, I = mesh.indices;
  const n = [0, 0, 0], c = [0, 0, 0];
  let area = 0;
  for (const t of tris) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, d = I[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const ar = Math.hypot(x, y, z) / 2;
    n[0] += x; n[1] += y; n[2] += z;
    area += ar;
    for (let k = 0; k < 3; k++) c[k] += ((P[a + k] + P[b + k] + P[d + k]) / 3) * ar;
  }
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  const sel: FaceSelection = {
    partId, seed: tris[0], tris: Uint32Array.from(tris), mesh, area, marked: true,
    normal: [n[0] / l, n[1] / l, n[2] / l] as Vec3,
    centroid: (area > 0 ? [c[0] / area, c[1] / area, c[2] / area] : [0, 0, 0]) as Vec3,
  };
  cache.set(tris, sel);
  return sel;
}

function sync(s: AppState) {
  const te = s.triEdit;
  const part = te && te.tris.length ? s.parts.find((p) => p.id === te.partId && p.mesh === te.mesh) : undefined;
  const sel = te && part ? selectionOf(part.id, part.mesh, te.tris) : null;
  if (!sel) {
    // nothing marked any more: the surfaces that were taken from the marks go too
    const f = Object.fromEntries(Object.entries(s.facePicks).filter(([, v]) => !v?.marked)) as AppState['facePicks'];
    const dropped = Object.keys(f).length !== Object.keys(s.facePicks).length;
    if (dropped || s.faceSelection?.marked) setState({ ...(dropped ? { facePicks: f } : {}), ...(s.faceSelection?.marked ? { faceSelection: null } : {}), preview: null });
    return;
  }
  if (PRIMARY.has(s.tool)) {
    if (s.faceSelection !== sel) setState({ faceSelection: sel, preview: null });
    return;
  }
  const slot = SLOT[s.tool];
  if (!slot) return;
  const cur = s.facePicks[slot];
  if (cur === sel) return;
  // the function is put on "a face", where it has that choice
  const st = s.settings;
  const settings =
    s.tool === 'offset' && st.offset.mode !== 'local' ? { ...st, offset: { ...st.offset, mode: 'local' as const } }
    : s.tool === 'texture' && st.texture.scope !== 'face' ? { ...st, texture: { ...st.texture, scope: 'face' as const } }
    : st;
  setState({ facePicks: { ...s.facePicks, [slot]: sel }, settings, preview: null });
}

useStore.subscribe((s, prev) => {
  if (s.tool === prev.tool && s.triEdit?.tris === prev.triEdit?.tris && s.triEdit?.mesh === prev.triEdit?.mesh) return;
  sync(getState());
});
