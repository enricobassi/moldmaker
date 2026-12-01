import type { ManifoldToplevel, Manifold, CrossSection } from 'manifold-3d/manifold';
import { BOX, type BoxMoldParams } from './params';

/**
 * The printed housing shared by the box molds: two wall halves split at x = 0
 * (wall 1 at x < 0 carries cone pins, wall 2 at x > 0 the sockets), U-clips
 * over the seam flanges, and a flat base plate whose groove takes the walls'
 * tongue. A bridge in the groove (and a gap in wall 1's tongue) on the -X side
 * makes the walls fit the plate only one way round.
 *
 * Coordinates: the plate's top face is z = 0; the housing is symmetric about
 * x = 0 and y = 0.
 */

export interface HousingOutline {
  inner: CrossSection;
  innerSize: [number, number];
  /** Inner extent along +Y at x = 0 and along -X at y = 0. */
  yIn: number;
  xIn: number;
  /** Inner extent along -X, if different from xIn (asymmetric box). */
  xInNeg?: number;
  join: 'Miter' | 'Round';
}

/** Inner outline: the footprint (bounding box or radius) plus the silicone thickness. */
export function housingOutline(
  wasm: ManifoldToplevel,
  shape: 'box' | 'cylinder',
  bb: { min: number[]; max: number[] },
  radius: number,
  t: number,
): HousingOutline {
  const { CrossSection } = wasm;
  if (shape === 'box') {
    const hx = Math.max(-(bb.min[0] - t), bb.max[0] + t);
    const hy = Math.max(-(bb.min[1] - t), bb.max[1] + t);
    return { inner: CrossSection.square([2 * hx, 2 * hy], true), innerSize: [2 * hx, 2 * hy], yIn: hy, xIn: hx, join: 'Miter' };
  }
  const R = radius + t;
  return { inner: CrossSection.circle(R, 96), innerSize: [2 * R, 2 * R], yIn: R, xIn: R, join: 'Round' };
}

export interface Housing {
  outer: CrossSection;
  wall1: Manifold;
  wall2: Manifold;
  clips: Manifold[];
  /** Plain base plate (z from -thickness to 0) with the groove. */
  plate: Manifold;
}

export function buildHousing(
  wasm: ManifoldToplevel,
  o: HousingOutline,
  H: number,
  params: Pick<BoxMoldParams, 'wall' | 'clearance' | 'fastener'>,
  plateThickness: number = BOX.plateThickness,
): Housing {
  const { Manifold, CrossSection } = wasm;
  const { inner, yIn, xIn, join } = o;
  const c = params.clearance;
  const w = params.wall;
  const outer = inner.offset(w, join, 2, 96);
  const walls = outer.subtract(inner).extrude(H);

  // Tongue under the walls, with its gap on wall 1's -X side.
  const tw = Math.max(1.2, w - 1);
  const th = BOX.tongueHeight;
  const keyLen = 12;
  const tongueRing = inner.offset(w / 2 + tw / 2, join, 2, 96).subtract(inner.offset(w / 2 - tw / 2, join, 2, 96));
  const keyX = -((o.xInNeg ?? xIn) + w / 2);
  const tongueGap = CrossSection.square([w + 2, keyLen], true).translate([keyX, 0]);
  const tongue = tongueRing.subtract(tongueGap).extrude(th + 0.01).translate([0, 0, -th]);

  // Flanges with cone pins (wall 1) and sockets (wall 2) at both seams.
  const f = BOX.flangeThickness, fw = BOX.flangeWidth;
  const flangeStart = yIn + w / 2, flangeEnd = yIn + w + fw;
  const flange1: Manifold[] = [], flange2: Manifold[] = [], pins: Manifold[] = [], sockets: Manifold[] = [];
  const pinZ: number[] = [];
  if (H < 24) pinZ.push(H / 2);
  else {
    const n = Math.max(2, Math.ceil((H - 20) / 50) + 1);
    for (let i = 0; i < n; i++) pinZ.push(10 + ((H - 20) * i) / (n - 1));
  }
  const pinY = yIn + w + 4.5;
  const pinTop = BOX.pinDia / 2 - BOX.pinHeight * Math.tan(Math.PI / 6);
  const pin = Manifold.cylinder(BOX.pinHeight, BOX.pinDia / 2, pinTop, 32).rotate([0, 90, 0]);
  const socket = Manifold.cylinder(BOX.pinHeight + 0.5, BOX.pinDia / 2 + c, pinTop + c, 32).rotate([0, 90, 0]).translate([-0.01, 0, 0]);
  for (const s of [1, -1]) {
    const y0 = s > 0 ? flangeStart : -flangeEnd;
    flange1.push(Manifold.cube([f, fw + w / 2, H]).translate([-f, y0, 0]));
    flange2.push(Manifold.cube([f, fw + w / 2, H]).translate([0, y0, 0]));
    for (const z of pinZ) {
      pins.push(pin.translate([0, s * pinY, z]));
      sockets.push(socket.translate([0, s * pinY, z]));
    }
  }
  const [posHalf, negHalf] = Manifold.union([walls, tongue]).splitByPlane([1, 0, 0], 0);
  const wall1 = Manifold.union([negHalf, ...flange1, ...pins]);
  const wall2 = Manifold.union([posHalf, ...flange2]).subtract(Manifold.union(sockets));

  // U-clips that slide down over each flange pair.
  const clips: Manifold[] = [];
  if (params.fastener === 'clips') {
    const cc = Math.max(0.05, c * 0.4);
    const cw = BOX.clipWall, cd = BOX.clipDepth;
    for (const s of [1, -1]) {
      const outerU = CrossSection.square([2 * (f + cc + cw), cd + cc + cw]).translate([-(f + cc + cw), flangeEnd - cd]);
      const slot = CrossSection.square([2 * (f + cc), cd + cc + 1]).translate([-(f + cc), flangeEnd - cd - 1]);
      let u = outerU.subtract(slot).extrude(H - 2).translate([0, 0, 1]);
      if (s < 0) u = u.mirror([0, 1, 0]);
      clips.push(u);
    }
  }

  // Base plate with the groove and its bridge.
  const plateOutline = CrossSection.union([
    outer.offset(BOX.plateRim, join, 2, 96),
    CrossSection.square([2 * (f + BOX.plateRim), 2 * (flangeEnd + BOX.clipWall + BOX.plateRim)], true),
  ]);
  const T = plateThickness;
  const grooveRing = inner.offset(w / 2 + tw / 2 + c, join, 2, 96).subtract(inner.offset(w / 2 - tw / 2 - c, join, 2, 96));
  const bridge = CrossSection.square([w + 2 * c + 2, keyLen - 2 * c], true).translate([keyX, 0]);
  const groove = grooveRing.subtract(bridge).extrude(th + c + 0.01).translate([0, 0, -(th + c)]);
  const plate = plateOutline.extrude(T).translate([0, 0, -T]).subtract(groove);

  return { outer, wall1, wall2, clips, plate };
}
