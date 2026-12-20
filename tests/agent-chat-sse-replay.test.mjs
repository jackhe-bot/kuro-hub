import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  MAX_REPLAY_BUFFER,
  attachAgentChatSseClient,
  closeAllAgentChatSseClients,
  emitAgentChatEvent,
  getAgentChatSseClientCount,
  resetAgentChatSseReplayBuffer,
} from '../server/lib/agent-chat-events.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseSseFrames(chunks) {
  const joined = chunks.join('');
  const frames = [];
  for (const rawBlock of joined.split('\n\n')) {
    const trimmed = rawBlock.trim();
    if (!trimmed) continue;
    const lines = rawBlock.split(/\r?\n/);
    let id = null;
    let event = '';
    let retry = null;
    const dataLines = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('id:')) {
        const parsedId = Number.parseInt(line.slice(3).trim(), 10);
        id = Number.isFinite(parsedId) ? parsedId : line.slice(3).trim();
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('retry:')) {
        retry = Number.parseInt(line.slice(6).trim(), 10);
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (event || dataLines.length > 0) {
      let data = null;
      const rawData = dataLines.join('\n');
      try {
        data = JSON.parse(rawData);
      } catch {
        data = rawData;
      }
      frames.push({ id, event, retry, data });
    }
  }
  return frames;
}

function createMockSseConnection({ headers, url, includeHeaders = true } = {}) {
  const req = new EventEmitter();
  req.setTimeout = () => {};
  req.socket = { setKeepAlive() {}, setNoDelay() {} };
  if (includeHeaders) {
    req.headers = headers || {};
  }
  if (url !== undefined) {
    req.url = url;
  }

  const res = new EventEmitter();
  res.writableEnded = false;
  res.destroyed = false;
  res.setTimeout = () => {};
  res.writeHead = () => {};
  res.flushHeaders = () => {};
  const chunks = [];
  res.write = (chunk) => {
    chunks.push(String(chunk || ''));
    return true;
  };
  res.end = () => {
    res.writableEnded = true;
    res.emit('close');
  };

  attachAgentChatSseClient(req, res, { user: { id: 'u-test', username: 'tester' } });

  return {
    req,
    res,
    chunks,
    getFrames() {
      return parseSseFrames(chunks);
    },
    disconnect() {
      req.emit('close');
    },
  };
}

test('SSE Last-Event-ID replays missed events emitted while disconnected in exact seq order', () => {
  closeAllAgentChatSseClients();
  resetAgentChatSseReplayBuffer();

  try {
    // 1. Initial client connects and records its ready event id
    const initial = createMockSseConnection();
    const initialFrames = initial.getFrames();
    assert.equal(initialFrames.length, 1);
    assert.equal(initialFrames[0].event, 'ready');
    assert.equal(initialFrames[0].retry, 3000);
    assert.equal(initialFrames[0].data.connected, true);
    assert.equal(initialFrames[0].data.replayed, 0);
    assert.equal(initialFrames[0].data.resyncRequired, false);
    const lastSeenId = initialFrames[0].id;
    assert.ok(Number.isInteger(lastSeenId) && lastSeenId > 0);

    // 2. Client disconnects -> 0 connected clients
    initial.disconnect();
    assert.equal(getAgentChatSseClientCount(), 0);

    // 3. Emit 3 domain events while disconnected: return 0 delivered, but buffered
    assert.equal(emitAgentChatEvent('room_updated', { roomId: 'room-a', action: 'updated' }), 0);
    assert.equal(emitAgentChatEvent('message_created', { roomId: 'room-a', messageId: 'msg-1' }), 0);
    assert.equal(emitAgentChatEvent('schedules_changed', { unreadResultsCount: 2 }), 0);

    // 4. New client reconnects with Last-Event-ID header
    const reconnected = createMockSseConnection({
      headers: { 'last-event-id': String(lastSeenId) },
    });
    const frames = reconnected.getFrames();
    assert.equal(frames.length, 4);

    assert.equal(frames[0].event, 'ready');
    assert.equal(frames[0].data.connected, true);
    assert.equal(frames[0].data.replayed, 3);
    assert.equal(frames[0].data.resyncRequired, false);

    assert.equal(frames[1].event, 'room_updated');
    assert.equal(frames[1].data.roomId, 'room-a');
    assert.equal(frames[2].event, 'message_created');
    assert.equal(frames[2].data.messageId, 'msg-1');
    assert.equal(frames[3].event, 'schedules_changed');
    assert.equal(frames[3].data.unreadResultsCount, 2);

    // Strictly ascending original seq order, all > lastSeenId
    assert.ok(frames[1].id > lastSeenId);
    assert.ok(frames[2].id > frames[1].id);
    assert.ok(frames[3].id > frames[2].id);

    // 5. Query param fallback (?lastEventId=) also works when header is absent
    const queryReconnect = createMockSseConnection({
      headers: {},
      url: `/api/agent-chat/events?lastEventId=${frames[1].id}`,
    });
    const qFrames = queryReconnect.getFrames();
    assert.equal(qFrames.length, 3);
    assert.equal(qFrames[0].event, 'ready');
    assert.equal(qFrames[0].data.replayed, 2);
    assert.equal(qFrames[0].data.resyncRequired, false);
    assert.equal(qFrames[1].event, 'message_created');
    assert.equal(qFrames[2].event, 'schedules_changed');
  } finally {
    closeAllAgentChatSseClients();
  }
});

