import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { generateId } from './db.mjs';
import {
  DEFAULT_ACP_MODEL,
  buildAcpTaskSpec,
  decoratePlanModels,
  isAcpModelId,
  makeIdempotencyKey,
  resolveDshSchedulableModelAndEffort,
} from './adapters/dsh.mjs';
import { ASSISTANT_ROOM_ID, DEFAULT_ROOM_ID, ensureAgentChatSchema } from './routes/agent-chat.mjs';
import { emitAgentChatEvent } from './lib/agent-chat-events.mjs';
import { buildDotReportPayload, formatDotReportMarkdown } from './lib/dot-report.mjs';
import { extractGenUiFromText } from './lib/gen-ui.mjs';
import { callHost12GmailControlPlane } from './lib/proactive-assistant.mjs';

export const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;

const SAFE_PLAN_ID_RE = /^[a-zA-Z0-9_-]{1,65}$/;
const TIME_HM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ACP_MODEL_ID_RE = /^[a-zA-Z0-9._:@/-]{1,128}$/;

const VALID_DSH_FREQS = new Set(['once', 'daily', 'weekly', 'weekdays']);
const VALID_DSH_KINDS = new Set(['tasks', 'nodes', 'custom']);
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);

const VALID_LOCAL_SCHEDULE_TYPES = new Set([
  'cron',
  'interval',
  'daily',
  'weekdays',
  'weekly',
  'once',
]);
const VALID_LOCAL_TARGET_TYPES = new Set([
  'room_message',
  'dsh_role',
  'dsh_team',
  'dsh_acp',
]);
const VALID_NOTIFY_POLICIES = new Set(['always', 'only_on_issue']);
const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const PATROL_NOTIFY_POLICY_RE =
  /巡检|异常|告警|感知|监控|健康检查|安全检查|待办.*线索/i;
const REPORT_NOTIFY_POLICY_RE =
  /周报|日报|月报|季报|年报|简报|摘要|汇总|复盘报告|digest|weekly\s*report|daily\s*report/i;

const ACTIVE_MSG_STATUSES = new Set(['queued', 'running', 'streaming']);
const INTERACTIVE_BLOCKED_MSG_STATUSES = new Set([
  'pending_approval',
  'awaiting_user',
  'awaiting_user_approval',
  'awaiting_approval',
  'awaiting_input',
  'waiting_input',
  'waiting_user',
  'needs_input',
]);
const TERMINAL_MSG_STATUSES = new Set([
  'completed',
  'ok',
  'succeeded',
  'success',
  'failed',
  'error',
  'cancelled',
  'canceled',
  'timeout',
  'expired',
  'executor_unavailable',
  'quota_limited',
  'needs_reconciliation',
]);
const STALE_ORPHAN_RUN_MS = 2 * 60 * 60 * 1000;
export const MAX_RUN_SUMMARY_CHARS = 64000;

export const UNATTENDED_SCHEDULE_DIRECTIVE = [
  '【系统强制约束 · 无人值守定时执行模式（Unattended Scheduled Execution）】',
  '1. 本次为后台自动触发的定时任务，现场没有任何人类用户参与或在线回复。',
  '2. 严禁向用户提问、严禁追问澄清、严禁发起任何交互式选项 / ask_user / 审批弹窗 / 等待人工确认，也不得中途暂停等待反馈。',
  '3. 请一次性独立完成全部巡检、分析或汇总，直接输出一份完整、自包含、结构化的最终 Markdown 执行结果报告。',
  '4. 如遇高风险、破坏性或需要人工授权的变更操作，严禁阻塞或请求确认：请改为执行只读核查与影响评估，并在报告末尾列出「建议人工后续操作清单」（含可执行步骤/命令），供用户后续基于本结果主动开启新会话处理。',
].join('\n');

export const UNATTENDED_INTERACTIVE_ABORT_NOTE =
  '> ⚠️ **无人值守说明**：定时任务运行期间无人类参与，系统已自动结束交互/审批等待。如需进一步确认或执行受限操作，请点击「基于此结果开启会话」。';

export const SILENT_PATROL_PROTOCOL_DIRECTIVE = [
  '【无人值守自动归档与静默巡检协议】',
  '1. 若本次执行完毕后确认一切正常、无真实故障/无异常告警/无新增待办或无需用户处理事项：请在回复第一行以 `[ALL_CLEAR]` 开头，并用 1~2 句话极简说明核验正常即可，系统将自动静默归档，不产生未读提醒、不发邮件。',
  '2. 若发现任何真实故障、异常告警、证书临期、资源告急、需人工确认或新增需跟进待办：请在回复第一行以 `[ISSUE_FOUND]` 开头，清晰列出异常项、影响范围与建议处理措施，系统将保留未读告警并按策略触发通知。',
].join('\n');

export function inferDefaultNotifyPolicy({ id = '', name = '', goal = '' } = {}) {
  const cleanName = String(name || '').trim();
  if (cleanName && REPORT_NOTIFY_POLICY_RE.test(cleanName)) {
    return 'always';
  }
  const cleanId = String(id || '').trim();
  if (cleanId.startsWith('sched_concern_') || cleanId.startsWith('sched_migrated_')) {
    return 'only_on_issue';
  }
  const combined = `${cleanName}\n${String(goal || '')}`;
  if (PATROL_NOTIFY_POLICY_RE.test(combined)) {
    return 'only_on_issue';
  }
  return 'always';
}

function normalizeNotifyPolicy(rawPolicy, fallbackSpec = null) {
  const clean = String(rawPolicy ?? '').trim().toLowerCase();
  if (VALID_NOTIFY_POLICIES.has(clean)) {
    return clean;
  }
  if (fallbackSpec && typeof fallbackSpec === 'object') {
    return inferDefaultNotifyPolicy(fallbackSpec);
  }
  return 'always';
}

function validateAlertEmailInput(rawEmail) {
  const clean = String(rawEmail ?? '').trim();
  if (!clean) return '';
  const parts = clean
    .split(/[,;\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  for (const addr of parts) {
    if (!EMAIL_RE.test(addr)) {
      throw makeHttpError(400, `告警收件邮箱格式无效: ${addr}`);
    }
  }
  return parts.join(', ');
}

function parseAutoArchiveWhenClear(rawValue, fallback = true) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return fallback ? 1 : 0;
  }
  if (typeof rawValue === 'boolean') {
    return rawValue ? 1 : 0;
  }
  if (typeof rawValue === 'number') {
    return rawValue !== 0 ? 1 : 0;
  }
  const norm = String(rawValue).trim().toLowerCase();
  if (['0', 'false', 'no', 'off'].includes(norm)) return 0;
  if (['1', 'true', 'yes', 'on'].includes(norm)) return 1;
  return fallback ? 1 : 0;
}

const NO_ISSUE_INSPECTION_PATTERNS = [
  /无异常/,
  /一切正常/,
  /均在线且实测响应正常/,
  /全部正常/,
  /总体状态[^\n]{0,12}(?:健康|正常|良好)/,
  /(?:状态|运行|整体)(?:健康|正常)/,
  /(?:安全)?(?:异常|故障|告警)(?:巡检|检测|排查|感知|核验)\s*(?:[：:]\s*)?正常/,
  /无(?:任何)?(?:紧急|高危|严重|新增|临期)?告警/,
  /未(?:发现|检出|检测到|见)(?:任何)?(?:新增|遗漏|需处理|待处理)?(?:异常|故障|告警|待办|风险|需处理|待处理)/,
  /真实服务不可达告警\s*[：:]\s*无/,
  /SSL\s*证书临期告警\s*[：:]\s*无/i,
  /明确待办(?:与项目线索)?\s*[（(]\s*0\s*条\s*[）)]/,
  /未识别到包含行动项/,
  /0\s*(?:条|个|项)\s*(?:异常|告警|故障|待办|待处理)/,
  /错误为\s*0\s*次/,
  /(?:无需|无须|不需要)(?:人工)?(?:立即)?(?:处理|介入|干预|升级|操作|更新)/,
  /无待处理(?:项|事项)?/,
  /无新增(?:待办|事项|告警|异常|或变更)/,
  /全部(?:最新|正常|健康|在线)/,
  /(?:均|已)(?:是|为)最新/,
  /\bno issues? found\b/i,
  /\bno action (?:required|needed)\b/i,
  /\ball clear\b/i,
];

const NEGATED_ISSUE_SCRUB_PATTERNS = [
  /(?:^|\n)\s*#{1,6}\s*[^\n]*(?:巡检结论与告警评估|巡检结论|告警评估|异常评估|异常检测|异常排查|异常巡检|安全巡检|健康检查|风险评估)[^\n]*/g,
  /(?:巡检结论与)?(?:告警评估|风险评估|异常评估)/g,
  /(?:安全)?(?:异常|故障|告警)(?:检测|排查|巡检|感知|评估|核验|监控)\s*(?:[：:]\s*)?(?:正常|通过|完成|健康|无异常|未见异常|OK)/gi,
  /(?:建议人工(?:后续)?操作(?:清单)?|后续操作(?:清单)?)\s*[：:]\s*(?:无|暂无|none\b)/gi,
  /(?:真实服务|服务|节点|主机|站点|端口|域名)?不可达(?:告警|异常|服务|节点)?\s*[：:]\s*(?:无|0\b|暂无|未发现|none\b)/gi,
  /(?:SSL\s*)?证书(?:临期|过期|已过期)(?:告警|异常|提示)?\s*[：:]\s*(?:无|0\b|暂无|未发现|none\b)/gi,
  /(?:离线|宕机|故障|不可达|严重告警|高危告警|紧急告警|巡检告警|故障告警|异常告警|临期告警|安全告警|告警|异常|待办|待处理(?:项|事项)?|风险|错误|失败|问题)(?:节点|主机|服务|数量|告警|记录|项|数|事件)?\s*[：:]\s*(?:无|0\b|暂无|未发现|未检出|none\b|0\s*(?:台|个|项|条|次|起|处))/gi,
  /(?:无|没有|零|0\s*(?:台|个|项|条|次|起|处)?|未发现(?:任何)?|未检出(?:任何)?|未检测到(?:任何)?|未见(?:任何)?)\s*(?:新增|遗漏|真实|有效|待处理|未处理)?(?:服务|节点|主机|站点)?(?:紧急告警|高危告警|严重告警|巡检告警|故障告警|异常告警|安全告警|临期告警|不可达|离线|宕机|故障|异常|告警|待办(?:事项)?|待处理(?:项|事项)?|风险|漏洞|错误|失败|变更|更新|过期证书|证书过期|证书已过期)/gi,
  /(?:发现|检测到|检出|存在|新增|出现|共|计)\s*0\s*(?:台|个|项|条|次|起|处)\s*(?:新增|遗漏|未处理|待处理|严重|高危|紧急|重要|明确)?(?:异常|告警|待办|故障|风险|错误|问题|线索|离线|不可达|宕机|过期|失败)/gi,
  /(?:nginx|caddy|openlucky|反代|反向代理|网关|上游|HTTP)?\s*50[234](?:\s*\/\s*50[234])*\s*(?:错误|报错|告警|异常)?\s*(?:为|共|计|[：:])\s*0\s*(?:次|条|个)?/gi,
  /(?:无|没有|0\s*(?:次|条|个)?)\s*(?:nginx|caddy|openlucky|反代|反向代理|网关|上游|HTTP)?\s*50[234](?:\s*\/\s*50[234])*/gi,
  /未(?:出现|发生|检测到|检出|发现|识别到)(?:任何)?[^\n。；;]{0,28}(?:不可达|离线|宕机|50[234]|异常|告警|故障|过期|失败|风险|待办|需处理|待处理)/gi,
  /不(?:存在|需要)[^\n。；;]{0,18}(?:立即处理|人工处理|人工介入|升级|离线|不可达|宕机|异常|告警|待办|操作)/gi,
  /(?:无需|无须|不需要)(?:人工)?(?:立即)?(?:处理|干预|介入|升级|操作|关注|更新)/gi,
  /\bno\s+(?:critical\s+|urgent\s+|active\s+)?(?:alerts?|issues?|errors?|failures?|outages?|action\s+(?:required|needed))\b/gi,
];

const ACTIVE_ISSUE_INSPECTION_PATTERNS = [
  /巡检告警|严重告警|高危告警|紧急告警|故障告警|异常告警|触发告警/,
  /(?:发现|检测到|存在|新增|出现)\s*[1-9]\d*\s*(?:条|个|项|台|处|次|起)\s*(?:新增|遗漏|未处理|待处理|严重|高危|紧急|重要|明确)?(?:异常|告警|待办|故障|风险|错误|问题|线索|离线|不可达|宕机|过期|失败)/,
  /明确待办(?:与项目线索)?\s*[（(]\s*[1-9]\d*\s*条\s*[）)]/,
  /(?:节点|主机|宿主机|VM|VPS|容器|服务|NAS|网关|代理)[^\n。；;]{0,24}(?:离线|宕机|不可达|失联|崩溃|无响应|超时|拒绝连接)/i,
  /(?:离线|宕机|不可达)(?:\s*[：:]\s*[^\s无0暂无]|(?=\s*[，,。；;！!\n]|$))/,
  /(?:磁盘|存储|内存|CPU|负载|水位)[^\n。；;]{0,18}(?:满|爆满|不足|告警|告急|超过\s*(?:85|9\d)%|占用\s*(?:9\d|100)%|使用率\s*(?:9\d|100)%)/i,
  /证书[^\n。；;]{0,16}(?:已过期|即将过期|将在\s*(?:[0-9]|1[0-4])\s*天内?后?过期|过期|失效|剩余\s*(?:[0-9]|1[0-4])\s*天)/,
  /(?:需要|需|请|建议)(?:立即|尽快|马上)?(?:人工(?:处理|介入|排查|确认|干预|审核|操作)|(?:立即|尽快|马上)(?:处理|排查|修复|介入|扩容|重启|续签))/,
  /执行失败|巡检失败|检查失败|探测失败|连接失败|备份失败/,
  /(?:HTTP\s*)?50[234]\s*(?:错误|报错|告警|异常)?\s*[（(]?\s*[1-9]\d*\s*(?:次|条|个)?/i,
  /(?:出现|发生|累计|共)\s*[1-9]\d*\s*(?:次|条|个)\s*(?:HTTP\s*)?50[234]/i,
  /(?:nginx|caddy|openlucky|反代|反向代理|网关|上游|upstream|gateway|proxy|http)\s*(?:返回|出现|报错|状态码|错误)?\s*50[234]\b/i,
  /\b50[234]\s*(?:Bad\s+Gateway|Service\s+Unavailable|Gateway\s+Timeout|错误|报错|告警|异常)/i,
  /(?:发现|存在)(?:异常|故障|问题|漏洞|安全风险|入侵|攻击)/,
  /\b(?:critical alert|service down|unreachable|offline|outage|disk full|cert(?:ificate)? expired|action required|issues?\s+found)\b/i,
];

function scrubNegatedIssuePhrases(text) {
  let scrubbed = String(text || '');
  for (const re of NEGATED_ISSUE_SCRUB_PATTERNS) {
    scrubbed = scrubbed.replace(re, ' ');
  }
  return scrubbed;
}

export function detectInspectionOutcome(summary, status = 'completed') {
  const normStatus = String(status || '').trim().toLowerCase();
  if (normStatus !== 'completed') {
    return 'failed';
  }
  const text = String(summary || '').trim();
  if (!text) {
    return 'normal';
  }
  if (
    /\[ISSUE_FOUND\]/i.test(text) ||
    text.includes(UNATTENDED_INTERACTIVE_ABORT_NOTE) ||
    text.includes('原待确认项（已自动跳过阻塞）')
  ) {
    return 'issue_found';
  }
  if (/\[(?:ALL_CLEAR|NO_ISSUE|SILENT_OK)\]/i.test(text)) {
    return 'silent_ok';
  }

  const scrubbed = scrubNegatedIssuePhrases(text);
  const hasActiveIssue = ACTIVE_ISSUE_INSPECTION_PATTERNS.some((re) => re.test(scrubbed));
  if (hasActiveIssue) {
    return 'issue_found';
  }

  const hasNoIssueSignal = NO_ISSUE_INSPECTION_PATTERNS.some((re) => re.test(text));
  if (hasNoIssueSignal) {
    return 'silent_ok';
  }

  return 'normal';
}

export function isNoIssueInspectionResult(summary, status = 'completed') {
  return detectInspectionOutcome(summary, status) === 'silent_ok';
}

export function buildUnattendedSchedulePrompt(
  goal,
  { scheduleName = '', notifyPolicy = undefined, autoArchiveWhenClear = true } = {}
) {
  const cleanGoal = String(goal || '').trim();
  const header = scheduleName ? `[定时任务: ${String(scheduleName).trim()}]` : '[定时任务]';
  const effectivePolicy =
    notifyPolicy === 'only_on_issue' || notifyPolicy === 'always'
      ? notifyPolicy
      : inferDefaultNotifyPolicy({ name: scheduleName, goal: cleanGoal });
  const shouldInjectProtocol =
    (effectivePolicy === 'only_on_issue' || autoArchiveWhenClear !== false) &&
    !cleanGoal.includes('[ALL_CLEAR]');
  const patrolSuffix = shouldInjectProtocol
    ? `\n\n${SILENT_PATROL_PROTOCOL_DIRECTIVE}`
    : '';
  if (cleanGoal.includes('无人值守定时执行模式')) {
    return `${header}\n\n${cleanGoal}${patrolSuffix}`;
  }
  return `${header}\n\n${UNATTENDED_SCHEDULE_DIRECTIVE}${patrolSuffix}\n\n### 任务目标与指令\n${cleanGoal}`;
}

function safeParseJson(raw, fallback = null) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export function resolveScheduleExecutionRoom(db, rawRoomId = '') {
  if (!db?.db) return null;
  const cleanRoomId = String(rawRoomId || '').trim();
  try {
    if (cleanRoomId) {
      const exact = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(cleanRoomId);
      if (exact) return exact;
    }
    const assistantRoom = db.db
      .prepare('SELECT * FROM agent_chat_rooms WHERE id = ?')
      .get(ASSISTANT_ROOM_ID);
    if (assistantRoom) return assistantRoom;

    const nonArchived = db.db
      .prepare(
        "SELECT * FROM agent_chat_rooms WHERE COALESCE(archived, 0) = 0 AND COALESCE(kind, 'channel') != 'subagent' ORDER BY pinned DESC, created_at ASC LIMIT 1"
      )
      .get();
    if (nonArchived) return nonArchived;

    return (
      db.db
        .prepare('SELECT * FROM agent_chat_rooms ORDER BY pinned DESC, created_at ASC LIMIT 1')
        .get() || null
    );
  } catch {
    return null;
  }
}

const initializedScheduleDbs = new WeakSet();
const _runningIds = new Set();

let _lastPlanTs36 = '';
let _planSubSeq = 0;

function makeHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function resolveAndValidateScheduleRoomRole(
  db,
  { targetType, rawRoomId = '', rawRoleId = '', allowMissingRoomFallback = false } = {}
) {
  const cleanRoomId = String(rawRoomId || '').trim();
  const cleanRoleId = String(rawRoleId || '').trim();
  if (targetType !== 'room_message') {
    const roleId = cleanRoleId || 'chief';
    if (!SAFE_PLAN_ID_RE.test(roleId)) {
      throw makeHttpError(400, 'roleId 格式无效');
    }
    return { roomId: cleanRoomId, roleId, roomRow: null };
  }

  ensureAgentChatSchema(db);
  const candidateRoomId = cleanRoomId || DEFAULT_ROOM_ID;
  let roomRow = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(candidateRoomId);
  const shouldFallback =
    !roomRow && (allowMissingRoomFallback || !cleanRoomId || cleanRoomId === DEFAULT_ROOM_ID);
  if (shouldFallback) {
    roomRow = resolveScheduleExecutionRoom(db, cleanRoomId);
  }
  if (!roomRow) {
    if (allowMissingRoomFallback) {
      const fallbackRoleId = cleanRoleId || 'chief';
      if (!SAFE_PLAN_ID_RE.test(fallbackRoleId)) {
        throw makeHttpError(400, 'roleId 格式无效');
      }
      return { roomId: '', roleId: fallbackRoleId, roomRow: null };
    }
    throw makeHttpError(404, '目标会话已不存在');
  }
  const effectiveRoomId = String(roomRow.id || candidateRoomId).trim();

  const kind = String(roomRow.kind || 'channel').trim().toLowerCase();
  const defaultRoleId = String(roomRow.default_role_id || '').trim();
  let memberRoleIds = [];
  try {
    const parsed = JSON.parse(roomRow.member_role_ids_json || '[]');
    if (Array.isArray(parsed)) {
      memberRoleIds = parsed.map((id) => String(id || '').trim()).filter(Boolean);
    }
  } catch {
    memberRoleIds = [];
  }

  let resolvedRoleId = '';
  if (kind === 'dm') {
    const lockedDmRole = defaultRoleId || memberRoleIds[0] || '';
    if (!lockedDmRole) {
      throw makeHttpError(400, '目标 1v1 私聊会话未绑定有效角色');
    }
    if (!allowMissingRoomFallback && cleanRoleId && cleanRoleId !== lockedDmRole) {
      throw makeHttpError(400, `1v1 私聊定时任务仅允许绑定当前会话角色「${lockedDmRole}」`);
    }
    resolvedRoleId = lockedDmRole;
  } else if (kind === 'assistant' || effectiveRoomId === ASSISTANT_ROOM_ID) {
    resolvedRoleId = cleanRoleId || 'chief';
  } else {
    const candidateRoleId = cleanRoleId || defaultRoleId || memberRoleIds[0] || '';
    if (!candidateRoleId || !memberRoleIds.includes(candidateRoleId)) {
      if (allowMissingRoomFallback || shouldFallback) {
        resolvedRoleId = defaultRoleId || memberRoleIds[0] || 'chief';
      } else {
        throw makeHttpError(400, `角色 ${candidateRoleId || '(空)'} 不是目标频道的成员，无法绑定定时任务`);
      }
    } else {
      resolvedRoleId = candidateRoleId;
    }
  }

  if (!SAFE_PLAN_ID_RE.test(resolvedRoleId)) {
    throw makeHttpError(400, 'roleId 格式无效');
  }

  return { roomId: effectiveRoomId, roleId: resolvedRoleId, roomRow };
}

function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function nextDshPlanId() {
  const ts36 = Date.now().toString(36);
  if (ts36 !== _lastPlanTs36) {
    _lastPlanTs36 = ts36;
    _planSubSeq = 0;
    return `plan_${ts36}`;
  }
  _planSubSeq += 1;
  return `plan_${ts36}_${_planSubSeq.toString(36)}`.slice(0, 65);
}

const SKILL_GITHUB_SYNC_SEED_KEY = 'skill_github_sync_schedule_seeded_v1';
const SKILL_GITHUB_SYNC_SCHEDULE_ID = 'sched_skill_github_sync_weekly';
const SKILL_GITHUB_SYNC_SCHEDULE_NAME = 'Skill GitHub 源定期检查与升级评估';
const SKILL_GITHUB_SYNC_SCHEDULE_GOAL = [
  '### 巡检目标',
  '- 定期检查已配置 **GitHub 源码链接（sourceUrl）** 的 Skill，拉取上游最新提交、Release 或 `SKILL.md` 内容并与当前本地 Skill 指令比对差异。',
  '',
  '### 评估与决策原则',
  '- **自主判断是否值得升级**：综合评估上游变更的功能价值、稳定性改进、兼容性及与本地定制规则的冲突风险。',
  '- **严禁盲目覆盖**：若本地 Skill 包含个性化定制，优先做增量合并评估，不直接覆盖。',
  '',
  '### 输出形式',
  '- 按 **建议升级（低风险）**、**需人工确认（含破坏性/较大变更）**、**无需更新** 分组汇总，并附上每个变更的要点摘要与上游链接，方便一键决定是否应用升级。',
].join('\n');

export function seedDefaultSkillGithubSyncSchedule(db) {
  if (!db?.db) return false;

  const hasSettingsTable = Boolean(
    db.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
      .get()
  );
  if (hasSettingsTable) {
    const seeded = db.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(SKILL_GITHUB_SYNC_SEED_KEY);
    if (seeded) return false;
  }

  const existing = db.db
    .prepare('SELECT id FROM agent_chat_schedules WHERE id = ? OR name = ? LIMIT 1')
    .get(SKILL_GITHUB_SYNC_SCHEDULE_ID, SKILL_GITHUB_SYNC_SCHEDULE_NAME);

  let inserted = false;
  if (!existing) {
    let roomId = 'room-assistant-main';
    try {
      const hasRoomsTable = Boolean(
        db.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_chat_rooms'")
          .get()
      );
      if (hasRoomsTable) {
        const assistantRoom = db.db
          .prepare('SELECT id FROM agent_chat_rooms WHERE id = ?')
          .get('room-assistant-main');
        if (!assistantRoom) {
          const firstRoom = db.db
            .prepare('SELECT id FROM agent_chat_rooms ORDER BY rowid ASC LIMIT 1')
            .get();
          if (firstRoom?.id) {
            roomId = String(firstRoom.id);
          }
        }
      }
    } catch {
      roomId = 'room-assistant-main';
    }

    const nowMs = Date.now();
    const ts = nowIso(nowMs);
    const nextRunAt = computeNextRunMs(
      { scheduleType: 'weekly', weekday: 1, timeHm: '10:00' },
      nowMs
    );

    const res = db.db
      .prepare(`
        INSERT OR IGNORE INTO agent_chat_schedules (
          id, name, goal, schedule_type, cron_expr, interval_minutes, time_hm, date_ymd, weekday,
          target_type, room_id, role_id, model, effort, enabled, finished,
          notify_policy, alert_email,
          next_run_at, last_run_at, last_status, created_at, updated_at
        ) VALUES (?, ?, ?, 'weekly', '', 0, '10:00', '', 1, 'room_message', ?, 'chief', '', 'medium', 1, 0, 'only_on_issue', '', ?, NULL, '', ?, ?)
      `)
      .run(
        SKILL_GITHUB_SYNC_SCHEDULE_ID,
        SKILL_GITHUB_SYNC_SCHEDULE_NAME,
        SKILL_GITHUB_SYNC_SCHEDULE_GOAL,
        roomId,
        nextRunAt,
        ts,
        ts
      );
    inserted = Number(res?.changes || 0) > 0;
  }

  if (hasSettingsTable) {
    db.db
      .prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)')
      .run(SKILL_GITHUB_SYNC_SEED_KEY, '1');
  }

  return inserted;
}

