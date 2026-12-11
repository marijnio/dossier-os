import type { ScenarioTimeFormats } from '../types/scenario';
import {
  extractRelativeTimeTokens,
  formatRelativeDate,
  interpolateRelativeTimes,
  isValidTimeFormat,
  parseRelativeTimeExpression,
  RELATIVE_TIME_TOKEN_RE,
  resolveRelativeDate,
  TIME_FORMAT_PRESETS,
  type ExtractedRelativeTimeToken,
  type ParsedRelativeTime,
  type RelativeTimeInterpolationContext,
  type RelativeTimePrecision,
} from './relativeTimeCore.mjs';

export interface RelativeTimeContext extends RelativeTimeInterpolationContext {
  formats?: ScenarioTimeFormats;
}

export {
  extractRelativeTimeTokens,
  formatRelativeDate,
  interpolateRelativeTimes,
  isValidTimeFormat,
  parseRelativeTimeExpression,
  RELATIVE_TIME_TOKEN_RE,
  resolveRelativeDate,
  TIME_FORMAT_PRESETS,
};

export type {
  ExtractedRelativeTimeToken,
  ParsedRelativeTime,
  RelativeTimeInterpolationContext,
  RelativeTimePrecision,
};
