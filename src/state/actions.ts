import { setFaceColors } from '../geometry/faceColors';
import { Box3, Quaternion, Vector3 } from 'three';
import type { MeshData, Vec3 } from '../geometry';
import { mirrorMesh } from '../geometry/transform';
import { regionNormal } from '../geometry/select';
import { LAP_JOINTS, TONGUE_JOINTS, isAcrossJoint, isPinJoint, pinClearances } from '../geometry/joint';
import { pool, CancelledError } from '../workers/client';
import type { OpArgs, OpName, OpResult } from '../workers/ops';
import { getLoader, extensionOf } from '../loaders/registry';
import '../loaders/index';
import {
  commit, getState, notify, partById, selectedParts, setState, startJob, updateParts, commitPicks } from './store';
import { applyUiTheme, saveAppearance } from './theme';
import { nextColor } from './palette';
import type { DrainHolePick, FaceSelection, Part, Preview, ToolId } from './types';
import { meshEntry, updateMeshEntry } from './meshCache';
import { countsWatertight } from './watertight';
import {
  centeredPlane, eulerDegFromQuaternion, IDENTITY_TRANSFORM, matrixOf, planeFromSettings, planeNames, planesFromSettings, quaternionOf, recenter, worldBounds, worldMesh,
} from './math';
import { viewerApi } from '../viewer/api';
import { endLive, live } from './livePreview';
import { pickExportFolder, pickSaveTarget, writeIntoFolder, writeSaveTarget } from './save';
import { SUFFIX, cutName, savedName, withSuffix } from './naming';

let uid = 1;
export const newId = () => `p${Date.now().toString(36)}${(uid++).toString(36)}`;

// ---------------------------------------------------------------- worker jobs

/** Run a worker op with a progress entry in the status bar; resolves null if cancelled. */
export async function runJob<K extends OpName>(
  label: string,
  op: K,
  args: OpArgs<K>,
  opts: { silent?: boolean; quietErrors?: boolean } = {},
): Promise<OpResult<K> | null> {
  let cancelFn: (() => void) | undefined;
  const job = opts.silent ? null : startJob(label, () => cancelFn?.());
  const handle = pool.run(op, args, job?.progress);
  cancelFn = handle.cancel;
  try {
    return await handle.promise;
  } catch (e) {
    if (e instanceof CancelledError) {
      if (!opts.silent) notify('info', `${label} cancelled`);
      return null;
    }
    if (!opts.quietErrors) notify('error', `${label} failed: ${(e as Error).message}`);
    return null;
  } finally {
    job?.end();
  }
}

/** Build BVH + topology flags for a mesh in the background. */
export function prepareMesh(mesh: MeshData) {
  const e = meshEntry(mesh);
  if (e.preparing || e.bvh) return;
  e.preparing = true;
  const big = mesh.indices.length / 3 > 300000;
  runJob('Preparing mesh', 'prepare', { mesh }, { silent: !big, quietErrors: true }).then((r) => {
    if (!r) return updateMeshEntry(mesh, { preparing: false });
    updateMeshEntry(mesh, { bvh: r.bvh, watertight: r.watertight, nmOnly: r.nmOnly, shells: r.shells, preparing: false });
    setState((s) => ({ meshInfoVersion: s.meshInfoVersion + 1 }));
  });
}

export function requestEdges(mesh: MeshData) {
  const e = meshEntry(mesh);
  if (e.edges || e.edgesPending) return;
  e.edgesPending = true;
  runJob('Computing edges', 'featureEdges', { mesh, angle: 30 }, { silent: mesh.indices.length < 900000, quietErrors: true }).then(
    (r) => updateMeshEntry(mesh, { edges: r ?? new Float32Array(0), edgesPending: false }),
  );
}

// ---------------------------------------------------------------- parts

/** Keep the colours a file came with beside its mesh (shown with View → Colours). */
function withColors(mesh: MeshData, rgb?: Uint8Array): MeshData {
  setFaceColors(mesh, rgb);
  return mesh;
}

export function makePart(name: string, mesh: MeshData, position: Vec3, source?: string, color = nextColor()): Part {
  prepareMesh(mesh);
  return { id: newId(), name, color, visible: true, locked: false, mesh, transform: IDENTITY_TRANSFORM(position), source };
}

/** New part from a world-space mesh (recentred). */
export function partFromWorld(name: string, world: MeshData, color?: string, source?: string): Part {
  const { mesh, center } = recenter(world);
  return makePart(name, mesh, center, source, color);
}

const SIDE_FILES = new Set(['bin', 'png', 'jpg', 'jpeg', 'webp', 'ktx2']);
export const CAD_EXTENSIONS = new Set(['step', 'stp', 'iges', 'igs', 'brep', 'brp', 'x_t', 'xmt_txt']);

/** Original files of CAD imports, kept so parts can be re-tessellated at another quality. */
export const sourceFiles = new Map<string, File>();

/** Import any number of files; each runs as its own cancellable job. */
export async function importFiles(files: File[]) {
  const hasGltf = files.some((f) => extensionOf(f.name) === 'gltf');
  const wasEmpty = getState().parts.length === 0;
  const siblings: [string, ArrayBuffer][] = [];
  if (hasGltf) {
    for (const f of files) if (SIDE_FILES.has(extensionOf(f.name))) siblings.push([f.name, await f.arrayBuffer()]);
  }
  const tasks = files.map(async (file) => {
    const ext = extensionOf(file.name);
    if (hasGltf && SIDE_FILES.has(ext)) return;
    const loader = getLoader(file.name);
    if (!loader) {
      notify('error', `${file.name}: unsupported file type ".${ext}"`);
      return;
    }
    if (!loader.load) {
      notify('error', `${file.name}: ${loader.unsupportedMessage}`, 15000);
      return;
    }
    const buffer = await file.arrayBuffer();
    const cadQuality = getState().settings.importQuality;
    const r = await runJob(`Importing ${file.name}`, 'import', {
      name: file.name,
      buffer,
      siblings: ext === 'gltf' ? siblings : undefined,
      cadQuality,
    });
    if (!r) return;
    if (CAD_EXTENSIONS.has(ext)) sourceFiles.set(file.name, file);
    r.warnings.forEach((w) => notify('warning', w, 10000));
    if (getState().workspace === 'build') {
      // Build Generation: files go straight into the build pool and builds regenerate
      const { addBuildParts } = await import('./buildActions');
      addBuildParts(r.bodies.map((b) => ({ name: r.bodies.length > 1 ? b.name : b.name || file.name, mesh: b.mesh })));
      notify('success', `Added ${file.name} to Build Generation (${r.bodies.length} part${r.bodies.length > 1 ? 's' : ''})`);
      return;
    }
    const rel = (file as File & { relPath?: string }).relPath || file.webkitRelativePath || '';
    const parts = r.bodies.map((b) => ({
      ...makePart(r.bodies.length > 1 ? b.name : b.name || file.name, withColors(b.mesh, b.faceColors), b.center, file.name),
      importCenter: b.center,
      sourcePath: rel ? rel.replace(/^\/+/, '') : file.name,
      importedAt: Date.now(),
    }));
    const s = getState();
    // imported parts are not selected: the view just shows them (cursor mode, no gizmo)
    // … and their information opens at the right (Measure & Dimensions → Dimensions), unless another tool is in use
    commit(`Import ${file.name}`, [...s.parts, ...parts], {
      selection: [],
      ...(s.tool === 'transform' ? { gizmo: 'none' as const, tool: 'dimensions' as const, thicknessTab: false, infoPart: parts[0]?.id, infoOnly: true } : {}),
    });
    const tris = parts.reduce((a, p) => a + p.mesh.indices.length / 3, 0);
    notify('success', `Imported ${file.name}: ${parts.length} part${parts.length > 1 ? 's' : ''}, ${tris.toLocaleString()} triangles`);
  });
  await Promise.all(tasks);
  if (wasEmpty && getState().parts.length) viewerApi.current?.fitView();
}

