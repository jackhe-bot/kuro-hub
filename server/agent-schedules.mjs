import crypto from 'node:crypto';
import { generateId } from './db.mjs';
import {
  DEFAULT_ACP_MODEL,
  buildAcpTaskSpec,
  isAcpModelId,
  makeIdempotencyKey,
} from './adapters/dsh.mjs';
import { ASSISTANT_ROOM_ID, DEFAULT_ROOM_ID, ensureAgentChatSchema } from './routes/agent-chat.mjs';
import { emitAgentChatEvent } from './lib/agent-chat-events.mjs';
import { buildDotReportPayload, formatDotReportMarkdown } from './lib/dot-report.mjs';

export const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;

const SAFE_PLAN_ID_RE = /^[a-zA-Z0-9_-]{1,65}$/;
const TIME_HM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ACP_MODEL_ID_RE = /^[a-zA-Z0-9._:@/-]{1,128}$/;

const VALID_DSH_FREQS = new Set(['once', 'daily', 'weekly', 'weekdays']);
const VALID_DSH_KINDS = new Set(['tasks', 'nodes', 'custom']);
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);

const VALID_LOCAL_SCHEDULE_TYPES = new Set([
  'cron',
  'interval',
  'daily',
  'weekdays',
  'weekly',
  'once',
]);
const VALID_LOCAL_TARGET_TYPES = new Set([
  'room_message',
  'dsh_role',
  'dsh_team',
  'dsh_acp',
]);

const ACTIVE_MSG_STATUSES = new Set(['queued', 'running', 'streaming']);
const INTERACTIVE_BLOCKED_MSG_STATUSES = new Set([
  'pending_approval',
  'awaiting_user',
  'awaiting_user_approval',
  'awaiting_approval',
  'awaiting_input',
  'waiting_input',
  'waiting_user',
  'needs_input',
]);
const TERMINAL_MSG_STATUSES = new Set([
  'completed',
  'ok',
  'succeeded',
  'success',
  'failed',
  'error',
  'cancelled',
  'canceled',
]);
const STALE_ORPHAN_RUN_MS = 2 * 60 * 60 * 1000;
export const MAX_RUN_SUMMARY_CHARS = 64000;

export const UNATTENDED_SCHEDULE_DIRECTIVE = [
  '【系统强制约束 · 无人值守定时执行模式（Unattended Scheduled Execution）】',
  '1. 本次为后台自动触发的定时任务，现场没有任何人类用户参与或在线回复。',
  '2. 严禁向用户提问、严禁追问澄清、严禁发起任何交互式选项 / ask_user / 审批弹窗 / 等待人工确认，也不得中途暂停等待反馈。',
  '3. 请一次性独立完成全部巡检、分析或汇总，直接输出一份完整、自包含、结构化的最终 Markdown 执行结果报告。',
  '4. 如遇高风险、破坏性或需要人工授权的变更操作，严禁阻塞或请求确认：请改为执行只读核查与影响评估，并在报告末尾列出「建议人工后续操作清单」（含可执行步骤/命令），供用户后续基于本结果主动开启新会话处理。',
].join('\n');

export const UNATTENDED_INTERACTIVE_ABORT_NOTE =
  '> ⚠️ **无人值守说明**：定时任务运行期间无人类参与，系统已自动结束交互/审批等待。如需进一步确认或执行受限操作，请点击「基于此结果开启会话」。';

export function buildUnattendedSchedulePrompt(goal, { scheduleName = '' } = {}) {
  const cleanGoal = String(goal || '').trim();
  const header = scheduleName ? `[定时任务: ${String(scheduleName).trim()}]` : '[定时任务]';
  if (cleanGoal.includes('无人值守定时执行模式')) {
    return `${header}\n\n${cleanGoal}`;
  }
  return `${header}\n\n${UNATTENDED_SCHEDULE_DIRECTIVE}\n\n### 任务目标与指令\n${cleanGoal}`;
}

function safeParseJson(raw, fallback = null) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export function resolveScheduleExecutionRoom(db, rawRoomId = '') {
  if (!db?.db) return null;
  const cleanRoomId = String(rawRoomId || '').trim();
  try {
    if (cleanRoomId) {
      const exact = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(cleanRoomId);
      if (exact) return exact;
    }
    const assistantRoom = db.db
      .prepare('SELECT * FROM agent_chat_rooms WHERE id = ?')
      .get(ASSISTANT_ROOM_ID);
    if (assistantRoom) return assistantRoom;

    const nonArchived = db.db
      .prepare(
        "SELECT * FROM agent_chat_rooms WHERE COALESCE(archived, 0) = 0 AND COALESCE(kind, 'channel') != 'subagent' ORDER BY pinned DESC, created_at ASC LIMIT 1"
      )
      .get();
    if (nonArchived) return nonArchived;

    return (
      db.db
        .prepare('SELECT * FROM agent_chat_rooms ORDER BY pinned DESC, created_at ASC LIMIT 1')
        .get() || null
    );
  } catch {
    return null;
  }
}

const initializedScheduleDbs = new WeakSet();
const _runningIds = new Set();

let _lastPlanTs36 = '';
let _planSubSeq = 0;

function makeHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function resolveAndValidateScheduleRoomRole(
  db,
  { targetType, rawRoomId = '', rawRoleId = '', allowMissingRoomFallback = false } = {}
) {
  const cleanRoomId = String(rawRoomId || '').trim();
  const cleanRoleId = String(rawRoleId || '').trim();
  if (targetType !== 'room_message') {
    const roleId = cleanRoleId || 'chief';
    if (!SAFE_PLAN_ID_RE.test(roleId)) {
      throw makeHttpError(400, 'roleId 格式无效');
    }
    return { roomId: cleanRoomId, roleId, roomRow: null };
  }

  ensureAgentChatSchema(db);
  const candidateRoomId = cleanRoomId || DEFAULT_ROOM_ID;
  let roomRow = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(candidateRoomId);
  const shouldFallback =
    !roomRow && (allowMissingRoomFallback || !cleanRoomId || cleanRoomId === DEFAULT_ROOM_ID);
  if (shouldFallback) {
    roomRow = resolveScheduleExecutionRoom(db, cleanRoomId);
  }
  if (!roomRow) {
    if (allowMissingRoomFallback) {
      const fallbackRoleId = cleanRoleId || 'chief';
      if (!SAFE_PLAN_ID_RE.test(fallbackRoleId)) {
        throw makeHttpError(400, 'roleId 格式无效');
      }
      return { roomId: '', roleId: fallbackRoleId, roomRow: null };
    }
    throw makeHttpError(404, '目标会话已不存在');
  }
  const effectiveRoomId = String(roomRow.id || candidateRoomId).trim();

  const kind = String(roomRow.kind || 'channel').trim().toLowerCase();
  const defaultRoleId = String(roomRow.default_role_id || '').trim();
  let memberRoleIds = [];
  try {
    const parsed = JSON.parse(roomRow.member_role_ids_json || '[]');
    if (Array.isArray(parsed)) {
      memberRoleIds = parsed.map((id) => String(id || '').trim()).filter(Boolean);
    }
  } catch {
    memberRoleIds = [];
  }

  let resolvedRoleId = '';
  if (kind === 'dm') {
    const lockedDmRole = defaultRoleId || memberRoleIds[0] || '';
    if (!lockedDmRole) {
      throw makeHttpError(400, '目标 1v1 私聊会话未绑定有效角色');
    }
    if (!allowMissingRoomFallback && cleanRoleId && cleanRoleId !== lockedDmRole) {
      throw makeHttpError(400, `1v1 私聊定时任务仅允许绑定当前会话角色「${lockedDmRole}」`);
    }
    resolvedRoleId = lockedDmRole;
  } else if (kind === 'assistant' || effectiveRoomId === ASSISTANT_ROOM_ID) {
    resolvedRoleId = cleanRoleId || 'chief';
  } else {
    const candidateRoleId = cleanRoleId || defaultRoleId || memberRoleIds[0] || '';
    if (!candidateRoleId || !memberRoleIds.includes(candidateRoleId)) {
      if (allowMissingRoomFallback || shouldFallback) {
        resolvedRoleId = defaultRoleId || memberRoleIds[0] || 'chief';
      } else {
        throw makeHttpError(400, `角色 ${candidateRoleId || '(空)'} 不是目标频道的成员，无法绑定定时任务`);
      }
    } else {
      resolvedRoleId = candidateRoleId;
    }
  }

  if (!SAFE_PLAN_ID_RE.test(resolvedRoleId)) {
    throw makeHttpError(400, 'roleId 格式无效');
  }

  return { roomId: effectiveRoomId, roleId: resolvedRoleId, roomRow };
}

function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function nextDshPlanId() {
  const ts36 = Date.now().toString(36);
  if (ts36 !== _lastPlanTs36) {
    _lastPlanTs36 = ts36;
    _planSubSeq = 0;
    return `plan_${ts36}`;
  }
  _planSubSeq += 1;
  return `plan_${ts36}_${_planSubSeq.toString(36)}`.slice(0, 65);
}

const SKILL_GITHUB_SYNC_SEED_KEY = 'skill_github_sync_schedule_seeded_v1';
const SKILL_GITHUB_SYNC_SCHEDULE_ID = 'sched_skill_github_sync_weekly';
const SKILL_GITHUB_SYNC_SCHEDULE_NAME = 'Skill GitHub 源定期检查与升级评估';
const SKILL_GITHUB_SYNC_SCHEDULE_GOAL = [
  '### 巡检目标',
  '- 定期检查已配置 **GitHub 源码链接（sourceUrl）** 的 Skill，拉取上游最新提交、Release 或 `SKILL.md` 内容并与当前本地 Skill 指令比对差异。',
  '',
  '### 评估与决策原则',
  '- **自主判断是否值得升级**：综合评估上游变更的功能价值、稳定性改进、兼容性及与本地定制规则的冲突风险。',
  '- **严禁盲目覆盖**：若本地 Skill 包含个性化定制，优先做增量合并评估，不直接覆盖。',
  '',
  '### 输出形式',
  '- 按 **建议升级（低风险）**、**需人工确认（含破坏性/较大变更）**、**无需更新** 分组汇总，并附上每个变更的要点摘要与上游链接，方便一键决定是否应用升级。',
].join('\n');

export function seedDefaultSkillGithubSyncSchedule(db) {
  if (!db?.db) return false;

  const hasSettingsTable = Boolean(
    db.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
      .get()
  );
  if (hasSettingsTable) {
    const seeded = db.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(SKILL_GITHUB_SYNC_SEED_KEY);
    if (seeded) return false;
  }

  const existing = db.db
    .prepare('SELECT id FROM agent_chat_schedules WHERE id = ? OR name = ? LIMIT 1')
    .get(SKILL_GITHUB_SYNC_SCHEDULE_ID, SKILL_GITHUB_SYNC_SCHEDULE_NAME);

  let inserted = false;
  if (!existing) {
    let roomId = 'room-assistant-main';
    try {
      const hasRoomsTable = Boolean(
        db.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_chat_rooms'")
          .get()
      );
      if (hasRoomsTable) {
        const assistantRoom = db.db
          .prepare('SELECT id FROM agent_chat_rooms WHERE id = ?')
          .get('room-assistant-main');
        if (!assistantRoom) {
          const firstRoom = db.db
            .prepare('SELECT id FROM agent_chat_rooms ORDER BY rowid ASC LIMIT 1')
            .get();
          if (firstRoom?.id) {
            roomId = String(firstRoom.id);
          }
        }
      }
    } catch {
      roomId = 'room-assistant-main';
    }

    const nowMs = Date.now();
    const ts = nowIso(nowMs);
    const nextRunAt = computeNextRunMs(
      { scheduleType: 'weekly', weekday: 1, timeHm: '10:00' },
      nowMs
    );

    const res = db.db
      .prepare(`
        INSERT OR IGNORE INTO agent_chat_schedules (
          id, name, goal, schedule_type, cron_expr, interval_minutes, time_hm, date_ymd, weekday,
          target_type, room_id, role_id, model, effort, enabled, finished,
          next_run_at, last_run_at, last_status, created_at, updated_at
        ) VALUES (?, ?, ?, 'weekly', '', 0, '10:00', '', 1, 'room_message', ?, 'chief', '', 'medium', 1, 0, ?, NULL, '', ?, ?)
      `)
      .run(
        SKILL_GITHUB_SYNC_SCHEDULE_ID,
        SKILL_GITHUB_SYNC_SCHEDULE_NAME,
        SKILL_GITHUB_SYNC_SCHEDULE_GOAL,
        roomId,
        nextRunAt,
        ts,
        ts
      );
    inserted = Number(res?.changes || 0) > 0;
  }

  if (hasSettingsTable) {
    db.db
      .prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)')
      .run(SKILL_GITHUB_SYNC_SEED_KEY, '1');
  }

  return inserted;
}

