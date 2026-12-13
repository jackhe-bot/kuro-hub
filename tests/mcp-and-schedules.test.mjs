import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../server/config.mjs';
import { HubDatabase } from '../server/db.mjs';
import { AuthManager, hashPassword } from '../server/auth.mjs';
import { HeadscaleAdapter } from '../server/adapters/headscale.mjs';
import { HeadscaleDnsAdapter } from '../server/adapters/headscale-dns.mjs';
import { OpenLuckyAdapter } from '../server/adapters/openlucky.mjs';
import { WafAdapter } from '../server/adapters/waf.mjs';
import { PveAdapter } from '../server/adapters/pve.mjs';
import { DshAdapter } from '../server/adapters/dsh.mjs';
import { HubScheduler } from '../server/scheduler.mjs';
import { createPersonalLockManager } from '../server/routes/personal.mjs';
import { sendError } from '../server/http-utils.mjs';

import {
  computeNextRunMs,
  deleteUnifiedSchedule,
  ensureScheduleSchema,
  fromShanghaiParts,
  getScheduleRunDetail,
  listScheduleRuns,
  listUnifiedSchedules,
  parseCronExpression,
  runUnifiedScheduleNow,
  saveUnifiedSchedule,
  seedDefaultSkillGithubSyncSchedule,
  tickLocalSchedules,
  toggleUnifiedSchedule,
  toShanghaiParts,
} from '../server/agent-schedules.mjs';

import {
  MCP_SCOPES,
  createMcpToken,
  ensureMcpSchema,
  getMcpToolsCatalog,
  handleMcpRoutes,
} from '../server/routes/mcp.mjs';
import {
  ALL_EXTERNAL_MCPS,
  ALL_HOMENET_SCOPES,
  resolveEffectiveScopesForRole,
} from '../server/lib/role-mcp-policy.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRIDGE_BIN = path.resolve(__dirname, '../scripts/homenet-mcp-stdio.mjs');

function makeTempTestHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-mcp-sched-'));
  const config = loadConfig({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: tmpDir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-admin-static-token-123456',
  });

  const db = new HubDatabase(config);
  const auth = new AuthManager(config, db);
  const headscale = new HeadscaleAdapter(config);
  const headscaleDns = new HeadscaleDnsAdapter(config);
  const openlucky = new OpenLuckyAdapter(config);
  const waf = new WafAdapter(config);
  const pve = new PveAdapter(config, db);
  const dsh = new DshAdapter(config, db);
  const scheduler = new HubScheduler(config, db, { openlucky, waf, pve });
  const personalLock = createPersonalLockManager(db);
  const startedAt = Date.now() - 5000;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const user = auth.authenticateRequest(req);
      const ctx = {
        req,
        res,
        url,
        pathname,
        config,
        db,
        auth,
        headscale,
        headscaleDns,
        openlucky,
        waf,
        pve,
        dsh,
        scheduler,
        personalLock,
        user,
        startedAt,
      };
      const handled = await handleMcpRoutes(ctx);
      if (handled !== false) return;
      sendError(res, 404, 'Not found');
    } catch (err) {
      sendError(res, Number(err?.statusCode || 500), err?.message || 'Internal error', err?.extra || {});
    }
  });

  return {
    tmpDir,
    config,
    db,
    auth,
    headscale,
    openlucky,
    waf,
    pve,
    dsh,
    scheduler,
    personalLock,
    server,
    async listen() {
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          resolve(`http://127.0.0.1:${addr.port}`);
        });
      });
    },
    async close() {
      scheduler.stop();
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function postMcpRpc(baseUrl, token, payload, extraHeaders = {}) {
  const res = await fetch(`${baseUrl}/api/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? JSON.parse(text) : null,
  };
}

describe('1. Asia/Shanghai 5-Field Cron & Dual-Engine Schedule Module', () => {
  test('parses standard 5-field Cron and calculates exact UTC+8 next_run_at', () => {
    const parsed = parseCronExpression('*/15 9-18 * * 1-5');
    assert.deepEqual(parsed.minute.sorted, [0, 15, 30, 45]);
    assert.equal(parsed.hour.sorted[0], 9);
    assert.equal(parsed.hour.sorted.at(-1), 18);
    assert.deepEqual(parsed.dow.sorted, [1, 2, 3, 4, 5]);

    // Sunday 7 maps to 0
    const sunParsed = parseCronExpression('30 8 * * 0,7');
    assert.deepEqual(sunParsed.dow.sorted, [0]);

    // Base time: Friday 2026-12-04 18:50:00 Asia/Shanghai
    const baseMs = fromShanghaiParts(2026, 12, 4, 18, 50, 0);
    // Weekday cron 9-18 */15 -> Friday 18:50 is past 18:45, so jumps over Sat/Sun to Monday 2026-12-07 09:00 CST!
    const nextWeekdayCron = computeNextRunMs(
      { scheduleType: 'cron', cronExpr: '*/15 9-18 * * 1-5' },
      baseMs
    );
    const parts = toShanghaiParts(nextWeekdayCron);
    assert.equal(parts.year, 2026);
    assert.equal(parts.month, 12);
    assert.equal(parts.day, 7);
    assert.equal(parts.weekday, 1); // Monday
    assert.equal(parts.hour, 9);
    assert.equal(parts.minute, 0);

    // Leap day cron: 0 0 29 2 * from 2026-12-04 -> 2028-02-29 00:00 CST
    const nextLeap = computeNextRunMs(
      { scheduleType: 'cron', cronExpr: '0 0 29 2 *' },
      baseMs
    );
    const leapParts = toShanghaiParts(nextLeap);
    assert.equal(leapParts.year, 2028);
    assert.equal(leapParts.month, 2);
    assert.equal(leapParts.day, 29);

    // Interval, daily, weekdays, weekly, once
    assert.equal(
      computeNextRunMs({ scheduleType: 'interval', intervalMinutes: 30 }, baseMs),
      baseMs + 30 * 60_000
    );
    assert.equal(
      computeNextRunMs({ scheduleType: 'daily', timeHm: '09:00' }, baseMs),
      fromShanghaiParts(2026, 12, 5, 9, 0, 0)
    );
    assert.equal(
      computeNextRunMs({ scheduleType: 'weekdays', timeHm: '09:30' }, baseMs),
      fromShanghaiParts(2026, 12, 7, 9, 30, 0)
    );
    assert.equal(
      computeNextRunMs({ scheduleType: 'weekly', weekday: 0, timeHm: '20:15' }, baseMs),
      fromShanghaiParts(2026, 12, 6, 20, 15, 0) // Sunday
    );
    assert.equal(
      computeNextRunMs({ scheduleType: 'once', dateYmd: '2026-12-31', timeHm: '23:59' }, baseMs),
      fromShanghaiParts(2026, 12, 31, 23, 59, 0)
    );

    // Reject invalid Cron expressions with statusCode 400
    for (const bad of ['* * * *', '0 0 * * * *', '60 * * * *', '0 24 * * *', '0 9 31 2 *', '*/0 * * * *']) {
      assert.throws(
        () => computeNextRunMs({ scheduleType: 'cron', cronExpr: bad }, baseMs),
        (err) => err.statusCode === 400
      );
    }
  });

  test('executes local schedules via tickLocalSchedules, advances cron, and finishes once schedules', async () => {
    const harness = makeTempTestHarness();
    try {
      ensureScheduleSchema(harness.db);
      const baseMs = fromShanghaiParts(2026, 12, 5, 8, 55, 0);

      const savedCron = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '早间集群巡检',
          goal: '检查全部 VPS 与 PVE 状态并汇报',
          scheduleType: 'cron',
          cronExpr: '0 9 * * *',
          targetType: 'room_message',
          roleId: 'operator',
          nowMs: baseMs,
        }
      );
      assert.equal(savedCron.schedule.nextRunAt, fromShanghaiParts(2026, 12, 5, 9, 0, 0));

      const savedOnce = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '一次性割接提醒',
          goal: '提醒执行凌晨网关割接复核',
          scheduleType: 'once',
          dateYmd: '2026-12-05',
          timeHm: '09:00',
          targetType: 'dsh_role',
          roleId: 'chief',
          nowMs: baseMs,
        }
      );
      assert.equal(savedOnce.schedule.enabled, true);
      assert.equal(savedOnce.schedule.finished, false);

      // Tick at 09:00:05 CST -> both schedules fire
      const tickAtMs = fromShanghaiParts(2026, 12, 5, 9, 0, 5);
      const tickRes = await tickLocalSchedules({
        db: harness.db,
        dsh: harness.dsh,
        nowMs: tickAtMs,
      });
      assert.equal(tickRes.triggeredCount, 2);

      // Verify cron schedule advanced to 2026-12-06 09:00 CST and remains enabled
      const unified = await listUnifiedSchedules({ db: harness.db, dsh: harness.dsh });
      assert.equal(unified.dshSynced, false);
      const cronAfter = unified.items.find((i) => i.id === savedCron.schedule.id);
      assert.equal(cronAfter.enabled, true);
      assert.equal(cronAfter.nextRunAt, fromShanghaiParts(2026, 12, 6, 9, 0, 0));
      assert.equal(cronAfter.lastStatus, 'completed');

      // Verify once schedule marked enabled=false, finished=true, nextRunAt=null
      const onceAfter = unified.items.find((i) => i.id === savedOnce.schedule.id);
      assert.equal(onceAfter.enabled, false);
      assert.equal(onceAfter.finished, true);
      assert.equal(onceAfter.nextRunAt, null);

      // Second tick at 09:01:00 CST does NOT re-trigger either
      const tickRes2 = await tickLocalSchedules({
        db: harness.db,
        dsh: harness.dsh,
        nowMs: fromShanghaiParts(2026, 12, 5, 9, 1, 0),
      });
      assert.equal(tickRes2.triggeredCount, 0);

      // Verify run history & detail
      const runs = await listScheduleRuns(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: savedCron.schedule.id }
      );
      assert.equal(runs.items.length, 1);
      assert.equal(runs.items[0].status, 'completed');
      assert.ok(runs.items[0].messageId, 'room_message target should record agent messageId');

      const detail = await getScheduleRunDetail(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', reportId: runs.items[0].id }
      );
      assert.equal(detail.report.id, runs.items[0].id);
    } finally {
      await harness.close();
    }
  });

  test('seeds default weekly Skill GitHub sync schedule idempotently and never recreates after deletion', async () => {
    const harness = makeTempTestHarness();
    try {
      ensureScheduleSchema(harness.db);

      const seeded = harness.db.db
        .prepare('SELECT * FROM agent_chat_schedules WHERE id = ?')
        .get('sched_skill_github_sync_weekly');
      assert.ok(seeded, 'sched_skill_github_sync_weekly should be seeded on schema init');
      assert.equal(seeded.name, 'Skill GitHub 源定期检查与升级评估');
      assert.equal(seeded.schedule_type, 'weekly');
      assert.equal(seeded.weekday, 1);
      assert.equal(seeded.time_hm, '10:00');
      assert.equal(seeded.interval_minutes, 0);
      assert.equal(seeded.target_type, 'room_message');
      assert.equal(seeded.room_id, 'room-assistant-main');
      assert.equal(seeded.role_id, 'chief');
      assert.equal(seeded.enabled, 1);
      assert.ok(Number.isFinite(seeded.next_run_at) && seeded.next_run_at > 0);
      assert.match(seeded.goal, /sourceUrl/);

      const flagRow = harness.db.db
        .prepare("SELECT value_json FROM settings WHERE key = 'skill_github_sync_schedule_seeded_v1'")
        .get();
      assert.equal(flagRow?.value_json, '1');

      // Re-running seed helper must not duplicate
      assert.equal(seedDefaultSkillGithubSyncSchedule(harness.db), false);
      const countBeforeDelete = harness.db.db
        .prepare('SELECT COUNT(*) AS cnt FROM agent_chat_schedules WHERE id = ?')
        .get('sched_skill_github_sync_weekly').cnt;
      assert.equal(countBeforeDelete, 1);

      // Delete via unified API and verify neither seed helper nor fresh DB ensureScheduleSchema recreates it
      await deleteUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: 'sched_skill_github_sync_weekly' }
      );
      assert.equal(seedDefaultSkillGithubSyncSchedule(harness.db), false);

      const reopenedDb = new HubDatabase(harness.config);
      try {
        ensureScheduleSchema(reopenedDb);
        const afterReopen = reopenedDb.db
          .prepare('SELECT * FROM agent_chat_schedules WHERE id = ?')
          .get('sched_skill_github_sync_weekly');
        assert.equal(afterReopen, undefined, 'deleted seeded schedule must never be recreated');
      } finally {
        reopenedDb.close();
      }
    } finally {
      await harness.close();
    }
  });

  test('strictly enforces 9-key DSH desk plan-save contract and unique idempotency keys on plan-run', async () => {
    const harness = makeTempTestHarness();
    try {
      // Demo DSH (not live ready) rejects engine='dsh' writes with 400
      await assert.rejects(
        () =>
          saveUnifiedSchedule(
            { db: harness.db, dsh: harness.dsh },
            {
              engine: 'dsh',
              name: '未连接测试',
              goal: 'test',
              freq: 'daily',
              time: '09:00',
            }
          ),
        (err) => err.statusCode === 400
      );

      // Construct strict mock DSH verifying exact desk_business.py & schedule_model.py contract
      const deskCalls = [];
      const mockPlans = [];
      const mockDsh = {
        isLiveReady: () => true,
        getEffectiveConfig: () => ({ defaultAcpModel: 'antigravity/gemini-4-neon' }),
        async desk(op, args = {}, opts = {}) {
          deskCalls.push({ op, args: structuredClone(args), opts: structuredClone(opts) });
          if (op === 'plans') {
            return { plans: mockPlans };
          }
          if (op === 'plan-save') {
            // Strict 9-key assertion for custom kind!
            const requiredNineKeys = [
              'id',
              'name',
              'goal',
              'freq',
              'kind',
              'time',
              'date',
              'weekday',
              ...(args.kind === 'custom' ? ['execution'] : []),
            ];
            assert.deepEqual(Object.keys(args).sort(), [...requiredNineKeys].sort());
            if (args.kind === 'custom') {
              assert.equal(Object.keys(args).length, 9);
              assert.deepEqual(Object.keys(args.execution).sort(), ['effort', 'model']);
            }
            if (args.freq !== 'once') {
              assert.strictEqual(args.date, '');
            }
            assert.equal(Number.isInteger(args.weekday), true);
            assert.ok(args.weekday >= 0 && args.weekday <= 6);

            const savedPlan = {
              ...args,
              enabled: true,
              finished: false,
              next: '2026-12-06T01:00:00Z',
            };
            mockPlans.push(savedPlan);
            return { plan: savedPlan };
          }
          if (op === 'plan-toggle') {
            assert.deepEqual(Object.keys(args), ['id']);
            return { ok: true, id: args.id, enabled: false };
          }
          if (op === 'plan-run') {
            assert.deepEqual(Object.keys(args), ['id']);
            assert.ok(opts.idempotencyKey, 'plan-run must supply explicit idempotencyKey');
            return { ok: true, taskId: `task_${opts.idempotencyKey.slice(-8)}` };
          }
          if (op === 'plan-delete') {
            assert.deepEqual(Object.keys(args), ['id']);
            return { ok: true };
          }
          if (op === 'reports') {
            return { items: [{ id: 'rep_1', plan: args.id, title: '日报', runStatus: 'completed' }], before: null };
          }
          if (op === 'report') {
            return { id: args.id, plan: 'plan_1', title: '日报', answer: '一切正常', runStatus: 'completed' };
          }
          throw new Error(`Unexpected desk op: ${op}`);
        },
      };

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: mockDsh },
        {
          engine: 'dsh',
          name: '12机每日巡检',
          goal: '汇总 DSH 节点负载与队列堆积',
          freq: 'daily',
          kind: 'custom',
          time: '09:30',
          execution: {
            model: 'antigravity/gemini-4-carbon',
            effort: 'high',
            ignoredExtraField: 'must-be-stripped',
          },
        }
      );
      assert.equal(saved.engine, 'dsh');
      assert.match(saved.schedule.id, /^plan_[a-z0-9_-]+$/);

      const listRes = await listUnifiedSchedules({ db: harness.db, dsh: mockDsh });
      assert.equal(listRes.dshSynced, true);
      assert.equal(listRes.summary.dshCount, 1);

      await toggleUnifiedSchedule(
        { db: harness.db, dsh: mockDsh },
        { engine: 'dsh', id: saved.schedule.id }
      );

      const run1 = await runUnifiedScheduleNow(
        { db: harness.db, dsh: mockDsh },
        { engine: 'dsh', id: saved.schedule.id }
      );
      const run2 = await runUnifiedScheduleNow(
        { db: harness.db, dsh: mockDsh },
        { engine: 'dsh', id: saved.schedule.id }
      );
      assert.notEqual(
        run1.idempotencyKey,
        run2.idempotencyKey,
        'Each manual plan-run MUST generate a distinct Idempotency-Key for desk_slots.slot PK'
      );

      const reports = await listScheduleRuns(
        { db: harness.db, dsh: mockDsh },
        { engine: 'dsh', id: saved.schedule.id }
      );
      assert.equal(reports.items.length, 1);

      const repDetail = await getScheduleRunDetail(
        { db: harness.db, dsh: mockDsh },
        { engine: 'dsh', reportId: 'rep_1' }
      );
      assert.equal(repDetail.report.answer, '一切正常');

      await deleteUnifiedSchedule(
        { db: harness.db, dsh: mockDsh },
        { engine: 'dsh', id: saved.schedule.id }
      );

      assert.deepEqual(
        deskCalls.map((c) => c.op),
        ['plan-save', 'plans', 'plan-toggle', 'plan-run', 'plan-run', 'reports', 'report', 'plan-delete']
      );
    } finally {
      await harness.close();
    }
  });
});

describe('2. Streamable HTTP MCP Server, Token Scope Isolation, Guards & Stdio Bridge', () => {
  let harness;
  let baseUrl;
  let readOnlyRawToken;
  let fullScopeRawToken;

  before(async () => {
    harness = makeTempTestHarness();
    ensureMcpSchema(harness.db);
    baseUrl = await harness.listen();

    // Configure secondary ledger PIN ("246810")
    harness.db.setPersonalSecurity('ledger_pin_hash', hashPassword('246810'));
  });

  after(async () => {
    await harness.close();
  });

  test('verifies tool catalog names <= 32 chars and manages MCP tokens storing SHA-256 hash only', async () => {
    const catalog = getMcpToolsCatalog();
    assert.equal(catalog.length, 56);
    for (const tool of catalog) {
      assert.ok(
        tool.name.length <= 32,
        `Tool "${tool.name}" length ${tool.name.length} must be <= 32`
      );
      assert.ok(MCP_SCOPES.includes(tool.scope));
    }

    // Create read-only token via /api/mcp-admin/tokens
    const createReadRes = await fetch(`${baseUrl}/api/mcp-admin/tokens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Token': harness.config.adminToken,
      },
      body: JSON.stringify({ name: 'DSH-ReadOnly', scopes: ['read'] }),
    });
    assert.equal(createReadRes.status, 201);
    const createReadData = await createReadRes.json();
    assert.match(createReadData.rawToken, /^hm_mcp_[0-9a-f]{48}$/);
    readOnlyRawToken = createReadData.rawToken;

    // Verify DB stores SHA-256 hash ONLY and never plaintext rawToken
    const rawRow = harness.db.db
      .prepare('SELECT * FROM agent_mcp_tokens WHERE id = ?')
      .get(createReadData.token.id);
    assert.equal(
      rawRow.token_hash,
      crypto.createHash('sha256').update(readOnlyRawToken, 'utf8').digest('hex')
    );
    assert.ok(!JSON.stringify(rawRow).includes(readOnlyRawToken));
    assert.equal(rawRow.token_prefix, `${readOnlyRawToken.slice(0, 11)}...`);

    // Create full-scope token for write/high_risk/notes/ledger tests
    const fullCreated = createMcpToken(harness.db, {
      name: 'Ops-Full',
      scopes: [...MCP_SCOPES],
    });
    fullScopeRawToken = fullCreated.rawToken;

    // Overview endpoint returns universal connection guide and hides rawToken
    const ovRes = await fetch(`${baseUrl}/api/mcp-admin/overview`, {
      headers: { 'X-Admin-Token': harness.config.adminToken },
    });
    assert.equal(ovRes.status, 200);
    const ovData = await ovRes.json();
    assert.equal(ovData.tokens.length, 2);
    assert.ok(!JSON.stringify(ovData.tokens).includes(readOnlyRawToken));
    assert.equal(ovData.connectionGuides.guides.length, 1);
    const universalGuide = ovData.connectionGuides.guides.find((g) => g.id === 'universal-http');
    assert.ok(universalGuide);
    assert.ok(universalGuide.snippet.includes('/api/mcp'));
    assert.ok(Array.isArray(ovData.mcpServers));
  });

  test('enforces strict scope visibility in tools/list and denies unauthorized tools/call', async () => {
    // Unauthenticated request -> 401
    const unauth = await postMcpRpc(baseUrl, '', {
      jsonrpc: '2.0',
      id: 1,
      method: 'ping',
    });
    assert.equal(unauth.status, 401);

    // Initialize negotiation (2024-11-05 & 2025-03-26) + Mcp-Session-Id
    const initRes = await postMcpRpc(baseUrl, readOnlyRawToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test', version: '1.0' } },
    });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.body.result.protocolVersion, '2024-11-05');
    const sid = initRes.headers.get('mcp-session-id');
    assert.ok(sid && sid.startsWith('mcp_'));

    // Notification returns 202 Accepted with empty body
    const notifRes = await postMcpRpc(
      baseUrl,
      readOnlyRawToken,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { 'Mcp-Session-Id': sid }
    );
    assert.equal(notifRes.status, 202);
    assert.equal(notifRes.body, null);

    // GET /api/mcp with Accept: text/event-stream returns 405 per stateless Streamable HTTP spec
    const sseProbe = await fetch(`${baseUrl}/api/mcp`, {
      headers: {
        Authorization: `Bearer ${readOnlyRawToken}`,
        Accept: 'text/event-stream',
      },
    });
    assert.equal(sseProbe.status, 405);

    // tools/list for read-only token ONLY exposes the 25 read tools (incl. hub_session_*, hub_subagent_* & skill_*)
    const listRead = await postMcpRpc(baseUrl, readOnlyRawToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    assert.equal(listRead.body.result.tools.length, 25);
    const exposedNames = new Set(listRead.body.result.tools.map((t) => t.name));
    assert.equal(exposedNames.has('overview_get'), true);
    assert.equal(exposedNames.has('vault_list_keys'), true);
    assert.equal(exposedNames.has('vault_issue_lease'), false);
    assert.equal(exposedNames.has('hub_session_list'), true);
    assert.equal(exposedNames.has('hub_session_read'), true);
    assert.equal(exposedNames.has('skill_list'), true);
    assert.equal(exposedNames.has('skill_load'), true);
    assert.equal(exposedNames.has('hub_session_create'), false);
    assert.equal(exposedNames.has('portal_upsert_item'), false);
    assert.equal(exposedNames.has('pve_power_admin'), false);
    assert.equal(exposedNames.has('personal_ledger_manage'), false);

    // Calling write / high_risk / personal_ledger tools with read-only token is denied
    for (const forbiddenTool of ['portal_upsert_item', 'pve_power_admin', 'personal_ledger_manage']) {
      const callRes = await postMcpRpc(baseUrl, readOnlyRawToken, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: forbiddenTool, arguments: { action: 'overview' } },
      });
      assert.equal(callRes.body.result.isError, true);
      const parsed = JSON.parse(callRes.body.result.content[0].text);
      assert.equal(parsed.denied, true);
    }
  });

  test('executes cross-domain tools: overview, portal optimistic upsert, protected PVE guardrail, notes, and PIN-locked ledger', async () => {
    const callTool = async (name, args = {}) => {
      const r = await postMcpRpc(baseUrl, fullScopeRawToken, {
        jsonrpc: '2.0',
        id: crypto.randomInt(1000, 999999),
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.equal(r.status, 200);
      return {
        isError: r.body.result.isError,
        data: JSON.parse(r.body.result.content[0].text),
      };
    };

    // 1. Overview & Subscriptions YAML preview
    const ov = await callTool('overview_get');
    assert.equal(ov.isError, false);
    assert.ok(ov.data.summary.vpsTotal >= 3);

    const subs = await callTool('subscriptions_list', { subscriptionId: 'sub_main_demo' });
    assert.equal(subs.isError, false);
    assert.ok(subs.data.detail.yaml.includes('proxies:'));

    // 2. Portal safe single-card optimistic lock upsert
    const p1 = await callTool('portal_upsert_item', {
      target: 'service',
      action: 'upsert',
      id: 's-grafana',
      name: 'Grafana 监控',
      href: 'https://grafana.example.com',
      icon: '/i/vps-monitor',
      pinned: true,
    });
    assert.equal(p1.isError, false);
    assert.equal(p1.data.revision, 1);

    const p2 = await callTool('portal_upsert_item', {
      target: 'service',
      action: 'upsert',
      id: 's-emby',
      name: 'Emby 影院',
      href: 'https://media.example.com',
      icon: '/i/emby',
    });
    assert.equal(p2.isError, false);
    assert.equal(p2.data.revision, 2);
    assert.equal(p2.data.servicesCount, 2, 'Adding second card must preserve first card');

    const pConflict = await callTool('portal_upsert_item', {
      target: 'service',
      action: 'upsert',
      id: 's-stale',
      name: 'Stale',
      href: 'https://stale.example.com',
      expectedRevision: 1,
    });
    assert.equal(pConflict.isError, true);

    // 3. PVE protected VM 101 (core-services) guardrail
    const pveBlocked = await callTool('pve_power_admin', {
      action: 'power',
      node: 'pve-demo',
      type: 'qemu',
      vmid: 101,
      powerAction: 'stop',
    });
    assert.equal(pveBlocked.isError, true);
    assert.equal(pveBlocked.data.errorCode, 'protected_vm_locked');

    const pveAllowed = await callTool('pve_power_admin', {
      action: 'power',
      node: 'pve-demo',
      type: 'qemu',
      vmid: 101,
      powerAction: 'stop',
      forceProtected: true,
      confirmVmName: 'core-services',
    });
    assert.equal(pveAllowed.isError, false);
    assert.equal(pveAllowed.data.status, 'stopped');

    // 4. Personal Notes CRUD & export
    const createdNote = await callTool('personal_notes_manage', {
      action: 'create',
      title: '机房跳线记录',
      body: '12 机已接入万兆交换机 SFP+ 口 2',
      location: '弱电箱',
    });
    assert.equal(createdNote.isError, false);
    const noteId = createdNote.data.note.id;

    const archivedNote = await callTool('personal_notes_manage', {
      action: 'archive',
      id: noteId,
    });
    assert.equal(archivedNote.data.note.archived, true);

    const exportedMd = await callTool('personal_notes_manage', { action: 'export_md' });
    assert.ok(exportedMd.data.markdown.includes('机房跳线记录'));

    // 5. Personal Ledger secondary PIN lock enforcement
    // 5a. Locked initially -> denied with locked=true
    const lockedAttempt = await callTool('personal_ledger_manage', { action: 'overview' });
    assert.equal(lockedAttempt.isError, true);
    assert.equal(lockedAttempt.data.locked, true);

    // Also verify admin test-tool endpoint STILL enforces secondary PIN lock!
    const adminTestRes = await fetch(`${baseUrl}/api/mcp-admin/test-tool`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Token': harness.config.adminToken,
      },
      body: JSON.stringify({ toolName: 'personal_ledger_manage', arguments: { action: 'overview' } }),
    });
    const adminTestJson = await adminTestRes.json();
    assert.equal(adminTestJson.isError, true);
    assert.equal(adminTestJson.result.locked, true);

    // 5b. Wrong PIN rejected and plaintext PIN NEVER logged
    const badPinRes = await callTool('personal_ledger_lock', {
      action: 'unlock',
      pin: '999999',
    });
    assert.equal(badPinRes.isError, true);

    // 5c. Correct PIN ("246810") unlocks -> create_entry & overview succeed
    const unlockRes = await callTool('personal_ledger_lock', {
      action: 'unlock',
      pin: '246810',
    });
    assert.equal(unlockRes.isError, false);
    assert.equal(unlockRes.data.unlocked, true);

    const addEntry = await callTool('personal_ledger_manage', {
      action: 'create_entry',
      person: '张三',
      kind: 'lend',
      amount: 50000,
      channel: '微信',
      note: '设备合购垫付',
    });
    assert.equal(addEntry.isError, false);
    assert.equal(addEntry.data.entry.amount, 50000);

    const ledgerOv = await callTool('personal_ledger_manage', { action: 'overview' });
    assert.equal(ledgerOv.isError, false);
    assert.equal(ledgerOv.data.summary.totalLent, 50000);

    // 5d. Lock immediately -> subsequent access denied again!
    const relock = await callTool('personal_ledger_lock', { action: 'lock' });
    assert.equal(relock.data.unlocked, false);

    const afterLock = await callTool('personal_ledger_manage', { action: 'overview' });
    assert.equal(afterLock.isError, true);
    assert.equal(afterLock.data.locked, true);

    // 5e. Verify neither "999999" nor "246810" appears anywhere in call logs or audit logs!
    const callLogsDump = JSON.stringify(
      harness.db.db.prepare('SELECT * FROM agent_mcp_call_logs').all()
    );
    const auditLogsDump = JSON.stringify(
      harness.db.db.prepare('SELECT * FROM audit_logs').all()
    );
    assert.equal(callLogsDump.includes('246810'), false);
    assert.equal(callLogsDump.includes('999999'), false);
    assert.equal(auditLogsDump.includes('246810'), false);
    assert.equal(auditLogsDump.includes('999999'), false);
  });

  test('runs scripts/homenet-mcp-stdio.mjs child process end-to-end with scrub-safe HOMENET_MCP_CRED', async () => {
    // Public bridge download endpoint works without auth
    const dlRes = await fetch(`${baseUrl}/api/mcp/bridge.mjs`);
    assert.equal(dlRes.status, 200);
    const dlText = await dlRes.text();
    assert.ok(dlText.includes('HOMENET_MCP_CRED'));

    // Build scrubbed environment (simulate @deepseek-ai/dsh-mcp-client scrubbedParentEnv)
    const scrubbedEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!/KEY|PASSWORD|SECRET|TOKEN/i.test(k)) {
        scrubbedEnv[k] = v;
      }
    }
    scrubbedEnv.HOMENET_MCP_URL = `${baseUrl}/api/mcp`;
    scrubbedEnv.HOMENET_MCP_CRED = readOnlyRawToken;

    const lines = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [BRIDGE_BIN], {
        env: scrubbedEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`Bridge exited with code ${code}: ${stderr}`));
        }
        const parsedLines = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        resolve(parsedLines);
      });

      const inputMessages = [
        {
          jsonrpc: '2.0',
          id: 101,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', clientInfo: { name: 'dsh-worker', version: '1.0' } },
        },
        {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        },
        {
          jsonrpc: '2.0',
          id: 102,
          method: 'tools/list',
        },
        {
          jsonrpc: '2.0',
          id: 103,
          method: 'tools/call',
          params: { name: 'homenet_health', arguments: {} },
        },
      ];

      child.stdin.write(`${inputMessages.map((m) => JSON.stringify(m)).join('\n')}\n`);
      child.stdin.end();
    });

    // Notification produces no stdout line, so exactly 3 JSON-RPC responses for IDs 101, 102, 103
    assert.equal(lines.length, 3);
    assert.equal(lines[0].id, 101);
    assert.equal(lines[0].result.protocolVersion, '2025-03-26');
    assert.equal(lines[1].id, 102);
    assert.equal(lines[1].result.tools.length, 25);
    assert.equal(lines[2].id, 103);
    assert.equal(lines[2].result.isError, false);
    const healthPayload = JSON.parse(lines[2].result.content[0].text);
    assert.equal(healthPayload.ok, true);
    assert.equal(healthPayload.service, 'homenet-hub');
  });

  test('covers all remaining domain tools, WAF zero-downtime toggle, permanent log protection, PIN 429 rate-limit, batch RPC & --cred-file bridge', async () => {
    const callTool = async (name, args = {}, token = fullScopeRawToken) => {
      const r = await postMcpRpc(baseUrl, token, {
        jsonrpc: '2.0',
        id: crypto.randomInt(1000, 999999),
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.equal(r.status, 200);
      return {
        isError: r.body.result.isError,
        data: JSON.parse(r.body.result.content[0].text),
      };
    };

    // 1. JSON-RPC Batch + resources/list + resources/read
    const batchRes = await postMcpRpc(baseUrl, readOnlyRawToken, [
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 999 } },
      { jsonrpc: '2.0', id: 201, method: 'resources/list' },
      {
        jsonrpc: '2.0',
        id: 202,
        method: 'resources/read',
        params: { uri: 'homenet://Architecture-Capabilities' },
      },
    ]);
    assert.equal(batchRes.status, 200);
    assert.equal(Array.isArray(batchRes.body), true);
    assert.equal(batchRes.body.length, 2);
    assert.equal(batchRes.body[0].result.resources.length, 2);
    assert.ok(batchRes.body[1].result.contents[0].text.includes('personal_ledger'));

    // 2. Gateway, IconHub, VPS, Rules, Mesh
    const gwUpsert = await callTool('gateway_route_manage', {
      action: 'upsert',
      domain: 'code.example.com',
      serviceName: 'code-server',
      upstreamUrl: 'http://10.0.0.50:8080',
      authMode: 'gateway',
    });
    assert.equal(gwUpsert.isError, false);
    const gwList = await callTool('gateway_routes_list');
    assert.equal(gwList.data.routes.some((r) => r.domain === 'code.example.com'), true);

    const icons = await callTool('iconhub_list', { search: 'emby' });
    assert.equal(icons.data.filteredTotal >= 1, true);

    const vpsList = await callTool('vps_nodes_list', {
      parseImportText: 'vless://11111111-2222-4333-8444-555555555555@sg.example.com:443?security=tls&type=tcp#SG-Test',
    });
    assert.equal(vpsList.isError, false);
    assert.ok(vpsList.data.parsedImport);

    const createdNode = await callTool('vps_node_manage', {
      action: 'create',
      name: 'SG-MCP-Node',
      region: 'SG',
      domain: 'sg.example.com',
      port: 443,
      protocol: 'vless',
    });
    assert.equal(createdNode.isError, false);

    const rules = await callTool('rules_list');
    assert.ok(rules.data.templates.length >= 2);

    const meshOv = await callTool('mesh_overview', { previewTarget: '10.0.0.15' });
    assert.equal(meshOv.isError, false);
    assert.equal(meshOv.data.routePreview.answers[0].kind, 'mesh');

    const renamedMesh = await callTool('mesh_node_rename', {
      nodeId: '102',
      name: 'macbook-mcp',
    });
    assert.equal(renamedMesh.data.node.givenName, 'macbook-mcp');

    // 3. OpenLucky site save + zero-downtime WAF toggle
    const siteSaved = await callTool('openlucky_site_save', {
      domain: 'nas.example.com',
      publicEnabled: false,
      lanEnabled: true,
    });
    assert.equal(siteSaved.isError, false);
    assert.equal(siteSaved.data.site.publicEnabled, false);

    const wafEnabled = await callTool('openlucky_waf_delete', {
      action: 'toggle_waf',
      id: 'web_nas_default',
      enableWaf: true,
    });
    assert.equal(wafEnabled.isError, false);
    assert.equal(wafEnabled.data.viaWaf, true);

    const wafDisabled = await callTool('openlucky_waf_delete', {
      action: 'toggle_waf',
      id: 'web_nas_default',
      enableWaf: false,
    });
    assert.equal(wafDisabled.isError, false);
    assert.equal(wafDisabled.data.viaWaf, false);

    // 4. Unified Logs query, pin & cleanup (permanent WAF/attack events NEVER cleared)
    const logsBefore = await callTool('logs_query', { hours: 0 });
    const permanentAttacksBefore = logsBefore.data.summary.permanentAttackTotal;
    assert.ok(permanentAttacksBefore >= 3);

    const previewClear = await callTool('logs_cleanup', {
      action: 'preview_clear',
      filters: { hours: 0 },
    });
    assert.ok(previewClear.data.skipped >= permanentAttacksBefore);

    const cleared = await callTool('logs_cleanup', {
      action: 'clear_events',
      ids: previewClear.data.ids,
    });
    assert.equal(cleared.isError, false);

    const logsAfter = await callTool('logs_query', { hours: 0, category: 'attack' });
    assert.equal(
      logsAfter.data.total,
      permanentAttacksBefore,
      'Permanent attack/WAF logs must survive cleanup untouched'
    );

    // 5. PVE detail, node info & snapshot creation
    const guestDetail = await callTool('pve_guest_detail', {
      node: 'pve-demo',
      type: 'qemu',
      vmid: 103,
      timeframe: 'hour',
    });
    assert.equal(guestDetail.isError, false);
    assert.ok(guestDetail.data.rrd.points.length > 0);

    const nodeInfo = await callTool('pve_node_info', { node: 'pve-demo' });
    assert.equal(nodeInfo.isError, false);
    assert.ok(nodeInfo.data.system.services.length > 0);

    const snapCreated = await callTool('pve_guest_backup_snap', {
      action: 'snapshot_create',
      node: 'pve-demo',
      type: 'qemu',
      vmid: 103,
      snapname: 'mcp-snap-1',
    });
    assert.equal(snapCreated.isError, false);

    // 6. Agent Chat & Schedules via MCP tools
    const chatSent = await callTool('chat_dispatch', {
      action: 'send_room_message',
      content: '请汇报当前内网网关状态',
      roleId: 'operator',
    });
    assert.equal(chatSent.isError, false);

    const chatSt = await callTool('chat_status', { roomId: chatSent.data.roomId });
    assert.equal(chatSt.isError, false);
    assert.ok(chatSt.data.recentMessages.length >= 2);

    const schedSaved = await callTool('schedule_manage', {
      action: 'save',
      engine: 'local',
      name: 'MCP 每小时快检',
      goal: '检查 OpenLucky 证书与节点连通',
      scheduleType: 'interval',
      intervalMinutes: 60,
    });
    assert.equal(schedSaved.isError, false);
    const schedId = schedSaved.data.schedule.id;

    const schedRun = await callTool('schedule_manage', {
      action: 'run_now',
      engine: 'local',
      id: schedId,
    });
    assert.equal(schedRun.isError, false);

    const schedDel = await callTool('schedule_or_model_delete', {
      target: 'schedule',
      engine: 'local',
      id: schedId,
    });
    assert.equal(schedDel.isError, false);

    // 7. Dedicated token testing 10-attempt PIN brute-force rate limit (429)
    const rateLimitToken = createMcpToken(harness.db, {
      name: 'Ledger-BruteForce-Test',
      scopes: ['personal_ledger'],
    }).rawToken;

    for (let i = 0; i < 10; i += 1) {
      const failAttempt = await callTool(
        'personal_ledger_lock',
        { action: 'unlock', pin: `wrong_${i}` },
        rateLimitToken
      );
      assert.equal(failAttempt.isError, true);
    }
    const eleventhAttempt = await callTool(
      'personal_ledger_lock',
      { action: 'unlock', pin: '246810' },
      rateLimitToken
    );
    assert.equal(eleventhAttempt.isError, true);
    assert.ok(
      Number(eleventhAttempt.data.retryAfterSec) > 0,
      '11th consecutive PIN attempt must be blocked by 429 rate limiter even if PIN is right'
    );

    // 8. Bridge --cred-file CLI flag test
    const credFile = path.join(harness.tmpDir, 'homenet.cred');
    fs.writeFileSync(credFile, `${readOnlyRawToken}\n`, 'utf8');
    const credFileResult = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [BRIDGE_BIN, '--url', `${baseUrl}/api/mcp`, '--cred-file', credFile, '--insecure'],
        { env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] }
      );
      let out = '';
      child.stdout.on('data', (d) => {
        out += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) return reject(new Error(`cred-file bridge exit ${code}`));
        resolve(JSON.parse(out.trim()));
      });
      child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'ping' })}\n`);
    });
    assert.equal(credFileResult.id, 77);
    assert.deepEqual(credFileResult.result, {});
  });

  test('enforces 8-role MCP least-privilege policy via GET/PUT /api/mcp-admin/role-policy, X-Homenet-Role intersection, and stdio --role passthrough', async () => {
    const catalog = getMcpToolsCatalog();
    const readToolNames = new Set(catalog.filter((t) => t.scope === 'read').map((t) => t.name));
    const vaultLeaseTools = catalog.filter((t) => t.scope === 'vault_lease').map((t) => t.name);
    assert.deepEqual(vaultLeaseTools, ['vault_issue_lease']);
    assert.ok(MCP_SCOPES.includes('vault_lease'));

    // 1. Unauthenticated GET /api/mcp-admin/role-policy -> 401
    const unauthPolicy = await fetch(`${baseUrl}/api/mcp-admin/role-policy`);
    assert.equal(unauthPolicy.status, 401);

    // 2. Admin GET /api/mcp-admin/role-policy returns default least-privilege 8-role matrix
    const getPolicyRes = await fetch(`${baseUrl}/api/mcp-admin/role-policy`, {
      headers: { 'X-Admin-Token': harness.config.adminToken },
    });
    assert.equal(getPolicyRes.status, 200);
    const getPolicyData = await getPolicyRes.json();
    assert.equal(getPolicyData.ok, true);
    assert.deepEqual(getPolicyData.allScopes, [...ALL_HOMENET_SCOPES]);
    assert.deepEqual(getPolicyData.allExternalMcps, [...ALL_EXTERNAL_MCPS]);
    assert.deepEqual(getPolicyData.policy, getPolicyData.defaults);

    assert.deepEqual(getPolicyData.policy.chief.homenetScopes, [
      'read',
      'write',
      'personal_notes',
      'personal_ledger',
    ]);
    assert.deepEqual(getPolicyData.policy.guardian.homenetScopes, ['read', 'write', 'vault_lease']);
    assert.deepEqual(getPolicyData.policy.reviewer.homenetScopes, ['read']);
    assert.deepEqual(getPolicyData.policy.operator.homenetScopes, ['read', 'write', 'high_risk']);
    assert.deepEqual(getPolicyData.policy.developer.homenetScopes, ['read']);
    assert.deepEqual(getPolicyData.policy.office.homenetScopes, [
      'read',
      'personal_notes',
      'personal_ledger',
    ]);
    assert.deepEqual(getPolicyData.policy.researcher.homenetScopes, []);
    assert.deepEqual(getPolicyData.policy.creator.homenetScopes, []);

    // Only guardian has vault_lease by default
    const rolesWithVaultLease = Object.entries(getPolicyData.policy)
      .filter(([, cfg]) => cfg.homenetScopes.includes('vault_lease'))
      .map(([roleId]) => roleId);
    assert.deepEqual(rolesWithVaultLease, ['guardian']);

    // 3. X-Homenet-Role isolation with full-scope token
    // 3a. creator sees 0 tools and cannot call even read-only overview_get
    const creatorList = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      { jsonrpc: '2.0', id: 301, method: 'tools/list' },
      { 'X-Homenet-Role': 'creator' }
    );
    assert.equal(creatorList.status, 200);
    assert.equal(creatorList.body.result.tools.length, 0);

    const creatorCall = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      {
        jsonrpc: '2.0',
        id: 302,
        method: 'tools/call',
        params: { name: 'overview_get', arguments: {} },
      },
      { 'X-Homenet-Role': 'creator' }
    );
    assert.equal(creatorCall.body.result.isError, true);
    const creatorDenied = JSON.parse(creatorCall.body.result.content[0].text);
    assert.equal(creatorDenied.denied, true);
    assert.ok(creatorDenied.error.includes('creator'));
    assert.ok(creatorDenied.error.includes('overview_get'));
    assert.ok(creatorDenied.error.includes('read'));

    // 3b. reviewer sees ONLY read-only tools and cannot call write / vault_lease
    const reviewerList = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      { jsonrpc: '2.0', id: 303, method: 'tools/list' },
      { 'X-Homenet-Role': 'reviewer' }
    );
    assert.equal(reviewerList.body.result.tools.length, readToolNames.size);
    for (const tool of reviewerList.body.result.tools) {
      assert.equal(readToolNames.has(tool.name), true, `reviewer must only see read tools, saw ${tool.name}`);
    }
    const reviewerWriteCall = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      {
        jsonrpc: '2.0',
        id: 304,
        method: 'tools/call',
        params: { name: 'portal_upsert_item', arguments: { target: 'service', action: 'upsert' } },
      },
      { 'X-Homenet-Role': 'reviewer' }
    );
    assert.equal(reviewerWriteCall.body.result.isError, true);
    const reviewerDenied = JSON.parse(reviewerWriteCall.body.result.content[0].text);
    assert.equal(reviewerDenied.denied, true);
    assert.ok(reviewerDenied.error.includes('reviewer'));
    assert.ok(reviewerDenied.error.includes('write'));

    // 3c. guardian exclusively sees vault_issue_lease, while chief & operator do NOT
    const guardianList = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      { jsonrpc: '2.0', id: 305, method: 'tools/list' },
      { 'X-Homenet-Role': 'guardian' }
    );
    const guardianNames = new Set(guardianList.body.result.tools.map((t) => t.name));
    assert.equal(guardianNames.has('vault_issue_lease'), true);
    assert.equal(guardianNames.has('pve_power_admin'), false);
    assert.equal(guardianNames.has('personal_notes_manage'), false);

    for (const nonGuardian of ['chief', 'operator', 'developer', 'office', 'researcher']) {
      const listRes = await postMcpRpc(
        baseUrl,
        fullScopeRawToken,
        { jsonrpc: '2.0', id: 306, method: 'tools/list' },
        { 'X-Homenet-Role': nonGuardian }
      );
      const names = new Set(listRes.body.result.tools.map((t) => t.name));
      assert.equal(
        names.has('vault_issue_lease'),
        false,
        `Role ${nonGuardian} must NOT see vault_issue_lease`
      );
    }

    // 3d. Token-role intersection never escalates: readOnlyToken + operator => ['read'] only
    const intersectList = await postMcpRpc(
      baseUrl,
      readOnlyRawToken,
      { jsonrpc: '2.0', id: 307, method: 'tools/list' },
      { 'X-Homenet-Role': 'operator' }
    );
    assert.equal(intersectList.body.result.tools.length, readToolNames.size);
    assert.deepEqual(
      resolveEffectiveScopesForRole(harness.db, 'operator', ['read']),
      ['read']
    );
    // Unknown custom role falls back to ['read'], and omitted role keeps token scopes intact
    assert.deepEqual(
      resolveEffectiveScopesForRole(harness.db, 'custom_observer', ['read', 'write', 'vault_lease']),
      ['read']
    );
    assert.deepEqual(
      resolveEffectiveScopesForRole(harness.db, '', ['read', 'write']),
      ['read', 'write']
    );

    // 3e. Query ?role=reviewer works and invalid role header returns 400
    const queryRoleRes = await fetch(`${baseUrl}/api/mcp?role=reviewer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullScopeRawToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 308, method: 'tools/list' }),
    });
    assert.equal(queryRoleRes.status, 200);
    const queryRoleJson = await queryRoleRes.json();
    assert.equal(queryRoleJson.result.tools.length, readToolNames.size);

    const invalidRoleRes = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      { jsonrpc: '2.0', id: 309, method: 'tools/list' },
      { 'X-Homenet-Role': '../bad role!' }
    );
    assert.equal(invalidRoleRes.status, 400);

    // 4. PUT /api/mcp-admin/role-policy customizes policy, filters invalid values, and supports reset
    const putCustomRes = await fetch(`${baseUrl}/api/mcp-admin/role-policy`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Token': harness.config.adminToken,
      },
      body: JSON.stringify({
        policy: {
          developer: {
            homenetScopes: ['read', 'write', 'nonexistent_scope'],
            externalMcps: ['gitlab', 'github', 'evil_mcp'],
          },
        },
      }),
    });
    assert.equal(putCustomRes.status, 200);
    const putCustomData = await putCustomRes.json();
    assert.equal(putCustomData.ok, true);
    assert.deepEqual(putCustomData.policy.developer.homenetScopes, ['read', 'write']);
    assert.deepEqual(putCustomData.policy.developer.externalMcps, ['gitlab', 'github']);
    // Omitted built-in roles remain intact
    assert.deepEqual(putCustomData.policy.guardian.homenetScopes, ['read', 'write', 'vault_lease']);

    // developer now sees write tools
    const devExpandedList = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      { jsonrpc: '2.0', id: 310, method: 'tools/list' },
      { 'X-Homenet-Role': 'developer' }
    );
    assert.equal(
      devExpandedList.body.result.tools.some((t) => t.name === 'portal_upsert_item'),
      true
    );

    // Reset restores defaults
    const resetRes = await fetch(`${baseUrl}/api/mcp-admin/role-policy`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Token': harness.config.adminToken,
      },
      body: JSON.stringify({ reset: true }),
    });
    assert.equal(resetRes.status, 200);
    const resetData = await resetRes.json();
    assert.deepEqual(resetData.policy.developer.homenetScopes, ['read']);

    const devRestoredList = await postMcpRpc(
      baseUrl,
      fullScopeRawToken,
      { jsonrpc: '2.0', id: 311, method: 'tools/list' },
      { 'X-Homenet-Role': 'developer' }
    );
    assert.equal(devRestoredList.body.result.tools.length, readToolNames.size);

    // 5. Stdio bridge --role CLI flag and DSH_TASK_ROLE env var pass X-Homenet-Role
    const runBridgeList = (args, extraEnv = {}) =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [BRIDGE_BIN, '--url', `${baseUrl}/api/mcp`, '--cred', fullScopeRawToken, ...args],
          {
            env: { PATH: process.env.PATH, ...extraEnv },
            stdio: ['pipe', 'pipe', 'pipe'],
          }
        );
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => {
          out += d.toString('utf8');
        });
        child.stderr.on('data', (d) => {
          err += d.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code !== 0) return reject(new Error(`role bridge exit ${code}: ${err}`));
          resolve(JSON.parse(out.trim()));
        });
        child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 401, method: 'tools/list' })}\n`);
      });

    const bridgeCreator = await runBridgeList(['--role', 'creator']);
    assert.equal(bridgeCreator.result.tools.length, 0);

    const bridgeReviewer = await runBridgeList([], { HOMENET_MCP_ROLE: 'reviewer' });
    assert.equal(bridgeReviewer.result.tools.length, readToolNames.size);

    const bridgeGuardian = await runBridgeList([], { DSH_TASK_ROLE: 'guardian' });
    assert.equal(
      bridgeGuardian.result.tools.some((t) => t.name === 'vault_issue_lease'),
      true
    );
  });
});
