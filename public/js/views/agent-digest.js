/**
 * Kuro Hub — Structured Executive Digest Card Engine
 * Pure ES module (browser + Node compatible, zero external dependencies).
 *
 * Transforms medium/long structured agent replies into a scannable executive
 * digest card (Hero conclusion, status chips, semantic color-coded sections,
 * trailing action callout, and process-narration filtering) while preserving
 * full access to the raw reply.
 */

const CONCLUSION_HEADING_RE =
  /结论|总结|核心结论|摘要|概览|一句话|tl;?dr|summary|conclusion|result/i;
const DONE_HEADING_RE =
  /已执行|已完成|已处理|已修复|变更|成果|执行结果|操作记录|排查结果|验证|交付|done|completed|executed|changes|fixed/i;
const WARN_HEADING_RE =
  /需要注意|注意|风险|隐患|限制|局限|警告|异常|未验证|没能验证|坑|caveat|warning|risk|notice|limitation/i;
const ACTION_HEADING_RE =
  /待确认|下一步|建议|待办|未动|留着没动|保留|需要你|决策|审批|操作建议|next|action|recommend|pending|todo/i;
const EXTRA_KNOWN_HEADING_RE =
  /发现|问题|修复|原因|根因|现状|背景|影响|排查|检查|说明|详情|补充|汇总|进度|计划|清单|状态|跳过|未处理|overview|findings|issues|details|notes|status|plan/i;

const PREAMBLE_ZH_RE =
  /^(?:(?:好的|好|行|收到|明白)[，,。！!\s]*)?(?:我先|先查|先看|先去|先检查|先确认|正在|稍等|好的，我先|让我先|我去查|我去确认|接下来我|我再查|现在我先|先帮你)/;
const PREAMBLE_EN_RE =
  /^(?:(?:Okay|OK|Sure|Alright|Now|First|Next)[,:\s]+)?(?:Waiting for|Let me |Checking |Looking into |Looking at |Running |I'll first |I will check|I'll check|I'm checking|I'm waiting)/i;

const INLINE_CONCLUSION_RE =
  /^(?:\*\*)?(结论|总结|核心结论|摘要|概览|一句话|tl;?dr|summary|conclusion)(?:\*\*)?\s*[:：]\s*(.+)$/i;

const ATX_HEADING_RE = /^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/;
const STANDALONE_BOLD_HEADING_RE = /^\s*\*\*([^*\n]{1,36})\*\*\s*[:：]?\s*$/;
const BULLET_LINE_RE = /^(\s*)(?:[-*+•▪◦]|(\d+)[.)、])\s+(.+)$/;

const ACTION_PROMPT_RE =
  /确认|请给|请告知|请提供|需要你|麻烦|是否|要不要|如果你|可以告诉我|随时告诉我|回复我|下一步|维护窗口|授权|批准|怎么处理|你决定|发给我|给我|？|\?|\bconfirm\b|\bplease\b|\blet me know\b|\bwould you like\b|\bshould i\b|\bapprove\b/i;

const MAX_SECTIONS = 4;
const MAX_ITEMS_PER_SECTION = 4;
const MAX_CHIPS = 5;
const MAX_CHIP_LEN = 16;
const MAX_GROUPED_DETAIL_LEN = 110;
const MAX_SINGLE_DETAIL_LEN = 128;
const MAX_CONCLUSION_LEN = 240;
const MAX_ACTION_CALLOUT_LEN = 240;
const MAX_COMPACT_URL_HOST_PATH_LEN = 48;
const LONG_RAW_URL_THRESHOLD = 72;

