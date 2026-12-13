import { redactSecrets } from './secret-redaction.mjs';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SAFE_META_KEYS = new Set([
  'tokenid',
  'token_id',
  'tokenname',
  'token_name',
  'tokenprefix',
  'token_prefix',
  'secretkey',
  'secret_key',
  'keyname',
  'key_name',
  'pinned',
  'inputtokens',
  'outputtokens',
  'totaltokens',
  'scoperequired',
  'scope_required',
]);

const SENSITIVE_META_KEY_RE =
  /(?:password|passwd|pwd|secret|apikey|api_key|credential|ciphertext|auth_tag|private_key|cookie|authorization|bearer|token|rawtoken|raw_token|value|plaintext|^pin$|_pin$)/i;

const TASK_AUDIT_MODULES = Object.freeze(['backup', 'cli', 'skills', 'schedules', 'system']);

const TASK_MODULE_LABELS = Object.freeze({
  schedule: '定时任务',
  cli_updater: 'CLI 升级',
  proactive: '主动管家',
  backup: '备份快照',
  system: '系统运维',
});

const TOOL_SOURCE_LABELS = Object.freeze({
  mcp: 'MCP 工具',
  vault: '密钥库',
});

const CLI_ACTION_LABELS = Object.freeze({
  check: '版本检查',
  upgrade: '版本升级',
  rollback: '版本回滚',
});

const VAULT_ACTION_LABELS = Object.freeze({
  create: '新建密钥',
  update: '更新密钥',
  delete: '删除密钥',
  reveal: '查看明文',
  issue_lease: '签发租约',
  broker_http: '代理注入请求',
  request_secret: '发起密钥采集',
  fulfill_request: '完成密钥采集',
  cancel_request: '取消密钥采集',
  migrate_note: '迁移随手记密钥',
  denied: '拒绝访问',
});

const OPS_AUDIT_ACTION_LABELS = Object.freeze({
  create_snapshot: '创建备份快照',
  delete_snapshot: '删除备份快照',
  restore: '恢复备份快照',
  export_backup: '导出配置快照',
  update_schedule: '更新备份计划',
  demo_seed: '初始化演示数据',
  sync_skills: '同步技能库',
  skill_sync: '同步技能库',
  upgrade: '执行升级任务',
  check: '执行检查任务',
});

const PROACTIVE_SOURCE_LABELS = Object.freeze({
  chat: '会话对话',
  notes: '随手记',
  ledger: '往来账',
  gmail: '邮箱',
  infra: '基础设施',
});

export function parseHoursParam(raw, defaultHours = 24) {
  if (raw === null || raw === undefined || raw === '') return defaultHours;
  const s = String(raw).trim().toLowerCase();
  if (s === 'all' || s === '0') return 0;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return defaultHours;
  return n;
}

function getSqlite(db) {
  const handle = db?.db && typeof db.db.prepare === 'function' ? db.db : null;
  return handle;
}

function tableExists(db, tableName) {
  const sqlite = getSqlite(db);
  if (!sqlite) return false;
  try {
    return Boolean(
      sqlite
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tableName)
    );
  } catch {
    return false;
  }
}

function getTableColumns(db, tableName) {
  const sqlite = getSqlite(db);
  if (!sqlite) return new Set();
  try {
    const rows = sqlite.prepare(`PRAGMA table_info(${tableName})`).all();
    return new Set(Array.isArray(rows) ? rows.map((r) => String(r.name || '')) : []);
  } catch {
    return new Set();
  }
}

