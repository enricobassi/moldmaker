import type { ManifoldToplevel, Manifold, CrossSection } from 'manifold-3d/manifold';
import type { MeshData } from '../types';
import { fromMeshData, toMeshData } from '../manifold';
import { ZColumnIndex } from '../raycast';
import { findVentPoints, type Vec3, type Vent } from '../features/channels';
import { checkAirTraps } from '../features/airtrap';
import { heightCost } from '../parting';
import { BOX, type BoxMoldParams } from './params';
import { buildHousing, type HousingOutline } from './housing';
import { toPrintBed, type MoldResult, type MoldReport, type PrintFile, type SceneItem } from './box';

/**
 * Two-part silicone box mold with a vertical parting insert.
 *
 * The master (standing on z = 0) is split by the horizontal parting plane
 * z = h. Each half is printed lying flat on its own thin plate (insert A and
 * insert B), together with its half of the runner and of the vents. The two
 * plates are glued back to back and stand upright in the same box as the
 * one-piece mold (base plate, two walls, clips), held by a groove in the base
 * plate and slots in the walls. Silicone is poured on both sides at once.
 *
 * Mold frame: the parting plane becomes the vertical plane through the insert
 * (normal Y) and the model's +Y (the runner side) points up, so the pour cup
 * ends at the silicone surface. Half A (above h) is on the -Y side.
 *
 * Alignment: on the bottom and both sides (not the top, where the runner
 * opens) the insert's border band is shifted towards B by the step depth.
 * Silicone A gets a lip around three sides and silicone B a matching recess.
 */

const tmpl = (v: number) => v.toFixed(0);

/**
 * Height of the parting plane: the fewest undercuts (see parting.ts), then the
 * widest cross-section among those, snapped to a large horizontal face nearby.
 */
export function autoPartingHeight(master: Manifold, mesh: MeshData): number {
  const bb = master.boundingBox();
  const H = bb.max[2] - bb.min[2];
  const lo = bb.min[2] + 0.05 * H, hi = bb.min[2] + 0.95 * H;
  const hc = heightCost(mesh, [0, 0, 1]);
  const n = 64;
  const zs = Array.from({ length: n + 1 }, (_, i) => lo + ((hi - lo) * i) / n);
  const costs = zs.map((z) => hc.cost(z));
  const minCost = Math.min(...costs);
  let best = (lo + hi) / 2, bestArea = -1;
  zs.forEach((z, i) => {
    if (costs[i] > minCost + 0.002 * hc.totalArea) return;
    const a = master.slice(z).area();
    const mid = Math.abs(z - (lo + hi) / 2);
    if (a > bestArea * 1.001 || (Math.abs(a - bestArea) <= bestArea * 0.001 && mid < Math.abs(best - (lo + hi) / 2))) {
      best = z;
      bestArea = a;
    }
  });
  // Horizontal faces: splitting exactly there avoids thin slivers.
  const planes = new Map<number, number>();
  const { positions: p, indices: idx } = mesh;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!len || Math.abs(nz) / len < 0.999) continue;
    const key = Math.round(p[a + 2] * 100) / 100;
    planes.set(key, (planes.get(key) ?? 0) + len / 2);
  }
  let snap = best, snapDist = 1.5;
  for (const [z, area] of planes) {
    if (z <= lo || z >= hi || area < 0.05 * bestArea || hc.cost(z) > hc.cost(best) + 0.002 * hc.totalArea) continue;
    const d = Math.abs(z - best);
    if (d <= snapDist) { snap = z; snapDist = d; }
  }
  return snap;
}