const RAW_HTTP_URL_RE = /https?:\/\/[^\s<>()'"`\[\]{}，。；！？、]+/g;
const AUTH_URL_RE =
  /(?:signin|login|auth|oauth|authorize|consent|sso|token|callback)/i;
const TRAILING_URL_PUNCT_RE = /[.,;:!?)\]}，。；！？、：]+$/;
const INLINE_MD_LINK_TOKEN_RE = /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)<>"']+)\)/g;
const COMPACT_URL_SCAN_RE =
  /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)<>"']+)\)|`(https?:\/\/[^\s<>()'"`\[\]{}，。；！？、]+)`|(https?:\/\/[^\s<>()'"`\[\]{}，。；！？、]+)/g;

const INLINE_CODE_PROMPT_RE_1 =
  /(?:把|将|把一次性|把授权)?\s*(?:一次性\s*)?(?:code|授权码|验证码|口令|token|pin)\s*(?:发给我|发我|给我|回复给我|贴给我|粘贴给我|告诉我)/i;
const INLINE_CODE_PROMPT_RE_2 = /login\s+--code(?![A-Za-z0-9_])/i;
const INLINE_CODE_PROMPT_RE_3 =
  /(?:给我|发我|返回|提供|回复|粘贴|贴给我).{0,10}(?:一次性\s*)?(?:code|授权码|验证码|口令|token|pin)(?![A-Za-z0-9_])/i;

const SECTION_KIND_PRIORITY = Object.freeze({
  done: 0,
  warn: 1,
  action: 2,
  info: 3,
});

function parseSafeHttpUrl(rawCandidate) {
  const cleaned = String(rawCandidate ?? '')
    .trim()
    .replace(TRAILING_URL_PUNCT_RE, '');
  if (!cleaned || /[\s<>'"`]/.test(cleaned)) return null;
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (!parsed.hostname) return null;
  const pathname = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
  const rawHostPath = `${parsed.host}${pathname}`;
  const hostPath =
    rawHostPath.length > MAX_COMPACT_URL_HOST_PATH_LEN
      ? `${rawHostPath.slice(0, MAX_COMPACT_URL_HOST_PATH_LEN - 1)}…`
      : rawHostPath;
  return {
    url: cleaned,
    hostPath,
    isAuthLike: AUTH_URL_RE.test(cleaned),
  };
}

export function extractSafeHttpUrls(text, maxCount = 3) {
  const src = String(text ?? '');
  if (!src || maxCount <= 0) return [];
  const results = [];
  const seen = new Set();
  const re = new RegExp(RAW_HTTP_URL_RE.source, 'g');
  let m;
  while ((m = re.exec(src)) !== null) {
    const parsed = parseSafeHttpUrl(m[0]);
    if (!parsed || seen.has(parsed.url)) continue;
    seen.add(parsed.url);
    results.push(parsed);
    if (results.length >= maxCount) break;
  }
  return results;
}

export function detectInlineCodePrompt(text) {
  const empty = { matched: false, placeholder: '', submitLabel: '', prefix: '' };
  const raw = String(text ?? '');
  if (!raw.trim()) return empty;

  // Strip http(s) URLs first so query params like `code_challenge` or `token=` never cause false positives
  const withoutUrls = raw.replace(new RegExp(RAW_HTTP_URL_RE.source, 'g'), ' ');
  const normalized = withoutUrls.replace(/[`*]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return empty;

  const match =
    normalized.match(INLINE_CODE_PROMPT_RE_1) ||
    normalized.match(INLINE_CODE_PROMPT_RE_2) ||
    normalized.match(INLINE_CODE_PROMPT_RE_3);
  if (!match) return empty;

  const cue = match[0];
  if (/验证码/.test(cue)) {
    return {
      matched: true,
      placeholder: '粘贴收到的验证码，回车或点提交…',
      submitLabel: '提交验证码',
      prefix: '验证码是：',
    };
  }
  if (/token/i.test(cue)) {
    return {
      matched: true,
      placeholder: '粘贴 Token，回车或点提交…',
      submitLabel: '提交 Token',
      prefix: 'Token 是：',
    };
  }
  return {
    matched: true,
    placeholder: '授权后粘贴一次性 code，回车或点提交…',
    submitLabel: '提交 code',
    prefix: '我已完成授权，code 是：',
  };
}

function compactLongUrlsToMarkdown(text, maxRawUrlLen = LONG_RAW_URL_THRESHOLD) {
  const src = String(text ?? '');
  if (!src || !/https?:\/\//i.test(src)) return src;
  return src.replace(
    COMPACT_URL_SCAN_RE,
    (full, mdLabel, mdUrl, backtickUrl, bareUrl) => {
      if (mdUrl) {
        const safe = parseSafeHttpUrl(mdUrl);
        return safe ? `[${mdLabel}](${safe.url})` : full;
      }
      const rawToken = backtickUrl || bareUrl;
      if (!rawToken) return full;
      const trailMatch = rawToken.match(TRAILING_URL_PUNCT_RE);
      const trailing = trailMatch ? trailMatch[0] : '';
      const candidate = trailing ? rawToken.slice(0, -trailing.length) : rawToken;
      if (candidate.length <= maxRawUrlLen) return full;
      const safe = parseSafeHttpUrl(candidate);
      if (!safe) return full;
      const safeLabel = safe.hostPath.replace(/[\[\]]/g, '') || safe.hostPath;
      return `[${safeLabel}](${safe.url})${trailing}`;
    }
  );
}

function defaultEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderPlainWithLinksAndBold(part, escFn) {
  const renderText = (segment) =>
    escFn(segment).replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');

  const linkRe = /\[([^\]\n]{1,120})\]\(([^\s)<>"']+)\)/g;
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = linkRe.exec(part)) !== null) {
    if (m.index > lastIdx) {
      out += renderText(part.slice(lastIdx, m.index));
    }
    const safe = parseSafeHttpUrl(m[2]);
    if (safe) {
      out += `<a class="ac-md-link" href="${escFn(safe.url)}" target="_blank" rel="noopener noreferrer">${renderText(m[1])}</a>`;
    } else {
      out += renderText(m[0]);
    }
    lastIdx = linkRe.lastIndex;
  }
  if (lastIdx < part.length) {
    out += renderText(part.slice(lastIdx));
  }
  return out;
}

function defaultRenderInline(str, escFn = defaultEsc) {
  const text = String(str ?? '');
  if (!text) return '';
  // Split by inline code spans first so backtick contents are escaped verbatim
  // and never interpreted as bold markdown or links.
  const parts = text.split(/(`[^`\n]+`)/g);
  return parts
    .map((part) => {
      if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
        return `<code class="ac-inline-code">${escFn(part.slice(1, -1))}</code>`;
      }
      return renderPlainWithLinksAndBold(part, escFn);
    })
    .join('');
}

function normalizeNewlines(rawText) {
  return String(rawText ?? '').replace(/\r\n?/g, '\n');
}

function stripHeadingDecorators(text) {
  let s = String(text ?? '').trim();
  // Remove leading decorative symbols/emojis (common in LLM headings)
  s = s.replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF✓✔⚠⏸▶●•▪▫◆◇📌🔍✅❌⚡🛠️🔧📋📝✨]+\s*/u, '');
  // Remove outer bold markers if the whole heading is wrapped
  const boldWrap = s.match(/^\*\*([^*\n]+)\*\*$/);
  if (boldWrap) s = boldWrap[1].trim();
  // Remove trailing colon
  s = s.replace(/[:：]\s*$/, '').trim();
  return s;
}

function isKnownHeadingText(cleanTitle) {
  return (
    CONCLUSION_HEADING_RE.test(cleanTitle) ||
    DONE_HEADING_RE.test(cleanTitle) ||
    WARN_HEADING_RE.test(cleanTitle) ||
    ACTION_HEADING_RE.test(cleanTitle) ||
    EXTRA_KNOWN_HEADING_RE.test(cleanTitle)
  );
}

function classifyHeadingKind(rawTitle) {
  const title = stripHeadingDecorators(rawTitle);
  // Check specific `done` compounds (e.g. 执行结果 / 排查结果) and `warn` (e.g. 未验证)
  // before falling through so compound headings land in the right semantic bucket.
  if (CONCLUSION_HEADING_RE.test(title) && !DONE_HEADING_RE.test(title)) {
    return 'conclusion';
  }
  if (WARN_HEADING_RE.test(title)) {
    return 'warn';
  }
  if (ACTION_HEADING_RE.test(title)) {
    return 'action';
  }
  if (DONE_HEADING_RE.test(title)) {
    return 'done';
  }
  if (CONCLUSION_HEADING_RE.test(title)) {
    return 'conclusion';
  }
  return 'info';
}

function isPreambleLine(trimmed) {
  if (!trimmed || trimmed.length > 160) return false;
  if (ATX_HEADING_RE.test(trimmed)) return false;
  if (BULLET_LINE_RE.test(trimmed)) return false;
  return PREAMBLE_ZH_RE.test(trimmed) || PREAMBLE_EN_RE.test(trimmed);
}

function computeFencedCodeRatio(text) {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const lines = trimmed.split('\n');
  let inFence = false;
  let fencedChars = 0;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      fencedChars += line.length + 1;
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      fencedChars += line.length + 1;
    }
  }
  return Math.min(1, fencedChars / trimmed.length);
}

function nextNonEmptyLineInfo(lines, startIdx) {
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed) {
      return { index: i, line: lines[i], trimmed };
    }
  }
  return null;
}

function detectHeadingAtLine(lines, idx, { prevWasBlank, isFirstSubstantive } = {}) {
  const rawLine = lines[idx];
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  // 1. Standard Markdown ATX heading (# / ## / ### / ####)
  const atx = trimmed.match(ATX_HEADING_RE);
  if (atx) {
    const clean = stripHeadingDecorators(atx[2]);
    if (clean) {
      return { title: clean, kind: classifyHeadingKind(clean), inlineBody: '' };
    }
  }

  // 2. Inline labeled conclusion line (e.g. "结论：..." or "**核心结论**：...")
  const inlineConc = trimmed.match(INLINE_CONCLUSION_RE);
  if (inlineConc) {
    const clean = stripHeadingDecorators(inlineConc[1]);
    const body = inlineConc[2].trim();
    if (clean && body) {
      return { title: clean, kind: 'conclusion', inlineBody: body };
    }
  }

  // Never treat preamble narration or bullet lines as plain headings
  if (isPreambleLine(trimmed)) return null;

  const bulletMatch = rawLine.match(BULLET_LINE_RE);
  if (bulletMatch) {
    // Allow numbered headings ONLY if short, matches known heading keyword, and followed by non-numbered bullets
    if (bulletMatch[2]) {
      const candidate = stripHeadingDecorators(bulletMatch[3]);
      const next = nextNonEmptyLineInfo(lines, idx);
      const nextBullet = next ? next.line.match(BULLET_LINE_RE) : null;
      if (
        candidate.length > 0 &&
        candidate.length <= 24 &&
        !/[。！？!?；;，,]$/.test(candidate) &&
        isKnownHeadingText(candidate) &&
        nextBullet &&
        !nextBullet[2]
      ) {
        return { title: candidate, kind: classifyHeadingKind(candidate), inlineBody: '' };
      }
    }
    return null;
  }

  // Standalone plain-line or **Heading** must be followed by content/bullets
  const next = nextNonEmptyLineInfo(lines, idx);
  if (!next) return null;

  // 3. Standalone **Heading** line
  const boldOnly = trimmed.match(STANDALONE_BOLD_HEADING_RE);
  if (boldOnly) {
    const clean = stripHeadingDecorators(boldOnly[1]);
    if (clean && clean.length <= 28 && !/[。！？!?；;]$/.test(clean)) {
      return { title: clean, kind: classifyHeadingKind(clean), inlineBody: '' };
    }
  }

  // 4. Plain short heading line (<= 28 chars, no trailing period/sentence punct)
  const hasTrailingColon = /[:：]$/.test(trimmed);
  const clean = stripHeadingDecorators(trimmed);
  if (!clean || clean.length > 28) return null;
  if (/[。！？!?；;，,]$/.test(clean)) return null;
  // Avoid treating URLs, key: value pairs, or table rows as plain headings
  if (/^https?:\/\//i.test(clean) || /^\|/.test(trimmed)) return null;
  if (!hasTrailingColon && /[:：]\s*\S/.test(clean)) return null;

  const known = isKnownHeadingText(clean);
  const nextIsBullet = BULLET_LINE_RE.test(next.line);
  const nextIsHeading = ATX_HEADING_RE.test(next.trimmed);
  if (nextIsHeading) return null;

  if (known) {
    return { title: clean, kind: classifyHeadingKind(clean), inlineBody: '' };
  }
  if ((prevWasBlank || isFirstSubstantive) && (nextIsBullet || hasTrailingColon)) {
    return { title: clean, kind: classifyHeadingKind(clean), inlineBody: '' };
  }

  return null;
}

function stripLeadingPreamble(lines) {
  let idx = 0;
  let omitted = 0;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (!trimmed) {
      idx += 1;
      continue;
    }
    if (isPreambleLine(trimmed)) {
      omitted += 1;
      idx += 1;
      continue;
    }
    break;
  }
  // Guard: never strip everything
  const remaining = lines.slice(idx);
  const hasRemainingText = remaining.some((l) => l.trim().length > 0);
  if (!hasRemainingText) {
    return { lines, omittedPreambleCount: 0 };
  }
  return { lines: remaining, omittedPreambleCount: omitted };
}

