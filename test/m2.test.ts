import { describe, it, expect, beforeAll } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d/manifold';
import { loadManifold, toMeshData, fromMeshData } from '../src/geometry/manifold';
import { findFaceRegions, flatFaceAt } from '../src/geometry/faces';
import { ZColumnIndex } from '../src/geometry/raycast';
import { flatBottom, chooseOpening, findGate, findVentPoints, planChannels } from '../src/geometry/features/channels';
import { checkAirTraps } from '../src/geometry/features/airtrap';
import { buildBoxMold } from '../src/geometry/molds/box';
import { DEFAULT_BOX_PARAMS, BOX } from '../src/geometry/molds/params';
import { boxMoldReadme, moldReadme } from '../src/geometry/molds/readme';
import { buildZip } from '../src/geometry/export';
import { unzipSync, strFromU8 } from 'three/examples/jsm/libs/fflate.module.js';
import type { MeshData } from '../src/geometry/types';

let wasm: ManifoldToplevel;
const ONE = { ...DEFAULT_BOX_PARAMS, style: 'one-piece' as const };
beforeAll(async () => {
  wasm = await loadManifold();
});

const mesh = (f: (w: ManifoldToplevel) => import('manifold-3d/manifold').Manifold): MeshData => toMeshData(f(wasm));
const mushroom = () =>
  mesh(({ Manifold }) =>
    Manifold.cylinder(30, 8, 8, 48).add(
      Manifold.sphere(22, 64).scale([1, 1, 0.6]).translate([0, 0, 30]).intersect(Manifold.cube([60, 60, 30]).translate([-30, -30, 30])),
    ),
  );
/** Stem + disc with a hanging rim: the rim traps air when casting. */
const bell = () =>
  mesh(({ Manifold }) =>
    Manifold.union([
      Manifold.cylinder(20, 5, 5, 32),
      Manifold.cylinder(5, 20, 20, 64).translate([0, 0, 20]),
      Manifold.cylinder(5, 20, 20, 64).subtract(Manifold.cylinder(5.2, 17, 17, 64).translate([0, 0, -0.1])).translate([0, 0, 15]),
    ]),
  );
const sphere = () => mesh(({ Manifold }) => Manifold.sphere(20, 48).translate([0, 0, 20]));

describe('lay flat faces', () => {
  it('groups the two triangles of each cube side into one face', () => {
    const cube = mesh(({ Manifold }) => Manifold.cube([10, 10, 10]));
    const r = findFaceRegions(cube);
    expect(r.count).toBe(6);
    const face = flatFaceAt(cube, r, 0);
    expect(face.triangles.length).toBe(2);
    expect(face.area).toBeCloseTo(100, 4);
    expect(face.supporting).toBe(true);
  });

  it('includes separate feet on the same plane, and flags faces that do not support the model', () => {
    // A table: top slab on two legs. The leg soles are one lay-flat face.
    const table = mesh(({ Manifold }) =>
      Manifold.union([
        Manifold.cube([40, 10, 4]).translate([0, 0, 10]),
        Manifold.cube([5, 10, 10.5]).translate([0, 0, 0]),
        Manifold.cube([5, 10, 10.5]).translate([35, 0, 0]),
      ]),
    );
    const r = findFaceRegions(table);
    const p = table.positions, idx = table.indices;
    const triAtZ = (z: number, down: boolean) => {
      for (let t = 0; t < idx.length / 3; t++) {
        const zs = [0, 1, 2].map((k) => p[idx[t * 3 + k] * 3 + 2]);
        if (!zs.every((v) => Math.abs(v - z) < 1e-4)) continue;
        if ((r.normals[r.labels[t] * 3 + 2] < 0) === down) return t;
      }
      return -1;
    };
    const sole = flatFaceAt(table, r, triAtZ(0, true));
    expect(sole.area).toBeCloseTo(100, 3); // both soles: 2 × 5 × 10
    expect(sole.supporting).toBe(true);
    const underside = flatFaceAt(table, r, triAtZ(10, true));
    expect(underside.supporting).toBe(false); // the legs stick out below it
  });

  it('does not merge a curved surface into one face', () => {
    const s = sphere();
    const r = findFaceRegions(s);
    expect(flatFaceAt(s, r, 0).triangles.length).toBeLessThan(10);
  });
});

