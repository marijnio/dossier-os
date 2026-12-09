import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Compass,
  FileText,
  Lock,
  Minus,
  Pencil,
  Play,
  Plus,
  Radio,
  Search,
  SlidersHorizontal,
  Terminal,
  Variable,
  Webhook,
  WifiOff,
  X,
} from 'lucide-react';
import {
  deleteRemoteSession,
  fetchRemoteStatus,
  logoutDirector,
  sendRemoteCommand,
  submitDirectorPin,
} from '../../engine/remoteDirectorClient';
import type {
  RemoteCommandPayload,
  RemoteSessionRecord,
  RemoteStatusResponse,
  RemoteVariableEntry,
} from '../../types/remote';

function sortSessions(list: RemoteSessionRecord[]): RemoteSessionRecord[] {
  return [...list].sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    return b.lastSeenAt - a.lastSeenAt;
  });
}

function formatRealClock(iso?: string | null): string {
  if (!iso) return '--:--:--';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getVarHookName(target: string): string {
  const eqIdx = target.indexOf('=');
  return (eqIdx === -1 ? target : target.slice(0, eqIdx)).trim();
}

export function RemoteDirectorPage() {
  const [status, setStatus] = useState<RemoteStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [submittingPin, setSubmittingPin] = useState(false);

  const [sessions, setSessions] = useState<RemoteSessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [streamLive, setStreamLive] = useState(false);

  const [tab, setTab] = useState<'controls' | 'monitor'>('controls');
  const [varQuery, setVarQuery] = useState('');
  const [editingVar, setEditingVar] = useState<string | null>(null);
  const [editingVal, setEditingVal] = useState('');
  const [pendingVars, setPendingVars] = useState<Record<string, boolean>>({});
  const [selectedKnot, setSelectedKnot] = useState('');
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const showFeedback = (ok: boolean, message: string) => {
    setFeedback({ ok, message });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 3500);
  };

  useEffect(() => {
    document.title = 'DossierOS · Remote Director';
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchRemoteStatus().then((res) => {
      if (cancelled) return;
      setStatus(res);
      setLoadingStatus(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Connect to /api/remote/stream when enabled & authenticated
  useEffect(() => {
    if (!status?.enabled || (status.pinEnabled && !status.authenticated)) {
      setStreamLive(false);
      return;
    }

    let closed = false;
    const es = new EventSource('/api/remote/stream');

    es.addEventListener('open', () => {
      if (!closed) setStreamLive(true);
    });

    es.addEventListener('snapshot', (ev) => {
      if (closed || !(ev instanceof MessageEvent)) return;
      try {
        const parsed = JSON.parse(String(ev.data)) as {
          sessions?: RemoteSessionRecord[];
        };
        if (Array.isArray(parsed.sessions)) {
          setSessions(sortSessions(parsed.sessions));
        }
        setStreamLive(true);
      } catch {
        // Ignore malformed snapshot
      }
    });

    es.addEventListener('session_update', (ev) => {
      if (closed || !(ev instanceof MessageEvent)) return;
      try {
        const updated = JSON.parse(String(ev.data)) as RemoteSessionRecord;
        if (!updated?.id) return;
        setSessions((prev) => {
          const exists = prev.some((s) => s.id === updated.id);
          const next = exists
            ? prev.map((s) => (s.id === updated.id ? updated : s))
            : [updated, ...prev];
          return sortSessions(next);
        });
      } catch {
        // Ignore malformed update
      }
    });

    es.addEventListener('session_status', (ev) => {
      if (closed || !(ev instanceof MessageEvent)) return;
      try {
        const patch = JSON.parse(String(ev.data)) as {
          id?: string;
          connected?: boolean;
          lastSeenAt?: number;
          queuedCommands?: number;
        };
        if (!patch?.id) return;
        setSessions((prev) =>
          sortSessions(
            prev.map((s) =>
              s.id === patch.id
                ? {
                    ...s,
                    connected:
                      typeof patch.connected === 'boolean'
                        ? patch.connected
                        : s.connected,
                    lastSeenAt:
                      typeof patch.lastSeenAt === 'number'
                        ? patch.lastSeenAt
                        : s.lastSeenAt,
                    queuedCommands:
                      typeof patch.queuedCommands === 'number'
                        ? patch.queuedCommands
                        : s.queuedCommands,
                  }
                : s
            )
          )
        );
      } catch {
        // Ignore malformed status event
      }
    });

    es.addEventListener('session_removed', (ev) => {
      if (closed || !(ev instanceof MessageEvent)) return;
      try {
        const data = JSON.parse(String(ev.data)) as { id?: string };
        if (!data?.id) return;
        setSessions((prev) => prev.filter((s) => s.id !== data.id));
      } catch {
        // Ignore malformed removal event
      }
    });

    es.addEventListener('error', () => {
      if (closed) return;
      setStreamLive(false);
      if (status.pinEnabled) {
        void fetchRemoteStatus().then((fresh) => {
          if (!closed && fresh) {
            setStatus(fresh);
          }
        });
      }
    });

    return () => {
      closed = true;
      es.close();
    };
  }, [status?.enabled, status?.pinEnabled, status?.authenticated]);

  // Auto-select session when needed & preserve selection while present
  useEffect(() => {
    if (sessions.length === 0) {
      setSelectedSessionId(null);
      return;
    }
    if (selectedSessionId && sessions.some((s) => s.id === selectedSessionId)) {
      return;
    }
    const preferred = sessions.find((s) => s.connected) ?? sessions[0];
    setSelectedSessionId(preferred.id);
  }, [sessions, selectedSessionId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId]
  );

  const snap = activeSession?.state ?? null;

  // Reset inline editor when switching sessions
  useEffect(() => {
    setEditingVar(null);
    setPendingVars({});
  }, [selectedSessionId]);

  // Clear pending flag once snapshot updates
  useEffect(() => {
    setPendingVars({});
  }, [snap?.updatedAt]);

  const varHookNames = useMemo(() => {
    const names = new Set<string>();
    for (const hook of snap?.pendingHooks ?? []) {
      if (hook.event === 'on_var_change') {
        names.add(getVarHookName(hook.target));
      }
    }
    return names;
  }, [snap?.pendingHooks]);

  const filteredVariables = useMemo(() => {
    const vars = snap?.variables ?? [];
    const q = varQuery.trim().toLowerCase();
    if (!q) return vars;
    return vars.filter(
      (v) =>
        v.name.toLowerCase().includes(q) || v.value.toLowerCase().includes(q)
    );
  }, [snap?.variables, varQuery]);

  const knots = snap?.knots ?? [];
  const effectiveKnot =
    selectedKnot && knots.includes(selectedKnot) ? selectedKnot : knots[0] ?? '';

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinInput.trim() || submittingPin) return;
    setSubmittingPin(true);
    setPinError(null);
    const result = await submitDirectorPin(pinInput);
    setSubmittingPin(false);
    if (!result.ok) {
      setPinError(result.error || 'Invalid PIN.');
      return;
    }
    setPinInput('');
    const fresh = await fetchRemoteStatus();
    if (fresh) setStatus(fresh);
  };

  const handleLock = async () => {
    await logoutDirector();
    setSessions([]);
    const fresh = await fetchRemoteStatus();
    if (fresh) setStatus(fresh);
  };

  const dispatchCommand = async (
    command: RemoteCommandPayload,
    successLabel: string
  ) => {
    if (!activeSession) return;
    if (command.type === 'set_variable') {
      setPendingVars((prev) => ({ ...prev, [command.name]: true }));
    }
    const res = await sendRemoteCommand(activeSession.id, command);
    if (res.unauthorized) {
      const fresh = await fetchRemoteStatus();
      if (fresh) setStatus(fresh);
      return;
    }
    if (!res.ok) {
      if (command.type === 'set_variable') {
        setPendingVars((prev) => ({ ...prev, [command.name]: false }));
      }
      showFeedback(false, res.error || 'Failed to send command.');
      return;
    }
    showFeedback(
      true,
      res.queued ? `Queued (offline): ${successLabel}` : successLabel
    );
  };

  const handleToggleBoolean = (v: RemoteVariableEntry) => {
    const nextVal = !Boolean(v.typedValue);
    void dispatchCommand(
      { type: 'set_variable', name: v.name, value: nextVal },
      `${v.name} = ${String(nextVal)}`
    );
  };

  const handleStepNumber = (v: RemoteVariableEntry, delta: number) => {
    const current = typeof v.typedValue === 'number' ? v.typedValue : Number(v.value) || 0;
    const nextVal = current + delta;
    void dispatchCommand(
      { type: 'set_variable', name: v.name, value: nextVal },
      `${v.name} = ${nextVal}`
    );
  };

  const handleSaveEditedVar = (v: RemoteVariableEntry) => {
    const raw = editingVal;
    setEditingVar(null);
    let valueToSend: string | number | boolean = raw;
    if (v.valueType === 'number') {
      const trimmed = raw.trim();
      if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
        valueToSend = Number(trimmed);
      }
    } else if (v.valueType === 'boolean') {
      const lower = raw.trim().toLowerCase();
      if (lower === 'true') valueToSend = true;
      else if (lower === 'false') valueToSend = false;
    }
    void dispatchCommand(
      { type: 'set_variable', name: v.name, value: valueToSend },
      `${v.name} = ${String(valueToSend)}`
    );
  };

  const handleRemoveSession = async (id: string) => {
    await deleteRemoteSession(id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
  };

  if (loadingStatus) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#141518] text-slate-300">
        <div className="text-sm font-medium">Connecting to DossierOS LAN relay...</div>
      </div>
    );
  }

  if (!status?.enabled) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#141518] p-6 text-slate-200">
        <div className="max-w-md rounded-lg border border-[#33363d] bg-[#1e2025] p-6 text-center shadow-xl">
          <WifiOff className="mx-auto mb-3 h-8 w-8 text-amber-400" />
          <h1 className="text-base font-semibold text-white">
            LAN Remote Relay Unavailable
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">
            The <code className="text-slate-200">/director</code> remote console requires
            the DossierOS Node server (<code className="text-slate-200">npm run dev -- --host</code>,{' '}
            <code className="text-slate-200">dossier-os preview --host</code>, or Docker).
            Static-only hosts cannot relay live sessions.
          </p>
        </div>
      </div>
    );
  }

  if (status.pinEnabled && !status.authenticated) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#141518] p-5 text-slate-100">
        <form
          onSubmit={(e) => void handlePinSubmit(e)}
          className="w-full max-w-sm rounded-lg border border-[#33363d] bg-[#1e2025] p-6 shadow-2xl"
        >
          <div className="flex items-center gap-2.5 text-white">
            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-[#0067c0]/20 text-[#6cc0f5]">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold">DossierOS Remote</h1>
              <p className="text-xs text-slate-400">Enter Director PIN to unlock</p>
            </div>
          </div>

          <input
            type="password"
            inputMode="numeric"
            autoFocus
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            placeholder="Director PIN"
            className="mt-5 w-full rounded-md border border-[#3d414a] bg-[#141518] px-3.5 py-3 text-base text-white outline-none focus:border-[#4ca3dd]"
          />

          {pinError && (
            <div className="mt-3 rounded border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {pinError}
            </div>
          )}

          <button
            type="submit"
            disabled={submittingPin || !pinInput.trim()}
            className="mt-4 min-h-[44px] w-full rounded-md bg-[#0067c0] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#005aa8] disabled:opacity-45 cursor-pointer"
          >
            {submittingPin ? 'Verifying...' : 'Unlock Console'}
          </button>
        </form>
      </div>
    );
  }

  const connectedCount = sessions.filter((s) => s.connected).length;

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[#141518] text-slate-100">
      {/* Sticky Top Bar */}
      <header className="shrink-0 border-b border-[#2b2e35] bg-[#1c1e23] px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Radio
              className={`h-4 w-4 shrink-0 ${
                streamLive ? 'text-emerald-400' : 'text-amber-400'
              }`}
            />
            <span className="truncate text-sm font-semibold text-white">
              DossierOS Remote
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                streamLive
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              {streamLive ? 'Live' : 'Reconnecting'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="rounded bg-[#282b33] px-2 py-0.5 font-mono text-[11px] text-slate-300">
              {connectedCount}/{sessions.length} online
            </span>
            {status.pinEnabled && (
              <button
                type="button"
                onClick={() => void handleLock()}
                className="inline-flex min-h-[34px] items-center gap-1 rounded border border-[#3a3e47] bg-[#252830] px-2.5 py-1 text-xs text-slate-200 hover:bg-[#313540] cursor-pointer"
              >
                <Lock className="h-3 w-3" />
                Lock
              </button>
            )}
          </div>
        </div>

        {/* Multi-device Session Switcher */}
        {sessions.length > 0 && (
          <div className="mt-2.5 flex items-center gap-2 overflow-x-auto pb-0.5">
            {sessions.map((sess) => {
              const isSelected = sess.id === selectedSessionId;
              const label =
                sess.state?.playerName ||
                sess.id.replace(/^sess_/, '');
              return (
                <div
                  key={sess.id}
                  className={`flex shrink-0 items-center rounded-md border text-xs transition ${
                    isSelected
                      ? 'border-[#4ca3dd] bg-[#0067c0]/25 text-white'
                      : 'border-[#33363d] bg-[#23262d] text-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedSessionId(sess.id)}
                    className="flex min-h-[36px] items-center gap-2 px-2.5 py-1 cursor-pointer"
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        sess.connected ? 'bg-emerald-400' : 'bg-slate-500'
                      }`}
                    />
                    <span className="font-medium max-w-[120px] truncate">{label}</span>
                    {sess.state?.scenarioId && (
                      <span className="font-mono text-[10px] text-slate-400">
                        {sess.state.clockStr || sess.state.scenarioId}
                      </span>
                    )}
                  </button>
                  {!sess.connected && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveSession(sess.id)}
                      aria-label={`Dismiss ${label}`}
                      className="pr-2 pl-1 text-slate-400 hover:text-rose-300 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </header>

      {/* Main Scrollable Pane */}
      <main className="flex-1 overflow-y-auto overscroll-contain p-3.5 space-y-3">
        {!activeSession ? (
          <div className="mx-auto mt-8 max-w-md rounded-lg border border-[#2d3038] bg-[#1c1e23] p-6 text-center">
            <Radio className="mx-auto mb-3 h-7 w-7 text-slate-400" />
            <h2 className="text-sm font-semibold text-white">
              Waiting for a player session...
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Open DossierOS in a browser on your laptop or player terminal on the same
              network. Active sessions appear here automatically.
            </p>
          </div>
        ) : (
          <>
            {/* Session Summary Banner */}
            <section className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-white">
                      {snap?.playerName || activeSession.id}
                    </span>
                    <span className="rounded bg-[#2b2f38] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#6cc0f5]">
                      {snap?.scenarioLocale || 'en'}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-slate-400">
                    {snap?.scenarioTitle || snap?.scenarioId || 'Connecting...'} ·{' '}
                    <span className="font-mono text-slate-300">
                      {snap?.clockStr ?? '--:--'}
                    </span>{' '}
                    {snap?.dayLabel ? `· ${snap.dayLabel}` : ''}
                  </div>
                </div>
                <span className="rounded border border-[#363a45] bg-[#24272f] px-2 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                  {snap?.appPhase ?? 'unknown'}
                </span>
              </div>

              {!activeSession.connected && (
                <div className="mt-2.5 flex items-center gap-2 rounded border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                  <WifiOff className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Player tab is currently offline. Commands will queue (
                    {activeSession.queuedCommands} queued) and run on reconnect.
                  </span>
                </div>
              )}
            </section>

            {/* Primary Tabs */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setTab('controls')}
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                  tab === 'controls'
                    ? 'border-[#4ca3dd] bg-[#0067c0] text-white'
                    : 'border-[#2d3038] bg-[#1c1e23] text-slate-300'
                }`}
              >
                <SlidersHorizontal className="h-4 w-4" />
                Controls
              </button>
              <button
                type="button"
                onClick={() => setTab('monitor')}
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                  tab === 'monitor'
                    ? 'border-[#4ca3dd] bg-[#0067c0] text-white'
                    : 'border-[#2d3038] bg-[#1c1e23] text-slate-300'
                }`}
              >
                <Activity className="h-4 w-4" />
                Monitor ({snap?.recentLogs.length ?? 0})
              </button>
            </div>

            {snap && snap.appPhase !== 'desktop' ? (
              <div className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-4 text-center text-xs text-slate-400">
                Player is on the <code className="text-slate-200">{snap.appPhase}</code>{' '}
                screen. Controls appear once a scenario is active on desktop.
              </div>
            ) : tab === 'controls' ? (
              <div className="space-y-3">
                {/* Ink Variables */}
                <section className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-3">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
                      <Variable className="h-4 w-4 text-[#6cc0f5]" />
                      Variables ({snap?.variables.length ?? 0})
                    </span>
                  </div>

                  {(snap?.variables.length ?? 0) > 6 && (
                    <div className="relative mb-2.5">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        type="search"
                        value={varQuery}
                        onChange={(e) => setVarQuery(e.target.value)}
                        placeholder="Filter variables..."
                        className="w-full rounded-md border border-[#353942] bg-[#141518] py-2 pr-3 pl-8 text-xs text-slate-100 outline-none focus:border-[#4ca3dd]"
                      />
                    </div>
                  )}

                  {filteredVariables.length === 0 ? (
                    <div className="py-2 text-xs text-slate-500">
                      {snap?.variables.length
                        ? 'No matching variables.'
                        : 'No Ink global variables declared.'}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredVariables.map((v) => {
                        const isEditing = editingVar === v.name;
                        const isPending = Boolean(pendingVars[v.name]);
                        const hasHook = varHookNames.has(v.name);

                        return (
                          <div
                            key={v.name}
                            className="rounded-md border border-[#2f333c] bg-[#15171b] px-3 py-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex items-center gap-1.5">
                                <span className="truncate font-mono text-xs text-slate-200">
                                  {v.name}
                                </span>
                                {hasHook && (
                                  <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-amber-300">
                                    Hook
                                  </span>
                                )}
                              </div>

                              {v.valueType === 'boolean' && !isEditing ? (
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={Boolean(v.typedValue)}
                                  onClick={() => handleToggleBoolean(v)}
                                  className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition cursor-pointer ${
                                    v.typedValue
                                      ? 'border-emerald-500/70 bg-emerald-600'
                                      : 'border-[#3c404b] bg-[#262932]'
                                  } ${isPending ? 'opacity-65' : ''}`}
                                >
                                  <span
                                    className={`inline-block h-6 w-6 transform rounded-full bg-white shadow transition ${
                                      v.typedValue ? 'translate-x-7' : 'translate-x-1'
                                    }`}
                                  />
                                </button>
                              ) : v.valueType === 'number' && !isEditing ? (
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleStepNumber(v, -1)}
                                    aria-label={`Decrease ${v.name}`}
                                    className="flex h-9 w-9 items-center justify-center rounded border border-[#3a3e48] bg-[#23262e] text-slate-200 active:bg-[#2f333e] cursor-pointer"
                                  >
                                    <Minus className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingVar(v.name);
                                      setEditingVal(String(v.typedValue));
                                    }}
                                    className="min-w-[44px] rounded border border-[#2f333c] bg-[#1d2026] px-2.5 py-1.5 font-mono text-xs font-semibold text-emerald-400 cursor-pointer"
                                  >
                                    {v.value}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleStepNumber(v, 1)}
                                    aria-label={`Increase ${v.name}`}
                                    className="flex h-9 w-9 items-center justify-center rounded border border-[#3a3e48] bg-[#23262e] text-slate-200 active:bg-[#2f333e] cursor-pointer"
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ) : !isEditing ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingVar(v.name);
                                    setEditingVal(v.value);
                                  }}
                                  className="inline-flex min-h-[36px] max-w-[55%] items-center gap-1.5 rounded border border-[#343844] bg-[#20232a] px-2.5 py-1 font-mono text-xs text-emerald-400 cursor-pointer"
                                >
                                  <span className="truncate">
                                    {v.value || '(empty)'}
                                  </span>
                                  <Pencil className="h-3 w-3 shrink-0 text-slate-400" />
                                </button>
                              ) : null}
                            </div>

                            {isEditing && (
                              <div className="mt-2 flex items-center gap-2">
                                <input
                                  type={v.valueType === 'number' ? 'number' : 'text'}
                                  autoFocus
                                  value={editingVal}
                                  onChange={(e) => setEditingVal(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSaveEditedVar(v);
                                    if (e.key === 'Escape') setEditingVar(null);
                                  }}
                                  className="min-h-[40px] flex-1 rounded border border-[#4ca3dd] bg-[#1e2128] px-2.5 py-1.5 font-mono text-xs text-white outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditedVar(v)}
                                  className="inline-flex min-h-[40px] items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                  Apply
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingVar(null)}
                                  aria-label="Cancel edit"
                                  className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded border border-[#3a3e48] bg-[#23262e] text-slate-300 cursor-pointer"
                                >
                                  <X className="h-4 w-4" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Pending Event Hooks */}
                <section className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Webhook className="h-4 w-4 text-amber-400" />
                    Pending Event Hooks ({snap?.pendingHooks.length ?? 0})
                  </div>
                  {!snap?.pendingHooks.length ? (
                    <div className="text-xs text-slate-500">No pending hooks.</div>
                  ) : (
                    <div className="space-y-2">
                      {snap.pendingHooks.map((hook) => (
                        <div
                          key={hook.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-[#2f333c] bg-[#15171b] px-3 py-2"
                        >
                          <div className="min-w-0 font-mono text-[11px]">
                            <div className="text-amber-300">{hook.event}</div>
                            <div className="truncate text-slate-200">{hook.target}</div>
                            {hook.targetKnot && (
                              <div className="truncate text-[#6cc0f5]">
                                =&gt; {hook.targetKnot}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void dispatchCommand(
                                { type: 'trigger_hook', hookId: hook.id },
                                `Triggered ${hook.event}`
                              )
                            }
                            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded bg-[#0067c0] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#005aa8] cursor-pointer"
                          >
                            <Play className="h-3.5 w-3.5" />
                            Trigger
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Jump to Knot */}
                <section className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Compass className="h-4 w-4 text-[#6cc0f5]" />
                    Jump to Ink Knot ({knots.length})
                  </div>
                  {knots.length === 0 ? (
                    <div className="text-xs text-slate-500">No named knots found.</div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <select
                        value={effectiveKnot}
                        onChange={(e) => setSelectedKnot(e.target.value)}
                        className="min-h-[44px] flex-1 rounded-md border border-[#353942] bg-[#15171b] px-2.5 py-2 font-mono text-xs text-slate-100 outline-none focus:border-[#4ca3dd]"
                      >
                        {knots.map((knot) => (
                          <option key={knot} value={knot}>
                            {knot}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!effectiveKnot}
                        onClick={() =>
                          void dispatchCommand(
                            { type: 'jump_knot', knotName: effectiveKnot },
                            `Jumped to ${effectiveKnot}`
                          )
                        }
                        className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-md bg-[#0067c0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#005aa8] disabled:opacity-40 cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Jump
                      </button>
                    </div>
                  )}
                </section>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Waiting on Player */}
                <section className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-3">
                  <div className="mb-2 text-xs font-semibold text-white">
                    Waiting on Player
                  </div>
                  {snap?.pendingInput && (
                    <div className="mb-2 rounded-md border border-sky-500/40 bg-sky-950/30 px-3 py-2 text-xs">
                      <span className="font-mono text-[#6cc0f5]">
                        [input → {snap.pendingInput.targetContactId}]
                      </span>{' '}
                      <span className="font-mono text-slate-200">
                        {snap.pendingInput.variableName}
                      </span>{' '}
                      <span className="text-[#6cc0f5]">
                        =&gt; {snap.pendingInput.targetKnot}
                      </span>
                    </div>
                  )}
                  {!snap?.pendingInput && !snap?.activeChoices.length ? (
                    <div className="text-xs text-slate-500">
                      No active choices or input prompt.
                    </div>
                  ) : snap?.activeChoices.length ? (
                    <div className="space-y-1.5">
                      {snap.activeChoices.map((c) => (
                        <div
                          key={c.index}
                          className="rounded-md border border-[#2f333c] bg-[#15171b] px-3 py-2 text-xs"
                        >
                          <span className="font-mono text-[11px] text-[#6cc0f5]">
                            [{c.channel} → {c.targetId}]
                          </span>{' '}
                          <span className="text-slate-200">{c.text}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </section>

                {/* Unlocked Files */}
                <section className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-white">
                    <FileText className="h-4 w-4 text-[#6cc0f5]" />
                    Unlocked Files ({snap?.unlockedFiles.length ?? 0})
                  </div>
                  {!snap?.unlockedFiles.length ? (
                    <div className="text-xs text-slate-500">No files unlocked yet.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {snap.unlockedFiles.map((f) => (
                        <div
                          key={f.path}
                          className="flex items-center justify-between gap-2 rounded-md border border-[#2f333c] bg-[#15171b] px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-200">
                              {f.name}
                            </div>
                            <div className="truncate font-mono text-[10px] text-slate-400">
                              {f.folder} · {f.path}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-medium ${
                              f.opened
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-slate-700/60 text-slate-300'
                            }`}
                          >
                            {f.opened ? 'Opened' : 'Unread'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Live Event Feed */}
                <section className="rounded-lg border border-[#2d3038] bg-[#1c1e23] p-3">
                  <div className="mb-2 text-xs font-semibold text-white">
                    Live Event Feed ({snap?.recentLogs.length ?? 0})
                  </div>
                  {!snap?.recentLogs.length ? (
                    <div className="text-xs text-slate-500">No events logged yet.</div>
                  ) : (
                    <div className="space-y-1.5 font-mono text-[11px]">
                      {[...snap.recentLogs].reverse().map((entry) => (
                        <div
                          key={entry.id}
                          className="rounded-md border border-[#2f333c] bg-[#15171b] px-2.5 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-slate-500">{entry.time}</span>
                            {entry.realTime && (
                              <span className="text-[10px] text-slate-400">
                                {formatRealClock(entry.realTime)}
                              </span>
                            )}
                            <span
                              className={`rounded px-1 py-0.5 text-[9px] uppercase ${
                                entry.type === 'error'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : entry.type === 'hook_fired' ||
                                      entry.type === 'hook_registered'
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : entry.type === 'choice' || entry.type === 'input'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : entry.type === 'director' ||
                                          entry.type === 'checkpoint'
                                        ? 'bg-purple-500/20 text-purple-300'
                                        : 'bg-[#2b303a] text-[#7cc4f5]'
                              }`}
                            >
                              {entry.type}
                            </span>
                          </div>
                          <div className="mt-1 break-words text-slate-200">
                            {entry.summary}
                          </div>
                          {entry.detail ? (
                            <div className="mt-1 break-all text-[10px] text-slate-400">
                              <Terminal className="mr-1 inline h-2.5 w-2.5" />
                              {JSON.stringify(entry.detail)}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </main>

      {/* Bottom Feedback Toast */}
      {feedback && (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
          <div
            className={`rounded-md border px-3.5 py-2 text-xs font-medium shadow-xl ${
              feedback.ok
                ? 'border-emerald-500/50 bg-[#18261f] text-emerald-200'
                : 'border-rose-500/50 bg-[#2a181c] text-rose-200'
            }`}
          >
            {feedback.message}
          </div>
        </div>
      )}
    </div>
  );
}