export function deleteParts(ids = getState().selection) {
  const s = getState();
  const del = new Set(ids.filter((id) => !partById(id)?.locked));
  if (!del.size) return;
  commit(del.size > 1 ? `Delete ${del.size} parts` : 'Delete part', s.parts.filter((p) => !del.has(p.id)), {
    selection: s.selection.filter((id) => !del.has(id)),
    preview: null,
    faceSelection: null,
  });
}

export function duplicateParts(ids = getState().selection) {
  const s = getState();
  const src = s.parts.filter((p) => ids.includes(p.id));
  if (!src.length) return;
  const copies = src.map((p) => {
    const b = worldBounds(p);
    const dx = b.max.x - b.min.x + 5;
    return {
      ...p,
      id: newId(),
      name: `${p.name} copy`,
      color: nextColor(),
      locked: false,
      transform: { ...p.transform, position: [p.transform.position[0] + dx, p.transform.position[1], p.transform.position[2]] as Vec3 },
    };
  });
  commit('Duplicate', [...s.parts, ...copies], { selection: copies.map((c) => c.id) });
}

export function renamePart(id: string, name: string) {
  updateParts('Rename', [id], (p) => ({ ...p, name }));
}
export function setPartColor(id: string, color: string) {
  updateParts('Change colour', [id], (p) => ({ ...p, color }));
}
/** Transparency levels of the parts list: solid, half (50 %) and x-ray (25 %). */
export const OPACITY_LEVELS = [1, 0.5, 0.25] as const;

/** Make parts see-through (0.5 or 0.25) or solid again (1). */
export function setPartOpacity(ids: string[], opacity: number) {
  if (!ids.length) return;
  updateParts(opacity < 1 ? 'Make transparent' : 'Make solid', ids, (p) => ({ ...p, opacity: opacity < 1 ? opacity : undefined }));
}

export function toggleVisible(id: string) {
  updateParts('Toggle visibility', [id], (p) => ({ ...p, visible: !p.visible }));
}
/** Hide every part except the selected ones (one undo step). */
export function hideOthers(ids = getState().selection) {
  if (!ids.length) return notify('info', 'Select the part(s) to keep visible');
  const keep = new Set(ids);
  const hide = getState().parts.filter((p) => !keep.has(p.id) && p.visible).map((p) => p.id);
  const show = getState().parts.filter((p) => keep.has(p.id) && !p.visible).map((p) => p.id);
  if (!hide.length && !show.length) return;
  updateParts('Hide others', [...hide, ...show], (p) => ({ ...p, visible: keep.has(p.id) }));
}

export function showAllParts() {
  const ids = getState().parts.filter((p) => !p.visible).map((p) => p.id);
  if (ids.length) updateParts('Show all', ids, (p) => ({ ...p, visible: true }));
}

/** Shift+V: hide the others, or show everything again when they are already hidden. */
export function toggleHideOthers() {
  const s = getState();
  const keep = new Set(s.selection);
  if (s.selection.length && s.parts.some((p) => !keep.has(p.id) && p.visible)) hideOthers();
  else showAllParts();
}

export function toggleLocked(id: string) {
  updateParts('Toggle lock', [id], (p) => ({ ...p, locked: !p.locked }));
}

export function select(id: string | null, mode: 'set' | 'toggle' | 'add' = 'set') {
  const s = getState();
  if (!id) return setState({ selection: [] });
  if (mode === 'set') setState({ selection: [id] });
  else if (mode === 'toggle') setState({ selection: s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id] });
  else if (!s.selection.includes(id)) setState({ selection: [...s.selection, id] });
}

export function selectRange(id: string) {
  const s = getState();
  const last = s.selection[s.selection.length - 1];
  const ia = s.parts.findIndex((p) => p.id === last);
  const ib = s.parts.findIndex((p) => p.id === id);
  if (ia < 0 || ib < 0) return select(id);
  const [a, b] = ia < ib ? [ia, ib] : [ib, ia];
  setState({ selection: s.parts.slice(a, b + 1).map((p) => p.id) });
}

export function selectAll() {
  setState({ selection: getState().parts.map((p) => p.id) });
}

const editable = () => selectedParts().filter((p) => !p.locked);

// ---------------------------------------------------------------- transforms

export function dropToBed(ids = editable().map((p) => p.id)) {
  if (!ids.length) return;
  updateParts('Drop to bed', ids, (p) => {
    const b = worldBounds(p);
    const pos = [...p.transform.position] as Vec3;
    pos[2] -= b.min.z;
    return { ...p, transform: { ...p.transform, position: pos } };
  });
}

export function centerOnOrigin(ids = editable().map((p) => p.id)) {
  if (!ids.length) return;
  updateParts('Centre on origin', ids, (p) => {
    const b = worldBounds(p);
    const pos = [...p.transform.position] as Vec3;
    pos[0] -= (b.min.x + b.max.x) / 2;
    pos[1] -= (b.min.y + b.max.y) / 2;
    return { ...p, transform: { ...p.transform, position: pos } };
  });
}

/** Mirror across the world axis through the part's bounding-box centre (baked into the mesh). */
export function mirrorParts(axis: 0 | 1 | 2, ids = editable().map((p) => p.id)) {
  const lockedIds = ids.filter((id) => partById(id)?.lockRotation);
  if (lockedIds.length) notify('warning', `${lockedIds.length} part${lockedIds.length > 1 ? 's have' : ' has'} a locked orientation and ${lockedIds.length > 1 ? 'were' : 'was'} not mirrored`);
  ids = ids.filter((id) => !lockedIds.includes(id));
  if (!ids.length) return;
  updateParts(`Mirror ${'XYZ'[axis]}`, ids, (p) => {
    const w = mirrorMesh(worldMesh(p), axis);
    const { mesh, center } = recenter(w);
    prepareMesh(mesh);
    return { ...p, mesh, transform: IDENTITY_TRANSFORM(center) };
  });
}

/** Rotate a part so the given world-space normal points down, then drop it to the bed. */
export function layFlat(id: string, worldNormal: Vec3) {
  const p = partById(id);
  if (!p || p.locked) return;
  if (p.lockRotation) return notify('warning', `${p.name} has a locked orientation; unlock it to lay it flat`);
  const n = new Vector3(...worldNormal).normalize();
  const q = new Quaternion().setFromUnitVectors(n, new Vector3(0, 0, -1));
  const rot = q.multiply(quaternionOf(p.transform));
  const rotation = eulerDegFromQuaternion(rot);
  const next: Part = { ...p, transform: { ...p.transform, rotation } };
  const b = worldBounds(next);
  next.transform.position = [p.transform.position[0], p.transform.position[1], p.transform.position[2] - b.min.z];
  commit('Lay flat', getState().parts.map((x) => (x.id === id ? next : x)), { pickMode: null });
}

// ---------------------------------------------------------------- previews

/** x-ray on / off as last chosen on the preview card, per tool (previews that offer it start in x-ray) */
const xrayChoice = new Map<string, boolean>();

export function setPreview(preview: Preview | null) {
  if (preview && preview.xray !== undefined && xrayChoice.has(preview.tool)) preview = { ...preview, xray: xrayChoice.get(preview.tool) };
  setState({ preview });
}

/** Switch the current preview between x-ray and solid (remembered for that tool). */
export function togglePreviewXray() {
  const p = getState().preview;
  if (!p || p.xray === undefined) return;
  xrayChoice.set(p.tool, !p.xray);
  setState({ preview: { ...p, xray: !p.xray } });
}

export function applyPreview() {
  const p = getState().preview;
  if (!p) return;
  endLive();
  p.apply();
  setState({ preview: null });
}