// =============================================================================
// Schema Initialization (Idempotent)
// =============================================================================

export function ensureScheduleSchema(db) {
  if (!db?.db) return;
  if (initializedScheduleDbs.has(db.db)) return;

  db.db.exec(`
    CREATE TABLE IF NOT EXISTS agent_chat_schedules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      goal TEXT NOT NULL,
      schedule_type TEXT NOT NULL,
      cron_expr TEXT DEFAULT '',
      interval_minutes INTEGER DEFAULT 0,
      time_hm TEXT DEFAULT '09:00',
      date_ymd TEXT DEFAULT '',
      weekday INTEGER DEFAULT 1,
      target_type TEXT NOT NULL DEFAULT 'room_message',
      room_id TEXT DEFAULT '',
      role_id TEXT DEFAULT 'chief',
      model TEXT DEFAULT '',
      effort TEXT DEFAULT 'medium',
      enabled INTEGER NOT NULL DEFAULT 1,
      finished INTEGER NOT NULL DEFAULT 0,
      next_run_at INTEGER,
      last_run_at INTEGER,
      last_status TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_chat_sched_due
      ON agent_chat_schedules(enabled, next_run_at);

    CREATE TABLE IF NOT EXISTS agent_chat_schedule_runs (
      id TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL,
      title TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      status TEXT NOT NULL,
      room_id TEXT DEFAULT '',
      message_id TEXT DEFAULT '',
      dsh_task_id TEXT DEFAULT '',
      model TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      error TEXT DEFAULT '',
      seen_at INTEGER DEFAULT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_chat_sched_runs_sid
      ON agent_chat_schedule_runs(schedule_id, started_at DESC);
  `);

  // Smooth online migration for existing databases missing seen_at:
  // Backfill historical completed/failed runs so old results don't explode the unread badge on upgrade.
  const runCols = db.db.prepare('PRAGMA table_info(agent_chat_schedule_runs)').all();
  const hasSeenAtCol = runCols.some((c) => c && c.name === 'seen_at');
  if (!hasSeenAtCol) {
    db.db.exec('ALTER TABLE agent_chat_schedule_runs ADD COLUMN seen_at INTEGER DEFAULT NULL');
    db.db.exec(`
      UPDATE agent_chat_schedule_runs
      SET seen_at = COALESCE(finished_at, started_at)
      WHERE status IN ('completed', 'failed') AND seen_at IS NULL
    `);
  }

  db.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_chat_sched_runs_unread
      ON agent_chat_schedule_runs(schedule_id, status, seen_at);
  `);

  seedDefaultSkillGithubSyncSchedule(db);

  initializedScheduleDbs.add(db.db);
}

export function countUnreadScheduleResults(db) {
  if (!db?.db) return 0;
  ensureScheduleSchema(db);
  const row = db.db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM agent_chat_schedule_runs r
      INNER JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE r.status IN ('completed', 'failed') AND r.seen_at IS NULL
    `)
    .get();
  return Number(row?.cnt || 0);
}

function getUnreadRunCountMap(db) {
  const map = new Map();
  if (!db?.db) return map;
  ensureScheduleSchema(db);
  const rows = db.db
    .prepare(`
      SELECT r.schedule_id, COUNT(*) AS cnt
      FROM agent_chat_schedule_runs r
      INNER JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE r.status IN ('completed', 'failed') AND r.seen_at IS NULL
      GROUP BY r.schedule_id
    `)
    .all();
  for (const r of rows) {
    if (r?.schedule_id) {
      map.set(String(r.schedule_id), Number(r.cnt || 0));
    }
  }
  return map;
}

export function markScheduleRunSeen(db, runId) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const cleanRunId = sanitizeScheduleId(runId, '执行记录 ID');
  const existing = db.db
    .prepare('SELECT id, schedule_id, seen_at FROM agent_chat_schedule_runs WHERE id = ?')
    .get(cleanRunId);
  const nowMs = Date.now();
  let seenAt = existing?.seen_at ? Number(existing.seen_at) : null;
  if (existing && (existing.seen_at === null || existing.seen_at === undefined)) {
    db.db
      .prepare('UPDATE agent_chat_schedule_runs SET seen_at = ? WHERE id = ? AND seen_at IS NULL')
      .run(nowMs, cleanRunId);
    seenAt = nowMs;
  }
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    runId: cleanRunId,
    scheduleId: String(existing?.schedule_id || ''),
    seenAt,
    unreadResultsCount,
  };
}

export function markScheduleAllRunsSeen(db, scheduleId) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const cleanScheduleId = sanitizeScheduleId(scheduleId, '定时任务 ID');
  const nowMs = Date.now();
  const res = db.db
    .prepare(`
      UPDATE agent_chat_schedule_runs
      SET seen_at = ?
      WHERE schedule_id = ? AND status IN ('completed', 'failed') AND seen_at IS NULL
    `)
    .run(nowMs, cleanScheduleId);
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    scheduleId: cleanScheduleId,
    markedCount: Number(res?.changes || 0),
    unreadResultsCount,
  };
}

export function markAllScheduleResultsSeen(db) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const nowMs = Date.now();
  const res = db.db
    .prepare(`
      UPDATE agent_chat_schedule_runs
      SET seen_at = ?
      WHERE status IN ('completed', 'failed') AND seen_at IS NULL
    `)
    .run(nowMs);
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    markedCount: Number(res?.changes || 0),
    unreadResultsCount,
  };
}

export function markScheduleRunUnseen(db, runId) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const cleanRunId = sanitizeScheduleId(runId, '执行记录 ID');
  const existing = db.db
    .prepare('SELECT id, schedule_id, status, seen_at FROM agent_chat_schedule_runs WHERE id = ?')
    .get(cleanRunId);
  if (!existing) {
    throw makeHttpError(404, `执行记录不存在: ${cleanRunId}`);
  }
  if (existing.status === 'completed' || existing.status === 'failed') {
    db.db
      .prepare('UPDATE agent_chat_schedule_runs SET seen_at = NULL WHERE id = ?')
      .run(cleanRunId);
  }
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    runId: cleanRunId,
    scheduleId: String(existing.schedule_id || ''),
    seenAt: null,
    unreadResultsCount,
  };
}

function escapeSqlLikePattern(raw) {
  return String(raw || '').replace(/[\\%_]/g, '\\$&');
}

export function listScheduleResults(
  db,
  { state = 'pending', status = 'all', search = '', limit = 60, offset = 0 } = {}
) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);

  // Reconcile any in-flight running schedule runs first so newly finished runs surface immediately
  try {
    const runningRows = db.db
      .prepare("SELECT * FROM agent_chat_schedule_runs WHERE status = 'running'")
      .all();
    const nowMs = Date.now();
    for (const r of runningRows) {
      reconcileSingleRunRow(db, r, { nowMs, updateScheduleLastStatus: true });
    }
  } catch {
    // ignore background reconcile errors
  }

  const rawState = String(state || 'pending').trim().toLowerCase();
  const normState =
    rawState === 'handled' || rawState === 'all' ? rawState : 'pending';
  const rawStatus = String(status || 'all').trim().toLowerCase();
  const normStatus =
    rawStatus === 'completed' || rawStatus === 'failed' ? rawStatus : 'all';
  const cleanSearch = String(search || '').trim();
  const parsedLimit = Number.parseInt(String(limit ?? 60), 10);
  const safeLimit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(200, parsedLimit))
    : 60;
  const parsedOffset = Number.parseInt(String(offset ?? 0), 10);
  const safeOffset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

  const countsRow = db.db
    .prepare(`
      SELECT
        SUM(CASE WHEN r.seen_at IS NULL THEN 1 ELSE 0 END) AS pending_count,
        SUM(CASE WHEN r.seen_at IS NOT NULL THEN 1 ELSE 0 END) AS handled_count
      FROM agent_chat_schedule_runs r
      LEFT JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE r.status IN ('completed', 'failed')
    `)
    .get();
  const pendingCount = Number(countsRow?.pending_count || 0);
  const handledCount = Number(countsRow?.handled_count || 0);

  const whereClauses = ["r.status IN ('completed', 'failed')"];
  const params = [];

  if (normState === 'pending') {
    whereClauses.push('r.seen_at IS NULL');
  } else if (normState === 'handled') {
    whereClauses.push('r.seen_at IS NOT NULL');
  }

  if (normStatus === 'completed' || normStatus === 'failed') {
    whereClauses.push('r.status = ?');
    params.push(normStatus);
  }

  if (cleanSearch) {
    const like = `%${escapeSqlLikePattern(cleanSearch.toLowerCase())}%`;
    whereClauses.push(
      "(LOWER(COALESCE(s.name, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.title, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.summary, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.error, '')) LIKE ? ESCAPE '\\')"
    );
    params.push(like, like, like, like);
  }

  const whereSql = whereClauses.join(' AND ');

  const totalRow = db.db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM agent_chat_schedule_runs r
      LEFT JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE ${whereSql}
    `)
    .get(...params);
  const total = Number(totalRow?.cnt || 0);

  const rows = db.db
    .prepare(`
      SELECT
        r.id,
        r.schedule_id,
        r.title,
        r.started_at,
        r.finished_at,
        r.status,
        r.room_id,
        r.message_id,
        r.dsh_task_id,
        r.model,
        r.summary,
        r.error,
        r.seen_at,
        s.name AS schedule_name,
        s.goal AS schedule_goal,
        s.role_id AS schedule_role_id,
        s.model AS schedule_model
      FROM agent_chat_schedule_runs r
      LEFT JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE ${whereSql}
      ORDER BY COALESCE(r.finished_at, r.started_at) DESC, r.started_at DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, safeLimit, safeOffset);

  const items = rows.map((r) => {
    const startedAt = Number(r.started_at || 0);
    const finishedAt =
      r.finished_at !== null && r.finished_at !== undefined ? Number(r.finished_at) : null;
    const durationMs =
      finishedAt && startedAt ? Math.max(0, finishedAt - startedAt) : null;
    const seenAt =
      r.seen_at !== null && r.seen_at !== undefined && Number(r.seen_at) > 0
        ? Number(r.seen_at)
        : null;
    const isPending = !seenAt;
    const scheduleName =
      String(r.schedule_name || r.title || '')
        .replace(/^\[定时\]\s*/, '')
        .trim() || '定时任务';
    const effectiveModel = String(r.model || r.schedule_model || '').trim();
    const summaryText = String(r.summary || '');
    const errorText = String(r.error || '');

    return {
      engine: 'local',
      id: String(r.id),
      scheduleId: String(r.schedule_id || ''),
      scheduleName,
      scheduleGoal: String(r.schedule_goal || ''),
      roleId: String(r.schedule_role_id || 'chief').trim() || 'chief',
      title: String(r.title || ''),
      status: String(r.status || ''),
      runStatus: String(r.status || ''),
      startedAt,
      at: startedAt ? new Date(startedAt).toISOString() : '',
      finishedAt,
      durationMs,
      model: effectiveModel,
      actualModel: effectiveModel,
      summary: summaryText,
      answer: summaryText,
      error: errorText,
      failure: errorText,
      seenAt,
      isPending,
      isUnread: isPending,
      roomId: String(r.room_id || ''),
      messageId: String(r.message_id || ''),
      dshTaskId: String(r.dsh_task_id || ''),
      isUnattended: true,
    };
  });

  return {
    items,
    pendingCount,
    handledCount,
    total,
    unreadResultsCount: countUnreadScheduleResults(db),
  };
}

