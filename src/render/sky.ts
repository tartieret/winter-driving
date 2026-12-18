/**
 * The winter sky (#108): a gradient dome with a low sun, drawn behind everything, and the
 * environment light made from it. Clear, pale winter blue overhead, a hazy horizon of exactly the
 * fog's colour (so distant snow melts into the sky with no seam), and a warm glow around the low
 * sun. The sun's direction is the directional light's (./scene.ts), so the glow, the shading and
 * the shadows agree.
 *
 * The dome is one draw call with a cheap shader at every preset. At medium and high, the dome
 * without the sun disc is rendered once into a prefiltered environment map (PMREM), which lights
 * the physically based ground materials (sky light from above, reflections on glossy tracks).
 * Look-and-feel values: docs/owner-review.md.
 */
import {
  BackSide,
  Color,
  Mesh,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type Texture,
  type Vector3Like,
  type WebGLRenderer,
} from 'three';

/** Sky colours, sRGB hex (look and feel: docs/owner-review.md). */
export const SKY_COLOURS = {
  /** Straight up. */
  zenith: 0x5b8ec8,
  /** At the horizon, and the fog. */
  horizon: 0xd9e2ea,
  /** Glow around the sun. */
  sunGlow: 0xffe0b8,
} as const;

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
uniform vec3 sunDirection;
uniform float sunDisc;
varying vec3 vDirection;
void main() {
  vec3 d = normalize(vDirection);
  float up = max(d.y, 0.0);
  vec3 colour = mix(horizon, zenith, pow(up, 0.55));
  float s = max(dot(d, sunDirection), 0.0);
  // A wide haze and a tighter halo around the sun, then the disc itself.
  colour += sunGlow * (0.22 * pow(s, 6.0) + 0.45 * pow(s, 90.0));
  colour += sunDisc * vec3(6.0, 5.6, 5.0) * smoothstep(0.99965, 0.9998, s);
  gl_FragColor = vec4(colour, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface Sky {
  /** The dome: add it to the scene. */
  mesh: Mesh;
  /** The fog and horizon colour (linear). */
  horizon: Color;
}

function skyMaterial(sunDirection: Vector3Like, disc: boolean): ShaderMaterial {
  return new ShaderMaterial({
    name: 'sky',
    uniforms: {
      zenith: { value: new Color(SKY_COLOURS.zenith) },
      horizon: { value: new Color(SKY_COLOURS.horizon) },
      sunGlow: { value: new Color(SKY_COLOURS.sunGlow) },
      sunDirection: {
        value: new Vector3(sunDirection.x, sunDirection.y, sunDirection.z).normalize(),
      },
      sunDisc: { value: disc ? 1 : 0 },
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
  return { mesh: skyMesh(sunDirection, true), horizon: new Color(SKY_COLOURS.horizon) };
}

/**
 * The environment map of the sky (without the sun disc, which the directional light already
 * gives), prefiltered for physically based materials. Renders once; the caller keeps the texture.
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
