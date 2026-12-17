import { describe, expect, it } from 'vitest';
import { buildRoadGeometry, sampleRoad } from '../scenarios/geometry';
import { validateScenario } from '../scenarios/validate';
import { PREVIEW_SURFACES, previewScenario } from './previewScenario';

describe('previewScenario', () => {
  it.each(PREVIEW_SURFACES)('passes the scenario validator on %s', (surface) => {
    const result = validateScenario(previewScenario(surface));
    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it('puts the chosen surface on the road and starts at rest in the right lane', () => {
    const scenario = previewScenario('dryAsphalt');
    expect(scenario.roads[0]?.surface).toBe('dryAsphalt');
    expect(previewScenario('packedSnow').roads[0]?.surface).toBe('packedSnow');
    expect(scenario.start.speed).toBe(0);
    // + left of the centreline, so a negative offset is the right lane.
    expect(scenario.start.offset).toBeLessThan(0);
    expect(scenario.run).toEqual({ timeLimit: null, endConditions: [] });
  });

  it('is a closed loop: the road ends where it starts, facing the same way', () => {
    const road = previewScenario('packedSnow').roads[0];
    if (!road) throw new Error('no road');
    const geometry = buildRoadGeometry(road);
    expect(geometry.length).toBeGreaterThan(1000);
    const start = sampleRoad(geometry, 0);
    const end = sampleRoad(geometry, geometry.length);
    expect(
      Math.hypot(end.position.x - start.position.x, end.position.z - start.position.z),
    ).toBeLessThan(0.01);
    expect(end.heading - start.heading).toBeCloseTo(2 * Math.PI, 6);
  });
});
