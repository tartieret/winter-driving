/**
 * Development view of the scene, behind the `?scene` URL flag (src/main.ts): the tiny example
 * scenario's road and terrain, the sedan at rest at the scenario's start, wheels steering and
 * turning, and a slowly orbiting camera. `?quality=low|medium|high` picks a preset, `?station=120`
 * moves the car along the road. The app shell replaces this view.
 */
import { orientationFromEuler } from '../physics/frames';
import type { PerWheel } from '../physics/types';
import { tinyScenario } from '../scenarios/examples/tiny';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad } from '../scenarios/geometry';
import { DEFAULT_QUALITY_PRESET, parseQualityPreset, renderSettingsFor } from './quality';
import {
  applyRendererSettings,
  applySceneSettings,
  createRenderer,
  createWinterScene,
  focusSunOn,
} from './scene';
import { createScenarioWorld } from './roadMesh';
import { GENERIC_SEDAN_DIMENSIONS, SedanModel, type SedanPose } from './sedan';

/** Camera orbit radius and height, m, and angular speed, rad/s. */
const ORBIT_RADIUS = 7.5;
const ORBIT_HEIGHT = 2.4;
const ORBIT_RATE = 0.15;

export function startDevScene(host: HTMLElement, search: string): void {
  const params = new URLSearchParams(search);
  const preset = parseQualityPreset(params.get('quality')) ?? DEFAULT_QUALITY_PRESET;

  const view = document.createElement('div');
  view.className = 'scene-view';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'Winter scene with a sedan on snow');
  view.append(canvas);
  host.replaceChildren(view);
  document.body.classList.add('scene-mode');

  let renderer;
  try {
    renderer = createRenderer(canvas);
  } catch {
    const message = document.createElement('p');
    message.className = 'scene-message';
    message.textContent =
      'This browser could not start WebGL, which the simulator needs. Try another browser, or turn on hardware acceleration.';
    view.replaceChildren(message);
    host.dataset['scene'] = 'no-webgl';
    return;
  }

  const winter = createWinterScene();
  const world = createScenarioWorld(tinyScenario);
  winter.scene.add(world.group);
  // The placeholder ground stays as a far snowfield, just under the lowest terrain.
  winter.ground.position.y = world.minY - 0.5;

  // The car at rest at the scenario's start, on the road surface (the suspension sits at its
  // static compression, so the centre of gravity is cgHeight above the surface).
  const start = tinyScenario.start;
  const startRoad = tinyScenario.roads.find((road) => road.id === start.road);
  if (!startRoad) throw new Error(`no road "${start.road}"`);
  const stationParam = Number(params.get('station') ?? Number.NaN);
  const station = Number.isFinite(stationParam) ? stationParam : start.station;
  const startSample = sampleRoad(buildRoadGeometry(startRoad), station);
  const startPoint = roadSurfacePoint(startSample, start.offset);
  const carPosition = {
    x: startPoint.x,
    y: startPoint.y + GENERIC_SEDAN_DIMENSIONS.cgHeight,
    z: startPoint.z,
  };
  const carOrientation = orientationFromEuler(
    startSample.heading + start.relativeHeading,
    -Math.atan(startSample.grade),
    -startSample.bank,
  );
  focusSunOn(winter, carPosition);

  const car = new SedanModel(GENERIC_SEDAN_DIMENSIONS);
  winter.scene.add(car.root, car.contactShadow);

  const settings = renderSettingsFor(preset, window.devicePixelRatio);
  applySceneSettings(winter, settings);
  applyRendererSettings(renderer, settings);
  car.setContactShadow(settings.contactShadow);

  const resize = (): void => {
    const width = view.clientWidth || window.innerWidth;
    const height = view.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    winter.camera.aspect = width / height;
    winter.camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  const restCompression = [
    GENERIC_SEDAN_DIMENSIONS.staticCompressionFront,
    GENERIC_SEDAN_DIMENSIONS.staticCompressionFront,
    GENERIC_SEDAN_DIMENSIONS.staticCompressionRear,
    GENERIC_SEDAN_DIMENSIONS.staticCompressionRear,
  ] as const;

  const frame = (timeMs: number): void => {
    const t = timeMs / 1000;
    const steerAngle = 0.35 * Math.sin(t * 0.8);
    const spinAngle = (t * 2) % (2 * Math.PI);
    const pose: SedanPose = {
      position: carPosition,
      orientation: carOrientation,
      wheels: restCompression.map((suspensionCompression, i) => ({
        steerAngle: i < 2 ? steerAngle : 0,
        spinAngle,
        suspensionCompression,
      })) as unknown as PerWheel<SedanPose['wheels'][0]>,
    };
    car.applyVehicleState(pose);

    const angle = t * ORBIT_RATE + 0.8;
    winter.camera.position.set(
      carPosition.x + ORBIT_RADIUS * Math.sin(angle),
      startPoint.y + ORBIT_HEIGHT,
      carPosition.z + ORBIT_RADIUS * Math.cos(angle),
    );
    winter.camera.lookAt(carPosition.x, startPoint.y + 0.6, carPosition.z);

    renderer.render(winter.scene, winter.camera);
    host.dataset['scene'] = 'ready';
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
