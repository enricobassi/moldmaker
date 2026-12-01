import Module, { type ManifoldToplevel, type Manifold } from 'manifold-3d/manifold';
import type { MeshData } from './types';

let instance: Promise<ManifoldToplevel> | null = null;

/**
 * Load the manifold-3d WASM module once.
 * In the browser pass the URL of manifold.wasm (from Vite's `?url` import);
 * in Node (tests) it is located next to manifold.js automatically.
 */
export function loadManifold(wasmUrl?: string): Promise<ManifoldToplevel> {
  if (!instance) {
    instance = Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined).then((wasm) => {
      wasm.setup();
      return wasm;
    });
  }
  return instance;
}

/**
 * Forget the loaded module so the next loadManifold() starts a fresh one.
 * Used after a WASM failure: the old instance's state can no longer be trusted.
 */
export function resetManifold(): void {
  instance = null;
}

/** Copy a Manifold's geometry into a plain mesh (positions only). */
export function toMeshData(m: Manifold): MeshData {
  const mesh = m.getMesh();
  const { numProp, vertProperties, triVerts } = mesh;
  const vertCount = vertProperties.length / numProp;
  const positions = new Float32Array(vertCount * 3);
  for (let i = 0; i < vertCount; i++) {
    positions[i * 3] = vertProperties[i * numProp];
    positions[i * 3 + 1] = vertProperties[i * numProp + 1];
    positions[i * 3 + 2] = vertProperties[i * numProp + 2];
  }
  return { positions, indices: new Uint32Array(triVerts) };
}

/** Build a Manifold from a plain mesh. Throws if the mesh is not a closed solid. */
export function fromMeshData(wasm: ManifoldToplevel, data: MeshData): Manifold {
  const mesh = new wasm.Mesh({
    numProp: 3,
    vertProperties: data.positions,
    triVerts: data.indices,
  });
  mesh.merge();
  return wasm.Manifold.ofMesh(mesh);
}
