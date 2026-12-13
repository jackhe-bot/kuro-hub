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
const DND_NOTICE_RE = /[（(]\s*(?:夜间)?免打扰[^）)]*[）)]/g;
const DOMAIN_RE =
  /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24})\b/i;
const IPV4_RE =
  /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/;

const KNOWN_SENDER_BRANDS = Object.freeze({
  'accounts.google.com': 'Google',
  'google.com': 'Google',
  'github.com': 'GitHub',
  'gitlab.com': 'GitLab',
  'cloudflare.com': 'Cloudflare',
  'aliyun.com': '阿里云',
  'alibabacloud.com': '阿里云',
  'tencent.com': '腾讯云',
  'qcloud.com': '腾讯云',
  'stripe.com': 'Stripe',
  'apple.com': 'Apple',
  'openai.com': 'OpenAI',
  'anthropic.com': 'Anthropic',
  'vercel.com': 'Vercel',
  'digitalocean.com': 'DigitalOcean',
  'hetzner.com': 'Hetzner',
  'namecheap.com': 'Namecheap',
  'paypal.com': 'PayPal',
  'aws.amazon.com': 'AWS',
  'amazon.com': 'Amazon',
  'microsoft.com': 'Microsoft',
  'freecodecamp.org': 'freeCodeCamp',
});

const AUTOMATED_SENDER_RE =
  /(?:^|[-_\s.])(?:bot|no-?reply|donotreply|notifications?|mailer|alert|daemon|bounce|automated)(?:$|[-_\s.@])/i;

function resolveBrandByDomain(domain) {
  const d = String(domain || '').trim().toLowerCase();
  if (!d) return '';
  if (KNOWN_SENDER_BRANDS[d]) return KNOWN_SENDER_BRANDS[d];
  const parts = d.split('.');
  if (parts.length > 2) {
    const parent = parts.slice(-2).join('.');
    if (KNOWN_SENDER_BRANDS[parent]) return KNOWN_SENDER_BRANDS[parent];
  }
  return '';
}

