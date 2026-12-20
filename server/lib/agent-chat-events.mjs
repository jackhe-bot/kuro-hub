import { API_CSP, SECURITY_HEADERS } from '../http-utils.mjs';

const MAX_SSE_CLIENTS = 64;
const HEARTBEAT_INTERVAL_MS = 20_000;
const RETRY_HINT_MS = 3_000;
export const MAX_REPLAY_BUFFER = 200;

/** @type {Set<{ id: number, req: any, res: any, user: any, heartbeatTimer: any, closed: boolean, createdAt: number }>} */
const sseClients = new Set();
/** @type {Array<{ seq: number, eventType: string, frame: string, at: string }>} */
const replayBuffer = [];
let evictedMaxSeq = 0;
let nextClientId = 1;
let nextEventSeq = 1;

export function resetAgentChatSseReplayBuffer() {
  replayBuffer.length = 0;
  evictedMaxSeq = 0;
}

function parseLastEventId(req) {
  let raw = req?.headers?.['last-event-id'];
  if (Array.isArray(raw)) raw = raw[0];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    try {
      const urlStr = typeof req?.url === 'string' ? req.url : '';
      if (urlStr) {
        const parsedUrl = new URL(urlStr, 'http://localhost');
        raw = parsedUrl.searchParams.get('lastEventId');
      }
    } catch {
      raw = null;
    }
  }
  if (raw === undefined || raw === null) return 0;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return 0;
  return parsed;
}

/** @type {Set<(count: number) => void>} */
const clientCountListeners = new Set();

function notifyClientCountChanged() {
  const count = sseClients.size;
  for (const fn of clientCountListeners) {
    try {
      fn(count);
    } catch {
      // Ignore listener errors
    }
  }
}

export function onAgentChatSseClientCountChange(listener) {
  if (typeof listener !== 'function') return () => {};
  clientCountListeners.add(listener);
  return () => {
    clientCountListeners.delete(listener);
  };
}

export function getAgentChatSseClientCount() {
  return sseClients.size;
}

function removeClient(client) {
  if (!client || client.closed) return;
  client.closed = true;
  if (client.heartbeatTimer) {
    clearInterval(client.heartbeatTimer);
    client.heartbeatTimer = null;
  }
  const existed = sseClients.delete(client);
  if (existed) {
    notifyClientCountChanged();
  }
}

function safeWrite(client, chunk) {
  if (!client || client.closed || client.res.writableEnded || client.res.destroyed) {
    removeClient(client);
    return false;
  }
  try {
    client.res.write(chunk);
    return true;
  } catch {
    removeClient(client);
    try {
      client.res.end();
    } catch {
      // ignore
    }
    return false;
  }
}

function formatSseFrame(eventType, payload, seq) {
  const cleanType = String(eventType || 'message').replace(/[\r\n]/g, '');
  let json = '{}';
  try {
    json = JSON.stringify(payload ?? {});
  } catch {
    json = '{}';
  }
  return `id: ${seq}\nevent: ${cleanType}\ndata: ${json}\n\n`;
}

/**
 * Attach an authenticated HTTP request/response pair to the shared Agent Chat SSE stream.
 */
export function attachAgentChatSseClient(req, res, { user = null } = {}) {
  // Evict oldest connection if we ever hit the safety cap
  if (sseClients.size >= MAX_SSE_CLIENTS) {
    const oldest = sseClients.values().next().value;
    if (oldest) {
      removeClient(oldest);
      try {
        oldest.res.end();
      } catch {
        // ignore
      }
    }
  }

  req.setTimeout?.(0);
  res.setTimeout?.(0);
  req.socket?.setKeepAlive?.(true, 15_000);
  req.socket?.setNoDelay?.(true);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...SECURITY_HEADERS,
    'Content-Security-Policy': API_CSP,
  });
  res.flushHeaders?.();

  const client = {
    id: nextClientId++,
    req,
    res,
    user: user ? { id: user.id, username: user.username } : null,
    heartbeatTimer: null,
    closed: false,
    createdAt: Date.now(),
  };

  sseClients.add(client);
  notifyClientCountChanged();

  const onClose = () => {
    removeClient(client);
  };
  req.on('close', onClose);
  req.on('aborted', onClose);
  res.on('close', onClose);
  res.on('error', onClose);

  const lastEventId = parseLastEventId(req);
  let missedFrames = [];
  let resyncRequired = false;
  if (lastEventId > 0 && lastEventId < nextEventSeq) {
    const oldestSeq = replayBuffer.length ? replayBuffer[0].seq : nextEventSeq;
    // Mark resyncRequired when replayable events after lastEventId have already rolled out of the ring buffer
    // (non-buffered frames such as ready / message_delta may advance nextEventSeq without eviction).
    if (replayBuffer.length > 0 && evictedMaxSeq > 0 && lastEventId < evictedMaxSeq && lastEventId + 1 < oldestSeq) {
      resyncRequired = true;
    }
    missedFrames = replayBuffer.filter((item) => item.seq > lastEventId);
  }

  // Send retry hint + ready frame immediately so proxies flush headers right away
  const seq = nextEventSeq++;
  const readyFrame =
    `retry: ${RETRY_HINT_MS}\n` +
    formatSseFrame(
      'ready',
      {
        connected: true,
        serverTime: new Date().toISOString(),
        clients: sseClients.size,
        replayed: missedFrames.length,
        resyncRequired: Boolean(resyncRequired),
      },
      seq
    );
  const readyWritten = safeWrite(client, readyFrame);
  if (readyWritten && missedFrames.length > 0) {
    for (const item of missedFrames) {
      if (!safeWrite(client, item.frame)) break;
    }
  }

  const timer = setInterval(() => {
    if (client.closed) return;
    safeWrite(client, `: ping ${Date.now()}\n\n`);
  }, HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  client.heartbeatTimer = timer;

  return client;
}

/**
 * Broadcast an event to all connected Agent Chat SSE clients,
 * while recording non-delta domain events in the replay ring buffer
 * so reconnecting clients can catch up via Last-Event-ID.
 */
export function emitAgentChatEvent(eventType, payload = {}) {
  const cleanType = String(eventType || 'message').replace(/[\r\n]/g, '') || 'message';
  const isDelta = cleanType === 'message_delta';
  if (isDelta && sseClients.size === 0) return 0;

  const seq = nextEventSeq++;
  const at = payload?.at || new Date().toISOString();
  const enriched = {
    ...(payload && typeof payload === 'object' ? payload : {}),
    type: cleanType,
    at,
  };
  const frame = formatSseFrame(cleanType, enriched, seq);

  if (!isDelta) {
    replayBuffer.push({ seq, eventType: cleanType, frame, at });
    while (replayBuffer.length > MAX_REPLAY_BUFFER) {
      const evicted = replayBuffer.shift();
      if (evicted && evicted.seq > evictedMaxSeq) {
        evictedMaxSeq = evicted.seq;
      }
    }
  }

  if (sseClients.size === 0) return 0;

  let delivered = 0;
  for (const client of [...sseClients]) {
    if (safeWrite(client, frame)) {
      delivered += 1;
    }
  }
  return delivered;
}

/**
 * Gracefully close all active SSE streams and stop heartbeat timers.
 * Must be called on server stop / test teardown so Node exits cleanly.
 */
export function closeAllAgentChatSseClients() {
  const snapshot = [...sseClients];
  for (const client of snapshot) {
    removeClient(client);
    try {
      if (!client.res.writableEnded && !client.res.destroyed) {
        client.res.end();
      }
    } catch {
      // ignore
    }
  }
  resetAgentChatSseReplayBuffer();
}
