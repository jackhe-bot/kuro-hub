import crypto from 'node:crypto';
import { BUILTIN_DSH_ROLES } from '../adapters/dsh.mjs';

const ASSISTANT_ROOM_ID = 'room-assistant-main';
const PERMISSION_DENIED_ERROR =
  '权限不足：当前 1v1 角色仅可查看和操作自己名下的会话，跨角色或全局会话调度请由主助理「小黑」执行。';
const DELETE_FORBIDDEN_ERROR =
  '为防止误删重要对话，模型不支持永久删除会话；请改用 action="archive" 归档，或由用户在界面手动删除。';
const SELF_SEND_FORBIDDEN_ERROR =
  '不能向当前正在执行的同一会话递归发消息，请直接回复用户。';

const VALID_MANAGE_ACTIONS = new Set([
  'archive',
  'unarchive',
  'rename',
  'pin',
  'unpin',
  'stop',
  'settle',
  'unsettle',
]);
const VALID_LIST_KINDS = new Set(['all', 'assistant', 'dm', 'channel']);

function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function clampInt(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeTitle(raw, maxLen = 60) {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^#+/, '')
    .trim()
    .slice(0, maxLen);
}

function truncateText(text, maxChars = 600) {
  const s = String(text ?? '');
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 3))}...`;
}

function escapeLike(str) {
  return String(str ?? '').replace(/[\\%_]/g, '\\$&');
}

export function formatSessionLink(roomId, title) {
  const safeRoomId = String(roomId ?? '').trim();
  const rawTitle = sanitizeTitle(title, 80) || safeRoomId || '新对话';
  const safeTitle = rawTitle.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  return `[${safeTitle}](kuro-session://${safeRoomId})`;
}

