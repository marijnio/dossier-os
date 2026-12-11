export const RELATIVE_TIME_TOKEN_RE = /@time\(([^()\r\n]+)\)/g;

export const TIME_FORMAT_PRESETS = new Set([
  'date',
  'date_long',
  'date_short',
  'weekday',
  'weekday_short',
  'weekday_date',
  'time',
  'time_sec',
  'time_12',
  'datetime',
  'datetime_sec',
  'iso',
  'iso_date',
  'iso_datetime',
  'iso_datetime_sec',
]);

const CUSTOM_FORMAT_TOKEN_RE =
  /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|H|hh|h|mm|m|ss|s|A|a/g;

const WEEKDAY_MAP = new Map([
  ['sunday', 0],
  ['sun', 0],
  ['monday', 1],
  ['mon', 1],
  ['tuesday', 2],
  ['tue', 2],
  ['tues', 2],
  ['wednesday', 3],
  ['wed', 3],
  ['thursday', 4],
  ['thu', 4],
  ['thur', 4],
  ['thurs', 4],
  ['friday', 5],
  ['fri', 5],
  ['saturday', 6],
  ['sat', 6],
]);

const WEEKDAY_CANONICAL = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

const UNIT_MAP = new Map([
  ['y', 'years'],
  ['yr', 'years'],
  ['yrs', 'years'],
  ['year', 'years'],
  ['years', 'years'],
  ['mo', 'months'],
  ['month', 'months'],
  ['months', 'months'],
  ['w', 'weeks'],
  ['wk', 'weeks'],
  ['wks', 'weeks'],
  ['week', 'weeks'],
  ['weeks', 'weeks'],
  ['d', 'days'],
  ['day', 'days'],
  ['days', 'days'],
  ['h', 'hours'],
  ['hr', 'hours'],
  ['hrs', 'hours'],
  ['hour', 'hours'],
  ['hours', 'hours'],
  ['m', 'minutes'],
  ['min', 'minutes'],
  ['mins', 'minutes'],
  ['minute', 'minutes'],
  ['minutes', 'minutes'],
  ['s', 'seconds'],
  ['sec', 'seconds'],
  ['secs', 'seconds'],
  ['second', 'seconds'],
  ['seconds', 'seconds'],
]);

const NATURAL_CHUNK_RE =
  /\b(?:(a|an)\s+|(\d+)\s*)(years?|yrs?|y|months?|mo|weeks?|wks?|w|days?|d|hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)\b/gi;

const COMPACT_CHUNK_RE =
  /(\d+)\s*(years?|yrs?|y|months?|mo|weeks?|wks?|w|days?|d|hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)/gi;

const AT_TIME_CLAUSE_RE =
  /^(.*?)\s+at\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(am|pm))?$/i;

