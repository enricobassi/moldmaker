import type { MeshData } from '../types';
import { ZColumnIndex } from '../raycast';
import type { Vec3 } from './channels';

/**
 * Air-trap check (plan 5.5.3). The cavity (master + rods, z >= 0) is voxelized.
 * When casting, the mold is turned over: "up" is -Z in mold coordinates and the
 * openings are the cavity cells touching z = 0. Air can leave a cell only by
 * moving up or sideways, so we flood from the openings moving sideways or
 * *down* (+Z). Cavity cells never reached hold trapped air.
 */

export interface AirPocket {
  volume: number;
  center: Vec3;
}

export interface AirTrapResult {
  voxel: number;
  cavityVolume: number;
  pockets: AirPocket[];
}

export function checkAirTraps(cavity: MeshData, opts: { voxel?: number; minPocket?: number } = {}): AirTrapResult {
  const index = new ZColumnIndex(cavity);
  const sx = index.maxX - index.minX, sy = index.maxY - index.minY, sz = index.maxZ;
  const maxDim = Math.max(sx, sy, sz);
  const vox = opts.voxel ?? Math.min(0.8, Math.max(maxDim / 160, 0.25));
  const minPocket = opts.minPocket ?? 1;
  const nx = Math.max(1, Math.ceil(sx / vox)), ny = Math.max(1, Math.ceil(sy / vox)), nz = Math.max(1, Math.ceil(sz / vox));
  const N = nx * ny * nz;
  const at = (i: number, j: number, k: number) => (k * ny + j) * nx + i;

  // 1 = cavity, 2 = reached by the flood.
  const grid = new Uint8Array(N);
  let cavityCells = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = index.minX + (i + 0.5) * vox + 1.234e-5;
      const y = index.minY + (j + 0.5) * vox + 2.345e-5;
      const hits = index.hitsZ(x, y);
      for (let h = 0; h + 1 < hits.length; h += 2) {
        const k0 = Math.max(0, Math.ceil(hits[h] / vox - 0.5));
        const k1 = Math.min(nz - 1, Math.floor(hits[h + 1] / vox - 0.5));
        for (let k = k0; k <= k1; k++) { grid[at(i, j, k)] = 1; cavityCells++; }
      }
    }
  }

  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = at(i, j, 0);
    if (grid[c] === 1) { grid[c] = 2; queue[tail++] = c; }
  }
  const layer = nx * ny;
  while (head < tail) {
    const c = queue[head++];
    const k = Math.floor(c / layer), rem = c - k * layer, j = Math.floor(rem / nx), i = rem - j * nx;
    const next = [
      i > 0 ? c - 1 : -1,
      i < nx - 1 ? c + 1 : -1,
      j > 0 ? c - nx : -1,
      j < ny - 1 ? c + nx : -1,
      k < nz - 1 ? c + layer : -1, // down when casting
    ];
    for (const d of next) if (d >= 0 && grid[d] === 1) { grid[d] = 2; queue[tail++] = d; }
  }

  // Group the cells that were never reached into pockets.
  const pockets: AirPocket[] = [];
  const cellVol = vox * vox * vox;
  for (let c0 = 0; c0 < N; c0++) {
    if (grid[c0] !== 1) continue;
    head = tail = 0;
    queue[tail++] = c0;
    grid[c0] = 3;
    let n = 0, cx = 0, cy = 0, cz = 0;
    while (head < tail) {
      const c = queue[head++];
      const k = Math.floor(c / layer), rem = c - k * layer, j = Math.floor(rem / nx), i = rem - j * nx;
      n++; cx += i; cy += j; cz += k;
      const next = [
        i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1,
        j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1,
        k > 0 ? c - layer : -1, k < nz - 1 ? c + layer : -1,
      ];
      for (const d of next) if (d >= 0 && grid[d] === 1) { grid[d] = 3; queue[tail++] = d; }
    }
    const volume = n * cellVol;
    if (volume > minPocket) {
      pockets.push({
        volume,
        center: [index.minX + (cx / n + 0.5) * vox, index.minY + (cy / n + 0.5) * vox, (cz / n + 0.5) * vox],
      });
    }
  }
  pockets.sort((a, b) => b.volume - a.volume);
  return { voxel: vox, cavityVolume: cavityCells * cellVol, pockets };
}