test('SSE handles missing Last-Event-ID and headerless mock req safely without replaying history', () => {
  closeAllAgentChatSseClients();
  resetAgentChatSseReplayBuffer();

  try {
    assert.equal(emitAgentChatEvent('room_updated', { roomId: 'room-history-1' }), 0);
    assert.equal(emitAgentChatEvent('message_created', { roomId: 'room-history-1', messageId: 'msg-h1' }), 0);

    // Client without Last-Event-ID header
    const fresh = createMockSseConnection({ headers: {} });
    const freshFrames = fresh.getFrames();
    assert.equal(freshFrames.length, 1);
    assert.equal(freshFrames[0].event, 'ready');
    assert.equal(freshFrames[0].data.replayed, 0);
    assert.equal(freshFrames[0].data.resyncRequired, false);

    // Headerless & URL-less mock req (as used by tests/p0-speedup.test.mjs)
    const minimal = createMockSseConnection({ includeHeaders: false });
    const minimalFrames = minimal.getFrames();
    assert.equal(minimalFrames.length, 1);
    assert.equal(minimalFrames[0].event, 'ready');
    assert.equal(minimalFrames[0].data.connected, true);
    assert.equal(minimalFrames[0].data.replayed, 0);
    assert.equal(minimalFrames[0].data.resyncRequired, false);
  } finally {
    closeAllAgentChatSseClients();
  }
});

test('SSE ring buffer caps at MAX_REPLAY_BUFFER (200) and signals resyncRequired when Last-Event-ID is too old', () => {
  closeAllAgentChatSseClients();
  resetAgentChatSseReplayBuffer();

  try {
    assert.equal(MAX_REPLAY_BUFFER, 200);
    const initial = createMockSseConnection();
    const staleId = initial.getFrames()[0].id;
    initial.disconnect();

    const totalEmitted = MAX_REPLAY_BUFFER + 25;
    for (let i = 1; i <= totalEmitted; i += 1) {
      emitAgentChatEvent('room_updated', { roomId: `room-${i}`, idx: i });
    }

    const reconnected = createMockSseConnection({
      headers: { 'last-event-id': String(staleId) },
    });
    const frames = reconnected.getFrames();
    assert.equal(frames.length, 1 + MAX_REPLAY_BUFFER);
    assert.equal(frames[0].event, 'ready');
    assert.equal(frames[0].data.replayed, MAX_REPLAY_BUFFER);
    assert.equal(frames[0].data.resyncRequired, true);

    // Only the latest MAX_REPLAY_BUFFER events remain (idx 26..225)
    assert.equal(frames[1].data.idx, 26);
    assert.equal(frames[frames.length - 1].data.idx, totalEmitted);
  } finally {
    closeAllAgentChatSseClients();
  }
});

