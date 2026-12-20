import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  enqueueProactiveEvent,
  getProactiveConfig,
  runProactiveScan,
  saveProactiveConfig,
} from '../server/lib/proactive-assistant.mjs';

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      if (typeof body === 'string' || Buffer.isBuffer(body)) {
        payload = body;
      } else {
        payload = JSON.stringify(body);
        if (!reqHeaders['Content-Type']) {
          reqHeaders['Content-Type'] = 'application/json';
        }
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-JSON response
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(res.status, 200);
  const setCookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = setCookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected session cookie');
  return sess.split(';')[0];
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
  });
}

async function waitForCondition(fn, { timeoutMs = 1500, intervalMs = 20 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return fn();
}

test('Ledger proactive hook converts cents to yuan, preserves person, and stays completely silent when sources.ledger=false', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-ledger-proactive-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const headers = { Cookie: cookie };

    // Disable DND window so realtime proactive inbox delivery is deterministic at any hour
    saveProactiveConfig(app.db, {
      enabled: true,
      dndStart: '00:00',
      dndEnd: '00:00',
      ledgerAlertAmount: 500,
      sources: { ledger: true },
    });

    // Setup secondary PIN (auto-unlocks ledger for this session)
    const pinRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/pin',
      headers,
      body: { pin: '2468' },
    });
    assert.equal(pinRes.status, 200);

    // 1. Create a 3,000.00 yuan (300000 cents) collect entry from 贺老师
    const createRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/entries',
      headers,
      body: {
        person: '贺老师',
        kind: 'collect',
        amount: 300000,
        note: '收回项目垫付款',
      },
    });
    assert.equal(createRes.status, 201);
    const entry = createRes.json.entry;
    assert.equal(entry.amount, 300000);
    assert.equal(entry.person, '贺老师');

    // Wait for non-blocking proactive hook to settle
    const eventRow = await waitForCondition(() =>
      app.db.db
        .prepare("SELECT * FROM assistant_events WHERE source = 'ledger' AND entity_id = ?")
        .get(entry.id)
    );
    assert.ok(eventRow, 'expected proactive assistant_events row for ledger entry');
    assert.equal(eventRow.status, 'notified');
    assert.ok(eventRow.summary.includes('¥3000.00'), `summary should include ¥3000.00, got: ${eventRow.summary}`);
    assert.ok(eventRow.summary.includes('贺老师'), `summary should include 贺老师, got: ${eventRow.summary}`);
    assert.ok(!eventRow.summary.includes('300000'), `summary must NOT include 300000, got: ${eventRow.summary}`);
    assert.ok(eventRow.reason.includes('¥3000'), `reason should report ¥3000, got: ${eventRow.reason}`);
    assert.ok(!eventRow.reason.includes('300000'), `reason must NOT include 300000, got: ${eventRow.reason}`);

    // Verify proactive inbox message also reports ¥3000.00 & 贺老师 and NEVER 300000
    const inboxMsgs = app.db.db
      .prepare('SELECT id, content, meta_json FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at DESC')
      .all(ASSISTANT_INBOX_ROOM_ID);
    assert.equal(inboxMsgs.length, 1, 'expected exactly 1 proactive inbox message');
    const inboxMsg = inboxMsgs[0];
    const inboxMeta = JSON.parse(inboxMsg.meta_json || '{}');
    assert.ok(inboxMsg.content.includes('¥3000.00'), `inbox content should include ¥3000.00, got: ${inboxMsg.content}`);
    assert.ok(inboxMsg.content.includes('贺老师'), `inbox content should include 贺老师, got: ${inboxMsg.content}`);
    assert.ok(!inboxMsg.content.includes('300000'), `inbox content must NOT include 300000, got: ${inboxMsg.content}`);
    assert.ok(
      String(inboxMeta?.dotReport?.title || '').includes('¥3000.00') &&
        String(inboxMeta?.dotReport?.title || '').includes('贺老师'),
      `dotReport title should include ¥3000.00 and 贺老师, got: ${inboxMeta?.dotReport?.title}`
    );
    assert.ok(!String(inboxMsg.meta_json || '').includes('300000'), 'inbox meta_json must NOT contain 300000');

    // 2. Small amount 100.00 yuan (10000 cents < 500 yuan threshold) must NOT trigger high-priority alert
    const smallRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/entries',
      headers,
      body: {
        person: '王同学',
        kind: 'lend',
        amount: 10000,
        note: '代买咖啡',
      },
    });
    assert.equal(smallRes.status, 201);
    const smallEntry = smallRes.json.entry;

    const smallEvent = await waitForCondition(() =>
      app.db.db
        .prepare("SELECT * FROM assistant_events WHERE source = 'ledger' AND entity_id = ?")
        .get(smallEntry.id)
    );
    assert.ok(smallEvent, 'expected digest_queued event for small ledger entry');
    assert.equal(smallEvent.status, 'digest_queued');
    assert.ok(smallEvent.summary.includes('¥100.00'), `small summary should include ¥100.00, got: ${smallEvent.summary}`);
    assert.ok(smallEvent.summary.includes('王同学'), `small summary should include 王同学, got: ${smallEvent.summary}`);
    assert.ok(!smallEvent.summary.includes('10000'), `small summary must NOT include 10000, got: ${smallEvent.summary}`);
    const inboxCountAfterSmall = app.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ?')
      .get(ASSISTANT_INBOX_ROOM_ID)?.cnt;
    assert.equal(inboxCountAfterSmall, 1, 'small 100 yuan entry must not push a new inbox alert');

    // 3. Disable sources.ledger in assistant_proactive_config
    const cfgUpdateRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/assistant/proactive/config',
      headers,
      body: {
        sources: { ledger: false },
      },
    });
    assert.equal(cfgUpdateRes.status, 200);
    assert.equal(getProactiveConfig(app.db).sources.ledger, false);

    const eventsBeforeDisabled = app.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM assistant_events')
      .get()?.cnt;
    const inboxBeforeDisabled = app.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ?')
      .get(ASSISTANT_INBOX_ROOM_ID)?.cnt;

    // 3a. HTTP write to POST /api/personal/ledger/entries must remain completely silent
    const silentRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/entries',
      headers,
      body: {
        person: '贺老师',
        kind: 'collect',
        amount: 800000,
        note: '关闭记账感知源后的测试记录',
      },
    });
    assert.equal(silentRes.status, 201);
    const silentEntry = silentRes.json.entry;

    await new Promise((r) => setTimeout(r, 120));

    const silentEvent = app.db.db
      .prepare("SELECT * FROM assistant_events WHERE entity_id = ?")
      .get(silentEntry.id);
    assert.equal(silentEvent, undefined, 'no assistant_events row should be created when sources.ledger=false');

    // 3b. Direct enqueueProactiveEvent(source: 'ledger') must also be intercepted silently
    const directRes = await enqueueProactiveEvent(app.db, {
      source: 'ledger',
      entityId: 'led_direct_disabled',
      title: '收回 · 贺老师 ¥3000.00',
      summary: '收回 ¥3000.00（贺老师）',
      amount: 3000,
      dedupeKey: 'ledger:led_direct_disabled',
    });
    assert.equal(directRes.ok, true);
    assert.equal(directRes.skipped, true);
    assert.equal(directRes.disabledSource, true);
    assert.equal(directRes.event, null);

    // 3c. Manual/scheduled scan for ledger must also not emit events or inbox reminders when disabled
    await runProactiveScan(app.db, { sources: ['ledger'], manual: true });

    const eventsAfterDisabled = app.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM assistant_events')
      .get()?.cnt;
    const inboxAfterDisabled = app.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ?')
      .get(ASSISTANT_INBOX_ROOM_ID)?.cnt;
    assert.equal(
      eventsAfterDisabled,
      eventsBeforeDisabled,
      'assistant_events count must not increase when sources.ledger=false'
    );
    assert.equal(
      inboxAfterDisabled,
      inboxBeforeDisabled,
      'inbox message count must not increase when sources.ledger=false'
    );
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
