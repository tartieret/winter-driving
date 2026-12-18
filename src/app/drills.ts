/**
 * The drill registry: what the drill-select screen lists. A drill module registers itself with
 * `registerDrill` (an id, a title, and a function that returns its scenario data); the app shell
 * lists drills 1 to 7 of the concept in order, each playable once a drill with its planned id is
 * registered and "coming soon" until then. A registered drill whose id is not planned is listed
 * after them.
 *
 * Kept minimal on purpose: the scenario runtime (#35) and the drill issues (#37 to #43) fill it.
 * A drill is plain scenario data (CLAUDE.md, Product Rule 1): it sets speed, surface and geometry,
 * and the physics produces the skid.
 */

import type { Scenario } from '../scenarios/types';
import { STRINGS } from '../ui/strings';

/** A drill as the menus need it. */
export interface DrillDefinition {
  /** Scenario id of the drill (`isScenarioId`): also the key of its best score and replay. */
  id: string;
  /** Title shown in the drill list (from `src/ui/strings.ts`). */
  title: string;
  /** Builds the drill's scenario, sent to the worker with `loadScenario`. */
  scenario: () => Scenario;
}

/** The planned drills of the MVP (concept, drills 1 to 7), in order: id and title. */
export const PLANNED_DRILLS: readonly { id: string; title: string }[] = [
  { id: 'drill-1-feel-the-grip', title: STRINGS.drills.planned.feelTheGrip },
  { id: 'drill-2-abs-stop', title: STRINGS.drills.planned.absStop },
  { id: 'drill-3-abs-off', title: STRINGS.drills.planned.absOff },
  { id: 'drill-4-hill-start', title: STRINGS.drills.planned.hillStart },
  { id: 'drill-5-understeer', title: STRINGS.drills.planned.understeer },
  { id: 'drill-6-lift-off', title: STRINGS.drills.planned.liftOff },
  { id: 'drill-7-overcorrection', title: STRINGS.drills.planned.overcorrection },
];

/** One row of the drill list. `drill` is undefined while the drill is not available yet. */
export interface DrillSlot {
  /** Drill number shown to the driver (1 to 7 for the planned drills). */
  number: number;
  id: string;
  title: string;
  drill: DrillDefinition | undefined;
}

/** A set of registered drills. The app uses `drillRegistry`; tests make their own. */
export class DrillRegistry {
  private readonly drills = new Map<string, DrillDefinition>();

  /** Registers a drill; a second registration with the same id replaces the first. */
  register(drill: DrillDefinition): void {
    this.drills.set(drill.id, drill);
  }

  get(id: string): DrillDefinition | undefined {
    return this.drills.get(id);
  }

  /** The rows of the drill list: the planned drills in order, then any other registered drill. */
  slots(): DrillSlot[] {
    const planned = PLANNED_DRILLS.map((p, i) => ({
      number: i + 1,
      id: p.id,
      title: this.drills.get(p.id)?.title ?? p.title,
      drill: this.drills.get(p.id),
    }));
    const plannedIds = new Set(PLANNED_DRILLS.map((p) => p.id));
    const extra = [...this.drills.values()]
      .filter((d) => !plannedIds.has(d.id))
      .map((d, i) => ({
        number: PLANNED_DRILLS.length + i + 1,
        id: d.id,
        title: d.title,
        drill: d,
      }));
    return [...planned, ...extra];
  }
}

/** The app's drill registry. */
export const drillRegistry = new DrillRegistry();

/** Registers a drill in the app's registry (what a drill module calls). */
export function registerDrill(drill: DrillDefinition): void {
  drillRegistry.register(drill);
}