// =============================================================================
// Silent Patrol Email Alerting (Zero External Dependencies)
// =============================================================================

let _customInspectionEmailSender = null;

export function setInspectionEmailSender(fn) {
  _customInspectionEmailSender = typeof fn === 'function' ? fn : null;
}

function readDbSettingString(db, key) {
  if (!db?.db || !key) return '';
  try {
    const row = db.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
    if (!row || row.value_json === undefined || row.value_json === null) return '';
    const raw = String(row.value_json).trim();
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed.trim();
      if (parsed && typeof parsed === 'object') {
        return String(parsed.value ?? parsed.email ?? parsed.url ?? '').trim();
      }
      return '';
    } catch {
      return raw;
    }
  } catch {
    return '';
  }
}

function readConfiguredDshUrl(db) {
  if (db?.db) {
    try {
      const row = db.db
        .prepare("SELECT value FROM agent_chat_config WHERE key = 'dsh_url'")
        .get();
      const val = String(row?.value || '').trim();
      if (val) return val;
    } catch {
      // agent_chat_config table may not exist in isolated unit tests
    }
  }
  const cfgUrl = String(db?.config?.dsh?.url || '').trim();
  if (cfgUrl) return cfgUrl;
  return String(process.env.DSH_URL || '').trim();
}

function postJsonAlertWebhook(urlStr, payload, { timeoutMs = 15000, headers = {} } = {}) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      resolve({ ok: false, status: 0, error: `无效的告警 Webhook URL: ${urlStr}` });
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const bodyStr = JSON.stringify(payload ?? {});
    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(bodyStr),
          Connection: 'close',
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = Number(res.statusCode || 0);
          if (status >= 200 && status < 300) {
            resolve({ ok: true, status, text });
          } else {
            resolve({
              ok: false,
              status,
              error: `Webhook 返回 HTTP ${status}${text ? `: ${text.slice(0, 200)}` : ''}`,
            });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('告警 Webhook 请求超时'));
    });
    req.on('error', (err) => {
      resolve({ ok: false, status: 0, error: String(err?.message || err || '网络请求失败') });
    });
    req.write(bodyStr);
    req.end();
  });
}

function writeDbSettingString(db, key, value) {
  if (!db?.db || !key || !value) return;
  try {
    db.db
      .prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)')
      .run(String(key), JSON.stringify(String(value)));
  } catch {
    // ignore if settings table unavailable in isolated unit tests
  }
}

export function extractEmailAddressFromHeader(rawValue) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return '';
  const angleMatch = raw.match(/<([^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+)>/);
  if (angleMatch && EMAIL_RE.test(angleMatch[1])) {
    return angleMatch[1].trim().toLowerCase();
  }
  const bareMatch = raw.match(/([^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+)/);
  if (bareMatch && EMAIL_RE.test(bareMatch[1])) {
    return bareMatch[1].trim().toLowerCase();
  }
  return '';
}

function extractGmailItemsForAddressDiscovery(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.messages)) return data.messages;
  if (Array.isArray(data.items)) return data.items;
  if (Array.isArray(data.emails)) return data.emails;
  if (data.data && data.data !== data) {
    const inner = extractGmailItemsForAddressDiscovery(data.data);
    if (inner.length > 0) return inner;
  }
  if (data.result) {
    const inner = extractGmailItemsForAddressDiscovery(data.result);
    if (inner.length > 0) return inner;
  }
  if (Array.isArray(data.content)) {
    for (const part of data.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        try {
          const parsed = JSON.parse(part.text);
          const inner = extractGmailItemsForAddressDiscovery(parsed);
          if (inner.length > 0) return inner;
        } catch {
          // ignore non-json text part
        }
      }
    }
  }
  return [];
}

function extractAccountEmailFromGmailResponse(data, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 4) return '';
  for (const key of ['email', 'accountEmail', 'account_email', 'userEmail', 'user_email', 'mailbox']) {
    const candidate = extractEmailAddressFromHeader(data[key]);
    if (candidate && !/no-?reply|mailer-daemon|postmaster@/i.test(candidate)) {
      return candidate;
    }
  }
  if (data.data && data.data !== data) {
    const inner = extractAccountEmailFromGmailResponse(data.data, depth + 1);
    if (inner) return inner;
  }
  if (data.result && data.result !== data) {
    const inner = extractAccountEmailFromGmailResponse(data.result, depth + 1);
    if (inner) return inner;
  }
  if (Array.isArray(data.content)) {
    for (const part of data.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        try {
          const parsed = JSON.parse(part.text);
          const inner = extractAccountEmailFromGmailResponse(parsed, depth + 1);
          if (inner) return inner;
        } catch {
          // ignore non-json text part
        }
      }
    }
  }
  return '';
}

export async function resolveAutoAlertEmailRecipient(
  db,
  { gmailUrl = '', gmailCaller = null } = {}
) {
  const cached = extractEmailAddressFromHeader(readDbSettingString(db, 'schedule_alert_email_auto'));
  if (cached) return cached;

  const callGmail = typeof gmailCaller === 'function' ? gmailCaller : callHost12GmailControlPlane;
  const probes = [
    { query: 'in:sent', fields: ['from', 'sender'] },
    { query: 'in:inbox', fields: ['to', 'deliveredTo', 'delivered_to', 'recipient'] },
  ];

  for (const probe of probes) {
    try {
      const res = await callGmail(db, {
        tool: 'gmail_search',
        arguments: { query: probe.query, limit: 3 },
        timeoutMs: 10000,
        ...(gmailUrl ? { endpointUrl: gmailUrl } : {}),
      });
      if (!res?.ok) continue;
      // Host 12 Gmail Control Plane returns the authenticated owner's email directly in data.email
      const accountEmail = extractAccountEmailFromGmailResponse(res.data);
      if (accountEmail) {
        writeDbSettingString(db, 'schedule_alert_email_auto', accountEmail);
        return accountEmail;
      }
      const items = extractGmailItemsForAddressDiscovery(res.data);
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        for (const field of probe.fields) {
          const email = extractEmailAddressFromHeader(item[field]);
          if (email && !/no-?reply|mailer-daemon|postmaster@/i.test(email)) {
            writeDbSettingString(db, 'schedule_alert_email_auto', email);
            return email;
          }
        }
      }
    } catch {
      // ignore discovery errors and continue fallback chain
    }
  }
  return '';
}

function persistAlertEmailStatus(db, runId, statusValue) {
  if (!db?.db || !runId) return;
  try {
    db.db
      .prepare('UPDATE agent_chat_schedule_runs SET alert_email_status = ? WHERE id = ?')
      .run(String(statusValue || ''), runId);
  } catch {
    // ignore if DB is closed or column unavailable
  }
}

export async function sendInspectionAlertEmail(
  db,
  { schedule = {}, run = {}, summary = '', error = '', sender = null, gmailCaller = null } = {}
) {
  const scheduleId = String(schedule?.id || run?.scheduleId || run?.schedule_id || '').trim();
  const scheduleName =
    String(schedule?.name || run?.title || '定时巡检')
      .replace(/^\[定时\]\s*/, '')
      .trim() || '定时巡检';
  const runId = String(run?.id || '').trim();
  const runStatus = String(run?.status || (error ? 'failed' : 'completed')).trim() || 'completed';

  let to = String(
    schedule?.alertEmail ||
      schedule?.alert_email ||
      readDbSettingString(db, 'schedule_alert_email') ||
      process.env.ALERT_EMAIL_TO ||
      ''
  ).trim();

  const subject = `[Kuro Hub 巡检告警] ${scheduleName}`;
  const startedAtMs = Number(run?.startedAt ?? run?.started_at ?? Date.now());
  const finishedAtMs = Number(run?.finishedAt ?? run?.finished_at ?? Date.now());
  const bodyLines = [
    `巡检任务：${scheduleName}${scheduleId ? ` (${scheduleId})` : ''}`,
    `执行状态：${runStatus === 'failed' ? '执行失败 (failed)' : '发现异常 (issue_found)'}`,
    `执行记录：${runId || '(unknown)'}`,
    `触发时间：${Number.isFinite(startedAtMs) && startedAtMs > 0 ? new Date(startedAtMs).toISOString() : nowIso()}`,
    `完成时间：${Number.isFinite(finishedAtMs) && finishedAtMs > 0 ? new Date(finishedAtMs).toISOString() : nowIso()}`,
  ];
  if (error) {
    bodyLines.push('', '=== 错误信息 ===', String(error).trim());
  }
  if (summary) {
    bodyLines.push('', '=== 巡检结果摘要 ===', String(summary).trim().slice(0, 8000));
  }
  const text = bodyLines.join('\n');

  const effectiveSender =
    typeof sender === 'function'
      ? sender
      : typeof _customInspectionEmailSender === 'function'
        ? _customInspectionEmailSender
        : null;

  try {
    if (effectiveSender) {
      const maybePromise = effectiveSender({
        to,
        subject,
        text,
        scheduleId,
        scheduleName,
        runId,
        status: runStatus,
        summary: String(summary || ''),
        error: String(error || ''),
        schedule,
        run,
      });
      const res =
        maybePromise && typeof maybePromise.then === 'function'
          ? await maybePromise
          : maybePromise;
      if (res && res.skipped && res.reason === 'unconfigured') {
        persistAlertEmailStatus(db, runId, 'unconfigured');
        return { ok: false, status: 'unconfigured', skipped: true, reason: 'unconfigured' };
      }
      if (res && res.ok === false) {
        persistAlertEmailStatus(db, runId, 'failed');
        return {
          ok: false,
          status: 'failed',
          transport: 'custom',
          error: String(res.error || '自定义邮件发送器返回失败'),
        };
      }
      persistAlertEmailStatus(db, runId, 'sent');
      return { ok: true, status: 'sent', transport: 'custom', to, subject, data: res ?? { ok: true } };
    }

    const gmailUrl = String(process.env.GMAIL_CONTROL_PLANE_URL || '').trim();
    const dshUrl = readConfiguredDshUrl(db);
    const hasGmailTransport = Boolean(gmailUrl || dshUrl || typeof gmailCaller === 'function');
    const callGmail = typeof gmailCaller === 'function' ? gmailCaller : callHost12GmailControlPlane;

    if (hasGmailTransport && !to) {
      to = await resolveAutoAlertEmailRecipient(db, { gmailUrl, gmailCaller: callGmail });
    }

    if (hasGmailTransport && to) {
      const gmailRes = await callGmail(db, {
        tool: 'gmail_send_email',
        arguments: {
          to,
          subject,
          body: text,
        },
        timeoutMs: 15000,
        ...(gmailUrl ? { endpointUrl: gmailUrl } : {}),
      });
      if (gmailRes?.ok) {
        persistAlertEmailStatus(db, runId, 'sent');
        return { ok: true, status: 'sent', transport: 'gmail', to, subject, data: gmailRes.data ?? null };
      }
      if (!gmailRes?.skipped) {
        persistAlertEmailStatus(db, runId, 'failed');
        return {
          ok: false,
          status: 'failed',
          transport: 'gmail',
          to,
          subject,
          error: String(gmailRes?.error || 'Gmail 告警邮件发送失败'),
        };
      }
    }

    const webhookUrl = String(
      process.env.ALERT_EMAIL_WEBHOOK_URL || readDbSettingString(db, 'alert_email_webhook_url') || ''
    ).trim();
    if (webhookUrl) {
      const hookRes = await postJsonAlertWebhook(webhookUrl, {
        to,
        subject,
        text,
        scheduleId,
        runId,
        status: runStatus,
      });
      if (hookRes?.ok) {
        persistAlertEmailStatus(db, runId, 'sent');
        return { ok: true, status: 'sent', transport: 'webhook', to, subject };
      }
      persistAlertEmailStatus(db, runId, 'failed');
      return {
        ok: false,
        status: 'failed',
        transport: 'webhook',
        to,
        subject,
        error: String(hookRes?.error || '告警 Webhook 发送失败'),
      };
    }

    persistAlertEmailStatus(db, runId, 'unconfigured');
    return {
      ok: false,
      status: 'unconfigured',
      skipped: true,
      reason: to ? 'no_mail_transport' : 'no_recipient',
    };
  } catch (err) {
    persistAlertEmailStatus(db, runId, 'failed');
    return {
      ok: false,
      status: 'failed',
      error: String(err?.message || err || '巡检告警邮件发送异常'),
    };
  }
}

function lookupSchedulePolicyRow(db, scheduleId) {
  if (!db?.db || !scheduleId) return null;
  try {
    return (
      db.db
        .prepare(
          'SELECT id, name, goal, notify_policy, alert_email, auto_archive_when_clear FROM agent_chat_schedules WHERE id = ?'
        )
        .get(scheduleId) || null
    );
  } catch {
    try {
      return (
        db.db
          .prepare(
            'SELECT id, name, goal, notify_policy, alert_email FROM agent_chat_schedules WHERE id = ?'
          )
          .get(scheduleId) || null
      );
    } catch {
      try {
        return (
          db.db
            .prepare('SELECT id, name, goal FROM agent_chat_schedules WHERE id = ?')
            .get(scheduleId) || null
        );
      } catch {
        return null;
      }
    }
  }
}

