import type { MeshData } from './types';

/**
 * Fast vertical (Z) ray queries against a closed mesh: triangles are bucketed
 * into an XY grid, so a query only tests the triangles above/below a point.
 * Used for gate placement, vent/runner routing and voxelization.
 */
export class ZColumnIndex {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  private readonly cell: number;
  private readonly nx: number;
  private readonly ny: number;
  private readonly cells: Uint32Array[];
  private readonly p: Float32Array;
  private readonly idx: Uint32Array;

  constructor(mesh: MeshData, targetPerCell = 8) {
    const p = mesh.positions, idx = mesh.indices;
    this.p = p;
    this.idx = idx;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] < minZ) minZ = p[i + 2];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
    this.minX = minX; this.minY = minY; this.maxX = maxX; this.maxY = maxY; this.minZ = minZ; this.maxZ = maxZ;
    const T = idx.length / 3;
    const w = Math.max(maxX - minX, 1e-6), h = Math.max(maxY - minY, 1e-6);
    const cellsWanted = Math.max(1, T / targetPerCell);
    this.cell = Math.max(Math.sqrt((w * h) / cellsWanted), 1e-3);
    this.nx = Math.min(1024, Math.ceil(w / this.cell) + 1);
    this.ny = Math.min(1024, Math.ceil(h / this.cell) + 1);
    const lists: number[][] = Array.from({ length: this.nx * this.ny }, () => []);
    for (let t = 0; t < T; t++) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let k = 0; k < 3; k++) {
        const v = idx[t * 3 + k] * 3;
        x0 = Math.min(x0, p[v]); x1 = Math.max(x1, p[v]);
        y0 = Math.min(y0, p[v + 1]); y1 = Math.max(y1, p[v + 1]);
      }
      const i0 = this.ix(x0), i1 = this.ix(x1), j0 = this.iy(y0), j1 = this.iy(y1);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) lists[j * this.nx + i].push(t);
    }
    this.cells = lists.map((l) => Uint32Array.from(l));
  }

  private ix(x: number) {
    return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.minX) / this.cell)));
  }
  private iy(y: number) {
    return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.minY) / this.cell)));
  }

  /** Sorted z values where the vertical line through (x, y) crosses the surface. */
  hitsZ(x: number, y: number): number[] {
    if (x < this.minX || x > this.maxX || y < this.minY || y > this.maxY) return [];
    const list = this.cells[this.iy(y) * this.nx + this.ix(x)];
    const p = this.p, idx = this.idx;
    const out: number[] = [];
    for (let n = 0; n < list.length; n++) {
      const t = list[n];
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      // 2D barycentric test in XY.
      const ax = p[a], ay = p[a + 1], bx = p[b], by = p[b + 1], cx = p[c], cy = p[c + 1];
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (d === 0) continue;
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
      const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      out.push(l1 * p[a + 2] + l2 * p[b + 2] + l3 * p[c + 2]);
    }
    out.sort((u, v) => u - v);
    // Drop near-duplicates (a ray through a shared edge hits both triangles).
    const res: number[] = [];
    for (const z of out) if (!res.length || z - res[res.length - 1] > 1e-6) res.push(z);
    return res;
  }

  /**
   * Lowest and highest crossing of the vertical line through (x, y), without
   * allocating: returns false when the line misses the mesh.
   */
  hitRange(x: number, y: number, out: Float64Array): boolean {
    if (x < this.minX || x > this.maxX || y < this.minY || y > this.maxY) return false;
    const list = this.cells[this.iy(y) * this.nx + this.ix(x)];
    const p = this.p, idx = this.idx;
    let lo = Infinity, hi = -Infinity;
    for (let n = 0; n < list.length; n++) {
      const t = list[n];
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      const ax = p[a], ay = p[a + 1], bx = p[b], by = p[b + 1], cx = p[c], cy = p[c + 1];
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (d === 0) continue;
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
      if (l1 < 0 || l1 > 1) continue;
      const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
      const l3 = 1 - l1 - l2;
      if (l2 < 0 || l3 < 0) continue;
      const z = l1 * p[a + 2] + l2 * p[b + 2] + l3 * p[c + 2];
      if (z < lo) lo = z;
      if (z > hi) hi = z;
    }
    if (lo > hi) return false;
    out[0] = lo;
    out[1] = hi;
    return true;
  }

  /** Point-in-solid test by ray parity (slightly jittered to avoid edges). */
  inside(x: number, y: number, z: number): boolean {
    const hits = this.hitsZ(x + 1.234e-5, y + 2.345e-5);
    let n = 0;
    for (const h of hits) if (h > z) n++;
    return n % 2 === 1;
  }

  /** True when a vertical rod of radius r going down from (x, y, z) to z = 0 would hit the solid. */
  rodBlocked(x: number, y: number, z: number, r: number, tol = 0.05): boolean {
    const samples: [number, number][] = [[0, 0]];
    for (let k = 0; k < 8; k++) samples.push([Math.cos((k * Math.PI) / 4) * r, Math.sin((k * Math.PI) / 4) * r]);
    for (const [dx, dy] of samples) {
      for (const h of this.hitsZ(x + dx + 1.234e-5, y + dy + 2.345e-5)) {
        if (h > 0.01 && h < z - tol) return true;
      }
    }
    return false;
  }
}
