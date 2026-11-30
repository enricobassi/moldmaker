/** Plain, transferable triangle mesh (millimetres). */
export interface MeshData {
  /** xyz per vertex. */
  positions: Float32Array;
  /** 3 vertex indices per triangle, CCW = outward. */
  indices: Uint32Array;
}

export interface PartResult {
  name: string;
  mesh: MeshData;
  volume: number;
  isManifold: boolean;
}