export function buildTwoPartMold(wasm: ManifoldToplevel, placedMaster: MeshData, params: BoxMoldParams): MoldResult {
  const { Manifold, CrossSection } = wasm;
  const warnings: string[] = [];
  const master = fromMeshData(wasm, placedMaster);
  const bb = master.boundingBox();
  const Hm = bb.max[2], Zm = bb.min[2];
  const h = Math.min(Hm - 0.5, Math.max(Zm + 0.5, params.partingHeight ?? autoPartingHeight(master, placedMaster)));
  const t = params.siliconeSide;
  const c = params.clearance;
  const w = params.wall;

  // The parting section (sampled just above and below, robust on flat faces).
  const section = CrossSection.union([master.slice(h - 0.01), master.slice(h + 0.01)]);
  if (section.area() <= 0) throw new Error('The parting plane does not cut the model. Change the parting height.');

  // Model frame: +Y is up when casting. The silicone surface is siliconeTop above the model.
  const Yf = bb.max[1] + params.siliconeTop;

  const fillMin = Math.min(h - Zm, Hm - h) + params.siliconeTop;
  const ch = splitChannels(wasm, master, section, h, Yf, Math.max(params.sprueDia / 2, Math.min(params.cupDia / 2, fillMin - 2)), params);
  warnings.push(...ch.warnings);
  if (Yf - ch.gy < 4) warnings.push('The silicone above the model is very thin. Raise "Silicone on top".');
  const { gx, gy, rods, masterPlus, ventPts, air } = ch;

  // 4. Mold frame. The insert is two plates of thickness T/2 meeting at y = 0,
  //    which is also the seam between the two wall halves.
  const T = 2 * BOX.insertPlate, s = BOX.stepDepth;
  const depthA = Hm - h, depthB = h - Zm;
  const yNeg = T / 2 + depthA + params.siliconeTop, yPos = T / 2 + depthB + params.siliconeTop;
  const c0 = 0;
  const dz = t - bb.min[1];
  const fill = Yf + dz;
  const H = fill + BOX.freeboard;
  const toMold = (m: Manifold, dy: number) => m.translate([0, 0, -h]).rotate([90, 0, 0]).translate([0, c0 + dy, dz]);
  const moldPt = (p: Vec3): Vec3 => [p[0], c0 - (p[2] - h) + (p[2] >= h ? -T / 2 : T / 2), p[1] + dz];
  const [above, below] = masterPlus.splitByPlane([0, 0, 1], h);
  const pieceA = toMold(above, -T / 2), pieceB = toMold(below, T / 2);
  const rodsOnly = rods.subtract(master);
  const masterA = toMold(master.trimByPlane([0, 0, 1], h), -T / 2), masterB = toMold(master.trimByPlane([0, 0, -1], -h), T / 2);
  const rodsA = toMold(rodsOnly.trimByPlane([0, 0, 1], h), -T / 2), rodsB = toMold(rodsOnly.trimByPlane([0, 0, -1], -h), T / 2);

  // 5. Housing: the one-piece box, turned 90° so its seam (x = 0 in the
  //    housing frame) lies on the insert. Housing frame: x_h = y, y_h = -x.
  let outline: HousingOutline;
  let W: number; // half width of the inside of the box along the insert
  let innerSize: [number, number];
  if (params.shape === 'box') {
    W = Math.max(-bb.min[0], bb.max[0]) + t;
    outline = {
      inner: CrossSection.square([yNeg + yPos, 2 * W]).translate([-yNeg, -W]),
      innerSize: [yNeg + yPos, 2 * W], yIn: W, xIn: yPos, xInNeg: yNeg, join: 'Miter',
    };
    innerSize = [2 * W, yNeg + yPos];
  } else {
    let R = Math.max(yNeg, yPos);
    for (const piece of [pieceA, pieceB]) {
      const p = toMeshData(piece).positions;
      for (let i = 0; i < p.length; i += 3) R = Math.max(R, Math.hypot(p[i], p[i + 1]) + t);
    }
    W = R;
    outline = { inner: CrossSection.circle(R, 96), innerSize: [2 * R, 2 * R], yIn: R, xIn: R, join: 'Round' };
    innerSize = [2 * R, 2 * R];
  }
  const hs = buildHousing(wasm, outline, H, params);
  const toFrame = (m: Manifold) => m.rotate([0, 0, 90]); // housing frame -> mold frame
  const inner = outline.inner.rotate(90);
  const housing = { wall1: toFrame(hs.wall1), wall2: toFrame(hs.wall2), clips: hs.clips.map(toFrame), plate: toFrame(hs.plate) };

  // 6. The insert: centre region at full thickness; the border band (bottom
  //    and sides, plus the parts in the slots) shifted towards B by the step.
  const e = BOX.insertSlot, g = BOX.insertGroove;
  const b = Math.min(t - 1, Math.max(2, t / 2)); // step width
  const top = H + BOX.insertGrip;
  const ys0 = c0 + s - T / 2 - c, ys1 = c0 + s + T / 2 + c;
  // Half width of the tab that reaches into the base plate groove: inside the box at every y of the insert.
  const Wb = params.shape === 'box' ? W : Math.sqrt(Math.max(0, W ** 2 - Math.max(ys0 ** 2, ys1 ** 2))) - c;
  // Only the part inside the box reaches down into the base plate groove, clear of the walls' tongue.
  const full = CrossSection.union([
    CrossSection.square([2 * (W + e), top]).translate([-(W + e), 0]),
    CrossSection.square([2 * Wb, g + 0.01]).translate([-Wb, -g]),
  ]);
  const centre = CrossSection.square([2 * (W - b), top - b]).translate([-(W - b), b]);
  const border = full.subtract(centre);
  const slab = (cs: typeof full, y0: number, y1: number) => cs.extrude(y1 - y0).rotate([90, 0, 0]).translate([0, y1, 0]);
  const insertA = Manifold.union([slab(centre, c0 - T / 2, c0), slab(border, c0 - T / 2 + s, c0)]);
  const insertB = Manifold.union([slab(centre, c0, c0 + T / 2), slab(border, c0, c0 + T / 2 + s)]);
  const partA = insertA.add(pieceA), partB = insertB.add(pieceB);

  // Groove in the base plate, and slots in the seam: the two walls clamp the insert's edges.
  const groove = Manifold.cube([2 * (Wb + c), ys1 - ys0, g + c + 0.01]).translate([-(Wb + c), ys0, -(g + c)]);
  const plate = housing.plate.subtract(groove);
  const slots = Manifold.union([1, -1].map((sx) => {
    const x0 = W / 2, x1 = W + e + c;
    return Manifold.cube([x1 - x0, ys1 - ys0, H + 2]).translate([sx > 0 ? x0 : -x1, ys0, 0]);
  }));
  const wallA = housing.wall1.subtract(slots); // y < 0 side, with the pins
  const wallB = housing.wall2.subtract(slots);
  const clips = housing.clips;

  // 7. Silicone: one pour fills both sides of the insert.
  const sil = inner.extrude(fill).subtract(Manifold.union([insertA, insertB, pieceA, pieceB]));
  const silA = sil.trimByPlane([0, -1, 0], -c0), silB = sil.trimByPlane([0, 1, 0], c0);
  const siliconeVolume = sil.volume();

  // 8. Fit check.
  const collisions: MoldReport['collisions'] = [];
  const pairs: [string, Manifold, string, Manifold][] = [
    ['wall A', wallA, 'wall B', wallB],
    ['wall A', wallA, 'base plate', plate],
    ['wall B', wallB, 'base plate', plate],
    ['insert A', partA, 'insert B', partB],
    ['insert A', partA, 'base plate', plate],
    ['insert B', partB, 'base plate', plate],
    ['insert A', partA, 'wall A', wallA],
    ['insert A', partA, 'wall B', wallB],
    ['insert B', partB, 'wall A', wallA],
    ['insert B', partB, 'wall B', wallB],
    ...clips.flatMap((cl, i): [string, Manifold, string, Manifold][] => [
      [`clip ${i + 1}`, cl, 'wall A', wallA],
      [`clip ${i + 1}`, cl, 'wall B', wallB],
    ]),
  ];
  for (const [na, a, nb, bm] of pairs) {
    const v = a.intersect(bm).volume();
    if (v > 0.01) collisions.push({ a: na, b: nb, volume: v });
  }
  if (collisions.length) warnings.push(`Some parts overlap (${collisions.map((x) => `${x.a} / ${x.b}`).join(', ')}). Please report this model.`);
  if (params.siliconeSide < 5) warnings.push('Silicone walls under 5 mm tear easily.');

  // 9. Scene and print files.
  const scene: SceneItem[] = [
    { id: 'plate', role: 'plate', mesh: toMeshData(plate), explode: [0, 0, -1] },
    { id: 'insertA', role: 'insert', mesh: toMeshData(insertA), explode: [0, 0, 0] },
    { id: 'insertB', role: 'insert', mesh: toMeshData(insertB), explode: [0, 0, 0] },
    { id: 'masterA', role: 'master', mesh: toMeshData(masterA), explode: [0, 0, 0] },
    { id: 'masterB', role: 'master', mesh: toMeshData(masterB), explode: [0, 0, 0] },
    { id: 'rodsA', role: 'rods', mesh: toMeshData(rodsA), explode: [0, 0, 0] },
    { id: 'rodsB', role: 'rods', mesh: toMeshData(rodsB), explode: [0, 0, 0] },
    { id: 'wallA', role: 'wall', mesh: toMeshData(wallA), explode: [0, -1, 0] },
    { id: 'wallB', role: 'wall', mesh: toMeshData(wallB), explode: [0, 1, 0] },
    ...clips.map((cl, i) => ({ id: `clip${i + 1}`, role: 'clip' as const, mesh: toMeshData(cl), explode: [i === 0 ? -1 : 1, 0, 0.6] as Vec3 })),
    { id: 'siliconeA', role: 'silicone', mesh: toMeshData(silA), explode: [0, -0.5, 0] },
    { id: 'siliconeB', role: 'silicone', mesh: toMeshData(silB), explode: [0, 0.5, 0] },
  ];

  const flip = (m: Manifold) => m.rotate([180, 0, 0]);
  const files: PrintFile[] = [
    { id: 'plate', name: 'Base plate', file: 'base-plate.stl', count: 1, mesh: toPrintBed(toMeshData(plate)), volume: plate.volume() },
    // Each insert prints with its flat back on the bed and the model half on top.
    { id: 'insertA', name: 'Insert A (model half, set-back border)', file: 'insert-A.stl', count: 1, mesh: toPrintBed(toMeshData(partA.rotate([-90, 0, 0]))), volume: partA.volume() },
    { id: 'insertB', name: 'Insert B (model half, raised border)', file: 'insert-B.stl', count: 1, mesh: toPrintBed(toMeshData(partB.rotate([90, 0, 0]))), volume: partB.volume() },
    { id: 'wallA', name: 'Wall A (with pins)', file: 'wall-A.stl', count: 1, mesh: toPrintBed(toMeshData(flip(wallA))), volume: wallA.volume() },
    { id: 'wallB', name: 'Wall B (with sockets)', file: 'wall-B.stl', count: 1, mesh: toPrintBed(toMeshData(flip(wallB))), volume: wallB.volume() },
  ];
  if (clips.length) files.push({ id: 'clip', name: 'Clip', file: 'clip.stl', count: clips.length, mesh: toPrintBed(toMeshData(hs.clips[0].rotate([-90, 0, 0]))), volume: hs.clips[0].volume() });

  const vents: Vent[] = ventPts.map((p) => {
    const m = moldPt(p);
    return { point: m, drop: [m[0], m[1], fill], routed: false };
  });
  const plasticVolume = files.reduce((sum, f) => sum + f.volume * f.count, 0);
  const siliconeGrams = (siliconeVolume / 1000) * params.siliconeDensity;
  const plasticGrams = (plasticVolume / 1000) * params.plasticDensity;
  const report: MoldReport = {
    style: 'two-part',
    mode: 'sprue',
    lift: 0,
    gate: [gx, c0, gy + dz],
    vents,
    shape: params.shape,
    innerSize,
    partingHeight: h,
    fillHeight: fill,
    fillHeights: [fill],
    step: { depth: s, width: b },
    wallHeight: H,
    sceneSize: [innerSize[0] + 2 * (w + BOX.flangeWidth + BOX.clipWall) + 20, innerSize[1] + 2 * w + 30, top + 5],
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
  };
  return { scene, files, report };
}

