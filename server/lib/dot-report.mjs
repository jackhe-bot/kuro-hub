// Pure Dot-style structured report builder & Markdown fallback formatter.
// Zero internal imports so assistant-notifications, proactive-assistant, and
// agent-schedules can all share it without any circular dependency.

import crypto from 'node:crypto';

const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
const VALID_ITEM_TRIAGE = new Set(['action_required', 'alert', 'notice']);
const ITEM_CRITICAL_RE = /danger|critical|offline|离线|宕机|down|502|504/i;

function shortHash(input) {
  return crypto.createHash('sha1').update(String(input || '')).digest('hex').slice(0, 10);
}

function deriveItemTriageLevel({ explicit = '', source = '', severity = '', count = 1, title = '', summary = '' }) {
  const cleanExplicit = String(explicit || '').trim().toLowerCase();
  if (VALID_ITEM_TRIAGE.has(cleanExplicit)) return cleanExplicit;
  const sev = normalizeSeverity(severity);
  const src = String(source || '').trim().toLowerCase();
  const text = `${String(title || '')} ${String(summary || '')}`;
  if (sev === 'high' || ITEM_CRITICAL_RE.test(text) || Number(count) >= 3) {
    return 'action_required';
  }
  if (sev === 'medium' || src === 'infra') {
    return 'alert';
  }
  return 'notice';
}

function buildItemPrompt({ source = '', target = '', title = '' }) {
  const src = String(source || '').trim().toLowerCase();
  const subject = String(target || title || '这项动态').trim();
  const cleanT = String(title || subject).trim();
  if (src === 'infra') {
    return `帮我排查 ${subject} 的具体原因并确认当前是否恢复`;
  }
  if (src === 'gmail') {
    return `帮我提炼邮件「${cleanT}」的要点并判断是否需要回复`;
  }
  if (src === 'ledger') {
    return `帮我核对「${cleanT}」这笔账单明细是否正常`;
  }
  return `帮我排查「${cleanT}」的具体原因并确认当前状态`;
}

const SOURCE_LABELS = Object.freeze({
  gmail: '重要邮件',
  infra: '基础设施',
  ledger: '记账动态',
  notes: '随手记',
  chat: '对话跟进',
  schedule: '定时巡检',
  briefing: '每日简报',
  dnd: '早安补送',
});

const SEVERITY_RANK = Object.freeze({
  high: 3,
  medium: 2,
  info: 1,
});

const ISO_BRACKET_RE =
  /^\[(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)\]\s*(.*)$/;
const TAG_BRACKET_RE = /^\[([a-z0-9_.-]+(?:\/[a-z0-9_.-]+)?)\]\s*(.*)$/i;
const DND_NOTICE_RE = /[（(]\s*夜间免打扰[^）)]*[）)]/g;
const DOMAIN_RE =
  /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24})\b/i;