describe('ray index', () => {
  it('finds entry and exit of a vertical line through a sphere', () => {
    const idx = new ZColumnIndex(sphere());
    const hits = idx.hitsZ(0.01, 0.02);
    expect(hits.length).toBe(2);
    expect(hits[0]).toBeCloseTo(0, 0);
    expect(hits[1]).toBeCloseTo(40, 0);
    expect(idx.inside(0, 0, 20)).toBe(true);
    expect(idx.inside(0, 0, 41)).toBe(false);
  });
});

describe('cast channels', () => {
  it('chooses open base for a flat bottom and a sprue for a sphere', () => {
    expect(chooseOpening(flatBottom(mushroom()), 'auto', BOX.openBaseMin)).toBe('open');
    expect(chooseOpening(flatBottom(sphere()), 'auto', BOX.openBaseMin)).toBe('sprue');
    expect(chooseOpening(flatBottom(sphere()), 'open', BOX.openBaseMin)).toBe('open');
  });

  it('puts the gate at the lowest point', () => {
    const s = sphere();
    const g = findGate(s, new ZColumnIndex(s));
    expect(g[2]).toBeLessThan(0.3);
    expect(Math.hypot(g[0], g[1])).toBeLessThan(3);
  });

  it('finds vents under the hanging rim, but none on a sphere', () => {
    const { points } = findVentPoints(bell());
    expect(points.length).toBeGreaterThan(0);
    for (const p of points) expect(p[2]).toBeCloseTo(15, 1);
    const s = sphere();
    expect(findVentPoints(s, { exclude: [findGate(s, new ZColumnIndex(s))] }).points.length).toBe(0);
  });

  it('lifts the master onto the sprue', () => {
    const { plan, master } = planChannels(sphere(), { castOpening: 'auto', vents: 'auto', ventDia: 2 }, BOX);
    expect(plan.mode).toBe('sprue');
    expect(plan.lift).toBe(BOX.cupHeight + BOX.sprueLength + BOX.gateLength);
    let minZ = Infinity;
    for (let i = 2; i < master.positions.length; i += 3) minZ = Math.min(minZ, master.positions[i]);
    expect(minZ).toBeCloseTo(plan.lift, 3);
    expect(plan.gate![2]).toBeCloseTo(plan.lift, 0);
  });
});

describe('air traps', () => {
  it('finds the pocket in the bell rim without vents', () => {
    const res = checkAirTraps(bell(), { voxel: 0.5 });
    expect(res.pockets.length).toBeGreaterThan(0);
    expect(res.pockets[0].volume).toBeGreaterThan(50);
  });

  it('a sphere on a sprue does not trap air', () => {
    const r = buildBoxMold(wasm, sphere(), ONE);
    expect(r.report.airPockets).toEqual([]);
  });

  it('vents remove the pocket in the bell', () => {
    const off = buildBoxMold(wasm, bell(), { ...ONE, vents: 'off' });
    expect(off.report.airPockets.length).toBeGreaterThan(0);
    const on = buildBoxMold(wasm, bell(), ONE);
    expect(on.report.vents.length).toBeGreaterThan(0);
    expect(on.report.airPockets).toEqual([]);
  });
});

