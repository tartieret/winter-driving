/**
 * The meshes of the generic sedan (W11: no brand, no model file; #108): a smooth body, glasshouse,
 * roof, trim, lamps, tyres and rims, built in code from a few side profiles and lathe profiles.
 * One geometry per material, so the whole car draws in a handful of calls.
 *
 * Body. The lower body is the side profile (wheel arches, rounded nose and tail, hood and trunk
 * lid) extruded across the car with a bevel that rounds every edge, then narrowed toward the nose
 * and tail (plan taper), at the shoulders and at the sills. The glasshouse is a second extruded
 * profile with tumblehome (narrower at the roof), the roof a painted skin over its top. Arch liners
 * and the lower valances are black through per-vertex colours on the paint.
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
  BufferGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  Path,
  Shape,
  ShapeGeometry,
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
  low: { curve: 5, bevel: 1, tyre: 24, rim: 18 },
  full: { curve: 12, bevel: 3, tyre: 48, rim: 36 },
} as const;

/** Overall body sizes, m. */
export const SEDAN_BODY = {
  /** Width over the body sides (mirrors excluded). */
  width: 1.8,
  /** Front overhang (front axle to nose) and rear overhang (rear axle to tail). */
  frontOverhang: 0.95,
  rearOverhang: 1.07,
  /** Roof height above the ground at rest. */
  roofHeight: 1.45,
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
const GLASS_WIDTH = 1.48;
const ROOF_WIDTH = 1.52;
const ROOF_SNOW_WIDTH = 1.26;
/** Clearance between the tyre and its wheel arch, m. */
const ARCH_CLEARANCE = 0.09;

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
  s.moveTo(t + 0.22, 0.32);
  s.lineTo(r - a, sill);
  s.lineTo(r - a, c);
  s.absarc(r, c, a, Math.PI, 0, true);
  s.lineTo(r + a, sill);
  s.lineTo(f - a, sill);
  s.lineTo(f - a, c);
  s.absarc(f, c, a, Math.PI, 0, true);
  s.lineTo(f + a, sill);
  s.lineTo(n - 0.25, sill + 0.01);
  // Front bumper, rounding up into the nose.
  s.quadraticCurveTo(n, sill + 0.02, n, 0.48);
  s.quadraticCurveTo(n, 0.64, n - 0.13, 0.7);
  // Hood, rising gently to the cowl at the base of the windscreen.
  s.quadraticCurveTo(f - 0.15, 0.83, f - 0.74, 0.86);
  // Belt line under the glasshouse, then the trunk lid and the rounded tail.
  s.lineTo(r - 0.12, 0.89);
  s.quadraticCurveTo(t + 0.45, 0.93, t + 0.12, 0.91);
  s.quadraticCurveTo(t - 0.02, 0.89, t, 0.74);
  s.lineTo(t, 0.48);
  s.quadraticCurveTo(t, 0.32, t + 0.22, 0.32);
  return s;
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
  return {
    base: new Vector2(f - 0.72, 0.9),
    screenControl: new Vector2(f - 1.2, 1.25),
    screenTop: new Vector2(f - 1.58, 1.41),
    roofControl: new Vector2((f - 1.58 + r + 0.42) / 2, 1.475),
    roofEnd: new Vector2(r + 0.42, 1.41),
    rearControl: new Vector2(r - 0.02, 1.3),
    rearBase: new Vector2(r - 0.2, 0.95),
  };
}

function glasshouseProfile(l: Layout): Shape {
  const k = glasshouseKeys(l);
  const s = new Shape();
  s.moveTo(k.base.x, k.base.y);
  s.quadraticCurveTo(k.screenControl.x, k.screenControl.y, k.screenTop.x, k.screenTop.y);
  s.quadraticCurveTo(k.roofControl.x, k.roofControl.y, k.roofEnd.x, k.roofEnd.y);
  s.quadraticCurveTo(k.rearControl.x, k.rearControl.y, k.rearBase.x, k.rearBase.y);
  s.lineTo(k.rearBase.x, 0.86);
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
  const nose = 0.1 * smoothstep(l.uFront + 0.3, l.uNose + 0.05, u) ** 1.5;
  const tail = 0.08 * smoothstep(l.uRear - 0.4, l.uTail - 0.05, u) ** 1.5;
  const shoulder = 0.045 * smoothstep(0.72, 0.98, v);
  const sill = 0.05 * (1 - smoothstep(0.24, 0.42, v));
  return (1 - nose - tail) * (1 - shoulder) * (1 - sill);
}

