import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  ASSISTANT_ROOM_ID,
  isSubagentRecentlyDeleted,
  markSubagentDeleted,
  syncObservedAcpSubagents,
} from '../server/routes/agent-chat.mjs';
import { executeSessionTool } from '../server/lib/session-tools.mjs';
import { deleteLinkedTrackingResources } from '../server/lib/inbox-aggregator.mjs';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type'] && typeof body === 'object' && !Buffer.isBuffer(body)) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-json
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const loginRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(loginRes.status, 200);
  const cookies = Array.isArray(loginRes.headers['set-cookie'])
    ? loginRes.headers['set-cookie']
    : [loginRes.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => String(c).startsWith('homenet_session='));
  assert.ok(sess, 'expected homenet_session cookie');
  return String(sess).split(';')[0];
}

function openSseClient(port, cookieHeader) {
  return new Promise((resolve, reject) => {
    const events = [];
    const waiters = [];
    let buffer = '';
    let closed = false;

    const notifyWaiters = () => {
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        const found = events.find(w.pred);
        if (found) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(found);
        }
      }
    };

    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: '/api/agent-chat/events',
        headers: {
          Accept: 'text/event-stream',
          Cookie: cookieHeader,
        },
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx = buffer.indexOf('\n\n');
          while (idx >= 0) {
            const rawBlock = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const lines = rawBlock.split(/\r?\n/);
            let evName = 'message';
            const dataLines = [];
            for (const line of lines) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              let parsed = null;
              try {
                parsed = JSON.parse(dataLines.join('\n'));
              } catch {
                parsed = dataLines.join('\n');
              }
              events.push({ event: evName, data: parsed });
              notifyWaiters();
            }
            idx = buffer.indexOf('\n\n');
          }
        });
        resolve({
          events,
          waitFor(pred, timeoutMs = 4000) {
            const existing = events.find(pred);
            if (existing) return Promise.resolve(existing);
            return new Promise((resWait, rejWait) => {
              const timer = setTimeout(() => {
                const pos = waiters.findIndex((w) => w.timer === timer);
                if (pos >= 0) waiters.splice(pos, 1);
                rejWait(new Error(`Timed out waiting for SSE event (got ${events.length} events)`));
              }, timeoutMs);
              waiters.push({ pred, resolve: resWait, timer });
            });
          },
          close() {
            if (closed) return;
            closed = true;
            req.destroy();
          },
        });
      }
    );
    req.on('error', (err) => {
      if (!closed) reject(err);
    });
    req.end();
  });
}

function createTestApp(dir) {
  return createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });
}

