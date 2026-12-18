/**
 * Distant mountains (#108): a ring of snow-capped ranges around the horizon, so the view beyond
 * the fog is not an empty white. Scenery only: no collider, no shadow, nothing the physics sees.
 *
 * The ranges are three ridgelines, each a low-poly height field on a ring of polar cells (kilometres
 * out), flat-shaded like the trees: snow on the high, gentle faces, dark rock and forest on the
 * steep and low ones. They are drawn like the sky dome: centred on the camera (rotation only), so
 * they sit "at infinity" on every preset and never come closer than any draw distance, and on the
 * far side of the depth range, just in front of the sky, so the terrain, the trees and the car
 * always cover them. The fog cannot reach them (they are beyond the far plane), so the shader
 * applies its own aerial perspective: the farther and the lower, the paler and bluer, down to
 * exactly the fog's colour at their foot, where they meet the fogged terrain.
 *
 * One mesh, one draw call. The triangles of a ridgeline are emitted from its outer ring to its
 * inner one, and the ridgelines from the farthest to the nearest, so a nearer face always draws
 * after (over) the faces it hides; the depth they write is constant and only keeps the sky out.
 *
 * Geometry generation is pure and seeded (no Math.random), so it runs in Vitest and gives the same
 * mountains on every load. Look-and-feel values: docs/owner-review.md.
 */
import {
  BufferAttribute,
  DoubleSide,
  BufferGeometry,
  Color,
  Mesh,
  ShaderMaterial,
  Vector3,
  type ColorRepresentation,
  type Vector3Like,
} from 'three';
import { seededRandom } from './materials/noise';
import { timed } from './materials/textures';

/** One ridgeline: a ring of polar cells at `innerRadius..outerRadius` from the viewer, m. */
export interface MountainRange {
  seed: number;
  innerRadius: number;
  outerRadius: number;
  /** Height of the tallest peaks above the ranges' foot, m. */
  peakHeight: number;
  /** Number of peaks around the ring. */
  peaks: number;
}

/** The ranges, farthest first (look and feel: docs/owner-review.md). */
export const MOUNTAIN_RANGES: readonly MountainRange[] = [
  { seed: 0x6d6f7531, innerRadius: 17000, outerRadius: 24000, peakHeight: 2700, peaks: 44 },
  { seed: 0x6d6f7532, innerRadius: 11000, outerRadius: 16000, peakHeight: 2000, peaks: 40 },
  { seed: 0x6d6f7533, innerRadius: 6500, outerRadius: 10000, peakHeight: 1300, peaks: 36 },
];

/** How far below the viewer the ranges' foot lies, m: their base sits under the horizon. */
export const MOUNTAIN_FOOT_DEPTH = 350;

/** Cells around the ring and across it, per range. */
export const MOUNTAIN_CELLS = { around: 480, across: 12 } as const;

/** Mountain colours, sRGB hex (look and feel: docs/owner-review.md). */
export const MOUNTAIN_COLOURS = {
  snow: 0xf2f5f9,
  rock: 0x3d424a,
  forest: 0x1f3326,
} as const;

/**
 * Aerial perspective: the distance over which the air's haze takes about two thirds of a face's
 * own colour, m, the height above the foot under which faces fade fully into the fog, m, and the
 * colour of the haze (sRGB hex: bluer than the fog, as distant ranges look).
 */
export const MOUNTAIN_HAZE = { distance: 30000, footHeight: 360, colour: 0xaec3da } as const;

/**
 * Depth the mountains are drawn at, as a share of the far plane's (NDC, 1 is the far plane): just
 * in front of the sky, behind everything else in view.
 */
const DEPTH = 0.999998;

/** The colours of one face. */
type Surface = 'snow' | 'rock' | 'forest';

/** Mountain triangles in plain arrays, flat-shaded (three vertices per triangle). */
export interface MountainGeometryData {
  /** Vertex positions, viewer-centred, m. */
  positions: Float32Array;
  /** One normal per vertex (the face's), unit. */
  normals: Float32Array;
  /** Linear RGB albedo per vertex (the face's). */
  albedo: Float32Array;
  /** Number of triangles. */
  triangles: number;
}