export function hasPendingActionableArtifacts(
  db,
  { roomId = '', messageId = '', runId = '', startedAt = null, msgRow = null } = {}
) {
  if (!db?.db) return false;
  const cleanMsgId = String(messageId || '').trim();
  const linkedMsg = msgRow || (cleanMsgId ? lookupLinkedMessageRow(db, cleanMsgId) : null);
  if (linkedMsg && detectInteractivePauseOnMessage(linkedMsg).isBlocked) {
    return true;
  }

  const effectiveRoomId = String(roomId || linkedMsg?.room_id || '').trim();
  let effectiveStartedAtMs =
    startedAt !== null && startedAt !== undefined && Number.isFinite(Number(startedAt)) && Number(startedAt) > 0
      ? Number(startedAt)
      : null;
  const cleanRunId = String(runId || '').trim();
  if (!effectiveStartedAtMs && cleanRunId) {
    try {
      const runInfo = db.db
        .prepare('SELECT started_at FROM agent_chat_schedule_runs WHERE id = ?')
        .get(cleanRunId);
      if (runInfo?.started_at && Number.isFinite(Number(runInfo.started_at)) && Number(runInfo.started_at) > 0) {
        effectiveStartedAtMs = Number(runInfo.started_at);
      }
    } catch {
      // ignore if runs table unavailable
    }
  }

  try {
    const hasTodosTable = Boolean(
      db.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_chat_todos'")
        .get()
    );
    if (!hasTodosTable) return false;

    if (cleanMsgId) {
      const msgTodo = db.db
        .prepare(
          `SELECT 1 FROM agent_chat_todos
           WHERE message_id = ?
             AND LOWER(COALESCE(status, 'todo')) NOT IN ('done', 'completed', 'cancelled', 'canceled')
           LIMIT 1`
        )
        .get(cleanMsgId);
      if (msgTodo) return true;
    }

    if (effectiveRoomId) {
      if (effectiveStartedAtMs) {
        const startedIso = new Date(effectiveStartedAtMs).toISOString();
        const roomTodo = db.db
          .prepare(
            `SELECT 1 FROM agent_chat_todos
             WHERE room_id = ?
               AND created_at >= ?
               AND LOWER(COALESCE(status, 'todo')) NOT IN ('done', 'completed', 'cancelled', 'canceled')
             LIMIT 1`
          )
          .get(effectiveRoomId, startedIso);
        if (roomTodo) return true;
      } else {
        const roomTodo = db.db
          .prepare(
            `SELECT 1 FROM agent_chat_todos
             WHERE room_id = ?
               AND LOWER(COALESCE(status, 'todo')) NOT IN ('done', 'completed', 'cancelled', 'canceled')
             LIMIT 1`
          )
          .get(effectiveRoomId);
        if (roomTodo) return true;
      }
    }
  } catch {
    return false;
  }

  return false;
}

function markLinkedMessageAutoArchived(db, { messageId = '', roomId = '', finishedAt = Date.now() } = {}) {
  const cleanMsgId = String(messageId || '').trim();
  if (!db?.db || !cleanMsgId) return false;
  try {
    const row = db.db
      .prepare('SELECT id, room_id, meta_json FROM agent_chat_messages WHERE id = ?')
      .get(cleanMsgId);
    if (!row) return false;
    const prevMeta = safeParseJson(row.meta_json, {});
    const metaObj = prevMeta && typeof prevMeta === 'object' && !Array.isArray(prevMeta) ? prevMeta : {};
    if (metaObj.scheduleAutoArchived === true && metaObj.silentOk === true) {
      return false;
    }
    const nextMeta = {
      ...metaObj,
      scheduleAutoArchived: true,
      silentOk: true,
      autoArchivedAt: nowIso(finishedAt),
    };
    db.db
      .prepare('UPDATE agent_chat_messages SET meta_json = ? WHERE id = ?')
      .run(JSON.stringify(nextMeta), cleanMsgId);

    const targetRoomId = String(roomId || row.room_id || '').trim();
    if (targetRoomId) {
      try {
        const roomRow = db.db
          .prepare('SELECT archived FROM agent_chat_rooms WHERE id = ?')
          .get(targetRoomId);
        if (roomRow && !roomRow.archived) {
          emitAgentChatEvent('rooms_changed', {
            roomId: targetRoomId,
            action: 'schedule_auto_archived',
            at: nowIso(finishedAt),
          });
        }
      } catch {
        // ignore if rooms table unavailable
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveRunOutcomeAndSilence({
  notifyPolicy = 'always',
  autoArchiveWhenClear = true,
  status = 'completed',
  summary = '',
  finishedAt = Date.now(),
  hasActionableArtifacts = false,
  isDemoFallback = false,
} = {}) {
  const normStatus = String(status || '').trim().toLowerCase();
  const isOnlyOnIssue = notifyPolicy === 'only_on_issue';
  const allowAutoArchive = autoArchiveWhenClear !== false;

  if (normStatus !== 'completed') {
    return {
      outcome: 'failed',
      seenAt: null,
      alertEmailStatus: '',
      shouldSendAlertEmail: isOnlyOnIssue,
      autoArchived: false,
    };
  }

  if (hasActionableArtifacts) {
    return {
      outcome: 'issue_found',
      seenAt: null,
      alertEmailStatus: '',
      shouldSendAlertEmail: isOnlyOnIssue,
      autoArchived: false,
    };
  }

  const detected = detectInspectionOutcome(summary, normStatus);
  if (detected === 'issue_found') {
    return {
      outcome: 'issue_found',
      seenAt: null,
      alertEmailStatus: '',
      shouldSendAlertEmail: isOnlyOnIssue,
      autoArchived: false,
    };
  }

  const shouldAutoArchive =
    allowAutoArchive &&
    (detected === 'silent_ok' || (isOnlyOnIssue && !isDemoFallback));

  if (shouldAutoArchive) {
    return {
      outcome: 'silent_ok',
      seenAt: finishedAt,
      alertEmailStatus: 'skipped_ok',
      shouldSendAlertEmail: false,
      autoArchived: true,
    };
  }

  return {
    outcome: 'normal',
    seenAt: null,
    alertEmailStatus: '',
    shouldSendAlertEmail: false,
    autoArchived: false,
  };
}

// =============================================================================
// Schema Initialization (Idempotent)
// =============================================================================

export function ensureScheduleSchema(db) {
  if (!db?.db) return;
  if (initializedScheduleDbs.has(db.db)) return;

  db.db.exec(`
    CREATE TABLE IF NOT EXISTS agent_chat_schedules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      goal TEXT NOT NULL,
      schedule_type TEXT NOT NULL,
      cron_expr TEXT DEFAULT '',
      interval_minutes INTEGER DEFAULT 0,
      time_hm TEXT DEFAULT '09:00',
      date_ymd TEXT DEFAULT '',
      weekday INTEGER DEFAULT 1,
      target_type TEXT NOT NULL DEFAULT 'room_message',
      room_id TEXT DEFAULT '',
      role_id TEXT DEFAULT 'chief',
      model TEXT DEFAULT '',
      effort TEXT DEFAULT 'medium',
      enabled INTEGER NOT NULL DEFAULT 1,
      finished INTEGER NOT NULL DEFAULT 0,
      notify_policy TEXT NOT NULL DEFAULT 'always',
      alert_email TEXT NOT NULL DEFAULT '',
      auto_archive_when_clear INTEGER NOT NULL DEFAULT 1,
      next_run_at INTEGER,
      last_run_at INTEGER,
      last_status TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_chat_sched_due
      ON agent_chat_schedules(enabled, next_run_at);

    CREATE TABLE IF NOT EXISTS agent_chat_schedule_runs (
      id TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL,
      title TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      status TEXT NOT NULL,
      room_id TEXT DEFAULT '',
      message_id TEXT DEFAULT '',
      dsh_task_id TEXT DEFAULT '',
      model TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      error TEXT DEFAULT '',
      seen_at INTEGER DEFAULT NULL,
      outcome TEXT NOT NULL DEFAULT 'normal',
      alert_email_status TEXT NOT NULL DEFAULT '',
      followup_room_id TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_agent_chat_sched_runs_sid
      ON agent_chat_schedule_runs(schedule_id, started_at DESC);
  `);

  // Smooth online migration for agent_chat_schedules: notify_policy, alert_email & auto_archive_when_clear
  const schedCols = db.db.prepare('PRAGMA table_info(agent_chat_schedules)').all();
  const hasNotifyPolicyCol = schedCols.some((c) => c && c.name === 'notify_policy');
  const hasAlertEmailCol = schedCols.some((c) => c && c.name === 'alert_email');
  const hasAutoArchiveCol = schedCols.some((c) => c && c.name === 'auto_archive_when_clear');
  if (!hasNotifyPolicyCol) {
    db.db.exec(
      "ALTER TABLE agent_chat_schedules ADD COLUMN notify_policy TEXT NOT NULL DEFAULT 'always'"
    );
  }
  if (!hasAlertEmailCol) {
    db.db.exec(
      "ALTER TABLE agent_chat_schedules ADD COLUMN alert_email TEXT NOT NULL DEFAULT ''"
    );
  }
  if (!hasAutoArchiveCol) {
    db.db.exec(
      'ALTER TABLE agent_chat_schedules ADD COLUMN auto_archive_when_clear INTEGER NOT NULL DEFAULT 1'
    );
  }

  // Smooth online migration for agent_chat_schedule_runs: seen_at, outcome, alert_email_status, followup_room_id
  // Backfill historical completed/failed runs so old results don't explode the unread badge on upgrade.
  const runCols = db.db.prepare('PRAGMA table_info(agent_chat_schedule_runs)').all();
  const hasSeenAtCol = runCols.some((c) => c && c.name === 'seen_at');
  const hasOutcomeCol = runCols.some((c) => c && c.name === 'outcome');
  const hasAlertEmailStatusCol = runCols.some((c) => c && c.name === 'alert_email_status');
  const hasFollowupRoomIdCol = runCols.some((c) => c && c.name === 'followup_room_id');
  if (!hasSeenAtCol) {
    db.db.exec('ALTER TABLE agent_chat_schedule_runs ADD COLUMN seen_at INTEGER DEFAULT NULL');
    db.db.exec(`
      UPDATE agent_chat_schedule_runs
      SET seen_at = COALESCE(finished_at, started_at)
      WHERE status IN ('completed', 'failed') AND seen_at IS NULL
    `);
  }
  if (!hasOutcomeCol) {
    db.db.exec(
      "ALTER TABLE agent_chat_schedule_runs ADD COLUMN outcome TEXT NOT NULL DEFAULT 'normal'"
    );
  }
  if (!hasAlertEmailStatusCol) {
    db.db.exec(
      "ALTER TABLE agent_chat_schedule_runs ADD COLUMN alert_email_status TEXT NOT NULL DEFAULT ''"
    );
  }
  if (!hasFollowupRoomIdCol) {
    db.db.exec(
      "ALTER TABLE agent_chat_schedule_runs ADD COLUMN followup_room_id TEXT NOT NULL DEFAULT ''"
    );
  }

  // When notify_policy is first added to an existing DB:
  // 1) Auto-classify existing patrol/inspection schedules as 'only_on_issue'
  // 2) Silence existing unread all-clear patrol runs so upgrading clears the noise wall immediately
  if (!hasNotifyPolicyCol) {
    const existingScheds = db.db
      .prepare('SELECT id, name, goal FROM agent_chat_schedules')
      .all();
    const updatePolicyStmt = db.db.prepare(
      'UPDATE agent_chat_schedules SET notify_policy = ? WHERE id = ?'
    );
    for (const s of existingScheds) {
      const inferred = inferDefaultNotifyPolicy(s);
      if (inferred === 'only_on_issue') {
        updatePolicyStmt.run('only_on_issue', s.id);
      }
    }

    const unreadPatrolRuns = db.db
      .prepare(`
        SELECT r.id, r.summary, r.finished_at, r.started_at
        FROM agent_chat_schedule_runs r
        INNER JOIN agent_chat_schedules s ON s.id = r.schedule_id
        WHERE s.notify_policy = 'only_on_issue'
          AND r.status = 'completed'
          AND r.seen_at IS NULL
      `)
      .all();
    const silenceRunStmt = db.db.prepare(`
      UPDATE agent_chat_schedule_runs
      SET outcome = 'silent_ok',
          alert_email_status = 'skipped_ok',
          seen_at = COALESCE(finished_at, started_at)
      WHERE id = ?
    `);
    for (const r of unreadPatrolRuns) {
      if (isNoIssueInspectionResult(r.summary, 'completed')) {
        silenceRunStmt.run(r.id);
      }
    }
  }

  db.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_chat_sched_runs_unread
      ON agent_chat_schedule_runs(schedule_id, status, seen_at);
  `);

  seedDefaultSkillGithubSyncSchedule(db);

  initializedScheduleDbs.add(db.db);
}

export function countUnreadScheduleResults(db) {
  if (!db?.db) return 0;
  ensureScheduleSchema(db);
  const row = db.db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM agent_chat_schedule_runs r
      INNER JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE r.status IN ('completed', 'failed')
        AND r.seen_at IS NULL
        AND COALESCE(r.outcome, 'normal') != 'silent_ok'
    `)
    .get();
  return Number(row?.cnt || 0);
}

function getUnreadRunCountMap(db) {
  const map = new Map();
  if (!db?.db) return map;
  ensureScheduleSchema(db);
  const rows = db.db
    .prepare(`
      SELECT r.schedule_id, COUNT(*) AS cnt
      FROM agent_chat_schedule_runs r
      INNER JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE r.status IN ('completed', 'failed')
        AND r.seen_at IS NULL
        AND COALESCE(r.outcome, 'normal') != 'silent_ok'
      GROUP BY r.schedule_id
    `)
    .all();
  for (const r of rows) {
    if (r?.schedule_id) {
      map.set(String(r.schedule_id), Number(r.cnt || 0));
    }
  }
  return map;
}

export function markScheduleRunSeen(db, runId) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const cleanRunId = sanitizeScheduleId(runId, '执行记录 ID');
  const existing = db.db
    .prepare('SELECT id, schedule_id, seen_at FROM agent_chat_schedule_runs WHERE id = ?')
    .get(cleanRunId);
  const nowMs = Date.now();
  let seenAt = existing?.seen_at ? Number(existing.seen_at) : null;
  if (existing && (existing.seen_at === null || existing.seen_at === undefined)) {
    db.db
      .prepare('UPDATE agent_chat_schedule_runs SET seen_at = ? WHERE id = ? AND seen_at IS NULL')
      .run(nowMs, cleanRunId);
    seenAt = nowMs;
  }
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    runId: cleanRunId,
    scheduleId: String(existing?.schedule_id || ''),
    seenAt,
    unreadResultsCount,
  };
}

export function markScheduleAllRunsSeen(db, scheduleId) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const cleanScheduleId = sanitizeScheduleId(scheduleId, '定时任务 ID');
  const nowMs = Date.now();
  const res = db.db
    .prepare(`
      UPDATE agent_chat_schedule_runs
      SET seen_at = ?
      WHERE schedule_id = ? AND status IN ('completed', 'failed') AND seen_at IS NULL
    `)
    .run(nowMs, cleanScheduleId);
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    scheduleId: cleanScheduleId,
    markedCount: Number(res?.changes || 0),
    unreadResultsCount,
  };
}

export function markAllScheduleResultsSeen(db) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const nowMs = Date.now();
  const res = db.db
    .prepare(`
      UPDATE agent_chat_schedule_runs
      SET seen_at = ?
      WHERE status IN ('completed', 'failed') AND seen_at IS NULL
    `)
    .run(nowMs);
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    markedCount: Number(res?.changes || 0),
    unreadResultsCount,
  };
}

export function markScheduleRunUnseen(db, runId) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const cleanRunId = sanitizeScheduleId(runId, '执行记录 ID');
  const existing = db.db
    .prepare('SELECT id, schedule_id, status, seen_at FROM agent_chat_schedule_runs WHERE id = ?')
    .get(cleanRunId);
  if (!existing) {
    throw makeHttpError(404, `执行记录不存在: ${cleanRunId}`);
  }
  if (existing.status === 'completed' || existing.status === 'failed') {
    db.db
      .prepare(
        "UPDATE agent_chat_schedule_runs SET seen_at = NULL, outcome = CASE WHEN outcome = 'silent_ok' THEN 'normal' ELSE outcome END WHERE id = ?"
      )
      .run(cleanRunId);
  }
  const unreadResultsCount = countUnreadScheduleResults(db);
  return {
    ok: true,
    runId: cleanRunId,
    scheduleId: String(existing.schedule_id || ''),
    seenAt: null,
    unreadResultsCount,
  };
}

export function linkScheduleRunFollowupRoom(db, runId, roomId) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);
  const cleanRunId = String(runId ?? '').trim();
  const cleanRoomId = String(roomId ?? '').trim();
  if (!cleanRunId || !SAFE_PLAN_ID_RE.test(cleanRunId)) {
    return { ok: false, runId: cleanRunId, scheduleId: '', followupRoomId: '', updated: false };
  }
  if (cleanRoomId.length > 128) {
    return { ok: false, runId: cleanRunId, scheduleId: '', followupRoomId: '', updated: false };
  }
  const existing = db.db
    .prepare('SELECT id, schedule_id FROM agent_chat_schedule_runs WHERE id = ?')
    .get(cleanRunId);
  if (!existing) {
    return { ok: false, runId: cleanRunId, scheduleId: '', followupRoomId: '', updated: false };
  }
  const res = db.db
    .prepare('UPDATE agent_chat_schedule_runs SET followup_room_id = ? WHERE id = ?')
    .run(cleanRoomId, cleanRunId);
  const updated = Number(res?.changes || 0) > 0;
  emitAgentChatEvent('schedules_changed', {
    action: 'followup_linked',
    runId: cleanRunId,
    scheduleId: String(existing.schedule_id || ''),
    followupRoomId: cleanRoomId,
    unreadResultsCount: countUnreadScheduleResults(db),
    at: nowIso(),
  });
  return {
    ok: true,
    runId: cleanRunId,
    scheduleId: String(existing.schedule_id || ''),
    followupRoomId: cleanRoomId,
    updated,
  };
}

function fmtShanghaiMdHm(ms) {
  const ts = Number(ms || 0);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts + SHANGHAI_OFFSET_MS);
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

function lookupLegacyFollowupRooms(db) {
  if (!db?.db) return [];
  try {
    return db.db
      .prepare(
        "SELECT id, name, description FROM agent_chat_rooms WHERE COALESCE(archived, 0) = 0 AND name LIKE '定时结果 · %' ORDER BY updated_at DESC"
      )
      .all();
  } catch {
    return [];
  }
}

function matchLegacyFollowupRoom(legacyRooms, { taskName = '', finishedAt = null, startedAt = 0 } = {}) {
  if (!Array.isArray(legacyRooms) || legacyRooms.length === 0) return null;
  const cleanTaskName = String(taskName || '')
    .replace(/^\[定时\]\s*/, '')
    .trim();
  const timeStr = fmtShanghaiMdHm(finishedAt || startedAt);
  if (!cleanTaskName || !timeStr) return null;
  const rawTitle = `定时结果 · ${cleanTaskName} (${timeStr})`;
  const roomTitle = rawTitle.length > 58 ? `${rawTitle.slice(0, 57)}…` : rawTitle;
  for (const r of legacyRooms) {
    if (!r || !r.id) continue;
    const rName = String(r.name || '');
    const rDesc = String(r.description || '');
    if (
      rName === roomTitle ||
      rName === rawTitle ||
      (rDesc && rDesc.includes(cleanTaskName) && rDesc.includes(timeStr))
    ) {
      return { id: String(r.id), name: rName };
    }
  }
  return null;
}

