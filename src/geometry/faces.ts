import type { MeshData } from './types';

/**
 * Flat-face detection for "lay flat" (like PrusaSlicer's "Place on face").
 *
 * Triangles are grouped into regions: connected triangles that lie on the same
 * plane as the region's first triangle (normal within `angleDeg`, distance
 * within `distTol`). A lay-flat "face" is then every region on one plane —
 * including disconnected ones, such as the soles of two feet — and it is a
 * valid base only if no part of the model sticks out below that plane.
 */

export interface FaceRegions {
  /** Region id for every triangle. */
  labels: Int32Array;
  /** Per region: unit normal (area-weighted), plane offset d (n·x = d) and area. */
  normals: Float64Array;
  offsets: Float64Array;
  areas: Float64Array;
  count: number;
  /** Mesh size, used for tolerances. */
  diagonal: number;
}

export interface FlatFace {
  normal: [number, number, number];
  offset: number;
  /** Triangle indices on the plane (all regions on it). */
  triangles: number[];
  area: number;
  /** True when the whole model lies on one side of the plane, so the face really touches the plate. */
  supporting: boolean;
}

function triNormal(p: Float32Array, idx: Uint32Array, t: number, out: number[]): number {
  const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len === 0) { out[0] = out[1] = out[2] = 0; return 0; }
  out[0] = nx / len; out[1] = ny / len; out[2] = nz / len;
  return len / 2;
}

function diagonalOf(p: Float32Array): number {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k];
      if (p[i + k] > max[k]) max[k] = p[i + k];
    }
  }
  return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
}

export function findFaceRegions(mesh: MeshData, angleDeg = 1, relTol = 2e-4): FaceRegions {
  const { positions: p, indices: idx } = mesh;
  const T = idx.length / 3;
  const diagonal = diagonalOf(p);
  const distTol = relTol * diagonal;
  const cosTol = Math.cos((angleDeg * Math.PI) / 180);

  // Edge -> triangles adjacency (by vertex index; the mesh is welded).
  const edgeMap = new Map<number, number[]>();
  const V = p.length / 3;
  const key = (a: number, b: number) => (a < b ? a * V + b : b * V + a);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      const kk = key(idx[t * 3 + k], idx[t * 3 + ((k + 1) % 3)]);
      const list = edgeMap.get(kk);
      if (list) list.push(t); else edgeMap.set(kk, [t]);
    }
  }

  const tn = new Float64Array(T * 3);
  const ta = new Float64Array(T);
  const n = [0, 0, 0];
  for (let t = 0; t < T; t++) {
    ta[t] = triNormal(p, idx, t, n);
    tn[t * 3] = n[0]; tn[t * 3 + 1] = n[1]; tn[t * 3 + 2] = n[2];
  }

  const labels = new Int32Array(T).fill(-1);
  const normals: number[] = [], offsets: number[] = [], areas: number[] = [];
  const stack: number[] = [];
  let count = 0;
  for (let seed = 0; seed < T; seed++) {
    if (labels[seed] !== -1) continue;
    const sx = tn[seed * 3], sy = tn[seed * 3 + 1], sz = tn[seed * 3 + 2];
    const v0 = idx[seed * 3] * 3;
    const sd = sx * p[v0] + sy * p[v0 + 1] + sz * p[v0 + 2];
    let ax = 0, ay = 0, az = 0, area = 0;
    labels[seed] = count;
    stack.push(seed);
    while (stack.length) {
      const t = stack.pop()!;
      ax += tn[t * 3] * ta[t]; ay += tn[t * 3 + 1] * ta[t]; az += tn[t * 3 + 2] * ta[t];
      area += ta[t];
      for (let k = 0; k < 3; k++) {
        const nbrs = edgeMap.get(key(idx[t * 3 + k], idx[t * 3 + ((k + 1) % 3)]))!;
        for (const u of nbrs) {
          if (labels[u] !== -1) continue;
          if (ta[u] === 0) continue;
          if (tn[u * 3] * sx + tn[u * 3 + 1] * sy + tn[u * 3 + 2] * sz < cosTol) continue;
          let onPlane = true;
          for (let j = 0; j < 3; j++) {
            const v = idx[u * 3 + j] * 3;
            if (Math.abs(sx * p[v] + sy * p[v + 1] + sz * p[v + 2] - sd) > distTol) { onPlane = false; break; }
          }
          if (!onPlane) continue;
          labels[u] = count;
          stack.push(u);
        }
      }
    }
    const len = Math.hypot(ax, ay, az) || 1;
    normals.push(ax / len, ay / len, az / len);
    offsets.push(((ax / len) * p[v0] + (ay / len) * p[v0 + 1] + (az / len) * p[v0 + 2]));
    areas.push(area);
    count++;
  }
  return {
    labels,
    normals: Float64Array.from(normals),
    offsets: Float64Array.from(offsets),
    areas: Float64Array.from(areas),
    count,
    diagonal,
  };
}

/**
 * The flat face under triangle `tri`: its region plus every other region on the
 * same plane, and whether the model rests on that plane (no vertex beyond it).
 */
export function flatFaceAt(mesh: MeshData, regions: FaceRegions, tri: number, angleDeg = 1, relTol = 2e-4): FlatFace {
  const r = regions.labels[tri];
  const nx = regions.normals[r * 3], ny = regions.normals[r * 3 + 1], nz = regions.normals[r * 3 + 2];
  const d = regions.offsets[r];
  const cosTol = Math.cos((angleDeg * Math.PI) / 180);
  const distTol = relTol * regions.diagonal;

  const same = new Uint8Array(regions.count);
  let area = 0;
  for (let q = 0; q < regions.count; q++) {
    const dot = regions.normals[q * 3] * nx + regions.normals[q * 3 + 1] * ny + regions.normals[q * 3 + 2] * nz;
    if (dot >= cosTol && Math.abs(regions.offsets[q] - d) <= distTol * 4) {
      same[q] = 1;
      area += regions.areas[q];
    }
  }
  const triangles: number[] = [];
  for (let t = 0; t < regions.labels.length; t++) if (same[regions.labels[t]]) triangles.push(t);

  // Supporting plane: every vertex has n·v <= d (+ tolerance).
  const p = mesh.positions;
  let max = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const s = nx * p[i] + ny * p[i + 1] + nz * p[i + 2];
    if (s > max) max = s;
  }
  return { normal: [nx, ny, nz], offset: d, triangles, area, supporting: max <= d + distTol * 4 };
}
