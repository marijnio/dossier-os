import type {
  RemoteCommandPayload,
  RemoteStatusResponse,
} from '../types/remote';

export async function fetchRemoteStatus(): Promise<RemoteStatusResponse | null> {
  try {
    const res = await fetch('/api/remote/status', { cache: 'no-store' });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.toLowerCase().includes('application/json')) {
      return null;
    }
    const data = (await res.json()) as Partial<RemoteStatusResponse>;
    if (data.enabled !== true) {
      return null;
    }
    return {
      enabled: true,
      pinEnabled: Boolean(data.pinEnabled),
      authenticated: Boolean(data.authenticated),
      lanUrls: Array.isArray(data.lanUrls) ? data.lanUrls : [],
    };
  } catch {
    return null;
  }
}

export async function submitDirectorPin(pin: string): Promise<{
  ok: boolean;
  error?: string;
  retryAfterSeconds?: number;
}> {
  try {
    const res = await fetch('/api/remote/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    let payload: {
      authenticated?: boolean;
      error?: string;
      retryAfterSeconds?: number;
    } = {};
    try {
      payload = (await res.json()) as typeof payload;
    } catch {
      // Ignore non-JSON error body
    }

    if (res.ok && payload.authenticated !== false) {
      return { ok: true };
    }
    return {
      ok: false,
      error: payload.error || `Authentication failed (${res.status}).`,
      retryAfterSeconds: payload.retryAfterSeconds,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach server.',
    };
  }
}

export async function logoutDirector(): Promise<void> {
  try {
    await fetch('/api/remote/logout', { method: 'POST' });
  } catch {
    // Ignore network errors during lock
  }
}

export async function sendRemoteCommand(
  sessionId: string,
  command: RemoteCommandPayload
): Promise<{
  ok: boolean;
  delivered?: boolean;
  queued?: boolean;
  error?: string;
  unauthorized?: boolean;
}> {
  try {
    const res = await fetch(
      `/api/remote/sessions/${encodeURIComponent(sessionId)}/command`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
      }
    );
    let payload: {
      ok?: boolean;
      delivered?: boolean;
      queued?: boolean;
      error?: string;
    } = {};
    try {
      payload = (await res.json()) as typeof payload;
    } catch {
      // Ignore parse errors
    }

    if (res.status === 401) {
      return {
        ok: false,
        unauthorized: true,
        error: payload.error || 'Director PIN required.',
      };
    }

    if (!res.ok || payload.ok === false) {
      return {
        ok: false,
        error: payload.error || `Command failed (${res.status}).`,
      };
    }

    return {
      ok: true,
      delivered: Boolean(payload.delivered),
      queued: Boolean(payload.queued),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error sending command.',
    };
  }
}

export async function deleteRemoteSession(sessionId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `/api/remote/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' }
    );
    return res.ok;
  } catch {
    return false;
  }
}
