import { create } from 'zustand';
import type { Story } from 'inkjs/full';
import type {
  ActiveChoice,
  Channel,
  ChatMessage,
  DebugLogEntry,
  EmailMessage,
  EventHook,
  EventHookType,
  PendingChatInput,
} from '../types/narrative';
import type {
  AppId,
  NoteItem,
  ToastNotification,
  VirtualFile,
  WindowState,
} from '../types/os';
import type {
  Contact,
  FolderName,
  ScenarioLocale,
  ScenarioManifest,
} from '../types/scenario';
import {
  detectBrowserAppLocale,
  getTranslations,
  isSupportedAppLocale,
  normalizeScenarioLocale,
  resolveAppLocale,
  type AppLocale,
} from '../engine/i18n';
import {
  fetchAuthStatus,
  submitLogin,
  submitLogout,
  type LoginResult,
} from '../engine/authClient';
import {
  AuthRequiredError,
  fetchScenarioIndex,
  loadScenarioBundle,
  resolveScenarioVariant,
  type ScenarioSummary,
  type ScenarioVariantSummary,
} from '../engine/scenarioLoader';
import { playNotificationChime } from '../engine/soundEffects';
import type { RelativeTimeContext } from '../engine/relativeTime';
import {
  resolveLocalizedFileUnlockName,
  resolveLocalizedLine,
  resolveLocalizedNote,
  resolveLocalizedTagValue,
  type StoryStringCatalog,
} from '../engine/storyStrings';
import {
  formatClock24,
  inferFileMeta,
  normalizeScenarioPath,
  parseClockMinutes,
  parseInkTags,
} from '../engine/tagParser';
import {
  interpolateTemplate,
  normalizePlayerPrompt,
  sanitizePlayerInput,
} from '../engine/templateVars';

const STORAGE_PREFIX = 'dossier-os:v2:';
const ACTIVE_SCENARIO_KEY = 'dossier-os:v2:active-scenario';
const CHECKPOINTS_PREFIX = 'dossier-os:v2:checkpoints:';
const APP_LOCALE_KEY = 'dossier-os:v2:app-locale';

function loadInitialAppLocale(): AppLocale {
  try {
    const stored = localStorage.getItem(APP_LOCALE_KEY);
    if (isSupportedAppLocale(stored)) {
      return stored;
    }
  } catch {
    // Ignore storage access errors gracefully
  }
  return detectBrowserAppLocale();
}

function makeSnapshotKey(scenarioId: string, locale: ScenarioLocale): string {
  return `${STORAGE_PREFIX}${scenarioId}:${normalizeScenarioLocale(locale)}`;
}

function makeLegacySnapshotKey(scenarioId: string): string {
  return `${STORAGE_PREFIX}${scenarioId}`;
}

function makeCheckpointsKey(scenarioId: string, locale: ScenarioLocale): string {
  return `${CHECKPOINTS_PREFIX}${scenarioId}:${normalizeScenarioLocale(locale)}`;
}

function makeLegacyCheckpointsKey(scenarioId: string): string {
  return `${CHECKPOINTS_PREFIX}${scenarioId}`;
}

function readSnapshotRaw(
  scenarioId: string,
  locale: ScenarioLocale,
  defaultLocale?: ScenarioLocale
): string | null {
  try {
    const scoped = localStorage.getItem(makeSnapshotKey(scenarioId, locale));
    if (scoped) return scoped;

    const normLocale = normalizeScenarioLocale(locale);
    const normDefault = defaultLocale
      ? normalizeScenarioLocale(defaultLocale)
      : normLocale;
    if (normLocale === normDefault) {
      const legacy = localStorage.getItem(makeLegacySnapshotKey(scenarioId));
      if (!legacy) return null;
      const parsed = JSON.parse(legacy) as Partial<PersistedSnapshot>;
      if (
        !parsed.scenarioLocale ||
        normalizeScenarioLocale(parsed.scenarioLocale) === normLocale
      ) {
        return legacy;
      }
    }
  } catch {
    // Ignore storage access or parse errors gracefully
  }
  return null;
}

function readActiveScenario(): { scenarioId: string; locale?: ScenarioLocale } | null {
  try {
    const raw = localStorage.getItem(ACTIVE_SCENARIO_KEY);
    if (!raw) return null;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { scenarioId?: unknown; locale?: unknown };
      if (typeof parsed.scenarioId === 'string' && parsed.scenarioId.trim()) {
        return {
          scenarioId: parsed.scenarioId.trim(),
          locale:
            typeof parsed.locale === 'string' && parsed.locale.trim()
              ? normalizeScenarioLocale(parsed.locale)
              : undefined,
        };
      }
      return null;
    }
    return { scenarioId: raw };
  } catch {
    return null;
  }
}

