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

const SKILL_TOOL_LABELS = Object.freeze({
  skill_list: '查询可用技能目录',
  skill_load: '加载技能完整指令',
});

const SKILL_TOOL_SPECS = Object.freeze([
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
]);

export const SKILL_TOOL_OPENAI_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.map((spec) => ({
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    },
  }))
);

export const SKILL_TOOL_MCP_DEFS = Object.freeze(
  SKILL_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    scope: spec.scope,
    domain: 'agent_chat',
    description: spec.description,
    inputSchema: spec.parameters,
    annotations: { readOnlyHint: true },
  }))
);

const SKILL_TOOL_NAME_SET = new Set(SKILL_TOOL_SPECS.map((s) => s.name));

export function isSkillToolName(name) {
  return SKILL_TOOL_NAME_SET.has(String(name || '').trim());
}

export function getSkillToolLabel(name) {
  const clean = String(name || '').trim();
  return SKILL_TOOL_LABELS[clean] || '调用技能工具';
}

export function executeSkillTool(toolName, args = {}, { db, roleId = '', roleIds = [] } = {}) {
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
  return {
    ok: false,
    statusCode: 400,
    error: `未知的技能工具：${clean}`,
  };
}
