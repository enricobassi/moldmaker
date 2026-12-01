import type { ManifoldToplevel, Manifold, CrossSection } from 'manifold-3d/manifold';
import type { MeshData } from '../types';
import { fromMeshData, toMeshData } from '../manifold';
import { ZColumnIndex } from '../raycast';
import type { Vec3, Vent } from '../features/channels';
import { BOX, type BoxMoldParams } from './params';
import { toPrintBed, type MoldResult, type MoldReport, type PrintFile, type SceneItem } from './box';
import { autoPartingHeight, splitChannels } from './twopart';

/**
 * Silicone glove in a contoured two-part shell.
 *
 * The model (placed, standing on z = 0) is split at the parting plane z = h,
 * as in the two-part box mold: each half is printed on a thin insert plate,
 * the two inserts are glued back to back and clamped between the flanges of
 * the two shell halves. Both glove halves are poured at once.
 *
 * Shell half A slides off along +z (away from the parting plane), B along -z.
 * So everything is a height field over the parting plane. On side A, with
 * u = z - h the height above the plane:
 *  - the model's column top M(x, y);
 *  - the glove cavity C = { 0 <= u <= U(x, y) }, U = M dilated by a ball of
 *    radius t (glove thickness). Filling every column down to the plane is
 *    exactly the "undercut fill" the rigid shell needs to slide off;
 *  - the shell = { 0 <= u <= S(x, y) } - C, S = U dilated by a ball of radius
 *    w (shell wall), raised to the flange thickness on a rectangle around it.
 * The height fields are meshed directly (grid top, flat bottom, side walls).
 *
 * Local frame of a side: (x, y, u). Mold frame (as the two-part box mold): the
 * insert is the plane y' = 0, model +Y points up (casting and pouring), side A
 * at y' < 0. The assembly stands on a base plate at z' = 0.
 */

interface Grid {
  x0: number;
  y0: number;
  g: number;
  nx: number;
  ny: number;
}

const NONE = -Infinity;

/** Ball dilation of a height field: out(p) = max over |d| <= r of src(p + d) + sqrt(r² - d²). */
function dilate(grid: Grid, src: Float32Array, r: number): Float32Array {
  const { nx, ny, g } = grid;
  const R = Math.ceil(r / g);
  const offs: number[] = [];
  for (let dj = -R; dj <= R; dj++) {
    for (let di = -R; di <= R; di++) {
      const d2 = (di * g) ** 2 + (dj * g) ** 2;
      if (d2 <= r * r) offs.push(di, dj, Math.sqrt(r * r - d2));
    }
  }
  const out = new Float32Array(src.length).fill(NONE);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let best = NONE;
      for (let o = 0; o < offs.length; o += 3) {
        const ii = i + offs[o], jj = j + offs[o + 1];
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        const v = src[jj * nx + ii];
        if (v === NONE) continue;
        const c = v + offs[o + 2];
        if (c > best) best = c;
      }
      out[j * nx + i] = best;
    }
  }
  return out;
}

/**
 * Closed mesh of a height field over grid nodes i0..i1, j0..j1: top surface
 * at the field height (or `low` where there is none), flat bottom at
 * `bottom`, vertical side walls. Watertight by construction, as long as every
 * top height is above the bottom.
 */
function heightSlab(grid: Grid, f: Float32Array, i0: number, i1: number, j0: number, j1: number, low: number, bottom: number): MeshData {
  const w = i1 - i0 + 1, hgt = j1 - j0 + 1;
  const n = w * hgt;
  const positions = new Float32Array(n * 2 * 3);
  for (let j = 0; j < hgt; j++) {
    for (let i = 0; i < w; i++) {
      const k = j * w + i;
      const v = f[(j + j0) * grid.nx + (i + i0)];
      const x = grid.x0 + (i + i0) * grid.g, y = grid.y0 + (j + j0) * grid.g;
      positions.set([x, y, v === NONE ? low : Math.max(v, low)], k * 3);
      positions.set([x, y, bottom], (n + k) * 3);
    }
  }
  const tri: number[] = [];
  const T = (i: number, j: number) => j * w + i;
  const B = (i: number, j: number) => n + j * w + i;
  for (let j = 0; j < hgt - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      tri.push(T(i, j), T(i + 1, j), T(i + 1, j + 1), T(i, j), T(i + 1, j + 1), T(i, j + 1));
      tri.push(B(i, j), B(i + 1, j + 1), B(i + 1, j), B(i, j), B(i, j + 1), B(i + 1, j + 1));
    }
  }
  // Side walls, outward normals.
  for (let i = 0; i < w - 1; i++) {
    tri.push(B(i, 0), B(i + 1, 0), T(i + 1, 0), B(i, 0), T(i + 1, 0), T(i, 0)); // -y
    const j = hgt - 1;
    tri.push(B(i + 1, j), B(i, j), T(i, j), B(i + 1, j), T(i, j), T(i + 1, j)); // +y
  }
  for (let j = 0; j < hgt - 1; j++) {
    tri.push(B(0, j + 1), B(0, j), T(0, j), B(0, j + 1), T(0, j), T(0, j + 1)); // -x
    const i = w - 1;
    tri.push(B(i, j), B(i, j + 1), T(i, j + 1), B(i, j), T(i, j + 1), T(i, j)); // +x
  }
  return { positions, indices: Uint32Array.from(tri) };
}

