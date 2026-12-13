import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import { buildDotReportPayload } from '../server/lib/dot-report.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  ensureAssistantInboxRoom,
  ensureNotificationSchema,
  forkNotificationSession,
  listAssistantNotifications,
  openNotificationSession,
} from '../server/lib/assistant-notifications.mjs';
import {
  ASSISTANT_ROOM_ID,
  clearProactiveTimers,
  createConcern,
  enqueueProactiveEvent,
  ensureProactiveSchema,
  flushDeferredDndEvents,
  postProactiveAssistantMessage,
} from '../server/lib/proactive-assistant.mjs';
import { handleProactiveRoutes } from '../server/routes/proactive.mjs';
import { ensureAgentChatSchema, handleAgentChatRoutes } from '../server/routes/agent-chat.mjs';

function createTempDb(prefix = 'kuro-inbox-wb-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const db = new HubDatabase({
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    demoMode: false,
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
  });
  ensureProactiveSchema(db);
  ensureAgentChatSchema(db);
  ensureNotificationSchema(db);
  return {
    dir,
    db,
    cleanup() {
      clearProactiveTimers();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function sendHttp(port, { method = 'GET', path: reqPath = '/', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Connection: 'close' };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // ignore
        }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('dotReport.items[]: produces stable itemKey, triageLevel, and contextual prompt', () => {
  const inputItems = [
    {
      source: 'infra',
      summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      severity: 'high',
      occurredAt: '2026-12-05T17:40:16.000Z',
    },
    {
      source: 'gmail',
      summary: 'billing@cloudflare.com: 域名续费提醒',
      severity: 'medium',
      occurredAt: '2026-12-05T19:10:00.000Z',
    },
    {
      source: 'notes',
      summary: '周末整理家庭书架',
      severity: 'info',
      occurredAt: '2026-12-05T20:00:00.000Z',
    },
  ];

  const r1 = buildDotReportPayload({ kind: 'dnd_wakeup_flush', source: 'dnd', items: inputItems });
  const r2 = buildDotReportPayload({ kind: 'dnd_wakeup_flush', source: 'dnd', items: inputItems });

  assert.equal(r1.items.length, 3);
  assert.equal(r1.items[0].itemKey, r2.items[0].itemKey, 'itemKey must be deterministic');
  assert.ok(r1.items[0].itemKey.startsWith('item-'));
  assert.equal(r1.items[0].triageLevel, 'action_required');
  assert.ok(r1.items[0].prompt.includes('kuro.lab.example.com'));

  assert.equal(r1.items[1].triageLevel, 'alert');
  assert.ok(r1.items[1].prompt.includes('邮件'));

  assert.equal(r1.items[2].triageLevel, 'notice');
  assert.ok(r1.items[2].prompt.length > 0);
});

test('Single fixed inbox (room-chief-inbox): proactive pushes & bell clicks never spawn room-chief-s-* and deduplicate cards', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // 1. postProactiveAssistantMessage defaults to room-chief-inbox, keeping room-assistant-main clean
    const pushed = postProactiveAssistantMessage(db, { content: '测试主动推送到统一收件箱' });
    assert.equal(pushed.roomId, ASSISTANT_INBOX_ROOM_ID);

    const mainRoomMsgs = db.db
      .prepare('SELECT * FROM agent_chat_messages WHERE room_id = ?')
      .all(ASSISTANT_ROOM_ID);
    assert.equal(mainRoomMsgs.length, 0, 'room-assistant-main must remain clean');

    const inboxRoom = db.db
      .prepare('SELECT * FROM agent_chat_rooms WHERE id = ?')
      .get(ASSISTANT_INBOX_ROOM_ID);
    assert.ok(inboxRoom);
    assert.equal(inboxRoom.name, '动态与告警流');
    assert.equal(inboxRoom.origin, 'inbox');
    assert.equal(inboxRoom.kind, 'assistant');
    assert.equal(Number(inboxRoom.pinned), 1);
    assert.equal(inboxRoom.parent_room_id, ASSISTANT_ROOM_ID);

    // 2. Seed two distinct notifications and click both via openNotificationSession
    const ts = new Date(Date.now() - 60_000).toISOString();
    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, created_at, processed_at
        ) VALUES
          ('aevt_inb_1', 'infra', 'h1', 'k1', '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com', 88, '[]', 'notified', '反代 502 告警', 'rule_heuristic', ?, ?),
          ('aevt_inb_2', 'gmail', 'g1', 'k2', 'billing@cloudflare.com: 域名续费提醒', 78, '[]', 'notified', '账单续费关注', 'rule_heuristic', ?, ?)`
      )
      .run(ts, ts, ts, ts);

    const list = listAssistantNotifications(db, { includeRead: true });
    const n1 = list.items.find((i) => i.source === 'infra');
    const n2 = list.items.find((i) => i.source === 'gmail');
    assert.ok(n1 && n2);

    const open1 = openNotificationSession(db, { key: n1.key }, 'admin');
    assert.equal(open1.roomId, ASSISTANT_INBOX_ROOM_ID);
    assert.equal(open1.created, true);
    assert.equal(open1.reused, false);
    assert.ok(open1.messageId);

    const open2 = openNotificationSession(db, { key: n2.key }, 'admin');
    assert.equal(open2.roomId, ASSISTANT_INBOX_ROOM_ID);
    assert.equal(open2.created, true);
    assert.equal(open2.reused, false);
    assert.notEqual(open2.messageId, open1.messageId);

    // 3. Re-clicking n1 MUST reuse existing messageId without duplicating the card
    const open1Again = openNotificationSession(db, { key: n1.key }, 'admin');
    assert.equal(open1Again.roomId, ASSISTANT_INBOX_ROOM_ID);
    assert.equal(open1Again.messageId, open1.messageId);
    assert.equal(open1Again.created, false);
    assert.equal(open1Again.reused, true);

    const spawnedStandalone = db.db
      .prepare("SELECT id FROM agent_chat_rooms WHERE id LIKE 'room-chief-s-%'")
      .all();
    assert.equal(spawnedStandalone.length, 0, 'openNotificationSession must never spawn room-chief-s-*');

    // Count cards in room-chief-inbox: 1 proactive test msg + n1 + n2 = 3 (no duplicate for n1)
    const inboxMsgs = db.db
      .prepare('SELECT id FROM agent_chat_messages WHERE room_id = ?')
      .all(ASSISTANT_INBOX_ROOM_ID);
    assert.equal(inboxMsgs.length, 3);

    // 4. Explicit forkNotificationSession creates a standalone room-chief-s-* seeded with card context
    const forked = forkNotificationSession(db, { messageId: open1.messageId }, 'admin');
    assert.equal(forked.ok, true);
    assert.ok(forked.roomId.startsWith('room-chief-s-'));
    assert.ok(forked.messageId);
    const forkedMsg = db.db
      .prepare('SELECT meta_json, content FROM agent_chat_messages WHERE id = ?')
      .get(forked.messageId);
    const forkedMeta = JSON.parse(forkedMsg.meta_json);
    assert.equal(forkedMeta.forkedFromMessageId, open1.messageId);
    assert.equal(forkedMeta.dotReport.target, 'kuro.lab.example.com');
  } finally {
    cleanup();
  }
});

test('HTTP Workbench: POST /api/agent-chat/messages/:msgId/report-item-action & /notifications/fork-session persist & cross-sync', async () => {
  const { db, cleanup } = createTempDb();
  let server = null;
  try {
    // Create a multi-item DND wakeup flush card in room-chief-inbox AND a single notification card
    createConcern(db, {
      title: '反代 502 异常',
      criteria: '关注反代访问异常 HTTP 502 告警',
      sources: ['infra'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
      cooldownMinutes: 30,
    });
    const lateNight1 = new Date('2026-12-05T15:30:00.000Z');
    const lateNight2 = new Date('2026-12-05T16:10:00.000Z');
    await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_wb_1',
      title: 'kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      dedupeKey: 'sec:wb_1',
      meta: { severity: 'danger' },
      nowDate: lateNight1,
      skipLlm: true,
    });
    await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_wb_2',
      title: 'nas.example.com 节点离线',
      summary: '[openlucky/danger] nas.example.com 节点离线',
      dedupeKey: 'sec:wb_2',
      meta: { severity: 'danger' },
      nowDate: lateNight2,
      skipLlm: true,
    });

    const morning = new Date('2026-12-06T00:05:00.000Z');
    const flushed = flushDeferredDndEvents(db, { nowDate: morning });
    assert.equal(flushed.flushed, 2);
    assert.equal(flushed.message.roomId, ASSISTANT_INBOX_ROOM_ID);
    const flushMsgId = flushed.message.id;
    const flushItems = flushed.message.meta.dotReport.items;
    assert.equal(flushItems.length, 2);

    // Also open a single-item notification card so we can test notificationKey cross-sync
    const notifList = listAssistantNotifications(db, { includeRead: true });
    const kuroNotif = notifList.items.find((i) => i.title.includes('kuro.lab.example.com'));
    assert.ok(kuroNotif);
    const opened = openNotificationSession(db, { key: kuroNotif.key }, 'admin');
    assert.equal(opened.roomId, ASSISTANT_INBOX_ROOM_ID);

    // Start local HTTP server handling both agent-chat and proactive routes
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const ctx = {
        req,
        res,
        pathname: url.pathname,
        url,
        db,
        user: { username: 'admin' },
      };
      if (await handleProactiveRoutes(ctx)) return;
      if (await handleAgentChatRoutes(ctx)) return;
      res.statusCode = 404;
      res.end('not found');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    // 1. Mark item[0] done -> only item[0] marked done, __card__ not yet done
    const act1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${encodeURIComponent(flushMsgId)}/report-item-action`,
      body: { itemKey: flushItems[0].itemKey, resolution: 'done' },
    });
    assert.equal(act1.status, 200);
    assert.equal(act1.json.ok, true);
    assert.equal(act1.json.dotReportItemStates[flushItems[0].itemKey].status, 'done');
    assert.equal(act1.json.dotReportItemStates.__card__, undefined);
    assert.equal(
      act1.json.message.meta.dotReportItemStates[flushItems[0].itemKey].status,
      'done'
    );

    // 2. Mark item[1] dismissed -> all items resolved, so __card__ becomes done automatically!
    const act2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${encodeURIComponent(flushMsgId)}/report-item-action`,
      body: { itemKey: flushItems[1].itemKey, resolution: 'dismissed' },
    });
    assert.equal(act2.status, 200);
    assert.equal(act2.json.dotReportItemStates[flushItems[1].itemKey].status, 'dismissed');
    assert.equal(act2.json.dotReportItemStates.__card__.status, 'done');

    // 3. Reopen item[0] -> removes item[0] AND removes __card__
    const act3 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${encodeURIComponent(flushMsgId)}/report-item-action`,
      body: { itemKey: flushItems[0].itemKey, resolution: 'reopen' },
    });
    assert.equal(act3.status, 200);
    assert.equal(act3.json.dotReportItemStates[flushItems[0].itemKey], undefined);
    assert.equal(act3.json.dotReportItemStates.__card__, undefined);
    assert.equal(act3.json.dotReportItemStates[flushItems[1].itemKey].status, 'dismissed');

    // 4. all: true -> marks all items + __card__ done
    const actAll = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${encodeURIComponent(flushMsgId)}/report-item-action`,
      body: { all: true, resolution: 'done' },
    });
    assert.equal(actAll.status, 200);
    assert.equal(actAll.json.dotReportItemStates[flushItems[0].itemKey].status, 'done');
    assert.equal(actAll.json.dotReportItemStates[flushItems[1].itemKey].status, 'done');
    assert.equal(actAll.json.dotReportItemStates.__card__.status, 'done');

    // 5. Mark single-item notification card done -> cross-syncs notificationKey into assistant_notification_state!
    const syncDone = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${encodeURIComponent(opened.messageId)}/report-item-action`,
      body: { itemKey: '__card__', resolution: 'done' },
    });
    assert.equal(syncDone.status, 200);
    assert.equal(syncDone.json.dotReportItemStates.__card__.status, 'done');

    const afterSync = listAssistantNotifications(db, { includeRead: true, includeResolved: true });
    assert.ok(!afterSync.items.some((i) => i.key === kuroNotif.key), 'Card done must resolve notificationKey in bell');
    assert.ok(
      afterSync.resolvedItems.some((i) => i.key === kuroNotif.key && i.resolvedStatus === 'done')
    );

    // 6. Fork sub-item via HTTP POST /api/assistant/notifications/fork-session
    const forkHttp = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/notifications/fork-session',
      body: { messageId: flushMsgId, itemKey: flushItems[0].itemKey },
    });
    assert.equal(forkHttp.status, 200);
    assert.equal(forkHttp.json.ok, true);
    assert.ok(forkHttp.json.roomId.startsWith('room-chief-s-'));
    assert.ok(forkHttp.json.messageId);

    // 7. Error validation: 404 for missing msgId, 400 for invalid resolution
    const badMsg = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/messages/msg_nonexistent/report-item-action',
      body: { resolution: 'done' },
    });
    assert.equal(badMsg.status, 404);

    const badRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${encodeURIComponent(flushMsgId)}/report-item-action`,
      body: { resolution: 'invalid_action' },
    });
    assert.equal(badRes.status, 400);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    cleanup();
  }
});
