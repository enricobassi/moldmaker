import type { MeshData } from './types';
import { ZColumnIndex } from './raycast';
import { findFaceRegions } from './faces';

/**
 * Parting plane search: find the pull direction d and the plane height h
 * (plane d·p = h) that leave the fewest undercuts for a two-part mold.
 * Half A (d·p > h) is pulled along +d, half B along -d.
 *
 * A surface point is an undercut when the ray from it along its half's pull
 * direction hits the model again. Silicone stretches, so an undercut that the
 * silicone can escape by moving sideways no more than `tolerance` mm costs
 * nothing, one that needs up to 2× tolerance costs half.
 *
 * Every triangle gets two costs: if it ends up above the plane (wUp, blocked
 * along +d) and if it ends up below (wDown, blocked along -d). For a given d,
 * sorting the triangles along d and summing gives the cost of every plane
 * height in one pass.
 */

export type Vec3 = [number, number, number];

export interface PartingOptions {
  /** Undercut depth the silicone can stretch over, mm. */
  tolerance?: number;
  /** Number of directions in the coarse search (on a hemisphere). */
  directions?: number;
  /** Triangles sampled per direction in the search. */
  maxQueries?: number;
  /** Number of candidates returned. */
  top?: number;
}

export interface PartingCandidate {
  /** Pull direction of half A (unit vector, frame of the input mesh). */
  dir: Vec3;
  /** Plane: dir · p = height. */
  height: number;
  /** Plane height above the model's lowest point along dir. */
  partingHeight: number;
  /** In-plane direction that should point up when casting (where the pour channel starts). */
  castUp: Vec3;
  /** Undercut area left (mm², weighted by depth) and its share of the surface. */
  undercutArea: number;
  undercutPct: number;
  /** Model size along dir (mold depth of both halves together). */
  depth: number;
  score: number;
  /** Triangles of the input mesh that are undercuts for this split. */
  undercutTriangles: Uint32Array;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Hemisphere representative (d and -d give the same split). */
const canon = (d: Vec3): Vec3 => {
  const n = norm(d);
  const s = n[2] > 1e-9 || (Math.abs(n[2]) <= 1e-9 && (n[1] > 1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] >= 0))) ? 1 : -1;
  return [n[0] * s, n[1] * s, n[2] * s];
};
const angleBetween = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, Math.abs(dot(norm(a), norm(b)))));

function basis(d: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(helper, d));
  return [u, cross(d, u)];
}

/** Per-triangle geometry that does not depend on the direction. */
interface Prepared {
  mesh: MeshData;
  centroid: Float64Array;
  normal: Float64Array;
  area: Float64Array;
  totalArea: number;
  diag: number;
}

function prepare(mesh: MeshData): Prepared {
  const { positions: p, indices: idx } = mesh;
  const T = idx.length / 3;
  const centroid = new Float64Array(T * 3), normal = new Float64Array(T * 3), area = new Float64Array(T);
  let total = 0;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[i + k]);
      max[k] = Math.max(max[k], p[i + k]);
    }
  }
  for (let t = 0; t < T; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    area[t] = len / 2;
    total += len / 2;
    if (len > 0) {
      normal[t * 3] = nx / len;
      normal[t * 3 + 1] = ny / len;
      normal[t * 3 + 2] = nz / len;
    }
    for (let k = 0; k < 3; k++) centroid[t * 3 + k] = (p[a + k] + p[b + k] + p[c + k]) / 3;
  }
  return { mesh, centroid, normal, area, totalArea: total, diag: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) };
}

interface DirData {
  /** Centroid height along d, per queried triangle. */
  z: Float64Array;
  wUp: Float64Array;
  wDown: Float64Array;
  /** Normal component along d (to recognise flat faces). */
  nd: Float64Array;
  area: Float64Array;
  /** Triangle ids that were queried. */
  tris: Uint32Array;
  zMin: number;
  zMax: number;
}

/**
 * Undercut costs of the given triangles for direction d. With `probe`, a
 * blocked triangle is tested again at sideways offsets (tolerance, 2×) to see
 * whether the silicone can stretch out of it.
 */
/** none: blocked or not; quick: stretch test at the tolerance; full: also at 2× tolerance (half cost). */
type Probe = 'none' | 'quick' | 'full';

/**
 * With `sideAt` (a plane height along d), each triangle is only tested in the
 * pull direction of its own half (the other weight is 0): half the work, for
 * a split whose height is already known.
 */
