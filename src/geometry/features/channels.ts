import type { ManifoldToplevel, Manifold } from 'manifold-3d/manifold';
import type { MeshData } from '../types';
import { ZColumnIndex } from '../raycast';

/**
 * Cast channels (plan 5.5.1–5.5.3): sprue + pour cup + gate, cast vents and
 * runners. All of them are solid rods joined to the master; the silicone forms
 * around them and leaves open channels that end at z = 0 (the base plate).
 */

export type Vec3 = [number, number, number];

export interface FlatBottom {
  area: number;
  width: number;
  depth: number;
}

export interface Vent {
  /** Where the vent touches the master. */
  point: Vec3;
  /** Where the vertical part starts (equals point unless routed sideways). */
  drop: Vec3;
  routed: boolean;
}

export interface ChannelPlan {
  mode: 'open' | 'sprue';
  /** How far the master is lifted off the plate (sprue mode). */
  lift: number;
  gate: Vec3 | null;
  vents: Vent[];
  warnings: string[];
}

/** Area and footprint of the master's downward-facing faces lying on z = 0. */
export function flatBottom(mesh: MeshData, tol = 0.05): FlatBottom {
  const { positions: p, indices: idx } = mesh;
  let area = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    if (p[a + 2] > tol || p[b + 2] > tol || p[c + 2] > tol) continue;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1];
    const nz = ux * vy - uy * vx; // z of the (unnormalised) normal = 2 × signed XY area
    if (nz >= 0) continue; // must face down
    area += -nz / 2;
    for (const v of [a, b, c]) {
      x0 = Math.min(x0, p[v]); x1 = Math.max(x1, p[v]);
      y0 = Math.min(y0, p[v + 1]); y1 = Math.max(y1, p[v + 1]);
    }
  }
  return area > 0 ? { area, width: x1 - x0, depth: y1 - y0 } : { area: 0, width: 0, depth: 0 };
}

export function chooseOpening(fb: FlatBottom, requested: 'auto' | 'open' | 'sprue', minSide: number): 'open' | 'sprue' {
  if (requested !== 'auto') return requested;
  return fb.width >= minSide && fb.depth >= minSide && fb.area >= 0.5 * minSide * minSide ? 'open' : 'sprue';
}

/** Vertex adjacency and area-weighted vertex normals. */
function topology(mesh: MeshData) {
  const { positions: p, indices: idx } = mesh;
  const V = p.length / 3;
  const nbr: Set<number>[] = Array.from({ length: V }, () => new Set());
  const vn = new Float64Array(V * 3);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    nbr[a].add(b).add(c);
    nbr[b].add(a).add(c);
    nbr[c].add(a).add(b);
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) { vn[v * 3] += nx; vn[v * 3 + 1] += ny; vn[v * 3 + 2] += nz; }
  }
  for (let v = 0; v < V; v++) {
    const l = Math.hypot(vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]) || 1;
    vn[v * 3] /= l; vn[v * 3 + 1] /= l; vn[v * 3 + 2] /= l;
  }
  return { nbr, vn };
}

/** Gate at the master's lowest point (the top of the cavity when casting). */
export function findGate(mesh: MeshData, index: ZColumnIndex): Vec3 {
  const p = mesh.positions;
  let minZ = Infinity;
  for (let i = 2; i < p.length; i += 3) minZ = Math.min(minZ, p[i]);
  let cx = 0, cy = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) if (p[i + 2] <= minZ + 0.05) { cx += p[i]; cy += p[i + 1]; n++; }
  cx /= n; cy /= n;
  // Centre of the lowest area, if that point is really on the bottom surface.
  const hits = index.hitsZ(cx + 1.234e-5, cy + 2.345e-5);
  if (hits.length && hits[0] <= minZ + 0.5) return [cx, cy, hits[0]];
  let best = 0, bestD = Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 2] > minZ + 0.05) continue;
    const d = Math.hypot(p[i] - cx, p[i + 1] - cy);
    if (d < bestD) { bestD = d; best = i; }
  }
  return [p[best], p[best + 1], p[best + 2]];
}

/**
 * Cast-vent points: local lowest points of the master (mold orientation) whose
 * surface faces down — the local highest points of the cavity when casting.
 */