describe('box mold', () => {
  for (const shape of ['box', 'cylinder'] as const) {
    it(`builds a manifold ${shape} mold whose parts do not overlap`, () => {
      const r = buildBoxMold(wasm, mushroom(), { ...ONE, shape });
      expect(r.report.mode).toBe('open');
      expect(r.report.collisions).toEqual([]);
      for (const f of r.files) {
        const m = fromMeshData(wasm, f.mesh);
        expect(m.status(), f.file).toBe('NoError');
        expect(m.volume()).toBeGreaterThan(100);
        // Ready to print: rests on z = 0.
        let minZ = Infinity;
        for (let i = 2; i < f.mesh.positions.length; i += 3) minZ = Math.min(minZ, f.mesh.positions[i]);
        expect(minZ).toBeCloseTo(0, 4);
      }
      expect(r.files.map((f) => f.file)).toEqual(['base-plate.stl', 'wall-A.stl', 'wall-B.stl', 'clip.stl']);
    });
  }

  it('silicone volume = housing inside up to the fill line − master', () => {
    const cube = mesh(({ Manifold }) => Manifold.cube([20, 20, 20], true).translate([0, 0, 10]));
    const r = buildBoxMold(wasm, cube, { ...ONE, vents: 'off' });
    // 40 × 40 inside, fill to 30 mm, minus the 20 mm cube.
    expect(r.report.innerSize).toEqual([40, 40]);
    expect(r.report.fillHeight).toBeCloseTo(30, 5);
    expect(r.report.siliconeVolume).toBeCloseTo(40 * 40 * 30 - 8000, 0);
    expect(r.report.siliconeGrams).toBeCloseTo(((40 * 40 * 30 - 8000) / 1000) * 1.1, 1);
  });

  it('wall pins fit their sockets with clearance, and the plate only fits one way', () => {
    const r = buildBoxMold(wasm, mushroom(), ONE);
    const get = (id: string) => fromMeshData(wasm, r.scene.find((s) => s.id === id)!.mesh);
    const a = get('wallA'), b = get('wallB'), plate = get('plate');
    expect(a.intersect(b).volume()).toBeLessThan(0.01);
    // Turned 180° about Z, wall B's continuous tongue hits the bridge in the groove.
    const turned = wasm.Manifold.union([a, b]).rotate([0, 0, 180]);
    expect(turned.intersect(plate).volume()).toBeGreaterThan(1);
  });

  it('own rods: holes in the plate instead of printed vents', () => {
    const printed = buildBoxMold(wasm, bell(), ONE);
    const own = buildBoxMold(wasm, bell(), { ...ONE, rods: 'own' });
    expect(own.files[0].volume).toBeLessThan(printed.files[0].volume);
    expect(own.report.vents.length).toBeGreaterThan(0);
    // Skewers are still shown in the viewer.
    expect(own.scene.some((s) => s.id === 'rods')).toBe(true);
  });
});

describe('export', () => {
  it('zips the parts with a README and project settings', () => {
    const r = buildBoxMold(wasm, sphere(), ONE);
    const readme = boxMoldReadme({ modelName: 'sphere.stl', params: ONE, report: r.report, files: r.files, appVersion: 'test' });
    expect(readme).toMatch(/pour cup/);
    const zip = buildZip(r.files, readme, { params: ONE });
    const out = unzipSync(zip);
    expect(Object.keys(out).sort()).toEqual(['README.txt', 'base-plate.stl', 'clip.stl', 'project.json', 'wall-A.stl', 'wall-B.stl']);
    expect(JSON.parse(strFromU8(out['project.json'])).params.shape).toBe('box');
  });
});

