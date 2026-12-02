import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, Grid, GizmoHelper, GizmoViewport } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import * as THREE from 'three';
import type { MeshData } from '../geometry/types';
import type { Placement } from '../geometry/placement';
import type { MoldResult, SceneRole } from '../geometry/molds/box';
import { findFaceRegions, flatFaceAt, type FlatFace } from '../geometry/faces';

interface MasterProps {
  mesh: MeshData;
  placement: Placement;
  layFlatMode: boolean;
  onLayFlat: (worldNormal: THREE.Vector3) => void;
  undercut?: Uint32Array | null;
}

/** Triangles of a mesh as a separate (non-indexed) geometry, for overlays. */
function useTriangles(mesh: MeshData, triangles: ArrayLike<number> | null | undefined) {
  const geometry = useMemo(() => {
    if (!triangles || !triangles.length) return null;
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(triangles.length * 9);
    for (let i = 0; i < triangles.length; i++) {
      for (let k = 0; k < 3; k++) {
        const v = mesh.indices[triangles[i] * 3 + k];
        p.set(mesh.positions.subarray(v * 3, v * 3 + 3), i * 9 + k * 3);
      }
    }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    return g;
  }, [mesh, triangles]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  return geometry;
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

function Master({ mesh, placement, layFlatMode, onLayFlat, undercut }: MasterProps) {
  const geometry = useGeometry(mesh);
  const undercutGeometry = useTriangles(mesh, layFlatMode ? null : undercut);
  const [face, setFace] = useState<FlatFace | null>(null);
  const hoverRegion = useRef(-1);

  // Flat regions are only needed in lay-flat mode; compute them once per mesh.
  const regions = useMemo(() => (layFlatMode ? findFaceRegions(mesh) : null), [mesh, layFlatMode]);

  useEffect(() => {
    if (!layFlatMode) {
      setFace(null);
      hoverRegion.current = -1;
    }
    document.body.style.cursor = layFlatMode ? 'crosshair' : '';
    return () => {
      document.body.style.cursor = '';
    };
  }, [layFlatMode]);

  // Every triangle of the hovered flat face (all regions on that plane).
  const highlight = useMemo(() => {
    if (!face) return null;
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(face.triangles.length * 9);
    face.triangles.forEach((t, i) => {
      for (let k = 0; k < 3; k++) {
        const v = mesh.indices[t * 3 + k];
        p.set(mesh.positions.subarray(v * 3, v * 3 + 3), i * 9 + k * 3);
      }
    });
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    return g;
  }, [face, mesh]);
  useEffect(() => () => highlight?.dispose(), [highlight]);

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    if (!layFlatMode || !regions || e.faceIndex == null) return;
    e.stopPropagation();
    const r = regions.labels[e.faceIndex];
    if (r === hoverRegion.current) return;
    hoverRegion.current = r;
    setFace(flatFaceAt(mesh, regions, e.faceIndex));
  };
  const onOut = () => {
    hoverRegion.current = -1;
    setFace(null);
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (!layFlatMode || !regions || e.faceIndex == null) return;
    e.stopPropagation();
    const f = face && regions.labels[e.faceIndex] === hoverRegion.current ? face : flatFaceAt(mesh, regions, e.faceIndex);
    // Area-weighted normal of the whole flat face, turned into world space.
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(placement.matrix);
    onLayFlat(new THREE.Vector3(...f.normal).applyMatrix3(normalMatrix).normalize());
  };

  return (
    <group matrixAutoUpdate={false} matrix={placement.matrix}>
      <mesh geometry={geometry} onPointerMove={onMove} onPointerOut={onOut} onClick={onClick}>
        <meshStandardMaterial color="#d9c7a7" roughness={0.6} metalness={0.02} flatShading={mesh.indices.length < 60000} />
      </mesh>
      {undercutGeometry && (
        <mesh geometry={undercutGeometry}>
          <meshBasicMaterial color="#e0413a" side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        </mesh>
      )}
      {highlight && face && (
        <mesh geometry={highlight}>
          <meshBasicMaterial
            color={face.supporting ? '#ff8a3d' : '#c0504d'}
            side={THREE.DoubleSide}
            transparent
            opacity={face.supporting ? 0.9 : 0.6}
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-2}
          />
        </mesh>
      )}
    </group>
  );
}