export function findVentPoints(
  mesh: MeshData,
  opts: { radius?: number; spacing?: number; plateauSpacing?: number; exclude?: Vec3[]; excludeRadius?: number; minZ?: number } = {},
): { points: Vec3[]; normals: Vec3[] } {
  const { radius = 2, spacing = 5, plateauSpacing = 25, exclude = [], excludeRadius = 3, minZ = 0.5 } = opts;
  const p = mesh.positions;
  const V = p.length / 3;
  const { nbr, vn } = topology(mesh);
  const cand: number[] = [];
  for (let v = 0; v < V; v++) {
    const z = p[v * 3 + 2];
    if (z < minZ || vn[v * 3 + 2] > -0.5) continue;
    let ok = true;
    for (const u of nbr[v]) if (p[u * 3 + 2] < z - 1e-4) { ok = false; break; }
    if (!ok) continue;
    // No vertex within `radius` (walking along the surface) is lower.
    const seen = new Set<number>([v]);
    const queue = [v];
    while (queue.length && ok) {
      const w = queue.pop()!;
      for (const u of nbr[w]) {
        if (seen.has(u)) continue;
        seen.add(u);
        const dx = p[u * 3] - p[v * 3], dy = p[u * 3 + 1] - p[v * 3 + 1], dz = p[u * 3 + 2] - z;
        if (dx * dx + dy * dy + dz * dz > radius * radius) continue;
        if (p[u * 3 + 2] < z - 1e-4) { ok = false; break; }
        queue.push(u);
      }
    }
    if (ok) cand.push(v);
  }
  cand.sort((a, b) => p[a * 3 + 2] - p[b * 3 + 2]);
  const points: Vec3[] = [], normals: Vec3[] = [];
  for (const v of cand) {
    const q: Vec3 = [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
    if (exclude.some((e) => Math.hypot(e[0] - q[0], e[1] - q[1], e[2] - q[2]) < excludeRadius)) continue;
    // Keep vents apart; on a flat ceiling (same height) one vent drains a wider area.
    const tooClose = points.some((s) => {
      const d = Math.hypot(s[0] - q[0], s[1] - q[1]);
      return d < (Math.abs(s[2] - q[2]) < 0.5 ? plateauSpacing : spacing);
    });
    if (tooClose) continue;
    points.push(q);
    normals.push([vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]]);
  }
  return { points, normals };
}

/**
 * Route a vent whose straight drop is blocked by the master: go sideways
 * (sloping 5° down) along the surface normal until a vertical rod is clear.
 */
export function routeVent(index: ZColumnIndex, point: Vec3, normal: Vec3, r: number, maxDist: number): Vec3 | null {
  const slope = Math.tan((5 * Math.PI) / 180);
  const dirs: [number, number][] = [];
  const h = Math.hypot(normal[0], normal[1]);
  if (h > 0.2) dirs.push([normal[0] / h, normal[1] / h]);
  for (let k = 0; k < 8; k++) dirs.push([Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)]);
  let best: Vec3 | null = null, bestS = Infinity;
  for (let di = 0; di < dirs.length; di++) {
    const [dx, dy] = dirs[di];
    for (let s = r + 1; s < Math.min(maxDist, bestS); s += 0.5) {
      const z = point[2] - s * slope;
      if (z < r + 1) break;
      const x = point[0] + dx * s, y = point[1] + dy * s;
      // The horizontal segment must stay outside the master.
      let hits = false;
      for (let u = r + 0.5; u <= s; u += 1) {
        if (index.inside(point[0] + dx * u, point[1] + dy * u, point[2] - u * slope)) { hits = true; break; }
      }
      if (hits) break;
      if (!index.rodBlocked(x, y, z, r + 3)) {
        best = [x, y, z];
        bestS = s;
        break;
      }
    }
    // Prefer the surface-normal direction when it works.
    if (best && di === 0 && h > 0.2) break;
  }
  return best;
}

