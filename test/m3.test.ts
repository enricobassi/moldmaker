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
}, 120000);

const part = (r: MoldResult, id: string): Manifold => fromMeshData(wasm, r.scene.find((s) => s.id === id)!.mesh);

describe('glove + shell mold', () => {
  it('makes watertight parts that fit together', () => {
    for (const [name, r] of results) {
      expect(r.report.style, name).toBe('glove');
      expect(r.report.collisions, name).toEqual([]);
      expect(r.files.map((f) => f.file), name).toEqual(['base-plate.stl', 'insert-A.stl', 'insert-B.stl', 'shell-A.stl', 'shell-B.stl', 'pin.stl']);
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
    expect(Math.abs(a.volume - b.volume) / b.volume).toBeLessThan(0.1);
    expect(r.report.airPockets).toEqual([]);
  });

  it('each shell half slides straight off its glove half', () => {
    // The meshed glove surface has sub-millimetre ripples on its steep edges:
    // allow a squeeze of 0.2 % of the glove volume, which silicone takes easily.
    for (const [name, r] of results) {
      const shellA = part(r, 'shellA'), shellB = part(r, 'shellB');
      const gloveA = part(r, 'siliconeA'), gloveB = part(r, 'siliconeB');
      for (const d of [0.5, 2, 6, 15]) {
        expect(shellA.translate([0, -d, 0]).intersect(gloveA).volume(), `${name} A ${d}`).toBeLessThan(0.002 * gloveA.volume());
        expect(shellB.translate([0, d, 0]).intersect(gloveB).volume(), `${name} B ${d}`).toBeLessThan(0.002 * gloveB.volume());
      }
    }
  });

  it('the glove halves interlock with the step', () => {
    const r = results.get('sphere')!;
    const gloveA = part(r, 'siliconeA'), gloveB = part(r, 'siliconeB');
    // Close the glove: B moves onto A's parting face (the inserts are 8 mm thick together).
    const lip = gloveA.trimByPlane([0, 1, 0], -4 + 0.05);
    expect(lip.volume()).toBeGreaterThan(50);
    expect(gloveA.intersect(gloveB.translate([0, -8, 0])).volume()).toBeLessThan(1);
  });

  it('writes glove instructions and zips all parts', () => {
    const r = results.get('sphere')!;
    const readme = moldReadme({ modelName: 'sphere.stl', params: GLOVE, report: r.report, files: r.files, appVersion: 'test' });
    expect(readme).toMatch(/GLOVE \+ SHELL/);
    expect(readme).toMatch(/glove A/);
    const out = unzipSync(buildZip(r.files, readme, {}));
    expect(Object.keys(out)).toContain('shell-A.stl');
    expect(Object.keys(out)).toContain('pin.stl');
  });
});
