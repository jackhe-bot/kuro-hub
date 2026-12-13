import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { HubDatabase } from '../server/db.mjs';
import {
  DEFAULT_CLI_UPDATER_POLICY,
  MAX_HISTORY_ENTRIES,
  appendCliUpdaterHistory,
  computeNextScheduledRunAt,
  createCliUpdaterController,
  getCliUpdaterHistory,
  getCliUpdaterPolicy,
  isScheduledRunDue,
  normalizeCliUpdaterPolicy,
  saveCliUpdaterPolicy,
} from '../server/lib/cli-updater.mjs';

function createTempEnv(prefix = 'kuro-cli-updater-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config = {
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    demoMode: false,
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
  };
  const db = new HubDatabase(config);
  return {
    dir,
    config,
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeMockResponse(status, body) {
  const ok = status >= 200 && status < 300;
  const textBody = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok,
    status,
    async text() {
      return textBody;
    },
    async json() {
      return JSON.parse(textBody);
    },
  };
}

// =============================================================================
// 1. Policy Normalization & SQLite Persistence + History Capping
// =============================================================================

test('CLI Updater policy normalization, SQLite persistence and 50-entry history cap', () => {
  const env = createTempEnv();
  try {
    // Default policy
    const def = getCliUpdaterPolicy(env.db);
    assert.deepEqual(def, {
      enabled: true,
      scheduleMode: 'daily',
      scheduleHour: 4,
      scheduleMinute: 0,
      scheduleDayOfWeek: 0,
      targets: {
        opencode: { autoUpgrade: true },
        agy: { autoUpgrade: false },
      },
    });
    assert.equal(DEFAULT_CLI_UPDATER_POLICY.scheduleHour, 4);

    // Raw normalization clamps and falls back safely
    const norm = normalizeCliUpdaterPolicy({
      enabled: 'false',
      scheduleMode: 'unknown',
      scheduleHour: 99,
      scheduleMinute: -5,
      scheduleDayOfWeek: 10,
      targets: { opencode: { autoUpgrade: false }, agy: { autoUpgrade: true } },
    });
    assert.equal(norm.enabled, false);
    assert.equal(norm.scheduleMode, 'daily');
    assert.equal(norm.scheduleHour, 23);
    assert.equal(norm.scheduleMinute, 0);
    assert.equal(norm.scheduleDayOfWeek, 6);
    assert.equal(norm.targets.opencode.autoUpgrade, false);
    assert.equal(norm.targets.agy.autoUpgrade, true);

    // Save partial policy patch and read back from SQLite
    const saved = saveCliUpdaterPolicy(env.db, {
      scheduleMode: 'weekly',
      scheduleDayOfWeek: 3,
      scheduleHour: 5,
      scheduleMinute: 30,
      targets: { agy: { autoUpgrade: true } },
    });
    assert.equal(saved.scheduleMode, 'weekly');
    assert.equal(saved.scheduleDayOfWeek, 3);
    assert.equal(saved.scheduleHour, 5);
    assert.equal(saved.scheduleMinute, 30);
    assert.equal(saved.targets.opencode.autoUpgrade, true);
    assert.equal(saved.targets.agy.autoUpgrade, true);

    const reloaded = getCliUpdaterPolicy(env.db);
    assert.deepEqual(reloaded, saved);

    // Validation errors on bad input
    assert.throws(
      () => saveCliUpdaterPolicy(env.db, { scheduleMode: 'hourly' }),
      (err) => err?.statusCode === 400
    );
    assert.throws(
      () => saveCliUpdaterPolicy(env.db, { scheduleHour: 25 }),
      (err) => err?.statusCode === 400
    );

    // History capped at 50 entries, newest first
    for (let i = 1; i <= 60; i++) {
      appendCliUpdaterHistory(env.db, {
        id: `entry_${i}`,
        action: 'upgrade',
        cliId: 'opencode',
        status: 'success',
        newVersion: `1.0.${i}`,
      });
    }
    const hist = getCliUpdaterHistory(env.db);
    assert.equal(hist.length, MAX_HISTORY_ENTRIES);
    assert.equal(hist[0].id, 'entry_60');
    assert.equal(hist[hist.length - 1].id, 'entry_11');
  } finally {
    env.cleanup();
  }
});

// =============================================================================
// 2. Schedule Timing: daily / every_6h / weekly & No Double-Fire
// =============================================================================