function evaluate(pre: Prepared, d: Vec3, tris: Uint32Array, tolerance: number, probe: Probe, sideAt?: number): DirData {
  const [u, v] = basis(d);
  const p = pre.mesh.positions;
  const rot = new Float32Array(p.length);
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    rot[i] = x * u[0] + y * u[1] + z * u[2];
    rot[i + 1] = x * v[0] + y * v[1] + z * v[2];
    const zz = x * d[0] + y * d[1] + z * d[2];
    rot[i + 2] = zz;
    if (zz < zMin) zMin = zz;
    if (zz > zMax) zMax = zz;
  }
  const index = new ZColumnIndex({ positions: rot, indices: pre.mesh.indices });
  const n = tris.length;
  const z = new Float64Array(n), wUp = new Float64Array(n), wDown = new Float64Array(n), nd = new Float64Array(n), area = new Float64Array(n);
  const delta = Math.max(0.02, 1e-4 * pre.diag);
  const j1 = 1.234e-5, j2 = 2.345e-5;
  const ring: [number, number][] = [];
  for (let k = 0; k < 8; k++) ring.push([Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)]);

  const range = new Float64Array(2);
  const blocked = (x: number, y: number, qz: number, up: boolean) => {
    if (!index.hitRange(x + j1, y + j2, range)) return false;
    return up ? range[1] > qz : range[0] < qz;
  };
  const levels: (readonly [number, number])[] = probe === 'full' ? [[tolerance, 0], [2 * tolerance, 0.5]] : [[tolerance, 0]];
  const weight = (qx: number, qy: number, qz: number, up: boolean): number => {
    if (!blocked(qx, qy, qz, up)) return 0;
    if (probe === 'none') return 1;
    for (const [r, w] of levels) {
      for (const [cx, cy] of ring) if (!blocked(qx + cx * r, qy + cy * r, qz, up)) return w;
    }
    return 1;
  };

  for (let i = 0; i < n; i++) {
    const t = tris[i];
    const cx = pre.centroid[t * 3], cy = pre.centroid[t * 3 + 1], cz = pre.centroid[t * 3 + 2];
    const nx = pre.normal[t * 3], ny = pre.normal[t * 3 + 1], nz = pre.normal[t * 3 + 2];
    // Query from just outside the surface so the triangle does not block itself.
    const px = cx + nx * delta, py = cy + ny * delta, pz = cz + nz * delta;
    const qx = px * u[0] + py * u[1] + pz * u[2];
    const qy = px * v[0] + py * v[1] + pz * v[2];
    const qz = px * d[0] + py * d[1] + pz * d[2];
    z[i] = cx * d[0] + cy * d[1] + cz * d[2];
    nd[i] = nx * d[0] + ny * d[1] + nz * d[2];
    area[i] = pre.area[t];
    if (sideAt === undefined) {
      wUp[i] = weight(qx, qy, qz, true);
      wDown[i] = weight(qx, qy, qz, false);
    } else if (z[i] > sideAt) wUp[i] = weight(qx, qy, qz, true);
    else wDown[i] = weight(qx, qy, qz, false);
  }
  return { z, wUp, wDown, nd, area, tris, zMin, zMax };
}

