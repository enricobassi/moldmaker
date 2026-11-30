import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { unzipSync, strFromU8 } from 'three/examples/jsm/libs/fflate.module.js';
import type { MeshData } from '../types';
import { unitsFrom3mf, type Units } from '../units';

export type ModelFormat = 'stl' | 'obj' | '3mf';

export interface LoadedModel {
  /** Triangle soup: positions, indices 0..n-1 (welded later by repair). */
  mesh: MeshData;
  format: ModelFormat;
  /** Units declared by the file, if the format has them (3MF only). */
  declaredUnits: Units | null;
}

export const ACCEPTED_EXTENSIONS = ['.stl', '.obj', '.3mf'];

export function formatFromName(name: string): ModelFormat | null {
  const ext = name.toLowerCase().split('.').pop();
  return ext === 'stl' || ext === 'obj' || ext === '3mf' ? ext : null;
}

/** Collect every mesh of an object tree into one triangle soup, with world transforms applied. */
export function objectToSoup(root: THREE.Object3D): MeshData {
  root.updateMatrixWorld(true);
  const chunks: Float32Array[] = [];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    let g = mesh.geometry as THREE.BufferGeometry;
    if (g.index) g = g.toNonIndexed();
    const pos = g.getAttribute('position');
    if (!pos) return;
    const out = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      out[i * 3] = v.x;
      out[i * 3 + 1] = v.y;
      out[i * 3 + 2] = v.z;
    }
    // A mirroring transform (negative determinant) flips triangle winding.
    if (mesh.matrixWorld.determinant() < 0) {
      for (let t = 0; t < out.length; t += 9) {
        for (let k = 0; k < 3; k++) {
          const tmp = out[t + 3 + k];
          out[t + 3 + k] = out[t + 6 + k];
          out[t + 6 + k] = tmp;
        }
      }
    }
    chunks.push(out);
  });
  return soupFromChunks(chunks);
}

function soupFromChunks(chunks: Float32Array[]): MeshData {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const positions = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    positions.set(c, o);
    o += c.length;
  }
  const indices = new Uint32Array(total / 3);
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  return { positions, indices };
}

function read3mfUnit(buffer: ArrayBuffer): string | null {
  try {
    const files = unzipSync(new Uint8Array(buffer));
    const modelPath = Object.keys(files).find((f) => /\.model$/i.test(f));
    if (!modelPath) return null;
    const head = strFromU8(files[modelPath].subarray(0, 4096));
    return /<model[^>]*\sunit="([a-z]+)"/i.exec(head)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Parse a model file. Runs on the main thread because the 3MF loader needs DOMParser,
 * which workers do not have. Parsing is fast; the heavy repair runs in the worker.
 */
export function parseModel(buffer: ArrayBuffer, fileName: string): LoadedModel {
  const format = formatFromName(fileName);
  if (!format) throw new Error(`Unsupported file type. Use ${ACCEPTED_EXTENSIONS.join(', ')}.`);
  let mesh: MeshData;
  let declaredUnits: Units | null = null;
  if (format === 'stl') {
    const geometry = new STLLoader().parse(buffer);
    mesh = objectToSoup(new THREE.Mesh(geometry));
  } else if (format === 'obj') {
    const text = new TextDecoder().decode(buffer);
    mesh = objectToSoup(new OBJLoader().parse(text));
  } else {
    const group = new ThreeMFLoader().parse(buffer);
    mesh = objectToSoup(group);
    declaredUnits = unitsFrom3mf(read3mfUnit(buffer));
  }
  if (mesh.indices.length === 0) throw new Error('The file contains no triangles.');
  return { mesh, format, declaredUnits };
}