test('computeNextScheduledRunAt & isScheduledRunDue for daily, every_6h, weekly (Asia/Shanghai)', () => {
  // Disabled policy never fires
  const disabled = { ...DEFAULT_CLI_UPDATER_POLICY, enabled: false };
  assert.equal(computeNextScheduledRunAt(disabled, new Date('2026-12-12T00:00:00Z')), null);
  assert.deepEqual(isScheduledRunDue(disabled, '', new Date('2026-12-12T00:00:00Z')), {
    due: false,
    runKey: '',
  });

  // --- DAILY at 04:00 Shanghai (20:00 UTC previous day) ---
  const dailyPolicy = {
    enabled: true,
    scheduleMode: 'daily',
    scheduleHour: 4,
    scheduleMinute: 0,
  };
  // 2026-12-12 03:30 Shanghai = 2026-12-11T19:30:00Z -> next is 2026-12-11T20:00:00Z, not due yet
  const dailyBefore = new Date('2026-12-11T19:30:00Z');
  assert.equal(
    computeNextScheduledRunAt(dailyPolicy, dailyBefore),
    '2026-12-11T20:00:00.000Z'
  );
  assert.equal(isScheduledRunDue(dailyPolicy, '', dailyBefore).due, false);

  // 2026-12-12 04:05 Shanghai = 2026-12-11T20:05:00Z -> DUE once, next is tomorrow 04:00 Shanghai
  const dailyAfter = new Date('2026-12-11T20:05:00Z');
  assert.equal(
    computeNextScheduledRunAt(dailyPolicy, dailyAfter),
    '2026-12-12T20:00:00.000Z'
  );
  const due1 = isScheduledRunDue(dailyPolicy, '', dailyAfter);
  assert.equal(due1.due, true);
  assert.equal(due1.runKey, 'daily:2026-12-12@04:00');
  // Same window with recorded runKey -> MUST NOT double-fire
  assert.equal(
    isScheduledRunDue(dailyPolicy, due1.runKey, new Date('2026-12-11T20:10:00Z')).due,
    false
  );
  // Next day 04:00 Shanghai -> due again
  const dueNextDay = isScheduledRunDue(
    dailyPolicy,
    due1.runKey,
    new Date('2026-12-12T20:00:00Z')
  );
  assert.equal(dueNextDay.due, true);
  assert.equal(dueNextDay.runKey, 'daily:2026-12-13@04:00');

  // --- EVERY_6H at 00/06/12/18:00 Shanghai ---
  const every6h = { enabled: true, scheduleMode: 'every_6h' };
  // 2026-12-12 07:15 Shanghai = 2026-12-11T23:15:00Z -> next slot is 12:00 Shanghai (04:00Z)
  const t0715 = new Date('2026-12-11T23:15:00Z');
  assert.equal(computeNextScheduledRunAt(every6h, t0715), '2026-12-12T04:00:00.000Z');
  const d6_1 = isScheduledRunDue(every6h, '', t0715);
  assert.equal(d6_1.due, true);
  assert.equal(d6_1.runKey, 'every_6h:2026-12-12@06:00');
  // 11:59 Shanghai -> still in 06:00 window, no double fire
  assert.equal(
    isScheduledRunDue(every6h, d6_1.runKey, new Date('2026-12-12T03:59:00Z')).due,
    false
  );
  // 12:00 Shanghai -> new window fires!
  const d6_2 = isScheduledRunDue(every6h, d6_1.runKey, new Date('2026-12-12T04:00:00Z'));
  assert.equal(d6_2.due, true);
  assert.equal(d6_2.runKey, 'every_6h:2026-12-12@12:00');
  // 19:00 Shanghai -> next slot is tomorrow 00:00 Shanghai (16:00Z)
  assert.equal(
    computeNextScheduledRunAt(every6h, new Date('2026-12-12T11:00:00Z')),
    '2026-12-12T16:00:00.000Z'
  );

  // --- WEEKLY on Sunday (dayOfWeek = 0) at 04:30 Shanghai ---
  const weekly = {
    enabled: true,
    scheduleMode: 'weekly',
    scheduleDayOfWeek: 0,
    scheduleHour: 4,
    scheduleMinute: 30,
  };
  // 2026-12-12 is Saturday. 2026-12-12 10:00 Shanghai = 2026-12-12T02:00:00Z -> next is Sun 2026-12-13 04:30 Shanghai = 2026-12-12T20:30:00Z
  const satMorning = new Date('2026-12-12T02:00:00Z');
  assert.equal(computeNextScheduledRunAt(weekly, satMorning), '2026-12-12T20:30:00.000Z');
  assert.equal(isScheduledRunDue(weekly, '', satMorning).due, false);

  // Sunday 04:29 Shanghai -> not due yet
  assert.equal(isScheduledRunDue(weekly, '', new Date('2026-12-12T20:29:00Z')).due, false);
  // Sunday 04:30 Shanghai -> DUE!
  const w1 = isScheduledRunDue(weekly, '', new Date('2026-12-12T20:30:00Z'));
  assert.equal(w1.due, true);
  assert.equal(w1.runKey, 'weekly:2026-12-13@04:30');
  // Sunday 05:00 Shanghai with same runKey -> no double fire
  assert.equal(
    isScheduledRunDue(weekly, w1.runKey, new Date('2026-12-12T21:00:00Z')).due,
    false
  );
  // Next run after Sunday 04:30 -> next Sunday 2026-12-20 04:30 Shanghai (2026-12-19T20:30:00Z)
  assert.equal(
    computeNextScheduledRunAt(weekly, new Date('2026-12-12T20:30:00Z')),
    '2026-12-19T20:30:00.000Z'
  );
});

