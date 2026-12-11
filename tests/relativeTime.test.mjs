import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Compiler } from 'inkjs/full';
import {
  extractRelativeTimeTokens,
  formatRelativeDate,
  interpolateRelativeTimes,
  isValidTimeFormat,
  parseRelativeTimeExpression,
  resolveRelativeDate,
} from '../src/engine/relativeTimeCore.mjs';
import { extractPlaceholders } from '../scripts/i18n-tools.mjs';
import { validateScenarios } from '../scripts/validate-scenarios.mjs';

// Fixed anchor: Friday, 2026-12-11 14:02:38 local time
const ANCHOR = new Date(2026, 11, 11, 14, 2, 38);

test('parses anchor and named days with precision inference', () => {
  assert.equal(parseRelativeTimeExpression('now').precision, 'time');
  assert.equal(parseRelativeTimeExpression('today').precision, 'date');
  assert.equal(parseRelativeTimeExpression('yesterday').precision, 'date');
  assert.equal(parseRelativeTimeExpression('tomorrow').precision, 'date');
  assert.equal(parseRelativeTimeExpression('day before yesterday').precision, 'date');
  assert.equal(parseRelativeTimeExpression('day after tomorrow').precision, 'date');

  assert.equal(
    interpolateRelativeTimes('@time(now)', { now: ANCHOR, locale: 'en' }),
    '14:02'
  );
  assert.equal(
    interpolateRelativeTimes('@time(yesterday, iso_date)', { now: ANCHOR }),
    '2026-12-10'
  );
  assert.equal(
    interpolateRelativeTimes('@time(day before yesterday, iso_date)', { now: ANCHOR }),
    '2026-12-09'
  );
  assert.equal(
    interpolateRelativeTimes('@time(day after tomorrow, iso_date)', { now: ANCHOR }),
    '2026-12-13'
  );
});

test('resolves weekday shifts strictly past and future', () => {
  // ANCHOR is Friday 2026-12-11
  assert.equal(
    interpolateRelativeTimes('@time(last friday, iso_date)', { now: ANCHOR }),
    '2026-12-04'
  );
  assert.equal(
    interpolateRelativeTimes('@time(next friday, iso_date)', { now: ANCHOR }),
    '2026-12-18'
  );
  assert.equal(
    interpolateRelativeTimes('@time(last Mon, iso_date)', { now: ANCHOR }),
    '2026-12-07'
  );
  assert.equal(
    interpolateRelativeTimes('@time(next sunday at 08:15, iso_datetime)', { now: ANCHOR }),
    '2026-12-13 08:15'
  );
});

test('resolves "at HH:MM[:SS] [am|pm]" clauses on date-level expressions', () => {
  assert.equal(
    interpolateRelativeTimes('@time(yesterday at 21:01, iso_datetime)', { now: ANCHOR }),
    '2026-12-10 21:01'
  );
  assert.equal(
    interpolateRelativeTimes('@time(yesterday at 9:05 pm, iso_datetime)', { now: ANCHOR }),
    '2026-12-10 21:05'
  );
  assert.equal(
    interpolateRelativeTimes('@time(today at 12:00 am, iso_datetime)', { now: ANCHOR }),
    '2026-12-11 00:00'
  );
  assert.equal(
    interpolateRelativeTimes('@time(2 days ago at 08:30:45, iso_datetime_sec)', {
      now: ANCHOR,
    }),
    '2026-12-09 08:30:45'
  );
  assert.equal(
    parseRelativeTimeExpression('yesterday at 21:01').precision,
    'datetime'
  );
  assert.equal(
    parseRelativeTimeExpression('yesterday at 21:01:30').precision,
    'datetime_sec'
  );
});

test('resolves natural past and future offsets including compound units', () => {
  assert.equal(
    interpolateRelativeTimes('@time(2 hours ago)', { now: ANCHOR }),
    '12:02'
  );
  assert.equal(
    interpolateRelativeTimes('@time(an hour ago)', { now: ANCHOR }),
    '13:02'
  );
  assert.equal(
    interpolateRelativeTimes('@time(1 hour and 30 minutes ago)', { now: ANCHOR }),
    '12:32'
  );
  assert.equal(
    interpolateRelativeTimes('@time(30 seconds ago)', { now: ANCHOR }),
    '14:02:08'
  );
  assert.equal(
    interpolateRelativeTimes('@time(in 15 minutes)', { now: ANCHOR }),
    '14:17'
  );
  assert.equal(
    interpolateRelativeTimes('@time(2 days from now, iso_date)', { now: ANCHOR }),
    '2026-12-13'
  );
  assert.equal(
    interpolateRelativeTimes('@time(3 days ago, iso_date)', { now: ANCHOR }),
    '2026-12-08'
  );
  assert.equal(
    interpolateRelativeTimes('@time(2 weeks ago, iso_date)', { now: ANCHOR }),
    '2026-11-27'
  );
});