function toTimestampMs(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return 0;
    // Handle epoch seconds vs milliseconds
    return val < 1e11 ? Math.round(val * 1000) : Math.round(val);
  }
  const str = String(val).trim();
  if (!str) return 0;
  if (/^\d+$/.test(str)) {
    const n = Number(str);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function toIsoTimestamp(val) {
  const ms = toTimestampMs(val);
  return ms > 0 ? new Date(ms).toISOString() : '';
}

function parseJsonSafe(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export function sanitizeLogText(input, maxLen = 4000) {
  if (input === null || input === undefined) return '';
  let text = redactSecrets(String(input)).trim();
  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen)}…`;
  }
  return text;
}

function isSensitiveMetaKey(key) {
  const clean = String(key || '').trim().toLowerCase();
  if (!clean) return false;
  if (SAFE_META_KEYS.has(clean) || clean.endsWith('tokens')) return false;
  return SENSITIVE_META_KEY_RE.test(clean);
}

export function sanitizeLogMeta(value, depth = 0) {
  if (depth > 5) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return sanitizeLogText(value, 1200);
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => sanitizeLogMeta(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    if (isSensitiveMetaKey(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeLogMeta(v, depth + 1);
    }
  }
  return out;
}

function buildEntry({
  id,
  timestamp,
  tab,
  module,
  moduleLabel,
  source,
  level = 'info',
  status = 'ok',
  title = '',
  summary = '',
  target = '',
  actor = '',
  durationMs = 0,
  detail = '',
  meta = {},
}) {
  const safeTs = toIsoTimestamp(timestamp) || new Date(0).toISOString();
  const safeDuration = Number.isFinite(Number(durationMs))
    ? Math.max(0, Math.round(Number(durationMs)))
    : 0;
  return {
    id: String(id || ''),
    timestamp: safeTs,
    tab: String(tab || 'tasks'),
    module: String(module || 'system'),
    moduleLabel: String(moduleLabel || module || '系统'),
    source: String(source || module || 'system'),
    level: ['info', 'warn', 'error'].includes(level) ? level : 'info',
    status: String(status || 'ok'),
    title: sanitizeLogText(title, 260),
    summary: sanitizeLogText(summary, 500),
    target: sanitizeLogText(target, 260),
    actor: sanitizeLogText(actor, 120),
    durationMs: safeDuration,
    detail: sanitizeLogText(detail, 6000),
    meta: sanitizeLogMeta(meta && typeof meta === 'object' ? meta : {}),
  };
}

function matchesSearch(entry, queryLower) {
  if (!queryLower) return true;
  const fields = [
    entry.id,
    entry.title,
    entry.summary,
    entry.target,
    entry.actor,
    entry.module,
    entry.moduleLabel,
    entry.source,
    entry.status,
    entry.detail,
  ];
  return fields.some((f) => String(f || '').toLowerCase().includes(queryLower));
}

function sortNewestFirst(items) {
  return items.sort((a, b) => {
    const ta = toTimestampMs(a.timestamp);
    const tb = toTimestampMs(b.timestamp);
    if (tb !== ta) return tb - ta;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

function paginateItems(items, page = 1, limit = 50) {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(Number(limit) || 50)));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(Number(page) || 1)));
  const start = (safePage - 1) * safeLimit;
  return {
    page: safePage,
    limit: safeLimit,
    total,
    items: items.slice(start, start + safeLimit),
  };
}

// =============================================================================
// Task Sources Collectors
// =============================================================================

function collectScheduleRuns(db, cutoffMs) {
  if (!tableExists(db, 'agent_chat_schedule_runs')) return [];
  const sqlite = getSqlite(db);
  const hasSchedules = tableExists(db, 'agent_chat_schedules');
  const runCols = getTableColumns(db, 'agent_chat_schedule_runs');
  if (!runCols.has('id') || !runCols.has('started_at')) return [];

  try {
    const hasFilter = cutoffMs > 0;
    const sql = hasSchedules
      ? `SELECT r.*, s.name AS sched_name, s.role_id AS sched_role_id,
                s.target_type AS sched_target_type, s.schedule_type AS sched_type
         FROM agent_chat_schedule_runs r
         LEFT JOIN agent_chat_schedules s ON r.schedule_id = s.id
         ${hasFilter ? 'WHERE r.started_at >= ?' : ''}
         ORDER BY r.started_at DESC
         LIMIT 500`
      : `SELECT r.*
         FROM agent_chat_schedule_runs r
         ${hasFilter ? 'WHERE r.started_at >= ?' : ''}
         ORDER BY r.started_at DESC
         LIMIT 500`;

    const rows = hasFilter ? sqlite.prepare(sql).all(cutoffMs) : sqlite.prepare(sql).all();
    return rows.map((r) => {
      const rawStatus = String(r.status || 'completed').trim().toLowerCase();
      let status = 'ok';
      let level = 'info';
      if (['failed', 'error', 'timeout', 'cancelled'].includes(rawStatus)) {
        status = 'error';
        level = 'error';
      } else if (['running', 'pending', 'queued', 'in_progress'].includes(rawStatus)) {
        status = 'running';
        level = 'info';
      }

      const startedMs = toTimestampMs(r.started_at);
      const finishedMs = toTimestampMs(r.finished_at);
      const durationMs = finishedMs > 0 && startedMs > 0 && finishedMs >= startedMs ? finishedMs - startedMs : 0;

      const title = String(r.title || r.sched_name || r.schedule_id || '定时任务').trim();
      const roleId = String(r.sched_role_id || '').trim();
      const targetType = String(r.sched_target_type || '').trim();
      const roomId = String(r.room_id || '').trim();
      const model = String(r.model || '').trim();
      const summaryText = String(r.summary || '').trim();
      const errorText = String(r.error || '').trim();

      const targetParts = [];
      if (targetType) targetParts.push(targetType);
      if (roomId) targetParts.push(roomId);
      if (!targetParts.length && r.schedule_id) targetParts.push(String(r.schedule_id));

      const actor = roleId ? `role:${roleId}` : model || 'scheduler';
      const summary =
        errorText ||
        summaryText ||
        (status === 'running' ? '任务正在执行中…' : '定时任务执行完成');

      const detailLines = [
        errorText ? `错误: ${errorText}` : '',
        summaryText ? `输出摘要:\n${summaryText}` : '',
        model ? `模型: ${model}` : '',
        r.dsh_task_id ? `DSH 任务: ${r.dsh_task_id}` : '',
      ].filter(Boolean);

      return buildEntry({
        id: `schedrun:${r.id}`,
        timestamp: startedMs || Date.now(),
        tab: 'tasks',
        module: 'schedule',
        moduleLabel: TASK_MODULE_LABELS.schedule,
        source: 'schedule_runs',
        level,
        status,
        title,
        summary,
        target: targetParts.join(' · ') || title,
        actor,
        durationMs,
        detail: detailLines.join('\n\n') || summary,
        meta: {
          runId: r.id,
          scheduleId: r.schedule_id || '',
          scheduleName: r.sched_name || '',
          scheduleType: r.sched_type || '',
          targetType,
          roleId,
          roomId,
          messageId: r.message_id || '',
          dshTaskId: r.dsh_task_id || '',
          model,
          rawStatus,
          startedAt: toIsoTimestamp(startedMs),
          finishedAt: finishedMs > 0 ? toIsoTimestamp(finishedMs) : '',
          error: errorText,
        },
      });
    });
  } catch {
    return [];
  }
}

function collectCliUpdaterHistory(db, cutoffMs) {
  if (!tableExists(db, 'settings')) return [];
  const sqlite = getSqlite(db);
  try {
    const row = sqlite
      .prepare("SELECT value_json FROM settings WHERE key = 'cli_updater_history'")
      .get();
    if (!row?.value_json) return [];
    const list = parseJsonSafe(row.value_json, []);
    if (!Array.isArray(list)) return [];

    const out = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== 'object') continue;
      const tsMs = toTimestampMs(item.at || item.createdAt || item.timestamp);
      if (cutoffMs > 0 && tsMs > 0 && tsMs < cutoffMs) continue;

      const rawStatus = String(item.status || 'ok').trim().toLowerCase();
      let status = 'ok';
      let level = 'info';
      if (['failed', 'error'].includes(rawStatus)) {
        status = 'error';
        level = 'error';
      } else if (['running', 'pending'].includes(rawStatus)) {
        status = 'running';
        level = 'info';
      } else if (rawStatus === 'skipped_busy' || item.skippedBusy) {
        status = 'ok';
        level = 'warn';
      }

      const action = String(item.action || 'upgrade').trim().toLowerCase();
      const actionLabel = CLI_ACTION_LABELS[action] || action;
      const cliId = String(item.cliId || 'all').trim();
      const trigger = String(item.trigger || 'manual').trim();
      const prevVer = String(item.previousVersion || '').trim();
      const newVer = String(item.newVersion || '').trim();
      const reason = String(item.reason || '').trim();
      const errorText = String(item.error || '').trim();
      const backupName = String(item.backupName || '').trim();

      const versionSpan =
        prevVer && newVer && prevVer !== newVer
          ? `${prevVer} → ${newVer}`
          : newVer || prevVer || '';
      const target = versionSpan ? `${cliId} (${versionSpan})` : cliId;
      const actor =
        trigger === 'scheduled'
          ? '定时策略'
          : trigger === 'manual'
            ? '手动触发'
            : trigger || 'system';

      const summary =
        errorText ||
        reason ||
        (item.skippedBusy
          ? `${cliId} 忙碌已跳过`
          : item.rolledBack
            ? `升级异常已自动回滚`
            : versionSpan || `${actionLabel}完成`);

      const detailLines = [
        `动作: ${actionLabel} (${action})`,
        `CLI 目标: ${cliId}`,
        versionSpan ? `版本变更: ${versionSpan}` : '',
        backupName ? `备份文件: ${backupName}` : '',
        item.skippedBusy ? '忙碌跳过: 是' : '',
        item.rolledBack ? '已回滚: 是' : '',
        reason ? `说明: ${reason}` : '',
        errorText ? `错误: ${errorText}` : '',
      ].filter(Boolean);

      const entryId = item.id ? `cliupd:${item.id}` : `cliupd:${tsMs || i}:${cliId}:${action}`;
      out.push(
        buildEntry({
          id: entryId,
          timestamp: tsMs || Date.now(),
          tab: 'tasks',
          module: 'cli_updater',
          moduleLabel: TASK_MODULE_LABELS.cli_updater,
          source: 'cli_updater_history',
          level,
          status,
          title: `${cliId} ${actionLabel}`,
          summary,
          target,
          actor,
          durationMs: Number(item.durationMs || item.meta?.durationMs || 0),
          detail: detailLines.join('\n'),
          meta: {
            rawId: item.id || '',
            action,
            cliId,
            trigger,
            rawStatus,
            previousVersion: prevVer,
            newVersion: newVer,
            backupName,
            skippedBusy: Boolean(item.skippedBusy),
            rolledBack: Boolean(item.rolledBack),
            reason,
            error: errorText,
            ...(item.meta && typeof item.meta === 'object' ? item.meta : {}),
          },
        })
      );
    }
    return out;
  } catch {
    return [];
  }
}

function collectProactiveEvents(db, cutoffMs) {
  if (!tableExists(db, 'assistant_events')) return [];
  const sqlite = getSqlite(db);
  const cols = getTableColumns(db, 'assistant_events');
  if (!cols.has('id') || !cols.has('created_at')) return [];

  try {
    const hasFilter = cutoffMs > 0;
    const cutoffIso = hasFilter ? new Date(cutoffMs).toISOString() : '';
    const sql = hasFilter
      ? 'SELECT * FROM assistant_events WHERE created_at >= ? ORDER BY created_at DESC LIMIT 400'
      : 'SELECT * FROM assistant_events ORDER BY created_at DESC LIMIT 400';
    const rows = hasFilter ? sqlite.prepare(sql).all(cutoffIso) : sqlite.prepare(sql).all();

    return rows.map((r) => {
      const metaObj = parseJsonSafe(r.meta_json, {});
      const matchedConcerns = parseJsonSafe(r.matched_concern_ids_json, []);
      const rawStatus = String(r.status || 'processed').trim().toLowerCase();
      const metaLevel = String(metaObj?.level || '').trim().toLowerCase();
      const metaSeverity = String(metaObj?.severity || '').trim().toLowerCase();
      const score = Number(r.score || 0);

      let status = 'ok';
      let level = 'info';
      if (['failed', 'error'].includes(rawStatus) || metaLevel === 'error') {
        status = 'error';
        level = 'error';
      } else if (['pending', 'processing', 'running'].includes(rawStatus)) {
        status = 'running';
        level = 'info';
      } else if (metaLevel === 'warn' || metaSeverity === 'high' || metaSeverity === 'medium' || score >= 75) {
        level = 'warn';
      }

      const createdMs = toTimestampMs(r.created_at);
      const processedMs = toTimestampMs(r.processed_at);
      const durationMs =
        processedMs > 0 && createdMs > 0 && processedMs >= createdMs ? processedMs - createdMs : 0;

      const evtSource = String(r.source || 'proactive').trim();
      const evtSourceLabel = PROACTIVE_SOURCE_LABELS[evtSource] || evtSource;
      const reason = String(r.reason || '').trim();
      const summaryText = String(r.summary || '').trim();
      const entityId = String(r.entity_id || '').trim();
      const modelUsed = String(r.model_used || '').trim();

      const title = reason || `主动感知 · ${evtSourceLabel}`;
      const summary = summaryText || reason || '主动管家已处理事件';
      const detailParts = [
        summaryText,
        reason && reason !== summaryText ? `判定原因: ${reason}` : '',
        metaObj?.error ? `错误: ${metaObj.error}` : '',
      ].filter(Boolean);

      return buildEntry({
        id: `aevt:${r.id}`,
        timestamp: createdMs || Date.now(),
        tab: 'tasks',
        module: 'proactive',
        moduleLabel: TASK_MODULE_LABELS.proactive,
        source: 'assistant_events',
        level,
        status,
        title,
        summary,
        target: entityId || evtSourceLabel,
        actor: modelUsed || `source:${evtSource}`,
        durationMs,
        detail: detailParts.join('\n\n') || summary,
        meta: {
          eventId: r.id,
          eventSource: evtSource,
          entityId,
          dedupeKey: r.dedupe_key || '',
          score,
          rawStatus,
          reason,
          modelUsed,
          matchedConcernIds: Array.isArray(matchedConcerns) ? matchedConcerns : [],
          processedAt: r.processed_at || '',
          ...(metaObj && typeof metaObj === 'object' ? metaObj : {}),
        },
      });
    });
  } catch {
    return [];
  }
}

function mapAuditModuleToTaskModule(rawMod) {
  const m = String(rawMod || '').trim().toLowerCase();
  if (m === 'backup') return 'backup';
  if (m === 'cli') return 'cli_updater';
  if (m === 'schedules') return 'schedule';
  return 'system'; // skills, system
}

function collectOpsAuditTasks(db, cutoffMs) {
  if (!tableExists(db, 'audit_logs')) return [];
  const sqlite = getSqlite(db);
  const cols = getTableColumns(db, 'audit_logs');
  if (!cols.has('id') || !cols.has('created_at') || !cols.has('module')) return [];

  try {
    const placeholders = TASK_AUDIT_MODULES.map(() => '?').join(', ');
    const hasFilter = cutoffMs > 0;
    const cutoffIso = hasFilter ? new Date(cutoffMs).toISOString() : '';
    const sql = hasFilter
      ? `SELECT * FROM audit_logs WHERE lower(module) IN (${placeholders}) AND created_at >= ? ORDER BY created_at DESC, id DESC LIMIT 400`
      : `SELECT * FROM audit_logs WHERE lower(module) IN (${placeholders}) ORDER BY created_at DESC, id DESC LIMIT 400`;
    const rows = hasFilter
      ? sqlite.prepare(sql).all(...TASK_AUDIT_MODULES, cutoffIso)
      : sqlite.prepare(sql).all(...TASK_AUDIT_MODULES);

    return rows.map((r) => {
      const rawMod = String(r.module || 'system').trim().toLowerCase();
      const taskMod = mapAuditModuleToTaskModule(rawMod);
      const rawStatus = String(r.status || 'ok').trim().toLowerCase();
      const isErr = rawStatus === 'error' || rawStatus === 'failed';
      const actionKey = String(r.action || '').trim();
      const actionLabel = OPS_AUDIT_ACTION_LABELS[actionKey] || actionKey || '运维任务';
      const detailText = String(r.detail || '').trim();

      return buildEntry({
        id: `audit:${r.id}`,
        timestamp: r.created_at,
        tab: 'tasks',
        module: taskMod,
        moduleLabel: TASK_MODULE_LABELS[taskMod] || '系统运维',
        source: 'audit_logs',
        level: isErr ? 'error' : 'info',
        status: isErr ? 'error' : 'ok',
        title: `${TASK_MODULE_LABELS[taskMod] || rawMod} · ${actionLabel}`,
        summary: detailText || `${actionLabel} (${r.target || rawMod})`,
        target: String(r.target || rawMod),
        actor: String(r.actor || 'system'),
        durationMs: 0,
        detail: detailText || `${actionLabel} · target=${r.target || '—'}`,
        meta: {
          auditId: r.id,
          auditModule: rawMod,
          action: actionKey,
          rawStatus,
          target: r.target || '',
        },
      });
    });
  } catch {
    return [];
  }
}

// =============================================================================
// Tool & Vault Collectors
// =============================================================================

function collectMcpCallLogs(db, cutoffMs) {
  if (!tableExists(db, 'agent_mcp_call_logs')) return [];
  const sqlite = getSqlite(db);
  const cols = getTableColumns(db, 'agent_mcp_call_logs');
  if (!cols.has('id') || !cols.has('tool_name') || !cols.has('created_at')) return [];

  try {
    const hasFilter = cutoffMs > 0;
    const cutoffIso = hasFilter ? new Date(cutoffMs).toISOString() : '';
    const sql = hasFilter
      ? 'SELECT * FROM agent_mcp_call_logs WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 500'
      : 'SELECT * FROM agent_mcp_call_logs ORDER BY created_at DESC, rowid DESC LIMIT 500';
    const rows = hasFilter ? sqlite.prepare(sql).all(cutoffIso) : sqlite.prepare(sql).all();

    return rows.map((r) => {
      const rawStatus = String(r.status || 'ok').trim().toLowerCase();
      let status = 'ok';
      let level = 'info';
      if (rawStatus === 'denied' || rawStatus === 'forbidden') {
        status = 'denied';
        level = 'warn';
      } else if (rawStatus === 'error' || rawStatus === 'failed') {
        status = 'error';
        level = 'error';
      }

      const toolName = String(r.tool_name || 'unknown_tool').trim();
      const scopeRequired = String(r.scope_required || 'read').trim();
      const tokenName = String(r.token_name || '').trim();
      const tokenId = String(r.token_id || '').trim();
      const rawArgs = String(r.args_summary || '').trim();
      const parsedArgs = parseJsonSafe(rawArgs, null);
      const safeArgsText = parsedArgs
        ? JSON.stringify(sanitizeLogMeta(parsedArgs))
        : sanitizeLogText(rawArgs, 1000);
      const errorText = sanitizeLogText(r.error || '', 1000);

      const summary =
        errorText ||
        (safeArgsText && safeArgsText !== '{}'
          ? `参数: ${safeArgsText}`
          : `权限域: ${scopeRequired}`);

      const detailLines = [
        `工具名称: ${toolName}`,
        `所需权限域: ${scopeRequired}`,
        `调用身份: ${tokenName || tokenId || 'mcp'}`,
        safeArgsText ? `调用参数:\n${safeArgsText}` : '',
        errorText ? `错误信息:\n${errorText}` : '',
      ].filter(Boolean);

      return buildEntry({
        id: `mcp:${r.id}`,
        timestamp: r.created_at,
        tab: 'tools',
        module: 'mcp',
        moduleLabel: TOOL_SOURCE_LABELS.mcp,
        source: 'mcp',
        level,
        status,
        title: `MCP · ${toolName}`,
        summary,
        target: toolName,
        actor: tokenName || tokenId || 'mcp',
        durationMs: Number(r.duration_ms || 0),
        detail: detailLines.join('\n\n'),
        meta: {
          callId: r.id,
          tokenId,
          tokenName,
          toolName,
          scopeRequired,
          rawStatus,
          args: parsedArgs ? sanitizeLogMeta(parsedArgs) : safeArgsText,
          error: errorText,
        },
      });
    });
  } catch {
    return [];
  }
}

function collectVaultAuditLogs(db, cutoffMs) {
  if (!tableExists(db, 'vault_audit_logs')) return [];
  const sqlite = getSqlite(db);
  const cols = getTableColumns(db, 'vault_audit_logs');
  if (!cols.has('id') || !cols.has('secret_key') || !cols.has('created_at')) return [];

  try {
    const hasFilter = cutoffMs > 0;
    const cutoffIso = hasFilter ? new Date(cutoffMs).toISOString() : '';
    const sql = hasFilter
      ? 'SELECT * FROM vault_audit_logs WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 500'
      : 'SELECT * FROM vault_audit_logs ORDER BY created_at DESC, rowid DESC LIMIT 500';
    const rows = hasFilter ? sqlite.prepare(sql).all(cutoffIso) : sqlite.prepare(sql).all();

    return rows.map((r) => {
      const action = String(r.action || 'access').trim().toLowerCase();
      const actionLabel = VAULT_ACTION_LABELS[action] || action;
      const riskLevel = String(r.risk_level || 'low').trim().toLowerCase();
      const secretKey = String(r.secret_key || '').trim();
      const actorRole = String(r.actor_role || 'user').trim();
      const roomId = String(r.room_id || '').trim();
      const note = sanitizeLogText(r.note || '', 1000);

      let status = 'ok';
      let level = riskLevel === 'critical' || riskLevel === 'high' ? 'warn' : 'info';
      if (action.includes('deny') || action.includes('denied') || action.includes('reject') || action === 'cancel_request') {
        status = 'denied';
        level = 'warn';
      } else if (action.includes('error') || action.includes('fail')) {
        status = 'error';
        level = 'error';
      }

      const target = secretKey ? `vault://${secretKey}` : 'vault';
      const summary = note || `${actionLabel} · ${target}`;
      const detailLines = [
        `密钥操作: ${actionLabel} (${action})`,
        `目标密钥: ${target}`,
        `风险等级: ${riskLevel}`,
        `调用角色: ${actorRole}`,
        roomId ? `关联会话: ${roomId}` : '',
        note ? `审计说明: ${note}` : '',
      ].filter(Boolean);

      return buildEntry({
        id: `vaud:${r.id}`,
        timestamp: r.created_at,
        tab: 'tools',
        module: 'vault',
        moduleLabel: TOOL_SOURCE_LABELS.vault,
        source: 'vault',
        level,
        status,
        title: `密钥库 · ${actionLabel}`,
        summary,
        target,
        actor: actorRole,
        durationMs: 0,
        detail: detailLines.join('\n'),
        meta: {
          recordType: 'vault_audit',
          auditId: r.id,
          secretKey,
          action,
          actionLabel,
          actorRole,
          roomId,
          riskLevel,
          note,
        },
      });
    });
  } catch {
    return [];
  }
}

