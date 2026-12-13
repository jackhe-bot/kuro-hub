import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createUnifiedScheduler, defaultScheduler } from '../core/server/unified-scheduler.mjs';
import {
  CORE_SCHEMA_DOMAINS,
  registerCoreSchemaBaseline,
  getSchemaInventory,
} from '../core/server/schema-bootstrap.mjs';
import { createWorkerPool } from '../core/server/worker-pool.mjs';
import { HubScheduler } from '../server/scheduler.mjs';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('UnifiedScheduler: registration, anti-reentrancy overlap skip, error isolation, snapshot & stopAll', async () => {
  assert.equal(typeof defaultScheduler.register, 'function');
  assert.equal(typeof defaultScheduler.getSnapshot, 'function');

  const scheduler = createUnifiedScheduler();

  try {
    // 1. Anti-reentrancy overlap skip
    let activeConcurrency = 0;
    let maxConcurrency = 0;
    let completions = 0;

    scheduler.register({
      id: 'slow-job',
      group: 'alpha',
      intervalMs: 25,
      runImmediately: false,
      unref: true,
      handler: async () => {
        activeConcurrency += 1;
        maxConcurrency = Math.max(maxConcurrency, activeConcurrency);
        await delay(90);
        completions += 1;
        activeConcurrency -= 1;
        return 'slow-done';
      },
    });

    // Fire triggerNow while interval ticks are also attempting to enter
    const p1 = scheduler.triggerNow('slow-job');
    await delay(10);
    const p2 = scheduler.triggerNow('slow-job');
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.ok, true);
    assert.equal(r1.skipped, false);
    assert.equal(r1.result, 'slow-done');
    assert.equal(r2.ok, true);
    assert.equal(r2.skipped, true);
    assert.equal(maxConcurrency, 1, 'handler must never execute concurrently');
    assert.ok(completions >= 1);

    // 2. Error isolation (sync throw + async reject then recovery)
    let mode = 'sync-throw';
    scheduler.register({
      id: 'flaky-job',
      group: 'beta',
      intervalMs: 60_000,
      handler: () => {
        if (mode === 'sync-throw') throw new Error('boom-sync');
        if (mode === 'async-reject') return Promise.reject(new Error('boom-async'));
        return 'recovered';
      },
    });

    const errRes1 = await scheduler.triggerNow('flaky-job');
    assert.equal(errRes1.ok, false);
    assert.match(errRes1.error, /boom-sync/);

    mode = 'async-reject';
    const errRes2 = await scheduler.triggerNow('flaky-job');
    assert.equal(errRes2.ok, false);
    assert.match(errRes2.error, /boom-async/);

    let snap = scheduler.getSnapshot();
    const flakyMid = snap.find((j) => j.id === 'flaky-job');
    assert.equal(flakyMid.runCount, 2);
    assert.equal(flakyMid.errorCount, 2);
    assert.match(flakyMid.lastError, /boom-async/);
    assert.equal(typeof flakyMid.lastRunAt, 'string');
    assert.equal(typeof flakyMid.lastDurationMs, 'number');

    mode = 'ok';
    const okRes = await scheduler.triggerNow('flaky-job');
    assert.equal(okRes.ok, true);
    assert.equal(okRes.result, 'recovered');

    snap = scheduler.getSnapshot();
    const slowSnap = snap.find((j) => j.id === 'slow-job');
    const flakySnap = snap.find((j) => j.id === 'flaky-job');
    assert.ok(slowSnap.skipCount >= 1, `expected skipCount >= 1, got ${slowSnap.skipCount}`);
    assert.equal(flakySnap.runCount, 3);
    assert.equal(flakySnap.errorCount, 2);
    assert.equal(flakySnap.lastError, null, 'lastError should clear after a clean run');

    // 3. unregisterGroup + missing triggerNow + stopAll
    const removedAlpha = scheduler.unregisterGroup('alpha');
    assert.equal(removedAlpha, 1);
    assert.equal(scheduler.getSnapshot().length, 1);

    const missing = await scheduler.triggerNow('non-existent');
    assert.equal(missing.ok, false);
    assert.equal(missing.missing, true);

    const stopped = scheduler.stopAll();
    assert.equal(stopped, 1);
    assert.deepEqual(scheduler.getSnapshot(), []);
  } finally {
    scheduler.stopAll();
  }
});

