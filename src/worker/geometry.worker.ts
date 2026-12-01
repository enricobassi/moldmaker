import * as Comlink from 'comlink';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { loadManifold, fromMeshData, toMeshData } from '../geometry/manifold';
import { repairMesh } from '../geometry/repair';
import { buildMessages, type HealthReport } from '../geometry/health';
import type { MeshData } from '../geometry/types';
import { buildBoxMold, type MoldResult } from '../geometry/molds/box';
import type { BoxMoldParams } from '../geometry/molds/params';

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

const moldApi = {
  /** Build the box mold for a master already placed in mold coordinates. */
  async boxMold(master: MeshData, params: BoxMoldParams): Promise<{ result: MoldResult; ms: number }> {
    const t0 = performance.now();
    const wasm = await loadManifold(wasmUrl);
    const result = buildBoxMold(wasm, master, params);
    const buffers = new Set<ArrayBuffer>();
    for (const m of [...result.scene.map((s) => s.mesh), ...result.files.map((f) => f.mesh)]) {
      buffers.add(m.positions.buffer as ArrayBuffer);
      buffers.add(m.indices.buffer as ArrayBuffer);
    }
    return Comlink.transfer({ result, ms: performance.now() - t0 }, [...buffers]);
  },
};
Object.assign(api, moldApi);

export type GeometryApi = typeof api & typeof moldApi;
Comlink.expose(api);
