/**
 * The meshes of the car (W11: no brand, no model file; #108): a compact five-door hatchback drawn
 * after the proportions of a second-generation Toyota Matrix (2009 to 2014; #158, owner-review
 * R57), with no logo, badge or name. A smooth body, glasshouse, roof, trim, lamps, tyres and rims,
 * built in code from a few side profiles and lathe profiles. One geometry per material, so the
 * whole car draws in a handful of calls.
 *
 * Body. The lower body is the side profile (wheel arches, a rounded nose, a short sloping hood, a
 * belt line that rises toward the tail, and a gently curved hatch panel over the rear bumper)
 * extruded across the car with a bevel that rounds every edge, then narrowed toward the nose and
 * tail (plan taper), at the shoulders and at the sills, and widened a little round the wheel
 * arches (flares). The glasshouse is a second extruded profile (a raked windscreen, a high roof
 * that falls gently to a raked hatch glass) with tumblehome (narrower at the roof), the roof a painted
 * skin over its top with a small spoiler at its rear edge. Painted frames on the glasshouse sides
 * leave the side windows open: a front door window and a rear door window whose lower edge kicks
 * up toward the back, a black B-pillar between them and a wide body-coloured rear pillar, which
 * wraps round the hatch glass's sides. Arch liners and the lower valances are black through per-vertex
 * colours on the paint; thin dark lines mark the door gaps.
 *
 * Wheels. The tyre is a lathe of a tyre section (sidewalls, shoulders, tread) whose tread band is
 * known (`treadBand`), so the generated tread normal map lands on it. The rim is a lathe (lip and
 * barrel) with five spokes, a hub and a dark brake disc behind them, built with its face toward
 * +X (a right-hand wheel) and turned for the left side.
 *
 * Frames as in ./sedan.ts: forward -Z, left -X, up +Y, origin at the centre of gravity. Profiles
 * are drawn with u forward and v up from the ground, m, relative to the CG's horizontal position.
 */

