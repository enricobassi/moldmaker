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
  const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  const fixes: string[] = [];
  if (s.degenerateRemoved) fixes.push(`removed ${plural(s.degenerateRemoved, 'zero-area triangle')}`);
  if (s.duplicatesRemoved) fixes.push(`removed ${plural(s.duplicatesRemoved, 'duplicate triangle')}`);
  if (s.flippedTriangles) fixes.push(`turned ${plural(s.flippedTriangles, 'back-to-front triangle')}`);
  if (s.invertedComponents) fixes.push(`turned ${plural(s.invertedComponents, 'inside-out part')} the right way out`);
  if (s.pinchesFixed) fixes.push(`separated ${plural(s.pinchesFixed, 'spot')} where the surface touched itself`);
  if (s.fragmentsRemoved) fixes.push(`removed ${plural(s.fragmentsRemoved, 'loose fragment')} with no volume`);
  if (s.holesFilled) fixes.push(`closed ${plural(s.holesFilled, 'hole')}`);

  if (watertight) {
    m.push({ level: 'ok', text: fixes.length ? 'Model repaired and ready.' : 'Model is a clean, closed solid.' });
    if (fixes.length) m.push({ level: 'info', text: `Fixed automatically: ${fixes.join(', ')}.` });
  } else {
    const problems: string[] = [];
    if (s.openEdges) problems.push(`it still has holes MoldMaker could not close (${plural(s.openEdges, 'open edge')}; holes over 1,000 edges or with tangled borders are left open)`);
    if (s.nonManifoldEdges) problems.push(`in ${plural(s.nonManifoldEdges, 'place')} three or more surfaces meet at one edge, so inside and outside are ambiguous`);
    if (!problems.length) problems.push('its surfaces cross through each other');
    m.push({ level: 'error', text: `A mold needs a closed, watertight solid, and this model is not one yet: ${problems.join('; ')}.` });
    if (fixes.length) m.push({ level: 'info', text: `Already fixed automatically: ${fixes.join(', ')}.` });
    m.push({
      level: 'info',
      text: 'To fix the rest: open the file in your slicer (PrusaSlicer: right-click > Fix by Windows repair; Bambu/Orca: Fix model) or in Blender (3D Print Toolbox > Make Manifold), export it again and load it here.' + (manifoldError ? ` Technical detail: ${manifoldError}.` : ''),
    });
  }
  if (s.components > 1) m.push({ level: 'info', text: `The model has ${s.components} separate pieces; they will be molded together.` });
  if (s.outputTriangles > LARGE_MESH_TRIANGLES) m.push({ level: 'warn', text: `Very detailed model (${s.outputTriangles.toLocaleString('en')} triangles). Mold generation may take a while.` });
  return m;
}