export function parseSenderInfo(rawFrom = '') {
  const raw = String(rawFrom || '').replace(/\s+/g, ' ').trim();
  if (!raw) {
    return {
      raw: '',
      displayName: '',
      email: '',
      domain: '',
      readableName: '',
      isAutomated: false,
    };
  }

  let displayName = '';
  let email = '';
  let domain = '';

  const angleMatch = raw.match(/^(.*?)\s*<([^<>@\s]+@([^<>@\s]+))>\s*$/);
  if (angleMatch) {
    displayName = angleMatch[1].trim().replace(/^["'“‘]+|["'”’]+$/g, '').trim();
    email = angleMatch[2].trim().toLowerCase();
    domain = angleMatch[3].trim().toLowerCase();
  } else {
    const emailMatch = raw.match(/\b([^\s@<>",;]+@([^\s@<>",;]+\.[a-z]{2,24}))\b/i);
    if (emailMatch) {
      email = emailMatch[1].trim().toLowerCase();
      domain = emailMatch[2].trim().toLowerCase();
      const before = raw.slice(0, emailMatch.index).replace(/^["'“‘\s]+|["'”’\s:：]+$/g, '').trim();
      if (before) displayName = before;
    } else {
      displayName = raw.replace(/^["'“‘]+|["'”’]+$/g, '').trim();
    }
  }

  const brand = resolveBrandByDomain(domain);
  const isAutomated =
    AUTOMATED_SENDER_RE.test(displayName) || AUTOMATED_SENDER_RE.test(email);

  let readableName = '';
  if (brand) {
    readableName = brand;
  } else if (displayName && !AUTOMATED_SENDER_RE.test(displayName)) {
    readableName = displayName;
  } else if (domain) {
    readableName = domain;
  } else {
    readableName = displayName;
  }

  return {
    raw,
    displayName,
    email,
    domain,
    readableName,
    isAutomated,
  };
}

function isBareSenderOnlyText(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (/^[^<>\r\n]{1,64}\s*<[^<>@\s]+@[^<>@\s]+>$/.test(s)) return true;
  if (/^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,24}$/i.test(s)) return true;
  return false;
}

export function formatEmailNarrative({
  from = '',
  sender = '',
  subject = '',
  snippet = '',
  body = '',
  rawSummary = '',
  date = '',
} = {}) {
  let rawFrom = String(from || sender || '').trim();
  let rawSubject = String(subject || '').trim();
  let rawSnippet = String(snippet || body || '').replace(/\s+/g, ' ').trim();

  // Fallback extraction when only a legacy rawSummary string is provided
  const fallbackRaw = String(rawSummary || '').trim();
  if (!rawSubject && fallbackRaw) {
    const [headRaw, ...restParts] = fallbackRaw.split(/\s+[—–]\s+/);
    const head = String(headRaw || fallbackRaw).trim();
    if (!rawSnippet && restParts.length > 0) {
      rawSnippet = restParts.join(' — ').trim();
    }

    const angleColon = head.match(/^(.+?<[^<>@\s]+@[^<>@\s]+>)\s*[:：]\s*(.+)$/);
    const emailColon = !angleColon ? head.match(/^([^\s@:：]+@[^\s@:：]+)\s*[:：]\s*(.+)$/) : null;
    const simpleColon =
      !angleColon && !emailColon ? head.match(/^([^:：]{1,36})\s*[:：]\s*(.+)$/) : null;

    if (angleColon) {
      if (!rawFrom) rawFrom = angleColon[1].trim();
      rawSubject = angleColon[2].trim();
    } else if (emailColon) {
      if (!rawFrom) rawFrom = emailColon[1].trim();
      rawSubject = emailColon[2].trim();
    } else if (simpleColon && !/^\[[^\]]+\]/.test(head)) {
      if (!rawFrom) rawFrom = simpleColon[1].trim();
      rawSubject = simpleColon[2].trim();
    } else if (isBareSenderOnlyText(head)) {
      if (!rawFrom) rawFrom = head;
      rawSubject = '';
    } else {
      rawSubject = head;
    }
  }

  const senderInfo = parseSenderInfo(rawFrom);
  // Also guard against subject accidentally being a bare sender address
  if (rawSubject && isBareSenderOnlyText(rawSubject)) {
    if (!senderInfo.raw) {
      const recovered = parseSenderInfo(rawSubject);
      Object.assign(senderInfo, recovered);
    }
    rawSubject = '';
  }

  const cleanSubject = String(rawSubject || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:re|fwd|fw|回复|转发)\s*[:：]\s*)+/i, '')
    .trim();
  const cleanSnippet = rawSnippet
    .replace(/\bhttps?:\/\/\S{40,}/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);

  const combined = `${senderInfo.raw} ${cleanSubject} ${cleanSnippet}`;
  const lower = combined.toLowerCase();
  const senderReadable = senderInfo.readableName || senderInfo.domain || '邮件发件人';

  // 1. GitHub Actions / CI build failure
  const ghRunFailedMatch = cleanSubject.match(
    /^(?:\[([^\]]+)\]\s*)?(?:run|workflow|build|ci|deployment)\s+failed\s*[:：]?\s*(.+)?$/i
  );
  if (
    ghRunFailedMatch ||
    ((senderInfo.domain.includes('github.com') || /github\s*actions/i.test(combined)) &&
      /(?:run failed|workflow failed|build failed|ci failed|构建失败|流水线失败)/i.test(lower))
  ) {
    const repo = ghRunFailedMatch?.[1]?.trim() || '';
    const detailPart = (ghRunFailedMatch?.[2] || cleanSubject).trim();
    // Parse "WorkflowName - branch (sha)"
    const wfMatch = detailPart.match(/^(.+?)\s+-\s+([^\s(]+)(?:\s*\(([^)]+)\))?$/);
    const workflow = wfMatch ? wfMatch[1].trim() : detailPart;
    const branch = wfMatch ? wfMatch[2].trim() : '';
    const commit = wfMatch ? (wfMatch[3] || '').trim() : '';

    const titleCore = workflow
      ? `${workflow}${branch ? ` - ${branch}` : ''}${commit ? ` (${commit})` : ''}`
      : cleanSubject || '流水线运行失败';
    const title = truncateText(`GitHub Actions 构建失败：${titleCore}`, 64);

    const factParts = [];
    if (repo) {
      factParts.push(
        `仓库 ${repo} 的工作流「${workflow || 'CI'}」${branch ? `在 ${branch} 分支` : ''}${commit ? `（提交 ${commit}）` : ''}运行失败`
      );
    } else {
      factParts.push(`GitHub Actions 工作流「${titleCore}」运行失败`);
    }
    if (cleanSnippet && cleanSnippet.toLowerCase() !== cleanSubject.toLowerCase()) {
      factParts.push(`邮件摘要：${truncateText(cleanSnippet, 140)}`);
    } else {
      factParts.push('请检查失败步骤日志并确认是否影响主分支');
    }
    const whatHappened = `${factParts.join('。')}。`.replace(/。。+/g, '。');

    return {
      title,
      summary: whatHappened,
      whatHappened,
      subject: cleanSubject || title,
      senderReadable: 'GitHub',
      senderName: senderInfo.displayName,
      senderEmail: senderInfo.email,
      senderDomain: senderInfo.domain,
      snippet: cleanSnippet,
      receivedAt: String(date || '').trim(),
      category: 'ci_failure',
    };
  }

  // 2. Security / Account / Login / Auth Alert
  if (
    /(?:security alert|critical security|new sign-?in|unusual sign-?in|suspicious login|password (?:changed|reset)|2-?step|two-?factor|passkey|personal access token|ssh key|oauth|recovery email|account suspended|安全提醒|安全告警|异常登录|异地登录|新设备登录|密码变更|重置密码|权限变更|账号异常|登录提醒)/i.test(
      lower
    )
  ) {
    const brandLabel = senderReadable !== '邮件发件人' ? senderReadable : '账号';
    let title = '';
    if (!cleanSubject) {
      title = `${brandLabel} 账号安全提醒`;
    } else if (/^(?:critical\s+)?security alert$/i.test(cleanSubject) || /^安全提醒$/.test(cleanSubject)) {
      const cue = cleanSnippet
        ? truncateText(cleanSnippet.replace(/^[^。.!?\n]{0,10}[:：]\s*/, ''), 34)
        : '检测到账户登录或权限变动';
      title = `${brandLabel} 账号安全提醒：${cue}`;
    } else if (cleanSubject.toLowerCase().includes(brandLabel.toLowerCase())) {
      title = cleanSubject;
    } else {
      title = `${brandLabel} 账号安全提醒：${cleanSubject}`;
    }
    title = truncateText(title, 64);

    const detailBody = cleanSnippet
      ? `详情：${truncateText(cleanSnippet, 160)}`
      : '涉及登录设备、密码或访问权限变更，请确认是否为本人操作';
    const subjectPart = cleanSubject ? `（主题：${cleanSubject}）` : '';
    const whatHappened = `收到来自 ${brandLabel} 的安全提醒${subjectPart}。${detailBody}。`.replace(/。。+/g, '。');

    return {
      title,
      summary: whatHappened,
      whatHappened,
      subject: cleanSubject || title,
      senderReadable: brandLabel,
      senderName: senderInfo.displayName,
      senderEmail: senderInfo.email,
      senderDomain: senderInfo.domain,
      snippet: cleanSnippet,
      receivedAt: String(date || '').trim(),
      category: 'security',
    };
  }

  // 3. Billing / Renewal / Payment / Invoice
  if (
    /(?:invoice|receipt|billing|payment (?:failed|declined|due)|overdue|past due|renewal|auto-?renew|expir(?:ing|ed)|subscription|quota exceeded|账单|发票|扣款|续费|到期|欠费|付款失败|余额不足)/i.test(
      lower
    )
  ) {
    const brandPrefix =
      senderReadable &&
      senderReadable !== '邮件发件人' &&
      !cleanSubject.toLowerCase().includes(senderReadable.toLowerCase())
        ? `${senderReadable} `
        : '';
    const title = truncateText(
      cleanSubject ? `${brandPrefix}${cleanSubject}` : `${brandPrefix || ''}账单与续费提醒`.trim(),
      64
    );
    const detailBody = cleanSnippet
      ? `主要内容：${truncateText(cleanSnippet, 160)}`
      : '请核对扣款金额、续费周期或服务到期时间';
    const whatHappened = `来自 ${senderReadable} 的账单/续费邮件（主题：${cleanSubject || '账单通知'}）。${detailBody}。`.replace(
      /。。+/g,
      '。'
    );

    return {
      title,
      summary: whatHappened,
      whatHappened,
      subject: cleanSubject || title,
      senderReadable,
      senderName: senderInfo.displayName,
      senderEmail: senderInfo.email,
      senderDomain: senderInfo.domain,
      snippet: cleanSnippet,
      receivedAt: String(date || '').trim(),
      category: 'billing',
    };
  }

  // 4. Bare sender fallback (legacy corrupted records without subject)
  if (!cleanSubject) {
    const title = truncateText(`来自 ${senderReadable} 的重要邮件`, 64);
    const whatHappened = cleanSnippet
      ? `来自 ${senderReadable} 的邮件：${truncateText(cleanSnippet, 170)}`
      : `收到来自 ${senderReadable} 的邮件（原始记录缺少主题摘要，建议查看原邮件确认内容）。`;
    return {
      title,
      summary: whatHappened,
      whatHappened,
      subject: title,
      senderReadable,
      senderName: senderInfo.displayName,
      senderEmail: senderInfo.email,
      senderDomain: senderInfo.domain,
      snippet: cleanSnippet,
      receivedAt: String(date || '').trim(),
      category: 'general',
    };
  }

  // 5. General important email
  const hasSenderInSubject =
    senderReadable && cleanSubject.toLowerCase().includes(senderReadable.toLowerCase());
  const title = truncateText(
    senderReadable &&
      senderReadable !== '邮件发件人' &&
      !senderInfo.isAutomated &&
      !hasSenderInSubject &&
      !/^[\[\(【]/.test(cleanSubject) &&
      senderReadable.length <= 20
      ? `${senderReadable}：${cleanSubject}`
      : cleanSubject,
    64
  );
  const whatHappened = cleanSnippet
    ? `来自 ${senderReadable} 的邮件「${cleanSubject}」：${truncateText(cleanSnippet, 160)}`
    : `来自 ${senderReadable} 的重要邮件：${cleanSubject}。`;

  return {
    title,
    summary: whatHappened,
    whatHappened,
    subject: cleanSubject,
    senderReadable,
    senderName: senderInfo.displayName,
    senderEmail: senderInfo.email,
    senderDomain: senderInfo.domain,
    snippet: cleanSnippet,
    receivedAt: String(date || '').trim(),
    category: 'general',
  };
}

export function extractInfraGroupInfo(rawText = '', { hostHint = '', entityId = '', dedupeKey = '', id = '' } = {}) {
  const rawSummary = String(rawText || '').trim();
  const withoutTagPrefix = rawSummary.replace(/^\[[^\]\r\n]{1,36}\]\s*/, '').trim();
  const stripped = withoutTagPrefix
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?/g, ' ')
    .replace(/\d{4}[-/]\d{1,2}[-/]\d{1,2}/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/gi, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const lower = stripped.toLowerCase();

  const domainMatch = lower.match(DOMAIN_RE);
  const ipMatch = lower.match(IPV4_RE);
  const host =
    String(hostHint || '').trim().toLowerCase() ||
    (domainMatch ? domainMatch[1].toLowerCase() : ipMatch ? ipMatch[1] : '');

  const statusMatch =
    lower.match(/(?:http|status|code|返回|状态码|错误)\s*[:：]?\s*([45]\d{2})\b/i) ||
    lower.match(/\b(50[0-4]|52\d|40[1348]|429)\b/);
  const httpStatus = statusMatch ? statusMatch[1] : '';

  let errorType = '';
  if (httpStatus) {
    errorType = `http-${httpStatus}`;
  } else if (/(?:offline|离线|unreachable|down|失联|不可达)/i.test(lower)) {
    errorType = 'offline';
  } else if (/(?:timeout|timed?\s*out|超时)/i.test(lower)) {
    errorType = 'timeout';
  } else if (/(?:waf|attack|攻击|拦截|block)/i.test(lower)) {
    errorType = 'waf';
  } else if (/(?:disk|磁盘|smart|storage|容量|空间)/i.test(lower)) {
    errorType = 'disk';
  } else if (/(?:cert|ssl|tls|证书)/i.test(lower)) {
    errorType = 'cert';
  } else if (/(?:oom|memory|内存|cpu|负载)/i.test(lower)) {
    errorType = 'resource';
  }

  const slugify = (s, maxLen = 36) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLen) || 'general';

  let groupSlug;
  if (host && errorType) {
    groupSlug = `${slugify(host, 36)}:${errorType}`;
  } else if (host) {
    const rest = lower.replace(host, '').trim();
    groupSlug = `${slugify(host, 36)}:${shortHash(rest || lower)}`;
  } else if (entityId && errorType) {
    groupSlug = `${slugify(entityId, 28)}:${errorType}`;
  } else {
    groupSlug = shortHash(lower || dedupeKey || id);
  }

  let cleanTitleBase = cleanDotTitle(stripped || withoutTagPrefix || rawSummary) || '基础设施异常';
  // Never leave bare "openlucky · kuro.lab.example.com" as a title
  if (/^[a-z0-9_-]+\s*[·•]\s*[a-z0-9.-]+$/i.test(cleanTitleBase)) {
    const detailTag = extractInfraDetailTag(`${rawSummary} ${errorType}`);
    cleanTitleBase = host ? `${host} ${detailTag}` : `基础设施${detailTag}`;
  }

  return {
    groupSlug,
    host,
    httpStatus,
    errorType,
    detailTag: extractInfraDetailTag(`${cleanTitleBase} ${rawSummary}`),
    title: truncateText(cleanTitleBase, 64),
    summary: cleanHumanSummary(withoutTagPrefix || rawSummary) || cleanTitleBase,
  };
}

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
        const info = parseSenderInfo(angle[0]);
        return info.readableName || angle[2].trim();
      }
      const email = text.match(/\b([^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,24})\b/i);
      if (email) return email[1].trim();
      const fromCn = text.match(/来自\s*([^\s的，。：:()（）]{2,24})\s*的/);
      if (fromCn) return fromCn[1].trim();
      const senderPrefix = text.match(/^([^:：]{2,28})\s*[:：]\s*.+/);
      if (senderPrefix && !/^(?:GitHub Actions 构建失败|账号安全提醒|重要邮件|账单与续费提醒)/i.test(senderPrefix[1].trim())) {
        return senderPrefix[1].trim();
      }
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
    const hasNarrativeSummary =
      cleanSummary &&
      cleanSummary.toLowerCase() !== cleanTitle.toLowerCase() &&
      !isBareSenderOnlyText(cleanSummary);
    const countPhrase = effectiveCount > 1 ? `（共 ${effectiveCount} 封相关邮件）` : '';
    const tail = dndDeferred ? '（免打扰时段静音收录）' : '';
    if (hasNarrativeSummary) {
      return `${timePrefix}${truncateText(cleanSummary, 160)}${countPhrase}${tail}`;
    }
    const hasTargetInTitle =
      target && cleanTitle.toLowerCase().includes(target.toLowerCase());
    const fromPhrase = target && !hasTargetInTitle ? `来自 ${target} 的` : '重要';
    const fallbackTail = dndDeferred ? '，免打扰时段已静音收录。' : '，建议抽空查看要点。';
    return `${timePrefix}收到${fromPhrase}邮件「${cleanTitle}」${countPhrase}${fallbackTail}`;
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

