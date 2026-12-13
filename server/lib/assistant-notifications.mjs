import crypto from 'node:crypto';
import { generateId } from '../db.mjs';
import { ASSISTANT_ROOM_ID, ensureAgentChatSchema } from '../routes/agent-chat.mjs';
import { emitAgentChatEvent } from './agent-chat-events.mjs';
import {
  buildDotReportPayload,
  cleanDotTitle,
  cleanHumanSummary,
  extractInfraGroupInfo,
  formatDotReportMarkdown,
  formatEmailNarrative,
  formatShanghaiDateTime,
} from './dot-report.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  ensureAssistantInboxRoom,
} from './proactive-assistant.mjs';

export {
  ASSISTANT_INBOX_ROOM_ID,
  buildDotReportPayload,
  ensureAssistantInboxRoom,
  formatDotReportMarkdown,
};

const initializedNotificationDbs = new WeakSet();

const SOURCE_LABELS = Object.freeze({
  gmail: '重要邮件',
  infra: '基础设施',
  ledger: '记账动态',
  notes: '随手记',
  chat: '对话跟进',
});

const SEVERITY_RANK = Object.freeze({
  high: 3,
  medium: 2,
  info: 1,
});

const TRIAGE_RANK = Object.freeze({
  action_required: 3,
  alert: 2,
  notice: 1,
});

const VALID_TRIAGE_LEVELS = new Set(['action_required', 'alert', 'notice']);
const VALID_RESOLUTIONS = new Set(['done', 'dismissed', 'reopen']);
const INFRA_CRITICAL_RE = /danger|critical|offline|离线|宕机|down|持续\s*502/i;

export function classifyTriageLevel({
  kind = '',
  source = '',
  severity = '',
  score = 0,
  status = '',
  priority = '',
  occurrenceCount = 1,
  title = '',
  summary = '',
  triageLevel = '',
} = {}) {
  const explicit = String(triageLevel || '').trim().toLowerCase();
  if (VALID_TRIAGE_LEVELS.has(explicit)) {
    return explicit;
  }

  const cleanKind = String(kind || '').trim().toLowerCase();
  const cleanSource = String(source || '').trim().toLowerCase();
  const cleanSeverity = String(severity || '').trim().toLowerCase();
  const cleanStatus = String(status || '').trim().toLowerCase();
  const cleanPriority = String(priority || '').trim().toLowerCase();
  const numScore = Number(score) || 0;
  const occ = Number(occurrenceCount) || 1;
  const combinedText = `${String(title || '')} ${String(summary || '')}`;

  // Proposals are always action_required
  if (cleanKind === 'proposal') {
    return 'action_required';
  }

  // Open Loops have dedicated priority/status rules
  if (cleanKind === 'open_loop') {
    if (cleanStatus === 'due' || cleanPriority === 'high') {
      return 'action_required';
    }
    if (cleanPriority === 'low') {
      return 'notice';
    }
    return 'alert';
  }

  // High-impact incidents -> action_required
  if (numScore >= 85) {
    return 'action_required';
  }
  if (
    cleanSource === 'infra' &&
    (numScore >= 75 || INFRA_CRITICAL_RE.test(combinedText) || occ >= 3)
  ) {
    return 'action_required';
  }
  if (
    (cleanSeverity === 'high' || cleanSeverity === 'danger' || cleanSeverity === 'critical') &&
    cleanSource !== 'chat'
  ) {
    return 'action_required';
  }

  // Explicit low priority -> notice (unless already escalated above)
  if (cleanPriority === 'low') {
    return 'notice';
  }

  // Alert tier
  if (cleanSource === 'infra') {
    return 'alert';
  }
  if (
    cleanSeverity === 'medium' ||
    cleanSeverity === 'warn' ||
    cleanSeverity === 'warning' ||
    numScore >= 55
  ) {
    return 'alert';
  }

  // Default -> notice
  return 'notice';
}

function resolveEffectiveState(st) {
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
  return { resolvedStatus, resolvedAt };
}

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

function shortHash(input) {
  return crypto.createHash('sha1').update(String(input || '')).digest('hex').slice(0, 12);
}

