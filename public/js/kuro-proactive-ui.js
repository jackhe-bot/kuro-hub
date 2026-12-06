/**
 * Kuro Hub — 小黑主动中枢 (Dot-Style Proactive Personal Assistant) Frontend UI
 *
 * Exports 4 self-contained mountable widgets following Apple iOS Liquid Glass design & strict CSP:
 *  1. mountHomeBriefingCard(containerEl, { onAskAssistant, onOpenBrain, toast })
 *  2. mountAssistantBrainPane(containerEl, { roleId, roleName, toast, onCountChange })
 *  3. mountProactiveSettingsSection(containerEl, { toast })
 *  4. mountRoleMemoryPanel(containerEl, { roleId, roleName, toast })
 */

import { apiGet, apiPost, apiPatch, apiPut, apiDelete } from './api.js';
import { esc, fmtRelative, fmtDate, toast as defaultToast } from './components.js';

/* ============================================================================
 * 0. Constants, Metadata & Inline Lucide-Style SVGs (Zero External CDN)
 * ============================================================================ */

const SOURCE_OPTIONS = [
  { key: 'chat', label: '对话', desc: '对话结束静默 5 分钟后提炼稳定记忆与待跟进' },
  { key: 'notes', label: '随手记', desc: '新增笔记异步感知，硬规则跳过 #密钥 敏感条目' },
  { key: 'ledger', label: '记账', desc: '大额单笔触发提醒，晚报自动汇总当日收支' },
  { key: 'gmail', label: 'Gmail', desc: '低频筛查未读重要邮件，无新邮件零 Token 消耗' },
  { key: 'infra', label: '基础设施', desc: 'PVE / VPS / WAF / NAS 状态异常变更感知' },
];

const SOURCE_MAP = Object.fromEntries(SOURCE_OPTIONS.map((s) => [s.key, s]));

const NOTIFY_LEVELS = [
  { key: 'digest_only', label: '仅进简报', tone: 'neutral' },
  { key: 'proactive_chat', label: '主动私聊', tone: 'accent' },
  { key: 'proposal', label: '生成提案', tone: 'indigo' },
];
const NOTIFY_MAP = Object.fromEntries(NOTIFY_LEVELS.map((n) => [n.key, n]));

const PRIORITIES = [
  { key: 'high', label: '高优', tone: 'danger' },
  { key: 'normal', label: '普通', tone: 'neutral' },
  { key: 'low', label: '低优', tone: 'neutral' },
];
const PRIORITY_MAP = Object.fromEntries(PRIORITIES.map((p) => [p.key, p]));

const TRIAGE_LEVELS = [
  { key: 'action_required', label: '必须处理', dot: '🔴', tone: 'danger', cls: 'action' },
  { key: 'alert', label: '告警', dot: '🟠', tone: 'warn', cls: 'alert' },
  { key: 'notice', label: '通知', dot: '🔵', tone: 'accent', cls: 'notice' },
];
const TRIAGE_MAP = Object.fromEntries(TRIAGE_LEVELS.map((t) => [t.key, t]));

const MEMORY_CATEGORIES = [
  { key: 'preference', label: '偏好', tone: 'accent' },
  { key: 'fact', label: '事实', tone: 'teal' },
  { key: 'project', label: '项目', tone: 'indigo' },
  { key: 'routine', label: '习惯', tone: 'ok' },
];
const MEMORY_CAT_MAP = Object.fromEntries(MEMORY_CATEGORIES.map((c) => [c.key, c]));

const BRIEFING_KIND_LABEL = {
  morning: '早报',
  evening: '晚报',
  manual: '最新',
};

const PROPOSAL_ACTION_LABEL = {
  gmail_send_email: '发送邮件',
  send_email: '发送邮件',
  gmail_reply: '回复邮件',
  gmail_modify: '整理邮件',
  adopt_concern: '采纳关注项',
  add_concern: '采纳关注项',
  dispatch_agent: '派发子角色',
  run_task: '执行任务',
};

const SETTINGS_SOURCES = [
  { key: 'chat', title: '对话记忆提炼', hint: '读取对话提炼长期记忆' },
  { key: 'notes', title: '随手记', hint: '读取随手记（自动跳过 #密钥）' },
  { key: 'ledger', title: '记账', hint: '读取记账流水' },
  { key: 'gmail', title: 'Gmail', hint: '定期检查未读邮件' },
  { key: 'infra', title: '家庭基础设施', hint: '读取 PVE / VPS / WAF / NAS 状态' },
];

const FOCUS_INSPIRATION_CHIPS = [
  {
    label: '+ 账号安全提醒',
    line: '- 重点盯紧：Google / GitHub 安全提醒、异常登录或 Token 变更',
  },
  {
    label: '+ 账单与续费',
    line: '- 重点盯紧：域名、VPS、云服务到期续费与账单发票',
  },
  {
    label: '+ 忽略 CI 与推广',
    line: '- 直接忽略：GitHub Actions 测试失败通知与营销推广邮件',
  },
  {
    label: '+ 基础设施真宕机',
    line: '- 重点盯紧：PVE、NAS、反代节点真实掉线或持续 502，忽略偶发 401',
  },
  {
    label: '+ 记账与待办跟进',
    line: '- 重点盯紧：单笔大额支出异常、随手记里带截止日期的待办',
  },
];

const FOCUS_MEMO_PLACEHOLDER = [
  '用大白话写下你想让小黑重点盯什么、忽略什么，随时修改保存即生效：',
  '- 重点盯紧：Google/GitHub 安全提醒、域名与服务器续费账单、NAS 或主机掉线',
  '- 直接忽略：GitHub Actions 测试失败通知、各类营销推广邮件',
  '- 近期关注：家庭网络异常 502、单笔大额记账提醒',
].join('\n');

const FALLBACK_CONCERN_TEMPLATES = [
  {
    title: '域名与服务器续费账单',
    criteria: '关注域名到期、VPS/云服务器续费通知、自动扣费预警以及超过 300 元的账单提醒。',
    sources: ['gmail', 'ledger'],
    notifyLevel: 'proactive_chat',
    priority: 'high',
  },
  {
    title: '重要邮件与待回复事项',
    criteria: '识别需要人工回复的重要往来邮件、账单发票或紧急通知，必要时先准备好草稿提案。',
    sources: ['gmail'],
    notifyLevel: 'proposal',
    priority: 'high',
  },
  {
    title: '家庭基础设施与安全告警',
    criteria: '盯紧 PVE 节点离线、NAS 磁盘告警、VPS 不可达及 WAF 高危攻击事件，仅在状态变化时提醒。',
    sources: ['infra'],
    notifyLevel: 'proactive_chat',
    priority: 'high',
  },
  {
    title: '长期个人项目推进',
    criteria: '追踪对话和随手记中提到的长期项目里程碑、搁置超过 3 天的待办与后续跟进计划。',
    sources: ['chat', 'notes'],
    notifyLevel: 'digest_only',
    priority: 'normal',
  },
];

const AUTO_FOLD_DAY_PRESETS = [3, 7, 14, 30];

const DEFAULT_CONFIG = {
  enabled: true,
  focusInstructions: '',
  morningBriefTime: '08:30',
  eveningBriefTime: '22:00',
  dndStart: '23:00',
  dndEnd: '08:00',
  triageModelPolicy: 'free_first',
  customTriageModel: '',
  gmailPollMinutes: 60,
  ledgerAlertAmount: 500,
  maxProactivePerHour: 3,
  sources: {
    chat: true,
    notes: true,
    ledger: true,
    gmail: true,
    infra: true,
  },
  assistantAutoFoldEnabled: true,
  assistantAutoFoldDays: 7,
  lastAutoFoldAt: '',
  lastAutoFoldDate: '',
  lastAutoFoldSummary: null,
};

function svgIcon(name, size = 14, extraClass = '') {
  const cls = extraClass ? `kp-svg ${extraClass}` : 'kp-svg';
  const common = `class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
  switch (name) {
    case 'refresh':
      return `<svg ${common}><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`;
    case 'sparkles':
      return `<svg ${common}><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>`;
    case 'chevron-down':
      return `<svg ${common}><path d="m6 9 6 6 6-6"/></svg>`;
    case 'arrow-up-right':
      return `<svg ${common}><path d="M7 7h10v10"/><path d="M7 17 17 7"/></svg>`;
    case 'plus':
      return `<svg ${common}><path d="M12 5v14"/><path d="M5 12h14"/></svg>`;
    case 'check':
      return `<svg ${common}><path d="M20 6 9 17l-5-5"/></svg>`;
    case 'edit':
      return `<svg ${common}><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
    case 'trash':
      return `<svg ${common}><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
    case 'pin':
      return `<svg ${common}><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
    case 'clock':
      return `<svg ${common}><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;
    case 'mail':
      return `<svg ${common}><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>`;
    case 'alert':
      return `<svg ${common}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
    case 'search':
      return `<svg ${common}><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`;
    case 'radar':
      return `<svg ${common}><path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67"/><path d="M12 18h.01"/><path d="M17.99 11.66A6 6 0 0 1 15.77 16.67"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/></svg>`;
    case 'x':
      return `<svg ${common}><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
    case 'layers':
      return `<svg ${common}><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 12.5-8.97 4.08a2 2 0 0 1-1.66 0L2 12.5"/><path d="m22 17.5-8.97 4.08a2 2 0 0 1-1.66 0L2 17.5"/></svg>`;
    case 'send':
      return `<svg ${common}><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>`;
    case 'lock':
      return `<svg ${common}><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
    case 'unlock':
      return `<svg ${common}><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
    case 'globe':
      return `<svg ${common}><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`;
    case 'user':
      return `<svg ${common}><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
    case 'book':
      return `<svg ${common}><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/></svg>`;
    case 'calendar':
      return `<svg ${common}><rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>`;
    case 'archive':
      return `<svg ${common}><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>`;
    default:
      return `<svg ${common}><circle cx="12" cy="12" r="9"/></svg>`;
  }
}

/* ============================================================================
 * 1. Defensive Normalizers & Time Helpers
 * ============================================================================ */

function parseMaybeJson(val, fallback) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function normalizeConcern(raw = {}) {
  const sourcesRaw = parseMaybeJson(raw.sources ?? raw.sources_json, []);
  return {
    id: String(raw.id ?? ''),
    title: String(raw.title ?? '').trim(),
    criteria: String(raw.criteria ?? '').trim(),
    sources: Array.isArray(sourcesRaw) ? sourcesRaw.filter(Boolean) : [],
    notifyLevel: raw.notifyLevel || raw.notify_level || 'digest_only',
    priority: raw.priority || 'normal',
    cooldownMinutes: Number(raw.cooldownMinutes ?? raw.cooldown_minutes ?? 360) || 360,
    enabled: Boolean(raw.enabled !== undefined ? raw.enabled : true),
    lastHitAt: raw.lastHitAt ?? raw.last_hit_at ?? null,
    hitCount: Number(raw.hitCount ?? raw.hit_count ?? 0) || 0,
  };
}

function normalizeMemory(raw = {}) {
  const rawRoleId = String(raw.roleId ?? raw.role_id ?? '').trim();
  const rawScope = String(raw.scope ?? '').trim().toLowerCase();
  const scope = rawScope === 'global' || rawScope === 'role'
    ? rawScope
    : rawRoleId
      ? 'role'
      : 'global';
  return {
    id: String(raw.id ?? ''),
    category: raw.category || 'fact',
    content: String(raw.content ?? '').trim(),
    scope,
    roleId: scope === 'global' ? '' : rawRoleId,
    confidence: Number(raw.confidence ?? 0.8),
    pinned: Boolean(raw.pinned),
    status: raw.status || 'active',
    sourceType: raw.sourceType || raw.source_type || 'auto',
    updatedAt: raw.updatedAt ?? raw.updated_at ?? raw.createdAt ?? raw.created_at ?? null,
  };
}

function normalizeMemoryProfile(raw, fallbackRoleId = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    roleId: String(src.roleId ?? src.role_id ?? fallbackRoleId ?? ''),
    summaryMd: String(src.summaryMd ?? src.summary_md ?? ''),
    locked: Boolean(src.locked),
    sourceMemoryCount: Number(src.sourceMemoryCount ?? src.source_memory_count ?? 0) || 0,
    lastConsolidatedAt: src.lastConsolidatedAt ?? src.last_consolidated_at ?? null,
    updatedAt: src.updatedAt ?? src.updated_at ?? null,
    activeMemoryCount: Number(src.activeMemoryCount ?? src.active_memory_count ?? 0) || 0,
  };
}

function formatInlineMd(escapedText) {
  return escapedText
    .replace(/`([^`]+)`/g, '<code class="kp-md-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function renderSummaryMarkdownHtml(md) {
  const text = String(md || '').trim();
  if (!text) return '';
  const lines = text.split(/\r?\n/);
  const parts = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      parts.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      closeList();
      parts.push(`<div class="kp-md-h">${formatInlineMd(esc(headingMatch[2].trim()))}</div>`);
      continue;
    }
    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      if (listType !== 'ul') {
        closeList();
        listType = 'ul';
        parts.push('<ul class="kp-md-list">');
      }
      parts.push(`<li>${formatInlineMd(esc(bulletMatch[1].trim()))}</li>`);
      continue;
    }
    const numMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (numMatch) {
      if (listType !== 'ol') {
        closeList();
        listType = 'ol';
        parts.push('<ol class="kp-md-list is-ordered">');
      }
      parts.push(`<li>${formatInlineMd(esc(numMatch[1].trim()))}</li>`);
      continue;
    }
    closeList();
    parts.push(`<p class="kp-md-p">${formatInlineMd(esc(line))}</p>`);
  }
  closeList();
  return `<div class="kp-md-body">${parts.join('')}</div>`;
}

function normalizeLoopTriageLevel(raw = {}, computedStatus = null) {
  const explicit = String(raw.triageLevel ?? raw.triage_level ?? '').trim().toLowerCase();
  if (explicit === 'action_required' || explicit === 'alert' || explicit === 'notice') {
    return explicit;
  }
  const status = computedStatus || raw.status || 'open';
  const priority = String(raw.priority || 'normal').trim().toLowerCase();
  if (status === 'due' || priority === 'high') return 'action_required';
  if (priority === 'low') return 'notice';
  return 'alert';
}

function normalizeOpenLoop(raw = {}) {
  const dueAt = raw.dueAt ?? raw.due_at ?? null;
  let status = raw.status || 'open';
  if (status === 'open' && dueAt) {
    const t = new Date(dueAt).getTime();
    if (Number.isFinite(t) && t <= Date.now()) {
      status = 'due';
    }
  }
  const triageLevel = normalizeLoopTriageLevel(raw, status);
  return {
    id: String(raw.id ?? ''),
    title: String(raw.title ?? '').trim(),
    detail: String(raw.detail ?? '').trim(),
    status,
    priority: raw.priority || 'normal',
    triageLevel,
    dueAt,
    sourceType: raw.sourceType || raw.source_type || 'manual',
    snoozeCount: Number(raw.snoozeCount ?? raw.snooze_count ?? 0) || 0,
  };
}

function normalizeBriefing(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sectionsRaw = parseMaybeJson(raw.sections ?? raw.sections_json, []);
  const sourceStatusRaw = parseMaybeJson(raw.sourceStatus ?? raw.source_status ?? raw.source_status_json, {});
  return {
    id: String(raw.id ?? ''),
    kind: raw.kind || 'manual',
    title: String(raw.title ?? '').trim(),
    headline: String(raw.headline ?? '').trim(),
    sections: Array.isArray(sectionsRaw) ? sectionsRaw : [],
    sourceStatus: sourceStatusRaw && typeof sourceStatusRaw === 'object' ? sourceStatusRaw : {},
    status: raw.status || 'ready',
    modelUsed: raw.modelUsed ?? raw.model_used ?? '',
    createdAt: raw.createdAt ?? raw.created_at ?? null,
  };
}

function normalizeProposal(raw = {}) {
  const payload = parseMaybeJson(raw.payload ?? raw.payload_json, {});
  return {
    id: String(raw.id ?? ''),
    kind: raw.kind || 'action',
    title: String(raw.title ?? '').trim() || '待确认提案',
    summary: String(raw.summary ?? '').trim(),
    actionType: raw.actionType || raw.action_type || raw.kind || '',
    payload: payload && typeof payload === 'object' ? payload : {},
    status: raw.status || 'pending',
    errorText: String(raw.errorText ?? raw.error_text ?? '').trim(),
    expiresAt: raw.expiresAt ?? raw.expires_at ?? null,
    createdAt: raw.createdAt ?? raw.created_at ?? null,
  };
}

function normalizeAutoFoldSummary(src = {}) {
  const rawSummary = parseMaybeJson(
    src.lastAutoFoldResult ?? src.last_auto_fold_result ?? src.lastAutoFoldSummary ?? src.last_auto_fold_summary,
    null
  );
  if (typeof rawSummary === 'string' && rawSummary.trim()) {
    return { text: rawSummary.trim() };
  }
  const obj = rawSummary && typeof rawSummary === 'object' ? rawSummary : {};
  const foldedDays = Number(
    obj.foldedDays ??
      obj.daysFolded ??
      obj.foldedDatesCount ??
      (Array.isArray(obj.foldedDates) ? obj.foldedDates.length : undefined) ??
      src.lastAutoFoldDays ??
      src.last_auto_fold_days
  );
  const foldedMessages = Number(
    obj.foldedMessages ??
      obj.foldedMessageCount ??
      obj.messagesFolded ??
      obj.archivedMessages ??
      src.lastAutoFoldMessages ??
      src.last_auto_fold_messages
  );
  const memoryExtractedCount = Number(
    obj.memoriesExtracted ??
      obj.memoryExtractedCount ??
      obj.extractedMemories ??
      obj.memoryCount ??
      src.lastAutoFoldMemories ??
      src.last_auto_fold_memories
  );
  const hasCounts =
    Number.isFinite(foldedDays) || Number.isFinite(foldedMessages) || Number.isFinite(memoryExtractedCount);
  if (!hasCounts) return null;
  return {
    foldedDays: Number.isFinite(foldedDays) ? Math.max(0, Math.round(foldedDays)) : 0,
    foldedMessages: Number.isFinite(foldedMessages) ? Math.max(0, Math.round(foldedMessages)) : 0,
    memoryExtractedCount: Number.isFinite(memoryExtractedCount) ? Math.max(0, Math.round(memoryExtractedCount)) : 0,
  };
}

function formatAutoFoldStatusLine(cfg) {
  const at = String(cfg?.lastAutoFoldAt || '').trim();
  const dateOnly = String(cfg?.lastAutoFoldDate || '').trim();
  const summary = cfg?.lastAutoFoldSummary || null;
  if (!at && !dateOnly) {
    return '尚未执行过超期折叠';
  }
  const timePart = at ? fmtDate(at) : dateOnly;
  let detailPart = '';
  if (summary && typeof summary === 'object') {
    if (summary.text) {
      detailPart = summary.text;
    } else if ((summary.foldedDays ?? 0) > 0 || (summary.foldedMessages ?? 0) > 0) {
      const parts = [];
      parts.push(`归档 ${summary.foldedDays ?? 0} 天 / ${summary.foldedMessages ?? 0} 条消息`);
      if (Number.isFinite(summary.memoryExtractedCount)) {
        parts.push(`提炼 ${summary.memoryExtractedCount} 条记忆`);
      }
      detailPart = parts.join('，');
    } else {
      detailPart = '无超期消息需归档';
    }
  }
  if (timePart && detailPart) {
    return `上次自动折叠：${timePart} · ${detailPart}`;
  }
  if (timePart) {
    return `上次自动折叠：${timePart}`;
  }
  return `上次自动折叠：${detailPart}`;
}

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawSources = src.sources && typeof src.sources === 'object' ? src.sources : {};
  const rawFocus = src.focusInstructions ?? src.focus_instructions ?? DEFAULT_CONFIG.focusInstructions;
  const rawFoldEnabled = src.assistantAutoFoldEnabled ?? src.assistant_auto_fold_enabled;
  const rawFoldDays = Number(src.assistantAutoFoldDays ?? src.assistant_auto_fold_days ?? DEFAULT_CONFIG.assistantAutoFoldDays);
  const assistantAutoFoldDays = Number.isFinite(rawFoldDays)
    ? Math.min(30, Math.max(1, Math.round(rawFoldDays)))
    : DEFAULT_CONFIG.assistantAutoFoldDays;
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_CONFIG.enabled,
    focusInstructions: typeof rawFocus === 'string' ? rawFocus.slice(0, 4000) : String(rawFocus ?? '').slice(0, 4000),
    morningBriefTime: String(src.morningBriefTime ?? src.morning_brief_time ?? DEFAULT_CONFIG.morningBriefTime),
    eveningBriefTime: String(src.eveningBriefTime ?? src.evening_brief_time ?? DEFAULT_CONFIG.eveningBriefTime),
    dndStart: String(src.dndStart ?? src.dnd_start ?? DEFAULT_CONFIG.dndStart),
    dndEnd: String(src.dndEnd ?? src.dnd_end ?? DEFAULT_CONFIG.dndEnd),
    triageModelPolicy: src.triageModelPolicy ?? src.triage_model_policy ?? DEFAULT_CONFIG.triageModelPolicy,
    customTriageModel: String(src.customTriageModel ?? src.custom_triage_model ?? ''),
    gmailPollMinutes: Number(src.gmailPollMinutes ?? src.gmail_poll_minutes ?? DEFAULT_CONFIG.gmailPollMinutes) || 60,
    ledgerAlertAmount: Number(src.ledgerAlertAmount ?? src.ledger_alert_amount ?? DEFAULT_CONFIG.ledgerAlertAmount),
    maxProactivePerHour: Number(src.maxProactivePerHour ?? src.max_proactive_per_hour ?? DEFAULT_CONFIG.maxProactivePerHour) || 3,
    sources: {
      chat: rawSources.chat !== undefined ? Boolean(rawSources.chat) : true,
      notes: rawSources.notes !== undefined ? Boolean(rawSources.notes) : true,
      ledger: rawSources.ledger !== undefined ? Boolean(rawSources.ledger) : true,
      gmail: rawSources.gmail !== undefined ? Boolean(rawSources.gmail) : true,
      infra: rawSources.infra !== undefined ? Boolean(rawSources.infra) : true,
    },
    assistantAutoFoldEnabled: rawFoldEnabled !== undefined ? Boolean(rawFoldEnabled) : DEFAULT_CONFIG.assistantAutoFoldEnabled,
    assistantAutoFoldDays,
    lastAutoFoldAt: String(src.lastAutoFoldAt ?? src.last_auto_fold_at ?? '').trim(),
    lastAutoFoldDate: String(src.lastAutoFoldDate ?? src.last_auto_fold_date ?? '').trim(),
    lastAutoFoldSummary: normalizeAutoFoldSummary(src),
  };
}

function isValidTimeHHMM(str) {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(str || '').trim());
}

