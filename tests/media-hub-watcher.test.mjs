import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  ensureMediaHubSchema,
  listActiveWatchTasks,
  markWatchTaskNotified,
  upsertWatchTask,
} from '../plugins/media-hub/server/store.mjs';
import {
  DEFAULT_STALLED_THRESHOLD_MS,
  runMediaDownloadWatcher,
} from '../plugins/media-hub/server/watcher-job.mjs';

function createWatcherTestEnv({ config = {}, secrets = {} } = {}) {
  const db = new DatabaseSync(':memory:');
  ensureMediaHubSchema(db);
  const emitted = [];
  const secretMap = new Map(
    Object.entries({
      media_qb_password: 'qb-secret-pass',
      media_emby_api_key: 'emby-secret-key',
      ...secrets,
    })
  );

  const pluginCtx = {
    pluginId: 'media-hub',
    pluginDb: db,
    config: {
      qbUrl: 'http://192.168.1.50:8080',
      qbUsername: 'admin',
      embyUrl: 'http://192.168.1.50:8096',
      ...config,
    },
    storage: { baseDir: '' },
    resolveSecret: (ref) => secretMap.get(String(ref || '').replace(/^vault:\/\//i, '')) || '',
    async emitProactiveEvent(event) {
      emitted.push(event);
      return event;
    },
  };

  return { db, pluginCtx, emitted };
}

test('watcher detects completion, probes Emby, and atomically deduplicates notifications across repeated polls', async () => {
  const { db, pluginCtx, emitted } = createWatcherTestEnv();

  upsertWatchTask(db, {
    taskKey: 'hash_complete_01',
    tmdbId: '693134',
    title: '沙丘2',
    channel: 'moviepilot',
    currentState: 'downloading',
    meta: { torrentHash: 'hash_complete_01', progress: 0.7 },
  });

  const deps = {
    createQbClient: () => ({
      listTorrents: async () => ({
        ok: true,
        items: [
          {
            hash: 'hash_complete_01',
            name: 'Dune.Part.Two.2024.2160p',
            state: 'uploading',
            progress: 1,
            size: 40 * 1024 ** 3,
            dlspeed: 0,
            upspeed: 2_000_000,
          },
        ],
      }),
    }),
    searchEmbyItems: async () => ({
      ok: true,
      items: [{ id: 'emby_item_777', title: '沙丘2', tmdbId: '693134' }],
    }),
  };

  // Poll 1: transitions downloading -> completed, emits 1 notification
  const run1 = await runMediaDownloadWatcher(pluginCtx, deps);
  assert.equal(run1.ok, true);
  assert.equal(run1.completedCount, 1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].payload.eventType, 'completed');
  assert.equal(emitted[0].payload.embyReady, true);
  assert.match(emitted[0].title, /已下载并入库/);

  // Task should no longer be in active list
  assert.equal(listActiveWatchTasks(db).length, 0);

  // Atomic dedup direct check: marking 'completed' again MUST return false
  assert.equal(markWatchTaskNotified(db, 'hash_complete_01', 'completed'), false);

  // Poll 2 & Poll 3: even if re-run, MUST NOT emit duplicate completion events
  await runMediaDownloadWatcher(pluginCtx, deps);
  await runMediaDownloadWatcher(pluginCtx, deps);
  assert.equal(emitted.length, 1, 'Repeated polling must emit completion event strictly once');
});

test('watcher enforces 45-minute continuous stalledDL threshold and deduplicates dead-torrent alerts', async () => {
  const { db, pluginCtx, emitted } = createWatcherTestEnv();
  const t0 = Date.parse('2026-12-20T10:00:00.000Z');

  upsertWatchTask(db, {
    taskKey: 'hash_stall_01',
    title: '冷门老片 1998 4K',
    channel: 'moviepilot',
    currentState: 'downloading',
    meta: { torrentHash: 'hash_stall_01', progress: 0.25 },
  });

  const makeDeps = (nowMs, torrentOverride = {}) => ({
    nowMs,
    stalledThresholdMs: DEFAULT_STALLED_THRESHOLD_MS, // 45 min
    createQbClient: () => ({
      listTorrents: async () => ({
        ok: true,
        items: [
          {
            hash: 'hash_stall_01',
            name: 'Old.Rare.Movie.1998.2160p',
            state: 'stalledDL',
            progress: 0.25,
            size: 15 * 1024 ** 3,
            dlspeed: 0,
            upspeed: 0,
            ...torrentOverride,
          },
        ],
      }),
    }),
  });

  // T = 0 min: first observation of stalledDL -> records stalled_since, NO alert yet
  await runMediaDownloadWatcher(pluginCtx, makeDeps(t0));
  assert.equal(emitted.length, 0);
  let row = db.prepare('SELECT current_state, stalled_since FROM download_watch_tasks WHERE task_key = ?').get('hash_stall_01');
  assert.equal(row.current_state, 'downloading');
  assert.equal(row.stalled_since, new Date(t0).toISOString());

  // T = +30 min: still under 45 min -> NO alert yet
  await runMediaDownloadWatcher(pluginCtx, makeDeps(t0 + 30 * 60 * 1000));
  assert.equal(emitted.length, 0);

  // T = +45 min: hits exact 45 min threshold -> transitions to stalled, emits 1 alert
  const runAt45 = await runMediaDownloadWatcher(pluginCtx, makeDeps(t0 + 45 * 60 * 1000));
  assert.equal(runAt45.stalledCount, 1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].payload.eventType, 'stalled');
  assert.equal(emitted[0].payload.stalledMinutes, 45);
  row = db.prepare('SELECT current_state, last_notified_state FROM download_watch_tasks WHERE task_key = ?').get('hash_stall_01');
  assert.equal(row.current_state, 'stalled');
  assert.equal(row.last_notified_state, 'stalled');

  // T = +60 min: still stalled -> atomic dedup prevents duplicate alert!
  await runMediaDownloadWatcher(pluginCtx, makeDeps(t0 + 60 * 60 * 1000));
  assert.equal(emitted.length, 1, 'Stalled alert must not duplicate across polls');
});