/** Best plane height for one direction: cost, height, and the cost of every height (sorted sweep). */
function sweep(dd: DirData, margin = 0.05) {
  const n = dd.z.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => dd.z[a] - dd.z[b]);
  let totUp = 0;
  for (let i = 0; i < n; i++) totUp += dd.wUp[i] * dd.area[i];
  const ext = dd.zMax - dd.zMin;
  const lo = dd.zMin + margin * ext, hi = dd.zMax - margin * ext;
  // Plane between order[k-1] and order[k]: triangles 0..k-1 below.
  let best = Infinity;
  const costs = new Float64Array(n + 1);
  let below = 0, aboveUpUsed = 0;
  for (let k = 0; k <= n; k++) {
    costs[k] = below + (totUp - aboveUpUsed);
    if (k < n) {
      const i = order[k];
      below += dd.wDown[i] * dd.area[i];
      aboveUpUsed += dd.wUp[i] * dd.area[i];
    }
  }
  const zAt = (k: number) => (k <= 0 ? dd.zMin : k >= n ? dd.zMax : dd.z[order[k]]);
  const valid = (k: number) => {
    const h = (zAt(k - 1) + zAt(k)) / 2;
    return h >= lo && h <= hi;
  };
  for (let k = 1; k < n; k++) if (valid(k) && costs[k] < best) best = costs[k];
  if (!Number.isFinite(best)) best = costs[Math.floor(n / 2)];
  // The longest run of (nearly) best positions; take its middle for balanced halves.
  const tol = best + 1e-3 * (totUp + 1);
  let runStart = -1, bestRun: [number, number] = [Math.floor(n / 2), Math.floor(n / 2)], bestLen = -1;
  for (let k = 1; k <= n; k++) {
    const ok = k < n && valid(k) && costs[k] <= tol;
    if (ok && runStart < 0) runStart = k;
    if (!ok && runStart >= 0) {
      const zs = zAt(runStart - 1), ze = zAt(k - 1);
      if (ze - zs > bestLen) { bestLen = ze - zs; bestRun = [runStart, k - 1]; }
      runStart = -1;
    }
  }
  let firstValid = n, lastValid = 0;
  for (let kk = 1; kk < n; kk++) if (valid(kk)) { firstValid = Math.min(firstValid, kk); lastValid = kk; }
  // A run that reaches the first/last valid position extends to the search margin.
  const runLo = bestRun[0] <= firstValid ? lo : zAt(bestRun[0] - 1);
  const runHi = bestRun[1] >= lastValid ? hi : zAt(bestRun[1]);
  // A wide run (e.g. a prism's sides): split in the middle, for halves of equal depth.
  if (runHi - runLo > 1e-3 * (ext + 1) && bestRun[1] > bestRun[0]) {
    return { cost: best, height: Math.min(hi, Math.max(lo, (runLo + runHi) / 2)) };
  }
  const k = bestRun[0];
  const zBelow = zAt(k - 1), zAbove = zAt(k);
  // Split exactly on a flat face perpendicular to d rather than just past it.
  const flat = (kk: number) => kk > 0 && kk < n && Math.abs(dd.nd[order[kk]]) > 0.99;
  let h = (zBelow + zAbove) / 2;
  if (flat(k - 1)) h = zBelow;
  else if (flat(k)) h = zAbove;
  return { cost: best, height: h };
}

function fibonacciHemisphere(n: number): Vec3[] {
  const out: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - i / n; // (0, 1]
    const r = Math.sqrt(1 - z * z);
    const a = i * golden;
    out.push([Math.cos(a) * r, Math.sin(a) * r, z]);
  }
  return out;
}

function sample(T: number, max: number): Uint32Array {
  if (T <= max) return Uint32Array.from({ length: T }, (_, i) => i);
  const out = new Uint32Array(max);
  for (let i = 0; i < max; i++) out[i] = Math.floor((i * T) / max);
  return out;
}

function rotateAbout(d: Vec3, axis: Vec3, deg: number): Vec3 {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const k = norm(axis);
  const kd = dot(k, d);
  const kxd = cross(k, d);
  return norm([d[0] * c + kxd[0] * s + k[0] * kd * (1 - c), d[1] * c + kxd[1] * s + k[1] * kd * (1 - c), d[2] * c + kxd[2] * s + k[2] * kd * (1 - c)]);
}

/** Section points: where the mesh edges cross the plane d·p = h. */
function sectionPoints(mesh: MeshData, d: Vec3, h: number): Vec3[] {
  const { positions: p, indices: idx } = mesh;
  const out: Vec3[] = [];
  const s = (i: number) => p[i * 3] * d[0] + p[i * 3 + 1] * d[1] + p[i * 3 + 2] * d[2] - h;
  for (let t = 0; t < idx.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = idx[t + k], b = idx[t + ((k + 1) % 3)];
      if (a > b) continue; // each edge once (welded mesh)
      const sa = s(a), sb = s(b);
      if ((sa < 0) === (sb < 0)) continue;
      const f = sa / (sa - sb);
      out.push([p[a * 3] + f * (p[b * 3] - p[a * 3]), p[a * 3 + 1] + f * (p[b * 3 + 1] - p[a * 3 + 1]), p[a * 3 + 2] + f * (p[b * 3 + 2] - p[a * 3 + 2])]);
    }
  }
  return out;
}

/**
 * In-plane direction to put up when casting: where the model's highest point
 * lies on the parting line, so the pour channel starts at the top. Among
 * equally good ones, the one closest to the current +Y.
 */
