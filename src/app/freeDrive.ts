/**
 * The roads free drive offers (src/ui/menus.ts, the free-drive screen), in the order it lists
 * them: the practice loop on each preview surface, the mountain highway (issue #44), then the
 * training area (issue #36, owner-review R31; it has its own surfaces). A road
 * is added here as data: its id, its label from src/ui/strings.ts and its scenario.
 *
 * What happens when a free-drive run ends (the car left the road, hit something or crossed an end
 * line) follows from the scenario's own end conditions: the session starts a new run at once
 * (src/app/session.ts). A road with no end condition, like the loop, simply drives on.
 */

import { mountainHighway } from '../scenarios/highway';
import { trainingAreaScenario } from '../scenarios/trainingArea';
import type { Scenario } from '../scenarios/types';
import { STRINGS } from '../ui/strings';
import {
  PREVIEW_SURFACE_LABELS,
  PREVIEW_SURFACES,
  previewScenario,
  type PreviewSurface,
} from './previewScenario';

/** Id of a free-drive road: a loop surface, or a key of `STRINGS.freeDrive.roads`. */
export type FreeDriveChoiceId = PreviewSurface | keyof typeof STRINGS.freeDrive.roads;

/** A road of free drive. */
export interface FreeDriveChoice {
  /** Value of its radio button on the free-drive screen. */
  id: FreeDriveChoiceId;
  label: string;
  /** Builds the scenario to drive (each Start gets its own copy). */
  scenario: () => Scenario;
}

export const FREE_DRIVE_CHOICES: readonly FreeDriveChoice[] = [
  ...PREVIEW_SURFACES.map((surface) => ({
    id: surface,
    label: PREVIEW_SURFACE_LABELS[surface],
    scenario: () => previewScenario(surface),
  })),
  {
    id: 'mountainHighway',
    label: STRINGS.freeDrive.roads.mountainHighway,
    scenario: () => structuredClone(mountainHighway),
  },
  {
    id: 'trainingArea',
    label: STRINGS.freeDrive.roads.trainingArea,
    scenario: () => trainingAreaScenario(),
  },
];

/** The choice with `id`, or the first one. */
export function freeDriveChoice(
  id: string,
  choices: readonly FreeDriveChoice[] = FREE_DRIVE_CHOICES,
): FreeDriveChoice {
  return choices.find((c) => c.id === id) ?? (choices[0] as FreeDriveChoice);
}
