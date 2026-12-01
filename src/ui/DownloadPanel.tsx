import { useMemo } from 'react';
import { useProject } from '../store/project';
import { moldReadme } from '../geometry/molds/readme';
import { buildZip } from '../geometry/export';
import { writeBinaryStl } from '../geometry/stl';
import { MoldSummary } from './MoldPanel';

const APP_VERSION = '0.1.0';

function save(data: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DownloadPanel() {
  const p = useProject();
  const mold = p.mold;
  const baseName = (p.fileName ?? 'model').replace(/\.[^.]+$/, '');
  const readme = useMemo(
    () => (mold ? moldReadme({ modelName: p.fileName ?? 'model', params: p.moldParams, report: mold.report, files: mold.files, appVersion: APP_VERSION }) : ''),
    [mold, p.fileName, p.moldParams],
  );

  const downloadZip = () => {
    if (!mold) return;
    const project = {
      app: 'MoldMaker',
      version: APP_VERSION,
      moldType: mold.report.style === 'glove' ? 'glove + shell' : mold.report.style === 'two-part' ? 'two-part box' : 'one-piece box',
      source: { fileName: p.fileName, units: p.units, rotation: p.rotation, scale: p.scale },
      params: p.moldParams,
    };
    save(buildZip(mold.files, readme, project) as BlobPart, `${baseName}-${mold.report.style}-mold.zip`, 'application/zip');
  };

  return (
    <section>
      <h2>Download</h2>
      {!mold && <p className="status">Building the mold…</p>}
      {mold && (
        <>
          <button className="primary wide" onClick={downloadZip} disabled={p.moldStatus === 'building'}>
            Download all (ZIP)
          </button>
          <p className="muted small">Print files, README with step-by-step instructions, and project settings.</p>
          <h3>Parts to print</h3>
          <ul className="files">
            {mold.files.map((f) => (
              <li key={f.id}>
                <span>
                  {f.name}
                  {f.count > 1 && <strong> × {f.count}</strong>}
                  <span className="muted small"> · {((f.volume / 1000) * p.moldParams.plasticDensity).toFixed(0)} g</span>
                </span>
                <button className="chip" onClick={() => save(writeBinaryStl(f.mesh, `MoldMaker ${f.name}`), f.file, 'model/stl')}>STL</button>
              </li>
            ))}
          </ul>
          <MoldSummary />
          <details className="readme">
            <summary>Read the instructions</summary>
            <pre>{readme}</pre>
          </details>
        </>
      )}
      <div className="nav">
        <button onClick={() => p.setStep('mold')}>← Back</button>
      </div>
    </section>
  );
}