import {
  BoxGeometry,
  BufferAttribute,
  CircleGeometry,
  BufferGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  Path,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { smoothstep } from '../scenarios/terrain';
import type { TreadBand } from './materials/proceduralMaps';

/** The dimensions the body is drawn from, m (a subset of `SedanDimensions`). */
export interface SedanShapeDimensions {
  wheelbase: number;
  tireRadius: number;
  tireWidth: number;
  cgHeight: number;
  cgToFrontAxle: number;
}

/** Mesh detail: segment counts of the curves, bevels and lathes. */
export type SedanDetail = 'low' | 'full';

const SEGMENTS = {
  low: { curve: 5, bevel: 1, tyre: 24, rim: 18, panelSplits: 1, mirror: 8 },
  full: { curve: 12, bevel: 3, tyre: 48, rim: 36, panelSplits: 2, mirror: 12 },
} as const;

/**
 * Overall body sizes, m. The published figures of the 2009 to 2014 Matrix (Toyota Canada's 2009
 * specifications): 4.365 m long, 1.765 m wide, 1.55 m high, 2.60 m wheelbase, 1.517 m tracks,
 * 0.147 m ground clearance. The wheels are placed from the physics car's wheelbase and tracks
 * (`SedanDimensions`, 2.70 m and 1.57 m), so the overhangs are a little shorter than the real
 * car's to keep its overall length (4.41 m here), and the arches flare out over the wider track.
 */
export const SEDAN_BODY = {
  /** Width over the body sides (mirrors and arch flares excluded). */
  width: 1.765,
  /** Front overhang (front axle to nose) and rear overhang (rear axle to tail). */
  frontOverhang: 0.91,
  rearOverhang: 0.8,
  /** Roof height above the ground at rest (the spoiler and snow excluded). */
  roofHeight: 1.55,
} as const;

/** One geometry per car material. */
export interface SedanGeometries {
  paint: BufferGeometry;
  /**
   * The door mirrors (painted housings on black stalks), apart from the rest of the paint so the
   * driver camera can hide them: from the seat, the cabin (./sedanInterior.ts) frames the view.
   */
  mirrors: BufferGeometry;
  glass: BufferGeometry;
  trim: BufferGeometry;
  headlight: BufferGeometry;
  taillight: BufferGeometry;
  /** The high-mounted stop lamp under the spoiler: dark until the brake is pressed. */
  stoplight: BufferGeometry;
  snow: BufferGeometry;
  tire: BufferGeometry;
  /** Rim facing +X (right-hand wheels) and facing -X (left-hand wheels). */
  rimRight: BufferGeometry;
  rimLeft: BufferGeometry;
  /** Where the tread lies on the tyre's texture v. */
  treadBand: TreadBand;
}

/** Bevel of the lower body: how far it grows the outline, and how far it rounds across, m. */
const BODY_BEVEL = { size: 0.05, thickness: 0.09 } as const;
/** Widths of the glasshouse, the roof skin over it and the snow on the roof, before tumblehome, m. */
const GLASS_WIDTH = 1.5;
const ROOF_WIDTH = 1.54;
const ROOF_SNOW_WIDTH = 1.3;
/** How far the arches flare out beyond the body side, as a share of the half width. */
const ARCH_FLARE = 0.026;
/** Clearance between the tyre and its wheel arch, m. */
const ARCH_CLEARANCE = 0.075;

/** Everything the body profiles are placed from, in profile coordinates (u forward, v up). */
interface Layout {
  cg: number;
  uFront: number;
  uRear: number;
  uNose: number;
  uTail: number;
  /** Arch radius in the profile (before the bevel shrinks the opening) and its centre height. */
  archR: number;
  archV: number;
}

function layout(dims: SedanShapeDimensions): Layout {
  const uFront = dims.cgToFrontAxle;
  const uRear = uFront - dims.wheelbase;
  // The bevel grows the profile by its size on every side: draw it that much inside.
  const b = BODY_BEVEL.size;
  return {
    cg: dims.cgHeight,
    uFront,
    uRear,
    uNose: uFront + SEDAN_BODY.frontOverhang - b,
    uTail: uRear - SEDAN_BODY.rearOverhang + b,
    archR: dims.tireRadius + ARCH_CLEARANCE + b,
    archV: dims.tireRadius,
  };
}

/** The lower body's side profile (shape coordinates: x = u, y = v), drawn inside by the bevel. */
function lowerProfile(l: Layout): Shape {
  const { uFront: f, uRear: r, uNose: n, uTail: t, archR: a, archV: c } = l;
  const sill = 0.3;
  const s = new Shape();
  s.moveTo(t + 0.2, 0.33);
  s.lineTo(r - a, sill);
  s.lineTo(r - a, c);
  s.absarc(r, c, a, Math.PI, 0, true);
  s.lineTo(r + a, sill);
  s.lineTo(f - a, sill);
  s.lineTo(f - a, c);
  s.absarc(f, c, a, Math.PI, 0, true);
  s.lineTo(f + a, sill);
  s.lineTo(n - 0.3, sill + 0.01);
  // Front bumper, rounding up into a blunt, rounded nose.
  s.quadraticCurveTo(n, sill + 0.03, n, 0.5);
  s.quadraticCurveTo(n + 0.005, 0.71, n - 0.12, 0.78);
  // A short hood sloping up to the cowl at the base of the windscreen.
  s.quadraticCurveTo(f - 0.1, 0.87, f + BELT.cowlU, BELT.cowlV);
  // The belt line under the side windows, rising toward the tail.
  s.lineTo(r + BELT.rearU, BELT.rearV);
  // The top of the tail under the hatch glass, then the hatch panel, gently curved and leaning
  // in a little toward the glass, and the bumper.
  s.quadraticCurveTo(t + 0.12, BELT.rearV + 0.02, t + 0.06, BELT.rearV - 0.03);
  s.quadraticCurveTo(t + 0.005, 0.86, t, 0.62);
  s.lineTo(t, 0.55);
  s.quadraticCurveTo(t, 0.33, t + 0.2, 0.33);
  return s;
}

/**
 * The belt line of the lower profile (drawn inside by the bevel, so the painted surface is
 * `BODY_BEVEL.size` higher): at the cowl (`cowlU` from the front axle) and toward the tail
 * (`rearU` from the rear axle), m.
 */
const BELT = { cowlU: -0.42, cowlV: 0.93, rearU: -0.3, rearV: 1.0 } as const;

/** Height of the painted belt line at u (profile coordinates), m, between the cowl and the tail. */
function beltHeight(l: Layout, u: number): number {
  const u0 = l.uFront + BELT.cowlU;
  const u1 = l.uRear + BELT.rearU;
  const k = Math.min(Math.max((u0 - u) / (u0 - u1), 0), 1);
  return BELT.cowlV + (BELT.rearV - BELT.cowlV) * k + BODY_BEVEL.size;
}

/**
 * The hatch glass in profile, m from the rear axle (u, forward) and above the ground (v): its top
 * at the roof's rear edge, its curve's control point and its base on the top of the tail. The
 * real car's hatch glass is clearly raked, as its side photographs show; it is drawn about 40°
 * from the vertical here (`hatchGlassRake`), because a near-vertical hatch reads as a small van.
 */
const HATCH = {
  roofEndU: -0.34,
  roofEndV: 1.45,
  controlU: -0.6,
  controlV: 1.26,
  baseU: -0.735,
  baseV: 1.0,
} as const;

/**
 * The hatch glass's rake from the vertical, rad, measured on the chord from the roof's rear edge
 * to the glass's base (profile coordinates).
 */
export function hatchGlassRake(dims: SedanShapeDimensions): number {
  const k = glasshouseKeys(layout(dims));
  return Math.atan2(k.roofEnd.x - k.rearBase.x, k.roofEnd.y - k.rearBase.y);
}

/** Key points of the glasshouse profile (u, v): windscreen base and top, roof end, screen base. */
function glasshouseKeys(l: Layout): {
  base: Vector2;
  screenTop: Vector2;
  screenControl: Vector2;
  roofEnd: Vector2;
  roofControl: Vector2;
  rearBase: Vector2;
  rearControl: Vector2;
} {
  const { uFront: f, uRear: r } = l;
  const h = HATCH;
  // A raked windscreen from the cowl, a high roof that peaks over the B-pillar and falls gently
  // to the hatch, and the hatch glass, raked like a sport wagon's and gently curved, from the
  // roof's rear edge (over the back of the rear arch) down to the top of the tail.
  return {
    base: new Vector2(f + BELT.cowlU, 0.96),
    screenControl: new Vector2(f - 0.92, 1.3),
    screenTop: new Vector2(f - 1.36, 1.505),
    roofControl: new Vector2((f - 1.36 + r + h.roofEndU) / 2, 1.575),
    roofEnd: new Vector2(r + h.roofEndU, h.roofEndV),
    rearControl: new Vector2(r + h.controlU, h.controlV),
    rearBase: new Vector2(r + h.baseU, h.baseV),
  };
}

function glasshouseProfile(l: Layout): Shape {
  const k = glasshouseKeys(l);
  const s = new Shape();
  s.moveTo(k.base.x, k.base.y);
  s.quadraticCurveTo(k.screenControl.x, k.screenControl.y, k.screenTop.x, k.screenTop.y);
  s.quadraticCurveTo(k.roofControl.x, k.roofControl.y, k.roofEnd.x, k.roofEnd.y);
  s.quadraticCurveTo(k.rearControl.x, k.rearControl.y, k.rearBase.x, k.rearBase.y);
  // Below the hatch glass's base, the glasshouse runs forward inside the body, clear of the tail
  // lamps.
  s.lineTo(k.rearBase.x + 0.12, 0.86);
  s.lineTo(k.base.x, 0.84);
  return s;
}

function quadratic(a: Vector2, c: Vector2, b: Vector2, t: number): Vector2 {
  const m = 1 - t;
  return new Vector2(
    m * m * a.x + 2 * m * t * c.x + t * t * b.x,
    m * m * a.y + 2 * m * t * c.y + t * t * b.y,
  );
}

/** The roof skin: a thin band over the glasshouse's roof curve, from just behind the screen top. */
function roofProfile(l: Layout, points: number, lift: number, thickness: number): Shape {
  const k = glasshouseKeys(l);
  const top: Vector2[] = [];
  for (let i = 0; i <= points; i++) {
    const p = quadratic(k.screenTop, k.roofControl, k.roofEnd, 0.04 + (0.94 * i) / points);
    top.push(new Vector2(p.x, p.y + lift));
  }
  const s = new Shape();
  s.moveTo((top[0] as Vector2).x, (top[0] as Vector2).y);
  for (const p of top.slice(1)) s.lineTo(p.x, p.y);
  for (const p of [...top].reverse()) s.lineTo(p.x, p.y - thickness);
  return s;
}

/** Extrudes a side profile across the car, centred, and maps it to the model frame. */
function extrude(
  shape: Shape,
  width: number,
  bevel: { size: number; thickness: number; segments: number },
  curveSegments: number,
  cg: number,
): BufferGeometry {
  const depth = width - 2 * bevel.thickness;
  const g = new ExtrudeGeometry(shape, {
    depth,
    curveSegments,
    bevelEnabled: bevel.segments > 0,
    bevelSize: bevel.size,
    bevelThickness: bevel.thickness,
    bevelSegments: Math.max(bevel.segments, 1),
  });
  // Shape x (u) to -Z, shape y (v) to +Y, extrusion across the car to +X.
  g.translate(0, -cg, -depth / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

/**
 * Narrows the body toward the nose and the tail (the corners round off in plan), at the shoulders
 * and under the sills, as a factor on x. In profile coordinates.
 */
function bodyTaper(l: Layout, u: number, v: number): number {
  const nose = 0.13 * smoothstep(l.uFront + 0.25, l.uNose + 0.05, u) ** 1.5;
  const tail = 0.07 * smoothstep(l.uRear - 0.35, l.uTail - 0.05, u) ** 1.5;
  const shoulder = 0.045 * smoothstep(0.74, 1.04, v);
  const sill = 0.05 * (1 - smoothstep(0.24, 0.42, v));
  return (1 - nose - tail) * (1 - shoulder) * (1 - sill) * (1 + archFlare(l, u, v));
}

/**
 * The arches' flare, as a share of the half width: a soft lip round each arch opening that fades
 * out about 0.25 m from it, above the sill.
 */
function archFlare(l: Layout, u: number, v: number): number {
  const open = l.archR - BODY_BEVEL.size;
  let flare = 0;
  for (const axle of [l.uFront, l.uRear]) {
    const d = Math.hypot(u - axle, v - l.archV);
    flare = Math.max(flare, 1 - smoothstep(open, open + 0.26, d));
  }
  return ARCH_FLARE * flare * smoothstep(0.26, 0.4, v);
}

/** Narrowing of the glasshouse toward the roof (tumblehome), as a factor on x. */
function tumblehome(v: number): number {
  return 1 - 0.17 * smoothstep(1.0, 1.55, v);
}

/** Applies `factor(u, v)` to every vertex's x (model frame in, model frame out). */
function squeeze(g: BufferGeometry, cg: number, factor: (u: number, v: number) => number): void {
  const p = g.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    p.setX(i, p.getX(i) * factor(-p.getZ(i), p.getY(i) + cg));
  }
  p.needsUpdate = true;
}

/**
 * Narrows an extruded profile by `factor(u, v)` across the car (`squeeze`) and gives it smooth
 * normals: the bevels and the profile's perimeter are welded and smoothed, and the two side caps
 * get the exact normal of the squeezed surface x = ±halfWidth · factor(u, v), so their large
 * triangles shade evenly instead of picking up the bevels' tilt. Returns a new geometry.
 */
function shapeBody(
  g: BufferGeometry,
  cg: number,
  halfWidth: number,
  factor: (u: number, v: number) => number,
): BufferGeometry {
  squeeze(g, cg, factor);
  const p = g.getAttribute('position') as BufferAttribute;
  // ExtrudeGeometry's first group holds the two caps, the second the perimeter and bevels.
  const caps = g.groups.find((group) => group.materialIndex === 0);
  const capStart = caps?.start ?? 0;
  const capEnd = capStart + (caps?.count ?? 0);
  const take = (from: number, to: number): BufferGeometry => {
    const part = new BufferGeometry();
    part.setAttribute(
      'position',
      new BufferAttribute((p.array as Float32Array).slice(3 * from, 3 * to), 3),
    );
    return part;
  };
  const sideParts = [take(0, capStart), take(capEnd, p.count)].filter(
    (part) => part.getAttribute('position').count > 0,
  );
  const sides = mergeGeometries(sideParts, false);
  if (!sides) throw new Error('profile has no sides');
  const welded = mergeVertices(sides, 1e-5);
  welded.computeVertexNormals();
  const lids = take(capStart, capEnd);
  const lp = lids.getAttribute('position') as BufferAttribute;
  const normals = new Float32Array(3 * lp.count);
  const h = 1e-3;
  for (let i = 0; i < lp.count; i++) {
    const s = lp.getX(i) >= 0 ? 1 : -1;
    const u = -lp.getZ(i);
    const v = lp.getY(i) + cg;
    const fu = (factor(u + h, v) - factor(u - h, v)) / (2 * h);
    const fv = (factor(u, v + h) - factor(u, v - h)) / (2 * h);
    // Gradient of s·x - halfWidth·factor(-z, y + cg).
    const nx = s;
    const ny = -halfWidth * fv;
    const nz = halfWidth * fu;
    const len = Math.hypot(nx, ny, nz);
    normals[3 * i] = nx / len;
    normals[3 * i + 1] = ny / len;
    normals[3 * i + 2] = nz / len;
  }
  lids.setAttribute('normal', new BufferAttribute(normals, 3));
  const out = mergeGeometries([welded.toNonIndexed(), lids], false);
  if (!out) throw new Error('profile could not be merged');
  for (const part of [...sideParts, sides, welded, lids, g]) part.dispose();
  return out;
}

/**
 * Removes the triangles that face into the cabin. Bevelling a profile with sharp corners and then
 * narrowing it can fold a few slivers over, and the driver's camera, which sits inside the
 * glasshouse, would see them. A triangle faces in when its normal points toward the car's
 * centreline axis at height `axisY` (model frame). Works in place on a non-indexed geometry and
 * returns it.
 */
function dropInward(g: BufferGeometry, axisY: number): BufferGeometry {
  const p = g.getAttribute('position') as BufferAttribute;
  const n = g.getAttribute('normal') as BufferAttribute | undefined;
  const keep: number[] = [];
  const keptNormals: number[] = [];
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1);
    c.fromBufferAttribute(p, i + 2);
    const face = b.clone().sub(a).cross(c.clone().sub(a));
    const centre = a.clone().add(b).add(c).divideScalar(3);
    const out = new Vector3(centre.x, centre.y - axisY, 0);
    if (face.dot(out) < 0) continue;
    for (let k = 0; k < 3; k++) {
      keep.push(p.getX(i + k), p.getY(i + k), p.getZ(i + k));
      if (n) keptNormals.push(n.getX(i + k), n.getY(i + k), n.getZ(i + k));
    }
  }
  g.setAttribute('position', new BufferAttribute(new Float32Array(keep), 3));
  if (n) g.setAttribute('normal', new BufferAttribute(new Float32Array(keptNormals), 3));
  return g;
}

