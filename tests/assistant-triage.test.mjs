import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import {
  classifyTriageLevel,
  ensureNotificationSchema,
  listAssistantNotifications,
  markNotificationsRead,
  openNotificationSession,
  resolveNotifications,
} from '../server/lib/assistant-notifications.mjs';
import {
  clearOpenLoops,
  clearProactiveTimers,
  createConcern,
  createOpenLoop,
  createProposal,
  enqueueProactiveEvent,
  ensureProactiveSchema,
  listOpenLoops,
  listProposals,
  updateOpenLoop,
} from '../server/lib/proactive-assistant.mjs';
import { handleProactiveRoutes } from '../server/routes/proactive.mjs';

function createTempDb(prefix = 'kuro-triage-') {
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

test('classifyTriageLevel: accurately maps action_required, alert, and notice across all sources/kinds', () => {
  // Proposals -> action_required
  assert.equal(classifyTriageLevel({ kind: 'proposal', source: 'gmail', severity: 'medium', score: 60 }), 'action_required');

  // Open loops
  assert.equal(classifyTriageLevel({ kind: 'open_loop', status: 'due', priority: 'low' }), 'action_required');
  assert.equal(classifyTriageLevel({ kind: 'open_loop', status: 'open', priority: 'high' }), 'action_required');
  assert.equal(classifyTriageLevel({ kind: 'open_loop', status: 'open', priority: 'normal' }), 'alert');
  assert.equal(classifyTriageLevel({ kind: 'open_loop', status: 'open', priority: 'low' }), 'notice');
  assert.equal(classifyTriageLevel({ kind: 'open_loop', status: 'open', priority: 'normal', triageLevel: 'notice' }), 'notice');

  // Infra high-impact -> action_required
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'infra', score: 75 }), 'action_required');
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'infra', score: 50, occurrenceCount: 3 }), 'action_required');
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'infra', score: 50, title: 'pve-node 离线' }), 'action_required');
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'infra', score: 50, summary: 'kuro.lab.example.com 持续 502' }), 'action_required');

  // Infra non-critical -> alert
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'infra', score: 50, severity: 'info', occurrenceCount: 1, title: '单次限流提醒' }), 'alert');

  // High score or non-chat high severity -> action_required
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'chat', score: 85, severity: 'high' }), 'action_required');
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'gmail', score: 70, severity: 'high' }), 'action_required');
  // Chat high severity with score < 85 -> alert (not action_required)
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'chat', score: 70, severity: 'high' }), 'alert');

  // Medium severity / score >= 55 -> alert
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'ledger', score: 60, severity: 'medium' }), 'alert');

  // Routine low-score events -> notice
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'gmail', score: 45, severity: 'info' }), 'notice');
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'notes', score: 40, severity: 'info', priority: 'low' }), 'notice');

  // Explicit overrides
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'notes', score: 40, triageLevel: 'action_required' }), 'action_required');
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'notes', score: 40, triageLevel: 'alert' }), 'alert');
  assert.equal(classifyTriageLevel({ kind: 'event', source: 'infra', score: 90, triageLevel: 'notice' }), 'notice');
});