test('resolves mission T-/T+ and compact signed offsets', () => {
  assert.equal(
    interpolateRelativeTimes('@time(T-00:01:04)', { now: ANCHOR }),
    '14:01:34'
  );
  assert.equal(
    interpolateRelativeTimes('@time(T+01:30:00)', { now: ANCHOR }),
    '15:32:38'
  );
  assert.equal(
    interpolateRelativeTimes('@time(T-00:45)', { now: ANCHOR }),
    '13:17'
  );
  assert.equal(
    interpolateRelativeTimes('@time(T0)', { now: ANCHOR }),
    '14:02'
  );
  assert.equal(
    interpolateRelativeTimes('@time(T-2h30m)', { now: ANCHOR }),
    '11:32'
  );
  assert.equal(
    interpolateRelativeTimes('@time(-1d at 21:01, iso_datetime)', { now: ANCHOR }),
    '2026-12-10 21:01'
  );
  assert.equal(
    interpolateRelativeTimes('@time(+30m)', { now: ANCHOR }),
    '14:32'
  );
  assert.equal(
    interpolateRelativeTimes('@time(-1mo, iso_date)', { now: ANCHOR }),
    '2026-11-11'
  );
});

test('handles calendar edge cases (month-end clamping, leap years, year rollover)', () => {
  const mar31 = new Date(2025, 2, 31, 10, 0, 0);
  const resolvedNonLeap = resolveRelativeDate('1 month ago', mar31);
  assert.equal(formatRelativeDate(resolvedNonLeap, 'iso_date'), '2025-02-28');

  const mar31Leap = new Date(2024, 2, 31, 10, 0, 0);
  const resolvedLeap = resolveRelativeDate('1 month ago', mar31Leap);
  assert.equal(formatRelativeDate(resolvedLeap, 'iso_date'), '2024-02-29');

  const dec31 = new Date(2026, 11, 31, 23, 30, 0);
  assert.equal(
    interpolateRelativeTimes('@time(tomorrow, iso_date)', { now: dec31 }),
    '2027-01-01'
  );
  assert.equal(
    interpolateRelativeTimes('@time(in 1 hour, iso_datetime)', { now: dec31 }),
    '2027-01-01 00:30'
  );
});

test('formats localized defaults, presets, custom patterns, and scenario defaults', () => {
  const enYesterday = interpolateRelativeTimes('@time(yesterday)', {
    now: ANCHOR,
    locale: 'en',
  });
  const nlYesterday = interpolateRelativeTimes('@time(yesterday)', {
    now: ANCHOR,
    locale: 'nl',
  });
  assert.match(enYesterday, /Dec/i);
  assert.match(nlYesterday, /dec/i);

  assert.equal(
    interpolateRelativeTimes('@time(now, time_12)', { now: ANCHOR }),
    '02:02 PM'
  );
  assert.equal(
    interpolateRelativeTimes('@time(yesterday at 21:01, iso)', { now: ANCHOR }),
    '2026-12-10T21:01:00'
  );
  assert.equal(
    interpolateRelativeTimes('@time(yesterday at 21:01, YYYY-MM-DD [at] HH:mm)', {
      now: ANCHOR,
    }),
    '2026-12-10 at 21:01'
  );
  assert.equal(
    interpolateRelativeTimes('@time(yesterday, ddd, D MMM)', {
      now: ANCHOR,
      locale: 'en',
    }),
    'Thu, 10 Dec'
  );
  assert.equal(
    interpolateRelativeTimes('@time(yesterday) · @time(T-00:01:04)', {
      now: ANCHOR,
      locale: 'en',
      formats: {
        date: 'iso_date',
        timeSec: 'HH:mm:ss',
      },
    }),
    '2026-12-10 · 14:01:34'
  );
});

test('rejects invalid expressions and leaves unrecognized tokens intact', () => {
  assert.equal(parseRelativeTimeExpression('').ok, false);
  assert.equal(parseRelativeTimeExpression('last funday').ok, false);
  assert.equal(parseRelativeTimeExpression('now at 21:01').ok, false);
  assert.equal(parseRelativeTimeExpression('2 hours ago at 21:01').ok, false);
  assert.equal(parseRelativeTimeExpression('yesterday at 25:00').ok, false);
  assert.equal(parseRelativeTimeExpression('T-00:99:00').ok, false);

  assert.equal(isValidTimeFormat('date'), true);
  assert.equal(isValidTimeFormat('YYYY-MM-DD'), true);
  assert.equal(isValidTimeFormat('[only literal]'), false);
  assert.equal(isValidTimeFormat('nonsense'), false);

  const raw = 'Bad @time(last funday) and @time(yesterday, invalidfmt) and @time(T-00:01:04)';
  assert.equal(
    interpolateRelativeTimes(raw, { now: ANCHOR }),
    'Bad @time(last funday) and @time(yesterday, invalidfmt) and 14:01:34'
  );
});

