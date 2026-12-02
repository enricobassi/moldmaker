import type { ManifoldToplevel, Manifold } from 'manifold-3d/manifold';
import type { MeshData } from '../types';
import { fromMeshData, toMeshData } from '../manifold';
import { withGc } from '../gc';
import { planChannels, buildRods, type Vec3, type Vent } from '../features/channels';
import { checkAirTraps, type AirPocket } from '../features/airtrap';
import { BOX, type BoxMoldParams } from './params';
import { housingOutline, buildHousing } from './housing';
import { buildTwoPartMold } from './twopart';
import { buildGloveMold } from './glove';

/**
 * Silicone box mold (plan 5.2) with cast channels and alignment (5.5).
 *
 * Mold coordinates: mm, Z up, the base plate's top face is z = 0 and the
 * master stands on it (lifted onto the sprue in sprue mode). The housing is
 * split by the plane x = 0 into wall A (x < 0) and wall B (x > 0). Flanges at
 * the two seams carry cone pins (on A) and sockets (on B) and are held by
 * U-clips. The walls' tongue sits in a groove in the base plate; a bridge in
 * the groove (and a gap in wall A's tongue) makes the plate fit only one way.
 */

export type SceneRole = 'plate' | 'insert' | 'wall' | 'clip' | 'master' | 'rods' | 'silicone';

export interface SceneItem {
  id: string;
  role: SceneRole;
  mesh: MeshData;
  /** Direction for the exploded view (mm at full explode). */
  explode: Vec3;
}

export interface PrintFile {
  id: string;
  name: string;
  file: string;
  count: number;
  mesh: MeshData;
  volume: number;
}

export interface MoldReport {
  style: 'two-part' | 'one-piece' | 'glove';
  mode: 'open' | 'sprue';
  lift: number;
  gate: Vec3 | null;
  vents: Vent[];
  shape: 'box' | 'cylinder';
  /** Inside of the housing: [width, depth] (box) or [diameter, diameter]. */
  innerSize: [number, number];
  fillHeight: number;
  /** Fill height per silicone pour (two-part: half A, half B). */
  fillHeights: number[];
  /** Parting plane height in the mold (two-part only). */
  partingHeight: number | null;
  /** Alignment step around the parting face (two-part only), mm. */
  step: { depth: number; width: number } | null;
  wallHeight: number;
  /** Size of the whole scene, for framing the view. */
  sceneSize: [number, number, number];
  siliconeVolume: number;
  siliconeGrams: number;
  siliconeCost: number;
  plasticVolume: number;
  plasticGrams: number;
  plasticCost: number;
  airPockets: AirPocket[];
  airVoxel: number;
  /** Overlap volume between parts that should only touch (mm³). */
  collisions: { a: string; b: string; volume: number }[];
  warnings: string[];
  /** Glove: silicone per glove piece (both poured at once). */
  pours?: { name: string; volume: number }[];
  /** Glove: alignment pin holes, silicone vents in each shell half. */
  pins?: number;
  shellVents?: number[];
  /** Glove: length of the bolts through both shells and the inserts (mm). */
  boltLength?: number;
  /** Glove: grip rails in each shell half. */
  grips?: number[];
}

export interface MoldResult {
  scene: SceneItem[];
  files: PrintFile[];
  report: MoldReport;
}

function bounds(mesh: MeshData) {
  const p = mesh.positions;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k];
      if (p[i + k] > max[k]) max[k] = p[i + k];
    }
  }
  return { min, max };
}

/** Move a mesh so it rests on z = 0, centred in X and Y (ready to slice). */
export function toPrintBed(mesh: MeshData): MeshData {
  const { min, max } = bounds(mesh);
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
  const out = mesh.positions.slice();
  for (let i = 0; i < out.length; i += 3) {
    out[i] -= cx;
    out[i + 1] -= cy;
    out[i + 2] -= min[2];
  }
  return { positions: out, indices: mesh.indices.slice() };
}

