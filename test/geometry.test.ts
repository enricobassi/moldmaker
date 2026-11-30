import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ManifoldToplevel } from 'manifold-3d/manifold';
import { loadManifold, toMeshData, fromMeshData } from '../src/geometry/manifold';
import { cubeMinusSphere } from '../src/geometry/demo';
import { writeBinaryStl, meshVolume } from '../src/geometry/stl';
import type { MeshData } from '../src/geometry/types';

let wasm: ManifoldToplevel;
beforeAll(async () => {
  wasm = await loadManifold();
});

/** Minimal binary STL reader for tests (the real importer comes in M1). */
function readStl(path: string): MeshData {
  const buf = readFileSync(new URL(path, import.meta.url));
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = view.getUint32(80, true);
  const positions = new Float32Array(n * 9);
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 9; k++) positions[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true);
  }
  const indices = new Uint32Array(n * 3).map((_, i) => i);
  return { positions, indices };
}

describe('manifold-3d engine', () => {
  it('computes exact cube volume', () => {
    const cube = wasm.Manifold.cube([10, 20, 30]);
    expect(cube.volume()).toBeCloseTo(6000, 6);
    cube.delete();
  });

  it('cube minus sphere splits into two manifold halves of equal volume', () => {
    const parts = cubeMinusSphere(wasm, 25);
    expect(parts).toHaveLength(2);
    for (const p of parts) expect(p.isManifold).toBe(true);
    expect(parts[0].volume).toBeCloseTo(parts[1].volume, 0);
    // half-A is the +X side, half-B the -X side (the viewer explodes them apart along X).
    const minX = (p: (typeof parts)[number]) => Math.min(...Array.from(p.mesh.positions).filter((_, i) => i % 3 === 0));
    expect(minX(parts[0])).toBeGreaterThanOrEqual(-1e-4);
    expect(minX(parts[1])).toBeLessThan(-1);
    // 40³ minus the part of the sphere inside the cube; must be less than the cube.
    const total = parts[0].volume + parts[1].volume;
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(64000);
  });

  it('round-trips a mesh through MeshData and keeps volume', () => {
    const sphere = wasm.Manifold.sphere(10, 48);
    const data = toMeshData(sphere);
    const back = fromMeshData(wasm, data);
    expect(back.volume()).toBeCloseTo(sphere.volume(), 3);
    expect(meshVolume(data)).toBeCloseTo(sphere.volume(), 1);
    sphere.delete();
    back.delete();
  });
});

describe('binary STL writer', () => {
  it('writes 84 + 50·n bytes with the right triangle count', () => {
    const cube = wasm.Manifold.cube([1, 1, 1]);
    const data = toMeshData(cube);
    const buf = writeBinaryStl(data);
    const n = data.indices.length / 3;
    expect(buf.byteLength).toBe(84 + 50 * n);
    expect(new DataView(buf).getUint32(80, true)).toBe(n);
    cube.delete();
  });
});

describe('test model set', () => {
  it.each([
    ['cube-20mm.stl', 8000],
    ['sphere-r25.stl', 65080],
    ['mushroom-undercut.stl', 19320],
    ['ring-torus.stl', 12689],
  ])('%s loads as a manifold solid', (file, volume) => {
    const m = fromMeshData(wasm, readStl(`./models/${file}`));
    expect(m.status()).toBe('NoError');
    expect(m.volume()).toBeCloseTo(volume, -1);
    m.delete();
  });

  it('broken-cube.stl is rejected (repair path needed, M1)', () => {
    expect(() => fromMeshData(wasm, readStl('./models/broken-cube.stl'))).toThrow(/manifold/i);
  });
});
