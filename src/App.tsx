import { useEffect, useMemo, useState } from 'react';
import { Viewer } from './viewer/Viewer';
import { useProject } from './store/project';
import { computePlacement } from './geometry/placement';
import { UNIT_SCALE } from './geometry/units';
import { ImportPanel } from './ui/ImportPanel';
import { OrientPanel } from './ui/OrientPanel';
import { MoldPanel, type ViewOptions } from './ui/MoldPanel';
import { DownloadPanel } from './ui/DownloadPanel';

const STEPS = [
  { id: 'import', label: 'Load' },
  { id: 'orient', label: 'Orient' },
  { id: 'mold', label: 'Mold' },
  { id: 'download', label: 'Download' },
] as const;

export function App() {
  const p = useProject();
  const [dragging, setDragging] = useState(false);
  const [view, setView] = useState<ViewOptions>({ explode: 0, showSilicone: false, showWalls: true });

  useEffect(() => {
    void useProject.getState().restore();
  }, []);

  // Whole-window drag and drop, plus Esc to leave lay-flat mode.
  useEffect(() => {
    const over = (e: DragEvent) => {
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) void useProject.getState().loadFile(f);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { useProject.getState().setLayFlatMode(false); useProject.getState().setRotateMode(false); }
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('keydown', key);
    };
  }, []);

  const placement = useMemo(
    () => (p.mesh ? computePlacement(p.mesh, p.rotation, UNIT_SCALE[p.units] * p.scale) : null),
    [p.mesh, p.rotation, p.units, p.scale],
  );

  const onMoldStep = p.step === 'mold' || p.step === 'download';
  const mold = onMoldStep ? p.mold : null;
  const fitSize = useMemo<[number, number, number] | null>(() => {
    if (!mold) return null;
    return mold.report.sceneSize;
  }, [mold]);
  // Not keyed on the rotation: the view stays put while you turn the model.
  const fitKey = mold ? `mold-${mold.report.style}-${mold.report.shape}-${p.fileName}` : `${p.fileName}-${p.units}`;

  // Parting preview on the orient step: plane and live undercut map.
  const splitOn = p.step === 'orient' && p.moldParams.partingHeight !== null;
  const sv = p.splitView;
  const splitCurrent = splitOn && sv && sv.rotation === p.rotation && sv.height === p.moldParams.partingHeight ? sv : null;

  const stepIndex = STEPS.findIndex((s) => s.id === p.step);

  return (
    <div className="app">
      <aside className="panel">
        <header className="brand">
          <h1>MoldMaker</h1>
          {p.mesh && (
            <button className="link small" onClick={p.reset}>New project</button>
          )}
        </header>
        <ol className="stepper">
          {STEPS.map((s, i) => (
            <li key={s.id} className={i === stepIndex ? 'active' : i < stepIndex ? 'done' : ''}>{s.label}</li>
          ))}
        </ol>
        {p.step === 'import' && <ImportPanel />}
        {p.step === 'orient' && <OrientPanel placement={placement} />}
        {p.step === 'mold' && <MoldPanel view={view} setView={setView} />}
        {p.step === 'download' && <DownloadPanel />}
        <p className="muted small footer">Free and open source. Your files never leave your browser.</p>
      </aside>
      <main className="view">
        <Viewer
          mesh={p.mesh}
          placement={placement}
          fitKey={fitKey}
          mold={mold}
          moldView={view}
          fitSize={fitSize}
          layFlatMode={p.layFlatMode}
          onLayFlat={p.layFlatOn}
          undercut={splitCurrent?.triangles ?? null}
          partingZ={splitOn ? p.moldParams.partingHeight : null}
          rotateMode={p.step === 'orient' && p.rotateMode}
          onRotateView={p.rotateView}
        />
        {!p.mesh && <div className="empty">Load a model to start</div>}
        {onMoldStep && p.moldStatus === 'building' && <div className="hint">Building the mold…</div>}
        {p.step === 'orient' && p.parting.status === 'searching' && <div className="hint">Looking for the best parting plane…</div>}
        {splitOn && !p.layFlatMode && <div className="hint">Blue = parting plane{splitCurrent ? (splitCurrent.triangles.length ? ' · red = undercuts' : ' · no undercuts') : ''}</div>}
        {p.step === 'orient' && p.rotateMode && <div className="hint">Drag the ring or click an arrow to turn the model in the plane of the screen · orbit the view to pick another axis</div>}
        {p.layFlatMode && <div className="hint">Click the face that goes on the plate · orange = rests flat, red = model would stick out below · Esc to cancel</div>}
      </main>
      {dragging && <div className="drop-overlay">Drop your STL, OBJ or 3MF file</div>}
    </div>
  );
}