const SESSION_TOOL_SPECS = Object.freeze([
  {
    name: 'session_list',
    mcpName: 'hub_session_list',
    scope: 'read',
    readOnly: true,
    description:
      '查询当前权限范围内的会话列表（返回 roomId、标题、类型、归档/收起/置顶状态、消息数、运行中任务数和可点击跳转链接）。',
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['self', 'all'],
          description:
            '查询范围：self（仅当前角色/会话组）或 all（全部有权限查看的会话，仅主助理小黑可全局查询）。',
        },
        kind: {
          type: 'string',
          enum: ['all', 'assistant', 'dm', 'channel'],
          description: '按会话类型过滤，默认 all。',
        },
        roleId: {
          type: 'string',
          description: '按角色 ID 过滤（如 chief、developer、operator）。',
        },
        includeArchived: {
          type: 'boolean',
          description: '是否包含已归档会话，默认 true。',
        },
        query: {
          type: 'string',
          description: '按会话标题或 roomId 关键词模糊搜索。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: '返回会话条数上限（1~50，默认 20）。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'session_read',
    mcpName: 'hub_session_read',
    scope: 'read',
    readOnly: true,
    description:
      '按 roomId 或标题关键词读取权限范围内某个会话的最近消息历史，用于跨会话按需查阅上下文。',
    parameters: {
      type: 'object',
      properties: {
        roomId: {
          type: 'string',
          description: '目标会话的精确 roomId（与 titleQuery 二选一，优先使用 roomId）。',
        },
        titleQuery: {
          type: 'string',
          description: '目标会话的标题关键词（不区分大小写模糊匹配，优先命中未归档最新会话）。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 40,
          description: '读取最近消息条数（1~40，默认 15）。',
        },
        includeCleared: {
          type: 'boolean',
          description: '是否包含上下文分隔线（divider）之前的已折叠历史，默认 false。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'session_create',
    mcpName: 'hub_session_create',
    scope: 'write',
    readOnly: false,
    description:
      '新建一个独立空白会话；如提供 initialMessage，会在建好后自动派发首条任务指令并异步触发对应角色执行。',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '新会话标题（不超过 60 字），缺省时为「新对话」。',
        },
        kind: {
          type: 'string',
          enum: ['assistant', 'dm'],
          description: '会话类型：assistant（主助理小黑）或 dm（1v1 角色会话）。',
        },
        roleId: {
          type: 'string',
          description: '目标角色 ID（例如 developer、operator；主助理小黑留空或传 chief）。',
        },
        initialMessage: {
          type: 'string',
          description: '可选：创建后立即发往新会话并异步执行的首条消息或任务指令。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'session_send',
    mcpName: 'hub_session_send',
    scope: 'write',
    readOnly: false,
    description:
      '向权限范围内的另一个会话发送指令或消息，并异步触发目标会话的角色执行（不可向当前会话递归发送；若目标已归档将自动恢复）。',
    parameters: {
      type: 'object',
      properties: {
        roomId: {
          type: 'string',
          description: '目标会话 roomId（与 titleQuery 二选一）。',
        },
        titleQuery: {
          type: 'string',
          description: '目标会话标题关键词（未提供 roomId 时使用）。',
        },
        message: {
          type: 'string',
          description: '要派发到目标会话的消息或任务指令内容（必填）。',
        },
      },
      required: ['message'],
      additionalProperties: false,
    },
  },
  {
    name: 'session_manage',
    mcpName: 'hub_session_manage',
    scope: 'write',
    readOnly: false,
    description:
      '管理权限范围内的会话状态：归档（archive）、恢复（unarchive）、收起（settle）、取消收起（unsettle）、重命名（rename）、置顶（pin）、取消置顶（unpin）、停止运行中任务（stop）。不支持永久删除。',
    parameters: {
      type: 'object',
      properties: {
        roomId: {
          type: 'string',
          description: '目标会话 roomId（与 titleQuery 二选一）。',
        },
        titleQuery: {
          type: 'string',
          description: '目标会话标题关键词（未提供 roomId 时使用）。',
        },
        action: {
          type: 'string',
          enum: ['archive', 'unarchive', 'settle', 'unsettle', 'rename', 'pin', 'unpin', 'stop'],
          description: '管理动作（archive / unarchive / settle / unsettle / rename / pin / unpin / stop）。',
        },
        newTitle: {
          type: 'string',
          description: '仅当 action="rename" 时必填的新标题（不超过 60 字）。',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
]);

export const SESSION_TOOL_OPENAI_DEFS = Object.freeze(
  SESSION_TOOL_SPECS.map((spec) => ({
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    },
  }))
);

export const SESSION_TOOL_MCP_DEFS = Object.freeze(
  SESSION_TOOL_SPECS.map((spec) => ({
    name: spec.mcpName,
    scope: spec.scope,
    domain: 'agent_chat',
    description: spec.description,
    inputSchema: spec.parameters,
    annotations: spec.readOnly
      ? { readOnlyHint: true }
      : { readOnlyHint: false, destructiveHint: false },
  }))
);

function deriveRoomGroupId(row) {
  if (!row) return '';
  const explicit = String(row.session_group_id ?? row.sessionGroupId ?? '').trim();
  if (explicit) return explicit;
  const kind = String(row.kind || '').trim();
  if (kind === 'assistant' || row.id === ASSISTANT_ROOM_ID) return ASSISTANT_ROOM_ID;
  if (kind === 'dm') {
    const roleId = String(row.default_role_id ?? row.defaultRoleId ?? '').trim();
    return roleId ? `room-dm-${roleId}` : '';
  }
  return '';
}

function buildPermissionContext({ callerRoom = null, callerRole = null, callerScope = 'auto' }) {
  const callerRoomId = String(callerRoom?.id || '').trim();
  const callerRoomKind = String(callerRoom?.kind || '').trim();
  const callerRoleId = String(callerRole?.id || '').trim();

  const isGlobal = Boolean(
    callerScope === 'global' ||
      callerRoomKind === 'assistant' ||
      callerRoomId === ASSISTANT_ROOM_ID ||
      (callerRoleId === 'chief' && callerRoomKind !== 'dm')
  );

  const allowedRoleId = String(
    callerRole?.id || callerRoom?.defaultRoleId || callerRoom?.default_role_id || ''
  ).trim();
  const allowedGroupId =
    String(callerRoom?.sessionGroupId || callerRoom?.session_group_id || '').trim() ||
    (allowedRoleId ? `room-dm-${allowedRoleId}` : '');

  const isRoomPermitted = (row) => {
    if (!row) return false;
    if (isGlobal) return true;
    const kind = String(row.kind || '').trim();
    const rowGroup = deriveRoomGroupId(row);
    if (kind === 'dm' && allowedGroupId && rowGroup === allowedGroupId) {
      return true;
    }
    if (callerRoomId && String(row.parent_room_id || '').trim() === callerRoomId) {
      return true;
    }
    return false;
  };

  return {
    isGlobal,
    callerRoomId,
    callerRoomKind,
    callerRoleId,
    allowedRoleId,
    allowedGroupId,
    isRoomPermitted,
  };
}

function resolveTargetRoom(db, perm, { roomId = '', titleQuery = '' }) {
  const cleanRoomId = String(roomId || '').trim();
  const cleanQuery = String(titleQuery || '').trim();

  if (!cleanRoomId && !cleanQuery) {
    return { ok: false, error: '请提供 roomId 或 titleQuery 以定位目标会话。' };
  }

  if (cleanRoomId) {
    const row = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(cleanRoomId);
    if (!row) {
      return { ok: false, error: `未找到会话：${cleanRoomId}` };
    }
    if (!perm.isRoomPermitted(row)) {
      return { ok: false, error: PERMISSION_DENIED_ERROR };
    }
    return { ok: true, room: row };
  }

  const pattern = `%${escapeLike(cleanQuery.toLowerCase())}%`;
  const candidates = db.db
    .prepare(
      `
      SELECT *
      FROM agent_chat_rooms
      WHERE LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(id) LIKE ? ESCAPE '\\'
      ORDER BY archived ASC, pinned DESC, updated_at DESC, rowid DESC
      LIMIT 40
    `
    )
    .all(pattern, pattern);

  if (candidates.length === 0) {
    return { ok: false, error: `未找到标题包含「${cleanQuery}」的会话。` };
  }

  const permitted = candidates.filter((r) => perm.isRoomPermitted(r));
  if (permitted.length === 0) {
    return { ok: false, error: PERMISSION_DENIED_ERROR };
  }

  // Prefer exact case-insensitive name match among permitted non-archived rooms, else first (non-archived most recent)
  const lowerQuery = cleanQuery.toLowerCase();
  const exactActive = permitted.find(
    (r) => !Number(r.archived || 0) && String(r.name || '').trim().toLowerCase() === lowerQuery
  );
  const exactAny = permitted.find((r) => String(r.name || '').trim().toLowerCase() === lowerQuery);
  return { ok: true, room: exactActive || exactAny || permitted[0] };
}

async function resolveRoleInfo(db, dsh, roleId) {
  const cleanId = String(roleId || '').trim();
  if (!cleanId) return null;
  if (dsh && typeof dsh.fetchRoles === 'function') {
    try {
      const roles = await dsh.fetchRoles({ includeRemote: true });
      const found = Array.isArray(roles) ? roles.find((r) => r && r.id === cleanId) : null;
      if (found) return found;
    } catch {
      // Fallback to DB/builtin
    }
  }
  try {
    const dbRow = db.db.prepare('SELECT * FROM agent_chat_roles WHERE id = ?').get(cleanId);
    if (dbRow) {
      return {
        id: dbRow.id,
        name: dbRow.name || dbRow.id,
        enabled: dbRow.enabled !== 0,
      };
    }
  } catch {
    // Table may not exist in minimal unit-test DBs
  }
  const builtin = BUILTIN_DSH_ROLES.find((r) => r.id === cleanId);
  if (builtin) return { ...builtin, enabled: true };
  return null;
}

async function handleSessionList({ db, perm, args = {} }) {
  const rawScope = String(args.scope || '').trim().toLowerCase();
  const rawKind = String(args.kind || 'all').trim().toLowerCase();
  const rawRoleId = String(args.roleId || '').trim();
  const includeArchived = args.includeArchived !== false;
  const query = String(args.query || '').trim();
  const limit = clampInt(args.limit, 20, 1, 50);

  if (rawKind && !VALID_LIST_KINDS.has(rawKind)) {
    return { ok: false, error: `不支持的 kind 参数：${rawKind}（可选：all / assistant / dm / channel）` };
  }

  // Strict non-global boundary: reject explicit cross-role or assistant/channel probing
  if (!perm.isGlobal) {
    if (rawKind === 'assistant' || rawKind === 'channel') {
      return { ok: false, error: PERMISSION_DENIED_ERROR };
    }
    if (rawRoleId && perm.allowedRoleId && rawRoleId !== perm.allowedRoleId) {
      return { ok: false, error: PERMISSION_DENIED_ERROR };
    }
  }

  const whereClauses = [];
  const params = [];

  if (!perm.isGlobal) {
    // Force strictly to own DM group + own child subagents
    if (perm.callerRoomId) {
      whereClauses.push(
        "((r.kind = 'dm' AND (r.session_group_id = ? OR (r.session_group_id = '' AND r.default_role_id = ?))) OR r.parent_room_id = ?)"
      );
      params.push(perm.allowedGroupId, perm.allowedRoleId, perm.callerRoomId);
    } else {
      whereClauses.push(
        "(r.kind = 'dm' AND (r.session_group_id = ? OR (r.session_group_id = '' AND r.default_role_id = ?)))"
      );
      params.push(perm.allowedGroupId, perm.allowedRoleId);
    }
  } else {
    const effectiveScope = rawScope === 'self' ? 'self' : 'all';
    if (effectiveScope === 'self') {
      const selfGroupId = perm.allowedGroupId || ASSISTANT_ROOM_ID;
      whereClauses.push(
        "(r.kind IN ('assistant', 'dm') AND (r.session_group_id = ? OR (r.session_group_id = '' AND r.id = ?)))"
      );
      params.push(selfGroupId, selfGroupId);
    } else if (rawKind === 'all') {
      whereClauses.push("r.kind IN ('assistant', 'dm', 'channel')");
    } else {
      whereClauses.push('r.kind = ?');
      params.push(rawKind);
    }

    if (rawRoleId) {
      whereClauses.push('r.default_role_id = ?');
      params.push(rawRoleId);
    }
  }

  if (!includeArchived) {
    whereClauses.push('r.archived = 0');
  }

  if (query) {
    const pattern = `%${escapeLike(query.toLowerCase())}%`;
    whereClauses.push("(LOWER(r.name) LIKE ? ESCAPE '\\' OR LOWER(r.id) LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const rows = db.db
    .prepare(
      `
      SELECT
        r.id,
        r.name,
        r.kind,
        r.default_role_id,
        r.session_group_id,
        r.parent_room_id,
        r.archived,
        r.settled,
        r.pinned,
        r.updated_at,
        (SELECT COUNT(*) FROM agent_chat_messages m WHERE m.room_id = r.id AND m.sender_type IN ('user', 'agent')) AS msg_count,
        (SELECT COUNT(*) FROM agent_chat_messages m WHERE m.room_id = r.id AND m.sender_type = 'agent' AND m.status IN ('running', 'queued')) AS running_count
      FROM agent_chat_rooms r
      ${whereSql}
      ORDER BY r.archived ASC, r.pinned DESC, r.updated_at DESC, r.rowid DESC
    `
    )
    .all(...params);

  const safeRows = rows.filter((r) => perm.isRoomPermitted(r));
  const total = safeRows.length;
  let activeCount = 0;
  let archivedCount = 0;
  for (const r of safeRows) {
    if (Number(r.archived || 0) !== 0) archivedCount += 1;
    else activeCount += 1;
  }

  const sessions = safeRows.slice(0, limit).map((r) => {
    const title = String(r.name || '新对话').trim() || '新对话';
    return {
      roomId: r.id,
      title,
      kind: r.kind,
      roleId: String(r.default_role_id || ''),
      archived: Boolean(r.archived),
      settled: Boolean(r.settled),
      pinned: Boolean(r.pinned),
      msgCount: Number(r.msg_count || 0),
      runningCount: Number(r.running_count || 0),
      updatedAt: String(r.updated_at || ''),
      isCurrent: Boolean(perm.callerRoomId && r.id === perm.callerRoomId),
      link: formatSessionLink(r.id, title),
    };
  });

  return {
    ok: true,
    total,
    activeCount,
    archivedCount,
    sessions,
  };
}

async function handleSessionRead({ db, perm, args = {} }) {
  const resolved = resolveTargetRoom(db, perm, {
    roomId: args.roomId,
    titleQuery: args.titleQuery,
  });
  if (!resolved.ok) return resolved;

  const targetRoom = resolved.room;
  const limit = clampInt(args.limit, 15, 1, 40);
  const includeCleared = Boolean(args.includeCleared);

  const allRows = db.db
    .prepare(
      `
      SELECT id, sender_type, sender_name, role_id, status, content, created_at
      FROM agent_chat_messages
      WHERE room_id = ?
      ORDER BY created_at ASC, rowid ASC
    `
    )
    .all(targetRoom.id);

  let lastDividerIdx = -1;
  const explicitDividerId = String(targetRoom.divider_msg_id || '').trim();
  for (let i = 0; i < allRows.length; i++) {
    const m = allRows[i];
    if (m.sender_type === 'divider' || (explicitDividerId && m.id === explicitDividerId)) {
      lastDividerIdx = i;
    }
  }

  const isReadableMsg = (m) => m && (m.sender_type === 'user' || m.sender_type === 'agent');
  let selectedRows = [];
  let note = '';

  if (!includeCleared && lastDividerIdx >= 0) {
    const postDivider = allRows.slice(lastDividerIdx + 1).filter(isReadableMsg);
    if (postDivider.length > 0) {
      selectedRows = postDivider.slice(-limit);
    } else {
      selectedRows = allRows.filter(isReadableMsg).slice(-limit);
      if (selectedRows.length > 0) {
        note = 'from_archived_segment';
      }
    }
  } else {
    selectedRows = allRows.filter(isReadableMsg).slice(-limit);
  }

  // Keep total payload compact (<= 9000 chars across all returned excerpts)
  const MAX_TOTAL_CHARS = 9000;
  let totalChars = 0;
  const compacted = [];
  for (let i = selectedRows.length - 1; i >= 0; i--) {
    const m = selectedRows[i];
    const excerpt = truncateText(m.content, 600);
    if (totalChars + excerpt.length > MAX_TOTAL_CHARS && compacted.length > 0) {
      break;
    }
    totalChars += excerpt.length;
    compacted.push({
      id: m.id,
      senderType: m.sender_type,
      senderName: String(m.sender_name || ''),
      roleId: String(m.role_id || ''),
      status: String(m.status || 'completed'),
      content: excerpt,
      createdAt: String(m.created_at || ''),
    });
  }
  compacted.reverse();

  const title = String(targetRoom.name || '新对话').trim() || '新对话';
  return {
    ok: true,
    roomId: targetRoom.id,
    title,
    kind: targetRoom.kind,
    roleId: String(targetRoom.default_role_id || ''),
    archived: Boolean(targetRoom.archived),
    settled: Boolean(targetRoom.settled),
    link: formatSessionLink(targetRoom.id, title),
    messageCount: compacted.length,
    ...(note ? { note } : {}),
    messages: compacted,
  };
}

async function handleSessionCreate({
  db,
  dsh,
  perm,
  callerRoom,
  callerRole,
  args = {},
  emitEvent = null,
  dispatchMessage = null,
}) {
  const rawKind = String(args.kind || '').trim().toLowerCase();
  const rawRoleId = String(args.roleId || '').trim();
  const initialMessage = String(args.initialMessage || '').trim();

  let effectiveKind = 'assistant';
  let effectiveRoleId = 'chief';

  if (!perm.isGlobal) {
    if (rawKind && rawKind !== 'dm') {
      return { ok: false, error: PERMISSION_DENIED_ERROR };
    }
    if (rawRoleId && perm.allowedRoleId && rawRoleId !== perm.allowedRoleId) {
      return { ok: false, error: PERMISSION_DENIED_ERROR };
    }
    if (!perm.allowedRoleId) {
      return { ok: false, error: '无法确定当前 1v1 角色身份，无法新建会话。' };
    }
    effectiveKind = 'dm';
    effectiveRoleId = perm.allowedRoleId;
  } else {
    if (rawKind && rawKind !== 'assistant' && rawKind !== 'dm') {
      return { ok: false, error: `不支持的会话类型：${rawKind}（仅支持 assistant 或 dm）` };
    }
    if (rawRoleId && rawRoleId !== 'chief') {
      effectiveKind = 'dm';
      effectiveRoleId = rawRoleId;
    } else if (rawKind === 'dm' && rawRoleId === 'chief') {
      effectiveKind = 'assistant';
      effectiveRoleId = 'chief';
    } else if (rawKind === 'dm' && !rawRoleId) {
      return { ok: false, error: '创建 dm 会话时必须提供 roleId。' };
    } else {
      effectiveKind = 'assistant';
      effectiveRoleId = 'chief';
    }
  }

  let roleName = effectiveRoleId === 'chief' ? '小黑' : effectiveRoleId;
  if (effectiveKind === 'dm') {
    const roleInfo = await resolveRoleInfo(db, dsh, effectiveRoleId);
    if (!roleInfo) {
      return { ok: false, error: `角色 ${effectiveRoleId} 不存在，无法新建会话。` };
    }
    if (roleInfo.enabled === false) {
      return { ok: false, error: `角色 ${effectiveRoleId} 已禁用，无法新建会话。` };
    }
    roleName = roleInfo.name || effectiveRoleId;
  }

  const title = sanitizeTitle(args.title, 60) || '新对话';
  const ts = nowIso();
  const rand4 = crypto.randomBytes(2).toString('hex');
  const stamp = Date.now().toString(36);
  const roomId =
    effectiveKind === 'assistant'
      ? `room-assistant-s-${stamp}-${rand4}`
      : `room-dm-${effectiveRoleId}-s-${stamp}-${rand4}`;
  const sessionGroupId =
    effectiveKind === 'assistant' ? ASSISTANT_ROOM_ID : `room-dm-${effectiveRoleId}`;
  const memberRoleIds = [effectiveRoleId];
  const autoEgmReview = effectiveKind === 'assistant' ? 1 : 0;
  const description =
    effectiveKind === 'assistant'
      ? '主助理独立对话会话'
      : `与 ${roleName} 的 1v1 独立对话会话`;

  const effCfg = typeof dsh?.getEffectiveConfig === 'function' ? dsh.getEffectiveConfig() : {};
  const contextBudgetTokens = clampInt(effCfg?.contextBudgetTokens, 12000, 1000, 128000);
  const continuousWindowSec = clampInt(effCfg?.continuousWindowSec, 180, 10, 3600);
  const idleSplitMinutes = clampInt(effCfg?.idleSplitMinutes, 30, 1, 1440);

  db.db
    .prepare(
      `
      INSERT INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
        idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
        dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
        archived, session_group_id, last_read_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, '', '', ?, 0, ?, 'agent_tool', ?, '', 0, ?, ?, ?, ?)
    `
    )
    .run(
      roomId,
      title,
      description,
      effectiveRoleId,
      JSON.stringify(memberRoleIds),
      autoEgmReview,
      contextBudgetTokens,
      continuousWindowSec,
      idleSplitMinutes,
      effectiveRoleId,
      `conv-${roomId}`,
      effectiveKind,
      perm.callerRoomId || '',
      sessionGroupId,
      ts,
      ts,
      ts
    );

  if (typeof db.addAudit === 'function') {
    try {
      db.addAudit({
        actor: perm.callerRoleId || 'agent_tool',
        module: 'agent_chat',
        action: 'session_tool_create',
        target: roomId,
        detail: `Created ${effectiveKind} session "${title}" (role=${effectiveRoleId}, group=${sessionGroupId})`,
      });
    } catch {
      // Non-fatal audit error
    }
  }

  emitEvent?.('room_updated', { roomId, action: 'session_created', at: ts });
  emitEvent?.('rooms_changed', { roomId, action: 'session_created', at: ts });

  let dispatched = false;
  let dispatchMsgId = '';
  let dispatchError = '';
  if (initialMessage && typeof dispatchMessage === 'function') {
    try {
      const dispatchRes = await dispatchMessage({
        roomId,
        content: initialMessage,
        callerRoom,
        callerRole,
      });
      if (dispatchRes && dispatchRes.ok === false) {
        dispatchError = String(dispatchRes.error || '首条消息派发失败');
      } else {
        dispatched = true;
        dispatchMsgId = String(dispatchRes?.userMessage?.id || dispatchRes?.messageId || '');
      }
    } catch (err) {
      dispatchError = String(err?.message || err || '首条消息派发异常');
    }
  }

  return {
    ok: true,
    roomId,
    title,
    kind: effectiveKind,
    roleId: effectiveRoleId,
    dispatched,
    ...(dispatchMsgId ? { dispatchMsgId } : {}),
    ...(dispatchError ? { dispatchError } : {}),
    link: formatSessionLink(roomId, title),
  };
}

async function handleSessionSend({
  db,
  perm,
  callerRoom,
  callerRole,
  args = {},
  emitEvent = null,
  dispatchMessage = null,
}) {
  const message = String(args.message || '').trim();
  if (!message) {
    return { ok: false, error: 'message 不能为空，请提供要发送的消息或任务指令。' };
  }

  const resolved = resolveTargetRoom(db, perm, {
    roomId: args.roomId,
    titleQuery: args.titleQuery,
  });
  if (!resolved.ok) return resolved;

  const targetRoom = resolved.room;
  if (perm.callerRoomId && targetRoom.id === perm.callerRoomId) {
    return { ok: false, error: SELF_SEND_FORBIDDEN_ERROR };
  }

  if (typeof dispatchMessage !== 'function') {
    return { ok: false, error: '当前环境未挂载会话消息派发器，无法向目标会话发送消息。' };
  }

  const ts = nowIso();
  const wasArchived = Number(targetRoom.archived || 0) !== 0;
  const wasSettled = Number(targetRoom.settled || 0) !== 0;
  if (wasArchived || wasSettled) {
    db.db
      .prepare('UPDATE agent_chat_rooms SET archived = 0, settled = 0, updated_at = ? WHERE id = ?')
      .run(ts, targetRoom.id);
    emitEvent?.('room_updated', {
      roomId: targetRoom.id,
      action: wasArchived ? 'session_unarchive' : 'session_unsettle',
      settled: false,
      at: ts,
    });
  }

  const dispatchRes = await dispatchMessage({
    roomId: targetRoom.id,
    content: message,
    callerRoom,
    callerRole,
  });
  if (dispatchRes && dispatchRes.ok === false) {
    return { ok: false, error: String(dispatchRes.error || '向目标会话派发消息失败。') };
  }

  const messageId = String(dispatchRes?.userMessage?.id || dispatchRes?.messageId || '');
  emitEvent?.('rooms_changed', { roomId: targetRoom.id, action: 'session_dispatched', at: ts });

  const title = String(targetRoom.name || '新对话').trim() || '新对话';
  return {
    ok: true,
    roomId: targetRoom.id,
    title,
    dispatched: true,
    messageId,
    link: formatSessionLink(targetRoom.id, title),
  };
}

async function handleSessionManage({
  db,
  perm,
  args = {},
  emitEvent = null,
  stopRoom = null,
}) {
  const action = String(args.action || '').trim().toLowerCase();
  if (action === 'delete' || action === 'remove' || action === 'destroy') {
    return { ok: false, error: DELETE_FORBIDDEN_ERROR };
  }
  if (!VALID_MANAGE_ACTIONS.has(action)) {
    return {
      ok: false,
      error: `不支持的管理操作：${action || '(空)'}（仅支持 archive / unarchive / settle / unsettle / rename / pin / unpin / stop）。`,
    };
  }

  const resolved = resolveTargetRoom(db, perm, {
    roomId: args.roomId,
    titleQuery: args.titleQuery,
  });
  if (!resolved.ok) return resolved;

  const targetRoom = resolved.room;
  const ts = nowIso();
  let nextTitle = String(targetRoom.name || '新对话').trim() || '新对话';
  let nextSettled = Boolean(targetRoom.settled);
  let extra = {};

  if (action === 'archive') {
    nextSettled = false;
    db.db
      .prepare('UPDATE agent_chat_rooms SET archived = 1, settled = 0, updated_at = ? WHERE id = ?')
      .run(ts, targetRoom.id);
  } else if (action === 'unarchive') {
    db.db
      .prepare('UPDATE agent_chat_rooms SET archived = 0, updated_at = ? WHERE id = ?')
      .run(ts, targetRoom.id);
  } else if (action === 'settle') {
    // Only settle non-archived sessions; keep archived and settled mutually exclusive
    const isAlreadyArchived = Number(targetRoom.archived || 0) !== 0;
    nextSettled = !isAlreadyArchived;
    db.db
      .prepare('UPDATE agent_chat_rooms SET settled = ?, updated_at = ? WHERE id = ?')
      .run(nextSettled ? 1 : 0, ts, targetRoom.id);
  } else if (action === 'unsettle') {
    nextSettled = false;
    db.db
      .prepare('UPDATE agent_chat_rooms SET settled = 0, updated_at = ? WHERE id = ?')
      .run(ts, targetRoom.id);
  } else if (action === 'rename') {
    const cleanTitle = sanitizeTitle(args.newTitle, 60);
    if (!cleanTitle) {
      return { ok: false, error: '重命名操作必须提供非空的 newTitle（不超过 60 字）。' };
    }
    db.db
      .prepare('UPDATE agent_chat_rooms SET name = ?, updated_at = ? WHERE id = ?')
      .run(cleanTitle, ts, targetRoom.id);
    nextTitle = cleanTitle;
  } else if (action === 'pin') {
    db.db
      .prepare('UPDATE agent_chat_rooms SET pinned = 1, updated_at = ? WHERE id = ?')
      .run(ts, targetRoom.id);
  } else if (action === 'unpin') {
    db.db
      .prepare('UPDATE agent_chat_rooms SET pinned = 0, updated_at = ? WHERE id = ?')
      .run(ts, targetRoom.id);
  } else if (action === 'stop') {
    const stopRes = typeof stopRoom === 'function' ? await stopRoom(targetRoom.id) : { cancelledCount: 0 };
    extra = { cancelledCount: Number(stopRes?.cancelledCount || 0) };
  }

  if (typeof db.addAudit === 'function') {
    try {
      db.addAudit({
        actor: perm.callerRoleId || 'agent_tool',
        module: 'agent_chat',
        action: `session_tool_${action}`,
        target: targetRoom.id,
        detail: `Session manage action=${action} on "${nextTitle}"`,
      });
    } catch {
      // Non-fatal audit error
    }
  }

  emitEvent?.('room_updated', {
    roomId: targetRoom.id,
    action: `session_${action}`,
    settled: nextSettled,
    at: ts,
  });
  emitEvent?.('rooms_changed', {
    roomId: targetRoom.id,
    action: `session_${action}`,
    settled: nextSettled,
    at: ts,
  });

  return {
    ok: true,
    roomId: targetRoom.id,
    title: nextTitle,
    action,
    settled: nextSettled,
    ...extra,
    link: formatSessionLink(targetRoom.id, nextTitle),
  };
}

export async function executeSessionTool({
  db,
  dsh = null,
  callerRoom = null,
  callerRole = null,
  callerScope = 'auto',
  toolName,
  args = {},
  emitEvent = null,
  dispatchMessage = null,
  stopRoom = null,
} = {}) {
  if (!db?.db) {
    return { ok: false, error: '数据库实例未就绪，无法执行会话管理工具。' };
  }

  const normalizedName = String(toolName || '')
    .trim()
    .replace(/^hub_/, '');
  const safeArgs = args && typeof args === 'object' ? args : {};
  const perm = buildPermissionContext({ callerRoom, callerRole, callerScope });

  try {
    switch (normalizedName) {
      case 'session_list':
        return await handleSessionList({ db, perm, args: safeArgs });
      case 'session_read':
        return await handleSessionRead({ db, perm, args: safeArgs });
      case 'session_create':
        return await handleSessionCreate({
          db,
          dsh,
          perm,
          callerRoom,
          callerRole,
          args: safeArgs,
          emitEvent,
          dispatchMessage,
        });
      case 'session_send':
        return await handleSessionSend({
          db,
          perm,
          callerRoom,
          callerRole,
          args: safeArgs,
          emitEvent,
          dispatchMessage,
        });
      case 'session_manage':
        return await handleSessionManage({
          db,
          perm,
          args: safeArgs,
          emitEvent,
          stopRoom,
        });
      default:
        return { ok: false, error: `未知的会话工具：${String(toolName || '')}` };
    }
  } catch (err) {
    return {
      ok: false,
      error: `执行会话工具 ${normalizedName || toolName} 失败：${String(err?.message || err)}`,
    };
  }
}
