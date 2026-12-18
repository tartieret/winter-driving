import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STRINGS } from '../ui/strings';
import {
  COACH_MESSAGE_SOURCES,
  COACH_SOURCES,
  type CoachMessageSource,
  type CoachTopic,
} from './sources';

/**
 * Spec 8.5 and Product Rule 3: every coaching message cites an official source, and none
 * contradicts the technique of the concept's drill table (ICBC Learn to Drive Smart; Canada Safety
 * Council and ICBC on ABS; Manitoba Public Insurance on straightening the wheels).
 */

const ROOT = join(import.meta.dirname, '..', '..');

/** Every string under `STRINGS.coach`, by path (array items by index). */
function coachMessages(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      out.set(path, value);
      return;
    }
    if (typeof value === 'function') throw new Error(`${path}: coaching text is a function`);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      walk(v, path === '' ? k : `${path}.${k}`);
    }
  };
  walk(STRINGS.coach, '');
  return out;
}

const MESSAGES = coachMessages();

/** Ids of the sources, as they appear in the source comments of strings.ts. */
const SOURCE_IDS = Object.keys(COACH_SOURCES);

// ---------------------------------------------------------------------------------------------
// Technique rules (the concept's drill table, "Correct technique" column)
// ---------------------------------------------------------------------------------------------

/** "Do not" or "don't" earlier in the same sentence, before `index`. */
function negatedBefore(text: string, index: number): boolean {
  const sentence =
    text
      .slice(0, index)
      .split(/[.!?]\s/)
      .pop() ?? '';
  return /\b(?:do not|don't|never)\b/i.test(sentence);
}

/** Every match of `pattern` not negated earlier in its sentence. */
function affirmed(text: string, pattern: RegExp): string[] {
  const found: string[] = [];
  const re = new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
  );
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!negatedBefore(text, m.index)) found.push(m[0]);
  }
  return found;
}

/** Breaks of the technique in one message with its topics; empty when none. */
function techniqueErrors(text: string, topics: readonly CoachTopic[]): string[] {
  const errors: string[] = [];
  // Never pump ABS (ICBC p. 116, Canada Safety Council): "pump" only after "do not".
  for (const m of affirmed(text, /\bpump\w*/i)) errors.push(`tells to pump: "${m}"`);
  // Releasing and re-applying a brake is the technique without ABS only (ICBC p. 116, p. 123).
  const release =
    /\bre-?apply\w*|\bpress (?:it |hard )?again\b|\brelease the brake\b|\blift your foot\b/i;
  for (const m of affirmed(text, release)) {
    if (!topics.includes('absOff')) errors.push(`release and re-apply outside ABS off: "${m}"`);
  }
  // Rear-wheel skid: do not brake (ICBC p. 117).
  if (topics.includes('rearSkid')) {
    const brake =
      /(?:^|[.:!?]\s+)brake\b|\b(?:press|apply|hold|keep) (?:the |your )?brakes?\b|\bbrake (?:firmly|hard|gently)\b|\bkeep braking\b/i;
    for (const m of affirmed(text, brake))
      errors.push(`tells to brake in a rear skid: "${m.trim()}"`);
  }
  // Front-wheel skid: do not add steering (concept, drill 5).
  if (topics.includes('frontSkid')) {
    const lock =
      /\badd (?:more )?(?:steering|lock)\b|\bturn the wheel (?:more|further|harder)\b|\bsteer harder\b/i;
    for (const m of affirmed(text, lock))
      errors.push(`tells to add steering in understeer: "${m}"`);
  }
  // Look and steer where you want to go (ICBC p. 117; MPI): never away from it.
  const away =
    /\bsteer (?:away|into the skid|toward(?:s)? the skid|in the direction of the skid|the other way|opposite)\b|\blook at the (?:obstacle|ditch|tree|snowbank)\b/i;
  for (const m of affirmed(text, away)) errors.push(`tells to steer away from the path: "${m}"`);
  return errors;
}

