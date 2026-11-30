import type { ManifoldToplevel } from 'manifold-3d/manifold';
import { toMeshData } from './manifold';
import type { PartResult } from './types';

/**
 * M0 smoke test for the geometry stack: a 40 mm cube minus a sphere of radius r,
 * then split in two by the plane x = 0 (as a mold split will be later).
 */
export function cubeMinusSphere(wasm: ManifoldToplevel, radius = 25): PartResult[] {
  const { Manifold } = wasm;
  const cube = Manifold.cube([40, 40, 40], true);
  const sphere = Manifold.sphere(radius, 96);
  const result = cube.subtract(sphere);
  // splitByPlane returns [side the normal points to, opposite side].
  const [pos, neg] = result.splitByPlane([1, 0, 0], 0);
  const parts: PartResult[] = [
    { name: 'half-A', mesh: toMeshData(pos), volume: pos.volume(), isManifold: pos.status() === 'NoError' },
    { name: 'half-B', mesh: toMeshData(neg), volume: neg.volume(), isManifold: neg.status() === 'NoError' },
  ];
  for (const m of [cube, sphere, result, pos, neg]) m.delete();
  return parts;
}