test('Session delete API removes session from /sessions & /rooms, broadcasts room_deleted with deletedSubagentIds, and repeats 404', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-sess-del-'));
  const app = createTestApp(dir);
  const { port } = await app.start();
  t.after(async () => {
    await app.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cookie = await loginSession(port);
  const sse = await openSseClient(port, cookie);
  t.after(() => sse.close());
  await sse.waitFor((e) => e.event === 'ready');

  // 1. Create a new assistant session
  const createRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/sessions',
    headers: { Cookie: cookie },
    body: { kind: 'assistant', name: '待删除测试会话' },
  });
  assert.equal(createRes.status, 201);
  const sessionId = createRes.json?.room?.id;
  assert.ok(sessionId, 'expected created session id');

  // 2. Verify it appears in /api/agent-chat/sessions and /api/agent-chat/rooms
  const sessionsBefore = await sendHttp(port, {
    method: 'GET',
    path: `/api/agent-chat/sessions?groupId=${encodeURIComponent(ASSISTANT_ROOM_ID)}&includeArchived=1`,
    headers: { Cookie: cookie },
  });
  assert.equal(sessionsBefore.status, 200);
  assert.ok(
    sessionsBefore.json.sessions.some((s) => s.id === sessionId),
    'created session should exist in /api/agent-chat/sessions'
  );

  const roomsBefore = await sendHttp(port, {
    method: 'GET',
    path: '/api/agent-chat/rooms',
    headers: { Cookie: cookie },
  });
  assert.equal(roomsBefore.status, 200);
  assert.ok(
    roomsBefore.json.rooms.some((r) => r.id === sessionId),
    'created session should exist in /api/agent-chat/rooms'
  );

  // 3. Delete the session
  const delRes = await sendHttp(port, {
    method: 'DELETE',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sessionId)}`,
    headers: { Cookie: cookie },
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.json?.ok, true);
  assert.equal(delRes.json?.deletedId, sessionId);
  assert.ok(Array.isArray(delRes.json?.deletedSubagentIds));

  // Verify room_deleted SSE event carries roomId & deletedSubagentIds
  const delEvent = await sse.waitFor((e) => e.event === 'room_deleted' && e.data?.roomId === sessionId);
  assert.equal(delEvent.data.action, 'deleted');
  assert.ok(Array.isArray(delEvent.data.deletedSubagentIds));

  // 4. Verify it is gone from both /sessions and /rooms
  const sessionsAfter = await sendHttp(port, {
    method: 'GET',
    path: `/api/agent-chat/sessions?groupId=${encodeURIComponent(ASSISTANT_ROOM_ID)}&includeArchived=1`,
    headers: { Cookie: cookie },
  });
  assert.equal(sessionsAfter.status, 200);
  assert.equal(
    sessionsAfter.json.sessions.some((s) => s.id === sessionId),
    false,
    'deleted session must not remain in /api/agent-chat/sessions'
  );
  assert.equal(
    sessionsAfter.json.active.some((s) => s.id === sessionId),
    false,
    'deleted session must not remain in active list'
  );
  assert.equal(
    sessionsAfter.json.archived.some((s) => s.id === sessionId),
    false,
    'deleted session must not remain in archived list'
  );

  const roomsAfter = await sendHttp(port, {
    method: 'GET',
    path: '/api/agent-chat/rooms',
    headers: { Cookie: cookie },
  });
  assert.equal(roomsAfter.status, 200);
  assert.equal(
    roomsAfter.json.rooms.some((r) => r.id === sessionId),
    false,
    'deleted session must not remain in /api/agent-chat/rooms'
  );

  // 5. Repeat DELETE returns 404
  const delAgainRes = await sendHttp(port, {
    method: 'DELETE',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sessionId)}`,
    headers: { Cookie: cookie },
  });
  assert.equal(delAgainRes.status, 404);
});

