import * as Comlink from 'comlink';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { loadManifold, fromMeshData, toMeshData } from '../geometry/manifold';
import { repairMesh } from '../geometry/repair';
import { buildMessages, type HealthReport } from '../geometry/health';
import type { MeshData } from '../geometry/types';

function bboxSize(p: Float32Array): [number, number, number] {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k];
      if (p[i + k] > max[k]) max[k] = p[i + k];
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

const api = {
  async ping(): Promise<string> {
    await loadManifold(wasmUrl);
    return 'manifold-3d ready';
  },

  /** Repair a triangle soup and check it with manifold-3d. */
  async repair(soup: MeshData): Promise<{ mesh: MeshData; report: HealthReport; ms: number }> {
    const t0 = performance.now();
    const wasm = await loadManifold(wasmUrl);
    const { mesh: repaired, stats } = repairMesh(soup);
    let mesh = repaired;
    let watertight = false;
    let manifoldError: string | undefined;
    let volume = 0;
    try {
      const solid = fromMeshData(wasm, repaired);
      watertight = solid.status() === 'NoError' && !solid.isEmpty();
      volume = solid.volume();
      mesh = toMeshData(solid); // manifold's output is the canonical master mesh
      solid.delete();
    } catch (e) {
      manifoldError = (e as Error).message;
    }
    const report: HealthReport = {
      ...stats,
      watertight,
      manifoldError,
      volume,
      size: bboxSize(mesh.positions),
      messages: buildMessages(stats, watertight, manifoldError),
    };
    const ms = performance.now() - t0;
    return Comlink.transfer({ mesh, report, ms }, [mesh.positions.buffer, mesh.indices.buffer] as ArrayBuffer[]);
  },
};

export type GeometryApi = typeof api;
Comlink.expose(api);