describe('coaching sources (spec 8.5)', () => {
  it('cites a source for every coaching string, and has no citation without a string', () => {
    const paths = [...MESSAGES.keys()].sort();
    expect(paths.length).toBeGreaterThan(30);
    expect(Object.keys(COACH_MESSAGE_SOURCES).sort()).toEqual(paths);
  });

  it('cites only the official sources, each with an address', () => {
    for (const source of Object.values(COACH_SOURCES)) {
      expect([
        'ICBC',
        'Transport Canada',
        'Canada Safety Council',
        'Manitoba Public Insurance',
      ]).toContain(source.publisher);
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    for (const [path, entry] of Object.entries(COACH_MESSAGE_SOURCES)) {
      expect(entry.cites.length, path).toBeGreaterThan(0);
      for (const cite of entry.cites) expect(SOURCE_IDS, path).toContain(cite.source);
    }
  });

  it('has a source comment next to every coaching string in strings.ts', () => {
    const source = readFileSync(join(ROOT, 'src/ui/strings.ts'), 'utf8');
    const lines = source.split('\n');
    const start = lines.findIndex((l) => /^ {2}coach: \{/.test(l));
    expect(start).toBeGreaterThan(0);
    // Walk the properties in source order, as `coachMessages` walks them.
    let at = start;
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const path of MESSAGES.keys()) {
      const parts = path.split('.');
      // An array item: the comment sits above the array's property.
      const name = /^\d+$/.test(parts.at(-1) ?? '') ? parts.at(-2) : parts.at(-1);
      const arrayPath = parts.slice(0, /^\d+$/.test(parts.at(-1) ?? '') ? -1 : undefined).join('.');
      if (seen.has(arrayPath)) continue;
      seen.add(arrayPath);
      const line = lines.findIndex((l, i) => i > at && new RegExp(`^\\s*${name}:`).test(l));
      if (line < 0) {
        missing.push(`${path}: property not found`);
        continue;
      }
      at = line;
      let i = line - 1;
      let cited = false;
      while (i > start && /^\s*(?:\/\/|\/\*\*|\*)/.test(lines[i] ?? '')) {
        if (SOURCE_IDS.some((id) => (lines[i] ?? '').includes(id))) cited = true;
        i--;
      }
      if (!cited) missing.push(path);
    }
    expect(missing).toEqual([]);
  });

  it('finds technique errors (the check itself works)', () => {
    const none: CoachTopic[] = [];
    expect(techniqueErrors('Pump the brakes gently.', none)).toHaveLength(1);
    expect(techniqueErrors('Do not pump the brakes.', none)).toEqual([]);
    expect(
      techniqueErrors('If the wheels lock, release the brake and re-apply it.', ['abs']),
    ).toHaveLength(2);
    expect(techniqueErrors('Ease off the brakes and then re-apply them.', ['absOff'])).toEqual([]);
    expect(techniqueErrors('The rear slides. Brake firmly.', ['rearSkid'])).not.toEqual([]);
    expect(techniqueErrors('Press the brake and steer.', ['rearSkid'])).not.toEqual([]);
    expect(techniqueErrors('Do not brake: this will make it worse.', ['rearSkid'])).toEqual([]);
    expect(techniqueErrors('Take your foot off the brake.', ['rearSkid'])).toEqual([]);
    expect(techniqueErrors('Turn the wheel more to tighten the line.', ['frontSkid'])).toHaveLength(
      1,
    );
    expect(techniqueErrors('Do not add more steering.', ['frontSkid'])).toEqual([]);
    expect(techniqueErrors('Steer into the skid.', none)).toHaveLength(1);
    expect(techniqueErrors('Look and steer where you want to go.', none)).toEqual([]);
  });

  it('no message contradicts the technique (no pumping, no braking in a rear skid, no steering away)', () => {
    const errors: string[] = [];
    for (const [path, text] of MESSAGES) {
      const entry = COACH_MESSAGE_SOURCES[path] as CoachMessageSource | undefined;
      for (const e of techniqueErrors(text, entry?.topics ?? [])) errors.push(`${path}: ${e}`);
    }
    expect(errors).toEqual([]);
  });

  it('tells the driver not to pump with ABS, and not to brake in a rear skid, where it matters', () => {
    expect(STRINGS.coach.drills.absStop.brief).toMatch(/do not pump/i);
    expect(STRINGS.coach.events.pumping).toMatch(/do not pump/i);
    expect(STRINGS.coach.drills.liftOff.brief).toMatch(/do not brake/i);
    expect(STRINGS.coach.checks.brakeReleasedInRearSkid).toMatch(/do not brake/i);
    expect(STRINGS.coach.drills.understeer.brief).toMatch(/do not add more steering/i);
  });

  it('points to ICBC and DriveBC at the end of a session', () => {
    const end = STRINGS.coach.endOfSession;
    expect(end.icbcUrl).toMatch(/^https:\/\/www\.icbc\.com\//);
    expect(end.driveBcUrl).toBe('https://www.drivebc.ca/');
    expect(end.lines.join(' ')).toMatch(/drivebc\.ca/i);
    expect(end.lines.join(' ')).toMatch(/ICBC/);
  });
});