export function cancelPreview() {
  endLive();
  setState({ preview: null });
}

export function setTool(tool: ToolId) {
  const s = getState();
  // opening Measure & Dimensions by hand draws the sizes on the part again
  if (s.tool === tool) {
    if (s.infoOnly) setState({ infoOnly: false });
    return;
  }
  endLive();
  const extra: Partial<typeof s> = { infoOnly: false };
  if (tool === 'cut') {
    const target = selectedParts().filter((p) => !p.locked);
    if (target.length) extra.cutPlane = centeredPlane(s.cutPlane, target.slice(0, 1));
  }
  if (tool === 'measure') {
    // edge snapping uses the feature edges computed for display
    for (const p of s.parts) requestEdges(p.mesh);
    extra.measurePending = { entities: [], points: [] };
  }
  if (tool === 'clip' && !s.clipEnabled) {
    const sel = selectedParts();
    extra.clip = centeredPlane(s.clip, sel.length ? sel : s.parts);
  }
  setState({
    tool,
    preview: null,
    pickMode: null,
    pickSlot: 'primary',
    faceSelection: tool === 'extrude' || tool === 'perforate' || tool === 'solidify' || tool === 'remesh' ? s.faceSelection : null,
    ...extra,
  });
}

/** Replace one part by new world-space meshes as a single undo step. */
export function replaceWithWorldMeshes(label: string, partId: string, results: { name: string; mesh: MeshData; color?: string }[]) {
  const s = getState();
  const old = s.parts.find((p) => p.id === partId);
  if (!old) return;
  const created = results.map((r, i) => {
    const np = partFromWorld(r.name, r.mesh, r.color ?? (i === 0 ? old.color : undefined), old.source);
    // results of an edit keep the original file's path
    return { ...np, sourcePath: old.sourcePath, importedAt: old.importedAt, ...(old.repaired ? { repaired: true } : {}) };
  });
  const idx = s.parts.findIndex((p) => p.id === partId);
  const parts = [...s.parts.slice(0, idx), ...created, ...s.parts.slice(idx + 1)];
  commit(label, parts, { selection: created.map((c) => c.id), faceSelection: null });
}

/** Replace several parts, each by its own new world-space meshes, as a single undo step. */
export function replaceManyWithWorldMeshes(label: string, items: { id: string; results: { name: string; mesh: MeshData; color?: string }[] }[]) {
  let parts = getState().parts;
  const created: Part[] = [];
  for (const { id, results } of items) {
    const idx = parts.findIndex((p) => p.id === id);
    if (idx < 0) continue;
    const old = parts[idx];
    const made = results.map((r, i) => ({ ...partFromWorld(r.name, r.mesh, r.color ?? (i === 0 ? old.color : undefined), old.source), sourcePath: old.sourcePath, importedAt: old.importedAt, ...(old.repaired ? { repaired: true } : {}) }));
    created.push(...made);
    parts = [...parts.slice(0, idx), ...made, ...parts.slice(idx + 1)];
  }
  commit(label, parts, { selection: created.map((c) => c.id), faceSelection: null });
}

/** Replace a part's local mesh keeping its transform (repairs). */
export function replaceLocalMesh(label: string, partId: string, mesh: MeshData, repair = true) {
  prepareMesh(mesh);
  // repaired parts are saved as name_repaired
  updateParts(label, [partId], (p) => ({ ...p, mesh, ...(repair ? { repaired: true } : {}) }));
}

// ---------------------------------------------------------------- cut

/** Parts a plane cut applies to: every visible unlocked part, or the selected unlocked ones. */
export function cutTargets(): Part[] {
  const s = getState();
  return (s.cutPlane.scope ?? 'all') === 'all' ? s.parts.filter((p) => p.visible && !p.locked) : s.parts.filter((p) => s.selection.includes(p.id) && !p.locked);
}

/** Cut planes back through the middle of the parts, keeping the lower sides. */
export function resetCutPlanes() {
  const s = getState();
  const parts = cutTargets();
  const c = centeredPlane(s.cutPlane, parts.length ? parts : s.parts);
  const r = c.rows;
  setState({ cutPlane: { ...c, flip: false, rows: r && { x: { ...r.x, flip: false }, y: { ...r.y, flip: false }, z: { ...r.z, flip: false } } }, preview: null });
}

/** Cut the target parts by every active plane; null when cancelled or nothing was cut. */
async function computeCut(): Promise<{ replaces: string[]; pieces: { name: string; mesh: MeshData; color: string; from: string }[]; summary: string[] } | null> {
  const s = getState();
  const parts = cutTargets();
  if (!parts.length) {
    notify('warning', (s.cutPlane.scope ?? 'all') === 'all' ? 'There are no unlocked parts to cut' : 'Select the parts to cut');
    return null;
  }
  const planes = planesFromSettings(s.cutPlane);
  if (!planes.length) {
    notify('warning', 'Switch on at least one cut plane (tick its box)');
    return null;
  }
  const names = planeNames(s.cutPlane);
  const gap = s.settings.cut.gap;
  const methods = new Set<string>();
  const replaces: string[] = [];
  const out: { name: string; mesh: MeshData; color: string; from: string }[] = [];
  for (const part of parts) {
    // cut by each plane in turn: every piece so far is split again
    let pieces: { mesh: MeshData; sides: number[] }[] = [{ mesh: worldMesh(part), sides: [] }];
    for (let k = 0; k < planes.length; k++) {
      const next: typeof pieces = [];
      for (const pc of pieces) {
        const r = await runJob(`Cutting ${part.name}${planes.length > 1 ? ` (${names[k]})` : ''}`, 'cut', { mesh: pc.mesh, plane: planes[k] });
        if (!r) return null;
        methods.add(r.method);
        if (r.above.indices.length) next.push({ mesh: r.above, sides: [...pc.sides, 1] });
        if (r.below.indices.length) next.push({ mesh: r.below, sides: [...pc.sides, -1] });
      }
      pieces = next;
    }
    if (pieces.length < 2) continue; // the planes miss this part
    replaces.push(part.id);
    // the gap moves every piece away from each plane it lies past
    const shift = (m: MeshData, sides: number[]): MeshData => {
      if (!gap) return m;
      const d = [0, 0, 0];
      sides.forEach((side, k) => planes[k].normal.forEach((v, a) => (d[a] += (v * side * gap) / 2)));
      const p = m.positions.slice();
      for (let i = 0; i < p.length; i += 3) {
        p[i] += d[0];
        p[i + 1] += d[1];
        p[i + 2] += d[2];
      }
      return { positions: p, indices: m.indices };
    };
    pieces.forEach((pc, i) => out.push({ name: cutName(part.name, i + 1), mesh: shift(pc.mesh, pc.sides), color: i === 0 ? part.color : nextColor(), from: part.id }));
  }
  if (!replaces.length) {
    notify('warning', planes.length > 1 ? 'The planes do not intersect the parts' : 'The plane does not intersect the parts');
    return null;
  }
  const summary = [
    `Method: ${[...methods].join(', ')}`,
    `${replaces.length} part${replaces.length > 1 ? 's' : ''} cut into ${out.length} pieces`,
    ...(out.length <= 12 ? out.map((p) => `${p.name}: ${(p.mesh.indices.length / 3).toLocaleString()} triangles`) : []),
  ];
  return { replaces, pieces: out, summary };
}

function applyCut(c: { replaces: string[]; pieces: { name: string; mesh: MeshData; color: string; from: string }[] }) {
  replaceManyWithWorldMeshes('Cut', c.replaces.map((id) => ({ id, results: c.pieces.filter((p) => p.from === id) })));
}