// =============================================================================
// Pure-JS Asia/Shanghai (UTC+8) Calendar & 5-Field Cron Engine
// =============================================================================

export function toShanghaiParts(utcMs) {
  const d = new Date(utcMs + SHANGHAI_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1, // 1..12
    day: d.getUTCDate(), // 1..31
    weekday: d.getUTCDay(), // 0 (Sun) .. 6 (Sat)
    hour: d.getUTCHours(), // 0..23
    minute: d.getUTCMinutes(), // 0..59
    second: d.getUTCSeconds(), // 0..59
  };
}

export function fromShanghaiParts(year, month, day, hour = 0, minute = 0, second = 0) {
  return Date.UTC(year, month - 1, day, hour, minute, second, 0) - SHANGHAI_OFFSET_MS;
}

function validateDateYmd(rawDate) {
  const str = String(rawDate ?? '').trim();
  const m = str.match(DATE_YMD_RE);
  if (!m) {
    throw makeHttpError(400, '日期格式必须为 YYYY-MM-DD');
  }
  const year = Number.parseInt(m[1], 10);
  const month = Number.parseInt(m[2], 10);
  const day = Number.parseInt(m[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw makeHttpError(400, `无效的日历日期: ${str}`);
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw makeHttpError(400, `无效的日历日期: ${str}`);
  }
  return { str, year, month, day };
}

function validateTimeHm(rawTime) {
  const str = String(rawTime ?? '').trim();
  if (!TIME_HM_RE.test(str)) {
    throw makeHttpError(400, '时间格式必须为 HH:MM（00:00 ~ 23:59）');
  }
  const [hStr, mStr] = str.split(':');
  return {
    str,
    hour: Number.parseInt(hStr, 10),
    minute: Number.parseInt(mStr, 10),
  };
}

function parseCronField(fieldExpr, min, max, fieldName, { mapSevenToZero = false } = {}) {
  const raw = String(fieldExpr ?? '').trim();
  if (!raw) {
    throw makeHttpError(400, `Cron 字段 ${fieldName} 不能为空`);
  }
  const isWildcard = raw === '*';
  const values = new Set();

  const parts = raw.split(',');
  for (const partRaw of parts) {
    const part = partRaw.trim();
    if (!part) {
      throw makeHttpError(400, `Cron 字段 ${fieldName} 包含空列表项: "${raw}"`);
    }

    let rangePart = part;
    let step = 1;
    if (part.includes('/')) {
      const slashPieces = part.split('/');
      if (slashPieces.length !== 2 || !/^\d+$/.test(slashPieces[1])) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 步长语法无效: "${part}"`);
      }
      rangePart = slashPieces[0];
      step = Number.parseInt(slashPieces[1], 10);
      if (!Number.isInteger(step) || step <= 0 || step > max) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 步长超出范围: "${part}"`);
      }
    }

    let start;
    let end;
    if (rangePart === '*') {
      start = min;
      end = mapSevenToZero ? 6 : max;
    } else if (rangePart.includes('-')) {
      const dashPieces = rangePart.split('-');
      if (dashPieces.length !== 2 || !/^\d+$/.test(dashPieces[0]) || !/^\d+$/.test(dashPieces[1])) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 区间语法无效: "${part}"`);
      }
      start = Number.parseInt(dashPieces[0], 10);
      end = Number.parseInt(dashPieces[1], 10);
      if (start < min || end > max || start > end) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 区间超出允许范围 (${min}..${max}): "${part}"`);
      }
    } else {
      if (part.includes('/')) {
        // Disallow "5/10" non-standard shorthand unless explicit range "5-59/10" or "*/10"
        if (!/^\d+$/.test(rangePart)) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 语法无效: "${part}"`);
        }
        start = Number.parseInt(rangePart, 10);
        if (start < min || start > max) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 数值超出范围 (${min}..${max}): "${part}"`);
        }
        end = mapSevenToZero ? 6 : max;
      } else {
        if (!/^\d+$/.test(rangePart)) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 包含非法数值: "${part}"`);
        }
        start = Number.parseInt(rangePart, 10);
        if (start < min || start > max) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 数值超出范围 (${min}..${max}): "${part}"`);
        }
        end = start;
      }
    }

    for (let v = start; v <= end; v += step) {
      values.add(mapSevenToZero && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) {
    throw makeHttpError(400, `Cron 字段 ${fieldName} 未能解析出任何有效取值`);
  }

  const sorted = Array.from(values).sort((a, b) => a - b);
  return { isWildcard, set: values, sorted };
}

export function parseCronExpression(expr) {
  const clean = String(expr ?? '').trim();
  if (!clean || clean.length > 120) {
    throw makeHttpError(400, 'Cron 表达式不能为空且长度不超过 120 字符');
  }
  const tokens = clean.split(/\s+/);
  if (tokens.length !== 5) {
    throw makeHttpError(
      400,
      `Cron 表达式必须为标准 5 段格式（分 时 日 月 周），当前为 ${tokens.length} 段: "${clean}"`
    );
  }

  const minute = parseCronField(tokens[0], 0, 59, 'minute(分)');
  const hour = parseCronField(tokens[1], 0, 23, 'hour(时)');
  const dom = parseCronField(tokens[2], 1, 31, 'dayOfMonth(日)');
  const month = parseCronField(tokens[3], 1, 12, 'month(月)');
  const dow = parseCronField(tokens[4], 0, 7, 'dayOfWeek(周)', { mapSevenToZero: true });

  return { expr: tokens.join(' '), minute, hour, dom, month, dow };
}

function cronDayMatches(parsed, day, weekday) {
  if (parsed.dom.isWildcard && parsed.dow.isWildcard) return true;
  if (!parsed.dom.isWildcard && parsed.dow.isWildcard) return parsed.dom.set.has(day);
  if (parsed.dom.isWildcard && !parsed.dow.isWildcard) return parsed.dow.set.has(weekday);
  return parsed.dom.set.has(day) || parsed.dow.set.has(weekday);
}

function computeNextCronMs(cronExpr, fromMs) {
  const parsed = parseCronExpression(cronExpr);
  // Start strictly at the next whole minute after fromMs
  let cursorMs = (Math.floor(fromMs / 60_000) + 1) * 60_000;
  // Search up to 8 years ahead so Feb 29 leap years (including century boundaries) are covered
  const maxMs = cursorMs + 8 * 366 * 86400 * 1000;

  let guard = 0;
  while (cursorMs <= maxMs && guard < 20000) {
    guard += 1;
    const p = toShanghaiParts(cursorMs);

    if (!parsed.month.set.has(p.month)) {
      const nextMonth = parsed.month.sorted.find((m) => m > p.month);
      if (nextMonth !== undefined) {
        cursorMs = fromShanghaiParts(p.year, nextMonth, 1, 0, 0, 0);
      } else {
        cursorMs = fromShanghaiParts(p.year + 1, parsed.month.sorted[0], 1, 0, 0, 0);
      }
      continue;
    }

    if (!cronDayMatches(parsed, p.day, p.weekday)) {
      cursorMs = fromShanghaiParts(p.year, p.month, p.day + 1, 0, 0, 0);
      continue;
    }

    if (!parsed.hour.set.has(p.hour)) {
      const nextHour = parsed.hour.sorted.find((h) => h > p.hour);
      if (nextHour !== undefined) {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day, nextHour, parsed.minute.sorted[0], 0);
      } else {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day + 1, 0, 0, 0);
      }
      continue;
    }

    if (!parsed.minute.set.has(p.minute)) {
      const nextMin = parsed.minute.sorted.find((m) => m > p.minute);
      if (nextMin !== undefined) {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day, p.hour, nextMin, 0);
      } else {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day, p.hour + 1, 0, 0);
      }
      continue;
    }

    return cursorMs;
  }

  throw makeHttpError(400, `Cron 表达式 "${parsed.expr}" 无法匹配任何未来有效日历时间`);
}

export function computeNextRunMs(spec = {}, fromMs = Date.now()) {
  if (!spec || typeof spec !== 'object') {
    throw makeHttpError(400, '定时规则参数不能为空');
  }
  const baseMs = Number(fromMs);
  if (!Number.isFinite(baseMs)) {
    throw makeHttpError(400, '无效的基准时间戳 fromMs');
  }

  const scheduleType = String(
    spec.scheduleType ?? spec.schedule_type ?? spec.freq ?? ''
  )
    .trim()
    .toLowerCase();

  if (!VALID_LOCAL_SCHEDULE_TYPES.has(scheduleType)) {
    throw makeHttpError(
      400,
      `不支持的调度类型 "${scheduleType}"，允许值: cron, interval, daily, weekdays, weekly, once`
    );
  }

  if (scheduleType === 'cron') {
    const cronExpr = spec.cronExpr ?? spec.cron_expr ?? '';
    return computeNextCronMs(cronExpr, baseMs);
  }

  if (scheduleType === 'interval') {
    const rawInterval = spec.intervalMinutes ?? spec.interval_minutes;
    const mins = Number(rawInterval);
    if (!Number.isInteger(mins) || mins < 1 || mins > 10080) {
      throw makeHttpError(400, 'intervalMinutes 必须为 1 ~ 10080 之间的整数（分钟）');
    }
    return baseMs + mins * 60_000;
  }

  const rawTime = spec.timeHm ?? spec.time_hm ?? spec.time ?? '09:00';
  const { hour, minute } = validateTimeHm(rawTime);
  const nowParts = toShanghaiParts(baseMs);

  if (scheduleType === 'once') {
    const rawDate = spec.dateYmd ?? spec.date_ymd ?? spec.date ?? '';
    const { year, month, day } = validateDateYmd(rawDate);
    const targetMs = fromShanghaiParts(year, month, day, hour, minute, 0);
    return targetMs > baseMs ? targetMs : null;
  }

  if (scheduleType === 'daily') {
    const todayTarget = fromShanghaiParts(nowParts.year, nowParts.month, nowParts.day, hour, minute, 0);
    if (todayTarget > baseMs) return todayTarget;
    return fromShanghaiParts(nowParts.year, nowParts.month, nowParts.day + 1, hour, minute, 0);
  }

  if (scheduleType === 'weekdays') {
    for (let addDays = 0; addDays <= 8; addDays += 1) {
      const candidateMs = fromShanghaiParts(
        nowParts.year,
        nowParts.month,
        nowParts.day + addDays,
        hour,
        minute,
        0
      );
      if (candidateMs <= baseMs) continue;
      const candParts = toShanghaiParts(candidateMs);
      if (candParts.weekday >= 1 && candParts.weekday <= 5) {
        return candidateMs;
      }
    }
    throw makeHttpError(500, '无法计算下一个工作日触发时间');
  }

  if (scheduleType === 'weekly') {
    const rawWeekday = spec.weekday ?? 1;
    const weekday = Number(rawWeekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw makeHttpError(400, 'weekday 必须为 0 ~ 6 的整数（0=周日, 1=周一 ... 6=周六）');
    }
    for (let addDays = 0; addDays <= 8; addDays += 1) {
      const candidateMs = fromShanghaiParts(
        nowParts.year,
        nowParts.month,
        nowParts.day + addDays,
        hour,
        minute,
        0
      );
      if (candidateMs <= baseMs) continue;
      const candParts = toShanghaiParts(candidateMs);
      if (candParts.weekday === weekday) {
        return candidateMs;
      }
    }
    throw makeHttpError(500, '无法计算下一个每周触发时间');
  }

  throw makeHttpError(400, `未知的调度类型: ${scheduleType}`);
}

// =============================================================================
// Row Mappers & Normalizers
// =============================================================================

