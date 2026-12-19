/**
 * The cabin as the driver sees it (#108): a dark dashboard across the bottom of the view with a
 * low instrument hood in front of the driver, the A-pillars beside the windscreen, the roof's
 * header along its top edge and the interior mirror at the top centre. Drawn for the driver camera
 * only (`SedanModel.setDriverView`), in place of the door mirrors, so the view is framed like a
 * real car's; the hood stays visible beyond the dashboard, to judge where the car points.
 *
 * Every part is placed from the driver's eye (./cameras.ts, `driverEyeVehicle`), in an eye frame:
 * `a` metres ahead, `r` metres to the right, `h` metres up. The parts sit where they appear in a
 * compact hatchback from the driver's seat (the dashboard's front edge, at the base of the
 * windscreen, about 16° below the horizon, the instrument hood just under it, the header about 27°
 * above the horizon, the mirror about 32° to the right and 12° up), not where the exterior
 * glasshouse would put them: the exterior is never drawn from inside, so only the view from the
 * eye has to be right.
 * The dashboard hides only what a real one does: the hood near the windscreen, never the road
 * beyond the hood.
 *
 * One geometry with per-vertex colours (linear RGB), drawn with one plain material
 * (./materials/car.ts, `interior`, matte): about 120 triangles, flat shaded. Frames as in ./sedan.ts:
 * forward -Z, left -X, up +Y, origin at the centre of gravity.
 */

import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three';
import { driverEyeVehicle } from './cameras';
import type { SedanDimensions } from './sedan';
import { SEDAN_BODY } from './sedanGeometry';

/** Cabin colours, sRGB: dashboard plastic, pillar and header trim, mirror housing and glass. */
export const INTERIOR_COLOURS = {
  dashboard: 0x2b2d30,
  trim: 0x46494d,
  mirrorHousing: 0x222326,
  /** The mirror glass, lighter at the top (the sky behind) than at the bottom. */
  mirrorGlassTop: 0xa3b2c0,
  mirrorGlassBottom: 0x5a6672,
} as const;

/**
 * Where the parts sit in the eye frame (a ahead, r right, h up), m. The car's centreline is
 * `centreR` to the driver's right.
 */
export const INTERIOR_LAYOUT = {
  /** Dashboard side profile (a, h), from the windscreen base back to the driver's knees. */
  dashboard: [
    // Forward to the windscreen's base (the cowl, about 1.03 m ahead and 0.30 m down): the deep
    // dashboard under a hatchback's raked windscreen, its front edge about 16° below the horizon.
    [1.05, -0.3],
    [1.03, -0.287],
    [0.85, -0.268],
    [0.65, -0.25],
    [0.5, -0.239],
    [0.44, -0.235],
    [0.41, -0.25],
    [0.4, -0.3],
    // Down past the hood's inside, so no paint shows under it at a wide field of view.
    [0.45, -0.9],
    [1.05, -0.9],
  ],
  /**
   * The lower dashboard toward the driver's knees, side profile (a, h): its top runs back just
   * above the body's belt line (about 0.29 m below the eye), which crosses the cabin inside the
   * exterior model, so at a wide field of view the bottom of the view shows dark trim, not paint.
   */
  kneePanel: [
    [0.42, -0.255],
    [0.12, -0.265],
    [0.12, -0.4],
    [0.45, -0.4],
  ],
  /** Door trim below each side window: from `a0` to `a1` ahead, from `bottom` up to `sill`, m. */
  door: { a0: 0.02, a1: 1.05, bottom: -0.75, sill: -0.255, thickness: 0.03 },
  /** Instrument hood profile (a, h) in front of the driver, and its half width, m. */
  binnacle: [
    [0.66, -0.25],
    [0.6, -0.2],
    [0.54, -0.178],
    [0.48, -0.174],
    [0.44, -0.19],
    [0.44, -0.25],
  ],
  binnacleHalfWidth: 0.12,
  /** A-pillar on the driver's side: windscreen base corner and top corner (a, r, h). */
  pillarBase: [0.98, -0.42, -0.285],
  pillarTop: [0.43, -0.45, 0.31],
  /** Pillar cross-section: width across the view and depth toward the driver, m. */
  pillarWidth: 0.06,
  pillarDepth: 0.035,
  /** Header: lower front edge (a, h), lower rear edge (a, h), top height, m. */
  headerFront: [0.47, 0.24],
  headerRear: [0.4, 0.22],
  headerTop: 0.5,
  /**
   * Interior mirror on the centreline: centre ahead and up, size (width, height, depth), m, and
   * where its stem meets the windscreen (ahead and up of the mirror's centre, m). About 32° right
   * and 12° up from the seat: at 1280 x 800 and the default field of view it sits under the HUD's
   * grip and heading panel and right of the coaching text, not behind either.
   */
  mirror: {
    a: 0.583,
    h: 0.125,
    width: 0.2,
    height: 0.058,
    depth: 0.03,
    mountAhead: 0.12,
    mountUp: 0.07,
  },
} as const;

