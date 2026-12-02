import type { BoxMoldParams } from './params';
import type { MoldReport, PrintFile } from './box';

const mm = (v: number) => `${v.toFixed(1)} mm`;
const ml = (v: number) => `${(v / 1000).toFixed(0)} ml`;

/** Plain-text instructions that go into the ZIP as README.txt. */
export function boxMoldReadme(opts: {
  modelName: string;
  params: BoxMoldParams;
  report: MoldReport;
  files: PrintFile[];
  appVersion: string;
}): string {
  const { modelName, params, report: r, files, appVersion } = opts;
  const lines: string[] = [];
  const add = (...l: string[]) => lines.push(...l);
  const sprue = r.mode === 'sprue';
  const printedVents = r.vents.filter((v) => v.routed || params.rods === 'printed').length;
  const ownVents = r.vents.length - printedVents;

  add(
    `SILICONE BOX MOLD for "${modelName}"`,
    `Made with MoldMaker ${appVersion} (free and open source).`,
    '',
    'WHAT IS IN THIS ZIP',
    ...files.map((f) => `  ${f.file.padEnd(16)} ${f.name}${f.count > 1 ? `  (print ${f.count})` : ''}`),
    '  project.json     Settings, to recreate this mold later',
    '',
    'MATERIALS',
    `  Silicone: about ${ml(r.siliconeVolume)} (${r.siliconeGrams.toFixed(0)} g). Mix 10 % extra.`,
    `  Plastic:  about ${r.plasticGrams.toFixed(0)} g of PLA or PETG.`,
    '  Also: hot glue or plasticine, mold release (for tin silicone on a printed master), a scalpel.',
    '',
    'PRINT SETTINGS',
    '  0.2 mm layers, 3 perimeters, 20 % infill, no supports.',
    '  The walls print upside down (top edge on the bed); the clips print lying on their back.',
    `  Parts fit with ${params.clearance} mm clearance. If pins or clips are too tight, raise "Fit clearance" and print again.`,
    '',
    'ASSEMBLY',
  );
  let step = 1;
  const s = (t: string) => add(`  ${step++}. ${t}`);
  if (sprue) {
    s(`Glue the master onto the pour channel (the rod with the cone at its foot) so the master's lowest point sits on the small tip. The master stands ${mm(r.lift)} above the plate.`);
  } else {
    s('Glue the master onto the base plate inside the engraved outline, flat face down. Seal the seam all round with a thin bead of glue so no silicone gets underneath.');
  }
  if (r.vents.length) {
    if (printedVents) s(`Glue the tips of the ${printedVents} thin vent rod${printedVents > 1 ? 's' : ''} to the master where they touch it.`);
    if (ownVents) s(`Push ${ownVents} skewer${ownVents > 1 ? 's' : ''} (Ø 3 mm) into the holes in the plate, trim each to touch the master and glue the tips on.`);
  }
  s('Put walls A and B together (the pins on A go into the sockets on B).');
  if (params.fastener === 'clips') s('Slide a clip down over each pair of flanges.');
  s('Press the walls into the groove in the base plate. They only fit one way round: the gap in wall A’s tongue goes over the bridge in the groove.');
  s('Seal the outside of the joints (walls to plate, and the two seams) with hot glue or plasticine.');
  add(
    '',
    'POURING THE SILICONE',
    `  ${step++}. Mix ${ml(r.siliconeVolume * 1.1)} of silicone and degas it if you can.`,
    `  ${step++}. Pour slowly into one corner, in a thin stream, until the silicone is ${mm(r.fillHeight)} above the plate`,
    `     (that is ${mm(r.wallHeight - r.fillHeight)} below the top edge of the walls).`,
    `  ${step++}. Let it cure fully (see the silicone's data sheet).`,
    '',
    'DEMOLDING',
    `  ${step++}. Remove the clips and walls, then lift the silicone block off the plate.`,
    `  ${step++}. Cut the block open with a scalpel to take the master out. Cut a zig-zag line down one side and across the bottom,`,
    '     only as far as needed; the zig-zag makes the halves line up again by themselves.',
    `  ${step++}. Pull out the master and any rods. Each rod leaves an open channel.`,
    '',
    'CASTING',
    `  ${step++}. Close the cut with rubber bands or tape. Turn the block over so the channels point up.`,
  );
  if (sprue) add(`  ${step++}. Pour the resin into the funnel-shaped opening (the pour cup). Keep the cup topped up while the resin settles.`);
  else add(`  ${step++}. Pour the resin straight into the large opening (where the master stood on the plate).`);
  if (r.vents.length) add(`  ${step++}. Pour until resin rises in all ${r.vents.length} small vent hole${r.vents.length > 1 ? 's' : ''}; they let the trapped air out.`);
  add(`  ${step++}. After curing, open the cut and take out the cast. Snip off the vents${sprue ? ' and the sprue' : ''}.`);
  if (r.warnings.length) {
    add('', 'WARNINGS', ...r.warnings.map((w) => `  - ${w}`));
  }
  add(
    '',
    'MOLD SIZE',
    `  Inside of the walls: ${r.shape === 'box' ? `${mm(r.innerSize[0])} x ${mm(r.innerSize[1])}` : `Ø ${mm(r.innerSize[0])}`}, wall height ${mm(r.wallHeight)}.`,
    `  Silicone thickness: ${mm(params.siliconeSide)} at the sides, ${mm(params.siliconeTop)} on top.`,
    '',
  );
  return lines.join('\r\n');
}