function writeActiveScenario(scenarioId: string, locale: ScenarioLocale): void {
  try {
    localStorage.setItem(
      ACTIVE_SCENARIO_KEY,
      JSON.stringify({
        scenarioId,
        locale: normalizeScenarioLocale(locale),
      })
    );
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export type AppPhase =
  | 'booting'
  | 'login'
  | 'start'
  | 'select_scenario'
  | 'scenario_setup'
  | 'desktop';

export interface SavedScenarioMeta {
  clockStr: string;
  dayLabel: string;
  playerName?: string;
  savedAt?: string;
}

let storyInstance: Story | null = null;
let storyStrings: StoryStringCatalog = {};
let sessionToken = 0;
let initStarted = false;
let queueRunning = false;
let pausedByContinueHook = false;

const CHAT_REACTION_PAUSE_MS = 600;
const CHAT_INTER_MESSAGE_GAP_MS = 550;
const CHAT_MIN_TYPING_MS = 1000;
const CHAT_MAX_TYPING_MS = 2800;
const CHAT_BASE_TYPING_MS = 750;
const CHAT_MS_PER_CHAR = 20;
const CHAT_VOICE_NOTE_DELAY_MS = 1500;
const CHAT_ATTACHMENT_DELAY_MS = 850;

const TOAST_STAGGER_MS = 1400;
const TOAST_DURATION_MS = 8000;
const TOAST_RESUME_GRACE_MS = 1500;
const MAX_VISIBLE_TOASTS = 3;

const EMAIL_SEND_ANIMATION_MS = 750;
const EMAIL_REPLY_DELAY_MS = 4500;
const EMAIL_ARRIVAL_DELAY_MS = 1500;
const EMAIL_SYNC_PULSE_MS = 800;

function computeChatTypingDelay(text: string): number {
  const length = text.trim().length;
  return Math.min(
    CHAT_MAX_TYPING_MS,
    Math.max(CHAT_MIN_TYPING_MS, CHAT_BASE_TYPING_MS + length * CHAT_MS_PER_CHAR)
  );
}

type DispatchBeat =
  | { kind: 'wait'; ms: number; showMailSync?: boolean }
  | { kind: 'advance_time'; minutes: number }
  | { kind: 'set_time'; minutes: number }
  | { kind: 'set_time_now' }
  | { kind: 'set_day'; dayLabel: string }
  | { kind: 'contact_unlock'; contactId: string }
  | { kind: 'contact_status'; contactId: string; status: 'online' | 'away' | 'offline' }
  | {
    kind: 'unlock_file';
    path: string;
    folder?: FolderName;
    name?: string;
    duration?: string;
    transcript?: string;
    receivedVia?: { channel: Channel; senderId: string };
    notify?: boolean;
    unlockedAtMs?: number;
  }
  | { kind: 'add_note'; id?: string; title: string; content: string }
  | { kind: 'chat'; message: ChatMessage; typingDelayMs: number }
  | {
    kind: 'email_line';
    senderId: string;
    subject?: string;
    line: string;
    attachments: string[];
    flagEmail: boolean;
  }
  | { kind: 'register_hook'; hook: EventHook }
  | { kind: 'set_choices'; choices: ActiveChoice[] }
  | { kind: 'set_input'; input: PendingChatInput | null };

interface ToastTimerEntry {
  remainingMs: number;
  startedAt: number | null;
  timeoutId: number | null;
}

const dispatchQueue: DispatchBeat[] = [];
const pendingToastQueue: ToastNotification[] = [];
const toastTimers = new Map<string, ToastTimerEntry>();
let toastQueueRunning = false;
let lastToastShownAt = 0;
let toastsPaused = false;

function clearToastTimer(id: string): void {
  const entry = toastTimers.get(id);
  if (entry?.timeoutId !== null && entry?.timeoutId !== undefined) {
    window.clearTimeout(entry.timeoutId);
  }
  toastTimers.delete(id);
}

function clearAllToastTimers(): void {
  for (const entry of toastTimers.values()) {
    if (entry.timeoutId !== null) {
      window.clearTimeout(entry.timeoutId);
    }
  }
  toastTimers.clear();
  toastsPaused = false;
}

function resetTransientQueues(): void {
  dispatchQueue.length = 0;
  queueRunning = false;
  pendingToastQueue.length = 0;
  toastQueueRunning = false;
  lastToastShownAt = 0;
  clearAllToastTimers();
}

export interface PersistedSnapshot {
  scenarioLocale?: ScenarioLocale;
  inkStateJson: string;
  clockMinutes: number;
  clockEpochMs?: number;
  liveClockOffsetMs?: number;
  dayLabel: string;
  contacts: Contact[];
  unlockedContactIds: string[];
  activeChannel: Channel;
  activeSenderId: string;
  activeEmailDraftId: string | null;
  chatMessages: ChatMessage[];
  unreadChatCounts: Record<string, number>;
  emails: EmailMessage[];
  files: VirtualFile[];
  notes: NoteItem[];
  unreadNotesCount?: number;
  activeChoices: ActiveChoice[];
  pendingInput?: PendingChatInput | null;
  pendingHooks: EventHook[];
  pausedByContinueHook: boolean;
  playerVariables?: Record<string, string>;
  sessionStartedAt?: string | null;
  savedAt?: string;
  debugLogs?: DebugLogEntry[];
}

export function getSavedScenarioMeta(
  scenarioId: string,
  locale?: ScenarioLocale,
  defaultLocale?: ScenarioLocale,
  variableName = 'player_name'
): SavedScenarioMeta | null {
  try {
    const targetLocale = normalizeScenarioLocale(locale ?? defaultLocale);
    const raw = readSnapshotRaw(scenarioId, targetLocale, defaultLocale);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Partial<PersistedSnapshot>;
    if (typeof saved.inkStateJson !== 'string') return null;
    const clockMinutes =
      typeof saved.clockMinutes === 'number' && Number.isFinite(saved.clockMinutes)
        ? saved.clockMinutes
        : 9 * 60;
    const dayLabel =
      typeof saved.dayLabel === 'string' && saved.dayLabel.trim()
        ? saved.dayLabel
        : 'Day 1';
    const playerName =
      saved.playerVariables && typeof saved.playerVariables[variableName] === 'string'
        ? saved.playerVariables[variableName].trim() || undefined
        : undefined;
    const savedAt =
      typeof saved.savedAt === 'string' && saved.savedAt.trim()
        ? saved.savedAt
        : undefined;
    return {
      clockStr: formatClock24(clockMinutes),
      dayLabel,
      playerName,
      savedAt,
    };
  } catch {
    return null;
  }
}

export function getResumableScenario(
  availableScenarios: ScenarioSummary[]
): {
  scenario: ScenarioSummary;
  locale: ScenarioLocale;
  variant: ScenarioVariantSummary;
  savedMeta: SavedScenarioMeta;
} | null {
  if (availableScenarios.length === 0) return null;

  const readMeta = (
    sc: ScenarioSummary,
    loc: ScenarioLocale
  ): SavedScenarioMeta | null => {
    const variant = resolveScenarioVariant(sc, loc);
    const varName =
      normalizePlayerPrompt(variant.playerPrompt, variant.locale)?.variableName ??
      'player_name';
    return getSavedScenarioMeta(sc.id, variant.locale, sc.defaultLocale, varName);
  };

  const active = readActiveScenario();
  if (active) {
    const activeScenario = availableScenarios.find(
      (sc) => sc.id === active.scenarioId
    );
    if (activeScenario) {
      const targetLoc = active.locale ?? activeScenario.defaultLocale;
      const variant = resolveScenarioVariant(activeScenario, targetLoc);
      const activeMeta = readMeta(activeScenario, variant.locale);
      if (activeMeta) {
        return {
          scenario: activeScenario,
          locale: variant.locale,
          variant,
          savedMeta: activeMeta,
        };
      }
    }
  }

  let best: {
    scenario: ScenarioSummary;
    locale: ScenarioLocale;
    variant: ScenarioVariantSummary;
    savedMeta: SavedScenarioMeta;
    ts: number;
  } | null = null;

  for (const sc of availableScenarios) {
    for (const loc of sc.availableLocales) {
      const variant = resolveScenarioVariant(sc, loc);
      const meta = readMeta(sc, variant.locale);
      if (!meta) continue;
      const parsedTs = meta.savedAt ? Date.parse(meta.savedAt) : Number.NaN;
      const ts = Number.isFinite(parsedTs) ? parsedTs : 0;
      if (!best || ts > best.ts) {
        best = {
          scenario: sc,
          locale: variant.locale,
          variant,
          savedMeta: meta,
          ts,
        };
      }
    }
  }

  return best
    ? {
        scenario: best.scenario,
        locale: best.locale,
        variant: best.variant,
        savedMeta: best.savedMeta,
      }
    : null;
}

export interface CheckpointRecord {
  id: string;
  name: string;
  savedAt: string;
  clockStr: string;
  dayLabel: string;
  snapshot: PersistedSnapshot;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const WINDOW_BASE_Z = 20;

function bringWindowToFront(
  windows: Record<AppId, WindowState>,
  appId: AppId,
  patch?: Partial<WindowState>
): { windows: Record<AppId, WindowState>; nextZIndex: number } {
  const ordered = (Object.keys(windows) as AppId[])
    .sort((a, b) => windows[a].zIndex - windows[b].zIndex)
    .filter((id) => id !== appId);
  ordered.push(appId);

  const nextWindows = { ...windows };
  ordered.forEach((id, idx) => {
    const base = windows[id];
    nextWindows[id] =
      id === appId && patch
        ? { ...base, ...patch, zIndex: WINDOW_BASE_Z + idx }
        : { ...base, zIndex: WINDOW_BASE_Z + idx };
  });

  return {
    windows: nextWindows,
    nextZIndex: WINDOW_BASE_Z + ordered.length,
  };
}

function createDefaultWindows(
  locale?: AppLocale | ScenarioLocale
): Record<AppId, WindowState> {
  const apps = getTranslations(locale).apps;
  return {
    messages: {
      id: 'messages',
      title: apps.messages,
      isOpen: true,
      isMinimized: false,
      isMaximized: false,
      zIndex: 23,
      position: { x: 96, y: 40 },
      size: { width: 820, height: 540 },
    },
    mail: {
      id: 'mail',
      title: apps.mail,
      isOpen: false,
      isMinimized: false,
      isMaximized: false,
      zIndex: 21,
      position: { x: 148, y: 64 },
      size: { width: 860, height: 550 },
    },
    explorer: {
      id: 'explorer',
      title: apps.explorer,
      isOpen: false,
      isMinimized: false,
      isMaximized: false,
      zIndex: 20,
      position: { x: 204, y: 84 },
      size: { width: 900, height: 560 },
    },
    notes: {
      id: 'notes',
      title: apps.notes,
      isOpen: false,
      isMinimized: false,
      isMaximized: false,
      zIndex: 22,
      position: { x: 260, y: 96 },
      size: { width: 680, height: 480 },
    },
    director: {
      id: 'director',
      title: apps.director,
      isOpen: false,
      isMinimized: false,
      isMaximized: false,
      zIndex: 24,
      position: { x: 300, y: 44 },
      size: { width: 720, height: 540 },
    },
  };
}

function loadCheckpointsFromStorage(
  scenarioId: string,
  locale: ScenarioLocale,
  defaultLocale?: ScenarioLocale
): CheckpointRecord[] {
  try {
    const scoped = localStorage.getItem(makeCheckpointsKey(scenarioId, locale));
    if (scoped) {
      const parsed = JSON.parse(scoped);
      return Array.isArray(parsed) ? (parsed as CheckpointRecord[]) : [];
    }

    const normLocale = normalizeScenarioLocale(locale);
    const normDefault = defaultLocale
      ? normalizeScenarioLocale(defaultLocale)
      : normLocale;
    if (normLocale === normDefault) {
      const legacy = localStorage.getItem(makeLegacyCheckpointsKey(scenarioId));
      if (!legacy) return [];
      const parsed = JSON.parse(legacy);
      return Array.isArray(parsed) ? (parsed as CheckpointRecord[]) : [];
    }
    return [];
  } catch {
    return [];
  }
}

function persistCheckpointsToStorage(
  scenarioId: string,
  locale: ScenarioLocale,
  checkpoints: CheckpointRecord[],
  defaultLocale?: ScenarioLocale
): void {
  try {
    localStorage.setItem(
      makeCheckpointsKey(scenarioId, locale),
      JSON.stringify(checkpoints)
    );
    const normLocale = normalizeScenarioLocale(locale);
    const normDefault = defaultLocale
      ? normalizeScenarioLocale(defaultLocale)
      : normLocale;
    if (normLocale === normDefault) {
      localStorage.removeItem(makeLegacyCheckpointsKey(scenarioId));
    }
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function parseIsoDateParts(
  raw?: string
): { year: number; month: number; day: number } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'today') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(year, month - 1, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function resolveInitialClock(
  manifest: ScenarioManifest,
  now = new Date()
): {
  clockMinutes: number;
  clockEpochMs: number;
  liveClockEnabled: boolean;
  liveClockOffsetMs: number;
} {
  const rawStartTime = (manifest.startTime || '09:00').trim();
  const isStartNow = rawStartTime.toLowerCase() === 'now';
  const customDate = parseIsoDateParts(manifest.startDate);

  let startDateObj: Date;
  let clockMinutes: number;

  if (isStartNow) {
    if (customDate) {
      startDateObj = new Date(
        customDate.year,
        customDate.month - 1,
        customDate.day,
        now.getHours(),
        now.getMinutes(),
        now.getSeconds(),
        now.getMilliseconds()
      );
    } else {
      startDateObj = new Date(now.getTime());
    }
    clockMinutes = startDateObj.getHours() * 60 + startDateObj.getMinutes();
  } else {
    clockMinutes = parseClockMinutes(rawStartTime);
    const wrapped = ((Math.floor(clockMinutes) % 1440) + 1440) % 1440;
    const hours = Math.floor(wrapped / 60);
    const mins = wrapped % 60;
    const baseYear = customDate?.year ?? now.getFullYear();
    const baseMonth = (customDate?.month ?? now.getMonth() + 1) - 1;
    const baseDay = customDate?.day ?? now.getDate();
    startDateObj = new Date(baseYear, baseMonth, baseDay, hours, mins, 0, 0);
  }

  const clockEpochMs = startDateObj.getTime();
  const liveClockEnabled =
    typeof manifest.liveClock === 'boolean' ? manifest.liveClock : isStartNow;
  const liveClockOffsetMs = clockEpochMs - now.getTime();

  return {
    clockMinutes,
    clockEpochMs,
    liveClockEnabled,
    liveClockOffsetMs,
  };
}

function getCurrentClockEpochMs(state: {
  liveClockEnabled: boolean;
  liveClockOffsetMs: number;
  clockEpochMs: number;
}): number {
  return state.liveClockEnabled
    ? Date.now() + state.liveClockOffsetMs
    : state.clockEpochMs;
}

function applySetTimeOnEpoch(baseEpochMs: number, targetMinutes: number): number {
  const d = new Date(baseEpochMs);
  const wrapped = ((Math.floor(targetMinutes) % 1440) + 1440) % 1440;
  d.setHours(Math.floor(wrapped / 60), wrapped % 60, 0, 0);
  return d.getTime();
}

function reconstructLegacyClockEpochMs(
  saved: Partial<PersistedSnapshot>,
  clockMinutes: number
): number {
  const parsedSession =
    typeof saved.sessionStartedAt === 'string'
      ? new Date(saved.sessionStartedAt)
      : null;
  const base =
    parsedSession && !Number.isNaN(parsedSession.getTime())
      ? parsedSession
      : new Date();
  return applySetTimeOnEpoch(base.getTime(), clockMinutes);
}

function buildInitialFiles(
  manifest: ScenarioManifest,
  startTime: string,
  startEpochMs: number
): VirtualFile[] {
  return manifest.files
    .filter((f) => f.unlockedByDefault)
    .map((entry) => {
      const normalized = normalizeScenarioPath(entry.path);
      return {
        ...entry,
        path: normalized,
        id: normalized,
        assetScope:
          entry.assetScope ?? (manifest.isMultilingualOverlay ? 'locale' : 'root'),
        unlockedAt: startTime,
        unlockedAtMs: startEpochMs,
        opened: false,
      };
    });
}

function buildInitialNotes(
  manifest: ScenarioManifest,
  startTimeStr: string,
  templateVars: Record<string, string>,
  appLocale: AppLocale,
  timeCtx?: RelativeTimeContext
): NoteItem[] {
  if (Array.isArray(manifest.initialNotes) && manifest.initialNotes.length > 0) {
    return manifest.initialNotes.map((entry, idx) => ({
      id: entry.id?.trim() || `note_init_${idx + 1}`,
      title: interpolateTemplate(entry.title, templateVars, timeCtx),
      content: interpolateTemplate(entry.content, templateVars, timeCtx),
      updatedAt: entry.updatedAt?.trim()
        ? interpolateTemplate(entry.updatedAt.trim(), templateVars, timeCtx)
        : startTimeStr,
    }));
  }
  return [
    {
      id: 'note_default',
      title: getTranslations(appLocale).notes.defaultNoteTitle,
      content: '',
      updatedAt: startTimeStr,
    },
  ];
}

function matchesNoteHookTarget(note: NoteItem, target: string): boolean {
  const trimmed = target.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return false;
  if (lower.startsWith('id:')) {
    const expectedId = lower.slice('id:'.length).trim();
    return note.id.toLowerCase() === expectedId;
  }
  if (lower.startsWith('title:')) {
    const expectedTitle = lower.slice('title:'.length).trim();
    return note.title.toLowerCase().includes(expectedTitle);
  }
  return (
    note.id.toLowerCase() === lower ||
    note.title.toLowerCase().includes(lower)
  );
}

function matchesEmailHookTarget(email: EmailMessage, target: string): boolean {
  const trimmed = target.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('sender:')) {
    const expectedSender = lower.slice('sender:'.length).trim();
    return email.senderId.toLowerCase() === expectedSender;
  }
  if (lower.startsWith('subject:')) {
    const expectedSub = lower.slice('subject:'.length).trim();
    return email.subject.toLowerCase().includes(expectedSub);
  }
  return (
    email.senderId.toLowerCase() === lower ||
    email.subject.toLowerCase().includes(lower)
  );
}

function matchesVarChangeHookTarget(
  target: string,
  varName: string,
  newValue: unknown
): boolean {
  const trimmed = target.trim();
  if (!trimmed) return false;
  const eqIdx = trimmed.indexOf('=');
  if (eqIdx === -1) {
    return trimmed === varName;
  }
  const hookVar = trimmed.slice(0, eqIdx).trim();
  if (hookVar !== varName) return false;

  let expectedRaw = trimmed.slice(eqIdx + 1).trim();
  if (
    (expectedRaw.startsWith('"') && expectedRaw.endsWith('"')) ||
    (expectedRaw.startsWith("'") && expectedRaw.endsWith("'"))
  ) {
    expectedRaw = expectedRaw.slice(1, -1);
  }

  if (typeof newValue === 'boolean') {
    return String(newValue) === expectedRaw.toLowerCase();
  }
  if (typeof newValue === 'number') {
    return (
      expectedRaw !== '' &&
      !Number.isNaN(Number(expectedRaw)) &&
      Number(expectedRaw) === newValue
    );
  }
  return String(newValue ?? '').trim() === expectedRaw;
}

export interface OsState {
  // App lifecycle & auth
  appLocale: AppLocale;
  appPhase: AppPhase;
  authEnabled: boolean;
  isAuthenticated: boolean;
  authError: string | null;
  pendingScenarioId: string | null;
  pendingScenarioLocale: ScenarioLocale | null;
  isLoading: boolean;
  loadError: string | null;
  availableScenarios: ScenarioSummary[];
  scenarioId: string;
  scenarioLocale: ScenarioLocale;
  manifest: ScenarioManifest | null;
  compiledFrom: 'ink' | 'json' | null;
  compilerWarnings: string[];
  playerVariables: Record<string, string>;
  templateVars: Record<string, string>;
  savedProgressVersion: number;
  inkVarsVersion: number;

  // Desktop / Windows
  windows: Record<AppId, WindowState>;
  focusedApp: AppId | null;
  nextZIndex: number;
  startMenuOpen: boolean;
  notificationsOpen: boolean;
  toasts: ToastNotification[];
  notifications: ToastNotification[];
  muted: boolean;
  instantTyping: boolean;

  // In-world clock & day/phase
  clockMinutes: number;
  clockEpochMs: number;
  liveClockEnabled: boolean;
  liveClockOffsetMs: number;
  dayLabel: string;
  syncLiveClock: () => void;

  // Contacts & Messages
  contacts: Contact[];
  unlockedContactIds: string[];
  activeContactId: string | null;
  chatMessages: ChatMessage[];
  unreadChatCounts: Record<string, number>;
  typingContactId: string | null;

  // Mail
  emails: EmailMessage[];
  activeEmailId: string | null;
  sendingEmailChoice: { emailId: string; choiceIndex: number; text: string } | null;
  mailSyncing: boolean;

  // File Explorer
  files: VirtualFile[];
  selectedFolder: FolderName;
  selectedFileId: string | null;

  // Notes / Incident Log
  notes: NoteItem[];
  activeNoteId: string | null;
  unreadNotesCount: number;

  // Narrative routing state
  activeChannel: Channel;
  activeSenderId: string;
  activeEmailDraftId: string | null;
  activeChoices: ActiveChoice[];
  pendingInput: PendingChatInput | null;
  pendingHooks: EventHook[];
  sessionStartedAt: string | null;
  debugLogs: DebugLogEntry[];
  checkpoints: CheckpointRecord[];

  // Actions
  setAppLocale: (locale: AppLocale) => void;
  initApp: () => Promise<void>;
  login: (password: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  openStartScreen: () => void;
  openScenarioSelector: (preselectId?: string, preselectLocale?: ScenarioLocale) => void;
  beginScenario: (scenarioId: string, locale?: ScenarioLocale) => void;
  loadScenario: (
    scenarioId: string,
    opts?: {
      locale?: ScenarioLocale;
      forceReset?: boolean;
      playerVariables?: Record<string, string>;
    }
  ) => Promise<void>;
  resetProgress: (opts?: { returnToSetup?: boolean }) => Promise<void>;
  clearScenarioProgress: (scenarioId: string, locale?: ScenarioLocale) => void;

  // Window actions
  openApp: (appId: AppId) => void;
  closeApp: (appId: AppId) => void;
  minimizeApp: (appId: AppId) => void;
  toggleMaximizeApp: (appId: AppId) => void;
  focusApp: (appId: AppId) => void;
  moveWindow: (appId: AppId, position: { x: number; y: number }) => void;
  resizeWindow: (
    appId: AppId,
    size: { width: number; height: number },
    position?: { x: number; y: number }
  ) => void;
  toggleStartMenu: (open?: boolean) => void;
  toggleNotifications: (open?: boolean) => void;
  dismissToast: (id: string) => void;
  setToastsPaused: (paused: boolean) => void;
  markAllNotificationsRead: () => void;
  clickNotification: (notification: ToastNotification) => void;
  toggleMuted: () => void;
  toggleInstantTyping: () => void;

  // App interactions
  selectContact: (contactId: string) => void;
  selectEmail: (emailId: string) => void;
  toggleEmailFlag: (emailId: string) => void;
  selectFolder: (folder: FolderName) => void;
  selectFile: (fileId: string) => void;
  openFileInExplorer: (filePath: string) => void;
  onFileOpened: (filePath: string) => void;
  onAudioPlayed: (filePath: string) => void;
  selectChoice: (choiceIndex: number) => void;
  submitFreeTextInput: (rawText: string) => void;
  forceTriggerHook: (hookId: string) => void;

  // Notes actions
  selectNote: (noteId: string) => void;
  createNote: (title?: string) => void;
  updateNote: (noteId: string, patch: { title?: string; content?: string }) => void;
  deleteNote: (noteId: string) => void;

  // Director & Checkpoint helpers
  getInkVariables: () => Array<{ name: string; value: string }>;
  getInkVariablesDetailed: () => Array<{
    name: string;
    value: string;
    typedValue: string | number | boolean;
    valueType: 'boolean' | 'number' | 'string';
  }>;
  getInkKnots: () => string[];
  jumpToKnot: (knotName: string) => void;
  setInkVariable: (name: string, rawValue: string | number | boolean) => void;
  saveCheckpoint: (name?: string) => void;
  restoreCheckpoint: (checkpointId: string) => boolean;
  deleteCheckpoint: (checkpointId: string) => void;
  exportSaveJson: () => string;
  importSaveJson: (rawJson: string) => { ok: boolean; error?: string };
}

export const useOsStore = create<OsState>((set, get) => {
  function appendDebugLog(
    type: DebugLogEntry['type'],
    summary: string,
    detail?: unknown
  ) {
    const time = formatClock24(get().clockMinutes);
    const realTime = new Date().toISOString();
    set((state) => ({
      debugLogs: [
        ...state.debugLogs.slice(-999),
        { id: makeId('log'), time, realTime, type, summary, detail },
      ],
    }));
  }

  function playChimeForApp(appId: AppId) {
    playNotificationChime(
      appId === 'mail'
        ? 'email'
        : appId === 'explorer' || appId === 'notes'
          ? 'file'
          : 'chat'
    );
  }

  function removeToastAndPump(id: string, token: number) {
    clearToastTimer(id);
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
    if (get().toasts.length === 0) {
      toastsPaused = false;
    }
    if (
      token === sessionToken &&
      pendingToastQueue.length > 0 &&
      get().toasts.length < MAX_VISIBLE_TOASTS
    ) {
      void processToastQueue(token);
    }
  }

  function startToastTimer(id: string, durationMs: number, token: number) {
    clearToastTimer(id);
    if (toastsPaused) {
      toastTimers.set(id, {
        remainingMs: durationMs,
        startedAt: null,
        timeoutId: null,
      });
      return;
    }
    const timeoutId = window.setTimeout(() => {
      if (token !== sessionToken) return;
      removeToastAndPump(id, token);
    }, durationMs);
    toastTimers.set(id, {
      remainingMs: durationMs,
      startedAt: Date.now(),
      timeoutId,
    });
  }

  function showDesktopToast(item: ToastNotification, token: number) {
    if (token !== sessionToken) return;
    if (!get().muted) {
      playChimeForApp(item.appId);
    }

    const currentToasts = get().toasts;
    if (currentToasts.length >= MAX_VISIBLE_TOASTS) {
      const overflowCount = currentToasts.length - MAX_VISIBLE_TOASTS + 1;
      for (const dropped of currentToasts.slice(0, overflowCount)) {
        clearToastTimer(dropped.id);
      }
    }

    set((state) => ({
      toasts: [...state.toasts, item].slice(-MAX_VISIBLE_TOASTS),
    }));

    startToastTimer(item.id, TOAST_DURATION_MS, token);
  }

  async function processToastQueue(token: number) {
    if (toastQueueRunning) return;
    toastQueueRunning = true;

    try {
      while (pendingToastQueue.length > 0) {
        if (token !== sessionToken) return;
        if (get().toasts.length >= MAX_VISIBLE_TOASTS) return;

        const elapsed = Date.now() - lastToastShownAt;
        if (lastToastShownAt > 0 && elapsed < TOAST_STAGGER_MS && !get().instantTyping) {
          await new Promise((resolve) =>
            window.setTimeout(resolve, TOAST_STAGGER_MS - elapsed)
          );
          if (token !== sessionToken) return;
          if (get().toasts.length >= MAX_VISIBLE_TOASTS) return;
        }

        const nextItem = pendingToastQueue.shift();
        if (!nextItem) break;
        lastToastShownAt = Date.now();
        showDesktopToast(nextItem, token);
      }
    } finally {
      if (token === sessionToken) {
        toastQueueRunning = false;
      }
    }
  }

  function pushNotification(
    appId: AppId,
    title: string,
    body: string,
    actionTarget?: ToastNotification['actionTarget']
  ) {
    const timestamp = formatClock24(get().clockMinutes);
    const item: ToastNotification = {
      id: makeId('notif'),
      appId,
      title,
      body,
      timestamp,
      read: false,
      actionTarget,
    };

    set((state) => ({
      notifications: [item, ...state.notifications].slice(0, 30),
    }));

    const contactId = actionTarget?.contactId;
    if (appId === 'messages' && contactId) {
      const existingVisible = get().toasts.find(
        (t) => t.appId === 'messages' && t.actionTarget?.contactId === contactId
      );
      if (existingVisible) {
        set((state) => ({
          toasts: state.toasts.map((t) =>
            t.id === existingVisible.id
              ? {
                  ...t,
                  body: item.body,
                  timestamp: item.timestamp,
                  groupCount: (t.groupCount ?? 1) + 1,
                }
              : t
          ),
        }));
        startToastTimer(existingVisible.id, TOAST_DURATION_MS, sessionToken);
        if (!get().muted) {
          playChimeForApp('messages');
        }
        return;
      }

      const existingQueued = pendingToastQueue.find(
        (t) => t.appId === 'messages' && t.actionTarget?.contactId === contactId
      );
      if (existingQueued) {
        existingQueued.body = item.body;
        existingQueued.timestamp = item.timestamp;
        existingQueued.groupCount = (existingQueued.groupCount ?? 1) + 1;
        return;
      }
    }

    if (get().instantTyping) {
      showDesktopToast(item, sessionToken);
      return;
    }

    pendingToastQueue.push(item);
    void processToastQueue(sessionToken);
  }

  function upsertFile(
    rawPath: string,
    opts?: {
      folder?: FolderName;
      name?: string;
      duration?: string;
      transcript?: string;
      receivedVia?: { channel: Channel; senderId: string };
      notify?: boolean;
      unlockedAtMs?: number;
    }
  ): VirtualFile {
    const trimmedRaw = rawPath.trim();
    const forcedRoot = trimmedRaw.startsWith('@shared/');
    const normalized = normalizeScenarioPath(
      forcedRoot ? trimmedRaw.slice('@shared/'.length) : trimmedRaw
    );
    const state = get();
    const existing = state.files.find((f) => f.id === normalized);
    const catalogEntry = state.manifest?.files.find(
      (f) => normalizeScenarioPath(f.path) === normalized
    );
    const inferred = inferFileMeta(normalized);
    const resolvedEpochMs = opts?.unlockedAtMs ?? getCurrentClockEpochMs(state);
    const clockStr = formatClock24(state.clockMinutes);

    if (existing) {
      const nextReceivedVia = opts?.receivedVia && !existing.receivedVia ? opts.receivedVia : existing.receivedVia;
      const nextDuration = existing.duration ?? opts?.duration;
      const nextTranscript = existing.transcript ?? opts?.transcript;
      if (
        nextReceivedVia !== existing.receivedVia ||
        nextDuration !== existing.duration ||
        nextTranscript !== existing.transcript
      ) {
        const updated: VirtualFile = {
          ...existing,
          receivedVia: nextReceivedVia,
          duration: nextDuration,
          transcript: nextTranscript,
        };
        set((s) => ({
          files: s.files.map((f) => (f.id === normalized ? updated : f)),
        }));
        return updated;
      }
      return existing;
    }

    const assetScope = forcedRoot
      ? 'root'
      : catalogEntry?.assetScope ??
        (state.manifest?.isMultilingualOverlay ? 'locale' : 'root');

    const created: VirtualFile = {
      id: normalized,
      path: normalized,
      name: opts?.name ?? catalogEntry?.name ?? inferred.name,
      folder: opts?.folder ?? catalogEntry?.folder ?? inferred.folder,
      kind: catalogEntry?.kind ?? inferred.kind,
      sizeLabel: catalogEntry?.sizeLabel,
      duration: catalogEntry?.duration ?? opts?.duration,
      transcript: opts?.transcript ?? catalogEntry?.transcript,
      assetScope,
      unlockedAt: clockStr,
      unlockedAtMs: resolvedEpochMs,
      opened: false,
      receivedVia: opts?.receivedVia,
    };

    set((s) => ({
      files: [...s.files, created],
    }));

    if (opts?.notify) {
      const t = getTranslations(state.appLocale);
      pushNotification(
        'explorer',
        t.notifications.newFileTitle,
        t.notifications.newFileBody(created.name, t.folders[created.folder]),
        { filePath: created.id }
      );
    }

    return created;
  }

  function collectTemplateVars(
    playerVariables: Record<string, string>
  ): Record<string, string> {
    const vars: Record<string, string> = { ...playerVariables };
    if (!storyInstance) return vars;
    try {
      const vs = storyInstance.variablesState as unknown as {
        _globalVariables?: Map<string, unknown>;
        $: (name: string) => unknown;
      };
      const map = vs._globalVariables;
      if (!map) return vars;
      for (const key of map.keys()) {
        const val = storyInstance.variablesState.$(key);
        if (typeof val === 'string') {
          vars[key] = val;
        } else if (typeof val === 'number' || typeof val === 'boolean') {
          vars[key] = String(val);
        }
      }
    } catch {
      // Ignore variable inspection errors gracefully
    }
    return vars;
  }

  function buildCurrentSnapshot(): PersistedSnapshot | null {
    const state = get();
    if (!storyInstance || !state.scenarioId) return null;
    return {
      scenarioLocale: state.scenarioLocale,
      inkStateJson: storyInstance.state.ToJson(),
      clockMinutes: state.clockMinutes,
      clockEpochMs: getCurrentClockEpochMs(state),
      liveClockOffsetMs: state.liveClockOffsetMs,
      dayLabel: state.dayLabel,
      contacts: state.contacts,
      unlockedContactIds: state.unlockedContactIds,
      activeChannel: state.activeChannel,
      activeSenderId: state.activeSenderId,
      activeEmailDraftId: state.activeEmailDraftId,
      chatMessages: state.chatMessages,
      unreadChatCounts: state.unreadChatCounts,
      emails: state.emails,
      files: state.files,
      notes: state.notes,
      unreadNotesCount: state.unreadNotesCount,
      activeChoices: state.activeChoices,
      pendingInput: state.pendingInput,
      pendingHooks: state.pendingHooks,
      pausedByContinueHook,
      playerVariables: state.playerVariables,
      sessionStartedAt: state.sessionStartedAt,
      savedAt: new Date().toISOString(),
      debugLogs: state.debugLogs,
    };
  }

  function persistSnapshot() {
    const state = get();
    const snapshot = buildCurrentSnapshot();
    if (!snapshot || !state.scenarioId) return;
    const loc = normalizeScenarioLocale(state.scenarioLocale);
    const defaultLoc = normalizeScenarioLocale(
      state.manifest?.defaultLocale ?? state.scenarioLocale
    );
    try {
      localStorage.setItem(
        makeSnapshotKey(state.scenarioId, loc),
        JSON.stringify(snapshot)
      );
      if (loc === defaultLoc) {
        localStorage.removeItem(makeLegacySnapshotKey(state.scenarioId));
      }
      writeActiveScenario(state.scenarioId, loc);
    } catch {
      // Ignore storage quota errors gracefully
    }
  }

  function applySnapshot(saved: PersistedSnapshot, reason: string): boolean {
    const manifest = get().manifest;
    const appLocale = get().appLocale;
    if (!storyInstance || !manifest) return false;

    storyInstance.state.LoadJson(saved.inkStateJson);
    sessionToken += 1;
    resetTransientQueues();
    pausedByContinueHook = Boolean(saved.pausedByContinueHook);

    const contacts = Array.isArray(saved.contacts) && saved.contacts.length > 0
      ? saved.contacts
      : manifest.contacts;
    const unlockedContactIds = Array.isArray(saved.unlockedContactIds)
      ? saved.unlockedContactIds
      : contacts.filter((c) => !c.hiddenByDefault).map((c) => c.id);
    const defaultContact =
      contacts.find((c) => c.pinned && unlockedContactIds.includes(c.id))?.id ??
      contacts.find((c) => unlockedContactIds.includes(c.id))?.id ??
      contacts[0]?.id ??
      null;
    const notes =
      Array.isArray(saved.notes) && saved.notes.length > 0
        ? saved.notes
        : [
            {
              id: 'note_default',
              title: getTranslations(appLocale).notes.defaultNoteTitle,
              content: '',
              updatedAt: formatClock24(saved.clockMinutes),
            },
          ];
    const playerVariables =
      saved.playerVariables && typeof saved.playerVariables === 'object'
        ? saved.playerVariables
        : {};
    const templateVars = collectTemplateVars(playerVariables);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const sessionStartedAt =
      typeof saved.sessionStartedAt === 'string' && saved.sessionStartedAt.trim()
        ? saved.sessionStartedAt
        : nowIso;

    const liveClockEnabled =
      typeof manifest.liveClock === 'boolean'
        ? manifest.liveClock
        : manifest.startTime.trim().toLowerCase() === 'now';
    const liveClockOffsetMs =
      typeof saved.liveClockOffsetMs === 'number' &&
      Number.isFinite(saved.liveClockOffsetMs)
        ? saved.liveClockOffsetMs
        : 0;
    let restoredClockMinutes = saved.clockMinutes;
    let restoredClockEpochMs: number;
    if (liveClockEnabled) {
      restoredClockEpochMs = nowMs + liveClockOffsetMs;
      const d = new Date(restoredClockEpochMs);
      restoredClockMinutes = d.getHours() * 60 + d.getMinutes();
    } else {
      restoredClockEpochMs =
        typeof saved.clockEpochMs === 'number' && Number.isFinite(saved.clockEpochMs)
          ? saved.clockEpochMs
          : reconstructLegacyClockEpochMs(saved, restoredClockMinutes);
    }
    const restoredLogs: DebugLogEntry[] = Array.isArray(saved.debugLogs)
      ? saved.debugLogs.map((entry) => ({
          ...entry,
          realTime:
            typeof entry.realTime === 'string' && entry.realTime
              ? entry.realTime
              : sessionStartedAt,
        }))
      : [];

    set({
      appPhase: 'desktop',
      pendingScenarioId: null,
      pendingScenarioLocale: null,
      isLoading: false,
      windows: createDefaultWindows(appLocale),
      focusedApp: 'messages',
      nextZIndex: 25,
      toasts: [],
      notifications: [],
      typingContactId: null,
      clockMinutes: restoredClockMinutes,
      clockEpochMs: restoredClockEpochMs,
      liveClockEnabled,
      liveClockOffsetMs,
      dayLabel: saved.dayLabel || manifest.dayLabel || 'Day 1',
      contacts,
      unlockedContactIds,
      activeContactId: defaultContact,
      chatMessages: saved.chatMessages,
      unreadChatCounts: saved.unreadChatCounts ?? {},
      emails: saved.emails,
      activeEmailId: null,
      sendingEmailChoice: null,
      mailSyncing: false,
      files: (saved.files ?? []).map((f) => {
        const match = manifest.files.find(
          (mf) => normalizeScenarioPath(mf.path) === normalizeScenarioPath(f.path)
        );
        return {
          ...f,
          assetScope:
            f.assetScope ??
            match?.assetScope ??
            (manifest.isMultilingualOverlay ? 'locale' : 'root'),
        };
      }),
      selectedFolder: 'Documents',
      selectedFileId: saved.files[0]?.id ?? null,
      notes,
      activeNoteId: notes[0]?.id ?? null,
      unreadNotesCount:
        typeof saved.unreadNotesCount === 'number' &&
          Number.isFinite(saved.unreadNotesCount) &&
          saved.unreadNotesCount >= 0
          ? saved.unreadNotesCount
          : 0,
      activeChannel: saved.activeChannel,
      activeSenderId: saved.activeSenderId,
      activeEmailDraftId: saved.activeEmailDraftId,
      activeChoices: saved.activeChoices,
      pendingInput: saved.pendingInput ?? null,
      pendingHooks: saved.pendingHooks,
      playerVariables,
      templateVars,
      inkVarsVersion: get().inkVarsVersion + 1,
      sessionStartedAt,
      debugLogs: [
        ...restoredLogs,
        {
          id: makeId('log'),
          time: formatClock24(saved.clockMinutes),
          realTime: nowIso,
          type: 'checkpoint' as const,
          summary: reason,
        },
      ].slice(-1000),
    });

    persistSnapshot();
    return true;
  }

  function applyEmailLine(beat: Extract<DispatchBeat, { kind: 'email_line' }>) {
    const state = get();
    const sender = state.contacts.find((c) => c.id === beat.senderId);
    const senderName = sender?.name ?? beat.senderId;
    const timestamp = formatClock24(state.clockMinutes);

    for (const att of beat.attachments) {
      upsertFile(att, {
        receivedVia: { channel: 'email', senderId: beat.senderId },
      });
    }

    const shouldCreateNewEmail =
      Boolean(beat.subject) ||
      !state.activeEmailDraftId ||
      !state.emails.some(
        (e) => e.id === state.activeEmailDraftId && e.senderId === beat.senderId
      );

    if (shouldCreateNewEmail) {
      const t = getTranslations(state.appLocale);
      const newEmail: EmailMessage = {
        id: makeId('mail'),
        senderId: beat.senderId,
        subject: beat.subject || t.notifications.noSubject,
        body: beat.line ? [beat.line] : [],
        timestamp,
        read: false,
        flagged: beat.flagEmail,
        attachments: [...beat.attachments],
        replies: [],
      };

      set((s) => ({
        emails: [...s.emails, newEmail],
        activeEmailDraftId: newEmail.id,
      }));

      const mailWin = state.windows.mail;
      const mailVisible =
        mailWin.isOpen && !mailWin.isMinimized && state.focusedApp === 'mail';
      if (!mailVisible) {
        pushNotification(
          'mail',
          t.notifications.newEmailTitle(senderName),
          newEmail.subject,
          {
            emailId: newEmail.id,
          }
        );
      }
    } else {
      const targetId = state.activeEmailDraftId!;
      set((s) => ({
        emails: s.emails.map((e) => {
          if (e.id !== targetId) return e;
          const mergedAttachments = Array.from(
            new Set([...e.attachments, ...beat.attachments])
          );
          return {
            ...e,
            body: beat.line ? [...e.body, beat.line] : e.body,
            attachments: mergedAttachments,
            flagged: e.flagged || beat.flagEmail,
          };
        }),
      }));
    }
  }

  function deliverChatMessage(msg: ChatMessage) {
    const state = get();
    const msgWin = state.windows.messages;
    const isViewingThisThread =
      msgWin.isOpen &&
      !msgWin.isMinimized &&
      state.focusedApp === 'messages' &&
      state.activeContactId === msg.contactId;

    set((s) => ({
      typingContactId: null,
      unlockedContactIds: s.unlockedContactIds.includes(msg.contactId)
        ? s.unlockedContactIds
        : [...s.unlockedContactIds, msg.contactId],
      chatMessages: [...s.chatMessages, msg],
      unreadChatCounts: isViewingThisThread
        ? s.unreadChatCounts
        : {
          ...s.unreadChatCounts,
          [msg.contactId]: (s.unreadChatCounts[msg.contactId] ?? 0) + 1,
        },
    }));

    if (!isViewingThisThread && msg.sender === 'contact') {
      const t = getTranslations(state.appLocale);
      const sender = state.contacts.find((c) => c.id === msg.contactId);
      const preview =
        msg.kind === 'voice_note'
          ? t.notifications.voiceNotePreview(msg.voiceNote?.duration ?? '0:15')
          : msg.text || t.notifications.sentAttachment;
      pushNotification('messages', sender?.name ?? msg.contactId, preview, {
        contactId: msg.contactId,
      });
    }
  }

  async function processDispatchQueue(token: number) {
    if (queueRunning) return;
    queueRunning = true;
    let lastBeatKind: DispatchBeat['kind'] | null = null;
    const preSatisfiedHooks: EventHook[] = [];

    try {
      while (dispatchQueue.length > 0) {
        if (token !== sessionToken) return;
        const beat = dispatchQueue.shift()!;

        switch (beat.kind) {
          case 'wait': {
            if (!get().instantTyping && beat.ms > 0) {
              if (beat.showMailSync) {
                const syncMs = Math.min(EMAIL_SYNC_PULSE_MS, beat.ms);
                const quietMs = beat.ms - syncMs;
                if (quietMs > 0) {
                  await new Promise((resolve) => window.setTimeout(resolve, quietMs));
                  if (token !== sessionToken) return;
                }
                set({ mailSyncing: true });
                await new Promise((resolve) => window.setTimeout(resolve, syncMs));
                if (token !== sessionToken) return;
                set({ mailSyncing: false });
              } else {
                await new Promise((resolve) => window.setTimeout(resolve, beat.ms));
                if (token !== sessionToken) return;
              }
            }
            break;
          }
          case 'advance_time': {
            set((s) => ({
              clockMinutes: s.clockMinutes + beat.minutes,
              clockEpochMs: s.clockEpochMs + beat.minutes * 60_000,
              liveClockOffsetMs: s.liveClockEnabled
                ? s.liveClockOffsetMs + beat.minutes * 60_000
                : s.liveClockOffsetMs,
            }));
            break;
          }
          case 'set_time': {
            set((s) => {
              const nextEpoch = applySetTimeOnEpoch(
                getCurrentClockEpochMs(s),
                beat.minutes
              );
              return {
                clockMinutes: beat.minutes,
                clockEpochMs: nextEpoch,
                liveClockOffsetMs: s.liveClockEnabled
                  ? nextEpoch - Date.now()
                  : s.liveClockOffsetMs,
              };
            });
            break;
          }
          case 'set_time_now': {
            const now = new Date();
            set({
              clockMinutes: now.getHours() * 60 + now.getMinutes(),
              clockEpochMs: now.getTime(),
              liveClockOffsetMs: 0,
            });
            break;
          }
          case 'set_day': {
            set({ dayLabel: beat.dayLabel });
            break;
          }
          case 'contact_unlock': {
            set((s) => ({
              unlockedContactIds: s.unlockedContactIds.includes(beat.contactId)
                ? s.unlockedContactIds
                : [...s.unlockedContactIds, beat.contactId],
            }));
            break;
          }
          case 'contact_status': {
            set((s) => ({
              contacts: s.contacts.map((c) =>
                c.id === beat.contactId ? { ...c, status: beat.status } : c
              ),
            }));
            break;
          }
          case 'unlock_file': {
            upsertFile(beat.path, {
              folder: beat.folder,
              name: beat.name,
              duration: beat.duration,
              transcript: beat.transcript,
              receivedVia: beat.receivedVia,
              notify: beat.notify,
              unlockedAtMs: beat.unlockedAtMs,
            });
            break;
          }
          case 'add_note': {
            const state = get();
            const updatedAt = formatClock24(state.clockMinutes);
            const requestedId = beat.id?.trim();
            const id =
              requestedId && !state.notes.some((n) => n.id === requestedId)
                ? requestedId
                : makeId('note');
            const newNote: NoteItem = {
              id,
              title: beat.title,
              content: beat.content,
              updatedAt,
            };
            const notesWin = state.windows.notes;
            const notesVisible =
              notesWin.isOpen &&
              !notesWin.isMinimized &&
              state.focusedApp === 'notes';

            set((s) => ({
              notes: [...s.notes, newNote],
              unreadNotesCount: notesVisible
                ? s.unreadNotesCount
                : s.unreadNotesCount + 1,
            }));

            if (!notesVisible) {
              const t = getTranslations(state.appLocale);
              pushNotification('notes', t.notifications.newNoteTitle, newNote.title, {
                noteId: newNote.id,
              });
            }
            break;
          }
          case 'chat': {
            const delay = get().instantTyping ? 0 : beat.typingDelayMs;
            if (delay > 0) {
              if (lastBeatKind === 'chat') {
                await new Promise((resolve) =>
                  window.setTimeout(resolve, CHAT_INTER_MESSAGE_GAP_MS)
                );
                if (token !== sessionToken) return;
              }
              set({ typingContactId: beat.message.contactId });
              await new Promise((resolve) => window.setTimeout(resolve, delay));
              if (token !== sessionToken) return;
            }
            const stamped: ChatMessage = {
              ...beat.message,
              timestamp: formatClock24(get().clockMinutes),
            };
            deliverChatMessage(stamped);
            break;
          }
          case 'email_line': {
            applyEmailLine(beat);
            break;
          }
          case 'register_hook': {
            set((s) => {
              const alreadyExists = s.pendingHooks.some(
                (h) =>
                  h.event === beat.hook.event &&
                  h.target === beat.hook.target &&
                  h.targetKnot === beat.hook.targetKnot &&
                  h.resumeMode === beat.hook.resumeMode
              );
              if (alreadyExists) return s;
              return { pendingHooks: [...s.pendingHooks, beat.hook] };
            });
            appendDebugLog(
              'hook_registered',
              `Waiting on ${beat.hook.event}: ${beat.hook.target}${beat.hook.targetKnot ? ` -> ${beat.hook.targetKnot}` : ' (pause/continue)'
              }`
            );
            if (
              beat.hook.event === 'on_var_change' &&
              beat.hook.target.includes('=') &&
              storyInstance
            ) {
              const eqIdx = beat.hook.target.indexOf('=');
              const hookVar = beat.hook.target.slice(0, eqIdx).trim();
              try {
                const vs = storyInstance.variablesState as unknown as {
                  _globalVariables?: Map<string, unknown>;
                };
                if (vs._globalVariables?.has(hookVar)) {
                  const currentVal = storyInstance.variablesState.$(hookVar);
                  if (
                    matchesVarChangeHookTarget(beat.hook.target, hookVar, currentVal)
                  ) {
                    preSatisfiedHooks.push(beat.hook);
                  }
                }
              } catch {
                // Ignore variable inspection errors gracefully
              }
            }
            break;
          }
          case 'set_choices': {
            set({ activeChoices: beat.choices });
            break;
          }
          case 'set_input': {
            set({ pendingInput: beat.input });
            break;
          }
        }
        lastBeatKind = beat.kind;
      }
      if (token === sessionToken) {
        persistSnapshot();
      }
    } finally {
      if (token === sessionToken) {
        set({ typingContactId: null, mailSyncing: false });
        queueRunning = false;
      }
    }
    if (token === sessionToken && preSatisfiedHooks.length > 0) {
      executeHooks(preSatisfiedHooks);
    }
  }

  function executeHooks(matched: EventHook[]) {
    set((state) => ({
      pendingHooks: state.pendingHooks.filter(
        (h) => !matched.some((m) => m.id === h.id)
      ),
    }));

    for (const hook of matched) {
      appendDebugLog(
        'hook_fired',
        `Fired ${hook.event} on ${hook.target}${hook.targetKnot ? ` -> ${hook.targetKnot}` : ' (resuming)'
        }`
      );

      if (!storyInstance) continue;
      try {
        if (hook.resumeMode === 'knot' && hook.targetKnot) {
          storyInstance.ChoosePathString(hook.targetKnot);
          drainStory();
        } else {
          pausedByContinueHook = false;
          drainStory();
        }
      } catch (err) {
        appendDebugLog(
          'error',
          `Hook execution failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  function fireMatchingHooks(
    event: EventHookType,
    predicate: (hook: EventHook) => boolean
  ): boolean {
    const matched = get().pendingHooks.filter(
      (h) => h.event === event && predicate(h)
    );
    if (matched.length === 0) {
      return false;
    }
    executeHooks(matched);
    return true;
  }

  function drainStory(opts?: {
    afterPlayerChat?: boolean;
    afterEmailReply?: boolean;
  }) {
    if (!storyInstance) return;

    let currentChannel: Channel = get().activeChannel;
    let currentSenderId: string =
      get().activeSenderId ||
      get().contacts[0]?.id ||
      'system_guide';
    let lastEmailSenderId: string | null = null;
    let shouldPauseForContinueHook = false;
    let pendingInputForBeat: PendingChatInput | null = null;
    let reactionPausePending = Boolean(opts?.afterPlayerChat);
    let emailReplyDelayPending = Boolean(opts?.afterEmailReply);
    let hasActiveEmailDraftInBeat = false;
    let runningClockEpochMs = getCurrentClockEpochMs(get());

    const maxSteps = 200;
    let steps = 0;

    while (storyInstance.canContinue && steps < maxSteps) {
      steps += 1;
      const rawLine = storyInstance.Continue() ?? '';
      const rawTags = storyInstance.currentTags ?? [];
      const vars = collectTemplateVars(get().playerVariables);
      const parsed = parseInkTags(rawTags);

      if (parsed.setTimeNow) {
        runningClockEpochMs = Date.now();
      } else if (parsed.setTimeMinutes !== undefined) {
        runningClockEpochMs = applySetTimeOnEpoch(
          runningClockEpochMs,
          parsed.setTimeMinutes
        );
      }
      if (parsed.advanceMinutes > 0) {
        runningClockEpochMs += parsed.advanceMinutes * 60_000;
      }

      const beatState = get();
      const beatTimeCtx: RelativeTimeContext = {
        now: runningClockEpochMs,
        locale: beatState.scenarioLocale,
        formats: beatState.manifest?.timeFormats,
      };

      const line = resolveLocalizedLine(
        rawLine.trim(),
        parsed.stringId,
        storyStrings,
        vars,
        beatTimeCtx
      );
      const interpolatedSubject = resolveLocalizedTagValue(
        parsed.subject,
        parsed.stringId,
        'subject',
        storyStrings,
        vars,
        beatTimeCtx
      );
      const interpolatedDayLabel = resolveLocalizedTagValue(
        parsed.setDayLabel,
        parsed.stringId,
        'set_day',
        storyStrings,
        vars,
        beatTimeCtx
      );

      if (parsed.unknownTags.length > 0) {
        appendDebugLog('tag', `Unrecognized tags: ${parsed.unknownTags.join(', ')}`);
      }
      if (line || rawTags.length > 0) {
        appendDebugLog(
          'ink_line',
          line || '(tag-only beat)',
          parsed.stringId
            ? { stringId: parsed.stringId, tags: rawTags }
            : { tags: rawTags }
        );
      }

      if (parsed.channel) {
        currentChannel = parsed.channel;
      }
      if (parsed.sender) {
        currentSenderId = parsed.sender;
      }

      const hasEmailContent =
        currentChannel === 'email' &&
        Boolean(
          line ||
            interpolatedSubject ||
            parsed.attachments.length > 0 ||
            parsed.flagEmail
        );
      const emailSenderChanged =
        currentChannel === 'email' &&
        lastEmailSenderId !== null &&
        lastEmailSenderId !== currentSenderId;
      const willStartNewEmail =
        hasEmailContent &&
        (Boolean(interpolatedSubject) ||
          emailSenderChanged ||
          (!hasActiveEmailDraftInBeat &&
            (!get().activeEmailDraftId ||
              !get().emails.some(
                (e) =>
                  e.id === get().activeEmailDraftId &&
                  e.senderId === currentSenderId
              ))));
      const hasChatContent =
        currentChannel === 'chat' &&
        Boolean(parsed.voiceNote || parsed.attachments.length > 0 || line);

      if (parsed.delayMs !== undefined) {
        if (parsed.delayMs > 0) {
          dispatchQueue.push({
            kind: 'wait',
            ms: parsed.delayMs,
            showMailSync: willStartNewEmail,
          });
        }
        reactionPausePending = false;
        if (willStartNewEmail) {
          emailReplyDelayPending = false;
        }
      } else if (willStartNewEmail) {
        dispatchQueue.push({
          kind: 'wait',
          ms: emailReplyDelayPending
            ? EMAIL_REPLY_DELAY_MS
            : EMAIL_ARRIVAL_DELAY_MS,
          showMailSync: true,
        });
        emailReplyDelayPending = false;
      } else if (reactionPausePending && hasChatContent) {
        dispatchQueue.push({
          kind: 'wait',
          ms: CHAT_REACTION_PAUSE_MS,
        });
        reactionPausePending = false;
      }

      if (parsed.setTimeNow) {
        dispatchQueue.push({
          kind: 'set_time_now',
        });
      }
      if (parsed.setTimeMinutes !== undefined) {
        dispatchQueue.push({
          kind: 'set_time',
          minutes: parsed.setTimeMinutes,
        });
      }
      if (parsed.advanceMinutes > 0) {
        dispatchQueue.push({
          kind: 'advance_time',
          minutes: parsed.advanceMinutes,
        });
      }
      if (interpolatedDayLabel) {
        dispatchQueue.push({
          kind: 'set_day',
          dayLabel: interpolatedDayLabel,
        });
      }
      for (const contactId of parsed.contactUnlocks) {
        dispatchQueue.push({
          kind: 'contact_unlock',
          contactId,
        });
      }
      for (const statusUpdate of parsed.contactStatuses) {
        dispatchQueue.push({
          kind: 'contact_status',
          contactId: statusUpdate.contactId,
          status: statusUpdate.status,
        });
      }

      // Standalone file unlocks
      parsed.fileUnlocks.forEach((unlock, idx) => {
        dispatchQueue.push({
          kind: 'unlock_file',
          path: unlock.path,
          folder: unlock.folder,
          name: resolveLocalizedFileUnlockName(
            unlock.name,
            idx,
            parsed.stringId,
            storyStrings,
            vars,
            beatTimeCtx
          ),
          notify: true,
          unlockedAtMs: runningClockEpochMs,
        });
      });

      // Dynamic notes
      parsed.noteAdds.forEach((noteAdd, idx) => {
        const resolvedNote = resolveLocalizedNote(
          noteAdd,
          idx,
          parsed.stringId,
          storyStrings,
          vars,
          beatTimeCtx
        );
        dispatchQueue.push({
          kind: 'add_note',
          id: resolvedNote.id,
          title: resolvedNote.title,
          content: resolvedNote.content,
        });
      });

      if (currentChannel === 'chat') {
        lastEmailSenderId = null;
        hasActiveEmailDraftInBeat = false;

        // Register attachments in File Explorer via Unified Media Routing
        for (const attPath of parsed.attachments) {
          dispatchQueue.push({
            kind: 'unlock_file',
            path: attPath,
            receivedVia: { channel: 'chat', senderId: currentSenderId },
            unlockedAtMs: runningClockEpochMs,
          });
        }

        if (parsed.voiceNote) {
          const vn = parsed.voiceNote;
          const cleanCatalogPath = normalizeScenarioPath(
            vn.path.startsWith('@shared/') ? vn.path.slice('@shared/'.length) : vn.path
          );
          const catalogEntry = get().manifest?.files.find(
            (f) => normalizeScenarioPath(f.path) === cleanCatalogPath
          );
          const resolvedDuration = vn.duration ?? catalogEntry?.duration ?? '0:15';
          const catalogTranscript = catalogEntry?.transcript
            ? interpolateTemplate(catalogEntry.transcript, vars, beatTimeCtx)
            : undefined;
          const tagTranscript = resolveLocalizedTagValue(
            vn.transcript,
            parsed.stringId,
            'voice.transcript',
            storyStrings,
            vars,
            beatTimeCtx
          );
          const resolvedTranscript = vn.replaceLine
            ? (tagTranscript ?? (line || catalogTranscript))
            : (tagTranscript ?? catalogTranscript);
          const bubbleText = vn.replaceLine ? '' : line;

          dispatchQueue.push({
            kind: 'unlock_file',
            path: vn.path,
            folder: 'Voice Notes',
            duration: resolvedDuration,
            transcript: resolvedTranscript,
            receivedVia: { channel: 'chat', senderId: currentSenderId },
            unlockedAtMs: runningClockEpochMs,
          });

          dispatchQueue.push({
            kind: 'chat',
            typingDelayMs: parsed.typingDelayMs ?? CHAT_VOICE_NOTE_DELAY_MS,
            message: {
              id: makeId('msg'),
              contactId: currentSenderId,
              sender: 'contact',
              kind: 'voice_note',
              text: bubbleText,
              timestamp: '',
              attachmentPath: vn.path,
              voiceNote: {
                path: vn.path,
                duration: resolvedDuration,
                transcript: resolvedTranscript,
              },
            },
          });
        } else if (parsed.attachments.length > 0) {
          if (line) {
            dispatchQueue.push({
              kind: 'chat',
              typingDelayMs: parsed.typingDelayMs ?? computeChatTypingDelay(line),
              message: {
                id: makeId('msg'),
                contactId: currentSenderId,
                sender: 'contact',
                kind: 'text',
                text: line,
                timestamp: '',
              },
            });
          }
          for (const attPath of parsed.attachments) {
            dispatchQueue.push({
              kind: 'chat',
              typingDelayMs: line
                ? CHAT_ATTACHMENT_DELAY_MS
                : (parsed.typingDelayMs ?? CHAT_ATTACHMENT_DELAY_MS),
              message: {
                id: makeId('msg'),
                contactId: currentSenderId,
                sender: 'contact',
                kind: 'attachment',
                text: '',
                timestamp: '',
                attachmentPath: attPath,
              },
            });
          }
        } else if (line) {
          dispatchQueue.push({
            kind: 'chat',
            typingDelayMs: parsed.typingDelayMs ?? computeChatTypingDelay(line),
            message: {
              id: makeId('msg'),
              contactId: currentSenderId,
              sender: 'contact',
              kind: 'text',
              text: line,
              timestamp: '',
            },
          });
        }
      } else {
        // Email channel
        lastEmailSenderId = currentSenderId;

        if (hasEmailContent) {
          hasActiveEmailDraftInBeat = true;
          dispatchQueue.push({
            kind: 'email_line',
            senderId: currentSenderId,
            subject:
              interpolatedSubject ??
              (emailSenderChanged
                ? getTranslations(get().appLocale).notifications.followUpSubject
                : undefined),
            line,
            attachments: parsed.attachments,
            flagEmail: parsed.flagEmail,
          });
        }
      }

      // Register any EVENT_HOOKs on this line
      for (const hookSpec of parsed.eventHooks) {
        const hook: EventHook = {
          id: makeId('hook'),
          event: hookSpec.event,
          target: hookSpec.target,
          resumeMode: hookSpec.resumeMode,
          targetKnot: hookSpec.targetKnot,
          registeredAt: formatClock24(get().clockMinutes),
        };
        dispatchQueue.push({ kind: 'register_hook', hook });
        if (hookSpec.resumeMode === 'continue') {
          shouldPauseForContinueHook = true;
        }
      }

      if (parsed.input) {
        const resolvedInput: PendingChatInput = {
          variableName: parsed.input.variableName,
          placeholder: resolveLocalizedTagValue(
            parsed.input.placeholder,
            parsed.stringId,
            'input.placeholder',
            storyStrings,
            vars,
            beatTimeCtx
          ),
          buttonLabel: resolveLocalizedTagValue(
            parsed.input.buttonLabel,
            parsed.stringId,
            'input.button',
            storyStrings,
            vars,
            beatTimeCtx
          ),
          targetContactId: parsed.input.targetContactId || currentSenderId,
          targetKnot: parsed.input.targetKnot,
        };
        pendingInputForBeat = resolvedInput;
        dispatchQueue.push({ kind: 'set_input', input: resolvedInput });
        appendDebugLog(
          'input',
          `Waiting for free-text input "${resolvedInput.variableName}" in [${resolvedInput.targetContactId}] => ${resolvedInput.targetKnot}`
        );
        break;
      }

      if (shouldPauseForContinueHook) {
        break;
      }
    }

    pausedByContinueHook = shouldPauseForContinueHook;

    const latestVars = collectTemplateVars(get().playerVariables);
    set((s) => ({
      activeChannel: currentChannel,
      activeSenderId: currentSenderId,
      templateVars: latestVars,
      inkVarsVersion: s.inkVarsVersion + 1,
    }));

    if (!shouldPauseForContinueHook && !pendingInputForBeat) {
      const choicesState = get();
      const choicesTimeCtx: RelativeTimeContext = {
        now: runningClockEpochMs,
        locale: choicesState.scenarioLocale,
        formats: choicesState.manifest?.timeFormats,
      };
      const choices: ActiveChoice[] = storyInstance.currentChoices.map((c) => {
        const choiceTags = parseInkTags(c.tags ?? []);
        const channel = choiceTags.channel ?? currentChannel;
        const senderOverride = choiceTags.sender;

        let targetId: string;
        if (channel === 'chat') {
          targetId = senderOverride ?? currentSenderId;
        } else {
          const state = get();
          const queuedEmailExists = dispatchQueue.some((b) => b.kind === 'email_line');
          if (senderOverride) {
            const match = [...state.emails]
              .reverse()
              .find((e) => e.senderId === senderOverride);
            targetId = match?.id ?? state.activeEmailDraftId ?? '__latest_email__';
          } else if (queuedEmailExists) {
            targetId = '__latest_email__';
          } else {
            targetId =
              state.activeEmailDraftId ??
              state.emails[state.emails.length - 1]?.id ??
              '__latest_email__';
          }
        }

        return {
          index: c.index,
          text: resolveLocalizedLine(
            c.text.trim(),
            choiceTags.stringId,
            storyStrings,
            latestVars,
            choicesTimeCtx
          ),
          channel,
          targetId,
          silent: choiceTags.silent,
        };
      });

      dispatchQueue.push({
        kind: 'set_choices',
        choices,
      });
    } else {
      dispatchQueue.push({
        kind: 'set_choices',
        choices: [],
      });
    }

    void processDispatchQueue(sessionToken).then(() => {
      const currentChoices = get().activeChoices;
      if (currentChoices.some((c) => c.targetId === '__latest_email__')) {
        const emails = get().emails;
        const latestId =
          get().activeEmailDraftId ?? emails[emails.length - 1]?.id ?? '';
        set({
          activeChoices: currentChoices.map((c) =>
            c.targetId === '__latest_email__' ? { ...c, targetId: latestId } : c
          ),
        });
        persistSnapshot();
      }
    });
  }

  const initialAppLocale = loadInitialAppLocale();

  return {
    appLocale: initialAppLocale,
    appPhase: 'booting',
    authEnabled: false,
    isAuthenticated: false,
    authError: null,
    pendingScenarioId: null,
    pendingScenarioLocale: null,
    isLoading: true,
    loadError: null,
    availableScenarios: [],
    scenarioId: 'demo',
    scenarioLocale: 'en',
    manifest: null,
    compiledFrom: null,
    compilerWarnings: [],
    playerVariables: {},
    templateVars: {},
    savedProgressVersion: 0,
    inkVarsVersion: 0,

    windows: createDefaultWindows(initialAppLocale),
    focusedApp: 'messages',
    nextZIndex: 25,
    startMenuOpen: false,
    notificationsOpen: false,
    toasts: [],
    notifications: [],
    muted: false,
    instantTyping: false,

    clockMinutes: 9 * 60,
    clockEpochMs: Date.now(),
    liveClockEnabled: false,
    liveClockOffsetMs: 0,
    dayLabel: 'Day 1',
    syncLiveClock: () => {
      const state = get();
      if (!state.liveClockEnabled) return;
      const currentMs = Date.now() + state.liveClockOffsetMs;
      const d = new Date(currentMs);
      const nextMinutes = d.getHours() * 60 + d.getMinutes();
      const prevWrapped = ((Math.floor(state.clockMinutes) % 1440) + 1440) % 1440;
      if (
        nextMinutes !== prevWrapped ||
        Math.abs(currentMs - state.clockEpochMs) >= 60_000
      ) {
        set({
          clockMinutes: nextMinutes,
          clockEpochMs: currentMs,
        });
      }
    },

    contacts: [],
    unlockedContactIds: [],
    activeContactId: null,
    chatMessages: [],
    unreadChatCounts: {},
    typingContactId: null,

    emails: [],
    activeEmailId: null,
    sendingEmailChoice: null,
    mailSyncing: false,

    files: [],
    selectedFolder: 'Documents',
    selectedFileId: null,

    notes: [],
    activeNoteId: null,
    unreadNotesCount: 0,

    activeChannel: 'chat',
    activeSenderId: 'system_guide',
    activeEmailDraftId: null,
    activeChoices: [],
    pendingInput: null,
    pendingHooks: [],
    sessionStartedAt: null,
    debugLogs: [],
    checkpoints: [],

    setAppLocale: (locale) => {
      const next = resolveAppLocale(locale);
      try {
        localStorage.setItem(APP_LOCALE_KEY, next);
      } catch {
        // Ignore storage errors gracefully
      }
      if (typeof document !== 'undefined') {
        document.documentElement.lang = next;
      }
      const nextApps = getTranslations(next).apps;
      set((state) => {
        const nextWindows = { ...state.windows };
        for (const id of Object.keys(nextWindows) as AppId[]) {
          nextWindows[id] = {
            ...nextWindows[id],
            title: nextApps[id] ?? nextWindows[id].title,
          };
        }
        return {
          appLocale: next,
          windows: nextWindows,
        };
      });
    },

    initApp: async () => {
      if (initStarted) return;
      initStarted = true;

      set({ appPhase: 'booting', isLoading: true, loadError: null, authError: null });

      try {
        const auth = await fetchAuthStatus();
        if (auth.authEnabled && !auth.authenticated) {
          set({
            authEnabled: true,
            isAuthenticated: false,
            appPhase: 'login',
            isLoading: false,
            loadError: null,
          });
          return;
        }

        set({
          authEnabled: auth.authEnabled,
          isAuthenticated: true,
        });

        const scenarios = await fetchScenarioIndex();
        set({
          availableScenarios: scenarios,
          appPhase: 'start',
          pendingScenarioId: scenarios[0]?.id ?? null,
          isLoading: false,
        });
      } catch (err) {
        if (err instanceof AuthRequiredError) {
          localStorage.removeItem(ACTIVE_SCENARIO_KEY);
          set({
            authEnabled: true,
            isAuthenticated: false,
            appPhase: 'login',
            isLoading: false,
            loadError: null,
          });
          return;
        }
        set({
          appPhase: 'start',
          isLoading: false,
          loadError: err instanceof Error ? err.message : String(err),
        });
        initStarted = false;
      }
    },

    login: async (password) => {
      set({ authError: null });
      const result = await submitLogin(password);
      if (!result.ok) {
        set({ authError: result.error ?? 'Invalid access password.' });
        return result;
      }

      set({
        isAuthenticated: true,
        authError: null,
        isLoading: true,
        loadError: null,
      });

      try {
        const scenarios = await fetchScenarioIndex();
        set({
          availableScenarios: scenarios,
          appPhase: 'start',
          pendingScenarioId: scenarios[0]?.id ?? null,
          isLoading: false,
        });
      } catch (err) {
        if (err instanceof AuthRequiredError) {
          set({
            isAuthenticated: false,
            appPhase: 'login',
            authError: 'Session expired. Please sign in again.',
            isLoading: false,
          });
          return { ok: false, error: 'Session expired. Please sign in again.' };
        }
        set({
          appPhase: 'start',
          isLoading: false,
          loadError: err instanceof Error ? err.message : String(err),
        });
        initStarted = false;
      }

      return { ok: true };
    },

    logout: async () => {
      await submitLogout();
      localStorage.removeItem(ACTIVE_SCENARIO_KEY);
      sessionToken += 1;
      resetTransientQueues();
      pausedByContinueHook = false;
      storyInstance = null;
      storyStrings = {};

      set({
        isAuthenticated: false,
        appPhase: 'login',
        authError: null,
        isLoading: false,
        startMenuOpen: false,
        notificationsOpen: false,
        typingContactId: null,
        sendingEmailChoice: null,
        mailSyncing: false,
        toasts: [],
      });
    },

    openStartScreen: () => {
      sessionToken += 1;
      resetTransientQueues();

      set({
        appPhase: 'start',
        loadError: null,
        startMenuOpen: false,
        notificationsOpen: false,
        typingContactId: null,
        sendingEmailChoice: null,
        mailSyncing: false,
        toasts: [],
      });
    },

    openScenarioSelector: (preselectId, preselectLocale) => {
      sessionToken += 1;
      resetTransientQueues();

      set((state) => ({
        appPhase: 'select_scenario',
        loadError: null,
        pendingScenarioId:
          preselectId ?? state.scenarioId ?? state.availableScenarios[0]?.id ?? null,
        pendingScenarioLocale:
          preselectLocale ?? (preselectId ? null : state.scenarioLocale),
        startMenuOpen: false,
        notificationsOpen: false,
        typingContactId: null,
        sendingEmailChoice: null,
        mailSyncing: false,
        toasts: [],
      }));
    },

    beginScenario: (scenarioId, locale) => {
      const state = get();
      const scenario = state.availableScenarios.find((s) => s.id === scenarioId);
      const variant = scenario
        ? resolveScenarioVariant(scenario, locale ?? state.appLocale)
        : null;
      const targetLocale = variant?.locale ?? normalizeScenarioLocale(locale ?? state.appLocale);
      const prompt = normalizePlayerPrompt(variant?.playerPrompt, state.appLocale);
      if (prompt) {
        set({
          appPhase: 'scenario_setup',
          pendingScenarioId: scenarioId,
          pendingScenarioLocale: targetLocale,
          loadError: null,
        });
      } else {
        void state.loadScenario(scenarioId, {
          locale: targetLocale,
          forceReset: true,
        });
      }
    },

    loadScenario: async (scenarioId, opts) => {
      sessionToken += 1;
      resetTransientQueues();
      pausedByContinueHook = false;

      set({
        isLoading: true,
        loadError: null,
        startMenuOpen: false,
        notificationsOpen: false,
        typingContactId: null,
        sendingEmailChoice: null,
        mailSyncing: false,
      });

      try {
        const requestedLocale = opts?.locale ?? get().appLocale;
        const bundle = await loadScenarioBundle(scenarioId, requestedLocale);
        const { manifest, story, compiledFrom, compilerWarnings, strings } = bundle;
        storyInstance = story;
        storyStrings = strings;

        const resolvedId = manifest.id || scenarioId;
        const resolvedLocale = normalizeScenarioLocale(
          manifest.resolvedLocale ?? manifest.locale
        );
        const defaultLocale = normalizeScenarioLocale(
          manifest.defaultLocale ?? resolvedLocale
        );
        const checkpoints = loadCheckpointsFromStorage(
          resolvedId,
          resolvedLocale,
          defaultLocale
        );

        const initialClock = resolveInitialClock(manifest);
        const startMinutes = initialClock.clockMinutes;
        const startTimeStr = formatClock24(startMinutes);
        const initialUnlockedContacts = manifest.contacts
          .filter((c) => !c.hiddenByDefault)
          .map((c) => c.id);
        const defaultContact =
          manifest.contacts.find(
            (c) => c.pinned && initialUnlockedContacts.includes(c.id)
          )?.id ??
          manifest.contacts.find((c) => initialUnlockedContacts.includes(c.id))?.id ??
          manifest.contacts[0]?.id ??
          null;

        const initialFiles = buildInitialFiles(
          manifest,
          startTimeStr,
          initialClock.clockEpochMs
        );

        set({
          scenarioId: resolvedId,
          scenarioLocale: resolvedLocale,
          manifest,
          compiledFrom,
          compilerWarnings,
          checkpoints,
        });

        if (opts?.forceReset) {
          localStorage.removeItem(makeSnapshotKey(resolvedId, resolvedLocale));
          if (resolvedLocale === defaultLocale) {
            localStorage.removeItem(makeLegacySnapshotKey(resolvedId));
          }
        }

        const savedRaw = !opts?.forceReset
          ? readSnapshotRaw(resolvedId, resolvedLocale, defaultLocale)
          : null;

        if (savedRaw) {
          try {
            const saved = JSON.parse(savedRaw) as PersistedSnapshot;
            if (
              applySnapshot(
                saved,
                `Restored saved session for "${manifest.title}" (${resolvedLocale})`
              )
            ) {
              writeActiveScenario(resolvedId, resolvedLocale);
              return;
            }
          } catch (restoreErr) {
            localStorage.removeItem(makeSnapshotKey(resolvedId, resolvedLocale));
            if (resolvedLocale === defaultLocale) {
              localStorage.removeItem(makeLegacySnapshotKey(resolvedId));
            }
            console.warn(
              'Starting fresh after incompatible saved Ink state:',
              restoreErr
            );
          }
        }

        // Resolve pre-start player variables and inject declared globals into Ink
        const resolvedVars: Record<string, string> = {};
        if (opts?.playerVariables) {
          for (const [k, v] of Object.entries(opts.playerVariables)) {
            const cleaned = sanitizePlayerInput(v);
            if (cleaned) {
              resolvedVars[k] = cleaned;
            }
          }
        }
        const appLocale = get().appLocale;
        const prompt = normalizePlayerPrompt(manifest.playerPrompt, appLocale);
        if (prompt && !resolvedVars[prompt.variableName] && prompt.defaultValue) {
          const cleanedDefault = sanitizePlayerInput(prompt.defaultValue);
          if (cleanedDefault) {
            resolvedVars[prompt.variableName] = cleanedDefault;
          }
        }

        const vs = storyInstance.variablesState as unknown as {
          _globalVariables?: Map<string, unknown>;
          $: (name: string, val?: unknown) => unknown;
        };
        const sessionStartedAt = new Date().toISOString();
        const injectedLogs: DebugLogEntry[] = [];
        for (const [key, val] of Object.entries(resolvedVars)) {
          if (vs._globalVariables?.has(key)) {
            vs.$(key, val);
          } else {
            injectedLogs.push({
              id: makeId('log'),
              time: startTimeStr,
              realTime: sessionStartedAt,
              type: 'tag',
              summary: `Pre-start variable "${key}" is not declared as VAR in story.ink (available for Markdown {{${key}}} only).`,
            });
          }
        }

        const initialTemplateVars = collectTemplateVars(resolvedVars);
        const startTimeCtx: RelativeTimeContext = {
          now: initialClock.clockEpochMs,
          locale: resolvedLocale,
          formats: manifest.timeFormats,
        };
        const initialNotes = buildInitialNotes(
          manifest,
          startTimeStr,
          initialTemplateVars,
          appLocale,
          startTimeCtx
        );
        const initialDayLabel = interpolateTemplate(
          manifest.dayLabel || 'Day 1',
          initialTemplateVars,
          startTimeCtx
        );

        set({
          appPhase: 'desktop',
          pendingScenarioId: null,
          pendingScenarioLocale: null,
          isLoading: false,
          windows: createDefaultWindows(appLocale),
          focusedApp: 'messages',
          nextZIndex: 25,
          toasts: [],
          notifications: [],
          clockMinutes: startMinutes,
          clockEpochMs: initialClock.clockEpochMs,
          liveClockEnabled: initialClock.liveClockEnabled,
          liveClockOffsetMs: initialClock.liveClockOffsetMs,
          dayLabel: initialDayLabel,
          contacts: manifest.contacts,
          unlockedContactIds: initialUnlockedContacts,
          activeContactId: defaultContact,
          chatMessages: [],
          unreadChatCounts: {},
          emails: [],
          activeEmailId: null,
          sendingEmailChoice: null,
          mailSyncing: false,
          files: initialFiles,
          selectedFolder: 'Documents',
          selectedFileId: initialFiles[0]?.id ?? null,
          notes: initialNotes,
          activeNoteId: initialNotes[0]?.id ?? null,
          unreadNotesCount: 0,
          activeChannel: 'chat',
          activeSenderId: defaultContact ?? 'system_guide',
          activeEmailDraftId: null,
          activeChoices: [],
          pendingInput: null,
          pendingHooks: [],
          playerVariables: resolvedVars,
          templateVars: initialTemplateVars,
          inkVarsVersion: get().inkVarsVersion + 1,
          sessionStartedAt,
          debugLogs: [
            {
              id: makeId('log'),
              time: startTimeStr,
              realTime: sessionStartedAt,
              type: 'ink_line',
              summary: `Loaded "${manifest.title}" [${resolvedLocale}] (source: ${compiledFrom})`,
            },
            ...injectedLogs,
          ],
        });

        writeActiveScenario(resolvedId, resolvedLocale);
        drainStory();
      } catch (err) {
        if (err instanceof AuthRequiredError) {
          localStorage.removeItem(ACTIVE_SCENARIO_KEY);
          set({
            authEnabled: true,
            isAuthenticated: false,
            appPhase: 'login',
            authError: 'Session expired. Please sign in again.',
            isLoading: false,
          });
          return;
        }
        set({
          isLoading: false,
          loadError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    resetProgress: async (opts) => {
      const state = get();
      const id = state.scenarioId || 'demo';
      const locale = state.scenarioLocale || 'en';
      const defaultLocale = normalizeScenarioLocale(
        state.manifest?.defaultLocale ?? locale
      );
      if (
        opts?.returnToSetup &&
        normalizePlayerPrompt(state.manifest?.playerPrompt, state.appLocale)
      ) {
        localStorage.removeItem(makeSnapshotKey(id, locale));
        if (locale === defaultLocale) {
          localStorage.removeItem(makeLegacySnapshotKey(id));
        }
        const active = readActiveScenario();
        if (active?.scenarioId === id && (!active.locale || active.locale === locale)) {
          localStorage.removeItem(ACTIVE_SCENARIO_KEY);
        }
        sessionToken += 1;
        resetTransientQueues();
        set((s) => ({
          appPhase: 'scenario_setup',
          pendingScenarioId: id,
          pendingScenarioLocale: locale,
          savedProgressVersion: s.savedProgressVersion + 1,
          playerVariables: {},
          startMenuOpen: false,
          notificationsOpen: false,
          typingContactId: null,
          sendingEmailChoice: null,
          mailSyncing: false,
          toasts: [],
          loadError: null,
        }));
        return;
      }
      await get().loadScenario(id, {
        locale,
        forceReset: true,
        playerVariables: state.playerVariables,
      });
    },

    clearScenarioProgress: (scenarioId, locale) => {
      if (!scenarioId) return;
      const summary = get().availableScenarios.find((s) => s.id === scenarioId);
      const defaultLocale = normalizeScenarioLocale(summary?.defaultLocale);
      const targetLocale = normalizeScenarioLocale(locale ?? defaultLocale);

      localStorage.removeItem(makeSnapshotKey(scenarioId, targetLocale));
      if (targetLocale === defaultLocale) {
        localStorage.removeItem(makeLegacySnapshotKey(scenarioId));
      }
      const active = readActiveScenario();
      if (
        active?.scenarioId === scenarioId &&
        (!active.locale || active.locale === targetLocale)
      ) {
        localStorage.removeItem(ACTIVE_SCENARIO_KEY);
      }
      set((state) => ({
        savedProgressVersion: state.savedProgressVersion + 1,
        ...(state.scenarioId === scenarioId && state.scenarioLocale === targetLocale
          ? { playerVariables: {} }
          : {}),
      }));
    },

    openApp: (appId) => {
      const shouldPersistUnreadNotes =
        appId === 'notes' && get().unreadNotesCount > 0;
      set((state) => {
        const { windows: nextWindows, nextZIndex: nextZ } = bringWindowToFront(
          state.windows,
          appId,
          { isOpen: true, isMinimized: false }
        );

        let nextUnread = state.unreadChatCounts;
        if (appId === 'messages' && state.activeContactId) {
          nextUnread = {
            ...state.unreadChatCounts,
            [state.activeContactId]: 0,
          };
        }

        const nextUnreadNotes =
          appId === 'notes' ? 0 : state.unreadNotesCount;

        return {
          windows: nextWindows,
          focusedApp: appId,
          nextZIndex: nextZ,
          startMenuOpen: false,
          notificationsOpen: false,
          unreadChatCounts: nextUnread,
          unreadNotesCount: nextUnreadNotes,
        };
      });
      if (shouldPersistUnreadNotes) {
        persistSnapshot();
      }
    },

    closeApp: (appId) => {
      set((state) => ({
        windows: {
          ...state.windows,
          [appId]: { ...state.windows[appId], isOpen: false, isMinimized: false },
        },
        focusedApp: state.focusedApp === appId ? null : state.focusedApp,
      }));
    },

    minimizeApp: (appId) => {
      set((state) => ({
        windows: {
          ...state.windows,
          [appId]: { ...state.windows[appId], isMinimized: true },
        },
        focusedApp: state.focusedApp === appId ? null : state.focusedApp,
      }));
    },

    toggleMaximizeApp: (appId) => {
      set((state) => {
        const win = state.windows[appId];
        const { windows: nextWindows, nextZIndex: nextZ } = bringWindowToFront(
          state.windows,
          appId,
          { isMaximized: !win.isMaximized, isMinimized: false }
        );
        return {
          windows: nextWindows,
          focusedApp: appId,
          nextZIndex: nextZ,
        };
      });
    },

    focusApp: (appId) => {
      const shouldPersistUnreadNotes =
        appId === 'notes' &&
        get().windows[appId].isOpen &&
        get().unreadNotesCount > 0;
      set((state) => {
        const win = state.windows[appId];
        if (!win.isOpen) return state;
        const { windows: nextWindows, nextZIndex: nextZ } = bringWindowToFront(
          state.windows,
          appId,
          { isMinimized: false }
        );

        let nextUnread = state.unreadChatCounts;
        if (appId === 'messages' && state.activeContactId) {
          nextUnread = {
            ...state.unreadChatCounts,
            [state.activeContactId]: 0,
          };
        }

        const nextUnreadNotes =
          appId === 'notes' ? 0 : state.unreadNotesCount;

        return {
          windows: nextWindows,
          focusedApp: appId,
          nextZIndex: nextZ,
          startMenuOpen: false,
          notificationsOpen: false,
          unreadChatCounts: nextUnread,
          unreadNotesCount: nextUnreadNotes,
        };
      });
      if (shouldPersistUnreadNotes) {
        persistSnapshot();
      }
    },

    moveWindow: (appId, position) => {
      set((state) => ({
        windows: {
          ...state.windows,
          [appId]: { ...state.windows[appId], position },
        },
      }));
    },

    resizeWindow: (appId, size, position) => {
      set((state) => ({
        windows: {
          ...state.windows,
          [appId]: {
            ...state.windows[appId],
            size,
            ...(position ? { position } : {}),
          },
        },
      }));
    },

    toggleStartMenu: (open) => {
      set((state) => ({
        startMenuOpen: typeof open === 'boolean' ? open : !state.startMenuOpen,
        notificationsOpen: false,
      }));
    },

    toggleNotifications: (open) => {
      set((state) => ({
        notificationsOpen:
          typeof open === 'boolean' ? open : !state.notificationsOpen,
        startMenuOpen: false,
      }));
    },

    dismissToast: (id) => {
      removeToastAndPump(id, sessionToken);
    },

    setToastsPaused: (paused) => {
      if (toastsPaused === paused) return;
      toastsPaused = paused;
      const now = Date.now();

      if (paused) {
        for (const entry of toastTimers.values()) {
          if (entry.timeoutId !== null) {
            window.clearTimeout(entry.timeoutId);
            entry.timeoutId = null;
          }
          const elapsed = entry.startedAt !== null ? now - entry.startedAt : 0;
          entry.remainingMs = Math.max(TOAST_RESUME_GRACE_MS, entry.remainingMs - elapsed);
          entry.startedAt = null;
        }
      } else {
        const token = sessionToken;
        for (const [id, entry] of toastTimers.entries()) {
          if (entry.timeoutId !== null) continue;
          const waitMs = Math.max(TOAST_RESUME_GRACE_MS, entry.remainingMs);
          entry.startedAt = now;
          entry.timeoutId = window.setTimeout(() => {
            if (token !== sessionToken) return;
            removeToastAndPump(id, token);
          }, waitMs);
        }
        if (pendingToastQueue.length > 0 && get().toasts.length < MAX_VISIBLE_TOASTS) {
          void processToastQueue(token);
        }
      }
    },

    markAllNotificationsRead: () => {
      set((state) => ({
        notifications: state.notifications.map((n) => ({ ...n, read: true })),
      }));
    },

    clickNotification: (notification) => {
      clearToastTimer(notification.id);
      set((state) => ({
        notifications: state.notifications.map((n) =>
          n.id === notification.id ? { ...n, read: true } : n
        ),
        toasts: state.toasts.filter((t) => t.id !== notification.id),
        notificationsOpen: false,
      }));
      if (get().toasts.length === 0) {
        toastsPaused = false;
      }
      if (pendingToastQueue.length > 0 && get().toasts.length < MAX_VISIBLE_TOASTS) {
        void processToastQueue(sessionToken);
      }

      if (notification.actionTarget?.filePath) {
        get().openFileInExplorer(notification.actionTarget.filePath);
        return;
      }

      get().openApp(notification.appId);
      if (notification.actionTarget?.contactId) {
        get().selectContact(notification.actionTarget.contactId);
      }
      if (notification.actionTarget?.emailId) {
        get().selectEmail(notification.actionTarget.emailId);
      }
      if (notification.actionTarget?.noteId) {
        get().selectNote(notification.actionTarget.noteId);
      }
    },

    toggleMuted: () => set((s) => ({ muted: !s.muted })),
    toggleInstantTyping: () => set((s) => ({ instantTyping: !s.instantTyping })),

    selectContact: (contactId) => {
      set((state) => ({
        activeContactId: contactId,
        unreadChatCounts: {
          ...state.unreadChatCounts,
          [contactId]: 0,
        },
      }));
    },

    selectEmail: (emailId) => {
      const targetEmail = get().emails.find((e) => e.id === emailId);
      if (!targetEmail) return;
      const wasUnread = !targetEmail.read;

      set((state) => ({
        activeEmailId: emailId,
        emails: state.emails.map((e) =>
          e.id === emailId ? { ...e, read: true } : e
        ),
      }));

      if (wasUnread) {
        appendDebugLog('email_read', `Read email: "${targetEmail.subject}"`);
      }

      const fired = fireMatchingHooks('on_email_read', (hook) =>
        matchesEmailHookTarget(targetEmail, hook.target)
      );
      if (!fired && wasUnread) {
        persistSnapshot();
      }
    },

    toggleEmailFlag: (emailId) => {
      set((state) => ({
        emails: state.emails.map((e) =>
          e.id === emailId ? { ...e, flagged: !e.flagged } : e
        ),
      }));
      persistSnapshot();
    },

    selectFolder: (folder) => {
      set({ selectedFolder: folder });
    },

    selectFile: (fileId) => {
      set({ selectedFileId: fileId });
      get().onFileOpened(fileId);
    },

    openFileInExplorer: (filePath) => {
      const normalized = normalizeScenarioPath(filePath);
      const file = upsertFile(normalized);

      const currentFolder = get().selectedFolder;
      const targetFolder =
        currentFolder === 'Downloads' && file.receivedVia ? 'Downloads' : file.folder;

      set({
        selectedFolder: targetFolder,
        selectedFileId: file.id,
      });

      get().openApp('explorer');
      get().onFileOpened(file.id);
    },

    onFileOpened: (filePath) => {
      const normalized = normalizeScenarioPath(filePath);
      const targetBasename = normalized.split('/').pop() ?? normalized;

      set((state) => ({
        files: state.files.map((f) =>
          f.id === normalized ? { ...f, opened: true } : f
        ),
      }));

      appendDebugLog('file_open', `Opened file: ${normalized}`);

      const fired = fireMatchingHooks(
        'on_file_open',
        (h) =>
          h.target === normalized ||
          (h.target.split('/').pop() ?? h.target) === targetBasename
      );

      if (!fired) {
        persistSnapshot();
      }
    },

    onAudioPlayed: (filePath) => {
      const normalized = normalizeScenarioPath(filePath);
      const targetBasename = normalized.split('/').pop() ?? normalized;

      appendDebugLog('audio_play', `Played audio: ${normalized}`);

      const fired = fireMatchingHooks(
        'on_audio_play',
        (h) =>
          h.target === normalized ||
          (h.target.split('/').pop() ?? h.target) === targetBasename
      );
      if (!fired) {
        persistSnapshot();
      }
    },

    selectChoice: (choiceIndex) => {
      if (!storyInstance) return;
      const choice = get().activeChoices.find((c) => c.index === choiceIndex);
      if (!choice) return;

      if (choice.channel === 'email') {
        const commitEmailChoice = () => {
          if (!storyInstance) return;
          const timestamp = formatClock24(get().clockMinutes);
          if (!choice.silent) {
            set((s) => ({
              emails: s.emails.map((e) =>
                e.id === choice.targetId
                  ? {
                      ...e,
                      read: true,
                      replies: [...e.replies, { text: choice.text, sentAt: timestamp }],
                    }
                  : e
              ),
              sendingEmailChoice: null,
            }));
          } else {
            set({ sendingEmailChoice: null });
          }

          appendDebugLog('choice', `Selected [${choice.channel}]: "${choice.text}"`);
          try {
            storyInstance.ChooseChoiceIndex(choiceIndex);
            drainStory({ afterEmailReply: true });
          } catch (err) {
            appendDebugLog(
              'error',
              `Choice execution failed: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        };

        set({ activeChoices: [], pendingInput: null });
        if (get().instantTyping) {
          commitEmailChoice();
          return;
        }

        const capturedToken = sessionToken;
        set({
          sendingEmailChoice: {
            emailId: choice.targetId,
            choiceIndex,
            text: choice.text,
          },
        });
        window.setTimeout(() => {
          if (capturedToken !== sessionToken) return;
          commitEmailChoice();
        }, EMAIL_SEND_ANIMATION_MS);
        return;
      }

      const timestamp = formatClock24(get().clockMinutes);

      if (!choice.silent) {
        const playerBubble: ChatMessage = {
          id: makeId('msg'),
          contactId: choice.targetId,
          sender: 'player',
          kind: 'text',
          text: choice.text,
          timestamp,
        };
        set((s) => ({
          chatMessages: [...s.chatMessages, playerBubble],
        }));
      }

      appendDebugLog('choice', `Selected [${choice.channel}]: "${choice.text}"`);
      set({ activeChoices: [], pendingInput: null });

      try {
        storyInstance.ChooseChoiceIndex(choiceIndex);
        drainStory({ afterPlayerChat: true });
      } catch (err) {
        appendDebugLog(
          'error',
          `Choice execution failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    submitFreeTextInput: (rawText) => {
      const text = rawText.trim();
      const input = get().pendingInput;
      if (!text || !storyInstance || !input) return;

      const timestamp = formatClock24(get().clockMinutes);
      const playerBubble: ChatMessage = {
        id: makeId('msg'),
        contactId: input.targetContactId,
        sender: 'player',
        kind: 'text',
        text,
        timestamp,
      };

      let inkVarDeclared = false;
      try {
        const vs = storyInstance.variablesState as unknown as {
          _globalVariables?: Map<string, unknown>;
          $: (name: string, val?: unknown) => unknown;
        };
        if (vs._globalVariables?.has(input.variableName)) {
          inkVarDeclared = true;
          vs.$(input.variableName, text);
        }
      } catch {
        // Ignore Ink variable write errors gracefully
      }

      const nextPlayerVars = {
        ...get().playerVariables,
        [input.variableName]: text,
      };
      const nextTemplateVars = collectTemplateVars(nextPlayerVars);

      set((s) => ({
        chatMessages: [...s.chatMessages, playerBubble],
        pendingInput: null,
        activeChoices: [],
        playerVariables: nextPlayerVars,
        templateVars: nextTemplateVars,
        unreadChatCounts: {
          ...s.unreadChatCounts,
          [input.targetContactId]: 0,
        },
      }));

      appendDebugLog(
        'input',
        `Submitted [${input.targetContactId}] ${input.variableName}: "${text}"`,
        {
          variableName: input.variableName,
          targetContactId: input.targetContactId,
          targetKnot: input.targetKnot,
          text,
          inkVarDeclared,
        }
      );

      try {
        storyInstance.ChoosePathString(input.targetKnot);
        drainStory({ afterPlayerChat: true });
      } catch (err) {
        appendDebugLog(
          'error',
          `Input continuation failed (${input.targetKnot}): ${err instanceof Error ? err.message : String(err)}`
        );
        persistSnapshot();
      }
    },

    forceTriggerHook: (hookId) => {
      const hook = get().pendingHooks.find((h) => h.id === hookId);
      if (!hook) return;
      executeHooks([hook]);
    },

    selectNote: (noteId) => {
      const targetNote = get().notes.find((n) => n.id === noteId);
      if (!targetNote) return;

      set({ activeNoteId: noteId, unreadNotesCount: 0 });
      appendDebugLog('note_open', `Opened note: "${targetNote.title || targetNote.id}"`);

      const fired = fireMatchingHooks('on_note_open', (hook) =>
        matchesNoteHookTarget(targetNote, hook.target)
      );
      if (!fired) {
        persistSnapshot();
      }
    },

    createNote: (title) => {
      const nowStr = formatClock24(get().clockMinutes);
      const count = get().notes.length + 1;
      const t = getTranslations(get().appLocale);
      const note: NoteItem = {
        id: makeId('note'),
        title: title?.trim() || t.notes.newNoteTitle(count),
        content: '',
        updatedAt: nowStr,
      };
      set((s) => ({
        notes: [note, ...s.notes],
        activeNoteId: note.id,
      }));
      persistSnapshot();
    },

    updateNote: (noteId, patch) => {
      const nowStr = formatClock24(get().clockMinutes);
      set((s) => ({
        notes: s.notes.map((n) =>
          n.id === noteId ? { ...n, ...patch, updatedAt: nowStr } : n
        ),
      }));
      persistSnapshot();
    },

    deleteNote: (noteId) => {
      set((s) => {
        const remaining = s.notes.filter((n) => n.id !== noteId);
        const nextActive =
          s.activeNoteId === noteId ? (remaining[0]?.id ?? null) : s.activeNoteId;
        return { notes: remaining, activeNoteId: nextActive };
      });
      persistSnapshot();
    },

    getInkVariables: () => {
      return get()
        .getInkVariablesDetailed()
        .map(({ name, value }) => ({ name, value }));
    },

    getInkVariablesDetailed: () => {
      if (!storyInstance) return [];
      try {
        const vs = storyInstance.variablesState as unknown as {
          _globalVariables?: Map<string, unknown>;
          $: (name: string) => unknown;
        };
        const map = vs._globalVariables;
        if (!map) return [];
        const vars: Array<{
          name: string;
          value: string;
          typedValue: string | number | boolean;
          valueType: 'boolean' | 'number' | 'string';
        }> = [];
        for (const key of map.keys()) {
          const val = storyInstance.variablesState.$(key);
          if (typeof val === 'boolean') {
            vars.push({
              name: key,
              value: JSON.stringify(val),
              typedValue: val,
              valueType: 'boolean',
            });
          } else if (typeof val === 'number') {
            vars.push({
              name: key,
              value: JSON.stringify(val),
              typedValue: val,
              valueType: 'number',
            });
          } else {
            const strVal = typeof val === 'string' ? val : JSON.stringify(val);
            vars.push({
              name: key,
              value: strVal,
              typedValue: strVal,
              valueType: 'string',
            });
          }
        }
        return vars;
      } catch {
        return [];
      }
    },

    getInkKnots: () => {
      if (!storyInstance) return [];
      try {
        const container = storyInstance.mainContentContainer as unknown as {
          namedContent?: Map<string, unknown> | Record<string, unknown>;
        };
        const named = container?.namedContent;
        if (!named) return [];
        const keys =
          named instanceof Map
            ? Array.from(named.keys())
            : Object.keys(named);
        return keys
          .filter((k) => !k.startsWith('$') && k !== 'global decl')
          .sort();
      } catch {
        return [];
      }
    },

    jumpToKnot: (knotName) => {
      if (!storyInstance || !knotName) return;
      sessionToken += 1;
      resetTransientQueues();
      pausedByContinueHook = false;

      set({
        activeChoices: [],
        pendingInput: null,
        typingContactId: null,
        sendingEmailChoice: null,
        mailSyncing: false,
      });

      appendDebugLog('director', `Jumped to knot: ${knotName}`);
      try {
        storyInstance.ChoosePathString(knotName);
        drainStory();
      } catch (err) {
        appendDebugLog(
          'error',
          `Knot jump failed (${knotName}): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    setInkVariable: (name, rawValue) => {
      if (!storyInstance) return;
      let parsed: string | number | boolean;
      if (typeof rawValue === 'boolean' || typeof rawValue === 'number') {
        parsed = rawValue;
      } else {
        const trimmed = rawValue.trim();
        if (trimmed === 'true') {
          parsed = true;
        } else if (trimmed === 'false') {
          parsed = false;
        } else if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
          parsed = Number(trimmed);
        } else {
          parsed = rawValue;
        }
      }

      try {
        storyInstance.variablesState.$(name, parsed);
        set((state) => ({
          templateVars: collectTemplateVars(state.playerVariables),
          inkVarsVersion: state.inkVarsVersion + 1,
        }));
        appendDebugLog('director', `Set variable ${name} = ${JSON.stringify(parsed)}`);
        const fired = fireMatchingHooks('on_var_change', (hook) =>
          matchesVarChangeHookTarget(hook.target, name, parsed)
        );
        if (!fired) {
          persistSnapshot();
        }
      } catch (err) {
        appendDebugLog(
          'error',
          `Failed to set variable "${name}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    saveCheckpoint: (name) => {
      const snapshot = buildCurrentSnapshot();
      const state = get();
      const scenarioId = state.scenarioId;
      if (!snapshot || !scenarioId) return;

      const clockStr = formatClock24(snapshot.clockMinutes);
      const count = state.checkpoints.length + 1;
      const record: CheckpointRecord = {
        id: makeId('cp'),
        name: name?.trim() || `Checkpoint ${count} (${clockStr})`,
        savedAt: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        clockStr,
        dayLabel: snapshot.dayLabel,
        snapshot,
      };

      const next = [record, ...state.checkpoints].slice(0, 25);
      set({ checkpoints: next });
      persistCheckpointsToStorage(
        scenarioId,
        state.scenarioLocale,
        next,
        state.manifest?.defaultLocale
      );
      appendDebugLog('checkpoint', `Saved checkpoint: "${record.name}"`);
    },

    restoreCheckpoint: (checkpointId) => {
      const record = get().checkpoints.find((c) => c.id === checkpointId);
      if (!record) return false;
      return applySnapshot(record.snapshot, `Restored checkpoint: "${record.name}"`);
    },

    deleteCheckpoint: (checkpointId) => {
      const state = get();
      const scenarioId = state.scenarioId;
      const next = state.checkpoints.filter((c) => c.id !== checkpointId);
      set({ checkpoints: next });
      if (scenarioId) {
        persistCheckpointsToStorage(
          scenarioId,
          state.scenarioLocale,
          next,
          state.manifest?.defaultLocale
        );
      }
    },

    exportSaveJson: () => {
      const state = get();
      const snapshot = buildCurrentSnapshot();
      return JSON.stringify(
        {
          scenarioId: state.scenarioId,
          scenarioLocale: state.scenarioLocale,
          exportedAt: new Date().toISOString(),
          snapshot,
        },
        null,
        2
      );
    },

    importSaveJson: (rawJson) => {
      try {
        const parsed = JSON.parse(rawJson) as {
          scenarioId?: string;
          scenarioLocale?: string;
          snapshot?: PersistedSnapshot;
        } & Partial<PersistedSnapshot>;

        const snapshot: PersistedSnapshot | undefined = parsed.snapshot
          ? parsed.snapshot
          : typeof parsed.inkStateJson === 'string'
            ? (parsed as PersistedSnapshot)
            : undefined;

        if (!snapshot || typeof snapshot.inkStateJson !== 'string') {
          return { ok: false, error: 'Invalid save JSON: missing snapshot.inkStateJson' };
        }

        const state = get();
        const importedLocale = parsed.scenarioLocale ?? snapshot.scenarioLocale;
        if (
          importedLocale &&
          normalizeScenarioLocale(importedLocale) !==
            normalizeScenarioLocale(state.scenarioLocale)
        ) {
          const t = getTranslations(state.appLocale);
          return {
            ok: false,
            error: t.language.localeMismatchError(
              importedLocale,
              state.scenarioLocale
            ),
          };
        }

        const ok = applySnapshot(snapshot, 'Imported save snapshot from JSON');
        return ok
          ? { ok: true }
          : { ok: false, error: 'Story runtime not ready to restore snapshot.' };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
});
