import type { RepairStats } from './repair';

export type HealthLevel = 'ok' | 'info' | 'warn' | 'error';

export interface HealthMessage {
  level: HealthLevel;
  text: string;
}

export interface HealthReport extends RepairStats {
  /** manifold-3d accepted the repaired mesh as a closed solid. */
  watertight: boolean;
  /** manifold-3d error if not watertight. */
  manifoldError?: string;
  /** mm³ in file units (scaled later by the chosen units). */
  volume: number;
  /** Bounding-box size in file units. */
  size: [number, number, number];
  messages: HealthMessage[];
}

export const LARGE_MESH_TRIANGLES = 500_000;

/** Plain-language summary for hobbyists: what was wrong, what we did, what is left. */
export function buildMessages(s: RepairStats, watertight: boolean, manifoldError?: string): HealthMessage[] {
  const m: HealthMessage[] = [];
  const fixes: string[] = [];
  if (s.degenerateRemoved) fixes.push(`removed ${s.degenerateRemoved} zero-area triangle${s.degenerateRemoved > 1 ? 's' : ''}`);
  if (s.duplicatesRemoved) fixes.push(`removed ${s.duplicatesRemoved} duplicate triangle${s.duplicatesRemoved > 1 ? 's' : ''}`);
  if (s.flippedTriangles) fixes.push(`turned ${s.flippedTriangles} back-to-front triangle${s.flippedTriangles > 1 ? 's' : ''}`);
  if (s.invertedComponents) fixes.push(`turned ${s.invertedComponents} inside-out part${s.invertedComponents > 1 ? 's' : ''} the right way out`);
  if (s.holesFilled) fixes.push(`closed ${s.holesFilled} hole${s.holesFilled > 1 ? 's' : ''}`);

  if (watertight) {
    m.push({ level: 'ok', text: fixes.length ? 'Model repaired and ready.' : 'Model is a clean, closed solid.' });
    if (fixes.length) m.push({ level: 'info', text: `Fixed: ${fixes.join(', ')}.` });
  } else {
    m.push({ level: 'error', text: 'This model is not a closed solid, so a mold cannot be made from it yet.' });
    if (fixes.length) m.push({ level: 'info', text: `Already fixed: ${fixes.join(', ')}.` });
    if (s.openEdges) m.push({ level: 'warn', text: `${s.openEdges} edges still have a gap next to them (holes too large or complex to close automatically).` });
    if (s.nonManifoldEdges) m.push({ level: 'warn', text: `${s.nonManifoldEdges} edges are shared by more than two triangles (surfaces touch or cross).` });
    m.push({ level: 'info', text: 'Try repairing the file in your slicer or in Meshmixer/Blender ("Make manifold"), then load it again.' + (manifoldError ? ` (engine: ${manifoldError})` : '') });
  }
  if (s.components > 1) m.push({ level: 'info', text: `The model has ${s.components} separate pieces; they will be molded together.` });
  if (s.outputTriangles > LARGE_MESH_TRIANGLES) m.push({ level: 'warn', text: `Very detailed model (${s.outputTriangles.toLocaleString('en')} triangles). Mold generation may be slow.` });
  return m;
}
