#!/usr/bin/env bash
# Regenerates the drills' reference input traces (issue #51) in src/scenarios/referenceTraces/:
# each drill test's correct-technique driver is run through the vehicle model at the production
# step, and the run's inputs, simplified (src/coach/referenceTrace.ts), are written as JSON.
# Run it after a change to the model, a drill or a correct-technique driver, then run
# tests/validation/referenceTraces.test.ts, which drives each stored trace again and scores it.
set -euo pipefail
cd "$(dirname "$0")/.."
WRITE_REFERENCE_TRACES=1 npx vitest run --maxWorkers=2 -t 'reference trace' \
  tests/validation/drill1FeelTheGrip.test.ts \
  tests/validation/absStopDrill.test.ts \
  tests/validation/absOffDrill.test.ts \
  tests/validation/hillStartDrill.test.ts \
  tests/validation/understeerDrill.test.ts \
  tests/validation/liftOffDrill.test.ts \
  tests/validation/overcorrectionDrill.test.ts
npx prettier --write src/scenarios/referenceTraces/ > /dev/null
ls -l src/scenarios/referenceTraces/
