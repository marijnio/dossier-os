import fs from 'node:fs';
import path from 'node:path';
import {
  collectInkFiles,
  resolveScenariosDir,
} from './compile-ink.mjs';
import {
  extractRelativeTimeTokens,
  parseRelativeTimeExpression,
} from '../src/engine/relativeTimeCore.mjs';

const VALID_LOCALE_RE = /^[a-z]{2}(?:-[a-z0-9]{2,8})*$/i;
const SIMPLE_PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}|\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const INLINE_LOGIC_RE = /\{[^{}]*(?:[:|~]|==|!=|<=|>=|\()[^{}]*\}/;

export function normalizeLocale(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
}

export function normalizeRelPath(rawPath) {
  return String(rawPath || '')
    .trim()
    .replace(/^(\.\/|\/)+/, '')
    .replace(/\\/g, '/');
}

export function isInsideDir(targetPath, rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  return (
    resolvedTarget === resolvedRoot ||
    resolvedTarget.startsWith(resolvedRoot + path.sep)
  );
}

export function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function extractPlaceholders(text) {
  if (!text || typeof text !== 'string') return [];
  const found = new Set();
  for (const match of text.matchAll(SIMPLE_PLACEHOLDER_RE)) {
    const key = match[1] || match[2];
    if (key) found.add(key);
  }
  for (const tok of extractRelativeTimeTokens(text)) {
    const parsed = parseRelativeTimeExpression(tok.expr);
    const norm = parsed.ok ? parsed.normalized : tok.expr.trim().toLowerCase();
    found.add(`@time(${norm})`);
  }
  return Array.from(found).sort();
}

export function hasInlineInkLogic(text) {
  if (!text || typeof text !== 'string') return false;
  return INLINE_LOGIC_RE.test(text);
}

function sanitizeIdPart(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'root';
}

function stripInlineComment(rawLine) {
  return rawLine.replace(/(^|\s)\/\/.*$/, '');
}

function parseTagSegments(segments) {
  const result = {
    stringId: null,
    channel: null,
    sender: null,
    translatableTags: [],
  };
  let noteIndex = 0;
  let fileUnlockIndex = 0;

  for (const rawSeg of segments) {
    const trimmed = rawSeg.trim().replace(/\\\|/g, '|');
    if (!trimmed) continue;

    const pipeParts = trimmed
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean);
    const primary = pipeParts[0] ?? trimmed;
    const colonIdx = primary.indexOf(':');
    if (colonIdx === -1) continue;

    const key = primary.slice(0, colonIdx).trim().toUpperCase();
    const value = primary.slice(colonIdx + 1).trim();

    switch (key) {
      case 'ID': {
        if (value) result.stringId = value;
        break;
      }
      case 'CHANNEL': {
        const ch = value.toLowerCase();
        if (ch === 'chat' || ch === 'email') result.channel = ch;
        break;
      }
      case 'SENDER': {
        if (value) result.sender = value;
        break;
      }
      case 'SUBJECT': {
        if (value) {
          result.translatableTags.push({
            suffix: 'subject',
            kind: 'subject',
            sourceText: value,
          });
        }
        break;
      }
      case 'SET_DAY': {
        if (value) {
          result.translatableTags.push({
            suffix: 'set_day',
            kind: 'set_day',
            sourceText: value,
          });
        }
        break;
      }
      case 'VOICE_NOTE':
      case 'VOICE_LINE': {
        for (const extra of pipeParts.slice(1)) {
          const idx = extra.indexOf(':');
          if (idx === -1) continue;
          const ek = extra.slice(0, idx).trim().toUpperCase();
          const ev = extra.slice(idx + 1).trim();
          if (ek === 'TRANSCRIPT' && ev) {
            result.translatableTags.push({
              suffix: 'voice.transcript',
              kind: 'voice_transcript',
              sourceText: ev,
            });
          }
        }
        break;
      }
      case 'FILE_UNLOCK': {
        const currentIdx = fileUnlockIndex;
        fileUnlockIndex += 1;
        for (const extra of pipeParts.slice(1)) {
          const idx = extra.indexOf(':');
          if (idx === -1) continue;
          const ek = extra.slice(0, idx).trim().toUpperCase();
          const ev = extra.slice(idx + 1).trim();
          if (ek === 'NAME' && ev) {
            result.translatableTags.push({
              suffix: currentIdx === 0 ? 'file_unlock.name' : `file_unlock.${currentIdx}.name`,
              kind: 'file_unlock_name',
              sourceText: ev,
            });
          }
        }
        break;
      }
      case 'NOTE_ADD': {
        const currentIdx = noteIndex;
        noteIndex += 1;
        let noteId = null;
        let content = '';
        for (const extra of pipeParts.slice(1)) {
          const idx = extra.indexOf(':');
          if (idx === -1) continue;
          const ek = extra.slice(0, idx).trim().toUpperCase();
          const ev = extra.slice(idx + 1).trim();
          if (ek === 'ID' && ev) {
            noteId = ev;
          } else if (ek === 'CONTENT') {
            content = ev.replace(/\\n/g, '\n');
          }
        }
        const suffixPrefix = noteId
          ? `note.${noteId}`
          : currentIdx === 0
            ? 'note'
            : `note.${currentIdx}`;
        if (value) {
          result.translatableTags.push({
            suffix: `${suffixPrefix}.title`,
            kind: 'note_title',
            sourceText: value,
          });
        }
        if (content) {
          result.translatableTags.push({
            suffix: `${suffixPrefix}.content`,
            kind: 'note_content',
            sourceText: content,
          });
        }
        break;
      }
      case 'INPUT': {
        const rawBody = trimmed.slice(trimmed.indexOf(':') + 1).trim();
        const arrowMatch = /^(.*?)\s*(?:=>|->)\s*([A-Za-z0-9_.]+)\s*$/.exec(rawBody);
        if (!arrowMatch) break;
        const inputParts = arrowMatch[1]
          .split('|')
          .map((p) => p.trim())
          .filter(Boolean);
        for (const extra of inputParts.slice(1)) {
          const idx = extra.indexOf(':');
          if (idx === -1) continue;
          const ek = extra.slice(0, idx).trim().toUpperCase();
          const ev = extra.slice(idx + 1).trim();
          if (ek === 'PLACEHOLDER' && ev) {
            result.translatableTags.push({
              suffix: 'input.placeholder',
              kind: 'input_placeholder',
              sourceText: ev,
            });
          } else if (ek === 'BUTTON' && ev) {
            result.translatableTags.push({
              suffix: 'input.button',
              kind: 'input_button',
              sourceText: ev,
            });
          }
        }
        break;
      }
      default:
        break;
    }
  }

  return result;
}

