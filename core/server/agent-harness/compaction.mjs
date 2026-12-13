/**
 * Kuro Hub Core Agent Harness — Automatic Token-Waterline Context Compaction
 *
 * Implements Anthropic's progressive two-stage compaction strategy:
 *   Stage 1 (zero LLM cost): prune bulky historical `role: "tool"` results outside
 *            the recent active window while preserving tool name & outcome summary.
 *   Stage 2 (if still above waterline): preserve immutable system prefix + recent
 *            N turns verbatim, and compact older middle turns into a structured
 *            handoff summary (via optional LLM summarizer or deterministic fallback).
 */

export function estimateTextTokens(text) {
  const str = String(text ?? '');
  if (!str) return 0;
  let cjkCount = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjkCount += 1;
  }
  const nonCjk = str.length - cjkCount;
  return Math.ceil(cjkCount * 0.75 + nonCjk / 3.8);
}

export function estimateMessagesTokens(messages = []) {
  let total = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    total += 6; // role & framing overhead
    if (typeof m.content === 'string') {
      total += estimateTextTokens(m.content);
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part?.type === 'text') total += estimateTextTokens(part.text || '');
        else total += 120; // conservative estimate for non-text parts
      }
    }
    if (Array.isArray(m.tool_calls)) {
      total += estimateTextTokens(JSON.stringify(m.tool_calls));
    }
  }
  return total;
}

function summarizeTurnDeterministically(turns = []) {
  const bullets = [];
  for (const m of turns) {
    if (!m || m.role === 'system') continue;
    const raw =
      typeof m.content === 'string'
        ? m.content.replace(/\s+/g, ' ').trim()
        : JSON.stringify(m.content ?? '').slice(0, 140);
    if (!raw) continue;
    const label = m.role === 'user' ? '用户' : m.role === 'tool' ? `工具(${m.name || 'tool'})` : '助手';
    bullets.push(`- ${label}：${raw.slice(0, 140)}${raw.length > 140 ? '…' : ''}`);
    if (bullets.length >= 16) break;
  }
  return `[自动上下文交接摘要 · 已折叠 ${turns.length} 条历史消息]\n${bullets.join('\n')}`;
}

export async function compactMessagesIfNeeded(
  messages = [],
  {
    contextWindowTokens = 128_000,
    triggerRatio = 0.7,
    keepRecentMessages = 6,
    summarizer = null,
  } = {}
) {
  const list = Array.isArray(messages) ? messages.map((m) => ({ ...m })) : [];
  const beforeTokens = estimateMessagesTokens(list);
  const threshold = Math.max(512, Math.floor(contextWindowTokens * triggerRatio));

  if (beforeTokens <= threshold) {
    return {
      compacted: false,
      stage: 0,
      beforeTokens,
      afterTokens: beforeTokens,
      messages: list,
    };
  }

  // Stage 1: Clear oversized historical tool results outside the tail window
  const tailBoundary = Math.max(0, list.length - keepRecentMessages);
  let prunedTools = 0;
  for (let i = 0; i < tailBoundary; i++) {
    const m = list[i];
    if (m?.role === 'tool' && typeof m.content === 'string' && m.content.length > 260) {
      let okHint = '';
      try {
        const parsed = JSON.parse(m.content);
        if (parsed && typeof parsed === 'object') {
          okHint = parsed.ok === false ? `失败: ${String(parsed.error || '').slice(0, 80)}` : String(parsed.summary || '已完成').slice(0, 80);
        }
      } catch {
        okHint = m.content.slice(0, 80).replace(/\s+/g, ' ');
      }
      m.content = JSON.stringify({
        compacted: true,
        tool: m.name || 'tool',
        summary: `[旧工具结果已自动折叠] ${okHint}`,
      });
      prunedTools += 1;
    }
  }

  const afterStage1 = estimateMessagesTokens(list);
  if (afterStage1 <= threshold) {
    return {
      compacted: true,
      stage: 1,
      prunedTools,
      beforeTokens,
      afterTokens: afterStage1,
      messages: list,
    };
  }

  // Stage 2: Preserve leading immutable system messages + recent tail, compact middle slice
  let prefixEnd = 0;
  while (prefixEnd < list.length && list[prefixEnd]?.role === 'system') {
    prefixEnd += 1;
  }
  const keepStart = Math.max(prefixEnd, list.length - keepRecentMessages);
  if (keepStart <= prefixEnd) {
    return {
      compacted: prunedTools > 0,
      stage: prunedTools > 0 ? 1 : 0,
      prunedTools,
      beforeTokens,
      afterTokens: afterStage1,
      messages: list,
    };
  }

  const prefix = list.slice(0, prefixEnd);
  const middle = list.slice(prefixEnd, keepStart);
  const tail = list.slice(keepStart);

  let summaryText = '';
  if (typeof summarizer === 'function') {
    try {
      summaryText = String((await summarizer(middle)) || '').trim();
    } catch {
      summaryText = '';
    }
  }
  if (!summaryText) {
    summaryText = summarizeTurnDeterministically(middle);
  }

  const nextMessages = [
    ...prefix,
    { role: 'system', content: summaryText },
    ...tail,
  ];

  return {
    compacted: true,
    stage: 2,
    prunedTools,
    foldedTurns: middle.length,
    beforeTokens,
    afterTokens: estimateMessagesTokens(nextMessages),
    messages: nextMessages,
  };
}
