/**
 * The winter sky (#108): a gradient dome with a low sun, drawn behind everything, and the
 * environment light made from it. A deep winter blue toward the zenith, a hazy horizon of exactly
 * the fog's colour (so distant snow melts into the sky with no seam), a warm glow around the low
 * sun and the sun's disc, and, when the preset asks for them (`skyClouds`), soft fair-weather
 * clouds that drift slowly. The sun's direction is the directional light's (./scene.ts), so the
 * glow, the shading and the shadows agree.
 *
 * The dome is one draw call with a cheap shader at every preset (the clouds are a few octaves of
 * value noise, computed only for the sky pixels nothing else covers). At medium and high, the
 * dome without the sun disc and without clouds is rendered once into a prefiltered environment
 * map (PMREM), which lights the physically based ground materials (sky light from above,
 * reflections on glossy tracks). Look-and-feel values: docs/owner-review.md (R52, and the sky,
 * distance and image quality entry).
 */
import {
  BackSide,
  Color,
  Mesh,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  type Texture,
  type Vector3Like,
  type WebGLRenderer,
} from 'three';

/** Sky colours, sRGB hex (look and feel: docs/owner-review.md). */
export const SKY_COLOURS = {
  /** Straight up: a deep, clear winter blue. */
  zenith: 0x2f6bbd,
  /** At the horizon, and the fog. */
  horizon: 0xd9e2ea,
  /** Glow around the sun. */
  sunGlow: 0xffe0b8,
  /** The sunlit side of a cloud. */
  cloudLit: 0xfbfbfd,
  /** The thick underside of a cloud, in its own shade. */
  cloudShade: 0xb4bfcc,
} as const;

/**
 * The sun's disc: its angular radius (rad; the real sun's is 0.0047, drawn a little larger so it
 * reads on a screen) and its brightness in the scene's light units (far above white, so the tone
 * curve shows it white and the bloom at high picks it out).
 */
export const SUN_DISC = { radius: 0.008, brightness: 40 } as const;

/**
 * Clouds: the share of the sky they cover (0..1, as a noise threshold), their scale (cloud-plane
 * units per unit of the projected direction) and their drift (cloud-plane units per second).
 */
export const CLOUDS = { cover: 0.42, scale: 1.4, drift: [0.004, 0.0015] } as const;

const VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = position;
  // Rotation only: the dome stays centred on the camera. z = w puts it on the far plane.
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = clip.xyww;
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 zenith;
uniform vec3 horizon;
uniform vec3 sunGlow;
uniform vec3 cloudLit;
uniform vec3 cloudShade;
uniform vec3 sunDirection;
uniform float sunDisc;
uniform float sunCos;
uniform float clouds;
uniform float cloudCover;
uniform float cloudScale;
uniform vec2 cloudOffset;
varying vec3 vDirection;

float hash(vec2 p) {
  p = fract(p * vec2(127.34, 311.71));
  p += dot(p, p + 41.23);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Five octaves, each turned and scaled, summed to about 0..1.
float fbm(vec2 p) {
  const mat2 turn = mat2(1.6, 1.2, -1.2, 1.6);
  float sum = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += amplitude * valueNoise(p);
    p = turn * p;
    amplitude *= 0.5;
  }
  return sum / 0.96875;
}

