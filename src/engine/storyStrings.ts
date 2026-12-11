import { interpolateRelativeTimes, type RelativeTimeContext } from './relativeTime';
import { interpolateTemplate } from './templateVars';

export type StoryStringCatalog = Record<string, string>;

const SINGLE_BRACE_VAR_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * Interpolates both `{{var}}` template tokens and Ink-style `{var}` tokens
 * using known runtime player/Ink variables, leaving unknown braces intact.
 */
export function interpolateStoryString(
  text: string,
  vars: Record<string, string>,
  timeCtx?: RelativeTimeContext
): string {
  if (!text) return text;

  let result = interpolateTemplate(text, vars, timeCtx);
  if (result.includes('{')) {
    result = result.replace(SINGLE_BRACE_VAR_RE, (fullMatch, key: string) => {
      if (Object.prototype.hasOwnProperty.call(vars, key)) {
        return vars[key];
      }
      return fullMatch;
    });
    if (timeCtx && result.includes('@time(')) {
      result = interpolateRelativeTimes(result, timeCtx);
    }
  }

  return result;
}

/**
 * Returns the localized string for `key` if present and non-empty; otherwise `undefined`.
 */
export function lookupStoryString(
  strings: StoryStringCatalog | null | undefined,
  key: string
): string | undefined {
  if (!strings || !key) return undefined;
  if (!Object.prototype.hasOwnProperty.call(strings, key)) return undefined;
  const val = strings[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

/**
 * Resolves a dialogue line or choice label via `# ID:` against `strings`,
 * falling back to `rawLine` when untranslated or untagged.
 */
export function resolveLocalizedLine(
  rawLine: string,
  stringId: string | undefined,
  strings: StoryStringCatalog | null | undefined,
  vars: Record<string, string>,
  timeCtx?: RelativeTimeContext
): string {
  if (stringId) {
    const translated = lookupStoryString(strings, stringId);
    if (translated !== undefined) {
      return interpolateStoryString(translated, vars, timeCtx);
    }
  }
  return interpolateTemplate(rawLine, vars, timeCtx);
}

/**
 * Resolves a translatable tag value (`${stringId}.${suffix}`) against `strings`,
 * falling back to `fallback` when untranslated or untagged.
 */
export function resolveLocalizedTagValue(
  fallback: string | undefined,
  stringId: string | undefined,
  suffix: string,
  strings: StoryStringCatalog | null | undefined,
  vars: Record<string, string>,
  timeCtx?: RelativeTimeContext
): string | undefined {
  if (stringId) {
    const translated = lookupStoryString(strings, `${stringId}.${suffix}`);
    if (translated !== undefined) {
      return interpolateStoryString(translated, vars, timeCtx);
    }
  }
  if (fallback === undefined) return undefined;
  return interpolateTemplate(fallback, vars, timeCtx);
}

/**
 * Resolves localized title and content for a `# NOTE_ADD:` entry on a beat.
 */
export function resolveLocalizedNote(
  note: { id?: string; title: string; content: string },
  index: number,
  stringId: string | undefined,
  strings: StoryStringCatalog | null | undefined,
  vars: Record<string, string>,
  timeCtx?: RelativeTimeContext
): { id?: string; title: string; content: string } {
  let translatedTitle: string | undefined;
  let translatedContent: string | undefined;

  if (stringId) {
    const titleKeys = [
      note.id ? `${stringId}.note.${note.id}.title` : null,
      `${stringId}.note.${index}.title`,
      index === 0 ? `${stringId}.note.title` : null,
    ].filter((k): k is string => Boolean(k));

    for (const key of titleKeys) {
      translatedTitle = lookupStoryString(strings, key);
      if (translatedTitle !== undefined) break;
    }

    const contentKeys = [
      note.id ? `${stringId}.note.${note.id}.content` : null,
      `${stringId}.note.${index}.content`,
      index === 0 ? `${stringId}.note.content` : null,
    ].filter((k): k is string => Boolean(k));

    for (const key of contentKeys) {
      translatedContent = lookupStoryString(strings, key);
      if (translatedContent !== undefined) break;
    }
  }

  return {
    id: note.id,
    title:
      translatedTitle !== undefined
        ? interpolateStoryString(translatedTitle, vars, timeCtx)
        : interpolateTemplate(note.title, vars, timeCtx),
    content:
      translatedContent !== undefined
        ? interpolateStoryString(translatedContent, vars, timeCtx)
        : interpolateTemplate(note.content, vars, timeCtx),
  };
}

/**
 * Resolves localized display name override for a `# FILE_UNLOCK:` entry on a beat.
 */
export function resolveLocalizedFileUnlockName(
  fallbackName: string | undefined,
  index: number,
  stringId: string | undefined,
  strings: StoryStringCatalog | null | undefined,
  vars: Record<string, string>,
  timeCtx?: RelativeTimeContext
): string | undefined {
  if (stringId) {
    const keys = [
      `${stringId}.file_unlock.${index}.name`,
      index === 0 ? `${stringId}.file_unlock.name` : null,
    ].filter((k): k is string => Boolean(k));

    for (const key of keys) {
      const translated = lookupStoryString(strings, key);
      if (translated !== undefined) {
        return interpolateStoryString(translated, vars, timeCtx);
      }
    }
  }

  if (fallbackName === undefined) return undefined;
  return interpolateTemplate(fallbackName, vars, timeCtx);
}
