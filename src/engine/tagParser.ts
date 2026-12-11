import type { Channel, EventHookType } from '../types/narrative';
import type { FileKind, FolderName } from '../types/scenario';

export interface ParsedVoiceNoteTag {
  path: string;
  duration?: string;
  transcript?: string;
  replaceLine?: boolean;
}

export interface ParsedFileUnlockTag {
  path: string;
  folder?: FolderName;
  name?: string;
}

export interface ParsedNoteAddTag {
  id?: string;
  title: string;
  content: string;
}

export interface ParsedEventHookTag {
  event: EventHookType;
  target: string;
  resumeMode: 'continue' | 'knot';
  targetKnot?: string;
}

export interface ParsedContactStatusTag {
  contactId: string;
  status: 'online' | 'away' | 'offline';
}

export interface ParsedInputTag {
  variableName: string;
  placeholder?: string;
  buttonLabel?: string;
  targetContactId?: string;
  targetKnot: string;
}

export interface ParsedTagBundle {
  stringId?: string;
  channel?: Channel;
  sender?: string;
  subject?: string;
  voiceNote?: ParsedVoiceNoteTag;
  attachments: string[];
  fileUnlocks: ParsedFileUnlockTag[];
  noteAdds: ParsedNoteAddTag[];
  advanceMinutes: number;
  setTimeMinutes?: number;
  setTimeNow?: boolean;
  setDayLabel?: string;
  contactUnlocks: string[];
  contactStatuses: ParsedContactStatusTag[];
  eventHooks: ParsedEventHookTag[];
  input?: ParsedInputTag;
  flagEmail: boolean;
  typingDelayMs?: number;
  delayMs?: number;
  silent: boolean;
  unknownTags: string[];
}

export function normalizeScenarioPath(rawPath: string): string {
  return rawPath.trim().replace(/^(\.\/|\/)+/, '').replace(/\\/g, '/');
}

export function parseClockMinutes(hhmm: string): number {
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(hhmm);
  if (!match) return 9 * 60;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return 9 * 60;
  return hours * 60 + minutes;
}

