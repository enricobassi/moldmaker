export type Units = 'mm' | 'cm' | 'in' | 'm';

/** Millimetres per unit. */
export const UNIT_SCALE: Record<Units, number> = { mm: 1, cm: 10, in: 25.4, m: 1000 };

export const UNIT_LABEL: Record<Units, string> = {
  mm: 'millimetres',
  cm: 'centimetres',
  in: 'inches',
  m: 'metres',
};

/**
 * Most model files carry no units and are assumed to be millimetres.
 * A model under 5 units across is almost certainly not in mm (5 mm is tiny),
 * so we suggest another unit and ask the user.
 */
export function suggestUnits(maxDimension: number): Units | null {
  if (maxDimension <= 0) return null;
  if (maxDimension < 0.5) return 'm';
  if (maxDimension < 5) return 'in';
  return null;
}

/** Map a 3MF `unit` attribute to our units (3MF does declare its unit). */
export function unitsFrom3mf(unit: string | null | undefined): Units {
  switch (unit) {
    case 'micron': return 'mm'; // rare; caller rescales if needed
    case 'centimeter': return 'cm';
    case 'inch': return 'in';
    case 'meter': return 'm';
    default: return 'mm';
  }
}
