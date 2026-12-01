import type { MeshData } from './types';

/**
 * Mesh repair: turns a triangle soup (as read from STL/OBJ/3MF) into a closed,
 * consistently oriented, indexed mesh that manifold-3d accepts.
 *
 * Steps: weld → drop degenerate → drop duplicate / opposite pairs →
 * orient consistently → separate surfaces that touch along an edge →
 * fill holes → drop empty fragments → fix inside-out components.
 *
 * Pure TypeScript (no WASM), so it can be unit-tested and run in the worker.
 * Not handled here (later milestones): self-intersections and badly broken
 * meshes, which go to the voxel-remesh fallback (M3).
 */

export interface RepairStats {
  inputTriangles: number;
  outputTriangles: number;
  /** Vertices after welding. */
  vertices: number;
  /** Duplicate vertex copies merged by welding. */
  weldedVertices: number;
  degenerateRemoved: number;
  duplicatesRemoved: number;
  /** Triangles flipped so neighbours agree on orientation. */
  flippedTriangles: number;
  /** Whole components that were inside-out and got flipped. */
  invertedComponents: number;
  holesFilled: number;
  /** Triangles added to fill holes. */
  holeTriangles: number;
  /** Edges still used by only one triangle after repair. */
  openEdges: number;
  /** Edges used by more than two triangles that are left after repair. */
  nonManifoldEdges: number;
  /** Edges where surfaces touched (more than two triangles) that were separated. */
  pinchesFixed: number;
  /** Loose fragments without volume (and stray triangles) that were removed. */
  fragmentsRemoved: number;
  components: number;
}

export interface RepairOptions {
  /** Weld tolerance in model units; default 1e-5 × bounding-box diagonal. */
  weldTolerance?: number;
  /** Holes with more boundary edges than this are left open. */
  maxHoleEdges?: number;
}

export function repairMesh(input: MeshData, options: RepairOptions = {}): { mesh: MeshData; stats: RepairStats } {
  const inputTriangles = input.indices.length / 3;
  const welded = weld(input, options.weldTolerance);
  let tris = welded.tris;
  let verts = welded.verts;
  let vertCount = verts.length / 3;

  const deg = removeDegenerate(verts, tris);
  tris = deg.tris;
  const dup = removeDuplicates(tris);
  tris = dup.tris;

  const orient = orientConsistently(tris, vertCount);
  tris = orient.tris;

  const weldedCount = vertCount;
  // Separate touching surfaces, close holes; once more if closing made new pinches.
  let pinchesFixed = 0, holesFilled = 0, holeTriangles = 0;
  for (let pass = 0; pass < 2; pass++) {
    const pinch = splitPinches(verts, tris);
    tris = pinch.tris;
    verts = pinch.verts;
    vertCount = verts.length / 3;
    if (pass === 0) pinchesFixed = pinch.fixed;
    const holes = fillHoles(tris, vertCount, options.maxHoleEdges ?? 1000);
    tris = holes.tris;
    holesFilled += holes.filled;
    holeTriangles += holes.added;
    if (!holes.added) break;
  }

  const junk = removeFragments(verts, tris, vertCount);
  tris = junk.tris;

  const inv = fixInvertedComponents(verts, tris, vertCount);
  tris = inv.tris;

  const edges = edgeStats(tris, vertCount);
  const mesh: MeshData = { positions: verts, indices: tris };
  return {
    mesh,
    stats: {
      inputTriangles,
      outputTriangles: tris.length / 3,
      vertices: vertCount,
      weldedVertices: input.positions.length / 3 - weldedCount,
      degenerateRemoved: deg.removed,
      duplicatesRemoved: dup.removed,
      flippedTriangles: orient.flipped,
      invertedComponents: inv.inverted,
      holesFilled,
      holeTriangles,
      openEdges: edges.open,
      nonManifoldEdges: edges.nonManifold,
      pinchesFixed: Math.max(0, pinchesFixed - edges.nonManifold),
      fragmentsRemoved: junk.removed,
      components: inv.components,
    },
  };
}

