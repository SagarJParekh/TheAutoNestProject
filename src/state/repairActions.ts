/**
 * Extended repair actions: stitching, overlaps, normals, shells, booleans,
 * face-based alignment and prop generation. All heavy work runs in workers;
 * destructive changes go through the preview → Apply flow.
 */
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { alignPlanesAuto, flipMesh, flipTriangles, mergeMeshes } from '../geometry';
import type { MeshData, Vec3 } from '../geometry';
import { commit, getState, notify, partById, selectedParts, setState, commitPicks } from './store';
import type { AlignPair, FaceSelection, Part, PickSlot } from './types';
import { eulerDegFromQuaternion, matrixOf, worldMesh } from './math';
import { applyPreview, partFromWorld, prepareMesh, replaceLocalMesh, replaceWithWorldMeshes, runJob, setPreview, analyzePart, mergeFacePicks } from './actions';
import { nextColor } from './palette';
import { SUFFIX, withSuffix } from './naming';

type Slot = Exclude<PickSlot, 'primary'>;

const editableSelection = () => selectedParts().filter((p) => !p.locked);
const firstEditable = () => {
  const p = editableSelection()[0];
  if (!p) notify('warning', 'Select an unlocked part first');
  return p;
};

function invalidateAnalysis(partId: string) {
  setState((s) => {
    const a = { ...s.analysis };
    const i = { ...s.intersections };
    delete a[partId];
    delete i[partId];
    return { analysis: a, intersections: i };
  });
}

// ---------------------------------------------------------------- face picks

/** Start picking a face for one of the repair slots. */
export function startPick(slot: PickSlot) {
  const s = getState();
  const same = s.pickMode === 'face' && s.pickSlot === slot;
  setState({ pickMode: same ? null : 'face', pickSlot: slot, preview: null });
}

export async function pickFaceFor(slot: Slot, partId: string, faceIndex: number) {
  const p = partById(partId);
  if (!p) return;
  const tex = getState().settings.texture;
  const off = getState().settings.offset;
  const grow =
    slot === 'texture'
      ? { angle: tex.angleTolerance, smooth: tex.smooth }
      : slot === 'offset'
        ? { angle: off.smooth ? off.angle : 2, smooth: off.smooth }
        : { angle: 2, smooth: false };
  const r = await runJob('Selecting face', 'grow', { mesh: p.mesh, seed: faceIndex, ...grow }, { silent: p.mesh.indices.length < 600000 });
  if (!r) return;
  const pick: FaceSelection = { partId, seed: faceIndex, tris: r.tris, normal: r.normal, centroid: r.centroid, area: r.area, mesh: p.mesh };
  if (slot === 'alignSource' || slot === 'alignTarget') return addAlignFace(slot === 'alignSource' ? 'src' : 'tgt', pick);
  if (slot === 'offset') {
    // offset takes several faces: each click adds a face (or removes it when already picked), picking stays on
    const old = getState().facePicks.offset;
    const merged = mergeFacePicks(old && old.partId === partId && old.mesh === p.mesh ? old : null, pick, p.mesh);
    const f = { ...getState().facePicks };
    if (merged) f.offset = merged;
    else delete f.offset;
    commitPicks('Pick face', { facePicks: f, preview: null });
    return;
  }
  if (slot === 'propsA') {
    // props between faces: on to the target face straight away
    commitPicks('Pick face', { facePicks: { ...getState().facePicks, propsA: pick }, pickMode: 'face', pickSlot: 'propsB', preview: null });
    return;
  }
  commitPicks('Pick face', { facePicks: { ...getState().facePicks, [slot]: pick }, pickMode: null, preview: null });
  // both faces of the props picked: the props are made and added at once, then the next start face is picked
  if (slot === 'propsB' && getState().facePicks.propsA) void addPropsNow();
}


export function clearPick(slot: Slot) {
  setState((s) => {
    const f = { ...s.facePicks };
    delete f[slot];
    return { facePicks: f, preview: null };
  });
}

