import { useRef } from 'react';
import { useProject } from '../store/project';
import { ACCEPTED_EXTENSIONS } from '../geometry/io/load';
import { HealthReportView } from './HealthReportView';

const EXAMPLES = [
  { file: 'mushroom-undercut.stl', label: 'Mushroom (undercut)' },
  { file: 'sphere-r25.stl', label: 'Sphere' },
  { file: 'ring-torus.stl', label: 'Ring' },
  { file: 'broken-cube.stl', label: 'Broken cube (needs repair)' },
];

export function ImportPanel() {
  const { status, error, report, repairMs, fileName, loadFile, loadBuffer, setStep } = useProject();
  const input = useRef<HTMLInputElement>(null);
  const busy = status === 'loading' || status === 'repairing';

  const loadExample = async (file: string) => {
    const res = await fetch(`${import.meta.env.BASE_URL}examples/${file}`);
    await loadBuffer(await res.arrayBuffer(), file);
  };

  return (
    <section>
      <h2>1. Load your model</h2>
      <button className="dropzone" onClick={() => input.current?.click()} disabled={busy}>
        <b>Drop a file here</b> or click to choose
        <span className="muted small">STL, OBJ or 3MF</span>
      </button>
      <input
        ref={input}
        type="file"
        accept={ACCEPTED_EXTENSIONS.join(',')}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadFile(f);
          e.target.value = '';
        }}
      />
      <p className="muted small">Or try an example:</p>
      <div className="examples">
        {EXAMPLES.map((ex) => (
          <button key={ex.file} className="chip" onClick={() => void loadExample(ex.file)} disabled={busy}>
            {ex.label}
          </button>
        ))}
      </div>

      {busy && <p className="status">{status === 'loading' ? 'Reading file…' : 'Checking and repairing the model…'}</p>}
      {status === 'error' && error && (
        <p className="msg msg-error"><span className="icon">✕</span>{error}</p>
      )}
      {report && status === 'ready' && (
        <>
          <p className="filename">{fileName}</p>
          <HealthReportView report={report} ms={repairMs} />
          {report.watertight && (
            <button className="primary" onClick={() => setStep('orient')}>Next: orient and size →</button>
          )}
        </>
      )}
    </section>
  );
}