test('PATCH archive and session-tools archive broadcast archived boolean in SSE events', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-sess-arch-'));
  const app = createTestApp(dir);
  const { port } = await app.start();
  t.after(async () => {
    await app.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cookie = await loginSession(port);
  const sse = await openSseClient(port, cookie);
  t.after(() => sse.close());
  await sse.waitFor((e) => e.event === 'ready');

  const createRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/sessions',
    headers: { Cookie: cookie },
    body: { kind: 'assistant', name: '归档测试会话' },
  });
  assert.equal(createRes.status, 201);
  const sessionId = createRes.json?.room?.id;

  // PATCH archived: true
  const patchRes = await sendHttp(port, {
    method: 'PATCH',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sessionId)}`,
    headers: { Cookie: cookie },
    body: { archived: true },
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.json?.room?.archived, true);

  const archEv = await sse.waitFor(
    (e) => e.event === 'room_updated' && e.data?.roomId === sessionId && e.data?.archived === true
  );
  assert.equal(archEv.data.archived, true);

  const changedEv = await sse.waitFor(
    (e) => e.event === 'rooms_changed' && e.data?.roomId === sessionId && e.data?.archived === true
  );
  assert.equal(changedEv.data.archived, true);

  // Also test session-tools archive broadcast directly
  const createRes2 = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/sessions',
    headers: { Cookie: cookie },
    body: { kind: 'assistant', name: '工具归档测试会话' },
  });
  assert.equal(createRes2.status, 201);
  const sessionId2 = createRes2.json?.room?.id;

  const emitted = [];
  const toolRes = await executeSessionTool({
    db: app.db,
    callerRoom: { id: ASSISTANT_ROOM_ID, kind: 'assistant', defaultRoleId: 'chief' },
    callerRole: { id: 'chief', name: '小黑' },
    callerScope: 'all',
    toolName: 'session_manage',
    args: { action: 'archive', roomId: sessionId2 },
    emitEvent: (type, payload) => emitted.push({ type, payload }),
  });
  assert.equal(toolRes.ok, true);
  assert.equal(toolRes.archived, true);
  const ru = emitted.find((e) => e.type === 'room_updated');
  const rc = emitted.find((e) => e.type === 'rooms_changed');
  assert.equal(ru?.payload?.archived, true);
  assert.equal(rc?.payload?.archived, true);
});

test('syncObservedAcpSubagents does not resurrect a recently deleted observed subagent & inbox hard-delete emits room_deleted', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-sub-resurrect-'));
  const app = createTestApp(dir);
  const { port } = await app.start();
  t.after(async () => {
    await app.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cookie = await loginSession(port);
  const sse = await openSseClient(port, cookie);
  t.after(() => sse.close());
  await sse.waitFor((e) => e.event === 'ready');

  const events = [
    {
      tool: 'invoke_subagent',
      callId: 'call-ext-42',
      role: 'Explorer',
      detail: 'Check logs',
      status: 'running',
    },
  ];
  const createdSubs = syncObservedAcpSubagents(app.db, {
    parentRoomId: ASSISTANT_ROOM_ID,
    parentMessageId: 'msg-parent-1',
    dshTaskId: 'dsh-task-1',
    events,
  });
  assert.equal(createdSubs.length, 1);
  const subId = createdSubs[0].id;
  assert.ok(subId.startsWith('room-acp-'));

  // Delete via HTTP DELETE
  const delRes = await sendHttp(port, {
    method: 'DELETE',
    path: `/api/agent-chat/rooms/${encodeURIComponent(subId)}`,
    headers: { Cookie: cookie },
  });
  assert.equal(delRes.status, 200);
  assert.equal(isSubagentRecentlyDeleted(subId), true);

  // Re-syncing the same ACP observed events must NOT resurrect the deleted subagent
  const resynced = syncObservedAcpSubagents(app.db, {
    parentRoomId: ASSISTANT_ROOM_ID,
    parentMessageId: 'msg-parent-1',
    dshTaskId: 'dsh-task-1',
    events,
  });
  assert.equal(resynced.length, 0, 'deleted observed subagent must not be resurrected');
  const rowAfter = app.db.db.prepare('SELECT id FROM agent_chat_rooms WHERE id = ?').get(subId);
  assert.equal(rowAfter, undefined);

  // Smoke-check markSubagentDeleted helper directly
  markSubagentDeleted('room-acp-manual-check', 5000);
  assert.equal(isSubagentRecentlyDeleted('room-acp-manual-check'), true);

  // Verify deleteLinkedTrackingResources emits room_deleted when deleting a room
  const createInboxRoom = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/sessions',
    headers: { Cookie: cookie },
    body: { kind: 'assistant', name: '收件箱关联房间' },
  });
  assert.equal(createInboxRoom.status, 201);
  const inboxLinkedRoomId = createInboxRoom.json.room.id;
  app.db.db
    .prepare("UPDATE agent_chat_rooms SET origin = 'inbox_task' WHERE id = ?")
    .run(inboxLinkedRoomId);
  const delLinkedRes = deleteLinkedTrackingResources(app.db, {
    itemKey: 'test:item:1',
    linkedRoomId: inboxLinkedRoomId,
  });
  assert.ok(delLinkedRes.deletedRoomIds.includes(inboxLinkedRoomId));
  const inboxDelEv = await sse.waitFor(
    (e) => e.event === 'room_deleted' && e.data?.roomId === inboxLinkedRoomId
  );
  assert.equal(inboxDelEv.data.action, 'deleted');
});

test('Frontend session-delete & SSE contracts prevent stale ghost sessions in agent-chat.js and app.js', () => {
  const agentChatSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'public/js/views/agent-chat.js'),
    'utf8'
  );
  const appJsSrc = fs.readFileSync(path.join(REPO_ROOT, 'public/js/app.js'), 'utf8');

  // 1. pruneDeletedRoomLocally cleans rooms, sessionPopData, SWR cache, and subagentsByParent
  const pruneStart = agentChatSrc.indexOf('function pruneDeletedRoomLocally(');
  assert.ok(pruneStart >= 0, 'pruneDeletedRoomLocally helper must exist');
  const pruneSnippet = agentChatSrc.slice(pruneStart, pruneStart + 3600);
  assert.match(pruneSnippet, /sessionPopData\.active/);
  assert.match(pruneSnippet, /sessionPopData\.archived/);
  assert.match(pruneSnippet, /sessionPopData\.sessions/);
  assert.match(pruneSnippet, /__acHubSwrCache\?\.bootstrap/);
  assert.match(pruneSnippet, /subagentsByParent\.delete/);

  // 2. handleDeleteSession closes popover before confirmAction, prunes locally, handles 404 ghost cleanup,
  //    and does NOT gate session list refresh behind `if (sessionPopOpen)`
  const delStart = agentChatSrc.indexOf('async function handleDeleteSession(');
  assert.ok(delStart >= 0, 'handleDeleteSession must exist');
  const delSnippet = agentChatSrc.slice(delStart, delStart + 3200);
  const closePopIdx = delSnippet.indexOf('if (sessionPopOpen)');
  const confirmIdx = delSnippet.indexOf('confirmAction(');
  assert.ok(closePopIdx >= 0 && closePopIdx < confirmIdx, 'sessionPopOpen must be closed before confirmAction');
  assert.match(delSnippet, /pruneDeletedRoomLocally\(sessionId/);
  assert.match(delSnippet, /isRoomNotFoundError\(err\)/);
  assert.match(delSnippet, /shouldRefreshCurrentGroupSessions\(\)/);
  assert.doesNotMatch(
    delSnippet,
    /if\s*\(\s*sessionPopOpen\s*\)\s*\{\s*await\s+fetchSessionsForCurrentGroup/,
    'handleDeleteSession must not gate fetchSessionsForCurrentGroup behind if (sessionPopOpen)'
  );

  // 3. subagent_updated archived takes removal branch & upsertSubagentRoom guards archived
  const subSseIdx = agentChatSrc.indexOf("ev.type === 'subagent_updated'");
  assert.ok(subSseIdx >= 0);
  const subSseSnippet = agentChatSrc.slice(subSseIdx, subSseIdx + 1200);
  assert.match(subSseSnippet, /action === 'archived'/);
  assert.match(subSseSnippet, /ev\.subagent\?\.archived/);
  assert.match(subSseSnippet, /removeSubagentRoom\(subId,\s*parentId\)/);

  const upsertSubIdx = agentChatSrc.indexOf('function upsertSubagentRoom(');
  assert.ok(upsertSubIdx >= 0);
  const upsertSubSnippet = agentChatSrc.slice(upsertSubIdx, upsertSubIdx + 700);
  assert.match(upsertSubSnippet, /norm\.archived[\s\S]*removeSubagentRoom/);

  // 4. room_deleted prunes locally BEFORE activeRoomId branch
  const roomDelIdx = agentChatSrc.indexOf("if (ev.type === 'room_deleted'");
  assert.ok(roomDelIdx >= 0);
  const roomDelSnippet = agentChatSrc.slice(roomDelIdx, roomDelIdx + 1400);
  const pruneBeforeActive = roomDelSnippet.indexOf('pruneDeletedRoomLocally(');
  const activeBranch = roomDelSnippet.indexOf('if (delRoomId && delRoomId === activeRoomId)');
  assert.ok(
    pruneBeforeActive >= 0 && activeBranch >= 0 && pruneBeforeActive < activeBranch,
    'room_deleted must prune locally before checking activeRoomId'
  );

  // 5. onExternalChannelsSync filters deletedRoomId from preservedArchived
  const extSyncIdx = agentChatSrc.indexOf('const onExternalChannelsSync =');
  assert.ok(extSyncIdx >= 0);
  const extSyncSnippet = agentChatSrc.slice(extSyncIdx, extSyncIdx + 1200);
  assert.match(extSyncSnippet, /pruneDeletedRoomLocally\(deletedId/);
  assert.match(extSyncSnippet, /preservedArchived[\s\S]*r\.id !== deletedId/);

  // 6. app.js guards activeArchived with isRecentlyDeletedRoom & sends deletedRoomId on close-dm
  assert.match(appJsSrc, /!isRecentlyDeletedRoom\(r\.id\)/);
  assert.match(appJsSrc, /deletedRoomId:\s*dmRoomId/);
});
