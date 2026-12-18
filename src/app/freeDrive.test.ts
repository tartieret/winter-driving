import { describe, expect, it } from 'vitest';
import { HIGHWAY_ID } from '../scenarios/highway';
import { TRAINING_AREA_ID } from '../scenarios/trainingArea';
import { validateScenario } from '../scenarios/validate';
import { FREE_DRIVE_CHOICES, freeDriveChoice } from './freeDrive';

describe('free-drive roads', () => {
  it('offers the loop on each surface, the mountain highway, then the training area, each a valid free drive', () => {
    expect(FREE_DRIVE_CHOICES.map((c) => c.id)).toEqual([
      'packedSnow',
      'dryAsphalt',
      'mountainHighway',
      'trainingArea',
    ]);
    expect(new Set(FREE_DRIVE_CHOICES.map((c) => c.id)).size).toBe(FREE_DRIVE_CHOICES.length);
    for (const choice of FREE_DRIVE_CHOICES) {
      expect(choice.label.length).toBeGreaterThan(0);
      const scenario = choice.scenario();
      expect(scenario.kind).toBe('freeDrive');
      const result = validateScenario(scenario);
      expect(result.ok ? [] : result.errors).toEqual([]);
    }
    expect(freeDriveChoice('mountainHighway').scenario().id).toBe(HIGHWAY_ID);
    expect(freeDriveChoice('trainingArea').scenario().id).toBe(TRAINING_AREA_ID);
  });

  it('falls back to the first road for an unknown id', () => {
    expect(freeDriveChoice('nowhere').id).toBe('packedSnow');
  });

  it('gives each Start its own copy of the scenario', () => {
    for (const id of ['mountainHighway', 'trainingArea']) {
      const choice = freeDriveChoice(id);
      expect(choice.scenario()).not.toBe(choice.scenario());
    }
  });
});