function findMatchingBraceEnd(str, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < str.length; i += 1) {
    if (str[i] === '{') depth += 1;
    else if (str[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseChoiceLine(rawLine) {
  const withoutComment = stripInlineComment(rawLine);
  const trimmedStart = withoutComment.trimStart();
  const leadingSpaces = withoutComment.length - trimmedStart.length;

  // Strip leading choice markers (+, *, whitespace)
  let pos = leadingSpaces;
  while (
    pos < withoutComment.length &&
    (withoutComment[pos] === '+' ||
      withoutComment[pos] === '*' ||
      withoutComment[pos] === ' ' ||
      withoutComment[pos] === '\t')
  ) {
    pos += 1;
  }

  // Optional label (label_name)
  if (withoutComment[pos] === '(') {
    const closeParen = withoutComment.indexOf(')', pos);
    if (closeParen !== -1) {
      pos = closeParen + 1;
      while (pos < withoutComment.length && /\s/.test(withoutComment[pos])) {
        pos += 1;
      }
    }
  }

  // Optional condition(s) {cond}
  while (withoutComment[pos] === '{') {
    const closeBrace = findMatchingBraceEnd(withoutComment, pos);
    if (closeBrace === -1) break;
    pos = closeBrace + 1;
    while (pos < withoutComment.length && /\s/.test(withoutComment[pos])) {
      pos += 1;
    }
  }

  const body = withoutComment.slice(pos);
  const openBracketRel = body.indexOf('[');
  const closeBracketRel = openBracketRel !== -1 ? body.indexOf(']', openBracketRel) : -1;

  if (openBracketRel !== -1 && closeBracketRel !== -1) {
    const beforeBracket = body.slice(0, openBracketRel);
    const insideBracket = body.slice(openBracketRel + 1, closeBracketRel);
    const afterBracket = body.slice(closeBracketRel + 1);

    const beforeTags = parseTagSegments(beforeBracket.split('#').slice(1));
    const insideParts = insideBracket.split('#');
    const choiceText = insideParts[0].trim();
    const insideTags = parseTagSegments(insideParts.slice(1));

    const afterClean = afterBracket.replace(/(?:->|<-)\s*[A-Za-z0-9_.]+\s*$/, '');
    const afterTags = parseTagSegments(afterClean.split('#').slice(1));

    const misplacedChoiceId = Boolean(afterTags.stringId && !insideTags.stringId);
    const stringId = insideTags.stringId || beforeTags.stringId || null;

    const translatableTags = [
      ...beforeTags.translatableTags,
      ...insideTags.translatableTags,
      ...afterTags.translatableTags,
    ];

    return {
      isBracketedChoice: true,
      choiceText,
      stringId,
      misplacedChoiceId,
      channel: insideTags.channel ?? beforeTags.channel ?? afterTags.channel,
      sender: insideTags.sender ?? beforeTags.sender ?? afterTags.sender,
      translatableTags,
      closeBracketColumn: pos + closeBracketRel,
    };
  }

  // Unbracketed choice: `+ Choice text # ID: id -> target`
  const parts = body.split('#');
  const rawTextPart = parts[0].replace(/(?:->|<-)\s*[A-Za-z0-9_.]+\s*$/, '').trim();
  const tagSegments = parts.slice(1).map((s) => s.replace(/(?:->|<-)\s*[A-Za-z0-9_.]+\s*$/, ''));
  const parsedTags = parseTagSegments(tagSegments);

  return {
    isBracketedChoice: false,
    choiceText: rawTextPart,
    stringId: parsedTags.stringId,
    misplacedChoiceId: false,
    channel: parsedTags.channel,
    sender: parsedTags.sender,
    translatableTags: parsedTags.translatableTags,
    closeBracketColumn: null,
  };
}

/**
 * Scans an Ink file map (`relPath -> source`) and extracts all translatable lines,
 * choices, and translatable tag-only beats along with line metadata and ID state.
 */
export function scanInkTranslatableEntries(fileMap) {
  const entries = [];
  const sortedFiles = Object.keys(fileMap).sort((a, b) => {
    if (a === 'story.ink') return -1;
    if (b === 'story.ink') return 1;
    return a.localeCompare(b);
  });

  for (const relInk of sortedFiles) {
    const source = fileMap[relInk];
    const lines = source.split(/\r?\n/);

    let inBlockComment = false;
    let currentTopKnot = 'root';
    let currentKnot = 'root';
    let currentChannel = 'chat';
    let currentSender = null;

    let pendingTags = [];
    let pendingId = null;
    let pendingTagLastLine = null;

    const flushPendingTagBeat = () => {
      if (pendingTags.length > 0) {
        entries.push({
          file: relInk,
          lineNum: pendingTagLastLine,
          knot: currentKnot,
          kind: 'tag_beat',
          channel: currentChannel,
          speaker: currentSender,
          id: pendingId,
          sourceText: '',
          translatableTags: [...pendingTags],
          placeholders: Array.from(
            new Set(pendingTags.flatMap((t) => extractPlaceholders(t.sourceText)))
          ).sort(),
          hasInlineLogic: pendingTags.some((t) => hasInlineInkLogic(t.sourceText)),
          misplacedChoiceId: false,
          isBracketedChoice: false,
          closeBracketColumn: null,
        });
      }
      pendingTags = [];
      pendingId = null;
      pendingTagLastLine = null;
    };

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineNum = idx + 1;
      const rawLine = lines[idx];
      let trimmed = rawLine.trim();

      if (inBlockComment) {
        const endIdx = rawLine.indexOf('*/');
        if (endIdx !== -1) {
          inBlockComment = false;
          trimmed = rawLine.slice(endIdx + 2).trim();
        } else {
          continue;
        }
      }

      if (trimmed.startsWith('/*')) {
        const endIdx = trimmed.indexOf('*/', 2);
        if (endIdx === -1) {
          inBlockComment = true;
          continue;
        }
        trimmed = trimmed.slice(endIdx + 2).trim();
      }

      if (!trimmed || trimmed.startsWith('//')) {
        continue;
      }

      const cleanLine = stripInlineComment(rawLine);
      const cleanTrimmed = cleanLine.trim();
      if (!cleanTrimmed) continue;

      // Knot header: === name ===
      const knotMatch = /^===\s*([A-Za-z0-9_]+)\s*(?:===)?/.exec(cleanTrimmed);
      if (knotMatch) {
        flushPendingTagBeat();
        currentTopKnot = knotMatch[1];
        currentKnot = currentTopKnot;
        continue;
      }

      // Stitch header: = stitch_name
      const stitchMatch = /^=\s+([A-Za-z0-9_]+)\s*$/.exec(cleanTrimmed);
      if (stitchMatch) {
        flushPendingTagBeat();
        currentKnot = `${currentTopKnot}_${stitchMatch[1]}`;
        continue;
      }

      // Directives & control flow
      if (/^(VAR|LIST|CONST|EXTERNAL|INCLUDE|TODO)\b/i.test(cleanTrimmed)) {
        flushPendingTagBeat();
        continue;
      }
      if (
        cleanTrimmed.startsWith('~') ||
        cleanTrimmed.startsWith('->') ||
        cleanTrimmed.startsWith('<-') ||
        cleanTrimmed === '{' ||
        cleanTrimmed === '}' ||
        cleanTrimmed === '<>'
      ) {
        flushPendingTagBeat();
        continue;
      }

      // Pure tag line(s)
      if (cleanTrimmed.startsWith('#')) {
        const parsed = parseTagSegments(cleanTrimmed.split('#').slice(1));
        if (parsed.channel) currentChannel = parsed.channel;
        if (parsed.sender) currentSender = parsed.sender;
        if (parsed.stringId) pendingId = parsed.stringId;
        if (parsed.translatableTags.length > 0) {
          pendingTags.push(...parsed.translatableTags);
          pendingTagLastLine = lineNum;
        } else if (parsed.stringId && pendingTagLastLine === null) {
          pendingTagLastLine = lineNum;
        }
        continue;
      }

      // Choice line (+ or *)
      if (cleanTrimmed.startsWith('+') || cleanTrimmed.startsWith('*')) {
        flushPendingTagBeat();
        const choice = parseChoiceLine(rawLine);
        if (choice.channel) currentChannel = choice.channel;
        if (choice.sender) currentSender = choice.sender;

        if (choice.choiceText || choice.translatableTags.length > 0) {
          entries.push({
            file: relInk,
            lineNum,
            knot: currentKnot,
            kind: 'choice',
            channel: currentChannel,
            speaker: 'player',
            id: choice.stringId,
            sourceText: choice.choiceText,
            translatableTags: choice.translatableTags,
            placeholders: Array.from(
              new Set([
                ...extractPlaceholders(choice.choiceText),
                ...choice.translatableTags.flatMap((t) =>
                  extractPlaceholders(t.sourceText)
                ),
              ])
            ).sort(),
            hasInlineLogic:
              hasInlineInkLogic(choice.choiceText) ||
              choice.translatableTags.some((t) => hasInlineInkLogic(t.sourceText)),
            misplacedChoiceId: choice.misplacedChoiceId,
            isBracketedChoice: choice.isBracketedChoice,
            closeBracketColumn: choice.closeBracketColumn,
          });
        }
        continue;
      }

      // Gather marker `-` alone
      if (/^-\s*(?:\([A-Za-z0-9_]+\)\s*)?$/.test(cleanTrimmed)) {
        flushPendingTagBeat();
        continue;
      }

      // Inline logic control line (e.g. `{has_key:`) or closing `}`
      if (/^\{[^}]*:\s*$/.test(cleanTrimmed) || /^-\s*else\s*:/.test(cleanTrimmed)) {
        flushPendingTagBeat();
        continue;
      }

      // Spoken dialogue line (possibly prefixed with gather `- ` or `- (label) `)
      let spokenSegment = cleanLine;
      const gatherMatch = /^\s*-\s+(?:\([A-Za-z0-9_]+\)\s+)?(.*)$/.exec(cleanLine);
      if (gatherMatch) {
        spokenSegment = gatherMatch[1];
      }

      const hashParts = spokenSegment.split('#');
      const spokenText = hashParts[0]
        .replace(/(?:->|<-)\s*[A-Za-z0-9_.]+\s*$/, '')
        .trim();
      const lineTags = parseTagSegments(hashParts.slice(1));
      if (lineTags.channel) currentChannel = lineTags.channel;
      if (lineTags.sender) currentSender = lineTags.sender;

      const combinedTags = [...pendingTags, ...lineTags.translatableTags];
      const combinedId = lineTags.stringId || pendingId || null;

      pendingTags = [];
      pendingId = null;
      pendingTagLastLine = null;

      if (!spokenText && combinedTags.length === 0) {
        continue;
      }

      entries.push({
        file: relInk,
        lineNum,
        knot: currentKnot,
        kind: spokenText ? 'line' : 'tag_beat',
        channel: currentChannel,
        speaker: currentSender,
        id: combinedId,
        sourceText: spokenText,
        translatableTags: combinedTags,
        placeholders: Array.from(
          new Set([
            ...extractPlaceholders(spokenText),
            ...combinedTags.flatMap((t) => extractPlaceholders(t.sourceText)),
          ])
        ).sort(),
        hasInlineLogic:
          hasInlineInkLogic(spokenText) ||
          combinedTags.some((t) => hasInlineInkLogic(t.sourceText)),
        misplacedChoiceId: false,
        isBracketedChoice: false,
        closeBracketColumn: null,
      });
    }

    flushPendingTagBeat();
  }

  return entries;
}

/**
 * Expands scanned Ink entries (with IDs) into ordered translation catalog items.
 */
export function buildExpectedKeys(entries) {
  const keys = [];
  for (const entry of entries) {
    if (!entry.id) continue;
    if (entry.sourceText) {
      keys.push({
        key: entry.id,
        sourceText: entry.sourceText,
        knot: entry.knot,
        kind: entry.kind,
        speaker: entry.speaker || '',
        file: entry.file,
        lineNum: entry.lineNum,
        placeholders: extractPlaceholders(entry.sourceText),
      });
    }
    for (const tag of entry.translatableTags) {
      keys.push({
        key: `${entry.id}.${tag.suffix}`,
        sourceText: tag.sourceText,
        knot: entry.knot,
        kind: tag.kind,
        speaker: entry.speaker || '',
        file: entry.file,
        lineNum: entry.lineNum,
        placeholders: extractPlaceholders(tag.sourceText),
      });
    }
  }
  return keys;
}

export function loadLocaleStrings(scenarioDir, locale, overlay) {
  const stringsRel =
    typeof overlay?.stringsFile === 'string' && overlay.stringsFile.trim()
      ? normalizeRelPath(overlay.stringsFile)
      : 'strings.json';
  const stringsPath = path.join(scenarioDir, 'locales', locale, stringsRel);
  if (!fs.existsSync(stringsPath)) {
    return {
      path: stringsPath,
      relPath: `locales/${locale}/${stringsRel}`,
      exists: false,
      strings: {},
      parseError: null,
      nonStringKeys: [],
    };
  }

  try {
    const raw = readJsonFile(stringsPath);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        path: stringsPath,
        relPath: `locales/${locale}/${stringsRel}`,
        exists: true,
        strings: {},
        parseError: `locales/${locale}/${stringsRel} must be a JSON object mapping string IDs to strings.`,
        nonStringKeys: [],
      };
    }

    const strings = {};
    const nonStringKeys = [];
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string') {
        strings[k] = v;
      } else {
        nonStringKeys.push(k);
      }
    }

    return {
      path: stringsPath,
      relPath: `locales/${locale}/${stringsRel}`,
      exists: true,
      strings,
      parseError: null,
      nonStringKeys,
    };
  } catch (err) {
    return {
      path: stringsPath,
      relPath: `locales/${locale}/${stringsRel}`,
      exists: true,
      strings: {},
      parseError: `Invalid JSON in locales/${locale}/${stringsRel}: ${err instanceof Error ? err.message : String(err)}`,
      nonStringKeys: [],
    };
  }
}