function toTimestampMs(raw) {
  if (!raw) return 0;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isStrictlyNewer(candidateTs, baselineTs) {
  if (!candidateTs) return false;
  if (!baselineTs) return true;
  const candMs = toTimestampMs(candidateTs);
  const baseMs = toTimestampMs(baselineTs);
  if (candMs > 0 && baseMs > 0) {
    return candMs > baseMs;
  }
  return String(candidateTs) > String(baselineTs);
}

function truncateText(text, maxLen = 64) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function stripTimestampsAndNoise(text) {
  return String(text || '')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?/g, ' ')
    .replace(/\d{4}[-/]\d{1,2}[-/]\d{1,2}/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/gi, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifySegment(text, maxLen = 48) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return slug || 'general';
}

function mapEventSeverity(score) {
  const n = Number(score) || 0;
  if (n >= 75) return 'high';
  if (n >= 50) return 'medium';
  return 'info';
}

function mapSourceLabel(source) {
  const key = String(source || '').trim().toLowerCase();
  return SOURCE_LABELS[key] || '主动感知';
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

function parseInfraEvent(row) {
  const meta = parseJsonSafe(row.meta_json, {});
  const info = extractInfraGroupInfo(row.summary || '', {
    hostHint: meta?.host || '',
    entityId: row.entity_id || '',
    dedupeKey: row.dedupe_key || '',
    id: row.id || '',
  });
  return {
    key: `evt:infra:${info.groupSlug}`,
    title: info.title,
    sender: info.host,
    summary: info.summary,
  };
}

function parseGmailEvent(row) {
  const meta = parseJsonSafe(row.meta_json, {});
  const rawSummary = String(row.summary || '').trim();
  const narrative = formatEmailNarrative({
    from: meta?.from || meta?.sender || '',
    subject: meta?.subject || '',
    snippet: meta?.snippet || '',
    body: meta?.bodyExcerpt || '',
    rawSummary,
    date: meta?.receivedAt || row.created_at || '',
  });

  const gmailMessageId = String(meta?.gmailMessageId || '').trim() ||
    (row.entity_id && !/^\d+$/.test(String(row.entity_id)) ? String(row.entity_id).trim() : '');
  const gmailUid = String(meta?.gmailUid || '').trim() ||
    (row.entity_id && /^\d+$/.test(String(row.entity_id)) ? String(row.entity_id).trim() : '');
  const threadId = String(meta?.threadId || '').trim();

  const normalizedSubject = stripTimestampsAndNoise(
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

  const emailMeta = {
    gmailMessageId: gmailMessageId || String(row.entity_id || '').trim(),
    gmailUid,
    threadId,
    from: String(meta?.from || meta?.sender || '').trim(),
    senderName: narrative.senderName || '',
    senderEmail: narrative.senderEmail || '',
    senderReadable: narrative.senderReadable || '',
    subject: narrative.subject || narrative.title,
    snippet: narrative.snippet || '',
    bodyExcerpt: String(meta?.bodyExcerpt || '').trim(),
    receivedAt: String(meta?.receivedAt || row.created_at || '').trim(),
    whatHappened: narrative.whatHappened,
    category: String(meta?.category || narrative.category || 'general'),
    dedupeKey: String(row.dedupe_key || '').trim(),
    fingerprint: String(meta?.fingerprint || '').trim(),
  };

  return {
    key: `evt:gmail:${shortHash(groupSeed)}`,
    title: narrative.title,
    sender: narrative.senderReadable || narrative.senderDomain || narrative.senderEmail || '',
    summary: narrative.whatHappened,
    gmailMessageId: emailMeta.gmailMessageId,
    gmailUid: emailMeta.gmailUid,
    emailMeta,
  };
}

function parseGenericEvent(row, source) {
  const rawSummary = String(row.summary || '').trim();
  const normSummary = stripTimestampsAndNoise(rawSummary).toLowerCase();
  const groupSeed =
    String(row.entity_id || '').trim() ||
    String(row.dedupe_key || '').trim() ||
    normSummary ||
    String(row.id || '');
  const firstLine = cleanDotTitle(rawSummary.split(/\r?\n/)[0] || rawSummary) || mapSourceLabel(source);
  return {
    key: `evt:${slugifySegment(source || 'general', 20)}:${shortHash(groupSeed)}`,
    title: truncateText(firstLine, 64),
    sender: '',
    summary: cleanHumanSummary(rawSummary) || firstLine,
  };
}

function sanitizeSessionTitle(rawTitle) {
  let s = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  // Strip leading brackets / quotes repeatedly
  let prev;
  do {
    prev = s;
    s = s.replace(/^[【\[「『"'“‘(]+/, '').trim();
    s = s.replace(/^[【\[「『"'“‘]+|[】\]」』"'”’]+$/g, '').trim();
  } while (s !== prev && s.length > 0);
  // If stripping left a stray leading closing bracket after a prefix, clean outer punctuation
  s = s.replace(/^[\s:：\-—–]+/, '').trim();
  if (!s) return '重要事项跟进';
  if (s.length <= 26) return s;
  return `${s.slice(0, 25).trimEnd()}…`;
}

// =============================================================================
// Schema
// =============================================================================

export function ensureNotificationSchema(db) {
  if (!db?.db) return;
  if (initializedNotificationDbs.has(db.db)) return;

  db.db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_notification_state (
      item_key TEXT PRIMARY KEY,
      read_at TEXT NOT NULL DEFAULT '',
      dismissed_at TEXT NOT NULL DEFAULT '',
      room_id TEXT NOT NULL DEFAULT '',
      resolved_status TEXT NOT NULL DEFAULT '',
      resolved_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const stateCols = new Set(
    db.db
      .prepare('PRAGMA table_info(assistant_notification_state)')
      .all()
      .map((col) => String(col.name || ''))
  );
  if (!stateCols.has('resolved_status')) {
    db.db.exec("ALTER TABLE assistant_notification_state ADD COLUMN resolved_status TEXT NOT NULL DEFAULT ''");
  }
  if (!stateCols.has('resolved_at')) {
    db.db.exec("ALTER TABLE assistant_notification_state ADD COLUMN resolved_at TEXT NOT NULL DEFAULT ''");
  }

  initializedNotificationDbs.add(db.db);
}

// =============================================================================
// Core Queries & Mutations
// =============================================================================

function loadExistingRoomIdSet(db, candidateIds) {
  const valid = new Set();
  const uniqueIds = [...new Set(candidateIds.filter(Boolean))];
  if (!db?.db || uniqueIds.length === 0) return valid;
  try {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const rows = db.db
      .prepare(`SELECT id FROM agent_chat_rooms WHERE id IN (${placeholders})`)
      .all(...uniqueIds);
    for (const r of rows) {
      if (r?.id) valid.add(String(r.id));
    }
  } catch {
    // agent_chat_rooms table may not be initialized yet
  }
  return valid;
}

export function listAssistantNotifications(
  db,
  { includeRead = true, includeResolved = false, limit = 60 } = {}
) {
  ensureNotificationSchema(db);
  if (!db?.db) {
    return {
      ok: true,
      badgeCount: 0,
      unreadCount: 0,
      highUnreadCount: 0,
      actionRequiredCount: 0,
      alertCount: 0,
      noticeCount: 0,
      unreadActionRequiredCount: 0,
      unreadAlertCount: 0,
      unreadNoticeCount: 0,
      totalCount: 0,
      resolvedCount: 0,
      items: [],
      ...(includeResolved ? { resolvedItems: [] } : {}),
    };
  }

  const safeLimit = Math.min(200, Math.max(1, Number.parseInt(String(limit ?? 60), 10) || 60));

  // Load persisted read/dismissed/resolved/room state
  const stateMap = new Map();
  const candidateRoomIds = [];
  try {
    const stateRows = db.db.prepare('SELECT * FROM assistant_notification_state').all();
    for (const st of stateRows) {
      if (!st?.item_key) continue;
      stateMap.set(String(st.item_key), st);
      if (st.room_id) candidateRoomIds.push(String(st.room_id));
    }
  } catch {
    // Ignore if state table unavailable
  }

  const existingRoomIds = loadExistingRoomIdSet(db, candidateRoomIds);
  const gathered = [];

  // 1. Proposals (pending + dismissed for resolved history)
  try {
    const proposalRows = db.db
      .prepare(
        "SELECT * FROM assistant_proposals WHERE status IN ('pending', 'dismissed') ORDER BY created_at DESC LIMIT 40"
      )
      .all();
    for (const row of proposalRows) {
      const summary = cleanHumanSummary(row.summary || row.rationale || '');
      const title = truncateText(cleanDotTitle(row.title || '待确认执行提案'), 64);
      const isDismissedInDb = String(row.status || '').toLowerCase() === 'dismissed';
      gathered.push({
        key: `proposal:${row.id}`,
        kind: 'proposal',
        source: String(row.source || row.kind || 'chat'),
        sourceLabel: '待确认提案',
        severity: 'high',
        title,
        summary,
        reason: String(row.action_type || '需要你的确认').trim(),
        occurrenceCount: 1,
        proposalId: row.id,
        score: 90,
        sender: '',
        rawDetail: String(row.summary || row.rationale || row.title || '').trim(),
        createdAt: String(row.created_at || row.updated_at || ''),
        triageLevel: classifyTriageLevel({
          kind: 'proposal',
          source: row.source || row.kind || 'chat',
          severity: 'high',
          score: 90,
          title,
          summary,
        }),
        _dbResolvedStatus: isDismissedInDb ? 'dismissed' : '',
        _dbResolvedAt: isDismissedInDb ? String(row.decided_at || row.updated_at || row.created_at || '') : '',
      });
    }
  } catch {
    // assistant_proposals may not be initialized yet
  }

  // 2. Important Proactive Events (smart deduplication & aggregation; includes deferred_dnd)
  try {
    const eventRows = db.db
      .prepare(
        `SELECT * FROM assistant_events
         WHERE status IN ('notified', 'digest_queued', 'deferred_dnd', 'dnd_deferred') AND score >= 40
         ORDER BY created_at DESC
         LIMIT 120`
      )
      .all();

    /** @type {Map<string, any>} */
    const groupedEvents = new Map();

    for (const row of eventRows) {
      const source = String(row.source || 'chat').trim().toLowerCase();
      // Never put ordinary chat events, briefings, or dnd bundles into inbox/notifications
      if (source === 'chat' || source === 'briefing' || source === 'dnd') continue;
      let parsed;
      if (source === 'infra') {
        parsed = parseInfraEvent(row);
      } else if (source === 'gmail') {
        parsed = parseGmailEvent(row);
      } else {
        parsed = parseGenericEvent(row, source);
      }

      const rowCreatedAt = String(row.created_at || '');
      const rowScore = Number(row.score) || 0;
      const rowReason = String(row.reason || '').trim();
      const rawLine = rowCreatedAt
        ? `[${rowCreatedAt}] ${String(row.summary || '').trim()}`
        : String(row.summary || '').trim();

      const existing = groupedEvents.get(parsed.key);
      if (!existing) {
        groupedEvents.set(parsed.key, {
          key: parsed.key,
          kind: 'event',
          source,
          sourceLabel: mapSourceLabel(source),
          severity: mapEventSeverity(rowScore),
          score: rowScore,
          title: parsed.title,
          sender: parsed.sender || '',
          summary: parsed.summary,
          reason: rowReason || '触发主动关注规则',
          occurrenceCount: 1,
          createdAt: rowCreatedAt,
          eventId: String(row.id || ''),
          eventIds: [String(row.id || '')].filter(Boolean),
          gmailMessageId: parsed.gmailMessageId || '',
          gmailUid: parsed.gmailUid || '',
          emailMeta: parsed.emailMeta || null,
          rawEntries: [rawLine],
        });
      } else {
        existing.occurrenceCount += 1;
        if (row.id) existing.eventIds.push(String(row.id));
        if (rowScore > existing.score) {
          existing.score = rowScore;
          existing.severity = mapEventSeverity(rowScore);
        }
        if (isStrictlyNewer(rowCreatedAt, existing.createdAt)) {
          existing.createdAt = rowCreatedAt;
          existing.eventId = String(row.id || existing.eventId || '');
          existing.title = parsed.title;
          existing.summary = parsed.summary;
          if (parsed.sender) existing.sender = parsed.sender;
          if (parsed.gmailMessageId) existing.gmailMessageId = parsed.gmailMessageId;
          if (parsed.gmailUid) existing.gmailUid = parsed.gmailUid;
          if (parsed.emailMeta) existing.emailMeta = parsed.emailMeta;
          if (rowReason) existing.reason = rowReason;
          existing.rawEntries.unshift(rawLine);
        } else {
          existing.rawEntries.push(rawLine);
          if (!existing.reason && rowReason) existing.reason = rowReason;
        }
      }
    }

    for (const group of groupedEvents.values()) {
      const rawDetail = group.rawEntries.slice(0, 3).join('\n');
      gathered.push({
        key: group.key,
        kind: group.kind,
        source: group.source,
        sourceLabel: group.sourceLabel,
        severity: group.severity,
        score: group.score,
        title: group.title,
        sender: group.sender,
        summary: group.summary,
        reason: group.reason,
        occurrenceCount: group.occurrenceCount,
        eventId: group.eventId || '',
        eventIds: group.eventIds || [],
        gmailMessageId: group.gmailMessageId || '',
        gmailUid: group.gmailUid || '',
        emailMeta: group.emailMeta || null,
        rawDetail,
        createdAt: group.createdAt,
        triageLevel: classifyTriageLevel({
          kind: group.kind,
          source: group.source,
          severity: group.severity,
          score: group.score,
          occurrenceCount: group.occurrenceCount,
          title: group.title,
          summary: `${group.summary} ${rawDetail}`,
        }),
        _dbResolvedStatus: '',
        _dbResolvedAt: '',
      });
    }
  } catch {
    // assistant_events may not be initialized yet
  }

  // 3. Active & Resolved Open Loops (due + open active; done/dismissed for resolved history)
  try {
    const loopRows = db.db
      .prepare(
        `SELECT * FROM assistant_open_loops
         WHERE status IN ('due', 'open', 'done', 'dismissed')
         ORDER BY CASE status WHEN 'due' THEN 0 WHEN 'open' THEN 1 ELSE 2 END,
                  updated_at DESC
         LIMIT 60`
      )
      .all();
    for (const row of loopRows) {
      const loopSource = String(row.source || row.source_type || 'manual').trim().toLowerCase();
      // Exclude ordinary conversation-extracted passive open loops from inbox & badge
      if (loopSource === 'chat') continue;
      const loopStatus = String(row.status || 'open').trim().toLowerCase();
      const loopPriority = String(row.priority || 'normal').trim().toLowerCase();
      const isResolvedInDb = loopStatus === 'done' || loopStatus === 'dismissed';
      const summary = cleanHumanSummary(row.context || row.detail || '');
      const title = truncateText(cleanDotTitle(row.title || '待跟进事项'), 64);
      const triageLevel = classifyTriageLevel({
        kind: 'open_loop',
        source: loopSource,
        status: isResolvedInDb ? 'open' : loopStatus,
        priority: loopPriority,
        triageLevel: row.triage_level || '',
        title,
        summary,
      });
      const severity =
        triageLevel === 'action_required' ? 'high' : triageLevel === 'alert' ? 'medium' : 'info';
      const score = triageLevel === 'action_required' ? 85 : triageLevel === 'alert' ? 65 : 45;
      gathered.push({
        key: `loop:${row.id}`,
        kind: 'open_loop',
        source: loopSource,
        sourceLabel: '待跟进事项',
        severity,
        score,
        status: loopStatus,
        priority: loopPriority,
        title,
        sender: '',
        summary,
        reason:
          loopStatus === 'due'
            ? '已到提醒时间'
            : row.due_at
              ? '已设提醒时间'
              : '需要跟进',
        occurrenceCount: 1,
        openLoopId: row.id,
        dueAt: String(row.due_at || ''),
        rawDetail: String(row.context || row.detail || row.title || '').trim(),
        createdAt: String(row.updated_at || row.created_at || ''),
        triageLevel,
        _dbResolvedStatus: isResolvedInDb ? loopStatus : '',
        _dbResolvedAt: isResolvedInDb ? String(row.updated_at || row.created_at || '') : '',
      });
    }
  } catch {
    // assistant_open_loops may not be initialized yet
  }

  // Merge read/resolved/room state; never auto-vanish on read!
  const allActive = [];
  const resolvedList = [];

  for (const rawItem of gathered) {
    const { _dbResolvedStatus, _dbResolvedAt, ...item } = rawItem;
    const st = stateMap.get(item.key);
    const stateResolved = resolveEffectiveState(st);
    const roomId = st?.room_id && existingRoomIds.has(String(st.room_id)) ? String(st.room_id) : '';
    const readAt = st?.read_at ? String(st.read_at) : '';

    // Determine effective resolution: DB-native resolution (loops/proposals) takes precedence;
    // otherwise use assistant_notification_state unless a strictly newer occurrence resurfaces it.
    let resolvedStatus = '';
    let resolvedAt = '';
    if (_dbResolvedStatus) {
      resolvedStatus = _dbResolvedStatus;
      resolvedAt = stateResolved.resolvedAt || _dbResolvedAt;
    } else if (stateResolved.resolvedStatus && !isStrictlyNewer(item.createdAt, stateResolved.resolvedAt)) {
      resolvedStatus = stateResolved.resolvedStatus;
      resolvedAt = stateResolved.resolvedAt;
    }

    if (resolvedStatus) {
      resolvedList.push({
        ...item,
        unread: false,
        readAt: readAt || resolvedAt,
        resolvedStatus,
        resolvedAt,
        roomId,
      });
      continue;
    }

    const unread = !readAt || isStrictlyNewer(item.createdAt, readAt);
    allActive.push({
      ...item,
      unread,
      readAt,
      resolvedStatus: '',
      resolvedAt: '',
      roomId,
    });
  }

  // Sort active items: triageLevel rank (action_required > alert > notice), unread DESC, createdAt DESC
  allActive.sort((a, b) => {
    const triDiff = (TRIAGE_RANK[b.triageLevel] || 0) - (TRIAGE_RANK[a.triageLevel] || 0);
    if (triDiff !== 0) return triDiff;
    if (a.unread !== b.unread) return a.unread ? -1 : 1;
    const msDiff = toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt);
    if (msDiff !== 0) return msDiff;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });

  // Sort resolved items: resolvedAt DESC
  resolvedList.sort((a, b) => {
    const msDiff = toTimestampMs(b.resolvedAt) - toTimestampMs(a.resolvedAt);
    if (msDiff !== 0) return msDiff;
    return String(b.resolvedAt || '').localeCompare(String(a.resolvedAt || ''));
  });

  let actionRequiredCount = 0;
  let alertCount = 0;
  let noticeCount = 0;
  let unreadActionRequiredCount = 0;
  let unreadAlertCount = 0;
  let unreadNoticeCount = 0;

  for (const item of allActive) {
    if (item.triageLevel === 'action_required') {
      actionRequiredCount += 1;
      if (item.unread) unreadActionRequiredCount += 1;
    } else if (item.triageLevel === 'alert') {
      alertCount += 1;
      if (item.unread) unreadAlertCount += 1;
    } else {
      noticeCount += 1;
      if (item.unread) unreadNoticeCount += 1;
    }
  }

  const badgeCount = unreadActionRequiredCount + unreadAlertCount;
  const unreadCount = unreadActionRequiredCount + unreadAlertCount + unreadNoticeCount;
  const highUnreadCount = unreadActionRequiredCount;

  const filtered = includeRead ? allActive : allActive.filter((i) => i.unread);
  const items = filtered.slice(0, safeLimit);

  return {
    ok: true,
    badgeCount,
    unreadCount,
    highUnreadCount,
    actionRequiredCount,
    alertCount,
    noticeCount,
    unreadActionRequiredCount,
    unreadAlertCount,
    unreadNoticeCount,
    totalCount: allActive.length,
    resolvedCount: resolvedList.length,
    items,
    ...(includeResolved ? { resolvedItems: resolvedList.slice(0, safeLimit) } : {}),
  };
}

export function resolveNotifications(
  db,
  { key = '', keys = null, all = false, triageLevel = 'all', resolution = 'done' } = {}
) {
  ensureNotificationSchema(db);
  if (!db?.db) {
    return {
      ok: true,
      affectedCount: 0,
      badgeCount: 0,
      unreadCount: 0,
      highUnreadCount: 0,
      actionRequiredCount: 0,
      alertCount: 0,
      noticeCount: 0,
      unreadActionRequiredCount: 0,
      unreadAlertCount: 0,
      unreadNoticeCount: 0,
      totalCount: 0,
      resolvedCount: 0,
      items: [],
      resolvedItems: [],
    };
  }

  const cleanResolution = String(resolution || 'done').trim().toLowerCase();
  if (!VALID_RESOLUTIONS.has(cleanResolution)) {
    throw makeHttpError(400, '无效的处理动作，仅支持 done / dismissed / reopen');
  }

  const cleanTier = String(triageLevel || 'all').trim().toLowerCase() || 'all';
  if (cleanTier !== 'all' && !VALID_TRIAGE_LEVELS.has(cleanTier)) {
    throw makeHttpError(400, '无效的分级筛选');
  }

  const targetKeySet = new Set();
  const itemCreatedAtMap = new Map();
  const snapshot = listAssistantNotifications(db, {
    includeRead: true,
    includeResolved: true,
    limit: 200,
  });
  for (const item of [...snapshot.items, ...(snapshot.resolvedItems || [])]) {
    if (item?.key && item.createdAt) {
      itemCreatedAtMap.set(item.key, item.createdAt);
    }
  }

  if (all === true) {
    const pool = cleanResolution === 'reopen' ? snapshot.resolvedItems || [] : snapshot.items;
    for (const item of pool) {
      if (cleanTier === 'all' || item.triageLevel === cleanTier) {
        targetKeySet.add(item.key);
      }
    }
  } else {
    if (Array.isArray(keys)) {
      for (const rawK of keys) {
        const k = String(rawK || '').trim();
        if (k) targetKeySet.add(k);
      }
    }
    const singleKey = String(key || '').trim();
    if (singleKey) targetKeySet.add(singleKey);
  }

  const targetKeys = [...targetKeySet];
  const ts = nowIso();
  const effectiveTsForKey = (k) => {
    const itemTs = itemCreatedAtMap.get(k);
    return itemTs && isStrictlyNewer(itemTs, ts) ? itemTs : ts;
  };

  if (cleanResolution === 'reopen') {
    const reopenStmt = db.db.prepare(`
      INSERT INTO assistant_notification_state (
        item_key, read_at, dismissed_at, room_id, resolved_status, resolved_at, updated_at
      ) VALUES (?, '', '', '', '', '', ?)
      ON CONFLICT(item_key) DO UPDATE SET
        dismissed_at = '',
        resolved_status = '',
        resolved_at = '',
        updated_at = excluded.updated_at
    `);
    for (const k of targetKeys) {
      reopenStmt.run(k, ts);
      if (k.startsWith('loop:')) {
        const loopId = k.slice(5);
        try {
          db.db
            .prepare("UPDATE assistant_open_loops SET status = 'open', updated_at = ? WHERE id = ?")
            .run(ts, loopId);
        } catch {
          // Ignore if assistant_open_loops unavailable
        }
      }
    }
  } else {
    const resolveStmt = db.db.prepare(`
      INSERT INTO assistant_notification_state (
        item_key, read_at, dismissed_at, room_id, resolved_status, resolved_at, updated_at
      ) VALUES (?, ?, ?, '', ?, ?, ?)
      ON CONFLICT(item_key) DO UPDATE SET
        read_at = excluded.read_at,
        dismissed_at = excluded.dismissed_at,
        resolved_status = excluded.resolved_status,
        resolved_at = excluded.resolved_at,
        updated_at = excluded.updated_at
    `);
    for (const k of targetKeys) {
      const effTs = effectiveTsForKey(k);
      const dismissedAt = cleanResolution === 'dismissed' ? effTs : '';
      resolveStmt.run(k, effTs, dismissedAt, cleanResolution, effTs, ts);
      if (k.startsWith('loop:')) {
        const loopId = k.slice(5);
        try {
          db.db
            .prepare('UPDATE assistant_open_loops SET status = ?, updated_at = ? WHERE id = ?')
            .run(cleanResolution, ts, loopId);
        } catch {
          // Ignore if assistant_open_loops unavailable
        }
      } else if (k.startsWith('proposal:') && cleanResolution === 'dismissed') {
        const proposalId = k.slice(9);
        try {
          db.db
            .prepare(
              "UPDATE assistant_proposals SET status = 'dismissed', decided_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'"
            )
            .run(ts, ts, proposalId);
        } catch {
          // Ignore if assistant_proposals unavailable
        }
      }
    }
  }

  try {
    emitAgentChatEvent('rooms_changed', {
      action: 'notifications_resolved',
      resolution: cleanResolution,
      affectedCount: targetKeys.length,
      at: ts,
    });
  } catch {
    // Non-fatal
  }

  const latest = listAssistantNotifications(db, {
    includeRead: true,
    includeResolved: true,
    limit: 60,
  });

  return {
    ...latest,
    affectedCount: targetKeys.length,
  };
}

export function markNotificationsRead(db, { key = '', all = false, dismiss = false } = {}) {
  ensureNotificationSchema(db);
  if (!db?.db) {
    return {
      ok: true,
      badgeCount: 0,
      unreadCount: 0,
      highUnreadCount: 0,
      actionRequiredCount: 0,
      alertCount: 0,
      noticeCount: 0,
      unreadActionRequiredCount: 0,
      unreadAlertCount: 0,
      unreadNoticeCount: 0,
      totalCount: 0,
      resolvedCount: 0,
    };
  }

  // Backward-compatible dismiss delegation
  if (dismiss === true) {
    return resolveNotifications(db, { key, all, resolution: 'dismissed' });
  }

  const ts = nowIso();
  const upsertStmt = db.db.prepare(`
    INSERT INTO assistant_notification_state (
      item_key, read_at, dismissed_at, room_id, resolved_status, resolved_at, updated_at
    ) VALUES (?, ?, '', '', '', '', ?)
    ON CONFLICT(item_key) DO UPDATE SET
      read_at = excluded.read_at,
      updated_at = excluded.updated_at
  `);

  const current = listAssistantNotifications(db, { includeRead: true, includeResolved: false, limit: 200 });
  const createdMap = new Map(current.items.map((it) => [it.key, it.createdAt]));
  const effReadTs = (k) => {
    const itemTs = createdMap.get(k);
    return itemTs && isStrictlyNewer(itemTs, ts) ? itemTs : ts;
  };

  if (all === true) {
    for (const item of current.items) {
      upsertStmt.run(item.key, effReadTs(item.key), ts);
    }
  } else {
    const cleanKey = String(key || '').trim();
    if (cleanKey) {
      upsertStmt.run(cleanKey, effReadTs(cleanKey), ts);
    }
  }

  const latest = listAssistantNotifications(db, { includeRead: true, includeResolved: false, limit: 1 });
  return {
    ok: true,
    badgeCount: latest.badgeCount,
    unreadCount: latest.unreadCount,
    highUnreadCount: latest.highUnreadCount,
    actionRequiredCount: latest.actionRequiredCount,
    alertCount: latest.alertCount,
    noticeCount: latest.noticeCount,
    unreadActionRequiredCount: latest.unreadActionRequiredCount,
    unreadAlertCount: latest.unreadAlertCount,
    unreadNoticeCount: latest.unreadNoticeCount,
    totalCount: latest.totalCount,
    resolvedCount: latest.resolvedCount,
  };
}

function findExistingInboxMessageByKey(db, roomId, key) {
  if (!db?.db || !roomId || !key) return null;
  try {
    const rows = db.db
      .prepare(
        `SELECT id, meta_json FROM agent_chat_messages
         WHERE room_id = ? AND meta_json LIKE ?
         ORDER BY created_at DESC LIMIT 25`
      )
      .all(roomId, `%${key}%`);
    for (const r of rows) {
      try {
        const meta = JSON.parse(r.meta_json || '{}');
        if (meta && meta.notificationKey === key) {
          return r;
        }
      } catch {
        // ignore malformed json
      }
    }
  } catch {
    // ignore if table unavailable
  }
  return null;
}

export function openNotificationSession(db, payload = {}, actor = 'admin') {
  ensureNotificationSchema(db);
  ensureAgentChatSchema(db);

  const key = String(payload?.key || '').trim();
  if (!key) {
    throw makeHttpError(400, '缺少通知 key');
  }

  const ts = nowIso();
  const inboxRoomId = ensureAssistantInboxRoom(db);

  // Enrich missing fields from current notifications list (also gives accurate createdAt for clock-skew-safe read)
  let matchedItem = null;
  const current = listAssistantNotifications(db, { includeRead: true, includeResolved: true, limit: 150 });
  matchedItem =
    current.items.find((item) => item.key === key) ||
    (current.resolvedItems || []).find((item) => item.key === key) ||
    null;

  const occurredAt = String(payload?.occurredAt || payload?.createdAt || matchedItem?.createdAt || '').trim();
  const effectiveReadTs = occurredAt && isStrictlyNewer(occurredAt, ts) ? occurredAt : ts;

  // Check if room-chief-inbox already has a card message for this notificationKey
  const existingMsg = findExistingInboxMessageByKey(db, inboxRoomId, key);
  if (existingMsg) {
    db.db
      .prepare(
        `INSERT INTO assistant_notification_state (
           item_key, read_at, dismissed_at, room_id, resolved_status, resolved_at, updated_at
         ) VALUES (?, ?, '', ?, '', '', ?)
         ON CONFLICT(item_key) DO UPDATE SET
           read_at = excluded.read_at,
           room_id = excluded.room_id,
           updated_at = excluded.updated_at`
      )
      .run(key, effectiveReadTs, inboxRoomId, ts);

    emitAgentChatEvent('rooms_changed', {
      roomId: inboxRoomId,
      action: 'reused',
      messageId: existingMsg.id,
      at: ts,
    });

    const counts = listAssistantNotifications(db, { includeRead: true, includeResolved: false, limit: 1 });
    return {
      ok: true,
      roomId: inboxRoomId,
      messageId: existingMsg.id,
      created: false,
      reused: true,
      badgeCount: counts.badgeCount,
      unreadCount: counts.unreadCount,
      highUnreadCount: counts.highUnreadCount,
      actionRequiredCount: counts.actionRequiredCount,
      alertCount: counts.alertCount,
      noticeCount: counts.noticeCount,
      unreadActionRequiredCount: counts.unreadActionRequiredCount,
      unreadAlertCount: counts.unreadAlertCount,
      unreadNoticeCount: counts.unreadNoticeCount,
      totalCount: counts.totalCount,
      resolvedCount: counts.resolvedCount,
    };
  }

  const displayTitle = String(payload?.title || matchedItem?.title || '重要事项跟进').trim();
  const kind = String(payload?.kind || matchedItem?.kind || 'notification').trim();
  const source = String(payload?.source || matchedItem?.source || 'chat').trim();
  const sourceLabel = String(payload?.sourceLabel || matchedItem?.sourceLabel || mapSourceLabel(source)).trim();
  const severity = String(payload?.severity || matchedItem?.severity || 'medium').trim();
  const reason = String(payload?.reason || matchedItem?.reason || '触发主动提醒').trim();
  const summary = String(payload?.summary || matchedItem?.summary || '').trim();
  const rawDetail = String(payload?.rawDetail || matchedItem?.rawDetail || '').trim();
  const occurrenceCount = Math.max(
    1,
    Number.parseInt(String(payload?.occurrenceCount ?? matchedItem?.occurrenceCount ?? 1), 10) || 1
  );

  const dotReport = buildDotReportPayload({
    kind,
    title: displayTitle,
    source,
    sourceLabel,
    severity,
    reason,
    summary,
    rawDetail,
    occurrenceCount,
    occurredAt,
  });

  // Build opening assistant briefing message using clean Dot-style Markdown + structured dotReport
  const openingContent = formatDotReportMarkdown(dotReport);

  const msgId = generateId('msg');
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (
        ?, ?, 'agent', 'chief', '小黑', 'chief', 1,
        ?, 'completed', '', 'null', 'notification_brief', 'notification_open',
        '', 0, '', '[]', 'null', 'null',
        'null', ?, ?, ?
      )`
    )
    .run(
      msgId,
      inboxRoomId,
      openingContent,
      JSON.stringify({
        notificationKey: key,
        source,
        severity: dotReport.severity,
        occurrenceCount: dotReport.occurrenceCount,
        actor: String(actor || 'admin'),
        dotReport,
      }),
      ts,
      ts
    );

  db.db
    .prepare('UPDATE agent_chat_rooms SET updated_at = ? WHERE id = ?')
    .run(ts, inboxRoomId);

  // Persist read + inbox room link in assistant_notification_state (never auto-resolve on open)
  db.db
    .prepare(
      `INSERT INTO assistant_notification_state (
         item_key, read_at, dismissed_at, room_id, resolved_status, resolved_at, updated_at
       ) VALUES (?, ?, '', ?, '', '', ?)
       ON CONFLICT(item_key) DO UPDATE SET
         read_at = excluded.read_at,
         room_id = excluded.room_id,
         updated_at = excluded.updated_at`
    )
    .run(key, effectiveReadTs, inboxRoomId, ts);

  emitAgentChatEvent('message_created', { roomId: inboxRoomId, messageId: msgId, at: ts });
  emitAgentChatEvent('room_updated', { roomId: inboxRoomId, action: 'notification_pushed', at: ts });
  emitAgentChatEvent('rooms_changed', { roomId: inboxRoomId, action: 'notification_pushed', at: ts });

  const counts = listAssistantNotifications(db, { includeRead: true, includeResolved: false, limit: 1 });
  return {
    ok: true,
    roomId: inboxRoomId,
    messageId: msgId,
    created: true,
    reused: false,
    badgeCount: counts.badgeCount,
    unreadCount: counts.unreadCount,
    highUnreadCount: counts.highUnreadCount,
    actionRequiredCount: counts.actionRequiredCount,
    alertCount: counts.alertCount,
    noticeCount: counts.noticeCount,
    unreadActionRequiredCount: counts.unreadActionRequiredCount,
    unreadAlertCount: counts.unreadAlertCount,
    unreadNoticeCount: counts.unreadNoticeCount,
    totalCount: counts.totalCount,
    resolvedCount: counts.resolvedCount,
  };
}

export function forkNotificationSession(db, payload = {}, actor = 'admin') {
  ensureNotificationSchema(db);
  ensureAgentChatSchema(db);

  const ts = nowIso();
  const sourceMessageId = String(payload?.messageId || '').trim();
  const requestedItemKey = String(payload?.itemKey || '').trim();
  let sourceMsgRow = null;
  let sourceMeta = {};

  if (sourceMessageId) {
    sourceMsgRow = db.db
      .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
      .get(sourceMessageId);
    if (sourceMsgRow?.meta_json) {
      try {
        sourceMeta = JSON.parse(sourceMsgRow.meta_json || '{}') || {};
      } catch {
        sourceMeta = {};
      }
    }
  }

  let dotReport = null;
  const sourceDot = sourceMeta?.dotReport && typeof sourceMeta.dotReport === 'object' ? sourceMeta.dotReport : null;
  const payloadDot = payload?.dotReport && typeof payload.dotReport === 'object' ? payload.dotReport : null;

  // If caller asked to fork a specific sub-item from a multi-item report card
  const matchedSubItem =
    requestedItemKey && Array.isArray(sourceDot?.items)
      ? sourceDot.items.find((it) => it && it.itemKey === requestedItemKey) || null
      : null;

  if (matchedSubItem) {
    dotReport = buildDotReportPayload({
      kind: 'notification',
      title: matchedSubItem.title || payload?.title || '独立跟进事项',
      source: matchedSubItem.source || sourceDot?.source || 'chat',
      sourceLabel: matchedSubItem.sourceLabel || mapSourceLabel(matchedSubItem.source || 'chat'),
      severity: matchedSubItem.severity || sourceDot?.severity || 'medium',
      reason: matchedSubItem.reason || '从动态与告警流拆出的独立跟进会话',
      summary: matchedSubItem.summary || matchedSubItem.title || '',
      occurrenceCount: matchedSubItem.count || 1,
      occurredAt: matchedSubItem.occurredAt || sourceDot?.occurredAt || ts,
    });
  } else if (payloadDot) {
    dotReport = payloadDot;
  } else if (sourceDot) {
    dotReport = sourceDot;
  } else {
    const key = String(payload?.key || sourceMeta?.notificationKey || '').trim();
    let matchedItem = null;
    if (key) {
      const current = listAssistantNotifications(db, { includeRead: true, includeResolved: true, limit: 150 });
      matchedItem =
        current.items.find((item) => item.key === key) ||
        (current.resolvedItems || []).find((item) => item.key === key) ||
        null;
    }
    const displayTitle = String(
      payload?.title || matchedItem?.title || sourceMsgRow?.content?.slice(0, 48) || '独立跟进会话'
    ).trim();
    const source = String(payload?.source || matchedItem?.source || sourceMeta?.source || 'chat').trim();
    dotReport = buildDotReportPayload({
      kind: String(payload?.kind || matchedItem?.kind || 'notification').trim(),
      title: displayTitle,
      source,
      sourceLabel: String(payload?.sourceLabel || matchedItem?.sourceLabel || mapSourceLabel(source)).trim(),
      severity: String(payload?.severity || matchedItem?.severity || sourceMeta?.severity || 'medium').trim(),
      reason: String(payload?.reason || matchedItem?.reason || '从动态与告警流拆出的独立跟进会话').trim(),
      summary: String(payload?.summary || matchedItem?.summary || sourceMsgRow?.content || '').trim(),
      rawDetail: String(payload?.rawDetail || matchedItem?.rawDetail || '').trim(),
      occurrenceCount: Math.max(
        1,
        Number.parseInt(String(payload?.occurrenceCount ?? matchedItem?.occurrenceCount ?? 1), 10) || 1
      ),
      occurredAt: String(payload?.occurredAt || matchedItem?.createdAt || sourceMsgRow?.created_at || ts).trim(),
    });
  }

  const roomName = sanitizeSessionTitle(payload?.title || dotReport?.title || '独立跟进会话');
  const roomId = `room-chief-s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const notifKey = String(
    payload?.notificationKey || payload?.key || matchedSubItem?.notificationKey || sourceMeta?.notificationKey || ''
  ).trim();
  const roomOrigin = String(payload?.origin || 'notification').trim() || 'notification';
  const isInboxBoundTask = roomOrigin === 'inbox_task' && !payload?.promoteToAssistant;
  const parentRoomId = isInboxBoundTask ? ASSISTANT_INBOX_ROOM_ID : ASSISTANT_ROOM_ID;
  const sessionGroupId = isInboxBoundTask ? ASSISTANT_INBOX_ROOM_ID : ASSISTANT_ROOM_ID;
  const roomDesc = isInboxBoundTask
    ? '绑定在收件箱条目内的专属追踪会话'
    : roomOrigin === 'inbox_task'
      ? '由收件箱转入的独立任务追踪会话'
      : '由动态与告警流手动拆出的独立跟进会话';

  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
        idle_split_minutes, last_active_role_id, dsh_conversation_id,
        pinned, kind, origin, parent_room_id, spawned_by_msg_id, session_group_id,
        archived, last_read_at, created_at, updated_at
      ) VALUES (
        ?, ?, ?, 'chief', '["chief"]',
        1, 0, 12000, 180,
        30, 'chief', ?,
        0, 'assistant', ?, ?, ?, ?,
        0, ?, ?, ?
      )`
    )
    .run(
      roomId,
      roomName,
      roomDesc,
      `conv-${roomId}`,
      roomOrigin,
      parentRoomId,
      sourceMessageId,
      sessionGroupId,
      ts,
      ts,
      ts
    );

  let openingContent = formatDotReportMarkdown(dotReport);
  if (String(dotReport?.source || payload?.source || '').toLowerCase() === 'gmail') {
    const emailMeta = payload?.emailMeta && typeof payload.emailMeta === 'object' ? payload.emailMeta : null;
    const emailNarrative = formatEmailNarrative({
      from: emailMeta?.from || payload?.sender || '',
      subject: emailMeta?.subject || payload?.title || dotReport?.title || '',
      snippet: emailMeta?.snippet || '',
      body: emailMeta?.bodyExcerpt || '',
      rawSummary: payload?.summary || dotReport?.headline || '',
      date: emailMeta?.receivedAt || payload?.occurredAt || dotReport?.occurredAt || '',
    });
    const receivedLocal =
      formatShanghaiDateTime(emailMeta?.receivedAt || payload?.occurredAt || dotReport?.occurredAt || '', {
        withSeconds: false,
      }) ||
      emailMeta?.receivedAt ||
      dotReport?.occurredAtLocal ||
      '';
    const senderDisplay = emailNarrative.senderEmail
      ? `${emailNarrative.senderReadable} <${emailNarrative.senderEmail}>`
      : emailNarrative.senderReadable;
    const detailLines = [
      `### 邮件处理上下文 · ${emailNarrative.title}`,
      '',
      `- **邮件主题**：${emailNarrative.subject}`,
      `- **发件人**：${senderDisplay}`,
      ...(receivedLocal ? [`- **接收时间**：${receivedLocal}`] : []),
      `- **发生了什么**：${emailNarrative.whatHappened}`,
    ];
    if (emailMeta?.bodyExcerpt && emailMeta.bodyExcerpt !== emailNarrative.snippet) {
      detailLines.push('', '**邮件正文关键内容**', '', emailMeta.bodyExcerpt.slice(0, 600));
    } else if (emailNarrative.snippet && !emailNarrative.whatHappened.includes(emailNarrative.snippet)) {
      detailLines.push('', '**邮件摘要**', '', emailNarrative.snippet);
    }
    detailLines.push('', '请基于以上邮件完整上下文直接协助杰判断要点、排查或起草处理方案。');
    openingContent = detailLines.join('\n').trim();
  }
  const msgId = generateId('msg');
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (
        ?, ?, 'agent', 'chief', '小黑', 'chief', 1,
        ?, 'completed', '', 'null', 'notification_brief', 'notification_fork',
        '', 0, '', '[]', 'null', 'null',
        'null', ?, ?, ?
      )`
    )
    .run(
      msgId,
      roomId,
      openingContent,
      JSON.stringify({
        notificationKey: notifKey,
        forkedFromMessageId: sourceMessageId,
        forkedItemKey: requestedItemKey,
        source: dotReport?.source || 'chat',
        severity: dotReport?.severity || 'medium',
        occurrenceCount: dotReport?.occurrenceCount || 1,
        actor: String(actor || 'admin'),
        dotReport,
      }),
      ts,
      ts
    );

  emitAgentChatEvent('room_updated', { roomId, action: 'forked', at: ts });
  emitAgentChatEvent('rooms_changed', { roomId, action: 'forked', at: ts });

  return {
    ok: true,
    roomId,
    messageId: msgId,
    created: true,
  };
}
