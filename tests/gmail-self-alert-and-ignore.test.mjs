import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  KURO_SELF_EMAIL_SUBJECT_RE,
  clearProactiveTimers,
  ensureAssistantInboxRoom,
  ensureProactiveSchema,
  evaluateGmailSignal,
  isEmailIgnored,
  isKuroSelfGeneratedEmail,
  postProactiveAssistantMessage,
  runProactiveScan,
  saveProactiveConfig,
} from '../server/lib/proactive-assistant.mjs';
import {
  applyInboxItemAction,
  buildUnifiedInboxFeed,
  ensureInboxSchema,
} from '../server/lib/inbox-aggregator.mjs';
import { buildDotReportPayload } from '../server/lib/dot-report.mjs';
import { cleanupAgentChatTimers, ensureAgentChatSchema } from '../server/routes/agent-chat.mjs';

function createTempDb(prefix = 'kuro-gmail-self-ignore-') {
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
  ensureInboxSchema(db);
  ensureAssistantInboxRoom(db);
  return {
    dir,
    db,
    cleanup() {
      clearProactiveTimers();
      cleanupAgentChatTimers();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Bug 1: evaluateGmailSignal suppresses Kuro Hub self-sent inspection alert emails even with high-priority concerns', () => {
  const highPrioritySecurityConcern = {
    id: 'concern_sec_1',
    enabled: true,
    priority: 'high',
    sources: ['gmail'],
    title: '家庭基础设施与网关安全异常告警',
    criteria: '巡检告警 安全异常 家庭基础设施 反代 网关',
  };

  const selfAlertMsg = {
    from: 'kuro-bot@example.com',
    subject: '[Kuro Hub 巡检告警] 家庭基础设施、反代与网关安全异常',
    snippet: '巡检任务：家庭基础设施、反代与网关安全异常 — 执行状态：发现异常 (issue_found) — 安全告警',
    body: '=== 巡检结果摘要 ===\n发现 1 个节点离线与安全告警',
  };

  assert.equal(KURO_SELF_EMAIL_SUBJECT_RE.test(selfAlertMsg.subject), true);
  assert.equal(isKuroSelfGeneratedEmail(selfAlertMsg), true);

  // Even when matchedConcerns, customFocused, high-priority concern, and focusInstructions all match:
  const res = evaluateGmailSignal(selfAlertMsg, {
    concerns: [highPrioritySecurityConcern],
    matchedConcerns: [highPrioritySecurityConcern],
    customFocused: true,
    cfg: {
      focusInstructions: '重点关注 巡检告警 安全异常 家庭基础设施',
    },
  });
  assert.equal(res.ignore, true);
  assert.equal(res.highSignal, false);
  assert.equal(res.category, 'kuro_self_alert');

  // Re:/Fwd: prefixed self-alert and X-Kuro-Hub-Source header must also be suppressed
  const replyRes = evaluateGmailSignal({
    from: 'me@example.com',
    subject: 'Re: [Kuro Hub 巡检告警] PVE 磁盘监控',
    snippet: '服务中断 故障告警',
  });
  assert.equal(replyRes.ignore, true);
  assert.equal(replyRes.category, 'kuro_self_alert');

  const headerRes = evaluateGmailSignal({
    from: 'me@example.com',
    subject: '安全告警：系统自动通知',
    headers: { 'X-Kuro-Hub-Source': 'agent-schedules' },
  });
  assert.equal(headerRes.ignore, true);
  assert.equal(headerRes.category, 'kuro_self_alert');
});

test('Bug 1: normal external security and CI failure emails remain highSignal unaffected', () => {
  const googleSecurity = evaluateGmailSignal({
    from: '"Google" <no-reply@accounts.google.com>',
    subject: 'Google 安全提醒：检测到新设备登录',
    snippet: '您的 Google 账号刚刚在一台新的 Linux 设备上登录，如非本人操作请立即检查。',
  });
  assert.equal(googleSecurity.ignore, false);
  assert.equal(googleSecurity.highSignal, true);
  assert.equal(googleSecurity.category, 'security');

  const ghCiFailure = evaluateGmailSignal({
    from: '"GitHub" <notifications@github.com>',
    subject: '[jackhe-bot/homenet-hub] Run failed: CI - main (a1b2c3d)',
    snippet: 'GitHub Actions 构建失败：Job unit-tests failed with exit code 1.',
  });
  assert.equal(ghCiFailure.ignore, false);
  assert.equal(ghCiFailure.highSignal, true);
  assert.equal(ghCiFailure.category, 'ci_failure');
});

test('Bug 1: buildUnifiedInboxFeed filters historical self-sent Kuro Hub Gmail events and room-chief-inbox cards', () => {
  const h = createTempDb('kuro-self-feed-');
  try {
    const now = '2026-12-20T08:00:00.000Z';

    // Historical Source 1 self-sent Gmail event already persisted in assistant_events
    h.db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, summary, score, status, reason, dedupe_key, meta_json, created_at, processed_at
        ) VALUES (?, 'gmail', ?, ?, 90, 'notified', ?, ?, ?, ?, ?)`
      )
      .run(
        'evt_self_hist_1',
        'gm_self_hist_1',
        '[Kuro Hub 巡检告警] 家庭基础设施、反代与网关安全异常',
        '命中安全告警',
        'gmail:7701',
        JSON.stringify({
          gmailMessageId: 'gm_self_hist_1',
          gmailUid: '7701',
          from: 'kuro-hub@example.com',
          subject: '[Kuro Hub 巡检告警] 家庭基础设施、反代与网关安全异常',
          snippet: '巡检任务发现安全异常',
          receivedAt: now,
        }),
        now,
        now
      );

    // Historical Source 1 legitimate external Gmail event (must stay visible)
    h.db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, summary, score, status, reason, dedupe_key, meta_json, created_at, processed_at
        ) VALUES (?, 'gmail', ?, ?, 85, 'notified', ?, ?, ?, ?, ?)`
      )
      .run(
        'evt_ext_valid_1',
        'gm_ext_valid_1',
        'Google 安全提醒：新设备登录',
        '命中账号安全提醒',
        'gmail:7702',
        JSON.stringify({
          gmailMessageId: 'gm_ext_valid_1',
          gmailUid: '7702',
          from: 'no-reply@accounts.google.com',
          subject: 'Google 安全提醒：新设备登录',
          snippet: '检测到新设备登录您的账号',
          receivedAt: '2026-12-20T08:01:00.000Z',
        }),
        '2026-12-20T08:01:00.000Z',
        '2026-12-20T08:01:00.000Z'
      );

    // Historical Source 2 room-chief-inbox DotReport card for a self-sent Gmail alert
    const selfDot = buildDotReportPayload({
      kind: 'notification',
      title: '账号安全提醒：[Kuro Hub 巡检告警] 家庭基础设施、反代与网关安全异常',
      source: 'gmail',
      sourceLabel: '重要邮件',
      severity: 'high',
      reason: '命中安全告警',
      summary: '巡检发现反代异常',
      occurredAt: now,
    });
    postProactiveAssistantMessage(h.db, {
      roomId: ASSISTANT_INBOX_ROOM_ID,
      content: '[Kuro Hub 巡检告警] 家庭基础设施、反代与网关安全异常',
      meta: {
        proactive: true,
        kind: 'event',
        source: 'gmail',
        eventId: 'evt_self_hist_1',
        gmailMessageId: 'gm_self_hist_1',
        gmailUid: '7701',
        subject: '[Kuro Hub 巡检告警] 家庭基础设施、反代与网关安全异常',
        dotReport: selfDot,
      },
    });

    const feed = buildUnifiedInboxFeed(h.db, { includeResolved: true, limit: 100 });
    const selfItems = feed.items.filter(
      (it) =>
        it.gmailMessageId === 'gm_self_hist_1' ||
        String(it.title || '').includes('[Kuro Hub') ||
        String(it.emailMeta?.subject || '').includes('[Kuro Hub')
    );
    assert.equal(selfItems.length, 0, 'Historical self-sent Kuro Hub alert emails must be filtered out of inbox feed');

    const validItems = feed.items.filter((it) => it.gmailMessageId === 'gm_ext_valid_1');
    assert.equal(validItems.length, 1, 'Legitimate external Gmail alert must remain visible in inbox feed');
  } finally {
    h.cleanup();
  }
});