/** Plan the cast opening and vents for a master standing on z = 0. */
export function planChannels(
  mesh: MeshData,
  params: { castOpening: 'auto' | 'open' | 'sprue'; vents: 'auto' | 'off'; ventDia: number },
  consts: { openBaseMin: number; cupHeight: number; sprueLength: number; gateLength: number },
): { plan: ChannelPlan; master: MeshData } {
  const warnings: string[] = [];
  const mode = chooseOpening(flatBottom(mesh), params.castOpening, consts.openBaseMin);
  const lift = mode === 'sprue' ? consts.cupHeight + consts.sprueLength + consts.gateLength : 0;
  let master = mesh;
  if (lift) {
    const pos = mesh.positions.slice();
    for (let i = 2; i < pos.length; i += 3) pos[i] += lift;
    master = { positions: pos, indices: mesh.indices };
  }
  const index = new ZColumnIndex(master);
  const gate = mode === 'sprue' ? findGate(master, index) : null;
  const vents: Vent[] = [];
  if (params.vents === 'auto') {
    const r = params.ventDia / 2;
    const { points, normals } = findVentPoints(master, {
      exclude: gate ? [gate] : [],
      excludeRadius: 3,
      minZ: lift + 0.5,
    });
    const size = Math.max(index.maxX - index.minX, index.maxY - index.minY);
    points.forEach((pt, i) => {
      if (!index.rodBlocked(pt[0], pt[1], pt[2], r)) {
        vents.push({ point: pt, drop: pt, routed: false });
        return;
      }
      const drop = routeVent(index, pt, normals[i], r, size * 1.5 + 10);
      if (drop) vents.push({ point: pt, drop, routed: true });
      else warnings.push(`A vent at (${pt.map((v) => v.toFixed(0)).join(', ')}) mm could not be routed out of the mold. Drill a small hole there after demolding, or turn the model.`);
    });
  }
  return { plan: { mode, lift, gate, vents, warnings }, master };
}

/** Capsule between two points (hull of two spheres). */
function capsule(wasm: ManifoldToplevel, a: Vec3, b: Vec3, r: number): Manifold {
  const s = wasm.Manifold.sphere(r, 16);
  return wasm.Manifold.hull([s.translate(a), s.translate(b)]);
}

export interface ChannelRods {
  /** The sprue, cup and gate (sprue mode). */
  sprue: Manifold | null;
  /** Vents that drop straight down (can be replaced by own rods). */
  straightVents: Manifold[];
  /** Vents routed sideways first (always printed). */
  routedVents: Manifold[];
}

/** Build the rod solids. Rods start 1 mm below z = 0 so they fuse with the plate. */
export function buildRods(
  wasm: ManifoldToplevel,
  plan: ChannelPlan,
  params: { sprueDia: number; cupDia: number; ventDia: number },
  consts: { cupHeight: number; gateLength: number; overlap: number },
): ChannelRods {
  const { Manifold } = wasm;
  let sprue: Manifold | null = null;
  if (plan.gate) {
    const [gx, gy, gz] = plan.gate;
    const cup = Manifold.cylinder(consts.cupHeight, params.cupDia / 2, params.sprueDia / 2, 48)
      .add(Manifold.cylinder(1.01, params.cupDia / 2, params.cupDia / 2, 48).translate([0, 0, -1]));
    const sprueTop = plan.lift - consts.gateLength;
    const body = Manifold.cylinder(sprueTop - consts.cupHeight + 0.02, params.sprueDia / 2, params.sprueDia / 2, 32).translate([0, 0, consts.cupHeight - 0.01]);
    const gateR = (0.6 * params.sprueDia) / 2;
    const gate = Manifold.cylinder(gz + consts.overlap - sprueTop + 0.01, gateR, gateR, 24).translate([0, 0, sprueTop - 0.01]);
    sprue = Manifold.union([cup, body, gate]).translate([gx, gy, 0]);
  }
  const r = params.ventDia / 2;
  const straightVents: Manifold[] = [];
  const routedVents: Manifold[] = [];
  for (const v of plan.vents) {
    const top = v.drop[2] + (v.routed ? 0 : consts.overlap);
    const drop = Manifold.cylinder(top + 1, r, r, 16).translate([v.drop[0], v.drop[1], -1]);
    if (!v.routed) {
      straightVents.push(drop);
      continue;
    }
    const inner: Vec3 = [v.point[0], v.point[1], v.point[2] + consts.overlap];
    routedVents.push(Manifold.union([drop, capsule(wasm, inner, v.drop, r)]));
  }
  return { sprue, straightVents, routedVents };
}