export function detectScenarioStoryMode(scenarioDir, manifest) {
  const isMultilingual =
    Array.isArray(manifest?.locales) && manifest.locales.length > 0;
  if (!isMultilingual) {
    return { isMultilingual: false, hasSharedRootStory: false, locales: [], defaultLocale: null };
  }

  const locales = [];
  const seen = new Set();
  for (const raw of manifest.locales) {
    if (typeof raw !== 'string' || !VALID_LOCALE_RE.test(raw.trim())) continue;
    const norm = normalizeLocale(raw);
    if (!seen.has(norm)) {
      seen.add(norm);
      locales.push(norm);
    }
  }

  const rawDefault = manifest.defaultLocale
    ? normalizeLocale(manifest.defaultLocale)
    : locales[0];
  const defaultLocale = locales.includes(rawDefault) ? rawDefault : locales[0];

  const baseStoryRel = normalizeRelPath(
    (typeof manifest.storyFile === 'string' && manifest.storyFile.trim()
      ? manifest.storyFile.trim()
      : 'story.ink'
    ).replace(/^@shared\//, '')
  );
  const rootStoryExists = fs.existsSync(path.join(scenarioDir, baseStoryRel));

  let usesSharedRoot = false;
  for (const loc of locales) {
    const locDir = path.join(scenarioDir, 'locales', loc);
    const ovPath = path.join(locDir, 'scenario.json');
    let overlay = null;
    if (fs.existsSync(ovPath)) {
      try {
        overlay = readJsonFile(ovPath);
      } catch {
        // handled elsewhere
      }
    }
    const rawOverlayStory =
      typeof overlay?.storyFile === 'string' && overlay.storyFile.trim()
        ? overlay.storyFile.trim()
        : '';
    if (rawOverlayStory && !rawOverlayStory.startsWith('@shared/')) {
      continue;
    }
    if (rootStoryExists) {
      usesSharedRoot = true;
      break;
    }
  }

  return {
    isMultilingual: true,
    hasSharedRootStory: usesSharedRoot,
    locales,
    defaultLocale,
    baseStoryRel,
  };
}

function generateNextId(knot, kind, usedIds) {
  const prefix = sanitizeIdPart(knot);
  let num = 1;
  while (true) {
    let candidate;
    if (kind === 'choice') {
      candidate = `${prefix}_c${num}`;
    } else if (kind === 'tag_beat') {
      candidate = `${prefix}_tag${num}`;
    } else {
      const padded = String(num).padStart(2, '0');
      candidate = `${prefix}_${padded}`;
    }
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
    num += 1;
  }
}

function injectIdIntoInkLine(rawLine, entry, newId) {
  if (entry.kind === 'choice' && entry.isBracketedChoice && entry.closeBracketColumn !== null) {
    const before = rawLine.slice(0, entry.closeBracketColumn);
    const after = rawLine.slice(entry.closeBracketColumn);
    const trimmedBefore = before.replace(/\s+$/, '');
    return `${trimmedBefore} # ID: ${newId}${after}`;
  }

  const commentMatch = /(^|\s)(\/\/.*)$/.exec(rawLine);
  if (commentMatch) {
    const commentStart = commentMatch.index + commentMatch[1].length;
    const codePart = rawLine.slice(0, commentStart).replace(/\s+$/, '');
    const commentPart = rawLine.slice(commentStart);
    return `${codePart} # ID: ${newId} ${commentPart}`;
  }

  return `${rawLine.replace(/\s+$/, '')} # ID: ${newId}`;
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function resolveTargetScenarios(scenariosDir, scenarioFlag) {
  const indexPath = path.join(scenariosDir, 'index.json');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Missing scenarios index: ${indexPath}`);
  }
  const indexEntries = readJsonFile(indexPath);
  if (!Array.isArray(indexEntries) || indexEntries.length === 0) {
    throw new Error(`No scenarios listed in ${indexPath}`);
  }

  const ids = indexEntries
    .map((e) => (typeof e?.id === 'string' ? e.id.trim() : ''))
    .filter(Boolean);

  if (typeof scenarioFlag === 'string' && scenarioFlag.trim()) {
    const targetId = scenarioFlag.trim();
    if (!ids.includes(targetId)) {
      throw new Error(
        `Scenario "${targetId}" not found in index.json (available: ${ids.join(', ')}).`
      );
    }
    return [targetId];
  }

  return ids;
}

function parseI18nArgs(rawArgv) {
  const flags = {};
  const positionals = [];

  for (let i = 0; i < rawArgv.length; i += 1) {
    const arg = rawArgv[i];
    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = rawArgv[i + 1];
        if (next && !next.startsWith('-')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }

  return { subcommand: positionals[0], args: positionals.slice(1), flags };
}

function printI18nHelp() {
  console.log(`dossier-os i18n — Single-Source-of-Truth Ink Localization Tools

Usage:
  dossier-os i18n <subcommand> [options]

Subcommands:
  extract   Insert stable # ID: tags into untagged story.ink lines/choices and sync locales/<lang>/strings.json
  status    Show translation coverage, missing keys, orphaned keys, and placeholder checks
  export    Export a bilingual translator sheet (.csv or .json) for one locale
  import    Import completed translations from .csv or .json into locales/<lang>/strings.json

Options:
  --scenario <id>      Target scenario ID (defaults to all scenarios for extract/status)
  --locale <lang>      Target locale code (required for export/import)
  --out <file>         Output file path for export (.csv or .json)
  --scenarios <dir>    Path to scenarios directory (default: ./scenarios or public/scenarios)
  --prefill-source     Initialize newly added keys with default-language text instead of ""
  --include-default    Also generate/sync strings.json for defaultLocale
  --prune              Remove orphaned keys no longer present in story.ink
  --dry-run            Preview changes without modifying .ink or strings.json files
`);
}

function runI18nExtract(flags, scenariosDir) {
  const dryRun = Boolean(flags['dry-run']);
  const prefillSource = Boolean(flags['prefill-source']);
  const includeDefault = Boolean(flags['include-default']);
  const prune = Boolean(flags.prune);
  const scenarioIds = resolveTargetScenarios(scenariosDir, flags.scenario);

  let touched = 0;

  for (const scenarioId of scenarioIds) {
    const scenarioDir = path.join(scenariosDir, scenarioId);
    const manifestPath = path.join(scenarioDir, 'scenario.json');
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = readJsonFile(manifestPath);
    const mode = detectScenarioStoryMode(scenarioDir, manifest);
    if (!mode.isMultilingual || !mode.hasSharedRootStory) {
      if (flags.scenario) {
        console.log(
          `[i18n extract] Skipping "${scenarioId}" (does not use a shared root story.ink).`
        );
      }
      continue;
    }

    touched += 1;
    const fileMap = collectInkFiles(scenarioDir, scenarioDir, {}, { excludeDirs: ['locales'] });
    const entries = scanInkTranslatableEntries(fileMap);

    const misplacedErrors = entries.filter((e) => e.misplacedChoiceId);
    if (misplacedErrors.length > 0) {
      const sample = misplacedErrors[0];
      throw new Error(
        `[${scenarioId}] ${sample.file}:${sample.lineNum} has # ID: outside choice brackets "[...]". Move # ID: inside [Choice text # ID: <key>].`
      );
    }

    const usedIds = new Set(entries.map((e) => e.id).filter(Boolean));
    const editsByFile = new Map();
    let injectedCount = 0;

    for (const entry of entries) {
      if (entry.id) continue;
      const newId = generateNextId(entry.knot, entry.kind, usedIds);
      entry.id = newId;
      injectedCount += 1;

      if (!editsByFile.has(entry.file)) {
        editsByFile.set(entry.file, []);
      }
      editsByFile.get(entry.file).push({ entry, newId });
    }

    if (!dryRun && editsByFile.size > 0) {
      for (const [relInk, fileEdits] of editsByFile.entries()) {
        const fullPath = path.join(scenarioDir, relInk);
        const raw = fs.readFileSync(fullPath, 'utf8');
        const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
        const lines = raw.split(/\r?\n/);

        for (const { entry, newId } of fileEdits) {
          const idx = entry.lineNum - 1;
          lines[idx] = injectIdIntoInkLine(lines[idx], entry, newId);
        }

        fs.writeFileSync(fullPath, lines.join(lineEnding), 'utf8');
      }
    }

    const expectedKeys = buildExpectedKeys(entries);
    const expectedKeySet = new Set(expectedKeys.map((k) => k.key));

    const targetLocales = mode.locales.filter(
      (loc) => includeDefault || loc !== mode.defaultLocale
    );

    const prefix = dryRun ? '[dry-run] ' : '';
    console.log(
      `${prefix}[i18n extract] ${scenarioId}: ${expectedKeys.length} key(s), ${injectedCount} new # ID: tag(s) injected.`
    );

    for (const loc of targetLocales) {
      const overlayPath = path.join(scenarioDir, 'locales', loc, 'scenario.json');
      const overlay = fs.existsSync(overlayPath) ? readJsonFile(overlayPath) : null;
      const loaded = loadLocaleStrings(scenarioDir, loc, overlay);
      if (loaded.parseError) {
        throw new Error(`[${scenarioId}:${loc}] ${loaded.parseError}`);
      }

      const existing = loaded.strings;
      const nextStrings = {};
      let addedCount = 0;
      let keptCount = 0;

      for (const item of expectedKeys) {
        if (Object.prototype.hasOwnProperty.call(existing, item.key)) {
          nextStrings[item.key] = existing[item.key];
          keptCount += 1;
        } else {
          nextStrings[item.key] = prefillSource ? item.sourceText : '';
          addedCount += 1;
        }
      }

      const orphanedKeys = Object.keys(existing).filter((k) => !expectedKeySet.has(k));
      if (!prune) {
        for (const orphanKey of orphanedKeys) {
          nextStrings[orphanKey] = existing[orphanKey];
        }
      }

      const untranslatedCount = expectedKeys.filter(
        (item) => !nextStrings[item.key]
      ).length;

      if (!dryRun) {
        writeJsonFile(loaded.path, nextStrings);
      }

      console.log(
        `  - ${loaded.relPath}: ${keptCount} kept, ${addedCount} added, ${orphanedKeys.length} orphaned${prune ? ' (pruned)' : ''}, ${untranslatedCount} untranslated.`
      );
    }
  }

  if (touched === 0) {
    console.log('[i18n extract] No shared-story multilingual scenarios found.');
  }
}

