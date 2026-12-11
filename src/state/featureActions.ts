/**
 * Actions for point picks, single props, point/tapered perforation, labels,
 * texturing, 2D arrays/arrangement and mirror copies.
 */
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { arrangeBoxes, gridArrayOffsets, mirrorMesh, pointHoleOutlines, propMesh, propNecks, contourEnds } from '../geometry';
import type { Heightmap, MeshData, Vec3 } from '../geometry';
import { commit, getState, notify, partById, selectedParts, setState } from './store';
import type { FaceSelection, Part, PointPick, PointSlot } from './types';
import { IDENTITY_TRANSFORM, eulerDegFromQuaternion, matrixOf, quaternionOf, recenter, worldBounds, worldMesh } from './math';
import { applyPreview, newId, partFromWorld, prepareMesh, replaceWithWorldMeshes, runJob, setPreview, withProgress } from './actions';
import { nextColor } from './palette';
import { viewerApi } from '../viewer/api';
import type { PickInfo } from '../viewer/Viewer';
import { SUFFIX, withSuffix } from './naming';
import { pool } from '../workers/client';

// ---------------------------------------------------------------- point picks

export function startPointPick(slot: PointSlot) {
  const s = getState();
  const same = s.pickMode === 'point' && s.pointSlot === slot;
  // finishing hole placement keeps the hole preview; other picks restart their preview
  setState({ pickMode: same ? null : 'point', pointSlot: slot, ...(slot === 'perfPoint' ? {} : { preview: null }) });
}

function toLocal(part: Part, point: Vec3, normal: Vec3): PointPick {
  const m = matrixOf(part.transform);
  const inv = new Matrix4().copy(m).invert();
  const p = new Vector3(...point).applyMatrix4(inv);
  const n = new Vector3(...normal).applyMatrix3(new Matrix3().getNormalMatrix(inv)).normalize();
  return { partId: part.id, mesh: part.mesh, point: [p.x, p.y, p.z], normal: [n.x, n.y, n.z] };
}

/** World position of a point pick, or null if its part is gone or changed. */
export function worldPoint(pick: PointPick | undefined): { point: Vec3; normal: Vec3; part: Part } | null {
  if (!pick) return null;
  const part = partById(pick.partId);
  if (!part || part.mesh !== pick.mesh) return null;
  const m = matrixOf(part.transform);
  const p = new Vector3(...pick.point).applyMatrix4(m);
  const n = new Vector3(...pick.normal).applyMatrix3(new Matrix3().getNormalMatrix(m)).normalize();
  return { point: [p.x, p.y, p.z], normal: [n.x, n.y, n.z], part };
}

export function onPointPick(info: PickInfo) {
  const s = getState();
  const part = partById(info.partId);
  if (!part) return;
  // the prop end point can snap to vertices / ortho lines from the start point
  const pt = s.pointSlot === 'propEnd' ? viewerApi.current?.viewer?.snapPoint(info.partId, info.faceIndex, info.point, info.clientX, info.clientY).point ?? info.point : info.point;
  const pick = toLocal(part, pt, info.normal);
  if (s.pointSlot === 'perfPoint') {
    // stays armed so several holes can be placed
    setState({ perfPoints: [...s.perfPoints.filter((p) => p.mesh === part.mesh || p.partId !== part.id), pick], preview: null });
    return;
  }
  if (s.pointSlot === 'propStart') {
    // go straight on to the end point (Esc or Preview skips it: the prop then follows the surface normal)
    const { propEnd: _old, ...rest } = s.pointPicks;
    void _old;
    setState({ pointPicks: { ...rest, propStart: pick }, pickMode: 'point', pointSlot: 'propEnd', preview: null });
    return;
  }
  setState({ pointPicks: { ...s.pointPicks, [s.pointSlot]: pick }, pickMode: null, preview: null });
  // both points of a prop: the prop is made and added at once, and the next prop's start point is picked
  if (s.pointSlot === 'propEnd' && getState().pointPicks.propStart) void addSinglePropNow();
}

/** Make the prop between the picked points, add it (one undo step), and start picking the next one. */
export async function addSinglePropNow() {
  await previewSingleProp();
  if (!getState().preview) return;
  applyPreview();
  setState((st) => {
    const { propStart: _a, propEnd: _b, ...rest } = st.pointPicks;
    void _a;
    void _b;
    return { pointPicks: rest, pickMode: 'point', pointSlot: 'propStart' };
  });
}

