import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectInkFiles,
  compileInkFile,
  resolveScenarioEntrypoints,
  resolveScenariosDir,
} from './compile-ink.mjs';
import {
  buildExpectedKeys,
  extractPlaceholders,
  loadLocaleStrings,
  scanInkTranslatableEntries,
} from './i18n-tools.mjs';
import {
  extractRelativeTimeTokens,
  isValidTimeFormat,
  parseRelativeTimeExpression,
} from '../src/engine/relativeTimeCore.mjs';

const __filename = fileURLToPath(import.meta.url);

const AUDIO_EXTENSIONS = new Set(['.mp3', '.ogg', '.wav', '.m4a', '.webm']);
const VALID_LOCALE_RE = /^[a-z]{2}(?:-[a-z0-9]{2,8})*$/i;
const ALLOWED_TIME_FORMAT_KEYS = new Set([
  'date',
  'time',
  'timeSec',
  'dateTime',
  'dateTimeSec',
]);

function isValidIsoDateString(raw) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(year, month - 1, day);
  return (
    probe.getFullYear() === year &&
    probe.getMonth() === month - 1 &&
    probe.getDate() === day
  );
}

function validateRelativeTimeTokensInText(text, sourceLabel, label, errors) {
  if (typeof text !== 'string' || !text.includes('@time(')) return;
  for (const tok of extractRelativeTimeTokens(text)) {
    const parsed = parseRelativeTimeExpression(tok.expr);
    if (!parsed.ok) {
      errors.push(
        `[${label}] ${sourceLabel} invalid @time expression ${JSON.stringify(tok.raw)}: ${parsed.error}`
      );
      continue;
    }
    if (tok.format && !isValidTimeFormat(tok.format)) {
      errors.push(
        `[${label}] ${sourceLabel} invalid @time format "${tok.format}" in ${JSON.stringify(tok.raw)}`
      );
    }
  }
}

function normalizeScenarioRelPath(rawPath) {
  return rawPath.trim().replace(/^(\.\/|\/)+/, '').replace(/\\/g, '/');
}

function stripSharedPrefix(rawPath) {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('@shared/')) {
    return {
      isShared: true,
      cleanPath: normalizeScenarioRelPath(trimmed.slice('@shared/'.length)),
    };
  }
  return {
    isShared: false,
    cleanPath: normalizeScenarioRelPath(trimmed),
  };
}

function normalizeLocaleCode(raw) {
  return raw.trim().toLowerCase().replace(/_/g, '-');
}

function isAudioPath(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  return AUDIO_EXTENSIONS.has(ext);
}