export async function previewCut() {
  const c = await computeCut();
  if (!c) return;
  const planes = planeNames(getState().cutPlane);
  setPreview({
    tool: 'cut',
    label: planes.length > 1 ? `Cut (${planes.join(' + ')})` : 'Cut',
    replaces: c.replaces,
    meshes: c.pieces,
    summary: c.summary,
    apply: () => applyCut(c),
  });
}

/** Cut right away (one undo step). */
export async function executeCut() {
  endLive();
  setState({ preview: null });
  const c = await computeCut();
  if (!c) return;
  applyCut(c);
  notify('success', c.summary[1]);
}

/** Split along a lap / tongue joint profile laid on the cut plane, so the pieces key together. */
/** Lap joint: click next to a section contour to indicate it (the preview steps aside while picking). */
export function startContourPick() {
  const s = getState();
  if (s.pickMode === 'contour') return setState({ pickMode: null });
  endLive();
  setState({ pickMode: 'contour', preview: null });
  // show the contours at the plane, so the points can be put on them
  const part = editable()[0];
  if (part)
    pool
      .run('sectionContours', { mesh: worldMesh(part), plane: planeFromSettings(s.cutPlane) })
      .promise.then((contourLines) => setState({ contourLines }))
      .catch(() => setState({ contourLines: null }));
}

export function onContourPick(point: Vec3) {
  const s = getState();
  const j = s.settings.joint;
  const picks = [...j.picks, point];
  // a subcontour takes two clicks: its start, then its end
  const waiting = j.basis === 'subcontours' && picks.length % 2 === 1;
  setState({ settings: { ...s.settings, joint: { ...j, picks } }, pickMode: waiting ? 'contour' : null, preview: null });
  if (!waiting && j.showPreview && editable()[0]) void live(previewJointCut);
}

export function clearContourPicks() {
  const s = getState();
  setState({ settings: { ...s.settings, joint: { ...s.settings.joint, picks: [] } }, pickMode: s.pickMode === 'contour' ? null : s.pickMode, preview: null });
}

export async function previewJointCut() {
  const s = getState();
  const part = editable()[0];
  if (!part) return notify('warning', 'Select an unlocked part to cut');
  const plane = planeFromSettings(s.cutPlane);
  const params = s.settings.joint;
  const r = await runJob('Cutting joint', 'jointCut', { mesh: worldMesh(part), plane, params });
  if (!r) return;
  const gap = s.settings.cut.gap;
  const shift = (m: MeshData, d: number): MeshData => {
    if (!d) return m;
    const p = m.positions.slice();
    for (let i = 0; i < p.length; i += 3) {
      p[i] += plane.normal[0] * d;
      p[i + 1] += plane.normal[1] * d;
      p[i + 2] += plane.normal[2] * d;
    }
    return { positions: p, indices: m.indices };
  };
  const pieces = [
    { name: cutName(part.name, 1), mesh: shift(r.above, gap / 2), color: part.color },
    { name: cutName(part.name, 2), mesh: shift(r.below, -gap / 2), color: params.recolor ? nextColor() : part.color },
  ];
  if (r.loose) pieces.push({ name: `${part.name}_pins`, mesh: r.loose, color: nextColor() });
  const mm = (v: number) => `${+v.toFixed(3)} mm`;
  const pinJoint = isPinJoint(params.kind);
  const name = pinJoint ? 'Pins & holes' : ([...LAP_JOINTS, ...TONGUE_JOINTS].find((j) => j.value === params.kind)?.label ?? params.kind);
  const title = /joint$/i.test(name) ? name : `${name} joint`;
  const tongue = isAcrossJoint(params.kind);
  const counted = params.kind === 'finger';
  const clr = pinClearances(params);
  const lines = pinJoint
    ? [
        `Pins & holes: ${params.pinType === 'holes' ? 'holes in both pieces' : 'pins and holes'}`,
        `Pins: ${r.pins} · radius (r) ${mm(params.pinRadius)} · height (h) ${mm(params.pinHeight)} · every ${mm(params.pinSpacing)}`,
        `Row ${mm(r.inset ?? 0)} in from the contour${params.pinInset > 0 ? '' : ' (automatic)'}`,
        `Clearance: top (b) ${mm(clr.top)} · side (c) ${mm(clr.side)} · face (d) ${mm(clr.face)}`,
        ...(r.contours
          ? [params.basis === 'subcontours' && params.picks.length ? `Subcontours: ${r.contours[0]} (pins only along them)` : `Section contours: ${params.picks.length ? `${r.contours[0]} indicated` : `${r.contours[0]} outer (none indicated)`} of ${r.contours[1]}`]
          : []),
        ...(params.pinType === 'holes' ? (r.loose ? [`Loose pins: ${part.name}_pins`] : []) : [`Pins on: ${cutName(part.name, params.negative ? 1 : 2)}`]),
      ]
    : tongue
    ? [
        `Tongue joint: ${name}`,
        `Across the section: ${mm(r.sizes!.span)}`,
        `Overlap length: ${mm(r.sizes!.depth)}`,
        ...(counted ? [`Fingers: ${r.sizes!.count}`] : []),
        `Fit clearance: ${mm(params.clearance)}`,
      ]
    : [
        params.kind === 'tongue' ? `Tongue joint: ${name}` : 'Lap joint (Magics style: lip and skirt along the outline)',
        `${params.kind === 'tongue' ? 'Tongue height' : 'Notch height'} (a): ${mm(params.depth)} · offset (b): ${mm(params.offset)}`,
        ...(params.kind === 'step'
          ? []
          : params.kind === 'tongue' && !(params.width > 0)
            ? ['Tongue fills the wall, b in from every contour']
            : [`Tongue width: ${mm(params.width)}`]),
        `Clearance: notch (d) ${mm(params.notchClearance)} · front (c) ${mm(params.frontClearance)} · back (e) ${mm(params.backClearance)}`,
        ...(r.contours
          ? [
              params.basis === 'subcontours' && params.picks.length
                ? `Subcontours: ${r.contours[0]}${params.subFlip ? ' (the other way round)' : ''}: a tab along each, the rest cut flat`
                : `Section contours: ${params.picks.length ? `${r.contours[0]} indicated` : `${r.contours[0]} ${params.kind === 'tongue' && !(params.width > 0) ? 'contours' : 'outer'} (none indicated)`} of ${r.contours[1]}`,
            ]
          : []),
        ...(params.straight === false ? ['Notch follows the surface slope'] : []),
        params.basis === 'subcontours' && params.picks.length
          ? `Tab on: ${cutName(part.name, params.negative ? 2 : 1)} · recess in ${cutName(part.name, params.negative ? 1 : 2)}`
          : `${params.kind === 'tongue' ? 'Tongue' : 'Notch'} on: ${cutName(part.name, params.negative ? 1 : 2)}`,
      ];
  setPreview({
    tool: 'cut',
    label: title,
    replaces: [part.id],
    // lap joints: the notched piece is tinted in the preview (as in Magics) unless it gets its own colour anyway
    meshes: tongue || params.recolor ? pieces : pieces.map((p, i) => (i === (params.negative ? 0 : 1) ? { ...p, color: '#d0507a' } : p)),
    ...(tongue ? {} : { xray: true, lines: r.lines }),
    summary: [
      ...lines,
      ...(r.tooDeep
        ? [
            pinJoint
              ? '⚠ The pins or holes reach past the end of the part. Use a smaller height or move the plane.'
              : `⚠ The ${tongue ? 'overlap' : 'notch'} reaches past the end of the part: a piece may fall apart. Use a smaller ${tongue ? 'overlap length' : 'notch height'} or move the plane.`,
          ]
        : []),
      ...pieces.map((p) => `${p.name}: ${(p.mesh.indices.length / 3).toLocaleString()} triangles`),
    ],
    apply: () => replaceWithWorldMeshes(title, part.id, pieces),
  });
}