function parseMinutesOfDay(hhmm) {
  if (!isValidTimeHHMM(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function isCurrentlyInDnd(dndStart, dndEnd) {
  const s = parseMinutesOfDay(dndStart);
  const e = parseMinutesOfDay(dndEnd);
  if (s === null || e === null || s === e) return false;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  if (s < e) return cur >= s && cur < e;
  // Wraps across midnight, e.g. 23:00 -> 08:00
  return cur >= s || cur < e;
}

function computeSnoozeIso(preset) {
  const now = new Date();
  const target = new Date(now);
  if (preset === 'tomorrow') {
    target.setDate(target.getDate() + 1);
    target.setHours(9, 0, 0, 0);
  } else if (preset === '3days') {
    target.setDate(target.getDate() + 3);
    target.setHours(9, 0, 0, 0);
  } else if (preset === 'next_monday') {
    const day = target.getDay(); // 0=Sun..6=Sat
    const daysUntilMon = day === 0 ? 1 : 8 - day;
    target.setDate(target.getDate() + daysUntilMon);
    target.setHours(9, 0, 0, 0);
  }
  return target.toISOString();
}

function isEmailProposal(proposal) {
  const act = String(proposal.actionType || '').toLowerCase();
  const p = proposal.payload || {};
  return (
    act.includes('email') ||
    act.includes('gmail_send') ||
    act.includes('gmail_reply') ||
    ('to' in p && ('subject' in p || 'body' in p))
  );
}

function isConcernProposal(proposal) {
  const act = String(proposal.actionType || '').toLowerCase();
  const p = proposal.payload || {};
  return act.includes('concern') || ('title' in p && 'criteria' in p);
}

function isEditableProposal(proposal) {
  return isEmailProposal(proposal) || isConcernProposal(proposal);
}

function renderProposalPreviewHtml(proposal) {
  const p = proposal.payload || {};
  if (isEmailProposal(proposal)) {
    return `
      <div class="kp-proposal-preview">
        ${p.to ? `<div class="kp-proposal-kv"><span class="kp-proposal-k">收件人</span><span class="kp-proposal-v">${esc(p.to)}</span></div>` : ''}
        ${p.subject ? `<div class="kp-proposal-kv"><span class="kp-proposal-k">主题</span><span class="kp-proposal-v">${esc(p.subject)}</span></div>` : ''}
        ${p.body ? `<div class="kp-proposal-kv"><span class="kp-proposal-k">正文</span><span class="kp-proposal-v is-clamp">${esc(p.body)}</span></div>` : ''}
      </div>
    `;
  }
  if (isConcernProposal(proposal)) {
    return `
      <div class="kp-proposal-preview">
        ${p.title ? `<div class="kp-proposal-kv"><span class="kp-proposal-k">关注主题</span><span class="kp-proposal-v">${esc(p.title)}</span></div>` : ''}
        ${p.criteria ? `<div class="kp-proposal-kv"><span class="kp-proposal-k">规则</span><span class="kp-proposal-v is-clamp">${esc(p.criteria)}</span></div>` : ''}
      </div>
    `;
  }
  const entries = Object.entries(p)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '' && typeof v !== 'object')
    .slice(0, 3);
  if (!entries.length) return '';
  return `
    <div class="kp-proposal-preview">
      ${entries
        .map(
          ([k, v]) =>
            `<div class="kp-proposal-kv"><span class="kp-proposal-k">${esc(k)}</span><span class="kp-proposal-v is-clamp">${esc(String(v))}</span></div>`
        )
        .join('')}
    </div>
  `;
}

function renderProposalCardHtml(proposal, { busy, editing, editDraft, editError, compact = false }) {
  const isPending = proposal.status === 'pending';
  const isFailed = proposal.status === 'failed';
  const isExecuting = busy || proposal.status === 'executing';
  const isExecuted = proposal.status === 'executed';
  const isMuted = proposal.status === 'dismissed' || proposal.status === 'expired';
  const actionLabel = PROPOSAL_ACTION_LABEL[proposal.actionType] || proposal.actionType || '待确认动作';
  const iconName = isEmailProposal(proposal) ? 'mail' : isConcernProposal(proposal) ? 'sparkles' : 'send';

  const rowCls = [
    'kp-proposal-row',
    isFailed ? 'is-failed' : '',
    isExecuted ? 'is-done' : '',
    isMuted ? 'is-muted' : '',
  ]
    .filter(Boolean)
    .join(' ');

  let editorHtml = '';
  if (editing && (isPending || isFailed)) {
    if (isEmailProposal(proposal)) {
      const draft = editDraft || proposal.payload || {};
      editorHtml = `
        <div class="kp-proposal-editor" data-kp-proposal-editor="${esc(proposal.id)}">
          <div class="kp-field">
            <label class="kp-label">收件人</label>
            <input class="kp-input" type="text" data-kp-pe-field="to" value="${esc(draft.to || '')}" placeholder="recipient@example.com" />
          </div>
          <div class="kp-field">
            <label class="kp-label">邮件主题</label>
            <input class="kp-input" type="text" data-kp-pe-field="subject" value="${esc(draft.subject || '')}" placeholder="请输入邮件主题" />
          </div>
          <div class="kp-field">
            <label class="kp-label">邮件正文</label>
            <textarea class="kp-textarea" rows="3" data-kp-pe-field="body" placeholder="请输入邮件正文">${esc(draft.body || '')}</textarea>
          </div>
          ${editError ? `<div class="kp-err-text">${esc(editError)}</div>` : ''}
          <div class="kp-form-actions">
            <button type="button" class="kp-btn is-sm is-ghost" data-kp-action="cancel-edit-proposal" data-id="${esc(proposal.id)}" ${isExecuting ? 'disabled' : ''}>取消</button>
            <button type="button" class="kp-btn is-sm is-primary" data-kp-action="confirm-edit-proposal" data-id="${esc(proposal.id)}" ${isExecuting ? 'disabled' : ''}>
              ${isExecuting ? `${svgIcon('refresh', 12, 'kp-spin')} 执行中…` : `${svgIcon('check', 12)} 保存并执行`}
            </button>
          </div>
        </div>
      `;
    } else if (isConcernProposal(proposal)) {
      const draft = editDraft || proposal.payload || {};
      editorHtml = `
        <div class="kp-proposal-editor" data-kp-proposal-editor="${esc(proposal.id)}">
          <div class="kp-field">
            <label class="kp-label">关注主题</label>
            <input class="kp-input" type="text" data-kp-pe-field="title" value="${esc(draft.title || '')}" />
          </div>
          <div class="kp-field">
            <label class="kp-label">关注规则</label>
            <textarea class="kp-textarea" rows="2" data-kp-pe-field="criteria">${esc(draft.criteria || '')}</textarea>
          </div>
          ${editError ? `<div class="kp-err-text">${esc(editError)}</div>` : ''}
          <div class="kp-form-actions">
            <button type="button" class="kp-btn is-sm is-ghost" data-kp-action="cancel-edit-proposal" data-id="${esc(proposal.id)}" ${isExecuting ? 'disabled' : ''}>取消</button>
            <button type="button" class="kp-btn is-sm is-primary" data-kp-action="confirm-edit-proposal" data-id="${esc(proposal.id)}" ${isExecuting ? 'disabled' : ''}>
              ${isExecuting ? `${svgIcon('refresh', 12, 'kp-spin')} 执行中…` : `${svgIcon('check', 12)} 采纳并执行`}
            </button>
          </div>
        </div>
      `;
    }
  }

  let statusBadge = '';
  if (isExecuted) statusBadge = `<span class="kp-pill is-sm is-ok">已执行</span>`;
  else if (isFailed) statusBadge = `<span class="kp-pill is-sm is-danger">执行失败</span>`;
  else if (proposal.status === 'dismissed') statusBadge = `<span class="kp-pill is-sm is-neutral">已忽略</span>`;
  else if (proposal.status === 'expired') statusBadge = `<span class="kp-pill is-sm is-neutral">已过期</span>`;
  else statusBadge = `<span class="kp-pill is-sm is-accent">${esc(actionLabel)}</span>`;

  const canAct = isPending || isFailed;
  const editable = canAct && isEditableProposal(proposal);

  return `
    <div class="${rowCls}" data-kp-proposal-id="${esc(proposal.id)}">
      <div class="kp-proposal-top">
        <div class="kp-proposal-title-wrap">
          ${compact ? '' : `<div class="kp-proposal-icon">${svgIcon(iconName, 14)}</div>`}
          <div style="min-width:0;flex:1;">
            <p class="kp-proposal-title">${esc(proposal.title)}</p>
            ${proposal.summary ? `<div class="kp-proposal-sub">${esc(proposal.summary)}</div>` : ''}
          </div>
        </div>
        ${statusBadge}
      </div>
      ${!editing ? renderProposalPreviewHtml(proposal) : ''}
      ${isFailed && proposal.errorText ? `<div class="kp-warn-bar">${svgIcon('alert', 13)}<span>${esc(proposal.errorText)}</span></div>` : ''}
      ${editorHtml}
      ${
        canAct && !editing
          ? `
        <div class="kp-proposal-actions">
          ${proposal.expiresAt ? `<span class="kp-item-stat" style="margin-right:auto;">有效期 ${esc(fmtRelative(proposal.expiresAt))}</span>` : ''}
          <button type="button" class="kp-btn is-sm is-ghost" data-kp-action="dismiss-proposal" data-id="${esc(proposal.id)}" ${isExecuting ? 'disabled' : ''}>忽略</button>
          ${
            editable
              ? `<button type="button" class="kp-btn is-sm" data-kp-action="edit-proposal" data-id="${esc(proposal.id)}" ${isExecuting ? 'disabled' : ''}>${compact ? '编辑' : '编辑并确认'}</button>`
              : ''
          }
          <button type="button" class="kp-btn is-sm is-primary" data-kp-action="approve-proposal" data-id="${esc(proposal.id)}" data-retry="${isFailed ? '1' : '0'}" ${isExecuting ? 'disabled' : ''}>
            ${
              isExecuting
                ? `${svgIcon('refresh', 12, 'kp-spin')} 执行中…`
                : `${svgIcon('check', 12)} ${isFailed ? '重试执行' : '确认执行'}`
            }
          </button>
        </div>
      `
          : ''
      }
    </div>
  `;
}

function validateEditedProposal(proposal, editedPayload) {
  if (isEmailProposal(proposal)) {
    const to = String(editedPayload.to || '').trim();
    const subject = String(editedPayload.subject || '').trim();
    const body = String(editedPayload.body || '').trim();
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const recipients = to
      .split(/[,;，；]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!recipients.length || recipients.some((r) => !emailRe.test(r)) || to.length > 256) {
      return '请输入有效的收件人邮箱（多个邮箱可用逗号分隔）';
    }
    if (!subject || subject.length > 200) {
      return '邮件主题不能为空且不超过 200 字';
    }
    if (!body || body.length > 20000) {
      return '邮件正文不能为空';
    }
    return '';
  }
  if (isConcernProposal(proposal)) {
    const title = String(editedPayload.title || '').trim();
    const criteria = String(editedPayload.criteria || '').trim();
    if (title.length < 2 || title.length > 60) return '关注主题须为 2–60 字';
    if (criteria.length < 5 || criteria.length > 500) return '关注规则须为 5–500 字';
  }
  return '';
}

function readProposalEditorValues(containerEl, proposalId, basePayload = {}) {
  const editorEl = containerEl.querySelector(`[data-kp-proposal-editor="${CSS.escape(proposalId)}"]`);
  if (!editorEl) return { ...basePayload };
  const next = { ...basePayload };
  editorEl.querySelectorAll('[data-kp-pe-field]').forEach((el) => {
    const field = el.getAttribute('data-kp-pe-field');
    if (field) next[field] = el.value;
  });
  return next;
}

/* ============================================================================
 * 2. Export 1: mountHomeBriefingCard
 * ============================================================================ */

export function mountHomeBriefingCard(containerEl, { onAskAssistant, onOpenBrain, toast } = {}) {
  if (!containerEl) return { refresh: async () => {}, destroy: () => {} };

  const notify = (msg, type = 'info') => {
    try {
      (toast || defaultToast)(msg, type);
    } catch {
      /* ignore toast failure */
    }
  };

  let destroyed = false;
  const state = {
    loading: true,
    generating: false,
    error: '',
    config: { ...DEFAULT_CONFIG },
    briefing: null,
    proposals: [],
    stats: null,
    collapsedSections: new Set(),
    busyProposals: new Set(),
    editingProposalId: null,
    editDraft: null,
    editError: '',
  };

  async function loadData({ silent = false } = {}) {
    if (destroyed) return;
    if (!silent && !state.briefing && state.proposals.length === 0) {
      state.loading = true;
      render();
    }
    state.error = '';
    try {
      const data = await apiGet('/api/assistant/brain/overview');
      if (destroyed) return;
      state.config = normalizeConfig(data?.config);
      state.briefing = normalizeBriefing(data?.latestBriefing);
      const rawProposals = Array.isArray(data?.proposals) ? data.proposals : [];
      state.proposals = rawProposals.map(normalizeProposal);
      state.stats = data?.stats || null;
      state.loading = false;
    } catch (err) {
      if (destroyed) return;
      // Fallback to direct briefing + proposals endpoints if overview is unavailable
      try {
        const [bRes, pRes] = await Promise.all([
          apiGet('/api/assistant/briefing/latest').catch(() => null),
          apiGet('/api/assistant/proposals').catch(() => null),
        ]);
        if (destroyed) return;
        if (bRes || pRes) {
          state.briefing = normalizeBriefing(bRes?.briefing || bRes);
          const list = Array.isArray(pRes?.proposals) ? pRes.proposals : Array.isArray(pRes) ? pRes : [];
          state.proposals = list.map(normalizeProposal);
          state.loading = false;
          state.error = '';
        } else {
          state.loading = false;
          state.error = err?.message || '无法连接服务获取简报，请稍后重试';
        }
      } catch (err2) {
        if (destroyed) return;
        state.loading = false;
        state.error = err2?.message || err?.message || '无法连接服务获取简报，请稍后重试';
      }
    }
    // Clear editor if target proposal is no longer actionable
    if (state.editingProposalId) {
      const target = state.proposals.find((p) => p.id === state.editingProposalId);
      if (!target || (target.status !== 'pending' && target.status !== 'failed')) {
        state.editingProposalId = null;
        state.editDraft = null;
        state.editError = '';
      } else if (
        silent &&
        document.activeElement &&
        containerEl.contains(document.activeElement) &&
        document.activeElement.closest('[data-kp-proposal-editor]')
      ) {
        // Do not interrupt active inline proposal editing during background polling refresh
        return;
      }
    }
    render();
  }

  async function generateBriefing() {
    if (state.generating || destroyed) return;
    state.generating = true;
    render();
    try {
      const res = await apiPost('/api/assistant/briefing/generate', { kind: 'manual' });
      if (destroyed) return;
      const b = normalizeBriefing(res?.briefing || res);
      if (b && (b.headline || b.sections.length || b.title)) {
        state.briefing = b;
      }
      state.error = '';
      notify('已生成最新简报', 'ok');
      await loadData({ silent: true });
    } catch (err) {
      if (destroyed) return;
      if (err?.status === 429) {
        notify(err.message || '刚刷新过简报，请 1 分钟后再试', 'warn');
      } else {
        notify(`简报生成失败：${err?.message || '请稍后重试'}`, 'danger');
      }
    } finally {
      if (!destroyed) {
        state.generating = false;
        render();
      }
    }
  }

  async function decideProposal(proposalId, { action, editedPayload, retry = false }) {
    if (!proposalId || state.busyProposals.has(proposalId) || destroyed) return;
    state.busyProposals.add(proposalId);
    render();
    try {
      const body = { action };
      if (editedPayload) body.editedPayload = editedPayload;
      if (retry) body.retry = true;
      const res = await apiPost(`/api/assistant/proposals/${encodeURIComponent(proposalId)}/decide`, body);
      if (destroyed) return;
      const updated = res?.proposal ? normalizeProposal(res.proposal) : null;
      if (updated) {
        state.proposals = state.proposals.map((p) => (p.id === proposalId ? updated : p));
      } else {
        state.proposals = state.proposals.map((p) =>
          p.id === proposalId ? { ...p, status: action === 'approve' ? 'executed' : 'dismissed' } : p
        );
      }
      if (state.editingProposalId === proposalId) {
        state.editingProposalId = null;
        state.editDraft = null;
        state.editError = '';
      }
      if (action === 'approve') {
        if (updated?.status === 'failed') {
          notify(`提案执行失败：${updated.errorText || '请检查后重试'}`, 'danger');
        } else {
          notify('提案已执行完成', 'ok');
        }
      } else {
        notify('已忽略该提案', 'info');
      }
    } catch (err) {
      if (destroyed) return;
      if (err?.status === 409) {
        notify(err.message || '该提案正在执行或已处理，正在同步最新状态', 'warn');
        await loadData({ silent: true });
      } else {
        notify(`操作失败：${err?.message || '请刷新后核对'}`, 'danger');
      }
    } finally {
      state.busyProposals.delete(proposalId);
      if (!destroyed) render();
    }
  }

  function buildDegradedPills(sourceStatus) {
    if (!sourceStatus || typeof sourceStatus !== 'object') return [];
    const pills = [];
    for (const [srcKey, val] of Object.entries(sourceStatus)) {
      const statusStr = typeof val === 'string' ? val.toLowerCase() : String(val?.status || '').toLowerCase();
      if (!statusStr || statusStr === 'ok' || statusStr === 'disabled' || statusStr === 'skipped') continue;
      const label = SOURCE_MAP[srcKey]?.label || srcKey;
      const reason =
        statusStr === 'timeout'
          ? '同步超时'
          : statusStr === 'offline'
            ? '当前离线'
            : typeof val === 'object' && val?.message
              ? val.message
              : '同步异常';
      pills.push(`${label} ${reason}`);
    }
    return pills;
  }

  function render() {
    if (destroyed) return;
    const cfg = state.config;
    const inDnd = cfg.enabled && isCurrentlyInDnd(cfg.dndStart, cfg.dndEnd);
    const dotClass = !cfg.enabled ? '' : inDnd ? 'is-dnd' : 'is-live';
    const b = state.briefing;
    const kindLabel = b ? BRIEFING_KIND_LABEL[b.kind] || '最新' : '';
    const actionableProposals = state.proposals.filter(
      (p) => p.status === 'pending' || p.status === 'failed' || p.status === 'executing'
    );
    const degraded = buildDegradedPills(b?.sourceStatus);

    let bodyHtml = '';
    if (state.loading) {
      bodyHtml = `
        <div class="kp-skel-wrap" aria-label="小黑正在为你汇总最新动态">
          <div class="kp-skel is-lg"></div>
          <div class="kp-skel is-md"></div>
          <div class="kp-skel is-sm"></div>
        </div>
      `;
    } else if (state.error && !b && !actionableProposals.length) {
      bodyHtml = `
        <div class="kp-error-bar">
          <span>${svgIcon('alert', 14)} ${esc(state.error)}</span>
          <button type="button" class="kp-btn is-sm" data-kp-action="retry-load">重试</button>
        </div>
      `;
    } else if (!b && !actionableProposals.length) {
      bodyHtml = `
        <div class="kp-empty">
          <div class="kp-empty-icon">${svgIcon('sparkles', 17)}</div>
          <p class="kp-empty-title">今天还没有生成小黑简报</p>
          <p class="kp-empty-desc">
            小黑会在每天 ${esc(cfg.morningBriefTime)} 和 ${esc(cfg.eveningBriefTime)} 自动汇总邮件、待跟进、随手记与账单、家庭服务动态。
          </p>
          <div class="kp-empty-actions">
            <button type="button" class="kp-btn is-primary" data-kp-action="generate-briefing" ${state.generating ? 'disabled' : ''}>
              ${state.generating ? `${svgIcon('refresh', 13, 'kp-spin')} 小黑整理中…` : `${svgIcon('sparkles', 13)} 立即生成今日简报`}
            </button>
            <button type="button" class="kp-btn" data-kp-action="open-brain">配置长期关注</button>
          </div>
        </div>
      `;
    } else {
      const degradedHtml = degraded.length
        ? `<div class="kp-warn-bar">${svgIcon('alert', 13)}<span>部分数据源降级：${esc(degraded.join(' · '))}（其余源正常展示）</span></div>`
        : '';

      let briefingHtml = '';
      if (b) {
        const headline = b.headline || b.title || '今天一切平稳，暂无需要你操心的新事项。';
        const sections = Array.isArray(b.sections) ? b.sections.filter((s) => s && Array.isArray(s.items) && s.items.length > 0) : [];

        const statsPills = [];
        if (state.stats) {
          if (Number(state.stats.activeConcerns) > 0) {
            statsPills.push(`<span class="kp-pill is-sm">关注 ${esc(state.stats.activeConcerns)}</span>`);
          }
          if (Number(state.stats.dueOpenLoops) > 0) {
            statsPills.push(`<span class="kp-pill is-sm is-warn">到期 ${esc(state.stats.dueOpenLoops)}</span>`);
          }
        }

        briefingHtml = `
          ${degradedHtml}
          <div class="kp-brief-headline">
            <p class="kp-brief-headline-text">${esc(headline)}</p>
            ${statsPills.length ? `<div class="kp-brief-meta-pills">${statsPills.join('')}</div>` : ''}
          </div>
          ${
            sections.length
              ? `
            <div class="kp-brief-sections">
              ${sections
                .map((sec, sIdx) => {
                  const secKey = String(sec.key || sec.title || sIdx);
                  const collapsed = state.collapsedSections.has(secKey);
                  return `
                    <div class="kp-brief-sec${collapsed ? ' is-collapsed' : ''}" data-kp-sec="${esc(secKey)}">
                      <button type="button" class="kp-brief-sec-head" data-kp-action="toggle-sec" data-sec="${esc(secKey)}" aria-expanded="${collapsed ? 'false' : 'true'}">
                        <span class="kp-brief-sec-left">
                          <span>${esc(sec.title || secKey)}</span>
                          <span class="kp-pill is-sm">${esc(sec.items.length)}</span>
                        </span>
                        <span class="kp-brief-sec-chevron">${svgIcon('chevron-down', 14)}</span>
                      </button>
                      <div class="kp-brief-sec-body">
                        ${sec.items
                          .map((item, iIdx) => {
                            const text = typeof item === 'string' ? item : String(item?.text || '');
                            const detail = typeof item === 'object' ? String(item?.detail || '') : '';
                            const source = typeof item === 'object' ? String(item?.source || '') : '';
                            const badge = typeof item === 'object' ? String(item?.badge || '') : '';
                            const srcLabel = SOURCE_MAP[source]?.label || source;
                            return `
                              <div class="kp-brief-item">
                                <div class="kp-brief-item-main">
                                  <div class="kp-brief-item-text">${esc(text)}</div>
                                  ${detail ? `<div class="kp-brief-item-detail">${esc(detail)}</div>` : ''}
                                  ${
                                    srcLabel || badge
                                      ? `<div class="kp-brief-item-tags">
                                          ${srcLabel ? `<span class="kp-pill is-sm is-neutral">${esc(srcLabel)}</span>` : ''}
                                          ${badge ? `<span class="kp-pill is-sm is-accent">${esc(badge)}</span>` : ''}
                                        </div>`
                                      : ''
                                  }
                                </div>
                                ${
                                  typeof onAskAssistant === 'function'
                                    ? `<button type="button" class="kp-ask-btn" data-kp-action="ask-item" data-sec-idx="${sIdx}" data-item-idx="${iIdx}">追问小黑</button>`
                                    : ''
                                }
                              </div>
                            `;
                          })
                          .join('')}
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
              : ''
          }
        `;
      }

      const proposalsHtml = actionableProposals.length
        ? `
          <div class="kp-proposals-block">
            <div class="kp-proposals-head">
              <span class="kp-proposals-title">
                ${svgIcon('layers', 14)}
                <span>待确认提案</span>
                <span class="kp-pill is-sm is-accent">${esc(actionableProposals.length)}</span>
              </span>
              <span class="kp-item-stat">L2 边界 · 需你拍板后执行</span>
            </div>
            <div class="kp-proposal-list">
              ${actionableProposals
                .map((p) =>
                  renderProposalCardHtml(p, {
                    busy: state.busyProposals.has(p.id),
                    editing: state.editingProposalId === p.id,
                    editDraft: state.editingProposalId === p.id ? state.editDraft : null,
                    editError: state.editingProposalId === p.id ? state.editError : '',
                    compact: false,
                  })
                )
                .join('')}
            </div>
          </div>
        `
        : '';

      bodyHtml = `${briefingHtml}${proposalsHtml}`;
    }

    containerEl.innerHTML = `
      <section class="kp-root kp-card kp-home-card" aria-label="小黑简报与待确认提案">
        <header class="kp-home-head">
          <div class="kp-home-title-group">
            <span class="kp-dot ${dotClass}" title="${!cfg.enabled ? '主动模式已关闭' : inDnd ? '夜间静默中' : '主动运行中'}"></span>
            <h3 class="kp-home-title">小黑简报 &amp; 待确认提案</h3>
            ${kindLabel ? `<span class="kp-pill is-sm is-accent">${esc(kindLabel)}</span>` : ''}
            ${b?.createdAt ? `<span class="kp-home-time" title="${esc(fmtDate(b.createdAt))}">${esc(fmtRelative(b.createdAt))}</span>` : ''}
          </div>
          <div class="kp-home-actions">
            <button type="button" class="kp-btn is-sm" data-kp-action="generate-briefing" ${state.generating ? 'disabled' : ''}>
              ${svgIcon('refresh', 12, state.generating ? 'kp-spin' : '')}
              <span>${state.generating ? '整理中…' : '立即刷新'}</span>
            </button>
            <button type="button" class="kp-btn is-sm is-soft" data-kp-action="open-brain">
              <span>管理关注项</span>
              ${svgIcon('arrow-up-right', 12)}
            </button>
          </div>
        </header>
        ${bodyHtml}
      </section>
    `;
  }

  function onClick(e) {
    const btn = e.target.closest('[data-kp-action]');
    if (!btn || !containerEl.contains(btn)) return;
    const action = btn.getAttribute('data-kp-action');
    const id = btn.getAttribute('data-id');

    if (action === 'retry-load') {
      loadData();
      return;
    }
    if (action === 'generate-briefing') {
      generateBriefing();
      return;
    }
    if (action === 'open-brain') {
      onOpenBrain?.();
      return;
    }
    if (action === 'toggle-sec') {
      const sec = btn.getAttribute('data-sec');
      if (sec) {
        if (state.collapsedSections.has(sec)) state.collapsedSections.delete(sec);
        else state.collapsedSections.add(sec);
        render();
      }
      return;
    }
    if (action === 'ask-item') {
      const sIdx = Number(btn.getAttribute('data-sec-idx'));
      const iIdx = Number(btn.getAttribute('data-item-idx'));
      const sections = (state.briefing?.sections || []).filter((s) => s && Array.isArray(s.items) && s.items.length > 0);
      const sec = sections[sIdx];
      const item = sec?.items?.[iIdx];
      if (item) {
        const text = typeof item === 'string' ? item : item.text || '';
        const detail = typeof item === 'object' && item.detail ? `（${item.detail}）` : '';
        const prompt = `请展开说明简报「${sec.title || '今日要点'}」中的这条事项，并给出建议下一步：${text}${detail}`;
        onAskAssistant?.(prompt);
      }
      return;
    }
    if (action === 'approve-proposal' && id) {
      const retry = btn.getAttribute('data-retry') === '1';
      decideProposal(id, { action: 'approve', retry });
      return;
    }
    if (action === 'dismiss-proposal' && id) {
      decideProposal(id, { action: 'dismiss' });
      return;
    }
    if (action === 'edit-proposal' && id) {
      const prop = state.proposals.find((p) => p.id === id);
      if (prop) {
        state.editingProposalId = id;
        state.editDraft = { ...(prop.payload || {}) };
        state.editError = '';
        render();
      }
      return;
    }
    if (action === 'cancel-edit-proposal') {
      state.editingProposalId = null;
      state.editDraft = null;
      state.editError = '';
      render();
      return;
    }
    if (action === 'confirm-edit-proposal' && id) {
      const prop = state.proposals.find((p) => p.id === id);
      if (!prop) return;
      const editedPayload = readProposalEditorValues(containerEl, id, prop.payload);
      const err = validateEditedProposal(prop, editedPayload);
      if (err) {
        state.editDraft = editedPayload;
        state.editError = err;
        render();
        return;
      }
      decideProposal(id, { action: 'approve', editedPayload, retry: prop.status === 'failed' });
    }
  }

  containerEl.addEventListener('click', onClick);
  loadData();

  return {
    refresh: () => loadData({ silent: true }),
    destroy() {
      destroyed = true;
      containerEl.removeEventListener('click', onClick);
      containerEl.innerHTML = '';
    },
  };
}

/* ============================================================================
 * 3. Export 2: mountAssistantBrainPane (Right Inspector 300–360px)
 * ============================================================================ */

export function mountAssistantBrainPane(
  containerEl,
  { roleId = 'chief', roleName = '小黑', toast, onCountChange, onOpenRoleMemories } = {}
) {
  if (!containerEl) return { refresh: async () => {}, setRole: () => {}, destroy: () => {} };

  const notify = (msg, type = 'info') => {
    try {
      (toast || defaultToast)(msg, type);
    } catch {
      /* ignore */
    }
  };

  let destroyed = false;
  const initRoleId = String(roleId || 'chief').trim() || 'chief';
  const initRoleName = String(roleName || '小黑').trim() || '小黑';
  const state = {
    activeRoleId: initRoleId,
    activeRoleName: initRoleName,
    loading: true,
    error: '',
    activeTab: 'concerns', // 'concerns' | 'openLoops' | 'memories'
    concerns: [],
    templates: [...FALLBACK_CONCERN_TEMPLATES],
    openLoops: [],
    memories: [],
    globalProfile: normalizeMemoryProfile(null, 'global'),
    roleProfile: normalizeMemoryProfile(null, initRoleId),
    proposals: [],

    // Proposals banner
    proposalsCollapsed: false,
    busyProposals: new Set(),
    editingProposalId: null,
    editDraft: null,
    editError: '',

    // Concerns sub-state
    showTemplates: false,
    concernFormOpen: false,
    editingConcernId: null,
    concernDraft: null,
    concernErrors: {},
    savingConcern: false,
    confirmDeleteConcernId: null,
    busyConcernIds: new Set(),

    // Open loops sub-state
    loopFilter: 'active', // 'active' | 'done'
    loopTierFilter: 'all', // 'all' | 'action_required' | 'alert' | 'notice'
    loopConfirmClear: false,
    clearingLoops: false,
    loopCollapsedTiers: new Set(),
    loopFormOpen: false,
    loopDraft: { title: '', detail: '', dueAt: '', priority: 'normal', triageLevel: 'alert' },
    loopError: '',
    savingLoop: false,
    snoozeMenuLoopId: null,
    confirmDeleteLoopId: null,
    busyLoopIds: new Set(),

    // Memories sub-state
    memScopeFilter: 'combined', // 'combined' | 'role' | 'global'
    summaryCollapsed: false,
    summaryCombinedTab: 'role', // 'role' | 'global'
    consolidatingTargets: new Set(),
    memQuery: '',
    memCategory: 'all',
    memFormOpen: false,
    memDraft: { category: 'preference', content: '', pinned: true, scope: 'role' },
    memError: '',
    savingMem: false,
    editingMemId: null,
    editMemDraft: null,
    editMemError: '',
    confirmDeleteMemId: null,
    busyMemIds: new Set(),
  };

  function emitCounts() {
    if (typeof onCountChange !== 'function') return;
    const activeConcerns = state.concerns.filter((c) => c.enabled).length;
    const openLoops = state.openLoops.filter((l) => l.status === 'open' || l.status === 'due').length;
    const dueOpenLoops = state.openLoops.filter((l) => l.status === 'due').length;
    const activeMemories = state.memories.filter((m) => m.status !== 'deleted' && m.status !== 'superseded').length;
    const pendingProposals = state.proposals.filter((p) => p.status === 'pending' || p.status === 'failed').length;
    onCountChange({
      concerns: activeConcerns,
      openLoops,
      dueOpenLoops,
      memories: activeMemories,
      pendingProposals,
      totalAttention: dueOpenLoops + pendingProposals,
    });
  }

  function notifyProactiveUpdated(actionName) {
    try {
      window.dispatchEvent(
        new CustomEvent('homenet:proactive-updated', {
          detail: { source: 'brain-pane', action: actionName },
        })
      );
    } catch {
      /* ignore */
    }
  }

  async function loadOverview({ silent = false } = {}) {
    if (destroyed) return;
    const reqRoleId = state.activeRoleId;
    if (!silent) {
      state.loading = true;
      render();
    }
    state.error = '';
    try {
      const data = await apiGet(`/api/assistant/brain/overview?roleId=${encodeURIComponent(reqRoleId)}`);
      if (destroyed || reqRoleId !== state.activeRoleId) return;
      state.concerns = (Array.isArray(data?.concerns) ? data.concerns : []).map(normalizeConcern);
      if (Array.isArray(data?.templates) && data.templates.length) {
        state.templates = data.templates;
      }
      state.openLoops = (Array.isArray(data?.openLoops) ? data.openLoops : []).map(normalizeOpenLoop);
      state.memories = (Array.isArray(data?.memories) ? data.memories : []).map(normalizeMemory);
      state.globalProfile = normalizeMemoryProfile(data?.globalProfile, 'global');
      state.roleProfile = normalizeMemoryProfile(data?.roleProfile, state.activeRoleId);
      state.proposals = (Array.isArray(data?.proposals) ? data.proposals : []).map(normalizeProposal);
      state.loading = false;
      emitCounts();
    } catch (err) {
      if (destroyed || reqRoleId !== state.activeRoleId) return;
      state.loading = false;
      state.error = err?.message || '读取小黑记忆数据失败，请重试';
    }
    render();
  }

  function openNewConcernForm(prefill = null) {
    state.concernFormOpen = true;
    state.editingConcernId = null;
    state.concernErrors = {};
    state.concernDraft = {
      title: prefill?.title || '',
      criteria: prefill?.criteria || '',
      sources: Array.isArray(prefill?.sources) && prefill.sources.length ? [...prefill.sources] : ['chat', 'gmail'],
      notifyLevel: prefill?.notifyLevel || 'digest_only',
      priority: prefill?.priority || 'normal',
      cooldownMinutes: Number(prefill?.cooldownMinutes) || 360,
    };
    render();
  }

  function openEditConcernForm(concern) {
    state.concernFormOpen = true;
    state.editingConcernId = concern.id;
    state.concernErrors = {};
    state.concernDraft = {
      title: concern.title,
      criteria: concern.criteria,
      sources: [...concern.sources],
      notifyLevel: concern.notifyLevel,
      priority: concern.priority,
      cooldownMinutes: concern.cooldownMinutes,
    };
    render();
  }

  function syncConcernDraftFromDom() {
    const form = containerEl.querySelector('[data-kp-concern-form]');
    if (!form || !state.concernDraft) return;
    const titleEl = form.querySelector('[data-kp-cf="title"]');
    const criteriaEl = form.querySelector('[data-kp-cf="criteria"]');
    const notifyEl = form.querySelector('[data-kp-cf="notifyLevel"]');
    const prioEl = form.querySelector('[data-kp-cf="priority"]');
    const coolEl = form.querySelector('[data-kp-cf="cooldownMinutes"]');
    if (titleEl) state.concernDraft.title = titleEl.value;
    if (criteriaEl) state.concernDraft.criteria = criteriaEl.value;
    if (notifyEl) state.concernDraft.notifyLevel = notifyEl.value;
    if (prioEl) state.concernDraft.priority = prioEl.value;
    if (coolEl) state.concernDraft.cooldownMinutes = Number(coolEl.value);
  }

  async function saveConcernForm() {
    if (state.savingConcern || !state.concernDraft || destroyed) return;
    syncConcernDraftFromDom();
    const d = state.concernDraft;
    const errors = {};
    const title = String(d.title || '').trim();
    const criteria = String(d.criteria || '').trim();
    const sources = Array.isArray(d.sources) ? d.sources.filter(Boolean) : [];
    const cooldown = Number(d.cooldownMinutes);

    if (title.length < 2 || title.length > 60) errors.title = '请输入 2–60 字的关注主题';
    if (criteria.length < 5 || criteria.length > 500) errors.criteria = '请补充具体关注规则（5–500 字）';
    if (!sources.length) errors.sources = '请至少选择一个关联数据源';
    if (!Number.isFinite(cooldown) || cooldown < 30 || cooldown > 10080) {
      errors.cooldownMinutes = '冷却时间须在 30 至 10080 分钟之间';
    }

    if (Object.keys(errors).length) {
      state.concernErrors = errors;
      render();
      return;
    }

    state.savingConcern = true;
    state.concernErrors = {};
    render();
    try {
      const payload = {
        title,
        criteria,
        sources,
        notifyLevel: d.notifyLevel || 'digest_only',
        priority: d.priority || 'normal',
        cooldownMinutes: Math.round(cooldown),
      };
      if (state.editingConcernId) {
        const res = await apiPatch(`/api/assistant/concerns/${encodeURIComponent(state.editingConcernId)}`, payload);
        if (destroyed) return;
        const updated = normalizeConcern(res?.concern || { ...payload, id: state.editingConcernId });
        state.concerns = state.concerns.map((c) => (c.id === state.editingConcernId ? updated : c));
        notify(`已更新关注项「${updated.title}」`, 'ok');
      } else {
        const res = await apiPost('/api/assistant/concerns', payload);
        if (destroyed) return;
        const created = normalizeConcern(res?.concern || res);
        state.concerns = [created, ...state.concerns];
        notify(`已加入长期关注「${created.title}」`, 'ok');
      }
      state.concernFormOpen = false;
      state.editingConcernId = null;
      state.concernDraft = null;
      state.showTemplates = false;
      emitCounts();
    } catch (err) {
      if (destroyed) return;
      if (err?.status === 409) {
        state.concernErrors = { title: err.message || '已存在同名关注项，请直接编辑原条目' };
      } else {
        notify(`保存关注项失败：${err?.message || '请稍后重试'}`, 'danger');
      }
    } finally {
      state.savingConcern = false;
      if (!destroyed) render();
    }
  }

  async function toggleConcernEnabled(id, enabled) {
    if (!id || state.busyConcernIds.has(id) || destroyed) return;
    const prev = state.concerns.find((c) => c.id === id);
    if (!prev) return;
    state.busyConcernIds.add(id);
    // Optimistic update
    state.concerns = state.concerns.map((c) => (c.id === id ? { ...c, enabled } : c));
    emitCounts();
    render();
    try {
      const res = await apiPatch(`/api/assistant/concerns/${encodeURIComponent(id)}`, { enabled });
      if (destroyed) return;
      if (res?.concern) {
        const norm = normalizeConcern(res.concern);
        state.concerns = state.concerns.map((c) => (c.id === id ? norm : c));
      }
      notify(enabled ? '已重新启用关注项' : '已暂停关注项', 'info');
    } catch (err) {
      if (destroyed) return;
      // Rollback
      state.concerns = state.concerns.map((c) => (c.id === id ? prev : c));
      emitCounts();
      notify(`切换状态失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyConcernIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function deleteConcern(id) {
    if (!id || state.busyConcernIds.has(id) || destroyed) return;
    state.busyConcernIds.add(id);
    render();
    try {
      await apiDelete(`/api/assistant/concerns/${encodeURIComponent(id)}`);
      if (destroyed) return;
      state.concerns = state.concerns.filter((c) => c.id !== id);
      state.confirmDeleteConcernId = null;
      emitCounts();
      notify('已删除关注项', 'info');
    } catch (err) {
      if (destroyed) return;
      notify(`删除失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyConcernIds.delete(id);
      if (!destroyed) render();
    }
  }

  // Open Loops operations
  function syncLoopDraftFromDom() {
    const form = containerEl.querySelector('[data-kp-loop-form]');
    if (!form) return;
    const titleEl = form.querySelector('[data-kp-lf="title"]');
    const detailEl = form.querySelector('[data-kp-lf="detail"]');
    const dueEl = form.querySelector('[data-kp-lf="dueAt"]');
    const prioEl = form.querySelector('[data-kp-lf="priority"]');
    const tierEl = form.querySelector('[data-kp-lf="triageLevel"]');
    if (titleEl) state.loopDraft.title = titleEl.value || '';
    if (detailEl) state.loopDraft.detail = detailEl.value || '';
    if (dueEl) state.loopDraft.dueAt = dueEl.value || '';
    if (prioEl) state.loopDraft.priority = prioEl.value || 'normal';
    if (tierEl) state.loopDraft.triageLevel = tierEl.value || state.loopDraft.triageLevel || 'alert';
  }

  async function saveNewOpenLoop() {
    if (state.savingLoop || destroyed) return;
    syncLoopDraftFromDom();
    const title = state.loopDraft.title.trim();
    if (title.length < 2 || title.length > 300) {
      state.loopError = '请输入 2–300 字的待跟进事项';
      render();
      return;
    }
    let dueAtIso = null;
    if (state.loopDraft.dueAt) {
      const dt = new Date(state.loopDraft.dueAt);
      if (Number.isNaN(dt.getTime())) {
        state.loopError = '请选择有效的提醒时间';
        render();
        return;
      }
      dueAtIso = dt.toISOString();
    }
    const tier =
      state.loopDraft.triageLevel === 'action_required' ||
      state.loopDraft.triageLevel === 'alert' ||
      state.loopDraft.triageLevel === 'notice'
        ? state.loopDraft.triageLevel
        : 'alert';
    state.savingLoop = true;
    state.loopError = '';
    render();
    try {
      const payload = {
        title,
        detail: state.loopDraft.detail.trim() || undefined,
        priority: state.loopDraft.priority || 'normal',
        triageLevel: tier,
        dueAt: dueAtIso,
      };
      const res = await apiPost('/api/assistant/open-loops', payload);
      if (destroyed) return;
      const created = normalizeOpenLoop(res?.openLoop || res?.loop || { ...payload, ...(res || {}) });
      state.openLoops = [created, ...state.openLoops];
      state.loopFormOpen = false;
      state.loopDraft = { title: '', detail: '', dueAt: '', priority: 'normal', triageLevel: 'alert' };
      emitCounts();
      notifyProactiveUpdated('create-loop');
      notify('已添加待跟进事项', 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(`添加待跟进失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.savingLoop = false;
      if (!destroyed) render();
    }
  }

  async function patchOpenLoop(id, patch, successMsg) {
    if (!id || state.busyLoopIds.has(id) || destroyed) return;
    state.busyLoopIds.add(id);
    state.snoozeMenuLoopId = null;
    render();
    try {
      const res = await apiPatch(`/api/assistant/open-loops/${encodeURIComponent(id)}`, patch);
      if (destroyed) return;
      const updated = res?.openLoop || res?.loop
        ? normalizeOpenLoop(res.openLoop || res.loop)
        : normalizeOpenLoop({ ...(state.openLoops.find((l) => l.id === id) || {}), ...patch });
      state.openLoops = state.openLoops.map((l) => (l.id === id ? updated : l));
      emitCounts();
      notifyProactiveUpdated('patch-loop');
      if (successMsg) notify(successMsg, 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(`更新失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyLoopIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function deleteOpenLoop(id) {
    if (!id || state.busyLoopIds.has(id) || destroyed) return;
    state.busyLoopIds.add(id);
    render();
    try {
      await apiDelete(`/api/assistant/open-loops/${encodeURIComponent(id)}`);
      if (destroyed) return;
      state.openLoops = state.openLoops.filter((l) => l.id !== id);
      state.confirmDeleteLoopId = null;
      emitCounts();
      notifyProactiveUpdated('delete-loop');
      notify('已删除待跟进事项', 'info');
    } catch (err) {
      if (destroyed) return;
      notify(`删除失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyLoopIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function clearOpenLoops() {
    if (state.clearingLoops || destroyed) return;
    const isDoneScope = state.loopFilter === 'done';
    const scope = isDoneScope ? 'done' : 'active';
    const resolution = isDoneScope ? 'delete' : 'dismissed';
    const triageLevel =
      state.loopTierFilter === 'action_required' ||
      state.loopTierFilter === 'alert' ||
      state.loopTierFilter === 'notice'
        ? state.loopTierFilter
        : 'all';

    state.clearingLoops = true;
    state.loopConfirmClear = false;
    state.snoozeMenuLoopId = null;
    render();
    try {
      const res = await apiPost('/api/assistant/open-loops/clear', {
        resolution,
        triageLevel,
        scope,
      });
      if (destroyed) return;
      if (Array.isArray(res?.openLoops)) {
        state.openLoops = res.openLoops.map(normalizeOpenLoop);
      } else {
        const matchesTier = (l) => triageLevel === 'all' || l.triageLevel === triageLevel;
        if (isDoneScope) {
          state.openLoops = state.openLoops.filter(
            (l) => !((l.status === 'done' || l.status === 'dismissed') && matchesTier(l))
          );
        } else {
          state.openLoops = state.openLoops.map((l) =>
            (l.status === 'open' || l.status === 'due') && matchesTier(l)
              ? { ...l, status: 'dismissed' }
              : l
          );
        }
      }
      emitCounts();
      notifyProactiveUpdated('clear-loops');
      const clearedCnt = Number(res?.clearedCount);
      notify(
        Number.isFinite(clearedCnt)
          ? isDoneScope
            ? `已清空 ${clearedCnt} 条已结束记录`
            : `已清空 ${clearedCnt} 条待处理事项`
          : isDoneScope
            ? '已清空当前已结束记录'
            : '已清空当前待处理事项',
        'ok'
      );
    } catch (err) {
      if (destroyed) return;
      notify(`清空失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.clearingLoops = false;
      if (!destroyed) render();
    }
  }

  // Memory operations
  function syncMemDraftFromDom() {
    const form = containerEl.querySelector('[data-kp-mem-form]');
    if (!form) return;
    const catEl = form.querySelector('[data-kp-mf="category"]');
    const contentEl = form.querySelector('[data-kp-mf="content"]');
    const pinnedEl = form.querySelector('[data-kp-mf="pinned"]');
    if (catEl) state.memDraft.category = catEl.value || 'preference';
    if (contentEl) state.memDraft.content = contentEl.value || '';
    if (pinnedEl) state.memDraft.pinned = Boolean(pinnedEl.checked);
  }

  function syncEditMemDraftFromDom(id) {
    const card = containerEl.querySelector(`[data-kp-mem-edit="${CSS.escape(id)}"]`);
    if (!card || !state.editMemDraft) return;
    const catEl = card.querySelector('[data-kp-mef="category"]');
    const contentEl = card.querySelector('[data-kp-mef="content"]');
    if (catEl) state.editMemDraft.category = catEl.value || state.editMemDraft.category || 'fact';
    if (contentEl) state.editMemDraft.content = contentEl.value || '';
  }

  async function consolidateProfile(targetId) {
    const key = targetId === 'global' ? 'global' : state.activeRoleId;
    if (state.consolidatingTargets.has(key) || destroyed) return;
    const profile = key === 'global' ? state.globalProfile : state.roleProfile;
    if (profile.locked) {
      notify('该摘要已锁定，请先在「AI 设置 → 角色管理」解锁后再浓缩', 'warn');
      return;
    }
    state.consolidatingTargets.add(key);
    render();
    try {
      const res = await apiPost(`/api/assistant/memory-profiles/${encodeURIComponent(key)}/consolidate`, {
        force: true,
      });
      if (destroyed) return;
      if (res?.profile) {
        if (key === 'global') {
          state.globalProfile = normalizeMemoryProfile(res.profile, 'global');
        } else if (key === state.activeRoleId) {
          state.roleProfile = normalizeMemoryProfile(res.profile, state.activeRoleId);
        }
      }
      if (res?.skipped) {
        notify(res.reason || '当前暂无需要重新浓缩的新记忆', 'info');
      } else {
        notify(
          key === 'global' ? '已更新全局个人习惯摘要' : `已更新「${state.activeRoleName}」精炼记忆摘要`,
          'ok'
        );
      }
    } catch (err) {
      if (destroyed) return;
      notify(`浓缩摘要失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.consolidatingTargets.delete(key);
      if (!destroyed) render();
    }
  }

  async function saveNewMemory() {
    if (state.savingMem || destroyed) return;
    syncMemDraftFromDom();
    const content = state.memDraft.content.trim();
    if (content.length < 2 || content.length > 300) {
      state.memError = '请输入 2–300 字的记忆内容';
      render();
      return;
    }
    const scope = state.memDraft.scope === 'global' ? 'global' : 'role';
    const payloadRoleId = scope === 'global' ? '' : state.activeRoleId;
    state.savingMem = true;
    state.memError = '';
    render();
    try {
      const res = await apiPost('/api/assistant/memories', {
        category: state.memDraft.category,
        content,
        scope,
        roleId: payloadRoleId,
        pinned: state.memDraft.pinned,
      });
      if (destroyed) return;
      const created = normalizeMemory({
        scope,
        roleId: payloadRoleId,
        ...(res?.memory || res || {}),
      });
      state.memories = [created, ...state.memories];
      state.memFormOpen = false;
      state.memDraft = {
        category: 'preference',
        content: '',
        pinned: true,
        scope: state.memScopeFilter === 'global' ? 'global' : 'role',
      };
      emitCounts();
      notify(
        scope === 'global' ? '已写入全局习惯记忆' : `已写入「${state.activeRoleName}」专属记忆`,
        'ok'
      );
    } catch (err) {
      if (destroyed) return;
      notify(`保存记忆失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.savingMem = false;
      if (!destroyed) render();
    }
  }

  async function saveEditMemory(id) {
    if (!id || state.busyMemIds.has(id) || destroyed) return;
    syncEditMemDraftFromDom(id);
    const category = state.editMemDraft?.category || 'fact';
    const content = String(state.editMemDraft?.content || '').trim();
    const scope = state.editMemDraft?.scope === 'global' ? 'global' : 'role';
    const payloadRoleId = scope === 'global' ? '' : state.activeRoleId;
    if (content.length < 2 || content.length > 300) {
      state.editMemDraft = { category, content, scope };
      state.editMemError = '请输入 2–300 字的记忆内容';
      render();
      return;
    }
    state.busyMemIds.add(id);
    state.editMemError = '';
    render();
    try {
      const res = await apiPatch(`/api/assistant/memories/${encodeURIComponent(id)}`, {
        category,
        content,
        pinned: true,
        scope,
        roleId: payloadRoleId,
      });
      if (destroyed) return;
      const updated = res?.memory
        ? normalizeMemory(res.memory)
        : normalizeMemory({
            ...(state.memories.find((m) => m.id === id) || {}),
            category,
            content,
            pinned: true,
            scope,
            roleId: payloadRoleId,
          });
      state.memories = state.memories.map((m) => (m.id === id ? updated : m));
      state.editingMemId = null;
      state.editMemDraft = null;
      notify('已更新并锁定记忆', 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(`更新记忆失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyMemIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function togglePinMemory(id, pinned) {
    if (!id || state.busyMemIds.has(id) || destroyed) return;
    state.busyMemIds.add(id);
    render();
    try {
      const res = await apiPatch(`/api/assistant/memories/${encodeURIComponent(id)}`, { pinned });
      if (destroyed) return;
      const updated = res?.memory
        ? normalizeMemory(res.memory)
        : { ...(state.memories.find((m) => m.id === id) || {}), pinned };
      state.memories = state.memories.map((m) => (m.id === id ? updated : m));
      notify(pinned ? '已锁定该记忆，后台不会覆盖' : '已取消锁定', 'info');
    } catch (err) {
      if (destroyed) return;
      notify(`更新锁定状态失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyMemIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function deleteMemory(id) {
    if (!id || state.busyMemIds.has(id) || destroyed) return;
    state.busyMemIds.add(id);
    render();
    try {
      await apiDelete(`/api/assistant/memories/${encodeURIComponent(id)}`);
      if (destroyed) return;
      state.memories = state.memories.filter((m) => m.id !== id);
      state.confirmDeleteMemId = null;
      emitCounts();
      notify('已删除记忆', 'info');
    } catch (err) {
      if (destroyed) return;
      notify(`删除记忆失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyMemIds.delete(id);
      if (!destroyed) render();
    }
  }

  // Proposals in Brain Pane
  async function decideProposal(proposalId, { action, editedPayload, retry = false }) {
    if (!proposalId || state.busyProposals.has(proposalId) || destroyed) return;
    state.busyProposals.add(proposalId);
    render();
    try {
      const body = { action };
      if (editedPayload) body.editedPayload = editedPayload;
      if (retry) body.retry = true;
      const res = await apiPost(`/api/assistant/proposals/${encodeURIComponent(proposalId)}/decide`, body);
      if (destroyed) return;
      const updated = res?.proposal ? normalizeProposal(res.proposal) : null;
      state.proposals = state.proposals.map((p) =>
        p.id === proposalId ? updated || { ...p, status: action === 'approve' ? 'executed' : 'dismissed' } : p
      );
      if (state.editingProposalId === proposalId) {
        state.editingProposalId = null;
        state.editDraft = null;
        state.editError = '';
      }
      emitCounts();
      notifyProactiveUpdated('decide-proposal');
      notify(
        action === 'approve'
          ? updated?.status === 'failed'
            ? `提案执行失败：${updated.errorText || '请检查'}`
            : '提案已执行完成'
          : '已忽略该提案',
        action === 'approve' && updated?.status !== 'failed' ? 'ok' : action === 'dismiss' ? 'info' : 'danger'
      );
    } catch (err) {
      if (destroyed) return;
      notify(`操作失败：${err?.message || '请刷新重试'}`, 'danger');
      if (err?.status === 409) await loadOverview({ silent: true });
    } finally {
      state.busyProposals.delete(proposalId);
      if (!destroyed) render();
    }
  }

  /* ---- Render sub-tabs ---- */

  function renderConcernsTab() {
    const showTemplateBox = state.showTemplates || (state.concerns.length === 0 && !state.concernFormOpen);
    const d = state.concernDraft;

    const formHtml =
      state.concernFormOpen && d
        ? `
      <div class="kp-inline-form" data-kp-concern-form="1">
        <div class="kp-inline-form-title">
          <span>${state.editingConcernId ? '编辑长期关注项' : '添加长期关注项'}</span>
          <button type="button" class="kp-icon-btn" data-kp-action="close-concern-form" aria-label="关闭">${svgIcon('x', 13)}</button>
        </div>
        <div class="kp-field">
          <label class="kp-label"><span>关注主题</span><span class="kp-label-hint">2–60 字</span></label>
          <input class="kp-input${state.concernErrors.title ? ' is-invalid' : ''}" type="text" data-kp-cf="title" value="${esc(d.title)}" placeholder="如：域名与服务器续费账单" maxlength="60" />
          ${state.concernErrors.title ? `<span class="kp-err-text">${esc(state.concernErrors.title)}</span>` : ''}
        </div>
        <div class="kp-field">
          <label class="kp-label"><span>关注规则</span><span class="kp-label-hint">信号/阈值/发件人</span></label>
          <textarea class="kp-textarea${state.concernErrors.criteria ? ' is-invalid' : ''}" rows="3" data-kp-cf="criteria" placeholder="告诉小黑遇到什么信号时要盯紧或提醒你…" maxlength="500">${esc(d.criteria)}</textarea>
          ${state.concernErrors.criteria ? `<span class="kp-err-text">${esc(state.concernErrors.criteria)}</span>` : ''}
        </div>
        <div class="kp-field">
          <label class="kp-label"><span>关联数据源</span><span class="kp-label-hint">至少选 1 项</span></label>
          <div class="kp-chip-group">
            ${SOURCE_OPTIONS.map((s) => {
              const selected = d.sources.includes(s.key);
              return `<button type="button" class="kp-chip-toggle${selected ? ' is-selected' : ''}" data-kp-action="toggle-cf-source" data-source="${esc(s.key)}">${esc(s.label)}</button>`;
            }).join('')}
          </div>
          ${state.concernErrors.sources ? `<span class="kp-err-text">${esc(state.concernErrors.sources)}</span>` : ''}
        </div>
        <div class="kp-form-row-2">
          <div class="kp-field">
            <label class="kp-label">触达方式</label>
            <select class="kp-select" data-kp-cf="notifyLevel">
              ${NOTIFY_LEVELS.map((n) => `<option value="${esc(n.key)}"${d.notifyLevel === n.key ? ' selected' : ''}>${esc(n.label)}</option>`).join('')}
            </select>
          </div>
          <div class="kp-field">
            <label class="kp-label">优先级</label>
            <select class="kp-select" data-kp-cf="priority">
              ${PRIORITIES.map((p) => `<option value="${esc(p.key)}"${d.priority === p.key ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="kp-field">
          <label class="kp-label"><span>防重冷却（分钟）</span><span class="kp-label-hint">30–10080</span></label>
          <input class="kp-input${state.concernErrors.cooldownMinutes ? ' is-invalid' : ''}" type="number" min="30" max="10080" step="30" data-kp-cf="cooldownMinutes" value="${esc(d.cooldownMinutes)}" />
          ${state.concernErrors.cooldownMinutes ? `<span class="kp-err-text">${esc(state.concernErrors.cooldownMinutes)}</span>` : ''}
        </div>
        <div class="kp-form-actions">
          <button type="button" class="kp-btn is-sm is-ghost" data-kp-action="close-concern-form" ${state.savingConcern ? 'disabled' : ''}>取消</button>
          <button type="button" class="kp-btn is-sm is-primary" data-kp-action="save-concern" ${state.savingConcern ? 'disabled' : ''}>
            ${state.savingConcern ? `${svgIcon('refresh', 12, 'kp-spin')} 保存中…` : `${svgIcon('check', 12)} 保存`}
          </button>
        </div>
      </div>
    `
        : '';

    const templatesHtml = showTemplateBox
      ? `
      <div class="kp-template-box">
        <div class="kp-template-head">
          <span>常用关注模板（点击一键预填）</span>
          ${state.concerns.length > 0 ? `<button type="button" class="kp-btn is-xs is-ghost" data-kp-action="toggle-templates">收起</button>` : ''}
        </div>
        <div class="kp-template-grid">
          ${state.templates
            .slice(0, 4)
            .map(
              (tpl, idx) => `
            <button type="button" class="kp-template-card" data-kp-action="apply-template" data-tpl-idx="${idx}">
              <span class="kp-template-title">+ ${esc(tpl.title)}</span>
              <span class="kp-template-desc">${esc(tpl.criteria)}</span>
            </button>
          `
            )
            .join('')}
        </div>
      </div>
    `
      : '';

    const listHtml = state.concerns.length
      ? `
      <div class="kp-item-list">
        ${state.concerns
          .map((c) => {
            const busy = state.busyConcernIds.has(c.id);
            const notifyMeta = NOTIFY_MAP[c.notifyLevel] || NOTIFY_LEVELS[0];
            const prioDot = c.priority === 'high' ? 'is-danger' : c.priority === 'low' ? '' : 'is-accent';
            const confirming = state.confirmDeleteConcernId === c.id;
            return `
              <article class="kp-item-card${c.enabled ? '' : ' is-paused'}">
                <div class="kp-item-head">
                  <div class="kp-item-title-wrap">
                    <span class="kp-dot ${c.enabled ? prioDot : ''}"></span>
                    <h4 class="kp-item-title">${esc(c.title)}</h4>
                  </div>
                  <label class="kp-switch" title="${c.enabled ? '生效中，点击暂停' : '已暂停，点击启用'}">
                    <input type="checkbox" data-kp-toggle-concern="${esc(c.id)}" ${c.enabled ? 'checked' : ''} ${busy ? 'disabled' : ''} />
                    <span class="kp-switch-track"></span>
                  </label>
                </div>
                <p class="kp-item-body is-clamp-2" title="${esc(c.criteria)}">${esc(c.criteria)}</p>
                <div class="kp-item-meta">
                  ${c.sources.map((sk) => `<span class="kp-pill is-sm is-neutral">${esc(SOURCE_MAP[sk]?.label || sk)}</span>`).join('')}
                  <span class="kp-pill is-sm is-${esc(notifyMeta.tone)}">${esc(notifyMeta.label)}</span>
                  ${!c.enabled ? `<span class="kp-pill is-sm">已暂停</span>` : ''}
                </div>
                <div class="kp-item-foot">
                  <span class="kp-item-stat">
                    命中 ${esc(c.hitCount)} 次${c.lastHitAt ? ` · ${esc(fmtRelative(c.lastHitAt))}` : ''}
                  </span>
                  <div class="kp-item-ops">
                    <button type="button" class="kp-icon-btn" data-kp-action="edit-concern" data-id="${esc(c.id)}" title="编辑关注项" aria-label="编辑" ${busy ? 'disabled' : ''}>${svgIcon('edit', 13)}</button>
                    <button type="button" class="kp-icon-btn is-danger" data-kp-action="ask-del-concern" data-id="${esc(c.id)}" title="删除关注项" aria-label="删除" ${busy ? 'disabled' : ''}>${svgIcon('trash', 13)}</button>
                  </div>
                </div>
                ${
                  confirming
                    ? `
                  <div class="kp-confirm-bar">
                    <span>确认删除此关注项？</span>
                    <div class="kp-confirm-actions">
                      <button type="button" class="kp-btn is-xs" data-kp-action="cancel-del-concern" ${busy ? 'disabled' : ''}>取消</button>
                      <button type="button" class="kp-btn is-xs is-danger" data-kp-action="confirm-del-concern" data-id="${esc(c.id)}" ${busy ? 'disabled' : ''}>确认删除</button>
                    </div>
                  </div>
                `
                    : ''
                }
              </article>
            `;
          })
          .join('')}
      </div>
    `
      : !state.concernFormOpen
        ? `<div class="kp-empty" style="padding:14px 12px;"><p class="kp-empty-desc">还没有配置长期关注项。点击上方模板快速预填，或手动添加你长期关心的事。</p></div>`
        : '';

    return `
      <div class="kp-pane-toolbar">
        <div class="kp-pane-toolbar-left">
          <button type="button" class="kp-btn is-sm is-primary" data-kp-action="open-new-concern">
            ${svgIcon('plus', 13)} 添加关注项
          </button>
        </div>
        <div class="kp-pane-toolbar-right">
          <button type="button" class="kp-btn is-sm${state.showTemplates ? ' is-soft' : ''}" data-kp-action="toggle-templates">
            ${svgIcon('sparkles', 12)} 模板
          </button>
        </div>
      </div>
      ${formHtml}
      ${templatesHtml}
      ${listHtml}
    `;
  }

  function renderOpenLoopCardHtml(l) {
    const busy = state.busyLoopIds.has(l.id) || state.clearingLoops;
    const isDue = l.status === 'due';
    const isActive = l.status === 'open' || l.status === 'due';
    const tier = TRIAGE_MAP[l.triageLevel] || TRIAGE_MAP.alert;
    const srcLabel = SOURCE_MAP[l.sourceType]?.label || (l.sourceType === 'manual' ? '手动' : l.sourceType);
    const snoozeOpen = state.snoozeMenuLoopId === l.id;
    const confirming = state.confirmDeleteLoopId === l.id;

    return `
      <article class="kp-item-card is-tier-${esc(tier.cls)}${isDue ? ' is-due' : ''}${!isActive ? ' is-resolved' : ''}">
        <div class="kp-item-head">
          <div class="kp-item-title-wrap">
            <h4 class="kp-item-title">${esc(l.title)}</h4>
          </div>
          ${isDue ? `<span class="kp-pill is-sm is-warn">已到期</span>` : l.status === 'done' ? `<span class="kp-pill is-sm is-ok">已完成</span>` : l.status === 'dismissed' ? `<span class="kp-pill is-sm is-neutral">已忽略</span>` : ''}
        </div>
        ${l.detail ? `<p class="kp-item-body is-clamp-2">${esc(l.detail)}</p>` : ''}
        <div class="kp-item-meta">
          <span class="kp-tier-badge is-${esc(tier.cls)}"><span class="kp-tier-dot" aria-hidden="true"></span>${esc(tier.label)}</span>
          ${l.dueAt ? `<span class="kp-pill is-sm${isDue ? ' is-warn' : ''}">${svgIcon('clock', 10)} ${esc(fmtRelative(l.dueAt))}</span>` : ''}
          ${srcLabel ? `<span class="kp-pill is-sm is-neutral">${esc(srcLabel)}</span>` : ''}
          ${l.priority === 'high' ? `<span class="kp-pill is-sm is-danger">高优</span>` : ''}
          ${l.snoozeCount > 0 ? `<span class="kp-item-stat">延后 ${esc(l.snoozeCount)} 次</span>` : ''}
        </div>
        <div class="kp-item-foot">
          <span class="kp-item-stat">${l.dueAt ? esc(fmtDate(l.dueAt)) : '无固定截止'}</span>
          <div class="kp-item-ops">
            ${
              isActive
                ? `
              <button type="button" class="kp-btn is-xs is-ok" data-kp-action="loop-done" data-id="${esc(l.id)}" ${busy ? 'disabled' : ''}>${svgIcon('check', 11)} 已完成</button>
              <div class="kp-snooze-wrap">
                <button type="button" class="kp-btn is-xs" data-kp-action="toggle-snooze" data-id="${esc(l.id)}" ${busy ? 'disabled' : ''}>延后</button>
                ${
                  snoozeOpen
                    ? `
                  <div class="kp-snooze-menu" role="menu">
                    <button type="button" class="kp-snooze-opt" data-kp-action="loop-snooze" data-id="${esc(l.id)}" data-preset="tomorrow">明天 09:00</button>
                    <button type="button" class="kp-snooze-opt" data-kp-action="loop-snooze" data-id="${esc(l.id)}" data-preset="3days">3 天后</button>
                    <button type="button" class="kp-snooze-opt" data-kp-action="loop-snooze" data-id="${esc(l.id)}" data-preset="next_monday">下周一 09:00</button>
                  </div>
                `
                    : ''
                }
              </div>
              <button type="button" class="kp-btn is-xs is-ghost" data-kp-action="loop-dismiss" data-id="${esc(l.id)}" ${busy ? 'disabled' : ''}>忽略</button>
            `
                : `
              <button type="button" class="kp-btn is-xs" data-kp-action="loop-reopen" data-id="${esc(l.id)}" ${busy ? 'disabled' : ''}>重新打开</button>
              <button type="button" class="kp-icon-btn is-danger" data-kp-action="ask-del-loop" data-id="${esc(l.id)}" title="删除" aria-label="删除" ${busy ? 'disabled' : ''}>${svgIcon('trash', 13)}</button>
            `
            }
          </div>
        </div>
        ${
          confirming
            ? `
          <div class="kp-confirm-bar">
            <span>确认删除此记录？</span>
            <div class="kp-confirm-actions">
              <button type="button" class="kp-btn is-xs" data-kp-action="cancel-del-loop" ${busy ? 'disabled' : ''}>取消</button>
              <button type="button" class="kp-btn is-xs is-danger" data-kp-action="confirm-del-loop" data-id="${esc(l.id)}" ${busy ? 'disabled' : ''}>确认删除</button>
            </div>
          </div>
        `
            : ''
        }
      </article>
    `;
  }

  function renderOpenLoopsTab() {
    const activeLoops = state.openLoops.filter((l) => l.status === 'open' || l.status === 'due');
    const doneLoops = state.openLoops.filter((l) => l.status === 'done' || l.status === 'dismissed');
    const scopedLoops = state.loopFilter === 'done' ? doneLoops : activeLoops;
    const tierCounts = {
      action_required: scopedLoops.filter((l) => l.triageLevel === 'action_required').length,
      alert: scopedLoops.filter((l) => l.triageLevel === 'alert').length,
      notice: scopedLoops.filter((l) => l.triageLevel === 'notice').length,
    };
    const tierFilter =
      state.loopTierFilter === 'action_required' ||
      state.loopTierFilter === 'alert' ||
      state.loopTierFilter === 'notice'
        ? state.loopTierFilter
        : 'all';
    const visible = tierFilter === 'all' ? scopedLoops : scopedLoops.filter((l) => l.triageLevel === tierFilter);
    const activeTierLabel = tierFilter === 'all' ? '全部' : TRIAGE_MAP[tierFilter]?.label || '全部';

    const formHtml = state.loopFormOpen
      ? `
      <div class="kp-inline-form" data-kp-loop-form="1">
        <div class="kp-inline-form-title">
          <span>添加待跟进事项</span>
          <button type="button" class="kp-icon-btn" data-kp-action="close-loop-form" aria-label="关闭">${svgIcon('x', 13)}</button>
        </div>
        <div class="kp-field">
          <label class="kp-label">事项标题</label>
          <input class="kp-input${state.loopError ? ' is-invalid' : ''}" type="text" data-kp-lf="title" value="${esc(state.loopDraft.title)}" placeholder="如：确认周五域名续费是否扣款成功" maxlength="300" />
        </div>
        <div class="kp-field">
          <label class="kp-label">事态级别</label>
          <div class="kp-tier-picker" role="group" aria-label="选择事态级别">
            ${TRIAGE_LEVELS.map(
              (t) => `
                <button
                  type="button"
                  class="kp-tier-pick-btn is-${esc(t.cls)}${(state.loopDraft.triageLevel || 'alert') === t.key ? ' is-active' : ''}"
                  data-kp-action="set-lf-tier"
                  data-tier="${esc(t.key)}"
                >${t.dot} ${esc(t.label)}</button>
              `
            ).join('')}
          </div>
        </div>
        <div class="kp-form-row-2">
          <div class="kp-field">
            <label class="kp-label">复查时间</label>
            <input class="kp-input" type="datetime-local" data-kp-lf="dueAt" value="${esc(state.loopDraft.dueAt)}" />
          </div>
          <div class="kp-field">
            <label class="kp-label">优先级</label>
            <select class="kp-select" data-kp-lf="priority">
              ${PRIORITIES.map((p) => `<option value="${esc(p.key)}"${state.loopDraft.priority === p.key ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
          </div>
        </div>
        ${state.loopError ? `<span class="kp-err-text">${esc(state.loopError)}</span>` : ''}
        <div class="kp-form-actions">
          <button type="button" class="kp-btn is-sm is-ghost" data-kp-action="close-loop-form" ${state.savingLoop ? 'disabled' : ''}>取消</button>
          <button type="button" class="kp-btn is-sm is-primary" data-kp-action="save-loop" ${state.savingLoop ? 'disabled' : ''}>
            ${state.savingLoop ? `${svgIcon('refresh', 12, 'kp-spin')} 保存中…` : `${svgIcon('check', 12)} 添加`}
          </button>
        </div>
      </div>
    `
      : '';

    const clearConfirmHtml =
      state.loopConfirmClear && visible.length > 0
        ? `
          <div class="kp-confirm-bar kp-loop-clear-bar" role="region" aria-label="清空列表确认">
            <span>${
              state.loopFilter === 'done'
                ? `清空当前已结束「${esc(activeTierLabel)}」（${visible.length} 条）？`
                : `清空当前待处理「${esc(activeTierLabel)}」（${visible.length} 条）？将移入已结束`
            }</span>
            <div class="kp-confirm-actions">
              <button type="button" class="kp-btn is-xs" data-kp-action="cancel-clear-loops" ${state.clearingLoops ? 'disabled' : ''}>取消</button>
              <button type="button" class="kp-btn is-xs is-danger" data-kp-action="confirm-clear-loops" ${state.clearingLoops ? 'disabled' : ''}>${state.clearingLoops ? '清空中…' : '清空当前列表'}</button>
            </div>
          </div>
        `
        : '';

    let listHtml = '';
    if (!visible.length) {
      listHtml = `
        <div class="kp-empty" style="padding:18px 12px;">
          <p class="kp-empty-desc">${
            tierFilter !== 'all'
              ? `当前「${esc(activeTierLabel)}」分类下暂无记录`
              : state.loopFilter === 'done'
                ? '暂无已完成或忽略的历史记录'
                : '暂无待跟进事项，聊天或邮件里提到的后续安排会自动汇总到这里。'
          }</p>
          ${
            tierFilter !== 'all' && scopedLoops.length > 0
              ? `<button type="button" class="kp-btn is-xs" data-kp-action="loop-reset-tier">查看全部 (${esc(scopedLoops.length)})</button>`
              : ''
          }
        </div>
      `;
    } else if (state.loopFilter === 'active' && tierFilter === 'all') {
      const groups = [];
      for (const tier of TRIAGE_LEVELS) {
        const items = visible.filter((l) => l.triageLevel === tier.key);
        if (!items.length) continue;
        const collapsed = state.loopCollapsedTiers.has(tier.key);
        groups.push(`
          <section class="kp-tier-group is-${esc(tier.cls)}${collapsed ? ' is-collapsed' : ''}">
            <button
              type="button"
              class="kp-tier-group-head"
              data-kp-action="toggle-loop-tier-group"
              data-tier="${esc(tier.key)}"
              aria-expanded="${String(!collapsed)}"
            >
              <span class="kp-tier-group-left">
                <span class="kp-tier-group-emoji" aria-hidden="true">${tier.dot}</span>
                <span>${esc(tier.label)}</span>
                <span class="kp-tier-group-cnt">${esc(items.length)}</span>
              </span>
              <span class="kp-tier-group-chev" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
            </button>
            ${collapsed ? '' : `<div class="kp-item-list">${items.map(renderOpenLoopCardHtml).join('')}</div>`}
          </section>
        `);
      }
      listHtml = `<div class="kp-tier-groups">${groups.join('')}</div>`;
    } else {
      listHtml = `<div class="kp-item-list">${visible.map(renderOpenLoopCardHtml).join('')}</div>`;
    }

    return `
      <div class="kp-pane-toolbar">
        <div class="kp-filter-row">
          <button type="button" class="kp-filter-pill${state.loopFilter === 'active' ? ' is-active' : ''}" data-kp-action="loop-filter" data-filter="active">待处理 (${esc(activeLoops.length)})</button>
          <button type="button" class="kp-filter-pill${state.loopFilter === 'done' ? ' is-active' : ''}" data-kp-action="loop-filter" data-filter="done">已结束 (${esc(doneLoops.length)})</button>
        </div>
        <div class="kp-pane-toolbar-right">
          <button
            type="button"
            class="kp-btn is-sm ${state.loopConfirmClear ? 'is-danger' : 'is-ghost'}"
            data-kp-action="ask-clear-loops"
            ${visible.length === 0 || state.clearingLoops ? 'disabled' : ''}
            title="清空当前列表"
          >${state.clearingLoops ? '清空中…' : '清空'}</button>
          <button type="button" class="kp-btn is-sm is-primary" data-kp-action="open-loop-form">${svgIcon('plus', 12)} 添加</button>
        </div>
      </div>
      <div class="kp-tier-filter-row" role="group" aria-label="事态级别筛选">
        <button type="button" class="kp-tier-chip${tierFilter === 'all' ? ' is-active' : ''}" data-kp-action="loop-tier-filter" data-tier="all">全部 <span>${esc(scopedLoops.length)}</span></button>
        <button type="button" class="kp-tier-chip is-action${tierFilter === 'action_required' ? ' is-active' : ''}" data-kp-action="loop-tier-filter" data-tier="action_required"><span class="kp-tier-dot" aria-hidden="true"></span>必须处理 <span>${esc(tierCounts.action_required)}</span></button>
        <button type="button" class="kp-tier-chip is-alert${tierFilter === 'alert' ? ' is-active' : ''}" data-kp-action="loop-tier-filter" data-tier="alert"><span class="kp-tier-dot" aria-hidden="true"></span>告警 <span>${esc(tierCounts.alert)}</span></button>
        <button type="button" class="kp-tier-chip is-notice${tierFilter === 'notice' ? ' is-active' : ''}" data-kp-action="loop-tier-filter" data-tier="notice"><span class="kp-tier-dot" aria-hidden="true"></span>通知 <span>${esc(tierCounts.notice)}</span></button>
      </div>
      ${clearConfirmHtml}
      ${formHtml}
      ${listHtml}
    `;
  }

  function getFilteredMemories() {
    const q = state.memQuery.trim().toLowerCase();
    return state.memories.filter((m) => {
      if (m.status === 'deleted' || m.status === 'superseded') return false;
      if (state.memScopeFilter === 'global' && m.scope !== 'global') return false;
      if (state.memScopeFilter === 'role' && m.scope !== 'role') return false;
      if (state.memCategory !== 'all' && m.category !== state.memCategory) return false;
      if (q && !m.content.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderSummaryCardHtml() {
    const isCombined = state.memScopeFilter === 'combined';
    const showingGlobal =
      state.memScopeFilter === 'global' || (isCombined && state.summaryCombinedTab === 'global');
    const activeProfile = showingGlobal ? state.globalProfile : state.roleProfile;
    const targetId = showingGlobal ? 'global' : state.activeRoleId;
    const isBusy = state.consolidatingTargets.has(targetId);
    const hasSummary = Boolean(activeProfile.summaryMd && activeProfile.summaryMd.trim());

    const combinedTabsHtml = isCombined
      ? `
        <div class="kp-summary-subtabs" role="tablist">
          <button type="button" role="tab" class="kp-summary-subtab${!showingGlobal ? ' is-active' : ''}" data-kp-action="summary-subtab" data-tab="role" aria-selected="${!showingGlobal ? 'true' : 'false'}">
            ${svgIcon('user', 11)}
            <span>${esc(state.activeRoleName)} 专属摘要</span>
          </button>
          <button type="button" role="tab" class="kp-summary-subtab${showingGlobal ? ' is-active' : ''}" data-kp-action="summary-subtab" data-tab="global" aria-selected="${showingGlobal ? 'true' : 'false'}">
            ${svgIcon('globe', 11)}
            <span>全局个人习惯摘要</span>
          </button>
        </div>
      `
      : `
        <div class="kp-summary-scope-tag">
          ${
            showingGlobal
              ? `<span class="kp-pill is-sm is-indigo">${svgIcon('globe', 10)} 全局个人习惯摘要</span>`
              : `<span class="kp-pill is-sm is-teal">${svgIcon('user', 10)} ${esc(state.activeRoleName)} 专属摘要</span>`
          }
        </div>
      `;

    return `
      <div class="kp-summary-card${state.summaryCollapsed ? ' is-collapsed' : ''}">
        <button type="button" class="kp-summary-head" data-kp-action="toggle-summary-card" aria-expanded="${state.summaryCollapsed ? 'false' : 'true'}">
          <span class="kp-summary-head-left">
            ${svgIcon('book', 13)}
            <span class="kp-summary-title">精炼记忆摘要</span>
            ${activeProfile.locked ? `<span class="kp-pill is-sm is-indigo">${svgIcon('lock', 10)} 已锁定</span>` : ''}
          </span>
          <span class="kp-collapse-chevron">${svgIcon('chevron-down', 13)}</span>
        </button>
        <div class="kp-summary-body">
          ${combinedTabsHtml}
          <div class="kp-summary-content">
            ${
              hasSummary
                ? renderSummaryMarkdownHtml(activeProfile.summaryMd)
                : `<p class="kp-summary-empty">暂无浓缩摘要，随着对话积累或手动记下条目后，点击下方「立即浓缩」即可提炼。</p>`
            }
          </div>
          <div class="kp-summary-foot">
            <span class="kp-item-stat" title="${activeProfile.lastConsolidatedAt ? esc(fmtDate(activeProfile.lastConsolidatedAt)) : ''}">
              ${
                activeProfile.lastConsolidatedAt
                  ? `浓缩于 ${esc(fmtRelative(activeProfile.lastConsolidatedAt))}`
                  : '尚未浓缩'
              }
            </span>
            <button type="button" class="kp-btn is-xs is-soft" data-kp-action="consolidate-summary" data-target="${esc(targetId)}" ${isBusy ? 'disabled' : ''}>
              ${
                isBusy
                  ? `${svgIcon('refresh', 11, 'kp-spin')} 浓缩中…`
                  : `${svgIcon('sparkles', 11)} 立即浓缩`
              }
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderMemoryListHtml() {
    const list = getFilteredMemories();
    if (!list.length) {
      return `
        <div class="kp-empty" style="padding:18px 12px;">
          <p class="kp-empty-desc">${
            state.memQuery || state.memCategory !== 'all' || state.memScopeFilter !== 'combined'
              ? '当前筛选下没有匹配的记忆条目，试试切换范围或搜索词'
              : `${esc(state.activeRoleName)}还没有沉淀长期记忆，随着日常对话和随手记会自动积累。`
          }</p>
        </div>
      `;
    }
    return `
      <div class="kp-item-list">
        ${list
          .map((m) => {
            const busy = state.busyMemIds.has(m.id);
            const cat = MEMORY_CAT_MAP[m.category] || { label: m.category, tone: 'neutral' };
            const isEditing = state.editingMemId === m.id;
            const confirming = state.confirmDeleteMemId === m.id;
            const isGlobal = m.scope === 'global';

            if (isEditing) {
              const draft = state.editMemDraft || { category: m.category, content: m.content, scope: m.scope };
              return `
                <article class="kp-inline-form" data-kp-mem-edit="${esc(m.id)}">
                  <div class="kp-field">
                    <label class="kp-label">归属范围</label>
                    <div class="kp-scope-picker">
                      <button type="button" class="kp-scope-pick-btn${draft.scope !== 'global' ? ' is-active is-role' : ''}" data-kp-action="set-mef-scope" data-id="${esc(m.id)}" data-scope="role">
                        ${svgIcon('user', 11)} 仅 ${esc(state.activeRoleName)} 专属
                      </button>
                      <button type="button" class="kp-scope-pick-btn${draft.scope === 'global' ? ' is-active is-global' : ''}" data-kp-action="set-mef-scope" data-id="${esc(m.id)}" data-scope="global">
                        ${svgIcon('globe', 11)} 全局习惯
                      </button>
                    </div>
                  </div>
                  <div class="kp-field">
                    <label class="kp-label">分类</label>
                    <select class="kp-select" data-kp-mef="category">
                      ${MEMORY_CATEGORIES.map((c) => `<option value="${esc(c.key)}"${draft.category === c.key ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="kp-field">
                    <label class="kp-label">记忆内容</label>
                    <textarea class="kp-textarea${state.editMemError ? ' is-invalid' : ''}" rows="3" data-kp-mef="content" maxlength="300">${esc(draft.content)}</textarea>
                    ${state.editMemError ? `<span class="kp-err-text">${esc(state.editMemError)}</span>` : ''}
                  </div>
                  <div class="kp-form-actions">
                    <button type="button" class="kp-btn is-xs is-ghost" data-kp-action="cancel-edit-mem" ${busy ? 'disabled' : ''}>取消</button>
                    <button type="button" class="kp-btn is-xs is-primary" data-kp-action="save-edit-mem" data-id="${esc(m.id)}" ${busy ? 'disabled' : ''}>保存并锁定</button>
                  </div>
                </article>
              `;
            }

            return `
              <article class="kp-item-card">
                <div class="kp-item-head">
                  <div class="kp-item-meta">
                    ${
                      isGlobal
                        ? `<span class="kp-pill is-sm is-indigo">${svgIcon('globe', 10)} 全局习惯</span>`
                        : `<span class="kp-pill is-sm is-teal">${svgIcon('user', 10)} ${esc(state.activeRoleName)} 专属</span>`
                    }
                    <span class="kp-pill is-sm is-${esc(cat.tone)}">${esc(cat.label)}</span>
                    ${
                      m.pinned
                        ? `<span class="kp-pill is-sm is-indigo">${svgIcon('pin', 10)} 已锁定</span>`
                        : `<span class="kp-pill is-sm is-neutral">自动提炼</span>`
                    }
                  </div>
                  <div class="kp-item-ops">
                    <button type="button" class="kp-icon-btn${m.pinned ? ' is-active' : ''}" data-kp-action="pin-mem" data-id="${esc(m.id)}" data-next-pin="${m.pinned ? '0' : '1'}" title="${m.pinned ? '取消锁定' : '锁定防止覆盖'}" aria-label="锁定" ${busy ? 'disabled' : ''}>${svgIcon('pin', 12)}</button>
                    <button type="button" class="kp-icon-btn" data-kp-action="edit-mem" data-id="${esc(m.id)}" title="编辑记忆" aria-label="编辑" ${busy ? 'disabled' : ''}>${svgIcon('edit', 12)}</button>
                    <button type="button" class="kp-icon-btn is-danger" data-kp-action="ask-del-mem" data-id="${esc(m.id)}" title="删除记忆" aria-label="删除" ${busy ? 'disabled' : ''}>${svgIcon('trash', 12)}</button>
                  </div>
                </div>
                <p class="kp-item-body">${esc(m.content)}</p>
                ${m.updatedAt ? `<span class="kp-item-stat">更新于 ${esc(fmtRelative(m.updatedAt))}</span>` : ''}
                ${
                  confirming
                    ? `
                  <div class="kp-confirm-bar">
                    <span>确认删除这条记忆？</span>
                    <div class="kp-confirm-actions">
                      <button type="button" class="kp-btn is-xs" data-kp-action="cancel-del-mem" ${busy ? 'disabled' : ''}>取消</button>
                      <button type="button" class="kp-btn is-xs is-danger" data-kp-action="confirm-del-mem" data-id="${esc(m.id)}" ${busy ? 'disabled' : ''}>确认删除</button>
                    </div>
                  </div>
                `
                    : ''
                }
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderMemoriesTab() {
    const draftScope = state.memDraft.scope === 'global' ? 'global' : 'role';
    const formHtml = state.memFormOpen
      ? `
      <div class="kp-inline-form" data-kp-mem-form="1">
        <div class="kp-inline-form-title">
          <span>手动记一条</span>
          <button type="button" class="kp-icon-btn" data-kp-action="close-mem-form" aria-label="关闭">${svgIcon('x', 13)}</button>
        </div>
        <div class="kp-field">
          <label class="kp-label">写入范围</label>
          <div class="kp-scope-picker">
            <button type="button" class="kp-scope-pick-btn${draftScope === 'role' ? ' is-active is-role' : ''}" data-kp-action="set-mf-scope" data-scope="role">
              ${svgIcon('user', 11)} 仅 ${esc(state.activeRoleName)} 专属
            </button>
            <button type="button" class="kp-scope-pick-btn${draftScope === 'global' ? ' is-active is-global' : ''}" data-kp-action="set-mf-scope" data-scope="global">
              ${svgIcon('globe', 11)} 全局习惯 (全角色共享)
            </button>
          </div>
        </div>
        <div class="kp-field">
          <label class="kp-label">分类</label>
          <select class="kp-select" data-kp-mf="category">
            ${MEMORY_CATEGORIES.map((c) => `<option value="${esc(c.key)}"${state.memDraft.category === c.key ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}
          </select>
        </div>
        <div class="kp-field">
          <label class="kp-label">内容（2–300 字）</label>
          <textarea class="kp-textarea${state.memError ? ' is-invalid' : ''}" rows="3" data-kp-mf="content" placeholder="如：更喜欢简洁结论先行，账单超 500 元立刻提醒…" maxlength="300">${esc(state.memDraft.content)}</textarea>
          ${state.memError ? `<span class="kp-err-text">${esc(state.memError)}</span>` : ''}
        </div>
        <label class="kp-label" style="justify-content:flex-start;gap:7px;cursor:pointer;">
          <input type="checkbox" data-kp-mf="pinned" ${state.memDraft.pinned ? 'checked' : ''} />
          <span>锁定（后台自动提炼不会覆盖此条目）</span>
        </label>
        <div class="kp-form-actions">
          <button type="button" class="kp-btn is-sm is-ghost" data-kp-action="close-mem-form" ${state.savingMem ? 'disabled' : ''}>取消</button>
          <button type="button" class="kp-btn is-sm is-primary" data-kp-action="save-mem" ${state.savingMem ? 'disabled' : ''}>
            ${state.savingMem ? `${svgIcon('refresh', 12, 'kp-spin')} 保存中…` : `${svgIcon('check', 12)} 记住`}
          </button>
        </div>
      </div>
    `
      : '';

    return `
      <div class="kp-seg kp-scope-seg" role="tablist" aria-label="记忆作用范围">
        <button type="button" role="tab" class="kp-seg-btn${state.memScopeFilter === 'combined' ? ' is-active' : ''}" data-kp-action="mem-scope" data-scope="combined" aria-selected="${state.memScopeFilter === 'combined' ? 'true' : 'false'}" title="全部 (全局+${esc(state.activeRoleName)})">
          <span class="kp-scope-seg-text">全部 (全局+${esc(state.activeRoleName)})</span>
        </button>
        <button type="button" role="tab" class="kp-seg-btn${state.memScopeFilter === 'role' ? ' is-active' : ''}" data-kp-action="mem-scope" data-scope="role" aria-selected="${state.memScopeFilter === 'role' ? 'true' : 'false'}" title="仅 ${esc(state.activeRoleName)}">
          <span class="kp-scope-seg-text">仅 ${esc(state.activeRoleName)}</span>
        </button>
        <button type="button" role="tab" class="kp-seg-btn${state.memScopeFilter === 'global' ? ' is-active' : ''}" data-kp-action="mem-scope" data-scope="global" aria-selected="${state.memScopeFilter === 'global' ? 'true' : 'false'}" title="仅全局习惯">
          <span class="kp-scope-seg-text">仅全局习惯</span>
        </button>
      </div>
      ${renderSummaryCardHtml()}
      <div class="kp-pane-toolbar">
        <div class="kp-search-box">
          ${svgIcon('search', 12)}
          <input type="search" class="kp-search-input" data-kp-mem-search="1" value="${esc(state.memQuery)}" placeholder="搜索记忆内容…" />
        </div>
        <button type="button" class="kp-btn is-sm is-primary" data-kp-action="open-mem-form">${svgIcon('plus', 12)} 记一条</button>
      </div>
      <div class="kp-filter-row">
        <button type="button" class="kp-filter-pill${state.memCategory === 'all' ? ' is-active' : ''}" data-kp-action="mem-cat" data-cat="all">全部</button>
        ${MEMORY_CATEGORIES.map(
          (c) =>
            `<button type="button" class="kp-filter-pill${state.memCategory === c.key ? ' is-active' : ''}" data-kp-action="mem-cat" data-cat="${esc(c.key)}">${esc(c.label)}</button>`
        ).join('')}
      </div>
      ${formHtml}
      <div data-kp-mem-list-host="1">${renderMemoryListHtml()}</div>
    `;
  }

  function render() {
    if (destroyed) return;
    const activeConcernsCount = state.concerns.filter((c) => c.enabled).length;
    const activeLoopsCount = state.openLoops.filter((l) => l.status === 'open' || l.status === 'due').length;
    const dueCount = state.openLoops.filter(
      (l) => (l.status === 'open' || l.status === 'due') && (l.status === 'due' || l.triageLevel === 'action_required')
    ).length;
    const activeMemCount = state.memories.filter((m) => m.status !== 'deleted' && m.status !== 'superseded').length;
    const pendingProposals = state.proposals.filter(
      (p) => p.status === 'pending' || p.status === 'failed' || p.status === 'executing'
    );

    const propBannerHtml = pendingProposals.length
      ? `
      <div class="kp-brain-prop-banner${state.proposalsCollapsed ? ' is-collapsed' : ''}">
        <button type="button" class="kp-brain-prop-toggle" data-kp-action="toggle-prop-banner" aria-expanded="${state.proposalsCollapsed ? 'false' : 'true'}">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${svgIcon('layers', 13)}
            <span>待确认提案 (${esc(pendingProposals.length)})</span>
          </span>
          ${svgIcon('chevron-down', 14)}
        </button>
        <div class="kp-brain-prop-body">
          ${pendingProposals
            .map((p) =>
              renderProposalCardHtml(p, {
                busy: state.busyProposals.has(p.id),
                editing: state.editingProposalId === p.id,
                editDraft: state.editingProposalId === p.id ? state.editDraft : null,
                editError: state.editingProposalId === p.id ? state.editError : '',
                compact: true,
              })
            )
            .join('')}
        </div>
      </div>
    `
      : '';

    if (state.activeTab !== 'concerns' && state.activeTab !== 'openLoops' && state.activeTab !== 'memories') {
      state.activeTab = 'concerns';
    }
    let contentHtml = '';
    if (state.loading) {
      contentHtml = `
        <div class="kp-skel-wrap">
          <div class="kp-skel is-lg"></div>
          <div class="kp-skel is-md"></div>
          <div class="kp-skel is-sm"></div>
        </div>
      `;
    } else if (state.error) {
      contentHtml = `
        <div class="kp-error-bar">
          <span>${esc(state.error)}</span>
          <button type="button" class="kp-btn is-xs" data-kp-action="retry-brain">重试</button>
        </div>
      `;
    } else if (state.activeTab === 'openLoops') {
      contentHtml = renderOpenLoopsTab();
    } else if (state.activeTab === 'memories') {
      contentHtml = renderMemoriesTab();
    } else {
      contentHtml = renderConcernsTab();
    }

    const memFooterHtml =
      typeof onOpenRoleMemories === 'function' && state.activeTab === 'memories'
        ? `
          <div class="kp-brain-mem-foot">
            <span class="kp-brain-mem-foot-txt">在「角色与技能」中管理全部角色记忆</span>
            <button type="button" class="kp-btn is-ghost is-xs" data-kp-action="open-role-memories">全部角色 ↗</button>
          </div>
        `
        : '';

    containerEl.innerHTML = `
      <div class="kp-root kp-brain" aria-label="小黑记忆与关注面板">
        <div class="kp-brain-top">
          ${propBannerHtml}
          <div class="kp-seg" role="tablist">
            <button type="button" role="tab" class="kp-seg-btn${state.activeTab === 'concerns' ? ' is-active' : ''}" data-kp-action="switch-tab" data-tab="concerns" aria-selected="${state.activeTab === 'concerns' ? 'true' : 'false'}">
              <span>长期关注</span>
              <span class="kp-seg-count">${esc(activeConcernsCount)}</span>
            </button>
            <button type="button" role="tab" class="kp-seg-btn${state.activeTab === 'openLoops' ? ' is-active' : ''}" data-kp-action="switch-tab" data-tab="openLoops" aria-selected="${state.activeTab === 'openLoops' ? 'true' : 'false'}">
              <span>待跟进</span>
              <span class="kp-seg-count${dueCount > 0 ? ' is-alert' : ''}">${esc(activeLoopsCount)}</span>
            </button>
            <button type="button" role="tab" class="kp-seg-btn${state.activeTab === 'memories' ? ' is-active' : ''}" data-kp-action="switch-tab" data-tab="memories" aria-selected="${state.activeTab === 'memories' ? 'true' : 'false'}">
              <span>记忆</span>
              <span class="kp-seg-count">${esc(activeMemCount)}</span>
            </button>
          </div>
        </div>
        <div class="kp-brain-scroll">
          ${contentHtml}
          ${memFooterHtml}
        </div>
      </div>
    `;
  }

  function onClick(e) {
    const btn = e.target.closest('[data-kp-action]');
    if (!btn || !containerEl.contains(btn)) {
      if (state.snoozeMenuLoopId && !e.target.closest('.kp-snooze-wrap')) {
        state.snoozeMenuLoopId = null;
        render();
      }
      return;
    }

    const action = btn.getAttribute('data-kp-action');
    const id = btn.getAttribute('data-id');

    switch (action) {
      case 'retry-brain':
        loadOverview();
        return;
      case 'open-role-memories':
        onOpenRoleMemories?.(state.activeRoleId || 'chief');
        return;
      case 'switch-tab': {
        const tab = btn.getAttribute('data-tab');
        if (tab && tab !== state.activeTab) {
          state.activeTab = tab;
          state.snoozeMenuLoopId = null;
          render();
        }
        return;
      }
      case 'toggle-prop-banner':
        state.proposalsCollapsed = !state.proposalsCollapsed;
        render();
        return;

      // Proposals
      case 'approve-proposal':
        if (id) decideProposal(id, { action: 'approve', retry: btn.getAttribute('data-retry') === '1' });
        return;
      case 'dismiss-proposal':
        if (id) decideProposal(id, { action: 'dismiss' });
        return;
      case 'edit-proposal': {
        const prop = state.proposals.find((p) => p.id === id);
        if (prop) {
          state.editingProposalId = id;
          state.editDraft = { ...(prop.payload || {}) };
          state.editError = '';
          render();
        }
        return;
      }
      case 'cancel-edit-proposal':
        state.editingProposalId = null;
        state.editDraft = null;
        state.editError = '';
        render();
        return;
      case 'confirm-edit-proposal': {
        const prop = state.proposals.find((p) => p.id === id);
        if (!prop) return;
        const editedPayload = readProposalEditorValues(containerEl, id, prop.payload);
        const err = validateEditedProposal(prop, editedPayload);
        if (err) {
          state.editDraft = editedPayload;
          state.editError = err;
          render();
          return;
        }
        decideProposal(id, { action: 'approve', editedPayload, retry: prop.status === 'failed' });
        return;
      }

      // Concerns
      case 'open-new-concern':
        openNewConcernForm();
        return;
      case 'toggle-templates':
        state.showTemplates = !state.showTemplates;
        render();
        return;
      case 'apply-template': {
        const idx = Number(btn.getAttribute('data-tpl-idx'));
        const tpl = state.templates[idx];
        if (tpl) openNewConcernForm(tpl);
        return;
      }
      case 'close-concern-form':
        state.concernFormOpen = false;
        state.editingConcernId = null;
        state.concernDraft = null;
        state.concernErrors = {};
        render();
        return;
      case 'toggle-cf-source': {
        syncConcernDraftFromDom();
        const src = btn.getAttribute('data-source');
        if (src && state.concernDraft) {
          const list = state.concernDraft.sources;
          const pos = list.indexOf(src);
          if (pos >= 0) list.splice(pos, 1);
          else list.push(src);
          render();
        }
        return;
      }
      case 'save-concern':
        saveConcernForm();
        return;
      case 'edit-concern': {
        const c = state.concerns.find((x) => x.id === id);
        if (c) openEditConcernForm(c);
        return;
      }
      case 'ask-del-concern':
        state.confirmDeleteConcernId = state.confirmDeleteConcernId === id ? null : id;
        render();
        return;
      case 'cancel-del-concern':
        state.confirmDeleteConcernId = null;
        render();
        return;
      case 'confirm-del-concern':
        if (id) deleteConcern(id);
        return;

      // Open Loops
      case 'loop-filter':
        state.loopFilter = btn.getAttribute('data-filter') === 'done' ? 'done' : 'active';
        state.loopConfirmClear = false;
        state.snoozeMenuLoopId = null;
        render();
        return;
      case 'loop-tier-filter': {
        const nextTier = btn.getAttribute('data-tier') || 'all';
        state.loopTierFilter =
          nextTier === 'action_required' || nextTier === 'alert' || nextTier === 'notice' ? nextTier : 'all';
        state.loopConfirmClear = false;
        state.snoozeMenuLoopId = null;
        render();
        return;
      }
      case 'loop-reset-tier':
        state.loopTierFilter = 'all';
        state.loopConfirmClear = false;
        render();
        return;
      case 'toggle-loop-tier-group': {
        const tKey = btn.getAttribute('data-tier') || '';
        if (tKey) {
          if (state.loopCollapsedTiers.has(tKey)) state.loopCollapsedTiers.delete(tKey);
          else state.loopCollapsedTiers.add(tKey);
          render();
        }
        return;
      }
      case 'set-lf-tier': {
        syncLoopDraftFromDom();
        const nextTier = btn.getAttribute('data-tier') || 'alert';
        state.loopDraft.triageLevel =
          nextTier === 'action_required' || nextTier === 'alert' || nextTier === 'notice' ? nextTier : 'alert';
        render();
        return;
      }
      case 'ask-clear-loops':
        state.loopConfirmClear = !state.loopConfirmClear;
        state.snoozeMenuLoopId = null;
        render();
        return;
      case 'cancel-clear-loops':
        state.loopConfirmClear = false;
        render();
        return;
      case 'confirm-clear-loops':
        clearOpenLoops();
        return;
      case 'open-loop-form':
        state.loopFormOpen = true;
        state.loopError = '';
        render();
        return;
      case 'close-loop-form':
        state.loopFormOpen = false;
        state.loopError = '';
        render();
        return;
      case 'save-loop':
        saveNewOpenLoop();
        return;
      case 'loop-done':
        if (id) patchOpenLoop(id, { status: 'done' }, '已标记完成');
        return;
      case 'loop-dismiss':
        if (id) patchOpenLoop(id, { status: 'dismissed' }, '已忽略该待跟进');
        return;
      case 'loop-reopen':
        if (id) patchOpenLoop(id, { status: 'open' }, '已重新打开');
        return;
      case 'toggle-snooze':
        state.snoozeMenuLoopId = state.snoozeMenuLoopId === id ? null : id;
        render();
        return;
      case 'loop-snooze': {
        const preset = btn.getAttribute('data-preset');
        if (id && preset) {
          const dueAt = computeSnoozeIso(preset);
          const label = preset === 'tomorrow' ? '明天' : preset === '3days' ? '3 天后' : '下周一';
          patchOpenLoop(id, { dueAt, status: 'open' }, `已延后至${label}`);
        }
        return;
      }
      case 'ask-del-loop':
        state.confirmDeleteLoopId = state.confirmDeleteLoopId === id ? null : id;
        render();
        return;
      case 'cancel-del-loop':
        state.confirmDeleteLoopId = null;
        render();
        return;
      case 'confirm-del-loop':
        if (id) deleteOpenLoop(id);
        return;

      // Memories
      case 'mem-scope': {
        const nextScope = btn.getAttribute('data-scope');
        if (nextScope === 'combined' || nextScope === 'role' || nextScope === 'global') {
          state.memScopeFilter = nextScope;
          render();
        }
        return;
      }
      case 'toggle-summary-card':
        state.summaryCollapsed = !state.summaryCollapsed;
        render();
        return;
      case 'summary-subtab': {
        const sub = btn.getAttribute('data-tab');
        if (sub === 'role' || sub === 'global') {
          state.summaryCombinedTab = sub;
          render();
        }
        return;
      }
      case 'consolidate-summary': {
        const target = btn.getAttribute('data-target') || state.activeRoleId;
        consolidateProfile(target);
        return;
      }
      case 'set-mf-scope': {
        syncMemDraftFromDom();
        const nextScope = btn.getAttribute('data-scope') === 'global' ? 'global' : 'role';
        state.memDraft.scope = nextScope;
        render();
        return;
      }
      case 'set-mef-scope': {
        if (id && state.editMemDraft) {
          syncEditMemDraftFromDom(id);
          state.editMemDraft.scope = btn.getAttribute('data-scope') === 'global' ? 'global' : 'role';
          render();
        }
        return;
      }
      case 'mem-cat':
        state.memCategory = btn.getAttribute('data-cat') || 'all';
        render();
        return;
      case 'open-mem-form':
        state.memFormOpen = true;
        state.memError = '';
        state.memDraft.scope = state.memScopeFilter === 'global' ? 'global' : 'role';
        render();
        return;
      case 'close-mem-form':
        state.memFormOpen = false;
        state.memError = '';
        render();
        return;
      case 'save-mem':
        saveNewMemory();
        return;
      case 'pin-mem':
        if (id) togglePinMemory(id, btn.getAttribute('data-next-pin') === '1');
        return;
      case 'edit-mem': {
        const m = state.memories.find((x) => x.id === id);
        if (m) {
          state.editingMemId = id;
          state.editMemDraft = { category: m.category, content: m.content, scope: m.scope };
          state.editMemError = '';
          render();
        }
        return;
      }
      case 'cancel-edit-mem':
        state.editingMemId = null;
        state.editMemDraft = null;
        state.editMemError = '';
        render();
        return;
      case 'save-edit-mem':
        if (id) saveEditMemory(id);
        return;
      case 'ask-del-mem':
        state.confirmDeleteMemId = state.confirmDeleteMemId === id ? null : id;
        render();
        return;
      case 'cancel-del-mem':
        state.confirmDeleteMemId = null;
        render();
        return;
      case 'confirm-del-mem':
        if (id) deleteMemory(id);
        return;
      default:
        break;
    }
  }

  function onChange(e) {
    const toggle = e.target.closest('[data-kp-toggle-concern]');
    if (toggle && containerEl.contains(toggle)) {
      const id = toggle.getAttribute('data-kp-toggle-concern');
      toggleConcernEnabled(id, Boolean(toggle.checked));
    }
  }

  function onInput(e) {
    const searchEl = e.target.closest('[data-kp-mem-search]');
    if (searchEl && containerEl.contains(searchEl)) {
      state.memQuery = searchEl.value || '';
      // Update only list container to preserve search input focus & IME composition
      const host = containerEl.querySelector('[data-kp-mem-list-host]');
      if (host) {
        host.innerHTML = renderMemoryListHtml();
      }
    }
  }

  function onExternalProactiveUpdated(e) {
    if (destroyed) return;
    if (e?.detail?.source === 'brain-pane') return;
    loadOverview({ silent: true });
  }

  containerEl.addEventListener('click', onClick);
  containerEl.addEventListener('change', onChange);
  containerEl.addEventListener('input', onInput);
  window.addEventListener('homenet:proactive-updated', onExternalProactiveUpdated);
  loadOverview();

  return {
    refresh: () => loadOverview({ silent: true }),
    setRole({ roleId: nextRoleId, roleName: nextRoleName } = {}) {
      if (destroyed) return;
      const cleanId = String(nextRoleId || 'chief').trim() || 'chief';
      const cleanName = String(nextRoleName || '小黑').trim() || '小黑';
      const roleChanged = cleanId !== state.activeRoleId;
      const nameChanged = cleanName !== state.activeRoleName;
      state.activeRoleId = cleanId;
      state.activeRoleName = cleanName;
      if (roleChanged) {
        state.editingMemId = null;
        state.editMemDraft = null;
        state.editMemError = '';
        state.confirmDeleteMemId = null;
        state.roleProfile = normalizeMemoryProfile(null, cleanId);
        loadOverview({ silent: state.memories.length > 0 || state.concerns.length > 0 });
      } else if (nameChanged) {
        render();
      }
    },
    destroy() {
      destroyed = true;
      containerEl.removeEventListener('click', onClick);
      containerEl.removeEventListener('change', onChange);
      containerEl.removeEventListener('input', onInput);
      window.removeEventListener('homenet:proactive-updated', onExternalProactiveUpdated);
      containerEl.innerHTML = '';
    },
  };
}

/* ============================================================================
 * 4. Export 3: mountProactiveSettingsSection (AI Settings)
 * ============================================================================ */

export function mountProactiveSettingsSection(containerEl, { toast } = {}) {
  if (!containerEl) return { refresh: async () => {}, destroy: () => {} };

  const notify = (msg, type = 'info') => {
    try {
      (toast || defaultToast)(msg, type);
    } catch {
      /* ignore */
    }
  };

  let destroyed = false;
  const state = {
    loading: true,
    error: '',
    config: normalizeConfig(DEFAULT_CONFIG),
    draft: normalizeConfig(DEFAULT_CONFIG),
    dirty: false,
    saving: false,
    scanning: false,
    generating: false,
    folding: false,
    fieldErrors: {},
    advancedCollapsed: true,

    // Optional collapsible structured concerns
    concerns: [],
    concernsCollapsed: true,
    concernFormOpen: false,
    editingConcernId: null,
    concernDraft: null,
    concernErrors: {},
    savingConcern: false,
    confirmDeleteConcernId: null,
    busyConcernIds: new Set(),
  };

  async function loadAll({ silent = false } = {}) {
    if (destroyed) return;
    if (!silent) {
      state.loading = true;
      render();
    }
    state.error = '';
    try {
      const [cfgRes, concernsRes] = await Promise.all([
        apiGet('/api/assistant/proactive/config'),
        apiGet('/api/assistant/concerns').catch(() => ({ concerns: [] })),
      ]);
      if (destroyed) return;
      const normCfg = normalizeConfig(cfgRes?.config || cfgRes);
      state.config = normCfg;
      if (!state.dirty) {
        state.draft = normalizeConfig(normCfg);
      }
      const rawConcerns = Array.isArray(concernsRes?.concerns)
        ? concernsRes.concerns
        : Array.isArray(concernsRes)
          ? concernsRes
          : [];
      state.concerns = rawConcerns.map(normalizeConcern);
      state.loading = false;
    } catch (err) {
      if (destroyed) return;
      state.loading = false;
      state.error = err?.message || '读取主动中枢配置失败，请重试';
    }
    render();
  }

  function readDraftFromDom() {
    const form = containerEl.querySelector('[data-kp-settings-form]');
    if (!form) return;
    const d = state.draft;
    const enabledEl = form.querySelector('[data-kp-sf="enabled"]');
    if (enabledEl) d.enabled = Boolean(enabledEl.checked);
    const focusEl = form.querySelector('[data-kp-sf="focusInstructions"]');
    if (focusEl) d.focusInstructions = String(focusEl.value || '').slice(0, 4000);
    const morningEl = form.querySelector('[data-kp-sf="morningBriefTime"]');
    if (morningEl) d.morningBriefTime = String(morningEl.value || '').trim();
    const eveningEl = form.querySelector('[data-kp-sf="eveningBriefTime"]');
    if (eveningEl) d.eveningBriefTime = String(eveningEl.value || '').trim();
    const dndStartEl = form.querySelector('[data-kp-sf="dndStart"]');
    if (dndStartEl) d.dndStart = String(dndStartEl.value || '').trim();
    const dndEndEl = form.querySelector('[data-kp-sf="dndEnd"]');
    if (dndEndEl) d.dndEnd = String(dndEndEl.value || '').trim();
    const policyEl = form.querySelector('[data-kp-sf="triageModelPolicy"]');
    if (policyEl) d.triageModelPolicy = String(policyEl.value || 'free_first');
    const customInput = form.querySelector('[data-kp-sf="customTriageModel"]');
    if (customInput) d.customTriageModel = customInput.value.trim();
    const gmailEl = form.querySelector('[data-kp-sf="gmailPollMinutes"]');
    if (gmailEl) d.gmailPollMinutes = Number(gmailEl.value);
    const ledgerEl = form.querySelector('[data-kp-sf="ledgerAlertAmount"]');
    if (ledgerEl) d.ledgerAlertAmount = Number(ledgerEl.value);
    const maxEl = form.querySelector('[data-kp-sf="maxProactivePerHour"]');
    if (maxEl) d.maxProactivePerHour = Number(maxEl.value);

    for (const src of SETTINGS_SOURCES) {
      const cb = form.querySelector(`[data-kp-sf-src="${src.key}"]`);
      if (cb) d.sources[src.key] = Boolean(cb.checked);
    }

    const foldEnabledEl = form.querySelector('[data-kp-sf="assistantAutoFoldEnabled"]');
    if (foldEnabledEl) d.assistantAutoFoldEnabled = Boolean(foldEnabledEl.checked);
    const foldDaysEl = form.querySelector('[data-kp-sf="assistantAutoFoldDays"]');
    if (foldDaysEl) d.assistantAutoFoldDays = Number(foldDaysEl.value);
  }

  function validateSettings(d) {
    const errs = {};
    if (String(d.focusInstructions || '').length > 4000) {
      errs.focusInstructions = '动态关注清单不能超过 4000 字';
    }
    if (!isValidTimeHHMM(d.morningBriefTime)) errs.morningBriefTime = '请输入有效的 24 小时制时间（如 08:30）';
    if (!isValidTimeHHMM(d.eveningBriefTime)) errs.eveningBriefTime = '请输入有效的 24 小时制时间（如 22:00）';
    if (!errs.morningBriefTime && !errs.eveningBriefTime && d.morningBriefTime === d.eveningBriefTime) {
      errs.eveningBriefTime = '早报和晚报时间不能相同';
    }
    if (!isValidTimeHHMM(d.dndStart)) errs.dndStart = '请输入有效的免打扰开始时间';
    if (!isValidTimeHHMM(d.dndEnd)) errs.dndEnd = '请输入有效的免打扰结束时间';
    if (d.triageModelPolicy === 'custom' && !String(d.customTriageModel || '').trim()) {
      errs.customTriageModel = '选择自定义策略时请填写模型 ID';
    }
    if (!Number.isFinite(d.gmailPollMinutes) || d.gmailPollMinutes < 15 || d.gmailPollMinutes > 720) {
      errs.gmailPollMinutes = 'Gmail 检查间隔须在 15 至 720 分钟之间';
    }
    if (!Number.isFinite(d.ledgerAlertAmount) || d.ledgerAlertAmount < 0 || d.ledgerAlertAmount > 1000000) {
      errs.ledgerAlertAmount = '请输入 0 及以上的有效金额';
    }
    if (!Number.isFinite(d.maxProactivePerHour) || d.maxProactivePerHour < 1 || d.maxProactivePerHour > 10) {
      errs.maxProactivePerHour = '每小时上限须在 1 至 10 条之间';
    }
    if (!Number.isFinite(d.assistantAutoFoldDays) || d.assistantAutoFoldDays < 1 || d.assistantAutoFoldDays > 30) {
      errs.assistantAutoFoldDays = '保留天数须在 1 至 30 天之间';
    }
    return errs;
  }

  function formatAdvancedSummary(d) {
    const policyText =
      d.triageModelPolicy === 'flash_only'
        ? '仅 Flash 低价'
        : d.triageModelPolicy === 'custom'
          ? d.customTriageModel
            ? `自定义 (${d.customTriageModel})`
            : '自定义模型'
          : '免费/Flash 优先';
    return `早报 ${d.morningBriefTime || '08:30'} · 晚报 ${d.eveningBriefTime || '22:00'} · 免打扰 ${d.dndStart || '23:00'}–${d.dndEnd || '08:00'} · ${policyText}`;
  }

  function updateLiveStatusDom() {
    const note = containerEl.querySelector('.kp-settings-status-note');
    if (note) {
      note.textContent = state.dirty ? '有未保存的更改' : '保存后立即生效，下次巡检与简报将按新清单执行';
      note.classList.toggle('is-dirty', state.dirty);
    }
    const advSummary = containerEl.querySelector('[data-kp-advanced-summary]');
    if (advSummary) {
      advSummary.textContent = formatAdvancedSummary(state.draft);
    }
    const curFoldDays = Number(state.draft.assistantAutoFoldDays);
    containerEl.querySelectorAll('[data-kp-action="set-autofold-days"]').forEach((el) => {
      const preset = Number(el.getAttribute('data-days'));
      el.classList.toggle('is-selected', Number.isFinite(curFoldDays) && curFoldDays === preset);
    });
    const foldBody = containerEl.querySelector('[data-kp-autofold-controls]');
    if (foldBody) {
      foldBody.classList.toggle('is-disabled', !state.draft.assistantAutoFoldEnabled);
    }
    const foldPill = containerEl.querySelector('[data-kp-autofold-badge]');
    if (foldPill) {
      const on = Boolean(state.draft.assistantAutoFoldEnabled);
      const daysDisp = Number.isFinite(curFoldDays) && curFoldDays >= 1 && curFoldDays <= 30 ? Math.round(curFoldDays) : 7;
      foldPill.textContent = on ? `保留 ${daysDisp} 天` : '已暂停自动折叠';
      foldPill.className = `kp-pill is-sm ${on ? 'is-teal' : 'is-neutral'}`;
    }
  }

  function updateFocusCounterDom(len) {
    const counter = containerEl.querySelector('[data-kp-focus-count]');
    if (counter) {
      counter.textContent = `${len} / 4000`;
      counter.classList.toggle('is-near-limit', len >= 3600);
    }
  }

  function appendFocusChip(chipIdx) {
    const chip = FOCUS_INSPIRATION_CHIPS[chipIdx];
    if (!chip) return;
    const ta = containerEl.querySelector('[data-kp-sf="focusInstructions"]');
    if (!ta) return;

    const current = String(ta.value || '');
    if (current.includes(chip.line)) {
      ta.focus();
      notify('清单里已有这条示例，可直接编辑调整', 'info');
      return;
    }

    const trimmedEnd = current.replace(/\s+$/, '');
    const next = trimmedEnd ? `${trimmedEnd}\n${chip.line}` : chip.line;
    if (next.length > 4000) {
      ta.focus();
      notify('字数已接近 4000 字上限，请精简后再追加', 'warn');
      return;
    }

    ta.value = next;
    state.draft.focusInstructions = next;
    state.dirty = true;
    updateFocusCounterDom(next.length);
    updateLiveStatusDom();
    ta.focus();
    try {
      ta.setSelectionRange(next.length, next.length);
    } catch {
      /* ignore */
    }
    ta.scrollTop = ta.scrollHeight;
  }

  async function saveSettings() {
    if (state.saving || destroyed) return;
    readDraftFromDom();
    const errs = validateSettings(state.draft);
    if (Object.keys(errs).length) {
      state.fieldErrors = errs;
      const hasAdvancedErr = Object.keys(errs).some(
        (k) => k !== 'focusInstructions' && k !== 'assistantAutoFoldDays'
      );
      if (hasAdvancedErr) state.advancedCollapsed = false;
      render();
      notify('请先修正标红的配置项', 'warn');
      return;
    }

    state.saving = true;
    state.fieldErrors = {};
    render();
    try {
      const payload = {
        enabled: state.draft.enabled,
        focusInstructions: String(state.draft.focusInstructions || '').trim().slice(0, 4000),
        morningBriefTime: state.draft.morningBriefTime,
        eveningBriefTime: state.draft.eveningBriefTime,
        dndStart: state.draft.dndStart,
        dndEnd: state.draft.dndEnd,
        triageModelPolicy: state.draft.triageModelPolicy,
        customTriageModel: state.draft.customTriageModel,
        gmailPollMinutes: Math.round(state.draft.gmailPollMinutes),
        ledgerAlertAmount: Number(state.draft.ledgerAlertAmount),
        maxProactivePerHour: Math.round(state.draft.maxProactivePerHour),
        sources: { ...state.draft.sources },
        assistantAutoFoldEnabled: Boolean(state.draft.assistantAutoFoldEnabled),
        assistantAutoFoldDays: Math.min(30, Math.max(1, Math.round(state.draft.assistantAutoFoldDays))),
      };
      const res = await apiPut('/api/assistant/proactive/config', payload);
      if (destroyed) return;
      const saved = normalizeConfig(res?.config || { ...state.config, ...payload });
      state.config = saved;
      state.draft = normalizeConfig(saved);
      state.dirty = false;
      notify('主动中枢设置已保存并立即生效', 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(`保存设置失败：${err?.message || '请检查网络后重试'}`, 'danger');
    } finally {
      state.saving = false;
      if (!destroyed) render();
    }
  }

  async function runManualScan() {
    if (state.scanning || destroyed) return;
    readDraftFromDom();
    state.scanning = true;
    render();
    try {
      const res = await apiPost('/api/assistant/proactive/scan', {});
      if (destroyed) return;
      const scanned = res?.scanned ?? res?.count ?? 0;
      const digestCount = res?.digestCount ?? res?.queued ?? 0;
      const proposalCount = res?.proposalCount ?? res?.proposals ?? 0;
      notify(
        res?.message || `手动巡检完成：扫描 ${scanned} 项，纳入简报 ${digestCount} 项，生成提案 ${proposalCount} 项`,
        'ok'
      );
      await loadAll({ silent: true });
    } catch (err) {
      if (destroyed) return;
      notify(`巡检失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.scanning = false;
      if (!destroyed) render();
    }
  }

  async function runGenerateBriefing() {
    if (state.generating || destroyed) return;
    readDraftFromDom();
    state.generating = true;
    render();
    try {
      await apiPost('/api/assistant/briefing/generate', { kind: 'manual' });
      if (destroyed) return;
      notify('已生成最新简报，可在首页查看', 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(
        err?.status === 429 ? err.message || '刚生成过简报，请稍后再试' : `生成简报失败：${err?.message || '请重试'}`,
        err?.status === 429 ? 'warn' : 'danger'
      );
    } finally {
      state.generating = false;
      if (!destroyed) render();
    }
  }

  async function runManualAutoFold() {
    if (state.folding || destroyed) return;
    readDraftFromDom();
    const rawDays = Number(state.draft.assistantAutoFoldDays);
    const effectiveDays =
      Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 30
        ? Math.round(rawDays)
        : state.config.assistantAutoFoldDays || 7;
    state.folding = true;
    render();
    try {
      let res;
      const reqBody = { days: effectiveDays, manual: true };
      try {
        res = await apiPost('/api/proactive/auto-fold', reqBody);
      } catch (err) {
        if (err?.status === 404) {
          res = await apiPost('/api/assistant/proactive/auto-fold', reqBody);
        } else {
          throw err;
        }
      }
      if (destroyed) return;
      const foldedDays =
        Number(
          res?.foldedDays ??
            res?.daysFolded ??
            res?.foldedDatesCount ??
            (Array.isArray(res?.foldedDates) ? res.foldedDates.length : undefined) ??
            (Array.isArray(res?.dates) ? res.dates.length : undefined) ??
            res?.segmentsCreated ??
            0
        ) || 0;
      const foldedMessages =
        Number(
          res?.foldedMessages ??
            res?.foldedMessageCount ??
            res?.messagesFolded ??
            res?.archivedMessages ??
            0
        ) || 0;
      const memoriesExtracted =
        Number(
          res?.memoryExtractedCount ??
            res?.memoriesExtracted ??
            res?.extractedMemories ??
            res?.memoryCount ??
            0
        ) || 0;

      if (foldedDays > 0 || foldedMessages > 0) {
        const memPart = memoriesExtracted > 0 ? `，提炼 ${memoriesExtracted} 条记忆` : '';
        notify(`已归档 ${foldedDays} 天 / ${foldedMessages} 条超期消息${memPart}`, 'ok');
      } else {
        notify(`当前没有超过 ${effectiveDays} 天的待折叠消息`, 'info');
      }
      await loadAll({ silent: true });
    } catch (err) {
      if (destroyed) return;
      notify(`超期折叠检查失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.folding = false;
      if (!destroyed) render();
    }
  }

  /* ---- Optional Structured Concerns CRUD (inside collapsible bar) ---- */

  function openMiniConcernForm(concern = null) {
    readDraftFromDom();
    state.concernsCollapsed = false;
    state.concernFormOpen = true;
    state.editingConcernId = concern ? concern.id : null;
    state.concernErrors = {};
    state.concernDraft = concern
      ? {
          title: concern.title,
          criteria: concern.criteria,
          sources: [...concern.sources],
          notifyLevel: concern.notifyLevel,
          priority: concern.priority,
          cooldownMinutes: concern.cooldownMinutes,
        }
      : {
          title: '',
          criteria: '',
          sources: ['gmail', 'infra'],
          notifyLevel: 'digest_only',
          priority: 'normal',
          cooldownMinutes: 360,
        };
    render();
  }

  function syncMiniConcernDraftFromDom() {
    const form = containerEl.querySelector('[data-kp-mini-concern-form]');
    if (!form || !state.concernDraft) return;
    const titleEl = form.querySelector('[data-kp-mcf="title"]');
    const criteriaEl = form.querySelector('[data-kp-mcf="criteria"]');
    const notifyEl = form.querySelector('[data-kp-mcf="notifyLevel"]');
    const prioEl = form.querySelector('[data-kp-mcf="priority"]');
    const coolEl = form.querySelector('[data-kp-mcf="cooldownMinutes"]');
    if (titleEl) state.concernDraft.title = titleEl.value;
    if (criteriaEl) state.concernDraft.criteria = criteriaEl.value;
    if (notifyEl) state.concernDraft.notifyLevel = notifyEl.value;
    if (prioEl) state.concernDraft.priority = prioEl.value;
    if (coolEl) state.concernDraft.cooldownMinutes = Number(coolEl.value);
  }

  async function saveMiniConcern() {
    if (state.savingConcern || !state.concernDraft || destroyed) return;
    readDraftFromDom();
    syncMiniConcernDraftFromDom();
    const d = state.concernDraft;
    const errors = {};
    const title = String(d.title || '').trim();
    const criteria = String(d.criteria || '').trim();
    const sources = Array.isArray(d.sources) ? d.sources.filter(Boolean) : [];
    const cooldown = Number(d.cooldownMinutes);

    if (title.length < 2 || title.length > 60) errors.title = '请输入 2–60 字的关注主题';
    if (criteria.length < 5 || criteria.length > 500) errors.criteria = '请补充具体关注规则（5–500 字）';
    if (!sources.length) errors.sources = '请至少选择一个关联数据源';
    if (!Number.isFinite(cooldown) || cooldown < 30 || cooldown > 10080) {
      errors.cooldownMinutes = '冷却时间须在 30 至 10080 分钟之间';
    }

    if (Object.keys(errors).length) {
      state.concernErrors = errors;
      render();
      return;
    }

    state.savingConcern = true;
    state.concernErrors = {};
    render();
    try {
      const payload = {
        title,
        criteria,
        sources,
        notifyLevel: d.notifyLevel || 'digest_only',
        priority: d.priority || 'normal',
        cooldownMinutes: Math.round(cooldown),
      };
      if (state.editingConcernId) {
        const res = await apiPatch(`/api/assistant/concerns/${encodeURIComponent(state.editingConcernId)}`, payload);
        if (destroyed) return;
        const updated = normalizeConcern(res?.concern || { ...payload, id: state.editingConcernId });
        state.concerns = state.concerns.map((c) => (c.id === state.editingConcernId ? updated : c));
        notify(`已更新精细关注条目「${updated.title}」`, 'ok');
      } else {
        const res = await apiPost('/api/assistant/concerns', payload);
        if (destroyed) return;
        const created = normalizeConcern(res?.concern || res);
        state.concerns = [created, ...state.concerns];
        notify(`已新增精细关注条目「${created.title}」`, 'ok');
      }
      state.concernFormOpen = false;
      state.editingConcernId = null;
      state.concernDraft = null;
    } catch (err) {
      if (destroyed) return;
      if (err?.status === 409) {
        state.concernErrors = { title: err.message || '已存在同名条目，请直接编辑原条目' };
      } else {
        notify(`保存精细条目失败：${err?.message || '请稍后重试'}`, 'danger');
      }
    } finally {
      state.savingConcern = false;
      if (!destroyed) render();
    }
  }

  async function toggleMiniConcernEnabled(id, enabled) {
    if (!id || state.busyConcernIds.has(id) || destroyed) return;
    readDraftFromDom();
    const prev = state.concerns.find((c) => c.id === id);
    if (!prev) return;
    state.busyConcernIds.add(id);
    state.concerns = state.concerns.map((c) => (c.id === id ? { ...c, enabled } : c));
    render();
    try {
      const res = await apiPatch(`/api/assistant/concerns/${encodeURIComponent(id)}`, { enabled });
      if (destroyed) return;
      if (res?.concern) {
        const norm = normalizeConcern(res.concern);
        state.concerns = state.concerns.map((c) => (c.id === id ? norm : c));
      }
      notify(enabled ? '已启用该精细条目' : '已暂停该精细条目', 'info');
    } catch (err) {
      if (destroyed) return;
      state.concerns = state.concerns.map((c) => (c.id === id ? prev : c));
      notify(`切换状态失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyConcernIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function deleteMiniConcern(id) {
    if (!id || state.busyConcernIds.has(id) || destroyed) return;
    readDraftFromDom();
    state.busyConcernIds.add(id);
    render();
    try {
      await apiDelete(`/api/assistant/concerns/${encodeURIComponent(id)}`);
      if (destroyed) return;
      state.concerns = state.concerns.filter((c) => c.id !== id);
      state.confirmDeleteConcernId = null;
      if (state.editingConcernId === id) {
        state.concernFormOpen = false;
        state.editingConcernId = null;
        state.concernDraft = null;
      }
      notify('已删除精细关注条目', 'info');
    } catch (err) {
      if (destroyed) return;
      notify(`删除失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyConcernIds.delete(id);
      if (!destroyed) render();
    }
  }

  function renderMiniConcernsBar() {
    const count = state.concerns.length;
    const activeCount = state.concerns.filter((c) => c.enabled).length;
    const d = state.concernDraft;

    const formHtml =
      state.concernFormOpen && d
        ? `
      <div class="kp-inline-form kp-mini-concern-form" data-kp-mini-concern-form="1">
        <div class="kp-inline-form-title">
          <span>${state.editingConcernId ? '编辑精细关注条目' : '新增精细关注条目'}</span>
          <button type="button" class="kp-icon-btn" data-kp-action="close-mini-concern" aria-label="关闭">${svgIcon('x', 13)}</button>
        </div>
        <div class="kp-field">
          <label class="kp-label"><span>关注主题</span><span class="kp-label-hint">2–60 字</span></label>
          <input class="kp-input${state.concernErrors.title ? ' is-invalid' : ''}" type="text" data-kp-mcf="title" value="${esc(d.title)}" placeholder="如：域名与服务器续费账单" maxlength="60" />
          ${state.concernErrors.title ? `<span class="kp-err-text">${esc(state.concernErrors.title)}</span>` : ''}
        </div>
        <div class="kp-field">
          <label class="kp-label"><span>关注规则</span><span class="kp-label-hint">信号 / 阈值 / 发件人</span></label>
          <textarea class="kp-textarea${state.concernErrors.criteria ? ' is-invalid' : ''}" rows="2" data-kp-mcf="criteria" placeholder="描述需要独立冷却或指定触达级别的规则…" maxlength="500">${esc(d.criteria)}</textarea>
          ${state.concernErrors.criteria ? `<span class="kp-err-text">${esc(state.concernErrors.criteria)}</span>` : ''}
        </div>
        <div class="kp-field">
          <label class="kp-label"><span>关联数据源</span><span class="kp-label-hint">至少选 1 项</span></label>
          <div class="kp-chip-group">
            ${SOURCE_OPTIONS.map((s) => {
              const selected = d.sources.includes(s.key);
              return `<button type="button" class="kp-chip-toggle${selected ? ' is-selected' : ''}" data-kp-action="toggle-mcf-source" data-source="${esc(s.key)}">${esc(s.label)}</button>`;
            }).join('')}
          </div>
          ${state.concernErrors.sources ? `<span class="kp-err-text">${esc(state.concernErrors.sources)}</span>` : ''}
        </div>
        <div class="kp-grid-3">
          <div class="kp-field">
            <label class="kp-label">触达方式</label>
            <select class="kp-select" data-kp-mcf="notifyLevel">
              ${NOTIFY_LEVELS.map((n) => `<option value="${esc(n.key)}"${d.notifyLevel === n.key ? ' selected' : ''}>${esc(n.label)}</option>`).join('')}
            </select>
          </div>
          <div class="kp-field">
            <label class="kp-label">优先级</label>
            <select class="kp-select" data-kp-mcf="priority">
              ${PRIORITIES.map((p) => `<option value="${esc(p.key)}"${d.priority === p.key ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
          </div>
          <div class="kp-field">
            <label class="kp-label"><span>冷却（分钟）</span><span class="kp-label-hint">30–10080</span></label>
            <input class="kp-input${state.concernErrors.cooldownMinutes ? ' is-invalid' : ''}" type="number" min="30" max="10080" step="30" data-kp-mcf="cooldownMinutes" value="${esc(d.cooldownMinutes)}" />
            ${state.concernErrors.cooldownMinutes ? `<span class="kp-err-text">${esc(state.concernErrors.cooldownMinutes)}</span>` : ''}
          </div>
        </div>
        <div class="kp-form-actions">
          <button type="button" class="kp-btn is-sm is-ghost" data-kp-action="close-mini-concern" ${state.savingConcern ? 'disabled' : ''}>取消</button>
          <button type="button" class="kp-btn is-sm is-primary" data-kp-action="save-mini-concern" ${state.savingConcern ? 'disabled' : ''}>
            ${state.savingConcern ? `${svgIcon('refresh', 12, 'kp-spin')} 保存中…` : `${svgIcon('check', 12)} 保存条目`}
          </button>
        </div>
      </div>
    `
        : '';

    const listHtml = state.concerns.length
      ? `
      <div class="kp-mini-concerns-list">
        ${state.concerns
          .map((c) => {
            const busy = state.busyConcernIds.has(c.id);
            const notifyMeta = NOTIFY_MAP[c.notifyLevel] || { label: c.notifyLevel, tone: 'neutral' };
            const prioMeta = PRIORITY_MAP[c.priority] || { label: c.priority, tone: 'neutral' };
            const confirmingDel = state.confirmDeleteConcernId === c.id;
            return `
              <div class="kp-mini-concern-row${c.enabled ? '' : ' is-paused'}">
                <div class="kp-mini-concern-main">
                  <div class="kp-mini-concern-top">
                    <span class="kp-mini-concern-title">${esc(c.title)}</span>
                    <span class="kp-pill is-sm is-${esc(notifyMeta.tone)}">${esc(notifyMeta.label)}</span>
                    ${c.priority === 'high' ? `<span class="kp-pill is-sm is-${esc(prioMeta.tone)}">${esc(prioMeta.label)}</span>` : ''}
                    <span class="kp-mini-concern-cool">冷却 ${esc(c.cooldownMinutes)}m</span>
                  </div>
                  ${c.criteria ? `<p class="kp-mini-concern-criteria">${esc(c.criteria)}</p>` : ''}
                  ${
                    c.sources.length
                      ? `<div class="kp-mini-concern-tags">${c.sources.map((s) => `<span class="kp-pill is-sm is-neutral">${esc(SOURCE_MAP[s]?.label || s)}</span>`).join('')}</div>`
                      : ''
                  }
                </div>
                <div class="kp-mini-concern-ops">
                  <label class="kp-switch" title="${c.enabled ? '暂停条目' : '启用条目'}">
                    <input type="checkbox" data-kp-mini-toggle-concern="${esc(c.id)}" ${c.enabled ? 'checked' : ''} ${busy ? 'disabled' : ''} />
                    <span class="kp-switch-track"></span>
                  </label>
                  <button type="button" class="kp-icon-btn" data-kp-action="edit-mini-concern" data-id="${esc(c.id)}" title="编辑" ${busy ? 'disabled' : ''}>${svgIcon('edit', 13)}</button>
                  <button type="button" class="kp-icon-btn is-danger" data-kp-action="ask-del-mini-concern" data-id="${esc(c.id)}" title="删除" ${busy ? 'disabled' : ''}>${svgIcon('trash', 13)}</button>
                </div>
                ${
                  confirmingDel
                    ? `
                  <div class="kp-confirm-bar kp-mini-concern-confirm">
                    <span>确认删除「${esc(c.title)}」？</span>
                    <div class="kp-confirm-actions">
                      <button type="button" class="kp-btn is-xs is-ghost" data-kp-action="cancel-del-mini-concern" ${busy ? 'disabled' : ''}>取消</button>
                      <button type="button" class="kp-btn is-xs is-danger" data-kp-action="confirm-del-mini-concern" data-id="${esc(c.id)}" ${busy ? 'disabled' : ''}>确认删除</button>
                    </div>
                  </div>
                `
                    : ''
                }
              </div>
            `;
          })
          .join('')}
      </div>
    `
      : `<p class="kp-mini-concerns-empty">暂无精细关注条目。大多数场景直接写上方「我的动态关注清单」即可；需要单独指定冷却时长或触达级别时可在此补充。</p>`;

    return `
      <div class="kp-mini-concerns${state.concernsCollapsed ? ' is-collapsed' : ''}" data-kp-mini-concerns="1">
        <button type="button" class="kp-mini-concerns-head" data-kp-action="toggle-mini-concerns" aria-expanded="${state.concernsCollapsed ? 'false' : 'true'}">
          <span class="kp-mini-concerns-head-left">
            ${svgIcon('layers', 13)}
            <span class="kp-mini-concerns-title">精细关注条目 (${esc(count)} 条 · 可选)</span>
            ${count > 0 && activeCount !== count ? `<span class="kp-pill is-sm is-neutral">启用 ${esc(activeCount)}</span>` : ''}
            <span class="kp-mini-concerns-sub">可为单项配置独立冷却或触达级别</span>
          </span>
          <span class="kp-collapse-chevron">${svgIcon('chevron-down', 14)}</span>
        </button>
        <div class="kp-mini-concerns-body">
          <div class="kp-mini-concerns-toolbar">
            <span class="kp-mini-concerns-hint">与上方手写清单共同生效，改动即刻保存</span>
            <button type="button" class="kp-btn is-xs is-soft" data-kp-action="open-mini-concern">
              ${svgIcon('plus', 12)} 新增精细条目
            </button>
          </div>
          ${formHtml}
          ${listHtml}
        </div>
      </div>
    `;
  }

  function computeRuntimeBadge(cfg) {
    if (!cfg.enabled) {
      return { dot: '', pillTone: 'neutral', text: '已关闭' };
    }
    if (isCurrentlyInDnd(cfg.dndStart, cfg.dndEnd)) {
      return { dot: 'is-dnd', pillTone: 'indigo', text: `夜间静默中 (${cfg.dndStart}–${cfg.dndEnd})` };
    }
    return { dot: 'is-live', pillTone: 'ok', text: `主动运行中 · 早报 ${cfg.morningBriefTime} / 晚报 ${cfg.eveningBriefTime}` };
  }

  function render() {
    if (destroyed) return;
    const badge = computeRuntimeBadge(state.config);
    const d = state.draft;
    const errs = state.fieldErrors;
    const focusLen = String(d.focusInstructions || '').length;

    let bodyHtml = '';
    if (state.loading) {
      bodyHtml = `
        <div class="kp-skel-wrap">
          <div class="kp-skel is-lg"></div>
          <div class="kp-skel is-md"></div>
          <div class="kp-skel is-sm"></div>
        </div>
      `;
    } else if (state.error) {
      bodyHtml = `
        <div class="kp-error-bar">
          <span>${svgIcon('alert', 14)} ${esc(state.error)}</span>
          <button type="button" class="kp-btn is-sm" data-kp-action="retry-settings">重试</button>
        </div>
      `;
    } else {
      bodyHtml = `
        <form class="kp-settings-form" data-kp-settings-form="1" novalidate>
          <!-- 1. Compact Top Master-Enable Bar -->
          <div class="kp-master-bar">
            <div class="kp-toggle-info">
              <span class="kp-toggle-title">启用小黑主动中枢</span>
              <span class="kp-toggle-desc">开启后按下方关注清单低频巡检已授权数据源，并按节律推送早晚简报与主动提醒</span>
            </div>
            <label class="kp-switch is-lg">
              <input type="checkbox" data-kp-sf="enabled" ${d.enabled ? 'checked' : ''} />
              <span class="kp-switch-track"></span>
            </label>
          </div>

          <!-- 2. Hero Section: Freeform Handwritten Focus Memo -->
          <div class="kp-group kp-focus-card">
            <div class="kp-group-head kp-focus-head">
              <div class="kp-focus-head-left">
                ${svgIcon('sparkles', 14)}
                <span>我的动态关注清单</span>
                <span class="kp-pill is-sm is-accent">随时可改 · 保存即生效</span>
              </div>
              <span class="kp-focus-count${focusLen >= 3600 ? ' is-near-limit' : ''}" data-kp-focus-count="1">${esc(focusLen)} / 4000</span>
            </div>
            <div class="kp-group-body kp-focus-body">
              <p class="kp-focus-intro">用大白话写下你想让小黑重点盯紧什么、直接忽略什么，以及近期关心的事；每次巡检初筛与简报整理都会优先遵循这份清单。</p>
              <textarea
                class="kp-textarea kp-focus-memo${errs.focusInstructions ? ' is-invalid' : ''}"
                data-kp-sf="focusInstructions"
                rows="6"
                maxlength="4000"
                placeholder="${esc(FOCUS_MEMO_PLACEHOLDER)}"
              >${esc(d.focusInstructions || '')}</textarea>
              ${errs.focusInstructions ? `<span class="kp-err-text">${esc(errs.focusInstructions)}</span>` : ''}
              <div class="kp-focus-meta">
                <span class="kp-focus-chips-label">快捷灵感（点击追加一行，不会覆盖已有内容）</span>
                <div class="kp-focus-chips">
                  ${FOCUS_INSPIRATION_CHIPS.map(
                    (chip, idx) =>
                      `<button type="button" class="kp-focus-chip" data-kp-action="append-focus-chip" data-chip-idx="${idx}">${esc(chip.label)}</button>`
                  ).join('')}
                </div>
              </div>
            </div>
          </div>

          <!-- Optional Collapsible Structured Concerns Bar -->
          ${renderMiniConcernsBar()}

          <!-- 3. Streamlined Data Source Permission Master Switches -->
          <div class="kp-group kp-sources-card">
            <div class="kp-group-head kp-sources-head">
              <span>数据源权限总闸</span>
              <span class="kp-group-head-sub">仅控制小黑有权读取哪些数据源；具体关注什么、忽略什么，由上方「我的动态关注清单」决定</span>
            </div>
            <div class="kp-group-body">
              <div class="kp-source-grid">
                ${SETTINGS_SOURCES.map(
                  (src) => `
                  <label class="kp-source-item">
                    <div class="kp-source-item-info">
                      <span class="kp-source-item-title">${esc(src.title)}</span>
                      <span class="kp-source-item-hint">${esc(src.hint)}</span>
                    </div>
                    <span class="kp-switch">
                      <input type="checkbox" data-kp-sf-src="${esc(src.key)}" ${d.sources[src.key] ? 'checked' : ''} />
                      <span class="kp-switch-track"></span>
                    </span>
                  </label>
                `
                ).join('')}
              </div>
            </div>
          </div>

          <!-- 3b. Assistant Age-Based Auto-Fold (Dot Continuous Context Mode) -->
          <div class="kp-group kp-autofold-card">
            <div class="kp-group-head kp-autofold-head">
              <div class="kp-autofold-head-left">
                ${svgIcon('calendar', 14)}
                <span>总助理超期消息自动折叠（Dot 连续模式）</span>
                <span class="kp-pill is-sm ${d.assistantAutoFoldEnabled ? 'is-teal' : 'is-neutral'}" data-kp-autofold-badge="1">${d.assistantAutoFoldEnabled ? `保留 ${esc(Number.isFinite(Number(d.assistantAutoFoldDays)) ? Math.round(Number(d.assistantAutoFoldDays)) : 7)} 天` : '已暂停自动折叠'}</span>
              </div>
              <label class="kp-switch" title="${d.assistantAutoFoldEnabled ? '关闭每日自动折叠' : '开启每日自动折叠'}">
                <input type="checkbox" data-kp-sf="assistantAutoFoldEnabled" ${d.assistantAutoFoldEnabled ? 'checked' : ''} />
                <span class="kp-switch-track"></span>
              </label>
            </div>
            <div class="kp-group-body kp-autofold-body">
              <p class="kp-autofold-desc">仅对「主助理 · 小黑」生效，已取消 30 分钟静默硬切分，保持连续对话体验；每天凌晨自动将超过保留天数的旧消息按日期折叠，并在折叠前先提炼长期记忆，防止重要信息遗漏。</p>
              <div class="kp-autofold-controls${d.assistantAutoFoldEnabled ? '' : ' is-disabled'}" data-kp-autofold-controls="1">
                <div class="kp-autofold-days-row">
                  <label class="kp-autofold-days-label" for="kpAutoFoldDaysInput">活跃窗口保留天数</label>
                  <div class="kp-autofold-days-input-wrap">
                    <input
                      id="kpAutoFoldDaysInput"
                      class="kp-input kp-autofold-days-input${errs.assistantAutoFoldDays ? ' is-invalid' : ''}"
                      type="number"
                      min="1"
                      max="30"
                      step="1"
                      data-kp-sf="assistantAutoFoldDays"
                      value="${esc(d.assistantAutoFoldDays)}"
                    />
                    <span class="kp-autofold-days-unit">天（1–30）</span>
                  </div>
                </div>
                <div class="kp-chip-group kp-autofold-presets" role="group" aria-label="快捷保留天数">
                  ${AUTO_FOLD_DAY_PRESETS.map(
                    (days) =>
                      `<button type="button" class="kp-chip-toggle kp-autofold-preset${Number(d.assistantAutoFoldDays) === days ? ' is-selected' : ''}" data-kp-action="set-autofold-days" data-days="${days}">${days} 天</button>`
                  ).join('')}
                </div>
              </div>
              ${errs.assistantAutoFoldDays ? `<span class="kp-err-text">${esc(errs.assistantAutoFoldDays)}</span>` : ''}
              <div class="kp-autofold-footer">
                <span class="kp-autofold-status">
                  ${svgIcon('clock', 12)}
                  <span>${esc(formatAutoFoldStatusLine(state.config))}</span>
                </span>
                <button type="button" class="kp-btn is-sm is-soft" data-kp-action="manual-autofold" ${state.folding ? 'disabled' : ''}>
                  ${svgIcon(state.folding ? 'refresh' : 'archive', 13, state.folding ? 'kp-spin' : '')}
                  <span>${state.folding ? '检查折叠中…' : '立即检查折叠'}</span>
                </button>
              </div>
            </div>
          </div>

          <!-- 4. Default-Collapsed Advanced Settings -->
          <div class="kp-advanced-card${state.advancedCollapsed ? ' is-collapsed' : ''}">
            <button type="button" class="kp-advanced-head" data-kp-action="toggle-advanced" aria-expanded="${state.advancedCollapsed ? 'false' : 'true'}">
              <div class="kp-advanced-head-left">
                <span class="kp-advanced-title">高级设置</span>
                <span class="kp-advanced-summary" data-kp-advanced-summary="1">${esc(formatAdvancedSummary(d))}</span>
              </div>
              <span class="kp-collapse-chevron">${svgIcon('chevron-down', 14)}</span>
            </button>
            <div class="kp-advanced-body">
              <div class="kp-advanced-section">
                <div class="kp-advanced-sec-title">早晚报节律与夜间免打扰</div>
                <div class="kp-grid-2">
                  <div class="kp-field">
                    <label class="kp-label">早报时间</label>
                    <input class="kp-input${errs.morningBriefTime ? ' is-invalid' : ''}" type="time" data-kp-sf="morningBriefTime" value="${esc(d.morningBriefTime)}" />
                    ${errs.morningBriefTime ? `<span class="kp-err-text">${esc(errs.morningBriefTime)}</span>` : ''}
                  </div>
                  <div class="kp-field">
                    <label class="kp-label">晚报时间</label>
                    <input class="kp-input${errs.eveningBriefTime ? ' is-invalid' : ''}" type="time" data-kp-sf="eveningBriefTime" value="${esc(d.eveningBriefTime)}" />
                    ${errs.eveningBriefTime ? `<span class="kp-err-text">${esc(errs.eveningBriefTime)}</span>` : ''}
                  </div>
                  <div class="kp-field">
                    <label class="kp-label">免打扰开始</label>
                    <input class="kp-input${errs.dndStart ? ' is-invalid' : ''}" type="time" data-kp-sf="dndStart" value="${esc(d.dndStart)}" />
                    ${errs.dndStart ? `<span class="kp-err-text">${esc(errs.dndStart)}</span>` : ''}
                  </div>
                  <div class="kp-field">
                    <label class="kp-label">免打扰结束</label>
                    <input class="kp-input${errs.dndEnd ? ' is-invalid' : ''}" type="time" data-kp-sf="dndEnd" value="${esc(d.dndEnd)}" />
                    ${errs.dndEnd ? `<span class="kp-err-text">${esc(errs.dndEnd)}</span>` : ''}
                  </div>
                </div>
              </div>

              <div class="kp-advanced-section">
                <div class="kp-advanced-sec-title">频率与提醒阈值</div>
                <div class="kp-grid-3">
                  <div class="kp-field">
                    <label class="kp-label"><span>Gmail 检查间隔（分钟）</span><span class="kp-label-hint">15–720</span></label>
                    <input class="kp-input${errs.gmailPollMinutes ? ' is-invalid' : ''}" type="number" min="15" max="720" step="5" data-kp-sf="gmailPollMinutes" value="${esc(d.gmailPollMinutes)}" />
                    ${errs.gmailPollMinutes ? `<span class="kp-err-text">${esc(errs.gmailPollMinutes)}</span>` : ''}
                  </div>
                  <div class="kp-field">
                    <label class="kp-label"><span>大额账单阈值（元）</span><span class="kp-label-hint">0 为关闭</span></label>
                    <input class="kp-input${errs.ledgerAlertAmount ? ' is-invalid' : ''}" type="number" min="0" max="1000000" step="50" data-kp-sf="ledgerAlertAmount" value="${esc(d.ledgerAlertAmount)}" />
                    ${errs.ledgerAlertAmount ? `<span class="kp-err-text">${esc(errs.ledgerAlertAmount)}</span>` : ''}
                  </div>
                  <div class="kp-field">
                    <label class="kp-label"><span>每小时主动私聊上限</span><span class="kp-label-hint">1–10 条</span></label>
                    <input class="kp-input${errs.maxProactivePerHour ? ' is-invalid' : ''}" type="number" min="1" max="10" step="1" data-kp-sf="maxProactivePerHour" value="${esc(d.maxProactivePerHour)}" />
                    ${errs.maxProactivePerHour ? `<span class="kp-err-text">${esc(errs.maxProactivePerHour)}</span>` : ''}
                  </div>
                </div>
              </div>

              <div class="kp-advanced-section">
                <div class="kp-advanced-sec-title">后台初筛模型策略</div>
                <div class="kp-grid-2">
                  <div class="kp-field">
                    <label class="kp-label">模型路由策略</label>
                    <select class="kp-select" data-kp-sf="triageModelPolicy">
                      <option value="free_first"${d.triageModelPolicy === 'free_first' ? ' selected' : ''}>免费 / Flash 优先（推荐）</option>
                      <option value="flash_only"${d.triageModelPolicy === 'flash_only' ? ' selected' : ''}>仅 Flash 低价模型</option>
                      <option value="custom"${d.triageModelPolicy === 'custom' ? ' selected' : ''}>自定义模型</option>
                    </select>
                  </div>
                  <div class="kp-field" data-kp-custom-model-wrap="1" style="${d.triageModelPolicy === 'custom' ? '' : 'display:none;'}">
                    <label class="kp-label">自定义模型 ID</label>
                    <input class="kp-input${errs.customTriageModel ? ' is-invalid' : ''}" type="text" data-kp-sf="customTriageModel" value="${esc(d.customTriageModel)}" placeholder="例如：gemini-2.5-flash" />
                    ${errs.customTriageModel ? `<span class="kp-err-text">${esc(errs.customTriageModel)}</span>` : ''}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="kp-settings-footer">
            <span class="kp-settings-status-note${state.dirty ? ' is-dirty' : ''}">${state.dirty ? '有未保存的更改' : '保存后立即生效，下次巡检与简报将按新清单执行'}</span>
            <button type="submit" class="kp-btn is-primary" ${state.saving ? 'disabled' : ''}>
              ${state.saving ? `${svgIcon('refresh', 13, 'kp-spin')} 保存中…` : `${svgIcon('check', 13)} 保存设置`}
            </button>
          </div>
        </form>
      `;
    }

    containerEl.innerHTML = `
      <section class="kp-root kp-card kp-settings" aria-label="小黑主动中枢设置">
        <header class="kp-settings-head">
          <div class="kp-settings-head-left">
            <div class="kp-settings-title-row">
              <span class="kp-dot ${badge.dot}"></span>
              <h3 class="kp-settings-title">小黑主动中枢</h3>
              <span class="kp-pill is-${esc(badge.pillTone)}">${esc(badge.text)}</span>
            </div>
            <p class="kp-settings-sub">用自然语言随时调整小黑的关注重点与过滤偏好，遵循数据源授权与夜间免打扰。</p>
          </div>
          <div class="kp-settings-head-actions">
            <button type="button" class="kp-btn is-sm" data-kp-action="manual-scan" ${state.scanning ? 'disabled' : ''}>
              ${svgIcon('radar', 13, state.scanning ? 'kp-spin' : '')}
              <span>${state.scanning ? '巡检中…' : '立即巡检'}</span>
            </button>
            <button type="button" class="kp-btn is-sm is-soft" data-kp-action="manual-briefing" ${state.generating ? 'disabled' : ''}>
              ${svgIcon('sparkles', 13, state.generating ? 'kp-spin' : '')}
              <span>${state.generating ? '生成中…' : '立即生成简报'}</span>
            </button>
          </div>
        </header>
        ${bodyHtml}
      </section>
    `;
  }

  function onClick(e) {
    const btn = e.target.closest('[data-kp-action]');
    if (!btn || !containerEl.contains(btn)) return;
    const action = btn.getAttribute('data-kp-action');
    const id = btn.getAttribute('data-id');

    switch (action) {
      case 'retry-settings':
        loadAll();
        return;
      case 'manual-scan':
        runManualScan();
        return;
      case 'manual-briefing':
        runGenerateBriefing();
        return;
      case 'manual-autofold':
        runManualAutoFold();
        return;
      case 'set-autofold-days': {
        const days = Number(btn.getAttribute('data-days'));
        if (Number.isFinite(days) && days >= 1 && days <= 30) {
          readDraftFromDom();
          state.draft.assistantAutoFoldDays = Math.round(days);
          state.dirty = true;
          const inputEl = containerEl.querySelector('[data-kp-sf="assistantAutoFoldDays"]');
          if (inputEl) inputEl.value = String(Math.round(days));
          if (state.fieldErrors.assistantAutoFoldDays) {
            delete state.fieldErrors.assistantAutoFoldDays;
            render();
          } else {
            updateLiveStatusDom();
          }
        }
        return;
      }
      case 'append-focus-chip': {
        const idx = Number(btn.getAttribute('data-chip-idx'));
        if (Number.isInteger(idx)) appendFocusChip(idx);
        return;
      }
      case 'toggle-advanced':
        readDraftFromDom();
        state.advancedCollapsed = !state.advancedCollapsed;
        render();
        return;
      case 'toggle-mini-concerns':
        readDraftFromDom();
        state.concernsCollapsed = !state.concernsCollapsed;
        render();
        return;
      case 'open-mini-concern':
        openMiniConcernForm(null);
        return;
      case 'close-mini-concern':
        readDraftFromDom();
        state.concernFormOpen = false;
        state.editingConcernId = null;
        state.concernDraft = null;
        state.concernErrors = {};
        render();
        return;
      case 'toggle-mcf-source': {
        readDraftFromDom();
        syncMiniConcernDraftFromDom();
        const src = btn.getAttribute('data-source');
        if (src && state.concernDraft) {
          const list = state.concernDraft.sources;
          const pos = list.indexOf(src);
          if (pos >= 0) list.splice(pos, 1);
          else list.push(src);
          render();
        }
        return;
      }
      case 'save-mini-concern':
        saveMiniConcern();
        return;
      case 'edit-mini-concern': {
        const c = state.concerns.find((x) => x.id === id);
        if (c) openMiniConcernForm(c);
        return;
      }
      case 'ask-del-mini-concern':
        readDraftFromDom();
        state.confirmDeleteConcernId = state.confirmDeleteConcernId === id ? null : id;
        render();
        return;
      case 'cancel-del-mini-concern':
        readDraftFromDom();
        state.confirmDeleteConcernId = null;
        render();
        return;
      case 'confirm-del-mini-concern':
        if (id) deleteMiniConcern(id);
        return;
      default:
        break;
    }
  }

  function onInput(e) {
    if (!e.target.closest('[data-kp-settings-form]')) return;
    if (e.target.closest('[data-kp-mini-concerns]')) return;

    if (e.target.matches('[data-kp-sf="focusInstructions"]')) {
      const val = String(e.target.value || '').slice(0, 4000);
      state.draft.focusInstructions = val;
      state.dirty = true;
      updateFocusCounterDom(val.length);
      updateLiveStatusDom();
      return;
    }

    readDraftFromDom();
    state.dirty = true;
    updateLiveStatusDom();
  }

  function onChange(e) {
    const miniToggle = e.target.closest('[data-kp-mini-toggle-concern]');
    if (miniToggle && containerEl.contains(miniToggle)) {
      const id = miniToggle.getAttribute('data-kp-mini-toggle-concern');
      toggleMiniConcernEnabled(id, Boolean(miniToggle.checked));
      return;
    }

    if (!e.target.closest('[data-kp-settings-form]')) return;
    if (e.target.closest('[data-kp-mini-concerns]')) return;

    readDraftFromDom();
    state.dirty = true;
    // Toggle custom model input visibility live without full re-render
    if (e.target.matches('[data-kp-sf="triageModelPolicy"]')) {
      const wrap = containerEl.querySelector('[data-kp-custom-model-wrap]');
      if (wrap) {
        wrap.style.display = e.target.value === 'custom' ? '' : 'none';
      }
    }
    updateLiveStatusDom();
  }

  function onSubmit(e) {
    if (!e.target.matches('[data-kp-settings-form]')) return;
    e.preventDefault();
    saveSettings();
  }

  containerEl.addEventListener('click', onClick);
  containerEl.addEventListener('input', onInput);
  containerEl.addEventListener('change', onChange);
  containerEl.addEventListener('submit', onSubmit);
  loadAll();

  return {
    refresh: () => loadAll({ silent: true }),
    destroy() {
      destroyed = true;
      containerEl.removeEventListener('click', onClick);
      containerEl.removeEventListener('input', onInput);
      containerEl.removeEventListener('change', onChange);
      containerEl.removeEventListener('submit', onSubmit);
      containerEl.innerHTML = '';
    },
  };
}

/* ============================================================================
 * 5. Export 4: mountRoleMemoryPanel (AI Settings -> Role Detail Card)
 * ============================================================================ */

export function mountRoleMemoryPanel(containerEl, { roleId, roleName, toast } = {}) {
  if (!containerEl) return { refresh: async () => {}, destroy: () => {} };

  const notify = (msg, type = 'info') => {
    try {
      (toast || defaultToast)(msg, type);
    } catch {
      /* ignore */
    }
  };

  let destroyed = false;
  const activeRoleId = String(roleId || 'chief').trim() || 'chief';
  const activeRoleName = String(roleName || activeRoleId || '当前角色').trim();

  const state = {
    loading: true,
    error: '',
    viewingScope: 'role', // 'role' | 'global'
    roleProfile: normalizeMemoryProfile(null, activeRoleId),
    globalProfile: normalizeMemoryProfile(null, 'global'),
    roleMemories: [],
    globalMemories: [],

    // Summary editor & actions
    editingSummary: false,
    summaryDraft: '',
    summaryDraftLocked: true,
    savingSummary: false,
    togglingLock: false,
    consolidating: false,

    // Atomic memories CRUD
    addFormOpen: false,
    addDraft: { category: 'preference', content: '', pinned: true },
    addError: '',
    savingAdd: false,
    editingMemId: null,
    editMemDraft: null,
    editMemError: '',
    confirmDeleteMemId: null,
    busyMemIds: new Set(),
  };

  function getViewingId() {
    return state.viewingScope === 'global' ? 'global' : activeRoleId;
  }

  function getActiveProfile() {
    return state.viewingScope === 'global' ? state.globalProfile : state.roleProfile;
  }

  function setActiveProfile(profile) {
    if (state.viewingScope === 'global') {
      state.globalProfile = normalizeMemoryProfile(profile, 'global');
    } else {
      state.roleProfile = normalizeMemoryProfile(profile, activeRoleId);
    }
  }

  function getActiveMemories() {
    return state.viewingScope === 'global' ? state.globalMemories : state.roleMemories;
  }

  function setActiveMemories(list) {
    if (state.viewingScope === 'global') {
      state.globalMemories = list;
    } else {
      state.roleMemories = list;
    }
  }

  function extractMemoriesArray(res, fallbackScope) {
    const raw = Array.isArray(res?.memories) ? res.memories : Array.isArray(res) ? res : [];
    return raw
      .map((item) =>
        normalizeMemory({
          scope: fallbackScope,
          roleId: fallbackScope === 'global' ? '' : activeRoleId,
          ...(item || {}),
        })
      )
      .filter((m) => m.status !== 'deleted' && m.status !== 'superseded');
  }

  async function loadData({ silent = false } = {}) {
    if (destroyed) return;
    if (!silent) {
      state.loading = true;
      render();
    }
    state.error = '';
    try {
      const [profRes, roleMemRes, globalMemRes] = await Promise.all([
        apiGet(`/api/assistant/memory-profiles?roleId=${encodeURIComponent(activeRoleId)}`),
        apiGet(`/api/assistant/memories?scope=role&roleId=${encodeURIComponent(activeRoleId)}`),
        apiGet('/api/assistant/memories?scope=global'),
      ]);
      if (destroyed) return;

      const profilesArr = Array.isArray(profRes?.profiles) ? profRes.profiles : [];
      const fallbackRoleProf = profilesArr.find((p) => (p.roleId ?? p.role_id) === activeRoleId);
      const fallbackGlobalProf = profilesArr.find((p) => (p.roleId ?? p.role_id) === 'global');

      state.roleProfile = normalizeMemoryProfile(profRes?.profile || fallbackRoleProf, activeRoleId);
      state.globalProfile = normalizeMemoryProfile(profRes?.globalProfile || fallbackGlobalProf, 'global');
      state.roleMemories = extractMemoriesArray(roleMemRes, 'role');
      state.globalMemories = extractMemoriesArray(globalMemRes, 'global');
      state.loading = false;
    } catch (err) {
      if (destroyed) return;
      state.loading = false;
      state.error = err?.message || '读取角色长期记忆失败，请稍后重试';
    }
    render();
  }

  async function handleConsolidate() {
    if (state.consolidating || destroyed) return;
    const viewingId = getViewingId();
    const profile = getActiveProfile();
    if (profile.locked) {
      notify('当前摘要已锁定，请先关闭「已锁定」开关后再重新浓缩整理', 'warn');
      return;
    }
    state.consolidating = true;
    render();
    try {
      const res = await apiPost(`/api/assistant/memory-profiles/${encodeURIComponent(viewingId)}/consolidate`, {
        force: true,
      });
      if (destroyed) return;
      if (res?.profile) {
        if (viewingId === 'global') {
          state.globalProfile = normalizeMemoryProfile(res.profile, 'global');
        } else {
          state.roleProfile = normalizeMemoryProfile(res.profile, activeRoleId);
        }
      }
      if (res?.skipped) {
        notify(res.reason || '当前暂无新记忆需要重新浓缩', 'info');
      } else {
        notify(
          viewingId === 'global'
            ? '已完成「全局个人习惯」浓缩整理'
            : `已完成「${activeRoleName}」长期记忆浓缩整理`,
          'ok'
        );
      }
    } catch (err) {
      if (destroyed) return;
      notify(`浓缩整理失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.consolidating = false;
      if (!destroyed) render();
    }
  }

  async function handleToggleLock(nextLocked) {
    if (state.togglingLock || destroyed) return;
    const viewingId = getViewingId();
    const prev = getActiveProfile();
    state.togglingLock = true;
    setActiveProfile({ ...prev, locked: nextLocked });
    render();
    try {
      const res = await apiPut(`/api/assistant/memory-profiles/${encodeURIComponent(viewingId)}`, {
        summaryMd: prev.summaryMd,
        locked: nextLocked,
      });
      if (destroyed) return;
      const updated = res?.profile || { ...prev, locked: nextLocked };
      if (viewingId === 'global') {
        state.globalProfile = normalizeMemoryProfile(updated, 'global');
      } else {
        state.roleProfile = normalizeMemoryProfile(updated, activeRoleId);
      }
      notify(
        nextLocked ? '已锁定摘要，后台自动浓缩将保留当前内容' : '已解锁摘要，可自动或手动重新浓缩',
        'info'
      );
    } catch (err) {
      if (destroyed) return;
      setActiveProfile(prev);
      notify(`更新锁定状态失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.togglingLock = false;
      if (!destroyed) render();
    }
  }

  async function handleSaveSummary() {
    if (state.savingSummary || destroyed) return;
    const ta = containerEl.querySelector('[data-kp-rm-summary-input]');
    const lockCb = containerEl.querySelector('[data-kp-rm-summary-lock]');
    const summaryMd = String(ta ? ta.value : state.summaryDraft || '').slice(0, 4000);
    const locked = lockCb ? Boolean(lockCb.checked) : state.summaryDraftLocked;
    const viewingId = getViewingId();

    state.savingSummary = true;
    render();
    try {
      const res = await apiPut(`/api/assistant/memory-profiles/${encodeURIComponent(viewingId)}`, {
        summaryMd,
        locked,
      });
      if (destroyed) return;
      const updated = res?.profile || { ...getActiveProfile(), summaryMd, locked };
      if (viewingId === 'global') {
        state.globalProfile = normalizeMemoryProfile(updated, 'global');
      } else {
        state.roleProfile = normalizeMemoryProfile(updated, activeRoleId);
      }
      state.editingSummary = false;
      state.summaryDraft = '';
      notify('已保存精炼记忆摘要', 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(`保存摘要失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.savingSummary = false;
      if (!destroyed) render();
    }
  }

  async function handleSaveNewMemory() {
    if (state.savingAdd || destroyed) return;
    const form = containerEl.querySelector('[data-kp-rm-add-form]');
    if (form) {
      state.addDraft.category = form.querySelector('[data-kp-rm-af="category"]')?.value || 'preference';
      state.addDraft.content = form.querySelector('[data-kp-rm-af="content"]')?.value || '';
      state.addDraft.pinned = Boolean(form.querySelector('[data-kp-rm-af="pinned"]')?.checked);
    }
    const content = state.addDraft.content.trim();
    if (content.length < 2 || content.length > 300) {
      state.addError = '请输入 2–300 字的记忆内容';
      render();
      return;
    }

    const isGlobal = state.viewingScope === 'global';
    const scope = isGlobal ? 'global' : 'role';
    const payloadRoleId = isGlobal ? '' : activeRoleId;

    state.savingAdd = true;
    state.addError = '';
    render();
    try {
      const res = await apiPost('/api/assistant/memories', {
        category: state.addDraft.category,
        content,
        scope,
        roleId: payloadRoleId,
        pinned: state.addDraft.pinned,
      });
      if (destroyed) return;
      const created = normalizeMemory({
        scope,
        roleId: payloadRoleId,
        ...(res?.memory || res || {}),
      });
      if (isGlobal) {
        state.globalMemories = [created, ...state.globalMemories];
      } else {
        state.roleMemories = [created, ...state.roleMemories];
      }
      state.addFormOpen = false;
      state.addDraft = { category: 'preference', content: '', pinned: true };
      notify(isGlobal ? '已添加全局习惯条目' : `已添加「${activeRoleName}」专属记忆`, 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(`添加记忆失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.savingAdd = false;
      if (!destroyed) render();
    }
  }

  async function handlePinMemory(id, pinned) {
    if (!id || state.busyMemIds.has(id) || destroyed) return;
    state.busyMemIds.add(id);
    render();
    try {
      const res = await apiPatch(`/api/assistant/memories/${encodeURIComponent(id)}`, { pinned });
      if (destroyed) return;
      const curList = getActiveMemories();
      const updated = res?.memory
        ? normalizeMemory(res.memory)
        : { ...(curList.find((m) => m.id === id) || {}), pinned };
      setActiveMemories(curList.map((m) => (m.id === id ? updated : m)));
      notify(pinned ? '已锁定该记忆条目' : '已取消锁定', 'info');
    } catch (err) {
      if (destroyed) return;
      notify(`更新锁定状态失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyMemIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function handleSaveEditMemory(id) {
    if (!id || state.busyMemIds.has(id) || destroyed) return;
    const card = containerEl.querySelector(`[data-kp-rm-mem-edit="${CSS.escape(id)}"]`);
    const category = card?.querySelector('[data-kp-rm-ef="category"]')?.value || state.editMemDraft?.category || 'fact';
    const content = String(card?.querySelector('[data-kp-rm-ef="content"]')?.value || '').trim();
    if (content.length < 2 || content.length > 300) {
      state.editMemDraft = { category, content };
      state.editMemError = '请输入 2–300 字的记忆内容';
      render();
      return;
    }
    state.busyMemIds.add(id);
    state.editMemError = '';
    render();
    try {
      const res = await apiPatch(`/api/assistant/memories/${encodeURIComponent(id)}`, {
        category,
        content,
        pinned: true,
      });
      if (destroyed) return;
      const curList = getActiveMemories();
      const updated = res?.memory
        ? normalizeMemory(res.memory)
        : normalizeMemory({ ...(curList.find((m) => m.id === id) || {}), category, content, pinned: true });
      setActiveMemories(curList.map((m) => (m.id === id ? updated : m)));
      state.editingMemId = null;
      state.editMemDraft = null;
      notify('已更新并锁定记忆条目', 'ok');
    } catch (err) {
      if (destroyed) return;
      notify(`更新记忆失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyMemIds.delete(id);
      if (!destroyed) render();
    }
  }

  async function handleDeleteMemory(id) {
    if (!id || state.busyMemIds.has(id) || destroyed) return;
    state.busyMemIds.add(id);
    render();
    try {
      await apiDelete(`/api/assistant/memories/${encodeURIComponent(id)}`);
      if (destroyed) return;
      setActiveMemories(getActiveMemories().filter((m) => m.id !== id));
      state.confirmDeleteMemId = null;
      notify('已删除记忆条目', 'info');
    } catch (err) {
      if (destroyed) return;
      notify(`删除失败：${err?.message || '请重试'}`, 'danger');
    } finally {
      state.busyMemIds.delete(id);
      if (!destroyed) render();
    }
  }

  function renderSummarySection() {
    const isGlobal = state.viewingScope === 'global';
    const profile = getActiveProfile();
    const hasSummary = Boolean(profile.summaryMd && profile.summaryMd.trim());
    const draftLen = String(state.summaryDraft || '').length;

    if (state.editingSummary) {
      return `
        <div class="kp-role-summary-card is-editing">
          <div class="kp-role-summary-head">
            <div class="kp-role-summary-title-wrap">
              ${svgIcon(isGlobal ? 'globe' : 'book', 13)}
              <span class="kp-role-summary-title">${
                isGlobal ? '编辑全局个人习惯摘要' : `编辑「${esc(activeRoleName)}」精炼摘要`
              }</span>
            </div>
            <span class="kp-focus-count${draftLen >= 3600 ? ' is-near-limit' : ''}" data-kp-rm-summary-count="1">${esc(draftLen)} / 4000</span>
          </div>
          <div class="kp-role-summary-body">
            <textarea
              class="kp-textarea kp-role-summary-textarea"
              data-kp-rm-summary-input="1"
              rows="7"
              maxlength="4000"
              placeholder="用简明条目记录长期记忆与个人习惯（支持 # 标题、- 列表与 **加粗**）…"
            >${esc(state.summaryDraft)}</textarea>
            <div class="kp-role-summary-edit-foot">
              <label class="kp-label" style="justify-content:flex-start;gap:6px;cursor:pointer;">
                <input type="checkbox" data-kp-rm-summary-lock="1" ${state.summaryDraftLocked ? 'checked' : ''} />
                <span>保存后锁定摘要（防止后台自动浓缩覆盖）</span>
              </label>
              <div class="kp-form-actions" style="padding-top:0;">
                <button type="button" class="kp-btn is-sm is-ghost" data-kp-rm-action="cancel-edit-summary" ${state.savingSummary ? 'disabled' : ''}>取消</button>
                <button type="button" class="kp-btn is-sm is-primary" data-kp-rm-action="save-summary" ${state.savingSummary ? 'disabled' : ''}>
                  ${state.savingSummary ? `${svgIcon('refresh', 12, 'kp-spin')} 保存中…` : `${svgIcon('check', 12)} 保存摘要`}
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="kp-role-summary-card${profile.locked ? ' is-locked' : ''}">
        <div class="kp-role-summary-head">
          <div class="kp-role-summary-title-wrap">
            ${svgIcon(isGlobal ? 'globe' : 'book', 13)}
            <span class="kp-role-summary-title">${
              isGlobal ? '全局习惯 MEMORY 摘要（全角色共享）' : `${esc(activeRoleName)} 专属 MEMORY 摘要`
            }</span>
            <span class="kp-item-stat" title="${profile.lastConsolidatedAt ? esc(fmtDate(profile.lastConsolidatedAt)) : ''}">
              上次浓缩：${profile.lastConsolidatedAt ? esc(fmtRelative(profile.lastConsolidatedAt)) : '尚未浓缩'}
            </span>
          </div>
          <div class="kp-role-summary-ops">
            <label class="kp-role-lock-toggle" title="${profile.locked ? '已锁定，后台不会自动覆盖' : '未锁定，允许自动或手动浓缩更新'}">
              <span class="kp-role-lock-label">${profile.locked ? `${svgIcon('lock', 11)} 已锁定` : `${svgIcon('unlock', 11)} 自动更新`}</span>
              <span class="kp-switch">
                <input type="checkbox" data-kp-rm-lock="1" ${profile.locked ? 'checked' : ''} ${state.togglingLock ? 'disabled' : ''} />
                <span class="kp-switch-track"></span>
              </span>
            </label>
            <button type="button" class="kp-btn is-xs" data-kp-rm-action="start-edit-summary">
              ${svgIcon('edit', 11)} 编辑摘要
            </button>
          </div>
        </div>
        <div class="kp-role-summary-body">
          ${
            hasSummary
              ? renderSummaryMarkdownHtml(profile.summaryMd)
              : `<p class="kp-role-summary-empty">暂无浓缩摘要，随着对话自动沉淀或添加下方条目后，点击『立即浓缩整理』即可生成</p>`
          }
          ${
            profile.locked
              ? `<div class="kp-role-lock-note">${svgIcon('lock', 11)}<span>摘要已锁定：后台自动浓缩将保留你的内容；如需重新浓缩，请先关闭右侧锁定开关。</span></div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  function renderMemoriesSection() {
    const isGlobal = state.viewingScope === 'global';
    const list = getActiveMemories();

    const addFormHtml = state.addFormOpen
      ? `
        <div class="kp-inline-form kp-role-add-form" data-kp-rm-add-form="1">
          <div class="kp-inline-form-title">
            <span>${isGlobal ? '添加一条全局习惯（全角色共享）' : `添加一条「${esc(activeRoleName)}」专属记忆`}</span>
            <button type="button" class="kp-icon-btn" data-kp-rm-action="close-add-mem" aria-label="关闭">${svgIcon('x', 13)}</button>
          </div>
          <div class="kp-role-add-grid">
            <div class="kp-field">
              <label class="kp-label">分类</label>
              <select class="kp-select" data-kp-rm-af="category">
                ${MEMORY_CATEGORIES.map((c) => `<option value="${esc(c.key)}"${state.addDraft.category === c.key ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}
              </select>
            </div>
            <div class="kp-field">
              <label class="kp-label">记忆内容（2–300 字）</label>
              <input class="kp-input${state.addError ? ' is-invalid' : ''}" type="text" data-kp-rm-af="content" value="${esc(state.addDraft.content)}" placeholder="${
                isGlobal ? '如：回复尽量结论先行，不要冗长寒暄…' : '如：分析项目时优先给出风险与回滚方案…'
              }" maxlength="300" />
              ${state.addError ? `<span class="kp-err-text">${esc(state.addError)}</span>` : ''}
            </div>
          </div>
          <div class="kp-role-add-foot">
            <label class="kp-label" style="justify-content:flex-start;gap:6px;cursor:pointer;">
              <input type="checkbox" data-kp-rm-af="pinned" ${state.addDraft.pinned ? 'checked' : ''} />
              <span>固定锁定（后台自动提炼不会覆盖）</span>
            </label>
            <div class="kp-form-actions" style="padding-top:0;">
              <button type="button" class="kp-btn is-xs is-ghost" data-kp-rm-action="close-add-mem" ${state.savingAdd ? 'disabled' : ''}>取消</button>
              <button type="button" class="kp-btn is-xs is-primary" data-kp-rm-action="save-add-mem" ${state.savingAdd ? 'disabled' : ''}>
                ${state.savingAdd ? `${svgIcon('refresh', 11, 'kp-spin')} 保存中…` : `${svgIcon('check', 11)} 保存`}
              </button>
            </div>
          </div>
        </div>
      `
      : '';

    const listHtml = list.length
      ? `
        <div class="kp-role-mem-list">
          ${list
            .map((m) => {
              const busy = state.busyMemIds.has(m.id);
              const cat = MEMORY_CAT_MAP[m.category] || { label: m.category, tone: 'neutral' };
              const isEditing = state.editingMemId === m.id;
              const confirming = state.confirmDeleteMemId === m.id;

              if (isEditing) {
                const draft = state.editMemDraft || { category: m.category, content: m.content };
                return `
                  <div class="kp-inline-form kp-role-mem-edit" data-kp-rm-mem-edit="${esc(m.id)}">
                    <div class="kp-role-add-grid">
                      <div class="kp-field">
                        <label class="kp-label">分类</label>
                        <select class="kp-select" data-kp-rm-ef="category">
                          ${MEMORY_CATEGORIES.map((c) => `<option value="${esc(c.key)}"${draft.category === c.key ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}
                        </select>
                      </div>
                      <div class="kp-field">
                        <label class="kp-label">记忆内容</label>
                        <input class="kp-input${state.editMemError ? ' is-invalid' : ''}" type="text" data-kp-rm-ef="content" value="${esc(draft.content)}" maxlength="300" />
                        ${state.editMemError ? `<span class="kp-err-text">${esc(state.editMemError)}</span>` : ''}
                      </div>
                    </div>
                    <div class="kp-form-actions" style="padding-top:0;">
                      <button type="button" class="kp-btn is-xs is-ghost" data-kp-rm-action="cancel-edit-mem" ${busy ? 'disabled' : ''}>取消</button>
                      <button type="button" class="kp-btn is-xs is-primary" data-kp-rm-action="save-edit-mem" data-id="${esc(m.id)}" ${busy ? 'disabled' : ''}>保存并锁定</button>
                    </div>
                  </div>
                `;
              }

              return `
                <div class="kp-role-mem-row">
                  <div class="kp-role-mem-main">
                    <div class="kp-role-mem-badges">
                      <span class="kp-pill is-sm is-${esc(cat.tone)}">${esc(cat.label)}</span>
                      ${
                        m.pinned
                          ? `<span class="kp-pill is-sm is-indigo">${svgIcon('pin', 10)} 已锁定</span>`
                          : `<span class="kp-pill is-sm is-neutral">自动提炼</span>`
                      }
                      ${m.updatedAt ? `<span class="kp-item-stat">${esc(fmtRelative(m.updatedAt))}</span>` : ''}
                    </div>
                    <p class="kp-role-mem-content">${esc(m.content)}</p>
                  </div>
                  <div class="kp-role-mem-ops">
                    <button type="button" class="kp-icon-btn${m.pinned ? ' is-active' : ''}" data-kp-rm-action="pin-mem" data-id="${esc(m.id)}" data-next-pin="${m.pinned ? '0' : '1'}" title="${m.pinned ? '取消锁定' : '固定锁定'}" aria-label="锁定" ${busy ? 'disabled' : ''}>${svgIcon('pin', 12)}</button>
                    <button type="button" class="kp-icon-btn" data-kp-rm-action="edit-mem" data-id="${esc(m.id)}" title="编辑记忆" aria-label="编辑" ${busy ? 'disabled' : ''}>${svgIcon('edit', 12)}</button>
                    <button type="button" class="kp-icon-btn is-danger" data-kp-rm-action="ask-del-mem" data-id="${esc(m.id)}" title="删除记忆" aria-label="删除" ${busy ? 'disabled' : ''}>${svgIcon('trash', 12)}</button>
                  </div>
                  ${
                    confirming
                      ? `
                    <div class="kp-confirm-bar kp-role-mem-confirm">
                      <span>确认删除这条记忆？</span>
                      <div class="kp-confirm-actions">
                        <button type="button" class="kp-btn is-xs" data-kp-rm-action="cancel-del-mem" ${busy ? 'disabled' : ''}>取消</button>
                        <button type="button" class="kp-btn is-xs is-danger" data-kp-rm-action="confirm-del-mem" data-id="${esc(m.id)}" ${busy ? 'disabled' : ''}>确认删除</button>
                      </div>
                    </div>
                  `
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      `
      : `
        <div class="kp-role-mem-empty">
          ${
            isGlobal
              ? '暂无全局习惯条目。点击右上角「+ 添加一条记忆」，或在对话中自然表达你的长期偏好。'
              : `暂无「${esc(activeRoleName)}」专属记忆条目。对话后会自动提炼，也可点击右上角手动添加。`
          }
        </div>
      `;

    return `
      <div class="kp-role-mem-section">
        <div class="kp-role-mem-section-head">
          <span class="kp-role-mem-section-title">
            ${isGlobal ? '全局习惯条目' : `${esc(activeRoleName)} 专属记忆条目`}
            <span class="kp-pill is-sm is-neutral">${esc(list.length)}</span>
          </span>
          <button type="button" class="kp-btn is-xs is-soft" data-kp-rm-action="open-add-mem">
            ${svgIcon('plus', 11)} 添加一条记忆
          </button>
        </div>
        ${addFormHtml}
        ${listHtml}
      </div>
    `;
  }

  function render() {
    if (destroyed) return;
    const isGlobal = state.viewingScope === 'global';
    const roleCount = state.roleMemories.length;
    const globalCount = state.globalMemories.length;

    let bodyHtml = '';
    if (state.loading) {
      bodyHtml = `
        <div class="kp-skel-wrap">
          <div class="kp-skel is-lg"></div>
          <div class="kp-skel is-md"></div>
          <div class="kp-skel is-sm"></div>
        </div>
      `;
    } else if (state.error) {
      bodyHtml = `
        <div class="kp-error-bar">
          <span>${svgIcon('alert', 14)} ${esc(state.error)}</span>
          <button type="button" class="kp-btn is-xs" data-kp-rm-action="retry-load">重试</button>
        </div>
      `;
    } else {
      bodyHtml = `
        ${
          isGlobal
            ? `<div class="kp-role-global-banner">${svgIcon('globe', 13)}<span>正在查看与编辑「全局习惯（全角色共享）」，修改后对所有 AI 角色即时生效。</span></div>`
            : ''
        }
        ${renderSummarySection()}
        ${renderMemoriesSection()}
      `;
    }

    containerEl.innerHTML = `
      <section class="kp-root kp-role-mem-panel" aria-label="${esc(activeRoleName)} 长期记忆与习惯摘要">
        <header class="kp-role-mem-head">
          <div class="kp-role-mem-head-left">
            <div class="kp-role-mem-title-row">
              <span class="kp-role-mem-icon">${svgIcon('book', 14)}</span>
              <h4 class="kp-role-mem-title">${esc(activeRoleName)} · 记忆画像与长期记忆</h4>
              <span class="kp-pill is-sm is-accent">Codex 模式</span>
            </div>
            <div class="kp-role-mem-sub">
              <span>长期记忆与习惯摘要（Codex 模式）</span>
              <span class="kp-pill is-sm is-teal">${esc(roleCount)} 条专属记忆 · 同步共享 ${esc(globalCount)} 条全局习惯</span>
            </div>
          </div>
          <div class="kp-role-mem-head-actions">
            <button type="button" class="kp-btn is-sm${isGlobal ? ' is-soft' : ''}" data-kp-rm-action="toggle-scope">
              ${
                isGlobal
                  ? `${svgIcon('user', 12)} 切回 ${esc(activeRoleName)} 专属`
                  : `${svgIcon('globe', 12)} 编辑全局习惯`
              }
            </button>
            <button type="button" class="kp-btn is-sm is-primary" data-kp-rm-action="consolidate" ${state.consolidating || state.loading ? 'disabled' : ''}>
              ${
                state.consolidating
                  ? `${svgIcon('refresh', 12, 'kp-spin')} 浓缩整理中…`
                  : `${svgIcon('sparkles', 12)} 立即浓缩整理`
              }
            </button>
          </div>
        </header>
        ${bodyHtml}
      </section>
    `;
  }

  function onClick(e) {
    const btn = e.target.closest('[data-kp-rm-action]');
    if (!btn || !containerEl.contains(btn)) return;
    const action = btn.getAttribute('data-kp-rm-action');
    const id = btn.getAttribute('data-id');

    switch (action) {
      case 'retry-load':
        loadData();
        return;
      case 'consolidate':
        handleConsolidate();
        return;
      case 'toggle-scope':
        state.viewingScope = state.viewingScope === 'global' ? 'role' : 'global';
        state.editingSummary = false;
        state.summaryDraft = '';
        state.addFormOpen = false;
        state.addError = '';
        state.editingMemId = null;
        state.editMemDraft = null;
        state.editMemError = '';
        state.confirmDeleteMemId = null;
        render();
        return;
      case 'start-edit-summary': {
        const prof = getActiveProfile();
        state.editingSummary = true;
        state.summaryDraft = prof.summaryMd || '';
        state.summaryDraftLocked = prof.summaryMd ? prof.locked : true;
        render();
        return;
      }
      case 'cancel-edit-summary':
        state.editingSummary = false;
        state.summaryDraft = '';
        render();
        return;
      case 'save-summary':
        handleSaveSummary();
        return;
      case 'open-add-mem':
        state.addFormOpen = true;
        state.addError = '';
        render();
        return;
      case 'close-add-mem':
        state.addFormOpen = false;
        state.addError = '';
        render();
        return;
      case 'save-add-mem':
        handleSaveNewMemory();
        return;
      case 'pin-mem':
        if (id) handlePinMemory(id, btn.getAttribute('data-next-pin') === '1');
        return;
      case 'edit-mem': {
        const m = getActiveMemories().find((x) => x.id === id);
        if (m) {
          state.editingMemId = id;
          state.editMemDraft = { category: m.category, content: m.content };
          state.editMemError = '';
          render();
        }
        return;
      }
      case 'cancel-edit-mem':
        state.editingMemId = null;
        state.editMemDraft = null;
        state.editMemError = '';
        render();
        return;
      case 'save-edit-mem':
        if (id) handleSaveEditMemory(id);
        return;
      case 'ask-del-mem':
        state.confirmDeleteMemId = state.confirmDeleteMemId === id ? null : id;
        render();
        return;
      case 'cancel-del-mem':
        state.confirmDeleteMemId = null;
        render();
        return;
      case 'confirm-del-mem':
        if (id) handleDeleteMemory(id);
        return;
      default:
        break;
    }
  }

  function onChange(e) {
    const lockToggle = e.target.closest('[data-kp-rm-lock]');
    if (lockToggle && containerEl.contains(lockToggle)) {
      handleToggleLock(Boolean(lockToggle.checked));
    }
  }

  function onInput(e) {
    const ta = e.target.closest('[data-kp-rm-summary-input]');
    if (ta && containerEl.contains(ta)) {
      const val = String(ta.value || '').slice(0, 4000);
      state.summaryDraft = val;
      const counter = containerEl.querySelector('[data-kp-rm-summary-count]');
      if (counter) {
        counter.textContent = `${val.length} / 4000`;
        counter.classList.toggle('is-near-limit', val.length >= 3600);
      }
    }
  }

  containerEl.addEventListener('click', onClick);
  containerEl.addEventListener('change', onChange);
  containerEl.addEventListener('input', onInput);
  loadData();

  return {
    refresh: () => loadData({ silent: true }),
    destroy() {
      destroyed = true;
      containerEl.removeEventListener('click', onClick);
      containerEl.removeEventListener('change', onChange);
      containerEl.removeEventListener('input', onInput);
      containerEl.innerHTML = '';
    },
  };
}
