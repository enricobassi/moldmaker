import { useEffect, useMemo, useState } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, Grid, GizmoHelper, GizmoViewport } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import * as THREE from 'three';
import type { MeshData } from '../geometry/types';
import type { Placement } from '../geometry/placement';

interface MasterProps {
  mesh: MeshData;
  placement: Placement;
  layFlatMode: boolean;
  onLayFlat: (worldNormal: THREE.Vector3) => void;
}

function useGeometry(mesh: MeshData) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }, [mesh]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return geometry;
}

function Master({ mesh, placement, layFlatMode, onLayFlat }: MasterProps) {
  const geometry = useGeometry(mesh);
  const [hoverFace, setHoverFace] = useState<number | null>(null);

  useEffect(() => {
    if (!layFlatMode) setHoverFace(null);
    document.body.style.cursor = layFlatMode ? 'crosshair' : '';
    return () => {
      document.body.style.cursor = '';
    };
  }, [layFlatMode]);

  // A single highlighted triangle under the cursor in lay-flat mode.
  const highlight = useMemo(() => {
    if (hoverFace === null) return null;
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(9);
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[hoverFace * 3 + k];
      p.set(mesh.positions.subarray(v * 3, v * 3 + 3), k * 3);
    }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    return g;
  }, [hoverFace, mesh]);

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    if (!layFlatMode) return;
    e.stopPropagation();
    setHoverFace(e.faceIndex ?? null);
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (!layFlatMode || !e.face) return;
    e.stopPropagation();
    // Use the true triangle normal (not interpolated) so flat faces land exactly flat.
    const i = e.faceIndex!;
    const v = (k: number) => {
      const idx = mesh.indices[i * 3 + k] * 3;
      return new THREE.Vector3(mesh.positions[idx], mesh.positions[idx + 1], mesh.positions[idx + 2]).applyMatrix4(placement.matrix);
    };
    const a = v(0), b = v(1), c = v(2);
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    onLayFlat(n);
  };

  return (
    <group matrixAutoUpdate={false} matrix={placement.matrix}>
      <mesh
        geometry={geometry}
        onPointerMove={onMove}
        onPointerOut={() => setHoverFace(null)}
        onClick={onClick}
      >
        <meshStandardMaterial color="#d9c7a7" roughness={0.6} metalness={0.02} flatShading={mesh.indices.length < 60000} />
      </mesh>
      {highlight && (
        <mesh geometry={highlight}>
          <meshBasicMaterial color="#ff8a3d" side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        </mesh>
      )}
    </group>
  );
}

/**
 * Frame the model whenever `fitKey` changes (new file, new units): look at the
 * centre of the placed model from a fixed 3/4 view, far enough to see all of it.
 */
function CameraFit({ size, fitKey }: { size: [number, number, number] | null; fitKey: string }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  useEffect(() => {
    if (!size || !controls) return;
    const center = new THREE.Vector3(0, 0, size[2] / 2);
    const radius = Math.max(1, 0.5 * Math.hypot(...size));
    const dist = (radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.15;
    const dir = new THREE.Vector3(0.55, -0.7, 0.45).normalize();
    camera.position.copy(center).addScaledVector(dir, dist);
    camera.near = dist / 100;
    camera.far = dist * 100;
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
    // Only refit on fitKey changes, not on every rotation or scale tweak.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, controls, size === null]);
  return null;
}

export interface ViewerProps {
  mesh: MeshData | null;
  placement: Placement | null;
  fitKey: string;
  layFlatMode: boolean;
  onLayFlat: (worldNormal: THREE.Vector3) => void;
}

/** 3D view in millimetres, Z up (the mold coordinate system). The build plate is z = 0. */
export function Viewer({ mesh, placement, fitKey, layFlatMode, onLayFlat }: ViewerProps) {
  return (
    <Canvas
      camera={{ position: [120, -160, 110], up: [0, 0, 1], fov: 40, near: 0.5, far: 20000 }}
      onCreated={({ camera }) => camera.up.set(0, 0, 1)}
    >
      <color attach="background" args={['#1d2026']} />
      <hemisphereLight args={['#ffffff', '#444444', 1.2]} />
      <directionalLight position={[100, -80, 160]} intensity={1.6} />
      <directionalLight position={[-120, 100, 40]} intensity={0.5} />
      {mesh && placement && (
        <Master mesh={mesh} placement={placement} layFlatMode={layFlatMode} onLayFlat={onLayFlat} />
      )}
      <Grid
        rotation={[Math.PI / 2, 0, 0]}
        position={[0, 0, -0.01]}
        args={[400, 400]}
        cellSize={10}
        sectionSize={50}
        cellColor="#3a3f48"
        sectionColor="#5a6170"
        fadeDistance={800}
        infiniteGrid
      />
      <OrbitControls makeDefault />
      <CameraFit size={placement?.size ?? null} fitKey={fitKey} />
      <GizmoHelper alignment="bottom-right" margin={[70, 70]}>
        <GizmoViewport />
      </GizmoHelper>
    </Canvas>
  );
}