function castUpDirection(mesh: MeshData, d: Vec3, h: number): Vec3 {
  const [u, v] = basis(d);
  const sec = sectionPoints(mesh, d, h);
  const p = mesh.positions;
  const yProj = norm([-d[0] * d[1], 1 - d[1] * d[1], -d[2] * d[1]]); // current +Y in the plane
  const hasY = 1 - d[1] * d[1] > 1e-6;
  let best: Vec3 = u, bestScore = Infinity;
  for (let a = 0; a < 360; a += 5) {
    const r = (a * Math.PI) / 180;
    const e: Vec3 = [u[0] * Math.cos(r) + v[0] * Math.sin(r), u[1] * Math.cos(r) + v[1] * Math.sin(r), u[2] * Math.cos(r) + v[2] * Math.sin(r)];
    let all = -Infinity, s = -Infinity;
    for (let i = 0; i < p.length; i += 3) all = Math.max(all, p[i] * e[0] + p[i + 1] * e[1] + p[i + 2] * e[2]);
    for (const q of sec) s = Math.max(s, dot(q, e));
    const gap = all - s;
    const turn = hasY ? Math.acos(Math.max(-1, Math.min(1, dot(e, yProj)))) / Math.PI : 0;
    const score = gap + 0.02 * turn * (all - s + 1);
    if (score < bestScore - 1e-9) { bestScore = score; best = e; }
  }
  return best;
}

/** Triangles of `mesh` that are undercuts for the split (d, h). */
export function undercutTriangles(mesh: MeshData, d: Vec3, h: number, tolerance = 1): Uint32Array {
  const pre = prepare(mesh);
  const all = sample(mesh.indices.length / 3, Infinity);
  const dd = evaluate(pre, d, all, tolerance, 'full');
  const out: number[] = [];
  for (let i = 0; i < all.length; i++) {
    const w = dd.z[i] > h ? dd.wUp[i] : dd.wDown[i];
    if (w > 0) out.push(all[i]);
  }
  return Uint32Array.from(out);
}

/** Undercut triangles and the undercut share (%) of the split (d, h). */
export function analyzeSplit(mesh: MeshData, d: Vec3, h: number, tolerance = 1): { triangles: Uint32Array; pct: number } {
  const pre = prepare(mesh);
  const all = sample(mesh.indices.length / 3, Infinity);
  const big = all.length > BIG_MESH;
  const dd = evaluate(pre, norm(d), all, tolerance, big ? 'quick' : 'full', h);
  const out: number[] = [];
  let cost = 0;
  for (let i = 0; i < all.length; i++) {
    const w = dd.z[i] > h ? dd.wUp[i] : dd.wDown[i];
    cost += w * dd.area[i];
    if (w > 0) out.push(all[i]);
  }
  return { triangles: Uint32Array.from(out), pct: (100 * cost) / (pre.totalArea || 1) };
}

/** Undercut cost of the best plane height for every given direction, plus the best height. */
export function costAlong(mesh: MeshData, d: Vec3, tolerance = 1) {
  const pre = prepare(mesh);
  const dd = evaluate(pre, norm(d), sample(mesh.indices.length / 3, Infinity), tolerance, 'full');
  return { ...sweep(dd), totalArea: pre.totalArea };
}

/** Cost of the plane d·p = h, and of every candidate height (for the automatic parting height). */
export function heightCost(mesh: MeshData, d: Vec3, tolerance = 1): { cost: (h: number) => number; totalArea: number } {
  const pre = prepare(mesh);
  // A sample of the triangles is plenty to rank plane heights on big meshes.
  const tris = sample(mesh.indices.length / 3, 60000);
  const dd = evaluate(pre, norm(d), tris, tolerance, tris.length < mesh.indices.length / 3 ? 'quick' : 'full');
  let sampled = 0;
  for (let i = 0; i < dd.area.length; i++) sampled += dd.area[i];
  const scale = pre.totalArea / (sampled || 1);
  return {
    totalArea: pre.totalArea,
    cost: (h: number) => {
      let c = 0;
      for (let i = 0; i < dd.z.length; i++) c += (dd.z[i] > h ? dd.wUp[i] : dd.wDown[i]) * dd.area[i];
      return c * scale;
    },
  };
}

/** Above this many triangles, undercut checks use lighter settings. */
const BIG_MESH = 200000;

/**
 * Search pull directions and plane heights for the fewest undercuts.
 * `searchMesh` (optional) is a simplified copy used for the search; the
 * undercut map and the final numbers use `mesh`.
 */