function runI18nStatus(flags, scenariosDir) {
  const scenarioIds = resolveTargetScenarios(scenariosDir, flags.scenario);
  let checked = 0;

  for (const scenarioId of scenarioIds) {
    const scenarioDir = path.join(scenariosDir, scenarioId);
    const manifestPath = path.join(scenarioDir, 'scenario.json');
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = readJsonFile(manifestPath);
    const mode = detectScenarioStoryMode(scenarioDir, manifest);
    if (!mode.isMultilingual || !mode.hasSharedRootStory) continue;

    checked += 1;
    const fileMap = collectInkFiles(scenarioDir, scenarioDir, {}, { excludeDirs: ['locales'] });
    const entries = scanInkTranslatableEntries(fileMap);
    const untagged = entries.filter((e) => !e.id).length;
    const expectedKeys = buildExpectedKeys(entries);
    const expectedKeySet = new Set(expectedKeys.map((k) => k.key));

    console.log(`\n=== ${scenarioId} (${expectedKeys.length} translatable keys, ${untagged} untagged in story.ink) ===`);

    for (const loc of mode.locales) {
      if (loc === mode.defaultLocale) {
        const overlayPath = path.join(scenarioDir, 'locales', loc, 'scenario.json');
        const overlay = fs.existsSync(overlayPath) ? readJsonFile(overlayPath) : null;
        if (typeof overlay?.stringsFile !== 'string') {
          console.log(`  ${loc} (default): source in ${mode.baseStoryRel}`);
          continue;
        }
      }

      const overlayPath = path.join(scenarioDir, 'locales', loc, 'scenario.json');
      const overlay = fs.existsSync(overlayPath) ? readJsonFile(overlayPath) : null;
      const loaded = loadLocaleStrings(scenarioDir, loc, overlay);
      if (loaded.parseError) {
        console.log(`  ${loc}: ERROR — ${loaded.parseError}`);
        continue;
      }

      let translated = 0;
      let missing = 0;
      let placeholderMismatches = 0;

      for (const item of expectedKeys) {
        const val = loaded.strings[item.key];
        if (typeof val === 'string' && val.length > 0) {
          translated += 1;
          const trVars = extractPlaceholders(val);
          if (JSON.stringify(trVars) !== JSON.stringify(item.placeholders)) {
            placeholderMismatches += 1;
          }
        } else {
          missing += 1;
        }
      }

      const orphaned = Object.keys(loaded.strings).filter((k) => !expectedKeySet.has(k)).length;
      const pct = expectedKeys.length > 0 ? Math.round((translated / expectedKeys.length) * 100) : 100;
      console.log(
        `  ${loc}: ${translated}/${expectedKeys.length} (${pct}%) translated · ${missing} missing/empty · ${orphaned} orphaned · ${placeholderMismatches} placeholder mismatch(es)`
      );
    }
  }

  if (checked === 0) {
    console.log('[i18n status] No shared-story multilingual scenarios found.');
  }
}