export function clearPointPick(slot: Exclude<PointSlot, 'perfPoint'>) {
  setState((s) => {
    const p = { ...s.pointPicks };
    delete p[slot];
    return { pointPicks: p, preview: null };
  });
}

// ---------------------------------------------------------------- single prop

export async function previewSingleProp() {
  const s = getState();
  const st = s.settings.props;
  const a = worldPoint(s.pointPicks.propStart);
  if (!a) return notify('warning', 'Pick the point where the prop starts');
  const b = worldPoint(s.pointPicks.propEnd);
  let end: Vec3, hitPart: Part | null = null;
  if (b) {
    end = b.point;
    hitPart = b.part;
  } else {
    const n = a.normal;
    const hit = viewerApi.current?.viewer?.castRay([a.point[0] + n[0] * 0.02, a.point[1] + n[1] * 0.02, a.point[2] + n[2] * 0.02], n);
    if (!hit || hit.distance > (st.maxLength || 10000)) return notify('warning', 'Nothing found along the surface normal; pick an end point instead');
    end = hit.point;
    hitPart = partById(hit.partId) ?? null;
  }
  const d = new Vector3(...end).sub(new Vector3(...a.point));
  const len = d.length();
  if (len < 1e-3) return notify('warning', 'Start and end points are the same');
  d.normalize();
  const start: Vec3 = [a.point[0] - d.x * st.embed, a.point[1] - d.y * st.embed, a.point[2] - d.z * st.embed];
  // the ends follow the surfaces the prop stands on (they need not be parallel)
  const cast = (o: Vec3, dd: Vec3) => viewerApi.current?.viewer?.castRay(o, dd)?.distance ?? null;
  const full = len + 2 * st.embed;
  // every surface the prop passes through between its two points: it is thin there too (walls, ribs, other parts)
  const hits: { h: number; enters: boolean }[] = [];
  if (st.thinEnds && st.thinCrossings !== false) {
    const edge = Math.max(0.05, st.embed);
    for (let t = 0, n = 0; n < 400; n++) {
      const hit = viewerApi.current?.viewer?.castRay(a.point, [d.x, d.y, d.z], { minDistance: t + 1e-3 });
      if (!hit || hit.distance > len - edge) break;
      t = hit.distance;
      if (t > edge) hits.push({ h: t + st.embed, enters: hit.normal[0] * d.x + hit.normal[1] * d.y + hit.normal[2] * d.z < 0 });
    }
  }
  const necks = propNecks(hits, st.tipLength ?? 0.5, st.embed);
  const prop = propMesh(start, [d.x, d.y, d.z], full, { ...st, necks }, contourEnds([d.x, d.y, d.z], full, st, cast, cast));
  const parts = hitPart && hitPart.id !== a.part.id ? [a.part, hitPart] : [a.part];
  setPreview({
    tool: 'repair',
    label: 'Single prop',
    replaces: [],
    meshes: [{ name: 'Prop', mesh: prop, color: '#ffd23f' }],
    summary: [
      `Length ${len.toFixed(2)} mm (+${st.embed} mm embedded at each end), ${st.shape ?? 'circle'} ${st.diameter} mm`,
      ...(st.thinEnds ? [`Thin ends: ${st.tipDiameter} mm wide, ${st.tipLength} mm long`] : []),
      ...(hits.length ? [`Passes through ${hits.length} surface${hits.length === 1 ? '' : 's'} on the way: thin where it enters and leaves each`] : []),
      ...(st.thinEnds && st.filletTips ? [`Fillet ${st.tipFillet ?? 0.5} mm where thin meets thick`] : []),
      st.merge ? `Apply merges the prop with ${parts.map((p) => p.name).join(' + ')}` : 'Apply adds the prop as a new part',
    ],
    apply: async () => {
      if (!st.merge) {
        const np = partFromWorld(`Prop (${a.part.name})`, prop, '#ffd23f');
        commit('Add prop', [...getState().parts, np], { selection: [np.id] });
        return;
      }
      if (parts.some((p) => p.locked)) return notify('warning', 'Unlock the parts to merge the prop into them');
      const [base, ...rest] = parts.map(worldMesh);
      const r = await runJob('Merging prop', 'boolean', { op: 'union', base, others: [...rest, prop] });
      if (!r) return;
      const ids = new Set(parts.map((p) => p.id));
      const np = partFromWorld(parts.map((p) => p.name).join(' + '), r, a.part.color);
      const kept = getState().parts.filter((p) => !ids.has(p.id));
      commit('Add prop (merged)', [...kept, np], { selection: [np.id], pointPicks: {} });
    },
  });
}

