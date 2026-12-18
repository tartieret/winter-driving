import { describe, expect, it } from 'vitest';
import { tinyScenario } from '../scenarios/examples/tiny';
import { isScenarioId } from '../scenarios/validate';
import { DrillRegistry, PLANNED_DRILLS } from './drills';

describe('drill registry', () => {
  it('lists drills 1 to 7 as coming soon while none is registered', () => {
    const slots = new DrillRegistry().slots();
    expect(slots.map((s) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(slots.every((s) => s.drill === undefined)).toBe(true);
  });

  it('gives every planned drill a valid scenario id', () => {
    for (const p of PLANNED_DRILLS) expect(isScenarioId(p.id), p.id).toBe(true);
    expect(new Set(PLANNED_DRILLS.map((p) => p.id)).size).toBe(PLANNED_DRILLS.length);
  });

  it('makes a planned drill playable once registered, in its place', () => {
    const registry = new DrillRegistry();
    const id = PLANNED_DRILLS[1]?.id as string;
    registry.register({ id, title: 'Stop', scenario: () => tinyScenario });
    const slot = registry.slots()[1];
    expect(slot?.number).toBe(2);
    expect(slot?.title).toBe('Stop');
    expect(slot?.drill?.scenario()).toBe(tinyScenario);
    expect(registry.get(id)?.id).toBe(id);
  });

  it('lists a drill that is not planned after the planned ones', () => {
    const registry = new DrillRegistry();
    registry.register({ id: 'extra', title: 'Extra', scenario: () => tinyScenario });
    const slots = registry.slots();
    expect(slots).toHaveLength(8);
    expect(slots[7]).toMatchObject({ number: 8, id: 'extra' });
  });
});
