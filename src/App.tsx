import { useEffect, useState } from 'react';
import { Viewer } from './viewer/Viewer';
import { geometry } from './worker/client';
import type { PartResult } from './geometry/types';
import { writeBinaryStl } from './geometry/stl';

export function App() {
  const [status, setStatus] = useState('Loading geometry engine…');
  const [parts, setParts] = useState<PartResult[]>([]);
  const [radius, setRadius] = useState(25);
  const [explode, setExplode] = useState(10);
  const [ms, setMs] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(async () => {
      try {
        const res = await geometry().demo(radius);
        if (cancelled) return;
        setParts(res.parts);
        setMs(res.ms);
        setStatus('Ready');
      } catch (e) {
        setStatus(`Error: ${(e as Error).message}`);
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [radius]);

  const download = (p: PartResult) => {
    const blob = new Blob([writeBinaryStl(p.mesh)], { type: 'model/stl' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${p.name}.stl`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="app">
      <aside className="panel">
        <h1>MoldMaker</h1>
        <p className="muted">M0 engine check: a 40 mm cube minus a sphere, split in two, computed in a Web Worker with manifold-3d.</p>
        <label>
          Sphere radius: {radius} mm
          <input type="range" min={10} max={30} step={0.5} value={radius} onChange={(e) => setRadius(+e.target.value)} />
        </label>
        <label>
          Explode: {explode} mm
          <input type="range" min={0} max={40} value={explode} onChange={(e) => setExplode(+e.target.value)} />
        </label>
        <p className="status" data-testid="status">{status}{ms !== null && ` · ${ms.toFixed(0)} ms`}</p>
        <ul className="parts">
          {parts.map((p) => (
            <li key={p.name}>
              <span>
                <b>{p.name}</b> {(p.volume / 1000).toFixed(2)} cm³ {p.isManifold ? '✓ manifold' : '⚠ not manifold'}
              </span>
              <button onClick={() => download(p)}>STL</button>
            </li>
          ))}
        </ul>
        <p className="muted small">Your files never leave your browser.</p>
      </aside>
      <main className="view">
        <Viewer parts={parts} explode={explode} />
      </main>
    </div>
  );
}
