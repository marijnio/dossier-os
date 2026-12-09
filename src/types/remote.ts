import type {
  ActiveChoice,
  DebugLogEntry,
  EventHook,
  PendingChatInput,
} from './narrative';
import type { FolderName } from './scenario';
import type { AppPhase } from '../store/useOsStore';

export interface RemoteVariableEntry {
  name: string;
  value: string;
  typedValue: string | number | boolean;
  valueType: 'boolean' | 'number' | 'string';
}

export interface RemoteUnlockedFileEntry {
  path: string;
  name: string;
  folder: FolderName;
  opened: boolean;
}

export interface RemoteSessionSnapshot {
  sessionId: string;
  appPhase: AppPhase;
  scenarioId: string;
  scenarioTitle: string;
  scenarioLocale: string;
  playerName?: string;
  clockStr: string;
  dayLabel: string;
  variables: RemoteVariableEntry[];
  knots: string[];
  pendingHooks: EventHook[];
  activeChoices: ActiveChoice[];
  pendingInput: PendingChatInput | null;
  unlockedFiles: RemoteUnlockedFileEntry[];
  recentLogs: DebugLogEntry[];
  updatedAt: string;
}

export interface RemoteSessionRecord {
  id: string;
  connected: boolean;
  lastSeenAt: number;
  queuedCommands: number;
  state: RemoteSessionSnapshot | null;
}

export type RemoteCommandPayload =
  | { type: 'set_variable'; name: string; value: string | number | boolean }
  | { type: 'trigger_hook'; hookId: string }
  | { type: 'jump_knot'; knotName: string };

export type RemoteCommand = RemoteCommandPayload & {
  id: string;
  sentAt: string;
};

export interface RemoteStatusResponse {
  enabled: boolean;
  pinEnabled: boolean;
  authenticated: boolean;
  lanUrls: string[];
}
