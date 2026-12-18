// Download budget (docs/spec.md, section 10: "under 10 MB compressed for the first drill, including
// Rapier's WebAssembly"). Run after `npm run build`: `npm run size`.
//
// Measures every file of the production build in dist/ compressed with gzip (level 9) and brotli
// (quality 11), as a static host serves them. The whole build is a superset of what the first drill
// loads (it also holds the development views behind URL flags), so a build under the budget
// means the first drill is under it too. Rapier's WebAssembly ships inside the physics worker's
// chunk (base64, from @dimforge/rapier3d-compat), so the worker's line includes it.
//
// Exits with status 1 when the gzip total (the larger of the two) is over the budget, so CI fails.
// With GITHUB_STEP_SUMMARY set (GitHub Actions), the table also goes to the run's summary.

import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

/** Spec 10 budget, bytes (10 MB, decimal as the spec's other sizes). */
const BUDGET_BYTES = 10_000_000;
const DIST = 'dist';

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`;
const kb = (bytes) => `${(bytes / 1e3).toFixed(1)} kB`;

if (!existsSync(DIST)) {
  console.error('download-size: no dist/ folder. Run `npm run build` first.');
  process.exit(1);
}

const rows = files(DIST)
  .map((path) => {
    const bytes = readFileSync(path);
    return {
      file: relative(DIST, path),
      raw: bytes.length,
      gzip: gzipSync(bytes, { level: 9 }).length,
      brotli: brotliCompressSync(bytes, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
      }).length,
    };
  })
  .sort((a, b) => b.gzip - a.gzip);

const total = rows.reduce(
  (sum, row) => ({
    raw: sum.raw + row.raw,
    gzip: sum.gzip + row.gzip,
    brotli: sum.brotli + row.brotli,
  }),
  { raw: 0, gzip: 0, brotli: 0 },
);

const lines = [
  '| File | Raw | Gzip | Brotli |',
  '| --- | ---: | ---: | ---: |',
  ...rows.map((r) => `| ${r.file} | ${kb(r.raw)} | ${kb(r.gzip)} | ${kb(r.brotli)} |`),
  `| **Total** | ${mb(total.raw)} | ${mb(total.gzip)} | ${mb(total.brotli)} |`,
];
const over = total.gzip > BUDGET_BYTES;
const verdict = over
  ? `OVER the download budget: ${mb(total.gzip)} gzip, budget ${mb(BUDGET_BYTES)} (spec 10).`
  : `Under the download budget: ${mb(total.gzip)} gzip, ${mb(total.brotli)} brotli, budget ${mb(BUDGET_BYTES)} (spec 10).`;

console.log(lines.join('\n'));
console.log(verdict);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Download size (whole build)\n\n${lines.join('\n')}\n\n${verdict}\n`,
  );
}
process.exit(over ? 1 : 0);