test('watcher resets stalled_since when torrent resumes speed before 45 minutes', async () => {
  const { db, pluginCtx, emitted } = createWatcherTestEnv();
  const t0 = Date.parse('2026-12-20T12:00:00.000Z');

  upsertWatchTask(db, {
    taskKey: 'hash_recover_01',
    title: '恢复下载测试片',
    channel: 'moviepilot',
    currentState: 'downloading',
    meta: { torrentHash: 'hash_recover_01', progress: 0.1 },
  });

  // T = 0: stalledDL
  await runMediaDownloadWatcher(pluginCtx, {
    nowMs: t0,
    createQbClient: () => ({
      listTorrents: async () => ({
        ok: true,
        items: [{ hash: 'hash_recover_01', name: 'Recover.Test', state: 'stalledDL', progress: 0.1, dlspeed: 0 }],
      }),
    }),
  });
  let row = db.prepare('SELECT stalled_since FROM download_watch_tasks WHERE task_key = ?').get('hash_recover_01');
  assert.ok(row.stalled_since);

  // T = +20 min: resumes downloading with speed > 0 -> stalled_since cleared
  await runMediaDownloadWatcher(pluginCtx, {
    nowMs: t0 + 20 * 60 * 1000,
    createQbClient: () => ({
      listTorrents: async () => ({
        ok: true,
        items: [{ hash: 'hash_recover_01', name: 'Recover.Test', state: 'downloading', progress: 0.4, dlspeed: 4_500_000 }],
      }),
    }),
  });
  row = db.prepare('SELECT stalled_since, current_state FROM download_watch_tasks WHERE task_key = ?').get('hash_recover_01');
  assert.equal(row.stalled_since, '');
  assert.equal(row.current_state, 'downloading');
  assert.equal(emitted.length, 0);
});

test('watcher detects missingFiles/error state, auto-adopts MP-tagged torrents, and skips cleanly when unconfigured', async () => {
  const { db, pluginCtx, emitted } = createWatcherTestEnv();

  // Auto-adopt MP-tagged torrent that immediately hits missingFiles error
  const deps = {
    createQbClient: () => ({
      listTorrents: async () => ({
        ok: true,
        items: [
          {
            hash: 'hash_mp_err_01',
            name: 'Severance.S02E01.2160p',
            state: 'missingFiles',
            progress: 0.5,
            size: 8 * 1024 ** 3,
            dlspeed: 0,
            category: 'moviepilot',
            tags: 'MP,tv',
          },
        ],
      }),
    }),
  };

  const r1 = await runMediaDownloadWatcher(pluginCtx, deps);
  assert.equal(r1.adoptedTorrents, 1);
  assert.equal(r1.errorCount, 1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].payload.eventType, 'error');
  assert.equal(emitted[0].payload.qbState, 'missingFiles');

  // Re-poll does not duplicate error alert
  await runMediaDownloadWatcher(pluginCtx, deps);
  assert.equal(emitted.length, 1);

  // Lightweight skip when qbUrl is unconfigured
  const unconfiguredEnv = createWatcherTestEnv({ config: { qbUrl: '' } });
  const skipRes = await runMediaDownloadWatcher(unconfiguredEnv.pluginCtx);
  assert.equal(skipRes.ok, true);
  assert.equal(skipRes.skipped, true);
  assert.equal(skipRes.reason, 'qb_unconfigured');
});
