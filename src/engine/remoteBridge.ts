import { formatClock24 } from './tagParser';
import { normalizePlayerPrompt } from './templateVars';
import { useOsStore, type OsState } from '../store/useOsStore';
import type {
  RemoteCommand,
  RemoteSessionSnapshot,
  RemoteStatusResponse,
} from '../types/remote';

const SESSION_ID_STORAGE_KEY = 'dossier-os:remote-session-id';
const STATE_PUSH_DEBOUNCE_MS = 150;
const RECENT_LOG_LIMIT = 60;

export interface RemoteBridgeStatus {
  checked: boolean;
  available: boolean;
  connected: boolean;
  pinEnabled: boolean;
  lanUrls: string[];
  sessionId: string;
}

function getOrCreateSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_ID_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{4,64}$/.test(existing)) {
      return existing;
    }
  } catch {
    // Ignore sessionStorage errors
  }

  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  const nextId = `sess_${rand}`;
  try {
    sessionStorage.setItem(SESSION_ID_STORAGE_KEY, nextId);
  } catch {
    // Ignore sessionStorage errors
  }
  return nextId;
}

let bridgeStatus: RemoteBridgeStatus = {
  checked: false,
  available: false,
  connected: false,
  pinEnabled: false,
  lanUrls: [],
  sessionId: getOrCreateSessionId(),
};

const statusListeners = new Set<(status: RemoteBridgeStatus) => void>();

function updateBridgeStatus(patch: Partial<RemoteBridgeStatus>): void {
  bridgeStatus = { ...bridgeStatus, ...patch };
  for (const listener of statusListeners) {
    listener(bridgeStatus);
  }
}

export function getRemoteBridgeStatus(): RemoteBridgeStatus {
  return bridgeStatus;
}

export function subscribeRemoteBridgeStatus(
  listener: (status: RemoteBridgeStatus) => void
): () => void {
  statusListeners.add(listener);
  listener(bridgeStatus);
  return () => {
    statusListeners.delete(listener);
  };
}