// ---------------------------------------------------------------- weld

export function weld(input: MeshData, tolerance?: number): { verts: Float32Array; tris: Uint32Array } {
  const p = input.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1]; if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2]; if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const tol = tolerance ?? diag * 1e-5;
  const inv = 1 / tol;
  const map = new Map<string, number>();
  const remap = new Uint32Array(p.length / 3);
  const out: number[] = [];
  for (let i = 0; i < p.length / 3; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    const key = `${Math.round((x - minX) * inv)},${Math.round((y - minY) * inv)},${Math.round((z - minZ) * inv)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = out.length / 3;
      map.set(key, id);
      out.push(x, y, z);
    }
    remap[i] = id;
  }
  const tris = new Uint32Array(input.indices.length);
  for (let i = 0; i < tris.length; i++) tris[i] = remap[input.indices[i]];
  return { verts: new Float32Array(out), tris };
}

// ---------------------------------------------------------------- cleanup

export function removeDegenerate(verts: Float32Array, tris: Uint32Array): { tris: Uint32Array; removed: number } {
  const keep: number[] = [];
  let removed = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    if (a === b || b === c || a === c || triArea2(verts, a, b, c) === 0) {
      removed++;
      continue;
    }
    keep.push(a, b, c);
  }
  return { tris: new Uint32Array(keep), removed };
}

function triArea2(v: Float32Array, a: number, b: number, c: number): number {
  const ux = v[b * 3] - v[a * 3], uy = v[b * 3 + 1] - v[a * 3 + 1], uz = v[b * 3 + 2] - v[a * 3 + 2];
  const wx = v[c * 3] - v[a * 3], wy = v[c * 3 + 1] - v[a * 3 + 1], wz = v[c * 3 + 2] - v[a * 3 + 2];
  const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
  return cx * cx + cy * cy + cz * cz;
}

/**
 * Remove exact duplicates (same vertices, same winding: keep one) and
 * opposite pairs (same vertices, opposite winding: internal wall, drop both).
 */
export function removeDuplicates(tris: Uint32Array): { tris: Uint32Array; removed: number } {
  const n = tris.length / 3;
  const byKey = new Map<string, number[]>();
  for (let t = 0; t < n; t++) {
    const s = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]].sort((x, y) => x - y);
    const key = s.join(',');
    const list = byKey.get(key);
    if (list) list.push(t);
    else byKey.set(key, [t]);
  }
  const drop = new Uint8Array(n);
  let removed = 0;
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    // Group by winding parity (cyclic rotation of the first tri = same winding).
    const ref = list[0];
    const same: number[] = [];
    const opposite: number[] = [];
    for (const t of list) (sameWinding(tris, ref, t) ? same : opposite).push(t);
    // Opposite pairs cancel; the rest keep one copy of the majority winding.
    const pairs = Math.min(same.length, opposite.length);
    const restSame = same.slice(pairs);
    const restOpp = opposite.slice(pairs);
    const keepOne = restSame.length ? restSame[0] : restOpp.length ? restOpp[0] : -1;
    for (const t of list) {
      if (t !== keepOne) {
        drop[t] = 1;
        removed++;
      }
    }
  }
  const keep: number[] = [];
  for (let t = 0; t < n; t++) if (!drop[t]) keep.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
  return { tris: new Uint32Array(keep), removed };
}

function sameWinding(tris: Uint32Array, a: number, b: number): boolean {
  const a0 = tris[a * 3], a1 = tris[a * 3 + 1];
  for (let k = 0; k < 3; k++) {
    if (tris[b * 3 + k] === a0) return tris[b * 3 + ((k + 1) % 3)] === a1;
  }
  return false;
}

// ---------------------------------------------------------------- topology helpers

/** Map from undirected edge key to the triangles using it. */
function buildEdgeMap(tris: Uint32Array, vertCount: number): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (let t = 0; t < tris.length / 3; t++) {
    for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k], b = tris[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * vertCount + b : b * vertCount + a;
      const list = map.get(key);
      if (list) list.push(t);
      else map.set(key, [t]);
    }
  }
  return map;
}

/** Does triangle t contain the directed edge a→b? */
function hasDirectedEdge(tris: Uint32Array, t: number, a: number, b: number): boolean {
  for (let k = 0; k < 3; k++) {
    if (tris[t * 3 + k] === a && tris[t * 3 + ((k + 1) % 3)] === b) return true;
  }
  return false;
}

export function edgeStats(tris: Uint32Array, vertCount: number): { open: number; nonManifold: number } {
  let open = 0, nonManifold = 0;
  for (const list of buildEdgeMap(tris, vertCount).values()) {
    if (list.length === 1) open++;
    else if (list.length > 2) nonManifold++;
  }
  return { open, nonManifold };
}

// ---------------------------------------------------------------- orientation

/**
 * Flood-fill each connected component across manifold edges (exactly two
 * triangles) and flip neighbours so that shared edges run in opposite directions.
 */
export function orientConsistently(input: Uint32Array, vertCount: number): { tris: Uint32Array; flipped: number } {
  const tris = new Uint32Array(input);
  const n = tris.length / 3;
  const edges = buildEdgeMap(tris, vertCount);
  const visited = new Uint8Array(n);
  let flipped = 0;
  const stack: number[] = [];
  for (let seed = 0; seed < n; seed++) {
    if (visited[seed]) continue;
    visited[seed] = 1;
    stack.push(seed);
    while (stack.length) {
      const t = stack.pop()!;
      for (let k = 0; k < 3; k++) {
        const a = tris[t * 3 + k], b = tris[t * 3 + ((k + 1) % 3)];
        const key = a < b ? a * vertCount + b : b * vertCount + a;
        const list = edges.get(key)!;
        if (list.length !== 2) continue;
        const u = list[0] === t ? list[1] : list[0];
        if (visited[u]) continue;
        visited[u] = 1;
        // Neighbour must use b→a; if it also uses a→b, flip it.
        if (hasDirectedEdge(tris, u, a, b)) {
          const tmp = tris[u * 3 + 1];
          tris[u * 3 + 1] = tris[u * 3 + 2];
          tris[u * 3 + 2] = tmp;
          flipped++;
        }
        stack.push(u);
      }
    }
  }
  // Report the smaller side: flipping the minority is what "fixing" means to a user.
  return { tris, flipped: Math.min(flipped, n - flipped) };
}

// ---------------------------------------------------------------- pinches

/**
 * Edges used by more than two triangles, usually two sheets of the surface
 * touching along an edge (common in sculpted, knitted or remeshed models).
 * Around each such edge the triangles are sorted by angle and paired with an
 * angular neighbour of opposite direction, so each pair is one sheet. Then
 * every vertex whose triangles fall into separate fans gets a copy per fan.
 * The shape is unchanged, but each sheet now has its own edges and vertices.
 * A triangle left without a partner (odd count) is dropped; the hole it
 * leaves is closed by fillHoles.
 */
export function splitPinches(verts: Float32Array, input: Uint32Array): { verts: Float32Array; tris: Uint32Array; fixed: number } {
  const V = verts.length / 3;
  const n = input.length / 3;
  const edges = buildEdgeMap(input, V);
  let fixed = 0;
  for (const list of edges.values()) if (list.length > 2) fixed++;
  if (!fixed) return { verts, tris: input, fixed: 0 };

  const tris = new Uint32Array(input);
  const neighbor = new Int32Array(n * 3).fill(-1);
  const dropped = new Uint8Array(n);
  const edgeSlot = (t: number, a: number, b: number) => {
    for (let k = 0; k < 3; k++) {
      const x = tris[t * 3 + k], y = tris[t * 3 + ((k + 1) % 3)];
      if ((x === a && y === b) || (x === b && y === a)) return t * 3 + k;
    }
    return -1;
  };
  const link = (t: number, u: number, a: number, b: number) => {
    const st = edgeSlot(t, a, b), su = edgeSlot(u, a, b);
    if (st >= 0 && su >= 0) { neighbor[st] = u; neighbor[su] = t; }
  };
  const P = (i: number) => [verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]];
  const area = (t: number) => Math.sqrt(triArea2(verts, tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]));

  // Only the ends of pinched edges can need splitting.
  const pinched = new Set<number>();
  for (const [key, list] of edges) {
    const a = Math.floor(key / V), b = key % V;
    if (list.length === 2) { link(list[0], list[1], a, b); continue; }
    if (list.length < 2) continue;
    pinched.add(a);
    pinched.add(b);
    // Order the triangles around the edge.
    const pa = P(a), pb = P(b);
    const e = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const el = Math.hypot(e[0], e[1], e[2]) || 1;
    e[0] /= el; e[1] /= el; e[2] /= el;
    const helper = Math.abs(e[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = helper[0] * e[0] + helper[1] * e[1] + helper[2] * e[2];
    const w1 = [helper[0] - d * e[0], helper[1] - d * e[1], helper[2] - d * e[2]];
    const wl = Math.hypot(w1[0], w1[1], w1[2]) || 1;
    w1[0] /= wl; w1[1] /= wl; w1[2] /= wl;
    const w2 = [e[1] * w1[2] - e[2] * w1[1], e[2] * w1[0] - e[0] * w1[2], e[0] * w1[1] - e[1] * w1[0]];
    let around = list.map((t) => {
      let c = -1;
      for (let k = 0; k < 3; k++) if (tris[t * 3 + k] !== a && tris[t * 3 + k] !== b) c = tris[t * 3 + k];
      const pc = P(c);
      const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
      const x = v[0] * w1[0] + v[1] * w1[1] + v[2] * w1[2], y = v[0] * w2[0] + v[1] * w2[1] + v[2] * w2[2];
      // Tangent towards increasing angle, and the triangle's normal.
      const tan = [-Math.sin(Math.atan2(y, x)), Math.cos(Math.atan2(y, x))];
      const tanV = [tan[0] * w1[0] + tan[1] * w2[0], tan[0] * w1[1] + tan[1] * w2[1], tan[0] * w1[2] + tan[1] * w2[2]];
      const q0 = P(tris[t * 3]), q1 = P(tris[t * 3 + 1]), q2 = P(tris[t * 3 + 2]);
      const u1 = [q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]], u2 = [q2[0] - q0[0], q2[1] - q0[1], q2[2] - q0[2]];
      const nrm = [u1[1] * u2[2] - u1[2] * u2[1], u1[2] * u2[0] - u1[0] * u2[2], u1[0] * u2[1] - u1[1] * u2[0]];
      // Material lies opposite the normal: start = material on the increasing-angle side.
      const start = nrm[0] * tanV[0] + nrm[1] * tanV[1] + nrm[2] * tanV[2] < 0;
      return { t, angle: Math.atan2(y, x), start };
    });
    around.sort((x, y) => x.angle - y.angle);
    // Odd count: drop the smallest triangle (usually a sliver).
    while (around.length % 2 === 1) {
      let sm = 0;
      for (let i = 1; i < around.length; i++) if (area(around[i].t) < area(around[sm].t)) sm = i;
      dropped[around[sm].t] = 1;
      around = around.filter((_, i) => i !== sm);
    }
    const m = around.length;
    let done = false;
    // Pair each triangle with the next one around the edge so that the wedge
    // between them is solid (start, then end).
    for (const off of [0, 1]) {
      let ok = true;
      for (let i = off; i < m + off; i += 2) if (!around[i % m].start || around[(i + 1) % m].start) ok = false;
      if (!ok) continue;
      for (let i = off; i < m + off; i += 2) link(around[i % m].t, around[(i + 1) % m].t, a, b);
      done = true;
      break;
    }
    if (!done) {
      // Inconsistent normals: pair each start with the next end in angular order.
      const used = new Uint8Array(m);
      for (let i = 0; i < m; i++) {
        if (used[i] || !around[i].start) continue;
        for (let j = 1; j < m; j++) {
          const q = (i + j) % m;
          if (!used[q] && !around[q].start) { link(around[i].t, around[q].t, a, b); used[i] = used[q] = 1; break; }
        }
      }
      for (let i = 0; i < m; i++) if (!used[i]) dropped[around[i].t] = 1;
    }
  }

  // Split vertices whose triangles form separate fans.
  const count = new Int32Array(V + 1);
  for (let t = 0; t < n; t++) if (!dropped[t]) for (let k = 0; k < 3; k++) count[tris[t * 3 + k] + 1]++;
  for (let v = 0; v < V; v++) count[v + 1] += count[v];
  const inc = new Int32Array(count[V]);
  const fill = count.slice(0, V);
  for (let t = 0; t < n; t++) if (!dropped[t]) for (let k = 0; k < 3; k++) inc[fill[tris[t * 3 + k]]++] = t;
  const extra: number[] = [];
  let next = V;
  const local = new Map<number, number>();
  for (const v of pinched) {
    const from = count[v], to = count[v + 1];
    if (to - from < 2) continue;
    local.clear();
    for (let i = from; i < to; i++) local.set(inc[i], i - from);
    const parent = Array.from({ length: to - from }, (_, i) => i);
    const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (let i = from; i < to; i++) {
      const t = inc[i];
      for (let k = 0; k < 3; k++) {
        const x = tris[t * 3 + k], y = tris[t * 3 + ((k + 1) % 3)];
        if (x !== v && y !== v) continue;
        const u = neighbor[t * 3 + k];
        if (u < 0 || dropped[u]) continue;
        const j = local.get(u);
        if (j !== undefined) parent[find(i - from)] = find(j);
      }
    }
    const roots = new Map<number, number>();
    for (let i = 0; i < to - from; i++) {
      const r = find(i);
      let target = roots.get(r);
      if (target === undefined) {
        if (roots.size === 0) target = v;
        else {
          target = next++;
          extra.push(verts[v * 3], verts[v * 3 + 1], verts[v * 3 + 2]);
        }
        roots.set(r, target);
      }
      if (target === v) continue;
      const t = inc[from + i];
      for (let k = 0; k < 3; k++) if (tris[t * 3 + k] === v) tris[t * 3 + k] = target;
    }
  }
  const outVerts = new Float32Array(verts.length + extra.length);
  outVerts.set(verts);
  outVerts.set(extra, verts.length);
  const keep: number[] = [];
  for (let t = 0; t < n; t++) if (!dropped[t]) keep.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
  return { verts: outVerts, tris: new Uint32Array(keep), fixed };
}

// ---------------------------------------------------------------- fragments

/**
 * Remove loose fragments that enclose no volume (flat shells, stray
 * triangles): they cannot be molded and make the solid invalid.
 */
export function removeFragments(verts: Float32Array, tris: Uint32Array, vertCount: number): { tris: Uint32Array; removed: number } {
  const n = tris.length / 3;
  const parent = new Int32Array(vertCount).map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let t = 0; t < n; t++) {
    const a = find(tris[t * 3]);
    parent[find(tris[t * 3 + 1])] = a;
    parent[find(tris[t * 3 + 2])] = a;
  }
  const vol = new Map<number, number>(), cnt = new Map<number, number>();
  let total = 0;
  for (let t = 0; t < n; t++) {
    const r = find(tris[t * 3]);
    const v = signedTetra(verts, tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
    vol.set(r, (vol.get(r) ?? 0) + v);
    cnt.set(r, (cnt.get(r) ?? 0) + 1);
  }
  for (const v of vol.values()) total += Math.abs(v);
  if (vol.size < 2) return { tris, removed: 0 };
  const junk = new Set<number>();
  for (const [r, v] of vol) if ((cnt.get(r) ?? 0) < 4 || Math.abs(v) < 1e-6 * total) junk.add(r);
  if (!junk.size) return { tris, removed: 0 };
  const keep: number[] = [];
  for (let t = 0; t < n; t++) if (!junk.has(find(tris[t * 3]))) keep.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
  return { tris: new Uint32Array(keep), removed: junk.size };
}

// ---------------------------------------------------------------- holes

/**
 * Find boundary loops (edges used by one triangle) and close each with a
 * triangle fan. The fan runs opposite to the existing boundary edges, so the
 * patch inherits the surrounding orientation. Fans are fine for the small,
 * roughly planar holes typical of exported STLs; large holes are reported.
 */
export function fillHoles(input: Uint32Array, vertCount: number, maxHoleEdges: number): { tris: Uint32Array; filled: number; added: number } {
  const edges = buildEdgeMap(input, vertCount);
  // For each boundary edge a→b of a triangle, the patch needs b→a: store next[b] = a.
  const next = new Map<number, number[]>();
  for (const list of edges.values()) {
    if (list.length !== 1) continue;
    const t = list[0];
    for (let k = 0; k < 3; k++) {
      const a = input[t * 3 + k], b = input[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * vertCount + b : b * vertCount + a;
      if (edges.get(key)!.length !== 1) continue;
      const out = next.get(b);
      if (out) out.push(a);
      else next.set(b, [a]);
    }
  }
  const added: number[] = [];
  let filled = 0;
  for (const start of Array.from(next.keys())) {
    while ((next.get(start)?.length ?? 0) > 0) {
      const loop = [start];
      let cur = start;
      let ok = false;
      for (let guard = 0; guard <= maxHoleEdges; guard++) {
        const outs = next.get(cur);
        if (!outs || outs.length === 0) break;
        const nxt = outs.pop()!;
        if (nxt === start) {
          ok = true;
          break;
        }
        loop.push(nxt);
        cur = nxt;
      }
      if (!ok || loop.length < 3) continue;
      for (let i = 1; i < loop.length - 1; i++) added.push(loop[0], loop[i], loop[i + 1]);
      filled++;
    }
  }
  if (added.length === 0) return { tris: input, filled: 0, added: 0 };
  const tris = new Uint32Array(input.length + added.length);
  tris.set(input);
  tris.set(added, input.length);
  return { tris, filled, added: added.length / 3 };
}

// ---------------------------------------------------------------- inside-out components

/** Signed volume of each connected component; flip components with negative volume. */
export function fixInvertedComponents(verts: Float32Array, input: Uint32Array, vertCount: number): { tris: Uint32Array; inverted: number; components: number } {
  const tris = new Uint32Array(input);
  const n = tris.length / 3;
  // Union-find over vertices gives connected components.
  const parent = new Int32Array(vertCount).map((_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let t = 0; t < n; t++) {
    const a = find(tris[t * 3]);
    parent[find(tris[t * 3 + 1])] = a;
    parent[find(tris[t * 3 + 2])] = a;
  }
  const volume = new Map<number, number>();
  for (let t = 0; t < n; t++) {
    const root = find(tris[t * 3]);
    volume.set(root, (volume.get(root) ?? 0) + signedTetra(verts, tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]));
  }
  let inverted = 0;
  const flipRoots = new Set<number>();
  for (const [root, v] of volume) {
    if (v < 0) {
      flipRoots.add(root);
      inverted++;
    }
  }
  if (inverted) {
    for (let t = 0; t < n; t++) {
      if (flipRoots.has(find(tris[t * 3]))) {
        const tmp = tris[t * 3 + 1];
        tris[t * 3 + 1] = tris[t * 3 + 2];
        tris[t * 3 + 2] = tmp;
      }
    }
  }
  return { tris, inverted, components: volume.size };
}

function signedTetra(v: Float32Array, a: number, b: number, c: number): number {
  const ax = v[a * 3], ay = v[a * 3 + 1], az = v[a * 3 + 2];
  const bx = v[b * 3], by = v[b * 3 + 1], bz = v[b * 3 + 2];
  const cx = v[c * 3], cy = v[c * 3 + 1], cz = v[c * 3 + 2];
  return (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
}
