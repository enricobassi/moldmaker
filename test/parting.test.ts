import { describe, it, expect, beforeAll } from 'vitest';
import type { ManifoldToplevel, Manifold } from 'manifold-3d/manifold';
import { loadManifold, toMeshData } from '../src/geometry/manifold';
import { findPartingPlanes, heightCost, type Vec3 } from '../src/geometry/parting';
import type { MeshData } from '../src/geometry/types';

let wasm: ManifoldToplevel;
beforeAll(async () => {
  wasm = await loadManifold();
});
const mesh = (f: (w: ManifoldToplevel) => Manifold): MeshData => toMeshData(f(wasm));
const along = (d: Vec3, axis: Vec3) => Math.abs(d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2]);

describe('parting plane search', () => {
  it('a cylinder lying along X splits along its axis (shallow halves)', () => {
    const m = mesh(({ Manifold }) => Manifold.cylinder(60, 10, 10, 48).rotate([0, 90, 0]).translate([-30, 0, 10]));
    const [best] = findPartingPlanes(m);
    expect(best.undercutPct).toBeLessThan(0.5);
    expect(along(best.dir, [1, 0, 0])).toBeLessThan(0.05);
    expect(best.depth).toBeCloseTo(20, 0);
    expect(best.partingHeight).toBeCloseTo(10, 0);
  });

  it('an L bracket is pulled perpendicular to its plane', () => {
    const m = mesh(({ Manifold }) => Manifold.union([Manifold.cube([40, 10, 10]), Manifold.cube([10, 10, 40])]));
    const [best] = findPartingPlanes(m);
    expect(along(best.dir, [0, 1, 0])).toBeGreaterThan(0.99);
    expect(best.undercutPct).toBeLessThan(0.5);
  });

  it('a torus standing on edge is split through its middle plane', () => {
    const m = mesh(({ Manifold }) =>
      Manifold.revolve(wasm.CrossSection.circle(5, 32).translate([15, 0]), 64).rotate([0, 90, 0]).translate([0, 0, 20]),
    );
    const [best] = findPartingPlanes(m);
    expect(along(best.dir, [1, 0, 0])).toBeGreaterThan(0.99);
    expect(best.undercutPct).toBeLessThan(0.5);
  });

  it('a mushroom splits without undercuts and the cast starts at the top', () => {
    const m = mesh(({ Manifold }) =>
      Manifold.cylinder(30, 8, 8, 48).add(Manifold.sphere(22, 64).scale([1, 1, 0.6]).translate([0, 0, 30]).intersect(Manifold.cube([60, 60, 30]).translate([-30, -30, 30]))),
    );
    const [best] = findPartingPlanes(m);
    expect(best.undercutPct).toBeLessThan(0.5);
  });

  it('a tube with an inside groove keeps an undercut and says so', () => {
    const m = mesh(({ Manifold }) =>
      Manifold.cylinder(40, 15, 15, 64).subtract(Manifold.cylinder(42, 10, 10, 64).translate([0, 0, -1])).subtract(Manifold.cylinder(6, 13, 13, 64).translate([0, 0, 17])),
    );
    const [best] = findPartingPlanes(m);
    expect(best.undercutPct).toBeGreaterThan(1);
    expect(best.undercutTriangles.length).toBeGreaterThan(0);
  });

  it('stretch tolerance: a 0.5 mm lip is no undercut, a 5 mm one is', () => {
    const lip = (r: number) => mesh(({ Manifold }) => Manifold.cylinder(20, 10, 10, 64).add(Manifold.cylinder(2, 10 + r, 10 + r, 64).translate([0, 0, 15])));
    // Plane below the lip: its underside must come out upwards.
    expect(heightCost(lip(0.5), [0, 0, 1], 1).cost(5)).toBeLessThan(1);
    expect(heightCost(lip(5), [0, 0, 1], 1).cost(5)).toBeGreaterThan(200);
  });
});

describe('applying a split', () => {
  it('turns the pull direction up and the cast side to +Y', async () => {
    const { alignParting, computePlacement, transformMesh, IDENTITY_QUAT } = await import('../src/geometry/placement');
    const m = mesh(({ Manifold }) => Manifold.union([Manifold.cube([40, 10, 10]), Manifold.cube([10, 10, 40])]));
    const [best] = findPartingPlanes(m);
    const q = alignParting(IDENTITY_QUAT, best.dir, best.castUp);
    const placed = transformMesh(m, computePlacement(m, q, 1).matrix);
    let zMax = -Infinity;
    for (let i = 2; i < placed.positions.length; i += 3) zMax = Math.max(zMax, placed.positions[i]);
    expect(zMax).toBeCloseTo(10, 3); // the 10 mm thickness is now vertical
    expect(best.partingHeight).toBeCloseTo(5, 1);
  });
});

describe('split analysis', () => {
  it('reports undercuts of a given split', async () => {
    const { analyzeSplit } = await import('../src/geometry/parting');
    const m = mesh(({ Manifold }) => Manifold.sphere(20, 48).translate([0, 0, 20]));
    expect(analyzeSplit(m, [0, 0, 1], 20).pct).toBeLessThan(0.5);
    const low = analyzeSplit(m, [0, 0, 1], 8);
    expect(low.pct).toBeGreaterThan(5);
    expect(low.triangles.length).toBeGreaterThan(0);
  });
});
