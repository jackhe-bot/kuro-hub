import crypto from 'node:crypto';
import { REPLY_MARKDOWN_FORMAT_PROMPT } from '../adapters/dsh.mjs';
import { generateId } from '../db.mjs';
import { emitAgentChatEvent } from './agent-chat-events.mjs';
import {
  buildDotReportPayload,
  buildNextStepSuggestions,
  cleanDotTitle,
  cleanHumanSummary,
  formatDotReportMarkdown,
  formatEmailNarrative,
  mapDotSourceLabel,
  normalizeSeverity,
  sanitizeNextStepSuggestions,
} from './dot-report.mjs';
import {
  classifyTriageLevel,
  ensureNotificationSchema,
  forkNotificationSession,
  listAssistantNotifications,
  resolveNotifications,
} from './assistant-notifications.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  ASSISTANT_ROOM_ID,
  KURO_SELF_EMAIL_SUBJECT_RE,
  buildProactivePromptContext,
  callLowCostTriageModel,
  checkOverdueOpenLoops,
  computeEmailFingerprint,
  ensureAssistantInboxRoom,
  ensureProactiveSchema,
  getProactiveConfig,
  isEmailIgnored,
  isInDndWindow,
  isKuroSelfGeneratedEmail,
  listConcerns,
  listProposals,
  recordIgnoredEmail,
  syncGmailInboxItemAction,
  updateOpenLoop,
} from './proactive-assistant.mjs';
import {
  ensureAgentChatSchema,
  serializeRoom,
  spawnOrReuseSubagent,
} from '../routes/agent-chat.mjs';

const initializedInboxDbs = new WeakSet();

const VALID_INBOX_ACTIONS = new Set([
  'done',
  'dismissed',
  'reopen',
  'snooze',
  'read',
  'unread',
  'mark_unread',
  'mark_read',
  'ignore_delete',
  'trash',
]);
const VALID_THREAD_ROLES = new Set(['user', 'assistant']);
const BUSY_MESSAGE_STATUSES = Object.freeze(['queued', 'running', 'streaming', 'pending', 'waiting_approval']);
const BUSY_SUBAGENT_STATES = Object.freeze(['queued', 'running', 'waiting_approval']);

const FEED_TRIAGE_RANK = Object.freeze({
  action_required: 4,
  alert: 3,
  notice: 2,
  briefing: 1,
});

function makeHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function toTimestampMs(raw) {
  if (!raw) return 0;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isStrictlyNewerTs(candidateTs, baselineTs) {
  if (!candidateTs) return false;
  if (!baselineTs) return true;
  const candMs = toTimestampMs(candidateTs);
  const baseMs = toTimestampMs(baselineTs);
  if (candMs > 0 && baseMs > 0) {
    return candMs > baseMs;
  }
  return String(candidateTs) > String(baselineTs);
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

function truncateText(text, maxLen = 80) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function splitRawRecords(rawDetail) {
  const text = String(rawDetail || '').trim();
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function shortSha1Hex(input, len = 12) {
  return crypto.createHash('sha1').update(String(input || '')).digest('hex').slice(0, len);
}

function stripGmailGroupNoise(text) {
  return String(text || '')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?/g, ' ')
    .replace(/\d{4}[-/]\d{1,2}[-/]\d{1,2}/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/gi, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeGmailEventItemKey(row) {
  if (!row || typeof row !== 'object') return '';
  const meta = parseJsonSafe(row.meta_json, {}) || {};
  const rawSummary = String(row.summary || '').trim();
  const narrative = formatEmailNarrative({
    from: meta?.from || meta?.sender || '',
    subject: meta?.subject || '',
    snippet: meta?.snippet || '',
    body: meta?.bodyExcerpt || '',
    rawSummary,
    date: meta?.receivedAt || row.created_at || '',
  });
  const rawEntityId = String(row.entity_id || '').trim();
  const gmailMessageId =
    String(meta?.gmailMessageId || '').trim() ||
    (rawEntityId && !/^\d+$/.test(rawEntityId) ? rawEntityId : '');
  const threadId = String(meta?.threadId || '').trim();
  const normalizedSubject = stripGmailGroupNoise(
    narrative.subject.replace(/^(?:(?:re|fwd|fw|回复|转发)\s*[:：]\s*)+/i, '')
  ).toLowerCase();
  const normalizedSender = String(
    narrative.senderDomain || narrative.senderEmail || narrative.senderReadable || ''
  )
    .trim()
    .toLowerCase();
  const groupSeed = threadId
    ? `thread:${threadId}`
    : gmailMessageId
      ? `msg:${gmailMessageId}`
      : `${normalizedSender}|${normalizedSubject || rawSummary.toLowerCase()}`;
  return `evt:gmail:${shortSha1Hex(groupSeed, 12)}`;
}

function extractGmailEventRecord(row, fallbackItem = null) {
  const meta = parseJsonSafe(row?.meta_json, {}) || {};
  const rawEntityId = String(row?.entity_id || '').trim();
  const gmailMessageId =
    String(meta.gmailMessageId || meta.messageId || '').trim() ||
    (rawEntityId && !/^\d+$/.test(rawEntityId) ? rawEntityId : '');
  const gmailUid =
    String(meta.gmailUid || meta.uid || meta.imapUid || '').trim() ||
    (rawEntityId && /^\d+$/.test(rawEntityId) ? rawEntityId : '');
  const dedupeKey =
    String(row?.dedupe_key || meta.dedupeKey || '').trim() ||
    (gmailUid ? `gmail:${gmailUid}` : gmailMessageId ? `gmail:${gmailMessageId}` : '');
  const from = String(meta.from || meta.sender || fallbackItem?.emailMeta?.from || fallbackItem?.sender || '').trim();
  const subject = String(meta.subject || fallbackItem?.emailMeta?.subject || fallbackItem?.title || '').trim();
  const date = String(meta.receivedAt || row?.created_at || fallbackItem?.createdAt || '').trim();
  const fingerprint =
    String(meta.fingerprint || '').trim() ||
    (from || subject || date ? computeEmailFingerprint({ from, subject, date }) : '');
  return {
    eventId: String(row?.id || '').trim(),
    gmailMessageId,
    gmailUid,
    dedupeKey,
    fingerprint,
    threadId: String(meta.threadId || '').trim(),
    from,
    subject,
    date,
  };
}

function collectGmailGroupEventRows(db, itemKey, item = null) {
  const matchedById = new Map();
  if (!db?.db) return [];

  const seedIdSet = new Set();
  if (Array.isArray(item?.eventIds)) {
    for (const id of item.eventIds) {
      const clean = String(id || '').trim();
      if (clean) seedIdSet.add(clean);
    }
  }
  if (item?.eventId) {
    const clean = String(item.eventId).trim();
    if (clean) seedIdSet.add(clean);
  }
  if (item?.meta?.eventId) {
    const clean = String(item.meta.eventId).trim();
    if (clean) seedIdSet.add(clean);
  }

  if (seedIdSet.size > 0) {
    try {
      const ids = [...seedIdSet];
      const ph = ids.map(() => '?').join(', ');
      const rows = db.db
        .prepare(
          `SELECT id, source, summary, dedupe_key, entity_id, meta_json, created_at, status
           FROM assistant_events
           WHERE id IN (${ph})`
        )
        .all(...ids);
      for (const r of rows) {
        if (r?.id) matchedById.set(String(r.id), r);
      }
    } catch {
      // ignore if assistant_events unavailable
    }
  }

  const targetThreadId = String(item?.emailMeta?.threadId || item?.meta?.threadId || '').trim();
  const targetDedupeKey = String(item?.emailMeta?.dedupeKey || '').trim();
  const matchByKey = String(itemKey || '').startsWith('evt:gmail:');

  if (matchByKey || targetThreadId || targetDedupeKey) {
    try {
      const candidateRows = db.db
        .prepare(
          `SELECT id, source, summary, dedupe_key, entity_id, meta_json, created_at, status
           FROM assistant_events
           WHERE source = 'gmail' AND status != 'ignored'
           ORDER BY created_at DESC
           LIMIT 500`
        )
        .all();
      for (const r of candidateRows) {
        const rid = String(r?.id || '').trim();
        if (!rid || matchedById.has(rid)) continue;
        const rMeta = parseJsonSafe(r.meta_json, {}) || {};
        const rThreadId = String(rMeta.threadId || '').trim();
        const rDedupeKey = String(r.dedupe_key || '').trim();
        if (
          (matchByKey && computeGmailEventItemKey(r) === itemKey) ||
          (targetThreadId && rThreadId && rThreadId === targetThreadId) ||
          (targetDedupeKey && rDedupeKey && rDedupeKey === targetDedupeKey)
        ) {
          matchedById.set(rid, r);
        }
      }
    } catch {
      // ignore
    }
  }

  return [...matchedById.values()];
}

function collectGmailSyncTargets(item, groupRows = []) {
  const targets = [];
  const seen = new Set();
  const pushTarget = (gmailMessageId, gmailUid) => {
    const cleanMsgId = String(gmailMessageId || '').trim();
    const cleanUid = String(gmailUid || '').trim();
    const idKey = cleanMsgId || cleanUid;
    if (!idKey || seen.has(idKey)) return;
    seen.add(idKey);
    targets.push({ gmailMessageId: cleanMsgId, gmailUid: cleanUid });
  };

  pushTarget(
    item?.gmailMessageId || item?.emailMeta?.gmailMessageId || '',
    item?.gmailUid || item?.emailMeta?.gmailUid || ''
  );
  for (const row of groupRows) {
    const rec = extractGmailEventRecord(row, item);
    pushTarget(rec.gmailMessageId, rec.gmailUid);
  }
  return targets;
}

async function syncGmailGroupAction(
  db,
  { action = 'mark_read', targets = [], gmailCaller = null, gmailCapabilities = null } = {}
) {
  const cleanAction = action === 'trash' ? 'ignore_delete' : action;
  const safeTargets = Array.isArray(targets)
    ? targets.filter((t) => String(t?.gmailMessageId || t?.gmailUid || '').trim())
    : [];

  if (safeTargets.length === 0) {
    try {
      return await syncGmailInboxItemAction(db, {
        action: cleanAction,
        gmailMessageId: '',
        gmailUid: '',
        gmailCaller,
        gmailCapabilities,
      });
    } catch (err) {
      return {
        attempted: false,
        ok: false,
        skipped: true,
        degraded: true,
        action: cleanAction,
        messageId: '',
        reason: `Gmail 远端同步异常（${err?.message || '未知错误'}），已在本地完成处理`,
      };
    }
  }

  const caps = gmailCapabilities || gmailCaller?.capabilities || null;
  const hasRemoteWriteCap =
    cleanAction === 'mark_read'
      ? Boolean(
          (caps && typeof caps === 'object' && String(caps.markReadTool || caps.mark_read || '').trim()) ||
            typeof gmailCaller?.markRead === 'function'
        )
      : cleanAction === 'ignore_delete'
        ? Boolean(
            (caps &&
              typeof caps === 'object' &&
              String(caps.trashTool || caps.trash || caps.ignore_delete || '').trim()) ||
              typeof gmailCaller?.trashMessage === 'function' ||
              typeof gmailCaller?.trash === 'function'
          )
        : false;

  const targetsToRun = hasRemoteWriteCap ? safeTargets : [safeTargets[0]];
  const results = [];
  for (const t of targetsToRun) {
    try {
      const res = await syncGmailInboxItemAction(db, {
        action: cleanAction,
        gmailMessageId: t.gmailMessageId,
        gmailUid: t.gmailUid,
        gmailCaller,
        gmailCapabilities,
      });
      results.push(res);
    } catch (err) {
      results.push({
        attempted: true,
        ok: false,
        degraded: true,
        action: cleanAction,
        messageId: String(t.gmailMessageId || t.gmailUid || ''),
        reason: `Gmail 远端同步异常（${err?.message || '未知错误'}），已在本地完成处理`,
      });
    }
  }

  if (results.length === 1) {
    return results[0];
  }

  const okCount = results.filter((r) => r?.ok).length;
  const anyAttempted = results.some((r) => r?.attempted);
  const allOk = okCount === results.length;
  const firstRes = results[0] || {};
  const firstErr = results.find((r) => !r?.ok);
  return {
    ...firstRes,
    attempted: anyAttempted,
    ok: allOk,
    degraded: !allOk,
    action: cleanAction,
    messageId: firstRes.messageId || String(safeTargets[0]?.gmailMessageId || safeTargets[0]?.gmailUid || ''),
    syncedCount: okCount,
    totalCount: results.length,
    reason: allOk ? firstRes.reason : firstErr?.reason || firstRes.reason,
  };
}

// =============================================================================
// 1. Schema (Idempotent)
// =============================================================================

export function ensureInboxSchema(db) {
  if (!db?.db) return;
  if (initializedInboxDbs.has(db.db)) return;

  db.db.exec(`
    CREATE TABLE IF NOT EXISTS inbox_item_threads (
      id TEXT PRIMARY KEY,
      item_key TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      model_used TEXT NOT NULL DEFAULT '',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_item_threads_key
      ON inbox_item_threads(item_key, created_at);

    CREATE TABLE IF NOT EXISTS inbox_item_state (
      item_key TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'pending',
      linked_room_id TEXT NOT NULL DEFAULT '',
      linked_todo_id TEXT NOT NULL DEFAULT '',
      meta_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_item_state_room
      ON inbox_item_state(linked_room_id);
    CREATE INDEX IF NOT EXISTS idx_inbox_item_state_todo
      ON inbox_item_state(linked_todo_id);
  `);

  try {
    const cols = new Set(
      db.db.prepare('PRAGMA table_info(inbox_item_state)').all().map((c) => String(c.name || ''))
    );
    if (!cols.has('linked_room_id')) {
      db.db.exec("ALTER TABLE inbox_item_state ADD COLUMN linked_room_id TEXT NOT NULL DEFAULT ''");
    }
    if (!cols.has('linked_todo_id')) {
      db.db.exec("ALTER TABLE inbox_item_state ADD COLUMN linked_todo_id TEXT NOT NULL DEFAULT ''");
    }
    if (!cols.has('meta_json')) {
      db.db.exec("ALTER TABLE inbox_item_state ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'");
    }
  } catch {
    // ignore if table just created
  }

  initializedInboxDbs.add(db.db);
}

// =============================================================================
// 1b. Linked Tracking Session State & Completion Gate Helpers
// =============================================================================

export function getLinkedSessionTaskState(db, roomId) {
  const cleanRoomId = String(roomId || '').trim();
  if (!db?.db || !cleanRoomId) {
    return {
      roomId: cleanRoomId,
      exists: false,
      archived: false,
      isBusy: false,
      runningMsgCount: 0,
      runningSubagentCount: 0,
      canComplete: true,
      blockReason: '',
    };
  }

  let room = null;
  try {
    room = db.db
      .prepare('SELECT id, archived FROM agent_chat_rooms WHERE id = ?')
      .get(cleanRoomId);
  } catch {
    room = null;
  }

  if (!room) {
    return {
      roomId: cleanRoomId,
      exists: false,
      archived: false,
      isBusy: false,
      runningMsgCount: 0,
      runningSubagentCount: 0,
      canComplete: true,
      blockReason: '',
    };
  }

  let runningMsgCount = 0;
  try {
    const msgPh = BUSY_MESSAGE_STATUSES.map(() => '?').join(', ');
    runningMsgCount =
      Number(
        db.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM agent_chat_messages
             WHERE room_id = ? AND status IN (${msgPh})`
          )
          .get(cleanRoomId, ...BUSY_MESSAGE_STATUSES)?.cnt
      ) || 0;
  } catch {
    runningMsgCount = 0;
  }

  let runningSubagentCount = 0;
  try {
    const subPh = BUSY_SUBAGENT_STATES.map(() => '?').join(', ');
    runningSubagentCount =
      Number(
        db.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM agent_chat_rooms
             WHERE parent_room_id = ? AND kind = 'subagent' AND archived = 0
               AND subagent_state IN (${subPh})`
          )
          .get(cleanRoomId, ...BUSY_SUBAGENT_STATES)?.cnt
      ) || 0;
  } catch {
    runningSubagentCount = 0;
  }

  const isBusy = runningMsgCount > 0 || runningSubagentCount > 0;
  const archived = Boolean(room.archived);

  return {
    roomId: cleanRoomId,
    exists: true,
    archived,
    isBusy,
    runningMsgCount,
    runningSubagentCount,
    canComplete: !isBusy,
    blockReason: isBusy
      ? '关联的总助理追踪会话仍有任务在执行或待审批，结束后才可标记完成'
      : '',
  };
}

function archiveLinkedTrackingSession(db, roomId, ts) {
  const cleanRoomId = String(roomId || '').trim();
  if (!db?.db || !cleanRoomId) return [];

  const archivedRoomIds = [];
  let roomCols = new Set();
  try {
    roomCols = new Set(
      db.db.prepare('PRAGMA table_info(agent_chat_rooms)').all().map((c) => String(c.name || ''))
    );
  } catch {
    // ignore
  }
  const hasSettled = roomCols.has('settled');

  try {
    const mainRow = db.db
      .prepare('SELECT id, archived FROM agent_chat_rooms WHERE id = ?')
      .get(cleanRoomId);
    if (mainRow) {
      if (hasSettled) {
        db.db
          .prepare('UPDATE agent_chat_rooms SET archived = 1, settled = 0, updated_at = ? WHERE id = ?')
          .run(ts, cleanRoomId);
      } else {
        db.db
          .prepare('UPDATE agent_chat_rooms SET archived = 1, updated_at = ? WHERE id = ?')
          .run(ts, cleanRoomId);
      }
      archivedRoomIds.push(cleanRoomId);
    }

    const subRows = db.db
      .prepare(
        "SELECT id FROM agent_chat_rooms WHERE parent_room_id = ? AND kind = 'subagent' AND archived = 0"
      )
      .all(cleanRoomId);
    if (subRows.length > 0) {
      if (hasSettled) {
        db.db
          .prepare(
            "UPDATE agent_chat_rooms SET archived = 1, settled = 0, updated_at = ? WHERE parent_room_id = ? AND kind = 'subagent' AND archived = 0"
          )
          .run(ts, cleanRoomId);
      } else {
        db.db
          .prepare(
            "UPDATE agent_chat_rooms SET archived = 1, updated_at = ? WHERE parent_room_id = ? AND kind = 'subagent' AND archived = 0"
          )
          .run(ts, cleanRoomId);
      }
      for (const sr of subRows) {
        if (sr?.id) archivedRoomIds.push(String(sr.id));
      }
    }
  } catch {
    // ignore if rooms table unavailable
  }

  if (archivedRoomIds.length > 0) {
    try {
      emitAgentChatEvent('room_updated', {
        roomId: cleanRoomId,
        action: 'archived',
        archived: true,
        settled: false,
        at: ts,
      });
      emitAgentChatEvent('rooms_changed', {
        roomId: cleanRoomId,
        archivedRoomIds,
        action: 'inbox_task_archived',
        at: ts,
      });
    } catch {
      // non-fatal
    }
  }

  return archivedRoomIds;
}

export function deleteLinkedTrackingResources(
  db,
  { itemKey = '', linkedRoomId = '', linkedTodoId = '', investigations = [], ts = '' } = {}
) {
  if (!db?.db) {
    return { deletedRoomIds: [], deletedTodoIds: [] };
  }

  const effectiveTs = String(ts || '').trim() || nowIso();
  const cleanItemKey = String(itemKey || '').trim();
  const cleanLinkedRoomId = String(linkedRoomId || '').trim();
  const cleanLinkedTodoId = String(linkedTodoId || '').trim();

  const isProtectedRoomId = (rid) =>
    !rid ||
    rid === 'room-assistant-main' ||
    rid === 'room-chief-inbox' ||
    rid === ASSISTANT_ROOM_ID ||
    rid === ASSISTANT_INBOX_ROOM_ID;

  const isSafeDeletableRoom = (row) => {
    if (!row?.id) return false;
    const rid = String(row.id).trim();
    if (isProtectedRoomId(rid)) return false;
    const kind = String(row.kind || '').trim();
    const origin = String(row.origin || '').trim();
    const sessionGroupId = String(row.session_group_id || '').trim();
    return (
      origin === 'inbox_task' ||
      origin === 'inbox_investigation' ||
      sessionGroupId === ASSISTANT_INBOX_ROOM_ID ||
      kind === 'subagent'
    );
  };

  const roomIdSet = new Set();

  // 1. Collect linkedRoomId (only if safe inbox/subagent room) and its child subagents
  if (cleanLinkedRoomId && !isProtectedRoomId(cleanLinkedRoomId)) {
    try {
      const linkedRow = db.db
        .prepare('SELECT id, kind, origin, session_group_id FROM agent_chat_rooms WHERE id = ?')
        .get(cleanLinkedRoomId);
      if (isSafeDeletableRoom(linkedRow)) {
        roomIdSet.add(cleanLinkedRoomId);
        const childRows = db.db
          .prepare("SELECT id FROM agent_chat_rooms WHERE parent_room_id = ? AND kind = 'subagent'")
          .all(cleanLinkedRoomId);
        for (const cr of childRows) {
          const cid = String(cr?.id || '').trim();
          if (cid && !isProtectedRoomId(cid)) {
            roomIdSet.add(cid);
          }
        }
      }
    } catch {
      // ignore if rooms table unavailable
    }
  }

  // 2. Collect investigation rooms provided from pre-action feed item
  if (Array.isArray(investigations)) {
    for (const inv of investigations) {
      const invRoomId = String(inv?.roomId || inv?.id || '').trim();
      if (!invRoomId || isProtectedRoomId(invRoomId) || roomIdSet.has(invRoomId)) continue;
      try {
        const invRow = db.db
          .prepare('SELECT id, kind, origin, session_group_id FROM agent_chat_rooms WHERE id = ?')
          .get(invRoomId);
        if (isSafeDeletableRoom(invRow)) {
          roomIdSet.add(invRoomId);
        }
      } catch {
        // ignore
      }
    }
  }

  // 3. Collect investigation rooms directly from DB matching [inbox:<itemKey>]
  if (cleanItemKey) {
    try {
      const markerLike = `%[inbox:${cleanItemKey}]%`;
      const invRows = db.db
        .prepare(
          `SELECT id FROM agent_chat_rooms
           WHERE kind = 'subagent'
             AND (origin = 'inbox_investigation' OR parent_room_id = ?)
             AND (subagent_summary LIKE ? OR description LIKE ?)`
        )
        .all(ASSISTANT_INBOX_ROOM_ID, markerLike, markerLike);
      for (const ir of invRows) {
        const irId = String(ir?.id || '').trim();
        if (irId && !isProtectedRoomId(irId)) {
          roomIdSet.add(irId);
        }
      }
    } catch {
      // ignore
    }
  }

  const roomIdsToDelete = [...roomIdSet];
  const deletedRoomIds = [];
  const deletedTodoIdSet = new Set();

  for (const rid of roomIdsToDelete) {
    try {
      // 1. Cancel any running/queued messages first
      try {
        db.db
          .prepare(
            "UPDATE agent_chat_messages SET status = 'cancelled', updated_at = ? WHERE room_id = ? AND status IN ('running', 'queued')"
          )
          .run(effectiveTs, rid);
      } catch {
        // ignore
      }

      // 2. Collect and delete todos for this room
      try {
        const todoRows = db.db
          .prepare('SELECT id FROM agent_chat_todos WHERE room_id = ?')
          .all(rid);
        for (const tr of todoRows) {
          const tid = String(tr?.id || '').trim();
          if (tid) deletedTodoIdSet.add(tid);
        }
        db.db.prepare('DELETE FROM agent_chat_todos WHERE room_id = ?').run(rid);
      } catch {
        // ignore if todos table unavailable
      }

      // 3. Delete messages for this room
      try {
        db.db.prepare('DELETE FROM agent_chat_messages WHERE room_id = ?').run(rid);
      } catch {
        // ignore
      }

      // 4. Delete artifacts and role contexts if tables exist
      try {
        db.db.prepare('DELETE FROM agent_chat_artifacts WHERE room_id = ?').run(rid);
      } catch {
        // ignore if table absent in minimal DBs
      }
      try {
        db.db.prepare('DELETE FROM agent_chat_role_contexts WHERE room_id = ?').run(rid);
      } catch {
        // ignore if table absent in minimal DBs
      }

      // 5. Delete the room
      const delRes = db.db.prepare('DELETE FROM agent_chat_rooms WHERE id = ?').run(rid);
      if (Number(delRes?.changes || 0) > 0) {
        deletedRoomIds.push(rid);
      }
    } catch {
      // ignore room deletion errors
    }
  }

  // Delete linkedTodoId if set and not yet deleted
  if (cleanLinkedTodoId && !deletedTodoIdSet.has(cleanLinkedTodoId)) {
    try {
      const delTodoRes = db.db
        .prepare('DELETE FROM agent_chat_todos WHERE id = ?')
        .run(cleanLinkedTodoId);
      if (Number(delTodoRes?.changes || 0) > 0) {
        deletedTodoIdSet.add(cleanLinkedTodoId);
      }
    } catch {
      // ignore
    }
  }

  const deletedTodoIds = [...deletedTodoIdSet];

  if (deletedRoomIds.length > 0 || deletedTodoIds.length > 0) {
    try {
      if (deletedRoomIds.length > 0) {
        for (const deletedId of deletedRoomIds) {
          emitAgentChatEvent('room_deleted', {
            roomId: deletedId,
            action: 'deleted',
            source: 'inbox_task_deleted',
            at: effectiveTs,
          });
        }
        emitAgentChatEvent('rooms_changed', {
          roomId: cleanLinkedRoomId || deletedRoomIds[0],
          deletedRoomIds,
          action: 'inbox_task_deleted',
          at: effectiveTs,
        });
      }
      if (deletedTodoIds.length > 0) {
        emitAgentChatEvent('todos_updated', {
          roomId: cleanLinkedRoomId || deletedRoomIds[0] || '',
          deletedTodoIds,
          action: 'inbox_task_deleted',
          at: effectiveTs,
        });
      }
    } catch {
      // non-fatal
    }
  }

  return { deletedRoomIds, deletedTodoIds };
}

export function checkCanCompleteTodo(db, roomId, todoId = '') {
  ensureInboxSchema(db);
  const cleanRoomId = String(roomId || '').trim();
  const cleanTodoId = String(todoId || '').trim();
  const sessionState = getLinkedSessionTaskState(db, cleanRoomId);

  let linkedItemKey = '';
  if (db?.db && (cleanTodoId || cleanRoomId)) {
    try {
      const row = cleanTodoId
        ? db.db
            .prepare(
              'SELECT item_key FROM inbox_item_state WHERE linked_todo_id = ? OR linked_room_id = ? LIMIT 1'
            )
            .get(cleanTodoId, cleanRoomId)
        : db.db
            .prepare('SELECT item_key FROM inbox_item_state WHERE linked_room_id = ? LIMIT 1')
            .get(cleanRoomId);
      if (row?.item_key) linkedItemKey = String(row.item_key);
    } catch {
      // ignore
    }
  }

  return {
    canComplete: sessionState.canComplete,
    isBusy: sessionState.isBusy,
    blockReason: sessionState.blockReason,
    linkedItemKey,
    sessionState,
  };
}

export function completeInboxTaskByTodo(db, roomId, todoId, { actor = 'admin' } = {}) {
  ensureProactiveSchema(db);
  ensureNotificationSchema(db);
  ensureInboxSchema(db);
  ensureAgentChatSchema(db);

  const cleanRoomId = String(roomId || '').trim();
  const cleanTodoId = String(todoId || '').trim();
  if (!cleanRoomId) {
    throw makeHttpError(400, '缺少会话 roomId');
  }

  const sessionState = getLinkedSessionTaskState(db, cleanRoomId);
  if (sessionState.isBusy) {
    throw makeHttpError(
      409,
      '关联的小黑追踪会话仍有任务在执行中，请等会话任务结束后再标记完成',
      {
        roomId: cleanRoomId,
        todoId: cleanTodoId,
        linkedSession: sessionState,
      }
    );
  }

  const ts = nowIso();
  if (cleanTodoId) {
    try {
      db.db
        .prepare("UPDATE agent_chat_todos SET status = 'done', updated_at = ? WHERE id = ? AND room_id = ?")
        .run(ts, cleanTodoId, cleanRoomId);
    } catch {
      // ignore
    }
  }

  let linkedRows = [];
  try {
    linkedRows = cleanTodoId
      ? db.db
          .prepare('SELECT * FROM inbox_item_state WHERE linked_todo_id = ? OR linked_room_id = ?')
          .all(cleanTodoId, cleanRoomId)
      : db.db
          .prepare('SELECT * FROM inbox_item_state WHERE linked_room_id = ?')
          .all(cleanRoomId);
  } catch {
    linkedRows = [];
  }

  const linkedItemKeys = [...new Set(linkedRows.map((r) => String(r.item_key || '')).filter(Boolean))];
  if (linkedItemKeys.length > 0) {
    const updStateStmt = db.db.prepare(
      "UPDATE inbox_item_state SET status = 'done', updated_at = ? WHERE item_key = ?"
    );
    for (const k of linkedItemKeys) {
      updStateStmt.run(ts, k);
    }
    resolveNotifications(db, { keys: linkedItemKeys, resolution: 'done' });
    syncInboxMessageStatesForKeys(db, linkedItemKeys, 'done', ts);
  }

  const archivedRoomIds = archiveLinkedTrackingSession(db, cleanRoomId, ts);

  try {
    emitAgentChatEvent('todos_updated', { roomId: cleanRoomId, todoId: cleanTodoId, at: ts });
    if (linkedItemKeys.length > 0) {
      emitAgentChatEvent('notifications_updated', {
        action: 'done',
        keys: linkedItemKeys,
        roomId: cleanRoomId,
        archivedRoomIds,
        actor,
        at: ts,
      });
    }
  } catch {
    // non-fatal
  }

  return {
    ok: true,
    roomId: cleanRoomId,
    todoId: cleanTodoId,
    linkedItemKeys,
    archivedRoomIds,
  };
}

// =============================================================================
// 2. Panel Route Inference
// =============================================================================

const PVE_ROUTE_RE =
  /\b(?:pve|proxmox|vm|qemu|lxc|vzdump|smart|nvme|zfs|disk)\b|磁盘|硬盘|宿主机|虚拟机|存储池|备份任务/i;
const MESH_ROUTE_RE =
  /\b(?:mesh|headscale|tailscale|wireguard|derp|tsnet|magicdns)\b|组网|隧道节点/i;
const OPENLUCKY_ROUTE_RE =
  /\b(?:openlucky|lucky|ddns|stun)\b|反代规则|端口转发/i;
const LOGS_ROUTE_RE =
  /\b(?:waf|403|429|500|502|503|504|access|sql\s*注入|xss|ddos|nginx|caddy|gateway|http[-_\s]?[45]\d{2})\b|攻击|拦截|异常日志|访问日志|反代|网关错误|证书|超时/i;
const VPS_SUB_ROUTE_RE =
  /\b(?:vps|sub|subscription|xray|sing-?box|clash|mihomo)\b|机场|节点订阅|流量套餐|探针/i;
const NOTES_ROUTE_RE = /随手记|笔记/i;
const LEDGER_ROUTE_RE = /账单|记账|扣费|大额支出|消费明细|流水/i;

export function inferInboxPanelRoute(item) {
  if (!item || typeof item !== 'object') return null;

  const source = String(item.source || '').trim().toLowerCase();
  if (source === 'ledger') {
    return { view: 'ledger', label: '前往记账本 ↗' };
  }
  if (source === 'notes') {
    return { view: 'notes', label: '前往随手记 ↗' };
  }

  const parts = [
    item.title,
    item.summary,
    item.rawDetail,
    item.sender,
    item.reason,
    item.dotReport?.title,
    item.dotReport?.headline,
    item.dotReport?.target,
    ...(Array.isArray(item.rawRecords) ? item.rawRecords : []),
  ];
  const text = parts.filter(Boolean).join(' ');

  if (PVE_ROUTE_RE.test(text)) {
    return { view: 'pve', label: '前往 PVE 节点 ↗' };
  }
  if (MESH_ROUTE_RE.test(text)) {
    return { view: 'mesh', label: '前往组网面板 ↗' };
  }
  if (OPENLUCKY_ROUTE_RE.test(text)) {
    return { view: 'openlucky', label: '前往 OpenLucky ↗' };
  }
  if (LOGS_ROUTE_RE.test(text)) {
    return { view: 'logs', label: '前往异常与日志 ↗' };
  }
  if (VPS_SUB_ROUTE_RE.test(text)) {
    return { view: 'vps-sub', label: '前往 VPS 与订阅 ↗' };
  }

  if (source === 'infra') {
    return { view: 'logs', label: '前往异常与日志 ↗' };
  }
  if (source !== 'gmail' && source !== 'briefing') {
    if (NOTES_ROUTE_RE.test(text)) {
      return { view: 'notes', label: '前往随手记 ↗' };
    }
    if (LEDGER_ROUTE_RE.test(text)) {
      return { view: 'ledger', label: '前往记账本 ↗' };
    }
  }

  return null;
}

// =============================================================================
// 3. Per-Item Inline Q&A Thread CRUD
// =============================================================================

function mapThreadRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    itemKey: row.item_key,
    role: row.role,
    content: row.content,
    modelUsed: row.model_used || '',
    meta: parseJsonSafe(row.meta_json, {}),
    createdAt: row.created_at,
  };
}

export function getInboxItemThread(db, itemKey, { limit = 20 } = {}) {
  ensureInboxSchema(db);
  const cleanKey = String(itemKey || '').trim();
  if (!db?.db || !cleanKey) return [];
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(String(limit ?? 20), 10) || 20));
  const rows = db.db
    .prepare(
      `SELECT * FROM inbox_item_threads
       WHERE item_key = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(cleanKey, safeLimit);
  return rows.reverse().map(mapThreadRow);
}

export function appendInboxThreadMessage(db, entry = {}) {
  ensureInboxSchema(db);
  if (!db?.db) {
    throw makeHttpError(500, '数据库未就绪');
  }
  const itemKey = String(entry.itemKey ?? entry.item_key ?? '').trim();
  if (!itemKey) {
    throw makeHttpError(400, '缺少收件箱条目 key');
  }
  const role = String(entry.role || 'user').trim().toLowerCase();
  if (!VALID_THREAD_ROLES.has(role)) {
    throw makeHttpError(400, '无效的线程消息角色，仅支持 user / assistant');
  }
  const content = String(entry.content ?? '').trim();
  if (!content) {
    throw makeHttpError(400, '消息内容不能为空');
  }
  const id = String(entry.id || generateId('ith')).trim();
  const modelUsed = String(entry.modelUsed ?? entry.model_used ?? '').trim().slice(0, 128);
  const meta = entry.meta && typeof entry.meta === 'object' ? entry.meta : {};
  const createdAt = String(entry.createdAt ?? entry.created_at ?? '').trim() || nowIso();

  db.db
    .prepare(
      `INSERT INTO inbox_item_threads (id, item_key, role, content, model_used, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, itemKey, role, content, modelUsed, JSON.stringify(meta), createdAt);

  return mapThreadRow(db.db.prepare('SELECT * FROM inbox_item_threads WHERE id = ?').get(id));
}