test('HubScheduler: delegates timers to UnifiedScheduler, exposes getSchedulerSnapshot & preserves API', async () => {
  const sqlite = new DatabaseSync(':memory:');
  let pruneCalls = 0;

  const mockDb = {
    db: sqlite,
    pruneExpiredLogs: () => {
      pruneCalls += 1;
    },
    pruneExpiredSessions: () => {},
    getSettings: () => ({
      probeIntervalMin: 5,
      autoCircuitBreak: false,
      certAutoRenewEnabled: false,
    }),
    listSubscriptions: () => [],
    listNodesWithSecrets: () => [],
    listNodes: () => [],
    recordSecurityEvent: () => ({ inserted: false }),
    addAudit: () => {},
  };

  const mockOpenLucky = {
    getAccessLogs: async () => [],
    runAutoRenewCheck: async () => ({ beforeDays: 15, renewed: [], failed: [] }),
  };

  const hubScheduler = new HubScheduler(
    { enableScheduler: true, demoMode: false, probeIntervalMin: 5 },
    mockDb,
    { openlucky: mockOpenLucky }
  );

  try {
    const hookFn = async () => ({ ok: true });
    hubScheduler.setDispatchRoomHook(hookFn);
    assert.equal(hubScheduler.dispatchRoomHook, hookFn);

    hubScheduler.start();
    assert.equal(pruneCalls, 1);

    const snapshot = hubScheduler.getSchedulerSnapshot();
    const ids = snapshot.map((j) => j.id).sort();
    assert.deepEqual(ids, [
      'hub:agent-schedules',
      'hub:anomaly-ingest',
      'hub:cert-auto-renew',
      'hub:maintenance',
      'hub:vps-probe',
    ]);
    for (const job of snapshot) {
      assert.equal(job.group, 'hub-scheduler');
      assert.ok(job.intervalMs > 0);
    }

    // Verify public methods still function normally
    const scheduleTick = await hubScheduler.runAgentSchedulesTick(Date.now());
    assert.equal(typeof scheduleTick, 'object');

    const ingestRes = await hubScheduler.ingestExternalAnomalies({ hours: 1, force: true });
    assert.equal(ingestRes.ok, true);

    hubScheduler.stop();
    assert.deepEqual(hubScheduler.getSchedulerSnapshot(), []);
  } finally {
    hubScheduler.stop();
    sqlite.close();
  }
});