/** A face's long direction in its plane (local), and how elongated it is: from the spread of its area. */
const axisCache = new WeakMap<Uint32Array, { axis: Vec3; elongation: number }>();
function faceAxis(pick: FaceSelection): { axis: Vec3; elongation: number } | null {
  const mesh = pick.mesh;
  if (!mesh || !pick.tris.length) return null;
  const known = axisCache.get(pick.tris);
  if (known) return known;
  const n = new Vector3(...pick.normal).normalize();
  const u = new Vector3(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0).cross(n).normalize();
  const v = new Vector3().crossVectors(n, u);
  const P = mesh.positions, I = mesh.indices, c = new Vector3(...pick.centroid);
  // second moments of the face's area in its plane (each triangle by its three corners and centre)
  let xx = 0, yy = 0, xy = 0;
  const a = new Vector3(), b = new Vector3(), d = new Vector3(), q = new Vector3();
  for (const t of pick.tris) {
    a.fromArray(P, I[t * 3] * 3);
    b.fromArray(P, I[t * 3 + 1] * 3);
    d.fromArray(P, I[t * 3 + 2] * 3);
    const area = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(d, a)).length() / 2;
    for (const [p, w] of [[a, 1], [b, 1], [d, 1], [q.copy(a).add(b).add(d).divideScalar(3), 9]] as const) {
      const r = new Vector3().subVectors(p, c);
      const x = r.dot(u), y = r.dot(v);
      xx += area * w * x * x;
      yy += area * w * y * y;
      xy += area * w * x * y;
    }
  }
  const tr = xx + yy, det = xx * yy - xy * xy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
  const ang = 0.5 * Math.atan2(2 * xy, xx - yy);
  const dir = u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(v, Math.sin(ang)).normalize();
  const r = { axis: [dir.x, dir.y, dir.z] as Vec3, elongation: l2 > 1e-12 ? Math.sqrt(l1 / l2) : l1 > 0 ? 100 : 1 };
  axisCache.set(pick.tris, r);
  return r;
}

/** World-space centroid and normal of a pick (and its long direction), using the part's current transform. */
export function worldFace(pick: FaceSelection): { point: Vec3; normal: Vec3; axis?: Vec3; elongation?: number } | null {
  const p = partById(pick.partId);
  if (!p) return null;
  const m = matrixOf(p.transform);
  const c = new Vector3(...pick.centroid).applyMatrix4(m);
  const nm = new Matrix3().getNormalMatrix(m);
  const n = new Vector3(...pick.normal).applyMatrix3(nm).normalize();
  const ax = faceAxis(pick);
  const a = ax ? new Vector3(...ax.axis).transformDirection(m) : null;
  return { point: [c.x, c.y, c.z], normal: [n.x, n.y, n.z], ...(a && ax ? { axis: [a.x, a.y, a.z] as Vec3, elongation: ax.elongation } : {}) };
}

/** A pick is stale if its part's mesh changed since it was made. */
function livePick(slot: Slot): { pick: FaceSelection; part: Part } | null {
  const pick = getState().facePicks[slot];
  if (!pick) return null;
  const part = partById(pick.partId);
  if (!part || part.mesh !== pick.mesh) return null;
  return { pick, part };
}

// ---------------------------------------------------------------- fix tab

export async function previewStitch() {
  const part = firstEditable();
  if (!part) return;
  const tol = getState().settings.stitch.tolerance;
  const r = await runJob(`Stitching ${part.name}`, 'stitch', { mesh: part.mesh, tolerance: tol > 0 ? tol : undefined });
  if (!r) return;
  if (r.mergedVertices === 0 && r.splitEdges === 0) return notify('info', 'Nothing to stitch within that tolerance');
  setPreview({
    tool: 'repair',
    label: 'Stitch triangles',
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: worldMesh({ ...part, mesh: r.mesh }), color: part.color }],
    summary: [
      `Boundary vertices merged: ${r.mergedVertices}`,
      `T-junction edges split: ${r.splitEdges}`,
      `Open edges: ${r.openEdgesBefore} → ${r.openEdgesAfter}`,
    ],
    apply: () => {
      replaceLocalMesh('Stitch', part.id, r.mesh);
      invalidateAnalysis(part.id);
      analyzePart(part.id);
    },
  });
}