function resolveVerifiedFollowupRoom(
  db,
  runRow,
  { scheduleName = '', existingRoomMap = null, legacyRooms = null } = {}
) {
  const rawFollowupId = String(runRow?.followup_room_id || '').trim();
  if (rawFollowupId) {
    if (existingRoomMap && existingRoomMap instanceof Map) {
      if (existingRoomMap.has(rawFollowupId)) {
        return {
          followupRoomId: rawFollowupId,
          followupRoomName: existingRoomMap.get(rawFollowupId) || '',
        };
      }
      return { followupRoomId: '', followupRoomName: '' };
    }
    if (db?.db) {
      try {
        const found = db.db
          .prepare('SELECT id, name FROM agent_chat_rooms WHERE id = ?')
          .get(rawFollowupId);
        if (found?.id) {
          return {
            followupRoomId: String(found.id),
            followupRoomName: String(found.name || ''),
          };
        }
      } catch {
        // agent_chat_rooms may not exist in isolated unit tests
      }
    }
    return { followupRoomId: '', followupRoomName: '' };
  }

  const candidates = Array.isArray(legacyRooms) ? legacyRooms : lookupLegacyFollowupRooms(db);
  const matched = matchLegacyFollowupRoom(candidates, {
    taskName: scheduleName || runRow?.schedule_name || runRow?.title || '',
    finishedAt: runRow?.finished_at,
    startedAt: runRow?.started_at,
  });
  if (matched) {
    return { followupRoomId: matched.id, followupRoomName: matched.name };
  }
  return { followupRoomId: '', followupRoomName: '' };
}

function escapeSqlLikePattern(raw) {
  return String(raw || '').replace(/[\\%_]/g, '\\$&');
}

export function listScheduleResults(
  db,
  { state = 'pending', status = 'all', search = '', includeSilent = true, limit = 60, offset = 0 } = {}
) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库实例不可用');
  }
  ensureScheduleSchema(db);

  // Reconcile any in-flight running schedule runs first so newly finished runs surface immediately
  try {
    const runningRows = db.db
      .prepare("SELECT * FROM agent_chat_schedule_runs WHERE status = 'running'")
      .all();
    const nowMs = Date.now();
    for (const r of runningRows) {
      reconcileSingleRunRow(db, r, { nowMs, updateScheduleLastStatus: true });
    }
  } catch {
    // ignore background reconcile errors
  }

  const rawState = String(state || 'pending').trim().toLowerCase();
  const normState =
    rawState === 'handled' || rawState === 'all' ? rawState : 'pending';
  const rawStatus = String(status || 'all').trim().toLowerCase();
  const normStatus =
    rawStatus === 'completed' || rawStatus === 'failed' ? rawStatus : 'all';
  const cleanSearch = String(search || '').trim();
  const allowSilent = includeSilent !== false && String(includeSilent).toLowerCase() !== 'false';
  const parsedLimit = Number.parseInt(String(limit ?? 60), 10);
  const safeLimit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(200, parsedLimit))
    : 60;
  const parsedOffset = Number.parseInt(String(offset ?? 0), 10);
  const safeOffset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

  const countsRow = db.db
    .prepare(`
      SELECT
        SUM(CASE WHEN r.seen_at IS NULL AND COALESCE(r.outcome, 'normal') != 'silent_ok' THEN 1 ELSE 0 END) AS pending_count,
        SUM(CASE WHEN r.seen_at IS NOT NULL OR COALESCE(r.outcome, 'normal') = 'silent_ok' THEN 1 ELSE 0 END) AS handled_count,
        SUM(CASE WHEN COALESCE(r.outcome, 'normal') = 'silent_ok' THEN 1 ELSE 0 END) AS silent_count
      FROM agent_chat_schedule_runs r
      LEFT JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE r.status IN ('completed', 'failed')
    `)
    .get();
  const pendingCount = Number(countsRow?.pending_count || 0);
  const handledCount = Number(countsRow?.handled_count || 0);
  const silentCount = Number(countsRow?.silent_count || 0);

  const whereClauses = ["r.status IN ('completed', 'failed')"];
  const params = [];

  if (normState === 'pending') {
    whereClauses.push("r.seen_at IS NULL AND COALESCE(r.outcome, 'normal') != 'silent_ok'");
  } else if (normState === 'handled') {
    whereClauses.push("(r.seen_at IS NOT NULL OR COALESCE(r.outcome, 'normal') = 'silent_ok')");
    if (!allowSilent) {
      whereClauses.push("COALESCE(r.outcome, 'normal') != 'silent_ok'");
    }
  } else if (!allowSilent) {
    whereClauses.push("COALESCE(r.outcome, 'normal') != 'silent_ok'");
  }

  if (normStatus === 'completed' || normStatus === 'failed') {
    whereClauses.push('r.status = ?');
    params.push(normStatus);
  }

  if (cleanSearch) {
    const like = `%${escapeSqlLikePattern(cleanSearch.toLowerCase())}%`;
    whereClauses.push(
      "(LOWER(COALESCE(s.name, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.title, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.summary, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.error, '')) LIKE ? ESCAPE '\\')"
    );
    params.push(like, like, like, like);
  }

  const whereSql = whereClauses.join(' AND ');

  const totalRow = db.db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM agent_chat_schedule_runs r
      LEFT JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE ${whereSql}
    `)
    .get(...params);
  const total = Number(totalRow?.cnt || 0);

  const rows = db.db
    .prepare(`
      SELECT
        r.id,
        r.schedule_id,
        r.title,
        r.started_at,
        r.finished_at,
        r.status,
        r.room_id,
        r.message_id,
        r.dsh_task_id,
        r.model,
        r.summary,
        r.error,
        r.seen_at,
        r.outcome,
        r.alert_email_status,
        r.followup_room_id,
        s.name AS schedule_name,
        s.goal AS schedule_goal,
        s.role_id AS schedule_role_id,
        s.model AS schedule_model,
        s.notify_policy AS schedule_notify_policy,
        s.alert_email AS schedule_alert_email,
        s.auto_archive_when_clear AS schedule_auto_archive_when_clear
      FROM agent_chat_schedule_runs r
      LEFT JOIN agent_chat_schedules s ON s.id = r.schedule_id
      WHERE ${whereSql}
      ORDER BY COALESCE(r.finished_at, r.started_at) DESC, r.started_at DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, safeLimit, safeOffset);

  const followupRoomMap = lookupRoomNameMap(
    db,
    rows.map((r) => r.followup_room_id).filter(Boolean)
  );
  const needsLegacyFollowupLookup = rows.some((r) => !String(r.followup_room_id || '').trim());
  const legacyFollowupRooms = needsLegacyFollowupLookup ? lookupLegacyFollowupRooms(db) : [];

  const items = rows.map((r) => {
    const startedAt = Number(r.started_at || 0);
    const finishedAt =
      r.finished_at !== null && r.finished_at !== undefined ? Number(r.finished_at) : null;
    const durationMs =
      finishedAt && startedAt ? Math.max(0, finishedAt - startedAt) : null;
    const seenAt =
      r.seen_at !== null && r.seen_at !== undefined && Number(r.seen_at) > 0
        ? Number(r.seen_at)
        : null;
    const outcome = String(r.outcome || 'normal').trim() || 'normal';
    const isPending = !seenAt && outcome !== 'silent_ok';
    const scheduleName =
      String(r.schedule_name || r.title || '')
        .replace(/^\[定时\]\s*/, '')
        .trim() || '定时任务';
    const effectiveModel = String(r.model || r.schedule_model || '').trim();
    const summaryText = String(r.summary || '');
    const errorText = String(r.error || '');
    const { followupRoomId, followupRoomName } = resolveVerifiedFollowupRoom(db, r, {
      scheduleName,
      existingRoomMap: followupRoomMap,
      legacyRooms: legacyFollowupRooms,
    });

    return {
      engine: 'local',
      id: String(r.id),
      scheduleId: String(r.schedule_id || ''),
      scheduleName,
      scheduleGoal: String(r.schedule_goal || ''),
      notifyPolicy: normalizeNotifyPolicy(r.schedule_notify_policy),
      alertEmail: String(r.schedule_alert_email || '').trim(),
      autoArchiveWhenClear:
        r.schedule_auto_archive_when_clear === undefined || r.schedule_auto_archive_when_clear === null
          ? true
          : Boolean(r.schedule_auto_archive_when_clear),
      roleId: String(r.schedule_role_id || 'chief').trim() || 'chief',
      title: String(r.title || ''),
      status: String(r.status || ''),
      runStatus: String(r.status || ''),
      outcome,
      alertEmailStatus: String(r.alert_email_status || ''),
      startedAt,
      at: startedAt ? new Date(startedAt).toISOString() : '',
      finishedAt,
      durationMs,
      model: effectiveModel,
      actualModel: effectiveModel,
      summary: summaryText,
      answer: summaryText,
      error: errorText,
      failure: errorText,
      seenAt,
      isPending,
      isUnread: isPending,
      roomId: String(r.room_id || ''),
      followupRoomId,
      ...(followupRoomName ? { followupRoomName } : {}),
      messageId: String(r.message_id || ''),
      dshTaskId: String(r.dsh_task_id || ''),
      isUnattended: true,
    };
  });

  return {
    items,
    pendingCount,
    handledCount,
    silentCount,
    total,
    unreadResultsCount: countUnreadScheduleResults(db),
  };
}

// =============================================================================
// Pure-JS Asia/Shanghai (UTC+8) Calendar & 5-Field Cron Engine
// =============================================================================

export function toShanghaiParts(utcMs) {
  const d = new Date(utcMs + SHANGHAI_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1, // 1..12
    day: d.getUTCDate(), // 1..31
    weekday: d.getUTCDay(), // 0 (Sun) .. 6 (Sat)
    hour: d.getUTCHours(), // 0..23
    minute: d.getUTCMinutes(), // 0..59
    second: d.getUTCSeconds(), // 0..59
  };
}

export function fromShanghaiParts(year, month, day, hour = 0, minute = 0, second = 0) {
  return Date.UTC(year, month - 1, day, hour, minute, second, 0) - SHANGHAI_OFFSET_MS;
}

function validateDateYmd(rawDate) {
  const str = String(rawDate ?? '').trim();
  const m = str.match(DATE_YMD_RE);
  if (!m) {
    throw makeHttpError(400, '日期格式必须为 YYYY-MM-DD');
  }
  const year = Number.parseInt(m[1], 10);
  const month = Number.parseInt(m[2], 10);
  const day = Number.parseInt(m[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw makeHttpError(400, `无效的日历日期: ${str}`);
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw makeHttpError(400, `无效的日历日期: ${str}`);
  }
  return { str, year, month, day };
}

function validateTimeHm(rawTime) {
  const str = String(rawTime ?? '').trim();
  if (!TIME_HM_RE.test(str)) {
    throw makeHttpError(400, '时间格式必须为 HH:MM（00:00 ~ 23:59）');
  }
  const [hStr, mStr] = str.split(':');
  return {
    str,
    hour: Number.parseInt(hStr, 10),
    minute: Number.parseInt(mStr, 10),
  };
}

function parseCronField(fieldExpr, min, max, fieldName, { mapSevenToZero = false } = {}) {
  const raw = String(fieldExpr ?? '').trim();
  if (!raw) {
    throw makeHttpError(400, `Cron 字段 ${fieldName} 不能为空`);
  }
  const isWildcard = raw === '*';
  const values = new Set();

  const parts = raw.split(',');
  for (const partRaw of parts) {
    const part = partRaw.trim();
    if (!part) {
      throw makeHttpError(400, `Cron 字段 ${fieldName} 包含空列表项: "${raw}"`);
    }

    let rangePart = part;
    let step = 1;
    if (part.includes('/')) {
      const slashPieces = part.split('/');
      if (slashPieces.length !== 2 || !/^\d+$/.test(slashPieces[1])) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 步长语法无效: "${part}"`);
      }
      rangePart = slashPieces[0];
      step = Number.parseInt(slashPieces[1], 10);
      if (!Number.isInteger(step) || step <= 0 || step > max) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 步长超出范围: "${part}"`);
      }
    }

    let start;
    let end;
    if (rangePart === '*') {
      start = min;
      end = mapSevenToZero ? 6 : max;
    } else if (rangePart.includes('-')) {
      const dashPieces = rangePart.split('-');
      if (dashPieces.length !== 2 || !/^\d+$/.test(dashPieces[0]) || !/^\d+$/.test(dashPieces[1])) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 区间语法无效: "${part}"`);
      }
      start = Number.parseInt(dashPieces[0], 10);
      end = Number.parseInt(dashPieces[1], 10);
      if (start < min || end > max || start > end) {
        throw makeHttpError(400, `Cron 字段 ${fieldName} 区间超出允许范围 (${min}..${max}): "${part}"`);
      }
    } else {
      if (part.includes('/')) {
        // Disallow "5/10" non-standard shorthand unless explicit range "5-59/10" or "*/10"
        if (!/^\d+$/.test(rangePart)) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 语法无效: "${part}"`);
        }
        start = Number.parseInt(rangePart, 10);
        if (start < min || start > max) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 数值超出范围 (${min}..${max}): "${part}"`);
        }
        end = mapSevenToZero ? 6 : max;
      } else {
        if (!/^\d+$/.test(rangePart)) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 包含非法数值: "${part}"`);
        }
        start = Number.parseInt(rangePart, 10);
        if (start < min || start > max) {
          throw makeHttpError(400, `Cron 字段 ${fieldName} 数值超出范围 (${min}..${max}): "${part}"`);
        }
        end = start;
      }
    }

    for (let v = start; v <= end; v += step) {
      values.add(mapSevenToZero && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) {
    throw makeHttpError(400, `Cron 字段 ${fieldName} 未能解析出任何有效取值`);
  }

  const sorted = Array.from(values).sort((a, b) => a - b);
  return { isWildcard, set: values, sorted };
}

export function parseCronExpression(expr) {
  const clean = String(expr ?? '').trim();
  if (!clean || clean.length > 120) {
    throw makeHttpError(400, 'Cron 表达式不能为空且长度不超过 120 字符');
  }
  const tokens = clean.split(/\s+/);
  if (tokens.length !== 5) {
    throw makeHttpError(
      400,
      `Cron 表达式必须为标准 5 段格式（分 时 日 月 周），当前为 ${tokens.length} 段: "${clean}"`
    );
  }

  const minute = parseCronField(tokens[0], 0, 59, 'minute(分)');
  const hour = parseCronField(tokens[1], 0, 23, 'hour(时)');
  const dom = parseCronField(tokens[2], 1, 31, 'dayOfMonth(日)');
  const month = parseCronField(tokens[3], 1, 12, 'month(月)');
  const dow = parseCronField(tokens[4], 0, 7, 'dayOfWeek(周)', { mapSevenToZero: true });

  return { expr: tokens.join(' '), minute, hour, dom, month, dow };
}

function cronDayMatches(parsed, day, weekday) {
  if (parsed.dom.isWildcard && parsed.dow.isWildcard) return true;
  if (!parsed.dom.isWildcard && parsed.dow.isWildcard) return parsed.dom.set.has(day);
  if (parsed.dom.isWildcard && !parsed.dow.isWildcard) return parsed.dow.set.has(weekday);
  return parsed.dom.set.has(day) || parsed.dow.set.has(weekday);
}

function computeNextCronMs(cronExpr, fromMs) {
  const parsed = parseCronExpression(cronExpr);
  // Start strictly at the next whole minute after fromMs
  let cursorMs = (Math.floor(fromMs / 60_000) + 1) * 60_000;
  // Search up to 8 years ahead so Feb 29 leap years (including century boundaries) are covered
  const maxMs = cursorMs + 8 * 366 * 86400 * 1000;

  let guard = 0;
  while (cursorMs <= maxMs && guard < 20000) {
    guard += 1;
    const p = toShanghaiParts(cursorMs);

    if (!parsed.month.set.has(p.month)) {
      const nextMonth = parsed.month.sorted.find((m) => m > p.month);
      if (nextMonth !== undefined) {
        cursorMs = fromShanghaiParts(p.year, nextMonth, 1, 0, 0, 0);
      } else {
        cursorMs = fromShanghaiParts(p.year + 1, parsed.month.sorted[0], 1, 0, 0, 0);
      }
      continue;
    }

    if (!cronDayMatches(parsed, p.day, p.weekday)) {
      cursorMs = fromShanghaiParts(p.year, p.month, p.day + 1, 0, 0, 0);
      continue;
    }

    if (!parsed.hour.set.has(p.hour)) {
      const nextHour = parsed.hour.sorted.find((h) => h > p.hour);
      if (nextHour !== undefined) {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day, nextHour, parsed.minute.sorted[0], 0);
      } else {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day + 1, 0, 0, 0);
      }
      continue;
    }

    if (!parsed.minute.set.has(p.minute)) {
      const nextMin = parsed.minute.sorted.find((m) => m > p.minute);
      if (nextMin !== undefined) {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day, p.hour, nextMin, 0);
      } else {
        cursorMs = fromShanghaiParts(p.year, p.month, p.day, p.hour + 1, 0, 0);
      }
      continue;
    }

    return cursorMs;
  }

  throw makeHttpError(400, `Cron 表达式 "${parsed.expr}" 无法匹配任何未来有效日历时间`);
}

export function computeNextRunMs(spec = {}, fromMs = Date.now()) {
  if (!spec || typeof spec !== 'object') {
    throw makeHttpError(400, '定时规则参数不能为空');
  }
  const baseMs = Number(fromMs);
  if (!Number.isFinite(baseMs)) {
    throw makeHttpError(400, '无效的基准时间戳 fromMs');
  }

  const scheduleType = String(
    spec.scheduleType ?? spec.schedule_type ?? spec.freq ?? ''
  )
    .trim()
    .toLowerCase();

  if (!VALID_LOCAL_SCHEDULE_TYPES.has(scheduleType)) {
    throw makeHttpError(
      400,
      `不支持的调度类型 "${scheduleType}"，允许值: cron, interval, daily, weekdays, weekly, once`
    );
  }

  if (scheduleType === 'cron') {
    const cronExpr = spec.cronExpr ?? spec.cron_expr ?? '';
    return computeNextCronMs(cronExpr, baseMs);
  }

  if (scheduleType === 'interval') {
    const rawInterval = spec.intervalMinutes ?? spec.interval_minutes;
    const mins = Number(rawInterval);
    if (!Number.isInteger(mins) || mins < 1 || mins > 10080) {
      throw makeHttpError(400, 'intervalMinutes 必须为 1 ~ 10080 之间的整数（分钟）');
    }
    return baseMs + mins * 60_000;
  }

  const rawTime = spec.timeHm ?? spec.time_hm ?? spec.time ?? '09:00';
  const { hour, minute } = validateTimeHm(rawTime);
  const nowParts = toShanghaiParts(baseMs);

  if (scheduleType === 'once') {
    const rawDate = spec.dateYmd ?? spec.date_ymd ?? spec.date ?? '';
    const { year, month, day } = validateDateYmd(rawDate);
    const targetMs = fromShanghaiParts(year, month, day, hour, minute, 0);
    return targetMs > baseMs ? targetMs : null;
  }

  if (scheduleType === 'daily') {
    const todayTarget = fromShanghaiParts(nowParts.year, nowParts.month, nowParts.day, hour, minute, 0);
    if (todayTarget > baseMs) return todayTarget;
    return fromShanghaiParts(nowParts.year, nowParts.month, nowParts.day + 1, hour, minute, 0);
  }

  if (scheduleType === 'weekdays') {
    for (let addDays = 0; addDays <= 8; addDays += 1) {
      const candidateMs = fromShanghaiParts(
        nowParts.year,
        nowParts.month,
        nowParts.day + addDays,
        hour,
        minute,
        0
      );
      if (candidateMs <= baseMs) continue;
      const candParts = toShanghaiParts(candidateMs);
      if (candParts.weekday >= 1 && candParts.weekday <= 5) {
        return candidateMs;
      }
    }
    throw makeHttpError(500, '无法计算下一个工作日触发时间');
  }

  if (scheduleType === 'weekly') {
    const rawWeekday = spec.weekday ?? 1;
    const weekday = Number(rawWeekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw makeHttpError(400, 'weekday 必须为 0 ~ 6 的整数（0=周日, 1=周一 ... 6=周六）');
    }
    for (let addDays = 0; addDays <= 8; addDays += 1) {
      const candidateMs = fromShanghaiParts(
        nowParts.year,
        nowParts.month,
        nowParts.day + addDays,
        hour,
        minute,
        0
      );
      if (candidateMs <= baseMs) continue;
      const candParts = toShanghaiParts(candidateMs);
      if (candParts.weekday === weekday) {
        return candidateMs;
      }
    }
    throw makeHttpError(500, '无法计算下一个每周触发时间');
  }

  throw makeHttpError(400, `未知的调度类型: ${scheduleType}`);
}

