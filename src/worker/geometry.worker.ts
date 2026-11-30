import * as Comlink from 'comlink';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { loadManifold } from '../geometry/manifold';
import { cubeMinusSphere } from '../geometry/demo';
import type { PartResult } from '../geometry/types';

const api = {
  async ping(): Promise<string> {
    await loadManifold(wasmUrl);
    return 'manifold-3d ready';
  },

  async demo(radius: number): Promise<{ parts: PartResult[]; ms: number }> {
    const wasm = await loadManifold(wasmUrl);
    const t0 = performance.now();
    const parts = cubeMinusSphere(wasm, radius);
    const ms = performance.now() - t0;
    // Transfer mesh buffers instead of copying them.
    const transfers = parts.flatMap((p) => [p.mesh.positions.buffer, p.mesh.indices.buffer]);
    return Comlink.transfer({ parts, ms }, transfers as ArrayBuffer[]);
  },
};

export type GeometryApi = typeof api;
Comlink.expose(api);
