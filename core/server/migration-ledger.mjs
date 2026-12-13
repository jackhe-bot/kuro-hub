/**
 * Kuro Hub Microkernel — Plugin Migration Ledger
 *
 * Tracks idempotent, per-version transactional SQLite schema migrations
 * executed on behalf of plugins in `plugin_migrations`.
 */

const initializedLedgerDbs = new WeakSet();

function resolveSqlite(db) {
  const sqlite = db?.db ?? db;
  if (!sqlite || typeof sqlite.exec !== 'function' || typeof sqlite.prepare !== 'function') {
    throw new Error('createMigrationLedger requires a valid SQLite DatabaseSync or HubDatabase instance');
  }
  return sqlite;
}

function nowIso() {
  return new Date().toISOString();
}

export function ensureMigrationLedgerSchema(db) {
  const sqlite = resolveSqlite(db);
  if (initializedLedgerDbs.has(sqlite)) return;

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS plugin_migrations (
      plugin_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      applied_at TEXT NOT NULL,
      PRIMARY KEY (plugin_id, version)
    );
  `);

  initializedLedgerDbs.add(sqlite);
}

function normalizeMigrationsList(migrations = []) {
  if (!Array.isArray(migrations)) return [];
  const seenVersions = new Set();
  const normalized = [];

  for (const item of migrations) {
    if (!item || typeof item !== 'object') continue;
    const version = Number(item.version);
    if (!Number.isSafeInteger(version) || version <= 0) {
      throw new Error(`Invalid plugin migration version: ${item.version}`);
    }
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate plugin migration version: ${version}`);
    }
    seenVersions.add(version);
    const name = String(item.name || `v${version}`).trim().slice(0, 128);
    const up = item.up ?? item.sql;
    if (typeof up !== 'function' && typeof up !== 'string' && !Array.isArray(up)) {
      throw new Error(`Migration v${version} ("${name}") must define an 'up' function or SQL string(s)`);
    }
    normalized.push({ version, name, up });
  }

  normalized.sort((a, b) => a.version - b.version);
  return normalized;
}

function executeMigrationStep(sqlite, dbWrapper, migration) {
  const { up } = migration;
  if (typeof up === 'function') {
    up(sqlite, dbWrapper);
    return;
  }
  if (typeof up === 'string') {
    if (up.trim()) sqlite.exec(up);
    return;
  }
  if (Array.isArray(up)) {
    for (const stmt of up) {
      if (typeof stmt === 'string' && stmt.trim()) {
        sqlite.exec(stmt);
      }
    }
  }
}

export function createMigrationLedger(db) {
  const sqlite = resolveSqlite(db);
  ensureMigrationLedgerSchema(db);

  const selectByPluginStmt = sqlite.prepare(
    `SELECT plugin_id, version, name, applied_at
     FROM plugin_migrations
     WHERE plugin_id = ?
     ORDER BY version ASC`
  );

  const selectAllStmt = sqlite.prepare(
    `SELECT plugin_id, version, name, applied_at
     FROM plugin_migrations
     ORDER BY plugin_id ASC, version ASC`
  );

  const insertStmt = sqlite.prepare(
    `INSERT INTO plugin_migrations (plugin_id, version, name, applied_at)
     VALUES (?, ?, ?, ?)`
  );

  function mapRow(row) {
    return {
      pluginId: row.plugin_id,
      version: Number(row.version),
      name: row.name || '',
      appliedAt: row.applied_at,
    };
  }

  /**
   * List applied migrations, optionally filtered by pluginId.
   */
  function listApplied(pluginId = '') {
    const cleanId = String(pluginId ?? '').trim();
    const rows = cleanId ? selectByPluginStmt.all(cleanId) : selectAllStmt.all();
    return rows.map(mapRow);
  }

  /**
   * Run pending migrations for `pluginId` idempotently, each version in its own transaction.
   */
  function runPluginMigrations(pluginId, migrations = []) {
    const cleanId = String(pluginId ?? '').trim();
    if (!cleanId) {
      throw new Error('runPluginMigrations requires a non-empty pluginId');
    }

    const ordered = normalizeMigrationsList(migrations);
    const existing = listApplied(cleanId);
    const appliedSet = new Set(existing.map((m) => m.version));

    const newlyApplied = [];
    const skipped = [];

    for (const mig of ordered) {
      if (appliedSet.has(mig.version)) {
        skipped.push(mig.version);
        continue;
      }

      const spName = `pmig_${mig.version}_${Date.now()}`;
      let useSavepoint = false;
      try {
        sqlite.exec('BEGIN IMMEDIATE');
      } catch {
        // Already inside an active transaction — fall back to a savepoint
        useSavepoint = true;
        sqlite.exec(`SAVEPOINT ${spName}`);
      }

      try {
        executeMigrationStep(sqlite, db, mig);
        const ts = nowIso();
        insertStmt.run(cleanId, mig.version, mig.name, ts);
        if (useSavepoint) {
          sqlite.exec(`RELEASE SAVEPOINT ${spName}`);
        } else {
          sqlite.exec('COMMIT');
        }
        appliedSet.add(mig.version);
        newlyApplied.push({
          pluginId: cleanId,
          version: mig.version,
          name: mig.name,
          appliedAt: ts,
        });
      } catch (err) {
        try {
          if (useSavepoint) {
            sqlite.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
            sqlite.exec(`RELEASE SAVEPOINT ${spName}`);
          } else {
            sqlite.exec('ROLLBACK');
          }
        } catch {
          // ignore rollback secondary error
        }
        const wrapped = new Error(
          `Plugin "${cleanId}" migration v${mig.version} (${mig.name}) failed: ${err?.message || err}`
        );
        wrapped.cause = err;
        throw wrapped;
      }
    }

    const currentVersion = appliedSet.size > 0 ? Math.max(...appliedSet) : 0;
    return {
      pluginId: cleanId,
      applied: newlyApplied,
      skipped,
      currentVersion,
    };
  }

  return {
    runPluginMigrations,
    listApplied,
  };
}
