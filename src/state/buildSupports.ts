/**
 * Supports in Build generation (SLA / DLP / DMLS): parts switched to
 * "supported" get supports under every placed copy, made for the exact
 * orientation of that copy, so they always stand straight up from the
 * platform. Whenever a copy turns (nesting, hand edits) or the support
 * settings change, the supports are made again in the background; results
 * are cached per part, orientation and settings.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import { applyMatrix, SUPPORT_PRESETS, type MeshData, type SupportParams, type Vec3 } from '../geometry';
import { getState, setState, useStore } from './store';
import { printerById, spotSizeOf } from './printers';
import { pool, CancelledError } from '../workers/client';
import type { BuildGenState, BuildPart, BuildPlacement } from './types';

export interface SupportEntry {
  /** supports, in the frame where the turned part is lifted to the support lift (z = 0 is the platform) */
  mesh: MeshData;
  /** the raft under them (same frame) */
  raft: MeshData;
  /** how far the turned, centred part was moved up in that frame */
  dz: number;
  count: number;
  volume: number;
  /** block supports: area of the zero-thickness walls, mm² */
  area: number;
  /** where each support touches the part (x, y, z), same frame as the mesh */
  contacts: Float32Array;
  /** for each touch point: index of the support added by hand it is, −1 for generated ones */
  manual: Int32Array;
}

const meshIds = new WeakMap<MeshData, number>();
let nextMeshId = 1;
const meshId = (m: MeshData) => {
  let id = meshIds.get(m);
  if (!id) meshIds.set(m, (id = nextMeshId++));
  return id;
};

const cache = new Map<string, SupportEntry>();
const failed = new Set<string>();

/** The support settings with the technology of the current printer (null on powder printers). */
export function supportParams(g: BuildGenState = getState().buildGen): SupportParams | null {
  const tech = printerById(g.printerId).tech;
  if (tech === 'powder') return null;
  const { skip: _skip, ...st } = getState().settings.supports as SupportParams & { skip: unknown; kind?: unknown; pillar?: unknown };
  void _skip;
  // settings from older sessions lack the newer variables (the standard values fill them in), or carry the old small-pillar choice (dropped)
  delete st.kind;
  delete st.pillar;
  const out = { ...SUPPORT_PRESETS[tech], ...st, tech };
  // block supports: walls one laser spot (or pixel) thick, from the printer unless set by hand
  if (!(out.spot > 0)) out.spot = spotSizeOf(printerById(g.printerId));
  return out;
}

const qKey = (q: readonly number[]) => q.map((v) => Math.round(v * 1e4)).join(',');
const keyOf = (p: BuildPart, q: readonly number[], params: SupportParams) =>
  `${p.id}|${meshId(p.mesh)}|${qKey(q)}|${JSON.stringify(params)}|${p.supportEdits ? JSON.stringify(p.supportEdits) : ''}`;

/** A point of the part's own frame turned into a copy's orientation (and back with `inverse`). */
export function turnPoint(v: readonly number[], q: readonly number[], inverse = false): Vec3 {
  const qq = new Quaternion(q[0], q[1], q[2], q[3]);
  if (inverse) qq.invert();
  const r = new Vector3(v[0], v[1], v[2]).applyQuaternion(qq);
  return [r.x, r.y, r.z];
}

/** How far a copy of this part is lifted off the platform for its supports. */
export function supportLift(p: BuildPart, g: BuildGenState = getState().buildGen): number {
  const params = p.supportsOn ? supportParams(g) : null;
  return params ? Math.max(0, params.lift) : 0;
}

const lowest = new Map<string, number>();
/** Lowest point of the part turned into this orientation (before it is moved anywhere). */
function turnedMinZ(p: BuildPart, q: readonly number[]): number {
  const k = `${meshId(p.mesh)}|${qKey(q)}`;
  let z = lowest.get(k);
  if (z === undefined) {
    const m = new Matrix4().makeRotationFromQuaternion(new Quaternion(q[0], q[1], q[2], q[3])).elements;
    const pos = p.mesh.positions;
    z = Infinity;
    for (let i = 0; i < pos.length; i += 3) z = Math.min(z, m[2] * pos[i] + m[6] * pos[i + 1] + m[10] * pos[i + 2]);
    if (lowest.size > 2000) lowest.clear();
    lowest.set(k, z);
  }
  return z;
}

/**
 * How high a copy on supports stands above the platform: the support lift, plus
 * however far the copy was moved up by hand (its placement keeps the height
 * without the lift), so its supports always reach down to the platform.
 */
export function copyLift(p: BuildPart, pl: Pick<BuildPlacement, 'position' | 'quaternion'>, g: BuildGenState = getState().buildGen): number {
  const base = supportLift(p, g);
  if (!p.supportsOn) return base;
  const extra = pl.position[2] - (g.zOffset - turnedMinZ(p, pl.quaternion));
  return Math.max(0, Math.round((base + extra) * 100) / 100);
}