// ---------------------------------------------------------------- repair

export async function analyzePart(id: string, silent = false) {
  const p = partById(id);
  if (!p) return;
  const report = await runJob(`Analysing ${p.name}`, 'analyze', { mesh: p.mesh }, { silent });
  if (!report) return;
  updateMeshEntry(p.mesh, { watertight: report.watertight, nmOnly: !report.watertight && countsWatertight(report, true), shells: report.shells });
  setState((s) => ({ analysis: { ...s.analysis, [id]: { mesh: p.mesh, report } }, meshInfoVersion: s.meshInfoVersion + 1 }));
}

export async function previewRepair() {
  const part = editable()[0];
  if (!part) return notify('warning', 'Select an unlocked part to repair');
  const st = getState().settings.repair;
  const a = getState().analysis[part.id];
  const rep = a && a.mesh === part.mesh ? a.report : null;
  const before = rep
    ? {
        triangles: rep.triangles, vertices: rep.vertices, openEdges: rep.openEdges, nonManifoldEdges: rep.nonManifoldEdges,
        holes: rep.holes, flippedTriangles: rep.flippedTriangles, degenerateTriangles: rep.degenerateTriangles,
        duplicateTriangles: rep.duplicateTriangles, shells: rep.shells, watertight: rep.watertight,
      }
    : undefined;
  const r = await runJob(`Repairing ${part.name}`, 'repair', {
    mesh: part.mesh,
    options: {
      before,
      removeSmallShells: st.removeSmallShells,
      smallShellRatio: st.smallShellRatio,
      innerShells: st.innerShells ?? 'remove',
      weldTolerance: st.weldTolerance > 0 ? st.weldTolerance : undefined,
      fillHoles: st.fillHoles,
      stitch: st.stitch,
      fixNonManifold: !st.ignoreNonManifold,
      stitchTolerance: getState().settings.stitch.tolerance > 0 ? getState().settings.stitch.tolerance : undefined,
    },
  });
  if (!r) return;
  const m = r.summary;
  const line = (label: string, a: number | boolean, b: number | boolean) => `${label}: ${fmtVal(a)} → ${fmtVal(b)}`;
  const summary = [
    `Welded vertices: ${m.weldedVertices.toLocaleString()}`,
    `Degenerate removed: ${m.degenerateRemoved}`,
    `Duplicates removed: ${m.duplicatesRemoved}`,
    `Triangles flipped: ${m.trianglesFlipped}`,
    `Holes filled: ${m.holesFilled}`,
    `Stitched: ${m.stitchedVertices} vertices, ${m.stitchedEdges} T-junctions`,
    ...(m.nonManifoldFixed ? [`Non-manifold edges resolved: ${m.nonManifoldFixed}`] : []),
    `Shells removed: ${m.shellsRemoved}`,
    ...(m.innerShellsRemoved ? [`Inner shells removed (part made solid): ${m.innerShellsRemoved}`] : []),
    '-',
    line('Open edges', m.before.openEdges, m.after.openEdges),
    line('Non-manifold edges', m.before.nonManifoldEdges, m.after.nonManifoldEdges),
    line('Flipped triangles', m.before.flippedTriangles, m.after.flippedTriangles),
    line('Shells', m.before.shells, m.after.shells),
    line('Triangles', m.before.triangles, m.after.triangles),
    line(st.ignoreNonManifold ? 'Watertight (non-manifold edges ignored)' : 'Watertight', countsWatertight(m.before), countsWatertight(m.after)),
  ];
  setPreview({
    tool: 'repair',
    label: 'Auto repair',
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: worldMeshFor(part, r.mesh), color: part.color }],
    summary,
    apply: () => {
      replaceLocalMesh('Auto repair', part.id, r.mesh);
      setState((s) => {
        const a = { ...s.analysis };
        delete a[part.id];
        return { analysis: a };
      });
      analyzePart(part.id);
    },
  });
}

/**
 * Auto repair several parts at once (the selected ones, or every part), with
 * the repair settings of the Repair tool. Shows one preview for all of them;
 * Apply replaces them together as a single undo step.
 */
export async function repairParts(scope: 'selected' | 'all') {
  const s = getState();
  const pool = scope === 'all' ? s.parts : s.parts.filter((p) => s.selection.includes(p.id));
  const parts = pool.filter((p) => !p.locked);
  if (!parts.length) return notify('warning', scope === 'all' ? 'There are no unlocked parts to repair' : 'Select the parts to repair');
  const st = s.settings.repair;
  const options = {
    removeSmallShells: st.removeSmallShells,
    smallShellRatio: st.smallShellRatio,
    innerShells: st.innerShells ?? 'remove',
    weldTolerance: st.weldTolerance > 0 ? st.weldTolerance : undefined,
    fillHoles: st.fillHoles,
    stitch: st.stitch,
    fixNonManifold: !st.ignoreNonManifold,
    stitchTolerance: s.settings.stitch.tolerance > 0 ? s.settings.stitch.tolerance : undefined,
  };
  const results = await withProgress(
    `Repairing ${parts.length} parts`,
    parts.map((p) => () => runJob(`Repairing ${p.name}`, 'repair', { mesh: p.mesh, options }, { silent: parts.length > 1 })),
  );
  if (results.some((r) => !r)) return; // cancelled
  const done = parts.map((p, i) => ({ part: p, r: results[i]! }));
  const fixed = done.filter((d) => countsWatertight(d.r.summary.after)).length;
  const wasOk = done.filter((d) => countsWatertight(d.r.summary.before)).length;
  const yn = (v: boolean) => (v ? 'watertight' : 'not watertight');
  const summary = [
    `${parts.length} part${parts.length > 1 ? 's' : ''} repaired: ${fixed} watertight after (${wasOk} before)`,
    '-',
    ...done.slice(0, 40).map(
      ({ part, r }) =>
        `${part.name}: open edges ${r.summary.before.openEdges} → ${r.summary.after.openEdges}, ${yn(countsWatertight(r.summary.before))} → ${yn(countsWatertight(r.summary.after))}`,
    ),
    ...(done.length > 40 ? [`… and ${done.length - 40} more`] : []),
  ];
  setPreview({
    tool: getState().tool,
    label: `Repair ${scope === 'all' ? 'all' : 'selected'} parts (${parts.length})`,
    replaces: parts.map((p) => p.id),
    meshes: done.map(({ part, r }) => ({ name: part.name, mesh: worldMeshFor(part, r.mesh), color: part.color })),
    summary,
    apply: () => {
      const byId = new Map(done.map(({ part, r }) => [part.id, r.mesh]));
      for (const m of byId.values()) prepareMesh(m);
      updateParts(`Repair ${parts.length} part${parts.length > 1 ? 's' : ''}`, [...byId.keys()], (p) => ({ ...p, mesh: byId.get(p.id) ?? p.mesh }));
      setState((x) => {
        const a = { ...x.analysis };
        for (const id of byId.keys()) delete a[id];
        return { analysis: a };
      });
      const sel = getState().selection;
      if (sel.length === 1 && byId.has(sel[0])) analyzePart(sel[0]);
      notify('success', `Repaired ${parts.length} part${parts.length > 1 ? 's' : ''}: ${fixed} watertight`);
    },
  });
}

/**
 * Repair button under the parts list: open the Repair tool beside it, so the
 * analysis of the parts is on screen, and run the auto repair on the selected
 * parts (or on all of them).
 */
export async function repairFromPartsList() {
  setTool('repair');
  setState({ repairTab: 'fix' });
  await repairParts(getState().selection.length ? 'selected' : 'all');
}

function fmtVal(v: number | boolean) {
  return typeof v === 'boolean' ? (v ? 'yes' : 'no') : v.toLocaleString();
}

function worldMeshFor(part: Part, local: MeshData): MeshData {
  return worldMesh({ ...part, mesh: local });
}