function analyzeStructure(rawText) {
  const normalized = normalizeNewlines(rawText);
  const allLines = normalized.split('\n');
  const { lines, omittedPreambleCount } = stripLeadingPreamble(allLines);

  let headingCount = 0;
  let listItemCount = 0;
  let paragraphCount = 0;
  let inFence = false;
  let inParagraph = false;
  let prevWasBlank = true;
  let seenSubstantive = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      inParagraph = false;
      prevWasBlank = false;
      continue;
    }
    if (inFence) continue;

    if (!trimmed) {
      inParagraph = false;
      prevWasBlank = true;
      continue;
    }

    const heading = detectHeadingAtLine(lines, i, {
      prevWasBlank,
      isFirstSubstantive: !seenSubstantive,
    });
    if (heading) {
      headingCount += 1;
      inParagraph = false;
      prevWasBlank = false;
      seenSubstantive = true;
      continue;
    }

    if (BULLET_LINE_RE.test(line)) {
      listItemCount += 1;
      inParagraph = false;
      prevWasBlank = false;
      seenSubstantive = true;
      continue;
    }

    if (!inParagraph) {
      paragraphCount += 1;
      inParagraph = true;
    }
    prevWasBlank = false;
    seenSubstantive = true;
  }

  return {
    normalized,
    omittedPreambleCount,
    headingCount,
    listItemCount,
    paragraphCount,
  };
}

export function shouldRenderDigestCard(rawText, opts = {}) {
  if (!rawText || typeof rawText !== 'string') return false;
  if (opts.isStreaming || opts.isBriefCard || opts.isErrorTone) return false;

  const normalized = normalizeNewlines(rawText);
  const trimmed = normalized.trim();
  if (!trimmed) return false;

  // Skip already-rendered HTML preview / agent card fragments
  if (/data-html-preview/i.test(trimmed) || /<div\s+class=["'][^"']*ac-/i.test(trimmed)) {
    return false;
  }

  // Skip pure or mostly fenced code blocks (> 65% chars inside ``` fences)
  if (computeFencedCodeRatio(trimmed) > 0.65) {
    return false;
  }

  const nonEmptyLines = trimmed.split('\n').filter((l) => l.trim().length > 0).length;
  if (trimmed.length < 240 && nonEmptyLines < 7) {
    return false;
  }

  const stats = analyzeStructure(trimmed);
  if (stats.headingCount >= 2) return true;
  if (stats.headingCount >= 1 && stats.listItemCount >= 3) return true;
  if (stats.listItemCount >= 5 && trimmed.length >= 300) return true;
  if (trimmed.length >= 420 && stats.paragraphCount + stats.headingCount >= 3) return true;

  return false;
}

function normalizeEntityTitle(raw) {
  let s = String(raw ?? '').trim();
  // Strip wrapping bold if present
  s = s.replace(/^\*\*([^*\n]+)\*\*$/, '$1').trim();
  s = s.replace(/[:：]\s*$/, '').trim();
  // Format compact entity tags like VM104(ubuntu,192.168.31.13) -> VM104 (ubuntu, 192.168.31.13)
  s = s.replace(/^([A-Za-z0-9_.\u4e00-\u9fa5-]+)\(([^()\n]+)\)$/, (_, head, inner) => {
    const cleanInner = inner.replace(/\s*,\s*/g, ', ').trim();
    return `${head} (${cleanInner})`;
  });
  return s;
}

function truncatePlainTextSegment(seg, budget) {
  if (!seg || seg.length <= budget) return seg;
  let cut = seg.slice(0, Math.max(0, budget));

  // Never slice in the middle of a bare http(s) URL
  const bareUrlRe = new RegExp(RAW_HTTP_URL_RE.source, 'g');
  let m;
  while ((m = bareUrlRe.exec(seg)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (start < cut.length && end > cut.length) {
      const safe = parseSafeHttpUrl(m[0]);
      if (safe && start + safe.hostPath.length <= budget) {
        const safeLabel = safe.hostPath.replace(/[\[\]]/g, '') || safe.hostPath;
        return `${seg.slice(0, start)}[${safeLabel}](${safe.url})`;
      }
      cut = seg.slice(0, start);
      break;
    }
  }

  // Prefer cutting at a clean boundary if close to target
  const minBoundary = Math.floor(budget * 0.62);
  const boundaryIdx = Math.max(
    cut.lastIndexOf(' · '),
    cut.lastIndexOf('，'),
    cut.lastIndexOf(', '),
    cut.lastIndexOf('、'),
    cut.lastIndexOf('；'),
    cut.lastIndexOf('; '),
    cut.lastIndexOf('。'),
    cut.lastIndexOf(' ')
  );
  if (boundaryIdx >= minBoundary) {
    cut = cut.slice(0, boundaryIdx);
  }

  return cut.replace(/[\s·,，;；:：、]+$/, '');
}

function truncateInlineSafe(text, maxLen) {
  const normalized = String(text ?? '')
    .replace(/\[([^\]\n]{1,120})\]\(file:\/\/[^)\s]+\)/gi, (_, lbl) => `\`${String(lbl || '').trim()}\``)
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';

  const s = compactLongUrlsToMarkdown(normalized, LONG_RAW_URL_THRESHOLD);
  if (!s.includes('](') && s.length <= maxLen) return s;

  // Tokenize into plain text and atomic Markdown links so visible length is measured
  // by label text and full URLs are NEVER truncated mid-string.
  const tokens = [];
  const linkRe = new RegExp(INLINE_MD_LINK_TOKEN_RE.source, 'g');
  let lastIdx = 0;
  let m;
  while ((m = linkRe.exec(s)) !== null) {
    if (m.index > lastIdx) {
      tokens.push({ type: 'text', raw: s.slice(lastIdx, m.index) });
    }
    tokens.push({ type: 'link', raw: m[0], label: m[1], url: m[2] });
    lastIdx = linkRe.lastIndex;
  }
  if (lastIdx < s.length) {
    tokens.push({ type: 'text', raw: s.slice(lastIdx) });
  }

  const totalVisibleLen = tokens.reduce(
    (sum, tok) => sum + (tok.type === 'link' ? tok.label.length : tok.raw.length),
    0
  );
  if (totalVisibleLen <= maxLen) return s;

  const target = Math.max(12, maxLen - 1);
  let visUsed = 0;
  let cut = '';
  let truncated = false;

  for (const tok of tokens) {
    const remaining = target - visUsed;
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    if (tok.type === 'link') {
      if (tok.label.length <= remaining) {
        cut += tok.raw;
        visUsed += tok.label.length;
      } else if (remaining >= 10) {
        const shortLabel = `${tok.label.slice(0, remaining - 1)}…`;
        cut += `[${shortLabel}](${tok.url})`;
        visUsed += remaining;
        truncated = true;
        break;
      } else {
        truncated = true;
        break;
      }
    } else if (tok.raw.length <= remaining) {
      cut += tok.raw;
      visUsed += tok.raw.length;
    } else {
      cut += truncatePlainTextSegment(tok.raw, remaining);
      truncated = true;
      break;
    }
  }

  if (!truncated) return cut;

  if (!cut.endsWith(')')) {
    cut = cut.replace(/[\s·,，;；:：、]+$/, '');
  }

  // Ensure no dangling unclosed inline code backtick (ignoring URLs inside Markdown links)
  const visibleForBackticks = cut.replace(
    new RegExp(INLINE_MD_LINK_TOKEN_RE.source, 'g'),
    (_, lbl) => lbl
  );
  const backticks = (visibleForBackticks.match(/`/g) || []).length;
  if (backticks % 2 === 1) {
    const lastTick = cut.lastIndexOf('`');
    if (lastTick >= 0) {
      cut = cut.slice(0, lastTick).replace(/[\s·,，;；:：、]+$/, '');
    }
  }

  // Ensure no dangling unclosed ** bold marker (ignoring URLs inside Markdown links)
  const visibleForBold = cut.replace(
    new RegExp(INLINE_MD_LINK_TOKEN_RE.source, 'g'),
    (_, lbl) => lbl
  );
  const boldTokens = (visibleForBold.match(/\*\*/g) || []).length;
  if (boldTokens % 2 === 1) {
    const lastBold = cut.lastIndexOf('**');
    if (lastBold >= 0) {
      cut = cut.slice(0, lastBold).replace(/[\s·,，;；:：、]+$/, '');
    }
  }

  return `${cut}…`;
}

function cleanSubPoint(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。;；]+$/, '')
    .trim();
}