// ---------------------------------------------------------------- perforation at points

function perfParams() {
  const { angleTolerance: _a, mode: _m, ...params } = getState().settings.perforate;
  void _a;
  void _m;
  return params;
}

export function livePerfPoints(): { part: Part; points: { point: Vec3; normal: Vec3 }[] }[] {
  const groups = new Map<string, { part: Part; points: { point: Vec3; normal: Vec3 }[] }>();
  for (const pp of getState().perfPoints) {
    const w = worldPoint(pp);
    if (!w) continue;
    let g = groups.get(w.part.id);
    if (!g) groups.set(w.part.id, (g = { part: w.part, points: [] }));
    g.points.push({ point: w.point, normal: w.normal });
  }
  return [...groups.values()];
}

export function previewPointHoles() {
  const groups = livePerfPoints();
  if (!groups.length) return setPreview(null);
  const params = perfParams();
  const lines = pointHoleOutlines(groups.flatMap((g) => g.points), params);
  const n = groups.reduce((a, g) => a + g.points.length, 0);
  setPreview({
    tool: 'perforate',
    label: 'Hole locations',
    replaces: [],
    meshes: [],
    lines,
    summary: [
      `${n} hole${n > 1 ? 's' : ''} on ${groups.map((g) => g.part.name).join(', ')}`,
      params.exitSize ? `Tapered: ${params.size} → ${params.exitSize} mm` : `Straight, ${params.size} mm`,
      `Depth: ${params.depth ? params.depth + ' mm' : 'through wall (auto)'}`,
    ],
    apply: () => applyPointHoles(),
  });
}

export async function applyPointHoles() {
  const params = perfParams();
  for (const g of livePerfPoints()) {
    if (g.part.locked) {
      notify('warning', `${g.part.name} is locked`);
      continue;
    }
    const keepPlugs = getState().settings.perforateExtra.keepPlugs;
    const r = await runJob(`Cutting ${g.points.length} holes`, 'pointHoles', { mesh: worldMesh(g.part), points: g.points, params, keepPlugs });
    if (!r) return;
    replaceWithWorldMeshes(`Perforate (${r.holes} holes)`, g.part.id, [
      { name: g.part.name, mesh: r.mesh, color: g.part.color },
      ...(r.plugs && r.plugs.indices.length ? [{ name: `${g.part.name} plugs`, mesh: r.plugs }] : []),
    ]);
  }
  setState({ perfPoints: [] });
}

export function removePerfPoint(i: number) {
  setState((s) => ({ perfPoints: s.perfPoints.filter((_, j) => j !== i), preview: null }));
}

// ---------------------------------------------------------------- labels

/** Fetch the label's outline for the outline that follows the cursor while placing it. */
let ghostSeq = 0;
export async function refreshLabelGhost() {
  const s = getState();
  const { font, text, size, letterSpacing, lineSpacing, arcRadius, arcDown } = s.settings.label;
  const fontArg = font === 'custom' ? s.customFont?.data : font;
  if (!fontArg || !text.trim()) return setState({ labelGhost: null });
  const seq = ++ghostSeq;
  try {
    const seg = await pool.run('labelOutline', { font: fontArg instanceof ArrayBuffer ? fontArg.slice(0) : fontArg, text, size, letterSpacing: letterSpacing ?? 0, lineSpacing: lineSpacing ?? 1.25, arcRadius: arcRadius ?? 0, arcDown: !!arcDown }).promise;
    if (seq === ghostSeq) setState({ labelGhost: seg });
  } catch {
    if (seq === ghostSeq) setState({ labelGhost: null });
  }
}

