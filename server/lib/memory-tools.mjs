import { containsSensitiveSecret } from './secret-redaction.mjs';
import {
  applyMemoryMutationOp,
  deleteMemory,
  ensureProactiveSchema,
  getRoleMemoryProfile,
  isSensitiveNote,
  memorySimilarity,
  searchMemoriesHybrid,
} from './proactive-assistant.mjs';

const ROLE_ID_RE = /^[a-z0-9_-]{1,48}$/i;
const VALID_CATEGORIES = new Set(['preference', 'fact', 'project', 'routine']);
const VALID_SAVE_SCOPES = new Set(['global', 'role']);
const VALID_SEARCH_SCOPES = new Set(['combined', 'global', 'role']);

const SENSITIVE_REJECT_ERROR = '拒绝保存疑似密钥/密码/Token 等敏感凭据，请改用密钥库 Vault';
const PINNED_DELETE_ERROR = '该记忆已锁定 (pinned)，需由用户在界面手动解锁删除';

const MEMORY_TOOL_SPECS = Object.freeze([
  {
    name: 'memory_save',
    scope: 'write',
    readOnly: false,
    label: '保存长期记忆',
    description:
      '主动将用户偏好、重要事实、项目约定或长期习惯写入 Kuro Hub 长期记忆库（自动去重与敏感凭据拦截，绝不保存明文密钥/密码/Token）。跨角色通用的个人习惯用 scope="global"；仅属于当前角色的专业经验与工作约定用 scope="role"。',
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: '要保存的精炼记忆内容（2–300 字，不含明文密码/Token/密钥）。',
        },
        category: {
          type: 'string',
          enum: ['preference', 'fact', 'project', 'routine'],
          description: '记忆分类：preference（偏好）、fact（事实）、project（项目）、routine（惯例/流程），默认 fact。',
        },
        scope: {
          type: 'string',
          enum: ['role', 'global'],
          description: '记忆作用域：role（当前角色专属，默认）或 global（全局跨角色共享）。',
        },
        pinned: {
          type: 'boolean',
          description: '是否锁定为高优长期记忆（不参与时间衰减且禁止自动覆盖），默认 false。',
        },
        expiresInDays: {
          type: 'number',
          minimum: 0,
          maximum: 3650,
          description: '可选：临时性记忆的有效天数（0 表示长期有效，>0 则在指定天数后自动过期不再召回）。',
        },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_search',
    scope: 'read',
    readOnly: true,
    label: '检索长期记忆',
    description:
      '使用 FTS5 + 关键词混合检索与时间衰减排序，查询当前角色权限范围内（全局 + 当前角色专属）的长期记忆与记忆摘要，绝不越权读取其他角色的私有记忆。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '检索关键词或自然语言问题；留空时按重要度、频次与新鲜度返回核心记忆及摘要。',
        },
        scope: {
          type: 'string',
          enum: ['combined', 'global', 'role'],
          description: '查询范围：combined（全局+当前角色，默认）、global（仅全局）、role（仅当前角色）。',
        },
        category: {
          type: 'string',
          enum: ['preference', 'fact', 'project', 'routine', 'all'],
          description: '可选：按记忆分类过滤（不传或传 all 表示全部）。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: '返回条数上限（1–20，默认 8）。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_delete',
    scope: 'write',
    readOnly: false,
    label: '删除过时记忆',
    description:
      '软删除当前角色权限范围内（全局或当前角色专属）已过时或错误的非锁定长期记忆，并同步清理全文检索索引；已锁定 (pinned) 记忆受保护不可删除。',
    parameters: {
      type: 'object',
      properties: {
        memoryId: {
          type: 'string',
          description: '推荐：要删除的精确记忆 ID（可先通过 memory_search 获取）。',
        },
        query: {
          type: 'string',
          description: '可选：未提供 memoryId 时，按高匹配描述定位并删除对应记忆。',
        },
      },
      additionalProperties: false,
    },
  },
]);

export const MEMORY_TOOL_NAMES = Object.freeze(MEMORY_TOOL_SPECS.map((s) => s.name));
const MEMORY_TOOL_NAME_SET = new Set(MEMORY_TOOL_NAMES);

export const MEMORY_TOOL_DEFINITIONS = Object.freeze(
  MEMORY_TOOL_SPECS.map((spec) => ({
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    },
  }))
);

export const MEMORY_MCP_TOOLS = Object.freeze(
  MEMORY_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    scope: spec.scope,
    domain: 'agent_chat',
    description: spec.description,
    inputSchema: spec.parameters,
    annotations: spec.readOnly
      ? { readOnlyHint: true }
      : { readOnlyHint: false, destructiveHint: false },
  }))
);

export function getMemoryToolLabel(name) {
  const clean = String(name || '').trim();
  const found = MEMORY_TOOL_SPECS.find((s) => s.name === clean);
  return found ? found.label : '操作长期记忆';
}