function runI18nExport(flags, scenariosDir) {
  const scenarioIds = resolveTargetScenarios(scenariosDir, flags.scenario);
  if (scenarioIds.length > 1 && !flags.scenario) {
    throw new Error('Pass --scenario <id> when exporting translations.');
  }
  const scenarioId = scenarioIds[0];
  if (typeof flags.locale !== 'string' || !flags.locale.trim()) {
    throw new Error('Pass --locale <lang> when exporting translations.');
  }
  if (typeof flags.out !== 'string' || !flags.out.trim()) {
    throw new Error('Pass --out <file.csv|file.json> when exporting translations.');
  }

  const locale = normalizeLocale(flags.locale);
  const scenarioDir = path.join(scenariosDir, scenarioId);
  const manifest = readJsonFile(path.join(scenarioDir, 'scenario.json'));
  const mode = detectScenarioStoryMode(scenarioDir, manifest);
  if (!mode.isMultilingual || !mode.hasSharedRootStory) {
    throw new Error(`Scenario "${scenarioId}" does not use a shared root story.ink.`);
  }
  if (!mode.locales.includes(locale)) {
    throw new Error(`Locale "${locale}" is not listed in ${scenarioId}/scenario.json.`);
  }

  const fileMap = collectInkFiles(scenarioDir, scenarioDir, {}, { excludeDirs: ['locales'] });
  const entries = scanInkTranslatableEntries(fileMap);
  const expectedKeys = buildExpectedKeys(entries);
  const overlayPath = path.join(scenarioDir, 'locales', locale, 'scenario.json');
  const overlay = fs.existsSync(overlayPath) ? readJsonFile(overlayPath) : null;
  const loaded = loadLocaleStrings(scenarioDir, locale, overlay);
  if (loaded.parseError) {
    throw new Error(loaded.parseError);
  }

  const rows = expectedKeys.map((item) => ({
    id: item.key,
    knot: item.knot,
    kind: item.kind,
    speaker: item.speaker,
    source: item.sourceText,
    translation: loaded.strings[item.key] ?? '',
  }));

  const outPath = path.resolve(process.cwd(), flags.out.trim());
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  if (outPath.toLowerCase().endsWith('.json')) {
    fs.writeFileSync(outPath, `${JSON.stringify(rows, null, 2)}\n`, 'utf8');
  } else {
    const header = ['id', 'knot', 'kind', 'speaker', 'source', 'translation'];
    const csvLines = [
      header.join(','),
      ...rows.map((r) => header.map((col) => escapeCsvCell(r[col])).join(',')),
    ];
    fs.writeFileSync(outPath, `${csvLines.join('\n')}\n`, 'utf8');
  }

  console.log(
    `[i18n export] Exported ${rows.length} row(s) for ${scenarioId}:${locale} -> ${path.relative(process.cwd(), outPath) || outPath}`
  );
}

