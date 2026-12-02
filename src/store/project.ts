import { create } from 'zustand';
import type { MeshData } from '../geometry/types';
import type { HealthReport } from '../geometry/health';
import { parseModel } from '../geometry/io/load';
import { suggestUnits, type Units } from '../geometry/units';
import { IDENTITY_QUAT, layFlat, rotateAbout, rotateAboutAxis, alignParting, computePlacement, transformMesh, type Quat } from '../geometry/placement';
import type { PartingCandidate } from '../geometry/parting';
import { UNIT_SCALE } from '../geometry/units';
import { DEFAULT_BOX_PARAMS, type BoxMoldParams } from '../geometry/molds/params';
import type { MoldResult } from '../geometry/molds/box';
import { geometry } from '../worker/client';
import { loadProject, saveProject, clearProject } from './persist';
import * as THREE from 'three';

export type Step = 'import' | 'orient' | 'mold' | 'download';
export type MoldStatus = 'idle' | 'building' | 'ready' | 'error';
export type Status = 'idle' | 'loading' | 'repairing' | 'ready' | 'error';

export const MAX_FILE_MB = 150;

export interface PartingSearch {
  status: 'idle' | 'searching' | 'ready' | 'error';
  error: string | null;
  /** Undercut depth the silicone can stretch over, mm. */
  tolerance: number;
  candidates: PartingCandidate[];
  /** Orientation the candidates were computed for (their directions are relative to it). */
  searchRotation: Quat | null;
  /** Applied candidate and the orientation it produced (the map is shown while it is current). */
  applied: number | null;
  appliedRotation: Quat | null;
  ms: number | null;
}

/** Live undercut map of the current split (orientation + plane height). */
export interface SplitView {
  rotation: Quat;
  height: number;
  triangles: Uint32Array;
  pct: number;
}

const IDLE_PARTING: PartingSearch = { status: 'idle', error: null, tolerance: 1, candidates: [], searchRotation: null, applied: null, appliedRotation: null, ms: null };

export interface ProjectState {
  step: Step;
  status: Status;
  error: string | null;
  fileName: string | null;
  /** Repaired master in file units (not yet rotated or scaled). */
  mesh: MeshData | null;
  report: HealthReport | null;
  repairMs: number | null;
  units: Units;
  /** Suggested units when the size looks wrong for mm (null = no suggestion). */
  unitSuggestion: Units | null;
  rotation: Quat;
  /** Extra uniform scale on top of units (1 = actual size). */
  scale: number;
  layFlatMode: boolean;
  /** On-screen rotation arrows shown on the orient step. */
  rotateMode: boolean;
  moldParams: BoxMoldParams;
  mold: MoldResult | null;
  moldStatus: MoldStatus;
  moldError: string | null;
  moldMs: number | null;
  parting: PartingSearch;
  splitView: SplitView | null;

  loadFile: (file: File) => Promise<void>;
  loadBuffer: (buffer: ArrayBuffer, fileName: string) => Promise<void>;
  setStep: (step: Step) => void;
  setUnits: (units: Units) => void;
  setScale: (scale: number) => void;
  rotate: (axis: 'x' | 'y' | 'z', degrees: number) => void;
  layFlatOn: (worldNormal: THREE.Vector3) => void;
  setLayFlatMode: (on: boolean) => void;
  setRotateMode: (on: boolean) => void;
  /** Turn the model about a world axis (e.g. the view direction). */
  rotateView: (axis: [number, number, number], degrees: number) => void;
  resetOrientation: () => void;
  reset: () => void;
  restore: () => Promise<void>;
  setMoldParams: (patch: Partial<BoxMoldParams>) => void;
  resetMoldParams: () => void;
  buildMold: () => Promise<void>;
  findParting: () => Promise<void>;
  applyParting: (index: number) => void;
  setPartingTolerance: (mm: number) => void;
  /** Turn the model about a world axis through the parting plane, keeping the plane where it is. */
  rotateSplit: (axis: 'x' | 'y' | 'z', degrees: number) => void;
  setPartingHeight: (mm: number | null) => void;
  updateSplitView: () => Promise<void>;
}

const initial = {
  step: 'import' as Step,
  status: 'idle' as Status,
  error: null,
  fileName: null,
  mesh: null,
  report: null,
  repairMs: null,
  units: 'mm' as Units,
  unitSuggestion: null,
  rotation: IDENTITY_QUAT,
  scale: 1,
  layFlatMode: false,
  rotateMode: false,
  moldParams: DEFAULT_BOX_PARAMS,
  mold: null as MoldResult | null,
  moldStatus: 'idle' as MoldStatus,
  moldError: null as string | null,
  moldMs: null as number | null,
  parting: IDLE_PARTING,
  splitView: null as SplitView | null,
};