export function buildMemoryToolManifestPrompt() {
  return [
    '[长期记忆直连工具] 你已配备 3 个进程内长期记忆工具，可按需主动读写记忆：',
    '- `memory_save`：当用户明确要求“记住这个”或透露稳定偏好/项目约定/重要事实时调用；严禁保存密钥/密码/Token。',
    '- `memory_search`：需要回忆历史偏好、项目背景或过往决定时调用（仅限全局与当前角色，严格隔离）。',
    '- `memory_delete`：当用户明确纠正或要求忘记某条过时记忆时调用（锁定记忆需由用户在界面手动删除）。',
  ].join('\n');
}

function normalizeCallerRoleId(roleId) {
  const clean = String(roleId || 'chief').trim().toLowerCase();
  if (!clean || clean === 'global' || !ROLE_ID_RE.test(clean)) {
    return 'chief';
  }
  return clean;
}

function summaryMatchesQuery(summaryMd, query) {
  const text = String(summaryMd || '').trim();
  if (!text) return false;
  const q = String(query || '').trim();
  if (!q) return true;
  if (text.toLowerCase().includes(q.toLowerCase())) return true;
  if (memorySimilarity(text, q) >= 0.12) return true;
  // Also check individual Latin/CJK tokens >= 2 chars
  const tokens = [];
  for (const m of q.toLowerCase().matchAll(/[a-z0-9_.-]{2,}/g)) tokens.push(m[0]);
  for (const seg of q.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const s = seg[0];
    if (s.length <= 4) tokens.push(s);
    for (let i = 0; i < s.length - 1; i++) tokens.push(s.slice(i, i + 2));
  }
  const lowerText = text.toLowerCase();
  return tokens.some((tok) => lowerText.includes(tok));
}