function mapLocalScheduleRow(row) {
  if (!row) return null;
  const nextRunAt =
    row.next_run_at !== null && row.next_run_at !== undefined ? Number(row.next_run_at) : null;
  const lastRunAt =
    row.last_run_at !== null && row.last_run_at !== undefined ? Number(row.last_run_at) : null;
  return {
    engine: 'local',
    id: row.id,
    name: row.name,
    goal: row.goal,
    scheduleType: row.schedule_type,
    freq: row.schedule_type,
    cronExpr: row.cron_expr || '',
    intervalMinutes: Number(row.interval_minutes || 0),
    time: row.time_hm || '09:00',
    timeHm: row.time_hm || '09:00',
    date: row.date_ymd || '',
    dateYmd: row.date_ymd || '',
    weekday: Number(row.weekday ?? 1),
    targetType: row.target_type || 'room_message',
    roomId: row.room_id || '',
    roleId: row.role_id || 'chief',
    model: row.model || '',
    effort: row.effort || 'medium',
    enabled: Boolean(row.enabled),
    finished: Boolean(row.finished),
    nextRunAt,
    nextRunIso: nextRunAt ? new Date(nextRunAt).toISOString() : '',
    lastRunAt,
    lastRunIso: lastRunAt ? new Date(lastRunAt).toISOString() : '',
    lastStatus: row.last_status || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDshPlanItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawNext = raw.next;
  let nextRunAt = null;
  let nextRunIso = '';
  if (typeof rawNext === 'number' && Number.isFinite(rawNext) && rawNext > 0) {
    nextRunAt = rawNext < 1e12 ? Math.round(rawNext * 1000) : Math.round(rawNext);
    nextRunIso = new Date(nextRunAt).toISOString();
  } else if (typeof rawNext === 'string' && rawNext.trim()) {
    const parsed = Date.parse(rawNext.trim());
    if (Number.isFinite(parsed)) {
      nextRunAt = parsed;
      nextRunIso = new Date(parsed).toISOString();
    } else {
      nextRunIso = rawNext.trim();
    }
  }
  const exec = raw.execution && typeof raw.execution === 'object' ? raw.execution : null;
  return {
    engine: 'dsh',
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    goal: String(raw.goal || ''),
    scheduleType: String(raw.freq || 'daily'),
    freq: String(raw.freq || 'daily'),
    kind: String(raw.kind || 'custom'),
    cronExpr: '',
    intervalMinutes: 0,
    time: String(raw.time || '09:00'),
    timeHm: String(raw.time || '09:00'),
    date: String(raw.date || ''),
    dateYmd: String(raw.date || ''),
    weekday: Number.isInteger(Number(raw.weekday)) ? Number(raw.weekday) : 1,
    targetType: 'dsh_desk',
    roomId: '',
    roleId: '',
    model: exec?.model ? String(exec.model) : '',
    effort: exec?.effort ? String(exec.effort) : '',
    execution: exec ? { model: String(exec.model || ''), effort: exec.effort ?? null } : null,
    enabled: Boolean(raw.enabled),
    finished: Boolean(raw.finished),
    next: raw.next ?? null,
    nextRunAt,
    nextRunIso,
  };
}

function mapLocalRunRow(row, extra = {}) {
  if (!row) return null;
  const startedAt = Number(row.started_at || 0);
  const finishedAt =
    row.finished_at !== null && row.finished_at !== undefined ? Number(row.finished_at) : null;
  const roomId = extra.roomId !== undefined ? String(extra.roomId || '') : String(row.room_id || '');
  const roomName = extra.roomName !== undefined ? String(extra.roomName || '') : '';
  const status = extra.status !== undefined ? String(extra.status || '') : String(row.status || '');
  const summary = extra.summary !== undefined ? String(extra.summary || '') : String(row.summary || '');
  const error = extra.error !== undefined ? String(extra.error || '') : String(row.error || '');
  const effectiveFinishedAt = extra.finishedAt !== undefined ? extra.finishedAt : finishedAt;
  const rawSeenAt = extra.seenAt !== undefined ? extra.seenAt : row.seen_at;
  const seenAt =
    rawSeenAt !== null && rawSeenAt !== undefined && Number(rawSeenAt) > 0 ? Number(rawSeenAt) : null;
  const isUnread = Boolean((status === 'completed' || status === 'failed') && !seenAt);
  return {
    engine: 'local',
    id: row.id,
    scheduleId: row.schedule_id,
    plan: row.schedule_id,
    title: row.title,
    startedAt,
    at: startedAt ? new Date(startedAt).toISOString() : '',
    finishedAt: effectiveFinishedAt,
    durationMs: effectiveFinishedAt && startedAt ? Math.max(0, effectiveFinishedAt - startedAt) : null,
    status,
    runStatus: status,
    seenAt,
    isUnread,
    roomId,
    roomName,
    messageId: row.message_id || '',
    dshTaskId: row.dsh_task_id || '',
    model: row.model || '',
    actualModel: row.model || '',
    summary,
    answer: summary,
    error,
    failure: error,
    isUnattended: true,
    ...(Array.isArray(extra.traces) ? { traces: extra.traces } : {}),
    ...(extra.scheduleName !== undefined ? { scheduleName: String(extra.scheduleName || '') } : {}),
    ...(extra.scheduleGoal !== undefined ? { scheduleGoal: String(extra.scheduleGoal || '') } : {}),
    ...(extra.spawnedRoomId
      ? {
          spawnedRoomId: String(extra.spawnedRoomId),
          spawnedRoomName: String(extra.spawnedRoomName || ''),
        }
      : {}),
  };
}

function normalizeTerminalStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  return 'completed';
}

function lookupRoomNameMap(db, roomIds = []) {
  const map = new Map();
  if (!db?.db) return map;
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(roomIds) ? roomIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  if (uniqueIds.length === 0) return map;
  try {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const rows = db.db
      .prepare(`SELECT id, name FROM agent_chat_rooms WHERE id IN (${placeholders})`)
      .all(...uniqueIds);
    for (const r of rows) {
      if (r?.id) map.set(String(r.id), String(r.name || ''));
    }
  } catch {
    // agent_chat_rooms table may not exist in isolated unit tests
  }
  return map;
}

function lookupSingleRoomName(db, roomId) {
  const cleanId = String(roomId || '').trim();
  if (!cleanId || !db?.db) return '';
  try {
    const row = db.db.prepare('SELECT name FROM agent_chat_rooms WHERE id = ?').get(cleanId);
    return String(row?.name || '');
  } catch {
    return '';
  }
}

function lookupLinkedMessageRow(db, messageId) {
  const cleanMsgId = String(messageId || '').trim();
  if (!cleanMsgId || !db?.db) return null;
  try {
    return (
      db.db
        .prepare(
          'SELECT id, room_id, status, content, dsh_task_id, traces_json, approval_json, meta_json, updated_at FROM agent_chat_messages WHERE id = ?'
        )
        .get(cleanMsgId) || null
    );
  } catch {
    try {
      return (
        db.db
          .prepare(
            'SELECT id, room_id, status, content, dsh_task_id, updated_at FROM agent_chat_messages WHERE id = ?'
          )
          .get(cleanMsgId) || null
      );
    } catch {
      return null;
    }
  }
}

function detectInteractivePauseOnMessage(msgRow) {
  if (!msgRow) return { isBlocked: false, approvalSummary: '' };
  const statusLower = String(msgRow.status || '').trim().toLowerCase();
  const approval = safeParseJson(msgRow.approval_json, null);
  const meta = safeParseJson(msgRow.meta_json, null);

  const approvalStatus = String(approval?.status || '').trim().toLowerCase();
  const hasPendingApproval = Boolean(
    approval &&
      typeof approval === 'object' &&
      !Array.isArray(approval) &&
      (approvalStatus === 'pending' ||
        approvalStatus === 'awaiting_approval' ||
        approvalStatus === 'awaiting_user' ||
        (approvalStatus === '' && (approval.action || approval.command || approval.title || approval.summary)))
  );

  const interaction =
    meta?.interaction && typeof meta.interaction === 'object' ? meta.interaction : null;
  const interactionStatus = String(interaction?.status || interaction?.state || '').trim().toLowerCase();
  const interactionType = String(interaction?.type || '').trim().toLowerCase();
  const hasPendingInteraction = Boolean(
    interaction &&
      (interaction.awaitingUser === true ||
        interactionStatus === 'pending' ||
        interactionStatus === 'awaiting_user' ||
        interactionStatus === 'awaiting_input' ||
        interactionType === 'ask_user' ||
        interactionType === 'approval_required')
  );

  const isStatusBlocked = INTERACTIVE_BLOCKED_MSG_STATUSES.has(statusLower);
  const isBlocked = isStatusBlocked || hasPendingApproval || hasPendingInteraction;

  let approvalSummary = '';
  if (hasPendingApproval) {
    const parts = [
      approval.title || approval.action || '',
      approval.summary || approval.reason || approval.description || '',
      approval.command ? `命令：\`${approval.command}\`` : '',
    ]
      .map((s) => String(s || '').trim())
      .filter(Boolean);
    approvalSummary = parts.join('\n');
  } else if (hasPendingInteraction) {
    approvalSummary = String(
      interaction.prompt || interaction.question || interaction.summary || interaction.label || ''
    ).trim();
  }

  return { isBlocked, approvalSummary };
}

function formatUnattendedSettledContent(rawContent, approvalSummary = '') {
  const parts = [];
  const cleanContent = String(rawContent || '').trim();
  if (cleanContent) parts.push(cleanContent);
  if (approvalSummary && !cleanContent.includes(approvalSummary)) {
    parts.push(`### 原待确认项（已自动跳过阻塞）\n${approvalSummary}`);
  }
  parts.push(UNATTENDED_INTERACTIVE_ABORT_NOTE);
  return parts.join('\n\n').slice(0, MAX_RUN_SUMMARY_CHARS);
}

function lookupSpawnedSubagentRoom(db, messageId) {
  const cleanMsgId = String(messageId || '').trim();
  if (!cleanMsgId || !db?.db) return null;
  try {
    return (
      db.db
        .prepare(
          "SELECT id, name, kind, subagent_state, updated_at FROM agent_chat_rooms WHERE spawned_by_msg_id = ? AND spawned_by_msg_id != '' ORDER BY updated_at DESC LIMIT 1"
        )
        .get(cleanMsgId) || null
    );
  } catch {
    return null;
  }
}

const GENERIC_PROGRESS_TOOL_NAMES = new Set([
  'thought',
  'progress',
  'event',
  'queued',
  'running',
  'pending',
  'completed',
]);

