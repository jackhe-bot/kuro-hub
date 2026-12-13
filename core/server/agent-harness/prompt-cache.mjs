/**
 * Kuro Hub Core Agent Harness — Prompt-Cache Friendly Context Assembler & Output Clipper
 *
 * Separates immutable system prefix (role persona, system manifest, tool contracts,
 * vault iron-law) from volatile per-turn context (live timestamps, panel snapshots,
 * active collaboration notes) to maximize provider KV prompt-cache hit rates.
 */

const DEFAULT_MAX_TOOL_OUTPUT_BYTES = 12 * 1024;

export function clipToolOutputForContext(rawOutput, { maxBytes = DEFAULT_MAX_TOOL_OUTPUT_BYTES } = {}) {
  const str = typeof rawOutput === 'string' ? rawOutput : JSON.stringify(rawOutput ?? '');
  const limit = Math.max(512, Number(maxBytes) || DEFAULT_MAX_TOOL_OUTPUT_BYTES);
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= limit) {
    return { text: str, clipped: false, originalBytes: buf.length, finalBytes: buf.length };
  }

  const marker = `\n…[工具输出共 ${buf.length} 字节，已保留首尾关键内容并折叠中间部分]…\n`;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  const usable = Math.max(128, limit - markerBytes);
  const headBytes = Math.floor(usable * 0.6);
  const tailBytes = usable - headBytes;

  const head = buf.subarray(0, headBytes).toString('utf8').replace(/\uFFFD+$/g, '');
  const tail = buf.subarray(buf.length - tailBytes).toString('utf8').replace(/^\uFFFD+/g, '');
  const text = `${head}${marker}${tail}`;
  return {
    text,
    clipped: true,
    originalBytes: buf.length,
    finalBytes: Buffer.byteLength(text, 'utf8'),
  };
}

/**
 * Assemble OpenAI-compatible message list with a stable prefix layout:
 *   [0] system (immutable static prefix -> high KV cache hit rate)
 *   [1..N] historyTurns (older turns stay byte-identical across turns)
 *   [optional] volatile dynamic context attached near the tail (just before final user turn)
 *   [last] finalUserMessage
 */
export function assembleCacheFriendlyMessages({
  staticSystemSections = [],
  dynamicContextSections = [],
  historyTurns = [],
  userMessage = null,
} = {}) {
  const messages = [];

  const stableParts = (Array.isArray(staticSystemSections) ? staticSystemSections : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  if (stableParts.length > 0) {
    messages.push({
      role: 'system',
      content: stableParts.join('\n\n'),
    });
  }

  if (Array.isArray(historyTurns) && historyTurns.length > 0) {
    for (const turn of historyTurns) {
      if (!turn || !turn.role) continue;
      messages.push(turn);
    }
  }

  const dynamicParts = (Array.isArray(dynamicContextSections) ? dynamicContextSections : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  if (dynamicParts.length > 0) {
    messages.push({
      role: 'system',
      content: `[本轮动态上下文]\n${dynamicParts.join('\n\n')}`,
    });
  }

  if (userMessage) {
    messages.push(userMessage);
  }

  return messages;
}