// =============================================================================
// Row Mappers & Normalizers
// =============================================================================

function mapLocalScheduleRow(row) {
  if (!row) return null;
  const nextRunAt =
    row.next_run_at !== null && row.next_run_at !== undefined ? Number(row.next_run_at) : null;
  const lastRunAt =
    row.last_run_at !== null && row.last_run_at !== undefined ? Number(row.last_run_at) : null;
  return {
    engine: 'local',
    id: row.id,
    name: row.name,
    goal: row.goal,
    scheduleType: row.schedule_type,
    freq: row.schedule_type,
    cronExpr: row.cron_expr || '',
    intervalMinutes: Number(row.interval_minutes || 0),
    time: row.time_hm || '09:00',
    timeHm: row.time_hm || '09:00',
    date: row.date_ymd || '',
    dateYmd: row.date_ymd || '',
    weekday: Number(row.weekday ?? 1),
    targetType: row.target_type || 'room_message',
    roomId: row.room_id || '',
    roleId: row.role_id || 'chief',
    model: row.model || '',
    effort: row.effort || 'medium',
    enabled: Boolean(row.enabled),
    finished: Boolean(row.finished),
    notifyPolicy: normalizeNotifyPolicy(row.notify_policy),
    alertEmail: String(row.alert_email || '').trim(),
    autoArchiveWhenClear:
      row.auto_archive_when_clear === undefined || row.auto_archive_when_clear === null
        ? true
        : Boolean(row.auto_archive_when_clear),
    nextRunAt,
    nextRunIso: nextRunAt ? new Date(nextRunAt).toISOString() : '',
    lastRunAt,
    lastRunIso: lastRunAt ? new Date(lastRunAt).toISOString() : '',
    lastStatus: row.last_status || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDshPlanItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawNext = raw.next;
  let nextRunAt = null;
  let nextRunIso = '';
  if (typeof rawNext === 'number' && Number.isFinite(rawNext) && rawNext > 0) {
    nextRunAt = rawNext < 1e12 ? Math.round(rawNext * 1000) : Math.round(rawNext);
    nextRunIso = new Date(nextRunAt).toISOString();
  } else if (typeof rawNext === 'string' && rawNext.trim()) {
    const parsed = Date.parse(rawNext.trim());
    if (Number.isFinite(parsed)) {
      nextRunAt = parsed;
      nextRunIso = new Date(parsed).toISOString();
    } else {
      nextRunIso = rawNext.trim();
    }
  }
  const exec = raw.execution && typeof raw.execution === 'object' ? raw.execution : null;
  return {
    engine: 'dsh',
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    goal: String(raw.goal || ''),
    scheduleType: String(raw.freq || 'daily'),
    freq: String(raw.freq || 'daily'),
    kind: String(raw.kind || 'custom'),
    cronExpr: '',
    intervalMinutes: 0,
    time: String(raw.time || '09:00'),
    timeHm: String(raw.time || '09:00'),
    date: String(raw.date || ''),
    dateYmd: String(raw.date || ''),
    weekday: Number.isInteger(Number(raw.weekday)) ? Number(raw.weekday) : 1,
    targetType: 'dsh_desk',
    roomId: '',
    roleId: '',
    model: exec?.model ? String(exec.model) : '',
    effort: exec?.effort ? String(exec.effort) : '',
    execution: exec ? { model: String(exec.model || ''), effort: exec.effort ?? null } : null,
    enabled: Boolean(raw.enabled),
    finished: Boolean(raw.finished),
    next: raw.next ?? null,
    nextRunAt,
    nextRunIso,
  };
}

function mapLocalRunRow(row, extra = {}) {
  if (!row) return null;
  const startedAt = Number(row.started_at || 0);
  const finishedAt =
    row.finished_at !== null && row.finished_at !== undefined ? Number(row.finished_at) : null;
  const roomId = extra.roomId !== undefined ? String(extra.roomId || '') : String(row.room_id || '');
  const roomName = extra.roomName !== undefined ? String(extra.roomName || '') : '';
  const status = extra.status !== undefined ? String(extra.status || '') : String(row.status || '');
  const summary = extra.summary !== undefined ? String(extra.summary || '') : String(row.summary || '');
  const error = extra.error !== undefined ? String(extra.error || '') : String(row.error || '');
  const effectiveFinishedAt = extra.finishedAt !== undefined ? extra.finishedAt : finishedAt;
  const rawSeenAt = extra.seenAt !== undefined ? extra.seenAt : row.seen_at;
  const seenAt =
    rawSeenAt !== null && rawSeenAt !== undefined && Number(rawSeenAt) > 0 ? Number(rawSeenAt) : null;
  const outcome =
    extra.outcome !== undefined
      ? String(extra.outcome || 'normal')
      : String(row.outcome || 'normal');
  const alertEmailStatus =
    extra.alertEmailStatus !== undefined
      ? String(extra.alertEmailStatus || '')
      : String(row.alert_email_status || '');
  const followupRoomId =
    extra.followupRoomId !== undefined
      ? String(extra.followupRoomId || '')
      : String(row.followup_room_id || '');
  const followupRoomName =
    extra.followupRoomName !== undefined ? String(extra.followupRoomName || '') : '';
  const isUnread = Boolean(
    (status === 'completed' || status === 'failed') && !seenAt && outcome !== 'silent_ok'
  );
  return {
    engine: 'local',
    id: row.id,
    scheduleId: row.schedule_id,
    plan: row.schedule_id,
    title: row.title,
    startedAt,
    at: startedAt ? new Date(startedAt).toISOString() : '',
    finishedAt: effectiveFinishedAt,
    durationMs: effectiveFinishedAt && startedAt ? Math.max(0, effectiveFinishedAt - startedAt) : null,
    status,
    runStatus: status,
    outcome,
    alertEmailStatus,
    seenAt,
    isUnread,
    roomId,
    roomName,
    followupRoomId,
    ...(followupRoomName ? { followupRoomName } : {}),
    messageId: row.message_id || '',
    dshTaskId: row.dsh_task_id || '',
    model: row.model || '',
    actualModel: row.model || '',
    summary,
    answer: summary,
    error,
    failure: error,
    isUnattended: true,
    ...(Array.isArray(extra.traces) ? { traces: extra.traces } : {}),
    ...(extra.scheduleName !== undefined ? { scheduleName: String(extra.scheduleName || '') } : {}),
    ...(extra.scheduleGoal !== undefined ? { scheduleGoal: String(extra.scheduleGoal || '') } : {}),
    ...(extra.spawnedRoomId
      ? {
          spawnedRoomId: String(extra.spawnedRoomId),
          spawnedRoomName: String(extra.spawnedRoomName || ''),
        }
      : {}),
  };
}

function normalizeTerminalStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  return 'completed';
}

function lookupRoomNameMap(db, roomIds = []) {
  const map = new Map();
  if (!db?.db) return map;
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(roomIds) ? roomIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  if (uniqueIds.length === 0) return map;
  try {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const rows = db.db
      .prepare(`SELECT id, name FROM agent_chat_rooms WHERE id IN (${placeholders})`)
      .all(...uniqueIds);
    for (const r of rows) {
      if (r?.id) map.set(String(r.id), String(r.name || ''));
    }
  } catch {
    // agent_chat_rooms table may not exist in isolated unit tests
  }
  return map;
}

function lookupSingleRoomName(db, roomId) {
  const cleanId = String(roomId || '').trim();
  if (!cleanId || !db?.db) return '';
  try {
    const row = db.db.prepare('SELECT name FROM agent_chat_rooms WHERE id = ?').get(cleanId);
    return String(row?.name || '');
  } catch {
    return '';
  }
}

function lookupLinkedMessageRow(db, messageId) {
  const cleanMsgId = String(messageId || '').trim();
  if (!cleanMsgId || !db?.db) return null;
  try {
    return (
      db.db
        .prepare(
          'SELECT id, room_id, status, content, dsh_task_id, traces_json, approval_json, meta_json, updated_at FROM agent_chat_messages WHERE id = ?'
        )
        .get(cleanMsgId) || null
    );
  } catch {
    try {
      return (
        db.db
          .prepare(
            'SELECT id, room_id, status, content, dsh_task_id, updated_at FROM agent_chat_messages WHERE id = ?'
          )
          .get(cleanMsgId) || null
      );
    } catch {
      return null;
    }
  }
}

function detectInteractivePauseOnMessage(msgRow) {
  if (!msgRow) return { isBlocked: false, approvalSummary: '' };
  const statusLower = String(msgRow.status || '').trim().toLowerCase();
  const approval = safeParseJson(msgRow.approval_json, null);
  const meta = safeParseJson(msgRow.meta_json, null);

  const approvalStatus = String(approval?.status || '').trim().toLowerCase();
  const hasPendingApproval = Boolean(
    approval &&
      typeof approval === 'object' &&
      !Array.isArray(approval) &&
      (approvalStatus === 'pending' ||
        approvalStatus === 'awaiting_approval' ||
        approvalStatus === 'awaiting_user' ||
        (approvalStatus === '' && (approval.action || approval.command || approval.title || approval.summary)))
  );

  const interaction =
    meta?.interaction && typeof meta.interaction === 'object' ? meta.interaction : null;
  const interactionStatus = String(interaction?.status || interaction?.state || '').trim().toLowerCase();
  const interactionType = String(interaction?.type || '').trim().toLowerCase();
  const hasPendingInteraction = Boolean(
    interaction &&
      (interaction.awaitingUser === true ||
        interactionStatus === 'pending' ||
        interactionStatus === 'awaiting_user' ||
        interactionStatus === 'awaiting_input' ||
        interactionType === 'ask_user' ||
        interactionType === 'approval_required')
  );

  const isStatusBlocked = INTERACTIVE_BLOCKED_MSG_STATUSES.has(statusLower);
  const isBlocked = isStatusBlocked || hasPendingApproval || hasPendingInteraction;

  let approvalSummary = '';
  if (hasPendingApproval) {
    const parts = [
      approval.title || approval.action || '',
      approval.summary || approval.reason || approval.description || '',
      approval.command ? `命令：\`${approval.command}\`` : '',
    ]
      .map((s) => String(s || '').trim())
      .filter(Boolean);
    approvalSummary = parts.join('\n');
  } else if (hasPendingInteraction) {
    approvalSummary = String(
      interaction.prompt || interaction.question || interaction.summary || interaction.label || ''
    ).trim();
  }

  return { isBlocked, approvalSummary };
}

function formatUnattendedSettledContent(rawContent, approvalSummary = '') {
  const parts = [];
  const cleanContent = String(rawContent || '').trim();
  if (cleanContent) parts.push(cleanContent);
  if (approvalSummary && !cleanContent.includes(approvalSummary)) {
    parts.push(`### 原待确认项（已自动跳过阻塞）\n${approvalSummary}`);
  }
  parts.push(UNATTENDED_INTERACTIVE_ABORT_NOTE);
  return parts.join('\n\n').slice(0, MAX_RUN_SUMMARY_CHARS);
}

function lookupSpawnedSubagentRoom(db, messageId) {
  const cleanMsgId = String(messageId || '').trim();
  if (!cleanMsgId || !db?.db) return null;
  try {
    return (
      db.db
        .prepare(
          "SELECT id, name, kind, subagent_state, updated_at FROM agent_chat_rooms WHERE spawned_by_msg_id = ? AND spawned_by_msg_id != '' ORDER BY updated_at DESC LIMIT 1"
        )
        .get(cleanMsgId) || null
    );
  } catch {
    return null;
  }
}

const GENERIC_PROGRESS_TOOL_NAMES = new Set([
  'thought',
  'progress',
  'event',
  'queued',
  'running',
  'pending',
  'completed',
]);