export async function checkIntersections(partId: string) {
  const p = partById(partId);
  if (!p) return;
  const report = await runJob(`Checking overlaps in ${p.name}`, 'intersections', { mesh: p.mesh });
  if (!report) return;
  setState((s) => ({ intersections: { ...s.intersections, [partId]: { mesh: p.mesh, report } } }));
  if (!report.intersecting.length && !report.overlapping.length) notify('success', `${p.name}: no intersecting or overlapping triangles`);
}

export async function previewRemoveOverlaps() {
  const part = firstEditable();
  if (!part) return;
  const r = await runJob('Removing overlapping triangles', 'removeOverlaps', { mesh: part.mesh });
  if (!r) return;
  if (!r.removed) return notify('info', 'No coplanar overlapping triangles found');
  setPreview({
    tool: 'repair',
    label: 'Remove overlapping triangles',
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: worldMesh({ ...part, mesh: r.mesh }), color: part.color }],
    summary: [`Triangles removed: ${r.removed}`, 'Removing a doubled surface can open holes; run Stitch / Fill holes afterwards if needed.'],
    apply: () => {
      replaceLocalMesh('Remove overlapping triangles', part.id, r.mesh);
      invalidateAnalysis(part.id);
      analyzePart(part.id);
    },
  });
}

export async function unifyNormals() {
  const part = firstEditable();
  if (!part) return;
  const r = await runJob('Orienting normals', 'fixWinding', { mesh: part.mesh });
  if (!r) return;
  if (!r.flipped) return notify('info', 'Normals are already consistent and outward-facing');
  replaceLocalMesh('Unify normals', part.id, r.mesh);
  invalidateAnalysis(part.id);
  notify('success', `Flipped ${r.flipped.toLocaleString()} triangles to face outward`);
}

export function flipAllNormals() {
  const parts = editableSelection();
  if (!parts.length) return notify('warning', 'Select an unlocked part first');
  const parts2 = getState().parts.map((p) => {
    if (!parts.includes(p)) return p;
    const mesh = flipMesh(p.mesh);
    prepareMesh(mesh);
    return { ...p, mesh };
  });
  commit('Flip normals', parts2);
  parts.forEach((p) => invalidateAnalysis(p.id));
}

export function flipPickedFaces() {
  const live = livePick('flip');
  if (!live) return notify('warning', 'Pick the faces to flip first');
  const mesh = flipTriangles(live.part.mesh, live.pick.tris);
  replaceLocalMesh('Flip selected faces', live.part.id, mesh);
  invalidateAnalysis(live.part.id);
  clearPick('flip');
}

// ---------------------------------------------------------------- boolean operations

export async function splitShellsToParts() {
  const part = firstEditable();
  if (!part) return;
  const shells = await runJob('Splitting shells', 'splitShells', { mesh: worldMesh(part) });
  if (!shells) return;
  if (shells.length < 2) return notify('info', `${part.name} has a single shell`);
  replaceWithWorldMeshes(
    `Split into ${shells.length} parts`,
    part.id,
    shells.map((m, i) => ({ name: `${part.name} ${i + 1}`, mesh: m, color: i === 0 ? part.color : nextColor() })),
  );
  notify('success', `Split ${part.name} into ${shells.length} parts`);
}