/** A per-vertex colour attribute from a function of the vertex position (model frame). */
function colourBy(
  g: BufferGeometry,
  colour: (x: number, y: number, z: number) => number,
): BufferGeometry {
  const p = g.getAttribute('position') as BufferAttribute;
  const c = new Float32Array(3 * p.count);
  for (let i = 0; i < p.count; i++) {
    const k = colour(p.getX(i), p.getY(i), p.getZ(i));
    c[3 * i] = k;
    c[3 * i + 1] = k;
    c[3 * i + 2] = k;
  }
  g.setAttribute('color', new BufferAttribute(c, 3));
  return g;
}

/**
 * Merges parts into one geometry with position, normal and (when `withColour`) colour attributes.
 * Parts without colours get white.
 */
function merge(parts: BufferGeometry[], withColour = false): BufferGeometry {
  const ready = parts.map((part) => {
    const g = part.index ? part.toNonIndexed() : part.clone();
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && !(withColour && name === 'color'))
        g.deleteAttribute(name);
    }
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    if (withColour && !g.getAttribute('color')) colourBy(g, () => 1);
    return g;
  });
  const merged = mergeGeometries(ready, false);
  if (!merged) throw new Error('sedan parts could not be merged');
  for (const g of ready) g.dispose();
  for (const g of parts) g.dispose();
  return merged;
}

/** A rounded rectangle in a plane (x across, y up), centred, `r` the corner radius, m. */
function roundedRect(width: number, height: number, r: number): Shape {
  const w = width / 2;
  const h = height / 2;
  const s = new Shape();
  s.moveTo(-w + r, -h);
  s.lineTo(w - r, -h);
  s.quadraticCurveTo(w, -h, w, -h + r);
  s.lineTo(w, h - r);
  s.quadraticCurveTo(w, h, w - r, h);
  s.lineTo(-w + r, h);
  s.quadraticCurveTo(-w, h, -w, h - r);
  s.lineTo(-w, -h + r);
  s.quadraticCurveTo(-w, -h, -w + r, -h);
  return s;
}

