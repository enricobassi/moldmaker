import { describe, it, expect, beforeAll } from 'vitest';
import type { ManifoldToplevel, Manifold } from 'manifold-3d/manifold';
import { loadManifold, toMeshData, fromMeshData } from '../src/geometry/manifold';
import { buildBoxMold, type MoldResult } from '../src/geometry/molds/box';
import { DEFAULT_BOX_PARAMS } from '../src/geometry/molds/params';
import { moldReadme } from '../src/geometry/molds/readme';
import { buildZip } from '../src/geometry/export';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';

let wasm: ManifoldToplevel;
const GLOVE = { ...DEFAULT_BOX_PARAMS, type: 'glove' as const };
const results = new Map<string, MoldResult>();
beforeAll(async () => {
  wasm = await loadManifold();
  const sphere = wasm.Manifold.sphere(20, 48).translate([0, 0, 20]);
  const mushroom = wasm.Manifold.cylinder(30, 8, 8, 48).add(
    wasm.Manifold.sphere(22, 64).scale([1, 1, 0.6]).translate([0, 0, 30]).intersect(wasm.Manifold.cube([60, 60, 30]).translate([-30, -30, 30])),
  );
  results.set('sphere', buildBoxMold(wasm, toMeshData(sphere), GLOVE));
  results.set('mushroom', buildBoxMold(wasm, toMeshData(mushroom), GLOVE));
  // Without grip pins, to check that the shells themselves slide off.
  results.set('sphere-nogrip', buildBoxMold(wasm, toMeshData(sphere), { ...GLOVE, gloveGrip: false }));
}, 120000);

const part = (r: MoldResult, id: string): Manifold => fromMeshData(wasm, r.scene.find((s) => s.id === id)!.mesh);

describe('glove + shell mold', () => {
  it('makes watertight parts that fit together', () => {
    for (const [name, r] of results) {
      expect(r.report.style, name).toBe('glove');
      expect(r.report.collisions, name).toEqual([]);
      expect(r.files.map((f) => f.file), name).toEqual(['insert-A.stl', 'insert-B.stl', 'shell-A.stl', 'shell-B.stl']);
      for (const f of r.files) expect(fromMeshData(wasm, f.mesh).status(), `${name} ${f.file}`).toBe('NoError');
      expect(r.report.pins, name).toBeGreaterThanOrEqual(4);
    }
  });

  it('the glove around a sphere is an even shell of the set thickness', () => {
    const r = results.get('sphere')!;
    const t = GLOVE.gloveThickness;
    const ideal = (4 / 3) * Math.PI * ((20 + t) ** 3 - 20 ** 3);
    expect(r.report.siliconeVolume).toBeGreaterThan(ideal * 0.9);
    expect(r.report.siliconeVolume).toBeLessThan(ideal * 1.05);
    // Glove A also has the lip of the step, glove B the matching recess.
    const [a, b] = r.report.pours!;
    expect(Math.abs(a.volume - b.volume) / b.volume).toBeLessThan(0.2);
    expect(r.report.airPockets).toEqual([]);
  });

  it('each shell half slides straight off its glove half (without grip pins)', () => {
    // The meshed glove surface has sub-millimetre ripples on its steep edges:
    // allow a squeeze of 0.2 % of the glove volume, which silicone takes easily.
    for (const [name, r] of [['sphere-nogrip', results.get('sphere-nogrip')!]] as const) {
      const shellA = part(r, 'shellA'), shellB = part(r, 'shellB');
      const gloveA = part(r, 'siliconeA'), gloveB = part(r, 'siliconeB');
      for (const d of [0.5, 2, 6, 15]) {
        expect(shellA.translate([0, -d, 0]).intersect(gloveA).volume(), `${name} A ${d}`).toBeLessThan(0.002 * gloveA.volume());
        expect(shellB.translate([0, d, 0]).intersect(gloveB).volume(), `${name} B ${d}`).toBeLessThan(0.002 * gloveB.volume());
      }
    }
  });

  it('grip rails are moulded into each glove half, straight along the pull', () => {
    const r = results.get('sphere')!, plain = results.get('sphere-nogrip')!;
    expect(r.report.grips!.every((n) => n > 0)).toBe(true);
    const shellA = part(r, 'shellA'), gloveA = part(r, 'siliconeA');
    expect(shellA.intersect(gloveA).volume()).toBeLessThan(1);
    // The rails take silicone away from the glove and add it to the shell.
    expect(gloveA.volume()).toBeLessThan(part(plain, 'siliconeA').volume() - 20);
    expect(shellA.volume()).toBeGreaterThan(part(plain, 'shellA').volume() + 20);
  });

  it('shells have a flat back and stand on the table', () => {
    const r = results.get('sphere')!;
    for (const id of ['shellA', 'shellB', 'insertA', 'insertB']) expect(part(r, id).boundingBox().min[2], id).toBeCloseTo(0, 3);
    // Every bolt hole runs through a solid boss right to the back of the shell.
    const shell = part(r, 'shellA');
    const sec = shell.rotate([-90, 0, 0]).slice(-(shell.boundingBox().min[1] + 1));
    const area = (poly: [number, number][]) => poly.reduce((acc, p, i) => { const q = poly[(i + 1) % poly.length]; return acc + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
    const boltHoles = (sec.toPolygons() as [number, number][][]).map(area).filter((x) => x < -10 && x > -20);
    expect(boltHoles.length).toBeGreaterThanOrEqual(r.report.pins!);
  });

  it('the step: a plateau round the model, one wall, then one shifted plane to the edge', () => {
    const r = results.get('sphere')!;
    const gloveA = part(r, 'siliconeA'), gloveB = part(r, 'siliconeB');
    const insertA = part(r, 'insertA');
    const w = r.report.step!.width;
    // Close the glove: B moves onto A's parting face (the inserts are 8 mm thick together).
    expect(gloveA.intersect(gloveB.translate([0, -8, 0])).volume()).toBeLessThan(1);
    // Glove A reaches past the cut plane only outside the plateau (radius 20 + w round the sphere).
    const beyond = gloveA.trimByPlane([0, 1, 0], -4 + 0.05);
    expect(beyond.volume()).toBeGreaterThan(50);
    const core = wasm.Manifold.cylinder(40, 20 + w - 0.5, 20 + w - 0.5, 64, true).rotate([90, 0, 0]).translate([0, -4, part(r, 'masterA').boundingBox().min[2] + 20]);
    expect(beyond.intersect(core).volume()).toBeLessThan(1);
    // Insert A keeps its full face on the plateau and is lowered everywhere else, out to its edge.
    const face = insertA.trimByPlane([0, -1, 0], 4 - 0.05).trimByPlane([0, 1, 0], -4 - 0.05);
    const fb = face.boundingBox();
    expect(fb.max[0] - fb.min[0]).toBeLessThan(2 * (20 + w) + 1);
    // Shell A's flange comes down to the lowered plane, so it still seats on insert A.
    expect(part(r, 'shellA').boundingBox().max[1]).toBeCloseTo(-4 + 2, 1);
  });

  it('writes glove instructions and zips all parts', () => {
    const r = results.get('sphere')!;
    const readme = moldReadme({ modelName: 'sphere.stl', params: GLOVE, report: r.report, files: r.files, appVersion: 'test' });
    expect(readme).toMatch(/GLOVE \+ SHELL/);
    expect(readme).toMatch(/glove A/);
    const out = unzipSync(buildZip(r.files, readme, {}));
    expect(Object.keys(out)).toContain('shell-A.stl');
    expect(Object.keys(out)).not.toContain('base-plate.stl');
  });
});