export function findPartingPlanes(mesh: MeshData, opts: PartingOptions & { searchMesh?: MeshData } = {}): PartingCandidate[] {
  const tolerance = opts.tolerance ?? 1;
  const nDirs = opts.directions ?? 200;
  const maxQ = opts.maxQueries ?? 3000;
  const top = opts.top ?? 3;
  const search = prepare(opts.searchMesh ?? mesh);
  const queries = sample(search.mesh.indices.length / 3, maxQ);
  const totalQ = queries.reduce((s, t) => s + search.area[t], 0) || 1;
  const up: Vec3 = [0, 0, 1];

  // Score: undercut share first; then shallower molds; then the smallest turn from the current orientation.
  const score = (cost: number, depth: number, d: Vec3) => cost / totalQ + 0.01 * (depth / (search.diag || 1)) + 0.003 * (angleBetween(d, up) / Math.PI);
  const evalDir = (d: Vec3, probe: Probe) => {
    const dd = evaluate(search, d, queries, tolerance, probe);
    const { cost, height } = sweep(dd);
    const depth = dd.zMax - dd.zMin;
    return { d, cost, height, depth, score: score(cost, depth, d) };
  };

  // 1. Candidate directions: hemisphere, cardinal axes, normals of large flat faces.
  const dirs: Vec3[] = [...fibonacciHemisphere(nDirs), [1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const regions = findFaceRegions(search.mesh);
  const big = Array.from({ length: regions.count }, (_, r) => r)
    .filter((r) => regions.areas[r] > 0.02 * search.totalArea)
    .sort((a, b) => regions.areas[b] - regions.areas[a])
    .slice(0, 20);
  for (const r of big) dirs.push(canon([regions.normals[r * 3], regions.normals[r * 3 + 1], regions.normals[r * 3 + 2]]));

  // 2. Coarse pass (blocked or not, no stretch test).
  const coarse = dirs.map((d) => evalDir(canon(d), 'none')).sort((a, b) => a.score - b.score);
  const seeds: typeof coarse = [];
  for (const c of coarse) {
    if (seeds.every((s) => angleBetween(s.d, c.d) > (15 * Math.PI) / 180)) seeds.push(c);
    if (seeds.length >= 4) break;
  }

  // 3. Refine each seed by hill climbing, with the stretch test.
  const refined = seeds.map((s0) => {
    let cur = evalDir(s0.d, 'quick');
    const isAxis = dirs.slice(nDirs).some((a) => angleBetween(a, cur.d) < 1e-6);
    for (let step = 6; step >= 1.5; step /= 2) {
      let moved = true;
      while (moved) {
        moved = false;
        const [u, v] = basis(cur.d);
        for (const axis of [u, v]) {
          for (const sgn of [1, -1]) {
            const cand = evalDir(canon(rotateAbout(cur.d, axis, sgn * step)), 'quick');
            if (cand.score < cur.score - 1e-6) { cur = cand; moved = true; }
          }
        }
      }
    }
    // Snap back to a cardinal axis or face normal when it is as good.
    if (!isAxis) {
      for (const a of dirs.slice(nDirs)) {
        if (angleBetween(a, cur.d) > (8 * Math.PI) / 180) continue;
        const cand = evalDir(canon(a), 'quick');
        if (cand.cost <= cur.cost + 1e-3 * totalQ) cur = cand;
      }
    }
    return cur;
  });
  refined.sort((a, b) => a.score - b.score);

  // 4. Final numbers on the full mesh for the best distinct directions.
  const picked: typeof refined = [];
  for (const r of refined) {
    if (picked.every((s) => angleBetween(s.d, r.d) > (10 * Math.PI) / 180)) picked.push(r);
    if (picked.length >= top) break;
  }
  // Height and cost from the search mesh (the full mesh when it is small);
  // the undercut map always on the full mesh, testing each triangle's own side.
  const full = prepare(mesh);
  const allTris = sample(mesh.indices.length / 3, Infinity);
  const searchAll = sample(search.mesh.indices.length / 3, Infinity);
  const bigMesh = allTris.length > BIG_MESH;
  return picked.map((r) => {
    const ds = evaluate(search, r.d, searchAll, tolerance, 'full');
    const { cost, height } = sweep(ds);
    const dd = evaluate(full, r.d, allTris, tolerance, bigMesh ? 'quick' : 'full', height);
    const flagged: number[] = [];
    for (let i = 0; i < allTris.length; i++) if ((dd.z[i] > height ? dd.wUp[i] : dd.wDown[i]) > 0) flagged.push(allTris[i]);
    return {
      dir: r.d,
      height,
      partingHeight: height - dd.zMin,
      castUp: castUpDirection(mesh, r.d, height),
      undercutArea: (cost * full.totalArea) / (search.totalArea || 1),
      undercutPct: (100 * cost) / (search.totalArea || 1),
      depth: dd.zMax - dd.zMin,
      score: r.score,
      undercutTriangles: Uint32Array.from(flagged),
    };
  });
}
