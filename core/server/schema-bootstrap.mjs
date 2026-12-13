/**
 * Kuro Hub Core Microkernel — Core Schema Baseline & Inventory
 *
 * Idempotently records version-1 baseline schema ownership in `plugin_migrations`
 * for built-in core domains without dropping or altering existing live tables,
 * and reports registered vs unmanaged tables across `sqlite_master`.
 *
 * Zero external dependencies (reuses `./migration-ledger.mjs`).
 */

import { createMigrationLedger } from './migration-ledger.mjs';

export const CORE_SCHEMA_DOMAINS = Object.freeze([
  Object.freeze({
    id: 'core-base',
    name: 'baseline_core_base_v1',
    tables: Object.freeze([
      'users',
      'sessions',
      'vps_nodes',
      'subscriptions',
      'subscription_devices',
      'traffic_samples',
      'audit_logs',
      'settings',
      'security_events',
      'security_event_clear_marks',
      'rule_groups',
      'rule_templates',
      'pve_hosts',
      'gateway_routes',
      'mesh_routing_rules',
      'personal_notes',
      'personal_ledger_categories',
      'personal_ledger_groups',
      'personal_ledger_group_payments',
      'personal_ledger_entries',
      'personal_attachments',
      'personal_security',
      'plugin_migrations',
      'plugin_states',
      'plugin_ui_overrides',
      'home_layout_config',
      'custom_plugins',
      'plugin_core_secrets',
    ]),
  }),
  Object.freeze({
    id: 'agent-chat',
    name: 'baseline_agent_chat_v1',
    tables: Object.freeze([
      'agent_chat_config',
      'agent_chat_role_prefs',
      'agent_chat_rooms',
      'agent_chat_messages',
      'agent_chat_artifacts',
      'agent_chat_role_contexts',
      'agent_chat_todos',
      'agent_chat_storage_targets',
      'agent_chat_skills',
    ]),
  }),
  Object.freeze({
    id: 'schedules',
    name: 'baseline_schedules_v1',
    tables: Object.freeze([
      'agent_chat_schedules',
      'agent_chat_schedule_runs',
    ]),
  }),
  Object.freeze({
    id: 'mcp',
    name: 'baseline_mcp_v1',
    tables: Object.freeze([
      'agent_mcp_tokens',
      'agent_mcp_call_logs',
      'plugin_mcp_tools_cache',
    ]),
  }),
  Object.freeze({
    id: 'proactive-assistant',
    name: 'baseline_proactive_assistant_v1',
    tables: Object.freeze([
      'assistant_notification_state',
      'inbox_item_threads',
      'inbox_item_state',
      'assistant_concerns',
      'assistant_memories',
      'assistant_role_memory_profiles',
      'assistant_open_loops',
      'assistant_events',
      'assistant_ignored_emails',
      'assistant_briefings',
      'assistant_proposals',
    ]),
  }),
  Object.freeze({
    id: 'vault',
    name: 'baseline_vault_v1',
    tables: Object.freeze([
      'vault_secrets',
      'vault_audit_logs',
      'vault_secret_requests',
    ]),
  }),
  Object.freeze({
    id: 'model-gateway',
    name: 'baseline_model_gateway_v1',
    tables: Object.freeze([
      'model_providers',
      'model_catalog',
      'model_slots',
    ]),
  }),
  Object.freeze({
    id: 'portal',
    name: 'baseline_portal_v1',
    tables: Object.freeze([
      'portal_config',
    ]),
  }),
  Object.freeze({
    id: 'iconhub',
    name: 'baseline_iconhub_v1',
    tables: Object.freeze([
      'iconhub_icons',
    ]),
  }),
  Object.freeze({
    id: 'usage',
    name: 'baseline_usage_v1',
    tables: Object.freeze([
      'subscription_usage_periods',
      'subscription_usage_sources',
    ]),
  }),
]);

const CORE_DOMAIN_MAP = new Map(CORE_SCHEMA_DOMAINS.map((d) => [d.id, d]));

/** @type {WeakMap<object, Map<string, string[]>>} */
const customDomainTablesByDb = new WeakMap();

function resolveSqlite(db) {
  const sqlite = db?.db ?? db;
  if (!sqlite || typeof sqlite.exec !== 'function' || typeof sqlite.prepare !== 'function') {
    throw new Error('schema-bootstrap requires a valid SQLite DatabaseSync or HubDatabase instance');
  }
  return sqlite;
}

function getCustomDomainMap(sqlite) {
  let map = customDomainTablesByDb.get(sqlite);
  if (!map) {
    map = new Map();
    customDomainTablesByDb.set(sqlite, map);
  }
  return map;
}