export function createMemoryToolExecutor({
  db,
  roleId = 'chief',
  roomId = '',
  roomKind = 'assistant',
} = {}) {
  const cleanRoleId = normalizeCallerRoleId(roleId);
  const cleanRoomId = String(roomId || '').trim().slice(0, 128);
  const cleanRoomKind = String(roomKind || 'assistant').trim().toLowerCase() || 'assistant';

  function canHandle(name) {
    return MEMORY_TOOL_NAME_SET.has(String(name || '').trim());
  }

  async function execute(name, args = {}) {
    const cleanName = String(name || '').trim();
    if (!canHandle(cleanName)) {
      return { ok: false, error: `未知的记忆工具：${cleanName}` };
    }
    if (!db?.db) {
      return { ok: false, error: 'Kuro Hub 数据库当前不可用，无法访问长期记忆' };
    }
    if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) {
      return { ok: false, error: '工具参数格式错误：期望 JSON 对象' };
    }
    const safeArgs = args && typeof args === 'object' ? args : {};
    ensureProactiveSchema(db);

    try {
      if (cleanName === 'memory_save') {
        const content = String(safeArgs.content ?? '').trim();
        if (content.length < 2 || content.length > 300) {
          return { ok: false, error: '记忆内容需为 2–300 字的有效文本' };
        }
        if (containsSensitiveSecret(content) || isSensitiveNote({ content })) {
          return { ok: false, error: SENSITIVE_REJECT_ERROR };
        }

        const rawCategory = String(safeArgs.category ?? 'fact').trim().toLowerCase() || 'fact';
        if (!VALID_CATEGORIES.has(rawCategory)) {
          return {
            ok: false,
            error: '无效的记忆分类：仅支持 preference / fact / project / routine',
          };
        }

        const rawScope = String(safeArgs.scope ?? 'role').trim().toLowerCase() || 'role';
        if (!VALID_SAVE_SCOPES.has(rawScope)) {
          return { ok: false, error: '无效的作用域：scope 仅支持 global 或 role' };
        }

        // Strict isolation: role-scoped writes ALWAYS target caller's own roleId (never another role!)
        const targetScope = rawScope;
        const targetRoleId = targetScope === 'role' ? cleanRoleId : '';
        const pinned = Boolean(safeArgs.pinned);

        const rawExpireDays = Number(safeArgs.expiresInDays ?? 0);
        if (!Number.isFinite(rawExpireDays) || rawExpireDays < 0) {
          return { ok: false, error: 'expiresInDays 必须为非负数字' };
        }
        const expiresAt =
          rawExpireDays > 0
            ? new Date(Date.now() + Math.min(3650, rawExpireDays) * 86_400_000).toISOString()
            : '';

        const res = applyMemoryMutationOp(db, {
          op: 'ADD',
          scope: targetScope,
          roleId: targetRoleId,
          category: rawCategory,
          content,
          confidence: 0.9,
          pinned,
          expiresAt,
          sourceType: 'agent_tool',
          sourceId: cleanRoomId || `${cleanRoomKind}:${cleanRoleId}`,
        });

        if (res.action === 'skipped_sensitive') {
          return { ok: false, error: SENSITIVE_REJECT_ERROR };
        }
        if (res.action === 'skipped_invalid' || !res.memory) {
          return { ok: false, error: '保存记忆失败，请检查输入内容' };
        }

        return {
          ok: true,
          action: res.action,
          memory: {
            id: res.memory.id,
            scope: res.memory.scope,
            roleId: res.memory.roleId,
            category: res.memory.category,
            content: res.memory.content,
            pinned: Boolean(res.memory.pinned),
            ...(res.memory.expiresAt ? { expiresAt: res.memory.expiresAt } : {}),
          },
        };
      }

      if (cleanName === 'memory_search') {
        const cleanQuery = String(safeArgs.query ?? '').trim();
        const rawScope = String(safeArgs.scope ?? 'combined').trim().toLowerCase() || 'combined';
        const safeScope = VALID_SEARCH_SCOPES.has(rawScope) ? rawScope : 'combined';
        const rawCategory = String(safeArgs.category ?? '').trim().toLowerCase();
        const safeCategory =
          rawCategory && rawCategory !== 'all' && VALID_CATEGORIES.has(rawCategory) ? rawCategory : '';
        const safeLimit = Math.min(20, Math.max(1, Number(safeArgs.limit) || 8));

        // Strict isolation: ALWAYS bind roleId to cleanRoleId (ignore any roleId in args!)
        const memories = searchMemoriesHybrid(db, {
          query: cleanQuery,
          roleId: cleanRoleId,
          scope: safeScope,
          category: safeCategory,
          limit: safeLimit,
          touchAccess: true,
        });

        const summaries = {};
        if (safeScope !== 'role') {
          const globalProfile = getRoleMemoryProfile(db, 'global');
          if (globalProfile?.summaryMd && summaryMatchesQuery(globalProfile.summaryMd, cleanQuery)) {
            summaries.global = globalProfile.summaryMd.slice(0, 600);
          }
        }
        if (safeScope !== 'global') {
          const roleProfile = getRoleMemoryProfile(db, cleanRoleId);
          if (roleProfile?.summaryMd && summaryMatchesQuery(roleProfile.summaryMd, cleanQuery)) {
            summaries[cleanRoleId] = roleProfile.summaryMd.slice(0, 600);
          }
        }

        return {
          ok: true,
          roleId: cleanRoleId,
          scope: safeScope,
          query: cleanQuery,
          count: memories.length,
          memories: memories.map((m) => ({
            id: m.id,
            scope: m.scope,
            roleId: m.roleId,
            category: m.category,
            content: m.content,
            pinned: Boolean(m.pinned),
            score: m.score,
            accessCount: m.accessCount,
            updatedAt: m.updatedAt,
          })),
          ...(Object.keys(summaries).length > 0 ? { summaries } : {}),
        };
      }

      if (cleanName === 'memory_delete') {
        const memoryId = String(safeArgs.memoryId ?? safeArgs.id ?? '').trim();
        const query = String(safeArgs.query ?? '').trim();
        if (!memoryId && !query) {
          return { ok: false, error: '请提供要删除的 memoryId 或高匹配度的 query 描述' };
        }

        let target = null;
        if (memoryId) {
          // Strict isolation: only locate within (global ∪ role:<cleanRoleId>)
          target =
            db.db
              .prepare(
                `SELECT * FROM assistant_memories
                 WHERE id = ?
                   AND status IN ('active', 'pinned')
                   AND (scope = 'global' OR (scope = 'role' AND role_id = ?))`
              )
              .get(memoryId, cleanRoleId) || null;
          if (!target) {
            return { ok: false, error: '未找到指定记忆，或该记忆不属于当前角色权限范围' };
          }
        } else {
          const candidates = searchMemoriesHybrid(db, {
            query,
            roleId: cleanRoleId,
            scope: 'combined',
            limit: 3,
            touchAccess: false,
          });
          const top = candidates[0] || null;
          const highMatch =
            top &&
            (memorySimilarity(top.content, query) >= 0.45 ||
              top.content.toLowerCase().includes(query.toLowerCase()) ||
              (top.ftsMatched && top.queryHits >= 2) ||
              top.queryHits >= 3);
          if (!highMatch) {
            return {
              ok: false,
              error: '未找到高匹配度的目标记忆，请先调用 memory_search 确认 memoryId 再删除',
            };
          }
          target =
            db.db
              .prepare("SELECT * FROM assistant_memories WHERE id = ? AND status IN ('active', 'pinned')")
              .get(top.id) || null;
        }

        if (!target) {
          return { ok: false, error: '未找到指定记忆，或该记忆已被删除' };
        }

        if (Number(target.pinned) === 1) {
          return { ok: false, error: PINNED_DELETE_ERROR };
        }

        deleteMemory(db, target.id);
        return {
          ok: true,
          deleted: true,
          memoryId: target.id,
          memory: {
            id: target.id,
            scope: target.scope || 'global',
            roleId: target.role_id || '',
            category: target.category,
            content: target.content,
          },
        };
      }

      return { ok: false, error: `未实现的记忆工具：${cleanName}` };
    } catch (err) {
      return {
        ok: false,
        error: String(err?.message || err || '记忆工具执行失败').slice(0, 200),
      };
    }
  }

  return { canHandle, execute };
}
