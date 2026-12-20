/**
 * Kuro Hub — Standalone Inbox Workbench (Apple Mail / Superhuman × Linear)
 * Left: Authentic 5-View Single-Line Mail/Inbox Queue
 * Right: Dual-Zone Fusion — Upper Immersive Reader + Lower Persistent 小黑 Context Chat
 *
 * Exports:
 *   renderView(hostEl, ctx) -> cleanup()
 */

import { apiGet, apiPost, apiPut, apiPatch, apiDelete } from '../api.js';
import { esc, toast, fmtRelative, fmtDate, copyText, openModal, fmtBytes } from '../components.js';
import { createKuroRichEditor } from '../kuro-rich-editor.js';
import { mountFeishuChatComposerOnTextarea } from '../components/feishu-chat-composer.js';

const COMPOSER_DIRECTIVES = [
  { cmd: '/fast ', label: '/fast', desc: '极速回答（低延迟快响应）' },
  { cmd: '/deep ', label: '/deep', desc: '深度排查（高质量深度分析）' },
  { cmd: '/free ', label: '/free', desc: '免费池（优先免费额度模型）' },
  { cmd: '/subagent ', label: '/subagent', desc: '派发子代理独立执行任务' },
  { cmd: '/clear', label: '/clear', desc: '清空当前追踪会话上下文' },
];

const COMPOSER_ROLES = [
  { mention: '@运维专员 ', label: '@运维专员', desc: '服务器、节点、网络与反代排查' },
  { mention: '@开发员 ', label: '@开发员', desc: '代码定位、脚本修复与构建排查' },
  { mention: '@调研员 ', label: '@调研员', desc: '资料检索、方案对比与背景调研' },
  { mention: '@安全审计员 ', label: '@安全审计员', desc: '安全告警、权限审计与风险核查' },
];

/* ============================================================================
 * 0. Module-Level SWR Cache, Storage Keys & Constants
 * ============================================================================ */

let __inboxSwrCache = {
  data: null,
  fetchedAt: 0,
};

const SPLIT_STORAGE_KEY = 'kuro_inbox_split_pct';
const DEFAULT_SPLIT_PCT = 42;
const MIN_SPLIT_PCT = 30;
const MAX_SPLIT_PCT = 58;

const SSE_REFRESH_EVENTS = new Set([
  'notifications_updated',
  'notification_created',
  'inbox_updated',
  'schedules_changed',
  'proposal_created',
  'proposal_updated',
  'subagent_updated',
  'subagent_created',
  'subagent_done',
  'message_updated',
  'proactive_updated',
]);

const LINKED_ROOM_SSE_EVENTS = new Set([
  'message_created',
  'message_updated',
  'message_delta',
  'message_handoff',
  'room_updated',
]);

const LINKED_ROOM_POLL_INTERVAL_MS = 2500;
const LINKED_ROOM_STALE_MS = 12000;

const LINKED_ROLE_LABELS = {
  chief: '小黑',
  assistant: '小黑',
  developer: '开发专家',
  devops: '运维专家',
  security: '安全专家',
  researcher: '调研专家',
  reviewer: '审核专家',
  planner: '规划专家',
  writer: '文案专家',
};

const VIEW_TABS = [
  { key: 'all', label: '全部收件', countKey: 'all' },
  { key: 'unread', label: '未读', countKey: 'unread', hot: true },
  { key: 'mail', label: '邮件', countKey: 'mail' },
  { key: 'in_progress', label: '任务中', countKey: 'inProgress', accent: true },
  { key: 'archived', label: '已归档', countKey: 'archived' },
];

const SOURCE_META = {
  infra: { label: '基础设施', cls: 'src-infra' },
  gmail: { label: '邮件', cls: 'src-gmail' },
  mail: { label: '邮件', cls: 'src-gmail' },
  proposal: { label: '建议', cls: 'src-proposal' },
  open_loop: { label: '任务', cls: 'src-task' },
  task: { label: '任务', cls: 'src-task' },
  schedule: { label: '巡检任务', cls: 'src-schedule' },
  ledger: { label: '记账', cls: 'src-ledger' },
  notes: { label: '随手记', cls: 'src-notes' },
  dnd: { label: '免打扰', cls: 'src-dnd' },
};

const KIND_LABELS = {
  proposal: '待批建议',
  alert: '系统告警',
  open_loop: '待办任务',
  schedule_report: '定时任务',
  notice: '动态通知',
  event: '系统动态',
  dot_report: '动态报告',
};

const TRIAGE_META = {
  action_required: { label: '必须处理', tone: 'indigo', dotCls: 'is-action' },
  alert: { label: '告警', tone: 'warn', dotCls: 'is-alert' },
  notice: { label: '通知', tone: 'accent', dotCls: 'is-notice' },
};

const SEVERITY_META = {
  critical: { label: '严重', tone: 'danger', dotCls: 'is-critical' },
  high: { label: '高优', tone: 'danger', dotCls: 'is-critical' },
  warn: { label: '预警', tone: 'warn', dotCls: 'is-alert' },
  info: { label: '常规', tone: 'accent', dotCls: 'is-notice' },
};

const PROPOSAL_ACTION_LABELS = {
  gmail_send_email: '发送邮件',
  send_email: '发送邮件',
  gmail_reply: '回复邮件',
  gmail_modify: '整理邮件',
  adopt_concern: '采纳关注项',
  add_concern: '采纳关注项',
  create_note: '保存随手记',
  dispatch_agent: '派发子代理',
  run_task: '执行任务',
};

const PROPOSAL_STATUS_META = {
  pending: { label: '待审批', tone: 'indigo' },
  executed: { label: '已执行', tone: 'ok' },
  approved: { label: '已批准', tone: 'ok' },
  dismissed: { label: '已忽略', tone: 'neutral' },
  failed: { label: '执行失败', tone: 'danger' },
  expired: { label: '已过期', tone: 'warn' },
};

const CONCERN_SOURCES = [
  { key: 'gmail', label: 'Gmail 邮件' },
  { key: 'infra', label: '基础设施' },
  { key: 'notes', label: '随手记' },
  { key: 'ledger', label: '往来账' },
];

const CONCERN_SOURCE_LABELS = {
  gmail: 'Gmail 邮件',
  infra: '基础设施',
  notes: '随手记',
  ledger: '往来账',
  chat: '小黑对话',
};

const CONCERN_PRIORITY_META = {
  high: { label: '高优', tone: 'danger' },
  normal: { label: '普通', tone: 'accent' },
  low: { label: '低', tone: 'neutral' },
};

const CONCERN_NOTIFY_LEVELS = [
  { key: 'digest_only', label: '仅记入收件箱', pillLabel: '仅记入收件箱', tone: 'neutral' },
  { key: 'proactive_chat', label: '提醒并给建议', pillLabel: '提醒并给建议', tone: 'accent' },
  { key: 'proposal', label: '生成待批提案', pillLabel: '生成待批提案', tone: 'indigo' },
  { key: 'auto_execute', label: '✦ 自主处理（免审）', pillLabel: '自主处理（免审）', tone: 'auto' },
];

const CONCERN_NOTIFY_META = Object.fromEntries(
  CONCERN_NOTIFY_LEVELS.map((n) => [n.key, { label: n.pillLabel, tone: n.tone }])
);

const AUTONOMY_GUARDRAIL_COPY =
  '免审边界：放行排查、修复分支/Draft MR、邮件草稿、安全重启等可逆操作；对外发邮件、删数据、合并主干仍自动红线拦截。处理完成后静默写入收件箱回执，仅失败或触及红线时提醒。';

const FULL_AUTONOMY_LABEL = '授予最高权限（免红线拦截，可直接修复并推送）';
const FULL_AUTONOMY_HINT_ON =
  '已开启最高权限：小黑可在每日上限内直接排查根因、修改代码、测试并提交推送，完成后仅在收件箱留静默回执；失败时再提醒你。';
const FULL_AUTONOMY_HINT_OFF =
  '默认受红线保护：高危动作（对外发邮件、转账、删库、破坏性操作）仍会被自动拦截并转人工审批。';

function clampMaxAutoRunsPerDay(val) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.min(50, Math.max(1, n));
}

const CONCERN_COOLDOWN_OPTIONS = [
  { value: 60, label: '1 小时' },
  { value: 180, label: '3 小时' },
  { value: 360, label: '6 小时' },
  { value: 720, label: '12 小时' },
  { value: 1440, label: '24 小时' },
];

const DEFAULT_CONCERN_SOURCES = ['gmail', 'infra', 'chat', 'notes', 'ledger'];

const TRIGGER_FREQUENCY_OPTIONS = [
  { value: 0, label: '由小黑自动决定', formLabel: '由小黑自动决定（推荐，随事件自动触发）' },
  { value: 60, label: '每 1 小时' },
  { value: 360, label: '每 6 小时' },
  { value: 720, label: '每 12 小时' },
  { value: 1440, label: '每天一次' },
  { value: 10080, label: '每周一次' },
];

const UNIFIED_FREQ_PRESETS = [60, 360, 720, 1440, 10080];

function snapToUnifiedFrequency(val) {
  const n = Math.round(Number(val) || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (TRIGGER_FREQUENCY_OPTIONS.some((opt) => opt.value === n)) return n;
  let best = UNIFIED_FREQ_PRESETS[0];
  let bestDist = Math.abs(n - best);
  for (const preset of UNIFIED_FREQ_PRESETS) {
    const dist = Math.abs(n - preset);
    if (dist < bestDist) {
      best = preset;
      bestDist = dist;
    }
  }
  return best;
}

function formatTriggerFrequency(minutes) {
  const n = Math.round(Number(minutes) || 0);
  if (!Number.isFinite(n) || n <= 0) return '由小黑自动决定';
  const preset = TRIGGER_FREQUENCY_OPTIONS.find((opt) => opt.value === n);
  if (preset) return preset.label;
  if (n >= 10080 && n % 10080 === 0) return n === 10080 ? '每周一次' : `每 ${n / 10080} 周`;
  if (n >= 1440 && n % 1440 === 0) return n === 1440 ? '每天一次' : `每 ${n / 1440} 天`;
  if (n >= 60 && n % 60 === 0) return `每 ${n / 60} 小时`;
  return `每 ${n} 分钟`;
}

function renderTriggerFrequencyOptionsHtml(currentVal, { detailedAuto = false } = {}) {
  const cur = snapToUnifiedFrequency(currentVal);
  return TRIGGER_FREQUENCY_OPTIONS
    .map((opt) => {
      const text = detailedAuto && opt.formLabel ? opt.formLabel : opt.label;
      return `<option value="${opt.value}"${cur === opt.value ? ' selected' : ''}>${esc(text)}</option>`;
    })
    .join('');
}

const GMAIL_POLL_OPTIONS = [
  { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 60, label: '60 分钟' },
  { value: 120, label: '120 分钟' },
  { value: 240, label: '240 分钟' },
];

const MAX_PROACTIVE_OPTIONS = Array.from({ length: 10 }, (_, idx) => ({
  value: idx + 1,
  label: `${idx + 1} 条/小时`,
}));

const CONCERN_QUICK_PRESETS = [
  {
    id: 'gmail-ci-fail',
    chipLabel: '+ Gmail · CI/构建失败',
    title: 'GitHub / GitLab CI 构建失败',
    sources: ['gmail'],
    priority: 'high',
    notifyLevel: 'proactive_chat',
    cooldownMinutes: 180,
    criteria: [
      '### 关注信号',
      '- **GitHub Actions** / **GitLab CI** 流水线出现 `Run failed`、`build failed` 或测试失败邮件',
      '### 过滤边界',
      '- 自动忽略已通过或重复重试的正常流水线通知',
    ].join('\n'),
  },
  {
    id: 'gmail-account-security',
    chipLabel: '+ Gmail · 账号安全提醒',
    title: '账号安全与异地登录提醒',
    sources: ['gmail'],
    priority: 'high',
    notifyLevel: 'proactive_chat',
    cooldownMinutes: 180,
    criteria: [
      '### 关注信号',
      '- **Google**、**GitHub**、云厂商发来的新设备登录、异常授权通知',
      '- 密码、`SSH Key` 或 `API Token` 变更类安全告警',
    ].join('\n'),
  },
  {
    id: 'infra-gitlab-proxy',
    chipLabel: '+ 基础设施 · GitLab / 反代异常',
    title: 'GitLab 与核心反代 4xx/5xx 异常',
    sources: ['infra'],
    priority: 'high',
    notifyLevel: 'proactive_chat',
    cooldownMinutes: 180,
    criteria: [
      '### 关注信号',
      '- `gitlab.lab.example.com`、`kuro.lab.example.com` 等核心域名出现 **WAF** 拦截',
      '- 持续 `502` / `503` / `403` 异常或节点离线',
    ].join('\n'),
  },
  {
    id: 'gmail-billing-renewal',
    chipLabel: '+ Gmail · 账单与续费到期',
    title: '域名与服务器账单续费',
    sources: ['gmail', 'ledger'],
    priority: 'normal',
    notifyLevel: 'proactive_chat',
    cooldownMinutes: 720,
    criteria: [
      '### 关注信号',
      '- 域名到期、**VPS** / 云服务续费与发票扣款失败通知',
      '- 单笔大额账单或自动扣费预警',
    ].join('\n'),
  },
];

const FOCUS_QUICK_LINES = [
  { label: '+ 账号安全', line: '- 重点盯紧：Google / GitHub 安全提醒与异常登录' },
  { label: '+ 账单续费', line: '- 重点盯紧：域名、VPS 到期续费与大额账单' },
  { label: '+ 忽略 CI', line: '- 直接忽略：GitHub Actions 测试失败与营销邮件' },
];

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({
  hour: h,
  time: `${String(h).padStart(2, '0')}:00`,
  label: `${String(h).padStart(2, '0')}:00`,
}));

const AVATAR_TONES = ['tone-blue', 'tone-indigo', 'tone-teal', 'tone-amber', 'tone-rose', 'tone-emerald'];

/* ============================================================================
 * 1. Crisp Inline Lucide-Style SVG Icons (Zero External CDN)
 * ============================================================================ */

function ico(name, size = 14, extraCls = '') {
  const cls = extraCls ? `ibx-ico ${extraCls}` : 'ibx-ico';
  const attrs = `class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
  switch (name) {
    case 'inbox':
      return `<svg ${attrs}><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`;
    case 'mail':
      return `<svg ${attrs}><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>`;
    case 'mail-open':
      return `<svg ${attrs}><path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/></svg>`;
    case 'archive':
      return `<svg ${attrs}><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>`;
    case 'radar':
      return `<svg ${attrs}><path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/></svg>`;
    case 'sliders':
      return `<svg ${attrs}><line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/></svg>`;
    case 'refresh':
      return `<svg ${attrs}><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`;
    case 'search':
      return `<svg ${attrs}><circle cx="11" cy="11" r="7.5"/><path d="m20 20-3.8-3.8"/></svg>`;
    case 'check':
      return `<svg ${attrs}><polyline points="20 6 9 17 4 12"/></svg>`;
    case 'x':
      return `<svg ${attrs}><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
    case 'undo':
      return `<svg ${attrs}><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>`;
    case 'clock':
      return `<svg ${attrs}><circle cx="12" cy="12" r="9.5"/><polyline points="12 7 12 12 15.5 14"/></svg>`;
    case 'external':
      return `<svg ${attrs}><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>`;
    case 'fork':
      return `<svg ${attrs}><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/></svg>`;
    case 'sparkles':
      return `<svg ${attrs}><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>`;
    case 'send':
      return `<svg ${attrs}><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>`;
    case 'bot':
      return `<svg ${attrs}><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>`;
    case 'shield':
      return `<svg ${attrs}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
    case 'moon':
      return `<svg ${attrs}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;
    case 'chevron-down':
      return `<svg ${attrs}><path d="m6 9 6 6 6-6"/></svg>`;
    case 'chevron-up':
      return `<svg ${attrs}><path d="m18 15-6-6-6 6"/></svg>`;
    case 'wrench':
      return `<svg ${attrs}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`;
    case 'credit-card':
      return `<svg ${attrs}><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/></svg>`;
    case 'arrow-up-right':
      return `<svg ${attrs}><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>`;
    case 'arrow-left':
      return `<svg ${attrs}><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`;
    case 'plus':
      return `<svg ${attrs}><path d="M12 5v14"/><path d="M5 12h14"/></svg>`;
    case 'trash':
      return `<svg ${attrs}><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
    case 'edit':
    case 'pencil':
      return `<svg ${attrs}><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
    case 'copy':
      return `<svg ${attrs}><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
    case 'msg':
      return `<svg ${attrs}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
    case 'file':
      return `<svg ${attrs}><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>`;
    case 'filter':
      return `<svg ${attrs}><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>`;
    case 'check-square':
      return `<svg ${attrs}><rect width="6" height="6" x="3" y="4" rx="1.2"/><path d="m3 16 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/></svg>`;
    case 'alert':
      return `<svg ${attrs}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
    case 'paperclip':
      return `<svg ${attrs}><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
    case 'zap':
      return `<svg ${attrs}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`;
    case 'at':
      return `<svg ${attrs}><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>`;
    case 'square':
      return `<svg ${attrs}><rect width="14" height="14" x="5" y="5" rx="2.5"/></svg>`;
    case 'lock':
      return `<svg ${attrs}><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
    case 'unlock':
      return `<svg ${attrs}><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
    case 'download':
      return `<svg ${attrs}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>`;
    default:
      return `<svg ${attrs}><circle cx="12" cy="12" r="9"/></svg>`;
  }
}

/* ============================================================================
 * 2. Safe Formatting & Normalizers
 * ============================================================================ */

function loadSavedSplitPct() {
  try {
    const raw = Number(localStorage.getItem(SPLIT_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_SPLIT_PCT && raw <= MAX_SPLIT_PCT) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_SPLIT_PCT;
}

function saveSplitPct(pct) {
  try {
    localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(pct * 10) / 10));
  } catch {
    // ignore storage errors
  }
}

function formatInlineMd(escapedText) {
  const codeSpans = [];
  let out = String(escapedText ?? '').replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="ibx-md-code">${code}</code>`);
    return `\u0000IBXCODE${idx}\u0000`;
  });

  out = out
    .replace(
      /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)<>"]+)\)/g,
      '<a class="ibx-md-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    )
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
    .replace(/(^|[^\w*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');

  out = out.replace(/\u0000IBXCODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || '');
  return out;
}

function splitMarkdownTableRow(rawLine) {
  const trimmed = String(rawLine || '').trim();
  const body = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let cur = '';
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '\\' && body[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (body[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += body[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isMarkdownTableSeparator(rawLine) {
  const t = String(rawLine || '').trim();
  if (!t.includes('-')) return false;
  return /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/.test(t) && (t.includes('|') || /^:?-{3,}:?$/.test(t));
}

function parseMarkdownTableAligns(sepLine) {
  return splitMarkdownTableRow(sepLine).map((cell) => {
    const c = cell.trim();
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

function renderMarkdownLite(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text) return '';
  const lines = text.split(/\r?\n/);
  const renderedBlocks = [];
  let activeList = null;

  const normalizePlain = (src) =>
    String(src || '')
      .trim()
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/~~([^~\n]+)~~/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .trim();

  const isColonLeadIn = (plain) => {
    const s = String(plain || '').trim();
    if (s.length < 2 || s.length > 160) return false;
    if (!/[：:]\s*$/.test(s)) return false;
    if (/https?:$/i.test(s)) return false;
    return true;
  };

  const isLeadInTarget = (blk) =>
    Boolean(
      blk &&
        (blk.kind === 'ul' ||
          blk.kind === 'ol' ||
          blk.kind === 'code' ||
          blk.kind === 'quote' ||
          blk.kind === 'table')
    );

  const closeList = () => {
    if (activeList) {
      renderedBlocks.push({
        kind: activeList.kind,
        html: `<${activeList.kind} class="ibx-md-list">${activeList.items.join('')}</${activeList.kind}>`,
      });
      activeList = null;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line) {
      closeList();
      continue;
    }

    // Fenced code block ```lang
    const fenceMatch = line.match(/^```([\w.+-]*)\s*$/);
    if (fenceMatch) {
      closeList();
      const lang = fenceMatch[1] || '';
      const codeLines = [];
      let j = i + 1;
      while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) {
        codeLines.push(lines[j]);
        j += 1;
      }
      i = j;
      renderedBlocks.push({
        kind: 'code',
        html: `<div class="ibx-md-pre-wrap">${
          lang ? `<div class="ibx-md-pre-lang">${esc(lang)}</div>` : ''
        }<pre class="ibx-md-pre"><code class="ibx-md-codeblock">${esc(codeLines.join('\n'))}</code></pre></div>`,
      });
      continue;
    }

    // GFM Table: header row with '|' + separator row '|---|---|'
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      lines[i + 1].trim().includes('|') &&
      isMarkdownTableSeparator(lines[i + 1])
    ) {
      closeList();
      const headerCells = splitMarkdownTableRow(line);
      const aligns = parseMarkdownTableAligns(lines[i + 1]);
      const colCount = Math.max(headerCells.length, aligns.length);
      const bodyRows = [];
      let j = i + 2;
      while (j < lines.length) {
        const nextLine = lines[j].trim();
        if (!nextLine || !nextLine.includes('|')) break;
        if (/^```/.test(nextLine) || /^#{1,4}\s+/.test(nextLine)) break;
        bodyRows.push(splitMarkdownTableRow(nextLine));
        j += 1;
      }
      i = j - 1;

      const theadHtml = `<thead><tr>${Array.from({ length: colCount }, (_, cIdx) => {
        const align = aligns[cIdx] || 'left';
        const cellVal = headerCells[cIdx] ?? '';
        return `<th style="text-align:${align};">${formatInlineMd(esc(cellVal))}</th>`;
      }).join('')}</tr></thead>`;

      const tbodyHtml = bodyRows.length
        ? `<tbody>${bodyRows
            .map(
              (row) =>
                `<tr>${Array.from({ length: colCount }, (_, cIdx) => {
                  const align = aligns[cIdx] || 'left';
                  const cellVal = row[cIdx] ?? '';
                  return `<td style="text-align:${align};">${formatInlineMd(esc(cellVal))}</td>`;
                }).join('')}</tr>`
            )
            .join('')}</tbody>`
        : '';

      renderedBlocks.push({
        kind: 'table',
        html: `<div class="ibx-md-table-wrap"><table class="ibx-md-table">${theadHtml}${tbodyHtml}</table></div>`,
      });
      continue;
    }

    // Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(line)) {
      closeList();
      renderedBlocks.push({ kind: 'hr', html: '<hr class="ibx-md-hr" />' });
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      closeList();
      const quoteLines = [];
      let j = i;
      while (j < lines.length && /^>\s?/.test(lines[j].trim())) {
        quoteLines.push(lines[j].trim().replace(/^>\s?/, ''));
        j += 1;
      }
      i = j - 1;
      const qHtml = quoteLines
        .filter((ql) => ql.length > 0)
        .map((ql) => `<p class="ibx-md-p">${formatInlineMd(esc(ql))}</p>`)
        .join('');
      if (qHtml) renderedBlocks.push({ kind: 'quote', html: `<blockquote class="ibx-md-quote">${qHtml}</blockquote>` });
      continue;
    }

    // Headings
    const headMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headMatch) {
      closeList();
      const level = headMatch[1].length;
      renderedBlocks.push({
        kind: 'h',
        level,
        innerHtml: formatInlineMd(esc(headMatch[2].trim())),
      });
      continue;
    }

    // Unordered list
    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (!activeList || activeList.kind !== 'ul') {
        closeList();
        activeList = { kind: 'ul', items: [] };
      }
      activeList.items.push(`<li>${formatInlineMd(esc(ulMatch[1].trim()))}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (!activeList || activeList.kind !== 'ol') {
        closeList();
        activeList = { kind: 'ol', items: [] };
      }
      activeList.items.push(`<li>${formatInlineMd(esc(olMatch[1].trim()))}</li>`);
      continue;
    }

    closeList();
    renderedBlocks.push({
      kind: 'p',
      plainText: normalizePlain(line),
      innerHtml: formatInlineMd(esc(line)),
    });
  }
  closeList();

  const totalBlocks = renderedBlocks.length;
  return renderedBlocks
    .map((blk, bIdx) => {
      const prev = bIdx > 0 ? renderedBlocks[bIdx - 1] : null;
      const next = bIdx + 1 < totalBlocks ? renderedBlocks[bIdx + 1] : null;

      if (blk.kind === 'h') {
        const cls = ['ibx-md-h', `ibx-md-h${blk.level}`];
        if (prev && prev.kind !== 'hr' && prev.kind !== 'h') {
          cls.push('ibx-md-section-break');
        }
        return `<div class="${cls.join(' ')}">${blk.innerHtml}</div>`;
      }

      if (blk.kind === 'p') {
        const cls = ['ibx-md-p'];
        const isLeadIn = isColonLeadIn(blk.plainText) && isLeadInTarget(next);
        if (isLeadIn) {
          cls.push('ibx-md-leadin');
          if (prev && prev.kind !== 'hr' && prev.kind !== 'h') {
            cls.push('ibx-md-section-break');
          }
        } else if (
          bIdx === 0 &&
          totalBlocks >= 2 &&
          next &&
          (next.kind === 'ul' || next.kind === 'ol')
        ) {
          cls.push('ibx-md-opening');
        } else if (prev && (prev.kind === 'ul' || prev.kind === 'ol')) {
          cls.push('ibx-md-after-list');
        }
        return `<p class="${cls.join(' ')}">${blk.innerHtml}</p>`;
      }

      return blk.html;
    })
    .join('');
}

function formatCriteriaInlineMd(rawText) {
  const escaped = esc(rawText);
  const codeSpans = [];
  let out = escaped.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="ibx-md-code">${code}</code>`);
    return `\u0000IBXCCODE${idx}\u0000`;
  });
  out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\u0000IBXCCODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || '');
  return out;
}

function renderCriteriaMarkdownHtml(rawText) {
  const text = String(rawText ?? '').trim();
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
      parts.push(`<div class="ibx-md-h">${formatCriteriaInlineMd(headingMatch[2].trim())}</div>`);
      continue;
    }
    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        listType = 'ul';
        parts.push('<ul class="ibx-md-list">');
      }
      parts.push(`<li>${formatCriteriaInlineMd(ulMatch[1].trim())}</li>`);
      continue;
    }
    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (listType !== 'ol') {
        closeList();
        listType = 'ol';
        parts.push('<ol class="ibx-md-list is-ordered">');
      }
      parts.push(`<li>${formatCriteriaInlineMd(olMatch[1].trim())}</li>`);
      continue;
    }
    closeList();
    parts.push(`<p class="ibx-md-p">${formatCriteriaInlineMd(line)}</p>`);
  }
  closeList();
  return parts.join('');
}

function stripPlainText(raw) {
  return String(raw ?? '')
    .replace(/[#*`>_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortModelLabel(rawModel) {
  const clean = String(rawModel || '').trim();
  if (!clean) return '';
  const parts = clean.split('/');
  return parts[parts.length - 1] || clean;
}

function isPlaceholderRoomContent(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (s.length > 140 || s.includes('\n\n') || /```/.test(s)) return false;
  return /^(?:正在(?:通过模型网关思考回复|通过.*思考|思考与执行|思考中|思考|整理思路|整理|排队|拉起协同频道|后台执行|处理|排查|执行|分析|生成|调用|查询|等待|回复)[….\s]*|思考中[….\s]*|处理中[….\s]*|思考执行中[….\s]*|已提交调度[….\s]*|等待执行[….\s]*)$/.test(
    s
  );
}

function isRoomMessageInFlight(msg) {
  if (!msg || typeof msg !== 'object') return false;
  return msg.status === 'queued' || msg.status === 'running';
}

function isRoomMessageFailed(msg) {
  if (!msg || typeof msg !== 'object') return false;
  return msg.status === 'failed' || msg.status === 'error' || msg.status === 'expired';
}

const INBOX_LIFECYCLE_TRACE_NAMES = new Set([
  'queued',
  'running',
  'completed',
  'pending',
  'event',
  'started',
  'finished',
]);

const INBOX_INTERNAL_META_TRACES = new Set([
  'dispatch',
  'model_gateway_chat',
  'model_gateway_error',
  'model_switch',
  'cancel',
  'interrupt_merge',
  'guided_note',
  'local_acp_fallback',
  'context_loader',
  'demo_exec_error',
]);

function isInboxNoiseTrace(tr) {
  if (!tr || typeof tr !== 'object') return true;
  const rawType = String(tr.type || '').trim().toLowerCase();
  const rawName = String(tr.title || tr.name || tr.tool || tr.step || '').trim().toLowerCase();
  const rawTool = String(tr.tool || '').trim().toLowerCase();
  const rawDetail = String(tr.detail || tr.summary || tr.output || tr.args || '').trim();
  if (INBOX_INTERNAL_META_TRACES.has(rawTool) || INBOX_INTERNAL_META_TRACES.has(rawName)) return true;
  if (
    (INBOX_LIFECYCLE_TRACE_NAMES.has(rawType) || INBOX_LIFECYCLE_TRACE_NAMES.has(rawName)) &&
    (!rawDetail || INBOX_LIFECYCLE_TRACE_NAMES.has(rawDetail.toLowerCase()))
  ) {
    return true;
  }
  return false;
}

function fmtInboxLiveTimer(startIso) {
  const startMs = toMs(startIso);
  if (!startMs) return '';
  const totalSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${m}m ${String(rem).padStart(2, '0')}s`;
}

function extractInboxLiveThinking(msg) {
  const rawThought = String(
    msg?.meta?.liveThought || msg?.thinkingText || msg?.meta?.thinkingText || ''
  ).trim();
  const traces = Array.isArray(msg?.traces) ? msg.traces : [];
  let fallbackThought = '';
  const steps = [];

  for (const tr of traces) {
    if (isInboxNoiseTrace(tr)) continue;
    const rawType = String(tr.type || '').trim().toLowerCase();
    const rawTitle = String(tr.title || tr.label || tr.name || tr.tool || tr.step || '').trim();
    const rawDetail = String(tr.detail || tr.summary || tr.args || tr.output || tr.message || '')
      .replace(/\s+/g, ' ')
      .trim();

    if (rawType === 'thought') {
      const tText = rawDetail || rawTitle;
      if (tText) fallbackThought = tText;
      continue;
    }

    const rawSt = String(tr.status || '').trim().toLowerCase();
    const status = ['error', 'failed', 'cancelled'].includes(rawSt)
      ? 'failed'
      : ['running', 'pending', 'in_progress', 'started'].includes(rawSt)
        ? 'running'
        : 'completed';
    const title = rawTitle || '执行步骤';
    const detail = rawDetail && rawDetail !== title
      ? rawDetail.length > 92
        ? `${rawDetail.slice(0, 91)}…`
        : rawDetail
      : '';
    steps.push({ status, title, detail });
  }

  let thoughtText = rawThought || fallbackThought;
  if (thoughtText) {
    const lines = thoughtText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    thoughtText = lines.slice(-3).join('\n');
    if (thoughtText.length > 220) {
      thoughtText = `…${thoughtText.slice(-219)}`;
    }
  }

  return { thoughtText, steps };
}

function resolveInboxLiveStageLabel(msg, hasRealContent, steps = []) {
  const metaStage = String(msg?.meta?.liveStage || '').trim();
  if (metaStage) return metaStage;
  const runningStep = steps.slice().reverse().find((s) => s.status === 'running');
  if (runningStep?.title) return `正在执行 · ${runningStep.title}`;
  const lastStep = steps[steps.length - 1];
  if (lastStep?.title) return `调用工具 · ${lastStep.title}`;
  if (msg?.status === 'queued') return '排队等待响应…';
  if (hasRealContent) return '正在输出…';
  return '正在思考…';
}

function renderInboxLiveThinkingHtml(msg, { hasRealContent = false, compact = false } = {}) {
  const { thoughtText, steps } = extractInboxLiveThinking(msg);
  const stageLabel = resolveInboxLiveStageLabel(msg, hasRealContent, steps);
  const timerLabel = fmtInboxLiveTimer(msg?.createdAt);
  const recentSteps = steps.slice(-4);
  const hasFeed = Boolean(thoughtText || recentSteps.length);

  return `
    <div class="ibx-thinking-timeline${compact ? ' is-compact' : ''}${hasFeed ? ' has-feed' : ''}">
      <div class="ibx-thinking-head">
        <span class="ibx-thinking-spark" aria-hidden="true">✦</span>
        <span class="ibx-thinking-label">${esc(stageLabel)}</span>
        ${steps.length ? `<span class="ibx-thinking-count">${steps.length} 步</span>` : ''}
        ${timerLabel ? `<span class="ibx-thinking-timer mono">${esc(timerLabel)}</span>` : ''}
      </div>
      ${
        hasFeed
          ? `
            <div class="ibx-thinking-feed">
              ${thoughtText ? `<div class="ibx-thinking-thought">${esc(thoughtText)}</div>` : ''}
              ${
                recentSteps.length
                  ? `
                    <div class="ibx-thinking-steps">
                      ${recentSteps
                        .map((st) => {
                          const sym = st.status === 'running' ? '◌' : st.status === 'failed' ? '✕' : '✓';
                          return `
                            <div class="ibx-thinking-step is-${st.status}">
                              <span class="ibx-thinking-step-ico" aria-hidden="true">${sym}</span>
                              <span class="ibx-thinking-step-body">
                                <span class="ibx-thinking-step-title">${esc(st.title)}</span>
                                ${st.detail ? `<span class="ibx-thinking-step-detail mono">${esc(st.detail)}</span>` : ''}
                              </span>
                            </div>
                          `;
                        })
                        .join('')}
                    </div>
                  `
                  : ''
              }
            </div>
          `
          : ''
      }
    </div>
  `;
}

function renderInboxCompletedStepsHtml(msg) {
  const { thoughtText, steps } = extractInboxLiveThinking(msg);
  const totalCount = steps.length + (thoughtText ? 1 : 0);
  if (!totalCount) return '';
  return `
    <details class="ibx-thinking-details">
      <summary class="ibx-thinking-details-summary">
        <span class="ibx-thinking-spark is-static" aria-hidden="true">✦</span>
        <span>思考与执行 · ${totalCount} 个步骤</span>
      </summary>
      <div class="ibx-thinking-feed is-completed">
        ${thoughtText ? `<div class="ibx-thinking-thought">${esc(thoughtText)}</div>` : ''}
        ${
          steps.length
            ? `
              <div class="ibx-thinking-steps">
                ${steps
                  .map((st) => {
                    const sym = st.status === 'running' ? '◌' : st.status === 'failed' ? '✕' : '✓';
                    return `
                      <div class="ibx-thinking-step is-${st.status}">
                        <span class="ibx-thinking-step-ico" aria-hidden="true">${sym}</span>
                        <span class="ibx-thinking-step-body">
                          <span class="ibx-thinking-step-title">${esc(st.title)}</span>
                          ${st.detail ? `<span class="ibx-thinking-step-detail mono">${esc(st.detail)}</span>` : ''}
                        </span>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `
            : ''
        }
      </div>
    </details>
  `;
}

function extractLiveThinkingSnippet(msg) {
  const { thoughtText, steps } = extractInboxLiveThinking(msg);
  if (thoughtText) {
    const lines = thoughtText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tail = lines[lines.length - 1] || '';
    if (tail) return tail.length > 96 ? `${tail.slice(0, 95)}…` : tail;
  }
  const lastStep = steps[steps.length - 1];
  if (lastStep?.title) {
    const text = lastStep.detail ? `${lastStep.title} · ${lastStep.detail}` : lastStep.title;
    return text.length > 96 ? `${text.slice(0, 95)}…` : text;
  }
  return '';
}

function resolveRoomRoleDisplay(msg) {
  const roleId = String(msg?.roleId || '').trim().toLowerCase();
  const senderName = String(msg?.senderName || '').trim();
  const fallbackName = LINKED_ROLE_LABELS[roleId] || '小黑';
  const name = senderName || fallbackName;
  const isSpecialist = Boolean(roleId && roleId !== 'chief' && roleId !== 'assistant');
  const charMatch = name.match(/[\p{L}\p{N}]/u);
  const avatarChar = name === '小黑' ? '黑' : charMatch ? charMatch[0].toUpperCase() : '专';
  const roleBadge = isSpecialist ? LINKED_ROLE_LABELS[roleId] || roleId : '';
  return { name, isSpecialist, avatarChar, roleBadge };
}

function toMs(raw) {
  if (!raw) return 0;
  const n = Date.parse(String(raw));
  return Number.isFinite(n) ? n : 0;
}

function timeStrToHour(val, fallback) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.min(23, Math.max(0, Math.floor(val)));
  }
  const m = String(val || '').match(/^(\d{1,2})/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 0 && n <= 23) return n;
  }
  return fallback;
}

function hourToTimeStr(hour, fallbackTime = '23:00') {
  const n = Number(hour);
  if (Number.isFinite(n) && n >= 0 && n <= 23) {
    return `${String(Math.floor(n)).padStart(2, '0')}:00`;
  }
  if (/^\d{2}:\d{2}$/.test(String(fallbackTime || ''))) {
    return String(fallbackTime);
  }
  return '23:00';
}

function formatCooldownShort(minutes) {
  const n = Math.max(30, Math.round(Number(minutes) || 360));
  if (n >= 2880 && n % 1440 === 0) return `${n / 1440}天`;
  if (n % 60 === 0) return `${n / 60}h`;
  return `${n}m`;
}

function formatCooldownLabel(minutes) {
  const n = Math.max(30, Math.round(Number(minutes) || 360));
  if (n >= 2880 && n % 1440 === 0) return `${n / 1440} 天`;
  if (n % 60 === 0) return `${n / 60} 小时`;
  return `${n} 分钟`;
}

function createDefaultConcernDraft() {
  return {
    title: '',
    criteria: '',
    sources: [...DEFAULT_CONCERN_SOURCES],
    priority: 'normal',
    notifyLevel: 'proactive_chat',
    cooldownMinutes: 360,
    checkIntervalMinutes: 0,
    maxAutoRunsPerDay: 10,
    fullAutonomy: false,
  };
}

function normalizeProactiveConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawDndStart = String(src.dndStart ?? src.dnd_start ?? '').trim();
  const rawDndEnd = String(src.dndEnd ?? src.dnd_end ?? '').trim();
  let dndStartHour = timeStrToHour(src.dndStartHour ?? rawDndStart, 23);
  let dndEndHour = timeStrToHour(src.dndEndHour ?? rawDndEnd, 8);
  let dndStart = /^\d{2}:\d{2}$/.test(rawDndStart)
    ? rawDndStart
    : hourToTimeStr(dndStartHour, '23:00');
  let dndEnd = /^\d{2}:\d{2}$/.test(rawDndEnd)
    ? rawDndEnd
    : hourToTimeStr(dndEndHour, '08:00');
  const dndEnabled =
    src.dndEnabled !== undefined
      ? Boolean(src.dndEnabled)
      : dndStart !== dndEnd;
  if (!dndEnabled && dndStart === dndEnd) {
    dndStartHour = 23;
    dndEndHour = 8;
    dndStart = '23:00';
    dndEnd = '08:00';
  }
  const rawSources = src.sources && typeof src.sources === 'object' ? src.sources : {};
  const sources = {
    chat: rawSources.chat !== undefined ? Boolean(rawSources.chat) : true,
    gmail: rawSources.gmail !== undefined ? Boolean(rawSources.gmail) : true,
    infra: rawSources.infra !== undefined ? Boolean(rawSources.infra) : true,
    ledger: rawSources.ledger !== undefined ? Boolean(rawSources.ledger) : true,
    notes: rawSources.notes !== undefined ? Boolean(rawSources.notes) : true,
  };
  const rawPoll = Number(src.gmailPollMinutes ?? src.gmail_poll_minutes);
  const gmailPollMinutes = Number.isFinite(rawPoll)
    ? Math.min(720, Math.max(15, Math.round(rawPoll)))
    : 60;
  const rawLedgerAmt = Number(src.ledgerAlertAmount ?? src.ledger_alert_amount);
  const ledgerAlertAmount = Number.isFinite(rawLedgerAmt)
    ? Math.min(1000000, Math.max(0, Math.round(rawLedgerAmt * 100) / 100))
    : 500;
  const rawMaxHour = Number(src.maxProactivePerHour ?? src.max_proactive_per_hour);
  const maxProactivePerHour = Number.isFinite(rawMaxHour)
    ? Math.min(10, Math.max(1, Math.round(rawMaxHour)))
    : 3;
  const focusNote = String(
    src.userFocusNote ?? src.focusInstructions ?? src.focus_instructions ?? ''
  );
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : true,
    dndEnabled,
    dndStartHour,
    dndEndHour,
    dndStart,
    dndEnd,
    sources,
    gmailPollMinutes,
    ledgerAlertAmount,
    maxProactivePerHour,
    focusNote,
  };
}

function normalizeConcern(raw = {}) {
  let sources = raw.sources ?? raw.sources_json ?? [];
  if (typeof sources === 'string') {
    try {
      sources = JSON.parse(sources);
    } catch {
      sources = [];
    }
  }
  const rawFreq = Number(raw.checkIntervalMinutes ?? raw.check_interval_minutes ?? 0);
  const checkIntervalMinutes = Number.isFinite(rawFreq) && rawFreq > 0 ? Math.round(rawFreq) : 0;
  const notifyLevel = raw.notifyLevel || raw.notify_level || 'digest_only';
  const maxAutoRunsPerDay = clampMaxAutoRunsPerDay(raw.maxAutoRunsPerDay ?? raw.max_auto_runs_per_day ?? 10);
  const autoRunsToday = Math.max(0, Math.round(Number(raw.autoRunsToday ?? raw.auto_runs_today ?? 0) || 0));
  const autonomyEnabled = Boolean(
    raw.autonomyEnabled || raw.autonomy_enabled || notifyLevel === 'auto_execute'
  );
  const fullAutonomy = Boolean(raw.fullAutonomy ?? raw.full_autonomy);
  return {
    id: String(raw.id ?? ''),
    title: String(raw.title ?? '').trim(),
    criteria: String(raw.criteria ?? '').trim(),
    sources: Array.isArray(sources) ? sources.filter(Boolean) : [],
    notifyLevel,
    priority: raw.priority || 'normal',
    cooldownMinutes: Number(raw.cooldownMinutes ?? raw.cooldown_minutes ?? 360) || 360,
    checkIntervalMinutes,
    triggerMode: raw.triggerMode || raw.trigger_mode || (checkIntervalMinutes > 0 ? 'scheduled' : 'auto'),
    lastCheckedAt: raw.lastCheckedAt ?? raw.last_checked_at ?? null,
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    hitCount: Number(raw.hitCount ?? raw.hit_count ?? 0) || 0,
    lastHitAt: raw.lastHitAt ?? raw.last_hit_at ?? null,
    maxAutoRunsPerDay,
    autoRunsToday,
    autonomyEnabled,
    fullAutonomy,
  };
}

function isMailItem(item) {
  const src = String(item?.source || '').trim().toLowerCase();
  return src === 'gmail' || src === 'mail';
}

function isActiveStatus(item) {
  if (!item || typeof item !== 'object') return false;
  return item.status !== 'done' && item.status !== 'dismissed';
}

function isUnreadItem(item) {
  if (!item || typeof item !== 'object') return false;
  return item.unread === true && isActiveStatus(item);
}

function isInProgressTask(item) {
  if (!item || typeof item !== 'object') return false;
  if (!isActiveStatus(item)) return false;
  if (item.taskState === 'in_progress' || item.status === 'in_progress') return true;
  return Boolean(item.linkedSession?.roomId && item.linkedSession.exists !== false && !item.linkedSession?.archived);
}

function hasActiveLinkedSession(item) {
  return Boolean(
    item?.linkedSession?.roomId &&
      item.linkedSession.exists !== false &&
      !item.linkedSession.archived
  );
}

function isCompleteBlocked(item) {
  if (!item || !isActiveStatus(item)) return false;
  return item.canComplete === false || Boolean(item.linkedSession?.isBusy);
}

function getCompleteBlockReason(item) {
  return (
    String(item?.completeBlockReason || item?.linkedSession?.blockReason || '').trim() ||
    '会话执行中，结束后可完成'
  );
}

function isExcludedInboxItem(item) {
  if (!item || typeof item !== 'object') return true;
  const src = String(item.source || '').trim().toLowerCase();
  const kind = String(item.kind || '').trim().toLowerCase();
  const triage = String(item.triageLevel || '').trim().toLowerCase();
  return kind === 'briefing' || src === 'briefing' || triage === 'briefing' || (src === 'chat' && kind !== 'proposal');
}

function resolveSourceBadge(item) {
  if (item?.kind === 'proposal' || item?.proposal) return SOURCE_META.proposal;
  if (item?.kind === 'open_loop') return SOURCE_META.open_loop;
  if (isMailItem(item)) return SOURCE_META.gmail;
  const src = String(item?.source || '').trim().toLowerCase();
  if (SOURCE_META[src]) return SOURCE_META[src];
  return { label: item?.sourceLabel || src || '动态', cls: '' };
}

function normalizeDedupKey(raw) {
  return stripPlainText(raw || '')
    .toLowerCase()
    .replace(/[\s·•—–\-:：,，。!！?？()（）\[\]【】"'“”‘’]+/g, '');
}

function stripTimestampsForCompare(raw) {
  return String(raw || '')
    .replace(/\[?\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[T\s]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\]?/gi, ' ')
    .replace(/[\[(]?\b\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?[\])]?/g, ' ')
    .replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeContentCompareKey(raw) {
  return normalizeDedupKey(stripTimestampsForCompare(raw));
}

function isBareEmailOrSender(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s)) return true;
  if (/^[^<>]{1,64}\s*<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>$/.test(s)) return true;
  if (!s.includes('\n') && /^(?:from|发件人|发件来源)\s*[:：]\s*[^\n]{1,96}$/i.test(s)) return true;
  return false;
}

function parseSenderProfile(rawSender) {
  const clean = String(rawSender || '').trim();
  let name = '';
  let email = '';
  if (clean) {
    const angle = clean.match(/^(.+?)\s*<([^<>@\s]+@[^<>@\s]+)>$/);
    if (angle) {
      name = angle[1].replace(/^["'“‘]+|["'”’]+$/g, '').trim();
      email = angle[2].trim();
    } else if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(clean)) {
      email = clean;
      name = clean.split('@')[0];
    } else {
      name = clean;
    }
  }
  const displayName = name || email || '未知发件人';
  const charMatch = displayName.match(/[\p{L}\p{N}]/u);
  const initial = charMatch ? charMatch[0].toUpperCase() : 'M';
  let hash = 0;
  for (let i = 0; i < displayName.length; i += 1) {
    hash = (hash * 31 + displayName.charCodeAt(i)) >>> 0;
  }
  const toneCls = AVATAR_TONES[hash % AVATAR_TONES.length];
  return { displayName, email, initial, toneCls };
}

function extractMailDetail(item) {
  const dr = item?.dotReport && typeof item.dotReport === 'object' ? item.dotReport : {};
  const meta = item?.meta && typeof item.meta === 'object' ? item.meta : {};
  const mailObj =
    (item?.emailMeta && typeof item.emailMeta === 'object' && item.emailMeta) ||
    (meta.emailMeta && typeof meta.emailMeta === 'object' && meta.emailMeta) ||
    (item?.mail && typeof item.mail === 'object' && item.mail) ||
    (item?.email && typeof item.email === 'object' && item.email) ||
    (dr.mail && typeof dr.mail === 'object' && dr.mail) ||
    (meta.mail && typeof meta.mail === 'object' && meta.mail) ||
    {};
  const facts = Array.isArray(dr.facts) ? dr.facts : [];
  const findFact = (re) => {
    const hit = facts.find((f) => re.test(String(f?.label || '')));
    return hit ? String(hit.value || '').trim() : '';
  };

  let parsedSender = '';
  let parsedSubject = '';
  let parsedSnippet = '';
  const rawSummary = String(item?.summary || '').trim();
  if (rawSummary) {
    const [headPart, ...restParts] = rawSummary.split(/\s+[—–]\s+/);
    if (restParts.length) {
      parsedSnippet = restParts.join(' — ').trim();
    }
    const angleMatch = headPart.match(/^(.+?)\s*<([^<>@\s]+@[^<>@\s]+)>\s*[:：]\s*(.+)$/);
    const emailMatch = !angleMatch ? headPart.match(/^([^\s@:：]+@[^\s@:：]+)\s*[:：]\s*(.+)$/) : null;
    if (angleMatch) {
      const disp = angleMatch[1].replace(/^["'“‘]+|["'”’]+$/g, '').trim();
      parsedSender = disp ? `${disp} <${angleMatch[2].trim()}>` : angleMatch[2].trim();
      parsedSubject = angleMatch[3].trim();
    } else if (emailMatch) {
      parsedSender = emailMatch[1].trim();
      parsedSubject = emailMatch[2].trim();
    }
  }

  const subject = String(
    mailObj.subject ||
      meta.subject ||
      dr.subject ||
      findFact(/邮件主题|主题|subject/i) ||
      parsedSubject ||
      dr.title ||
      item?.title ||
      '未命名邮件'
  ).trim();

  const sender = String(
    mailObj.from ||
      mailObj.sender ||
      meta.from ||
      meta.sender ||
      item?.sender ||
      findFact(/发件人|发件来源|from/i) ||
      dr.target ||
      parsedSender ||
      ''
  ).trim();

  const receivedAt = String(
    mailObj.receivedAt ||
      mailObj.date ||
      meta.receivedAt ||
      meta.date ||
      findFact(/接收时间|收件时间|发生时间/i) ||
      dr.occurredAtLocal ||
      fmtDate(item?.createdAt || item?.updatedAt) ||
      ''
  ).trim();

  const reason = String(
    item?.reason || dr.reason || findFact(/触发原因|命中规则|原因/i) || ''
  ).trim();

  const explanationCandidates = [
    mailObj.explanation,
    dr.explanation,
    dr.headline,
    dr.summary,
    item?.description,
    rawSummary,
  ];
  let explanation = '';
  for (const cand of explanationCandidates) {
    const clean = String(cand || '').trim();
    if (!clean || isBareEmailOrSender(clean)) continue;
    explanation = clean;
    break;
  }
  if (!explanation) {
    const fromText = sender ? `来自 ${sender} 的` : '';
    const reasonText = reason ? `（${reason}）` : '';
    explanation = `收到${fromText}邮件「${subject}」${reasonText}，可在下方直接向小黑追问细节，或点击上方「新开会话处理」。`;
  }

  const expKey = normalizeContentCompareKey(explanation);
  const subKey = normalizeContentCompareKey(subject);
  const snippetCandidates = [
    mailObj.snippet,
    mailObj.excerpt,
    mailObj.body,
    meta.snippet,
    item?.rawDetail,
    parsedSnippet,
    rawSummary,
  ];
  let snippet = '';
  for (const cand of snippetCandidates) {
    const clean = String(cand || '').trim();
    if (!clean || isBareEmailOrSender(clean)) continue;
    const ck = normalizeContentCompareKey(clean);
    if (!ck || ck === expKey || ck === subKey || (expKey && expKey.includes(ck))) continue;
    // Also suppress when candidate is identical to explanation with only a short prefix/timestamp
    if (expKey && ck.includes(expKey) && ck.length - expKey.length <= 16) continue;
    // Also strip leading "Sender <email>: Subject — " prefix and re-check
    const afterDash = clean.includes(' — ') ? clean.split(/\s+[—–]\s+/).slice(1).join(' — ').trim() : '';
    if (afterDash) {
      const adKey = normalizeContentCompareKey(afterDash);
      if (!adKey || adKey === expKey || (expKey && expKey.includes(adKey))) continue;
    }
    snippet = clean;
    break;
  }

  return {
    subject,
    sender,
    senderProfile: parseSenderProfile(sender),
    receivedAt,
    reason,
    explanation,
    snippet,
  };
}

const ALLOWED_SUGGEST_ICONS = new Set([
  'wrench',
  'search',
  'shield',
  'refresh',
  'mail',
  'credit-card',
  'sparkles',
  'check',
]);

function normalizeNextAction(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || raw.label || '').trim();
  const prompt = String(raw.prompt || title).trim();
  if (!title || !prompt) return null;
  const mode = String(raw.mode || '').trim().toLowerCase() === 'task' ? 'task' : 'ask';
  const rawIcon = String(raw.icon || '').trim().toLowerCase();
  const icon = ALLOWED_SUGGEST_ICONS.has(rawIcon) ? rawIcon : mode === 'task' ? 'wrench' : 'sparkles';
  return {
    id: String(raw.id || `act_${idx}_${mode}`).trim(),
    mode,
    category: String(raw.category || 'general').trim(),
    icon,
    title,
    reason: String(raw.reason || '').trim(),
    prompt,
    source: String(raw.source || 'rule').trim().toLowerCase() === 'ai' ? 'ai' : 'rule',
  };
}

function normalizeNextActionsList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const act = normalizeNextAction(rawList[i], i);
    if (!act) continue;
    const dedup = `${act.mode}:${act.title}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push(act);
    if (out.length >= 3) break;
  }
  return out;
}

function normalizeAutoReceipt(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = String(raw.status || '').trim().toLowerCase();
  const ruleId = String(raw.ruleId ?? raw.rule_id ?? '').trim();
  const ruleTitle = String(raw.ruleTitle ?? raw.rule_title ?? '').trim();
  const actionTaken = String(raw.actionTaken ?? raw.action_taken ?? '').trim();
  const summary = String(raw.summary ?? '').trim();
  const reason = String(raw.reason ?? '').trim();
  const error = String(raw.error ?? '').trim();
  const roomId = String(raw.roomId ?? raw.room_id ?? '').trim();
  const messageId = String(raw.messageId ?? raw.message_id ?? '').trim();
  const executedAt = raw.executedAt ?? raw.executed_at ?? null;
  if (!status && !ruleId && !ruleTitle && !actionTaken && !summary && !reason && !error) return null;
  return {
    status: status || 'completed',
    ruleId,
    ruleTitle,
    actionTaken,
    summary,
    reason,
    error,
    roomId,
    messageId,
    executedAt,
  };
}

function resolveAutoReceiptMeta(receipt) {
  if (!receipt || typeof receipt !== 'object') return null;
  const st = String(receipt.status || '').toLowerCase();
  if (st === 'completed') {
    return {
      pillCls: 'is-auto-ok',
      pillText: '✦ 已自动处理',
      cardCls: 'is-auto-ok',
      icon: 'sparkles',
      title: receipt.ruleTitle
        ? `已按规则「${receipt.ruleTitle}」自动处理`
        : '已按免审规则自动处理',
    };
  }
  if (st === 'redline_blocked') {
    return {
      pillCls: 'is-auto-warn',
      pillText: '⚠ 红线拦截',
      cardCls: 'is-auto-warn',
      icon: 'shield',
      title: '触及高危红线，已暂停并等您确认',
    };
  }
  return {
    pillCls: 'is-auto-err',
    pillText: '⚠ 自动处理需介入',
    cardCls: 'is-auto-err',
    icon: 'alert',
    title:
      st === 'budget_exceeded'
        ? '自动处理未完成（已达每日免审上限），需您介入'
        : '自动处理未完成，需您介入',
  };
}

function renderAutoReceiptCardHtml(receipt) {
  const meta = resolveAutoReceiptMeta(receipt);
  if (!meta) return '';
  const timeText = receipt.executedAt ? `${fmtDate(receipt.executedAt)} · ${fmtRelative(receipt.executedAt)}` : '';
  return `
    <section class="ibx-auto-receipt-card ${esc(meta.cardCls)}" aria-label="自动处理回执">
      <div class="ibx-auto-receipt-head">
        <div class="ibx-auto-receipt-title-wrap">
          <span class="ibx-auto-receipt-ico" aria-hidden="true">${ico(meta.icon, 14)}</span>
          <div class="ibx-auto-receipt-titles">
            <div class="ibx-auto-receipt-kicker">
              <span>自动处理回执</span>
              ${receipt.ruleTitle && receipt.status !== 'completed' ? `<span class="ibx-auto-receipt-rule">规则：${esc(receipt.ruleTitle)}</span>` : ''}
            </div>
            <div class="ibx-auto-receipt-title">${esc(meta.title)}</div>
          </div>
        </div>
        ${timeText ? `<span class="ibx-auto-receipt-time" title="${esc(fmtDate(receipt.executedAt))}">${esc(timeText)}</span>` : ''}
      </div>
      <div class="ibx-auto-receipt-body">
        ${receipt.actionTaken ? `<div class="ibx-auto-receipt-action"><span class="ibx-auto-receipt-k">执行动作</span><span class="ibx-auto-receipt-v">${esc(receipt.actionTaken)}</span></div>` : ''}
        ${receipt.summary ? `<div class="ibx-auto-receipt-summary">${renderMarkdownLite(receipt.summary)}</div>` : ''}
        ${receipt.reason ? `<div class="ibx-auto-receipt-note"><span class="ibx-auto-receipt-k">说明</span><span>${esc(receipt.reason)}</span></div>` : ''}
        ${receipt.error ? `<div class="ibx-auto-receipt-err">${ico('alert', 12)}<span>${esc(receipt.error)}</span></div>` : ''}
      </div>
      ${
        receipt.roomId
          ? `
        <div class="ibx-auto-receipt-foot">
          <button
            type="button"
            class="ibx-btn is-xs is-soft ibx-auto-receipt-btn"
            data-ibx-act="open-receipt-room"
            data-ibx-room="${esc(receipt.roomId)}"
          >
            <span>查看执行会话 ↗</span>
          </button>
        </div>
      `
          : ''
      }
    </section>
  `;
}

function normalizeItem(raw = {}) {
  const thread = Array.isArray(raw.thread) ? raw.thread : [];
  const investigations = Array.isArray(raw.investigations) ? raw.investigations : [];
  const nextActions = normalizeNextActionsList(
    Array.isArray(raw.nextActions) && raw.nextActions.length
      ? raw.nextActions
      : raw.dotReport?.nextActions
  );
  const status = raw.status || 'pending';
  const kind = raw.kind || (raw.proposal ? 'proposal' : 'notice');
  const triageLevel =
    raw.triageLevel ||
    (kind === 'proposal'
      ? 'action_required'
      : kind === 'alert'
        ? 'alert'
        : 'notice');
  const linkedSession =
    raw.linkedSession && typeof raw.linkedSession === 'object' && raw.linkedSession.roomId
      ? {
          roomId: String(raw.linkedSession.roomId || '').trim(),
          archived: Boolean(raw.linkedSession.archived),
          isBusy: Boolean(raw.linkedSession.isBusy),
          canComplete:
            raw.linkedSession.canComplete !== undefined
              ? Boolean(raw.linkedSession.canComplete)
              : !raw.linkedSession.isBusy,
          blockReason: String(raw.linkedSession.blockReason || '').trim(),
          name: String(raw.linkedSession.name || raw.linkedSession.title || '').trim(),
          updatedAt: raw.linkedSession.updatedAt || null,
        }
      : null;
  const canComplete =
    raw.canComplete !== undefined
      ? Boolean(raw.canComplete)
      : linkedSession
        ? Boolean(linkedSession.canComplete)
        : true;
  const completeBlockReason = String(
    raw.completeBlockReason ||
      linkedSession?.blockReason ||
      (canComplete ? '' : '会话执行中，结束后可完成')
  ).trim();
  const active = status !== 'done' && status !== 'dismissed';
  const taskState = String(
    raw.taskState || (active && linkedSession && !linkedSession.archived ? 'in_progress' : '')
  ).trim();
  const unread =
    raw.unread !== undefined
      ? Boolean(raw.unread) && active
      : active && !raw.readAt;

  return {
    ...raw,
    key: String(raw.key || raw.id || ''),
    kind,
    triageLevel,
    severity: raw.severity || (triageLevel === 'alert' ? 'warn' : 'info'),
    source: String(raw.source || 'infra').trim().toLowerCase(),
    title: String(raw.title || '未命名收件'),
    summary: String(raw.summary || ''),
    count: Math.max(1, Number(raw.count ?? raw.occurrenceCount) || 1),
    occurrenceCount: Math.max(1, Number(raw.occurrenceCount ?? raw.count) || 1),
    status,
    unread,
    readAt: raw.readAt || '',
    taskState,
    linkedSession,
    canComplete,
    completeBlockReason,
    createdAt: raw.createdAt || raw.updatedAt || null,
    updatedAt: raw.updatedAt || raw.createdAt || null,
    panelRoute: raw.panelRoute && raw.panelRoute.view ? raw.panelRoute : null,
    dotReport: raw.dotReport && typeof raw.dotReport === 'object' ? raw.dotReport : null,
    autoReceipt: normalizeAutoReceipt(
      raw.autoReceipt ?? raw.auto_receipt ?? raw.dotReport?.autoReceipt ?? raw.meta?.autoReceipt
    ),
    proposal: raw.proposal && typeof raw.proposal === 'object' ? raw.proposal : null,
    investigations,
    nextActions,
    thread,
    threadCount: Number.isFinite(Number(raw.threadCount)) ? Number(raw.threadCount) : thread.length,
  };
}

function computeTabCounts(items) {
  const counts = {
    all: 0,
    unread: 0,
    mail: 0,
    inProgress: 0,
    archived: 0,
  };
  for (const it of items) {
    if (it.status === 'dismissed') continue;
    if (it.status === 'done') {
      counts.archived += 1;
      continue;
    }
    counts.all += 1;
    if (isUnreadItem(it)) counts.unread += 1;
    if (isMailItem(it)) counts.mail += 1;
    if (isInProgressTask(it)) counts.inProgress += 1;
  }
  return counts;
}

function normalizeFeedResponse(res) {
  const rawList = Array.isArray(res?.items) ? res.items : [];
  const items = rawList.map(normalizeItem).filter((it) => !isExcludedInboxItem(it));
  const counts = computeTabCounts(items);
  const overview = res?.overview && typeof res.overview === 'object' ? res.overview : {};
  return { items, counts, overview };
}

function unreadDotClass(item) {
  if (item.severity === 'critical' || item.severity === 'high') return 'is-critical';
  if (item.triageLevel === 'action_required') return 'is-action';
  if (item.triageLevel === 'alert' || item.severity === 'warn') return 'is-alert';
  return 'is-unread';
}

function matchesViewTab(item, tab, { keptUnreadKey = '' } = {}) {
  if (!item || item.status === 'dismissed') return false;
  if (tab === 'archived') return item.status === 'done';
  if (item.status === 'done') return false;
  if (tab === 'all') return true;
  if (tab === 'unread') {
    return isUnreadItem(item) || (keptUnreadKey && item.key === keptUnreadKey && isActiveStatus(item));
  }
  if (tab === 'mail') return isMailItem(item);
  if (tab === 'in_progress') return isInProgressTask(item);
  return true;
}

function matchesSearch(item, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const em = item.emailMeta || item.meta?.emailMeta || {};
  const hay = [
    item.title,
    item.summary,
    item.sender,
    item.reason,
    item.rawDetail,
    item.source,
    SOURCE_META[item.source]?.label || '',
    KIND_LABELS[item.kind] || '',
    em.from || '',
    em.sender || '',
    em.subject || '',
    em.snippet || '',
    item.dotReport?.title || '',
    item.dotReport?.subtitle || '',
    item.dotReport?.headline || '',
    item.dotReport?.summary || '',
    item.dotReport?.target || '',
    item.proposal?.title || '',
    item.proposal?.summary || '',
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

function resolveNextActions(item) {
  if (!item || typeof item !== 'object') return [];
  if (Array.isArray(item.nextActions) && item.nextActions.length > 0) {
    return item.nextActions.slice(0, 3);
  }

  const isMail = isMailItem(item);
  const mailDetail = isMail ? extractMailDetail(item) : null;
  const title = isMail ? mailDetail?.subject || item.title : item.dotReport?.title || item.title;
  const sender = isMail ? mailDetail?.sender || item.sender || '' : '';
  const corpus = [
    title,
    item.summary,
    item.reason,
    sender,
    item.rawDetail,
    item.dotReport?.headline,
    item.dotReport?.summary,
    item.dotReport?.target,
  ]
    .filter(Boolean)
    .join(' ');
  const shortTitle = title.length > 28 ? `${title.slice(0, 27)}…` : title;

  // 1) CI / GitHub Actions / Build Failure
  if (/github\s*actions|workflow|run\s+failed|ci\s*fail|build\s*fail|pipeline|构建失败|流水线|测试失败/i.test(corpus)) {
    const repoMatch = corpus.match(/\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\b/);
    const repoLabel = repoMatch ? repoMatch[1] : shortTitle;
    return [
      {
        id: 'fb_ci_fix',
        mode: 'task',
        category: 'ci',
        icon: 'wrench',
        title: '排查并修复 CI 失败',
        reason: `针对 ${repoLabel} 拉取失败日志、定位报错提交并给出修复方案`,
        prompt: `请排查「${title}」这次 CI 失败：拉取对应失败 job 日志、定位具体报错文件和根因，并给出或实施最小修复方案。`,
        source: 'rule',
      },
      {
        id: 'fb_ci_root',
        mode: 'ask',
        category: 'ci',
        icon: 'search',
        title: '快速定位失败根因',
        reason: `提炼本次失败的触发分支、出错环节与是否影响主线发布`,
        prompt: `基于当前通知信息，快速帮我拆解「${title}」最可能的失败原因、影响范围和优先核查点。`,
        source: 'rule',
      },
    ];
  }

  // 2) Account Security / Login / Auth Alerts
  if (/security|sign[- ]?in|login|password|2fa|token|oauth|credential|异常登录|安全提醒|风险告警|权限变更/i.test(corpus)) {
    return [
      {
        id: 'fb_sec_audit',
        mode: 'task',
        category: 'security',
        icon: 'shield',
        title: '核查登录与安全风险',
        reason: `核对「${shortTitle}」的来源设备/IP、会话活动与凭据轮换需求`,
        prompt: `请帮我核查安全事件「${title}」：梳理可疑来源 IP/设备、判断是否需要立刻撤销会话或轮换密钥，并列出逐步核查清单。`,
        source: 'rule',
      },
      {
        id: 'fb_sec_eval',
        mode: 'ask',
        category: 'security',
        icon: 'search',
        title: '评估风险等级与紧迫度',
        reason: '判断属于正常自操作触发还是异常入侵，明确当下是否需立即处置',
        prompt: `请评估「${title}」的风险等级：这更像是正常操作还是异常风险？我需要立刻做哪几件事？`,
        source: 'rule',
      },
    ];
  }

  // 3) Billing / Renewal / Invoice
  if (/invoice|billing|receipt|payment|renew|expir|subscription|账单|扣费|续费|到期|发票/i.test(corpus)) {
    return [
      {
        id: 'fb_bill_check',
        mode: 'ask',
        category: 'billing',
        icon: 'credit-card',
        title: '核对账单金额与周期',
        reason: `提取「${shortTitle}」的扣费金额、服务项与续费截止日，排查异常扣费`,
        prompt: `请帮我提取「${title}」中的关键账单信息（服务方、金额、周期、到期日），并判断是否需要关注续费或异常扣费。`,
        source: 'rule',
      },
      {
        id: 'fb_bill_track',
        mode: 'task',
        category: 'billing',
        icon: 'check',
        title: '记账或创建续费待办',
        reason: '同步登记到记账本或设置到期前提醒，避免服务中断',
        prompt: `请结合「${title}」帮我确认是否需要写入记账本或建立续费跟进待办，并执行对应整理。`,
        source: 'rule',
      },
    ];
  }

  // 4) Infrastructure / Alert / Service Degradation
  if (!isMail || /50[0234]|429|timeout|down|offline|disk|cpu|memory|waf|pve|网关|异常|告警|中断|超时/i.test(corpus)) {
    return [
      {
        id: 'fb_infra_fix',
        mode: 'task',
        category: 'infra',
        icon: 'wrench',
        title: '排查异常根因与上游状态',
        reason: `围绕「${shortTitle}」联动日志与节点状态定位根因并核验恢复情况`,
        prompt: `请深入排查「${title}」：检查相关服务日志、上游连通性与节点资源指标，确认根因及当前是否已恢复，并提出处理方案。`,
        source: 'rule',
      },
      {
        id: 'fb_infra_status',
        mode: 'ask',
        category: 'infra',
        icon: 'refresh',
        title: '判断是否已恢复与影响面',
        reason: '梳理最可能诱因、当前影响范围与首要核查指标',
        prompt: `请基于现有上下文分析「${title}」的可能根因、当前影响面，以及我应最先检查哪些指标来确认恢复。`,
        source: 'rule',
      },
    ];
  }

  // 5) Mail — distinguish automated/no-reply vs human mail
  const isAutomatedMail = /no-?reply|notifications?@|mailer-daemon|donotreply|bot@|alert@|digest@/i.test(sender);
  if (isAutomatedMail) {
    return [
      {
        id: 'fb_auto_summary',
        mode: 'ask',
        category: 'mail',
        icon: 'sparkles',
        title: '提炼核心要点与待办',
        reason: `快速梳理「${shortTitle}」中的关键变化、截止时间与需采取的动作`,
        prompt: `请帮我提炼这封通知邮件「${title}」的核心要点，明确告诉我有没有必须处理的事项或截止时间。`,
        source: 'rule',
      },
      {
        id: 'fb_auto_task',
        mode: 'task',
        category: 'mail',
        icon: 'wrench',
        title: '转为任务深入跟进',
        reason: '开启小黑独立追踪会话，结合上下文持续排查或执行后续操作',
        prompt: `请基于邮件「${title}」开启跟进：梳理完整背景、核查相关状态并帮我推进下一步处理。`,
        source: 'rule',
      },
    ];
  }

  return [
    {
      id: 'fb_mail_summary',
      mode: 'ask',
      category: 'mail',
      icon: 'sparkles',
      title: '提炼核心诉求与待办',
      reason: `梳理发件人核心诉求、关键时间节点与我方需要确认的事项`,
      prompt: `请帮我提炼这封邮件「${title}」的核心诉求、关键信息和我需要做出的决策。`,
      source: 'rule',
    },
    {
      id: 'fb_mail_reply',
      mode: 'ask',
      category: 'mail',
      icon: 'mail',
      title: '草拟简洁邮件回复',
      reason: '根据邮件语境生成得体、可直接修改使用的回复草稿',
      prompt: `请基于「${title}」的上下文，帮我草拟一封简洁得体的邮件回复，并说明需要我补充确认的细节。`,
      source: 'rule',
    },
    {
      id: 'fb_mail_task',
      mode: 'task',
      category: 'mail',
      icon: 'wrench',
      title: '开启任务会话处理',
      reason: '带入邮件完整上下文到总助理会话中持续跟进与执行',
      prompt: `请围绕邮件「${title}」帮我整理处理方案并逐步跟进执行。`,
      source: 'rule',
    },
  ];
}

function isEditableProposal(proposal) {
  if (!proposal || proposal.status !== 'pending') return false;
  const p = proposal.payload;
  if (!p || typeof p !== 'object') return false;
  const at = String(proposal.actionType || '').toLowerCase();
  return (
    at.includes('email') ||
    at.includes('gmail') ||
    at.includes('note') ||
    'subject' in p ||
    'body' in p ||
    'content' in p
  );
}

/* ============================================================================
 * 3. Main Exported View Renderer: renderView(hostEl, ctx)
 * ============================================================================ */

export function renderView(hostEl, ctx = {}) {
  let destroyed = false;
  let sseDebounceTimer = null;
  let linkedRoomPollTimer = null;
  let linkedRoomSseDebounceTimer = null;
  let linkedRoomDeltaRafId = null;
  let fetchSeq = 0;
  const linkedRoomFetchSeq = new Map();
  let askImeComposing = false;

  const initialSplit = loadSavedSplitPct();

  // Consume deep-link key from ctx.navParams, ctx.consumeRouteParams(), or store
  let initialDeepLinkKey = '';
  try {
    const routeParams = typeof ctx?.consumeRouteParams === 'function' ? ctx.consumeRouteParams() : null;
    const storeState = ctx?.store?.get?.();
    initialDeepLinkKey = String(
      ctx?.navParams?.itemKey ||
        routeParams?.itemKey ||
        storeState?.pendingInboxItemKey ||
        ''
    ).trim();
    if (storeState?.pendingInboxItemKey && typeof ctx?.store?.set === 'function') {
      ctx.store.set({ pendingInboxItemKey: null });
    }
  } catch {
    initialDeepLinkKey = '';
  }

  const state = {
    loading: !__inboxSwrCache.data,
    refreshing: false,
    scanning: false,
    error: '',
    items: __inboxSwrCache.data ? __inboxSwrCache.data.items : [],
    counts: __inboxSwrCache.data
      ? __inboxSwrCache.data.counts
      : { all: 0, unread: 0, mail: 0, inProgress: 0, archived: 0 },
    overview: __inboxSwrCache.data ? __inboxSwrCache.data.overview : {},
    viewTab: 'all',
    searchQuery: '',
    filterPanelOpen: false,
    sourceFilter: 'all',
    severityFilter: 'all',
    readFilter: 'all',
    sortBy: 'smart',
    batchMode: false,
    selectedKey: '',
    detailTab: 'detail',
    lastRenderedDetailTab: null,
    mobileDetailOpen: false,
    pendingSelectKey: initialDeepLinkKey,
    // Keep recently-read items stable in place until tab switch or refresh
    justReadSelectedKey: '',
    sessionJustReadKeys: new Set(),
    silentReadingKeys: new Set(),
    checkedKeys: new Set(),
    busyKeys: new Set(),
    busyProposals: new Set(),
    investigatingKeys: new Set(),
    forkingKeys: new Set(),
    executingActionMap: new Map(),
    askingKeys: new Set(),
    optimisticAskPrompt: new Map(),
    askDrafts: new Map(),
    linkedRoomMessages: new Map(),
    linkedRoomMeta: new Map(),
    linkedRoomFetchedAt: new Map(),
    linkedRoomErrors: new Map(),
    linkedRoomLoading: new Set(),
    sendingLinkedRoomKeys: new Set(),
    stoppingRoomIds: new Set(),
    permissionBusyRooms: new Set(),
    retryingRoomMsgIds: new Set(),
    optimisticRoomPrompt: new Map(),
    optimisticRoomAttachments: new Map(),
    optimisticRoomSteering: new Map(),
    composerAttachments: new Map(),
    uploadingAttachmentKeys: new Set(),
    composerPopover: '',
    suggestCollapsedOverrides: new Map(),
    lastRenderedChatFootKey: null,
    lastRenderedChatFootAsking: false,
    lastRenderedChatFootHasLinkedRoom: false,
    lastRenderedChatFootLive: false,
    lastRenderedChatFootAttSig: '',
    lastRenderedChatFootPopover: '',
    lastRenderedChatFootUploading: false,
    lastRenderedChatFootStopping: false,
    editingProposalId: null,
    proposalEditDraft: null,
    // Slide-over drawer state
    drawerOpen: false,
    drawerLoading: false,
    drawerSavingConfig: false,
    drawerConfig: normalizeProactiveConfig(__inboxSwrCache.data?.overview?.proactiveConfig || {}),
    drawerFocusNoteExpanded: false,
    drawerConcerns: [],
    drawerBusyConcernIds: new Set(),
    drawerConfirmDelId: null,
    drawerAddOpen: false,
    drawerSavingConcern: false,
    drawerAddDraft: createDefaultConcernDraft(),
    drawerAddError: '',
    drawerAddSourceMode: false,
    drawerEditingConcernId: null,
    drawerEditDraft: null,
    drawerEditError: '',
    drawerEditSourceMode: false,
    drawerSavingEditConcern: false,
  };

  /* ---- Build Stable Outer Shell ---- */
  hostEl.innerHTML = `
    <div class="ibx-root" id="ibxRoot" style="--ibx-split:${initialSplit}%">
      <!-- Left Pane: True Mail-Style 5-View Inbox List -->
      <section class="ibx-pane ibx-queue-pane" aria-label="收件箱列表">
        <header class="ibx-q-head">
          <div class="ibx-q-head-left">
            <span class="ibx-q-icon">${ico('inbox', 15)}</span>
            <h2 class="ibx-q-title">收件箱</h2>
            <span id="ibxHeaderBadge"></span>
          </div>
          <div class="ibx-q-head-right" id="ibxHeaderActions"></div>
        </header>

        <div class="ibx-filters">
          <div class="ibx-search-row">
            <div class="ibx-search-wrap">
              <span class="ibx-search-ico">${ico('search', 13)}</span>
              <input
                type="text"
                class="ibx-search-input"
                id="ibxSearchInput"
                placeholder="搜索发件人、标题或正文…"
                autocomplete="off"
                spellcheck="false"
                aria-label="搜索发件人、标题或正文"
              />
              <button type="button" class="ibx-search-clear" id="ibxSearchClear" style="display:none;" aria-label="清空搜索">×</button>
            </div>
            <div class="ibx-tools-inline" id="ibxToolsInline"></div>
          </div>
          <div class="ibx-filter-panel" id="ibxFilterPanel"></div>
          <div class="ibx-seg-strip" id="ibxSegStrip" role="tablist" aria-label="收件箱视图切换"></div>
        </div>

        <div class="ibx-batch-bar" id="ibxBatchBar"></div>

        <div class="ibx-queue-list ibx-scroll" id="ibxQueueList" role="listbox" aria-label="收件列表"></div>

        <footer class="ibx-q-foot" aria-hidden="true">
          <div class="ibx-kbd-group">
            <span class="ibx-kbd-item"><kbd class="ibx-kbd">J</kbd><kbd class="ibx-kbd">K</kbd> 切换</span>
            <span class="ibx-kbd-item"><kbd class="ibx-kbd">E</kbd> 归档</span>
            <span class="ibx-kbd-item"><kbd class="ibx-kbd">X</kbd> 忽略</span>
            <span class="ibx-kbd-item"><kbd class="ibx-kbd">Enter</kbd> 追问小黑</span>
            <span class="ibx-kbd-item"><kbd class="ibx-kbd">R</kbd> 刷新</span>
          </div>
          <span id="ibxFootStatus"></span>
        </footer>
      </section>

      <!-- Drag-Resizable Center Splitter -->
      <div
        class="ibx-resizer"
        id="ibxResizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整收件箱左右分栏宽度，双击重置"
        title="拖动调整宽度，双击重置"
      ></div>

      <!-- Right Pane: Toolbar + Unified Tab Group Card + Independent Next Actions Card + Bottom Composer Dock -->
      <section class="ibx-pane ibx-detail-pane" id="ibxDetailPane" aria-label="收件阅读与小黑卡片对话">
        <div class="ibx-detail-shell" id="ibxDetailShell">
          <div id="ibxDetailTop" class="ibx-detail-top"></div>
          <div class="ibx-detail-stage" id="ibxDetailStage">
            <section class="ibx-main-group" id="ibxMainGroup" aria-label="邮件原文与小黑对话">
              <div class="ibx-group-head" id="ibxGroupHead"></div>
              <div class="ibx-group-body ibx-scroll" id="ibxGroupBody"></div>
            </section>
            <section class="ibx-card-suggest" id="ibxSuggestCard" aria-label="小黑下一步建议"></section>
          </div>
          <div class="ibx-composer-dock" id="ibxChatFoot"></div>
        </div>
        <div class="ibx-right-empty" id="ibxRightEmpty" style="display:none;"></div>
      </section>

      <!-- Slide-Over Quick Drawer Host -->
      <div id="ibxDrawerHost"></div>
    </div>
  `;

  const rootEl = hostEl.querySelector('#ibxRoot');
  const headerBadgeEl = hostEl.querySelector('#ibxHeaderBadge');
  const headerActionsEl = hostEl.querySelector('#ibxHeaderActions');
  const segStripEl = hostEl.querySelector('#ibxSegStrip');
  const toolsInlineEl = hostEl.querySelector('#ibxToolsInline');
  const filterPanelEl = hostEl.querySelector('#ibxFilterPanel');
  const searchInputEl = hostEl.querySelector('#ibxSearchInput');
  const searchClearEl = hostEl.querySelector('#ibxSearchClear');
  const batchBarEl = hostEl.querySelector('#ibxBatchBar');
  const queueListEl = hostEl.querySelector('#ibxQueueList');
  const footStatusEl = hostEl.querySelector('#ibxFootStatus');
  const resizerEl = hostEl.querySelector('#ibxResizer');
  const detailShellEl = hostEl.querySelector('#ibxDetailShell');
  const detailTopEl = hostEl.querySelector('#ibxDetailTop');
  const groupHeadEl = hostEl.querySelector('#ibxGroupHead');
  const groupBodyEl = hostEl.querySelector('#ibxGroupBody');
  const suggestCardEl = hostEl.querySelector('#ibxSuggestCard');
  const chatFootEl = hostEl.querySelector('#ibxChatFoot');
  const rightEmptyEl = hostEl.querySelector('#ibxRightEmpty');
  const drawerHostEl = hostEl.querySelector('#ibxDrawerHost');

  /* ---- Helpers ---- */

  function normalizeItemSourceGroup(item) {
    const src = String(item?.source || '').trim().toLowerCase();
    if (isMailItem(item) || src === 'gmail' || src === 'mail') return 'gmail';
    if (src === 'open_loop' || src === 'task') return 'task';
    if (src === 'infra' || src === 'proposal' || src === 'schedule' || src === 'notes' || src === 'ledger') {
      return src;
    }
    return src || 'other';
  }

  function matchesExtraFilters(item) {
    if (state.sourceFilter !== 'all') {
      if (normalizeItemSourceGroup(item) !== state.sourceFilter) return false;
    }
    if (state.readFilter === 'unread' && !isUnreadItem(item)) return false;
    if (state.readFilter === 'read' && isUnreadItem(item)) return false;
    if (state.severityFilter !== 'all') {
      const sev = String(item?.severity || '').toLowerCase();
      const tri = String(item?.triageLevel || '').toLowerCase();
      if (state.severityFilter === 'high') {
        if (sev !== 'critical' && sev !== 'high' && tri !== 'action_required') return false;
      } else if (state.severityFilter === 'warn') {
        if (sev !== 'warn' && tri !== 'alert') return false;
      } else if (state.severityFilter === 'info') {
        if (sev === 'critical' || sev === 'high' || sev === 'warn' || tri === 'action_required' || tri === 'alert') {
          return false;
        }
      }
    }
    return true;
  }

  function getActiveFilterCount() {
    let n = 0;
    if (state.sourceFilter !== 'all') n += 1;
    if (state.readFilter !== 'all') n += 1;
    if (state.severityFilter !== 'all') n += 1;
    if (state.sortBy !== 'smart') n += 1;
    return n;
  }

  function resetExtraFilters() {
    state.sourceFilter = 'all';
    state.readFilter = 'all';
    state.severityFilter = 'all';
    state.sortBy = 'smart';
  }

  function sortItemsForView(list) {
    return list.slice().sort((a, b) => {
      if (state.sortBy === 'newest') {
        const diff = toMs(b.updatedAt || b.createdAt) - toMs(a.updatedAt || a.createdAt);
        return diff !== 0 ? diff : String(b.key).localeCompare(String(a.key));
      }
      if (state.sortBy === 'oldest') {
        const diff = toMs(a.updatedAt || a.createdAt) - toMs(b.updatedAt || b.createdAt);
        return diff !== 0 ? diff : String(a.key).localeCompare(String(b.key));
      }

      // 1) Archived items always below active items
      const aDone = a.status === 'done' ? 1 : 0;
      const bDone = b.status === 'done' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;

      // 2) Within active items, unread & in-progress tasks pinned above older read items
      if (!aDone && !bDone) {
        const aHot =
          isUnreadItem(a) || isInProgressTask(a) || state.sessionJustReadKeys.has(a.key) ? 0 : 1;
        const bHot =
          isUnreadItem(b) || isInProgressTask(b) || state.sessionJustReadKeys.has(b.key) ? 0 : 1;
        if (aHot !== bHot) return aHot - bHot;
      }

      // 3) Most recent first
      const diff = toMs(b.updatedAt || b.createdAt) - toMs(a.updatedAt || a.createdAt);
      if (diff !== 0) return diff;
      return String(b.key).localeCompare(String(a.key));
    });
  }

  function getFilteredItems() {
    const matched = state.items.filter(
      (it) =>
        matchesViewTab(it, state.viewTab, { keptUnreadKey: state.justReadSelectedKey }) &&
        matchesSearch(it, state.searchQuery) &&
        matchesExtraFilters(it)
    );
    return sortItemsForView(matched);
  }

  function getSelectedItem() {
    if (!state.selectedKey) return null;
    return state.items.find((it) => it.key === state.selectedKey) || null;
  }

  function getVisibleLinkedRoomMessages(roomId) {
    if (!roomId || !state.linkedRoomMessages.has(roomId)) return [];
    const list = state.linkedRoomMessages.get(roomId);
    if (!Array.isArray(list)) return [];
    return list.filter((m) => m && m.routeMode !== 'notification_brief' && m.senderType !== 'divider');
  }

  function hasLinkedRoomInFlight(roomId, item = null) {
    if (!roomId) return false;
    if (state.linkedRoomMessages.has(roomId)) {
      const msgs = state.linkedRoomMessages.get(roomId);
      if (Array.isArray(msgs) && msgs.some((m) => isRoomMessageInFlight(m))) {
        return true;
      }
      return false;
    }
    return Boolean(item?.linkedSession?.roomId === roomId && item.linkedSession.isBusy);
  }

  function hasItemConversation(item) {
    if (!item) return false;
    const linkedRoomId = item.linkedSession?.roomId || '';
    if (linkedRoomId) {
      if (getVisibleLinkedRoomMessages(linkedRoomId).length > 0) return true;
      if (state.linkedRoomLoading.has(linkedRoomId)) return true;
      if (state.sendingLinkedRoomKeys.has(item.key)) return true;
      if (state.optimisticRoomPrompt.has(linkedRoomId)) return true;
    }
    return (Array.isArray(item.thread) && item.thread.length > 0) || state.askingKeys.has(item.key);
  }

  function stopLinkedRoomPolling() {
    if (linkedRoomPollTimer) {
      clearInterval(linkedRoomPollTimer);
      linkedRoomPollTimer = null;
    }
  }

  function syncLinkedRoomPolling() {
    if (destroyed) {
      stopLinkedRoomPolling();
      return;
    }
    const item = getSelectedItem();
    const roomId = item?.linkedSession?.roomId || '';
    const shouldPoll = Boolean(roomId && hasLinkedRoomInFlight(roomId, item));
    if (!shouldPoll) {
      stopLinkedRoomPolling();
      return;
    }
    if (linkedRoomPollTimer) return;
    linkedRoomPollTimer = setInterval(() => {
      if (destroyed) {
        stopLinkedRoomPolling();
        return;
      }
      const cur = getSelectedItem();
      const curRoomId = cur?.linkedSession?.roomId || '';
      if (!curRoomId || !hasLinkedRoomInFlight(curRoomId, cur)) {
        stopLinkedRoomPolling();
        return;
      }
      loadLinkedRoomMessages(curRoomId, { silent: true, force: true });
    }, LINKED_ROOM_POLL_INTERVAL_MS);
  }

  function clearStaleLinkedSessionForRoom(cleanRoomId, targetItemKey = '') {
    if (cleanRoomId) {
      state.linkedRoomMessages.delete(cleanRoomId);
      state.linkedRoomMeta.delete(cleanRoomId);
      state.linkedRoomFetchedAt.delete(cleanRoomId);
      state.linkedRoomErrors.delete(cleanRoomId);
      state.linkedRoomLoading.delete(cleanRoomId);
      state.optimisticRoomPrompt.delete(cleanRoomId);
      state.optimisticRoomAttachments.delete(cleanRoomId);
      state.optimisticRoomSteering.delete(cleanRoomId);
    }
    let changed = false;
    state.items = state.items.map((it) => {
      const matchRoom = cleanRoomId && it.linkedSession?.roomId === cleanRoomId;
      const matchKey = targetItemKey && it.key === targetItemKey;
      if (!matchRoom && !matchKey) return it;
      changed = true;
      return {
        ...it,
        linkedSession: null,
        canComplete: true,
        completeBlockReason: '',
      };
    });
    if (changed) {
      persistSwrCache();
      notifyGlobalInboxUpdated();
    }
  }

  async function loadLinkedRoomMessages(
    roomId,
    { silent = false, force = false, scrollToBottom = false } = {}
  ) {
    const cleanRoomId = String(roomId || '').trim();
    if (!cleanRoomId || destroyed) return;

    const fetchedAt = state.linkedRoomFetchedAt.get(cleanRoomId) || 0;
    const isFresh = state.linkedRoomMessages.has(cleanRoomId) && Date.now() - fetchedAt < LINKED_ROOM_STALE_MS;
    if (!force && isFresh) {
      syncLinkedRoomPolling();
      return;
    }

    const seq = (linkedRoomFetchSeq.get(cleanRoomId) || 0) + 1;
    linkedRoomFetchSeq.set(cleanRoomId, seq);

    const prevMsgs = state.linkedRoomMessages.get(cleanRoomId);
    const wasInFlight = Array.isArray(prevMsgs) && prevMsgs.some((m) => isRoomMessageInFlight(m));

    if (!silent && !state.linkedRoomMessages.has(cleanRoomId)) {
      state.linkedRoomLoading.add(cleanRoomId);
      const cur = getSelectedItem();
      if (cur?.linkedSession?.roomId === cleanRoomId && state.detailTab === 'chat') {
        renderDetail({ preserveChatFootInput: true });
      }
    }

    try {
      const res = await apiGet(`/api/agent-chat/rooms/${encodeURIComponent(cleanRoomId)}/messages`);
      if (destroyed || linkedRoomFetchSeq.get(cleanRoomId) !== seq) return;

      const messages = Array.isArray(res?.messages) ? res.messages : [];
      state.linkedRoomMessages.set(cleanRoomId, messages);
      if (res?.room && typeof res.room === 'object') {
        const prevMeta = state.linkedRoomMeta.get(cleanRoomId) || {};
        state.linkedRoomMeta.set(cleanRoomId, {
          ...prevMeta,
          ...res.room,
          permissionMode:
            res.room.permissionMode === 'sandbox' || res.room.permission_mode === 'sandbox'
              ? 'sandbox'
              : 'full_access',
        });
      }
      state.linkedRoomFetchedAt.set(cleanRoomId, Date.now());
      state.linkedRoomErrors.delete(cleanRoomId);
      state.linkedRoomLoading.delete(cleanRoomId);

      const nowInFlight = messages.some((m) => isRoomMessageInFlight(m));
      const cur = getSelectedItem();
      if (cur?.linkedSession?.roomId === cleanRoomId) {
        renderDetail({ preserveChatFootInput: true, stickToBottom: scrollToBottom });
      }
      syncLinkedRoomPolling();

      // When a linked session finishes running, refresh feed once so isBusy & canComplete update
      if (wasInFlight && !nowInFlight) {
        loadFeed({ silent: true });
      }
    } catch (err) {
      if (destroyed || linkedRoomFetchSeq.get(cleanRoomId) !== seq) return;
      state.linkedRoomLoading.delete(cleanRoomId);
      if (err?.status === 404) {
        clearStaleLinkedSessionForRoom(cleanRoomId);
        renderQueue();
        renderDetail({ forceChatFoot: true });
        syncLinkedRoomPolling();
        return;
      }
      state.linkedRoomErrors.set(cleanRoomId, err?.data?.error || err?.message || '加载追踪会话消息失败');
      const cur = getSelectedItem();
      if (cur?.linkedSession?.roomId === cleanRoomId && state.detailTab === 'chat') {
        renderDetail({ preserveChatFootInput: true });
      }
      syncLinkedRoomPolling();
    }
  }

  function ensureSelectionInCurrentView() {
    const filtered = getFilteredItems();
    if (!filtered.length) {
      state.selectedKey = '';
      state.mobileDetailOpen = false;
      return null;
    }
    if (!state.selectedKey || !filtered.some((it) => it.key === state.selectedKey)) {
      state.selectedKey = filtered[0].key;
      state.detailTab = 'detail';
      state.editingProposalId = null;
    }
    return getSelectedItem();
  }

  function openChatRoom(roomId) {
    if (!roomId) return;
    if (typeof ctx?.navigate === 'function') {
      ctx.navigate('agent-chat', { roomId });
      return;
    }
    window.dispatchEvent(
      new CustomEvent('homenet:select-channel', {
        detail: { channelId: roomId, roomId },
      })
    );
  }

  function notifyGlobalInboxUpdated() {
    try {
      window.dispatchEvent(
        new CustomEvent('homenet:proactive-updated', {
          detail: { source: 'inbox' },
        })
      );
    } catch {
      // ignore
    }
  }

  function syncMobileDetailClass() {
    if (!rootEl) return;
    rootEl.classList.toggle('has-mobile-detail', Boolean(state.selectedKey && state.mobileDetailOpen));
  }

  function scrollSelectedRowIntoView() {
    if (!state.selectedKey || !queueListEl) return;
    requestAnimationFrame(() => {
      if (destroyed) return;
      const rows = queueListEl.querySelectorAll('.ibx-row');
      for (const row of rows) {
        if (row.dataset.ibxKey === state.selectedKey) {
          row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          break;
        }
      }
    });
  }

  function scrollChatToBottom() {
    requestAnimationFrame(() => {
      if (destroyed || !groupBodyEl) return;
      if (state.detailTab !== 'chat') return;
      groupBodyEl.scrollTo({ top: groupBodyEl.scrollHeight, behavior: 'smooth' });
    });
  }

  function persistSwrCache() {
    state.counts = computeTabCounts(state.items);
    __inboxSwrCache = {
      data: { items: state.items, counts: state.counts, overview: state.overview },
      fetchedAt: Date.now(),
    };
  }

  function markItemReadSilent(item) {
    if (!item || !isUnreadItem(item) || state.silentReadingKeys.has(item.key) || destroyed) return;

    const itemKey = item.key;
    const nowIso = new Date().toISOString();
    state.silentReadingKeys.add(itemKey);
    state.justReadSelectedKey = itemKey;
    state.sessionJustReadKeys.add(itemKey);

    state.items = state.items.map((it) =>
      it.key === itemKey ? { ...it, unread: false, readAt: it.readAt || nowIso } : it
    );
    persistSwrCache();

    // Non-blocking, silent network sync (falls back gracefully if backend lacks 'read' action)
    apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/action`, { action: 'read' })
      .then(() => {
        if (!destroyed) notifyGlobalInboxUpdated();
      })
      .catch(() => {
        // Silent fallback to notification read endpoint, never throws or toasts
        return apiPost('/api/assistant/notifications/read', { key: itemKey })
          .then(() => {
            if (!destroyed) notifyGlobalInboxUpdated();
          })
          .catch(() => {});
      })
      .finally(() => {
        state.silentReadingKeys.delete(itemKey);
      });
  }

  function selectItemByKey(
    key,
    {
      ensureVisible = true,
      scroll = true,
      fetchIfMissing = true,
      markReadIfUnread = false,
      openMobile = false,
    } = {}
  ) {
    const cleanKey = String(key || '').trim();
    if (!cleanKey) {
      state.selectedKey = '';
      state.mobileDetailOpen = false;
      state.editingProposalId = null;
      syncMobileDetailClass();
      renderQueue();
      renderDetail({ forceChatFoot: true });
      return;
    }

    const found = state.items.find((it) => it.key === cleanKey);
    if (!found) {
      if (fetchIfMissing) {
        state.pendingSelectKey = cleanKey;
        loadFeed({ silent: true });
      }
      return;
    }

    state.pendingSelectKey = '';
    if (state.justReadSelectedKey && state.justReadSelectedKey !== found.key) {
      state.justReadSelectedKey = '';
    }

    if (ensureVisible) {
      if (!matchesViewTab(found, state.viewTab)) {
        state.viewTab = found.status === 'done' ? 'archived' : 'all';
      }
      if (!matchesSearch(found, state.searchQuery)) {
        state.searchQuery = '';
        if (searchInputEl) searchInputEl.value = '';
        if (searchClearEl) searchClearEl.style.display = 'none';
      }
      if (!matchesExtraFilters(found)) {
        resetExtraFilters();
      }
    }

    const changedItem = state.selectedKey !== found.key;
    state.selectedKey = found.key;
    if (changedItem) {
      state.detailTab = 'detail';
      state.composerPopover = '';
    }
    if (openMobile) state.mobileDetailOpen = true;
    state.editingProposalId = null;

    if (markReadIfUnread && isUnreadItem(found)) {
      markItemReadSilent(found);
    }

    syncMobileDetailClass();
    renderHeader();
    renderFilters();
    renderQueue();
    renderDetail({ forceChatFoot: true });
    syncLinkedRoomPolling();
    if (scroll) scrollSelectedRowIntoView();
  }

  /* ---- Data Loading & Mutations ---- */

  async function loadFeed({ silent = false, resetSessionRead = false } = {}) {
    if (destroyed) return;
    const seq = ++fetchSeq;
    if (resetSessionRead) {
      state.sessionJustReadKeys.clear();
      state.justReadSelectedKey = '';
    }
    if (!silent && !state.items.length) {
      state.loading = true;
      renderAll();
    } else {
      state.refreshing = true;
      renderHeader();
    }
    state.error = '';

    try {
      const res = await apiGet('/api/inbox/feed');
      if (destroyed || seq !== fetchSeq) return;
      const norm = normalizeFeedResponse(res);
      __inboxSwrCache = { data: norm, fetchedAt: Date.now() };
      state.items = norm.items;
      state.counts = norm.counts;
      state.overview = norm.overview;
      state.loading = false;
      state.refreshing = false;

      // Prune checked keys that no longer exist
      const validKeys = new Set(state.items.map((it) => it.key));
      for (const k of Array.from(state.checkedKeys)) {
        if (!validKeys.has(k)) state.checkedKeys.delete(k);
      }

      // Honor pending deep-link selection
      if (state.pendingSelectKey) {
        const targetKey = state.pendingSelectKey;
        const target = state.items.find((it) => it.key === targetKey);
        state.pendingSelectKey = '';
        if (target) {
          selectItemByKey(target.key, {
            ensureVisible: true,
            scroll: true,
            fetchIfMissing: false,
            markReadIfUnread: false,
            openMobile: true,
          });
          return;
        }
      }

      ensureSelectionInCurrentView();
      syncMobileDetailClass();
      renderAll({ preserveChatFootInput: true });
      syncLinkedRoomPolling();
    } catch (err) {
      if (destroyed || seq !== fetchSeq) return;
      state.loading = false;
      state.refreshing = false;
      state.error = err?.message || '无法加载收件箱数据';
      if (!state.items.length) {
        renderAll();
      } else {
        renderHeader();
        toast(`刷新收件箱失败：${state.error}`, 'warn');
      }
    }
  }

  async function toggleReadState(itemKey, targetUnread) {
    if (!itemKey || state.busyKeys.has(itemKey) || destroyed) return;
    const action = targetUnread ? 'mark_unread' : 'read';

    const filteredBefore = getFilteredItems();
    const selIdxBefore = filteredBefore.findIndex((it) => it.key === state.selectedKey);

    state.busyKeys.add(itemKey);
    if (!targetUnread && state.justReadSelectedKey === itemKey) {
      state.justReadSelectedKey = '';
    }
    renderQueue();
    renderDetail({ preserveChatFootInput: true });

    try {
      let res = null;
      try {
        res = await apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/action`, { action });
      } catch (err) {
        if (action === 'read' && err?.status === 400) {
          res = await apiPost('/api/assistant/notifications/read', { key: itemKey });
        } else {
          throw err;
        }
      }
      if (destroyed) return;

      const nowIso = new Date().toISOString();
      state.items = state.items.map((it) =>
        it.key === itemKey
          ? { ...it, unread: Boolean(targetUnread), readAt: targetUnread ? '' : nowIso }
          : it
      );
      if (targetUnread) {
        state.sessionJustReadKeys.delete(itemKey);
      } else {
        state.sessionJustReadKeys.add(itemKey);
      }
      persistSwrCache();

      // If explicitly marked read while viewing 'unread' tab, advance smoothly to next unread
      if (!targetUnread && state.viewTab === 'unread' && state.selectedKey === itemKey) {
        state.justReadSelectedKey = '';
        const filteredAfter = getFilteredItems();
        if (filteredAfter.length > 0) {
          const nextIdx = Math.min(Math.max(0, selIdxBefore), filteredAfter.length - 1);
          state.selectedKey = filteredAfter[nextIdx].key;
        } else {
          state.selectedKey = '';
        }
        state.detailTab = 'detail';
      }

      const gs = res?.gmailSync && typeof res.gmailSync === 'object' ? res.gmailSync : null;
      const gsSynced = gs ? Boolean(gs.synced || gs.ok || gs.status === 'synced') : false;
      if (targetUnread) {
        toast('已标为未读', 'info', 2000);
      } else if (gs && gsSynced) {
        toast('已标为已读（已同步 Gmail）', 'ok', 2200);
      } else {
        toast('已标为已读', 'ok', 1800);
      }

      syncMobileDetailClass();
      renderAll({ forceChatFoot: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      toast(`${targetUnread ? '标为未读' : '标为已读'}失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.busyKeys.delete(itemKey);
      if (!destroyed) {
        renderQueue();
        renderDetail({ preserveChatFootInput: true });
      }
    }
  }

  function purgeDeletedRoomCaches(roomIds) {
    const cleanIds = Array.isArray(roomIds)
      ? [...new Set(roomIds.map((x) => String(x || '').trim()).filter(Boolean))]
      : [];
    for (const rid of cleanIds) {
      state.linkedRoomMessages.delete(rid);
      state.linkedRoomMeta.delete(rid);
      state.linkedRoomErrors.delete(rid);
      state.linkedRoomFetchedAt.delete(rid);
      state.linkedRoomLoading.delete(rid);
      state.optimisticRoomPrompt.delete(rid);
      state.optimisticRoomAttachments.delete(rid);
      state.optimisticRoomSteering.delete(rid);
      state.stoppingRoomIds.delete(rid);
      state.permissionBusyRooms.delete(rid);
    }
    return cleanIds;
  }

  function confirmIgnoreWithTaskCleanup(keys, action) {
    const cleanKeys = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
    const totalCount = cleanKeys.length;
    if (!totalCount) return Promise.resolve(false);

    const keySet = new Set(cleanKeys);
    const targetItems = state.items.filter((it) => keySet.has(it.key));
    const mailCount = targetItems.filter((it) => isMailItem(it)).length;
    const linkedTaskItems = targetItems.filter((it) =>
      Boolean(
        it.linkedSession?.roomId ||
          it.linkedTodoId ||
          (Array.isArray(it.investigations) && it.investigations.length > 0) ||
          it.status === 'in_progress'
      )
    );
    const busyTaskCount = linkedTaskItems.filter((it) =>
      Boolean(
        it.linkedSession?.isBusy ||
          (it.linkedSession?.roomId && hasLinkedRoomInFlight(it.linkedSession.roomId, it))
      )
    ).length;

    if (totalCount <= 1 && linkedTaskItems.length === 0) {
      return Promise.resolve(true);
    }

    const title = totalCount > 1 ? '确认批量忽略并清理后台任务' : '确认忽略并删除后台任务';
    const taskWarnText =
      linkedTaskItems.length > 0
        ? `后台关联的 <strong>${linkedTaskItems.length}</strong> 个追踪会话/任务与待办将一并终止并永久删除。`
        : '若所选条目包含后台追踪任务或待办，也将一并终止并删除。';

    return new Promise((resolve) => {
      let settled = false;
      let onEsc = null;
      const finish = (val, closeFn) => {
        if (settled) return;
        settled = true;
        if (onEsc) {
          window.removeEventListener('keydown', onEsc, true);
          onEsc = null;
        }
        if (typeof closeFn === 'function') closeFn();
        resolve(Boolean(val));
      };

      openModal({
        title,
        width: 460,
        contentHtml: `
          <div class="ibx-confirm-dialog">
            <p class="ibx-confirm-lead">即将忽略/删除这 <strong>${totalCount}</strong> 条收件。</p>
            <p class="ibx-confirm-desc">${taskWarnText}</p>
            ${
              busyTaskCount > 0
                ? `<div class="ibx-confirm-warn-pill">${ico('alert', 14)}<span>其中有 ${busyTaskCount} 个后台任务正在运行，确认后将立即中断并删除</span></div>`
                : ''
            }
            ${
              mailCount > 0 && action === 'ignore_delete'
                ? `<div class="ibx-confirm-info-pill">${ico('mail', 13)}<span>包含 ${mailCount} 封邮件，将同步忽略防重扫（并尝试移入 Gmail 回收站）</span></div>`
                : ''
            }
            <div class="ibx-confirm-actions">
              <button type="button" class="btn btn-tonal" id="ibxConfirmCancelBtn">取消</button>
              <button type="button" class="btn btn-danger" id="ibxConfirmOkBtn">确认忽略并删除</button>
            </div>
          </div>
        `,
        onMount(bodyEl, { close }) {
          bodyEl.querySelector('#ibxConfirmCancelBtn')?.addEventListener('click', () => finish(false, close));
          bodyEl.querySelector('#ibxConfirmOkBtn')?.addEventListener('click', () => finish(true, close));
          const backdrop = document.getElementById('activeModalBackdrop');
          const closeBtn = document.getElementById('activeModalClose');
          closeBtn?.addEventListener('click', () => finish(false));
          backdrop?.addEventListener('click', (e) => {
            if (e.target === backdrop) finish(false);
          });
          onEsc = (e) => {
            if (e.key === 'Escape') finish(false);
          };
          window.addEventListener('keydown', onEsc, true);
        },
      });
    });
  }

  async function runItemAction(keys, action, extra = {}) {
    const cleanKeys = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
    if (!cleanKeys.length || destroyed) return;

    const { skipConfirm = false, ...apiExtra } = extra && typeof extra === 'object' ? extra : {};
    if ((action === 'ignore_delete' || action === 'dismissed') && skipConfirm !== true) {
      const confirmed = await confirmIgnoreWithTaskCleanup(cleanKeys, action);
      if (!confirmed || destroyed) return;
    }

    const filteredBefore = getFilteredItems();
    const selIdxBefore = filteredBefore.findIndex((it) => it.key === state.selectedKey);

    for (const k of cleanKeys) state.busyKeys.add(k);
    renderQueue();
    renderDetail({ preserveChatFootInput: true });

    try {
      const res = await apiPost('/api/inbox/items/action', {
        keys: cleanKeys,
        action,
        ...apiExtra,
      });
      if (destroyed) return;

      const archivedRoomIds = Array.isArray(res?.archivedRoomIds)
        ? res.archivedRoomIds.filter(Boolean)
        : [];
      const deletedRoomIds = purgeDeletedRoomCaches(res?.deletedRoomIds);
      const keySet = new Set(cleanKeys);
      const nowStr = new Date().toISOString();
      const nextStatus =
        action === 'done'
          ? 'done'
          : action === 'dismissed'
            ? 'dismissed'
            : action === 'reopen'
              ? 'pending'
              : null;

      if (action === 'ignore_delete') {
        state.items = state.items.filter((it) => !keySet.has(it.key));
      } else if (action === 'read') {
        state.items = state.items.map((it) =>
          keySet.has(it.key) ? { ...it, unread: false, readAt: it.readAt || nowStr } : it
        );
      } else if (nextStatus) {
        state.items = state.items.map((it) => {
          if (!keySet.has(it.key)) return it;
          const nextLinked =
            it.linkedSession && action === 'done' && archivedRoomIds.includes(it.linkedSession.roomId)
              ? { ...it.linkedSession, archived: true, isBusy: false }
              : it.linkedSession && deletedRoomIds.includes(it.linkedSession.roomId)
                ? null
                : it.linkedSession;
          return {
            ...it,
            status: nextStatus,
            unread: action === 'done' || action === 'dismissed' ? false : it.unread,
            taskState:
              action === 'done'
                ? 'done'
                : action === 'reopen' && nextLinked?.roomId && !nextLinked.archived
                  ? 'in_progress'
                  : it.taskState,
            linkedSession: nextLinked,
          };
        });
      }
      for (const k of cleanKeys) {
        state.checkedKeys.delete(k);
        if (state.justReadSelectedKey === k) state.justReadSelectedKey = '';
      }
      if (state.batchMode && state.checkedKeys.size === 0) {
        state.batchMode = false;
      }

      persistSwrCache();

      if (state.selectedKey && keySet.has(state.selectedKey)) {
        const filteredAfter = getFilteredItems();
        const stillVisible = filteredAfter.some((it) => it.key === state.selectedKey);
        if (!stillVisible) {
          if (filteredAfter.length > 0 && selIdxBefore >= 0) {
            const nextIdx = Math.min(selIdxBefore, filteredAfter.length - 1);
            state.selectedKey = filteredAfter[nextIdx].key;
          } else {
            state.selectedKey = filteredAfter[0]?.key || '';
          }
          state.detailTab = 'detail';
        }
      } else {
        ensureSelectionInCurrentView();
      }

      if (action === 'done' && archivedRoomIds.length > 0) {
        toast('任务已完成，对应的小黑追踪会话已自动归档', 'ok');
      } else if (deletedRoomIds.length > 0 && (action === 'ignore_delete' || action === 'dismissed')) {
        const prefix =
          action === 'ignore_delete'
            ? `已忽略并删除 ${cleanKeys.length} 项`
            : cleanKeys.length > 1
              ? `已忽略 ${cleanKeys.length} 项`
              : '已忽略';
        toast(`${prefix}，同步删除 ${deletedRoomIds.length} 个后台追踪任务`, 'info');
      } else {
        const labelMap = {
          done: cleanKeys.length > 1 ? `已归档 ${cleanKeys.length} 项` : '已标记完成并归档',
          dismissed: cleanKeys.length > 1 ? `已忽略 ${cleanKeys.length} 项` : '已忽略',
          ignore_delete: cleanKeys.length > 1 ? `已忽略并删除 ${cleanKeys.length} 封邮件` : '已忽略并删除邮件',
          read: cleanKeys.length > 1 ? `已将 ${cleanKeys.length} 项标为已读` : '已标为已读',
          reopen: cleanKeys.length > 1 ? `已恢复 ${cleanKeys.length} 项至收件箱` : '已恢复至收件箱',
        };
        toast(
          labelMap[action] || '操作成功',
          action === 'dismissed' || action === 'ignore_delete' ? 'info' : 'ok'
        );
      }

      syncMobileDetailClass();
      syncLinkedRoomPolling();
      renderAll({ forceChatFoot: true });
      notifyGlobalInboxUpdated();
      loadFeed({ silent: true });
    } catch (err) {
      if (destroyed) return;
      const errMsg = err?.data?.error || err?.message || '请稍后重试';
      if (err?.status === 409) {
        toast(errMsg, 'warn', 4200);
        loadFeed({ silent: true });
      } else {
        toast(`操作失败：${errMsg}`, 'danger');
      }
    } finally {
      for (const k of cleanKeys) state.busyKeys.delete(k);
      if (!destroyed) {
        renderQueue();
        renderDetail({ preserveChatFootInput: true });
      }
    }
  }

  async function runMailDelete(itemKey) {
    if (!itemKey || state.busyKeys.has(itemKey) || destroyed) return;

    const confirmed = await confirmIgnoreWithTaskCleanup([itemKey], 'ignore_delete');
    if (!confirmed || destroyed) return;

    const filteredBefore = getFilteredItems();
    const selIdxBefore = filteredBefore.findIndex((it) => it.key === state.selectedKey);

    state.busyKeys.add(itemKey);
    renderQueue();
    renderDetail({ preserveChatFootInput: true });

    try {
      const res = await apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/action`, {
        action: 'ignore_delete',
      });
      if (destroyed) return;

      const archivedRoomIds = Array.isArray(res?.archivedRoomIds)
        ? res.archivedRoomIds.filter(Boolean)
        : [];
      const deletedRoomIds = purgeDeletedRoomCaches(res?.deletedRoomIds);

      state.items = state.items.filter((it) => it.key !== itemKey);
      state.checkedKeys.delete(itemKey);
      if (state.justReadSelectedKey === itemKey) state.justReadSelectedKey = '';
      persistSwrCache();

      if (state.selectedKey === itemKey) {
        const filteredAfter = getFilteredItems();
        if (filteredAfter.length > 0 && selIdxBefore >= 0) {
          const nextIdx = Math.min(selIdxBefore, filteredAfter.length - 1);
          state.selectedKey = filteredAfter[nextIdx].key;
        } else {
          state.selectedKey = filteredAfter[0]?.key || '';
        }
        state.detailTab = 'detail';
      }

      const gs = res?.gmailSync && typeof res.gmailSync === 'object' ? res.gmailSync : null;
      const gsSynced = gs ? Boolean(gs.synced || gs.ok || gs.status === 'synced') : false;
      const gsDetail = gs ? String(gs.message || gs.reason || '').trim() : '';
      const cleanupSuffix =
        deletedRoomIds.length > 0
          ? `，同步删除 ${deletedRoomIds.length} 个后台追踪任务`
          : archivedRoomIds.length > 0
            ? '，对应追踪会话已归档'
            : '';

      if (gs) {
        if (gsSynced) {
          toast(`已忽略并移入 Gmail 回收站${cleanupSuffix}`, 'info');
        } else {
          toast(
            (gsDetail ? `已从收件箱移除并防重扫（${gsDetail}）` : '已从收件箱移除并永久防重扫') + cleanupSuffix,
            'info'
          );
        }
      } else {
        toast((res?.message || '已忽略并删除，后续不再重扫') + cleanupSuffix, 'info');
      }

      syncMobileDetailClass();
      syncLinkedRoomPolling();
      renderAll({ forceChatFoot: true });
      notifyGlobalInboxUpdated();
      loadFeed({ silent: true });
    } catch (err) {
      if (destroyed) return;
      const errMsg = err?.data?.error || err?.message || '请稍后重试';
      toast(`忽略删除失败：${errMsg}`, 'danger');
    } finally {
      state.busyKeys.delete(itemKey);
      if (!destroyed) {
        renderQueue();
        renderDetail({ preserveChatFootInput: true });
      }
    }
  }

  async function askOnItem(itemKey, rawPrompt) {
    const prompt = String(rawPrompt || '').trim();
    if (!itemKey || !prompt || state.askingKeys.has(itemKey) || destroyed) return;

    state.askingKeys.add(itemKey);
    state.optimisticAskPrompt.set(itemKey, prompt);
    state.askDrafts.set(itemKey, '');
    if (state.selectedKey === itemKey) {
      state.detailTab = 'chat';
      state.suggestCollapsedOverrides.delete(`${itemKey}:chat`);
    }
    renderDetail({ forceChatFoot: true });
    scrollChatToBottom();

    try {
      const res = await apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/ask`, { prompt });
      if (destroyed) return;

      state.items = state.items.map((it) => {
        if (it.key !== itemKey) return it;
        let nextThread;
        if (Array.isArray(res?.thread)) {
          nextThread = res.thread;
        } else {
          const nowIso = new Date().toISOString();
          const replyContent =
            typeof res?.reply === 'string'
              ? res.reply
              : String(res?.reply?.content || '已收到回复');
          const modelUsed =
            typeof res?.reply === 'object' ? res?.reply?.modelUsed || '' : res?.modelUsed || '';
          nextThread = [
            ...(Array.isArray(it.thread) ? it.thread : []),
            { id: `u_${Date.now()}`, role: 'user', content: prompt, createdAt: nowIso },
            {
              id: `a_${Date.now() + 1}`,
              role: 'assistant',
              content: replyContent,
              modelUsed,
              createdAt: nowIso,
            },
          ];
        }
        return {
          ...it,
          thread: nextThread,
          threadCount: nextThread.length,
        };
      });

      persistSwrCache();
    } catch (err) {
      if (destroyed) return;
      state.askDrafts.set(itemKey, prompt);
      toast(`追问失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.askingKeys.delete(itemKey);
      state.optimisticAskPrompt.delete(itemKey);
      if (!destroyed) {
        renderQueue();
        renderDetail({ forceChatFoot: true });
        if (state.selectedKey === itemKey && state.detailTab === 'chat') {
          scrollChatToBottom();
        }
      }
    }
  }

  function readFileAsBase64Local(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result || '');
        const idx = raw.indexOf(',');
        resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
      };
      reader.onerror = () => reject(new Error(`读取文件失败：${file?.name || ''}`));
      reader.readAsDataURL(file);
    });
  }

  function openInboxLightbox(url, title = '图片预览') {
    if (!url) return;
    const dlUrl = `${url}${url.includes('?') ? '&' : '?'}download=1`;
    openModal({
      title,
      width: 780,
      contentHtml: `
        <div class="ibx-lightbox-wrap">
          <img class="ibx-lightbox-img" src="${esc(url)}" alt="${esc(title)}" />
          <div class="ibx-lightbox-foot">
            <a class="btn btn-primary btn-sm" href="${esc(dlUrl)}" download style="text-decoration:none;">⬇ 下载原图</a>
            <button type="button" class="btn btn-tonal btn-sm" id="ibxLightboxClose">关闭</button>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#ibxLightboxClose')?.addEventListener('click', () => close());
      },
    });
  }

  function getRoomPermissionMode(roomId, item = null) {
    const meta = roomId ? state.linkedRoomMeta.get(roomId) : null;
    if (meta?.permissionMode === 'sandbox' || meta?.permission_mode === 'sandbox') return 'sandbox';
    if (meta?.permissionMode === 'full_access' || meta?.permission_mode === 'full_access') return 'full_access';
    if (item?.linkedSession?.permissionMode === 'sandbox') return 'sandbox';
    return 'full_access';
  }

  async function toggleLinkedRoomPermissionMode(roomId) {
    const cleanRoomId = String(roomId || '').trim();
    if (!cleanRoomId || state.permissionBusyRooms.has(cleanRoomId) || destroyed) return;
    const curItem = getSelectedItem();
    const prevMode = getRoomPermissionMode(cleanRoomId, curItem);
    const nextMode = prevMode === 'sandbox' ? 'full_access' : 'sandbox';

    state.permissionBusyRooms.add(cleanRoomId);
    const prevMeta = state.linkedRoomMeta.get(cleanRoomId) || {};
    state.linkedRoomMeta.set(cleanRoomId, { ...prevMeta, permissionMode: nextMode });
    renderDetail({ preserveChatFootInput: true });

    try {
      const res = await apiPatch(`/api/agent-chat/rooms/${encodeURIComponent(cleanRoomId)}`, {
        permissionMode: nextMode,
      });
      if (destroyed) return;
      const finalMode =
        res?.room?.permissionMode === 'sandbox' || res?.room?.permission_mode === 'sandbox'
          ? 'sandbox'
          : res?.room?.permissionMode === 'full_access' || res?.room?.permission_mode === 'full_access'
            ? 'full_access'
            : nextMode;
      state.linkedRoomMeta.set(cleanRoomId, {
        ...(state.linkedRoomMeta.get(cleanRoomId) || {}),
        ...(res?.room || {}),
        permissionMode: finalMode,
      });
      toast(
        finalMode === 'sandbox' ? '已切换为沙箱只读模式' : '已切换为完全权限模式',
        'ok',
        2200
      );
    } catch (err) {
      if (destroyed) return;
      state.linkedRoomMeta.set(cleanRoomId, { ...prevMeta, permissionMode: prevMode });
      toast(`切换权限模式失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.permissionBusyRooms.delete(cleanRoomId);
      if (!destroyed) renderDetail({ preserveChatFootInput: true });
    }
  }

  async function stopLinkedRoom(roomId) {
    const cleanRoomId = String(roomId || '').trim();
    if (!cleanRoomId || state.stoppingRoomIds.has(cleanRoomId) || destroyed) return;
    state.stoppingRoomIds.add(cleanRoomId);
    renderDetail({ preserveChatFootInput: true });
    try {
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(cleanRoomId)}/stop`, {});
      if (destroyed) return;
      const cnt = Number(res?.cancelledCount || 0);
      toast(
        cnt > 0 ? `已中止当前追踪会话中 ${cnt} 个运行任务` : '当前会话没有正在运行的任务',
        cnt > 0 ? 'ok' : 'info',
        2400
      );
      await loadLinkedRoomMessages(cleanRoomId, { silent: true, force: true });
      loadFeed({ silent: true });
    } catch (err) {
      if (destroyed) return;
      toast(`停止失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.stoppingRoomIds.delete(cleanRoomId);
      if (!destroyed) {
        renderDetail({ preserveChatFootInput: true });
        syncLinkedRoomPolling();
      }
    }
  }

  async function uploadInboxComposerFiles(itemKey, fileList) {
    const cleanKey = String(itemKey || '').trim();
    const files = Array.from(fileList || []).filter(Boolean);
    if (!cleanKey || !files.length || destroyed) return;

    const curItem = state.items.find((it) => it.key === cleanKey);
    const activeRoomId = curItem && hasActiveLinkedSession(curItem) ? curItem.linkedSession.roomId : '';

    state.uploadingAttachmentKeys.add(cleanKey);
    renderDetail({ forceChatFoot: true });

    let okCount = 0;
    try {
      for (const file of files) {
        if (file.size > 12 * 1024 * 1024) {
          toast(`「${file.name || '文件'}」超过 12MB 限制，已跳过`, 'warn');
          continue;
        }
        try {
          const dataBase64 = await readFileAsBase64Local(file);
          const mimeType = file.type || 'application/octet-stream';
          const isImg = mimeType.startsWith('image/');
          const localPreviewUrl = isImg ? `data:${mimeType};base64,${dataBase64}` : '';
          const res = await apiPost('/api/agent-chat/artifacts/upload', {
            filename: file.name || `clipboard-${Date.now()}.png`,
            mimeType,
            dataBase64,
            roomId: activeRoomId,
          });
          if (destroyed) return;
          const art = res?.artifact;
          if (art && art.id) {
            const list = state.composerAttachments.get(cleanKey) || [];
            if (!list.some((x) => x.id === art.id)) {
              const nextList = [
                ...list,
                {
                  id: art.id,
                  title: art.title || art.filename || file.name || '附件',
                  filename: art.filename || file.name || '附件',
                  mimeType: art.mimeType || mimeType,
                  category: art.category || (isImg ? 'image' : 'file'),
                  previewUrl:
                    localPreviewUrl ||
                    art.previewUrl ||
                    `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`,
                  sizeBytes: art.sizeBytes || file.size || 0,
                },
              ];
              state.composerAttachments.set(cleanKey, nextList);
            }
            okCount += 1;
          }
        } catch (err) {
          toast(err?.data?.error || err?.message || `上传 ${file.name || '文件'} 失败`, 'danger');
        }
      }
      if (okCount > 0) {
        toast(`已添加 ${okCount} 个附件`, 'ok', 2000);
      }
    } finally {
      state.uploadingAttachmentKeys.delete(cleanKey);
      if (!destroyed) {
        renderDetail({ forceChatFoot: true });
      }
    }
  }

  async function ensureActiveLinkedRoomForItem(itemKey) {
    const curItem = state.items.find((it) => it.key === itemKey);
    if (curItem && hasActiveLinkedSession(curItem)) {
      return curItem.linkedSession.roomId;
    }
    const forkRes = await apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/fork`, {});
    if (destroyed) return '';
    const roomId = String(forkRes?.roomId || forkRes?.linkedSession?.roomId || forkRes?.room?.id || '').trim();
    if (!roomId) {
      throw new Error(forkRes?.message || '未能创建追踪会话');
    }
    if (forkRes?.room && typeof forkRes.room === 'object') {
      state.linkedRoomMeta.set(roomId, {
        ...forkRes.room,
        permissionMode:
          forkRes.room.permissionMode === 'sandbox' || forkRes.room.permission_mode === 'sandbox'
            ? 'sandbox'
            : 'full_access',
      });
    }
    const nextLinked = forkRes?.linkedSession
      ? {
          roomId: String(forkRes.linkedSession.roomId || roomId),
          exists: true,
          archived: Boolean(forkRes.linkedSession.archived),
          isBusy: Boolean(forkRes.linkedSession.isBusy),
          canComplete:
            forkRes.linkedSession.canComplete !== undefined
              ? Boolean(forkRes.linkedSession.canComplete)
              : !forkRes.linkedSession.isBusy,
          blockReason: String(forkRes.linkedSession.blockReason || '').trim(),
          permissionMode: getRoomPermissionMode(roomId),
        }
      : {
          roomId,
          exists: true,
          archived: false,
          isBusy: false,
          canComplete: true,
          blockReason: '',
          permissionMode: getRoomPermissionMode(roomId),
        };
    state.items = state.items.map((it) =>
      it.key === itemKey
        ? {
            ...it,
            status: 'in_progress',
            unread: false,
            taskState: 'in_progress',
            linkedSession: nextLinked,
            canComplete: nextLinked.canComplete,
            completeBlockReason: nextLinked.blockReason,
          }
        : it
    );
    persistSwrCache();
    notifyGlobalInboxUpdated();
    return roomId;
  }

  async function sendInboxChatMessage(itemKey, rawPrompt, { attachmentsOverride = null } = {}) {
    const cleanKey = String(itemKey || '').trim();
    const prompt = String(rawPrompt || '').trim();
    const prevAttachments = Array.isArray(attachmentsOverride)
      ? [...attachmentsOverride]
      : [...(state.composerAttachments.get(cleanKey) || [])];
    const attachmentIds = prevAttachments.map((a) => String(a?.id || '').trim()).filter(Boolean);
    if (!cleanKey || (!prompt && !attachmentIds.length) || state.sendingLinkedRoomKeys.has(cleanKey) || destroyed) {
      return;
    }

    const curItem = state.items.find((it) => it.key === cleanKey);
    const existingRoomId = curItem && hasActiveLinkedSession(curItem) ? curItem.linkedSession.roomId : '';

    // Handle built-in slash directives cleanly when no attachments
    if (!attachmentIds.length && prompt.startsWith('/')) {
      const slashMatch = prompt.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
      if (slashMatch) {
        const cmd = slashMatch[1].toLowerCase();
        const cmdArg = String(slashMatch[2] || '').trim();
        if (cmd === 'stop') {
          state.askDrafts.set(cleanKey, '');
          state.composerPopover = '';
          renderDetail({ forceChatFoot: true });
          if (existingRoomId) await stopLinkedRoom(existingRoomId);
          else toast('当前条目尚无运行中的追踪会话', 'info');
          return;
        }
        if (cmd === 'clear') {
          state.askDrafts.set(cleanKey, '');
          state.composerPopover = '';
          renderDetail({ forceChatFoot: true });
          if (!existingRoomId) {
            toast('当前条目尚未产生可清空的追踪会话上下文', 'info');
            return;
          }
          try {
            const body = cmdArg ? { title: cmdArg, reason: cmdArg } : {};
            await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(existingRoomId)}/clear`, body);
            if (destroyed) return;
            toast('已清空当前追踪会话上下文', 'ok', 2400);
            await loadLinkedRoomMessages(existingRoomId, { silent: true, force: true, scrollToBottom: true });
          } catch (err) {
            if (!destroyed) toast(`清空上下文失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
          }
          return;
        }
        if (cmd === 'subagent') {
          if (!cmdArg) {
            toast('请在 /subagent 后输入具体任务内容，例如：/subagent 排查该报错日志', 'warn');
            return;
          }
          state.sendingLinkedRoomKeys.add(cleanKey);
          state.askDrafts.set(cleanKey, '');
          state.composerPopover = '';
          if (state.selectedKey === cleanKey) {
            state.detailTab = 'chat';
            state.suggestCollapsedOverrides.delete(`${cleanKey}:chat`);
          }
          renderDetail({ forceChatFoot: true, stickToBottom: true });
          try {
            const targetRoomId = existingRoomId || (await ensureActiveLinkedRoomForItem(cleanKey));
            if (!targetRoomId || destroyed) return;
            const subRes = await apiPost(
              `/api/agent-chat/rooms/${encodeURIComponent(targetRoomId)}/subagents`,
              { prompt: cmdArg, autoReuse: true }
            );
            if (destroyed) return;
            toast(
              subRes?.subagent?.name
                ? `已派发子代理「${subRes.subagent.name}」执行任务`
                : '已派发子代理执行任务',
              'ok',
              3000
            );
            await loadLinkedRoomMessages(targetRoomId, { silent: true, force: true, scrollToBottom: true });
            syncLinkedRoomPolling();
          } catch (err) {
            if (!destroyed) {
              state.askDrafts.set(cleanKey, prompt);
              toast(`派发子代理失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
            }
          } finally {
            state.sendingLinkedRoomKeys.delete(cleanKey);
            if (!destroyed) {
              renderQueue();
              renderDetail({ forceChatFoot: true });
            }
          }
          return;
        }
      }
    }

    const displayPrompt = prompt || (prevAttachments.length ? '[附件]' : '');
    const isMidFlight = Boolean(existingRoomId && hasLinkedRoomInFlight(existingRoomId, curItem));

    state.sendingLinkedRoomKeys.add(cleanKey);
    state.askDrafts.set(cleanKey, '');
    state.composerAttachments.delete(cleanKey);
    state.composerPopover = '';
    if (state.selectedKey === cleanKey) {
      state.detailTab = 'chat';
      state.suggestCollapsedOverrides.delete(`${cleanKey}:chat`);
    }

    // 0ms instant optimistic user bubble (even before /fork finishes!)
    if (existingRoomId) {
      state.optimisticRoomPrompt.set(existingRoomId, displayPrompt);
      state.optimisticRoomAttachments.set(existingRoomId, prevAttachments);
      state.optimisticRoomSteering.set(existingRoomId, isMidFlight);
    } else {
      state.askingKeys.add(cleanKey);
      state.optimisticAskPrompt.set(cleanKey, displayPrompt);
    }
    renderDetail({ forceChatFoot: true, stickToBottom: true });
    scrollChatToBottom();

    let resolvedRoomId = existingRoomId;
    try {
      if (!resolvedRoomId) {
        resolvedRoomId = await ensureActiveLinkedRoomForItem(cleanKey);
        if (destroyed || !resolvedRoomId) return;
        state.askingKeys.delete(cleanKey);
        state.optimisticAskPrompt.delete(cleanKey);
        state.optimisticRoomPrompt.set(resolvedRoomId, displayPrompt);
        state.optimisticRoomAttachments.set(resolvedRoomId, prevAttachments);
        state.optimisticRoomSteering.set(resolvedRoomId, false);
        renderQueue();
        renderDetail({ preserveChatFootInput: true, stickToBottom: true });
      }

      const payload = {
        content: prompt,
        ...(attachmentIds.length ? { attachmentIds } : {}),
        inFlightPolicy: 'auto',
      };

      try {
        await apiPost(
          `/api/agent-chat/rooms/${encodeURIComponent(resolvedRoomId)}/messages`,
          payload
        );
      } catch (postErr) {
        if (postErr?.status === 404 && !destroyed) {
          clearStaleLinkedSessionForRoom(resolvedRoomId, cleanKey);
          resolvedRoomId = await ensureActiveLinkedRoomForItem(cleanKey);
          if (destroyed || !resolvedRoomId) return;
          state.optimisticRoomPrompt.set(resolvedRoomId, displayPrompt);
          state.optimisticRoomAttachments.set(resolvedRoomId, prevAttachments);
          state.optimisticRoomSteering.set(resolvedRoomId, false);
          await apiPost(
            `/api/agent-chat/rooms/${encodeURIComponent(resolvedRoomId)}/messages`,
            payload
          );
        } else {
          throw postErr;
        }
      }
      if (destroyed) return;

      state.items = state.items.map((it) => {
        if (it.key !== cleanKey || !it.linkedSession) return it;
        return {
          ...it,
          status: 'in_progress',
          unread: false,
          taskState: 'in_progress',
          linkedSession: {
            ...it.linkedSession,
            roomId: resolvedRoomId,
            exists: true,
            archived: false,
            isBusy: true,
            canComplete: false,
            blockReason:
              it.linkedSession.blockReason ||
              '关联的总助理追踪会话仍有任务在执行或待审批，结束后才可标记完成',
          },
          canComplete: false,
          completeBlockReason:
            it.completeBlockReason ||
            '关联的总助理追踪会话仍有任务在执行或待审批，结束后才可标记完成',
        };
      });
      persistSwrCache();
      state.optimisticRoomPrompt.delete(resolvedRoomId);
      state.optimisticRoomAttachments.delete(resolvedRoomId);
      state.optimisticRoomSteering.delete(resolvedRoomId);
      if (isMidFlight) {
        toast('已作为实时引导注入当前回答', 'ok', 2000);
      }
      await loadLinkedRoomMessages(resolvedRoomId, { silent: true, force: true, scrollToBottom: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      state.askingKeys.delete(cleanKey);
      state.optimisticAskPrompt.delete(cleanKey);
      if (resolvedRoomId) {
        state.optimisticRoomPrompt.delete(resolvedRoomId);
        state.optimisticRoomAttachments.delete(resolvedRoomId);
        state.optimisticRoomSteering.delete(resolvedRoomId);
      }
      state.askDrafts.set(cleanKey, prompt);
      if (prevAttachments.length) state.composerAttachments.set(cleanKey, prevAttachments);
      toast(`发送失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.sendingLinkedRoomKeys.delete(cleanKey);
      state.askingKeys.delete(cleanKey);
      if (!destroyed) {
        renderQueue();
        renderDetail({ forceChatFoot: true });
        syncLinkedRoomPolling();
        if (state.selectedKey === cleanKey && state.detailTab === 'chat') {
          scrollChatToBottom();
        }
      }
    }
  }

  async function sendToLinkedRoom(itemKey, roomId, rawPrompt) {
    return sendInboxChatMessage(itemKey, rawPrompt);
  }

  async function retryLinkedRoomMessage(roomId, msgId) {
    const cleanRoomId = String(roomId || '').trim();
    const cleanMsgId = String(msgId || '').trim();
    if (!cleanRoomId || !cleanMsgId || state.retryingRoomMsgIds.has(cleanMsgId) || destroyed) return;

    state.retryingRoomMsgIds.add(cleanMsgId);
    renderDetail({ preserveChatFootInput: true });

    try {
      await apiPost(
        `/api/agent-chat/rooms/${encodeURIComponent(cleanRoomId)}/messages/${encodeURIComponent(cleanMsgId)}/retry`,
        {}
      );
      if (destroyed) return;
      toast('已重新发起执行，实时进度同步中', 'ok', 2400);
      await loadLinkedRoomMessages(cleanRoomId, { silent: true, force: true, scrollToBottom: true });
      syncLinkedRoomPolling();
    } catch (err) {
      if (destroyed) return;
      toast(`重试失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.retryingRoomMsgIds.delete(cleanMsgId);
      if (!destroyed) {
        renderDetail({ preserveChatFootInput: true });
      }
    }
  }

  async function runSuggestedAction(itemKey, action) {
    if (!itemKey || !action || destroyed) return;
    if (action.mode === 'ask') {
      await sendInboxChatMessage(itemKey, action.prompt);
      return;
    }

    if (state.forkingKeys.has(itemKey) || state.executingActionMap.has(itemKey)) return;
    state.forkingKeys.add(itemKey);
    state.executingActionMap.set(itemKey, action.id);
    if (state.viewTab === 'unread' && state.selectedKey === itemKey) {
      state.justReadSelectedKey = itemKey;
    }
    if (state.selectedKey === itemKey) {
      state.detailTab = 'chat';
      state.suggestCollapsedOverrides.delete(`${itemKey}:chat`);
    }
    renderQueue();
    renderDetail({ preserveChatFootInput: true });

    let resolvedRoomId = '';
    try {
      // 1. Create or reuse linked tracking session & task (without injecting duplicate static user bubble)
      const forkRes = await apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/fork`, {});
      if (destroyed) return;
      const roomId = forkRes?.roomId || forkRes?.linkedSession?.roomId || forkRes?.room?.id;
      if (!roomId) {
        toast(forkRes?.message || '已转为处理中任务，但未获取到会话 ID', 'warn');
        loadFeed({ silent: true });
        return;
      }
      resolvedRoomId = roomId;

      const baseLinked = forkRes?.linkedSession
        ? {
            roomId: String(forkRes.linkedSession.roomId || roomId),
            archived: Boolean(forkRes.linkedSession.archived),
            isBusy: Boolean(forkRes.linkedSession.isBusy),
            canComplete:
              forkRes.linkedSession.canComplete !== undefined
                ? Boolean(forkRes.linkedSession.canComplete)
                : !forkRes.linkedSession.isBusy,
            blockReason: String(forkRes.linkedSession.blockReason || '').trim(),
          }
        : { roomId, archived: false, isBusy: false, canComplete: true, blockReason: '' };

      // Show optimistic in-place progress immediately while dispatching prompt to linked room
      state.optimisticRoomPrompt.set(roomId, action.prompt);
      state.items = state.items.map((it) =>
        it.key === itemKey
          ? {
              ...it,
              status: 'in_progress',
              unread: false,
              taskState: 'in_progress',
              linkedSession: { ...baseLinked, roomId, archived: false },
            }
          : it
      );
      if (state.selectedKey === itemKey) {
        state.detailTab = 'chat';
        state.suggestCollapsedOverrides.delete(`${itemKey}:chat`);
      }
      renderQueue();
      renderDetail({ forceChatFoot: true, stickToBottom: true });
      scrollChatToBottom();

      // 2. Immediately send the real prompt into the room so 小黑 begins executing right away (in-place!)
      let sentOk = false;
      let sendErrMsg = '';
      try {
        await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`, {
          content: action.prompt,
          inFlightPolicy: 'auto',
        });
        sentOk = true;
      } catch (msgErr) {
        sendErrMsg = msgErr?.data?.error || msgErr?.message || '请在下方重试发送';
      }
      if (destroyed) return;

      const effectiveLinked = sentOk
        ? {
            ...baseLinked,
            roomId,
            archived: false,
            isBusy: true,
            canComplete: false,
            blockReason:
              baseLinked.blockReason ||
              '关联的总助理追踪会话仍有任务在执行或待审批，结束后才可标记完成',
          }
        : {
            ...baseLinked,
            roomId,
            archived: false,
          };

      state.items = state.items.map((it) =>
        it.key === itemKey
          ? {
              ...it,
              status: 'in_progress',
              unread: false,
              taskState: 'in_progress',
              linkedSession: effectiveLinked,
              canComplete: effectiveLinked.canComplete,
              completeBlockReason: effectiveLinked.blockReason,
            }
          : it
      );
      persistSwrCache();
      notifyGlobalInboxUpdated();

      state.optimisticRoomPrompt.delete(roomId);
      if (state.selectedKey === itemKey) {
        state.detailTab = 'chat';
        state.suggestCollapsedOverrides.delete(`${itemKey}:chat`);
      }

      if (sentOk) {
        toast(`已在当前页启动「${action.title}」，实时进度同步中（点右上角可全屏查看）`, 'ok', 3400);
      } else {
        toast(`已在当前页开启追踪会话，但自动发送指令失败（${sendErrMsg}），可在下方继续发送`, 'warn', 4200);
      }

      await loadLinkedRoomMessages(roomId, { silent: true, force: true, scrollToBottom: true });
      syncLinkedRoomPolling();
    } catch (err) {
      if (destroyed) return;
      if (resolvedRoomId) state.optimisticRoomPrompt.delete(resolvedRoomId);
      toast(`启动任务失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.forkingKeys.delete(itemKey);
      state.executingActionMap.delete(itemKey);
      if (!destroyed) {
        renderQueue();
        renderDetail({ forceChatFoot: true });
        syncLinkedRoomPolling();
      }
    }
  }

  async function investigateItem(itemKey) {
    if (!itemKey || state.investigatingKeys.has(itemKey) || destroyed) return;
    state.investigatingKeys.add(itemKey);
    renderQueue();
    renderDetail({ preserveChatFootInput: true });
    try {
      await apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/investigate`, {});
      if (destroyed) return;
      toast('已派发子代理深度排查，完成后会自动回写结论', 'ok');
      await loadFeed({ silent: true });
    } catch (err) {
      if (destroyed) return;
      toast(`派发排查失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.investigatingKeys.delete(itemKey);
      if (!destroyed) {
        renderQueue();
        renderDetail({ preserveChatFootInput: true });
      }
    }
  }

  async function forkItemToSession(itemKey) {
    if (!itemKey || state.forkingKeys.has(itemKey) || destroyed) return;
    const existing = state.items.find((it) => it.key === itemKey);
    if (hasActiveLinkedSession(existing)) {
      const existingRoomId = existing.linkedSession.roomId;
      if (state.selectedKey !== itemKey) {
        state.selectedKey = itemKey;
      }
      state.detailTab = 'chat';
      state.suggestCollapsedOverrides.delete(`${itemKey}:chat`);
      renderQueue();
      renderDetail({ forceChatFoot: true, stickToBottom: true });
      toast('已在当前页开启追踪会话，可直接对话（点右上角可全屏查看）', 'ok', 3200);
      loadLinkedRoomMessages(existingRoomId, { silent: false, force: true, scrollToBottom: true });
      return;
    }

    state.forkingKeys.add(itemKey);
    renderQueue();
    renderDetail({ preserveChatFootInput: true });
    try {
      const res = await apiPost(`/api/inbox/items/${encodeURIComponent(itemKey)}/fork`, {});
      if (destroyed) return;
      const roomId = res?.roomId || res?.linkedSession?.roomId || res?.room?.id;
      if (roomId) {
        const nextLinked = res?.linkedSession
          ? {
              roomId: String(res.linkedSession.roomId || roomId),
              exists: true,
              archived: Boolean(res.linkedSession.archived),
              isBusy: Boolean(res.linkedSession.isBusy),
              canComplete:
                res.linkedSession.canComplete !== undefined
                  ? Boolean(res.linkedSession.canComplete)
                  : !res.linkedSession.isBusy,
              blockReason: String(res.linkedSession.blockReason || '').trim(),
            }
          : { roomId, exists: true, archived: false, isBusy: false, canComplete: true, blockReason: '' };
        state.items = state.items.map((it) =>
          it.key === itemKey
            ? {
                ...it,
                status: 'in_progress',
                unread: false,
                taskState: 'in_progress',
                linkedSession: nextLinked,
                canComplete: nextLinked.canComplete,
                completeBlockReason: nextLinked.blockReason,
              }
            : it
        );
        if (state.selectedKey !== itemKey) {
          state.selectedKey = itemKey;
        }
        state.detailTab = 'chat';
        state.suggestCollapsedOverrides.delete(`${itemKey}:chat`);
        persistSwrCache();
        notifyGlobalInboxUpdated();
        renderQueue();
        renderDetail({ forceChatFoot: true, stickToBottom: true });
        toast('已在当前页开启追踪会话，可直接对话（点右上角可全屏查看）', 'ok', 3200);
        await loadLinkedRoomMessages(roomId, { silent: false, force: true, scrollToBottom: true });
        syncLinkedRoomPolling();
      } else {
        toast(res?.message || '已转为处理中任务并创建独立会话', 'ok');
        loadFeed({ silent: true });
      }
    } catch (err) {
      if (destroyed) return;
      toast(`开启追踪会话失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.forkingKeys.delete(itemKey);
      if (!destroyed) {
        renderQueue();
        renderDetail({ forceChatFoot: true });
      }
    }
  }

  async function decideProposalItem(proposalId, decision, { retry = false } = {}) {
    if (!proposalId || state.busyProposals.has(proposalId) || destroyed) return;

    let editedPayload = undefined;
    if (decision === 'approve' && state.editingProposalId === proposalId && state.proposalEditDraft) {
      editedPayload = { ...state.proposalEditDraft };
    }

    state.busyProposals.add(proposalId);
    renderDetail({ preserveChatFootInput: true });

    try {
      const body = {
        action: decision,
        decision,
        ...(editedPayload ? { editedPayload } : {}),
        ...(retry ? { retry: true } : {}),
      };
      const res = await apiPost(`/api/assistant/proposals/${encodeURIComponent(proposalId)}/decide`, body);
      if (destroyed) return;

      const updatedProp = res?.proposal || null;
      state.items = state.items.map((it) => {
        if (it.proposal?.id !== proposalId) return it;
        const nextStatus = updatedProp?.status || (decision === 'approve' ? 'executed' : 'dismissed');
        return {
          ...it,
          status:
            nextStatus === 'executed' || nextStatus === 'dismissed'
              ? decision === 'approve'
                ? 'done'
                : 'dismissed'
              : it.status,
          unread: nextStatus === 'executed' || nextStatus === 'dismissed' ? false : it.unread,
          proposal: {
            ...it.proposal,
            ...(updatedProp || {}),
            status: nextStatus,
          },
        };
      });
      state.editingProposalId = null;
      state.proposalEditDraft = null;
      persistSwrCache();

      toast(
        decision === 'approve'
          ? updatedProp?.status === 'failed'
            ? `提案执行失败：${updatedProp.errorText || '请检查配置'}`
            : '提案已批准并执行'
          : '已忽略该提案',
        decision === 'approve' && updatedProp?.status !== 'failed'
          ? 'ok'
          : decision === 'dismiss'
            ? 'info'
            : 'danger'
      );
      notifyGlobalInboxUpdated();
      await loadFeed({ silent: true });
    } catch (err) {
      if (destroyed) return;
      toast(`提案操作失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.busyProposals.delete(proposalId);
      if (!destroyed) renderDetail({ preserveChatFootInput: true });
    }
  }

  async function runManualScan() {
    if (state.scanning || destroyed) return;
    state.scanning = true;
    renderHeader();
    renderQueue();
    if (!state.selectedKey) renderDetail();
    try {
      const res = await apiPost('/api/assistant/proactive/scan', {});
      if (destroyed) return;
      const scanned = res?.scanned ?? res?.count ?? 0;
      const newItems = res?.notifiedCount ?? res?.digestCount ?? res?.queued ?? 0;
      const proposalCount = res?.proposalCount ?? res?.proposals ?? 0;
      toast(
        res?.message || `巡检完成：扫描 ${scanned} 项，新增 ${newItems} 项，新建议 ${proposalCount} 项`,
        'ok'
      );
      await loadFeed({ silent: true, resetSessionRead: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      toast(`巡检失败：${err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.scanning = false;
      if (!destroyed) {
        renderHeader();
        renderQueue();
        if (!state.selectedKey) renderDetail();
      }
    }
  }

  /* ---- Slide-Over Drawer: Data Sources, Concerns & DND ---- */

  const CONCERN_CRITERIA_MAX_LEN = 2500;
  const CONCERN_CRITERIA_PLACEHOLDER =
    '支持 Markdown（### 标题、- 列表、**加粗**、`代码`），键入 / 插入标题、列表或代码块，说明要盯紧什么、忽略什么、遇到异常怎么提醒你…';

  let drawerConcernEditors = { add: null, edit: null };

  function destroyDrawerConcernEditor(mode) {
    const key = mode === 'edit' ? 'edit' : 'add';
    const handle = drawerConcernEditors[key];
    drawerConcernEditors[key] = null;
    if (handle) {
      try {
        handle.destroy?.();
      } catch {
        // ignore editor teardown error
      }
    }
  }

  function destroyDrawerConcernEditors() {
    destroyDrawerConcernEditor('add');
    destroyDrawerConcernEditor('edit');
  }

  function updateDrawerConcernCharCount(mode, rawText) {
    if (!drawerHostEl) return;
    const key = mode === 'edit' ? 'edit' : 'add';
    const len = String(rawText ?? '').length;
    const cntEl = drawerHostEl.querySelector(`[data-ibx-concern-char="${key}"]`);
    if (cntEl) {
      cntEl.textContent = `${len} / ${CONCERN_CRITERIA_MAX_LEN} 字`;
      cntEl.classList.toggle('is-over', len > CONCERN_CRITERIA_MAX_LEN);
    }
  }

  function mountDrawerConcernEditor(mode) {
    if (destroyed || !drawerHostEl || !state.drawerOpen || state.drawerLoading) return;
    const isEdit = mode === 'edit';
    const key = isEdit ? 'edit' : 'add';
    const isSource = isEdit ? Boolean(state.drawerEditSourceMode) : Boolean(state.drawerAddSourceMode);
    destroyDrawerConcernEditor(key);
    if (isSource) return;

    const host = drawerHostEl.querySelector(`[data-ibx-concern-rich-host="${key}"]`);
    if (!host) return;
    const draft = isEdit ? state.drawerEditDraft : state.drawerAddDraft;
    if (!draft) return;

    const initialMd = String(draft.criteria || '');
    try {
      drawerConcernEditors[key] = createKuroRichEditor(host, {
        initialMarkdown: initialMd,
        placeholder: CONCERN_CRITERIA_PLACEHOLDER,
        allowMedia: false,
        allowHashtag: false,
        onChange: (md) => {
          const nextMd = String(md ?? '');
          const curDraft = isEdit ? state.drawerEditDraft : state.drawerAddDraft;
          if (curDraft) curDraft.criteria = nextMd;
          const ta = drawerHostEl?.querySelector(isEdit ? '[data-ibx-ce="criteria"]' : '[data-ibx-ca="criteria"]');
          if (ta && ta.value !== nextMd) ta.value = nextMd;
          updateDrawerConcernCharCount(key, nextMd);
        },
      });
      updateDrawerConcernCharCount(key, initialMd);
    } catch (err) {
      console.error('[inbox] createKuroRichEditor mount failed:', err);
      if (isEdit) state.drawerEditSourceMode = true;
      else state.drawerAddSourceMode = true;
      host.style.display = 'none';
      const ta = drawerHostEl.querySelector(isEdit ? '[data-ibx-ce="criteria"]' : '[data-ibx-ca="criteria"]');
      if (ta) {
        ta.style.display = '';
        ta.value = initialMd;
      }
      drawerHostEl
        .querySelectorAll(`[data-ibx-drawer-act="set-concern-md-mode"][data-mode="${key}"]`)
        .forEach((el) => {
          const active = el.getAttribute('data-md-mode') === 'source';
          el.classList.toggle('is-active', active);
          el.setAttribute('aria-selected', active ? 'true' : 'false');
        });
    }
  }

  function mountDrawerConcernEditors() {
    if (destroyed || !state.drawerOpen || state.drawerLoading) return;
    if (state.drawerAddOpen) mountDrawerConcernEditor('add');
    if (state.drawerEditingConcernId && state.drawerEditDraft) mountDrawerConcernEditor('edit');
  }

  function setDrawerConcernMdMode(mode, mdMode) {
    const isEdit = mode === 'edit';
    const key = isEdit ? 'edit' : 'add';
    const nextSource = mdMode === 'source';
    const curSource = isEdit ? Boolean(state.drawerEditSourceMode) : Boolean(state.drawerAddSourceMode);
    const draft = isEdit ? state.drawerEditDraft : state.drawerAddDraft;
    if (!drawerHostEl || !draft || nextSource === curSource) return;

    const host = drawerHostEl.querySelector(`[data-ibx-concern-rich-host="${key}"]`);
    const ta = drawerHostEl.querySelector(isEdit ? '[data-ibx-ce="criteria"]' : '[data-ibx-ca="criteria"]');

    let currentMd = String(draft.criteria || '');
    if (!curSource && drawerConcernEditors[key]) {
      currentMd = String(drawerConcernEditors[key].getMarkdown() ?? '');
    } else if (ta) {
      currentMd = String(ta.value ?? '');
    }
    draft.criteria = currentMd;

    if (isEdit) state.drawerEditSourceMode = nextSource;
    else state.drawerAddSourceMode = nextSource;

    if (nextSource) {
      destroyDrawerConcernEditor(key);
      if (host) host.style.display = 'none';
      if (ta) {
        ta.value = currentMd;
        ta.style.display = '';
      }
    } else {
      if (ta) {
        ta.value = currentMd;
        ta.style.display = 'none';
      }
      if (host) host.style.display = '';
      mountDrawerConcernEditor(key);
    }

    const effectiveSource = isEdit ? Boolean(state.drawerEditSourceMode) : Boolean(state.drawerAddSourceMode);
    drawerHostEl
      .querySelectorAll(`[data-ibx-drawer-act="set-concern-md-mode"][data-mode="${key}"]`)
      .forEach((el) => {
        const active = el.getAttribute('data-md-mode') === (effectiveSource ? 'source' : 'rich');
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-selected', active ? 'true' : 'false');
      });

    updateDrawerConcernCharCount(key, currentMd);

    if (effectiveSource) {
      ta?.focus();
    } else {
      drawerConcernEditors[key]?.focus?.('end');
    }
  }

  async function openDrawer() {
    state.drawerOpen = true;
    state.drawerLoading = true;
    state.drawerAddError = '';
    state.drawerConfirmDelId = null;
    state.drawerEditingConcernId = null;
    state.drawerEditDraft = null;
    state.drawerEditError = '';
    state.drawerEditSourceMode = false;
    renderDrawer({ preserveScroll: false });

    try {
      const [cfgRes, conRes] = await Promise.allSettled([
        apiGet('/api/assistant/proactive/config'),
        apiGet('/api/assistant/concerns'),
      ]);
      if (destroyed) return;

      if (cfgRes.status === 'fulfilled' && cfgRes.value) {
        state.drawerConfig = normalizeProactiveConfig(cfgRes.value.config || cfgRes.value);
      } else {
        state.drawerConfig = normalizeProactiveConfig(state.overview?.proactiveConfig || {});
      }
      state.drawerFocusNoteExpanded = Boolean(String(state.drawerConfig.focusNote || '').trim());

      if (conRes.status === 'fulfilled' && conRes.value) {
        const list = Array.isArray(conRes.value.concerns) ? conRes.value.concerns : [];
        state.drawerConcerns = list.map(normalizeConcern);
      }
    } finally {
      state.drawerLoading = false;
      if (!destroyed && state.drawerOpen) renderDrawer({ preserveScroll: false });
    }
  }

  function closeDrawer() {
    if (!state.drawerOpen) return;
    destroyDrawerConcernEditors();
    state.drawerOpen = false;
    state.drawerAddOpen = false;
    state.drawerAddError = '';
    state.drawerAddSourceMode = false;
    state.drawerConfirmDelId = null;
    state.drawerEditingConcernId = null;
    state.drawerEditDraft = null;
    state.drawerEditError = '';
    state.drawerEditSourceMode = false;
    renderDrawer({ preserveScroll: false });
  }

  function syncDrawerConfigFromDom() {
    if (!drawerHostEl) return;
    const cfg = state.drawerConfig;
    if (!cfg.sources || typeof cfg.sources !== 'object') {
      cfg.sources = { chat: true, gmail: true, infra: true, ledger: true, notes: true };
    }
    const enabledEl = drawerHostEl.querySelector('[data-ibx-cfg="enabled"]');
    const dndEnabledEl = drawerHostEl.querySelector('[data-ibx-cfg="dndEnabled"]');
    const startEl = drawerHostEl.querySelector('[data-ibx-cfg="dndStartHour"]');
    const endEl = drawerHostEl.querySelector('[data-ibx-cfg="dndEndHour"]');
    const noteEl = drawerHostEl.querySelector('[data-ibx-cfg="focusNote"]');
    const srcGmailEl = drawerHostEl.querySelector('[data-ibx-cfg="src.gmail"]');
    const srcInfraEl = drawerHostEl.querySelector('[data-ibx-cfg="src.infra"]');
    const srcLedgerEl = drawerHostEl.querySelector('[data-ibx-cfg="src.ledger"]');
    const srcNotesEl = drawerHostEl.querySelector('[data-ibx-cfg="src.notes"]');
    const pollEl = drawerHostEl.querySelector('[data-ibx-cfg="gmailPollMinutes"]');
    const ledgerAmtEl = drawerHostEl.querySelector('[data-ibx-cfg="ledgerAlertAmount"]');
    const maxHourEl = drawerHostEl.querySelector('[data-ibx-cfg="maxProactivePerHour"]');

    if (enabledEl) cfg.enabled = Boolean(enabledEl.checked);
    if (dndEnabledEl) cfg.dndEnabled = Boolean(dndEnabledEl.checked);
    if (startEl) {
      cfg.dndStartHour = timeStrToHour(startEl.value, cfg.dndStartHour);
      cfg.dndStart = hourToTimeStr(cfg.dndStartHour);
    }
    if (endEl) {
      cfg.dndEndHour = timeStrToHour(endEl.value, cfg.dndEndHour);
      cfg.dndEnd = hourToTimeStr(cfg.dndEndHour);
    }
    if (srcGmailEl) cfg.sources.gmail = Boolean(srcGmailEl.checked);
    if (srcInfraEl) cfg.sources.infra = Boolean(srcInfraEl.checked);
    if (srcLedgerEl) cfg.sources.ledger = Boolean(srcLedgerEl.checked);
    if (srcNotesEl) cfg.sources.notes = Boolean(srcNotesEl.checked);
    if (pollEl) {
      const n = Number(pollEl.value);
      if (Number.isFinite(n)) {
        cfg.gmailPollMinutes = Math.min(720, Math.max(15, Math.round(n)));
      }
    }
    if (ledgerAmtEl) {
      const rawStr = String(ledgerAmtEl.value ?? '').trim();
      if (rawStr !== '') {
        const n = Number(rawStr);
        if (Number.isFinite(n) && n >= 0 && n <= 1000000) {
          cfg.ledgerAlertAmount = Math.round(n * 100) / 100;
        }
      }
    }
    if (maxHourEl) {
      const n = Number(maxHourEl.value);
      if (Number.isFinite(n)) {
        cfg.maxProactivePerHour = Math.min(10, Math.max(1, Math.round(n)));
      }
    }
    if (noteEl) cfg.focusNote = String(noteEl.value || '').slice(0, 4000);
  }

  function syncConcernAddDraftFromDom() {
    if (!drawerHostEl || !state.drawerAddOpen) return;
    const tEl = drawerHostEl.querySelector('[data-ibx-ca="title"]');
    const cEl = drawerHostEl.querySelector('[data-ibx-ca="criteria"]');
    const fEl = drawerHostEl.querySelector('[data-ibx-ca="checkIntervalMinutes"]');
    const pEl = drawerHostEl.querySelector('[data-ibx-ca="priority"]');
    const nEl = drawerHostEl.querySelector('[data-ibx-ca="notifyLevel"]');
    const cdEl = drawerHostEl.querySelector('[data-ibx-ca="cooldownMinutes"]');
    const maxAutoEl = drawerHostEl.querySelector('[data-ibx-ca="maxAutoRunsPerDay"]');
    const fullAutoEl = drawerHostEl.querySelector('[data-ibx-ca="fullAutonomy"]');
    if (tEl) state.drawerAddDraft.title = tEl.value;
    if (!state.drawerAddSourceMode && drawerConcernEditors.add) {
      state.drawerAddDraft.criteria = drawerConcernEditors.add.getMarkdown();
    } else if (cEl) {
      state.drawerAddDraft.criteria = cEl.value;
    }
    if (fEl) {
      state.drawerAddDraft.checkIntervalMinutes = snapToUnifiedFrequency(fEl.value);
    }
    if (pEl) state.drawerAddDraft.priority = pEl.value;
    if (nEl) state.drawerAddDraft.notifyLevel = nEl.value;
    if (cdEl) {
      const n = Number(cdEl.value);
      if (Number.isFinite(n)) state.drawerAddDraft.cooldownMinutes = Math.round(n);
    }
    if (maxAutoEl) {
      const n = Number(maxAutoEl.value);
      if (Number.isFinite(n)) state.drawerAddDraft.maxAutoRunsPerDay = n;
    }
    if (fullAutoEl) state.drawerAddDraft.fullAutonomy = Boolean(fullAutoEl.checked);
  }

  function syncConcernEditDraftFromDom() {
    if (!drawerHostEl || !state.drawerEditingConcernId || !state.drawerEditDraft) return;
    const tEl = drawerHostEl.querySelector('[data-ibx-ce="title"]');
    const cEl = drawerHostEl.querySelector('[data-ibx-ce="criteria"]');
    const fEl = drawerHostEl.querySelector('[data-ibx-ce="checkIntervalMinutes"]');
    const pEl = drawerHostEl.querySelector('[data-ibx-ce="priority"]');
    const nEl = drawerHostEl.querySelector('[data-ibx-ce="notifyLevel"]');
    const cdEl = drawerHostEl.querySelector('[data-ibx-ce="cooldownMinutes"]');
    const maxAutoEl = drawerHostEl.querySelector('[data-ibx-ce="maxAutoRunsPerDay"]');
    const fullAutoEl = drawerHostEl.querySelector('[data-ibx-ce="fullAutonomy"]');
    if (tEl) state.drawerEditDraft.title = tEl.value;
    if (!state.drawerEditSourceMode && drawerConcernEditors.edit) {
      state.drawerEditDraft.criteria = drawerConcernEditors.edit.getMarkdown();
    } else if (cEl) {
      state.drawerEditDraft.criteria = cEl.value;
    }
    if (fEl) {
      state.drawerEditDraft.checkIntervalMinutes = snapToUnifiedFrequency(fEl.value);
    }
    if (pEl) state.drawerEditDraft.priority = pEl.value;
    if (nEl) state.drawerEditDraft.notifyLevel = nEl.value;
    if (cdEl) {
      const n = Number(cdEl.value);
      if (Number.isFinite(n)) state.drawerEditDraft.cooldownMinutes = Math.round(n);
    }
    if (maxAutoEl) {
      const n = Number(maxAutoEl.value);
      if (Number.isFinite(n)) state.drawerEditDraft.maxAutoRunsPerDay = n;
    }
    if (fullAutoEl) state.drawerEditDraft.fullAutonomy = Boolean(fullAutoEl.checked);
  }

  function syncAllDrawerDraftsFromDom() {
    syncDrawerConfigFromDom();
    syncConcernAddDraftFromDom();
    syncConcernEditDraftFromDom();
  }

  async function saveDrawerConfig() {
    if (state.drawerSavingConfig || destroyed) return;
    const ledgerAmtInputEl = drawerHostEl?.querySelector('[data-ibx-cfg="ledgerAlertAmount"]');
    const rawLedgerInput = ledgerAmtInputEl ? String(ledgerAmtInputEl.value ?? '').trim() : null;
    syncAllDrawerDraftsFromDom();

    const c = state.drawerConfig;
    const gmailPollMinutes = Math.round(Number(c.gmailPollMinutes));
    if (!Number.isInteger(gmailPollMinutes) || gmailPollMinutes < 15 || gmailPollMinutes > 720) {
      toast('Gmail 巡检频率须在 15 至 720 分钟之间', 'warn');
      return;
    }

    let ledgerAlertAmount = Number(c.ledgerAlertAmount);
    if (rawLedgerInput !== null) {
      if (rawLedgerInput === '' || !Number.isFinite(Number(rawLedgerInput))) {
        toast('请输入 0 至 1000000 之间的往来账大额阈值', 'warn');
        ledgerAmtInputEl?.focus();
        return;
      }
      ledgerAlertAmount = Number(rawLedgerInput);
    }
    if (!Number.isFinite(ledgerAlertAmount) || ledgerAlertAmount < 0 || ledgerAlertAmount > 1000000) {
      toast('往来账大额提醒阈值须在 0 至 1000000 元之间', 'warn');
      ledgerAmtInputEl?.focus();
      return;
    }
    ledgerAlertAmount = Math.round(ledgerAlertAmount * 100) / 100;

    const maxProactivePerHour = Math.round(Number(c.maxProactivePerHour));
    if (!Number.isInteger(maxProactivePerHour) || maxProactivePerHour < 1 || maxProactivePerHour > 10) {
      toast('每小时提醒上限须在 1 至 10 条之间', 'warn');
      return;
    }

    const dndStart = c.dndEnabled ? hourToTimeStr(c.dndStartHour, c.dndStart) : '00:00';
    const dndEnd = c.dndEnabled ? hourToTimeStr(c.dndEndHour, c.dndEnd) : '00:00';
    if (c.dndEnabled && dndStart === dndEnd) {
      toast('开启夜间免打扰时，开始与结束时间不能相同', 'warn');
      return;
    }

    state.drawerSavingConfig = true;
    renderDrawer();

    try {
      const payload = {
        enabled: Boolean(c.enabled),
        dndStart,
        dndEnd,
        sources: {
          chat: true,
          gmail: true,
          infra: true,
          ledger: true,
          notes: true,
        },
        gmailPollMinutes,
        ledgerAlertAmount,
        maxProactivePerHour,
        focusInstructions: String(c.focusNote || '').trim().slice(0, 4000),
      };
      const res = await apiPut('/api/assistant/proactive/config', payload);
      if (destroyed) return;
      state.drawerConfig = normalizeProactiveConfig(res?.config || { ...payload, dndEnabled: c.dndEnabled });
      toast('巡检与免打扰配置已保存', 'ok');
      loadFeed({ silent: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      toast(`保存设置失败：${err?.data?.error || err?.message || '请稍后重试'}`, 'danger');
    } finally {
      state.drawerSavingConfig = false;
      if (!destroyed && state.drawerOpen) renderDrawer();
    }
  }

  function applyConcernPreset(presetId) {
    const preset = CONCERN_QUICK_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    syncAllDrawerDraftsFromDom();
    state.drawerEditingConcernId = null;
    state.drawerEditDraft = null;
    state.drawerEditError = '';
    state.drawerConfirmDelId = null;
    state.drawerAddOpen = true;
    state.drawerAddError = '';
    state.drawerAddDraft = {
      title: preset.title,
      criteria: preset.criteria,
      sources: Array.isArray(preset.sources) && preset.sources.length ? [...preset.sources] : [...DEFAULT_CONCERN_SOURCES],
      priority: preset.priority || 'normal',
      notifyLevel: preset.notifyLevel || 'proactive_chat',
      cooldownMinutes: Number(preset.cooldownMinutes) || 360,
      checkIntervalMinutes: snapToUnifiedFrequency(preset.checkIntervalMinutes ?? 0),
      maxAutoRunsPerDay: clampMaxAutoRunsPerDay(preset.maxAutoRunsPerDay ?? 10),
      fullAutonomy: Boolean(preset.fullAutonomy),
    };
    renderDrawer();
    const titleInput = drawerHostEl?.querySelector('[data-ibx-ca="title"]');
    if (titleInput) {
      titleInput.focus();
      titleInput.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function validateConcernDraft(draft) {
    const title = String(draft?.title || '').trim();
    const criteria = String(draft?.criteria || '').trim();
    const rawSources = Array.isArray(draft?.sources) ? draft.sources.filter(Boolean) : [];
    const sources = rawSources.length ? rawSources : [...DEFAULT_CONCERN_SOURCES];
    const priority = ['high', 'normal', 'low'].includes(draft?.priority) ? draft.priority : 'normal';
    const notifyLevel = ['proactive_chat', 'digest_only', 'proposal', 'auto_execute'].includes(draft?.notifyLevel)
      ? draft.notifyLevel
      : 'proactive_chat';
    const cooldownMinutes = Math.round(Number(draft?.cooldownMinutes ?? 360));
    const checkIntervalMinutes = snapToUnifiedFrequency(draft?.checkIntervalMinutes ?? 0);
    const rawMaxAuto = Number(draft?.maxAutoRunsPerDay ?? 10);

    if (title.length < 2 || title.length > 60) {
      return { error: '请输入 2–60 字的规则标题' };
    }
    if (criteria.length < 5 || criteria.length > 2500) {
      return { error: '请输入 5–2500 字的动态行为描述或匹配规则（支持 Markdown）' };
    }
    if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 30 || cooldownMinutes > 10080) {
      return { error: '冷却时间须在 30 分钟至 7 天之间' };
    }
    if (
      notifyLevel === 'auto_execute' &&
      (!Number.isFinite(rawMaxAuto) || !Number.isInteger(rawMaxAuto) || rawMaxAuto < 1 || rawMaxAuto > 50)
    ) {
      return { error: '每日免审上限须为 1 至 50 的整数' };
    }
    const maxAutoRunsPerDay = clampMaxAutoRunsPerDay(rawMaxAuto);
    const fullAutonomy = notifyLevel === 'auto_execute' ? Boolean(draft?.fullAutonomy) : false;
    return {
      value: {
        title,
        criteria,
        sources,
        priority,
        notifyLevel,
        cooldownMinutes,
        checkIntervalMinutes,
        maxAutoRunsPerDay,
        fullAutonomy,
      },
    };
  }

  async function submitNewConcern() {
    if (state.drawerSavingConcern || destroyed) return;
    syncAllDrawerDraftsFromDom();
    const checked = validateConcernDraft(state.drawerAddDraft);
    if (checked.error) {
      state.drawerAddError = checked.error;
      renderDrawer();
      return;
    }

    state.drawerSavingConcern = true;
    state.drawerAddError = '';
    renderDrawer();

    try {
      const res = await apiPost('/api/assistant/concerns', checked.value);
      if (destroyed) return;
      const created = normalizeConcern(res?.concern || res);
      state.drawerConcerns = [created, ...state.drawerConcerns];
      state.drawerAddOpen = false;
      state.drawerAddDraft = createDefaultConcernDraft();
      state.drawerAddSourceMode = false;
      toast(`已新增关注规则「${created.title}」`, 'ok');
      loadFeed({ silent: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      state.drawerAddError = err?.data?.error || err?.message || '新增关注规则失败';
    } finally {
      state.drawerSavingConcern = false;
      if (!destroyed && state.drawerOpen) renderDrawer();
    }
  }

  function startEditConcern(id) {
    if (!id) return;
    const target = state.drawerConcerns.find((c) => c.id === id);
    if (!target) return;
    syncAllDrawerDraftsFromDom();
    state.drawerAddOpen = false;
    state.drawerAddError = '';
    state.drawerConfirmDelId = null;
    state.drawerEditingConcernId = target.id;
    state.drawerEditError = '';
    state.drawerEditSourceMode = false;
    state.drawerEditDraft = {
      title: target.title,
      criteria: target.criteria,
      sources:
        Array.isArray(target.sources) && target.sources.length
          ? [...target.sources]
          : [...DEFAULT_CONCERN_SOURCES],
      priority: target.priority || 'normal',
      notifyLevel: target.notifyLevel || 'digest_only',
      cooldownMinutes: Number(target.cooldownMinutes) || 360,
      checkIntervalMinutes: snapToUnifiedFrequency(target.checkIntervalMinutes ?? 0),
      maxAutoRunsPerDay: clampMaxAutoRunsPerDay(target.maxAutoRunsPerDay ?? 10),
      fullAutonomy: Boolean(target.fullAutonomy),
    };
    renderDrawer();
    const titleInput = drawerHostEl?.querySelector('[data-ibx-ce="title"]');
    if (titleInput) {
      titleInput.focus();
      titleInput.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function cancelEditConcern() {
    syncDrawerConfigFromDom();
    state.drawerEditingConcernId = null;
    state.drawerEditDraft = null;
    state.drawerEditError = '';
    state.drawerEditSourceMode = false;
    renderDrawer();
  }

  async function saveEditedConcern(id) {
    if (!id || state.drawerSavingEditConcern || destroyed) return;
    syncAllDrawerDraftsFromDom();
    const checked = validateConcernDraft(state.drawerEditDraft);
    if (checked.error) {
      state.drawerEditError = checked.error;
      renderDrawer();
      return;
    }

    state.drawerSavingEditConcern = true;
    state.drawerEditError = '';
    renderDrawer();

    try {
      const res = await apiPatch(`/api/assistant/concerns/${encodeURIComponent(id)}`, checked.value);
      if (destroyed) return;
      const existing = state.drawerConcerns.find((c) => c.id === id);
      const updated = normalizeConcern(res?.concern || { ...(existing || {}), ...checked.value, id });
      state.drawerConcerns = state.drawerConcerns.map((c) => (c.id === id ? updated : c));
      state.drawerEditingConcernId = null;
      state.drawerEditDraft = null;
      state.drawerEditError = '';
      state.drawerEditSourceMode = false;
      toast('已更新关注规则', 'ok');
      loadFeed({ silent: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      state.drawerEditError = err?.data?.error || err?.message || '更新关注规则失败';
    } finally {
      state.drawerSavingEditConcern = false;
      if (!destroyed && state.drawerOpen) renderDrawer();
    }
  }

  async function toggleConcern(id, enabled) {
    if (!id || state.drawerBusyConcernIds.has(id) || destroyed) return;
    syncAllDrawerDraftsFromDom();
    const prev = state.drawerConcerns.find((c) => c.id === id);
    if (!prev) return;
    state.drawerBusyConcernIds.add(id);
    state.drawerConcerns = state.drawerConcerns.map((c) => (c.id === id ? { ...c, enabled } : c));
    renderDrawer();

    try {
      const res = await apiPatch(`/api/assistant/concerns/${encodeURIComponent(id)}`, { enabled });
      if (destroyed) return;
      if (res?.concern) {
        const updated = normalizeConcern(res.concern);
        state.drawerConcerns = state.drawerConcerns.map((c) => (c.id === id ? updated : c));
      }
      toast(enabled ? '已启用关注规则' : '已暂停关注规则', 'info');
      loadFeed({ silent: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      state.drawerConcerns = state.drawerConcerns.map((c) => (c.id === id ? prev : c));
      toast(`切换失败：${err?.data?.error || err?.message || '请重试'}`, 'danger');
    } finally {
      state.drawerBusyConcernIds.delete(id);
      if (!destroyed && state.drawerOpen) renderDrawer();
    }
  }

  async function removeConcern(id) {
    if (!id || state.drawerBusyConcernIds.has(id) || destroyed) return;
    syncAllDrawerDraftsFromDom();
    state.drawerBusyConcernIds.add(id);
    renderDrawer();

    try {
      await apiDelete(`/api/assistant/concerns/${encodeURIComponent(id)}`);
      if (destroyed) return;
      state.drawerConcerns = state.drawerConcerns.filter((c) => c.id !== id);
      state.drawerConfirmDelId = null;
      if (state.drawerEditingConcernId === id) {
        state.drawerEditingConcernId = null;
        state.drawerEditDraft = null;
        state.drawerEditError = '';
      }
      toast('已删除关注规则', 'info');
      loadFeed({ silent: true });
      notifyGlobalInboxUpdated();
    } catch (err) {
      if (destroyed) return;
      toast(`删除失败：${err?.data?.error || err?.message || '请重试'}`, 'danger');
    } finally {
      state.drawerBusyConcernIds.delete(id);
      if (!destroyed && state.drawerOpen) renderDrawer();
    }
  }

  /* ==========================================================================
   * 4. Focused Sub-Renderers (Preserve Input Focus & Scroll Stability)
   * ========================================================================== */

  function renderHeader() {
    if (destroyed) return;
    const unreadCnt = state.counts.unread || 0;
    headerBadgeEl.innerHTML =
      unreadCnt > 0
        ? `<span class="ibx-pill is-accent">${esc(unreadCnt)} 未读</span>`
        : `<span class="ibx-pill is-ok">${ico('check', 11)} 全部已读</span>`;

    const dndActive = Boolean(state.overview?.dndActive);
    headerActionsEl.innerHTML = `
      <button type="button" class="ibx-btn is-sm is-ghost" data-ibx-act="scan" ${state.scanning ? 'disabled' : ''} title="立即执行一次全源主动巡检">
        ${ico('radar', 13, state.scanning ? 'ibx-spin' : '')}
        <span>${state.scanning ? '巡检中…' : '立即巡检'}</span>
      </button>
      <button type="button" class="ibx-btn is-sm ${state.drawerOpen ? 'is-soft' : 'is-ghost'}" data-ibx-act="open-drawer" title="管理关注规则与夜间免打扰">
        ${dndActive ? '<span class="ibx-dnd-dot" aria-hidden="true"></span>' : ico('sliders', 13)}
        <span>关注与免打扰</span>
      </button>
      <button type="button" class="ibx-btn is-sm is-icon is-ghost" data-ibx-act="refresh" ${state.refreshing ? 'disabled' : ''} title="刷新收件箱 (R)" aria-label="刷新收件箱">
        ${ico('refresh', 14, state.refreshing ? 'ibx-spin' : '')}
      </button>
    `;
  }

  function renderFilters() {
    if (destroyed) return;
    const activeFilterCnt = getActiveFilterCount();

    if (toolsInlineEl) {
      toolsInlineEl.innerHTML = `
        <button
          type="button"
          class="ibx-tool-btn${state.filterPanelOpen || activeFilterCnt > 0 ? ' is-active' : ''}"
          data-ibx-act="toggle-filter"
          aria-expanded="${state.filterPanelOpen ? 'true' : 'false'}"
          title="按来源、已读状态、级别与排序筛选收件"
        >
          ${ico('filter', 12)}
          <span>筛选</span>
          ${activeFilterCnt > 0 ? `<span class="ibx-tool-badge">${esc(activeFilterCnt)}</span>` : ''}
        </button>
        <button
          type="button"
          class="ibx-tool-btn${state.batchMode ? ' is-active' : ''}"
          data-ibx-act="toggle-batch"
          aria-pressed="${state.batchMode ? 'true' : 'false'}"
          title="${state.batchMode ? '退出批量选择模式 (Esc)' : '开启批量操作，勾选多条收件统一处理'}"
        >
          ${ico('check-square', 12)}
          <span>${state.batchMode ? '退出批量' : '批量操作'}</span>
        </button>
      `;
    }

    if (filterPanelEl) {
      const presentSources = new Set(state.items.map((it) => normalizeItemSourceGroup(it)));
      const sourceChoices = [
        { key: 'all', label: '全部' },
        { key: 'gmail', label: '邮件' },
        { key: 'infra', label: '基础设施' },
        ...(presentSources.has('proposal') ? [{ key: 'proposal', label: '建议' }] : []),
        ...(presentSources.has('task') ? [{ key: 'task', label: '任务' }] : []),
        ...(presentSources.has('schedule') ? [{ key: 'schedule', label: '巡检' }] : []),
        ...(presentSources.has('notes') ? [{ key: 'notes', label: '随手记' }] : []),
        ...(presentSources.has('ledger') ? [{ key: 'ledger', label: '记账' }] : []),
      ];
      const readChoices = [
        { key: 'all', label: '全部' },
        { key: 'unread', label: '未读' },
        { key: 'read', label: '已读' },
      ];
      const sevChoices = [
        { key: 'all', label: '全部' },
        { key: 'high', label: '高优/严重' },
        { key: 'warn', label: '预警' },
        { key: 'info', label: '常规' },
      ];
      const sortChoices = [
        { key: 'smart', label: '智能优先' },
        { key: 'newest', label: '最新优先' },
        { key: 'oldest', label: '最早优先' },
      ];

      if (state.filterPanelOpen) {
        filterPanelEl.classList.add('is-open');
        filterPanelEl.classList.remove('is-summary');
        filterPanelEl.innerHTML = `
          <div class="ibx-fp-inner">
            <div class="ibx-fp-row">
              <span class="ibx-fp-lbl">来源</span>
              <div class="ibx-fp-chips">
                ${sourceChoices
                  .map(
                    (c) =>
                      `<button type="button" class="ibx-fp-chip${state.sourceFilter === c.key ? ' is-on' : ''}" data-ibx-filter-src="${esc(c.key)}">${esc(c.label)}</button>`
                  )
                  .join('')}
              </div>
            </div>
            <div class="ibx-fp-row">
              <span class="ibx-fp-lbl">状态</span>
              <div class="ibx-fp-chips">
                ${readChoices
                  .map(
                    (c) =>
                      `<button type="button" class="ibx-fp-chip${state.readFilter === c.key ? ' is-on' : ''}" data-ibx-filter-read="${esc(c.key)}">${esc(c.label)}</button>`
                  )
                  .join('')}
              </div>
              <span class="ibx-fp-sep" aria-hidden="true"></span>
              <span class="ibx-fp-lbl">级别</span>
              <div class="ibx-fp-chips">
                ${sevChoices
                  .map(
                    (c) =>
                      `<button type="button" class="ibx-fp-chip${state.severityFilter === c.key ? ' is-on' : ''}" data-ibx-filter-sev="${esc(c.key)}">${esc(c.label)}</button>`
                  )
                  .join('')}
              </div>
            </div>
            <div class="ibx-fp-row ibx-fp-row-foot">
              <span class="ibx-fp-lbl">排序</span>
              <div class="ibx-fp-chips">
                ${sortChoices
                  .map(
                    (c) =>
                      `<button type="button" class="ibx-fp-chip${state.sortBy === c.key ? ' is-on' : ''}" data-ibx-filter-sort="${esc(c.key)}">${esc(c.label)}</button>`
                  )
                  .join('')}
              </div>
              ${
                activeFilterCnt > 0
                  ? `<button type="button" class="ibx-fp-reset" data-ibx-act="reset-filters">重置筛选</button>`
                  : ''
              }
            </div>
          </div>
        `;
      } else if (activeFilterCnt > 0) {
        const pills = [];
        if (state.sourceFilter !== 'all') {
          const lbl = sourceChoices.find((c) => c.key === state.sourceFilter)?.label || state.sourceFilter;
          pills.push(`<button type="button" class="ibx-fp-active-pill" data-ibx-filter-src="all" title="移除来源筛选">来源: ${esc(lbl)} ×</button>`);
        }
        if (state.readFilter !== 'all') {
          const lbl = readChoices.find((c) => c.key === state.readFilter)?.label || state.readFilter;
          pills.push(`<button type="button" class="ibx-fp-active-pill" data-ibx-filter-read="all" title="移除状态筛选">${esc(lbl)} ×</button>`);
        }
        if (state.severityFilter !== 'all') {
          const lbl = sevChoices.find((c) => c.key === state.severityFilter)?.label || state.severityFilter;
          pills.push(`<button type="button" class="ibx-fp-active-pill" data-ibx-filter-sev="all" title="移除级别筛选">${esc(lbl)} ×</button>`);
        }
        if (state.sortBy !== 'smart') {
          const lbl = sortChoices.find((c) => c.key === state.sortBy)?.label || state.sortBy;
          pills.push(`<button type="button" class="ibx-fp-active-pill" data-ibx-filter-sort="smart" title="恢复智能排序">${esc(lbl)} ×</button>`);
        }
        filterPanelEl.classList.add('is-open', 'is-summary');
        filterPanelEl.innerHTML = `
          <div class="ibx-fp-summary-bar">
            <div class="ibx-fp-chips">${pills.join('')}</div>
            <button type="button" class="ibx-fp-reset" data-ibx-act="reset-filters">清除</button>
          </div>
        `;
      } else {
        filterPanelEl.classList.remove('is-open', 'is-summary');
        filterPanelEl.innerHTML = '';
      }
    }

    segStripEl.innerHTML = VIEW_TABS.map((tab) => {
      const cnt = Number(state.counts[tab.countKey]) || 0;
      const isActive = state.viewTab === tab.key;
      const badgeCls = tab.hot && cnt > 0 ? ' is-hot' : tab.accent && cnt > 0 ? ' is-indigo' : '';
      return `
        <button
          type="button"
          class="ibx-seg-btn${isActive ? ' active' : ''}"
          role="tab"
          aria-selected="${isActive ? 'true' : 'false'}"
          data-ibx-tab="${esc(tab.key)}"
        >
          <span>${esc(tab.label)}</span>
          ${cnt > 0 ? `<span class="ibx-seg-cnt${badgeCls}">${esc(cnt)}</span>` : ''}
        </button>
      `;
    }).join('');
  }

  function renderBatchBar(filteredItems) {
    if (destroyed) return;
    const isOpen = Boolean(state.batchMode);
    batchBarEl.classList.toggle('is-open', isOpen);
    if (!isOpen) {
      batchBarEl.innerHTML = '';
      return;
    }

    const visibleKeys = new Set(filteredItems.map((it) => it.key));
    const selectedVisible = filteredItems.filter((it) => state.checkedKeys.has(it.key));
    const count = selectedVisible.length;
    const allChecked = filteredItems.length > 0 && count === filteredItems.length;
    const hasUnreadSelected = selectedVisible.some((it) => isUnreadItem(it));
    const allSelectedMail = count > 0 && selectedVisible.every((it) => isMailItem(it));
    const isArchivedView = state.viewTab === 'archived';
    const disabledAttr = count === 0 ? 'disabled' : '';

    batchBarEl.innerHTML = `
      <div class="ibx-batch-left">
        <label class="ibx-batch-all-lbl">
          <input type="checkbox" class="ibx-check" data-ibx-batch-all="1" ${allChecked ? 'checked' : ''} ${filteredItems.length === 0 ? 'disabled' : ''} aria-label="全选当前列表" />
          <span class="ibx-batch-count">${count > 0 ? `已选 ${esc(count)} / ${esc(visibleKeys.size)} 项` : `全选 (${esc(visibleKeys.size)})`}</span>
        </label>
      </div>
      <div class="ibx-batch-right">
        ${
          !isArchivedView
            ? `<button type="button" class="ibx-btn is-xs is-soft" data-ibx-batch-act="read" ${!hasUnreadSelected ? 'disabled' : ''} title="将已选未读条目标为已读">${ico('mail-open', 12)} 标已读</button>`
            : ''
        }
        ${
          isArchivedView
            ? `<button type="button" class="ibx-btn is-xs is-ok" data-ibx-batch-act="reopen" ${disabledAttr}>${ico('undo', 12)} 恢复</button>`
            : `<button type="button" class="ibx-btn is-xs is-ok" data-ibx-batch-act="done" ${disabledAttr}>${ico('check', 12)} 归档</button>`
        }
        <button type="button" class="ibx-btn is-xs is-danger" data-ibx-batch-act="${allSelectedMail ? 'ignore_delete' : 'dismissed'}" ${disabledAttr}>${ico(allSelectedMail ? 'trash' : 'x', 12)} ${allSelectedMail ? '忽略删除' : '忽略'}</button>
        <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-batch-act="clear">完成</button>
      </div>
    `;
  }

  function renderQueue() {
    if (destroyed) return;
    const filtered = getFilteredItems();
    renderBatchBar(filtered);

    if (footStatusEl) {
      footStatusEl.textContent = filtered.length ? `共 ${filtered.length} 条` : '';
    }

    queueListEl.classList.toggle('is-selecting', Boolean(state.batchMode));

    if (state.loading && !state.items.length) {
      queueListEl.innerHTML = `
        <div class="ibx-skel-list">
          <div class="ibx-skel-row"></div>
          <div class="ibx-skel-row"></div>
          <div class="ibx-skel-row"></div>
          <div class="ibx-skel-row"></div>
          <div class="ibx-skel-row"></div>
        </div>
      `;
      return;
    }

    if (state.error && !state.items.length) {
      queueListEl.innerHTML = `
        <div class="ibx-empty-zero">
          <div class="ibx-empty-title">收件箱加载失败</div>
          <div class="ibx-empty-desc">${esc(state.error)}</div>
          <div class="ibx-empty-actions">
            <button type="button" class="ibx-btn is-primary is-sm" data-ibx-act="refresh">${ico('refresh', 13)} 重新加载</button>
          </div>
        </div>
      `;
      return;
    }

    if (!filtered.length) {
      const hasSearch = Boolean(state.searchQuery.trim());
      const hasExtraFilter = getActiveFilterCount() > 0;
      if (hasSearch || hasExtraFilter) {
        queueListEl.innerHTML = `
          <div class="ibx-empty-zero">
            <div class="ibx-empty-title">未找到匹配的收件</div>
            <div class="ibx-empty-desc">尝试调整筛选条件或换个关键词，也可一键重置查看全部收件。</div>
            <div class="ibx-empty-actions">
              ${hasSearch ? `<button type="button" class="ibx-btn is-sm is-soft" data-ibx-act="clear-search">清空搜索</button>` : ''}
              ${hasExtraFilter ? `<button type="button" class="ibx-btn is-sm is-soft" data-ibx-act="reset-filters">重置筛选</button>` : ''}
            </div>
          </div>
        `;
      } else if (state.viewTab !== 'all') {
        const emptyCopy = {
          unread: ['没有未读收件', '所有新消息都已浏览完毕'],
          mail: ['暂无邮件收件', '命中关注的邮件会自动收纳到这里'],
          in_progress: ['暂无进行中的任务', '点击任意收件的「去处理」或「新开会话处理」即可追踪'],
          archived: ['暂无已归档收件', '完成归档的收件会安静留存在这里'],
        }[state.viewTab] || ['当前视图暂无收件', ''];
        queueListEl.innerHTML = `
          <div class="ibx-empty-zero">
            <div class="ibx-empty-title">${esc(emptyCopy[0])}</div>
            <div class="ibx-empty-desc">${esc(emptyCopy[1])}</div>
            <div class="ibx-empty-actions">
              <button type="button" class="ibx-btn is-sm is-soft" data-ibx-tab="all">切换到全部收件</button>
            </div>
          </div>
        `;
      } else {
        queueListEl.innerHTML = `
          <div class="ibx-empty-zero">
            <div class="ibx-empty-orb">${ico('inbox', 20)}</div>
            <div class="ibx-empty-title">收件箱很安静</div>
            <div class="ibx-empty-desc">目前没有任何收件，可随时点击立即巡检拉取最新动态。</div>
            <div class="ibx-empty-actions">
              <button type="button" class="ibx-btn is-sm is-primary" data-ibx-act="scan" ${state.scanning ? 'disabled' : ''}>
                ${ico('radar', 13, state.scanning ? 'ibx-spin' : '')}
                <span>${state.scanning ? '巡检中…' : '立即巡检'}</span>
              </button>
            </div>
          </div>
        `;
      }
      return;
    }

    queueListEl.innerHTML = filtered
      .map((item) => {
        const selected = item.key === state.selectedKey;
        const checked = state.checkedKeys.has(item.key);
        const busy = state.busyKeys.has(item.key);
        const forking = state.forkingKeys.has(item.key);
        const active = isActiveStatus(item);
        const unread = isUnreadItem(item);
        const isDone = item.status === 'done';
        const isMail = isMailItem(item);
        const inProgress = isInProgressTask(item);
        const sessionBusy = Boolean(item.linkedSession?.isBusy);
        const linkedRoomId = item.linkedSession?.roomId || '';
        const hasActiveSession = hasActiveLinkedSession(item);
        const completeBlocked = isCompleteBlocked(item);
        const blockReason = getCompleteBlockReason(item);
        const srcMeta = resolveSourceBadge(item);
        const hasRunningInv = item.investigations.some((inv) => inv.state === 'running');
        const autoReceiptMeta = resolveAutoReceiptMeta(item.autoReceipt);
        const relTime = fmtRelative(item.updatedAt || item.createdAt);

        const dotHtml = sessionBusy
          ? '<span class="ibx-dot is-running" title="关联会话执行中"></span>'
          : unread
            ? `<span class="ibx-dot ${unreadDotClass(item)}" title="未读"></span>`
            : '<span class="ibx-dot is-empty" aria-hidden="true"></span>';

        const taskChipHtml = inProgress
          ? sessionBusy
            ? `<span class="ibx-chip-micro is-task-busy" title="${esc(blockReason)}"><span class="ibx-micro-pulse" aria-hidden="true"></span>会话执行中</span>`
            : `<span class="ibx-chip-micro is-task-track" title="已转为任务，关联小黑追踪会话">任务追踪中</span>`
          : '';

        const readToggleBtn = active
          ? `<button
              type="button"
              class="ibx-row-act-btn act-read"
              data-ibx-row-act="${unread ? 'read' : 'mark_unread'}"
              data-ibx-target="${esc(item.key)}"
              title="${unread ? '标为已读' : '标为未读'}"
              aria-label="${unread ? '标为已读' : '标为未读'}"
              ${busy ? 'disabled' : ''}
            >${ico(unread ? 'mail-open' : 'mail', 13)}</button>`
          : '';

        const rowActionsHtml = isMail
          ? `
            ${readToggleBtn}
            <button
              type="button"
              class="ibx-row-act-btn act-dismiss"
              data-ibx-row-act="ignore_delete"
              data-ibx-target="${esc(item.key)}"
              title="忽略并删除 (X)"
              aria-label="忽略并删除"
              ${busy ? 'disabled' : ''}
            >${ico('trash', 13)}</button>
            ${
              hasActiveSession
                ? `<button
                    type="button"
                    class="ibx-row-act-btn act-chat"
                    data-ibx-row-act="open_linked_session"
                    data-ibx-room="${esc(linkedRoomId)}"
                    data-ibx-target="${esc(item.key)}"
                    title="查看追踪会话 ↗"
                    aria-label="查看追踪会话"
                  >${ico('external', 13)}</button>`
                : `<button
                    type="button"
                    class="ibx-row-act-btn act-chat"
                    data-ibx-row-act="fork"
                    data-ibx-target="${esc(item.key)}"
                    title="新开会话处理"
                    aria-label="新开会话处理"
                    ${forking ? 'disabled' : ''}
                  >${ico(forking ? 'refresh' : 'msg', 13, forking ? 'ibx-spin' : '')}</button>`
            }
          `
          : `
            ${readToggleBtn}
            <button
              type="button"
              class="ibx-row-act-btn act-done${completeBlocked ? ' is-blocked' : ''}"
              data-ibx-row-act="${active ? 'done' : 'reopen'}"
              data-ibx-target="${esc(item.key)}"
              title="${
                active
                  ? completeBlocked
                    ? esc(blockReason)
                    : hasActiveSession
                      ? '完成并归档追踪会话 (E)'
                      : '完成并归档 (E)'
                  : '恢复到收件箱 (E)'
              }"
              aria-label="${active ? '完成' : '恢复'}"
              ${busy || completeBlocked ? 'disabled' : ''}
            >${active ? ico(completeBlocked ? 'clock' : 'check', 13) : ico('undo', 13)}</button>
            ${
              hasActiveSession
                ? `<button
                    type="button"
                    class="ibx-row-act-btn act-chat"
                    data-ibx-row-act="open_linked_session"
                    data-ibx-room="${esc(linkedRoomId)}"
                    data-ibx-target="${esc(item.key)}"
                    title="查看追踪会话 ↗"
                    aria-label="查看追踪会话"
                  >${ico('external', 13)}</button>`
                : `<button
                    type="button"
                    class="ibx-row-act-btn act-chat"
                    data-ibx-row-act="fork"
                    data-ibx-target="${esc(item.key)}"
                    title="去处理"
                    aria-label="去处理"
                    ${forking ? 'disabled' : ''}
                  >${ico(forking ? 'refresh' : 'fork', 13, forking ? 'ibx-spin' : '')}</button>`
            }
          `;

        const rowStateCls = [
          'ibx-row',
          selected ? 'is-selected' : '',
          checked ? 'is-checked' : '',
          unread ? 'is-unread' : 'is-read',
          isDone ? 'is-done' : '',
          inProgress ? 'is-in-progress' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return `
          <div
            class="${rowStateCls}"
            role="option"
            aria-selected="${selected ? 'true' : 'false'}"
            data-ibx-key="${esc(item.key)}"
          >
            <div class="ibx-row-gutter">
              <div class="ibx-check-wrap">
                <span class="ibx-row-dot-box">${dotHtml}</span>
                ${
                  state.batchMode
                    ? `<span class="ibx-row-check-box">
                        <input type="checkbox" class="ibx-check" data-ibx-check="${esc(item.key)}" ${checked ? 'checked' : ''} aria-label="选中 ${esc(item.title)}" />
                      </span>`
                    : ''
                }
              </div>
            </div>

            <div class="ibx-row-main">
              <div class="ibx-row-top">
                <span class="ibx-src-badge ${esc(srcMeta.cls)}">${esc(srcMeta.label)}</span>
                <span class="ibx-row-title" title="${esc(item.title)}">${esc(item.title)}</span>
                <span class="ibx-row-chips">
                  ${autoReceiptMeta ? `<span class="ibx-auto-pill is-micro ${esc(autoReceiptMeta.pillCls)}" title="${esc(autoReceiptMeta.title)}">${esc(autoReceiptMeta.pillText)}</span>` : ''}
                  ${taskChipHtml}
                  ${item.count > 1 ? `<span class="ibx-chip-micro is-dup" title="合并去重 ${esc(item.count)} 次">×${esc(item.count)}</span>` : ''}
                  ${hasRunningInv ? `<span class="ibx-chip-micro is-inv-run" title="子代理排查中">排查中</span>` : ''}
                  ${item.threadCount > 0 ? `<span class="ibx-chip-micro is-qa" title="${esc(item.threadCount)} 条小黑对话">${ico('msg', 10)} ${esc(item.threadCount)}</span>` : ''}
                </span>
                <span class="ibx-row-time">${esc(relTime)}</span>
              </div>
            </div>

            <div class="ibx-row-actions">
              ${rowActionsHtml}
            </div>
          </div>
        `;
      })
      .join('');
  }

  /* ---- Right Pane Renderer: Upper Reader + Lower Persistent 小黑 Context Chat ---- */

  function renderProposalCardHtml(item) {
    const p = item.proposal;
    if (!p) return '';
    const st = PROPOSAL_STATUS_META[p.status] || { label: p.status || '未知', tone: 'neutral' };
    const actionLabel = PROPOSAL_ACTION_LABELS[p.actionType] || p.actionType || '执行提案';
    const busy = state.busyProposals.has(p.id);
    const isPending = p.status === 'pending';
    const canEdit = isEditableProposal(p);
    const isEditing = state.editingProposalId === p.id && state.proposalEditDraft;
    const payload = p.payload && typeof p.payload === 'object' ? p.payload : {};

    let payloadHtml = '';
    if (isEditing) {
      const draft = state.proposalEditDraft;
      const fields = [];
      if ('to' in draft) {
        fields.push(`
          <div class="ibx-field">
            <label class="ibx-label">收件人</label>
            <input type="text" class="ibx-input" data-ibx-prop-field="to" value="${esc(draft.to || '')}" />
          </div>
        `);
      }
      if ('subject' in draft) {
        fields.push(`
          <div class="ibx-field">
            <label class="ibx-label">主题</label>
            <input type="text" class="ibx-input" data-ibx-prop-field="subject" value="${esc(draft.subject || '')}" />
          </div>
        `);
      }
      if ('title' in draft) {
        fields.push(`
          <div class="ibx-field">
            <label class="ibx-label">标题</label>
            <input type="text" class="ibx-input" data-ibx-prop-field="title" value="${esc(draft.title || '')}" />
          </div>
        `);
      }
      if ('body' in draft) {
        fields.push(`
          <div class="ibx-field">
            <label class="ibx-label">正文内容</label>
            <textarea class="ibx-textarea" rows="4" data-ibx-prop-field="body">${esc(draft.body || '')}</textarea>
          </div>
        `);
      }
      if ('content' in draft) {
        fields.push(`
          <div class="ibx-field">
            <label class="ibx-label">内容</label>
            <textarea class="ibx-textarea" rows="4" data-ibx-prop-field="content">${esc(draft.content || '')}</textarea>
          </div>
        `);
      }
      payloadHtml = `<div class="ibx-proposal-payload">${fields.join('')}</div>`;
    } else {
      const entries = Object.entries(payload).filter(([, v]) => v !== undefined && v !== null && v !== '');
      if (entries.length) {
        const keyMap = {
          to: '收件人',
          cc: '抄送',
          subject: '主题',
          body: '正文',
          title: '标题',
          content: '内容',
          criteria: '关注规则',
          sources: '关联来源',
          notifyLevel: '处理权限',
        };
        payloadHtml = `
          <div class="ibx-proposal-payload">
            ${entries
              .slice(0, 6)
              .map(([k, v]) => {
                const displayVal = Array.isArray(v)
                  ? v.join(', ')
                  : typeof v === 'object'
                    ? JSON.stringify(v)
                    : String(v);
                return `
                  <div class="ibx-payload-row">
                    <span class="ibx-payload-k">${esc(keyMap[k] || k)}</span>
                    <span class="ibx-payload-v">${esc(displayVal)}</span>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;
      }
    }

    return `
      <div class="ibx-proposal-card">
        <div class="ibx-card-head">
          <div class="ibx-card-title">
            ${ico('shield', 14)}
            <span>L2 确认提案 · ${esc(actionLabel)}</span>
          </div>
          <span class="ibx-pill is-${esc(st.tone)}">${esc(st.label)}</span>
        </div>
        ${p.title && p.title !== item.title ? `<div class="ibx-prop-sub-title">${esc(p.title)}</div>` : ''}
        ${p.summary ? `<div class="ibx-prop-summary">${esc(p.summary)}</div>` : ''}
        ${payloadHtml}
        ${p.errorText ? `<div class="ibx-prop-err">错误：${esc(p.errorText)}</div>` : ''}
        ${
          isPending
            ? `
          <div class="ibx-proposal-actions">
            ${
              canEdit
                ? `<button type="button" class="ibx-btn is-sm is-ghost" data-ibx-prop-act="${isEditing ? 'cancel-edit' : 'edit'}" data-ibx-prop-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>
                    ${ico('edit', 12)} <span>${isEditing ? '取消编辑' : '编辑内容'}</span>
                  </button>`
                : ''
            }
            <button type="button" class="ibx-btn is-sm is-danger" data-ibx-prop-act="dismiss" data-ibx-prop-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>
              ${ico('x', 12)} <span>驳回提案</span>
            </button>
            <button type="button" class="ibx-btn is-sm is-primary" data-ibx-prop-act="approve" data-ibx-prop-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>
              ${ico(busy ? 'refresh' : 'check', 12, busy ? 'ibx-spin' : '')} <span>${busy ? '执行中…' : '批准并执行'}</span>
            </button>
          </div>
        `
            : p.status === 'failed'
              ? `
          <div class="ibx-proposal-actions">
            <button type="button" class="ibx-btn is-sm is-soft" data-ibx-prop-act="retry" data-ibx-prop-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>
              ${ico('refresh', 12, busy ? 'ibx-spin' : '')} <span>重新执行</span>
            </button>
          </div>
        `
              : ''
        }
      </div>
    `;
  }

  function renderRightEmptyState() {
    state.lastRenderedChatFootKey = null;
    state.lastRenderedChatFootAsking = false;
    state.lastRenderedChatFootHasLinkedRoom = false;
    state.lastRenderedDetailTab = null;
    detailShellEl.style.display = 'none';
    rightEmptyEl.style.display = 'flex';
    chatFootEl.innerHTML = '';

    const hasSearch = Boolean(state.searchQuery.trim());
    const tabCopyMap = {
      all: { icon: 'inbox', title: '当前暂无收件', sub: '收件箱清爽无积压，可点击立即巡检拉取最新动态。' },
      unread: { icon: 'check', title: '未读收件已全部看完', sub: '可以切换到全部收件回看历史消息，或发起一次主动巡检。' },
      mail: { icon: 'mail', title: '当前视图暂无邮件收件', sub: '命中关注规则的重要邮件会自动同步并呈现于此。' },
      in_progress: { icon: 'fork', title: '暂无进行中的追踪任务', sub: '在任意收件中点击「去处理」或「新开会话处理」即可转入追踪。' },
      archived: { icon: 'archive', title: '暂无已归档收件', sub: '标记完成或归档的收件会安静收纳在这里。' },
    };
    const copy = hasSearch
      ? { icon: 'search', title: '当前搜索下暂无收件', sub: `没有找到包含「${state.searchQuery.trim()}」的收件记录。` }
      : tabCopyMap[state.viewTab] || tabCopyMap.all;

    const actionHtml = hasSearch
      ? `<button type="button" class="ibx-btn is-sm is-soft" data-ibx-act="clear-search">清空搜索</button>`
      : state.viewTab !== 'all'
        ? `<button type="button" class="ibx-btn is-sm is-soft" data-ibx-tab="all">切换到全部收件</button>`
        : `<button type="button" class="ibx-btn is-sm is-primary" data-ibx-act="scan" ${state.scanning ? 'disabled' : ''}>
            ${ico('radar', 13, state.scanning ? 'ibx-spin' : '')}
            <span>${state.scanning ? '巡检中…' : '立即巡检'}</span>
          </button>`;

    rightEmptyEl.innerHTML = `
      <div class="ibx-right-empty-card">
        <div class="ibx-right-empty-ico">${ico(copy.icon, 22)}</div>
        <div class="ibx-right-empty-title">${esc(copy.title)}</div>
        <div class="ibx-right-empty-sub">${esc(copy.sub)}</div>
        <div class="ibx-right-empty-actions">${actionHtml}</div>
      </div>
    `;
  }

  function renderInboxMessageAttachmentsHtml(m, overrideList = null) {
    const rawList = Array.isArray(overrideList)
      ? overrideList
      : [
          ...(Array.isArray(m?.meta?.attachments) ? m.meta.attachments : []),
          ...(Array.isArray(m?.meta?.artifacts) ? m.meta.artifacts : []),
          ...(Array.isArray(m?.attachments) ? m.attachments : []),
        ];
    if (!rawList.length) return '';
    const seen = new Set();
    const list = [];
    for (const att of rawList) {
      const aid = String(att?.id || att?.artifactId || '').trim();
      if (!aid || seen.has(aid)) continue;
      seen.add(aid);
      list.push({ ...att, _aid: aid });
    }
    if (!list.length) return '';

    return `
      <div class="ibx-msg-attachments">
        ${list
          .map((att) => {
            const aid = att._aid;
            const isImg =
              att.category === 'image' || String(att.mimeType || '').toLowerCase().startsWith('image/');
            const url = att.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(aid)}/content`;
            const dlUrl = `${url}${url.includes('?') ? '&' : '?'}download=1`;
            const title = att.title || att.filename || att.label || '附件';
            const sizeLabel = att.sizeBytes ? fmtBytes(att.sizeBytes) : '';
            if (isImg) {
              return `
                <button
                  type="button"
                  class="ibx-msg-att-img"
                  data-ibx-lightbox-url="${esc(url)}"
                  data-ibx-lightbox-title="${esc(title)}"
                  title="点击查看大图：${esc(title)}"
                >
                  <img src="${esc(url)}" alt="${esc(title)}" loading="lazy" />
                  <span class="ibx-msg-att-img-cap">${esc(title)}</span>
                </button>
              `;
            }
            return `
              <a class="ibx-msg-att-file" href="${esc(dlUrl)}" download title="下载 ${esc(title)}">
                ${ico('file', 12)}
                <span class="ibx-msg-att-file-name">${esc(title)}</span>
                ${sizeLabel ? `<span class="ibx-msg-att-file-sz">${esc(sizeLabel)}</span>` : ''}
                ${ico('download', 11)}
              </a>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderLinkedRoomMessagesHtml(item, roomId) {
    const rawMsgs = state.linkedRoomMessages.get(roomId);
    const hasLoaded = Array.isArray(rawMsgs);
    const isLoading = state.linkedRoomLoading.has(roomId);
    const loadErr = state.linkedRoomErrors.get(roomId) || '';
    const optimisticPrompt = state.optimisticRoomPrompt.get(roomId) || '';
    const optimisticAttachments = state.optimisticRoomAttachments.get(roomId) || [];
    const optimisticSteering = Boolean(state.optimisticRoomSteering.get(roomId));
    const hasBriefCard = hasLoaded && rawMsgs.some((m) => m?.routeMode === 'notification_brief');
    const visibleMsgs = hasLoaded
      ? rawMsgs.filter((m) => m && m.routeMode !== 'notification_brief' && m.senderType !== 'divider')
      : [];

    if (!hasLoaded && isLoading && !optimisticPrompt) {
      return `
        <div class="ibx-room-loading">
          ${ico('refresh', 13, 'ibx-spin')}
          <span>正在同步追踪会话实时记录…</span>
        </div>
      `;
    }

    if (!hasLoaded && loadErr && !optimisticPrompt) {
      return `
        <div class="ibx-room-error-banner">
          <span>加载追踪会话失败：${esc(loadErr)}</span>
          <button type="button" class="ibx-btn is-xs is-soft" data-ibx-act="reload-linked-room">
            ${ico('refresh', 11)} <span>重试加载</span>
          </button>
        </div>
      `;
    }

    if (!visibleMsgs.length && !optimisticPrompt) {
      return `
        ${
          hasBriefCard
            ? `<div class="ibx-room-ctx-pill">${ico('sparkles', 11)} <span>已自动带入本条收件上下文，可在下方直接下达指令或点选建议卡片</span></div>`
            : ''
        }
        <div class="ibx-chat-empty-minimal">
          <span class="ibx-chat-spark" aria-hidden="true">✦</span>
          <span>追踪会话已就绪，可直接点选下方建议卡片或在底部输入指令原地推进。</span>
        </div>
      `;
    }

    const orderedVisibleMsgs = (() => {
      if (!Array.isArray(visibleMsgs) || visibleMsgs.length < 2) return visibleMsgs;
      const agentIdx = new Map();
      const guidedOwner = new Map();
      for (let i = 0; i < visibleMsgs.length; i += 1) {
        const msg = visibleMsgs[i];
        if (!msg || !msg.id) continue;
        if (msg.senderType === 'agent' || msg.role === 'assistant') {
          agentIdx.set(msg.id, i);
          if (Array.isArray(msg.meta?.guided_notes)) {
            for (const g of msg.meta.guided_notes) {
              const uid = String(g?.userMsgId || '').trim();
              if (uid && !guidedOwner.has(uid)) guidedOwner.set(uid, msg.id);
            }
          }
        }
      }
      if (!agentIdx.size) return visibleMsgs;
      const moved = new Set();
      const beforeAgent = new Map();
      for (let i = 0; i < visibleMsgs.length; i += 1) {
        const msg = visibleMsgs[i];
        if (!msg || !(msg.senderType === 'user' || msg.role === 'user')) continue;
        const targetId =
          String(msg.meta?.steeringTargetMsgId || '').trim() ||
          (msg.id ? guidedOwner.get(msg.id) || '' : '');
        if (!targetId || !agentIdx.has(targetId) || i <= agentIdx.get(targetId)) continue;
        moved.add(i);
        if (!beforeAgent.has(targetId)) beforeAgent.set(targetId, []);
        beforeAgent.get(targetId).push(msg);
      }
      if (!moved.size) return visibleMsgs;
      const out = [];
      for (let i = 0; i < visibleMsgs.length; i += 1) {
        if (moved.has(i)) continue;
        const msg = visibleMsgs[i];
        if (msg?.id && beforeAgent.has(msg.id)) out.push(...beforeAgent.get(msg.id));
        out.push(msg);
      }
      return out;
    })();

    const itemsHtml = orderedVisibleMsgs
      .map((m) => {
        const isUser = m.senderType === 'user' || m.role === 'user';
        const msgAttHtml = renderInboxMessageAttachmentsHtml(m);
        if (isUser) {
          const explicitTargetId = String(m.meta?.steeringTargetMsgId || '').trim();
          const targetAgent =
            (explicitTargetId ? orderedVisibleMsgs.find((x) => x && x.id === explicitTargetId) : null) ||
            orderedVisibleMsgs.find(
              (x) =>
                x &&
                (x.senderType === 'agent' || x.role === 'assistant') &&
                Array.isArray(x.meta?.guided_notes) &&
                x.meta.guided_notes.some((g) => g && g.userMsgId === m.id)
            ) ||
            null;
          let userSteerPillHtml = '';
          if (targetAgent || m.meta?.steeringState || m.meta?.steering) {
            const isActivelyGuiding = targetAgent
              ? targetAgent.status === 'running' || targetAgent.status === 'queued'
              : m.meta?.steeringState === 'guiding' || Boolean(m.meta?.steering?.active);
            userSteerPillHtml = isActivelyGuiding
              ? `<span class="ibx-steer-pill is-active" title="已注入正在执行的思考中，将在本次回答中一并响应"><span class="ibx-micro-pulse" aria-hidden="true"></span><span>↳ 引导中</span></span>`
              : `<span class="ibx-steer-pill is-applied" title="该条追问已作为引导融入本次回答"><span>↳ 已融入本次回答</span></span>`;
          }
          const userText = String(m.content || '').trim();
          return `
            <div class="ibx-msg is-user">
              <div class="ibx-msg-col">
                <div class="ibx-msg-meta">
                  ${userSteerPillHtml}
                  <span>杰</span>
                  ${m.createdAt ? `<span>${esc(fmtRelative(m.createdAt))}</span>` : ''}
                </div>
                ${
                  userText || msgAttHtml
                    ? `<div class="ibx-msg-bubble ibx-msg-user-text">${userText ? esc(userText) : ''}${msgAttHtml}</div>`
                    : ''
                }
              </div>
            </div>
          `;
        }

        const roleInfo = resolveRoomRoleDisplay(m);
        const inFlight = isRoomMessageInFlight(m);
        const failed = isRoomMessageFailed(m);
        const waitingApproval = m.status === 'waiting_approval' || m.approval?.status === 'pending';
        const cancelled = m.status === 'cancelled';
        const modelTag = shortModelLabel(m.modelUsed);
        const hasRealContent = !isPlaceholderRoomContent(m.content);
        const retrying = state.retryingRoomMsgIds.has(m.id);
        const isThinkingOnly = inFlight && !hasRealContent && !waitingApproval && !failed;
        const guidedNotes = Array.isArray(m.meta?.guided_notes) ? m.meta.guided_notes : [];
        const steeringMeta =
          m.meta?.steering && typeof m.meta.steering === 'object' ? m.meta.steering : null;
        const isSteerGuiding = inFlight && (guidedNotes.length > 0 || Boolean(steeringMeta?.active));
        const isSteerApplied = !inFlight && (guidedNotes.length > 0 || Boolean(steeringMeta?.applied));
        const steerBannerHtml = isSteerGuiding
          ? `
            <div class="ibx-steer-banner is-guiding">
              <span class="ibx-micro-pulse" aria-hidden="true"></span>
              <strong>↳ 引导中</strong>
              <span>正在融合你追加的引导并调整回答…</span>
            </div>
          `
          : '';
        const steerAppliedBadgeHtml = isSteerApplied
          ? `<span class="ibx-steer-pill is-applied">↳ 已融入本次回答</span>`
          : '';

        const statusBadgeHtml =
          m.status === 'queued'
            ? `<span class="ibx-msg-status is-queued"><span class="ibx-micro-pulse" aria-hidden="true"></span>排队中</span>`
            : m.status === 'running'
              ? `<span class="ibx-msg-status is-running"><span class="ibx-micro-pulse" aria-hidden="true"></span>执行中…</span>`
              : waitingApproval
                ? `<span class="ibx-msg-status is-warn">待审批</span>`
                : failed
                  ? `<span class="ibx-msg-status is-failed">执行失败</span>`
                  : cancelled
                    ? `<span class="ibx-msg-status is-muted">已取消</span>`
                    : '';

        let bodyHtml = '';
        if (inFlight) {
          bodyHtml = `
            ${steerBannerHtml}
            ${renderInboxLiveThinkingHtml(m, { hasRealContent, compact: hasRealContent })}
            ${hasRealContent ? `<div class="ibx-msg-md-stream">${renderMarkdownLite(m.content)}</div>` : ''}
          `;
        } else {
          const completedStepsHtml = renderInboxCompletedStepsHtml(m);
          bodyHtml = `
            ${completedStepsHtml}
            ${hasRealContent ? renderMarkdownLite(m.content) : `<p class="ibx-md-p">${esc(m.content || '（无正文输出）')}</p>`}
          `;
        }

        const errorNoticeHtml = failed
          ? `
            <div class="ibx-msg-error-box">
              <div class="ibx-msg-error-text">${esc(m.error || '本次执行异常中断，可直接原地重试或全屏查看详情。')}</div>
              <div class="ibx-msg-error-actions">
                <button
                  type="button"
                  class="ibx-btn is-xs is-soft"
                  data-ibx-retry-room-msg="${esc(m.id)}"
                  data-ibx-room="${esc(roomId)}"
                  ${retrying ? 'disabled' : ''}
                >
                  ${ico('refresh', 11, retrying ? 'ibx-spin' : '')}
                  <span>${retrying ? '重试中…' : '重试执行'}</span>
                </button>
                <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-open-room="${esc(roomId)}">
                  <span>全屏查看 ↗</span>
                </button>
              </div>
            </div>
          `
          : '';

        const approvalNoticeHtml = waitingApproval
          ? `
            <div class="ibx-msg-approval-note">
              <span>${esc(m.approval?.desc || '该步骤需要你的执行审批确认')}</span>
              <button type="button" class="ibx-btn is-xs is-primary" data-ibx-open-room="${esc(roomId)}">
                <span>全屏处理审批 ↗</span>
              </button>
            </div>
          `
          : '';

        const spawnedHtml =
          m.spawnedChannel?.roomId && m.spawnedChannel.roomId !== roomId
            ? `
              <div class="ibx-msg-spawn-bar">
                <span>${ico('fork', 11)} 已派发专责通道：<strong>${esc(m.spawnedChannel.name || '专项处理')}</strong></span>
                <button type="button" class="ibx-btn is-xs is-soft" data-ibx-open-room="${esc(m.spawnedChannel.roomId)}">
                  <span>查看 ↗</span>
                </button>
              </div>
            `
            : '';

        const msgCls = [
          'ibx-msg',
          'is-assistant',
          'is-room-msg',
          inFlight ? 'is-running' : '',
          failed ? 'is-failed' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return `
          <div class="${msgCls}" data-ibx-room-msg-id="${esc(m.id)}">
            <div class="ibx-bot-avatar${roleInfo.isSpecialist ? ' is-specialist' : ''}${inFlight ? ' is-thinking' : ''}" aria-hidden="true">${esc(roleInfo.avatarChar)}</div>
            <div class="ibx-msg-col">
              <div class="ibx-msg-meta">
                <span class="ibx-msg-sender">${esc(roleInfo.name)}</span>
                ${roleInfo.roleBadge && roleInfo.roleBadge !== roleInfo.name ? `<span class="ibx-msg-role-badge">${esc(roleInfo.roleBadge)}</span>` : ''}
                ${modelTag ? `<span class="ibx-msg-model">${esc(modelTag)}</span>` : ''}
                ${statusBadgeHtml}
                ${steerAppliedBadgeHtml}
                ${m.createdAt ? `<span>${esc(fmtRelative(m.createdAt))}</span>` : ''}
              </div>
              <div class="ibx-msg-bubble${isThinkingOnly ? ' is-thinking-only' : ''}">
                ${bodyHtml}
                ${msgAttHtml}
                ${approvalNoticeHtml}
                ${errorNoticeHtml}
                ${spawnedHtml}
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    const optAttHtml = renderInboxMessageAttachmentsHtml(null, optimisticAttachments);
    const optimisticHtml = optimisticPrompt
      ? `
        <div class="ibx-msg is-user">
          <div class="ibx-msg-col">
            <div class="ibx-msg-meta">
              ${
                optimisticSteering
                  ? '<span class="ibx-steer-pill is-active"><span class="ibx-micro-pulse" aria-hidden="true"></span><span>↳ 引导中</span></span>'
                  : ''
              }
              <span>杰</span><span>刚刚</span>
            </div>
            <div class="ibx-msg-bubble ibx-msg-user-text">${esc(optimisticPrompt)}${optAttHtml}</div>
          </div>
        </div>
        ${
          optimisticSteering
            ? ''
            : `
        <div class="ibx-msg is-assistant is-room-msg is-running">
          <div class="ibx-bot-avatar is-thinking" aria-hidden="true">黑</div>
          <div class="ibx-msg-col">
            <div class="ibx-msg-meta">
              <span class="ibx-msg-sender">小黑</span>
              <span class="ibx-msg-status is-running"><span class="ibx-micro-pulse" aria-hidden="true"></span>启动中…</span>
            </div>
            <div class="ibx-msg-bubble is-thinking-only">
              <div class="ibx-thinking-timeline">
                <div class="ibx-thinking-head">
                  <span class="ibx-thinking-spark" aria-hidden="true">✦</span>
                  <span class="ibx-thinking-label">正在派发指令并同步实时进度…</span>
                </div>
              </div>
            </div>
          </div>
        </div>
        `
        }
      `
      : '';

    return `
      ${
        hasBriefCard
          ? `<div class="ibx-room-ctx-pill">${ico('sparkles', 11)} <span>已注入本条收件上下文 · 与追踪会话实时双向同步</span></div>`
          : ''
      }
      <div class="ibx-thread-list">
        ${itemsHtml}
        ${optimisticHtml}
      </div>
    `;
  }

  function renderSelectedDetail(item, { forceChatFoot = false } = {}) {
    detailShellEl.style.display = 'flex';
    rightEmptyEl.style.display = 'none';

    const triage = TRIAGE_META[item.triageLevel] || TRIAGE_META.notice;
    const sev = SEVERITY_META[item.severity] || null;
    const srcMeta = resolveSourceBadge(item);
    const kindLabel = KIND_LABELS[item.kind] || '';
    const active = isActiveStatus(item);
    const unread = isUnreadItem(item);
    const isMail = isMailItem(item);
    const inProgress = isInProgressTask(item);
    const linkedSession = item.linkedSession || null;
    const linkedRoomId = linkedSession?.roomId || '';
    const hasActiveSession = hasActiveLinkedSession(item);
    const sessionBusy = Boolean(linkedSession?.isBusy);
    const completeBlocked = isCompleteBlocked(item);
    const blockReason = getCompleteBlockReason(item);
    const busy = state.busyKeys.has(item.key);
    const investigating = state.investigatingKeys.has(item.key);
    const forking = state.forkingKeys.has(item.key);
    const asking = state.askingKeys.has(item.key);
    const optimisticPrompt = state.optimisticAskPrompt.get(item.key) || '';

    const mailDetail = isMail ? extractMailDetail(item) : null;
    const autoReceiptMeta = resolveAutoReceiptMeta(item.autoReceipt);
    const autoReceiptCardHtml = item.autoReceipt ? renderAutoReceiptCardHtml(item.autoReceipt) : '';

    /* ---- 1. Top Fixed Toolbar & Optional Task Tracking Banner ---- */
    const toolbarHtml = isMail
      ? `
        <button type="button" class="ibx-btn is-sm is-ghost ibx-mobile-back" data-ibx-act="mobile-back" aria-label="返回列表">
          ${ico('arrow-left', 13)} <span>列表</span>
        </button>
        ${
          hasActiveSession
            ? `<button type="button" class="ibx-btn is-sm is-primary" data-ibx-open-room="${esc(linkedRoomId)}" title="全屏查看追踪会话">
                ${ico('external', 13)} <span>全屏查看 ↗</span>
              </button>`
            : `<button type="button" class="ibx-btn is-sm is-primary" data-ibx-act="fork" ${forking ? 'disabled' : ''}>
                ${ico(forking ? 'refresh' : 'msg', 13, forking ? 'ibx-spin' : '')}
                <span>${forking ? '开启中…' : '新开会话处理'}</span>
              </button>`
        }
        ${
          active
            ? unread
              ? `<button type="button" class="ibx-btn is-sm" data-ibx-read-act="read" ${busy ? 'disabled' : ''}>
                  ${ico('mail-open', 13)} <span>标为已读</span>
                </button>`
              : `<button type="button" class="ibx-btn is-sm" data-ibx-read-act="mark_unread" ${busy ? 'disabled' : ''}>
                  ${ico('mail', 13)} <span>标为未读</span>
                </button>
                ${
                  completeBlocked
                    ? `<button type="button" class="ibx-btn is-sm is-ok" data-ibx-detail-act="done" disabled title="${esc(blockReason)}">
                        ${ico('clock', 13)} <span>会话执行中</span>
                      </button>`
                    : `<button type="button" class="ibx-btn is-sm is-ok" data-ibx-detail-act="done" ${busy ? 'disabled' : ''} title="${hasActiveSession ? '完成后将自动归档关联的小黑会话' : '归档此邮件 (E)'}">
                        ${ico(hasActiveSession ? 'check' : 'archive', 13)} <span>${hasActiveSession ? '完成并归档会话' : '归档'}</span>
                      </button>`
                }`
            : `<button type="button" class="ibx-btn is-sm" data-ibx-detail-act="reopen" ${busy ? 'disabled' : ''}>
                ${ico('undo', 13)} <span>恢复收件</span>
              </button>`
        }
        ${
          active && unread && hasActiveSession
            ? completeBlocked
              ? `<button type="button" class="ibx-btn is-sm is-ok" data-ibx-detail-act="done" disabled title="${esc(blockReason)}">
                  ${ico('clock', 13)} <span>会话执行中</span>
                </button>`
              : `<button type="button" class="ibx-btn is-sm is-ok" data-ibx-detail-act="done" ${busy ? 'disabled' : ''} title="标记任务完成后将自动归档关联的小黑会话">
                  ${ico('check', 13)} <span>完成并归档会话</span>
                </button>`
            : ''
        }
        <span class="ibx-detail-toolbar-spacer"></span>
        ${
          item.panelRoute
            ? `<button type="button" class="ibx-btn is-sm is-ghost" data-ibx-act="open-panel-route">
                <span>${esc(item.panelRoute.label || '前往邮件面板 ↗')}</span>
              </button>`
            : ''
        }
        <button type="button" class="ibx-btn is-sm is-danger-subtle" data-ibx-mail-act="ignore_delete" ${busy ? 'disabled' : ''} title="立即从队列移除并永久防重扫 (X)">
          ${ico('trash', 13)} <span>忽略并删除</span>
        </button>
      `
      : `
        <button type="button" class="ibx-btn is-sm is-ghost ibx-mobile-back" data-ibx-act="mobile-back" aria-label="返回列表">
          ${ico('arrow-left', 13)} <span>列表</span>
        </button>
        ${
          hasActiveSession
            ? `<button type="button" class="ibx-btn is-sm is-primary" data-ibx-open-room="${esc(linkedRoomId)}" title="全屏查看追踪会话">
                ${ico('external', 13)} <span>全屏查看 ↗</span>
              </button>`
            : `<button type="button" class="ibx-btn is-sm is-primary" data-ibx-act="fork" ${forking ? 'disabled' : ''}>
                ${ico(forking ? 'refresh' : 'fork', 13, forking ? 'ibx-spin' : '')}
                <span>${forking ? '开启中…' : '去处理'}</span>
              </button>`
        }
        <button type="button" class="ibx-btn is-sm is-indigo" data-ibx-act="investigate" ${investigating ? 'disabled' : ''} title="派发后台子代理深度排查日志与配置">
          ${ico(investigating ? 'refresh' : 'bot', 13, investigating ? 'ibx-spin' : '')}
          <span>${investigating ? '派发中…' : '派子代理'}</span>
        </button>
        ${
          item.panelRoute
            ? `<button type="button" class="ibx-btn is-sm is-soft" data-ibx-act="open-panel-route">
                <span>${esc(item.panelRoute.label || '前往原面板 ↗')}</span>
              </button>`
            : ''
        }
        <span class="ibx-detail-toolbar-spacer"></span>
        ${
          active
            ? `<button type="button" class="ibx-btn is-sm is-ghost" data-ibx-read-act="${unread ? 'read' : 'mark_unread'}" ${busy ? 'disabled' : ''} title="${unread ? '标为已读' : '标为未读'}">
                ${ico(unread ? 'mail-open' : 'mail', 13)} <span>${unread ? '标为已读' : '标为未读'}</span>
              </button>`
            : ''
        }
        ${
          active
            ? completeBlocked
              ? `<button type="button" class="ibx-btn is-sm is-ok" data-ibx-detail-act="done" disabled title="${esc(blockReason)}">
                  ${ico('clock', 13)} <span>会话执行中</span>
                </button>`
              : `<button type="button" class="ibx-btn is-sm is-ok" data-ibx-detail-act="done" ${busy ? 'disabled' : ''} title="${hasActiveSession ? '完成后自动归档关联的小黑会话' : '标记已完成 (E)'}">
                  ${ico('check', 13)} <span>${hasActiveSession ? '完成并归档会话' : '已完成'}</span>
                </button>`
            : `<button type="button" class="ibx-btn is-sm" data-ibx-detail-act="reopen" ${busy ? 'disabled' : ''}>
                ${ico('undo', 13)} <span>恢复</span>
              </button>`
        }
        ${
          active
            ? `<button type="button" class="ibx-btn is-sm is-danger-subtle" data-ibx-detail-act="dismissed" ${busy ? 'disabled' : ''} title="忽略此动态 (X)">
                ${ico('x', 13)} <span>忽略</span>
              </button>`
            : ''
        }
      `;

    const linkedSessionBannerHtml =
      inProgress || linkedRoomId
        ? `
          <div class="ibx-task-banner${sessionBusy ? ' is-busy' : linkedSession?.archived ? ' is-archived' : ''}">
            <div class="ibx-task-banner-info">
              <span class="ibx-dot ${sessionBusy ? 'is-running' : linkedSession?.archived ? 'is-done' : 'is-action'}"></span>
              <div class="ibx-task-banner-copy">
                <span class="ibx-task-banner-title">
                  ${
                    sessionBusy
                      ? '小黑正在追踪会话中执行处理'
                      : linkedSession?.archived
                        ? '关联的小黑追踪会话已自动归档'
                        : '已转为任务 · 小黑追踪会话就绪'
                  }
                </span>
                <span class="ibx-task-banner-sub">
                  ${
                    sessionBusy
                      ? esc(blockReason)
                      : linkedSession?.archived
                        ? '可随时回看完整处理记录'
                        : '会话空闲，完成后点击「完成并归档会话」自动收尾'
                  }
                </span>
              </div>
            </div>
            ${
              linkedRoomId
                ? `<button type="button" class="ibx-btn is-xs ${sessionBusy ? 'is-primary' : 'is-soft'}" data-ibx-open-room="${esc(linkedRoomId)}">
                    <span>${linkedSession?.archived ? '查看归档 ↗' : '全屏查看会话 ↗'}</span>
                  </button>`
                : ''
            }
          </div>
        `
        : '';

    detailTopEl.innerHTML = `
      <div class="ibx-detail-toolbar">${toolbarHtml}</div>
      ${linkedSessionBannerHtml}
    `;

    /* ---- 2. Build Upper Reader Content (with Noise Cleanup) ---- */
    const rawMetrics = Array.isArray(item.dotReport?.metrics) ? item.dotReport.metrics : [];
    const rawFacts = Array.isArray(item.dotReport?.facts) ? item.dotReport.facts : [];
    const rawRecords =
      Array.isArray(item.dotReport?.rawRecords) && item.dotReport.rawRecords.length
        ? item.dotReport.rawRecords
        : Array.isArray(item.rawRecords) && item.rawRecords.length
          ? item.rawRecords
          : Array.isArray(item.dotReport?.rawLogs) && item.dotReport.rawLogs.length
            ? item.dotReport.rawLogs
            : [];
    const effectiveOccurrenceCount = Math.max(
      Number(item.occurrenceCount) || 0,
      Number(item.count) || 0,
      Number(item.dotReport?.occurrenceCount) || 0,
      1
    );
    const hasMultiOccurrences = effectiveOccurrenceCount > 1 || rawRecords.length > 1;
    const mailFactSkipRe = /^(?:发件人|发件来源|邮件主题|主题|接收时间|收件时间|发生时间|信息来源|触发原因)$/i;
    const countMetricRe = /^(?:记录条数|触发频次|记录数|累计次数)$/i;
    const singleCountValRe = /^(?:共\s*)?1\s*[条次]?$/;
    const metrics = (
      rawMetrics.length
        ? rawMetrics
        : rawFacts.map((f) => ({ label: f?.label || '字段', value: f?.value ?? '—' }))
    ).filter((m) => {
      if (!m) return false;
      const lbl = String(m.label || m.key || '').trim();
      const val = String(m.value ?? '').trim();
      if (isMail && mailFactSkipRe.test(lbl)) return false;
      if (countMetricRe.test(lbl) && (!hasMultiOccurrences || singleCountValRe.test(val))) {
        return false;
      }
      return true;
    });

    const rawSections =
      Array.isArray(item.dotReport?.sections) && item.dotReport.sections.length
        ? item.dotReport.sections
        : Array.isArray(item.sections) && item.sections.length
          ? item.sections
          : [];
    const rawDigestItems = Array.isArray(item.dotReport?.items) ? item.dotReport.items : [];

    const heroTitle = isMail ? mailDetail.subject : item.dotReport?.title || item.title;
    const summaryText = isMail
      ? mailDetail.explanation
      : item.dotReport?.headline || item.dotReport?.summary || item.summary || '';

    const metricsHtml = metrics.length
      ? `
        <div class="ibx-metrics-grid">
          ${metrics
            .map((m) => {
              const toneCls = ['danger', 'warn', 'ok', 'accent'].includes(m.tone) ? ` is-${m.tone}` : '';
              return `
                <div class="ibx-metric-tile${toneCls}">
                  <span class="ibx-metric-label">${esc(m.label || m.key || '信息')}</span>
                  <span class="ibx-metric-val">${esc(m.value ?? '—')}</span>
                </div>
              `;
            })
            .join('')}
        </div>
      `
      : '';

    const sectionSeenKeys = new Set();
    const validSections = rawSections.filter((sec) => {
      if (!sec || typeof sec !== 'object') return false;
      const hasBody = Boolean(String(sec.content || sec.summary || '').trim());
      const hasItems = Array.isArray(sec.items) && sec.items.length > 0;
      return hasBody || hasItems;
    });

    const sectionsHtml = validSections.length
      ? `
        <div class="ibx-card">
          ${validSections
            .map((sec) => {
              const secTitle = String(sec.title || sec.heading || sec.name || '').trim();
              const secItems = Array.isArray(sec.items) ? sec.items : [];
              const secBody = String(sec.content || sec.summary || '').trim();
              if (secBody) sectionSeenKeys.add(normalizeDedupKey(secBody));
              for (const si of secItems) {
                if (typeof si === 'string') {
                  sectionSeenKeys.add(normalizeDedupKey(si));
                } else if (si && typeof si === 'object') {
                  const t = si.title || si.label || si.name || '';
                  const d = si.summary || si.detail || si.text || '';
                  if (t) sectionSeenKeys.add(normalizeDedupKey(t));
                  if (d) sectionSeenKeys.add(normalizeDedupKey(d));
                  if (t || d) sectionSeenKeys.add(normalizeDedupKey(`${t} ${d}`));
                }
              }
              return `
                <div class="ibx-detail-sec">
                  ${
                    secTitle
                      ? `<div class="ibx-detail-sec-title">
                          <span>${esc(secTitle)}</span>
                          ${secItems.length ? `<span class="ibx-pill">${esc(secItems.length)}</span>` : ''}
                        </div>`
                      : ''
                  }
                  ${secBody ? `<div class="ibx-detail-sec-body">${renderMarkdownLite(secBody)}</div>` : ''}
                  ${
                    secItems.length
                      ? `<div class="ibx-subitems">
                          ${secItems
                            .map((si) => {
                              const siTitle = typeof si === 'string' ? si : si.title || si.label || si.name || '条目';
                              const siDesc = typeof si === 'string' ? '' : si.summary || si.detail || si.text || si.value || '';
                              const siMeta = typeof si === 'string' ? '' : si.timeRangeLocal || si.occurredAtLocal || si.time || '';
                              return `
                                <div class="ibx-subitem-card">
                                  <div class="ibx-subitem-top">
                                    <span class="ibx-subitem-title">${esc(siTitle)}</span>
                                    ${siMeta ? `<span class="ibx-row-time">${esc(siMeta)}</span>` : ''}
                                  </div>
                                  ${siDesc && normalizeDedupKey(siDesc) !== normalizeDedupKey(siTitle) ? `<div class="ibx-subitem-desc">${esc(siDesc)}</div>` : ''}
                                </div>
                              `;
                            })
                            .join('')}
                        </div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      `
      : '';

    const heroTitleKey = normalizeDedupKey(heroTitle);
    const heroSummaryKey = normalizeDedupKey(summaryText);
    const dedupedDigestItems = rawDigestItems.filter((sub) => {
      if (!sub) return false;
      const subTitle = typeof sub === 'string' ? sub : sub.title || sub.name || sub.label || '';
      const subDesc = typeof sub === 'string' ? '' : sub.summary || sub.detail || sub.value || sub.description || '';
      const tKey = normalizeDedupKey(subTitle);
      const dKey = normalizeDedupKey(subDesc);
      const combKey = normalizeDedupKey(`${subTitle} ${subDesc}`);
      if (sectionSeenKeys.size > 0) {
        if ((tKey && sectionSeenKeys.has(tKey)) || (combKey && sectionSeenKeys.has(combKey))) {
          return false;
        }
      }
      if (rawDigestItems.length === 1 && !validSections.length) {
        const sameTitle = !tKey || tKey === heroTitleKey || heroTitleKey.includes(tKey);
        const sameDesc = !dKey || dKey === heroSummaryKey || heroSummaryKey.includes(dKey) || dKey === heroTitleKey;
        if (sameTitle && sameDesc) return false;
      }
      return true;
    });

    const digestItemsHtml = dedupedDigestItems.length
      ? `
        <div class="ibx-card">
          <div class="ibx-card-head">
            <div class="ibx-card-title">${ico('file', 14)} <span>关联条目</span></div>
            <span class="ibx-pill">${esc(dedupedDigestItems.length)} 项</span>
          </div>
          <div class="ibx-subitems">
            ${dedupedDigestItems
              .map((sub) => {
                const subTitle = typeof sub === 'string' ? sub : sub.title || sub.name || sub.label || '条目';
                const subDesc = typeof sub === 'string' ? '' : sub.summary || sub.detail || sub.value || sub.description || '';
                const subMeta = typeof sub === 'string' ? '' : sub.timeRangeLocal || sub.occurredAtLocal || sub.time || sub.timestamp || sub.status || '';
                return `
                  <div class="ibx-subitem-card">
                    <div class="ibx-subitem-top">
                      <span class="ibx-subitem-title">${esc(subTitle)}</span>
                      ${subMeta ? `<span class="ibx-row-time">${esc(subMeta)}</span>` : ''}
                    </div>
                    ${subDesc && normalizeDedupKey(subDesc) !== normalizeDedupKey(subTitle) ? `<div class="ibx-subitem-desc">${esc(subDesc)}</div>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `
      : '';

    const proposalHtml = item.proposal ? renderProposalCardHtml(item) : '';

    const investigationsHtml = item.investigations.length
      ? `
        <div class="ibx-card">
          <div class="ibx-card-head">
            <div class="ibx-card-title">${ico('bot', 14)} <span>关联子代理排查</span></div>
            <span class="ibx-pill">${esc(item.investigations.length)} 项</span>
          </div>
          <div class="ibx-inv-list">
            ${item.investigations
              .map((inv) => {
                const stCls =
                  inv.state === 'running'
                    ? 'is-running'
                    : inv.state === 'failed'
                      ? 'is-critical'
                      : 'is-done';
                const stText =
                  inv.state === 'running' ? '排查中' : inv.state === 'failed' ? '失败' : '已完成';
                return `
                  <div class="ibx-inv-row">
                    <div class="ibx-inv-info">
                      <span class="ibx-dot ${stCls}"></span>
                      <div style="min-width:0;">
                        <div class="ibx-inv-name">${esc(inv.name || '子代理排查')} <span class="ibx-pill" style="height:18px;font-size:10px;margin-left:4px;">${esc(stText)}</span></div>
                        ${inv.summary ? `<div class="ibx-inv-summary">${esc(inv.summary)}</div>` : ''}
                        ${inv.updatedAt ? `<div class="ibx-row-time" style="margin-top:2px;">${esc(fmtRelative(inv.updatedAt))}</div>` : ''}
                      </div>
                    </div>
                    ${
                      inv.roomId
                        ? `<button type="button" class="ibx-btn is-xs is-soft" data-ibx-open-room="${esc(inv.roomId)}">
                            <span>查看子代理</span> ${ico('external', 11)}
                          </button>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `
      : '';

    const rawRecordsHtml = rawRecords.length
      ? `
        <details class="ibx-raw-details">
          <summary class="ibx-raw-summary">
            <span>原始记录 · ${esc(rawRecords.length)} 条</span>
            ${ico('chevron-down', 14)}
          </summary>
          <div class="ibx-raw-body">
            <div style="display:flex;justify-content:flex-end;">
              <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-act="copy-raw">${ico('copy', 11)} 复制 JSON</button>
            </div>
            <pre class="ibx-raw-pre">${esc(JSON.stringify(rawRecords, null, 2))}</pre>
          </div>
        </details>
      `
      : '';

    let readerContentHtml = '';
    if (isMail && mailDetail) {
      const sp = mailDetail.senderProfile;
      const stateBadge = !active
        ? `<span class="ibx-pill is-ok">已归档</span>`
        : unread
          ? `<span class="ibx-pill is-accent">未读</span>`
          : `<span class="ibx-pill">已读</span>`;

      readerContentHtml = `
        <article class="ibx-mail-reader">
          <div class="ibx-mail-subject-row">
            <h3 class="ibx-mail-subject">${esc(mailDetail.subject)}</h3>
            <div class="ibx-mail-subject-pills">
              <span class="ibx-src-badge src-gmail">邮件</span>
              ${autoReceiptMeta ? `<span class="ibx-auto-pill ${esc(autoReceiptMeta.pillCls)}" title="${esc(autoReceiptMeta.title)}">${esc(autoReceiptMeta.pillText)}</span>` : ''}
              ${stateBadge}
              ${mailDetail.reason ? `<span class="ibx-pill is-indigo" title="命中关注规则">${ico('sparkles', 10)} ${esc(mailDetail.reason)}</span>` : ''}
            </div>
          </div>

          <div class="ibx-mail-sender-bar">
            <div class="ibx-sender-avatar ${esc(sp.toneCls)}" aria-hidden="true">${esc(sp.initial)}</div>
            <div class="ibx-sender-meta">
              <div class="ibx-sender-name">${esc(sp.displayName)}</div>
              ${sp.email && sp.email !== sp.displayName ? `<div class="ibx-sender-addr">${esc(sp.email)}</div>` : ''}
            </div>
            <div class="ibx-mail-time" title="${esc(mailDetail.receivedAt)}">
              ${esc(fmtRelative(item.createdAt || item.updatedAt))}
              ${mailDetail.receivedAt ? `<span class="ibx-mail-time-exact">${esc(mailDetail.receivedAt)}</span>` : ''}
            </div>
          </div>

          ${autoReceiptCardHtml}

          <div class="ibx-summary-callout">
            <div class="ibx-summary-callout-label">${ico('sparkles', 12)} <span>发生了什么</span></div>
            <div class="ibx-summary-callout-body">${renderMarkdownLite(mailDetail.explanation)}</div>
          </div>

          ${
            mailDetail.snippet
              ? `<div class="ibx-mail-excerpt">
                  <div class="ibx-mail-excerpt-head">邮件正文摘录</div>
                  <div class="ibx-mail-excerpt-body">${renderMarkdownLite(mailDetail.snippet)}</div>
                </div>`
              : ''
          }

          ${proposalHtml}
          ${metricsHtml}
          ${sectionsHtml}
          ${digestItemsHtml}
          ${investigationsHtml}
        </article>
      `;
    } else {
      const stateBadge = !active
        ? `<span class="ibx-pill is-ok">已归档</span>`
        : unread
          ? `<span class="ibx-pill is-accent">未读</span>`
          : '';
      readerContentHtml = `
        <article class="ibx-event-reader">
          <div class="ibx-event-meta-top">
            <div class="ibx-detail-badges">
              <span class="ibx-pill is-${esc(sev && item.severity === 'critical' ? 'danger' : triage.tone)}">
                <span class="ibx-dot ${unreadDotClass(item)}" style="width:6px;height:6px;box-shadow:none;"></span>
                ${esc(triage.label)}
              </span>
              <span class="ibx-src-badge ${esc(srcMeta.cls)}">${esc(srcMeta.label)}</span>
              ${autoReceiptMeta ? `<span class="ibx-auto-pill ${esc(autoReceiptMeta.pillCls)}" title="${esc(autoReceiptMeta.title)}">${esc(autoReceiptMeta.pillText)}</span>` : ''}
              ${kindLabel && kindLabel !== srcMeta.label ? `<span class="ibx-pill">${esc(kindLabel)}</span>` : ''}
              ${item.count > 1 ? `<span class="ibx-pill is-warn">合并 ×${esc(item.count)}</span>` : ''}
              ${stateBadge}
            </div>
            <span class="ibx-detail-time" title="${esc(fmtDate(item.updatedAt || item.createdAt))}">
              ${esc(fmtDate(item.updatedAt || item.createdAt))} · ${esc(fmtRelative(item.updatedAt || item.createdAt))}
            </span>
          </div>

          <div class="ibx-hero-block">
            <h3 class="ibx-hero-title">${esc(heroTitle)}</h3>
            ${item.dotReport?.subtitle ? `<div class="ibx-hero-sub">${esc(item.dotReport.subtitle)}</div>` : ''}
          </div>

          ${autoReceiptCardHtml}

          ${
            summaryText
              ? `<div class="ibx-summary-callout">
                  <div class="ibx-summary-callout-label">${ico('sparkles', 12)} <span>发生了什么</span></div>
                  <div class="ibx-summary-callout-body">${renderMarkdownLite(summaryText)}</div>
                </div>`
              : ''
          }

          ${metricsHtml}
          ${proposalHtml}
          ${sectionsHtml}
          ${digestItemsHtml}
          ${investigationsHtml}
          ${rawRecordsHtml}
        </article>
      `;
    }

    /* ---- 3. Unified Main Group Card (Tab 1: Detail | Tab 2: 小黑对话) ---- */
    const threadMsgs = Array.isArray(item.thread) ? item.thread : [];
    const hasLinkedRoom = Boolean(linkedRoomId && linkedSession?.exists !== false);
    const visibleRoomMsgs = hasLinkedRoom ? getVisibleLinkedRoomMessages(linkedRoomId) : [];
    const linkedRoomInFlight = hasLinkedRoom ? hasLinkedRoomInFlight(linkedRoomId, item) : false;
    const sendingToLinkedRoom = state.sendingLinkedRoomKeys.has(item.key);
    const totalTurns = hasLinkedRoom
      ? state.linkedRoomMessages.has(linkedRoomId)
        ? visibleRoomMsgs.length
        : threadMsgs.length
      : threadMsgs.length;
    const hasConversation = hasItemConversation(item);
    const activeDetailTab = state.detailTab === 'chat' ? 'chat' : 'detail';
    const detailTabLabel = isMail ? '邮件原文' : '事件详情';
    const ctxSenderText = isMail
      ? mailDetail?.senderProfile?.displayName || mailDetail?.sender || '邮件'
      : srcMeta.label;
    const ctxRelTime = fmtRelative(item.updatedAt || item.createdAt);
    const chatLivePulse = asking || sendingToLinkedRoom || linkedRoomInFlight || sessionBusy;

    groupHeadEl.innerHTML = `
      <div class="ibx-group-tabs" role="tablist" aria-label="切换原文与小黑对话">
        <button
          type="button"
          class="ibx-group-tab${activeDetailTab === 'detail' ? ' is-active' : ''}"
          role="tab"
          aria-selected="${activeDetailTab === 'detail' ? 'true' : 'false'}"
          data-ibx-detail-tab="detail"
        >
          ${ico(isMail ? 'mail-open' : 'file', 13)}
          <span>${esc(detailTabLabel)}</span>
        </button>
        <button
          type="button"
          class="ibx-group-tab${activeDetailTab === 'chat' ? ' is-active' : ''}"
          role="tab"
          aria-selected="${activeDetailTab === 'chat' ? 'true' : 'false'}"
          data-ibx-detail-tab="chat"
        >
          <span class="ibx-chat-spark" aria-hidden="true">✦</span>
          <span>小黑对话</span>
          ${
            chatLivePulse
              ? '<span class="ibx-tab-pulse" title="小黑执行中"></span>'
              : totalTurns > 0
                ? `<span class="ibx-group-tab-cnt">${esc(totalTurns)}</span>`
                : ''
          }
        </button>
      </div>
      <div class="ibx-group-ctx" title="${esc(heroTitle)}">
        <span class="ibx-group-ctx-primary">${esc(ctxSenderText)}</span>
        ${ctxRelTime ? `<span class="ibx-group-ctx-sep" aria-hidden="true">·</span><span class="ibx-group-ctx-time">${esc(ctxRelTime)}</span>` : ''}
      </div>
    `;

    if (activeDetailTab === 'detail') {
      groupBodyEl.classList.remove('is-chat-tab');
      groupBodyEl.innerHTML = readerContentHtml;
    } else {
      groupBodyEl.classList.add('is-chat-tab');

      // Lazy-fetch linked tracking session messages when viewing chat tab
      if (hasLinkedRoom) {
        const fetchedAt = state.linkedRoomFetchedAt.get(linkedRoomId) || 0;
        const stale = !state.linkedRoomMessages.has(linkedRoomId) || Date.now() - fetchedAt > LINKED_ROOM_STALE_MS;
        if (stale && !state.linkedRoomLoading.has(linkedRoomId) && !state.linkedRoomErrors.has(linkedRoomId)) {
          loadLinkedRoomMessages(linkedRoomId, {
            silent: state.linkedRoomMessages.has(linkedRoomId),
            force: true,
          });
        }
      }

      const chatBodyContentHtml = hasLinkedRoom
        ? renderLinkedRoomMessagesHtml(item, linkedRoomId)
        : hasConversation
          ? `
            <div class="ibx-thread-list">
              ${threadMsgs
                .map((m) => {
                  const isUser = m.role === 'user';
                  return `
                    <div class="ibx-msg ${isUser ? 'is-user' : 'is-assistant'}">
                      ${
                        isUser
                          ? `
                            <div class="ibx-msg-col">
                              <div class="ibx-msg-meta">
                                <span>杰</span>
                                ${m.createdAt ? `<span>${esc(fmtRelative(m.createdAt))}</span>` : ''}
                              </div>
                              <div class="ibx-msg-bubble">${esc(m.content)}</div>
                            </div>
                          `
                          : `
                            <div class="ibx-bot-avatar" aria-hidden="true">黑</div>
                            <div class="ibx-msg-col">
                              <div class="ibx-msg-meta">
                                <span>小黑</span>
                                ${m.modelUsed ? `<span class="ibx-msg-model">${esc(m.modelUsed)}</span>` : ''}
                                ${m.createdAt ? `<span>${esc(fmtRelative(m.createdAt))}</span>` : ''}
                              </div>
                              <div class="ibx-msg-bubble">${renderMarkdownLite(m.content)}</div>
                            </div>
                          `
                      }
                    </div>
                  `;
                })
                .join('')}
              ${
                asking && optimisticPrompt
                  ? `
                <div class="ibx-msg is-user">
                  <div class="ibx-msg-col">
                    <div class="ibx-msg-meta"><span>杰</span><span>刚刚</span></div>
                    <div class="ibx-msg-bubble">${esc(optimisticPrompt)}</div>
                  </div>
                </div>
                <div class="ibx-msg is-assistant">
                  <div class="ibx-bot-avatar is-thinking" aria-hidden="true">黑</div>
                  <div class="ibx-msg-col">
                    <div class="ibx-msg-meta"><span>小黑</span></div>
                    <div class="ibx-msg-bubble is-thinking-only">
                      <div class="ibx-thinking-timeline">
                        <div class="ibx-thinking-head">
                          <span class="ibx-thinking-spark" aria-hidden="true">✦</span>
                          <span class="ibx-thinking-label">正在思考…</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              `
                  : ''
              }
            </div>
          `
          : `
            <div class="ibx-chat-empty-minimal">
              <span class="ibx-chat-spark" aria-hidden="true">✦</span>
              <span>尚未发起对话，可直接点下方建议卡片或在底部输入追问。</span>
            </div>
          `;

      const curPermMode = hasLinkedRoom ? getRoomPermissionMode(linkedRoomId, item) : 'full_access';
      const permBusy = hasLinkedRoom && state.permissionBusyRooms.has(linkedRoomId);
      const ctxStripRightHtml = hasLinkedRoom
        ? `
          <div class="ibx-chat-ctx-right">
            <span class="ibx-chat-sync-badge${linkedRoomInFlight || sessionBusy ? ' is-live' : ''}">
              ${
                linkedSession?.archived
                  ? '已归档会话'
                  : linkedRoomInFlight || sessionBusy
                    ? '<span class="ibx-micro-pulse" aria-hidden="true"></span>实时同步中'
                    : '追踪会话已同步'
              }
            </span>
            <button
              type="button"
              class="ibx-perm-pill ${curPermMode === 'sandbox' ? 'is-sandbox' : 'is-full'}"
              data-ibx-toggle-perm="${esc(linkedRoomId)}"
              title="${curPermMode === 'sandbox' ? '当前为沙箱只读模式，点击切换为完全权限' : '当前为完全权限模式，点击切换为沙箱只读'}"
              ${permBusy ? 'disabled' : ''}
            >
              ${ico(curPermMode === 'sandbox' ? 'lock' : 'unlock', 11)}
              <span>${curPermMode === 'sandbox' ? '沙箱' : '完全权限'}</span>
            </button>
            <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-open-room="${esc(linkedRoomId)}">
              <span>全屏查看 ↗</span>
            </button>
          </div>
        `
        : `<span class="ibx-chat-ctx-note">独立收件追踪会话 · 不污染小黑主会话</span>`;

      groupBodyEl.innerHTML = `
        <div class="ibx-chat-pane-inner">
          <div class="ibx-chat-ctx-strip">
            <span class="ibx-chat-ctx-topic" title="${esc(heroTitle)}">围绕：<strong>${esc(heroTitle)}</strong></span>
            ${ctxStripRightHtml}
          </div>
          ${chatBodyContentHtml}
        </div>
      `;
    }

    /* ---- 4. Independent Compact 「✦ 小黑 · 下一步建议」 Glass Card ---- */
    const nextActions = resolveNextActions(item);
    const hasAiAction = nextActions.some((a) => a.source === 'ai');
    const overrideKey = `${item.key}:${activeDetailTab}`;
    const defaultCollapsed = activeDetailTab === 'chat' && hasConversation;
    const isSuggestCollapsed = state.suggestCollapsedOverrides.has(overrideKey)
      ? Boolean(state.suggestCollapsedOverrides.get(overrideKey))
      : defaultCollapsed;
    const executingActId = state.executingActionMap.get(item.key) || '';
    const suggestBusy = Boolean(executingActId) || forking || asking;

    if (!nextActions.length) {
      suggestCardEl.style.display = 'none';
      suggestCardEl.innerHTML = '';
    } else {
      suggestCardEl.style.display = '';
      suggestCardEl.classList.toggle('is-collapsed', isSuggestCollapsed);

      if (isSuggestCollapsed) {
        suggestCardEl.innerHTML = `
          <div class="ibx-suggest-compact-bar">
            <div class="ibx-suggest-compact-label">
              <span class="ibx-suggest-spark-badge" aria-hidden="true">${ico('sparkles', 11)}</span>
              <span>下一步</span>
            </div>
            <div class="ibx-suggest-mini-pills">
              ${nextActions
                .map((act) => {
                  const isTask = act.mode === 'task';
                  const isRunningThis = executingActId === act.id;
                  return `
                    <button
                      type="button"
                      class="ibx-suggest-mini-pill ${isTask ? 'is-task' : 'is-ask'}${isRunningThis ? ' is-loading' : ''}"
                      data-ibx-suggest-id="${esc(act.id)}"
                      title="${esc(act.reason || act.title)}"
                      ${suggestBusy ? 'disabled' : ''}
                    >
                      ${ico(isRunningThis ? 'refresh' : act.icon, 11, isRunningThis ? 'ibx-spin' : '')}
                      <span>${esc(act.title)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
            <button
              type="button"
              class="ibx-suggest-toggle-btn"
              data-ibx-act="toggle-suggest"
              title="展开详细建议卡片"
            >
              <span>展开</span>
              ${ico('chevron-up', 12)}
            </button>
          </div>
        `;
      } else {
        suggestCardEl.innerHTML = `
          <div class="ibx-suggest-head">
            <div class="ibx-suggest-head-left">
              <span class="ibx-suggest-spark-badge" aria-hidden="true">${ico('sparkles', 12)}</span>
              <span class="ibx-suggest-head-title">小黑 · 下一步建议</span>
              ${hasAiAction ? '<span class="ibx-ai-badge">AI 定制</span>' : ''}
            </div>
            <div class="ibx-suggest-head-right">
              <span class="ibx-suggest-head-hint">点选后直接在右侧推进 · 需要全屏时点顶部「全屏查看 ↗」</span>
              <button
                type="button"
                class="ibx-suggest-toggle-btn"
                data-ibx-act="toggle-suggest"
                title="收起建议卡片"
              >
                <span>收起</span>
                ${ico('chevron-down', 12)}
              </button>
            </div>
          </div>
          <div class="ibx-suggest-grid">
            ${nextActions
              .map((act) => {
                const isTask = act.mode === 'task';
                const isRunningThis = executingActId === act.id;
                return `
                  <button
                    type="button"
                    class="ibx-suggest-card ${isTask ? 'is-task' : 'is-ask'}${isRunningThis ? ' is-loading' : ''}"
                    data-ibx-suggest-id="${esc(act.id)}"
                    ${suggestBusy ? 'disabled' : ''}
                  >
                    <div class="ibx-suggest-card-top">
                      <span class="ibx-suggest-ico ${isTask ? 'is-task' : 'is-ask'}" aria-hidden="true">
                        ${ico(isRunningThis ? 'refresh' : act.icon, 13, isRunningThis ? 'ibx-spin' : '')}
                      </span>
                      <span class="ibx-suggest-title">${esc(act.title)}</span>
                      <span class="ibx-suggest-mode-pill ${isTask ? 'is-task' : 'is-ask'}">
                        ${
                          isRunningThis
                            ? '启动中…'
                            : isTask
                              ? '原地推进'
                              : '原地速答'
                        }
                      </span>
                    </div>
                    ${act.reason ? `<div class="ibx-suggest-reason">${esc(act.reason)}</div>` : ''}
                  </button>
                `;
              })
              .join('')}
          </div>
        `;
      }
    }

    // 5. Pinned Bottom Composer Dock (preserve IME, focus & allow mid-flight steering!)
    const composerSending = sendingToLinkedRoom || forking;
    const composerLive = Boolean(hasActiveSession && (linkedRoomInFlight || sessionBusy));
    const pendingAtts = state.composerAttachments.get(item.key) || [];
    const attSig = pendingAtts.map((a) => a.id).join(',');
    const uploadingAtts = state.uploadingAttachmentKeys.has(item.key);
    const stoppingNow = Boolean(linkedRoomId && state.stoppingRoomIds.has(linkedRoomId));
    const activePop = state.composerPopover || '';
    const needFootRender =
      forceChatFoot ||
      state.lastRenderedChatFootKey !== item.key ||
      state.lastRenderedChatFootAsking !== composerSending ||
      state.lastRenderedChatFootHasLinkedRoom !== hasActiveSession ||
      state.lastRenderedChatFootLive !== composerLive ||
      state.lastRenderedChatFootAttSig !== attSig ||
      state.lastRenderedChatFootPopover !== activePop ||
      state.lastRenderedChatFootUploading !== uploadingAtts ||
      state.lastRenderedChatFootStopping !== stoppingNow;

    if (needFootRender) {
      const prevEl = chatFootEl.querySelector('#ibxAskInput');
      const prevSameItem = state.lastRenderedChatFootKey === item.key;
      const wasFocused = Boolean(
        prevSameItem &&
          prevEl &&
          (document.activeElement === prevEl ||
            prevEl._feishuComposer?.wrapEl?.contains?.(document.activeElement))
      );
      const prevSelStart = wasFocused && !prevEl._feishuComposer ? prevEl.selectionStart : null;
      const prevSelEnd = wasFocused && !prevEl._feishuComposer ? prevEl.selectionEnd : null;
      if (prevSameItem && prevEl && !composerSending) {
        const liveVal = prevEl.value || '';
        if (liveVal && !state.askDrafts.get(item.key)) {
          state.askDrafts.set(item.key, liveVal);
        }
      }
      if (prevEl?._feishuComposer?.destroy) {
        prevEl._feishuComposer.destroy();
      }

      state.lastRenderedChatFootKey = item.key;
      state.lastRenderedChatFootAsking = composerSending;
      state.lastRenderedChatFootHasLinkedRoom = hasActiveSession;
      state.lastRenderedChatFootLive = composerLive;
      state.lastRenderedChatFootAttSig = attSig;
      state.lastRenderedChatFootPopover = activePop;
      state.lastRenderedChatFootUploading = uploadingAtts;
      state.lastRenderedChatFootStopping = stoppingNow;
      askImeComposing = false;

      const draft = state.askDrafts.get(item.key) || '';
      const placeholder = composerLive
        ? '小黑正在执行中，可直接发送补充要求进行实时引导…（Enter 引导发送 / Shift+Enter 换行）'
        : hasActiveSession
          ? '继续发送指令、粘贴截图、拖拽文件或输入 /指令 @角色…（Enter 发送）'
          : '围绕本条收件向小黑发指令（自动开启独立追踪会话，支持粘贴截图 / 附件 / @角色）…';

      const attachTrayHtml = pendingAtts.length
        ? `
          <div class="ibx-composer-att-tray">
            ${pendingAtts
              .map((att) => {
                const isImg =
                  att.category === 'image' || String(att.mimeType || '').toLowerCase().startsWith('image/');
                const name = att.title || att.filename || '附件';
                return `
                  <div class="ibx-composer-att-chip${isImg ? ' is-img' : ''}" title="${esc(name)}">
                    ${
                      isImg && att.previewUrl
                        ? `<img class="ibx-composer-att-thumb" src="${esc(att.previewUrl)}" alt="${esc(name)}" />`
                        : `<span class="ibx-composer-att-ico">${ico('file', 12)}</span>`
                    }
                    <span class="ibx-composer-att-name">${esc(name)}</span>
                    <button
                      type="button"
                      class="ibx-composer-att-rm"
                      data-ibx-remove-att="${esc(att.id)}"
                      aria-label="移除附件"
                      title="移除"
                    >×</button>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        : '';

      const popoverHtml =
        activePop === 'directives'
          ? `
            <div class="ibx-composer-popover" role="menu" aria-label="快捷指令">
              <div class="ibx-composer-pop-head">快捷指令</div>
              ${COMPOSER_DIRECTIVES.map(
                (d) => `
                <button
                  type="button"
                  class="ibx-composer-pop-item"
                  data-ibx-insert-text="${esc(d.cmd)}"
                >
                  <code class="ibx-composer-pop-cmd">${esc(d.label)}</code>
                  <span class="ibx-composer-pop-desc">${esc(d.desc)}</span>
                </button>
              `
              ).join('')}
            </div>
          `
          : activePop === 'roles'
            ? `
              <div class="ibx-composer-popover" role="menu" aria-label="召唤专家角色">
                <div class="ibx-composer-pop-head">召唤专家角色</div>
                ${COMPOSER_ROLES.map(
                  (r) => `
                  <button
                    type="button"
                    class="ibx-composer-pop-item"
                    data-ibx-insert-text="${esc(r.mention)}"
                  >
                    <span class="ibx-composer-pop-role">${esc(r.label)}</span>
                    <span class="ibx-composer-pop-desc">${esc(r.desc)}</span>
                  </button>
                `
                ).join('')}
              </div>
            `
            : '';

      chatFootEl.innerHTML = `
        <form class="ibx-ask-form" id="ibxAskForm">
          ${popoverHtml}
          <div class="ibx-composer-card${composerLive ? ' is-live' : ''}" id="ibxComposerCard">
            ${attachTrayHtml}
            <textarea
              class="ibx-ask-textarea"
              id="ibxAskInput"
              rows="1"
              data-no-feishu-md
              placeholder="${esc(placeholder)}"
              autocomplete="off"
              spellcheck="false"
            >${esc(draft)}</textarea>
            <input type="file" id="ibxAskFileInput" multiple style="display:none;" />
            <div class="ibx-composer-bar">
              <div class="ibx-composer-tools">
                <button
                  type="button"
                  class="ibx-composer-tool-btn${uploadingAtts ? ' is-busy' : ''}"
                  data-ibx-composer-act="attach"
                  title="上传附件或图片（也支持 Ctrl+V 粘贴截图或拖拽文件）"
                  ${uploadingAtts ? 'disabled' : ''}
                >
                  ${ico(uploadingAtts ? 'refresh' : 'paperclip', 12, uploadingAtts ? 'ibx-spin' : '')}
                  <span>${uploadingAtts ? '上传中…' : '附件'}</span>
                </button>
                <button
                  type="button"
                  class="ibx-composer-tool-btn${activePop === 'directives' ? ' is-active' : ''}"
                  data-ibx-composer-act="toggle-directives"
                  title="插入常用斜杠指令"
                >
                  ${ico('zap', 12)}
                  <span>指令</span>
                </button>
                <button
                  type="button"
                  class="ibx-composer-tool-btn${activePop === 'roles' ? ' is-active' : ''}"
                  data-ibx-composer-act="toggle-roles"
                  title="点名召唤专家角色协助"
                >
                  ${ico('at', 12)}
                  <span>角色</span>
                </button>
                ${
                  composerLive
                    ? '<span class="ibx-composer-steer-hint"><span class="ibx-micro-pulse" aria-hidden="true"></span><span>执行中 · 可实时引导</span></span>'
                    : ''
                }
              </div>
              <div class="ibx-composer-actions">
                ${
                  composerLive && linkedRoomId
                    ? `
                      <button
                        type="button"
                        class="ibx-btn is-danger ibx-ask-stop"
                        data-ibx-composer-act="stop"
                        data-ibx-room="${esc(linkedRoomId)}"
                        title="立即中止正在运行的任务"
                        ${stoppingNow ? 'disabled' : ''}
                      >
                        ${ico(stoppingNow ? 'refresh' : 'square', 11, stoppingNow ? 'ibx-spin' : '')}
                        <span>${stoppingNow ? '停止中' : '停止'}</span>
                      </button>
                    `
                    : ''
                }
                <button
                  type="submit"
                  class="ibx-btn is-primary ibx-ask-send${composerLive ? ' is-steer' : ''}"
                  ${composerSending ? 'disabled' : ''}
                >
                  ${ico(composerSending ? 'refresh' : 'send', 13, composerSending ? 'ibx-spin' : '')}
                  <span>${composerSending ? '发送中' : composerLive ? '引导发送' : '发送'}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      `;

      const nextEl = chatFootEl.querySelector('#ibxAskInput');
      if (nextEl) {
        const mounted = mountFeishuChatComposerOnTextarea(nextEl, {
          variant: 'inbox',
          enterToSend: true,
          placeholder,
          onSend: () => submitAskInput(nextEl),
          onChange: (md) => {
            if (state.selectedKey) {
              state.askDrafts.set(state.selectedKey, md);
            }
          },
          onPasteFiles: (files) => {
            const imgFiles = files.filter((f) => String(f.type || '').startsWith('image/'));
            if (imgFiles.length > 0 && state.selectedKey) {
              uploadInboxComposerFiles(state.selectedKey, imgFiles);
              return true;
            }
            return false;
          },
        });
        if (wasFocused) {
          mounted?.focus({ atEnd: true });
        }
      }
    }
  }

  function renderDetail({ forceChatFoot = false, preserveChatFootInput = false, stickToBottom = false } = {}) {
    if (destroyed) return;
    const item = getSelectedItem();
    if (!item) {
      renderRightEmptyState();
      return;
    }

    const sameItem = state.lastRenderedChatFootKey === item.key;
    const sameTab = state.lastRenderedDetailTab === state.detailTab;
    const prevScroll = sameItem && sameTab && groupBodyEl ? groupBodyEl.scrollTop : 0;
    const wasNearBottom =
      sameItem &&
      sameTab &&
      state.detailTab === 'chat' &&
      groupBodyEl &&
      groupBodyEl.scrollHeight - groupBodyEl.scrollTop - groupBodyEl.clientHeight < 84;

    renderSelectedDetail(item, { forceChatFoot: forceChatFoot || !preserveChatFootInput });
    state.lastRenderedDetailTab = state.detailTab;

    if (groupBodyEl) {
      if (sameItem && sameTab) {
        if (stickToBottom || wasNearBottom) {
          groupBodyEl.scrollTop = groupBodyEl.scrollHeight;
        } else if (prevScroll > 0) {
          groupBodyEl.scrollTop = prevScroll;
        }
      } else if (state.detailTab === 'chat') {
        groupBodyEl.scrollTop = groupBodyEl.scrollHeight;
      } else {
        groupBodyEl.scrollTop = 0;
      }
    }
  }

  /* ---- Slide-Over Drawer Renderer ---- */

  function renderConcernFormHtml({ mode, draft, error = '', saving = false, concernId = '' }) {
    const isEdit = mode === 'edit';
    const modeKey = isEdit ? 'edit' : 'add';
    const attrField = isEdit ? 'data-ibx-ce' : 'data-ibx-ca';
    const isSource = isEdit ? Boolean(state.drawerEditSourceMode) : Boolean(state.drawerAddSourceMode);
    const criteriaText = String(draft?.criteria || '');
    const criteriaLen = criteriaText.length;
    const isCriteriaOver = criteriaLen > CONCERN_CRITERIA_MAX_LEN;
    const curCooldown = Math.round(Number(draft?.cooldownMinutes ?? 360)) || 360;
    const hasCooldownPreset = CONCERN_COOLDOWN_OPTIONS.some((opt) => opt.value === curCooldown);
    const cooldownOptions = hasCooldownPreset
      ? CONCERN_COOLDOWN_OPTIONS
      : [{ value: curCooldown, label: `${formatCooldownLabel(curCooldown)}（当前）` }, ...CONCERN_COOLDOWN_OPTIONS];

    return `
      <div class="ibx-concern-form${isEdit ? ' is-edit-mode' : ' is-add-mode'}">
        <div class="ibx-field">
          <label class="ibx-label">
            <span>规则名称</span>
            <span class="ibx-label-hint">2–60 字</span>
          </label>
          <input
            type="text"
            class="ibx-input"
            ${attrField}="title"
            value="${esc(draft?.title || '')}"
            placeholder="如：GitHub / GitLab CI 构建失败"
            maxlength="60"
          />
        </div>

        <div class="ibx-field">
          <div class="ibx-label ibx-label-md-head">
            <span>动态行为规则（Markdown）</span>
            <div class="ibx-md-head-right">
              <span class="ibx-md-char-count${isCriteriaOver ? ' is-over' : ''}" data-ibx-concern-char="${modeKey}">${criteriaLen} / ${CONCERN_CRITERIA_MAX_LEN} 字</span>
              <div class="ibx-md-mode-tabs" role="tablist" aria-label="规则编辑模式">
                <button
                  type="button"
                  class="ibx-md-mode-tab${!isSource ? ' is-active' : ''}"
                  role="tab"
                  aria-selected="${!isSource ? 'true' : 'false'}"
                  data-ibx-drawer-act="set-concern-md-mode"
                  data-mode="${modeKey}"
                  data-md-mode="rich"
                >富文本</button>
                <button
                  type="button"
                  class="ibx-md-mode-tab${isSource ? ' is-active' : ''}"
                  role="tab"
                  aria-selected="${isSource ? 'true' : 'false'}"
                  data-ibx-drawer-act="set-concern-md-mode"
                  data-mode="${modeKey}"
                  data-md-mode="source"
                >源码</button>
              </div>
            </div>
          </div>
          <div class="ibx-rich-editor-host" data-ibx-concern-rich-host="${modeKey}"${isSource ? ' style="display:none;"' : ''}></div>
          <textarea
            class="ibx-textarea ibx-concern-criteria-textarea"
            rows="7"
            ${attrField}="criteria"
            placeholder="支持 Markdown（### 标题、- 列表、**加粗**、\`代码\`），用自然语言说明要盯紧什么、忽略什么、遇到异常怎么提醒你…"
            maxlength="2500"${isSource ? '' : ' style="display:none;"'}
          >${esc(criteriaText)}</textarea>
        </div>

        <div class="ibx-field">
          <label class="ibx-label">
            <span>触发频率</span>
            <span class="ibx-label-hint">点选节奏，默认由小黑随事件自动触发</span>
          </label>
          <div class="ibx-chip-group" role="radiogroup" aria-label="触发频率">
            ${(() => {
              const curFreq = snapToUnifiedFrequency(draft?.checkIntervalMinutes ?? 0);
              return TRIGGER_FREQUENCY_OPTIONS
                .map(
                  (opt) => `
                <button
                  type="button"
                  class="ibx-chip-toggle${curFreq === opt.value ? ' is-selected' : ''}"
                  role="radio"
                  aria-checked="${curFreq === opt.value ? 'true' : 'false'}"
                  data-ibx-drawer-act="set-concern-freq"
                  data-mode="${isEdit ? 'edit' : 'add'}"
                  data-freq="${opt.value}"
                >${esc(opt.label)}</button>
              `
                )
                .join('');
            })()}
          </div>
        </div>

        <div class="ibx-field">
          <label class="ibx-label">
            <span>处理权限</span>
            <span class="ibx-label-hint">点选触发后的执行级别</span>
          </label>
          <div class="ibx-chip-group" role="radiogroup" aria-label="处理权限">
            ${CONCERN_NOTIFY_LEVELS.map((n) => {
              const selected = (draft?.notifyLevel || 'proactive_chat') === n.key;
              const isAuto = n.key === 'auto_execute';
              return `
                <button
                  type="button"
                  class="ibx-chip-toggle${selected ? ' is-selected' : ''}${isAuto ? ' is-auto' : ''}"
                  role="radio"
                  aria-checked="${selected ? 'true' : 'false'}"
                  data-ibx-drawer-act="set-concern-notify"
                  data-mode="${isEdit ? 'edit' : 'add'}"
                  data-notify="${esc(n.key)}"
                >${esc(n.label)}</button>
              `;
            }).join('')}
          </div>
        </div>

        <div class="ibx-autonomy-extra" data-ibx-autonomy-box="${isEdit ? 'edit' : 'add'}"${draft?.notifyLevel === 'auto_execute' ? '' : ' style="display:none;"'}>
          <div class="ibx-autonomy-guardrail">
            ${ico('shield', 13, 'ibx-autonomy-guardrail-ico')}
            <span>${esc(AUTONOMY_GUARDRAIL_COPY)}</span>
          </div>
          <label class="ibx-full-autonomy-toggle${draft?.fullAutonomy ? ' is-checked' : ''}" data-ibx-full-auto-card="${isEdit ? 'edit' : 'add'}">
            <span class="ibx-full-autonomy-head">
              <input
                type="checkbox"
                class="ibx-full-autonomy-check"
                ${attrField}="fullAutonomy"
                ${draft?.fullAutonomy ? 'checked' : ''}
              />
              <span class="ibx-full-autonomy-title">${esc(FULL_AUTONOMY_LABEL)}</span>
            </span>
            <span class="ibx-full-autonomy-hint" data-ibx-full-auto-hint="${isEdit ? 'edit' : 'add'}">${esc(draft?.fullAutonomy ? FULL_AUTONOMY_HINT_ON : FULL_AUTONOMY_HINT_OFF)}</span>
          </label>
          <div class="ibx-field">
            <label class="ibx-label">
              <span>每日免审上限</span>
              <span class="ibx-label-hint">1–50 次/天 · 熔断保护</span>
            </label>
            <input
              type="number"
              class="ibx-input"
              min="1"
              max="50"
              step="1"
              ${attrField}="maxAutoRunsPerDay"
              value="${esc(draft?.maxAutoRunsPerDay ?? 10)}"
            />
          </div>
        </div>

        <div class="ibx-grid-2">
          <div class="ibx-field">
            <label class="ibx-label">优先级</label>
            <select class="ibx-select" ${attrField}="priority">
              <option value="high"${draft?.priority === 'high' ? ' selected' : ''}>高优</option>
              <option value="normal"${(draft?.priority || 'normal') === 'normal' ? ' selected' : ''}>普通</option>
              <option value="low"${draft?.priority === 'low' ? ' selected' : ''}>低</option>
            </select>
          </div>
          <div class="ibx-field">
            <label class="ibx-label">冷却时间</label>
            <select class="ibx-select" ${attrField}="cooldownMinutes">
              ${cooldownOptions
                .map(
                  (opt) =>
                    `<option value="${opt.value}"${curCooldown === opt.value ? ' selected' : ''}>${esc(opt.label)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        ${error ? `<div class="ibx-form-error" role="alert">${esc(error)}</div>` : ''}

        <div class="ibx-concern-form-actions">
          ${
            isEdit
              ? `
                <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-drawer-act="cancel-edit-concern" ${saving ? 'disabled' : ''}>取消</button>
                <button type="button" class="ibx-btn is-xs is-primary" data-ibx-drawer-act="save-edit-concern" data-id="${esc(concernId)}" ${saving ? 'disabled' : ''}>
                  ${ico(saving ? 'refresh' : 'check', 12, saving ? 'ibx-spin' : '')}
                  <span>${saving ? '保存中…' : '保存修改'}</span>
                </button>
              `
              : `
                <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-drawer-act="close-add" ${saving ? 'disabled' : ''}>取消</button>
                <button type="button" class="ibx-btn is-xs is-primary" data-ibx-drawer-act="submit-add" ${saving ? 'disabled' : ''}>
                  ${ico(saving ? 'refresh' : 'check', 12, saving ? 'ibx-spin' : '')}
                  <span>${saving ? '保存中…' : '添加规则'}</span>
                </button>
              `
          }
        </div>
      </div>
    `;
  }

  function renderDrawer({ preserveScroll = true } = {}) {
    if (destroyed) return;
    destroyDrawerConcernEditors();
    if (!state.drawerOpen) {
      drawerHostEl.innerHTML = '';
      return;
    }

    const prevScrollTop = preserveScroll
      ? drawerHostEl.querySelector('.ibx-drawer-body')?.scrollTop || 0
      : 0;

    const cfg = state.drawerConfig;
    const sources = cfg.sources || { chat: true, gmail: true, infra: true, ledger: true, notes: true };
    const enabledSourceCount = ['gmail', 'infra', 'ledger', 'notes'].filter((k) => Boolean(sources[k])).length;
    const activeConcernCount = state.drawerConcerns.filter((c) => c.enabled).length;

    const hasPollPreset = GMAIL_POLL_OPTIONS.some((opt) => opt.value === cfg.gmailPollMinutes);
    const pollOptions = hasPollPreset
      ? GMAIL_POLL_OPTIONS
      : [{ value: cfg.gmailPollMinutes, label: `${cfg.gmailPollMinutes} 分钟（当前）` }, ...GMAIL_POLL_OPTIONS];

    const presetStripHtml = `
      <div class="ibx-preset-strip">
        <div class="ibx-preset-strip-label">快捷模板（点选预填，可微调后保存）</div>
        <div class="ibx-chip-group">
          ${CONCERN_QUICK_PRESETS.map(
            (p) =>
              `<button type="button" class="ibx-chip-toggle ibx-preset-chip" data-ibx-drawer-act="apply-concern-preset" data-preset-id="${esc(p.id)}">${esc(p.chipLabel)}</button>`
          ).join('')}
        </div>
      </div>
    `;

    const addFormHtml = state.drawerAddOpen
      ? `
        <div class="ibx-concern-add-wrap">
          ${presetStripHtml}
          ${renderConcernFormHtml({
            mode: 'add',
            draft: state.drawerAddDraft,
            error: state.drawerAddError,
            saving: state.drawerSavingConcern,
          })}
        </div>
      `
      : '';

    const concernsListHtml = state.drawerConcerns.length
      ? `
        <div class="ibx-concern-list">
          ${state.drawerConcerns
            .map((c) => {
              const busy = state.drawerBusyConcernIds.has(c.id);
              const confirming = state.drawerConfirmDelId === c.id;
              const isEditing = state.drawerEditingConcernId === c.id;
              const prioMeta = CONCERN_PRIORITY_META[c.priority] || CONCERN_PRIORITY_META.normal;
              const notifyMeta = CONCERN_NOTIFY_META[c.notifyLevel] || CONCERN_NOTIFY_META.digest_only;

              if (isEditing && state.drawerEditDraft) {
                return `
                  <div class="ibx-concern-card is-editing" data-concern-id="${esc(c.id)}">
                    <div class="ibx-concern-edit-head">
                      <span class="ibx-concern-edit-badge">${ico('edit', 11)} 正在编辑规则</span>
                      <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-drawer-act="cancel-edit-concern" aria-label="退出编辑">
                        ${ico('x', 12)}
                      </button>
                    </div>
                    ${renderConcernFormHtml({
                      mode: 'edit',
                      draft: state.drawerEditDraft,
                      error: state.drawerEditError,
                      saving: state.drawerSavingEditConcern,
                      concernId: c.id,
                    })}
                  </div>
                `;
              }

              const isAutoExecute = c.notifyLevel === 'auto_execute';
              const isFullAuto = isAutoExecute && Boolean(c.fullAutonomy);
              return `
                <div class="ibx-concern-card${c.enabled ? '' : ' is-paused'}${isAutoExecute ? ' is-auto-execute' : ''}${isFullAuto ? ' is-full-auto' : ''}" data-concern-id="${esc(c.id)}">
                  <div class="ibx-concern-top">
                    <div class="ibx-concern-head-left">
                      <span class="ibx-concern-title" title="${esc(c.title)}">${esc(c.title)}</span>
                      <span class="ibx-pill ibx-pill-micro is-${esc(prioMeta.tone)}">${esc(prioMeta.label)}</span>
                    </div>
                    <label class="ibx-switch" title="${c.enabled ? '生效中，点击暂停' : '已暂停，点击启用'}">
                      <input type="checkbox" data-ibx-concern-toggle="${esc(c.id)}" ${c.enabled ? 'checked' : ''} ${busy ? 'disabled' : ''} />
                      <span class="ibx-switch-track"></span>
                    </label>
                  </div>

                  ${c.criteria ? `<div class="ibx-concern-desc ibx-md-body">${renderCriteriaMarkdownHtml(c.criteria)}</div>` : ''}

                  <div class="ibx-concern-foot">
                    <div class="ibx-concern-meta">
                      <span class="ibx-pill ibx-pill-micro ${c.checkIntervalMinutes > 0 ? 'is-teal' : 'is-accent'}" title="触发频率">
                        ${ico('clock', 10)} ${esc(formatTriggerFrequency(c.checkIntervalMinutes))}
                      </span>
                      ${
                        isFullAuto
                          ? `<span class="ibx-pill ibx-pill-micro is-full-auto" title="最高权限自主处理今日执行额度">✦ 最高权限自主 · 今日 ${esc(c.autoRunsToday)}/${esc(c.maxAutoRunsPerDay)}</span>`
                          : isAutoExecute
                            ? `<span class="ibx-pill ibx-pill-micro is-auto" title="自主免审今日执行额度">✦ 免审自主 · 今日 ${esc(c.autoRunsToday)}/${esc(c.maxAutoRunsPerDay)}</span>`
                            : `<span class="ibx-pill ibx-pill-micro is-${esc(notifyMeta.tone)}">${esc(notifyMeta.label)}</span>`
                      }
                      <span class="ibx-pill ibx-pill-micro">冷却 ${esc(formatCooldownShort(c.cooldownMinutes))}</span>
                    </div>
                    <div class="ibx-concern-actions">
                      ${
                        confirming
                          ? `
                            <button type="button" class="ibx-btn is-xs is-ghost" data-ibx-drawer-act="cancel-del">取消</button>
                            <button type="button" class="ibx-btn is-xs is-danger" data-ibx-drawer-act="confirm-del" data-id="${esc(c.id)}" ${busy ? 'disabled' : ''}>确认删除</button>
                          `
                          : `
                            <button type="button" class="ibx-btn is-xs is-ghost ibx-concern-act-btn" data-ibx-drawer-act="edit-concern" data-id="${esc(c.id)}" title="编辑关注规则" aria-label="编辑关注规则" ${busy ? 'disabled' : ''}>
                              ${ico('edit', 12)}<span>编辑</span>
                            </button>
                            <button type="button" class="ibx-btn is-xs is-ghost ibx-concern-del-btn" data-ibx-drawer-act="ask-del" data-id="${esc(c.id)}" title="删除关注规则" aria-label="删除关注规则" ${busy ? 'disabled' : ''}>
                              ${ico('trash', 12)}
                            </button>
                          `
                      }
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `
      : `
        <div class="ibx-concern-empty">
          <div class="ibx-concern-empty-copy">暂无结构化关注规则，点选下方快捷模板或点击「+ 新增规则」立即创建。</div>
          ${!state.drawerAddOpen ? presetStripHtml : ''}
        </div>
      `;

    const focusNoteLen = String(cfg.focusNote || '').length;
    const focusNoteSummary = focusNoteLen > 0 ? `已填 ${focusNoteLen} 字` : '未填写';

    drawerHostEl.innerHTML = `
      <div class="ibx-drawer-backdrop" id="ibxDrawerBackdrop">
        <aside class="ibx-drawer" role="dialog" aria-modal="true" aria-label="关注规则与免打扰">
          <header class="ibx-drawer-head">
            <div>
              <h3 class="ibx-drawer-title">关注规则与免打扰</h3>
              <div class="ibx-drawer-sub">管理数据源巡检、逐条关注规则与静默时段</div>
            </div>
            <button type="button" class="ibx-btn is-sm is-icon is-ghost" data-ibx-drawer-act="close" aria-label="关闭抽屉">
              ${ico('x', 15)}
            </button>
          </header>

          <div class="ibx-drawer-body ibx-scroll">
            ${
              state.drawerLoading
                ? `<div class="ibx-skel-list"><div class="ibx-skel-row"></div><div class="ibx-skel-row"></div><div class="ibx-skel-row"></div></div>`
                : `
              <!-- 区块 1 · 动态关注规则清单（核心区） -->
              <section class="ibx-drawer-sec ibx-drawer-sec-concerns">
                <div class="ibx-drawer-sec-head">
                  <div class="ibx-drawer-sec-title-wrap">
                    <span class="ibx-drawer-sec-title">${ico('sparkles', 13)} 动态关注规则清单</span>
                    <span class="ibx-pill ibx-pill-micro ${activeConcernCount > 0 ? 'is-accent' : ''}">
                      ${state.drawerConcerns.length ? `${esc(activeConcernCount)}/${esc(state.drawerConcerns.length)} 生效` : '0 条'}
                    </span>
                  </div>
                  <button type="button" class="ibx-btn is-xs ${state.drawerAddOpen ? 'is-ghost' : 'is-soft'}" data-ibx-drawer-act="toggle-add">
                    ${ico(state.drawerAddOpen ? 'x' : 'plus', 12)}
                    <span>${state.drawerAddOpen ? '收起' : '新增规则'}</span>
                  </button>
                </div>
                ${addFormHtml}
                ${concernsListHtml}
              </section>

              <!-- 区块 2 · 夜间免打扰与中枢控制 -->
              <section class="ibx-drawer-sec">
                <div class="ibx-drawer-sec-head">
                  <span class="ibx-drawer-sec-title">${ico('moon', 13)} 夜间免打扰与中枢控制</span>
                </div>

                <div class="ibx-toggle-row">
                  <div>
                    <div class="ibx-toggle-label">启用主动巡检中枢</div>
                    <div class="ibx-toggle-hint">总开关，关闭后暂停所有后台巡检与主动提醒</div>
                  </div>
                  <label class="ibx-switch">
                    <input type="checkbox" data-ibx-cfg="enabled" ${cfg.enabled ? 'checked' : ''} />
                    <span class="ibx-switch-track"></span>
                  </label>
                </div>

                <div class="ibx-toggle-row">
                  <div>
                    <div class="ibx-toggle-label">夜间免打扰</div>
                    <div class="ibx-toggle-hint">免打扰时段仅静音不推送，问题仍各自独立记入收件箱</div>
                  </div>
                  <label class="ibx-switch">
                    <input type="checkbox" data-ibx-cfg="dndEnabled" ${cfg.dndEnabled ? 'checked' : ''} />
                    <span class="ibx-switch-track"></span>
                  </label>
                </div>

                <div class="ibx-grid-2${cfg.dndEnabled ? '' : ' is-disabled-block'}">
                  <div class="ibx-field">
                    <label class="ibx-label">免打扰开始</label>
                    <select class="ibx-select" data-ibx-cfg="dndStartHour">
                      ${HOUR_OPTIONS.map((h) => `<option value="${h.hour}"${cfg.dndStartHour === h.hour ? ' selected' : ''}>${h.label}</option>`).join('')}
                    </select>
                  </div>
                  <div class="ibx-field">
                    <label class="ibx-label">免打扰结束</label>
                    <select class="ibx-select" data-ibx-cfg="dndEndHour">
                      ${HOUR_OPTIONS.map((h) => `<option value="${h.hour}"${cfg.dndEndHour === h.hour ? ' selected' : ''}>${h.label}</option>`).join('')}
                    </select>
                  </div>
                </div>

                <div class="ibx-focus-fold${state.drawerFocusNoteExpanded ? ' is-open' : ''}">
                  <button
                    type="button"
                    class="ibx-focus-fold-trigger"
                    data-ibx-drawer-act="toggle-focus-note"
                    aria-expanded="${state.drawerFocusNoteExpanded ? 'true' : 'false'}"
                  >
                    <span class="ibx-focus-fold-left">
                      <span class="ibx-focus-fold-title">补充自然语言备注（可选）</span>
                      <span class="ibx-focus-fold-meta">${esc(focusNoteSummary)}</span>
                    </span>
                    ${ico(state.drawerFocusNoteExpanded ? 'chevron-up' : 'chevron-down', 14)}
                  </button>
                  ${
                    state.drawerFocusNoteExpanded
                      ? `
                        <div class="ibx-focus-fold-body">
                          <div class="ibx-field">
                            <label class="ibx-label">
                              <span>额外重点或全局忽略说明</span>
                              <span class="ibx-label-hint" data-ibx-focus-count="1">${esc(focusNoteLen)} / 4000</span>
                            </label>
                            <textarea
                              class="ibx-textarea ibx-textarea-sm"
                              rows="3"
                              maxlength="4000"
                              data-ibx-cfg="focusNote"
                              placeholder="用自然语言写下希望小黑重点盯什么、忽略什么…"
                            >${esc(cfg.focusNote)}</textarea>
                            <div class="ibx-chip-group">
                              ${FOCUS_QUICK_LINES.map(
                                (q, idx) =>
                                  `<button type="button" class="ibx-chip-toggle" data-ibx-drawer-act="append-focus" data-idx="${idx}">${esc(q.label)}</button>`
                              ).join('')}
                            </div>
                          </div>
                        </div>
                      `
                      : ''
                  }
                </div>
              </section>
            `
            }
          </div>

          ${
            state.drawerLoading
              ? ''
              : `
            <footer class="ibx-drawer-foot">
              <span class="ibx-drawer-foot-hint">动态文字规则实时生效；下方保存免打扰与全局说明</span>
              <button type="button" class="ibx-btn is-sm is-primary" data-ibx-drawer-act="save-config" ${state.drawerSavingConfig ? 'disabled' : ''}>
                ${ico(state.drawerSavingConfig ? 'refresh' : 'check', 13, state.drawerSavingConfig ? 'ibx-spin' : '')}
                <span>${state.drawerSavingConfig ? '保存中…' : '保存免打扰与全局说明'}</span>
              </button>
            </footer>
          `
          }
        </aside>
      </div>
    `;

    mountDrawerConcernEditors();

    if (preserveScroll && prevScrollTop > 0) {
      const bodyEl = drawerHostEl.querySelector('.ibx-drawer-body');
      if (bodyEl) bodyEl.scrollTop = prevScrollTop;
    }
  }

  function renderAll({ forceChatFoot = false, preserveChatFootInput = false } = {}) {
    renderHeader();
    renderFilters();
    renderQueue();
    renderDetail({ forceChatFoot, preserveChatFootInput });
    if (
      state.drawerOpen &&
      !state.drawerAddOpen &&
      !state.drawerEditingConcernId &&
      !drawerHostEl?.contains(document.activeElement)
    ) {
      renderDrawer();
    }
  }

  /* ==========================================================================
   * 5. Drag-Resizable Center Splitter
   * ========================================================================== */

  let draggingSplit = false;

  function onResizerPointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    draggingSplit = true;
    rootEl.classList.add('is-resizing');
    try {
      resizerEl.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }

  function onResizerPointerMove(e) {
    if (!draggingSplit) return;
    const rect = rootEl.getBoundingClientRect();
    if (!rect.width) return;
    const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
    const clamped = Math.min(MAX_SPLIT_PCT, Math.max(MIN_SPLIT_PCT, rawPct));
    rootEl.style.setProperty('--ibx-split', `${clamped.toFixed(2)}%`);
    saveSplitPct(clamped);
  }

  function onResizerPointerUp(e) {
    if (!draggingSplit) return;
    draggingSplit = false;
    rootEl.classList.remove('is-resizing');
    try {
      resizerEl.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }

  function onResizerDblClick() {
    rootEl.style.setProperty('--ibx-split', `${DEFAULT_SPLIT_PCT}%`);
    saveSplitPct(DEFAULT_SPLIT_PCT);
    toast('已重置分栏宽度', 'info', 1800);
  }

  resizerEl.addEventListener('pointerdown', onResizerPointerDown);
  resizerEl.addEventListener('pointermove', onResizerPointerMove);
  resizerEl.addEventListener('pointerup', onResizerPointerUp);
  resizerEl.addEventListener('pointercancel', onResizerPointerUp);
  resizerEl.addEventListener('dblclick', onResizerDblClick);

  /* ==========================================================================
   * 6. Delegated DOM Event Listeners (Strict CSP Compliant)
   * ========================================================================== */

  function onSearchInput() {
    state.searchQuery = searchInputEl.value || '';
    searchClearEl.style.display = state.searchQuery ? 'grid' : 'none';
    ensureSelectionInCurrentView();
    renderQueue();
    renderDetail({ forceChatFoot: true });
  }

  function onSearchClear() {
    state.searchQuery = '';
    searchInputEl.value = '';
    searchClearEl.style.display = 'none';
    ensureSelectionInCurrentView();
    renderQueue();
    renderDetail({ forceChatFoot: true });
    searchInputEl.focus();
  }

  searchInputEl.addEventListener('input', onSearchInput);
  searchClearEl.addEventListener('click', onSearchClear);

  function autoResizeAskInput(el) {
    if (!el) return;
    el.style.height = 'auto';
    const maxH = 140;
    const nextH = Math.min(maxH, Math.max(36, el.scrollHeight || 36));
    el.style.height = `${nextH}px`;
    el.style.overflowY = (el.scrollHeight || 0) > maxH ? 'auto' : 'hidden';
  }

  function insertTextAtAskCursor(text) {
    if (!state.selectedKey || !text) return;
    const input = chatFootEl?.querySelector('#ibxAskInput');
    const curVal = input ? input.value || '' : state.askDrafts.get(state.selectedKey) || '';
    const needLeadSpace = curVal.length > 0 && !/\s$/.test(curVal) && !text.startsWith('/');
    const insertStr = `${needLeadSpace ? ' ' : ''}${text}`;
    let nextVal = `${curVal}${insertStr}`;
    let nextPos = nextVal.length;
    if (
      input &&
      !input._feishuComposer &&
      typeof input.selectionStart === 'number' &&
      typeof input.selectionEnd === 'number'
    ) {
      const start = input.selectionStart;
      const end = input.selectionEnd;
      const before = curVal.slice(0, start);
      const after = curVal.slice(end);
      const lead = before.length > 0 && !/\s$/.test(before) && !text.startsWith('/');
      const chunk = `${lead ? ' ' : ''}${text}`;
      nextVal = `${before}${chunk}${after}`;
      nextPos = before.length + chunk.length;
    }
    state.askDrafts.set(state.selectedKey, nextVal);
    state.composerPopover = '';
    renderDetail({ forceChatFoot: true });
    const nextEl = chatFootEl?.querySelector('#ibxAskInput');
    if (nextEl) {
      nextEl.value = nextVal;
      if (nextEl._feishuComposer) {
        nextEl._feishuComposer.focus({ atEnd: true });
      } else {
        autoResizeAskInput(nextEl);
        nextEl.focus();
        try {
          nextEl.setSelectionRange(nextPos, nextPos);
        } catch {
          // ignore selection errors
        }
      }
    }
  }

  function onHostClick(e) {
    const target = e.target;
    if (!target) return;

    // Close composer popover when clicking outside popover & its toggle buttons
    if (
      state.composerPopover &&
      !target.closest('.ibx-composer-popover') &&
      !target.closest('[data-ibx-composer-act="toggle-directives"]') &&
      !target.closest('[data-ibx-composer-act="toggle-roles"]')
    ) {
      state.composerPopover = '';
      renderDetail({ forceChatFoot: true });
    }

    // Message image lightbox preview
    const lightboxBtn = target.closest('[data-ibx-lightbox-url]');
    if (lightboxBtn) {
      const url = lightboxBtn.getAttribute('data-ibx-lightbox-url') || '';
      const title = lightboxBtn.getAttribute('data-ibx-lightbox-title') || '图片预览';
      if (url) openInboxLightbox(url, title);
      return;
    }

    // Context strip permission mode toggle
    const permBtn = target.closest('[data-ibx-toggle-perm]');
    if (permBtn) {
      const roomId = permBtn.getAttribute('data-ibx-toggle-perm') || '';
      if (roomId) toggleLinkedRoomPermissionMode(roomId);
      return;
    }

    // Composer attachment remove chip
    const removeAttBtn = target.closest('[data-ibx-remove-att]');
    if (removeAttBtn && state.selectedKey) {
      const attId = removeAttBtn.getAttribute('data-ibx-remove-att') || '';
      const curList = state.composerAttachments.get(state.selectedKey) || [];
      const nextList = curList.filter((a) => a.id !== attId);
      if (nextList.length) state.composerAttachments.set(state.selectedKey, nextList);
      else state.composerAttachments.delete(state.selectedKey);
      renderDetail({ forceChatFoot: true });
      return;
    }

    // Composer directive / role quick-insert item
    const insertBtn = target.closest('[data-ibx-insert-text]');
    if (insertBtn) {
      const text = insertBtn.getAttribute('data-ibx-insert-text') || '';
      if (text) insertTextAtAskCursor(text);
      return;
    }

    // Composer compact action bar buttons (attach / directives / roles / stop)
    const composerActBtn = target.closest('[data-ibx-composer-act]');
    if (composerActBtn) {
      const act = composerActBtn.getAttribute('data-ibx-composer-act');
      if (act === 'attach') {
        const fileInput = chatFootEl?.querySelector('#ibxAskFileInput');
        if (fileInput) fileInput.click();
      } else if (act === 'toggle-directives') {
        state.composerPopover = state.composerPopover === 'directives' ? '' : 'directives';
        renderDetail({ forceChatFoot: true });
      } else if (act === 'toggle-roles') {
        state.composerPopover = state.composerPopover === 'roles' ? '' : 'roles';
        renderDetail({ forceChatFoot: true });
      } else if (act === 'stop') {
        const roomId = composerActBtn.getAttribute('data-ibx-room') || getSelectedItem()?.linkedSession?.roomId || '';
        if (roomId) stopLinkedRoom(roomId);
      }
      return;
    }

    // Drawer backdrop click closes drawer
    if (target.id === 'ibxDrawerBackdrop') {
      closeDrawer();
      return;
    }

    // Drawer actions
    const drawerBtn = target.closest('[data-ibx-drawer-act]');
    if (drawerBtn) {
      const act = drawerBtn.getAttribute('data-ibx-drawer-act');
      const id = drawerBtn.getAttribute('data-id');
      if (act === 'close') closeDrawer();
      else if (act === 'save-config') saveDrawerConfig();
      else if (act === 'toggle-add') {
        syncAllDrawerDraftsFromDom();
        state.drawerAddOpen = !state.drawerAddOpen;
        state.drawerAddError = '';
        if (state.drawerAddOpen) {
          state.drawerEditingConcernId = null;
          state.drawerEditDraft = null;
          state.drawerEditError = '';
          state.drawerConfirmDelId = null;
        }
        renderDrawer();
      } else if (act === 'close-add') {
        syncAllDrawerDraftsFromDom();
        state.drawerAddOpen = false;
        state.drawerAddError = '';
        renderDrawer();
      } else if (act === 'submit-add') submitNewConcern();
      else if (act === 'apply-concern-preset') {
        const presetId = drawerBtn.getAttribute('data-preset-id');
        if (presetId) applyConcernPreset(presetId);
      } else if (act === 'edit-concern' && id) {
        startEditConcern(id);
      } else if (act === 'save-edit-concern' && id) {
        saveEditedConcern(id);
      } else if (act === 'cancel-edit-concern') {
        cancelEditConcern();
      } else if (act === 'ask-del') {
        syncAllDrawerDraftsFromDom();
        state.drawerConfirmDelId = id;
        renderDrawer();
      } else if (act === 'cancel-del') {
        syncAllDrawerDraftsFromDom();
        state.drawerConfirmDelId = null;
        renderDrawer();
      } else if (act === 'confirm-del' && id) {
        removeConcern(id);
      } else if (act === 'set-concern-md-mode') {
        const mode = drawerBtn.getAttribute('data-mode') === 'edit' ? 'edit' : 'add';
        const mdMode = drawerBtn.getAttribute('data-md-mode') === 'source' ? 'source' : 'rich';
        setDrawerConcernMdMode(mode, mdMode);
      } else if (act === 'set-concern-freq') {
        const mode = drawerBtn.getAttribute('data-mode') === 'edit' ? 'edit' : 'add';
        const nextFreq = snapToUnifiedFrequency(drawerBtn.getAttribute('data-freq'));
        syncAllDrawerDraftsFromDom();
        const targetDraft = mode === 'edit' ? state.drawerEditDraft : state.drawerAddDraft;
        if (targetDraft) {
          targetDraft.checkIntervalMinutes = nextFreq;
          drawerHostEl
            ?.querySelectorAll(`[data-ibx-drawer-act="set-concern-freq"][data-mode="${mode}"]`)
            .forEach((el) => {
              const active = Math.round(Number(el.getAttribute('data-freq')) || 0) === nextFreq;
              el.classList.toggle('is-selected', active);
              el.setAttribute('aria-checked', active ? 'true' : 'false');
            });
        }
      } else if (act === 'set-concern-notify') {
        const mode = drawerBtn.getAttribute('data-mode') === 'edit' ? 'edit' : 'add';
        const nextNotify = drawerBtn.getAttribute('data-notify');
        if (nextNotify && CONCERN_NOTIFY_META[nextNotify]) {
          syncAllDrawerDraftsFromDom();
          const targetDraft = mode === 'edit' ? state.drawerEditDraft : state.drawerAddDraft;
          if (targetDraft) {
            targetDraft.notifyLevel = nextNotify;
            drawerHostEl
              ?.querySelectorAll(`[data-ibx-drawer-act="set-concern-notify"][data-mode="${mode}"]`)
              .forEach((el) => {
                const active = el.getAttribute('data-notify') === nextNotify;
                el.classList.toggle('is-selected', active);
                el.setAttribute('aria-checked', active ? 'true' : 'false');
              });
            const box = drawerHostEl?.querySelector(`[data-ibx-autonomy-box="${mode}"]`);
            if (box) box.style.display = nextNotify === 'auto_execute' ? '' : 'none';
          }
        }
      } else if (act === 'toggle-focus-note') {
        syncAllDrawerDraftsFromDom();
        state.drawerFocusNoteExpanded = !state.drawerFocusNoteExpanded;
        renderDrawer();
      } else if (act === 'append-focus') {
        syncAllDrawerDraftsFromDom();
        const idx = Number(drawerBtn.getAttribute('data-idx'));
        const item = FOCUS_QUICK_LINES[idx];
        if (item) {
          const cur = state.drawerConfig.focusNote.trimEnd();
          if (!cur.includes(item.line)) {
            state.drawerConfig.focusNote = (cur ? `${cur}\n${item.line}` : item.line).slice(0, 4000);
          }
          state.drawerFocusNoteExpanded = true;
          renderDrawer();
        }
      }
      return;
    }

    // Drawer new concern source toggle
    const caSrcBtn = target.closest('[data-ibx-ca-src]');
    if (caSrcBtn) {
      syncAllDrawerDraftsFromDom();
      const src = caSrcBtn.getAttribute('data-ibx-ca-src');
      const arr = state.drawerAddDraft.sources;
      const idx = arr.indexOf(src);
      if (idx >= 0) arr.splice(idx, 1);
      else if (src) arr.push(src);
      state.drawerAddError = '';
      renderDrawer();
      return;
    }

    // Drawer inline-edit concern source toggle
    const ceSrcBtn = target.closest('[data-ibx-ce-src]');
    if (ceSrcBtn && state.drawerEditDraft) {
      syncAllDrawerDraftsFromDom();
      const src = ceSrcBtn.getAttribute('data-ibx-ce-src');
      const arr = state.drawerEditDraft.sources;
      const idx = arr.indexOf(src);
      if (idx >= 0) arr.splice(idx, 1);
      else if (src) arr.push(src);
      state.drawerEditError = '';
      renderDrawer();
      return;
    }

    // 5-View Tab click
    const tabBtn = target.closest('[data-ibx-tab]');
    if (tabBtn) {
      const nextTab = tabBtn.getAttribute('data-ibx-tab');
      if (nextTab && nextTab !== state.viewTab) {
        state.viewTab = nextTab;
        state.checkedKeys.clear();
        state.justReadSelectedKey = '';
        state.sessionJustReadKeys.clear();
        ensureSelectionInCurrentView();
        syncMobileDetailClass();
        renderFilters();
        renderQueue();
        renderDetail({ forceChatFoot: true });
      }
      return;
    }

    // Extra filter chip clicks
    const filterSrcBtn = target.closest('[data-ibx-filter-src]');
    if (filterSrcBtn) {
      const val = filterSrcBtn.getAttribute('data-ibx-filter-src') || 'all';
      state.sourceFilter = val;
      ensureSelectionInCurrentView();
      renderFilters();
      renderQueue();
      renderDetail({ forceChatFoot: true });
      return;
    }

    const filterReadBtn = target.closest('[data-ibx-filter-read]');
    if (filterReadBtn) {
      const val = filterReadBtn.getAttribute('data-ibx-filter-read') || 'all';
      state.readFilter = val;
      ensureSelectionInCurrentView();
      renderFilters();
      renderQueue();
      renderDetail({ forceChatFoot: true });
      return;
    }

    const filterSevBtn = target.closest('[data-ibx-filter-sev]');
    if (filterSevBtn) {
      const val = filterSevBtn.getAttribute('data-ibx-filter-sev') || 'all';
      state.severityFilter = val;
      ensureSelectionInCurrentView();
      renderFilters();
      renderQueue();
      renderDetail({ forceChatFoot: true });
      return;
    }

    const filterSortBtn = target.closest('[data-ibx-filter-sort]');
    if (filterSortBtn) {
      const val = filterSortBtn.getAttribute('data-ibx-filter-sort') || 'smart';
      state.sortBy = val;
      ensureSelectionInCurrentView();
      renderFilters();
      renderQueue();
      renderDetail({ forceChatFoot: true });
      return;
    }

    // Batch actions
    const batchBtn = target.closest('[data-ibx-batch-act]');
    if (batchBtn) {
      const act = batchBtn.getAttribute('data-ibx-batch-act');
      if (act === 'clear') {
        state.batchMode = false;
        state.checkedKeys.clear();
        renderFilters();
        renderQueue();
      } else if (
        act === 'done' ||
        act === 'dismissed' ||
        act === 'reopen' ||
        act === 'read' ||
        act === 'ignore_delete'
      ) {
        const visibleSet = new Set(getFilteredItems().map((it) => it.key));
        const targetKeys = Array.from(state.checkedKeys).filter((k) => visibleSet.has(k));
        if (targetKeys.length > 0) {
          runItemAction(targetKeys, act);
        }
      }
      return;
    }

    // Row hover quick actions
    const rowActBtn = target.closest('[data-ibx-row-act]');
    if (rowActBtn) {
      e.stopPropagation();
      const act = rowActBtn.getAttribute('data-ibx-row-act');
      const key = rowActBtn.getAttribute('data-ibx-target');
      if (act === 'read') toggleReadState(key, false);
      else if (act === 'mark_unread') toggleReadState(key, true);
      else if (act === 'ignore_delete') runMailDelete(key);
      else if (act === 'open_linked_session') {
        const roomId = rowActBtn.getAttribute('data-ibx-room');
        if (roomId) openChatRoom(roomId);
      } else if (act === 'fork') forkItemToSession(key);
      else if (act) runItemAction([key], act);
      return;
    }

    // Row checkbox click (handled in change listener)
    if (target.closest('[data-ibx-check]') || target.closest('[data-ibx-batch-all]')) {
      e.stopPropagation();
      return;
    }

    // Queue row click -> in batch mode toggle checkbox; otherwise select item + silently mark read
    const rowEl = target.closest('.ibx-row[data-ibx-key]');
    if (rowEl) {
      const key = rowEl.dataset.ibxKey;
      if (state.batchMode && key) {
        if (state.checkedKeys.has(key)) state.checkedKeys.delete(key);
        else state.checkedKeys.add(key);
        renderQueue();
        return;
      }
      selectItemByKey(key, {
        ensureVisible: false,
        scroll: false,
        fetchIfMissing: false,
        markReadIfUnread: true,
        openMobile: true,
      });
      return;
    }

    // Open linked session / subagent room
    const openRoomBtn = target.closest('[data-ibx-open-room]');
    if (openRoomBtn) {
      const roomId = openRoomBtn.getAttribute('data-ibx-open-room');
      openChatRoom(roomId);
      return;
    }

    // Read / Unread toggle in top toolbar
    const readActBtn = target.closest('[data-ibx-read-act]');
    if (readActBtn && state.selectedKey) {
      const act = readActBtn.getAttribute('data-ibx-read-act');
      if (act === 'read') toggleReadState(state.selectedKey, false);
      else if (act === 'mark_unread') toggleReadState(state.selectedKey, true);
      return;
    }

    // Mail delete button in top toolbar
    const mailActBtn = target.closest('[data-ibx-mail-act]');
    if (mailActBtn && state.selectedKey) {
      const act = mailActBtn.getAttribute('data-ibx-mail-act');
      if (act === 'ignore_delete') runMailDelete(state.selectedKey);
      return;
    }

    // Detail action buttons (done / dismissed / reopen)
    const detailActBtn = target.closest('[data-ibx-detail-act]');
    if (detailActBtn && state.selectedKey) {
      const act = detailActBtn.getAttribute('data-ibx-detail-act');
      runItemAction([state.selectedKey], act);
      return;
    }

    // Proposal decision / edit buttons
    const propBtn = target.closest('[data-ibx-prop-act]');
    if (propBtn) {
      const act = propBtn.getAttribute('data-ibx-prop-act');
      const propId = propBtn.getAttribute('data-ibx-prop-id');
      const curItem = getSelectedItem();
      if (act === 'edit' && curItem?.proposal?.id === propId) {
        state.editingProposalId = propId;
        state.proposalEditDraft = { ...(curItem.proposal.payload || {}) };
        renderDetail({ preserveChatFootInput: true });
      } else if (act === 'cancel-edit') {
        state.editingProposalId = null;
        state.proposalEditDraft = null;
        renderDetail({ preserveChatFootInput: true });
      } else if (act === 'approve') {
        decideProposalItem(propId, 'approve');
      } else if (act === 'retry') {
        decideProposalItem(propId, 'approve', { retry: true });
      } else if (act === 'dismiss') {
        decideProposalItem(propId, 'dismiss');
      }
      return;
    }

    // Main Group Tab Switcher (detail <-> chat)
    const detailTabBtn = target.closest('[data-ibx-detail-tab]');
    if (detailTabBtn && state.selectedKey) {
      const nextDetailTab = detailTabBtn.getAttribute('data-ibx-detail-tab');
      if ((nextDetailTab === 'detail' || nextDetailTab === 'chat') && nextDetailTab !== state.detailTab) {
        state.detailTab = nextDetailTab;
        const curItem = getSelectedItem();
        if (nextDetailTab === 'chat' && curItem?.linkedSession?.roomId) {
          loadLinkedRoomMessages(curItem.linkedSession.roomId, {
            silent: state.linkedRoomMessages.has(curItem.linkedSession.roomId),
            force: false,
            scrollToBottom: true,
          });
        }
        renderDetail({ preserveChatFootInput: true });
        if (nextDetailTab === 'chat') scrollChatToBottom();
      }
      return;
    }

    // Retry a failed message inside the linked room directly from Inbox
    const retryRoomMsgBtn = target.closest('[data-ibx-retry-room-msg]');
    if (retryRoomMsgBtn) {
      const msgId = retryRoomMsgBtn.getAttribute('data-ibx-retry-room-msg');
      const roomId = retryRoomMsgBtn.getAttribute('data-ibx-room');
      if (roomId && msgId) retryLinkedRoomMessage(roomId, msgId);
      return;
    }

    // Next-Action Suggestion Card / Compact Pill click
    const suggestBtn = target.closest('[data-ibx-suggest-id]');
    if (suggestBtn && state.selectedKey) {
      const actId = suggestBtn.getAttribute('data-ibx-suggest-id');
      const curItem = getSelectedItem();
      if (curItem && actId) {
        const action = resolveNextActions(curItem).find((a) => a.id === actId);
        if (action) runSuggestedAction(curItem.key, action);
      }
      return;
    }

    // Generic action buttons
    const actBtn = target.closest('[data-ibx-act]');
    if (actBtn) {
      const act = actBtn.getAttribute('data-ibx-act');
      const curItem = getSelectedItem();
      switch (act) {
        case 'scan':
          runManualScan();
          break;
        case 'open-drawer':
          if (state.drawerOpen) closeDrawer();
          else openDrawer();
          break;
        case 'refresh':
          loadFeed({ silent: false, resetSessionRead: true });
          break;
        case 'toggle-filter':
          state.filterPanelOpen = !state.filterPanelOpen;
          renderFilters();
          break;
        case 'reset-filters':
          resetExtraFilters();
          ensureSelectionInCurrentView();
          renderFilters();
          renderQueue();
          renderDetail({ forceChatFoot: true });
          break;
        case 'toggle-batch':
          state.batchMode = !state.batchMode;
          if (!state.batchMode) state.checkedKeys.clear();
          renderFilters();
          renderQueue();
          break;
        case 'clear-search':
          state.searchQuery = '';
          searchInputEl.value = '';
          searchClearEl.style.display = 'none';
          ensureSelectionInCurrentView();
          renderQueue();
          renderDetail({ forceChatFoot: true });
          break;
        case 'mobile-back':
          state.mobileDetailOpen = false;
          syncMobileDetailClass();
          break;
        case 'open-panel-route':
          if (curItem?.panelRoute?.view && typeof ctx?.navigate === 'function') {
            ctx.navigate(curItem.panelRoute.view, curItem.panelRoute.params || {});
          }
          break;
        case 'open-receipt-room': {
          const roomId = String(actBtn.getAttribute('data-ibx-room') || curItem?.autoReceipt?.roomId || '').trim();
          if (roomId) openChatRoom(roomId);
          break;
        }
        case 'investigate':
          if (state.selectedKey) investigateItem(state.selectedKey);
          break;
        case 'fork':
          if (state.selectedKey) forkItemToSession(state.selectedKey);
          break;
        case 'reload-linked-room':
          if (curItem?.linkedSession?.roomId) {
            state.linkedRoomErrors.delete(curItem.linkedSession.roomId);
            loadLinkedRoomMessages(curItem.linkedSession.roomId, {
              silent: false,
              force: true,
              scrollToBottom: true,
            });
          }
          break;
        case 'toggle-suggest': {
          if (!curItem) break;
          const activeTab = state.detailTab === 'chat' ? 'chat' : 'detail';
          const ovKey = `${curItem.key}:${activeTab}`;
          const hasConv = hasItemConversation(curItem);
          const curCollapsed = state.suggestCollapsedOverrides.has(ovKey)
            ? Boolean(state.suggestCollapsedOverrides.get(ovKey))
            : activeTab === 'chat' && hasConv;
          state.suggestCollapsedOverrides.set(ovKey, !curCollapsed);
          renderDetail({ preserveChatFootInput: true });
          break;
        }
        case 'copy-raw': {
          const rawData =
            (Array.isArray(curItem?.dotReport?.rawRecords) && curItem.dotReport.rawRecords.length && curItem.dotReport.rawRecords) ||
            (Array.isArray(curItem?.rawRecords) && curItem.rawRecords.length && curItem.rawRecords) ||
            (Array.isArray(curItem?.dotReport?.rawLogs) && curItem.dotReport.rawLogs.length && curItem.dotReport.rawLogs) ||
            null;
          if (rawData) {
            copyText(JSON.stringify(rawData, null, 2), '已复制原始记录 JSON');
          }
          break;
        }
        default:
          break;
      }
    }
  }

  function onHostChange(e) {
    const target = e.target;
    if (!target) return;

    if (target.id === 'ibxAskFileInput' && state.selectedKey) {
      const files = Array.from(target.files || []);
      target.value = '';
      if (files.length > 0) {
        uploadInboxComposerFiles(state.selectedKey, files);
      }
      return;
    }

    if (target.matches('[data-ibx-check]')) {
      const key = target.getAttribute('data-ibx-check');
      if (key) {
        if (target.checked) state.checkedKeys.add(key);
        else state.checkedKeys.delete(key);
        renderQueue();
      }
      return;
    }

    if (target.matches('[data-ibx-batch-all]')) {
      const filtered = getFilteredItems();
      if (target.checked) {
        for (const it of filtered) state.checkedKeys.add(it.key);
      } else {
        for (const it of filtered) state.checkedKeys.delete(it.key);
      }
      renderQueue();
      return;
    }

    if (target.matches('[data-ibx-concern-toggle]')) {
      const id = target.getAttribute('data-ibx-concern-toggle');
      if (id) toggleConcern(id, Boolean(target.checked));
      return;
    }

    if (
      target.matches(
        '[data-ibx-cfg="dndEnabled"], [data-ibx-cfg="enabled"], [data-ibx-cfg="src.gmail"], [data-ibx-cfg="src.infra"], [data-ibx-cfg="src.ledger"], [data-ibx-cfg="src.notes"]'
      )
    ) {
      syncAllDrawerDraftsFromDom();
      renderDrawer();
      return;
    }

    if (target.matches('[data-ibx-cfg]')) {
      syncDrawerConfigFromDom();
      return;
    }

    if (target.matches('[data-ibx-ca]')) {
      syncConcernAddDraftFromDom();
      if (target.matches('[data-ibx-ca="fullAutonomy"]')) {
        const checked = Boolean(target.checked);
        state.drawerAddDraft.fullAutonomy = checked;
        const card = drawerHostEl?.querySelector('[data-ibx-full-auto-card="add"]');
        if (card) card.classList.toggle('is-checked', checked);
        const hint = drawerHostEl?.querySelector('[data-ibx-full-auto-hint="add"]');
        if (hint) hint.textContent = checked ? FULL_AUTONOMY_HINT_ON : FULL_AUTONOMY_HINT_OFF;
      }
      return;
    }

    if (target.matches('[data-ibx-ce]')) {
      syncConcernEditDraftFromDom();
      if (target.matches('[data-ibx-ce="fullAutonomy"]')) {
        const checked = Boolean(target.checked);
        if (state.drawerEditDraft) state.drawerEditDraft.fullAutonomy = checked;
        const card = drawerHostEl?.querySelector('[data-ibx-full-auto-card="edit"]');
        if (card) card.classList.toggle('is-checked', checked);
        const hint = drawerHostEl?.querySelector('[data-ibx-full-auto-hint="edit"]');
        if (hint) hint.textContent = checked ? FULL_AUTONOMY_HINT_ON : FULL_AUTONOMY_HINT_OFF;
      }
    }
  }

  function onHostInput(e) {
    const target = e.target;
    if (!target) return;

    if (target.id === 'ibxAskInput' && state.selectedKey) {
      state.askDrafts.set(state.selectedKey, target.value || '');
      autoResizeAskInput(target);
      return;
    }

    if (target.matches('[data-ibx-prop-field]') && state.proposalEditDraft) {
      const field = target.getAttribute('data-ibx-prop-field');
      if (field) state.proposalEditDraft[field] = target.value;
      return;
    }

    if (target.matches('[data-ibx-cfg="focusNote"]')) {
      state.drawerConfig.focusNote = String(target.value || '').slice(0, 4000);
      const cntEl = drawerHostEl?.querySelector('[data-ibx-focus-count]');
      if (cntEl) cntEl.textContent = `${state.drawerConfig.focusNote.length} / 4000`;
      return;
    }

    if (target.matches('[data-ibx-cfg="ledgerAlertAmount"]')) {
      syncDrawerConfigFromDom();
      return;
    }

    if (target.matches('[data-ibx-ca]')) {
      syncConcernAddDraftFromDom();
      if (target.matches('[data-ibx-ca="criteria"]')) {
        updateDrawerConcernCharCount('add', state.drawerAddDraft.criteria);
      }
      return;
    }

    if (target.matches('[data-ibx-ce]')) {
      syncConcernEditDraftFromDom();
      if (target.matches('[data-ibx-ce="criteria"]')) {
        updateDrawerConcernCharCount('edit', state.drawerEditDraft?.criteria || '');
      }
    }
  }

  function submitAskInput(inputEl) {
    if (!state.selectedKey) return;
    const prompt = String(inputEl?.value || '').trim();
    const pendingAtts = state.composerAttachments.get(state.selectedKey) || [];
    if (!prompt && !pendingAtts.length) return;
    sendInboxChatMessage(state.selectedKey, prompt);
  }

  function onHostSubmit(e) {
    const form = e.target?.closest?.('#ibxAskForm');
    if (!form) return;
    e.preventDefault();
    if (askImeComposing || !state.selectedKey) return;
    const input = form.querySelector('#ibxAskInput');
    submitAskInput(input);
  }

  function onHostKeyDown(e) {
    const target = e.target;
    if (!target || target.id !== 'ibxAskInput') return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !askImeComposing) {
      e.preventDefault();
      submitAskInput(target);
    }
  }

  function onHostPaste(e) {
    if (!state.selectedKey) return;
    if (!e.target?.closest?.('#ibxAskForm')) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [];
    if (dt.items && dt.items.length) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === 'file' && String(item.type || '').startsWith('image/')) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    } else if (dt.files && dt.files.length) {
      for (const f of Array.from(dt.files)) {
        if (String(f.type || '').startsWith('image/')) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      uploadInboxComposerFiles(state.selectedKey, files);
    }
  }

  function onHostDragOver(e) {
    const card = e.target?.closest?.('#ibxComposerCard, #ibxChatFoot');
    if (!card || !state.selectedKey) return;
    if (!e.dataTransfer?.types?.includes?.('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const composerCard = chatFootEl?.querySelector('#ibxComposerCard');
    if (composerCard) composerCard.classList.add('is-dragover');
  }

  function onHostDragLeave(e) {
    const composerCard = chatFootEl?.querySelector('#ibxComposerCard');
    if (!composerCard) return;
    if (!e.relatedTarget || !chatFootEl.contains(e.relatedTarget)) {
      composerCard.classList.remove('is-dragover');
    }
  }

  function onHostDrop(e) {
    const card = e.target?.closest?.('#ibxComposerCard, #ibxChatFoot');
    const composerCard = chatFootEl?.querySelector('#ibxComposerCard');
    if (composerCard) composerCard.classList.remove('is-dragover');
    if (!card || !state.selectedKey) return;
    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;
    e.preventDefault();
    uploadInboxComposerFiles(state.selectedKey, files);
  }

  function onCompositionStart(e) {
    if (e.target?.id === 'ibxAskInput') askImeComposing = true;
  }

  function onCompositionEnd(e) {
    if (e.target?.id === 'ibxAskInput') askImeComposing = false;
  }

  hostEl.addEventListener('click', onHostClick);
  hostEl.addEventListener('change', onHostChange);
  hostEl.addEventListener('input', onHostInput);
  hostEl.addEventListener('keydown', onHostKeyDown);
  hostEl.addEventListener('submit', onHostSubmit);
  hostEl.addEventListener('paste', onHostPaste);
  hostEl.addEventListener('dragover', onHostDragOver);
  hostEl.addEventListener('dragleave', onHostDragLeave);
  hostEl.addEventListener('drop', onHostDrop);
  hostEl.addEventListener('compositionstart', onCompositionStart);
  hostEl.addEventListener('compositionend', onCompositionEnd);

  /* ==========================================================================
   * 7. Global Keyboard Shortcuts, SSE Live Sync & Deep-Link Event
   * ========================================================================== */

  function isTypingTarget(el) {
    if (!el) return false;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function onKeyDown(e) {
    if (destroyed || e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('#modalHost .modal-backdrop:not(.closing)')) return;
    if (document.querySelector('#drawerHost .drawer-backdrop:not(.closing)')) return;

    if (e.key === 'Escape') {
      if (state.composerPopover) {
        e.preventDefault();
        state.composerPopover = '';
        renderDetail({ forceChatFoot: true });
        return;
      }
      if (state.drawerOpen) {
        e.preventDefault();
        closeDrawer();
        return;
      }
      if (state.batchMode) {
        e.preventDefault();
        state.batchMode = false;
        state.checkedKeys.clear();
        renderFilters();
        renderQueue();
        return;
      }
      if (state.filterPanelOpen) {
        e.preventDefault();
        state.filterPanelOpen = false;
        renderFilters();
        return;
      }
      if (isTypingTarget(e.target)) {
        e.preventDefault();
        e.target.blur?.();
        return;
      }
      if (state.mobileDetailOpen) {
        e.preventDefault();
        state.mobileDetailOpen = false;
        syncMobileDetailClass();
      }
      return;
    }

    if (isTypingTarget(e.target) || state.drawerOpen) return;

    const key = e.key;
    if (key === 'j' || key === 'ArrowDown') {
      const list = getFilteredItems();
      if (!list.length) return;
      e.preventDefault();
      const idx = list.findIndex((it) => it.key === state.selectedKey);
      const nextIdx = idx < 0 ? 0 : Math.min(list.length - 1, idx + 1);
      selectItemByKey(list[nextIdx].key, {
        ensureVisible: false,
        scroll: true,
        fetchIfMissing: false,
        markReadIfUnread: true,
      });
    } else if (key === 'k' || key === 'ArrowUp') {
      const list = getFilteredItems();
      if (!list.length) return;
      e.preventDefault();
      const idx = list.findIndex((it) => it.key === state.selectedKey);
      const prevIdx = idx < 0 ? list.length - 1 : Math.max(0, idx - 1);
      selectItemByKey(list[prevIdx].key, {
        ensureVisible: false,
        scroll: true,
        fetchIfMissing: false,
        markReadIfUnread: true,
      });
    } else if (key === 'e' || key === 'E') {
      const cur = getSelectedItem();
      if (!cur) return;
      e.preventDefault();
      const active = isActiveStatus(cur);
      if (active && isCompleteBlocked(cur)) {
        toast(getCompleteBlockReason(cur), 'warn', 3600);
        return;
      }
      runItemAction([cur.key], active ? 'done' : 'reopen');
    } else if (key === 'x' || key === 'X') {
      const cur = getSelectedItem();
      if (!cur || !isActiveStatus(cur)) return;
      e.preventDefault();
      if (isMailItem(cur)) {
        runMailDelete(cur.key);
      } else {
        runItemAction([cur.key], 'dismissed');
      }
    } else if (key === 'Enter') {
      const cur = getSelectedItem();
      if (!cur) {
        const list = getFilteredItems();
        if (list.length > 0) {
          e.preventDefault();
          selectItemByKey(list[0].key, {
            ensureVisible: false,
            scroll: true,
            fetchIfMissing: false,
            markReadIfUnread: true,
          });
        }
      } else {
        const askInput = chatFootEl?.querySelector('#ibxAskInput');
        if (askInput) {
          e.preventDefault();
          askInput.focus();
        }
      }
    } else if (key === 'r' || key === 'R') {
      e.preventDefault();
      loadFeed({ silent: false, resetSessionRead: true });
    }
  }

  function scheduleSseRefresh() {
    if (destroyed) return;
    if (sseDebounceTimer) clearTimeout(sseDebounceTimer);
    sseDebounceTimer = setTimeout(() => {
      sseDebounceTimer = null;
      if (!destroyed) loadFeed({ silent: true });
    }, 320);
  }

  function scheduleLinkedRoomRefresh(roomId) {
    if (destroyed || !roomId) return;
    if (linkedRoomSseDebounceTimer) clearTimeout(linkedRoomSseDebounceTimer);
    linkedRoomSseDebounceTimer = setTimeout(() => {
      linkedRoomSseDebounceTimer = null;
      if (destroyed) return;
      const cur = getSelectedItem();
      if (cur?.linkedSession?.roomId === roomId) {
        loadLinkedRoomMessages(roomId, { silent: true, force: true });
      }
    }, 220);
  }

  function onSseEvent(e) {
    const payload = e?.detail || {};
    const evType = payload.type || '';
    const evRoomId = String(payload.roomId || '').trim();

    if (evType === 'room_updated' && evRoomId && payload.permissionMode) {
      const prevMeta = state.linkedRoomMeta.get(evRoomId) || {};
      state.linkedRoomMeta.set(evRoomId, {
        ...prevMeta,
        permissionMode: payload.permissionMode === 'sandbox' ? 'sandbox' : 'full_access',
      });
    }

    if (SSE_REFRESH_EVENTS.has(evType)) {
      scheduleSseRefresh();
    } else if (evType === 'room_updated' && evRoomId && state.items.some((it) => it.linkedSession?.roomId === evRoomId)) {
      scheduleSseRefresh();
    }

    if (!LINKED_ROOM_SSE_EVENTS.has(evType)) return;
    const activeItem = getSelectedItem();
    const activeRoomId = activeItem?.linkedSession?.roomId || '';
    if (!activeRoomId || (evRoomId && evRoomId !== activeRoomId)) return;

    if ((evType === 'message_delta' || evType === 'message_handoff') && payload.messageId) {
      const cached = state.linkedRoomMessages.get(activeRoomId);
      const target = Array.isArray(cached) ? cached.find((m) => m.id === payload.messageId) : null;
      if (target && isRoomMessageInFlight(target)) {
        if (payload.resetStream) {
          target.content = typeof payload.content === 'string' ? payload.content : '';
        } else if (typeof payload.content === 'string') {
          target.content = payload.content;
        }
        if (typeof payload.thinkingText === 'string') target.thinkingText = payload.thinkingText;
        if (Array.isArray(payload.traces)) target.traces = payload.traces;
        if (payload.meta && typeof payload.meta === 'object') {
          target.meta = { ...(target.meta || {}), ...payload.meta };
        }
        if (typeof payload.liveStage === 'string') {
          target.meta = { ...(target.meta || {}), liveStage: payload.liveStage };
        }
        if (typeof payload.liveThought === 'string') {
          target.meta = { ...(target.meta || {}), liveThought: payload.liveThought };
        }
        if (typeof payload.modelUsed === 'string' && payload.modelUsed) target.modelUsed = payload.modelUsed;
        target.status = 'running';
        if (payload.at) target.updatedAt = payload.at;

        if (state.detailTab === 'chat' && linkedRoomDeltaRafId === null) {
          linkedRoomDeltaRafId = requestAnimationFrame(() => {
            linkedRoomDeltaRafId = null;
            if (destroyed || state.detailTab !== 'chat') return;
            const cur = getSelectedItem();
            if (cur?.linkedSession?.roomId !== activeRoomId) return;
            renderDetail({ preserveChatFootInput: true });
          });
        }
        syncLinkedRoomPolling();
        return;
      }
    }

    scheduleLinkedRoomRefresh(activeRoomId);
  }

  function onProactiveUpdated(e) {
    if (e?.detail?.source === 'inbox') return;
    scheduleSseRefresh();
  }

  function onInboxDeepLink(e) {
    const key = String(e?.detail?.itemKey || e?.detail?.key || '').trim();
    if (!key) return;
    selectItemByKey(key, {
      ensureVisible: true,
      scroll: true,
      fetchIfMissing: true,
      markReadIfUnread: true,
      openMobile: true,
    });
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('homenet:sse-event', onSseEvent);
  window.addEventListener('homenet:proactive-updated', onProactiveUpdated);
  window.addEventListener('homenet:inbox-select', onInboxDeepLink);

  /* ---- Initial Render (Instant from SWR Cache, auto-select first item) + Background Fetch ---- */
  if (state.pendingSelectKey && state.items.length) {
    const preMatch = state.items.find((it) => it.key === state.pendingSelectKey);
    if (preMatch) {
      selectItemByKey(preMatch.key, {
        ensureVisible: true,
        scroll: true,
        fetchIfMissing: false,
        markReadIfUnread: false,
        openMobile: true,
      });
    } else {
      ensureSelectionInCurrentView();
      renderAll({ forceChatFoot: true });
    }
  } else {
    ensureSelectionInCurrentView();
    renderAll({ forceChatFoot: true });
  }

  loadFeed({ silent: Boolean(__inboxSwrCache.data) });

  /* ---- Cleanup Lifecycle Hook ---- */
  return function cleanup() {
    destroyed = true;
    destroyDrawerConcernEditors();
    stopLinkedRoomPolling();
    if (sseDebounceTimer) {
      clearTimeout(sseDebounceTimer);
      sseDebounceTimer = null;
    }
    if (linkedRoomSseDebounceTimer) {
      clearTimeout(linkedRoomSseDebounceTimer);
      linkedRoomSseDebounceTimer = null;
    }
    if (linkedRoomDeltaRafId !== null) {
      cancelAnimationFrame(linkedRoomDeltaRafId);
      linkedRoomDeltaRafId = null;
    }
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('homenet:sse-event', onSseEvent);
    window.removeEventListener('homenet:proactive-updated', onProactiveUpdated);
    window.removeEventListener('homenet:inbox-select', onInboxDeepLink);
    resizerEl.removeEventListener('pointerdown', onResizerPointerDown);
    resizerEl.removeEventListener('pointermove', onResizerPointerMove);
    resizerEl.removeEventListener('pointerup', onResizerPointerUp);
    resizerEl.removeEventListener('pointercancel', onResizerPointerUp);
    resizerEl.removeEventListener('dblclick', onResizerDblClick);
    searchInputEl.removeEventListener('input', onSearchInput);
    searchClearEl.removeEventListener('click', onSearchClear);
    hostEl.removeEventListener('click', onHostClick);
    hostEl.removeEventListener('change', onHostChange);
    hostEl.removeEventListener('input', onHostInput);
    hostEl.removeEventListener('keydown', onHostKeyDown);
    hostEl.removeEventListener('submit', onHostSubmit);
    hostEl.removeEventListener('paste', onHostPaste);
    hostEl.removeEventListener('dragover', onHostDragOver);
    hostEl.removeEventListener('dragleave', onHostDragLeave);
    hostEl.removeEventListener('drop', onHostDrop);
    hostEl.removeEventListener('compositionstart', onCompositionStart);
    hostEl.removeEventListener('compositionend', onCompositionEnd);
  };
}