/** Instructions for the two-part mold (split model on a vertical parting insert). */
export function twoPartReadme(opts: {
  modelName: string;
  params: BoxMoldParams;
  report: MoldReport;
  files: PrintFile[];
  appVersion: string;
}): string {
  const { modelName, params, report: r, files, appVersion } = opts;
  const lines: string[] = [];
  const add = (...l: string[]) => lines.push(...l);
  const step = r.step ?? { depth: 0, width: 0 };
  let n = 1;
  const s = (t: string) => add(`  ${n++}. ${t}`);

  add(
    `TWO-PART SILICONE MOLD for "${modelName}"`,
    `Made with MoldMaker ${appVersion} (free and open source).`,
    '',
    'HOW IT WORKS',
    '  The model is split in two at the parting line. Each half is printed lying flat on a thin plate',
    '  (insert A and insert B) together with half of the pour channel. Glued back to back, the two',
    '  inserts make one divider that stands upright in the mold box, right in the seam between the two',
    '  walls, so each wall holds one silicone half. You pour silicone on both sides at',
    '  once. The two silicone halves then fit together exactly, with the pour channel already formed.',
    `  A ${mm(step.depth)} step runs along the bottom and both sides of the parting faces (not the top,`,
    '  where the pour channel opens): silicone A gets a lip that drops into a recess in silicone B, so',
    '  the halves line up by themselves and only go together one way.',
    '',
    'WHAT IS IN THIS ZIP',
    ...files.map((f) => `  ${f.file.padEnd(16)} ${f.name}${f.count > 1 ? `  (print ${f.count})` : ''}`),
    '  project.json     Settings, to recreate this mold later',
    '',
    'MATERIALS',
    `  Silicone: about ${ml(r.siliconeVolume)} (${r.siliconeGrams.toFixed(0)} g). Mix 10 % extra.`,
    `  Plastic:  about ${r.plasticGrams.toFixed(0)} g of PLA or PETG.`,
    '  Also: glue (super glue or epoxy), hot glue or plasticine, rubber bands or clamps for casting.',
    '',
    'PRINT SETTINGS',
    '  0.2 mm layers, 3 perimeters, 20 % infill. The inserts print flat side down with the model half on',
    '  top; use supports only if your slicer shows steep overhangs. Walls print upside down, clips on their back.',
    '  Sand or prime the model halves for a smoother cast: the silicone copies every print line.',
    `  Parts fit with ${params.clearance} mm clearance. If pins, clips or the insert slots are too tight, raise "Fit clearance".`,
    '',
    'MAKING THE MOLD',
  );
  s('Glue insert A and insert B together back to back, flat faces touching, edges flush. The pour cups end up side by side at the top.');
  s('Lay wall A on its back and put the edges of the glued inserts into the half slots at its seam, pour cups at the top edge.');
  s('Close wall B over it (the pins on A go into the sockets on B): the seam between the walls clamps the inserts. Slide a clip down over each pair of flanges.');
  s('Stand the box up and press the walls into the groove in the base plate, with the bottom edge of the inserts in the straight groove across it. The walls only fit one way round.');
  s('Seal the outside of the joints with hot glue or plasticine.');
  s(`Mix ${ml(r.siliconeVolume * 1.1)} of silicone. Pour it slowly into both sides of the insert, a little at a time on each side so the levels stay even, until it is ${mm(r.fillHeight)} above the base plate: level with the top of the pour cups (${mm(r.wallHeight - r.fillHeight)} below the top edge of the walls).`);
  s('Let it cure fully, take off the clips and walls, and pull the two silicone halves off the insert.');
  add('', 'CASTING');
  s('Put the two silicone halves together, parting faces touching. The lip on half A goes into the recess on half B.');
  s('Hold them together with rubber bands, or between two boards with clamps. Do not squeeze so hard that the cavity deforms.');
  s('Stand the mold with the funnel-shaped opening (the pour cup) on top.');
  s(`Pour the resin into the cup.${r.vents.length ? ` Keep pouring until resin shows in the ${r.vents.length} small vent hole${r.vents.length > 1 ? 's' : ''} on top.` : ''}`);
  s('After curing, open the mold and take out the cast. Snip off the sprue and vents, and sand the parting line.');
  if (r.warnings.length) add('', 'WARNINGS', ...r.warnings.map((w) => `  - ${w}`));
  add(
    '',
    'MOLD SIZE',
    `  Inside of the walls: ${r.shape === 'box' ? `${mm(r.innerSize[0])} x ${mm(r.innerSize[1])}` : `Ø ${mm(r.innerSize[0])}`}, wall height ${mm(r.wallHeight)}.`,
    `  Parting line ${mm(r.partingHeight ?? 0)} above the bottom of the model (as placed in step 2).`,
    `  Alignment step ${mm(step.depth)} deep, ${mm(step.width)} wide, on three sides.`,
    `  Silicone thickness: ${mm(params.siliconeSide)} at the sides and below, ${mm(params.siliconeTop)} above and behind each half.`,
    '',
  );
  return lines.join('\r\n');
}