function cleanProgressText(raw, maxLen = 80) {
  const cleaned = String(raw ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[#>*\-•·\s]+/, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function formatTraceStepLabel(tr) {
  if (!tr || typeof tr !== 'object') return '';
  const tool = cleanProgressText(tr.tool || tr.name || tr.kind || '', 32);
  const toolLower = tool.toLowerCase();
  const detail = cleanProgressText(
    tr.summary || tr.label || tr.title || tr.output || tr.detail || tr.content || tr.message || '',
    80
  );
  if (detail) {
    if (
      tool &&
      !GENERIC_PROGRESS_TOOL_NAMES.has(toolLower) &&
      !detail.toLowerCase().includes(toolLower)
    ) {
      return cleanProgressText(`${tool}: ${detail}`, 80);
    }
    return detail;
  }
  if (tool && !GENERIC_PROGRESS_TOOL_NAMES.has(toolLower)) {
    return cleanProgressText(`执行 ${tool}`, 80);
  }
  return '';
}

function extractStreamingContentStep(rawContent) {
  const lines = String(rawContent || '')
    .split(/\r?\n/)
    .map((l) => cleanProgressText(l, 80))
    .filter((l) => l.length >= 2 && !/^[-=_*`~]+$/.test(l));
  if (lines.length === 0) return '';
  const substantive = lines.find((l) => l.length >= 6);
  return substantive || lines[0];
}

function buildActiveRunProgressTelemetry(
  msgRow,
  { startedAt = 0, nowMs = Date.now(), fallbackSummary = '' } = {}
) {
  const effectiveStartedAt = Number(startedAt || 0) > 0 ? Number(startedAt) : nowMs;
  const elapsedMs = Math.max(0, nowMs - effectiveStartedAt);
  const parsedTraces = safeParseJson(msgRow?.traces_json, []);
  const traces = Array.isArray(parsedTraces)
    ? parsedTraces.filter((t) => t && typeof t === 'object')
    : [];
  const traceCount = traces.length;

  const allSteps = [];
  for (const tr of traces) {
    const label = formatTraceStepLabel(tr);
    if (!label) continue;
    const at = String(tr.at || tr.timestamp || tr.createdAt || '').trim() || nowIso(nowMs);
    const prev = allSteps[allSteps.length - 1];
    if (prev && prev.label === label) {
      prev.at = at;
    } else {
      allSteps.push({ label, at });
    }
  }

  const recentSteps = allSteps.slice(-3);
  let currentStep =
    recentSteps.length > 0 ? recentSteps[recentSteps.length - 1].label : '';
  if (!currentStep && msgRow?.content) {
    currentStep = extractStreamingContentStep(msgRow.content);
  }
  if (!currentStep && fallbackSummary) {
    currentStep = extractStreamingContentStep(fallbackSummary);
  }
  if (!currentStep) {
    currentStep = '正在无人值守执行中…';
  }

  return {
    startedAt: effectiveStartedAt,
    elapsedMs,
    traceCount,
    currentStep,
    recentSteps,
  };
}

function reconcileSingleRunRow(
  db,
  runRow,
  { roomNameMap = null, nowMs = Date.now(), updateScheduleLastStatus = false } = {}
) {
  if (!runRow) return null;
  const prevStatus = String(runRow.status || '').trim().toLowerCase() || 'completed';
  let status = prevStatus;
  let effectiveRoomId = String(runRow.room_id || '').trim();
  let finishedAt =
    runRow.finished_at !== null && runRow.finished_at !== undefined
      ? Number(runRow.finished_at)
      : null;
  let summary = String(runRow.summary || '');
  let error = String(runRow.error || '');

  const msgRow = runRow.message_id ? lookupLinkedMessageRow(db, runRow.message_id) : null;
  if (msgRow?.room_id && String(msgRow.room_id).trim()) {
    effectiveRoomId = String(msgRow.room_id).trim();
  }

  const spawnedRoom = runRow.message_id ? lookupSpawnedSubagentRoom(db, runRow.message_id) : null;
  const hasRunningSpawnedSub = Boolean(
    spawnedRoom && String(spawnedRoom.subagent_state || '').trim().toLowerCase() === 'running'
  );

  const msgStatusLower = String(msgRow?.status || '').trim().toLowerCase();
  const interactivePause = detectInteractivePauseOnMessage(msgRow);
  const isMsgActive = Boolean(
    msgRow && ACTIVE_MSG_STATUSES.has(msgStatusLower) && !interactivePause.isBlocked
  );
  const isMsgTerminal = Boolean(msgRow && TERMINAL_MSG_STATUSES.has(msgStatusLower));

  if (status === 'running') {
    if (interactivePause.isBlocked) {
      const parsedUpdatedMs = msgRow?.updated_at ? Date.parse(msgRow.updated_at) : NaN;
      const startedAt = Number(runRow.started_at || 0);
      const nextFinishedAt =
        Number.isFinite(parsedUpdatedMs) && parsedUpdatedMs >= startedAt ? parsedUpdatedMs : nowMs;
      const msgContent = String(msgRow?.content || '').trim();

      status = 'completed';
      finishedAt = nextFinishedAt;
      summary = formatUnattendedSettledContent(
        msgContent || summary,
        interactivePause.approvalSummary
      );

      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET status = ?, finished_at = ?, room_id = ?, summary = ?, error = ?
          WHERE id = ?
        `)
        .run(
          status,
          finishedAt,
          effectiveRoomId,
          summary.slice(0, MAX_RUN_SUMMARY_CHARS),
          error.slice(0, 2000),
          runRow.id
        );

      if (updateScheduleLastStatus && runRow.schedule_id) {
        db.db
          .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
          .run(status, nowIso(finishedAt), runRow.schedule_id);
      }
    } else if (isMsgTerminal && !hasRunningSpawnedSub) {
      const nextStatus = normalizeTerminalStatus(msgStatusLower);
      const parsedUpdatedMs = msgRow?.updated_at ? Date.parse(msgRow.updated_at) : NaN;
      const startedAt = Number(runRow.started_at || 0);
      const nextFinishedAt =
        Number.isFinite(parsedUpdatedMs) && parsedUpdatedMs >= startedAt ? parsedUpdatedMs : nowMs;
      const msgContent = String(msgRow?.content || '').trim();

      if (nextStatus === 'completed') {
        if (msgContent) summary = msgContent.slice(0, MAX_RUN_SUMMARY_CHARS);
      } else if (nextStatus === 'failed' || nextStatus === 'cancelled') {
        if (msgContent) {
          error = msgContent.slice(0, 2000);
        } else if (!error) {
          error = nextStatus === 'cancelled' ? '关联任务已取消' : '关联会话任务执行失败';
        }
      }

      status = nextStatus;
      finishedAt = nextFinishedAt;

      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET status = ?, finished_at = ?, room_id = ?, summary = ?, error = ?
          WHERE id = ?
        `)
        .run(
          status,
          finishedAt,
          effectiveRoomId,
          summary.slice(0, MAX_RUN_SUMMARY_CHARS),
          error.slice(0, 2000),
          runRow.id
        );

      if (updateScheduleLastStatus && runRow.schedule_id) {
        db.db
          .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
          .run(status, nowIso(finishedAt), runRow.schedule_id);
      }
    } else if (
      !isMsgActive &&
      !hasRunningSpawnedSub &&
      !_runningIds.has(runRow.schedule_id) &&
      nowMs - Number(runRow.started_at || 0) > STALE_ORPHAN_RUN_MS
    ) {
      status = 'failed';
      finishedAt = nowMs;
      if (!error) {
        error = '运行超时或已失去关联执行消息（超过 2 小时未完成）';
      }
      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET status = ?, finished_at = ?, room_id = ?, error = ?
          WHERE id = ?
        `)
        .run(status, finishedAt, effectiveRoomId, error.slice(0, 2000), runRow.id);

      if (updateScheduleLastStatus && runRow.schedule_id) {
        db.db
          .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
          .run(status, nowIso(finishedAt), runRow.schedule_id);
      }
    } else if (effectiveRoomId && effectiveRoomId !== String(runRow.room_id || '')) {
      db.db
        .prepare('UPDATE agent_chat_schedule_runs SET room_id = ? WHERE id = ?')
        .run(effectiveRoomId, runRow.id);
    }

    if (prevStatus === 'running' && (status === 'completed' || status === 'failed')) {
      emitAgentChatEvent('schedules_changed', {
        scheduleId: String(runRow.schedule_id || ''),
        runId: String(runRow.id || ''),
        status,
        unreadResultsCount: countUnreadScheduleResults(db),
        at: nowIso(finishedAt || nowMs),
      });
    }
  } else {
    const msgContent = String(msgRow?.content || '').trim();
    if (status === 'completed' && msgContent.length > summary.length) {
      summary = msgContent.slice(0, MAX_RUN_SUMMARY_CHARS);
      db.db
        .prepare('UPDATE agent_chat_schedule_runs SET summary = ?, room_id = ? WHERE id = ?')
        .run(summary, effectiveRoomId, runRow.id);
    } else if (effectiveRoomId && effectiveRoomId !== String(runRow.room_id || '')) {
      db.db
        .prepare('UPDATE agent_chat_schedule_runs SET room_id = ? WHERE id = ?')
        .run(effectiveRoomId, runRow.id);
    }
  }

  let roomName = '';
  if (effectiveRoomId) {
    if (roomNameMap && roomNameMap.has(effectiveRoomId)) {
      roomName = roomNameMap.get(effectiveRoomId) || '';
    } else {
      roomName = lookupSingleRoomName(db, effectiveRoomId);
      if (roomNameMap && roomName) roomNameMap.set(effectiveRoomId, roomName);
    }
  }

  const isRunActive =
    status === 'running' &&
    (isMsgActive ||
      hasRunningSpawnedSub ||
      _runningIds.has(runRow.schedule_id) ||
      (!msgRow && nowMs - Number(runRow.started_at || 0) <= STALE_ORPHAN_RUN_MS));

  const mapped = mapLocalRunRow(runRow, {
    roomId: effectiveRoomId,
    roomName,
    status,
    finishedAt,
    summary,
    error,
    spawnedRoomId: spawnedRoom?.id || '',
    spawnedRoomName: spawnedRoom?.name || '',
  });
  return {
    run: mapped,
    isRunActive,
    msgRow,
  };
}

export function reconcileAndAttachScheduleRunState(db, scheduleItems = [], { nowMs = Date.now() } = {}) {
  if (!Array.isArray(scheduleItems) || scheduleItems.length === 0) return scheduleItems;

  const localItems = scheduleItems.filter((it) => it && it.engine === 'local' && it.id);
  const latestRunByScheduleId = new Map();
  const roomIdsToLookup = [];

  for (const item of localItems) {
    if (item.roomId) roomIdsToLookup.push(item.roomId);
    const latestRow = db?.db
      ? db.db
          .prepare(
            'SELECT * FROM agent_chat_schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT 1'
          )
          .get(item.id)
      : null;
    if (latestRow) {
      latestRunByScheduleId.set(item.id, latestRow);
      if (latestRow.room_id) roomIdsToLookup.push(latestRow.room_id);
    }
  }

  const roomNameMap = lookupRoomNameMap(db, roomIdsToLookup);

  for (const item of scheduleItems) {
    if (!item || typeof item !== 'object') continue;
    if (item.engine !== 'local') {
      item.isRunningNow = Boolean(item.isRunningNow);
      if (item.activeRun === undefined) item.activeRun = null;
      if (item.latestRun === undefined) item.latestRun = null;
      continue;
    }

    const latestRow = latestRunByScheduleId.get(item.id) || null;
    item.roomName = item.roomId ? roomNameMap.get(item.roomId) || lookupSingleRoomName(db, item.roomId) : '';

    if (latestRow) {
      const { run, isRunActive, msgRow } = reconcileSingleRunRow(db, latestRow, {
        roomNameMap,
        nowMs,
        updateScheduleLastStatus: true,
      });
      const isRunningNow = _runningIds.has(item.id) || isRunActive;
      const latestRunObj = {
        id: run.id,
        roomId: run.roomId,
        roomName: run.roomName,
        messageId: run.messageId,
        dshTaskId: run.dshTaskId,
        status: run.status,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        seenAt: run.seenAt,
        isUnread: run.isUnread,
        ...(run.spawnedRoomId
          ? { spawnedRoomId: run.spawnedRoomId, spawnedRoomName: run.spawnedRoomName }
          : {}),
      };
      let activeRunObj = null;
      if (isRunningNow) {
        const telemetry = buildActiveRunProgressTelemetry(msgRow, {
          startedAt: run.startedAt || item.lastRunAt || nowMs,
          nowMs,
          fallbackSummary: run.summary || '',
        });
        activeRunObj = {
          id: run.id,
          roomId: run.roomId || item.roomId || '',
          roomName: run.roomName || item.roomName || '',
          messageId: run.messageId,
          dshTaskId: run.dshTaskId,
          status: 'running',
          startedAt: telemetry.startedAt,
          elapsedMs: telemetry.elapsedMs,
          traceCount: telemetry.traceCount,
          currentStep: telemetry.currentStep,
          recentSteps: telemetry.recentSteps,
          ...(run.spawnedRoomId
            ? { spawnedRoomId: run.spawnedRoomId, spawnedRoomName: run.spawnedRoomName }
            : {}),
        };
      }

      item.isRunningNow = isRunningNow;
      item.lastStatus = isRunningNow ? 'running' : run.status || item.lastStatus || '';
      item.activeRun = activeRunObj;
      item.latestRun = latestRunObj;
    } else {
      const isRunningNow = _runningIds.has(item.id);
      item.isRunningNow = isRunningNow;
      if (isRunningNow) {
        item.lastStatus = 'running';
      }
      if (isRunningNow) {
        const telemetry = buildActiveRunProgressTelemetry(null, {
          startedAt: item.lastRunAt || nowMs,
          nowMs,
        });
        item.activeRun = {
          id: '',
          roomId: item.roomId || '',
          roomName: item.roomName || '',
          messageId: '',
          dshTaskId: '',
          status: 'running',
          startedAt: telemetry.startedAt,
          elapsedMs: telemetry.elapsedMs,
          traceCount: telemetry.traceCount,
          currentStep: telemetry.currentStep,
          recentSteps: telemetry.recentSteps,
        };
      } else {
        item.activeRun = null;
      }
      item.latestRun = null;
    }
  }

  return scheduleItems;
}

