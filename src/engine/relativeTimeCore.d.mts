export type RelativeTimePrecision =
  | 'date'
  | 'time'
  | 'time_sec'
  | 'datetime'
  | 'datetime_sec';

export interface RelativeTimeAtClause {
  hours: number;
  minutes: number;
  seconds: number;
  hasSeconds: boolean;
}

export interface RelativeTimeOffsetSpec {
  years: number;
  months: number;
  weeks: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  weekdayShift: { direction: -1 | 1; weekday: number } | null;
  at: RelativeTimeAtClause | null;
}

export type ParsedRelativeTime =
  | {
      ok: true;
      spec: RelativeTimeOffsetSpec;
      precision: RelativeTimePrecision;
      normalized: string;
    }
  | {
      ok: false;
      error: string;
    };

export interface ExtractedRelativeTimeToken {
  raw: string;
  inner: string;
  expr: string;
  format?: string;
  index: number;
}

export interface RelativeTimeFormatDefaults {
  date?: string;
  time?: string;
  timeSec?: string;
  dateTime?: string;
  dateTimeSec?: string;
}

export interface RelativeTimeInterpolationContext {
  now: Date | number;
  locale?: string;
  formats?: RelativeTimeFormatDefaults;
}

export const RELATIVE_TIME_TOKEN_RE: RegExp;
export const TIME_FORMAT_PRESETS: Set<string>;

export function extractRelativeTimeTokens(text: string): ExtractedRelativeTimeToken[];
export function parseRelativeTimeExpression(rawExpr: string): ParsedRelativeTime;
export function isValidTimeFormat(format: string): boolean;
export function resolveRelativeDate(
  parsedOrExpr: string | ParsedRelativeTime,
  anchorNow: Date | number
): Date;
export function formatRelativeDate(
  date: Date,
  format: string,
  locale?: string
): string;
export function interpolateRelativeTimes(
  text: string,
  ctx: RelativeTimeInterpolationContext
): string;