// =============================================================================
// 3. Controller: Scheduled Cycle (autoUpgrade opencode, remind agy)
// =============================================================================

test('runScheduledCycle auto-upgrades opencode and notifies manual reminder for agy', async () => {
  const env = createTempEnv();
  const calls = [];
  const notifications = [];

  try {
    const fetchImpl = async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url, method: opts.method, auth: opts.headers?.Authorization, body });

      if (url.endsWith('/check')) {
        return makeMockResponse(200, {
          ok: true,
          checkedAt: '2026-12-11T20:00:00Z',
          clis: [
            {
              id: 'opencode',
              currentVersion: '1.2.0',
              latestVersion: '1.3.0',
              hasUpdate: true,
              busy: false,
            },
            {
              id: 'agy',
              currentVersion: '2.0.0',
              latestVersion: '2.1.0',
              hasUpdate: true,
              busy: false,
            },
          ],
        });
      }
      if (url.endsWith('/upgrade')) {
        assert.equal(body.cliId, 'opencode', 'agy must NOT be auto-upgraded by default');
        assert.equal(body.force, false);
        return makeMockResponse(200, {
          ok: true,
          cliId: 'opencode',
          upgraded: true,
          previousVersion: '1.2.0',
          newVersion: '1.3.0',
          backupName: 'opencode.bak-1.2.0',
          modelsRefreshed: true,
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const controller = createCliUpdaterController({
      db: env.db,
      config: { CLI_UPDATER_URL: 'http://192.168.31.12:4431', CLI_UPDATER_TOKEN: 'secret-tok' },
      fetchImpl,
      notifyFn: async (n) => notifications.push(n),
    });

    const res = await controller.runScheduledCycle(new Date('2026-12-11T20:00:00Z'));
    assert.equal(res.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].auth, 'Bearer secret-tok');
    assert.equal(calls[1].body.cliId, 'opencode');

    // Actions recorded for both
    assert.deepEqual(
      res.actions.map((a) => ({ cliId: a.cliId, outcome: a.outcome })),
      [
        { cliId: 'opencode', outcome: 'upgraded' },
        { cliId: 'agy', outcome: 'notified_manual' },
      ]
    );

    // Notifications: opencode upgraded + agy manual reminder
    assert.equal(notifications.length, 2);
    assert.ok(notifications[0].message.includes('opencode 已自动升级至 1.3.0'));
    assert.ok(notifications[1].message.includes('agy 发现新版本 2.1.0'));

    // History persisted
    const hist = getCliUpdaterHistory(env.db);
    assert.equal(hist.length, 2);
    assert.equal(hist[0].cliId, 'agy');
    assert.equal(hist[0].action, 'notify_update');
    assert.equal(hist[1].cliId, 'opencode');
    assert.equal(hist[1].action, 'upgrade');
    assert.equal(hist[1].status, 'success');
    assert.equal(hist[1].backupName, 'opencode.bak-1.2.0');
  } finally {
    env.cleanup();
  }
});

// =============================================================================
// 4. Controller: Busy Skip, Failed Upgrade + Rollback Notification, Manual Rollback
// =============================================================================