function cleanProgressText(raw, maxLen = 80) {
  const cleaned = String(raw ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[#>*\-•·\s]+/, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function formatTraceStepLabel(tr) {
  if (!tr || typeof tr !== 'object') return '';
  const tool = cleanProgressText(tr.tool || tr.name || tr.kind || '', 32);
  const toolLower = tool.toLowerCase();
  const detail = cleanProgressText(
    tr.summary || tr.label || tr.title || tr.output || tr.detail || tr.content || tr.message || '',
    80
  );
  if (detail) {
    if (
      tool &&
      !GENERIC_PROGRESS_TOOL_NAMES.has(toolLower) &&
      !detail.toLowerCase().includes(toolLower)
    ) {
      return cleanProgressText(`${tool}: ${detail}`, 80);
    }
    return detail;
  }
  if (tool && !GENERIC_PROGRESS_TOOL_NAMES.has(toolLower)) {
    return cleanProgressText(`执行 ${tool}`, 80);
  }
  return '';
}

function extractStreamingContentStep(rawContent) {
  const lines = String(rawContent || '')
    .split(/\r?\n/)
    .map((l) => cleanProgressText(l, 80))
    .filter((l) => l.length >= 2 && !/^[-=_*`~]+$/.test(l));
  if (lines.length === 0) return '';
  const substantive = lines.find((l) => l.length >= 6);
  return substantive || lines[0];
}

function buildActiveRunProgressTelemetry(
  msgRow,
  { startedAt = 0, nowMs = Date.now(), fallbackSummary = '' } = {}
) {
  const effectiveStartedAt = Number(startedAt || 0) > 0 ? Number(startedAt) : nowMs;
  const elapsedMs = Math.max(0, nowMs - effectiveStartedAt);
  const parsedTraces = safeParseJson(msgRow?.traces_json, []);
  const traces = Array.isArray(parsedTraces)
    ? parsedTraces.filter((t) => t && typeof t === 'object')
    : [];
  const traceCount = traces.length;

  const allSteps = [];
  for (const tr of traces) {
    const label = formatTraceStepLabel(tr);
    if (!label) continue;
    const at = String(tr.at || tr.timestamp || tr.createdAt || '').trim() || nowIso(nowMs);
    const prev = allSteps[allSteps.length - 1];
    if (prev && prev.label === label) {
      prev.at = at;
    } else {
      allSteps.push({ label, at });
    }
  }

  const recentSteps = allSteps.slice(-3);
  let currentStep =
    recentSteps.length > 0 ? recentSteps[recentSteps.length - 1].label : '';
  if (!currentStep && msgRow?.content) {
    currentStep = extractStreamingContentStep(msgRow.content);
  }
  if (!currentStep && fallbackSummary) {
    currentStep = extractStreamingContentStep(fallbackSummary);
  }
  if (!currentStep) {
    currentStep = '正在无人值守执行中…';
  }

  return {
    startedAt: effectiveStartedAt,
    elapsedMs,
    traceCount,
    currentStep,
    recentSteps,
  };
}

export function reconcileSingleRunRow(
  db,
  runRow,
  {
    roomNameMap = null,
    followupRoomMap = null,
    legacyFollowupRooms = null,
    scheduleName = '',
    nowMs = Date.now(),
    updateScheduleLastStatus = false,
  } = {}
) {
  if (!runRow) return null;
  const prevStatus = String(runRow.status || '').trim().toLowerCase() || 'completed';
  let status = prevStatus;
  let effectiveRoomId = String(runRow.room_id || '').trim();
  let finishedAt =
    runRow.finished_at !== null && runRow.finished_at !== undefined
      ? Number(runRow.finished_at)
      : null;
  let summary = String(runRow.summary || '');
  let error = String(runRow.error || '');
  let seenAt =
    runRow.seen_at !== null && runRow.seen_at !== undefined && Number(runRow.seen_at) > 0
      ? Number(runRow.seen_at)
      : null;
  let outcome = String(runRow.outcome || 'normal').trim() || 'normal';
  let alertEmailStatus = String(runRow.alert_email_status || '');

  const schedulePolicyRow = lookupSchedulePolicyRow(db, runRow.schedule_id);
  const notifyPolicy = normalizeNotifyPolicy(schedulePolicyRow?.notify_policy);
  const autoArchiveWhenClear =
    schedulePolicyRow?.auto_archive_when_clear === undefined ||
    schedulePolicyRow?.auto_archive_when_clear === null
      ? true
      : Boolean(schedulePolicyRow.auto_archive_when_clear);

  const msgRow = runRow.message_id ? lookupLinkedMessageRow(db, runRow.message_id) : null;
  if (msgRow?.room_id && String(msgRow.room_id).trim()) {
    effectiveRoomId = String(msgRow.room_id).trim();
  }

  const spawnedRoom = runRow.message_id ? lookupSpawnedSubagentRoom(db, runRow.message_id) : null;
  const hasRunningSpawnedSub = Boolean(
    spawnedRoom && String(spawnedRoom.subagent_state || '').trim().toLowerCase() === 'running'
  );

  const msgStatusLower = String(msgRow?.status || '').trim().toLowerCase();
  const interactivePause = detectInteractivePauseOnMessage(msgRow);
  const isMsgActive = Boolean(
    msgRow && ACTIVE_MSG_STATUSES.has(msgStatusLower) && !interactivePause.isBlocked
  );
  const isMsgTerminal = Boolean(msgRow && TERMINAL_MSG_STATUSES.has(msgStatusLower));

  if (status === 'running') {
    let shouldSendAlertEmail = false;
    let autoArchived = false;

    if (interactivePause.isBlocked) {
      const parsedUpdatedMs = msgRow?.updated_at ? Date.parse(msgRow.updated_at) : NaN;
      const startedAt = Number(runRow.started_at || 0);
      const nextFinishedAt =
        Number.isFinite(parsedUpdatedMs) && parsedUpdatedMs >= startedAt ? parsedUpdatedMs : nowMs;
      const msgContent = String(msgRow?.content || '').trim();

      status = 'completed';
      finishedAt = nextFinishedAt;
      summary = formatUnattendedSettledContent(
        msgContent || summary,
        interactivePause.approvalSummary
      );
      const resolution = resolveRunOutcomeAndSilence({
        notifyPolicy,
        autoArchiveWhenClear,
        status,
        summary,
        finishedAt,
        hasActionableArtifacts: true,
      });
      outcome = resolution.outcome;
      seenAt = resolution.seenAt;
      alertEmailStatus = resolution.alertEmailStatus;
      shouldSendAlertEmail = resolution.shouldSendAlertEmail;
      autoArchived = Boolean(resolution.autoArchived);

      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET status = ?, finished_at = ?, room_id = ?, summary = ?, error = ?,
              seen_at = ?, outcome = ?, alert_email_status = ?
          WHERE id = ?
        `)
        .run(
          status,
          finishedAt,
          effectiveRoomId,
          summary.slice(0, MAX_RUN_SUMMARY_CHARS),
          error.slice(0, 2000),
          seenAt,
          outcome,
          alertEmailStatus,
          runRow.id
        );

      if (updateScheduleLastStatus && runRow.schedule_id) {
        db.db
          .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
          .run(status, nowIso(finishedAt), runRow.schedule_id);
      }
    } else if (isMsgTerminal && !hasRunningSpawnedSub) {
      const nextStatus = normalizeTerminalStatus(msgStatusLower);
      const parsedUpdatedMs = msgRow?.updated_at ? Date.parse(msgRow.updated_at) : NaN;
      const startedAt = Number(runRow.started_at || 0);
      const nextFinishedAt =
        Number.isFinite(parsedUpdatedMs) && parsedUpdatedMs >= startedAt ? parsedUpdatedMs : nowMs;
      const msgContent = String(msgRow?.content || '').trim();

      if (nextStatus === 'completed') {
        if (msgContent) summary = msgContent.slice(0, MAX_RUN_SUMMARY_CHARS);
      } else if (nextStatus === 'failed' || nextStatus === 'cancelled') {
        if (msgContent) {
          error = msgContent.slice(0, 2000);
        } else if (!error) {
          error = nextStatus === 'cancelled' ? '关联任务已取消' : '关联会话任务执行失败';
        }
      }

      status = nextStatus;
      finishedAt = nextFinishedAt;
      const hasActionableArtifacts = hasPendingActionableArtifacts(db, {
        roomId: effectiveRoomId,
        messageId: runRow.message_id,
        runId: runRow.id,
        startedAt: runRow.started_at,
        msgRow,
      });
      const resolution = resolveRunOutcomeAndSilence({
        notifyPolicy,
        autoArchiveWhenClear,
        status,
        summary,
        finishedAt,
        hasActionableArtifacts,
      });
      outcome = resolution.outcome;
      seenAt = resolution.seenAt;
      alertEmailStatus = resolution.alertEmailStatus;
      shouldSendAlertEmail = resolution.shouldSendAlertEmail;
      autoArchived = Boolean(resolution.autoArchived);

      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET status = ?, finished_at = ?, room_id = ?, summary = ?, error = ?,
              seen_at = ?, outcome = ?, alert_email_status = ?
          WHERE id = ?
        `)
        .run(
          status,
          finishedAt,
          effectiveRoomId,
          summary.slice(0, MAX_RUN_SUMMARY_CHARS),
          error.slice(0, 2000),
          seenAt,
          outcome,
          alertEmailStatus,
          runRow.id
        );

      if (autoArchived) {
        markLinkedMessageAutoArchived(db, {
          messageId: runRow.message_id,
          roomId: effectiveRoomId,
          finishedAt,
        });
      }

      if (updateScheduleLastStatus && runRow.schedule_id) {
        db.db
          .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
          .run(status, nowIso(finishedAt), runRow.schedule_id);
      }
    } else if (
      !isMsgActive &&
      !hasRunningSpawnedSub &&
      !_runningIds.has(runRow.schedule_id) &&
      nowMs - Number(runRow.started_at || 0) > STALE_ORPHAN_RUN_MS
    ) {
      status = 'failed';
      finishedAt = nowMs;
      if (!error) {
        error = '运行超时或已失去关联执行消息（超过 2 小时未完成）';
      }
      const resolution = resolveRunOutcomeAndSilence({
        notifyPolicy,
        autoArchiveWhenClear,
        status,
        summary,
        finishedAt,
      });
      outcome = resolution.outcome;
      seenAt = resolution.seenAt;
      alertEmailStatus = resolution.alertEmailStatus;
      shouldSendAlertEmail = resolution.shouldSendAlertEmail;
      autoArchived = Boolean(resolution.autoArchived);

      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET status = ?, finished_at = ?, room_id = ?, error = ?,
              seen_at = ?, outcome = ?, alert_email_status = ?
          WHERE id = ?
        `)
        .run(
          status,
          finishedAt,
          effectiveRoomId,
          error.slice(0, 2000),
          seenAt,
          outcome,
          alertEmailStatus,
          runRow.id
        );

      if (updateScheduleLastStatus && runRow.schedule_id) {
        db.db
          .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
          .run(status, nowIso(finishedAt), runRow.schedule_id);
      }
    } else if (effectiveRoomId && effectiveRoomId !== String(runRow.room_id || '')) {
      db.db
        .prepare('UPDATE agent_chat_schedule_runs SET room_id = ? WHERE id = ?')
        .run(effectiveRoomId, runRow.id);
    }

    if (shouldSendAlertEmail) {
      void sendInspectionAlertEmail(db, {
        schedule: schedulePolicyRow
          ? {
              id: schedulePolicyRow.id,
              name: schedulePolicyRow.name,
              goal: schedulePolicyRow.goal,
              notifyPolicy,
              alertEmail: String(schedulePolicyRow.alert_email || '').trim(),
            }
          : { id: runRow.schedule_id, name: runRow.title },
        run: {
          id: runRow.id,
          scheduleId: runRow.schedule_id,
          title: runRow.title,
          startedAt: runRow.started_at,
          finishedAt,
          status,
        },
        summary,
        error,
      }).catch(() => {});
      try {
        const refreshed = db.db
          .prepare('SELECT alert_email_status FROM agent_chat_schedule_runs WHERE id = ?')
          .get(runRow.id);
        if (refreshed?.alert_email_status) {
          alertEmailStatus = String(refreshed.alert_email_status);
        }
      } catch {
        // ignore
      }
    }

    if (prevStatus === 'running' && (status === 'completed' || status === 'failed')) {
      emitAgentChatEvent('schedules_changed', {
        scheduleId: String(runRow.schedule_id || ''),
        runId: String(runRow.id || ''),
        status,
        outcome,
        autoArchived,
        unreadResultsCount: countUnreadScheduleResults(db),
        at: nowIso(finishedAt || nowMs),
      });
    }
  } else {
    const msgContent = String(msgRow?.content || '').trim();
    if (status === 'completed' && msgContent.length > summary.length) {
      summary = msgContent.slice(0, MAX_RUN_SUMMARY_CHARS);
      if ((notifyPolicy === 'only_on_issue' || autoArchiveWhenClear !== false) && !seenAt && outcome === 'normal') {
        const hasActionableArtifacts = hasPendingActionableArtifacts(db, {
          roomId: effectiveRoomId,
          messageId: runRow.message_id,
          runId: runRow.id,
          startedAt: runRow.started_at,
          msgRow,
        });
        const resolution = resolveRunOutcomeAndSilence({
          notifyPolicy,
          autoArchiveWhenClear,
          status,
          summary,
          finishedAt: finishedAt || nowMs,
          hasActionableArtifacts,
        });
        outcome = resolution.outcome;
        seenAt = resolution.seenAt;
        alertEmailStatus = resolution.alertEmailStatus || alertEmailStatus;
        db.db
          .prepare(
            'UPDATE agent_chat_schedule_runs SET summary = ?, room_id = ?, seen_at = ?, outcome = ?, alert_email_status = ? WHERE id = ?'
          )
          .run(summary, effectiveRoomId, seenAt, outcome, alertEmailStatus, runRow.id);
        if (resolution.autoArchived) {
          markLinkedMessageAutoArchived(db, {
            messageId: runRow.message_id,
            roomId: effectiveRoomId,
            finishedAt: finishedAt || nowMs,
          });
          emitAgentChatEvent('schedules_changed', {
            scheduleId: String(runRow.schedule_id || ''),
            runId: String(runRow.id || ''),
            status,
            outcome,
            autoArchived: true,
            unreadResultsCount: countUnreadScheduleResults(db),
            at: nowIso(finishedAt || nowMs),
          });
        }
        if (resolution.shouldSendAlertEmail && !alertEmailStatus) {
          void sendInspectionAlertEmail(db, {
            schedule: schedulePolicyRow
              ? {
                  id: schedulePolicyRow.id,
                  name: schedulePolicyRow.name,
                  goal: schedulePolicyRow.goal,
                  notifyPolicy,
                  alertEmail: String(schedulePolicyRow.alert_email || '').trim(),
                }
              : { id: runRow.schedule_id, name: runRow.title },
            run: {
              id: runRow.id,
              scheduleId: runRow.schedule_id,
              title: runRow.title,
              startedAt: runRow.started_at,
              finishedAt: finishedAt || nowMs,
              status,
            },
            summary,
            error,
          }).catch(() => {});
        }
      } else {
        db.db
          .prepare('UPDATE agent_chat_schedule_runs SET summary = ?, room_id = ? WHERE id = ?')
          .run(summary, effectiveRoomId, runRow.id);
      }
    } else if (effectiveRoomId && effectiveRoomId !== String(runRow.room_id || '')) {
      db.db
        .prepare('UPDATE agent_chat_schedule_runs SET room_id = ? WHERE id = ?')
        .run(effectiveRoomId, runRow.id);
    }
  }

  let roomName = '';
  if (effectiveRoomId) {
    if (roomNameMap && roomNameMap.has(effectiveRoomId)) {
      roomName = roomNameMap.get(effectiveRoomId) || '';
    } else {
      roomName = lookupSingleRoomName(db, effectiveRoomId);
      if (roomNameMap && roomName) roomNameMap.set(effectiveRoomId, roomName);
    }
  }

  const isRunActive =
    status === 'running' &&
    (isMsgActive ||
      hasRunningSpawnedSub ||
      _runningIds.has(runRow.schedule_id) ||
      (!msgRow && nowMs - Number(runRow.started_at || 0) <= STALE_ORPHAN_RUN_MS));

  const { followupRoomId, followupRoomName } = resolveVerifiedFollowupRoom(
    db,
    { ...runRow, finished_at: finishedAt },
    {
      scheduleName,
      existingRoomMap: followupRoomMap,
      legacyRooms: legacyFollowupRooms,
    }
  );

  const mapped = mapLocalRunRow(runRow, {
    roomId: effectiveRoomId,
    roomName,
    followupRoomId,
    followupRoomName,
    status,
    finishedAt,
    summary,
    error,
    seenAt,
    outcome,
    alertEmailStatus,
    spawnedRoomId: spawnedRoom?.id || '',
    spawnedRoomName: spawnedRoom?.name || '',
  });
  return {
    run: mapped,
    isRunActive,
    msgRow,
  };
}

export function reconcileScheduleRunByMessageId(db, messageId, { nowMs = Date.now() } = {}) {
  const cleanMsgId = String(messageId || '').trim();
  if (!db?.db || !cleanMsgId) return null;
  ensureScheduleSchema(db);
  const runRow = db.db
    .prepare(
      'SELECT * FROM agent_chat_schedule_runs WHERE message_id = ? ORDER BY started_at DESC LIMIT 1'
    )
    .get(cleanMsgId);
  if (!runRow) return null;
  return reconcileSingleRunRow(db, runRow, {
    nowMs,
    updateScheduleLastStatus: true,
  });
}

export function reconcileAndAttachScheduleRunState(db, scheduleItems = [], { nowMs = Date.now() } = {}) {
  if (!Array.isArray(scheduleItems) || scheduleItems.length === 0) return scheduleItems;

  const localItems = scheduleItems.filter((it) => it && it.engine === 'local' && it.id);
  const latestRunByScheduleId = new Map();
  const roomIdsToLookup = [];

  for (const item of localItems) {
    if (item.roomId) roomIdsToLookup.push(item.roomId);
    const latestRow = db?.db
      ? db.db
          .prepare(
            'SELECT * FROM agent_chat_schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT 1'
          )
          .get(item.id)
      : null;
    if (latestRow) {
      latestRunByScheduleId.set(item.id, latestRow);
      if (latestRow.room_id) roomIdsToLookup.push(latestRow.room_id);
    }
  }

  const roomNameMap = lookupRoomNameMap(db, roomIdsToLookup);

  for (const item of scheduleItems) {
    if (!item || typeof item !== 'object') continue;
    if (item.engine !== 'local') {
      item.isRunningNow = Boolean(item.isRunningNow);
      if (item.activeRun === undefined) item.activeRun = null;
      if (item.latestRun === undefined) item.latestRun = null;
      continue;
    }

    const latestRow = latestRunByScheduleId.get(item.id) || null;
    item.roomName = item.roomId ? roomNameMap.get(item.roomId) || lookupSingleRoomName(db, item.roomId) : '';

    if (latestRow) {
      const { run, isRunActive, msgRow } = reconcileSingleRunRow(db, latestRow, {
        roomNameMap,
        nowMs,
        updateScheduleLastStatus: true,
      });
      const isRunningNow = _runningIds.has(item.id) || isRunActive;
      const latestRunObj = {
        id: run.id,
        roomId: run.roomId,
        roomName: run.roomName,
        messageId: run.messageId,
        dshTaskId: run.dshTaskId,
        status: run.status,
        outcome: run.outcome,
        alertEmailStatus: run.alertEmailStatus,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        seenAt: run.seenAt,
        isUnread: run.isUnread,
        ...(run.spawnedRoomId
          ? { spawnedRoomId: run.spawnedRoomId, spawnedRoomName: run.spawnedRoomName }
          : {}),
      };
      let activeRunObj = null;
      if (isRunningNow) {
        const telemetry = buildActiveRunProgressTelemetry(msgRow, {
          startedAt: run.startedAt || item.lastRunAt || nowMs,
          nowMs,
          fallbackSummary: run.summary || '',
        });
        activeRunObj = {
          id: run.id,
          roomId: run.roomId || item.roomId || '',
          roomName: run.roomName || item.roomName || '',
          messageId: run.messageId,
          dshTaskId: run.dshTaskId,
          status: 'running',
          startedAt: telemetry.startedAt,
          elapsedMs: telemetry.elapsedMs,
          traceCount: telemetry.traceCount,
          currentStep: telemetry.currentStep,
          recentSteps: telemetry.recentSteps,
          ...(run.spawnedRoomId
            ? { spawnedRoomId: run.spawnedRoomId, spawnedRoomName: run.spawnedRoomName }
            : {}),
        };
      }

      item.isRunningNow = isRunningNow;
      item.lastStatus = isRunningNow ? 'running' : run.status || item.lastStatus || '';
      item.activeRun = activeRunObj;
      item.latestRun = latestRunObj;
    } else {
      const isRunningNow = _runningIds.has(item.id);
      item.isRunningNow = isRunningNow;
      if (isRunningNow) {
        item.lastStatus = 'running';
      }
      if (isRunningNow) {
        const telemetry = buildActiveRunProgressTelemetry(null, {
          startedAt: item.lastRunAt || nowMs,
          nowMs,
        });
        item.activeRun = {
          id: '',
          roomId: item.roomId || '',
          roomName: item.roomName || '',
          messageId: '',
          dshTaskId: '',
          status: 'running',
          startedAt: telemetry.startedAt,
          elapsedMs: telemetry.elapsedMs,
          traceCount: telemetry.traceCount,
          currentStep: telemetry.currentStep,
          recentSteps: telemetry.recentSteps,
        };
      } else {
        item.activeRun = null;
      }
      item.latestRun = null;
    }
  }

  return scheduleItems;
}

function sanitizeScheduleId(rawId, label = '定时任务 ID') {
  const id = String(rawId ?? '').trim();
  if (!SAFE_PLAN_ID_RE.test(id)) {
    throw makeHttpError(400, `${label} 格式无效（仅允许 1~65 位字母、数字、下划线或连字符）`);
  }
  return id;
}

function buildStrictDshPlanSaveArgs(payload = {}, dsh = null) {
  const id =
    payload.id !== undefined && payload.id !== null && String(payload.id).trim() !== ''
      ? sanitizeScheduleId(payload.id, 'DSH 计划 ID')
      : nextDshPlanId();

  const name = String(payload.name ?? '').trim();
  if (name.length < 1 || name.length > 48) {
    throw makeHttpError(400, 'DSH 计划名称长度须为 1 ~ 48 个字符');
  }

  const goal = String(payload.goal ?? '').trim();
  if (goal.length < 1 || goal.length > 6000) {
    throw makeHttpError(400, 'DSH 计划目标提示词 (goal) 长度须为 1 ~ 6000 个字符');
  }

  const freq = String(payload.freq ?? payload.scheduleType ?? payload.schedule_type ?? 'daily')
    .trim()
    .toLowerCase();
  if (!VALID_DSH_FREQS.has(freq)) {
    throw makeHttpError(
      400,
      `DSH 原生计划仅支持 once / daily / weekly / weekdays 频率（当前为 "${freq}"）；若需 Cron 或分钟间隔，请改用 engine="local"`
    );
  }

  const kind = String(payload.kind ?? 'custom').trim().toLowerCase();
  if (!VALID_DSH_KINDS.has(kind)) {
    throw makeHttpError(400, 'DSH 计划 kind 仅支持 tasks / nodes / custom');
  }

  const rawTime = payload.time ?? payload.timeHm ?? payload.time_hm ?? '09:00';
  const { str: time } = validateTimeHm(rawTime);

  let date = '';
  if (freq === 'once') {
    const rawDate = payload.date ?? payload.dateYmd ?? payload.date_ymd ?? '';
    date = validateDateYmd(rawDate).str;
  } else {
    // Contract: non-'once' frequencies MUST pass empty string ""
    date = '';
  }

  let weekday = 1;
  if (freq === 'weekly') {
    const parsedWd = Number(payload.weekday);
    if (!Number.isInteger(parsedWd) || parsedWd < 0 || parsedWd > 6) {
      throw makeHttpError(400, 'DSH 每周计划 weekday 必须为 0 ~ 6 的整数（0=周日, 1=周一 ... 6=周六）');
    }
    weekday = parsedWd;
  } else if (payload.weekday !== undefined && payload.weekday !== null && payload.weekday !== '') {
    const parsedWd = Number(payload.weekday);
    weekday = Number.isInteger(parsedWd) && parsedWd >= 0 && parsedWd <= 6 ? parsedWd : 1;
  }

  const args = {
    id,
    name,
    goal,
    freq,
    kind,
    time,
    date,
    weekday,
  };

  if (kind === 'custom') {
    const rawExec = payload.execution && typeof payload.execution === 'object' ? payload.execution : {};
    const fallbackModel =
      (typeof dsh?.getEffectiveConfig === 'function' && dsh.getEffectiveConfig()?.defaultAcpModel) ||
      DEFAULT_ACP_MODEL;
    const model = String(rawExec.model ?? payload.model ?? fallbackModel).trim();
    if (!model || !ACP_MODEL_ID_RE.test(model)) {
      throw makeHttpError(400, 'DSH 自定义计划必须指定合法的 execution.model');
    }

    const rawEffort = rawExec.effort !== undefined ? rawExec.effort : payload.effort;
    let effort = null;
    if (rawEffort !== undefined && rawEffort !== null && String(rawEffort).trim() !== '' && String(rawEffort).trim() !== 'none') {
      const cleanEffort = String(rawEffort).trim().toLowerCase();
      if (!VALID_EFFORTS.has(cleanEffort)) {
        throw makeHttpError(400, 'DSH 计划 execution.effort 仅支持 low / medium / high / xhigh 或 null');
      }
      effort = cleanEffort;
    }

    // Strict DSH schedule_model contract: ONLY { model, effort }
    args.execution = {
      model,
      effort,
    };
  }

  return args;
}

function requireLiveDshForNativeEngine(dsh) {
  if (!dsh || typeof dsh.isLiveReady !== 'function' || !dsh.isLiveReady()) {
    throw makeHttpError(
      400,
      'DSH 服务当前未连接或未配置 Token：请先在聊天室配置 DSH API Token，或改选「Kuro Hub 本地增强调度 (local)」引擎'
    );
  }
}