export async function previewLabel() {
  const s = getState();
  const w = worldPoint(s.pointPicks.label);
  if (!w) return notify('warning', 'Click “Place label…” and pick a point on the part');
  if (w.part.locked) return notify('warning', `${w.part.name} is locked`);
  const { font, ...params } = s.settings.label;
  const fontArg = font === 'custom' ? s.customFont?.data : font;
  if (!fontArg) return notify('warning', 'Load a font file first');
  const r = await runJob(params.mode === 'emboss' ? 'Embossing label' : 'Engraving label', 'label', {
    mesh: worldMesh(w.part),
    font: fontArg instanceof ArrayBuffer ? fontArg.slice(0) : fontArg,
    params,
    point: w.point,
    normal: w.normal,
  });
  if (!r) return;
  setPreview({
    tool: 'label',
    label: `${params.mode === 'emboss' ? 'Emboss' : 'Engrave'} “${params.text.replace(/\n/g, ' ')}”`,
    replaces: [w.part.id],
    meshes: [{ name: w.part.name, mesh: r.mesh, color: w.part.color }],
    summary: [
      `Size ${params.size} mm, ${params.mode === 'emboss' ? 'height' : 'depth'} ${params.depth} mm`,
      `Rotation ${params.rotation}°, ${params.conform ? 'follows the surface' : 'flat'}`,
    ],
    apply: () => {
      replaceWithWorldMeshes(params.mode === 'emboss' ? 'Emboss label' : 'Engrave label', w.part.id, [{ name: withSuffix(w.part.name, SUFFIX.label), mesh: r.mesh, color: w.part.color }]);
      setState({ pointPicks: { ...getState().pointPicks, label: undefined } });
    },
  });
}

export async function loadCustomFont(file: File) {
  const data = await file.arrayBuffer();
  setState((s) => ({ customFont: { name: file.name, data }, settings: { ...s.settings, label: { ...s.settings.label, font: 'custom' } } }));
  notify('success', `Font ${file.name} loaded`);
}

// ---------------------------------------------------------------- texture

export async function loadHeightmap(file: File) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 512 / Math.max(bmp.width, bmp.height));
    const w = Math.max(2, Math.round(bmp.width * scale)), h = Math.max(2, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const data = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) data[i] = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
    const map: Heightmap = { width: w, height: h, data };
    setState((s) => ({ heightmap: { name: file.name, map }, settings: { ...s.settings, texture: { ...s.settings.texture, pattern: 'image' } } }));
  } catch {
    notify('error', `Could not read image ${file.name}`);
  }
}

export async function previewTexture() {
  const s = getState();
  const st = s.settings.texture;
  let part: Part | undefined;
  let tris: Uint32Array | null = null;
  if (st.scope === 'face') {
    const fs: FaceSelection | undefined = s.facePicks.texture;
    part = fs ? partById(fs.partId) : undefined;
    if (!fs || !part || part.mesh !== fs.mesh) return notify('warning', 'Pick the face to texture first');
    tris = fs.tris;
  } else {
    part = selectedParts()[0];
    if (!part) return notify('warning', 'Select a part to texture');
  }
  if (part.locked) return notify('warning', `${part.name} is locked`);
  if (st.pattern === 'image' && !s.heightmap) return notify('warning', 'Load a heightmap image first');
  const { scope: _s, smooth: _m, angleTolerance: _a, ...params } = st;
  void _s;
  void _m;
  void _a;
  const r = await runJob('Applying texture', 'texture', {
    mesh: worldMesh(part),
    tris,
    params: { ...params, heightmap: st.pattern === 'image' ? s.heightmap?.map : undefined },
  });
  if (!r) return;
  const p = part;
  setPreview({
    tool: 'texture',
    label: `Texture: ${st.pattern}`,
    replaces: [p.id],
    meshes: [{ name: p.name, mesh: r, color: p.color }],
    summary: [
      st.pattern === 'image' && (st.imageFit ?? 'fit') === 'fit' ? `Image fitted to the area, depth ${st.depth} mm` : `Period ${st.period} mm, depth ${st.depth} mm`,
      `Triangles: ${(p.mesh.indices.length / 3).toLocaleString()} → ${(r.indices.length / 3).toLocaleString()}`,
    ],
    apply: () => replaceWithWorldMeshes('Texture', p.id, [{ name: withSuffix(p.name, SUFFIX.texture), mesh: r, color: p.color }]),
  });
}

// ---------------------------------------------------------------- 2D array / arrange / mirror copy

export function arrayParts() {
  const s = getState();
  const src = selectedParts().filter((p) => !p.locked);
  if (src.length !== 1) return notify('warning', 'Select exactly one part to array');
  const p = src[0];
  const { cols, rows, gap } = s.settings.arrange;
  if (cols * rows < 2) return notify('warning', 'Use at least 2 copies (columns × rows)');
  if (cols * rows > 500) return notify('warning', 'At most 500 copies');
  const b = worldBounds(p);
  const offs = gridArrayOffsets(cols, rows, b.max.x - b.min.x + gap, b.max.y - b.min.y + gap);
  const copies = offs.map(([dx, dy], i) => ({
    ...p,
    id: newId(),
    name: `${p.name} ${i + 2}`,
    transform: { ...p.transform, position: [p.transform.position[0] + dx, p.transform.position[1] + dy, p.transform.position[2]] as Vec3 },
  }));
  commit(`Array ${cols}×${rows}`, [...s.parts, ...copies], { selection: [p.id, ...copies.map((c) => c.id)] });
}