// =============================================================================
// 4. Unified Inbox Feed Aggregator
// =============================================================================

function extractInboxTagFromText(text) {
  const m = String(text || '').match(/\[inbox:([^\]]+)\]/);
  return m ? String(m[1] || '').trim() : '';
}

function loadInboxSubagents(db) {
  if (!db?.db) return [];
  try {
    const rows = db.db
      .prepare(
        `SELECT id, name, description, default_role_id, subagent_state, subagent_summary,
                model_override, updated_at, created_at
         FROM agent_chat_rooms
         WHERE kind = 'subagent' AND parent_room_id = ? AND archived = 0
         ORDER BY CASE subagent_state WHEN 'running' THEN 0 ELSE 1 END,
                  updated_at DESC, rowid DESC
         LIMIT 50`
      )
      .all(ASSISTANT_INBOX_ROOM_ID);

    return rows.map((r) => {
      const summary = String(r.subagent_summary || '').trim();
      const description = String(r.description || '').trim();
      const name = String(r.name || '').trim();
      const itemKey =
        extractInboxTagFromText(summary) ||
        extractInboxTagFromText(description) ||
        extractInboxTagFromText(name);
      return {
        roomId: r.id,
        name,
        roleId: r.default_role_id || 'researcher',
        state: String(r.subagent_state || 'standby').trim() || 'standby',
        summary,
        description,
        modelOverride: String(r.model_override || '').trim(),
        itemKey,
        updatedAt: String(r.updated_at || r.created_at || ''),
      };
    });
  } catch {
    return [];
  }
}

function loadThreadBuckets(db) {
  const counts = new Map();
  const threads = new Map();
  if (!db?.db) return { counts, threads };

  try {
    const countRows = db.db
      .prepare('SELECT item_key, COUNT(*) AS cnt FROM inbox_item_threads GROUP BY item_key')
      .all();
    for (const r of countRows) {
      if (r?.item_key) counts.set(String(r.item_key), Number(r.cnt) || 0);
    }

    const msgRows = db.db
      .prepare(
        `SELECT * FROM inbox_item_threads
         ORDER BY created_at DESC, rowid DESC
         LIMIT 800`
      )
      .all();
    for (const r of msgRows) {
      const k = String(r.item_key || '');
      if (!k) continue;
      let list = threads.get(k);
      if (!list) {
        list = [];
        threads.set(k, list);
      }
      if (list.length < 20) {
        list.push(mapThreadRow(r));
      }
    }
    for (const [k, list] of threads.entries()) {
      threads.set(k, list.reverse());
    }
  } catch {
    // ignore if table unavailable
  }

  return { counts, threads };
}

function deriveStatusFromDotItemStates(dotReport, states) {
  if (!states || typeof states !== 'object') return '';
  const cardState = String(states.__card__?.status || '').trim().toLowerCase();
  if (cardState === 'done' || cardState === 'dismissed') {
    return cardState;
  }
  const items = Array.isArray(dotReport?.items) ? dotReport.items : [];
  if (items.length > 0) {
    const keys = items.map((it) => String(it?.itemKey || '').trim()).filter(Boolean);
    if (
      keys.length > 0 &&
      keys.every((k) => states[k]?.status === 'done' || states[k]?.status === 'dismissed')
    ) {
      const allDismissed = keys.every((k) => states[k]?.status === 'dismissed');
      return allDismissed ? 'dismissed' : 'done';
    }
  }
  return '';
}

function resolveNotificationStateEntry(st) {
  let resolvedStatus = String(st?.resolved_status || '').trim().toLowerCase();
  let resolvedAt = String(st?.resolved_at || '').trim();
  if (!resolvedStatus && st?.dismissed_at) {
    resolvedStatus = 'dismissed';
    resolvedAt = String(st.dismissed_at).trim();
  }
  if (resolvedStatus !== 'done' && resolvedStatus !== 'dismissed') {
    resolvedStatus = '';
    resolvedAt = '';
  }
  return {
    resolvedStatus,
    resolvedAt,
    readAt: String(st?.read_at || '').trim(),
  };
}

function findMatchingEventNotificationItem(itemsByKey, msgMeta, eventRow) {
  const source = String(eventRow?.source || msgMeta?.source || '').trim().toLowerCase();
  const needleText = String(eventRow?.summary || msgMeta?.dotReport?.title || '').trim().toLowerCase();
  const candidates = [];
  for (const item of itemsByKey.values()) {
    if (item.kind !== 'event') continue;
    if (source && item.source !== source) continue;
    candidates.push(item);
  }
  if (candidates.length === 0) return null;
  if (needleText) {
    const exact = candidates.find((c) => {
      const hay = `${c.title} ${c.summary} ${c.rawDetail}`.toLowerCase();
      return (
        hay.includes(needleText.slice(0, 28)) ||
        (c.title && needleText.includes(c.title.toLowerCase().slice(0, 20)))
      );
    });
    if (exact) return exact;
  }
  return candidates.length === 1 ? candidates[0] : null;
}