function sanitizeScheduleId(rawId, label = '定时任务 ID') {
  const id = String(rawId ?? '').trim();
  if (!SAFE_PLAN_ID_RE.test(id)) {
    throw makeHttpError(400, `${label} 格式无效（仅允许 1~65 位字母、数字、下划线或连字符）`);
  }
  return id;
}

function buildStrictDshPlanSaveArgs(payload = {}, dsh = null) {
  const id =
    payload.id !== undefined && payload.id !== null && String(payload.id).trim() !== ''
      ? sanitizeScheduleId(payload.id, 'DSH 计划 ID')
      : nextDshPlanId();

  const name = String(payload.name ?? '').trim();
  if (name.length < 1 || name.length > 48) {
    throw makeHttpError(400, 'DSH 计划名称长度须为 1 ~ 48 个字符');
  }

  const goal = String(payload.goal ?? '').trim();
  if (goal.length < 1 || goal.length > 6000) {
    throw makeHttpError(400, 'DSH 计划目标提示词 (goal) 长度须为 1 ~ 6000 个字符');
  }

  const freq = String(payload.freq ?? payload.scheduleType ?? payload.schedule_type ?? 'daily')
    .trim()
    .toLowerCase();
  if (!VALID_DSH_FREQS.has(freq)) {
    throw makeHttpError(
      400,
      `DSH 原生计划仅支持 once / daily / weekly / weekdays 频率（当前为 "${freq}"）；若需 Cron 或分钟间隔，请改用 engine="local"`
    );
  }

  const kind = String(payload.kind ?? 'custom').trim().toLowerCase();
  if (!VALID_DSH_KINDS.has(kind)) {
    throw makeHttpError(400, 'DSH 计划 kind 仅支持 tasks / nodes / custom');
  }

  const rawTime = payload.time ?? payload.timeHm ?? payload.time_hm ?? '09:00';
  const { str: time } = validateTimeHm(rawTime);

  let date = '';
  if (freq === 'once') {
    const rawDate = payload.date ?? payload.dateYmd ?? payload.date_ymd ?? '';
    date = validateDateYmd(rawDate).str;
  } else {
    // Contract: non-'once' frequencies MUST pass empty string ""
    date = '';
  }

  let weekday = 1;
  if (freq === 'weekly') {
    const parsedWd = Number(payload.weekday);
    if (!Number.isInteger(parsedWd) || parsedWd < 0 || parsedWd > 6) {
      throw makeHttpError(400, 'DSH 每周计划 weekday 必须为 0 ~ 6 的整数（0=周日, 1=周一 ... 6=周六）');
    }
    weekday = parsedWd;
  } else if (payload.weekday !== undefined && payload.weekday !== null && payload.weekday !== '') {
    const parsedWd = Number(payload.weekday);
    weekday = Number.isInteger(parsedWd) && parsedWd >= 0 && parsedWd <= 6 ? parsedWd : 1;
  }

  const args = {
    id,
    name,
    goal,
    freq,
    kind,
    time,
    date,
    weekday,
  };

  if (kind === 'custom') {
    const rawExec = payload.execution && typeof payload.execution === 'object' ? payload.execution : {};
    const fallbackModel =
      (typeof dsh?.getEffectiveConfig === 'function' && dsh.getEffectiveConfig()?.defaultAcpModel) ||
      DEFAULT_ACP_MODEL;
    const model = String(rawExec.model ?? payload.model ?? fallbackModel).trim();
    if (!model || !ACP_MODEL_ID_RE.test(model)) {
      throw makeHttpError(400, 'DSH 自定义计划必须指定合法的 execution.model');
    }

    const rawEffort = rawExec.effort !== undefined ? rawExec.effort : payload.effort;
    let effort = null;
    if (rawEffort !== undefined && rawEffort !== null && String(rawEffort).trim() !== '' && String(rawEffort).trim() !== 'none') {
      const cleanEffort = String(rawEffort).trim().toLowerCase();
      if (!VALID_EFFORTS.has(cleanEffort)) {
        throw makeHttpError(400, 'DSH 计划 execution.effort 仅支持 low / medium / high / xhigh 或 null');
      }
      effort = cleanEffort;
    }

    // Strict DSH schedule_model contract: ONLY { model, effort }
    args.execution = {
      model,
      effort,
    };
  }

  return args;
}

function requireLiveDshForNativeEngine(dsh) {
  if (!dsh || typeof dsh.isLiveReady !== 'function' || !dsh.isLiveReady()) {
    throw makeHttpError(
      400,
      'DSH 服务当前未连接或未配置 Token：请先在聊天室配置 DSH API Token，或改选「Kuro Hub 本地增强调度 (local)」引擎'
    );
  }
}

// =============================================================================
// Local Schedule Execution Engine
// =============================================================================

async function executeLocalScheduleRow({ db, dsh, dispatchRoomHook }, row, triggerNowMs = Date.now()) {
  ensureScheduleSchema(db);
  const runId = generateId('srun');
  const title = `[定时] ${row.name}`;
  const initialResolvedRoom =
    row.target_type === 'room_message' ? resolveScheduleExecutionRoom(db, row.room_id) : null;
  const targetRoomId =
    row.target_type === 'room_message' ? String(initialResolvedRoom?.id || '') : String(row.room_id || '');
  const unattendedPrompt = buildUnattendedSchedulePrompt(row.goal, { scheduleName: row.name });

  db.db
    .prepare(`
      INSERT INTO agent_chat_schedule_runs (
        id, schedule_id, title, started_at, finished_at, status,
        room_id, message_id, dsh_task_id, model, summary, error
      ) VALUES (?, ?, ?, ?, NULL, 'running', ?, '', '', ?, '', '')
    `)
    .run(runId, row.id, title, triggerNowMs, targetRoomId, row.model || '');

  db.db
    .prepare(
      'UPDATE agent_chat_schedules SET last_run_at = ?, last_status = ?, updated_at = ? WHERE id = ?'
    )
    .run(triggerNowMs, 'running', nowIso(triggerNowMs), row.id);

  try {
    let messageId = '';
    let dshTaskId = '';
    let usedModel = row.model || '';
    let summary = '';
    let effectiveRoomId = targetRoomId;
    let hookRes = null;

    if (typeof dispatchRoomHook === 'function') {
      hookRes = await dispatchRoomHook({
        schedule: mapLocalScheduleRow(row),
        runId,
        unattendedDirective: UNATTENDED_SCHEDULE_DIRECTIVE,
        unattendedPrompt,
      });
      messageId = String(hookRes?.messageId || '');
      dshTaskId = String(hookRes?.dshTaskId || '');
      usedModel = String(hookRes?.model || usedModel || '');
      summary = String(hookRes?.summary || `已通过聊天室钩子触发定时计划「${row.name}」`);
      if (hookRes?.roomId !== undefined) {
        effectiveRoomId = String(hookRes.roomId || '').trim();
      }
    } else if (row.target_type === 'room_message') {
      const resolvedRoomRole = resolveAndValidateScheduleRoomRole(db, {
        targetType: 'room_message',
        rawRoomId: row.room_id,
        rawRoleId: row.role_id,
        allowMissingRoomFallback: true,
      });
      effectiveRoomId = resolvedRoomRole.roomId;
      const { roleId, roomRow: resolvedRoomRow } = resolvedRoomRole;
      const tsUser = nowIso(triggerNowMs);
      const tsAgent = nowIso(triggerNowMs + 1);
      const hasValidRoom = Boolean(effectiveRoomId && resolvedRoomRow);
      const userMsgId = hasValidRoom ? generateId('msg') : '';
      const agentMsgId = hasValidRoom ? generateId('msg') : '';
      messageId = agentMsgId;

      if (hasValidRoom) {
        db.db
          .prepare(`
            INSERT INTO agent_chat_messages (
              id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
              content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
              dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
              usage_json, meta_json, created_at, updated_at
            ) VALUES (?, ?, 'user', 'scheduler', '定时调度器', ?, 1, ?, 'completed', '', 'null', 'schedule', ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
          `)
          .run(
            userMsgId,
            effectiveRoomId,
            roleId,
            row.goal,
            `定时计划「${row.name}」无人值守触发`,
            JSON.stringify({ scheduleId: row.id, runId, unattended: true }),
            tsUser,
            tsUser
          );
      }

      const liveReady = Boolean(dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady());
      let agentStatus = 'completed';
      let agentContent = '';

      if (liveReady) {
        const effModel = usedModel || dsh.getEffectiveConfig()?.defaultAcpModel || DEFAULT_ACP_MODEL;
        usedModel = effModel;
        const spec = isAcpModelId(effModel)
          ? buildAcpTaskSpec({
              role: { id: roleId, name: roleId },
              promptContext: `[定时任务: ${row.name}]\n\n${UNATTENDED_SCHEDULE_DIRECTIVE}`,
              userContent: row.goal,
              acpModelId: effModel,
              ttl: 900,
              effort: row.effort || 'medium',
            })
          : {
              role: roleId,
              prompt: unattendedPrompt.slice(0, 14000),
              ttl: 900,
            };
        const created = await dsh.createTask(spec, {
          idempotencyKey: makeIdempotencyKey(`sched-${row.id}`),
        });
        dshTaskId = String(created?.id || '');
        agentStatus = 'queued';
        agentContent = `定时任务「${row.name}」已进入无人值守后台执行（DSH 任务 ${dshTaskId || 'pending'}）…`;
        summary = agentContent;
      } else {
        usedModel = usedModel || DEFAULT_ACP_MODEL;
        agentStatus = 'completed';
        agentContent = `【定时巡检回执 · ${row.name}】已在本地调度引擎按无人值守模式自动完成：${row.goal.slice(0, 240)}`;
        summary = agentContent;
      }

      const scheduleDotReport = buildDotReportPayload({
        kind: 'schedule_report',
        title: row.name,
        source: 'schedule',
        sourceLabel: '定时巡检',
        severity: 'info',
        reason: '按计划自动执行（无人值守）',
        summary: agentContent,
        rawDetail: row.goal,
        occurredAt: tsAgent,
      });
      const finalAgentContent = liveReady ? agentContent : formatDotReportMarkdown(scheduleDotReport);
      if (!liveReady) {
        summary = finalAgentContent.slice(0, MAX_RUN_SUMMARY_CHARS);
      }

      if (hasValidRoom) {
        db.db
          .prepare(`
            INSERT INTO agent_chat_messages (
              id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
              content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
              dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
              usage_json, meta_json, created_at, updated_at
            ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, ?, 'null', 'schedule', ?, ?, 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
          `)
          .run(
            agentMsgId,
            effectiveRoomId,
            roleId,
            roleId,
            roleId,
            finalAgentContent,
            agentStatus,
            userMsgId,
            `定时计划「${row.name}」无人值守执行结果`,
            dshTaskId,
            JSON.stringify({
              scheduleId: row.id,
              runId,
              modelUsed: usedModel,
              scheduleName: row.name,
              unattended: true,
              dotReport: scheduleDotReport,
            }),
            tsAgent,
            tsAgent
          );
        emitAgentChatEvent('message_created', {
          roomId: effectiveRoomId,
          messageId: agentMsgId,
          senderType: 'agent',
          roleId,
          status: agentStatus,
          at: tsAgent,
        });
        emitAgentChatEvent('rooms_changed', {
          roomId: effectiveRoomId,
          action: 'schedule_message',
          at: tsAgent,
        });
      }
    } else {
      const liveReady = Boolean(dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady());
      if (liveReady) {
        let spec;
        if (row.target_type === 'dsh_team') {
          spec = {
            role: 'chief',
            team: true,
            review_mode: 'egm',
            prompt: unattendedPrompt.slice(0, 14000),
          };
        } else if (row.target_type === 'dsh_acp') {
          const acpModel = usedModel || dsh.getEffectiveConfig()?.defaultAcpModel || DEFAULT_ACP_MODEL;
          usedModel = acpModel;
          spec = buildAcpTaskSpec({
            promptContext: `[定时任务: ${row.name}]\n\n${UNATTENDED_SCHEDULE_DIRECTIVE}`,
            userContent: row.goal,
            acpModelId: acpModel,
            ttl: 900,
            effort: row.effort || 'medium',
          });
        } else {
          spec = {
            role: row.role_id || 'chief',
            prompt: unattendedPrompt.slice(0, 14000),
            ttl: 900,
          };
        }
        const created = await dsh.createTask(spec, {
          idempotencyKey: makeIdempotencyKey(`sched-${row.id}`),
        });
        dshTaskId = String(created?.id || '');
        summary = `已通过 ${row.target_type} 提交无人值守 DSH 任务 ${dshTaskId}`;
      } else {
        usedModel = usedModel || DEFAULT_ACP_MODEL;
        summary = `[Demo 本地调度] 已完成无人值守定时任务「${row.name}」（模式=${row.target_type}）：${row.goal.slice(0, 200)}`;
      }
    }

    const msgRow = messageId ? lookupLinkedMessageRow(db, messageId) : null;
    effectiveRoomId = String(
      msgRow?.room_id ||
        (hookRes?.roomId !== undefined ? hookRes.roomId : effectiveRoomId) ||
        ''
    ).trim();
    if (!dshTaskId && msgRow?.dsh_task_id) {
      dshTaskId = String(msgRow.dsh_task_id);
    }

    const msgStatusLower = String(msgRow?.status || '').trim().toLowerCase();
    const hookStatusLower = String(hookRes?.status || '').trim().toLowerCase();
    const interactivePause = detectInteractivePauseOnMessage(msgRow);
    const isAsyncExecuting =
      !interactivePause.isBlocked &&
      (ACTIVE_MSG_STATUSES.has(msgStatusLower) || ACTIVE_MSG_STATUSES.has(hookStatusLower));

    if (isAsyncExecuting) {
      const updatedAtNow = Date.now();
      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET finished_at = NULL, status = 'running', room_id = ?, message_id = ?, dsh_task_id = ?, model = ?, summary = ?
          WHERE id = ?
        `)
        .run(
          effectiveRoomId,
          messageId,
          dshTaskId,
          usedModel,
          summary.slice(0, MAX_RUN_SUMMARY_CHARS),
          runId
        );

      db.db
        .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
        .run('running', nowIso(updatedAtNow), row.id);
    } else {
      const finishedAt = Date.now();
      let finalStatus = TERMINAL_MSG_STATUSES.has(msgStatusLower)
        ? normalizeTerminalStatus(msgStatusLower)
        : 'completed';
      let persistedSummary = summary;
      const msgContent = String(msgRow?.content || '').trim();
      if (interactivePause.isBlocked) {
        finalStatus = 'completed';
        persistedSummary = formatUnattendedSettledContent(
          msgContent || summary,
          interactivePause.approvalSummary
        );
      } else if (finalStatus === 'completed' && msgContent.length > persistedSummary.length) {
        persistedSummary = msgContent;
      }

      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET finished_at = ?, status = ?, room_id = ?, message_id = ?, dsh_task_id = ?, model = ?, summary = ?
          WHERE id = ?
        `)
        .run(
          finishedAt,
          finalStatus,
          effectiveRoomId,
          messageId,
          dshTaskId,
          usedModel,
          persistedSummary.slice(0, MAX_RUN_SUMMARY_CHARS),
          runId
        );

      db.db
        .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
        .run(finalStatus, nowIso(finishedAt), row.id);

      if (finalStatus === 'completed' || finalStatus === 'failed') {
        emitAgentChatEvent('schedules_changed', {
          scheduleId: row.id,
          runId,
          status: finalStatus,
          unreadResultsCount: countUnreadScheduleResults(db),
          at: nowIso(finishedAt),
        });
      }
    }

    const savedRun = db.db
      .prepare('SELECT * FROM agent_chat_schedule_runs WHERE id = ?')
      .get(runId);
    const roomName = effectiveRoomId ? lookupSingleRoomName(db, effectiveRoomId) : '';
    return mapLocalRunRow(savedRun, { roomId: effectiveRoomId, roomName });
  } catch (err) {
    const finishedAt = Date.now();
    const errMsg = String(err?.message || err || '定时任务执行失败').slice(0, 2000);
    db.db
      .prepare(`
        UPDATE agent_chat_schedule_runs
        SET finished_at = ?, status = 'failed', error = ?
        WHERE id = ?
      `)
      .run(finishedAt, errMsg, runId);

    db.db
      .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
      .run('failed', nowIso(finishedAt), row.id);

    emitAgentChatEvent('schedules_changed', {
      scheduleId: row.id,
      runId,
      status: 'failed',
      unreadResultsCount: countUnreadScheduleResults(db),
      at: nowIso(finishedAt),
    });

    const savedRun = db.db
      .prepare('SELECT * FROM agent_chat_schedule_runs WHERE id = ?')
      .get(runId);
    const errRoomId = String(savedRun?.room_id || targetRoomId || '').trim();
    const errRoomName = errRoomId ? lookupSingleRoomName(db, errRoomId) : '';
    return mapLocalRunRow(savedRun, { roomId: errRoomId, roomName: errRoomName });
  }
}