let moldRequest = 0;

export const useProject = create<ProjectState>((set, get) => ({
  ...initial,

  async loadFile(file) {
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      set({ status: 'error', error: `File is larger than ${MAX_FILE_MB} MB. Simplify it first (e.g. decimate in your slicer or Blender).` });
      return;
    }
    set({ status: 'loading', error: null });
    await get().loadBuffer(await file.arrayBuffer(), file.name);
  },

  async loadBuffer(buffer, fileName) {
    try {
      set({ status: 'loading', error: null, fileName });
      const loaded = parseModel(buffer, fileName);
      set({ status: 'repairing' });
      const { mesh, report, ms } = await geometry().repair(loaded.mesh);
      const maxDim = Math.max(...report.size);
      const units = loaded.declaredUnits ?? 'mm';
      set({
        status: 'ready',
        mesh,
        report,
        repairMs: ms,
        units,
        unitSuggestion: loaded.declaredUnits ? null : suggestUnits(maxDim),
        rotation: IDENTITY_QUAT,
        scale: 1,
        layFlatMode: false,
        mold: null,
        moldStatus: 'idle',
        parting: IDLE_PARTING,
        // Stay on the import step so the user sees the health report first.
        step: 'import',
      });
    } catch (e) {
      set({ status: 'error', error: (e as Error).message, mesh: null, report: null });
    }
  },

  setStep: (step) => set({ step, layFlatMode: false, rotateMode: false }),
  setMoldParams: (patch) => set({ moldParams: { ...get().moldParams, ...patch } }),
  resetMoldParams: () => set({ moldParams: DEFAULT_BOX_PARAMS }),

  async buildMold() {
    const s = get();
    if (!s.mesh) return;
    const id = ++moldRequest;
    set({ moldStatus: 'building', moldError: null });
    try {
      const placement = computePlacement(s.mesh, s.rotation, UNIT_SCALE[s.units] * s.scale);
      const placed = transformMesh(s.mesh, placement.matrix);
      const { result, ms } = await geometry().boxMold(placed, s.moldParams);
      if (id !== moldRequest) return; // a newer request is running
      set({ mold: result, moldStatus: 'ready', moldMs: ms });
    } catch (e) {
      if (id !== moldRequest) return;
      set({ moldStatus: 'error', moldError: (e as Error).message });
    }
  },
  async findParting() {
    const s = get();
    if (!s.mesh) return;
    const rotation = s.rotation;
    set({ parting: { ...s.parting, status: 'searching', error: null } });
    try {
      const placement = computePlacement(s.mesh, rotation, UNIT_SCALE[s.units] * s.scale);
      const placed = transformMesh(s.mesh, placement.matrix);
      const { candidates, ms } = await geometry().partingPlanes(placed, s.parting.tolerance);
      set({ parting: { ...get().parting, status: 'ready', candidates, searchRotation: rotation, applied: null, appliedRotation: null, ms } });
      if (candidates.length) get().applyParting(0);
    } catch (e) {
      set({ parting: { ...get().parting, status: 'error', error: (e as Error).message } });
    }
  },
  applyParting(index) {
    const { parting, moldParams } = get();
    const c = parting.candidates[index];
    if (!c || !parting.searchRotation) return;
    const rotation = alignParting(parting.searchRotation, c.dir, c.castUp);
    set({
      rotation,
      moldParams: { ...moldParams, style: 'two-part', partingHeight: Math.round(c.partingHeight * 100) / 100 },
      parting: { ...parting, applied: index, appliedRotation: rotation },
    });
  },
  rotateSplit(axis, degrees) {
    const s = get();
    if (!s.mesh) return;
    const scale = UNIT_SCALE[s.units] * s.scale;
    const before = computePlacement(s.mesh, s.rotation, scale);
    const h = s.moldParams.partingHeight ?? before.size[2] / 2;
    // The point of the model on the plane (above the centre) stays on the plane.
    const pivot = new THREE.Vector3(0, 0, h).applyMatrix4(before.matrix.clone().invert());
    const rotation = rotateAbout(s.rotation, axis, degrees);
    const after = computePlacement(s.mesh, rotation, scale);
    const z = pivot.applyMatrix4(after.matrix).z;
    const height = Math.min(after.size[2] - 0.5, Math.max(0.5, z));
    set({ rotation, moldParams: { ...s.moldParams, partingHeight: Math.round(height * 100) / 100 } });
  },
  setPartingHeight: (mm) => set({ moldParams: { ...get().moldParams, partingHeight: mm === null ? null : Math.round(Math.max(0.5, mm) * 100) / 100 } }),
  async updateSplitView() {
    const s = get();
    const h = s.moldParams.partingHeight;
    if (!s.mesh || h === null) {
      if (s.splitView) set({ splitView: null });
      return;
    }
    const rotation = s.rotation;
    const placement = computePlacement(s.mesh, rotation, UNIT_SCALE[s.units] * s.scale);
    const placed = transformMesh(s.mesh, placement.matrix);
    const { triangles, pct } = await geometry().splitAnalysis(placed, h, s.parting.tolerance);
    const now = get();
    if (now.rotation !== rotation || now.moldParams.partingHeight !== h) return; // stale
    set({ splitView: { rotation, height: h, triangles, pct } });
  },
  setPartingTolerance: (mm) => set({ parting: { ...get().parting, tolerance: Math.min(5, Math.max(0, mm)) } }),
  setUnits: (units) => set({ units, unitSuggestion: null, parting: IDLE_PARTING }),
  setScale: (scale) => set({ scale: Math.min(100, Math.max(0.01, scale)), parting: { ...get().parting, candidates: [], status: 'idle', applied: null, appliedRotation: null } }),
  rotate: (axis, degrees) => set({ rotation: rotateAbout(get().rotation, axis, degrees) }),
  layFlatOn: (n) => set({ rotation: layFlat(get().rotation, n), layFlatMode: false }),
  setLayFlatMode: (on) => set({ layFlatMode: on, rotateMode: on ? false : get().rotateMode }),
  setRotateMode: (on) => set({ rotateMode: on, layFlatMode: on ? false : get().layFlatMode }),
  rotateView: (axis, degrees) => set({ rotation: rotateAboutAxis(get().rotation, axis, degrees) }),
  resetOrientation: () => set({ rotation: IDENTITY_QUAT }),
  reset: () => {
    set({ ...initial });
    void clearProject();
  },

  async restore() {
    const saved = await loadProject<SavedProject>();
    if (!saved || saved.version !== 1 || !saved.mesh) return;
    set({
      ...initial,
      status: 'ready',
      step: saved.step,
      fileName: saved.fileName,
      mesh: saved.mesh,
      report: saved.report,
      units: saved.units,
      rotation: saved.rotation,
      scale: saved.scale,
      moldParams: { ...DEFAULT_BOX_PARAMS, ...(saved.moldParams ?? {}) },
    });
  },
}));