function collectVaultSecretRequests(db, cutoffMs) {
  if (!tableExists(db, 'vault_secret_requests')) return [];
  const sqlite = getSqlite(db);
  const cols = getTableColumns(db, 'vault_secret_requests');
  if (!cols.has('id') || !cols.has('secret_key') || !cols.has('created_at')) return [];

  try {
    const hasFilter = cutoffMs > 0;
    const cutoffIso = hasFilter ? new Date(cutoffMs).toISOString() : '';
    const sql = hasFilter
      ? 'SELECT * FROM vault_secret_requests WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 300'
      : 'SELECT * FROM vault_secret_requests ORDER BY created_at DESC, rowid DESC LIMIT 300';
    const rows = hasFilter ? sqlite.prepare(sql).all(cutoffIso) : sqlite.prepare(sql).all();

    return rows.map((r) => {
      const rawStatus = String(r.status || 'pending').trim().toLowerCase();
      let status = 'ok';
      let level = 'info';
      if (rawStatus === 'cancelled' || rawStatus === 'denied' || rawStatus === 'rejected') {
        status = 'denied';
        level = 'warn';
      } else if (rawStatus === 'error' || rawStatus === 'failed') {
        status = 'error';
        level = 'error';
      } else if (rawStatus === 'pending') {
        status = 'pending';
        level = 'warn';
      }

      const createdMs = toTimestampMs(r.created_at);
      const resolvedMs = toTimestampMs(r.resolved_at);
      const durationMs =
        resolvedMs > 0 && createdMs > 0 && resolvedMs >= createdMs ? resolvedMs - createdMs : 0;

      const secretKey = String(r.secret_key || '').trim();
      const label = String(r.label || '').trim();
      const targetHost = String(r.target_host || '').trim();
      const reason = sanitizeLogText(r.reason || '', 1000);
      const role = String(r.requested_by_role || 'guardian').trim();
      const riskLevel = String(r.risk_level || 'low').trim();

      const statusTextMap = {
        pending: '待录入',
        fulfilled: '已完成',
        cancelled: '已取消',
      };
      const statusText = statusTextMap[rawStatus] || rawStatus;
      const target = targetHost
        ? `vault://${secretKey} (${targetHost})`
        : `vault://${secretKey}`;
      const summary = reason || `密钥采集请求（${statusText}）`;

      const detailLines = [
        `请求密钥: ${target}`,
        label ? `显示名称: ${label}` : '',
        `请求状态: ${statusText} (${rawStatus})`,
        `风险等级: ${riskLevel}`,
        `申请角色: ${role}`,
        r.room_id ? `所属会话: ${r.room_id}` : '',
        reason ? `申请原因: ${reason}` : '',
        r.resolved_at ? `处理时间: ${r.resolved_at}` : '',
      ].filter(Boolean);

      return buildEntry({
        id: `vreq:${r.id}`,
        timestamp: r.created_at,
        tab: 'tools',
        module: 'vault',
        moduleLabel: TOOL_SOURCE_LABELS.vault,
        source: 'vault',
        level,
        status,
        title: `密钥申请 · ${label || secretKey}`,
        summary,
        target,
        actor: role,
        durationMs,
        detail: detailLines.join('\n'),
        meta: {
          recordType: 'vault_request',
          requestId: r.id,
          secretKey,
          label,
          category: r.category || 'other',
          targetHost,
          roomId: r.room_id || '',
          batchId: r.batch_id || '',
          stepId: r.step_id || '',
          requestedByRole: role,
          riskLevel,
          rawStatus,
          resolvedAt: r.resolved_at || '',
        },
      });
    });
  } catch {
    return [];
  }
}

