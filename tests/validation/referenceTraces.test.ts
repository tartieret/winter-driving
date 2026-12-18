/**
 * The drills' reference input traces (issue #51; docs/spec.md, section 8.3), as the app ships them
 * (`DRILLS`, src/scenarios/drills.ts): every part of drills 1 to 7 has one, each file is small, and
 * each trace, driven again through the model at the production step (open loop: the stored inputs
 * as a function of time, the part's aid switches) and judged as the app judges a run
 * (`drillRunReport` with the part's reference stopping distance), completes and scores at least 85
 * on its own drill. A trace that drifted from the model (after a change to the physics, a drill or
 * a correct-technique driver) fails here: scripts/generate-reference-traces.sh writes them again.
 */

import { statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { referenceSamplesFromRecord } from '../../src/coach/referenceTrace';
import { DRILLS } from '../../src/scenarios/drills';
import { referenceTraceInput, referenceTracePath, runRecordedDrill } from './harness';

/** Lowest score a reference trace may earn on its own drill (issue #51). */
const MIN_SCORE = 85;
/** Largest size of a stored trace, bytes (issue #51). */
const MAX_BYTES = 200 * 1024;

describe('reference input traces of drills 1 to 7 (issue #51)', () => {
  it('every part of every drill has a trace, in a file under 200 KB', () => {
    expect(DRILLS.drills.length).toBe(7);
    for (const drill of DRILLS.drills) {
      for (const part of drill.parts) {
        expect(part.referenceTrace, `${drill.id}.${part.id}`).toBeDefined();
        const bytes = statSync(referenceTracePath(drill.id, part.id)).size;
        process.stdout.write(
          `reference trace ${drill.id}.${part.id}: ${part.referenceTrace?.samples.length} samples, ${bytes} bytes\n`,
        );
        expect(bytes).toBeLessThan(MAX_BYTES);
      }
    }
  });

  for (const drill of DRILLS.drills) {
    drill.parts.forEach((part, index) => {
      it(`${drill.id}, part ${part.id}: the trace, driven again, completes and scores at least ${MIN_SCORE}`, async () => {
        const trace = part.referenceTrace;
        if (trace === undefined) throw new Error('no trace');
        const reference = part.stoppingDistanceReference;
        const run = await runRecordedDrill(
          {
            scenario: { ...drill.scenario, start: part.start },
            scoreOptions:
              reference === undefined
                ? drill.scoreOptions
                : { ...drill.scoreOptions, stoppingDistanceReference: reference },
          },
          referenceTraceInput(trace, part.start.aids),
        );
        const s = run.score;
        process.stdout.write(
          `reference trace ${drill.id}.${part.id} (part ${index + 1}), driven again: ` +
            `${s.total.toFixed(1)} (${run.result.outcome}, ${run.result.reason}; ` +
            `${s.components.map((c) => `${c.id} ${c.points.toFixed(1)}`).join(', ')})\n`,
        );
        expect(run.result.outcome).toBe('completed');
        expect(s.total).toBeGreaterThanOrEqual(MIN_SCORE);
        // The run driven again is the run the trace was made from, to within the tolerance: its
        // own trace is the stored one, give or take a sample at the tolerance's edge.
        const again = referenceSamplesFromRecord(run.record);
        expect(Math.abs(again.length - trace.samples.length)).toBeLessThanOrEqual(
          Math.max(2, trace.samples.length * 0.1),
        );
      }, 60_000);
    });
  }
});