function compactSubBullets(subPoints, maxLen = MAX_GROUPED_DETAIL_LEN) {
  const cleaned = subPoints.map(cleanSubPoint).filter(Boolean);
  if (!cleaned.length) return '';
  const joined = cleaned.join(' · ');
  if (joined.length <= maxLen) return joined;

  // Try proportional compaction across sub-points so each bullet contributes signal
  if (cleaned.length > 1) {
    const sepLen = 3 * (cleaned.length - 1);
    const budget = Math.max(24, Math.floor((maxLen - sepLen) / cleaned.length));
    const shrunk = cleaned.map((pt) => (pt.length > budget + 8 ? truncateInlineSafe(pt, budget + 4) : pt));
    const reJoined = shrunk.join(' · ');
    if (reJoined.length <= maxLen) return reJoined;
    return truncateInlineSafe(reJoined, maxLen);
  }
  return truncateInlineSafe(joined, maxLen);
}

function isStandaloneEntityHeaderBullet(text) {
  const trimmed = String(text ?? '').trim();
  // Pattern A: **VM104(ubuntu,192.168.31.13)** or **VM104** (ubuntu) or **主机 A**：
  const boldHeader = trimmed.match(
    /^\*\*([^*\n]{1,64})\*\*(?:\s*[（(]([^）)\n]{1,48})[）)])?\s*[:：]?\s*$/
  );
  if (boldHeader) {
    const base = boldHeader[1].trim();
    const extra = boldHeader[2] ? ` (${boldHeader[2].replace(/\s*,\s*/g, ', ').trim()})` : '';
    return normalizeEntityTitle(`${base}${extra}`);
  }
  // Pattern B: `entity` alone with optional parenthetical and colon
  const codeHeader = trimmed.match(
    /^`([^`\n]{1,48})`(?:\s*[（(]([^）)\n]{1,48})[）)])?\s*[:：]?\s*$/
  );
  if (codeHeader) {
    const base = codeHeader[1].trim();
    const extra = codeHeader[2] ? ` (${codeHeader[2].replace(/\s*,\s*/g, ', ').trim()})` : '';
    return normalizeEntityTitle(`${base}${extra}`);
  }
  return '';
}

function parseKeyValueItem(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return { title: '', detail: '' };

  // Pattern 1a: **Key：** value or **Key:** value (colon inside bold markers)
  const boldInnerColonKv = trimmed.match(/^\*\*([^*\n]{1,56}?)\s*[:：]\*\*\s*(.+)$/);
  if (boldInnerColonKv) {
    return {
      title: normalizeEntityTitle(boldInnerColonKv[1].trim()),
      detail: truncateInlineSafe(boldInnerColonKv[2].trim(), MAX_SINGLE_DETAIL_LEN),
    };
  }

  // Pattern 1b: **Key**：value or **Key**: value (or **Key** (meta)：value)
  const boldKv = trimmed.match(
    /^\*\*([^*\n]{1,56})\*\*(\s*[（(][^）)\n]{1,40}[）)])?\s*[:：]\s*(.+)$/
  );
  if (boldKv) {
    const rawKey = `${boldKv[1].trim()}${boldKv[2] ? boldKv[2] : ''}`;
    return {
      title: normalizeEntityTitle(rawKey),
      detail: truncateInlineSafe(boldKv[3].trim(), MAX_SINGLE_DETAIL_LEN),
    };
  }

  // Pattern 2: **Key** — value / **Key** - value
  const boldDash = trimmed.match(/^\*\*([^*\n]{1,48})\*\*\s+[—–-]\s+(.+)$/);
  if (boldDash) {
    return {
      title: normalizeEntityTitle(boldDash[1].trim()),
      detail: truncateInlineSafe(boldDash[2].trim(), MAX_SINGLE_DETAIL_LEN),
    };
  }

  // Pattern 3: Plain Key：value (Chinese colon) or Key: value (ASCII colon + space)
  const plainKv = trimmed.match(/^([^:：\n]{1,26})(?:：\s*|:\s+)(.+)$/);
  if (plainKv) {
    const key = plainKv[1].trim();
    const val = plainKv[2].trim();
    const hasUnbalancedInlineMarkup =
      ((key.match(/\*\*/g) || []).length % 2 === 1) ||
      ((key.match(/`/g) || []).length % 2 === 1);
    const looksLikeUrlOrSentence =
      hasUnbalancedInlineMarkup ||
      /^https?$/i.test(key) ||
      /[。！？!?]/.test(key) ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(key);
    if (!looksLikeUrlOrSentence && val) {
      return {
        title: normalizeEntityTitle(key),
        detail: truncateInlineSafe(val, MAX_SINGLE_DETAIL_LEN),
      };
    }
  }

  // Standalone bold item with no sub-bullets
  const boldOnly = isStandaloneEntityHeaderBullet(trimmed);
  if (boldOnly) {
    return { title: boldOnly, detail: '' };
  }

  return {
    title: '',
    detail: truncateInlineSafe(trimmed, MAX_SINGLE_DETAIL_LEN),
  };
}

