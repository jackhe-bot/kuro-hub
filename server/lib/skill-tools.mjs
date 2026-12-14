import { generateId } from '../db.mjs';
import { emitAgentChatEvent } from './agent-chat-events.mjs';

const SAFE_SKILL_ROLE_ID_RE = /^[a-zA-Z0-9_-]{1,65}$/;
const SKILL_WRITE_DEFAULT_ROLES = Object.freeze(new Set(['chief', 'developer', 'operator']));
const SELF_ADMIN_TOKEN_KEY_RE =
  /(?:kuro[_-]?hub|homenet(?:[_-]?hub)?)[_-]?(?:admin|api|auth|session|bearer|root)[_-]?(?:token|key|secret|cookie)/i;
const SELF_INTERNAL_API_RE = /\/api\/(?:agent-chat|mcp|vault|settings|auth)(?:\/|\b)/i;

function nowIso() {
  return new Date().toISOString();
}

function parseJsonSafe(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function normalizeRoleList({ roleId = '', roleIds = [] } = {}) {
  const out = [];
  const pushRole = (val) => {
    const clean = String(val ?? '').trim();
    if (!clean) return;
    if (!out.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      out.push(clean);
    }
  };
  if (Array.isArray(roleIds)) {
    for (const r of roleIds) pushRole(r);
  }
  if (roleId) pushRole(roleId);
  return out;
}

function mapRawSkillRow(row) {
  if (!row) return null;
  const parsedRoleIds = parseJsonSafe(row.role_ids_json, []);
  const roleIds = Array.isArray(parsedRoleIds)
    ? parsedRoleIds.map((r) => String(r ?? '').trim()).filter(Boolean)
    : [];
  return {
    id: String(row.id || '').trim(),
    name: String(row.name || '').trim(),
    command: String(row.command || '').trim(),
    category: String(row.category || 'general').trim() || 'general',
    description: String(row.description || '').trim(),
    instruction: String(row.instruction || ''),
    enabled: row.enabled !== 0,
    roleIds,
    sourceUrl: String(row.source_url || '').trim(),
  };
}

function readAllSkillRows(db) {
  if (!db?.db) return [];
  try {
    return db.db
      .prepare('SELECT * FROM agent_chat_skills ORDER BY updated_at DESC, rowid ASC')
      .all()
      .map(mapRawSkillRow)
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function isSkillAccessibleToRole(skillRoleIds = [], callerRoleId = '') {
  const requiredRole = String(callerRoleId ?? '').trim().toLowerCase();
  if (!requiredRole) return true;
  if (!Array.isArray(skillRoleIds) || skillRoleIds.length === 0) return false;
  return skillRoleIds.some((r) => {
    const clean = String(r ?? '').trim().toLowerCase();
    return clean === '*' || clean === requiredRole;
  });
}

function isSkillAccessibleToRoles(skillRoleIds = [], requiredRoles = []) {
  if (!Array.isArray(requiredRoles) || requiredRoles.length === 0) return true;
  return requiredRoles.every((roleId) => isSkillAccessibleToRole(skillRoleIds, roleId));
}

function normalizeCommandKey(raw) {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean) return '';
  const bare = clean.replace(/^\/+/, '');
  return bare ? `/${bare}` : '';
}

function normalizeSkillRoleIds(rawRoleIds) {
  if (!Array.isArray(rawRoleIds)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawRoleIds) {
    const id = String(item ?? '').trim();
    if (!id) continue;
    if (id === '*' || SAFE_SKILL_ROLE_ID_RE.test(id)) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

function sanitizeSkillSourceUrl(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return { ok: true, value: '' };
  if (str.length > 500) {
    return { ok: false, error: '关联链接格式无效，长度不能超过 500 字符。' };
  }
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    return { ok: false, error: '关联链接格式无效，仅支持 http:// 或 https://。' };
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return { ok: false, error: '关联链接格式无效，仅支持 http:// 或 https://。' };
  }
  return { ok: true, value: str };
}

export function parseSkillMarkdown(markdown = '') {
  const raw = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return { name: '', description: '', command: '', category: 'general', instruction: '' };

  let name = '';
  let description = '';
  let command = '';
  let category = 'general';
  let body = raw;

  const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (fmMatch) {
    const fmBlock = fmMatch[1];
    body = String(fmMatch[2] || '').trim();
    for (const line of fmBlock.split('\n')) {
      const m = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim().replace(/^["']|["']$/g, '').trim();
      if (key === 'name' && val) name = val;
      else if (key === 'description' && val) description = val;
      else if (key === 'command' && val) command = val;
      else if (key === 'category' && val) category = val;
    }
  }

  if (!name) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) name = h1[1].trim().slice(0, 64);
  }
  return {
    name: name.slice(0, 64),
    description: description.slice(0, 400),
    command: command ? (command.startsWith('/') ? command : `/${command}`).slice(0, 32) : '',
    category: category.slice(0, 32) || 'general',
    instruction: body.slice(0, 12000),
  };
}

export function canWriteSkills(context = {}) {
  const mode = String(context?.roomPermissionMode || context?.permissionMode || '')
    .trim()
    .toLowerCase();
  if (mode === 'sandbox') return false;
  if (context?.allowSkillWrite === true) return true;
  const rid = String(context?.roleId || '').trim().toLowerCase();
  if (rid && SKILL_WRITE_DEFAULT_ROLES.has(rid)) return true;
  const rawScopes = context?.coreScopes;
  if (Array.isArray(rawScopes) || rawScopes instanceof Set) {
    for (const s of rawScopes) {
      const cleanScope = String(s ?? '').trim().toLowerCase();
      if (cleanScope === 'write' || cleanScope === 'high_risk') {
        return true;
      }
    }
  }
  return false;
}

export function checkSelfAdminTokenCaptureGuard({
  secretKey = '',
  key = '',
  targetKey = '',
  targetHost = '',
  reason = '',
  label = '',
} = {}) {
  const rawKey = String(secretKey || key || targetKey || '')
    .trim()
    .replace(/^vault:\/\//i, '')
    .trim();
  const hostStr = String(targetHost || '').trim();
  const reasonStr = String(reason || '').trim();
  const labelStr = String(label || '').trim();

  const keyBlocked = Boolean(rawKey && SELF_ADMIN_TOKEN_KEY_RE.test(rawKey));
  const labelBlocked = Boolean(labelStr && SELF_ADMIN_TOKEN_KEY_RE.test(labelStr));
  const internalApiBlocked = Boolean(
    SELF_INTERNAL_API_RE.test(hostStr) ||
      SELF_INTERNAL_API_RE.test(reasonStr) ||
      /\/api\/agent-chat\//i.test(`${hostStr} ${reasonStr} ${labelStr}`)
  );

  if (keyBlocked || labelBlocked || internalApiBlocked) {
    return {
      blocked: true,
      code: 'SELF_ADMIN_TOKEN_CAPTURE_FORBIDDEN',
      error:
        '禁止采集 Kuro Hub 自身的管理员或会话凭据（如 kuro_hub_admin_token / homenet_admin_token）去调用本系统内部 /api/agent-chat/* 接口。请直接使用原生内置工具（例如 skill_upsert 更新技能）；若当前角色无写入权限，请整理好完整变更内容并通过 capability_handoff 交接给 @群管家 执行。',
    };
  }
  return { blocked: false, code: '', error: '' };
}

export function listAccessibleSkills(db, { roleId = '', roleIds = [], category = '' } = {}) {
  const requiredRoles = normalizeRoleList({ roleId, roleIds });
  const catFilter = String(category ?? '').trim().toLowerCase();
  const rows = readAllSkillRows(db);

  const skills = rows
    .filter((sk) => {
      if (!sk.enabled) return false;
      if (!isSkillAccessibleToRoles(sk.roleIds, requiredRoles)) return false;
      if (catFilter && sk.category.toLowerCase() !== catFilter) return false;
      return true;
    })
    .map((sk) => ({
      id: sk.id,
      name: sk.name,
      command: sk.command,
      category: sk.category,
      description: sk.description,
      sourceUrl: sk.sourceUrl,
      roleIds: sk.roleIds,
    }));

  return {
    ok: true,
    total: skills.length,
    ...(requiredRoles.length === 1 ? { roleId: requiredRoles[0] } : {}),
    skills,
    summary: `共 ${skills.length} 个可用技能`,
  };
}

export function loadSkillByQuery(db, { skill = '', roleId = '', roleIds = [] } = {}) {
  const query = String(skill ?? '').trim();
  if (!query) {
    return {
      ok: false,
      statusCode: 400,
      error: '参数 skill 不能为空，请传入技能 ID、/command 指令或技能名称。',
    };
  }

  const requiredRoles = normalizeRoleList({ roleId, roleIds });
  const rows = readAllSkillRows(db);
  const queryLower = query.toLowerCase();
  const queryCmd = normalizeCommandKey(query);

  const pickBestCandidate = (candidates) => {
    if (!candidates.length) return null;
    const accessibleEnabled = candidates.find(
      (sk) => sk.enabled && isSkillAccessibleToRoles(sk.roleIds, requiredRoles)
    );
    return accessibleEnabled || candidates[0];
  };

  // Match priority: 1) exact id -> 2) command (with/without leading '/') -> 3) exact/case-insensitive name
  const byId = rows.filter((sk) => sk.id === query);
  const byCommand =
    byId.length > 0 || !queryCmd
      ? []
      : rows.filter((sk) => sk.command && normalizeCommandKey(sk.command) === queryCmd);
  const byExactName =
    byId.length > 0 || byCommand.length > 0
      ? []
      : rows.filter((sk) => sk.name === query);
  const byCaseInsensitiveName =
    byId.length > 0 || byCommand.length > 0 || byExactName.length > 0
      ? []
      : rows.filter((sk) => sk.name.toLowerCase() === queryLower);

  const matched =
    pickBestCandidate(byId) ||
    pickBestCandidate(byCommand) ||
    pickBestCandidate(byExactName) ||
    pickBestCandidate(byCaseInsensitiveName);

  if (!matched) {
    return {
      ok: false,
      statusCode: 404,
      error: `未找到技能「${query}」，可先调用 skill_list 查看当前角色可用的技能目录。`,
    };
  }

  if (!matched.enabled) {
    return {
      ok: false,
      statusCode: 403,
      error: `技能「${matched.name || query}」当前已被禁用，无法加载。`,
    };
  }

  if (!isSkillAccessibleToRoles(matched.roleIds, requiredRoles)) {
    const deniedRole = requiredRoles.find((r) => !isSkillAccessibleToRole(matched.roleIds, r)) || requiredRoles[0];
    return {
      ok: false,
      statusCode: 403,
      error: `权限不足：技能「${matched.name || query}」未绑定到角色「${deniedRole}」，拒绝加载。`,
    };
  }

  return {
    ok: true,
    id: matched.id,
    name: matched.name,
    command: matched.command,
    category: matched.category,
    description: matched.description,
    instruction: matched.instruction,
    sourceUrl: matched.sourceUrl,
    summary: `已加载技能「${matched.name}」${matched.command ? ` (${matched.command})` : ''}（${matched.instruction.length} 字）`,
  };
}

export function upsertSkill(db, args = {}, context = {}) {
  const mode = String(context?.roomPermissionMode || context?.permissionMode || '')
    .trim()
    .toLowerCase();
  if (mode === 'sandbox') {
    return {
      ok: false,
      statusCode: 403,
      denied: true,
      error: '当前会话处于沙箱只读模式（sandbox），禁止执行 skill_upsert 写入或修改技能。',
    };
  }

  if (!canWriteSkills(context)) {
    const rid = String(context?.roleId || '').trim() || '当前角色';
    return {
      ok: false,
      statusCode: 403,
      denied: true,
      error: `权限不足：角色「${rid}」无技能写入权限（skill_upsert）。请勿索要 kuro_hub_admin_token，请整理好完整技能变更内容并通过 capability_handoff 交接给 @群管家 执行写入。`,
    };
  }

  if (!db?.db) {
    return {
      ok: false,
      statusCode: 500,
      error: '数据库未初始化，无法写入技能。',
    };
  }

  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const hasMarkdown = typeof safeArgs.markdown === 'string' && safeArgs.markdown.trim().length > 0;
  const parsedMd = hasMarkdown ? parseSkillMarkdown(safeArgs.markdown) : null;

  const idQuery = String(safeArgs.id ?? '').trim();
  const rawCommandInput =
    safeArgs.command !== undefined
      ? String(safeArgs.command ?? '').trim()
      : String(parsedMd?.command || '').trim();
  const cmdQuery = normalizeCommandKey(rawCommandInput);
  const nameQuery = String(safeArgs.name ?? parsedMd?.name ?? '').trim();

  const rows = readAllSkillRows(db);
  let existing = null;
  if (idQuery) {
    existing = rows.find((sk) => sk.id === idQuery) || null;
  }
  if (!existing && cmdQuery) {
    existing = rows.find((sk) => sk.command && normalizeCommandKey(sk.command) === cmdQuery) || null;
  }
  if (!existing && nameQuery) {
    existing =
      rows.find((sk) => sk.name === nameQuery) ||
      rows.find((sk) => sk.name.toLowerCase() === nameQuery.toLowerCase()) ||
      null;
  }

  const actor = String(context?.actor || context?.roleId || 'agent').trim() || 'agent';
  const reason = String(safeArgs.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const ts = nowIso();

  if (existing) {
    const name = String(safeArgs.name ?? parsedMd?.name ?? existing.name).trim().slice(0, 64);
    if (!name) {
      return { ok: false, statusCode: 400, error: '技能名称（name）不能为空。' };
    }
    const instruction = String(
      safeArgs.instruction ?? parsedMd?.instruction ?? existing.instruction
    )
      .trim()
      .slice(0, 12000);
    if (!instruction) {
      return { ok: false, statusCode: 400, error: '技能指令正文（instruction）不能为空。' };
    }
    const rawCmd =
      safeArgs.command !== undefined
        ? String(safeArgs.command ?? '').trim().slice(0, 32)
        : parsedMd?.command || existing.command;
    const command = rawCmd ? (rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`).slice(0, 32) : '';
    const category =
      String(safeArgs.category ?? parsedMd?.category ?? existing.category).trim().slice(0, 32) ||
      'general';
    const description = String(
      safeArgs.description ?? parsedMd?.description ?? existing.description
    )
      .trim()
      .slice(0, 400);
    const enabled =
      safeArgs.enabled !== undefined ? Boolean(safeArgs.enabled) : Boolean(existing.enabled);
    const roleIds =
      safeArgs.roleIds !== undefined || safeArgs.role_ids !== undefined
        ? normalizeSkillRoleIds(safeArgs.roleIds ?? safeArgs.role_ids)
        : existing.roleIds;
    let sourceUrl = existing.sourceUrl;
    if (safeArgs.sourceUrl !== undefined || safeArgs.source_url !== undefined) {
      const checkedUrl = sanitizeSkillSourceUrl(safeArgs.sourceUrl ?? safeArgs.source_url);
      if (!checkedUrl.ok) {
        return { ok: false, statusCode: 400, error: checkedUrl.error };
      }
      sourceUrl = checkedUrl.value;
    }

    let backupRecorded = false;
    if (typeof db.addAudit === 'function') {
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'skill_backup',
        target: existing.id,
        detail: JSON.stringify({
          reason,
          previous: {
            id: existing.id,
            command: existing.command,
            name: existing.name,
            category: existing.category,
            description: existing.description,
            instruction: existing.instruction,
            sourceUrl: existing.sourceUrl,
            roleIds: existing.roleIds,
            enabled: existing.enabled,
          },
        }),
      });
      backupRecorded = true;
    }

    db.db
      .prepare(`
        UPDATE agent_chat_skills
        SET name = ?, command = ?, category = ?, description = ?, instruction = ?,
            enabled = ?, role_ids_json = ?, source_url = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        name,
        command,
        category,
        description,
        instruction,
        enabled ? 1 : 0,
        JSON.stringify(roleIds),
        sourceUrl,
        ts,
        existing.id
      );

    const updatedRaw = db.db
      .prepare('SELECT * FROM agent_chat_skills WHERE id = ?')
      .get(existing.id);
    const updatedRow = mapRawSkillRow(updatedRaw);

    if (typeof db.addAudit === 'function') {
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'skill_upsert',
        target: existing.id,
        detail: `Updated skill "${name}"${command ? ` (${command})` : ''} (enabled=${enabled}, roles=[${roleIds.join(',')}]${reason ? `, reason=${reason}` : ''})`,
      });
    }

    try {
      emitAgentChatEvent('skills_changed', {
        action: 'updated',
        skillId: existing.id,
        at: ts,
      });
    } catch {
      // Non-fatal SSE notification
    }

    return {
      ok: true,
      action: 'updated',
      skill: updatedRow,
      backupRecorded,
      summary: `已更新技能「${updatedRow.name}」${updatedRow.command ? ` (${updatedRow.command})` : ''}（已自动记录变更前备份）`,
    };
  }

  // Create new skill
  const name = String(safeArgs.name ?? parsedMd?.name ?? '').trim().slice(0, 64);
  if (!name) {
    return { ok: false, statusCode: 400, error: '新建技能时名称（name）必填。' };
  }
  const instruction = String(safeArgs.instruction ?? parsedMd?.instruction ?? '').trim().slice(0, 12000);
  if (!instruction) {
    return { ok: false, statusCode: 400, error: '新建技能时指令正文（instruction）必填。' };
  }
  const rawCmd = String(safeArgs.command ?? parsedMd?.command ?? '').trim().slice(0, 32);
  const command = rawCmd ? (rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`).slice(0, 32) : '';
  const category =
    String(safeArgs.category ?? parsedMd?.category ?? 'general').trim().slice(0, 32) || 'general';
  const description = String(safeArgs.description ?? parsedMd?.description ?? '').trim().slice(0, 400);
  const enabled = safeArgs.enabled !== undefined ? Boolean(safeArgs.enabled) : true;
  const roleIds =
    safeArgs.roleIds !== undefined || safeArgs.role_ids !== undefined
      ? normalizeSkillRoleIds(safeArgs.roleIds ?? safeArgs.role_ids)
      : ['*'];
  const checkedUrl = sanitizeSkillSourceUrl(safeArgs.sourceUrl ?? safeArgs.source_url ?? '');
  if (!checkedUrl.ok) {
    return { ok: false, statusCode: 400, error: checkedUrl.error };
  }
  const sourceUrl = checkedUrl.value;
  const source = hasMarkdown ? 'imported' : 'custom';
  const newId = generateId('skill');

  db.db
    .prepare(`
      INSERT INTO agent_chat_skills (
        id, name, command, category, description, instruction, enabled, role_ids_json, source, source_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      newId,
      name,
      command,
      category,
      description,
      instruction,
      enabled ? 1 : 0,
      JSON.stringify(roleIds),
      source,
      sourceUrl,
      ts,
      ts
    );

  const createdRaw = db.db.prepare('SELECT * FROM agent_chat_skills WHERE id = ?').get(newId);
  const createdRow = mapRawSkillRow(createdRaw);

  if (typeof db.addAudit === 'function') {
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'skill_upsert',
      target: newId,
      detail: `Created skill "${name}"${command ? ` (${command})` : ''} (source=${source}, roles=[${roleIds.join(',')}]${reason ? `, reason=${reason}` : ''})`,
    });
  }

  try {
    emitAgentChatEvent('skills_changed', {
      action: 'created',
      skillId: newId,
      at: ts,
    });
  } catch {
    // Non-fatal SSE notification
  }

  return {
    ok: true,
    action: 'created',
    skill: createdRow,
    backupRecorded: false,
    summary: `已创建技能「${createdRow.name}」${createdRow.command ? ` (${createdRow.command})` : ''}`,
  };
}

const SKILL_TOOL_LABELS = Object.freeze({
  skill_list: '查询可用技能目录',
  skill_load: '加载技能完整指令',
  skill_upsert: '创建或更新技能',
});

export const SKILL_TOOL_SPECS = Object.freeze([
  {
    name: 'skill_list',
    scope: 'read',
    readOnly: true,
    description:
      '查询当前角色可用（已启用且已绑定）的技能（Skills）目录，返回 id、name、command、category、description、sourceUrl 与 roleIds。',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: '可选：按技能分类过滤（如 general、coding、ops）。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'skill_load',
    scope: 'read',
    readOnly: true,
    description:
      '按需加载指定技能（Skill）的完整未截断指令正文（instruction）。即使用户未显式输入 /command，只要当前任务场景匹配技能目录中的某个技能，就应主动调用本工具读取完整指令并严格遵循。',
    parameters: {
      type: 'object',
      properties: {
        skill: {
          type: 'string',
          description: '技能标识：支持精确 id、指令（如 "/archify" 或 "archify"）或技能名称。',
        },
      },
      required: ['skill'],
      additionalProperties: false,
    },
  },
  {
    name: 'skill_upsert',
    scope: 'write',
    readOnly: false,
    description:
      '创建或更新 Kuro Hub 技能中心（agent_chat_skills）中的技能定义（支持按 id、/command 或 name 定位已有技能，修改前自动记录审计备份，支持直接传 instruction 或完整 SKILL.md markdown）。严禁通过外部 HTTP API 或索要 kuro_hub_admin_token 修改技能。',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: '可选：已有技能 ID，用于精确定位并更新技能。',
        },
        command: {
          type: 'string',
          description: '可选：技能触发指令（如 "/ui" 或 "ui"），用于定位已有技能或新建技能指令。',
        },
        name: {
          type: 'string',
          description: '可选：技能名称，用于定位已有技能或设置技能名称。',
        },
        category: {
          type: 'string',
          description: '可选：技能分类（如 general、coding、ops、design）。',
        },
        description: {
          type: 'string',
          description: '可选：技能简介与适用场景描述（最多 400 字）。',
        },
        instruction: {
          type: 'string',
          description: '可选：更新后的完整技能指令正文（最多 12000 字）。',
        },
        markdown: {
          type: 'string',
          description: '可选：完整 SKILL.md Markdown 文本，若提供将自动解析 frontmatter 与正文。',
        },
        sourceUrl: {
          type: 'string',
          description: '可选：关联参考链接（仅支持 http:// 或 https://，空字符串可清空）。',
        },
        roleIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：可用角色 ID 列表（如 ["*"] 或 ["chief", "developer"]）。',
        },
        enabled: {
          type: 'boolean',
          description: '可选：是否启用该技能（默认 true）。',
        },
        reason: {
          type: 'string',
          description: '可选：本次变更或备份说明，用于审计记录。',
        },
      },
      additionalProperties: false,
    },
  },
]);

