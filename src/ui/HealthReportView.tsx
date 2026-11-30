import type { HealthReport } from '../geometry/health';

const ICON = { ok: '✓', info: 'ℹ', warn: '⚠', error: '✕' } as const;

export function HealthReportView({ report, ms }: { report: HealthReport; ms: number | null }) {
  return (
    <div className="health" data-testid="health">
      {report.messages.map((m, i) => (
        <p key={i} className={`msg msg-${m.level}`}>
          <span className="icon">{ICON[m.level]}</span>
          {m.text}
        </p>
      ))}
      <details>
        <summary>Details</summary>
        <table>
          <tbody>
            <tr><td>Triangles</td><td>{report.inputTriangles.toLocaleString('en')} → {report.outputTriangles.toLocaleString('en')}</td></tr>
            <tr><td>Vertices</td><td>{report.vertices.toLocaleString('en')}</td></tr>
            <tr><td>Pieces</td><td>{report.components}</td></tr>
            <tr><td>Open edges</td><td>{report.openEdges}</td></tr>
            <tr><td>Non-manifold edges</td><td>{report.nonManifoldEdges}</td></tr>
            <tr><td>Closed solid</td><td>{report.watertight ? 'yes' : 'no'}</td></tr>
            {ms !== null && <tr><td>Checked in</td><td>{ms.toFixed(0)} ms</td></tr>}
          </tbody>
        </table>
      </details>
    </div>
  );
}
