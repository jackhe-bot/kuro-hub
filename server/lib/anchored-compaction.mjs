/**
 * L1 Anchored Iterative Structured Compaction Engine
 *
 * Implements Factory.ai / Claude Code style Anchored Iterative Structured Summary
 * with a fixed 5-section Chinese Markdown schema so incremental compactions NEVER
 * lose prior goals, hard constraints, root causes, open blockers, or key technical
 * identifiers.
 *
 * Primary path: low-cost `triage` slot via `callLowCostTriageModel`.
 * Fallback path: zero-LLM deterministic anchored merger (never throws, never blocks).
 */

import { containsSensitiveSecret, redactSecrets } from './secret-redaction.mjs';
import { callLowCostTriageModel, isProactiveLlmReady } from './proactive-assistant.mjs';

export const MAX_ROLE_FROZEN_SUMMARY_TOKENS = 650;

export const ANCHORED_COMPACTION_SECTIONS = Object.freeze([
  Object.freeze({
    id: 'goals_and_constraints',
    index: 1,
    heading: '### 1. 当前目标与硬约束',
    title: '当前目标与硬约束',
  }),
  Object.freeze({
    id: 'confirmed_facts_and_root_causes',
    index: 2,
    heading: '### 2. 已确认事实与根因',
    title: '已确认事实与根因',
  }),
  Object.freeze({
    id: 'executed_changes_and_artifacts',
    index: 3,
    heading: '### 3. 已执行变更与产物',
    title: '已执行变更与产物',
  }),
  Object.freeze({
    id: 'open_items_and_blockers',
    index: 4,
    heading: '### 4. 未完成事项与阻塞点',
    title: '未完成事项与阻塞点',
  }),
  Object.freeze({
    id: 'key_identifiers_index',
    index: 5,
    heading: '### 5. 关键标识符索引',
    title: '关键标识符索引',
  }),
]);

const SECTION_PLACEHOLDER = '（暂无）';
const PLACEHOLDER_RE = /^(?:（?暂无）?|无|暂无|none|n\/a|-)$/i;
const NOISE_TRACE_TOOLS = new Set([
  'dispatch',
  'model_switch',
  'model_handoff',
  'thinking',
  'reasoning',
  'route',
  'steward_plan',
  'interrupt_merge',
]);

const HARD_SECRET_TAG_RE = /#(?:密钥|秘钥|密码|凭据)/i;
const PRIVATE_KEY_MARKER_RE = /-----BEGIN\s+[A-Z0-9 ]*(?:PRIVATE KEY|RSA|EC|OPENSSH|PGP)/i;

const CONSTRAINT_CUE_RE =
  /(?:不要|禁止|严禁|必须|务必|不能|不得|约束|硬约束|要求|确保|务必保留|不要改|仅限|只能|不可|优先|must|never|do not|don't|only|constraint)/i;
const FACT_ROOT_CAUSE_CUE_RE =
  /(?:根因|原因|确认|定位|发现|导致|因为|结论|报错|异常|失败|超时|延迟|健康|正常|状态|源自|触发|源自于|分析表明|排查结果|root cause|caused by|confirmed)/i;
const CHANGE_ARTIFACT_CUE_RE =
  /(?:已完成|已修改|已新增|已修复|已创建|已更新|已部署|已重构|已执行|已验证|已写入|已保存|已删除|已切换|已重启|已生成|已提交|已推送|产出|补丁|commit|MR|PR|merged|updated|created|fixed)/i;
const OPEN_BLOCKER_CUE_RE =
  /(?:待|未完成|下一步|阻塞|卡住|需要确认|待确认|待补充|待验证|待排查|待处理|待跟进|尚未|暂未|稍后|后续|风险|TODO|FIXME|pending|blocked|next step)/i;

/**
 * Token estimator aligned with agent-chat.mjs (`estimateTokens`).
 */
export function estimateCompactionTokens(text) {
  const str = String(text ?? '');
  if (!str) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.ceil(cjk * 0.9 + other / 3.5));
}

function truncateToTokenBudget(text, maxTokens) {
  const str = String(text ?? '');
  if (maxTokens <= 0 || !str) return '';
  if (estimateCompactionTokens(str) <= maxTokens) return str;
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${str.slice(0, mid)}…`;
    if (estimateCompactionTokens(candidate) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${str.slice(0, lo)}…` : '';
}

