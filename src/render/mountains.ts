/**
 * Distant mountains (#108): a ring of snow-capped ranges around the horizon, so the view beyond
 * the fog is not an empty white. Scenery only: no collider, no shadow, nothing the physics sees.
 *
 * The ranges are three ridgelines, each a height field on a ring of polar cells (kilometres out)
 * with smooth normals shared across the grid, and a touch of the faces' own facets on the high
 * ridges for a crisp skyline. The surface is chosen per pixel from height and slope, with soft
 * blends and a little seeded noise: dark forest below a ragged tree line, snow fields on the high,
 * gentle slopes, rock bands on the steep faces, so the colours run across faces as on a real range
 * at 6.5 to 24 km rather than one colour per face. They are drawn like the sky dome: centred on the camera (rotation only), so
 * they sit "at infinity" on every preset and never come closer than any draw distance, and on the
 * far side of the depth range, behind everything but the sky, so the terrain, the trees and the
 * car always cover them. The fog cannot reach them (they are beyond the far plane), so the shader
 * applies its own aerial perspective: the farther and the lower, the paler and bluer, down to
 * exactly the fog's colour at their foot, where they meet the fogged terrain.
 *
 * One indexed mesh, one draw call. The triangles of a ridgeline are emitted from its outer ring to
 * its inner one, and the ridgelines from the farthest to the nearest, so a nearer face always draws
 * after (over) the faces it hides. They test the scene's depth but write none, and draw after the
 * sky, over it: with a shared, constant depth, rounding would let some nearer faces fail the depth
 * test against farther ones and break the order (a mosaic of misplaced cells).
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
 * Where the surfaces change, as shares of a range's peak height above its foot (tree line, snow
 * line) and as the up component of the normal under which snow cannot hold (`snowSlope` at the
 * snow line, easing to `summitSlope` near the summits, where wind-packed snow clings to steeper
 * faces). Look and feel: docs/owner-review.md.
 */
export const MOUNTAIN_LINES = {
  treeLine: 0.36,
  snowLine: 0.44,
  snowSlope: 0.84,
  summitSlope: 0.66,
} as const;

/**
 * How much of a face's own flat normal mixes into the smooth one on the high ridges (0 smooth, 1
 * flat), for a crisp, rocky skyline; none on the lower slopes.
 */
export const MOUNTAIN_RIDGE_FACET = 0.35;

/**
 * How far the seeded noise tilts the smooth normal on the upper slopes (0 none), so the snow and
 * the light break into outcrops and gullies finer than the grid.
 */
export const MOUNTAIN_DETAIL = 0.3;

/**
 * Aerial perspective: the distance over which the air's haze takes about two thirds of a face's
 * own colour, m, the colour of the haze (sRGB hex: bluer than the fog, as distant ranges look),
 * and the band of elevation above the viewer's horizon (as rise over run, tan of the angle) over
 * which the ranges come out of the fog: fully the fog's colour below `footFrom`, their own above
 * `footTo`. The band is by angle, not by height in metres, so everything at the same height on
 * screen fades alike: a nearer, lower ridge never shows paler than the range behind it.
 */
export const MOUNTAIN_HAZE = {
  distance: 30000,
  colour: 0xaec3da,
  footFrom: -0.02,
  footTo: 0.018,
} as const;

/**
 * Depth the mountains are drawn at, as a share of the far plane's (NDC, 1 is the far plane): just
 * in front of the sky, behind everything else in view.
 */
const DEPTH = 0.999998;

/** The surface a point shows. */
type Surface = 'snow' | 'rock' | 'forest';