test('Bug fixes & Never Auto-Vanish: deferred_dnd + active open loops appear, badgeCount excludes notice, read/open keeps items active', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // 1. Trigger a real deferred_dnd event via enqueueProactiveEvent during DND (23:30 CST)
    createConcern(db, {
      title: '反代 502 异常',
      criteria: '关注反代访问异常 HTTP 502 告警',
      sources: ['infra'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
    });
    const lateNight = new Date('2026-12-06T15:30:00.000Z');
    const dndRes = await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_dnd_1',
      title: 'kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      dedupeKey: 'sec:dnd_502',
      meta: { severity: 'danger' },
      nowDate: lateNight,
      skipLlm: true,
    });
    assert.equal(dndRes.event.status, 'deferred_dnd');

    // 2. Seed an alert-tier active open loop and a notice-tier event + low open loop
    const openLoopAlert = createOpenLoop(db, {
      title: '核对本月域名账单',
      detail: '确认 Cloudflare 续费扣款',
      priority: 'normal',
    });
    const openLoopNotice = createOpenLoop(db, {
      title: '顺手整理书签目录',
      priority: 'low',
    });

    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, created_at, processed_at
        ) VALUES ('aevt_notice_1', 'gmail', 'mail_1', 'mail:digest_1', '每周产品周报摘要', 45, '[]', 'digest_queued', '常规订阅摘要', 'rule_heuristic', '2026-12-06T15:20:00.000Z', '2026-12-06T15:20:00.000Z')`
      )
      .run();

    const initial = listAssistantNotifications(db, { includeRead: true, includeResolved: true });
    // Expect: 1 action_required (deferred_dnd infra), 1 alert (normal open loop), 2 notice (low open loop + gmail 45)
    assert.equal(initial.totalCount, 4);
    assert.equal(initial.actionRequiredCount, 1);
    assert.equal(initial.alertCount, 1);
    assert.equal(initial.noticeCount, 2);
    assert.equal(initial.unreadActionRequiredCount, 1);
    assert.equal(initial.unreadAlertCount, 1);
    assert.equal(initial.unreadNoticeCount, 2);
    assert.equal(initial.badgeCount, 2, 'badgeCount must exclude notice-tier unread items');
    assert.equal(initial.unreadCount, 4, 'unreadCount retains total unread for backward compatibility');
    assert.equal(initial.highUnreadCount, 1);

    // Check sorting: action_required first, then alert, then notice
    assert.equal(initial.items[0].triageLevel, 'action_required');
    assert.equal(initial.items[1].triageLevel, 'alert');
    assert.equal(initial.items[1].key, `loop:${openLoopAlert.id}`);
    assert.equal(initial.items[2].triageLevel, 'notice');
    assert.equal(initial.items[3].triageLevel, 'notice');
    assert.ok(initial.items.some((i) => i.key === `loop:${openLoopNotice.id}`));

    // 3. Open session on the action_required item -> clears unread & drops badgeCount, NEVER removes from active items!
    const infraKey = initial.items[0].key;
    const opened = openNotificationSession(db, { key: infraKey }, 'admin');
    assert.equal(opened.ok, true);
    assert.equal(opened.badgeCount, 1);
    assert.equal(opened.totalCount, 4);

    const afterOpen = listAssistantNotifications(db, { includeRead: true });
    assert.equal(afterOpen.totalCount, 4, 'Opening session must NEVER remove item from active list');
    const openedItem = afterOpen.items.find((i) => i.key === infraKey);
    assert.ok(openedItem);
    assert.equal(openedItem.unread, false);
    assert.equal(openedItem.resolvedStatus, '');
    assert.equal(openedItem.roomId, opened.roomId);

    // 4. Mark all read -> unreadCount=0, badgeCount=0, ALL 4 items still remain active!
    const readRes = markNotificationsRead(db, { all: true });
    assert.equal(readRes.badgeCount, 0);
    assert.equal(readRes.unreadCount, 0);
    assert.equal(readRes.totalCount, 4);

    const afterReadAll = listAssistantNotifications(db, { includeRead: true });
    assert.equal(afterReadAll.items.length, 4);
    assert.ok(afterReadAll.items.every((i) => i.unread === false && i.resolvedStatus === ''));
  } finally {
    cleanup();
  }
});

test('resolveNotifications: single done/dismissed/reopen, tier clear, cross-sync loops & proposals, and newer-event resurface', () => {
  const { db, cleanup } = createTempDb();
  try {
    const loop1 = createOpenLoop(db, { title: '联系机房确认带宽', priority: 'high' });
    const prop1 = createProposal(db, {
      kind: 'email_send',
      title: '发送续费确认邮件',
      summary: '确认明年 VPS 续费方案',
      actionType: 'gmail_send_email',
      payload: { to: 'billing@example.com', subject: '续费', body: '确认' },
    });
    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, created_at, processed_at
        ) VALUES
          ('aevt_infra_1', 'infra', 'host_1', 'h1:1', '[openlucky/warn] app.example.com 触发限流', 60, '[]', 'notified', '限流告警', 'rule_heuristic', '2026-12-06T01:00:00.000Z', '2026-12-06T01:00:00.000Z'),
          ('aevt_notice_a', 'notes', 'n1', 'n:1', '随手记提醒 A', 45, '[]', 'digest_queued', '常规提醒', 'rule_heuristic', '2026-12-06T01:00:00.000Z', '2026-12-06T01:00:00.000Z'),
          ('aevt_notice_b', 'gmail', 'g1', 'g:1', '周报订阅 B', 42, '[]', 'digest_queued', '常规订阅', 'rule_heuristic', '2026-12-06T01:05:00.000Z', '2026-12-06T01:05:00.000Z')`
      )
      .run();

    // 1. Tier-scoped clear: dismiss all 'notice' items only
    const clearNotices = resolveNotifications(db, {
      all: true,
      triageLevel: 'notice',
      resolution: 'dismissed',
    });
    assert.equal(clearNotices.affectedCount, 2);
    assert.equal(clearNotices.noticeCount, 0);
    assert.equal(clearNotices.actionRequiredCount, 2); // loop1 + prop1
    assert.equal(clearNotices.alertCount, 1); // infra warn
    assert.equal(clearNotices.resolvedCount, 2);

    // 2. Mark loop1 done -> cross-syncs assistant_open_loops.status = 'done'
    const doneLoop = resolveNotifications(db, { key: `loop:${loop1.id}`, resolution: 'done' });
    assert.equal(doneLoop.affectedCount, 1);
    const loopRowAfterDone = listOpenLoops(db).find((l) => l.id === loop1.id);
    assert.equal(loopRowAfterDone.status, 'done');
    assert.ok(doneLoop.resolvedItems.some((i) => i.key === `loop:${loop1.id}` && i.resolvedStatus === 'done'));

    // 3. Reopen loop1 -> returns to active & assistant_open_loops.status = 'open'
    const reopenLoop = resolveNotifications(db, { key: `loop:${loop1.id}`, resolution: 'reopen' });
    assert.equal(reopenLoop.affectedCount, 1);
    const loopRowAfterReopen = listOpenLoops(db).find((l) => l.id === loop1.id);
    assert.equal(loopRowAfterReopen.status, 'open');
    assert.ok(reopenLoop.items.some((i) => i.key === `loop:${loop1.id}` && i.resolvedStatus === ''));

    // 4. Dismiss proposal -> cross-syncs assistant_proposals.status = 'dismissed'
    const dismissProp = resolveNotifications(db, { key: `proposal:${prop1.id}`, resolution: 'dismissed' });
    assert.equal(dismissProp.affectedCount, 1);
    const propAfter = listProposals(db, { limit: 10 }).find((p) => p.id === prop1.id);
    assert.equal(propAfter.status, 'dismissed');

    // 5. Resurface recurring event when a strictly newer occurrence arrives
    const infraItem = dismissProp.items.find((i) => i.source === 'infra');
    assert.ok(infraItem);
    resolveNotifications(db, { key: infraItem.key, resolution: 'done' });
    const afterDoneInfra = listAssistantNotifications(db, { includeRead: true, includeResolved: true });
    assert.ok(!afterDoneInfra.items.some((i) => i.key === infraItem.key));
    assert.ok(afterDoneInfra.resolvedItems.some((i) => i.key === infraItem.key && i.resolvedStatus === 'done'));

    const futureIso = new Date(Date.now() + 60_000).toISOString();
    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, created_at, processed_at
        ) VALUES ('aevt_infra_2', 'infra', 'host_1', 'h1:2', '[openlucky/warn] app.example.com 触发限流', 60, '[]', 'notified', '再次触发限流', 'rule_heuristic', ?, ?)`
      )
      .run(futureIso, futureIso);

    const resurfaced = listAssistantNotifications(db, { includeRead: true, includeResolved: true });
    const activeAgain = resurfaced.items.find((i) => i.key === infraItem.key);
    assert.ok(activeAgain, 'Strictly newer recurring event must resurface as active');
    assert.equal(activeAgain.unread, true);
    assert.equal(activeAgain.resolvedStatus, '');
    assert.equal(activeAgain.occurrenceCount, 2);

    // 6. Clear all active items
    const clearedAll = resolveNotifications(db, { all: true, triageLevel: 'all', resolution: 'done' });
    assert.equal(clearedAll.totalCount, 0);
    assert.equal(clearedAll.badgeCount, 0);
  } finally {
    cleanup();
  }
});

test('Open Loops 3-tier support, clearOpenLoops, and HTTP endpoints (/notifications/resolve & /open-loops/clear)', async () => {
  const { db, cleanup } = createTempDb();
  let server = null;
  try {
    const lAction = createOpenLoop(db, {
      title: '处理核心节点告警',
      triageLevel: 'action_required',
    });
    assert.equal(lAction.triageLevel, 'action_required');
    assert.equal(lAction.priority, 'high');

    const lAlert = createOpenLoop(db, {
      title: '复核本周备份日志',
      triageLevel: 'alert',
    });
    assert.equal(lAlert.triageLevel, 'alert');
    assert.equal(lAlert.priority, 'normal');

    const lNotice = createOpenLoop(db, {
      title: '更新家庭网络拓扑图',
      triageLevel: 'notice',
    });
    assert.equal(lNotice.triageLevel, 'notice');
    assert.equal(lNotice.priority, 'low');

    // Update triageLevel dynamically
    const updatedAlert = updateOpenLoop(db, lAlert.id, { triageLevel: 'notice' });
    assert.equal(updatedAlert.triageLevel, 'notice');
    assert.equal(updatedAlert.priority, 'low');
    // Restore to alert for clear test
    updateOpenLoop(db, lAlert.id, { triageLevel: 'alert' });

    // Start local HTTP server wrapping handleProactiveRoutes
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const handled = await handleProactiveRoutes({
        req,
        res,
        pathname: url.pathname,
        url,
        db,
        user: { username: 'admin' },
      });
      if (!handled) {
        res.statusCode = 404;
        res.end('not found');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    // GET /api/assistant/notifications?includeResolved=1
    const getRes = await sendHttp(port, {
      method: 'GET',
      path: '/api/assistant/notifications?includeResolved=1',
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.json.totalCount, 3);
    assert.equal(getRes.json.badgeCount, 2); // action_required + alert (excludes notice)
    assert.ok(Array.isArray(getRes.json.resolvedItems));

    // POST /api/assistant/open-loops/clear (clear active notice tier -> dismissed)
    const clearNoticeHttp = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/open-loops/clear',
      body: { scope: 'active', triageLevel: 'notice', resolution: 'dismissed' },
    });
    assert.equal(clearNoticeHttp.status, 200);
    assert.equal(clearNoticeHttp.json.clearedCount, 1);
    assert.equal(
      clearNoticeHttp.json.openLoops.find((l) => l.id === lNotice.id).status,
      'dismissed'
    );
    assert.equal(
      clearNoticeHttp.json.openLoops.find((l) => l.id === lAction.id).status,
      'open'
    );

    // POST /api/assistant/notifications/resolve (mark alert loop done via HTTP)
    const resolveHttp = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/notifications/resolve',
      body: { key: `loop:${lAlert.id}`, resolution: 'done' },
    });
    assert.equal(resolveHttp.status, 200);
    assert.equal(resolveHttp.json.affectedCount, 1);
    assert.equal(resolveHttp.json.totalCount, 1);
    assert.equal(resolveHttp.json.resolvedCount, 2);
    assert.equal(listOpenLoops(db).find((l) => l.id === lAlert.id).status, 'done');

    // Clear done/dismissed history via clearOpenLoops(scope: 'done', resolution: 'delete')
    const clearHistory = clearOpenLoops(db, { scope: 'done', resolution: 'delete' });
    assert.equal(clearHistory.clearedCount, 2);
    assert.equal(clearHistory.openLoops.length, 1);
    assert.equal(clearHistory.openLoops[0].id, lAction.id);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    cleanup();
  }
});
