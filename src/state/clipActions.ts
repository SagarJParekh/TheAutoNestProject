import { getState, notify, setState } from './store';
import { planeNormal } from './math';
import type { Vec3 } from '../geometry';

/** Start (or stop) picking a face for the section clip plane. */
export function togglePickClipPlane() {
  setState({ pickMode: getState().pickMode === 'clipPlane' ? null : 'clipPlane' });
}

/**
 * Put the section clip on the plane of the clicked face, at its angle: the
 * plane's normal is the face's outward normal and the side behind the face
 * (the material) is kept, so the view shows the section in that plane.
 */
export function clipAtFace(point: Vec3, normal: Vec3) {
  const l = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(l > 0)) return;
  const n = normal.map((v) => v / l) as Vec3;
  const r2 = (v: number) => Math.round(v * 1e6) / 1e6;
  const azimuth = r2((Math.atan2(n[1], n[0]) * 180) / Math.PI);
  const elevation = r2((Math.asin(Math.max(-1, Math.min(1, n[2]))) * 180) / Math.PI);
  // a hair behind the face, so the face itself is cut away and the section shows in its place
  const offset = r2(n[0] * point[0] + n[1] * point[1] + n[2] * point[2] - 0.01);
  const s = getState();
  setState({
    clip: { ...s.clip, angled: true, axis: 'free', azimuth, elevation, tiltA: 0, tiltB: 0, flip: false, offset },
    clipEnabled: true,
    pickMode: null,
  });
  notify('info', `Section clip on the picked face (azimuth ${azimuth.toFixed(1)}°, elevation ${elevation.toFixed(1)}°). Move it with Position; Flip side keeps the other side.`);
}

/**
 * Move the section clip plane(s) to a clicked point, keeping their direction:
 * each X / Y / Z plane that is on goes through the point, an angled plane is
 * slid along its normal to it.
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
      rows[a] = { ...rows[a], offset: r2(point[i]) };
      moved = true;
    }
  });
  if (moved) setState({ clip: { ...c, rows } });
}