export function buildUnifiedInboxFeed(db, { includeResolved = true, limit = 100 } = {}) {
  ensureProactiveSchema(db);
  ensureNotificationSchema(db);
  ensureInboxSchema(db);
  ensureAgentChatSchema(db);
  ensureAssistantInboxRoom(db);

  if (!db?.db) {
    return {
      ok: true,
      items: [],
      counts: {
        all: 0,
        inboxAll: 0,
        unread: 0,
        mail: 0,
        archived: 0,
        pending: 0,
        inProgress: 0,
        actionRequired: 0,
        alert: 0,
        notice: 0,
        briefing: 0,
        done: 0,
      },
      overview: {
        latestBriefing: null,
        briefingsEnabled: false,
        activeSubagents: [],
        proactiveConfig: null,
        activeConcernsCount: 0,
        dndActive: false,
      },
    };
  }

  try {
    checkOverdueOpenLoops(db);
  } catch {
    // non-fatal
  }

  const safeLimit = Math.min(200, Math.max(1, Number.parseInt(String(limit ?? 100), 10) || 100));

  // Load persisted notification states
  const stateMap = new Map();
  try {
    const stateRows = db.db.prepare('SELECT * FROM assistant_notification_state').all();
    for (const st of stateRows) {
      if (st?.item_key) stateMap.set(String(st.item_key), st);
    }
  } catch {
    // ignore
  }

  // Load persisted inbox task tracking states (inbox_item_state)
  const taskStateMap = new Map();
  try {
    const taskRows = db.db.prepare('SELECT * FROM inbox_item_state').all();
    for (const tr of taskRows) {
      if (tr?.item_key) taskStateMap.set(String(tr.item_key), tr);
    }
  } catch {
    // ignore
  }

  // Load proposals map for full inline rendering
  const proposalsMap = new Map();
  try {
    for (const prop of listProposals(db, { limit: 100 })) {
      if (prop?.id) proposalsMap.set(prop.id, prop);
    }
  } catch {
    // ignore
  }

  // Load covered assistant_events rows so pushed inbox cards don't duplicate Source 1 events
  // and silent auto-executed receipts (status = 'recorded') can be hydrated cleanly
  const coveredEventsMap = new Map();
  const recordedAutoEventRows = [];
  try {
    const evtRows = db.db
      .prepare(
        `SELECT id, source, summary, score, status, reason, dedupe_key, entity_id, meta_json, created_at, processed_at
         FROM assistant_events
         WHERE (status IN ('notified', 'digest_queued', 'deferred_dnd', 'dnd_deferred') AND score >= 40)
            OR (status = 'recorded' AND (meta_json LIKE '%"autoReceipt"%' OR meta_json LIKE '%"autoExecuted"%'))
         ORDER BY created_at DESC
         LIMIT 150`
      )
      .all();
    for (const r of evtRows) {
      if (r?.id) {
        coveredEventsMap.set(String(r.id), r);
        if (String(r.status || '') === 'recorded') {
          recordedAutoEventRows.push(r);
        }
      }
    }
  } catch {
    // ignore
  }

  // Load recent room-chief-inbox messages
  const inboxMessages = [];
  try {
    const msgRows = db.db
      .prepare(
        `SELECT id, room_id, sender_type, content, meta_json, created_at, updated_at
         FROM agent_chat_messages
         WHERE room_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 80`
      )
      .all(ASSISTANT_INBOX_ROOM_ID);
    for (const row of msgRows) {
      inboxMessages.push({
        ...row,
        meta: parseJsonSafe(row.meta_json, {}) || {},
      });
    }
  } catch {
    // ignore
  }

  /** @type {Map<string, any>} */
  const itemsByKey = new Map();

  // ---------------------------------------------------------------------------
  // Source 1: Assistant Notifications (proposals, infra/gmail/ledger/notes/chat events, open loops)
  // ---------------------------------------------------------------------------
  const notifRes = listAssistantNotifications(db, {
    includeRead: true,
    includeResolved: true,
    limit: 100,
  });
  const allNotifs = [...(notifRes.items || []), ...(notifRes.resolvedItems || [])];

  for (const n of allNotifs) {
    if (!n?.key) continue;
    const itemSource = String(n.source || 'chat').trim().toLowerCase();
    const itemKind = String(n.kind || '').trim().toLowerCase();
    // Exclude ordinary chat passive items (unless explicit proposal) and any briefing/dnd items
    if (itemSource === 'chat' && itemKind !== 'proposal') continue;
    if (itemKind === 'briefing' || itemSource === 'briefing' || itemKind === 'dnd_wakeup_flush' || itemSource === 'dnd') {
      continue;
    }

    // Filter out Kuro Hub self-generated alert emails and previously ignored Gmail items
    if (itemSource === 'gmail') {
      if (
        isKuroSelfGeneratedEmail({
          subject: n.emailMeta?.subject || '',
          title: n.title || '',
          headers: n.emailMeta?.headers || null,
        })
      ) {
        continue;
      }
      if (
        isEmailIgnored(db, {
          itemKey: n.key,
          gmailMessageId: n.gmailMessageId || n.emailMeta?.gmailMessageId || '',
          gmailUid: n.gmailUid || n.emailMeta?.gmailUid || '',
          dedupeKey: n.emailMeta?.dedupeKey || '',
          fingerprint: n.emailMeta?.fingerprint || '',
          from: n.emailMeta?.from || n.sender || '',
          subject: n.emailMeta?.subject || n.title || '',
          date: n.emailMeta?.receivedAt || n.createdAt || '',
        })
      ) {
        continue;
      }
    }

    const resolvedStatus =
      n.resolvedStatus === 'done' || n.resolvedStatus === 'dismissed' ? n.resolvedStatus : '';
    const status = resolvedStatus || 'pending';
    const rawDetail = String(n.rawDetail || '').trim();
    const dotReport = buildDotReportPayload({
      kind: n.kind === 'proposal' ? 'proposal' : n.kind === 'open_loop' ? 'open_loop' : 'notification',
      title: n.title,
      source: itemSource,
      sourceLabel: n.sourceLabel,
      severity: n.severity,
      reason: n.reason,
      summary: n.summary,
      rawDetail,
      occurrenceCount: Number(n.occurrenceCount || 1),
      occurredAt: n.createdAt,
    });

    const itemMeta = n.emailMeta ? { emailMeta: n.emailMeta } : {};
    let autoReceipt = null;
    let autoExecuted = false;
    const candidateEventIds = [
      ...(n.eventId ? [String(n.eventId)] : []),
      ...(Array.isArray(n.eventIds) ? n.eventIds.map(String) : []),
    ];
    for (const eid of candidateEventIds) {
      const evtRow = coveredEventsMap.get(eid);
      if (!evtRow?.meta_json) continue;
      const evtMeta = parseJsonSafe(evtRow.meta_json, null);
      if (!evtMeta || typeof evtMeta !== 'object') continue;
      if (
        !Object.prototype.hasOwnProperty.call(itemMeta, 'nextActions') &&
        Object.prototype.hasOwnProperty.call(evtMeta, 'nextActions')
      ) {
        itemMeta.nextActions = evtMeta.nextActions;
      }
      if (!autoReceipt && evtMeta.autoReceipt && typeof evtMeta.autoReceipt === 'object') {
        autoReceipt = evtMeta.autoReceipt;
        autoExecuted = true;
        itemMeta.autoExecuted = true;
        itemMeta.autoReceipt = autoReceipt;
      } else if (!autoExecuted && evtMeta.autoExecuted) {
        autoExecuted = true;
        itemMeta.autoExecuted = true;
      }
    }

    let itemTriageLevel = n.triageLevel || 'notice';
    if (autoReceipt?.status === 'completed') {
      itemTriageLevel = 'notice';
    } else if (
      autoReceipt?.status === 'redline_blocked' ||
      autoReceipt?.status === 'failed' ||
      autoReceipt?.status === 'budget_exceeded'
    ) {
      itemTriageLevel = 'action_required';
    }

    itemsByKey.set(n.key, {
      key: n.key,
      kind: n.kind,
      triageLevel: itemTriageLevel,
      severity: normalizeSeverity(n.severity),
      source: itemSource,
      sourceLabel: n.sourceLabel || mapDotSourceLabel(itemSource),
      title: n.title || '',
      summary: n.summary || '',
      reason: n.reason || '',
      sender: n.sender || '',
      score: Number(n.score || 0),
      count: Number(n.occurrenceCount || 1),
      occurrenceCount: Number(n.occurrenceCount || 1),
      status,
      resolvedStatus,
      resolvedAt: n.resolvedAt || '',
      unread: Boolean(n.unread),
      readAt: n.readAt || '',
      createdAt: n.createdAt || '',
      updatedAt: n.updatedAt || n.resolvedAt || n.createdAt || '',
      proposalId: n.proposalId || '',
      openLoopId: n.openLoopId || '',
      dueAt: n.dueAt || '',
      eventId: n.eventId || '',
      eventIds: Array.isArray(n.eventIds) ? n.eventIds : n.eventId ? [n.eventId] : [],
      gmailMessageId: n.gmailMessageId || '',
      gmailUid: n.gmailUid || '',
      emailMeta: n.emailMeta || null,
      roomId: n.roomId || String(autoReceipt?.roomId || ''),
      messageId: String(autoReceipt?.messageId || ''),
      rawDetail,
      rawRecords: splitRawRecords(rawDetail),
      dotReport,
      dotReportItemStates: {},
      autoExecuted,
      autoReceipt,
      meta: itemMeta,
    });
  }

  // ---------------------------------------------------------------------------
  // Source 1b: Silent completed autonomous execution receipts (assistant_events.status = 'recorded')
  // ---------------------------------------------------------------------------
  const representedEventIds = new Set();
  for (const it of itemsByKey.values()) {
    if (it.eventId) representedEventIds.add(String(it.eventId));
    for (const eid of it.eventIds || []) {
      if (eid) representedEventIds.add(String(eid));
    }
  }

  for (const row of recordedAutoEventRows) {
    const eid = String(row.id || '').trim();
    if (!eid || representedEventIds.has(eid)) continue;
    const evtSource = String(row.source || 'infra').trim().toLowerCase();
    if (evtSource === 'chat' || evtSource === 'briefing' || evtSource === 'dnd') continue;
    const evtMeta = parseJsonSafe(row.meta_json, null);
    if (!evtMeta || typeof evtMeta !== 'object') continue;
    if (evtSource === 'gmail') {
      if (
        isKuroSelfGeneratedEmail({
          subject: evtMeta.subject || '',
          title: cleanDotTitle(evtMeta.subject || row.summary || ''),
          headers: evtMeta.headers || null,
        })
      ) {
        continue;
      }
      if (
        isEmailIgnored(db, {
          itemKey: `evt:auto:${eid}`,
          gmailMessageId: evtMeta.gmailMessageId || '',
          gmailUid: evtMeta.gmailUid || '',
          dedupeKey: row.dedupe_key || evtMeta.dedupeKey || '',
          fingerprint: evtMeta.fingerprint || '',
          from: evtMeta.from || evtMeta.sender || '',
          subject: evtMeta.subject || '',
          date: evtMeta.receivedAt || row.created_at || '',
        })
      ) {
        continue;
      }
    }
    const autoReceipt = evtMeta.autoReceipt && typeof evtMeta.autoReceipt === 'object' ? evtMeta.autoReceipt : null;
    const autoExecuted = Boolean(evtMeta.autoExecuted || autoReceipt);
    if (!autoExecuted) continue;

    const itemKey = `evt:auto:${eid}`;
    if (itemsByKey.has(itemKey)) continue;

    const st = resolveNotificationStateEntry(stateMap.get(itemKey));
    const resolvedStatus = st.resolvedStatus || '';
    const status = resolvedStatus || 'pending';
    const receiptStatus = String(autoReceipt?.status || '').trim();
    const triageLevel =
      receiptStatus === 'completed'
        ? 'notice'
        : receiptStatus === 'redline_blocked' || receiptStatus === 'failed' || receiptStatus === 'budget_exceeded'
          ? 'action_required'
          : 'notice';
    const severity = triageLevel === 'action_required' ? 'high' : 'info';
    const rawSummary = String(row.summary || '').trim();
    const title =
      cleanDotTitle(evtMeta.subject || rawSummary) ||
      String(autoReceipt?.ruleTitle || '').trim() ||
      '自动处理回执';
    const summary = String(autoReceipt?.summary || cleanHumanSummary(rawSummary) || title).trim();
    const reason = autoReceipt?.ruleTitle
      ? `命中自主规则「${autoReceipt.ruleTitle}」`
      : String(row.reason || '自主规则自动执行').trim();
    const occurredAt = String(autoReceipt?.executedAt || row.processed_at || row.created_at || '');
    const dotReport = buildDotReportPayload({
      kind: 'notification',
      title,
      source: evtSource,
      sourceLabel: mapDotSourceLabel(evtSource),
      severity,
      reason,
      summary,
      rawDetail: rawSummary,
      occurrenceCount: 1,
      occurredAt,
    });

    itemsByKey.set(itemKey, {
      key: itemKey,
      kind: 'event',
      triageLevel,
      severity,
      source: evtSource,
      sourceLabel: mapDotSourceLabel(evtSource),
      title,
      summary,
      reason,
      sender: String(evtMeta.senderReadable || evtMeta.from || evtMeta.host || '').trim(),
      score: Number(row.score || 0),
      count: 1,
      occurrenceCount: 1,
      status,
      resolvedStatus,
      resolvedAt: st.resolvedAt || '',
      unread: receiptStatus === 'completed' ? false : !resolvedStatus && !st.readAt,
      readAt: st.readAt || st.resolvedAt || '',
      createdAt: String(row.created_at || occurredAt),
      updatedAt: st.resolvedAt || occurredAt || String(row.created_at || ''),
      proposalId: String(autoReceipt?.proposalId || ''),
      openLoopId: '',
      dueAt: '',
      eventId: eid,
      eventIds: [eid],
      gmailMessageId: String(evtMeta.gmailMessageId || ''),
      gmailUid: String(evtMeta.gmailUid || ''),
      emailMeta: evtSource === 'gmail' ? evtMeta : null,
      roomId: String(autoReceipt?.roomId || ''),
      messageId: String(autoReceipt?.messageId || ''),
      rawDetail: rawSummary,
      rawRecords: splitRawRecords(rawSummary),
      dotReport,
      dotReportItemStates: {},
      autoExecuted: true,
      autoReceipt,
      meta: evtMeta,
    });
    representedEventIds.add(eid);
  }

  // Note: Daily briefings (morning/evening/manual) are intentionally NOT injected into the inbox feed.

  // ---------------------------------------------------------------------------
  // Source 2: room-chief-inbox messages with meta.dotReport NOT already represented
  // ---------------------------------------------------------------------------
  const attachInboxMessageToItem = (targetItem, msgRow, meta) => {
    if (!targetItem) return;
    if (!targetItem.messageId) {
      targetItem.messageId = msgRow.id;
    }
    if (meta.dotReport && typeof meta.dotReport === 'object') {
      targetItem.dotReport = meta.dotReport;
    }
    if (meta.dotReportItemStates && typeof meta.dotReportItemStates === 'object') {
      targetItem.dotReportItemStates = meta.dotReportItemStates;
    }
    if (meta.eventId && !targetItem.eventId) {
      targetItem.eventId = String(meta.eventId);
    }
    if (meta && typeof meta === 'object') {
      targetItem.meta = { ...meta, ...targetItem.meta };
    }
  };

  for (const msg of inboxMessages) {
    const meta = msg.meta || {};
    const dotReport = meta.dotReport && typeof meta.dotReport === 'object' ? meta.dotReport : null;
    if (!dotReport) continue;

    const msgKind = String(meta.kind || dotReport.kind || '').trim().toLowerCase();
    const msgSource = String(dotReport.source || meta.source || '').trim().toLowerCase();

    // Filter out historical giant DND bundles and daily briefings completely
    if (
      msgKind === 'dnd_wakeup_flush' ||
      dotReport.kind === 'dnd_wakeup_flush' ||
      msgSource === 'dnd' ||
      msgKind === 'daily_briefing' ||
      dotReport.kind === 'daily_briefing' ||
      msgSource === 'briefing' ||
      Boolean(meta.briefingId)
    ) {
      continue;
    }

    // Filter out ordinary passive chat cards (unless proposal)
    if (msgSource === 'chat' && msgKind !== 'proposal' && !meta.proposalId) {
      continue;
    }

    // Filter out Kuro Hub self-generated inspection/system emails from historical room-chief-inbox cards
    if (msgSource === 'gmail') {
      const linkedEvtRow = meta.eventId ? coveredEventsMap.get(String(meta.eventId).trim()) : null;
      const linkedEvtMeta = linkedEvtRow ? parseJsonSafe(linkedEvtRow.meta_json, {}) || {} : {};
      if (
        isKuroSelfGeneratedEmail({
          subject: meta.subject || meta.emailMeta?.subject || linkedEvtMeta.subject || '',
          title: dotReport.title || '',
          headers: meta.headers || meta.emailMeta?.headers || linkedEvtMeta.headers || null,
        }) ||
        (linkedEvtRow?.summary && KURO_SELF_EMAIL_SUBJECT_RE.test(String(linkedEvtRow.summary).trim()))
      ) {
        continue;
      }
    }

    // 1. Exact notificationKey match
    const explicitNotifKey = String(meta.notificationKey || '').trim();
    if (explicitNotifKey && itemsByKey.has(explicitNotifKey)) {
      attachInboxMessageToItem(itemsByKey.get(explicitNotifKey), msg, meta);
      continue;
    }

    // 2. Proposal match
    const metaProposalId = String(meta.proposalId || '').trim();
    if (metaProposalId && itemsByKey.has(`proposal:${metaProposalId}`)) {
      attachInboxMessageToItem(itemsByKey.get(`proposal:${metaProposalId}`), msg, meta);
      continue;
    }

    // 3. Open loop match
    const metaLoopId = String(meta.openLoopId || '').trim();
    if (metaLoopId && itemsByKey.has(`loop:${metaLoopId}`)) {
      attachInboxMessageToItem(itemsByKey.get(`loop:${metaLoopId}`), msg, meta);
      continue;
    }

    // 5. Single-event match already represented by assistant_events in Source 1
    const metaEventId = String(meta.eventId || '').trim();
    if (metaEventId && coveredEventsMap.has(metaEventId)) {
      const matchedEventItem = findMatchingEventNotificationItem(
        itemsByKey,
        meta,
        coveredEventsMap.get(metaEventId)
      );
      if (matchedEventItem) {
        attachInboxMessageToItem(matchedEventItem, msg, meta);
        continue;
      }
    }

    // Filter out ignored/deleted Gmail cards
    if (
      msgSource === 'gmail' &&
      isEmailIgnored(db, {
        itemKey: explicitNotifKey || `msg:${msg.id}`,
        gmailMessageId: meta.gmailMessageId || meta.emailMeta?.gmailMessageId || '',
        gmailUid: meta.gmailUid || meta.emailMeta?.gmailUid || '',
        dedupeKey: meta.dedupeKey || meta.emailMeta?.dedupeKey || '',
        fingerprint: meta.fingerprint || meta.emailMeta?.fingerprint || '',
        from: meta.from || meta.emailMeta?.from || dotReport.target || '',
        subject: meta.subject || meta.emailMeta?.subject || dotReport.title || '',
        date: meta.receivedAt || meta.emailMeta?.receivedAt || msg.created_at || '',
      })
    ) {
      continue;
    }

    // Otherwise: add as canonical InboxItem (e.g. schedule_report, pushed standalone Dot alerts)
    const itemKey = explicitNotifKey || `msg:${msg.id}`;
    if (itemsByKey.has(itemKey)) continue;

    const itemStates =
      meta.dotReportItemStates && typeof meta.dotReportItemStates === 'object'
        ? meta.dotReportItemStates
        : {};
    const st = resolveNotificationStateEntry(stateMap.get(itemKey));
    const cardDerivedStatus = deriveStatusFromDotItemStates(dotReport, itemStates);
    const resolvedStatus = st.resolvedStatus || cardDerivedStatus || '';
    const resolvedAt = st.resolvedAt || String(itemStates.__card__?.at || '');
    const status = resolvedStatus || 'pending';

    const source = msgSource || 'infra';
    const severity = normalizeSeverity(dotReport.severity || meta.severity || 'medium');
    const title = cleanDotTitle(dotReport.title || msg.content.slice(0, 64)) || '主动动态';
    const summary =
      cleanHumanSummary(dotReport.headline || dotReport.summary || msg.content) || title;
    const count = Math.max(
      1,
      Number(dotReport.occurrenceCount || (Array.isArray(dotReport.items) ? dotReport.items.length : 1) || 1)
    );
    const triageLevel = classifyTriageLevel({
      kind: String(meta.kind || dotReport.kind || 'event'),
      source,
      severity,
      score: Number(meta.score || (severity === 'high' ? 85 : severity === 'medium' ? 60 : 40)),
      occurrenceCount: count,
      title,
      summary,
    });

    itemsByKey.set(itemKey, {
      key: itemKey,
      kind: String(meta.kind || dotReport.kind || 'dot_report'),
      triageLevel,
      severity,
      source,
      sourceLabel: dotReport.sourceLabel || mapDotSourceLabel(source),
      title,
      summary,
      reason: String(dotReport.reason || '').trim(),
      sender: String(dotReport.target || '').trim(),
      score: Number(meta.score || (severity === 'high' ? 85 : severity === 'medium' ? 60 : 40)),
      count,
      occurrenceCount: count,
      status,
      resolvedStatus,
      resolvedAt,
      unread: !resolvedStatus && !st.readAt,
      readAt: st.readAt || resolvedAt || '',
      createdAt: msg.created_at || '',
      updatedAt: resolvedAt || msg.updated_at || msg.created_at || '',
      proposalId: metaProposalId,
      openLoopId: metaLoopId,
      dueAt: '',
      eventId: metaEventId,
      eventIds: metaEventId ? [metaEventId] : [],
      gmailMessageId: String(meta.gmailMessageId || meta.emailMeta?.gmailMessageId || ''),
      gmailUid: String(meta.gmailUid || meta.emailMeta?.gmailUid || ''),
      emailMeta: meta.emailMeta || null,
      roomId: ASSISTANT_INBOX_ROOM_ID,
      messageId: msg.id,
      rawDetail: Array.isArray(dotReport.rawLogs)
        ? dotReport.rawLogs.map((l) => l.text).filter(Boolean).join('\n')
        : '',
      rawRecords: Array.isArray(dotReport.rawLogs)
        ? dotReport.rawLogs.map((l) => l.text).filter(Boolean)
        : [],
      dotReport,
      dotReportItemStates: itemStates,
      meta,
    });
  }

  // ---------------------------------------------------------------------------
  // Enrichment: panelRoute, investigations, threadCount, thread, proposal, linkedSession/taskState
  // ---------------------------------------------------------------------------
  const allSubagents = loadInboxSubagents(db);
  const { counts: threadCountMap, threads: threadListMap } = loadThreadBuckets(db);
  const linkedSessionCache = new Map();
  const resolveCachedSessionState = (rid) => {
    const clean = String(rid || '').trim();
    if (!clean) return null;
    if (!linkedSessionCache.has(clean)) {
      linkedSessionCache.set(clean, getLinkedSessionTaskState(db, clean));
    }
    return linkedSessionCache.get(clean);
  };

  const enrichedItems = [];
  for (const item of itemsByKey.values()) {
    const investigations = allSubagents
      .filter((s) => {
        if (s.itemKey && s.itemKey === item.key) return true;
        const marker = `[inbox:${item.key}]`;
        return (
          s.summary.includes(marker) ||
          s.description.includes(marker) ||
          s.name.includes(marker)
        );
      })
      .map((s) => ({
        roomId: s.roomId,
        name: s.name,
        state: s.state,
        summary: s.summary,
        modelOverride: s.modelOverride,
        updatedAt: s.updatedAt,
      }));

    const thread = threadListMap.get(item.key) || [];
    const threadCount = threadCountMap.get(item.key) || thread.length;
    const proposal = item.proposalId ? proposalsMap.get(item.proposalId) || null : null;
    const panelRoute = inferInboxPanelRoute(item);

    const taskRow = taskStateMap.get(item.key) || null;
    const taskMeta = parseJsonSafe(taskRow?.meta_json, {}) || {};
    let linkedRoomId = String(taskRow?.linked_room_id || '').trim();
    let linkedTodoId = String(taskRow?.linked_todo_id || '').trim();
    const linkedState = linkedRoomId ? resolveCachedSessionState(linkedRoomId) : null;
    let linkedSession = linkedState;
    let taskRowStatus = String(taskRow?.status || '').trim();

    if (linkedState && !linkedState.exists) {
      linkedSession = null;
      linkedRoomId = '';
      linkedTodoId = '';
      if (taskRowStatus === 'in_progress') {
        taskRowStatus = 'pending';
      }
      try {
        db.db
          .prepare(
            `UPDATE inbox_item_state
             SET status = CASE WHEN status = 'in_progress' THEN 'pending' ELSE status END,
                 linked_room_id = '',
                 linked_todo_id = '',
                 updated_at = ?
             WHERE item_key = ?`
          )
          .run(nowIso(), item.key);
      } catch {
        // non-fatal self-healing cleanup
      }
    }

    const isResolved = item.status === 'done' || item.status === 'dismissed';
    let effectiveStatus = isResolved ? item.status : 'pending';
    let taskState = 'none';
    if (isResolved) {
      taskState = linkedRoomId || linkedTodoId ? 'done' : 'none';
    } else if (
      taskRowStatus === 'dismissed' &&
      !isStrictlyNewerTs(item.createdAt, taskRow?.updated_at)
    ) {
      effectiveStatus = 'dismissed';
      taskState = 'none';
    } else if (taskRowStatus === 'in_progress' || (linkedRoomId && linkedSession?.exists && !linkedSession.archived)) {
      effectiveStatus = 'in_progress';
      taskState = 'in_progress';
    }

    const explicitReadState = String(taskMeta?.readState || '').trim().toLowerCase();
    const explicitReadAt = String(taskMeta?.readAt || '').trim();
    let effectiveUnread = Boolean(item.unread);
    let effectiveReadAt = String(item.readAt || '').trim();
    if (effectiveStatus === 'done' || effectiveStatus === 'dismissed') {
      effectiveUnread = false;
      effectiveReadAt = effectiveReadAt || explicitReadAt || String(item.resolvedAt || '').trim();
    } else if (explicitReadState === 'read') {
      effectiveUnread = false;
      effectiveReadAt = explicitReadAt || effectiveReadAt;
    } else if (explicitReadState === 'unread') {
      effectiveUnread = true;
      effectiveReadAt = '';
    }

    const canComplete = linkedSession ? linkedSession.canComplete : true;
    const completeBlockReason = linkedSession ? linkedSession.blockReason : '';

    const autoReceipt =
      (item.autoReceipt && typeof item.autoReceipt === 'object' ? item.autoReceipt : null) ||
      (item.meta?.autoReceipt && typeof item.meta.autoReceipt === 'object' ? item.meta.autoReceipt : null);
    const autoExecuted = Boolean(item.autoExecuted || item.meta?.autoExecuted || autoReceipt);
    let effectiveTriageLevel = item.triageLevel || 'notice';
    if (autoReceipt?.status === 'completed') {
      effectiveTriageLevel = 'notice';
    } else if (
      autoReceipt?.status === 'redline_blocked' ||
      autoReceipt?.status === 'failed' ||
      autoReceipt?.status === 'budget_exceeded'
    ) {
      effectiveTriageLevel = 'action_required';
    }

    const enrichedDraft = {
      ...item,
      triageLevel: effectiveTriageLevel,
      roomId: item.roomId || String(autoReceipt?.roomId || ''),
      autoExecuted,
      autoReceipt,
      status: effectiveStatus,
      unread: effectiveUnread,
      readAt: effectiveReadAt,
      taskState,
      linkedRoomId,
      linkedTodoId,
      linkedSession,
      canComplete,
      completeBlockReason,
      panelRoute,
      investigations,
      threadCount,
      thread,
      proposal,
    };
    const fallbackNextActions = buildNextStepSuggestions(enrichedDraft);
    const storedNextActions =
      item.meta && Object.prototype.hasOwnProperty.call(item.meta, 'nextActions')
        ? item.meta.nextActions
        : item.dotReport && Object.prototype.hasOwnProperty.call(item.dotReport, 'nextActions')
          ? item.dotReport.nextActions
          : null;
    const nextActions =
      storedNextActions !== null && storedNextActions !== undefined
        ? sanitizeNextStepSuggestions(storedNextActions, fallbackNextActions, {
            category: fallbackNextActions[0]?.category || '',
            defaultSource:
              Array.isArray(storedNextActions) && storedNextActions[0]?.source === 'rule'
                ? 'rule'
                : 'ai',
          })
        : fallbackNextActions;

    enrichedItems.push({
      ...enrichedDraft,
      nextActions,
    });
  }

  // Sort: unread / in_progress (0) > read pending (1) > archived done (2) > dismissed (3),
  // same priority newest first, with triageLevel as tie-breaker.
  const getInboxSortTier = (it) => {
    if (it.status === 'dismissed') return 3;
    if (it.status === 'done') return 2;
    if (it.status === 'in_progress' || it.unread === true) return 0;
    return 1;
  };

  enrichedItems.sort((a, b) => {
    const tierDiff = getInboxSortTier(a) - getInboxSortTier(b);
    if (tierDiff !== 0) return tierDiff;

    const aTime = a.updatedAt || a.createdAt || '';
    const bTime = b.updatedAt || b.createdAt || '';
    const msDiff = toTimestampMs(bTime) - toTimestampMs(aTime);
    if (msDiff !== 0) return msDiff;
    const strDiff = String(bTime).localeCompare(String(aTime));
    if (strDiff !== 0) return strDiff;

    const aRank = FEED_TRIAGE_RANK[a.triageLevel] || 0;
    const bRank = FEED_TRIAGE_RANK[b.triageLevel] || 0;
    return bRank - aRank;
  });

  // Compute accurate counts across ALL canonical items
  const counts = {
    all: enrichedItems.length,
    inboxAll: 0,
    unread: 0,
    mail: 0,
    archived: 0,
    pending: 0,
    inProgress: 0,
    actionRequired: 0,
    alert: 0,
    notice: 0,
    briefing: 0,
    done: 0,
  };

  for (const item of enrichedItems) {
    if (item.status !== 'dismissed' && item.status !== 'done') {
      counts.inboxAll += 1;
      if (item.source === 'gmail' || item.source === 'mail') {
        counts.mail += 1;
      }
    }
    if (item.status === 'done') {
      counts.archived += 1;
    }
    if (item.status === 'done' || item.status === 'dismissed') {
      counts.done += 1;
    } else {
      counts.pending += 1;
      if (item.unread === true) counts.unread += 1;
      if (item.status === 'in_progress') counts.inProgress += 1;
      if (item.triageLevel === 'action_required') counts.actionRequired += 1;
      else if (item.triageLevel === 'alert') counts.alert += 1;
      else if (item.triageLevel === 'notice') counts.notice += 1;
    }
  }

  const visibleItems = (
    includeResolved
      ? enrichedItems
      : enrichedItems.filter((it) => it.status !== 'done' && it.status !== 'dismissed')
  ).slice(0, safeLimit);

  // Overview block (daily briefings disabled)
  const proactiveConfig = getProactiveConfig(db);
  const activeConcernsCount = listConcerns(db).filter((c) => c.enabled).length;
  const dndActive = isInDndWindow(proactiveConfig);
  const activeSubagents = allSubagents.slice(0, 10).map((s) => ({
    roomId: s.roomId,
    name: s.name,
    roleId: s.roleId,
    state: s.state,
    summary: s.summary,
    modelOverride: s.modelOverride,
    itemKey: s.itemKey,
    updatedAt: s.updatedAt,
  }));

  return {
    ok: true,
    items: visibleItems,
    counts,
    overview: {
      latestBriefing: null,
      briefingsEnabled: false,
      activeSubagents,
      proactiveConfig,
      activeConcernsCount,
      dndActive,
    },
  };
}

