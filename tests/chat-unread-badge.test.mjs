import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  ASSISTANT_ROOM_ID,
  computeServerTotalUnreadCount,
  isRoomExcludedFromChatUnread,
} from '../server/routes/agent-chat.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  ensureAssistantInboxRoom,
} from '../server/lib/proactive-assistant.mjs';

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
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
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
        res.on('end', () => {
          closed = true;
        });
        res.on('close', () => {
          closed = true;
        });

        resolve({
          status: res.statusCode,
          events,
          waitForEvent(pred, timeoutMs = 4000) {
            const existing = events.find(pred);
            if (existing) return Promise.resolve(existing);
            return new Promise((resEv, rejEv) => {
              const timer = setTimeout(() => {
                rejEv(
                  new Error(`Timed out waiting for SSE event (got ${events.map((e) => e.event).join(', ')})`)
                );
              }, timeoutMs);
              waiters.push({ pred, resolve: resEv, timer });
            });
          },
          close() {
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test('computeServerTotalUnreadCount excludes room-chief-inbox, inbox_task, subagent, and archived rooms', () => {
  const sampleRooms = [
    { id: ASSISTANT_ROOM_ID, kind: 'assistant', origin: 'system', archived: false, unreadCount: 2 },
    { id: 'room-ch-1', kind: 'channel', origin: 'manual', archived: false, unreadCount: 3 },
    { id: 'room-dm-dev', kind: 'dm', origin: 'dm', archived: false, unreadCount: 1 },
    // Hidden/excluded rooms that must NEVER inflate the topbar Chat unread pill:
    { id: ASSISTANT_INBOX_ROOM_ID, kind: 'assistant', origin: 'inbox', archived: false, unreadCount: 29 },
    { id: 'room-inbox-task-1', kind: 'assistant', origin: 'inbox_task', isInboxBound: true, archived: false, unreadCount: 7 },
    { id: 'room-inbox-sg', kind: 'assistant', origin: 'session', sessionGroupId: ASSISTANT_INBOX_ROOM_ID, archived: false, unreadCount: 4 },
    { id: 'room-sub-1', kind: 'subagent', origin: 'subagent', archived: false, unreadCount: 5 },
    { id: 'room-arch-1', kind: 'channel', origin: 'manual', archived: true, unreadCount: 11 },
  ];

  assert.equal(isRoomExcludedFromChatUnread(sampleRooms[0]), false);
  assert.equal(isRoomExcludedFromChatUnread(sampleRooms[3]), true);
  assert.equal(isRoomExcludedFromChatUnread(sampleRooms[4]), true);
  assert.equal(isRoomExcludedFromChatUnread(sampleRooms[5]), true);
  assert.equal(isRoomExcludedFromChatUnread(sampleRooms[6]), true);
  assert.equal(isRoomExcludedFromChatUnread(sampleRooms[7]), true);

  assert.equal(computeServerTotalUnreadCount(sampleRooms), 6);
});

test('E2E: room-chief-inbox messages do not inflate totalUnreadCount, and mark-read broadcasts self-describing SSE read receipts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-unread-badge-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });
  const { port } = await app.start();
  let sse = null;
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // Initialize agent-chat tables first
    const initBoot = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(initBoot.status, 200);

    // Seed room-chief-inbox with unread proactive completed agent messages (simulating the stuck "29" scenario)
    const inboxId = ensureAssistantInboxRoom(app.db);
    assert.equal(inboxId, ASSISTANT_INBOX_ROOM_ID);
    const ts = new Date().toISOString();
    const insertInboxMsg = app.db.db.prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', 1, ?, 'completed', '', 'null', 'proactive', '', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
    `);
    for (let i = 1; i <= 5; i += 1) {
      insertInboxMsg.run(`msg-inbox-proactive-${i}`, ASSISTANT_INBOX_ROOM_ID, `主动播报 #${i}`, ts, ts);
    }

    // Both /rooms and /bootstrap must report totalUnreadCount === 0 despite 5 unread rows in room-chief-inbox
    const roomsBefore = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsBefore.status, 200);
    assert.equal(roomsBefore.json.totalUnreadCount, 0);

    const bootBefore = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(bootBefore.status, 200);
    assert.equal(bootBefore.json.totalUnreadCount, 0);

    // Connect SSE stream
    sse = await openSseClient(port, cookie);
    assert.equal(sse.status, 200);
    await sse.waitForEvent((e) => e.event === 'ready');

    // Create a channel and trigger an async agent reply
    const chRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: { name: '实时未读验证群', memberRoleIds: ['chief', 'developer'] },
    });
    assert.equal(chRes.status, 201);
    const chId = chRes.json.room.id;

    await sleep(15);
    const sendRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/messages`,
      headers: authHeaders,
      body: { content: '@developer 汇报一下状态' },
    });
    assert.equal(sendRes.status, 201);

    // Wait for completion SSE event
    await sse.waitForEvent(
      (e) =>
        e.event === 'message_updated' &&
        e.data?.roomId === chId &&
        (e.data?.status === 'completed' || e.data?.status === 'failed'),
      5000
    );

    const roomsAfterMsg = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsAfterMsg.status, 200);
    const chAfter = roomsAfterMsg.json.rooms.find((r) => r.id === chId);
    assert.ok(chAfter && chAfter.unreadCount >= 1);
    assert.equal(roomsAfterMsg.json.totalUnreadCount, chAfter.unreadCount);

    // Mark room as read via POST /read and assert SSE emits unreadCount: 0 + lastReadAt
    const readRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/read`,
      headers: authHeaders,
    });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.json.unreadCount, 0);

    const readRoomEv = await sse.waitForEvent(
      (e) => e.event === 'room_updated' && e.data?.roomId === chId && e.data?.action === 'read',
      3000
    );
    assert.equal(readRoomEv.data.unreadCount, 0);
    assert.ok(typeof readRoomEv.data.lastReadAt === 'string' && readRoomEv.data.lastReadAt.length > 0);

    const readRoomsChangedEv = await sse.waitForEvent(
      (e) => e.event === 'rooms_changed' && e.data?.roomId === chId && e.data?.action === 'read',
      3000
    );
    assert.equal(readRoomsChangedEv.data.unreadCount, 0);

    const roomsAfterRead = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsAfterRead.status, 200);
    assert.equal(roomsAfterRead.json.totalUnreadCount, 0);
  } finally {
    if (sse) sse.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Frontend app.js unread badge contract: excludes inbox rooms, updates optimistically on SSE, prevents debounce starvation, and marks assistant drawer read', () => {
  const appPath = path.resolve(process.cwd(), 'public/js/app.js');
  const src = fs.readFileSync(appPath, 'utf8');

  // 1. Excludes inbox room & respects drawer visibility in computeTotalUnreadCount
  assert.match(src, /function isRoomExcludedFromUnread\(room\)\s*\{[\s\S]*isInboxRoom\(room\)[\s\S]*isInboxBoundTaskRoom\(room\)/);
  assert.match(src, /function computeTotalUnreadCount[\s\S]*isRoomExcludedFromUnread\(r\)[\s\S]*isDrawerVisible && r\.id === ASSISTANT_ROOM_ID/);

  // 2. Non-starving SSE unread refresh + immediate optimistic patches for read / delete / archive / terminal replies
  assert.match(src, /function scheduleDebouncedUnreadRefresh\(\{ urgent = false \} = \{\}\)/);
  assert.match(src, /payload\.action === 'read' \|\| hasExplicitUnread \|\| hasArchivedFlag/);
  assert.match(src, /evType === 'rooms_changed' \|\| evType === 'message_deleted'/);
  assert.match(src, /sseCountedUnreadMsgIds/);

  // 3. Epoch guard & channels-sync propagation in refreshUnreadRoomsSummary
  assert.match(src, /if \(reqEpoch !== unreadRoomsSyncEpoch\)/);
  assert.match(src, /detail: \{ rooms: nextList, source: 'shell', unreadSync: true \}/);

  // 4. Floating Assistant Drawer marks ASSISTANT_ROOM_ID read
  assert.match(src, /const shouldMarkDrawerRead = adOpen && document\.visibilityState === 'visible'/);
  assert.match(src, /const qs = shouldMarkDrawerRead \? '\?markRead=1' : ''/);
});