/** Linear RGB of an sRGB hex colour. */
function linear(hex: number): [number, number, number] {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
}

type Rgb = readonly [number, number, number];

/** Collects triangles with one colour each, then builds a flat-shaded geometry. */
class Builder {
  readonly positions: number[] = [];
  readonly colours: number[] = [];

  /** A triangle with one colour, or a colour per corner. */
  tri(a: Vector3, b: Vector3, c: Vector3, colour: Rgb | readonly [Rgb, Rgb, Rgb]): void {
    const corners = typeof colour[0] === 'number' ? [colour, colour, colour] : colour;
    [a, b, c].forEach((p, i) => {
      this.positions.push(p.x, p.y, p.z);
      this.colours.push(...(corners[i] as Rgb));
    });
  }

  quad(a: Vector3, b: Vector3, c: Vector3, d: Vector3, colour: Rgb): void {
    this.tri(a, b, c, colour);
    this.tri(a, c, d, colour);
  }

  /** A hexahedron from its corners: 0-1-2-3 one end, 4-5-6-7 the other, in the same order. */
  hexahedron(c: readonly Vector3[], colour: Rgb): void {
    const at = (i: number): Vector3 => c[i] as Vector3;
    this.quad(at(0), at(1), at(2), at(3), colour);
    this.quad(at(4), at(7), at(6), at(5), colour);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(at(i), at(i + 4), at(j + 4), at(j), colour);
    }
  }

  /** A convex side profile of (a, h) points extruded across the car from r0 to r1. */
  profile(
    point: (a: number, r: number, h: number) => Vector3,
    profile: readonly (readonly number[])[],
    r0: number,
    r1: number,
    colour: Rgb,
  ): void {
    const n = profile.length;
    const at = (i: number, r: number): Vector3 => {
      const p = profile[i % n] as readonly number[];
      return point(p[0] as number, r, p[1] as number);
    };
    for (let i = 0; i < n; i++)
      this.quad(at(i, r0), at(i + 1, r0), at(i + 1, r1), at(i, r1), colour);
    for (let i = 1; i < n - 1; i++) {
      this.tri(at(0, r0), at(i + 1, r0), at(i, r0), colour);
      this.tri(at(0, r1), at(i, r1), at(i + 1, r1), colour);
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.colours), 3));
    g.computeVertexNormals();
    return g;
  }
}