// =============================================================================
// 5. Actions: done / dismissed / reopen / snooze
// =============================================================================

function syncInboxMessageStatesForKeys(db, targetKeys, action, ts, linkedMsgIds = new Set()) {
  if (!db?.db || targetKeys.length === 0) return;
  const keySet = new Set(targetKeys);
  const msgIdsFromKeys = new Set(linkedMsgIds);
  const proposalIds = new Set();
  const loopIds = new Set();
  const briefingIds = new Set();

  for (const k of targetKeys) {
    if (k.startsWith('msg:')) msgIdsFromKeys.add(k.slice(4));
    else if (k.startsWith('proposal:')) proposalIds.add(k.slice(9));
    else if (k.startsWith('loop:')) loopIds.add(k.slice(5));
    else if (k.startsWith('briefing:')) briefingIds.add(k.slice(9));
  }

  let rows = [];
  try {
    rows = db.db
      .prepare(
        `SELECT id, room_id, meta_json
         FROM agent_chat_messages
         WHERE room_id = ?
         ORDER BY created_at DESC
         LIMIT 120`
      )
      .all(ASSISTANT_INBOX_ROOM_ID);
  } catch {
    return;
  }

  const updateStmt = db.db.prepare(
    'UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?'
  );

  for (const row of rows) {
    const meta = parseJsonSafe(row.meta_json, null);
    if (!meta || typeof meta !== 'object') continue;

    const reportItems = Array.isArray(meta.dotReport?.items) ? meta.dotReport.items : [];
    const matchedSubKeys = [];
    for (const it of reportItems) {
      if (!it) continue;
      const ik = String(it.itemKey || '').trim();
      const nk = String(it.notificationKey || '').trim();
      if ((ik && keySet.has(ik)) || (nk && keySet.has(nk))) {
        if (ik) matchedSubKeys.push(ik);
      }
    }

    const cardMatched =
      msgIdsFromKeys.has(row.id) ||
      (meta.notificationKey && keySet.has(String(meta.notificationKey).trim())) ||
      (meta.proposalId && proposalIds.has(String(meta.proposalId).trim())) ||
      (meta.openLoopId && loopIds.has(String(meta.openLoopId).trim())) ||
      (meta.briefingId && briefingIds.has(String(meta.briefingId).trim()));

    if (!cardMatched && matchedSubKeys.length === 0) continue;

    const prevStates =
      meta.dotReportItemStates && typeof meta.dotReportItemStates === 'object'
        ? meta.dotReportItemStates
        : {};
    const nextStates = { ...prevStates };
    const allSubKeys = reportItems.map((it) => String(it?.itemKey || '').trim()).filter(Boolean);

    if (action === 'done' || action === 'dismissed') {
      if (cardMatched) {
        nextStates.__card__ = { status: action, at: ts };
        for (const sk of allSubKeys) {
          nextStates[sk] = { status: action, at: ts };
        }
      } else {
        for (const sk of matchedSubKeys) {
          nextStates[sk] = { status: action, at: ts };
        }
        if (
          allSubKeys.length > 0 &&
          allSubKeys.every((sk) => nextStates[sk]?.status === 'done' || nextStates[sk]?.status === 'dismissed')
        ) {
          nextStates.__card__ = { status: action, at: ts };
        }
      }
    } else if (action === 'reopen') {
      if (cardMatched) {
        delete nextStates.__card__;
        for (const sk of allSubKeys) {
          delete nextStates[sk];
        }
      } else {
        for (const sk of matchedSubKeys) {
          delete nextStates[sk];
        }
        delete nextStates.__card__;
      }
    }

    const nextMeta = { ...meta, dotReportItemStates: nextStates };
    updateStmt.run(JSON.stringify(nextMeta), ts, row.id);
    try {
      emitAgentChatEvent('message_updated', {
        roomId: row.room_id,
        messageId: row.id,
        at: ts,
      });
    } catch {
      // non-fatal
    }
  }
}

