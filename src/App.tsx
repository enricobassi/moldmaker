import { useEffect, useMemo, useState } from 'react';
import { Viewer } from './viewer/Viewer';
import { useProject } from './store/project';
import { computePlacement } from './geometry/placement';
import { UNIT_SCALE } from './geometry/units';
import { ImportPanel } from './ui/ImportPanel';
import { OrientPanel } from './ui/OrientPanel';

const STEPS = [
  { id: 'import', label: 'Load' },
  { id: 'orient', label: 'Orient' },
  { id: 'mold', label: 'Mold' },
  { id: 'download', label: 'Download' },
] as const;

export function App() {
  const p = useProject();
  const [dragging, setDragging] = useState(false);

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
      if (e.key === 'Escape') useProject.getState().setLayFlatMode(false);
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
        <p className="muted small footer">Free and open source. Your files never leave your browser.</p>
      </aside>
      <main className="view">
        <Viewer
          mesh={p.mesh}
          placement={placement}
          fitKey={`${p.fileName}-${p.units}-${p.rotation.join(',')}`}
          layFlatMode={p.layFlatMode}
          onLayFlat={p.layFlatOn}
        />
        {!p.mesh && <div className="empty">Load a model to start</div>}
        {p.layFlatMode && <div className="hint">Click the face that should sit on the base plate · Esc to cancel</div>}
      </main>
      {dragging && <div className="drop-overlay">Drop your STL, OBJ or 3MF file</div>}
    </div>
  );
}