export async function previewFillHoles(which?: number[]) {
  const part = editable()[0];
  if (!part) return;
  const r = await runJob('Filling holes', 'fillHoles', { mesh: part.mesh, which });
  if (!r) return;
  setPreview({
    tool: 'repair',
    label: which ? `Fill ${which.length} hole${which.length > 1 ? 's' : ''}` : 'Fill all holes',
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: worldMeshFor(part, r.mesh), color: part.color }],
    summary: [`Holes filled: ${r.filled}`, `Triangles: ${(part.mesh.indices.length / 3).toLocaleString()} → ${(r.mesh.indices.length / 3).toLocaleString()}`],
    apply: () => {
      replaceLocalMesh(which ? 'Fill hole' : 'Fill all holes', part.id, r.mesh);
      analyzePart(part.id);
    },
  });
}

// ---------------------------------------------------------------- face selection

/**
 * Add a picked face to a multi-face selection, or take it out again when the
 * clicked triangle is already part of the selection.
 */
export function mergeFacePicks(old: FaceSelection | null, add: FaceSelection, mesh: MeshData): FaceSelection | null {
  if (!old) return { ...add, groups: [add.tris], seeds: [add.seed] };
  const groups = [...(old.groups ?? [old.tris])];
  const seeds = [...(old.seeds ?? [old.seed])];
  const hit = groups.findIndex((g) => g.includes(add.seed));
  if (hit >= 0) {
    groups.splice(hit, 1);
    seeds.splice(hit, 1);
  } else {
    groups.push(add.tris);
    seeds.push(add.seed);
  }
  if (!groups.length) return null;
  const all = new Set<number>();
  for (const g of groups) for (const t of g) all.add(t);
  const tris = Uint32Array.from(all);
  const r = regionNormal(mesh, tris);
  return { ...old, seed: seeds[0], tris, groups, seeds, normal: r.normal, centroid: r.centroid, area: r.area };
}

/** The angle tolerance face picks grow with, from the current tool's settings. */
const faceAngle = (s: ReturnType<typeof getState>) =>
  s.tool === 'perforate'
    ? s.settings.perforate.angleTolerance
    : s.tool === 'solidify'
      ? s.settings.solidify.angleTolerance
      : s.tool === 'remesh'
        ? s.settings.remesh.angleTolerance
        : s.settings.extrude.angleTolerance;
/** Face picks that grow across smooth curvature (neighbour to neighbour) rather than within an angle of the clicked face. */
const smoothPick = (s: ReturnType<typeof getState>) => (s.tool === 'solidify' && s.settings.solidify.grow !== 'angle') || s.tool === 'remesh';

export async function pickFace(partId: string, faceIndex: number) {
  const s = getState();
  const p = partById(partId);
  if (!p) return;
  const angle = faceAngle(s);
  // surface to solid: organic surfaces, so the selection grows across gentle curvature (neighbour to neighbour)
  const r = await runJob('Selecting face', 'grow', { mesh: p.mesh, seed: faceIndex, angle, smooth: smoothPick(s) }, { silent: p.mesh.indices.length < 600000 });
  if (!r) return;
  const pick: FaceSelection = { partId, seed: faceIndex, tris: r.tris, normal: r.normal, centroid: r.centroid, area: r.area, mesh: p.mesh };
  if (s.tool === 'extrude' || s.tool === 'solidify' || s.tool === 'remesh') {
    // extrude takes several faces: each click adds one (or drops it again), picking stays on
    const old = getState().faceSelection;
    const merged = mergeFacePicks(old && old.partId === partId && old.mesh === p.mesh ? old : null, pick, p.mesh);
    commitPicks(merged && (!old || merged.tris.length > old.tris.length) ? 'Pick surface' : 'Drop surface', { faceSelection: merged, selection: [partId], preview: null });
    return;
  }
  commitPicks('Pick face', { faceSelection: pick, selection: [partId], pickMode: null, preview: null });
}

/** Re-grow the current selection after the angle tolerance changed. */
export async function regrowFace() {
  const fs = getState().faceSelection;
  // a surface taken from the Mark row is not grown from a click
  if (!fs || fs.marked) return;
  const seeds = fs.seeds ?? [fs.seed];
  if (seeds.length === 1) {
    setState({ faceSelection: null });
    return pickFace(fs.partId, seeds[0]);
  }
  const p = partById(fs.partId);
  if (!p) return;
  const s = getState();
  const angle = faceAngle(s);
  let sel: FaceSelection | null = null;
  for (const seed of seeds) {
    const r = await runJob('Selecting face', 'grow', { mesh: p.mesh, seed, angle, smooth: smoothPick(s) }, { silent: true });
    if (!r) return;
    sel = mergeFacePicks(sel, { partId: p.id, seed, tris: r.tris, normal: r.normal, centroid: r.centroid, area: r.area, mesh: p.mesh }, p.mesh);
  }
  setState({ faceSelection: sel, preview: null });
}

export async function previewExtrude() {
  const s = getState();
  const fs = s.faceSelection;
  if (!fs) return;
  const part = partById(fs.partId);
  if (!part || part.locked) return;
  const d = s.settings.extrude.distance;
  if (!d) return setPreview(null);
  const r = await runJob('Extruding', 'extrude', { mesh: worldMesh(part), tris: fs.tris, groups: fs.groups, distance: d }, { silent: part.mesh.indices.length < 300000 });
  if (!r) return;
  setPreview({
    tool: 'extrude',
    label: `Extrude ${d > 0 ? '+' : ''}${d} mm`,
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: r, color: part.color }],
    summary: [
      `${(fs.groups?.length ?? 1) > 1 ? `${fs.groups!.length} faces, each along its own normal: ` : 'Region: '}${fs.tris.length.toLocaleString()} triangles, ${fs.area.toFixed(1)} mm²`,
      `Distance: ${d} mm`,
    ],
    apply: () => replaceWithWorldMeshes('Extrude', part.id, [{ name: part.name, mesh: r, color: part.color }]),
  });
}

export async function previewPerforationPattern() {
  const s = getState();
  const fs = s.faceSelection;
  if (!fs) return;
  const part = partById(fs.partId);
  if (!part) return;
  const { angleTolerance: _a, ...params } = s.settings.perforate;
  void _a;
  const plan = await runJob('Planning pattern', 'perforationPlan', { mesh: worldMesh(part), tris: fs.tris, params }, { silent: true });
  if (!plan) return;
  setPreview({
    tool: 'perforate',
    label: 'Perforation pattern',
    replaces: [],
    meshes: [],
    lines: plan.outlines,
    summary: [`${plan.centers.length} holes${plan.truncated ? ' (limit reached)' : ''}`, `Depth: ${params.depth ? params.depth + ' mm' : 'through wall (auto)'}`],
    apply: () => applyPerforation(),
  });
}

export async function applyPerforation() {
  const s = getState();
  const fs = s.faceSelection;
  if (!fs) return;
  const part = partById(fs.partId);
  if (!part || part.locked) return;
  const { angleTolerance: _a, ...params } = s.settings.perforate;
  void _a;
  const keepPlugs = s.settings.perforateExtra.keepPlugs;
  const r = await runJob('Perforating', 'perforate', { mesh: worldMesh(part), tris: fs.tris, params, keepPlugs });
  if (!r) return;
  replaceWithWorldMeshes(`Perforate (${r.holes} holes)`, part.id, [
    { name: part.name, mesh: r.mesh, color: part.color },
    ...(r.plugs && r.plugs.indices.length ? [{ name: `${part.name} plugs`, mesh: r.plugs }] : []),
  ]);
  notify('success', `Cut ${r.holes} holes${r.plugs ? ' (plugs kept as a separate part)' : ''}`);
}

// ---------------------------------------------------------------- hollow

