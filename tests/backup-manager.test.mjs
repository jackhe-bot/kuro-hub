import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { HubDatabase } from '../server/db.mjs';
import { createApp } from '../server/index.mjs';
import { ensureProactiveSchema } from '../server/lib/proactive-assistant.mjs';
import {
  BACKUP_FORMAT,
  KUROBAK_MAGIC,
  createSnapshot,
  deleteSnapshot,
  getBackupSchedule,
  getDataFootprint,
  getSnapshotDir,
  isAutoBackupDue,
  listSnapshots,
  packTar,
  previewBackupBuffer,
  previewSnapshotById,
  pruneSnapshots,
  restoreFromBackup,
  runBackupTick,
  saveBackupSchedule,
  unpackTar,
} from '../server/lib/backup-manager.mjs';

function createTempHubDb(prefix = 'kuro-backup-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const db = new HubDatabase({
    dataDir: dir,
    dbPath: path.join(dir, 'homenet-hub.sqlite'),
    demoMode: false,
    version: '1.0.0',
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
  });
  return {
    dir,
    db,
    cleanup() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function seedRichHubData(db, dataDir) {
  const ts = new Date().toISOString();

  // Notes & Ledger
  db.db
    .prepare(
      `INSERT INTO personal_notes (id, title, body, occurred_at, location, images_json, archived_at, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, '[]', '', ?, ?, '')`
    )
    .run('note_1', '重要备忘', '包含中文内容与测试数据', ts, '上海', ts, ts);

  db.db
    .prepare(
      `INSERT INTO personal_ledger_entries (id, person, kind, amount, date, channel, note, images_json, parent_id, category_id, group_id, group_payment_id, created_at, updated_at, deleted_at)
       VALUES (?, ?, 'lend', 50000, '2026-12-06', '微信', '测试借出', '[]', '', '', '', '', ?, ?, '')`
    )
    .run('ledger_1', '张三', ts, ts);

  // Agent chat rooms / messages / memories / portal_config (using real schemas)
  ensureProactiveSchema(db);
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS agent_chat_rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      sender_type TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_config (
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL
    );
  `);
  db.db
    .prepare('INSERT INTO agent_chat_rooms (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('room_1', '默认会话', ts, ts);
  db.db
    .prepare(
      'INSERT INTO agent_chat_messages (id, room_id, sender_type, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run('msg_1', 'room_1', 'user', 'hello', ts, ts);
  db.db
    .prepare(
      'INSERT INTO agent_chat_messages (id, room_id, sender_type, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run('msg_2', 'room_1', 'agent', 'world', ts, ts);
  db.db
    .prepare(
      "INSERT INTO assistant_memories (id, content, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)"
    )
    .run('mem_1', '偏好深色主题', ts, ts);
  db.db
    .prepare('INSERT INTO portal_config (id, revision, body) VALUES (1, 1, ?)')
    .run(JSON.stringify({ groups: [], services: [{ id: 's1', name: 'PVE' }, { id: 's2', name: 'NAS' }] }));

  // Personal attachments (including UTF-8 Chinese filename)
  const attachDir = path.join(dataDir, 'personal-attachments', 'notes');
  fs.mkdirSync(attachDir, { recursive: true });
  fs.writeFileSync(path.join(attachDir, '收据-测试.txt'), 'receipt-content-v1', 'utf8');

  // Artifacts (including nested path)
  const artDir = path.join(dataDir, 'artifacts', 'room_1');
  fs.mkdirSync(artDir, { recursive: true });
  fs.writeFileSync(path.join(artDir, 'report-中文报告.md'), '# Report v1\nOK', 'utf8');
}

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = Buffer.isBuffer(body)
        ? body
        : typeof body === 'string'
          ? Buffer.from(body, 'utf8')
          : Buffer.from(JSON.stringify(body), 'utf8');
      if (!reqHeaders['Content-Type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = payload.length;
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
            // binary or non-JSON
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer: buf, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function buildRawMaliciousTarHeader({ name, size = 0, typeflag = '0', linkname = '' }) {
  const header = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(header, 0, 0, Math.min(Buffer.byteLength(name, 'utf8'), 99));
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);
  if (linkname) {
    Buffer.from(linkname, 'utf8').copy(header, 157, 0, Math.min(Buffer.byteLength(linkname, 'utf8'), 99));
  }
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

// =============================================================================
// 1. Plain .tar.gz snapshot creation, manifest counts, SHA256, UTF-8 PAX
// =============================================================================

test('1. Plain .tar.gz snapshot creation, manifest counts, SHA256 & UTF-8 PAX unpack', () => {
  const env = createTempHubDb('kuro-bak-plain-');
  try {
    seedRichHubData(env.db, env.dir);

    const footprint = getDataFootprint(env.db);
    assert.ok(footprint.dbBytes > 0);
    assert.ok(footprint.attachmentsBytes > 0);
    assert.ok(footprint.artifactsBytes > 0);
    assert.equal(footprint.counts.notes, 1);
    assert.equal(footprint.counts.ledger, 1);
    // ensureProactiveSchema seeds default room-assistant-main alongside room_1
    assert.equal(footprint.counts.chatRooms, 2);
    assert.equal(footprint.counts.chatMessages, 2);
    assert.equal(footprint.counts.memories, 1);
    assert.equal(footprint.counts.homepageServices, 2);
    assert.equal(footprint.counts.personalAttachments, 1);
    assert.equal(footprint.counts.artifacts, 1);

    const snap = createSnapshot(env.db, {
      kind: 'manual',
      label: '首次手动备份',
      actor: 'tester',
    });

    assert.match(snap.id, /^snap_\d{8}_\d{6}_[0-9a-f]{4}$/);
    assert.equal(snap.filename, `${snap.id}.tar.gz`);
    assert.equal(snap.encrypted, false);
    assert.equal(snap.kind, 'manual');
    assert.equal(snap.label, '首次手动备份');
    assert.equal(snap.manifest.format, BACKUP_FORMAT);
    assert.deepEqual(snap.counts, footprint.counts);

    // Verify stored under hub-snapshots (NOT data/backups)
    const snapFile = path.join(getSnapshotDir(env.db), snap.filename);
    assert.ok(snapFile.includes('hub-snapshots'));
    assert.ok(fs.existsSync(snapFile));

    const rawBytes = fs.readFileSync(snapFile);
    const actualSha = crypto.createHash('sha256').update(rawBytes).digest('hex');
    assert.equal(snap.sha256, actualSha);
    assert.equal(snap.sizeBytes, rawBytes.length);

    // Unpack and check UTF-8 filenames & payload
    const tarBuf = zlib.gunzipSync(rawBytes);
    const entries = unpackTar(tarBuf);
    const names = entries.map((e) => e.name);
    assert.ok(names.includes('manifest.json'));
    assert.ok(names.includes('db/homenet-hub.sqlite'));
    assert.ok(names.includes('files/personal-attachments/notes/收据-测试.txt'));
    assert.ok(names.includes('files/artifacts/room_1/report-中文报告.md'));

    // Preview via ID
    const preview = previewSnapshotById({ db: env.db, snapshotId: snap.id });
    assert.equal(preview.ok, true);
    assert.equal(preview.needsPassphrase, false);
    assert.equal(preview.encrypted, false);
    assert.equal(preview.sha256, actualSha);
    assert.equal(preview.manifest.snapshotId, snap.id);
    assert.equal(preview.fileCount, 3); // db + 1 attachment + 1 artifact
  } finally {
    env.cleanup();
  }
});

// =============================================================================
// 2. Encrypted .kurobak creation, needsPassphrase preview, wrong/right passphrase
// =============================================================================

test('2. Encrypted .kurobak creation, needsPassphrase, wrong passphrase 400, right passphrase preview', () => {
  const env = createTempHubDb('kuro-bak-enc-');
  try {
    seedRichHubData(env.db, env.dir);

    // Passphrase < 4 chars rejected
    assert.throws(
      () => createSnapshot(env.db, { label: 'short', passphrase: '123' }),
      (err) => err.statusCode === 400 && err.code === 'INVALID_PASSPHRASE_LENGTH'
    );

    const snap = createSnapshot(env.db, {
      kind: 'manual',
      label: '加密快照',
      passphrase: 'super-secret-passphrase',
    });

    assert.equal(snap.encrypted, true);
    assert.equal(snap.filename, `${snap.id}.kurobak`);

    const snapPath = path.join(getSnapshotDir(env.db), snap.filename);
    const buf = fs.readFileSync(snapPath);
    assert.ok(buf.subarray(0, 8).equals(KUROBAK_MAGIC));

    // Preview without passphrase returns needsPassphrase: true + envelope meta
    const previewLocked = previewBackupBuffer({ buffer: buf, filename: snap.filename });
    assert.equal(previewLocked.ok, true);
    assert.equal(previewLocked.needsPassphrase, true);
    assert.equal(previewLocked.encrypted, true);
    assert.equal(previewLocked.meta.snapshotId, snap.id);
    assert.equal(previewLocked.meta.label, '加密快照');
    assert.equal(previewLocked.manifest, null);

    // Wrong passphrase fails cleanly with INVALID_PASSPHRASE (HTTP 400)
    assert.throws(
      () => previewBackupBuffer({ buffer: buf, filename: snap.filename, passphrase: 'wrong-password' }),
      (err) =>
        err.statusCode === 400 &&
        err.code === 'INVALID_PASSPHRASE' &&
        err.message === '解密口令错误或备份文件已损坏'
    );

    // Correct passphrase succeeds
    const previewUnlocked = previewBackupBuffer({
      buffer: buf,
      filename: snap.filename,
      passphrase: 'super-secret-passphrase',
    });
    assert.equal(previewUnlocked.ok, true);
    assert.equal(previewUnlocked.needsPassphrase, false);
    assert.equal(previewUnlocked.encrypted, true);
    assert.equal(previewUnlocked.manifest.snapshotId, snap.id);
    assert.equal(previewUnlocked.manifest.counts.notes, 1);
    assert.equal(previewUnlocked.fileCount, 3);
  } finally {
    env.cleanup();
  }
});

// =============================================================================
// 3. Path traversal / symlink / tampered payload rejection
// =============================================================================

test('3. Rejects path traversal, absolute paths, symlinks, and tampered payloads', () => {
  const zeroEnd = Buffer.alloc(1024, 0);

  // 3a. Path traversal entry
  const traversalTar = Buffer.concat([
    buildRawMaliciousTarHeader({ name: '../evil.txt', size: 0, typeflag: '0' }),
    zeroEnd,
  ]);
  assert.throws(
    () => unpackTar(traversalTar),
    (err) => err.statusCode === 400 && err.code === 'BACKUP_UNSAFE_ENTRY'
  );

  // 3b. Absolute path entry
  const absTar = Buffer.concat([
    buildRawMaliciousTarHeader({ name: '/etc/passwd', size: 0, typeflag: '0' }),
    zeroEnd,
  ]);
  assert.throws(
    () => unpackTar(absTar),
    (err) => err.statusCode === 400 && err.code === 'BACKUP_UNSAFE_ENTRY'
  );

  // 3c. Windows backslash traversal
  const winTar = Buffer.concat([
    buildRawMaliciousTarHeader({ name: 'files\\..\\evil.txt', size: 0, typeflag: '0' }),
    zeroEnd,
  ]);
  assert.throws(
    () => unpackTar(winTar),
    (err) => err.statusCode === 400 && err.code === 'BACKUP_UNSAFE_ENTRY'
  );

  // 3d. Symlink entry
  const symlinkTar = Buffer.concat([
    buildRawMaliciousTarHeader({ name: 'files/link', size: 0, typeflag: '2', linkname: '/etc/shadow' }),
    zeroEnd,
  ]);
  assert.throws(
    () => unpackTar(symlinkTar),
    (err) => err.statusCode === 400 && err.code === 'BACKUP_UNSAFE_ENTRY'
  );

  // 3e. Tampered payloadSha256 inside valid gzip+tar
  const fakeManifest = {
    format: BACKUP_FORMAT,
    snapshotId: 'snap_20261206_120000_abcd',
    createdAt: new Date().toISOString(),
    kind: 'manual',
    label: 'tampered',
    appVersion: '1.0.0',
    encrypted: false,
    counts: {},
    sizes: {},
    payloadSha256: '0'.repeat(64),
  };
  const fakeDb = Buffer.concat([Buffer.from('SQLite format 3\0', 'ascii'), Buffer.alloc(128, 0)]);
  const tamperedGz = zlib.gzipSync(
    packTar([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(fakeManifest), 'utf8') },
      { name: 'db/homenet-hub.sqlite', data: fakeDb },
    ])
  );
  assert.throws(
    () => previewBackupBuffer({ buffer: tamperedGz, filename: 'tampered.tar.gz' }),
    (err) => err.statusCode === 400 && err.code === 'INTEGRITY_CHECK_FAILED'
  );
});

// =============================================================================
// 4. Full restore round-trip & automatic pre_restore safety snapshot
// =============================================================================

test('4. Full restore round-trip restores DB & files and auto-creates pre_restore snapshot', () => {
  const env = createTempHubDb('kuro-bak-restore-');
  try {
    seedRichHubData(env.db, env.dir);

    // Take baseline encrypted snapshot
    const baseline = createSnapshot(env.db, {
      kind: 'manual',
      label: '基线备份',
      passphrase: 'restore-pass-2026',
    });

    // Mutate DB rows and filesystem heavily
    env.db.db.prepare('DELETE FROM personal_notes').run();
    env.db.db
      .prepare(
        `INSERT INTO personal_notes (id, title, body, occurred_at, location, images_json, archived_at, created_at, updated_at, deleted_at)
         VALUES ('note_mutated', '篡改后记录', 'should-be-reverted', ?, '', '[]', '', ?, ?, '')`
      )
      .run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString());

    const attachFile = path.join(env.dir, 'personal-attachments', 'notes', '收据-测试.txt');
    const extraAttachFile = path.join(env.dir, 'personal-attachments', 'extra-after.txt');
    fs.writeFileSync(attachFile, 'MUTATED-CONTENT', 'utf8');
    fs.writeFileSync(extraAttachFile, 'SHOULD-BE-REMOVED', 'utf8');

    const artFile = path.join(env.dir, 'artifacts', 'room_1', 'report-中文报告.md');
    fs.unlinkSync(artFile);
    const extraArtFile = path.join(env.dir, 'artifacts', 'new-after.md');
    fs.writeFileSync(extraArtFile, 'post-snapshot-artifact', 'utf8');

    // Restore from baseline snapshot
    const result = restoreFromBackup({
      db: env.db,
      snapshotId: baseline.id,
      passphrase: 'restore-pass-2026',
      actor: 'admin',
    });

    assert.equal(result.ok, true);
    assert.equal(result.restoredManifest.snapshotId, baseline.id);
    assert.equal(result.preRestoreSnapshot.kind, 'pre_restore');

    // Verify original DB state is back
    const notes = env.db.db.prepare('SELECT id, title, body FROM personal_notes').all();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].id, 'note_1');
    assert.equal(notes[0].title, '重要备忘');

    // Verify original attachment & artifact files are back, and post-snapshot extras are removed
    assert.equal(fs.readFileSync(attachFile, 'utf8'), 'receipt-content-v1');
    assert.equal(fs.existsSync(extraAttachFile), false);
    assert.equal(fs.readFileSync(artFile, 'utf8'), '# Report v1\nOK');
    assert.equal(fs.existsSync(extraArtFile), false);

    // Verify restore audit log was written to the reopened DB
    const audits = env.db.listAudits({ module: 'backup', limit: 10 });
    assert.ok(audits.some((a) => a.action === 'restore' && a.target === baseline.id));

    // Verify pre_restore snapshot actually captured the mutated pre-restore state!
    const prePath = path.join(getSnapshotDir(env.db), result.preRestoreSnapshot.filename);
    assert.ok(fs.existsSync(prePath));
    const prePreview = previewSnapshotById({ db: env.db, snapshotId: result.preRestoreSnapshot.id });
    assert.equal(prePreview.ok, true);
    assert.equal(prePreview.manifest.kind, 'pre_restore');
    assert.equal(prePreview.manifest.counts.personalAttachments, 2);
  } finally {
    env.cleanup();
  }
});

// =============================================================================
// 5. Auto retention pruning & Asia/Shanghai schedule timing
// =============================================================================

test('5. Auto retention pruning keeps newest N auto & latest 5 pre_restore, never deletes manual', () => {
  const env = createTempHubDb('kuro-bak-retention-');
  try {
    saveBackupSchedule(env.db, {
      enabled: true,
      frequency: 'daily',
      hour: 4,
      retentionCount: 3,
    });

    const baseTime = Date.parse('2026-12-01T00:00:00.000Z');
    const manualSnaps = [];
    for (let i = 0; i < 2; i++) {
      manualSnaps.push(
        createSnapshot(env.db, {
          kind: 'manual',
          label: `manual-${i}`,
          nowDate: new Date(baseTime + i * 10_000),
        })
      );
    }

    const autoSnaps = [];
    for (let i = 0; i < 5; i++) {
      autoSnaps.push(
        createSnapshot(env.db, {
          kind: 'auto',
          label: `auto-${i}`,
          nowDate: new Date(baseTime + 100_000 + i * 60_000),
        })
      );
    }

    const preSnaps = [];
    for (let i = 0; i < 7; i++) {
      preSnaps.push(
        createSnapshot(env.db, {
          kind: 'pre_restore',
          label: `pre-${i}`,
          nowDate: new Date(baseTime + 500_000 + i * 60_000),
        })
      );
    }

    const remaining = listSnapshots(env.db);
    const remManual = remaining.filter((s) => s.kind === 'manual');
    const remAuto = remaining.filter((s) => s.kind === 'auto');
    const remPre = remaining.filter((s) => s.kind === 'pre_restore');

    assert.equal(remManual.length, 2, 'manual snapshots must never be pruned');
    assert.equal(remAuto.length, 3, 'auto snapshots must be pruned to retentionCount=3');
    assert.deepEqual(
      remAuto.map((s) => s.id),
      [autoSnaps[4].id, autoSnaps[3].id, autoSnaps[2].id]
    );
    assert.equal(remPre.length, 5, 'pre_restore snapshots must be pruned to latest 5');
    assert.deepEqual(
      remPre.map((s) => s.id),
      [preSnaps[6].id, preSnaps[5].id, preSnaps[4].id, preSnaps[3].id, preSnaps[2].id]
    );

    // Test Asia/Shanghai schedule trigger (04:00 CST = 20:00 UTC previous day)
    // 2026-12-06 03:30 Asia/Shanghai = 2026-12-05T19:30:00Z -> NOT due yet
    const beforeSlot = new Date('2026-12-05T19:30:00.000Z');
    const sched = getBackupSchedule(env.db, beforeSlot);
    assert.equal(isAutoBackupDue(sched, beforeSlot.getTime()), false);

    // 2026-12-06 04:15 Asia/Shanghai = 2026-12-05T20:15:00Z -> DUE!
    const afterSlot = new Date('2026-12-05T20:15:00.000Z');
    const tick1 = runBackupTick(env.db, { nowDate: afterSlot });
    assert.equal(tick1.ok, true);
    assert.equal(tick1.skipped, false);
    assert.equal(tick1.schedule.lastAutoBackupStatus, 'ok');

    // Same day 05:00 Asia/Shanghai -> already backed up today, skip!
    const sameDayLater = new Date('2026-12-05T21:00:00.000Z');
    const tick2 = runBackupTick(env.db, { nowDate: sameDayLater });
    assert.equal(tick2.ok, true);
    assert.equal(tick2.skipped, true);

    // Explicit pruneSnapshots sanity
    const pruneRes = pruneSnapshots(env.db, { retentionCount: 2 });
    assert.equal(pruneRes.deletedIds.length, 1);
    assert.equal(listSnapshots(env.db).filter((s) => s.kind === 'auto').length, 2);
  } finally {
    env.cleanup();
  }
});

// =============================================================================
// 6. End-to-End HTTP API Routes (/api/backup/*) with Auth
// =============================================================================

test('6. End-to-end HTTP API /api/backup/* routes with auth, upload preview, restore & delete', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-bak-http-'));
  const adminToken = 'test-admin-backup-token-2026';
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: adminToken,
  });

  const { port } = await app.start();
  const authHeaders = { 'X-Admin-Token': adminToken };

  try {
    // 6a. Unauthenticated request must return 401
    const unauth = await sendHttp(port, { method: 'GET', path: '/api/backup/status' });
    assert.equal(unauth.status, 401);

    // Seed some data
    seedRichHubData(app.db, tmpDir);

    // 6b. GET /api/backup/status
    const statusRes = await sendHttp(port, {
      method: 'GET',
      path: '/api/backup/status',
      headers: authHeaders,
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.ok, true);
    assert.equal(statusRes.json.footprint.counts.notes, 1);
    assert.equal(statusRes.json.schedule.enabled, true);
    assert.equal(statusRes.json.schedule.hour, 4);
    assert.ok(Array.isArray(statusRes.json.snapshots));
    assert.ok(statusRes.json.snapshotDir.endsWith('hub-snapshots'));

    // 6c. PUT /api/backup/schedule
    const schedRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/backup/schedule',
      headers: authHeaders,
      body: { enabled: true, frequency: 'every3days', hour: 3, retentionCount: 10 },
    });
    assert.equal(schedRes.status, 200);
    assert.equal(schedRes.json.schedule.frequency, 'every3days');
    assert.equal(schedRes.json.schedule.hour, 3);
    assert.equal(schedRes.json.schedule.retentionCount, 10);

    // 6d. POST /api/backup/create (encrypted)
    const createRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/backup/create',
      headers: authHeaders,
      body: { label: 'HTTP 加密快照', passphrase: 'http-pass-42' },
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.json.ok, true);
    const snap = createRes.json.snapshot;
    assert.equal(snap.encrypted, true);
    assert.ok(snap.filename.endsWith('.kurobak'));

    // 6e. GET /api/backup/snapshots/:id/download
    const dlRes = await sendHttp(port, {
      method: 'GET',
      path: `/api/backup/snapshots/${encodeURIComponent(snap.id)}/download`,
      headers: authHeaders,
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers['content-type'], 'application/octet-stream');
    assert.equal(dlRes.headers['cache-control'], 'no-store');
    assert.ok(String(dlRes.headers['content-disposition']).includes(snap.filename));
    assert.equal(crypto.createHash('sha256').update(dlRes.buffer).digest('hex'), snap.sha256);

    // 6f. POST /api/backup/preview via fileBase64 (locked -> wrong pass -> right pass)
    const fileBase64 = dlRes.buffer.toString('base64');
    const prevLocked = await sendHttp(port, {
      method: 'POST',
      path: '/api/backup/preview',
      headers: authHeaders,
      body: { fileBase64, filename: snap.filename },
    });
    assert.equal(prevLocked.status, 200);
    assert.equal(prevLocked.json.needsPassphrase, true);

    const prevWrong = await sendHttp(port, {
      method: 'POST',
      path: '/api/backup/preview',
      headers: authHeaders,
      body: { fileBase64, filename: snap.filename, passphrase: 'bad-password' },
    });
    assert.equal(prevWrong.status, 400);
    assert.equal(prevWrong.json.code, 'INVALID_PASSPHRASE');

    const prevOk = await sendHttp(port, {
      method: 'POST',
      path: '/api/backup/preview',
      headers: authHeaders,
      body: { fileBase64, filename: snap.filename, passphrase: 'http-pass-42' },
    });
    assert.equal(prevOk.status, 200);
    assert.equal(prevOk.json.needsPassphrase, false);
    assert.equal(prevOk.json.manifest.snapshotId, snap.id);

    // 6g. Mutate live data, test confirmRestore guard, then restore via uploaded fileBase64
    app.db.db.prepare('DELETE FROM personal_notes').run();
    assert.equal(app.db.db.prepare('SELECT COUNT(*) AS cnt FROM personal_notes').get().cnt, 0);

    const restoreNoConfirm = await sendHttp(port, {
      method: 'POST',
      path: '/api/backup/restore',
      headers: authHeaders,
      body: { fileBase64, filename: snap.filename, passphrase: 'http-pass-42' },
    });
    assert.equal(restoreNoConfirm.status, 400);
    assert.equal(restoreNoConfirm.json.code, 'CONFIRM_REQUIRED');

    const restoreOk = await sendHttp(port, {
      method: 'POST',
      path: '/api/backup/restore',
      headers: authHeaders,
      body: {
        fileBase64,
        filename: snap.filename,
        passphrase: 'http-pass-42',
        confirmRestore: true,
      },
    });
    assert.equal(restoreOk.status, 200);
    assert.equal(restoreOk.json.ok, true);
    assert.equal(restoreOk.json.restoredManifest.snapshotId, snap.id);
    assert.equal(restoreOk.json.preRestoreSnapshot.kind, 'pre_restore');

    // Verify DB is restored live inside running server
    assert.equal(app.db.db.prepare('SELECT COUNT(*) AS cnt FROM personal_notes').get().cnt, 1);

    // 6h. DELETE /api/backup/snapshots/:id
    const delRes = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/backup/snapshots/${encodeURIComponent(snap.id)}`,
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.ok, true);
    assert.equal(delRes.json.deletedId, snap.id);

    // Downloading deleted snapshot returns 404
    const dlGone = await sendHttp(port, {
      method: 'GET',
      path: `/api/backup/snapshots/${encodeURIComponent(snap.id)}/download`,
      headers: authHeaders,
    });
    assert.equal(dlGone.status, 404);
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