test('SchemaBootstrap: registerCoreSchemaBaseline idempotency & getSchemaInventory on in-memory SQLite', () => {
  const db = new DatabaseSync(':memory:');
  try {
    // Seed a mix of core tables + an unmanaged ad-hoc table with live data
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL);
      INSERT INTO users (username) VALUES ('alice');
      CREATE TABLE vault_secrets (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO vault_secrets (id, value) VALUES ('k1', 'secret-val');
      CREATE TABLE portal_config (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE iconhub_icons (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE adhoc_unmanaged_table (id INTEGER PRIMARY KEY, note TEXT);
    `);

    // Before baseline registration, all live tables are unmanaged
    const before = getSchemaInventory(db);
    assert.equal(before.registeredDomains.length, 0);
    assert.equal(before.registeredTables.length, 0);
    assert.ok(before.unmanagedTables.includes('users'));
    assert.ok(before.unmanagedTables.includes('adhoc_unmanaged_table'));

    // First baseline registration across all 10 core domains
    const first = registerCoreSchemaBaseline(db);
    assert.equal(first.totalDomains, CORE_SCHEMA_DOMAINS.length);
    assert.equal(first.newlyApplied.length, 10);
    assert.equal(first.alreadyApplied.length, 0);

    // Second baseline registration is 100% idempotent
    const second = registerCoreSchemaBaseline(db);
    assert.equal(second.newlyApplied.length, 0);
    assert.equal(second.alreadyApplied.length, 10);

    // Existing live data must be completely preserved (never dropped or altered)
    const userRow = db.prepare('SELECT username FROM users WHERE id = 1').get();
    assert.equal(userRow.username, 'alice');
    const secretRow = db.prepare("SELECT value FROM vault_secrets WHERE id = 'k1'").get();
    assert.equal(secretRow.value, 'secret-val');

    // Verify plugin_migrations has 10 version-1 baseline records
    const migCount = db.prepare('SELECT COUNT(*) AS cnt FROM plugin_migrations WHERE version = 1').get();
    assert.equal(Number(migCount.cnt), 10);

    // Inspect schema inventory
    const inv = getSchemaInventory(db);
    assert.equal(inv.registeredDomains.length, 10);
    assert.ok(inv.registeredTables.includes('users'));
    assert.ok(inv.registeredTables.includes('vault_secrets'));
    assert.ok(inv.registeredTables.includes('portal_config'));
    assert.ok(inv.registeredTables.includes('iconhub_icons'));
    assert.ok(inv.registeredTables.includes('plugin_migrations'));
    assert.equal(inv.tableOwners.users, 'core-base');
    assert.equal(inv.tableOwners.vault_secrets, 'vault');
    assert.equal(inv.tableOwners.portal_config, 'portal');
    assert.equal(inv.tableOwners.iconhub_icons, 'iconhub');

    assert.deepEqual(inv.unmanagedTables, ['adhoc_unmanaged_table']);
    assert.equal(inv.domainSummary.vault.version, 1);
    assert.deepEqual(inv.domainSummary.vault.presentTables, ['vault_secrets']);

    // Custom domain registration updates inventory ownership
    const customReg = registerCoreSchemaBaseline(db, [
      { id: 'custom-adhoc', tables: ['adhoc_unmanaged_table'] },
    ]);
    assert.deepEqual(customReg.newlyApplied, ['custom-adhoc']);
    const invAfterCustom = getSchemaInventory(db);
    assert.deepEqual(invAfterCustom.unmanagedTables, []);
    assert.equal(invAfterCustom.tableOwners.adhoc_unmanaged_table, 'custom-adhoc');
  } finally {
    db.close();
  }
});

test('WorkerPool: sha256, gzip/gunzip round-trip, json_parse_summary, sqlite_readonly_query (WAL), timeout respawn & destroy', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-worker-pool-'));
  const walDbPath = path.join(tmpDir, 'readonly-test.sqlite');

  // Create a real WAL-mode SQLite database with seed rows
  const setupDb = new DatabaseSync(walDbPath);
  setupDb.exec('PRAGMA journal_mode = WAL;');
  setupDb.exec(`
    CREATE TABLE metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service TEXT NOT NULL,
      latency_ms INTEGER NOT NULL
    );
  `);
  const insert = setupDb.prepare('INSERT INTO metrics (service, latency_ms) VALUES (?, ?)');
  insert.run('gateway', 12);
  insert.run('vault', 7);
  insert.run('gateway', 19);
  setupDb.close();

  const pool = createWorkerPool({ size: 2, taskTimeoutMs: 5000 });

  try {
    const initialStats = pool.getStats();
    assert.equal(initialStats.size, 2);
    assert.equal(initialStats.activeWorkers, 2);
    assert.equal(initialStats.destroyed, false);

    // 1. sha256
    const sampleText = 'kuro-hub-zero-dependency-worker-pool-2026';
    const expectedHash = crypto.createHash('sha256').update(sampleText, 'utf8').digest('hex');
    const hashRes = await pool.exec('sha256', sampleText);
    assert.equal(hashRes.hash, expectedHash);
    assert.equal(hashRes.algorithm, 'sha256');
    assert.equal(hashRes.byteLength, Buffer.byteLength(sampleText, 'utf8'));

    // 2. gzip / gunzip round-trip
    const payloadText = 'Homenet Hub Telemetry Line\n'.repeat(200);
    const zipped = await pool.exec('gzip', payloadText);
    assert.ok(zipped.data instanceof Uint8Array);
    assert.ok(zipped.compressedBytes < zipped.originalBytes, 'gzip should compress repetitive payload');

    const unzipped = await pool.exec('gunzip', { data: zipped.data, asText: true });
    assert.equal(unzipped.text, payloadText);
    assert.equal(unzipped.byteLength, Buffer.byteLength(payloadText, 'utf8'));

    // 3. json_parse_summary (valid & invalid)
    const validSummary = await pool.exec(
      'json_parse_summary',
      JSON.stringify({ service: 'hub', nodes: [{ id: 1 }, { id: 2 }], ok: true })
    );
    assert.equal(validSummary.valid, true);
    assert.equal(validSummary.rootType, 'object');
    assert.deepEqual(validSummary.topLevelKeys, ['service', 'nodes', 'ok']);
    assert.equal(validSummary.keyCount, 3);
    assert.ok(validSummary.maxDepth >= 3);

    const invalidSummary = await pool.exec('json_parse_summary', '{ broken json');
    assert.equal(invalidSummary.valid, false);
    assert.equal(typeof invalidSummary.error, 'string');

    // 4. sqlite_readonly_query against real WAL file
    const queryRes = await pool.exec('sqlite_readonly_query', {
      dbPath: walDbPath,
      sql: 'SELECT service, COUNT(*) AS cnt, AVG(latency_ms) AS avg_ms FROM metrics WHERE service = ? GROUP BY service',
      params: ['gateway'],
    });
    assert.equal(queryRes.rowCount, 1);
    assert.equal(queryRes.truncated, false);
    assert.equal(queryRes.rows[0].service, 'gateway');
    assert.equal(Number(queryRes.rows[0].cnt), 2);
    assert.equal(Number(queryRes.rows[0].avg_ms), 15.5);

    // Reject mutating SQL in readonly query
    await assert.rejects(
      () =>
        pool.exec('sqlite_readonly_query', {
          dbPath: walDbPath,
          sql: 'DELETE FROM metrics',
        }),
      /read-only SQL/i
    );

    // 5. Timeout + automatic worker respawn recovery
    await assert.rejects(
      () =>
        pool.exec(
          'sqlite_readonly_query',
          {
            dbPath: walDbPath,
            sql: 'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 2000000) SELECT COUNT(*) AS total FROM cnt',
          },
          { timeoutMs: 25 }
        ),
      (err) => err && err.code === 'ETIMEDOUT'
    );

    const afterTimeoutStats = pool.getStats();
    assert.ok(afterTimeoutStats.timedOut >= 1, 'should record timeout');
    assert.ok(afterTimeoutStats.respawns >= 1, 'should automatically respawn timed-out worker');
    assert.equal(afterTimeoutStats.activeWorkers, 2, 'pool should maintain full worker count after respawn');

    // Verify pool continues serving tasks cleanly after respawn
    const postRespawnHashes = await Promise.all([
      pool.exec('sha256', 'after-respawn-1'),
      pool.exec('sha256', 'after-respawn-2'),
    ]);
    assert.equal(postRespawnHashes[0].hash, crypto.createHash('sha256').update('after-respawn-1').digest('hex'));
    assert.equal(postRespawnHashes[1].hash, crypto.createHash('sha256').update('after-respawn-2').digest('hex'));

    // 6. Clean destroy
    await pool.destroy();
    const finalStats = pool.getStats();
    assert.equal(finalStats.destroyed, true);
    assert.equal(finalStats.activeWorkers, 0);

    await assert.rejects(() => pool.exec('sha256', 'after-destroy'), /destroyed/i);
  } finally {
    await pool.destroy();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