// =============================================================================
// Scenario-Aware Next-Step Suggestions Engine (Rule Fallback + AI Sanitizer)
// =============================================================================

const VALID_NEXT_ACTION_MODES = new Set(['task', 'ask']);
const VALID_NEXT_ACTION_CATEGORIES = new Set([
  'ci_failure',
  'security_alert',
  'billing_renewal',
  'human_email',
  'general_mail',
  'infra_alert',
  'proposal',
  'open_loop',
]);
const VALID_NEXT_ACTION_ICONS = new Set([
  'wrench',
  'search',
  'shield',
  'refresh',
  'mail',
  'credit-card',
  'sparkles',
  'check',
]);
const VALID_NEXT_ACTION_SOURCES = new Set(['ai', 'rule']);

const NON_HUMAN_SENDER_RE =
  /(?:^|[-_\s.<"])(?:bot|no-?reply|donotreply|do-?not-?reply|notifications?|mailer-?daemon|postmaster|newsletter|digest|alerts?|daemon|bounce|automated|system|billing|invoice|receipts?|security)(?:$|[-_\s.@>"])/i;

const KNOWN_BRAND_DISPLAY_SET = new Set(
  Object.values(KNOWN_SENDER_BRANDS).map((v) => String(v).toLowerCase())
);

const NEXT_ACTION_CI_FAILURE_RE =
  /(?:github\s*actions|gitlab\s*ci|run\s+failed|workflow\s+failed|build\s+failed|tests?\s+failed|ci\s+failed|pipeline\s+#?\d*\s*(?:has\s+)?failed|deployment\s+failed|构建失败|流水线失败|工作流[^\n。]{0,24}失败)/i;

const NEXT_ACTION_SECURITY_RE =
  /(?:security\s+alert|critical\s+security|new\s+sign-?in|unusual\s+sign-?in|suspicious\s+login|password\s+(?:changed|reset)|2-?step|two-?factor|\b2fa\b|\bmfa\b|passkey|personal\s+access\s+token|ssh\s+key|gpg\s+key|api\s+key|oauth|recovery\s+email|account\s+suspended|new\s+device|安全提醒|安全告警|账号安全|登录提醒|异地登录|异常登录|新设备|二次验证|两步验证|授权变更|权限变更|密钥|重置密码|密码变更)/i;

const NEXT_ACTION_BILLING_RE =
  /(?:invoice|receipt|billing|payment|overdue|past\s+due|renewal|auto-?renew|expir(?:ing|ed)|subscription|quota\s+exceeded|credit\s+limit|账单|续费|扣款|扣费|发票|额度|到期|欠费|付款失败|余额不足|套餐)/i;

const NEXT_ACTION_INFRA_RE =
  /(?:\b(?:waf|openlucky|pve|proxmox|headscale|tailscale|wireguard|mesh|vzdump|smart|nginx|caddy)\b|\bhttp\s*[:：]?\s*[45]\d{2}\b|\b(?:50[0-4]|52\d|40[1348]|429)\b|基础设施|反代|网关错误|证书|节点离线|磁盘健康|宿主机|攻击拦截)/i;

const REPLY_ACTION_FORBIDDEN_RE =
  /(?:草拟|起草|撰写|发送|编写|准备|代写)?\s*(?:邮件)?(?:回复|回信|答复)|回复(?:这封|该|此)?邮件|回复发件人|draft\s+(?:a\s+)?reply|reply\s+to\s+(?:this\s+)?(?:email|mail|sender)|send\s+(?:a\s+)?reply/i;

const BILLING_AMOUNT_RE =
  /((?:¥|￥|\$|€|£|USD|CNY|RMB)\s*\d+(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:,\d{3})*(?:\.\d{1,2})?\s*(?:元|美元|USD|CNY|RMB))/i;

function fitNextActionReason(primary, compact = '', maxLen = 45) {
  const p = String(primary || '').replace(/\s+/g, ' ').trim();
  if (p && p.length <= maxLen) return p;
  const c = String(compact || '').replace(/\s+/g, ' ').trim();
  if (c && c.length <= maxLen) return c;
  return truncateText(c || p, maxLen);
}

function extractNextActionEntities(item = {}) {
  const safeItem = item && typeof item === 'object' ? item : {};
  const kind = String(safeItem.kind || safeItem.dotReport?.kind || '').trim().toLowerCase();
  const source = String(safeItem.source || safeItem.dotReport?.source || '').trim().toLowerCase();
  const emailMeta =
    (safeItem.emailMeta && typeof safeItem.emailMeta === 'object' ? safeItem.emailMeta : null) ||
    (safeItem.meta?.emailMeta && typeof safeItem.meta.emailMeta === 'object' ? safeItem.meta.emailMeta : null) ||
    (source === 'gmail' && safeItem.meta && typeof safeItem.meta === 'object' ? safeItem.meta : null) ||
    {};

  const rawFrom = String(
    safeItem.from ||
      emailMeta.from ||
      safeItem.meta?.from ||
      (emailMeta.senderName && emailMeta.senderEmail
        ? `${emailMeta.senderName} <${emailMeta.senderEmail}>`
        : '') ||
      emailMeta.senderEmail ||
      safeItem.sender ||
      emailMeta.senderReadable ||
      ''
  ).trim();
  const parsedFrom = parseSenderInfo(rawFrom);

  const senderEmail = String(emailMeta.senderEmail || parsedFrom.email || '').trim().toLowerCase();
  const senderName = String(emailMeta.senderName || parsedFrom.displayName || '').trim();
  const senderDomain = String(
    parsedFrom.domain || (senderEmail.includes('@') ? senderEmail.split('@')[1] : '')
  )
    .trim()
    .toLowerCase();
  const senderReadable =
    String(
      emailMeta.senderReadable ||
        parsedFrom.readableName ||
        senderName ||
        senderDomain ||
        senderEmail ||
        ''
    ).trim();

  const isBareKnownBrand =
    !senderEmail &&
    Boolean(senderReadable) &&
    KNOWN_BRAND_DISPLAY_SET.has(senderReadable.toLowerCase());
  const isAutomatedSender =
    parsedFrom.isAutomated ||
    NON_HUMAN_SENDER_RE.test(rawFrom) ||
    NON_HUMAN_SENDER_RE.test(senderEmail) ||
    NON_HUMAN_SENDER_RE.test(senderName) ||
    isBareKnownBrand ||
    (!senderEmail && !senderName && !senderReadable);

  const subject = String(
    safeItem.subject ||
      emailMeta.subject ||
      safeItem.meta?.subject ||
      ''
  )
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const title = cleanDotTitle(
    safeItem.title ||
      safeItem.dotReport?.title ||
      subject ||
      ''
  );
  const summary = cleanHumanSummary(
    safeItem.summary ||
      safeItem.detail ||
      emailMeta.whatHappened ||
      safeItem.dotReport?.headline ||
      ''
  );
  const snippet = String(
    safeItem.snippet ||
      emailMeta.snippet ||
      safeItem.meta?.snippet ||
      safeItem.bodyExcerpt ||
      emailMeta.bodyExcerpt ||
      safeItem.body ||
      ''
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  const rawDetail = String(safeItem.rawDetail || safeItem.rawText || '').trim();
  const rawRecordsText = Array.isArray(safeItem.rawRecords) ? safeItem.rawRecords.join('\n') : '';

  const textParts = [subject, title, summary, snippet, rawDetail, rawRecordsText].filter(Boolean);
  const combined = textParts.join('\n');

  // --- CI entity extraction (repo / workflow / branch / commit) ---
  let repo = '';
  let workflow = '';
  let branch = '';
  let commit = '';

  const repoMatch =
    combined.match(/\[([a-z0-9_.-]+\/[a-z0-9_.-]+)\]/i) ||
    combined.match(/仓库\s+([a-z0-9_.-]+\/[a-z0-9_.-]+)/i) ||
    combined.match(/(?:github|gitlab)\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)/i) ||
    combined.match(/\|\s*([a-z0-9_.-]+\/[a-z0-9_.-]+)/i);
  if (repoMatch) {
    repo = repoMatch[1].trim();
  }

  const ghRunMatch = combined.match(
    /(?:run|workflow|build|ci|deployment)\s+failed\s*[:：]?\s*([^\r\n(]+?)\s+-\s+([^\s()\r\n]+)(?:\s*\(([0-9a-f]{6,40})\))?/i
  );
  if (ghRunMatch) {
    workflow = ghRunMatch[1].trim();
    branch = ghRunMatch[2].trim();
    if (ghRunMatch[3]) commit = ghRunMatch[3].trim();
  }

  if (!workflow || !branch || !commit) {
    const cnTitleMatch = combined.match(
      /构建失败[:：]\s*([^\r\n(]+?)\s+-\s+([^\s()\r\n]+)(?:\s*\(([0-9a-f]{6,40})\))?/i
    );
    if (cnTitleMatch) {
      if (!workflow) workflow = cnTitleMatch[1].trim();
      if (!branch) branch = cnTitleMatch[2].trim();
      if (!commit && cnTitleMatch[3]) commit = cnTitleMatch[3].trim();
    }
  }

  if (!workflow || !branch || !commit) {
    const cnSummaryMatch = combined.match(
      /工作流[「"'“]([^」"'”]+)[」"'”](?:在\s*([^\s（(]+)\s*分支)?(?:[（(]提交\s*([0-9a-f]{6,40})[）)])?/
    );
    if (cnSummaryMatch) {
      if (!workflow) workflow = cnSummaryMatch[1].trim();
      if (!branch && cnSummaryMatch[2]) branch = cnSummaryMatch[2].trim();
      if (!commit && cnSummaryMatch[3]) commit = cnSummaryMatch[3].trim();
    }
  }

  if (!commit) {
    const shaMatch =
      combined.match(/\(([0-9a-f]{7,12})\)/i) ||
      combined.match(/(?:commit|sha|提交)\s*[:：#]?\s*([0-9a-f]{7,40})\b/i);
    if (shaMatch) commit = shaMatch[1].trim();
  }

  if (!branch) {
    const branchMatch =
      combined.match(/(?:on|for)\s+branch\s+([a-z0-9._/-]{2,40})/i) ||
      combined.match(/在\s*([a-z0-9._/-]{2,40})\s*分支/i);
    if (branchMatch) branch = branchMatch[1].trim();
  }

  // --- Infra entity extraction (host / httpStatus / detailTag) ---
  const infraInfo = extractInfraGroupInfo(`${title}\n${summary}\n${rawDetail}`, {
    hostHint: String(safeItem.meta?.host || safeItem.host || '').trim(),
  });
  let host = infraInfo.host || '';
  if (!host && source !== 'gmail') {
    const candidateTarget = String(safeItem.dotReport?.target || safeItem.sender || '').trim();
    if (DOMAIN_RE.test(candidateTarget) || IPV4_RE.test(candidateTarget)) {
      host = candidateTarget.toLowerCase();
    }
  }
  const httpStatus = infraInfo.httpStatus || '';
  const detailTag = infraInfo.detailTag || '';

  // --- Billing amount & domain ---
  const amountMatch = combined.match(BILLING_AMOUNT_RE);
  const amountText = amountMatch ? amountMatch[1].replace(/\s+/g, ' ').trim() : '';
  let mentionedDomain = '';
  for (const seg of [subject, snippet, title, summary]) {
    const dm = String(seg || '').match(DOMAIN_RE);
    if (dm && dm[1] && dm[1].toLowerCase() !== senderDomain) {
      mentionedDomain = dm[1].toLowerCase();
      break;
    }
  }

  const emailCategory = String(
    emailMeta.category || safeItem.meta?.category || safeItem.category || ''
  )
    .trim()
    .toLowerCase();

  return {
    kind,
    source,
    emailCategory,
    rawFrom,
    senderName,
    senderEmail,
    senderDomain,
    senderReadable,
    isAutomatedSender,
    subject,
    title: title || subject || '当前事项',
    summary,
    snippet,
    combined,
    repo,
    workflow,
    branch,
    commit,
    host,
    httpStatus,
    detailTag,
    amountText,
    mentionedDomain,
    hasProposal: kind === 'proposal' || Boolean(safeItem.proposalId || safeItem.proposal),
    hasOpenLoop: kind === 'open_loop' || kind === 'open_loop_due' || Boolean(safeItem.openLoopId),
    isMailLike:
      source === 'gmail' ||
      source === 'mail' ||
      Boolean(safeItem.gmailMessageId || emailMeta.gmailMessageId || emailMeta.from || safeItem.from),
  };
}

function classifyNextActionCategory(ctx) {
  if (ctx.hasProposal) return 'proposal';
  if (ctx.hasOpenLoop) return 'open_loop';

  if (ctx.isMailLike) {
    if (
      ctx.emailCategory === 'ci_failure' ||
      NEXT_ACTION_CI_FAILURE_RE.test(ctx.combined) ||
      (ctx.repo && /(?:failed|failure|失败|报错)/i.test(ctx.combined))
    ) {
      return 'ci_failure';
    }
    if (
      ctx.emailCategory === 'security' ||
      ctx.emailCategory === 'security_alert' ||
      NEXT_ACTION_SECURITY_RE.test(ctx.combined)
    ) {
      return 'security_alert';
    }
    if (
      ctx.emailCategory === 'billing' ||
      ctx.emailCategory === 'billing_renewal' ||
      NEXT_ACTION_BILLING_RE.test(ctx.combined)
    ) {
      return 'billing_renewal';
    }
    if (!ctx.isAutomatedSender) {
      return 'human_email';
    }
    return 'general_mail';
  }

  if (ctx.source === 'infra') return 'infra_alert';
  if (ctx.source === 'ledger') return 'billing_renewal';
  if (NEXT_ACTION_CI_FAILURE_RE.test(ctx.combined)) return 'ci_failure';
  if (NEXT_ACTION_SECURITY_RE.test(ctx.combined)) return 'security_alert';
  if (NEXT_ACTION_BILLING_RE.test(ctx.combined)) return 'billing_renewal';
  if (NEXT_ACTION_INFRA_RE.test(ctx.combined)) return 'infra_alert';

  return 'open_loop';
}

export function buildNextStepSuggestions(item = {}) {
  const ctx = extractNextActionEntities(item);
  const category = classifyNextActionCategory(ctx);
  const cleanTitle = ctx.title;
  const cleanSubject = ctx.subject || cleanTitle;
  const snippetBlock = ctx.snippet ? `\n\n补充摘要：${ctx.snippet}` : '';

  if (category === 'ci_failure') {
    const ciFullRef = [
      ctx.repo,
      ctx.workflow ? (ctx.repo ? `· ${ctx.workflow}` : ctx.workflow) : '',
      ctx.commit ? `(${ctx.commit})` : ctx.branch ? `(${ctx.branch})` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    const ciCompactRef = [
      ctx.repo || truncateText(ctx.workflow || cleanTitle, 20),
      ctx.commit ? `(${ctx.commit})` : ctx.branch ? `(${ctx.branch})` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    const ciRef = ciFullRef || truncateText(cleanSubject, 26);
    const ciScopeDesc = [
      ctx.repo ? `仓库 ${ctx.repo}` : '',
      ctx.workflow ? `工作流「${ctx.workflow}」` : '',
      ctx.branch ? `${ctx.branch} 分支` : '',
      ctx.commit ? `提交 ${ctx.commit}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const targetPhrase = ciScopeDesc || `「${cleanSubject}」`;

    return [
      {
        id: 'fix_ci',
        mode: 'task',
        category: 'ci_failure',
        icon: 'wrench',
        title: '排查并修复 CI 失败',
        reason: fitNextActionReason(
          `定位 ${ciRef} 报错并修复`,
          `定位 ${ciCompactRef} 报错并修复`
        ),
        prompt: `请排查并修复 ${targetPhrase} 的 CI 失败。先定位报错步骤与失败日志，确认根本原因并给出最小修复方案或直接完成修复验证。${snippetBlock}`,
        source: 'rule',
      },
      {
        id: 'analyze_ci_root_cause',
        mode: 'ask',
        category: 'ci_failure',
        icon: 'search',
        title: '快速定位失败根因',
        reason: fitNextActionReason(
          `分析 ${ciRef} 失败根因与影响`,
          `分析 ${ciCompactRef} 失败根因与影响`
        ),
        prompt: `请结合当前通知快速分析 ${targetPhrase} 失败的可能根因、受影响范围，以及最应该优先查看的失败步骤和日志位置。`,
        source: 'rule',
      },
      {
        id: 'rerun_ci_check',
        mode: 'task',
        category: 'ci_failure',
        icon: 'refresh',
        title: '评估偶发抖动并重跑',
        reason: fitNextActionReason(
          `核查 ${ciRef} 抖动并重跑验证`,
          `核查 ${ciCompactRef} 抖动并重跑验证`
        ),
        prompt: `请核查 ${targetPhrase} 的 CI 失败是否属于网络、环境或用例偶发抖动；如为偶发问题请协助触发重跑并跟踪结果，如为确定性回归请列出阻塞点。${snippetBlock}`,
        source: 'rule',
      },
    ];
  }

  if (category === 'security_alert') {
    const brand =
      ctx.senderReadable && ctx.senderReadable !== '邮件发件人'
        ? ctx.senderReadable
        : '账号';
    const subjectNote = cleanSubject ? `（主题：${cleanSubject}）` : '';

    return [
      {
        id: 'audit_security_login',
        mode: 'task',
        category: 'security_alert',
        icon: 'shield',
        title: '核查登录与安全风险',
        reason: fitNextActionReason(
          `核实 ${brand} 登录设备、IP 与近期账号活动`,
          `核实 ${truncateText(brand, 14)} 登录设备与异常风险`
        ),
        prompt: `请帮我核查来自 ${brand} 的安全告警${subjectNote}，逐项确认是否为本人操作、涉及的登录设备/地区/IP 与风险点，并给出立即止损步骤。${snippetBlock}`,
        source: 'rule',
      },
      {
        id: 'check_auth_credentials',
        mode: 'task',
        category: 'security_alert',
        icon: 'wrench',
        title: '排查异常授权与凭据',
        reason: fitNextActionReason(
          `排查 ${brand} OAuth 授权、密钥与 2FA 状态`,
          `排查 ${truncateText(brand, 14)} 异常授权与凭据`
        ),
        prompt: `针对 ${brand} 的安全告警${subjectNote}，请带我逐一排查关联账号的 OAuth 授权、API Token、SSH 密钥、密码和 2FA 配置，列出需要撤销或轮换的凭据清单。${snippetBlock}`,
        source: 'rule',
      },
      {
        id: 'assess_security_risk',
        mode: 'ask',
        category: 'security_alert',
        icon: 'search',
        title: '评估风险等级与处置',
        reason: fitNextActionReason(
          `快速判断 ${brand} 告警严重度与优先动作`,
          `评估 ${truncateText(brand, 14)} 告警风险与处置`
        ),
        prompt: `请快速解读这条 ${brand} 安全告警${subjectNote}，评估风险等级，并告诉我现在最需要立刻确认的 2～3 项检查点。`,
        source: 'rule',
      },
    ];
  }

  if (category === 'billing_renewal') {
    const brand =
      ctx.senderReadable && ctx.senderReadable !== '邮件发件人'
        ? ctx.senderReadable
        : '';
    const billTarget = [
      brand || truncateText(cleanTitle, 16),
      ctx.mentionedDomain ? `· ${ctx.mentionedDomain}` : '',
      ctx.amountText ? `(${ctx.amountText})` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    const billCompact = brand || ctx.mentionedDomain || truncateText(cleanTitle, 16);

    return [
      {
        id: 'verify_billing_details',
        mode: 'task',
        category: 'billing_renewal',
        icon: 'credit-card',
        title: '核对账单与扣款明细',
        reason: fitNextActionReason(
          `核对 ${billTarget} 扣款明细与异常变动`,
          `核对 ${billCompact} 账单金额与扣款明细`
        ),
        prompt: `请帮我核对 ${billTarget} 的账单/续费通知（主题：${cleanSubject}），确认扣款金额、续费周期与历史消费记录，排查是否存在重复或异常扣费。${snippetBlock}`,
        source: 'rule',
      },
      {
        id: 'evaluate_renewal_plan',
        mode: 'task',
        category: 'billing_renewal',
        icon: 'wrench',
        title: '评估续费或调整套餐',
        reason: fitNextActionReason(
          `评估 ${billTarget} 是否续费或取消自动扣款`,
          `评估 ${billCompact} 续费与套餐调整方案`
        ),
        prompt: `请结合我的实际使用情况，帮我评估 ${billTarget}（${cleanSubject}）是否需要继续续费、关闭自动续费或调整套餐档位，并列出具体操作步骤。${snippetBlock}`,
        source: 'rule',
      },
      {
        id: 'extract_billing_highlights',
        mode: 'ask',
        category: 'billing_renewal',
        icon: 'search',
        title: '提炼到期日与金额要点',
        reason: fitNextActionReason(
          `提取 ${billTarget} 到期日、金额与账期`,
          `提炼 ${billCompact} 到期日与金额要点`
        ),
        prompt: `请帮我快速提炼 ${billTarget}（${cleanSubject}）中的关键信息：到期日/扣款时间、金额、涉及的服务或域名，以及截止前是否需要人工处理。`,
        source: 'rule',
      },
    ];
  }

  if (category === 'human_email') {
    const senderLabel = ctx.senderName || ctx.senderReadable || ctx.senderEmail || '发件人';
    const senderWithEmail =
      ctx.senderEmail && !senderLabel.toLowerCase().includes(ctx.senderEmail.toLowerCase())
        ? `${senderLabel} <${ctx.senderEmail}>`
        : senderLabel;
    const shortSubj = truncateText(cleanSubject, 18);

    return [
      {
        id: 'summarize_human_email',
        mode: 'ask',
        category: 'human_email',
        icon: 'search',
        title: '提炼核心诉求与待办',
        reason: fitNextActionReason(
          `梳理 ${senderLabel} 来信「${shortSubj}」诉求与待办`,
          `梳理 ${truncateText(senderLabel, 12)} 来信核心诉求与待办`
        ),
        prompt: `请帮我提炼 ${senderWithEmail} 来信「${cleanSubject}」的核心诉求、关键时间节点和需要我回应或跟进的待办事项。`,
        source: 'rule',
      },
      {
        id: 'draft_human_reply',
        mode: 'task',
        category: 'human_email',
        icon: 'mail',
        title: '起草并推进邮件回复',
        reason: fitNextActionReason(
          `为 ${senderLabel} 来信起草简洁得体的回复`,
          `结合上下文为 ${truncateText(senderLabel, 12)} 起草回复`
        ),
        prompt: `请结合 ${senderWithEmail} 来信「${cleanSubject}」的上下文，帮我起草一封简洁清晰的回复邮件草稿，并列出发送前需要我确认的要点。${snippetBlock}`,
        source: 'rule',
      },
      {
        id: 'plan_email_followup',
        mode: 'task',
        category: 'human_email',
        icon: 'check',
        title: '拆解为跟进任务处理',
        reason: fitNextActionReason(
          `把「${shortSubj}」拆解为可执行跟进步骤`,
          `将 ${truncateText(senderLabel, 12)} 来信拆解为跟进任务`
        ),
        prompt: `请将 ${senderWithEmail} 来信「${cleanSubject}」涉及的事项拆解为清晰的跟进步骤、所需准备材料与时间节点，并带我逐项推进。${snippetBlock}`,
        source: 'rule',
      },
    ];
  }

  if (category === 'general_mail') {
    const senderLabel =
      ctx.senderReadable && ctx.senderReadable !== '邮件发件人'
        ? ctx.senderReadable
        : ctx.senderDomain || '系统通知';
    const shortSubj = truncateText(cleanSubject, 18);

    return [
      {
        id: 'analyze_mail_impact',
        mode: 'ask',
        category: 'general_mail',
        icon: 'search',
        title: '快速解读影响范围',
        reason: fitNextActionReason(
          `解读 ${senderLabel} 通知要点与是否需人工介入`,
          `快速解读 ${truncateText(senderLabel, 14)} 通知影响范围`
        ),
        prompt: `请快速解读来自 ${senderLabel} 的通知邮件「${cleanSubject}」，说明发生了什么、对当前服务或账号的影响范围，以及是否需要我介入处理。`,
        source: 'rule',
      },
      {
        id: 'handle_mail_task',
        mode: 'task',
        category: 'general_mail',
        icon: 'wrench',
        title: '创建任务跟进处理',
        reason: fitNextActionReason(
          `围绕「${shortSubj}」制定核查与处理方案`,
          `围绕 ${truncateText(senderLabel, 14)} 通知制定处理方案`
        ),
        prompt: `请围绕来自 ${senderLabel} 的通知邮件「${cleanSubject}」制定明确的核查与处理方案，并协助逐步落实。${snippetBlock}`,
        source: 'rule',
      },
    ];
  }

  if (category === 'infra_alert') {
    const hostPart = ctx.host || '';
    const codePart = ctx.httpStatus ? `HTTP ${ctx.httpStatus}` : '';
    const infraRef = [hostPart, codePart].filter(Boolean).join(' ').trim() || truncateText(cleanTitle, 22);
    const infraCompact = hostPart || codePart || truncateText(cleanTitle, 18);
    const infraMetaDesc = [
      hostPart ? `目标主机/域名：${hostPart}` : '',
      codePart ? `状态码：${codePart}` : '',
      ctx.detailTag ? `异常类型：${ctx.detailTag}` : '',
    ]
      .filter(Boolean)
      .join('，');

    return [
      {
        id: 'troubleshoot_infra',
        mode: 'task',
        category: 'infra_alert',
        icon: 'wrench',
        title: '排查异常根因与上游状态',
        reason: fitNextActionReason(
          `排查 ${infraRef} 报错根因与上游连通性`,
          `排查 ${infraCompact} 报错根因与上游状态`
        ),
        prompt: `请排查基础设施告警「${cleanTitle}」${infraMetaDesc ? `（${infraMetaDesc}）` : ''}的根本原因，检查上游服务存活状态、反代/WAF/网络配置与最近错误日志，并给出恢复方案。`,
        source: 'rule',
      },
      {
        id: 'check_infra_recovery',
        mode: 'ask',
        category: 'infra_alert',
        icon: 'search',
        title: '检查当前是否已恢复',
        reason: fitNextActionReason(
          `快速确认 ${infraRef} 当前状态与最新影响`,
          `检查 ${infraCompact} 当前是否已恢复正常`
        ),
        prompt: `请结合当前告警上下文，评估 ${infraRef}（${cleanTitle}）当前是否已经恢复、是否仍有持续报错，并给出最快的健康检查方法。`,
        source: 'rule',
      },
      {
        id: 'harden_infra_rules',
        mode: 'task',
        category: 'infra_alert',
        icon: 'shield',
        title: '评估防复发与规则优化',
        reason: fitNextActionReason(
          `针对 ${infraRef} 制定防复发与规则优化方案`,
          `针对 ${infraCompact} 制定告警加固方案`
        ),
        prompt: `针对 ${infraRef} 的本次异常（${cleanTitle}），请评估反代、WAF 规则、超时重试或监控告警阈值的可优化项，给出可落地的防复发加固方案。`,
        source: 'rule',
      },
    ];
  }

  if (category === 'proposal') {
    const shortTitle = truncateText(cleanTitle, 18);
    return [
      {
        id: 'evaluate_proposal',
        mode: 'ask',
        category: 'proposal',
        icon: 'search',
        title: '评估方案风险与收益',
        reason: fitNextActionReason(
          `权衡「${shortTitle}」预期收益与潜在风险`,
          `评估提案预期收益、风险与前提`
        ),
        prompt: `请帮我评估提案「${cleanTitle}」的预期收益、潜在风险、执行前提以及是否有更稳妥的替代方案。`,
        source: 'rule',
      },
      {
        id: 'refine_proposal',
        mode: 'task',
        category: 'proposal',
        icon: 'sparkles',
        title: '在独立会话中细化方案',
        reason: fitNextActionReason(
          `细化「${shortTitle}」执行参数与回滚步骤`,
          `在独立会话中细化提案参数与步骤`
        ),
        prompt: `请在独立会话中帮我细化提案「${cleanTitle}」的具体执行参数、影响范围与回滚方案，确认无误后再拍板执行。`,
        source: 'rule',
      },
    ];
  }

  // Default: open_loop
  const shortTitle = truncateText(cleanTitle, 18);
  const loopContext =
    ctx.summary && ctx.summary !== cleanTitle
      ? `\n\n背景信息：${truncateText(ctx.summary, 180)}`
      : '';
  return [
    {
      id: 'advance_open_loop',
      mode: 'task',
      category: 'open_loop',
      icon: 'check',
      title: '推进并落地该事项',
      reason: fitNextActionReason(
        `围绕「${shortTitle}」制定步骤并推进落地`,
        `制定清晰执行步骤并推进落地完成`
      ),
      prompt: `请围绕待跟进事项「${cleanTitle}」制定清晰的执行步骤，并带我逐步推进落地完成。${loopContext}`,
      source: 'rule',
    },
    {
      id: 'clarify_open_loop',
      mode: 'ask',
      category: 'open_loop',
      icon: 'search',
      title: '梳理背景与最小行动步',
      reason: fitNextActionReason(
        `快速梳理「${shortTitle}」上下文与第一步`,
        `梳理待跟进背景并给出最小行动步`
      ),
      prompt: `请帮我快速梳理待跟进事项「${cleanTitle}」的背景、当前阻塞点，并告诉我最小的一步应该先做什么。`,
      source: 'rule',
    },
  ];
}

function defaultIconForNextAction(category, mode) {
  if (mode === 'ask') return 'search';
  if (category === 'security_alert') return 'shield';
  if (category === 'billing_renewal') return 'credit-card';
  if (category === 'human_email') return 'mail';
  if (category === 'proposal') return 'sparkles';
  if (category === 'open_loop') return 'check';
  return 'wrench';
}

function parseRawNextActionsCandidate(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : trimmed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      const arrStart = candidate.indexOf('[');
      const arrEnd = candidate.lastIndexOf(']');
      if (arrStart >= 0 && arrEnd > arrStart) {
        try {
          parsed = JSON.parse(candidate.slice(arrStart, arrEnd + 1));
        } catch {
          return null;
        }
      } else {
        const objStart = candidate.indexOf('{');
        const objEnd = candidate.lastIndexOf('}');
        if (objStart >= 0 && objEnd > objStart) {
          try {
            parsed = JSON.parse(candidate.slice(objStart, objEnd + 1));
          } catch {
            return null;
          }
        } else {
          return null;
        }
      }
    }
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.nextActions)) return parsed.nextActions;
    if (Array.isArray(parsed.actions)) return parsed.actions;
  }
  return null;
}

export function sanitizeNextStepSuggestions(raw, fallback = [], options = {}) {
  const safeFallback = Array.isArray(fallback)
    ? fallback.filter((it) => it && typeof it === 'object').map((it) => ({ ...it }))
    : [];
  const expectedCategory = VALID_NEXT_ACTION_CATEGORIES.has(String(options?.category || '').trim())
    ? String(options.category).trim()
    : safeFallback[0]?.category || '';
  const forbidReply =
    typeof options?.allowReply === 'boolean'
      ? !options.allowReply
      : Boolean(expectedCategory && expectedCategory !== 'human_email');
  const defaultSource = VALID_NEXT_ACTION_SOURCES.has(String(options?.defaultSource || '').trim())
    ? String(options.defaultSource).trim()
    : 'ai';
  const forceSource = VALID_NEXT_ACTION_SOURCES.has(String(options?.forceSource || '').trim())
    ? String(options.forceSource).trim()
    : '';

  const list = parseRawNextActionsCandidate(raw);
  if (!Array.isArray(list) || list.length === 0) {
    return safeFallback;
  }

  const cleaned = [];
  const seenIds = new Set();
  const seenTitles = new Set();

  for (let i = 0; i < list.length && cleaned.length < 3; i++) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') continue;

    const rawMode = String(entry.mode || '').trim().toLowerCase();
    if (!VALID_NEXT_ACTION_MODES.has(rawMode)) continue;

    const rawTitle = String(entry.title || '').replace(/\s+/g, ' ').trim();
    const rawReason = String(entry.reason || '').replace(/\s+/g, ' ').trim();
    const rawPrompt = String(entry.prompt || '').replace(/\s+/g, ' ').trim();
    if (rawTitle.length < 2 || rawReason.length < 2 || rawPrompt.length < 6) continue;

    const rawIcon = String(entry.icon || '').trim().toLowerCase();
    const rawId = String(entry.id || '').trim();
    const rawCategory = String(entry.category || '').trim().toLowerCase();

    if (forbidReply) {
      const checkText = `${rawId} ${rawTitle} ${rawReason} ${rawPrompt}`;
      if (REPLY_ACTION_FORBIDDEN_RE.test(checkText) || rawIcon === 'mail') {
        continue;
      }
    }

    const title = truncateText(rawTitle, 16);
    const titleKey = title.toLowerCase();
    if (seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);

    let category = VALID_NEXT_ACTION_CATEGORIES.has(rawCategory)
      ? rawCategory
      : expectedCategory || 'general_mail';
    if (forbidReply && category === 'human_email') {
      category = expectedCategory || 'general_mail';
    }

    const icon = VALID_NEXT_ACTION_ICONS.has(rawIcon)
      ? rawIcon
      : defaultIconForNextAction(category, rawMode);

    let id = rawId
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36);
    if (!id || seenIds.has(id)) {
      id = `action_${i + 1}`;
      while (seenIds.has(id)) {
        id = `${id}_${cleaned.length + 1}`;
      }
    }
    seenIds.add(id);

    const rawSource = String(entry.source || '').trim().toLowerCase();
    const source = forceSource || (VALID_NEXT_ACTION_SOURCES.has(rawSource) ? rawSource : defaultSource);

    cleaned.push({
      id,
      mode: rawMode,
      category,
      icon,
      title,
      reason: truncateText(rawReason, 45),
      prompt: rawPrompt.slice(0, 600),
      source,
    });
  }

  if (cleaned.length < 2) {
    return safeFallback;
  }

  return cleaned;
}
