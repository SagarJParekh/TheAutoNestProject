import type { MeshData } from '../geometry';

type Edge = [number, number];

/**
 * Which side of a bridge an open edge goes to (or 'remove' when it is already
 * picked): the first edge and the edges joined to it make side A, the first
 * edge not joined to A starts side B, then each edge goes to the side it joins,
 * or else the nearer one.
 */
export function bridgeSideOf(mesh: MeshData, A: Edge[], B: Edge[], edge: Edge): 'A' | 'B' | 'remove' {
  const same = (e: Edge) => e[0] === edge[0] && e[1] === edge[1];
  if (A.some(same) || B.some(same)) return 'remove';
  const joined = (list: Edge[]) => list.some((e) => e[0] === edge[0] || e[0] === edge[1] || e[1] === edge[0] || e[1] === edge[1]);
  if (!A.length || (joined(A) && !joined(B))) return 'A';
  if (!B.length || joined(B)) return 'B';
  const P = mesh.positions;
  const mid = (e: Edge) => [0, 1, 2].map((k) => (P[e[0] * 3 + k] + P[e[1] * 3 + k]) / 2);
  const m = mid(edge);
  const gap = (list: Edge[]) => Math.min(...list.map((e) => Math.hypot(...mid(e).map((v, k) => v - m[k]))));
  return gap(A) <= gap(B) ? 'A' : 'B';
}
