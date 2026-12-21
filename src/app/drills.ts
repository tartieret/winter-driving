/**
 * The drill list as the drill-select screen shows it: drills 1 to 7 of the concept in order, each
 * playable once the drill registry (`DRILLS`, src/scenarios/drills.ts, the one registry of the app)
 * has an entry with its planned id, and "Coming soon" until then. A registered drill whose id is
 * not planned is listed after them.
 *
 * The planned ids (owner review R28) are the scenario ids the drill issues (#37 to #43) give their
 * scenarios; `drills.test.ts` checks every registered drill against this list.
 */

import { DRILLS, type DrillEntry, type DrillRegistry } from '../scenarios/drills';
import { STRINGS, type DrillTitleKey } from '../ui/strings';

/** A planned drill of the MVP: its scenario id and the key of its title. */
export interface PlannedDrill {
  id: string;
  titleKey: DrillTitleKey;
}

/** The planned drills of the MVP (concept, drills 1 to 7), in order. */
export const PLANNED_DRILLS: readonly PlannedDrill[] = [
  { id: 'drill-1-feel-the-grip', titleKey: 'feelTheGrip' },
  { id: 'drill-2-abs-stop', titleKey: 'absStop' },
  { id: 'drill-3-abs-off', titleKey: 'absOff' },
  { id: 'drill-4-hill-start', titleKey: 'hillStart' },
  { id: 'drill-5-understeer', titleKey: 'understeer' },
  { id: 'drill-6-lift-off', titleKey: 'liftOff' },
  { id: 'drill-7-overcorrection', titleKey: 'overcorrection' },
];

/** One row of the drill list. `drill` is undefined while the drill is not available yet. */
export interface DrillSlot {
  /** Drill number shown to the driver (1 to 7 for the planned drills). */
  number: number;
  id: string;
  title: string;
  drill: DrillEntry | undefined;
}

/** The rows of the drill list: the planned drills in order, then any other registered drill. */
export function drillSlots(registry: DrillRegistry = DRILLS): DrillSlot[] {
  const planned = PLANNED_DRILLS.map((p, i) => {
    const drill = registry.get(p.id);
    return {
      number: i + 1,
      id: p.id,
      title: STRINGS.drills.planned[drill?.titleKey ?? p.titleKey],
      drill,
    };
  });
  const plannedIds = new Set(PLANNED_DRILLS.map((p) => p.id));
  const extra = registry.drills
    .filter((d) => !plannedIds.has(d.id))
    .map((d, i) => ({
      number: PLANNED_DRILLS.length + i + 1,
      id: d.id,
      title: STRINGS.drills.planned[d.titleKey],
      drill: d,
    }));
  return [...planned, ...extra];
}

/**
 * The drill after `id` in the drill list (`drillSlots` order), skipping drills not available yet,
 * or null when `id` is the last available drill or not in the list (issue #165, owner review
 * R59): the post-run screen's "Next drill". The list does not wrap: after the last drill the
 * driver goes back to the drill list, where the end-of-session message shows.
 */
export function nextDrill(id: string, registry: DrillRegistry = DRILLS): DrillEntry | null {
  const slots = drillSlots(registry);
  const index = slots.findIndex((s) => s.id === id);
  if (index < 0) return null;
  return slots.slice(index + 1).find((s) => s.drill !== undefined)?.drill ?? null;
}