// voxel budget and voxels across the wall per quality (fine needs about 0.7 GB in the worker)
const VOXELS = { draft: 3e6, normal: 12e6, fine: 40e6 };
const PER_WALL = { draft: 2.5, normal: 3, fine: 4 };

/**
 * Hollow the selected parts: one part, or several at once with the same wall. Every drain
 * hole goes to the part it was clicked on (or, failing that, the part it lies nearest to).
 * One preview shows them all; Apply replaces them together as a single undo step.
 */
export async function previewHollow() {
  const s = getState();
  const parts = editable();
  if (!parts.length) return notify('warning', 'Select the unlocked parts to hollow');
  const h = s.settings.hollow;
  const many = parts.length > 1;
  const boxes = parts.map((p) => worldBounds(p));
  const holesOf: DrainHolePick[][] = parts.map(() => []);
  for (const d of h.drainHoles) {
    let i = parts.findIndex((p) => p.id === d.partId);
    if (i < 0) {
      const pt = new Vector3(...d.point);
      let best = Infinity;
      boxes.forEach((b, k) => {
        const dist = b.distanceToPoint(pt);
        if (dist < best) (best = dist), (i = k);
      });
    }
    holesOf[i].push(d);
  }
  const results = await withProgress(
    many ? `Hollowing ${parts.length} parts` : `Hollowing ${parts[0].name}`,
    parts.map((part, i) => () =>
      runJob(
        `Hollowing ${part.name}`,
        'hollow',
        {
          mesh: worldMesh(part),
          thickness: h.thickness,
          maxVoxels: VOXELS[h.quality],
          perWall: PER_WALL[h.quality],
          drainHoles: holesOf[i].map(({ point, normal }) => ({ point, normal })),
          drainDiameter: h.drainDiameter,
          drainExit: h.drainExit,
          keepPlugs: h.keepPlugs,
        },
        { silent: many },
      ),
    ),
  );
  if (results.some((r) => !r)) return; // cancelled, or a part could not be hollowed
  const done = parts.map((part, i) => {
    const r = results[i]!;
    const name = withSuffix(part.name, SUFFIX.hollow);
    const plugs = r.plugs && r.plugs.indices.length ? r.plugs : null;
    return { part, r, out: [{ name, mesh: r.mesh, color: part.color }, ...(plugs ? [{ name: `${name}_plugs`, mesh: plugs, color: '#ffd23f' }] : [])] };
  });
  const drained = done.reduce((a, d) => a + d.r.drained, 0);
  const anyPlugs = done.some((d) => d.out.length > 1);
  const tris = done.reduce((a, d) => a + d.r.mesh.indices.length / 3, 0);
  const voxels = done.map((d) => d.r.voxelSize);
  const vMin = Math.min(...voxels), vMax = Math.max(...voxels);
  setPreview({
    tool: 'hollow',
    label: many ? `Hollow ${parts.length} parts, ${h.thickness} mm` : `Hollow ${h.thickness} mm`,
    xray: true,
    replaces: parts.map((p) => p.id),
    meshes: done.flatMap((d) => d.out),
    summary: [
      ...(many ? [`${parts.length} parts hollowed`] : []),
      `Wall: ${h.thickness} mm (voxel ${vMin.toFixed(2)}${vMax - vMin > 0.005 ? ` to ${vMax.toFixed(2)}` : ''} mm)`,
      `Drain holes: ${drained}${drained && h.drainExit && h.drainExit !== h.drainDiameter ? ` (tapered Ø${h.drainDiameter} → Ø${h.drainExit} mm)` : drained ? ` (Ø${h.drainDiameter} mm)` : ''}`,
      ...(many && drained ? done.filter((d) => d.r.drained).map((d) => `${d.part.name}: ${d.r.drained} hole${d.r.drained > 1 ? 's' : ''}`) : []),
      ...(anyPlugs ? [many ? 'Plugs kept as separate parts' : 'Plugs kept as a separate part'] : []),
      `Triangles: ${tris.toLocaleString()}`,
      'Tip: enable Clip to inspect the cavity.',
    ],
    apply: () => {
      replaceManyWithWorldMeshes(
        many ? `Hollow ${parts.length} parts` : 'Hollow',
        done.map((d) => ({ id: d.part.id, results: d.out.map((o, k) => (k === 0 ? o : { name: o.name, mesh: o.mesh })) })),
      );
      setState((st) => ({ settings: { ...st.settings, hollow: { ...st.settings.hollow, drainHoles: [] } } }));
    },
  });
}

// ---------------------------------------------------------------- export

export interface ExportSettings {
  /** fraction of triangles to keep, 1 = original */
  quality?: number;
  stlAscii?: boolean;
  /** decimal places for text formats; undefined = full precision */
  decimals?: number;
  /** SLC layer thickness, mm */
  layer?: number;
}

/** File names for a set of exports: safe characters, no two the same. */
function uniqueNames(names: string[], ext: string): string[] {
  const used = new Set<string>();
  return names.map((n) => {
    const base = n.replace(/[^\w.-]+/g, '_') || 'part';
    let name = base, k = 1;
    while (used.has(name.toLowerCase())) name = `${base}_${++k}`;
    used.add(name.toLowerCase());
    return `${name}.${ext}`;
  });
}

/**
 * Export the selected or all parts: one file, a ZIP, or every part as its own
 * file saved straight into a folder.
 */
export async function exportParts(format: 'stl' | '3mf' | 'obj' | 'slc' | 'step', scope: 'selected' | 'all', output: 'one' | 'separate' | 'zip', opts: ExportSettings = {}) {
  const s = getState();
  const parts = scope === 'all' ? s.parts : selectedParts();
  if (!parts.length) return notify('warning', 'Nothing to export');
  const options = { stlAscii: opts.stlAscii, decimals: opts.decimals, layer: opts.layer };
  const quality = format === 'slc' ? 1 : (opts.quality ?? 1);
  const job = quality < 1 ? 'Reducing & exporting' : format === 'slc' ? 'Slicing' : 'Exporting';
  if (output === 'separate') {
    // the folder is picked first: browsers only open the picker straight after the click
    const dir = await pickExportFolder();
    if (!dir) return;
    const names = uniqueNames(parts.map(savedName), format);
    let where = '';
    for (let i = 0; i < parts.length; i++) {
      const r = await runJob(`${job} ${parts[i].name}`, 'export', { format, items: [{ name: savedName(parts[i]), mesh: worldMesh(parts[i]) }], zip: false, quality, options });
      if (!r) return;
      where = await writeIntoFolder(dir, names[i], r.bytes as BlobPart);
    }
    const folderName = dir.kind === 'folder' ? dir.dir.name : 'Downloads';
    notify('success', parts.length === 1 ? `Exported to ${where}` : `Exported ${parts.length} files into ${folderName}`);
    return;
  }
  const base = parts.length === 1 ? savedName(parts[0]).replace(/[^\w.-]+/g, '_') : 'parts';
  const zip = output === 'zip';
  const name = zip ? `${base}-${format}.zip` : `${base}.${format}`;
  // choose where to save first: browsers only open the picker straight after the click
  const target = await pickSaveTarget(name);
  if (!target) return;
  const items = parts.map((p) => ({ name: savedName(p), mesh: worldMesh(p) }));
  const r = await runJob(job, 'export', { format, items, zip, quality, options });
  if (!r) return;
  const where = await writeSaveTarget(target, r.bytes as BlobPart);
  const tris = r.trianglesAfter < r.trianglesBefore
    ? ` (${r.trianglesBefore.toLocaleString()} → ${r.trianglesAfter.toLocaleString()} triangles)`
    : format === 'slc' ? '' : ` (${r.trianglesAfter.toLocaleString()} triangles)`;
  notify('success', `Exported ${parts.length} part${parts.length > 1 ? 's' : ''} to ${where}${tris}`);
}