// =============================================================================
// Local Schedule Execution Engine
// =============================================================================

async function executeLocalScheduleRow({ db, dsh, dispatchRoomHook }, row, triggerNowMs = Date.now()) {
  ensureScheduleSchema(db);
  const runId = generateId('srun');
  const title = `[定时] ${row.name}`;
  const notifyPolicy = normalizeNotifyPolicy(row.notify_policy);
  const autoArchiveWhenClear =
    row.auto_archive_when_clear === undefined || row.auto_archive_when_clear === null
      ? true
      : Boolean(row.auto_archive_when_clear);
  const shouldInjectSilentProtocol =
    notifyPolicy === 'only_on_issue' || autoArchiveWhenClear !== false;
  const effectiveDirective = shouldInjectSilentProtocol
    ? `${UNATTENDED_SCHEDULE_DIRECTIVE}\n\n${SILENT_PATROL_PROTOCOL_DIRECTIVE}`
    : UNATTENDED_SCHEDULE_DIRECTIVE;
  const initialResolvedRoom =
    row.target_type === 'room_message' ? resolveScheduleExecutionRoom(db, row.room_id) : null;
  const targetRoomId =
    row.target_type === 'room_message' ? String(initialResolvedRoom?.id || '') : String(row.room_id || '');
  const unattendedPrompt = buildUnattendedSchedulePrompt(row.goal, {
    scheduleName: row.name,
    notifyPolicy,
    autoArchiveWhenClear,
  });

  db.db
    .prepare(`
      INSERT INTO agent_chat_schedule_runs (
        id, schedule_id, title, started_at, finished_at, status,
        room_id, message_id, dsh_task_id, model, summary, error
      ) VALUES (?, ?, ?, ?, NULL, 'running', ?, '', '', ?, '', '')
    `)
    .run(runId, row.id, title, triggerNowMs, targetRoomId, row.model || '');

  db.db
    .prepare(
      'UPDATE agent_chat_schedules SET last_run_at = ?, last_status = ?, updated_at = ? WHERE id = ?'
    )
    .run(triggerNowMs, 'running', nowIso(triggerNowMs), row.id);

  try {
    let messageId = '';
    let dshTaskId = '';
    let usedModel = row.model || '';
    let summary = '';
    let effectiveRoomId = targetRoomId;
    let hookRes = null;
    let isDemoFallback = false;

    if (typeof dispatchRoomHook === 'function') {
      hookRes = await dispatchRoomHook({
        schedule: mapLocalScheduleRow(row),
        runId,
        unattendedDirective: effectiveDirective,
        unattendedPrompt,
      });
      messageId = String(hookRes?.messageId || '');
      dshTaskId = String(hookRes?.dshTaskId || '');
      usedModel = String(hookRes?.model || usedModel || '');
      summary = String(hookRes?.summary || `已通过聊天室钩子触发定时计划「${row.name}」`);
      isDemoFallback = Boolean(hookRes?.isDemoFallback);
      if (hookRes?.roomId !== undefined) {
        effectiveRoomId = String(hookRes.roomId || '').trim();
      }
    } else if (row.target_type === 'room_message') {
      const resolvedRoomRole = resolveAndValidateScheduleRoomRole(db, {
        targetType: 'room_message',
        rawRoomId: row.room_id,
        rawRoleId: row.role_id,
        allowMissingRoomFallback: true,
      });
      effectiveRoomId = resolvedRoomRole.roomId;
      const { roleId, roomRow: resolvedRoomRow } = resolvedRoomRole;
      const tsUser = nowIso(triggerNowMs);
      const tsAgent = nowIso(triggerNowMs + 1);
      const hasValidRoom = Boolean(effectiveRoomId && resolvedRoomRow);
      const userMsgId = hasValidRoom ? generateId('msg') : '';
      const agentMsgId = hasValidRoom ? generateId('msg') : '';
      messageId = agentMsgId;

      if (hasValidRoom) {
        db.db
          .prepare(`
            INSERT INTO agent_chat_messages (
              id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
              content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
              dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
              usage_json, meta_json, created_at, updated_at
            ) VALUES (?, ?, 'user', 'scheduler', '定时调度器', ?, 1, ?, 'completed', '', 'null', 'schedule', ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
          `)
          .run(
            userMsgId,
            effectiveRoomId,
            roleId,
            row.goal,
            `定时计划「${row.name}」无人值守触发`,
            JSON.stringify({ scheduleId: row.id, runId, unattended: true }),
            tsUser,
            tsUser
          );
      }

      const liveReady = Boolean(dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady());
      let agentStatus = 'completed';
      let agentContent = '';

      if (liveReady) {
        const rawEffModel = usedModel || dsh.getEffectiveConfig()?.defaultAcpModel || DEFAULT_ACP_MODEL;
        let effModel = rawEffModel;
        let effDshEffort = row.effort || 'medium';
        if (isAcpModelId(rawEffModel)) {
          let rawSchedModels = typeof dsh.fetchModels === 'function'
            ? await dsh.fetchModels({ forceRefresh: false }).catch(() => [])
            : [];
          if ((!Array.isArray(rawSchedModels) || rawSchedModels.length === 0) && typeof dsh.fetchModels === 'function') {
            rawSchedModels = await dsh.fetchModels({ forceRefresh: true }).catch(() => []);
          }
          const dshResolved = resolveDshSchedulableModelAndEffort({
            modelId: rawEffModel,
            effort: row.effort || 'medium',
            models: decoratePlanModels(rawSchedModels),
          });
          if (dshResolved.model) {
            effModel = dshResolved.model;
            effDshEffort = dshResolved.effort ?? null;
          }
        }
        usedModel = effModel;
        const spec = isAcpModelId(effModel)
          ? buildAcpTaskSpec({
              role: { id: roleId, name: roleId },
              promptContext: `[定时任务: ${row.name}]\n\n${effectiveDirective}`,
              userContent: row.goal,
              acpModelId: effModel,
              ttl: 900,
              effort: effDshEffort,
            })
          : {
              role: roleId,
              prompt: unattendedPrompt.slice(0, 14000),
              ttl: 900,
            };
        const created = await dsh.createTask(spec, {
          idempotencyKey: makeIdempotencyKey(`sched-${row.id}`),
        });
        dshTaskId = String(created?.id || '');
        agentStatus = 'queued';
        agentContent = `定时任务「${row.name}」已进入无人值守后台执行（DSH 任务 ${dshTaskId || 'pending'}）…`;
        summary = agentContent;
      } else {
        isDemoFallback = true;
        usedModel = usedModel || DEFAULT_ACP_MODEL;
        agentStatus = 'completed';
        agentContent = `【定时巡检回执 · ${row.name}】已在本地调度引擎按无人值守模式自动完成：${row.goal.slice(0, 240)}`;
        summary = agentContent;
      }

      const scheduleDotReport = buildDotReportPayload({
        kind: 'schedule_report',
        title: row.name,
        source: 'schedule',
        sourceLabel: '定时巡检',
        severity: 'info',
        reason: '按计划自动执行（无人值守）',
        summary: agentContent,
        rawDetail: row.goal,
        occurredAt: tsAgent,
      });
      const finalAgentContent = liveReady ? agentContent : formatDotReportMarkdown(scheduleDotReport);
      if (!liveReady) {
        summary = finalAgentContent.slice(0, MAX_RUN_SUMMARY_CHARS);
      }

      if (hasValidRoom) {
        db.db
          .prepare(`
            INSERT INTO agent_chat_messages (
              id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
              content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
              dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
              usage_json, meta_json, created_at, updated_at
            ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, ?, 'null', 'schedule', ?, ?, 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
          `)
          .run(
            agentMsgId,
            effectiveRoomId,
            roleId,
            roleId,
            roleId,
            finalAgentContent,
            agentStatus,
            userMsgId,
            `定时计划「${row.name}」无人值守执行结果`,
            dshTaskId,
            JSON.stringify({
              scheduleId: row.id,
              runId,
              modelUsed: usedModel,
              scheduleName: row.name,
              unattended: true,
              dotReport: scheduleDotReport,
            }),
            tsAgent,
            tsAgent
          );
        emitAgentChatEvent('message_created', {
          roomId: effectiveRoomId,
          messageId: agentMsgId,
          senderType: 'agent',
          roleId,
          status: agentStatus,
          at: tsAgent,
        });
        emitAgentChatEvent('rooms_changed', {
          roomId: effectiveRoomId,
          action: 'schedule_message',
          at: tsAgent,
        });
      }
    } else {
      const liveReady = Boolean(dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady());
      if (liveReady) {
        let spec;
        if (row.target_type === 'dsh_team') {
          spec = {
            role: 'chief',
            team: true,
            review_mode: 'egm',
            prompt: unattendedPrompt.slice(0, 14000),
          };
        } else if (row.target_type === 'dsh_acp') {
          const rawAcpModel = usedModel || dsh.getEffectiveConfig()?.defaultAcpModel || DEFAULT_ACP_MODEL;
          let rawSchedModels = typeof dsh.fetchModels === 'function'
            ? await dsh.fetchModels({ forceRefresh: false }).catch(() => [])
            : [];
          if ((!Array.isArray(rawSchedModels) || rawSchedModels.length === 0) && typeof dsh.fetchModels === 'function') {
            rawSchedModels = await dsh.fetchModels({ forceRefresh: true }).catch(() => []);
          }
          const dshResolved = resolveDshSchedulableModelAndEffort({
            modelId: rawAcpModel,
            effort: row.effort || 'medium',
            models: decoratePlanModels(rawSchedModels),
          });
          const acpModel = dshResolved.model || rawAcpModel;
          usedModel = acpModel;
          spec = buildAcpTaskSpec({
            promptContext: `[定时任务: ${row.name}]\n\n${effectiveDirective}`,
            userContent: row.goal,
            acpModelId: acpModel,
            ttl: 900,
            effort: dshResolved.effort ?? null,
          });
        } else {
          spec = {
            role: row.role_id || 'chief',
            prompt: unattendedPrompt.slice(0, 14000),
            ttl: 900,
          };
        }
        const created = await dsh.createTask(spec, {
          idempotencyKey: makeIdempotencyKey(`sched-${row.id}`),
        });
        dshTaskId = String(created?.id || '');
        summary = `已通过 ${row.target_type} 提交无人值守 DSH 任务 ${dshTaskId}`;
      } else {
        isDemoFallback = true;
        usedModel = usedModel || DEFAULT_ACP_MODEL;
        summary = `[Demo 本地调度] 已完成无人值守定时任务「${row.name}」（模式=${row.target_type}）：${row.goal.slice(0, 200)}`;
      }
    }

    const msgRow = messageId ? lookupLinkedMessageRow(db, messageId) : null;
    effectiveRoomId = String(
      msgRow?.room_id ||
        (hookRes?.roomId !== undefined ? hookRes.roomId : effectiveRoomId) ||
        ''
    ).trim();
    if (!dshTaskId && msgRow?.dsh_task_id) {
      dshTaskId = String(msgRow.dsh_task_id);
    }

    const msgStatusLower = String(msgRow?.status || '').trim().toLowerCase();
    const hookStatusLower = String(hookRes?.status || '').trim().toLowerCase();
    const interactivePause = detectInteractivePauseOnMessage(msgRow);
    const isAsyncExecuting =
      !interactivePause.isBlocked &&
      (ACTIVE_MSG_STATUSES.has(msgStatusLower) || ACTIVE_MSG_STATUSES.has(hookStatusLower));

    if (isAsyncExecuting) {
      const updatedAtNow = Date.now();
      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET finished_at = NULL, status = 'running', room_id = ?, message_id = ?, dsh_task_id = ?, model = ?, summary = ?
          WHERE id = ?
        `)
        .run(
          effectiveRoomId,
          messageId,
          dshTaskId,
          usedModel,
          summary.slice(0, MAX_RUN_SUMMARY_CHARS),
          runId
        );

      db.db
        .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
        .run('running', nowIso(updatedAtNow), row.id);
    } else {
      const finishedAt = Date.now();
      let finalStatus = TERMINAL_MSG_STATUSES.has(msgStatusLower)
        ? normalizeTerminalStatus(msgStatusLower)
        : 'completed';
      let persistedSummary = summary;
      const msgContent = String(msgRow?.content || '').trim();
      if (interactivePause.isBlocked) {
        finalStatus = 'completed';
        persistedSummary = formatUnattendedSettledContent(
          msgContent || summary,
          interactivePause.approvalSummary
        );
      } else if (finalStatus === 'completed' && msgContent.length > persistedSummary.length) {
        persistedSummary = msgContent;
      }

      const hasActionableArtifacts =
        interactivePause.isBlocked ||
        hasPendingActionableArtifacts(db, {
          roomId: effectiveRoomId,
          messageId,
          runId,
          startedAt: triggerNowMs,
          msgRow,
        });
      const resolution = resolveRunOutcomeAndSilence({
        notifyPolicy,
        autoArchiveWhenClear,
        status: finalStatus,
        summary: persistedSummary,
        finishedAt,
        hasActionableArtifacts,
        isDemoFallback,
      });

      db.db
        .prepare(`
          UPDATE agent_chat_schedule_runs
          SET finished_at = ?, status = ?, room_id = ?, message_id = ?, dsh_task_id = ?,
              model = ?, summary = ?, seen_at = ?, outcome = ?, alert_email_status = ?
          WHERE id = ?
        `)
        .run(
          finishedAt,
          finalStatus,
          effectiveRoomId,
          messageId,
          dshTaskId,
          usedModel,
          persistedSummary.slice(0, MAX_RUN_SUMMARY_CHARS),
          resolution.seenAt,
          resolution.outcome,
          resolution.alertEmailStatus,
          runId
        );

      if (resolution.autoArchived) {
        markLinkedMessageAutoArchived(db, {
          messageId,
          roomId: effectiveRoomId,
          finishedAt,
        });
      }

      db.db
        .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
        .run(finalStatus, nowIso(finishedAt), row.id);

      if (resolution.shouldSendAlertEmail) {
        void sendInspectionAlertEmail(db, {
          schedule: mapLocalScheduleRow(row),
          run: {
            id: runId,
            scheduleId: row.id,
            title,
            startedAt: triggerNowMs,
            finishedAt,
            status: finalStatus,
          },
          summary: persistedSummary,
          error: '',
        }).catch(() => {});
      }

      if (finalStatus === 'completed' || finalStatus === 'failed') {
        emitAgentChatEvent('schedules_changed', {
          scheduleId: row.id,
          runId,
          status: finalStatus,
          outcome: resolution.outcome,
          autoArchived: Boolean(resolution.autoArchived),
          unreadResultsCount: countUnreadScheduleResults(db),
          at: nowIso(finishedAt),
        });
      }
    }

    const savedRun = db.db
      .prepare('SELECT * FROM agent_chat_schedule_runs WHERE id = ?')
      .get(runId);
    const roomName = effectiveRoomId ? lookupSingleRoomName(db, effectiveRoomId) : '';
    return mapLocalRunRow(savedRun, { roomId: effectiveRoomId, roomName });
  } catch (err) {
    const finishedAt = Date.now();
    const errMsg = String(err?.message || err || '定时任务执行失败').slice(0, 2000);
    db.db
      .prepare(`
        UPDATE agent_chat_schedule_runs
        SET finished_at = ?, status = 'failed', error = ?, outcome = 'failed'
        WHERE id = ?
      `)
      .run(finishedAt, errMsg, runId);

    db.db
      .prepare('UPDATE agent_chat_schedules SET last_status = ?, updated_at = ? WHERE id = ?')
      .run('failed', nowIso(finishedAt), row.id);

    if (notifyPolicy === 'only_on_issue') {
      void sendInspectionAlertEmail(db, {
        schedule: mapLocalScheduleRow(row),
        run: {
          id: runId,
          scheduleId: row.id,
          title,
          startedAt: triggerNowMs,
          finishedAt,
          status: 'failed',
        },
        summary: '',
        error: errMsg,
      }).catch(() => {});
    }

    emitAgentChatEvent('schedules_changed', {
      scheduleId: row.id,
      runId,
      status: 'failed',
      outcome: 'failed',
      unreadResultsCount: countUnreadScheduleResults(db),
      at: nowIso(finishedAt),
    });

    const savedRun = db.db
      .prepare('SELECT * FROM agent_chat_schedule_runs WHERE id = ?')
      .get(runId);
    const errRoomId = String(savedRun?.room_id || targetRoomId || '').trim();
    const errRoomName = errRoomId ? lookupSingleRoomName(db, errRoomId) : '';
    return mapLocalRunRow(savedRun, { roomId: errRoomId, roomName: errRoomName });
  }
}

// =============================================================================
// Unified Facade API (Used by REST Routes, HubScheduler & MCP Server)
// =============================================================================

export async function listUnifiedSchedules({ db, dsh, includeRemote = true } = {}) {
  ensureScheduleSchema(db);
  const localRows = db.db
    .prepare('SELECT * FROM agent_chat_schedules ORDER BY enabled DESC, created_at DESC')
    .all();
  const localItems = localRows.map(mapLocalScheduleRow).filter(Boolean);

  let dshItems = [];
  let dshSynced = false;
  let dshError = '';

  if (includeRemote && dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady()) {
    try {
      const remote = await dsh.desk('plans', {});
      const rawList = Array.isArray(remote?.plans)
        ? remote.plans
        : Array.isArray(remote)
          ? remote
          : [];
      dshItems = rawList.map(mapDshPlanItem).filter(Boolean);
      dshSynced = true;
    } catch (err) {
      dshSynced = false;
      dshError = String(err?.message || '同步 DSH 定时计划失败');
    }
  } else if (includeRemote) {
    dshSynced = false;
    dshError = dsh ? 'DSH 未配置在线连接，当前仅显示本地增强计划' : '';
  }

  const items = [...dshItems, ...localItems];
  reconcileAndAttachScheduleRunState(db, items);
  const unreadRunCountMap = getUnreadRunCountMap(db);
  let unreadResultsCount = 0;
  for (const item of items) {
    if (item && item.engine === 'local' && item.id) {
      const cnt = unreadRunCountMap.get(item.id) || 0;
      item.unreadRunCount = cnt;
      unreadResultsCount += cnt;
    } else if (item && typeof item === 'object') {
      item.unreadRunCount = 0;
    }
  }
  const enabledCount = items.filter((it) => it.enabled).length;

  return {
    items,
    dshSynced,
    dshError,
    unreadResultsCount,
    summary: {
      total: items.length,
      enabledCount,
      dshCount: dshItems.length,
      localCount: localItems.length,
      unreadResultsCount,
    },
  };
}

export async function saveUnifiedSchedule({ db, dsh }, payload = {}) {
  if (!payload || typeof payload !== 'object') {
    throw makeHttpError(400, '定时计划参数不能为空');
  }
  const engine = String(payload.engine || 'local').trim().toLowerCase();
  if (engine !== 'dsh' && engine !== 'local') {
    throw makeHttpError(400, 'engine 仅支持 "local" 或 "dsh"');
  }

  if (engine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const saveArgs = buildStrictDshPlanSaveArgs(payload, dsh);
    const res = await dsh.desk('plan-save', saveArgs, {
      idempotencyKey: makeIdempotencyKey('plan-save'),
    });
    const returnedPlan =
      res && typeof res === 'object' && res.plan
        ? mapDshPlanItem(res.plan)
        : res && typeof res === 'object' && res.id
          ? mapDshPlanItem({ ...saveArgs, enabled: true, finished: false, ...res })
          : mapDshPlanItem({ ...saveArgs, enabled: true, finished: false });
    return {
      ok: true,
      engine: 'dsh',
      schedule: returnedPlan,
      rawArgs: saveArgs,
      upstream: res,
    };
  }

  // Local enhanced schedule engine
  ensureScheduleSchema(db);
  const nowMs = payload.nowMs !== undefined ? Number(payload.nowMs) : Date.now();
  const ts = nowIso(nowMs);

  const isUpdate = Boolean(payload.id && String(payload.id).trim());
  const id = isUpdate ? sanitizeScheduleId(payload.id) : generateId('sched');
  const existing = isUpdate
    ? db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(id)
    : null;

  const name = String(payload.name ?? existing?.name ?? '').trim();
  if (!name || name.length > 80) {
    throw makeHttpError(400, '定时任务名称不能为空且不超过 80 个字符');
  }

  const goal = String(payload.goal ?? existing?.goal ?? '').trim();
  if (!goal || goal.length > 12000) {
    throw makeHttpError(400, '定时任务提示词 (goal) 不能为空且不超过 12000 个字符');
  }

  const scheduleType = String(
    payload.scheduleType ?? payload.schedule_type ?? payload.freq ?? existing?.schedule_type ?? 'daily'
  )
    .trim()
    .toLowerCase();
  if (!VALID_LOCAL_SCHEDULE_TYPES.has(scheduleType)) {
    throw makeHttpError(
      400,
      `无效的 scheduleType "${scheduleType}"，允许值: cron, interval, daily, weekdays, weekly, once`
    );
  }

  let cronExpr = String(payload.cronExpr ?? payload.cron_expr ?? existing?.cron_expr ?? '').trim();
  let intervalMinutes = Number(
    payload.intervalMinutes ?? payload.interval_minutes ?? existing?.interval_minutes ?? 0
  );
  const rawTime = payload.timeHm ?? payload.time_hm ?? payload.time ?? existing?.time_hm ?? '09:00';
  const timeHm = validateTimeHm(rawTime).str;
  let dateYmd = String(
    payload.dateYmd ?? payload.date_ymd ?? payload.date ?? existing?.date_ymd ?? ''
  ).trim();
  let weekday = Number(payload.weekday ?? existing?.weekday ?? 1);

  if (scheduleType === 'cron') {
    cronExpr = parseCronExpression(cronExpr).expr;
  } else if (scheduleType === 'interval') {
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 10080) {
      throw makeHttpError(400, 'intervalMinutes 必须为 1 ~ 10080 之间的整数（分钟）');
    }
  } else if (scheduleType === 'once') {
    dateYmd = validateDateYmd(dateYmd).str;
  } else if (scheduleType === 'weekly') {
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw makeHttpError(400, 'weekday 必须为 0 ~ 6 的整数（0=周日, 1=周一 ... 6=周六）');
    }
  }
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    weekday = 1;
  }
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 0) {
    intervalMinutes = 0;
  }

  const targetType = String(
    payload.targetType ?? payload.target_type ?? existing?.target_type ?? 'room_message'
  )
    .trim()
    .toLowerCase();
  if (!VALID_LOCAL_TARGET_TYPES.has(targetType)) {
    throw makeHttpError(
      400,
      'targetType 仅支持 room_message / dsh_role / dsh_team / dsh_acp'
    );
  }

  const rawRoomId = String(payload.roomId ?? payload.room_id ?? existing?.room_id ?? '').trim();
  const rawRoleId = String(payload.roleId ?? payload.role_id ?? existing?.role_id ?? '').trim();
  const { roomId, roleId } = resolveAndValidateScheduleRoomRole(db, {
    targetType,
    rawRoomId,
    rawRoleId,
    allowMissingRoomFallback: Boolean(existing),
  });

  const model = String(payload.model ?? existing?.model ?? '').trim();
  if (model && !ACP_MODEL_ID_RE.test(model)) {
    throw makeHttpError(400, 'model 格式无效');
  }

  const rawEffort = payload.effort !== undefined ? payload.effort : existing?.effort ?? 'medium';
  const effort = rawEffort ? String(rawEffort).trim().toLowerCase() : 'medium';
  if (effort && !VALID_EFFORTS.has(effort)) {
    throw makeHttpError(400, 'effort 仅支持 low / medium / high / xhigh');
  }

  const enabled =
    payload.enabled !== undefined ? (payload.enabled ? 1 : 0) : existing ? Number(existing.enabled) : 1;

  const rawNotifyPolicy =
    payload.notifyPolicy !== undefined ? payload.notifyPolicy : payload.notify_policy;
  let notifyPolicy;
  if (rawNotifyPolicy !== undefined && rawNotifyPolicy !== null && String(rawNotifyPolicy).trim() !== '') {
    const cleanPolicy = String(rawNotifyPolicy).trim().toLowerCase();
    if (!VALID_NOTIFY_POLICIES.has(cleanPolicy)) {
      throw makeHttpError(400, 'notifyPolicy 仅支持 always 或 only_on_issue');
    }
    notifyPolicy = cleanPolicy;
  } else if (existing) {
    notifyPolicy = normalizeNotifyPolicy(existing.notify_policy);
  } else {
    notifyPolicy = inferDefaultNotifyPolicy({ id, name, goal });
  }

  const rawAlertEmail =
    payload.alertEmail !== undefined ? payload.alertEmail : payload.alert_email;
  const alertEmail =
    rawAlertEmail !== undefined
      ? validateAlertEmailInput(rawAlertEmail)
      : String(existing?.alert_email || '').trim();

  const rawAutoArchive =
    payload.autoArchiveWhenClear !== undefined
      ? payload.autoArchiveWhenClear
      : payload.auto_archive_when_clear;
  const existingAutoArchiveFallback = existing
    ? existing.auto_archive_when_clear === undefined || existing.auto_archive_when_clear === null
      ? true
      : Boolean(existing.auto_archive_when_clear)
    : true;
  const autoArchiveWhenClear = parseAutoArchiveWhenClear(rawAutoArchive, existingAutoArchiveFallback);

  const computedNext = computeNextRunMs(
    {
      scheduleType,
      cronExpr,
      intervalMinutes,
      timeHm,
      dateYmd,
      weekday,
    },
    nowMs
  );

  if (scheduleType === 'once' && enabled === 1 && computedNext === null && !payload.allowPast) {
    throw makeHttpError(400, '单次执行时间必须晚于当前东八区时间');
  }

  const nextRunAt = enabled === 1 ? computedNext : null;
  const finished = scheduleType === 'once' && computedNext === null && !enabled ? Number(existing?.finished || 0) : 0;

  if (existing) {
    db.db
      .prepare(`
        UPDATE agent_chat_schedules
        SET name = ?, goal = ?, schedule_type = ?, cron_expr = ?, interval_minutes = ?,
            time_hm = ?, date_ymd = ?, weekday = ?, target_type = ?, room_id = ?,
            role_id = ?, model = ?, effort = ?, enabled = ?, finished = ?,
            notify_policy = ?, alert_email = ?, auto_archive_when_clear = ?,
            next_run_at = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        name,
        goal,
        scheduleType,
        cronExpr,
        intervalMinutes,
        timeHm,
        dateYmd,
        weekday,
        targetType,
        roomId,
        roleId,
        model,
        effort,
        enabled,
        finished,
        notifyPolicy,
        alertEmail,
        autoArchiveWhenClear,
        nextRunAt,
        ts,
        id
      );
  } else {
    db.db
      .prepare(`
        INSERT INTO agent_chat_schedules (
          id, name, goal, schedule_type, cron_expr, interval_minutes,
          time_hm, date_ymd, weekday, target_type, room_id, role_id,
          model, effort, enabled, finished, notify_policy, alert_email,
          auto_archive_when_clear, next_run_at, last_run_at, last_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, '', ?, ?)
      `)
      .run(
        id,
        name,
        goal,
        scheduleType,
        cronExpr,
        intervalMinutes,
        timeHm,
        dateYmd,
        weekday,
        targetType,
        roomId,
        roleId,
        model,
        effort,
        enabled,
        notifyPolicy,
        alertEmail,
        autoArchiveWhenClear,
        nextRunAt,
        ts,
        ts
      );
  }

  const saved = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(id);
  const mappedSaved = mapLocalScheduleRow(saved);
  if (mappedSaved) reconcileAndAttachScheduleRunState(db, [mappedSaved]);
  return {
    ok: true,
    engine: 'local',
    schedule: mappedSaved,
  };
}

