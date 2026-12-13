/**
 * Kuro Hub Core Microkernel — Per-Plugin Isolated SQLite & Storage Manager.
 *
 * Every plugin owns a physically isolated storage directory and its own SQLite WAL
 * database file (`<pluginId>.sqlite`) plus `files/` and `backups/` subdirectories.
 *
 * Storage modes:
 *   - 'data-root'  (Docker-safe default): `<DATA_DIR>/plugins/<pluginId>/<pluginId>.sqlite`
 *   - 'plugin-dir' (Co-located deploy dir): `<pluginDir>/data/<pluginId>.sqlite`
 *
 * Zero external dependencies (Node.js 24 built-in `node:sqlite`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_STORAGE_MODES = new Set(['data-root', 'plugin-dir']);

function nowIso() {
  return new Date().toISOString();
}

export function assertValidPluginId(pluginId) {
  const id = String(pluginId || '').trim().toLowerCase();
  if (!SAFE_PLUGIN_ID_RE.test(id)) {
    throw new Error(`Invalid pluginId for isolated storage: "${pluginId}"`);
  }
  return id;
}

function isPathInside(parentDir, targetPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function runIsolatedMigrations(sqliteDb, pluginId, migrations = []) {
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS plugin_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      applied_at TEXT NOT NULL
    );
  `);

  if (!Array.isArray(migrations) || migrations.length === 0) {
    return { applied: [], totalApplied: countMigrations(sqliteDb) };
  }

  const sorted = [...migrations]
    .filter((m) => m && Number.isInteger(Number(m.version)) && Number(m.version) > 0)
    .sort((a, b) => Number(a.version) - Number(b.version));

  const appliedSet = new Set(
    sqliteDb
      .prepare('SELECT version FROM plugin_migrations')
      .all()
      .map((r) => Number(r.version))
  );

  const newlyApplied = [];
  const insertStmt = sqliteDb.prepare(
    'INSERT INTO plugin_migrations (version, name, applied_at) VALUES (?, ?, ?)'
  );

  for (const mig of sorted) {
    const version = Number(mig.version);
    if (appliedSet.has(version)) continue;
    const name = String(mig.name || `v${version}`).trim();
    sqliteDb.exec('BEGIN IMMEDIATE');
    try {
      if (typeof mig.sql === 'string' && mig.sql.trim()) {
        sqliteDb.exec(mig.sql);
      } else if (typeof mig.up === 'function') {
        mig.up(sqliteDb, { pluginId });
      } else {
        throw new Error(`Migration v${version} for plugin "${pluginId}" missing sql or up()`);
      }
      insertStmt.run(version, name, nowIso());
      sqliteDb.exec('COMMIT');
      appliedSet.add(version);
      newlyApplied.push({ version, name });
    } catch (err) {
      try {
        sqliteDb.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw new Error(
        `Isolated migration v${version} (${name}) failed for plugin "${pluginId}": ${err?.message || err}`
      );
    }
  }

  return { applied: newlyApplied, totalApplied: appliedSet.size };
}

function countMigrations(sqliteDb) {
  try {
    const row = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM plugin_migrations').get();
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  }
}

export function createPluginDbManager({ dataDir, defaultStorageMode = 'data-root' } = {}) {
  const resolvedDataRoot = path.resolve(String(dataDir || path.join(process.cwd(), 'data')));
  const pluginsDataRoot = path.join(resolvedDataRoot, 'plugins');
  const fallbackMode = VALID_STORAGE_MODES.has(defaultStorageMode) ? defaultStorageMode : 'data-root';

  /** @type {Map<string, { db: DatabaseSync, dbPath: string, baseDir: string, filesDir: string, backupsDir: string, storageMode: string, openedAt: string }>} */
  const openHandles = new Map();

  function resolvePluginStorage(pluginId, opts = {}) {
    const id = assertValidPluginId(pluginId);
    const requestedMode = VALID_STORAGE_MODES.has(opts?.storageMode)
      ? opts.storageMode
      : fallbackMode;

    let storageMode = requestedMode;
    let baseDir = '';
    if (storageMode === 'plugin-dir' && opts?.pluginDir) {
      const resolvedPluginDir = path.resolve(String(opts.pluginDir));
      baseDir = path.join(resolvedPluginDir, 'data');
    } else {
      storageMode = 'data-root';
      baseDir = path.join(pluginsDataRoot, id);
    }

    const dbPath = path.join(baseDir, `${id}.sqlite`);
    const filesDir = path.join(baseDir, 'files');
    const backupsDir = path.join(baseDir, 'backups');

    return { pluginId: id, storageMode, baseDir, dbPath, filesDir, backupsDir };
  }

  function openPluginDb(pluginId, opts = {}) {
    const id = assertValidPluginId(pluginId);
    const existing = openHandles.get(id);
    if (existing) {
      if (Array.isArray(opts?.migrations) && opts.migrations.length > 0) {
        runIsolatedMigrations(existing.db, id, opts.migrations);
      }
      return existing;
    }

    const layout = resolvePluginStorage(id, opts);
    fs.mkdirSync(layout.baseDir, { recursive: true });
    fs.mkdirSync(layout.filesDir, { recursive: true });
    fs.mkdirSync(layout.backupsDir, { recursive: true });

    const sqliteDb = new DatabaseSync(layout.dbPath);
    sqliteDb.exec('PRAGMA journal_mode = WAL;');
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec('PRAGMA busy_timeout = 5000;');

    const migrationResult = runIsolatedMigrations(sqliteDb, id, opts?.migrations || []);

    const handle = {
      pluginId: id,
      db: sqliteDb,
      dbPath: layout.dbPath,
      baseDir: layout.baseDir,
      filesDir: layout.filesDir,
      backupsDir: layout.backupsDir,
      storageMode: layout.storageMode,
      openedAt: nowIso(),
      migrationResult,
    };

    openHandles.set(id, handle);
    return handle;
  }

  function getOpenHandle(pluginId) {
    const id = assertValidPluginId(pluginId);
    return openHandles.get(id) || null;
  }

  function getPluginDbStats(pluginId, opts = {}) {
    const layout = resolvePluginStorage(pluginId, opts);
    const handle = openHandles.get(layout.pluginId) || null;
    const exists = fs.existsSync(layout.dbPath);
    let sizeBytes = 0;
    if (exists) {
      try {
        sizeBytes = fs.statSync(layout.dbPath).size;
      } catch {
        sizeBytes = 0;
      }
    }

    let tableCount = 0;
    let migrationCount = 0;
    if (handle) {
      try {
        const tbl = handle.db
          .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
          .get();
        tableCount = Number(tbl?.cnt || 0);
        migrationCount = countMigrations(handle.db);
      } catch {
        // ignore stat errors
      }
    }

    return {
      pluginId: layout.pluginId,
      storageMode: layout.storageMode,
      baseDir: layout.baseDir,
      dbPath: layout.dbPath,
      filesDir: layout.filesDir,
      backupsDir: layout.backupsDir,
      exists,
      open: Boolean(handle),
      sizeBytes,
      tableCount,
      migrationCount,
    };
  }

  function closePluginDb(pluginId) {
    const id = assertValidPluginId(pluginId);
    const handle = openHandles.get(id);
    if (!handle) return false;
    try {
      try {
        handle.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // best-effort checkpoint
      }
      handle.db.close();
    } finally {
      openHandles.delete(id);
    }
    return true;
  }

  function closeAll() {
    const ids = [...openHandles.keys()];
    for (const id of ids) {
      try {
        closePluginDb(id);
      } catch {
        // ignore close errors on shutdown
      }
    }
  }

  function purgePluginStorage(pluginId, opts = {}) {
    const layout = resolvePluginStorage(pluginId, opts);
    closePluginDb(layout.pluginId);

    const allowedParent =
      layout.storageMode === 'plugin-dir' && opts?.pluginDir
        ? path.resolve(String(opts.pluginDir))
        : pluginsDataRoot;

    if (!isPathInside(allowedParent, layout.baseDir)) {
      throw new Error(`Refusing to purge storage outside allowed root: ${layout.baseDir}`);
    }
    if (fs.existsSync(layout.baseDir)) {
      fs.rmSync(layout.baseDir, { recursive: true, force: true });
      return true;
    }
    return false;
  }

  function listOpenPluginIds() {
    return [...openHandles.keys()];
  }

  return {
    pluginsDataRoot,
    resolvePluginStorage,
    openPluginDb,
    getOpenHandle,
    getPluginDbStats,
    closePluginDb,
    closeAll,
    purgePluginStorage,
    listOpenPluginIds,
  };
}
