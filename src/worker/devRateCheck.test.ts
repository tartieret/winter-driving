import { describe, expect, it } from 'vitest';
import { validateScenario } from '../scenarios/validate';
import { rateCheckScenario } from './devRateCheck';

describe('rateCheckScenario', () => {
  it('is a valid free drive with no end', () => {
    const result = validateScenario(rateCheckScenario());
    expect(result.ok).toBe(true);
    const scenario = rateCheckScenario();
    expect(scenario.run).toEqual({ timeLimit: null, endConditions: [] });
  });
});
