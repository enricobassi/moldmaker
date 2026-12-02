import * as THREE from 'three';
import type { MeshData } from './types';

export type Quat = [number, number, number, number];
export const IDENTITY_QUAT: Quat = [0, 0, 0, 1];

export interface Placement {
  /** Full transform from file coordinates to mold coordinates (mm, Z up). */
  matrix: THREE.Matrix4;
  /** Size of the placed model in mm. */
  size: [number, number, number];
}

/**
 * Rotate and scale the model, then move it so it stands on z = 0 and is
 * centred on the Z axis. This is the master's position for every mold type.
 */
export function computePlacement(mesh: MeshData, rotation: Quat, scale: number): Placement {
  const rs = new THREE.Matrix4().compose(
    new THREE.Vector3(),
    new THREE.Quaternion(...rotation),
    new THREE.Vector3(scale, scale, scale),
  );
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) box.expandByPoint(v.set(p[i], p[i + 1], p[i + 2]).applyMatrix4(rs));
  if (box.isEmpty()) return { matrix: rs, size: [0, 0, 0] };
  const center = box.getCenter(new THREE.Vector3());
  const t = new THREE.Matrix4().makeTranslation(-center.x, -center.y, -box.min.z);
  const size = box.getSize(new THREE.Vector3());
  return { matrix: t.multiply(rs), size: [size.x, size.y, size.z] };
}

/**
 * Rotation that makes the clicked face lie flat on the build plate:
 * its outward normal (in placed/world coordinates) is turned to point straight down.
 */
export function layFlat(current: Quat, worldNormal: THREE.Vector3): Quat {
  const n = worldNormal.clone().normalize();
  const down = new THREE.Vector3(0, 0, -1);
  const q = new THREE.Quaternion().setFromUnitVectors(n, down);
  const result = q.multiply(new THREE.Quaternion(...current)).normalize();
  return [result.x, result.y, result.z, result.w];
}

/** Rotate by `degrees` about a world axis, applied after the current rotation. */
export function rotateAbout(current: Quat, axis: 'x' | 'y' | 'z', degrees: number): Quat {
  const a = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
  const q = new THREE.Quaternion().setFromAxisAngle(a, THREE.MathUtils.degToRad(degrees));
  const result = q.multiply(new THREE.Quaternion(...current)).normalize();
  return [result.x, result.y, result.z, result.w];
}

/** Rotate by `degrees` about any world axis (unit vector), applied after the current rotation. */
export function rotateAboutAxis(current: Quat, axis: [number, number, number], degrees: number): Quat {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis).normalize(), THREE.MathUtils.degToRad(degrees));
  const result = q.multiply(new THREE.Quaternion(...current)).normalize();
  return [result.x, result.y, result.z, result.w];
}

/**
 * Rotation that turns a parting plane horizontal: the pull direction `dir`
 * (placed coordinates) points up, then a turn about Z makes `castUp` (the side
 * where the pour channel starts) point along +Y.
 */
export function alignParting(current: Quat, dir: [number, number, number], castUp: [number, number, number]): Quat {
  const q1 = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...dir).normalize(), new THREE.Vector3(0, 0, 1));
  const e = new THREE.Vector3(...castUp).applyQuaternion(q1);
  const qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2 - Math.atan2(e.y, e.x));
  const result = qz.multiply(q1).multiply(new THREE.Quaternion(...current)).normalize();
  return [result.x, result.y, result.z, result.w];
}

/** Bake a transform into a copy of the mesh (used when handing the master to mold generation). */
export function transformMesh(mesh: MeshData, matrix: THREE.Matrix4): MeshData {
  const out = new Float32Array(mesh.positions.length);
  const v = new THREE.Vector3();
  for (let i = 0; i < out.length; i += 3) {
    v.set(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]).applyMatrix4(matrix);
    out[i] = v.x;
    out[i + 1] = v.y;
    out[i + 2] = v.z;
  }
  return { positions: out, indices: mesh.indices.slice() };
}
