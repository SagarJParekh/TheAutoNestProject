/**
 * "Watertight" as the user sees it. With the Repair option "Ignore
 * non-manifold edges" on, a closed, consistently oriented mesh whose only
 * problem is non-manifold edges counts as watertight.
 */
import type { MeshData } from '../geometry';
import { getState } from './store';
import { meshEntry } from './meshCache';

export const ignoringNonManifold = (): boolean => !!getState().settings.repair.ignoreNonManifold;

/** From counted problems (an analysis report or a repair summary). */
export function countsWatertight(
  c: { watertight: boolean; openEdges: number; flippedTriangles: number; triangles: number },
  ignore = ignoringNonManifold(),
): boolean {
  return c.watertight || (ignore && c.openEdges === 0 && c.flippedTriangles === 0 && c.triangles > 0);
}

/** Of a Mesh prep mesh; undefined while it is still being checked. */
export function meshWatertight(mesh: MeshData, ignore = ignoringNonManifold()): boolean | undefined {
  const e = meshEntry(mesh);
  if (e.watertight === undefined) return undefined;
  return e.watertight || (ignore && !!e.nmOnly);
}

/** Of a build part; undefined while it is still being checked. */
export function buildPartWatertight(p: { watertight?: boolean; nmOnly?: boolean }, ignore = ignoringNonManifold()): boolean | undefined {
  if (p.watertight === undefined) return undefined;
  return p.watertight || (ignore && !!p.nmOnly);
}