interface SavedProject {
  version: 1;
  step: Step;
  fileName: string | null;
  mesh: MeshData;
  report: HealthReport | null;
  units: Units;
  rotation: Quat;
  scale: number;
  moldParams?: Partial<BoxMoldParams>;
}

/** Autosave (debounced) whenever the project content changes. */
let timer: ReturnType<typeof setTimeout> | undefined;
useProject.subscribe((s, prev) => {
  if (s.status !== 'ready' || !s.mesh) return;
  if (s.mesh === prev.mesh && s.rotation === prev.rotation && s.scale === prev.scale && s.units === prev.units && s.step === prev.step && s.moldParams === prev.moldParams) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    const saved: SavedProject = {
      version: 1,
      step: s.step,
      fileName: s.fileName,
      mesh: s.mesh!,
      report: s.report,
      units: s.units,
      rotation: s.rotation,
      scale: s.scale,
      moldParams: s.moldParams,
    };
    void saveProject(saved);
  }, 500);
});

/** Rebuild the mold 300 ms after the master or a setting changes (on the mold steps). */
let moldTimer: ReturnType<typeof setTimeout> | undefined;
useProject.subscribe((s, prev) => {
  const onMoldStep = s.step === 'mold' || s.step === 'download';
  if (!onMoldStep || !s.mesh) return;
  const changed =
    s.moldParams !== prev.moldParams || s.mesh !== prev.mesh || s.rotation !== prev.rotation ||
    s.scale !== prev.scale || s.units !== prev.units || (s.step !== prev.step && !s.mold);
  if (!changed) return;
  clearTimeout(moldTimer);
  moldTimer = setTimeout(() => void useProject.getState().buildMold(), s.mold ? 300 : 0);
});

/** Recompute the undercut map of the split on the orient step (debounced). */
let splitTimer: ReturnType<typeof setTimeout> | undefined;
useProject.subscribe((s, prev) => {
  if (s.step !== 'orient' || !s.mesh) return;
  const changed = s.step !== prev.step || s.rotation !== prev.rotation || s.moldParams.partingHeight !== prev.moldParams.partingHeight ||
    s.scale !== prev.scale || s.units !== prev.units || s.mesh !== prev.mesh || s.parting.tolerance !== prev.parting.tolerance;
  if (!changed) return;
  clearTimeout(splitTimer);
  splitTimer = setTimeout(() => void useProject.getState().updateSplitView(), 250);
});