export async function previewUnifyShells() {
  const part = firstEditable();
  if (!part) return;
  const r = await runJob('Unifying shells', 'unifyShells', { mesh: worldMesh(part) });
  if (!r) return;
  setPreview({
    tool: 'boolean',
    label: 'Unify shells (boolean union)',
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: r.mesh, color: part.color }],
    summary: [`Shells merged: ${r.shells} → 1`, `Triangles: ${(r.mesh.indices.length / 3).toLocaleString()}`],
    apply: () => replaceWithWorldMeshes('Unify shells', part.id, [{ name: part.name, mesh: r.mesh, color: part.color }]),
  });
}

export async function previewMakeSolid() {
  const part = firstEditable();
  if (!part) return;
  const v = getState().settings.solid.voxelSize;
  const r = await runJob('Rebuilding solid', 'makeSolid', { mesh: worldMesh(part), voxelSize: v > 0 ? v : undefined });
  if (!r) return;
  setPreview({
    tool: 'boolean',
    label: 'Make solid (voxel remesh)',
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: r.mesh, color: part.color }],
    summary: [
      `Voxel size: ${r.voxelSize.toFixed(3)} mm (detail finer than this is smoothed)`,
      `Triangles: ${(part.mesh.indices.length / 3).toLocaleString()} → ${(r.mesh.indices.length / 3).toLocaleString()}`,
      'Result is a single watertight solid; overlaps and internal faces are removed.',
    ],
    apply: () => replaceWithWorldMeshes('Make solid', part.id, [{ name: part.name, mesh: r.mesh, color: part.color }]),
  });
}

/** Selected parts in the order they were selected (the first one is the base). */
export function booleanOperands(): Part[] {
  const s = getState();
  return s.selection.map((id) => s.parts.find((p) => p.id === id)).filter((p): p is Part => !!p);
}

export async function previewBoolean() {
  const ops = booleanOperands();
  if (ops.length < 2) return notify('warning', 'Select two or more parts (the first selected is the base)');
  if (ops.some((p) => p.locked)) return notify('warning', 'Unlock the parts first');
  const op = getState().settings.boolean.op;
  const [base, ...others] = ops;
  const r = await runJob(`Boolean ${op}`, 'boolean', { op, base: worldMesh(base), others: others.map(worldMesh) });
  if (!r) return;
  if (r.indices.length === 0) return notify('warning', `The ${op} result is empty`);
  const name = withSuffix(base.name, SUFFIX.boolean);
  setPreview({
    tool: 'boolean',
    label: `Boolean ${op}`,
    replaces: ops.map((p) => p.id),
    meshes: [{ name, mesh: r, color: base.color }],
    summary: [`Base: ${base.name}`, `With: ${others.map((p) => p.name).join(', ')}`, `Triangles: ${(r.indices.length / 3).toLocaleString()}`],
    apply: () => replaceParts(`Boolean ${op}`, ops.map((p) => p.id), [{ name, mesh: r, color: base.color }]),
  });
}

/** Combine selected parts into one part without a boolean (shells stay separate). */
export function mergeSelectedParts() {
  const ops = booleanOperands().filter((p) => !p.locked);
  if (ops.length < 2) return notify('warning', 'Select two or more unlocked parts');
  const merged = mergeMeshes(ops.map(worldMesh));
  replaceParts('Merge parts', ops.map((p) => p.id), [{ name: `${ops[0].name} (merged)`, mesh: merged, color: ops[0].color }]);
}

/** Replace several parts with new world-space meshes as one undo step. */
function replaceParts(label: string, ids: string[], results: { name: string; mesh: MeshData; color?: string }[]) {
  const s = getState();
  const set = new Set(ids);
  const created = results.map((r) => partFromWorld(r.name, r.mesh, r.color));
  const first = s.parts.findIndex((p) => set.has(p.id));
  const kept = s.parts.filter((p) => !set.has(p.id));
  const at = Math.max(0, Math.min(first, kept.length));
  commit(label, [...kept.slice(0, at), ...created, ...kept.slice(at)], { selection: created.map((c) => c.id), facePicks: {} });
}