interface Side {
  name: 'A' | 'B';
  sign: 1 | -1;
  /** Cavity height U and shell height S over the grid (local u). */
  U: Float32Array;
  S: Float32Array;
}

export function buildGloveMold(wasm: ManifoldToplevel, placedMaster: MeshData, params: BoxMoldParams): MoldResult {
  const { Manifold, CrossSection } = wasm;
  const warnings: string[] = [];
  const master = fromMeshData(wasm, placedMaster);
  const bb = master.boundingBox();
  const Hm = bb.max[2], Zm = bb.min[2];
  const h = Math.min(Hm - 0.5, Math.max(Zm + 0.5, params.partingHeight ?? autoPartingHeight(master, placedMaster)));
  const t = params.gloveThickness;
  const w = params.wall;
  const c = params.clearance;
  const F = BOX.gloveFlange;
  const T = 2 * BOX.insertPlate, s = BOX.stepDepth;
  const section = CrossSection.union([master.slice(h - 0.01), master.slice(h + 0.01)]);
  if (section.area() <= 0) throw new Error('The parting plane does not cut the model. Change the parting height.');

  // 1. Height fields of the model on both sides of the parting plane.
  const size = Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]);
  const g = Math.min(1, Math.max(0.5, size / 80));
  const margin = t + w + params.flangeWidth + 4 * g;
  const grid: Grid = {
    x0: bb.min[0] - margin,
    y0: bb.min[1] - margin,
    g,
    nx: Math.ceil((bb.max[0] - bb.min[0] + 2 * margin) / g) + 1,
    ny: Math.ceil((bb.max[1] - bb.min[1] + 2 * margin) / g) + 1,
  };
  const N = grid.nx * grid.ny;
  const index = new ZColumnIndex(placedMaster);
  const columnHits: number[][] = new Array(N);
  const MA = new Float32Array(N).fill(NONE), MB = new Float32Array(N).fill(NONE);
  for (let j = 0; j < grid.ny; j++) {
    for (let i = 0; i < grid.nx; i++) {
      const hits = index.hitsZ(grid.x0 + i * g + 1.234e-5, grid.y0 + j * g + 2.345e-5);
      columnHits[j * grid.nx + i] = hits;
      if (hits.length < 2) continue;
      MA[j * grid.nx + i] = hits[hits.length - 1] - h;
      MB[j * grid.nx + i] = h - hits[0];
    }
  }
  const sides: Side[] = (['A', 'B'] as const).map((name) => {
    const U = dilate(grid, name === 'A' ? MA : MB, t);
    for (let k = 0; k < N; k++) if (U[k] <= 0) U[k] = NONE;
    return { name, sign: name === 'A' ? 1 : -1, U, S: dilate(grid, U, w) } as Side;
  });

  // 2. Rectangle of the flanges and inserts: everything plus the flange width.
  let rx0 = Infinity, rx1 = -Infinity, ry0 = Infinity, ry1 = -Infinity;
  for (const sd of sides) {
    for (let k = 0; k < N; k++) {
      if (sd.S[k] === NONE) continue;
      const x = grid.x0 + (k % grid.nx) * g, y = grid.y0 + Math.floor(k / grid.nx) * g;
      rx0 = Math.min(rx0, x); rx1 = Math.max(rx1, x); ry0 = Math.min(ry0, y); ry1 = Math.max(ry1, y);
    }
  }
  rx0 -= params.flangeWidth; rx1 += params.flangeWidth; ry0 -= params.flangeWidth; ry1 += params.flangeWidth;

  // 3. Cast channels: gate at the top of the section, sprue up to the top
  //    edge (through the flanges, with a boss around it), vents.
  const cupR = Math.max(params.sprueDia / 2, params.cupDia / 2);
  const yTopOf = (U: Float32Array, x: number, u: number): number => {
    const i = Math.min(grid.nx - 1, Math.max(0, Math.round((x - grid.x0) / g)));
    for (let j = grid.ny - 1; j >= 0; j--) if (U[j * grid.nx + i] >= u) return grid.y0 + j * g;
    return NONE;
  };
  const ch = splitChannels(wasm, master, section, h, ry1, cupR, params, (x, y, z) => {
    const U = z >= h ? sides[0].U : sides[1].U;
    const top = yTopOf(U, x, Math.abs(z - h));
    return Math.max(y + 1, top + 0.3);
  });
  warnings.push(...ch.warnings);
  const { gx, gy, rods, masterPlus, ventPts, air } = ch;
  const vr = params.ventDia / 2;
  const inPlaneVents = ventPts.filter((p) => Math.abs(p[2] - h) <= vr);
  const sprueR = params.sprueDia / 2;


  // 4. Mold frame placement.
  const dz = -ry0; // rectangle bottom on the base plate (z' = 0)
  const toMold = (m: Manifold, dy: number) => m.translate([0, 0, -h]).rotate([90, 0, 0]).translate([0, dy, dz]);
  const localToMold = (m: Manifold, name: 'A' | 'B') =>
    name === 'A' ? m.rotate([90, 0, 0]).translate([0, -T / 2, dz]) : m.rotate([90, 0, 0]).mirror([0, 1, 0]).translate([0, T / 2, dz]);
  const [above, below] = masterPlus.splitByPlane([0, 0, 1], h);
  const pieceA = toMold(above, -T / 2), pieceB = toMold(below, T / 2);
  const rodsOnly = rods.subtract(master);
  const masterA = toMold(master.trimByPlane([0, 0, 1], h), -T / 2), masterB = toMold(master.trimByPlane([0, 0, -1], -h), T / 2);
  const rodsA = toMold(rodsOnly.trimByPlane([0, 0, 1], h), -T / 2), rodsB = toMold(rodsOnly.trimByPlane([0, 0, -1], -h), T / 2);
  const piece = { A: pieceA, B: pieceB };

  // 5. Glove cavity and shell per side (local frame), plus funnel and vents.
  const flangePlate = Manifold.cube([rx1 - rx0, ry1 - ry0, F]).translate([rx0, ry0, 0]);
  // Boss around the sprue and cup where they run up through the flange.
  const bossTop = ry1 - BOX.cupHeight - 2;
  const alongY = (x: number, u: number, y0: number, y1: number, r0: number, r1 = r0) =>
    Manifold.cylinder(Math.max(0.01, y1 - y0), r0, r1, 24).rotate([-90, 0, 0]).translate([x, y0, u]);
  const funnelR = params.funnelDia / 2, funnelHole = Math.max(3.5, funnelR * 0.55);
  const sVentR = BOX.gloveVentDia / 2;
  const built = sides.map((sd) => {
    let maxU = 0, maxS = Math.max(F, cupR + 3);
    let si0 = grid.nx, si1 = 0, sj0 = grid.ny, sj1 = 0;
    for (let k = 0; k < N; k++) {
      if (sd.U[k] > maxU) maxU = sd.U[k];
      if (sd.S[k] === NONE) continue;
      if (sd.S[k] > maxS) maxS = sd.S[k];
      const i = k % grid.nx, j = Math.floor(k / grid.nx);
      si0 = Math.min(si0, i); si1 = Math.max(si1, i); sj0 = Math.min(sj0, j); sj1 = Math.max(sj1, j);
    }
    // One cell of margin, so the slab's edges are outside the footprint.
    si0 = Math.max(0, si0 - 1); sj0 = Math.max(0, sj0 - 1);
    si1 = Math.min(grid.nx - 1, si1 + 1); sj1 = Math.min(grid.ny - 1, sj1 + 1);
    // Cavity reaching below the plane (to cut the shell cleanly); outside
    // the footprint its top sits below the plane.
    const cavitySub = fromMeshData(wasm, heightSlab(grid, sd.U, si0, si1, sj0, sj1, -0.5, -1));
    const cavity = cavitySub.trimByPlane([0, 0, 1], 0);
    const dome = fromMeshData(wasm, heightSlab(grid, sd.S, si0, si1, sj0, sj1, -0.5, -1.5));
    const boss = Manifold.union([
      alongY(gx, 0, gy, bossTop + 0.01, sprueR + 3),
      alongY(gx, 0, bossTop, ry1, cupR + 3),
    ]).intersect(flangePlate.scale([1, 1, 10]).translate([0, 0, -1]));
    let shell = Manifold.union([dome, flangePlate, boss]).trimByPlane([0, 0, 1], 0).subtract(cavitySub);

    // Silicone pour: funnel at the highest point of the cavity, clear of the
    // flange (so it runs up through the shell) and of the sprue.
    const nk = Math.max(1, Math.ceil(maxU / g));
    const found: { best: { x: number; u: number; y: number } | null } = { best: null };
    for (const minU of [F + funnelHole + 1, funnelHole + 1]) {
      for (let i = 0; i < grid.nx; i++) {
        const x = grid.x0 + i * g;
        for (let k = 0; k <= nk; k++) {
          const u = k * g;
          if (u < minU) continue;
          if (Math.abs(x - gx) < cupR + funnelHole + 2 && u < cupR + funnelHole + 2) continue;
          const y = yTopOf(sd.U, x, u);
          if (y === NONE) continue;
          if (!found.best || y > found.best.y + 1e-6) found.best = { x, u, y };
        }
      }
      if (found.best) break;
    }
    const best = found.best;
    const holes: Manifold[] = [];
    const openings: { x: number; u: number; y: number }[] = [];
    if (best) {
      const yOut = yTopOf(sd.S, best.x, best.u);
      holes.push(alongY(best.x, best.u, best.y - 0.5, ry1 + 1, funnelHole));
      if (yOut !== NONE) holes.push(alongY(best.x, best.u, yOut - Math.min(2, w * 0.6), yOut + 0.6, funnelHole, funnelR));
      openings.push(best);
    } else {
      warnings.push(`No room for the silicone funnel on side ${sd.name}. Raise the glove thickness.`);
    }

    // Shell vents: flood air out from the openings (it rises or moves
    // sideways); every region it cannot leave gets a vent at its top.
    const nxg = grid.nx, nyg = grid.ny, nkg = nk + 1;
    const fillable = new Uint8Array(nxg * nyg * nkg);
    const cell = (i: number, j: number, k: number) => (k * nyg + j) * nxg + i;
    for (let j = 0; j < nyg; j++) {
      for (let i = 0; i < nxg; i++) {
        const U = sd.U[j * nxg + i];
        if (U === NONE) continue;
        const hits = columnHits[j * nxg + i];
        for (let k = 0; k < nkg; k++) {
          const u = k * g + g / 2;
          if (u > U) break;
          const z = h + sd.sign * u;
          let n = 0;
          for (const hz of hits) if (hz > z) n++;
          if (n % 2 === 0) fillable[cell(i, j, k)] = 1;
        }
      }
    }
    const reached = new Uint8Array(fillable.length);
    const queue: number[] = [];
    const open = (x: number, u: number, y: number) => {
      const i = Math.round((x - grid.x0) / g), k = Math.min(nkg - 1, Math.floor(u / g));
      for (let j = Math.min(nyg - 1, Math.round((y - grid.y0) / g)); j >= 0; j--) {
        const id = cell(i, j, k);
        if (fillable[id]) { if (!reached[id]) { reached[id] = 1; queue.push(id); } break; }
      }
    };
    const flood = () => {
      while (queue.length) {
        const id = queue.pop()!;
        const i = id % nxg, j = Math.floor(id / nxg) % nyg, k = Math.floor(id / (nxg * nyg));
        const nb: [number, number, number][] = [[i - 1, j, k], [i + 1, j, k], [i, j, k - 1], [i, j, k + 1], [i, j - 1, k]];
        for (const [a, b2, c2] of nb) {
          if (a < 0 || b2 < 0 || c2 < 0 || a >= nxg || b2 >= nyg || c2 >= nkg) continue;
          const n = cell(a, b2, c2);
          if (fillable[n] && !reached[n]) { reached[n] = 1; queue.push(n); }
        }
      }
    };
    for (const o of openings) open(o.x, o.u, o.y);
    flood();
    let ventCount = 0;
    let blockedAir = 0;
    for (let round = 0; round < 8; round++) {
      // Highest unreached fillable cell.
      let top = -1, topJ = -1;
      for (let id = 0; id < fillable.length; id++) {
        if (!fillable[id] || reached[id]) continue;
        const j = Math.floor(id / nxg) % nyg;
        if (j > topJ) { topJ = j; top = id; }
      }
      if (top < 0) break;
      // Size of its pocket (cells connected to it, unreached).
      const comp: number[] = [top];
      const seen = new Set<number>([top]);
      for (let q = 0; q < comp.length && comp.length < 200000; q++) {
        const id = comp[q];
        const i = id % nxg, j = Math.floor(id / nxg) % nyg, k = Math.floor(id / (nxg * nyg));
        for (const [a, b2, c2] of [[i - 1, j, k], [i + 1, j, k], [i, j - 1, k], [i, j + 1, k], [i, j, k - 1], [i, j, k + 1]]) {
          if (a < 0 || b2 < 0 || c2 < 0 || a >= nxg || b2 >= nyg || c2 >= nkg) continue;
          const n = cell(a, b2, c2);
          if (fillable[n] && !reached[n] && !seen.has(n)) { seen.add(n); comp.push(n); }
        }
      }
      const ti = top % nxg, tk = Math.floor(top / (nxg * nyg));
      const x = grid.x0 + ti * g, u = tk * g + g / 2, y = grid.y0 + topJ * g;
      // Mark the pocket as handled either way.
      for (const id of comp) reached[id] = 1;
      if (comp.length * g ** 3 < 2) continue;
      // The vent must rise through the shell, not into the model.
      const above = topJ + 1 < nyg ? sd.U[(topJ + 1) * nxg + ti] : NONE;
      if (above !== NONE && above >= u) {
        blockedAir += comp.length * g ** 3;
        continue;
      }
      holes.push(alongY(x, u, y - 0.5, ry1 + 1, sVentR));
      ventCount++;
    }
    if (blockedAir > 5) warnings.push(`Side ${sd.name}: silicone may trap about ${blockedAir.toFixed(0)} mm³ of air under the model while pouring. Pour slowly and tilt the mold.`);
    if (holes.length) shell = shell.subtract(Manifold.union(holes));
    return { sd, cavity, shell, maxS, ventCount };
  });

  // 6. Mold-frame parts. Step band: the parting-face border (not at the sprue
  //    or vents), set back on insert A, raised on insert B.
  const slab = (cs: CrossSection, y0: number, y1: number) => cs.extrude(y1 - y0).rotate([90, 0, 0]).translate([0, y1, dz]);
  const bandOut = Math.sqrt(Math.max(0, t * t - s * s)) - 0.8;
  const b = Math.max(1, Math.min(3, bandOut - 2));
  let band = section.offset(bandOut, 'Round', 2, 48).subtract(section.offset(bandOut - b, 'Round', 2, 48));
  const cut = (x: number, y: number, half: number) => CrossSection.square([2 * half, ry1 - y + 1]).translate([x - half, y]);
  band = band.subtract(cut(gx, gy - b, cupR + b));
  for (const v of inPlaneVents) band = band.subtract(cut(v[0], v[1] - b, vr + b));
  const g2 = BOX.insertGroove;
  const rect = CrossSection.union([
    CrossSection.square([rx1 - rx0, ry1 - ry0]).translate([rx0, ry0]),
    CrossSection.square([rx1 - rx0 - 4, g2 + 0.01]).translate([rx0 + 2, ry0 - g2]),
  ]);
  const lipA = slab(band, -T / 2, -T / 2 + s);
  const pinD = BOX.glovePinDia;
  const pinPts: [number, number][] = [];
  {
    const p = params.flangeWidth / 2;
    const xs = (a: number, z: number) => {
      const n = Math.max(1, Math.ceil((z - a) / 40));
      return Array.from({ length: n + 1 }, (_, i) => a + ((z - a) * i) / n);
    };
    for (const x of xs(rx0 + p, rx1 - p)) { pinPts.push([x, ry0 + p]); pinPts.push([x, ry1 - p]); }
    const ys = xs(ry0 + p, ry1 - p);
    for (const y of ys.slice(1, -1)) { pinPts.push([rx0 + p, y]); pinPts.push([rx1 - p, y]); }
  }
  const pins = pinPts.filter(([x, y]) => {
    if (y > gy && Math.abs(x - gx) < cupR + pinD + 4) return false;
    return inPlaneVents.every((v) => !(y > v[1] && Math.abs(x - v[0]) < vr + pinD + 3));
  });
  const pinLen = T + 2 * F + 4;
  const pinHoles = pins.length
    ? Manifold.union(pins.map(([x, y]) => Manifold.cylinder(pinLen + 4, pinD / 2 + c, pinD / 2 + c, 24, true).rotate([90, 0, 0]).translate([x, 0, y + dz])))
    : null;
  const minus = (m: Manifold, ...cuts: (Manifold | null)[]) => cuts.reduce<Manifold>((acc, k) => (k ? acc.subtract(k) : acc), m);

  let insertA = slab(rect, -T / 2, 0).subtract(lipA);
  let insertB = slab(rect, 0, T / 2).add(slab(band, T / 2, T / 2 + s));
  insertA = minus(insertA, pinHoles);
  insertB = minus(insertB, pinHoles);
  const partA = insertA.add(pieceA), partB = insertB.add(pieceB);

  const sideParts = built.map(({ sd, cavity, shell }) => {
    const cav = localToMold(cavity, sd.name);
    let glove = cav.subtract(piece[sd.name]);
    if (sd.name === 'A') glove = glove.add(lipA);
    else glove = glove.subtract(insertB);
    const sh = minus(localToMold(shell, sd.name).subtract(piece[sd.name]), pinHoles);
    return { glove, shell: sh };
  });
  const [{ glove: gloveA, shell: shellA }, { glove: gloveB, shell: shellB }] = sideParts;

  // 7. Base plate with the groove for the inserts' bottom tab.
  const yNeg = T / 2 + built[0].maxS + 4, yPos = T / 2 + built[1].maxS + 4;
  const plateT = BOX.plateThickness;
  const groove = Manifold.cube([rx1 - rx0 - 4 + 2 * c, T + 2 * c, g2 + c + 0.01]).translate([rx0 + 2 - c, -T / 2 - c, -(g2 + c)]);
  const plate = Manifold.cube([rx1 - rx0 + 8, yNeg + yPos, plateT]).translate([rx0 - 4, -yNeg, -plateT]).subtract(groove);
  const pin = Manifold.cylinder(pinLen, pinD / 2, pinD / 2, 24);

  // 8. Volumes and checks.
  const gloveVolA = gloveA.volume(), gloveVolB = gloveB.volume();
  const siliconeVolume = gloveVolA + gloveVolB;
  const collisions: MoldReport['collisions'] = [];
  // Only the zones where parts meet: around the insert plane and the base plate.
  // (Glove and shell share one surface by construction.)
  const nearInsert = (m: Manifold) => m.trimByPlane([0, 1, 0], -T / 2 - s - 1).trimByPlane([0, -1, 0], -(T / 2 + s + 1));
  const nearPlate = (m: Manifold) => m.trimByPlane([0, 0, -1], -1);
  const pairs: [string, Manifold, string, Manifold][] = [
    ['insert A', nearInsert(partA), 'insert B', nearInsert(partB)],
    ['shell A', nearInsert(shellA), 'insert A', nearInsert(partA)],
    ['shell B', nearInsert(shellB), 'insert B', nearInsert(partB)],
    ['shell A', nearInsert(shellA), 'insert B', nearInsert(partB)],
    ['shell B', nearInsert(shellB), 'insert A', nearInsert(partA)],
    ['base plate', plate, 'insert A', nearPlate(partA)],
    ['base plate', plate, 'insert B', nearPlate(partB)],
    ['base plate', plate, 'shell A', nearPlate(shellA)],
    ['base plate', plate, 'shell B', nearPlate(shellB)],
  ];
  for (const [na, a, nb, bm] of pairs) {
    const v = a.intersect(bm).volume();
    if (v > 0.05) collisions.push({ a: na, b: nb, volume: v });
  }
  if (collisions.length) warnings.push(`Some parts overlap (${collisions.map((x) => `${x.a} / ${x.b}`).join(', ')}). Please report this model.`);
  if (t < 4) warnings.push('A glove thinner than 4 mm tears easily.');
  if (pins.length < 4) warnings.push('Few alignment pins fit on the flanges. Raise "Flange width".');

  // 9. Scene and files.
  const scene: SceneItem[] = [
    { id: 'plate', role: 'plate', mesh: toMeshData(plate), explode: [0, 0, -1] },
    { id: 'insertA', role: 'insert', mesh: toMeshData(insertA), explode: [0, 0, 0] },
    { id: 'insertB', role: 'insert', mesh: toMeshData(insertB), explode: [0, 0, 0] },
    { id: 'masterA', role: 'master', mesh: toMeshData(masterA), explode: [0, 0, 0] },
    { id: 'masterB', role: 'master', mesh: toMeshData(masterB), explode: [0, 0, 0] },
    { id: 'rodsA', role: 'rods', mesh: toMeshData(rodsA), explode: [0, 0, 0] },
    { id: 'rodsB', role: 'rods', mesh: toMeshData(rodsB), explode: [0, 0, 0] },
    { id: 'shellA', role: 'wall', mesh: toMeshData(shellA), explode: [0, -1.2, 0] },
    { id: 'shellB', role: 'wall', mesh: toMeshData(shellB), explode: [0, 1.2, 0] },
    { id: 'siliconeA', role: 'silicone', mesh: toMeshData(gloveA), explode: [0, -0.6, 0] },
    { id: 'siliconeB', role: 'silicone', mesh: toMeshData(gloveB), explode: [0, 0.6, 0] },
  ];
  const files: PrintFile[] = [
    { id: 'plate', name: 'Base plate', file: 'base-plate.stl', count: 1, mesh: toPrintBed(toMeshData(plate)), volume: plate.volume() },
    { id: 'insertA', name: 'Insert A (model half, set-back border)', file: 'insert-A.stl', count: 1, mesh: toPrintBed(toMeshData(partA.rotate([-90, 0, 0]))), volume: partA.volume() },
    { id: 'insertB', name: 'Insert B (model half, raised border)', file: 'insert-B.stl', count: 1, mesh: toPrintBed(toMeshData(partB.rotate([90, 0, 0]))), volume: partB.volume() },
    // Shells print with the flat flange face on the bed.
    { id: 'shellA', name: 'Shell A', file: 'shell-A.stl', count: 1, mesh: toPrintBed(toMeshData(shellA.rotate([-90, 0, 0]))), volume: shellA.volume() },
    { id: 'shellB', name: 'Shell B', file: 'shell-B.stl', count: 1, mesh: toPrintBed(toMeshData(shellB.rotate([90, 0, 0]))), volume: shellB.volume() },
  ];
  if (pins.length) files.push({ id: 'pin', name: 'Alignment pin', file: 'pin.stl', count: pins.length, mesh: toPrintBed(toMeshData(pin)), volume: pin.volume() });

  const moldPt = (p: Vec3): Vec3 => [p[0], -(p[2] - h) + (p[2] >= h ? -T / 2 : T / 2), p[1] + dz];
  const vents: Vent[] = ventPts.map((p) => {
    const m = moldPt(p);
    return { point: m, drop: [m[0], m[1], ry1 + dz], routed: false };
  });
  const plasticVolume = files.reduce((sum, f) => sum + f.volume * f.count, 0);
  const siliconeGrams = (siliconeVolume / 1000) * params.siliconeDensity;
  const plasticGrams = (plasticVolume / 1000) * params.plasticDensity;
  const height = ry1 - ry0;
  const report: MoldReport = {
    style: 'glove',
    mode: 'sprue',
    lift: 0,
    gate: [gx, 0, gy + dz],
    vents,
    shape: 'box',
    innerSize: [rx1 - rx0, height],
    partingHeight: h,
    fillHeight: height,
    fillHeights: [height],
    step: { depth: s, width: b },
    wallHeight: height,
    sceneSize: [rx1 - rx0 + 40, yNeg + yPos + 40, height + 10],
    siliconeVolume,
    siliconeGrams,
    siliconeCost: (siliconeGrams / 1000) * params.siliconePrice,
    plasticVolume,
    plasticGrams,
    plasticCost: (plasticGrams / 1000) * params.plasticPrice,
    airPockets: air.pockets,
    airVoxel: air.voxel,
    collisions,
    warnings,
    pours: [
      { name: 'Glove A', volume: gloveVolA },
      { name: 'Glove B', volume: gloveVolB },
    ],
    pins: pins.length,
    shellVents: built.map((x) => x.ventCount),
  };
  return { scene, files, report };
}