test('Controller handles busy skip, failed upgrade with rollback + notification, and manual rollback', async () => {
  const env = createTempEnv();
  const notifications = [];
  let upgradeMode = 'busy';
  const calls = [];

  try {
    const fetchImpl = async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url, method: opts.method, body });

      if (url.endsWith('/upgrade') && upgradeMode === 'busy') {
        return makeMockResponse(200, {
          ok: true,
          cliId: body.cliId,
          skippedBusy: true,
          reason: 'opencode 正在执行对话任务',
          previousVersion: '1.2.0',
          newVersion: '1.2.0',
        });
      }
      if (url.endsWith('/upgrade') && upgradeMode === 'fail_rollback') {
        return makeMockResponse(500, {
          ok: false,
          cliId: body.cliId,
          rolledBack: true,
          previousVersion: '1.2.0',
          newVersion: '1.2.0',
          backupName: 'opencode.bak-1.2.0',
          error: 'dsh-oc 执行冒烟失败',
        });
      }
      if (url.endsWith('/rollback')) {
        return makeMockResponse(200, {
          ok: true,
          cliId: body.cliId,
          rolledBack: true,
          backupName: body.backupName,
          previousVersion: '1.3.0',
          newVersion: '1.2.0',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const controller = createCliUpdaterController({
      db: env.db,
      config: { CLI_UPDATER_URL: 'http://192.168.31.12:4431', CLI_UPDATER_TOKEN: 'tok-xyz' },
      fetchImpl,
      notifyFn: async (n) => notifications.push(n),
    });

    // 1) Busy skip
    const busyRes = await controller.runUpgrade({ cliId: 'opencode', trigger: 'scheduled' });
    assert.equal(busyRes.ok, true);
    assert.equal(busyRes.skippedBusy, true);
    assert.equal(busyRes.reason, 'opencode 正在执行对话任务');
    assert.equal(notifications.length, 0);

    // 2) Failed upgrade with auto rollback
    upgradeMode = 'fail_rollback';
    const failRes = await controller.runUpgrade({ cliId: 'opencode', trigger: 'scheduled' });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.rolledBack, true);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].level, 'error');
    assert.ok(notifications[0].message.includes('自动升级失败，已回滚'));

    // 3) Manual rollback rejects traversal & succeeds on valid backupName
    await assert.rejects(
      () => controller.runRollback({ cliId: 'opencode', backupName: '../etc/passwd' }),
      (err) => err?.statusCode === 400
    );
    await assert.rejects(
      () => controller.runRollback({ cliId: 'opencode', backupName: 'agy-native.bak-1.0.0' }),
      (err) => err?.statusCode === 400
    );

    const rbRes = await controller.runRollback({
      cliId: 'opencode',
      backupName: 'opencode.bak-1.2.0',
    });
    assert.equal(rbRes.ok, true);
    assert.equal(rbRes.rolledBack, true);
    assert.equal(rbRes.newVersion, '1.2.0');
    assert.equal(calls[calls.length - 1].url, 'http://192.168.31.12:4431/rollback');
    assert.deepEqual(calls[calls.length - 1].body, {
      cliId: 'opencode',
      backupName: 'opencode.bak-1.2.0',
    });

    // Check history order (newest first): rollback -> failed upgrade -> skipped_busy
    const hist = getCliUpdaterHistory(env.db);
    assert.equal(hist.length, 3);
    assert.equal(hist[0].action, 'rollback');
    assert.equal(hist[0].status, 'success');
    assert.equal(hist[1].action, 'upgrade');
    assert.equal(hist[1].status, 'failed');
    assert.equal(hist[1].rolledBack, true);
    assert.equal(hist[2].action, 'upgrade');
    assert.equal(hist[2].status, 'skipped_busy');
    assert.equal(hist[2].skippedBusy, true);
  } finally {
    env.cleanup();
  }
});

// =============================================================================
// 5. HTTP Route Wiring & Auth Guard
// =============================================================================

test('CLI Updater HTTP routes require admin auth and persist policy via PUT /api/cli-updater/policy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-cli-updater-http-'));
  const app = createApp({
    skipDotEnv: true,
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dir,
      DEMO_MODE: 'false',
      ENABLE_SCHEDULER: 'false',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'TestPassword123!',
      ADMIN_TOKEN: 'admin-bearer-token-123456',
      CLI_UPDATER_URL: 'http://127.0.0.1:1',
    },
  });

  try {
    const { port } = await app.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/cli-updater/status`);
    assert.equal(unauth.status, 401);

    // Admin GET /status -> 200 (graceful offline degradation)
    const statusResp = await fetch(`${baseUrl}/api/cli-updater/status`, {
      headers: { Authorization: 'Bearer admin-bearer-token-123456' },
    });
    assert.equal(statusResp.status, 200);
    const statusJson = await statusResp.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.daemonOnline, false);
    assert.equal(statusJson.policy.scheduleHour, 4);

    // Admin PUT /policy -> 200
    const putResp = await fetch(`${baseUrl}/api/cli-updater/policy`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer admin-bearer-token-123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        scheduleMode: 'every_6h',
        targets: { opencode: { autoUpgrade: false } },
      }),
    });
    assert.equal(putResp.status, 200);
    const putJson = await putResp.json();
    assert.equal(putJson.ok, true);
    assert.equal(putJson.policy.scheduleMode, 'every_6h');
    assert.equal(putJson.policy.targets.opencode.autoUpgrade, false);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