function isInsideDir(targetPath, rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function checkAssetPath({
  label,
  baseDir,
  relPath,
  sourceLabel,
  treatMissingAsWarning,
  errors,
  warnings,
}) {
  const { cleanPath: normalized } = stripSharedPrefix(relPath);
  if (!normalized) {
    errors.push(`[${label}] Empty asset path in ${sourceLabel}`);
    return;
  }

  const resolved = path.resolve(baseDir, normalized);
  if (!isInsideDir(resolved, baseDir)) {
    errors.push(`[${label}] Path escapes scenario directory in ${sourceLabel}: "${relPath}"`);
    return;
  }

  if (!fs.existsSync(resolved)) {
    const msg = `[${label}] Missing asset "${normalized}" referenced by ${sourceLabel}`;
    if (treatMissingAsWarning || isAudioPath(normalized)) {
      warnings.push(`${msg} (synthesized fallback audio will be used if audio)`);
    } else {
      errors.push(msg);
    }
  } else if (path.extname(normalized).toLowerCase() === '.wav') {
    warnings.push(
      `[${label}] Uncompressed WAV audio "${normalized}" referenced by ${sourceLabel} — run "dossier-os voice import" to convert to compact MP3.`
    );
  }
}

function scanInkTags(inkSource) {
  const contactRefs = [];
  const inputTargetRefs = [];
  const inputVars = [];
  const assets = [];
  const tagErrors = [];
  const languageSensitiveHooks = [];

  const lines = inkSource.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const rawLine = lines[lineIdx];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;

    // Strip inline // comments when not preceded by : (e.g. URLs)
    const cleanLine = rawLine.replace(/(^|\s)\/\/.*$/, '');
    const lineNum = lineIdx + 1;
    if (cleanLine.includes('@time(')) {
      for (const tok of extractRelativeTimeTokens(cleanLine)) {
        const parsed = parseRelativeTimeExpression(tok.expr);
        if (!parsed.ok) {
          tagErrors.push({
            lineNum,
            message: `Invalid @time expression ${JSON.stringify(tok.raw)}: ${parsed.error}`,
          });
        } else if (tok.format && !isValidTimeFormat(tok.format)) {
          tagErrors.push({
            lineNum,
            message: `Invalid @time format "${tok.format}" in ${JSON.stringify(tok.raw)}`,
          });
        }
      }
    }
    const segments = cleanLine.split('#').slice(1);
    const isChoiceLine = trimmed.startsWith('+') || trimmed.startsWith('*');

    for (let seg of segments) {
      // On choice lines (`+ # CHANNEL: chat # SENDER: id [Choice text # ID: c1]`), strip bracket text & closing `]`
      if (isChoiceLine) {
        const bracketIdx = seg.indexOf('[');
        if (bracketIdx !== -1) {
          seg = seg.slice(0, bracketIdx);
        }
        const closeBracketIdx = seg.indexOf(']');
        if (closeBracketIdx !== -1) {
          seg = seg.slice(0, closeBracketIdx);
        }
      }

      const normalizedTag = seg.replace(/\\\|/g, '|').trim();
      if (!normalizedTag) continue;

      const pipeParts = normalizedTag.split('|').map((p) => p.trim()).filter(Boolean);
      const primary = pipeParts[0] ?? '';
      const colonIdx = primary.indexOf(':');
      if (colonIdx === -1) continue;

      const key = primary.slice(0, colonIdx).trim().toUpperCase();
      const value = primary.slice(colonIdx + 1).trim();

      if (!value) {
        if (
          key === 'SET_TIME' ||
          key === 'CONTACT_STATUS' ||
          key === 'EVENT_HOOK' ||
          key === 'NOTE_ADD' ||
          key === 'INPUT' ||
          key === 'DELAY'
        ) {
          tagErrors.push({ lineNum, message: `Empty value in # ${key}` });
        }
        continue;
      }

      if (key === 'SENDER' || key === 'CONTACT_UNLOCK') {
        contactRefs.push({ id: value, tag: key, lineNum });
      } else if (key === 'CONTACT_STATUS') {
        contactRefs.push({ id: value, tag: key, lineNum });
        const rawStatus = (pipeParts[1] ?? '').trim().toLowerCase();
        const statusVal = rawStatus.startsWith('status:')
          ? rawStatus.slice('status:'.length).trim()
          : rawStatus;
        if (
          statusVal !== 'online' &&
          statusVal !== 'away' &&
          statusVal !== 'offline'
        ) {
          tagErrors.push({
            lineNum,
            message: `Invalid # CONTACT_STATUS "${rawStatus || '(missing)'}" (expected online, away, or offline)`,
          });
        }
      } else if (key === 'SET_TIME') {
        if (value.trim().toLowerCase() !== 'now') {
          const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value);
          const hours = match ? Number(match[1]) : -1;
          const mins = match ? Number(match[2]) : -1;
          if (!match || hours < 0 || hours > 23 || mins < 0 || mins > 59) {
            tagErrors.push({
              lineNum,
              message: `Invalid # SET_TIME "${value}" (expected 24-hour HH:MM or "now")`,
            });
          }
        }
      } else if (key === 'DELAY') {
        if (!/^\d+(?:\.\d+)?\s*(?:ms|s)?$/i.test(value)) {
          tagErrors.push({
            lineNum,
            message: `Invalid # DELAY "${value}" (expected non-negative ms or seconds like 4000 or 4s)`,
          });
        }
      } else if (key === 'ATTACHMENT' || key === 'FILE_UNLOCK') {
        assets.push({ path: value, kind: key, lineNum });
      } else if (key === 'VOICE_NOTE' || key === 'VOICE_LINE') {
        assets.push({ path: value, kind: key, lineNum, isAudio: true });
      } else if (key === 'NOTE_ADD') {
        for (const extra of pipeParts.slice(1)) {
          const extraColon = extra.indexOf(':');
          if (extraColon === -1) {
            tagErrors.push({
              lineNum,
              message: `Invalid # NOTE_ADD parameter "${extra}" (expected content:<text> or id:<note_id>)`,
            });
            continue;
          }
          const paramKey = extra.slice(0, extraColon).trim().toLowerCase();
          const paramVal = extra.slice(extraColon + 1).trim();
          if (paramKey !== 'content' && paramKey !== 'id') {
            tagErrors.push({
              lineNum,
              message: `Unknown # NOTE_ADD parameter "${paramKey}" (expected content or id)`,
            });
          } else if (paramKey === 'id' && !paramVal) {
            tagErrors.push({
              lineNum,
              message: 'Empty id in # NOTE_ADD',
            });
          }
        }
      } else if (key === 'EVENT_HOOK') {
        const match =
          /^(on_file_open|on_audio_play|on_email_read|on_note_open|on_var_change):(.*?)(?:\s*(?:=>|->)\s*([A-Za-z0-9_.]+))?$/i.exec(
            value
          );
        if (!match) {
          tagErrors.push({
            lineNum,
            message: `Invalid # EVENT_HOOK "${value}" (expected on_file_open:<path>, on_audio_play:<path>, on_email_read:<matcher>, on_note_open:<id_or_title>, or on_var_change:<var>[=<value>])`,
          });
        } else {
          const eventKind = match[1].toLowerCase();
          const target = match[2].trim();
          if (!target) {
            tagErrors.push({
              lineNum,
              message: `Empty target in # EVENT_HOOK (${eventKind})`,
            });
          } else if (eventKind === 'on_var_change') {
            const eqIdx = target.indexOf('=');
            const varName = eqIdx === -1 ? target : target.slice(0, eqIdx).trim();
            const expectedVal = eqIdx === -1 ? null : target.slice(eqIdx + 1).trim();
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(varName)) {
              tagErrors.push({
                lineNum,
                message: `Invalid variable name "${varName}" in # EVENT_HOOK (on_var_change)`,
              });
            } else if (expectedVal !== null && expectedVal.length === 0) {
              tagErrors.push({
                lineNum,
                message: `Empty comparison value in # EVENT_HOOK (on_var_change:${varName}=...)`,
              });
            }
          } else if (eventKind === 'on_file_open') {
            assets.push({ path: target, kind: 'EVENT_HOOK', lineNum });
          } else if (eventKind === 'on_audio_play') {
            assets.push({
              path: target,
              kind: 'EVENT_HOOK',
              lineNum,
              isAudio: true,
            });
          } else if (
            (eventKind === 'on_email_read' && /^subject:/i.test(target)) ||
            (eventKind === 'on_note_open' && /^title:/i.test(target))
          ) {
            languageSensitiveHooks.push({ eventKind, target, lineNum });
          }
        }
      } else if (key === 'INPUT') {
        const rawBody = normalizedTag.slice(normalizedTag.indexOf(':') + 1).trim();
        const arrowMatch = /^(.*?)\s*(?:=>|->)\s*([A-Za-z0-9_.]+)\s*$/.exec(rawBody);
        if (!arrowMatch) {
          tagErrors.push({
            lineNum,
            message: `Invalid # INPUT "${rawBody}" (expected <var_name> | ... => <target_knot>)`,
          });
          continue;
        }
        const beforeArrow = arrowMatch[1].trim();
        const inputParts = beforeArrow
          .split('|')
          .map((p) => p.trim())
          .filter(Boolean);
        const variableName = inputParts[0] ?? '';
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variableName)) {
          tagErrors.push({
            lineNum,
            message: `Invalid # INPUT variable name "${variableName}" (expected /^[A-Za-z_][A-Za-z0-9_]*$/)`,
          });
          continue;
        }
        inputVars.push({ variableName, lineNum });

        for (const extra of inputParts.slice(1)) {
          const extraColon = extra.indexOf(':');
          if (extraColon === -1) {
            tagErrors.push({
              lineNum,
              message: `Invalid # INPUT parameter "${extra}" (expected placeholder:<text>, button:<label>, or target:<contact_id>)`,
            });
            continue;
          }
          const paramKey = extra.slice(0, extraColon).trim().toLowerCase();
          const paramVal = extra.slice(extraColon + 1).trim();
          if (
            paramKey !== 'placeholder' &&
            paramKey !== 'button' &&
            paramKey !== 'target'
          ) {
            tagErrors.push({
              lineNum,
              message: `Unknown # INPUT parameter "${paramKey}" (expected placeholder, button, or target)`,
            });
          } else if (!paramVal) {
            tagErrors.push({
              lineNum,
              message: `Empty ${paramKey} in # INPUT`,
            });
          } else if (paramKey === 'target') {
            inputTargetRefs.push({ id: paramVal, lineNum });
          }
        }
      }
    }
  }

  return {
    contactRefs,
    inputTargetRefs,
    inputVars,
    assets,
    tagErrors,
    languageSensitiveHooks,
  };
}

