import type { MeshData } from './mesh';

/**
 * How deep each closed group of triangles (a shell) sits inside the other
 * closed groups: 0 for an outer skin, 1 for a shell wholly inside one other
 * (a cavity, or a body lost inside the material), 2 for one inside that, …
 * Open groups get 0 and contain nothing.
 *
 * A group counts as inside another when its box is inside the other's box and
 * all of a few points on its surface are inside the other (ray parity).
 */
export function nestingDepth(mesh: MeshData, groupOfTri: ArrayLike<number>, groupCount: number, closed: ArrayLike<number>): Uint32Array {
  const depth = new Uint32Array(groupCount);
  const ids: number[] = [];
  for (let g = 0; g < groupCount; g++) if (closed[g]) ids.push(g);
  if (ids.length < 2) return depth;
  const p = mesh.positions, idx = mesh.indices;
  const nt = idx.length / 3;
  // triangles per group, and each group's box
  const count = new Uint32Array(groupCount + 1);
  for (let t = 0; t < nt; t++) count[groupOfTri[t] + 1]++;
  for (let g = 0; g < groupCount; g++) count[g + 1] += count[g];
  const at = count.slice(0, groupCount);
  const trisOf = new Uint32Array(nt);
  const lo = new Float64Array(groupCount * 3).fill(Infinity), hi = new Float64Array(groupCount * 3).fill(-Infinity);
  for (let t = 0; t < nt; t++) {
    const g = groupOfTri[t];
    trisOf[at[g]++] = t;
    for (let c = 0; c < 3; c++) {
      const v = idx[t * 3 + c] * 3;
      for (let k = 0; k < 3; k++) {
        if (p[v + k] < lo[g * 3 + k]) lo[g * 3 + k] = p[v + k];
        if (p[v + k] > hi[g * 3 + k]) hi[g * 3 + k] = p[v + k];
      }
    }
  }
  const boxIn = (b: number, a: number) => {
    for (let k = 0; k < 3; k++) {
      const eps = (hi[a * 3 + k] - lo[a * 3 + k]) * 1e-9;
      if (lo[b * 3 + k] < lo[a * 3 + k] - eps || hi[b * 3 + k] > hi[a * 3 + k] + eps) return false;
    }
    // the same box is not "inside" (two copies of one shell): the one with fewer triangles is, below
    return true;
  };

  // a grid over Y / Z of a container's triangles, built when it is first asked: rays run along +X
  const grids = new Map<number, { n: number; y0: number; z0: number; dy: number; dz: number; start: Uint32Array; list: Uint32Array }>();
  const gridOf = (a: number) => {
    let g = grids.get(a);
    if (g) return g;
    const from = count[a], to = count[a + 1];
    const n = Math.max(1, Math.min(256, Math.round(Math.sqrt((to - from) / 2))));
    const y0 = lo[a * 3 + 1], z0 = lo[a * 3 + 2];
    const dy = (hi[a * 3 + 1] - y0) / n || 1, dz = (hi[a * 3 + 2] - z0) / n || 1;
    const cell = (v: number, o: number, d: number) => Math.max(0, Math.min(n - 1, Math.floor((v - o) / d)));
    const span = (t: number) => {
      const a0 = idx[t * 3] * 3, b0 = idx[t * 3 + 1] * 3, c0 = idx[t * 3 + 2] * 3;
      return [
        cell(Math.min(p[a0 + 1], p[b0 + 1], p[c0 + 1]), y0, dy), cell(Math.max(p[a0 + 1], p[b0 + 1], p[c0 + 1]), y0, dy),
        cell(Math.min(p[a0 + 2], p[b0 + 2], p[c0 + 2]), z0, dz), cell(Math.max(p[a0 + 2], p[b0 + 2], p[c0 + 2]), z0, dz),
      ];
    };
    const start = new Uint32Array(n * n + 1);
    for (let i = from; i < to; i++) {
      const [ya, yb, za, zb] = span(trisOf[i]);
      for (let y = ya; y <= yb; y++) for (let z = za; z <= zb; z++) start[y * n + z + 1]++;
    }
    for (let i = 0; i < n * n; i++) start[i + 1] += start[i];
    const fill = start.slice(0, n * n);
    const list = new Uint32Array(start[n * n]);
    for (let i = from; i < to; i++) {
      const [ya, yb, za, zb] = span(trisOf[i]);
      for (let y = ya; y <= yb; y++) for (let z = za; z <= zb; z++) list[fill[y * n + z]++] = trisOf[i];
    }
    g = { n, y0, z0, dy, dz, start, list };
    grids.set(a, g);
    return g;
  };
  /** Whether the point is inside closed group `a`: the ray along +X crosses its surface an odd number of times. */
  const inside = (a: number, x: number, y: number, z: number) => {
    const g = gridOf(a);
    const cy = Math.floor((y - g.y0) / g.dy), cz = Math.floor((z - g.z0) / g.dz);
    if (cy < 0 || cz < 0 || cy >= g.n || cz >= g.n) return false;
    let hits = 0;
    const c = cy * g.n + cz;
    for (let i = g.start[c]; i < g.start[c + 1]; i++) {
      const t = g.list[i];
      const A = idx[t * 3] * 3, B = idx[t * 3 + 1] * 3, C = idx[t * 3 + 2] * 3;
      // the triangle seen along X: is (y, z) in it, and where does the ray meet it
      const ay = p[A + 1] - y, az = p[A + 2] - z, by = p[B + 1] - y, bz = p[B + 2] - z, cy2 = p[C + 1] - y, cz2 = p[C + 2] - z;
      const w0 = by * cz2 - bz * cy2, w1 = cy2 * az - cz2 * ay, w2 = ay * bz - az * by;
      if (!((w0 > 0 && w1 > 0 && w2 > 0) || (w0 < 0 && w1 < 0 && w2 < 0))) continue;
      const sum = w0 + w1 + w2;
      if ((w0 * p[A] + w1 * p[B] + w2 * p[C]) / sum > x) hits++;
    }
    return (hits & 1) === 1;
  };

  /**
   * A few points just under the surface of group `b`: on triangles spread over
   * it, a hair into its own inside, so a shell that lies against the wall of
   * its container from within still counts as inside.
   */
  const samples = (b: number): number[] => {
    const from = count[b], n = count[b + 1] - from;
    let vol = 0;
    for (let i = from; i < from + n; i++) {
      const t = trisOf[i];
      const A = idx[t * 3] * 3, B = idx[t * 3 + 1] * 3, C = idx[t * 3 + 2] * 3;
      vol += p[A] * (p[B + 1] * p[C + 2] - p[B + 2] * p[C + 1]) - p[A + 1] * (p[B] * p[C + 2] - p[B + 2] * p[C]) + p[A + 2] * (p[B] * p[C + 1] - p[B + 1] * p[C]);
    }
    const size = Math.hypot(hi[b * 3] - lo[b * 3], hi[b * 3 + 1] - lo[b * 3 + 1], hi[b * 3 + 2] - lo[b * 3 + 2]);
    const step = Math.max(size * 1e-5, 1e-7) * (vol < 0 ? 1 : -1);
    const out: number[] = [];
    const k = Math.min(7, n);
    for (let i = 0; i < k; i++) {
      const t = trisOf[from + Math.floor(((i + 0.5) * n) / k)];
      const A = idx[t * 3] * 3, B = idx[t * 3 + 1] * 3, C = idx[t * 3 + 2] * 3;
      const ux = p[B] - p[A], uy = p[B + 1] - p[A + 1], uz = p[B + 2] - p[A + 2];
      const vx = p[C] - p[A], vy = p[C + 1] - p[A + 1], vz = p[C + 2] - p[A + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (!(l > 0)) continue;
      // off the exact middle, so the ray does not run along an edge of a regular mesh
      out.push(
        0.5 * p[A] + 0.3 * p[B] + 0.2 * p[C] + (nx / l) * step,
        0.5 * p[A + 1] + 0.3 * p[B + 1] + 0.2 * p[C + 1] + (ny / l) * step,
        0.5 * p[A + 2] + 0.3 * p[B + 2] + 0.2 * p[C + 2] + (nz / l) * step,
      );
    }
    return out;
  };

  for (const b of ids) {
    let pts: number[] | null = null;
    for (const a of ids) {
      if (a === b || !boxIn(b, a)) continue;
      // equal boxes (copies of one shell): only the later one is "inside" the earlier
      if (boxIn(a, b) && a > b) continue;
      pts ??= samples(b);
      let all = pts.length > 0;
      for (let i = 0; all && i < pts.length; i += 3) all = inside(a, pts[i], pts[i + 1], pts[i + 2]);
      if (all) depth[b]++;
    }
  }
  return depth;
}
