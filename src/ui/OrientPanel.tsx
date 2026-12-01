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

      <PartingSection />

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
        <button className="primary" onClick={() => p.setStep('mold')}>Next: choose mold →</button>
      </div>
    </section>
  );
}

/** Automatic parting plane: fewest undercuts, turned horizontal for the two-part mold. */
function PartingSection() {
  const p = useProject();
  const ps = p.parting;
  const current = ps.applied !== null && ps.appliedRotation === p.rotation;
  const applied = current ? ps.candidates[ps.applied!] : null;
  return (
    <>
      <h3>Best split for a two-part mold</h3>
      <p className="muted small">
        Finds the parting plane that leaves the fewest undercuts (places where the silicone would lock onto the
        model) and turns the model so that plane is horizontal.
      </p>
      <label className="row" title="Undercuts shallower than this are ignored: the silicone stretches over them">
        Silicone can stretch over
        <span>
          <input type="number" min={0} max={5} step={0.5} value={ps.tolerance} onChange={(e) => p.setPartingTolerance(+e.target.value)} /> mm
        </span>
      </label>
      <button className={ps.candidates.length ? '' : 'primary'} disabled={ps.status === 'searching'} onClick={() => void p.findParting()}>
        {ps.status === 'searching' ? 'Searching…' : ps.candidates.length ? 'Search again' : 'Find the best split'}
      </button>
      {ps.status === 'error' && <div className="msg msg-error"><span className="icon">✕</span><span>{ps.error}</span></div>}
      {ps.candidates.length > 0 && (
        <div className="options">
          {ps.candidates.map((c, i) => (
            <button key={i} className={'option' + (current && ps.applied === i ? ' selected' : '')} onClick={() => p.applyParting(i)}>
              <strong>Option {i + 1}</strong>
              <span>{c.undercutPct < 0.05 ? 'No undercuts' : c.undercutPct.toFixed(1) + ' % undercut'}</span>
              <span className="muted small">{c.depth.toFixed(0)} mm deep · split {c.partingHeight.toFixed(1)} mm up</span>
            </button>
          ))}
        </div>
      )}
      <SplitAdjust />
      {applied && applied.undercutPct >= 0.05 && (
        <div className="msg msg-warn">
          <span className="icon">!</span>
          <span>
            Undercuts remain (red). Silicone may tear there or lock the cast. Try another option, a higher stretch value
            for soft silicone, or wait for the glove + shell mold.
          </span>
        </div>
      )}
      {ps.ms !== null && ps.candidates.length > 0 && <p className="muted small">Searched in {(ps.ms / 1000).toFixed(1)} s.</p>}
    </>
  );
}

/** Fine-tune the split: turn the model about the plane, move the plane. */
function SplitAdjust() {
  const p = useProject();
  const h = p.moldParams.partingHeight;
  if (!p.mesh) return null;
  if (h === null) {
    return (
      <p className="muted small">
        Or set the split by hand: <button className="link small" onClick={() => p.rotateSplit('z', 0)}>show a parting plane</button>
      </p>
    );
  }
  const sv = p.splitView;
  const current = sv && sv.rotation === p.rotation && sv.height === h;
  return (
    <div className="split-adjust">
      <h3>Adjust the split</h3>
      <p className="muted small">Turn the model while the parting plane (blue) stays put, or move the plane up and down.</p>
      <div className="rotate-grid">
        {(['x', 'y', 'z'] as const).map((axis) => (
          <div key={axis} className="rotate-row">
            <span>Turn {axis.toUpperCase()}</span>
            <button onClick={() => p.rotateSplit(axis, -15)}>−15°</button>
            <button onClick={() => p.rotateSplit(axis, -5)}>−5°</button>
            <button onClick={() => p.rotateSplit(axis, 5)}>+5°</button>
            <button onClick={() => p.rotateSplit(axis, 15)}>+15°</button>
          </div>
        ))}
        <div className="rotate-row">
          <span>Plane</span>
          <button onClick={() => p.setPartingHeight(h - 5)}>−5</button>
          <button onClick={() => p.setPartingHeight(h - 1)}>−1</button>
          <input
            type="number"
            step={0.5}
            value={+h.toFixed(2)}
            onChange={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) p.setPartingHeight(v); }}
            aria-label="Parting plane height (mm)"
          />
          <button onClick={() => p.setPartingHeight(h + 1)}>+1</button>
          <button onClick={() => p.setPartingHeight(h + 5)}>+5</button>
        </div>
      </div>
      <p className="small">
        {current ? (sv!.pct < 0.05 ? 'No undercuts.' : `Undercuts: ${sv!.pct.toFixed(1)} % of the surface (red).`) : 'Checking undercuts…'}{' '}
        <button className="link small" onClick={() => p.setPartingHeight(null)}>Hide plane (automatic split)</button>
      </p>
    </div>
  );
}