/** Mesh prep arranges without a bed size: parts are simply laid out side by side. */
const NO_BED: [number, number, number] = [Infinity, Infinity, Infinity];

/** The chosen arrange directions: X, Y or X + Y. */
function arrangeAxes(): ('x' | 'y')[] {
  const a = getState().settings.arrange.axes.filter((x): x is 'x' | 'y' => x === 'x' || x === 'y');
  return a.length ? a : ['x', 'y'];
}

/** Lay the parts out side by side (the selected ones if several are selected); `along` overrides the chosen directions. */
export function arrangeOnBed(along?: ('x' | 'y')[]) {
  const s = getState();
  const sel = selectedParts();
  const parts = (sel.length > 1 ? sel : s.parts).filter((p) => !p.locked && p.visible);
  if (!parts.length) return notify('warning', 'Nothing to arrange');
  const { gap } = s.settings.arrange;
  const axes = along ?? arrangeAxes();
  const boxes = new Map(parts.map((p) => [p.id, worldBounds(p)]));
  const { placements, size } = arrangeBoxes(
    parts.map((p) => {
      const b = boxes.get(p.id)!;
      return { id: p.id, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z] as [number, number, number] };
    }),
    axes,
    NO_BED,
    gap,
  );
  const at = new Map(placements.map((pl) => [pl.id, pl.min]));
  commit(
    `Arrange (${axes.join(' + ').toUpperCase()})`,
    s.parts.map((p) => {
      const m = at.get(p.id);
      if (!m) return p;
      const b = boxes.get(p.id)!;
      const pos = p.transform.position;
      return { ...p, transform: { ...p.transform, position: [pos[0] + m[0] - b.min.x, pos[1] + m[1] - b.min.y, pos[2] + m[2] - b.min.z] as Vec3 } };
    }),
  );
  viewerApi.current?.fitView();
  const dims = size.slice(0, 2).map((v) => v.toFixed(0)).join(' × ');
  notify('info', `Arranged ${parts.length} parts along ${axes.join(' + ').toUpperCase()} in ${dims} mm`);
}

/**
 * Auto arrange: every part is laid on its largest flat face, turned so its
 * footprint lines up with X / Y, dropped to the bed and laid out in X and Y.
 */
export async function autoArrange() {
  const s = getState();
  const sel = selectedParts();
  const parts = (sel.length ? sel : s.parts).filter((p) => !p.locked && p.visible);
  if (!parts.length) return notify('warning', 'Nothing to arrange');
  const { gap, autoAlignXY } = s.settings.arrange;
  const axes = arrangeAxes();
  const results = await withProgress(
    `Auto arranging ${parts.length} parts`,
    parts.map((p) => () => {
      const q = quaternionOf(p.transform);
      // locked orientation: keep the rotation, only arrange
      if (p.lockRotation) return Promise.resolve({ quaternion: [q.x, q.y, q.z, q.w] as [number, number, number, number], face: null, turnDeg: 0 });
      return runJob(`Orienting ${p.name}`, 'autoOrient', { mesh: p.mesh, quaternion: [q.x, q.y, q.z, q.w], alignXY: autoAlignXY }, { silent: parts.length > 1 });
    }),
  );
  if (results.some((r) => !r)) return;
  let flat = 0;
  const oriented = parts.map((p, i) => {
    const r = results[i]!;
    if (r.face?.supporting) flat++;
    const [x, y, z, w] = r.quaternion;
    const rotation = eulerDegFromQuaternion(new Quaternion(x, y, z, w));
    return { ...p, transform: { ...p.transform, rotation } };
  });
  const boxes = new Map(oriented.map((p) => [p.id, worldBounds(p)]));
  const { placements, size } = arrangeBoxes(
    oriented.map((p) => {
      const b = boxes.get(p.id)!;
      return { id: p.id, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z] as [number, number, number] };
    }),
    axes,
    NO_BED,
    gap,
  );
  const at = new Map(placements.map((pl) => [pl.id, pl.min]));
  const byId = new Map(oriented.map((p) => [p.id, p]));
  commit(
    `Auto arrange ${parts.length} part${parts.length > 1 ? 's' : ''}`,
    getState().parts.map((p) => {
      const o = byId.get(p.id);
      const m = at.get(p.id);
      if (!o || !m) return p;
      const b = boxes.get(p.id)!;
      const pos = o.transform.position;
      return { ...o, transform: { ...o.transform, position: [pos[0] + m[0] - b.min.x, pos[1] + m[1] - b.min.y, pos[2] - b.min.z] as Vec3 } };
    }),
  );
  viewerApi.current?.fitView();
  const dims = size.slice(0, 2).map((v) => v.toFixed(0)).join(' × ');
  const noFlat = parts.length - flat;
  notify(
    'success',
    `Auto arranged ${parts.length} part${parts.length > 1 ? 's' : ''} along ${axes.join(' + ').toUpperCase()} in ${dims} mm` +
      (noFlat ? ` · ${noFlat} without a flat face kept their tilt` : ''),
  );
}

