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

/** VP: put the 5th plane parallel to the screen as the view is now, through the middle of the parts (or where it was). */
export function setViewPlane(target: Target, parts = getState().parts, keepOffset = false) {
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
  const offset = keepOffset && old.normal ? old.offset : snapTo(Math.round(c.dot(d) * 100) / 100, old.snap);
  setPlane(target, { ...p, angled: false, view: { ...old, on: true, normal: n, offset } });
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