export async function toggleUnifiedSchedule({ db, dsh }, { engine = 'local', id, enabled } = {}) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const res = await dsh.desk(
      'plan-toggle',
      { id: cleanId },
      { idempotencyKey: makeIdempotencyKey('plan-toggle') }
    );
    return { ok: true, engine: 'dsh', id: cleanId, upstream: res };
  }

  ensureScheduleSchema(db);
  const row = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  if (!row) {
    throw makeHttpError(404, `本地定时任务不存在: ${cleanId}`);
  }

  const nowMs = Date.now();
  const nextEnabled =
    enabled !== undefined ? (enabled ? 1 : 0) : row.enabled ? 0 : 1;

  let nextRunAt = null;
  let nextFinished = Number(row.finished || 0);
  if (nextEnabled === 1) {
    nextRunAt = computeNextRunMs(row, nowMs);
    if (row.schedule_type === 'once' && nextRunAt === null) {
      throw makeHttpError(400, '单次计划设定时间已过，请先更新执行日期后再启用');
    }
    nextFinished = 0;
  }

  db.db
    .prepare(
      'UPDATE agent_chat_schedules SET enabled = ?, finished = ?, next_run_at = ?, updated_at = ? WHERE id = ?'
    )
    .run(nextEnabled, nextFinished, nextRunAt, nowIso(nowMs), cleanId);

  const updated = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  const mappedUpdated = mapLocalScheduleRow(updated);
  if (mappedUpdated) reconcileAndAttachScheduleRunState(db, [mappedUpdated]);
  return {
    ok: true,
    engine: 'local',
    schedule: mappedUpdated,
  };
}

export async function deleteUnifiedSchedule({ db, dsh }, { engine = 'local', id } = {}) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const res = await dsh.desk(
      'plan-delete',
      { id: cleanId },
      { idempotencyKey: makeIdempotencyKey('plan-delete') }
    );
    return { ok: true, engine: 'dsh', deleted: true, id: cleanId, upstream: res };
  }

  ensureScheduleSchema(db);
  const existing = db.db.prepare('SELECT id FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  if (!existing) {
    throw makeHttpError(404, `本地定时任务不存在: ${cleanId}`);
  }

  db.db.exec('BEGIN IMMEDIATE');
  try {
    db.db.prepare('DELETE FROM agent_chat_schedule_runs WHERE schedule_id = ?').run(cleanId);
    db.db.prepare('DELETE FROM agent_chat_schedules WHERE id = ?').run(cleanId);
    db.db.exec('COMMIT');
  } catch (err) {
    try {
      db.db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }

  return { ok: true, engine: 'local', deleted: true, id: cleanId };
}

export async function runUnifiedScheduleNow(
  { db, dsh, dispatchRoomHook },
  { engine = 'local', id } = {}
) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    // CRITICAL: DSH uses Idempotency-Key as desk_slots.slot PK, so every manual run MUST generate a unique key!
    const uniqueKey = `plan-run-${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}`;
    const res = await dsh.desk('plan-run', { id: cleanId }, { idempotencyKey: uniqueKey });
    return {
      ok: true,
      engine: 'dsh',
      id: cleanId,
      idempotencyKey: uniqueKey,
      upstream: res,
    };
  }

  ensureScheduleSchema(db);
  const row = db.db.prepare('SELECT * FROM agent_chat_schedules WHERE id = ?').get(cleanId);
  if (!row) {
    throw makeHttpError(404, `本地定时任务不存在: ${cleanId}`);
  }

  const addedRunning = !_runningIds.has(cleanId);
  _runningIds.add(cleanId);
  let run;
  try {
    run = await executeLocalScheduleRow({ db, dsh, dispatchRoomHook }, row, Date.now());
  } finally {
    if (addedRunning) _runningIds.delete(cleanId);
  }
  return {
    ok: run.status !== 'failed',
    engine: 'local',
    id: cleanId,
    run,
  };
}

export async function listScheduleRuns(
  { db, dsh },
  { engine = 'local', id, before = '' } = {}
) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanId = sanitizeScheduleId(id);

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const cleanBefore = String(before ?? '').trim();
    const res = await dsh.desk('reports', {
      id: cleanId,
      ...(cleanBefore ? { before: cleanBefore } : {}),
    });
    return {
      engine: 'dsh',
      scheduleId: cleanId,
      items: Array.isArray(res?.items) ? res.items : [],
      before: res?.before ?? null,
    };
  }

  ensureScheduleSchema(db);
  const cleanBefore = String(before ?? '').trim();
  const beforeMs = cleanBefore && /^\d+$/.test(cleanBefore) ? Number(cleanBefore) : 0;

  const rows =
    beforeMs > 0
      ? db.db
          .prepare(
            'SELECT * FROM agent_chat_schedule_runs WHERE schedule_id = ? AND started_at < ? ORDER BY started_at DESC LIMIT 50'
          )
          .all(cleanId, beforeMs)
      : db.db
          .prepare(
            'SELECT * FROM agent_chat_schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT 50'
          )
          .all(cleanId);

  const roomNameMap = lookupRoomNameMap(
    db,
    rows.map((r) => r.room_id).filter(Boolean)
  );
  const followupRoomMap = lookupRoomNameMap(
    db,
    rows.map((r) => r.followup_room_id).filter(Boolean)
  );
  const needsLegacyFollowup = rows.some((r) => !String(r.followup_room_id || '').trim());
  const legacyFollowupRooms = needsLegacyFollowup ? lookupLegacyFollowupRooms(db) : [];
  let schedName = '';
  try {
    const sRow = db.db
      .prepare('SELECT name FROM agent_chat_schedules WHERE id = ?')
      .get(cleanId);
    schedName = String(sRow?.name || '').trim();
  } catch {
    schedName = '';
  }
  const items = rows.map((row, idx) => {
    const res = reconcileSingleRunRow(db, row, {
      roomNameMap,
      followupRoomMap,
      legacyFollowupRooms,
      scheduleName: schedName,
      updateScheduleLastStatus: idx === 0 && beforeMs === 0,
    });
    return res.run;
  });
  const nextBefore = items.length === 50 ? String(items[items.length - 1].startedAt) : null;
  return {
    engine: 'local',
    scheduleId: cleanId,
    items,
    before: nextBefore,
  };
}

export async function getScheduleRunDetail(
  { db, dsh },
  { engine = 'local', reportId } = {}
) {
  const normEngine = String(engine || 'local').trim().toLowerCase();
  const cleanReportId = sanitizeScheduleId(reportId, '执行报告 ID');

  if (normEngine === 'dsh') {
    requireLiveDshForNativeEngine(dsh);
    const detail = await dsh.desk('report', { id: cleanReportId });
    return {
      engine: 'dsh',
      report:
        detail && typeof detail === 'object'
          ? { ...detail, isUnattended: true }
          : detail,
    };
  }

  ensureScheduleSchema(db);
  const row = db.db
    .prepare('SELECT * FROM agent_chat_schedule_runs WHERE id = ?')
    .get(cleanReportId);
  if (!row) {
    throw makeHttpError(404, `执行记录不存在: ${cleanReportId}`);
  }
  let schedRow = null;
  try {
    schedRow = row.schedule_id
      ? db.db
          .prepare(
            'SELECT name, goal, role_id, notify_policy, alert_email, auto_archive_when_clear FROM agent_chat_schedules WHERE id = ?'
          )
          .get(row.schedule_id)
      : null;
  } catch {
    schedRow = null;
  }
  const latestForSchedule = db.db
    .prepare(
      'SELECT id FROM agent_chat_schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT 1'
    )
    .get(row.schedule_id);
  const { run } = reconcileSingleRunRow(db, row, {
    scheduleName: String(schedRow?.name || '').trim(),
    updateScheduleLastStatus: Boolean(latestForSchedule && latestForSchedule.id === row.id),
  });

  // Always read full untruncated content & live traces even if the original room was deleted
  const msgRow = row.message_id ? lookupLinkedMessageRow(db, row.message_id) : null;
  const msgContent = String(msgRow?.content || '').trim();
  const runSummary = String(run.summary || '').trim();
  let fullContent =
    msgContent.length > runSummary.length && run.status !== 'failed'
      ? msgContent
      : runSummary || msgContent;

  const parsedTraces = safeParseJson(msgRow?.traces_json, []);
  const traces = Array.isArray(parsedTraces) ? parsedTraces : [];

  const parsedMeta = safeParseJson(msgRow?.meta_json, {});
  let uiBlocks = Array.isArray(parsedMeta?.uiBlocks) ? parsedMeta.uiBlocks : [];
  if (uiBlocks.length === 0 && fullContent) {
    const extracted = extractGenUiFromText(fullContent);
    if (Array.isArray(extracted?.uiBlocks) && extracted.uiBlocks.length > 0) {
      uiBlocks = extracted.uiBlocks;
      if (extracted.cleanedContent) {
        fullContent = extracted.cleanedContent;
      }
    }
  }

  return {
    engine: 'local',
    report: {
      ...run,
      summary: fullContent,
      answer: fullContent,
      traces,
      uiBlocks,
      isUnattended: true,
      scheduleName: String(schedRow?.name || run.title || '').replace(/^\[定时\]\s*/, ''),
      scheduleGoal: String(schedRow?.goal || ''),
      roleId: String(schedRow?.role_id || ''),
      notifyPolicy: normalizeNotifyPolicy(schedRow?.notify_policy),
      alertEmail: String(schedRow?.alert_email || '').trim(),
      autoArchiveWhenClear:
        schedRow?.auto_archive_when_clear === undefined || schedRow?.auto_archive_when_clear === null
          ? true
          : Boolean(schedRow.auto_archive_when_clear),
    },
  };
}

export async function tickLocalSchedules({
  db,
  dsh,
  dispatchRoomHook,
  nowMs = Date.now(),
} = {}) {
  ensureScheduleSchema(db);
  // Reconcile any in-flight running schedule runs so completed/failed runs emit schedules_changed promptly
  try {
    const runningRows = db.db
      .prepare("SELECT * FROM agent_chat_schedule_runs WHERE status = 'running'")
      .all();
    for (const r of runningRows) {
      reconcileSingleRunRow(db, r, { nowMs, updateScheduleLastStatus: true });
    }
  } catch {
    // ignore background reconcile errors
  }

  const dueRows = db.db
    .prepare(
      'SELECT * FROM agent_chat_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC'
    )
    .all(nowMs);

  const triggered = [];
  const tasks = [];

  for (const row of dueRows) {
    if (_runningIds.has(row.id)) {
      continue;
    }
    _runningIds.add(row.id);

    // Advance next_run_at immediately before async execution to prevent duplicate triggers
    if (row.schedule_type === 'once') {
      db.db
        .prepare(
          'UPDATE agent_chat_schedules SET enabled = 0, finished = 1, next_run_at = NULL, updated_at = ? WHERE id = ?'
        )
        .run(nowIso(nowMs), row.id);
    } else {
      let nextRunAt = null;
      try {
        nextRunAt = computeNextRunMs(row, nowMs);
      } catch {
        nextRunAt = nowMs + 3600_000;
      }
      db.db
        .prepare('UPDATE agent_chat_schedules SET next_run_at = ?, updated_at = ? WHERE id = ?')
        .run(nextRunAt, nowIso(nowMs), row.id);
    }

    const p = executeLocalScheduleRow({ db, dsh, dispatchRoomHook }, row, nowMs)
      .then((run) => {
        triggered.push(run);
        return run;
      })
      .finally(() => {
        _runningIds.delete(row.id);
      });
    tasks.push(p);
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return {
    checkedAt: nowMs,
    dueCount: dueRows.length,
    triggeredCount: triggered.length,
    runs: triggered,
  };
}