/** Mountain mesh in plain arrays: a shared vertex grid per range, drawn by index. */
export interface MountainGeometryData {
  /** Vertex positions, viewer-centred, m. */
  positions: Float32Array;
  /** One smooth normal per vertex (averaged over the faces around it), unit, pointing up. */
  normals: Float32Array;
  /**
   * Per vertex: its height above the foot as a share of its range's peak height (the fragment
   * shader picks forest, rock or snow from it and the slope, per pixel).
   */
  heightShare: Float32Array;
  /** Three vertex indices per triangle, in drawing order. */
  indices: Uint32Array;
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

/**
 * The surface blend at a point, from its height above the foot as a share of its range's peak
 * height, the up component of its normal and a noise value in -1..1 (0 for the mean line): the
 * weights of forest and snow, each 0..1, rock taking the rest. It mirrors the fragment shader
 * below (keep the two in step): forest below a ragged tree line, snow above a ragged snow line on
 * slopes gentle enough to hold it (steeper ones higher up), rock on the steep faces and between.
 */
export function surfaceWeights(
  share: number,
  normalY: number,
  noise = 0,
): { forest: number; snow: number } {
  const forest =
    1 -
    smooth(MOUNTAIN_LINES.treeLine - 0.05, MOUNTAIN_LINES.treeLine + 0.05, share + 0.07 * noise);
  const holds =
    MOUNTAIN_LINES.snowSlope -
    (MOUNTAIN_LINES.snowSlope - MOUNTAIN_LINES.summitSlope) * smooth(0.45, 0.8, share);
  const snow =
    smooth(MOUNTAIN_LINES.snowLine - 0.04, MOUNTAIN_LINES.snowLine + 0.06, share + 0.08 * noise) *
    smooth(holds - 0.1, holds + 0.06, normalY + 0.05 * noise) *
    (1 - forest);
  return { forest, snow };
}

/** The surface that dominates at a point (see surfaceWeights). */
export function dominantSurface(share: number, normalY: number, noise = 0): Surface {
  const { forest, snow } = surfaceWeights(share, normalY, noise);
  const rock = 1 - forest - snow;
  if (forest >= snow && forest >= rock) return 'forest';
  return snow >= rock ? 'snow' : 'rock';
}

/**
 * Builds the mesh of `ranges` (farthest first in the array, and so in the index order), each a
 * polar grid of `cells` with a little seeded jitter in its heights and smooth normals shared
 * across the grid. Pure.
 */
export function buildMountainGeometry(
  ranges: readonly MountainRange[] = MOUNTAIN_RANGES,
  cells: { around: number; across: number } = MOUNTAIN_CELLS,
): MountainGeometryData {
  const ringPoints = cells.around;
  const perRange = (cells.across + 1) * ringPoints;
  const vertices = ranges.length * perRange;
  const triangles = ranges.length * cells.around * cells.across * 2;
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const heightShare = new Float32Array(vertices);
  const indices = new Uint32Array(triangles * 3);
  const p = new Vector3();
  const q = new Vector3();
  const s = new Vector3();
  const n = new Vector3();
  const edge = new Vector3();
  let t = 0;
  ranges.forEach((range, rangeIndex) => {
    const field = rangeHeightField(range);
    const jitter = seededRandom(range.seed ^ 0x5f3759df);
    const base = rangeIndex * perRange;
    // Roughness: seeded white noise, blurred around each ring so it forms gullies and spurs a few
    // cells wide rather than a spike at every vertex (which read as a mosaic of slopes).
    const noise = new Float32Array(perRange);
    for (let v = 0; v < perRange; v++) noise[v] = jitter() - 0.5;
    const blurred = new Float32Array(perRange);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i <= cells.across; i++) {
        const row = i * ringPoints;
        for (let j = 0; j < ringPoints; j++) {
          const left = noise[row + ((j + ringPoints - 1) % ringPoints)] as number;
          const right = noise[row + ((j + 1) % ringPoints)] as number;
          blurred[row + j] = (left + 2 * (noise[row + j] as number) + right) / 4;
        }
      }
      noise.set(blurred);
    }
    // Vertex grid: (across + 1) rings of `around` points (the ring wraps).
    for (let i = 0; i <= cells.across; i++) {
      const r = range.innerRadius + ((range.outerRadius - range.innerRadius) * i) / cells.across;
      for (let j = 0; j < ringPoints; j++) {
        const theta = (j / ringPoints) * 2 * Math.PI;
        const h = field(theta, r);
        // Typically within 6 % of the peak height either way, more on the high ground: rugged.
        const rough =
          (noise[i * ringPoints + j] as number) *
          0.2 *
          range.peakHeight *
          smooth(0, 0.5, h / range.peakHeight);
        const height = Math.max(h + rough, 0);
        const v = base + i * ringPoints + j;
        positions[v * 3] = r * Math.cos(theta);
        positions[v * 3 + 1] = height - MOUNTAIN_FOOT_DEPTH;
        positions[v * 3 + 2] = r * Math.sin(theta);
        heightShare[v] = height / range.peakHeight;
      }
    }
    const index = (i: number, j: number): number => base + i * ringPoints + (j % ringPoints);
    const load = (target: Vector3, v: number): Vector3 => target.fromArray(positions, v * 3);
    const emit = (a: number, b: number, c: number): void => {
      indices[t * 3] = a;
      indices[t * 3 + 1] = b;
      indices[t * 3 + 2] = c;
      t += 1;
      // Area-weighted face normal, pointing up, added to its three corners.
      load(p, a);
      load(q, b);
      load(s, c);
      n.subVectors(q, p).cross(edge.subVectors(s, p));
      if (n.y < 0) n.negate();
      for (const v of [a, b, c]) {
        normals[v * 3] = (normals[v * 3] as number) + n.x;
        normals[v * 3 + 1] = (normals[v * 3 + 1] as number) + n.y;
        normals[v * 3 + 2] = (normals[v * 3 + 2] as number) + n.z;
      }
    };
    // Outer cells first: a nearer face draws over the faces behind it.
    for (let i = cells.across - 1; i >= 0; i--) {
      for (let j = 0; j < ringPoints; j++) {
        const a = index(i, j);
        const b = index(i, j + 1);
        const c = index(i + 1, j);
        const d = index(i + 1, j + 1);
        emit(c, d, a);
        emit(a, d, b);
      }
    }
  });
  for (let v = 0; v < vertices; v++) {
    n.fromArray(normals, v * 3).normalize();
    n.toArray(normals, v * 3);
  }
  return { positions, normals, heightShare, indices, triangles };
}