const IPV4_RE =
  /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toTimestampMs(input) {
  if (input === null || input === undefined || input === '') return 0;
  if (input instanceof Date) {
    const ms = input.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof input === 'number') {
    return Number.isFinite(input) && input > 0 ? input : 0;
  }
  const parsed = Date.parse(String(input).trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatShanghaiDateTime(input, { withSeconds = false } = {}) {
  const ms = toTimestampMs(input);
  if (!ms) return '';
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  const mm = pad2(d.getUTCMonth() + 1);
  const dd = pad2(d.getUTCDate());
  const hh = pad2(d.getUTCHours());
  const mi = pad2(d.getUTCMinutes());
  if (!withSeconds) {
    return `${mm}-${dd} ${hh}:${mi}`;
  }
  const ss = pad2(d.getUTCSeconds());
  return `${mm}-${dd} ${hh}:${mi}:${ss}`;
}

export function mapDotSourceLabel(source, fallback = '') {
  const explicit = String(fallback || '').trim();
  if (explicit) return explicit;
  const key = String(source || '').trim().toLowerCase();
  return SOURCE_LABELS[key] || '主动感知';
}

export function normalizeSeverity(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'high' || v === 'danger' || v === 'critical' || v === 'error') return 'high';
  if (v === 'medium' || v === 'warn' || v === 'warning') return 'medium';
  return 'info';
}

function truncateText(text, maxLen = 100) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function stripLeadingLogPrefixes(line) {
  let rest = String(line || '').trim();
  let timestampIso = '';
  let timestampMs = 0;
  let tag = '';
  let channel = '';
  let level = '';

  const isoMatch = rest.match(ISO_BRACKET_RE);
  if (isoMatch) {
    const ms = toTimestampMs(isoMatch[1]);
    if (ms > 0) {
      timestampIso = isoMatch[1];
      timestampMs = ms;
      rest = String(isoMatch[2] || '').trim();
    }
  }

  const tagMatch = rest.match(TAG_BRACKET_RE);
  if (tagMatch) {
    tag = String(tagMatch[1] || '').trim();
    const parts = tag.split('/');
    channel = String(parts[0] || '').trim().toLowerCase();
    level = String(parts[1] || '').trim().toLowerCase();
    rest = String(tagMatch[2] || '').trim();
  }

  return {
    hasStructuredPrefix: Boolean(timestampMs || tag),
    timestampIso,
    timestampMs,
    tag,
    channel,
    level,
    rest,
  };
}

export function cleanDotTitle(rawTitle) {
  let text = String(rawTitle || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // Strip leading [ISO] / [channel/level] prefixes if raw log text was passed as title
  const stripped = stripLeadingLogPrefixes(text);
  if (stripped.hasStructuredPrefix && stripped.rest) {
    text = stripped.rest;
  }

  // Deduplicate trailing `· <token>` when <token> already appears earlier in the title
  for (let i = 0; i < 2; i++) {
    const sepMatch = text.match(/^(.*?)\s*[·•]\s*([^·•]+?)\s*$/);
    if (!sepMatch) break;
    const prefix = String(sepMatch[1] || '').trim();
    const suffix = String(sepMatch[2] || '').trim();
    if (prefix && suffix && prefix.toLowerCase().includes(suffix.toLowerCase())) {
      text = prefix;
    } else {
      break;
    }
  }

  // Format trailing HTTP status codes cleanly without touching non-HTTP titles
  text = text.replace(/\s*\(\s*HTTP\s+(\d{3})\s*\)\s*$/i, '（HTTP $1）');
  text = text.replace(/\s+HTTP\s+(\d{3})\s*$/i, '（HTTP $1）');

  return text.replace(/\s+/g, ' ').trim();
}

export function cleanHumanSummary(rawSummary) {
  const raw = String(rawSummary || '').trim();
  if (!raw) return '';
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  const seen = new Set();
  const cleanedLines = [];
  for (const line of lines) {
    const cleaned = cleanDotTitle(line);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleanedLines.push(cleaned);
  }
  return cleanedLines.join('\n');
}

export function parseRawLogLines(rawDetail, fallbackSummary = '', { allowPlainFallback = false } = {}) {
  const detailLines = String(rawDetail || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const summaryLines = String(fallbackSummary || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let sourceLines = [];
  if (detailLines.length > 0) {
    const anyStructured = detailLines.some((l) => stripLeadingLogPrefixes(l).hasStructuredPrefix);
    if (anyStructured || allowPlainFallback) {
      sourceLines = detailLines;
    }
  } else if (summaryLines.length > 0) {
    const anyStructured = summaryLines.some((l) => stripLeadingLogPrefixes(l).hasStructuredPrefix);
    if (anyStructured) {
      sourceLines = summaryLines;
    }
  }

  if (sourceLines.length === 0) {
    return {
      rawLogs: [],
      totalParsedLogLines: 0,
      firstChannel: '',
      latestTimestampIso: '',
      latestTimestampMs: 0,
      earliestTimestampIso: '',
      earliestTimestampMs: 0,
    };
  }

  /** @type {Map<string, any>} */
  const grouped = new Map();
  let totalParsedLogLines = 0;
  let firstChannel = '';
  let latestTimestampMs = 0;
  let latestTimestampIso = '';
  let earliestTimestampMs = 0;
  let earliestTimestampIso = '';

  for (const line of sourceLines) {
    const parsed = stripLeadingLogPrefixes(line);
    const cleanedText = cleanDotTitle(parsed.rest || line);
    if (!cleanedText) continue;

    totalParsedLogLines += 1;
    if (!firstChannel && parsed.channel) {
      firstChannel = parsed.channel;
    }
    if (parsed.timestampMs > 0) {
      if (!latestTimestampMs || parsed.timestampMs > latestTimestampMs) {
        latestTimestampMs = parsed.timestampMs;
        latestTimestampIso = parsed.timestampIso;
      }
      if (!earliestTimestampMs || parsed.timestampMs < earliestTimestampMs) {
        earliestTimestampMs = parsed.timestampMs;
        earliestTimestampIso = parsed.timestampIso;
      }
    }

    const groupKey = `${parsed.tag.toLowerCase()}|${cleanedText.toLowerCase()}`;
    const existing = grouped.get(groupKey);
    if (!existing) {
      grouped.set(groupKey, {
        tag: parsed.tag,
        channel: parsed.channel,
        level: parsed.level,
        text: cleanedText,
        count: 1,
        firstMs: parsed.timestampMs,
        firstAt: parsed.timestampIso,
        lastMs: parsed.timestampMs,
        lastAt: parsed.timestampIso,
      });
    } else {
      existing.count += 1;
      if (parsed.timestampMs > 0) {
        if (!existing.firstMs || parsed.timestampMs < existing.firstMs) {
          existing.firstMs = parsed.timestampMs;
          existing.firstAt = parsed.timestampIso;
        }
        if (!existing.lastMs || parsed.timestampMs > existing.lastMs) {
          existing.lastMs = parsed.timestampMs;
          existing.lastAt = parsed.timestampIso;
        }
      }
    }
  }

  const rawLogs = [];
  for (const entry of grouped.values()) {
    const firstAtLocal = formatShanghaiDateTime(entry.firstAt, { withSeconds: true });
    const lastAtLocal = formatShanghaiDateTime(entry.lastAt, { withSeconds: true });
    const timeRangeLocal =
      firstAtLocal && lastAtLocal && firstAtLocal !== lastAtLocal
        ? `${firstAtLocal} ~ ${lastAtLocal}`
        : lastAtLocal || firstAtLocal || '';
    rawLogs.push({
      tag: entry.tag,
      channel: entry.channel,
      level: entry.level,
      text: entry.text,
      count: entry.count,
      firstAt: entry.firstAt,
      firstAtLocal,
      lastAt: entry.lastAt,
      lastAtLocal,
      timeRangeLocal,
    });
  }

  return {
    rawLogs,
    totalParsedLogLines,
    firstChannel,
    latestTimestampIso,
    latestTimestampMs,
    earliestTimestampIso,
    earliestTimestampMs,
  };
}

function extractTarget({ source, title, summary, rawLogs }) {
  const candidates = [
    String(title || ''),
    String(summary || ''),
    ...(Array.isArray(rawLogs) ? rawLogs.map((l) => String(l.text || '')) : []),
  ].filter(Boolean);

  const src = String(source || '').trim().toLowerCase();

  if (src === 'gmail') {
    for (const text of candidates) {
      const angle = text.match(/^(.+?)\s*<([^<>@\s]+@[^<>@\s]+)>/);
      if (angle) {
        const display = angle[1].replace(/^["'“‘]+|["'”’]+$/g, '').trim();
        return display || angle[2].trim();
      }
      const email = text.match(/\b([^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,24})\b/i);
      if (email) return email[1].trim();
      const senderPrefix = text.match(/^([^:：]{2,28})\s*[:：]\s*.+/);
      if (senderPrefix) return senderPrefix[1].trim();
    }
  }

  for (const text of candidates) {
    const dom = text.match(DOMAIN_RE);
    if (dom) return dom[1].toLowerCase();
    const ip = text.match(IPV4_RE);
    if (ip) return ip[1];
  }

  if (src === 'ledger') {
    for (const text of candidates) {
      const m = text.match(/[·•]\s*([^\s¥￥\d·•]{2,24})/);
      if (m) return m[1].trim();
    }
  }

  return '';
}

function extractInfraDetailTag(text) {
  const s = String(text || '');
  const httpMatch =
    s.match(/(?:HTTP|状态码)\s*[:：]?\s*([45]\d{2})\b/i) ||
    s.match(/\b(50[0-4]|52\d|40[1348]|429)\b/);
  if (httpMatch) {
    return /反代|proxy|gateway|上游/i.test(s) ? `反代 HTTP ${httpMatch[1]}` : `HTTP ${httpMatch[1]}`;
  }
  if (/waf|攻击|sql\s*注入|拦截|block/i.test(s)) return 'WAF 高危拦截';
  if (/offline|离线|unreachable|down|失联|不可达/i.test(s)) return '节点离线';
  if (/timeout|timed?\s*out|超时/i.test(s)) return '响应超时';
  if (/disk|磁盘|smart|storage|容量|空间/i.test(s)) return '磁盘健康告警';
  if (/cert|ssl|tls|证书/i.test(s)) return '证书异常';
  if (/oom|memory|内存|cpu|负载/i.test(s)) return '资源负载异常';
  return '运行异常';
}

function cleanReasonText(rawReason) {
  const raw = String(rawReason || '').trim();
  const dndDeferred = /夜间免打扰/.test(raw);
  const cleaned = raw
    .replace(DND_NOTICE_RE, '')
    .replace(/[；;，,\s]+$/g, '')
    .replace(/^[；;，,\s]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { cleanReason: cleaned, dndDeferred };
}

function buildNormalizedItems(rawItems = [], rawSections = []) {
  const inputList = [];

  if (Array.isArray(rawItems) && rawItems.length > 0) {
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      inputList.push(item);
    }
  } else if (Array.isArray(rawSections) && rawSections.length > 0) {
    for (const sec of rawSections) {
      if (!sec || typeof sec !== 'object') continue;
      const secTitle = String(sec.title || '').trim();
      const secKey = String(sec.key || '').trim();
      if (sec.degraded && sec.warning) {
        inputList.push({
          source: secKey || 'briefing',
          sourceLabel: secTitle || mapDotSourceLabel(secKey),
          title: sec.warning,
          summary: sec.warning,
          severity: 'medium',
          degraded: true,
        });
      }
      const secItems = Array.isArray(sec.items) ? sec.items : [];
      for (const it of secItems) {
        if (!it || typeof it !== 'object') continue;
        inputList.push({
          source: secKey || 'briefing',
          sourceLabel: secTitle || mapDotSourceLabel(secKey),
          title: it.label || it.title || '',
          summary: it.detail || it.summary || '',
          severity: it.severity || 'info',
          occurredAt: it.occurredAt || it.createdAt || '',
          itemKey: it.itemKey || '',
          triageLevel: it.triageLevel || '',
          prompt: it.prompt || '',
          notificationKey: it.notificationKey || '',
        });
      }
    }
  }

  if (inputList.length === 0) return [];

  /** @type {Map<string, any>} */
  const grouped = new Map();
  for (const item of inputList) {
    const src = String(item.source || 'chat').trim().toLowerCase();
    const srcLabel = mapDotSourceLabel(src, item.sourceLabel);
    const rawPrimary = String(item.title || item.summary || '').trim();
    const parsedPrimary = stripLeadingLogPrefixes(rawPrimary);
    const cleanTitle = cleanDotTitle(parsedPrimary.rest || rawPrimary) || srcLabel;
    const rawSum = String(item.summary || '').trim();
    let cleanSum = rawSum ? cleanHumanSummary(rawSum) : '';
    if (cleanSum) {
      const sumSep = cleanSum.match(/^(.*?)\s*[·•]\s*([^·•]+?)\s*$/);
      if (sumSep && sumSep[1] && sumSep[2] && cleanTitle.toLowerCase().includes(sumSep[2].trim().toLowerCase())) {
        cleanSum = sumSep[1].trim();
      }
    }
    const { cleanReason } = cleanReasonText(item.reason || '');
    const sev = normalizeSeverity(item.severity);
    const itemMs = toTimestampMs(item.occurredAt || item.createdAt || parsedPrimary.timestampIso);
    const itemIso = itemMs ? new Date(itemMs).toISOString() : String(item.occurredAt || item.createdAt || '');
    const itemTarget = extractTarget({
      source: src,
      title: cleanTitle,
      summary: cleanSum,
      rawLogs: [],
    });
    const itemCount = Math.max(1, Number.parseInt(String(item.count ?? 1), 10) || 1);

    const groupKey = `${src}|${cleanTitle.toLowerCase()}`;
    const existing = grouped.get(groupKey);
    const explicitItemKey = String(item.itemKey || '').trim();
    const explicitTriage = String(item.triageLevel || '').trim().toLowerCase();
    const explicitPrompt = String(item.prompt || '').trim();
    const explicitNotifKey = String(item.notificationKey || '').trim();

    if (!existing) {
      grouped.set(groupKey, {
        itemKey: explicitItemKey,
        triageLevel: VALID_ITEM_TRIAGE.has(explicitTriage) ? explicitTriage : '',
        prompt: explicitPrompt,
        notificationKey: explicitNotifKey,
        source: src,
        sourceLabel: srcLabel,
        channel: String(item.channel || parsedPrimary.channel || '').trim().toLowerCase(),
        severity: sev,
        title: cleanTitle,
        summary: cleanSum && cleanSum.toLowerCase() !== cleanTitle.toLowerCase() ? cleanSum : '',
        target: itemTarget,
        count: itemCount,
        firstMs: itemMs,
        firstAt: itemIso,
        lastMs: itemMs,
        lastAt: itemIso,
        reason: cleanReason,
      });
    } else {
      existing.count += itemCount;
      if ((SEVERITY_RANK[sev] || 0) > (SEVERITY_RANK[existing.severity] || 0)) {
        existing.severity = sev;
      }
      if (!existing.itemKey && explicitItemKey) existing.itemKey = explicitItemKey;
      if (!existing.triageLevel && VALID_ITEM_TRIAGE.has(explicitTriage)) existing.triageLevel = explicitTriage;
      if (!existing.prompt && explicitPrompt) existing.prompt = explicitPrompt;
      if (!existing.notificationKey && explicitNotifKey) existing.notificationKey = explicitNotifKey;
      if (!existing.channel && parsedPrimary.channel) {
        existing.channel = parsedPrimary.channel;
      }
      if (!existing.target && itemTarget) {
        existing.target = itemTarget;
      }
      if (itemMs > 0) {
        if (!existing.firstMs || itemMs < existing.firstMs) {
          existing.firstMs = itemMs;
          existing.firstAt = itemIso;
        }
        if (!existing.lastMs || itemMs > existing.lastMs) {
          existing.lastMs = itemMs;
          existing.lastAt = itemIso;
        }
      }
    }
  }

  return [...grouped.values()].map((g) => {
    const firstAtLocal = formatShanghaiDateTime(g.firstAt, { withSeconds: false });
    const lastAtLocal = formatShanghaiDateTime(g.lastAt, { withSeconds: false });
    const timeRangeLocal =
      firstAtLocal && lastAtLocal && firstAtLocal !== lastAtLocal
        ? `${firstAtLocal} ~ ${lastAtLocal}`
        : lastAtLocal || firstAtLocal || '';
    const itemKey = g.itemKey || `item-${shortHash(`${g.source}|${g.title.toLowerCase()}`)}`;
    const triageLevel = deriveItemTriageLevel({
      explicit: g.triageLevel,
      source: g.source,
      severity: g.severity,
      count: g.count,
      title: g.title,
      summary: g.summary,
    });
    const prompt = g.prompt || buildItemPrompt({ source: g.source, target: g.target, title: g.title });
    const normalized = {
      itemKey,
      triageLevel,
      prompt,
      source: g.source,
      sourceLabel: g.sourceLabel,
      channel: g.channel,
      severity: g.severity,
      title: g.title,
      summary: g.summary,
      target: g.target,
      count: g.count,
      occurredAt: g.lastAt,
      occurredAtLocal: lastAtLocal,
      timeRangeLocal,
      reason: g.reason,
    };
    if (g.notificationKey) {
      normalized.notificationKey = g.notificationKey;
    }
    return normalized;
  });
}

function buildSuggestedActions({ kind, source, target, cleanTitle }) {
  const subject = target || cleanTitle || '这件事';
  if (kind === 'dnd_wakeup_flush') {
    return [
      {
        label: '按优先级排处理顺序',
        prompt: '请把今天早安补送的这几条夜间动态按紧急程度排个处理顺序，告诉我先处理哪条。',
      },
      {
        label: '展开最紧急的一项',
        prompt: '请先展开说明这批早安补送里最紧急的一项，给出排查或处理建议。',
      },
    ];
  }
  if (kind === 'schedule_report') {
    return [
      {
        label: '总结本次巡检重点',
        prompt: `请结合定时巡检「${cleanTitle}」的执行情况，帮我总结重点结果和异常项。`,
      },
      {
        label: '调整巡检频率或目标',
        prompt: `帮我优化定时巡检「${cleanTitle}」的巡检目标或触发频率。`,
      },
    ];
  }
  if (kind === 'daily_briefing') {
    return [
      {
        label: '按优先级排今日处理顺序',
        prompt: `请结合「${cleanTitle}」的内容，帮我按紧急程度排一下优先处理顺序。`,
      },
      {
        label: '展开最紧急的一项',
        prompt: `请把「${cleanTitle}」里最需要立刻处理的那一项展开讲清楚并给建议。`,
      },
    ];
  }
  if (source === 'infra') {
    return [
      {
        label: '排查异常根因',
        prompt: `帮我排查 ${subject} 这次异常的可能根因，需要重点检查哪些服务或日志？`,
      },
      {
        label: '检查当前是否恢复',
        prompt: `帮我确认 ${subject} 当前是否已经恢复正常，如何快速验证？`,
      },
      {
        label: '给出防复发建议',
        prompt: `针对 ${subject} 的这次异常，给出可落地的加固和防复发建议。`,
      },
    ];
  }
  if (source === 'gmail') {
    return [
      {
        label: '提炼邮件要点',
        prompt: `帮我提炼邮件「${cleanTitle}」的核心要点和需要我跟进的事项。`,
      },
      {
        label: '帮我起草回复',
        prompt: `请结合邮件「${cleanTitle}」的背景，帮我起草一封简洁得体的回复。`,
      },
    ];
  }
  if (source === 'ledger') {
    return [
      {
        label: '核对这笔账单',
        prompt: `帮我核对「${cleanTitle}」这笔账单的明细，确认是否有重复扣费或异常。`,
      },
      {
        label: '看本月同类开销',
        prompt: `帮我看看本月和「${cleanTitle}」同类的开销趋势，是否超出平时预算？`,
      },
    ];
  }
  return [
    {
      label: '帮我排查原因',
      prompt: `帮我进一步分析「${cleanTitle}」的背景和可能原因。`,
    },
    {
      label: '给出处理建议',
      prompt: `针对「${cleanTitle}」，请给我清晰的处理步骤和建议。`,
    },
  ];
}

function buildHeadline({
  kind,
  source,
  cleanTitle,
  target,
  occurredAtLocal,
  effectiveCount,
  dndDeferred,
  cleanReason,
  cleanSummary,
  items,
  explicitHeadline,
}) {
  if (explicitHeadline) return explicitHeadline;

  const timePrefix = occurredAtLocal ? `${occurredAtLocal} ` : '';

  if (kind === 'dnd_wakeup_flush') {
    const totalCount = items.reduce((acc, it) => acc + (it.count || 1), 0) || effectiveCount;
    const groupedSuffix =
      items.length > 0 && items.length < totalCount ? `（已归并为 ${items.length} 项）` : '';
    return `早安，夜间免打扰期间为你暂存了 ${totalCount} 条重要动态${groupedSuffix}，现已整理汇总送达。`;
  }

  if (kind === 'daily_briefing') {
    if (cleanSummary) return cleanSummary;
    const totalCount = items.length;
    return totalCount > 0
      ? `已为你整理好「${cleanTitle}」，共汇总 ${totalCount} 条重点动态。`
      : `「${cleanTitle}」一切平稳，暂无需要你操心的新事项。`;
  }

  if (kind === 'schedule_report') {
    const strippedSummary = String(cleanSummary || '')
      .replace(/^【定时巡检回执[^】]*】\s*/, '')
      .trim();
    if (/已派发至\s*DSH/i.test(strippedSummary)) {
      return `${timePrefix}定时巡检「${cleanTitle}」已按计划触发，任务已派发至后台执行。`;
    }
    if (/已在本地调度引擎按计划触发/.test(strippedSummary)) {
      return `${timePrefix}定时巡检「${cleanTitle}」已按计划触发，巡检目标已为你整理在下方。`;
    }
    if (strippedSummary) {
      return `${timePrefix}定时巡检「${cleanTitle}」已执行：${truncateText(strippedSummary, 96)}`;
    }
    return `${timePrefix}定时巡检「${cleanTitle}」已按计划自动执行。`;
  }

  if (kind === 'proposal') {
    return `为你准备了一项待确认提案「${cleanTitle}」，${cleanReason ? `${cleanReason}，` : ''}请确认是否执行。`;
  }

  if (kind === 'open_loop' || kind === 'open_loop_due') {
    return `${timePrefix}待跟进事项「${cleanTitle}」${cleanReason ? `（${cleanReason}）` : '已到提醒时间'}，建议抽空确认进展。`;
  }

  if (source === 'infra') {
    const detailTag = extractInfraDetailTag(`${cleanTitle} ${cleanSummary}`);
    const countPhrase = effectiveCount > 1 ? `累计触发 ${effectiveCount} 次` : '已触发告警';
    const tail = dndDeferred
      ? '；当时处于夜间免打扰时段，已于解除后为你补送。'
      : '，建议确认当前状态。';
    return `${timePrefix}监测到 ${target || cleanTitle} 出现异常（${detailTag}），${countPhrase}${tail}`;
  }

  if (source === 'gmail') {
    const hasTargetInTitle =
      target && cleanTitle.toLowerCase().includes(target.toLowerCase());
    const fromPhrase = target && !hasTargetInTitle ? `来自 ${target} 的` : '重要';
    const countPhrase = effectiveCount > 1 ? `（共 ${effectiveCount} 封相关邮件）` : '';
    const tail = dndDeferred ? '，夜间已先暂存，现为你补送。' : '，建议抽空查看要点。';
    return `${timePrefix}收到${fromPhrase}邮件「${cleanTitle}」${countPhrase}${tail}`;
  }

  if (source === 'ledger') {
    const countPhrase = effectiveCount > 1 ? `（共 ${effectiveCount} 笔）` : '';
    const tail = dndDeferred ? '，夜间已暂存，现为你补送。' : '，建议核对这笔明细。';
    return `${timePrefix}记账有新的重要变动：${cleanTitle}${countPhrase}${tail}`;
  }

  if (source === 'notes') {
    const tail = dndDeferred ? '，夜间已暂存，现为你补送。' : '，已为你整理好上下文。';
    return `${timePrefix}随手记中有与你关注事项相关的内容「${cleanTitle}」${tail}`;
  }

  const countPhrase = effectiveCount > 1 ? `（累计 ${effectiveCount} 次）` : '';
  const tail = dndDeferred ? '，夜间已为你暂存，现已补送。' : '，已为你整理好背景信息。';
  return `${timePrefix}关于「${cleanTitle}」有新的重要动态${countPhrase}${tail}`;
}

function buildFacts({
  kind,
  source,
  sourceLabel,
  channel,
  target,
  occurredAtLocal,
  effectiveCount,
  cleanReason,
  cleanTitle,
  rawDetail,
  items,
  rawLogs,
}) {
  const candidates = [];
  const pushFact = (label, value) => {
    const v = String(value || '').trim();
    if (!label || !v) return;
    if (candidates.some((f) => f.label === label)) return;
    candidates.push({ label, value: v });
  };

  if (kind === 'dnd_wakeup_flush') {
    const totalRaw = items.reduce((acc, it) => acc + (it.count || 1), 0) || effectiveCount;
    pushFact('暂存动态', `共 ${totalRaw} 条${items.length && items.length < totalRaw ? `（归并为 ${items.length} 项）` : ''}`);
    if (occurredAtLocal) pushFact('补送时间', occurredAtLocal);
    const uniqSources = [...new Set(items.map((it) => it.sourceLabel).filter(Boolean))];
    if (uniqSources.length > 0) pushFact('涉及来源', uniqSources.join('、'));
    pushFact('送达策略', '夜间免打扰解除后汇总补送');
    return candidates.slice(0, 4);
  }

  if (kind === 'schedule_report') {
    pushFact('计划名称', cleanTitle);
    if (occurredAtLocal) pushFact('执行时间', occurredAtLocal);
    pushFact('触发方式', cleanReason || '按计划自动执行');
    const goalClean = truncateText(rawDetail, 72);
    if (goalClean && goalClean !== cleanTitle) {
      pushFact('巡检目标', goalClean);
    } else {
      pushFact('来源模块', sourceLabel || '定时巡检');
    }
    return candidates.slice(0, 4);
  }

  if (kind === 'daily_briefing') {
    pushFact('简报类型', sourceLabel || '每日简报');
    if (occurredAtLocal) pushFact('生成时间', occurredAtLocal);
    pushFact('核心条目', items.length > 0 ? `共 ${items.length} 项` : '暂无异常或待办');
    if (cleanReason) pushFact('状态说明', cleanReason);
    return candidates.slice(0, 4);
  }

  if (target) {
    const targetLabel = source === 'infra' ? '影响对象' : source === 'gmail' ? '发件来源' : '关联对象';
    pushFact(targetLabel, target);
  }

  if (occurredAtLocal) {
    pushFact('发生时间', occurredAtLocal);
  }

  if (effectiveCount > 1) {
    pushFact('触发频次', `共 ${effectiveCount} 次`);
  } else if (rawLogs.length > 0 && !target) {
    pushFact('记录条数', `共 ${effectiveCount} 条`);
  }

  const monitorSource = channel ? `${sourceLabel} · ${channel}` : sourceLabel;
  pushFact(source === 'infra' ? '监控来源' : '信息来源', monitorSource);

  if (cleanReason) {
    pushFact('触发原因', truncateText(cleanReason, 72));
  }

  return candidates.slice(0, 4);
}

function buildClosingNote(kind) {
  if (kind === 'dnd_wakeup_flush') {
    return '夜间动态都已按重点整理好，杰可以直接告诉我先处理哪一项。';
  }
  if (kind === 'schedule_report') {
    return '本次定时巡检记录已归档，杰可以直接追问细节或让我调整计划。';
  }
  if (kind === 'daily_briefing') {
    return '需要展开其中任何一条动态，直接告诉我即可。';
  }
  return '背景已经整理好了，杰可以直接接着追问、让我排查原因或安排处理。';
}

export function buildDotReportPayload({
  kind = 'notification',
  title = '',
  source = 'chat',
  sourceLabel = '',
  severity = 'medium',
  reason = '',
  summary = '',
  rawDetail = '',
  occurrenceCount = 1,
  occurredAt = '',
  items = [],
  sections = [],
  headline: explicitHeadline = '',
} = {}) {
  const cleanKind = String(kind || 'notification').trim() || 'notification';
  const cleanSource = String(source || 'chat').trim().toLowerCase() || 'chat';
  const resolvedSourceLabel = mapDotSourceLabel(cleanSource, sourceLabel);
  const resolvedSeverity = normalizeSeverity(severity);

  const allowPlainLogFallback =
    cleanKind !== 'schedule_report' &&
    cleanKind !== 'daily_briefing' &&
    cleanKind !== 'dnd_wakeup_flush' &&
    cleanSource === 'infra';

  const parsedLogs = parseRawLogLines(rawDetail, summary, {
    allowPlainFallback: allowPlainLogFallback,
  });

  const normalizedItems = buildNormalizedItems(items, sections);

  // Extract channel from parsed logs, summary, or title
  const summaryPrefix = stripLeadingLogPrefixes(summary);
  const titlePrefix = stripLeadingLogPrefixes(title);
  const channel =
    parsedLogs.firstChannel ||
    summaryPrefix.channel ||
    titlePrefix.channel ||
    normalizedItems.find((i) => i.channel)?.channel ||
    '';

  const cleanTitle =
    cleanDotTitle(title) ||
    cleanDotTitle(summary) ||
    (parsedLogs.rawLogs[0]?.text || '') ||
    resolvedSourceLabel;

  const cleanSummary = cleanHumanSummary(summary);
  const { cleanReason, dndDeferred: reasonDnd } = cleanReasonText(reason);
  const dndDeferred = reasonDnd || cleanKind === 'dnd_wakeup_flush';

  const explicitMs = toTimestampMs(occurredAt);
  const itemsLatestMs = normalizedItems.reduce((acc, it) => Math.max(acc, toTimestampMs(it.occurredAt)), 0);
  const effectiveMs = explicitMs || parsedLogs.latestTimestampMs || itemsLatestMs || 0;
  const effectiveOccurredAt = explicitMs
    ? String(occurredAt)
    : parsedLogs.latestTimestampIso || (effectiveMs ? new Date(effectiveMs).toISOString() : '');
  const occurredAtLocal = formatShanghaiDateTime(effectiveMs, { withSeconds: false });

  const itemsTotalCount = normalizedItems.reduce((acc, it) => acc + (it.count || 1), 0);
  const baseCount = Math.max(1, Number.parseInt(String(occurrenceCount ?? 1), 10) || 1);
  const effectiveCount = Math.max(baseCount, parsedLogs.totalParsedLogLines, itemsTotalCount);

  const target = extractTarget({
    source: cleanSource,
    title: cleanTitle,
    summary: cleanSummary,
    rawLogs: parsedLogs.rawLogs,
  });

  const headline = buildHeadline({
    kind: cleanKind,
    source: cleanSource,
    cleanTitle,
    target,
    occurredAtLocal,
    effectiveCount,
    dndDeferred,
    cleanReason,
    cleanSummary,
    items: normalizedItems,
    explicitHeadline: String(explicitHeadline || '').trim(),
  });

  const facts = buildFacts({
    kind: cleanKind,
    source: cleanSource,
    sourceLabel: resolvedSourceLabel,
    channel,
    target,
    occurredAtLocal,
    effectiveCount,
    cleanReason,
    cleanTitle,
    rawDetail,
    items: normalizedItems,
    rawLogs: parsedLogs.rawLogs,
  });

  const suggestedActions = buildSuggestedActions({
    kind: cleanKind,
    source: cleanSource,
    target,
    cleanTitle,
  });

  const closingNote = buildClosingNote(cleanKind);

  return {
    kind: cleanKind,
    severity: resolvedSeverity,
    source: cleanSource,
    sourceLabel: resolvedSourceLabel,
    channel,
    title: cleanTitle,
    headline,
    target,
    occurredAt: effectiveOccurredAt,
    occurredAtLocal,
    occurrenceCount: effectiveCount,
    dndDeferred,
    reason: cleanReason,
    facts,
    items: normalizedItems,
    rawLogs: parsedLogs.rawLogs,
    closingNote,
    suggestedActions,
  };
}

export function formatDotReportMarkdown(dotReport) {
  if (!dotReport || typeof dotReport !== 'object') return '';

  const lines = [];

  if (dotReport.kind === 'dnd_wakeup_flush') {
    const heading = dotReport.title.includes('早安补送')
      ? `### ${dotReport.title}`
      : `### 早安补送 · ${dotReport.title || '夜间动态汇总'}`;
    lines.push(heading);
    if (dotReport.headline) {
      lines.push('', dotReport.headline);
    }
    if (Array.isArray(dotReport.items) && dotReport.items.length > 0) {
      lines.push('');
      dotReport.items.forEach((item, idx) => {
        const timePart = item.timeRangeLocal || item.occurredAtLocal;
        const metaBits = [];
        if (timePart) metaBits.push(timePart);
        if (item.count > 1) metaBits.push(`触发 ${item.count} 次`);
        const metaSuffix = metaBits.length > 0 ? `（${metaBits.join(' · ')}）` : '';
        const summarySuffix =
          item.summary && item.summary !== item.title ? ` — ${item.summary}` : '';
        lines.push(`${idx + 1}. **[${item.sourceLabel}] ${item.title}**${metaSuffix}${summarySuffix}`);
      });
    }
    if (dotReport.closingNote) {
      lines.push('', dotReport.closingNote);
    }
    return lines.join('\n').trim();
  }

  lines.push(`### ${dotReport.title || dotReport.sourceLabel || '重要动态'}`);

  if (dotReport.headline) {
    lines.push('', dotReport.headline);
  }

  if (Array.isArray(dotReport.facts) && dotReport.facts.length > 0) {
    lines.push('');
    for (const f of dotReport.facts) {
      if (!f?.label || !f?.value) continue;
      lines.push(`- **${f.label}**：${f.value}`);
    }
  }

  if (Array.isArray(dotReport.items) && dotReport.items.length > 0) {
    lines.push('', '**重点条目**');
    dotReport.items.forEach((item, idx) => {
      const timePart = item.timeRangeLocal || item.occurredAtLocal;
      const metaBits = [];
      if (timePart) metaBits.push(timePart);
      if (item.count > 1) metaBits.push(`${item.count} 次`);
      const metaSuffix = metaBits.length > 0 ? `（${metaBits.join(' · ')}）` : '';
      const summarySuffix =
        item.summary && item.summary !== item.title ? ` — ${item.summary}` : '';
      lines.push(`${idx + 1}. **[${item.sourceLabel}] ${item.title}**${metaSuffix}${summarySuffix}`);
    });
  } else if (Array.isArray(dotReport.rawLogs) && dotReport.rawLogs.length > 0) {
    lines.push('', '**事件记录**');
    for (const log of dotReport.rawLogs) {
      const parts = [];
      if (log.timeRangeLocal || log.lastAtLocal) {
        parts.push(`\`${log.timeRangeLocal || log.lastAtLocal}\``);
      }
      if (log.tag) {
        parts.push(`[${log.tag}]`);
      }
      parts.push(log.text);
      if (log.count > 1) {
        parts.push(`（重复 ${log.count} 次）`);
      }
      lines.push(`- ${parts.join(' ')}`);
    }
  }

  if (dotReport.closingNote) {
    lines.push('', dotReport.closingNote);
  }

  return lines.join('\n').trim();
}
