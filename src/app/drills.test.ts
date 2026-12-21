import { describe, expect, it } from 'vitest';
import { createDrillRegistry, DRILLS } from '../scenarios/drills';
import { tinyScenario } from '../scenarios/examples/tiny';
import { isScenarioId } from '../scenarios/validate';
import { STRINGS } from '../ui/strings';
import { drillSlots, nextDrill, PLANNED_DRILLS } from './drills';

const withId = (id: string): typeof tinyScenario => ({ ...structuredClone(tinyScenario), id });

describe('drill list', () => {
  it('lists drills 1 to 7 as coming soon while none is registered', () => {
    const slots = drillSlots(createDrillRegistry([]));
    expect(slots.map((s) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(slots.map((s) => s.title)).toEqual(Object.values(STRINGS.drills.planned));
    expect(slots.every((s) => s.drill === undefined)).toBe(true);
  });

  it('gives every planned drill a valid scenario id and its own title', () => {
    for (const p of PLANNED_DRILLS) expect(isScenarioId(p.id), p.id).toBe(true);
    expect(new Set(PLANNED_DRILLS.map((p) => p.id)).size).toBe(PLANNED_DRILLS.length);
    expect(new Set(PLANNED_DRILLS.map((p) => p.titleKey)).size).toBe(PLANNED_DRILLS.length);
  });

  it('makes a planned drill playable once registered, in its place', () => {
    const id = PLANNED_DRILLS[1]?.id as string;
    const registry = createDrillRegistry([{ scenario: withId(id), titleKey: 'absStop' }]);
    const slot = drillSlots(registry)[1];
    expect(slot?.number).toBe(2);
    expect(slot?.title).toBe(STRINGS.drills.planned.absStop);
    expect(slot?.drill?.scenario.id).toBe(id);
  });

  it('lists a drill that is not planned after the planned ones', () => {
    const registry = createDrillRegistry([{ scenario: withId('extra'), titleKey: 'liftOff' }]);
    const slots = drillSlots(registry);
    expect(slots).toHaveLength(8);
    expect(slots[7]).toMatchObject({ number: 8, id: 'extra' });
  });

  it('registers each drill of the app under its planned id and title (R28)', () => {
    for (const drill of DRILLS.drills) {
      const planned = PLANNED_DRILLS.find((p) => p.id === drill.id);
      expect(planned, `${drill.id} is not a planned drill id`).toBeDefined();
      expect(drill.titleKey).toBe(planned?.titleKey);
    }
  });
});

describe('next drill (issue #165, R59)', () => {
  const ids = PLANNED_DRILLS.map((p) => p.id);

  it('follows the drill list order through the app drills, and stops after the last', () => {
    const available = drillSlots(DRILLS).filter((s) => s.drill !== undefined);
    for (let i = 0; i < available.length - 1; i += 1) {
      expect(nextDrill(available[i]?.id as string, DRILLS)?.id).toBe(available[i + 1]?.id);
    }
    expect(nextDrill(available[available.length - 1]?.id as string, DRILLS)).toBeNull();
  });

  it('skips drills that are not available yet', () => {
    const registry = createDrillRegistry([
      { scenario: withId(ids[0] as string), titleKey: 'feelTheGrip' },
      { scenario: withId(ids[3] as string), titleKey: 'hillStart' },
    ]);
    expect(nextDrill(ids[0] as string, registry)?.id).toBe(ids[3]);
    expect(nextDrill(ids[3] as string, registry)).toBeNull();
  });

  it('gives none for a drill that is not in the list', () => {
    expect(nextDrill('not-a-drill', DRILLS)).toBeNull();
  });
});