function mergeManifestOverlay(base, overlay) {
  if (!overlay) {
    return {
      ...base,
      storyScope: 'root',
      theme: base.theme ? { ...base.theme, wallpaperAssetScope: 'root' } : undefined,
      files: Array.isArray(base.files)
        ? base.files.map((f) => ({
            ...f,
            path: typeof f?.path === 'string' ? normalizeScenarioRelPath(f.path) : f?.path,
            assetScope: 'root',
          }))
        : base.files,
    };
  }

  const pickStr = (ov, fb) => (typeof ov === 'string' && ov.trim().length > 0 ? ov : fb);
  const rawOverlayStory =
    typeof overlay.storyFile === 'string' && overlay.storyFile.trim()
      ? overlay.storyFile.trim()
      : '';
  const storyScope = rawOverlayStory
    ? rawOverlayStory.startsWith('@shared/')
      ? 'root'
      : 'locale'
    : 'root';
  const resolvedStoryFile = rawOverlayStory
    ? stripSharedPrefix(rawOverlayStory).cleanPath
    : stripSharedPrefix(base.storyFile || 'story.ink').cleanPath;

  const mergedContacts = Array.isArray(base.contacts)
    ? base.contacts.map((c) => ({ ...c }))
    : [];
  if (Array.isArray(overlay.contacts)) {
    for (const ov of overlay.contacts) {
      if (!ov || typeof ov.id !== 'string' || !ov.id.trim()) {
        mergedContacts.push(ov);
        continue;
      }
      const idx = mergedContacts.findIndex((c) => c && c.id === ov.id);
      if (idx !== -1) {
        mergedContacts[idx] = { ...mergedContacts[idx], ...ov };
      } else {
        mergedContacts.push(ov);
      }
    }
  }

  const mergedFiles = Array.isArray(base.files)
    ? base.files.map((f) => ({
        ...f,
        path: typeof f?.path === 'string' ? normalizeScenarioRelPath(f.path) : f?.path,
        assetScope: 'root',
      }))
    : [];
  if (Array.isArray(overlay.files)) {
    for (const ov of overlay.files) {
      if (!ov || typeof ov.path !== 'string' || !ov.path.trim()) {
        mergedFiles.push(ov);
        continue;
      }
      const { isShared, cleanPath } = stripSharedPrefix(ov.path);
      const idx = mergedFiles.findIndex(
        (f) => typeof f?.path === 'string' && normalizeScenarioRelPath(f.path) === cleanPath
      );
      if (idx !== -1) {
        mergedFiles[idx] = {
          ...mergedFiles[idx],
          ...ov,
          path: cleanPath,
          assetScope: isShared ? 'root' : ov.localAsset ? 'locale' : 'root',
        };
      } else {
        mergedFiles.push({
          ...ov,
          path: cleanPath,
          assetScope: isShared ? 'root' : 'locale',
        });
      }
    }
  }

  return {
    ...base,
    title: pickStr(overlay.title, base.title),
    subtitle: pickStr(overlay.subtitle, base.subtitle),
    description: pickStr(overlay.description, base.description),
    startTime: pickStr(overlay.startTime, base.startTime),
    startDate: pickStr(overlay.startDate, base.startDate),
    liveClock: overlay.liveClock ?? base.liveClock,
    timeFormats:
      base.timeFormats || overlay.timeFormats
        ? { ...base.timeFormats, ...overlay.timeFormats }
        : undefined,
    dayLabel: pickStr(overlay.dayLabel, base.dayLabel),
    storyFile: resolvedStoryFile,
    storyScope,
    stringsFile: overlay.stringsFile,
    theme:
      base.theme || overlay.theme
        ? {
            ...base.theme,
            ...overlay.theme,
            wallpaperAssetScope: overlay.theme?.wallpaperImage ? 'locale' : 'root',
          }
        : undefined,
    playerPrompt:
      base.playerPrompt || overlay.playerPrompt
        ? { ...base.playerPrompt, ...overlay.playerPrompt }
        : undefined,
    showChatWaitingHints: overlay.showChatWaitingHints ?? base.showChatWaitingHints,
    contacts: mergedContacts,
    files: mergedFiles,
    initialNotes: overlay.initialNotes ?? base.initialNotes,
  };
}