export function buildBoxMold(wasm: ManifoldToplevel, placedMaster: MeshData, params: BoxMoldParams): MoldResult {
  return withGc(wasm, () =>
    params.type === 'glove'
      ? buildGloveMold(wasm, placedMaster, params)
      : params.style === 'two-part' ? buildTwoPartMold(wasm, placedMaster, params) : build(wasm, placedMaster, params),
  );
}

function build(wasm: ManifoldToplevel, placedMaster: MeshData, params: BoxMoldParams): MoldResult {
  const { Manifold } = wasm;
  const warnings: string[] = [];
  const c = params.clearance;
  const ownRods = params.rods === 'own';
  const ventDia = ownRods ? BOX.ownRodDia : params.ventDia;

  // 1. Cast channels.
  const { plan, master: masterMesh } = planChannels(placedMaster, { ...params, ventDia }, BOX);
  warnings.push(...plan.warnings);
  const master = fromMeshData(wasm, masterMesh);
  const rods = buildRods(wasm, plan, { ...params, ventDia }, BOX);
  const allRods = [...(rods.sprue ? [rods.sprue] : []), ...rods.straightVents, ...rods.routedVents];
  const masterPlus = allRods.length ? Manifold.union([master, ...allRods]) : master;
  const cavity = masterPlus.trimByPlane([0, 0, 1], 0);

  // 2. Housing.
  const bb = cavity.boundingBox();
  let radius = 0;
  if (params.shape === 'cylinder') {
    const p = toMeshData(cavity).positions;
    for (let i = 0; i < p.length; i += 3) radius = Math.max(radius, Math.hypot(p[i], p[i + 1]));
  }
  const outline = housingOutline(wasm, params.shape, bb, radius, params.siliconeSide);
  const { inner, innerSize } = outline;
  const fillHeight = bb.max[2] + params.siliconeTop;
  const H = fillHeight + BOX.freeboard;
  const housing = buildHousing(wasm, outline, H, params);
  const wallA = housing.wall1, wallB = housing.wall2, clips = housing.clips;
  let plate = housing.plate;

  if (plan.mode === 'open') {
    // Shallow outline of the master's footprint to place it accurately.
    const foot = master.slice(0.02);
    if (foot.area() > 0) {
      const guide = foot.offset(c + 0.8, 'Round', 2, 48).subtract(foot.offset(c, 'Round', 2, 48)).extrude(0.41).translate([0, 0, -0.4]);
      plate = plate.subtract(guide);
    }
  }
  const printedRods = [...(rods.sprue ? [rods.sprue] : []), ...rods.routedVents, ...(ownRods ? [] : rods.straightVents)];
  let rodsPrinted: Manifold | null = null;
  if (printedRods.length) rodsPrinted = Manifold.union(printedRods).subtract(master);
  if (ownRods && rods.straightVents.length) {
    const holes = plan.vents
      .filter((v) => !v.routed)
      .map((v) => Manifold.cylinder(BOX.ownRodDepth + 0.01, BOX.ownRodDia / 2 + c, BOX.ownRodDia / 2 + c, 24).translate([v.drop[0], v.drop[1], -BOX.ownRodDepth]));
    plate = plate.subtract(Manifold.union(holes));
  }
  const plateWithRods = rodsPrinted ? plate.add(rodsPrinted) : plate;

  // 7. Silicone block and volumes.
  const silicone = inner.extrude(fillHeight).subtract(masterPlus);
  const siliconeVolume = silicone.volume();

  // 8. Fit check: parts that meet must not overlap.
  const collisions: MoldReport['collisions'] = [];
  const pairs: [string, Manifold, string, Manifold][] = [
    ['wall A', wallA, 'wall B', wallB],
    ['wall A', wallA, 'base plate', plateWithRods],
    ['wall B', wallB, 'base plate', plateWithRods],
    ...clips.flatMap((cl, i): [string, Manifold, string, Manifold][] => [
      [`clip ${i + 1}`, cl, 'wall A', wallA],
      [`clip ${i + 1}`, cl, 'wall B', wallB],
    ]),
  ];
  for (const [na, a, nb, b] of pairs) {
    const v = a.intersect(b).volume();
    if (v > 0.01) collisions.push({ a: na, b: nb, volume: v });
  }
  if (collisions.length) warnings.push(`Some parts overlap (${collisions.map((x) => `${x.a} / ${x.b}`).join(', ')}). Please report this model.`);

  // 9. Air-trap check on the cavity.
  const air = checkAirTraps(toMeshData(cavity));
  if (air.pockets.length) {
    const total = air.pockets.reduce((s, p) => s + p.volume, 0);
    warnings.push(`Air may be trapped in ${air.pockets.length} spot${air.pockets.length > 1 ? 's' : ''} when casting (≈ ${total.toFixed(0)} mm³). ${params.vents === 'off' ? 'Turn cast vents on.' : 'Tilt the mold while pouring, or turn the model.'}`);
  }
  if (plan.mode === 'sprue' && plan.gate && params.sprueDia * 0.6 < 4) warnings.push('The gate is narrower than 4 mm; resin may not flow well. Use a sprue of at least 7 mm.');
  if (params.siliconeSide < 5) warnings.push('Silicone walls under 5 mm tear easily.');

  // 10. Outputs.
  const plateMesh = toMeshData(plate);
  // Show every rod in the viewer, including skewers the user supplies.
  const rodsMesh = allRods.length ? toMeshData(Manifold.union(allRods).subtract(master).trimByPlane([0, 0, 1], 0)) : null;
  const wallAMesh = toMeshData(wallA), wallBMesh = toMeshData(wallB);
  const clipMeshes = clips.map((cl) => toMeshData(cl));
  const scene: SceneItem[] = [
    { id: 'plate', role: 'plate', mesh: plateMesh, explode: [0, 0, -1] },
    ...(rodsMesh ? [{ id: 'rods', role: 'rods' as const, mesh: rodsMesh, explode: [0, 0, -1] as Vec3 }] : []),
    { id: 'master', role: 'master', mesh: masterMesh, explode: [0, 0, 0] },
    { id: 'wallA', role: 'wall', mesh: wallAMesh, explode: [-1, 0, 0] },
    { id: 'wallB', role: 'wall', mesh: wallBMesh, explode: [1, 0, 0] },
    ...clipMeshes.map((m, i) => ({ id: `clip${i + 1}`, role: 'clip' as const, mesh: m, explode: [0, i === 0 ? 1 : -1, 0.6] as Vec3 })),
    { id: 'silicone', role: 'silicone', mesh: toMeshData(silicone), explode: [0, 0, 0] },
  ];

  const flip = (m: Manifold) => m.rotate([180, 0, 0]);
  const files: PrintFile[] = [
    { id: 'plate', name: 'Base plate', file: 'base-plate.stl', count: 1, mesh: toPrintBed(toMeshData(plateWithRods)), volume: plateWithRods.volume() },
    { id: 'wallA', name: 'Wall A (with pins)', file: 'wall-A.stl', count: 1, mesh: toPrintBed(toMeshData(flip(wallA))), volume: wallA.volume() },
    { id: 'wallB', name: 'Wall B (with sockets)', file: 'wall-B.stl', count: 1, mesh: toPrintBed(toMeshData(flip(wallB))), volume: wallB.volume() },
  ];
  if (clips.length) files.push({ id: 'clip', name: 'Clip', file: 'clip.stl', count: clips.length, mesh: toPrintBed(toMeshData(clips[0].rotate([-90, 0, 0]))), volume: clips[0].volume() });

  const plasticVolume = files.reduce((s, fl) => s + fl.volume * fl.count, 0);
  const siliconeGrams = (siliconeVolume / 1000) * params.siliconeDensity;
  const plasticGrams = (plasticVolume / 1000) * params.plasticDensity;
  const report: MoldReport = {
    style: 'one-piece',
    mode: plan.mode,
    lift: plan.lift,
    gate: plan.gate,
    vents: plan.vents,
    shape: params.shape,
    innerSize,
    fillHeight,
    fillHeights: [fillHeight],
    partingHeight: null,
    step: null,
    wallHeight: H,
    sceneSize: [innerSize[0] + 30, innerSize[1] + 50, H + 5],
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