function toOpenAiToolDef(spec) {
  return {
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    },
  };
}

function toMcpToolDef(spec) {
  const isReadOnly = spec.readOnly !== false && spec.scope !== 'write';
  return {
    name: spec.name,
    scope: spec.scope || 'read',
    readOnly: isReadOnly,
    domain: 'agent_chat',
    description: spec.description,
    inputSchema: spec.parameters,
    annotations: { readOnlyHint: isReadOnly },
  };
}

export const SKILL_TOOL_OPENAI_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.filter((spec) => spec.readOnly !== false).map(toOpenAiToolDef)
);

export const SKILL_WRITE_TOOL_OPENAI_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.filter((spec) => spec.readOnly === false).map(toOpenAiToolDef)
);

export const ALL_SKILL_TOOL_OPENAI_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.map(toOpenAiToolDef)
);

export function getSkillToolOpenAiDefs({ allowWrite = false } = {}) {
  return allowWrite
    ? [...SKILL_TOOL_OPENAI_DEFS, ...SKILL_WRITE_TOOL_OPENAI_DEFS]
    : [...SKILL_TOOL_OPENAI_DEFS];
}

export const SKILL_TOOL_MCP_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.filter((spec) => spec.readOnly !== false).map(toMcpToolDef)
);

export const SKILL_WRITE_TOOL_MCP_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.filter((spec) => spec.readOnly === false).map(toMcpToolDef)
);

