import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STRINGS } from './strings';

/**
 * W10: every user-facing string lives in `src/ui/strings.ts`. This scans the UI modules
 * (`src/ui/`, `src/app/`) for literal text written into the page: a string or template literal
 * with a letter in it (outside `${...}`) passed to a DOM text sink. Class names, ids and data
 * attributes are not sinks, so they may stay literal. Text can also reach the page indirectly,
 * through the app's error path (`fail(...)`, `onError(...)`): there a literal must be a key into
 * `strings.ts` (an identifier such as `'workerCrashed'`), never a sentence.
 */

const ROOT = join(import.meta.dirname, '..', '..');
const SCANNED_DIRS = ['src/ui', 'src/app'];
const EXEMPT = new Set(['src/ui/strings.ts']);

/** Where text reaches the page, each followed by the value written. */
const SINKS: readonly RegExp[] = [
  // node.textContent = ..., node.title = ..., and the like.
  /\.(?:textContent|innerText|innerHTML|outerHTML|title|placeholder|alt|label)\s*=\s*/g,
  // setAttribute('aria-label', ...), and other attributes that show or are read out.
  /setAttribute\(\s*['"](?:aria-label|aria-description|aria-valuetext|title|alt|placeholder|value)['"]\s*,\s*/g,
  // The menus' el(tag, className, text) helper: its third argument.
  /\bel\(\s*['"][a-z0-9]+['"]\s*,\s*[^,()]*,\s*/g,
  // append / prepend / before / after / replaceChildren with a literal among the arguments.
  /\.(?:append|prepend|before|after|replaceWith|replaceChildren|insertAdjacentText)\((?:[^()'"`]*,\s*)?/g,
  // Dialogs and new options.
  /\b(?:alert|confirm|prompt)\(\s*/g,
  /new Option\(\s*/g,
];

/** Calls whose first argument becomes page text through the error path; a literal there is a key. */
const KEYED_SINKS: readonly RegExp[] = [/\b(?:fail|onError)\(\s*/g];

/** A literal that names a key (`workerCrashed`), not text. */
const KEY = /^[A-Za-z][A-Za-z0-9]*$/;

/** Reads the string or template literal at `index`, or null if none starts there. */
function literalAt(source: string, index: number): string | null {
  const quote = source[index];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  let i = index + 1;
  let text = '';
  let depth = 0;
  while (i < source.length) {
    const c = source[i] as string;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (quote === '`' && depth === 0 && c === '$' && source[i + 1] === '{') {
      depth = 1;
      i += 2;
      continue;
    }
    if (depth > 0) {
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      i += 1;
      continue;
    }
    if (c === quote) return text;
    text += c;
    i += 1;
  }
  return null;
}

/** Literal user-facing text written into the DOM in `source`, with line numbers. */
function findLiteralText(source: string): { line: number; text: string }[] {
  const found: { line: number; text: string }[] = [];
  const scan = (sinks: readonly RegExp[], allowKeys: boolean): void => {
    for (const sink of sinks) {
      sink.lastIndex = 0;
      for (let m = sink.exec(source); m; m = sink.exec(source)) {
        const at = m.index + m[0].length;
        const text = literalAt(source, at);
        if (text === null || !/[A-Za-z]/.test(text)) continue;
        if (allowKeys && KEY.test(text)) continue;
        found.push({ line: source.slice(0, at).split('\n').length, text });
      }
    }
  };
  scan(SINKS, false);
  scan(KEYED_SINKS, true);
  return found;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'testing') files.push(...sourceFiles(path));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) files.push(path);
  }
  return files;
}

/** Strips comments, so a commented example does not count. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('user-facing strings (W10)', () => {
  it('finds literal text in DOM writes (the check itself works)', () => {
    const sample = [
      "node.textContent = 'Start';",
      'label.title = `Gear ${gear}`;',
      'button.setAttribute(\'aria-label\', "Close");',
      "el('p', 'menu-notes', 'Hello');",
      "label.append(radio, ' Packed snow');",
      "this.fail('the physics worker failed');",
      'events.onError(`worker: ${code}`);',
      // Not user-facing text: these pass.
      "node.className = 'menu-button';",
      'node.textContent = STRINGS.home.drills;',
      'node.textContent = `${value}`;',
      "el('div', 'menu-boot');",
      "node.dataset['screen'] = 'home';",
      "this.fail('workerCrashed', 'console-only detail');",
      'onError(reason);',
    ].join('\n');
    expect(findLiteralText(sample).map((f) => f.text)).toEqual([
      'Start',
      'Gear ',
      'Close',
      'Hello',
      ' Packed snow',
      'the physics worker failed',
      'worker: ',
    ]);
  });

  it('src/ui and src/app write no literal text outside strings.ts', () => {
    const offenders: string[] = [];
    for (const dir of SCANNED_DIRS) {
      for (const file of sourceFiles(join(ROOT, dir))) {
        const rel = relative(ROOT, file).split('\\').join('/');
        if (EXEMPT.has(rel)) continue;
        for (const f of findLiteralText(stripComments(readFileSync(file, 'utf8'))))
          offenders.push(`${rel}:${f.line} "${f.text}"`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('has text for every planned drill, camera, quality, unit and error', () => {
    expect(Object.values(STRINGS.drills.planned)).toHaveLength(7);
    for (const text of [
      ...Object.values(STRINGS.drills.planned),
      ...Object.values(STRINGS.cameras),
      ...Object.values(STRINGS.settings.qualities),
      ...Object.values(STRINGS.settings.unitNames),
      ...Object.values(STRINGS.common.errors),
    ])
      expect(text.trim()).not.toBe('');
  });

  it('uses no em dash (repository style)', () => {
    const source = readFileSync(join(ROOT, 'src/ui/strings.ts'), 'utf8');
    expect(source).not.toContain('\u2014');
  });
});