/** Mirrored copies placed next to the originals along the mirror axis. */
export function mirrorCopies(axis: 0 | 1 | 2) {
  const s = getState();
  const src = selectedParts();
  if (!src.length) return notify('warning', 'Select a part to mirror');
  const gap = s.settings.arrange.gap;
  const copies = src.map((p) => {
    const b = worldBounds(p);
    const size = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z][axis];
    const mirrored = mirrorMesh(worldMesh(p), axis);
    const { mesh, center } = recenter(mirrored);
    if (axis !== 2) center[axis] += size + gap;
    else center[0] += b.max.x - b.min.x + gap; // a Z mirror goes beside the original
    prepareMesh(mesh as MeshData);
    return { ...p, id: newId(), name: `${p.name} (mirror)`, color: nextColor(), locked: false, mesh, transform: IDENTITY_TRANSFORM(center) };
  });
  commit(`Mirror copy ${'XYZ'[axis]}`, [...s.parts, ...copies], { selection: copies.map((c) => c.id) });
}

// ---------------------------------------------------------------- align to a reference part

/**
 * Align the selected parts to the first selected one (the reference) using
 * bounding boxes: flush centre/left/right/front/back along X/Y, or place
 * beside the reference at a given distance.
 */
export function alignToReference() {
  const s = getState();
  const order = s.selection.map((id) => s.parts.find((p) => p.id === id)).filter((p): p is Part => !!p);
  if (order.length < 2) return notify('warning', 'Select the reference part first, then Ctrl-click the part(s) to align');
  const [ref, ...moving] = order;
  const rb = worldBounds(ref);
  const { location, axis, beside, distance } = s.settings.align2;
  const updates = new Map<string, Vec3>();
  for (const p of moving) {
    if (p.locked) continue;
    const b = worldBounds(p);
    let dx = 0, dy = 0;
    const cx = (rb.min.x + rb.max.x) / 2 - (b.min.x + b.max.x) / 2;
    const cy = (rb.min.y + rb.max.y) / 2 - (b.min.y + b.max.y) / 2;
    switch (location) {
      case 'center':
        if (axis !== 'y') dx = cx;
        if (axis !== 'x') dy = cy;
        break;
      case 'left':
        dx = beside ? rb.min.x - distance - b.max.x : rb.min.x - b.min.x;
        if (beside && axis !== 'x') dy = cy;
        break;
      case 'right':
        dx = beside ? rb.max.x + distance - b.min.x : rb.max.x - b.max.x;
        if (beside && axis !== 'x') dy = cy;
        break;
      case 'front':
        dy = beside ? rb.min.y - distance - b.max.y : rb.min.y - b.min.y;
        if (beside && axis !== 'y') dx = cx;
        break;
      case 'back':
        dy = beside ? rb.max.y + distance - b.min.y : rb.max.y - b.max.y;
        if (beside && axis !== 'y') dx = cx;
        break;
    }
    const pos = p.transform.position;
    updates.set(p.id, [pos[0] + dx, pos[1] + dy, pos[2]]);
  }
  if (!updates.size) return notify('warning', 'The parts to align are locked');
  commit(
    `Align to ${ref.name}`,
    s.parts.map((p) => (updates.has(p.id) ? { ...p, transform: { ...p.transform, position: updates.get(p.id)! } } : p)),
  );
}