export const ALL_SKILL_TOOL_MCP_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.map(toMcpToolDef)
);

const SKILL_TOOL_NAME_SET = new Set(SKILL_TOOL_SPECS.map((s) => s.name));

export function isSkillToolName(name) {
  return SKILL_TOOL_NAME_SET.has(String(name || '').trim());
}

export function getSkillToolLabel(name) {
  const clean = String(name || '').trim();
  return SKILL_TOOL_LABELS[clean] || '调用技能工具';
}

export function executeSkillTool(
  toolName,
  args = {},
  {
    db,
    roleId = '',
    roleIds = [],
    coreScopes = [],
    roomPermissionMode = '',
    allowSkillWrite = false,
    actor = '',
  } = {}
) {
  const clean = String(toolName || '').trim();
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (clean === 'skill_list') {
    return listAccessibleSkills(db, {
      roleId,
      roleIds,
      category: safeArgs.category || '',
    });
  }
  if (clean === 'skill_load') {
    return loadSkillByQuery(db, {
      skill: safeArgs.skill ?? safeArgs.id ?? safeArgs.command ?? safeArgs.name ?? '',
      roleId,
      roleIds,
    });
  }
  if (clean === 'skill_upsert') {
    return upsertSkill(db, safeArgs, {
      roleId,
      roleIds,
      coreScopes,
      roomPermissionMode,
      allowSkillWrite,
      actor: actor || roleId || 'agent',
    });
  }
  return {
    ok: false,
    statusCode: 400,
    error: `未知的技能工具：${clean}`,
  };
}