describe('two-part box mold', () => {
  const T = 2 * BOX.insertPlate;
  const solid = (r: ReturnType<typeof buildBoxMold>, id: string) => fromMeshData(wasm, r.scene.find((x) => x.id === id)!.mesh);

  it('splits a sphere into two inserts that stand in the one-piece box', () => {
    const r = buildBoxMold(wasm, sphere(), DEFAULT_BOX_PARAMS);
    expect(r.report.style).toBe('two-part');
    expect(r.report.partingHeight).toBeCloseTo(20, 0);
    expect(r.report.collisions).toEqual([]);
    expect(r.report.airPockets).toEqual([]);
    expect(r.report.step).toEqual({ depth: BOX.stepDepth, width: 5 });
    expect(r.files.map((f) => f.file)).toEqual(['base-plate.stl', 'insert-A.stl', 'insert-B.stl', 'wall-A.stl', 'wall-B.stl', 'clip.stl']);
    expect(r.files.reduce((n, f) => n + f.count, 0)).toBe(7);
    for (const f of r.files) expect(fromMeshData(wasm, f.mesh).status(), f.file).toBe('NoError');
    // The two model halves add up to the whole sphere, on either side of the insert.
    const a = solid(r, 'masterA'), b = solid(r, 'masterB');
    expect(a.volume() + b.volume()).toBeCloseTo(fromMeshData(wasm, sphere()).volume(), 0);
    expect(a.volume()).toBeCloseTo(b.volume(), 0);
    expect(b.boundingBox().min[1] - a.boundingBox().max[1]).toBeCloseTo(T, 3);
    // The wall seam runs through the insert: wall A holds half A, wall B half B.
    expect(solid(r, 'wallB').boundingBox().min[1]).toBeCloseTo(0, 3);
    expect(solid(r, 'wallA').boundingBox().min[1]).toBeLessThan(a.boundingBox().min[1]);
    expect(solid(r, 'insertA').boundingBox().max[1]).toBeCloseTo(0, 3);
    // One pour for both halves.
    expect(r.report.fillHeights).toHaveLength(1);
  });

  it('the runner runs straight up the insert to the silicone surface', () => {
    const r = buildBoxMold(wasm, sphere(), DEFAULT_BOX_PARAMS);
    const [gx, , gz] = r.report.gate!;
    expect(Math.abs(gx)).toBeLessThan(2);
    expect(gz).toBeCloseTo(DEFAULT_BOX_PARAMS.siliconeSide + 40, 0); // top of the sphere when casting
    const rods = solid(r, 'rodsA').boundingBox();
    expect(rods.max[2]).toBeCloseTo(r.report.fillHeight, 3);
    expect(rods.max[1]).toBeCloseTo(solid(r, 'insertA').boundingBox().min[1] + 0, 0);
  });

  it('the step: silicone A has a lip on three sides that fills the recess in silicone B', () => {
    const r = buildBoxMold(wasm, sphere(), DEFAULT_BOX_PARAMS);
    const silA = solid(r, 'siliconeA'), silB = solid(r, 'siliconeB');
    const faceA = solid(r, 'masterA').boundingBox().max[1];
    // Close the mold: move B onto A's parting face. The halves must not overlap…
    const closed = silB.translate([0, -T, 0]);
    expect(silA.intersect(closed).volume()).toBeLessThan(0.5);
    // …and the lip on A sticks out past the parting face.
    const lip = silA.trimByPlane([0, 1, 0], faceA + 0.05);
    expect(lip.volume()).toBeGreaterThan(100);
    // The lip fills B's recess exactly: together they make a solid block.
    const box = r.report.innerSize;
    const total = box[0] * (box[1] - T) * r.report.fillHeight;
    const cavity = fromMeshData(wasm, sphere()).volume();
    expect(silA.add(closed).volume()).toBeGreaterThan(total - cavity - 2000);
    // No step along the top, where the runner opens.
    const W = box[0] / 2, b = r.report.step!.width;
    const middle = lip.intersect(wasm.Manifold.cube([2 * (W - b) - 0.2, 400, 400]).translate([-(W - b) + 0.1, -200, 0]));
    expect(middle.boundingBox().max[2]).toBeLessThan(b + 0.1);
  });

  it('snaps the parting plane to the mushroom cap underside', () => {
    const r = buildBoxMold(wasm, mushroom(), DEFAULT_BOX_PARAMS);
    expect(r.report.partingHeight).toBeCloseTo(30, 2);
    expect(r.report.collisions).toEqual([]);
  });

  it('honours a manual parting height and sizes the box to both halves', () => {
    const r = buildBoxMold(wasm, sphere(), { ...DEFAULT_BOX_PARAMS, partingHeight: 15 });
    expect(r.report.partingHeight).toBe(15);
    expect(r.report.innerSize[1]).toBeCloseTo(T + 25 + 15 + 2 * 10, 3);
    expect(r.report.collisions).toEqual([]);
  });

  it('works in a cylinder housing', () => {
    const r = buildBoxMold(wasm, sphere(), { ...DEFAULT_BOX_PARAMS, shape: 'cylinder', partingHeight: 12 });
    expect(r.report.collisions).toEqual([]);
    for (const f of r.files) expect(fromMeshData(wasm, f.mesh).status(), f.file).toBe('NoError');
  });

  it('writes two-part instructions and zips the inserts', () => {
    const r = buildBoxMold(wasm, sphere(), DEFAULT_BOX_PARAMS);
    const readme = moldReadme({ modelName: 'sphere.stl', params: DEFAULT_BOX_PARAMS, report: r.report, files: r.files, appVersion: 'test' });
    expect(readme).toMatch(/TWO-PART/);
    expect(readme).toMatch(/back to back/);
    const out = unzipSync(buildZip(r.files, readme, {}));
    expect(Object.keys(out)).toContain('insert-A.stl');
    expect(Object.keys(out)).toContain('insert-B.stl');
  });
});