export function formatClock(totalMinutes: number): string {
  const wrapped = ((Math.floor(totalMinutes) % 1440) + 1440) % 1440;
  const hours24 = Math.floor(wrapped / 60);
  const mins = wrapped % 60;
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${String(hours12).padStart(2, '0')}:${String(mins).padStart(2, '0')} ${period}`;
}

export function formatClock24(totalMinutes: number): string {
  const wrapped = ((Math.floor(totalMinutes) % 1440) + 1440) % 1440;
  const hours24 = Math.floor(wrapped / 60);
  const mins = wrapped % 60;
  return `${String(hours24).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

export function getTimeOfDay(totalMinutes: number): string {
  const wrapped = ((Math.floor(totalMinutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(wrapped / 60);
  if (hour >= 5 && hour < 12) return 'Morning';
  if (hour >= 12 && hour < 14) return 'Midday';
  if (hour >= 14 && hour < 18) return 'Afternoon';
  if (hour >= 18 && hour < 22) return 'Evening';
  return 'Night';
}

export function inferFileMeta(relativePath: string): {
  name: string;
  kind: FileKind;
  folder: FolderName;
} {
  const normalized = normalizeScenarioPath(relativePath);
  const parts = normalized.split('/');
  const name = parts[parts.length - 1] || normalized;
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() ?? '' : '';

  if (ext === 'md' || ext === 'markdown') {
    return { name, kind: 'markdown', folder: 'Documents' };
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) {
    return { name, kind: 'image', folder: 'Images' };
  }
  if (['mp3', 'ogg', 'wav', 'm4a', 'webm'].includes(ext)) {
    return { name, kind: 'audio', folder: 'Voice Notes' };
  }
  return { name, kind: 'text', folder: 'Documents' };
}

function parseDelayMs(raw: string): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s)?\s*$/i.exec(raw);
  if (!match) return undefined;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return undefined;
  const unit = (match[2] ?? 'ms').toLowerCase();
  return unit === 's' ? Math.round(num * 1000) : Math.round(num);
}

function splitKeyColon(segment: string): { key: string; value: string } | null {
  const idx = segment.indexOf(':');
  if (idx === -1) return null;
  return {
    key: segment.slice(0, idx).trim().toUpperCase(),
    value: segment.slice(idx + 1).trim(),
  };
}

function parseFolderName(raw?: string): FolderName | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'documents') return 'Documents';
  if (lower === 'images') return 'Images';
  if (lower === 'voice notes' || lower === 'voice_notes') return 'Voice Notes';
  if (lower === 'downloads') return 'Downloads';
  return undefined;
}

export function parseInkTags(rawTags: string[]): ParsedTagBundle {
  const bundle: ParsedTagBundle = {
    attachments: [],
    fileUnlocks: [],
    noteAdds: [],
    advanceMinutes: 0,
    contactUnlocks: [],
    contactStatuses: [],
    eventHooks: [],
    flagEmail: false,
    silent: false,
    unknownTags: [],
  };

  for (const raw of rawTags) {
    const trimmed = raw.trim().replace(/\\\|/g, '|');
    if (!trimmed) continue;

    const bareUpper = trimmed.toUpperCase();
    if (bareUpper === 'FLAG_EMAIL') {
      bundle.flagEmail = true;
      continue;
    }
    if (bareUpper === 'SILENT') {
      bundle.silent = true;
      continue;
    }

    const parts = trimmed.split('|').map((p) => p.trim()).filter(Boolean);
    const primary = splitKeyColon(parts[0] ?? trimmed);
    if (!primary) {
      bundle.unknownTags.push(trimmed);
      continue;
    }

    const { key, value } = primary;

    switch (key) {
      case 'ID': {
        if (value) bundle.stringId = value;
        break;
      }
      case 'CHANNEL': {
        const ch = value.toLowerCase();
        if (ch === 'chat' || ch === 'email') {
          bundle.channel = ch;
        } else {
          bundle.unknownTags.push(trimmed);
        }
        break;
      }
      case 'SENDER': {
        if (value) bundle.sender = value;
        break;
      }
      case 'SUBJECT': {
        if (value) bundle.subject = value;
        break;
      }
      case 'VOICE_LINE':
      case 'VOICE_NOTE': {
        const path = normalizeScenarioPath(value);
        if (!path) break;
        let duration: string | undefined;
        let transcript: string | undefined;

        for (const extra of parts.slice(1)) {
          const kv = splitKeyColon(extra);
          if (!kv) continue;
          if (kv.key === 'DURATION' && kv.value) {
            duration = kv.value;
          } else if (kv.key === 'TRANSCRIPT' && kv.value) {
            transcript = kv.value;
          }
        }
        bundle.voiceNote = {
          path,
          duration,
          transcript,
          replaceLine: key === 'VOICE_LINE',
        };
        break;
      }
      case 'ATTACHMENT': {
        const path = normalizeScenarioPath(value);
        if (path) bundle.attachments.push(path);
        break;
      }
      case 'FILE_UNLOCK': {
        const path = normalizeScenarioPath(value);
        if (!path) break;
        let folder: FolderName | undefined;
        let name: string | undefined;
        for (const extra of parts.slice(1)) {
          const kv = splitKeyColon(extra);
          if (!kv) continue;
          if (kv.key === 'FOLDER') folder = parseFolderName(kv.value);
          if (kv.key === 'NAME' && kv.value) name = kv.value;
        }
        bundle.fileUnlocks.push({ path, folder, name });
        break;
      }
      case 'NOTE_ADD': {
        if (!value) {
          bundle.unknownTags.push(trimmed);
          break;
        }
        let id: string | undefined;
        let content = '';
        for (const extra of parts.slice(1)) {
          const kv = splitKeyColon(extra);
          if (!kv) continue;
          if (kv.key === 'CONTENT') {
            content = kv.value.replace(/\\n/g, '\n');
          } else if (kv.key === 'ID' && kv.value) {
            id = kv.value;
          }
        }
        bundle.noteAdds.push({ id, title: value, content });
        break;
      }
      case 'ADVANCE_TIME': {
        const mins = Number.parseInt(value, 10);
        if (!Number.isNaN(mins) && mins > 0) {
          bundle.advanceMinutes += mins;
        }
        break;
      }
      case 'SET_TIME': {
        if (value.trim().toLowerCase() === 'now') {
          bundle.setTimeNow = true;
          bundle.setTimeMinutes = undefined;
          break;
        }
        const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value);
        if (!match) {
          bundle.unknownTags.push(trimmed);
          break;
        }
        const hours = Number(match[1]);
        const mins = Number(match[2]);
        if (hours < 0 || hours > 23 || mins < 0 || mins > 59) {
          bundle.unknownTags.push(trimmed);
          break;
        }
        bundle.setTimeNow = false;
        bundle.setTimeMinutes = hours * 60 + mins;
        break;
      }
      case 'SET_DAY': {
        if (value) {
          bundle.setDayLabel = value;
        }
        break;
      }
      case 'CONTACT_UNLOCK': {
        if (value) {
          bundle.contactUnlocks.push(value);
        }
        break;
      }
      case 'CONTACT_STATUS': {
        const rawStatus = (parts[1] ?? '').trim().toLowerCase();
        const statusValue = rawStatus.startsWith('status:')
          ? rawStatus.slice('status:'.length).trim()
          : rawStatus;
        if (
          value &&
          (statusValue === 'online' ||
            statusValue === 'away' ||
            statusValue === 'offline')
        ) {
          bundle.contactStatuses.push({
            contactId: value,
            status: statusValue,
          });
        } else {
          bundle.unknownTags.push(trimmed);
        }
        break;
      }
      case 'EVENT_HOOK': {
        // Supports:
        // on_file_open:<path> [=> <knot>]
        // on_audio_play:<path> [=> <knot>]
        // on_email_read:<sender_or_subject> [=> <knot>]
        // on_note_open:<id_or_title> [=> <knot>]
        // on_var_change:<var>[=<value>] [=> <knot>]
        const hookMatch =
          /^(on_file_open|on_audio_play|on_email_read|on_note_open|on_var_change):(.+?)(?:\s*(?:=>|->)\s*([A-Za-z0-9_.]+))?$/i.exec(
            value
          );
        if (hookMatch) {
          const event = hookMatch[1].toLowerCase() as EventHookType;
          const rawTarget = hookMatch[2].trim();
          let target: string;
          if (event === 'on_var_change') {
            const eqIdx = rawTarget.indexOf('=');
            const varName =
              eqIdx === -1 ? rawTarget : rawTarget.slice(0, eqIdx).trim();
            const expectedVal =
              eqIdx === -1 ? null : rawTarget.slice(eqIdx + 1).trim();
            if (
              !/^[A-Za-z_][A-Za-z0-9_]*$/.test(varName) ||
              (expectedVal !== null && expectedVal.length === 0)
            ) {
              bundle.unknownTags.push(trimmed);
              break;
            }
            target = expectedVal === null ? varName : `${varName}=${expectedVal}`;
          } else {
            target =
              event === 'on_email_read' || event === 'on_note_open'
                ? rawTarget
                : normalizeScenarioPath(rawTarget);
          }
          const targetKnot = hookMatch[3]?.trim();
          bundle.eventHooks.push({
            event,
            target,
            resumeMode: targetKnot ? 'knot' : 'continue',
            targetKnot,
          });
        } else {
          bundle.unknownTags.push(trimmed);
        }
        break;
      }
      case 'TYPING_DELAY': {
        const ms = Number.parseInt(value, 10);
        if (!Number.isNaN(ms) && ms >= 0) {
          bundle.typingDelayMs = ms;
        }
        break;
      }
      case 'DELAY': {
        const ms = parseDelayMs(value);
        if (ms !== undefined) {
          bundle.delayMs = ms;
        } else {
          bundle.unknownTags.push(trimmed);
        }
        break;
      }
      case 'INPUT': {
        const colonIdx = trimmed.indexOf(':');
        const rawBody = colonIdx === -1 ? '' : trimmed.slice(colonIdx + 1).trim();
        const arrowMatch = /^(.*?)\s*(?:=>|->)\s*([A-Za-z0-9_.]+)\s*$/.exec(rawBody);
        if (!arrowMatch) {
          bundle.unknownTags.push(trimmed);
          break;
        }
        const beforeArrow = arrowMatch[1].trim();
        const targetKnot = arrowMatch[2].trim();
        const inputParts = beforeArrow
          .split('|')
          .map((p) => p.trim())
          .filter(Boolean);
        const variableName = inputParts[0] ?? '';
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variableName)) {
          bundle.unknownTags.push(trimmed);
          break;
        }

        let placeholder: string | undefined;
        let buttonLabel: string | undefined;
        let targetContactId: string | undefined;
        for (const extra of inputParts.slice(1)) {
          const kv = splitKeyColon(extra);
          if (!kv) continue;
          if (kv.key === 'PLACEHOLDER' && kv.value) {
            placeholder = kv.value;
          } else if (kv.key === 'BUTTON' && kv.value) {
            buttonLabel = kv.value;
          } else if (kv.key === 'TARGET' && kv.value) {
            targetContactId = kv.value;
          }
        }

        bundle.input = {
          variableName,
          placeholder,
          buttonLabel,
          targetContactId,
          targetKnot,
        };
        break;
      }
      default: {
        bundle.unknownTags.push(trimmed);
      }
    }
  }

  return bundle;
}