export interface SplitChannels {
  /** Gate (top of the parting section). */
  gx: number;
  gy: number;
  rods: Manifold;
  masterPlus: Manifold;
  ventPts: Vec3[];
  warnings: string[];
  air: ReturnType<typeof checkAirTraps>;
}

/**
 * Cast channels for a model split at z = h, cast with +Y up (model frame):
 * gate at the section's +Y extreme, sprue straight up to y = top ending in a
 * pour cup (radius up to cupMax), and vents straight up from every local
 * highest point. `ventTop` can stop a vent lower (e.g. at the glove surface).
 * Also runs the air-trap check of the cavity.
 */
export function splitChannels(
  wasm: ManifoldToplevel,
  master: Manifold,
  section: CrossSection,
  h: number,
  top: number,
  cupMax: number,
  params: Pick<BoxMoldParams, 'sprueDia' | 'cupDia' | 'ventDia' | 'vents'>,
  ventTop?: (x: number, y: number, z: number) => number,
): SplitChannels {
  const { Manifold } = wasm;
  const warnings: string[] = [];
  const Yf = top;
  let gx = 0, gy = -Infinity;
  for (const poly of section.toPolygons()) for (const [x, y] of poly) if (y > gy) { gy = y; gx = x; }
  const alongY = (x: number, z: number, y0: number, len: number, r0: number, r1: number) =>
    Manifold.cylinder(len, r0, r1, 32).rotate([-90, 0, 0]).translate([x, y0, z]);
  const r = params.sprueDia / 2, gr = (0.6 * params.sprueDia) / 2;
  const cupR = Math.max(r, Math.min(params.cupDia / 2, cupMax));
  const avail = Yf - gy;
  const gateLen = Math.min(BOX.gateLength, Math.max(0.5, avail * 0.3));
  const cupLen = Math.max(0, Math.min(BOX.cupHeight, (avail - gateLen) * 0.7));
  const runnerParts = [alongY(gx, h, gy - 1.5, gateLen + 1.5 + 0.01, gr, gr)];
  const sprueLen = avail - gateLen - cupLen;
  if (sprueLen > 0.01) runnerParts.push(alongY(gx, h, gy + gateLen, sprueLen + 0.01, r, r));
  // The cup ends exactly at y = top so the channel opens there.
  runnerParts.push(alongY(gx, h, Yf - cupLen, cupLen, r, cupR));
  const runner = Manifold.union(runnerParts);

  // Cast vents: local highest points when casting, straight up.
  const turned = toMeshData(master.rotate([-90, 0, 0])); // y' = z, z' = -y (air rises towards -z')
  const turnedIndex = new ZColumnIndex(turned);
  const { points } = findVentPoints(turned, { minZ: -Infinity, exclude: [[gx, h, -gy]], excludeRadius: 5 });
  const ventPts: Vec3[] = [];
  const ventRods: Manifold[] = [];
  const vr = params.ventDia / 2;
  if (params.vents === 'auto') {
    let offPlane = false;
    for (const [x, yp0, zp] of points) {
      // If the high point runs along an edge that reaches the parting line at
      // the same height, vent it there: no bridge to print.
      let yp = yp0;
      if (Math.abs(yp - h) > vr) {
        const atPlane = turnedIndex.hitsZ(x + 1.234e-5, h + 2.345e-5);
        if (atPlane.length && Math.abs(atPlane[0] - zp) < 0.3) yp = h;
      }
      const world: Vec3 = [x, -zp, yp];
      // Blocked if the model is higher up on the vent's line.
      let blocked = false;
      for (const [dx, dz] of [[0, 0], [vr, 0], [-vr, 0], [0, vr], [0, -vr]]) {
        for (const hz of turnedIndex.hitsZ(x + dx + 1.234e-5, yp + dz + 2.345e-5)) if (hz < zp - 0.05) blocked = true;
      }
      if (blocked) {
        warnings.push(`Air may collect at (${world.map(tmpl).join(', ')}) mm where no vent can reach. Turn the model or change the parting height.`);
        continue;
      }
      const inPlane = Math.abs(world[2] - h) <= vr;
      const end = inPlane || !ventTop ? Yf : ventTop(world[0], world[1], world[2]);
      ventRods.push(alongY(x, world[2], world[1] - BOX.overlap, end - world[1] + BOX.overlap, vr, vr));
      ventPts.push(world);
      if (!inPlane) offPlane = true;
    }
    if (offPlane) warnings.push('Some vents run along one half, away from the parting line. They print as thin bridges over the insert; enable supports for them, or turn vents off and pierce the silicone with a wire after curing.');
  }
  const rods = Manifold.union([runner, ...ventRods]);
  const masterPlus = master.add(rods);

  // Air-trap check in casting orientation, open at y = top.
  const air = checkAirTraps(toMeshData(masterPlus.rotate([-90, 0, 0]).translate([0, 0, Yf])));
  if (air.pockets.length) {
    const total = air.pockets.reduce((sum, p) => sum + p.volume, 0);
    warnings.push(`Air may be trapped in ${air.pockets.length} spot${air.pockets.length > 1 ? 's' : ''} when casting (≈ ${total.toFixed(0)} mm³). Tilt the mold while pouring, or turn the model.`);
  }
  return { gx, gy, rods, masterPlus, ventPts, warnings, air };
}
