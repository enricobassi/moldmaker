import * as Comlink from 'comlink';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { loadManifold, resetManifold, fromMeshData, toMeshData } from '../geometry/manifold';
import { repairMesh } from '../geometry/repair';
import { buildMessages, type HealthReport } from '../geometry/health';
import type { MeshData } from '../geometry/types';
import { buildBoxMold, type MoldResult } from '../geometry/molds/box';
import type { BoxMoldParams } from '../geometry/molds/params';
import { findPartingPlanes, analyzeSplit, type PartingCandidate } from '../geometry/parting';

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

/** Above this many triangles the master is simplified for mold generation. */
const MOLD_MAX_TRIANGLES = 250000;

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
    // Very detailed models are simplified for the mold: below the resolution
    // of a print, and they would exhaust the engine's memory in the browser.
    let note: string | null = null;
    const inputTris = master.indices.length / 3;
    if (inputTris > MOLD_MAX_TRIANGLES) {
      const wasm = await loadManifold(wasmUrl);
      const solid = fromMeshData(wasm, master);
      for (const tol of [0.02, 0.05, 0.1, 0.15]) {
        const simple = solid.simplify(tol);
        const n = simple.numTri();
        if (n <= MOLD_MAX_TRIANGLES || tol === 0.15) {
          master = toMeshData(simple);
          note = `The model was simplified from ${inputTris.toLocaleString('en')} to ${n.toLocaleString('en')} triangles for the mold (shape kept within ${tol} mm, finer than a print shows).`;
          simple.delete();
          break;
        }
        simple.delete();
      }
      solid.delete();
    }
    let result: MoldResult;
    const tooBig = (e: unknown) =>
      /memory|null function|out of bounds|is not a function/i.test(String((e as Error)?.message ?? e))
        ? new Error(`The geometry engine ran out of memory on this model (${(master.indices.length / 3).toLocaleString('en')} triangles). Reload the page, or simplify the model (for example to about 200,000 triangles in your slicer or Blender) and load it again.`)
        : e;
    try {
      result = buildBoxMold(await loadManifold(wasmUrl), master, params);
    } catch (e) {
      // A failure inside the WASM engine can leave it unusable for every later
      // call. Start a fresh engine and try once more before giving up.
      console.warn('Mold build failed, retrying with a fresh geometry engine:', e);
      resetManifold();
      try {
        result = buildBoxMold(await loadManifold(wasmUrl), master, params);
      } catch (e2) {
        resetManifold();
        throw tooBig(e2);
      }
    }
    if (note) result.report.warnings.unshift(note);
    const buffers = new Set<ArrayBuffer>();
    for (const m of [...result.scene.map((s) => s.mesh), ...result.files.map((f) => f.mesh)]) {
      buffers.add(m.positions.buffer as ArrayBuffer);
      buffers.add(m.indices.buffer as ArrayBuffer);
    }
    return Comlink.transfer({ result, ms: performance.now() - t0 }, [...buffers]);
  },

  /** Undercuts of a horizontal split at height h (placed coordinates). */
  async splitAnalysis(master: MeshData, h: number, tolerance: number): Promise<{ triangles: Uint32Array; pct: number }> {
    const r = analyzeSplit(master, [0, 0, 1], h, tolerance);
    return Comlink.transfer(r, [r.triangles.buffer as ArrayBuffer]);
  },

  /** Parting planes with the fewest undercuts, for a master in placed coordinates. */
  async partingPlanes(master: MeshData, tolerance: number): Promise<{ candidates: PartingCandidate[]; ms: number }> {
    const t0 = performance.now();
    const wasm = await loadManifold(wasmUrl);
    // Search on a simplified copy of big meshes; the final numbers use the full mesh.
    let searchMesh: MeshData | undefined;
    if (master.indices.length / 3 > 20000) {
      const solid = fromMeshData(wasm, master);
      const size = bboxSize(master.positions);
      let tol = 0.001 * Math.hypot(...size);
      for (let i = 0; i < 6; i++) {
        const simple = solid.simplify(tol);
        const m = toMeshData(simple);
        simple.delete();
        searchMesh = m;
        if (m.indices.length / 3 <= 20000) break;
        tol *= 2;
      }
      solid.delete();
    }
    const candidates = findPartingPlanes(master, { tolerance, searchMesh });
    return Comlink.transfer({ candidates, ms: performance.now() - t0 }, candidates.map((c) => c.undercutTriangles.buffer as ArrayBuffer));
  },
};
Object.assign(api, moldApi);

export type GeometryApi = typeof api & typeof moldApi;
Comlink.expose(api);