/** The support settings for one copy: its own lift (see copyLift). */
function copyParams(p: BuildPart, pl: Pick<BuildPlacement, 'position' | 'quaternion'>, params: SupportParams, g: BuildGenState): SupportParams {
  const lift = copyLift(p, pl, g);
  return lift === params.lift ? params : { ...params, lift };
}

/** The supports of a copy (in its orientation and at its height), once made. */
export function supportFor(p: BuildPart, pl: Pick<BuildPlacement, 'position' | 'quaternion'>, g: BuildGenState = getState().buildGen): SupportEntry | undefined {
  const params = p.supportsOn ? supportParams(g) : null;
  return params ? cache.get(keyOf(p, pl.quaternion, copyParams(p, pl, params, g))) : undefined;
}

/** Totals over the copies of the active build that have supports. */
export function supportTotals(g: BuildGenState): { copies: number; ready: number; count: number; volume: number; area: number } {
  const b = g.builds[g.active];
  const byId = new Map(g.parts.map((p) => [p.id, p]));
  let copies = 0, ready = 0, count = 0, volume = 0, area = 0;
  for (const pl of b?.placements ?? []) {
    const p = byId.get(pl.partId);
    if (!p?.supportsOn) continue;
    copies++;
    const e = supportFor(p, pl, g);
    if (e) (ready++, (count += e.count), (volume += e.volume), (area += e.area ?? 0));
  }
  return { copies, ready, count, volume, area };
}

let running = false;
let again = false;

/** Make the supports that are missing for the placed copies (one at a time, in a worker). */
export async function updateSupports() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      const g = getState().buildGen;
      const params = supportParams(g);
      if (!params) break;
      const byId = new Map(g.parts.map((p) => [p.id, p]));
      const todo = new Map<string, { part: BuildPart; q: [number, number, number, number]; params: SupportParams }>();
      for (const b of g.builds)
        for (const pl of b.placements) {
          const p = byId.get(pl.partId);
          if (!p?.supportsOn) continue;
          const cp = copyParams(p, pl, params, g);
          const k = keyOf(p, pl.quaternion, cp);
          if (!cache.has(k) && !failed.has(k)) todo.set(k, { part: p, q: pl.quaternion, params: cp });
        }
      if (!todo.size) break;
      setState({ supportPending: todo.size });
      for (const [k, { part, q, params }] of todo) {
        // stop early when the builds changed again meanwhile (the new orientations are done next)
        if (again) break;
        const turned = applyMatrix(part.mesh, new Matrix4().makeRotationFromQuaternion(new Quaternion(...q)).elements);
        try {
          const ed = part.supportEdits;
          const edits = ed && {
            add: ed.add.map((v) => turnPoint(v, q)),
            remove: ed.remove.map(([x, y, z, r]) => [...turnPoint([x, y, z], q), r] as [number, number, number, number]),
          };
          const skip = (ed?.skip ?? []).map((v) => turnPoint(v, q));
          const r = await pool.run('supports', { mesh: turned, params, skip, edits }).promise;
          cache.set(k, { mesh: r.supports, raft: r.raft, dz: r.dz, count: r.count, volume: r.supportVolume, area: r.supportArea ?? 0, contacts: r.contacts, manual: r.manual });
        } catch (e) {
          if (e instanceof CancelledError) {
            // nothing cancels supports on purpose: the job shared a worker with one that was cancelled (the worker
            // is replaced and all its jobs dropped), so make it again rather than leave these supports out
            again = true;
            break;
          }
          failed.add(k);
          console.warn('Supports failed', (e as Error).message);
        }
        setState((s) => ({ supportTick: s.supportTick + 1, supportPending: Math.max(0, s.supportPending - 1) }));
      }
      // keep the cache from growing without end: drop what no copy uses any more
      if (cache.size > 400) {
        const used = new Set<string>();
        const g2 = getState().buildGen, p2 = supportParams(g2);
        if (p2) for (const b of g2.builds) for (const pl of b.placements) { const p = g2.parts.find((x) => x.id === pl.partId); if (p) used.add(keyOf(p, pl.quaternion, copyParams(p, pl, p2, g2))); }
        for (const k of [...cache.keys()]) if (!used.has(k)) cache.delete(k);
      }
    } while (again);
  } finally {
    running = false;
    setState({ supportPending: 0 });
  }
}

// follow every change of the builds or the support settings
let timer: ReturnType<typeof setTimeout> | null = null;
useStore.subscribe((s, prev) => {
  if (s.buildGen === prev.buildGen && s.settings.supports === prev.settings.supports) return;
  if (!s.buildGen.parts.some((p) => p.supportsOn)) return;
  if (running) again = true;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void updateSupports(), 200);
});