const ROLE_STYLE: Record<SceneRole, { color: string; opacity: number }> = {
  plate: { color: '#7d8a99', opacity: 1 },
  insert: { color: '#8e9bb0', opacity: 1 },
  wall: { color: '#4f8fd6', opacity: 0.45 },
  clip: { color: '#e0a040', opacity: 0.9 },
  master: { color: '#d9c7a7', opacity: 1 },
  rods: { color: '#3fb8f5', opacity: 1 },
  silicone: { color: '#d65a9a', opacity: 0.35 },
};

function SceneMesh({ mesh, role, offset }: { mesh: MeshData; role: SceneRole; offset: [number, number, number] }) {
  const geometry = useGeometry(mesh);
  const st = ROLE_STYLE[role];
  const transparent = st.opacity < 1;
  return (
    <mesh geometry={geometry} position={offset} renderOrder={transparent ? 1 : 0}>
      <meshStandardMaterial
        color={st.color}
        roughness={0.6}
        metalness={0.02}
        transparent={transparent}
        opacity={st.opacity}
        depthWrite={!transparent}
        side={transparent ? THREE.DoubleSide : THREE.FrontSide}
        flatShading={mesh.indices.length < 60000}
      />
    </mesh>
  );
}

export interface MoldView {
  explode: number;
  showSilicone: boolean;
  showWalls: boolean;
}

function MoldScene({ mold, view }: { mold: MoldResult; view: MoldView }) {
  const dist = Math.max(mold.report.innerSize[0], mold.report.innerSize[1]) * 0.7 * view.explode;
  return (
    <group>
      {mold.scene.map((item) => {
        if (item.role === 'silicone' && !view.showSilicone) return null;
        if ((item.role === 'wall' || item.role === 'clip') && !view.showWalls) return null;
        const o: [number, number, number] = [item.explode[0] * dist, item.explode[1] * dist, item.explode[2] * dist * 0.5];
        return <SceneMesh key={item.id} mesh={item.mesh} role={item.role} offset={o} />;
      })}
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
    // Fit in both directions: narrow windows are limited by the horizontal field of view.
    const vfov = THREE.MathUtils.degToRad(camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
    const dist = (radius / Math.sin(Math.min(vfov, hfov) / 2)) * 1.1;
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
  /** When set, the mold is shown instead of the bare master. */
  mold?: MoldResult | null;
  moldView?: MoldView;
  fitSize?: [number, number, number] | null;
  /** Parting preview on the bare master: undercut triangles and the plane height. */
  undercut?: Uint32Array | null;
  partingZ?: number | null;
  /** Show the on-screen rotation ring; it turns the model about the view direction. */
  rotateMode?: boolean;
  onRotateView?: (axis: [number, number, number], degrees: number) => void;
}

interface CameraHandle {
  camera: THREE.Camera;
  controls: OrbitControlsImpl | null;
}

/** Keeps a handle on the camera and controls for the HTML overlays. */
function CameraProbe({ handle }: { handle: { current: CameraHandle | null } }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  useEffect(() => {
    handle.current = { camera, controls };
  }, [camera, controls, handle]);
  return null;
}

/**
 * Two curved arrows on a ring round the model: drag the ring (or click an
 * arrow for 15°) to turn the model in the plane of the screen.
 */
function RotateRing({ handle, onRotate }: { handle: { current: CameraHandle | null }; onRotate: (axis: [number, number, number], degrees: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const drag = useRef<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]));
    ro.observe(el);
    setSize([el.clientWidth, el.clientHeight]);
    return () => ro.disconnect();
  }, []);
  // Axis pointing from the model towards the viewer: counter-clockwise on screen is a positive turn about it.
  const towardViewer = (): [number, number, number] => {
    const h = handle.current;
    if (!h) return [0, 0, 1];
    const target = h.controls ? h.controls.target : new THREE.Vector3();
    const v = h.camera.position.clone().sub(target).normalize();
    return [v.x, v.y, v.z];
  };
  const [w, hgt] = size;
  const cx = w / 2, cy = hgt / 2, R = Math.max(40, 0.36 * Math.min(w, hgt));
  const angleAt = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.atan2(-(e.clientY - r.top - cy), e.clientX - r.left - cx);
  };
  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = angleAt(e);
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag.current === null) return;
    const a = angleAt(e);
    let d = a - drag.current;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    if (Math.abs(d) < 0.004) return;
    drag.current = a;
    onRotate(towardViewer(), THREE.MathUtils.radToDeg(d));
  };
  const onUp = () => { drag.current = null; };
  const pt = (deg: number, r = R) => [cx + r * Math.cos((deg * Math.PI) / 180), cy - r * Math.sin((deg * Math.PI) / 180)];
  const arc = (from: number, to: number) => {
    const [x0, y0] = pt(from), [x1, y1] = pt(to);
    return `M ${x0} ${y0} A ${R} ${R} 0 0 ${to > from ? 0 : 1} ${x1} ${y1}`;
  };
  const head = (at: number, dir: 1 | -1) => {
    // Arrowhead at angle `at`, pointing along the ring in direction dir (+1 = counter-clockwise).
    const [x, y] = pt(at);
    const t = ((at + dir * 90) * Math.PI) / 180;
    const tx = Math.cos(t), ty = -Math.sin(t);
    const nx = -ty, ny = tx;
    return `M ${x - tx * 14 + nx * 9} ${y - ty * 14 + ny * 9} L ${x} ${y} L ${x - tx * 14 - nx * 9} ${y - ty * 14 - ny * 9}`;
  };
  return (
    <div ref={box} className="rotate-overlay">
      {w > 0 && (
        <svg width={w} height={hgt}>
          <circle cx={cx} cy={cy} r={R} fill="none" stroke="#d9c7a7" strokeOpacity={0.35} strokeWidth={2} strokeDasharray="6 6" />
          <circle className="grab" cx={cx} cy={cy} r={R} fill="none" stroke="transparent" strokeWidth={26} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
          <g className="arrow" onClick={() => onRotate(towardViewer(), 15)} onPointerDown={(e) => e.stopPropagation()}>
            <title>Turn 15° counter-clockwise</title>
            <path d={arc(20, 70)} fill="none" stroke="#d9c7a7" strokeWidth={5} strokeLinecap="round" />
            <path d={head(70, 1)} fill="none" stroke="#d9c7a7" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <g className="arrow" onClick={() => onRotate(towardViewer(), -15)} onPointerDown={(e) => e.stopPropagation()}>
            <title>Turn 15° clockwise</title>
            <path d={arc(250, 200)} fill="none" stroke="#d9c7a7" strokeWidth={5} strokeLinecap="round" />
            <path d={head(200, -1)} fill="none" stroke="#d9c7a7" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </svg>
      )}
    </div>
  );
}