function runI18nImport(args, flags, scenariosDir) {
  const inputFile = args[0];
  if (!inputFile) {
    throw new Error('Usage: dossier-os i18n import <file.csv|file.json> --scenario <id> --locale <lang>');
  }
  if (typeof flags.locale !== 'string' || !flags.locale.trim()) {
    throw new Error('Pass --locale <lang> when importing translations.');
  }

  const scenarioIds = resolveTargetScenarios(scenariosDir, flags.scenario);
  if (scenarioIds.length > 1 && !flags.scenario) {
    throw new Error('Pass --scenario <id> when importing translations.');
  }

  const scenarioId = scenarioIds[0];
  const locale = normalizeLocale(flags.locale);
  const dryRun = Boolean(flags['dry-run']);
  const scenarioDir = path.join(scenariosDir, scenarioId);
  const manifest = readJsonFile(path.join(scenarioDir, 'scenario.json'));
  const mode = detectScenarioStoryMode(scenarioDir, manifest);
  if (!mode.isMultilingual || !mode.hasSharedRootStory) {
    throw new Error(`Scenario "${scenarioId}" does not use a shared root story.ink.`);
  }
  if (!mode.locales.includes(locale)) {
    throw new Error(`Locale "${locale}" is not listed in ${scenarioId}/scenario.json.`);
  }

  const resolvedIn = path.resolve(process.cwd(), inputFile);
  if (!fs.existsSync(resolvedIn)) {
    throw new Error(`Input file not found: ${resolvedIn}`);
  }

  const incoming = {};
  if (resolvedIn.toLowerCase().endsWith('.json')) {
    const parsed = readJsonFile(resolvedIn);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item.id === 'string' && typeof item.translation === 'string') {
          incoming[item.id] = item.translation;
        }
      }
    } else if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') incoming[k] = v;
      }
    } else {
      throw new Error(`Unsupported JSON structure in ${resolvedIn}`);
    }
  } else {
    const rawCsv = fs.readFileSync(resolvedIn, 'utf8');
    const rows = parseCsvRows(rawCsv);
    if (rows.length < 2) {
      throw new Error(`CSV file has no data rows: ${resolvedIn}`);
    }
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const idIdx = header.indexOf('id');
    const trIdx = header.indexOf('translation');
    if (idIdx === -1 || trIdx === -1) {
      throw new Error(`CSV must contain "id" and "translation" columns.`);
    }
    for (const row of rows.slice(1)) {
      const id = (row[idIdx] ?? '').trim();
      const translation = row[trIdx] ?? '';
      if (id) {
        incoming[id] = translation;
      }
    }
  }

  const fileMap = collectInkFiles(scenarioDir, scenarioDir, {}, { excludeDirs: ['locales'] });
  const expectedKeys = buildExpectedKeys(scanInkTranslatableEntries(fileMap));
  const expectedByKey = new Map(expectedKeys.map((k) => [k.key, k]));

  const overlayPath = path.join(scenarioDir, 'locales', locale, 'scenario.json');
  const overlay = fs.existsSync(overlayPath) ? readJsonFile(overlayPath) : null;
  const loaded = loadLocaleStrings(scenarioDir, locale, overlay);
  if (loaded.parseError) {
    throw new Error(loaded.parseError);
  }

  const nextStrings = { ...loaded.strings };
  let updatedCount = 0;
  let unknownCount = 0;
  let placeholderWarnings = 0;

  for (const [key, val] of Object.entries(incoming)) {
    const spec = expectedByKey.get(key);
    if (!spec) {
      unknownCount += 1;
      console.warn(`[i18n import] warning: ignoring unknown key "${key}".`);
      continue;
    }
    if (val) {
      const trVars = extractPlaceholders(val);
      if (JSON.stringify(trVars) !== JSON.stringify(spec.placeholders)) {
        placeholderWarnings += 1;
        console.warn(
          `[i18n import] warning: placeholder mismatch on "${key}" (expected {${spec.placeholders.join(', ')}}, got {${trVars.join(', ')}}).`
        );
      }
    }
    nextStrings[key] = val;
    updatedCount += 1;
  }

  // Reorder keys cleanly to match story order
  const orderedStrings = {};
  for (const item of expectedKeys) {
    if (Object.prototype.hasOwnProperty.call(nextStrings, item.key)) {
      orderedStrings[item.key] = nextStrings[item.key];
    } else {
      orderedStrings[item.key] = '';
    }
  }
  for (const [k, v] of Object.entries(nextStrings)) {
    if (!expectedByKey.has(k)) {
      orderedStrings[k] = v;
    }
  }

  if (!dryRun) {
    writeJsonFile(loaded.path, orderedStrings);
  }

  const prefix = dryRun ? '[dry-run] ' : '';
  console.log(
    `${prefix}[i18n import] Imported ${updatedCount} translation(s) into ${loaded.relPath} (${unknownCount} unknown skipped, ${placeholderWarnings} placeholder warning(s)).`
  );
}

export function runI18nCommand(rawArgv, { defaultScenariosDir } = {}) {
  const { subcommand, args, flags } = parseI18nArgs(rawArgv);

  if (!subcommand || flags.help) {
    printI18nHelp();
    return;
  }

  const scenariosDir = flags.scenarios
    ? path.resolve(process.cwd(), String(flags.scenarios))
    : defaultScenariosDir || resolveScenariosDir();

  if (!fs.existsSync(scenariosDir)) {
    throw new Error(`Scenarios directory not found: ${scenariosDir}`);
  }

  switch (subcommand) {
    case 'extract':
      runI18nExtract(flags, scenariosDir);
      break;
    case 'status':
      runI18nStatus(flags, scenariosDir);
      break;
    case 'export':
      runI18nExport(flags, scenariosDir);
      break;
    case 'import':
      runI18nImport(args, flags, scenariosDir);
      break;
    default:
      throw new Error(
        `Unknown i18n subcommand "${subcommand}". Expected extract, status, export, or import.`
      );
  }
}
