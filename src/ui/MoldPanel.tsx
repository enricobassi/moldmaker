import { useProject } from '../store/project';
import type { BoxMoldParams } from '../geometry/molds/params';

export interface ViewOptions {
  explode: number;
  showSilicone: boolean;
  showWalls: boolean;
}

function NumberRow({ label, value, min, max, step = 0.5, unit = 'mm', onChange, title }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; title?: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="row" title={title}>
      {label}
      <span>
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
          }}
        />{' '}
        {unit}
      </span>
    </label>
  );
}

function SelectRow<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange: (v: T) => void;
}) {
  return (
    <label className="row">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

export function MoldPanel({ view, setView }: { view: ViewOptions; setView: (v: ViewOptions) => void }) {
  const p = useProject();
  const m = p.moldParams;
  const set = (patch: Partial<BoxMoldParams>) => p.setMoldParams(patch);
  const r = p.mold?.report;
  const glove = m.type === 'glove';
  const split = glove || m.style === 'two-part';

  return (
    <section>
      <h2>Choose mold</h2>
      <div className="cards">
        <button className={'card' + (glove ? '' : ' selected')} onClick={() => set({ type: 'box' })}>
          <strong>Box mold</strong>
          <span className="muted small">Silicone poured in a printed box. Best for small, simple parts.</span>
        </button>
        <button className={'card' + (glove ? ' selected' : '')} onClick={() => set({ type: 'glove' })}>
          <strong>Glove + shell</strong>
          <span className="muted small">Thin silicone glove in a two-part printed shell. Less silicone, for bigger parts.</span>
        </button>
      </div>

      {glove ? (
        <p className="muted small">
          The model is split at the parting line and printed on two inserts, as in the two-part box mold. The silicone
          forms a glove of even thickness around it, held by a rigid ribbed shell in two halves that are bolted
          together with the inserts between their flanges. Both glove halves are poured at once.
        </p>
      ) : (
        <>
      <h3>Mold style</h3>
      <SelectRow
        label="Style"
        value={m.style}
        options={[['two-part', 'Two-part (split model)'], ['one-piece', 'One piece (cut open)']]}
        onChange={(style) => set({ style })}
      />
      <p className="muted small">
        {m.style === 'two-part'
          ? 'The model is split at the parting line. Each half is printed flat on a thin insert with half of the pour channel. Glued back to back, the inserts stand upright in the box and you pour both silicone halves at once. A step on three sides lines the halves up.'
          : 'One silicone block around the whole model, cut open with a scalpel after curing.'}
      </p>
        </>
      )}
      {split && (
        <label className="row" title="Height of the split above the bottom of the model">
          Parting line
          <span>
            <input
              type="number"
              min={0.5}
              step={0.5}
              value={m.partingHeight ?? (r?.partingHeight != null ? +r.partingHeight.toFixed(1) : '')}
              placeholder="auto"
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                set({ partingHeight: Number.isFinite(v) && v > 0 ? v : null });
              }}
            />{' '}
            mm{' '}
            <button className="chip" disabled={m.partingHeight === null} onClick={() => set({ partingHeight: null })}>Auto</button>
          </span>
        </label>
      )}

      {glove ? (
        <>
          <h3>Glove and shell</h3>
          <NumberRow label="Glove thickness" value={m.gloveThickness} min={3} max={15} onChange={(gloveThickness) => set({ gloveThickness })} />
          <NumberRow label="Shell wall" value={m.wall} min={1.6} max={8} step={0.2} onChange={(wall) => set({ wall })} />
        </>
      ) : (
        <>
          <h3>Housing</h3>
          <SelectRow label="Shape" value={m.shape} options={[['box', 'Box'], ['cylinder', 'Cylinder']]} onChange={(shape) => set({ shape })} />
          <NumberRow label="Silicone at the sides" value={m.siliconeSide} min={3} max={30} onChange={(siliconeSide) => set({ siliconeSide })} />
          <NumberRow label="Silicone on top" value={m.siliconeTop} min={3} max={30} onChange={(siliconeTop) => set({ siliconeTop })} />
        </>
      )}

      <h3>Cast channels</h3>
      {!glove && m.style === 'one-piece' ? (
        <>
          <SelectRow
            label="Cast opening"
            value={m.castOpening}
            options={[['auto', 'Automatic'], ['open', 'Open base'], ['sprue', 'Sprue + pour cup']]}
            onChange={(castOpening) => set({ castOpening })}
          />
          {r && r.style === 'one-piece' && <p className="muted small">{r.mode === 'open' ? 'Open base: you pour straight into the flat bottom of the model.' : `Sprue: the model stands ${r.lift} mm up on a pour channel with a cup at its foot.`}</p>}
        </>
      ) : glove ? (
        <p className="muted small">The pour channel runs up from the top of the model through the flanges to a pour cup at the top edge. It starts on the +Y side of the model; turn the model about Z in step 2 to choose that side.</p>
      ) : (
        <p className="muted small">The pour channel runs up the insert from the model to the silicone surface, ending in a pour cup. It starts on the +Y side of the model; turn the model about Z in step 2 to choose that side.</p>
      )}
      <SelectRow label="Cast vents" value={m.vents} options={[['auto', 'Automatic'], ['off', 'Off']]} onChange={(vents) => set({ vents })} />
      {m.vents === 'auto' && !glove && m.style === 'one-piece' && (
        <SelectRow label="Vent rods" value={m.rods} options={[['printed', 'Printed on the plate'], ['own', 'My own Ø 3 mm skewers']]} onChange={(rods) => set({ rods })} />
      )}

      <details className="advanced">
        <summary>Advanced</summary>
        {!glove && <NumberRow label="Wall thickness" value={m.wall} min={1.6} max={8} step={0.2} onChange={(wall) => set({ wall })} />}
        <NumberRow label="Fit clearance" value={m.clearance} min={0.1} max={0.6} step={0.05} title="Gap per side for pins, tongue and clips" onChange={(clearance) => set({ clearance })} />
        {glove ? (
          <>
            <NumberRow label="Flange width" value={m.flangeWidth} min={6} max={25} onChange={(flangeWidth) => set({ flangeWidth })} />
            <NumberRow label="Silicone funnel Ø" value={m.funnelDia} min={8} max={30} onChange={(funnelDia) => set({ funnelDia })} />
            <label className="check" title="Rails with a round bead at the rim of each shell; the silicone wraps round them (1 mm undercut), so the glove stays against the shell when casting">
              <input type="checkbox" checked={m.gloveGrip} onChange={(e) => set({ gloveGrip: e.target.checked })} /> Grip rails in the shells
            </label>
          </>
        ) : (
          <SelectRow label="Fasteners" value={m.fastener} options={[['clips', 'Printed clips'], ['none', 'None (tape)']]} onChange={(fastener) => set({ fastener })} />
        )}
        <NumberRow label="Sprue Ø" value={m.sprueDia} min={4} max={15} onChange={(sprueDia) => set({ sprueDia })} />
        <NumberRow label="Pour cup Ø" value={m.cupDia} min={12} max={40} onChange={(cupDia) => set({ cupDia })} />
        {m.rods === 'printed' && <NumberRow label="Vent Ø" value={m.ventDia} min={1.5} max={3} step={0.1} onChange={(ventDia) => set({ ventDia })} />}
        <NumberRow label="Silicone density" value={m.siliconeDensity} min={0.9} max={1.6} step={0.01} unit="g/cm³" onChange={(siliconeDensity) => set({ siliconeDensity })} />
        <NumberRow label="Silicone price" value={m.siliconePrice} min={0} max={500} step={1} unit="/kg" onChange={(siliconePrice) => set({ siliconePrice })} />
        <NumberRow label="Plastic price" value={m.plasticPrice} min={0} max={200} step={1} unit="/kg" onChange={(plasticPrice) => set({ plasticPrice })} />
        <button className="link small" onClick={p.resetMoldParams}>Reset all settings</button>
      </details>

      <h3>View</h3>
      <label className="row">
        Explode
        <input type="range" min={0} max={1} step={0.01} value={view.explode} onChange={(e) => setView({ ...view, explode: parseFloat(e.target.value) })} />
      </label>
      <label className="check"><input type="checkbox" checked={view.showWalls} onChange={(e) => setView({ ...view, showWalls: e.target.checked })} /> {glove ? 'Shell' : 'Walls and clips'}</label>
      <label className="check"><input type="checkbox" checked={view.showSilicone} onChange={(e) => setView({ ...view, showSilicone: e.target.checked })} /> Silicone</label>

      <MoldSummary />

      <div className="nav">
        <button onClick={() => p.setStep('orient')}>← Back</button>
        <button className="primary" disabled={!p.mold || p.moldStatus === 'error'} onClick={() => p.setStep('download')}>Next: download →</button>
      </div>
    </section>
  );
}

