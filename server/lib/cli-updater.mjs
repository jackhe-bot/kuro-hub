import fs from 'node:fs';
import crypto from 'node:crypto';
import { generateId } from '../db.mjs';
import {
  ensureProactiveSchema,
  postProactiveAssistantMessage,
} from './proactive-assistant.mjs';

export const CLI_UPDATER_POLICY_KEY = 'cli_updater_policy';
export const CLI_UPDATER_HISTORY_KEY = 'cli_updater_history';
export const CLI_UPDATER_LAST_RUN_KEY = 'cli_updater_last_run_key';
export const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
export const MAX_HISTORY_ENTRIES = 50;
export const ALLOWED_CLI_IDS = Object.freeze(['opencode', 'agy']);

const ALLOWED_CLI_SET = new Set(ALLOWED_CLI_IDS);
const VALID_SCHEDULE_MODES = new Set(['daily', 'every_6h', 'weekly']);
const BACKUP_NAME_PATTERNS = Object.freeze({
  opencode: /^opencode\.bak-[A-Za-z0-9._-]+$/,
  agy: /^agy-native\.bak-[A-Za-z0-9._-]+$/,
});

export const DEFAULT_CLI_UPDATER_POLICY = Object.freeze({
  enabled: true,
  scheduleMode: 'daily',
  scheduleHour: 4,
  scheduleMinute: 0,
  scheduleDayOfWeek: 0,
  targets: Object.freeze({
    opencode: Object.freeze({ autoUpgrade: true }),
    agy: Object.freeze({ autoUpgrade: false }),
  }),
});

function makeHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function parseJsonSafe(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function parseBool(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function clampInt(raw, min, max, fallback) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') {
    return fallback;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function pad2(n) {
  return String(Math.floor(Number(n) || 0)).padStart(2, '0');
}

function toMs(nowDate = new Date()) {
  if (nowDate instanceof Date) {
    const t = nowDate.getTime();
    return Number.isFinite(t) ? t : Date.now();
  }
  if (typeof nowDate === 'number' && Number.isFinite(nowDate)) {
    return nowDate;
  }
  const parsed = Date.parse(String(nowDate || ''));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function getShanghaiParts(ms) {
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const dayOfWeek = d.getUTCDay();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const second = d.getUTCSeconds();
  const dayStartUtcMs = Date.UTC(year, month - 1, day) - SHANGHAI_OFFSET_MS;
  const dateStr = `${year}-${pad2(month)}-${pad2(day)}`;
  return {
    year,
    month,
    day,
    dayOfWeek,
    hour,
    minute,
    second,
    dateStr,
    dayStartUtcMs,
  };
}

function readTokenFile(filePath) {
  const clean = String(filePath || '').trim();
  if (!clean) return '';
  try {
    if (fs.existsSync(clean)) {
      return fs.readFileSync(clean, 'utf8').trim();
    }
  } catch {
    return '';
  }
  return '';
}

function readSettingValue(db, key, fallback) {
  if (!db?.db) return fallback;
  try {
    const row = db.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
    if (!row || row.value_json === undefined || row.value_json === null) return fallback;
    return parseJsonSafe(row.value_json, fallback);
  } catch {
    return fallback;
  }
}

function writeSettingValue(db, key, value) {
  if (!db?.db) return;
  db.db
    .prepare(
      `INSERT INTO settings (key, value_json) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
    )
    .run(key, JSON.stringify(value));
}

export function normalizeCliUpdaterPolicy(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawMode = String(src.scheduleMode || '').trim();
  const scheduleMode = VALID_SCHEDULE_MODES.has(rawMode)
    ? rawMode
    : DEFAULT_CLI_UPDATER_POLICY.scheduleMode;
  const rawTargets = src.targets && typeof src.targets === 'object' ? src.targets : {};

  return {
    enabled: parseBool(src.enabled, DEFAULT_CLI_UPDATER_POLICY.enabled),
    scheduleMode,
    scheduleHour: clampInt(src.scheduleHour, 0, 23, DEFAULT_CLI_UPDATER_POLICY.scheduleHour),
    scheduleMinute: clampInt(src.scheduleMinute, 0, 59, DEFAULT_CLI_UPDATER_POLICY.scheduleMinute),
    scheduleDayOfWeek: clampInt(
      src.scheduleDayOfWeek,
      0,
      6,
      DEFAULT_CLI_UPDATER_POLICY.scheduleDayOfWeek
    ),
    targets: {
      opencode: {
        autoUpgrade: parseBool(
          rawTargets.opencode?.autoUpgrade,
          DEFAULT_CLI_UPDATER_POLICY.targets.opencode.autoUpgrade
        ),
      },
      agy: {
        autoUpgrade: parseBool(
          rawTargets.agy?.autoUpgrade,
          DEFAULT_CLI_UPDATER_POLICY.targets.agy.autoUpgrade
        ),
      },
    },
  };
}

export function getCliUpdaterPolicy(db) {
  const stored = readSettingValue(db, CLI_UPDATER_POLICY_KEY, null);
  return normalizeCliUpdaterPolicy(stored || {});
}

export function saveCliUpdaterPolicy(db, patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw makeHttpError(400, '策略配置格式无效');
  }

  if (patch.scheduleMode !== undefined) {
    const mode = String(patch.scheduleMode || '').trim();
    if (!VALID_SCHEDULE_MODES.has(mode)) {
      throw makeHttpError(400, 'scheduleMode 必须为 daily、every_6h 或 weekly');
    }
  }

  if (patch.scheduleHour !== undefined) {
    const h =
      typeof patch.scheduleHour === 'boolean' || patch.scheduleHour === null || patch.scheduleHour === ''
        ? Number.NaN
        : Number(patch.scheduleHour);
    if (!Number.isInteger(h) || h < 0 || h > 23) {
      throw makeHttpError(400, 'scheduleHour 必须为 0 到 23 之间的整数');
    }
  }

  if (patch.scheduleMinute !== undefined) {
    const m =
      typeof patch.scheduleMinute === 'boolean' || patch.scheduleMinute === null || patch.scheduleMinute === ''
        ? Number.NaN
        : Number(patch.scheduleMinute);
    if (!Number.isInteger(m) || m < 0 || m > 59) {
      throw makeHttpError(400, 'scheduleMinute 必须为 0 到 59 之间的整数');
    }
  }

  if (patch.scheduleDayOfWeek !== undefined) {
    const d =
      typeof patch.scheduleDayOfWeek === 'boolean' ||
      patch.scheduleDayOfWeek === null ||
      patch.scheduleDayOfWeek === ''
        ? Number.NaN
        : Number(patch.scheduleDayOfWeek);
    if (!Number.isInteger(d) || d < 0 || d > 6) {
      throw makeHttpError(400, 'scheduleDayOfWeek 必须为 0 到 6 之间的整数');
    }
  }

  const current = getCliUpdaterPolicy(db);
  const mergedTargets = {
    opencode: {
      ...current.targets.opencode,
      ...(patch.targets?.opencode && typeof patch.targets.opencode === 'object'
        ? patch.targets.opencode
        : {}),
    },
    agy: {
      ...current.targets.agy,
      ...(patch.targets?.agy && typeof patch.targets.agy === 'object'
        ? patch.targets.agy
        : {}),
    },
  };

  const next = normalizeCliUpdaterPolicy({
    ...current,
    ...patch,
    targets: mergedTargets,
  });

  writeSettingValue(db, CLI_UPDATER_POLICY_KEY, next);
  return next;
}

export function getCliUpdaterHistory(db) {
  const raw = readSettingValue(db, CLI_UPDATER_HISTORY_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_HISTORY_ENTRIES);
}

export function appendCliUpdaterHistory(db, entry = {}) {
  const existing = getCliUpdaterHistory(db);
  const item = {
    id: String(entry.id || `cliupd_${crypto.randomBytes(5).toString('hex')}`),
    at: String(entry.at || new Date().toISOString()),
    action: String(entry.action || 'upgrade'),
    cliId: String(entry.cliId || ''),
    trigger: String(entry.trigger || 'manual'),
    status: String(entry.status || 'ok'),
    previousVersion: String(entry.previousVersion || ''),
    newVersion: String(entry.newVersion || ''),
    backupName: String(entry.backupName || ''),
    skippedBusy: Boolean(entry.skippedBusy),
    rolledBack: Boolean(entry.rolledBack),
    reason: String(entry.reason || ''),
    error: String(entry.error || ''),
    ...(entry.meta && typeof entry.meta === 'object' ? { meta: entry.meta } : {}),
  };

  const updated = [item, ...existing].slice(0, MAX_HISTORY_ENTRIES);
  writeSettingValue(db, CLI_UPDATER_HISTORY_KEY, updated);
  return item;
}

export function computeNextScheduledRunAt(policy, nowDate = new Date()) {
  const p = normalizeCliUpdaterPolicy(policy);
  if (!p.enabled) return null;

  const nowMs = toMs(nowDate);
  const sh = getShanghaiParts(nowMs);

  if (p.scheduleMode === 'every_6h') {
    for (const h of [0, 6, 12, 18]) {
      const slotMs = sh.dayStartUtcMs + h * 3600_000;
      if (slotMs > nowMs) {
        return new Date(slotMs).toISOString();
      }
    }
    return new Date(sh.dayStartUtcMs + 24 * 3600_000).toISOString();
  }

  if (p.scheduleMode === 'weekly') {
    const daysUntil = (p.scheduleDayOfWeek - sh.dayOfWeek + 7) % 7;
    let candidateMs =
      sh.dayStartUtcMs +
      daysUntil * 86400_000 +
      p.scheduleHour * 3600_000 +
      p.scheduleMinute * 60_000;
    if (candidateMs <= nowMs) {
      candidateMs += 7 * 86400_000;
    }
    return new Date(candidateMs).toISOString();
  }

  // Default: 'daily'
  let todaySlotMs =
    sh.dayStartUtcMs + p.scheduleHour * 3600_000 + p.scheduleMinute * 60_000;
  if (todaySlotMs <= nowMs) {
    todaySlotMs += 86400_000;
  }
  return new Date(todaySlotMs).toISOString();
}

export function isScheduledRunDue(policy, lastRunKey, nowDate = new Date()) {
  const p = normalizeCliUpdaterPolicy(policy);
  if (!p.enabled) {
    return { due: false, runKey: '' };
  }

  const nowMs = toMs(nowDate);
  const sh = getShanghaiParts(nowMs);
  const prevKey = String(lastRunKey || '').trim();

  if (p.scheduleMode === 'every_6h') {
    const slotHour = Math.floor(sh.hour / 6) * 6;
    const runKey = `every_6h:${sh.dateStr}@${pad2(slotHour)}:00`;
    return { due: prevKey !== runKey, runKey };
  }

  if (p.scheduleMode === 'weekly') {
    if (sh.dayOfWeek !== p.scheduleDayOfWeek) {
      return { due: false, runKey: '' };
    }
    const slotMs =
      sh.dayStartUtcMs + p.scheduleHour * 3600_000 + p.scheduleMinute * 60_000;
    if (nowMs < slotMs) {
      return { due: false, runKey: '' };
    }
    const runKey = `weekly:${sh.dateStr}@${pad2(p.scheduleHour)}:${pad2(p.scheduleMinute)}`;
    return { due: prevKey !== runKey, runKey };
  }

  // Default: 'daily'
  const slotMs =
    sh.dayStartUtcMs + p.scheduleHour * 3600_000 + p.scheduleMinute * 60_000;
  if (nowMs < slotMs) {
    return { due: false, runKey: '' };
  }
  const runKey = `daily:${sh.dateStr}@${pad2(p.scheduleHour)}:${pad2(p.scheduleMinute)}`;
  return { due: prevKey !== runKey, runKey };
}

function extractHostFromUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    return new URL(s).hostname || '';
  } catch {
    return '';
  }
}

function buildDefaultNotifyFn(db, targetHost = '') {
  return async function defaultCliUpdaterNotify(payload = {}) {
    if (!db?.db) return;
    const level = String(payload.level || 'info').toLowerCase();
    const cliId = String(payload.cliId || 'cli');
    const title = String(payload.title || `CLI 升级通知 · ${cliId}`).trim();
    const message = String(payload.message || title).trim();
    const now = new Date().toISOString();
    const score = level === 'error' ? 85 : level === 'warn' ? 65 : 50;
    const severity = level === 'error' ? 'high' : level === 'warn' ? 'medium' : 'info';

    try {
      ensureProactiveSchema(db);
      const eventId = generateId('aevt');
      const dedupeKey = `cli-updater:${cliId}:${payload.action || 'event'}:${now.slice(0, 16)}`;
      db.db
        .prepare(
          `INSERT INTO assistant_events (
            id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
            status, reason, model_used, meta_json, created_at, processed_at
          ) VALUES (?, 'infra', ?, ?, ?, ?, '[]', 'notified', ?, 'cli_updater', ?, ?, ?)`
        )
        .run(
          eventId,
          `cli:${cliId}`,
          dedupeKey,
          message.slice(0, 500),
          score,
          title.slice(0, 160),
          JSON.stringify({
            category: 'cli_updater',
            cliId,
            level,
            severity,
            host: targetHost || '',
            ...payload,
          }),
          now,
          now
        );
    } catch {
      // Optional bell event storage — never fail upgrade pipeline
    }

    try {
      postProactiveAssistantMessage(db, {
        content: `**${title}**\n${message}`,
        meta: {
          source: 'infra',
          category: 'cli_updater',
          cliId,
          level,
          severity,
        },
      });
    } catch {
      // Optional inbox stream push — never fail upgrade pipeline
    }
  };
}

function validateCliId(cliId, { allowEmpty = false } = {}) {
  const clean = String(cliId || '').trim();
  if (!clean && allowEmpty) return '';
  if (clean === 'all' && allowEmpty) return '';
  if (!ALLOWED_CLI_SET.has(clean)) {
    throw makeHttpError(400, `不支持的 CLI 目标: ${clean || '(空)'}`);
  }
  return clean;
}

function validateBackupName(cliId, backupName) {
  const clean = String(backupName || '').trim();
  const re = BACKUP_NAME_PATTERNS[cliId];
  if (!clean || !re || !re.test(clean)) {
    throw makeHttpError(400, `无效的备份名称: ${clean || '(空)'}`);
  }
  return clean;
}

export function createCliUpdaterController({
  db,
  config = {},
  fetchImpl = undefined,
  notifyFn = undefined,
} = {}) {
  const resolvedUrl = String(
    config?.cliUpdater?.url ||
      config?.CLI_UPDATER_URL ||
      process.env.CLI_UPDATER_URL ||
      ''
  )
    .trim()
    .replace(/\/+$/, '');
  const isConfigured = Boolean(resolvedUrl);
  const resolvedHost = extractHostFromUrl(resolvedUrl);

  const resolvedToken = String(
    config?.cliUpdater?.token ||
      config?.CLI_UPDATER_TOKEN ||
      readTokenFile(config?.cliUpdater?.tokenFile || process.env.CLI_UPDATER_TOKEN_FILE) ||
      process.env.CLI_UPDATER_TOKEN ||
      ''
  ).trim();

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const doNotify = typeof notifyFn === 'function' ? notifyFn : buildDefaultNotifyFn(db, resolvedHost);

  let schedulerTimer = null;
  let schedulerStopped = false;
  let schedulerTickRunning = false;
  let cycleRunning = false;

  async function safeNotify(payload) {
    try {
      await doNotify(payload);
    } catch {
      // Never break updater flow if notification sink fails
    }
  }

  async function callDaemon(method, endpoint, body = undefined, { timeoutMs = 30_000 } = {}) {
    if (!isConfigured) {
      throw makeHttpError(503, 'CLI 升级代理未配置 (CLI_UPDATER_URL)');
    }
    if (typeof doFetch !== 'function') {
      throw makeHttpError(500, 'fetch 实现不可用');
    }
    const headers = {
      Accept: 'application/json',
    };
    if (resolvedToken) {
      headers.Authorization = `Bearer ${resolvedToken}`;
    }
    const opts = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
    timer.unref?.();
    opts.signal = controller.signal;

    try {
      const resp = await doFetch(`${resolvedUrl}${endpoint}`, opts);
      const rawText = await resp.text();
      let data = {};
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch {
          data = { ok: resp.ok, rawText };
        }
      }
      return {
        httpOk: Boolean(resp.ok),
        status: Number(resp.status || 0),
        data: data && typeof data === 'object' ? data : {},
      };
    } catch (err) {
      const isAbort = err?.name === 'AbortError';
      throw makeHttpError(
        502,
        isAbort
          ? `CLI 升级代理请求超时 (${endpoint})`
          : `无法连接 CLI 升级代理 (${resolvedUrl}): ${err?.message || 'network error'}`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  function enrichCliList(clis, policy) {
    const list = Array.isArray(clis) ? clis : [];
    return list.map((cli) => {
      const id = String(cli?.id || '');
      return {
        ...cli,
        autoUpgrade: Boolean(policy.targets?.[id]?.autoUpgrade),
      };
    });
  }

  function getLastScheduledRunKey() {
    const raw = readSettingValue(db, CLI_UPDATER_LAST_RUN_KEY, '');
    return typeof raw === 'string' ? raw : String(raw?.runKey || '');
  }

  function saveLastScheduledRunKey(runKey) {
    writeSettingValue(db, CLI_UPDATER_LAST_RUN_KEY, String(runKey || ''));
  }

  async function getStatus(nowDate = new Date()) {
    const policy = getCliUpdaterPolicy(db);
    const history = getCliUpdaterHistory(db);
    const nextScheduledRunAt = computeNextScheduledRunAt(policy, nowDate);
    const lastScheduledRunKey = getLastScheduledRunKey();

    if (!isConfigured) {
      return {
        ok: true,
        configured: false,
        status: 'unconfigured',
        daemonOnline: false,
        daemonError: '',
        agentUrl: '',
        tokenConfigured: Boolean(resolvedToken),
        policy,
        nextScheduledRunAt: null,
        lastScheduledRunKey,
        clis: [],
        history,
      };
    }

    try {
      const { httpOk, status, data } = await callDaemon('GET', '/status', undefined, {
        timeoutMs: 15_000,
      });
      if (!httpOk || data.ok === false) {
        return {
          ok: true,
          daemonOnline: false,
          daemonError: data.error || `HTTP ${status}`,
          agentUrl: resolvedUrl,
          tokenConfigured: Boolean(resolvedToken),
          policy,
          nextScheduledRunAt,
          lastScheduledRunKey,
          clis: [],
          history,
        };
      }
      return {
        ok: true,
        daemonOnline: true,
        daemonError: '',
        agentUrl: resolvedUrl,
        tokenConfigured: Boolean(resolvedToken),
        checkedAt: data.checkedAt || new Date().toISOString(),
        policy,
        nextScheduledRunAt,
        lastScheduledRunKey,
        clis: enrichCliList(data.clis, policy),
        history,
      };
    } catch (err) {
      return {
        ok: true,
        daemonOnline: false,
        daemonError: err?.message || 'CLI 升级代理离线',
        agentUrl: resolvedUrl,
        tokenConfigured: Boolean(resolvedToken),
        policy,
        nextScheduledRunAt,
        lastScheduledRunKey,
        clis: [],
        history,
      };
    }
  }

  function updatePolicy(patch = {}, nowDate = new Date()) {
    const policy = saveCliUpdaterPolicy(db, patch);
    return {
      ok: true,
      policy,
      nextScheduledRunAt: computeNextScheduledRunAt(policy, nowDate),
    };
  }

  async function runCheck({ cliId = '', trigger = 'manual' } = {}) {
    if (!isConfigured) {
      return {
        ok: false,
        skipped: true,
        status: 'unconfigured',
        clis: [],
      };
    }
    const cleanCliId = validateCliId(cliId, { allowEmpty: true });
    const policy = getCliUpdaterPolicy(db);
    const { httpOk, status, data } = await callDaemon(
      'POST',
      '/check',
      cleanCliId ? { cliId: cleanCliId } : {},
      { timeoutMs: 45_000 }
    );
    if (!httpOk || data.ok === false) {
      const errMsg = data.error || `版本检查失败 (HTTP ${status})`;
      appendCliUpdaterHistory(db, {
        action: 'check',
        cliId: cleanCliId || 'all',
        trigger,
        status: 'failed',
        error: errMsg,
      });
      throw makeHttpError(status >= 400 && status < 600 ? status : 502, errMsg);
    }

    const clis = enrichCliList(data.clis, policy);
    if (trigger === 'manual') {
      const summary = clis
        .map((c) => `${c.id}:${c.currentVersion || '?'}->${c.latestVersion || '?'}${c.hasUpdate ? '*' : ''}`)
        .join(', ');
      appendCliUpdaterHistory(db, {
        action: 'check',
        cliId: cleanCliId || 'all',
        trigger,
        status: 'success',
        reason: summary,
      });
    }

    return {
      ok: true,
      checkedAt: data.checkedAt || new Date().toISOString(),
      clis,
      policy,
      nextScheduledRunAt: computeNextScheduledRunAt(policy),
    };
  }

  async function runUpgrade({ cliId, force = false, trigger = 'manual' } = {}) {
    if (!isConfigured) {
      return {
        ok: false,
        skipped: true,
        status: 'unconfigured',
        cliId: String(cliId || ''),
        error: 'CLI 升级代理未配置',
      };
    }
    const cleanCliId = validateCliId(cliId);
    let httpOk = false;
    let status = 0;
    let data = {};
    let networkErr = '';

    try {
      const resp = await callDaemon(
        'POST',
        '/upgrade',
        { cliId: cleanCliId, force: Boolean(force) },
        { timeoutMs: 300_000 }
      );
      httpOk = resp.httpOk;
      status = resp.status;
      data = resp.data;
    } catch (err) {
      networkErr = err?.message || '升级请求异常';
    }

    if (httpOk && data.skippedBusy) {
      const reason = String(data.reason || `${cleanCliId} 正在执行任务，已跳过升级`);
      const entry = appendCliUpdaterHistory(db, {
        action: 'upgrade',
        cliId: cleanCliId,
        trigger,
        status: 'skipped_busy',
        previousVersion: data.previousVersion || '',
        newVersion: data.newVersion || data.previousVersion || '',
        skippedBusy: true,
        reason,
      });
      return {
        ok: true,
        cliId: cleanCliId,
        skippedBusy: true,
        reason,
        previousVersion: entry.previousVersion,
        newVersion: entry.newVersion,
        entry,
      };
    }

    if (httpOk && data.ok !== false && !networkErr) {
      const entry = appendCliUpdaterHistory(db, {
        action: 'upgrade',
        cliId: cleanCliId,
        trigger,
        status: 'success',
        previousVersion: data.previousVersion || '',
        newVersion: data.newVersion || '',
        backupName: data.backupName || '',
        reason: data.upgraded === false ? '已是最新版本' : '升级成功并通过冒烟验证',
      });
      return {
        ok: true,
        cliId: cleanCliId,
        upgraded: data.upgraded !== false,
        skippedBusy: false,
        previousVersion: entry.previousVersion,
        newVersion: entry.newVersion,
        backupName: entry.backupName,
        modelsRefreshed: Boolean(data.modelsRefreshed),
        entry,
      };
    }

    const rolledBack = Boolean(data.rolledBack);
    const errMsg = networkErr || data.error || `升级失败 (HTTP ${status || 502})`;
    const entry = appendCliUpdaterHistory(db, {
      action: 'upgrade',
      cliId: cleanCliId,
      trigger,
      status: 'failed',
      previousVersion: data.previousVersion || '',
      newVersion: data.newVersion || '',
      backupName: data.backupName || '',
      rolledBack,
      error: errMsg,
    });

    const autoLabel = trigger === 'scheduled' ? '自动升级' : '升级';
    const failMessage = rolledBack
      ? `${cleanCliId} ${autoLabel}失败，已回滚（${errMsg}）`
      : `${cleanCliId} ${autoLabel}失败（${errMsg}）`;
    await safeNotify({
      level: 'error',
      cliId: cleanCliId,
      action: 'upgrade',
      trigger,
      rolledBack,
      error: errMsg,
      title: `${cleanCliId} ${autoLabel}失败`,
      message: failMessage,
    });

    return {
      ok: false,
      cliId: cleanCliId,
      skippedBusy: false,
      rolledBack,
      previousVersion: entry.previousVersion,
      newVersion: entry.newVersion,
      backupName: entry.backupName,
      error: errMsg,
      notified: true,
      entry,
    };
  }

  async function runRollback({ cliId, backupName, trigger = 'manual' } = {}) {
    if (!isConfigured) {
      return {
        ok: false,
        skipped: true,
        status: 'unconfigured',
        cliId: String(cliId || ''),
        error: 'CLI 升级代理未配置',
      };
    }
    const cleanCliId = validateCliId(cliId);
    const cleanBackup = validateBackupName(cleanCliId, backupName);

    let httpOk = false;
    let status = 0;
    let data = {};
    let networkErr = '';

    try {
      const resp = await callDaemon(
        'POST',
        '/rollback',
        { cliId: cleanCliId, backupName: cleanBackup },
        { timeoutMs: 60_000 }
      );
      httpOk = resp.httpOk;
      status = resp.status;
      data = resp.data;
    } catch (err) {
      networkErr = err?.message || '回滚请求异常';
    }

    if (httpOk && data.ok !== false && !networkErr) {
      const entry = appendCliUpdaterHistory(db, {
        action: 'rollback',
        cliId: cleanCliId,
        trigger,
        status: 'success',
        previousVersion: data.previousVersion || '',
        newVersion: data.newVersion || '',
        backupName: cleanBackup,
        rolledBack: true,
        reason: `已回滚至 ${cleanBackup}`,
      });
      return {
        ok: true,
        cliId: cleanCliId,
        rolledBack: true,
        backupName: cleanBackup,
        previousVersion: entry.previousVersion,
        newVersion: entry.newVersion,
        entry,
      };
    }

    const errMsg = networkErr || data.error || `回滚失败 (HTTP ${status || 502})`;
    const entry = appendCliUpdaterHistory(db, {
      action: 'rollback',
      cliId: cleanCliId,
      trigger,
      status: 'failed',
      previousVersion: data.previousVersion || '',
      backupName: cleanBackup,
      rolledBack: false,
      error: errMsg,
    });

    return {
      ok: false,
      cliId: cleanCliId,
      rolledBack: false,
      backupName: cleanBackup,
      error: errMsg,
      entry,
    };
  }

  async function runScheduledCycle(nowDate = new Date()) {
    if (!isConfigured) {
      return { ok: false, skipped: true, status: 'unconfigured', actions: [] };
    }
    if (cycleRunning) {
      return { ok: true, skippedRunning: true, actions: [] };
    }
    cycleRunning = true;
    try {
      const policy = getCliUpdaterPolicy(db);
      let checkRes;
      try {
        checkRes = await runCheck({ trigger: 'scheduled' });
      } catch (err) {
        return {
          ok: false,
          error: err?.message || '定时检查失败',
          actions: [],
        };
      }

      const actions = [];
      for (const cli of checkRes.clis || []) {
        if (!cli?.id || !cli.hasUpdate) continue;
        const autoUpgrade = Boolean(policy.targets?.[cli.id]?.autoUpgrade);

        if (autoUpgrade) {
          const upg = await runUpgrade({
            cliId: cli.id,
            force: false,
            trigger: 'scheduled',
          });
          if (upg.skippedBusy) {
            actions.push({
              cliId: cli.id,
              outcome: 'skipped_busy',
              reason: upg.reason,
            });
          } else if (upg.ok) {
            const newVer = upg.newVersion || cli.latestVersion || '';
            await safeNotify({
              level: 'info',
              cliId: cli.id,
              action: 'upgrade',
              trigger: 'scheduled',
              previousVersion: upg.previousVersion,
              newVersion: newVer,
              title: `${cli.id} 已自动升级`,
              message: `${cli.id} 已自动升级至 ${newVer}`,
            });
            actions.push({
              cliId: cli.id,
              outcome: 'upgraded',
              previousVersion: upg.previousVersion,
              newVersion: newVer,
            });
          } else {
            actions.push({
              cliId: cli.id,
              outcome: 'failed',
              rolledBack: Boolean(upg.rolledBack),
              error: upg.error || '',
            });
          }
        } else {
          const msg = `${cli.id} 发现新版本 ${cli.latestVersion}，可前往「CLI 升级」控制台手动升级`;
          await safeNotify({
            level: 'warn',
            cliId: cli.id,
            action: 'update_available',
            trigger: 'scheduled',
            currentVersion: cli.currentVersion || '',
            latestVersion: cli.latestVersion || '',
            title: `${cli.id} 发现新版本`,
            message: msg,
          });
          appendCliUpdaterHistory(db, {
            action: 'notify_update',
            cliId: cli.id,
            trigger: 'scheduled',
            status: 'notified',
            previousVersion: cli.currentVersion || '',
            newVersion: cli.latestVersion || '',
            reason: msg,
          });
          actions.push({
            cliId: cli.id,
            outcome: 'notified_manual',
            currentVersion: cli.currentVersion || '',
            latestVersion: cli.latestVersion || '',
          });
        }
      }

      return {
        ok: true,
        checkedAt: checkRes.checkedAt || new Date(toMs(nowDate)).toISOString(),
        clis: checkRes.clis || [],
        actions,
      };
    } finally {
      cycleRunning = false;
    }
  }

  async function tickScheduler(nowDate = new Date()) {
    if (!isConfigured) {
      return { ok: false, triggered: false, skipped: true, status: 'unconfigured' };
    }
    if (schedulerStopped || schedulerTickRunning) {
      return { triggered: false };
    }
    schedulerTickRunning = true;
    try {
      const policy = getCliUpdaterPolicy(db);
      const lastRunKey = getLastScheduledRunKey();
      const { due, runKey } = isScheduledRunDue(policy, lastRunKey, nowDate);
      if (!due) {
        return { triggered: false, runKey };
      }
      saveLastScheduledRunKey(runKey);
      const result = await runScheduledCycle(nowDate);
      return { triggered: true, runKey, result };
    } finally {
      schedulerTickRunning = false;
    }
  }

  function startScheduler({ intervalMs = 60_000 } = {}) {
    if (!isConfigured) return;
    if (schedulerTimer) return;
    schedulerStopped = false;
    const ms = Math.max(1_000, Number(intervalMs) || 60_000);
    schedulerTimer = setInterval(() => {
      tickScheduler(new Date()).catch(() => {});
    }, ms);
    schedulerTimer.unref?.();
  }

  function stopScheduler() {
    schedulerStopped = true;
    if (schedulerTimer) {
      clearInterval(schedulerTimer);
      schedulerTimer = null;
    }
  }

  return {
    getStatus,
    updatePolicy,
    runCheck,
    runUpgrade,
    runRollback,
    runScheduledCycle,
    tickScheduler,
    startScheduler,
    stopScheduler,
  };
}
