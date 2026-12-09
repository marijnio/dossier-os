import crypto from 'node:crypto';
import os from 'node:os';

const DIRECTOR_COOKIE_NAME = 'dossier_director';
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 10;
const MAX_AUTH_BODY_BYTES = 4096;
const MAX_STATE_BODY_BYTES = 256 * 1024;
const MAX_COMMAND_BODY_BYTES = 16 * 1024;
const MAX_QUEUED_COMMANDS = 50;
const HEARTBEAT_INTERVAL_MS = 20 * 1000;
const STALE_SESSION_TTL_MS = 30 * 60 * 1000;
const VALID_SESSION_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const VALID_COMMAND_TYPES = new Set(['set_variable', 'trigger_hook', 'jump_knot']);

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(extraHeaders)) {
    res.setHeader(key, value);
  }
  res.end(body);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

function extractClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  if (Array.isArray(xff) && xff.length > 0 && xff[0]) {
    return String(xff[0]).split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function shouldUseSecureCookie(req, mode) {
  if (mode === 'true') return true;
  if (mode === 'false') return false;
  if (req.socket?.encrypted) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function writeSseEvent(res, eventName, data) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    res.write(`event: ${eventName}\ndata: ${payload}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function startSseStream(res) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }
}

function listLanIpv4Addresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const entries of Object.values(interfaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && entry.family === 'IPv4' && !entry.internal && entry.address) {
        addresses.push(entry.address);
      }
    }
  }
  return Array.from(new Set(addresses));
}

export function getLanDirectorUrls(port, protocol = 'http') {
  const ips = listLanIpv4Addresses();
  const portPart =
    (protocol === 'http' && Number(port) === 80) ||
    (protocol === 'https' && Number(port) === 443)
      ? ''
      : `:${port}`;
  return ips.map((ip) => `${protocol}://${ip}${portPart}/director`);
}

function resolveRequestPortAndProto(req, fallbackPort) {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string' && protoHeader.trim()
      ? protoHeader.split(',')[0].trim().toLowerCase()
      : req.socket?.encrypted
        ? 'https'
        : 'http';

  const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : '';
  const portMatch = /:(\d+)$/.exec(hostHeader);
  if (portMatch) {
    return { proto, port: Number.parseInt(portMatch[1], 10) };
  }
  if (hostHeader) {
    return { proto, port: proto === 'https' ? 443 : 80 };
  }
  return { proto, port: fallbackPort };
}

export function createRemoteHandler(env = process.env, opts = {}) {
  const isPlayerAuthenticated =
    typeof opts.isPlayerAuthenticated === 'function'
      ? opts.isPlayerAuthenticated
      : () => true;

  const pin = (env.DOSSIER_DIRECTOR_PIN || '').trim();
  const pinEnabled = pin.length > 0;
  const sessionSecret =
    (env.DOSSIER_SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

  const parsedTtl = Number.parseFloat(env.DOSSIER_SESSION_TTL_HOURS || '24');
  const ttlHours = Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : 24;
  const ttlSeconds = Math.max(60, Math.round(ttlHours * 3600));
  const cookieSecureMode = (env.DOSSIER_COOKIE_SECURE || 'auto').trim().toLowerCase();

  const fallbackPort = Number.parseInt(env.PORT || '8080', 10) || 8080;
  const pinDigest = pinEnabled
    ? crypto.createHash('sha256').update(pin, 'utf8').digest()
    : null;

  const failedAttempts = new Map();
  const sessions = new Map();
  const directorStreams = new Set();

  function signExpiration(expUnixSeconds) {
    return crypto
      .createHmac('sha256', sessionSecret)
      .update(`director:${expUnixSeconds}`)
      .digest('hex');
  }

  function verifyPin(candidate) {
    if (!pinDigest || typeof candidate !== 'string') return false;
    const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
    return crypto.timingSafeEqual(candidateDigest, pinDigest);
  }

  function isDirectorAuthenticated(req) {
    if (!pinEnabled) return true;
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[DIRECTOR_COOKIE_NAME];
    if (!token || typeof token !== 'string') return false;

    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) return false;

    const expStr = token.slice(0, dotIdx);
    const sigHex = token.slice(dotIdx + 1);
    if (!/^\d+$/.test(expStr) || !/^[0-9a-f]+$/i.test(sigHex)) return false;

    const exp = Number.parseInt(expStr, 10);
    if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
      return false;
    }

    const expectedHex = signExpiration(exp);
    const actualBuf = Buffer.from(sigHex, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  }

  function pruneStaleAttempts(now) {
    if (failedAttempts.size <= 1000) return;
    for (const [ip, timestamps] of failedAttempts.entries()) {
      const recent = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
      if (recent.length === 0) {
        failedAttempts.delete(ip);
      } else {
        failedAttempts.set(ip, recent);
      }
    }
  }

  function checkRateLimit(ip, now) {
    const existing = failedAttempts.get(ip);
    if (!existing || existing.length === 0) return { limited: false, retryAfterSeconds: 0 };
    const recent = existing.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (recent.length === 0) {
      failedAttempts.delete(ip);
      return { limited: false, retryAfterSeconds: 0 };
    }
    failedAttempts.set(ip, recent);
    if (recent.length >= RATE_LIMIT_MAX_ATTEMPTS) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000)
      );
      return { limited: true, retryAfterSeconds };
    }
    return { limited: false, retryAfterSeconds: 0 };
  }

  function recordFailure(ip, now) {
    pruneStaleAttempts(now);
    const recent = (failedAttempts.get(ip) || []).filter(
      (t) => now - t < RATE_LIMIT_WINDOW_MS
    );
    recent.push(now);
    failedAttempts.set(ip, recent);
  }

  function buildDirectorCookie(token, maxAge, secure) {
    return `${DIRECTOR_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${
      secure ? '; Secure' : ''
    }`;
  }

  function serializeSession(session) {
    return {
      id: session.id,
      connected: session.connected,
      lastSeenAt: session.lastSeenAt,
      queuedCommands: session.pendingCommands.length,
      state: session.state,
    };
  }

  function serializeSessions() {
    return Array.from(sessions.values())
      .sort((a, b) => {
        if (a.connected !== b.connected) return a.connected ? -1 : 1;
        return b.lastSeenAt - a.lastSeenAt;
      })
      .map(serializeSession);
  }

  function broadcastToDirectors(eventName, payload) {
    for (const res of Array.from(directorStreams)) {
      if (!writeSseEvent(res, eventName, payload)) {
        directorStreams.delete(res);
      }
    }
  }

  function getOrCreateSession(sessionId) {
    let session = sessions.get(sessionId);
    if (!session) {
      session = {
        id: sessionId,
        connected: false,
        lastSeenAt: Date.now(),
        state: null,
        playerRes: null,
        pendingCommands: [],
      };
      sessions.set(sessionId, session);
    }
    return session;
  }

  const heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const res of Array.from(directorStreams)) {
      if (res.writableEnded || res.destroyed) {
        directorStreams.delete(res);
        continue;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        directorStreams.delete(res);
      }
    }

    for (const [id, session] of sessions.entries()) {
      if (session.playerRes) {
        if (session.playerRes.writableEnded || session.playerRes.destroyed) {
          session.playerRes = null;
          session.connected = false;
          broadcastToDirectors('session_status', {
            id,
            connected: false,
            lastSeenAt: session.lastSeenAt,
          });
        } else {
          try {
            session.playerRes.write(': ping\n\n');
          } catch {
            session.playerRes = null;
            session.connected = false;
            broadcastToDirectors('session_status', {
              id,
              connected: false,
              lastSeenAt: session.lastSeenAt,
            });
          }
        }
      }

      if (!session.connected && now - session.lastSeenAt > STALE_SESSION_TTL_MS) {
        sessions.delete(id);
        broadcastToDirectors('session_removed', { id });
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  function validateCommandBody(body) {
    if (!body || typeof body !== 'object') {
      return { ok: false, error: 'Invalid command payload.' };
    }
    const type = typeof body.type === 'string' ? body.type.trim() : '';
    if (!VALID_COMMAND_TYPES.has(type)) {
      return { ok: false, error: `Unsupported command type "${type}".` };
    }

    if (type === 'set_variable') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return { ok: false, error: 'Missing variable name.' };
      }
      const value = body.value;
      if (
        typeof value !== 'string' &&
        typeof value !== 'number' &&
        typeof value !== 'boolean'
      ) {
        return { ok: false, error: 'Invalid variable value.' };
      }
      return { ok: true, command: { type, name, value } };
    }

    if (type === 'trigger_hook') {
      const hookId = typeof body.hookId === 'string' ? body.hookId.trim() : '';
      if (!hookId) {
        return { ok: false, error: 'Missing hookId.' };
      }
      return { ok: true, command: { type, hookId } };
    }

    const knotName = typeof body.knotName === 'string' ? body.knotName.trim() : '';
    if (!knotName) {
      return { ok: false, error: 'Missing knotName.' };
    }
    return { ok: true, command: { type, knotName } };
  }

  async function handleRemoteMiddleware(req, res, next) {
    const rawPath = (req.url || '/').split('?')[0];
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendJson(res, 400, { error: 'Bad Request' });
      return;
    }

    const pathname = decodedPath.replace(/\/{2,}/g, '/') || '/';
    if (pathname !== '/api/remote' && !pathname.startsWith('/api/remote/')) {
      next();
      return;
    }

    const method = (req.method || 'GET').toUpperCase();

    if (pathname === '/api/remote/status' && method === 'GET') {
      const { proto, port } = resolveRequestPortAndProto(req, fallbackPort);
      sendJson(res, 200, {
        enabled: true,
        pinEnabled,
        authenticated: !pinEnabled || isDirectorAuthenticated(req),
        lanUrls: getLanDirectorUrls(port, proto),
      });
      return;
    }

    if (pathname === '/api/remote/auth' && method === 'POST') {
      if (!pinEnabled) {
        sendJson(res, 200, { authenticated: true });
        return;
      }

      const ip = extractClientIp(req);
      const now = Date.now();
      const limitState = checkRateLimit(ip, now);
      if (limitState.limited) {
        sendJson(
          res,
          429,
          {
            error: 'Too many failed attempts. Try again later.',
            retryAfterSeconds: limitState.retryAfterSeconds,
          },
          { 'Retry-After': String(limitState.retryAfterSeconds) }
        );
        return;
      }

      let body;
      try {
        body = await readJsonBody(req, MAX_AUTH_BODY_BYTES);
      } catch (err) {
        const statusCode = err && typeof err.statusCode === 'number' ? err.statusCode : 400;
        sendJson(res, statusCode, {
          error: statusCode === 413 ? 'Request payload too large.' : 'Invalid JSON body.',
        });
        return;
      }

      const candidate = typeof body?.pin === 'string' ? body.pin : '';
      if (!verifyPin(candidate)) {
        recordFailure(ip, now);
        sendJson(res, 401, { error: 'Invalid director PIN.' });
        return;
      }

      failedAttempts.delete(ip);
      const exp = Math.floor(now / 1000) + ttlSeconds;
      const token = `${exp}.${signExpiration(exp)}`;
      const secure = shouldUseSecureCookie(req, cookieSecureMode);
      sendJson(
        res,
        200,
        { authenticated: true },
        { 'Set-Cookie': buildDirectorCookie(token, ttlSeconds, secure) }
      );
      return;
    }

    if (pathname === '/api/remote/logout' && method === 'POST') {
      const secure = shouldUseSecureCookie(req, cookieSecureMode);
      sendJson(
        res,
        200,
        { authenticated: false },
        { 'Set-Cookie': buildDirectorCookie('', 0, secure) }
      );
      return;
    }

    // Player state upload: POST /api/remote/sessions/:id/state
    const stateMatch = /^\/api\/remote\/sessions\/([^/]+)\/state$/.exec(pathname);
    if (stateMatch && method === 'POST') {
      if (!isPlayerAuthenticated(req)) {
        sendJson(res, 401, { error: 'Authentication required' });
        return;
      }

      const sessionId = stateMatch[1];
      if (!VALID_SESSION_ID_RE.test(sessionId)) {
        sendJson(res, 400, { error: 'Invalid session ID.' });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req, MAX_STATE_BODY_BYTES);
      } catch (err) {
        const statusCode = err && typeof err.statusCode === 'number' ? err.statusCode : 400;
        sendJson(res, statusCode, {
          error: statusCode === 413 ? 'State payload too large.' : 'Invalid JSON body.',
        });
        return;
      }

      if (!body || typeof body !== 'object') {
        sendJson(res, 400, { error: 'State payload must be an object.' });
        return;
      }

      const session = getOrCreateSession(sessionId);
      session.state = body;
      session.lastSeenAt = Date.now();
      broadcastToDirectors('session_update', serializeSession(session));
      sendJson(res, 200, { ok: true });
      return;
    }

    // Player command SSE stream: GET /api/remote/sessions/:id/commands
    const commandsMatch = /^\/api\/remote\/sessions\/([^/]+)\/commands$/.exec(pathname);
    if (commandsMatch && method === 'GET') {
      if (!isPlayerAuthenticated(req)) {
        sendJson(res, 401, { error: 'Authentication required' });
        return;
      }

      const sessionId = commandsMatch[1];
      if (!VALID_SESSION_ID_RE.test(sessionId)) {
        sendJson(res, 400, { error: 'Invalid session ID.' });
        return;
      }

      const session = getOrCreateSession(sessionId);
      if (session.playerRes && !session.playerRes.writableEnded) {
        try {
          session.playerRes.end();
        } catch {
          // Ignore close error on superseded stream
        }
      }

      startSseStream(res);
      session.playerRes = res;
      session.connected = true;
      session.lastSeenAt = Date.now();

      writeSseEvent(res, 'connected', { id: sessionId, serverTime: Date.now() });

      if (session.pendingCommands.length > 0) {
        const remaining = [];
        for (const cmd of session.pendingCommands) {
          if (!writeSseEvent(res, 'command', cmd)) {
            remaining.push(cmd);
          }
        }
        session.pendingCommands = remaining;
      }

      broadcastToDirectors('session_status', {
        id: sessionId,
        connected: true,
        lastSeenAt: session.lastSeenAt,
        queuedCommands: session.pendingCommands.length,
      });

      req.on('close', () => {
        if (session.playerRes === res) {
          session.playerRes = null;
          session.connected = false;
          session.lastSeenAt = Date.now();
          broadcastToDirectors('session_status', {
            id: sessionId,
            connected: false,
            lastSeenAt: session.lastSeenAt,
            queuedCommands: session.pendingCommands.length,
          });
        }
      });
      return;
    }

    // Director-protected endpoints
    if (pathname === '/api/remote/sessions' && method === 'GET') {
      if (pinEnabled && !isDirectorAuthenticated(req)) {
        sendJson(res, 401, { error: 'Director PIN required.' });
        return;
      }
      sendJson(res, 200, { sessions: serializeSessions() });
      return;
    }

    if (pathname === '/api/remote/stream' && method === 'GET') {
      if (pinEnabled && !isDirectorAuthenticated(req)) {
        sendJson(res, 401, { error: 'Director PIN required.' });
        return;
      }

      startSseStream(res);
      directorStreams.add(res);
      writeSseEvent(res, 'snapshot', { sessions: serializeSessions() });

      req.on('close', () => {
        directorStreams.delete(res);
      });
      return;
    }

    const commandPostMatch = /^\/api\/remote\/sessions\/([^/]+)\/command$/.exec(pathname);
    if (commandPostMatch && method === 'POST') {
      if (pinEnabled && !isDirectorAuthenticated(req)) {
        sendJson(res, 401, { error: 'Director PIN required.' });
        return;
      }

      const sessionId = commandPostMatch[1];
      if (!VALID_SESSION_ID_RE.test(sessionId)) {
        sendJson(res, 400, { error: 'Invalid session ID.' });
        return;
      }

      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Session not found.' });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req, MAX_COMMAND_BODY_BYTES);
      } catch (err) {
        const statusCode = err && typeof err.statusCode === 'number' ? err.statusCode : 400;
        sendJson(res, statusCode, {
          error: statusCode === 413 ? 'Command payload too large.' : 'Invalid JSON body.',
        });
        return;
      }

      const validation = validateCommandBody(body);
      if (!validation.ok) {
        sendJson(res, 400, { error: validation.error });
        return;
      }

      const commandId = `cmd_${crypto.randomBytes(6).toString('hex')}`;
      const envelope = {
        id: commandId,
        sentAt: new Date().toISOString(),
        ...validation.command,
      };

      const delivered =
        Boolean(session.playerRes) &&
        writeSseEvent(session.playerRes, 'command', envelope);

      if (!delivered) {
        session.pendingCommands.push(envelope);
        if (session.pendingCommands.length > MAX_QUEUED_COMMANDS) {
          session.pendingCommands.shift();
        }
        broadcastToDirectors('session_status', {
          id: sessionId,
          connected: session.connected,
          lastSeenAt: session.lastSeenAt,
          queuedCommands: session.pendingCommands.length,
        });
        sendJson(res, 200, { ok: true, delivered: false, queued: true, commandId });
        return;
      }

      sendJson(res, 200, { ok: true, delivered: true, commandId });
      return;
    }

    const sessionDeleteMatch = /^\/api\/remote\/sessions\/([^/]+)$/.exec(pathname);
    if (sessionDeleteMatch && method === 'DELETE') {
      if (pinEnabled && !isDirectorAuthenticated(req)) {
        sendJson(res, 401, { error: 'Director PIN required.' });
        return;
      }

      const sessionId = sessionDeleteMatch[1];
      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Session not found.' });
        return;
      }

      if (session.playerRes && !session.playerRes.writableEnded) {
        try {
          session.playerRes.end();
        } catch {
          // Ignore close error
        }
      }
      sessions.delete(sessionId);
      broadcastToDirectors('session_removed', { id: sessionId });
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  }

  return {
    pinEnabled,
    isDirectorAuthenticated,
    handleRemoteMiddleware,
  };
}