function PartingPlane({ z, size }: { z: number; size: [number, number, number] }) {
  const w = Math.max(size[0], size[1]) * 1.3 + 10;
  return (
    <mesh position={[0, 0, z]} renderOrder={2}>
      <planeGeometry args={[w, w]} />
      <meshBasicMaterial color="#3fb8f5" transparent opacity={0.22} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  );
}

/** 3D view in millimetres, Z up (the mold coordinate system). The build plate is z = 0. */
export function Viewer({ mesh, placement, fitKey, layFlatMode, onLayFlat, mold, moldView, fitSize, undercut, partingZ, rotateMode, onRotateView }: ViewerProps) {
  const handle = useRef<CameraHandle | null>(null);
  return (
    <>
    <Canvas
      camera={{ position: [120, -160, 110], up: [0, 0, 1], fov: 40, near: 0.5, far: 20000 }}
      onCreated={({ camera }) => camera.up.set(0, 0, 1)}
    >
      <color attach="background" args={['#1d2026']} />
      <hemisphereLight args={['#ffffff', '#444444', 1.2]} />
      <directionalLight position={[100, -80, 160]} intensity={1.6} />
      <directionalLight position={[-120, 100, 40]} intensity={0.5} />
      {mold && moldView && <MoldScene mold={mold} view={moldView} />}
      {!mold && mesh && placement && (
        <Master mesh={mesh} placement={placement} layFlatMode={layFlatMode} onLayFlat={onLayFlat} undercut={undercut} />
      )}
      {!mold && placement && partingZ != null && <PartingPlane z={partingZ} size={placement.size} />}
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
      <CameraProbe handle={handle} />
      <CameraFit size={fitSize ?? placement?.size ?? null} fitKey={fitKey} />
      <GizmoHelper alignment="bottom-right" margin={[70, 70]}>
        <GizmoViewport />
      </GizmoHelper>
    </Canvas>
    {rotateMode && onRotateView && !mold && <RotateRing handle={handle} onRotate={onRotateView} />}
    </>
  );
}