export { matrixOf };

/**
 * Re-tessellate every part that came from a CAD file at the current import
 * quality, keeping names, colours, visibility, locks and placement.
 */
export async function reimportSource(source: string) {
  const file = sourceFiles.get(source);
  if (!file) return notify('warning', `The original file ${source} is no longer available; open it again`);
  const cadQuality = getState().settings.importQuality;
  const r = await runJob(`Re-importing ${source} (${cadQuality})`, 'import', { name: file.name, buffer: await file.arrayBuffer(), cadQuality });
  if (!r) return;
  r.warnings.forEach((w) => notify('warning', w, 10000));
  const s = getState();
  const old = s.parts.filter((p) => p.source === source);
  const unused = [...old];
  const replaced = new Map<string, Part>();
  const created: Part[] = [];
  r.bodies.forEach((b, i) => {
    const name = r.bodies.length > 1 ? b.name : b.name || file.name;
    const k = unused.findIndex((p) => p.name === name || p.name.startsWith(name));
    const match = k >= 0 ? unused.splice(k, 1)[0] : unused.length && r.bodies.length === old.length ? unused.splice(0, 1)[0] : undefined;
    prepareMesh(b.mesh);
    if (match) {
      const ic = match.importCenter ?? b.center;
      const pos = match.transform.position;
      const np: Part = {
        ...match,
        mesh: b.mesh,
        importCenter: b.center,
        transform: { ...match.transform, position: [pos[0] + b.center[0] - ic[0], pos[1] + b.center[1] - ic[1], pos[2] + b.center[2] - ic[2]] },
      };
      replaced.set(match.id, np);
    } else {
      created.push({ ...makePart(name, b.mesh, b.center, source), importCenter: b.center });
    }
    void i;
  });
  const gone = new Set(unused.map((p) => p.id));
  const parts = s.parts.filter((p) => !gone.has(p.id)).map((p) => replaced.get(p.id) ?? p);
  commit(`Re-import ${source}`, [...parts, ...created]);
  const tris = [...replaced.values(), ...created].reduce((a, p) => a + p.mesh.indices.length / 3, 0);
  notify('success', `Re-imported ${source} at ${cadQuality} quality: ${tris.toLocaleString()} triangles`);
}

export function setImportQuality(q: 'draft' | 'normal' | 'fine' | 'ultra') {
  setState((s) => ({ settings: { ...s.settings, importQuality: q } }));
  try {
    localStorage.setItem('autonest.importQuality', q);
  } catch {
    /* storage unavailable */
  }
}

/** Leave the current tool: drop its preview, picks and pending state, back to Transform. */
export function cancelTool() {
  const s = getState();
  const tool = s.tool;
  setState({
    preview: null,
    pickMode: null,
    pickSlot: 'primary',
    zoomWindow: false,
    faceSelection: tool === 'extrude' || tool === 'perforate' || tool === 'solidify' || tool === 'remesh' ? null : s.faceSelection,
    facePicks: tool === 'repair' || tool === 'texture' || tool === 'align' || tool === 'props' || tool === 'offset' ? {} : s.facePicks,
    blendEdges: tool === 'blend' ? s.blendEdges : [],
    pointPicks: tool === 'props' || tool === 'label' ? {} : s.pointPicks,
    lassoMode: false,
    polyMode: false,
    // marked triangles stay (the Mark widget uses them in every tool); vertex / bridge picks go
    triEdit: s.triEdit ? { ...s.triEdit, verts: [], bridgeA: undefined, bridgeB: undefined } : null,
    shellView: null,
    perfPoints: tool === 'perforate' ? [] : s.perfPoints,
    measurePending: { entities: [], points: [] },
    settings: tool === 'hollow' ? { ...s.settings, hollow: { ...s.settings.hollow, drainHoles: [] } } : s.settings,
    tool: 'transform',
  });
}

/** Change the interface theme or viewport background (remembered in this browser). */
export function setAppearance(patch: Partial<import('./theme').Appearance>) {
  const appearance = { ...getState().appearance, ...patch };
  setState({ appearance });
  saveAppearance(appearance);
  applyUiTheme(appearance);
}

/** Lock or unlock the orientation of parts (they can still be moved). */
export function setRotationLock(ids: string[], lock: boolean) {
  if (!ids.length) return;
  updateParts(lock ? 'Lock orientation' : 'Unlock orientation', ids, (p) => ({ ...p, lockRotation: lock }));
}

/**
 * Run several tasks with one progress bar ("label 3 / 10"): used for jobs
 * that work on many parts at once.
 */
export async function withProgress<T>(label: string, tasks: (() => Promise<T>)[]): Promise<T[]> {
  if (tasks.length <= 1) return Promise.all(tasks.map((t) => t()));
  const job = startJob(label);
  let done = 0;
  job.progress(0.02, `0 / ${tasks.length}`);
  try {
    return await Promise.all(
      tasks.map((t) =>
        t().then((r) => {
          done++;
          job.progress(done / tasks.length, `${done} / ${tasks.length}`);
          return r;
        }),
      ),
    );
  } finally {
    job.end();
  }
}

/**
 * Scale several parts at once by a factor per axis (1 = no change). 'own': every part grows
 * or shrinks where it stands; 'group': the distances between the parts scale too, about the
 * centre of them all, so the group keeps its layout. Locked parts stay as they are.
 */
export function scalePartsTogether(ids: string[], factor: Vec3, about: 'own' | 'group' = 'own') {
  const set = new Set(ids);
  const parts = getState().parts.filter((p) => set.has(p.id) && !p.locked);
  if (!parts.length || factor.some((f) => !(f > 0) || !isFinite(f)) || factor.every((f) => f === 1)) return;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const c = about === 'group' ? parts.reduce((b, p) => b.union(worldBounds(p)), new Box3()).getCenter(new Vector3()).toArray() : null;
  updateParts(parts.length > 1 ? `Scale ${parts.length} parts` : 'Scale', parts.map((p) => p.id), (p) => ({
    ...p,
    transform: {
      ...p.transform,
      scale: p.transform.scale.map((s, i) => s * factor[i]) as Vec3,
      position: c ? (p.transform.position.map((v, i) => r3(c[i] + (v - c[i]) * factor[i])) as Vec3) : p.transform.position,
    },
  }));
}

/**
 * Turn parts by the same angle about a world axis (one undo step): each about
 * its own middle, so they stay where they are ('own'), all about the middle
 * of them together ('group'), or about a given point such as a picked vertex.
 * Parts with a locked orientation, and locked parts, stay as they are.
 */
export function rotatePartsTogether(ids: string[], axis: 0 | 1 | 2, degrees: number, about: 'own' | 'group' | Vec3 = 'own') {
  const set = new Set(ids);
  const parts = getState().parts.filter((p) => set.has(p.id) && !p.locked && !p.lockRotation);
  if (!parts.length || !degrees) return;
  const r = new Quaternion().setFromAxisAngle(new Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0), (degrees * Math.PI) / 180);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const common =
    about === 'own' ? null : about === 'group' ? parts.reduce((b, p) => b.union(worldBounds(p)), new Box3()).getCenter(new Vector3()) : new Vector3(...about);
  updateParts(parts.length > 1 ? `Rotate ${parts.length} parts` : 'Rotate', parts.map((p) => p.id), (p) => {
    const pivot = common ?? worldBounds(p).getCenter(new Vector3());
    const pos = new Vector3(...p.transform.position).sub(pivot).applyQuaternion(r).add(pivot);
    return { ...p, transform: { ...p.transform, position: [r3(pos.x), r3(pos.y), r3(pos.z)], rotation: eulerDegFromQuaternion(r.clone().multiply(quaternionOf(p.transform))) } };
  });
}