void main() {
  vec3 d = normalize(vDirection);
  float up = max(d.y, 0.0);
  // A pale haze just above the horizon, deepening quickly to the zenith's blue.
  vec3 colour = mix(horizon, zenith, pow(up, 0.42));
  float s = max(dot(d, sunDirection), 0.0);
  // A wide warm haze and a tighter glow around the sun.
  colour += sunGlow * (0.16 * pow(s, 8.0) + 0.5 * pow(s, 700.0));
  float clear = 1.0;
  if (clouds > 0.5 && d.y > 0.0) {
    // Clouds on a flat layer overhead: the direction projected onto it, so they shrink and thin
    // toward the horizon, and fade out before it (the horizon stays the fog's colour).
    vec2 p = d.xz / (d.y + 0.1) * cloudScale + cloudOffset;
    float n = fbm(p);
    float cover = smoothstep(1.0 - cloudCover, 1.0 - cloudCover + 0.28, n);
    cover *= smoothstep(0.03, 0.22, d.y);
    float thick = smoothstep(0.62, 0.95, n);
    vec3 cloud = mix(cloudLit, cloudShade, thick) + sunGlow * 0.5 * pow(s, 10.0);
    colour = mix(colour, cloud, cover * 0.92);
    clear = 1.0 - 0.85 * cover;
  }
  // The disc, with a soft edge one tenth of its radius wide.
  float edge = (1.0 - sunCos) * 0.2;
  colour += sunDisc * clear * sunGlow * smoothstep(sunCos - edge, sunCos + edge, s);
  gl_FragColor = vec4(colour, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * three.js's ACES Filmic tone curve (its `tonemapping_pars_fragment`), on a linear colour: what
 * the sky's shader turns a colour into before the sRGB encoding. Lets a colour that three mixes in
 * after the tone curve (the fog and the background, when drawn straight to the screen) show
 * exactly as the sky does.
 */
export function acesFilmic(colour: Color, exposure: number, target = new Color()): Color {
  const scale = exposure / 0.6;
  const r = colour.r * scale;
  const g = colour.g * scale;
  const b = colour.b * scale;
  // Input matrix (sRGB to the curve's space), rows of three's transposed GLSL matrix.
  const input = [
    0.59719 * r + 0.35458 * g + 0.04823 * b,
    0.076 * r + 0.90834 * g + 0.01566 * b,
    0.0284 * r + 0.13383 * g + 0.83777 * b,
  ].map((v) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081));
  const [x, y, z] = input as [number, number, number];
  const clamp = (v: number) => Math.min(Math.max(v, 0), 1);
  return target.setRGB(
    clamp(1.60475 * x - 0.53108 * y - 0.07367 * z),
    clamp(-0.10208 * x + 1.10813 * y - 0.00605 * z),
    clamp(-0.00327 * x - 0.07276 * y + 1.07602 * z),
  );
}

export interface Sky {
  /** The dome: add it to the scene. */
  mesh: Mesh;
  /** The fog and horizon colour (linear). */
  horizon: Color;
  /** Shows or hides the clouds (a quality preset setting). */
  setClouds(on: boolean): void;
  /** Moves the clouds to where they have drifted after `seconds` (any clock: looks only). */
  setTime(seconds: number): void;
}

function skyMaterial(sunDirection: Vector3Like, disc: boolean): ShaderMaterial {
  return new ShaderMaterial({
    name: 'sky',
    uniforms: {
      zenith: { value: new Color(SKY_COLOURS.zenith) },
      horizon: { value: new Color(SKY_COLOURS.horizon) },
      sunGlow: { value: new Color(SKY_COLOURS.sunGlow) },
      cloudLit: { value: new Color(SKY_COLOURS.cloudLit) },
      cloudShade: { value: new Color(SKY_COLOURS.cloudShade) },
      sunDirection: {
        value: new Vector3(sunDirection.x, sunDirection.y, sunDirection.z).normalize(),
      },
      sunDisc: { value: disc ? SUN_DISC.brightness : 0 },
      sunCos: { value: Math.cos(SUN_DISC.radius) },
      clouds: { value: 0 },
      cloudCover: { value: CLOUDS.cover },
      cloudScale: { value: CLOUDS.scale },
      cloudOffset: { value: new Vector2() },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: BackSide,
    depthWrite: false,
    fog: false,
  });
}

function skyMesh(sunDirection: Vector3Like, disc: boolean): Mesh {
  const mesh = new Mesh(new SphereGeometry(1, 32, 16), skyMaterial(sunDirection, disc));
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  // Drawn after the opaque scene, so only the pixels nothing else covers run its shader.
  mesh.renderOrder = 1000;
  return mesh;
}

/** The sky dome for a sun in `sunDirection` (towards the sun, any length). Needs no WebGL. */
export function createSky(sunDirection: Vector3Like): Sky {
  const mesh = skyMesh(sunDirection, true);
  const { uniforms } = mesh.material as ShaderMaterial;
  const clouds = uniforms['clouds'] as { value: number };
  const cloudOffset = (uniforms['cloudOffset'] as { value: Vector2 }).value;
  return {
    mesh,
    horizon: new Color(SKY_COLOURS.horizon),
    setClouds(on) {
      clouds.value = on ? 1 : 0;
    },
    setTime(seconds) {
      // Wrapped well before float precision in the shader suffers (the noise does not tile, so
      // the clouds jump once every few hours of a page left open).
      const t = seconds % 4000;
      cloudOffset.set(CLOUDS.drift[0] * t, CLOUDS.drift[1] * t);
    },
  };
}

/**
 * The environment map of the sky (without the sun disc, which the directional light already
 * gives, and without clouds), prefiltered for physically based materials. Renders once; the
 * caller keeps the texture.
 */
export function createSkyEnvironment(renderer: WebGLRenderer, sunDirection: Vector3Like): Texture {
  const scene = new Scene();
  const mesh = skyMesh(sunDirection, false);
  scene.add(mesh);
  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0, 0.1, 10);
  generator.dispose();
  mesh.geometry.dispose();
  (mesh.material as ShaderMaterial).dispose();
  return target.texture;
}
