import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import {
  buildDotReportPayload,
  cleanDotTitle,
  cleanHumanSummary,
  formatDotReportMarkdown,
  formatShanghaiDateTime,
} from '../server/lib/dot-report.mjs';
import {
  buildDotReportPayload as reexportedBuildDotReport,
  formatDotReportMarkdown as reexportedFormatMarkdown,
  listAssistantNotifications,
  openNotificationSession,
} from '../server/lib/assistant-notifications.mjs';
import {
  clearProactiveTimers,
  createConcern,
  enqueueProactiveEvent,
  ensureProactiveSchema,
  flushDeferredDndEvents,
  generateDailyBriefing,
} from '../server/lib/proactive-assistant.mjs';
import {
  fromShanghaiParts,
  saveUnifiedSchedule,
  tickLocalSchedules,
} from '../server/agent-schedules.mjs';

function createTempDb(prefix = 'kuro-dot-report-') {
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

test('Title cleanup: deduplicates repeated domain suffixes & formats trailing HTTP status cleanly', () => {
  assert.equal(
    cleanDotTitle('kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com'),
    'kuro.lab.example.com 反代访问异常（HTTP 502）'
  );
  assert.equal(
    cleanDotTitle('[2026-12-05T17:40:16.418Z] [openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com'),
    'kuro.lab.example.com 反代访问异常（HTTP 502）'
  );
  // Preserves non-duplicated domain suffix and non-HTTP titles
  assert.equal(
    cleanDotTitle('反代访问异常 HTTP 502 · kuro.lab.example.com'),
    '反代访问异常 HTTP 502 · kuro.lab.example.com'
  );
  assert.equal(cleanDotTitle('Google 安全提醒'), 'Google 安全提醒');
  assert.equal(cleanDotTitle('反代上游连接拒绝 (HTTP 504)'), '反代上游连接拒绝（HTTP 504）');
  assert.equal(
    cleanHumanSummary('[2026-12-05T17:40:16.418Z] [openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com'),
    'kuro.lab.example.com 反代访问异常（HTTP 502）'
  );
});

test('Infra alert: collapses 3x identical UTC logs with Asia/Shanghai conversion, extracts target/channel/dndDeferred', () => {
  assert.equal(reexportedBuildDotReport, buildDotReportPayload);
  assert.equal(reexportedFormatMarkdown, formatDotReportMarkdown);
  assert.equal(formatShanghaiDateTime('2026-12-05T17:40:16.418Z', { withSeconds: true }), '12-06 01:40:16');
  assert.equal(formatShanghaiDateTime('2026-12-05T17:40:16.418Z', { withSeconds: false }), '12-06 01:40');

  const repeatedRaw = [
    '[2026-12-05T17:40:16.418Z] [openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
    '[2026-12-05T17:40:16.418Z] [openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
    '[2026-12-05T17:40:16.418Z] [openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
  ].join('\n');

  const report = buildDotReportPayload({
    kind: 'event',
    title: 'kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
    source: 'infra',
    sourceLabel: '基础设施',
    severity: 'high',
    reason: '命中基础设施异常关注（夜间免打扰暂存，次日解除后送达）',
    summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
    rawDetail: repeatedRaw,
    occurrenceCount: 1,
  });

  assert.equal(report.title, 'kuro.lab.example.com 反代访问异常（HTTP 502）');
  assert.equal(report.target, 'kuro.lab.example.com');
  assert.equal(report.channel, 'openlucky');
  assert.equal(report.dndDeferred, true);
  assert.equal(report.reason, '命中基础设施异常关注');
  assert.equal(report.occurrenceCount, 3);
  assert.equal(report.occurredAtLocal, '12-06 01:40');
  assert.equal(report.rawLogs.length, 1);
  assert.equal(report.rawLogs[0].count, 3);
  assert.equal(report.rawLogs[0].lastAtLocal, '12-06 01:40:16');
  assert.equal(report.rawLogs[0].text, 'kuro.lab.example.com 反代访问异常（HTTP 502）');
  assert.ok(report.headline.includes('12-06 01:40'));
  assert.ok(report.headline.includes('kuro.lab.example.com'));
  assert.ok(report.headline.includes('3 次'));
  assert.ok(report.headline.includes('夜间免打扰'));

  assert.ok(report.facts.length >= 2 && report.facts.length <= 4);
  assert.ok(report.facts.some((f) => f.label === '影响对象' && f.value === 'kuro.lab.example.com'));
  assert.ok(report.facts.some((f) => f.label === '发生时间' && f.value === '12-06 01:40'));
  assert.ok(report.facts.some((f) => f.label === '触发频次' && f.value === '共 3 次'));
  assert.ok(report.facts.some((f) => f.label === '监控来源' && f.value === '基础设施 · openlucky'));

  assert.deepEqual(
    report.suggestedActions.map((a) => a.label),
    ['排查异常根因', '检查当前是否恢复', '给出防复发建议']
  );

  const md = formatDotReportMarkdown(report);
  assert.ok(!md.includes('· kuro.lab.example.com'), 'Markdown must not repeat · kuro.lab.example.com');
  assert.ok(!md.includes('2026-12-05T17:40:16.418Z'), 'Markdown must not dump raw UTC ISO timestamps');
  assert.ok(md.includes('12-06 01:40:16'), 'Markdown must show Asia/Shanghai local time');
  assert.ok(md.includes('重复 3 次'), 'Markdown must collapse duplicate log lines with count');
});

test('Multi-timestamp raw logs preserve earliest and latest Asia/Shanghai time range', () => {
  const raw = [
    '[2026-12-05T17:40:16.000Z] [openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
    '[2026-12-05T17:45:02.000Z] [openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
  ].join('\n');

  const report = buildDotReportPayload({
    kind: 'event',
    source: 'infra',
    severity: 'high',
    rawDetail: raw,
  });

  assert.equal(report.rawLogs.length, 1);
  assert.equal(report.rawLogs[0].count, 2);
  assert.equal(report.rawLogs[0].firstAtLocal, '12-06 01:40:16');
  assert.equal(report.rawLogs[0].lastAtLocal, '12-06 01:45:02');
  assert.equal(report.rawLogs[0].timeRangeLocal, '12-06 01:40:16 ~ 12-06 01:45:02');
});

test('dnd_wakeup_flush: groups duplicate items with Beijing times & renders clean 早安补送 Markdown', () => {
  const report = buildDotReportPayload({
    kind: 'dnd_wakeup_flush',
    title: '早安补送 · 夜间免打扰期间暂存 3 条重要动态',
    source: 'dnd',
    sourceLabel: '早安补送',
    severity: 'high',
    occurredAt: '2026-12-06T00:05:00.000Z',
    items: [
      {
        source: 'infra',
        summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
        severity: 'high',
        occurredAt: '2026-12-05T17:40:16.000Z',
      },
      {
        source: 'infra',
        summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
        severity: 'high',
        occurredAt: '2026-12-05T17:45:00.000Z',
      },
      {
        source: 'gmail',
        summary: 'billing@cloudflare.com: 域名续费提醒',
        severity: 'medium',
        occurredAt: '2026-12-05T19:10:00.000Z',
      },
    ],
  });

  assert.equal(report.kind, 'dnd_wakeup_flush');
  assert.equal(report.dndDeferred, true);
  assert.equal(report.occurrenceCount, 3);
  assert.equal(report.items.length, 2, 'Identical infra alerts should be grouped');
  assert.equal(report.items[0].title, 'kuro.lab.example.com 反代访问异常（HTTP 502）');
  assert.equal(report.items[0].count, 2);
  assert.equal(report.items[0].timeRangeLocal, '12-06 01:40 ~ 12-06 01:45');
  assert.equal(report.items[1].source, 'gmail');
  assert.equal(report.items[1].occurredAtLocal, '12-06 03:10');
  assert.deepEqual(
    report.suggestedActions.map((a) => a.label),
    ['按优先级排处理顺序', '展开最紧急的一项']
  );

  const md = formatDotReportMarkdown(report);
  assert.ok(md.includes('早安补送'));
  assert.ok(md.includes('kuro.lab.example.com 反代访问异常（HTTP 502）'));
  assert.ok(md.includes('触发 2 次'));
  assert.ok(md.includes('billing@cloudflare.com'));
  assert.ok(!md.includes('· kuro.lab.example.com'));
});

test('schedule_report and daily_briefing: produce structured Dot payloads & clean Markdown', () => {
  const sched = buildDotReportPayload({
    kind: 'schedule_report',
    title: '早间集群巡检',
    source: 'schedule',
    sourceLabel: '定时巡检',
    severity: 'info',
    reason: '按计划自动执行',
    summary: '【定时巡检回执 · 早间集群巡检】已在本地调度引擎按计划触发：检查全部 VPS 与 PVE 状态并汇报',
    rawDetail: '检查全部 VPS 与 PVE 状态并汇报',
    occurredAt: '2026-12-05T01:00:05.000Z',
  });

  assert.equal(sched.kind, 'schedule_report');
  assert.equal(sched.occurredAtLocal, '12-05 09:00');
  assert.ok(!sched.headline.includes('【定时巡检回执'));
  assert.ok(sched.facts.some((f) => f.label === '计划名称' && f.value === '早间集群巡检'));
  assert.ok(sched.facts.some((f) => f.label === '巡检目标'));
  assert.equal(sched.rawLogs.length, 0);
  assert.ok(sched.suggestedActions.length >= 2);

  const brief = buildDotReportPayload({
    kind: 'daily_briefing',
    title: '早安简报 · 2026-12-06',
    source: 'briefing',
    sourceLabel: '早安简报',
    severity: 'high',
    reason: '全数据源已汇总',
    headline: '今日要点：基础设施有 1 条异常动态，1 封未读重要邮件。',
    occurredAt: '2026-12-06T00:35:00.000Z',
    sections: [
      {
        key: 'infra',
        title: '家庭服务与安全',
        items: [
          {
            label: 'kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
            detail: 'openlucky · kuro.lab.example.com',
            severity: 'high',
          },
        ],
      },
      {
        key: 'gmail',
        title: '重要邮件',
        items: [
          {
            label: '域名续费账单通知',
            detail: 'billing@cloudflare.com',
            severity: 'warn',
          },
        ],
      },
    ],
  });

  assert.equal(brief.kind, 'daily_briefing');
  assert.equal(brief.occurredAtLocal, '12-06 08:35');
  assert.equal(brief.items.length, 2);
  assert.equal(brief.items[0].title, 'kuro.lab.example.com 反代访问异常（HTTP 502）');
  const briefMd = formatDotReportMarkdown(brief);
  assert.ok(briefMd.includes('早安简报'));
  assert.ok(briefMd.includes('kuro.lab.example.com 反代访问异常（HTTP 502）'));
  assert.ok(!briefMd.includes('· kuro.lab.example.com'));
});

test('End-to-end DB: openNotificationSession, proactive events, DND flush, daily briefing, and local schedule attach meta.dotReport', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // 1. Seed 3 duplicate infra events and test listAssistantNotifications + openNotificationSession
    const evTs = '2026-12-05T17:40:16.418Z';
    const insertEvent = db.db.prepare(
      `INSERT INTO assistant_events (
        id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
        status, reason, model_used, created_at, processed_at
      ) VALUES (?, 'infra', 'openlucky_1', ?, ?, 88, '[]', 'notified', ?, 'rule_heuristic', ?, ?)`
    );
    for (let i = 1; i <= 3; i++) {
      insertEvent.run(
        `aevt_dup_${i}`,
        `kuro_502_${i}`,
        '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
        '命中基础设施异常（夜间免打扰暂存，次日解除后送达）',
        evTs,
        evTs
      );
    }

    const listRes = listAssistantNotifications(db, { includeRead: true, limit: 20 });
    const infraNotif = listRes.items.find((it) => it.source === 'infra');
    assert.ok(infraNotif);
    assert.equal(infraNotif.title, 'kuro.lab.example.com 反代访问异常（HTTP 502）');
    assert.ok(!infraNotif.summary.includes('· kuro.lab.example.com'));
    assert.equal(infraNotif.occurrenceCount, 3);

    const opened = openNotificationSession(db, { key: infraNotif.key }, 'admin');
    assert.equal(opened.ok, true);
    assert.equal(opened.created, true);
    const notifMsg = db.db
      .prepare('SELECT content, meta_json FROM agent_chat_messages WHERE room_id = ?')
      .get(opened.roomId);
    assert.ok(notifMsg);
    const notifMeta = JSON.parse(notifMsg.meta_json);
    assert.equal(notifMeta.notificationKey, infraNotif.key);
    assert.equal(notifMeta.source, 'infra');
    assert.equal(notifMeta.severity, 'high');
    assert.equal(notifMeta.occurrenceCount, 3);
    assert.equal(notifMeta.actor, 'admin');
    assert.ok(notifMeta.dotReport);
    assert.equal(notifMeta.dotReport.channel, 'openlucky');
    assert.equal(notifMeta.dotReport.target, 'kuro.lab.example.com');
    assert.equal(notifMeta.dotReport.dndDeferred, true);
    assert.equal(notifMeta.dotReport.rawLogs.length, 1);
    assert.equal(notifMeta.dotReport.rawLogs[0].count, 3);
    assert.ok(!notifMsg.content.includes('· kuro.lab.example.com'));
    assert.ok(!notifMsg.content.includes('2026-12-05T17:40:16.418Z'));

    // 2. Proactive alert (daytime) + DND wakeup flush attach meta.dotReport
    createConcern(db, {
      title: '反代 502 异常',
      criteria: '关注反代访问异常 HTTP 502 告警',
      sources: ['infra'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
      cooldownMinutes: 30,
    });

    const daytime = new Date('2026-12-06T06:00:00.000Z'); // 14:00 CST
    const proactiveRes = await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_day_1',
      title: 'kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      dedupeKey: 'sec:day_502',
      meta: { severity: 'danger' },
      nowDate: daytime,
      skipLlm: true,
    });
    assert.ok(proactiveRes.message?.meta?.dotReport);
    assert.equal(proactiveRes.message.meta.dotReport.title, 'kuro.lab.example.com 反代访问异常（HTTP 502）');
    assert.equal(proactiveRes.message.meta.dotReport.channel, 'openlucky');
    assert.ok(!proactiveRes.message.content.includes('· kuro.lab.example.com'));

    const lateNight = new Date('2026-12-06T15:30:00.000Z'); // 23:30 CST
    await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_night_502',
      title: 'nas.example.com 反代访问异常 HTTP 502 · nas.example.com',
      summary: '[openlucky/danger] nas.example.com 反代访问异常 HTTP 502 · nas.example.com',
      dedupeKey: 'sec:night_502',
      meta: { severity: 'danger' },
      nowDate: lateNight,
      skipLlm: true,
    });
    const morning = new Date('2026-12-07T00:05:00.000Z'); // 08:05 CST
    const flushed = flushDeferredDndEvents(db, { nowDate: morning });
    assert.equal(flushed.flushed, 1);
    assert.ok(flushed.message?.meta?.dotReport);
    assert.equal(flushed.message.meta.dotReport.kind, 'dnd_wakeup_flush');
    assert.equal(flushed.message.meta.dotReport.items.length, 1);
    assert.ok(flushed.message.content.includes('早安补送'));
    assert.ok(flushed.message.content.includes('nas.example.com'));
    assert.ok(!flushed.message.content.includes('· nas.example.com'));

    // 3. Daily briefing exposes structured dotReport
    const brief = await generateDailyBriefing(db, {
      kind: 'morning',
      force: true,
      nowDate: morning,
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(brief.dotReport);
    assert.equal(brief.dotReport.kind, 'daily_briefing');
    assert.equal(brief.dotReport.sourceLabel, '早安简报');

    // 4. Local schedule room_message attaches meta.dotReport
    const baseMs = fromShanghaiParts(2026, 12, 5, 8, 55, 0);
    const savedSched = await saveUnifiedSchedule(
      { db, dsh: null },
      {
        engine: 'local',
        name: '早间集群巡检',
        goal: '检查全部 VPS 与 PVE 状态并汇报',
        scheduleType: 'once',
        dateYmd: '2026-12-05',
        timeHm: '09:00',
        targetType: 'room_message',
        roleId: 'chief',
        nowMs: baseMs,
      }
    );
    const tickRes = await tickLocalSchedules({
      db,
      dsh: null,
      nowMs: fromShanghaiParts(2026, 12, 5, 9, 0, 5),
    });
    assert.equal(tickRes.triggeredCount, 1);
    const schedMsg = db.db
      .prepare("SELECT content, meta_json FROM agent_chat_messages WHERE route_mode = 'schedule' ORDER BY created_at DESC LIMIT 1")
      .get();
    assert.ok(schedMsg);
    const schedMeta = JSON.parse(schedMsg.meta_json);
    assert.equal(schedMeta.scheduleId, savedSched.schedule.id);
    assert.equal(schedMeta.scheduleName, '早间集群巡检');
    assert.ok(schedMeta.dotReport);
    assert.equal(schedMeta.dotReport.kind, 'schedule_report');
    assert.equal(schedMeta.dotReport.title, '早间集群巡检');
    assert.ok(schedMsg.content.includes('早间集群巡检'));
  } finally {
    cleanup();
  }
});
