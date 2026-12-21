/**
 * The stop marks of a drill of several stops (issue #167; src/coach/stopMarks.ts): where an earlier
 * part's car stopped, drawn across a later part's lane. Drill 1's snow part shows "Your dry stop"
 * across the snow lane, as far past the snow lane's stop line as the dry stop ended past the dry
 * one, so the driver sees the snow stop run past it.
 *
 * Each mark is an amber line painted across the lane (the width of the lane's stop line) and a
 * small sign on a post at the lane's right edge, with the label and the distance past the line.
 * The sign is a sprite, so it faces the camera from the chase and the driver's seat alike.
 *
 * Render only: the marks are in the scene, never in the physics world. They have no collider, the
 * worker never hears of them, and nothing reads them back (Product Rule 1).
 */

import {
  CanvasTexture,
  CylinderGeometry,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
} from 'three';
import type { BufferGeometry } from 'three';
import type { StopMark } from '../coach/stopMarks';
import { roadSurfacePoint, sampleRoad, type RoadGeometry } from '../scenarios/geometry';
import { markerLineGeometry } from './objects';
import { GENERIC_SEDAN_DIMENSIONS } from './sedan';
import { SEDAN_BODY } from './sedanGeometry';

/**
 * Distance from the drawn car's centre of gravity forward to its nose, m: where a stop is measured
 * (`partStop`, src/coach/stopMarks.ts), so the mark lines up with the nose the driver sees.
 */
export const CAR_NOSE_AHEAD = GENERIC_SEDAN_DIMENSIONS.cgToFrontAxle + SEDAN_BODY.frontOverhang;

/** A mark to draw, with its texts. */
export interface StopMarkView extends StopMark {
  /** First line of the sign ("Your dry stop"). */
  label: string;
  /** Second line ("9 m past the line"). */
  detail: string;
}

/** Colour of the painted line and the sign: amber, apart from the white stop lines. */
export const STOP_MARK_COLOUR = 0xf2b705;
/**
 * Height of the post, m, and of the sign's centre above the road, m: about the driver's eye height,
 * so from the seat the sign stands near the horizon, below the rear-view mirror.
 */
const POST_HEIGHT = 0.9;
const SIGN_HEIGHT = 1.35;
/** Size of the sign, m (its canvas keeps the same 2.5:1 aspect). */
const SIGN_SIZE = { width: 2.4, height: 0.96 } as const;
/** Inset of the post from the lane's right edge, m. */
const POST_INSET = 0.4;
/** Canvas size of a sign's texture, px. */
const CANVAS = { width: 640, height: 256 } as const;

/** Draws a sign's two lines on a canvas texture, or null where there is no 2D canvas (tests). */
function signTexture(label: string, detail: string): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS.width;
  canvas.height = CANVAS.height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return null;
  ctx.fillStyle = 'rgba(12, 20, 30, 0.88)';
  ctx.beginPath();
  ctx.roundRect(8, 8, CANVAS.width - 16, CANVAS.height - 16, 24);
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#f2b705';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 64px system-ui, sans-serif';
  ctx.fillText(label, CANVAS.width / 2, CANVAS.height * 0.37, CANVAS.width - 48);
  ctx.fillStyle = '#f2b705';
  ctx.font = '500 52px system-ui, sans-serif';
  ctx.fillText(detail, CANVAS.width / 2, CANVAS.height * 0.68, CANVAS.width - 48);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

/** The stop marks drawn on a view. Add `group` to the scene once. */
export class StopMarks {
  readonly group = new Group();
  private readonly lineMaterial = new MeshBasicMaterial({
    color: STOP_MARK_COLOUR,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  private readonly postMaterial = new MeshBasicMaterial({ color: 0x2b2f33 });
  private readonly postGeometry = new CylinderGeometry(0.04, 0.04, POST_HEIGHT, 8);
  private readonly disposables: { dispose(): void }[] = [];
  /** The marks drawn, as a key, so setting the same marks again costs nothing. */
  private key = '';

  constructor() {
    this.group.name = 'stop-marks';
  }

  /** The part ids of the marks drawn, in order. */
  get partIds(): string[] {
    return this.group.children.map((c) => c.userData['partId'] as string);
  }

  /** Draws `marks` (on the roads of `geometries`) instead of the marks drawn before. */
  set(marks: readonly StopMarkView[], geometries: readonly RoadGeometry[]): void {
    const key = JSON.stringify(
      marks.map((m) => [m.partId, m.line.id, m.station.toFixed(2), m.label, m.detail]),
    );
    if (key === this.key) return;
    this.clear();
    this.key = key;
    for (const mark of marks) {
      const geometry = geometries.find((g) => g.road.id === mark.line.road);
      if (geometry === undefined) continue;
      this.group.add(this.build(mark, geometry));
    }
  }

  /** Removes every mark. */
  clear(): void {
    this.group.clear();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.key = '';
  }

  dispose(): void {
    this.clear();
    this.lineMaterial.dispose();
    this.postMaterial.dispose();
    this.postGeometry.dispose();
  }

  private build(mark: StopMarkView, geometry: RoadGeometry): Group {
    const node = new Group();
    node.name = `stop-mark-${mark.partId}-on-${mark.line.id}`;
    node.userData['partId'] = mark.partId;
    const station = Math.min(Math.max(mark.station, 0), geometry.length);
    const lineGeometry: BufferGeometry = markerLineGeometry({ ...mark.line, station }, geometry);
    this.disposables.push(lineGeometry);
    const line = new Mesh(lineGeometry, this.lineMaterial);
    line.renderOrder = 1;
    node.add(line);
    // The post at the lane's right edge (+ offset is left), on the road surface: drill 1's snow
    // lane has the dry strip on its right, so its sign stands between the two lanes.
    const foot = roadSurfacePoint(sampleRoad(geometry, station), mark.line.offsetMin + POST_INSET);
    const post = new Mesh(this.postGeometry, this.postMaterial);
    post.position.set(foot.x, foot.y + POST_HEIGHT / 2, foot.z);
    node.add(post);
    const texture = signTexture(mark.label, mark.detail);
    if (texture !== null) {
      this.disposables.push(texture);
      const material = new SpriteMaterial({ map: texture, fog: false, toneMapped: false });
      this.disposables.push(material);
      const sign = new Sprite(material);
      sign.scale.set(SIGN_SIZE.width, SIGN_SIZE.height, 1);
      sign.position.set(foot.x, foot.y + SIGN_HEIGHT, foot.z);
      node.add(sign);
    }
    return node;
  }
}