function parseSectionBodyEntries(bodyLines) {
  const entries = [];
  let inFence = false;
  let fenceLines = [];

  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    if (/^```/.test(trimmed)) {
      if (!inFence) {
        inFence = true;
        fenceLines = [];
      } else {
        inFence = false;
        if (fenceLines.length) {
          entries.push({
            type: 'paragraph',
            text: truncateInlineSafe(fenceLines.join(' '), 100),
            precededByBlank: true,
          });
        }
        fenceLines = [];
      }
      continue;
    }

    if (inFence) {
      if (trimmed && fenceLines.length < 2) fenceLines.push(trimmed);
      continue;
    }

    if (!trimmed) {
      entries.push({ type: 'blank' });
      continue;
    }

    // Skip Markdown table separator lines (e.g. | --- | --- |)
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) {
      continue;
    }

    // Convert Markdown table data rows cleanly
    if (/^\|.+\|$/.test(trimmed)) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      if (cells.length >= 2) {
        entries.push({
          type: 'bullet',
          indent: 0,
          text: `**${cells[0].replace(/\*\*/g, '')}**：${cells.slice(1).join(' · ')}`,
        });
      }
      continue;
    }

    const bullet = line.match(BULLET_LINE_RE);
    if (bullet) {
      entries.push({
        type: 'bullet',
        indent: bullet[1].replace(/\t/g, '  ').length,
        text: bullet[3].trim(),
      });
      continue;
    }

    // Non-bullet line: check if it is an indented continuation of the previous bullet
    const prev = entries[entries.length - 1];
    const leadingSpaces = line.length - line.trimStart().length;
    if (prev && prev.type === 'bullet' && leadingSpaces >= 2) {
      prev.text = `${prev.text} ${trimmed}`;
      continue;
    }

    // Merge consecutive non-bullet lines into a paragraph
    if (prev && prev.type === 'paragraph') {
      prev.text = `${prev.text} ${trimmed}`;
    } else {
      const precededByBlank = !prev || prev.type === 'blank';
      entries.push({
        type: 'paragraph',
        text: trimmed,
        precededByBlank,
      });
    }
  }

  return entries.filter((e) => e.type !== 'blank');
}

function buildSectionItems(entries, { sectionKind, isLastSection }) {
  let actionCallout = '';
  let rawActionCallout = '';
  const working = entries.slice();

  // Check if the last section ends with a standalone non-bullet decision/question paragraph
  if (isLastSection && working.length > 0) {
    const last = working[working.length - 1];
    const hasBulletsBefore = working.some((e) => e.type === 'bullet');
    if (
      last.type === 'paragraph' &&
      ((hasBulletsBefore && (sectionKind === 'action' || ACTION_PROMPT_RE.test(last.text))) ||
        (sectionKind === 'action' && !hasBulletsBefore && working.length === 1 && ACTION_PROMPT_RE.test(last.text)))
    ) {
      rawActionCallout = last.text;
      actionCallout = truncateInlineSafe(last.text, MAX_ACTION_CALLOUT_LEN);
      working.pop();
    }
  }

  const rawActionText = working
    .map((e) => String(e.text ?? '').trim())
    .filter(Boolean)
    .join('\n');

  // Group bullets & paragraphs into structured items
  const items = [];
  let i = 0;

  while (i < working.length) {
    const entry = working[i];
    if (entry.type === 'paragraph') {
      items.push(parseKeyValueItem(entry.text));
      i += 1;
      continue;
    }

    // Bullet entry
    const entityHeader = isStandaloneEntityHeaderBullet(entry.text);
    const next = working[i + 1];

    // Case 1: Indented sub-bullets under ANY parent bullet
    if (next && next.type === 'bullet' && next.indent > entry.indent) {
      const subPoints = [];
      let j = i + 1;
      while (j < working.length && working[j].type === 'bullet' && working[j].indent > entry.indent) {
        subPoints.push(working[j].text);
        j += 1;
      }
      if (entityHeader) {
        items.push({
          title: entityHeader,
          detail: compactSubBullets(subPoints, MAX_GROUPED_DETAIL_LEN),
          groupedEntity: true,
        });
      } else {
        const parsedParent = parseKeyValueItem(entry.text);
        const combined = parsedParent.title && parsedParent.detail
          ? [parsedParent.detail, ...subPoints]
          : subPoints;
        items.push({
          title: parsedParent.title || normalizeEntityTitle(entry.text),
          detail: compactSubBullets(combined, MAX_GROUPED_DETAIL_LEN),
          groupedEntity: Boolean(parsedParent.title),
        });
      }
      i = j;
      continue;
    }

    // Case 2: Flat sibling bullets under a standalone bold entity header
    // (e.g. `- **VM104(ubuntu,192.168.31.13)**` followed by `- 先关机...`, `- 重启后...`)
    if (entityHeader && next && next.type === 'bullet' && !isStandaloneEntityHeaderBullet(next.text)) {
      const subPoints = [];
      let j = i + 1;
      while (
        j < working.length &&
        working[j].type === 'bullet' &&
        !isStandaloneEntityHeaderBullet(working[j].text)
      ) {
        subPoints.push(working[j].text);
        j += 1;
      }
      items.push({
        title: entityHeader,
        detail: compactSubBullets(subPoints, MAX_GROUPED_DETAIL_LEN),
        groupedEntity: true,
      });
      i = j;
      continue;
    }

    // Case 3: Regular standalone bullet
    items.push(parseKeyValueItem(entry.text));
    i += 1;
  }

  return { items, actionCallout, rawActionCallout, rawActionText };
}

function extractConclusionText(bodyLines) {
  const entries = parseSectionBodyEntries(bodyLines);
  if (!entries.length) return '';

  const texts = [];
  for (const entry of entries) {
    if (entry.type === 'paragraph') {
      texts.push(entry.text);
    } else if (entry.type === 'bullet') {
      texts.push(entry.text);
    }
    if (texts.join(' ').length >= 160 || texts.length >= 2) break;
  }
  return truncateInlineSafe(texts.join(' '), MAX_CONCLUSION_LEN);
}

function shortEntityTag(title) {
  const s = String(title ?? '').trim();
  if (!s) return '';
  // Take primary identifier before parenthetical or colon (e.g. "VM104 (ubuntu, ...)" -> "VM104")
  const primary = s.split(/[（(：:]/)[0].trim();
  const candidate = primary || s;
  if (candidate.length <= 12) return candidate;
  // Fall back to first whitespace-delimited token if short
  const firstToken = candidate.split(/\s+/)[0];
  if (firstToken && firstToken.length <= 12) return firstToken;
  return `${candidate.slice(0, 11)}…`;
}

function clampChipLabel(label) {
  const s = String(label ?? '').trim();
  if (s.length <= MAX_CHIP_LEN) return s;
  return `${s.slice(0, MAX_CHIP_LEN - 1)}…`;
}

function extractChips(sections, actionCallout) {
  const chips = [];
  const seen = new Set();

  const pushChip = (kind, rawLabel) => {
    if (chips.length >= MAX_CHIPS) return;
    const label = clampChipLabel(rawLabel);
    if (!label || seen.has(label)) return;
    seen.add(label);
    chips.push({ kind, label });
  };

  // 1. Done entities or done count
  const doneSections = sections.filter((s) => s.kind === 'done');
  const doneEntityTitles = [];
  let doneTotal = 0;
  for (const sec of doneSections) {
    doneTotal += sec.totalCount;
    for (const item of sec.allItems) {
      if (item.groupedEntity && item.title) {
        doneEntityTitles.push(shortEntityTag(item.title));
      }
    }
  }
  if (doneEntityTitles.length > 0) {
    const uniqueEntities = [...new Set(doneEntityTitles.filter(Boolean))];
    const maxEntityChips = uniqueEntities.length <= 3 ? uniqueEntities.length : 2;
    for (let i = 0; i < maxEntityChips; i += 1) {
      pushChip('done', `✓ ${uniqueEntities[i]}`);
    }
    if (uniqueEntities.length > maxEntityChips) {
      pushChip('done', `✓ 共执行 ${doneTotal} 项`);
    }
  } else if (doneTotal > 0) {
    pushChip('done', `✓ 已执行 ${doneTotal} 项`);
  }

  // 2. Warning count
  const warnTotal = sections
    .filter((s) => s.kind === 'warn')
    .reduce((sum, s) => sum + s.totalCount, 0);
  if (warnTotal > 0) {
    pushChip('warn', `⚠ 注意 ${warnTotal} 项`);
  }

  // 3. Pending / action count
  const actionTotal = sections
    .filter((s) => s.kind === 'action')
    .reduce((sum, s) => sum + s.totalCount, 0);
  if (actionTotal > 0) {
    pushChip('action', `⏸ 待确认 ${actionTotal} 项`);
  } else if (actionCallout) {
    pushChip('action', '⏸ 待你确认');
  }

  // 4. Fill remaining slots (up to 3 total) with info section summaries if helpful
  if (chips.length < 3) {
    for (const sec of sections) {
      if (sec.kind !== 'info' || sec.totalCount <= 0) continue;
      const shortTitle = sec.title.length > 7 ? `${sec.title.slice(0, 6)}…` : sec.title;
      pushChip('info', `${shortTitle} ${sec.totalCount} 项`);
      if (chips.length >= MAX_CHIPS) break;
    }
  }

  return chips.slice(0, MAX_CHIPS);
}

export function parseStructuredReplyDigest(rawText) {
  const normalized = normalizeNewlines(rawText);
  const trimmedFull = normalized.trim();
  const totalChars = trimmedFull.length;
  const lineCount = trimmedFull ? trimmedFull.split('\n').length : 0;

  if (!trimmedFull) {
    return {
      conclusion: '',
      omittedPreambleCount: 0,
      chips: [],
      sections: [],
      actionCallout: '',
      actionCalloutUrls: [],
      actionCalloutInlineCode: detectInlineCodePrompt(''),
      totalChars: 0,
      lineCount: 0,
    };
  }

  const allLines = normalized.split('\n');
  const { lines, omittedPreambleCount } = stripLeadingPreamble(allLines);

  // Split into intro lines + heading-delimited raw sections
  const introLines = [];
  const rawSections = [];
  let current = null;
  let inFence = false;
  let prevWasBlank = true;
  let seenSubstantive = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      if (current) current.lines.push(line);
      else introLines.push(line);
      prevWasBlank = false;
      seenSubstantive = true;
      continue;
    }

    if (inFence) {
      if (current) current.lines.push(line);
      else introLines.push(line);
      continue;
    }

    if (!trimmed) {
      if (current) current.lines.push(line);
      else introLines.push(line);
      prevWasBlank = true;
      continue;
    }

    const heading = detectHeadingAtLine(lines, i, {
      prevWasBlank,
      isFirstSubstantive: !seenSubstantive,
    });
    if (heading) {
      current = {
        title: heading.title,
        kind: heading.kind,
        lines: heading.inlineBody ? [heading.inlineBody] : [],
      };
      rawSections.push(current);
      prevWasBlank = false;
      seenSubstantive = true;
      continue;
    }

    if (current) {
      current.lines.push(line);
    } else {
      introLines.push(line);
    }
    prevWasBlank = false;
    seenSubstantive = true;
  }

  // Extract hero conclusion
  let conclusion = '';
  const bodySections = [];

  for (const sec of rawSections) {
    if (sec.kind === 'conclusion' && !conclusion) {
      conclusion = extractConclusionText(sec.lines);
    } else {
      bodySections.push(sec);
    }
  }

  // If no explicit conclusion heading, check intro lines before first heading
  const introEntries = parseSectionBodyEntries(introLines);
  if (!conclusion && introEntries.length > 0) {
    const firstPara = introEntries.find((e) => e.type === 'paragraph');
    if (firstPara) {
      conclusion = truncateInlineSafe(firstPara.text, MAX_CONCLUSION_LEN);
    }
  }

  // If there were NO headings at all, turn remaining intro bullets/paragraphs into a single info section
  if (rawSections.length === 0 && introEntries.length > 0) {
    const remainingEntries = conclusion
      ? introEntries.filter((e, idx) => !(idx === introEntries.findIndex((x) => x.type === 'paragraph')))
      : introEntries;
    if (remainingEntries.length > 0) {
      bodySections.push({
        title: '核心要点',
        kind: 'info',
        lines: [],
        preParsedEntries: remainingEntries,
      });
    }
  }

  // Parse each body section into items & lift trailing user prompt into actionCallout
  let actionCallout = '';
  let rawActionCallout = '';
  const parsedSections = [];

  for (let idx = 0; idx < bodySections.length; idx += 1) {
    const sec = bodySections[idx];
    const isLast = idx === bodySections.length - 1;
    const effectiveKind = sec.kind === 'conclusion' ? 'info' : sec.kind;
    const rawSecText =
      Array.isArray(sec.lines) && sec.lines.length > 0
        ? sec.lines.join('\n')
        : (sec.preParsedEntries || []).map((e) => e.text).join('\n');
    const entries = sec.preParsedEntries || parseSectionBodyEntries(sec.lines);
    const {
      items,
      actionCallout: lifted,
      rawActionCallout: liftedRaw,
      rawActionText,
    } = buildSectionItems(entries, {
      sectionKind: effectiveKind,
      isLastSection: isLast,
    });
    if (lifted && !actionCallout) {
      actionCallout = lifted;
      rawActionCallout = liftedRaw;
    }

    // Collect full untruncated safe HTTP(S) URLs BEFORE truncation
    const allSecUrls = extractSafeHttpUrls(rawSecText);
    const liftedUrlSet = liftedRaw
      ? new Set(extractSafeHttpUrls(liftedRaw).map((u) => u.url))
      : null;
    const secScopedUrls = liftedUrlSet
      ? allSecUrls.filter((u) => !liftedUrlSet.has(u.url))
      : allSecUrls;
    const actionUrls =
      effectiveKind === 'action'
        ? secScopedUrls
        : secScopedUrls.filter((u) => u.isAuthLike);

    const liftedHasCode = liftedRaw ? detectInlineCodePrompt(liftedRaw).matched : false;
    const inlineCodePrompt =
      effectiveKind === 'action' && !liftedHasCode
        ? detectInlineCodePrompt(rawActionText || rawSecText)
        : detectInlineCodePrompt('');

    if (items.length > 0) {
      parsedSections.push({
        kind: effectiveKind,
        title: sec.title,
        allItems: items,
        items: items.slice(0, MAX_ITEMS_PER_SECTION).map(({ title, detail }) => ({ title, detail })),
        totalCount: items.length,
        hiddenCount: Math.max(0, items.length - MAX_ITEMS_PER_SECTION),
        actionUrls,
        inlineCodePrompt,
        rawActionText,
        originalIndex: idx,
      });
    }
  }

  // Select up to MAX_SECTIONS prioritizing done > warn > action > info
  let selectedSections = parsedSections;
  if (parsedSections.length > MAX_SECTIONS) {
    selectedSections = parsedSections
      .slice()
      .sort((a, b) => {
        const pa = SECTION_KIND_PRIORITY[a.kind] ?? 9;
        const pb = SECTION_KIND_PRIORITY[b.kind] ?? 9;
        if (pa !== pb) return pa - pb;
        return a.originalIndex - b.originalIndex;
      })
      .slice(0, MAX_SECTIONS)
      .sort((a, b) => a.originalIndex - b.originalIndex);
  }

  const chips = extractChips(selectedSections, actionCallout);
  const actionCalloutUrls = rawActionCallout ? extractSafeHttpUrls(rawActionCallout) : [];
  const actionCalloutInlineCode = detectInlineCodePrompt(rawActionCallout);

  return {
    conclusion,
    omittedPreambleCount,
    chips,
    sections: selectedSections.map(
      ({
        kind,
        title,
        items,
        totalCount,
        hiddenCount,
        actionUrls,
        inlineCodePrompt,
        rawActionText,
      }) => ({
        kind,
        title,
        items,
        totalCount,
        hiddenCount,
        actionUrls,
        inlineCodePrompt,
        rawActionText,
      })
    ),
    actionCallout,
    actionCalloutUrls,
    actionCalloutInlineCode,
    totalChars,
    lineCount,
  };
}

const EXTERNAL_ACTION_WAIT_RE =
  /授权|点完|点击.*后|确认后|重启后|完成后|登录|扫码|弹窗|弹出|提示后|回复我|告诉我.*继续|好了.*告诉我|就继续/;
const EXTERNAL_PROMPT_HINT_RE = /授权|弹窗|弹出|提示|扫码|登录/;
const PLAN_OPTION_CHOICE_RE =
  /方案\s*[A-C1-3]|选项\s*[A-C1-3]|选哪|还是|哪一种|哪个方案|二选一|三选一/i;

function extractShortPlanOptions(confirmText, rawText = '') {
  const found = [];
  const seen = new Set();

  const collectFrom = (source) => {
    const str = String(source || '');
    if (!str) return;
    const re = /(方案|选项)\s*([A-Ca-c1-3])(?![A-Za-z0-9])/g;
    let m;
    while ((m = re.exec(str)) !== null) {
      const prefix = m[1];
      const token = String(m[2] || '').toUpperCase();
      const label = `${prefix} ${token}`;
      const key = `${prefix}:${token}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push(label);
        if (found.length >= 3) break;
      }
    }
  };

  collectFrom(confirmText);
  if (found.length < 2 && rawText) {
    const tail = normalizeNewlines(rawText).split('\n').slice(-24).join('\n');
    collectFrom(tail);
  }
  return found;
}