test('Bug 2: ignore_delete on aggregated multi-event Gmail item ignores all UIDs/events, persists inbox_item_state, and prevents resurrection', async () => {
  const h = createTempDb('kuro-agg-ignore-');
  try {
    // Seed 3 Gmail assistant_events sharing the same threadId (and same sender/subject) with 3 distinct UIDs & message IDs
    const events = [
      {
        id: 'evt_agg_1',
        msgId: 'gm_agg_msg_1',
        uid: '9001',
        dedupeKey: 'gmail:9001',
        ts: '2026-12-20T09:00:00.000Z',
      },
      {
        id: 'evt_agg_2',
        msgId: 'gm_agg_msg_2',
        uid: '9002',
        dedupeKey: 'gmail:9002',
        ts: '2026-12-20T09:05:00.000Z',
      },
      {
        id: 'evt_agg_3',
        msgId: 'gm_agg_msg_3',
        uid: '9003',
        dedupeKey: 'gmail:9003',
        ts: '2026-12-20T09:10:00.000Z',
      },
    ];

    const insertEvtStmt = h.db.db.prepare(
      `INSERT INTO assistant_events (
        id, source, entity_id, summary, score, status, reason, dedupe_key, meta_json, created_at, processed_at
      ) VALUES (?, 'gmail', ?, ?, 80, 'notified', ?, ?, ?, ?, ?)`
    );

    for (const ev of events) {
      insertEvtStmt.run(
        ev.id,
        ev.msgId,
        'Cloudflare 域名续费账单提醒',
        '命中账单/续费通知',
        ev.dedupeKey,
        JSON.stringify({
          gmailMessageId: ev.msgId,
          gmailUid: ev.uid,
          threadId: 'thread_cf_billing_9000',
          from: 'billing@cloudflare.com',
          subject: 'Cloudflare 域名续费账单提醒',
          snippet: `您的域名即将续费（UID ${ev.uid}）`,
          receivedAt: ev.ts,
        }),
        ev.ts,
        ev.ts
      );
    }

    const beforeFeed = buildUnifiedInboxFeed(h.db, { includeResolved: false, limit: 100 });
    const aggItem = beforeFeed.items.find((it) => it.source === 'gmail');
    assert.ok(aggItem, 'Aggregated Gmail item should be present before ignore_delete');
    assert.equal(aggItem.occurrenceCount, 3, 'All 3 Gmail events should aggregate into a single inbox item');
    assert.equal(aggItem.eventIds.length, 3);

    // Ensure no prior inbox_item_state row exists before ignore_delete
    const preStateRow = h.db.db
      .prepare('SELECT * FROM inbox_item_state WHERE item_key = ?')
      .get(aggItem.key);
    assert.equal(preStateRow, undefined, 'inbox_item_state should have no row prior to ignore_delete');

    // Execute ignore_delete
    const actionRes = await applyInboxItemAction(h.db, {
      key: aggItem.key,
      action: 'ignore_delete',
    });
    assert.equal(actionRes.ok, true);
    assert.equal(actionRes.canonicalAction, 'ignore_delete');
    assert.equal(actionRes.deletedFromQueue, true);
    assert.equal(actionRes.suppressedFutureScan, true);

    // 1. All 3 UIDs & message IDs must be recorded in assistant_ignored_emails
    const ignoredRows = h.db.db
      .prepare('SELECT item_key, gmail_message_id, gmail_uid, dedupe_key, fingerprint FROM assistant_ignored_emails')
      .all();
    const ignoredUids = new Set(ignoredRows.map((r) => String(r.gmail_uid || '')));
    const ignoredMsgIds = new Set(ignoredRows.map((r) => String(r.gmail_message_id || '')));
    const ignoredDedupeKeys = new Set(ignoredRows.map((r) => String(r.dedupe_key || '')));
    for (const ev of events) {
      assert.ok(ignoredUids.has(ev.uid), `UID ${ev.uid} must be recorded in assistant_ignored_emails`);
      assert.ok(ignoredMsgIds.has(ev.msgId), `MessageId ${ev.msgId} must be recorded in assistant_ignored_emails`);
      assert.ok(ignoredDedupeKeys.has(ev.dedupeKey), `DedupeKey ${ev.dedupeKey} must be recorded in assistant_ignored_emails`);
      assert.equal(
        isEmailIgnored(h.db, { gmailUid: ev.uid, gmailMessageId: ev.msgId, dedupeKey: ev.dedupeKey }),
        true,
        `isEmailIgnored must return true for UID ${ev.uid}`
      );
    }

    // 2. All 3 assistant_events rows must be marked status = 'ignored'
    const evtStatuses = h.db.db
      .prepare(`SELECT id, status FROM assistant_events WHERE id IN ('evt_agg_1', 'evt_agg_2', 'evt_agg_3')`)
      .all();
    assert.equal(evtStatuses.length, 3);
    for (const row of evtStatuses) {
      assert.equal(row.status, 'ignored', `Event ${row.id} must have status='ignored'`);
    }

    // 3. inbox_item_state must be upserted with status = 'dismissed' even without a prior taskRow
    const postStateRow = h.db.db
      .prepare('SELECT status FROM inbox_item_state WHERE item_key = ?')
      .get(aggItem.key);
    assert.ok(postStateRow, 'inbox_item_state row must be upserted on ignore_delete');
    assert.equal(postStateRow.status, 'dismissed');

    // 4. Subsequent buildUnifiedInboxFeed (both pending-only and includeResolved) must NOT resurrect the item
    const afterPending = buildUnifiedInboxFeed(h.db, { includeResolved: false, limit: 100 });
    assert.equal(afterPending.items.find((it) => it.key === aggItem.key), undefined);
    const afterAll = buildUnifiedInboxFeed(h.db, { includeResolved: true, limit: 100 });
    assert.equal(afterAll.items.find((it) => it.key === aggItem.key), undefined);

    // 5. Re-running Gmail proactive scan with reset cursor must suppress all 3 UIDs
    saveProactiveConfig(h.db, { lastGmailSeenUid: 0 });
    const rescan = await runProactiveScan(h.db, {
      sources: ['gmail'],
      manual: true,
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: events.map((ev) => ({
            id: ev.msgId,
            uid: Number(ev.uid),
            threadId: 'thread_cf_billing_9000',
            from: 'billing@cloudflare.com',
            subject: 'Cloudflare 域名续费账单提醒',
            snippet: `您的域名即将续费（UID ${ev.uid}）`,
            date: ev.ts,
          })),
        },
      }),
      nowDate: new Date('2026-12-20T10:00:00.000Z'),
    });
    assert.equal(rescan.sourceStatus.gmail.skippedIgnoredCount, 3);
    assert.equal(rescan.sourceStatus.gmail.processedCount, 0);
    assert.equal(buildUnifiedInboxFeed(h.db, { includeResolved: false, limit: 100 }).items.length, 0);
  } finally {
    h.cleanup();
  }
});