// =============================================================================
// Public Aggregator APIs
// =============================================================================

export function listTaskLogs(
  db,
  {
    hours = 24,
    module = 'all',
    status = 'all',
    search = '',
    page = 1,
    limit = 50,
  } = {}
) {
  const effectiveHours = parseHoursParam(hours, 24);
  const cutoffMs = effectiveHours > 0 ? Date.now() - effectiveHours * 3600_000 : 0;

  const allEntries = sortNewestFirst([
    ...collectScheduleRuns(db, cutoffMs),
    ...collectCliUpdaterHistory(db, cutoffMs),
    ...collectProactiveEvents(db, cutoffMs),
    ...collectOpsAuditTasks(db, cutoffMs),
  ]);

  const byModule = {
    schedule: 0,
    cli_updater: 0,
    proactive: 0,
    backup: 0,
    system: 0,
  };
  let okCount = 0;
  let errorCount = 0;
  let runningCount = 0;

  for (const item of allEntries) {
    if (Object.prototype.hasOwnProperty.call(byModule, item.module)) {
      byModule[item.module] += 1;
    } else {
      byModule.system += 1;
    }
    if (item.status === 'error') errorCount += 1;
    else if (item.status === 'running') runningCount += 1;
    else okCount += 1;
  }

  const modFilter = String(module || 'all').trim().toLowerCase();
  const statusFilter = String(status || 'all').trim().toLowerCase();
  const qLower = String(search || '').trim().toLowerCase();

  const filtered = allEntries.filter((item) => {
    if (modFilter && modFilter !== 'all' && item.module !== modFilter) return false;
    if (statusFilter && statusFilter !== 'all' && item.status !== statusFilter) return false;
    if (qLower && !matchesSearch(item, qLower)) return false;
    return true;
  });

  const paged = paginateItems(filtered, page, limit);
  return {
    hours: effectiveHours,
    pagination: {
      page: paged.page,
      limit: paged.limit,
      total: paged.total,
    },
    summary: {
      total: allEntries.length,
      filteredTotal: filtered.length,
      okCount,
      errorCount,
      runningCount,
      byModule,
    },
    items: paged.items,
  };
}