export function inferDigestConfirmActions(confirmText, rawText = '') {
  const text = String(confirmText ?? '').trim();
  if (!text) return [];

  // 1. External-action wait (e.g. user needs to authorize / scan / click popup / restart and reply)
  if (EXTERNAL_ACTION_WAIT_RE.test(text)) {
    const troubleshootAction = EXTERNAL_PROMPT_HINT_RE.test(text)
      ? {
          label: '没弹出提示，帮我排查',
          kind: 'send',
          prompt: '没有弹出提示，帮我排查一下原因',
          tone: 'secondary',
        }
      : {
          label: '遇到问题，帮我排查',
          kind: 'send',
          prompt: '操作时遇到问题，帮我排查一下',
          tone: 'secondary',
        };
    return [
      {
        label: '✓ 我已完成，继续执行',
        kind: 'send',
        prompt: '我已完成，请继续执行',
        tone: 'primary',
      },
      troubleshootAction,
      { label: '补充说明', kind: 'fill', prompt: '', tone: 'fill' },
      { label: '暂不继续', kind: 'send', prompt: '先暂停，暂不继续', tone: 'ghost' },
    ];
  }

  // 2. Explicit plan / option choice
  if (PLAN_OPTION_CHOICE_RE.test(text)) {
    const options = extractShortPlanOptions(text, rawText);
    const actions = [
      {
        label: '按你推荐的来',
        kind: 'send',
        prompt: '按你推荐的方案来，直接开始执行',
        tone: 'primary',
      },
    ];
    if (options.length >= 2) {
      for (const opt of options.slice(0, 2)) {
        actions.push({
          label: `选择${opt}`,
          kind: 'send',
          prompt: `我选择${opt}，请按这个方案执行`,
          tone: 'secondary',
        });
      }
    }
    actions.push(
      { label: '补充说明', kind: 'fill', prompt: '', tone: 'fill' },
      { label: '暂不执行', kind: 'send', prompt: '先不执行，我再想想', tone: 'ghost' }
    );
    return actions;
  }

  // 3. Generic confirmation / proceed
  return [
    { label: '✓ 确认继续', kind: 'send', prompt: '确认，请继续执行', tone: 'primary' },
    { label: '按你推荐的来', kind: 'send', prompt: '按你推荐的来', tone: 'secondary' },
    { label: '补充说明', kind: 'fill', prompt: '', tone: 'fill' },
    { label: '暂不继续', kind: 'send', prompt: '先暂停，暂不继续', tone: 'ghost' },
  ];
}