/** Narrowing of the glasshouse toward the roof (tumblehome), as a factor on x. */
function tumblehome(v: number): number {
  return 1 - 0.2 * smoothstep(0.92, 1.46, v);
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
): BufferGeometry {
  const r = Math.min(spec.width, spec.height) * 0.35;
  const g = new ExtrudeGeometry(roundedRect(spec.width, spec.height, r), {
    depth: 1,
    curveSegments: Math.max(2, Math.round(curveSegments / 3)),
    bevelEnabled: false,
  });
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
 * Painted window frames on both sides of the glasshouse: the side outline with the front and rear
 * side windows cut out and a B-pillar between them, lying just outside the glass. Model frame,
 * before the tumblehome squeeze.
 */
function windowFrames(l: Layout, glassWidth: number, curveSegments: number): BufferGeometry {
  const outline = glasshouseProfile(l).getPoints(curveSegments);
  if (outline.length > 1 && (outline[0] as Vector2).equals(outline[outline.length - 1] as Vector2))
    outline.pop();
  const k = glasshouseKeys(l);
  const opening = clipPolygon(insetPolygon(outline, 0.055), 0, 1, -0.985);
  const pillar = k.base.x - 0.47 * (k.base.x - k.rearBase.x);
  const halfPillar = 0.045;
  const holes = [
    clipPolygon(opening, 1, 0, -(pillar + halfPillar)),
    clipPolygon(opening, -1, 0, pillar - halfPillar),
  ].filter((h) => h.length >= 3);
  const parts: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    // The left side's shape runs u backwards so that, turned to face -X, u still maps to -Z.
    const flip = (p: Vector2): Vector2 => new Vector2(side * p.x, p.y);
    const shape = new Shape(outline.map(flip));
    shape.holes = holes.map((h) => new Path(h.map(flip)));
    const g = new ShapeGeometry(shape, curveSegments);
    g.rotateY((side * Math.PI) / 2);
    g.translate(side * (glassWidth / 2 + 0.004), -l.cg, 0);
    parts.push(g);
  }
  return merge(parts);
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
  const frames = windowFrames(l, GLASS_WIDTH, seg.curve);
  squeeze(frames, cg, (_u, v) => tumblehome(v));
  dropInward(frames, 0.6 - cg);

  // Lamps and black trim, fitted to the nose and tail surfaces.
  const target = noseAndTail(body, l);
  const fit = (spec: PanelSpec, facing: 'front' | 'back'): BufferGeometry =>
    conformPanel(target, l, spec, facing, seg.curve);
  const lights: BufferGeometry[] = [];
  const tails: BufferGeometry[] = [];
  const trims: BufferGeometry[] = [wheelWells(l, 0.6)];
  const mirrors: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    lights.push(
      fit(
        { x: side * 0.57, v: 0.655, width: 0.32, height: 0.1, depth: 0.05, proud: 0.006 },
        'front',
      ),
    );
    tails.push(
      fit(
        { x: side * 0.58, v: 0.775, width: 0.32, height: 0.09, depth: 0.05, proud: 0.006 },
        'back',
      ),
    );
    // Door mirrors at the base of the A-pillars: a body-coloured housing on a black stalk (a
    // dark vertex colour on the paint, like the arch liners).
    const mirror = new BoxGeometry(0.13, 0.085, 0.08);
    mirror.translate(side * 0.88, 1.03 - cg, -(l.uFront - 0.92));
    mirrors.push(colourBy(mirror, () => 1));
    const stalk = new BoxGeometry(0.12, 0.035, 0.05);
    stalk.translate(side * 0.78, 1.0 - cg, -(l.uFront - 0.92));
    mirrors.push(colourBy(stalk, () => 0.06));
  }
  // A light bar between the tail lamps.
  tails.push(fit({ x: 0, v: 0.8, width: 0.84, height: 0.022, depth: 0.04, proud: 0.004 }, 'back'));
  trims.push(
    // Grille between the headlights, lower intake, rear diffuser.
    fit({ x: 0, v: 0.565, width: 0.74, height: 0.13, depth: 0.05, proud: 0.005 }, 'front'),
    fit({ x: 0, v: 0.36, width: 1.1, height: 0.1, depth: 0.05, proud: 0.006 }, 'front'),
    fit({ x: 0, v: 0.35, width: 1.3, height: 0.09, depth: 0.05, proud: 0.006 }, 'back'),
  );
  const paint = merge([body, roof, frames], true);

  // Snow: a layer on the roof, and a drift at the base of the windscreen and on the trunk lid.
  let roofSnow = extrude(
    roofProfile(l, seg.curve * 2, 0.04, 0.035),
    ROOF_SNOW_WIDTH,
    { size: 0.015, thickness: 0.06, segments: seg.bevel },
    seg.curve,
    cg,
  );
  roofSnow = shapeBody(roofSnow, cg, ROOF_SNOW_WIDTH / 2, (_u, v) => tumblehome(v));
  const k = glasshouseKeys(l);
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
  const snow = merge([
    roofSnow,
    drift(k.base.x - 0.02, k.base.x - 0.3, 0.9, 1.4),
    drift(k.rearBase.x + 0.05, l.uTail + 0.3, 0.92, 1.2),
  ]);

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
