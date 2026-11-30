import { useProject } from '../store/project';
import { UNIT_LABEL, UNIT_SCALE, type Units } from '../geometry/units';
import type { Placement } from '../geometry/placement';

export function OrientPanel({ placement }: { placement: Placement | null }) {
  const p = useProject();
  if (!p.mesh || !placement) return null;
  const [x, y, z] = placement.size;
  const longest = Math.max(x, y, z);
  const unitScale = UNIT_SCALE[p.units] * p.scale;
  const volumeCm3 = ((p.report?.volume ?? 0) * unitScale ** 3) / 1000;

  const setLongest = (mm: number) => {
    if (!(mm > 0) || longest === 0) return;
    p.setScale(p.scale * (mm / longest));
  };

  return (
    <section>
      <h2>2. Orient and size</h2>

      <h3>Which side goes down?</h3>
      <p className="muted small">
        The bottom of the model sits on the base plate. The mold stays open there, so that is where you pour the cast later.
      </p>
      <button className={p.layFlatMode ? 'primary' : ''} onClick={() => p.setLayFlatMode(!p.layFlatMode)} data-testid="lay-flat">
        {p.layFlatMode ? 'Click a face on the model…' : 'Lay flat: click a face'}
      </button>
      <div className="rotate-grid">
        {(['x', 'y', 'z'] as const).map((axis) => (
          <div key={axis} className="rotate-row">
            <span>Rotate {axis.toUpperCase()}</span>
            <button onClick={() => p.rotate(axis, -90)}>−90°</button>
            <button onClick={() => p.rotate(axis, -15)}>−15°</button>
            <button onClick={() => p.rotate(axis, 15)}>+15°</button>
            <button onClick={() => p.rotate(axis, 90)}>+90°</button>
          </div>
        ))}
      </div>
      <button className="link" onClick={p.resetOrientation}>Reset orientation</button>

      <h3>Size</h3>
      {p.unitSuggestion && (
        <div className="msg msg-warn" data-testid="unit-suggestion">
          <span className="icon">⚠</span>
          <span>
            This model is only {longest.toFixed(2)} mm long. Was it made in {UNIT_LABEL[p.unitSuggestion]}?{' '}
            <button className="link" onClick={() => p.setUnits(p.unitSuggestion!)}>Use {UNIT_LABEL[p.unitSuggestion]}</button>{' '}
            <button className="link" onClick={() => p.setUnits(p.units)}>Keep mm</button>
          </span>
        </div>
      )}
      <label className="row">
        File units
        <select value={p.units} onChange={(e) => p.setUnits(e.target.value as Units)}>
          {(Object.keys(UNIT_LABEL) as Units[]).map((u) => (
            <option key={u} value={u}>{UNIT_LABEL[u]}</option>
          ))}
        </select>
      </label>
      <label className="row">
        Longest side (mm)
        <input
          key={longest.toFixed(2)}
          type="number"
          min={1}
          step={1}
          defaultValue={longest.toFixed(1)}
          onBlur={(e) => setLongest(+e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && setLongest(+(e.target as HTMLInputElement).value)}
          data-testid="longest"
        />
      </label>
      <label className="row">
        Scale
        <span>
          <input
            type="number"
            min={1}
            max={10000}
            step={1}
            value={Math.round(p.scale * 1000) / 10}
            onChange={(e) => +e.target.value > 0 && p.setScale(+e.target.value / 100)}
          />{' '}
          %
        </span>
      </label>
      <table className="dims">
        <tbody>
          <tr><td>Width × depth × height</td><td data-testid="dims">{x.toFixed(1)} × {y.toFixed(1)} × {z.toFixed(1)} mm</td></tr>
          <tr><td>Volume</td><td>{volumeCm3.toFixed(1)} cm³ (≈ {volumeCm3.toFixed(0)} ml of cast material)</td></tr>
        </tbody>
      </table>

      <div className="nav">
        <button onClick={() => p.setStep('import')}>← Back</button>
        <button className="primary" disabled title="Mold types arrive in M2">Next: choose mold →</button>
      </div>
    </section>
  );
}