// =============================================================================
// Unified Facade API (Used by REST Routes, HubScheduler & MCP Server)
// =============================================================================

export async function listUnifiedSchedules({ db, dsh, includeRemote = true } = {}) {
  ensureScheduleSchema(db);
  const localRows = db.db
    .prepare('SELECT * FROM agent_chat_schedules ORDER BY enabled DESC, created_at DESC')
    .all();
  const localItems = localRows.map(mapLocalScheduleRow).filter(Boolean);

  let dshItems = [];
  let dshSynced = false;
  let dshError = '';

  if (includeRemote && dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady()) {
    try {
      const remote = await dsh.desk('plans', {});
      const rawList = Array.isArray(remote?.plans)
        ? remote.plans
        : Array.isArray(remote)
          ? remote
          : [];
      dshItems = rawList.map(mapDshPlanItem).filter(Boolean);
      dshSynced = true;
    } catch (err) {
      dshSynced = false;
      dshError = String(err?.message || '同步 DSH 定时计划失败');
    }
  } else if (includeRemote) {
    dshSynced = false;
    dshError = dsh ? 'DSH 未配置在线连接，当前仅显示本地增强计划' : '';
  }

  const items = [...dshItems, ...localItems];
  reconcileAndAttachScheduleRunState(db, items);
  const unreadRunCountMap = getUnreadRunCountMap(db);
  let unreadResultsCount = 0;
  for (const item of items) {
    if (item && item.engine === 'local' && item.id) {
      const cnt = unreadRunCountMap.get(item.id) || 0;
      item.unreadRunCount = cnt;
      unreadResultsCount += cnt;
    } else if (item && typeof item === 'object') {
      item.unreadRunCount = 0;
    }
  }
  const enabledCount = items.filter((it) => it.enabled).length;

  return {
    items,
    dshSynced,
    dshError,
    unreadResultsCount,
    summary: {
      total: items.length,
      enabledCount,
      dshCount: dshItems.length,
      localCount: localItems.length,
      unreadResultsCount,
    },
  };
}

