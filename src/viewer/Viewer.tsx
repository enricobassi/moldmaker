import { useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls, Grid, GizmoHelper, GizmoViewport } from '@react-three/drei';
import * as THREE from 'three';
import type { PartResult } from '../geometry/types';

const PART_COLORS = ['#e07a3f', '#3f8fe0', '#5cb85c', '#b05cd6'];

function PartMesh({ part, color, offset }: { part: PartResult; color: string; offset: [number, number, number] }) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(part.mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(part.mesh.indices, 1));
    g.computeVertexNormals();
    return g;
  }, [part]);
  return (
    <mesh geometry={geometry} position={offset} castShadow>
      <meshStandardMaterial color={color} roughness={0.55} metalness={0.05} flatShading />
    </mesh>
  );
}

/** 3D view in millimetres, Z up (the mold coordinate system). */
export function Viewer({ parts, explode }: { parts: PartResult[]; explode: number }) {
  return (
    <Canvas
      camera={{ position: [90, -110, 80], up: [0, 0, 1], fov: 40, near: 0.5, far: 5000 }}
      onCreated={({ camera }) => camera.up.set(0, 0, 1)}
    >
      <color attach="background" args={['#1d2026']} />
      <hemisphereLight args={['#ffffff', '#444444', 1.2]} />
      <directionalLight position={[100, -80, 160]} intensity={1.6} />
      {parts.map((p, i) => {
        const dir = i === 0 ? 1 : -1;
        return <PartMesh key={p.name} part={p} color={PART_COLORS[i % PART_COLORS.length]} offset={[dir * explode, 0, 0]} />;
      })}
      <Grid
        rotation={[Math.PI / 2, 0, 0]}
        position={[0, 0, -20.01]}
        args={[400, 400]}
        cellSize={10}
        sectionSize={50}
        cellColor="#3a3f48"
        sectionColor="#5a6170"
        fadeDistance={600}
        infiniteGrid
      />
      <OrbitControls makeDefault />
      <GizmoHelper alignment="bottom-right" margin={[70, 70]}>
        <GizmoViewport />
      </GizmoHelper>
    </Canvas>
  );
}