function normalizeDomainSpecs(domains = []) {
  if (!Array.isArray(domains) || domains.length === 0) {
    return CORE_SCHEMA_DOMAINS.map((d) => ({
      id: d.id,
      name: d.name,
      tables: [...d.tables],
    }));
  }

  const seen = new Set();
  const specs = [];

  for (const item of domains) {
    if (typeof item === 'string') {
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const known = CORE_DOMAIN_MAP.get(id);
      specs.push({
        id,
        name: known ? known.name : `baseline_${id.replace(/[^a-z0-9_]+/gi, '_')}_v1`,
        tables: known ? [...known.tables] : [],
      });
      continue;
    }

    if (item && typeof item === 'object') {
      const id = String(item.id ?? item.pluginId ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const known = CORE_DOMAIN_MAP.get(id);
      const tables = Array.isArray(item.tables)
        ? [...new Set(item.tables.map((t) => String(t || '').trim()).filter(Boolean))]
        : known
          ? [...known.tables]
          : [];
      const name = String(
        item.name || (known ? known.name : `baseline_${id.replace(/[^a-z0-9_]+/gi, '_')}_v1`)
      )
        .trim()
        .slice(0, 128);
      specs.push({ id, name, tables });
    }
  }

  return specs;
}

/**
 * Idempotently record baseline schema ownership (version 1) in `plugin_migrations`
 * for the specified core domains (or all 10 built-in core domains if `domains` is empty).
 * Never drops or alters existing tables.
 */
export function registerCoreSchemaBaseline(db, domains = []) {
  const sqlite = resolveSqlite(db);
  const ledger = createMigrationLedger(db);
  const specs = normalizeDomainSpecs(domains);
  const customMap = getCustomDomainMap(sqlite);

  const registeredDomains = [];
  const newlyApplied = [];
  const alreadyApplied = [];
  const details = [];

  for (const spec of specs) {
    if (spec.tables.length > 0) {
      const existingCustom = customMap.get(spec.id) || [];
      customMap.set(spec.id, [...new Set([...existingCustom, ...spec.tables])]);
    }

    const res = ledger.runPluginMigrations(spec.id, [
      {
        version: 1,
        name: spec.name,
        up: () => {
          // Non-destructive baseline ownership stamp — intentionally performs no DDL
        },
      },
    ]);

    registeredDomains.push(spec.id);
    if (res.applied.length > 0) {
      newlyApplied.push(spec.id);
    } else {
      alreadyApplied.push(spec.id);
    }
    details.push({
      domain: spec.id,
      version: res.currentVersion,
      applied: res.applied.length > 0,
      skipped: res.skipped.length > 0,
      tables: [...spec.tables],
    });
  }

  return {
    registeredDomains,
    newlyApplied,
    alreadyApplied,
    totalDomains: specs.length,
    details,
  };
}

/**
 * Inspect `sqlite_master` and `plugin_migrations` to classify live tables into
 * registered (owned by a recorded migration domain) vs unmanaged tables.
 * Pure read-only query (never mutates schema).
 */
export function getSchemaInventory(db) {
  const sqlite = resolveSqlite(db);
  const customMap = customDomainTablesByDb.get(sqlite) || new Map();

  const tableRows = sqlite
    .prepare(
      `SELECT name
       FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name ASC`
    )
    .all();

  const tables = tableRows.map((row) => String(row.name));
  const liveTableSet = new Set(tables);

  let migrations = [];
  if (liveTableSet.has('plugin_migrations')) {
    const migRows = sqlite
      .prepare(
        `SELECT plugin_id, version, name, applied_at
         FROM plugin_migrations
         ORDER BY plugin_id ASC, version ASC`
      )
      .all();
    migrations = migRows.map((row) => ({
      pluginId: String(row.plugin_id),
      version: Number(row.version),
      name: String(row.name || ''),
      appliedAt: String(row.applied_at || ''),
    }));
  }

  const registeredDomainVersions = new Map();
  for (const mig of migrations) {
    const prev = registeredDomainVersions.get(mig.pluginId);
    if (!prev || mig.version > prev.version) {
      registeredDomainVersions.set(mig.pluginId, {
        version: mig.version,
        appliedAt: mig.appliedAt,
      });
    }
  }

  const registeredDomains = [...registeredDomainVersions.keys()].sort();
  const tableOwners = {};
  const domainSummary = {};

  for (const domainId of registeredDomains) {
    const known = CORE_DOMAIN_MAP.get(domainId);
    const customTables = customMap.get(domainId) || [];
    const expectedTables = [...new Set([...(known ? known.tables : []), ...customTables])];
    const presentTables = [];
    const missingTables = [];

    for (const tbl of expectedTables) {
      if (liveTableSet.has(tbl)) {
        presentTables.push(tbl);
        if (!tableOwners[tbl]) {
          tableOwners[tbl] = domainId;
        }
      } else {
        missingTables.push(tbl);
      }
    }

    const meta = registeredDomainVersions.get(domainId);
    domainSummary[domainId] = {
      version: meta.version,
      appliedAt: meta.appliedAt,
      expectedTables,
      presentTables,
      missingTables,
    };
  }

  const registeredTables = [];
  const unmanagedTables = [];
  for (const tbl of tables) {
    if (tableOwners[tbl]) {
      registeredTables.push(tbl);
    } else {
      unmanagedTables.push(tbl);
    }
  }

  return {
    totalTables: tables.length,
    tables,
    registeredTables,
    unmanagedTables,
    tableOwners,
    registeredDomains,
    migrations,
    domainSummary,
  };
}