/** Smooth step from 0 at `a` to 1 at `b`. */
function smooth(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * The height field of one range, m above the foot, at azimuth `theta` (rad) and radius `r` (m):
 * the highest of its peaks (cones with a curved profile), joined by a lower ridge, tapering to the
 * foot at both edges of the ring. Seeded: the same range always gives the same field.
 */
export function rangeHeightField(range: MountainRange): (theta: number, r: number) => number {
  const random = seededRandom(range.seed);
  const width = range.outerRadius - range.innerRadius;
  const midRadius = (range.innerRadius + range.outerRadius) / 2;
  const peaks = Array.from({ length: range.peaks }, (_, k) => {
    const height = range.peakHeight * (0.45 + 0.55 * random());
    return {
      theta: ((k + 0.2 + 0.6 * random()) / range.peaks) * 2 * Math.PI,
      r: range.innerRadius + width * (0.3 + 0.4 * random()),
      height,
      // Steep flanks under a sharp summit (the profile below is concave).
      spread: height * (1.1 + 0.8 * random()),
    };
  });
  // Foothills between the peaks: a few sine waves around the ring, about a sixth of their height.
  const ridgeWaves = Array.from({ length: 3 }, (_, k) => ({
    frequency: 3 + k * 4 + Math.floor(random() * 3),
    phase: random() * 2 * Math.PI,
  }));
  return (theta, r) => {
    let height = 0;
    for (const peak of peaks) {
      let dTheta = Math.abs(theta - peak.theta) % (2 * Math.PI);
      if (dTheta > Math.PI) dTheta = 2 * Math.PI - dTheta;
      const along = dTheta * midRadius;
      const across = r - peak.r;
      const distance = Math.sqrt(along * along + across * across);
      const t = 1 - distance / peak.spread;
      if (t > 0) height = Math.max(height, peak.height * t ** 1.8);
    }
    let ridge = 0;
    for (const wave of ridgeWaves) ridge += Math.sin(wave.frequency * theta + wave.phase);
    height = Math.max(height, range.peakHeight * (0.16 + 0.05 * ridge));
    // Down to the foot at the ring's edges, so no edge stands as a cliff.
    const edge = Math.min(r - range.innerRadius, range.outerRadius - r) / width;
    return height * smooth(0, 0.28, edge);
  };
}

/** The surface of a face from its height above the foot, its range's peak height and its slope. */
export function faceSurface(height: number, peakHeight: number, normalY: number): Surface {
  const share = height / peakHeight;
  // Snow lies above the snow line on faces gentle enough to hold it; cliffs show rock.
  if (share > 0.45 && normalY > 0.62) return 'snow';
  if (share > 0.7 && normalY > 0.45) return 'snow';
  return share < 0.38 ? 'forest' : 'rock';
}

/**
 * Builds the triangles of `ranges` (farthest first in the array, and so in the output), each a
 * polar grid of `cells` with a little seeded jitter in its heights, flat-shaded. Pure.
 */
export function buildMountainGeometry(
  ranges: readonly MountainRange[] = MOUNTAIN_RANGES,
  cells: { around: number; across: number } = MOUNTAIN_CELLS,
): MountainGeometryData {
  const triangles = ranges.length * cells.around * cells.across * 2;
  const positions = new Float32Array(triangles * 9);
  const normals = new Float32Array(triangles * 9);
  const albedo = new Float32Array(triangles * 9);
  const colours: Record<Surface, Color> = {
    snow: new Color(MOUNTAIN_COLOURS.snow),
    rock: new Color(MOUNTAIN_COLOURS.rock),
    forest: new Color(MOUNTAIN_COLOURS.forest),
  };
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const d = new Vector3();
  const n = new Vector3();
  const edge = new Vector3();
  let t = 0;
  for (const range of ranges) {
    const field = rangeHeightField(range);
    const jitter = seededRandom(range.seed ^ 0x5f3759df);
    // Vertex grid: (across + 1) rings of `around` points (the ring wraps).
    const ringPoints = cells.around;
    const grid = new Float32Array((cells.across + 1) * ringPoints * 3);
    for (let i = 0; i <= cells.across; i++) {
      const r = range.innerRadius + ((range.outerRadius - range.innerRadius) * i) / cells.across;
      for (let j = 0; j < ringPoints; j++) {
        const theta = (j / ringPoints) * 2 * Math.PI;
        const h = field(theta, r);
        // Up to 3 % of the peak height either way, more on the high ground: a rugged look.
        const rough =
          (jitter() - 0.5) * 0.06 * range.peakHeight * smooth(0, 0.5, h / range.peakHeight);
        const k = (i * ringPoints + j) * 3;
        grid[k] = r * Math.cos(theta);
        grid[k + 1] = Math.max(h + rough, 0) - MOUNTAIN_FOOT_DEPTH;
        grid[k + 2] = r * Math.sin(theta);
      }
    }
    const point = (target: Vector3, i: number, j: number): Vector3 => {
      const k = (i * ringPoints + (j % ringPoints)) * 3;
      return target.set(grid[k] as number, grid[k + 1] as number, grid[k + 2] as number);
    };
    const emit = (p: Vector3, q: Vector3, s: Vector3): void => {
      // Counter-clockwise seen from the viewer's side (the normal points up and inward).
      n.subVectors(q, p).cross(edge.subVectors(s, p)).normalize();
      if (n.y < 0) n.negate();
      const height = (p.y + q.y + s.y) / 3 + MOUNTAIN_FOOT_DEPTH;
      const colour = colours[faceSurface(height, range.peakHeight, n.y)];
      for (const v of [p, q, s]) {
        const k = t * 3;
        positions[k] = v.x;
        positions[k + 1] = v.y;
        positions[k + 2] = v.z;
        normals[k] = n.x;
        normals[k + 1] = n.y;
        normals[k + 2] = n.z;
        albedo[k] = colour.r;
        albedo[k + 1] = colour.g;
        albedo[k + 2] = colour.b;
        t += 1;
      }
    };
    // Outer cells first: a nearer face draws over the faces behind it.
    for (let i = cells.across - 1; i >= 0; i--) {
      for (let j = 0; j < ringPoints; j++) {
        point(a, i, j);
        point(b, i, j + 1);
        point(c, i + 1, j);
        point(d, i + 1, j + 1);
        emit(c, d, a);
        emit(a, d, b);
      }
    }
  }
  return { positions, normals, albedo, triangles };
}

const VERTEX = /* glsl */ `
attribute vec3 albedo;
varying vec3 vAlbedo;
varying vec3 vNormal;
varying vec3 vPosition;
void main() {
  vAlbedo = albedo;
  vNormal = normal;
  // The haze is worked out per pixel: a face spans hundreds of metres of height and distance.
  vPosition = position;
  // Rotation only, like the sky dome: centred on the camera, at the back of the depth range.
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = vec4(clip.xy, clip.w * ${DEPTH}, clip.w);
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 sunDirection;
uniform vec3 sunLight;
uniform vec3 skyLight;
uniform vec3 horizon;
uniform vec3 air;
uniform float hazeDistance;
uniform float footY;
uniform float footHeight;
varying vec3 vAlbedo;
varying vec3 vNormal;
varying vec3 vPosition;
void main() {
  vec3 n = normalize(vNormal);
  float haze = 1.0 - exp(-length(vPosition.xz) / hazeDistance);
  float low = 1.0 - smoothstep(footY, footY + footHeight, vPosition.y);
  float sun = max(dot(n, sunDirection), 0.0);
  vec3 lit = vAlbedo * (sunLight * sun + skyLight * (0.55 + 0.45 * n.y));
  // The air's blue haze with distance, then the fog's colour toward the foot.
  gl_FragColor = vec4(mix(mix(lit, air, haze), horizon, low), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** The light the mountains are shaded with (the scene's, passed in by ./scene.ts). */
export interface MountainLight {
  /** Towards the sun, any length. */
  sunDirection: Vector3Like;
  /** The sun's colour and its intensity (three.js units). */
  sunColour: ColorRepresentation;
  sunIntensity: number;
  /** The sky light's colour and intensity. */
  skyColour: ColorRepresentation;
  skyIntensity: number;
  /** The fog's colour, which the haze fades to. */
  horizon: ColorRepresentation;
}

/** The mountains as one mesh, for the scene. Needs no WebGL. */
export function createMountains(light: MountainLight): Mesh {
  // Counted with the generated textures: the load-time budget covers both (#108).
  const data = timed(() => buildMountainGeometry());
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
  geometry.setAttribute('albedo', new BufferAttribute(data.albedo, 3));
  const { x, y, z } = light.sunDirection;
  const material = new ShaderMaterial({
    name: 'mountains',
    uniforms: {
      sunDirection: { value: new Vector3(x, y, z).normalize() },
      // A Lambert face: albedo / pi times the irradiance, as three.js lights its own materials.
      sunLight: {
        value: new Color(light.sunColour).multiplyScalar(light.sunIntensity / Math.PI),
      },
      skyLight: { value: new Color(light.skyColour).multiplyScalar(light.skyIntensity) },
      horizon: { value: new Color(light.horizon) },
      air: { value: new Color(MOUNTAIN_HAZE.colour) },
      hazeDistance: { value: MOUNTAIN_HAZE.distance },
      footY: { value: -MOUNTAIN_FOOT_DEPTH },
      footHeight: { value: MOUNTAIN_HAZE.footHeight },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    fog: false,
    // Both faces: the painter's order above, not culling, decides what shows.
    side: DoubleSide,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'mountains';
  mesh.frustumCulled = false;
  // After the opaque scene (which covers them nearly everywhere), before the sky.
  mesh.renderOrder = 999;
  return mesh;
}