export async function applyInboxItemAction(
  db,
  payload = {},
  { gmailCaller = null, gmailCapabilities = null } = {}
) {
  ensureProactiveSchema(db);
  ensureNotificationSchema(db);
  ensureInboxSchema(db);
  ensureAgentChatSchema(db);

  const action = String(payload?.action || '').trim().toLowerCase();
  if (!VALID_INBOX_ACTIONS.has(action)) {
    throw makeHttpError(
      400,
      '无效的处理动作，仅支持 done / dismissed / reopen / snooze / read / unread / mark_unread / mark_read / ignore_delete / trash'
    );
  }
  const canonicalAction =
    action === 'trash'
      ? 'ignore_delete'
      : action === 'mark_unread'
        ? 'unread'
        : action;

  const rawKeys = Array.isArray(payload?.keys)
    ? payload.keys
    : payload?.key
      ? [payload.key]
      : [];
  const keys = [...new Set(rawKeys.map((k) => String(k || '').trim()).filter(Boolean))];
  if (keys.length === 0) {
    throw makeHttpError(400, '请至少提供一个条目 key');
  }

  const ts = nowIso();
  const linkedMsgIds = new Set();
  const preItemMap = new Map();

  // Discover linked messageIds, emailMeta, and linked tracking sessions before mutating state
  try {
    const preFeed = buildUnifiedInboxFeed(db, { includeResolved: true, limit: 200 });
    for (const it of preFeed.items) {
      preItemMap.set(it.key, it);
    }
    for (const k of keys) {
      const it = preItemMap.get(k);
      if (it?.messageId) linkedMsgIds.add(it.messageId);
    }
  } catch {
    // non-fatal
  }

  // Load inbox_item_state rows for target keys
  const taskRowsByKey = new Map();
  try {
    const ph = keys.map(() => '?').join(', ');
    const rows = db.db
      .prepare(`SELECT * FROM inbox_item_state WHERE item_key IN (${ph})`)
      .all(...keys);
    for (const r of rows) {
      if (r?.item_key) taskRowsByKey.set(String(r.item_key), r);
    }
  } catch {
    // ignore
  }

  // Completion gate: if any target item has an active linked session that is still busy, block done / mark_read (409)
  if (canonicalAction === 'done' || canonicalAction === 'mark_read') {
    for (const k of keys) {
      const taskRow = taskRowsByKey.get(k);
      const linkedRoomId = String(taskRow?.linked_room_id || '').trim();
      if (!linkedRoomId) continue;
      const sessionState = getLinkedSessionTaskState(db, linkedRoomId);
      if (sessionState.isBusy) {
        throw makeHttpError(
          409,
          '关联的小黑追踪会话仍有任务在执行中，请等会话任务结束后再标记完成',
          {
            itemKey: k,
            roomId: linkedRoomId,
            linkedSession: sessionState,
          }
        );
      }
    }
  }

  const archivedRoomIds = [];
  const deletedRoomIds = [];
  const deletedTodoIds = [];
  let gmailSync = null;

  const buildResolvedMetaJson = (taskRow) => {
    const prevMeta = parseJsonSafe(taskRow?.meta_json, {}) || {};
    if (prevMeta.readState === 'unread') {
      return JSON.stringify({ ...prevMeta, readState: 'read', readAt: ts });
    }
    return JSON.stringify(prevMeta);
  };

  if (canonicalAction === 'read') {
    const markReadNotifStmt = db.db.prepare(`
      INSERT INTO assistant_notification_state (
        item_key, read_at, dismissed_at, room_id, resolved_status, resolved_at, updated_at
      ) VALUES (?, ?, '', '', '', '', ?)
      ON CONFLICT(item_key) DO UPDATE SET
        read_at = excluded.read_at,
        updated_at = excluded.updated_at
    `);
    const upsertReadMetaStmt = db.db.prepare(`
      INSERT INTO inbox_item_state (
        item_key, status, linked_room_id, linked_todo_id, meta_json, updated_at
      ) VALUES (?, ?, '', '', ?, ?)
      ON CONFLICT(item_key) DO UPDATE SET
        meta_json = excluded.meta_json,
        updated_at = excluded.updated_at
    `);

    for (const k of keys) {
      const preItem = preItemMap.get(k);
      const itemCreatedAt = String(preItem?.createdAt || '').trim();
      const effReadTs = itemCreatedAt && isStrictlyNewerTs(itemCreatedAt, ts) ? itemCreatedAt : ts;
      markReadNotifStmt.run(k, effReadTs, ts);

      const taskRow = taskRowsByKey.get(k);
      const prevMeta = parseJsonSafe(taskRow?.meta_json, {}) || {};
      const nextMeta = { ...prevMeta, readState: 'read', readAt: effReadTs };
      const initialStatus =
        preItem?.status === 'done' || preItem?.status === 'dismissed' || preItem?.status === 'in_progress'
          ? preItem.status
          : 'pending';
      upsertReadMetaStmt.run(k, initialStatus, JSON.stringify(nextMeta), ts);
    }
  } else if (canonicalAction === 'unread') {
    const clearReadNotifStmt = db.db.prepare(`
      UPDATE assistant_notification_state
      SET read_at = '', updated_at = ?
      WHERE item_key = ?
    `);
    const upsertUnreadMetaStmt = db.db.prepare(`
      INSERT INTO inbox_item_state (
        item_key, status, linked_room_id, linked_todo_id, meta_json, updated_at
      ) VALUES (?, ?, '', '', ?, ?)
      ON CONFLICT(item_key) DO UPDATE SET
        meta_json = excluded.meta_json,
        updated_at = excluded.updated_at
    `);

    for (const k of keys) {
      clearReadNotifStmt.run(ts, k);

      const preItem = preItemMap.get(k);
      const taskRow = taskRowsByKey.get(k);
      const prevMeta = parseJsonSafe(taskRow?.meta_json, {}) || {};
      const nextMeta = { ...prevMeta, readState: 'unread', readAt: '' };
      const initialStatus =
        preItem?.status === 'done' || preItem?.status === 'dismissed' || preItem?.status === 'in_progress'
          ? preItem.status
          : 'pending';
      upsertUnreadMetaStmt.run(k, initialStatus, JSON.stringify(nextMeta), ts);
    }
  } else if (canonicalAction === 'snooze') {
    const rawHours = Number(payload?.snoozeHours ?? payload?.snooze_hours);
    const snoozeHours = Number.isFinite(rawHours) && rawHours > 0 ? Math.min(24 * 365, rawHours) : 4;
    const snoozeMinutes = Math.max(1, Math.round(snoozeHours * 60));

    const markReadStmt = db.db.prepare(`
      INSERT INTO assistant_notification_state (
        item_key, read_at, dismissed_at, room_id, resolved_status, resolved_at, updated_at
      ) VALUES (?, ?, '', '', '', '', ?)
      ON CONFLICT(item_key) DO UPDATE SET
        read_at = excluded.read_at,
        dismissed_at = '',
        resolved_status = '',
        resolved_at = '',
        updated_at = excluded.updated_at
    `);
    const updSnoozeMetaStmt = db.db.prepare(
      'UPDATE inbox_item_state SET meta_json = ?, updated_at = ? WHERE item_key = ?'
    );

    for (const k of keys) {
      if (k.startsWith('loop:')) {
        const loopId = k.slice(5);
        try {
          updateOpenLoop(db, loopId, { snoozeMinutes });
        } catch (err) {
          if (err?.statusCode !== 404) throw err;
        }
      }
      markReadStmt.run(k, ts, ts);
      const taskRow = taskRowsByKey.get(k);
      if (taskRow) {
        const prevMeta = parseJsonSafe(taskRow.meta_json, {}) || {};
        if (prevMeta.readState === 'unread') {
          updSnoozeMetaStmt.run(JSON.stringify({ ...prevMeta, readState: 'read', readAt: ts }), ts, k);
        }
      }
    }
  } else {
    const resolutionForNotif =
      canonicalAction === 'mark_read'
        ? 'done'
        : canonicalAction === 'ignore_delete'
          ? 'dismissed'
          : canonicalAction;

    // Handles assistant_notification_state, assistant_open_loops, and dismissed assistant_proposals
    resolveNotifications(db, { keys, resolution: resolutionForNotif });

    if (canonicalAction === 'done' || canonicalAction === 'mark_read') {
      const updTaskStmt = db.db.prepare(
        "UPDATE inbox_item_state SET status = 'done', meta_json = ?, updated_at = ? WHERE item_key = ?"
      );
      const updTodoStmt = db.db.prepare(
        "UPDATE agent_chat_todos SET status = 'done', updated_at = ? WHERE id = ?"
      );
      for (const k of keys) {
        const taskRow = taskRowsByKey.get(k);
        if (taskRow) {
          updTaskStmt.run(buildResolvedMetaJson(taskRow), ts, k);
          if (taskRow.linked_todo_id) {
            try {
              updTodoStmt.run(ts, taskRow.linked_todo_id);
              emitAgentChatEvent('todos_updated', {
                roomId: taskRow.linked_room_id || '',
                todoId: taskRow.linked_todo_id,
                at: ts,
              });
            } catch {
              // ignore
            }
          }
          if (taskRow.linked_room_id) {
            const archived = archiveLinkedTrackingSession(db, taskRow.linked_room_id, ts);
            archivedRoomIds.push(...archived);
          }
        }

        const item = preItemMap.get(k);
        if (item?.source === 'gmail' || k.startsWith('evt:gmail:')) {
          const groupRows = collectGmailGroupEventRows(db, k, item);
          const syncTargets = collectGmailSyncTargets(item, groupRows);
          gmailSync = await syncGmailGroupAction(db, {
            action: 'mark_read',
            targets: syncTargets,
            gmailCaller,
            gmailCapabilities,
          });
        }
      }
    } else if (canonicalAction === 'ignore_delete') {
      const upsertDismissedTaskStmt = db.db.prepare(`
        INSERT INTO inbox_item_state (
          item_key, status, linked_room_id, linked_todo_id, meta_json, updated_at
        ) VALUES (?, 'dismissed', '', '', ?, ?)
        ON CONFLICT(item_key) DO UPDATE SET
          status = 'dismissed',
          linked_room_id = '',
          linked_todo_id = '',
          meta_json = excluded.meta_json,
          updated_at = excluded.updated_at
      `);
      for (const k of keys) {
        const taskRow = taskRowsByKey.get(k);
        const item = preItemMap.get(k);
        const cleanup = deleteLinkedTrackingResources(db, {
          itemKey: k,
          linkedRoomId: String(taskRow?.linked_room_id || item?.linkedRoomId || '').trim(),
          linkedTodoId: String(taskRow?.linked_todo_id || item?.linkedTodoId || '').trim(),
          investigations: Array.isArray(item?.investigations) ? item.investigations : [],
          ts,
        });
        deletedRoomIds.push(...cleanup.deletedRoomIds);
        deletedTodoIds.push(...cleanup.deletedTodoIds);
        upsertDismissedTaskStmt.run(k, buildResolvedMetaJson(taskRow), ts);

        const isGmail = item?.source === 'gmail' || k.startsWith('evt:gmail:');
        if (isGmail) {
          const emailMeta = item?.emailMeta || {};
          const primaryMsgId = String(item?.gmailMessageId || emailMeta.gmailMessageId || '').trim();
          const primaryUid = String(item?.gmailUid || emailMeta.gmailUid || '').trim();
          const primaryDedupeKey =
            String(emailMeta.dedupeKey || '').trim() ||
            (primaryUid ? `gmail:${primaryUid}` : primaryMsgId ? `gmail:${primaryMsgId}` : '');
          const primaryFrom = String(emailMeta.from || item?.sender || '').trim();
          const primarySubject = String(emailMeta.subject || item?.title || '').trim();
          const primaryDate = String(emailMeta.receivedAt || item?.createdAt || '').trim();
          const primaryFingerprint =
            String(emailMeta.fingerprint || '').trim() ||
            (primaryFrom || primarySubject || primaryDate
              ? computeEmailFingerprint({
                  from: primaryFrom,
                  subject: primarySubject,
                  date: primaryDate,
                })
              : '');

          const groupRows = collectGmailGroupEventRows(db, k, item);
          const ignoreEntries = [];
          const seenIgnoreSig = new Set();
          const pushIgnoreEntry = ({ gmailMessageId = '', gmailUid = '', dedupeKey = '', fingerprint = '' }) => {
            const cleanMsgId = String(gmailMessageId || '').trim();
            const cleanUid = String(gmailUid || '').trim();
            const cleanDedupe = String(dedupeKey || '').trim();
            const cleanFp = String(fingerprint || '').trim();
            const sig = `${cleanMsgId}|${cleanUid}|${cleanDedupe}|${cleanFp}`;
            if (seenIgnoreSig.has(sig)) return;
            seenIgnoreSig.add(sig);
            ignoreEntries.push({
              gmailMessageId: cleanMsgId,
              gmailUid: cleanUid,
              dedupeKey: cleanDedupe,
              fingerprint: cleanFp,
            });
          };

          // Always include primary item metadata
          pushIgnoreEntry({
            gmailMessageId: primaryMsgId,
            gmailUid: primaryUid,
            dedupeKey: primaryDedupeKey,
            fingerprint: primaryFingerprint,
          });

          // Include every aggregated sub-event's identifiers so none can resurface or be re-scanned
          const allEvtIdSet = new Set();
          if (Array.isArray(item?.eventIds)) {
            for (const eid of item.eventIds) {
              const clean = String(eid || '').trim();
              if (clean) allEvtIdSet.add(clean);
            }
          }
          if (item?.eventId) {
            const clean = String(item.eventId).trim();
            if (clean) allEvtIdSet.add(clean);
          }
          if (item?.meta?.eventId) {
            const clean = String(item.meta.eventId).trim();
            if (clean) allEvtIdSet.add(clean);
          }

          for (const row of groupRows) {
            const rec = extractGmailEventRecord(row, item);
            if (rec.eventId) allEvtIdSet.add(rec.eventId);
            pushIgnoreEntry({
              gmailMessageId: rec.gmailMessageId,
              gmailUid: rec.gmailUid,
              dedupeKey: rec.dedupeKey,
              fingerprint: rec.fingerprint,
            });
          }

          for (const entry of ignoreEntries) {
            recordIgnoredEmail(db, {
              itemKey: k,
              gmailMessageId: entry.gmailMessageId,
              gmailUid: entry.gmailUid,
              dedupeKey: entry.dedupeKey,
              fingerprint: entry.fingerprint,
              reason: 'user_ignore_delete',
            });
          }

          // Mark ALL associated assistant_events rows ignored so none remain in queue
          const allEvtIds = [...allEvtIdSet];
          if (allEvtIds.length > 0) {
            try {
              const ph = allEvtIds.map(() => '?').join(', ');
              db.db
                .prepare(`UPDATE assistant_events SET status = 'ignored', processed_at = ? WHERE id IN (${ph})`)
                .run(ts, ...allEvtIds);
            } catch {
              // ignore
            }
          }

          const syncTargets = collectGmailSyncTargets(item, groupRows);
          gmailSync = await syncGmailGroupAction(db, {
            action: 'ignore_delete',
            targets: syncTargets,
            gmailCaller,
            gmailCapabilities,
          });
        }
      }
    } else if (canonicalAction === 'dismissed') {
      const updTaskStmt = db.db.prepare(
        "UPDATE inbox_item_state SET status = 'dismissed', linked_room_id = '', linked_todo_id = '', meta_json = ?, updated_at = ? WHERE item_key = ?"
      );
      for (const k of keys) {
        const taskRow = taskRowsByKey.get(k);
        const item = preItemMap.get(k);
        const cleanup = deleteLinkedTrackingResources(db, {
          itemKey: k,
          linkedRoomId: String(taskRow?.linked_room_id || item?.linkedRoomId || '').trim(),
          linkedTodoId: String(taskRow?.linked_todo_id || item?.linkedTodoId || '').trim(),
          investigations: Array.isArray(item?.investigations) ? item.investigations : [],
          ts,
        });
        deletedRoomIds.push(...cleanup.deletedRoomIds);
        deletedTodoIds.push(...cleanup.deletedTodoIds);
        if (taskRow) {
          updTaskStmt.run(buildResolvedMetaJson(taskRow), ts, k);
        }
      }
    } else if (canonicalAction === 'reopen') {
      // Allow reopening dismissed proposals cleanly & reset archived inbox_item_state links
      for (const k of keys) {
        if (k.startsWith('proposal:')) {
          const proposalId = k.slice(9);
          try {
            db.db
              .prepare(
                "UPDATE assistant_proposals SET status = 'pending', decided_at = '', updated_at = ? WHERE id = ? AND status = 'dismissed'"
              )
              .run(ts, proposalId);
          } catch {
            // ignore
          }
        }
        const taskRow = taskRowsByKey.get(k);
        if (taskRow) {
          const linkedRoomId = String(taskRow.linked_room_id || '').trim();
          const st = linkedRoomId ? getLinkedSessionTaskState(db, linkedRoomId) : null;
          if (!linkedRoomId || !st?.exists || st.archived) {
            db.db
              .prepare(
                "UPDATE inbox_item_state SET status = 'pending', linked_room_id = '', linked_todo_id = '', updated_at = ? WHERE item_key = ?"
              )
              .run(ts, k);
          } else {
            db.db
              .prepare("UPDATE inbox_item_state SET status = 'in_progress', updated_at = ? WHERE item_key = ?")
              .run(ts, k);
          }
        }
      }
    }

    syncInboxMessageStatesForKeys(db, keys, resolutionForNotif, ts, linkedMsgIds);
  }

  const uniqueArchivedRoomIds = [...new Set(archivedRoomIds)];
  const uniqueDeletedRoomIds = [...new Set(deletedRoomIds)];
  const uniqueDeletedTodoIds = [...new Set(deletedTodoIds)];

  try {
    emitAgentChatEvent('notifications_updated', {
      action: canonicalAction,
      keys,
      archivedRoomIds: uniqueArchivedRoomIds,
      deletedRoomIds: uniqueDeletedRoomIds,
      deletedTodoIds: uniqueDeletedTodoIds,
      at: ts,
    });
  } catch {
    // non-fatal
  }

  const latestFeed = buildUnifiedInboxFeed(db, { includeResolved: true, limit: 100 });
  return {
    ok: true,
    action,
    canonicalAction,
    keys,
    updatedCount: keys.length,
    counts: latestFeed.counts,
    archivedRoomIds: uniqueArchivedRoomIds,
    deletedRoomIds: uniqueDeletedRoomIds,
    deletedTodoIds: uniqueDeletedTodoIds,
    ...(gmailSync ? { gmailSync } : {}),
    ...(canonicalAction === 'ignore_delete'
      ? { deletedFromQueue: true, suppressedFutureScan: true }
      : {}),
  };
}

