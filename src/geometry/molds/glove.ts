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
/** Radius of the rounding of the glove's outside (shell cavity), mm. */
const ROUNDING = 4;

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

/** Ball erosion: out(p) = min over |d| <= r of src(p + d) - sqrt(r² - d²); next to a cell without a value there is none. */
function erode(grid: Grid, src: Float32Array, r: number): Float32Array {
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
      if (src[j * nx + i] === NONE) continue;
      let best = Infinity;
      for (let o = 0; o < offs.length; o += 3) {
        const ii = i + offs[o], jj = j + offs[o + 1];
        const v = ii < 0 || jj < 0 || ii >= nx || jj >= ny ? NONE : src[jj * nx + ii];
        if (v === NONE) { best = NONE; break; }
        const c = v - offs[o + 2];
        if (c < best) best = c;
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
    const U0 = dilate(grid, name === 'A' ? MA : MB, t);
    for (let k = 0; k < N; k++) if (U0[k] <= 0) U0[k] = NONE;
    // Round off the cavity (a ball closing): fills creases and notches, so the
    // glove has no corners that catch when it goes into or out of the shell.
    // It never gets thinner than the set thickness.
    const U = erode(grid, dilate(grid, U0, ROUNDING), ROUNDING);
    for (let k = 0; k < N; k++) {
      if (U0[k] !== NONE && (U[k] === NONE || U[k] < U0[k])) U[k] = U0[k];
      if (U[k] !== NONE && U[k] <= 0) U[k] = NONE;
    }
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
  const dz = -ry0; // rectangle bottom on the table (z' = 0)
  const toMold = (m: Manifold, dy: number) => m.translate([0, 0, -h]).rotate([90, 0, 0]).translate([0, dy, dz]);
  const localToMold = (m: Manifold, name: 'A' | 'B') =>
    name === 'A' ? m.rotate([90, 0, 0]).translate([0, -T / 2, dz]) : m.rotate([90, 0, 0]).mirror([0, 1, 0]).translate([0, T / 2, dz]);
  const [above, below] = masterPlus.splitByPlane([0, 0, 1], h);
  const pieceA = toMold(above, -T / 2), pieceB = toMold(below, T / 2);
  const rodsOnly = rods.subtract(master);
  const masterA = toMold(master.trimByPlane([0, 0, 1], h), -T / 2), masterB = toMold(master.trimByPlane([0, 0, -1], -h), T / 2);
  const rodsA = toMold(rodsOnly.trimByPlane([0, 0, 1], h), -T / 2), rodsB = toMold(rodsOnly.trimByPlane([0, 0, -1], -h), T / 2);
  // The generated glove is only for the view and the silicone volume (the real
  // glove forms on the printed model), so big models use a simplified copy for it.
  const bigModel = placedMaster.indices.length / 3 > 150000;
  const [liteAbove, liteBelow] = bigModel ? master.simplify(0.05).add(rods).splitByPlane([0, 0, 1], h) : [above, below];
  const litePiece = { A: bigModel ? toMold(liteAbove, -T / 2) : pieceA, B: bigModel ? toMold(liteBelow, T / 2) : pieceB };
  // Only the channel rods reach into the shells (the model sits inside the glove).
  const sideRods = { A: rodsA, B: rodsB };

  // 5. Shells (local frame of each side). Everything added to a shell is a
  //    column that reaches the flat back (u = back), so a shell prints back
  //    down, cavity open to the top, without supports, and stands straight.
  const alongY = (x: number, u: number, y0: number, y1: number, r0: number, r1 = r0) =>
    Manifold.cylinder(Math.max(0.01, y1 - y0), r0, r1, 24).rotate([-90, 0, 0]).translate([x, y0, u]);
  const funnelR = params.funnelDia / 2, funnelHole = Math.max(3.5, funnelR * 0.55);
  const funnelH = 12, funnelOut = funnelR + 2;
  const sVentR = BOX.gloveVentDia / 2;
  const bossTop = ry1 - BOX.cupHeight - 2;
  const ribT = 2, wallT = 2;
  // Bolt positions along the flanges (M4), and the rib grid laid out through
  // them: every bolt sits in a full-depth boss where a rib along X crosses a
  // rib along Y, so the clamping load goes straight into the ribs and walls.
  const boltD = BOX.glovePinDia, bossR = boltD / 2 + 3;
  const boltPts: [number, number][] = [];
  const ribXs: number[] = [], ribYs: number[] = [];
  {
    const p = params.flangeWidth / 2;
    const xs = (a: number, z: number) => {
      const n = Math.max(1, Math.ceil((z - a) / 40));
      return Array.from({ length: n + 1 }, (_, i) => a + ((z - a) * i) / n);
    };
    const bx = xs(rx0 + p, rx1 - p), by = xs(ry0 + p, ry1 - p);
    for (const x of bx) { boltPts.push([x, ry0 + p]); boltPts.push([x, ry1 - p]); }
    for (const y of by.slice(1, -1)) { boltPts.push([rx0 + p, y]); boltPts.push([rx1 - p, y]); }
    // Ribs through the bolts, plus one between two bolts when they are far apart.
    const withMid = (v: number[]) => v.flatMap((a, i) => (i && a - v[i - 1] > 24 ? [(a + v[i - 1]) / 2, a] : [a]));
    ribXs.push(...withMid(bx));
    ribYs.push(...withMid(by));
  }
  const gripSpacing = 20;
  const funnelXs: number[] = [];

  const built = sides.map((sd) => {
    let maxU = 0, back = Math.max(F, cupR + 3);
    let si0 = grid.nx, si1 = 0, sj0 = grid.ny, sj1 = 0;
    for (let k = 0; k < N; k++) {
      if (sd.U[k] > maxU) maxU = sd.U[k];
      if (sd.S[k] === NONE) continue;
      if (sd.S[k] > back) back = sd.S[k];
      const i = k % grid.nx, j = Math.floor(k / grid.nx);
      si0 = Math.min(si0, i); si1 = Math.max(si1, i); sj0 = Math.min(sj0, j); sj1 = Math.max(sj1, j);
    }
    back = Math.ceil(back + 0.5);
    // Column: a cylinder along y at height u, filled out to the back.
    const column = (x: number, u: number, y0: number, y1: number, r0: number, r1 = r0) =>
      Manifold.hull([alongY(x, u, y0, y1, r0, r1), alongY(x, back, y0, y1, r0, r1)]);

    // Silicone funnel: at the highest point of the cavity, with room above
    // the top edge clear of the cast pour cup.
    const nk = Math.max(1, Math.ceil(maxU / g));
    const clearCup = (x: number, u: number) =>
      (Math.abs(x - gx) >= cupR + 3 + funnelOut + 1 || u - funnelOut >= cupR + 4) &&
      inPlaneVents.every((v) => Math.abs(x - v[0]) >= vr + funnelOut + 1 || u - funnelOut >= vr + 1);
    const found: { best: { x: number; u: number; y: number } | null } = { best: null };
    for (const strict of [true, false]) {
      for (let i = 0; i < grid.nx; i++) {
        const x = grid.x0 + i * g;
        if (x - funnelOut < rx0 + wallT || x + funnelOut > rx1 - wallT) continue;
        for (let k = 0; k <= nk; k++) {
          const u = k * g;
          if (u < funnelHole + 1 || (strict && !clearCup(x, u))) continue;
          const y = yTopOf(sd.U, x, u);
          if (y === NONE) continue;
          if (!found.best || y > found.best.y + 1e-6) found.best = { x, u, y };
        }
      }
      if (found.best) break;
    }
    const best = found.best;

    // Grip: rails along the pull direction at the rim of the cavity, each a
    // round bead on a thin neck tied to the shell wall (a soft ~1 mm undercut
    // the silicone snaps over). Being straight along the pull, they print
    // without supports whether the shell lies on its back or on its flange.
    const U = sd.U;
    const pinSolids: Manifold[] = [];
    if (params.gloveGrip) {
      const r = t >= 6 ? 2 : Math.max(1, (t - 2) / 2);
      const neckGap = 1, railL = Math.min(6, maxU);
      // Rim cells: inside the cavity, next to a cell outside it.
      const rim: [number, number][] = [];
      let cx = 0, cy = 0, n = 0;
      for (let j = sj0; j <= sj1; j++) {
        for (let i = si0; i <= si1; i++) {
          if (U[j * grid.nx + i] === NONE) continue;
          cx += i; cy += j; n++;
          const out = (ii: number, jj: number) => ii < 0 || jj < 0 || ii >= grid.nx || jj >= grid.ny || U[jj * grid.nx + ii] === NONE;
          if (out(i - 1, j) || out(i + 1, j) || out(i, j - 1) || out(i, j + 1)) rim.push([i, j]);
        }
      }
      cx /= n || 1; cy /= n || 1;
      rim.sort((p1, p2) => Math.atan2(p1[1] - cy, p1[0] - cx) - Math.atan2(p2[1] - cy, p2[0] - cx));
      let last: [number, number] | null = null;
      const R3 = Math.round(3 / g);
      for (const [i, j] of rim) {
        const x = grid.x0 + i * g, y = grid.y0 + j * g;
        if (last && Math.hypot(x - last[0], y - last[1]) < gripSpacing) continue;
        if (Math.abs(x - gx) < cupR + 6 && y > gy - 6) continue;
        if (best && Math.abs(x - best.x) < funnelOut + 5 && y > best.y - 6) continue;
        // Inward direction: towards the middle of the nearby cavity cells.
        let mx = 0, my = 0, m = 0;
        for (let dj = -R3; dj <= R3; dj++) {
          for (let di = -R3; di <= R3; di++) {
            const ii = i + di, jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= grid.nx || jj >= grid.ny || U[jj * grid.nx + ii] === NONE) continue;
            mx += di; my += dj; m++;
          }
        }
        const len = Math.hypot(mx, my);
        if (!m || len < 1e-6) continue;
        const nxi = mx / len, nyi = my / len;
        const bx = x + nxi * (neckGap + r), by = y + nyi * (neckGap + r);
        const profile = CrossSection.union([
          CrossSection.circle(r, 24).translate([bx, by]),
          CrossSection.hull([CrossSection.circle(r / 2, 12).translate([x - nxi * 1.5, y - nyi * 1.5]), CrossSection.circle(r / 2, 12).translate([bx, by])]),
        ]);
        pinSolids.push(profile.extrude(railL));
        last = [x, y];
      }
    }

    // Bosses where this shell gets a bolt hole (not at the pour cup, this
    // side's funnel or in-plane vents).
    const bossPts = boltPts.filter(([x, y]) =>
      !(y > gy && Math.abs(x - gx) < cupR + boltD + 5) &&
      !(best && y > ry1 - params.flangeWidth && Math.abs(x - best.x) < funnelOut + boltD + 2) &&
      inPlaneVents.every((v) => !(y > v[1] && Math.abs(x - v[0]) < vr + boltD + 3)));
    // Shell height field: dome, flange plate, perimeter wall, ribs and bolt bosses to the back.
    const SH = new Float32Array(N).fill(NONE);
    for (let k = 0; k < N; k++) {
      const x = grid.x0 + (k % grid.nx) * g, y = grid.y0 + Math.floor(k / grid.nx) * g;
      if (x < rx0 - 1e-6 || x > rx1 + 1e-6 || y < ry0 - 1e-6 || y > ry1 + 1e-6) continue;
      let v = Math.max(sd.S[k], F);
      const edge = Math.min(x - rx0, rx1 - x, y - ry0, ry1 - y) < wallT;
      const rib = ribXs.some((r) => Math.abs(x - r) < ribT / 2) || ribYs.some((r) => Math.abs(y - r) < ribT / 2);
      const boss = bossPts.some(([bx, by]) => (x - bx) ** 2 + (y - by) ** 2 <= bossR * bossR);
      if (edge || rib || boss) v = back;
      SH[k] = v;
    }
    const ri0 = Math.max(0, Math.floor((rx0 - grid.x0) / g)), ri1 = Math.min(grid.nx - 1, Math.ceil((rx1 - grid.x0) / g));
    const rj0 = Math.max(0, Math.floor((ry0 - grid.y0) / g)), rj1 = Math.min(grid.ny - 1, Math.ceil((ry1 - grid.y0) / g));
    const shellBody = fromMeshData(wasm, heightSlab(grid, SH, ri0, ri1, rj0, rj1, -0.5, -1));

    // Cavity reaching below the plane (to cut the shell cleanly).
    si0 = Math.max(0, si0 - 1); sj0 = Math.max(0, sj0 - 1);
    si1 = Math.min(grid.nx - 1, si1 + 1); sj1 = Math.min(grid.ny - 1, sj1 + 1);
    const cavitySub = fromMeshData(wasm, heightSlab(grid, U, si0, si1, sj0, sj1, -0.5, -1));
    const cavity = cavitySub.trimByPlane([0, 0, 1], 0);

    const adds: Manifold[] = [
      column(gx, 0, gy, bossTop + 0.01, sprueR + 3),
      column(gx, 0, bossTop, ry1, cupR + 3),
    ];
    const holes: Manifold[] = [];
    const openings: { x: number; u: number; y: number }[] = [];
    if (best) {
      adds.push(column(best.x, best.u, best.y, ry1, funnelHole + 2.5));
      adds.push(column(best.x, best.u, ry1 - 0.01, ry1 + funnelH, funnelHole + 2.5, funnelOut));
      holes.push(alongY(best.x, best.u, best.y - 0.5, ry1 + 0.01, funnelHole));
      holes.push(alongY(best.x, best.u, ry1, ry1 + funnelH + 0.1, funnelHole, funnelR));
      openings.push(best);
      funnelXs.push(best.x);
    } else {
      warnings.push(`No room for the silicone funnel on side ${sd.name}. Raise the glove thickness.`);
    }
    let shell = Manifold.union([shellBody, ...adds])
      .trimByPlane([0, 0, 1], 0)
      .trimByPlane([0, 0, -1], -back)
      .subtract(cavitySub);
    const pins = pinSolids.length ? Manifold.union(pinSolids).intersect(cavitySub) : null;
    if (pins) shell = shell.add(pins);

    // Shell vents: flood air out from the openings (it rises or moves
    // sideways); every region it cannot leave gets a vent at its top.
    const nxg = grid.nx, nyg = grid.ny, nkg = nk + 1;
    const fillable = new Uint8Array(nxg * nyg * nkg);
    const cell = (i: number, j: number, k: number) => (k * nyg + j) * nxg + i;
    for (let j = 0; j < nyg; j++) {
      for (let i = 0; i < nxg; i++) {
        const top = U[j * nxg + i];
        if (top === NONE) continue;
        const hits = columnHits[j * nxg + i];
        for (let k = 0; k < nkg; k++) {
          const u = k * g + g / 2;
          if (u > top) break;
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
      let topId = -1, topJ = -1;
      for (let id = 0; id < fillable.length; id++) {
        if (!fillable[id] || reached[id]) continue;
        const j = Math.floor(id / nxg) % nyg;
        if (j > topJ) { topJ = j; topId = id; }
      }
      if (topId < 0) break;
      const comp: number[] = [topId];
      const seen = new Set<number>([topId]);
      for (let q = 0; q < comp.length && comp.length < 200000; q++) {
        const id = comp[q];
        const i = id % nxg, j = Math.floor(id / nxg) % nyg, k = Math.floor(id / (nxg * nyg));
        for (const [a, b2, c2] of [[i - 1, j, k], [i + 1, j, k], [i, j - 1, k], [i, j + 1, k], [i, j, k - 1], [i, j, k + 1]]) {
          if (a < 0 || b2 < 0 || c2 < 0 || a >= nxg || b2 >= nyg || c2 >= nkg) continue;
          const n = cell(a, b2, c2);
          if (fillable[n] && !reached[n] && !seen.has(n)) { seen.add(n); comp.push(n); }
        }
      }
      const ti = topId % nxg, tk = Math.floor(topId / (nxg * nyg));
      const x = grid.x0 + ti * g, u = tk * g + g / 2, y = grid.y0 + topJ * g;
      for (const id of comp) reached[id] = 1;
      if (comp.length * g ** 3 < 2) continue;
      const above = topJ + 1 < nyg ? U[(topJ + 1) * nxg + ti] : NONE;
      if (above !== NONE && above >= u) {
        blockedAir += comp.length * g ** 3;
        continue;
      }
      holes.push(alongY(x, u, y - 0.5, ry1 + 1, sVentR));
      ventCount++;
    }
    if (blockedAir > 5) warnings.push(`Side ${sd.name}: silicone may trap about ${blockedAir.toFixed(0)} mm³ of air under the model while pouring. Pour slowly and tilt the mold.`);
    if (holes.length) shell = shell.subtract(Manifold.union(holes));
    return { sd, cavity, shell, pins, back, ventCount, grips: pinSolids.length };
  });

  // 6. Mold-frame parts.
  const slab = (cs: CrossSection, y0: number, y1: number) => cs.extrude(y1 - y0).rotate([90, 0, 0]).translate([0, y1, dz]);
  // Step: one step on the parting faces. From the model's outline out to an
  // offset line the parting face is the plane of the cut (a plateau round the
  // model); at the offset line a perpendicular wall; outside it a single plane,
  // shifted by the step depth, out to the edge of the parts. On side A the
  // plateau stands proud (insert A is lowered outside it, and glove A and
  // shell A reach down to the lower plane); on side B it is a matching recess.
  const footRows = (test: (k: number) => boolean) => {
    const rows: CrossSection[] = [];
    for (let j = 0; j < grid.ny; j++) {
      let start = -1;
      for (let i = 0; i <= grid.nx; i++) {
        const inside = i < grid.nx && test(j * grid.nx + i);
        if (inside && start < 0) start = i;
        if (!inside && start >= 0) {
          rows.push(CrossSection.square([(i - start) * g, g]).translate([grid.x0 + (start - 0.5) * g, grid.y0 + (j - 0.5) * g]));
          start = -1;
        }
      }
    }
    return CrossSection.union(rows);
  };
  // Where glove A meets the parting plane (else it is shell A's flange).
  const footA = footRows((k) => sides[0].U[k] !== NONE);
  const stepW = Math.max(2, Math.min(4, t - 2));
  const cut = (x: number, y: number, half: number) => CrossSection.square([2 * half, ry1 - y + 1]).translate([x - half, y]);
  // The plateau, plus strips along the sprue and in-plane vents (their half
  // rods are printed on the inserts, so the face under them stays level).
  let plateau = section.offset(stepW, 'Round', 2, 48).add(cut(gx, gy - 3, sprueR + 1.5));
  for (const v of inPlaneVents) plateau = plateau.add(cut(v[0], v[1] - 2, vr + 1.5));
  const rect = CrossSection.square([rx1 - rx0, ry1 - ry0]).translate([rx0, ry0]);
  const outer = rect.subtract(plateau);
  const lipA = slab(outer, -T / 2, -T / 2 + s); // taken off insert A
  const skirtA = slab(outer.intersect(footA), -T / 2, -T / 2 + s); // glove A reaches down here
  const flangeA = slab(outer.subtract(footA), -T / 2, -T / 2 + s); // shell A's flange reaches down here
  const raisedB = slab(outer, T / 2, T / 2 + s); // added to insert B

  // Bolt holes (M4) through the flanges and inserts (positions above).
  const bolts = boltPts.filter(([x, y]) => {
    if (y > gy && Math.abs(x - gx) < cupR + boltD + 5) return false;
    if (funnelXs.some((fx) => y > ry1 - params.flangeWidth && Math.abs(x - fx) < funnelOut + boltD + 2)) return false;
    return inPlaneVents.every((v) => !(y > v[1] && Math.abs(x - v[0]) < vr + boltD + 3));
  });
  const backMax = Math.max(built[0].back, built[1].back);
  const boltHoles = bolts.length
    ? Manifold.union(bolts.map(([x, y]) => Manifold.cylinder(T + 2 * backMax + 10, boltD / 2 + c, boltD / 2 + c, 24, true).rotate([90, 0, 0]).translate([x, 0, y + dz])))
    : null;
  const minus = (m: Manifold, ...cuts: (Manifold | null)[]) => cuts.reduce<Manifold>((acc, k) => (k ? acc.subtract(k) : acc), m);

  const insertA = minus(slab(rect, -T / 2, 0).subtract(lipA), boltHoles);
  const insertB = minus(slab(rect, 0, T / 2).add(raisedB), boltHoles);
  const partA = insertA.add(pieceA), partB = insertB.add(pieceB);

  const sideParts = built.map(({ sd, cavity, shell, pins }) => {
    const cav = localToMold(cavity, sd.name);
    let glove = cav.subtract(litePiece[sd.name]);
    if (sd.name === 'A') glove = glove.add(skirtA);
    else glove = glove.subtract(insertB);
    if (pins) glove = glove.subtract(localToMold(pins, sd.name));
    let sh = localToMold(shell, sd.name).subtract(sideRods[sd.name]);
    if (sd.name === 'A') sh = sh.add(flangeA);
    else sh = sh.subtract(raisedB);
    sh = minus(sh, boltHoles);
    return { glove, shell: sh };
  });
  const [{ glove: gloveA, shell: shellA }, { glove: gloveB, shell: shellB }] = sideParts;

  // 7. Volumes and checks.
  const gloveVolA = gloveA.volume(), gloveVolB = gloveB.volume();
  const siliconeVolume = gloveVolA + gloveVolB;
  const collisions: MoldReport['collisions'] = [];
  const nearInsert = (m: Manifold) => m.trimByPlane([0, 1, 0], -T / 2 - s - 1).trimByPlane([0, -1, 0], -(T / 2 + s + 1));
  const pairs: [string, Manifold, string, Manifold][] = [
    ['insert A', nearInsert(insertA), 'insert B', nearInsert(insertB)],
    ['shell A', nearInsert(shellA), 'insert A', nearInsert(insertA)],
    ['shell B', nearInsert(shellB), 'insert B', nearInsert(insertB)],
    ['shell A', nearInsert(shellA), 'insert B', nearInsert(insertB)],
    ['shell B', nearInsert(shellB), 'insert A', nearInsert(insertA)],
  ];
  for (const [na, a, nb, bm] of pairs) {
    const v = a.intersect(bm).volume();
    if (v > 0.05) collisions.push({ a: na, b: nb, volume: v });
  }
  if (collisions.length) warnings.push(`Some parts overlap (${collisions.map((x) => `${x.a} / ${x.b}`).join(', ')}). Please report this model.`);
  if (t < 4) warnings.push('A glove thinner than 4 mm tears easily.');
  if (bolts.length < 4) warnings.push('Few bolt holes fit on the flanges. Raise "Flange width".');

  // 8. Scene and files.
  const scene: SceneItem[] = [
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
    { id: 'insertA', name: 'Insert A (model half, set-back rim)', file: 'insert-A.stl', count: 1, mesh: toPrintBed(toMeshData(partA.rotate([-90, 0, 0]))), volume: partA.volume() },
    { id: 'insertB', name: 'Insert B (model half, raised rim)', file: 'insert-B.stl', count: 1, mesh: toPrintBed(toMeshData(partB.rotate([90, 0, 0]))), volume: partB.volume() },
    // Shells print on their flat ribbed back, cavity facing up.
    { id: 'shellA', name: 'Shell A', file: 'shell-A.stl', count: 1, mesh: toPrintBed(toMeshData(shellA.rotate([90, 0, 0]))), volume: shellA.volume() },
    { id: 'shellB', name: 'Shell B', file: 'shell-B.stl', count: 1, mesh: toPrintBed(toMeshData(shellB.rotate([-90, 0, 0]))), volume: shellB.volume() },
  ];

  const moldPt = (p: Vec3): Vec3 => [p[0], -(p[2] - h) + (p[2] >= h ? -T / 2 : T / 2), p[1] + dz];
  const vents: Vent[] = ventPts.map((p) => {
    const m = moldPt(p);
    return { point: m, drop: [m[0], m[1], ry1 + dz], routed: false };
  });
  const plasticVolume = files.reduce((sum, f) => sum + f.volume * f.count, 0);
  const siliconeGrams = (siliconeVolume / 1000) * params.siliconeDensity;
  const plasticGrams = (plasticVolume / 1000) * params.plasticDensity;
  const height = ry1 - ry0;
  const depth = T + built[0].back + built[1].back;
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
    step: { depth: s, width: stepW },
    wallHeight: height,
    sceneSize: [rx1 - rx0 + 30, depth + 40, height + funnelH + 10],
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
    pins: bolts.length,
    // Through both bosses and the inserts, plus washers and nut.
    boltLength: Math.ceil((T + built[0].back + built[1].back + 8) / 5) * 5,
    shellVents: built.map((x) => x.ventCount),
    grips: built.map((x) => x.grips),
  };
  return { scene, files, report };
}