function renderUrlActionBarHtml(actionUrls, { msgId, escFn }) {
  if (!Array.isArray(actionUrls) || actionUrls.length === 0) return '';
  const btns = actionUrls
    .map((u) => {
      const openLabel = u.isAuthLike ? '↗ 打开授权链接' : `↗ 打开 ${u.hostPath}`;
      return `<a class="ac-digest-qbtn is-primary" href="${escFn(u.url)}" target="_blank" rel="noopener noreferrer">${escFn(openLabel)}</a><button type="button" class="ac-digest-qbtn is-secondary" data-digest-action="copy" data-digest-copy="${escFn(u.url)}">复制完整链接</button>`;
    })
    .join('');
  return `<div class="ac-digest-url-bar ac-digest-url-actions" data-digest-msg-id="${escFn(msgId)}">${btns}</div>`;
}

function renderInlineCodeReplyHtml(cp, { msgId, isInactive, confirmActed, escFn }) {
  if (!cp || !cp.matched) return '';
  const disAttr = isInactive ? ' disabled aria-disabled="true"' : '';
  const statusHtml = isInactive
    ? `<span class="ac-digest-action-status">${escFn(confirmActed ? '已提交' : '已响应')}</span>`
    : '';
  return `<div class="ac-digest-inline-reply${isInactive ? ' is-acted' : ''}" data-digest-msg-id="${escFn(msgId)}"><input type="text" class="ac-digest-code-input" data-digest-code-input="1" placeholder="${escFn(cp.placeholder)}" autocomplete="off" spellcheck="false"${disAttr} /><button type="button" class="ac-digest-qbtn is-primary" data-digest-action="submit-code" data-digest-prefix="${escFn(cp.prefix)}" data-digest-msg-id="${escFn(msgId)}"${disAttr}>${escFn(cp.submitLabel)}</button>${statusHtml}</div>`;
}

