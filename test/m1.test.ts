import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import type { ManifoldToplevel } from 'manifold-3d/manifold';
import { loadManifold, fromMeshData, toMeshData } from '../src/geometry/manifold';
import { parseModel, formatFromName } from '../src/geometry/io/load';
import { repairMesh, weld, removeDuplicates, fillHoles, orientConsistently } from '../src/geometry/repair';
import { buildMessages } from '../src/geometry/health';
import { computePlacement, layFlat, rotateAbout, transformMesh, IDENTITY_QUAT } from '../src/geometry/placement';
import { suggestUnits } from '../src/geometry/units';
import { meshVolume } from '../src/geometry/stl';
import type { MeshData } from '../src/geometry/types';

let wasm: ManifoldToplevel;
beforeAll(async () => {
  wasm = await loadManifold();
});

const model = (name: string) => {
  const buf = readFileSync(new URL(`./models/${name}`, import.meta.url));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

/** Triangle soup (every triangle has its own 3 vertices), like a raw STL. */
function soupOf(m: MeshData): MeshData {
  const positions = new Float32Array(m.indices.length * 3);
  m.indices.forEach((v, i) => positions.set(m.positions.subarray(v * 3, v * 3 + 3), i * 3));
  return { positions, indices: new Uint32Array(m.indices.length).map((_, i) => i) };
}

describe('import', () => {
  it('detects formats by extension', () => {
    expect(formatFromName('a.STL')).toBe('stl');
    expect(formatFromName('b.obj')).toBe('obj');
    expect(formatFromName('c.3mf')).toBe('3mf');
    expect(formatFromName('d.step')).toBeNull();
  });

  it('parses a binary STL into a triangle soup', () => {
    const { mesh, format } = parseModel(model('sphere-r25.stl'), 'sphere-r25.stl');
    expect(format).toBe('stl');
    expect(mesh.indices.length / 3).toBe(2048);
    expect(mesh.positions.length).toBe(2048 * 9);
  });

  it('parses ASCII STL', () => {
    const text = `solid t
facet normal 0 0 1
 outer loop
  vertex 0 0 0
  vertex 1 0 0
  vertex 0 1 0
 endloop
endfacet
endsolid t`;
    const { mesh } = parseModel(new TextEncoder().encode(text).buffer as ArrayBuffer, 't.stl');
    expect(mesh.indices.length).toBe(3);
  });

  it('parses OBJ (quads are triangulated)', () => {
    const obj = ['v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0', 'f 1 2 3 4'].join('\n');
    const { mesh } = parseModel(new TextEncoder().encode(obj).buffer as ArrayBuffer, 'q.obj');
    expect(mesh.indices.length / 3).toBe(2);
  });

  it('rejects unsupported files', () => {
    expect(() => parseModel(new ArrayBuffer(10), 'x.step')).toThrow(/Unsupported/);
  });
});

describe('repair', () => {
  it('separates two solids that touch along an edge (more than two triangles per edge)', () => {
    // Two cubes meeting only along the edge x = 10, y = 10.
    const a = toMeshData(wasm.Manifold.cube([10, 10, 10]));
    const b = toMeshData(wasm.Manifold.cube([10, 10, 10]).translate([10, 10, 0]));
    const soup = { positions: new Float32Array([...soupOf(a).positions, ...soupOf(b).positions]), indices: new Uint32Array(0) };
    soup.indices = Uint32Array.from({ length: soup.positions.length / 3 }, (_, i) => i);
    const { mesh, stats } = repairMesh(soup);
    expect(stats.pinchesFixed).toBeGreaterThan(0);
    expect(stats.nonManifoldEdges).toBe(0);
    const solid = fromMeshData(wasm, mesh);
    expect(solid.status()).toBe('NoError');
    expect(solid.volume()).toBeCloseTo(2000, 3);
  });

  it('drops loose fragments with no volume', () => {
    const cube = soupOf(toMeshData(wasm.Manifold.cube([10, 10, 10])));
    // A flat closed "tetrahedron" (all four points in one plane) floating beside the cube.
    const p = [30, 0, 0, 34, 0, 0, 30, 4, 0, 33, 3, 0];
    const flat = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3].flatMap((v) => p.slice(v * 3, v * 3 + 3));
    const positions = new Float32Array([...cube.positions, ...flat]);
    const { mesh, stats } = repairMesh({ positions, indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) });
    expect(stats.fragmentsRemoved).toBe(1);
    expect(stats.components).toBe(1);
    expect(fromMeshData(wasm, mesh).volume()).toBeCloseTo(1000, 3);
  });

  it('welds a triangle soup back into a shared-vertex mesh', () => {
    const cube = toMeshData(wasm.Manifold.cube([10, 10, 10]));
    const w = weld(soupOf(cube));
    expect(w.verts.length / 3).toBe(8);
  });

  it('clean mesh passes through unchanged and is watertight', () => {
    const sphere = toMeshData(wasm.Manifold.sphere(10, 32));
    const { mesh, stats } = repairMesh(soupOf(sphere));
    expect(stats.flippedTriangles + stats.holesFilled + stats.degenerateRemoved + stats.duplicatesRemoved).toBe(0);
    expect(stats.openEdges).toBe(0);
    expect(fromMeshData(wasm, mesh).volume()).toBeCloseTo(meshVolume(sphere), 1);
  });

  it('repairs the broken cube (missing + flipped triangle) into an 8000 mm³ solid', () => {
    const { mesh: soup } = parseModel(model('broken-cube.stl'), 'broken-cube.stl');
    const { mesh, stats } = repairMesh(soup);
    expect(stats.holesFilled).toBe(1);
    expect(stats.flippedTriangles).toBe(1);
    const solid = fromMeshData(wasm, mesh);
    expect(solid.status()).toBe('NoError');
    expect(solid.volume()).toBeCloseTo(8000, 3);
  });

  it('turns an inside-out model the right way out', () => {
    const cube = toMeshData(wasm.Manifold.cube([10, 10, 10]));
    const inverted = { positions: cube.positions, indices: cube.indices.slice() };
    for (let t = 0; t < inverted.indices.length; t += 3) {
      [inverted.indices[t + 1], inverted.indices[t + 2]] = [inverted.indices[t + 2], inverted.indices[t + 1]];
    }
    expect(meshVolume(inverted)).toBeLessThan(0);
    const { mesh, stats } = repairMesh(inverted);
    expect(stats.invertedComponents).toBe(1);
    expect(meshVolume(mesh)).toBeCloseTo(1000, 3);
  });

  it('removes duplicate triangles and cancels opposite pairs', () => {
    const tris = new Uint32Array([0, 1, 2, 1, 2, 0, 3, 4, 5, 3, 5, 4]);
    const { tris: out, removed } = removeDuplicates(tris);
    expect(out.length / 3).toBe(1); // one copy of 0-1-2; 3-4-5 pair cancels out
    expect(removed).toBe(3);
  });

  it('fills a square hole with a fan that matches orientation', () => {
    // Open box: cube without its top two triangles.
    const cube = toMeshData(wasm.Manifold.cube([10, 10, 10]));
    const keep: number[] = [];
    for (let t = 0; t < cube.indices.length; t += 3) {
      const zs = [0, 1, 2].map((k) => cube.positions[cube.indices[t + k] * 3 + 2]);
      if (!zs.every((z) => z === 10)) keep.push(cube.indices[t], cube.indices[t + 1], cube.indices[t + 2]);
    }
    const res = fillHoles(new Uint32Array(keep), cube.positions.length / 3, 1000);
    expect(res.filled).toBe(1);
    expect(res.added).toBe(2);
    expect(meshVolume({ positions: cube.positions, indices: res.tris })).toBeCloseTo(1000, 3);
  });

  it('orients a component with mixed winding', () => {
    const sphere = toMeshData(wasm.Manifold.sphere(5, 16));
    const tris = sphere.indices.slice();
    for (let t = 0; t < 10 * 3; t += 3) [tris[t + 1], tris[t + 2]] = [tris[t + 2], tris[t + 1]];
    const { tris: fixed, flipped } = orientConsistently(tris, sphere.positions.length / 3);
    expect(flipped).toBe(10);
    // Orientation is now consistent; the overall sign is fixed by fixInvertedComponents.
    expect(Math.abs(meshVolume({ positions: sphere.positions, indices: fixed }))).toBeCloseTo(meshVolume(sphere), 3);
  });

  it('builds plain-language messages', () => {
    const { stats } = repairMesh(parseModel(model('broken-cube.stl'), 'b.stl').mesh);
    const msgs = buildMessages(stats, true);
    expect(msgs[0].level).toBe('ok');
    expect(msgs.map((m) => m.text).join(' ')).toMatch(/closed 1 hole/);
    expect(buildMessages(stats, false)[0].level).toBe('error');
  });
});