function validateResolvedVariant({
  label,
  manifest,
  scenarioDir,
  contentDir,
  compiledCache,
  errors,
  warnings,
}) {
  if (typeof manifest.title !== 'string' || !manifest.title.trim()) {
    errors.push(`[${label}] scenario.json is missing required string "title".`);
  }

  const rawStartTime =
    typeof manifest.startTime === 'string' ? manifest.startTime.trim() : '';
  const isNowStartTime = rawStartTime.toLowerCase() === 'now';
  const hhmmMatch = /^(\d{1,2}):(\d{2})$/.exec(rawStartTime);
  const startHours = hhmmMatch ? Number(hhmmMatch[1]) : -1;
  const startMins = hhmmMatch ? Number(hhmmMatch[2]) : -1;
  const validHhmm =
    Boolean(hhmmMatch) &&
    startHours >= 0 &&
    startHours <= 23 &&
    startMins >= 0 &&
    startMins <= 59;
  if (!isNowStartTime && !validHhmm) {
    errors.push(
      `[${label}] scenario.json "startTime" must be a 24-hour "HH:MM" string or "now" (got ${JSON.stringify(manifest.startTime)}).`
    );
  }

  if (manifest.startDate !== undefined) {
    if (
      typeof manifest.startDate !== 'string' ||
      (!/^today$/i.test(manifest.startDate.trim()) &&
        !isValidIsoDateString(manifest.startDate.trim()))
    ) {
      errors.push(
        `[${label}] scenario.json "startDate" must be "today" or a valid "YYYY-MM-DD" date (got ${JSON.stringify(manifest.startDate)}).`
      );
    }
  }

  if (manifest.liveClock !== undefined && typeof manifest.liveClock !== 'boolean') {
    errors.push(`[${label}] scenario.json "liveClock" must be a boolean when provided.`);
  }

  if (manifest.timeFormats !== undefined) {
    if (
      typeof manifest.timeFormats !== 'object' ||
      manifest.timeFormats === null ||
      Array.isArray(manifest.timeFormats)
    ) {
      errors.push(`[${label}] scenario.json "timeFormats" must be an object when provided.`);
    } else {
      for (const [fmtKey, fmtVal] of Object.entries(manifest.timeFormats)) {
        if (!ALLOWED_TIME_FORMAT_KEYS.has(fmtKey)) {
          errors.push(
            `[${label}] scenario.json timeFormats.${fmtKey} is not a recognized key (expected date, time, timeSec, dateTime, or dateTimeSec).`
          );
        } else if (fmtVal !== undefined) {
          if (typeof fmtVal !== 'string' || !fmtVal.trim() || !isValidTimeFormat(fmtVal)) {
            errors.push(
              `[${label}] scenario.json timeFormats.${fmtKey} has invalid format ${JSON.stringify(fmtVal)}.`
            );
          }
        }
      }
    }
  }

  if (typeof manifest.dayLabel === 'string') {
    validateRelativeTimeTokensInText(
      manifest.dayLabel,
      'scenario.json dayLabel',
      label,
      errors
    );
  }

  const contactIds = new Set();
  if (!Array.isArray(manifest.contacts)) {
    errors.push(`[${label}] scenario.json "contacts" must be an array.`);
  } else {
    for (const contact of manifest.contacts) {
      if (!contact || typeof contact.id !== 'string' || !contact.id.trim()) {
        errors.push(`[${label}] Contact entry is missing a valid "id".`);
        continue;
      }
      if (typeof contact.name !== 'string' || !contact.name.trim()) {
        errors.push(`[${label}] Contact "${contact.id}" is missing a "name".`);
      }
      contactIds.add(contact.id);
    }
  }

  const fileScopeByPath = new Map();
  const nonAudioFilePaths = new Set();
  if (!Array.isArray(manifest.files)) {
    errors.push(`[${label}] scenario.json "files" must be an array.`);
  } else {
    for (const fileEntry of manifest.files) {
      if (!fileEntry || typeof fileEntry.path !== 'string' || !fileEntry.path.trim()) {
        errors.push(`[${label}] File catalog entry is missing a valid "path".`);
        continue;
      }
      if (typeof fileEntry.name !== 'string' || !fileEntry.name.trim()) {
        errors.push(`[${label}] File entry "${fileEntry.path}" is missing "name".`);
      }
      if (typeof fileEntry.folder !== 'string' || !fileEntry.folder.trim()) {
        errors.push(`[${label}] File entry "${fileEntry.path}" is missing "folder".`);
      }
      if (typeof fileEntry.kind !== 'string' || !fileEntry.kind.trim()) {
        errors.push(`[${label}] File entry "${fileEntry.path}" is missing "kind".`);
      }

      const normPath = normalizeScenarioRelPath(fileEntry.path);
      const scope = fileEntry.assetScope === 'locale' ? 'locale' : 'root';
      fileScopeByPath.set(normPath, scope);
      if (fileEntry.kind !== 'audio') {
        nonAudioFilePaths.add(normPath);
      }

      const fileBaseDir = scope === 'locale' ? contentDir : scenarioDir;
      checkAssetPath({
        label,
        baseDir: fileBaseDir,
        relPath: fileEntry.path,
        sourceLabel: 'scenario.json files[]',
        treatMissingAsWarning: fileEntry.kind === 'audio',
        errors,
        warnings,
      });

      if (typeof fileEntry.transcript === 'string') {
        validateRelativeTimeTokensInText(
          fileEntry.transcript,
          `scenario.json files["${fileEntry.path}"].transcript`,
          label,
          errors
        );
      }

      if (fileEntry.kind === 'markdown' || fileEntry.kind === 'text') {
        const { cleanPath } = stripSharedPrefix(fileEntry.path);
        const resolvedDocPath = path.resolve(fileBaseDir, cleanPath);
        if (isInsideDir(resolvedDocPath, fileBaseDir) && fs.existsSync(resolvedDocPath)) {
          try {
            const docText = fs.readFileSync(resolvedDocPath, 'utf8');
            validateRelativeTimeTokensInText(docText, cleanPath, label, errors);
          } catch {
            // File readability handled elsewhere
          }
        }
      }
    }
  }

  if (manifest.initialNotes !== undefined) {
    if (!Array.isArray(manifest.initialNotes)) {
      errors.push(`[${label}] scenario.json "initialNotes" must be an array when provided.`);
    } else {
      const seenNoteIds = new Set();
      manifest.initialNotes.forEach((noteEntry, idx) => {
        if (!noteEntry || typeof noteEntry !== 'object' || Array.isArray(noteEntry)) {
          errors.push(`[${label}] scenario.json initialNotes[${idx}] must be an object.`);
          return;
        }
        if (typeof noteEntry.title !== 'string' || !noteEntry.title.trim()) {
          errors.push(
            `[${label}] scenario.json initialNotes[${idx}] is missing a non-empty string "title".`
          );
        } else {
          validateRelativeTimeTokensInText(
            noteEntry.title,
            `scenario.json initialNotes[${idx}].title`,
            label,
            errors
          );
        }
        if (typeof noteEntry.content !== 'string') {
          errors.push(
            `[${label}] scenario.json initialNotes[${idx}] must have a string "content".`
          );
        } else {
          validateRelativeTimeTokensInText(
            noteEntry.content,
            `scenario.json initialNotes[${idx}].content`,
            label,
            errors
          );
        }
        if (noteEntry.id !== undefined) {
          if (typeof noteEntry.id !== 'string' || !noteEntry.id.trim()) {
            errors.push(
              `[${label}] scenario.json initialNotes[${idx}].id must be a non-empty string when provided.`
            );
          } else {
            const trimmedId = noteEntry.id.trim();
            if (seenNoteIds.has(trimmedId)) {
              errors.push(`[${label}] Duplicate initialNotes id "${trimmedId}" in scenario.json.`);
            }
            seenNoteIds.add(trimmedId);
          }
        }
        if (
          noteEntry.updatedAt !== undefined &&
          (typeof noteEntry.updatedAt !== 'string' || !noteEntry.updatedAt.trim())
        ) {
          errors.push(
            `[${label}] scenario.json initialNotes[${idx}].updatedAt must be a non-empty string when provided.`
          );
        } else if (typeof noteEntry.updatedAt === 'string') {
          validateRelativeTimeTokensInText(
            noteEntry.updatedAt,
            `scenario.json initialNotes[${idx}].updatedAt`,
            label,
            errors
          );
        }
      });
    }
  }

  if (manifest.theme !== undefined) {
    if (typeof manifest.theme !== 'object' || manifest.theme === null || Array.isArray(manifest.theme)) {
      errors.push(`[${label}] scenario.json "theme" must be an object when provided.`);
    } else if (typeof manifest.theme.wallpaperImage === 'string' && manifest.theme.wallpaperImage.trim()) {
      const wpScope = manifest.theme.wallpaperAssetScope === 'locale' ? 'locale' : 'root';
      checkAssetPath({
        label,
        baseDir: wpScope === 'locale' ? contentDir : scenarioDir,
        relPath: manifest.theme.wallpaperImage,
        sourceLabel: 'scenario.json theme.wallpaperImage',
        treatMissingAsWarning: false,
        errors,
        warnings,
      });
    }
  }

  let promptVarName = null;
  if (manifest.playerPrompt !== undefined) {
    const pp = manifest.playerPrompt;
    if (typeof pp !== 'object' || pp === null || Array.isArray(pp)) {
      errors.push(`[${label}] scenario.json "playerPrompt" must be an object when provided.`);
    } else {
      for (const boolField of ['enabled', 'required']) {
        if (pp[boolField] !== undefined && typeof pp[boolField] !== 'boolean') {
          errors.push(`[${label}] scenario.json playerPrompt.${boolField} must be a boolean.`);
        }
      }
      for (const strField of ['variableName', 'label', 'placeholder', 'helperText', 'defaultValue']) {
        if (pp[strField] !== undefined && typeof pp[strField] !== 'string') {
          errors.push(`[${label}] scenario.json playerPrompt.${strField} must be a string.`);
        }
      }
      if (typeof pp.variableName === 'string' && pp.variableName.trim()) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(pp.variableName.trim())) {
          errors.push(
            `[${label}] scenario.json playerPrompt.variableName "${pp.variableName}" must be a valid identifier (/^[A-Za-z_][A-Za-z0-9_]*$/).`
          );
        }
      }
      if (pp.enabled !== false) {
        promptVarName =
          typeof pp.variableName === 'string' && pp.variableName.trim()
            ? pp.variableName.trim()
            : 'player_name';
      }
    }
  }

  if (manifest.showChatWaitingHints !== undefined && typeof manifest.showChatWaitingHints !== 'boolean') {
    errors.push(`[${label}] scenario.json "showChatWaitingHints" must be a boolean when provided.`);
  }

  const storyFileRef =
    typeof manifest.storyFile === 'string' && manifest.storyFile.trim()
      ? manifest.storyFile
      : 'story.ink';
  const storyBaseCandidates =
    manifest.storyScope === 'locale'
      ? [contentDir]
      : contentDir === scenarioDir
        ? [scenarioDir]
        : [scenarioDir, contentDir];

  let storyBaseDir = storyBaseCandidates[0];
  let entryInkPath = storyFileRef.toLowerCase().endsWith('.ink')
    ? path.resolve(storyBaseDir, storyFileRef)
    : path.join(storyBaseDir, 'story.ink');

  if (storyBaseCandidates.length > 1) {
    const rootInk = storyFileRef.toLowerCase().endsWith('.ink')
      ? path.resolve(scenarioDir, storyFileRef)
      : path.join(scenarioDir, 'story.ink');
    const rootJson = path.resolve(scenarioDir, storyFileRef.replace(/\.ink$/i, '.json'));
    if (!fs.existsSync(rootInk) && !fs.existsSync(rootJson)) {
      storyBaseDir = contentDir;
      entryInkPath = storyFileRef.toLowerCase().endsWith('.ink')
        ? path.resolve(contentDir, storyFileRef)
        : path.join(contentDir, 'story.ink');
    }
  }

  const isSharedRootStory = contentDir !== scenarioDir && storyBaseDir === scenarioDir;

  if (!fs.existsSync(entryInkPath)) {
    const jsonFallback = path.resolve(storyBaseDir, storyFileRef.replace(/\.ink$/i, '.json'));
    if (!fs.existsSync(jsonFallback)) {
      errors.push(`[${label}] No .ink entrypoint or precompiled .json story found.`);
    }
  } else if (!compiledCache || !compiledCache.has(entryInkPath)) {
    try {
      const result = compileInkFile(entryInkPath, storyBaseDir);
      compiledCache?.set(entryInkPath, true);
      for (const warn of result.warnings) {
        warnings.push(`[${label}] Ink warning (${path.basename(entryInkPath)}): ${warn}`);
      }
    } catch (err) {
      compiledCache?.set(entryInkPath, false);
      errors.push(
        `[${label}] Ink compile error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const inkFiles = collectInkFiles(
    storyBaseDir,
    storyBaseDir,
    {},
    { excludeDirs: storyBaseDir === scenarioDir ? ['locales'] : [] }
  );
  if (promptVarName && Object.keys(inkFiles).length > 0) {
    const varDeclRe = new RegExp(`^\\s*VAR\\s+${promptVarName}\\b`, 'm');
    const hasVarDecl = Object.values(inkFiles).some((src) => varDeclRe.test(src));
    if (!hasVarDecl) {
      warnings.push(
        `[${label}] playerPrompt is enabled for "${promptVarName}", but no \`VAR ${promptVarName} = "..."\` declaration was found in .ink files (it will still work in Markdown {{${promptVarName}}} templates).`
      );
    }
  }

  for (const [relInkPath, inkSource] of Object.entries(inkFiles)) {
    const {
      contactRefs,
      inputTargetRefs,
      inputVars,
      assets,
      tagErrors,
      languageSensitiveHooks,
    } = scanInkTags(inkSource);
    for (const err of tagErrors) {
      errors.push(`[${label}] ${relInkPath}:${err.lineNum} ${err.message}`);
    }
    if (isSharedRootStory) {
      for (const hook of languageSensitiveHooks) {
        warnings.push(
          `[${label}] ${relInkPath}:${hook.lineNum} uses language-sensitive # EVENT_HOOK (${hook.eventKind}:${hook.target}) in a shared story — prefer sender:<id> or id:<note_id>.`
        );
      }
    }
    for (const ref of contactRefs) {
      if (!contactIds.has(ref.id)) {
        warnings.push(
          `[${label}] ${relInkPath}:${ref.lineNum} references # ${ref.tag}: "${ref.id}" which is not in scenario.json contacts[].`
        );
      }
    }
    for (const ref of inputTargetRefs) {
      if (!contactIds.has(ref.id)) {
        errors.push(
          `[${label}] ${relInkPath}:${ref.lineNum} # INPUT target "${ref.id}" is not in scenario.json contacts[].`
        );
      }
    }
    for (const iv of inputVars) {
      const varDeclRe = new RegExp(`^\\s*VAR\\s+${iv.variableName}\\b`, 'm');
      const hasVarDecl = Object.values(inkFiles).some((src) => varDeclRe.test(src));
      if (!hasVarDecl) {
        warnings.push(
          `[${label}] ${relInkPath}:${iv.lineNum} # INPUT uses "${iv.variableName}", but no \`VAR ${iv.variableName} = ""\` declaration was found in .ink files.`
        );
      }
    }
    for (const asset of assets) {
      const { isShared, cleanPath } = stripSharedPrefix(asset.path);
      const mappedScope = fileScopeByPath.get(cleanPath);
      const assetBaseDir =
        isShared || mappedScope === 'root' ? scenarioDir : contentDir;

      checkAssetPath({
        label,
        baseDir: assetBaseDir,
        relPath: asset.path,
        sourceLabel: `${relInkPath}:${asset.lineNum} (# ${asset.kind})`,
        treatMissingAsWarning: Boolean(asset.isAudio),
        errors,
        warnings,
      });
    }
  }

  return {
    contactIds,
    nonAudioFilePaths,
    promptVarName,
    isSharedRootStory,
    storyBaseDir,
  };
}