/** The cabin's geometry for a car of dimensions `dims` (see the module comment). */
export function sedanInteriorGeometry(dims: SedanDimensions): BufferGeometry {
  const eye = driverEyeVehicle(dims);
  // Vehicle frame (x forward, y left, z up) to the model frame (forward -Z, left -X, up +Y).
  const point = (a: number, r: number, h: number): Vector3 =>
    new Vector3(-eye.y + r, eye.z + h, -(eye.x + a));
  // The car's centreline, to the driver's right.
  const centreR = eye.y;
  const L = INTERIOR_LAYOUT;
  const dash = linear(INTERIOR_COLOURS.dashboard);
  const trim = linear(INTERIOR_COLOURS.trim);
  const housing = linear(INTERIOR_COLOURS.mirrorHousing);
  const glassTop = linear(INTERIOR_COLOURS.mirrorGlassTop);
  const glassBottom = linear(INTERIOR_COLOURS.mirrorGlassBottom);
  const b = new Builder();

  // Dashboard, door to door (just inside the body sides, so the header covers the pillars' tops
  // at a wide field of view), and the instrument hood in front of the driver.
  const halfCabin = SEDAN_BODY.width / 2 - 0.02;
  b.profile(point, L.dashboard, centreR - halfCabin, centreR + halfCabin, dash);
  b.profile(point, L.kneePanel, centreR - halfCabin, centreR + halfCabin, dash);
  b.profile(point, L.binnacle, -L.binnacleHalfWidth, L.binnacleHalfWidth, dash);

  // Door trim on both sides, below the side windows, so a wide view shows no gap beside the dash.
  for (const side of [-1, 1]) {
    const d = L.door;
    const outer = centreR + side * halfCabin;
    const inner = outer - side * d.thickness;
    b.hexahedron(
      [
        point(d.a0, outer, d.bottom),
        point(d.a1, outer, d.bottom),
        point(d.a1, inner, d.bottom),
        point(d.a0, inner, d.bottom),
        point(d.a0, outer, d.sill),
        point(d.a1, outer, d.sill),
        point(d.a1, inner, d.sill),
        point(d.a0, inner, d.sill),
      ],
      trim,
    );
  }

  // A-pillars: the driver's side, and its mirror image about the centreline.
  for (const side of [1, -1]) {
    const mirrorR = (r: number): number => (side > 0 ? r : 2 * centreR - r);
    const corners: Vector3[] = [];
    for (const [a, r, h] of [L.pillarBase, L.pillarTop]) {
      const w = L.pillarWidth;
      const d = L.pillarDepth;
      corners.push(
        point(a, mirrorR(r), h),
        point(a, mirrorR(r - w), h),
        point(a - d, mirrorR(r - w), h),
        point(a - d, mirrorR(r), h),
      );
    }
    b.hexahedron(corners, trim);
  }

  // Header across the top of the windscreen.
  const [fa, fh] = L.headerFront;
  const [ra, rh] = L.headerRear;
  const left = centreR - halfCabin;
  const right = centreR + halfCabin;
  b.hexahedron(
    [
      point(fa, left, fh),
      point(fa, right, fh),
      point(ra, right, rh),
      point(ra, left, rh),
      point(fa, left, L.headerTop),
      point(fa, right, L.headerTop),
      point(ra, right, L.headerTop),
      point(ra, left, L.headerTop),
    ],
    trim,
  );

  // Interior mirror on the centreline, turned to face the driver, on a short stem to the header.
  const m = L.mirror;
  const facing = Math.atan2(centreR, m.a);
  const along = { a: Math.sin(facing), r: -Math.cos(facing) };
  const toward = { a: -Math.cos(facing), r: -Math.sin(facing) };
  const corner = (s: number, u: number, f: number): Vector3 =>
    point(
      m.a + (s * m.width * along.a) / 2 + (f * m.depth * toward.a) / 2,
      centreR + (s * m.width * along.r) / 2 + (f * m.depth * toward.r) / 2,
      m.h + (u * m.height) / 2,
    );
  b.hexahedron(
    [
      corner(-1, -1, -1),
      corner(1, -1, -1),
      corner(1, 1, -1),
      corner(-1, 1, -1),
      corner(-1, -1, 1),
      corner(1, -1, 1),
      corner(1, 1, 1),
      corner(-1, 1, 1),
    ],
    housing,
  );
  // The glass: a lighter face just proud of the housing, toward the driver, inside a thin rim.
  const g = (s: number, u: number): Vector3 => corner(0.9 * s, 0.75 * u, 1.1);
  // Lighter at the top, where it shows the sky through the rear window.
  b.tri(g(-1, -1), g(1, -1), g(1, 1), [glassBottom, glassBottom, glassTop]);
  b.tri(g(-1, -1), g(1, 1), g(-1, 1), [glassBottom, glassTop, glassTop]);
  // The stem runs forward and up from the back of the mirror to its mount on the windscreen.
  const stem = 0.008;
  const back = point(m.a + m.depth / 2, centreR, m.h + m.height / 4);
  const mount = point(m.a + m.mountAhead, centreR, m.h + m.mountUp);
  const offset = (p: Vector3, dx: number, dy: number): Vector3 =>
    p.clone().add(new Vector3(dx, dy, 0));
  b.hexahedron(
    [
      offset(back, -stem, -stem),
      offset(back, stem, -stem),
      offset(back, stem, stem),
      offset(back, -stem, stem),
      offset(mount, -stem, -stem),
      offset(mount, stem, -stem),
      offset(mount, stem, stem),
      offset(mount, -stem, stem),
    ],
    housing,
  );
  // The mount: a small pad on the glass.
  const pad = 0.025;
  b.hexahedron(
    [
      offset(mount, -pad, -pad),
      offset(mount, pad, -pad),
      offset(mount, pad, pad),
      offset(mount, -pad, pad),
      offset(mount, -pad, -pad).add(new Vector3(0, 0, -0.01)),
      offset(mount, pad, -pad).add(new Vector3(0, 0, -0.01)),
      offset(mount, pad, pad).add(new Vector3(0, 0, -0.01)),
      offset(mount, -pad, pad).add(new Vector3(0, 0, -0.01)),
    ],
    housing,
  );

  return b.build();
}