export async function saveUnifiedSchedule({ db, dsh }, payload = {}) {
  if (!payload || typeof payload !== 'object') {
    throw makeHttpError(400, '定时计划参数不能为空');
  }
  const engine = String(payload.engine || 'local').trim().toLowerCase();
  if (engine !== 'dsh' && engine !== 'local') {
    throw makeHttpError(400, 'engine 仅支持 "local" 或 "dsh"');
  }

  if (engine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const saveArgs = buildStrictDshPlanSaveArgs(payload, dsh);
    const res = await dsh.desk('plan-save', saveArgs, {
      idempotencyKey: makeIdempotencyKey('plan-save'),
    });
    const returnedPlan =
      res && typeof res === 'object' && res.plan
        ? mapDshPlanItem(res.plan)
        : res && typeof res === 'object' && res.id
          ? mapDshPlanItem({ ...saveArgs, enabled: true, finished: false, ...res })
          : mapDshPlanItem({ ...saveArgs, enabled: true, finished: false });
    return {
      ok: true,
      engine: 'dsh',
      schedule: returnedPlan,
      rawArgs: saveArgs,
      upstream: res,
    };
  }

  // Local enhanced schedule engine
  ensureScheduleSchema(db);
  const nowMs = payload.nowMs !== undefined ? Number(payload.nowMs) : Date.now();
  const ts = nowIso(nowMs);

  const isUpdate = Boolean(payload.id && String(payload.id).trim());
  const id = isUpdate ? sanitizeScheduleId(payload.id) : generateId('sched');
  const existing = isUpdate
    ? db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(id)
    : null;

  const name = String(payload.name ?? existing?.name ?? '').trim();
  if (!name || name.length > 80) {
    throw makeHttpError(400, '定时任务名称不能为空且不超过 80 个字符');
  }

  const goal = String(payload.goal ?? existing?.goal ?? '').trim();
  if (!goal || goal.length > 12000) {
    throw makeHttpError(400, '定时任务提示词 (goal) 不能为空且不超过 12000 个字符');
  }

  const scheduleType = String(
    payload.scheduleType ?? payload.schedule_type ?? payload.freq ?? existing?.schedule_type ?? 'daily'
  )
    .trim()
    .toLowerCase();
  if (!VALID_LOCAL_SCHEDULE_TYPES.has(scheduleType)) {
    throw makeHttpError(
      400,
      `无效的 scheduleType "${scheduleType}"，允许值: cron, interval, daily, weekdays, weekly, once`
    );
  }

  let cronExpr = String(payload.cronExpr ?? payload.cron_expr ?? existing?.cron_expr ?? '').trim();
  let intervalMinutes = Number(
    payload.intervalMinutes ?? payload.interval_minutes ?? existing?.interval_minutes ?? 0
  );
  const rawTime = payload.timeHm ?? payload.time_hm ?? payload.time ?? existing?.time_hm ?? '09:00';
  const timeHm = validateTimeHm(rawTime).str;
  let dateYmd = String(
    payload.dateYmd ?? payload.date_ymd ?? payload.date ?? existing?.date_ymd ?? ''
  ).trim();
  let weekday = Number(payload.weekday ?? existing?.weekday ?? 1);

  if (scheduleType === 'cron') {
    cronExpr = parseCronExpression(cronExpr).expr;
  } else if (scheduleType === 'interval') {
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 10080) {
      throw makeHttpError(400, 'intervalMinutes 必须为 1 ~ 10080 之间的整数（分钟）');
    }
  } else if (scheduleType === 'once') {
    dateYmd = validateDateYmd(dateYmd).str;
  } else if (scheduleType === 'weekly') {
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw makeHttpError(400, 'weekday 必须为 0 ~ 6 的整数（0=周日, 1=周一 ... 6=周六）');
    }
  }
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    weekday = 1;
  }
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 0) {
    intervalMinutes = 0;
  }

  const targetType = String(
    payload.targetType ?? payload.target_type ?? existing?.target_type ?? 'room_message'
  )
    .trim()
    .toLowerCase();
  if (!VALID_LOCAL_TARGET_TYPES.has(targetType)) {
    throw makeHttpError(
      400,
      'targetType 仅支持 room_message / dsh_role / dsh_team / dsh_acp'
    );
  }

  const rawRoomId = String(payload.roomId ?? payload.room_id ?? existing?.room_id ?? '').trim();
  const rawRoleId = String(payload.roleId ?? payload.role_id ?? existing?.role_id ?? '').trim();
  const { roomId, roleId } = resolveAndValidateScheduleRoomRole(db, {
    targetType,
    rawRoomId,
    rawRoleId,
    allowMissingRoomFallback: Boolean(existing),
  });

  const model = String(payload.model ?? existing?.model ?? '').trim();
  if (model && !ACP_MODEL_ID_RE.test(model)) {
    throw makeHttpError(400, 'model 格式无效');
  }

  const rawEffort = payload.effort !== undefined ? payload.effort : existing?.effort ?? 'medium';
  const effort = rawEffort ? String(rawEffort).trim().toLowerCase() : 'medium';
  if (effort && !VALID_EFFORTS.has(effort)) {
    throw makeHttpError(400, 'effort 仅支持 low / medium / high / xhigh');
  }

  const enabled =
    payload.enabled !== undefined ? (payload.enabled ? 1 : 0) : existing ? Number(existing.enabled) : 1;

  const computedNext = computeNextRunMs(
    {
      scheduleType,
      cronExpr,
      intervalMinutes,
      timeHm,
      dateYmd,
      weekday,
    },
    nowMs
  );

  if (scheduleType === 'once' && enabled === 1 && computedNext === null && !payload.allowPast) {
    throw makeHttpError(400, '单次执行时间必须晚于当前东八区时间');
  }

  const nextRunAt = enabled === 1 ? computedNext : null;
  const finished = scheduleType === 'once' && computedNext === null && !enabled ? Number(existing?.finished || 0) : 0;

  if (existing) {
    db.db
      .prepare(`
        UPDATE agent_chat_schedules
        SET name = ?, goal = ?, schedule_type = ?, cron_expr = ?, interval_minutes = ?,
            time_hm = ?, date_ymd = ?, weekday = ?, target_type = ?, room_id = ?,
            role_id = ?, model = ?, effort = ?, enabled = ?, finished = ?,
            next_run_at = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        name,
        goal,
        scheduleType,
        cronExpr,
        intervalMinutes,
        timeHm,
        dateYmd,
        weekday,
        targetType,
        roomId,
        roleId,
        model,
        effort,
        enabled,
        finished,
        nextRunAt,
        ts,
        id
      );
  } else {
    db.db
      .prepare(`
        INSERT INTO agent_chat_schedules (
          id, name, goal, schedule_type, cron_expr, interval_minutes,
          time_hm, date_ymd, weekday, target_type, room_id, role_id,
          model, effort, enabled, finished, next_run_at, last_run_at,
          last_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, '', ?, ?)
      `)
      .run(
        id,
        name,
        goal,
        scheduleType,
        cronExpr,
        intervalMinutes,
        timeHm,
        dateYmd,
        weekday,
        targetType,
        roomId,
        roleId,
        model,
        effort,
        enabled,
        nextRunAt,
        ts,
        ts
      );
  }

  const saved = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(id);
  const mappedSaved = mapLocalScheduleRow(saved);
  if (mappedSaved) reconcileAndAttachScheduleRunState(db, [mappedSaved]);
  return {
    ok: true,
    engine: 'local',
    schedule: mappedSaved,
  };
}

export async function toggleUnifiedSchedule({ db, dsh }, { engine = 'local', id, enabled } = {}) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const res = await dsh.desk(
      'plan-toggle',
      { id: cleanId },
      { idempotencyKey: makeIdempotencyKey('plan-toggle') }
    );
    return { ok: true, engine: 'dsh', id: cleanId, upstream: res };
  }

  ensureScheduleSchema(db);
  const row = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  if (!row) {
    throw makeHttpError(404, `本地定时任务不存在: ${cleanId}`);
  }

  const nowMs = Date.now();
  const nextEnabled =
    enabled !== undefined ? (enabled ? 1 : 0) : row.enabled ? 0 : 1;

  let nextRunAt = null;
  let nextFinished = Number(row.finished || 0);
  if (nextEnabled === 1) {
    nextRunAt = computeNextRunMs(row, nowMs);
    if (row.schedule_type === 'once' && nextRunAt === null) {
      throw makeHttpError(400, '单次计划设定时间已过，请先更新执行日期后再启用');
    }
    nextFinished = 0;
  }

  db.db
    .prepare(
      'UPDATE agent_chat_schedules SET enabled = ?, finished = ?, next_run_at = ?, updated_at = ? WHERE id = ?'
    )
    .run(nextEnabled, nextFinished, nextRunAt, nowIso(nowMs), cleanId);

  const updated = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  const mappedUpdated = mapLocalScheduleRow(updated);
  if (mappedUpdated) reconcileAndAttachScheduleRunState(db, [mappedUpdated]);
  return {
    ok: true,
    engine: 'local',
    schedule: mappedUpdated,
  };
}

export async function deleteUnifiedSchedule({ db, dsh }, { engine = 'local', id } = {}) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const res = await dsh.desk(
      'plan-delete',
      { id: cleanId },
      { idempotencyKey: makeIdempotencyKey('plan-delete') }
    );
    return { ok: true, engine: 'dsh', deleted: true, id: cleanId, upstream: res };
  }

  ensureScheduleSchema(db);
  const existing = db.db.prepare('SELECT id FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  if (!existing) {
    throw makeHttpError(404, `本地定时任务不存在: ${cleanId}`);
  }

  db.db.exec('BEGIN IMMEDIATE');
  try {
    db.db.prepare('DELETE FROM agent_chat_schedule_runs WHERE schedule_id = ?').run(cleanId);
    db.db.prepare('DELETE FROM agent_chat_schedules WHERE id = ?').run(cleanId);
    db.db.exec('COMMIT');
  } catch (err) {
    try {
      db.db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }

  return { ok: true, engine: 'local', deleted: true, id: cleanId };
}

export async function runUnifiedScheduleNow(
  { db, dsh, dispatchRoomHook },
  { engine = 'local', id } = {}
) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    // CRITICAL: DSH uses Idempotency-Key as desk_slots.slot PK, so every manual run MUST generate a unique key!
    const uniqueKey = `plan-run-${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}`;
    const res = await dsh.desk('plan-run', { id: cleanId }, { idempotencyKey: uniqueKey });
    return {
      ok: true,
      engine: 'dsh',
      id: cleanId,
      idempotencyKey: uniqueKey,
      upstream: res,
    };
  }

  ensureScheduleSchema(db);
  const row = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  if (!row) {
    throw makeHttpError(404, `本地定时任务不存在: ${cleanId}`);
  }

  const addedRunning = !_runningIds.has(cleanId);
  _runningIds.add(cleanId);
  let run;
  try {
    run = await executeLocalScheduleRow({ db, dsh, dispatchRoomHook }, row, Date.now());
  } finally {
    if (addedRunning) _runningIds.delete(cleanId);
  }
  return {
    ok: run.status !== 'failed',
    engine: 'local',
    id: cleanId,
    run,
  };
}

export async function listScheduleRuns(
  { db, dsh },
  { engine = 'local', id, before = '' } = {}
) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const cleanBefore = String(before ?? '').trim();
    const res = await dsh.desk('reports', {
      id: cleanId,
      ...(cleanBefore ? { before: cleanBefore } : {}),
    });
    return {
      engine: 'dsh',
      scheduleId: cleanId,
      items: Array.isArray(res?.items) ? res.items : [],
      before: res?.before ?? null,
    };
  }

  ensureScheduleSchema(db);
  const cleanBefore = String(before ?? '').trim();
  const beforeMs = cleanBefore && /^\d+$/.test(cleanBefore) ? Number(cleanBefore) : 0;

  const rows =
    beforeMs > 0
      ? db.db
          .prepare(
            'SELECT * FROM agent_chat_schedule_runs WHERE schedule_id = ? AND started_at < ? ORDER BY started_at DESC LIMIT 50'
          )
          .all(cleanId, beforeMs)
      : db.db
          .prepare(
            'SELECT * FROM agent_chat_schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT 50'
          )
          .all(cleanId);

  const roomNameMap = lookupRoomNameMap(
    db,
    rows.map((r) => r.room_id).filter(Boolean)
  );
  const items = rows.map((row, idx) => {
    const res = reconcileSingleRunRow(db, row, {
      roomNameMap,
      updateScheduleLastStatus: idx === 0 && beforeMs === 0,
    });
    return res.run;
  });
  const nextBefore = items.length === 50 ? String(items[items.length - 1].startedAt) : null;
  return {
    engine: 'local',
    scheduleId: cleanId,
    items,
    before: nextBefore,
  };
}

export async function getScheduleRunDetail(
  { db, dsh },
  { engine = 'local', reportId } = {}
) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanReportId = sanitizeScheduleId(reportId, '执行报告 ID');

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const detail = await dsh.desk('report', { id: cleanReportId });
    return {
      engine: 'dsh',
      report:
        detail && typeof detail === 'object'
          ? { ...detail, isUnattended: true }
          : detail,
    };
  }

  ensureScheduleSchema(db);
  const row = db.db
    .prepare('SELECT * FROM agent_chat_schedule_runs WHERE id = ?')
    .get(cleanReportId);
  if (!row) {
    throw makeHttpError(404, `执行记录不存在: ${cleanReportId}`);
  }
  const latestForSchedule = db.db
    .prepare(
      'SELECT id FROM agent_chat_schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT 1'
    )
    .get(row.schedule_id);
  const { run } = reconcileSingleRunRow(db, row, {
    updateScheduleLastStatus: Boolean(latestForSchedule && latestForSchedule.id === row.id),
  });

  // Always read full untruncated content & live traces even if the original room was deleted
  const msgRow = row.message_id ? lookupLinkedMessageRow(db, row.message_id) : null;
  const msgContent = String(msgRow?.content || '').trim();
  const runSummary = String(run.summary || '').trim();
  const fullContent =
    msgContent.length > runSummary.length && run.status !== 'failed'
      ? msgContent
      : runSummary || msgContent;

  const parsedTraces = safeParseJson(msgRow?.traces_json, []);
  const traces = Array.isArray(parsedTraces) ? parsedTraces : [];

  let schedRow = null;
  try {
    schedRow = row.schedule_id
      ? db.db
          .prepare('SELECT name, goal, role_id FROM agent_chat_schedules WHERE id = ?')
          .get(row.schedule_id)
      : null;
  } catch {
    schedRow = null;
  }

  return {
    engine: 'local',
    report: {
      ...run,
      summary: fullContent,
      answer: fullContent,
      traces,
      isUnattended: true,
      scheduleName: String(schedRow?.name || run.title || '').replace(/^\[定时\]\s*/, ''),
      scheduleGoal: String(schedRow?.goal || ''),
      roleId: String(schedRow?.role_id || ''),
    },
  };
}

export async function tickLocalSchedules({
  db,
  dsh,
  dispatchRoomHook,
  nowMs = Date.now(),
} = {}) {
  ensureScheduleSchema(db);
  // Reconcile any in-flight running schedule runs so completed/failed runs emit schedules_changed promptly
  try {
    const runningRows = db.db
      .prepare("SELECT * FROM agent_chat_schedule_runs WHERE status = 'running'")
      .all();
    for (const r of runningRows) {
      reconcileSingleRunRow(db, r, { nowMs, updateScheduleLastStatus: true });
    }
  } catch {
    // ignore background reconcile errors
  }

  const dueRows = db.db
    .prepare(
      'SELECT * FROM agent_chat_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC'
    )
    .all(nowMs);

  const triggered = [];
  const tasks = [];

  for (const row of dueRows) {
    if (_runningIds.has(row.id)) {
      continue;
    }
    _runningIds.add(row.id);

    // Advance next_run_at immediately before async execution to prevent duplicate triggers
    if (row.schedule_type === 'once') {
      db.db
        .prepare(
          'UPDATE agent_chat_schedules SET enabled = 0, finished = 1, next_run_at = NULL, updated_at = ? WHERE id = ?'
        )
        .run(nowIso(nowMs), row.id);
    } else {
      let nextRunAt = null;
      try {
        nextRunAt = computeNextRunMs(row, nowMs);
      } catch {
        nextRunAt = nowMs + 3600_000;
      }
      db.db
        .prepare('UPDATE agent_chat_schedules SET next_run_at = ?, updated_at = ? WHERE id = ?')
        .run(nextRunAt, nowIso(nowMs), row.id);
    }

    const p = executeLocalScheduleRow({ db, dsh, dispatchRoomHook }, row, nowMs)
      .then((run) => {
        triggered.push(run);
        return run;
      })
      .finally(() => {
        _runningIds.delete(row.id);
      });
    tasks.push(p);
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return {
    checkedAt: nowMs,
    dueCount: dueRows.length,
    triggeredCount: triggered.length,
    runs: triggered,
  };
}