// =============================================================================
// 6. Item-Scoped Inline Ask (Never Touches Personal Sessions)
// =============================================================================

function buildItemScopedContextText(item) {
  const lines = [
    `标题：${item.title || item.key}`,
    `类型：${item.kind || 'event'} | 分级：${item.triageLevel || 'notice'} | 严重度：${item.severity || 'info'} | 状态：${item.status || 'pending'}`,
    `来源：${item.sourceLabel || item.source || '主动感知'}`,
  ];
  if (item.summary) lines.push(`摘要：${item.summary}`);
  if (item.reason) lines.push(`触发原因：${item.reason}`);
  if (item.dueAt) lines.push(`提醒时间：${item.dueAt}`);
  if (item.count > 1) lines.push(`累计次数：${item.count}`);

  if (Array.isArray(item.dotReport?.facts) && item.dotReport.facts.length > 0) {
    lines.push(
      `关键事实：\n${item.dotReport.facts.map((f) => `- ${f.label}：${f.value}`).join('\n')}`
    );
  }
  if (Array.isArray(item.dotReport?.items) && item.dotReport.items.length > 0) {
    lines.push(
      `包含子项：\n${item.dotReport.items
        .slice(0, 8)
        .map((sub) => `- [${sub.sourceLabel || sub.source}] ${sub.title}${sub.summary ? `：${sub.summary}` : ''}`)
        .join('\n')}`
    );
  }
  if (Array.isArray(item.rawRecords) && item.rawRecords.length > 0) {
    lines.push(`原始记录：\n${item.rawRecords.slice(0, 6).map((r) => `- ${r}`).join('\n')}`);
  }
  if (item.proposal) {
    lines.push(
      `关联待确认提案：actionType=${item.proposal.actionType}, status=${item.proposal.status}, payload=${JSON.stringify(item.proposal.payload || {}).slice(0, 400)}`
    );
  }
  if (item.briefing && Array.isArray(item.briefing.sections) && item.briefing.sections.length > 0) {
    const secLines = item.briefing.sections.slice(0, 5).map((s) => {
      const cnt = Array.isArray(s.items) ? s.items.length : 0;
      const sample = Array.isArray(s.items)
        ? s.items.slice(0, 3).map((x) => x.label || x.title || '').filter(Boolean).join('；')
        : '';
      return `- ${s.title || s.key}（${cnt} 项）${sample ? `：${sample}` : ''}`;
    });
    lines.push(`简报分区：\n${secLines.join('\n')}`);
  }
  if (item.panelRoute) {
    lines.push(`关联面板：${item.panelRoute.label} (${item.panelRoute.view})`);
  }
  return lines.join('\n');
}

function buildOfflineAskFallback(item, prompt) {
  const parts = [
    `已收到你对「${item.title || item.key}」的追问：${truncateText(prompt, 80)}`,
  ];
  if (item.summary) {
    parts.push(`当前条目要点：${item.summary}`);
  }
  if (Array.isArray(item.dotReport?.facts) && item.dotReport.facts.length > 0) {
    const factsStr = item.dotReport.facts
      .slice(0, 3)
      .map((f) => `${f.label}=${f.value}`)
      .join('，');
    parts.push(`关键事实：${factsStr}。`);
  }
  if (item.panelRoute) {
    parts.push(`建议结合「${item.panelRoute.label}」核对实时状态，或点击「深度调查」派发子代理深入排查。`);
  } else {
    parts.push('当前模型网关暂不可用，以上基于条目本地上下文整理；你也可以点击「深度调查」或「转入小黑深聊」继续跟进。');
  }
  return parts.join('\n\n');
}

export async function askInboxItem(
  db,
  itemKey,
  { prompt = '', llmCaller = null, dsh = null, modelGateway = null } = {}
) {
  ensureInboxSchema(db);
  const cleanKey = String(itemKey || '').trim();
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanKey) {
    throw makeHttpError(400, '缺少收件箱条目 key');
  }
  if (!cleanPrompt) {
    throw makeHttpError(400, '请输入要追问的问题');
  }
  if (cleanPrompt.length > 4000) {
    throw makeHttpError(400, '追问内容不能超过 4000 个字符');
  }

  const feed = buildUnifiedInboxFeed(db, { includeResolved: true, limit: 200 });
  const item = feed.items.find((it) => it.key === cleanKey);
  if (!item) {
    throw makeHttpError(404, `收件箱条目 ${cleanKey} 不存在`);
  }

  const priorTurns = getInboxItemThread(db, cleanKey, { limit: 12 });
  const userMsg = appendInboxThreadMessage(db, {
    itemKey: cleanKey,
    role: 'user',
    content: cleanPrompt,
  });

  let inboxProactiveContext = '';
  try {
    inboxProactiveContext = buildProactivePromptContext(db, {
      roleId: 'chief',
      query: cleanPrompt,
      includeConcerns: true,
      maxChars: 1400,
    });
  } catch {
    inboxProactiveContext = '';
  }

  const systemPrompt = [
    '你是 Kuro Hub 收件箱条目就地问答助手（小黑）。请严格围绕当前单一收件箱条目的上下文，用简洁、直接、结构化的中文回答用户追问。严禁编造未出现的日志或数据；如信息不足，明确指出需要核查的具体面板或命令。',
    ...(inboxProactiveContext ? [inboxProactiveContext] : []),
    REPLY_MARKDOWN_FORMAT_PROMPT,
  ].join('\n\n');
  const contextText = buildItemScopedContextText(item);
  const historyLines = priorTurns
    .slice(-8)
    .map((m) => `${m.role === 'user' ? '用户' : '小黑'}：${m.content}`)
    .join('\n');
  const userPrompt = [
    '【当前收件箱条目上下文】',
    contextText,
    ...(historyLines ? ['\n【此前就地追问记录】', historyLines] : []),
    `\n【用户最新追问】\n${cleanPrompt}`,
  ].join('\n');

  const chatMessages = [
    { role: 'system', content: `${systemPrompt}\n\n【当前收件箱条目上下文】\n${contextText}` },
    ...priorTurns.slice(-8).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    })),
    { role: 'user', content: cleanPrompt },
  ];

  let replyContent = '';
  let modelUsed = 'offline_fallback';

  // 1. Injected llmCaller (tests / custom hook)
  if (typeof llmCaller === 'function') {
    try {
      const res = await llmCaller({
        systemPrompt,
        userPrompt,
        messages: chatMessages,
        itemKey: cleanKey,
        item,
      });
      if (typeof res === 'string' && res.trim()) {
        replyContent = res.trim();
        modelUsed = 'custom_llm';
      } else if (res && typeof res === 'object' && res.ok !== false && String(res.content || '').trim()) {
        replyContent = String(res.content).trim();
        modelUsed = String(res.modelUsed || res.model || 'custom_llm');
      }
    } catch {
      // fall through to graceful fallback
    }
  }

  const effectiveModelGateway = modelGateway || dsh?.modelGateway || null;
  const dynamicGwReady = Boolean(
    effectiveModelGateway &&
      typeof effectiveModelGateway.isReady === 'function' &&
      effectiveModelGateway.isReady()
  );

  // 2. Dynamic Model Gateway or DSH model gateway if ready
  if (
    !replyContent &&
    ((dsh &&
      typeof dsh.chatCompletionViaGateway === 'function' &&
      Boolean(dsh.isModelGatewayChatReady?.())) ||
      dynamicGwReady)
  ) {
    try {
      let resolvedModel = '';
      let resolvedProviderId = '';
      let useSlot = '';
      if (dynamicGwReady && typeof effectiveModelGateway.resolveTarget === 'function') {
        const triageTarget = effectiveModelGateway.resolveTarget({ slot: 'triage' });
        const fastTarget =
          triageTarget?.candidates?.length > 0
            ? triageTarget
            : effectiveModelGateway.resolveTarget({ slot: 'fast' });
        const picked = fastTarget?.candidates?.[0] || null;
        if (picked?.modelId) {
          resolvedModel = String(picked.modelId).trim();
          resolvedProviderId = String(picked.provider?.id || '').trim();
          useSlot = String(fastTarget?.slot || 'triage');
        }
      }

      if (
        dsh &&
        typeof dsh.chatCompletionViaGateway === 'function' &&
        Boolean(dsh.isModelGatewayChatReady?.())
      ) {
        const effCfg = typeof dsh.getEffectiveConfig === 'function' ? dsh.getEffectiveConfig() : {};
        const model =
          resolvedModel ||
          String(effCfg?.defaultModel || effCfg?.defaultAcpModel || 'deepseek-flash').trim() ||
          'deepseek-flash';
        const gwRes = await dsh.chatCompletionViaGateway({
          model,
          ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
          ...(useSlot ? { slot: useSlot } : {}),
          messages: chatMessages,
          temperature: 0.3,
          maxTokens: 1024,
          timeoutMs: 30000,
        });
        if (gwRes && typeof gwRes.content === 'string' && gwRes.content.trim()) {
          replyContent = gwRes.content.trim();
          modelUsed = String(gwRes.model || model);
        }
      } else if (dynamicGwReady && typeof effectiveModelGateway.chatCompletion === 'function') {
        const gwRes = await effectiveModelGateway.chatCompletion({
          slot: useSlot || 'triage',
          ...(resolvedModel ? { model: resolvedModel, modelId: resolvedModel } : {}),
          ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
          messages: chatMessages,
          temperature: 0.3,
          maxTokens: 1024,
          timeoutMs: 30000,
        });
        if (gwRes && typeof gwRes.content === 'string' && gwRes.content.trim()) {
          replyContent = gwRes.content.trim();
          modelUsed = String(gwRes.model || resolvedModel || 'triage');
        }
      }
    } catch {
      // fall through
    }
  }

  // 3. Proactive low-cost triage model if gateway key or dynamic gateway configured in DB/env
  if (!replyContent) {
    try {
      let hasKey = dynamicGwReady || Boolean(String(process.env.MODEL_GATEWAY_API_KEY || '').trim());
      if (!hasKey && db?.db) {
        const row = db.db
          .prepare("SELECT value FROM agent_chat_config WHERE key = 'model_gateway_key'")
          .get();
        hasKey = Boolean(String(row?.value || '').trim());
      }
      if (hasKey) {
        const triageRes = await callLowCostTriageModel(db, {
          systemPrompt,
          userPrompt,
          maxTokens: 900,
          temperature: 0.3,
          timeoutMs: 20000,
          modelGateway: effectiveModelGateway,
        });
        if (triageRes?.ok && triageRes.content) {
          replyContent = triageRes.content.trim();
          modelUsed = triageRes.modelUsed || 'triage_llm';
        }
      }
    } catch {
      // fall through
    }
  }

  // 4. Deterministic offline/demo fallback (never crashes)
  if (!replyContent) {
    replyContent = buildOfflineAskFallback(item, cleanPrompt);
    modelUsed = 'offline_fallback';
  }

  const assistantTs = nowIso(Math.max(Date.now(), toTimestampMs(userMsg.createdAt) + 1));
  const reply = appendInboxThreadMessage(db, {
    itemKey: cleanKey,
    role: 'assistant',
    content: replyContent,
    modelUsed,
    createdAt: assistantTs,
  });

  try {
    emitAgentChatEvent('notifications_updated', {
      action: 'thread_reply',
      keys: [cleanKey],
      messageId: reply.id,
      at: reply.createdAt,
    });
  } catch {
    // non-fatal
  }

  const thread = getInboxItemThread(db, cleanKey, { limit: 20 });
  return {
    ok: true,
    itemKey: cleanKey,
    reply,
    thread,
  };
}

