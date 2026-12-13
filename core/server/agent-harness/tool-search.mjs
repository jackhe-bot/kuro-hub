/**
 * Kuro Hub Core Agent Harness — Deferred Tool Search & On-Demand Tool Loading
 *
 * Implements Anthropic's Context Engineering pattern for large tool ecosystems:
 *   - When total available tools <= deferredThreshold, expose them directly.
 *   - When total tools exceed the threshold (e.g. multiple MCP servers connected),
 *     only expose pinned core tools + `tool_search` + `tool_call`, saving 60-80%
 *     of system/tool schema prompt tokens and preserving model tool selection accuracy.
 */

export const TOOL_SEARCH_NAME = 'tool_search';
export const TOOL_CALL_NAME = 'tool_call';
export const DEFAULT_DEFERRED_THRESHOLD = 20;

export const TOOL_SEARCH_OPENAI_DEF = Object.freeze({
  type: 'function',
  function: {
    name: TOOL_SEARCH_NAME,
    description:
      '按关键词或功能意图检索当前可用的扩展/MCP 工具定义（返回工具名、用途及参数 Schema）。找到目标工具后使用 tool_call 调用。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词（英文或中文，如 "github issue"、"pve"、"sqlite"）',
        },
        limit: {
          type: 'integer',
          description: '返回最大条数（默认 6，上限 15）',
        },
      },
      required: ['query'],
    },
  },
});

export const TOOL_CALL_OPENAI_DEF = Object.freeze({
  type: 'function',
  function: {
    name: TOOL_CALL_NAME,
    description: '调用通过 tool_search 发现的延迟加载工具。',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'tool_search 返回的完整工具名称',
        },
        arguments: {
          type: 'object',
          description: '传递给目标工具的参数对象',
        },
      },
      required: ['name'],
    },
  },
});

function tokenizeQuery(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[\s,;:./\\|_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 || /[\u4e00-\u9fa5]/.test(t));
}

function scoreToolMatch(def, tokens, rawLower) {
  const fn = def?.function || def || {};
  const name = String(fn.name || '').toLowerCase();
  const desc = String(fn.description || '').toLowerCase();
  if (!name) return 0;

  let score = 0;
  if (rawLower && name === rawLower) score += 100;
  else if (rawLower && name.includes(rawLower)) score += 45;
  if (rawLower && desc.includes(rawLower)) score += 20;

  for (const tok of tokens) {
    if (name.includes(tok)) score += 18;
    if (desc.includes(tok)) score += 8;
  }
  return score;
}

export function createDeferredToolRegistry({
  coreTools = [],
  deferredTools = [],
  deferredThreshold = DEFAULT_DEFERRED_THRESHOLD,
} = {}) {
  const catalog = new Map(); // name -> openaiDef
  const coreList = [];
  const deferredList = [];

  for (const def of coreTools) {
    const name = String(def?.function?.name || '').trim();
    if (!name || catalog.has(name)) continue;
    catalog.set(name, def);
    coreList.push(def);
  }
  for (const def of deferredTools) {
    const name = String(def?.function?.name || '').trim();
    if (!name || catalog.has(name)) continue;
    catalog.set(name, def);
    deferredList.push(def);
  }

  const totalCount = catalog.size;
  const shouldDefer = deferredList.length > 0 && totalCount > deferredThreshold;

  function getActiveModelTools() {
    if (!shouldDefer) {
      return [...coreList, ...deferredList];
    }
    return [...coreList, TOOL_SEARCH_OPENAI_DEF, TOOL_CALL_OPENAI_DEF];
  }

  function search(query, { limit = 6 } = {}) {
    const cap = Math.max(1, Math.min(15, Number(limit) || 6));
    const rawLower = String(query || '').trim().toLowerCase();
    const tokens = tokenizeQuery(rawLower);

    const scored = [];
    for (const def of catalog.values()) {
      const s = tokens.length === 0 && !rawLower ? 1 : scoreToolMatch(def, tokens, rawLower);
      if (s > 0) {
        scored.push({ score: s, def });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    const matches = scored.slice(0, cap).map(({ def }) => ({
      name: def.function.name,
      description: def.function.description || '',
      parameters: def.function.parameters || { type: 'object', properties: {} },
    }));

    return {
      ok: true,
      query: String(query || ''),
      totalCatalogTools: totalCount,
      deferredMode: shouldDefer,
      matchedCount: matches.length,
      tools: matches,
    };
  }

  function hasTool(name) {
    return catalog.has(String(name || '').trim());
  }

  return {
    totalCount,
    shouldDefer,
    getActiveModelTools,
    search,
    hasTool,
  };
}