// ---------------------------------------------------------------- align tab

/** Is this pick still on its part as it is now (the part not changed since)? */
const fresh = (f: FaceSelection | undefined) => {
  const p = f && partById(f.partId);
  return !!p && p.mesh === f!.mesh;
};

/**
 * A face clicked while picking faces to move (or targets): it fills the first
 * pair still missing one, so the n-th face to move goes with the n-th target.
 * Clicking a face already picked takes it out again.
 */
export function addAlignFace(side: 'src' | 'tgt', pick: FaceSelection) {
  const s = getState();
  let pairs = s.alignPairs.map((p) => ({ ...p }));
  const same = (f?: FaceSelection) => !!f && f.partId === pick.partId && f.mesh === pick.mesh && f.tris.includes(pick.seed);
  const at = pairs.findIndex((p) => same(p[side]));
  if (at >= 0) {
    pairs[at][side] = undefined;
    pairs = pairs.filter((p) => p.src || p.tgt);
    setState({ alignPairs: pairs, preview: null });
    return;
  }
  const moving = pairs.find((p) => fresh(p.src))?.src?.partId;
  if (side === 'src' && moving && moving !== pick.partId) {
    notify('warning', `The faces to move must all be on one part (${partById(moving)?.name}); Clear to start again with another part`);
    return;
  }
  if (side === 'tgt' && pick.partId === moving) {
    notify('warning', 'Target faces are on the other parts, not on the part that moves');
    return;
  }
  const free = pairs.findIndex((p) => !p[side]);
  if (free >= 0) pairs[free][side] = pick;
  else pairs.push({ [side]: pick, mode: s.settings.align.mode, offset: 0 });
  setState({ alignPairs: pairs, preview: null });
}

export function setAlignPair(i: number, patch: Partial<Pick<AlignPair, 'mode' | 'offset'>>) {
  setState((s) => ({ alignPairs: s.alignPairs.map((p, k) => (k === i ? { ...p, ...patch } : p)), preview: null }));
}

export function removeAlignPair(i: number) {
  setState((s) => ({ alignPairs: s.alignPairs.filter((_, k) => k !== i), preview: null }));
}

export function clearAlignPairs() {
  setState((s) => ({ alignPairs: [], preview: null, pickMode: s.pickSlot === 'alignSource' || s.pickSlot === 'alignTarget' ? null : s.pickMode }));
}