test('extractPlaceholders normalizes @time expressions across locales', () => {
  const enSrc = 'Saw badge @time(yesterday at 21:01) near `@time(T-00:01:04)`';
  const nlTr = 'Pasje gezien @time(YESTERDAY   at 21:01, DD-MM-YYYY HH:mm) rond `@time(t-00:01:04, HH:mm:ss)`';
  assert.deepEqual(extractPlaceholders(enSrc), extractPlaceholders(nlTr));
  assert.equal(extractRelativeTimeTokens(enSrc).length, 2);
});

test('inkjs compiles @time(...) in dialogue, backticks, choices, and tags', () => {
  const inkSource = `
VAR player_name = "Alex"

-> start

=== start ===
# CHANNEL: chat
# SENDER: guide
# SET_TIME: now
# SET_DAY: @time(today, dddd · D MMM YYYY)
# NOTE_ADD: Shift Log \\| content: Checked @time(yesterday at 21:01)
Alert triggered at \`@time(T-00:01:04)\` for {player_name}.
# CHANNEL: email
# SENDER: elena
# SUBJECT: Door event @time(2 hours ago)
Please review the log from @time(yesterday).

+ [Check entry from @time(yesterday at 21:01)]
    -> done
+ [Compare with @time(2 hours ago)]
    -> done

=== done ===
Done.
-> END
`;
  const story = new Compiler(inkSource).Compile();
  const line1 = story.Continue().trim();
  const tags1 = story.currentTags;
  const line2 = story.Continue().trim();
  const tags2 = story.currentTags;
  const choices = story.currentChoices.map((c) => c.text);

  assert.equal(line1, 'Alert triggered at `@time(T-00:01:04)` for Alex.');
  assert.ok(tags1.includes('SET_TIME: now'));
  assert.ok(tags1.includes('SET_DAY: @time(today, dddd · D MMM YYYY)'));
  assert.equal(line2, 'Please review the log from @time(yesterday).');
  assert.ok(tags2.includes('SUBJECT: Door event @time(2 hours ago)'));
  assert.deepEqual(choices, [
    'Check entry from @time(yesterday at 21:01)',
    'Compare with @time(2 hours ago)',
  ]);
});

test('validateScenarios accepts startTime "now" and catches invalid @time tokens', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-reltime-'));
  try {
    const validDir = path.join(tmpRoot, 'valid_case');
    fs.mkdirSync(path.join(validDir, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'index.json'),
      JSON.stringify([{ id: 'valid_case', title: 'Valid' }])
    );
    fs.writeFileSync(
      path.join(validDir, 'scenario.json'),
      JSON.stringify({
        id: 'valid_case',
        title: 'Valid Relative Time Scenario',
        subtitle: 'Live Test',
        description: 'Testing startTime now',
        locale: 'en',
        startTime: 'now',
        startDate: 'today',
        liveClock: true,
        timeFormats: { date: 'iso_date', timeSec: 'HH:mm:ss' },
        dayLabel: '@time(today, dddd · D MMM YYYY)',
        storyFile: 'story.ink',
        contacts: [
          {
            id: 'guide',
            name: 'Guide',
            role: 'Ops',
            email: 'guide@local',
            avatarColor: '#000',
            avatarInitials: 'G',
          },
        ],
        files: [
          {
            path: 'docs/log.md',
            name: 'Log.md',
            folder: 'Documents',
            kind: 'markdown',
            unlockedByDefault: true,
          },
        ],
        initialNotes: [
          {
            id: 'init',
            title: 'Shift @time(today, iso_date)',
            content: 'Started at @time(now)',
            updatedAt: '@time(now)',
          },
        ],
      })
    );
    fs.writeFileSync(
      path.join(validDir, 'docs', 'log.md'),
      '# Log\nEvent at @time(yesterday at 21:01) and @time(T-00:01:04)\n'
    );
    fs.writeFileSync(
      path.join(validDir, 'story.ink'),
      '-> start\n=== start ===\n# CHANNEL: chat\n# SENDER: guide\n# SET_TIME: now\nChecked @time(2 hours ago).\n-> END\n'
    );

    const okResult = validateScenarios(tmpRoot);
    assert.equal(okResult.ok, true, okResult.errors.join('\n'));

    // Introduce invalid @time expression, bad format, and invalid startDate
    fs.writeFileSync(
      path.join(validDir, 'docs', 'log.md'),
      '# Log\nBad @time(last funday) and @time(yesterday, badfmt)\n'
    );
    fs.writeFileSync(
      path.join(validDir, 'story.ink'),
      '-> start\n=== start ===\n# CHANNEL: chat\n# SENDER: guide\nChecked @time(not_a_time).\n-> END\n'
    );

    const errResult = validateScenarios(tmpRoot);
    assert.equal(errResult.ok, false);
    assert.ok(errResult.errors.some((e) => e.includes('docs/log.md') && e.includes('last funday')));
    assert.ok(errResult.errors.some((e) => e.includes('docs/log.md') && e.includes('badfmt')));
    assert.ok(errResult.errors.some((e) => e.includes('story.ink:5') && e.includes('not_a_time')));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