function pad2(n) {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function emptyOffsetSpec() {
  return {
    years: 0,
    months: 0,
    weeks: 0,
    days: 0,
    hours: 0,
    minutes: 0,
    seconds: 0,
    weekdayShift: null,
    at: null,
  };
}

function parseAtTimeClause(rawExpr) {
  const match = AT_TIME_CLAUSE_RE.exec(rawExpr);
  if (!match) {
    return { base: rawExpr, at: null, error: null };
  }

  const base = match[1].trim();
  if (!base) {
    return { base: rawExpr, at: null, error: 'Missing date expression before "at"' };
  }

  let hours = Number(match[2]);
  const minutes = Number(match[3]);
  const hasSeconds = match[4] !== undefined;
  const seconds = hasSeconds ? Number(match[4]) : 0;
  const meridiem = match[5] ? match[5].toLowerCase() : null;

  if (meridiem) {
    if (hours < 1 || hours > 12) {
      return { base, at: null, error: `Invalid 12-hour value "${match[2]}" in "at" clause` };
    }
    if (meridiem === 'am') {
      hours = hours === 12 ? 0 : hours;
    } else {
      hours = hours === 12 ? 12 : hours + 12;
    }
  } else if (hours < 0 || hours > 23) {
    return { base, at: null, error: `Invalid 24-hour value "${match[2]}" in "at" clause` };
  }

  if (minutes < 0 || minutes > 59) {
    return { base, at: null, error: `Invalid minute value "${match[3]}" in "at" clause` };
  }
  if (seconds < 0 || seconds > 59) {
    return { base, at: null, error: `Invalid second value "${match[4]}" in "at" clause` };
  }

  return {
    base,
    at: { hours, minutes, seconds, hasSeconds },
    error: null,
  };
}

function parseNaturalChunks(rawChunks, sign) {
  const spec = emptyOffsetSpec();
  let lastIndex = 0;
  let count = 0;
  let hasDateUnits = false;
  let hasTimeUnits = false;
  let hasSecondsUnit = false;
  const normalizedParts = [];

  NATURAL_CHUNK_RE.lastIndex = 0;
  let match;
  while ((match = NATURAL_CHUNK_RE.exec(rawChunks)) !== null) {
    const gap = rawChunks.slice(lastIndex, match.index).trim();
    if (gap && !/^(?:,|and|,?\s*and)$/i.test(gap)) {
      return null;
    }

    const isWordArticle = Boolean(match[1]);
    const qty = isWordArticle ? 1 : Number.parseInt(match[2], 10);
    const unitKey = UNIT_MAP.get(match[3].toLowerCase());
    if (!Number.isFinite(qty) || !unitKey) return null;

    spec[unitKey] += sign * qty;
    if (unitKey === 'years' || unitKey === 'months' || unitKey === 'weeks' || unitKey === 'days') {
      hasDateUnits = true;
    } else {
      hasTimeUnits = true;
      if (unitKey === 'seconds') hasSecondsUnit = true;
    }
    normalizedParts.push(`${qty}${unitKey}`);
    lastIndex = NATURAL_CHUNK_RE.lastIndex;
    count += 1;
  }

  if (count === 0) return null;
  if (rawChunks.slice(lastIndex).trim() !== '') return null;

  return { spec, hasDateUnits, hasTimeUnits, hasSecondsUnit, normalizedParts };
}

function parseCompactChunks(rawChunks, sign) {
  const spec = emptyOffsetSpec();
  let lastIndex = 0;
  let count = 0;
  let hasDateUnits = false;
  let hasTimeUnits = false;
  let hasSecondsUnit = false;
  const normalizedParts = [];

  COMPACT_CHUNK_RE.lastIndex = 0;
  let match;
  while ((match = COMPACT_CHUNK_RE.exec(rawChunks)) !== null) {
    const gap = rawChunks.slice(lastIndex, match.index).trim();
    if (gap !== '') return null;

    const qty = Number.parseInt(match[1], 10);
    const unitKey = UNIT_MAP.get(match[2].toLowerCase());
    if (!Number.isFinite(qty) || !unitKey) return null;

    spec[unitKey] += sign * qty;
    if (unitKey === 'years' || unitKey === 'months' || unitKey === 'weeks' || unitKey === 'days') {
      hasDateUnits = true;
    } else {
      hasTimeUnits = true;
      if (unitKey === 'seconds') hasSecondsUnit = true;
    }
    normalizedParts.push(`${qty}${unitKey}`);
    lastIndex = COMPACT_CHUNK_RE.lastIndex;
    count += 1;
  }

  if (count === 0) return null;
  if (rawChunks.slice(lastIndex).trim() !== '') return null;

  return { spec, hasDateUnits, hasTimeUnits, hasSecondsUnit, normalizedParts };
}

function inferOffsetPrecision(spec, hasDateUnits, hasTimeUnits, hasSecondsUnit) {
  if (hasDateUnits && hasTimeUnits) {
    return hasSecondsUnit ? 'datetime_sec' : 'datetime';
  }
  if (hasDateUnits) {
    return 'date';
  }
  const totalSec =
    Math.abs(spec.hours) * 3600 +
    Math.abs(spec.minutes) * 60 +
    Math.abs(spec.seconds);
  if (totalSec >= 86400) {
    return hasSecondsUnit ? 'datetime_sec' : 'datetime';
  }
  return hasSecondsUnit ? 'time_sec' : 'time';
}

export function extractRelativeTimeTokens(text) {
  if (!text || typeof text !== 'string' || !text.includes('@time(')) {
    return [];
  }

  const tokens = [];
  const regex = new RegExp(RELATIVE_TIME_TOKEN_RE.source, 'g');
  let match;
  while ((match = regex.exec(text)) !== null) {
    const inner = match[1];
    const commaIdx = inner.indexOf(',');
    const expr = (commaIdx === -1 ? inner : inner.slice(0, commaIdx)).trim();
    const format = commaIdx === -1 ? undefined : inner.slice(commaIdx + 1).trim() || undefined;
    tokens.push({
      raw: match[0],
      inner,
      expr,
      format,
      index: match.index,
    });
  }
  return tokens;
}

export function parseRelativeTimeExpression(rawExpr) {
  if (typeof rawExpr !== 'string') {
    return { ok: false, error: 'Relative time expression must be a string' };
  }

  const collapsed = rawExpr.trim().replace(/\s+/g, ' ');
  if (!collapsed) {
    return { ok: false, error: 'Empty relative time expression' };
  }

  const { base, at, error: atError } = parseAtTimeClause(collapsed);
  if (atError) {
    return { ok: false, error: atError };
  }

  const lowerBase = base.toLowerCase();
  const atNorm = at
    ? ` at ${pad2(at.hours)}:${pad2(at.minutes)}${at.hasSeconds ? `:${pad2(at.seconds)}` : ''}`
    : '';
  const atPrecision = at ? (at.hasSeconds ? 'datetime_sec' : 'datetime') : 'date';

  // 1. Anchor: now
  if (lowerBase === 'now') {
    if (at) {
      return { ok: false, error: '"at" time-of-day cannot be combined with "now"' };
    }
    return {
      ok: true,
      spec: emptyOffsetSpec(),
      precision: 'time',
      normalized: 'now',
    };
  }

  // 2. Named days
  const namedDays = {
    today: 0,
    yesterday: -1,
    tomorrow: 1,
    'day before yesterday': -2,
    'day after tomorrow': 2,
  };
  if (Object.prototype.hasOwnProperty.call(namedDays, lowerBase)) {
    const spec = emptyOffsetSpec();
    spec.days = namedDays[lowerBase];
    spec.at = at;
    return {
      ok: true,
      spec,
      precision: atPrecision,
      normalized: `${lowerBase}${atNorm}`,
    };
  }

  // 3. Weekdays: last <weekday> / next <weekday>
  const weekdayMatch = /^(last|next)\s+([a-z]+)$/i.exec(lowerBase);
  if (weekdayMatch) {
    const dir = weekdayMatch[1].toLowerCase() === 'last' ? -1 : 1;
    const targetWeekday = WEEKDAY_MAP.get(weekdayMatch[2].toLowerCase());
    if (targetWeekday !== undefined) {
      const spec = emptyOffsetSpec();
      spec.weekdayShift = { direction: dir, weekday: targetWeekday };
      spec.at = at;
      const canonDay = WEEKDAY_CANONICAL[targetWeekday];
      return {
        ok: true,
        spec,
        precision: atPrecision,
        normalized: `${dir === -1 ? 'last' : 'next'} ${canonDay}${atNorm}`,
      };
    }
  }

  // 4. Natural offsets: `<chunks> ago`, `in <chunks>`, `<chunks> from now`
  const agoMatch = /^(.+?)\s+ago$/i.exec(lowerBase);
  if (agoMatch) {
    const parsed = parseNaturalChunks(agoMatch[1], -1);
    if (parsed) {
      if (at && parsed.hasTimeUnits) {
        return {
          ok: false,
          error: '"at" time-of-day can only be combined with date-level offsets',
        };
      }
      parsed.spec.at = at;
      const precision = at
        ? atPrecision
        : inferOffsetPrecision(
            parsed.spec,
            parsed.hasDateUnits,
            parsed.hasTimeUnits,
            parsed.hasSecondsUnit
          );
      return {
        ok: true,
        spec: parsed.spec,
        precision,
        normalized: `-${parsed.normalizedParts.join(' ')}${atNorm}`,
      };
    }
  }

  const inMatch = /^in\s+(.+)$/i.exec(lowerBase);
  const fromNowMatch = /^(.+?)\s+from now$/i.exec(lowerBase);
  const futureBody = inMatch?.[1] ?? fromNowMatch?.[1];
  if (futureBody) {
    const parsed = parseNaturalChunks(futureBody, 1);
    if (parsed) {
      if (at && parsed.hasTimeUnits) {
        return {
          ok: false,
          error: '"at" time-of-day can only be combined with date-level offsets',
        };
      }
      parsed.spec.at = at;
      const precision = at
        ? atPrecision
        : inferOffsetPrecision(
            parsed.spec,
            parsed.hasDateUnits,
            parsed.hasTimeUnits,
            parsed.hasSecondsUnit
          );
      return {
        ok: true,
        spec: parsed.spec,
        precision,
        normalized: `+${parsed.normalizedParts.join(' ')}${atNorm}`,
      };
    }
  }

  // 5. Mission / signed offsets: T0, T-0, T+0
  if (/^t(?:[+-])?0$/i.test(lowerBase)) {
    if (at) {
      return { ok: false, error: '"at" time-of-day cannot be combined with "T0"' };
    }
    return {
      ok: true,
      spec: emptyOffsetSpec(),
      precision: 'time',
      normalized: 't0',
    };
  }

  // T-HH:MM[:SS] or T+HH:MM[:SS]
  const missionClockMatch = /^t([+-])(\d+):(\d{2})(?::(\d{2}))?$/i.exec(lowerBase);
  if (missionClockMatch) {
    if (at) {
      return {
        ok: false,
        error: '"at" time-of-day cannot be combined with clock offset',
      };
    }
    const sign = missionClockMatch[1] === '-' ? -1 : 1;
    const hours = Number.parseInt(missionClockMatch[2], 10);
    const minutes = Number.parseInt(missionClockMatch[3], 10);
    const hasSeconds = missionClockMatch[4] !== undefined;
    const seconds = hasSeconds ? Number.parseInt(missionClockMatch[4], 10) : 0;

    if (minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
      return { ok: false, error: `Invalid mission time offset "${base}"` };
    }

    const spec = emptyOffsetSpec();
    spec.hours = sign * hours;
    spec.minutes = sign * minutes;
    spec.seconds = sign * seconds;

    const precision = inferOffsetPrecision(spec, false, true, hasSeconds);
    const signChar = sign === -1 ? '-' : '+';
    const hhStr = missionClockMatch[2].length >= 2 ? missionClockMatch[2] : pad2(hours);
    const norm = `t${signChar}${hhStr}:${pad2(minutes)}${hasSeconds ? `:${pad2(seconds)}` : ''}`;

    return {
      ok: true,
      spec,
      precision,
      normalized: norm,
    };
  }

  // Compact signed unit offsets: T-2h30m, T+45m, T-1d, -30m, +2h
  const compactMatch = /^(?:t)?([+-])\s*(.+)$/i.exec(lowerBase);
  if (compactMatch) {
    const sign = compactMatch[1] === '-' ? -1 : 1;
    const parsed = parseCompactChunks(compactMatch[2], sign);
    if (parsed) {
      if (at && parsed.hasTimeUnits) {
        return {
          ok: false,
          error: '"at" time-of-day can only be combined with date-level offsets',
        };
      }
      parsed.spec.at = at;
      const precision = at
        ? atPrecision
        : inferOffsetPrecision(
            parsed.spec,
            parsed.hasDateUnits,
            parsed.hasTimeUnits,
            parsed.hasSecondsUnit
          );
      const signChar = sign === -1 ? '-' : '+';
      return {
        ok: true,
        spec: parsed.spec,
        precision,
        normalized: `${signChar}${parsed.normalizedParts.join(' ')}${atNorm}`,
      };
    }
  }

  return { ok: false, error: `Unrecognized relative time expression "${rawExpr}"` };
}

export function isValidTimeFormat(format) {
  if (typeof format !== 'string') return false;
  const trimmed = format.trim();
  if (!trimmed) return false;
  if (TIME_FORMAT_PRESETS.has(trimmed.toLowerCase())) {
    return true;
  }

  let hasToken = false;
  const regex = new RegExp(CUSTOM_FORMAT_TOKEN_RE.source, 'g');
  const remainder = trimmed.replace(regex, (_full, escapedLiteral) => {
    if (escapedLiteral === undefined) {
      hasToken = true;
    }
    return '';
  });
  return hasToken && !/[A-Za-z]/.test(remainder);
}

export function resolveRelativeDate(parsedOrExpr, anchorNow) {
  const parsed =
    typeof parsedOrExpr === 'string'
      ? parseRelativeTimeExpression(parsedOrExpr)
      : parsedOrExpr;

  if (!parsed || !parsed.ok) {
    throw new Error(parsed?.error || 'Invalid relative time expression');
  }

  const baseMs = anchorNow instanceof Date ? anchorNow.getTime() : Number(anchorNow);
  const resolved = new Date(Number.isFinite(baseMs) ? baseMs : Date.now());
  const { spec } = parsed;

  // Apply calendar shifts (years, months with end-of-month clamping, weeks, days)
  if (spec.years !== 0 || spec.months !== 0) {
    const origDay = resolved.getDate();
    resolved.setDate(1);
    if (spec.years !== 0) {
      resolved.setFullYear(resolved.getFullYear() + spec.years);
    }
    if (spec.months !== 0) {
      resolved.setMonth(resolved.getMonth() + spec.months);
    }
    const maxDayInMonth = new Date(
      resolved.getFullYear(),
      resolved.getMonth() + 1,
      0
    ).getDate();
    resolved.setDate(Math.min(origDay, maxDayInMonth));
  }

  const totalDays = spec.weeks * 7 + spec.days;
  if (totalDays !== 0) {
    resolved.setDate(resolved.getDate() + totalDays);
  }

  if (spec.weekdayShift) {
    const currentDay = resolved.getDay();
    const target = spec.weekdayShift.weekday;
    let delta;
    if (spec.weekdayShift.direction === -1) {
      delta = -((currentDay - target + 7) % 7 || 7);
    } else {
      delta = (target - currentDay + 7) % 7 || 7;
    }
    resolved.setDate(resolved.getDate() + delta);
  }

  if (spec.at) {
    resolved.setHours(spec.at.hours, spec.at.minutes, spec.at.seconds, 0);
  }

  const deltaMs =
    spec.hours * 3_600_000 + spec.minutes * 60_000 + spec.seconds * 1_000;
  if (deltaMs !== 0) {
    return new Date(resolved.getTime() + deltaMs);
  }

  return resolved;
}

function safeIntlFormat(date, locale, options) {
  const loc = typeof locale === 'string' && locale.trim() ? locale.trim() : 'en';
  try {
    return new Intl.DateTimeFormat(loc, options).format(date);
  } catch {
    return new Intl.DateTimeFormat('en', options).format(date);
  }
}

function formatIsoLocalDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatPreset(date, preset, locale) {
  const hours24 = date.getHours();
  const mins = date.getMinutes();
  const secs = date.getSeconds();
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const ampm = hours24 >= 12 ? 'PM' : 'AM';

  switch (preset) {
    case 'date':
      return safeIntlFormat(date, locale, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    case 'date_long':
      return safeIntlFormat(date, locale, {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    case 'date_short':
      return safeIntlFormat(date, locale, {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
    case 'weekday':
      return safeIntlFormat(date, locale, { weekday: 'long' });
    case 'weekday_short':
      return safeIntlFormat(date, locale, { weekday: 'short' });
    case 'weekday_date':
      return safeIntlFormat(date, locale, {
        weekday: 'long',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    case 'time':
      return `${pad2(hours24)}:${pad2(mins)}`;
    case 'time_sec':
      return `${pad2(hours24)}:${pad2(mins)}:${pad2(secs)}`;
    case 'time_12':
      return `${pad2(hours12)}:${pad2(mins)} ${ampm}`;
    case 'datetime':
      return `${formatPreset(date, 'date', locale)} ${pad2(hours24)}:${pad2(mins)}`;
    case 'datetime_sec':
      return `${formatPreset(date, 'date', locale)} ${pad2(hours24)}:${pad2(mins)}:${pad2(secs)}`;
    case 'iso_date':
      return formatIsoLocalDate(date);
    case 'iso_datetime':
      return `${formatIsoLocalDate(date)} ${pad2(hours24)}:${pad2(mins)}`;
    case 'iso_datetime_sec':
      return `${formatIsoLocalDate(date)} ${pad2(hours24)}:${pad2(mins)}:${pad2(secs)}`;
    case 'iso':
    default:
      return `${formatIsoLocalDate(date)}T${pad2(hours24)}:${pad2(mins)}:${pad2(secs)}`;
  }
}

export function formatRelativeDate(date, format, locale = 'en') {
  const fmt = (format || 'datetime').trim();
  const lowerFmt = fmt.toLowerCase();
  if (TIME_FORMAT_PRESETS.has(lowerFmt)) {
    return formatPreset(date, lowerFmt, locale);
  }

  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours24 = date.getHours();
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const mins = date.getMinutes();
  const secs = date.getSeconds();
  const ampmUpper = hours24 >= 12 ? 'PM' : 'AM';

  const regex = new RegExp(CUSTOM_FORMAT_TOKEN_RE.source, 'g');
  return fmt.replace(regex, (token, escapedLiteral) => {
    if (escapedLiteral !== undefined) {
      return escapedLiteral;
    }
    switch (token) {
      case 'YYYY':
        return String(year);
      case 'YY':
        return pad2(year % 100);
      case 'MMMM':
        return safeIntlFormat(date, locale, { month: 'long' });
      case 'MMM':
        return safeIntlFormat(date, locale, { month: 'short' });
      case 'MM':
        return pad2(month);
      case 'M':
        return String(month);
      case 'dddd':
        return safeIntlFormat(date, locale, { weekday: 'long' });
      case 'ddd':
        return safeIntlFormat(date, locale, { weekday: 'short' });
      case 'DD':
        return pad2(day);
      case 'D':
        return String(day);
      case 'HH':
        return pad2(hours24);
      case 'H':
        return String(hours24);
      case 'hh':
        return pad2(hours12);
      case 'h':
        return String(hours12);
      case 'mm':
        return pad2(mins);
      case 'm':
        return String(mins);
      case 'ss':
        return pad2(secs);
      case 's':
        return String(secs);
      case 'A':
        return ampmUpper;
      case 'a':
        return ampmUpper.toLowerCase();
      default:
        return token;
    }
  });
}

function getScenarioFormatForPrecision(formats, precision) {
  if (!formats) return undefined;
  switch (precision) {
    case 'date':
      return formats.date;
    case 'time':
      return formats.time;
    case 'time_sec':
      return formats.timeSec;
    case 'datetime':
      return formats.dateTime;
    case 'datetime_sec':
      return formats.dateTimeSec;
    default:
      return undefined;
  }
}

export function interpolateRelativeTimes(text, ctx) {
  if (!text || typeof text !== 'string' || !text.includes('@time(') || !ctx) {
    return text;
  }

  const locale = ctx.locale || 'en';
  const regex = new RegExp(RELATIVE_TIME_TOKEN_RE.source, 'g');
  return text.replace(regex, (fullMatch, inner) => {
    const commaIdx = inner.indexOf(',');
    const expr = (commaIdx === -1 ? inner : inner.slice(0, commaIdx)).trim();
    const explicitFormat =
      commaIdx === -1 ? undefined : inner.slice(commaIdx + 1).trim() || undefined;

    const parsed = parseRelativeTimeExpression(expr);
    if (!parsed.ok) {
      return fullMatch;
    }

    const format =
      explicitFormat ??
      getScenarioFormatForPrecision(ctx.formats, parsed.precision) ??
      parsed.precision;

    if (!isValidTimeFormat(format)) {
      return fullMatch;
    }

    const resolvedDate = resolveRelativeDate(parsed, ctx.now);
    return formatRelativeDate(resolvedDate, format, locale);
  });
}