export function validateScenarios(scenariosDir = resolveScenariosDir()) {
  const resolvedDir = path.resolve(scenariosDir);
  const errors = [];
  const warnings = [];
  let scenariosChecked = 0;

  if (!fs.existsSync(resolvedDir)) {
    return {
      ok: false,
      errors: [`Scenarios directory not found: ${resolvedDir}`],
      warnings,
      scenariosChecked,
    };
  }

  const indexPath = path.join(resolvedDir, 'index.json');
  if (!fs.existsSync(indexPath)) {
    return {
      ok: false,
      errors: [`Missing scenario registry: ${indexPath}`],
      warnings,
      scenariosChecked,
    };
  }

  let indexEntries;
  try {
    indexEntries = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Invalid JSON in ${indexPath}: ${err instanceof Error ? err.message : String(err)}`,
      ],
      warnings,
      scenariosChecked,
    };
  }

  if (!Array.isArray(indexEntries) || indexEntries.length === 0) {
    return {
      ok: false,
      errors: [`${indexPath} must be a non-empty JSON array of scenario entries.`],
      warnings,
      scenariosChecked,
    };
  }

  const seenIds = new Set();

  for (const entry of indexEntries) {
    const scenarioId = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!scenarioId) {
      errors.push('Scenario entry in index.json is missing a non-empty string "id".');
      continue;
    }

    if (seenIds.has(scenarioId)) {
      errors.push(`Duplicate scenario id "${scenarioId}" in index.json.`);
      continue;
    }
    seenIds.add(scenarioId);

    const scenarioDir = path.join(resolvedDir, scenarioId);
    if (!isInsideDir(scenarioDir, resolvedDir) || !fs.existsSync(scenarioDir)) {
      errors.push(`[${scenarioId}] Scenario directory not found: ${scenarioDir}`);
      continue;
    }

    scenariosChecked += 1;

    const manifestPath = path.join(scenarioDir, 'scenario.json');
    if (!fs.existsSync(manifestPath)) {
      errors.push(`[${scenarioId}] Missing manifest: ${manifestPath}`);
      continue;
    }

    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      errors.push(
        `[${scenarioId}] Invalid JSON in scenario.json: ${err instanceof Error ? err.message : String(err)}`
      );
      continue;
    }

    if (typeof manifest.id !== 'string' || !manifest.id.trim()) {
      errors.push(`[${scenarioId}] scenario.json is missing required string "id".`);
    } else if (manifest.id !== scenarioId) {
      warnings.push(
        `[${scenarioId}] scenario.json "id" ("${manifest.id}") differs from folder/index id ("${scenarioId}").`
      );
    }

    if (manifest.locale !== undefined) {
      if (typeof manifest.locale !== 'string' || !VALID_LOCALE_RE.test(manifest.locale.trim())) {
        errors.push(
          `[${scenarioId}] scenario.json "locale" must be a valid BCP-47 language tag (got ${JSON.stringify(manifest.locale)}).`
        );
      }
    }

    const isMultilingual = manifest.locales !== undefined;
    if (isMultilingual) {
      if (!Array.isArray(manifest.locales) || manifest.locales.length === 0) {
        errors.push(`[${scenarioId}] scenario.json "locales" must be a non-empty array when provided.`);
        continue;
      }

      const normalizedLocales = [];
      const seenLocales = new Set();
      for (const rawLoc of manifest.locales) {
        if (typeof rawLoc !== 'string' || !VALID_LOCALE_RE.test(rawLoc.trim())) {
          errors.push(
            `[${scenarioId}] Invalid locale entry in "locales": ${JSON.stringify(rawLoc)}`
          );
          continue;
        }
        const norm = normalizeLocaleCode(rawLoc);
        if (seenLocales.has(norm)) {
          errors.push(`[${scenarioId}] Duplicate locale "${norm}" in scenario.json "locales".`);
          continue;
        }
        seenLocales.add(norm);
        normalizedLocales.push(norm);
      }

      let defaultLocale = normalizedLocales[0];
      if (manifest.defaultLocale !== undefined) {
        if (
          typeof manifest.defaultLocale !== 'string' ||
          !VALID_LOCALE_RE.test(manifest.defaultLocale.trim())
        ) {
          errors.push(
            `[${scenarioId}] scenario.json "defaultLocale" must be a valid language tag (got ${JSON.stringify(manifest.defaultLocale)}).`
          );
        } else {
          const normDefault = normalizeLocaleCode(manifest.defaultLocale);
          if (!seenLocales.has(normDefault)) {
            errors.push(
              `[${scenarioId}] scenario.json "defaultLocale" ("${normDefault}") must be listed in "locales".`
            );
          } else {
            defaultLocale = normDefault;
          }
        }
      }

      const compiledCache = new Map();
      const overlaysByLocale = new Map();
      const variantStats = new Map();
      for (const loc of normalizedLocales) {
        const localeDir = path.join(scenarioDir, 'locales', loc);
        if (!isInsideDir(localeDir, scenarioDir) || !fs.existsSync(localeDir)) {
          errors.push(`[${scenarioId}:${loc}] Missing locale directory: ${localeDir}`);
          continue;
        }
        const overlayPath = path.join(localeDir, 'scenario.json');
        if (!fs.existsSync(overlayPath)) {
          errors.push(`[${scenarioId}:${loc}] Missing locale manifest: ${overlayPath}`);
          continue;
        }

        let overlay;
        try {
          overlay = JSON.parse(fs.readFileSync(overlayPath, 'utf8'));
        } catch (err) {
          errors.push(
            `[${scenarioId}:${loc}] Invalid JSON in locales/${loc}/scenario.json: ${err instanceof Error ? err.message : String(err)}`
          );
          continue;
        }

        if (!overlay || typeof overlay !== 'object' || Array.isArray(overlay)) {
          errors.push(`[${scenarioId}:${loc}] locales/${loc}/scenario.json must be a JSON object.`);
          continue;
        }

        if (
          overlay.stringsFile !== undefined &&
          overlay.stringsFile !== false &&
          (typeof overlay.stringsFile !== 'string' || !overlay.stringsFile.trim())
        ) {
          errors.push(
            `[${scenarioId}:${loc}] locales/${loc}/scenario.json "stringsFile" must be a non-empty string or false.`
          );
        }

        overlaysByLocale.set(loc, overlay);
        const merged = mergeManifestOverlay(manifest, overlay);
        const stats = validateResolvedVariant({
          label: `${scenarioId}:${loc}`,
          manifest: merged,
          scenarioDir,
          contentDir: localeDir,
          compiledCache,
          errors,
          warnings,
        });
        variantStats.set(loc, stats);
      }

      // Validate shared-story # ID: tags & locales/<lang>/strings.json catalogs
      const usesSharedStory = Array.from(variantStats.values()).some(
        (s) => s.isSharedRootStory
      );
      if (usesSharedStory) {
        const rootInkFiles = collectInkFiles(
          scenarioDir,
          scenarioDir,
          {},
          { excludeDirs: ['locales'] }
        );
        const entries = scanInkTranslatableEntries(rootInkFiles);
        const seenStringIds = new Map();
        let untaggedCount = 0;

        for (const entry of entries) {
          if (entry.misplacedChoiceId) {
            errors.push(
              `[${scenarioId}] ${entry.file}:${entry.lineNum} places # ID: outside choice brackets "[...]". Move # ID: inside [Choice text # ID: <key>] so inkjs attaches it to choice.tags.`
            );
          }
          if (!entry.id) {
            untaggedCount += 1;
            continue;
          }
          if (seenStringIds.has(entry.id)) {
            const prev = seenStringIds.get(entry.id);
            errors.push(
              `[${scenarioId}] Duplicate # ID: "${entry.id}" at ${entry.file}:${entry.lineNum} (first defined at ${prev.file}:${prev.lineNum}).`
            );
          } else {
            seenStringIds.set(entry.id, entry);
          }
          if (entry.hasInlineLogic) {
            warnings.push(
              `[${scenarioId}] ${entry.file}:${entry.lineNum} (# ID: ${entry.id}) contains inline Ink conditional/alternation syntax — split into conditional Ink lines so each variant translates cleanly.`
            );
          }
        }

        if (untaggedCount > 0) {
          warnings.push(
            `[${scenarioId}] Shared story has ${untaggedCount} untagged translatable line(s)/choice(s). Run "dossier-os i18n extract --scenario ${scenarioId}" to assign # ID: tags.`
          );
        }

        const expectedKeys = buildExpectedKeys(entries);
        const expectedKeySet = new Set(expectedKeys.map((k) => k.key));

        for (const loc of normalizedLocales) {
          const stats = variantStats.get(loc);
          if (!stats?.isSharedRootStory) continue;
          const overlay = overlaysByLocale.get(loc);
          if (overlay?.stringsFile === false) continue;

          const isDefault = loc === defaultLocale;
          const hasExplicitStrings =
            typeof overlay?.stringsFile === 'string' && overlay.stringsFile.trim();
          const loaded = loadLocaleStrings(scenarioDir, loc, overlay);

          if (isDefault && !hasExplicitStrings && !loaded.exists) {
            continue;
          }

          if (loaded.parseError) {
            errors.push(`[${scenarioId}:${loc}] ${loaded.parseError}`);
            continue;
          }
          if (loaded.nonStringKeys.length > 0) {
            errors.push(
              `[${scenarioId}:${loc}] ${loaded.relPath} has non-string value(s) for key(s): ${loaded.nonStringKeys.slice(0, 5).join(', ')}.`
            );
          }

          if (!loaded.exists) {
            warnings.push(
              `[${scenarioId}:${loc}] Missing ${loaded.relPath} (all lines will fall back to ${defaultLocale}). Run "dossier-os i18n extract --scenario ${scenarioId}".`
            );
            continue;
          }

          let missingCount = 0;
          for (const item of expectedKeys) {
            const val = loaded.strings[item.key];
            if (typeof val !== 'string' || val.length === 0) {
              missingCount += 1;
            } else {
              validateRelativeTimeTokensInText(
                val,
                `${loaded.relPath} key "${item.key}"`,
                `${scenarioId}:${loc}`,
                errors
              );
              const trVars = extractPlaceholders(val);
              if (JSON.stringify(trVars) !== JSON.stringify(item.placeholders)) {
                warnings.push(
                  `[${scenarioId}:${loc}] ${loaded.relPath} key "${item.key}" placeholder mismatch (expected {${item.placeholders.join(', ')}}, got {${trVars.join(', ')}}).`
                );
              }
            }
          }
          if (missingCount > 0) {
            warnings.push(
              `[${scenarioId}:${loc}] ${loaded.relPath} has ${missingCount} missing or empty translation key(s).`
            );
          }

          const orphaned = Object.keys(loaded.strings).filter((k) => !expectedKeySet.has(k));
          if (orphaned.length > 0) {
            warnings.push(
              `[${scenarioId}:${loc}] ${loaded.relPath} has ${orphaned.length} orphaned key(s) not present in story.ink (${orphaned.slice(0, 3).join(', ')}).`
            );
          }
        }
      }

      // Cross-locale parity warnings against defaultLocale
      const baseStats = defaultLocale ? variantStats.get(defaultLocale) : null;
      if (baseStats) {
        for (const [loc, stats] of variantStats.entries()) {
          if (loc === defaultLocale) continue;
          for (const cid of baseStats.contactIds) {
            if (!stats.contactIds.has(cid)) {
              warnings.push(
                `[${scenarioId}:${loc}] Missing contact "${cid}" present in defaultLocale "${defaultLocale}".`
              );
            }
          }
          for (const fpath of baseStats.nonAudioFilePaths) {
            if (!stats.nonAudioFilePaths.has(fpath)) {
              warnings.push(
                `[${scenarioId}:${loc}] Missing non-audio file "${fpath}" present in defaultLocale "${defaultLocale}".`
              );
            }
          }
          if (baseStats.promptVarName !== stats.promptVarName) {
            warnings.push(
              `[${scenarioId}:${loc}] playerPrompt variableName (${stats.promptVarName ?? 'none'}) differs from defaultLocale "${defaultLocale}" (${baseStats.promptVarName ?? 'none'}).`
            );
          }
        }
      }
      continue;
    }

    // Legacy single-language scenario validation
    const normalizedSingle = mergeManifestOverlay(manifest, null);
    validateResolvedVariant({
      label: scenarioId,
      manifest: normalizedSingle,
      scenarioDir,
      contentDir: scenarioDir,
      errors,
      warnings,
    });

    // Also run resolveScenarioEntrypoints consistency check if multiple .ink files exist
    const entrypoints = resolveScenarioEntrypoints(scenarioDir);
    if (entrypoints.length === 0 && !fs.existsSync(path.join(scenarioDir, 'story.json'))) {
      // Already handled inside validateResolvedVariant, keep clean
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    scenariosChecked,
  };
}

function parseScenariosArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--scenarios' && argv[i + 1]) {
      return argv[i + 1];
    }
    if (arg.startsWith('--scenarios=')) {
      return arg.slice('--scenarios='.length);
    }
  }
  return undefined;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  const scenariosDir = resolveScenariosDir(parseScenariosArg(process.argv.slice(2)));
  const result = validateScenarios(scenariosDir);

  for (const warn of result.warnings) {
    console.warn(`[validate] warning: ${warn}`);
  }
  for (const err of result.errors) {
    console.error(`[validate] error: ${err}`);
  }

  console.log(
    `[validate] Checked ${result.scenariosChecked} scenario(s) in ${scenariosDir} — ${result.errors.length} error(s), ${result.warnings.length} warning(s).`
  );

  if (!result.ok) {
    process.exit(1);
  }
}