// =============================================================================
// 7. Subagent Deep Investigation
// =============================================================================

export async function investigateInboxItem(
  db,
  itemKey,
  { prompt = '', roleId = 'researcher', modelOverride = '', dsh = null, ctx = null, actor = 'admin' } = {}
) {
  ensureProactiveSchema(db);
  ensureNotificationSchema(db);
  ensureInboxSchema(db);
  ensureAgentChatSchema(db);
  ensureAssistantInboxRoom(db);

  const cleanKey = String(itemKey || '').trim();
  if (!cleanKey) {
    throw makeHttpError(400, '缺少收件箱条目 key');
  }

  const feed = buildUnifiedInboxFeed(db, { includeResolved: true, limit: 200 });
  const item = feed.items.find((it) => it.key === cleanKey);
  if (!item) {
    throw makeHttpError(404, `收件箱条目 ${cleanKey} 不存在`);
  }

  const customPrompt = String(prompt || '').trim();
  const defaultPrompt =
    item.dotReport?.suggestedActions?.[0]?.prompt ||
    `请深入排查「${item.title}」的根本原因、影响范围与当前恢复状态，并给出清晰的处理建议。`;
  const contextBlock = buildItemScopedContextText(item);
  const fullPrompt = `${customPrompt || defaultPrompt}\n\n---\n${contextBlock}`;
  const subTitle = truncateText(`排查 · ${item.title || cleanKey}`, 30);
  const marker = `[inbox:${cleanKey}]`;
  const ts = nowIso();

  let roomId = '';
  let subagent = null;

  if (dsh && typeof dsh.fetchRoles === 'function') {
    const parentRow = db.db
      .prepare('SELECT * FROM agent_chat_rooms WHERE id = ?')
      .get(ASSISTANT_INBOX_ROOM_ID);
    const parentRoom = serializeRoom(parentRow);
    const spawned = await spawnOrReuseSubagent({
      db,
      dsh,
      ctx,
      actor,
      parentRoom,
      prompt: fullPrompt,
      title: subTitle,
      roleId: String(roleId || 'researcher').trim() || 'researcher',
      modelOverride: String(modelOverride || '').trim(),
      autoReuse: false,
      forceNew: true,
    });
    roomId = spawned.subagent.id;
    const taggedSummary = `${marker} ${truncateText(customPrompt || item.title, 120)}`;
    const taggedDesc = `${marker} ${truncateText(item.title, 140)}`;
    db.db
      .prepare(
        `UPDATE agent_chat_rooms
         SET subagent_summary = CASE
               WHEN subagent_summary LIKE ? THEN subagent_summary
               WHEN subagent_summary = '' THEN ?
               ELSE ? || ' ' || subagent_summary
             END,
             description = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(`%${marker}%`, taggedSummary, marker, taggedDesc, ts, roomId);
    subagent = serializeRoom(db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(roomId));
  } else {
    // Offline / unit-test fallback: create linked subagent room cleanly under room-chief-inbox
    roomId = `room-sub-${crypto.randomBytes(4).toString('hex')}`;
    const cleanRoleId = String(roleId || 'researcher').trim() || 'researcher';
    const cleanModelOverride = String(modelOverride || '').trim().slice(0, 128);
    const taggedSummary = `${marker} ${truncateText(customPrompt || item.title, 120)}`;
    const taggedDesc = `${marker} ${truncateText(item.title, 140)}`;

    db.db
      .prepare(
        `INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
          dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
          archived, session_group_id, subagent_source, subagent_role_key, subagent_state,
          subagent_summary, reuse_count, model_override, last_read_at, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          0, 0, 12000, 180,
          30, ?, ?, '',
          ?, 0, 'subagent', 'inbox_investigation', ?, ?,
          0, ?, 'kuro_native', ?, 'running',
          ?, 0, ?, ?, ?, ?
        )`
      )
      .run(
        roomId,
        subTitle,
        taggedDesc,
        cleanRoleId,
        JSON.stringify([cleanRoleId]),
        cleanRoleId,
        ts,
        `conv-${roomId}`,
        ASSISTANT_INBOX_ROOM_ID,
        item.messageId || '',
        `subagent-of-${ASSISTANT_INBOX_ROOM_ID}`,
        cleanRoleId,
        taggedSummary,
        cleanModelOverride,
        ts,
        ts,
        ts
      );

    const userMsgId = generateId('msg');
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (
          ?, ?, 'user', ?, ?, '', 1,
          ?, 'completed', '', 'null', 'inbox_investigation', '从统一收件箱派发深度调查子代理',
          '', 0, '', '[]', 'null', 'null',
          'null', ?, ?, ?
        )`
      )
      .run(
        userMsgId,
        roomId,
        actor,
        actor,
        fullPrompt,
        JSON.stringify({ inboxItemKey: cleanKey, parentRoomId: ASSISTANT_INBOX_ROOM_ID }),
        ts,
        ts
      );

    subagent = serializeRoom(db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(roomId));
  }

  try {
    emitAgentChatEvent('rooms_changed', {
      roomId: ASSISTANT_INBOX_ROOM_ID,
      subagentId: roomId,
      action: 'inbox_investigate',
      at: ts,
    });
    emitAgentChatEvent('notifications_updated', {
      action: 'investigate',
      keys: [cleanKey],
      roomId,
      at: ts,
    });
  } catch {
    // non-fatal
  }

  return {
    ok: true,
    roomId,
    itemKey: cleanKey,
    subagent,
  };
}

// =============================================================================
// 8. Fork Item (+ Prior Q&A Thread) to Standalone 小黑 Session
// =============================================================================

function ensureTrackingTodoForSession(db, { roomId, existingTodoId = '', title = '', messageId = '', ts = '' } = {}) {
  const cleanRoomId = String(roomId || '').trim();
  const cleanExistingId = String(existingTodoId || '').trim();
  const effectiveTs = ts || nowIso();

  if (cleanExistingId) {
    try {
      const row = db.db
        .prepare('SELECT * FROM agent_chat_todos WHERE id = ? AND room_id = ?')
        .get(cleanExistingId, cleanRoomId);
      if (row) {
        if (row.status !== 'in_progress') {
          db.db
            .prepare("UPDATE agent_chat_todos SET status = 'in_progress', updated_at = ? WHERE id = ?")
            .run(effectiveTs, row.id);
        }
        return {
          id: row.id,
          roomId: row.room_id,
          title: row.title,
          status: 'in_progress',
        };
      }
    } catch {
      // fall through to create
    }
  }

  const todoId = generateId('todo');
  const cleanTitle = truncateText(title || '收件箱追踪任务', 180) || '收件箱追踪任务';
  let nextOrder = 0;
  try {
    const maxOrd = db.db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_ord FROM agent_chat_todos WHERE room_id = ?')
      .get(cleanRoomId);
    nextOrder = Number(maxOrd?.max_ord ?? -1) + 1;
  } catch {
    nextOrder = 0;
  }

  db.db
    .prepare(
      `INSERT INTO agent_chat_todos (
        id, room_id, message_id, title, status, assignee_role_id, assignee_name,
        sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'in_progress', 'chief', '小黑', ?, ?, ?)`
    )
    .run(todoId, cleanRoomId, String(messageId || '').slice(0, 80), cleanTitle, nextOrder, effectiveTs, effectiveTs);

  return {
    id: todoId,
    roomId: cleanRoomId,
    title: cleanTitle,
    status: 'in_progress',
  };
}

export function forkInboxItemToSession(
  db,
  itemKey,
  { prompt = '', actor = 'admin', promoteToAssistant = false } = {}
) {
  ensureProactiveSchema(db);
  ensureNotificationSchema(db);
  ensureInboxSchema(db);
  ensureAgentChatSchema(db);

  const cleanKey = String(itemKey || '').trim();
  if (!cleanKey) {
    throw makeHttpError(400, '缺少收件箱条目 key');
  }

  const feed = buildUnifiedInboxFeed(db, { includeResolved: true, limit: 200 });
  const item = feed.items.find((it) => it.key === cleanKey);
  if (!item) {
    throw makeHttpError(404, `收件箱条目 ${cleanKey} 不存在`);
  }

  const extraPrompt = String(prompt || '').trim();
  const existingTaskRow = db.db
    .prepare('SELECT * FROM inbox_item_state WHERE item_key = ?')
    .get(cleanKey);
  const existingRoomId = String(existingTaskRow?.linked_room_id || '').trim();
  const existingRoomRow = existingRoomId
    ? db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(existingRoomId)
    : null;

  const insertMsgStmt = db.db.prepare(`
    INSERT INTO agent_chat_messages (
      id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
      content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
      dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
      usage_json, meta_json, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, 1,
      ?, 'completed', '', 'null', ?, ?,
      '', 0, '', '[]', 'null', 'null',
      'null', ?, ?, ?
    )
  `);

  let roomId = '';
  let openingMessageId = '';
  let carriedThreadCount = 0;
  let reused = false;
  let seqMs = Date.now() + 5;

  if (existingRoomRow && Number(existingRoomRow.archived) === 0) {
    // Reuse active linked tracking session
    roomId = existingRoomRow.id;
    reused = true;
    if (promoteToAssistant === true && String(existingRoomRow.origin || '') === 'inbox_task') {
      const promoteTs = nowIso(seqMs);
      db.db
        .prepare(
          "UPDATE agent_chat_rooms SET origin = 'session', session_group_id = ?, parent_room_id = ?, updated_at = ? WHERE id = ?"
        )
        .run(ASSISTANT_ROOM_ID, ASSISTANT_ROOM_ID, promoteTs, existingRoomRow.id);
    }
    if (extraPrompt) {
      seqMs += 5;
      const promptTs = nowIso(seqMs);
      insertMsgStmt.run(
        generateId('msg'),
        roomId,
        'user',
        actor,
        actor,
        '',
        extraPrompt,
        'inbox_fork_prompt',
        '从收件箱转入独立会话时的附带问题',
        JSON.stringify({ inboxItemKey: cleanKey }),
        promptTs,
        promptTs
      );
    }
  } else {
    const priorThread = getInboxItemThread(db, cleanKey, { limit: 20 });
    carriedThreadCount = priorThread.length;

    const forked = forkNotificationSession(
      db,
      {
        key: item.key,
        notificationKey: item.key,
        messageId: item.messageId || '',
        title: item.title,
        kind: item.kind,
        source: item.source,
        sourceLabel: item.sourceLabel,
        severity: item.severity,
        reason: item.reason,
        sender: item.sender,
        summary: item.summary,
        rawDetail: item.rawDetail,
        occurrenceCount: item.count,
        occurredAt: item.createdAt,
        dotReport: item.dotReport,
        emailMeta: item.emailMeta || null,
        origin: promoteToAssistant ? 'session' : 'inbox_task',
        promoteToAssistant: Boolean(promoteToAssistant),
      },
      actor
    );

    roomId = forked.roomId;
    openingMessageId = forked.messageId || '';

    for (const turn of priorThread) {
      seqMs += 5;
      const turnTs = nowIso(seqMs);
      const isUser = turn.role === 'user';
      insertMsgStmt.run(
        generateId('msg'),
        roomId,
        isUser ? 'user' : 'agent',
        isUser ? actor : 'chief',
        isUser ? actor : '小黑',
        isUser ? '' : 'chief',
        turn.content,
        'inbox_thread_carryover',
        '继承收件箱就地问答上下文',
        JSON.stringify({
          inboxItemKey: cleanKey,
          carriedFromThreadId: turn.id,
          modelUsed: turn.modelUsed || '',
        }),
        turnTs,
        turnTs
      );
    }

    if (extraPrompt) {
      seqMs += 5;
      const promptTs = nowIso(seqMs);
      insertMsgStmt.run(
        generateId('msg'),
        roomId,
        'user',
        actor,
        actor,
        '',
        extraPrompt,
        'inbox_fork_prompt',
        '从收件箱转入独立会话时的附带问题',
        JSON.stringify({ inboxItemKey: cleanKey }),
        promptTs,
        promptTs
      );
    }
  }

  const finalTs = nowIso(seqMs);

  // Ensure tracking todo exists in the linked Chief Assistant session
  const todo = ensureTrackingTodoForSession(db, {
    roomId,
    existingTodoId: reused ? existingTaskRow?.linked_todo_id || '' : '',
    title: item.title,
    messageId: openingMessageId,
    ts: finalTs,
  });

  // Transition inbox card into in_progress task linked to roomId & todo.id
  const prevTaskMeta = parseJsonSafe(existingTaskRow?.meta_json, {}) || {};
  db.db
    .prepare(
      `INSERT INTO inbox_item_state (
        item_key, status, linked_room_id, linked_todo_id, meta_json, updated_at
      ) VALUES (?, 'in_progress', ?, ?, ?, ?)
      ON CONFLICT(item_key) DO UPDATE SET
        status = 'in_progress',
        linked_room_id = excluded.linked_room_id,
        linked_todo_id = excluded.linked_todo_id,
        meta_json = excluded.meta_json,
        updated_at = excluded.updated_at`
    )
    .run(
      cleanKey,
      roomId,
      todo.id,
      JSON.stringify({
        ...prevTaskMeta,
        source: item.source,
        title: item.title,
        actor,
      }),
      finalTs
    );

  // If item had been previously resolved, reopen notification state so it shows in active in_progress queue
  if (item.status === 'done' || item.status === 'dismissed') {
    resolveNotifications(db, { keys: [cleanKey], resolution: 'reopen' });
  }

  db.db.prepare('UPDATE agent_chat_rooms SET updated_at = ? WHERE id = ?').run(finalTs, roomId);
  const room = serializeRoom(db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(roomId));
  const linkedSession = getLinkedSessionTaskState(db, roomId);

  try {
    emitAgentChatEvent('todos_updated', { roomId, todoId: todo.id, at: finalTs });
    emitAgentChatEvent('rooms_changed', {
      roomId,
      action: reused ? 'inbox_task_reused' : 'inbox_task_created',
      at: finalTs,
    });
    emitAgentChatEvent('notifications_updated', {
      action: 'fork',
      keys: [cleanKey],
      roomId,
      todoId: todo.id,
      itemStatus: 'in_progress',
      at: finalTs,
    });
  } catch {
    // non-fatal
  }

  return {
    ok: true,
    roomId,
    room,
    todoId: todo.id,
    todo,
    reused,
    itemKey: cleanKey,
    itemStatus: 'in_progress',
    taskState: 'in_progress',
    linkedSession,
    carriedThreadCount,
  };
}