export function MoldSummary() {
  const p = useProject();
  const r = p.mold?.report;
  return (
    <div className="mold-summary">
      {p.moldStatus === 'building' && <p className="status">Building the mold…</p>}
      {p.moldStatus === 'error' && <div className="msg msg-error"><span className="icon">✕</span><span>Could not build the mold: {p.moldError}</span></div>}
      {r && (
        <>
          <table className="dims">
            <tbody>
              <tr><td>Silicone</td><td>{(r.siliconeVolume / 1000).toFixed(0)} ml · {r.siliconeGrams.toFixed(0)} g · ≈ {r.siliconeCost.toFixed(2)}</td></tr>
              <tr><td>Plastic</td><td>{r.plasticGrams.toFixed(0)} g · ≈ {r.plasticCost.toFixed(2)}</td></tr>
              {r.style === 'glove' ? (
                <>
                  <tr><td>Glove A / B</td><td>{r.pours!.map((x) => (x.volume / 1000).toFixed(0)).join(' / ')} ml, poured at once</td></tr>
                  <tr><td>Shell size</td><td>{r.innerSize[0].toFixed(0)} × {r.innerSize[1].toFixed(0)} mm · {r.pins} M4 bolts{r.boltLength ? ` × ${r.boltLength} mm` : ''}</td></tr>
                  {r.grips && <tr><td>Grip rails</td><td>A {r.grips[0]} · B {r.grips[1]}</td></tr>}
                  <tr><td>Parting line</td><td>{r.partingHeight!.toFixed(1)} mm up · step {r.step!.depth} mm</td></tr>
                  <tr><td>Silicone vents</td><td>A {r.shellVents![0]} · B {r.shellVents![1]} (plus the funnels)</td></tr>
                </>
              ) : (
              <tr><td>Inside of walls</td><td>{r.shape === 'box' ? `${r.innerSize[0].toFixed(0)} × ${r.innerSize[1].toFixed(0)}` : `Ø ${r.innerSize[0].toFixed(0)}`} mm</td></tr>
              )}
              {r.style === 'glove' ? null : r.style === 'two-part' ? (
                <>
                  <tr><td>Parting line</td><td>{r.partingHeight!.toFixed(1)} mm up · step {r.step!.depth} mm on 3 sides</td></tr>
                  <tr><td>Fill silicone to</td><td>{r.fillHeight.toFixed(1)} mm, both sides</td></tr>
                </>
              ) : (
                <tr><td>Fill silicone to</td><td>{r.fillHeight.toFixed(1)} mm</td></tr>
              )}
              <tr><td>Cast vents</td><td>{r.vents.length}{r.vents.some((v) => v.routed) ? ` (${r.vents.filter((v) => v.routed).length} routed sideways)` : ''}</td></tr>
            </tbody>
          </table>
          {r.warnings.length === 0 ? (
            <div className="msg msg-ok"><span className="icon">✓</span><span>No trapped air found and all parts fit together.</span></div>
          ) : (
            r.warnings.map((w, i) => <div key={i} className="msg msg-warn"><span className="icon">!</span><span>{w}</span></div>)
          )}
          {p.moldMs !== null && <p className="muted small">Built in {(p.moldMs / 1000).toFixed(1)} s.</p>}
        </>
      )}
    </div>
  );
}