function resolvePlayerName(state: OsState): string | undefined {
  const promptVarName =
    normalizePlayerPrompt(state.manifest?.playerPrompt)?.variableName ?? 'player_name';
  const candidate =
    state.playerVariables[promptVarName] ||
    state.playerVariables.player_name ||
    Object.values(state.playerVariables)[0];
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

function buildSnapshotPayload(
  sessionId: string,
  state: OsState
): { snapshot: RemoteSessionSnapshot; fingerprint: string } {
  const variables = state.appPhase === 'desktop' ? state.getInkVariablesDetailed() : [];
  const knots = state.appPhase === 'desktop' ? state.getInkKnots() : [];
  const recentLogs = state.debugLogs.slice(-RECENT_LOG_LIMIT);
  const unlockedFiles = state.files.map((f) => ({
    path: f.path,
    name: f.name,
    folder: f.folder,
    opened: f.opened,
  }));

  const core = {
    sessionId,
    appPhase: state.appPhase,
    scenarioId: state.scenarioId,
    scenarioTitle: state.manifest?.title || state.scenarioId,
    scenarioLocale: state.scenarioLocale,
    playerName: resolvePlayerName(state),
    clockStr: formatClock24(state.clockMinutes),
    dayLabel: state.dayLabel,
    variables,
    knots,
    pendingHooks: state.pendingHooks,
    activeChoices: state.activeChoices,
    pendingInput: state.pendingInput,
    unlockedFiles,
    recentLogs,
  };

  const fingerprint = JSON.stringify({
    ...core,
    inkVarsVersion: state.inkVarsVersion,
  });

  return {
    snapshot: {
      ...core,
      updatedAt: new Date().toISOString(),
    },
    fingerprint,
  };
}

function isPlayerAuthReady(state: OsState): boolean {
  return !state.authEnabled || state.isAuthenticated;
}

export function startPlayerRemoteBridge(): () => void {
  let stopped = false;
  let eventSource: EventSource | null = null;
  let storeUnsub: (() => void) | null = null;
  let pushTimer: number | null = null;
  let lastFingerprint = '';
  const sessionId = bridgeStatus.sessionId;

  const closeStream = () => {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (bridgeStatus.connected) {
      updateBridgeStatus({ connected: false });
    }
  };

  const pushStateNow = async (force = false) => {
    if (stopped || !bridgeStatus.available) return;
    const state = useOsStore.getState();
    if (!isPlayerAuthReady(state)) return;

    const { snapshot, fingerprint } = buildSnapshotPayload(sessionId, state);
    if (!force && fingerprint === lastFingerprint) return;
    lastFingerprint = fingerprint;

    try {
      const res = await fetch(
        `/api/remote/sessions/${encodeURIComponent(sessionId)}/state`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(snapshot),
        }
      );
      if (!res.ok) {
        lastFingerprint = '';
      }
    } catch {
      lastFingerprint = '';
    }
  };

  const scheduleStatePush = () => {
    if (stopped || !bridgeStatus.available) return;
    if (pushTimer !== null) {
      window.clearTimeout(pushTimer);
    }
    pushTimer = window.setTimeout(() => {
      pushTimer = null;
      void pushStateNow(false);
    }, STATE_PUSH_DEBOUNCE_MS);
  };

  const executeRemoteCommand = (cmd: RemoteCommand) => {
    const store = useOsStore.getState();
    if (store.appPhase !== 'desktop') return;

    switch (cmd.type) {
      case 'set_variable':
        store.setInkVariable(cmd.name, cmd.value);
        break;
      case 'trigger_hook':
        store.forceTriggerHook(cmd.hookId);
        break;
      case 'jump_knot':
        store.jumpToKnot(cmd.knotName);
        break;
    }

    void pushStateNow(true);
  };

  const openStream = () => {
    if (stopped || eventSource || !bridgeStatus.available) return;
    const es = new EventSource(
      `/api/remote/sessions/${encodeURIComponent(sessionId)}/commands`
    );
    eventSource = es;

    es.addEventListener('connected', () => {
      if (stopped || eventSource !== es) return;
      updateBridgeStatus({ connected: true });
      void pushStateNow(true);
    });

    es.addEventListener('open', () => {
      if (stopped || eventSource !== es) return;
      updateBridgeStatus({ connected: true });
    });

    es.addEventListener('command', (ev) => {
      if (stopped || !(ev instanceof MessageEvent)) return;
      try {
        const parsed = JSON.parse(String(ev.data)) as RemoteCommand;
        if (parsed && typeof parsed.type === 'string') {
          executeRemoteCommand(parsed);
        }
      } catch {
        // Ignore malformed command payload
      }
    });

    es.addEventListener('error', () => {
      if (stopped || eventSource !== es) return;
      updateBridgeStatus({ connected: false });
    });
  };

  const syncConnectionWithAuth = () => {
    const state = useOsStore.getState();
    if (!bridgeStatus.available) return;
    if (isPlayerAuthReady(state)) {
      openStream();
      scheduleStatePush();
    } else {
      closeStream();
    }
  };

  const init = async () => {
    try {
      const res = await fetch('/api/remote/status', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.toLowerCase().includes('application/json')) {
        updateBridgeStatus({ checked: true, available: false, connected: false });
        return;
      }

      const data = (await res.json()) as Partial<RemoteStatusResponse>;
      if (data.enabled !== true) {
        updateBridgeStatus({ checked: true, available: false, connected: false });
        return;
      }

      if (stopped) return;

      updateBridgeStatus({
        checked: true,
        available: true,
        pinEnabled: Boolean(data.pinEnabled),
        lanUrls: Array.isArray(data.lanUrls) ? data.lanUrls : [],
      });

      storeUnsub = useOsStore.subscribe(() => {
        syncConnectionWithAuth();
      });

      syncConnectionWithAuth();
    } catch {
      if (!stopped) {
        updateBridgeStatus({ checked: true, available: false, connected: false });
      }
    }
  };

  void init();

  return () => {
    stopped = true;
    if (pushTimer !== null) {
      window.clearTimeout(pushTimer);
      pushTimer = null;
    }
    if (storeUnsub) {
      storeUnsub();
      storeUnsub = null;
    }
    closeStream();
  };
}
