import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { loadConfig } from '../server/config.mjs';
import { HubDatabase } from '../server/db.mjs';
import { createApp } from '../server/index.mjs';
import { ensureScheduleSchema } from '../server/agent-schedules.mjs';
import { appendCliUpdaterHistory } from '../server/lib/cli-updater.mjs';
import { ensureProactiveSchema } from '../server/lib/proactive-assistant.mjs';
import { ensureMcpSchema } from '../server/routes/mcp.mjs';
import { ensureVaultSchema } from '../server/lib/vault.mjs';
import {
  getLogsOverview,
  listTaskLogs,
  listToolLogs,
} from '../server/lib/log-center.mjs';
import { resetGatewayErrorThrottle } from '../server/service-gateway.mjs';

function sendRawHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: { Connection: 'close', ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function rawUpgradeHandshake(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(rawRequest);
    });
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('WebSocket handshake timed out'));
    }, 5000);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const sep = buffer.indexOf('\r\n\r\n');
      if (sep !== -1) {
        clearTimeout(timer);
        const headerText = buffer.subarray(0, sep).toString('utf8');
        socket.destroy();
        resolve({ headerText });
      }
    });
    socket.on('end', () => {
      clearTimeout(timer);
      resolve({ headerText: buffer.toString('utf8') });
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function assertNormalizedSchema(entry) {
  const keys = [
    'id',
    'timestamp',
    'tab',
    'module',
    'moduleLabel',
    'source',
    'level',
    'status',
    'title',
    'summary',
    'target',
    'actor',
    'durationMs',
    'detail',
    'meta',
  ];
  for (const k of keys) {
    assert.ok(Object.prototype.hasOwnProperty.call(entry, k), `entry missing required field "${k}"`);
  }
  assert.equal(typeof entry.id, 'string');
  assert.ok(entry.id.length > 0);
  assert.equal(typeof entry.timestamp, 'string');
  assert.ok(Number.isFinite(Date.parse(entry.timestamp)), `invalid timestamp: ${entry.timestamp}`);
  assert.equal(typeof entry.durationMs, 'number');
  assert.equal(typeof entry.meta, 'object');
}

test('Graceful handling on empty, minimal, or partial SQLite schemas without crashing', () => {
  const emptySqlite = new DatabaseSync(':memory:');
  try {
    const minimalDb = { db: emptySqlite };
    const ov = getLogsOverview(minimalDb, { hours: 24 });
    assert.equal(ov.security.total, 0);
    assert.equal(ov.tasks.total, 0);
    assert.equal(ov.tools.total, 0);
    assert.equal(ov.audits.total, 0);

    const tasks = listTaskLogs(minimalDb, { hours: 24 });
    assert.deepEqual(tasks.items, []);
    assert.equal(tasks.pagination.total, 0);

    const tools = listToolLogs(minimalDb, { hours: 24 });
    assert.deepEqual(tools.items, []);
    assert.equal(tools.pagination.total, 0);

    // Null db guard
    assert.equal(getLogsOverview(null).tasks.total, 0);
    assert.deepEqual(listTaskLogs({}).items, []);
    assert.deepEqual(listToolLogs({}).items, []);
  } finally {
    emptySqlite.close();
  }
});

test('Aggregator normalizes, sorts, filters, and redacts tasks, tools, and overview counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-logcenter-unit-'));
  const config = {
    ...loadConfig({ skipDotEnv: true }),
    dataDir: dir,
    dbPath: path.join(dir, 'hub.sqlite'),
    demoMode: false,
  };
  const db = new HubDatabase(config);

  try {
    ensureScheduleSchema(db);
    ensureProactiveSchema(db);
    ensureMcpSchema(db);
    ensureVaultSchema(db);

    const now = Date.now();
    const isoOffset = (minsAgo) => new Date(now - minsAgo * 60_000).toISOString();
    const msOffset = (minsAgo) => now - minsAgo * 60_000;

    // 1. Seed security events (WAF + Gateway + OpenLucky)
    db.recordSecurityEvent({
      dedupeKey: 'test-waf-1',
      source: 'waf',
      category: 'attack',
      severity: 'danger',
      host: 'nas.lab.example.com',
      statusCode: 403,
      title: 'WAF SQLi Blocked',
      detail: 'Blocked SQL injection attempt',
      createdAt: isoOffset(15),
    });
    const gwEvt = db.recordSecurityEvent({
      dedupeKey: 'test-gw-1',
      source: 'gateway',
      category: 'proxy_error',
      severity: 'danger',
      host: 'app.lab.example.com',
      statusCode: 502,
      title: '内置反代上游连接失败 (502) · app.lab.example.com',
      detail: 'ECONNREFUSED',
      createdAt: isoOffset(5),
    });
    db.db.prepare("UPDATE security_events SET source = 'gateway' WHERE id = ?").run(gwEvt.id);

    // 2. Seed scheduled task + runs (completed, failed, running, and old 48h ago)
    db.db
      .prepare(`
        INSERT INTO agent_chat_schedules (
          id, name, goal, schedule_type, time_hm, target_type, room_id, role_id,
          model, effort, enabled, finished, created_at, updated_at
        ) VALUES ('sched_daily_check', '每日节点巡检', '检查节点健康', 'daily', '08:00', 'room_message', 'room-ops', 'guardian', 'gpt-5', 'medium', 1, 0, ?, ?)
      `)
      .run(isoOffset(100), isoOffset(100));

    db.db
      .prepare(`
        INSERT INTO agent_chat_schedule_runs (
          id, schedule_id, title, started_at, finished_at, status, room_id, model, summary, error
        ) VALUES
          ('run_ok', 'sched_daily_check', '每日节点巡检', ?, ?, 'completed', 'room-ops', 'gpt-5', '全部节点在线', ''),
          ('run_err', 'sched_daily_check', '每日节点巡检', ?, ?, 'failed', 'room-ops', 'gpt-5', '', 'Upstream timeout with token=sk-proj-ABCDEF1234567890SECRET'),
          ('run_ing', 'sched_daily_check', '每日节点巡检', ?, NULL, 'running', 'room-ops', 'gpt-5', '', ''),
          ('run_old', 'sched_daily_check', '每日节点巡检', ?, ?, 'completed', 'room-ops', 'gpt-5', '两天前记录', '')
      `)
      .run(
        msOffset(30),
        msOffset(29),
        msOffset(10),
        msOffset(9),
        msOffset(2),
        msOffset(60 * 48),
        msOffset(60 * 48 - 1)
      );

    // 3. Seed CLI updater history
    appendCliUpdaterHistory(db, {
      id: 'upd_ok',
      at: isoOffset(25),
      action: 'upgrade',
      cliId: 'opencode',
      trigger: 'scheduled',
      status: 'success',
      previousVersion: '1.2.0',
      newVersion: '1.3.0',
      reason: '升级成功并通过冒烟验证',
    });
    appendCliUpdaterHistory(db, {
      id: 'upd_fail',
      at: isoOffset(12),
      action: 'upgrade',
      cliId: 'agy',
      trigger: 'manual',
      status: 'failed',
      previousVersion: '2.0.0',
      rolledBack: true,
      error: 'smoke test failed (Authorization: Bearer super_secret_token_999999)',
    });

    // 4. Seed proactive assistant events
    db.db
      .prepare(`
        INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, meta_json, created_at, processed_at
        ) VALUES (?, 'infra', 'node:pve1', 'proactive-1', 'PVE 内存占用超过 90%', 82, '["c1"]', 'notified', '基础设施告警', 'flash', '{"severity":"high"}', ?, ?)
      `)
      .run('aevt_1', isoOffset(18), isoOffset(17));

    // 5. Seed audit logs (backup + skills + unrelated portal)
    db.addAudit({
      actor: 'admin',
      module: 'backup',
      action: 'create_snapshot',
      target: 'snap_2026',
      detail: 'kind=manual, encrypted=true, size=204800',
      status: 'ok',
    });
    db.addAudit({
      actor: 'admin',
      module: 'skills',
      action: 'sync_skills',
      target: 'github-skills',
      detail: 'Synced 4 skills from upstream',
      status: 'ok',
    });
    db.addAudit({
      actor: 'admin',
      module: 'portal',
      action: 'update_portal',
      target: 'home',
      detail: 'Portal layout updated (should only show in audits, not tasks)',
      status: 'ok',
    });

    // 6. Seed MCP call logs (ok, denied, error with sensitive args)
    db.db
      .prepare(`
        INSERT INTO agent_mcp_call_logs (
          id, token_id, token_name, tool_name, scope_required, status, duration_ms, args_summary, error, created_at
        ) VALUES
          ('mcp_1', 'tok_1', 'chief-agent', 'list_vps_nodes', 'read', 'ok', 42, '{"limit":10}', '', ?),
          ('mcp_2', 'tok_1', 'chief-agent', 'delete_web_rule', 'high_risk', 'denied', 5, '{"domain":"nas.lab.example.com","api_key":"sk-live-SUPERSECRET9999999999"}', '缺少 high_risk 权限域', ?),
          ('mcp_3', 'tok_2', 'ops-bot', 'probe_nodes', 'read', 'error', 310, '{"host":"192.168.31.99"}', 'Connection refused', ?)
      `)
      .run(isoOffset(20), isoOffset(8), isoOffset(3));

    // 7. Seed Vault audit logs & secret requests
    db.db
      .prepare(`
        INSERT INTO vault_audit_logs (
          id, secret_key, action, actor_role, room_id, risk_level, note, created_at
        ) VALUES
          ('vaud_1', 'pve_root_pwd', 'issue_lease', 'guardian', 'room-ops', 'medium', '签发租约 password=MyRawPassword!123', ?),
          ('vaud_2', 'github_pat', 'cancel_request', 'user', 'room-ops', 'low', '用户取消提供密钥', ?)
      `)
      .run(isoOffset(14), isoOffset(6));

    db.db
      .prepare(`
        INSERT INTO vault_secret_requests (
          id, room_id, secret_key, label, category, target_host, reason,
          requested_by_role, risk_level, status, created_at, resolved_at
        ) VALUES
          ('vreq_1', 'room-ops', 'nas_ssh_key', 'NAS SSH 私钥', 'ssh', '192.168.31.10', '巡检磁盘 SMART', 'guardian', 'high', 'fulfilled', ?, ?)
      `)
      .run(isoOffset(16), isoOffset(15));

    // Verify /tasks aggregation & sorting
    const allTasks = listTaskLogs(db, { hours: 24, limit: 50 });
    assert.equal(allTasks.items.length, 8); // 3 recent runs + 2 cli_updater + 1 proactive + 2 ops audits (backup, skills)
    for (const item of allTasks.items) {
      assertNormalizedSchema(item);
      assert.equal(item.tab, 'tasks');
    }
    // Newest-first check
    for (let i = 1; i < allTasks.items.length; i++) {
      assert.ok(
        Date.parse(allTasks.items[i - 1].timestamp) >= Date.parse(allTasks.items[i].timestamp),
        'tasks must be sorted newest-first'
      );
    }
    // Unrelated portal audit excluded from tasks
    assert.ok(!allTasks.items.some((x) => x.target === 'home'));

    // Verify redaction on tasks
    const errRun = allTasks.items.find((x) => x.id === 'schedrun:run_err');
    assert.ok(errRun);
    assert.equal(errRun.status, 'error');
    assert.equal(errRun.actor, 'role:guardian');
    assert.ok(!errRun.detail.includes('sk-proj-ABCDEF1234567890SECRET'), 'must redact API key');
    assert.ok(!errRun.summary.includes('sk-proj-ABCDEF1234567890SECRET'));

    const failUpd = allTasks.items.find((x) => x.id === 'cliupd:upd_fail');
    assert.ok(failUpd);
    assert.equal(failUpd.module, 'cli_updater');
    assert.equal(failUpd.status, 'error');
    assert.ok(!failUpd.detail.includes('super_secret_token_999999'), 'must redact Bearer token');

    // Verify module & status & search filters on tasks
    const cliOnly = listTaskLogs(db, { hours: 24, module: 'cli_updater' });
    assert.equal(cliOnly.items.length, 2);
    assert.ok(cliOnly.items.every((x) => x.module === 'cli_updater'));

    const runningOnly = listTaskLogs(db, { hours: 24, status: 'running' });
    assert.equal(runningOnly.items.length, 1);
    assert.equal(runningOnly.items[0].id, 'schedrun:run_ing');

    const backupOnly = listTaskLogs(db, { hours: 24, module: 'backup' });
    assert.equal(backupOnly.items.length, 1);
    assert.equal(backupOnly.items[0].target, 'snap_2026');

    const allTimeTasks = listTaskLogs(db, { hours: 0, module: 'schedule' });
    assert.equal(allTimeTasks.items.length, 4); // includes run_old from 48h ago

    const searchedTasks = listTaskLogs(db, { hours: 24, search: 'PVE 内存' });
    assert.equal(searchedTasks.items.length, 1);
    assert.equal(searchedTasks.items[0].module, 'proactive');

    // Verify /tools aggregation, filtering & redaction
    const allTools = listToolLogs(db, { hours: 24, limit: 50 });
    assert.equal(allTools.items.length, 6); // 3 mcp + 2 vault audit + 1 vault request
    for (const item of allTools.items) {
      assertNormalizedSchema(item);
      assert.equal(item.tab, 'tools');
    }

    const deniedMcp = allTools.items.find((x) => x.id === 'mcp:mcp_2');
    assert.ok(deniedMcp);
    assert.equal(deniedMcp.status, 'denied');
    assert.ok(!deniedMcp.detail.includes('sk-live-SUPERSECRET9999999999'), 'must redact MCP secret arg');
    assert.equal(deniedMcp.meta.args.api_key, '[REDACTED]');

    const leaseAudit = allTools.items.find((x) => x.id === 'vaud:vaud_1');
    assert.ok(leaseAudit);
    assert.ok(!leaseAudit.detail.includes('MyRawPassword!123'), 'must redact password in vault note');

    const mcpOnly = listToolLogs(db, { hours: 24, source: 'mcp' });
    assert.equal(mcpOnly.items.length, 3);
    const vaultOnly = listToolLogs(db, { hours: 24, source: 'vault' });
    assert.equal(vaultOnly.items.length, 3);
    const deniedOnly = listToolLogs(db, { hours: 24, status: 'denied' });
    assert.equal(deniedOnly.items.length, 2); // mcp_2 + vaud_2 (cancel_request)

    // Pagination check
    const page1 = listToolLogs(db, { hours: 24, page: 1, limit: 2 });
    const page2 = listToolLogs(db, { hours: 24, page: 2, limit: 2 });
    assert.equal(page1.items.length, 2);
    assert.equal(page2.items.length, 2);
    assert.equal(page1.pagination.total, 6);
    assert.notEqual(page1.items[0].id, page2.items[0].id);

    // Verify overview counts match exactly
    const ov = getLogsOverview(db, { hours: 24 });
    assert.equal(ov.security.total, 2);
    assert.equal(ov.security.attackCount, 1);
    assert.equal(ov.security.proxyErrorCount, 1);
    assert.equal(ov.security.gatewayErrorCount, 1);
    assert.equal(ov.tasks.total, 8);
    assert.equal(ov.tasks.errorCount, 2); // run_err + upd_fail
    assert.equal(ov.tasks.runningCount, 1); // run_ing
    assert.equal(ov.tools.total, 6);
    assert.equal(ov.tools.mcpCount, 3);
    assert.equal(ov.tools.vaultCount, 3);
    assert.equal(ov.tools.deniedCount, 2);
    assert.equal(ov.tools.errorCount, 3); // 1 error + 2 denied
    assert.equal(ov.audits.total, 3);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Service Gateway records HTTP 502/503 and WebSocket errors into security_events and exposes unified log endpoints', async () => {
  resetGatewayErrorThrottle();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-logcenter-e2e-'));

  // Flaky upstream returning 503 on /boom and rejecting WS upgrades with 503
  const flakyUpstream = http.createServer((req, res) => {
    if (req.url?.startsWith('/boom')) {
      res.writeHead(503, 'Service Temporarily Unavailable', { 'Content-Type': 'text/plain' });
      res.end('overloaded');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  flakyUpstream.on('upgrade', (_req, socket) => {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  });
  await new Promise((r) => flakyUpstream.listen(0, '127.0.0.1', r));
  const flakyPort = flakyUpstream.address().port;

  // Dead port for ECONNREFUSED 502
  const deadServer = http.createServer();
  await new Promise((r) => deadServer.listen(0, '127.0.0.1', r));
  const deadPort = deadServer.address().port;
  await new Promise((r) => deadServer.close(r));

  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    BASE_URL: 'https://hub.lab.example.com',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    SESSION_COOKIE_DOMAIN: '.lab.example.com',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();

  try {
    // 1. Login to get admin session cookie
    const loginRes = await sendRawHttp(port, {
      method: 'POST',
      path: '/api/auth/login',
      headers: {
        Host: 'hub.lab.example.com',
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify({ username: 'admin', password: 'TestPassword123!' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookies = Array.isArray(loginRes.headers['set-cookie'])
      ? loginRes.headers['set-cookie']
      : [loginRes.headers['set-cookie']].filter(Boolean);
    const sessionCookie = setCookies.find((c) => c.startsWith('homenet_session=')).split(';')[0];

    // 2. Register gateway routes
    app.db.upsertGatewayRoute({
      domain: 'down.lab.example.com',
      serviceName: 'Dead App',
      upstreamUrl: `http://127.0.0.1:${deadPort}`,
      authMode: 'gateway',
      enabled: true,
    });
    app.db.upsertGatewayRoute({
      domain: 'flaky.lab.example.com',
      serviceName: 'Flaky App',
      upstreamUrl: `http://127.0.0.1:${flakyPort}`,
      authMode: 'gateway',
      enabled: true,
    });

    // 3. Trigger unreachable upstream 502 twice rapidly (verify throttle prevents flood + query token redacted)
    const downRes1 = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/health?token=raw-secret-123456',
      headers: { Host: 'down.lab.example.com', Cookie: sessionCookie },
    });
    assert.equal(downRes1.status, 502);

    const downRes2 = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/health?token=raw-secret-123456',
      headers: { Host: 'down.lab.example.com', Cookie: sessionCookie },
    });
    assert.equal(downRes2.status, 502);

    // 4. Trigger upstream HTTP 503
    const boomRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/boom',
      headers: { Host: 'flaky.lab.example.com', Cookie: sessionCookie },
    });
    assert.equal(boomRes.status, 503);

    // 5. Trigger WebSocket upgrade error on dead upstream (502) and flaky upstream (503)
    const wsKey = crypto.randomBytes(16).toString('base64');
    const wsDead = await rawUpgradeHandshake(
      port,
      `GET /ws/stream HTTP/1.1\r\nHost: down.lab.example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\nCookie: ${sessionCookie}\r\n\r\n`
    );
    assert.match(wsDead.headerText, /^HTTP\/1\.1 502 /);

    const wsFlaky = await rawUpgradeHandshake(
      port,
      `GET /ws/live HTTP/1.1\r\nHost: flaky.lab.example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\nCookie: ${sessionCookie}\r\n\r\n`
    );
    assert.match(wsFlaky.headerText, /^HTTP\/1\.1 503 /);

    // 6. Query GET /api/logs/unified?source=gateway&category=proxy_error
    const unifiedRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/logs/unified?hours=24&source=gateway&category=proxy_error',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookie },
    });
    assert.equal(unifiedRes.status, 200);
    const unifiedJson = JSON.parse(unifiedRes.text);
    // Expected 4 unique events: HTTP 502 (throttled from 2 to 1), HTTP 503, WS 502, WS 503
    assert.equal(unifiedJson.items.length, 4);
    assert.ok(unifiedJson.items.every((e) => e.source === 'gateway' && e.category === 'proxy_error'));

    const http502Evt = unifiedJson.items.find((e) => e.host === 'down.lab.example.com' && e.listener === 'gateway');
    assert.ok(http502Evt, 'must record HTTP 502 event from gateway');
    assert.equal(http502Evt.statusCode, 502);
    assert.equal(http502Evt.severity, 'danger');
    assert.ok(!http502Evt.path.includes('raw-secret-123456'), 'must redact sensitive query param in path');
    assert.ok(http502Evt.detail.includes(`http://127.0.0.1:${deadPort}`));

    const http503Evt = unifiedJson.items.find((e) => e.host === 'flaky.lab.example.com' && e.statusCode === 503 && e.listener === 'gateway');
    assert.ok(http503Evt, 'must record HTTP 503 event from gateway');

    const wsEvents = unifiedJson.items.filter((e) => e.listener === 'gateway-ws');
    assert.equal(wsEvents.length, 2, 'must record both WS 502 and WS 503 upgrade errors');

    // 7. Query GET /api/logs/overview, /api/logs/tasks, /api/logs/tools via HTTP routes
    const ovRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/logs/overview?hours=24',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookie },
    });
    assert.equal(ovRes.status, 200);
    const ovJson = JSON.parse(ovRes.text);
    assert.equal(ovJson.security.gatewayErrorCount, 4);
    assert.equal(ovJson.security.proxyErrorCount, 4);

    const tasksRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/logs/tasks?hours=24&module=all&status=all',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookie },
    });
    assert.equal(tasksRes.status, 200);
    const tasksJson = JSON.parse(tasksRes.text);
    assert.ok(Array.isArray(tasksJson.items));
    assert.ok(tasksJson.summary && typeof tasksJson.summary.total === 'number');

    const toolsRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/logs/tools?hours=24&source=all&status=all',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookie },
    });
    assert.equal(toolsRes.status, 200);
    const toolsJson = JSON.parse(toolsRes.text);
    assert.ok(Array.isArray(toolsJson.items));
    assert.ok(toolsJson.summary && typeof toolsJson.summary.total === 'number');

    // Unauthenticated access to new endpoints must be rejected
    const unauthOv = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/logs/overview',
      headers: { Host: 'hub.lab.example.com' },
    });
    assert.equal(unauthOv.status, 401);
  } finally {
    await app.stop();
    await new Promise((r) => flakyUpstream.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