export function previewAlign() {
  const s = getState();
  const pairs = s.alignPairs.filter((p) => fresh(p.src) && fresh(p.tgt));
  if (!pairs.length) {
    notify('warning', s.alignPairs.length ? 'Pick a target face for each face to move (in the same order)' : 'Pick the faces to move, then the target faces in the same order');
    return;
  }
  const part = partById(pairs[0].src!.partId)!;
  if (part.locked) return notify('warning', `${part.name} is locked`);
  if (part.lockRotation) return notify('warning', `${part.name} has a locked orientation; use Align to part (move only) or unlock it`);
  const r = alignPlanesAuto(
    pairs.map((p) => ({ src: worldFace(p.src!)!, tgt: worldFace(p.tgt!)!, mode: p.mode, offset: p.offset })),
    s.settings.align.center,
  );
  const delta = new Matrix4().fromArray(r.matrix);
  const world = delta.clone().multiply(matrixOf(part.transform));
  const moved = worldMesh(part);
  const pos = moved.positions.slice();
  const e = delta.elements;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    pos[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    pos[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    pos[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  const unmatched = s.alignPairs.length - pairs.length;
  const misfit: number[] = [];
  const fit = r.residuals.map((q, i) => {
    const ok = q.angle < 0.05 && Math.abs(q.distance) < 0.005;
    if (!ok) misfit.push(i + 1);
    const mode = pairs[i].mode === 'auto' ? `auto: ${r.modes[i]}` : r.modes[i];
    return `Pair ${i + 1} (${mode}${pairs[i].offset ? `, gap ${pairs[i].offset} mm` : ''}): ${ok ? 'fits' : `off by ${q.angle.toFixed(2)}° and ${q.distance.toFixed(3)} mm`}, face centres ${q.centres.toFixed(2)} mm apart`;
  });
  if (misfit.length)
    notify('warning', `Pair${misfit.length > 1 ? 's' : ''} ${misfit.join(', ')} cannot be met with the others as set: try Auto (or the other of Mate / Flush) for ${misfit.length > 1 ? 'them' : 'it'}, or check the faces were picked in the same order`);
  const free = [r.freeRotation ? 'turning about the first face\'s normal' : '', r.freeTranslations ? `sliding in ${r.freeTranslations} direction${r.freeTranslations > 1 ? 's' : ''}` : ''].filter(Boolean);
  const settled = r.linedUpBy === 'centres' ? 'lined up by the face centres' : r.linedUpBy === 'outline' ? 'lined up by the shape of the faces' : 'left as it was (Centre the faces is off)';
  setPreview({
    tool: 'repair',
    label: `Align ${part.name} (${pairs.length} pair${pairs.length > 1 ? 's' : ''})`,
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: { positions: pos, indices: moved.indices }, color: part.color }],
    summary: [
      ...fit,
      ...(free.length ? [`The planes leave ${free.join(' and ')} free: ${settled}. A pair of faces at an angle to these fixes it exactly.`] : ['Fully placed by the planes']),
      ...(unmatched > 0 ? [`${unmatched} pair${unmatched > 1 ? 's are' : ' is'} not complete and left out`] : []),
    ],
    apply: () => {
      const p = new Vector3(), q = new Quaternion(), sc = new Vector3();
      world.decompose(p, q, sc);
      const cur = partById(part.id);
      if (!cur) return;
      commit('Align parts', getState().parts.map((x) =>
        x.id === part.id
          ? { ...x, transform: { position: [p.x, p.y, p.z] as Vec3, rotation: eulerDegFromQuaternion(q), scale: [sc.x, sc.y, sc.z] as Vec3 } }
          : x,
      ));
    },
  });
}

// ---------------------------------------------------------------- props tab

/** Make the props between the picked faces, add them (one undo step), and start picking the next start face. */
export async function addPropsNow() {
  await previewProps();
  if (!getState().preview) return;
  applyPreview();
  setState((st) => {
    const { propsA: _a, propsB: _b, ...rest } = st.facePicks;
    void _a;
    void _b;
    return { facePicks: rest, pickMode: 'face', pickSlot: 'propsA' };
  });
}

export async function previewProps() {
  const a = livePick('propsA');
  const b = livePick('propsB');
  if (!a || !b) return notify('warning', 'Pick the start face and the face (or shell) to prop against');
  const st = getState().settings.props;
  const { merge, ...params } = st;
  const towards = worldFace(b.pick)!.point;
  const plan = await runJob('Generating props', 'props', {
    source: worldMesh(a.part),
    tris: a.pick.tris,
    target: worldMesh(b.part),
    params,
    towards,
  });
  if (!plan) return;
  if (!plan.props.length) return notify('warning', `No props fit: ${plan.skipped} positions found no surface along the face normal`);
  const parts = a.part.id === b.part.id ? [a.part] : [a.part, b.part];
  setPreview({
    tool: 'repair',
    label: `${plan.props.length} props`,
    replaces: [],
    meshes: [{ name: 'Props', mesh: plan.mesh, color: '#ffd23f' }],
    summary: [
      `Props: ${plan.props.length} × ${st.shape ?? 'circle'} ${st.diameter} mm${plan.skipped ? ` (${plan.skipped} positions skipped)` : ''}`,
      ...(st.thinEnds ? [`Thin ends: ${st.tipDiameter} mm wide, ${st.tipLength} mm long`] : []),
      `Embedded ${st.embed} mm into each face`,
      merge ? `Apply merges props with ${parts.map((p) => p.name).join(' + ')} into one solid` : 'Apply adds the props as a new part',
    ],
    apply: async () => {
      if (!merge) {
        const np = partFromWorld(`Props (${a.part.name})`, plan.mesh, '#ffd23f');
        commit('Add props', [...getState().parts, np], { selection: [np.id] });
        return;
      }
      if (parts.some((p) => p.locked)) return notify('warning', 'Unlock the parts to merge props into them');
      const [base, ...rest] = parts.map(worldMesh);
      const r = await runJob('Merging props', 'boolean', { op: 'union', base, others: [...rest, plan.mesh] });
      if (!r) return;
      replaceParts('Add props (merged)', parts.map((p) => p.id), [{ name: parts.map((p) => p.name).join(' + '), mesh: r, color: a.part.color }]);
    },
  });
}

// ---------------------------------------------------------------- single-purpose cleanups

export async function previewCleanTriangles(what: 'duplicates' | 'degenerate' | 'walls') {
  const part = firstEditable();
  if (!part) return;
  const label = what === 'degenerate' ? 'Remove degenerate triangles' : what === 'walls' ? 'Remove doubled walls (join shells)' : 'Remove duplicate triangles';
  const r = await runJob(label, 'cleanTriangles', { mesh: part.mesh, what });
  if (!r) return;
  if (!r.removed)
    return notify(
      'info',
      what === 'degenerate'
        ? 'No degenerate triangles found'
        : what === 'walls'
          ? 'No doubled walls found'
          : r.walls
            ? `No duplicate copies found; ${r.walls} doubled wall${r.walls > 1 ? 's' : ''} (opposite-facing pairs) kept — use "Remove walls" to join those shells`
            : 'No duplicate triangles found',
    );
  const summary =
    what === 'degenerate'
      ? [`Triangles removed: ${r.removed.toLocaleString()}`]
      : what === 'walls'
        ? [
            `Doubled walls removed: ${(r.walls ?? 0).toLocaleString()} (both sides), ${(r.copies ?? 0).toLocaleString()} extra copies`,
            'The shells on either side are joined into one solid',
          ]
        : [
            `Duplicate copies removed: ${(r.copies ?? r.removed).toLocaleString()} (one of each kept)`,
            'Found by position, so copies with their own vertices count too',
            ...(r.walls ? [`${r.walls.toLocaleString()} doubled walls (opposite-facing pairs) kept: they separate two closed shells`] : []),
          ];
  setPreview({
    tool: 'repair',
    label,
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: worldMesh({ ...part, mesh: r.mesh }), color: part.color }],
    summary,
    apply: () => {
      replaceLocalMesh(label, part.id, r.mesh);
      invalidateAnalysis(part.id);
      analyzePart(part.id);
    },
  });
}

export async function previewFixNonManifold(fill = true) {
  const part = firstEditable();
  if (!part) return;
  const r = await runJob('Fixing non-manifold edges', 'fixNonManifold', { mesh: part.mesh, fill });
  if (!r) return;
  if (!r.edges) return notify('info', 'No non-manifold edges found');
  setPreview({
    tool: 'repair',
    label: 'Fix non-manifold edges',
    replaces: [part.id],
    meshes: [{ name: part.name, mesh: worldMesh({ ...part, mesh: r.mesh }), color: part.color }],
    summary: [
      `Non-manifold edges: ${r.edges.toLocaleString()}`,
      `Vertices split so touching surfaces separate cleanly: ${r.split.toLocaleString()}`,
      `Loose fins / internal walls removed: ${r.removed.toLocaleString()} triangles`,
      `Openings filled: ${r.filled}`,
    ],
    apply: () => {
      replaceLocalMesh('Fix non-manifold edges', part.id, r.mesh);
      invalidateAnalysis(part.id);
      analyzePart(part.id);
    },
  });
}