/** Instructions for the glove + shell mold. */
export function gloveReadme(opts: {
  modelName: string;
  params: BoxMoldParams;
  report: MoldReport;
  files: PrintFile[];
  appVersion: string;
}): string {
  const { modelName, params, report: r, files, appVersion } = opts;
  const lines: string[] = [];
  const add = (...l: string[]) => lines.push(...l);
  const step = r.step ?? { depth: 0, width: 0 };
  const [pa, pb] = r.pours ?? [];
  const grips = (r.grips ?? [0, 0]).some((n) => n > 0);
  let n = 1;
  const s = (t: string) => add(`  ${n++}. ${t}`);

  add(
    `SILICONE GLOVE + SHELL MOLD for "${modelName}"`,
    `Made with MoldMaker ${appVersion} (free and open source).`,
    '',
    'HOW IT WORKS',
    '  The model is split in two at the parting line. Each half is printed lying flat on a thin plate',
    '  (insert A and insert B) with half of the pour channel. Glued back to back, the inserts make a',
    '  divider. Two rigid ribbed shell halves are bolted together with the divider between their flanges.',
    `  The gap between each shell half and the model is a silicone glove about ${mm(params.gloveThickness)} thick; you pour`,
    '  both halves at once through the funnels at the top. The glove uses much less silicone than a box',
    '  mold, and the shell keeps it in shape when casting.',
    `  The parting faces have one ${mm(step.depth)} step: a flat plateau ${mm(step.width)} wide round the model, a straight`,
    '  wall, then one flat plane out to the edge. It stands proud on glove A and is a recess on glove B, so the',
    '  halves line up by themselves.',
    ...(grips ? ['  Short rails with a round bead at the rim of each shell are moulded into the glove: each glove half', '  slides into its shell along them and stays against the shell while you cast.'] : []),
    '',
    'WHAT IS IN THIS ZIP',
    ...files.map((f) => `  ${f.file.padEnd(16)} ${f.name}${f.count > 1 ? `  (print ${f.count})` : ''}`),
    '  project.json     Settings, to recreate this mold later',
    '',
    'MATERIALS',
    `  Silicone: about ${ml(r.siliconeVolume)} (${r.siliconeGrams.toFixed(0)} g) in total: glove A ${ml(pa?.volume ?? 0)}, glove B ${ml(pb?.volume ?? 0)}.`,
    '  Mix 10 % extra.',
    `  Plastic:  about ${r.plasticGrams.toFixed(0)} g of PLA or PETG.`,
    `  Also: glue, mold release for the inserts, ${r.pins ?? 0} M4 bolts ${r.boltLength ?? ''} mm long with nuts and washers.`,
    '  The bolts go through the round bosses on the back of the shells; the ribs carry the clamping load.',
    '',
    'PRINT SETTINGS',
    '  0.2 mm layers, 3 perimeters, 20 % infill, no supports.',
    '  Inserts: flat side down, model half on top. Shells: on their flat ribbed back, cavity facing up.',
    '  Sand or prime the model halves for a smoother cast: the silicone copies every print line.',
    `  Parts fit with ${params.clearance} mm clearance.`,
    '',
    'MAKING THE GLOVE',
  );
  s('Glue insert A and insert B together back to back, edges flush, so the bolt holes line up.');
  s('Brush mold release on the inserts and model halves (not inside the shells: the glove should stick to its shell).');
  s('Put the inserts between shell A and shell B and bolt the flanges together. Seal the outside seams with hot glue or plasticine.');
  s('Stand the mold on the table, funnels at the top.');
  s(`Mix ${ml(r.siliconeVolume * 1.1)} of silicone. Pour slowly into the funnel of shell A until silicone shows in its vent hole${(r.shellVents?.[0] ?? 0) === 1 ? '' : 's'} and the funnel stays full; then do the same on shell B.`);
  s('Let it cure fully. Unbolt, pull the shells apart (each glove half stays in its shell) and take out the inserts.');
  s('Cut off the silicone in the funnels and vents.');
  add('', 'CASTING');
  s('Close the shells with the glove halves facing each other: the plateau round the cavity on glove A seats in the recess on glove B. Bolt them together.');
  s('Stand the mold with the pour cup at the top.');
  s(`Pour the resin into the cup.${r.vents.length ? ` Keep pouring until resin shows in the ${r.vents.length} small vent hole${r.vents.length > 1 ? 's' : ''}.` : ''}`);
  s('After curing, unbolt, open the shells and take out the cast. Snip off the sprue and vents.');
  if (r.warnings.length) add('', 'WARNINGS', ...r.warnings.map((w) => `  - ${w}`));
  add(
    '',
    'MOLD SIZE',
    `  Shell: ${mm(r.innerSize[0])} x ${mm(r.innerSize[1])}, ${r.pins ?? 0} bolt holes.`,
    `  Parting line ${mm(r.partingHeight ?? 0)} above the bottom of the model (as placed in step 2).`,
    `  Glove ${mm(params.gloveThickness)} thick, shell wall ${mm(params.wall)}.`,
    '',
  );
  return lines.join('\r\n');
}

export function moldReadme(opts: Parameters<typeof boxMoldReadme>[0]): string {
  if (opts.report.style === 'glove') return gloveReadme(opts);
  return opts.report.style === 'two-part' ? twoPartReadme(opts) : boxMoldReadme(opts);
}