function sanitizeTextForCompaction(raw = '') {
  let text = String(raw ?? '');
  if (!text) return '';
  // Redact explicit secrets/keys/passwords first
  text = redactSecrets(text);
  // Strip any remaining explicit #密钥 / #秘钥 tagged sensitive lines
  if (HARD_SECRET_TAG_RE.test(text) || PRIVATE_KEY_MARKER_RE.test(text)) {
    const safeLines = text.split(/\r?\n/).map((line) => {
      if (HARD_SECRET_TAG_RE.test(line) || PRIVATE_KEY_MARKER_RE.test(line)) {
        return '[已脱敏敏感凭据内容]';
      }
      return line;
    });
    text = safeLines.join('\n');
  }
  // Final pass to catch any residual secret patterns
  text = redactSecrets(text);
  return text;
}

function stripLeadingMentionsAndNoise(raw = '') {
  return String(raw || '')
    .replace(/^(?:@[a-zA-Z0-9_\u4e00-\u9fa5-]+\s*)+/g, '')
    .replace(/```[\s\S]*?```/g, (block) => {
      const inner = block.replace(/^```[^\n]*\n?/, '').replace(/```$/, '').trim();
      if (!inner) return '';
      const compact = inner.replace(/\s+/g, ' ').trim();
      return compact.length > 100 ? `${compact.slice(0, 96)}…` : compact;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBulletKey(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\-•*`'".,;:!?，。；：！？（）()[\]【】]/g, '')
    .slice(0, 48);
}

function pushUniqueBullet(list, text, maxLen = 140) {
  const clean = sanitizeTextForCompaction(String(text || ''))
    .replace(/^[-*•]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || clean.length < 2 || PLACEHOLDER_RE.test(clean)) return;
  const clipped = clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
  const key = normalizeBulletKey(clipped);
  if (!key) return;
  const existingIdx = list.findIndex((item) => {
    const ek = normalizeBulletKey(item);
    return ek === key || (ek.length >= 12 && (ek.includes(key) || key.includes(ek)));
  });
  if (existingIdx >= 0) {
    // Keep the richer/newer version when nearly identical
    if (clipped.length > list[existingIdx].length) {
      list[existingIdx] = clipped;
    }
    return;
  }
  list.push(clipped);
}

function splitSentences(text = '') {
  return String(text || '')
    .split(/(?:\r?\n|[。！？!?；;])+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
}

/**
 * Parse an existing anchored 5-section summary (or legacy flat summary) into
 * structured section bullet arrays keyed by section index 1..5.
 */
export function parseAnchoredSections(summaryText = '') {
  const buckets = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  const raw = sanitizeTextForCompaction(String(summaryText || '')).trim();
  if (!raw) return buckets;

  // Check for anchored Markdown headings (`### 1. ...` .. `### 5. ...`)
  const lines = raw.split(/\r?\n/);
  let currentIdx = 0;
  let foundAnchoredHeading = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const headingMatch = trimmed.match(/^#{1,4}\s*([1-5])[\.、\s]+/);
    if (headingMatch) {
      currentIdx = Number(headingMatch[1]);
      foundAnchoredHeading = true;
      continue;
    }
    if (currentIdx >= 1 && currentIdx <= 5) {
      const item = trimmed.replace(/^[-*•]\s+/, '').trim();
      if (item && !PLACEHOLDER_RE.test(item)) {
        if (currentIdx === 5) {
          // Section 5 may pack comma/顿号-separated identifiers per line
          for (const part of item.split(/[、,，;；]+/)) {
            const p = part.trim();
            if (p && !PLACEHOLDER_RE.test(p)) {
              pushUniqueBullet(buckets[5], p, 96);
            }
          }
        } else {
          pushUniqueBullet(buckets[currentIdx], item, 150);
        }
      }
    }
  }

  if (foundAnchoredHeading) {
    return buckets;
  }

  // Legacy flat summary migration: `历史冻结：... | 诉求：... | 结论：... | 工具：...`
  const legacyParts = raw
    .split(/\s*\|\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of legacyParts) {
    if (/^诉求[：:]/.test(part)) {
      pushUniqueBullet(buckets[1], part.replace(/^诉求[：:]\s*/, ''), 140);
    } else if (/^结论[：:]/.test(part)) {
      pushUniqueBullet(buckets[2], part.replace(/^结论[：:]\s*/, ''), 140);
    } else if (/^工具[：:]/.test(part)) {
      pushUniqueBullet(buckets[3], part.replace(/^工具[：:]\s*/, ''), 140);
    } else if (/^历史冻结[：:]/.test(part)) {
      pushUniqueBullet(buckets[2], part.replace(/^历史冻结[：:]\s*/, ''), 140);
    } else {
      pushUniqueBullet(buckets[2], part, 140);
    }
  }
  return buckets;
}

/**
 * Check whether text contains all 5 required anchored section headings.
 */
export function hasAllAnchoredSections(summaryText = '') {
  const str = String(summaryText || '');
  if (!str.trim()) return false;
  for (const sec of ANCHORED_COMPACTION_SECTIONS) {
    const re = new RegExp(`^#{2,4}\\s*${sec.index}[\\.、\\s]+`, 'm');
    if (!re.test(str)) return false;
  }
  return true;
}

/**
 * Safely extract technical key identifiers (paths, commits, VMIDs, room/provider/model IDs,
 * ports, DB tables, error codes) from already-redacted text. NEVER emits secrets.
 */
export function extractSafeKeyIdentifiers(texts = [], { maxItems = 14 } = {}) {
  const inputList = Array.isArray(texts) ? texts : [texts];
  const combined = inputList.map((t) => sanitizeTextForCompaction(String(t ?? ''))).join('\n');
  if (!combined.trim()) return [];

  const found = [];
  const seenLower = new Set();

  const addId = (rawVal) => {
    const cleaned = String(rawVal || '')
      .trim()
      .replace(/^[`'"([{<]+/, '')
      .replace(/[`'".,;:!?)}\]}>]+$/, '');
    if (!cleaned || cleaned.length < 3 || cleaned.length > 96) return;
    if (/REDACTED/i.test(cleaned)) return;
    if (containsSensitiveSecret(cleaned)) return;
    if (/^(?:sk-|gh[pousr]_|glpat-|AKIA|AIza|eyJ|xox[baprs]-)/i.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (seenLower.has(key)) return;
    seenLower.add(key);
    found.push(cleaned);
  };

  const patterns = [
    // File paths (POSIX relative/absolute with extension or known dirs, and Windows paths)
    /(?:(?:\.\.?\/|\/(?:etc|var|opt|srv|home|root|tmp|data|usr|app)\/|[a-zA-Z0-9_-]+\/(?:[a-zA-Z0-9_.-]+\/)*)[a-zA-Z0-9_.-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|ya?ml|sql|db|md|sh|ps1|py|go|rs|conf|cfg|env|toml|ini|log|html|css|vue|svelte|cpp|hpp|h|c))/g,
    /(?:[A-Za-z]:\\(?:[^\s\\/:*?"<>|'`,;，。；]+\\)+[^\s\\/:*?"<>|'`,;，。；]+\.[a-zA-Z0-9]{1,8})/g,
    // Commit SHAs (explicit commit/sha prefix OR 7-40 hex with both digits & letters)
    /\b(?:commit|sha|rev)\s*[:=#]?\s*([0-9a-f]{7,40})\b/gi,
    /\b(?=[0-9a-f]{7,40}\b)(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g,
    // VMIDs / PVE guests
    /\b(?:VMID|vmid|CT|LXC|qemu|vm)[\s:=#/-]*(\d{2,6})\b/gi,
    // Room IDs, Provider IDs, Role/Context IDs
    /\b(?:room-[a-z0-9_-]{3,48}|prov(?:ider)?[-_][a-z0-9_-]{2,48}|msg-[a-z0-9_-]{4,48})\b/gi,
    // Model IDs
    /\b(?:(?:opencode|openai|anthropic|google|deepseek|qwen|moonshot|zhipu)\/[a-z0-9._-]{3,48}|(?:gpt|claude|gemini|deepseek|qwen|llama|mistral|o[134])-[a-z0-9._-]{2,40})\b/gi,
    // DB table names
    /\b(?:agent_chat_[a-z0-9_]+|assistant_[a-z0-9_]+|model_gateway_[a-z0-9_]+|proactive_[a-z0-9_]+)\b/g,
    // Error codes & HTTP 4xx/5xx
    /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EACCES|EPERM|EMSGSIZE|ABORT_ERR|AUTH_FAILED|SQLITE_[A-Z0-9_]+|ERR_[A-Z0-9_]+|INVALID_[A-Z0-9_]+|HTTP\s*[45]\d\d)\b/g,
    // Ports (explicit port= / port: / :8080 / 443/tcp)
    /\b(?:port\s*[:=]?\s*\d{2,5}|\d{2,5}\/(?:tcp|udp))\b/gi,
    /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})\b/g,
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(combined)) !== null) {
      if (found.length >= maxItems) break;
      const full = m[0];
      // For commit/sha/VMID/port preserve readable prefix
      if (/^(?:commit|sha|rev)\b/i.test(full) && m[1]) {
        addId(`commit:${m[1].slice(0, 10)}`);
      } else if (/^(?:VMID|vmid)\b/i.test(full) && m[1]) {
        addId(`VMID ${m[1]}`);
      } else if (/^(?:CT|LXC)\b/i.test(full) && m[1]) {
        addId(`CT ${m[1]}`);
      } else if (/^qemu\b/i.test(full) && m[1]) {
        addId(`qemu/${m[1]}`);
      } else if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0):/i.test(full)) {
        addId(full);
      } else {
        addId(full);
      }
    }
    if (found.length >= maxItems) break;
  }

  return found.slice(0, maxItems);
}

function normalizeMessageEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const msg = entry.msg && typeof entry.msg === 'object' ? entry.msg : entry;

  // Support both agent-chat message rows and OpenAI harness messages
  const senderType = String(msg.senderType ?? msg.sender_type ?? '').trim().toLowerCase();
  const openaiRole = String(msg.role ?? '').trim().toLowerCase();

  let kind = 'agent';
  if (senderType === 'user' || openaiRole === 'user') kind = 'user';
  else if (senderType === 'tool' || openaiRole === 'tool') kind = 'tool';
  else if (senderType === 'system' || openaiRole === 'system' || openaiRole === 'developer') kind = 'system';
  else kind = 'agent';

  let content = '';
  if (typeof msg.content === 'string') {
    content = msg.content;
  } else if (Array.isArray(msg.content)) {
    content = msg.content
      .map((p) => (typeof p === 'string' ? p : p?.text || ''))
      .filter(Boolean)
      .join(' ');
  } else if (msg.content != null) {
    content = JSON.stringify(msg.content);
  }

  let traces = [];
  if (Array.isArray(msg.traces)) {
    traces = msg.traces;
  } else if (typeof msg.traces_json === 'string' && msg.traces_json.trim()) {
    try {
      const parsed = JSON.parse(msg.traces_json);
      if (Array.isArray(parsed)) traces = parsed;
    } catch {
      traces = [];
    }
  }

  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      const name = String(tc?.function?.name || tc?.name || '').trim();
      if (name) {
        traces = [
          ...traces,
          {
            tool: name,
            output: String(tc?.function?.arguments || '').slice(0, 120),
          },
        ];
      }
    }
  }

  return {
    kind,
    content: sanitizeTextForCompaction(content),
    toolName: String(msg.name || msg.tool || '').trim(),
    senderName: String(msg.senderName ?? msg.sender_name ?? '').trim(),
    traces,
  };
}

function resolveEffectiveTokenBudget({
  existingSummary = '',
  dialogueAndToolTokens = 0,
  maxTokens = MAX_ROLE_FROZEN_SUMMARY_TOKENS,
} = {}) {
  const ceiling = Math.max(60, Math.min(1200, Math.round(Number(maxTokens) || MAX_ROLE_FROZEN_SUMMARY_TOKENS)));
  const segTokens = Math.max(0, Number(dialogueAndToolTokens) || 0);
  if (segTokens <= 0) return ceiling;

  const prevTokens = existingSummary ? estimateCompactionTokens(existingSummary) : 0;
  if (prevTokens <= 0) {
    // Ensure compacting a small/medium segment strictly reduces token footprint
    return Math.min(ceiling, Math.max(24, Math.floor(segTokens * 0.55)));
  }
  const totalReplacing = prevTokens + segTokens;
  if (totalReplacing <= ceiling) {
    return Math.min(ceiling, Math.max(64, Math.floor(totalReplacing * 0.78)));
  }
  return ceiling;
}

function renderAnchoredBuckets(buckets, effectiveMaxTokens, roleName = '') {
  const maxChars = Math.max(160, Math.round(effectiveMaxTokens * 2.25));
  const headingTokens = estimateCompactionTokens(
    ANCHORED_COMPACTION_SECTIONS.map((s) => s.heading).join('\n')
  );

  // If budget is extraordinarily tiny (cannot even hold 5 headings + minimal bullets), fall back gracefully
  if (effectiveMaxTokens < headingTokens + 16) {
    const compactParts = ANCHORED_COMPACTION_SECTIONS.map((sec) => {
      const items = buckets[sec.index] || [];
      const body = items.length > 0 ? items[0].slice(0, 28) : '无';
      return `${sec.heading}: ${body}`;
    });
    const compactText = sanitizeTextForCompaction(compactParts.join('\n'));
    return truncateToTokenBudget(compactText, effectiveMaxTokens);
  }

  // Proportional token budget across the 5 sections so ALL 5 headings survive intact
  const bodyTokenBudget = Math.max(30, effectiveMaxTokens - headingTokens - 12);
  const weights = { 1: 0.24, 2: 0.24, 3: 0.20, 4: 0.16, 5: 0.16 };

  const renderSectionLines = (secIdx, secTokenBudget) => {
    const items = Array.isArray(buckets[secIdx]) ? buckets[secIdx] : [];
    if (items.length === 0) {
      if (secIdx === 2 && roleName && buckets[1].length === 0 && buckets[3].length === 0) {
        return [`- ${roleName}已完成历史上下文归档`];
      }
      return [`- ${SECTION_PLACEHOLDER}`];
    }

    if (secIdx === 5) {
      // Compact comma-separated index bullet(s) for Section 5
      const packed = [];
      let usedTok = 0;
      for (const idItem of items) {
        const nextStr = packed.length === 0 ? `- ${idItem}` : `- ${[...packed, idItem].join('、')}`;
        const tok = estimateCompactionTokens(nextStr);
        if (tok > secTokenBudget && packed.length > 0) break;
        packed.push(idItem);
        usedTok = tok;
      }
      if (packed.length === 0) {
        return [`- ${truncateToTokenBudget(items[0], Math.max(10, secTokenBudget))}`];
      }
      void usedTok;
      return [`- ${packed.join('、')}`];
    }

    const lines = [];
    let usedTok = 0;
    const perBulletCap = Math.max(18, Math.floor(secTokenBudget * 0.65));
    for (const rawItem of items) {
      const remaining = secTokenBudget - usedTok;
      if (remaining < 10 && lines.length > 0) break;
      const trimmedItem = truncateToTokenBudget(rawItem, Math.min(perBulletCap, Math.max(12, remaining - 2)));
      if (!trimmedItem) break;
      const line = `- ${trimmedItem}`;
      const lineTok = estimateCompactionTokens(line);
      if (usedTok + lineTok > secTokenBudget && lines.length > 0) break;
      lines.push(line);
      usedTok += lineTok;
      if (lines.length >= 4) break;
    }
    return lines.length > 0 ? lines : [`- ${SECTION_PLACEHOLDER}`];
  };

  let scale = 1.0;
  let rendered = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const blocks = ANCHORED_COMPACTION_SECTIONS.map((sec) => {
      const secBudget = Math.max(12, Math.floor(bodyTokenBudget * weights[sec.index] * scale));
      const lines = renderSectionLines(sec.index, secBudget);
      return `${sec.heading}\n${lines.join('\n')}`;
    });
    rendered = sanitizeTextForCompaction(blocks.join('\n'));
    if (estimateCompactionTokens(rendered) <= effectiveMaxTokens && rendered.length <= maxChars) {
      return rendered;
    }
    scale *= 0.72;
  }

  // Final guaranteed clamp preserving all 5 headings if tight
  if (estimateCompactionTokens(rendered) > effectiveMaxTokens) {
    return truncateToTokenBudget(rendered, effectiveMaxTokens);
  }
  return rendered;
}

/**
 * Deterministic 5-section Anchored Iterative Compaction (zero LLM dependency, never fails).
 */
export function formatAnchoredDeterministicSummary({
  existingSummary = '',
  relatedMessages = [],
  roleName = '',
  dialogueAndToolTokens = 0,
  maxTokens = MAX_ROLE_FROZEN_SUMMARY_TOKENS,
} = {}) {
  const buckets = parseAnchoredSections(existingSummary);
  const allTextsForIds = [sanitizeTextForCompaction(existingSummary)];
  const seenToolNotes = new Set();

  const normalizedList = (Array.isArray(relatedMessages) ? relatedMessages : [])
    .map(normalizeMessageEntry)
    .filter(Boolean);

  for (const item of normalizedList) {
    if (item.kind === 'system') continue;
    const rawContent = item.content;
    if (rawContent) allTextsForIds.push(rawContent);

    const cleaned = stripLeadingMentionsAndNoise(rawContent);
    const sentences = splitSentences(cleaned);

    if (item.kind === 'user') {
      // Carry user goals and explicit constraints into Section 1
      let addedConstraint = false;
      for (const s of sentences) {
        if (CONSTRAINT_CUE_RE.test(s)) {
          pushUniqueBullet(buckets[1], s, 130);
          addedConstraint = true;
        }
        if (OPEN_BLOCKER_CUE_RE.test(s)) {
          pushUniqueBullet(buckets[4], s, 120);
        }
      }
      if (!addedConstraint && cleaned) {
        pushUniqueBullet(buckets[1], cleaned, 130);
      } else if (cleaned && buckets[1].length < 2) {
        pushUniqueBullet(buckets[1], cleaned.slice(0, 110), 120);
      }
    } else if (item.kind === 'tool') {
      const tName = item.toolName || 'tool';
      const snippet = cleaned.slice(0, 80);
      const note = snippet ? `${tName}: ${snippet}` : tName;
      if (!seenToolNotes.has(note)) {
        seenToolNotes.add(note);
        pushUniqueBullet(buckets[3], note, 120);
      }
      if (/失败|error|exception|timeout|refused/i.test(cleaned)) {
        pushUniqueBullet(buckets[2], `${tName} 返回异常：${cleaned.slice(0, 90)}`, 120);
      }
    } else {
      // Agent turn
      let addedFact = false;
      let addedChange = false;
      for (const s of sentences) {
        if (OPEN_BLOCKER_CUE_RE.test(s)) {
          pushUniqueBullet(buckets[4], s, 120);
        }
        if (CHANGE_ARTIFACT_CUE_RE.test(s)) {
          pushUniqueBullet(buckets[3], s, 130);
          addedChange = true;
        }
        if (FACT_ROOT_CAUSE_CUE_RE.test(s)) {
          pushUniqueBullet(buckets[2], s, 130);
          addedFact = true;
        }
      }
      if (!addedFact && !addedChange && cleaned) {
        pushUniqueBullet(buckets[2], cleaned, 130);
      } else if (!addedFact && cleaned && buckets[2].length === 0) {
        pushUniqueBullet(buckets[2], cleaned.slice(0, 120), 130);
      }

      for (const tr of item.traces) {
        if (!tr || typeof tr !== 'object') continue;
        const toolName = String(tr.tool || tr.name || '').trim();
        if (!toolName || NOISE_TRACE_TOOLS.has(toolName.toLowerCase())) continue;
        const rawOut = sanitizeTextForCompaction(String(tr.output ?? tr.detail ?? ''));
        if (rawOut) allTextsForIds.push(rawOut);
        const snippet = rawOut.replace(/\s+/g, ' ').trim().slice(0, 56);
        const note = snippet ? `调用 ${toolName}（${snippet}）` : `调用 ${toolName}`;
        if (!seenToolNotes.has(toolName)) {
          seenToolNotes.add(toolName);
          pushUniqueBullet(buckets[3], note, 120);
        }
      }
    }
  }

  // Merge newly discovered safe identifiers with carried-forward ones
  const extractedIds = extractSafeKeyIdentifiers(allTextsForIds, { maxItems: 14 });
  for (const id of extractedIds) {
    pushUniqueBullet(buckets[5], id, 96);
  }

  // Keep lists bounded (preserve earliest hard constraints + latest updates)
  if (buckets[1].length > 5) {
    buckets[1] = [...buckets[1].slice(0, 2), ...buckets[1].slice(-3)];
  }
  if (buckets[2].length > 5) buckets[2] = buckets[2].slice(-5);
  if (buckets[3].length > 5) buckets[3] = buckets[3].slice(-5);
  if (buckets[4].length > 4) buckets[4] = buckets[4].slice(-4);
  if (buckets[5].length > 14) buckets[5] = buckets[5].slice(0, 14);

  const effectiveMaxTokens = resolveEffectiveTokenBudget({
    existingSummary,
    dialogueAndToolTokens,
    maxTokens,
  });

  return renderAnchoredBuckets(buckets, effectiveMaxTokens, roleName);
}

function buildRedactedTranscriptForLlm(relatedMessages = [], maxChars = 6000) {
  const lines = [];
  let totalChars = 0;

  const normalizedList = (Array.isArray(relatedMessages) ? relatedMessages : [])
    .map(normalizeMessageEntry)
    .filter(Boolean);

  for (const item of normalizedList) {
    if (item.kind === 'system') continue;
    const label =
      item.kind === 'user'
        ? '用户'
        : item.kind === 'tool'
          ? `工具(${item.toolName || 'tool'})`
          : item.senderName || '助手';
    const text = stripLeadingMentionsAndNoise(item.content).slice(0, 480);
    const traceNotes = [];
    for (const tr of item.traces) {
      if (!tr || typeof tr !== 'object') continue;
      const toolName = String(tr.tool || tr.name || '').trim();
      if (!toolName || NOISE_TRACE_TOOLS.has(toolName.toLowerCase())) continue;
      const out = sanitizeTextForCompaction(String(tr.output ?? tr.detail ?? ''))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      traceNotes.push(out ? `${toolName}(${out})` : toolName);
      if (traceNotes.length >= 4) break;
    }

    const parts = [];
    if (text) parts.push(`${label}：${text}`);
    if (traceNotes.length > 0) parts.push(`[工具调用：${traceNotes.join('；')}]`);
    if (parts.length === 0) continue;

    const line = parts.join(' ');
    if (totalChars + line.length > maxChars && lines.length > 0) {
      // Keep most recent turns if transcript is huge
      lines.shift();
    }
    lines.push(line);
    totalChars = lines.reduce((sum, l) => sum + l.length + 1, 0);
  }

  return sanitizeTextForCompaction(lines.join('\n'));
}

function validateAndNormalizeLlmAnchoredOutput(rawContent = '', effectiveMaxTokens = MAX_ROLE_FROZEN_SUMMARY_TOKENS) {
  let cleaned = String(rawContent || '').trim();
  if (!cleaned) return '';

  // Strip optional markdown code fences wrapping the whole response
  cleaned = cleaned
    .replace(/^```(?:markdown|md)?\s*\r?\n/i, '')
    .replace(/\r?\n```\s*$/i, '')
    .trim();

  if (!hasAllAnchoredSections(cleaned)) return '';

  // Secret safety pass: redact secrets, then reject if hard sensitive markers still remain
  cleaned = redactSecrets(cleaned);
  if (HARD_SECRET_TAG_RE.test(cleaned) || PRIVATE_KEY_MARKER_RE.test(cleaned)) {
    return '';
  }
  if (containsSensitiveSecret(cleaned)) {
    return '';
  }

  // Re-parse & re-render through budget-safe renderer if LLM output exceeded token budget
  const maxChars = Math.max(200, Math.round(effectiveMaxTokens * 2.25));
  if (estimateCompactionTokens(cleaned) > effectiveMaxTokens || cleaned.length > maxChars) {
    const parsedBuckets = parseAnchoredSections(cleaned);
    return renderAnchoredBuckets(parsedBuckets, effectiveMaxTokens);
  }

  return cleaned;
}

/**
 * Primary L1 Anchored Iterative Structured Compaction entry point.
 * Uses low-cost `triage` slot when available, seamlessly falling back to deterministic
 * 5-section anchored merge on any error, timeout, unavailability, or invalid output.
 */
export async function buildAnchoredRoleCompactedSummary({
  db = null,
  existingSummary = '',
  relatedMessages = [],
  roleName = '',
  roleId = '',
  dialogueAndToolTokens = 0,
  llmCaller = null,
  modelGateway = null,
  maxTokens = MAX_ROLE_FROZEN_SUMMARY_TOKENS,
  timeoutMs = 12000,
} = {}) {
  const safeExisting = sanitizeTextForCompaction(String(existingSummary || '')).trim();
  const effectiveMaxTokens = resolveEffectiveTokenBudget({
    existingSummary: safeExisting,
    dialogueAndToolTokens,
    maxTokens,
  });

  const canTryLlm =
    Array.isArray(relatedMessages) &&
    relatedMessages.length > 0 &&
    (typeof llmCaller === 'function' ||
      Boolean(modelGateway?.isReady?.()) ||
      Boolean(db && isProactiveLlmReady(db, null, null)));

  if (canTryLlm) {
    try {
      const transcript = buildRedactedTranscriptForLlm(relatedMessages);
      if (transcript) {
        const schemaTemplate = ANCHORED_COMPACTION_SECTIONS.map((s) => `${s.heading}\n- ...`).join('\n');
        const systemPrompt = [
          '你是 Kuro Hub 的上下文锚点迭代压缩引擎（Anchored Iterative Structured Compaction）。',
          '你的任务是将【新增对话片段】增量合并到【已有冻结摘要】中，严格输出固定的 5 节中文 Markdown 结构：',
          schemaTemplate,
          '硬性规则：',
          '1. 增量合并而非推倒重写：必须保留已有摘要中尚未完成的目标、硬约束、未解决阻塞点及关键标识符，禁止丢失历史硬约束。',
          '2. 状态推进：已完成事项须迁移到「### 3. 已执行变更与产物」并移除过时噪声；每节仅保留简洁 `- ` 要点，无内容时写 `- （暂无）`。',
          '3. 第 5 节「关键标识符索引」原样保留关键文件路径、commit SHA、VMID、room/provider/model ID、端口、数据表名与错误码。',
          '4. 严禁输出任何明文密码、API Key、Token、私钥或 #密钥 内容。',
          `5. 仅输出上述 5 个章节本身，不要添加开场白、解释或代码块围栏，总长度严格控制在 ${effectiveMaxTokens} tokens 以内。`,
        ].join('\n');

        const userPrompt = [
          `【角色】${roleName || roleId || '助手'}`,
          `【已有冻结摘要】\n${safeExisting || '（首次压缩，无已有摘要）'}`,
          `【新增待压缩对话与工具记录】\n${transcript}`,
        ].join('\n\n');

        const llmRes = await callLowCostTriageModel(db, {
          systemPrompt,
          userPrompt,
          maxTokens: Math.min(900, Math.max(320, Math.round(effectiveMaxTokens * 1.4))),
          temperature: 0.15,
          timeoutMs,
          llmCaller,
          modelGateway,
          purpose: 'context_compaction',
        });

        if (llmRes?.ok && llmRes.content) {
          const validated = validateAndNormalizeLlmAnchoredOutput(llmRes.content, effectiveMaxTokens);
          if (validated) {
            return {
              summaryText: validated,
              mode: 'llm',
              model: String(llmRes.modelUsed || ''),
            };
          }
        }
      }
    } catch {
      // Seamless fallback to deterministic anchored summary
    }
  }

  const deterministicText = formatAnchoredDeterministicSummary({
    existingSummary: safeExisting,
    relatedMessages,
    roleName,
    dialogueAndToolTokens,
    maxTokens,
  });

  return {
    summaryText: deterministicText,
    mode: 'deterministic',
    model: '',
  };
}

/**
 * Adapter for `core/server/agent-harness/compaction.mjs` Stage 2 `summarizer` callback.
 * Supports iterative merging when a prior Stage 2 anchored handoff already sits in `middleMessages`.
 */
export function createHarnessAnchoredSummarizer({
  db = null,
  roleId = '',
  roleName = '',
  llmCaller = null,
  modelGateway = null,
  maxTokens = MAX_ROLE_FROZEN_SUMMARY_TOKENS,
  timeoutMs = 12000,
} = {}) {
  return async (middleMessages = []) => {
    const list = Array.isArray(middleMessages) ? middleMessages : [];
    let priorSummary = '';
    const turnsToMerge = [];

    for (const msg of list) {
      if (!msg || typeof msg !== 'object') continue;
      const contentStr = typeof msg.content === 'string' ? msg.content : '';
      if (msg.role === 'system' && hasAllAnchoredSections(contentStr)) {
        priorSummary = contentStr.replace(/^\[自动上下文交接摘要[^\]]*\]\s*/m, '').trim();
        continue;
      }
      turnsToMerge.push(msg);
    }

    const result = await buildAnchoredRoleCompactedSummary({
      db,
      existingSummary: priorSummary,
      relatedMessages: turnsToMerge,
      roleName,
      roleId,
      llmCaller,
      modelGateway,
      maxTokens,
      timeoutMs,
    });

    return `[自动上下文交接摘要 · 锚点迭代 · 已折叠 ${turnsToMerge.length} 条历史消息]\n${result.summaryText}`;
  };
}
