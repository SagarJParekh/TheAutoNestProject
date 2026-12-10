import { Vector3 } from 'three';
import { getState, notify, setState } from './store';
import { approxSceneBounds, planeNormal, snapTo } from './math';
import { viewerApi } from '../viewer/api';
import type { Vec3 } from '../geometry';
import type { DirRow, PlaneSettings } from './types';

type Target = 'clip' | 'cut';
const OFF_ROW: DirRow = { on: false, offset: 0, flip: false };

const planeOf = (t: Target): PlaneSettings => (t === 'cut' ? getState().cutPlane : getState().clip);
function setPlane(t: Target, p: PlaneSettings) {
  if (t === 'cut') setState({ cutPlane: p, preview: null });
  else setState({ clip: p, clipEnabled: true });
}

/** Start (or stop) indicating a face for the IF plane of the section clip or of the cut. */
export function togglePickClipPlane(target: Target = 'clip') {
  const s = getState();
  const stop = s.pickMode === 'clipPlane' && (s.planePickTarget ?? 'clip') === target;
  setState({ pickMode: stop ? null : 'clipPlane', planePickTarget: target });
}

/**
 * IF: put the 4th plane on the clicked face, at its angle. The plane's normal
 * is the face's outward normal and the side behind the face (the material) is
 * kept, so the view shows the section in that plane.
 */
export function clipAtFace(point: Vec3, normal: Vec3) {
  const l = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(l > 0)) return;
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const n = normal.map((v) => r6(v / l)) as Vec3;
  const target = getState().planePickTarget ?? 'clip';
  const p = planeOf(target);
  // a hair behind the face, so the face itself is cut away and the section shows in its place
  const offset = r6(n[0] * point[0] + n[1] * point[1] + n[2] * point[2] - 0.01);
  setPlane(target, { ...p, angled: false, face: { ...(p.face ?? OFF_ROW), on: true, flip: false, normal: n, offset } });
  setState({ pickMode: null });
  notify('info', 'IF plane on the indicated face. Move it with its slider; the side button keeps the other side.');
}

/**
 * VP: put the 5th plane parallel to the screen as the view is now. A plane
 * that was already set turns about the point where it crossed the middle of
 * the parts, so it stays in the parts when the view has been turned; a new
 * one goes through the middle of the parts.
 */
export function setViewPlane(target: Target, parts = getState().parts) {
  const cam = viewerApi.current?.viewer?.camera;
  if (!cam) return;
  // towards the viewer: the side away from the eye is kept, so the section faces the screen
  const d = cam.getWorldDirection(new Vector3()).negate();
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const n: Vec3 = [r6(d.x), r6(d.y), r6(d.z)];
  const p = planeOf(target);
  const old = p.view ?? OFF_ROW;
  const b = approxSceneBounds(parts.length ? parts : getState().parts);
  const c = b.isEmpty() ? new Vector3() : b.getCenter(new Vector3());
  const pivot = c.clone();
  if (old.normal) {
    const on = new Vector3(...old.normal);
    pivot.addScaledVector(on, old.offset - c.dot(on));
    // a plane that had left the parts starts again from their middle
    if (!b.isEmpty() && !b.containsPoint(pivot)) pivot.copy(c);
  }
  const offset = snapTo(Math.round(pivot.dot(d) * 100) / 100, old.snap);
  setPlane(target, { ...p, angled: false, view: { ...old, on: true, flip: false, normal: n, offset } });
}

/**
 * Move the section clip plane(s) to a clicked point, keeping their direction:
 * each plane that is on goes through the point (in steps of its snap
 * distance), an angled plane is slid along its normal to it.
 */
export function moveClipTo(point: Vec3) {
  const c = getState().clip;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  if (c.angled || !c.rows) {
    const n = planeNormal({ ...c, flip: false });
    setState({ clip: { ...c, offset: r2(n[0] * point[0] + n[1] * point[1] + n[2] * point[2]) } });
    return;
  }
  const rows = { ...c.rows };
  let moved = false;
  (['x', 'y', 'z'] as const).forEach((a, i) => {
    if (rows[a].on) {
      rows[a] = { ...rows[a], offset: snapTo(r2(point[i]), rows[a].snap) };
      moved = true;
    }
  });
  const dir = (d?: DirRow) => {
    if (!d?.on || !d.normal) return d;
    moved = true;
    return { ...d, offset: snapTo(r2(d.normal[0] * point[0] + d.normal[1] * point[1] + d.normal[2] * point[2]), d.snap) };
  };
  const face = dir(c.face), view = dir(c.view);
  if (moved) setState({ clip: { ...c, rows, ...(face ? { face } : {}), ...(view ? { view } : {}) } });
}

/**
 * Arrow keys: move a plane of the section clip (or of the cut, in the Cut tab)
 * one step along its normal: its snap distance, or 1 mm without one, times
 * `factor`. With several planes on, the one last used in the panel moves.
 * Returns false when there is no plane to move.
 */
export function nudgePlane(dir: 1 | -1, factor = 1): boolean {
  const s = getState();
  const target: Target | null = s.tool === 'cut' ? 'cut' : s.clipEnabled || s.tool === 'clip' ? 'clip' : null;
  if (!target || !s.parts.length) return false;
  const p = planeOf(target);
  const b = approxSceneBounds(s.parts);
  // never past the parts (plus a little), like the sliders
  const within = (n: Vec3, v: number, old: number) => {
    if (b.isEmpty()) return v;
    let lo = Infinity, hi = -Infinity;
    for (const x of [b.min.x, b.max.x])
      for (const y of [b.min.y, b.max.y])
        for (const z of [b.min.z, b.max.z]) {
          const d = x * n[0] + y * n[1] + z * n[2];
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
        }
    const pad = (hi - lo) * 0.02 + 0.01;
    return v < lo - pad || v > hi + pad ? old : v;
  };
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const moved = (row: { offset: number; snap?: number }, n: Vec3) => {
    const snap = row.snap && row.snap > 0 ? row.snap : 0;
    return within(n, snapTo(r3(row.offset + dir * (snap || 1) * factor), snap), row.offset);
  };
  if (p.angled || !p.rows) {
    setPlane(target, { ...p, offset: moved(p, planeNormal({ ...p, flip: false })) });
    return true;
  }
  const axes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const;
  const on = [
    ...(['x', 'y', 'z'] as const).filter((a) => p.rows![a].on),
    ...(p.face?.on && p.face.normal ? (['face'] as const) : []),
    ...(p.view?.on && p.view.normal ? (['view'] as const) : []),
  ];
  const k = on.find((a) => a === s.planeFocus) ?? on[0];
  if (!k) return false;
  if (k === 'face' || k === 'view') {
    const row = p[k]!;
    setPlane(target, { ...p, [k]: { ...row, offset: moved(row, row.normal!) } });
  } else {
    const row = p.rows[k];
    setPlane(target, { ...p, rows: { ...p.rows, [k]: { ...row, offset: moved(row, [...axes[k]] as Vec3) } } });
  }
  if (s.planeFocus !== k) setState({ planeFocus: k });
  return true;
}