function renderQuickActionsBarHtml(
  confirmText,
  rawText,
  { msgId, isInactive, confirmActed, isStaleConfirm, escFn }
) {
  const quickActions = inferDigestConfirmActions(confirmText, rawText);
  if (!quickActions.length) return '';
  const statusLabel = confirmActed ? '已操作' : isStaleConfirm ? '已响应' : '';
  const btnsHtml = quickActions
    .map(
      (act) =>
        `<button type="button" class="ac-digest-qbtn is-${escFn(act.tone || 'secondary')}" data-digest-action="${escFn(act.kind)}" data-digest-prompt="${escFn(act.prompt || '')}" data-digest-msg-id="${escFn(msgId)}"${
          isInactive ? ' disabled aria-disabled="true"' : ''
        }>${escFn(act.label)}</button>`
    )
    .join('');
  const statusHtml = statusLabel
    ? `<span class="ac-digest-action-status">${escFn(statusLabel)}</span>`
    : '';
  return `<div class="ac-digest-quick-actions${
    isInactive ? ' is-acted' : ''
  }" data-digest-msg-id="${escFn(msgId)}">${btnsHtml}${statusHtml}</div>`;
}

export function renderStructuredDigestCardHtml(rawText, opts = {}) {
  const escFn = typeof opts.esc === 'function' ? opts.esc : defaultEsc;
  const inline =
    typeof opts.renderInline === 'function'
      ? opts.renderInline
      : (s) => defaultRenderInline(s, escFn);

  const digest = parseStructuredReplyDigest(rawText);
  const msgId = String(opts.msgId ?? '');
  const isRawExpanded = Boolean(opts.isRawExpanded);
  const hasRightDetail = Boolean(opts.hasRightDetail);
  const hasInteractiveGenUi = Boolean(opts.hasInteractiveGenUi);
  const isStaleConfirm = Boolean(opts.isStaleConfirm);
  const confirmActed = Boolean(opts.confirmActed);
  const isInactive = Boolean(confirmActed || isStaleConfirm);
  const toolCount = Number(opts.toolCount || 0);
  const totalChars = digest.totalChars;
  const charLabel = opts.charLabel ? String(opts.charLabel) : `${totalChars} 字`;

  const heroHtml = digest.conclusion
    ? `<div class="ac-digest-hero"><div class="ac-digest-hero-kicker"><span class="ac-digest-hero-badge">重点摘要</span>${
        digest.omittedPreambleCount > 0
          ? '<span class="ac-digest-hero-muted">已过滤过程播报</span>'
          : ''
      }</div><div class="ac-digest-hero-text">${inline(digest.conclusion)}</div></div>`
    : '';

  const chipsHtml = digest.chips.length
    ? `<div class="ac-digest-chips">${digest.chips
        .map((c) => `<span class="ac-digest-chip is-${escFn(c.kind)}">${escFn(c.label)}</span>`)
        .join('')}</div>`
    : '';

  const sectionsHtml = digest.sections.length
    ? `<div class="ac-digest-sections">${digest.sections
        .map((sec) => {
          const listHtml = sec.items
            .map(
              (item) =>
                `<li class="ac-digest-item">${
                  item.title ? `<span class="ac-digest-item-title">${inline(item.title)}</span>` : ''
                }${
                  item.detail
                    ? `<span class="ac-digest-item-detail">${inline(item.detail)}</span>`
                    : ''
                }</li>`
            )
            .join('');
          const moreHtml =
            sec.hiddenCount > 0
              ? `<div class="ac-digest-more-hint">另有 ${sec.hiddenCount} 条细节，展开原文查看</div>`
              : '';
          // Layer 1: Direct Action URL Bar (always rendered when extracted, even if hasInteractiveGenUi)
          const urlActionsHtml = renderUrlActionBarHtml(sec.actionUrls, { msgId, escFn });
          // Layer 2: Inline Code/Token Submit Form (always rendered on action sections when matched)
          const inlineReplyHtml =
            sec.kind === 'action'
              ? renderInlineCodeReplyHtml(sec.inlineCodePrompt, {
                  msgId,
                  isInactive,
                  confirmActed,
                  escFn,
                })
              : '';
          // Layer 3: Fallback Confirm Buttons on action section when no actionCallout & no inlineCodePrompt
          const secPlainText =
            sec.rawActionText ||
            sec.items
              .map((it) => [it.title, it.detail].filter(Boolean).join('：'))
              .join('\n');
          const secFallbackActionsHtml =
            sec.kind === 'action' &&
            !hasInteractiveGenUi &&
            !digest.actionCallout &&
            !sec.inlineCodePrompt?.matched
              ? renderQuickActionsBarHtml(secPlainText, rawText, {
                  msgId,
                  isInactive,
                  confirmActed,
                  isStaleConfirm,
                  escFn,
                })
              : '';
          const secActionsInner = `${urlActionsHtml}${inlineReplyHtml}${secFallbackActionsHtml}`;
          const secActionsHtml = secActionsInner
            ? `<div class="ac-digest-sec-actions">${secActionsInner}</div>`
            : '';
          return `<section class="ac-digest-sec is-${escFn(sec.kind)}"><header class="ac-digest-sec-head"><span class="ac-digest-sec-dot" aria-hidden="true"></span><span class="ac-digest-sec-title">${escFn(sec.title)}</span><span class="ac-digest-sec-count">${sec.totalCount}</span></header><ul class="ac-digest-list">${listHtml}</ul>${moreHtml}${secActionsHtml}</section>`;
        })
        .join('')}</div>`
    : '';

  let actionHtml = '';
  if (digest.actionCallout) {
    const actionHeadHtml = `<div class="ac-digest-action-head"><span class="ac-digest-action-tag">待确认</span><span class="ac-digest-action-text">${inline(digest.actionCallout)}</span></div>`;
    const calloutUrlHtml = renderUrlActionBarHtml(digest.actionCalloutUrls, {
      msgId,
      escFn,
    });
    const calloutInlineReplyHtml = renderInlineCodeReplyHtml(
      digest.actionCalloutInlineCode,
      { msgId, isInactive, confirmActed, escFn }
    );
    const quickActionsHtml =
      !hasInteractiveGenUi && !digest.actionCalloutInlineCode?.matched
        ? renderQuickActionsBarHtml(digest.actionCallout, rawText, {
            msgId,
            isInactive,
            confirmActed,
            isStaleConfirm,
            escFn,
          })
        : '';
    const hasActionControls = Boolean(
      calloutUrlHtml || calloutInlineReplyHtml || quickActionsHtml
    );
    actionHtml = `<div class="ac-digest-action-box${
      hasActionControls ? ' has-quick-actions' : ''
    }">${actionHeadHtml}${calloutUrlHtml}${calloutInlineReplyHtml}${quickActionsHtml}</div>`;
  }

  const inspectBtnHtml = hasRightDetail
    ? `<button type="button" class="ac-digest-btn is-accent" data-ac-digest-inspect="${escFn(msgId)}">${
        toolCount > 0 ? `右侧看详情（${toolCount} 次工具）→` : '右侧看详情 →'
      }</button>`
    : '';

  const chevronDownHtml = '<span class="ac-chevron-icon" aria-hidden="true"></span>';

  const footHtml = `<div class="ac-digest-foot"><button type="button" class="ac-digest-btn" data-toggle-digest-raw="${escFn(msgId)}" aria-expanded="${
    isRawExpanded ? 'true' : 'false'
  }"><span>查看完整原文（${escFn(charLabel)}）</span>${chevronDownHtml}</button>${inspectBtnHtml}</div>`;

  return `<div class="ac-digest-card" data-digest-msg-id="${escFn(msgId)}">${heroHtml}${chipsHtml}${sectionsHtml}${actionHtml}${footHtml}</div>`;
}