test('Bug 2: mark_read and done on aggregated Gmail items with empty gmailMessageId succeed cleanly without throwing', async () => {
  const h = createTempDb('kuro-agg-markread-');
  try {
    const insertEvtStmt = h.db.db.prepare(
      `INSERT INTO assistant_events (
        id, source, entity_id, summary, score, status, reason, dedupe_key, meta_json, created_at, processed_at
      ) VALUES (?, 'gmail', ?, ?, 80, 'notified', ?, ?, ?, ?, ?)`
    );

    // Group A: 2 events with empty gmailMessageId and empty entity_id/uid
    insertEvtStmt.run(
      'evt_empty_1',
      '',
      'GitHub Actions 构建失败：CI',
      '构建失败',
      'gmail:empty-1',
      JSON.stringify({
        gmailMessageId: '',
        gmailUid: '',
        threadId: 'thr_empty_a',
        from: 'notifications@github.com',
        subject: '[org/repo] Run failed: CI - main (1111111)',
        receivedAt: '2026-12-20T11:00:00.000Z',
      }),
      '2026-12-20T11:00:00.000Z',
      '2026-12-20T11:00:00.000Z'
    );
    insertEvtStmt.run(
      'evt_empty_2',
      '',
      'GitHub Actions 构建失败：CI',
      '构建失败',
      'gmail:empty-2',
      JSON.stringify({
        gmailMessageId: '',
        gmailUid: '',
        threadId: 'thr_empty_a',
        from: 'notifications@github.com',
        subject: '[org/repo] Run failed: CI - main (2222222)',
        receivedAt: '2026-12-20T11:05:00.000Z',
      }),
      '2026-12-20T11:05:00.000Z',
      '2026-12-20T11:05:00.000Z'
    );

    // Group B: 2 events where one has empty gmailMessageId and another has a valid gmailMessageId
    insertEvtStmt.run(
      'evt_mixed_1',
      '',
      'Google 安全提醒',
      '安全提醒',
      'gmail:mixed-1',
      JSON.stringify({
        gmailMessageId: '',
        gmailUid: '',
        threadId: 'thr_mixed_b',
        from: 'no-reply@accounts.google.com',
        subject: 'Google 安全提醒：权限变更',
        receivedAt: '2026-12-20T11:10:00.000Z',
      }),
      '2026-12-20T11:10:00.000Z',
      '2026-12-20T11:10:00.000Z'
    );
    insertEvtStmt.run(
      'evt_mixed_2',
      'gm_mixed_2',
      'Google 安全提醒',
      '安全提醒',
      'gmail:mixed-2',
      JSON.stringify({
        gmailMessageId: 'gm_mixed_2',
        gmailUid: '9502',
        threadId: 'thr_mixed_b',
        from: 'no-reply@accounts.google.com',
        subject: 'Google 安全提醒：权限变更',
        receivedAt: '2026-12-20T11:12:00.000Z',
      }),
      '2026-12-20T11:12:00.000Z',
      '2026-12-20T11:12:00.000Z'
    );

    const feed = buildUnifiedInboxFeed(h.db, { includeResolved: false, limit: 100 });
    assert.equal(feed.items.length, 2);

    const emptyItem = feed.items.find((it) => it.eventIds.includes('evt_empty_1'));
    const mixedItem = feed.items.find((it) => it.eventIds.includes('evt_mixed_1'));
    assert.ok(emptyItem && mixedItem);

    const markReadEmpty = await applyInboxItemAction(h.db, {
      key: emptyItem.key,
      action: 'mark_read',
    });
    assert.equal(markReadEmpty.ok, true);
    assert.equal(markReadEmpty.gmailSync.skipped, true);

    const syncedIds = [];
    const doneMixed = await applyInboxItemAction(
      h.db,
      { key: mixedItem.key, action: 'done' },
      {
        gmailCaller: async (_db, { arguments: args }) => {
          syncedIds.push(args.messageId);
          return { ok: true, data: { updated: true } };
        },
        gmailCapabilities: { markReadTool: 'gmail_mark_read_custom' },
      }
    );
    assert.equal(doneMixed.ok, true);
    assert.equal(doneMixed.gmailSync.ok, true);
    assert.deepEqual(syncedIds, ['gm_mixed_2']);
  } finally {
    h.cleanup();
  }
});