export function listToolLogs(
  db,
  {
    hours = 24,
    source = 'all',
    status = 'all',
    search = '',
    page = 1,
    limit = 50,
  } = {}
) {
  const effectiveHours = parseHoursParam(hours, 24);
  const cutoffMs = effectiveHours > 0 ? Date.now() - effectiveHours * 3600_000 : 0;

  const allEntries = sortNewestFirst([
    ...collectMcpCallLogs(db, cutoffMs),
    ...collectVaultAuditLogs(db, cutoffMs),
    ...collectVaultSecretRequests(db, cutoffMs),
  ]);

  let mcpCount = 0;
  let vaultCount = 0;
  let okCount = 0;
  let deniedCount = 0;
  let errorCount = 0;
  let pendingCount = 0;

  for (const item of allEntries) {
    if (item.source === 'mcp') mcpCount += 1;
    else if (item.source === 'vault') vaultCount += 1;
    if (item.status === 'denied') deniedCount += 1;
    else if (item.status === 'error') errorCount += 1;
    else if (item.status === 'pending') pendingCount += 1;
    else okCount += 1;
  }

  const srcFilter = String(source || 'all').trim().toLowerCase();
  const statusFilter = String(status || 'all').trim().toLowerCase();
  const qLower = String(search || '').trim().toLowerCase();

  const filtered = allEntries.filter((item) => {
    if (srcFilter && srcFilter !== 'all' && item.source !== srcFilter) return false;
    if (statusFilter && statusFilter !== 'all' && item.status !== statusFilter) return false;
    if (qLower && !matchesSearch(item, qLower)) return false;
    return true;
  });

  const paged = paginateItems(filtered, page, limit);
  return {
    hours: effectiveHours,
    pagination: {
      page: paged.page,
      limit: paged.limit,
      total: paged.total,
    },
    summary: {
      total: allEntries.length,
      filteredTotal: filtered.length,
      mcpCount,
      vaultCount,
      okCount,
      deniedCount,
      errorCount,
      pendingCount,
    },
    items: paged.items,
  };
}