/** A part fitted onto the nose or the tail: a rounded rectangle, centred at x and height v. */
interface PanelSpec {
  x: number;
  v: number;
  width: number;
  height: number;
  /** How far it reaches into the body behind its face, m. */
  depth: number;
  /** How far its face stands proud of the body surface, m. */
  proud: number;
  /**
   * An outline (x across, v up, m) in place of the rounded rectangle: a lamp's own shape.
   * `x`, `v`, `width` and `height` are then its bounding box.
   */
  outline?: readonly Vector2[];
}

/** A panel spec from an outline (x, v), its bounding box filled in. */
function outlined(points: readonly Vector2[], depth: number, proud: number): PanelSpec {
  const xs = points.map((p) => p.x);
  const vs = points.map((p) => p.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const v0 = Math.min(...vs);
  const v1 = Math.max(...vs);
  return {
    x: (x0 + x1) / 2,
    v: (v0 + v1) / 2,
    width: x1 - x0,
    height: v1 - v0,
    depth,
    proud,
    outline: points,
  };
}

/**
 * The body's triangles beyond the axles (nose and tail), as a flat list of corner positions (nine
 * numbers per triangle), for fitting the lamps and trim onto the surface.
 */
function noseAndTail(body: BufferGeometry, l: Layout): Float32Array {
  const flat = body.index ? body.toNonIndexed() : body;
  const p = flat.getAttribute('position') as BufferAttribute;
  const kept: number[] = [];
  for (let i = 0; i < p.count; i += 3) {
    let end = false;
    for (let k = 0; k < 3; k++) {
      const u = -p.getZ(i + k);
      if (u > l.uFront + 0.3 || u < l.uRear - 0.3) end = true;
    }
    if (!end) continue;
    for (let k = 0; k < 3; k++) kept.push(p.getX(i + k), p.getY(i + k), p.getZ(i + k));
  }
  if (flat !== body) flat.dispose();
  return new Float32Array(kept);
}

/**
 * The outermost z of the surface `triangles` (nine numbers each) along the line through (x, y)
 * parallel to Z, outward being the sign of `out`; undefined when the line misses them.
 */
function surfaceZ(triangles: Float32Array, x: number, y: number, out: number): number | undefined {
  let best: number | undefined;
  for (let t = 0; t < triangles.length; t += 9) {
    const ax = triangles[t] as number;
    const ay = triangles[t + 1] as number;
    const bx = triangles[t + 3] as number;
    const by = triangles[t + 4] as number;
    const cx = triangles[t + 6] as number;
    const cy = triangles[t + 7] as number;
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-12) continue;
    const w0 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det;
    const w1 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det;
    const w2 = 1 - w0 - w1;
    if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
    const z =
      w0 * (triangles[t + 2] as number) +
      w1 * (triangles[t + 5] as number) +
      w2 * (triangles[t + 8] as number);
    if (best === undefined || out * z > out * best) best = z;
  }
  return best;
}

/**
 * A lamp lens or a trim panel on the nose (`front`, facing -Z) or the tail (`back`, facing +Z),
 * its face following the body's curved surface: each vertex is moved along the car onto `body`
 * (its nose and tail triangles, `noseAndTail`). Model frame.
 */
