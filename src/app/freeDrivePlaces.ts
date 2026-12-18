/**
 * The places free drive offers (src/app/app.ts, the free-drive screen), as data: one entry per
 * place, in the order the screen lists them. A new place (the mountain highway, #44) is one more
 * entry here and its label in `src/ui/strings.ts` (`STRINGS.freeDrive.places`).
 *
 * `usesSurface` says whether the place takes the screen's road-surface choice: the test loop does,
 * the training area has its own surfaces (packed snow with a dry strip, owner-review R31).
 */

import { trainingAreaScenario } from '../scenarios/trainingArea';
import type { Scenario } from '../scenarios/types';
import { STRINGS } from '../ui/strings';
import { previewScenario, type PreviewSurface } from './previewScenario';

export interface FreeDrivePlace {
  id: keyof typeof STRINGS.freeDrive.places;
  /** Whether the scenario follows the surface chosen on the screen. */
  usesSurface: boolean;
  /** The place's free-drive scenario; a fresh object on every call. */
  scenario: (surface: PreviewSurface) => Scenario;
}

export const FREE_DRIVE_PLACES: readonly FreeDrivePlace[] = [
  { id: 'loop', usesSurface: true, scenario: previewScenario },
  { id: 'trainingArea', usesSurface: false, scenario: () => trainingAreaScenario() },
];

export type FreeDrivePlaceId = FreeDrivePlace['id'];

/** Labels for the free-drive screen (`src/ui/strings.ts`, W10). */
export const FREE_DRIVE_PLACE_LABELS: Readonly<Record<FreeDrivePlaceId, string>> =
  STRINGS.freeDrive.places;
