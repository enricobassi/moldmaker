/** Settings for the silicone box mold (plan 5.2 + 5.5). All lengths in mm. */
export interface BoxMoldParams {
  /** box: silicone poured in a printed box. glove: even silicone glove in a contoured printed shell. */
  type: 'box' | 'glove';
  /** Glove: silicone thickness around the model. */
  gloveThickness: number;
  /** Glove: width of the shell flanges around the cavity. */
  flangeWidth: number;
  /** Glove: silicone pour funnel diameter (top). */
  funnelDia: number;
  /** Glove: rails with a round bead at the rim of each shell, moulded into the glove. */
  gloveGrip: boolean;
  /**
   * two-part: the model is split at a horizontal parting plane; each half is
   * printed standing on its own flat parting plate with half of the runner and
   * the alignment keys, giving two silicone halves that fit together.
   * one-piece: one silicone block that is cut open after curing.
   */
  style: 'two-part' | 'one-piece';
  /** Height of the parting plane above the plate (two-part); null = automatic. */
  partingHeight: number | null;
  shape: 'box' | 'cylinder';
  /** Silicone thickness around the sides of the master. */
  siliconeSide: number;
  /** Silicone thickness above the top of the master. */
  siliconeTop: number;
  /** Printed wall thickness. */
  wall: number;
  /** Fit clearance per side for keys, tongue/groove and clips. */
  clearance: number;
  castOpening: 'auto' | 'open' | 'sprue';
  sprueDia: number;
  cupDia: number;
  vents: 'auto' | 'off';
  ventDia: number;
  /** printed: rods are part of the base plate; own: holes for 3 mm skewers. */
  rods: 'printed' | 'own';
  fastener: 'clips' | 'none';
  /** Material presets (density g/cm³, price per kg). */
  siliconeDensity: number;
  siliconePrice: number;
  plasticDensity: number;
  plasticPrice: number;
}

export const DEFAULT_BOX_PARAMS: BoxMoldParams = {
  type: 'box',
  gloveThickness: 6,
  flangeWidth: 10,
  funnelDia: 15,
  gloveGrip: true,
  style: 'two-part',
  partingHeight: null,
  shape: 'box',
  siliconeSide: 10,
  siliconeTop: 10,
  wall: 3,
  clearance: 0.25,
  castOpening: 'auto',
  sprueDia: 8,
  cupDia: 20,
  vents: 'auto',
  ventDia: 2,
  rods: 'printed',
  fastener: 'clips',
  siliconeDensity: 1.1,
  siliconePrice: 35,
  plasticDensity: 1.24,
  plasticPrice: 20,
};

/** Fixed design constants (not exposed as sliders yet). */
export const BOX = {
  cupHeight: 10,
  /** Sprue length between the pour cup and the gate. */
  sprueLength: 6,
  gateLength: 2,
  /** How far rods reach into the master so they fuse with it. */
  overlap: 0.6,
  plateThickness: 5,
  plateRim: 4,
  tongueHeight: 3,
  freeboard: 3,
  flangeThickness: 6,
  flangeWidth: 12,
  pinDia: 6,
  pinHeight: 4,
  clipWall: 2.5,
  clipDepth: 5,
  ownRodDia: 3,
  ownRodDepth: 3.5,
  /** Two-part parting insert: each of its two plates (A, B) is this thick. */
  insertPlate: 4,
  /** Alignment step: how far the border of the parting face is set back. */
  stepDepth: 2,
  /** How far the insert reaches into the slots in the walls and the base plate. */
  insertSlot: 2,
  insertGroove: 1.5,
  /** Insert height above the walls, to pull it out of the silicone. */
  insertGrip: 5,
  /** Glove shell: flange thickness, alignment pin diameter, silicone vent diameter. */
  gloveFlange: 5,
  glovePinDia: 4,
  gloveVentDia: 3,
  /** Minimum flat bottom (both directions) for an "open base" cast opening. */
  openBaseMin: 15,
} as const;