function conformPanel(
  body: Float32Array,
  l: Layout,
  spec: PanelSpec,
  facing: 'front' | 'back',
  curveSegments: number,
  maxSplits: number,
): BufferGeometry {
  const r = Math.min(spec.width, spec.height) * 0.35;
  const shape = spec.outline
    ? new Shape(spec.outline.map((p) => new Vector2(p.x - spec.x, p.y - spec.v)))
    : roundedRect(spec.width, spec.height, r);
  const extruded = new ExtrudeGeometry(shape, {
    depth: 1,
    curveSegments: Math.max(2, Math.round(curveSegments / 3)),
    bevelEnabled: false,
  });
  // The face's triangles are split into smaller ones, so the face follows a curved nose or tail
  // instead of cutting through it between its corners: more for a larger panel, up to
  // `maxSplits` times.
  const level = Math.min(
    maxSplits,
    Math.max(0, Math.ceil(Math.log2(Math.max(spec.width, spec.height) / 0.12))),
  );
  const g = subdivideCap(extruded, facing === 'back' ? 1 : 0, level);
  extruded.dispose();
  g.translate(spec.x, spec.v - l.cg, 0);
  // Outward along the car: -Z at the nose, +Z at the tail.
  const out = facing === 'front' ? -1 : 1;
  const p = g.getAttribute('position') as BufferAttribute;
  // Only the body triangles behind the panel, on its end of the car.
  const margin = 0.02;
  const near: number[] = [];
  for (let t = 0; t < body.length; t += 9) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < 9; k += 3) {
      minX = Math.min(minX, body[t + k] as number);
      maxX = Math.max(maxX, body[t + k] as number);
      minY = Math.min(minY, body[t + k + 1] as number);
      maxY = Math.max(maxY, body[t + k + 1] as number);
    }
    const x0 = spec.x - spec.width / 2 - margin;
    const x1 = spec.x + spec.width / 2 + margin;
    const y0 = spec.v - l.cg - spec.height / 2 - margin;
    const y1 = spec.v - l.cg + spec.height / 2 + margin;
    if (maxX < x0 || minX > x1 || maxY < y0 || minY > y1) continue;
    if (out * (body[t + 2] as number) < 0) continue;
    for (let k = 0; k < 9; k++) near.push(body[t + k] as number);
  }
  const triangles = new Float32Array(near);
  const fallback = facing === 'front' ? -l.uNose : -l.uTail;
  // Both caps share their outline: one look-up per distinct (x, y).
  const surfaces = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(5)},${p.getY(i).toFixed(5)}`;
    let surface = surfaces.get(key);
    if (surface === undefined) {
      surface = surfaceZ(triangles, p.getX(i), p.getY(i), out) ?? fallback;
      surfaces.set(key, surface);
    }
    // Before fitting, z = 1 is the cap that becomes the face, z = 0 the one buried in the body.
    const face = facing === 'back' ? p.getZ(i) : 1 - p.getZ(i);
    p.setZ(i, surface + out * (face * spec.proud - (1 - face) * spec.depth));
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/**
 * A copy of a panel's extruded geometry (position only, non-indexed) with the triangles of the cap
 * at z = `capZ` split `level` times into four (at their edges' midpoints).
 */
function subdivideCap(g: BufferGeometry, capZ: number, level: number): BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  const p = flat.getAttribute('position') as BufferAttribute;
  const out: number[] = [];
  const split = (a: Vector3, b: Vector3, c: Vector3, n: number): void => {
    if (n === 0) {
      out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      return;
    }
    const ab = a.clone().lerp(b, 0.5);
    const bc = b.clone().lerp(c, 0.5);
    const ca = c.clone().lerp(a, 0.5);
    split(a, ab, ca, n - 1);
    split(ab, b, bc, n - 1);
    split(ca, bc, c, n - 1);
    split(ab, bc, ca, n - 1);
  };
  for (let i = 0; i < p.count; i += 3) {
    const a = new Vector3().fromBufferAttribute(p, i);
    const b = new Vector3().fromBufferAttribute(p, i + 1);
    const c = new Vector3().fromBufferAttribute(p, i + 2);
    const onCap = [a, b, c].every((v) => Math.abs(v.z - capZ) < 1e-6);
    split(a, b, c, onCap ? level : 0);
  }
  if (flat !== g) flat.dispose();
  const result = new BufferGeometry();
  result.setAttribute('position', new BufferAttribute(new Float32Array(out), 3));
  return result;
}

/** Signed area of a polygon (positive when counter-clockwise). */
function signedArea(points: readonly Vector2[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as Vector2;
    const b = points[(i + 1) % points.length] as Vector2;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

/** Moves each vertex of a closed polygon inward by `d` along its corner bisector (miter capped). */
export function insetPolygon(points: readonly Vector2[], d: number): Vector2[] {
  const sign = signedArea(points) > 0 ? 1 : -1;
  const n = points.length;
  return points.map((p, i) => {
    const prev = points[(i - 1 + n) % n] as Vector2;
    const next = points[(i + 1) % n] as Vector2;
    const e1 = p.clone().sub(prev).normalize();
    const e2 = next.clone().sub(p).normalize();
    // Inward normals of the two edges (left of travel for a counter-clockwise polygon).
    const n1 = new Vector2(-e1.y, e1.x).multiplyScalar(sign);
    const n2 = new Vector2(-e2.y, e2.x).multiplyScalar(sign);
    const bisector = n1.clone().add(n2);
    const len = bisector.length();
    if (len < 1e-6) return p.clone();
    bisector.divideScalar(len);
    const cos = Math.max(bisector.dot(n2), 0.5);
    return p.clone().add(bisector.multiplyScalar(d / cos));
  });
}

/** Keeps the part of a closed polygon where `a·x + b·y + c >= 0` (Sutherland-Hodgman). */
export function clipPolygon(
  points: readonly Vector2[],
  a: number,
  b: number,
  c: number,
): Vector2[] {
  const side = (p: Vector2): number => a * p.x + b * p.y + c;
  const out: Vector2[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i] as Vector2;
    const q = points[(i + 1) % points.length] as Vector2;
    const sp = side(p);
    const sq = side(q);
    if (sp >= 0) out.push(p.clone());
    if (sp >= 0 !== sq >= 0) out.push(p.clone().lerp(q, sp / (sp - sq)));
  }
  return out;
}

/**
 * Where the side windows sit (profile coordinates, m): the black B-pillar between the door
 * windows, `bPillarU` from the front axle, and the rear edge of the rear door window, in front of
 * the wide body-coloured rear pillar: `cPillarU` from the rear axle at the height `cPillarV`,
 * leaning forward toward the roof like the hatch, `cPillarLean` m per m of height. The rear door
 * window's lower edge kicks up from `kickU` ahead of the rear axle, rising `kickSlope` m per m
 * toward the back.
 */
const WINDOWS = {
  bPillarU: -1.72,
  bPillarHalf: 0.045,
  cPillarU: 0.02,
  cPillarV: 1.1,
  cPillarLean: 0.3,
  kickU: 0.45,
  kickSlope: 0.25,
  /** How far the window openings sit above the painted belt line, m. */
  sealAbove: 0.025,
} as const;

/** A polygon kept on the side `a·u + b·v + c >= 0` of each line, in turn. */
function clipAll(
  points: readonly Vector2[],
  lines: readonly (readonly [number, number, number])[],
) {
  let out = [...points];
  for (const [a, b, c] of lines) out = clipPolygon(out, a, b, c);
  return out;
}

/** The side windows' openings and the black B-pillar between them, in profile coordinates. */
function sideWindows(l: Layout): { openings: Vector2[][]; pillars: Vector2[][] } {
  const outline = glasshouseProfile(l).getPoints(12);
  if (outline.length > 1 && (outline[0] as Vector2).equals(outline[outline.length - 1] as Vector2))
    outline.pop();
  const w = WINDOWS;
  // The glass area inside the pillars and roof rail, above the belt line (a line from the cowl
  // to the tail, `sealAbove` over the paint) and above the kick of the rear door window.
  const u0 = l.uFront + BELT.cowlU;
  const v0 = beltHeight(l, u0) + w.sealAbove;
  const u1 = l.uRear + BELT.rearU;
  const slope = (beltHeight(l, u1) - beltHeight(l, u0)) / (u0 - u1);
  const uk = l.uRear + w.kickU;
  const vk = v0 + slope * (u0 - uk);
  const area = clipAll(insetPolygon(outline, 0.055), [
    [slope, 1, -v0 - slope * u0],
    [slope + w.kickSlope, 1, -vk - (slope + w.kickSlope) * uk],
  ]);
  const uB = l.uFront + w.bPillarU;
  const uC = l.uRear + w.cPillarU;
  // u >= uC + lean·(v - cPillarV): ahead of the rear pillar's leading edge.
  const cLine = [1, -w.cPillarLean, -uC + w.cPillarLean * w.cPillarV] as const;
  const openings = [
    clipAll(area, [[1, 0, -(uB + w.bPillarHalf)]]),
    clipAll(area, [[-1, 0, uB - w.bPillarHalf], cLine]),
  ].filter((h) => h.length >= 3);
  const pillars = [
    clipAll(area, [
      [-1, 0, uB + w.bPillarHalf],
      [1, 0, -(uB - w.bPillarHalf)],
    ]),
  ].filter((h) => h.length >= 3);
  return { openings, pillars };
}

/**
 * The side windows' openings (front door, rear door) in profile coordinates (u forward from the
 * centre of gravity, v up from the ground), m.
 */
export function sideWindowOpenings(dims: SedanShapeDimensions): Vector2[][] {
  return sideWindows(layout(dims)).openings;
}

/**
 * A flat polygon (profile coordinates) on both sides of the glasshouse, `out` m outside the
 * glass, with `holes`. Model frame, before the tumblehome squeeze.
 */
function sidePanels(
  l: Layout,
  outline: readonly Vector2[],
  holes: readonly Vector2[][],
  glassWidth: number,
  out: number,
  curveSegments: number,
): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    // The left side's shape runs u backwards so that, turned to face -X, u still maps to -Z.
    const flip = (p: Vector2): Vector2 => new Vector2(side * p.x, p.y);
    const shape = new Shape(outline.map(flip));
    shape.holes = holes.map((h) => new Path(h.map(flip)));
    const g = new ShapeGeometry(shape, curveSegments);
    g.rotateY((side * Math.PI) / 2);
    g.translate(side * (glassWidth / 2 + out), -l.cg, 0);
    parts.push(g);
  }
  return merge(parts);
}

/**
 * Painted window frames on both sides of the glasshouse (the side outline with the windows cut
 * out), and the black pillars between the windows just outside them. Model frame, before the
 * tumblehome squeeze.
 */
function windowFrames(
  l: Layout,
  glassWidth: number,
  curveSegments: number,
): { frames: BufferGeometry; pillars: BufferGeometry } {
  const outline = glasshouseProfile(l).getPoints(curveSegments);
  if (outline.length > 1 && (outline[0] as Vector2).equals(outline[outline.length - 1] as Vector2))
    outline.pop();
  const windows = sideWindows(l);
  return {
    frames: sidePanels(l, outline, windows.openings, glassWidth, 0.004, curveSegments),
    pillars: merge(
      windows.pillars.map((p) => sidePanels(l, p, [], glassWidth, 0.007, curveSegments)),
    ),
  };
}

/**
 * The body-coloured rear pillars seen from behind: a band on each side of the hatch glass,
 * following its curve just outside it from the roof down to the tail, so the glass reads
 * narrower than the car, as on a hatch. Model frame, before the tumblehome squeeze.
 */
function hatchSurround(l: Layout, glassWidth: number, curveSegments: number): BufferGeometry {
  const k = glasshouseKeys(l);
  const curve: Vector2[] = [];
  for (let i = 0; i <= curveSegments; i++) {
    curve.push(quadratic(k.roofEnd, k.rearControl, k.rearBase, i / curveSegments));
  }
  // A band 2 cm thick standing just outside the glass (its bevel included), which lies toward -u.
  const s = new Shape();
  s.moveTo((curve[0] as Vector2).x - 0.035, (curve[0] as Vector2).y);
  for (const p of curve.slice(1)) s.lineTo(p.x - 0.035, p.y);
  for (const p of [...curve].reverse()) s.lineTo(p.x - 0.005, p.y);
  const band = 0.17;
  const parts: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const g = extrude(s, band, { size: 0.004, thickness: 0.004, segments: 1 }, 2, l.cg);
    g.translate(side * (glassWidth / 2 + 0.017 - band / 2), 0, 0);
    parts.push(g);
  }
  return merge(parts, true);
}

/**
 * Two low ridges along the hood, from the base of the windscreen toward the inner corners of the
 * head lamps: a hint of the real car's hood creases. Painted. Model frame.
 */
function hoodCreases(l: Layout, curveSegments: number): BufferGeometry[] {
  const n = l.uNose;
  const f = l.uFront;
  // The hood's curve in the lower profile, raised onto the painted surface (the bevel's size).
  const a = new Vector2(n - 0.12, 0.78);
  const c = new Vector2(f - 0.1, 0.87);
  const b = new Vector2(f + BELT.cowlU, BELT.cowlV);
  const top: Vector2[] = [];
  for (let i = 0; i <= curveSegments; i++) {
    const p = quadratic(a, c, b, 0.18 + (0.8 * i) / curveSegments);
    top.push(new Vector2(p.x, p.y + BODY_BEVEL.size + 0.008));
  }
  const s = new Shape();
  s.moveTo((top[0] as Vector2).x, (top[0] as Vector2).y);
  for (const p of top.slice(1)) s.lineTo(p.x, p.y);
  for (const p of [...top].reverse()) s.lineTo(p.x, p.y - 0.03);
  const parts: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const g = extrude(s, 0.05, { size: 0.004, thickness: 0.02, segments: 1 }, 2, l.cg);
    // Closer together toward the nose, like the real creases that run toward the grille.
    const p = g.getAttribute('position') as BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const u = -p.getZ(i);
      const k = Math.min(Math.max((u - b.x) / (a.x - b.x), 0), 1);
      p.setX(i, p.getX(i) + side * (0.42 - 0.08 * k));
    }
    g.computeVertexNormals();
    parts.push(colourBy(g, () => 1));
  }
  return parts;
}

/** Black wheel-well plates inside each arch, so an arch does not show through to the far side. */
function wheelWells(l: Layout, inset: number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const open = l.archR - BODY_BEVEL.size + 0.01;
  for (const axle of [l.uFront, l.uRear]) {
    for (const side of [-1, 1]) {
      const s = new Shape();
      const a = side * axle;
      s.moveTo(a - open, 0.25);
      s.lineTo(a + open, 0.25);
      s.lineTo(a + open, l.archV);
      s.absarc(a, l.archV, open, 0, Math.PI, false);
      s.lineTo(a - open, 0.25);
      const g = new ShapeGeometry(s, 8);
      g.rotateY((side * Math.PI) / 2);
      g.translate(side * inset, -l.cg, 0);
      parts.push(g);
    }
  }
  return merge(parts);
}

/** The tyre section (radius, axial) from the inner bead round the tread to the outer bead. */
function tyreSection(
  dims: SedanShapeDimensions,
  treadPoints: number,
): { points: Vector2[]; band: TreadBand } {
  const R = dims.tireRadius;
  const hw = dims.tireWidth / 2;
  const rim = RIM_RADIUS;
  const inner = [
    new Vector2(rim + 0.004, -hw + 0.012),
    new Vector2(rim + 0.03, -hw + 0.002),
    new Vector2(R - 0.06, -hw - 0.004),
    new Vector2(R - 0.024, -hw + 0.006),
    new Vector2(R - 0.007, -hw + 0.022),
  ];
  const tread: Vector2[] = [];
  for (let i = 0; i < treadPoints; i++) {
    tread.push(new Vector2(R, -hw + 0.035 + ((2 * hw - 0.07) * i) / (treadPoints - 1)));
  }
  const outer = inner.map((p) => new Vector2(p.x, -p.y)).reverse();
  const points = [...inner, ...tread, ...outer];
  const last = points.length - 1;
  return {
    points,
    band: { v0: inner.length / last, v1: (inner.length + treadPoints - 1) / last },
  };
}

/** Rim radius (17 inch wheel), m. */
export const RIM_RADIUS = 0.216;

/**
 * The rim with its face toward +Y (lathe frame: axle along Y, radius in XZ), with per-vertex
 * colours: polished face and spokes, darker barrel, dark brake disc.
 */
function rimLathe(dims: SedanShapeDimensions, segments: number): BufferGeometry {
  const hw = dims.tireWidth / 2;
  const face = hw - 0.018;
  const lathe = (points: Vector2[], shade: number): BufferGeometry =>
    colourBy(new LatheGeometry(points, segments), () => shade);
  const lip = lathe(
    [
      new Vector2(RIM_RADIUS + 0.004, face - 0.012),
      new Vector2(RIM_RADIUS, face + 0.004),
      new Vector2(RIM_RADIUS - 0.018, face + 0.004),
      new Vector2(RIM_RADIUS - 0.022, face - 0.008),
    ],
    1,
  );
  const barrel = lathe(
    [new Vector2(RIM_RADIUS - 0.022, face - 0.008), new Vector2(RIM_RADIUS - 0.022, -hw + 0.02)],
    0.45,
  );
  const disc = lathe([new Vector2(0.19, -0.03), new Vector2(0.03, -0.03)], 0.2);
  const hub = lathe(
    [
      new Vector2(0.07, face - 0.05),
      new Vector2(0.07, face - 0.012),
      new Vector2(0.045, face - 0.004),
      new Vector2(0.0001, face - 0.004),
    ],
    0.85,
  );
  const spokes: BufferGeometry[] = [];
  const count = 5;
  const inner = 0.06;
  const outer = RIM_RADIUS - 0.016;
  for (let k = 0; k < count; k++) {
    for (const side of [-1, 1]) {
      // A double spoke: two narrow bars a little apart, each dished (hub end further in).
      const bar = new BoxGeometry(0.022, 0.024, outer - inner);
      bar.translate(0, 0, (outer + inner) / 2);
      bar.rotateX(-0.12);
      bar.translate(side * 0.018, face - 0.018, 0);
      bar.rotateY((2 * Math.PI * k) / count + side * 0.06);
      spokes.push(colourBy(bar, () => 1));
    }
  }
  return merge([lip, barrel, disc, hub, ...spokes], true);
}

/**
 * The door gaps: thin dark lines on both body sides (the front door's front edge behind the front
 * arch, the B-pillar line between the doors, the rear door's rear edge coming down from its window's
 * rear corner and round the rear arch). Each line follows the
 * painted surface, `sideX(side, u, v)`, just proud of it. Model frame.
 */
function doorGaps(
  l: Layout,
  sideX: (side: number, u: number, v: number) => number,
): BufferGeometry {
  const halfWidth = 0.0035;
  const sill = 0.31;
  const below = (u: number): number => beltHeight(l, u) - 0.012;
  const vertical = (u: number, v0: number, v1: number): Vector2[] => {
    const out: Vector2[] = [];
    for (let i = 0; i <= 8; i++) out.push(new Vector2(u, v1 + ((v0 - v1) * i) / 8));
    return out;
  };
  const archGap = l.archR - BODY_BEVEL.size + 0.05;
  const uFrontDoor = l.uFront - archGap - 0.04;
  const uB = l.uFront + WINDOWS.bPillarU;
  const uC = l.uRear + WINDOWS.cPillarU;
  // The rear door's rear edge: down from the pillar to the arch, round it, down to the sill.
  const start = Math.acos(Math.min((uC - l.uRear) / archGap, 1));
  const vArch = l.archV + archGap * Math.sin(start);
  const rear = vertical(uC, vArch, below(uC));
  const end = (25 * Math.PI) / 180;
  for (let i = 1; i <= 8; i++) {
    const a = start + ((end - start) * i) / 8;
    rear.push(new Vector2(l.uRear + archGap * Math.cos(a), l.archV + archGap * Math.sin(a)));
  }
  const last = rear[rear.length - 1] as Vector2;
  rear.push(new Vector2(last.x, sill));
  const lines = [
    vertical(uFrontDoor, sill, below(uFrontDoor)),
    vertical(uB, sill, below(uB)),
    rear,
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  for (const side of [-1, 1]) {
    const point = (p: Vector2): number[] => [
      sideX(side, p.x, p.y) + side * 0.002,
      p.y - l.cg,
      -p.x,
    ];
    for (const line of lines) {
      for (let i = 0; i + 1 < line.length; i++) {
        const p = line[i] as Vector2;
        const q = line[i + 1] as Vector2;
        const d = q.clone().sub(p).normalize();
        // Left of the direction of travel, in (u, v).
        const n = new Vector2(-d.y, d.x).multiplyScalar(halfWidth);
        const a = point(p.clone().sub(n));
        const b = point(q.clone().sub(n));
        const c = point(q.clone().add(n));
        const e = point(p.clone().add(n));
        // Counter-clockwise seen from outside: (u, v) keeps its handedness on the right side.
        const tris = side > 0 ? [a, b, c, a, c, e] : [a, c, b, a, e, c];
        for (const t of tris) {
          positions.push(...t);
          normals.push(side, 0, 0);
        }
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  return g;
}

/**
 * Builds the car's geometries at `detail`. Model frame; the wheel geometries are centred on the
 * axle (the wheel rig places them).
 */
export function buildSedanGeometries(
  dims: SedanShapeDimensions,
  detail: SedanDetail,
): SedanGeometries {
  const seg = SEGMENTS[detail];
  const l = layout(dims);
  const cg = l.cg;

  // Lower body: paint with black arch liners, sills and valances.
  let body = extrude(
    lowerProfile(l),
    SEDAN_BODY.width,
    { ...BODY_BEVEL, segments: seg.bevel },
    seg.curve,
    cg,
  );
  body = shapeBody(body, cg, SEDAN_BODY.width / 2, (u, v) => bodyTaper(l, u, v));
  const archOpen = l.archR - BODY_BEVEL.size;
  colourBy(body, (_x, y, z) => {
    const u = -z;
    const v = y + cg;
    for (const axle of [l.uFront, l.uRear]) {
      if (Math.hypot(u - axle, v - l.archV) < archOpen + 0.035 && v < l.archV + archOpen + 0.04)
        return 0.06;
    }
    if (v < 0.3) return 0.08;
    const overhang = u > l.uFront + l.archR + 0.05 || u < l.uRear - l.archR - 0.05;
    if (overhang && v < 0.37) return 0.08;
    return 1;
  });

  // Glasshouse (glass) and the roof skin over it (paint).
  let glass = extrude(
    glasshouseProfile(l),
    GLASS_WIDTH,
    { size: 0.015, thickness: 0.03, segments: seg.bevel },
    seg.curve,
    cg,
  );
  glass = dropInward(
    shapeBody(glass, cg, GLASS_WIDTH / 2, (_u, v) => tumblehome(v)),
    0.6 - cg,
  );
  let roof = extrude(
    roofProfile(l, seg.curve * 2, 0.012, 0.045),
    ROOF_WIDTH,
    { size: 0.008, thickness: 0.03, segments: seg.bevel },
    seg.curve,
    cg,
  );
  roof = shapeBody(roof, cg, ROOF_WIDTH / 2, (_u, v) => tumblehome(v));
  const { frames, pillars } = windowFrames(l, GLASS_WIDTH, seg.curve);
  for (const g of [frames, pillars]) {
    squeeze(g, cg, (_u, v) => tumblehome(v));
    dropInward(g, 0.6 - cg);
  }
  const k = glasshouseKeys(l);
  const rearPillars = hatchSurround(l, GLASS_WIDTH, seg.curve);
  squeeze(rearPillars, cg, (_u, v) => tumblehome(v));

  // A small spoiler over the hatch glass at the roof's rear edge, its high-mounted stop lamp
  // under it.
  const spoilerShape = new Shape();
  const e = k.roofEnd;
  spoilerShape.moveTo(e.x + 0.14, e.y + 0.03);
  spoilerShape.lineTo(e.x - 0.11, e.y + 0.012);
  spoilerShape.lineTo(e.x - 0.125, e.y - 0.015);
  spoilerShape.quadraticCurveTo(e.x - 0.02, e.y - 0.02, e.x + 0.14, e.y + 0.005);
  const spoiler = shapeBody(
    extrude(
      spoilerShape,
      1.26,
      { size: 0.008, thickness: 0.02, segments: seg.bevel },
      seg.curve,
      cg,
    ),
    cg,
    0.63,
    () => 1,
  );

  // Lamps and black trim, fitted to the nose and tail surfaces.
  const target = noseAndTail(body, l);
  const fit = (spec: PanelSpec, facing: 'front' | 'back'): BufferGeometry =>
    conformPanel(target, l, spec, facing, seg.curve, seg.panelSplits);
  const lights: BufferGeometry[] = [];
  const tails: BufferGeometry[] = [];
  const trims: BufferGeometry[] = [wheelWells(l, 0.6), pillars];
  const mirrors: BufferGeometry[] = [];
  const handles: BufferGeometry[] = [];
  /** The painted body side's x at (u, v) on side `side`, m. */
  const sideX = (side: number, u: number, v: number): number =>
    (side * SEDAN_BODY.width * bodyTaper(l, u, v)) / 2;
  for (const side of [-1, 1]) {
    const at = (x: number, v: number): Vector2 => new Vector2(side * x, v);
    // Swept-back, wedge-shaped head lamps: tall at the outer corner, pointed toward the grille,
    // their top edge under the hood's leading edge, in a black bezel that outlines the wedge.
    const headLamp = [
      at(0.28, 0.725),
      at(0.66, 0.66),
      at(0.79, 0.685),
      at(0.8, 0.805),
      at(0.62, 0.8),
      at(0.32, 0.775),
    ];
    lights.push(fit(outlined(headLamp, 0.05, 0.007), 'front'));
    trims.push(fit(outlined(insetPolygon(headLamp, -0.018), 0.05, 0.003), 'front'));
    // Tail lamps on the rear corners, under the hatch glass, wrapping toward the sides.
    tails.push(
      fit(
        outlined(
          [at(0.44, 0.87), at(0.79, 0.78), at(0.81, 1.0), at(0.6, 1.035), at(0.45, 0.98)],
          0.05,
          0.006,
        ),
        'back',
      ),
    );
    // Fog lamp recesses at the corners of the front bumper.
    trims.push(
      fit(
        { x: side * 0.64, v: 0.43, width: 0.17, height: 0.075, depth: 0.05, proud: 0.005 },
        'front',
      ),
    );
    // Door mirrors on the doors, at the front corner of the front window: a body-coloured housing
    // on a black stalk with a dark glass toward the back (dark vertex colours on the paint).
    const mu = k.base.x - 0.22;
    const mv = beltHeight(l, mu) + 0.06;
    const housing = new SphereGeometry(1, seg.mirror, Math.round((seg.mirror * 2) / 3)).scale(
      0.105,
      0.066,
      0.05,
    );
    housing.translate(side * 0.92, mv - cg, -mu);
    mirrors.push(colourBy(housing, () => 1));
    const face = new CircleGeometry(1, seg.mirror).scale(0.075, 0.048, 1);
    face.translate(side * 0.925, mv - cg, -mu + 0.048);
    mirrors.push(colourBy(face, () => 0.12));
    const stalk = new BoxGeometry(0.12, 0.04, 0.07);
    stalk.translate(side * 0.82, mv - 0.03 - cg, -mu - 0.01);
    mirrors.push(colourBy(stalk, () => 0.06));
    // Door handles, body-coloured, just under the belt line near each door's rear edge.
    for (const hu of [l.uFront + WINDOWS.bPillarU + 0.17, l.uRear + 0.36]) {
      const hv = beltHeight(l, hu) - 0.085;
      const handle = new BoxGeometry(0.03, 0.032, 0.16);
      handle.translate(sideX(side, hu, hv) + side * 0.006, hv - cg, -hu);
      handles.push(colourBy(handle, () => 1));
    }
  }
  // The high-mounted stop lamp under the spoiler.
  const stop = new BoxGeometry(0.3, 0.018, 0.02);
  stop.translate(0, e.y - 0.012 - cg, -(e.x - 0.115));
  trims.push(
    // A thin upper grille between the head lamps, the wide lower grille in the bumper, and the
    // black lower valance at the rear.
    fit({ x: 0, v: 0.762, width: 0.5, height: 0.035, depth: 0.05, proud: 0.004 }, 'front'),
    fit(
      outlined(
        [
          new Vector2(-0.46, 0.35),
          new Vector2(0.46, 0.35),
          new Vector2(0.38, 0.57),
          new Vector2(-0.38, 0.57),
        ],
        0.05,
        0.01,
      ),
      'front',
    ),
    fit({ x: 0, v: 0.35, width: 1.3, height: 0.09, depth: 0.05, proud: 0.01 }, 'back'),
    // The licence plate's recess in the hatch panel (blank: no lettering anywhere).
    fit({ x: 0, v: 0.7, width: 0.56, height: 0.18, depth: 0.05, proud: 0.002 }, 'back'),
    doorGaps(l, (side, u, v) => sideX(side, u, v)),
  );
  const paint = merge(
    [body, roof, frames, rearPillars, spoiler, ...hoodCreases(l, seg.curve), ...handles],
    true,
  );

  // Snow: a layer on the roof and a drift at the base of the windscreen.
  let roofSnow = extrude(
    roofProfile(l, seg.curve * 2, 0.04, 0.035),
    ROOF_SNOW_WIDTH,
    { size: 0.015, thickness: 0.06, segments: seg.bevel },
    seg.curve,
    cg,
  );
  roofSnow = shapeBody(roofSnow, cg, ROOF_SNOW_WIDTH / 2, (_u, v) => tumblehome(v));
  const drift = (u0: number, u1: number, v: number, width: number): BufferGeometry => {
    const s = new Shape();
    s.moveTo(u0, v - 0.02);
    s.lineTo(u1, v - 0.02);
    s.quadraticCurveTo((u0 + u1) / 2, v + 0.07, u0, v - 0.02);
    return shapeBody(
      extrude(s, width, { size: 0.01, thickness: 0.04, segments: seg.bevel }, seg.curve, cg),
      cg,
      width / 2,
      () => 1,
    );
  };
  // The drift lies on the cowl ahead of the glass: from inside, where the glass is not drawn, it
  // would show as a white band.
  const snow = merge([roofSnow, drift(k.base.x + 0.15, k.base.x + 0.01, k.base.y - 0.012, 1.3)]);

  // Wheels.
  const section = tyreSection(dims, detail === 'full' ? 7 : 4);
  const tire = new LatheGeometry(section.points, seg.tyre).rotateZ(-Math.PI / 2);
  const rimRight = rimLathe(dims, seg.rim).rotateZ(-Math.PI / 2);
  const rimLeft = rimRight.clone().rotateY(Math.PI);

  return {
    paint,
    mirrors: merge(mirrors, true),
    glass,
    trim: merge(trims),
    headlight: merge(lights),
    taillight: merge(tails),
    stoplight: stop,
    snow,
    tire,
    rimRight,
    rimLeft,
    treadBand: section.band,
  };
}

/** Triangles in a geometry (indexed or not). */
export function triangleCount(g: BufferGeometry): number {
  return (g.index ? g.index.count : (g.getAttribute('position') as BufferAttribute).count) / 3;
}
