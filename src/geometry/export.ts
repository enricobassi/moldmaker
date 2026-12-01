import { zipSync, strToU8 } from 'three/examples/jsm/libs/fflate.module.js';
import { writeBinaryStl } from './stl';
import type { PrintFile } from './molds/box';

/** Pack the printable parts, README and project settings into one ZIP. */
export function buildZip(files: PrintFile[], readme: string, project: unknown): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) entries[f.file] = new Uint8Array(writeBinaryStl(f.mesh, `MoldMaker ${f.name}`));
  entries['README.txt'] = strToU8(readme);
  entries['project.json'] = strToU8(JSON.stringify(project, null, 2));
  return zipSync(entries, { level: 6 });
}