describe('placement', () => {
  const cube = () => toMeshData(wasm.Manifold.cube([10, 20, 30]).translate([5, 5, 5]));

  it('stands the model on z = 0, centred on the Z axis', () => {
    const m = cube();
    const pl = computePlacement(m, IDENTITY_QUAT, 1);
    const placed = transformMesh(m, pl.matrix);
    const box = new THREE.Box3().setFromBufferAttribute(new THREE.BufferAttribute(placed.positions, 3));
    expect(box.min.z).toBeCloseTo(0, 5);
    expect((box.min.x + box.max.x) / 2).toBeCloseTo(0, 5);
    expect((box.min.y + box.max.y) / 2).toBeCloseTo(0, 5);
    expect(pl.size).toEqual([10, 20, 30]);
  });

  it('applies uniform scale (e.g. inches → mm)', () => {
    expect(computePlacement(cube(), IDENTITY_QUAT, 25.4).size[2]).toBeCloseTo(762, 3);
  });

  it('lay flat turns the clicked face normal to point down', () => {
    const q = layFlat(IDENTITY_QUAT, new THREE.Vector3(1, 0, 0)); // click the +X face
    const n = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(...q));
    expect(n.z).toBeCloseTo(-1, 6);
    // The 10 mm X side becomes the height.
    expect(computePlacement(cube(), q, 1).size[2]).toBeCloseTo(10, 4);
  });

  it('lay flat works from an already rotated state', () => {
    const q0 = rotateAbout(IDENTITY_QUAT, 'y', 37);
    const worldN = new THREE.Vector3(0.3, -0.5, 0.8).normalize();
    const q = layFlat(q0, worldN);
    const local = worldN.clone().applyQuaternion(new THREE.Quaternion(...q0).invert());
    expect(local.applyQuaternion(new THREE.Quaternion(...q)).z).toBeCloseTo(-1, 6);
  });

  it('suggests units for tiny models', () => {
    expect(suggestUnits(3)).toBe('in');
    expect(suggestUnits(0.1)).toBe('m');
    expect(suggestUnits(40)).toBeNull();
  });
});
