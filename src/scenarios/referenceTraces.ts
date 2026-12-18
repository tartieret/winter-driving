/**
 * The drills' reference input traces (docs/spec.md, section 8.3; issue #51), by drill id, then by
 * part id (`DrillPart.id`; `SINGLE_PART_ID` for a drill of one part). Data, stored as JSON in
 * ./referenceTraces/ and joined to the drills' parts by the drill registry (./drills.ts), which
 * checks each one (`referenceTraceError`, src/coach/referenceTrace.ts).
 *
 * Recorded by the test suite's scripted correct-technique drivers, not by a person (owner review,
 * issue #51): scripts/generate-reference-traces.sh writes them again, and
 * tests/validation/referenceTraces.test.ts drives each one through the model and scores it.
 */

import type { ReferenceInputTrace } from '../coach/telemetry';
import drill1Dry from './referenceTraces/drill-1-feel-the-grip.dry.json';
import drill1Snow from './referenceTraces/drill-1-feel-the-grip.snow.json';
import drill2 from './referenceTraces/drill-2-abs-stop.run.json';
import drill3 from './referenceTraces/drill-3-abs-off.run.json';
import drill4 from './referenceTraces/drill-4-hill-start.run.json';
import drill5 from './referenceTraces/drill-5-understeer.run.json';
import drill6 from './referenceTraces/drill-6-lift-off.run.json';
import drill7 from './referenceTraces/drill-7-overcorrection.run.json';

/** Reference traces by drill id, then part id. */
export const REFERENCE_TRACES: Readonly<
  Record<string, Readonly<Record<string, ReferenceInputTrace>>>
> = {
  'drill-1-feel-the-grip': { dry: drill1Dry, snow: drill1Snow },
  'drill-2-abs-stop': { run: drill2 },
  'drill-3-abs-off': { run: drill3 },
  'drill-4-hill-start': { run: drill4 },
  'drill-5-understeer': { run: drill5 },
  'drill-6-lift-off': { run: drill6 },
  'drill-7-overcorrection': { run: drill7 },
};