test('High-frequency message_delta events do not evict critical domain events from the replay buffer', () => {
  closeAllAgentChatSseClients();
  resetAgentChatSseReplayBuffer();

  try {
    const initial = createMockSseConnection();
    const cursorId = initial.getFrames()[0].id;
    initial.disconnect();

    // Critical event before delta flood
    emitAgentChatEvent('room_updated', { roomId: 'room-critical', stage: 'before-deltas' });

    // Flood 260 message_delta chunks while another observer is online (and while offline)
    const observer = createMockSseConnection();
    for (let i = 1; i <= 150; i += 1) {
      emitAgentChatEvent('message_delta', { roomId: 'room-critical', messageId: 'm1', delta: `chunk-${i}` });
    }
    observer.disconnect();
    for (let i = 151; i <= 260; i += 1) {
      assert.equal(
        emitAgentChatEvent('message_delta', { roomId: 'room-critical', messageId: 'm1', delta: `chunk-${i}` }),
        0
      );
    }

    // Critical completion event after delta flood
    emitAgentChatEvent('message_updated', { roomId: 'room-critical', messageId: 'm1', status: 'completed' });

    const reconnected = createMockSseConnection({
      headers: { 'last-event-id': String(cursorId) },
    });
    const frames = reconnected.getFrames();
    assert.equal(frames.length, 3);
    assert.equal(frames[0].event, 'ready');
    assert.equal(frames[0].data.replayed, 2);
    assert.equal(frames[0].data.resyncRequired, false);
    assert.equal(frames[1].event, 'room_updated');
    assert.equal(frames[1].data.stage, 'before-deltas');
    assert.equal(frames[2].event, 'message_updated');
    assert.equal(frames[2].data.status, 'completed');
  } finally {
    closeAllAgentChatSseClients();
  }
});

test('public/js/api.js and public/js/app.js pass syntax checks, expose AbortSignal/isAbort handling, and handle resyncRequired', async () => {
  const apiPath = path.join(REPO_ROOT, 'public', 'js', 'api.js');
  const appPath = path.join(REPO_ROOT, 'public', 'js', 'app.js');

  // 1. node --check syntax validation
  execFileSync(process.execPath, ['--check', apiPath], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', appPath], { stdio: 'pipe' });

  // 2. Source contract assertions
  const apiSrc = fs.readFileSync(apiPath, 'utf8');
  assert.match(apiSrc, /opts\?\.signal/);
  assert.match(apiSrc, /isAbort\s*=\s*true/);
  assert.match(apiSrc, /name\s*=\s*['"]AbortError['"]/);

  const appSrc = fs.readFileSync(appPath, 'utf8');
  assert.match(appSrc, /resyncRequired/);
  assert.match(appSrc, /refreshUnreadRoomsSummary/);
  assert.match(appSrc, /scheduleDebouncedNotifRefresh/);

  // 3. Runtime verification of public/js/api.js AbortSignal pass-through & AbortError classification
  const apiMod = await import(pathToFileURL(apiPath).href);
  const origFetch = globalThis.fetch;
  try {
    const seenCalls = [];
    globalThis.fetch = async (reqPath, init) => {
      seenCalls.push({ reqPath, init });
      if (init?.signal?.aborted) {
        const e = new Error('The operation was aborted.');
        e.name = 'AbortError';
        throw e;
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ ok: true, method: init.method }),
      };
    };

    const ctrl = new AbortController();
    const okRes = await apiMod.apiGet('/api/test-ok', { signal: ctrl.signal });
    assert.equal(okRes.ok, true);
    assert.equal(seenCalls[0].init.signal, ctrl.signal);

    // Backward-compatible apiDelete(path, body) still sends JSON body
    await apiMod.apiDelete('/api/test-del-body', { purge: true });
    assert.equal(seenCalls[1].init.method, 'DELETE');
    assert.equal(seenCalls[1].init.body, JSON.stringify({ purge: true }));

    // apiDelete(path, { signal }) passes AbortSignal cleanly without body
    const delCtrl = new AbortController();
    await apiMod.apiDelete('/api/test-del-opt', { signal: delCtrl.signal });
    assert.equal(seenCalls[2].init.signal, delCtrl.signal);
    assert.equal(seenCalls[2].init.body, undefined);

    // Aborted request throws AbortError with isAbort=true, status=0, NOT network failure message
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await assert.rejects(
      () => apiMod.apiPost('/api/test-abort', { hello: 1 }, { signal: abortCtrl.signal }),
      (err) => {
        assert.equal(err.name, 'AbortError');
        assert.equal(err.isAbort, true);
        assert.equal(err.status, 0);
        assert.doesNotMatch(err.message, /无法连接到 Kuro Hub 服务/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