export function getLogsOverview(db, { hours = 24 } = {}) {
  const effectiveHours = parseHoursParam(hours, 24);
  const cutoffMs = effectiveHours > 0 ? Date.now() - effectiveHours * 3600_000 : 0;
  const cutoffIso = cutoffMs > 0 ? new Date(cutoffMs).toISOString() : '';
  const sqlite = getSqlite(db);

  // 1. Security & reverse-proxy events
  const security = {
    total: 0,
    errorCount: 0,
    attackCount: 0,
    proxyErrorCount: 0,
    gatewayErrorCount: 0,
    permanentCount: 0,
  };
  if (sqlite && tableExists(db, 'security_events')) {
    try {
      const cols = getTableColumns(db, 'security_events');
      const where = [];
      const params = [];
      if (cols.has('cleared_at')) where.push("cleared_at = ''");
      if (cutoffIso && cols.has('created_at')) {
        where.push('created_at >= ?');
        params.push(cutoffIso);
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const row = sqlite
        .prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN severity = 'danger' OR category IN ('attack', 'proxy_error', 'vps_offline') THEN 1 ELSE 0 END) AS error_count,
             SUM(CASE WHEN category = 'attack' THEN 1 ELSE 0 END) AS attack_count,
             SUM(CASE WHEN category = 'proxy_error' THEN 1 ELSE 0 END) AS proxy_error_count,
             SUM(CASE WHEN source = 'gateway' THEN 1 ELSE 0 END) AS gateway_error_count
           FROM security_events ${whereSql}`
        )
        .get(...params);
      security.total = Number(row?.total || 0);
      security.errorCount = Number(row?.error_count || 0);
      security.attackCount = Number(row?.attack_count || 0);
      security.proxyErrorCount = Number(row?.proxy_error_count || 0);
      security.gatewayErrorCount = Number(row?.gateway_error_count || 0);

      if (cols.has('retention_tier') && cols.has('pinned')) {
        const permRow = sqlite
          .prepare(
            "SELECT COUNT(*) AS cnt FROM security_events WHERE retention_tier = 'permanent' OR pinned = 1"
          )
          .get();
        security.permanentCount = Number(permRow?.cnt || 0);
      }
    } catch {
      // keep safe zeros
    }
  }

  // 2. Module tasks (reuse summary directly for exact parity with /api/logs/tasks)
  const taskSummary = listTaskLogs(db, { hours: effectiveHours, limit: 1 }).summary;
  const tasks = {
    total: taskSummary.total,
    errorCount: taskSummary.errorCount,
    runningCount: taskSummary.runningCount,
    okCount: taskSummary.okCount,
    byModule: taskSummary.byModule,
  };

  // 3. Tool & secret calls (reuse summary directly for exact parity with /api/logs/tools)
  const toolSummary = listToolLogs(db, { hours: effectiveHours, limit: 1 }).summary;
  const tools = {
    total: toolSummary.total,
    errorCount: toolSummary.errorCount + toolSummary.deniedCount,
    rawErrorCount: toolSummary.errorCount,
    deniedCount: toolSummary.deniedCount,
    pendingCount: toolSummary.pendingCount,
    mcpCount: toolSummary.mcpCount,
    vaultCount: toolSummary.vaultCount,
  };

  // 4. Portal audits
  const audits = {
    total: 0,
    errorCount: 0,
  };
  if (sqlite && tableExists(db, 'audit_logs')) {
    try {
      const cols = getTableColumns(db, 'audit_logs');
      const where = [];
      const params = [];
      if (cutoffIso && cols.has('created_at')) {
        where.push('created_at >= ?');
        params.push(cutoffIso);
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const row = sqlite
        .prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN lower(status) IN ('error', 'failed') THEN 1 ELSE 0 END) AS error_count
           FROM audit_logs ${whereSql}`
        )
        .get(...params);
      audits.total = Number(row?.total || 0);
      audits.errorCount = Number(row?.error_count || 0);
    } catch {
      // keep safe zeros
    }
  }

  return {
    hours: effectiveHours,
    security,
    tasks,
    tools,
    audits,
  };
}