const VERTEX = /* glsl */ `
attribute float heightShare;
varying float vShare;
varying vec3 vNormal;
varying vec3 vPosition;
void main() {
  vShare = heightShare;
  vNormal = normal;
  // Haze and surface are worked out per pixel: a face spans hundreds of metres.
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
uniform vec3 snowColour;
uniform vec3 rockColour;
uniform vec3 forestColour;
uniform float hazeDistance;
uniform float footFrom;
uniform float footTo;
varying float vShare;
varying vec3 vNormal;
varying vec3 vPosition;

float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
// Value noise, -1..1: fixed to the mesh (which only rotates), so it never crawls.
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y) * 2.0 - 1.0;
}

void main() {
  vec2 at = vPosition.xz;
  // Outcrops and gullies a few hundred metres across on the upper slopes: the seeded noise tilts
  // the smooth normal, which both the snow (by slope) and the light follow.
  float rugged = smoothstep(0.3, 0.7, vShare) * ${MOUNTAIN_DETAIL.toFixed(3)};
  vec3 smoothNormal = normalize(vNormal + rugged
    * vec3(valueNoise(at / 260.0), 0.0, valueNoise(at / 260.0 + 17.0)));
  // The face's own normal, from the screen-space change in position, turned to point up.
  vec3 flatNormal = normalize(cross(dFdx(vPosition), dFdy(vPosition)));
  flatNormal *= sign(flatNormal.y + 1e-6);
  float ridge = smoothstep(0.55, 0.85, vShare) * ${MOUNTAIN_RIDGE_FACET.toFixed(3)};
  vec3 n = normalize(mix(smoothNormal, flatNormal, ridge));

  // Surfaces (keep in step with surfaceWeights in mountains.ts): ragged lines from two octaves
  // of noise, a few hundred metres across.
  float noise = 0.65 * valueNoise(at / 700.0) + 0.35 * valueNoise(at / 190.0);
  float forest = 1.0 - smoothstep(${(MOUNTAIN_LINES.treeLine - 0.05).toFixed(3)},
    ${(MOUNTAIN_LINES.treeLine + 0.05).toFixed(3)}, vShare + 0.07 * noise);
  float holds = mix(${MOUNTAIN_LINES.snowSlope.toFixed(3)}, ${MOUNTAIN_LINES.summitSlope.toFixed(3)},
    smoothstep(0.45, 0.8, vShare));
  float snow = smoothstep(${(MOUNTAIN_LINES.snowLine - 0.04).toFixed(3)},
      ${(MOUNTAIN_LINES.snowLine + 0.06).toFixed(3)}, vShare + 0.08 * noise)
    * smoothstep(holds - 0.1, holds + 0.06, smoothNormal.y + 0.05 * noise)
    * (1.0 - forest);
  // Snow lies in the forest too: a faint frosting on the gentler ground.
  vec3 woods = mix(forestColour, snowColour, 0.12 * smoothstep(0.75, 0.95, smoothNormal.y));
  vec3 albedo = mix(mix(rockColour, woods, forest), snowColour, snow);

  float haze = 1.0 - exp(-length(vPosition.xz) / hazeDistance);
  float low = 1.0 - smoothstep(footFrom, footTo, vPosition.y / length(vPosition.xz));
  float sun = max(dot(n, sunDirection), 0.0);
  vec3 lit = albedo * (sunLight * sun + skyLight * (0.55 + 0.45 * n.y));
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
  geometry.setAttribute('heightShare', new BufferAttribute(data.heightShare, 1));
  geometry.setIndex(new BufferAttribute(data.indices, 1));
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
      footFrom: { value: MOUNTAIN_HAZE.footFrom },
      footTo: { value: MOUNTAIN_HAZE.footTo },
      snowColour: { value: new Color(MOUNTAIN_COLOURS.snow) },
      rockColour: { value: new Color(MOUNTAIN_COLOURS.rock) },
      forestColour: { value: new Color(MOUNTAIN_COLOURS.forest) },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    fog: false,
    // Both faces: the painter's order above, not culling or depth, decides what shows.
    side: DoubleSide,
    depthWrite: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'mountains';
  mesh.frustumCulled = false;
  // After the opaque scene (which covers them nearly everywhere) and after the sky (./sky.ts),
  // over it, since they write no depth to keep it out.
  // After the sky (1000) and with no depth write: an opaque object that writes no depth, or draws
  // after 1001, would be painted over by the mountains.
  mesh.renderOrder = 1001;
  return mesh;
}
