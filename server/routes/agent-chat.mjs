import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { generateId } from '../db.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  buildProactivePromptContext,
  ensureAssistantInboxRoom,
  isSensitiveNote,
  scheduleChatMemoryExtraction,
} from '../lib/proactive-assistant.mjs';
import {
  ARCHIVE_CATEGORY_PRESETS,
  DEFAULT_ARTIFACT_RULES,
  MAX_MULTIMODAL_IMAGE_BYTES,
  MAX_TEXT_EXCERPT_CHARS,
  MAX_UPLOAD_BYTES,
  VALID_ARTIFACT_CATEGORIES,
  VALID_ARTIFACT_SOURCES,
  VALID_PROTOCOLS,
  VALID_RETENTION_DELETE_MODES,
  buildSafeContentDisposition,
  createStorageAdapter,
  extractExtFromFilename,
  extractTextExcerpt,
  inferArtifactCategory,
  inferMimeFromExt,
  isTextLikeArtifact,
  maskTargetConfig,
  mergeTargetConfigSecrets,
  previewArtifactPathTemplate,
  pruneEmptyParentDirs,
  renderArtifactPath,
  resolveArchivePresetKey,
  resolveSafeLocalPath,
  sanitizeExt,
  sha256Buffer,
  validateImageIfApplicable,
} from '../lib/artifact-storage.mjs';
import { buildZipBuffer } from '../lib/mini-zip.mjs';
import {
  isValidHttpUrl,
  readJsonBody,
  safeDecodeURIComponent,
  sendError,
  sendJson,
} from '../http-utils.mjs';
import {
  BUILTIN_DSH_ROLES,
  DEFAULT_ACP_MODEL,
  REPLY_MARKDOWN_FORMAT_PROMPT,
  buildAcpTaskSpec,
  resolveDshSchedulableModelAndEffort,
  classifyModelFamily,
  decoratePlanModels,
  extractModelEffortSuffix,
  extractModelSubfamily,
  inferModelEfforts,
  isAcpModelId,
  makeIdempotencyKey,
  matchModelWithEffortSuffix,
  normalizeRoleThoughtLevel,
  pickPreferredAcpModel,
} from '../adapters/dsh.mjs';
import {
  AcpDispatchUncertainError,
  AcpPoolManager,
  buildAcpSessionKey,
  selectAcpTier,
  sha256Hex,
} from '../adapters/acp-client.mjs';
import {
  deleteUnifiedSchedule,
  getScheduleRunDetail,
  listScheduleRuns,
  listUnifiedSchedules,
  runUnifiedScheduleNow,
  saveUnifiedSchedule,
  toggleUnifiedSchedule,
} from '../agent-schedules.mjs';
import { probeNodeTcp } from '../adapters/vps-providers.mjs';
import {
  GEN_UI_SYSTEM_PROMPT,
  buildDemoGenUiBlocks,
  extractGenUiFromText,
  hasDeliveredClientAction,
  panelCardsToGenUiBlocks,
  sanitizeGenUiBlocks,
} from '../lib/gen-ui.mjs';
import {
  attachAgentChatSseClient,
  closeAllAgentChatSseClients,
  emitAgentChatEvent,
  getAgentChatSseClientCount,
  onAgentChatSseClientCountChange,
} from '../lib/agent-chat-events.mjs';
import {
  DEFAULT_ROUTING_PRESET,
  PRESET_META,
  ROUTING_PRESETS,
  buildRoutingStatusSnapshot,
  clampEffortToModel,
  defaultCircuitBreaker,
  detectNaturalEscalationIntent,
  getModelCapability,
  getModelTierRank,
  normalizeRoutingPreset,
  parseInlineRoutingDirective,
  resolveEscalationTarget,
  routeModelRequest,
} from '../lib/model-router.mjs';
import { isRoleAllowedForHomenetMcp } from './mcp.mjs';
import {
  SESSION_TOOL_OPENAI_DEFS,
  executeSessionTool,
} from '../lib/session-tools.mjs';
import {
  HUB_READ_TOOL_OPENAI_DEFS,
  buildHubReadToolManifestPrompt,
  buildVpsSubSnapshotData,
  executeHubReadTool,
  getHubReadToolLabel,
  isHubReadToolName,
} from '../lib/hub-read-tools.mjs';
import {
  SEMANTIC_DSH_HANDOFF_SENTINEL,
  buildSemanticHandoffDirectivePrompt,
  detectMissingToolDeadEnd,
  dispatchSemantics,
} from '../lib/semantic-dispatcher.mjs';

function isRoleAllowedForHubData(db, roleId) {
  if (!db) return true;
  if (typeof isRoleAllowedForHomenetMcp === 'function') {
    return Boolean(isRoleAllowedForHomenetMcp(db, roleId));
  }
  return true;
}

export const ASSISTANT_ROOM_ID = 'room-assistant-main';
export const DEFAULT_ROOM_ID = 'room-homelab-hub';
export const DEFAULT_STORAGE_TARGET_ID = 'target-local-default';
export { REPLY_MARKDOWN_FORMAT_PROMPT };
const MAX_BATCH_ARTIFACT_IDS = 200;
const MAX_BATCH_ZIP_RAW_BYTES = 120 * 1024 * 1024; // 120 MB safety cap
const VALID_TODO_STATUSES = new Set(['todo', 'in_progress', 'done', 'blocked']);
const ACTIVE_STATUSES = new Set(['queued', 'running', 'approval_required', 'waiting_approval']);
const APPROVAL_STATUSES = new Set(['approval_required', 'waiting_approval']);
const IN_FLIGHT_STATUSES = new Set(['queued', 'running']);
const VALID_IN_FLIGHT_POLICIES = new Set(['auto', 'interrupt_merge', 'guide', 'parallel']);
const VALID_EXECUTION_MODES = new Set(['dsh_acp', 'dsh_role', 'local_acp']);
const VALID_USAGE_DAYS = new Set([7, 30, 90]);
const VALID_THOUGHT_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
const VALID_GATEWAY_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
const ACP_MODEL_ID_RE = /^[a-zA-Z0-9._:@/+-]{1,128}$/;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'error', 'denied', 'cancelled', 'expired']);
const LIFECYCLE_ONLY_TRACE_TOOLS = new Set(['queued', 'running', 'completed', 'event', 'pending']);
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,65}$/;
const SAFE_TASK_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

const SANDBOX_READONLY_SESSION_TOOLS = new Set(['session_list', 'session_read']);
const SANDBOX_PROMPT_PREFIX =
  '[[KURO_SANDBOX_MODE]]\n[权限模式：沙箱受限] 用户已手动开启沙箱模式，仅允许只读分析，不要执行修改系统、写入或高危命令。\n\n';
const DEFAULT_PERMISSION_MODE = 'full_access';

function normalizePermissionMode(raw) {
  return String(raw || '').trim() === 'sandbox' ? 'sandbox' : DEFAULT_PERMISSION_MODE;
}

const KURO_HUB_SYSTEM_MANIFEST =
  '[Kuro Hub 系统架构自述] Kuro Hub 是用户的实时家庭网络中枢控制平面（Node.js + SQLite），统一接入 Proxmox VE (PVE)、Headscale Mesh 与 Split DNS、OpenLucky 反向代理 / SSL / WAF、Service Gateway 局域网免密门户、VPS 节点与 Clash/Mihomo 订阅、Homepage 导航门户、安全异常日志、个人随手记/往来账，以及 12 号机 DSH 与 LiteLLM 模型网关。\n' +
  '- 领域指代消歧：当用户在本系统提到“订阅 / 我的订阅 / 订阅情况 / 节点 / 流量”而未指明其他服务时，默认指 **Kuro Hub 管理的 Clash/Mihomo 代理订阅与 VPS 节点**。\n' +
  '- 数据获取与安全约束：优先调用本机直连只读工具（`hub_subscriptions_list` / `hub_vps_nodes_list` / `hub_system_overview`）直接获取真实数据；严禁编造数字，严禁向用户泄露原始订阅 token/uuid/密钥。';

const GEN_UI_TRIGGER_RE =
  /(?:指标|状态|巡检|监控|健康|对比|比较|表格|图表|趋势|统计|汇总|清单|排障|排查|步骤|方案|架构|概览|dashboard|metrics|chart|table|compare|report|pve|openlucky|waf|headscale|vps|节点|账本|流量|磁盘|内存|cpu|vnc|novnc|控制台|终端|terminal|虚拟机|vmid|lxc|容器|关机|重启|开机|复位|跳转)/i;

const CAPABILITY_INQUIRY_RE =
  /^(?:你|小黑|群管家|系统|这里|助手)?(?:可以|能不能|能否|支持|会|是否可以|是否支持|可不可以|怎么|如何).{0,56}(?:吗|么|呢|？|\?)?$/i;

const EXPLICIT_DSH_OR_DEEP_RE =
  /(?:走\s*dsh|用\s*dsh|12\s*号机|最强模型|满血|深度(?:分析|排查|审计|复核|调研)|架构设计|完整.*(?:PRD|方案|报告)|(?:use|switch\s+to)\s+(?:the\s+)?strongest)/i;

const HOST_EXECUTION_OR_OPS_RE =
  /(?:执行命令|跑一下|重启|停止服务|启动服务|部署|发布上线|卸载|安装软件|升级系统|清理磁盘|删除文件|修改代码|改一下代码|改代码|写代码并|提交代码|推送代码|拉取代码|排查日志|查日志|查一下日志|失败日志|报错日志|构建日志|运行日志|完成修复|修复验证|直接修复|github\s*actions|gitlab\s*ci|\bgh\s+run\b|\bgit\s+(?:log|diff|show|status|pull|push|commit|checkout)\b|run\s+failed|(?:排查|定位|修复|修一下|解决|检查).{0,28}(?:\bci\b|工作流|workflow|流水线|构建|测试|仓库|提交|commit|代码|bug|故障|异常|服务)|登录.*机|ssh\s+|docker\s+|kubectl|systemctl|crontab|巡检.*(?:节点|主机|集群|服务器)|扫描.*(?:端口|漏洞)|写.*脚本并|(?:创建|新建|(?<!可以|能否|是否可以|可不可以)帮我(?:设|建|配)置?).{0,24}定时|开启.*(?:waf|规则|服务)|关闭.*(?:waf|规则|服务))/i;

function isLifecycleOnlyTraceEntry(tr) {
  if (!tr || typeof tr !== 'object') return false;
  const toolName = String(tr.tool || tr.name || '').trim().toLowerCase();
  if (!LIFECYCLE_ONLY_TRACE_TOOLS.has(toolName)) return false;
  const out = String(tr.output ?? tr.detail ?? tr.content ?? '').trim().toLowerCase();
  return !tr.args && (!out || out === toolName || LIFECYCLE_ONLY_TRACE_TOOLS.has(out));
}

export const TRUNCATED_DSH_PREAMBLE_NOTE =
  '\n\n> ⚠️ 本次执行在工具调用阶段被提前中断，未返回完整排查结论；请点击「重试」或补充上下文继续。';

const NON_TOOL_METADATA_TRACE_TOOLS = new Set([
  'dispatch',
  'dsh_handoff',
  'model_handoff',
  'model_switch',
]);

const DSH_ACTIONABLE_EXECUTION_DIRECTIVE =
  '[DSH 执行要求] 本任务已路由至 12 号机执行引擎，请直接调用工具完成实际查询/排查/操作并在最终回复中给出完整结论与依据；切勿仅输出“我先检查一下/先尝试读取”等开场白就结束回复。禁止执行全盘无界搜索（如 `find / ...`），避免耗时卡死。';

const TRUNCATED_PREAMBLE_CONCLUSION_GUARD_RE =
  /(?:已完成|已修复|已解决|已处理|已确认|已更新|已删除|已重启|已部署|搞定|完成啦|没问题|没有问题|可以的|没发现|没有发现|运行正常|状态正常|结论|原因(?:是|为)|根因(?:是|为)|结果(?:是|为)|答案(?:是|为)|如下|报错(?:是|为)|显示为|状态(?:是|为)|查了一下|看了一下|检查了|确认了|核查了|\b(?:done|completed|fixed|resolved|success|root\s+cause|conclusion)\b)/i;

const TRUNCATED_PREAMBLE_ZH_RE =
  /^(?:(?:好(?:的)?|收到|明白|了解|行|嗯)[，,、\s]*)?(?:(?:我|咱|这边)(?:先来|先去|先帮(?:你|您)|先尝试|先试着|先开始|先|来先?|这就|马上)|让(?:我|咱)(?:先来|先去|先尝试|先试着|先|来先?|去先?)|先(?:来|去|帮(?:你|您)|尝试|试着)?)(?:查(?:看|询|找|一下|一查)?|检查|核查|排查|读取|拉取|获取|检索|搜索|定位|分析|看(?:一下|看)|翻(?:一下|看)|确认(?:一下)?|测试(?:一下)?|运行|执行|登录|连接|扫描|验证|梳理|追踪|比对|核对|收集)[^。！？!?\r\n]{0,36}[。….\s]*$/;

const TRUNCATED_PREAMBLE_EN_RE =
  /^(?:(?:ok(?:ay)?|sure|got it)[,.\s]+)?(?:let\s+me|i(?:'ll|\s+will|\s+am\s+going\s+to|\s+am\s+about\s+to))\s+(?:first\s+)?(?:check|inspect|look\s+(?:at|into)|read|fetch|pull|search|investigate|verify|trace|diagnose|review|run)\b[^.!?\r\n]{0,36}[.…\s]*$/i;

function isNonToolExecutionTraceEntry(tr) {
  if (!tr || typeof tr !== 'object') return true;
  if (isLifecycleOnlyTraceEntry(tr)) return true;
  const toolName = String(tr.tool || tr.name || tr.status || '').trim().toLowerCase();
  if (!toolName) return true;
  if (NON_TOOL_METADATA_TRACE_TOOLS.has(toolName)) return true;
  if (LIFECYCLE_ONLY_TRACE_TOOLS.has(toolName)) {
    const out = String(tr.output ?? tr.detail ?? tr.content ?? '').trim().toLowerCase();
    return !tr.args && (!out || out === toolName || LIFECYCLE_ONLY_TRACE_TOOLS.has(out));
  }
  return false;
}

export function detectTruncatedDshPreamble(text, traces = []) {
  const clean = String(text || '').trim();
  if (!clean || clean.length >= 48) return false;
  if (clean.includes('本次执行在工具调用阶段被提前中断')) return false;
  if (/[\r\n]/.test(clean)) return false;
  if (/```|`[^`]+`/.test(clean)) return false;
  if (/^\s*(?:[-*•#]|\d+[.)、])\s*/.test(clean)) return false;
  if (/\d/.test(clean)) return false;
  if (/[？?]\s*$/.test(clean)) return false;
  if (TRUNCATED_PREAMBLE_CONCLUSION_GUARD_RE.test(clean)) return false;

  const sentences = clean
    .split(/(?:[。！？!?]+|\.(?=\s|$))/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length !== 1) return false;

  const traceList = Array.isArray(traces) ? traces : [];
  const hasRealToolTrace = traceList.some((tr) => !isNonToolExecutionTraceEntry(tr));
  if (hasRealToolTrace) return false;

  return TRUNCATED_PREAMBLE_ZH_RE.test(clean) || TRUNCATED_PREAMBLE_EN_RE.test(clean);
}

export function shouldInjectGenUiPrompt(query, { panelCards = [] } = {}) {
  if (Array.isArray(panelCards) && panelCards.length > 0) return true;
  const clean = String(query || '').trim();
  if (!clean || isCasualGreetingOrChitchat(clean)) return false;
  if (CAPABILITY_INQUIRY_RE.test(clean) && !GEN_UI_TRIGGER_RE.test(clean)) return false;
  return GEN_UI_TRIGGER_RE.test(clean);
}

/**
 * Hermes-inspired hybrid fast-path gate (modeled on WSL Hermes `aoi-prd-fast` & `task_model_routing`):
 * When both DSH 12 and 12's Model Gateway are ready, route pure Q&A / capability inquiry / light writing /
 * read-only panel questions directly through streaming Model Gateway (~1s TTFT, true SSE deltas),
 * while reserving DSH 12 async executor for host execution, code/repo work, attachments, vision, and team tasks.
 */
export function shouldUseFastGatewayStreaming({
  liveReady = false,
  gatewayAvailable = false,
  useTeam = false,
  content = '',
  hasTextAttachments = false,
  hasImages = false,
  tierPlan = null,
  semanticDecision = null,
} = {}) {
  if (!gatewayAvailable) return false;
  if (!liveReady) return true;
  if (useTeam || hasTextAttachments || hasImages) return false;

  const clean = String(content || '').trim();
  if (!clean) return false;
  if (EXPLICIT_DSH_OR_DEEP_RE.test(clean)) return false;

  // Unified semantic dispatcher gate when liveReady === true:
  // If semanticDecision says dsh_agent, always route to DSH 12 (return false).
  // Only allow fast gateway streaming when executionTarget === 'direct_chat' AND regular safety checks pass.
  if (semanticDecision && typeof semanticDecision === 'object') {
    const target = String(semanticDecision.executionTarget || '').trim().toLowerCase();
    if (target === 'dsh_agent') return false;
    if (target && target !== 'direct_chat') return false;
  }

  // Real host/repo/infra execution commands go to DSH 12 (checked BEFORE CAPABILITY_INQUIRY_RE
  // so polite execution requests like "你能帮我重启一下 nginx 服务吗？" never hit text-only gateway)
  if (HOST_EXECUTION_OR_OPS_RE.test(clean)) return false;

  // Capability questions ("你可以帮我设置定时任务么") take the fast streaming path
  if (CAPABILITY_INQUIRY_RE.test(clean)) return true;

  // Very long deep-reasoning prompts stay on DSH 12
  const tier = tierPlan?.tier || selectAcpTier(clean).tier;
  if (tier === 'deep' && clean.length >= 160) return false;

  return true;
}

// Shared local ACP warm session pool (isolated by roomId:roleId:topicOrSlot:slot-seq)
export const acpPool = new AcpPoolManager({
  sessionPoolMax: 8,
  warmPoolMax: 4,
  idleTtlMs: 900_000,
});

const prewarmedLocalAcpDbs = new WeakSet();

export function maybePrewarmLocalAcp(db, dsh, { force = false } = {}) {
  if (!db?.db || getEffectiveExecutionMode(db, dsh) !== 'local_acp') return false;
  if (typeof acpPool?.prewarm !== 'function') return false;
  if (!force && prewarmedLocalAcpDbs.has(db)) return false;
  prewarmedLocalAcpDbs.add(db);
  void Promise.resolve()
    .then(() =>
      acpPool.prewarm({
        command: localAcpRuntimeOpts.command,
        args: [...localAcpRuntimeOpts.args],
        count: 1,
        precreateSession: true,
      })
    )
    .catch(() => {});
  return true;
}

const DEFAULT_LOCAL_ACP_OPTS = Object.freeze({
  command: 'agy',
  args: Object.freeze(['acp']),
  timeoutMs: 90_000,
  onUnavailable: 'fallback', // 'fallback' | 'error'
});

let localAcpRuntimeOpts = {
  command: DEFAULT_LOCAL_ACP_OPTS.command,
  args: [...DEFAULT_LOCAL_ACP_OPTS.args],
  timeoutMs: DEFAULT_LOCAL_ACP_OPTS.timeoutMs,
  onUnavailable: DEFAULT_LOCAL_ACP_OPTS.onUnavailable,
};

export function configureLocalAcp(patch = null) {
  if (!patch) {
    localAcpRuntimeOpts = {
      command: DEFAULT_LOCAL_ACP_OPTS.command,
      args: [...DEFAULT_LOCAL_ACP_OPTS.args],
      timeoutMs: DEFAULT_LOCAL_ACP_OPTS.timeoutMs,
      onUnavailable: DEFAULT_LOCAL_ACP_OPTS.onUnavailable,
    };
    return { ...localAcpRuntimeOpts, args: [...localAcpRuntimeOpts.args] };
  }
  if (typeof patch.command === 'string' && patch.command.trim()) {
    localAcpRuntimeOpts.command = patch.command.trim();
  }
  if (Array.isArray(patch.args)) {
    localAcpRuntimeOpts.args = patch.args.map((a) => String(a));
  }
  if (Number.isFinite(Number(patch.timeoutMs)) && Number(patch.timeoutMs) >= 1000) {
    localAcpRuntimeOpts.timeoutMs = Number(patch.timeoutMs);
  }
  if (patch.onUnavailable === 'error' || patch.onUnavailable === 'fallback') {
    localAcpRuntimeOpts.onUnavailable = patch.onUnavailable;
  }
  return { ...localAcpRuntimeOpts, args: [...localAcpRuntimeOpts.args] };
}

// Active demo timers tracked by messageId for clean cancellation & shutdown
const activeDemoTimers = new Map();

// Active Model Gateway AbortControllers tracked by messageId for true cancellation & shutdown
const activeGatewayControllers = new Map();

// Wall-clock start timestamps for live in-process executions (prevents false reaping on synthetic test clocks)
const activeInProcessStartTimes = new Map();

// Lightweight per-process gateway concurrency semaphore to avoid upstream 429 bursts on multi-speaker turns
const MAX_CONCURRENT_GATEWAY_CALLS = 3;
let activeGatewayCallCount = 0;
const gatewayCallWaitQueue = [];

function acquireGatewayCallSlot(signal = null) {
  if (signal?.aborted) {
    const err = new Error('gateway_aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  if (activeGatewayCallCount < MAX_CONCURRENT_GATEWAY_CALLS) {
    activeGatewayCallCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const entry = {
      resolve: () => {
        cleanup();
        resolve();
      },
      reject: (err) => {
        cleanup();
        reject(err);
      },
    };
    const onAbort = () => {
      const idx = gatewayCallWaitQueue.indexOf(entry);
      if (idx >= 0) gatewayCallWaitQueue.splice(idx, 1);
      const err = new Error('gateway_aborted');
      err.name = 'AbortError';
      entry.reject(err);
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    gatewayCallWaitQueue.push(entry);
  });
}

function releaseGatewayCallSlot() {
  if (gatewayCallWaitQueue.length > 0) {
    const next = gatewayCallWaitQueue.shift();
    next.resolve();
  } else {
    activeGatewayCallCount = Math.max(0, activeGatewayCallCount - 1);
  }
}

export function abortActiveGatewayMessage(messageId) {
  activeInProcessStartTimes.delete(messageId);
  const controller = activeGatewayControllers.get(messageId);
  if (controller) {
    activeGatewayControllers.delete(messageId);
    try {
      controller.abort(new Error('cancelled_by_user'));
    } catch {
      // Ignore abort errors
    }
    return true;
  }
  return false;
}

export function reapStaleInProcessMessages(
  db,
  roomId,
  { nowMs = Date.now(), graceMs = 15_000, hardTimeoutMs = 180_000, dshHardTimeoutMs = 25 * 60 * 1000 } = {}
) {
  if (!db?.db || !roomId) return [];
  const reapedIds = [];
  try {
    const rows = db.db
      .prepare(
        `SELECT id, room_id, content, status, meta_json, dsh_task_id, created_at, updated_at
         FROM agent_chat_messages
         WHERE room_id = ? AND sender_type = 'agent' AND status IN ('running', 'queued', 'cancelling')`
      )
      .all(roomId);
    if (!rows || rows.length === 0) return [];
    const ts = nowIso(nowMs);
    const updateStmt = db.db.prepare(
      `UPDATE agent_chat_messages
       SET status = 'cancelled', content = ?, meta_json = ?, updated_at = ?
       WHERE id = ? AND status IN ('running', 'queued', 'cancelling')`
    );
    for (const row of rows) {
      const meta = parseJsonSafe(row.meta_json, {}) || {};
      const execMode = String(meta.executionMode || meta.mode || '');
      const hasExternalDshTask = Boolean(String(row.dsh_task_id || '').trim());
      const refTs = Date.parse(row.updated_at || row.created_at || '');
      const dbAgeMs = Number.isFinite(refTs) ? Math.max(0, nowMs - refTs) : Infinity;

      const isGatewayMode = execMode === 'model_gateway';
      const isDemoModeRow =
        execMode === 'demo' ||
        (!hasExternalDshTask && execMode !== 'local_acp' && !isGatewayMode && !meta.acpRunId);
      const isInProcessRow = isGatewayMode || isDemoModeRow || execMode === 'local_acp' || !hasExternalDshTask;

      const hasActiveGateway = activeGatewayControllers.has(row.id);
      const hasActiveDemo = activeDemoTimers.has(row.id);
      const trackedStartMs = activeInProcessStartTimes.get(row.id);
      const effectiveAgeMs =
        (hasActiveGateway || hasActiveDemo) && Number.isFinite(trackedStartMs)
          ? Math.max(0, nowMs - trackedStartMs)
          : dbAgeMs;

      const orphanedGateway = isGatewayMode && !hasActiveGateway && dbAgeMs > graceMs;
      const orphanedDemo = isDemoModeRow && !hasActiveDemo && dbAgeMs > graceMs;
      const hardTimedOut = isInProcessRow && effectiveAgeMs > hardTimeoutMs;
      const hardTimedOutDsh = hasExternalDshTask && dbAgeMs > dshHardTimeoutMs;

      if (!orphanedGateway && !orphanedDemo && !hardTimedOut && !hardTimedOutDsh) continue;

      if (hardTimedOut) {
        abortActiveGatewayMessage(row.id);
        cancelDemoTimer(row.id);
      }

      const prevContent = String(row.content || '');
      const nextContent =
        !prevContent.trim() || isPlaceholderAgentContent(prevContent)
          ? '该条回复因长时间无响应或进程中断已自动回收。点击下方 ↻ 重试即可重新生成。'
          : `${prevContent}\n\n> ⚠️ 生成长时间无响应或进程中断，已自动中止。点击下方 ↻ 重试即可重新生成。`;
      const nextMeta = {
        ...meta,
        reapedStale: true,
        reapedReason: hardTimedOutDsh
          ? 'dsh_hard_timeout'
          : hardTimedOut
            ? 'hard_timeout'
            : orphanedGateway
              ? 'orphan_gateway'
              : 'orphan_demo',
        reapedAt: ts,
      };
      const info = updateStmt.run(nextContent, JSON.stringify(nextMeta), ts, row.id);
      if (info.changes > 0) {
        reapedIds.push(row.id);
        emitAgentChatEvent('message_updated', {
          roomId,
          messageId: row.id,
          status: 'cancelled',
          at: ts,
        });
        syncSubagentTerminalState(db, {
          roomId,
          messageId: row.id,
          status: 'cancelled',
          content: nextContent,
          ts,
        });
      }
    }
    if (reapedIds.length > 0) {
      emitAgentChatEvent('rooms_changed', { roomId, action: 'messages_reaped', at: ts });
    }
  } catch {
    // Non-fatal runtime stale reaper guard
  }
  return reapedIds;
}

// Coalesced server-side DSH active-task sync pump (runs only while SSE clients & active DSH tasks exist)
let liveDshSyncTimer = null;
let liveDshSyncRunning = false;
let liveDshSyncContext = null;
let liveDshSyncPumpStartedAt = 0;
let liveDshLastDeltaAt = 0;

// Incremental DSH task event cache & per-room live-sync dedupe/coalescing guards
const LIVE_TASK_EVENT_CACHE_MAX = 200;
export const ROOM_LIVE_SYNC_COALESCE_MS = 180;
const ROOM_LIVE_SYNC_TRACK_MAX = 500;
const liveTaskEventCache = new Map();
const inFlightRoomLiveSync = new Map();
const lastRoomLiveSyncAt = new Map();

export function computeLiveDshSyncDelayMs({
  now = Date.now(),
  startedAt = liveDshSyncPumpStartedAt,
  lastDeltaAt = liveDshLastDeltaAt,
} = {}) {
  const refAt = Math.max(Number(startedAt) || 0, Number(lastDeltaAt) || 0);
  const elapsed = refAt > 0 ? Math.max(0, now - refAt) : 0;
  if (elapsed < 6000) return 250;
  if (elapsed < 25000) return 450;
  return 800;
}

function getDshEventSeq(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const raw = ev.seq ?? ev.index ?? ev.id;
  if (raw === undefined || raw === null || raw === '') return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

function setLiveTaskEventCache(tid, entry) {
  if (!tid) return;
  if (liveTaskEventCache.has(tid)) {
    liveTaskEventCache.delete(tid);
  }
  liveTaskEventCache.set(tid, entry);
  while (liveTaskEventCache.size > LIVE_TASK_EVENT_CACHE_MAX) {
    const oldestKey = liveTaskEventCache.keys().next().value;
    if (oldestKey === undefined) break;
    liveTaskEventCache.delete(oldestKey);
  }
}

function setLastRoomLiveSync(roomId, entry) {
  if (!roomId) return;
  if (lastRoomLiveSyncAt.has(roomId)) {
    lastRoomLiveSyncAt.delete(roomId);
  }
  lastRoomLiveSyncAt.set(roomId, entry);
  while (lastRoomLiveSyncAt.size > ROOM_LIVE_SYNC_TRACK_MAX) {
    const oldestKey = lastRoomLiveSyncAt.keys().next().value;
    if (oldestKey === undefined) break;
    lastRoomLiveSyncAt.delete(oldestKey);
  }
}

function mergeDshTaskEvents(cached, deltaEvents, queriedAfter = 0) {
  const prevRaw = Array.isArray(cached?.rawEvents) ? cached.rawEvents : [];
  let nextLastSeq = Number.isSafeInteger(cached?.lastSeq) && cached.lastSeq >= 0 ? cached.lastSeq : 0;
  if (!Array.isArray(deltaEvents) || deltaEvents.length === 0) {
    return { lastSeq: nextLastSeq, rawEvents: prevRaw, hasDelta: false };
  }

  const deltaHasNumericSeq = deltaEvents.some((ev) => getDshEventSeq(ev) !== null);
  if (queriedAfter === 0 && !deltaHasNumericSeq) {
    return { lastSeq: 0, rawEvents: [...deltaEvents], hasDelta: true };
  }

  const merged = [...prevRaw];
  const seqToIdx = new Map();
  const nonSeqKeys = new Set();
  for (let i = 0; i < merged.length; i++) {
    const ev = merged[i];
    const seq = getDshEventSeq(ev);
    if (seq !== null) {
      seqToIdx.set(seq, i);
      if (seq > nextLastSeq) nextLastSeq = seq;
    } else if (ev && typeof ev === 'object') {
      nonSeqKeys.add(ev.id ? `id:${ev.id}` : `${ev.at ?? ''}|${ev.status ?? ''}|${ev.detail ?? ''}`);
    }
  }

  for (const ev of deltaEvents) {
    if (!ev || typeof ev !== 'object') continue;
    const seq = getDshEventSeq(ev);
    if (seq !== null) {
      if (seqToIdx.has(seq)) {
        merged[seqToIdx.get(seq)] = ev;
      } else {
        seqToIdx.set(seq, merged.length);
        merged.push(ev);
      }
      if (seq > nextLastSeq) nextLastSeq = seq;
    } else {
      const key = ev.id ? `id:${ev.id}` : `${ev.at ?? ''}|${ev.status ?? ''}|${ev.detail ?? ''}`;
      if (!nonSeqKeys.has(key)) {
        nonSeqKeys.add(key);
        merged.push(ev);
      }
    }
  }

  return { lastSeq: nextLastSeq, rawEvents: merged, hasDelta: true };
}

function stopLiveDshSyncPump() {
  if (liveDshSyncTimer) {
    clearTimeout(liveDshSyncTimer);
    liveDshSyncTimer = null;
  }
  liveDshSyncPumpStartedAt = 0;
  liveDshLastDeltaAt = 0;
}

function hasActiveLiveDshTasks(db) {
  if (!db?.db) return false;
  try {
    const row = db.db
      .prepare(`
        SELECT 1 AS hit
        FROM agent_chat_messages
        WHERE sender_type = 'agent'
          AND dsh_task_id != ''
          AND status NOT IN ('completed', 'failed', 'error', 'denied', 'cancelled', 'expired')
        LIMIT 1
      `)
      .get();
    return Boolean(row?.hit);
  } catch {
    return false;
  }
}

async function runLiveDshSyncTick() {
  if (liveDshSyncRunning) return;
  const ctx = liveDshSyncContext;
  if (!ctx?.db?.db || !ctx?.dsh?.isLiveReady?.() || getAgentChatSseClientCount() === 0) {
    stopLiveDshSyncPump();
    return;
  }
  let activeRooms = [];
  try {
    activeRooms = ctx.db.db
      .prepare(`
        SELECT DISTINCT room_id
        FROM agent_chat_messages
        WHERE sender_type = 'agent'
          AND dsh_task_id != ''
          AND status NOT IN ('completed', 'failed', 'error', 'denied', 'cancelled', 'expired')
      `)
      .all()
      .map((r) => r.room_id)
      .filter(Boolean);
  } catch {
    stopLiveDshSyncPump();
    return;
  }
  if (activeRooms.length === 0) {
    stopLiveDshSyncPump();
    return;
  }

  liveDshSyncRunning = true;
  try {
    await Promise.allSettled(
      activeRooms.map(async (rid) => {
        if (getAgentChatSseClientCount() === 0) return;
        try {
          const msgs = getRoomMessages(ctx.db, rid);
          await syncLiveRoomTasks(ctx.db, ctx.dsh, rid, msgs);
        } catch {
          // Ignore single-room sync error; retry next tick
        }
      })
    );
  } finally {
    liveDshSyncRunning = false;
    const curCtx = liveDshSyncContext;
    if (
      !liveDshSyncTimer &&
      curCtx?.db?.db &&
      curCtx?.dsh?.isLiveReady?.() &&
      getAgentChatSseClientCount() > 0 &&
      hasActiveLiveDshTasks(curCtx.db)
    ) {
      const nextDelayMs = computeLiveDshSyncDelayMs();
      liveDshSyncTimer = setTimeout(() => {
        liveDshSyncTimer = null;
        void runLiveDshSyncTick();
      }, nextDelayMs);
      liveDshSyncTimer.unref?.();
    } else if (
      !curCtx?.db?.db ||
      !curCtx?.dsh?.isLiveReady?.() ||
      getAgentChatSseClientCount() === 0 ||
      !hasActiveLiveDshTasks(curCtx.db)
    ) {
      stopLiveDshSyncPump();
    }
  }
}

function scheduleLiveDshSyncPump(db, dsh, { immediate = false } = {}) {
  if (db && dsh) {
    liveDshSyncContext = { db, dsh };
  }
  const ctx = liveDshSyncContext;
  if (!ctx?.db?.db || !ctx?.dsh?.isLiveReady?.() || getAgentChatSseClientCount() === 0) {
    stopLiveDshSyncPump();
    return;
  }
  if (!hasActiveLiveDshTasks(ctx.db)) {
    stopLiveDshSyncPump();
    return;
  }
  const now = Date.now();
  if (!liveDshSyncPumpStartedAt) {
    liveDshSyncPumpStartedAt = now;
  }
  if (immediate) {
    liveDshLastDeltaAt = now;
    if (liveDshSyncTimer) {
      clearTimeout(liveDshSyncTimer);
      liveDshSyncTimer = null;
    }
  } else if (liveDshSyncTimer) {
    return;
  }
  liveDshSyncTimer = setTimeout(() => {
    liveDshSyncTimer = null;
    void runLiveDshSyncTick();
  }, 120);
  liveDshSyncTimer.unref?.();
}

onAgentChatSseClientCountChange((count) => {
  if (count <= 0) {
    stopLiveDshSyncPump();
  } else if (liveDshSyncContext) {
    scheduleLiveDshSyncPump(liveDshSyncContext.db, liveDshSyncContext.dsh);
  }
});

function createDeltaEmitter({ roomId, messageId, minIntervalMs = 45 }) {
  let lastSentAt = 0;
  let pending = null;
  let timer = null;
  let stopped = false;

  const flush = () => {
    if (stopped || !pending) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const payload = pending;
    pending = null;
    lastSentAt = Date.now();
    if (getAgentChatSseClientCount() === 0) return;
    emitAgentChatEvent('message_delta', {
      roomId,
      messageId,
      status: 'running',
      ...payload,
    });
  };

  return {
    push(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      pending = { ...(pending || {}), ...patch };
      const elapsed = Date.now() - lastSentAt;
      if (elapsed >= minIntervalMs) {
        flush();
      } else if (!timer) {
        timer = setTimeout(flush, Math.max(16, minIntervalMs - elapsed));
        timer.unref?.();
      }
    },
    reset() {
      pending = null;
      lastSentAt = 0;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    stop() {
      stopped = true;
      pending = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

export const MODEL_ESCALATE_OPEN_TAG = '[[MODEL_ESCALATE]]';
export const MODEL_ESCALATE_CLOSE_TAG = '[[/MODEL_ESCALATE]]';

const MODEL_SELF_ESCALATION_PROTOCOL_PROMPT = [
  '[模型能力自知与动态升级交接协议]',
  '1. 对于常规问答、明确编码、信息整理或你能够稳定高质量完成的问题，请直接自信作答，不要触发升级。',
  '2. 仅当你思考后确认当前任务涉及深度系统架构权衡、跨模块复杂排障、严格推导或超出当前模型可靠能力边界的高难推理时，不要勉强给出肤浅答案——请只在回复最开头输出以下精确标记并立即停止输出任何其他文字：',
  '[[MODEL_ESCALATE]]{"targetTier":"L4","reason":"<15-40字简洁中文原因>","summary":"<可选：已梳理的关键线索或约束，≤150字>"}[[/MODEL_ESCALATE]]',
  '（若需要最高阶攻坚档位可将 targetTier 设为 "L5"；正常作答时严禁输出或提及 [[MODEL_ESCALATE]] 标记。）',
].join('\n');

const ESCALATE_BLOCK_RE = /\[\[\s*MODEL_ESCALATE\s*\]\]([\s\S]*?)\[\[\s*\/\s*MODEL_ESCALATE\s*\]\]/i;
const ESCALATE_OPEN_FALLBACK_RE = /^\s*\[\[\s*MODEL_ESCALATE\s*\]\]([\s\S]*)$/i;
const ESCALATE_STRAY_TAG_RE = /\[\[\s*\/?\s*MODEL_ESCALATE\s*\]\]/gi;

function parseEscalationPayloadFields(rawPayload = '') {
  const trimmed = String(rawPayload || '').trim();
  if (!trimmed) {
    return { targetTier: 'L4', reason: '', summary: '' };
  }
  const tryParseJson = (str) => {
    try {
      const obj = JSON.parse(str);
      return obj && typeof obj === 'object' ? obj : null;
    } catch {
      return null;
    }
  };
  let parsed = tryParseJson(trimmed);
  if (!parsed) {
    const startBrace = trimmed.indexOf('{');
    const endBrace = trimmed.lastIndexOf('}');
    if (startBrace >= 0 && endBrace > startBrace) {
      const candidate = trimmed.slice(startBrace, endBrace + 1);
      parsed =
        tryParseJson(candidate) ||
        tryParseJson(candidate.replace(/,\s*}/g, '}').replace(/'([^']*)'/g, '"$1"'));
    }
  }
  if (parsed) {
    const rawTier = String(parsed.targetTier ?? parsed.target_tier ?? parsed.tier ?? 'L4').trim();
    const targetTier = /L5|max|顶级|最强/i.test(rawTier) ? 'L5' : 'L4';
    const reason = String(parsed.reason ?? parsed.rationale ?? '').trim().slice(0, 120);
    const summary = String(parsed.summary ?? parsed.context ?? parsed.notes ?? '').trim().slice(0, 240);
    return { targetTier, reason, summary };
  }
  // Graceful regex extraction fallback if JSON is malformed
  const tierMatch = trimmed.match(/targetTier["'\s:=]+(L[45]|max)/i);
  const reasonMatch = trimmed.match(/reason["'\s:=]+["']([^"'\n]{2,120})/i);
  const summaryMatch = trimmed.match(/summary["'\s:=]+["']([^"'\n]{2,240})/i);
  const targetTier = tierMatch && /L5|max/i.test(tierMatch[1]) ? 'L5' : 'L4';
  const fallbackReason = reasonMatch
    ? reasonMatch[1].trim()
    : trimmed.replace(/[{}"']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return {
    targetTier,
    reason: fallbackReason,
    summary: summaryMatch ? summaryMatch[1].trim().slice(0, 240) : '',
  };
}

export function stripModelEscalationTags(rawText = '') {
  const text = String(rawText ?? '');
  if (!text) return '';
  return text
    .replace(new RegExp(ESCALATE_BLOCK_RE.source, 'gi'), '')
    .replace(ESCALATE_STRAY_TAG_RE, '')
    .trim();
}

export function parseModelEscalationDirective(rawText = '') {
  const raw = String(rawText ?? '');
  const trimmedStart = raw.trimStart();
  if (!trimmedStart.toUpperCase().startsWith('[[MODEL_ESCALATE')) {
    return {
      detected: false,
      targetTier: '',
      reason: '',
      summary: '',
      strippedContent: raw,
    };
  }
  const closedMatch = raw.match(ESCALATE_BLOCK_RE);
  if (closedMatch) {
    const fields = parseEscalationPayloadFields(closedMatch[1] || '');
    return {
      detected: true,
      targetTier: fields.targetTier,
      reason: fields.reason,
      summary: fields.summary,
      strippedContent: stripModelEscalationTags(raw),
    };
  }
  const openMatch = raw.match(ESCALATE_OPEN_FALLBACK_RE);
  if (openMatch) {
    const fields = parseEscalationPayloadFields(openMatch[1] || '');
    return {
      detected: true,
      targetTier: fields.targetTier,
      reason: fields.reason,
      summary: fields.summary,
      strippedContent: '',
    };
  }
  return {
    detected: false,
    targetTier: '',
    reason: '',
    summary: '',
    strippedContent: raw,
  };
}

/**
 * Zero-leak streaming prefix filter for [[MODEL_ESCALATE]]...[[/MODEL_ESCALATE]].
 * Normal responses flush immediately on the very first non-'[' character (zero latency).
 * Escalation directives are buffered and completely suppressed across arbitrary chunk boundaries.
 */
export function createEscalationPrefixFilter({
  onContent = null,
  onReasoning = null,
  onSentinelDetected = null,
  sentinels = null,
} = {}) {
  const sentinelList = (
    Array.isArray(sentinels) && sentinels.length > 0 ? sentinels : [MODEL_ESCALATE_OPEN_TAG]
  )
    .map((s) => String(s || '').trim().toUpperCase())
    .filter(Boolean)
    .map((full) => ({
      full,
      triggerPrefix: full === '[[MODEL_ESCALATE]]' ? '[[MODEL_ESCALATE' : full,
    }));
  let mode = 'buffering'; // 'buffering' | 'passthrough' | 'suppressing'
  let rawBuffer = '';
  let emittedLength = 0;

  const emitPassthrough = (deltaText) => {
    emittedLength = rawBuffer.length;
    if (typeof onContent === 'function') {
      onContent(rawBuffer, deltaText);
    }
  };

  const pushChunk = (delta = '', { reasoning = '' } = {}) => {
    if (typeof reasoning === 'string' && reasoning && typeof onReasoning === 'function') {
      onReasoning(reasoning);
    }
    const piece = typeof delta === 'string' ? delta : '';
    if (!piece) return mode;

    rawBuffer += piece;

    if (mode === 'suppressing') {
      return mode;
    }
    if (mode === 'passthrough') {
      emitPassthrough(piece);
      return mode;
    }

    // mode === 'buffering'
    const trimmed = rawBuffer.trimStart();
    if (!trimmed) {
      if (rawBuffer.length > 32) {
        mode = 'passthrough';
        emitPassthrough(rawBuffer);
      }
      return mode;
    }

    if (trimmed[0] !== '[') {
      mode = 'passthrough';
      emitPassthrough(rawBuffer);
      return mode;
    }

    const upper = trimmed.toUpperCase();
    let anyPrefixMatch = false;
    for (const s of sentinelList) {
      const cmpLen = Math.min(upper.length, s.full.length);
      if (upper.slice(0, cmpLen) === s.full.slice(0, cmpLen)) {
        anyPrefixMatch = true;
        if (upper.length >= s.triggerPrefix.length && upper.startsWith(s.triggerPrefix)) {
          mode = 'suppressing';
          if (typeof onSentinelDetected === 'function') {
            onSentinelDetected(s.full);
          }
          return mode;
        }
      }
    }

    if (!anyPrefixMatch) {
      mode = 'passthrough';
      emitPassthrough(rawBuffer);
      return mode;
    }

    return mode;
  };

  const pushCumulative = (cumulativeContent = '', { reasoning = '' } = {}) => {
    const next = typeof cumulativeContent === 'string' ? cumulativeContent : '';
    const delta = next.length >= rawBuffer.length && next.startsWith(rawBuffer)
      ? next.slice(rawBuffer.length)
      : next;
    return pushChunk(delta, { reasoning });
  };

  const flush = () => {
    if (mode === 'buffering' && rawBuffer.length > 0) {
      mode = 'passthrough';
      emitPassthrough(rawBuffer.slice(emittedLength));
    }
    return {
      mode,
      content: rawBuffer,
      suppressed: mode === 'suppressing',
    };
  };

  const getState = () => ({
    mode,
    bufferLength: rawBuffer.length,
    suppressed: mode === 'suppressing',
    hasEmitted: emittedLength > 0,
  });

  return { pushChunk, pushCumulative, flush, getState };
}

export function cancelDemoTimer(messageId) {
  activeInProcessStartTimes.delete(messageId);
  const timer = activeDemoTimers.get(messageId);
  if (timer) {
    clearTimeout(timer);
    activeDemoTimers.delete(messageId);
    return true;
  }
  return false;
}

// Background artifact retention cleanup scheduler (checks every 6h, runs at most once per 24h)
let artifactRetentionTimer = null;
let artifactRetentionRunning = false;
const ARTIFACT_RETENTION_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const ARTIFACT_RETENTION_MIN_GAP_MS = 24 * 60 * 60 * 1000;

export function stopArtifactRetentionTimer() {
  if (artifactRetentionTimer) {
    clearInterval(artifactRetentionTimer);
    artifactRetentionTimer = null;
  }
}

export function startArtifactRetentionTimer(db, ctx = null) {
  if (!db?.db) return false;
  if (ctx?.config?.demoMode || ctx?.config?.enableScheduler === false || process.env.NODE_TEST_CONTEXT) {
    return false;
  }
  if (artifactRetentionTimer) return true;

  const runIfDue = async () => {
    if (artifactRetentionRunning || !db?.db) return;
    artifactRetentionRunning = true;
    try {
      const rules = getArtifactRules(db, ctx);
      if (!rules.retentionEnabled) return;
      const lastRunMs = rules.retentionLastRunAt ? Date.parse(rules.retentionLastRunAt) : 0;
      if (Number.isFinite(lastRunMs) && lastRunMs > 0 && Date.now() - lastRunMs < ARTIFACT_RETENTION_MIN_GAP_MS) {
        return;
      }
      await runArtifactRetentionCleanup(db, { ctx, actor: 'retention_scheduler' });
    } catch {
      // Best-effort background cleanup; retry on next tick
    } finally {
      artifactRetentionRunning = false;
    }
  };

  artifactRetentionTimer = setInterval(() => {
    void runIfDue();
  }, ARTIFACT_RETENTION_CHECK_INTERVAL_MS);
  artifactRetentionTimer.unref?.();
  return true;
}

export function cleanupAgentChatTimers() {
  stopLiveDshSyncPump();
  stopArtifactRetentionTimer();
  liveDshSyncContext = null;
  closeAllAgentChatSseClients();
  for (const controller of activeGatewayControllers.values()) {
    try {
      controller.abort(new Error('server_shutdown'));
    } catch {
      // Ignore abort errors during shutdown
    }
  }
  activeGatewayControllers.clear();
  for (const timer of activeDemoTimers.values()) {
    clearTimeout(timer);
  }
  activeDemoTimers.clear();
  activeInProcessStartTimes.clear();
  liveTaskEventCache.clear();
  inFlightRoomLiveSync.clear();
  lastRoomLiveSyncAt.clear();
  return acpPool.shutdown();
}

function readAgentChatConfigValue(db, key) {
  if (!db?.db) return undefined;
  try {
    const row = db.db.prepare('SELECT value FROM agent_chat_config WHERE key = ?').get(key);
    return row ? String(row.value ?? '') : undefined;
  } catch {
    return undefined;
  }
}

function getEffectiveExecutionMode(db, dsh) {
  const rawDb = String(readAgentChatConfigValue(db, 'execution_mode') || '').trim();
  if (VALID_EXECUTION_MODES.has(rawDb)) return rawDb;
  const eff = dsh?.getEffectiveConfig?.()?.executionMode || 'dsh_acp';
  return VALID_EXECUTION_MODES.has(eff) ? eff : 'dsh_acp';
}

function getDisabledModelIds(db) {
  const raw = readAgentChatConfigValue(db, 'disabled_model_ids');
  const parsed = parseJsonSafe(raw, []);
  if (!Array.isArray(parsed)) return [];
  const seen = new Set();
  const out = [];
  for (const item of parsed) {
    const id = String(item ?? '').trim();
    if (id && ACP_MODEL_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function saveDisabledModelIds(db, ids = []) {
  const seen = new Set();
  const clean = [];
  for (const item of Array.isArray(ids) ? ids : []) {
    const id = String(item ?? '').trim();
    if (id && ACP_MODEL_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  upsertConfigKey(db, 'disabled_model_ids', JSON.stringify(clean));
  return clean;
}

function getAutoRoutingPreset(db) {
  const raw = readAgentChatConfigValue(db, 'auto_routing_preset');
  return normalizeRoutingPreset(raw);
}

function saveAutoRoutingPreset(db, preset) {
  const clean = normalizeRoutingPreset(preset);
  upsertConfigKey(db, 'auto_routing_preset', clean);
  return clean;
}

function addNormalizedRouterIds(targetSet, rawId) {
  const clean = String(rawId || '').trim();
  if (!clean) return;
  targetSet.add(clean);

  const effortStripped = clean.replace(/-(?:none|minimal|low|medium|high|xhigh)$/i, '').trim();
  if (effortStripped && effortStripped !== clean) {
    targetSet.add(effortStripped);
  }

  for (const cand of effortStripped && effortStripped !== clean ? [clean, effortStripped] : [clean]) {
    if (!cand.includes('/')) {
      if (/^(?:gemini-|claude-)/i.test(cand)) {
        targetSet.add(`antigravity/${cand}`);
      } else if (/^gpt-(?:5|6)/i.test(cand)) {
        targetSet.add(`codex/${cand}`);
      } else if (/^(?:deepseek-v4\.1-flash-free|mimo-|hy4-|nemotron-|flint-|seaglass-|tidepool-|tinsel-|iceman-)/i.test(cand)) {
        targetSet.add(`opencode/${cand}`);
      }
    }
  }
}

export function extractRouterCatalogSets(
  catalogModels = [],
  { gwInfo = null, cachedGwModels = null, liveReady = false, gatewayAvailable = false } = {}
) {
  const gwSet = new Set();
  const dshSet = new Set();

  if (gatewayAvailable) {
    if (gwInfo?.synced && Array.isArray(gwInfo.models)) {
      for (const gm of gwInfo.models) {
        if (!gm || gm.blocked) continue;
        if (gm.modelName) addNormalizedRouterIds(gwSet, gm.modelName);
        if (gm.providerModel) addNormalizedRouterIds(gwSet, gm.providerModel);
      }
    }
    if (Array.isArray(cachedGwModels?.ids)) {
      for (const id of cachedGwModels.ids) {
        if (id) addNormalizedRouterIds(gwSet, id);
      }
    }
    for (const m of Array.isArray(catalogModels) ? catalogModels : []) {
      if (!m || m.available === false || m.blocked) continue;
      if (m.gatewayManaged || m.gatewaySynced) {
        if (m.id) addNormalizedRouterIds(gwSet, m.id);
      }
    }
  }

  if (liveReady) {
    for (const m of Array.isArray(catalogModels) ? catalogModels : []) {
      if (!m || m.available === false || m.blocked) continue;
      if (m.isDshSchedulable !== false) {
        if (m.id) addNormalizedRouterIds(dshSet, m.id);
      }
    }
  }

  return {
    availableGatewayIds: gatewayAvailable
      ? gwSet.size > 0
        ? gwSet
        : gwInfo?.synced
          ? gwSet
          : null
      : new Set(),
    availableDshIds: liveReady ? dshSet : new Set(),
  };
}

function annotateModelsWithUserToggle(models = [], disabledSet = new Set()) {
  const list = Array.isArray(models) ? models : [];
  return list.map((m) => {
    if (!m || typeof m !== 'object') return m;
    const id = String(m.id || m.modelName || '').trim();
    const userDisabled = Boolean(id && disabledSet.has(id));
    const { efforts, defaultEffort } = inferModelEfforts(m);
    return {
      ...m,
      efforts,
      defaultEffort,
      enabled: !userDisabled,
      userDisabled,
    };
  });
}

async function pickEnabledFallbackModel(db, dsh, disabledSet, preferredCandidates = []) {
  for (const cand of preferredCandidates) {
    const clean = String(cand || '').trim();
    if (clean && !disabledSet.has(clean)) {
      return clean;
    }
  }
  try {
    const catalog = await dsh.fetchModels({ forceRefresh: false });
    const enabledAvail = (Array.isArray(catalog) ? catalog : []).find(
      (m) => m && m.id && m.available !== false && !disabledSet.has(m.id)
    );
    if (enabledAvail?.id) return enabledAvail.id;
    const anyEnabled = (Array.isArray(catalog) ? catalog : []).find(
      (m) => m && m.id && !disabledSet.has(m.id)
    );
    if (anyEnabled?.id) return anyEnabled.id;
  } catch {
    // Fallback below
  }
  return DEFAULT_ACP_MODEL;
}

const PLACEHOLDER_AGENT_CONTENT_RE =
  /^\s*$|正在思考中|正在重新思考|正在整理思路|正在处理请求|正在并发处理中|正在协同处理中|正在执行中|正在思考与执行|正在通过模型网关思考回复|正在处理中|并发子代理已启动|正在调度中|已中止旧思考|正在后台执行/u;

function isPlaceholderAgentContent(text) {
  return PLACEHOLDER_AGENT_CONTENT_RE.test(String(text || '').trim());
}

function extractDshErrorText(taskObj, traces = []) {
  const candidates = [
    taskObj?.error,
    taskObj?.error_message,
    taskObj?.failure_reason,
    taskObj?.reason,
    taskObj?.detail,
    taskObj?.result?.error,
    taskObj?.result?.error_message,
    taskObj?.result?.stderr,
    taskObj?.result?.reason,
    taskObj?.result?.result?.error,
    taskObj?.result?.result?.stderr,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim().slice(0, 600);
    }
    if (c && typeof c === 'object') {
      const msg = String(c.message || c.detail || c.error || '').trim();
      if (msg) return msg.slice(0, 600);
    }
  }
  if (Array.isArray(traces)) {
    for (let i = traces.length - 1; i >= 0; i--) {
      const tr = traces[i];
      if (!tr || tr.tool === 'dispatch') continue;
      const toolStr = String(tr.tool || '').toLowerCase();
      const outStr = String(tr.output || '').trim();
      if (
        outStr &&
        (/(?:fail|error|expired|timeout|denied|abort|exception)/i.test(toolStr) ||
          /(?:failed|error|异常|失败|超时|拒绝|不可用)/i.test(outStr))
      ) {
        return outStr.slice(0, 600);
      }
    }
  }
  return '';
}

function formatMultiQuoteBlock(snapshots = []) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return '';
  return snapshots
    .map((snap, idx) => {
      const who = String(
        snap?.senderName || (snap?.senderType === 'user' ? '用户' : snap?.roleId || 'Agent')
      ).trim();
      const body = String(snap?.snippet || '').trim();
      return `【用户引用的第 ${idx + 1} 条消息（${who}）】${body}`;
    })
    .join('\n');
}

function resolveRoleEffectiveModelSync(role, models = [], { disabledSet = new Set(), defaultAcpModel = DEFAULT_ACP_MODEL } = {}) {
  const decorated = decoratePlanModels(models);
  const enabledAvailable = decorated.filter((m) => m.available && !disabledSet.has(m.id));
  const enabledIdSet = new Set(enabledAvailable.map((m) => m.id));
  const isEnabledAvail = (id) => Boolean(id && !disabledSet.has(id) && enabledIdSet.has(id));
  const rawDefault = String(role?.defaultModel || '').trim();
  const cfgDefault = String(defaultAcpModel || DEFAULT_ACP_MODEL).trim();
  const roleEffortRaw = String(role?.thoughtLevel || '').trim().toLowerCase();
  const desiredEffort = VALID_THOUGHT_LEVELS.has(roleEffortRaw)
    ? roleEffortRaw
    : role?.id === 'chief'
      ? 'high'
      : 'medium';

  // 1) Role's own defaultModel (or suffixed variant like antigravity/gemini-4-neon-high) is directly available & enabled
  const matchedRoleDefault = matchModelWithEffortSuffix(rawDefault, desiredEffort, isEnabledAvail);
  if (matchedRoleDefault) {
    return matchedRoleDefault;
  }

  // 2) Global defaultAcpModel (or suffixed variant) is available & enabled (when role uses default or auto)
  if (!rawDefault || rawDefault === cfgDefault || role?.autoModel !== false) {
    const matchedCfgDefault = matchModelWithEffortSuffix(cfgDefault, desiredEffort, isEnabledAvail);
    if (matchedCfgDefault) {
      return matchedCfgDefault;
    }
  }

  // 3) Same-family available ACP/DSH model first (matches dsh.resolveAcpModel -> pickPreferredAcpModel)
  const preferredFamily = extractModelSubfamily(rawDefault) || extractModelSubfamily(cfgDefault);
  const pickedAcp = pickPreferredAcpModel(decorated, { preferredFamily, disabledSet });
  if (pickedAcp) {
    return pickedAcp;
  }

  // 4) Non-ACP same-family available & enabled model (e.g. Model Gateway only setups)
  if (preferredFamily) {
    const sameFamAny = enabledAvailable.find((m) => extractModelSubfamily(m.id) === preferredFamily);
    if (sameFamAny) return sameFamAny.id;
  }
  if (enabledAvailable.length > 0) {
    return enabledAvailable[0].id;
  }

  // 5) Ultimate fallback when catalog is empty
  if (rawDefault && !disabledSet.has(rawDefault)) return rawDefault;
  if (cfgDefault && !disabledSet.has(cfgDefault)) return cfgDefault;
  return DEFAULT_ACP_MODEL;
}

async function enrichRolesWithEffectiveModel(db, dsh, roles = [], preloadedModels = null) {
  if (!Array.isArray(roles) || roles.length === 0) return [];
  const disabledSet = new Set(getDisabledModelIds(db));
  const cfgDefault = String(dsh?.getEffectiveConfig?.()?.defaultAcpModel || DEFAULT_ACP_MODEL).trim();
  let models = Array.isArray(preloadedModels) ? preloadedModels : null;
  if (!models && dsh && typeof dsh.fetchModels === 'function') {
    try {
      models = await dsh.fetchModels({ forceRefresh: false });
    } catch {
      models = [];
    }
  }
  const safeModels = Array.isArray(models) ? models : [];
  return roles.map((role) => {
    const effectiveModel = resolveRoleEffectiveModelSync(role, safeModels, {
      disabledSet,
      defaultAcpModel: cfgDefault,
    });
    return {
      ...role,
      effectiveModel,
      resolvedModel: effectiveModel,
    };
  });
}

function getEnrichedPublicConfig(db, dsh) {
  const pub = dsh.getPublicConfig();
  return {
    ...pub,
    executionMode: getEffectiveExecutionMode(db, dsh),
    disabledModelIds: getDisabledModelIds(db),
    autoRoutingPreset: getAutoRoutingPreset(db),
  };
}

function nowIso(nowMs = Date.now()) {
  return new Date(nowMs).toISOString();
}

function makeHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function parseJsonSafe(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function clampInt(val, fallback, min, max) {
  const n = Number.parseInt(String(val ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseBool(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function normalizeKeywords(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,，、;\n]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const k = String(item ?? '').trim().slice(0, 32);
    if (!k) continue;
    const lower = k.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(k);
    }
    if (out.length >= 40) break;
  }
  return out;
}

export function estimateTokens(text) {
  const str = String(text ?? '');
  if (!str) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.ceil(cjk * 0.9 + other / 3.5));
}

function truncateToTokens(text, maxTokens) {
  const str = String(text ?? '');
  if (maxTokens <= 0 || !str) return '';
  if (estimateTokens(str) <= maxTokens) return str;
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${str.slice(0, mid)}…`;
    if (estimateTokens(candidate) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${str.slice(0, lo)}…` : '';
}

// =============================================================================
// Schema initialization (idempotent)
// =============================================================================

const initializedDbs = new WeakSet();

export function ensureAgentChatSchema(db) {
  if (!db?.db) return;
  if (initializedDbs.has(db.db)) return;

  db.db.exec(`
    CREATE TABLE IF NOT EXISTS agent_chat_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_chat_role_prefs (
      role_id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      desc TEXT NOT NULL DEFAULT '',
      definition TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '',
      keywords_json TEXT NOT NULL DEFAULT '[]',
      default_model TEXT NOT NULL DEFAULT '',
      auto_model INTEGER,
      allow_self_escalation INTEGER NOT NULL DEFAULT 0,
      thought_level TEXT NOT NULL DEFAULT 'auto',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_custom INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_chat_rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      default_role_id TEXT NOT NULL DEFAULT 'developer',
      member_role_ids_json TEXT NOT NULL DEFAULT '[]',
      auto_egm_review INTEGER NOT NULL DEFAULT 1,
      team_mode INTEGER NOT NULL DEFAULT 0,
      context_budget_tokens INTEGER NOT NULL DEFAULT 12000,
      continuous_window_sec INTEGER NOT NULL DEFAULT 180,
      idle_split_minutes INTEGER NOT NULL DEFAULT 30,
      last_active_role_id TEXT NOT NULL DEFAULT '',
      last_user_msg_at TEXT NOT NULL DEFAULT '',
      divider_msg_id TEXT NOT NULL DEFAULT '',
      dsh_conversation_id TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'channel',
      origin TEXT NOT NULL DEFAULT 'manual',
      parent_room_id TEXT NOT NULL DEFAULT '',
      spawned_by_msg_id TEXT NOT NULL DEFAULT '',
      archived INTEGER NOT NULL DEFAULT 0,
      settled INTEGER NOT NULL DEFAULT 0,
      session_group_id TEXT NOT NULL DEFAULT '',
      subagent_source TEXT NOT NULL DEFAULT '',
      subagent_role_key TEXT NOT NULL DEFAULT '',
      subagent_state TEXT NOT NULL DEFAULT '',
      subagent_summary TEXT NOT NULL DEFAULT '',
      reuse_count INTEGER NOT NULL DEFAULT 0,
      model_override TEXT NOT NULL DEFAULT '',
      permission_mode TEXT NOT NULL DEFAULT 'full_access',
      last_read_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      sender_type TEXT NOT NULL,
      sender_id TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL DEFAULT '',
      role_id TEXT NOT NULL DEFAULT '',
      subagent_seq INTEGER NOT NULL DEFAULT 1,
      content TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'completed',
      reply_to_msg_id TEXT NOT NULL DEFAULT '',
      reply_quote_json TEXT NOT NULL DEFAULT 'null',
      route_mode TEXT NOT NULL DEFAULT '',
      route_reason TEXT NOT NULL DEFAULT '',
      dsh_task_id TEXT NOT NULL DEFAULT '',
      dsh_team INTEGER NOT NULL DEFAULT 0,
      review_mode TEXT NOT NULL DEFAULT '',
      traces_json TEXT NOT NULL DEFAULT '[]',
      approval_json TEXT NOT NULL DEFAULT 'null',
      review_card_json TEXT NOT NULL DEFAULT 'null',
      usage_json TEXT NOT NULL DEFAULT 'null',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (room_id) REFERENCES agent_chat_rooms(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_agent_chat_msg_room ON agent_chat_messages(room_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_msg_task ON agent_chat_messages(dsh_task_id);

    CREATE TABLE IF NOT EXISTS agent_chat_artifacts (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL DEFAULT '',
      room_title TEXT NOT NULL DEFAULT '',
      room_disbanded INTEGER NOT NULL DEFAULT 0,
      message_id TEXT NOT NULL DEFAULT '',
      dsh_task_id TEXT NOT NULL DEFAULT '',
      role_id TEXT NOT NULL DEFAULT '',
      role_name TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'generated',
      category TEXT NOT NULL DEFAULT 'report',
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'markdown',
      filename TEXT NOT NULL DEFAULT '',
      ext TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT 'text/markdown; charset=utf-8',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      target_id TEXT NOT NULL DEFAULT 'target-local-default',
      protocol TEXT NOT NULL DEFAULT 'local',
      storage_path TEXT NOT NULL DEFAULT '',
      absolute_path TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL DEFAULT '',
      excerpt TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      exported_note_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_room ON agent_chat_artifacts(room_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_role ON agent_chat_artifacts(role_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_msg ON agent_chat_artifacts(message_id);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_cat ON agent_chat_artifacts(category, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_chat_role_contexts (
      room_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      compacted_after_msg_id TEXT NOT NULL DEFAULT '',
      summary_text TEXT NOT NULL DEFAULT '',
      compact_count INTEGER NOT NULL DEFAULT 0,
      saved_tokens_total INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (room_id, role_id),
      FOREIGN KEY (room_id) REFERENCES agent_chat_rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS agent_chat_todos (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      message_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'todo',
      assignee_role_id TEXT NOT NULL DEFAULT '',
      assignee_name TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (room_id) REFERENCES agent_chat_rooms(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_agent_chat_todos_room ON agent_chat_todos(room_id, sort_order ASC, created_at ASC);

    CREATE TABLE IF NOT EXISTS agent_chat_storage_targets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      protocol TEXT NOT NULL DEFAULT 'local',
      is_default INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      config_json TEXT NOT NULL DEFAULT '{}',
      last_test_status TEXT NOT NULL DEFAULT '',
      last_test_message TEXT NOT NULL DEFAULT '',
      last_tested_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_chat_skills (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      command TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'general',
      description TEXT NOT NULL DEFAULT '',
      instruction TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      role_ids_json TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL DEFAULT 'custom',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Migrate legacy agent_chat_artifacts table if it had ON DELETE CASCADE on room_id
  const artTableRow = db.db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_chat_artifacts'")
    .get();
  if (artTableRow?.sql && /ON\s+DELETE\s+CASCADE/i.test(artTableRow.sql)) {
    const oldCols = new Set(
      db.db
        .prepare('PRAGMA table_info(agent_chat_artifacts)')
        .all()
        .map((c) => String(c?.name || '').toLowerCase())
    );
    const pick = (col, fallbackSql) => (oldCols.has(col) ? col : fallbackSql);
    db.db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.db.exec(`
        BEGIN TRANSACTION;
        CREATE TABLE agent_chat_artifacts_v2 (
          id TEXT PRIMARY KEY,
          room_id TEXT NOT NULL DEFAULT '',
          room_title TEXT NOT NULL DEFAULT '',
          room_disbanded INTEGER NOT NULL DEFAULT 0,
          message_id TEXT NOT NULL DEFAULT '',
          dsh_task_id TEXT NOT NULL DEFAULT '',
          role_id TEXT NOT NULL DEFAULT '',
          role_name TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'generated',
          category TEXT NOT NULL DEFAULT 'report',
          title TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'markdown',
          filename TEXT NOT NULL DEFAULT '',
          ext TEXT NOT NULL DEFAULT '',
          mime_type TEXT NOT NULL DEFAULT 'text/markdown; charset=utf-8',
          size_bytes INTEGER NOT NULL DEFAULT 0,
          target_id TEXT NOT NULL DEFAULT 'target-local-default',
          protocol TEXT NOT NULL DEFAULT 'local',
          storage_path TEXT NOT NULL DEFAULT '',
          absolute_path TEXT NOT NULL DEFAULT '',
          sha256 TEXT NOT NULL DEFAULT '',
          excerpt TEXT NOT NULL DEFAULT '',
          label TEXT NOT NULL DEFAULT '',
          pinned INTEGER NOT NULL DEFAULT 0,
          content TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          exported_note_id TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO agent_chat_artifacts_v2 (
          id, room_id, room_title, room_disbanded, message_id, dsh_task_id, role_id, role_name,
          source, category, title, kind, filename, ext, mime_type, size_bytes, target_id, protocol,
          storage_path, absolute_path, sha256, excerpt, label, pinned, content, summary, exported_note_id,
          created_at, updated_at
        )
        SELECT
          id,
          ${pick('room_id', "''")},
          ${pick('room_title', "''")},
          ${pick('room_disbanded', '0')},
          ${pick('message_id', "''")},
          ${pick('dsh_task_id', "''")},
          ${pick('role_id', "''")},
          ${pick('role_name', "''")},
          ${pick('source', "'generated'")},
          ${pick('category', "'report'")},
          title,
          ${pick('kind', "'markdown'")},
          ${pick('filename', "''")},
          ${pick('ext', "''")},
          ${pick('mime_type', "'text/markdown; charset=utf-8'")},
          ${pick('size_bytes', '0')},
          ${pick('target_id', "'target-local-default'")},
          ${pick('protocol', "'local'")},
          ${pick('storage_path', "''")},
          ${pick('absolute_path', "''")},
          ${pick('sha256', "''")},
          ${pick('excerpt', "''")},
          ${pick('label', "''")},
          ${pick('pinned', '0')},
          ${pick('content', "''")},
          ${pick('summary', "''")},
          ${pick('exported_note_id', "''")},
          created_at,
          updated_at
        FROM agent_chat_artifacts;
        DROP TABLE agent_chat_artifacts;
        ALTER TABLE agent_chat_artifacts_v2 RENAME TO agent_chat_artifacts;
        CREATE INDEX IF NOT EXISTS idx_agent_chat_art_room ON agent_chat_artifacts(room_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_role ON agent_chat_artifacts(role_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_msg ON agent_chat_artifacts(message_id);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_cat ON agent_chat_artifacts(category, created_at DESC);
        COMMIT;
      `);
    } catch (err) {
      try {
        db.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      db.db.exec('PRAGMA foreign_keys = ON;');
    }
  } else {
    // Ensure any newer columns exist on non-cascade agent_chat_artifacts
    const existingArtCols = new Set(
      db.db
        .prepare('PRAGMA table_info(agent_chat_artifacts)')
        .all()
        .map((c) => String(c?.name || '').toLowerCase())
    );
    const artColMigrations = [
      ['room_title', "ALTER TABLE agent_chat_artifacts ADD COLUMN room_title TEXT NOT NULL DEFAULT ''"],
      ['room_disbanded', 'ALTER TABLE agent_chat_artifacts ADD COLUMN room_disbanded INTEGER NOT NULL DEFAULT 0'],
      ['role_name', "ALTER TABLE agent_chat_artifacts ADD COLUMN role_name TEXT NOT NULL DEFAULT ''"],
      ['source', "ALTER TABLE agent_chat_artifacts ADD COLUMN source TEXT NOT NULL DEFAULT 'generated'"],
      ['category', "ALTER TABLE agent_chat_artifacts ADD COLUMN category TEXT NOT NULL DEFAULT 'report'"],
      ['ext', "ALTER TABLE agent_chat_artifacts ADD COLUMN ext TEXT NOT NULL DEFAULT ''"],
      ['mime_type', "ALTER TABLE agent_chat_artifacts ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'text/markdown; charset=utf-8'"],
      ['size_bytes', 'ALTER TABLE agent_chat_artifacts ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0'],
      ['target_id', "ALTER TABLE agent_chat_artifacts ADD COLUMN target_id TEXT NOT NULL DEFAULT 'target-local-default'"],
      ['protocol', "ALTER TABLE agent_chat_artifacts ADD COLUMN protocol TEXT NOT NULL DEFAULT 'local'"],
      ['storage_path', "ALTER TABLE agent_chat_artifacts ADD COLUMN storage_path TEXT NOT NULL DEFAULT ''"],
      ['absolute_path', "ALTER TABLE agent_chat_artifacts ADD COLUMN absolute_path TEXT NOT NULL DEFAULT ''"],
      ['sha256', "ALTER TABLE agent_chat_artifacts ADD COLUMN sha256 TEXT NOT NULL DEFAULT ''"],
      ['excerpt', "ALTER TABLE agent_chat_artifacts ADD COLUMN excerpt TEXT NOT NULL DEFAULT ''"],
      ['label', "ALTER TABLE agent_chat_artifacts ADD COLUMN label TEXT NOT NULL DEFAULT ''"],
      ['pinned', 'ALTER TABLE agent_chat_artifacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0'],
    ];
    for (const [colName, ddl] of artColMigrations) {
      if (!existingArtCols.has(colName)) {
        db.db.exec(ddl);
      }
    }
  }

  db.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_room ON agent_chat_artifacts(room_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_role ON agent_chat_artifacts(role_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_msg ON agent_chat_artifacts(message_id);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_art_cat ON agent_chat_artifacts(category, created_at DESC);
  `);

  // Smooth online ALTER TABLE migration for existing SQLite databases
  const existingRoomCols = new Set(
    db.db
      .prepare('PRAGMA table_info(agent_chat_rooms)')
      .all()
      .map((col) => String(col?.name || '').toLowerCase())
  );
  const roomColMigrations = [
    ['kind', "ALTER TABLE agent_chat_rooms ADD COLUMN kind TEXT NOT NULL DEFAULT 'channel'"],
    ['origin', "ALTER TABLE agent_chat_rooms ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual'"],
    ['parent_room_id', "ALTER TABLE agent_chat_rooms ADD COLUMN parent_room_id TEXT NOT NULL DEFAULT ''"],
    ['spawned_by_msg_id', "ALTER TABLE agent_chat_rooms ADD COLUMN spawned_by_msg_id TEXT NOT NULL DEFAULT ''"],
    ['archived', 'ALTER TABLE agent_chat_rooms ADD COLUMN archived INTEGER NOT NULL DEFAULT 0'],
    ['settled', 'ALTER TABLE agent_chat_rooms ADD COLUMN settled INTEGER NOT NULL DEFAULT 0'],
    ['session_group_id', "ALTER TABLE agent_chat_rooms ADD COLUMN session_group_id TEXT NOT NULL DEFAULT ''"],
    ['subagent_source', "ALTER TABLE agent_chat_rooms ADD COLUMN subagent_source TEXT NOT NULL DEFAULT ''"],
    ['subagent_role_key', "ALTER TABLE agent_chat_rooms ADD COLUMN subagent_role_key TEXT NOT NULL DEFAULT ''"],
    ['subagent_state', "ALTER TABLE agent_chat_rooms ADD COLUMN subagent_state TEXT NOT NULL DEFAULT ''"],
    ['subagent_summary', "ALTER TABLE agent_chat_rooms ADD COLUMN subagent_summary TEXT NOT NULL DEFAULT ''"],
    ['reuse_count', 'ALTER TABLE agent_chat_rooms ADD COLUMN reuse_count INTEGER NOT NULL DEFAULT 0'],
    ['model_override', "ALTER TABLE agent_chat_rooms ADD COLUMN model_override TEXT NOT NULL DEFAULT ''"],
    ['permission_mode', "ALTER TABLE agent_chat_rooms ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'full_access'"],
  ];
  for (const [colName, ddl] of roomColMigrations) {
    if (!existingRoomCols.has(colName)) {
      db.db.exec(ddl);
    }
  }
  db.db.exec(
    'CREATE INDEX IF NOT EXISTS idx_agent_chat_rooms_session_group ON agent_chat_rooms(session_group_id, archived, pinned DESC, updated_at DESC)'
  );
  db.db.exec(
    'CREATE INDEX IF NOT EXISTS idx_agent_chat_rooms_parent ON agent_chat_rooms(parent_room_id, kind, archived, updated_at DESC)'
  );
  if (!existingRoomCols.has('last_read_at')) {
    db.db.exec("ALTER TABLE agent_chat_rooms ADD COLUMN last_read_at TEXT NOT NULL DEFAULT ''");
    db.db.exec(`
      UPDATE agent_chat_rooms
      SET last_read_at = COALESCE(NULLIF(updated_at, ''), created_at, datetime('now'))
      WHERE last_read_at = ''
    `);
  }

  // Smooth online ALTER TABLE migration for agent_chat_role_prefs.auto_model
  const existingRolePrefCols = new Set(
    db.db
      .prepare('PRAGMA table_info(agent_chat_role_prefs)')
      .all()
      .map((col) => String(col?.name || '').toLowerCase())
  );
  if (!existingRolePrefCols.has('auto_model')) {
    db.db.exec('ALTER TABLE agent_chat_role_prefs ADD COLUMN auto_model INTEGER');
  }
  if (!existingRolePrefCols.has('thought_level')) {
    db.db.exec("ALTER TABLE agent_chat_role_prefs ADD COLUMN thought_level TEXT NOT NULL DEFAULT 'auto'");
  }
  if (!existingRolePrefCols.has('allow_self_escalation')) {
    db.db.exec('ALTER TABLE agent_chat_role_prefs ADD COLUMN allow_self_escalation INTEGER NOT NULL DEFAULT 0');
  }

  const ts = nowIso();
  // Always ensure singleton resident main assistant session exists
  db.db
    .prepare(`
      INSERT OR IGNORE INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
        idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
        dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
        archived, last_read_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      ASSISTANT_ROOM_ID,
      '主助理 · 小黑',
      '个人常驻 AI 助理（与 Work 右侧悬浮栏实时互通，复杂任务自动新建 #频道 拉多角色协同）',
      'chief',
      JSON.stringify(['chief']),
      1,
      0,
      12000,
      180,
      30,
      'chief',
      '',
      '',
      'conv-assistant-main',
      1,
      'assistant',
      'system',
      '',
      '',
      0,
      ts,
      ts,
      ts
    );

  // Backfill session_group_id idempotently for assistant and dm rooms
  db.db
    .prepare(
      "UPDATE agent_chat_rooms SET session_group_id = ? WHERE kind = 'assistant' AND (session_group_id IS NULL OR session_group_id = '')"
    )
    .run(ASSISTANT_ROOM_ID);
  db.db
    .prepare(
      "UPDATE agent_chat_rooms SET session_group_id = 'room-dm-' || COALESCE(NULLIF(default_role_id, ''), 'chief') WHERE kind = 'dm' AND (session_group_id IS NULL OR session_group_id = '')"
    )
    .run();

  const defaultArtifactsRoot = getDefaultArtifactsRoot(db);
  db.db
    .prepare(`
      INSERT OR IGNORE INTO agent_chat_storage_targets (
        id, name, protocol, is_default, enabled, config_json,
        last_test_status, last_test_message, last_tested_at, created_at, updated_at
      ) VALUES (?, ?, 'local', 1, 1, ?, '', '', '', ?, ?)
    `)
    .run(
      DEFAULT_STORAGE_TARGET_ID,
      '本机默认产物库',
      JSON.stringify({ rootDir: defaultArtifactsRoot }),
      ts,
      ts
    );

  // If AGENT_ARTIFACTS_ROOT is explicitly configured, migrate untouched legacy default target rootDir
  const explicitArtifactsRoot = String(
    db?.config?.agentArtifactsRoot || process.env.AGENT_ARTIFACTS_ROOT || ''
  ).trim();
  if (explicitArtifactsRoot) {
    const existingDefaultTarget = db.db
      .prepare('SELECT config_json FROM agent_chat_storage_targets WHERE id = ?')
      .get(DEFAULT_STORAGE_TARGET_ID);
    if (existingDefaultTarget) {
      const cfg = parseJsonSafe(existingDefaultTarget.config_json, {});
      const legacyDefaultRoot = path.join(
        path.resolve(String(db?.config?.dataDir || '').trim() || path.resolve(process.cwd(), 'data')),
        'artifacts'
      );
      const curRoot = String(cfg?.rootDir || '').trim();
      if (!curRoot || path.resolve(curRoot) === path.resolve(legacyDefaultRoot)) {
        db.db
          .prepare('UPDATE agent_chat_storage_targets SET config_json = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify({ ...cfg, rootDir: defaultArtifactsRoot }), ts, DEFAULT_STORAGE_TARGET_ID);
      }
    }
  }

  const existingArtifactRules = readAgentChatConfigValue(db, 'artifact_rules');
  if (!existingArtifactRules) {
    db.db
      .prepare('INSERT OR IGNORE INTO agent_chat_config (key, value, updated_at) VALUES (?, ?, ?)')
      .run('artifact_rules', JSON.stringify(DEFAULT_ARTIFACT_RULES), ts);
  }

  const defaultChannelSeeded = readAgentChatConfigValue(db, 'default_channel_seeded');
  const channelCount =
    db.db.prepare("SELECT COUNT(*) AS cnt FROM agent_chat_rooms WHERE kind = 'channel'").get()?.cnt || 0;
  if (channelCount === 0 && defaultChannelSeeded !== '1') {
    const allRoleIds = BUILTIN_DSH_ROLES.map((r) => r.id);
    db.db
      .prepare(`
        INSERT OR IGNORE INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
          dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
          archived, last_read_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        DEFAULT_ROOM_ID,
        '家庭网络中枢协作室',
        '默认多 Agent 协作群聊，已接入全部 DSH 角色并默认开启 EGM 双路复核',
        'developer',
        JSON.stringify(allRoleIds),
        1,
        0,
        12000,
        180,
        30,
        'developer',
        '',
        '',
        'conv-homelab-hub',
        1,
        'channel',
        'system',
        '',
        '',
        0,
        ts,
        ts,
        ts
      );
    db.db
      .prepare('INSERT OR REPLACE INTO agent_chat_config (key, value, updated_at) VALUES (?, ?, ?)')
      .run('default_channel_seeded', '1', ts);
  }

  // Startup orphan recovery: mark any in-process model_gateway / local_acp messages left
  // in running/queued/cancelling state before a server restart as cleanly interrupted so they never hang forever.
  try {
    const orphanRows = db.db
      .prepare(
        `SELECT id, room_id, content, meta_json, dsh_task_id
         FROM agent_chat_messages
         WHERE sender_type = 'agent' AND status IN ('running', 'queued', 'cancelling')`
      )
      .all();
    const recoverStmt = db.db.prepare(
      `UPDATE agent_chat_messages
       SET status = 'cancelled', content = ?, meta_json = ?, updated_at = ?
       WHERE id = ? AND status IN ('running', 'queued', 'cancelling')`
    );
    for (const row of orphanRows) {
      const meta = parseJsonSafe(row.meta_json, {}) || {};
      const execMode = String(meta.executionMode || meta.mode || '');
      const hasExternalDshTask = Boolean(String(row.dsh_task_id || '').trim());
      if (execMode === 'model_gateway' || execMode === 'local_acp' || !hasExternalDshTask) {
        const prevContent = String(row.content || '');
        const nextContent =
          !prevContent.trim() || isPlaceholderAgentContent(prevContent)
            ? '服务刚刚重启更新，该条回复被中断。点击下方 ↻ 重试即可重新生成。'
            : `${prevContent}\n\n> ⚠️ 服务重启更新，生成在此处中断，点击下方 ↻ 重试即可重新生成。`;
        const nextMeta = {
          ...meta,
          interruptedByRestart: true,
          recoveredAt: ts,
        };
        recoverStmt.run(nextContent, JSON.stringify(nextMeta), ts, row.id);
      }
    }
    db.db
      .prepare(
        "UPDATE agent_chat_rooms SET subagent_state = 'cancelled', updated_at = ? WHERE kind = 'subagent' AND subagent_state = 'running'"
      )
      .run(ts);
  } catch {
    // Non-fatal startup recovery guard
  }

  initializedDbs.add(db.db);
}

// =============================================================================
// Row mappers
// =============================================================================

function mapRoomRow(row) {
  if (!row) return null;
  const memberRoleIds = parseJsonSafe(row.member_role_ids_json, BUILTIN_DSH_ROLES.map((r) => r.id));
  const description = row.description || '';
  const kind =
    row.kind === 'assistant'
      ? 'assistant'
      : row.kind === 'dm'
        ? 'dm'
        : row.kind === 'subagent'
          ? 'subagent'
          : 'channel';
  const sessionGroupId =
    String(row.session_group_id || '').trim() ||
    (kind === 'assistant'
      ? ASSISTANT_ROOM_ID
      : kind === 'dm'
        ? `room-dm-${row.default_role_id || 'chief'}`
        : kind === 'subagent' && row.parent_room_id
          ? `subagent-of-${row.parent_room_id}`
          : '');
  return {
    id: row.id,
    name: row.name,
    description,
    topic: description,
    defaultRoleId: row.default_role_id || 'developer',
    memberRoleIds,
    members: memberRoleIds,
    autoEgmReview: Boolean(row.auto_egm_review),
    teamMode: Boolean(row.team_mode),
    contextBudgetTokens: Number(row.context_budget_tokens || 12000),
    continuousWindowSec: Number(row.continuous_window_sec || 180),
    idleSplitMinutes: Number(row.idle_split_minutes || 30),
    lastActiveRoleId: row.last_active_role_id || '',
    lastUserMsgAt: row.last_user_msg_at || '',
    dividerMsgId: row.divider_msg_id || '',
    dshConversationId: row.dsh_conversation_id || '',
    pinned: Boolean(row.pinned),
    kind,
    sessionGroupId,
    origin: row.origin || 'manual',
    parentRoomId: row.parent_room_id || '',
    spawnedByMsgId: row.spawned_by_msg_id || '',
    subagentSource: row.subagent_source || '',
    subagentRoleKey: row.subagent_role_key || '',
    subagentState: row.subagent_state || '',
    subagentSummary: row.subagent_summary || '',
    reuseCount: Number(row.reuse_count || 0),
    modelOverride: row.model_override || '',
    permissionMode: row.permission_mode === 'sandbox' ? 'sandbox' : 'full_access',
    archived: Boolean(row.archived),
    settled: Boolean(row.settled),
    lastReadAt: row.last_read_at || '',
    ...(row.messageCount !== undefined ? { messageCount: Number(row.messageCount || 0) } : {}),
    ...(row.lastMessagePreview !== undefined ? { lastMessagePreview: String(row.lastMessagePreview || '') } : {}),
    ...(row.lastMessageAt !== undefined ? { lastMessageAt: String(row.lastMessageAt || '') } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
export const serializeRoom = mapRoomRow;

function mapMessageRow(row) {
  if (!row) return null;
  const usage = parseJsonSafe(row.usage_json, null);
  const meta = parseJsonSafe(row.meta_json, {});
  const cTs = Date.parse(row.created_at || '');
  const uTs = Date.parse(row.updated_at || '');
  const derivedElapsed =
    Number(meta?.elapsedMs) > 0
      ? Number(meta.elapsedMs)
      : Number.isFinite(cTs) && Number.isFinite(uTs) && uTs > cTs
        ? uTs - cTs
        : 0;
  const modelUsed = String(meta?.modelUsed || meta?.acpModel || usage?.model || '').trim();
  const thoughtLevel = String(meta?.thoughtLevel || '').trim();
  const tokenEst = meta?.aiNotConfigured
    ? 0
    : Number(usage?.totalTokens || 0) || (row.sender_type === 'agent' ? estimateTokens(row.content) : 0);
  const parsedReplyQuote = parseJsonSafe(row.reply_quote_json, null);
  const primaryReplyId = row.reply_to_msg_id || '';
  const replyToMessageIds =
    Array.isArray(meta?.replyToMessageIds) && meta.replyToMessageIds.length > 0
      ? meta.replyToMessageIds.map((x) => String(x || '').trim()).filter(Boolean)
      : primaryReplyId
        ? [primaryReplyId]
        : [];
  const replyToSnapshots =
    Array.isArray(meta?.replyToSnapshots) && meta.replyToSnapshots.length > 0
      ? meta.replyToSnapshots
      : meta?.replyToSnapshot && typeof meta.replyToSnapshot === 'object'
        ? [meta.replyToSnapshot]
        : parsedReplyQuote && primaryReplyId
          ? [
              {
                id: primaryReplyId,
                senderType: parsedReplyQuote.roleId ? 'agent' : 'user',
                roleId: String(parsedReplyQuote.roleId || ''),
                senderName: String(parsedReplyQuote.sender || ''),
                snippet: String(parsedReplyQuote.excerpt || ''),
              },
            ]
          : [];
  const replyToSnapshot =
    meta?.replyToSnapshot && typeof meta.replyToSnapshot === 'object'
      ? meta.replyToSnapshot
      : replyToSnapshots[0] || null;
  const parsedTraces = parseJsonSafe(row.traces_json, []);
  const rowStatus = row.status || 'completed';
  const isFailedRow = rowStatus === 'failed' || rowStatus === 'error' || rowStatus === 'expired';
  let errorMessage = String(meta?.error || meta?.gatewayError || meta?.localAcpError || '').trim();
  if (!errorMessage && isFailedRow) {
    errorMessage = extractDshErrorText(null, parsedTraces);
  }
  if (!errorMessage && isFailedRow) {
    errorMessage =
      rowStatus === 'expired'
        ? '任务已过期，请切换模型或稍后重试。'
        : '上游模型或执行器返回异常，请检查模型可用性或切换模型后重试。';
  }
  const displayContent =
    isFailedRow && isPlaceholderAgentContent(row.content)
      ? `执行失败：${errorMessage}`
      : row.content || '';
  return {
    id: row.id,
    roomId: row.room_id,
    senderType: row.sender_type,
    senderId: row.sender_id || '',
    senderName: row.sender_name || '',
    roleId: row.role_id || '',
    subagentSeq: Number(row.subagent_seq || 1),
    content: displayContent,
    status: rowStatus,
    replyToMsgId: primaryReplyId,
    replyToMessageId: primaryReplyId,
    replyToMessageIds,
    replyToSnapshots,
    replyToSnapshot,
    replyQuote: parsedReplyQuote,
    error: errorMessage,
    routeMode: row.route_mode || '',
    routeReason: row.route_reason || '',
    dshTaskId: row.dsh_task_id || '',
    dshTeam: Boolean(row.dsh_team),
    reviewMode: row.review_mode || '',
    traces: parsedTraces,
    approval: (() => {
      const rawAp =
        parseJsonSafe(row.approval_json, null) ||
        (meta?.approval && typeof meta.approval === 'object' ? meta.approval : null);
      if (!rawAp || typeof rawAp !== 'object') return null;
      return {
        ...rawAp,
        desc: rawAp.desc || rawAp.summary || '',
        scopes:
          Array.isArray(rawAp.scopes) && rawAp.scopes.length
            ? rawAp.scopes
            : ['once', 'session', 'all'],
      };
    })(),
    reviewCard: parseJsonSafe(row.review_card_json, null),
    egmReview: parseJsonSafe(row.review_card_json, null),
    usage,
    meta,
    spawnedChannel:
      meta?.spawnedChannel && typeof meta.spawnedChannel === 'object' ? meta.spawnedChannel : null,
    delegatedSubagents: Array.isArray(meta?.delegatedSubagents) ? meta.delegatedSubagents : [],
    syncedFromSubagent:
      meta?.syncedFromSubagent && typeof meta.syncedFromSubagent === 'object'
        ? meta.syncedFromSubagent
        : null,
    mutatedViews: Array.isArray(meta?.mutatedViews) ? meta.mutatedViews : [],
    panelCards: Array.isArray(meta?.panelCards) ? meta.panelCards : [],
    uiBlocks: Array.isArray(meta?.uiBlocks) ? meta.uiBlocks : [],
    attachments: Array.isArray(meta?.attachments) ? meta.attachments : [],
    artifacts: Array.isArray(meta?.artifacts) ? meta.artifacts : [],
    htmlArtifacts: Array.isArray(meta?.htmlArtifacts) ? meta.htmlArtifacts : [],
    todos: Array.isArray(meta?.todos) ? meta.todos : [],
    pageContext: meta?.pageContext && typeof meta.pageContext === 'object' ? meta.pageContext : null,
    modelUsed,
    thoughtLevel,
    autoModelSelected: Boolean(meta?.autoModelSelected),
    tierReason: String(meta?.tierReason || ''),
    routingBadge: String(meta?.routingBadge || ''),
    routingMeta: meta?.routingMeta && typeof meta.routingMeta === 'object' ? meta.routingMeta : null,
    modelSwitches: Array.isArray(meta?.modelSwitches) ? meta.modelSwitches : [],
    modelHandoff: meta?.modelHandoff && typeof meta.modelHandoff === 'object' ? meta.modelHandoff : null,
    elapsedMs: derivedElapsed,
    tokenEst,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getDefaultArtifactsRoot(db, ctx = null) {
  const configured = String(
    ctx?.config?.agentArtifactsRoot ||
      db?.config?.agentArtifactsRoot ||
      process.env.AGENT_ARTIFACTS_ROOT ||
      ''
  ).trim();
  if (configured) {
    return path.resolve(configured);
  }
  const dataDir =
    String(ctx?.config?.dataDir || db?.config?.dataDir || '').trim() ||
    path.resolve(process.cwd(), 'data');
  return path.join(path.resolve(dataDir), 'artifacts');
}

function getArtifactsDisplayPath(db, ctx = null) {
  return String(
    ctx?.config?.agentArtifactsDisplayPath ||
      db?.config?.agentArtifactsDisplayPath ||
      process.env.AGENT_ARTIFACTS_DISPLAY_PATH ||
      ''
  ).trim();
}

function extractArtifactDateFolder(storagePath = '', createdAt = '') {
  const match = String(storagePath || '').match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (match) return match[1];
  return String(createdAt || '').trim().slice(0, 10);
}

function parseBatchArtifactIds(rawIds) {
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_BATCH_ARTIFACT_IDS) {
    return { error: `ids 必须为包含 1 至 ${MAX_BATCH_ARTIFACT_IDS} 个产物 ID 的数组` };
  }
  const ids = [...new Set(rawIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (ids.length === 0 || ids.length > MAX_BATCH_ARTIFACT_IDS) {
    return { error: `ids 必须为包含 1 至 ${MAX_BATCH_ARTIFACT_IDS} 个有效产物 ID 的数组` };
  }
  return { ids };
}

function buildZipContentDisposition(rawArchiveName = '') {
  let cleanName = String(rawArchiveName || '')
    .replace(/[\x00-\x1f\x7f"\\/:*?<>|]/g, '_')
    .trim();
  if (!cleanName) {
    cleanName = 'kuro-artifacts.zip';
  } else if (!/\.zip$/i.test(cleanName)) {
    cleanName = `${cleanName}.zip`;
  }
  const asciiRaw = cleanName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/['";]/g, '_')
    .replace(/^_+/, '');
  const asciiFallback =
    asciiRaw && asciiRaw !== '.zip' && !/^_+\.zip$/i.test(asciiRaw)
      ? asciiRaw
      : 'kuro-artifacts.zip';
  const encoded = encodeURIComponent(cleanName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function buildRoleCatalogMap(db) {
  const map = new Map();
  for (const r of BUILTIN_DSH_ROLES) {
    map.set(r.id, {
      id: r.id,
      name: r.name,
      avatar: r.avatarUrl || r.avatar || r.id,
      tone: r.tone || 'indigo',
      color: r.color || '',
    });
  }
  if (db?.db) {
    try {
      const rows = db.db
        .prepare('SELECT role_id, name, avatar, color FROM agent_chat_role_prefs')
        .all();
      for (const row of rows) {
        if (!row?.role_id) continue;
        const prev = map.get(row.role_id);
        map.set(row.role_id, {
          id: row.role_id,
          name: String(row.name || prev?.name || row.role_id).trim(),
          avatar: String(row.avatar || prev?.avatar || 'custom').trim(),
          tone: prev?.tone || 'indigo',
          color: String(row.color || prev?.color || '').trim(),
        });
      }
    } catch {
      // ignore if table not initialized yet
    }
  }
  return map;
}

function resolveRoleDisplayName(db, roleId = '', explicitName = '', source = 'generated', roleMap = null) {
  const cleanId = String(roleId || '').trim();
  const cleanName = String(explicitName || '').trim();
  if (source === 'upload' && !cleanId) {
    return cleanName || '用户上传';
  }
  const catalog = roleMap || buildRoleCatalogMap(db);
  const entry = cleanId ? catalog.get(cleanId) : null;
  if (cleanName && (!entry || cleanName !== cleanId)) {
    return cleanName;
  }
  if (entry?.name) return entry.name;
  return cleanName || cleanId || (source === 'upload' ? '用户上传' : '');
}

function cleanMessagePreviewText(raw = '', maxLen = 140) {
  const str = String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' [代码块] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!str) return '';
  if (str.length <= maxLen) return str;
  return `${str.slice(0, Math.max(1, maxLen - 1)).trim()}…`;
}

function computeArtifactRetentionMeta(row, rules = null, nowMs = Date.now()) {
  const effectiveRules = rules || DEFAULT_ARTIFACT_RULES;
  const pinned = Boolean(row?.pinned);
  if (!effectiveRules.retentionEnabled || (effectiveRules.retentionProtectPinned && pinned)) {
    return { expiresAt: '', daysRemaining: null, isExpired: false };
  }
  const createdMs = Date.parse(String(row?.created_at || ''));
  if (!Number.isFinite(createdMs)) {
    return { expiresAt: '', daysRemaining: null, isExpired: false };
  }
  const retentionDays = clampInt(
    effectiveRules.retentionDays,
    DEFAULT_ARTIFACT_RULES.retentionDays,
    1,
    3650
  );
  const expiresMs = createdMs + retentionDays * 86_400_000;
  const isExpired = nowMs >= expiresMs;
  const daysRemaining = isExpired ? 0 : Math.ceil((expiresMs - nowMs) / 86_400_000);
  return {
    expiresAt: new Date(expiresMs).toISOString(),
    daysRemaining,
    isExpired,
  };
}

function buildArtifactEnrichmentContext(db, rows = [], ctx = null) {
  const roomMap = new Map();
  if (db?.db) {
    try {
      const roomRows = db.db.prepare('SELECT id, name, kind FROM agent_chat_rooms').all();
      for (const r of roomRows) {
        if (r?.id) roomMap.set(r.id, { id: r.id, name: r.name || '', kind: r.kind || 'channel' });
      }
    } catch {
      // ignore
    }
  }
  const roleMap = buildRoleCatalogMap(db);
  const messageMap = new Map();
  if (db?.db && Array.isArray(rows) && rows.length > 0) {
    const msgIds = [...new Set(rows.map((r) => String(r?.message_id || '').trim()).filter(Boolean))];
    const CHUNK = 200;
    for (let i = 0; i < msgIds.length; i += CHUNK) {
      const slice = msgIds.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      try {
        const msgRows = db.db
          .prepare(`SELECT id, content, created_at FROM agent_chat_messages WHERE id IN (${placeholders})`)
          .all(...slice);
        for (const m of msgRows) {
          if (m?.id) messageMap.set(m.id, m);
        }
      } catch {
        // ignore
      }
    }
  }
  const rules = getArtifactRules(db, ctx);
  return { roomMap, roleMap, messageMap, rules, nowMs: Date.now() };
}

function mapArtifactRow(row, contextOrFallback = '') {
  if (!row) return null;
  const enrich =
    contextOrFallback && typeof contextOrFallback === 'object' ? contextOrFallback : {};
  const fallbackRoomName =
    typeof contextOrFallback === 'string'
      ? contextOrFallback
      : String(enrich.fallbackRoomName || '');
  const roomMap = enrich.roomMap instanceof Map ? enrich.roomMap : null;
  const roleMap = enrich.roleMap instanceof Map ? enrich.roleMap : null;
  const messageMap = enrich.messageMap instanceof Map ? enrich.messageMap : null;

  const contentUrl = `/api/agent-chat/artifacts/${encodeURIComponent(row.id)}/content`;
  const liveRoom = row.room_id && roomMap ? roomMap.get(row.room_id) : null;
  const roomDisbanded = Boolean(row.room_disbanded);
  const rawRoomTitle = String(row.room_title || liveRoom?.name || fallbackRoomName || '').trim();
  const roomTitle = rawRoomTitle || (row.room_id === ASSISTANT_ROOM_ID ? '主助理 · 小黑' : '');
  const roomKind = roomDisbanded
    ? 'disbanded'
    : liveRoom?.kind === 'assistant' || row.room_id === ASSISTANT_ROOM_ID
      ? 'assistant'
      : liveRoom?.kind === 'dm'
        ? 'dm'
        : 'channel';
  const scopeType = roomKind === 'channel' ? 'channel' : 'role';
  const storagePath = row.storage_path || '';
  const dateFolder = extractArtifactDateFolder(storagePath, row.created_at);

  const source = row.source || 'generated';
  const roleId = String(row.role_id || '').trim();
  const roleEntry = roleId && roleMap ? roleMap.get(roleId) : null;
  const storedRoleName = String(row.role_name || '').trim();
  const roleName =
    source === 'upload' && !roleId
      ? storedRoleName || '用户上传'
      : storedRoleName && (!roleEntry || storedRoleName !== roleId)
        ? storedRoleName
        : roleEntry?.name || storedRoleName || roleId || '';
  const roleAvatar = roleEntry?.avatar || '';
  const roleTone = roleEntry?.tone || '';

  const messageId = String(row.message_id || '').trim();
  const msgInfo = messageId && messageMap ? messageMap.get(messageId) : null;
  const messageExists = Boolean(msgInfo);
  const messagePreview = msgInfo ? cleanMessagePreviewText(msgInfo.content, 140) : '';
  const messageCreatedAt = msgInfo?.created_at || '';

  const retention = enrich.rules
    ? computeArtifactRetentionMeta(row, enrich.rules, enrich.nowMs ?? Date.now())
    : { expiresAt: '', daysRemaining: null, isExpired: false };

  const cleanStoredLabel = String(row.label || '').replace(/^(?:🖼️|📄)\s*/u, '').trim();
  const fallbackLabel = String(row.filename || row.title || '文件').trim();
  return {
    id: row.id,
    roomId: row.room_id || '',
    roomTitle,
    roomName: roomTitle,
    roomKind,
    scopeType,
    dateFolder,
    roomDisbanded,
    messageId,
    messageExists,
    messagePreview,
    messageCreatedAt,
    dshTaskId: row.dsh_task_id || '',
    roleId,
    roleName,
    roleAvatar,
    roleTone,
    source,
    category: row.category || 'report',
    title: row.title,
    kind: row.kind || 'markdown',
    filename: row.filename || '',
    ext: row.ext || extractExtFromFilename(row.filename || ''),
    mimeType: row.mime_type || 'text/markdown; charset=utf-8',
    sizeBytes: Number(row.size_bytes || 0),
    targetId: row.target_id || DEFAULT_STORAGE_TARGET_ID,
    protocol: row.protocol || 'local',
    storagePath,
    absolutePath: row.absolute_path || '',
    sha256: row.sha256 || '',
    excerpt: row.excerpt || '',
    label: cleanStoredLabel || fallbackLabel,
    pinned: Boolean(row.pinned),
    content: row.content || '',
    summary: row.summary || '',
    exportedNoteId: row.exported_note_id || '',
    expiresAt: retention.expiresAt,
    daysRemaining: retention.daysRemaining,
    isExpired: retention.isExpired,
    previewUrl: contentUrl,
    downloadUrl: `${contentUrl}?download=1`,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function computeArtifactLibraryStats(db, enrichCtx) {
  const byCategory = {
    report: 0,
    code: 0,
    html: 0,
    image: 0,
    file: 0,
    config: 0,
  };
  let total = 0;
  let totalBytes = 0;
  let pinnedCount = 0;
  let expiringSoonCount = 0;
  let expiredCount = 0;
  const roleAgg = new Map();
  const roomAgg = new Map();

  if (!db?.db) {
    return {
      total,
      totalBytes,
      pinnedCount,
      expiringSoonCount,
      expiredCount,
      byCategory,
      byRole: [],
      byRoom: [],
    };
  }

  const allRows = db.db
    .prepare(
      'SELECT id, room_id, room_title, room_disbanded, role_id, role_name, source, category, size_bytes, pinned, created_at FROM agent_chat_artifacts'
    )
    .all();

  const roomMap = enrichCtx?.roomMap instanceof Map ? enrichCtx.roomMap : new Map();
  const roleMap = enrichCtx?.roleMap instanceof Map ? enrichCtx.roleMap : buildRoleCatalogMap(db);
  const rules = enrichCtx?.rules || getArtifactRules(db);
  const nowMs = enrichCtx?.nowMs ?? Date.now();

  for (const row of allRows) {
    total += 1;
    const bytes = Number(row.size_bytes || 0);
    totalBytes += bytes;
    if (row.pinned) pinnedCount += 1;

    const cat = String(row.category || 'file').trim();
    if (Object.prototype.hasOwnProperty.call(byCategory, cat)) {
      byCategory[cat] += 1;
    } else {
      byCategory.file += 1;
    }

    const ret = computeArtifactRetentionMeta(row, rules, nowMs);
    if (ret.isExpired) expiredCount += 1;
    if (ret.daysRemaining !== null && ret.daysRemaining <= 7) expiringSoonCount += 1;

    const roleId = String(row.role_id || '').trim();
    const source = row.source || 'generated';
    const roleEntry = roleId ? roleMap.get(roleId) : null;
    const roleName =
      source === 'upload' && !roleId
        ? String(row.role_name || '').trim() || '用户上传'
        : String(row.role_name || '').trim() || roleEntry?.name || roleId || '未归属';
    const roleAvatar = roleEntry?.avatar || '';
    const roleKey = roleId || '__upload__';
    if (!roleAgg.has(roleKey)) {
      roleAgg.set(roleKey, { roleId, roleName, roleAvatar, count: 0, bytes: 0 });
    }
    const rStat = roleAgg.get(roleKey);
    rStat.count += 1;
    rStat.bytes += bytes;

    const roomId = String(row.room_id || '').trim();
    const liveRoom = roomId ? roomMap.get(roomId) : null;
    const roomDisbanded = Boolean(row.room_disbanded);
    const roomTitle =
      String(row.room_title || liveRoom?.name || '').trim() ||
      (roomId === ASSISTANT_ROOM_ID ? '主助理 · 小黑' : roomId || '全局产物库');
    const roomKind = roomDisbanded
      ? 'disbanded'
      : liveRoom?.kind === 'assistant' || roomId === ASSISTANT_ROOM_ID
        ? 'assistant'
        : liveRoom?.kind === 'dm'
          ? 'dm'
          : 'channel';
    const roomKey = roomId || '__global__';
    if (!roomAgg.has(roomKey)) {
      roomAgg.set(roomKey, { roomId, roomTitle, roomKind, roomDisbanded, count: 0, bytes: 0 });
    }
    const rmStat = roomAgg.get(roomKey);
    rmStat.count += 1;
    rmStat.bytes += bytes;
  }

  const byRole = [...roleAgg.values()].sort((a, b) => b.count - a.count || b.bytes - a.bytes);
  const byRoom = [...roomAgg.values()].sort((a, b) => b.count - a.count || b.bytes - a.bytes);

  return {
    total,
    totalBytes,
    pinnedCount,
    expiringSoonCount,
    expiredCount,
    byCategory,
    byRole,
    byRoom,
  };
}

function mapTodoRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    roomId: row.room_id,
    messageId: row.message_id || '',
    title: row.title,
    status: VALID_TODO_STATUSES.has(row.status) ? row.status : 'todo',
    assigneeRoleId: row.assignee_role_id || '',
    assigneeName: row.assignee_name || '',
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapStorageTargetRow(row, { includeSecrets = false } = {}) {
  if (!row) return null;
  const rawConfig = parseJsonSafe(row.config_json, {});
  const { config: maskedConfig, hasSecret } = maskTargetConfig(rawConfig);
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol || 'local',
    isDefault: Boolean(row.is_default),
    enabled: row.enabled !== 0,
    config: includeSecrets ? rawConfig : maskedConfig,
    hasSecret,
    lastTestStatus: row.last_test_status || '',
    lastTestMessage: row.last_test_message || '',
    lastTestedAt: row.last_tested_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSkillRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    command: row.command || '',
    category: row.category || 'general',
    description: row.description || '',
    instruction: row.instruction || '',
    enabled: row.enabled !== 0,
    roleIds: parseJsonSafe(row.role_ids_json, []),
    source: row.source || 'custom',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// =============================================================================
// Domain Core 1: Auto Context Divider (evaluateAutoDivider)
// =============================================================================

const TOPIC_DOMAINS = [
  {
    domain: 'coding',
    label: '研发代码',
    patterns: ['代码', '函数', '接口', 'api', 'bug', '报错', '重构', '测试', 'git', 'sql', 'sqlite', '前端', '后端', 'node', 'python', 'c++', 'qt', '脚本', '算法', '编译'],
  },
  {
    domain: 'ops',
    label: '运维设施',
    patterns: ['pve', '服务器', '主机', 'docker', '容器', 'nginx', 'systemd', '网络', '路由', 'dns', 'headscale', 'vps', '端口', '内存', '磁盘', 'cpu', '重启', '部署', '巡检', '证书'],
  },
  {
    domain: 'security',
    label: '安全风控',
    patterns: ['waf', '防火墙', '安全', '审计', '漏洞', '攻击', '权限', '风控', '拦截', '密钥', 'token', '鉴权', '加密', '渗透'],
  },
  {
    domain: 'office',
    label: '办公文档',
    patterns: ['周报', '会议', '纪要', '日程', '邮件', '待办', '汇报', '表格', '合同', '报销', '请假', '排班', '总结'],
  },
  {
    domain: 'creative',
    label: '创意文案',
    patterns: ['文案', '海报', '宣传', '故事', '脚本', '润色', '排版', '标题', '设计', '小红书', '公众号', '视频', '广告'],
  },
  {
    domain: 'research',
    label: '调研评测',
    patterns: ['调研', '竞品', '选型', '评测', '对比', '报告', '论文', '趋势', '市场', '报价', '采购'],
  },
  {
    domain: 'personal',
    label: '生活财务',
    patterns: ['账本', '随礼', '借钱', '还款', '旅游', '美食', '菜谱', '健身', '天气', '电影', '买菜', '装修', '育儿'],
  },
];

const SHORT_FOLLOWUP_RE =
  /^(?:继续|详细说说|详细讲讲|展开讲讲|展开|为什么|怎么弄|怎么办|然后呢|还有吗|还有呢|补充一下|再具体点|举例|举个例子|好的|可以|行|确认|同意|按这个来|重试|再试一次|不对|改一下|换个思路|看下日志|看下结果|下一步|继续执行|明白|收到)[!！?？。.，,\s]*$/;

const LEADING_CONTINUATION_RE =
  /^(?:继续|那如果|那么如果|如果两个|那要是|改成|为什么|怎么改|怎么弄|怎么办|再详细|详细说说|展开|上面|刚才|这个|它|顺便|补充|还有|另外注意|再看|接着)/i;

const INLINE_PRONOUN_CONTINUATION_RE =
  /(?:继续|改成|怎么改|再详细|上面说的|刚才说的|刚才那|这个方案|这个问题|它怎么|那如果)/i;

const INTERRUPT_CORRECTION_RE =
  /(?:不对|停一下|先停|停[，,。!！\s]|^停$|别查|别写|别做|重来|重新来|取消刚才|算了|搞错了|说错了|发错了|换个方向|不要用|别用|不是\s*[a-zA-Z0-9\u4e00-\u9fa5_.-]+\s*是)/i;

const GUIDE_SUPPLEMENT_CUE_RE =
  /(?:补充|顺便注意|顺便把|加上|另外提醒|别忘了|再加个条件|再加一个条件|顺带考虑|注意一下|记得保留|至少保留|顺便看|也看下|也查下)/i;

const PARALLEL_TASK_CUE_RE =
  /(?:另外帮我|同时再|顺便再开一个|顺便再起|另一个问题|另一件事|再起一个|并行再|单独再|新开一个)/i;

const ASCII_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'when', 'where', 'how', 'why',
  'are', 'was', 'were', 'been', 'have', 'has', 'had', 'not', 'but', 'can', 'will', 'just',
  'into', 'onto', 'over', 'under', 'then', 'than', 'also', 'more', 'some', 'any', 'all',
  'http', 'https', 'com', 'net', 'org', 'www',
]);

const CJK_CONVERSATIONAL_STOPWORDS = new Set([
  '帮我', '请问', '麻烦', '一下', '一个', '一些', '一份', '一条', '那个', '这个', '刚才', '上面',
  '现在', '今天', '明天', '昨天', '本周', '本月', '最近', '如果', '要是', '怎么', '如何', '为什么',
  '什么', '哪些', '哪个', '能不能', '可以', '需要', '应该', '是不是', '顺便', '另外', '补充', '注意',
  '同时', '继续', '详细', '说说', '讲讲', '看下', '看看', '查下', '排查', '处理', '已处理', '请求',
  '核心', '结果', '职责', '完成', '建议', '直接', '追问', '管家', '自动', '直通', '角色', '任务',
  '问题', '情况', '方式', '方法', '逻辑', '方面', '部分', '内容', '信息', '功能', '系统', '进行',
  '使用', '通过', '支持', '目前', '已经', '不要', '不能', '至少', '保留', '再加', '条件', '提醒',
  '写一', '帮写', '整理', '生成', '创建', '执行', '分析', '检查', '当前', '前页', '页面', '面板',
]);

function stripMentionsAndBoilerplate(text) {
  return String(text || '')
    .replace(/\n*📊\s*\*\*实时面板数据快照[\s\S]*$/m, ' ')
    .replace(/@[a-zA-Z0-9_\u4e00-\u9fa5-]{1,32}/g, ' ')
    .replace(/可继续直接追问（180\s*秒内群管家自动直通）[。.]?/g, ' ')
    .replace(/，核心指标与状态明细见下方卡片，如需继续排查或操作可直接追问[。.]?/g, ' ')
    .replace(/已为你同步采集[^\n，。]{1,60}实时数据(?:（[^）]{1,60}）)?/g, ' ')
    .replace(/核心处理结果：已按[^\n，。]{1,30}职责完成分析与执行建议[，,]?/g, ' ')
    .replace(/【[^】]{1,48}】(?:已处理请求：)?/g, ' ');
}

function stripLeadingMentions(text) {
  return String(text || '')
    .replace(/^(?:\s*@[a-zA-Z0-9_\u4e00-\u9fa5-]{1,32}\s*)+/g, '')
    .trim();
}

const UNCONFIGURED_AI_GUIDANCE =
  '尚未连接可用的 AI 引擎（12 号主机 DSH Token 与模型网关 API Key 均未配置），当前不会模拟假回复。请点击下方按钮前往配置 12 号机 DSH 或模型网关，保存后即可开始真实 AI 对话。';

const BUSINESS_DOMAIN_CUE_RE =
  /pve|proxmox|宿主机|节点|虚拟机|容器|反代|反向代理|openlucky|证书|ssl|tls|waf|防火墙|日志|告警|异常|mesh|headscale|tailscale|订阅|clash|mihomo|vps|首页|门户|homepage|服务|随手记|笔记|备忘|往来账|账本|巡检|状态|概览|健康|模型|网关|litellm|配额|额度|备份|重启|关机|开机|代码|脚本|接口|api|bug|报错|排查|审计|路由|dns|端口|磁盘|内存|cpu|docker|nginx|定时|任务|周报|纪要|频道|面板|页面|指标|策略|规则|权限|漏洞|部署|重构|架构|排障/i;

const CASUAL_GREETING_RE =
  /^(?:(?:你好|您好|哈喽|哈罗|嗨|hi|hello|hey|yo|hola|早安|早上好|早|上午好|中午好|下午好|晚上好|晚安|在吗|在不在|有人吗|小黑|小黑在吗|小黑你好|谢谢|多谢|感谢|thx|thanks|thank\s+you|ok|okay|好的|收到|明白|嗯|嗯嗯|哈哈|哈哈哈|测试|测试一下|test|ping|你是谁|你能做什么|介绍一下你自己|自我介绍)(?:呀|啊|呢|哦|哈|吧|嘛|啦)?[\s!！?？。.，,~～、]*){1,2}$/i;

export function isCasualGreetingOrChitchat(text) {
  const stripped = stripLeadingMentions(String(text ?? '')).trim();
  if (!stripped || stripped.length > 28) return false;
  if (BUSINESS_DOMAIN_CUE_RE.test(stripped)) return false;
  return CASUAL_GREETING_RE.test(stripped);
}

function resolveDisplaySenderName(roleObj, room = null) {
  if (room?.kind === 'assistant' && roleObj?.id === 'chief') {
    return '小黑';
  }
  return roleObj?.name || roleObj?.id || 'Agent';
}

export function extractMeaningfulTerms(text) {
  const cleaned = stripMentionsAndBoilerplate(text).toLowerCase();
  const terms = new Set();

  const asciiMatches = cleaned.match(/[a-z][a-z0-9._+-]{1,30}/g) || [];
  for (const rawTok of asciiMatches) {
    const tok = rawTok.replace(/^[._+-]+|[._+-]+$/g, '');
    if (tok.length >= 2 && !ASCII_STOPWORDS.has(tok)) {
      terms.add(`en:${tok}`);
    }
  }

  const cjkSegments = cleaned
    .split(/[^\u4e00-\u9fff]+|[的了呢吗吧啊呀哦嘛着过得地和与及或把被让给在从向到对跟比按将用是也有没不就都还又再只才很太更最每各某这那哪谁何]/g)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  for (const seg of cjkSegments) {
    if (seg.length === 2) {
      if (!CJK_CONVERSATIONAL_STOPWORDS.has(seg)) {
        terms.add(`zh:${seg}`);
      }
      continue;
    }
    for (let i = 0; i <= seg.length - 2; i++) {
      const bg = seg.slice(i, i + 2);
      if (!CJK_CONVERSATIONAL_STOPWORDS.has(bg)) {
        terms.add(`zh:${bg}`);
      }
    }
  }

  return terms;
}

function scoreTermOverlap(termsA, termsB) {
  if (!termsA?.size || !termsB?.size) return { count: 0, weight: 0, matched: [] };
  let count = 0;
  let weight = 0;
  const matched = [];
  for (const t of termsA) {
    if (termsB.has(t)) {
      count += 1;
      weight += t.startsWith('en:') ? 2 : 1;
      matched.push(t);
    }
  }
  return { count, weight, matched };
}

function estimateSegmentTokens(segment = []) {
  let sum = 0;
  for (const m of segment) {
    sum += estimateTokens(m.content || '');
    const rawTraces = Array.isArray(m.traces) ? m.traces : parseJsonSafe(m.traces_json, []);
    for (const tr of rawTraces) {
      sum += estimateTokens(tr?.output ?? tr?.detail ?? '');
    }
  }
  return sum;
}

function extractTopicDomains(text) {
  const lower = String(text || '').toLowerCase();
  const domains = new Set();
  for (const item of TOPIC_DOMAINS) {
    for (const kw of item.patterns) {
      if (lower.includes(kw)) {
        domains.add(item.domain);
        break;
      }
    }
  }
  return domains;
}

function getDomainLabel(domainKey) {
  return TOPIC_DOMAINS.find((d) => d.domain === domainKey)?.label || domainKey;
}

function buildSegmentSummary(messages = []) {
  const userTexts = [];
  const roles = new Set();
  for (const m of messages) {
    const senderType = m.senderType ?? m.sender_type;
    if (senderType === 'user') {
      const txt = String(m.content || '').trim().replace(/\s+/g, ' ');
      if (txt) userTexts.push(txt.slice(0, 48));
    } else if (senderType === 'agent') {
      const r = m.roleId ?? m.role_id;
      if (r) roles.add(r);
    }
  }
  if (userTexts.length === 0) return '上一段对话已完成归档';
  const topicSample = userTexts.slice(-2).join('；');
  const roleHint = roles.size > 0 ? `（参与角色：${[...roles].join(', ')}）` : '';
  return `上段要点：${topicSample}${roleHint}`.slice(0, 220);
}

function getActiveSegmentAfterLastDivider(messages = [], explicitDividerId = '') {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { divider: null, segment: [] };
  }
  let dividerIdx = -1;
  if (explicitDividerId) {
    dividerIdx = messages.findIndex(
      (m) => m.id === explicitDividerId && (m.senderType ?? m.sender_type) === 'divider'
    );
  }
  if (dividerIdx === -1) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if ((messages[i].senderType ?? messages[i].sender_type) === 'divider') {
        dividerIdx = i;
        break;
      }
    }
  }
  const divider = dividerIdx >= 0 ? messages[dividerIdx] : null;
  const segment = messages
    .slice(dividerIdx + 1)
    .filter((m) => (m.senderType ?? m.sender_type) !== 'divider');
  return { divider, segment };
}

const RECALL_ARCHIVED_HISTORY_RE =
  /(?:(?:clear|清空|重置)(?:上下文)?(?:之前|前|后)|被(?:我)?(?:clear|清空|压缩|折叠)|折叠(?:起来)?的(?:内容|历史|消息|记录)|压缩(?:掉|前|之前|后)?的(?:内容|历史|消息|记录)|翻(?:一下|一翻|看)?(?:之前|历史|旧)|上一段(?:对话|话题|讨论|聊)|更早(?:之前)?(?:聊|说|讨论|的(?:消息|记录|对话))|之前(?:清空|折叠|压缩|聊过)的(?:内容|什么|方案|记录))/i;

const SESSION_META_INQUIRY_RE =
  /(?:几个会话|几个对话|多少个?(?:会话|对话)|哪些(?:会话|对话)|会话列表|所有会话|其他会话|归档.*(?:会话|对话)|有哪些频道|几个频道|多少个?频道|子代理列表|几个子代理)/i;

export function buildSessionMetadataAwarenessBlock(db, room, role, userContent = '') {
  if (!db?.db || !room || !room.id) return '';
  const kind = String(room.kind || 'channel').trim();
  const isDetailedInquiry = SESSION_META_INQUIRY_RE.test(String(userContent || ''));
  const isAssistant = kind === 'assistant' || room.id === ASSISTANT_ROOM_ID;
  const isDm = kind === 'dm';
  const isSubagent = kind === 'subagent';
  if (!isAssistant && !isDm && !isDetailedInquiry) return '';

  try {
    const roleId = String(role?.id || room.defaultRoleId || room.default_role_id || 'chief').trim();
    const roleName = isAssistant
      ? '小黑'
      : String(role?.name || roleId).trim();
    const parts = [];

    if (isAssistant || isDm) {
      const sessionGroupId =
        String(room.sessionGroupId || room.session_group_id || '').trim() ||
        (isAssistant ? ASSISTANT_ROOM_ID : `room-dm-${roleId}`);
      const rows = db.db
        .prepare(`
          SELECT
            r.id,
            r.name,
            r.archived,
            r.pinned,
            r.updated_at,
            (SELECT COUNT(*) FROM agent_chat_messages m WHERE m.room_id = r.id AND m.sender_type IN ('user', 'agent')) AS msg_count,
            (SELECT COUNT(*) FROM agent_chat_messages m WHERE m.room_id = r.id AND m.sender_type = 'agent' AND m.status IN ('running', 'queued')) AS running_count
          FROM agent_chat_rooms r
          WHERE r.kind IN ('assistant', 'dm') AND r.session_group_id = ?
          ORDER BY r.archived ASC, r.pinned DESC, r.updated_at DESC, r.rowid DESC
        `)
        .all(sessionGroupId);

      const activeList = rows.filter((r) => !Number(r.archived || 0));
      const archivedList = rows.filter((r) => Number(r.archived || 0) !== 0);
      const curRow = rows.find((r) => r.id === room.id);
      const curTitle = String(curRow?.name || room.name || '新对话').trim();
      const curArchived = Boolean(curRow ? Number(curRow.archived || 0) : room.archived);
      const maxActiveShow = isDetailedInquiry ? 12 : 6;
      const fmtItem = (r) => {
        const title = String(r.name || '新对话').trim().slice(0, 32);
        const tags = [];
        if (r.id === room.id) tags.push('当前');
        if (Number(r.running_count || 0) > 0) tags.push('运行中');
        tags.push(`${Number(r.msg_count || 0)}条消息`);
        return `「${title}」(${tags.join(' · ')})`;
      };

      const activeSummary = activeList.slice(0, maxActiveShow).map(fmtItem).join('、');
      const moreActive = activeList.length > maxActiveShow ? ` 等共 ${activeList.length} 个` : '';
      let line = `[本角色会话实况 · 仅元数据，各会话聊天上下文严格隔离] 当前角色「${roleName}（${roleId}）」共有 ${activeList.length} 个活跃会话、${archivedList.length} 个已归档会话；当前处于会话「${curTitle}」（${curArchived ? '已归档' : '活跃'}）。`;
      if (activeSummary) {
        line += `活跃会话：${activeSummary}${moreActive}。`;
      }
      if (archivedList.length > 0 && isDetailedInquiry) {
        const archSummary = archivedList.slice(0, 8).map(fmtItem).join('、');
        line += `已归档会话：${archSummary}${archivedList.length > 8 ? ` 等共 ${archivedList.length} 个` : ''}。`;
      }
      parts.push(line);

      // Child subagents under current session
      const subRows = db.db
        .prepare(`
          SELECT id, name, subagent_state
          FROM agent_chat_rooms
          WHERE parent_room_id = ? AND kind = 'subagent' AND archived = 0
          ORDER BY updated_at DESC
          LIMIT 8
        `)
        .all(room.id);
      if (subRows.length > 0) {
        parts.push(
          `当前会话下挂载 ${subRows.length} 个活跃子代理：${subRows
            .map((s) => `「${String(s.name || s.id).slice(0, 28)}」(${s.subagent_state || 'idle'})`)
            .join('、')}。`
        );
      }
    }

    if ((isAssistant || kind === 'channel' || isSubagent) && isDetailedInquiry) {
      const channelRows = db.db
        .prepare(`
          SELECT id, name, origin, archived
          FROM agent_chat_rooms
          WHERE kind = 'channel' AND archived = 0
          ORDER BY pinned DESC, updated_at DESC
          LIMIT 12
        `)
        .all();
      if (channelRows.length > 0) {
        parts.push(
          `[当前活跃 #频道 实况] 共 ${channelRows.length} 个活跃频道：${channelRows
            .map((c) => `#${String(c.name || c.id).slice(0, 28)}${c.origin === 'assistant_spawn' ? '(派生)' : ''}`)
            .join('、')}。`
        );
      }
    }

    return parts.join('\n');
  } catch {
    return '';
  }
}

export function buildArchivedHistoryRecallBlock({
  messages = [],
  explicitDividerId = '',
  compactedAfterMsgId = '',
  roleSummaryText = '',
  query = '',
  maxSegments = 3,
  maxChars = 1800,
} = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || !RECALL_ARCHIVED_HISTORY_RE.test(cleanQuery)) return null;
  const cleanCompactedId = String(compactedAfterMsgId || '').trim();
  const cleanRoleSummary = String(roleSummaryText || '').trim();
  if ((!Array.isArray(messages) || messages.length === 0) && !cleanRoleSummary) {
    return {
      hasArchived: false,
      segmentCount: 0,
      messageCount: 0,
      text: '[历史回溯检查] 本房间目前没有任何 `/clear` 折叠或压缩的早期历史段。',
    };
  }

  const safeMessages = Array.isArray(messages) ? messages : [];
  let latestDividerIdx = -1;
  if (explicitDividerId) {
    latestDividerIdx = safeMessages.findIndex(
      (m) => m.id === explicitDividerId && (m.senderType ?? m.sender_type) === 'divider'
    );
  }
  if (latestDividerIdx === -1) {
    for (let i = safeMessages.length - 1; i >= 0; i--) {
      if ((safeMessages[i].senderType ?? safeMessages[i].sender_type) === 'divider') {
        latestDividerIdx = i;
        break;
      }
    }
  }
  const compactedIdx = cleanCompactedId
    ? safeMessages.findIndex((m) => m && m.id === cleanCompactedId)
    : -1;

  if (latestDividerIdx <= 0 && compactedIdx < 0 && !cleanRoleSummary) {
    return {
      hasArchived: false,
      segmentCount: 0,
      messageCount: 0,
      text: '[历史回溯检查] 本房间目前没有任何 `/clear` 折叠或压缩的早期历史段。',
    };
  }

  // Partition pre-divider messages into archived segments bounded by divider rows
  const archivedSegments = [];
  if (latestDividerIdx > 0) {
    const preSlice = safeMessages.slice(0, latestDividerIdx + 1);
    let bucket = [];
    for (const m of preSlice) {
      const st = m.senderType ?? m.sender_type;
      if (st === 'divider') {
        const dMeta = m.meta ?? parseJsonSafe(m.meta_json, {}) ?? {};
        const dateLabel = String(dMeta?.dateLabel || dMeta?.dateKey || '').trim();
        const autoFoldLabel = dMeta?.autoFold && dateLabel ? `${dateLabel} 自动归档` : '';
        const label =
          String(dMeta?.label || dMeta?.title || autoFoldLabel || dMeta?.summary || m.content || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80) || '已折叠历史段';
        if (bucket.length > 0 || dMeta?.summary) {
          archivedSegments.push({
            dividerId: m.id,
            label,
            summary: String(dMeta?.summary || '').trim(),
            createdAt: m.createdAt ?? m.created_at ?? '',
            messages: bucket,
          });
        }
        bucket = [];
      } else if (st === 'user' || st === 'agent') {
        const txt = String(m.content || '').trim();
        if (txt && m.status !== 'cancelled' && m.status !== 'failed') {
          bucket.push(m);
        }
      }
    }
  }

  // Also include /compact archived segment in (latestDividerIdx, compactedIdx]
  if (compactedIdx > latestDividerIdx) {
    const compactedMsgs = [];
    for (let i = latestDividerIdx + 1; i <= compactedIdx; i++) {
      const m = safeMessages[i];
      if (!m) continue;
      const st = m.senderType ?? m.sender_type;
      if (st === 'user' || st === 'agent') {
        const txt = String(m.content || '').trim();
        if (txt && m.status !== 'cancelled' && m.status !== 'failed') {
          compactedMsgs.push(m);
        }
      }
    }
    if (compactedMsgs.length > 0 || cleanRoleSummary) {
      archivedSegments.push({
        dividerId: cleanCompactedId || 'compact',
        label: '已压缩归档段',
        summary: cleanRoleSummary,
        createdAt:
          compactedMsgs[compactedMsgs.length - 1]?.createdAt ??
          compactedMsgs[compactedMsgs.length - 1]?.created_at ??
          '',
        messages: compactedMsgs,
      });
    }
  } else if (archivedSegments.length === 0 && cleanRoleSummary) {
    archivedSegments.push({
      dividerId: cleanCompactedId || 'compact-summary',
      label: '已压缩归档段',
      summary: cleanRoleSummary,
      createdAt: '',
      messages: [],
    });
  }

  if (archivedSegments.length === 0) {
    return {
      hasArchived: false,
      segmentCount: 0,
      messageCount: 0,
      text: '[历史回溯检查] 本房间分割线之前没有可检索的有效历史消息。',
    };
  }

  const totalArchivedMsgs = archivedSegments.reduce((acc, seg) => acc + seg.messages.length, 0);
  const recentSegments = archivedSegments.slice(-Math.max(1, maxSegments));
  const queryTerms = extractMeaningfulTerms(cleanQuery);

  const lines = [
    `[按需回溯 · 本房间已折叠/压缩历史（共 ${archivedSegments.length} 段 / ${totalArchivedMsgs} 条消息，仅在用户主动追问时按需检索，平时不污染上下文）]`,
    '说明：默认执行 /clear 后系统会清空活跃上下文以防污染；本次已按用户要求回溯本房间折叠历史，请直接基于以下真实记录回答用户。',
  ];

  let charBudget = Math.max(400, maxChars - lines.join('\n').length);
  for (let i = recentSegments.length - 1; i >= 0; i--) {
    const seg = recentSegments[i];
    const segNum = archivedSegments.length - (recentSegments.length - 1 - i);
    const header = `--- 折叠段 #${segNum}「${seg.label}」（${seg.messages.length} 条消息）---`;
    const segLines = [header];
    if (seg.summary && seg.summary !== seg.label) {
      segLines.push(`摘要：${seg.summary.slice(0, 220)}`);
    }

    // Prefer keyword-matched turns if user asks about a specific topic, otherwise take latest 6 turns
    let picked = seg.messages.slice(-6);
    if (queryTerms.size > 0 && seg.messages.length > 6) {
      const scored = seg.messages.map((m, idx) => {
        const mTerms = extractMeaningfulTerms(String(m.content || ''));
        const ov = scoreTermOverlap(queryTerms, mTerms).weight;
        return { m, idx, score: ov };
      });
      const matched = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || b.idx - a.idx).slice(0, 4);
      if (matched.length > 0) {
        const pickIdxSet = new Set(matched.map((x) => x.idx));
        seg.messages.slice(-3).forEach((_, k) => pickIdxSet.add(seg.messages.length - 3 + k));
        picked = [...pickIdxSet].sort((a, b) => a - b).map((idx) => seg.messages[idx]).filter(Boolean);
      }
    }

    for (const m of picked) {
      const st = m.senderType ?? m.sender_type;
      const who = st === 'user' ? '用户' : String(m.senderName ?? m.sender_name ?? m.roleId ?? m.role_id ?? 'Agent');
      const snippet = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      segLines.push(`- [${who}]: ${snippet}`);
    }

    const block = segLines.join('\n');
    if (block.length <= charBudget) {
      lines.push(block);
      charBudget -= block.length + 1;
    } else if (charBudget > 120) {
      lines.push(block.slice(0, charBudget - 12) + '\n…（已截断）');
      charBudget = 0;
      break;
    } else {
      break;
    }
  }

  return {
    hasArchived: true,
    segmentCount: archivedSegments.length,
    messageCount: totalArchivedMsgs,
    text: lines.join('\n'),
  };
}

export function evaluateAutoDivider({
  messages = [],
  newContent = '',
  replyToMsgId = '',
  nowMs = Date.now(),
  idleSplitMinutes = 30,
  dividerMsgId = '',
  contextBudgetTokens = 12000,
  roles = BUILTIN_DSH_ROLES,
  roomKind = 'channel',
} = {}) {
  const cleanText = String(newContent || '').trim();
  const { segment } = getActiveSegmentAfterLastDivider(messages, dividerMsgId);

  // Guard 1: Pending approval card prevents auto-divider
  const hasPendingApproval = segment.some((m) => {
    const status = m.status;
    const approval = m.approval ?? parseJsonSafe(m.approval_json, null);
    return APPROVAL_STATUSES.has(status) || (approval && approval.state === 'pending');
  });
  if (hasPendingApproval) {
    return { shouldSplit: false, reason: 'pending_approval', summary: '', dividerText: '' };
  }

  // Guard 2: Explicit quote reply keeps thread continuity
  if (replyToMsgId && String(replyToMsgId).trim()) {
    return { shouldSplit: false, reason: 'reply_quote', summary: '', dividerText: '' };
  }

  // Find latest user message in active segment
  let lastUserMsg = null;
  for (let i = segment.length - 1; i >= 0; i--) {
    if ((segment[i].senderType ?? segment[i].sender_type) === 'user') {
      lastUserMsg = segment[i];
      break;
    }
  }
  if (!lastUserMsg) {
    return { shouldSplit: false, reason: 'first_message', summary: '', dividerText: '' };
  }

  const lastUserTs = Date.parse(lastUserMsg.createdAt ?? lastUserMsg.created_at ?? '');
  const elapsedMs = Number.isFinite(lastUserTs) ? Math.max(0, nowMs - lastUserTs) : 0;

  // Rule A: Idle silence >= idleSplitMinutes -> 0ms auto divider
  // Dot-style continuous resident assistant rooms (`roomKind === 'assistant'`) skip idle_timeout hard split;
  // expired days are folded chronologically by `runAssistantAutoFold`. `dm` & `channel` keep original behavior.
  const isAssistantRoom = String(roomKind || '').trim().toLowerCase() === 'assistant';
  const idleThresholdMs = Math.max(1, Number(idleSplitMinutes || 30)) * 60 * 1000;
  if (!isAssistantRoom && elapsedMs >= idleThresholdMs) {
    const elapsedMinutes = Math.round(elapsedMs / 60000);
    const summary = buildSegmentSummary(segment);
    return {
      shouldSplit: true,
      reason: 'idle_timeout',
      elapsedMinutes,
      summary,
      dividerText: `上下文管家已自动切分新话题（静默 ${elapsedMinutes} 分钟）`,
    };
  }

  // Guard 3: Short follow-up never splits
  if (SHORT_FOLLOWUP_RE.test(cleanText) || (elapsedMs < 2 * 60 * 1000 && cleanText.length <= 24)) {
    return { shouldSplit: false, reason: 'short_followup', summary: '', dividerText: '' };
  }

  // Multi-topic interleaving protection:
  // When room is recently active (< 15 min) AND segment tokens < 65% of budget, NEVER insert a destructive
  // global hard divider on domain switch — rely on soft affinity tiering in assembleRoomContext instead!
  const budgetTokens = clampInt(contextBudgetTokens, 12000, 20, 128000);
  const segmentTokens = estimateSegmentTokens(segment);
  const budgetHighWater = Math.max(16, Math.floor(budgetTokens * 0.65));
  const isBudgetHighPressure = segmentTokens >= budgetHighWater;
  const isRecentActive = elapsedMs < 15 * 60 * 1000;

  const prevCombined = segment
    .filter((m) => ['user', 'agent'].includes(m.senderType ?? m.sender_type))
    .slice(-8)
    .map((m) => String(m.content || ''))
    .join('\n');
  const prevDomains = extractTopicDomains(prevCombined);
  const newDomains = extractTopicDomains(cleanText);

  let hasDomainIntersection = false;
  if (prevDomains.size > 0 && newDomains.size > 0) {
    for (const d of newDomains) {
      if (prevDomains.has(d)) {
        hasDomainIntersection = true;
        break;
      }
    }
  }

  if (isRecentActive && !isBudgetHighPressure) {
    return {
      shouldSplit: false,
      reason:
        prevDomains.size > 0 && newDomains.size > 0 && !hasDomainIntersection
          ? 'interleaved_soft_isolation'
          : elapsedMs < 2 * 60 * 1000
            ? 'within_active_window'
            : 'same_context',
      summary: '',
      dividerText: '',
    };
  }

  // Rule B: Only insert domain_shift / topic_shift divider when budget is under high pressure (>= 65%)
  // AND domains are disjoint AND there is zero lexical/role overlap and no @already-active-role mention!
  if (isBudgetHighPressure && prevDomains.size > 0 && newDomains.size > 0 && !hasDomainIntersection) {
    const activeRoleIds = new Set(
      segment
        .filter((m) => (m.senderType ?? m.sender_type) === 'agent')
        .map((m) => m.roleId ?? m.role_id)
        .filter(Boolean)
    );
    const roleList = Array.isArray(roles) && roles.length > 0 ? roles : BUILTIN_DSH_ROLES;
    const mentionedRoleIds = extractExplicitMentions(cleanText, roleList);
    const mentionsActiveRole = mentionedRoleIds.some((id) => activeRoleIds.has(id));

    const prevTerms = extractMeaningfulTerms(prevCombined);
    const newTerms = extractMeaningfulTerms(cleanText);
    const lexicalOverlap = scoreTermOverlap(prevTerms, newTerms);

    let matchesActiveRoleKeywords = false;
    const lowerClean = cleanText.toLowerCase();
    for (const rId of activeRoleIds) {
      const rObj = roleList.find((r) => r.id === rId);
      if (!rObj || !Array.isArray(rObj.keywords)) continue;
      if (rObj.keywords.some((kw) => kw && lowerClean.includes(String(kw).toLowerCase()))) {
        matchesActiveRoleKeywords = true;
        break;
      }
    }

    if (!mentionsActiveRole && lexicalOverlap.count === 0 && !matchesActiveRoleKeywords) {
      const prevLabels = [...prevDomains].slice(0, 2).map(getDomainLabel);
      const newLabels = [...newDomains].slice(0, 2).map(getDomainLabel);
      const summary = buildSegmentSummary(segment);
      return {
        shouldSplit: true,
        reason: 'topic_shift',
        shiftKind: 'domain_shift',
        prevTopics: [...prevDomains],
        newTopics: [...newDomains],
        summary,
        dividerText: `上下文管家检测到高压预算下新领域话题切换（${prevLabels.join('/')} → ${newLabels.join('/')}）`,
      };
    }
  }

  return {
    shouldSplit: false,
    reason:
      prevDomains.size > 0 && newDomains.size > 0 && !hasDomainIntersection
        ? 'interleaved_soft_isolation'
        : 'same_context',
    summary: '',
    dividerText: '',
  };
}

// =============================================================================
// Domain Core 2: Cross-Divider Quote Retrieval + Topic/Role Affinity Tiering
// =============================================================================

function softTrimText(text, headChars = 90, tailChars = 90) {
  const str = String(text ?? '');
  if (str.length <= headChars + tailChars + 32) {
    return { text: str, trimmed: false };
  }
  const omitted = str.length - headChars - tailChars;
  return {
    text: `${str.slice(0, headChars)}\n...[soft-trimmed ${omitted} chars]...\n${str.slice(-tailChars)}`,
    trimmed: true,
  };
}

function retrieveQuoteAnchorPair(messages = [], replyToMsgId = '') {
  const cleanId = String(replyToMsgId || '').trim();
  if (!cleanId || !Array.isArray(messages) || messages.length === 0) {
    return [];
  }
  const quotedIdx = messages.findIndex((m) => m.id === cleanId);
  if (quotedIdx === -1) return [];
  const quoted = messages[quotedIdx];
  const quotedType = quoted.senderType ?? quoted.sender_type;
  const anchorPair = [];

  if (quotedType === 'agent') {
    const parentId = quoted.replyToMsgId ?? quoted.reply_to_msg_id ?? '';
    let parentMsg = parentId ? messages.find((m) => m.id === parentId) : null;
    if (!parentMsg && quotedIdx > 0) {
      const prev = messages[quotedIdx - 1];
      if ((prev.senderType ?? prev.sender_type) === 'user') {
        parentMsg = prev;
      }
    }
    if (parentMsg && parentMsg.id !== quoted.id) {
      anchorPair.push(parentMsg);
    }
    anchorPair.push(quoted);
  } else if (quotedType === 'user') {
    anchorPair.push(quoted);
    const pairedAgent = messages.find(
      (m, idx) =>
        idx > quotedIdx &&
        (m.senderType ?? m.sender_type) === 'agent' &&
        ((m.replyToMsgId ?? m.reply_to_msg_id) === quoted.id || idx === quotedIdx + 1)
    );
    if (pairedAgent) {
      anchorPair.push(pairedAgent);
    }
  } else {
    anchorPair.push(quoted);
  }

  return anchorPair;
}

export const PAGE_CONTEXT_ROLE_MAP = Object.freeze({
  pve: 'operator',
  'vps-sub': 'operator',
  mesh: 'operator',
  openlucky: 'guardian',
  logs: 'guardian',
  notes: 'office',
  homepage: 'chief',
  home: 'chief',
  'model-gateway': 'chief',
  'agent-usage': 'chief',
});

const PAGE_VIEW_LABELS = Object.freeze({
  pve: '虚拟机 PVE',
  openlucky: '反代与证书',
  'vps-sub': '订阅与规则',
  mesh: '组网 Mesh',
  logs: '异常与日志',
  homepage: 'Homepage 管理',
  home: '首页',
  notes: '随手记',
  'model-gateway': '模型网关与额度',
  'agent-usage': '模型与额度',
  'agent-schedules': '定时任务',
  'service-gateway': 'Service Gateway 免密网关',
  iconhub: 'IconHub 图标库',
  ledger: '往来账',
  'homelab-overview': '家庭网络中枢全域实况',
  homelab: '家庭网络中枢全域实况',
  'infra-overview': '家庭网络中枢全域实况',
  topology: '家庭网络中枢全域实况',
});

export function sanitizePageContext(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    const err = new Error('pageContext 必须为对象');
    err.statusCode = 400;
    throw err;
  }
  const view = String(raw.view ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 64)
    .toLowerCase();
  const label = String(raw.label ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 64);
  const enabled = raw.enabled === undefined ? true : parseBool(raw.enabled, true);
  if (!view && !label && raw.enabled === undefined) return null;
  return {
    view,
    label: label || PAGE_VIEW_LABELS[view] || view,
    enabled,
  };
}

function getRoleContextRow(db, roomId, roleId) {
  if (!db?.db || !roomId || !roleId) return null;
  try {
    return (
      db.db
        .prepare('SELECT * FROM agent_chat_role_contexts WHERE room_id = ? AND role_id = ?')
        .get(roomId, roleId) || null
    );
  } catch {
    return null;
  }
}

function getRoomRoleContextsMap(db, roomId) {
  const map = new Map();
  if (!db?.db || !roomId) return map;
  try {
    const rows = db.db
      .prepare('SELECT * FROM agent_chat_role_contexts WHERE room_id = ?')
      .all(roomId);
    for (const row of rows) {
      if (row?.role_id) map.set(row.role_id, row);
    }
  } catch {
    // Table may not be initialized in standalone pure-function tests
  }
  return map;
}

function upsertRoleContextRow(
  db,
  {
    roomId,
    roleId,
    compactedAfterMsgId = '',
    summaryText = '',
    compactCount = 0,
    savedTokensTotal = 0,
    updatedAt = nowIso(),
  }
) {
  if (!db?.db || !roomId || !roleId) return null;
  db.db
    .prepare(`
      INSERT INTO agent_chat_role_contexts (
        room_id, role_id, compacted_after_msg_id, summary_text,
        compact_count, saved_tokens_total, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(room_id, role_id) DO UPDATE SET
        compacted_after_msg_id = excluded.compacted_after_msg_id,
        summary_text = excluded.summary_text,
        compact_count = excluded.compact_count,
        saved_tokens_total = excluded.saved_tokens_total,
        updated_at = excluded.updated_at
    `)
    .run(
      roomId,
      roleId,
      String(compactedAfterMsgId || ''),
      String(summaryText || ''),
      toNonNegInt(compactCount),
      toNonNegInt(savedTokensTotal),
      updatedAt
    );
  return getRoleContextRow(db, roomId, roleId);
}

function getActiveSegmentForCut(messages = [], explicitDividerId = '', compactedAfterMsgId = '') {
  const { divider, segment: dividerSegment } = getActiveSegmentAfterLastDivider(
    messages,
    explicitDividerId
  );
  const dividerIdx = divider ? messages.findIndex((m) => m.id === divider.id) : -1;
  const cleanCompactedId = String(compactedAfterMsgId || '').trim();
  const compactedIdx = cleanCompactedId
    ? messages.findIndex((m) => m.id === cleanCompactedId)
    : -1;
  if (compactedIdx > dividerIdx) {
    return {
      divider,
      dividerIdx,
      compactedIdx,
      effectiveCutIdx: compactedIdx,
      compactedSupersedesDivider: true,
      segment: messages
        .slice(compactedIdx + 1)
        .filter((m) => (m.senderType ?? m.sender_type) !== 'divider'),
    };
  }
  return {
    divider,
    dividerIdx,
    compactedIdx,
    effectiveCutIdx: dividerIdx,
    compactedSupersedesDivider: false,
    segment: dividerSegment,
  };
}

function extractMessageUsageCacheStats(msg) {
  const usage =
    msg?.usage && typeof msg.usage === 'object'
      ? msg.usage
      : parseJsonSafe(msg?.usage_json, null);
  if (!usage || typeof usage !== 'object') {
    return { inputTokens: 0, cachedTokens: 0 };
  }
  const inputTokens = toNonNegInt(
    usage.inputTokens ??
      usage.prompt_tokens ??
      usage.input_tokens ??
      usage.cacheEligibleInputTokens
  );
  const rawCached = toNonNegInt(
    usage.cachedTokens ??
      usage.cacheReadTokens ??
      usage.cache_read_tokens ??
      usage.cache_read_input_tokens ??
      usage.prompt_tokens_details?.cached_tokens ??
      usage.input_tokens_details?.cached_tokens
  );
  const cachedTokens = inputTokens > 0 ? Math.min(inputTokens, rawCached) : rawCached;
  return { inputTokens, cachedTokens };
}

function estimateRoleSystemTokens(role, roleId, room = {}) {
  const roleName = resolveDisplaySenderName(role || { id: roleId, name: roleId }, room);
  const parts = [
    `[角色人设] ${roleName}(${roleId})`,
    role?.desc ? `简介：${role.desc}` : '',
    role?.definition ? `职责与规则：${role.definition}` : '',
    room?.name ? `频道：${room.name}` : '',
  ].filter(Boolean);
  return estimateTokens(parts.join('\n'));
}

function collectRoleRelatedMessages(segment = [], roleId = '', roleList = [], room = {}) {
  if (!Array.isArray(segment) || segment.length === 0 || !roleId) {
    return { relatedMessages: [], totalRoleTurns: 0 };
  }
  const turns = [];
  let currentTurn = null;
  for (const m of segment) {
    const sType = m.senderType ?? m.sender_type;
    if (sType === 'divider') continue;
    if (sType === 'user') {
      currentTurn = { userMsg: m, agentMsgs: [] };
      turns.push(currentTurn);
    } else if (sType === 'agent') {
      if (!currentTurn) {
        currentTurn = { userMsg: null, agentMsgs: [] };
        turns.push(currentTurn);
      }
      currentTurn.agentMsgs.push(m);
    }
  }

  const roomDefaultRoleId = String(room.defaultRoleId ?? room.default_role_id ?? '').trim();
  const roomLastActiveRoleId = String(room.lastActiveRoleId ?? room.last_active_role_id ?? '').trim();
  const isSoloRoom =
    (room.kind === 'dm' || room.kind === 'assistant' || room.kind === 'subagent') && roleId === roomDefaultRoleId;

  const matchedTurns = [];
  for (const turn of turns) {
    const { userMsg, agentMsgs } = turn;
    const agentMsgsForRole = agentMsgs.filter((m) => (m.roleId ?? m.role_id) === roleId);
    const mentionedInUser = userMsg
      ? extractExplicitMentions(userMsg.content, roleList).includes(roleId)
      : false;
    const userTargetedRole = userMsg ? (userMsg.roleId ?? userMsg.role_id) === roleId : false;

    if (agentMsgsForRole.length > 0) {
      const items = [];
      if (userMsg) items.push(userMsg);
      items.push(...agentMsgsForRole);
      matchedTurns.push(items);
    } else if (agentMsgs.length === 0 && userMsg) {
      if (
        mentionedInUser ||
        userTargetedRole ||
        isSoloRoom ||
        roleId === (roomLastActiveRoleId || roomDefaultRoleId)
      ) {
        matchedTurns.push([userMsg]);
      }
    } else if (mentionedInUser && userMsg) {
      matchedTurns.push([userMsg]);
    }
  }

  const totalRoleTurns = matchedTurns.length;
  const relatedMessages = [];
  for (let tIdx = 0; tIdx < totalRoleTurns; tIdx++) {
    const turnsFromEnd = Math.max(1, totalRoleTurns - tIdx);
    for (const m of matchedTurns[tIdx]) {
      relatedMessages.push({ msg: m, turnsFromEnd });
    }
  }
  return { relatedMessages, totalRoleTurns };
}

function estimateRoleToolTokens(relatedMessages = []) {
  let toolTokens = 0;
  for (const { msg, turnsFromEnd } of relatedMessages) {
    const rawTraces = Array.isArray(msg.traces) ? msg.traces : parseJsonSafe(msg.traces_json, []);
    for (let tIdx = 0; tIdx < rawTraces.length; tIdx++) {
      const tr = rawTraces[tIdx] || {};
      const traceId = tr.id || `${msg.id}-t${tIdx + 1}`;
      const toolName = tr.tool || tr.name || 'tool';
      const rawOutput = String(tr.output ?? tr.detail ?? tr.content ?? '');
      if (!rawOutput) continue;
      if (turnsFromEnd > 3) {
        toolTokens += estimateTokens(`[已调用 ${toolName}，详见 trace:${traceId}]`);
      } else if (turnsFromEnd >= 2) {
        toolTokens += estimateTokens(softTrimText(rawOutput, 90, 90).text);
      } else {
        toolTokens += estimateTokens(rawOutput);
      }
    }
  }
  return toolTokens;
}

function buildRoleCompactedSummary({
  existingSummary = '',
  relatedMessages = [],
  roleName = '',
  dialogueAndToolTokens = 0,
} = {}) {
  const userPoints = [];
  const agentConclusions = [];
  const toolNotes = [];
  const seenTools = new Set();

  for (const { msg } of relatedMessages) {
    const sType = msg.senderType ?? msg.sender_type;
    const cleanText = stripMentionsAndBoilerplate(msg.content || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (sType === 'user') {
      if (cleanText) userPoints.push(cleanText.slice(0, 64));
    } else if (sType === 'agent') {
      if (cleanText) agentConclusions.push(cleanText.slice(0, 96));
      const rawTraces = Array.isArray(msg.traces) ? msg.traces : parseJsonSafe(msg.traces_json, []);
      for (const tr of rawTraces) {
        const toolName = String(tr?.tool || tr?.name || '').trim();
        if (toolName && !seenTools.has(toolName)) {
          seenTools.add(toolName);
          const snippet = String(tr?.output ?? tr?.detail ?? '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 36);
          toolNotes.push(snippet ? `${toolName}(${snippet})` : toolName);
        }
      }
    }
  }

  const sections = [];
  const prevSummary = String(existingSummary || '').trim();
  if (prevSummary) {
    sections.push(`历史冻结：${truncateToTokens(prevSummary, 110)}`);
  }
  if (userPoints.length > 0) {
    sections.push(`诉求：${userPoints.slice(-2).join('；')}`);
  }
  if (agentConclusions.length > 0) {
    sections.push(`结论：${agentConclusions.slice(-1)[0]}`);
  }
  if (toolNotes.length > 0) {
    sections.push(`工具：${toolNotes.slice(-3).join('、')}`);
  }

  const rawSummary =
    sections.length > 0
      ? sections.join(' | ')
      : `${roleName || '角色'}已完成历史上下文归档`;

  // Hard cap <= 320 tokens, and ensure compacting a small/medium segment actually saves tokens
  const dynamicCap =
    !prevSummary && dialogueAndToolTokens > 0
      ? Math.min(320, Math.max(18, Math.floor(dialogueAndToolTokens * 0.45)))
      : 320;
  return truncateToTokens(rawSummary, dynamicCap);
}

export function computeRoleContexts({
  db = null,
  room = {},
  messages = [],
  roles = [],
  roleContextMap = null,
} = {}) {
  const budgetTokens = clampInt(
    room.contextBudgetTokens ?? room.context_budget_tokens,
    12000,
    200,
    128000
  );
  const explicitDividerId = room.dividerMsgId ?? room.divider_msg_id ?? '';
  const roleList = Array.isArray(roles) && roles.length > 0 ? roles : BUILTIN_DSH_ROLES;
  const roleById = new Map(roleList.map((r) => [r.id, r]));
  const ctxMap =
    roleContextMap instanceof Map ? roleContextMap : getRoomRoleContextsMap(db, room.id);

  // Gather candidate roleIds: room members + defaultRoleId + any role that spoke in this room
  const roleIdSet = new Set();
  const memberIds = Array.isArray(room.memberRoleIds)
    ? room.memberRoleIds
    : Array.isArray(room.members)
      ? room.members
      : [];
  for (const id of memberIds) {
    const clean = String(id || '').trim();
    if (clean) roleIdSet.add(clean);
  }
  const defaultRoleId = String(room.defaultRoleId ?? room.default_role_id ?? '').trim();
  if (defaultRoleId) roleIdSet.add(defaultRoleId);

  // Accumulate prompt cache & input token usage across the room and per role
  let totalInputTokens = 0;
  let totalCachedTokens = 0;
  const usageByRole = new Map();

  for (const m of Array.isArray(messages) ? messages : []) {
    const sType = m.senderType ?? m.sender_type;
    if (sType !== 'agent') continue;
    const rid = String(m.roleId ?? m.role_id ?? '').trim();
    if (rid) roleIdSet.add(rid);
    const { inputTokens, cachedTokens } = extractMessageUsageCacheStats(m);
    if (inputTokens > 0 || cachedTokens > 0) {
      totalInputTokens += inputTokens;
      totalCachedTokens += cachedTokens;
      if (rid) {
        const prev = usageByRole.get(rid) || { inputTokens: 0, cachedTokens: 0 };
        prev.inputTokens += inputTokens;
        prev.cachedTokens += cachedTokens;
        usageByRole.set(rid, prev);
      }
    }
  }

  const roleContexts = [];
  for (const roleId of roleIdSet) {
    const roleObj = roleById.get(roleId) || BUILTIN_DSH_ROLES.find((r) => r.id === roleId) || null;
    const roleName = resolveDisplaySenderName(roleObj || { id: roleId, name: roleId }, room);
    const avatar = roleObj?.avatar || '';
    const ctxRow = ctxMap.get(roleId) || null;
    const compactedAfterMsgId = String(
      ctxRow?.compacted_after_msg_id ?? ctxRow?.compactedAfterMsgId ?? ''
    ).trim();
    const summaryText = String(ctxRow?.summary_text ?? ctxRow?.summaryText ?? '').trim();
    const compactCount = toNonNegInt(ctxRow?.compact_count ?? ctxRow?.compactCount);
    const savedTokensTotal = toNonNegInt(
      ctxRow?.saved_tokens_total ?? ctxRow?.savedTokensTotal
    );
    const lastCompactedAt =
      compactCount > 0 ? String(ctxRow?.updated_at ?? ctxRow?.updatedAt ?? '') : '';

    const { segment } = getActiveSegmentForCut(messages, explicitDividerId, compactedAfterMsgId);
    const { relatedMessages } = collectRoleRelatedMessages(segment, roleId, roleList, room);

    const systemTokens = estimateRoleSystemTokens(roleObj, roleId, room);
    const summaryTokens = summaryText ? estimateTokens(summaryText) : 0;
    let dialogueTokens = 0;
    for (const { msg } of relatedMessages) {
      dialogueTokens += estimateTokens(msg.content || '');
    }
    const toolTokens = estimateRoleToolTokens(relatedMessages);
    const usedTokens = systemTokens + summaryTokens + dialogueTokens + toolTokens;
    const pct =
      budgetTokens > 0 ? Math.min(100, Math.round((usedTokens / budgetTokens) * 100)) : 0;
    const activeMessageCount = relatedMessages.length;
    const canCompact = activeMessageCount > 0 || toolTokens > 0;

    const roleUsage = usageByRole.get(roleId) || { inputTokens: 0, cachedTokens: 0 };
    const roleCacheHitRate =
      roleUsage.inputTokens > 0
        ? Math.min(100, Math.round((roleUsage.cachedTokens / roleUsage.inputTokens) * 100))
        : null;

    roleContexts.push({
      roleId,
      roleName,
      avatar,
      usedTokens,
      budgetTokens,
      pct,
      systemTokens,
      summaryTokens,
      dialogueTokens,
      toolTokens,
      activeMessageCount,
      canCompact,
      compactCount,
      savedTokensTotal,
      lastCompactedAt,
      summaryExcerpt: summaryText.slice(0, 100),
      cachedTokens: roleUsage.cachedTokens,
      inputTokens: roleUsage.inputTokens,
      cacheHitRate: roleCacheHitRate,
    });
  }

  roleContexts.sort(
    (a, b) =>
      b.usedTokens - a.usedTokens ||
      b.activeMessageCount - a.activeMessageCount ||
      a.roleId.localeCompare(b.roleId)
  );

  const cacheHitRate =
    totalInputTokens > 0
      ? Math.min(100, Math.round((totalCachedTokens / totalInputTokens) * 100))
      : null;

  return {
    cacheHitRate,
    cachedTokens: totalCachedTokens,
    inputTokens: totalInputTokens,
    roleContexts,
  };
}

function enrichContextStatsWithRoles(contextStats, { db, room, messages, roles }) {
  const roleMetrics = computeRoleContexts({ db, room, messages, roles });
  return {
    ...contextStats,
    cacheHitRate: roleMetrics.cacheHitRate,
    cachedTokens: roleMetrics.cachedTokens,
    inputTokens: roleMetrics.inputTokens,
    roleContexts: roleMetrics.roleContexts,
  };
}

export function assembleRoomContext({
  room = {},
  messages = [],
  roles = [],
  targetRoleId = '',
  roleContextRow = null,
  currentQuery = '',
  replyToMsgId = '',
  replyToMessageIds = [],
  pageContext = null,
  pageSnapshotText = '',
  proactiveBrainText = '',
  routeMode = '',
  nowMs = Date.now(),
} = {}) {
  const budgetTokens = clampInt(
    room.contextBudgetTokens ?? room.context_budget_tokens,
    12000,
    200,
    128000
  );
  const continuousWindowSec = clampInt(
    room.continuousWindowSec ?? room.continuous_window_sec,
    180,
    10,
    3600
  );
  const defaultRoleId = room.defaultRoleId ?? room.default_role_id ?? 'developer';
  const explicitDividerId = room.dividerMsgId ?? room.divider_msg_id ?? '';
  const compactedAfterMsgId = String(
    roleContextRow?.compacted_after_msg_id ?? roleContextRow?.compactedAfterMsgId ?? ''
  ).trim();
  const roleSummaryRaw = String(
    roleContextRow?.summary_text ?? roleContextRow?.summaryText ?? ''
  ).trim();
  const roleList = Array.isArray(roles) && roles.length > 0 ? roles : BUILTIN_DSH_ROLES;
  const roleById = new Map(roleList.map((r) => [r.id, r]));

  const { divider, segment, compactedSupersedesDivider } = getActiveSegmentForCut(
    messages,
    explicitDividerId,
    compactedAfterMsgId
  );
  const segmentIdSet = new Set(segment.map((m) => m.id));

  // Auto-detect latest user message context when caller did not pass explicit parameters
  let latestUserInSegment = null;
  for (let i = segment.length - 1; i >= 0; i--) {
    if ((segment[i].senderType ?? segment[i].sender_type) === 'user') {
      latestUserInSegment = segment[i];
      break;
    }
  }

  const effectiveReplyToIds = (() => {
    const out = [];
    const seen = new Set();
    const pushId = (val) => {
      const s = String(val || '').trim();
      if (!s || seen.has(s)) return;
      seen.add(s);
      out.push(s);
    };
    if (Array.isArray(replyToMessageIds) && replyToMessageIds.length > 0) {
      for (const id of replyToMessageIds) pushId(id);
    }
    if (out.length === 0 && replyToMsgId) {
      pushId(replyToMsgId);
    }
    if (out.length === 0 && segment.at(-1) === latestUserInSegment && latestUserInSegment) {
      const latestMeta =
        latestUserInSegment.meta && typeof latestUserInSegment.meta === 'object'
          ? latestUserInSegment.meta
          : parseJsonSafe(latestUserInSegment.meta_json, {});
      const latestIds = Array.isArray(latestUserInSegment.replyToMessageIds)
        ? latestUserInSegment.replyToMessageIds
        : Array.isArray(latestMeta?.replyToMessageIds)
          ? latestMeta.replyToMessageIds
          : [];
      for (const id of latestIds) pushId(id);
      if (out.length === 0) {
        pushId(latestUserInSegment?.replyToMsgId ?? latestUserInSegment?.reply_to_msg_id ?? '');
      }
    }
    return out.slice(0, 10);
  })();

  const effectiveReplyToId = effectiveReplyToIds[0] || '';

  const distinctSpecialistRoles = new Set(
    segment
      .filter((m) => (m.senderType ?? m.sender_type) === 'agent')
      .map((m) => m.roleId ?? m.role_id)
      .filter((id) => id && id !== 'chief')
  );

  const effectiveTargetRoleId = String(
    targetRoleId ||
      (distinctSpecialistRoles.size >= 2
        ? room.lastActiveRoleId ?? room.last_active_role_id ?? ''
        : '')
  ).trim();

  const effectiveQuery = String(
    currentQuery || (latestUserInSegment ? latestUserInSegment.content || '' : '')
  ).trim();
  const queryTerms = extractMeaningfulTerms(effectiveQuery);

  // Assign turn index (each user message starts a new turn; turnsFromEnd=1 is latest turn)
  const turnIndices = [];
  let currentTurn = 0;
  for (const m of segment) {
    const senderType = m.senderType ?? m.sender_type;
    if (senderType === 'user' || currentTurn === 0) {
      currentTurn++;
    }
    turnIndices.push(currentTurn);
  }
  const totalTurns = currentTurn;

  let softTrimmed = 0;
  let hardCleared = 0;

  // Apply OpenClaw two-stage pruning to traces
  const prunedSegment = segment.map((m, idx) => {
    const turnsFromEnd = Math.max(1, totalTurns - turnIndices[idx] + 1);
    const rawTraces = Array.isArray(m.traces)
      ? m.traces
      : parseJsonSafe(m.traces_json, []);
    const prunedTraces = [];

    for (let tIdx = 0; tIdx < rawTraces.length; tIdx++) {
      const tr = rawTraces[tIdx] || {};
      // Hermes persistent_session `row()` principle: drop pure transport/lifecycle noise from prompt history
      if (isLifecycleOnlyTraceEntry(tr)) continue;
      const traceId = tr.id || `${m.id}-t${tIdx + 1}`;
      const toolName = tr.tool || tr.name || 'tool';
      const rawOutput = String(tr.output ?? tr.detail ?? tr.content ?? '');

      if (turnsFromEnd > 3) {
        hardCleared++;
        prunedTraces.push({
          ...tr,
          id: traceId,
          tool: toolName,
          pruned: 'hard_clear',
          output: `[已调用 ${toolName}，详见 trace:${traceId}]`,
        });
      } else if (turnsFromEnd >= 2) {
        const trimmed = softTrimText(rawOutput, 90, 90);
        if (trimmed.trimmed) {
          softTrimmed++;
        }
        prunedTraces.push({
          ...tr,
          id: traceId,
          tool: toolName,
          pruned: trimmed.trimmed ? 'soft_trim' : 'none',
          output: trimmed.text,
        });
      } else {
        prunedTraces.push({
          ...tr,
          id: traceId,
          tool: toolName,
          pruned: 'none',
          output: rawOutput,
        });
      }
    }

    return {
      id: m.id,
      senderType: m.senderType ?? m.sender_type,
      senderName: m.senderName ?? m.sender_name ?? m.roleId ?? m.role_id ?? '',
      roleId: m.roleId ?? m.role_id ?? '',
      subagentSeq: Number(m.subagentSeq ?? m.subagent_seq ?? 1),
      content: String(m.content || ''),
      status: m.status || 'completed',
      replyToMsgId: m.replyToMsgId ?? m.reply_to_msg_id ?? '',
      replyQuote: m.replyQuote ?? parseJsonSafe(m.reply_quote_json, null),
      traces: prunedTraces,
      createdAt: m.createdAt ?? m.created_at ?? '',
      turnIndex: turnIndices[idx],
      turnsFromEnd,
    };
  });

  // Layer 1: System / room / active roles header (strictly scoped to roles visible in this room)
  const roomKindForHeader = String(room.kind ?? 'channel').trim().toLowerCase();
  const isAssistantRoomHeader = roomKindForHeader === 'assistant' || room.id === ASSISTANT_ROOM_ID;
  const isDmRoomHeader = roomKindForHeader === 'dm' || roomKindForHeader === 'subagent';
  let visibleHeaderRoles = [];
  if (isDmRoomHeader) {
    const dmRid = String(
      room.defaultRoleId ?? room.default_role_id ?? (room.memberRoleIds ?? room.member_role_ids)?.[0] ?? ''
    ).trim();
    const dmRole = roleList.find((r) => r.id === dmRid && r.enabled !== false);
    visibleHeaderRoles = dmRole ? [dmRole] : [];
  } else if (isAssistantRoomHeader) {
    const chiefRole = roleList.find((r) => r.id === 'chief' && r.enabled !== false);
    visibleHeaderRoles = chiefRole ? [chiefRole] : [];
  } else {
    const rawMembersHeader = room.memberRoleIds ?? room.member_role_ids;
    if (rawMembersHeader === null || rawMembersHeader === undefined) {
      visibleHeaderRoles = roleList.filter((r) => r.enabled !== false);
    } else {
      const visibleSet = new Set(
        (Array.isArray(rawMembersHeader) ? rawMembersHeader : [])
          .map((id) => String(id || '').trim())
          .filter(Boolean)
      );
      visibleHeaderRoles = roleList.filter((r) => r.enabled !== false && visibleSet.has(r.id));
    }
  }
  const enabledRoleNames = visibleHeaderRoles
    .map((r) => `${r.name}(${r.id})`)
    .slice(0, 12)
    .join('、');
  const layer1Text = truncateToTokens(
    `[系统上下文] 房间：${room.name || DEFAULT_ROOM_ID}；默认角色：${defaultRoleId}${effectiveTargetRoleId ? `；当前主责角色：${effectiveTargetRoleId}` : ''}${enabledRoleNames ? `；可用角色：${enabledRoleNames}` : ''}`,
    Math.max(40, Math.floor(budgetTokens * 0.15))
  );
  let usedTokens = estimateTokens(layer1Text);

  // Layer 1c: Group-Chat Reality Awareness for multi-member #channel rooms
  let groupAwarenessText = '';
  if (room?.kind === 'channel' && !isAssistantRoomHeader && !isDmRoomHeader && visibleHeaderRoles.length > 1) {
    const channelMemberNames = visibleHeaderRoles.map((r) => r.name || r.id);
    const awarenessLines = [
      `[群聊真实认知] 本频道当前共有 ${channelMemberNames.length} 位在线成员（${channelMemberNames.join('、')}），全员均在线待命，由群管家按话题分批安排发言。严禁编造“这里只有我在线”“其他人在潜水/离线”等与事实不符的话术！`,
    ];
    if (GROUP_SOCIAL_ROUTE_MODES.has(String(routeMode || ''))) {
      awarenessLines.push(
        '当前为多人频道群聊招呼/集体互动，请以你的角色身份用 1~2 句自然简短的话回应即可（不堆砌长文、不编造工具调用）；如你是群管家，简短欢迎并介绍一下在场团队即可。'
      );
    }
    const candidateAwareness = truncateToTokens(
      awarenessLines.join('\n'),
      Math.max(80, Math.floor(budgetTokens * 0.14))
    );
    const awarenessTok = estimateTokens(candidateAwareness);
    if (usedTokens + awarenessTok <= budgetTokens) {
      groupAwarenessText = candidateAwareness;
      usedTokens += awarenessTok;
    }
  }

  // Layer 1s: Role-bound Skills (auto-injected when targetRole has enabled skills)
  let roleSkillsText = '';
  const activeRoleForSkills = roleById.get(effectiveTargetRoleId || defaultRoleId) || null;
  const boundRoleSkills = Array.isArray(activeRoleForSkills?.skills)
    ? activeRoleForSkills.skills.filter((sk) => sk && sk.enabled !== false && (sk.instruction || sk.description || sk.name))
    : [];
  if (boundRoleSkills.length > 0) {
    const skillLines = boundRoleSkills.slice(0, 10).map((sk, idx) => {
      const head = `${idx + 1}. ${sk.name}${sk.command ? ` (${sk.command})` : ''}${sk.description ? ` — ${sk.description}` : ''}`;
      const body = String(sk.instruction || '').trim();
      return body ? `${head}\n   指令：${body}` : head;
    });
    const candidateSkills = truncateToTokens(
      `[角色已装配技能 Skills — 无需用户手动触发，命中场景时自主遵循]\n${skillLines.join('\n')}`,
      Math.max(80, Math.floor(budgetTokens * 0.2))
    );
    const skillTok = estimateTokens(candidateSkills);
    if (usedTokens + skillTok <= budgetTokens) {
      roleSkillsText = candidateSkills;
      usedTokens += skillTok;
    }
  }

  let brainContextText = '';
  if (typeof proactiveBrainText === 'string' && proactiveBrainText.trim()) {
    const candidateBrain = truncateToTokens(
      proactiveBrainText.trim(),
      Math.max(120, Math.floor(budgetTokens * 0.16))
    );
    const brainTok = estimateTokens(candidateBrain);
    if (usedTokens + brainTok <= budgetTokens) {
      brainContextText = candidateBrain;
      usedTokens += brainTok;
    }
  }

  const skipPageContextForChitchat =
    isCasualGreetingOrChitchat(currentQuery) ||
    GROUP_SOCIAL_ROUTE_MODES.has(String(routeMode || ''));

  // Layer 1m: Compact Kuro Hub System Architecture Manifest (skipped for casual/social fast chat)
  let systemManifestText = '';
  if (!skipPageContextForChitchat && budgetTokens >= 400) {
    const candidateManifest = truncateToTokens(
      KURO_HUB_SYSTEM_MANIFEST,
      Math.max(120, Math.floor(budgetTokens * 0.14))
    );
    const manifestTok = estimateTokens(candidateManifest);
    if (usedTokens + manifestTok <= budgetTokens) {
      systemManifestText = candidateManifest;
      usedTokens += manifestTok;
    }
  }

  // Layer 1f: Concise Markdown reply formatting guidance (skipped for casual/social fast chat & tight budgets)
  let replyFormatText = '';
  if (!skipPageContextForChitchat && budgetTokens >= 400) {
    const candidateFormat = truncateToTokens(
      REPLY_MARKDOWN_FORMAT_PROMPT,
      Math.max(120, Math.floor(budgetTokens * 0.1))
    );
    const formatTok = estimateTokens(candidateFormat);
    if (usedTokens + formatTok <= budgetTokens) {
      replyFormatText = candidateFormat;
      usedTokens += formatTok;
    }
  }

  // Layer 1g: Generative UI declarative rendering specification (injected ONLY when visual/structured output is warranted)
  let genUiPromptText = '';
  if (!skipPageContextForChitchat && shouldInjectGenUiPrompt(currentQuery) && budgetTokens >= 800) {
    const candidateGenUi = truncateToTokens(
      GEN_UI_SYSTEM_PROMPT,
      Math.max(520, Math.floor(budgetTokens * 0.16))
    );
    const genUiTok = estimateTokens(candidateGenUi);
    if (usedTokens + genUiTok <= budgetTokens) {
      genUiPromptText = candidateGenUi;
      usedTokens += genUiTok;
    }
  }

  // Layer 1a: Active Page Context Snapshot (when Copilot pageContext is enabled & not casual chitchat)
  let pageContextText = '';
  const activePageCtx =
    !skipPageContextForChitchat &&
    pageContext &&
    typeof pageContext === 'object' &&
    pageContext.enabled !== false &&
    pageContext.view
      ? pageContext
      : null;
  if (activePageCtx) {
    const viewLabel = activePageCtx.label || PAGE_VIEW_LABELS[activePageCtx.view] || activePageCtx.view;
    const rawPageBlock = `[当前页面实时上下文 · ${viewLabel} (${activePageCtx.view})]\n${
      String(pageSnapshotText || '').trim() || `用户正在浏览「${viewLabel}」页面`
    }`;
    const candidatePageText = truncateToTokens(
      rawPageBlock,
      Math.max(45, Math.floor(budgetTokens * 0.22))
    );
    const pageTok = estimateTokens(candidatePageText);
    if (usedTokens + pageTok <= budgetTokens) {
      pageContextText = candidatePageText;
      usedTokens += pageTok;
    }
  }

  // Layer 1b: High-priority Quote Anchor Context (supports single & multi-quote, retrieves across dividers!)
  const allMsgById = new Map(messages.map((m) => [m.id, m]));
  const explicitQuotedMsgs = effectiveReplyToIds.map((id) => allMsgById.get(id)).filter(Boolean);
  const anchorPair =
    effectiveReplyToIds.length === 1
      ? retrieveQuoteAnchorPair(messages, effectiveReplyToId)
      : explicitQuotedMsgs;
  const quoteChainIds = new Set([...explicitQuotedMsgs.map((m) => m.id), ...anchorPair.map((m) => m.id)]);
  const crossDividerQuoteLoaded = [...quoteChainIds].some((id) => !segmentIdSet.has(id));
  const hasExplicitQuote =
    Boolean(replyToMsgId) ||
    (Array.isArray(replyToMessageIds) && replyToMessageIds.length > 0) ||
    effectiveReplyToIds.length > 1;
  let quoteAnchorText = '';
  if ((explicitQuotedMsgs.length > 0 || anchorPair.length > 0) && (crossDividerQuoteLoaded || hasExplicitQuote)) {
    const getSpeakerLabel = (m) => {
      const mType = m.senderType ?? m.sender_type;
      const mRole = m.roleId ?? m.role_id ?? '';
      return mType === 'user'
        ? String(m.senderName || m.sender_name || '用户').trim() || '用户'
        : String(m.senderName ?? m.sender_name ?? roleById.get(mRole)?.name ?? (mRole || 'Agent')).trim();
    };
    const anchorLines = [];
    if (explicitQuotedMsgs.length > 0) {
      explicitQuotedMsgs.forEach((m, idx) => {
        anchorLines.push(`【用户引用的第 ${idx + 1} 条消息（${getSpeakerLabel(m)}）】${String(m.content || '').trim()}`);
      });
      const explicitSet = new Set(explicitQuotedMsgs.map((m) => m.id));
      for (const m of anchorPair) {
        if (!explicitSet.has(m.id)) {
          anchorLines.push(`- [${getSpeakerLabel(m)}]: ${String(m.content || '').trim()}`);
        }
      }
    } else {
      for (const m of anchorPair) {
        anchorLines.push(`- [${getSpeakerLabel(m)}]: ${String(m.content || '').trim()}`);
      }
    }
    const candidateAnchor = truncateToTokens(
      `[引用锚点上下文]${crossDividerQuoteLoaded ? '（已跨分割线精准回捞历史消息）' : ''}\n${anchorLines.join('\n')}`,
      Math.max(80, Math.floor(budgetTokens * 0.28))
    );
    const anchorTok = estimateTokens(candidateAnchor);
    if (usedTokens + anchorTok <= budgetTokens) {
      quoteAnchorText = candidateAnchor;
      usedTokens += anchorTok;
    }
  }

  // Layer 2: Divider summary + per-role frozen summary (if present)
  const dividerMeta = divider ? (divider.meta ?? parseJsonSafe(divider.meta_json, {})) : {};
  const dividerSummaryRaw = divider
    ? dividerMeta?.summary || divider.content || ''
    : '';
  const layer2Parts = [];
  if (dividerSummaryRaw && (!roleSummaryRaw || !compactedSupersedesDivider)) {
    layer2Parts.push(`[话题分界摘要] ${dividerSummaryRaw}`);
  }
  if (roleSummaryRaw) {
    layer2Parts.push(`[角色冻结摘要] ${roleSummaryRaw}`);
  }
  const archivedRecallInContext = buildArchivedHistoryRecallBlock({
    messages,
    explicitDividerId: room.dividerMsgId ?? room.divider_msg_id ?? '',
    compactedAfterMsgId,
    roleSummaryText: roleSummaryRaw,
    query: effectiveQuery,
    maxSegments: 3,
    maxChars: 1600,
  });
  if (archivedRecallInContext?.text) {
    layer2Parts.push(archivedRecallInContext.text);
  }
  const layer2Text = layer2Parts.length > 0
    ? truncateToTokens(
        layer2Parts.join('\n'),
        Math.max(
          archivedRecallInContext?.hasArchived ? 480 : roleSummaryRaw ? 60 : 30,
          Math.floor(budgetTokens * (archivedRecallInContext?.hasArchived ? 0.35 : roleSummaryRaw ? 0.16 : 0.12))
        )
      )
    : '';
  if (layer2Text && usedTokens + estimateTokens(layer2Text) <= budgetTokens) {
    usedTokens += estimateTokens(layer2Text);
  }

  // Group prunedSegment by turnIndex for Multi-Topic / Role Affinity Tiering
  const turnsMap = new Map();
  for (const item of prunedSegment) {
    const list = turnsMap.get(item.turnIndex) || [];
    list.push(item);
    turnsMap.set(item.turnIndex, list);
  }

  const formatMsgBlock = (item) => {
    const label =
      item.senderType === 'user'
        ? '用户'
        : `${item.senderName || item.roleId || 'Agent'}${item.subagentSeq > 1 ? `#${item.subagentSeq}` : ''}`;
    const parts = [`[${label}] ${item.content}`];
    if (item.replyQuote?.excerpt) {
      parts.push(`  > 引用 ${item.replyQuote.sender || ''}: ${item.replyQuote.excerpt}`);
    }
    for (const tr of item.traces) {
      if (tr.output) {
        parts.push(`  [trace:${tr.tool}] ${tr.output}`);
      }
    }
    return parts.join('\n');
  };

  let highAffinityCount = 0;
  let compressedSideTurns = 0;
  let compressedSideMessages = 0;

  const packUnits = [];
  for (const [tIdx, turnItems] of turnsMap.entries()) {
    const isLatestPendingTurn =
      tIdx === totalTurns &&
      turnItems.length === 1 &&
      turnItems[0].senderType === 'user';

    const agentItems = turnItems.filter((x) => x.senderType === 'agent');
    const userItem = turnItems.find((x) => x.senderType === 'user') || null;
    const turnRoleIds = agentItems.map((x) => x.roleId).filter(Boolean);
    const mentionedInTurn = userItem ? extractExplicitMentions(userItem.content, roleList) : [];

    let isHighAffinity = true;
    if (
      effectiveTargetRoleId &&
      effectiveTargetRoleId !== 'chief' &&
      !isLatestPendingTurn &&
      agentItems.length > 0
    ) {
      const hasTargetRole =
        turnRoleIds.includes(effectiveTargetRoleId) ||
        mentionedInTurn.includes(effectiveTargetRoleId) ||
        userItem?.roleId === effectiveTargetRoleId;
      const onlySteward = turnRoleIds.length > 0 && turnRoleIds.every((id) => id === 'chief');
      const inQuoteChain = turnItems.some(
        (x) => quoteChainIds.has(x.id) || (x.replyToMsgId && quoteChainIds.has(x.replyToMsgId))
      );

      if (!hasTargetRole && !onlySteward && !inQuoteChain) {
        const turnCombined = turnItems.map((x) => x.content).join('\n');
        const turnTerms = extractMeaningfulTerms(turnCombined);
        const overlap = scoreTermOverlap(queryTerms, turnTerms);
        // Unrelated side topic: directed to another non-steward specialist role AND lacks significant lexical overlap
        if (overlap.weight < 2) {
          isHighAffinity = false;
        }
      }
    }

    if (isHighAffinity) {
      for (const item of turnItems) {
        highAffinityCount += 1;
        packUnits.push({
          kind: 'full',
          block: formatMsgBlock(item),
          items: [{ ...item, affinityTier: 'high' }],
        });
      }
    } else {
      compressedSideTurns += 1;
      compressedSideMessages += turnItems.length;
      const sideRoleId = turnRoleIds.find((id) => id !== 'chief') || turnRoleIds[0] || 'agent';
      const sideRoleName =
        roleById.get(sideRoleId)?.name || agentItems[0]?.senderName || sideRoleId;
      const uClean = stripLeadingMentions(userItem?.content || '').replace(/\s+/g, ' ').trim();
      const aClean = stripMentionsAndBoilerplate(agentItems[0]?.content || '')
        .replace(/\s+/g, ' ')
        .trim();
      const combinedSummary = aClean ? `${uClean.slice(0, 64)} → ${aClean.slice(0, 64)}` : uClean;
      const clipped =
        combinedSummary.length > 120
          ? `${combinedSummary.slice(0, 120)}...`
          : combinedSummary;
      const summaryLine = `[旁支话题摘要 · @${sideRoleName}]: ${clipped}`;
      packUnits.push({
        kind: 'side_summary',
        block: summaryLine,
        items: turnItems.map((it) => ({
          ...it,
          traces: [],
          affinityTier: 'side_summary',
          compressedSummary: summaryLine,
        })),
      });
    }
  }

  // Layer 3: Greedily pack units from newest to oldest within remaining token budget
  const selectedBlocks = [];
  const selectedMessages = [];
  let droppedMessages = 0;

  for (let i = packUnits.length - 1; i >= 0; i--) {
    const unit = packUnits[i];
    const remaining = budgetTokens - usedTokens;
    if (remaining <= 0) {
      droppedMessages += unit.items.length;
      continue;
    }
    const blockTokens = estimateTokens(unit.block);
    if (blockTokens <= remaining) {
      usedTokens += blockTokens;
      selectedBlocks.unshift(unit.block);
      selectedMessages.unshift(...unit.items);
    } else if (selectedMessages.length === 0 && remaining >= 16) {
      const truncatedBlock = truncateToTokens(unit.block, remaining);
      usedTokens += estimateTokens(truncatedBlock);
      selectedBlocks.unshift(truncatedBlock);
      const lastItem = unit.items[unit.items.length - 1];
      selectedMessages.unshift({
        ...lastItem,
        content: truncateToTokens(lastItem.content, Math.max(8, remaining - 8)),
        truncatedByBudget: true,
      });
      if (unit.items.length > 1) {
        droppedMessages += unit.items.length - 1;
      }
    } else {
      droppedMessages += unit.items.length;
    }
  }

  // Layer 4: Folding notice if older messages were dropped by budget
  let layer4Text = '';
  if (droppedMessages > 0) {
    const notice = `[上下文硬控提示] 已按 Token 预算折叠 ${droppedMessages} 条更早消息`;
    const noticeTokens = estimateTokens(notice);
    if (usedTokens + noticeTokens <= budgetTokens) {
      layer4Text = notice;
      usedTokens += noticeTokens;
    }
  }

  // Calculate continuous reply window remaining seconds
  let lastUserTs = Date.parse(room.lastUserMsgAt ?? room.last_user_msg_at ?? '');
  if (!Number.isFinite(lastUserTs)) {
    for (let i = segment.length - 1; i >= 0; i--) {
      if ((segment[i].senderType ?? segment[i].sender_type) === 'user') {
        lastUserTs = Date.parse(segment[i].createdAt ?? segment[i].created_at ?? '');
        break;
      }
    }
  }
  const continuousRemainingSec = Number.isFinite(lastUserTs)
    ? Math.max(0, Math.ceil((lastUserTs + continuousWindowSec * 1000 - nowMs) / 1000))
    : 0;

  const promptSections = [
    layer1Text,
    systemManifestText,
    replyFormatText,
    groupAwarenessText,
    roleSkillsText,
    brainContextText,
    genUiPromptText,
    pageContextText,
    quoteAnchorText,
    layer2Text,
    layer4Text,
    ...selectedBlocks,
  ].filter(Boolean);
  const promptContext = promptSections.join('\n\n');

  const finalUsedTokens = Math.min(budgetTokens, usedTokens);
  const pct = budgetTokens > 0 ? Math.min(100, Math.round((finalUsedTokens / budgetTokens) * 100)) : 0;

  return {
    promptContext,
    quoteAnchorText,
    proactiveBrainText: brainContextText,
    layer2Text,
    archivedRecallText: archivedRecallInContext?.text || '',
    contextMessages: selectedMessages,
    contextStats: {
      usedTokens: finalUsedTokens,
      budgetTokens,
      pct,
      activeMessages: selectedMessages.length,
      totalSegmentMessages: segment.length,
      droppedMessages,
      softTrimmed,
      hardCleared,
      dividerMsgId: divider?.id || '',
      continuousRemainingSec,
      defaultRoleId,
      targetRoleId: effectiveTargetRoleId || defaultRoleId,
      anchoredQuoteIds: anchorPair.map((m) => m.id),
      crossDividerQuoteLoaded,
      highAffinityMessages: highAffinityCount,
      compressedSideTurns,
      compressedSideMessages,
      ...(activePageCtx
        ? {
            pageContextView: activePageCtx.view,
            pageContextLabel: activePageCtx.label || PAGE_VIEW_LABELS[activePageCtx.view] || activePageCtx.view,
          }
        : {}),
    },
  };
}

// =============================================================================
// Domain Core 3: Steward Routing, Continuous Anti-Crosstalk & Topic Return
// =============================================================================

const COMPLEX_TEAM_PATTERNS = [
  /团队协作|多角色|全流程|端到端|综合评估|全面审计|联调上线|发布上线/,
  /先.{1,20}(?:再|然后|接着|最后).{1,20}/,
  /(?:开发|实现|编写).{0,20}(?:审核|复核|审查|上线|部署)/,
  /(?:排查|诊断).{0,20}(?:修复|加固|验证)/,
  /egm|双路复核|自动审核/i,
];

const BROADCAST_ALL_RE =
  /@(?:所有人|全体成员|全体|全员)|(?<![\w.])@(?:all|everyone)\b|(?:所有人|全员|全体|全部人|每个人|大家|他们|各位|你们)(?:都|全部|一起|各自|自己)?(?:自我介绍|介绍一下|打个招呼|报个到|说说(?:各自|你们)?(?:的)?(?:职能|职责|分工)?|聊聊|回复我|恢复我|回我|出来(?:说话|回复|恢复|回我|聊聊)|发言)|让(?:他们|大家|所有人|全部人|全员|各位|成员们?)(?:都|全部|一起|各自|自己)?(?:回复|恢复|回我|说话|出来|发言|介绍一下|自我介绍|报个到|聊聊|表态)|(?:你们|大家)(?:都|各自)?有什么(?:职能|职责|分工)|全部出来(?:说话|回复|恢复)?/i;

const GROUP_GREETING_RE =
  /(?:大家好|各位好|大伙好|哈喽大家|嗨大家|各位都在吗|大家都在吗|有人在吗|都在吗|hello\s+(?:everyone|all|team)|hi\s+(?:everyone|all|team)|各位打个招呼|大家打个招呼|自我介绍一下|各位自我介绍|大家怎么看|各位怎么看|大家说说看法|各位有什么想法|都出来聊聊)/i;

const BREAK_STICKY_RE =
  /为什么只有你|怎么只有你|干嘛只有你|只有你理我|只有你在线|其他人呢|别人呢|其他成员呢|怎么没人说话|怎么都不说话|都在潜水|换个人|换人|别总(?:是)?你|不要只有你|让别人说|让其他人|只有你在|他们不能自己(?:回复|恢复|说|说话)|为什么不让他们|怎么都是你在(?:说|回)|怎么还是你|别总(?:是)?你一个人|让(?:他们|其他人|别人)自己(?:说|回复|恢复|回)/i;

const MULTI_SPEAKER_COLLAB_RE =
  /让你们(?:重新)?(?:设计|评估|分析|讨论|规划|看看|排查)|你们(?:怎么看|觉得|来(?:设计|评估|讨论|分析)|各自说说|谁懂|谁来)|帮我(?:全面)?(?:评估|审视|诊断).*(?:架构|网络|系统|方案)|多角度(?:分析|看看|聊聊)|如果让你们|(?:(?:你们|大家|多角度|家庭网络|网络枢纽|中枢|整体架构|全面).*有什么.*(?:大的)?问题.*(?:怎么|如何)设计|有什么.*(?:大的)?问题.*(?:怎么|如何)设计.*(?:你们|大家|多角度|家庭网络|网络枢纽|中枢|整体架构|全面))/i;

const GROUP_SOCIAL_ROUTE_MODES = new Set(['group_greeting', 'broadcast_all', 'break_sticky']);

function extractExplicitMentions(content, availableRoles) {
  const matchedIds = [];
  const seen = new Set();
  const re = /@([a-zA-Z0-9_\u4e00-\u9fa5-]{1,32})/g;
  let match;
  while ((match = re.exec(String(content || ''))) !== null) {
    const token = match[1].trim().toLowerCase();
    if (!token) continue;
    const role = availableRoles.find(
      (r) => r.id.toLowerCase() === token || String(r.name || '').trim().toLowerCase() === token
    );
    if (role && !seen.has(role.id)) {
      seen.add(role.id);
      matchedIds.push(role.id);
    }
  }
  return matchedIds;
}

function scoreSpecialistRoles(content, availableRoles) {
  const lowerContent = String(content || '').toLowerCase();
  const scores = [];
  for (const role of availableRoles) {
    if (role.id === 'chief') continue;
    const keywords = Array.isArray(role.keywords) ? role.keywords : [];
    let score = 0;
    const matchedKeywords = [];
    for (const kw of keywords) {
      const cleanKw = String(kw || '').trim().toLowerCase();
      if (!cleanKw) continue;
      if (lowerContent.includes(cleanKw)) {
        score += cleanKw.length >= 3 ? 2 : 1.5;
        matchedKeywords.push(kw);
      }
    }
    if (score > 0) {
      scores.push({
        role,
        score,
        matchedCount: matchedKeywords.length,
        matchedKeywords,
        firstMatched: matchedKeywords[0] || '',
      });
    }
  }
  scores.sort((a, b) => b.score - a.score || b.matchedCount - a.matchedCount);
  return scores;
}

export function resolveRouting({
  room = {},
  content = '',
  roles = BUILTIN_DSH_ROLES,
  messages = [],
  explicitRoleIds = [],
  replyToMsgId = '',
  teamMode = false,
  didAutoDivide = false,
  pageContext = null,
  semanticDecision = null,
  nowMs = Date.now(),
} = {}) {
  const isAssistantRoom = (room.kind ?? 'channel') === 'assistant' || room.id === ASSISTANT_ROOM_ID;
  const isInboxTaskRoom = String(room.origin || '').trim() === 'inbox_task';
  const isDmRoom = (room.kind ?? 'channel') === 'dm';
  const isSubagentRoom = (room.kind ?? 'channel') === 'subagent';
  const rawMemberRoleIds = room.memberRoleIds ?? room.member_role_ids;
  const memberSet = new Set(
    rawMemberRoleIds === null || rawMemberRoleIds === undefined
      ? roles.map((r) => r.id)
      : Array.isArray(rawMemberRoleIds)
        ? rawMemberRoleIds.map((id) => String(id || '').trim()).filter(Boolean)
        : []
  );
  const allEnabledRoles = roles.filter((r) => r.enabled !== false);
  const availableRoles = isAssistantRoom
    ? isInboxTaskRoom
      ? allEnabledRoles
      : allEnabledRoles.filter((r) => r.id === 'chief')
    : allEnabledRoles.filter((r) => memberSet.has(r.id));
  // Only allow @mentions targeting roles actually visible in the current room
  const mentionLookupRoles = availableRoles;
  const roleById = new Map(mentionLookupRoles.map((r) => [r.id, r]));
  const configuredDefaultRoleId = String(room.defaultRoleId ?? room.default_role_id ?? '').trim();
  const fallbackRoleId = isAssistantRoom
    ? 'chief'
    : availableRoles.some((r) => r.id === configuredDefaultRoleId)
      ? configuredDefaultRoleId
      : availableRoles.find((r) => r.id !== 'chief')?.id || availableRoles[0]?.id || '';

  // Priority 0: 1v1 Direct Message (DM) or Subagent room — 100% locked to room.defaultRoleId
  if (isDmRoom || isSubagentRoom) {
    const dmRoleId = String(room.defaultRoleId ?? room.default_role_id ?? '').trim() || fallbackRoleId;
    const dmRoleObj = roles.find((r) => r.id === dmRoleId) || roleById.get(dmRoleId) || null;
    let replyQuote = null;
    if (replyToMsgId && String(replyToMsgId).trim()) {
      const quoted = messages.find((m) => m.id === replyToMsgId) || null;
      if (quoted) {
        replyQuote = {
          id: quoted.id,
          sender:
            quoted.senderName ??
            quoted.sender_name ??
            dmRoleObj?.name ??
            quoted.senderType ??
            quoted.sender_type ??
            '消息',
          excerpt: String(quoted.content || '').replace(/\s+/g, ' ').trim().slice(0, 140),
          time: quoted.createdAt ?? quoted.created_at ?? '',
        };
      }
    }
    return {
      targetRoleIds: [dmRoleId],
      primaryRoleId: dmRoleId,
      routeMode: isSubagentRoom ? 'subagent_direct' : 'direct_dm',
      reason: isSubagentRoom ? 'subagent_direct' : 'dm_direct',
      routeReason: isSubagentRoom
        ? `子代理会话直达 ${dmRoleObj?.name || dmRoleId}`
        : `1v1 专属私聊直达 ${dmRoleObj?.name || dmRoleId}`,
      replyQuote,
      useTeam: false,
      reviewMode: '',
    };
  }

  const activePageView =
    pageContext && typeof pageContext === 'object' && pageContext.enabled !== false && pageContext.view
      ? String(pageContext.view).trim().toLowerCase()
      : '';
  const activePageLabel = activePageView
    ? String(pageContext.label || PAGE_VIEW_LABELS[activePageView] || activePageView).trim()
    : '';
  const mappedPageRole = activePageView ? PAGE_CONTEXT_ROLE_MAP[activePageView] || '' : '';
  const pageRoleId =
    !isAssistantRoom && mappedPageRole && availableRoles.some((r) => r.id === mappedPageRole)
      ? mappedPageRole
      : '';

  const autoEgmReview = parseBool(room.autoEgmReview ?? room.auto_egm_review, true);
  const wantsTeam =
    !isAssistantRoom && !isDmRoom && Boolean(teamMode || parseBool(room.teamMode ?? room.team_mode, false));
  const hasReviewerMember = memberSet.has('reviewer') && availableRoles.some((r) => r.id === 'reviewer');

  // Priority 1: Explicit @mention or explicitRoleIds
  const mentionIds = [];
  const mentionSeen = new Set();
  for (const rawId of Array.isArray(explicitRoleIds) ? explicitRoleIds : []) {
    const clean = String(rawId || '').trim();
    const role =
      roleById.get(clean) ||
      mentionLookupRoles.find((r) => String(r.name || '').trim().toLowerCase() === clean.toLowerCase());
    if (role && !mentionSeen.has(role.id)) {
      mentionSeen.add(role.id);
      mentionIds.push(role.id);
    }
  }
  for (const id of extractExplicitMentions(content, mentionLookupRoles)) {
    if (!mentionSeen.has(id)) {
      mentionSeen.add(id);
      mentionIds.push(id);
    }
  }

  const isMultiMemberChannel = !isAssistantRoom && !isDmRoom && availableRoles.length > 1;
  const cleanContent = String(content || '').trim();

  if (mentionIds.length > 0) {
    const primaryRoleId = mentionIds[0];
    const useTeam = !isAssistantRoom && !isDmRoom && wantsTeam && primaryRoleId === 'chief';
    const reviewMode = useTeam && autoEgmReview && hasReviewerMember ? 'egm' : '';
    const names = mentionIds.map((id) => roleById.get(id)?.name || id).join('、');
    return {
      targetRoleIds: mentionIds,
      primaryRoleId,
      routeMode: 'mention',
      reason: 'explicit_mention',
      routeReason: `显式 @ 指定角色：${names}`,
      replyQuote: null,
      useTeam,
      reviewMode,
    };
  }

  // Priority 1a: Tracked inbox_task session — allow direct specialist assignment without spawning an orphan #channel
  if (isInboxTaskRoom && !isDmRoom && !isSubagentRoom && semanticDecision && typeof semanticDecision === 'object') {
    const semPrimary = String(semanticDecision.primaryRoleId || '').trim();
    if (semPrimary && semPrimary !== 'reviewer' && roleById.has(semPrimary)) {
      const semRoleName = roleById.get(semPrimary)?.name || semPrimary;
      const semReasonText = String(semanticDecision.reason || '').trim();
      return {
        targetRoleIds: [semPrimary],
        primaryRoleId: semPrimary,
        routeMode: 'steward',
        reason: 'semantic_inbox_specialist',
        routeReason: `追踪任务语义直派专长角色 ${semRoleName}${semReasonText ? `（${semReasonText}）` : ''}`,
        replyQuote: null,
        useTeam: false,
        reviewMode: '',
      };
    }
  }

  // Priority 2: Feishu-style quote reply (replyToMsgId) — ALWAYS beats BROADCAST_ALL_RE, searches full room history including pre-divider!
  if (replyToMsgId && String(replyToMsgId).trim()) {
    const quotedIdx = messages.findIndex((m) => m.id === replyToMsgId);
    const quoted = quotedIdx >= 0 ? messages[quotedIdx] : null;
    if (quoted) {
      let targetRoleId = quoted.roleId ?? quoted.role_id ?? '';
      if (!targetRoleId || !roleById.has(targetRoleId)) {
        for (let i = quotedIdx + 1; i < messages.length; i++) {
          const next = messages[i];
          const nextType = next.senderType ?? next.sender_type;
          const nextRole = next.roleId ?? next.role_id;
          if (nextType === 'agent' && nextRole && roleById.has(nextRole)) {
            targetRoleId = nextRole;
            break;
          }
          if (nextType === 'user') break;
        }
      }
      if (!targetRoleId || !roleById.has(targetRoleId)) {
        const lastActive = room.lastActiveRoleId ?? room.last_active_role_id ?? '';
        targetRoleId = roleById.has(lastActive) ? lastActive : fallbackRoleId;
      }

      const replyQuote = {
        id: quoted.id,
        sender:
          quoted.senderName ??
          quoted.sender_name ??
          roleById.get(quoted.roleId ?? quoted.role_id)?.name ??
          quoted.senderType ??
          quoted.sender_type ??
          '消息',
        excerpt: String(quoted.content || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        time: quoted.createdAt ?? quoted.created_at ?? '',
      };

      return {
        targetRoleIds: targetRoleId ? [targetRoleId] : [],
        primaryRoleId: targetRoleId,
        routeMode: 'quote',
        reason: 'quote_reply',
        routeReason: targetRoleId
          ? `引用回复精准路由给 ${roleById.get(targetRoleId)?.name || targetRoleId}`
          : '当前频道暂无可用成员角色',
        replyQuote,
        useTeam: false,
        reviewMode: '',
      };
    }
  }

  // Priority 1b: Explicit Broadcast All (multi-member #channel only)
  if (isMultiMemberChannel && BROADCAST_ALL_RE.test(cleanContent)) {
    const targetRoleIds = [];
    if (roleById.has('chief')) targetRoleIds.push('chief');
    for (const r of availableRoles) {
      if (r.id !== 'chief' && targetRoleIds.length < 8) {
        targetRoleIds.push(r.id);
      }
    }
    return {
      targetRoleIds,
      primaryRoleId: targetRoleIds[0],
      routeMode: 'broadcast_all',
      reason: 'broadcast_all',
      routeReason: '显式呼叫全体成员，全员依次响应',
      replyQuote: null,
      useTeam: false,
      reviewMode: '',
    };
  }

  // Priority 2b: Smart Group Greeting & Open-Floor (BEFORE Priority 3 180s sticky window)
  if (
    isMultiMemberChannel &&
    !(replyToMsgId && String(replyToMsgId).trim()) &&
    cleanContent.length <= 28 &&
    !/写一|文案|面试|简历|模板|帮我写/i.test(cleanContent) &&
    !BREAK_STICKY_RE.test(cleanContent) &&
    GROUP_GREETING_RE.test(cleanContent)
  ) {
    const lastActive = String(room.lastActiveRoleId ?? room.last_active_role_id ?? '').trim();
    const targetSquadSize = availableRoles.length >= 4 ? 4 : availableRoles.length;
    const targetRoleIds = [];
    if (roleById.has('chief')) {
      targetRoleIds.push('chief');
    }
    const nonChiefRoles = availableRoles.filter((r) => r.id !== 'chief');
    const preferredNonChief = nonChiefRoles.filter((r) => r.id !== lastActive);
    const deprioritizedNonChief = nonChiefRoles.filter((r) => r.id === lastActive);
    const rotateOffset =
      preferredNonChief.length > 1 && Array.isArray(messages) && messages.length > 0
        ? messages.length % preferredNonChief.length
        : 0;
    const rotatedPreferred =
      rotateOffset > 0
        ? [...preferredNonChief.slice(rotateOffset), ...preferredNonChief.slice(0, rotateOffset)]
        : preferredNonChief;
    for (const r of [...rotatedPreferred, ...deprioritizedNonChief]) {
      if (targetRoleIds.length >= targetSquadSize) break;
      if (!targetRoleIds.includes(r.id)) {
        targetRoleIds.push(r.id);
      }
    }
    return {
      targetRoleIds,
      primaryRoleId: targetRoleIds[0],
      routeMode: 'group_greeting',
      reason: 'group_greeting',
      routeReason: '群管家统筹群内招呼，同步唤醒代表成员共同回应',
      replyQuote: null,
      useTeam: false,
      reviewMode: '',
    };
  }

  // Strictly score ONLY current channel members (never summon or auto-join outside roles)
  const specialistScores = scoreSpecialistRoles(content, availableRoles);
  const scoreByRoleId = new Map(specialistScores.map((s) => [s.role.id, s]));

  // Priority 3: Continuous reply window (180s) with Break-Sticky Guard, Anti-Crosstalk & Topic Return detection
  const continuousWindowSec = clampInt(
    room.continuousWindowSec ?? room.continuous_window_sec,
    180,
    10,
    3600
  );
  let lastUserTs = Date.parse(room.lastUserMsgAt ?? room.last_user_msg_at ?? '');
  if (!Number.isFinite(lastUserTs)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if ((messages[i].senderType ?? messages[i].sender_type) === 'user') {
        lastUserTs = Date.parse(messages[i].createdAt ?? messages[i].created_at ?? '');
        break;
      }
    }
  }
  const withinContinuousWindow =
    !didAutoDivide &&
    !wantsTeam &&
    Number.isFinite(lastUserTs) &&
    nowMs - lastUserTs >= 0 &&
    nowMs - lastUserTs <= continuousWindowSec * 1000;

  // Priority 3a: Break-Sticky Guard (triggers both inside and outside 180s sticky window in multi-member #channel)
  if (isMultiMemberChannel && BREAK_STICKY_RE.test(cleanContent)) {
    const lastActive = String(room.lastActiveRoleId ?? room.last_active_role_id ?? '').trim();
    const stickyRoleId = roleById.has(lastActive) ? lastActive : withinContinuousWindow ? fallbackRoleId : '';
    const targetRoleIds = [];
    if (roleById.has('chief')) {
      targetRoleIds.push('chief');
    }
    const nonStickyOthers = availableRoles.filter((r) => r.id !== 'chief' && r.id !== stickyRoleId);
    const fallbackOthers = availableRoles.filter((r) => r.id !== 'chief');
    const candidatePool =
      nonStickyOthers.length > 0 || availableRoles.length > 2 ? nonStickyOthers : fallbackOthers;
    for (const r of candidatePool) {
      if (targetRoleIds.length >= 3) break;
      if (!targetRoleIds.includes(r.id)) {
        targetRoleIds.push(r.id);
      }
    }
    if (targetRoleIds.length < 2 && availableRoles.length === 2) {
      for (const r of availableRoles) {
        if (!targetRoleIds.includes(r.id)) {
          targetRoleIds.push(r.id);
        }
      }
    }
    return {
      targetRoleIds,
      primaryRoleId: targetRoleIds[0],
      routeMode: 'break_sticky',
      reason: 'break_sticky',
      routeReason: '识别到你呼唤群内其他成员，打破单人粘性并唤醒多位成员响应',
      replyQuote: null,
      useTeam: false,
      reviewMode: '',
    };
  }

  // Priority 3a-2: Multi-Speaker Collaboration & Holistic Review (BEFORE Priority 3 180s continuous window)
  if (
    isMultiMemberChannel &&
    !(replyToMsgId && String(replyToMsgId).trim()) &&
    MULTI_SPEAKER_COLLAB_RE.test(cleanContent)
  ) {
    const targetRoleIds = [];
    const addTarget = (rid) => {
      if (rid && roleById.has(rid) && !targetRoleIds.includes(rid) && targetRoleIds.length < 4) {
        targetRoleIds.push(rid);
      }
    };
    addTarget('chief');
    for (const s of specialistScores) {
      addTarget(s.role.id);
    }
    for (const preferredId of ['operator', 'developer', 'guardian', 'researcher', 'reviewer', 'creator', 'office']) {
      addTarget(preferredId);
    }
    for (const r of availableRoles) {
      addTarget(r.id);
    }
    return {
      targetRoleIds,
      primaryRoleId: targetRoleIds[0],
      routeMode: 'steward',
      reason: 'multi_collab',
      routeReason: '群管家识别多视角协同设计/评估需求，打破单人粘性并调度多专家联席回应',
      replyQuote: null,
      useTeam: false,
      reviewMode: '',
      needsLlmJudge: true,
    };
  }

  // Priority 3-semantic: In multi-member #channel, when unified semantic LLM picked a valid non-reviewer channel member,
  // prefer the semantic role over legacy keyword tables (except explicit continuation follow-ups within sticky window).
  if (
    isMultiMemberChannel &&
    semanticDecision &&
    typeof semanticDecision === 'object' &&
    semanticDecision.source === 'llm'
  ) {
    const semPrimary = String(semanticDecision.primaryRoleId || '').trim();
    if (semPrimary && semPrimary !== 'reviewer' && roleById.has(semPrimary)) {
      const isShortContinuationInSticky =
        withinContinuousWindow &&
        (SHORT_FOLLOWUP_RE.test(cleanContent) ||
          LEADING_CONTINUATION_RE.test(cleanContent) ||
          INLINE_PRONOUN_CONTINUATION_RE.test(cleanContent));
      if (!isShortContinuationInSticky) {
        const semTargets = [semPrimary];
        if (semanticDecision.dispatchMode === 'collab_channel' && Array.isArray(semanticDecision.supportRoleIds)) {
          for (const sid of semanticDecision.supportRoleIds) {
            const cleanSid = String(sid || '').trim();
            if (cleanSid && cleanSid !== 'reviewer' && roleById.has(cleanSid) && !semTargets.includes(cleanSid)) {
              semTargets.push(cleanSid);
              if (semTargets.length >= 4) break;
            }
          }
        }
        const semNames = semTargets.map((id) => roleById.get(id)?.name || id).join('、');
        const semReasonText = String(semanticDecision.reason || '').trim();
        return {
          targetRoleIds: semTargets,
          primaryRoleId: semTargets[0],
          routeMode: 'steward',
          reason: semTargets.length > 1 ? 'semantic_collab' : 'semantic_dispatch',
          routeReason: `语义调度分配给 ${semNames}${semReasonText ? `（${semReasonText}）` : ''}`,
          replyQuote: null,
          useTeam: false,
          reviewMode: '',
          needsLlmJudge: false,
        };
      }
    }
  }

  if (withinContinuousWindow && fallbackRoleId) {
    const lastActive = room.lastActiveRoleId ?? room.last_active_role_id ?? '';
    const stickyRoleId = roleById.has(lastActive) ? lastActive : fallbackRoleId;
    const cleanText = String(content || '').trim();
    const newTerms = extractMeaningfulTerms(cleanText);

    // Build per-role historical term map within the active segment
    const { segment } = getActiveSegmentAfterLastDivider(
      messages,
      room.dividerMsgId ?? room.divider_msg_id ?? ''
    );
    const roleHistoryTextMap = new Map();
    const participatedRoles = new Set();
    let pendingUserTexts = [];
    for (const m of segment) {
      const sType = m.senderType ?? m.sender_type;
      if (sType === 'user') {
        pendingUserTexts.push(String(m.content || ''));
      } else if (sType === 'agent') {
        const rId = m.roleId ?? m.role_id ?? '';
        if (rId && roleById.has(rId)) {
          participatedRoles.add(rId);
          const prev = roleHistoryTextMap.get(rId) || [];
          prev.push(...pendingUserTexts, String(m.content || ''));
          roleHistoryTextMap.set(rId, prev);
        }
        pendingUserTexts = [];
      }
    }

    const stickyKwScore = scoreByRoleId.get(stickyRoleId)?.score || 0;
    const stickyHistTerms = extractMeaningfulTerms((roleHistoryTextMap.get(stickyRoleId) || []).join('\n'));
    const stickyLexOverlap = scoreTermOverlap(newTerms, stickyHistTerms);

    const hasContinuationCue =
      SHORT_FOLLOWUP_RE.test(cleanText) ||
      LEADING_CONTINUATION_RE.test(cleanText) ||
      INLINE_PRONOUN_CONTINUATION_RE.test(cleanText);

    const lastUserMsgInSeg = [...segment].reverse().find((m) => (m.senderType ?? m.sender_type) === 'user');
    const lastUserMeta =
      lastUserMsgInSeg?.meta ?? parseJsonSafe(lastUserMsgInSeg?.meta_json, null);
    const lastUserPageView = String(lastUserMeta?.pageContext?.view || '').trim().toLowerCase();
    const switchedPageWithCurrentPageQuery =
      Boolean(activePageView) &&
      Boolean(lastUserPageView) &&
      lastUserPageView !== activePageView &&
      /当前页面|当前面板|本页|此页|这个页面/i.test(cleanText);

    // 3a. If message hits sticky role's keywords OR overlaps sticky role's active topic -> keep sticky!
    // (Exception: if user switched pageContext to another specialist domain and query has no pronoun/topic overlap with sticky role and only weak generic keyword <= 1.5,
    // or explicitly asks about "当前页面/当前面板" after switching to a different page view with zero sticky keywords, allow pageContext evaluation below)
    const shouldYieldWeakStickyToPage =
      Boolean(pageRoleId) &&
      pageRoleId !== stickyRoleId &&
      !hasContinuationCue &&
      ((stickyLexOverlap.weight < 2 && stickyKwScore <= 1.5) ||
        (switchedPageWithCurrentPageQuery && stickyKwScore === 0));
    if ((stickyKwScore > 0 || stickyLexOverlap.weight >= 2) && !shouldYieldWeakStickyToPage) {
      return {
        targetRoleIds: [stickyRoleId],
        primaryRoleId: stickyRoleId,
        routeMode: 'continuous',
        reason: 'continuous_window',
        routeReason: '连续回复直通（群管家后台静默分配）',
        replyQuote: null,
        useTeam: false,
        reviewMode: '',
      };
    }

    // 3b. Sticky role has ZERO keyword & ZERO topic overlap -> check Historical Topic Return first!
    // (Skip topic_return when user explicitly switched pageContext and asks about "当前页面/当前面板")
    let bestHistReturn = null;
    if (!(switchedPageWithCurrentPageQuery && pageRoleId)) {
      for (const rId of participatedRoles) {
        if (rId === stickyRoleId || rId === 'chief') continue;
        const rTerms = extractMeaningfulTerms((roleHistoryTextMap.get(rId) || []).join('\n'));
        const overlap = scoreTermOverlap(newTerms, rTerms);
        const kwEntry = scoreByRoleId.get(rId);
        const combinedScore = overlap.weight * 1.5 + (kwEntry ? kwEntry.score : 0);
        if (overlap.weight >= 3 || (overlap.weight >= 2 && (kwEntry?.score || 0) >= 1.5)) {
          if (!bestHistReturn || combinedScore > bestHistReturn.combinedScore) {
            bestHistReturn = {
              roleId: rId,
              roleName: roleById.get(rId)?.name || rId,
              overlap,
              kwScore: kwEntry?.score || 0,
              combinedScore,
            };
          }
        }
      }
    }

    if (bestHistReturn) {
      return {
        targetRoleIds: [bestHistReturn.roleId],
        primaryRoleId: bestHistReturn.roleId,
        routeMode: 'topic_return',
        reason: 'topic_return',
        routeReason: `群管家识别跨话题回切（topic_return），自动切回早期话题负责人 ${bestHistReturn.roleName}`,
        replyQuote: null,
        useTeam: false,
        reviewMode: '',
      };
    }

    // 3c. Continuation pronoun / short follow-up without strong competing specialist keyword -> keep sticky!
    const topOtherSpecialist = specialistScores.find((s) => s.role.id !== stickyRoleId);
    const hasStrongOtherRole =
      Boolean(topOtherSpecialist) &&
      (topOtherSpecialist.matchedCount >= 2 || topOtherSpecialist.score >= 2);

    if (hasContinuationCue || (cleanText.length <= 16 && !hasStrongOtherRole && (!pageRoleId || pageRoleId === stickyRoleId))) {
      const leadRoleId = roleById.has('chief') ? 'chief' : fallbackRoleId;
      const shouldConsultJudge =
        room?.kind === 'channel' && isMultiMemberChannel && stickyRoleId === leadRoleId;
      return {
        targetRoleIds: [stickyRoleId],
        primaryRoleId: stickyRoleId,
        routeMode: 'continuous',
        reason: 'continuous_window',
        routeReason: '连续回复直通（群管家后台静默分配）',
        replyQuote: null,
        useTeam: false,
        reviewMode: '',
        ...(shouldConsultJudge ? { needsLlmJudge: true } : {}),
      };
    }

    // 3d-page. If pageContext maps to a specialist/steward role and outranks competing specialists, route to pageRoleId!
    if (pageRoleId && pageRoleId !== stickyRoleId) {
      const pageKwScore = scoreByRoleId.get(pageRoleId)?.score || 0;
      const otherTopScore = topOtherSpecialist?.score || 0;
      if (
        (pageRoleId === 'chief' && otherTopScore < 3) ||
        (pageRoleId !== 'chief' && pageKwScore + 2.5 >= otherTopScore)
      ) {
        const pageRoleName = roleById.get(pageRoleId)?.name || pageRoleId;
        return {
          targetRoleIds: [pageRoleId],
          primaryRoleId: pageRoleId,
          routeMode: 'steward',
          reason: 'page_context',
          routeReason: `群管家结合当前页面「${activePageLabel}」上下文，自动分配给 ${pageRoleName}`,
          replyQuote: null,
          useTeam: false,
          reviewMode: '',
        };
      }
    }

    // 3d. Strong match on another specialist role R2 with zero sticky affinity -> topic_return or steward_topic_switch!
    if (hasStrongOtherRole && topOtherSpecialist) {
      const nextRoleId = topOtherSpecialist.role.id;
      const nextRoleName = topOtherSpecialist.role.name;
      if (participatedRoles.has(nextRoleId)) {
        return {
          targetRoleIds: [nextRoleId],
          primaryRoleId: nextRoleId,
          routeMode: 'topic_return',
          reason: 'topic_return',
          routeReason: `群管家识别话题回切关键词「${topOtherSpecialist.firstMatched}」，切回 ${nextRoleName}`,
          replyQuote: null,
          useTeam: false,
          reviewMode: '',
        };
      }
      return {
        targetRoleIds: [nextRoleId],
        primaryRoleId: nextRoleId,
        routeMode: 'steward',
        reason: 'steward_topic_switch',
        routeReason: `群管家防串台识别新话题关键词「${topOtherSpecialist.firstMatched}」，切换唤醒 ${nextRoleName}`,
        replyQuote: null,
        useTeam: false,
        reviewMode: '',
      };
    }

    // 3e. Default within continuous window -> keep sticky role (but consult Flash judge if sticky is channel lead in multi-member #channel)
    const leadRoleId = roleById.has('chief') ? 'chief' : fallbackRoleId;
    const shouldConsultJudge =
      room?.kind === 'channel' && isMultiMemberChannel && stickyRoleId === leadRoleId;
    return {
      targetRoleIds: [stickyRoleId],
      primaryRoleId: stickyRoleId,
      routeMode: 'continuous',
      reason: 'continuous_window',
      routeReason: '连续回复直通（群管家后台静默分配）',
      replyQuote: null,
      useTeam: false,
      reviewMode: '',
      ...(shouldConsultJudge ? { needsLlmJudge: true } : {}),
    };
  }

  // Priority 4: Steward intelligent dispatch (or Chief team + EGM auto reviewer)
  const hitsComplexPattern = !isAssistantRoom && COMPLEX_TEAM_PATTERNS.some((re) => re.test(String(content || '')));
  const multiRoleIntent = !isAssistantRoom && specialistScores.length >= 2 && specialistScores[0].score >= 2 && specialistScores[1].score >= 2;

  if (!isAssistantRoom && !isDmRoom && (wantsTeam || hitsComplexPattern || multiRoleIntent) && roleById.has('chief')) {
    const reviewMode = autoEgmReview && hasReviewerMember ? 'egm' : '';
    return {
      targetRoleIds: ['chief'],
      primaryRoleId: 'chief',
      routeMode: 'team_egm',
      reason: 'team_egm',
      routeReason:
        reviewMode === 'egm'
          ? '群管家识别多步骤协同任务，派发 Chief 团队并触发自动审核员 EGM 双路复核'
          : '群管家识别多步骤协同任务，派发 Chief 团队执行',
      replyQuote: null,
      useTeam: true,
      reviewMode,
    };
  }

  if (pageRoleId) {
    const pageRoleName = roleById.get(pageRoleId)?.name || pageRoleId;
    const topSpecialist = specialistScores[0] || null;
    if (pageRoleId === 'chief') {
      if (!topSpecialist || topSpecialist.score < 3) {
        return {
          targetRoleIds: ['chief'],
          primaryRoleId: 'chief',
          routeMode: 'steward',
          reason: 'page_context',
          routeReason: `群管家结合当前页面「${activePageLabel}」上下文，由 ${pageRoleName} 统筹承接`,
          replyQuote: null,
          useTeam: false,
          reviewMode: '',
        };
      }
    } else {
      const pageWeightedScore = (scoreByRoleId.get(pageRoleId)?.score || 0) + 2.5;
      if (!topSpecialist || pageWeightedScore >= topSpecialist.score) {
        return {
          targetRoleIds: [pageRoleId],
          primaryRoleId: pageRoleId,
          routeMode: 'steward',
          reason: 'page_context',
          routeReason: `群管家结合当前页面「${activePageLabel}」上下文，分配给 ${pageRoleName}`,
          replyQuote: null,
          useTeam: false,
          reviewMode: '',
        };
      }
    }
  }

  if (specialistScores.length > 0) {
    const winner = specialistScores[0];
    return {
      targetRoleIds: [winner.role.id],
      primaryRoleId: winner.role.id,
      routeMode: 'steward',
      reason: 'steward_keyword',
      routeReason: `群管家按意图关键词「${winner.firstMatched}」分配给 ${winner.role.name}`,
      replyQuote: null,
      useTeam: false,
      reviewMode: '',
    };
  }

  if (room?.kind === 'channel' && !isAssistantRoom && !isDmRoom && availableRoles.length > 1) {
    const judgeFallbackRoleId = roleById.has('chief') ? 'chief' : fallbackRoleId;
    if (judgeFallbackRoleId) {
      return {
        targetRoleIds: [judgeFallbackRoleId],
        primaryRoleId: judgeFallbackRoleId,
        routeMode: 'steward',
        reason: 'steward_default',
        routeReason: `群管家默认分配给 ${roleById.get(judgeFallbackRoleId)?.name || judgeFallbackRoleId}`,
        replyQuote: null,
        useTeam: false,
        reviewMode: '',
        needsLlmJudge: true,
      };
    }
  }

  return {
    targetRoleIds: fallbackRoleId ? [fallbackRoleId] : [],
    primaryRoleId: fallbackRoleId,
    routeMode: 'steward',
    reason: 'steward_default',
    routeReason: fallbackRoleId
      ? `群管家默认分配给 ${roleById.get(fallbackRoleId)?.name || fallbackRoleId}`
      : '当前频道暂无可用成员角色',
    replyQuote: null,
    useTeam: false,
    reviewMode: '',
  };
}

export async function judgeGroupChatSpeakers({
  dsh,
  db = null,
  room = null,
  content = '',
  messages = [],
  availableRoles = [],
  fallbackRouting = null,
  timeoutMs = 3500,
} = {}) {
  const isAssistantRoom = room?.kind === 'assistant' || room?.id === ASSISTANT_ROOM_ID;
  const isDmRoom = room?.kind === 'dm';
  if (
    room?.kind !== 'channel' ||
    isAssistantRoom ||
    isDmRoom ||
    !Array.isArray(availableRoles) ||
    availableRoles.length <= 1 ||
    fallbackRouting?.needsLlmJudge !== true ||
    typeof dsh?.chatCompletionViaGateway !== 'function' ||
    !dsh.isModelGatewayChatReady?.()
  ) {
    return fallbackRouting;
  }

  const judgeTimeoutMs = clampInt(timeoutMs, 3500, 100, 10000);
  const rosterLines = availableRoles
    .slice(0, 12)
    .map(
      (r) =>
        `- ${r.id} | ${r.name || r.id} | ${r.title || ''} | ${String(r.desc || r.definition || '').replace(/\s+/g, ' ').trim().slice(0, 60)}`
    )
    .join('\n');

  const { segment } = getActiveSegmentAfterLastDivider(
    Array.isArray(messages) ? messages : [],
    room?.dividerMsgId ?? room?.divider_msg_id ?? ''
  );
  const recentLines = segment
    .filter((m) => {
      if (!m) return false;
      const st = m.senderType ?? m.sender_type;
      return st === 'user' || st === 'agent';
    })
    .slice(-5)
    .map((m) => {
      const st = m.senderType ?? m.sender_type;
      const who = st === 'user' ? '用户' : (m.roleId ?? m.role_id ?? m.senderName ?? 'agent');
      const snippet = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      return `[${who}]: ${snippet}`;
    })
    .join('\n');

  const defaultFallbackId =
    fallbackRouting?.primaryRoleId && availableRoles.some((r) => r.id === fallbackRouting.primaryRoleId)
      ? fallbackRouting.primaryRoleId
      : availableRoles.some((r) => r.id === 'chief')
        ? 'chief'
        : availableRoles[0]?.id || 'chief';

  const systemPrompt = [
    '你是 Kuro Hub 多人频道的群管家发言裁判，只负责决定由哪些在线成员回复用户。',
    '规则：',
    `1. 开放式团队问题 / 头脑风暴 / 需要多视角讨论 -> 选 ${defaultFallbackId} 或 2~3 位互补角色。`,
    '2. 明确的专业领域问题 -> 选最匹配的 1 位专家角色。',
    `3. 群内寒暄打招呼 / 问大家在不在 -> 选 ${defaultFallbackId} + 2~3 位代表成员。`,
    '4. 如果用户要求大家/全体/其他成员都出来回复、介绍各自职能或表态 -> 返回频道内所有相关成员 ID（最多 8 个）。',
    `5. 普通闲聊 / 意图不明确 -> 返回 ["${defaultFallbackId}"]。`,
    '严格只输出 JSON，不要输出任何额外文字或解释：{"speakers":["role_id"],"reason":"15字以内中文理由"}',
  ].join('\n');

  const userPrompt = [
    `[频道在线成员列表]\n${rosterLines}`,
    recentLines ? `[最近对话上下文]\n${recentLines}` : '',
    `[用户最新消息]\n${String(content || '').trim().slice(0, 400)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const controller = new AbortController();
  let timer = null;
  try {
    const disabledSet = db && db.db ? new Set(getDisabledModelIds(db)) : new Set();
    const judgeTask = (async () => {
      let judgeSlotAcquired = false;
      try {
        const model = await resolveGatewayChatModel(dsh, '', '', disabledSet, {
          tier: 'fast',
          avoidPaidApi: true,
        });
        if (controller.signal.aborted) return null;
        await acquireGatewayCallSlot(controller.signal);
        judgeSlotAcquired = true;
        if (controller.signal.aborted) return null;
        return await dsh.chatCompletionViaGateway({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.1,
          reasoningEffort: 'low',
          maxTokens: 160,
          timeoutMs: judgeTimeoutMs,
          signal: controller.signal,
        });
      } finally {
        if (judgeSlotAcquired) {
          releaseGatewayCallSlot();
        }
      }
    })();
    judgeTask.catch(() => {});

    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('judge_timeout'));
      }, judgeTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });

    const res = await Promise.race([judgeTask, timeoutPromise]);
    const rawText = String(res?.content || '').trim();
    if (!rawText) return fallbackRouting;

    const stripped = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    let parsed = null;
    try {
      parsed = JSON.parse(stripped);
    } catch {
      const match = stripped.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          parsed = JSON.parse(match[0]);
        } catch {
          parsed = null;
        }
      }
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.speakers)) {
      return fallbackRouting;
    }

    const validIds = new Set(availableRoles.map((r) => r.id));
    const targetRoleIds = [];
    const seen = new Set();
    for (const rawId of parsed.speakers) {
      const cleanId = String(rawId || '').trim();
      if (cleanId && validIds.has(cleanId) && !seen.has(cleanId)) {
        seen.add(cleanId);
        targetRoleIds.push(cleanId);
        if (targetRoleIds.length >= 8) break;
      }
    }
    if (targetRoleIds.length === 0) {
      return fallbackRouting;
    }

    if (targetRoleIds.length > 1) {
      const chiefIdx = targetRoleIds.indexOf('chief');
      if (chiefIdx > 0) {
        targetRoleIds.splice(chiefIdx, 1);
        targetRoleIds.unshift('chief');
      }
    }

    const cleanReason =
      String(parsed.reason || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 32) || '已按语境分派合适成员响应';

    return {
      ...fallbackRouting,
      targetRoleIds,
      primaryRoleId: targetRoleIds[0],
      routeMode: 'llm_judge',
      reason: 'llm_judge',
      routeReason: `群管家裁判：${cleanReason}`,
      needsLlmJudge: false,
    };
  } catch {
    return fallbackRouting;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// =============================================================================
// Domain Core 4: Same-Role Concurrent Subagent Sequence Allocation
// =============================================================================

export function allocateSubagentSeq({ messages = [], roleId = '', replyToMsgId = '' } = {}) {
  const activeForRole = (Array.isArray(messages) ? messages : []).filter((m) => {
    const senderType = m.senderType ?? m.sender_type;
    const mRole = m.roleId ?? m.role_id;
    return senderType === 'agent' && mRole === roleId && IN_FLIGHT_STATUSES.has(m.status);
  });

  if (activeForRole.length === 0) {
    return {
      subagentSeq: 1,
      isConcurrent: false,
      activeCount: 0,
      guideTargetMsgId: '',
    };
  }

  if (replyToMsgId) {
    const quotedActive = activeForRole.find(
      (m) => m.id === replyToMsgId || (m.replyToMsgId ?? m.reply_to_msg_id) === replyToMsgId
    );
    if (quotedActive) {
      return {
        subagentSeq: Number(quotedActive.subagentSeq ?? quotedActive.subagent_seq ?? 1),
        isConcurrent: false,
        activeCount: activeForRole.length,
        guideTargetMsgId: quotedActive.id,
      };
    }
  }

  const maxSeq = activeForRole.reduce(
    (acc, m) => Math.max(acc, Number(m.subagentSeq ?? m.subagent_seq ?? 1)),
    1
  );

  return {
    subagentSeq: maxSeq + 1,
    isConcurrent: true,
    activeCount: activeForRole.length,
    guideTargetMsgId: '',
  };
}

// =============================================================================
// Domain Core 5: In-Flight Policy Resolution (interrupt_merge / guide / parallel)
// =============================================================================

function findOriginalPromptForAgentMsg(messages = [], agentMsg = null) {
  if (!agentMsg) return '';
  const replyId = agentMsg.replyToMsgId ?? agentMsg.reply_to_msg_id ?? '';
  if (replyId) {
    const matched = messages.find((m) => m.id === replyId);
    if (matched) return String(matched.content || '');
  }
  const idx = messages.findIndex((m) => m.id === agentMsg.id);
  for (let i = (idx >= 0 ? idx - 1 : messages.length - 1); i >= 0; i--) {
    if ((messages[i].senderType ?? messages[i].sender_type) === 'user') {
      return String(messages[i].content || '');
    }
  }
  return '';
}

export function resolveInFlightPolicy({
  inFlightPolicy = 'auto',
  forceNewSubagent = false,
  messages = [],
  roleId = '',
  newContent = '',
  replyToMsgId = '',
} = {}) {
  const normalizedPolicy = VALID_IN_FLIGHT_POLICIES.has(String(inFlightPolicy || 'auto').trim())
    ? String(inFlightPolicy || 'auto').trim()
    : 'auto';

  const inFlightForRole = (Array.isArray(messages) ? messages : []).filter((m) => {
    const senderType = m.senderType ?? m.sender_type;
    const mRole = m.roleId ?? m.role_id;
    return senderType === 'agent' && mRole === roleId && IN_FLIGHT_STATUSES.has(m.status);
  });

  if (inFlightForRole.length === 0) {
    return { action: 'normal', targetMsg: null, prevPrompt: '', reason: 'no_inflight' };
  }

  const cleanNew = stripLeadingMentions(newContent);
  const newTerms = extractMeaningfulTerms(cleanNew);

  const quotedInFlight = replyToMsgId
    ? inFlightForRole.find(
        (m) => m.id === replyToMsgId || (m.replyToMsgId ?? m.reply_to_msg_id) === replyToMsgId
      )
    : null;

  let targetMsg = quotedInFlight;
  if (!targetMsg) {
    if (inFlightForRole.length === 1) {
      targetMsg = inFlightForRole[0];
    } else {
      // Multiple concurrent subagents (#1/#2) running for same role: pick best lexical match, tie-breaking to latest!
      let bestScore = -1;
      for (const candidate of inFlightForRole) {
        const candPrompt = findOriginalPromptForAgentMsg(messages, candidate);
        const overlap = scoreTermOverlap(newTerms, extractMeaningfulTerms(candPrompt));
        if (overlap.weight >= bestScore) {
          bestScore = overlap.weight;
          targetMsg = candidate;
        }
      }
    }
  }

  const prevPrompt = findOriginalPromptForAgentMsg(messages, targetMsg);

  if (normalizedPolicy !== 'auto') {
    return { action: normalizedPolicy, targetMsg, prevPrompt, reason: 'explicit_policy' };
  }

  if (forceNewSubagent) {
    return { action: 'parallel', targetMsg, prevPrompt, reason: 'force_new_subagent' };
  }

  // Auto mode 3-way semantic discrimination:
  // 1. Explicit correction / abort signal -> interrupt_merge
  if (INTERRUPT_CORRECTION_RE.test(cleanNew)) {
    return {
      action: 'interrupt_merge',
      targetMsg,
      prevPrompt,
      reason: 'correction_or_abort_signal',
    };
  }

  // 2. Explicit independent parallel task cue (when not quoting a specific running bubble) -> parallel
  const hasExplicitParallelCue =
    PARALLEL_TASK_CUE_RE.test(cleanNew) ||
    /(?:另外(?!提醒|注意)|顺便再开|同时帮我|新开一个|并行|单独开)/i.test(cleanNew);
  if (!quotedInFlight && !GUIDE_SUPPLEMENT_CUE_RE.test(cleanNew) && hasExplicitParallelCue) {
    return {
      action: 'parallel',
      targetMsg,
      prevPrompt,
      reason: 'explicit_parallel_task_cue',
    };
  }

  // 3. Explicit quote of running message (without abort signal) OR supplement guide cue -> guide
  if (quotedInFlight || GUIDE_SUPPLEMENT_CUE_RE.test(cleanNew)) {
    return {
      action: 'guide',
      targetMsg,
      prevPrompt,
      reason: quotedInFlight ? 'quoted_inflight_msg' : 'supplement_guide_cue',
    };
  }

  // 4. Lexical & domain overlap comparison against target running prompt
  const prevTerms = extractMeaningfulTerms(prevPrompt);
  const overlap = scoreTermOverlap(newTerms, prevTerms);
  const hasContinuationPronoun =
    SHORT_FOLLOWUP_RE.test(cleanNew) ||
    LEADING_CONTINUATION_RE.test(cleanNew) ||
    INLINE_PRONOUN_CONTINUATION_RE.test(cleanNew);

  const prevDomains = extractTopicDomains(prevPrompt);
  const newDomains = extractTopicDomains(cleanNew);
  let hasDomainOverlap = false;
  if (prevDomains.size > 0 && newDomains.size > 0) {
    for (const d of newDomains) {
      if (prevDomains.has(d)) {
        hasDomainOverlap = true;
        break;
      }
    }
  }
  const isDisjointDomain = prevDomains.size > 0 && newDomains.size > 0 && !hasDomainOverlap;
  const isFreshDomainTaskOverGeneric =
    prevDomains.size === 0 &&
    newDomains.size > 0 &&
    cleanNew.length >= 20 &&
    !/^(?:结果|顺便|还有|对了|再把|把|输出|格式|记得)/i.test(cleanNew);

  if (!hasContinuationPronoun && overlap.count === 0 && (isDisjointDomain || isFreshDomainTaskOverGeneric)) {
    return {
      action: 'parallel',
      targetMsg,
      prevPrompt,
      reason: 'zero_overlap_independent_task',
    };
  }

  // 5. Progressive condition with lexical overlap or team task -> guide without killing #1
  return {
    action: 'guide',
    targetMsg,
    prevPrompt,
    reason: 'progressive_context_supplement',
  };
}

// =============================================================================
// DB Helper Queries
// =============================================================================

const ROOMS_ORDER_BY_SQL =
  "CASE WHEN kind = 'assistant' THEN 0 ELSE 1 END ASC, archived ASC, pinned DESC, updated_at DESC";

function sanitizeChannelName(rawName) {
  return String(rawName ?? '')
    .trim()
    .replace(/^#+\s*/, '')
    .trim();
}

const ASSISTANT_COLLAB_SPAWN_RE =
  /(?:多角色|多个角色|多\s*agent|拉群|拉个群|建群|自动建群|建个频道|新建频道|开个频道|创建频道|新建聊天室|建个聊天室|会诊|联合排查|联合排障|一起排查|协同处理|协同推进|协同排查|配合完成|协作完成|团队协作|全流程|端到端|写脚本并审核|开发并部署|全面巡检|全量巡检|安全审计并修复|(?:写|编写|开发)(?:个|一个|一份)?(?:脚本|代码|接口|模块|功能).{0,14}(?:并|再|同时).{0,10}(?:审核|复核|审查|部署|上线)|(?:审计|排查|诊断).{0,14}(?:并|再|同时).{0,10}(?:修复|加固|重构))/i;

const SPECIALIST_SPAWN_DOMAIN_KEYWORDS = Object.freeze({
  developer: [
    '代码', '开发', '编程', '重构', '接口', 'api', 'sql', 'sqlite', '前端', '后端',
    '单元测试', '编写脚本', '自动化脚本', 'shell脚本', '修复脚本', '脚本', '函数',
    'node', 'python', 'c++', 'qt', 'git', 'bug修复', 'ci', 'github actions', 'gitlab ci',
    'workflow', '工作流', '流水线', '构建', '编译', '测试', '单测', 'tests',
    '仓库', '分支', '提交', 'commit', 'pull request', 'run failed', '报错步骤', '失败日志',
  ],
  operator: [
    '运维', 'pve', '宿主机', '虚拟机', '服务器', '主机', 'docker', '容器', 'systemd',
    'nginx', 'openlucky', '反代', '反向代理', '网络', '路由', 'dns', 'headscale',
    'mesh', '组网', 'vps', '节点', '磁盘', '内存', 'cpu', '端口', '重启', '部署',
    '证书', '续签', '连通性', '排障',
  ],
  guardian: [
    '安全审计', '安全加固', '安全风险', 'waf', '防火墙', '权限', '漏洞', '加固',
    '风控', '拦截', '攻击', '密钥', '鉴权', '暴露面', '安全',
  ],
  reviewer: [
    '代码审核', '方案审核', '双路复核', '自动审核', '复核', '评审', 'code review',
    'egm', '验收', '把关', '走查', '质量审查', '审核',
  ],
  researcher: [
    '技术调研', '竞品对比', '方案对比', '对比评测', '选型', '调研', '评测报告', '市场趋势',
  ],
  office: [
    '会议纪要', '纪要', '周报', '日程', '邮件', '待办清单', '工作汇报', '报销', '排班', '往来账', '账本',
  ],
  creator: [
    '文案', '海报', '宣传', '小红书', '公众号', '分镜', '视频脚本', '广告词', '排版润色', '视觉创意',
  ],
});

export function deriveSpawnedChannelName(content = '', pageContext = null) {
  let text = String(content || '')
    .replace(/@[a-zA-Z0-9_\u4e00-\u9fa5-]{1,32}/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^#+\s*/, '')
    .trim();

  const prefixRe =
    /^(?:请|请你|麻烦|麻烦你|劳烦|帮我|帮忙|我想让你|我想请你|我想|需要你|希望你|能否|能不能|可以帮我|先帮我|拉个群|拉群|自动建群|建群|新建一个频道|新建频道|建个频道|开个频道|创建频道|新建聊天室|建个聊天室|用多角色|让多个角色|组织多角色|多角色协同|多角色配合|帮我看下|帮我看看|看下|看看)[\s，,：:、。！!；;-]*/i;

  let prev = '';
  while (text && text !== prev) {
    prev = text;
    text = text.replace(prefixRe, '').replace(/^#+\s*/, '').trim();
  }

  const clauses = text
    .split(/[。！？!?；;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  let core = clauses[0] || text;
  if (core.length < 6 && clauses[1]) {
    core = `${core}${clauses[1]}`;
  }

  core = core
    .replace(/^#+\s*/, '')
    .replace(/[`*"'“”‘’<>[\]{}()（）]/g, '')
    .replace(/\s+/g, '')
    .replace(/^[，,：:、；;—-]+|[，,：:、；;—…-]+$/g, '');

  if (core.length > 20) {
    core = core.slice(0, 20).replace(/[的与和并及或着了在把给向从到，,：:、]+$/g, '');
  }

  if (core.length < 4) {
    const viewKey =
      pageContext && pageContext.enabled !== false && pageContext.view
        ? String(pageContext.view).trim().toLowerCase()
        : '';
    const viewLabel =
      (pageContext && pageContext.enabled !== false && pageContext.label
        ? String(pageContext.label).replace(/\s+/g, '')
        : '') || (viewKey ? String(PAGE_VIEW_LABELS[viewKey] || viewKey).replace(/\s+/g, '') : '');
    if (viewLabel) {
      core = `${viewLabel}${core || '协同处理'}`.replace(/^#+/, '').slice(0, 20);
    } else if (core) {
      core = `${core}多角色协同`.slice(0, 20);
    } else {
      core = '多角色协同任务';
    }
  }

  if (core.length < 4) {
    core = `${core}协同任务`.slice(0, 20);
  }
  return core.slice(0, 20);
}

export function evaluateAssistantChannelSpawn({
  content = '',
  roles = BUILTIN_DSH_ROLES,
  pageContext = null,
  explicitRoleIds = [],
  forceSpawnChannel = false,
} = {}) {
  const cleanText = String(content || '').trim();
  const roleList = (Array.isArray(roles) && roles.length > 0 ? roles : BUILTIN_DSH_ROLES).filter(
    (r) => r.enabled !== false
  );
  const roleById = new Map(roleList.map((r) => [r.id, r]));

  const mentionedIds = [];
  const seenMention = new Set();
  for (const rawId of Array.isArray(explicitRoleIds) ? explicitRoleIds : []) {
    const clean = String(rawId || '').trim();
    const role =
      roleById.get(clean) ||
      roleList.find((r) => String(r.name || '').trim().toLowerCase() === clean.toLowerCase());
    if (role && !seenMention.has(role.id)) {
      seenMention.add(role.id);
      mentionedIds.push(role.id);
    }
  }
  for (const id of extractExplicitMentions(cleanText, roleList)) {
    if (!seenMention.has(id)) {
      seenMention.add(id);
      mentionedIds.push(id);
    }
  }

  const hasCollabCue = ASSISTANT_COLLAB_SPAWN_RE.test(cleanText);

  // Guard: explicit single @role without collaboration cues stays 1v1
  if (!forceSpawnChannel && mentionedIds.length === 1 && !hasCollabCue) {
    return {
      shouldSpawn: false,
      trigger: 'none',
      reason: 'single_role_mention',
      channelName: '',
      defaultRoleId: mentionedIds[0],
      specialistRoleIds: [],
      memberRoleIds: [],
      selectedRoles: [],
      specialistRoles: [],
    };
  }

  // Guard: pure personal note creation shorthand stays 1v1 unless forced or collab cue / multi-mention
  if (!forceSpawnChannel && !hasCollabCue && mentionedIds.length < 2 && NOTE_CREATE_INTENT_RE.test(cleanText)) {
    return {
      shouldSpawn: false,
      trigger: 'none',
      reason: 'single_note_intent',
      channelName: '',
      defaultRoleId: 'chief',
      specialistRoleIds: [],
      memberRoleIds: [],
      selectedRoles: [],
      specialistRoles: [],
    };
  }

  // Score distinct specialist domains accurately
  const lowerText = cleanText.toLowerCase();
  const domainHits = [];
  for (const role of roleList) {
    if (role.id === 'chief') continue;
    const domainKwList = SPECIALIST_SPAWN_DOMAIN_KEYWORDS[role.id] || (Array.isArray(role.keywords) ? role.keywords : []);
    let score = 0;
    const matched = [];
    for (const kw of domainKwList) {
      const cleanKw = String(kw || '').trim().toLowerCase();
      if (!cleanKw) continue;
      if (lowerText.includes(cleanKw)) {
        score += cleanKw.length >= 3 ? 2 : 1.5;
        matched.push(kw);
      }
    }
    if (score > 0) {
      domainHits.push({ role, score, matched });
    }
  }
  domainHits.sort((a, b) => b.score - a.score || b.matched.length - a.matched.length);

  const strippedLen = stripLeadingMentions(cleanText).length;
  let shouldSpawn = false;
  let trigger = 'none';
  if (Boolean(forceSpawnChannel)) {
    shouldSpawn = true;
    trigger = 'force_spawn';
  } else if (mentionedIds.length >= 2) {
    shouldSpawn = true;
    trigger = 'multi_mention';
  } else if (hasCollabCue) {
    shouldSpawn = true;
    trigger = 'collab_semantics';
  } else if (strippedLen >= 14 && domainHits.length >= 2) {
    shouldSpawn = true;
    trigger = 'multi_domain';
  }

  if (!shouldSpawn) {
    return {
      shouldSpawn: false,
      trigger: 'none',
      reason: 'single_intent_1v1',
      channelName: '',
      defaultRoleId: 'chief',
      specialistRoleIds: [],
      memberRoleIds: [],
      selectedRoles: [],
      specialistRoles: [],
    };
  }

  // Assemble 2~4 specialist roles + chief
  const specialistRoleIds = [];
  const addSpecialist = (id) => {
    if (!id || id === 'chief' || !roleById.has(id)) return;
    if (!specialistRoleIds.includes(id) && specialistRoleIds.length < 4) {
      specialistRoleIds.push(id);
    }
  };

  for (const id of mentionedIds) {
    addSpecialist(id);
  }
  for (const hit of domainHits) {
    addSpecialist(hit.role.id);
  }

  // Infer extra implied roles from collab phrases (e.g. "审核"/"部署"/"全面巡检")
  if (/审核|复核|审查|把关|egm/i.test(cleanText)) addSpecialist('reviewer');
  if (/安全|审计|加固|waf|权限|防火墙/i.test(cleanText)) addSpecialist('guardian');
  if (/部署|上线|巡检|排障|宿主机|容器|网络|pve/i.test(cleanText)) addSpecialist('operator');
  if (/脚本|代码|开发|接口|重构|\bci\b|github\s*actions|gitlab\s*ci|工作流|workflow|流水线|构建|测试|仓库|分支|提交|commit|run\s+failed/i.test(cleanText)) {
    addSpecialist('developer');
  }

  const activePageView =
    pageContext && typeof pageContext === 'object' && pageContext.enabled !== false && pageContext.view
      ? String(pageContext.view).trim().toLowerCase()
      : '';
  const mappedPageRole = activePageView ? PAGE_CONTEXT_ROLE_MAP[activePageView] || '' : '';
  if (specialistRoleIds.length < 2 && mappedPageRole && mappedPageRole !== 'chief' && mappedPageRole !== 'reviewer') {
    addSpecialist(mappedPageRole);
  }

  // Ensure at least 2 specialist roles (NEVER pad reviewer into turn-1 root-cause diagnosis!)
  const padCandidates =
    specialistRoleIds[0] === 'developer'
      ? ['operator', 'researcher', 'guardian']
      : specialistRoleIds[0] === 'operator'
        ? ['developer', 'guardian', 'researcher']
        : ['developer', 'operator', 'guardian', 'researcher'];
  for (const cand of padCandidates) {
    if (specialistRoleIds.length >= 2) break;
    addSpecialist(cand);
  }
  for (const r of roleList) {
    if (specialistRoleIds.length >= 2) break;
    if (r.id === 'reviewer') continue;
    addSpecialist(r.id);
  }

  const defaultRoleId = specialistRoleIds[0] || 'developer';
  const memberRoleIds = [
    ...(roleById.has('chief') ? ['chief'] : []),
    ...specialistRoleIds,
  ];
  const selectedRoles = memberRoleIds.map((id) => roleById.get(id)).filter(Boolean);
  const specialistRoles = specialistRoleIds.map((id) => roleById.get(id)).filter(Boolean);
  const specialistNames = specialistRoles.map((r) => r.name);
  const channelName = deriveSpawnedChannelName(cleanText, pageContext);

  const reason =
    trigger === 'force_spawn'
      ? `用户指定拉起多角色频道协同（${specialistNames.join('、')}）`
      : trigger === 'multi_mention'
        ? `显式 @ 多位专长角色协同（${specialistNames.join('、')}）`
        : trigger === 'collab_semantics'
          ? `识别到多角色协同指令，自动编排 ${specialistNames.join('、')} 联合推进`
          : `识别到跨领域复杂任务，自动拉入 ${specialistNames.join('、')} 协同推进`;

  return {
    shouldSpawn: true,
    trigger,
    reason,
    channelName,
    defaultRoleId,
    specialistRoleIds,
    memberRoleIds,
    selectedRoles,
    specialistRoles,
  };
}

function enrichMessagesWithSpawnedChannels(db, messages = []) {
  if (!db?.db || !Array.isArray(messages) || messages.length === 0) return messages;
  const hasAnySpawn = messages.some((m) => m?.spawnedChannel?.roomId);
  if (!hasAnySpawn) return messages;

  const roomStmt = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?');
  const msgCountStmt = db.db.prepare(
    "SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ? AND sender_type != 'divider'"
  );
  const runningStmt = db.db.prepare(
    "SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND status IN ('queued','running')"
  );
  const pendingApprovalStmt = db.db.prepare(
    "SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND status IN ('approval_required','waiting_approval')"
  );
  const lastMsgStmt = db.db.prepare(
    "SELECT content, created_at, updated_at, sender_name FROM agent_chat_messages WHERE room_id = ? AND sender_type != 'divider' ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1"
  );

  const cache = new Map();
  return messages.map((m) => {
    const chId = m?.spawnedChannel?.roomId;
    if (!chId) return m;

    let liveInfo = cache.get(chId);
    if (!liveInfo) {
      const chRow = roomStmt.get(chId) || null;
      if (chRow) {
        const runningCount = runningStmt.get(chId)?.cnt || 0;
        const pendingApprovalCount = pendingApprovalStmt.get(chId)?.cnt || 0;
        const messageCount = msgCountStmt.get(chId)?.cnt || 0;
        const lastMsg = lastMsgStmt.get(chId) || null;
        liveInfo = {
          chRow,
          runningCount,
          pendingApprovalCount,
          messageCount,
          lastMessagePreview: lastMsg
            ? String(lastMsg.content || '').replace(/\s+/g, ' ').trim().slice(0, 100)
            : '',
        };
      } else {
        liveInfo = {
          chRow: null,
          runningCount: 0,
          pendingApprovalCount: 0,
          messageCount: 0,
          lastMessagePreview: '',
        };
      }
      cache.set(chId, liveInfo);
    }

    const enrichedSpawn = {
      ...m.spawnedChannel,
      exists: Boolean(liveInfo.chRow),
      name: liveInfo.chRow?.name || m.spawnedChannel.name,
      archived: Boolean(liveInfo.chRow?.archived),
      runningCount: liveInfo.runningCount,
      pendingApprovalCount: liveInfo.pendingApprovalCount,
      messageCount: liveInfo.messageCount,
      lastMessagePreview: liveInfo.lastMessagePreview,
      updatedAt: liveInfo.chRow?.updated_at || m.spawnedChannel.createdAt,
    };

    return {
      ...m,
      spawnedChannel: enrichedSpawn,
      meta: m.meta && typeof m.meta === 'object' ? { ...m.meta, spawnedChannel: enrichedSpawn } : m.meta,
    };
  });
}

function syncSpawnedChannelInParentMessages(db, { roomId, newName, archived, spawnedByMsgId = '', ts = nowIso() }) {
  if (!db?.db || !roomId) return;
  const candidates = db.db
    .prepare('SELECT id, room_id, meta_json FROM agent_chat_messages WHERE id = ? OR meta_json LIKE ?')
    .all(spawnedByMsgId || '', `%${roomId}%`);
  const updateStmt = db.db.prepare(
    'UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?'
  );
  for (const row of candidates) {
    const meta = parseJsonSafe(row.meta_json, null);
    if (!meta || typeof meta !== 'object' || !meta.spawnedChannel) continue;
    if (meta.spawnedChannel.roomId !== roomId) continue;
    const nextSpawned = {
      ...meta.spawnedChannel,
      ...(newName !== undefined ? { name: newName } : {}),
      ...(archived !== undefined ? { archived: Boolean(archived) } : {}),
    };
    updateStmt.run(JSON.stringify({ ...meta, spawnedChannel: nextSpawned }), ts, row.id);
    if (row.room_id) {
      emitAgentChatEvent('message_updated', { roomId: row.room_id, messageId: row.id, at: ts });
    }
  }
}

// =============================================================================
// Single-Chat Subagent Orchestration, In-Session Reuse & ACP Event Observation
// =============================================================================

const SUBAGENT_EVENT_TOOL_RE = /\b(?:invoke_subagent|spawn_agent|delegate_task|subagent)\b/i;
const SUBAGENT_DETAIL_MARKER_RE = /\b(?:invoke_subagent|spawn_agent|delegate_task|subagent[_-]?id)\b|\bsubagent\s*[:=(]/i;
const SUBAGENT_TERMINAL_HINT_RE =
  /\b(?:completed|done|finished|succeeded|success|readonly|failed|error|timeout|cancelled|canceled|aborted|denied|expired)\b|已完成|已结束|已停止|失败/i;

export function parseSubagentSlashCommand(rawText = '') {
  const text = String(rawText ?? '').trim();
  if (!/^\/subagent(?:\s|$)/i.test(text)) {
    return { matched: false, forceNew: false, roleRef: '', prompt: '', error: '' };
  }
  let rest = text.replace(/^\/subagent\b/i, '').trim();
  let forceNew = false;
  let roleRef = '';
  let progressed = true;
  while (progressed && rest) {
    progressed = false;
    const newMatch = rest.match(/^--new(?:\s+|$)/i);
    if (newMatch) {
      forceNew = true;
      rest = rest.slice(newMatch[0].length).trim();
      progressed = true;
      continue;
    }
    const roleMatch = rest.match(/^@([^\s]+)(?:\s+|$)/u);
    if (roleMatch && !roleRef) {
      roleRef = String(roleMatch[1] || '').trim();
      rest = rest.slice(roleMatch[0].length).trim();
      progressed = true;
      continue;
    }
  }
  const prompt = rest.trim();
  if (!prompt) {
    return {
      matched: true,
      forceNew,
      roleRef,
      prompt: '',
      error: '请填写要交给子代理处理的任务内容',
    };
  }
  return {
    matched: true,
    forceNew,
    roleRef,
    prompt,
    error: '',
  };
}

export function extractSubagentSummary(text = '', maxLen = 180) {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  const withoutFences = raw
    .replace(/```[a-zA-Z0-9_-]*\r?\n?([\s\S]*?)```/g, (_, inner) => {
      const compactInner = String(inner || '').replace(/\s+/g, ' ').trim();
      return compactInner ? ` ${compactInner.slice(0, 60)} ` : ' ';
    })
    .replace(/```/g, ' ');
  const lines = withoutFences
    .split(/\r?\n+/)
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
  const joined = lines.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return '';
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 1)}…` : joined;
}

function normalizeObservedEventTimestamp(rawAt, fallbackTs = '') {
  if (rawAt === null || rawAt === undefined || rawAt === '') return fallbackTs || nowIso();
  if (typeof rawAt === 'number' && Number.isFinite(rawAt)) {
    const ms = rawAt > 1e12 ? rawAt : rawAt * 1000;
    return new Date(ms).toISOString();
  }
  const num = Number(rawAt);
  if (Number.isFinite(num) && num > 0 && /^\d+(?:\.\d+)?$/.test(String(rawAt).trim())) {
    const ms = num > 1e12 ? num : num * 1000;
    return new Date(ms).toISOString();
  }
  const parsed = Date.parse(String(rawAt));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallbackTs || nowIso();
}

function normalizeSubagentRoleKey(raw = '', fallback = 'researcher') {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\u4e00-\u9fa5-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

export function extractObservedAcpSubagents(events = []) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const byExternalId = new Map();
  const order = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') continue;

    const subObj = ev.subagent && typeof ev.subagent === 'object' ? ev.subagent : null;
    const rawTool = String(ev.tool || ev.name || ev.type || '').trim();
    const rawStatus = String(ev.status || ev.state || '').trim();
    const rawDetail = String(ev.detail || ev.output || ev.message || '').trim();
    const hasStructuredSubagent = Boolean(String(ev.subagentId || '').trim() || subObj);
    const hasToolOrDetailMatch =
      SUBAGENT_EVENT_TOOL_RE.test(rawTool) ||
      SUBAGENT_EVENT_TOOL_RE.test(rawStatus) ||
      SUBAGENT_DETAIL_MARKER_RE.test(rawDetail);

    if (!hasStructuredSubagent && !hasToolOrDetailMatch) continue;

    const idFromDetail =
      rawDetail.match(/(?:subagent[_-]?id|agent[_-]?id|task[_-]?id|\bid)\s*[:=]\s*["']?([a-zA-Z0-9._:/-]+)["']?/i)?.[1] ||
      '';
    const roleDetailMatch = rawDetail.match(
      /(?:role[_-]?key|role|agent|name|title)\s*[:=]\s*(?:"([^"\n]{1,48})"|'([^'\n]{1,48})'|([^\s,;)\]]{1,48}))/i
    );
    const roleFromDetail = (roleDetailMatch?.[1] || roleDetailMatch?.[2] || roleDetailMatch?.[3] || '').trim();
    const outputFromDetail =
      rawDetail.match(/(?:summary|output|result)\s*[:=]\s*(.+)$/i)?.[1]?.trim() || '';

    const externalId = String(
      ev.subagentId ||
        subObj?.id ||
        subObj?.subagentId ||
        ev.callId ||
        ev.toolCallId ||
        idFromDetail ||
        (roleFromDetail ? `acp-role-${normalizeSubagentRoleKey(roleFromDetail, 'subagent')}` : '') ||
        `acp-ev-${ev.seq ?? i}`
    ).trim();
    if (!externalId) continue;

    const evAt = normalizeObservedEventTimestamp(ev.at || subObj?.at || subObj?.updatedAt, nowIso());
    const rawSubStatus = String(subObj?.state || subObj?.status || rawStatus || '').trim().toLowerCase();
    const isTerminal =
      SUBAGENT_TERMINAL_HINT_RE.test(rawSubStatus) ||
      Boolean(subObj?.finishedAt || subObj?.done || subObj?.completed) ||
      (!rawSubStatus && SUBAGENT_TERMINAL_HINT_RE.test(rawDetail));
    const nextState = isTerminal ? 'readonly' : 'running';

    const rawTitle = String(
      subObj?.title || subObj?.name || ev.subagentTitle || ev.subagentName || roleFromDetail || subObj?.role || ev.role || ''
    )
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 32);
    const rawRoleKey = String(
      subObj?.roleKey || subObj?.roleId || subObj?.role || ev.roleKey || ev.roleId || ev.role || roleFromDetail || 'acp'
    ).trim();
    const rawModel = String(subObj?.model || ev.model || '').trim().slice(0, 128);
    const stepCandidate = String(
      subObj?.latestStep || subObj?.detail || outputFromDetail || rawDetail || subObj?.status || rawStatus || ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
    const summaryCandidate = extractSubagentSummary(
      subObj?.summary || subObj?.output || outputFromDetail || (isTerminal ? rawDetail : ''),
      180
    );

    const existing = byExternalId.get(externalId);
    if (!existing) {
      const entry = {
        externalId,
        title: rawTitle || 'ACP 子代理',
        roleKey: normalizeSubagentRoleKey(rawRoleKey, 'acp'),
        state: nextState,
        summary: summaryCandidate || (isTerminal ? stepCandidate : ''),
        latestStep: stepCandidate,
        model: rawModel,
        startedAt: normalizeObservedEventTimestamp(subObj?.startedAt, evAt),
        updatedAt: evAt,
        finishedAt: isTerminal ? normalizeObservedEventTimestamp(subObj?.finishedAt, evAt) : '',
      };
      byExternalId.set(externalId, entry);
      order.push(externalId);
    } else {
      if (rawTitle && (existing.title === 'ACP 子代理' || rawTitle.length > 0)) {
        existing.title = rawTitle;
      }
      if (rawRoleKey && existing.roleKey === 'acp') {
        existing.roleKey = normalizeSubagentRoleKey(rawRoleKey, 'acp');
      }
      if (rawModel) existing.model = rawModel;
      if (stepCandidate) existing.latestStep = stepCandidate;
      if (summaryCandidate) existing.summary = summaryCandidate;
      existing.updatedAt = evAt;
      if (nextState === 'readonly') {
        existing.state = 'readonly';
        existing.finishedAt = normalizeObservedEventTimestamp(subObj?.finishedAt, evAt);
        if (!existing.summary && existing.latestStep) {
          existing.summary = extractSubagentSummary(existing.latestStep, 180);
        }
      }
    }
  }

  return order.map((id) => byExternalId.get(id)).filter(Boolean);
}

const SUBAGENTS_ORDER_BY_SQL =
  "CASE WHEN subagent_state = 'running' THEN 0 ELSE 1 END ASC, updated_at DESC, created_at DESC";

function listSubagentsForParent(db, parentRoomId, { includeArchived = false, unreadMap = null } = {}) {
  if (!db?.db || !parentRoomId) return [];
  const parentRow = db.db
    .prepare('SELECT id, kind FROM agent_chat_rooms WHERE id = ?')
    .get(parentRoomId);
  if (!parentRow || (parentRow.kind !== 'assistant' && parentRow.kind !== 'dm')) {
    return [];
  }
  const rows = db.db
    .prepare(
      includeArchived
        ? `SELECT * FROM agent_chat_rooms WHERE kind = 'subagent' AND parent_room_id = ? ORDER BY ${SUBAGENTS_ORDER_BY_SQL}`
        : `SELECT * FROM agent_chat_rooms WHERE kind = 'subagent' AND parent_room_id = ? AND archived = 0 ORDER BY ${SUBAGENTS_ORDER_BY_SQL}`
    )
    .all(parentRoomId)
    .map(mapRoomRow);
  return enrichRoomsWithSessionStats(db, rows, unreadMap);
}

function buildSubagentsByParentMap(db, { includeArchived = false, unreadMap = null } = {}) {
  const result = {};
  if (!db?.db) return result;
  const validParents = new Set(
    db.db
      .prepare("SELECT id FROM agent_chat_rooms WHERE kind IN ('assistant', 'dm')")
      .all()
      .map((r) => r.id)
      .filter(Boolean)
  );
  if (validParents.size === 0) return result;

  const rawSubagents = db.db
    .prepare(
      includeArchived
        ? `SELECT * FROM agent_chat_rooms WHERE kind = 'subagent' ORDER BY ${SUBAGENTS_ORDER_BY_SQL}`
        : `SELECT * FROM agent_chat_rooms WHERE kind = 'subagent' AND archived = 0 ORDER BY ${SUBAGENTS_ORDER_BY_SQL}`
    )
    .all()
    .map(mapRoomRow)
    .filter((r) => r && r.parentRoomId && validParents.has(r.parentRoomId));

  const enriched = enrichRoomsWithSessionStats(db, rawSubagents, unreadMap);
  for (const sub of enriched) {
    if (!result[sub.parentRoomId]) result[sub.parentRoomId] = [];
    result[sub.parentRoomId].push(sub);
  }
  return result;
}

function upsertDelegatedSubagentCardInParentMessage(
  db,
  { parentRoomId, parentMessageId, cardEntry, ts = nowIso() }
) {
  if (!db?.db || !parentRoomId || !parentMessageId || !cardEntry?.subagentId) return null;
  const row = db.db
    .prepare('SELECT id, room_id, meta_json FROM agent_chat_messages WHERE id = ? AND room_id = ?')
    .get(parentMessageId, parentRoomId);
  if (!row) return null;
  const meta = parseJsonSafe(row.meta_json, {}) || {};
  const list = Array.isArray(meta.delegatedSubagents) ? [...meta.delegatedSubagents] : [];
  const existingIdx = list.findIndex((item) => item && item.subagentId === cardEntry.subagentId);
  if (existingIdx >= 0) {
    list[existingIdx] = { ...list[existingIdx], ...cardEntry };
  } else {
    list.push(cardEntry);
  }
  const nextMeta = { ...meta, delegatedSubagents: list };
  db.db
    .prepare('UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(nextMeta), ts, parentMessageId);
  emitAgentChatEvent('message_updated', {
    roomId: parentRoomId,
    messageId: parentMessageId,
    at: ts,
  });
  return mapMessageRow(
    db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(parentMessageId)
  );
}

function updateSubagentCardsInParentRoom(
  db,
  { parentRoomId, subagentId, spawnedByMsgId = '', patch = {}, ts = nowIso() }
) {
  if (!db?.db || !parentRoomId || !subagentId) return [];
  const candidates = db.db
    .prepare(
      'SELECT id, room_id, meta_json FROM agent_chat_messages WHERE room_id = ? AND (id = ? OR meta_json LIKE ?) ORDER BY created_at DESC, rowid DESC'
    )
    .all(parentRoomId, spawnedByMsgId || '', `%${subagentId}%`);
  const updateStmt = db.db.prepare(
    'UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?'
  );
  const updatedIds = [];
  for (const row of candidates) {
    const meta = parseJsonSafe(row.meta_json, null);
    if (!meta || typeof meta !== 'object' || !Array.isArray(meta.delegatedSubagents)) continue;
    let changed = false;
    const nextList = meta.delegatedSubagents.map((entry) => {
      if (!entry || entry.subagentId !== subagentId) return entry;
      changed = true;
      return { ...entry, ...patch };
    });
    if (!changed) continue;
    updateStmt.run(JSON.stringify({ ...meta, delegatedSubagents: nextList }), ts, row.id);
    emitAgentChatEvent('message_updated', {
      roomId: parentRoomId,
      messageId: row.id,
      at: ts,
    });
    updatedIds.push(row.id);
  }
  return updatedIds;
}

export function syncSubagentTerminalState(
  db,
  { roomId, messageId = '', status = '', content = '', traces = null, modelUsed = '', ts = nowIso() } = {}
) {
  if (!db?.db || !roomId) return null;
  const subRow = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(roomId);
  if (!subRow || subRow.kind !== 'subagent') return null;

  const normStatus = String(status || '').trim().toLowerCase();
  let nextState = '';
  if (normStatus === 'completed') {
    nextState = subRow.subagent_source === 'acp_observed' ? 'readonly' : 'standby';
  } else if (normStatus === 'cancelled') {
    nextState = 'cancelled';
  } else if (
    normStatus === 'failed' ||
    normStatus === 'error' ||
    normStatus === 'denied' ||
    normStatus === 'expired'
  ) {
    nextState = 'failed';
  } else {
    return null;
  }

  let effectiveContent = String(content || '');
  let effectiveTraces = Array.isArray(traces) ? traces : null;
  let effectiveModel = String(modelUsed || '').trim();
  if (messageId && (!effectiveContent || !effectiveTraces || !effectiveModel)) {
    const msgRow = db.db
      .prepare('SELECT content, traces_json, meta_json FROM agent_chat_messages WHERE id = ?')
      .get(messageId);
    if (msgRow) {
      if (!effectiveContent) effectiveContent = String(msgRow.content || '');
      if (!effectiveTraces) effectiveTraces = parseJsonSafe(msgRow.traces_json, []);
      if (!effectiveModel) {
        const msgMeta = parseJsonSafe(msgRow.meta_json, {});
        effectiveModel = String(msgMeta?.modelUsed || msgMeta?.acpModel || '').trim();
      }
    }
  }

  const derivedSummary =
    effectiveContent && !isPlaceholderAgentContent(effectiveContent)
      ? extractSubagentSummary(effectiveContent, 180)
      : '';
  const nextSummary =
    derivedSummary ||
    String(subRow.subagent_summary || '').trim() ||
    (nextState === 'cancelled'
      ? '子代理执行已中止'
      : nextState === 'failed'
        ? '子代理执行失败'
        : '');

  let latestStep = '';
  if (Array.isArray(effectiveTraces) && effectiveTraces.length > 0) {
    for (let i = effectiveTraces.length - 1; i >= 0; i--) {
      const tr = effectiveTraces[i];
      if (!tr || isLifecycleOnlyTraceEntry(tr)) continue;
      const out = String(tr.output || tr.detail || tr.tool || '').replace(/\s+/g, ' ').trim();
      if (out) {
        latestStep = out.slice(0, 140);
        break;
      }
    }
  }
  if (!latestStep) {
    latestStep =
      nextState === 'standby'
        ? '已完成并进入待命'
        : nextState === 'cancelled'
          ? '已停止'
          : nextState === 'failed'
            ? '执行失败'
            : '已完成';
  }

  db.db
    .prepare(
      'UPDATE agent_chat_rooms SET subagent_state = ?, subagent_summary = ?, updated_at = ? WHERE id = ?'
    )
    .run(nextState, nextSummary, ts, roomId);

  const updatedSubagent = getRoomById(db, roomId);
  const parentRoomId = String(subRow.parent_room_id || '').trim();
  const spawnedByMsgId = String(subRow.spawned_by_msg_id || '').trim();
  const updatedParentMsgIds = parentRoomId
    ? updateSubagentCardsInParentRoom(db, {
        parentRoomId,
        subagentId: roomId,
        spawnedByMsgId,
        patch: {
          state: nextState,
          summary: nextSummary,
          latestStep,
          finishedAt: ts,
          reuseCount: Number(updatedSubagent?.reuseCount || 0),
          ...(effectiveModel ? { model: effectiveModel } : {}),
        },
        ts,
      })
    : [];

  emitAgentChatEvent('subagent_updated', {
    parentRoomId,
    subagentId: roomId,
    subagent: updatedSubagent,
    parentMessageId: updatedParentMsgIds[0] || spawnedByMsgId,
    action: nextState,
    at: ts,
  });
  return updatedSubagent;
}

export function syncObservedAcpSubagents(
  db,
  { parentRoomId, parentMessageId, dshTaskId = '', events = [], parentTerminal = false, ts = nowIso() } = {}
) {
  if (!db?.db || !parentRoomId || !parentMessageId) return [];
  const parentRow = db.db
    .prepare('SELECT id, kind, default_role_id, context_budget_tokens, continuous_window_sec, idle_split_minutes FROM agent_chat_rooms WHERE id = ?')
    .get(parentRoomId);
  if (!parentRow || (parentRow.kind !== 'assistant' && parentRow.kind !== 'dm')) {
    return [];
  }

  const observed = extractObservedAcpSubagents(events);
  if (observed.length === 0) return [];

  const syncedSubagents = [];
  const defaultRoleId = parentRow.default_role_id || 'chief';

  for (const item of observed) {
    const hash = crypto
      .createHash('sha1')
      .update(`${parentRoomId}:${dshTaskId || parentMessageId}:${item.externalId}`)
      .digest('hex')
      .slice(0, 12);
    const subagentId = `room-acp-${hash}`;
    const effectiveState = item.state === 'readonly' || parentTerminal ? 'readonly' : 'running';
    const effectiveSummary = item.summary || (effectiveState === 'readonly' ? extractSubagentSummary(item.latestStep, 180) : '');
    const existingRow = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(subagentId);
    let action = '';

    if (!existingRow) {
      db.db
        .prepare(`
          INSERT INTO agent_chat_rooms (
            id, name, description, default_role_id, member_role_ids_json,
            auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
            idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
            dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
            archived, session_group_id, subagent_source, subagent_role_key, subagent_state,
            subagent_summary, reuse_count, model_override, last_read_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, '', '', ?, 0, 'subagent', 'acp_observed', ?, ?, 0, ?, 'acp_observed', ?, ?, ?, 0, ?, ?, ?, ?)
        `)
        .run(
          subagentId,
          item.title || 'ACP 子代理',
          `底层 ACP 观测子代理（${item.externalId}）`,
          defaultRoleId,
          JSON.stringify([defaultRoleId]),
          Number(parentRow.context_budget_tokens || 12000),
          Number(parentRow.continuous_window_sec || 180),
          Number(parentRow.idle_split_minutes || 30),
          defaultRoleId,
          `conv-${subagentId}`,
          parentRoomId,
          parentMessageId,
          `subagent-of-${parentRoomId}`,
          item.roleKey || 'acp',
          effectiveState,
          effectiveSummary,
          item.model || '',
          ts,
          item.startedAt || ts,
          ts
        );
      action = 'created';
    } else {
      const nextName = item.title && item.title !== 'ACP 子代理' ? item.title : existingRow.name;
      const nextModel = item.model || existingRow.model_override || '';
      const nextSummary = effectiveSummary || existingRow.subagent_summary || '';
      const changed =
        existingRow.subagent_state !== effectiveState ||
        existingRow.subagent_summary !== nextSummary ||
        existingRow.name !== nextName ||
        existingRow.model_override !== nextModel;
      if (changed) {
        db.db
          .prepare(`
            UPDATE agent_chat_rooms
            SET name = ?, subagent_state = ?, subagent_summary = ?, model_override = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(nextName, effectiveState, nextSummary, nextModel, ts, subagentId);
        action = effectiveState;
      }
    }

    const subagent = getRoomById(db, subagentId);
    syncedSubagents.push(subagent);

    const cardEntry = {
      subagentId,
      title: subagent.name,
      roleId: subagent.defaultRoleId,
      roleName: subagent.name,
      source: 'acp_observed',
      state: effectiveState,
      reuseCount: 0,
      model: subagent.modelOverride || '',
      promptPreview: item.latestStep || subagent.description || '',
      summary: subagent.subagentSummary || effectiveSummary,
      latestStep: item.latestStep || (effectiveState === 'readonly' ? 'ACP 子代理执行完毕（只读透视）' : 'ACP 子代理运行中…'),
      startedAt: item.startedAt || subagent.createdAt || ts,
      finishedAt: effectiveState === 'readonly' ? item.finishedAt || ts : '',
    };

    const parentMsgRow = db.db
      .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ? AND room_id = ?')
      .get(parentMessageId, parentRoomId);
    const prevParentMeta = parentMsgRow ? parseJsonSafe(parentMsgRow.meta_json, {}) : {};
    const prevList = Array.isArray(prevParentMeta?.delegatedSubagents) ? prevParentMeta.delegatedSubagents : [];
    const prevEntry = prevList.find((e) => e && e.subagentId === subagentId);
    const cardChanged = !prevEntry || JSON.stringify(prevEntry) !== JSON.stringify({ ...prevEntry, ...cardEntry });

    if (cardChanged) {
      upsertDelegatedSubagentCardInParentMessage(db, {
        parentRoomId,
        parentMessageId,
        cardEntry,
        ts,
      });
    }
    if (action || cardChanged) {
      emitAgentChatEvent('subagent_updated', {
        parentRoomId,
        subagentId,
        subagent,
        parentMessageId,
        action: action || effectiveState,
        at: ts,
      });
    }
  }

  return syncedSubagents;
}

function makeSubagentHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export async function spawnOrReuseSubagent({
  db,
  dsh,
  ctx = null,
  actor = 'admin',
  parentRoom,
  prompt = '',
  title = '',
  roleId = '',
  roleRef = '',
  roleKey = '',
  modelOverride = '',
  reuseSubagentId = '',
  autoReuse = true,
  forceNew = false,
  spawnedByMsgId = '',
  fromSlashCommand = false,
  slashRawContent = '',
  nowMs = Date.now(),
} = {}) {
  if (!db?.db || !parentRoom) {
    throw makeSubagentHttpError(404, '父会话不存在');
  }
  if (parentRoom.kind === 'channel') {
    throw makeSubagentHttpError(400, '仅单聊会话支持派发子代理');
  }
  if (parentRoom.kind === 'subagent') {
    throw makeSubagentHttpError(400, '不支持在子代理内再嵌套派生子代理');
  }
  if (parentRoom.kind !== 'assistant' && parentRoom.kind !== 'dm') {
    throw makeSubagentHttpError(400, '仅单聊会话支持派发子代理');
  }

  const cleanPrompt = String(prompt ?? '').trim();
  if (!cleanPrompt) {
    throw makeSubagentHttpError(400, '请填写要交给子代理处理的任务内容');
  }
  if (cleanPrompt.length > 12000) {
    throw makeSubagentHttpError(400, '子代理任务内容不能超过 12000 个字符');
  }

  const cleanTitleInput = String(title ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  if (cleanTitleInput.length > 32) {
    throw makeSubagentHttpError(400, '子代理名称不超过 32 个字符');
  }

  const cleanModelOverride = String(modelOverride ?? '').trim().slice(0, 128);
  const roles = await dsh.fetchRoles({ includeRemote: true });
  const enabledRoles = roles.filter((r) => r && r.enabled !== false);
  const roleById = new Map(roles.map((r) => [r.id, r]));

  const resolveTargetRole = () => {
    const requestedId = String(roleId ?? '').trim();
    if (requestedId) {
      const exact = enabledRoles.find((r) => r.id === requestedId || r.id.toLowerCase() === requestedId.toLowerCase());
      if (exact) return exact;
    }
    const requestedRef = String(roleRef ?? '').trim();
    if (requestedRef) {
      const refLower = requestedRef.toLowerCase();
      const byRef = enabledRoles.find(
        (r) =>
          r.id.toLowerCase() === refLower ||
          String(r.name || '').trim().toLowerCase() === refLower ||
          String(r.name || '').toLowerCase().includes(refLower)
      );
      if (byRef) return byRef;
    }
    if (parentRoom.kind === 'dm') {
      const dmRole = enabledRoles.find((r) => r.id === parentRoom.defaultRoleId);
      if (dmRole) return dmRole;
    }
    return (
      enabledRoles.find((r) => r.id === 'researcher') ||
      enabledRoles.find((r) => r.id === 'developer') ||
      enabledRoles.find((r) => r.id === parentRoom.defaultRoleId) ||
      enabledRoles[0] ||
      BUILTIN_DSH_ROLES[0]
    );
  };

  let targetRole = resolveTargetRole();
  const resolvedRoleKey = normalizeSubagentRoleKey(roleKey || targetRole?.id || 'researcher', 'researcher');
  const ts = nowIso(nowMs);
  const cleanReuseId = String(reuseSubagentId ?? '').trim();

  let reused = false;
  let existingSubRow = null;

  if (cleanReuseId) {
    const row = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(cleanReuseId);
    if (!row || row.kind !== 'subagent' || row.parent_room_id !== parentRoom.id) {
      throw makeSubagentHttpError(404, '目标子代理不存在或不属于当前父会话');
    }
    if (row.subagent_source === 'acp_observed') {
      throw makeSubagentHttpError(400, '底层 ACP 观测子代理暂不支持直接追问，请点击转原生子代理继续');
    }
    if (row.subagent_state === 'running') {
      throw makeSubagentHttpError(409, '目标子代理正在运行中，请等待完成或新建独立子代理');
    }
    existingSubRow = row;
    reused = true;
    if (!roleId && !roleRef && roleById.has(row.default_role_id)) {
      targetRole = roleById.get(row.default_role_id);
    }
  } else if (!forceNew && autoReuse !== false) {
    const standbyRow = db.db
      .prepare(`
        SELECT * FROM agent_chat_rooms
        WHERE parent_room_id = ?
          AND kind = 'subagent'
          AND subagent_source = 'kuro_native'
          AND subagent_role_key = ?
          AND subagent_state = 'standby'
          AND archived = 0
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1
      `)
      .get(parentRoom.id, resolvedRoleKey);
    if (standbyRow) {
      existingSubRow = standbyRow;
      reused = true;
      if (!roleId && !roleRef && roleById.has(standbyRow.default_role_id)) {
        targetRole = roleById.get(standbyRow.default_role_id);
      }
    }
  }

  let subagentId = '';
  let subagentName = '';
  let nextReuseCount = 0;
  let effectiveModelOverride = cleanModelOverride;

  if (reused && existingSubRow) {
    subagentId = existingSubRow.id;
    subagentName = cleanTitleInput || existingSubRow.name;
    nextReuseCount = Number(existingSubRow.reuse_count || 0) + 1;
    effectiveModelOverride = cleanModelOverride || String(existingSubRow.model_override || '').trim();
    db.db
      .prepare(`
        UPDATE agent_chat_rooms
        SET name = ?, subagent_state = 'running', reuse_count = ?, model_override = ?, archived = 0, updated_at = ?
        WHERE id = ?
      `)
      .run(subagentName, nextReuseCount, effectiveModelOverride, ts, subagentId);
  } else {
    const shortId = crypto.randomBytes(4).toString('hex');
    subagentId = `room-sub-${shortId}`;
    subagentName = (
      cleanTitleInput ||
      deriveCleanTitleSnippet(cleanPrompt, 16) ||
      targetRole?.name ||
      targetRole?.id ||
      '子代理'
    ).slice(0, 32);
    nextReuseCount = 0;
    db.db
      .prepare(`
        INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
          dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
          archived, session_group_id, subagent_source, subagent_role_key, subagent_state,
          subagent_summary, reuse_count, model_override, last_read_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, '', ?, 0, 'subagent', 'subagent', ?, ?, 0, ?, 'kuro_native', ?, 'running', '', 0, ?, ?, ?, ?)
      `)
      .run(
        subagentId,
        subagentName,
        cleanPrompt.replace(/\s+/g, ' ').slice(0, 200),
        targetRole.id,
        JSON.stringify([targetRole.id]),
        Number(parentRoom.contextBudgetTokens || 12000),
        Number(parentRoom.continuousWindowSec || 180),
        Number(parentRoom.idleSplitMinutes || 30),
        targetRole.id,
        ts,
        `conv-${subagentId}`,
        parentRoom.id,
        String(spawnedByMsgId || '').trim(),
        `subagent-of-${parentRoom.id}`,
        resolvedRoleKey,
        effectiveModelOverride,
        ts,
        ts,
        ts
      );
  }

  const cardEntry = {
    subagentId,
    title: subagentName,
    roleId: targetRole.id,
    roleName: targetRole.name || targetRole.id,
    source: 'kuro_native',
    state: 'running',
    reuseCount: nextReuseCount,
    model: effectiveModelOverride || targetRole.defaultModel || '',
    promptPreview: stripPreviewSnippet(cleanPrompt, 120),
    summary: reused ? String(existingSubRow?.subagent_summary || '') : '',
    latestStep: reused ? `第 ${nextReuseCount} 次唤醒续聊中…` : '已派发，正在启动独立上下文…',
    startedAt: ts,
    finishedAt: '',
  };

  let anchorMsgId = String(spawnedByMsgId || '').trim();
  let parentUserMessage = null;
  let parentMessage = null;

  if (anchorMsgId) {
    parentMessage = upsertDelegatedSubagentCardInParentMessage(db, {
      parentRoomId: parentRoom.id,
      parentMessageId: anchorMsgId,
      cardEntry,
      ts,
    });
    if (!parentMessage) {
      anchorMsgId = '';
    }
  }

  if (!anchorMsgId) {
    let parentReplyToId = '';
    if (fromSlashCommand) {
      const parentUserMsgId = generateId('msg');
      const userMsgText = String(slashRawContent || `/subagent ${cleanPrompt}`).trim();
      db.db
        .prepare(`
          INSERT INTO agent_chat_messages (
            id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
            content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
            dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
            usage_json, meta_json, created_at, updated_at
          ) VALUES (?, ?, 'user', ?, ?, '', 1, ?, 'completed', '', 'null', 'subagent_slash', '通过 /subagent 派发子代理', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
        `)
        .run(
          parentUserMsgId,
          parentRoom.id,
          actor,
          actor,
          userMsgText,
          JSON.stringify({ routeCode: 'subagent_slash', subagentId }),
          ts,
          ts
        );
      parentUserMessage = mapMessageRow(
        db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(parentUserMsgId)
      );
      parentReplyToId = parentUserMsgId;
      emitAgentChatEvent('message_created', {
        roomId: parentRoom.id,
        messageId: parentUserMsgId,
        senderType: 'user',
        roleId: '',
        status: 'completed',
        at: ts,
      });
      maybeAutoTitleSession(db, parentRoom, cleanPrompt, ts);
    }

    const parentAssistantMsgId = generateId('msg');
    const parentRoleId = parentRoom.kind === 'assistant' ? 'chief' : parentRoom.defaultRoleId || targetRole.id;
    const parentRoleObj = roleById.get(parentRoleId) || targetRole;
    const parentSenderName = resolveDisplaySenderName(parentRoleObj, parentRoom);
    const parentText = reused
      ? `已唤醒子代理「${subagentName}」继续处理（第 ${nextReuseCount} 次复用）…`
      : `已派发子代理「${subagentName}」处理任务…`;
    const parentTs = nowIso(nowMs + 1);

    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, 'completed', ?, 'null', 'subagent_delegation', ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        parentAssistantMsgId,
        parentRoom.id,
        parentRoleId,
        parentSenderName,
        parentRoleId,
        parentText,
        parentReplyToId,
        reused ? '唤醒同会话待命子代理继续执行' : '单聊派发独立子代理执行',
        JSON.stringify({
          routeCode: reused ? 'subagent_reused' : 'subagent_created',
          delegatedSubagents: [cardEntry],
        }),
        parentTs,
        parentTs
      );
    anchorMsgId = parentAssistantMsgId;
    parentMessage = mapMessageRow(
      db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(parentAssistantMsgId)
    );
    emitAgentChatEvent('message_created', {
      roomId: parentRoom.id,
      messageId: parentAssistantMsgId,
      senderType: 'agent',
      roleId: parentRoleId,
      status: 'completed',
      at: parentTs,
    });
    db.db
      .prepare('UPDATE agent_chat_rooms SET last_user_msg_at = ?, updated_at = ? WHERE id = ?')
      .run(ts, parentTs, parentRoom.id);
  }

  db.db
    .prepare('UPDATE agent_chat_rooms SET spawned_by_msg_id = ?, updated_at = ? WHERE id = ?')
    .run(anchorMsgId, ts, subagentId);

  // Insert task prompt as user message inside subagent room
  const subUserMsgId = generateId('msg');
  const subUserTs = nowIso(nowMs + 2);
  db.db
    .prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'user', ?, ?, '', 1, ?, 'completed', '', 'null', 'subagent_task', '父会话委派子代理任务', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
    `)
    .run(
      subUserMsgId,
      subagentId,
      actor,
      actor,
      cleanPrompt,
      JSON.stringify({
        parentRoomId: parentRoom.id,
        parentMessageId: anchorMsgId,
        reuseCount: nextReuseCount,
      }),
      subUserTs,
      subUserTs
    );

  const subagentUserMessage = mapMessageRow(
    db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(subUserMsgId)
  );
  emitAgentChatEvent('message_created', {
    roomId: subagentId,
    messageId: subUserMsgId,
    senderType: 'user',
    roleId: '',
    status: 'completed',
    at: subUserTs,
  });

  const subagentRoomBeforeDispatch = getRoomById(db, subagentId);
  emitAgentChatEvent('subagent_updated', {
    parentRoomId: parentRoom.id,
    subagentId,
    subagent: subagentRoomBeforeDispatch,
    parentMessageId: anchorMsgId,
    action: reused ? 'reused' : 'created',
    at: subUserTs,
  });
  emitAgentChatEvent('rooms_changed', {
    roomId: parentRoom.id,
    action: reused ? 'subagent_reused' : 'subagent_created',
    at: subUserTs,
  });

  const subExistingMessages = getRoomMessages(db, subagentId);
  const subRouting = {
    targetRoleIds: [targetRole.id],
    primaryRoleId: targetRole.id,
    routeMode: 'subagent_direct',
    reason: 'subagent_delegation',
    routeReason: `子代理直达 ${targetRole.name || targetRole.id}`,
    replyQuote: null,
    useTeam: false,
    reviewMode: '',
  };

  const configuredExecMode = getEffectiveExecutionMode(db, dsh);
  const demoModeFlag = ctx ? Boolean(ctx?.config?.demoMode) : Boolean(dsh?.config?.demoMode);
  const copilotCtx = ctx ? buildCopilotCtx(ctx, actor) : null;

  const { agentMessages: subagentAgentMessages } = await dispatchRoleMessagesInRoom({
    db,
    dsh,
    roomId: subagentId,
    updatedRoom: subagentRoomBeforeDispatch,
    roles,
    roleById,
    existingMessages: subExistingMessages,
    userMsgId: subUserMsgId,
    content: cleanPrompt,
    routing: subRouting,
    rawInFlightPolicy: 'parallel',
    forceNewSubagent: false,
    replyToMsgId: '',
    currentDividerId: subagentRoomBeforeDispatch?.dividerMsgId || '',
    pageContext: null,
    activePageSnapshot: null,
    copilotCtx,
    configuredExecMode,
    demoMode: demoModeFlag,
    modelOverride: effectiveModelOverride,
    nowMs: nowMs + 3,
  });

  const firstSubAgentMsg = subagentAgentMessages[0] || null;
  if (firstSubAgentMsg?.modelUsed) {
    updateSubagentCardsInParentRoom(db, {
      parentRoomId: parentRoom.id,
      subagentId,
      spawnedByMsgId: anchorMsgId,
      patch: { model: firstSubAgentMsg.modelUsed },
      ts: nowIso(nowMs + 4),
    });
  }

  db.addAudit({
    actor,
    module: 'agent_chat',
    action: reused ? 'reuse_subagent' : 'create_subagent',
    target: subagentId,
    detail: `${reused ? 'Reused' : 'Created'} subagent "${subagentName}" under ${parentRoom.id} (role=${targetRole.id}, reuseCount=${nextReuseCount})`,
  });

  const refreshedParentMessage = anchorMsgId
    ? mapMessageRow(db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(anchorMsgId))
    : parentMessage;

  return {
    ok: true,
    reused,
    subagent: getRoomById(db, subagentId),
    parentUserMessage,
    parentMessage: refreshedParentMessage,
    subagentUserMessage,
    subagentAgentMessages,
  };
}

function buildTailPreservingPrompt(promptContext, userBlock, maxChars = 12000) {
  const ctxStr = String(promptContext || '');
  const userStr = String(userBlock || '');
  const sep = ctxStr && userStr ? '\n\n' : '';
  if (ctxStr.length + sep.length + userStr.length <= maxChars) {
    return `${ctxStr}${sep}${userStr}`;
  }
  const minUserReserve = Math.min(userStr.length, Math.max(4000, Math.floor(maxChars * 0.6)));
  const maxUserAllowed = Math.max(minUserReserve, maxChars - 800);
  const keptUser = userStr.length <= maxUserAllowed ? userStr : userStr.slice(0, maxUserAllowed);
  const remainingForCtx = maxChars - sep.length - keptUser.length;
  if (remainingForCtx <= 64 || !ctxStr) {
    return keptUser.slice(0, maxChars);
  }
  const marker = '\n…（中间历史上下文已按预算裁剪以完整保留用户指令与附件）…\n';
  if (remainingForCtx <= marker.length + 120) {
    return `${ctxStr.slice(0, remainingForCtx)}${sep}${keptUser}`;
  }
  const headLen = Math.floor((remainingForCtx - marker.length) * 0.45);
  const tailLen = remainingForCtx - marker.length - headLen;
  const trimmedCtx = `${ctxStr.slice(0, headLen)}${marker}${ctxStr.slice(ctxStr.length - tailLen)}`;
  return `${trimmedCtx}${sep}${keptUser}`;
}

async function dispatchRoleMessagesInRoom({
  db,
  dsh,
  roomId,
  updatedRoom,
  roles,
  roleById,
  existingMessages,
  userMsgId,
  content,
  routing,
  rawInFlightPolicy = 'auto',
  forceNewSubagent = false,
  replyToMsgId = '',
  replyToMessageIds = [],
  replyToSnapshots = [],
  currentDividerId = '',
  pageContext = null,
  activePageSnapshot = null,
  copilotCtx = null,
  configuredExecMode = 'dsh_acp',
  demoMode = undefined,
  textAttachmentBlock = '',
  imageDataUrls = [],
  modelOverride = '',
  fromSessionTool = false,
  semanticDecision = null,
  preloadedModels = null,
  preflightTimings = null,
  nowMs = Date.now(),
}) {
  const agentMessages = [];
  const liveReady = dsh.isLiveReady();
  const gatewayAvailable = Boolean(dsh.isModelGatewayChatReady?.());
  const gatewayReady = !liveReady && gatewayAvailable;
  const isDemoMode = demoMode !== undefined ? Boolean(demoMode) : Boolean(dsh?.config?.demoMode);
  const isAssistantRoom = updatedRoom?.kind === 'assistant' || roomId === ASSISTANT_ROOM_ID;
  const isChitchat = isCasualGreetingOrChitchat(content);
  let modelsResp = null;
  let catalogModels = [];
  const preloadedCatalog = Array.isArray(preloadedModels)
    ? preloadedModels
    : Array.isArray(preloadedModels?.models)
      ? preloadedModels.models
      : [];
  if (preloadedCatalog.length > 0) {
    modelsResp = preloadedModels;
    catalogModels = preloadedCatalog;
  } else {
    try {
      modelsResp = await dsh.fetchModels({ forceRefresh: false });
      catalogModels = Array.isArray(modelsResp)
        ? modelsResp
        : Array.isArray(modelsResp?.models)
          ? modelsResp.models
          : [];
    } catch {
      modelsResp = null;
      catalogModels = [];
    }
  }
  const cachedGwModels = typeof dsh.getCachedGatewayModels === 'function' ? dsh.getCachedGatewayModels() : null;
  const respGatewayModels = Array.isArray(modelsResp?.gatewayModels) ? modelsResp.gatewayModels : null;
  const derivedCatalogGwModels = catalogModels
    .filter((m) => m && (m.gatewayManaged || m.gatewaySynced) && (m.id || m.modelName))
    .map((m) => ({
      modelName: String(m.modelName || m.id || '').trim(),
      providerModel: String(m.providerModel || '').trim(),
      blocked: Boolean(m.blocked || m.available === false),
    }));
  let cachedGwInfo = null;
  if (respGatewayModels && respGatewayModels.length > 0) {
    cachedGwInfo = { synced: true, models: respGatewayModels };
  } else if (derivedCatalogGwModels.length > 0) {
    cachedGwInfo = { synced: true, models: derivedCatalogGwModels };
  } else if (Array.isArray(cachedGwModels?.ids) && cachedGwModels.ids.length > 0) {
    cachedGwInfo = {
      synced: true,
      models: cachedGwModels.ids.map((id) => ({ modelName: String(id), providerModel: '', blocked: false })),
    };
  } else if (gatewayAvailable && typeof dsh.listGatewayModels === 'function') {
    try {
      cachedGwInfo = await dsh.listGatewayModels({ forceRefresh: false });
    } catch {
      cachedGwInfo = null;
    }
  }
  const resolvedGatewayModels = Array.isArray(cachedGwInfo?.models) ? cachedGwInfo.models : null;
  const cachedQuotaSummary =
    typeof dsh.getCachedHost12QuotaSummary === 'function' ? dsh.getCachedHost12QuotaSummary() : null;
  if (!cachedQuotaSummary && liveReady && typeof dsh.fetchHost12QuotaSummary === 'function') {
    void dsh.fetchHost12QuotaSummary({ force: false }).catch(() => {});
  }
  const autoRoutingPreset = getAutoRoutingPreset(db);
  const routerCatalogSets = extractRouterCatalogSets(catalogModels, {
    gwInfo: cachedGwInfo,
    cachedGwModels,
    liveReady,
    gatewayAvailable,
  });
  let overallInFlightAction = 'normal';
  let overallAffectedMsgId = '';

  const reapedIds = reapStaleInProcessMessages(db, roomId, { nowMs });
  if (reapedIds.length > 0) {
    const reapedSet = new Set(reapedIds);
    for (let i = 0; i < existingMessages.length; i++) {
      if (existingMessages[i] && reapedSet.has(existingMessages[i].id)) {
        const refreshedRow = db.db
          .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
          .get(existingMessages[i].id);
        if (refreshedRow) {
          existingMessages[i] = mapMessageRow(refreshedRow);
        }
      }
    }
  }

  const coSpeakers = (Array.isArray(routing?.targetRoleIds) ? routing.targetRoleIds : [])
    .map((rid) => {
      const r = roleById.get(rid) || { id: rid, name: rid };
      return resolveDisplaySenderName(r, updatedRoom);
    })
    .filter(Boolean);

  // Snapshot existingMessages BEFORE multi-speaker loop so speakers 2..N never see speaker 1's placeholder
  const baseExistingMessages = [...existingMessages];
  const preparedDispatches = [];
  const plannedForSeq = [];
  const baseSemanticMs = Number(preflightTimings?.semanticMs) || 0;
  const basePreflightMs = Number(preflightTimings?.preflightMs) || 0;

  for (let idx = 0; idx < routing.targetRoleIds.length; idx++) {
    const targetRoleId = routing.targetRoleIds[idx];
    const roleObj = roleById.get(targetRoleId) || {
      id: targetRoleId,
      name: targetRoleId,
      title: 'Agent',
      defaultModel: '',
    };

    const inFlightDecision = resolveInFlightPolicy({
      inFlightPolicy: rawInFlightPolicy,
      forceNewSubagent,
      messages: existingMessages,
      roleId: targetRoleId,
      newContent: content,
      replyToMsgId,
    });

    if (overallInFlightAction === 'normal' && inFlightDecision.action !== 'normal') {
      overallInFlightAction = inFlightDecision.action;
      overallAffectedMsgId = inFlightDecision.targetMsg?.id || '';
    }

    // Policy branch A: guide (do not interrupt running task; inject supplementary context)
    if (inFlightDecision.action === 'guide' && inFlightDecision.targetMsg) {
      const targetRunning = inFlightDecision.targetMsg;
      const guideTs = nowIso(nowMs + 1 + idx);
      let deliveredVia = 'local_note';
      if (liveReady && targetRunning.dshTaskId && targetRunning.dshTeam) {
        try {
          await dsh.guideTask(targetRunning.dshTaskId, content);
          deliveredVia = 'dsh_task_guide';
        } catch {
          deliveredVia = 'local_note_fallback';
        }
      }

      const freshTargetRow = db.db
        .prepare('SELECT status, traces_json, meta_json FROM agent_chat_messages WHERE id = ?')
        .get(targetRunning.id);
      const prevMeta = freshTargetRow
        ? parseJsonSafe(freshTargetRow.meta_json, {})
        : targetRunning.meta && typeof targetRunning.meta === 'object'
          ? targetRunning.meta
          : {};
      const prevGuided = Array.isArray(prevMeta.guided_notes) ? prevMeta.guided_notes : [];
      const nextGuidedNotes = [
        ...prevGuided,
        {
          text: content,
          at: guideTs,
          userMsgId,
          deliveredVia,
        },
      ];
      const nextSteering = {
        active: true,
        applied: false,
        count: nextGuidedNotes.length,
        latestText: String(content || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        latestUserMsgId: userMsgId || '',
        updatedAt: guideTs,
      };
      const nextMeta = {
        ...prevMeta,
        guided_notes: nextGuidedNotes,
        steering: nextSteering,
      };
      const prevTraces = freshTargetRow
        ? parseJsonSafe(freshTargetRow.traces_json, [])
        : Array.isArray(targetRunning.traces)
          ? targetRunning.traces
          : [];
      const nextTraces = [
        ...(Array.isArray(prevTraces) ? prevTraces : []),
        {
          id: generateId('tr'),
          tool: deliveredVia === 'dsh_task_guide' ? 'task_guide' : 'guided_note',
          output:
            deliveredVia === 'dsh_task_guide'
              ? `已通过 DSH task-guide 注入运行中团队检查点：${content.slice(0, 120)}`
              : `已在运行中任务挂载补充上下文：${content.slice(0, 120)}`,
          at: guideTs,
        },
      ];

      db.db
        .prepare('UPDATE agent_chat_messages SET traces_json = ?, meta_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(nextTraces), JSON.stringify(nextMeta), guideTs, targetRunning.id);
      emitAgentChatEvent('message_updated', {
        roomId,
        messageId: targetRunning.id,
        status: freshTargetRow?.status || targetRunning.status,
        steering: nextMeta.steering,
        at: guideTs,
      });

      if (userMsgId) {
        try {
          const userRow = db.db
            .prepare('SELECT status, meta_json FROM agent_chat_messages WHERE id = ?')
            .get(userMsgId);
          if (userRow) {
            const prevUserMeta = parseJsonSafe(userRow.meta_json, {});
            const nextUserMeta = {
              ...prevUserMeta,
              steeringTargetMsgId: targetRunning.id,
              steeringState: 'guiding',
              steeringAt: guideTs,
            };
            db.db
              .prepare('UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?')
              .run(JSON.stringify(nextUserMeta), guideTs, userMsgId);
            const refreshedUser = mapMessageRow(
              db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(userMsgId)
            );
            const uIdx = existingMessages.findIndex((m) => m.id === userMsgId);
            if (uIdx >= 0 && refreshedUser) existingMessages[uIdx] = refreshedUser;
            emitAgentChatEvent('message_updated', {
              roomId,
              messageId: userMsgId,
              status: userRow.status || 'completed',
              steeringTargetMsgId: targetRunning.id,
              steeringState: 'guiding',
              at: guideTs,
            });
          }
        } catch {
          // Non-fatal user steering metadata persistence
        }
      }

      const refreshed = mapMessageRow(
        db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(targetRunning.id)
      );
      const existIdx = existingMessages.findIndex((m) => m.id === targetRunning.id);
      if (existIdx >= 0) existingMessages[existIdx] = refreshed;
      preparedDispatches.push({ kind: 'guided', message: refreshed });
      continue;
    }

    // Policy branch B: interrupt_merge (cancel in-flight task, merge previous prompt + follow-up, inherit subagent_seq)
    let effectiveUserContent = content;
    let forcedSubagentSeq = null;
    let interruptedMsgId = '';

    if (inFlightDecision.action === 'interrupt_merge' && inFlightDecision.targetMsg) {
      const oldMsg = inFlightDecision.targetMsg;
      interruptedMsgId = oldMsg.id;
      forcedSubagentSeq = Number(oldMsg.subagentSeq || 1);

      abortActiveGatewayMessage(oldMsg.id);
      cancelDemoTimer(oldMsg.id);
      if (oldMsg.meta?.acpRunId) {
        await acpPool.cancelRun(oldMsg.meta.acpRunId, 1500).catch(() => {});
      }
      if (liveReady && oldMsg.dshTaskId) {
        try {
          await dsh.cancelTask(oldMsg.dshTaskId);
        } catch {
          // Proceed with re-dispatch even if remote cancel already settled
        }
      }

      const cancelTs = nowIso(nowMs + 1);
      const cancelReason = '已被后续连续追问打断并合并重跑';
      const oldTraces = [
        ...(Array.isArray(oldMsg.traces) ? oldMsg.traces : []),
        {
          id: generateId('tr'),
          tool: 'interrupt_merge',
          output: cancelReason,
          at: cancelTs,
        },
      ];
      db.db
        .prepare(`
          UPDATE agent_chat_messages
          SET status = 'cancelled', route_reason = ?, traces_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(cancelReason, JSON.stringify(oldTraces), cancelTs, oldMsg.id);
      emitAgentChatEvent('message_updated', {
        roomId,
        messageId: oldMsg.id,
        status: 'cancelled',
        at: cancelTs,
      });

      const existIdx = existingMessages.findIndex((m) => m.id === oldMsg.id);
      if (existIdx >= 0) {
        const refreshedCancelled = mapMessageRow(
          db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(oldMsg.id)
        );
        existingMessages[existIdx] = refreshedCancelled;
        const baseIdx = baseExistingMessages.findIndex((m) => m.id === oldMsg.id);
        if (baseIdx >= 0) baseExistingMessages[baseIdx] = refreshedCancelled;
      }

      if (inFlightDecision.prevPrompt) {
        effectiveUserContent = [
          `[上一次未完成提问]\n${inFlightDecision.prevPrompt}`,
          `[用户连续追问与补充]\n${content}`,
        ].join('\n\n');
      }
    }

    // Parse optional inline routing directive (/free, /fast, /deep, /max) and strip from prompt text
    const inlineDirectiveParsed = parseInlineRoutingDirective(effectiveUserContent);
    const inlineDirective = inlineDirectiveParsed.directive;
    if (inlineDirective && inlineDirectiveParsed.strippedText.trim()) {
      effectiveUserContent = inlineDirectiveParsed.strippedText.trim();
    }

    if (textAttachmentBlock) {
      effectiveUserContent = `${effectiveUserContent}\n\n${textAttachmentBlock}`;
    }

    // Automation-First: silently auto-compact this role's older context when > 85% budget
    try {
      const priorMsgs = baseExistingMessages.filter((m) => m.id !== userMsgId);
      if (priorMsgs.length > 0) {
        const preCheck = computeRoleContexts({
          db,
          room: updatedRoom,
          messages: priorMsgs,
          roles,
        });
        const targetRc = preCheck.roleContexts.find((rc) => rc.roleId === targetRoleId);
        if (targetRc && targetRc.pct > 85 && targetRc.canCompact) {
          await compactRolesInRoom({
            db,
            room: updatedRoom,
            messages: priorMsgs,
            roles,
            roleId: targetRoleId,
            actor: 'auto-context',
            auditAction: 'auto_compact_role_context',
          });
        }
      }
    } catch {
      // Non-fatal auto-compaction safeguard
    }

    // Assemble role-targeted context with cross-divider quote anchor + affinity tiering + role compaction + role skills
    const cleanedDirectiveText =
      inlineDirective && inlineDirectiveParsed.strippedText.trim()
        ? inlineDirectiveParsed.strippedText.trim()
        : '';
    const contextMessages = cleanedDirectiveText
      ? baseExistingMessages.map((m) =>
          m && m.id === userMsgId ? { ...m, content: cleanedDirectiveText } : m
        )
      : baseExistingMessages;
    const roleCanAccessHub = isRoleAllowedForHubData(db, targetRoleId);
    const effectiveCopilotCtxForRole = roleCanAccessHub ? copilotCtx : null;
    const effectivePageContextForRole = roleCanAccessHub ? pageContext : null;
    const effectivePageSnapshotForRole = roleCanAccessHub ? activePageSnapshot : null;
    let proactiveBrainText = '';
    try {
      const effectiveBrainRoleId = String(targetRoleId || (isAssistantRoom ? 'chief' : '')).trim() || 'chief';
      proactiveBrainText = buildProactivePromptContext(db, {
        roleId: effectiveBrainRoleId,
        query: cleanedDirectiveText || content,
        includeConcerns: isAssistantRoom || effectiveBrainRoleId === 'chief',
      });
    } catch {
      proactiveBrainText = '';
    }
    const sessionMetaAwarenessText = buildSessionMetadataAwarenessBlock(
      db,
      updatedRoom,
      roleObj,
      cleanedDirectiveText || content
    );
    const combinedBrainAndSessionText = [sessionMetaAwarenessText, proactiveBrainText]
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .join('\n\n');
    const targetRoleContextRow = getRoleContextRow(db, roomId, targetRoleId);
    const targetCompactedAfterMsgId = String(
      targetRoleContextRow?.compacted_after_msg_id ?? targetRoleContextRow?.compactedAfterMsgId ?? ''
    ).trim();
    const targetRoleSummaryText = String(
      targetRoleContextRow?.summary_text ?? targetRoleContextRow?.summaryText ?? ''
    ).trim();
    const roleContext = assembleRoomContext({
      room: updatedRoom,
      messages: contextMessages,
      roles,
      targetRoleId,
      roleContextRow: targetRoleContextRow,
      currentQuery: cleanedDirectiveText || content,
      replyToMsgId,
      replyToMessageIds,
      pageContext: effectivePageContextForRole,
      pageSnapshotText: effectivePageSnapshotForRole?.summaryText || '',
      proactiveBrainText: combinedBrainAndSessionText,
      routeMode: routing?.routeMode || '',
      nowMs,
    });
    const promptContext = roleContext.promptContext;
    const roleQuoteAnchorText = roleContext.quoteAnchorText || '';
    const roleProactiveBrainText = roleContext.proactiveBrainText || combinedBrainAndSessionText || '';
    const roleLayer2Text = roleContext.layer2Text || '';
    const roleArchivedRecallText = roleContext.archivedRecallText || '';

    // Policy branch C / Normal: allocate subagent sequence (parallel bumps #2/#3; interrupt_merge inherits old seq)
    const seqAlloc =
      forcedSubagentSeq !== null
        ? {
            subagentSeq: forcedSubagentSeq,
            isConcurrent: false,
            activeCount: 0,
            guideTargetMsgId: '',
          }
        : allocateSubagentSeq({
            messages: plannedForSeq.length > 0 ? [...existingMessages, ...plannedForSeq] : existingMessages,
            roleId: targetRoleId,
            replyToMsgId: inFlightDecision.action === 'parallel' ? '' : replyToMsgId,
          });

    const agentMsgId = generateId('msg');
    const agentTs = nowIso(nowMs + 2 + idx);
    const useTeam = Boolean(routing.useTeam && targetRoleId === 'chief');
    const reviewMode = useTeam ? routing.reviewMode : '';
    const displaySenderName = resolveDisplaySenderName(roleObj, updatedRoom);

    const effectiveIsChitchat = isChitchat && !inlineDirective;
    const isGroupSocialRoute = GROUP_SOCIAL_ROUTE_MODES.has(String(routing?.routeMode || ''));
    const isSocialFastChat = Boolean(effectiveIsChitchat || isGroupSocialRoute);
    const isLiveChiefSmartTier = Boolean(
      liveReady && gatewayAvailable && !isDemoMode && targetRoleId === 'chief' && !useTeam && isSocialFastChat
    );
    // Dynamic model & thought level decision via selectAcpTier (assistant-driven baseline)
    const tierPlan = selectAcpTier(effectiveUserContent, {
      roleId: isLiveChiefSmartTier ? '' : targetRoleId,
    });

    // Hybrid 4-tier execution dispatch priority (incorporating WSL Hermes fast-path pattern):
    // 1) Fast Streaming Model Gateway -> when gatewayAvailable & query does not require DSH host/tool execution
    // 2) DSH liveReady -> dsh_acp / dsh_role (for host ops, repo execution, vision, attachments, team tasks)
    // 3) Local ACP configured -> local_acp (agy acp)
    // 4) Unconfigured in production (!isDemoMode) or Demo mode (isDemoMode)
    const fastGatewayEligible = shouldUseFastGatewayStreaming({
      liveReady,
      gatewayAvailable,
      useTeam,
      content: effectiveUserContent,
      hasTextAttachments: Boolean(textAttachmentBlock),
      hasImages: Array.isArray(imageDataUrls) && imageDataUrls.length > 0,
      tierPlan,
      semanticDecision,
    });
    let useModelGateway = fastGatewayEligible;

    const dynamicGeminiModel = `antigravity/${tierPlan.model}`;
    let tierReason =
      useModelGateway && liveReady
        ? tierPlan.tier === 'fast'
          ? 'Hermes 快路径 → 12 号机流式网关极速直答'
          : 'Hermes 混合快路径 → 12 号机流式网关实时输出'
        : tierPlan.tier === 'deep'
          ? '复杂推理/架构/审核 → 助理动态选用深度档位 (high)'
          : targetRoleId === 'chief' && !isLiveChiefSmartTier
            ? '总管保底档位 → 最低使用 gemini-4-neon (high)'
            : tierPlan.tier === 'fast'
              ? '轻量短指令 → 助理动态选用快速档位 (low)'
              : '常规协作任务 → 助理动态选用均衡档位 (medium)';
    const disabledModelSet = new Set(getDisabledModelIds(db));
    const explicitRoomModelOverride = String(modelOverride || updatedRoom?.modelOverride || '').trim();
    const activeRoomModelOverride =
      explicitRoomModelOverride && !disabledModelSet.has(explicitRoomModelOverride)
        ? explicitRoomModelOverride
        : '';
    const isRoomPinned = Boolean(activeRoomModelOverride);
    const isAutoMode = !isRoomPinned && roleObj.autoModel === true;
    const isAutoTierEligible = isAutoMode;

    const roleManualThoughtRaw = String(roleObj?.thoughtLevel || '').trim().toLowerCase();
    const roleManualThought = VALID_THOUGHT_LEVELS.has(roleManualThoughtRaw) ? roleManualThoughtRaw : '';
    const desiredEffortForMatch =
      roleManualThought ||
      (targetRoleId === 'chief' && !isLiveChiefSmartTier
        ? 'high'
        : tierPlan.thoughtLevel || 'medium');

    const effectiveRoleDefaultModel =
      roleObj.defaultModel && !disabledModelSet.has(roleObj.defaultModel)
        ? roleObj.defaultModel
        : '';
    const effectiveDynamicModel = !disabledModelSet.has(dynamicGeminiModel)
      ? dynamicGeminiModel
      : '';
    const routerInputText = inlineDirective
      ? `/${inlineDirective} ${effectiveUserContent}`
      : effectiveUserContent;
    const naturalEsc = detectNaturalEscalationIntent(routerInputText);

    // Lookup previous assistant turn's routingMeta for multi-turn hysteresis
    let previousTurnMeta = null;
    {
      const { segment: histSeg } = getActiveSegmentAfterLastDivider(baseExistingMessages, currentDividerId);
      for (let hi = histSeg.length - 1; hi >= 0; hi--) {
        const hm = histSeg[hi];
        if (!hm || hm.senderType !== 'agent') continue;
        if (hm.status === 'cancelled' || hm.status === 'failed') continue;
        if (hm.roleId && hm.roleId !== targetRoleId) continue;
        const rm = hm.routingMeta || hm.meta?.routingMeta;
        if (rm && typeof rm === 'object' && rm.tier) {
          previousTurnMeta = rm;
          break;
        }
        if (hm.meta?.tier) {
          previousTurnMeta = { tier: hm.meta.tier, intent: '', pool: '' };
          break;
        }
      }
    }

    // Unified 4-Pool Auto-Router decision (strictly Auto mode ONLY)
    let adoptedRouteResult = null;
    let routingBadge = '';
    let routingMeta = null;
    let routingFallbackChain = [];
    let explicitSingleTurnEscalation = null;
    let initialModelHandoff = null;
    let explicitTopTierEffort = '';

    if (isAutoMode && (liveReady || gatewayAvailable) && !isDemoMode && !useTeam) {
      const allowGatewayForRouter = Boolean(fastGatewayEligible);
      const routerCandidate = routeModelRequest({
        text: routerInputText,
        roleId: targetRoleId,
        historyTokens: Number(roleContext?.contextStats?.usedTokens || 0),
        hasImages: Array.isArray(imageDataUrls) && imageDataUrls.length > 0,
        hasTextAttachments: Boolean(textAttachmentBlock),
        previousTurnMeta,
        preset: autoRoutingPreset,
        quotaSummary: cachedQuotaSummary,
        availableGatewayIds: allowGatewayForRouter ? routerCatalogSets.availableGatewayIds : new Set(),
        availableDshIds: liveReady ? routerCatalogSets.availableDshIds : new Set(),
        disabledIds: disabledModelSet,
        roleThoughtLevel: roleManualThought || '',
        circuitBreaker: defaultCircuitBreaker,
        liveReady,
        gatewayAvailable: allowGatewayForRouter,
        semanticDecision,
        nowMs,
      });

      // Avoid falling into Paid Fallback solely because a DSH-only catalog uses suffixed model IDs (e.g. *-high)
      const hasNonPaidCatalogFallback = Boolean(
        routerCandidate.isPaidFallback &&
          liveReady &&
          catalogModels.some(
            (m) =>
              m &&
              m.id &&
              m.available !== false &&
              !m.blocked &&
              !disabledModelSet.has(m.id) &&
              !isPaidApiGatewayModel(m.id) &&
              !defaultCircuitBreaker.isCoolingDown(m.id, nowMs).cooling
          )
      );

      if (routerCandidate.model && !hasNonPaidCatalogFallback) {
        adoptedRouteResult = routerCandidate;
        routingBadge = routerCandidate.routingBadge;
        routingMeta = routerCandidate.routingMeta;
        routingFallbackChain = routerCandidate.fallbackChain;
        tierReason = routerCandidate.tierReason;
        if (routerCandidate.transport === 'dsh_acp' && liveReady) {
          useModelGateway = false;
        } else if (routerCandidate.transport === 'gateway' && allowGatewayForRouter) {
          useModelGateway = true;
        }
      }
    } else if (!isAutoMode && (liveReady || gatewayAvailable) && !isDemoMode && !useTeam) {
      const fixedBaseModel = activeRoomModelOverride || effectiveRoleDefaultModel || DEFAULT_ACP_MODEL;
      const fixedBaseEffort =
        roleManualThought || extractModelEffortSuffix(fixedBaseModel) || tierPlan.thoughtLevel || 'medium';
      if (naturalEsc.isExplicitUpgradeRequest && fixedBaseModel) {
        const allowGatewayForEsc = Boolean(fastGatewayEligible);
        const escTarget = resolveEscalationTarget({
          fromModel: fixedBaseModel,
          fromTier: `L${getModelTierRank(fixedBaseModel)}`,
          targetTier: naturalEsc.targetTier || 'L4',
          roleId: targetRoleId,
          preset: autoRoutingPreset,
          quotaSummary: cachedQuotaSummary,
          availableGatewayIds: allowGatewayForEsc ? routerCatalogSets.availableGatewayIds : new Set(),
          availableDshIds: liveReady ? routerCatalogSets.availableDshIds : new Set(),
          disabledIds: disabledModelSet,
          circuitBreaker: defaultCircuitBreaker,
          liveReady,
          gatewayAvailable: allowGatewayForEsc,
          hasImages: Array.isArray(imageDataUrls) && imageDataUrls.length > 0,
          nowMs,
        });
        if (
          escTarget.canEscalate &&
          escTarget.model &&
          escTarget.model !== fixedBaseModel &&
          getModelTierRank(escTarget.model) > getModelTierRank(fixedBaseModel)
        ) {
          explicitSingleTurnEscalation = escTarget;
          initialModelHandoff = {
            stage: 'transferring',
            trigger: 'explicit_request',
            fromModel: fixedBaseModel,
            fromEffort: fixedBaseEffort,
            fromTier: `L${getModelTierRank(fixedBaseModel)}`,
            toModel: escTarget.model,
            toEffort: escTarget.effort || 'high',
            toTier: escTarget.tier || 'L4',
            reason: naturalEsc.reason || '用户明确要求本轮使用更强模型作答',
            summary: '',
            startedAt: agentTs,
            completedAt: '',
          };
          routingFallbackChain = [
            {
              model: escTarget.model,
              effort: escTarget.effort || 'high',
              transport: escTarget.transport,
              pool: escTarget.pool,
              poolLabel: escTarget.poolLabel,
              isPaidFallback: Boolean(escTarget.isPaidFallback),
            },
          ];
          routingBadge = `✦ ${escTarget.tier || 'L4'} 升级`;
          routingMeta = {
            tier: escTarget.tier || 'L4',
            tierLabel: escTarget.tierLabel || '深度架构',
            legacyTier: 'deep',
            effort: escTarget.effort || 'high',
            pool: escTarget.pool,
            poolLabel: escTarget.poolLabel,
            transport: escTarget.transport,
            isPaidFallback: Boolean(escTarget.isPaidFallback),
            escalatedFrom: fixedBaseModel,
            escalationTrigger: 'explicit_request',
            naturalUpgradeRequest: true,
          };
          tierReason = `单轮显式升级：${fixedBaseModel} → ${escTarget.model}（${initialModelHandoff.reason}）`;
          if (escTarget.transport === 'dsh_acp' && liveReady) {
            useModelGateway = false;
          } else if (escTarget.transport === 'gateway' && allowGatewayForEsc) {
            useModelGateway = true;
          }
        } else {
          const bumped = clampEffortToModel(
            naturalEsc.targetTier === 'L5' ? 'xhigh' : 'high',
            fixedBaseModel
          );
          explicitTopTierEffort = bumped || 'high';
          tierReason = `当前固定模型 ${fixedBaseModel} 已属高阶档位 → 本轮自动提升思考深度 (${explicitTopTierEffort})`;
        }
      } else if (fixedBaseModel) {
        tierReason = isRoomPinned
          ? `本会话已锁定模型 → ${fixedBaseModel}`
          : `角色固定模型 → ${fixedBaseModel}`;
      }
    }

    // Transport fix: if explicit user/role/room-pinned model is opencode/* or DSH-only (not in LiteLLM gateway),
    // dispatch via dsh_acp instead of letting resolveGatewayChatModel silently hijack it.
    const fixedTransportCandidate = explicitSingleTurnEscalation
      ? explicitSingleTurnEscalation.model
      : activeRoomModelOverride || effectiveRoleDefaultModel;
    if (!adoptedRouteResult && useModelGateway && fixedTransportCandidate && liveReady) {
      const gwSet = routerCatalogSets.availableGatewayIds;
      const dshSet = routerCatalogSets.availableDshIds;
      const isOpenCodeModel = /^opencode\//i.test(fixedTransportCandidate);
      const missingFromGateway =
        gwSet instanceof Set && gwSet.size > 0 && !gwSet.has(fixedTransportCandidate);
      if (isOpenCodeModel || (missingFromGateway && dshSet.has(fixedTransportCandidate))) {
        useModelGateway = false;
      }
    }

    const useLocalAcp = !useModelGateway && !useTeam && configuredExecMode === 'local_acp';
    const isUnconfigured = !liveReady && !useModelGateway && !useLocalAcp && !isDemoMode;

    const isRoleModelDshSchedulable = Boolean(
      fixedTransportCandidate &&
        catalogModels.some(
          (m) => m && m.id === fixedTransportCandidate && m.available !== false && m.isDshSchedulable === true
        )
    );
    const shouldUseDshAcp =
      !isUnconfigured &&
      !useModelGateway &&
      !useTeam &&
      !useLocalAcp &&
      (configuredExecMode === 'dsh_acp' ||
        Boolean(adoptedRouteResult && adoptedRouteResult.transport === 'dsh_acp') ||
        Boolean(explicitSingleTurnEscalation && explicitSingleTurnEscalation.transport === 'dsh_acp') ||
        isAcpModelId(fixedTransportCandidate || roleObj.defaultModel) ||
        isRoleModelDshSchedulable);
    let selectedAcpModel = '';
    let autoModelSelected = false;
    if (!isUnconfigured && (useLocalAcp || shouldUseDshAcp || useModelGateway)) {
      if (explicitSingleTurnEscalation) {
        selectedAcpModel = explicitSingleTurnEscalation.model;
        autoModelSelected = false;
      } else if (activeRoomModelOverride) {
        selectedAcpModel = activeRoomModelOverride;
        autoModelSelected = false;
      } else if (adoptedRouteResult) {
        selectedAcpModel = adoptedRouteResult.model;
        autoModelSelected = true;
      } else if (isAutoMode) {
        selectedAcpModel = await dsh.resolveAcpModel({
          dynamicModel: effectiveDynamicModel,
          roleDefaultModel: effectiveRoleDefaultModel,
          desiredEffort: desiredEffortForMatch,
          disabledModelIds: disabledModelSet,
          models: catalogModels,
        });
        autoModelSelected = true;
      } else if (
        useModelGateway &&
        effectiveRoleDefaultModel &&
        !disabledModelSet.has(effectiveRoleDefaultModel)
      ) {
        selectedAcpModel = effectiveRoleDefaultModel;
        autoModelSelected = false;
      } else {
        selectedAcpModel = await dsh.resolveAcpModel({
          overrideModel: effectiveRoleDefaultModel,
          roleDefaultModel: effectiveRoleDefaultModel,
          desiredEffort: desiredEffortForMatch,
          disabledModelIds: disabledModelSet,
          models: catalogModels,
        });
        autoModelSelected = false;
      }
    }
    if (!isUnconfigured && selectedAcpModel && disabledModelSet.has(selectedAcpModel)) {
      selectedAcpModel = await pickEnabledFallbackModel(db, dsh, disabledModelSet, [
        dsh.getEffectiveConfig()?.defaultAcpModel,
        effectiveRoleDefaultModel,
        DEFAULT_ACP_MODEL,
        'antigravity/gemini-4-carbon',
        'antigravity/gemini-4-hydrogen',
        'deepseek/deepseek-chat',
      ]);
    }
    const effectiveExecMode = isUnconfigured
      ? 'unconfigured'
      : useModelGateway
        ? 'model_gateway'
        : useLocalAcp
          ? 'local_acp'
          : shouldUseDshAcp && (activeRoomModelOverride || selectedAcpModel)
            ? 'dsh_acp'
            : 'dsh_role';
    if (
      !isUnconfigured &&
      !explicitSingleTurnEscalation &&
      activeRoomModelOverride
    ) {
      selectedAcpModel = activeRoomModelOverride;
      autoModelSelected = false;
    }
    let effectiveModelUsed = isUnconfigured
      ? ''
      : explicitSingleTurnEscalation
        ? explicitSingleTurnEscalation.model
        : activeRoomModelOverride
          ? activeRoomModelOverride
          : selectedAcpModel || effectiveRoleDefaultModel || DEFAULT_ACP_MODEL;
    if (!isUnconfigured && effectiveModelUsed && disabledModelSet.has(effectiveModelUsed)) {
      effectiveModelUsed = await pickEnabledFallbackModel(db, dsh, disabledModelSet, [
        dsh.getEffectiveConfig()?.defaultAcpModel,
        DEFAULT_ACP_MODEL,
        'antigravity/gemini-4-carbon',
        'antigravity/gemini-4-hydrogen',
        'deepseek/deepseek-chat',
      ]);
    }
    if (
      !isUnconfigured &&
      !useModelGateway &&
      !adoptedRouteResult &&
      !explicitSingleTurnEscalation &&
      targetRoleId === 'chief' &&
      !isLiveChiefSmartTier &&
      isAutoMode &&
      !disabledModelSet.has(DEFAULT_ACP_MODEL) &&
      (!effectiveModelUsed || effectiveModelUsed === 'antigravity/gemini-4-hydrogen')
    ) {
      effectiveModelUsed = DEFAULT_ACP_MODEL;
      if (selectedAcpModel === 'antigravity/gemini-4-hydrogen') {
        selectedAcpModel = DEFAULT_ACP_MODEL;
      }
    }
    const modelSuffixEffort = extractModelEffortSuffix(effectiveModelUsed);
    let effectiveThoughtLevel = isUnconfigured
      ? ''
      : explicitSingleTurnEscalation
        ? explicitSingleTurnEscalation.effort || 'high'
        : explicitTopTierEffort
          ? explicitTopTierEffort
          : adoptedRouteResult
            ? adoptedRouteResult.effort
            : roleManualThought
              ? roleManualThought
              : modelSuffixEffort
                ? modelSuffixEffort
                : targetRoleId === 'chief' && !isLiveChiefSmartTier
                  ? 'high'
                  : tierPlan.thoughtLevel || 'medium';
    let dshScheduledEffort = null;
    if (!isUnconfigured && effectiveModelUsed) {
      const matchedCatalogModel = catalogModels.find((m) => m && m.id === effectiveModelUsed);
      const hasExplicitEmptyEfforts = Boolean(
        matchedCatalogModel &&
          Array.isArray(matchedCatalogModel.efforts) &&
          matchedCatalogModel.efforts.length === 0
      );
      const { efforts: inferredEfforts } = inferModelEfforts(matchedCatalogModel || effectiveModelUsed);
      const supportedEfforts = Array.isArray(inferredEfforts)
        ? inferredEfforts.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)
        : [];
      if (hasExplicitEmptyEfforts || Boolean(modelSuffixEffort)) {
        // DSH contract: models with efforts: [] (all antigravity/* & deepseek-*) or baked-in effort suffix
        // MUST send effort: null in scheduled_model, otherwise DSH rejects with 'schedule model unavailable'.
        dshScheduledEffort = null;
        // Only clear effectiveThoughtLevel for DSH dispatch; keep router-computed effort for LiteLLM gateway!
        if (hasExplicitEmptyEfforts && !modelSuffixEffort && !useModelGateway) {
          effectiveThoughtLevel = '';
        }
      } else if (supportedEfforts.length > 0) {
        if (!effectiveThoughtLevel || !supportedEfforts.includes(effectiveThoughtLevel)) {
          if (!useModelGateway || !VALID_GATEWAY_EFFORTS.has(effectiveThoughtLevel)) {
            effectiveThoughtLevel = supportedEfforts.includes('medium')
              ? 'medium'
              : supportedEfforts[0];
          }
        }
        dshScheduledEffort = effectiveThoughtLevel;
      } else {
        dshScheduledEffort = effectiveThoughtLevel || null;
      }
    }
    if (!isUnconfigured && effectiveExecMode === 'dsh_acp' && (selectedAcpModel || effectiveModelUsed)) {
      const dshResolved = resolveDshSchedulableModelAndEffort({
        modelId: selectedAcpModel || effectiveModelUsed,
        effort: effectiveThoughtLevel || dshScheduledEffort || '',
        models: catalogModels,
        disabledModelIds: disabledModelSet,
      });
      if (dshResolved?.model) {
        selectedAcpModel = dshResolved.model;
        effectiveModelUsed = dshResolved.model;
        dshScheduledEffort = dshResolved.effort ?? null;
        if (dshScheduledEffort === null && extractModelEffortSuffix(dshResolved.model)) {
          effectiveThoughtLevel = extractModelEffortSuffix(dshResolved.model);
        }
      }
    }
    const acpRunId = useLocalAcp ? `acp-${agentMsgId}` : '';
    const acpSessionKey = useLocalAcp
      ? buildAcpSessionKey({
          roomId,
          roleId: targetRoleId,
          dividerMsgId: currentDividerId,
          topicSlot: currentDividerId || 'main',
          subagentSeq: seqAlloc.subagentSeq,
        })
      : '';

    let initialStatus = isUnconfigured ? 'completed' : 'running';
    let initialContent = isUnconfigured
      ? UNCONFIGURED_AI_GUIDANCE
      : interruptedMsgId
        ? '已合并最新补充，正在重新思考…'
        : seqAlloc.subagentSeq > 1
          ? '正在并发处理中…'
          : useTeam
            ? reviewMode === 'egm'
              ? '正在协同处理中（含双路复核）…'
              : '正在协同处理中…'
            : '正在思考中…';
    const suppressInitialDispatchTrace =
      isUnconfigured || (isSocialFastChat && (useModelGateway || !liveReady));
    let initialTraces = suppressInitialDispatchTrace
      ? []
      : [
          {
            id: generateId('tr'),
            tool: 'dispatch',
            output: `${routing.routeReason}${interruptedMsgId ? `；已打断旧消息 ${interruptedMsgId} 并合并上下文重跑` : ''}${seqAlloc.isConcurrent ? `；同角色并发子代理 #${seqAlloc.subagentSeq}` : ''}${effectiveExecMode === 'dsh_acp' || effectiveExecMode === 'local_acp' || effectiveExecMode === 'model_gateway' ? `；模型=${effectiveModelUsed} (${effectiveThoughtLevel}${autoModelSelected ? ' · 助理自动选择' : ''})` : ''}`,
            at: agentTs,
          },
        ];

    const initialModelSwitches = [];
    if (initialModelHandoff) {
      initialModelSwitches.push({
        fromModel: initialModelHandoff.fromModel,
        fromThought: initialModelHandoff.fromEffort,
        toModel: initialModelHandoff.toModel,
        toThought: initialModelHandoff.toEffort,
        reason: `单轮显式升级：${initialModelHandoff.reason}`,
        at: agentTs,
      });
      initialTraces.push({
        id: generateId('tr'),
        tool: 'model_handoff',
        name: 'model_handoff',
        status: 'ok',
        output: `model_handoff (explicit_request): ${initialModelHandoff.fromModel} (${initialModelHandoff.fromEffort || '-'}) → ${initialModelHandoff.toModel} (${initialModelHandoff.toEffort || '-'}) · ${initialModelHandoff.reason}`,
        at: agentTs,
      });
    } else if (!isUnconfigured && tierPlan.tier === 'deep' && effectiveModelUsed === 'antigravity/gemini-4-carbon') {
      const baseThought = targetRoleId === 'chief' ? 'high' : 'medium';
      initialModelSwitches.push({
        fromModel: DEFAULT_ACP_MODEL,
        fromThought: baseThought,
        toModel: effectiveModelUsed,
        toThought: effectiveThoughtLevel,
        reason: tierReason,
        at: agentTs,
      });
      initialTraces.push({
        id: generateId('tr'),
        tool: 'model_switch',
        output: `model_switch: ${DEFAULT_ACP_MODEL} (${baseThought}) → ${effectiveModelUsed} (${effectiveThoughtLevel})`,
        at: agentTs,
      });
    }

    let createTaskPromise = null;
    const roomPermissionMode = normalizePermissionMode(updatedRoom?.permissionMode);
    if (liveReady && !useModelGateway && !useLocalAcp) {
      const isSemanticDshActionable =
        String(semanticDecision?.executionTarget || '').trim().toLowerCase() === 'dsh_agent';
      const dshPromptContext = isSemanticDshActionable
        ? [promptContext, DSH_ACTIONABLE_EXECUTION_DIRECTIVE].filter(Boolean).join('\n\n')
        : promptContext;
      const nonAcpSandboxPrefix = roomPermissionMode === 'sandbox' ? SANDBOX_PROMPT_PREFIX : '';
      let spec;
      if (effectiveExecMode === 'dsh_acp') {
        spec = buildAcpTaskSpec({
          role: roleObj,
          promptContext: dshPromptContext,
          userContent: effectiveUserContent,
          acpModelId: selectedAcpModel,
          ttl: 900,
          effort: dshScheduledEffort,
          permissionMode: roomPermissionMode,
        });
      } else if (useTeam) {
        const fullPrompt = `${nonAcpSandboxPrefix}${buildTailPreservingPrompt(
          dshPromptContext,
          `[当前指令]\n${effectiveUserContent}`,
          12000 - nonAcpSandboxPrefix.length
        )}`;
        spec = {
          role: 'chief',
          team: true,
          ...(reviewMode === 'egm' ? { review_mode: 'egm' } : {}),
          prompt: fullPrompt,
        };
      } else if (
        targetRoleId === 'chief' &&
        updatedRoom.dshConversationId &&
        !seqAlloc.isConcurrent
      ) {
        const fullPrompt = `${nonAcpSandboxPrefix}${buildTailPreservingPrompt(
          dshPromptContext,
          `[当前指令]\n${effectiveUserContent}`,
          12000 - nonAcpSandboxPrefix.length
        )}`;
        spec = {
          role: 'chief',
          conversation: updatedRoom.dshConversationId,
          prompt: fullPrompt,
        };
      } else {
        const fullPrompt = `${nonAcpSandboxPrefix}${buildTailPreservingPrompt(
          dshPromptContext,
          `[当前指令]\n${effectiveUserContent}`,
          12000 - nonAcpSandboxPrefix.length
        )}`;
        spec = {
          role: targetRoleId,
          prompt: fullPrompt,
          ttl: 900,
        };
      }
      const createT0 = Date.now();
      let rawCreatePromise;
      try {
        rawCreatePromise = Promise.resolve(dsh.createTask(spec));
      } catch (syncErr) {
        rawCreatePromise = Promise.reject(syncErr);
      }
      createTaskPromise = rawCreatePromise.then(
        (created) => ({ ok: true, created, createTaskMs: Date.now() - createT0 }),
        (err) => ({ ok: false, err, createTaskMs: Date.now() - createT0 })
      );
    }

    if (routing.targetRoleIds.length > 1) {
      plannedForSeq.push({
        id: agentMsgId,
        senderType: 'agent',
        roleId: targetRoleId,
        status: isUnconfigured ? 'completed' : 'running',
        subagentSeq: seqAlloc.subagentSeq,
      });
    }

    preparedDispatches.push({
      kind: 'dispatch',
      targetRoleId,
      roleObj,
      inFlightDecision,
      effectiveUserContent,
      interruptedMsgId,
      effectiveCopilotCtxForRole,
      effectivePageContextForRole,
      effectivePageSnapshotForRole,
      targetCompactedAfterMsgId,
      targetRoleSummaryText,
      roleContext,
      promptContext,
      roleQuoteAnchorText,
      roleProactiveBrainText,
      roleLayer2Text,
      roleArchivedRecallText,
      seqAlloc,
      agentMsgId,
      agentTs,
      useTeam,
      reviewMode,
      displaySenderName,
      effectiveIsChitchat,
      isSocialFastChat,
      tierPlan,
      useModelGateway,
      useLocalAcp,
      isUnconfigured,
      effectiveExecMode,
      selectedAcpModel,
      autoModelSelected,
      effectiveModelUsed,
      effectiveThoughtLevel,
      tierReason,
      isAutoMode,
      adoptedRouteResult,
      routingBadge,
      routingMeta,
      routingFallbackChain,
      explicitSingleTurnEscalation,
      initialModelHandoff,
      acpRunId,
      acpSessionKey,
      initialStatus,
      initialContent,
      initialTraces,
      initialModelSwitches,
      createTaskPromise,
    });
  }

  for (const slot of preparedDispatches) {
    if (slot.kind === 'guided') {
      agentMessages.push(slot.message);
      continue;
    }

    const {
      targetRoleId,
      roleObj,
      inFlightDecision,
      effectiveUserContent,
      interruptedMsgId,
      effectiveCopilotCtxForRole,
      effectivePageContextForRole,
      effectivePageSnapshotForRole,
      targetCompactedAfterMsgId,
      targetRoleSummaryText,
      roleContext,
      promptContext,
      roleQuoteAnchorText,
      roleProactiveBrainText,
      roleLayer2Text,
      roleArchivedRecallText,
      seqAlloc,
      agentMsgId,
      agentTs,
      useTeam,
      reviewMode,
      displaySenderName,
      effectiveIsChitchat,
      isSocialFastChat,
      tierPlan,
      useModelGateway,
      useLocalAcp,
      isUnconfigured,
      effectiveExecMode,
      selectedAcpModel,
      autoModelSelected,
      effectiveModelUsed,
      effectiveThoughtLevel,
      tierReason,
      isAutoMode,
      adoptedRouteResult,
      routingBadge,
      routingFallbackChain,
      explicitSingleTurnEscalation,
      initialModelHandoff,
      acpRunId,
      acpSessionKey,
      initialTraces,
      initialModelSwitches,
      createTaskPromise,
    } = slot;
    let { routingMeta, initialStatus, initialContent } = slot;
    let dshTaskId = '';
    let initialError = '';
    let createTaskMs = 0;

    if (createTaskPromise) {
      const createRes = await createTaskPromise;
      createTaskMs = Number(createRes?.createTaskMs) || 0;
      if (createRes?.ok) {
        dshTaskId = String(createRes.created?.id || '');
        initialStatus = 'queued';
      } else {
        initialStatus = 'failed';
        initialError = String(createRes?.err?.message || 'unknown error');
        initialContent = `提交 DSH 任务失败：${initialError}`;
      }
    }

    const semanticDecisionSummary =
      semanticDecision && typeof semanticDecision === 'object'
        ? {
            source: String(semanticDecision.source || ''),
            executionTarget: String(semanticDecision.executionTarget || ''),
            taskKind: String(semanticDecision.taskKind || ''),
            modelTier: String(semanticDecision.modelTier || ''),
            reason: String(semanticDecision.reason || ''),
          }
        : null;
    if (semanticDecisionSummary) {
      routingMeta = routingMeta
        ? { ...routingMeta, semanticDecision: semanticDecisionSummary }
        : {
            tier: semanticDecisionSummary.modelTier || (tierPlan?.tier === 'deep' ? 'L4' : tierPlan?.tier === 'fast' ? 'L1' : 'L2'),
            transport: useModelGateway ? 'gateway' : effectiveExecMode,
            semanticDecision: semanticDecisionSummary,
          };
    }

    const msgMeta = isUnconfigured
      ? {
          aiNotConfigured: true,
          executionMode: 'unconfigured',
          mode: 'unconfigured',
          modelUsed: '',
          thoughtLevel: '',
          routeCode: routing.reason || routing.routeMode,
          ...(pageContext ? { pageContext } : {}),
        }
      : {
          mode: useModelGateway ? 'model_gateway' : useLocalAcp ? 'local_acp' : liveReady ? 'live' : 'demo',
          executionMode: effectiveExecMode,
          modelUsed: effectiveModelUsed,
          ...(selectedAcpModel && !useModelGateway ? { acpModel: selectedAcpModel } : {}),
          ...(acpRunId ? { acpRunId, acpSessionKey } : {}),
          ...(initialError ? { error: initialError } : {}),
          ...(userMsgId ? { triggerMessageId: userMsgId } : {}),
          thoughtLevel: effectiveThoughtLevel,
          autoModelSelected,
          tier: adoptedRouteResult ? adoptedRouteResult.legacyTier : tierPlan.tier,
          tierReason,
          ...(routingBadge ? { routingBadge } : {}),
          ...(routingMeta ? { routingMeta } : {}),
          ...(routingFallbackChain.length > 0 ? { routingFallbackChain } : {}),
          routeCode: routing.reason || routing.routeMode,
          ...(pageContext ? { pageContext } : {}),
          ...(initialModelSwitches.length > 0 ? { modelSwitches: initialModelSwitches } : {}),
          ...(initialModelHandoff ? { modelHandoff: initialModelHandoff } : {}),
          isConcurrent: seqAlloc.isConcurrent,
          inFlightAction: inFlightDecision.action,
          ...(interruptedMsgId ? { interruptedMsgId, mergedPrompt: true } : {}),
          timings: {
            semanticMs: baseSemanticMs,
            preflightMs: basePreflightMs,
            createTaskMs,
          },
          contextAudit: {
            targetRoleId,
            usedTokens: roleContext.contextStats.usedTokens,
            anchoredQuoteIds: roleContext.contextStats.anchoredQuoteIds,
            crossDividerQuoteLoaded: roleContext.contextStats.crossDividerQuoteLoaded,
            highAffinityMessages: roleContext.contextStats.highAffinityMessages,
            compressedSideTurns: roleContext.contextStats.compressedSideTurns,
            compressedSideMessages: roleContext.contextStats.compressedSideMessages,
            pageContextView: roleContext.contextStats.pageContextView || '',
          },
        };

    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        agentMsgId,
        roomId,
        targetRoleId,
        displaySenderName,
        targetRoleId,
        seqAlloc.subagentSeq,
        initialContent,
        initialStatus,
        userMsgId,
        JSON.stringify(routing.replyQuote || null),
        routing.routeMode,
        routing.routeReason,
        dshTaskId,
        useTeam ? 1 : 0,
        reviewMode,
        JSON.stringify(initialTraces),
        JSON.stringify(msgMeta),
        agentTs,
        agentTs
      );

    const createdAgentMsg = mapMessageRow(
      db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(agentMsgId)
    );
    agentMessages.push(createdAgentMsg);
    existingMessages.push(createdAgentMsg);
    emitAgentChatEvent('message_created', {
      roomId,
      messageId: agentMsgId,
      senderType: 'agent',
      roleId: targetRoleId,
      status: initialStatus,
      at: agentTs,
    });
    emitAgentChatEvent('rooms_changed', { roomId, action: 'message_created', at: agentTs });
    if (TERMINAL_STATUSES.has(initialStatus)) {
      syncSubagentTerminalState(db, {
        roomId,
        messageId: agentMsgId,
        status: initialStatus,
        content: initialContent,
        traces: initialTraces,
        modelUsed: effectiveModelUsed,
        ts: agentTs,
      });
    }
    if (liveReady && !useLocalAcp && dshTaskId) {
      scheduleLiveDshSyncPump(db, dsh, { immediate: true });
    }

    if (useModelGateway) {
      scheduleModelGatewayExecution(db, dsh, {
        roomId,
        room: updatedRoom,
        roles,
        routeMode: routing?.routeMode || '',
        messageId: agentMsgId,
        role: roleObj,
        displaySenderName,
        existingMessages: [...baseExistingMessages],
        promptContext,
        quoteAnchorText: roleQuoteAnchorText,
        proactiveBrainText: roleProactiveBrainText,
        layer2Text: roleLayer2Text,
        compactedAfterMsgId: targetCompactedAfterMsgId,
        roleSummaryText: targetRoleSummaryText,
        coSpeakers,
        userContent: effectiveUserContent,
        replyToSnapshots,
        imageDataUrls,
        selectedModel: effectiveModelUsed,
        thoughtLevel: effectiveThoughtLevel,
        tier: explicitSingleTurnEscalation
          ? 'deep'
          : adoptedRouteResult
            ? adoptedRouteResult.legacyTier
            : tierPlan.tier,
        fallbackChain: routingFallbackChain,
        routingMeta,
        routingBadge,
        tierReason,
        isAutoMode,
        allowSelfEscalation: roleObj.allowSelfEscalation === true,
        autoRoutingPreset,
        cachedQuotaSummary,
        routerCatalogSets,
        gatewayModels: resolvedGatewayModels,
        initialModelHandoff,
        copilotCtx: effectiveCopilotCtxForRole,
        pageContext: effectivePageContextForRole,
        activePageSnapshot: effectivePageSnapshotForRole,
        isChitchat: effectiveIsChitchat,
        isSocialFastChat,
        fromSessionTool,
        catalogModels,
        configuredExecMode,
        useTeam,
        reviewMode,
        isConcurrent: seqAlloc.isConcurrent,
        semanticDecision,
      });
    } else if (useLocalAcp) {
      scheduleLocalAcpExecution(db, dsh, {
        roomId,
        room: updatedRoom,
        messageId: agentMsgId,
        acpRunId,
        acpSessionKey,
        role: roleObj,
        promptContext,
        quoteAnchorText: roleQuoteAnchorText,
        pageSnapshotText: effectivePageSnapshotForRole?.summaryText || '',
        archivedRecallText: roleArchivedRecallText,
        userContent: effectiveUserContent,
        dividerMsgId: currentDividerId,
        subagentSeq: seqAlloc.subagentSeq,
        useTeam,
        reviewMode,
        selectedModel: effectiveModelUsed,
        thoughtLevel: effectiveThoughtLevel,
        tier: tierPlan.tier,
        copilotCtx: effectiveCopilotCtxForRole,
        pageContext: effectivePageContextForRole,
        preloadedSnapshot: effectivePageSnapshotForRole,
        demoMode: isDemoMode,
        isAssistantRoom,
        isChitchat: isSocialFastChat,
        isSocialFastChat,
      });
    } else if (!liveReady && !isUnconfigured) {
      scheduleDemoExecution(db, {
        roomId,
        room: updatedRoom,
        messageId: agentMsgId,
        role: roleObj,
        userContent: effectiveUserContent,
        subagentSeq: seqAlloc.subagentSeq,
        useTeam,
        reviewMode,
        selectedModel: effectiveModelUsed,
        thoughtLevel: effectiveThoughtLevel,
        tier: tierPlan.tier,
        copilotCtx: effectiveCopilotCtxForRole,
        pageContext: effectivePageContextForRole,
        preloadedSnapshot: effectivePageSnapshotForRole,
        isAssistantRoom,
        isChitchat: isSocialFastChat,
        isSocialFastChat,
      });
    }
  }

  return { agentMessages, overallInFlightAction, overallAffectedMsgId };
}

function getRoomUnreadCountMap(db) {
  const map = new Map();
  if (!db?.db) return map;
  const rows = db.db
    .prepare(`
      SELECT r.id AS room_id, COUNT(m.id) AS unread_count
      FROM agent_chat_rooms r
      LEFT JOIN agent_chat_messages m
        ON m.room_id = r.id
        AND m.sender_type = 'agent'
        AND m.status IN ('completed', 'failed')
        AND (
          r.last_read_at = ''
          OR m.created_at > r.last_read_at
          OR COALESCE(NULLIF(m.updated_at, ''), m.created_at) > r.last_read_at
        )
      GROUP BY r.id
    `)
    .all();
  for (const row of rows) {
    map.set(row.room_id, Number(row.unread_count || 0));
  }
  return map;
}

function markRoomAsRead(db, roomId) {
  let lastReadAt = nowIso();
  const latestMsg = db.db
    .prepare(`
      SELECT MAX(COALESCE(NULLIF(updated_at, ''), created_at)) AS max_ts
      FROM agent_chat_messages
      WHERE room_id = ? AND sender_type = 'agent' AND status IN ('completed', 'failed')
    `)
    .get(roomId);
  if (latestMsg?.max_ts && String(latestMsg.max_ts) > lastReadAt) {
    lastReadAt = String(latestMsg.max_ts);
  }
  db.db
    .prepare('UPDATE agent_chat_rooms SET last_read_at = ? WHERE id = ?')
    .run(lastReadAt, roomId);
  emitAgentChatEvent('room_updated', { roomId, action: 'read', at: lastReadAt });
  emitAgentChatEvent('rooms_changed', { roomId, action: 'read', at: lastReadAt });
  return lastReadAt;
}

function enrichRoomCounts(db, room, precomputedUnreadCount = undefined) {
  if (!room || !db?.db) return room;
  const msgCount =
    db.db
      .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ? AND sender_type != 'divider'")
      .get(room.id)?.cnt || 0;
  const runningCount =
    db.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND status IN ('queued','running')"
      )
      .get(room.id)?.cnt || 0;
  const pendingApprovalCount =
    db.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND status IN ('approval_required', 'waiting_approval')"
      )
      .get(room.id)?.cnt || 0;
  const runningChildSubagentCount = Number(
    db.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM agent_chat_rooms WHERE kind = 'subagent' AND archived = 0 AND subagent_state = 'running' AND parent_room_id = ?"
      )
      .get(room.id)?.cnt || 0
  );
  const workState =
    runningCount > 0
      ? 'working'
      : runningChildSubagentCount > 0
        ? 'waiting_for_children'
        : 'idle';
  let unreadCount = precomputedUnreadCount;
  if (unreadCount === undefined) {
    const lastRead = String(room.lastReadAt || '');
    unreadCount =
      db.db
        .prepare(`
          SELECT COUNT(*) AS cnt
          FROM agent_chat_messages
          WHERE room_id = ?
            AND sender_type = 'agent'
            AND status IN ('completed', 'failed')
            AND (? = '' OR created_at > ? OR COALESCE(NULLIF(updated_at, ''), created_at) > ?)
        `)
        .get(room.id, lastRead, lastRead, lastRead)?.cnt || 0;
  }
  return {
    ...room,
    messageCount: msgCount,
    runningCount,
    pendingApprovalCount,
    runningChildSubagentCount,
    workState,
    activeSubagentCount: runningCount + pendingApprovalCount,
    unreadCount: Number(unreadCount || 0),
  };
}

function stripPreviewSnippet(rawText, maxLen = 60) {
  const flat = String(rawText ?? '')
    .replace(/```[a-zA-Z0-9_-]*\s*/g, ' ')
    .replace(/```/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return '';
  return flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat;
}

function deriveCleanTitleSnippet(rawText, maxLen = 24) {
  let s = String(rawText ?? '').trim();
  if (!s) return '';
  s = s.replace(/^(?:@[\w\u4e00-\u9fa5·.-]+\s*)+/u, '').trim();
  s = s.replace(/[#*`>]+/g, ' ').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) {
    s = String(rawText ?? '').replace(/[#*`>]+/g, ' ').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

function maybeAutoTitleSession(db, room, userText, ts = nowIso()) {
  if (!db?.db || !room) return null;
  if (room.kind !== 'assistant' && room.kind !== 'dm') return null;
  if (room.name !== '新对话' && room.name !== '新会话') return null;
  if (!String(userText ?? '').trim()) return null;
  const derived = deriveCleanTitleSnippet(userText, 24);
  if (!derived) return null;
  db.db
    .prepare('UPDATE agent_chat_rooms SET name = ?, updated_at = ? WHERE id = ?')
    .run(derived, ts, room.id);
  room.name = derived;
  emitAgentChatEvent('room_updated', { roomId: room.id, action: 'renamed', name: derived, at: ts });
  emitAgentChatEvent('rooms_changed', { roomId: room.id, action: 'renamed', name: derived, at: ts });
  return derived;
}

function buildSearchSnippet(content, tokens = [], maxLen = 120) {
  const flat = String(content ?? '')
    .replace(/```[a-zA-Z0-9_-]*\s*/g, ' ')
    .replace(/```/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return '';
  if (flat.length <= maxLen) return flat;
  const lower = flat.toLowerCase();
  let hitIdx = -1;
  for (const tok of tokens) {
    if (!tok) continue;
    const idx = lower.indexOf(tok);
    if (idx >= 0) {
      hitIdx = idx;
      break;
    }
  }
  if (hitIdx < 0) {
    return `${flat.slice(0, maxLen - 1)}…`;
  }
  const half = Math.floor(maxLen / 2);
  let start = Math.max(0, hitIdx - half);
  let end = Math.min(flat.length, start + maxLen);
  if (end - start < maxLen) {
    start = Math.max(0, end - maxLen);
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

function enrichRoomsWithSessionStats(db, rooms, precomputedUnreadMap = null) {
  if (!Array.isArray(rooms) || rooms.length === 0 || !db?.db) return [];
  const roomIds = rooms.map((r) => r.id).filter(Boolean);
  if (roomIds.length === 0) return [];
  const placeholders = roomIds.map(() => '?').join(',');

  const countRows = db.db
    .prepare(`
      SELECT
        room_id,
        SUM(CASE WHEN sender_type != 'divider' THEN 1 ELSE 0 END) AS message_count,
        SUM(CASE WHEN sender_type = 'agent' AND status IN ('queued','running') THEN 1 ELSE 0 END) AS running_count,
        SUM(CASE WHEN sender_type = 'agent' AND status IN ('approval_required','waiting_approval') THEN 1 ELSE 0 END) AS pending_approval_count
      FROM agent_chat_messages
      WHERE room_id IN (${placeholders})
      GROUP BY room_id
    `)
    .all(...roomIds);
  const countMap = new Map(countRows.map((r) => [r.room_id, r]));

  const lastMsgRows = db.db
    .prepare(`
      SELECT room_id, content, created_at
      FROM (
        SELECT
          room_id,
          content,
          created_at,
          ROW_NUMBER() OVER (PARTITION BY room_id ORDER BY created_at DESC, rowid DESC) AS rn
        FROM agent_chat_messages
        WHERE room_id IN (${placeholders}) AND sender_type != 'divider'
      )
      WHERE rn = 1
    `)
    .all(...roomIds);
  const lastMsgMap = new Map(lastMsgRows.map((r) => [r.room_id, r]));

  const childSubRows = db.db
    .prepare(`
      SELECT parent_room_id, COUNT(*) AS cnt
      FROM agent_chat_rooms
      WHERE kind = 'subagent' AND archived = 0 AND subagent_state = 'running' AND parent_room_id IN (${placeholders})
      GROUP BY parent_room_id
    `)
    .all(...roomIds);
  const childSubMap = new Map(childSubRows.map((r) => [r.parent_room_id, Number(r.cnt || 0)]));

  const unreadMap = precomputedUnreadMap || getRoomUnreadCountMap(db);
  return rooms.map((room) => {
    const stats = countMap.get(room.id);
    const lastMsg = lastMsgMap.get(room.id);
    const messageCount = Number(stats?.message_count || 0);
    const runningCount = Number(stats?.running_count || 0);
    const pendingApprovalCount = Number(stats?.pending_approval_count || 0);
    const runningChildSubagentCount = Number(childSubMap.get(room.id) || 0);
    const workState =
      runningCount > 0
        ? 'working'
        : runningChildSubagentCount > 0
          ? 'waiting_for_children'
          : 'idle';
    const unreadCount = Number(unreadMap.get(room.id) || 0);
    return {
      ...room,
      messageCount,
      runningCount,
      pendingApprovalCount,
      runningChildSubagentCount,
      workState,
      activeSubagentCount: runningCount + pendingApprovalCount,
      unreadCount,
      lastMessagePreview: lastMsg ? stripPreviewSnippet(lastMsg.content, 60) : '',
      lastMessageAt: lastMsg?.created_at || room.updatedAt || '',
    };
  });
}

function getRoomById(db, roomId) {
  const row = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(roomId);
  return enrichRoomCounts(db, mapRoomRow(row));
}

function getRoomMessages(db, roomId) {
  const rows = db.db
    .prepare('SELECT * FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(roomId);
  return rows.map(mapMessageRow);
}

function getRoomArtifacts(db, roomId, ctx = null) {
  const rows = db.db
    .prepare('SELECT * FROM agent_chat_artifacts WHERE room_id = ? ORDER BY created_at DESC, rowid DESC')
    .all(roomId);
  const enrichCtx = buildArtifactEnrichmentContext(db, rows, ctx);
  return rows.map((row) => mapArtifactRow(row, enrichCtx));
}

function getRoomTodos(db, roomId) {
  if (!db?.db || !roomId) return [];
  try {
    const rows = db.db
      .prepare('SELECT * FROM agent_chat_todos WHERE room_id = ? ORDER BY sort_order ASC, created_at ASC, rowid ASC')
      .all(roomId);
    return rows.map(mapTodoRow);
  } catch {
    return [];
  }
}

const FORBIDDEN_TOOL_TODO_RE =
  /\b(?:dispatch|context_loader|mcp_read_snapshot|workspace_analyzer|model_gateway_chat|model_gateway_error|acp_tool|shell_exec|channel_spawn|interrupt_merge|egm_review|read_file|write_file|edit_file|run_command|local_acp)\b/i;

export function extractTodosFromReply(content = '', { isChitchat = false, roleId = '', roleName = '' } = {}) {
  if (isChitchat) return [];
  const text = String(content || '');
  if (!text.trim() || text.trim().length < 16) return [];

  const extracted = [];
  const seen = new Set();
  const checkboxRe = /^\s*(?:[-*+]|\d+[.)])\s*\[([ xX\-~])\]\s+(.+)$/gm;
  let match;
  while ((match = checkboxRe.exec(text)) !== null) {
    const marker = String(match[1] || ' ').toLowerCase();
    const rawTitle = String(match[2] || '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (rawTitle.length < 3 || rawTitle.length > 160) continue;
    if (FORBIDDEN_TOOL_TODO_RE.test(rawTitle)) continue;
    const normKey = rawTitle.toLowerCase();
    if (seen.has(normKey)) continue;
    seen.add(normKey);
    const status =
      marker === 'x' ? 'done' : marker === '-' || marker === '~' ? 'in_progress' : 'todo';
    extracted.push({
      title: rawTitle,
      status,
      assigneeRoleId: roleId || '',
      assigneeName: roleName || '',
    });
    if (extracted.length >= 16) break;
  }
  return extracted;
}

function syncExtractedTodosForMessage(
  db,
  { roomId, messageId = '', content = '', isChitchat = false, roleId = '', roleName = '' } = {}
) {
  if (!db?.db || !roomId || isChitchat) return [];
  const items = extractTodosFromReply(content, { isChitchat, roleId, roleName });
  const ts = nowIso();
  const saved = [];

  if (items.length > 0) {
    const existingRows = db.db
      .prepare('SELECT * FROM agent_chat_todos WHERE room_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(roomId);
    const byNormTitle = new Map(existingRows.map((r) => [String(r.title || '').trim().toLowerCase(), r]));
    let nextSort = existingRows.reduce((m, r) => Math.max(m, Number(r.sort_order || 0)), -1) + 1;

    for (const item of items) {
      const key = item.title.toLowerCase();
      const prev = byNormTitle.get(key);
      if (prev) {
        if (prev.status !== item.status && item.status !== 'todo') {
          db.db
            .prepare('UPDATE agent_chat_todos SET status = ?, updated_at = ? WHERE id = ?')
            .run(item.status, ts, prev.id);
        }
        const updatedRow = db.db.prepare('SELECT * FROM agent_chat_todos WHERE id = ?').get(prev.id);
        if (updatedRow) saved.push(mapTodoRow(updatedRow));
      } else {
        const id = generateId('todo');
        db.db
          .prepare(`
            INSERT INTO agent_chat_todos (
              id, room_id, message_id, title, status, assignee_role_id, assignee_name,
              sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            id,
            roomId,
            messageId,
            item.title,
            item.status,
            item.assigneeRoleId,
            item.assigneeName,
            nextSort++,
            ts,
            ts
          );
        const createdRow = db.db.prepare('SELECT * FROM agent_chat_todos WHERE id = ?').get(id);
        if (createdRow) saved.push(mapTodoRow(createdRow));
      }
    }
  } else if (roleId) {
    // Auto-advance any in_progress todo assigned to this role in this room upon completion
    const pendingForRole = db.db
      .prepare("SELECT id FROM agent_chat_todos WHERE room_id = ? AND assignee_role_id = ? AND status = 'in_progress'")
      .all(roomId, roleId);
    if (pendingForRole.length > 0) {
      const updStmt = db.db.prepare("UPDATE agent_chat_todos SET status = 'done', updated_at = ? WHERE id = ?");
      for (const row of pendingForRole) {
        updStmt.run(ts, row.id);
        const doneRow = db.db.prepare('SELECT * FROM agent_chat_todos WHERE id = ?').get(row.id);
        if (doneRow) saved.push(mapTodoRow(doneRow));
      }
    }
  }

  return saved;
}

// =============================================================================
// Skill Center Helpers (agent_chat_skills)
// =============================================================================

export function parseSkillMarkdown(markdown = '') {
  const raw = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return { name: '', description: '', command: '', category: 'general', instruction: '' };

  let name = '';
  let description = '';
  let command = '';
  let category = 'general';
  let body = raw;

  const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (fmMatch) {
    const fmBlock = fmMatch[1];
    body = String(fmMatch[2] || '').trim();
    for (const line of fmBlock.split('\n')) {
      const m = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim().replace(/^["']|["']$/g, '').trim();
      if (key === 'name' && val) name = val;
      else if (key === 'description' && val) description = val;
      else if (key === 'command' && val) command = val;
      else if (key === 'category' && val) category = val;
    }
  }

  if (!name) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) name = h1[1].trim().slice(0, 64);
  }
  return {
    name: name.slice(0, 64),
    description: description.slice(0, 400),
    command: command ? (command.startsWith('/') ? command : `/${command}`).slice(0, 32) : '',
    category: category.slice(0, 32) || 'general',
    instruction: body.slice(0, 12000),
  };
}

function normalizeSkillRoleIds(rawRoleIds) {
  if (!Array.isArray(rawRoleIds)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawRoleIds) {
    const id = String(item ?? '').trim();
    if (!id) continue;
    if (id === '*' || SAFE_ID_RE.test(id)) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

function listAllSkills(db) {
  if (!db?.db) return [];
  try {
    return db.db
      .prepare('SELECT * FROM agent_chat_skills ORDER BY updated_at DESC, rowid ASC')
      .all()
      .map(mapSkillRow);
  } catch {
    return [];
  }
}

function getSkillById(db, id) {
  if (!db?.db || !id) return null;
  const row = db.db.prepare('SELECT * FROM agent_chat_skills WHERE id = ?').get(id);
  return mapSkillRow(row);
}

function syncRoleSkillBindings(db, roleId, { skillIds = undefined, skills = undefined } = {}) {
  if (!db?.db || !roleId) return;
  if (skillIds === undefined && skills === undefined) return;

  const ts = nowIso();
  const desiredIds = new Set();

  if (Array.isArray(skillIds)) {
    for (const sid of skillIds) {
      const clean = String(sid || '').trim();
      if (clean) desiredIds.add(clean);
    }
  }

  if (Array.isArray(skills)) {
    for (const item of skills) {
      if (typeof item === 'string') {
        const clean = item.trim();
        if (!clean) continue;
        const existingById = getSkillById(db, clean);
        if (existingById) {
          desiredIds.add(existingById.id);
        } else {
          const newId = generateId('skill');
          db.db
            .prepare(`
              INSERT INTO agent_chat_skills (
                id, name, command, category, description, instruction, enabled, role_ids_json, source, created_at, updated_at
              ) VALUES (?, ?, '', 'general', '', ?, 1, ?, 'custom', ?, ?)
            `)
            .run(newId, clean.slice(0, 64), clean.slice(0, 4000), JSON.stringify([roleId]), ts, ts);
          desiredIds.add(newId);
        }
      } else if (item && typeof item === 'object') {
        const rawId = String(item.id || '').trim();
        const existing = rawId ? getSkillById(db, rawId) : null;
        if (existing) {
          desiredIds.add(existing.id);
        } else {
          const sName = String(item.name || '').trim().slice(0, 64);
          if (!sName) continue;
          const newId = rawId && SAFE_ID_RE.test(rawId) ? rawId : generateId('skill');
          const sDesc = String(item.description || '').trim().slice(0, 400);
          const sInstr = String(item.instruction || sDesc || sName).trim().slice(0, 12000);
          const sCmd = String(item.command || '').trim().slice(0, 32);
          const sCat = String(item.category || 'general').trim().slice(0, 32) || 'general';
          db.db
            .prepare(`
              INSERT OR IGNORE INTO agent_chat_skills (
                id, name, command, category, description, instruction, enabled, role_ids_json, source, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'custom', ?, ?)
            `)
            .run(newId, sName, sCmd, sCat, sDesc, sInstr, JSON.stringify([roleId]), ts, ts);
          desiredIds.add(newId);
        }
      }
    }
  }

  // Reconcile role_ids_json across all skills for this roleId
  const allRows = db.db.prepare('SELECT id, role_ids_json FROM agent_chat_skills').all();
  const updStmt = db.db.prepare('UPDATE agent_chat_skills SET role_ids_json = ?, updated_at = ? WHERE id = ?');
  for (const row of allRows) {
    const cur = normalizeSkillRoleIds(parseJsonSafe(row.role_ids_json, []));
    const hasGlobal = cur.includes('*');
    const hasRole = cur.includes(roleId);
    const shouldHave = desiredIds.has(row.id);

    if (shouldHave && !hasRole && !hasGlobal) {
      updStmt.run(JSON.stringify([...cur, roleId]), ts, row.id);
    } else if (!shouldHave && hasRole) {
      updStmt.run(
        JSON.stringify(cur.filter((r) => r !== roleId)),
        ts,
        row.id
      );
    }
  }
}

// =============================================================================
// Unified Artifact Storage Targets, Rules & Persistence Helpers
// =============================================================================

function normalizeMirrorTargetIds(rawIds, defaultTargetId = '') {
  const list = Array.isArray(rawIds) ? rawIds : [];
  const primary = String(defaultTargetId || '').trim();
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const id = String(item ?? '').trim();
    if (!id || id === primary || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 8) break;
  }
  return out;
}

function normalizeStoredArtifactRules(parsed = {}) {
  const modeRaw = String(
    parsed?.retentionDeleteMode || DEFAULT_ARTIFACT_RULES.retentionDeleteMode
  ).trim();
  const retentionDeleteMode = VALID_RETENTION_DELETE_MODES.has(modeRaw)
    ? modeRaw
    : DEFAULT_ARTIFACT_RULES.retentionDeleteMode;
  const rawSummary =
    parsed?.retentionLastSummary && typeof parsed.retentionLastSummary === 'object'
      ? parsed.retentionLastSummary
      : null;
  const defaultTargetId =
    String(parsed?.defaultTargetId || DEFAULT_ARTIFACT_RULES.defaultTargetId).trim() ||
    DEFAULT_ARTIFACT_RULES.defaultTargetId;
  const rawPreset = String(parsed?.archivePreset || '').trim();
  const hasValidPreset = Boolean(
    rawPreset && Object.prototype.hasOwnProperty.call(ARCHIVE_CATEGORY_PRESETS, rawPreset)
  );
  const rawTemplate = String(parsed?.pathTemplate || '').trim();
  const archivePreset = hasValidPreset
    ? rawPreset
    : resolveArchivePresetKey(rawTemplate || DEFAULT_ARTIFACT_RULES.pathTemplate);
  const pathTemplate = hasValidPreset
    ? ARCHIVE_CATEGORY_PRESETS[archivePreset]
    : rawTemplate || ARCHIVE_CATEGORY_PRESETS[archivePreset];
  const mirrorTargetIds = normalizeMirrorTargetIds(parsed?.mirrorTargetIds, defaultTargetId);
  return {
    defaultTargetId,
    archivePreset,
    pathTemplate,
    mirrorTargetIds,
    autoArchiveGenerated: parseBool(
      parsed?.autoArchiveGenerated,
      DEFAULT_ARTIFACT_RULES.autoArchiveGenerated
    ),
    autoArchiveUploads: parseBool(
      parsed?.autoArchiveUploads,
      DEFAULT_ARTIFACT_RULES.autoArchiveUploads
    ),
    keepLocalMirror: parseBool(parsed?.keepLocalMirror, DEFAULT_ARTIFACT_RULES.keepLocalMirror),
    retentionEnabled: parseBool(parsed?.retentionEnabled, DEFAULT_ARTIFACT_RULES.retentionEnabled),
    retentionDays: clampInt(parsed?.retentionDays, DEFAULT_ARTIFACT_RULES.retentionDays, 1, 3650),
    retentionProtectPinned: parseBool(
      parsed?.retentionProtectPinned,
      DEFAULT_ARTIFACT_RULES.retentionProtectPinned
    ),
    retentionDeleteMode,
    retentionLastRunAt: String(parsed?.retentionLastRunAt || '').trim(),
    retentionLastSummary: rawSummary,
  };
}

function getArtifactRules(db, ctx = null) {
  const raw = readAgentChatConfigValue(db, 'artifact_rules');
  const parsed = parseJsonSafe(raw, {});
  const rules = normalizeStoredArtifactRules(parsed);
  const defaultLocalRoot = getDefaultArtifactsRoot(db, ctx);
  const storageDisplayPath = getArtifactsDisplayPath(db, ctx);
  return {
    ...rules,
    defaultLocalRoot,
    dataArtifactsRoot: defaultLocalRoot,
    storageDisplayPath,
    previewPath: previewArtifactPathTemplate(rules.pathTemplate),
  };
}

function persistArtifactRulesFields(db, patch = {}, ctx = null) {
  const raw = readAgentChatConfigValue(db, 'artifact_rules');
  const parsed = parseJsonSafe(raw, {});
  const cur = normalizeStoredArtifactRules(parsed);
  const merged = normalizeStoredArtifactRules({ ...cur, ...patch });
  upsertConfigKey(db, 'artifact_rules', JSON.stringify(merged));
  return getArtifactRules(db, ctx);
}

function saveArtifactRules(db, patch = {}, ctx = null) {
  const cur = getArtifactRules(db, ctx);
  if (patch.retentionDeleteMode !== undefined) {
    const reqMode = String(patch.retentionDeleteMode ?? '').trim();
    if (!VALID_RETENTION_DELETE_MODES.has(reqMode)) {
      throw makeHttpError(400, 'retentionDeleteMode 必须为 file_and_record 或 file_only');
    }
  }
  const nextDefaultTargetId =
    patch.defaultTargetId !== undefined
      ? String(patch.defaultTargetId || '').trim() || DEFAULT_STORAGE_TARGET_ID
      : cur.defaultTargetId;

  let nextArchivePreset = cur.archivePreset || resolveArchivePresetKey(cur.pathTemplate);
  let nextPathTemplate = cur.pathTemplate;
  if (patch.archivePreset !== undefined && patch.archivePreset !== null && String(patch.archivePreset).trim() !== '') {
    const reqPreset = String(patch.archivePreset).trim();
    if (!Object.prototype.hasOwnProperty.call(ARCHIVE_CATEGORY_PRESETS, reqPreset)) {
      throw makeHttpError(
        400,
        `archivePreset 无效，可选值：${Object.keys(ARCHIVE_CATEGORY_PRESETS).join('、')}`
      );
    }
    nextArchivePreset = reqPreset;
    nextPathTemplate = ARCHIVE_CATEGORY_PRESETS[reqPreset];
  } else if (patch.pathTemplate !== undefined) {
    nextPathTemplate = String(patch.pathTemplate || '').trim().slice(0, 200);
    nextArchivePreset = resolveArchivePresetKey(nextPathTemplate);
  }

  const nextMirrorTargetIds = normalizeMirrorTargetIds(
    patch.mirrorTargetIds !== undefined ? patch.mirrorTargetIds : cur.mirrorTargetIds,
    nextDefaultTargetId
  );

  const next = {
    defaultTargetId: nextDefaultTargetId,
    archivePreset: nextArchivePreset,
    pathTemplate: nextPathTemplate,
    mirrorTargetIds: nextMirrorTargetIds,
    autoArchiveGenerated:
      patch.autoArchiveGenerated !== undefined
        ? parseBool(patch.autoArchiveGenerated, cur.autoArchiveGenerated)
        : cur.autoArchiveGenerated,
    autoArchiveUploads:
      patch.autoArchiveUploads !== undefined
        ? parseBool(patch.autoArchiveUploads, cur.autoArchiveUploads)
        : cur.autoArchiveUploads,
    keepLocalMirror:
      patch.keepLocalMirror !== undefined
        ? parseBool(patch.keepLocalMirror, cur.keepLocalMirror)
        : cur.keepLocalMirror,
    retentionEnabled:
      patch.retentionEnabled !== undefined
        ? parseBool(patch.retentionEnabled, cur.retentionEnabled)
        : cur.retentionEnabled,
    retentionDays:
      patch.retentionDays !== undefined
        ? clampInt(patch.retentionDays, cur.retentionDays, 1, 3650)
        : cur.retentionDays,
    retentionProtectPinned:
      patch.retentionProtectPinned !== undefined
        ? parseBool(patch.retentionProtectPinned, cur.retentionProtectPinned)
        : cur.retentionProtectPinned,
    retentionDeleteMode:
      patch.retentionDeleteMode !== undefined
        ? String(patch.retentionDeleteMode).trim()
        : cur.retentionDeleteMode,
    retentionLastRunAt: cur.retentionLastRunAt || '',
    retentionLastSummary: cur.retentionLastSummary || null,
  };
  if (!next.pathTemplate) {
    throw makeHttpError(400, 'pathTemplate 不能为空');
  }
  const targetExists = db.db
    .prepare('SELECT id FROM agent_chat_storage_targets WHERE id = ?')
    .get(next.defaultTargetId);
  if (!targetExists) {
    throw makeHttpError(404, `默认存储目标 ${next.defaultTargetId} 不存在`);
  }
  upsertConfigKey(db, 'artifact_rules', JSON.stringify(next));
  // Keep agent_chat_storage_targets.is_default in sync
  const ts = nowIso();
  db.db.prepare('UPDATE agent_chat_storage_targets SET is_default = 0, updated_at = ?').run(ts);
  db.db
    .prepare('UPDATE agent_chat_storage_targets SET is_default = 1, updated_at = ? WHERE id = ?')
    .run(ts, next.defaultTargetId);
  return getArtifactRules(db, ctx);
}

async function getStorageHealth(rootDir) {
  const resolved = path.resolve(String(rootDir || ''));
  let exists = false;
  let writable = false;
  let freeBytes = null;
  let totalBytes = null;
  try {
    await fs.mkdir(resolved, { recursive: true });
    exists = true;
  } catch {
    try {
      const st = await fs.stat(resolved);
      exists = st.isDirectory();
    } catch {
      exists = false;
    }
  }
  if (exists) {
    try {
      await fs.access(resolved, fsConstants.W_OK);
      writable = true;
    } catch {
      writable = false;
    }
    if (typeof fs.statfs === 'function') {
      try {
        const sfs = await fs.statfs(resolved);
        const bsize = Number(sfs.bsize || 0);
        if (bsize > 0) {
          freeBytes = Number(sfs.bavail ?? sfs.bfree ?? 0) * bsize;
          totalBytes = Number(sfs.blocks ?? 0) * bsize;
        }
      } catch {
        // statfs unsupported or unavailable
      }
    }
  }
  return { rootDir: resolved, writable, exists, freeBytes, totalBytes };
}

function findRetentionCleanupCandidates(
  db,
  { ctx = null, retentionDays, protectPinned, deleteMode, nowMs = Date.now() } = {}
) {
  const rules = getArtifactRules(db, ctx);
  const effDays =
    retentionDays !== undefined
      ? clampInt(retentionDays, rules.retentionDays, 1, 3650)
      : rules.retentionDays;
  const effProtectPinned =
    protectPinned !== undefined
      ? parseBool(protectPinned, rules.retentionProtectPinned)
      : rules.retentionProtectPinned;
  let effDeleteMode = rules.retentionDeleteMode;
  if (deleteMode !== undefined && deleteMode !== null && String(deleteMode).trim() !== '') {
    const cleanMode = String(deleteMode).trim();
    if (!VALID_RETENTION_DELETE_MODES.has(cleanMode)) {
      throw makeHttpError(400, 'deleteMode 必须为 file_and_record 或 file_only');
    }
    effDeleteMode = cleanMode;
  }

  const cutoffMs = nowMs - effDays * 86_400_000;
  const rows = db.db
    .prepare('SELECT * FROM agent_chat_artifacts ORDER BY created_at ASC, rowid ASC')
    .all();
  const roomMap = new Map(
    db.db
      .prepare('SELECT id, name FROM agent_chat_rooms')
      .all()
      .map((r) => [r.id, r.name])
  );
  const roleMap = buildRoleCatalogMap(db);

  const matchedRows = [];
  const items = [];
  let totalBytes = 0;

  for (const row of rows) {
    if (effProtectPinned && Boolean(row.pinned)) continue;
    const createdMs = Date.parse(String(row.created_at || ''));
    if (!Number.isFinite(createdMs) || createdMs > cutoffMs) continue;
    if (
      effDeleteMode === 'file_only' &&
      !String(row.storage_path || '').trim() &&
      !String(row.absolute_path || '').trim() &&
      Number(row.size_bytes || 0) === 0
    ) {
      continue;
    }

    const sizeBytes = Number(row.size_bytes || 0);
    totalBytes += sizeBytes;
    const ageDays = Math.max(0, Math.floor((nowMs - createdMs) / 86_400_000));
    const roleId = String(row.role_id || '').trim();
    const roleName = resolveRoleDisplayName(
      db,
      roleId,
      row.role_name || '',
      row.source || 'generated',
      roleMap
    );
    const roomTitle =
      String(row.room_title || roomMap.get(row.room_id) || '').trim() ||
      (row.room_id === ASSISTANT_ROOM_ID ? '主助理 · 小黑' : row.room_id || '');

    matchedRows.push(row);
    items.push({
      id: row.id,
      title: row.title,
      filename: row.filename || '',
      category: row.category || 'file',
      roleId,
      roleName,
      roomId: row.room_id || '',
      roomTitle,
      sizeBytes,
      storagePath: row.storage_path || '',
      createdAt: row.created_at,
      ageDays,
    });
  }

  return {
    retentionDays: effDays,
    protectPinned: effProtectPinned,
    deleteMode: effDeleteMode,
    totalBytes,
    matchedRows,
    items,
  };
}

export async function runArtifactRetentionCleanup(
  db,
  { ctx = null, retentionDays, protectPinned, deleteMode, dryRun = false, actor = 'system' } = {}
) {
  const plan = findRetentionCleanupCandidates(db, {
    ctx,
    retentionDays,
    protectPinned,
    deleteMode,
  });

  if (dryRun) {
    const rules = getArtifactRules(db, ctx);
    return {
      ok: true,
      dryRun: true,
      deletedCount: 0,
      wouldDeleteCount: plan.items.length,
      freedBytes: plan.totalBytes,
      errors: [],
      items: plan.items,
      lastRunAt: rules.retentionLastRunAt || '',
      summary: rules.retentionLastSummary || null,
    };
  }

  let deletedCount = 0;
  let freedBytes = 0;
  const errors = [];
  const ts = nowIso();

  for (const artRow of plan.matchedRows) {
    try {
      await deleteArtifactObject(db, artRow, ctx);
      const bytes = Number(artRow.size_bytes || 0);
      if (plan.deleteMode === 'file_and_record') {
        db.db.prepare('DELETE FROM agent_chat_artifacts WHERE id = ?').run(artRow.id);
      } else {
        db.db
          .prepare(
            "UPDATE agent_chat_artifacts SET storage_path = '', absolute_path = '', size_bytes = 0, summary = ?, updated_at = ? WHERE id = ?"
          )
          .run('[已按清理规则清理磁盘文件]', ts, artRow.id);
      }
      deletedCount += 1;
      freedBytes += bytes;
    } catch (err) {
      errors.push({
        id: artRow.id,
        title: artRow.title || '',
        error: String(err?.message || err),
      });
    }
  }

  const summary = {
    deletedCount,
    freedBytes,
    errorsCount: errors.length,
    mode: plan.deleteMode,
    retentionDays: plan.retentionDays,
  };

  persistArtifactRulesFields(
    db,
    {
      retentionLastRunAt: ts,
      retentionLastSummary: summary,
    },
    ctx
  );

  db.addAudit({
    actor,
    module: 'agent_chat',
    action: 'cleanup_artifacts',
    target: plan.deleteMode,
    detail: `Retention cleanup (${plan.deleteMode}, days=${plan.retentionDays}, protectPinned=${plan.protectPinned}): deleted=${deletedCount}, freed=${freedBytes}B, errors=${errors.length}`,
  });

  return {
    ok: true,
    deletedCount,
    freedBytes,
    errors,
    lastRunAt: ts,
    summary,
  };
}

function listStorageTargets(db, { includeSecrets = false } = {}) {
  if (!db?.db) return [];
  const rows = db.db
    .prepare('SELECT * FROM agent_chat_storage_targets ORDER BY is_default DESC, created_at ASC')
    .all();
  return rows.map((row) => mapStorageTargetRow(row, { includeSecrets }));
}

function getStorageTargetById(db, targetId, { includeSecrets = false } = {}) {
  if (!db?.db || !targetId) return null;
  const row = db.db.prepare('SELECT * FROM agent_chat_storage_targets WHERE id = ?').get(targetId);
  return mapStorageTargetRow(row, { includeSecrets });
}

function getDefaultStorageTarget(db, requestedTargetId = '') {
  const cleanId = String(requestedTargetId || '').trim();
  if (cleanId) {
    const explicit = getStorageTargetById(db, cleanId, { includeSecrets: true });
    if (!explicit) throw makeHttpError(404, `存储目标 ${cleanId} 不存在`);
    if (!explicit.enabled) throw makeHttpError(400, `存储目标 ${explicit.name} 已被禁用`);
    return explicit;
  }
  const rules = getArtifactRules(db);
  const byRule = getStorageTargetById(db, rules.defaultTargetId, { includeSecrets: true });
  if (byRule && byRule.enabled) return byRule;
  const byFlag = db.db
    .prepare('SELECT * FROM agent_chat_storage_targets WHERE is_default = 1 AND enabled = 1 LIMIT 1')
    .get();
  if (byFlag) return mapStorageTargetRow(byFlag, { includeSecrets: true });
  const localDef = getStorageTargetById(db, DEFAULT_STORAGE_TARGET_ID, { includeSecrets: true });
  if (localDef) return localDef;
  return {
    id: DEFAULT_STORAGE_TARGET_ID,
    name: '本机默认产物库',
    protocol: 'local',
    isDefault: true,
    enabled: true,
    config: { rootDir: getDefaultArtifactsRoot(db) },
  };
}

function generateArtifactLabel(db, { roomId = '', category = 'file', filename = '', title = '' } = {}) {
  if (category === 'image') {
    const cnt = roomId
      ? db.db
          .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_artifacts WHERE room_id = ? AND category = 'image'")
          .get(roomId)?.cnt || 0
      : db.db
          .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_artifacts WHERE category = 'image'")
          .get()?.cnt || 0;
    return `图片${cnt + 1}`;
  }
  const displayName = String(filename || title || '文件').trim().slice(0, 40);
  return displayName || '文件';
}

async function storeArtifactObject({
  db,
  ctx = null,
  targetId = '',
  room = null,
  roomId = '',
  roomTitle = '',
  messageId = '',
  dshTaskId = '',
  roleId = '',
  roleName = '',
  source = 'generated',
  category = '',
  title = '',
  kind = 'markdown',
  filename = '',
  mimeType = '',
  buffer,
  summary = '',
  pinned = false,
} = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer ?? ''), 'utf8');
  const rules = getArtifactRules(db, ctx);
  const target = getDefaultStorageTarget(db, targetId);
  const defaultRoot = getDefaultArtifactsRoot(db, ctx);
  const adapter = createStorageAdapter(target, { defaultRootDir: defaultRoot });

  const resolvedRoom = room || (roomId ? getRoomById(db, roomId) : null);
  const effRoomId = String(resolvedRoom?.id || roomId || '').trim();
  const effRoomTitle = String(roomTitle || resolvedRoom?.name || effRoomId || '全局产物库').trim();

  let ext = extractExtFromFilename(filename);
  const imgCheck = validateImageIfApplicable(buf, mimeType, ext);
  let resolvedMime = String(mimeType || '').trim();
  if (imgCheck.isImage) {
    resolvedMime = imgCheck.mimeType;
    ext = imgCheck.ext;
  } else {
    if (!ext) {
      ext =
        category === 'html' || kind === 'html'
          ? 'html'
          : kind === 'markdown' || category === 'report'
            ? 'md'
            : 'txt';
    }
    if (!resolvedMime) {
      resolvedMime = inferMimeFromExt(ext);
    }
  }

  const resolvedCategory = VALID_ARTIFACT_CATEGORIES.has(category)
    ? category
    : inferArtifactCategory({ mimeType: resolvedMime, ext, source });
  const resolvedSource = VALID_ARTIFACT_SOURCES.has(source) ? source : 'generated';
  const effRoleId = String(roleId || '').trim();
  const effRoleName = resolveRoleDisplayName(db, effRoleId, roleName, resolvedSource);
  const pathRole =
    resolvedSource === 'upload' && !effRoleId
      ? 'uploads'
      : effRoleName || effRoleId || 'assistant';
  const cleanTitle = String(title || filename || 'Agent 产物').trim().slice(0, 120) || 'Agent 产物';
  const cleanFilename = String(filename || `${cleanTitle}.${ext}`).trim().slice(0, 160);
  const id = generateId('art');
  const shortId = id.replace(/[^a-zA-Z0-9]/g, '').slice(-8).toLowerCase();
  const storagePath = renderArtifactPath(rules.pathTemplate, {
    role: pathRole,
    roleName: effRoleName,
    roleId: effRoleId,
    room: effRoomTitle,
    type: resolvedCategory,
    category: resolvedCategory,
    title: cleanTitle.replace(/\.[^.]+$/, ''),
    shortId,
    ext,
  });

  const putRes = await adapter.putObject({
    id,
    storagePath,
    filename: cleanFilename,
    buffer: buf,
    contentType: resolvedMime,
  });

  let absolutePath = putRes.absolutePath || '';
  if (target.protocol !== 'local' && rules.keepLocalMirror) {
    try {
      const mirrorRoot = path.join(defaultRoot, '_mirror');
      const mirrorSafe = resolveSafeLocalPath(mirrorRoot, storagePath);
      await fs.mkdir(path.dirname(mirrorSafe.absolutePath), { recursive: true });
      await fs.writeFile(mirrorSafe.absolutePath, buf);
      if (!absolutePath) absolutePath = mirrorSafe.absolutePath;
    } catch {
      // Best-effort local mirror
    }
  }

  // Non-blocking multi-target async mirror replication
  if (Array.isArray(rules.mirrorTargetIds) && rules.mirrorTargetIds.length > 0) {
    const mirrorTargets = rules.mirrorTargetIds
      .filter((mid) => mid && mid !== target.id)
      .map((mid) => getStorageTargetById(db, mid, { includeSecrets: true }))
      .filter((mt) => mt && mt.enabled && mt.id !== target.id);

    if (mirrorTargets.length > 0) {
      void Promise.allSettled(
        mirrorTargets.map(async (mirrorTarget) => {
          try {
            const mirrorAdapter = createStorageAdapter(mirrorTarget, {
              defaultRootDir: defaultRoot,
            });
            await mirrorAdapter.put(storagePath, buf, {
              id,
              filename: cleanFilename,
              mimeType: resolvedMime,
            });
          } catch (err) {
            try {
              db.addAudit({
                actor: 'artifact_mirror',
                module: 'agent_chat',
                action: 'artifact_mirror_failed',
                target: `${id}:${mirrorTarget.id}`,
                detail: `Mirror to "${mirrorTarget.name}" (${mirrorTarget.protocol}) failed for ${storagePath}: ${String(err?.message || err).slice(0, 240)}`,
              });
            } catch {
              // Ignore audit write error if DB is closing
            }
          }
        })
      );
    }
  }

  const digest = sha256Buffer(buf);
  const textLike = isTextLikeArtifact(resolvedMime, ext);
  const excerpt = textLike ? extractTextExcerpt(buf, MAX_TEXT_EXCERPT_CHARS) : '';
  const storedContent = textLike && buf.length <= 256 * 1024 ? excerpt : '';
  const label = generateArtifactLabel(db, {
    roomId: effRoomId,
    category: resolvedCategory,
    filename: cleanFilename,
    title: cleanTitle,
  });
  const ts = nowIso();

  db.db
    .prepare(`
      INSERT INTO agent_chat_artifacts (
        id, room_id, room_title, room_disbanded, message_id, dsh_task_id, role_id, role_name,
        source, category, title, kind, filename, ext, mime_type, size_bytes, target_id, protocol,
        storage_path, absolute_path, sha256, excerpt, label, pinned, content, summary, exported_note_id,
        created_at, updated_at
      ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
    `)
    .run(
      id,
      effRoomId,
      effRoomTitle,
      String(messageId || ''),
      String(dshTaskId || ''),
      effRoleId,
      effRoleName,
      resolvedSource,
      resolvedCategory,
      cleanTitle,
      String(kind || (resolvedCategory === 'report' ? 'markdown' : resolvedCategory)),
      cleanFilename,
      ext,
      resolvedMime,
      buf.length,
      target.id,
      target.protocol,
      storagePath,
      absolutePath,
      digest,
      excerpt,
      label,
      pinned ? 1 : 0,
      storedContent,
      String(summary || excerpt.slice(0, 200)).slice(0, 300),
      ts,
      ts
    );

  const row = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(id);
  const enrichCtx = buildArtifactEnrichmentContext(db, [row], ctx);
  return mapArtifactRow(row, enrichCtx);
}

async function readArtifactBuffer(db, artRow, ctx = null) {
  if (!artRow) throw makeHttpError(404, '产物不存在');
  const defaultRoot = getDefaultArtifactsRoot(db, ctx);
  const target =
    getStorageTargetById(db, artRow.target_id, { includeSecrets: true }) ||
    getDefaultStorageTarget(db);

  if (artRow.storage_path && target) {
    try {
      const adapter = createStorageAdapter(target, { defaultRootDir: defaultRoot });
      return await adapter.getObject({
        id: artRow.id,
        storagePath: artRow.storage_path,
        absolutePath: artRow.absolute_path,
        filename: artRow.filename,
      });
    } catch (err) {
      // Fallback to local mirror if external storage is temporarily unavailable
      if (target.protocol !== 'local') {
        try {
          const mirrorSafe = resolveSafeLocalPath(path.join(defaultRoot, '_mirror'), artRow.storage_path);
          return await fs.readFile(mirrorSafe.absolutePath);
        } catch {
          // ignore mirror miss
        }
      }
      if (!artRow.content) throw err;
    }
  }
  if (artRow.content) {
    return Buffer.from(String(artRow.content), 'utf8');
  }
  throw makeHttpError(404, '产物内容文件不存在');
}

async function deleteArtifactObject(db, artRow, ctx = null) {
  if (!artRow || (!artRow.storage_path && !artRow.absolute_path)) return false;
  const defaultRoot = getDefaultArtifactsRoot(db, ctx);
  let deleted = false;
  const target = getStorageTargetById(db, artRow.target_id, { includeSecrets: true });
  if (target) {
    try {
      const adapter = createStorageAdapter(target, { defaultRootDir: defaultRoot });
      const res = await adapter.deleteObject({
        id: artRow.id,
        storagePath: artRow.storage_path,
        absolutePath: artRow.absolute_path,
        filename: artRow.filename,
      });
      deleted = Boolean(res?.deleted);
      if (target.protocol === 'local' && artRow.absolute_path) {
        await pruneEmptyParentDirs(artRow.absolute_path, adapter.rootDir || defaultRoot);
      }
    } catch {
      // Continue attempting mirror / fallback cleanup
    }
  } else if (artRow.protocol === 'local' && artRow.storage_path) {
    try {
      const localSafe = resolveSafeLocalPath(defaultRoot, artRow.storage_path);
      try {
        await fs.unlink(localSafe.absolutePath);
        deleted = true;
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      await pruneEmptyParentDirs(localSafe.absolutePath, defaultRoot);
    } catch {
      // ignore fallback local delete errors
    }
  }
  if (artRow.protocol !== 'local' && artRow.storage_path) {
    try {
      const mirrorRoot = path.join(defaultRoot, '_mirror');
      const mirrorSafe = resolveSafeLocalPath(mirrorRoot, artRow.storage_path);
      try {
        await fs.unlink(mirrorSafe.absolutePath);
        deleted = true;
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      await pruneEmptyParentDirs(mirrorSafe.absolutePath, mirrorRoot);
    } catch {
      // ignore
    }
  }
  return deleted;
}

const CODE_LANG_EXT_MAP = Object.freeze({
  js: 'js', javascript: 'js', mjs: 'mjs', ts: 'ts', typescript: 'ts',
  py: 'py', python: 'py', sh: 'sh', bash: 'sh', shell: 'sh', ps1: 'ps1', powershell: 'ps1',
  sql: 'sql', json: 'json', yaml: 'yaml', yml: 'yml', toml: 'toml', ini: 'ini', conf: 'conf',
  nginx: 'conf', html: 'html', css: 'css', cpp: 'cpp', 'c++': 'cpp', c: 'c', go: 'go', rust: 'rs', rs: 'rs',
});

const EXPLICIT_ARTIFACT_DOC_INTENT_RE =
  /生成.*(?:报告|文档|PRD|方案文档)|写一份.*(?:报告|文档|方案)|导出|保存为(?:文件|文档|md)/i;

const EXPLICIT_ARTIFACT_CODE_INTENT_RE =
  /(?:导出|保存为(?:文件|脚本|配置|代码)|生成.*(?:脚本|配置文件|文件)|写(?:一个|份|个).*(?:完整)?(?:脚本|配置文件)|帮我写.*(?:脚本|配置文件))/i;

export async function maybeAutoArchiveGeneratedArtifact({
  db,
  ctx = null,
  room = null,
  roomId = '',
  messageId = '',
  roleId = '',
  roleName = '',
  content = '',
  userContent = '',
  isChitchat = false,
  isSocialFastChat = false,
} = {}) {
  if (!db?.db || isChitchat || isSocialFastChat) return [];
  const rules = getArtifactRules(db, ctx);
  if (!rules.autoArchiveGenerated) return [];
  const text = String(content || '').trim();
  if (!text) return [];

  const effRoleName =
    resolveRoleDisplayName(db, roleId, roleName, 'generated') || roleName || roleId || 'assistant';
  const headingMatch = text.match(/^#{1,3}\s+([^\r\n]{2,80})/m);
  const mdHeadingTitle = headingMatch ? headingMatch[1].replace(/[*`#]/g, '').trim() : '';

  const candidates = [];

  // 1) Full HTML document fenced block (e.g. ```html containing <!doctype html or <html with >= 10 lines)
  //    Takes precedence even when surrounding reply also contains Markdown `#` headings.
  const htmlFenceRe = /```(html|htm)[ \t]*\r?\n([\s\S]*?)```/gi;
  let htmlMatch;
  while ((htmlMatch = htmlFenceRe.exec(text)) !== null) {
    const body = String(htmlMatch[2] || '').trim();
    const lineCount = body.split(/\r?\n/).length;
    if (lineCount >= 10 && /<!doctype\s+html|<html[\s>]/i.test(body)) {
      const titleTagMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const htmlHMatch = body.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
      const extractedTitle =
        (titleTagMatch && titleTagMatch[1].replace(/\s+/g, ' ').trim()) ||
        (htmlHMatch && htmlHMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()) ||
        mdHeadingTitle ||
        `${effRoleName}-交互页面`;
      const cleanHtmlTitle = extractedTitle.slice(0, 80) || `${effRoleName}-交互页面`;
      candidates.push({
        title: cleanHtmlTitle,
        filename: `${cleanHtmlTitle}.html`,
        category: 'html',
        kind: 'html',
        mimeType: 'text/html; charset=utf-8',
        buffer: Buffer.from(body, 'utf8'),
      });
      break;
    }
  }

  // 2) Otherwise: Markdown report — only auto-archive on explicit doc/export intent (>=400 chars)
  //    or truly long standalone structured document (>=2600 chars & >=3 Markdown headings)
  const hasExplicitDocIntent = EXPLICIT_ARTIFACT_DOC_INTENT_RE.test(String(userContent || ''));
  const headingCount = (text.match(/^#{1,3}\s+/gm) || []).length;
  const shouldArchiveMarkdownReport =
    Boolean(headingMatch) &&
    ((hasExplicitDocIntent && text.length >= 400) || (text.length >= 2600 && headingCount >= 3));
  if (candidates.length === 0 && shouldArchiveMarkdownReport) {
    const title = mdHeadingTitle || '分析报告';
    candidates.push({
      title,
      filename: `${title}.md`,
      category: 'report',
      kind: 'markdown',
      mimeType: 'text/markdown; charset=utf-8',
      buffer: Buffer.from(text, 'utf8'),
    });
  } else if (candidates.length === 0) {
    // 3) Code / config block: >= 25 non-empty lines by default, or >= 4 lines if user explicitly asked to save/export/write a script or config file
    const hasExplicitCodeIntent =
      hasExplicitDocIntent || EXPLICIT_ARTIFACT_CODE_INTENT_RE.test(String(userContent || ''));
    const minCodeLines = hasExplicitCodeIntent ? 4 : 25;
    const fenceRe = /```([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/g;
    let m;
    while ((m = fenceRe.exec(text)) !== null) {
      const lang = String(m[1] || '').trim().toLowerCase();
      const body = String(m[2] || '').trim();
      const lines = body.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length < minCodeLines) continue;
      const ext = CODE_LANG_EXT_MAP[lang] || 'txt';
      const category =
        ext === 'html'
          ? 'html'
          : ['json', 'yaml', 'yml', 'toml', 'ini', 'conf'].includes(ext)
            ? 'config'
            : 'code';
      const title =
        mdHeadingTitle ||
        `${effRoleName}-${category === 'config' ? '配置片段' : category === 'html' ? '交互页面' : '代码片段'}`;
      candidates.push({
        title,
        filename: `${title}.${ext}`,
        category,
        kind: category,
        mimeType: inferMimeFromExt(ext),
        buffer: Buffer.from(body, 'utf8'),
      });
      break;
    }
  }

  const archived = [];
  for (const cand of candidates) {
    const digest = sha256Buffer(cand.buffer);
    if (messageId) {
      const dup = db.db
        .prepare('SELECT id FROM agent_chat_artifacts WHERE message_id = ? AND sha256 = ?')
        .get(messageId, digest);
      if (dup) continue;
    }
    try {
      const art = await storeArtifactObject({
        db,
        ctx,
        room,
        roomId,
        messageId,
        roleId,
        roleName: effRoleName,
        source: 'generated',
        category: cand.category,
        title: cand.title,
        kind: cand.kind,
        filename: cand.filename,
        mimeType: cand.mimeType,
        buffer: cand.buffer,
      });
      archived.push({
        id: art.id,
        label: art.label,
        title: art.title,
        filename: art.filename,
        category: art.category,
        mimeType: art.mimeType,
        sizeBytes: art.sizeBytes,
        storagePath: art.storagePath,
        previewUrl: art.previewUrl,
      });
    } catch {
      // Non-fatal if external storage is temporarily unreachable
    }
  }
  return archived;
}

function closeMinimalHtmlTagsForArtifact(rawHtml = '') {
  let doc = String(rawHtml || '').trim();
  const openScripts = (doc.match(/<script[\s>]/gi) || []).length;
  const closeScripts = (doc.match(/<\/script>/gi) || []).length;
  if (openScripts > closeScripts) doc += '\n</script>';
  const openStyles = (doc.match(/<style[\s>]/gi) || []).length;
  const closeStyles = (doc.match(/<\/style>/gi) || []).length;
  if (openStyles > closeStyles) doc += '\n</style>';
  const hasFullDoc = /<!doctype\s+html|<html[\s>]/i.test(doc);
  if (hasFullDoc) {
    if (/<head[\s>]/i.test(doc) && !/<\/head>/i.test(doc) && !/<body[\s>]/i.test(doc)) {
      doc += '\n</head><body>';
    }
    if (!/<\/body>/i.test(doc)) doc += '\n</body>';
    if (!/<\/html>/i.test(doc)) doc += '\n</html>';
    return doc;
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;box-sizing:border-box;background:#fff;color:#0f172a;}</style></head><body>${doc}</body></html>`;
}

function sanitizeHtmlArtifactSlug(raw = '') {
  const slug = String(raw || '')
    .normalize('NFKC')
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.\s]+|[-.\s]+$/g, '')
    .slice(0, 48);
  return slug || 'preview';
}

export async function externalizeHtmlFromAgentReply(
  db,
  {
    room = null,
    roomId = '',
    roomTitle = '',
    messageId = '',
    roleId = '',
    roleName = '',
    content = '',
  } = {}
) {
  const original = String(content || '');
  if (!db?.db || !original || !original.includes('```')) {
    return { content: original, htmlArtifacts: [] };
  }

  const normalized = original.replace(/\r\n?/g, '\n');
  const candidates = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)[ \t]*\n([\s\S]*?)```/g;
  let match;
  let lastClosedEnd = 0;

  while ((match = fenceRe.exec(normalized)) !== null) {
    lastClosedEnd = match.index + match[0].length;
    const lang = String(match[1] || '').trim().toLowerCase();
    const body = String(match[2] || '').trim();
    if (body.length < 60) continue;
    const isHtmlFence = lang === 'html' || lang === 'htm';
    const isSvgFence = lang === 'svg' && /<svg[\s>]/i.test(body);
    const looksLikeHtmlDoc =
      isHtmlFence &&
      /(?:<!doctype\s+html|<html[\s>]|<body[\s>]|<style[\s>]|<script[\s>]|<(?:div|section|main|header|nav|canvas|form|table)[\s>])/i.test(
        body
      );
    if (!looksLikeHtmlDoc && !isSvgFence) continue;

    let title = isSvgFence ? 'SVG 图形预览' : 'HTML 页面预览';
    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      const cleanTitle = titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 64);
      if (cleanTitle) title = cleanTitle;
    }

    const isFullDoc = /<!doctype\s+html|<html[\s>]/i.test(body);
    const htmlDoc = isFullDoc
      ? body
      : `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;box-sizing:border-box;background:#fff;color:#0f172a;}</style></head><body>${body}</body></html>`;

    const preferMobile =
      !isSvgFence &&
      /(?:移动端|手机端|mobile|max-width:\s*(?:3\d\d|4[0-8]\d)px|iphone|app\s*前端)/i.test(
        `${title}\n${body.slice(0, 1800)}`
      );

    candidates.push({
      start: match.index,
      end: match.index + match[0].length,
      title,
      htmlDoc,
      preferMobile,
      truncated: false,
    });
    if (candidates.length >= 2) break;
  }

  // Handle trailing unclosed ```html / ```svg block truncated by max_tokens
  if (candidates.length < 2) {
    const tail = normalized.slice(lastClosedEnd);
    const unclosedMatch = tail.match(/```(html|htm|svg)[ \t]*\n([\s\S]+)$/i);
    if (unclosedMatch && unclosedMatch[2]) {
      const lang = String(unclosedMatch[1] || '').trim().toLowerCase();
      const body = String(unclosedMatch[2] || '').trim();
      const isSvgFence = lang === 'svg' && /<svg[\s>]/i.test(body);
      const looksLikeTruncatedHtml =
        (lang === 'html' || lang === 'htm') &&
        body.length >= 120 &&
        /(?:<!doctype\s+html|<html[\s>]|<style[\s>]|<body[\s>])/i.test(body);
      if (looksLikeTruncatedHtml || (isSvgFence && body.length >= 120)) {
        let title = isSvgFence ? 'SVG 图形预览' : 'HTML 页面预览';
        const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (titleMatch && titleMatch[1]) {
          const cleanTitle = titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 64);
          if (cleanTitle) title = cleanTitle;
        }
        const htmlDoc = isSvgFence
          ? `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:16px;background:#fff;">${body}${/<\/svg>/i.test(body) ? '' : '</svg>'}</body></html>`
          : closeMinimalHtmlTagsForArtifact(body);
        const preferMobile =
          !isSvgFence &&
          /(?:移动端|手机端|mobile|max-width:\s*(?:3\d\d|4[0-8]\d)px|iphone|app\s*前端)/i.test(
            `${title}\n${body.slice(0, 1800)}`
          );
        const absStart = lastClosedEnd + (unclosedMatch.index || 0);
        candidates.push({
          start: absStart,
          end: normalized.length,
          title,
          htmlDoc,
          preferMobile,
          truncated: true,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return { content: original, htmlArtifacts: [] };
  }

  const resolvedRoom = room || (roomId ? getRoomById(db, roomId) : null);
  const effRoomId = String(resolvedRoom?.id || roomId || '').trim();
  const effRoomTitle = String(roomTitle || resolvedRoom?.name || effRoomId || '').trim();
  const htmlArtifacts = [];
  const strippedRanges = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const cand = candidates[idx];
    const buf = Buffer.from(cand.htmlDoc, 'utf8');
    const digest = sha256Buffer(buf);
    const slug = sanitizeHtmlArtifactSlug(cand.title);
    const filename = `${slug}${candidates.length > 1 ? `-${idx + 1}` : ''}.html`;

    try {
      let art = null;
      if (messageId) {
        const dupRow = db.db
          .prepare("SELECT * FROM agent_chat_artifacts WHERE message_id = ? AND sha256 = ? AND category = 'html'")
          .get(messageId, digest);
        if (dupRow) {
          art = mapArtifactRow(dupRow);
        }
      }
      if (!art) {
        art = await storeArtifactObject({
          db,
          room: resolvedRoom,
          roomId: effRoomId,
          roomTitle: effRoomTitle,
          messageId,
          roleId,
          roleName: resolveRoleDisplayName(db, roleId, roleName, 'generated') || roleName || roleId,
          source: 'generated',
          category: 'html',
          title: cand.title,
          kind: 'html',
          filename,
          mimeType: 'text/html; charset=utf-8',
          buffer: buf,
          summary: `独立 HTML 交互页面：${cand.title}`,
        });
      }
      if (art?.id) {
        htmlArtifacts.push({
          id: art.id,
          title: art.title || cand.title,
          filename: art.filename || filename,
          previewUrl: `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`,
          sizeBytes: Number(art.sizeBytes || buf.length),
          preferMobile: Boolean(cand.preferMobile),
          truncated: Boolean(cand.truncated),
        });
        strippedRanges.push({ start: cand.start, end: cand.end });
      }
    } catch {
      // If artifact write fails, keep inline block intact so no output is lost
    }
  }

  if (strippedRanges.length === 0) {
    return { content: original, htmlArtifacts: [] };
  }

  // Strip externalized fenced HTML/SVG blocks from message content (back-to-front)
  strippedRanges.sort((a, b) => b.start - a.start);
  let cleaned = normalized;
  for (const r of strippedRanges) {
    cleaned = `${cleaned.slice(0, r.start)}\n${cleaned.slice(r.end)}`;
  }
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  if (!cleaned) {
    cleaned =
      htmlArtifacts.length === 1
        ? `已生成交互页面「${htmlArtifacts[0].title}」（已保存为独立 HTML 产物文件）`
        : `已生成 ${htmlArtifacts.length} 个交互页面（${htmlArtifacts.map((a) => `「${a.title}」`).join('、')}，已保存为独立 HTML 产物文件）`;
  }

  return { content: cleaned, htmlArtifacts };
}

async function compactRolesInRoom({
  db,
  room,
  messages,
  roles,
  roleId = '',
  actor = 'admin',
  auditAction = 'compact_role_context',
} = {}) {
  const roomId = room.id;
  const rawRoleId = String(roleId ?? '').trim();
  const isAll = !rawRoleId || rawRoleId === 'all';
  const scope = isAll ? 'all' : 'role';
  const targetRoleId = isAll ? '' : rawRoleId;

  const beforeRoleMetrics = computeRoleContexts({ db, room, messages, roles });
  if (!isAll) {
    const roleExists =
      beforeRoleMetrics.roleContexts.some((rc) => rc.roleId === targetRoleId) ||
      roles.some((r) => r.id === targetRoleId);
    if (!roleExists) {
      throw makeHttpError(404, `角色 ${targetRoleId} 不存在`);
    }
  }

  const beforeByRoleId = new Map(beforeRoleMetrics.roleContexts.map((rc) => [rc.roleId, rc]));
  const targetRoleList = isAll
    ? beforeRoleMetrics.roleContexts.filter((rc) => rc.canCompact).map((rc) => rc.roleId)
    : beforeByRoleId.get(targetRoleId)?.canCompact
      ? [targetRoleId]
      : [];

  const beforeTokens = isAll
    ? beforeRoleMetrics.roleContexts.reduce((sum, rc) => sum + rc.usedTokens, 0)
    : beforeByRoleId.get(targetRoleId)?.usedTokens ?? 0;

  let latestCompletedRoomMsgId = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const sType = m.senderType ?? m.sender_type;
    if (sType === 'divider') continue;
    if (!m.status || m.status === 'completed' || sType === 'user') {
      latestCompletedRoomMsgId = m.id;
      break;
    }
  }

  const ts = nowIso();
  const compactedRoles = [];
  const explicitDividerId = room.dividerMsgId || '';

  for (const rid of targetRoleList) {
    const rc = beforeByRoleId.get(rid);
    if (!rc) continue;
    const existingRow = getRoleContextRow(db, roomId, rid);
    const prevCompactedId = String(existingRow?.compacted_after_msg_id || '').trim();
    const { segment } = getActiveSegmentForCut(messages, explicitDividerId, prevCompactedId);
    const { relatedMessages } = collectRoleRelatedMessages(segment, rid, roles, room);

    let latestRelatedMsgId = '';
    for (let i = relatedMessages.length - 1; i >= 0; i--) {
      const cand = relatedMessages[i]?.msg;
      if (cand?.id) {
        latestRelatedMsgId = cand.id;
        break;
      }
    }

    let nextCompactedAfterMsgId = latestRelatedMsgId || latestCompletedRoomMsgId || prevCompactedId;
    if (latestRelatedMsgId && latestCompletedRoomMsgId) {
      const relIdx = messages.findIndex((m) => m.id === latestRelatedMsgId);
      const roomIdx = messages.findIndex((m) => m.id === latestCompletedRoomMsgId);
      if (roomIdx >= relIdx) {
        nextCompactedAfterMsgId = latestCompletedRoomMsgId;
      }
    }

    const newSummaryText = buildRoleCompactedSummary({
      existingSummary: existingRow?.summary_text || '',
      relatedMessages,
      roleName: rc.roleName,
      dialogueAndToolTokens: rc.dialogueTokens + rc.toolTokens,
    });

    const afterSummaryTokens = newSummaryText ? estimateTokens(newSummaryText) : 0;
    const afterRoleTokens = rc.systemTokens + afterSummaryTokens;
    const savedForRole = Math.max(0, rc.usedTokens - afterRoleTokens);
    const nextCompactCount = toNonNegInt(existingRow?.compact_count) + 1;
    const nextSavedTotal = toNonNegInt(existingRow?.saved_tokens_total) + savedForRole;

    upsertRoleContextRow(db, {
      roomId,
      roleId: rid,
      compactedAfterMsgId: nextCompactedAfterMsgId,
      summaryText: newSummaryText,
      compactCount: nextCompactCount,
      savedTokensTotal: nextSavedTotal,
      updatedAt: ts,
    });

    compactedRoles.push({
      roleId: rid,
      roleName: rc.roleName,
      beforeTokens: rc.usedTokens,
      afterTokens: afterRoleTokens,
      savedTokens: savedForRole,
      compactCount: nextCompactCount,
      compactedAfterMsgId: nextCompactedAfterMsgId,
      summaryExcerpt: newSummaryText.slice(0, 100),
    });
  }

  if (isAll) {
    await acpPool.evictSessionsByPrefix(`${roomId}:`);
  } else if (targetRoleId) {
    await acpPool.evictSessionsByPrefix(`${roomId}:${targetRoleId}:`);
  }

  const { contextStats: baseCompactStats } = assembleRoomContext({ room, messages, roles });
  const contextStats = enrichContextStatsWithRoles(baseCompactStats, {
    db,
    room,
    messages,
    roles,
  });
  const afterByRoleId = new Map(contextStats.roleContexts.map((rc) => [rc.roleId, rc]));
  const afterTokens = isAll
    ? contextStats.roleContexts.reduce((sum, rc) => sum + rc.usedTokens, 0)
    : afterByRoleId.get(targetRoleId)?.usedTokens ?? beforeTokens;
  const savedTokens = Math.max(0, beforeTokens - afterTokens);

  db.addAudit({
    actor,
    module: 'agent_chat',
    action: auditAction,
    target: isAll ? roomId : `${roomId}:${targetRoleId}`,
    detail: `Compacted ${isAll ? `${compactedRoles.length} roles` : `role ${targetRoleId}`} in room ${roomId} (before=${beforeTokens}, after=${afterTokens}, saved=${savedTokens})`,
  });

  return {
    ok: true,
    scope,
    targetRoleId,
    beforeTokens,
    afterTokens,
    savedTokens,
    compactedRoles,
    contextStats,
  };
}

function getActiveSubagents(messages = []) {
  return messages
    .filter((m) => m.senderType === 'agent' && ACTIVE_STATUSES.has(m.status))
    .map((m) => ({
      msgId: m.id,
      messageId: m.id,
      roleId: m.roleId,
      roleName: m.senderName,
      senderName: m.senderName,
      subagentSeq: m.subagentSeq,
      status: m.status,
      dshTaskId: m.dshTaskId,
      dshTeam: m.dshTeam,
      reviewMode: m.reviewMode,
      elapsedMs: m.elapsedMs,
      startedAt: m.createdAt,
    }));
}

function fallbackUnavailableModelBindings(db, catalog = [], unavailableNames = []) {
  if (!db?.db) return;
  const availableSet = new Set(
    (Array.isArray(catalog) ? catalog : [])
      .filter((m) => m && m.available !== false)
      .map((m) => String(m.id || '').trim())
      .filter(Boolean)
  );
  const blockedSet = new Set(
    [
      ...(Array.isArray(unavailableNames) ? unavailableNames : []),
      ...(Array.isArray(catalog) ? catalog.filter((m) => m && m.available === false).map((m) => m.id) : []),
    ]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
  );
  const isNowUnavailable = (modelId) => {
    const clean = String(modelId || '').trim();
    if (!clean || clean === 'dsh-auto') return false;
    if (blockedSet.has(clean)) return true;
    if (availableSet.size > 0 && !availableSet.has(clean)) return true;
    return false;
  };

  const curDefault = db.db
    .prepare("SELECT value FROM agent_chat_config WHERE key = 'default_acp_model'")
    .get()?.value;
  if (curDefault && isNowUnavailable(curDefault)) {
    upsertConfigKey(db, 'default_acp_model', DEFAULT_ACP_MODEL);
  }

  const ts = nowIso();
  const roleRows = db.db
    .prepare('SELECT role_id, default_model FROM agent_chat_role_prefs WHERE default_model != ?')
    .all('');
  const updateRoleStmt = db.db.prepare(
    'UPDATE agent_chat_role_prefs SET default_model = ?, updated_at = ? WHERE role_id = ?'
  );
  for (const row of roleRows) {
    if (row?.default_model && isNowUnavailable(row.default_model)) {
      updateRoleStmt.run(DEFAULT_ACP_MODEL, ts, row.role_id);
    }
  }
}

function upsertConfigKey(db, key, value) {
  const ts = nowIso();
  db.db
    .prepare(
      'INSERT INTO agent_chat_config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    )
    .run(key, String(value ?? ''), ts);
}

function insertArtifact(db, { roomId, messageId = '', dshTaskId = '', roleId = '', roleName = '', title, kind = 'markdown', filename = '', content = '', summary = '', source = 'generated', category = '' }) {
  const id = generateId('art');
  const ts = nowIso();
  const room = roomId ? getRoomById(db, roomId) : null;
  const strContent = String(content || '');
  const buf = Buffer.from(strContent, 'utf8');
  const ext = extractExtFromFilename(filename) || (kind === 'markdown' ? 'md' : 'txt');
  const mimeType = inferMimeFromExt(ext);
  const resolvedCategory = VALID_ARTIFACT_CATEGORIES.has(category)
    ? category
    : inferArtifactCategory({ mimeType, ext, source });
  const effRoleId = String(roleId || '').trim();
  const effRoleName = resolveRoleDisplayName(db, effRoleId, roleName, source);
  const cleanTitle = String(title || 'Agent 交付物').slice(0, 120);
  const cleanFilename = String(filename || `${cleanTitle}.${ext}`).slice(0, 160);
  const label = generateArtifactLabel(db, { roomId, category: resolvedCategory, filename: cleanFilename, title: cleanTitle });
  db.db
    .prepare(`
      INSERT INTO agent_chat_artifacts (
        id, room_id, room_title, room_disbanded, message_id, dsh_task_id, role_id, role_name,
        source, category, title, kind, filename, ext, mime_type, size_bytes, target_id, protocol,
        storage_path, absolute_path, sha256, excerpt, label, pinned, content, summary, exported_note_id,
        created_at, updated_at
      ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', '', '', ?, ?, ?, 0, ?, ?, '', ?, ?)
    `)
    .run(
      id,
      String(roomId || ''),
      String(room?.name || roomId || ''),
      String(messageId || ''),
      String(dshTaskId || ''),
      effRoleId,
      effRoleName,
      source,
      resolvedCategory,
      cleanTitle,
      kind,
      cleanFilename,
      ext,
      mimeType,
      buf.length,
      DEFAULT_STORAGE_TARGET_ID,
      sha256Buffer(buf),
      strContent.slice(0, MAX_TEXT_EXCERPT_CHARS),
      label,
      strContent,
      String(summary || '').slice(0, 300),
      ts,
      ts
    );
  const row = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(id);
  const enrichCtx = buildArtifactEnrichmentContext(db, [row]);
  return mapArtifactRow(row, enrichCtx);
}

// =============================================================================
// Live DSH Sync & Demo Async Execution
// =============================================================================

const HIGH_RISK_DEMO_RE =
  /(?:重启|删除|清理|清空|裁剪.*日志|部署|修改防火墙|重启服务|下线|停机|关机|强制停止|开机|(?:启动|停止|挂起)\s*(?:pve|虚拟机|容器|实例|vm|lxc|\d{3})|(?:切换|开启|启用|关闭|停用).*waf|waf.*(?:切换|开启|启用|关闭|停用)|rm\s+-rf|reboot|restart|shutdown|poweroff|deploy|高危|审批)/i;
const CODE_AUTHORING_ONLY_RE = /(?:编写|写一个|写一份|实现一个|设计一个).{0,28}(?:脚本|函数|代码|测试|工具)/i;

const NOTE_CREATE_INTENT_RE =
  /^(?:\s*@[a-zA-Z0-9_\u4e00-\u9fa5-]{1,32}\s*)*(?:帮我|请|麻烦|顺便)?(?:记一条|新增一条|添加一条|写一条|创建一条|记录一条|保存一条|记一下|记个|新增|添加|创建|记录)(?:个人)?(?:随手记|备忘录?|笔记)\s*[:：，,\s]\s*(.+)$/is;

const VPS_PROBE_INTENT_RE =
  /(?:(?:触发|执行|运行|开始|立即|帮我).*(?:全部|所有|全量)?\s*vps\s*节点.*(?:连通性|探针|探测|测速|检测)|(?:探测|检测|测速).*(?:全部|所有|全量)?\s*vps\s*节点)/i;

const OPENLUCKY_BACKUP_INTENT_RE =
  /(?:(?:手动|立即|导出|创建|执行|帮我).*(?:备份|快照).*openlucky|openlucky.*(?:手动|立即|导出|创建).*(?:备份|快照)|备份一次\s*openlucky)/i;

function isCodeAuthoringPrompt(userContent) {
  const str = String(userContent || '');
  return CODE_AUTHORING_ONLY_RE.test(str) && !/(?:立即执行|直接运行|rm\s+-rf|重启服务)/i.test(str);
}

function detectSafeWriteAction(userContent, pageContext = null) {
  const str = String(userContent || '').trim();
  if (!str || isCodeAuthoringPrompt(str)) return null;

  const noteMatch = str.match(NOTE_CREATE_INTENT_RE);
  if (noteMatch && noteMatch[1]?.trim()) {
    const rawBody = noteMatch[1].trim().replace(/^["'「『]+|["'」』]+$/g, '').trim();
    if (rawBody) {
      const firstClause = rawBody.split(/[\r\n。！？!?；;]/)[0]?.trim() || rawBody;
      return {
        kind: 'note_create',
        tool: 'personal_notes_manage',
        targetView: 'notes',
        mutatedViews: ['notes'],
        title: firstClause.slice(0, 48),
        body: rawBody.slice(0, 20000),
        location:
          pageContext && pageContext.enabled !== false && pageContext.label
            ? `AI副驾 · ${pageContext.label}`.slice(0, 120)
            : 'AI副驾',
      };
    }
  }

  // On notes page, also accept shorthand "帮我记一下：..." when not high-risk delete/clear
  if (
    pageContext &&
    pageContext.enabled !== false &&
    pageContext.view === 'notes' &&
    !/删除|清空|移除/.test(str)
  ) {
    const shortMatch = str.match(
      /^(?:\s*@[a-zA-Z0-9_\u4e00-\u9fa5-]{1,32}\s*)*(?:帮我|请|麻烦)?(?:记一下|记一条|记录一下)\s*[:：]\s*(.+)$/is
    );
    if (shortMatch && shortMatch[1]?.trim()) {
      const rawBody = shortMatch[1].trim().replace(/^["'「『]+|["'」』]+$/g, '').trim();
      if (rawBody) {
        const firstClause = rawBody.split(/[\r\n。！？!?；;]/)[0]?.trim() || rawBody;
        return {
          kind: 'note_create',
          tool: 'personal_notes_manage',
          targetView: 'notes',
          mutatedViews: ['notes'],
          title: firstClause.slice(0, 48),
          body: rawBody.slice(0, 20000),
          location: `AI副驾 · ${pageContext.label || '随手记'}`.slice(0, 120),
        };
      }
    }
  }

  if (!/删除|移除/.test(str) && VPS_PROBE_INTENT_RE.test(str)) {
    return {
      kind: 'vps_probe_all',
      tool: 'vps_node_manage',
      targetView: 'vps-sub',
      mutatedViews: ['vps-sub', 'home'],
    };
  }

  if (!/删除|清理|清空/.test(str) && OPENLUCKY_BACKUP_INTENT_RE.test(str)) {
    return {
      kind: 'openlucky_backup',
      tool: 'openlucky_backup',
      targetView: 'openlucky',
      mutatedViews: ['openlucky'],
    };
  }

  return null;
}

function isDemoHighRiskPrompt(userContent, pageContext = null) {
  const str = String(userContent || '');
  if (!str) return false;
  if (detectSafeWriteAction(str, pageContext)) return false;
  if (!HIGH_RISK_DEMO_RE.test(str)) return false;
  if (isCodeAuthoringPrompt(str)) return false;
  return true;
}

const EXTRA_SENSITIVE_NOTE_RE = /#密钥|PRIVATE KEY|sk-|password=|passwd|secret|token=/i;

function isNoteSensitive(note) {
  if (!note) return false;
  if (isSensitiveNote({ title: note.title, body: note.body, content: note.content, tags: note.tags })) {
    return true;
  }
  const combined = `${String(note.title || '')}\n${String(note.body || '')}\n${String(note.content || '')}`;
  return EXTRA_SENSITIVE_NOTE_RE.test(combined);
}

function isPersonalSpaceLocked(copilotCtx) {
  const lock = copilotCtx?.personalLock;
  if (!lock) return false;
  if (typeof lock.getLockStatus === 'function') {
    const st = lock.getLockStatus(copilotCtx.user || null);
    return Boolean(st?.pinConfigured && !st?.unlocked);
  }
  if (typeof lock.isLocked === 'function') {
    return Boolean(lock.isLocked(copilotCtx.user || null));
  }
  if (lock.pinConfigured === true && lock.unlocked === false) return true;
  if (lock.enabled === true && lock.locked === true) return true;
  return false;
}

function withSnapshotTimeout(promise, ms = 2500) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`snapshot_timeout_${ms}ms`)), ms);
      if (typeof timer.unref === 'function') timer.unref();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function buildCopilotCtx(ctx, actor = 'admin') {
  if (!ctx) return null;
  return {
    config: ctx.config,
    db: ctx.db,
    pve: ctx.pve,
    openlucky: ctx.openlucky,
    waf: ctx.waf,
    headscale: ctx.headscale,
    headscaleDns: ctx.headscaleDns,
    dsh: ctx.dsh,
    scheduler: ctx.scheduler,
    personalLock: ctx.personalLock,
    user: ctx.user || null,
    actor,
  };
}

export async function extractPageSnapshot(copilotCtx, rawView = '') {
  const view = String(rawView || '').trim().toLowerCase();
  if (!copilotCtx || !view) return null;
  const label = PAGE_VIEW_LABELS[view] || view;

  try {
    if (
      view === 'homelab-overview' ||
      view === 'homelab' ||
      view === 'infra-overview' ||
      view === 'topology'
    ) {
      const overviewLabel = '家庭网络中枢全域实况';
      const [pveRes, meshRes, luckyRes, wafRes, vpsRes, logsRes, gwRes, routesRes] =
        await Promise.allSettled([
          copilotCtx.pve?.getOverview
            ? withSnapshotTimeout(copilotCtx.pve.getOverview(), 2500)
            : Promise.resolve(null),
          copilotCtx.headscale?.getOverview
            ? withSnapshotTimeout(copilotCtx.headscale.getOverview(), 2500)
            : Promise.resolve(null),
          copilotCtx.openlucky?.getOverview
            ? withSnapshotTimeout(copilotCtx.openlucky.getOverview(), 2500)
            : Promise.resolve(null),
          copilotCtx.waf?.getStatus
            ? withSnapshotTimeout(copilotCtx.waf.getStatus(), 2500)
            : Promise.resolve(null),
          copilotCtx.db
            ? withSnapshotTimeout(
                Promise.resolve({
                  nodes: copilotCtx.db.listNodes?.() || [],
                  subs: copilotCtx.db.listSubscriptions?.() || [],
                }),
                2500
              )
            : Promise.resolve(null),
          copilotCtx.db?.getSecuritySummary24h
            ? withSnapshotTimeout(Promise.resolve(copilotCtx.db.getSecuritySummary24h()), 2500)
            : Promise.resolve(null),
          copilotCtx.dsh
            ? withSnapshotTimeout(
                Promise.all([
                  copilotCtx.dsh.fetchModels ? copilotCtx.dsh.fetchModels().catch(() => []) : Promise.resolve([]),
                  copilotCtx.dsh.listGatewayModels
                    ? copilotCtx.dsh.listGatewayModels({ forceRefresh: false }).catch(() => null)
                    : Promise.resolve(null),
                ]),
                2500
              )
            : Promise.resolve(null),
          copilotCtx.db?.listGatewayRoutes
            ? withSnapshotTimeout(Promise.resolve(copilotCtx.db.listGatewayRoutes()), 2500)
            : Promise.resolve(null),
        ]);

      const parts = [];
      const kpis = [];
      const items = [];
      let overallTone = 'ok';
      const recordAdapterUnavailable = (name) => {
        if (overallTone === 'ok') overallTone = 'warn';
        parts.push(`- ${name}: 采集超时或暂不可达`);
        items.push({
          name,
          meta: '实时采集',
          status: '采集超时或暂不可达',
          tone: 'warn',
        });
      };

      if (pveRes.status === 'rejected') {
        recordAdapterUnavailable('Proxmox VE (PVE)');
      } else if (pveRes.status === 'fulfilled' && pveRes.value) {
        const ov = pveRes.value;
        const s = ov.summary || {};
        const nodes = Array.isArray(ov.nodes) ? ov.nodes : [];
        const nodesOnline = s.nodesOnline ?? nodes.filter((n) => n.online).length;
        const nodesTotal = s.nodesTotal ?? nodes.length;
        const vmsRunning = s.vmsRunning ?? 0;
        const vmsTotal = s.vmsTotal ?? 0;
        const lxcRunning = s.lxcRunning ?? 0;
        const lxcTotal = s.lxcTotal ?? 0;
        const n0 = nodes[0];
        const hostMetric = n0 ? `(${n0.node} CPU ${n0.cpuPct ?? 0}%/内存 ${n0.memPct ?? 0}%)` : '';
        parts.push(
          `PVE: 状态=${ov.status || 'unknown'}，节点 ${nodesOnline}/${nodesTotal}${hostMetric}，VM ${vmsRunning}/${vmsTotal}，LXC ${lxcRunning}/${lxcTotal}`
        );
        const pveTone = nodesTotal > 0 && nodesOnline < nodesTotal ? 'warn' : 'ok';
        if (pveTone === 'warn') overallTone = 'warn';
        kpis.push({
          label: 'PVE 集群',
          value: `${nodesOnline}/${nodesTotal} 节点`,
          sub: `VM ${vmsRunning}/${vmsTotal} · LXC ${lxcRunning}/${lxcTotal}`,
          tone: pveTone,
        });
        items.push({
          name: 'Proxmox VE 虚拟化',
          meta: hostMetric || `${nodesTotal} 宿主机`,
          status: `VM ${vmsRunning}/${vmsTotal} · LXC ${lxcRunning}/${lxcTotal}`,
          tone: pveTone,
        });
      }

      if (meshRes.status === 'rejected') {
        recordAdapterUnavailable('Headscale Mesh');
      } else if (meshRes.status === 'fulfilled' && meshRes.value) {
        const s = meshRes.value.summary || {};
        const online = s.online ?? 0;
        const total = s.total ?? 0;
        const approved = s.approvedRoutes ?? 0;
        const pending = s.pendingRoutes ?? 0;
        parts.push(`Headscale Mesh: 在线 ${online}/${total}，已批路由 ${approved}，待批 ${pending}`);
        const meshTone = pending > 0 || (total > 0 && online < total) ? 'warn' : 'ok';
        if (meshTone === 'warn') overallTone = 'warn';
        kpis.push({
          label: 'Mesh 组网',
          value: `${online}/${total} 在线`,
          sub: pending > 0 ? `待批路由 ${pending} 条` : `已批路由 ${approved} 条`,
          tone: meshTone,
        });
        items.push({
          name: 'Headscale Mesh + Split DNS',
          meta: `已批路由 ${approved} 条`,
          status: `${online}/${total} 在线${pending > 0 ? ` · 待批 ${pending}` : ''}`,
          tone: meshTone,
        });
      }

      if (luckyRes.status === 'rejected') {
        recordAdapterUnavailable('OpenLucky 反代/SSL');
      } else if (luckyRes.status === 'fulfilled' && luckyRes.value) {
        const ov = luckyRes.value;
        const s = ov.summary || {};
        const wafSt = wafRes.status === 'fulfilled' ? wafRes.value : null;
        const certs = Array.isArray(ov.certificates) ? ov.certificates : [];
        const expiringSoon = certs.filter((c) => typeof c.daysLeft === 'number' && c.daysLeft <= 30).length;
        const domainsTotal = s.domainsTotal ?? (ov.pairedDomains || []).length;
        const rulesEnabled = s.rulesEnabled ?? 0;
        const rulesTotal = s.rulesTotal ?? 0;
        const protectedCount = wafSt?.protectedCount ?? 0;
        const wafMode = wafSt?.wafMode || wafSt?.status || 'unconfigured';
        parts.push(
          `OpenLucky 反代/WAF: 站点 ${domainsTotal}，规则 ${rulesEnabled}/${rulesTotal}，SSL 证书 ${certs.length}(30天到期 ${expiringSoon})，WAF 保护 ${protectedCount} 站(${wafMode})`
        );
        const luckyTone = expiringSoon > 0 ? 'warn' : 'ok';
        if (luckyTone === 'warn') overallTone = 'warn';
        kpis.push({
          label: '反代与 WAF',
          value: `${domainsTotal} 站点`,
          sub: `WAF ${protectedCount} 站 · 证书 ${certs.length}`,
          tone: luckyTone,
        });
        items.push({
          name: 'OpenLucky 反代 / SSL / WAF',
          meta: `规则 ${rulesEnabled}/${rulesTotal} · WAF ${wafMode}`,
          status: expiringSoon > 0 ? `${expiringSoon} 张证书即将到期` : `${certs.length} 张证书健康`,
          tone: luckyTone,
        });
      }

      if (wafRes.status === 'rejected') {
        recordAdapterUnavailable('WAF 防护');
      }

      if (vpsRes.status === 'rejected') {
        recordAdapterUnavailable('VPS 节点与订阅');
      } else if (vpsRes.status === 'fulfilled' && vpsRes.value) {
        const nodes = Array.isArray(vpsRes.value.nodes) ? vpsRes.value.nodes : [];
        const subs = Array.isArray(vpsRes.value.subs) ? vpsRes.value.subs : [];
        const onlineNodes = nodes.filter((n) => n.status === 'online').length;
        const activeSubs = subs.filter((s) => s.status === 'active').length;
        parts.push(`VPS/订阅: 节点在线 ${onlineNodes}/${nodes.length}，Clash/Mihomo 订阅活跃 ${activeSubs}/${subs.length}`);
        items.push({
          name: 'VPS 节点与订阅规则',
          meta: `活跃订阅 ${activeSubs}/${subs.length}`,
          status: `节点在线 ${onlineNodes}/${nodes.length}`,
          tone: nodes.length > 0 && onlineNodes < nodes.length ? 'warn' : 'ok',
        });
      }

      if (logsRes.status === 'rejected') {
        recordAdapterUnavailable('24h 安全日志');
      } else if (logsRes.status === 'fulfilled' && logsRes.value) {
        const sec = logsRes.value;
        parts.push(
          `24h 安全日志: 异常 ${sec.anomalyHits24h ?? 0}（WAF拦截 ${sec.attackHits24h ?? 0}，反代502/504 ${sec.proxyErrors24h ?? 0}，认证/设施异常 ${sec.infraAuthErrors24h ?? 0}）`
        );
        const logTone = (sec.attackHits24h ?? 0) > 0 ? 'danger' : (sec.anomalyHits24h ?? 0) > 0 ? 'warn' : 'ok';
        if (logTone === 'danger') overallTone = 'danger';
        else if (logTone === 'warn' && overallTone === 'ok') overallTone = 'warn';
        kpis.push({
          label: '24h 安全异常',
          value: `${sec.anomalyHits24h ?? 0} 条`,
          sub: `WAF ${sec.attackHits24h ?? 0} · 502/504 ${sec.proxyErrors24h ?? 0}`,
          tone: logTone,
        });
      }

      if (routesRes.status === 'rejected') {
        recordAdapterUnavailable('Service Gateway 免密网关');
      } else if (routesRes.status === 'fulfilled' && Array.isArray(routesRes.value)) {
        const routes = routesRes.value;
        const enabledRoutes = routes.filter((r) => r.enabled !== false).length;
        const gwRoutes = routes.filter((r) => r.authMode === 'gateway').length;
        parts.push(`Service Gateway: 路由 ${routes.length} 条（启用 ${enabledRoutes}，免密网关模式 ${gwRoutes}）`);
        if (routes.length > 0) {
          items.push({
            name: 'Service Gateway 免密网关',
            meta: `gateway 模式 ${gwRoutes} 条`,
            status: `启用 ${enabledRoutes}/${routes.length}`,
            tone: 'indigo',
          });
        }
      }

      if (gwRes.status === 'rejected') {
        recordAdapterUnavailable('模型网关/DSH');
      } else if (gwRes.status === 'fulfilled' && Array.isArray(gwRes.value)) {
        const [catalog, gwModels] = gwRes.value;
        const safeCatalog = Array.isArray(catalog) ? catalog : [];
        const availCount = safeCatalog.filter((m) => m && m.available !== false).length;
        const localUsage = copilotCtx.db
          ? aggregateLocalUsage(copilotCtx.db, BUILTIN_DSH_ROLES, 7)?.localUsage
          : null;
        const gwModelCount = Array.isArray(gwModels?.models) ? gwModels.models.length : 0;
        parts.push(
          `模型网关/DSH: 目录可用 ${availCount}/${safeCatalog.length}，LiteLLM=${gwModels?.synced ? `已同步(${gwModelCount}模型)` : '未同步'}，近7天本室调用 ${localUsage?.totals?.messages ?? 0} 次`
        );
      }

      const rawSummary =
        parts.length > 0
          ? parts.join('；')
          : 'Kuro Hub 当前控制平面在线，各子模块暂无额外采集数据。';
      const summaryText = rawSummary.length > 920 ? `${rawSummary.slice(0, 916)}…` : rawSummary;
      const panelCard = {
        view: 'homelab-overview',
        label: overviewLabel,
        title: overviewLabel,
        badge: `${parts.length} 个域已采集`,
        tone: overallTone,
        kpis: kpis.slice(0, 4),
        items: items.slice(0, 6),
        foot: '全域并发实时采集 · 点击右上角直达首页概览',
        actionLabel: '打开首页概览 ↗',
        actionView: 'home',
      };
      return { view: 'homelab-overview', label: overviewLabel, summaryText, panelCard };
    }

    if (view === 'pve' && copilotCtx.pve) {
      const ov = await copilotCtx.pve.getOverview();
      const s = ov?.summary || {};
      const nodes = Array.isArray(ov?.nodes) ? ov.nodes : [];
      const vms = Array.isArray(ov?.vms) ? ov.vms : [];
      const nodesOnline = s.nodesOnline ?? nodes.filter((n) => n.online).length;
      const nodesTotal = s.nodesTotal ?? nodes.length;
      const vmsRunning = s.vmsRunning ?? 0;
      const vmsTotal = s.vmsTotal ?? 0;
      const lxcRunning = s.lxcRunning ?? 0;
      const lxcTotal = s.lxcTotal ?? 0;
      const runningGuests = vmsRunning + lxcRunning;
      const totalGuests = vmsTotal + lxcTotal || vms.length;
      const nodeText = nodes
        .map((n) => `${n.node}(${n.online ? '在线' : '离线'}, CPU ${n.cpuPct ?? 0}%, 内存 ${n.memPct ?? 0}%)`)
        .join('、');
      const guestText = vms
        .map(
          (g) =>
            `${g.name} (VMID ${g.vmid}, ${g.type}, ${g.status}${g.protected ? ', 🔒受保护' : ''})`
        )
        .join('；');
      const summaryText = `PVE 集群状态=${ov?.status || 'unknown'}（模式=${ov?.mode || 'demo'}），在线节点 ${nodesOnline}/${nodesTotal}${nodeText ? ` [${nodeText}]` : ''}，QEMU 虚拟机 ${vmsRunning}/${vmsTotal} 运行中，LXC 容器 ${lxcRunning}/${lxcTotal} 运行中；实例明细：${guestText || '暂无实例'}`;
      const panelCard = {
        view: 'pve',
        title: '虚拟机 PVE 实时状态',
        badge: `运行中 ${runningGuests}/${totalGuests}`,
        tone: nodesTotal > 0 && nodesOnline < nodesTotal ? 'warn' : 'ok',
        kpis: [
          {
            label: '在线节点',
            value: `${nodesOnline}/${nodesTotal}`,
            sub: nodes[0] ? `CPU ${nodes[0].cpuPct ?? 0}% · 内存 ${nodes[0].memPct ?? 0}%` : '宿主机',
            tone: nodesTotal > 0 && nodesOnline === nodesTotal ? 'ok' : 'warn',
          },
          { label: 'QEMU 虚拟机', value: `${vmsRunning}/${vmsTotal}`, sub: '运行中', tone: 'blue' },
          { label: 'LXC 容器', value: `${lxcRunning}/${lxcTotal}`, sub: '运行中', tone: 'indigo' },
        ],
        items: vms.slice(0, 5).map((g) => ({
          name: g.name,
          meta: `VMID ${g.vmid} · ${String(g.type || 'qemu').toUpperCase()}${g.protected ? ' · 受保护' : ''}`,
          status: g.status === 'running' ? `运行中 · 内存 ${Math.round(g.memPct ?? 0)}%` : g.status || '已停止',
          tone: g.status === 'running' ? (Number(g.memPct || 0) >= 85 ? 'warn' : 'ok') : 'warn',
        })),
        chartType: 'bar',
        chartTitle: 'PVE 实例内存占用对比',
        chartSubtitle: nodes[0] ? `宿主机 ${nodes[0].node} CPU ${nodes[0].cpuPct ?? 0}% · 内存 ${nodes[0].memPct ?? 0}%` : '',
        chartUnit: '%',
        chartData: vms.slice(0, 6).map((g) => ({
          label: g.name,
          value: g.status === 'running' ? Number(g.memPct || 0) : 0,
          tone: Number(g.memPct || 0) >= 85 ? 'danger' : Number(g.memPct || 0) >= 70 ? 'warn' : 'blue',
        })),
        foot: '实时采集 · 点击右上角直达面板',
        actionLabel: '打开虚拟机 PVE ↗',
        actionView: 'pve',
      };
      return { view, label, summaryText, panelCard };
    }

    if (view === 'openlucky' && copilotCtx.openlucky) {
      const [ov, wafSt] = await Promise.all([
        copilotCtx.openlucky.getOverview(),
        copilotCtx.waf ? copilotCtx.waf.getStatus().catch(() => null) : Promise.resolve(null),
      ]);
      const s = ov?.summary || {};
      const certs = Array.isArray(ov?.certificates) ? ov.certificates : [];
      const sortedCerts = certs
        .slice()
        .sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
      const expiringSoon = sortedCerts.filter(
        (c) => typeof c.daysLeft === 'number' && c.daysLeft <= 30
      );
      const certText = sortedCerts
        .slice(0, 4)
        .map((c) => `${c.name}(剩余 ${c.daysLeft ?? '?'} 天)`)
        .join('、');
      const backupsCount = Array.isArray(ov?.backups) ? ov.backups.length : 0;
      const domainsTotal = s.domainsTotal ?? (ov?.pairedDomains || []).length;
      const certsTotal = s.certsTotal ?? certs.length;
      const protectedCount = wafSt?.protectedCount ?? 0;
      const summaryText = `OpenLucky 配对站点 ${domainsTotal} 个（反代规则启用 ${s.rulesEnabled ?? 0}/${s.rulesTotal ?? 0}），WAF 保护站点 ${protectedCount} 个（状态=${wafSt?.wafMode || wafSt?.status || 'unconfigured'}），SSL 证书 ${certsTotal} 张（30天内即将到期 ${expiringSoon.length} 张${certText ? `：${certText}` : ''}），本地备份快照 ${backupsCount} 份`;
      const panelCard = {
        view: 'openlucky',
        title: '反代与 SSL 证书',
        badge: expiringSoon.length > 0 ? `${expiringSoon.length} 张即将到期` : `${certsTotal} 张证书正常`,
        tone: expiringSoon.length > 0 ? 'warn' : 'ok',
        kpis: [
          {
            label: '配对站点',
            value: `${domainsTotal} 个`,
            sub: `规则启用 ${s.rulesEnabled ?? 0}/${s.rulesTotal ?? 0}`,
            tone: 'indigo',
          },
          {
            label: 'WAF 保护',
            value: `${protectedCount} 站`,
            sub: wafSt?.wafMode || wafSt?.status || '未配置',
            tone: protectedCount > 0 ? 'ok' : 'blue',
          },
          {
            label: 'SSL 证书',
            value: `${certsTotal} 张`,
            sub: expiringSoon.length > 0 ? `30天内到期 ${expiringSoon.length} 张` : '有效期健康',
            tone: expiringSoon.length > 0 ? 'warn' : 'ok',
          },
          { label: '配置备份', value: `${backupsCount} 份`, sub: '本地快照', tone: 'blue' },
        ],
        items: sortedCerts.slice(0, 5).map((c) => ({
          name: c.name,
          meta: 'SSL 证书',
          status: `剩余 ${c.daysLeft ?? '?'} 天`,
          tone:
            typeof c.daysLeft === 'number' && c.daysLeft <= 15
              ? 'danger'
              : typeof c.daysLeft === 'number' && c.daysLeft <= 30
                ? 'warn'
                : 'ok',
        })),
        foot: '实时采集 · 点击右上角直达面板',
        actionLabel: '打开反代与证书 ↗',
        actionView: 'openlucky',
      };
      return { view, label, summaryText, panelCard };
    }

    if (view === 'vps-sub' && copilotCtx.db) {
      const { summaryText, panelCard } = buildVpsSubSnapshotData(copilotCtx.db);
      return { view, label, summaryText, panelCard };
    }

    if (view === 'mesh' && copilotCtx.headscale) {
      const ov = await copilotCtx.headscale.getOverview();
      const s = ov?.summary || {};
      const meshNodes = Array.isArray(ov?.nodes) ? ov.nodes : [];
      const nodeText = meshNodes
        .slice(0, 6)
        .map(
          (n) =>
            `${n.givenName || n.name}(${n.ipv4 || '-'}, ${n.online ? '在线' : '离线'}${n.pendingRoutes?.length ? `, 待批路由:${n.pendingRoutes.join(',')}` : ''})`
        )
        .join('、');
      const summaryText = `Headscale Mesh 节点在线 ${s.online ?? 0}/${s.total ?? 0} 台，已批路由 ${s.approvedRoutes ?? 0} 条，待审批路由 ${s.pendingRoutes ?? 0} 条；设备明细：${nodeText || '暂无设备'}`;
      const panelCard = {
        view: 'mesh',
        title: 'Headscale Mesh 组网',
        badge: `在线 ${s.online ?? 0}/${s.total ?? 0}`,
        tone: (s.pendingRoutes ?? 0) > 0 ? 'warn' : 'ok',
        kpis: [
          { label: '在线设备', value: `${s.online ?? 0}/${s.total ?? 0}`, sub: 'Mesh 节点', tone: 'ok' },
          { label: '已批路由', value: `${s.approvedRoutes ?? 0} 条`, sub: '子网路由', tone: 'blue' },
          {
            label: '待批路由',
            value: `${s.pendingRoutes ?? 0} 条`,
            sub: (s.pendingRoutes ?? 0) > 0 ? '待确认' : '已全部就绪',
            tone: (s.pendingRoutes ?? 0) > 0 ? 'warn' : 'ok',
          },
        ],
        items: meshNodes.slice(0, 5).map((n) => ({
          name: n.givenName || n.name,
          meta: n.ipv4 || '-',
          status: n.online ? '在线' : '离线',
          tone: n.online ? 'ok' : 'warn',
        })),
        foot: '实时采集 · 点击右上角直达面板',
        actionLabel: '打开组网 Mesh ↗',
        actionView: 'mesh',
      };
      return { view, label, summaryText, panelCard };
    }

    if (view === 'logs' && copilotCtx.db) {
      const sec = copilotCtx.db.getSecuritySummary24h();
      const recent = copilotCtx.db.listSecurityEvents({ hours: 24, limit: 5 });
      const recentItems = Array.isArray(recent?.items) ? recent.items : [];
      const recentTitles = recentItems
        .slice(0, 3)
        .map((i) => `${i.title}[${i.severity}]`)
        .join('；');
      const summaryText = `近 24h 安全与异常事件 ${sec.anomalyHits24h} 条（WAF/攻击拦截 ${sec.attackHits24h} 条，反代 502/504 异常 ${sec.proxyErrors24h} 条，认证与设施异常 ${sec.infraAuthErrors24h} 条），永久留存事件累计 ${sec.permanentTotal} 条${recentTitles ? `；近期事件：${recentTitles}` : ''}`;
      const panelCard = {
        view: 'logs',
        title: '近 24h 安全与异常日志',
        badge: sec.anomalyHits24h > 0 ? `异常 ${sec.anomalyHits24h} 条` : '无异常',
        tone: sec.attackHits24h > 0 ? 'danger' : sec.anomalyHits24h > 0 ? 'warn' : 'ok',
        kpis: [
          {
            label: '24h 异常',
            value: `${sec.anomalyHits24h}`,
            sub: '汇总事件',
            tone: sec.anomalyHits24h > 0 ? 'warn' : 'ok',
          },
          {
            label: 'WAF 拦截',
            value: `${sec.attackHits24h}`,
            sub: '攻击防护',
            tone: sec.attackHits24h > 0 ? 'danger' : 'ok',
          },
          {
            label: '反代 502/504',
            value: `${sec.proxyErrors24h}`,
            sub: '上游异常',
            tone: sec.proxyErrors24h > 0 ? 'warn' : 'ok',
          },
          { label: '永久留存', value: `${sec.permanentTotal}`, sub: '历史事件', tone: 'indigo' },
        ],
        items: recentItems.slice(0, 5).map((i) => ({
          name: i.title,
          meta: i.source || i.category || '安全事件',
          status: String(i.severity || 'info').toUpperCase(),
          tone: /crit|high|err/i.test(String(i.severity))
            ? 'danger'
            : /warn/i.test(String(i.severity))
              ? 'warn'
              : 'blue',
        })),
        foot: '实时采集 · 点击右上角直达面板',
        actionLabel: '打开异常与日志 ↗',
        actionView: 'logs',
      };
      return { view, label, summaryText, panelCard };
    }

    if ((view === 'homepage' || view === 'home' || view === 'overview') && copilotCtx.db) {
      let portalRevision = 0;
      let portalGroupsCount = 0;
      let portalServicesCount = 0;
      let serviceNames = [];
      const hasPortalTable = copilotCtx.db.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'portal_config'")
        .get();
      if (hasPortalTable) {
        const row = copilotCtx.db.db.prepare('SELECT revision, body FROM portal_config WHERE id = 1').get();
        if (row) {
          const parsed = parseJsonSafe(row.body, {});
          portalRevision = Number(row.revision || 0);
          portalGroupsCount = Array.isArray(parsed?.groups) ? parsed.groups.length : 0;
          const svcs = Array.isArray(parsed?.services) ? parsed.services : [];
          portalServicesCount = svcs.length;
          serviceNames = svcs
            .slice(0, 5)
            .map((s) => s.name)
            .filter(Boolean);
        }
      }
      const settings = copilotCtx.db.getSettings();
      const summaryText = `门户站点「${settings.siteName || 'Kuro Hub'}」（revision=${portalRevision}），导航分组 ${portalGroupsCount} 个，服务卡片 ${portalServicesCount} 个${serviceNames.length ? ` [${serviceNames.join('、')}]` : ''}；默认分流模板=${settings.defaultRuleTemplate || 'standard'}，证书自动续签=${settings.certAutoRenewEnabled ? '开启' : '关闭'}（提前 ${settings.certRenewBeforeDays ?? 15} 天），日志保留 ${settings.logRetentionDays ?? 7} 天`;
      const actionView = view === 'homepage' ? 'homepage' : 'home';
      const panelCard = {
        view,
        title: view === 'homepage' ? 'Homepage 门户管理' : '首页门户概览',
        badge: `${portalServicesCount} 项服务`,
        tone: 'indigo',
        kpis: [
          {
            label: '门户服务',
            value: `${portalServicesCount} 项`,
            sub: `${portalGroupsCount} 个分组`,
            tone: 'indigo',
          },
          {
            label: '站点配置',
            value: `rev.${portalRevision}`,
            sub: settings.siteName || 'Kuro Hub',
            tone: 'blue',
          },
          {
            label: '证书续签',
            value: settings.certAutoRenewEnabled ? '已开启' : '未开启',
            sub: `提前 ${settings.certRenewBeforeDays ?? 15} 天`,
            tone: settings.certAutoRenewEnabled ? 'ok' : 'warn',
          },
          {
            label: '日志保留',
            value: `${settings.logRetentionDays ?? 7} 天`,
            sub: `模板 ${settings.defaultRuleTemplate || 'standard'}`,
            tone: 'blue',
          },
        ],
        items: serviceNames.slice(0, 5).map((name) => ({
          name,
          meta: '门户卡片',
          status: '正常',
          tone: 'ok',
        })),
        foot: '实时采集 · 点击右上角直达面板',
        actionLabel: view === 'homepage' ? '打开 Homepage 管理 ↗' : '打开首页概览 ↗',
        actionView,
      };
      return { view, label, summaryText, panelCard };
    }

    if (view === 'notes' && copilotCtx.db) {
      if (isPersonalSpaceLocked(copilotCtx)) {
        return {
          view: 'notes',
          label,
          summaryText: '个人空间已锁定，随手记内容当前受隐私保护不可读取（请先在个人空间输入 PIN 解锁）。',
          panelCard: {
            view: 'notes',
            title: '个人随手记',
            badge: '已锁定',
            tone: 'warn',
            kpis: [{ label: '访问状态', value: '已锁定', sub: '需 PIN 解锁', tone: 'warn' }],
            items: [],
            foot: '个人空间隐私保护中 · 解锁后可查看',
            actionLabel: '打开随手记 ↗',
            actionView: 'notes',
          },
        };
      }
      const res = copilotCtx.db.listPersonalNotes({ limit: 20 });
      const rawNotes = Array.isArray(res.notes) ? res.notes : [];
      const safeNotes = rawNotes.filter((n) => !isNoteSensitive(n)).slice(0, 5);
      const hiddenSensitiveCount = rawNotes.length - rawNotes.filter((n) => !isNoteSensitive(n)).length;
      const visibleTotal = Math.max(0, Number(res.total ?? rawNotes.length) - hiddenSensitiveCount);
      const noteText = safeNotes
        .map((n) => `「${n.title || String(n.body || '').slice(0, 24)}」`)
        .join('、');
      const summaryText = `个人随手记活跃 ${visibleTotal} 条（已归档 ${res.archivedCount ?? 0} 条${hiddenSensitiveCount > 0 ? '，已自动过滤敏感/密钥笔记' : ''}）${noteText ? `；最近记录：${noteText}` : '；当前暂无可展示的公开随手记'}`;
      const panelCard = {
        view: 'notes',
        title: '个人随手记',
        badge: `活跃 ${visibleTotal} 条`,
        tone: 'indigo',
        kpis: [
          { label: '活跃记录', value: `${visibleTotal} 条`, sub: '当前有效', tone: 'indigo' },
          { label: '已归档', value: `${res.archivedCount ?? 0} 条`, sub: '历史存档', tone: 'blue' },
        ],
        items: safeNotes.map((n) => ({
          name: n.title || String(n.body || '').slice(0, 28),
          meta: n.location || '随手记',
          status: '活跃',
          tone: 'ok',
        })),
        foot: '实时采集 · 已自动隐藏敏感密钥记录',
        actionLabel: '打开随手记 ↗',
        actionView: 'notes',
      };
      return { view, label, summaryText, panelCard };
    }

    if (view === 'service-gateway' && copilotCtx.db?.listGatewayRoutes) {
      const routes = copilotCtx.db.listGatewayRoutes() || [];
      const enabledRoutes = routes.filter((r) => r.enabled !== false);
      const gwAuthRoutes = routes.filter((r) => r.authMode === 'gateway');
      const routeText = routes
        .slice(0, 5)
        .map((r) => `${r.name || r.slug || r.id}(${r.enabled === false ? '停用' : '启用'}, ${r.authMode || 'proxy'})`)
        .join('、');
      const summaryText = `Service Gateway 免密网关共 ${routes.length} 条路由（启用 ${enabledRoutes.length} 条，免密网关模式 ${gwAuthRoutes.length} 条）${routeText ? `；路由列表：${routeText}` : ''}`;
      const panelCard = {
        view: 'service-gateway',
        title: 'Service Gateway 免密网关',
        badge: `启用 ${enabledRoutes.length}/${routes.length}`,
        tone: 'indigo',
        kpis: [
          { label: '已启用路由', value: `${enabledRoutes.length}/${routes.length}`, sub: '网关路由', tone: 'indigo' },
          { label: '免密模式', value: `${gwAuthRoutes.length} 条`, sub: 'gateway auth', tone: 'blue' },
        ],
        items: routes.slice(0, 5).map((r) => ({
          name: r.name || r.slug || r.id,
          meta: r.authMode || 'proxy',
          status: r.enabled === false ? '已停用' : '运行中',
          tone: r.enabled === false ? 'warn' : 'ok',
        })),
        foot: '实时采集 · 点击右上角直达免密网关',
        actionLabel: '打开免密网关 ↗',
        actionView: 'service-gateway',
      };
      return { view, label, summaryText, panelCard };
    }

    if (view === 'agent-schedules' && copilotCtx.db?.db) {
      const hasSchedTable = copilotCtx.db.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_chat_schedules', 'agent_schedules') LIMIT 1")
        .get();
      let schedRows = [];
      if (hasSchedTable?.name === 'agent_chat_schedules') {
        schedRows = copilotCtx.db.db
          .prepare(
            'SELECT id, name, schedule_type, cron_expr, time_hm, enabled, last_status, role_id FROM agent_chat_schedules ORDER BY enabled DESC, updated_at DESC LIMIT 20'
          )
          .all();
      } else if (hasSchedTable?.name === 'agent_schedules') {
        schedRows = copilotCtx.db.db
          .prepare('SELECT id, name, enabled FROM agent_schedules ORDER BY rowid DESC LIMIT 20')
          .all();
      }
      const enabledCount = schedRows.filter((r) => Number(r.enabled) !== 0).length;
      const schedText = schedRows
        .slice(0, 5)
        .map((r) => `${r.name}(${Number(r.enabled) !== 0 ? '启用' : '暂停'}${r.cron_expr ? `, ${r.cron_expr}` : r.time_hm ? `, ${r.time_hm}` : ''})`)
        .join('、');
      const summaryText = `Agent 定时任务共 ${schedRows.length} 个（启用 ${enabledCount} 个）${schedText ? `；计划清单：${schedText}` : '；当前暂无定时任务'}`;
      const panelCard = {
        view: 'agent-schedules',
        title: 'Agent 定时任务',
        badge: `启用 ${enabledCount}/${schedRows.length}`,
        tone: 'indigo',
        kpis: [
          { label: '启用计划', value: `${enabledCount}/${schedRows.length}`, sub: '周期/定时任务', tone: 'indigo' },
        ],
        items: schedRows.slice(0, 5).map((r) => ({
          name: r.name || r.id,
          meta: r.cron_expr || r.time_hm || r.schedule_type || 'schedule',
          status: Number(r.enabled) !== 0 ? (r.last_status || '启用') : '已暂停',
          tone: Number(r.enabled) !== 0 ? 'ok' : 'warn',
        })),
        foot: '实时采集 · 点击右上角直达定时任务',
        actionLabel: '打开定时任务 ↗',
        actionView: 'agent-schedules',
      };
      return { view, label, summaryText, panelCard };
    }

    if (view === 'ledger' && copilotCtx.db) {
      if (isPersonalSpaceLocked(copilotCtx)) {
        return {
          view: 'ledger',
          label,
          summaryText: '个人空间已锁定，往来账内容当前受隐私保护不可读取（请先在个人空间输入 PIN 解锁）。',
          panelCard: {
            view: 'ledger',
            title: '个人往来账',
            badge: '已锁定',
            tone: 'warn',
            kpis: [{ label: '访问状态', value: '已锁定', sub: '需 PIN 解锁', tone: 'warn' }],
            items: [],
            foot: '个人空间隐私保护中 · 解锁后可查看',
            actionLabel: '打开往来账 ↗',
            actionView: 'ledger',
          },
        };
      }
      if (typeof copilotCtx.db.getPersonalLedgerOverview === 'function') {
        const ov = copilotCtx.db.getPersonalLedgerOverview();
        const s = ov?.summary || {};
        const fmtYuan = (cents) => `¥${(Number(cents || 0) / 100).toFixed(2)}`;
        const contacts = Array.isArray(ov?.contacts) ? ov.contacts : [];
        const contactText = contacts
          .slice(0, 4)
          .map((c) => `${c.person}(应收${fmtYuan(c.receivable)}/应付${fmtYuan(c.payable)})`)
          .join('、');
        const summaryText = `个人往来账共 ${s.entryCount ?? 0} 条记录、${s.contactCount ?? contacts.length} 位往来对象：净应收 ${fmtYuan(s.netReceivable)}（累计借出 ${fmtYuan(s.totalLent)}），净应付 ${fmtYuan(s.netPayable)}（累计借入 ${fmtYuan(s.totalBorrowed)}）${contactText ? `；主要往来：${contactText}` : ''}`;
        const panelCard = {
          view: 'ledger',
          title: '个人往来账',
          badge: `${s.entryCount ?? 0} 条记录`,
          tone: 'indigo',
          kpis: [
            { label: '净应收', value: fmtYuan(s.netReceivable), sub: `借出 ${fmtYuan(s.totalLent)}`, tone: 'ok' },
            { label: '净应付', value: fmtYuan(s.netPayable), sub: `借入 ${fmtYuan(s.totalBorrowed)}`, tone: 'warn' },
          ],
          items: contacts.slice(0, 5).map((c) => ({
            name: c.person,
            meta: `${c.entryCount || 0} 笔往来`,
            status: c.receivable > 0 ? `应收 ${fmtYuan(c.receivable)}` : c.payable > 0 ? `应付 ${fmtYuan(c.payable)}` : '已结清',
            tone: c.payable > 0 ? 'warn' : 'ok',
          })),
          foot: '实时采集 · 点击右上角直达往来账',
          actionLabel: '打开往来账 ↗',
          actionView: 'ledger',
        };
        return { view, label, summaryText, panelCard };
      }
    }

    if ((view === 'model-gateway' || view === 'agent-usage') && copilotCtx.db) {
      const [catalog, gwModels] = await Promise.all([
        copilotCtx.dsh ? copilotCtx.dsh.fetchModels().catch(() => []) : Promise.resolve([]),
        copilotCtx.dsh
          ? copilotCtx.dsh.listGatewayModels().catch(() => ({ synced: false, models: [] }))
          : Promise.resolve({ synced: false, models: [] }),
      ]);
      const safeCatalog = Array.isArray(catalog) ? catalog : [];
      const availCount = safeCatalog.filter((m) => m.available !== false).length;
      const { localUsage } = aggregateLocalUsage(copilotCtx.db, BUILTIN_DSH_ROLES, 7);
      const gwUsage = copilotCtx.dsh?.isLiveReady()
        ? await copilotCtx.dsh.fetchGatewayUsage(7).catch(() => buildDemoGatewayUsage(7))
        : buildDemoGatewayUsage(7);
      const summaryText = `模型网关目录可用 ${availCount}/${safeCatalog.length} 个模型，LiteLLM 双向同步=${gwModels?.synced ? `已同步(${(gwModels.models || []).length}个)` : gwModels?.configured ? '同步异常' : '未配置管理密钥'}；近 7 天网关请求 ${gwUsage?.totals?.requests ?? 0} 次、总消耗 ${gwUsage?.totals?.totalTokens ?? 0} Tokens，本室调用 ${localUsage?.totals?.messages ?? 0} 次`;
      const panelCard = {
        view: 'model-gateway',
        title: '模型网关与用量配额',
        badge: `可用 ${availCount}/${safeCatalog.length}`,
        tone: gwModels?.synced ? 'ok' : gwModels?.configured ? 'warn' : 'indigo',
        kpis: [
          {
            label: '目录模型',
            value: `${availCount}/${safeCatalog.length}`,
            sub: gwModels?.synced ? `网关同步 ${(gwModels.models || []).length} 个` : '可用模型',
            tone: 'indigo',
          },
          {
            label: '7日请求',
            value: `${gwUsage?.totals?.requests ?? 0} 次`,
            sub: `${gwUsage?.totals?.totalTokens ?? 0} Tokens`,
            tone: 'blue',
          },
          {
            label: '本室调用',
            value: `${localUsage?.totals?.messages ?? 0} 次`,
            sub: '近 7 天',
            tone: 'ok',
          },
        ],
        items: safeCatalog.slice(0, 5).map((m) => ({
          name: m.id,
          meta: m.provider || m.executor || 'model',
          status: m.available !== false ? '可用' : '不可用',
          tone: m.available !== false ? 'ok' : 'warn',
        })),
        foot: '实时采集 · 点击右上角直达面板',
        actionLabel: '打开模型网关 ↗',
        actionView: 'model-gateway',
      };
      return { view, label, summaryText, panelCard };
    }
  } catch (err) {
    return {
      view,
      label,
      summaryText: `读取「${label}」实时快照时出现异常：${err?.message || 'unavailable'}`,
      panelCard: null,
    };
  }

  return {
    view,
    label,
    summaryText: `用户当前正在查看「${label}」(${view}) 页面`,
    panelCard: null,
  };
}

const HOMELAB_HOLISTIC_RE =
  /家庭网络|网络枢纽|网络中枢|中枢|homelab|kuro\s*hub|整体(?:架构|网络|状态|情况|设计|拓扑)|现网|拓扑|目前.*(?:服务|设备|部署|主机)|哪里不稳定|有什么.*(?:问题|隐患|瓶颈)|重新设计|全面巡检|系统体检/i;

export function inferQueriedPanelViews(userContent, pageContext = null) {
  const str = String(userContent || '').trim();
  if (!str || isCasualGreetingOrChitchat(str)) return [];

  const views = [];
  const addView = (v) => {
    if (v && !views.includes(v)) views.push(v);
  };

  const hasActivePage =
    Boolean(pageContext) && pageContext.enabled !== false && Boolean(pageContext.view);
  if (hasActivePage) {
    addView(String(pageContext.view).trim().toLowerCase());
  }

  const hitsHolistic = HOMELAB_HOLISTIC_RE.test(str);

  if (isCodeAuthoringPrompt(str) && !hitsHolistic) return views;

  // When no pageContext is attached, avoid polluting explicit @developer/@researcher/@creator discussions
  // unless homelab / holistic architecture keywords are explicitly present
  if (!hasActivePage && !hitsHolistic && /^\s*@(?:developer|开发员|researcher|调研员|creator|创作者)\b/i.test(str)) {
    return views;
  }

  if (hitsHolistic) addView('homelab-overview');
  if (/pve|proxmox|虚拟机|容器运行|宿主机|集群.*状态|vmid|cpu|内存|磁盘|负载|服务器资源/i.test(str)) addView('pve');
  if (/openlucky|反代|反向代理|ssl\s*证书|证书到期|证书剩余|waf\s*保护/i.test(str)) addView('openlucky');
  const isNonProxySubscriptionPhrase =
    /(?:邮件|邮箱|rss|公众号|微信|新闻|杂志|期刊|播客|视频|专栏|消息|推送)\s*订阅|订阅号/i.test(str);
  if (
    /vps\s*节点|clash\s*订阅|mihomo|订阅配额|节点连通|代理订阅|代理节点|节点情况/i.test(str) ||
    (!isNonProxySubscriptionPhrase &&
      /我的订阅|订阅情况|订阅状态|订阅流量|订阅详情|订阅信息/i.test(str))
  ) {
    addView('vps-sub');
  }
  if (/headscale|tailscale|mesh\s*组网|组网节点|子网路由/i.test(str)) addView('mesh');
  if (/安全日志|异常日志|异常事件|攻击拦截|24\s*小时.*(?:异常|攻击)/i.test(str)) addView('logs');
  if (/门户卡片|导航门户|homepage|首页服务/i.test(str)) addView('homepage');
  if (/随手记|个人笔记|备忘录/i.test(str)) addView('notes');
  if (/账本|往来|记账|欠款|收支/i.test(str)) addView('ledger');
  if (/免密|服务网关|网关路由|autologin/i.test(str)) addView('service-gateway');
  if (/定时任务|周期任务|cron|计划任务/i.test(str)) addView('agent-schedules');
  if (/模型网关|litellm|模型额度/i.test(str)) addView('model-gateway');

  return views.slice(0, 4);
}

async function executeSafeWriteAction(copilotCtx, spec) {
  if (!copilotCtx || !spec) return null;
  const ts = nowIso();

  if (spec.kind === 'note_create' && copilotCtx.db) {
    const note = copilotCtx.db.createPersonalNote({
      title: spec.title,
      body: spec.body,
      location: spec.location,
    });
    return {
      mutatedViews: ['notes'],
      targetView: 'notes',
      actionSummary: `已为你写入个人随手记：「${note.title || note.body.slice(0, 32)}」（ID: \`${note.id}\`）。`,
      trace: {
        id: generateId('tr'),
        tool: 'personal_notes_manage',
        name: 'personal_notes_manage',
        status: 'ok',
        output: `已创建随手记 id=${note.id} title="${note.title}"`,
        at: ts,
      },
    };
  }

  if (spec.kind === 'vps_probe_all' && copilotCtx.db) {
    const enabledNodes = copilotCtx.db.listNodes().filter((n) => n.enabled);
    const results = await Promise.all(
      enabledNodes.map(async (n, idx) => {
        const host = String(n.domain || n.publicIp || '').trim();
        const isSyntheticDemoHost =
          Boolean(copilotCtx.config?.demoMode) ||
          /\.example\.(?:com|net|org)$/i.test(host) ||
          /^(?:192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/.test(host);
        const probe = isSyntheticDemoHost
          ? { reachable: true, latencyMs: n.latencyMs > 0 ? n.latencyMs : 36 + idx * 14, error: '' }
          : await probeNodeTcp(host, n.port, 1200);
        copilotCtx.db.updateNode(n.id, {
          status: probe.reachable ? 'online' : 'offline',
          latencyMs: probe.reachable ? probe.latencyMs : 0,
          lastProbedAt: nowIso(),
        });
        return { id: n.id, name: n.name, reachable: probe.reachable, latencyMs: probe.latencyMs };
      })
    );
    const okCnt = results.filter((r) => r.reachable).length;
    return {
      mutatedViews: ['vps-sub', 'home'],
      targetView: 'vps-sub',
      actionSummary: `已完成全量 VPS 节点连通性探测：在线 ${okCnt}/${results.length} 台${results.length ? `（${results.map((r) => `${r.name}: ${r.reachable ? `${r.latencyMs}ms` : 'offline'}`).join('、')}）` : ''}。`,
      trace: {
        id: generateId('tr'),
        tool: 'vps_node_manage',
        name: 'vps_node_manage',
        status: 'ok',
        output: `probe_all 完成：${okCnt}/${results.length} 在线`,
        at: ts,
      },
    };
  }

  if (spec.kind === 'openlucky_backup' && copilotCtx.openlucky) {
    const backup = await copilotCtx.openlucky.exportBackup('copilot');
    return {
      mutatedViews: ['openlucky'],
      targetView: 'openlucky',
      actionSummary: `已导出 OpenLucky 反代与证书配置备份快照：\`${backup.filename}\`（${backup.sizeBytes} bytes）。`,
      trace: {
        id: generateId('tr'),
        tool: 'openlucky_backup',
        name: 'openlucky_backup',
        status: 'ok',
        output: `已生成备份文件 ${backup.filename} (${backup.sizeBytes} bytes)`,
        at: ts,
      },
    };
  }

  return null;
}

function parsePvePowerVerb(str) {
  if (/(?:强制停止|强制关机|\bstop\b|停止|停机)/i.test(str)) return 'stop';
  if (/(?:关机|\bshutdown\b|\bpoweroff\b|下线)/i.test(str)) return 'shutdown';
  if (/(?:开机|启动|\bstart\b)/i.test(str)) return 'start';
  if (/(?:挂起|暂停|\bsuspend\b)/i.test(str)) return 'suspend';
  if (/(?:恢复运行|\bresume\b)/i.test(str)) return 'resume';
  if (/(?:硬重置|\breset\b)/i.test(str)) return 'reset';
  if (/(?:重启|\breboot\b|\brestart\b)/i.test(str)) return 'reboot';
  return '';
}

async function detectHighRiskAction(copilotCtx, userContent, pageContext = null) {
  const str = String(userContent || '').trim();
  if (!isDemoHighRiskPrompt(str, pageContext)) return null;

  const activeView =
    pageContext && pageContext.enabled !== false && pageContext.view
      ? String(pageContext.view).trim().toLowerCase()
      : '';

  // 1. PVE VM/LXC power control (with strict protectedVmids awareness)
  if (
    copilotCtx?.pve &&
    !/nginx|docker|caddy|mysql|redis|防火墙|日志|waf|openlucky|随手记/i.test(str) &&
    (activeView === 'pve' || /pve|proxmox|虚拟机|容器|\bvm\b|\blxc\b|\bqemu\b|vmid|\b(?:10\d|20\d)\b/i.test(str))
  ) {
    const powerAction = parsePvePowerVerb(str);
    if (powerAction) {
      try {
        const ov = await copilotCtx.pve.getOverview();
        const vms = Array.isArray(ov?.vms) ? ov.vms : [];
        const vmidMatches = str.match(/\b(\d{3,9})\b/g) || [];
        let matchedGuest = null;
        for (const rawNum of vmidMatches) {
          const num = Number.parseInt(rawNum, 10);
          matchedGuest = vms.find((g) => g.vmid === num) || null;
          if (matchedGuest) break;
        }
        if (!matchedGuest) {
          const lower = str.toLowerCase();
          matchedGuest =
            vms.find((g) => g.name && lower.includes(String(g.name).toLowerCase())) || null;
        }
        if (!matchedGuest && activeView === 'pve' && vms.length > 0) {
          // Prefer a non-protected guest when user didn't specify a locked one
          matchedGuest = vms.find((g) => !g.protected) || vms[0];
        }
        if (matchedGuest) {
          const isProtected = Boolean(matchedGuest.protected);
          const isDestructive = ['shutdown', 'stop', 'reboot', 'reset', 'suspend'].includes(powerAction);
          const lockNotice =
            isProtected && isDestructive
              ? `（⚠️ 注意：VMID ${matchedGuest.vmid} "${matchedGuest.name}" 受 protectedVmids 安全锁保护，未显式提供双重解锁确认时将被护栏拦截）`
              : '';
          return {
            snapshotView: 'pve',
            pendingAction: {
              kind: 'pve_power',
              tool: 'pve_power_admin',
              node: matchedGuest.node,
              type: matchedGuest.type,
              vmid: matchedGuest.vmid,
              vmName: matchedGuest.name,
              powerAction,
              protected: isProtected,
              forceProtected: false,
              confirmVmName: '',
              mutatedViews: ['pve', 'home'],
              description: `对 PVE 节点 ${matchedGuest.node} 的实例 ${matchedGuest.name} (VMID ${matchedGuest.vmid}, ${matchedGuest.type}) 执行电源操作：${powerAction}${lockNotice}`,
            },
          };
        }
      } catch {
        // Fallback to generic high-risk gate below
      }
    }
  }

  // 2. Cleanup ordinary security logs (retaining permanent WAF/attack & pinned events)
  if (
    copilotCtx?.db &&
    /(?:清理|清空|裁剪|删除).*(?:日志|异常事件|安全事件|普通异常)/i.test(str)
  ) {
    const preview = copilotCtx.db.previewSecurityEventClear({});
    return {
      snapshotView: 'logs',
      pendingAction: {
        kind: 'logs_cleanup',
        tool: 'logs_cleanup',
        previewCount: preview.count,
        skippedPermanentCount: preview.skipped,
        mutatedViews: ['logs', 'home'],
        description: `清理普通安全异常日志（预计清理 ${preview.count} 条标准事件，自动永久保留 ${preview.skipped} 条 WAF/攻击与置顶事件）`,
      },
    };
  }

  // 3. OpenLucky WAF toggle or Web rule deletion
  if (
    copilotCtx?.openlucky &&
    (/(?:切换|开启|启用|关闭|停用).*waf|waf.*(?:切换|开启|启用|关闭|停用)/i.test(str) ||
      /(?:删除|移除).*(?:反代|openlucky).*规则/i.test(str))
  ) {
    try {
      const ov = await copilotCtx.openlucky.getOverview();
      const rules = Array.isArray(ov?.webRules) ? ov.webRules : [];
      const lower = str.toLowerCase();
      const targetRule =
        rules.find((r) => r.id && lower.includes(r.id.toLowerCase())) ||
        rules.find((r) => r.domain && lower.includes(r.domain.toLowerCase()) && r.listener === 'default') ||
        rules.find((r) => r.listener === 'default') ||
        rules[0] ||
        null;

      if (/(?:删除|移除).*(?:反代|openlucky).*规则/i.test(str) && targetRule) {
        return {
          snapshotView: 'openlucky',
          pendingAction: {
            kind: 'openlucky_rule_delete',
            tool: 'openlucky_waf_delete',
            ruleId: targetRule.id,
            domain: targetRule.domain,
            mutatedViews: ['openlucky'],
            description: `删除 OpenLucky 反代规则 ${targetRule.domain} (${targetRule.id})（执行前自动导出备份快照）`,
          },
        };
      }

      const wantsDisable = /(?:关闭|停用)/i.test(str);
      const enableWaf = wantsDisable ? false : true;
      return {
        snapshotView: 'openlucky',
        pendingAction: {
          kind: 'openlucky_waf_toggle',
          tool: 'openlucky_waf_delete',
          ruleId: targetRule?.id || '',
          domain: targetRule?.domain || '',
          enableWaf,
          mutatedViews: ['openlucky'],
          description: `${enableWaf ? '启用' : '停用'} OpenLucky 站点 ${targetRule?.domain || '默认站点'} 的 ModSecurity WAF 防护并自动导出写前备份`,
        },
      };
    } catch {
      // Fallback below
    }
  }

  // 4. Delete personal note
  if (copilotCtx?.db && /(?:删除|移除).*(?:随手记|个人笔记)/i.test(str)) {
    const list = copilotCtx.db.listPersonalNotes({ status: 'all', limit: 20 });
    const targetNote =
      (list.notes || []).find((n) => n.id && str.includes(n.id)) ||
      (list.notes || []).find((n) => n.title && str.includes(n.title)) ||
      (list.notes || [])[0] ||
      null;
    if (targetNote) {
      return {
        snapshotView: 'notes',
        pendingAction: {
          kind: 'note_delete',
          tool: 'personal_notes_manage',
          noteId: targetNote.id,
          noteTitle: targetNote.title || targetNote.body.slice(0, 24),
          mutatedViews: ['notes'],
          description: `永久删除随手记「${targetNote.title || targetNote.body.slice(0, 24)}」(${targetNote.id})`,
        },
      };
    }
  }

  // 5. Generic controlled high-risk action fallback
  let fallbackMutated = ['home'];
  if (/openlucky|反代|证书|waf/i.test(str) || activeView === 'openlucky') {
    fallbackMutated = ['openlucky'];
  } else if (/pve|虚拟机|容器/i.test(str) || activeView === 'pve') {
    fallbackMutated = ['pve'];
  } else if (/vps|订阅/i.test(str) || activeView === 'vps-sub') {
    fallbackMutated = ['vps-sub'];
  } else if (/mesh|headscale|tailscale|组网/i.test(str) || activeView === 'mesh') {
    fallbackMutated = ['mesh'];
  } else if (/日志|异常/i.test(str) || activeView === 'logs') {
    fallbackMutated = ['logs'];
  } else if (activeView) {
    fallbackMutated = [activeView];
  }

  return {
    snapshotView: activeView || '',
    pendingAction: {
      kind: 'generic_controlled_op',
      tool: 'controlled_ops_gate',
      commandSummary: str.slice(0, 120),
      mutatedViews: fallbackMutated,
      description: `执行受控敏感变更：「${str.slice(0, 80)}」`,
    },
  };
}

async function executePendingLocalAction(copilotCtx, pendingAction, { actor = 'admin', note = '' } = {}) {
  if (!pendingAction || typeof pendingAction !== 'object') {
    return {
      summary: '受控操作已完成审批放行与审计记录。',
      traceOutput: '已执行默认审批放行回执',
      mutatedViews: [],
    };
  }

  const kind = String(pendingAction.kind || '').trim();
  const defaultMutated = Array.isArray(pendingAction.mutatedViews)
    ? [...pendingAction.mutatedViews]
    : [];

  if (kind === 'pve_power' && copilotCtx?.pve) {
    const res = await copilotCtx.pve.powerAction(
      pendingAction.node,
      pendingAction.type,
      pendingAction.vmid,
      pendingAction.powerAction,
      {
        forceProtected: Boolean(pendingAction.forceProtected),
        confirmVmName: String(pendingAction.confirmVmName || ''),
      }
    );
    const summary = `已对 PVE 实例 ${res.vmName || pendingAction.vmName} (VMID ${res.vmid}) 执行 ${pendingAction.powerAction}，当前状态=${res.status || 'submitted'}（UPID: ${res.upid || 'ok'}）。`;
    return {
      summary,
      traceOutput: summary,
      mutatedViews: defaultMutated.length ? defaultMutated : ['pve', 'home'],
    };
  }

  if (kind === 'logs_cleanup' && copilotCtx?.db) {
    const preview = copilotCtx.db.previewSecurityEventClear({});
    const res = copilotCtx.db.clearSecurityEvents(preview.ids, {
      actor,
      reason: note || 'AI副驾审批清理普通异常',
    });
    const summary = `已清理 ${res.cleared ?? preview.ids.length} 条普通安全异常日志，${preview.skipped} 条 WAF/攻击与置顶记录已按铁律永久保留。`;
    return {
      summary,
      traceOutput: summary,
      mutatedViews: defaultMutated.length ? defaultMutated : ['logs', 'home'],
    };
  }

  if (kind === 'openlucky_rule_delete' && copilotCtx?.openlucky) {
    const res = await copilotCtx.openlucky.deleteWebRule(pendingAction.ruleId);
    const summary = `已删除 OpenLucky 反代规则 ${pendingAction.domain || pendingAction.ruleId}（写前备份：${res?.backupFile || 'ok'}）。`;
    return {
      summary,
      traceOutput: summary,
      mutatedViews: defaultMutated.length ? defaultMutated : ['openlucky'],
    };
  }

  if (kind === 'openlucky_waf_toggle' && copilotCtx?.openlucky) {
    const backup = await copilotCtx.openlucky.exportBackup('copilot-waf-approve');
    if (pendingAction.ruleId && copilotCtx.waf && (copilotCtx.waf.isDemo || copilotCtx.waf.isLiveConfigured)) {
      const [ov, wafSt] = await Promise.all([
        copilotCtx.openlucky.getOverview(),
        copilotCtx.waf.getStatus(),
      ]);
      const rule = (ov.webRules || []).find((r) => r.id === pendingAction.ruleId);
      if (rule && copilotCtx.waf.isValidWafDomain(rule.domain)) {
        const resolved = copilotCtx.waf.resolveRealUpstream(
          rule.listener,
          rule.domain,
          rule.target,
          wafSt?.routes || []
        );
        const realUpstream = resolved.realUpstream || rule.target;
        if (copilotCtx.waf.isValidUpstreamUrl(realUpstream)) {
          if (pendingAction.enableWaf) {
            await copilotCtx.waf.syncRoute({
              listener: rule.listener,
              domain: rule.domain,
              upstream: realUpstream,
              enabled: true,
            });
            await copilotCtx.openlucky.updateWebRule(rule.id, { target: resolved.wafUpstream });
          } else {
            await copilotCtx.openlucky.updateWebRule(rule.id, { target: realUpstream });
            await copilotCtx.waf.syncRoute({
              listener: rule.listener,
              domain: rule.domain,
              upstream: realUpstream,
              enabled: false,
            });
          }
          const summary = `已完成 ${rule.domain} 的 WAF 零停机切换（viaWaf=${Boolean(pendingAction.enableWaf)}，备份=${backup.filename}）。`;
          return {
            summary,
            traceOutput: summary,
            mutatedViews: ['openlucky'],
          };
        }
      }
    }
    const summary = `已完成 OpenLucky 审批备份保护（${backup.filename}）并应用安全策略确认。`;
    return {
      summary,
      traceOutput: summary,
      mutatedViews: ['openlucky'],
    };
  }

  if (kind === 'note_delete' && copilotCtx?.db && pendingAction.noteId) {
    copilotCtx.db.deletePersonalNote(pendingAction.noteId, { force: true });
    const summary = `已删除随手记「${pendingAction.noteTitle || pendingAction.noteId}」。`;
    return {
      summary,
      traceOutput: summary,
      mutatedViews: ['notes'],
    };
  }

  if (defaultMutated.includes('openlucky') && copilotCtx?.openlucky) {
    const backup = await copilotCtx.openlucky.exportBackup('copilot-approved');
    const summary = `已执行受控变更并生成 OpenLucky 快照备份 ${backup.filename}。`;
    return {
      summary,
      traceOutput: summary,
      mutatedViews: defaultMutated,
    };
  }

  const summary = `受控操作「${pendingAction.description || pendingAction.commandSummary || '高危指令'}」已审批放行并执行完毕。`;
  return {
    summary,
    traceOutput: summary,
    mutatedViews: defaultMutated,
  };
}

export function extractDshAnswerText(taskObj) {
  if (!taskObj || typeof taskObj !== 'object') return '';
  const res = taskObj.result;
  if (typeof res === 'string') return res;
  if (res && typeof res === 'object') {
    if (typeof res.answer === 'string' && res.answer.trim()) return res.answer;
    if (typeof res.summary === 'string' && res.summary.trim()) return res.summary;
    if (typeof res.final_report === 'string' && res.final_report.trim()) return res.final_report;
    if (typeof res.content === 'string' && res.content.trim()) return res.content;
    if (typeof res.text === 'string' && res.text.trim()) return res.text;
    if (typeof res.output === 'string' && res.output.trim()) return res.output;
    if (typeof res.message === 'string' && res.message.trim()) return res.message;
    if (typeof res.result === 'string' && res.result.trim()) return res.result;
    if (res.result && typeof res.result === 'object') {
      if (typeof res.result.answer === 'string' && res.result.answer.trim()) return res.result.answer;
      if (typeof res.result.summary === 'string' && res.result.summary.trim()) return res.result.summary;
      if (typeof res.result.final_report === 'string' && res.result.final_report.trim()) return res.result.final_report;
      if (typeof res.result.content === 'string' && res.result.content.trim()) return res.result.content;
      if (typeof res.result.text === 'string' && res.result.text.trim()) return res.result.text;
      if (typeof res.result.output === 'string' && res.result.output.trim()) return res.result.output;
      if (typeof res.result.result === 'string' && res.result.result.trim()) return res.result.result;
    }
    if (typeof res.error === 'string' && res.error.trim()) return `执行失败：${res.error.trim()}`;
  }
  if (typeof taskObj.output === 'string' && taskObj.output.trim()) return taskObj.output;
  return '';
}

function parseDshProgressEventToTrace(ev, tid, idx) {
  const evStatus = String(ev?.status || 'event').trim() || 'event';
  const rawDetail =
    ev?.detail !== undefined && ev?.detail !== null ? String(ev.detail) : '';
  const trimmedDetail = rawDetail.trim();
  let parsed = null;
  if (trimmedDetail.startsWith('{') && trimmedDetail.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmedDetail);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = obj;
      }
    } catch {
      parsed = null;
    }
  }
  const at =
    ev?.at !== undefined && ev?.at !== null && ev?.at !== ''
      ? Number.isFinite(Number(ev.at))
        ? new Date(Number(ev.at) * 1000).toISOString()
        : String(ev.at)
      : nowIso();
  const id = `${tid}-ev-${ev?.seq ?? idx}`;
  const parsedDetail =
    parsed && parsed.detail !== undefined && parsed.detail !== null
      ? String(parsed.detail)
      : '';
  const parsedTitle =
    parsed && parsed.title !== undefined && parsed.title !== null
      ? String(parsed.title).trim()
      : '';
  const parsedTool =
    parsed && parsed.tool !== undefined && parsed.tool !== null
      ? String(parsed.tool).trim()
      : '';
  const parsedStatus =
    parsed && parsed.status !== undefined && parsed.status !== null
      ? String(parsed.status).trim()
      : '';

  if (evStatus === 'thought') {
    return {
      id,
      tool: 'thought',
      kind: 'thought',
      title: parsedTitle || '思考过程',
      status: parsedStatus || 'thought',
      output: parsed ? parsedDetail : rawDetail,
      at,
    };
  }
  if (evStatus === 'tool_call' || evStatus === 'tool_result') {
    return {
      id,
      tool: parsedTool || evStatus,
      kind: evStatus,
      title: parsedTitle || parsedTool || '工具调用',
      status: parsedStatus || (evStatus === 'tool_call' ? 'running' : 'completed'),
      output: parsed ? parsedDetail : rawDetail,
      at,
    };
  }
  if (evStatus === 'progress') {
    return {
      id,
      tool: 'progress',
      kind: 'progress',
      title: parsedTitle || '执行进展',
      status: parsedStatus || 'progress',
      output: parsed ? parsedDetail || parsedTitle : rawDetail,
      at,
    };
  }
  return {
    id,
    tool: evStatus,
    kind: evStatus,
    title: parsedTitle || evStatus,
    status: parsedStatus || evStatus,
    output: parsed ? parsedDetail || String(rawDetail || evStatus) : String(rawDetail || evStatus),
    at,
  };
}

function computeLiveProgressSummary(traces, { isTerminal = false } = {}) {
  const list = Array.isArray(traces) ? traces : [];
  const activeTools = [];
  let latestProgressTitle = '';
  let latestThought = '';

  for (const tr of list) {
    if (!tr || typeof tr !== 'object') continue;
    const kind = String(tr.kind || tr.tool || '').trim().toLowerCase();
    const trStatus = String(tr.status || '').trim().toLowerCase();
    if (kind === 'thought') {
      const thoughtOut = String(tr.output || '').trim();
      if (thoughtOut) {
        latestThought = thoughtOut.slice(0, 400);
      }
    } else if (kind === 'tool_call') {
      const title = String(tr.title || tr.tool || '').trim();
      if (
        title &&
        trStatus !== 'completed' &&
        trStatus !== 'failed' &&
        trStatus !== 'error' &&
        trStatus !== 'cancelled'
      ) {
        activeTools.push({ tool: String(tr.tool || '').trim(), title });
      }
    } else if (kind === 'tool_result') {
      const toolKey = String(tr.tool || '').trim();
      let matchIdx = -1;
      for (let i = activeTools.length - 1; i >= 0; i--) {
        if (toolKey && activeTools[i].tool === toolKey) {
          matchIdx = i;
          break;
        }
      }
      if (matchIdx >= 0) {
        activeTools.splice(matchIdx, 1);
      } else if (activeTools.length > 0) {
        activeTools.pop();
      }
    } else if (kind === 'progress') {
      const title = String(tr.title || '').trim();
      if (title) {
        latestProgressTitle = title;
      }
    }
  }

  const runningToolTitle =
    activeTools.length > 0 ? activeTools[activeTools.length - 1].title : '';
  const liveStage = isTerminal ? '' : runningToolTitle || latestProgressTitle || '';
  return {
    liveStage,
    liveThought: latestThought,
  };
}

async function syncLiveRoomTasks(
  db,
  dsh,
  roomId,
  messages,
  { force = false, awaitPostHooks = false } = {}
) {
  if (!dsh?.isLiveReady()) return;
  const livePending = (Array.isArray(messages) ? messages : []).filter(
    (m) =>
      m.senderType === 'agent' &&
      m.dshTaskId &&
      m.meta?.executionMode !== 'model_gateway' &&
      (!TERMINAL_STATUSES.has(m.status) ||
        (m.status === 'completed' && isPlaceholderAgentContent(m.content)))
  );
  if (livePending.length === 0) return;

  const pendingKey = livePending
    .map((m) => `${m.dshTaskId}:${m.status}:${isPlaceholderAgentContent(m.content) ? 'p' : 'c'}`)
    .sort()
    .join(',');

  if (!force) {
    const inFlight = inFlightRoomLiveSync.get(roomId);
    if (inFlight && inFlight.pendingKey === pendingKey) {
      return inFlight.promise;
    }
    const lastSync = lastRoomLiveSyncAt.get(roomId);
    if (
      lastSync &&
      lastSync.pendingKey === pendingKey &&
      Date.now() - lastSync.at < ROOM_LIVE_SYNC_COALESCE_MS
    ) {
      return;
    }
  }

  const runSync = async () => {
    const postPendingKeys = [];
    await Promise.all(
      livePending.map(async (msg) => {
        const tid = msg.dshTaskId;
        const cachedEvState = liveTaskEventCache.get(tid) || null;
        const eventAfter = cachedEvState ? cachedEvState.lastSeq : 0;
        try {
          const [taskRes, eventsRes, dashboardRes] = await Promise.allSettled([
            dsh.getTask(tid),
            typeof dsh.getTaskEvents === 'function' ? dsh.getTaskEvents(tid, eventAfter) : Promise.resolve([]),
            msg.dshTeam && typeof dsh.getTaskDashboard === 'function'
              ? dsh.getTaskDashboard(tid)
              : Promise.resolve(null),
          ]);
          if (taskRes.status === 'rejected') {
            throw taskRes.reason;
          }
          const taskData = taskRes.value;
          if (!taskData || typeof taskData !== 'object') {
            postPendingKeys.push(`${tid}:${msg.status}:${isPlaceholderAgentContent(msg.content) ? 'p' : 'c'}`);
            return;
          }
          const nextStatus = String(taskData.status || msg.status || 'running');
          const extractedAnswer = extractDshAnswerText(taskData);
          let nextContent = extractedAnswer || msg.content;
          let nextTraces = Array.isArray(msg.traces) ? msg.traces : [];
          let nextApproval = msg.approval;
          let nextReviewCard = msg.reviewCard;
          let nextUsage = msg.usage;

          let fetchedEvents = [];
          let eventsHasDelta = false;
          if (eventsRes.status === 'fulfilled') {
            const rawDelta = Array.isArray(eventsRes.value) ? eventsRes.value : [];
            const mergedState = mergeDshTaskEvents(cachedEvState, rawDelta, eventAfter);
            fetchedEvents = mergedState.rawEvents;
            eventsHasDelta = Boolean(mergedState.hasDelta);
            if (TERMINAL_STATUSES.has(nextStatus)) {
              liveTaskEventCache.delete(tid);
            } else if (mergedState.rawEvents.length > 0 || mergedState.lastSeq > 0) {
              setLiveTaskEventCache(tid, {
                lastSeq: mergedState.lastSeq,
                rawEvents: mergedState.rawEvents,
              });
            }
            if (
              mergedState.rawEvents.length > 0 &&
              (mergedState.hasDelta || !Array.isArray(msg.traces) || msg.traces.length === 0)
            ) {
              const preservedHandoffTraces = (Array.isArray(msg.traces) ? msg.traces : []).filter(
                (tr) => tr && tr.tool === 'dsh_handoff'
              );
              const syncedEventTraces = mergedState.rawEvents.map((ev, idx) =>
                parseDshProgressEventToTrace(ev, tid, idx)
              );
              nextTraces = [...preservedHandoffTraces, ...syncedEventTraces];
            }
          } else {
            if (TERMINAL_STATUSES.has(nextStatus)) {
              liveTaskEventCache.delete(tid);
            }
            if (Array.isArray(cachedEvState?.rawEvents) && cachedEvState.rawEvents.length > 0) {
              fetchedEvents = cachedEvState.rawEvents;
            }
          }

          if (nextStatus === 'approval_required') {
            const summary = `DSH 任务 ${tid.slice(0, 8)} 等待人工审批`;
            nextApproval = {
              state: 'pending',
              digest: String(taskData.digest || ''),
              scope: 'once',
              scopes: ['once', 'session', 'all'],
              roleId: msg.roleId,
              summary,
              desc: summary,
              risk: 'high',
            };
            if (!nextContent) {
              nextContent = '任务触发受控操作，等待审批放行。';
            }
          } else if (nextApproval && nextApproval.state === 'pending' && nextStatus !== 'approval_required') {
            nextApproval = {
              ...nextApproval,
              state: nextStatus === 'denied' ? 'denied' : 'approved',
            };
          }

          if (msg.dshTeam && dashboardRes.status === 'fulfilled') {
            const dashboard = dashboardRes.value;
            if (dashboard && typeof dashboard === 'object') {
              if (dashboard.review || msg.reviewMode === 'egm') {
                nextReviewCard = {
                  mode: msg.reviewMode || 'egm',
                  status: nextStatus === 'completed' ? 'approved' : nextStatus,
                  summary: dashboard.review?.summary || dashboard.summary || 'EGM 双路复核同步中',
                  checks: dashboard.review?.checks || dashboard.steps || [],
                };
              }
            }
          }

          const isTerminalStatus = TERMINAL_STATUSES.has(nextStatus);
          if (isTerminalStatus) {
            liveTaskEventCache.delete(tid);
          }

          const isFailureStatus =
            nextStatus === 'failed' || nextStatus === 'error' || nextStatus === 'expired';
          let failureErrDetail = '';
          if (isFailureStatus) {
            failureErrDetail = extractDshErrorText(taskData, nextTraces);
            if (!extractedAnswer || isPlaceholderAgentContent(nextContent)) {
              nextContent = failureErrDetail
                ? `执行失败：${failureErrDetail}`
                : nextStatus === 'expired'
                  ? '执行超时：任务已过期，请切换模型或稍后重试。'
                  : '执行失败：上游模型或执行器返回异常，请检查模型可用性或切换模型后重试。';
            }
          }

          const extractedLiveUi = extractGenUiFromText(nextContent);
          let liveContent = extractedLiveUi.cleanedContent || nextContent;
          const liveUiBlocks = extractedLiveUi.uiBlocks;
          const curLiveMeta = msg.meta && typeof msg.meta === 'object' ? { ...msg.meta } : {};
          const prevLiveStage = String(msg.meta?.liveStage || '');
          const prevLiveThought = String(msg.meta?.liveThought || '');
          const { liveStage, liveThought } = computeLiveProgressSummary(nextTraces, {
            isTerminal: isTerminalStatus,
          });
          if (liveStage) {
            curLiveMeta.liveStage = liveStage;
          } else if (Object.prototype.hasOwnProperty.call(curLiveMeta, 'liveStage')) {
            delete curLiveMeta.liveStage;
          }
          if (liveThought) {
            curLiveMeta.liveThought = liveThought;
          }
          if (liveUiBlocks.length > 0) {
            curLiveMeta.uiBlocks = liveUiBlocks;
          }
          if (isFailureStatus) {
            curLiveMeta.error = failureErrDetail || liveContent;
          }
          if (
            nextStatus === 'completed' &&
            !isPlaceholderAgentContent(liveContent) &&
            liveUiBlocks.length === 0 &&
            detectTruncatedDshPreamble(liveContent, nextTraces)
          ) {
            liveContent = `${liveContent.trimEnd()}${TRUNCATED_DSH_PREAMBLE_NOTE}`;
            curLiveMeta.truncatedPreamble = true;
          }
          if (isTerminalStatus && !curLiveMeta.elapsedMs) {
            const eventTimes = (Array.isArray(nextTraces) ? nextTraces : [])
              .map((ev) => Date.parse(ev?.at || ''))
              .filter((n) => Number.isFinite(n) && n > 0);
            if (eventTimes.length >= 2) {
              const dshDuration = Math.max(...eventTimes) - Math.min(...eventTimes);
              if (dshDuration > 0 && dshDuration < 3600_000) {
                curLiveMeta.elapsedMs = Math.max(200, dshDuration);
              }
            }
          }

          let liveSyncedTodos = [];
          const effRoleName = msg.senderName || resolveRoleDisplayName(db, msg.roleId);
          if (nextStatus === 'completed' && msg.status !== 'completed') {
            try {
              liveSyncedTodos = syncExtractedTodosForMessage(db, {
                roomId,
                messageId: msg.id,
                content: liveContent,
                isChitchat: false,
                roleId: msg.roleId,
                roleName: effRoleName,
              });
              if (liveSyncedTodos.length > 0) {
                curLiveMeta.todos = liveSyncedTodos;
              }
            } catch {
              // Non-fatal post-completion todo hook
            }
          }

          if (
            !isTerminalStatus ||
            (nextStatus === 'completed' && isPlaceholderAgentContent(liveContent))
          ) {
            postPendingKeys.push(`${tid}:${nextStatus}:${isPlaceholderAgentContent(liveContent) ? 'p' : 'c'}`);
          }

          const nextTracesJson = JSON.stringify(nextTraces);
          const nextApprovalJson = JSON.stringify(nextApproval);
          const nextReviewCardJson = JSON.stringify(nextReviewCard);
          const nextUsageJson = JSON.stringify(nextUsage);
          const nextMetaJson = JSON.stringify(curLiveMeta);
          const didChange =
            nextStatus !== msg.status ||
            liveContent !== msg.content ||
            nextTracesJson !== JSON.stringify(Array.isArray(msg.traces) ? msg.traces : []) ||
            nextApprovalJson !== JSON.stringify(msg.approval) ||
            nextReviewCardJson !== JSON.stringify(msg.reviewCard) ||
            nextUsageJson !== JSON.stringify(msg.usage) ||
            nextMetaJson !== JSON.stringify(msg.meta && typeof msg.meta === 'object' ? msg.meta : {}) ||
            (nextStatus === 'running' && eventsHasDelta);

          if (!didChange) {
            if (fetchedEvents.length > 0) {
              syncObservedAcpSubagents(db, {
                parentRoomId: roomId,
                parentMessageId: msg.id,
                dshTaskId: tid,
                events: fetchedEvents,
                parentTerminal: isTerminalStatus,
              });
            }
            return;
          }

          const ts = nowIso();
          const hasMeaningfulLiveProgress =
            !isTerminalStatus &&
            (eventsHasDelta ||
              liveStage !== prevLiveStage ||
              liveThought !== prevLiveThought ||
              liveContent !== msg.content);
          if (hasMeaningfulLiveProgress || didChange) {
            liveDshLastDeltaAt = Date.now();
          }

          db.db
            .prepare(`
              UPDATE agent_chat_messages
              SET status = ?, content = ?, traces_json = ?, approval_json = ?,
                  review_card_json = ?, usage_json = ?, meta_json = ?, updated_at = ?
              WHERE id = ?
            `)
            .run(
              nextStatus,
              liveContent,
              nextTracesJson,
              nextApprovalJson,
              nextReviewCardJson,
              nextUsageJson,
              nextMetaJson,
              ts,
              msg.id
            );
          if (hasMeaningfulLiveProgress) {
            emitAgentChatEvent('message_delta', {
              roomId,
              messageId: msg.id,
              status: nextStatus,
              ...(!isPlaceholderAgentContent(liveContent) ? { content: liveContent } : {}),
              traces: nextTraces,
              thinkingText: liveThought,
              liveStage,
              at: ts,
            });
          }
          emitAgentChatEvent('message_updated', {
            roomId,
            messageId: msg.id,
            status: nextStatus,
            content: liveContent,
            meta: curLiveMeta,
            traces: nextTraces,
            thinkingText: liveThought,
            liveStage,
            at: ts,
          });
          if (fetchedEvents.length > 0) {
            syncObservedAcpSubagents(db, {
              parentRoomId: roomId,
              parentMessageId: msg.id,
              dshTaskId: tid,
              events: fetchedEvents,
              parentTerminal: isTerminalStatus,
              ts,
            });
          }
          if (isTerminalStatus) {
            syncSubagentTerminalState(db, {
              roomId,
              messageId: msg.id,
              status: nextStatus,
              content: liveContent,
              traces: nextTraces,
              modelUsed: String(curLiveMeta?.modelUsed || curLiveMeta?.acpModel || ''),
              ts,
            });
          }
          if (isTerminalStatus || nextStatus === 'approval_required') {
            emitAgentChatEvent('rooms_changed', { roomId, action: 'message_updated', at: ts });
          }
          if (liveSyncedTodos.length > 0) {
            emitAgentChatEvent('todos_updated', { roomId, at: ts });
          }

          // Zero-blocking terminal enrichment: fetch remote usage/artifacts and run auto-archive
          // asynchronously AFTER terminal content has already been persisted & pushed to clients.
          if (isTerminalStatus) {
            const shouldAutoArchive = nextStatus === 'completed' && msg.status !== 'completed';
            const triggerId = String(curLiveMeta?.triggerMessageId || msg.replyToMsgId || '').trim();
            const triggerUserMsg = triggerId
              ? messages.find((m) => m && m.id === triggerId) || null
              : null;
            const triggerUserContent = String(triggerUserMsg?.content || '');

            let rawUsagePromise;
            try {
              rawUsagePromise =
                typeof dsh.getTaskUsage === 'function' ? Promise.resolve(dsh.getTaskUsage(tid)) : Promise.resolve(null);
            } catch {
              rawUsagePromise = Promise.resolve(null);
            }
            let rawArtifactsPromise;
            try {
              rawArtifactsPromise =
                typeof dsh.getTaskArtifacts === 'function'
                  ? Promise.resolve(dsh.getTaskArtifacts(tid))
                  : Promise.resolve(null);
            } catch {
              rawArtifactsPromise = Promise.resolve(null);
            }

            const postHookPromise = (async () => {
              try {
                const [usageRes, artifactsRes, autoArtifactsRes] = await Promise.allSettled([
                  rawUsagePromise,
                  rawArtifactsPromise,
                  shouldAutoArchive
                    ? maybeAutoArchiveGeneratedArtifact({
                        db,
                        room: getRoomById(db, roomId),
                        roomId,
                        messageId: msg.id,
                        roleId: msg.roleId,
                        roleName: effRoleName,
                        content: liveContent,
                        userContent: triggerUserContent,
                        isChitchat: false,
                        isSocialFastChat: false,
                      })
                    : Promise.resolve([]),
                ]);

                if (!db?.db) return;
                let freshRow = null;
                try {
                  freshRow = db.db
                    .prepare('SELECT id, usage_json, meta_json FROM agent_chat_messages WHERE id = ?')
                    .get(msg.id);
                } catch {
                  return;
                }
                if (!freshRow) return;

                let postUsage = parseJsonSafe(freshRow.usage_json, null);
                let usageChanged = false;
                if (usageRes.status === 'fulfilled' && usageRes.value && typeof usageRes.value === 'object') {
                  const candidateJson = JSON.stringify(usageRes.value);
                  if (candidateJson !== JSON.stringify(postUsage)) {
                    postUsage = usageRes.value;
                    usageChanged = true;
                  }
                }

                let remoteArtifactsInserted = false;
                if (artifactsRes.status === 'fulfilled' && artifactsRes.value) {
                  try {
                    const remoteArtifacts = artifactsRes.value;
                    const artList = Array.isArray(remoteArtifacts)
                      ? remoteArtifacts
                      : Array.isArray(remoteArtifacts?.items)
                        ? remoteArtifacts.items
                        : [];
                    if (artList.length > 0) {
                      const existingArts = db.db
                        .prepare('SELECT title FROM agent_chat_artifacts WHERE message_id = ?')
                        .all(msg.id)
                        .map((r) => r.title);
                      for (const art of artList.slice(0, 5)) {
                        const title = String(art.title || art.name || art.filename || 'DSH 产物');
                        if (existingArts.includes(title)) continue;
                        insertArtifact(db, {
                          roomId,
                          messageId: msg.id,
                          dshTaskId: tid,
                          roleId: msg.roleId,
                          roleName: effRoleName,
                          title,
                          kind: art.kind || 'markdown',
                          filename: art.filename || '',
                          content: String(art.content || art.body || art.text || liveContent || title),
                          summary: String(art.summary || '').slice(0, 200),
                        });
                        remoteArtifactsInserted = true;
                      }
                    }
                  } catch {
                    // Optional artifacts sync
                  }
                }

                const freshMeta = parseJsonSafe(freshRow.meta_json, {}) || {};
                let metaChanged = false;
                const autoArts =
                  autoArtifactsRes.status === 'fulfilled' && Array.isArray(autoArtifactsRes.value)
                    ? autoArtifactsRes.value
                    : [];
                if (autoArts.length > 0) {
                  const prevArts = Array.isArray(freshMeta.artifacts) ? freshMeta.artifacts : [];
                  freshMeta.artifacts = [...prevArts, ...autoArts];
                  metaChanged = true;
                }

                if (usageChanged || metaChanged || remoteArtifactsInserted) {
                  const postTs = nowIso();
                  if (usageChanged || metaChanged) {
                    db.db
                      .prepare(
                        'UPDATE agent_chat_messages SET usage_json = ?, meta_json = ?, updated_at = ? WHERE id = ?'
                      )
                      .run(JSON.stringify(postUsage), JSON.stringify(freshMeta), postTs, msg.id);
                  }
                  emitAgentChatEvent('message_updated', {
                    roomId,
                    messageId: msg.id,
                    status: nextStatus,
                    content: liveContent,
                    meta: freshMeta,
                    usage: postUsage,
                    at: postTs,
                  });
                }
              } catch {
                // Non-fatal background post-terminal enrichment (safe on DB close)
              }
            })();
            if (awaitPostHooks) {
              await postHookPromise;
            }
          }
        } catch (err) {
          const errStatus = Number(err?.statusCode || err?.status || 0);
          if (errStatus === 404 || errStatus === 410) {
            liveTaskEventCache.delete(tid);
            try {
              const ts = nowIso();
              const curLiveMeta = msg.meta && typeof msg.meta === 'object' ? { ...msg.meta } : {};
              const errDetail = `DSH 远端任务 ${tid} 已不存在或已过期（HTTP ${errStatus}），请点击重试重新发起。`;
              const nextContent =
                !String(msg.content || '').trim() || isPlaceholderAgentContent(msg.content)
                  ? `执行失败：${errDetail}`
                  : `${msg.content}\n\n> ⚠️ ${errDetail}`;
              const nextMeta = {
                ...curLiveMeta,
                error: errDetail,
                dshTaskGone: true,
                dshGoneStatus: errStatus,
              };
              db.db
                .prepare(`
                  UPDATE agent_chat_messages
                  SET status = 'failed', content = ?, meta_json = ?, updated_at = ?
                  WHERE id = ? AND status NOT IN ('completed', 'failed', 'error', 'denied', 'cancelled', 'expired')
                `)
                .run(nextContent, JSON.stringify(nextMeta), ts, msg.id);
              emitAgentChatEvent('message_updated', {
                roomId,
                messageId: msg.id,
                status: 'failed',
                at: ts,
              });
              syncSubagentTerminalState(db, {
                roomId,
                messageId: msg.id,
                status: 'failed',
                content: nextContent,
                ts,
              });
              emitAgentChatEvent('rooms_changed', { roomId, action: 'message_failed', at: ts });
            } catch {
              // Ignore DB errors during shutdown
            }
          }
          // Keep existing local snapshot if DSH poll fails momentarily for transient errors
        }
      })
    );
    setLastRoomLiveSync(roomId, {
      at: Date.now(),
      pendingKey: postPendingKeys.sort().join(','),
    });
  };

  const syncEntry = { pendingKey, promise: null };
  syncEntry.promise = runSync().finally(() => {
    if (inFlightRoomLiveSync.get(roomId) === syncEntry) {
      inFlightRoomLiveSync.delete(roomId);
    }
  });
  inFlightRoomLiveSync.set(roomId, syncEntry);
  return syncEntry.promise;
}

function buildDemoCompletionPayload({
  role,
  userContent,
  subagentSeq,
  useTeam,
  reviewMode,
  selectedModel = DEFAULT_ACP_MODEL,
  thoughtLevel = 'medium',
  tier = 'default',
  snapshots = [],
  safeWriteResult = null,
  isAssistantRoom = false,
  isChitchat = false,
}) {
  const displayName = isAssistantRoom && role.id === 'chief' ? '小黑' : role.name;
  const tag = subagentSeq > 1 ? `（并发子代理 #${subagentSeq}）` : '';
  const excerpt = String(userContent || '').trim().slice(0, 120);
  const modelSwitches = [];
  let finalModel = selectedModel || role.defaultModel || DEFAULT_ACP_MODEL;
  if (role.id === 'chief' && finalModel === 'antigravity/gemini-4-hydrogen') {
    finalModel = DEFAULT_ACP_MODEL;
  }
  let finalThought = role.id === 'chief' ? 'high' : thoughtLevel || 'medium';

  if (isChitchat && !useTeam && !safeWriteResult) {
    const content = isAssistantRoom
      ? /谢谢|多谢|感谢|thx|thanks/i.test(excerpt)
        ? '不客气，杰！随时有需要直接告诉我，我可以帮你查看当前页面的 PVE、反代、Mesh、日志状态，或把复杂任务拉起多角色 #频道 协同推进。'
        : /晚安/i.test(excerpt)
          ? '晚安，杰！Kuro Hub 中枢会继续值守，有需要随时叫我。'
          : '你好，杰！我是你的 Kuro Hub AI 助理小黑（当前处于演示模式）。你可以直接问我当前页面的 PVE、反代、Mesh、日志状态，或把需要多角色协作的复杂任务丢给我自动建 #频道 推进。'
      : `你好，杰！我是 ${displayName}（当前处于演示模式）。你可以直接把需要协助的具体任务发给我，我会按职责为你推进。`;

    const usage = {
      inputTokens: Math.max(24, estimateTokens(userContent) * 2),
      outputTokens: Math.max(32, estimateTokens(content)),
      totalTokens: Math.max(56, estimateTokens(userContent) * 2 + estimateTokens(content)),
      model: finalModel,
      thoughtLevel: finalThought,
    };

    return {
      content,
      traces: [],
      reviewCard: null,
      usage,
      artifactSpec: null,
      finalModel,
      finalThought,
      modelSwitches: [],
      panelCards: [],
    };
  }

  const traces = [
    {
      id: generateId('tr'),
      tool: 'context_loader',
      output: `已装载房间有效上下文窗口，由 ${displayName}${tag} 使用 ${finalModel} (${finalThought}) 执行任务：${excerpt}`,
      at: nowIso(),
    },
  ];

  const validSnapshots = Array.isArray(snapshots)
    ? snapshots.filter((s) => s && s.summaryText)
    : [];
  const panelCards = validSnapshots.map((s) => s.panelCard).filter(Boolean);
  for (const snap of validSnapshots) {
    traces.push({
      id: generateId('tr'),
      tool: 'mcp_read_snapshot',
      name: 'mcp_read_snapshot',
      status: 'ok',
      output: `[${snap.label || snap.view}] ${snap.summaryText}`,
      at: nowIso(),
    });
  }

  if (safeWriteResult?.trace) {
    traces.push(safeWriteResult.trace);
  }

  traces.push({
    id: generateId('tr'),
    tool: role.id === 'operator' ? 'host_probe' : role.id === 'guardian' ? 'waf_audit' : 'workspace_analyzer',
    output: `${displayName}${tag} 完成关键指标采集与规则比对，未发现阻断性异常。详细数据：${'✓'.repeat(40)}`,
    at: nowIso(),
  });

  if ((useTeam || reviewMode === 'egm' || tier === 'deep') && (finalModel !== 'antigravity/gemini-4-carbon' || finalThought !== 'high')) {
    const switchAt = nowIso();
    modelSwitches.push({
      fromModel: finalModel,
      fromThought: finalThought,
      toModel: 'antigravity/gemini-4-carbon',
      toThought: 'high',
      reason: useTeam || reviewMode === 'egm' ? '进入团队 EGM 深度复核阶段，自动升档' : '识别深度复杂推理，自动升档',
      at: switchAt,
    });
    traces.push({
      id: generateId('tr'),
      tool: 'model_switch',
      output: `model_switch: ${finalModel} (${finalThought}) → antigravity/gemini-4-carbon (high)`,
      at: switchAt,
    });
    finalModel = 'antigravity/gemini-4-carbon';
    finalThought = 'high';
  }

  let reviewCard = null;
  let content = '';
  let artifactSpec = null;

  if (useTeam || reviewMode === 'egm') {
    reviewCard = {
      mode: 'egm',
      reviewerRoleId: 'reviewer',
      reviewerName: '自动审核员',
      verdict: 'passed',
      consensusScore: 0.96,
      tracks: [
        { track: 'Track-A (逻辑与边界核验)', status: 'passed', note: '输入校验、回退路径与幂等约束完整' },
        { track: 'Track-B (安全与运维风险核验)', status: 'passed', note: '无越权外发，符合最小改动原则' },
      ],
      summary: 'EGM 双路复核一致通过，结论已签发。',
    };
    content = [
      `【${displayName}${tag} · 团队协同交付】`,
      `针对「${excerpt}」，已完成多角色拆解与执行，并由自动审核员完成 EGM 双路复核：`,
      `1. 方案拆解：明确目标边界与回退策略；`,
      `2. 执行验证：关键检查项全部通过；`,
      `3. EGM 复核结论：双路一致性 96%，建议直接落地。`,
    ].join('\n');
    artifactSpec = {
      title: `团队协同报告：${excerpt.slice(0, 28) || '任务交付'}`,
      kind: 'markdown',
      filename: `team-report-${Date.now().toString(36)}.md`,
      summary: 'Chief 团队协同输出（含 EGM 双路复核结论）',
      content: `# ${excerpt.slice(0, 40) || '团队协同交付'}\n\n- 主责角色：${displayName}\n- 复核模式：EGM 双路复核（通过）\n\n## 核心结论\n\n${content}\n`,
    };
  } else if (panelCards.length > 0) {
    const titles = panelCards.map((c) => `「${c.title}」`).join('、');
    const badges = panelCards.map((c) => c.badge).filter(Boolean).join('；');
    content = [
      ...(safeWriteResult?.actionSummary ? [`✅ **执行结果**：${safeWriteResult.actionSummary}`] : []),
      `已为你同步采集${titles}实时数据${badges ? `（${badges}）` : ''}，核心指标与状态明细见下方卡片，如需继续排查或操作可直接追问。`,
    ].join('\n');
    if (excerpt.length >= 12) {
      artifactSpec = {
        title: `${displayName}巡检：${excerpt.slice(0, 26)}`,
        kind: 'markdown',
        filename: `${role.id}-note-${Date.now().toString(36)}.md`,
        summary: `${displayName}${tag} 生成的实时面板巡检结论`,
        content: `# ${displayName} 巡检纪要\n\n> 需求：${excerpt}\n\n${content}\n\n${validSnapshots.map((s) => `- **${s.label || s.view}**：${s.summaryText}`).join('\n')}\n`,
      };
    }
  } else {
    content = [
      ...(safeWriteResult?.actionSummary ? [`✅ **执行结果**：${safeWriteResult.actionSummary}`] : []),
      `【${displayName}${tag}】已针对「${excerpt}」完成分析与执行建议，你可以直接继续追问。`,
      ...(validSnapshots.length > 0
        ? validSnapshots.map((s) => `- **${s.label || s.view}**：${s.summaryText}`)
        : []),
    ].join('\n');
    if (excerpt.length >= 12) {
      artifactSpec = {
        title: `${displayName}结论：${excerpt.slice(0, 26)}`,
        kind: 'markdown',
        filename: `${role.id}-note-${Date.now().toString(36)}.md`,
        summary: `${displayName}${tag} 生成的结构化结论`,
        content: `# ${displayName} 执行纪要\n\n> 需求：${excerpt}\n\n${content}\n`,
      };
    }
  }

  const usage = {
    inputTokens: Math.max(120, estimateTokens(userContent) * 3),
    outputTokens: Math.max(80, estimateTokens(content)),
    totalTokens: Math.max(200, estimateTokens(userContent) * 3 + estimateTokens(content)),
    model: finalModel,
    thoughtLevel: finalThought,
  };

  return { content, traces, reviewCard, usage, artifactSpec, finalModel, finalThought, modelSwitches, panelCards };
}

function scheduleDemoExecution(
  db,
  {
    roomId,
    room = null,
    messageId,
    role,
    userContent,
    subagentSeq,
    useTeam,
    reviewMode,
    selectedModel,
    thoughtLevel,
    tier,
    copilotCtx = null,
    pageContext = null,
    preloadedSnapshot = null,
    isAssistantRoom = false,
    isChitchat = false,
    isSocialFastChat = false,
  }
) {
  const needsApproval = !isChitchat && isDemoHighRiskPrompt(userContent, pageContext);
  const customDelay = clampInt(readAgentChatConfigValue(db, 'demo_exec_delay_ms'), 0, 0, 10000);
  const delayMs = customDelay > 0 ? customDelay : needsApproval ? 30 : 45;

  const timer = setTimeout(async () => {
    activeDemoTimers.delete(messageId);
    activeInProcessStartTimes.delete(messageId);
    try {
      const current = db.db
        .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
        .get(messageId);
      if (!current || TERMINAL_STATUSES.has(current.status) || current.status === 'cancelling') {
        return;
      }

      const currentMeta = parseJsonSafe(current.meta_json, {});
      const guidedNotes = Array.isArray(currentMeta?.guided_notes) ? currentMeta.guided_notes : [];
      const effectiveContent =
        guidedNotes.length > 0
          ? `${userContent}\n（运行中已吸收补充上下文：${guidedNotes.map((g) => g.text).join('；')}）`
          : userContent;

      const highRiskPlan = isChitchat
        ? null
        : await detectHighRiskAction(copilotCtx, effectiveContent, pageContext);
      if (highRiskPlan) {
        let snapForApproval = null;
        if (highRiskPlan.snapshotView && copilotCtx) {
          snapForApproval =
            preloadedSnapshot && preloadedSnapshot.view === highRiskPlan.snapshotView
              ? preloadedSnapshot
              : await extractPageSnapshot(copilotCtx, highRiskPlan.snapshotView);
        } else if (preloadedSnapshot) {
          snapForApproval = preloadedSnapshot;
        }

        const latestBeforeWrite = db.db
          .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
          .get(messageId);
        if (
          !latestBeforeWrite ||
          TERMINAL_STATUSES.has(latestBeforeWrite.status) ||
          latestBeforeWrite.status === 'cancelling'
        ) {
          return;
        }

        const ts = nowIso();
        const digest = crypto
          .createHash('sha256')
          .update(`${messageId}:${role.id}:${effectiveContent}`)
          .digest('hex');
        const pendingAction = highRiskPlan.pendingAction;
        const summary =
          pendingAction?.description ||
          `${role.name} 请求执行敏感操作：「${String(effectiveContent || '').slice(0, 80)}」`;
        const approval = {
          state: 'pending',
          digest,
          scope: 'once',
          scopes: ['once', 'session', 'all'],
          roleId: role.id,
          roleName: role.name,
          risk: 'high',
          tool: pendingAction?.tool || 'policy_gate',
          summary,
          desc: summary,
          pendingAction,
          createdAt: ts,
        };
        const existingTraces = parseJsonSafe(latestBeforeWrite.traces_json, []);
        const traces = [
          ...existingTraces,
          ...(snapForApproval?.summaryText
            ? [
                {
                  id: generateId('tr'),
                  tool: 'mcp_read_snapshot',
                  name: 'mcp_read_snapshot',
                  status: 'ok',
                  output: `[${snapForApproval.label || snapForApproval.view}] ${snapForApproval.summaryText}`,
                  at: ts,
                },
              ]
            : []),
          {
            id: generateId('tr'),
            tool: 'policy_gate',
            output: `命中高危操作策略，已挂起等待人工审批（digest=${digest.slice(0, 12)}）：${summary}`,
            at: ts,
          },
        ];
        const latestMeta = parseJsonSafe(latestBeforeWrite.meta_json, {});
        const approvalPanelCards = snapForApproval?.panelCard ? [snapForApproval.panelCard] : [];
        const nextMeta = {
          ...latestMeta,
          approval,
          mutatedViews: [],
          ...(approvalPanelCards.length > 0 ? { panelCards: approvalPanelCards } : {}),
        };
        const cardMessageText = [
          `【${role.name}】检测到高危受控操作，已生成内联审批卡（状态：\`waiting_approval\`），请在确认风险后点击「批准执行」或「拒绝」：`,
          `- **待执行动作**：${summary}`,
        ].join('\n');

        db.db
          .prepare(`
            UPDATE agent_chat_messages
            SET status = 'waiting_approval', content = ?, traces_json = ?, approval_json = ?, meta_json = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(
            cardMessageText,
            JSON.stringify(traces),
            JSON.stringify(approval),
            JSON.stringify(nextMeta),
            ts,
            messageId
          );
        emitAgentChatEvent('message_updated', {
          roomId,
          messageId,
          status: 'waiting_approval',
          at: ts,
        });
        emitAgentChatEvent('rooms_changed', { roomId, action: 'approval_required', at: ts });
        return;
      }

      const demoRoomPermissionMode = normalizePermissionMode(room?.permissionMode);
      const safeWriteSpec =
        isChitchat || demoRoomPermissionMode === 'sandbox'
          ? null
          : detectSafeWriteAction(effectiveContent, pageContext);
      const safeWriteResult = safeWriteSpec
        ? await executeSafeWriteAction(copilotCtx, safeWriteSpec)
        : null;

      const targetViews = isChitchat ? [] : inferQueriedPanelViews(effectiveContent, pageContext);
      if (safeWriteResult?.targetView && !targetViews.includes(safeWriteResult.targetView)) {
        targetViews.unshift(safeWriteResult.targetView);
      }

      const snapshots = [];
      if (copilotCtx && targetViews.length > 0) {
        for (const v of targetViews.slice(0, 4)) {
          if (
            !safeWriteResult &&
            preloadedSnapshot &&
            preloadedSnapshot.view === v &&
            preloadedSnapshot.summaryText
          ) {
            snapshots.push(preloadedSnapshot);
          } else {
            const snap = await extractPageSnapshot(copilotCtx, v);
            if (snap) snapshots.push(snap);
          }
        }
      }

      const latestBeforeComplete = db.db
        .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
        .get(messageId);
      if (
        !latestBeforeComplete ||
        TERMINAL_STATUSES.has(latestBeforeComplete.status) ||
        latestBeforeComplete.status === 'cancelling'
      ) {
        return;
      }

      const ts = nowIso();
      const latestMeta = parseJsonSafe(latestBeforeComplete.meta_json, {});
      const effectiveModel =
        latestMeta?.modelUsed ||
        latestMeta?.acpModel ||
        selectedModel ||
        role.defaultModel ||
        DEFAULT_ACP_MODEL;
      const effectiveThought =
        latestMeta?.thoughtLevel || thoughtLevel || (role.id === 'chief' ? 'high' : 'medium');
      const completed = buildDemoCompletionPayload({
        role,
        userContent: effectiveContent,
        subagentSeq,
        useTeam,
        reviewMode,
        selectedModel: effectiveModel,
        thoughtLevel: effectiveThought,
        tier,
        snapshots,
        safeWriteResult,
        isAssistantRoom,
        isChitchat,
      });
      const existingTraces = parseJsonSafe(latestBeforeComplete.traces_json, []);
      const mergedTraces = isChitchat ? [] : [...existingTraces, ...completed.traces];
      const existingSwitches = Array.isArray(latestMeta?.modelSwitches)
        ? latestMeta.modelSwitches
        : [];
      const mutatedViews = Array.isArray(safeWriteResult?.mutatedViews)
        ? safeWriteResult.mutatedViews
        : [];
      const syncedTodos = syncExtractedTodosForMessage(db, {
        roomId,
        messageId,
        content: completed.content,
        isChitchat,
        roleId: role.id,
        roleName: role.name || role.id,
      });
      const autoArtifacts = [];
      if (completed.artifactSpec) {
        try {
          const archivedSpec = await storeArtifactObject({
            db,
            roomId,
            messageId,
            roleId: role.id,
            roleName: role.name || role.id,
            source: 'generated',
            title: completed.artifactSpec.title,
            kind: completed.artifactSpec.kind || 'markdown',
            filename: completed.artifactSpec.filename || '',
            buffer: Buffer.from(String(completed.artifactSpec.content || ''), 'utf8'),
            summary: completed.artifactSpec.summary || '',
          });
          autoArtifacts.push({
            id: archivedSpec.id,
            label: archivedSpec.label,
            title: archivedSpec.title,
            filename: archivedSpec.filename,
            category: archivedSpec.category,
            mimeType: archivedSpec.mimeType,
            sizeBytes: archivedSpec.sizeBytes,
            storagePath: archivedSpec.storagePath,
            previewUrl: archivedSpec.previewUrl,
          });
        } catch {
          insertArtifact(db, {
            roomId,
            messageId,
            roleId: role.id,
            roleName: role.name || role.id,
            ...completed.artifactSpec,
          });
        }
      } else {
        const detected = await maybeAutoArchiveGeneratedArtifact({
          db,
          roomId,
          messageId,
          roleId: role.id,
          roleName: role.name || role.id,
          content: completed.content,
          userContent: effectiveContent,
          isChitchat,
          isSocialFastChat: Boolean(isSocialFastChat || isChitchat),
        });
        autoArtifacts.push(...detected);
      }

      const demoExtractedUi = extractGenUiFromText(completed.content);
      const demoFinalContent = demoExtractedUi.cleanedContent || completed.content;
      const demoUiBlocks =
        demoExtractedUi.uiBlocks.length > 0
          ? demoExtractedUi.uiBlocks
          : buildDemoGenUiBlocks({
              userContent: effectiveContent,
              role,
              panelCards: completed.panelCards,
              isChitchat,
            });

      const nextMeta = {
        ...latestMeta,
        modelUsed: completed.finalModel,
        acpModel: completed.finalModel,
        thoughtLevel: completed.finalThought,
        ...(mutatedViews.length > 0 ? { mutatedViews } : {}),
        ...(completed.panelCards.length > 0 ? { panelCards: completed.panelCards } : {}),
        ...(demoUiBlocks.length > 0 ? { uiBlocks: demoUiBlocks } : {}),
        ...(syncedTodos.length > 0 ? { todos: syncedTodos } : {}),
        ...(autoArtifacts.length > 0 ? { artifacts: autoArtifacts } : {}),
        ...(existingSwitches.length + completed.modelSwitches.length > 0
          ? { modelSwitches: [...existingSwitches, ...completed.modelSwitches] }
          : {}),
      };

      db.db
        .prepare(`
          UPDATE agent_chat_messages
          SET status = 'completed', content = ?, traces_json = ?, review_card_json = ?, usage_json = ?, meta_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          demoFinalContent,
          JSON.stringify(mergedTraces),
          JSON.stringify(completed.reviewCard),
          JSON.stringify(completed.usage),
          JSON.stringify(nextMeta),
          ts,
          messageId
        );
      emitAgentChatEvent('message_updated', {
        roomId,
        messageId,
        status: 'completed',
        at: ts,
      });
      syncSubagentTerminalState(db, {
        roomId,
        messageId,
        status: 'completed',
        content: demoFinalContent,
        traces: mergedTraces,
        modelUsed: completed.finalModel || selectedModel || '',
        ts,
      });
      emitAgentChatEvent('rooms_changed', { roomId, action: 'message_completed', at: ts });
      if (syncedTodos.length > 0) {
        emitAgentChatEvent('todos_updated', { roomId, at: ts });
      }
    } catch (err) {
      try {
        const latest = db.db
          .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
          .get(messageId);
        if (!latest || TERMINAL_STATUSES.has(latest.status) || latest.status === 'cancelling') {
          return;
        }
        const ts = nowIso();
        const latestMeta = parseJsonSafe(latest.meta_json, {});
        const existingTraces = parseJsonSafe(latest.traces_json, []);
        const errText = `执行异常：${err?.message || '未知错误'}`;
        db.db
          .prepare(`
            UPDATE agent_chat_messages
            SET status = 'failed', content = ?, traces_json = ?, meta_json = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(
            errText,
            JSON.stringify([
              ...existingTraces,
              {
                id: generateId('tr'),
                tool: 'demo_exec_error',
                output: errText,
                at: ts,
              },
            ]),
            JSON.stringify({
              ...latestMeta,
              error: String(err?.message || err),
            }),
            ts,
            messageId
          );
        emitAgentChatEvent('message_updated', {
          roomId,
          messageId,
          status: 'failed',
          at: ts,
        });
        syncSubagentTerminalState(db, {
          roomId,
          messageId,
          status: 'failed',
          content: errText,
          ts,
        });
        emitAgentChatEvent('rooms_changed', { roomId, action: 'message_failed', at: ts });
      } catch {
        // Database may have been closed during shutdown/tests
      }
    }
  }, delayMs);

  timer.unref?.();
  activeDemoTimers.set(messageId, timer);
  activeInProcessStartTimes.set(messageId, Date.now());
}

const PAID_API_GATEWAY_MODEL_RE = /(?:^|\/)deepseek|^(?:openai-api|anthropic-api|google-api)\//i;

export function isPaidApiGatewayModel(modelId = '') {
  return PAID_API_GATEWAY_MODEL_RE.test(String(modelId || '').trim());
}

async function resolveGatewayChatModel(
  dsh,
  preferredModel = '',
  roleDefaultModel = '',
  disabledSet = new Set(),
  { tier = 'default', avoidPaidApi = true, gatewayModels = null } = {}
) {
  const isDisabled = (id) => Boolean(id && disabledSet && disabledSet.has(id));
  const cleanPref = isDisabled(String(preferredModel || '').trim()) ? '' : String(preferredModel || '').trim();
  const cleanRole = isDisabled(String(roleDefaultModel || '').trim()) ? '' : String(roleDefaultModel || '').trim();
  const rawCfgDefault = String(dsh?.getEffectiveConfig?.()?.defaultAcpModel || '').trim();
  const cfgDefault = isDisabled(rawCfgDefault) ? '' : rawCfgDefault;
  try {
    const gwInfo =
      Array.isArray(gatewayModels) && gatewayModels.length > 0
        ? {
            synced: true,
            models: gatewayModels.map((m) =>
              typeof m === 'string' ? { modelName: m, providerModel: '', blocked: false } : m
            ),
          }
        : await dsh.listGatewayModels({ forceRefresh: false });
    if (gwInfo?.synced && Array.isArray(gwInfo.models)) {
      const active = gwInfo.models.filter(
        (m) => m && !m.blocked && m.modelName && !isDisabled(m.modelName) && !isDisabled(m.providerModel)
      );
      if (active.length > 0) {
        const nonPaidActive = active.filter(
          (m) => !isPaidApiGatewayModel(m.modelName) && !isPaidApiGatewayModel(m.providerModel)
        );
        const pool = avoidPaidApi && nonPaidActive.length > 0 ? nonPaidActive : active;
        const findMatch = (list, cand) =>
          cand ? list.find((m) => m.modelName === cand || m.providerModel === cand) : null;
        // Respect explicit user/role match first (only allow paid API if user explicitly selected that exact model)
        const matched =
          findMatch(active, cleanPref) ||
          findMatch(pool, cleanRole) ||
          findMatch(pool, cfgDefault);
        if (matched) return matched.modelName;
        const prefFam =
          extractModelSubfamily(cleanPref) ||
          extractModelSubfamily(cleanRole) ||
          extractModelSubfamily(cfgDefault);
        if (prefFam) {
          const sameFam = pool.find(
            (m) => extractModelSubfamily(m.modelName) === prefFam || extractModelSubfamily(m.providerModel) === prefFam
          );
          if (sameFam) return sameFam.modelName;
        }
        // Subscription-first streaming selection:
        // Strictly match tier: fast -> hydrogen, default -> neon, deep -> carbon (never auto-pick paid API)
        const preferPatterns =
          tier === 'fast'
            ? [
                /^antigravity\/gemini-4-hydrogen$/i,
                /^antigravity\/gemini-4-neon$/i,
                /^codex\/gpt-6-luna$/i,
                /^codex\/gpt-5\.6-luna$/i,
                /^antigravity\//i,
                /^codex\//i,
              ]
            : tier === 'deep'
              ? [
                  /^antigravity\/gemini-4-carbon$/i,
                  /^antigravity\/gemini-4-neon$/i,
                  /^codex\/gpt-6-luna$/i,
                  /^antigravity\//i,
                  /^codex\//i,
                ]
              : [
                  /^antigravity\/gemini-4-neon$/i,
                  /^antigravity\/gemini-4-hydrogen$/i,
                  /^codex\/gpt-6-luna$/i,
                  /^codex\/gpt-5\.6-luna$/i,
                  /^antigravity\//i,
                  /^codex\//i,
                ];
        for (const pat of preferPatterns) {
          const hit = pool.find((m) => pat.test(String(m.modelName || '')));
          if (hit) return hit.modelName;
        }
        return pool[0].modelName;
      }
    }
  } catch {
    // Fallback to direct requested model if gateway does not expose /model/info
  }
  return cleanPref || cleanRole || cfgDefault || (!isDisabled(DEFAULT_ACP_MODEL) ? DEFAULT_ACP_MODEL : rawCfgDefault || DEFAULT_ACP_MODEL);
}

function formatSessionToolTraceSummary(toolName, args = {}, res = null) {
  const cleanName = String(toolName || '').trim().replace(/^hub_/, '');
  if (!res || res.ok === false) {
    return `${cleanName || 'session_tool'} 失败：${String(res?.error || '未知错误').slice(0, 140)}`;
  }
  switch (cleanName) {
    case 'session_list':
      return `查询会话列表：共 ${Number(res.total || 0)} 个（活跃 ${Number(res.activeCount || 0)} / 归档 ${Number(res.archivedCount || 0)}）`;
    case 'session_read':
      return `读取会话「${res.title || res.roomId}」最近 ${Number(res.messageCount || 0)} 条消息`;
    case 'session_create':
      return `新建会话「${res.title || res.roomId}」(${res.roomId})${res.dispatched ? ' 并已派发首条指令' : ''}`;
    case 'session_send':
      return `向会话「${res.title || res.roomId}」(${res.roomId}) 派发指令`;
    case 'session_manage':
      return `对会话「${res.title || res.roomId}」(${res.roomId}) 执行 ${String(res.action || args?.action || '')}`;
    default:
      return `${cleanName || 'session_tool'} 执行完成`;
  }
}

function mergeGatewayUsageTotals(prevUsage, nextUsage, fallbackModel = '') {
  if (!prevUsage && !nextUsage) return null;
  const p = prevUsage && typeof prevUsage === 'object' ? prevUsage : {};
  const n = nextUsage && typeof nextUsage === 'object' ? nextUsage : {};
  const promptTokens =
    (Number(p.prompt_tokens ?? p.inputTokens ?? 0) || 0) +
    (Number(n.prompt_tokens ?? n.inputTokens ?? 0) || 0);
  const completionTokens =
    (Number(p.completion_tokens ?? p.outputTokens ?? 0) || 0) +
    (Number(n.completion_tokens ?? n.outputTokens ?? 0) || 0);
  const summedTotal =
    (Number(p.total_tokens ?? p.totalTokens ?? 0) || 0) +
    (Number(n.total_tokens ?? n.totalTokens ?? 0) || 0);
  const totalTokens = summedTotal > 0 ? summedTotal : promptTokens + completionTokens;
  return {
    ...p,
    ...n,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    inputTokens: promptTokens,
    outputTokens: completionTokens,
    totalTokens,
    model: String(n.model || p.model || fallbackModel || ''),
  };
}

export async function stopRoomInFlightTasks(db, dsh, roomId) {
  ensureAgentChatSchema(db);
  const cleanRoomId = String(roomId || '').trim();
  if (!cleanRoomId) {
    return { ok: false, error: 'roomId 不能为空', cancelledCount: 0, cancelledIds: [] };
  }
  const activeRows = db.db
    .prepare(
      "SELECT * FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND status IN ('running', 'queued')"
    )
    .all(cleanRoomId);

  const ts = nowIso();
  const cancelledIds = [];
  for (const row of activeRows) {
    abortActiveGatewayMessage(row.id);
    cancelDemoTimer(row.id);
    const meta = parseJsonSafe(row.meta_json, {});
    if (meta?.acpRunId) {
      await acpPool.cancelRun(meta.acpRunId, 1500).catch(() => {});
    }
    if (row.dsh_task_id && typeof dsh?.cancelTask === 'function' && dsh.isLiveReady?.()) {
      await dsh.cancelTask(row.dsh_task_id).catch(() => {});
    }
    const prevTraces = parseJsonSafe(row.traces_json, []);
    const nextTraces = [
      ...(Array.isArray(prevTraces) ? prevTraces : []),
      {
        id: generateId('tr'),
        tool: 'session_stop',
        name: 'session_stop',
        status: 'ok',
        output: '任务已通过会话管理工具停止',
        at: ts,
      },
    ];
    const nextContent = `【${row.sender_name || 'Agent'}】任务已停止。`;
    db.db
      .prepare(
        "UPDATE agent_chat_messages SET status = 'cancelled', content = ?, traces_json = ?, updated_at = ? WHERE id = ?"
      )
      .run(nextContent, JSON.stringify(nextTraces), ts, row.id);
    cancelledIds.push(row.id);
    emitAgentChatEvent('message_updated', {
      roomId: cleanRoomId,
      messageId: row.id,
      status: 'cancelled',
      at: ts,
    });
    syncSubagentTerminalState(db, {
      roomId: cleanRoomId,
      messageId: row.id,
      status: 'cancelled',
      content: nextContent,
      traces: nextTraces,
      modelUsed: String(meta?.modelUsed || ''),
      ts,
    });
  }

  if (cancelledIds.length > 0) {
    emitAgentChatEvent('rooms_changed', {
      roomId: cleanRoomId,
      action: 'session_stopped',
      at: ts,
    });
  }
  return {
    ok: true,
    roomId: cleanRoomId,
    cancelledCount: cancelledIds.length,
    cancelledIds,
  };
}

export async function dispatchSessionMessageFromTool({
  db,
  dsh,
  copilotCtx = null,
  roomId,
  content,
  callerRoom = null,
  callerRole = null,
} = {}) {
  ensureAgentChatSchema(db);
  const cleanRoomId = String(roomId || '').trim();
  const cleanContent = String(content || '').trim();
  if (!cleanRoomId) {
    return { ok: false, error: '目标会话 roomId 不能为空' };
  }
  if (!cleanContent) {
    return { ok: false, error: '消息内容不能为空' };
  }

  const room = getRoomById(db, cleanRoomId);
  if (!room) {
    return { ok: false, error: `会话 ${cleanRoomId} 不存在` };
  }

  const nowMs = Date.now();
  const userTs = nowIso(nowMs);
  if (room.settled || room.archived) {
    db.db
      .prepare('UPDATE agent_chat_rooms SET archived = 0, settled = 0, updated_at = ? WHERE id = ?')
      .run(userTs, cleanRoomId);
    room.archived = false;
    room.settled = false;
    emitAgentChatEvent('room_updated', {
      roomId: cleanRoomId,
      action: 'unsettled',
      settled: false,
      at: userTs,
    });
  }

  const roles =
    dsh && typeof dsh.fetchRoles === 'function'
      ? await dsh.fetchRoles({ includeRemote: true })
      : [...BUILTIN_DSH_ROLES];
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const existingMessages = getRoomMessages(db, cleanRoomId);
  const currentDividerId = room.dividerMsgId || '';

  const routing = resolveRouting({
    room: { ...room, dividerMsgId: currentDividerId },
    content: cleanContent,
    roles,
    messages: existingMessages,
    nowMs,
  });

  const callerRoleId = String(callerRole?.id || '').trim();
  const callerName = String(
    callerRole?.name || (callerRoom?.kind === 'assistant' ? '小黑' : '会话调度')
  ).trim();
  const senderId = callerRoleId ? `session-tool:${callerRoleId}` : 'session-tool';
  const senderName = `${callerName}（跨会话派发）`;
  const userMsgId = generateId('msg');
  const userMeta = {
    routeCode: routing.reason || routing.routeMode,
    fromSessionTool: true,
    callerRoomId: String(callerRoom?.id || '').trim(),
    callerRoleId,
  };

  db.db
    .prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'user', ?, ?, '', 1, ?, 'completed', '', ?, ?, ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
    `)
    .run(
      userMsgId,
      cleanRoomId,
      senderId,
      senderName,
      cleanContent,
      JSON.stringify(routing.replyQuote || null),
      routing.routeMode,
      routing.routeReason,
      JSON.stringify(userMeta),
      userTs,
      userTs
    );

  const userMessage = mapMessageRow(
    db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(userMsgId)
  );
  existingMessages.push(userMessage);

  db.db
    .prepare(`
      UPDATE agent_chat_rooms
      SET last_active_role_id = ?, last_user_msg_at = ?, settled = 0, updated_at = ?
      WHERE id = ?
    `)
    .run(routing.primaryRoleId, userTs, userTs, cleanRoomId);
  maybeAutoTitleSession(db, room, cleanContent, userTs);

  emitAgentChatEvent('message_created', {
    roomId: cleanRoomId,
    messageId: userMsgId,
    senderType: 'user',
    roleId: '',
    status: 'completed',
    at: userTs,
  });
  emitAgentChatEvent('rooms_changed', {
    roomId: cleanRoomId,
    action: 'message_created',
    at: userTs,
  });

  const updatedRoom = getRoomById(db, cleanRoomId);
  const configuredExecMode = getEffectiveExecutionMode(db, dsh);
  const { agentMessages } = await dispatchRoleMessagesInRoom({
    db,
    dsh,
    roomId: cleanRoomId,
    updatedRoom,
    roles,
    roleById,
    existingMessages,
    userMsgId,
    content: cleanContent,
    routing,
    currentDividerId,
    copilotCtx,
    configuredExecMode,
    fromSessionTool: true,
    nowMs,
  });

  const refreshedToolUserRow = db.db
    .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
    .get(userMsgId);
  const finalToolUserMessage = refreshedToolUserRow
    ? mapMessageRow(refreshedToolUserRow)
    : userMessage;

  return {
    ok: true,
    roomId: cleanRoomId,
    messageId: userMsgId,
    userMessage: finalToolUserMessage,
    agentMessages,
  };
}

function scheduleModelGatewayExecution(
  db,
  dsh,
  {
    roomId,
    room = null,
    roles = [],
    routeMode = '',
    messageId,
    role,
    displaySenderName = '',
    existingMessages = [],
    promptContext = '',
    quoteAnchorText = '',
    proactiveBrainText = '',
    layer2Text = '',
    compactedAfterMsgId = '',
    roleSummaryText = '',
    coSpeakers = [],
    userContent = '',
    replyToSnapshots = [],
    imageDataUrls = [],
    selectedModel = DEFAULT_ACP_MODEL,
    thoughtLevel = 'medium',
    tier = 'default',
    fallbackChain = [],
    routingMeta = null,
    routingBadge = '',
    tierReason = '',
    isAutoMode = false,
    allowSelfEscalation = false,
    autoRoutingPreset = DEFAULT_ROUTING_PRESET,
    cachedQuotaSummary = null,
    routerCatalogSets = null,
    gatewayModels = null,
    initialModelHandoff = null,
    copilotCtx = null,
    pageContext = null,
    activePageSnapshot = null,
    isChitchat = false,
    isSocialFastChat: explicitSocialFastChat = false,
    fromSessionTool = false,
    catalogModels = [],
    configuredExecMode = 'dsh_acp',
    useTeam = false,
    reviewMode = '',
    isConcurrent = false,
    semanticDecision = null,
  }
) {
  const speakerName = displaySenderName || resolveDisplaySenderName(role, room);
  const roomPermissionMode = normalizePermissionMode(room?.permissionMode);
  const isGroupSocialRoute = GROUP_SOCIAL_ROUTE_MODES.has(String(routeMode || ''));
  const isSocialFastChat = Boolean(explicitSocialFastChat || isChitchat || isGroupSocialRoute);
  const isAssistantRoom = room?.kind === 'assistant' || roomId === ASSISTANT_ROOM_ID;
  const dshHandoffEnabled = Boolean(dsh?.isLiveReady?.() && !isSocialFastChat && !isChitchat);
  const allowHubData = Boolean(db && isRoleAllowedForHubData(db, role?.id || 'chief'));
  const hubReadToolsEnabled = Boolean(!isSocialFastChat && !fromSessionTool && allowHubData);
  const isHubQueryTurn =
    String(semanticDecision?.taskKind || '').trim().toLowerCase() === 'hub_query';
  const sessionToolsEnabled = Boolean(
    !isSocialFastChat &&
      !fromSessionTool &&
      (isAssistantRoom || room?.kind === 'dm' || (room?.kind === 'channel' && role?.id === 'chief'))
  );
  const effectiveSessionToolDefs =
    roomPermissionMode === 'sandbox'
      ? SESSION_TOOL_OPENAI_DEFS.filter((def) => SANDBOX_READONLY_SESSION_TOOLS.has(def?.function?.name))
      : SESSION_TOOL_OPENAI_DEFS;
  const gatewayTools = [
    ...(sessionToolsEnabled ? effectiveSessionToolDefs : []),
    ...(hubReadToolsEnabled ? HUB_READ_TOOL_OPENAI_DEFS : []),
  ];
  const controller = new AbortController();
  activeGatewayControllers.set(messageId, controller);
  activeInProcessStartTimes.set(messageId, Date.now());

  void (async () => {
    let slotAcquired = false;
    try {
      if (controller.signal.aborted) return;
      const current = db.db
        .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
        .get(messageId);
      if (!current || TERMINAL_STATUSES.has(current.status) || current.status === 'cancelling') {
        return;
      }

      const currentMeta = parseJsonSafe(current.meta_json, {});
      const guidedNotes = Array.isArray(currentMeta?.guided_notes) ? currentMeta.guided_notes : [];
      let consumedGuidedCount = guidedNotes.length;
      let steeringFollowupCount = 0;
      const MAX_STEERING_FOLLOWUPS = 3;
      const MAX_TOTAL_ROUNDS = 8;
      const multiQuotePrefix = formatMultiQuoteBlock(replyToSnapshots);
      const baseUserText = multiQuotePrefix ? `${multiQuotePrefix}\n\n${userContent}` : userContent;
      const effectiveContent =
        guidedNotes.length > 0
          ? `${baseUserText}\n（补充上下文：${guidedNotes.map((g) => g.text).join('；')}）`
          : baseUserText;

      // Execute safe write actions & gather real panel snapshots on demand using clean userContent
      let safeWriteResult = null;
      const snapshots = [];
      if (!isSocialFastChat && copilotCtx) {
        const safeWriteSpec =
          roomPermissionMode === 'sandbox' ? null : detectSafeWriteAction(userContent, pageContext);
        if (safeWriteSpec) {
          try {
            safeWriteResult = await executeSafeWriteAction(copilotCtx, safeWriteSpec);
          } catch {
            safeWriteResult = null;
          }
        }
        if (controller.signal.aborted) return;
        const targetViews = inferQueriedPanelViews(userContent, pageContext);
        if (safeWriteResult?.targetView && !targetViews.includes(safeWriteResult.targetView)) {
          targetViews.unshift(safeWriteResult.targetView);
        }
        const resolvedSnapshots = await Promise.all(
          targetViews.slice(0, 4).map(async (v) => {
            const mutatedThisView =
              Array.isArray(safeWriteResult?.mutatedViews) && safeWriteResult.mutatedViews.includes(v);
            if (!mutatedThisView && activePageSnapshot && activePageSnapshot.view === v && activePageSnapshot.summaryText) {
              return activePageSnapshot;
            }
            return extractPageSnapshot(copilotCtx, v).catch(() => null);
          })
        );
        if (controller.signal.aborted) return;
        for (const snap of resolvedSnapshots) {
          if (snap) snapshots.push(snap);
        }
      }
      if (controller.signal.aborted) return;
      const panelCards = snapshots.map((s) => s.panelCard).filter(Boolean);

      const sysLines = [
        `你是 Kuro Hub 中的「${speakerName}」（${role.title || role.name}）。`,
      ];
      const liveSessionMetaText = buildSessionMetadataAwarenessBlock(db, room, role, userContent);
      if (liveSessionMetaText && !String(proactiveBrainText || '').includes('[本角色会话实况')) {
        sysLines.push(liveSessionMetaText);
      }
      if (!isSocialFastChat) {
        sysLines.push(KURO_HUB_SYSTEM_MANIFEST);
      }
      if (role.definition || role.desc) {
        sysLines.push(`职责：${role.definition || role.desc}`);
      }
      if (Array.isArray(coSpeakers) && coSpeakers.length > 1) {
        sysLines.push(
          `[本轮同场协同分工] 本轮由 ${coSpeakers.join('、')} 共同回复，请只从你（${speakerName}）的专业视角给出精炼见解，不要重复其他成员职责或泛泛长篇大论。`
        );
      }
      const boundRoleSkills = Array.isArray(role?.skills)
        ? role.skills.filter((sk) => sk && sk.enabled !== false && (sk.instruction || sk.description || sk.name))
        : [];
      if (boundRoleSkills.length > 0) {
        sysLines.push(
          `[角色已装配技能 Skills — 无需用户手动触发，命中场景时自主遵循]\n${boundRoleSkills
            .slice(0, 10)
            .map(
              (sk, idx) =>
                `${idx + 1}. ${sk.name}${sk.description ? ` — ${sk.description}` : ''}\n   指令：${String(sk.instruction || '').trim()}`
            )
            .join('\n')}`
        );
      }
      sysLines.push(
        '请使用自然、清晰、简洁的中文直接回复用户；不要编造未执行的工具调用或虚构实时指标。'
      );
      if (!isSocialFastChat) {
        sysLines.push(REPLY_MARKDOWN_FORMAT_PROMPT);
      }
      if (dshHandoffEnabled && !(allowHubData && isHubQueryTurn)) {
        sysLines.push(buildSemanticHandoffDirectivePrompt());
      }
      if (allowHubData && !isSocialFastChat) {
        sysLines.push(buildHubReadToolManifestPrompt());
      }
      if (sessionToolsEnabled) {
        if (roomPermissionMode === 'sandbox') {
          sysLines.push(
            '[会话操控工具能力（沙箱只读）] 当前仅开放只读会话查询工具（session_list / session_read），可查询会话和跨会话读取历史，禁止新建、发指令或修改会话。每次读取其他会话后，请在回复中保留工具返回的 [会话名](kuro-session://<roomId>) 链接供用户一键直达。'
          );
        } else {
          sysLines.push(
            '[会话操控工具能力] 你已配备 5 个原生会话管理工具（session_list / session_read / session_create / session_send / session_manage），像 Codex 一样按需自主调用：可查询会话、跨会话按需读取历史、开启新空白会话并派发首条任务、向其他会话发指令、或归档/恢复/收起/取消收起/重命名/置顶/停止会话（不支持永久删除）。每次新建、读取或操作其他会话后，必须在回复中保留工具返回的 [会话名](kuro-session://<roomId>) 链接供用户一键直达。'
          );
        }
      }
      if (roomPermissionMode === 'sandbox') {
        sysLines.push(
          '[执行权限模式：沙箱只读] 用户已手动将当前会话切换为沙箱受限模式，仅可做只读查询与分析，不得执行任何写操作。'
        );
      }
      if (room?.kind === 'channel' && room?.id !== ASSISTANT_ROOM_ID) {
        const gwRoleList = Array.isArray(roles) && roles.length > 0 ? roles : BUILTIN_DSH_ROLES;
        const rawGwMembers = room.memberRoleIds ?? room.member_role_ids;
        const gwAvailableRoles =
          rawGwMembers === null || rawGwMembers === undefined
            ? gwRoleList.filter((r) => r && r.enabled !== false)
            : (() => {
                const mSet = new Set(
                  (Array.isArray(rawGwMembers) ? rawGwMembers : [])
                    .map((id) => String(id || '').trim())
                    .filter(Boolean)
                );
                return gwRoleList.filter((r) => r && r.enabled !== false && mSet.has(r.id));
              })();
        if (gwAvailableRoles.length > 1) {
          const channelMemberNames = gwAvailableRoles.map((r) => r.name || r.id);
          sysLines.push(
            `[群聊真实认知] 本频道当前共有 ${channelMemberNames.length} 位在线成员（${channelMemberNames.join('、')}），全员均在线待命，由群管家按话题分批安排发言。严禁编造“这里只有我在线”“其他人在潜水/离线”等与事实不符的话术！`
          );
          if (isGroupSocialRoute) {
            sysLines.push(
              '当前为多人频道群聊招呼/集体互动，请以你的角色身份用 1~2 句自然简短的话回应即可（不堆砌长文、不编造工具调用）；如你是群管家，简短欢迎并介绍一下在场团队即可。'
            );
          }
        }
      }
      const wantGenUi = !isSocialFastChat && shouldInjectGenUiPrompt(effectiveContent, { panelCards });
      if (wantGenUi) {
        sysLines.push(GEN_UI_SYSTEM_PROMPT);
      }
      if (panelCards.length > 0) {
        sysLines.push(
          '前端会在你的回复下方自动渲染结构化实时状态卡片（panelCards），因此请直接给出 1~3 句简洁精准的结论与建议，无需重复堆砌冗长字段清单。'
        );
      }
      if (safeWriteResult?.actionSummary) {
        sysLines.push(
          `[已完成的安全写操作回执]\n${safeWriteResult.actionSummary}\n请基于该真实操作结果直接向用户确认完成情况。`
        );
      }
      if (snapshots.length > 0) {
        sysLines.push(
          `[当前面板实时数据快照]\n${snapshots
            .map((s) => `- ${s.label || s.view}: ${s.summaryText}`)
            .join('\n')}`
        );
      }
      if (String(proactiveBrainText || '').trim()) {
        sysLines.push(String(proactiveBrainText).trim());
      }
      if (String(quoteAnchorText || '').trim() && !multiQuotePrefix) {
        sysLines.push(String(quoteAnchorText).trim());
      }
      if (String(layer2Text || '').trim()) {
        sysLines.push(String(layer2Text).trim());
      }
      const archivedRecall = buildArchivedHistoryRecallBlock({
        messages: existingMessages,
        explicitDividerId: room?.dividerMsgId ?? room?.divider_msg_id ?? '',
        compactedAfterMsgId,
        roleSummaryText,
        query: userContent,
        maxSegments: 3,
        maxChars: 1800,
      });
      if (
        archivedRecall?.text &&
        !String(layer2Text || '').includes('[按需回溯 · 本房间已折叠/压缩历史') &&
        !String(layer2Text || '').includes('[历史回溯检查]')
      ) {
        sysLines.push(archivedRecall.text);
      }

      // Build recent OpenAI chat history from active segment after last divider / role /compact cut
      const { segment } = getActiveSegmentForCut(
        existingMessages,
        room?.dividerMsgId || '',
        compactedAfterMsgId
      );
      const isMultiRoleChannel = room?.kind === 'channel' && room?.id !== ASSISTANT_ROOM_ID;
      const historyTurns = [];
      for (const m of segment) {
        if (!m || m.id === messageId) continue;
        const mType = m.senderType ?? m.sender_type;
        if (mType === 'divider') continue;
        if (m.status === 'cancelled' || m.status === 'failed' || m.status === 'running') continue;
        if (m.meta?.aiNotConfigured) continue;
        const txt = String(m.content || '').trim();
        if (!txt) continue;
        let turnContent = txt.slice(0, 2000);
        if (mType === 'agent' && isMultiRoleChannel) {
          const mRoleId = String(m.roleId ?? m.role_id ?? '').trim();
          if (mRoleId && mRoleId !== role.id) {
            const peerLabel = String(m.senderName ?? m.sender_name ?? mRoleId).trim() || mRoleId;
            turnContent = `[${peerLabel}]：${turnContent}`;
          }
        }
        historyTurns.push({
          role: mType === 'user' ? 'user' : 'assistant',
          content: turnContent,
        });
      }
      const recentHistory = historyTurns.slice(-10);
      const lastTurn = recentHistory[recentHistory.length - 1];
      if (
        lastTurn &&
        lastTurn.role === 'user' &&
        (lastTurn.content === String(userContent || '').trim() ||
          parseInlineRoutingDirective(lastTurn.content).strippedText.trim() === String(userContent || '').trim())
      ) {
        recentHistory.pop();
      }
      if (snapshots.length === 0 && recentHistory.length === 0 && !isSocialFastChat && promptContext) {
        // Only attach compact room header when no turn history is passed (avoids duplicating history & GenUI prompt)
        const compactRoomHeader = String(promptContext).split('\n\n')[0] || '';
        if (compactRoomHeader) sysLines.push(compactRoomHeader.slice(0, 600));
      }

      const finalUserMessage =
        Array.isArray(imageDataUrls) && imageDataUrls.length > 0
          ? {
              role: 'user',
              content: [
                { type: 'text', text: effectiveContent },
                ...imageDataUrls.map((url) => ({
                  type: 'image_url',
                  image_url: { url },
                })),
              ],
            }
          : { role: 'user', content: effectiveContent };

      const baseSysLines = [...sysLines];
      const baseLlmMessages = [
        { role: 'system', content: baseSysLines.join('\n\n') },
        ...recentHistory,
        finalUserMessage,
      ];

      const disabledGwSet = new Set(getDisabledModelIds(db));
      const baseEffort = VALID_GATEWAY_EFFORTS.has(String(thoughtLevel || '').toLowerCase())
        ? String(thoughtLevel).toLowerCase()
        : isSocialFastChat
          ? 'low'
          : tier === 'fast'
            ? 'low'
            : tier === 'deep'
              ? 'high'
              : 'medium';

      // Build ordered gateway attempt list (up to 3 cross-pool failover attempts)
      const gwAttempts = [];
      const seenAttemptModels = new Set();
      const pushAttempt = (cand) => {
        if (!cand || !cand.model || seenAttemptModels.has(cand.model) || disabledGwSet.has(cand.model)) return;
        seenAttemptModels.add(cand.model);
        const capInfo = getModelCapability(cand.model);
        const rawEff =
          cand.effort !== undefined && cand.effort !== null
            ? String(cand.effort).trim().toLowerCase()
            : baseEffort;
        const effort = capInfo ? clampEffortToModel(rawEff, cand.model) : rawEff;
        gwAttempts.push({
          model: cand.model,
          effort,
          pool: cand.pool || capInfo?.pool || '',
          poolLabel: cand.poolLabel || '',
          isPaidFallback: Boolean(cand.isPaidFallback || capInfo?.isPaidFallback || isPaidApiGatewayModel(cand.model)),
        });
      };

      const gatewayChain = Array.isArray(fallbackChain)
        ? fallbackChain.filter((c) => c && c.transport === 'gateway' && c.model && !disabledGwSet.has(c.model))
        : [];
      if (gatewayChain.length > 0) {
        for (const item of gatewayChain) {
          pushAttempt(item);
          if (gwAttempts.length >= 3) break;
        }
      }
      if (gwAttempts.length === 0) {
        const resolvedPrimary = await resolveGatewayChatModel(
          dsh,
          selectedModel,
          role.defaultModel,
          disabledGwSet,
          { tier, avoidPaidApi: true, gatewayModels }
        );
        pushAttempt({ model: resolvedPrimary, effort: baseEffort });
      }

      let gwCatalogModelIds =
        routerCatalogSets?.availableGatewayIds instanceof Set && routerCatalogSets.availableGatewayIds.size > 0
          ? new Set(routerCatalogSets.availableGatewayIds)
          : null;

      // Always ensure cross-pool non-paid resilience even for pinned/manual models (auto_model = 0)
      if (gwAttempts.length < 3 || !gwCatalogModelIds) {
        let availableSet = null;
        if (Array.isArray(gatewayModels) && gatewayModels.length > 0) {
          const preloadedNames = gatewayModels
            .filter((m) => !(m && typeof m === 'object' && m.blocked))
            .map((m) => (typeof m === 'string' ? m.trim() : String(m?.modelName || m?.id || '').trim()))
            .filter(Boolean);
          if (preloadedNames.length > 0) {
            availableSet = new Set(preloadedNames);
          }
        }
        if (!availableSet && gwCatalogModelIds && gwCatalogModelIds.size > 0) {
          availableSet = new Set(gwCatalogModelIds);
        }
        if (!availableSet && typeof dsh?.listGatewayModels === 'function') {
          try {
            const catalog = await dsh.listGatewayModels({ forceRefresh: false });
            const modelNames = Array.isArray(catalog?.models)
              ? catalog.models
                  .filter((m) => !m?.blocked)
                  .map((m) => String(m?.modelName || m?.id || '').trim())
                  .filter(Boolean)
              : [];
            if (modelNames.length > 0) {
              availableSet = new Set(modelNames);
            }
          } catch {
            // Optional catalog lookup for cross-pool backup
          }
        }
        if (availableSet && availableSet.size > 0) {
          if (!gwCatalogModelIds) {
            gwCatalogModelIds = availableSet;
          }
          if (gwAttempts.length < 3) {
            const primaryPool = gwAttempts[0]?.pool || getModelCapability(gwAttempts[0]?.model)?.pool || '';
            const crossPoolFallbacks = [
              'codex/gpt-6-luna',
              'antigravity/claude-sonnet-5-5',
              'codex/gpt-5.6-luna',
              'antigravity/gemini-4-neon',
              'antigravity/claude-opus-5-5',
            ];
            const orderedBackups = [
              ...crossPoolFallbacks.filter((m) => (getModelCapability(m)?.pool || '') !== primaryPool),
              ...crossPoolFallbacks.filter((m) => (getModelCapability(m)?.pool || '') === primaryPool),
            ];
            for (const backupModel of orderedBackups) {
              if (gwAttempts.length >= 3) break;
              if (!availableSet.has(backupModel) || disabledGwSet.has(backupModel) || isPaidApiGatewayModel(backupModel)) {
                continue;
              }
              if (defaultCircuitBreaker.isCoolingDown(backupModel)?.cooling) continue;
              pushAttempt({ model: backupModel, effort: baseEffort });
            }
          }
        }
      }

      // If primary attempt is already tripped in circuit breaker and a healthy backup exists, promote healthy backup first
      if (gwAttempts.length > 1 && defaultCircuitBreaker.isCoolingDown(gwAttempts[0].model)?.cooling) {
        const healthyIdx = gwAttempts.findIndex((c, idx) => idx > 0 && !defaultCircuitBreaker.isCoolingDown(c.model)?.cooling);
        if (healthyIdx > 0) {
          const [healthyCand] = gwAttempts.splice(healthyIdx, 1);
          gwAttempts.unshift(healthyCand);
        }
      }

      // Evaluate eligibility for Model Self-Awareness & Dynamic Escalation Handoff
      let activeModelHandoff = initialModelHandoff ? { ...initialModelHandoff } : null;
      let escalationCount = activeModelHandoff ? 1 : 0;
      const primaryProbeModel = gwAttempts[0]?.model || selectedModel;
      const selfEscalationEligible = Boolean(
        (isAutoMode || allowSelfEscalation || role?.allowSelfEscalation === true) &&
          !isSocialFastChat &&
          !isChitchat &&
          !activeModelHandoff &&
          primaryProbeModel
      );
      let canSelfEscalate = false;
      if (selfEscalationEligible) {
        const escProbe = resolveEscalationTarget({
          fromModel: primaryProbeModel,
          fromTier: routingMeta?.tier || `L${getModelTierRank(primaryProbeModel)}`,
          targetTier: 'L4',
          roleId: role?.id || '',
          preset: autoRoutingPreset,
          quotaSummary: cachedQuotaSummary,
          availableGatewayIds: gwCatalogModelIds,
          availableDshIds: new Set(),
          disabledIds: disabledGwSet,
          circuitBreaker: defaultCircuitBreaker,
          liveReady: false,
          gatewayAvailable: true,
          hasImages: Array.isArray(imageDataUrls) && imageDataUrls.length > 0,
        });
        canSelfEscalate = Boolean(
          escProbe.canEscalate &&
            escProbe.transport === 'gateway' &&
            escProbe.model &&
            escProbe.model !== primaryProbeModel
        );
      }

      const llmMessages = canSelfEscalate
        ? [
            {
              role: 'system',
              content: [...baseSysLines, MODEL_SELF_ESCALATION_PROTOCOL_PROMPT].join('\n\n'),
            },
            ...recentHistory,
            finalUserMessage,
          ]
        : baseLlmMessages;

      const gwDeltaEmitter = createDeltaEmitter({ roomId, messageId, minIntervalMs: 45 });
      let handoffDeltaEmitter = null;
      let gwRes;
      let usedAttempt = gwAttempts[0];
      const failoverSwitches = [];
      const handoffSwitches = [];
      const sessionToolTraces = [];
      try {
        await acquireGatewayCallSlot(controller.signal);
        slotAcquired = true;

        // For explicit_request single-turn escalation on fixed-model rooms, emit handoff animation right before streaming
        if (activeModelHandoff && activeModelHandoff.trigger === 'explicit_request') {
          const handoffAt = activeModelHandoff.startedAt || nowIso();
          emitAgentChatEvent('message_handoff', {
            roomId,
            messageId,
            modelHandoff: activeModelHandoff,
            modelUsed: usedAttempt?.model || activeModelHandoff.toModel,
            thoughtLevel: usedAttempt?.effort || activeModelHandoff.toEffort,
            at: handoffAt,
          });
          emitAgentChatEvent('message_delta', {
            roomId,
            messageId,
            content: '',
            thinkingText: '',
            resetStream: true,
            modelHandoff: activeModelHandoff,
            modelUsed: usedAttempt?.model || activeModelHandoff.toModel,
            thoughtLevel: usedAttempt?.effort || activeModelHandoff.toEffort,
            at: handoffAt,
          });
        }

        for (let attemptIdx = 0; attemptIdx < gwAttempts.length; attemptIdx++) {
          if (controller.signal.aborted) return;
          const cand = gwAttempts[attemptIdx];
          usedAttempt = cand;
          const isFastFlashModel = /(?:hydrogen|flash|mini|5\.6-luna)/i.test(String(cand.model || ''));
          const isDeepRun =
            !isFastFlashModel && (tier === 'deep' || cand.effort === 'high' || cand.effort === 'xhigh');
          const reqFirstTokenTimeoutMs = isFastFlashModel ? 20000 : isDeepRun ? 55000 : 30000;
          const reqTimeoutMs = isFastFlashModel ? 45000 : isDeepRun ? 120000 : 60000;
          const reqTotalTimeoutMs = isFastFlashModel ? 90000 : isDeepRun ? 180000 : 120000;
          let receivedTextChunk = false;
          try {
            const roundMessages = [...llmMessages];
            let attemptUseTools = gatewayTools.length > 0;
            let retriedWithoutTools = false;
            let cumulativeUsage = null;
            let cumulativeLatencyMs = 0;
            let roundGwRes = null;

            for (
              let toolRound = 0;
              toolRound < Math.min(MAX_TOTAL_ROUNDS, 5 + steeringFollowupCount);
              toolRound++
            ) {
              if (controller.signal.aborted) return;
              const maxRoundsNow = Math.min(MAX_TOTAL_ROUNDS, 5 + steeringFollowupCount);
              const passToolsThisRound = attemptUseTools && toolRound < maxRoundsNow - 1;
              receivedTextChunk = false;
              const activeSentinels = [];
              if (canSelfEscalate && toolRound === 0) activeSentinels.push(MODEL_ESCALATE_OPEN_TAG);
              if (dshHandoffEnabled) activeSentinels.push(SEMANTIC_DSH_HANDOFF_SENTINEL);
              const prefixFilter =
                activeSentinels.length > 0
                  ? createEscalationPrefixFilter({
                      sentinels: activeSentinels,
                      onContent: (fullContent) => {
                        receivedTextChunk = true;
                        gwDeltaEmitter.push({ content: fullContent });
                      },
                      onReasoning: (fullReasoning) => {
                        gwDeltaEmitter.push({ thinkingText: fullReasoning });
                      },
                    })
                  : null;

              let stepRes;
              try {
                stepRes = await dsh.chatCompletionViaGateway({
                  model: cand.model,
                  messages: roundMessages,
                  temperature: 0.4,
                  reasoningEffort: cand.effort,
                  maxTokens: tier === 'deep' ? 6144 : 3072,
                  ...(passToolsThisRound
                    ? { tools: gatewayTools, toolChoice: 'auto' }
                    : {}),
                  firstTokenTimeoutMs: reqFirstTokenTimeoutMs,
                  timeoutMs: reqTimeoutMs,
                  totalTimeoutMs: reqTotalTimeoutMs,
                  signal: controller.signal,
                  onDelta: ({ delta, content: partialContent, reasoning }) => {
                    if (controller.signal.aborted) return;
                    if (prefixFilter) {
                      if (typeof delta === 'string' && delta.length > 0) {
                        prefixFilter.pushChunk(delta, {
                          reasoning: typeof reasoning === 'string' ? reasoning : '',
                        });
                      } else if (typeof partialContent === 'string' && partialContent.length > 0) {
                        prefixFilter.pushCumulative(partialContent, {
                          reasoning: typeof reasoning === 'string' ? reasoning : '',
                        });
                      } else if (typeof reasoning === 'string' && reasoning) {
                        prefixFilter.pushChunk('', { reasoning });
                      }
                      return;
                    }
                    if (typeof partialContent === 'string' && partialContent.length > 0) {
                      receivedTextChunk = true;
                      if (activeModelHandoff && activeModelHandoff.stage === 'transferring') {
                        activeModelHandoff.stage = 'completed';
                        activeModelHandoff.completedAt = nowIso();
                      }
                    }
                    gwDeltaEmitter.push({
                      ...(typeof partialContent === 'string' ? { content: partialContent } : {}),
                      ...(typeof reasoning === 'string' && reasoning ? { thinkingText: reasoning } : {}),
                    });
                  },
                });
              } catch (roundErr) {
                if (controller.signal.aborted) return;
                const roundStatus = Number(roundErr?.statusCode || roundErr?.status || 0);
                if (
                  passToolsThisRound &&
                  !retriedWithoutTools &&
                  !receivedTextChunk &&
                  roundStatus === 400
                ) {
                  attemptUseTools = false;
                  retriedWithoutTools = true;
                  toolRound -= 1;
                  continue;
                }
                throw roundErr;
              }

              if (prefixFilter) {
                prefixFilter.flush();
              }
              cumulativeLatencyMs += Number(stepRes?.latencyMs || 0);
              cumulativeUsage = mergeGatewayUsageTotals(
                cumulativeUsage,
                stepRes?.usage,
                stepRes?.model || cand.model
              );

              const toolCalls = Array.isArray(stepRes?.toolCalls)
                ? stepRes.toolCalls.filter((tc) => tc && (tc.function?.name || tc.name))
                : [];
              if (passToolsThisRound && toolCalls.length > 0) {
                roundMessages.push({
                  role: 'assistant',
                  content: typeof stepRes.content === 'string' ? stepRes.content : '',
                  tool_calls: toolCalls,
                });

                for (const tc of toolCalls) {
                  if (controller.signal.aborted) return;
                  const fnName = String(tc?.function?.name || tc?.name || '').trim();
                  const rawArgs = tc?.function?.arguments;
                  let parsedArgs = {};
                  if (typeof rawArgs === 'string' && rawArgs.trim()) {
                    try {
                      const p = JSON.parse(rawArgs);
                      if (p && typeof p === 'object') parsedArgs = p;
                    } catch {
                      parsedArgs = {};
                    }
                  } else if (rawArgs && typeof rawArgs === 'object') {
                    parsedArgs = rawArgs;
                  }

                  const traceAt = nowIso();
                  let toolRes;
                  let traceEntry;
                  if (isHubReadToolName(fnName)) {
                    const toolStartedAt = Date.now();
                    toolRes = hubReadToolsEnabled
                      ? await executeHubReadTool(fnName, parsedArgs, {
                          db,
                          copilotCtx,
                          roleId: role?.id || 'chief',
                        })
                      : {
                          ok: false,
                          error: `权限不足：当前上下文未启用 Kuro Hub 只读工具 (${fnName})。`,
                        };
                    const elapsedMs = Math.max(0, Date.now() - toolStartedAt);
                    const toolLabel = getHubReadToolLabel(fnName);
                    traceEntry = {
                      id: generateId('tr'),
                      tool: fnName,
                      name: toolLabel,
                      status: toolRes?.ok ? 'ok' : 'error',
                      elapsedMs,
                      output: toolRes?.ok
                        ? `${toolLabel}：${String(toolRes.summary || '查询完成')}（${elapsedMs}ms）`
                        : `${toolLabel} 失败：${String(toolRes?.error || '未知错误').slice(0, 140)}（${elapsedMs}ms）`,
                      at: traceAt,
                    };
                  } else {
                    toolRes =
                      roomPermissionMode === 'sandbox' && !SANDBOX_READONLY_SESSION_TOOLS.has(fnName)
                        ? {
                            ok: false,
                            error: '当前会话处于沙箱只读模式，仅允许调用 session_list / session_read 只读工具。',
                          }
                        : await executeSessionTool({
                            db,
                            dsh,
                            callerRoom: room,
                            callerRole: role,
                            toolName: fnName,
                            args: parsedArgs,
                            emitEvent: emitAgentChatEvent,
                            dispatchMessage: (p) =>
                              dispatchSessionMessageFromTool({ db, dsh, copilotCtx, ...p }),
                            stopRoom: (rid) => stopRoomInFlightTasks(db, dsh, rid),
                          });
                    traceEntry = {
                      id: generateId('tr'),
                      tool: fnName || 'session_tool',
                      name: fnName || 'session_tool',
                      status: toolRes?.ok ? 'ok' : 'error',
                      output: formatSessionToolTraceSummary(fnName, parsedArgs, toolRes),
                      at: traceAt,
                    };
                  }
                  sessionToolTraces.push(traceEntry);

                  try {
                    const curRow = db.db
                      .prepare('SELECT status, traces_json FROM agent_chat_messages WHERE id = ?')
                      .get(messageId);
                    if (
                      curRow &&
                      !TERMINAL_STATUSES.has(curRow.status) &&
                      curRow.status !== 'cancelling'
                    ) {
                      const prevTraces = parseJsonSafe(curRow.traces_json, []);
                      db.db
                        .prepare(
                          'UPDATE agent_chat_messages SET traces_json = ?, updated_at = ? WHERE id = ?'
                        )
                        .run(
                          JSON.stringify([...(Array.isArray(prevTraces) ? prevTraces : []), traceEntry]),
                          traceAt,
                          messageId
                        );
                      emitAgentChatEvent('message_updated', {
                        roomId,
                        messageId,
                        status: curRow.status,
                        at: traceAt,
                      });
                    }
                  } catch {
                    // Non-fatal interim trace persistence
                  }

                  roundMessages.push({
                    role: 'tool',
                    tool_call_id: String(tc?.id || generateId('tc')),
                    name: fnName,
                    content: JSON.stringify(toolRes),
                  });
                }

                // Check for mid-flight steering notes that arrived during tool execution
                const freshToolRow = db.db
                  .prepare('SELECT status, meta_json FROM agent_chat_messages WHERE id = ?')
                  .get(messageId);
                if (
                  !freshToolRow ||
                  TERMINAL_STATUSES.has(freshToolRow.status) ||
                  freshToolRow.status === 'cancelling'
                ) {
                  return;
                }
                const freshToolMeta = parseJsonSafe(freshToolRow.meta_json, {});
                const latestToolGuided = Array.isArray(freshToolMeta?.guided_notes)
                  ? freshToolMeta.guided_notes
                  : [];
                if (latestToolGuided.length > consumedGuidedCount) {
                  const newNotes = latestToolGuided.slice(consumedGuidedCount);
                  consumedGuidedCount = latestToolGuided.length;
                  const steerAt = nowIso();
                  const nextSteering = {
                    active: true,
                    applied: false,
                    phase: 'incorporating',
                    count: latestToolGuided.length,
                    latestText: String(newNotes[newNotes.length - 1]?.text || '')
                      .replace(/\s+/g, ' ')
                      .trim()
                      .slice(0, 140),
                    latestUserMsgId: newNotes[newNotes.length - 1]?.userMsgId || '',
                    updatedAt: steerAt,
                  };
                  const updatedToolMeta = {
                    ...freshToolMeta,
                    steering: nextSteering,
                    liveStage: '正在吸收你的新引导并调整回答…',
                  };
                  db.db
                    .prepare('UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?')
                    .run(JSON.stringify(updatedToolMeta), steerAt, messageId);
                  emitAgentChatEvent('message_updated', {
                    roomId,
                    messageId,
                    status: 'running',
                    steering: nextSteering,
                    at: steerAt,
                  });
                  roundMessages.push({
                    role: 'user',
                    content: `[用户在你执行工具期间追加了以下新引导，请结合上述工具结果一并吸收并统一给出完整最终答复（同时覆盖原问题与最新引导，简洁自然，不要机械复述）]\n${newNotes
                      .map((n, i) => `${i + 1}. ${n.text}`)
                      .join('\n')}`,
                  });
                }

                receivedTextChunk = false;
                continue;
              }

              // Check for mid-flight steering notes that arrived during this streaming round
              const freshRow = db.db
                .prepare('SELECT status, meta_json FROM agent_chat_messages WHERE id = ?')
                .get(messageId);
              if (
                !freshRow ||
                TERMINAL_STATUSES.has(freshRow.status) ||
                freshRow.status === 'cancelling'
              ) {
                return;
              }
              const freshMeta = parseJsonSafe(freshRow.meta_json, {});
              const latestGuided = Array.isArray(freshMeta?.guided_notes)
                ? freshMeta.guided_notes
                : [];
              if (
                latestGuided.length > consumedGuidedCount &&
                steeringFollowupCount < MAX_STEERING_FOLLOWUPS &&
                toolRound + 1 < MAX_TOTAL_ROUNDS
              ) {
                const newNotes = latestGuided.slice(consumedGuidedCount);
                consumedGuidedCount = latestGuided.length;
                steeringFollowupCount += 1;
                const steerAt = nowIso();
                const nextSteering = {
                  active: true,
                  applied: false,
                  phase: 'incorporating',
                  count: latestGuided.length,
                  latestText: String(newNotes[newNotes.length - 1]?.text || '')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 140),
                  latestUserMsgId: newNotes[newNotes.length - 1]?.userMsgId || '',
                  updatedAt: steerAt,
                };
                const updatedFreshMeta = {
                  ...freshMeta,
                  steering: nextSteering,
                  liveStage: '正在吸收你的新引导并调整回答…',
                };
                db.db
                  .prepare('UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?')
                  .run(JSON.stringify(updatedFreshMeta), steerAt, messageId);
                gwDeltaEmitter.reset();
                emitAgentChatEvent('message_delta', {
                  roomId,
                  messageId,
                  content: '',
                  thinkingText: '',
                  resetStream: true,
                  steering: nextSteering,
                  at: steerAt,
                });
                emitAgentChatEvent('message_updated', {
                  roomId,
                  messageId,
                  status: 'running',
                  steering: nextSteering,
                  at: steerAt,
                });
                roundMessages.push(
                  {
                    role: 'assistant',
                    content: String(stepRes?.content || '').trim() || '（前序初步思考）',
                  },
                  {
                    role: 'user',
                    content: `[用户在你思考/作答期间追加了以下新引导，请直接吸收并统一给出完整最终答复（同时覆盖原问题与最新引导，简洁自然，不要机械复述）]\n${newNotes
                      .map((n, i) => `${i + 1}. ${n.text}`)
                      .join('\n')}`,
                  }
                );
                receivedTextChunk = false;
                continue;
              }

              roundGwRes = {
                ...stepRes,
                latencyMs: cumulativeLatencyMs || Number(stepRes?.latencyMs || 0),
                usage: cumulativeUsage || stepRes?.usage || null,
              };
              break;
            }

            if (!roundGwRes) {
              throw new Error('模型工具调用循环未产出最终回复');
            }
            gwRes = roundGwRes;
            defaultCircuitBreaker.recordSuccess(cand.model);
            break;
          } catch (attemptErr) {
            if (controller.signal.aborted) {
              return;
            }
            const statusCode = Number(attemptErr?.statusCode || attemptErr?.status || 0);
            const errMsg = String(attemptErr?.message || attemptErr || 'gateway error');
            defaultCircuitBreaker.recordFailure(cand.model, { statusCode, reason: errMsg });

            const canRetryNext =
              !receivedTextChunk &&
              attemptIdx + 1 < gwAttempts.length &&
              statusCode !== 401 &&
              statusCode !== 403;
            if (!canRetryNext) {
              throw attemptErr;
            }
            const midRow = db.db
              .prepare('SELECT status FROM agent_chat_messages WHERE id = ?')
              .get(messageId);
            if (!midRow || TERMINAL_STATUSES.has(midRow.status) || midRow.status === 'cancelling') {
              return;
            }
            const nextCand = gwAttempts[attemptIdx + 1];
            failoverSwitches.push({
              fromModel: cand.model,
              fromThought: cand.effort,
              toModel: nextCand.model,
              toThought: nextCand.effort,
              reason: `熔断自动切流：${cand.model} 失败 (${statusCode || 'err'}: ${errMsg.slice(0, 80)}) → 切至 ${nextCand.model}`,
              at: nowIso(),
            });
          }
        }

        // Mid-thinking self-escalation interception: strictly max 1 escalation per turn, strictly upward
        if (
          !controller.signal.aborted &&
          gwRes &&
          canSelfEscalate &&
          escalationCount < 1 &&
          sessionToolTraces.length === 0
        ) {
          const escParsed = parseModelEscalationDirective(gwRes.content);
          if (escParsed.detected) {
            const fromModelActual = usedAttempt?.model || gwRes.model || selectedModel;
            const fromRank = getModelTierRank(fromModelActual);
            const fromEffortActual = usedAttempt?.effort || baseEffort;
            const escTarget = resolveEscalationTarget({
              fromModel: fromModelActual,
              fromTier: routingMeta?.tier || `L${fromRank}`,
              targetTier: escParsed.targetTier || 'L4',
              roleId: role?.id || '',
              preset: autoRoutingPreset,
              quotaSummary: cachedQuotaSummary,
              availableGatewayIds: gwCatalogModelIds,
              availableDshIds: new Set(),
              disabledIds: disabledGwSet,
              circuitBreaker: defaultCircuitBreaker,
              liveReady: false,
              gatewayAvailable: true,
              hasImages: Array.isArray(imageDataUrls) && imageDataUrls.length > 0,
            });

            if (
              escTarget.canEscalate &&
              escTarget.model &&
              escTarget.model !== fromModelActual &&
              getModelTierRank(escTarget.model) > fromRank
            ) {
              escalationCount += 1;
              gwDeltaEmitter.stop();

              const handoffStartedAt = nowIso();
              const handoffReason = String(
                escParsed.reason || '当前问题需要更深度推理与全局研判，交由高阶模型接棒'
              ).slice(0, 120);
              const handoffSummary = String(escParsed.summary || '').slice(0, 240);
              const targetEffort = escTarget.effort || 'high';
              activeModelHandoff = {
                stage: 'transferring',
                trigger: 'self_escalation',
                fromModel: fromModelActual,
                fromEffort: fromEffortActual,
                fromTier: routingMeta?.tier || `L${fromRank}`,
                toModel: escTarget.model,
                toEffort: targetEffort,
                toTier: escTarget.tier || 'L4',
                reason: handoffReason,
                summary: handoffSummary,
                startedAt: handoffStartedAt,
                completedAt: '',
              };

              const handoffSwitchEntry = {
                fromModel: fromModelActual,
                fromThought: fromEffortActual,
                toModel: escTarget.model,
                toThought: targetEffort,
                reason: `模型自知升级交接：${handoffReason}`,
                at: handoffStartedAt,
              };
              handoffSwitches.push(handoffSwitchEntry);

              // Immediately persist transferring handoff state in SQLite so page refresh sees it
              const midRow = db.db
                .prepare('SELECT status, meta_json FROM agent_chat_messages WHERE id = ?')
                .get(messageId);
              if (!midRow || TERMINAL_STATUSES.has(midRow.status) || midRow.status === 'cancelling') {
                return;
              }
              const midMeta = parseJsonSafe(midRow.meta_json, {});
              const midPrevSwitches = Array.isArray(midMeta?.modelSwitches) ? midMeta.modelSwitches : [];
              const midNextMeta = {
                ...midMeta,
                modelHandoff: activeModelHandoff,
                modelUsed: escTarget.model,
                thoughtLevel: targetEffort,
                modelSwitches: [...midPrevSwitches, ...failoverSwitches, handoffSwitchEntry],
              };
              db.db
                .prepare('UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?')
                .run(JSON.stringify(midNextMeta), handoffStartedAt, messageId);

              // Immediately emit SSE handoff & resetStream events for smooth frontend handoff animation
              emitAgentChatEvent('message_handoff', {
                roomId,
                messageId,
                modelHandoff: activeModelHandoff,
                modelUsed: escTarget.model,
                thoughtLevel: targetEffort,
                at: handoffStartedAt,
              });
              emitAgentChatEvent('message_delta', {
                roomId,
                messageId,
                content: '',
                thinkingText: '',
                resetStream: true,
                modelHandoff: activeModelHandoff,
                modelUsed: escTarget.model,
                thoughtLevel: targetEffort,
                at: handoffStartedAt,
              });

              // Build clean handoff messages WITHOUT self-escalation protocol (prevents any loop)
              const handoffNoteLines = [
                '[模型升级交接上下文]',
                `前序模型 ${fromModelActual} 在初步研判后确认本任务超出其能力边界，已将本轮作答正式交接给你（${escTarget.model}）。`,
                `交接原因：${handoffReason}`,
              ];
              if (handoffSummary) {
                handoffNoteLines.push(`前序已梳理线索与约束：${handoffSummary}`);
              }
              handoffNoteLines.push(
                '请直接围绕用户原始问题给出深度、严谨、完整的高质量回答；不要提及内部交接协议或任何 [[MODEL_ESCALATE]] 标记。'
              );
              const handoffMessages = [
                {
                  role: 'system',
                  content: [...baseSysLines, handoffNoteLines.join('\n')].join('\n\n'),
                },
                ...recentHistory,
                finalUserMessage,
              ];

              handoffDeltaEmitter = createDeltaEmitter({ roomId, messageId, minIntervalMs: 45 });
              const handoffRes = await dsh.chatCompletionViaGateway({
                model: escTarget.model,
                messages: handoffMessages,
                temperature: 0.4,
                reasoningEffort: targetEffort,
                maxTokens: 6144,
                firstTokenTimeoutMs: 55000,
                timeoutMs: 120000,
                totalTimeoutMs: 180000,
                signal: controller.signal,
                onDelta: ({ content: partialContent, reasoning }) => {
                  if (controller.signal.aborted) return;
                  if (
                    activeModelHandoff &&
                    activeModelHandoff.stage === 'transferring' &&
                    ((typeof partialContent === 'string' && partialContent.length > 0) ||
                      (typeof reasoning === 'string' && reasoning.length > 0))
                  ) {
                    activeModelHandoff.stage = 'completed';
                    activeModelHandoff.completedAt = nowIso();
                  }
                  const safePartial =
                    typeof partialContent === 'string' ? stripModelEscalationTags(partialContent) : undefined;
                  handoffDeltaEmitter.push({
                    ...(safePartial !== undefined ? { content: safePartial } : {}),
                    ...(typeof reasoning === 'string' && reasoning ? { thinkingText: reasoning } : {}),
                  });
                },
              });
              defaultCircuitBreaker.recordSuccess(escTarget.model);
              if (activeModelHandoff && activeModelHandoff.stage !== 'completed') {
                activeModelHandoff.stage = 'completed';
                activeModelHandoff.completedAt = nowIso();
              }

              const prevLatency = Number(gwRes.latencyMs || 0);
              const nextLatency = Number(handoffRes.latencyMs || 0);
              const prevUsage = gwRes.usage && typeof gwRes.usage === 'object' ? gwRes.usage : null;
              const hUsage = handoffRes.usage && typeof handoffRes.usage === 'object' ? handoffRes.usage : null;
              const combinedUsage =
                hUsage || prevUsage
                  ? {
                      ...(hUsage || prevUsage),
                      prompt_tokens: Number(prevUsage?.prompt_tokens || 0) + Number(hUsage?.prompt_tokens || 0),
                      completion_tokens:
                        Number(prevUsage?.completion_tokens || 0) + Number(hUsage?.completion_tokens || 0),
                      total_tokens: Number(prevUsage?.total_tokens || 0) + Number(hUsage?.total_tokens || 0),
                      inputTokens: Number(prevUsage?.inputTokens || 0) + Number(hUsage?.inputTokens || 0),
                      outputTokens: Number(prevUsage?.outputTokens || 0) + Number(hUsage?.outputTokens || 0),
                      totalTokens: Number(prevUsage?.totalTokens || 0) + Number(hUsage?.totalTokens || 0),
                      model: handoffRes.model || escTarget.model,
                    }
                  : null;

              gwRes = {
                ...handoffRes,
                model: handoffRes.model || escTarget.model,
                latencyMs: prevLatency + nextLatency,
                usage: combinedUsage || handoffRes.usage,
              };
              usedAttempt = {
                model: escTarget.model,
                effort: targetEffort,
                pool: escTarget.pool,
                poolLabel: escTarget.poolLabel,
                isPaidFallback: Boolean(escTarget.isPaidFallback),
              };
            } else if (!escParsed.strippedContent) {
              // No higher model available right now: re-run cleanly without escalation protocol so user gets a real answer
              gwDeltaEmitter.stop();
              handoffDeltaEmitter = createDeltaEmitter({ roomId, messageId, minIntervalMs: 45 });
              const directRetryRes = await dsh.chatCompletionViaGateway({
                model: fromModelActual,
                messages: baseLlmMessages,
                temperature: 0.4,
                reasoningEffort: clampEffortToModel('high', fromModelActual) || fromEffortActual,
                maxTokens: 6144,
                firstTokenTimeoutMs: 55000,
                timeoutMs: 120000,
                totalTimeoutMs: 180000,
                signal: controller.signal,
                onDelta: ({ content: partialContent, reasoning }) => {
                  if (controller.signal.aborted) return;
                  handoffDeltaEmitter.push({
                    ...(typeof partialContent === 'string' ? { content: partialContent } : {}),
                    ...(typeof reasoning === 'string' && reasoning ? { thinkingText: reasoning } : {}),
                  });
                },
              });
              gwRes = directRetryRes;
            }
          }
        }
      } finally {
        gwDeltaEmitter.stop();
        handoffDeltaEmitter?.stop?.();
        if (slotAcquired) {
          slotAcquired = false;
          releaseGatewayCallSlot();
        }
      }
      if (controller.signal.aborted || !gwRes) return;
      const gwReasoningEffort = usedAttempt?.effort ?? baseEffort;
      if (activeModelHandoff && activeModelHandoff.stage !== 'completed') {
        activeModelHandoff.stage = 'completed';
        activeModelHandoff.completedAt = nowIso();
      }

      const latest = db.db
        .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
        .get(messageId);
      if (!latest || TERMINAL_STATUSES.has(latest.status) || latest.status === 'cancelling') {
        return;
      }

      const ts = nowIso();
      const latestMeta = parseJsonSafe(latest.meta_json, {});
      const existingTraces = parseJsonSafe(latest.traces_json, []);

      // Rule B: Missing-tool dead-end detection -> automatic seamless handoff to DSH 12 (max 1 per message)
      const liveReadyForHandoff = Boolean(dsh?.isLiveReady?.());
      const alreadyHandedOffToDsh = Boolean(latestMeta?.dshHandoff?.triggered);
      const deadEnd =
        liveReadyForHandoff && !alreadyHandedOffToDsh
          ? detectMissingToolDeadEnd(gwRes.content, { userPrompt: effectiveContent })
          : { needed: false, trigger: '', reason: '', strippedText: gwRes.content };

      if (deadEnd.needed) {
        const fromGwModel = gwRes.model || usedAttempt?.model || selectedModel || '';
        const dshRouteCandidate = routeModelRequest({
          text: effectiveContent,
          roleId: role?.id || '',
          hasImages: Array.isArray(imageDataUrls) && imageDataUrls.length > 0,
          preset: autoRoutingPreset,
          quotaSummary: cachedQuotaSummary,
          availableGatewayIds: new Set(),
          availableDshIds: routerCatalogSets?.availableDshIds || null,
          disabledIds: disabledGwSet,
          circuitBreaker: defaultCircuitBreaker,
          liveReady: true,
          gatewayAvailable: false,
          semanticDecision: {
            ...(semanticDecision && typeof semanticDecision === 'object' ? semanticDecision : {}),
            source: 'llm',
            executionTarget: 'dsh_agent',
            taskKind:
              semanticDecision?.taskKind && !['chitchat', 'concept_qa', 'writing'].includes(semanticDecision.taskKind)
                ? semanticDecision.taskKind
                : 'debug_ops',
            modelTier: 'L3',
            minTier: 'L3',
            intent: semanticDecision?.intent === 'coding_ui' ? 'coding_ui' : 'debug_ops',
            reason: deadEnd.reason || '直通缺工具自动切回 DSH 12',
          },
        });
        let dshModel = dshRouteCandidate?.model || '';
        let dshThoughtLevel = dshRouteCandidate?.effort || 'high';
        let dshScheduledEffort = dshThoughtLevel;
        if (!dshModel && typeof dsh?.resolveAcpModel === 'function') {
          try {
            dshModel = await dsh.resolveAcpModel({
              roleDefaultModel: role?.defaultModel || DEFAULT_ACP_MODEL,
              desiredEffort: 'high',
              disabledModelIds: disabledGwSet,
              models: catalogModels,
            });
          } catch {
            dshModel = '';
          }
        }
        if (!dshModel) {
          dshModel =
            role?.defaultModel && !disabledGwSet.has(role.defaultModel)
              ? role.defaultModel
              : DEFAULT_ACP_MODEL;
        }
        const dshResolved = resolveDshSchedulableModelAndEffort({
          modelId: dshModel,
          effort: dshThoughtLevel || 'high',
          models: catalogModels,
          disabledModelIds: disabledGwSet,
        });
        if (dshResolved?.model) {
          dshModel = dshResolved.model;
          dshScheduledEffort = dshResolved.effort ?? null;
          if (dshScheduledEffort === null && extractModelEffortSuffix(dshResolved.model)) {
            dshThoughtLevel = extractModelEffortSuffix(dshResolved.model);
          }
        }
        const dshExecMode =
          configuredExecMode === 'dsh_acp' || isAcpModelId(dshModel) ? 'dsh_acp' : 'dsh_role';
        const dshHandoffMeta = {
          triggered: true,
          trigger: deadEnd.trigger || 'refusal_pattern',
          reason: deadEnd.reason || '检测到任务需要外部工具能力，已自动切换至 DSH 12 执行',
          fromModel: fromGwModel,
          toModel: dshModel,
          at: ts,
        };
        const handoffTrace = {
          id: generateId('tr'),
          tool: 'dsh_handoff',
          name: 'dsh_handoff',
          status: 'ok',
          output: '检测到任务需要访问仓库/日志或外部工具，已自动切换至 DSH 12 执行',
          at: ts,
        };
        const transitionTraces = [...existingTraces, handoffTrace];
        const transitionContent = '检测到任务需要访问仓库/日志或外部工具，已自动切换至 DSH 12 执行…';
        const baseRoutingMetaForHandoff =
          (latestMeta?.routingMeta && typeof latestMeta.routingMeta === 'object' ? latestMeta.routingMeta : null) ||
          (routingMeta && typeof routingMeta === 'object' ? routingMeta : null) ||
          {};
        const handoffMeta = {
          ...latestMeta,
          mode: 'live',
          executionMode: dshExecMode,
          modelUsed: dshModel,
          ...(dshExecMode === 'dsh_acp' ? { acpModel: dshModel } : {}),
          thoughtLevel: dshThoughtLevel,
          dshHandoff: dshHandoffMeta,
          routingMeta: {
            ...baseRoutingMetaForHandoff,
            tier: dshRouteCandidate?.routingMeta?.tier || 'L3',
            transport: dshExecMode,
            dshHandoff: true,
          },
        };

        db.db
          .prepare(`
            UPDATE agent_chat_messages
            SET status = 'running', content = ?, traces_json = ?, meta_json = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(transitionContent, JSON.stringify(transitionTraces), JSON.stringify(handoffMeta), ts, messageId);

        emitAgentChatEvent('message_handoff', {
          roomId,
          messageId,
          dshHandoff: dshHandoffMeta,
          modelUsed: dshModel,
          thoughtLevel: dshThoughtLevel,
          at: ts,
        });
        emitAgentChatEvent('message_delta', {
          roomId,
          messageId,
          content: transitionContent,
          thinkingText: '',
          resetStream: true,
          dshHandoff: dshHandoffMeta,
          modelUsed: dshModel,
          thoughtLevel: dshThoughtLevel,
          at: ts,
        });
        emitAgentChatEvent('message_updated', {
          roomId,
          messageId,
          status: 'running',
          at: ts,
        });

        try {
          const dshHandoffPromptContext = [promptContext, DSH_ACTIONABLE_EXECUTION_DIRECTIVE]
            .filter(Boolean)
            .join('\n\n');
          const nonAcpHandoffSandboxPrefix = roomPermissionMode === 'sandbox' ? SANDBOX_PROMPT_PREFIX : '';
          let spec;
          if (dshExecMode === 'dsh_acp') {
            spec = buildAcpTaskSpec({
              role,
              promptContext: dshHandoffPromptContext,
              userContent: effectiveContent,
              acpModelId: dshModel,
              ttl: 900,
              effort: dshScheduledEffort,
              permissionMode: roomPermissionMode,
            });
          } else if (useTeam) {
            spec = {
              role: 'chief',
              team: true,
              ...(reviewMode === 'egm' ? { review_mode: 'egm' } : {}),
              prompt: `${nonAcpHandoffSandboxPrefix}${buildTailPreservingPrompt(
                dshHandoffPromptContext,
                `[当前指令]\n${effectiveContent}`,
                12000 - nonAcpHandoffSandboxPrefix.length
              )}`,
            };
          } else if (role?.id === 'chief' && room?.dshConversationId && !isConcurrent) {
            spec = {
              role: 'chief',
              conversation: room.dshConversationId,
              prompt: `${nonAcpHandoffSandboxPrefix}${buildTailPreservingPrompt(
                dshHandoffPromptContext,
                `[当前指令]\n${effectiveContent}`,
                12000 - nonAcpHandoffSandboxPrefix.length
              )}`,
            };
          } else {
            spec = {
              role: role?.id || 'developer',
              prompt: `${nonAcpHandoffSandboxPrefix}${buildTailPreservingPrompt(
                dshHandoffPromptContext,
                `[当前指令]\n${effectiveContent}`,
                12000 - nonAcpHandoffSandboxPrefix.length
              )}`,
              ttl: 900,
            };
          }
          const created = await dsh.createTask(spec);
          const handoffTaskId = String(created?.id || '');
          const queuedAt = nowIso();
          const queuedMeta = {
            ...handoffMeta,
            dshHandoff: { ...dshHandoffMeta, dshTaskId: handoffTaskId },
          };
          db.db
            .prepare(`
              UPDATE agent_chat_messages
              SET status = 'queued', dsh_task_id = ?, meta_json = ?, updated_at = ?
              WHERE id = ?
            `)
            .run(handoffTaskId, JSON.stringify(queuedMeta), queuedAt, messageId);
          emitAgentChatEvent('message_updated', {
            roomId,
            messageId,
            status: 'queued',
            dshTaskId: handoffTaskId,
            at: queuedAt,
          });
          emitAgentChatEvent('rooms_changed', { roomId, action: 'message_handoff', at: queuedAt });
          if (handoffTaskId) {
            scheduleLiveDshSyncPump(db, dsh, { immediate: true });
          }
        } catch (handoffErr) {
          const failAt = nowIso();
          const failMsg = `自动切换至 DSH 12 执行失败：${handoffErr?.message || '未知错误'}`;
          const failedMeta = {
            ...handoffMeta,
            error: failMsg,
            dshHandoff: { ...dshHandoffMeta, error: String(handoffErr?.message || 'unknown error') },
          };
          db.db
            .prepare(`
              UPDATE agent_chat_messages
              SET status = 'failed', dsh_task_id = '', content = ?, traces_json = ?, meta_json = ?, updated_at = ?
              WHERE id = ?
            `)
            .run(
              failMsg,
              JSON.stringify([
                ...transitionTraces,
                { id: generateId('tr'), tool: 'dsh_handoff_error', output: failMsg, at: failAt },
              ]),
              JSON.stringify(failedMeta),
              failAt,
              messageId
            );
          emitAgentChatEvent('message_updated', {
            roomId,
            messageId,
            status: 'failed',
            at: failAt,
          });
        }
        return;
      }
      const snapshotTraces = snapshots.map((snap) => ({
        id: generateId('tr'),
        tool: 'mcp_read_snapshot',
        name: 'mcp_read_snapshot',
        status: 'ok',
        output: `[${snap.label || snap.view}] ${snap.summaryText}`,
        at: ts,
      }));
      const recallTraces =
        archivedRecall?.hasArchived
          ? [
              {
                id: generateId('tr'),
                tool: 'recall_cleared_history',
                name: 'recall_cleared_history',
                status: 'ok',
                output: `按需回溯本房间 ${archivedRecall.segmentCount} 段已折叠/压缩历史（共 ${archivedRecall.messageCount} 条消息）`,
                at: ts,
              },
            ]
          : [];
      const failoverTraces = failoverSwitches.map((sw) => ({
        id: generateId('tr'),
        tool: 'model_switch',
        output: `model_switch: ${sw.fromModel} (${sw.fromThought || '-'}) → ${sw.toModel} (${sw.toThought || '-'}) · ${sw.reason}`,
        at: sw.at,
      }));
      const alreadyHasHandoffTrace = existingTraces.some((tr) => tr?.tool === 'model_handoff');
      const handoffTraces =
        activeModelHandoff && !alreadyHasHandoffTrace
          ? [
              {
                id: generateId('tr'),
                tool: 'model_handoff',
                name: 'model_handoff',
                status: 'ok',
                output: `model_handoff (${activeModelHandoff.trigger}): ${activeModelHandoff.fromModel} (${activeModelHandoff.fromEffort || '-'}) → ${activeModelHandoff.toModel} (${activeModelHandoff.toEffort || '-'}) · ${activeModelHandoff.reason}`,
                at: activeModelHandoff.startedAt || ts,
              },
            ]
          : [];
      const safeWriteTraces = safeWriteResult?.trace ? [safeWriteResult.trace] : [];
      const existingTraceIds = new Set(
        (Array.isArray(existingTraces) ? existingTraces : []).map((tr) => tr?.id).filter(Boolean)
      );
      const remainingSessionToolTraces = sessionToolTraces.filter(
        (tr) => !existingTraceIds.has(tr.id)
      );
      const mutatedViews = Array.isArray(safeWriteResult?.mutatedViews)
        ? safeWriteResult.mutatedViews
        : [];
      const suppressGatewayChatTrace =
        isSocialFastChat &&
        safeWriteTraces.length === 0 &&
        snapshotTraces.length === 0 &&
        recallTraces.length === 0 &&
        failoverTraces.length === 0 &&
        handoffTraces.length === 0 &&
        sessionToolTraces.length === 0;
      const mergedTraces = [
        ...existingTraces,
        ...safeWriteTraces,
        ...snapshotTraces,
        ...recallTraces,
        ...failoverTraces,
        ...handoffTraces,
        ...remainingSessionToolTraces,
        ...(suppressGatewayChatTrace
          ? []
          : [
              {
                id: generateId('tr'),
                tool: 'model_gateway_chat',
                output: `模型网关直连回复完成（model=${gwRes.model}, ${gwRes.latencyMs}ms）`,
                at: ts,
              },
            ]),
      ];

      const llmPromptTextForEst = llmMessages
        .map((x) =>
          Array.isArray(x.content)
            ? x.content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n')
            : String(x.content || '')
        )
        .join('\n');
      const nextUsage = gwRes.usage
        ? { ...gwRes.usage, thoughtLevel: gwReasoningEffort }
        : {
            prompt_tokens: estimateTokens(llmPromptTextForEst),
            completion_tokens: estimateTokens(gwRes.content),
            total_tokens:
              estimateTokens(llmPromptTextForEst) +
              estimateTokens(gwRes.content),
            inputTokens: estimateTokens(llmPromptTextForEst),
            outputTokens: estimateTokens(gwRes.content),
            totalTokens:
              estimateTokens(llmPromptTextForEst) +
              estimateTokens(gwRes.content),
            model: gwRes.model,
            thoughtLevel: gwReasoningEffort,
          };

      const sanitizedGwContent = stripModelEscalationTags(gwRes.content);
      const gwExtractedUi = extractGenUiFromText(sanitizedGwContent);
      const gwFinalContent = gwExtractedUi.cleanedContent || sanitizedGwContent;
      const gwPanelUiBlocks = !isChitchat && panelCards.length > 0 ? panelCardsToGenUiBlocks(panelCards) : [];
      const gwUiBlocks = sanitizeGenUiBlocks(
        gwExtractedUi.uiBlocks.length > 0 ? gwExtractedUi.uiBlocks : gwPanelUiBlocks
      );

      const syncedTodos = syncExtractedTodosForMessage(db, {
        roomId,
        messageId,
        content: gwFinalContent,
        isChitchat,
        roleId: role.id,
        roleName: speakerName,
      });
      const autoArtifacts = await maybeAutoArchiveGeneratedArtifact({
        db,
        room,
        roomId,
        messageId,
        roleId: role.id,
        roleName: speakerName,
        content: gwFinalContent,
        userContent: effectiveContent,
        isChitchat,
        isSocialFastChat,
      });

      const prevSwitches = Array.isArray(latestMeta?.modelSwitches) ? latestMeta.modelSwitches : [];
      const seenSwitchKeys = new Set(
        prevSwitches.map((s) => `${s?.fromModel || ''}->${s?.toModel || ''}@${s?.at || ''}`)
      );
      const newSwitches = [...failoverSwitches, ...handoffSwitches].filter((s) => {
        const key = `${s?.fromModel || ''}->${s?.toModel || ''}@${s?.at || ''}`;
        if (seenSwitchKeys.has(key)) return false;
        seenSwitchKeys.add(key);
        return true;
      });
      const combinedSwitches = [...prevSwitches, ...newSwitches];
      const fallbackUsed = failoverSwitches.length > 0;
      const baseRoutingMeta =
        (latestMeta?.routingMeta && typeof latestMeta.routingMeta === 'object' ? latestMeta.routingMeta : null) ||
        (routingMeta && typeof routingMeta === 'object' ? routingMeta : null);
      const escalationMetaPatch = activeModelHandoff
        ? {
            escalatedFrom: activeModelHandoff.fromModel,
            escalationTrigger: activeModelHandoff.trigger,
            tier: activeModelHandoff.toTier || baseRoutingMeta?.tier || 'L4',
            effort: gwReasoningEffort,
            pool: usedAttempt?.pool || baseRoutingMeta?.pool || '',
            poolLabel: usedAttempt?.poolLabel || baseRoutingMeta?.poolLabel || '',
            isPaidFallback: Boolean(usedAttempt?.isPaidFallback),
          }
        : null;
      const nextRoutingMeta = baseRoutingMeta
        ? {
            ...baseRoutingMeta,
            effort: gwReasoningEffort,
            ...(fallbackUsed
              ? {
                  fallbackUsed: true,
                  fallbackFrom: gwAttempts[0]?.model || selectedModel,
                  pool: usedAttempt?.pool || baseRoutingMeta.pool || '',
                  poolLabel: usedAttempt?.poolLabel || baseRoutingMeta.poolLabel || '',
                  isPaidFallback: Boolean(usedAttempt?.isPaidFallback),
                }
              : {}),
            ...(escalationMetaPatch || {}),
          }
        : fallbackUsed || escalationMetaPatch
          ? {
              ...(fallbackUsed
                ? {
                    fallbackUsed: true,
                    fallbackFrom: gwAttempts[0]?.model || selectedModel,
                    pool: usedAttempt?.pool || '',
                    poolLabel: usedAttempt?.poolLabel || '',
                    isPaidFallback: Boolean(usedAttempt?.isPaidFallback),
                  }
                : {}),
              ...(escalationMetaPatch || {}),
              effort: gwReasoningEffort,
            }
          : null;
      const nextRoutingBadge = activeModelHandoff
        ? `✦ ${activeModelHandoff.toTier || 'L4'} 升级`
        : fallbackUsed
          ? usedAttempt?.isPaidFallback
            ? '⚡ 熔断兜底'
            : latestMeta?.routingBadge || routingBadge || '✦ 降级切流'
          : latestMeta?.routingBadge || routingBadge || '';
      const baseTierReason = String(latestMeta?.tierReason || tierReason || '').trim();
      const nextTierReason =
        activeModelHandoff && activeModelHandoff.trigger === 'self_escalation'
          ? `${baseTierReason ? `${baseTierReason} · ` : ''}模型自知升级：${activeModelHandoff.fromModel} → ${activeModelHandoff.toModel}（${activeModelHandoff.reason}）`
          : fallbackUsed
            ? `${baseTierReason ? `${baseTierReason} · ` : ''}主选 ${gwAttempts[0]?.model || selectedModel} 异常熔断 → 已无缝切至 ${gwRes.model}${usedAttempt?.isPaidFallback ? '（付费兜底）' : ''}`
            : baseTierReason;

      const preCompleteRow = db.db
        .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?')
        .get(messageId);
      const preCompleteMeta = preCompleteRow
        ? parseJsonSafe(preCompleteRow.meta_json, latestMeta)
        : latestMeta;
      const latestGuided = Array.isArray(preCompleteMeta?.guided_notes)
        ? preCompleteMeta.guided_notes
        : Array.isArray(latestMeta?.guided_notes)
          ? latestMeta.guided_notes
          : [];
      const finalSteering =
        latestGuided.length > 0
          ? {
              ...(preCompleteMeta?.steering && typeof preCompleteMeta.steering === 'object'
                ? preCompleteMeta.steering
                : latestMeta?.steering && typeof latestMeta.steering === 'object'
                  ? latestMeta.steering
                  : {}),
              active: false,
              applied: true,
              phase: 'applied',
              count: latestGuided.length,
              latestText: String(latestGuided[latestGuided.length - 1]?.text || '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 140),
              appliedAt: ts,
            }
          : null;

      const nextMeta = {
        ...latestMeta,
        ...(latestGuided.length > 0 ? { guided_notes: latestGuided } : {}),
        mode: 'model_gateway',
        executionMode: 'model_gateway',
        modelUsed: gwRes.model,
        thoughtLevel: gwReasoningEffort,
        ...(nextTierReason ? { tierReason: nextTierReason } : {}),
        ...(nextRoutingBadge ? { routingBadge: nextRoutingBadge } : {}),
        ...(nextRoutingMeta ? { routingMeta: nextRoutingMeta } : {}),
        ...(combinedSwitches.length > 0 ? { modelSwitches: combinedSwitches } : {}),
        ...(activeModelHandoff ? { modelHandoff: activeModelHandoff } : {}),
        latencyMs: gwRes.latencyMs,
        elapsedMs: gwRes.latencyMs,
        ...(mutatedViews.length > 0 ? { mutatedViews } : {}),
        ...(panelCards.length > 0 ? { panelCards } : {}),
        ...(gwUiBlocks.length > 0 ? { uiBlocks: gwUiBlocks } : {}),
        ...(syncedTodos.length > 0 ? { todos: syncedTodos } : {}),
        ...(autoArtifacts.length > 0 ? { artifacts: autoArtifacts } : {}),
        ...(finalSteering ? { steering: finalSteering } : {}),
      };
      if (Object.prototype.hasOwnProperty.call(nextMeta, 'liveStage')) {
        delete nextMeta.liveStage;
      }

      db.db
        .prepare(`
          UPDATE agent_chat_messages
          SET status = 'completed', dsh_task_id = '', content = ?, traces_json = ?, usage_json = ?, meta_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          gwFinalContent,
          JSON.stringify(mergedTraces),
          JSON.stringify(nextUsage),
          JSON.stringify(nextMeta),
          ts,
          messageId
        );
      emitAgentChatEvent('message_updated', {
        roomId,
        messageId,
        status: 'completed',
        ...(finalSteering ? { steering: finalSteering } : {}),
        at: ts,
      });
      if (latestGuided.length > 0) {
        const seenSteeredUserIds = new Set();
        for (const g of latestGuided) {
          const steeredUserMsgId = String(g?.userMsgId || '').trim();
          if (!steeredUserMsgId || seenSteeredUserIds.has(steeredUserMsgId)) continue;
          seenSteeredUserIds.add(steeredUserMsgId);
          try {
            const uRow = db.db
              .prepare('SELECT status, meta_json FROM agent_chat_messages WHERE id = ?')
              .get(steeredUserMsgId);
            if (!uRow) continue;
            const prevUMeta = parseJsonSafe(uRow.meta_json, {});
            const nextUMeta = {
              ...prevUMeta,
              steeringTargetMsgId: prevUMeta.steeringTargetMsgId || messageId,
              steeringState: 'applied',
              steeringAppliedAt: ts,
            };
            db.db
              .prepare('UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?')
              .run(JSON.stringify(nextUMeta), ts, steeredUserMsgId);
            emitAgentChatEvent('message_updated', {
              roomId,
              messageId: steeredUserMsgId,
              status: uRow.status || 'completed',
              steeringTargetMsgId: nextUMeta.steeringTargetMsgId,
              steeringState: 'applied',
              at: ts,
            });
          } catch {
            // Non-fatal steered user message state transition
          }
        }
      }
      syncSubagentTerminalState(db, {
        roomId,
        messageId,
        status: 'completed',
        content: gwFinalContent,
        traces: mergedTraces,
        modelUsed: gwRes.model || selectedModel || '',
        ts,
      });
      emitAgentChatEvent('rooms_changed', { roomId, action: 'message_completed', at: ts });
      if (syncedTodos.length > 0) {
        emitAgentChatEvent('todos_updated', { roomId, at: ts });
      }
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      try {
        const latest = db.db
          .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
          .get(messageId);
        if (!latest || TERMINAL_STATUSES.has(latest.status) || latest.status === 'cancelling') {
          return;
        }
        const ts = nowIso();
        const latestMeta = parseJsonSafe(latest.meta_json, {});
        const existingTraces = parseJsonSafe(latest.traces_json, []);
        const errText = `模型网关调用失败：${err?.message || '未知错误'}`;
        db.db
          .prepare(`
            UPDATE agent_chat_messages
            SET status = 'failed', dsh_task_id = '', content = ?, traces_json = ?, usage_json = 'null', meta_json = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(
            errText,
            JSON.stringify([
              ...existingTraces,
              {
                id: generateId('tr'),
                tool: 'model_gateway_error',
                output: errText,
                at: ts,
              },
            ]),
            JSON.stringify({
              ...latestMeta,
              mode: 'model_gateway',
              executionMode: 'model_gateway',
              error: String(err?.message || err),
              gatewayError: String(err?.message || err),
            }),
            ts,
            messageId
          );
        emitAgentChatEvent('message_updated', {
          roomId,
          messageId,
          status: 'failed',
          at: ts,
        });
        syncSubagentTerminalState(db, {
          roomId,
          messageId,
          status: 'failed',
          content: errText,
          ts,
        });
        emitAgentChatEvent('rooms_changed', { roomId, action: 'message_failed', at: ts });
      } catch {
        // Ignore if DB already closed during test teardown
      }
    } finally {
      if (slotAcquired) {
        slotAcquired = false;
        releaseGatewayCallSlot();
      }
      if (activeGatewayControllers.get(messageId) === controller) {
        activeGatewayControllers.delete(messageId);
        activeInProcessStartTimes.delete(messageId);
      }
    }
  })();
}

function lookupPersistedAcpSessionId(db, { roomId, roleId, acpSessionKey }) {
  if (!db?.db || !roomId || !acpSessionKey) return '';
  try {
    const rows = db.db
      .prepare(`
        SELECT meta_json
        FROM agent_chat_messages
        WHERE room_id = ?
          AND sender_type = 'agent'
          AND role_id = ?
          AND status = 'completed'
          AND meta_json LIKE ?
        ORDER BY created_at DESC, rowid DESC
        LIMIT 10
      `)
      .all(roomId, String(roleId || ''), `%${acpSessionKey}%`);
    for (const row of rows) {
      const meta = parseJsonSafe(row?.meta_json, null);
      if (
        meta &&
        meta.acpSessionKey === acpSessionKey &&
        typeof meta.acpSessionId === 'string' &&
        meta.acpSessionId.trim()
      ) {
        return meta.acpSessionId.trim();
      }
    }
  } catch {
    // Non-fatal persisted sessionId lookup
  }
  return '';
}

function scheduleLocalAcpExecution(
  db,
  dsh,
  {
    roomId,
    room = null,
    messageId,
    acpRunId,
    acpSessionKey,
    role,
    promptContext,
    quoteAnchorText = '',
    pageSnapshotText = '',
    archivedRecallText = '',
    userContent,
    dividerMsgId = '',
    subagentSeq = 1,
    useTeam = false,
    reviewMode = '',
    selectedModel = DEFAULT_ACP_MODEL,
    thoughtLevel = 'medium',
    tier = 'default',
    copilotCtx = null,
    pageContext = null,
    preloadedSnapshot = null,
    demoMode = false,
    isAssistantRoom = false,
    isChitchat = false,
    isSocialFastChat = false,
  }
) {
  const localModel = String(selectedModel || DEFAULT_ACP_MODEL)
    .trim()
    .replace(/^antigravity\//i, '');
  const localAcpPermissionMode = normalizePermissionMode(room?.permissionMode);
  const stablePrefixHash = sha256Hex(
    `${roomId}:${role.id}:${dividerMsgId || 'root'}:slot-${subagentSeq}:${localAcpPermissionMode}`
  );
  const roleHeader = `[角色设定] 你当前扮演「${role.name || role.id}」${role.title ? `（${role.title}）` : ''}。${role.definition ? `职责：${role.definition}` : ''}`;
  const fullPrompt = `${localAcpPermissionMode === 'sandbox' ? SANDBOX_PROMPT_PREFIX : ''}${roleHeader}\n\n${promptContext}\n\n[当前指令]\n${userContent}`;
  const deltaParts = [];
  const freshSnapText = String(pageSnapshotText || preloadedSnapshot?.summaryText || '').trim();
  if (freshSnapText && !isSocialFastChat) {
    const snapLabel = preloadedSnapshot?.label || pageContext?.label || pageContext?.view || '当前面板';
    deltaParts.push(`[当前页面实时上下文 · ${snapLabel}]\n${freshSnapText}`);
  }
  if (String(quoteAnchorText || '').trim()) {
    deltaParts.push(String(quoteAnchorText).trim());
  }
  if (String(archivedRecallText || '').trim()) {
    deltaParts.push(String(archivedRecallText).trim());
  }
  deltaParts.push(`[增量指令]\n${userContent}`);
  const deltaPrompt = deltaParts.join('\n\n');

  const persistedNativeSessionId = lookupPersistedAcpSessionId(db, {
    roomId,
    roleId: role?.id || '',
    acpSessionKey,
  });

  void (async () => {
    const acpDeltaEmitter = createDeltaEmitter({ roomId, messageId, minIntervalMs: 45 });
    let acpTextAcc = '';
    let acpThoughtAcc = '';
    const acpLiveTraces = new Map();
    try {
      let acpRes;
      try {
        acpRes = await acpPool.runPrompt({
          runId: acpRunId,
          sessionKey: acpSessionKey,
          nativeSessionId: persistedNativeSessionId || undefined,
          command: localAcpRuntimeOpts.command,
          args: localAcpRuntimeOpts.args,
          model: localModel,
          thoughtLevel,
          fullPrompt,
          deltaPrompt,
          prefixHash: stablePrefixHash,
          nextPrefixHash: stablePrefixHash,
          timeoutMs: localAcpRuntimeOpts.timeoutMs,
          onChunk: (txt) => {
            if (!txt) return;
            acpTextAcc += String(txt);
            acpDeltaEmitter.push({ content: acpTextAcc });
          },
          onThought: (txt) => {
            if (!txt) return;
            acpThoughtAcc += String(txt);
            acpDeltaEmitter.push({ thinkingText: acpThoughtAcc });
          },
          onToolUpdate: (toolEntry) => {
            if (!toolEntry || typeof toolEntry !== 'object') return;
            const tid = toolEntry.id || `tool-${acpLiveTraces.size + 1}`;
            acpLiveTraces.set(tid, {
              id: tid,
              tool: toolEntry.name || toolEntry.tool || 'acp_tool',
              name: toolEntry.name || toolEntry.tool || 'acp_tool',
              status: toolEntry.status || 'running',
              durationMs: Number(toolEntry.durationMs || 0),
              output: String(toolEntry.output || toolEntry.status || ''),
              at: nowIso(),
            });
            acpDeltaEmitter.push({ traces: Array.from(acpLiveTraces.values()) });
          },
        });
      } finally {
        acpDeltaEmitter.stop();
      }

      const current = db.db
        .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
        .get(messageId);
      if (!current || TERMINAL_STATUSES.has(current.status) || current.status === 'cancelling') {
        return;
      }

      const ts = nowIso();
      if (acpRes.stopReason === 'cancelled') {
        db.db
          .prepare("UPDATE agent_chat_messages SET status = 'cancelled', updated_at = ? WHERE id = ?")
          .run(ts, messageId);
        emitAgentChatEvent('message_updated', { roomId, messageId, status: 'cancelled', at: ts });
        syncSubagentTerminalState(db, { roomId, messageId, status: 'cancelled', ts });
        return;
      }

      const currentMeta = parseJsonSafe(current.meta_json, {});
      const guidedNotes = Array.isArray(currentMeta?.guided_notes) ? currentMeta.guided_notes : [];
      const finalText =
        guidedNotes.length > 0
          ? `${acpRes.text}\n\n（已吸收运行中补充条件：${guidedNotes.map((g) => g.text).join('；')}）`
          : acpRes.text || `【${role.name}】已完成本地 ACP 推理。`;
      const existingTraces = parseJsonSafe(current.traces_json, []);
      const mappedAcpTraces = (Array.isArray(acpRes.traces) ? acpRes.traces : []).map((t) => ({
        id: t.id || generateId('tr'),
        tool: t.name || t.tool || 'acp_tool',
        output: String(t.output || t.status || 'ok'),
        at: ts,
      }));
      const mergedTraces = [...existingTraces, ...mappedAcpTraces];
      const confirmedFullModel = acpRes.confirmedModel
        ? acpRes.confirmedModel.startsWith('antigravity/')
          ? acpRes.confirmedModel
          : `antigravity/${acpRes.confirmedModel}`
        : selectedModel;
      const confirmedThought = acpRes.confirmedThoughtLevel || thoughtLevel;
      const usage = {
        inputTokens: Math.max(80, estimateTokens(fullPrompt)),
        outputTokens: Math.max(40, estimateTokens(finalText)),
        totalTokens: Math.max(120, estimateTokens(fullPrompt) + estimateTokens(finalText)),
        model: confirmedFullModel,
        thoughtLevel: confirmedThought,
      };
      const panelCards = !isChitchat && preloadedSnapshot?.panelCard ? [preloadedSnapshot.panelCard] : [];
      const acpExtractedUi = extractGenUiFromText(finalText);
      const acpFinalContent = acpExtractedUi.cleanedContent || finalText;
      const acpPanelUiBlocks = !isChitchat && panelCards.length > 0 ? panelCardsToGenUiBlocks(panelCards) : [];
      const acpUiBlocks = sanitizeGenUiBlocks(
        acpExtractedUi.uiBlocks.length > 0 ? acpExtractedUi.uiBlocks : acpPanelUiBlocks
      );
      const syncedTodos = syncExtractedTodosForMessage(db, {
        roomId,
        messageId,
        content: acpFinalContent,
        isChitchat,
        roleId: role.id,
        roleName: role.name || role.id,
      });
      const autoArtifacts = await maybeAutoArchiveGeneratedArtifact({
        db,
        roomId,
        messageId,
        roleId: role.id,
        roleName: role.name || role.id,
        content: acpFinalContent,
        userContent,
        isChitchat,
        isSocialFastChat: Boolean(isSocialFastChat || isChitchat),
      });
      const nextMeta = {
        ...currentMeta,
        executionMode: 'local_acp',
        modelUsed: confirmedFullModel,
        acpModel: confirmedFullModel,
        thoughtLevel: confirmedThought,
        acpSessionKey,
        acpSessionId: acpRes.sessionId || '',
        acpWireSource: acpRes.wireSource || '',
        acpTimings: acpRes.timings || null,
        usedIncrementalDelta: Boolean(acpRes.usedIncrementalDelta),
        ...(panelCards.length > 0 ? { panelCards } : {}),
        ...(acpUiBlocks.length > 0 ? { uiBlocks: acpUiBlocks } : {}),
        ...(syncedTodos.length > 0 ? { todos: syncedTodos } : {}),
        ...(autoArtifacts.length > 0 ? { artifacts: autoArtifacts } : {}),
      };

      db.db
        .prepare(`
          UPDATE agent_chat_messages
          SET status = 'completed', dsh_task_id = '', content = ?, traces_json = ?, usage_json = ?, meta_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          acpFinalContent,
          JSON.stringify(mergedTraces),
          JSON.stringify(usage),
          JSON.stringify(nextMeta),
          ts,
          messageId
        );
      emitAgentChatEvent('message_updated', {
        roomId,
        messageId,
        status: 'completed',
        content: acpFinalContent,
        meta: nextMeta,
        at: ts,
      });
      syncSubagentTerminalState(db, {
        roomId,
        messageId,
        status: 'completed',
        content: acpFinalContent,
        traces: mergedTraces,
        modelUsed: confirmedFullModel || selectedModel || '',
        ts,
      });
      emitAgentChatEvent('rooms_changed', { roomId, action: 'message_completed', at: ts });
      if (syncedTodos.length > 0) {
        emitAgentChatEvent('todos_updated', { roomId, at: ts });
      }
    } catch (err) {
      acpDeltaEmitter.stop();
      try {
        const current = db.db
          .prepare('SELECT id, status, meta_json, traces_json FROM agent_chat_messages WHERE id = ?')
          .get(messageId);
        if (!current || TERMINAL_STATUSES.has(current.status) || current.status === 'cancelling') {
          return;
        }
        const ts = nowIso();
        const existingTraces = parseJsonSafe(current.traces_json, []);
        const currentMeta = parseJsonSafe(current.meta_json, {});

        if (err instanceof AcpDispatchUncertainError || localAcpRuntimeOpts.onUnavailable === 'error' || !demoMode) {
          const errMsg = `本地 ACP 引擎执行失败：${err?.message || 'CLI unavailable'}`;
          const traces = [
            ...existingTraces,
            {
              id: generateId('tr'),
              tool: 'local_acp_error',
              output: errMsg,
              at: ts,
            },
          ];
          db.db
            .prepare(`
              UPDATE agent_chat_messages
              SET status = 'failed', content = ?, traces_json = ?, meta_json = ?, updated_at = ?
              WHERE id = ?
            `)
            .run(
              errMsg,
              JSON.stringify(traces),
              JSON.stringify({
                ...currentMeta,
                error: String(err?.message || err),
                localAcpError: String(err?.message || err),
              }),
              ts,
              messageId
            );
          emitAgentChatEvent('message_updated', { roomId, messageId, status: 'failed', at: ts });
          syncSubagentTerminalState(db, {
            roomId,
            messageId,
            status: 'failed',
            content: errMsg,
            traces,
            ts,
          });
          emitAgentChatEvent('rooms_changed', { roomId, action: 'message_failed', at: ts });
          return;
        }

        // Smooth fallback when local CLI binary is unavailable on host (demo mode only)
        const guidedNotes = Array.isArray(currentMeta?.guided_notes) ? currentMeta.guided_notes : [];
        const effectiveContent =
          guidedNotes.length > 0
            ? `${userContent}\n（运行中已吸收补充上下文：${guidedNotes.map((g) => g.text).join('；')}）`
            : userContent;
        const fallbackTrace = {
          id: generateId('tr'),
          tool: 'local_acp_fallback',
          output: `本机未检测到可用 ACP CLI（${String(err?.message || 'unavailable').slice(0, 100)}），已平滑回退执行`,
          at: ts,
        };

        const highRiskPlan = isChitchat
          ? null
          : await detectHighRiskAction(copilotCtx, effectiveContent, pageContext);
        if (highRiskPlan) {
          const digest = crypto
            .createHash('sha256')
            .update(`${messageId}:${role.id}:${effectiveContent}`)
            .digest('hex');
          const pendingAction = highRiskPlan.pendingAction;
          const summary =
            pendingAction?.description ||
            `${role.name} 请求执行敏感操作：「${String(effectiveContent || '').slice(0, 80)}」`;
          const approval = {
            state: 'pending',
            digest,
            scope: 'once',
            scopes: ['once', 'session', 'all'],
            roleId: role.id,
            roleName: role.name,
            risk: 'high',
            tool: pendingAction?.tool || 'policy_gate',
            summary,
            desc: summary,
            pendingAction,
            createdAt: ts,
          };
          const cardMessageText = [
            `【${role.name}】检测到高危受控操作，已生成内联审批卡（状态：\`waiting_approval\`），请在确认风险后点击「批准执行」或「拒绝」：`,
            `- **待执行动作**：${summary}`,
          ].join('\n');
          db.db
            .prepare(`
              UPDATE agent_chat_messages
              SET status = 'waiting_approval', content = ?, traces_json = ?, approval_json = ?, meta_json = ?, updated_at = ?
              WHERE id = ?
            `)
            .run(
              cardMessageText,
              JSON.stringify([
                ...existingTraces,
                fallbackTrace,
                {
                  id: generateId('tr'),
                  tool: 'policy_gate',
                  output: `命中高危操作策略，已挂起等待人工审批（digest=${digest.slice(0, 12)}）：${summary}`,
                  at: ts,
                },
              ]),
              JSON.stringify(approval),
              JSON.stringify({
                ...currentMeta,
                localAcpFallback: true,
                approval,
                mutatedViews: [],
              }),
              ts,
              messageId
            );
          emitAgentChatEvent('message_updated', {
            roomId,
            messageId,
            status: 'waiting_approval',
            at: ts,
          });
          emitAgentChatEvent('rooms_changed', { roomId, action: 'approval_required', at: ts });
          return;
        }

        const safeWriteSpec =
          isChitchat || localAcpPermissionMode === 'sandbox'
            ? null
            : detectSafeWriteAction(effectiveContent, pageContext);
        const safeWriteResult = safeWriteSpec
          ? await executeSafeWriteAction(copilotCtx, safeWriteSpec)
          : null;
        const targetViews = isChitchat ? [] : inferQueriedPanelViews(effectiveContent, pageContext);
        if (safeWriteResult?.targetView && !targetViews.includes(safeWriteResult.targetView)) {
          targetViews.unshift(safeWriteResult.targetView);
        }
        const snapshots = [];
        if (copilotCtx && targetViews.length > 0) {
          for (const v of targetViews.slice(0, 4)) {
            if (
              !safeWriteResult &&
              preloadedSnapshot &&
              preloadedSnapshot.view === v &&
              preloadedSnapshot.summaryText
            ) {
              snapshots.push(preloadedSnapshot);
            } else {
              const snap = await extractPageSnapshot(copilotCtx, v);
              if (snap) snapshots.push(snap);
            }
          }
        }

        const completed = buildDemoCompletionPayload({
          role,
          userContent: effectiveContent,
          subagentSeq,
          useTeam,
          reviewMode,
          selectedModel,
          thoughtLevel,
          tier,
          snapshots,
          safeWriteResult,
          isAssistantRoom,
          isChitchat,
        });
        const mutatedViews = Array.isArray(safeWriteResult?.mutatedViews)
          ? safeWriteResult.mutatedViews
          : [];
        db.db
          .prepare(`
            UPDATE agent_chat_messages
            SET status = 'completed', content = ?, traces_json = ?, review_card_json = ?, usage_json = ?, meta_json = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(
            completed.content,
            JSON.stringify(isChitchat ? [] : [...existingTraces, fallbackTrace, ...completed.traces]),
            JSON.stringify(completed.reviewCard),
            JSON.stringify(completed.usage),
            JSON.stringify({
              ...currentMeta,
              localAcpFallback: true,
              localAcpError: String(err?.message || ''),
              modelUsed: completed.finalModel,
              thoughtLevel: completed.finalThought,
              ...(mutatedViews.length > 0 ? { mutatedViews } : {}),
              ...(completed.panelCards.length > 0 ? { panelCards: completed.panelCards } : {}),
            }),
            ts,
            messageId
          );
        emitAgentChatEvent('message_updated', { roomId, messageId, status: 'completed', at: ts });
        syncSubagentTerminalState(db, {
          roomId,
          messageId,
          status: 'completed',
          content: completed.content,
          modelUsed: completed.finalModel || selectedModel || '',
          ts,
        });
        emitAgentChatEvent('rooms_changed', { roomId, action: 'message_completed', at: ts });
      } catch {
        // Ignore if DB already closed during test teardown
      }
    }
  })();
}

const boundSchedulers = new WeakSet();

export function createRoomScheduleDispatcher({ db, dsh }) {
  return async ({ schedule, runId }) => {
    ensureAgentChatSchema(db);
    const triggerNowMs = Date.now();
    const targetType = String(schedule?.targetType || 'room_message').trim().toLowerCase();

    if (targetType !== 'room_message') {
      const liveReady = Boolean(dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady());
      let usedModel = String(schedule?.model || '').trim();
      let dshTaskId = '';
      let summary = '';
      if (liveReady) {
        let spec;
        if (targetType === 'dsh_team') {
          spec = {
            role: 'chief',
            team: true,
            review_mode: 'egm',
            prompt: String(schedule.goal || '').slice(0, 12000),
          };
        } else if (targetType === 'dsh_acp') {
          const rawAcpModel = usedModel || dsh.getEffectiveConfig()?.defaultAcpModel || DEFAULT_ACP_MODEL;
          const schedModels = await dsh.fetchModels({ forceRefresh: false }).catch(() => []);
          const dshResolved = resolveDshSchedulableModelAndEffort({
            modelId: rawAcpModel,
            effort: schedule.effort || 'medium',
            models: schedModels,
          });
          const acpModel = dshResolved.model || rawAcpModel;
          usedModel = acpModel;
          spec = buildAcpTaskSpec({
            userContent: schedule.goal,
            acpModelId: acpModel,
            ttl: 900,
            effort: dshResolved.effort ?? null,
            permissionMode: 'full_access',
          });
        } else {
          spec = {
            role: schedule.roleId || 'chief',
            prompt: String(schedule.goal || '').slice(0, 12000),
            ttl: 900,
          };
        }
        const created = await dsh.createTask(spec, {
          idempotencyKey: makeIdempotencyKey(`sched-${schedule.id}`),
        });
        dshTaskId = String(created?.id || '');
        summary = `已通过 ${targetType} 提交 DSH 任务 ${dshTaskId}`;
      } else {
        usedModel = usedModel || DEFAULT_ACP_MODEL;
        summary = `[Demo 本地调度] 已完成定时任务「${schedule.name}」（模式=${targetType}）：${String(schedule.goal || '').slice(0, 200)}`;
      }
      return { messageId: '', dshTaskId, model: usedModel, summary };
    }

    const requestedRoomId = String(schedule.roomId || DEFAULT_ROOM_ID).trim() || DEFAULT_ROOM_ID;
    const roomRow =
      db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(requestedRoomId) ||
      db.db.prepare("SELECT * FROM agent_chat_rooms WHERE kind = 'channel' ORDER BY pinned DESC, created_at ASC LIMIT 1").get() ||
      db.db.prepare('SELECT * FROM agent_chat_rooms ORDER BY pinned DESC, created_at ASC LIMIT 1').get();
    const effectiveRoom = mapRoomRow(roomRow) || {
      id: DEFAULT_ROOM_ID,
      name: '家庭网络中枢协作室',
      defaultRoleId: 'developer',
      contextBudgetTokens: 12000,
      continuousWindowSec: 180,
      idleSplitMinutes: 30,
      dividerMsgId: '',
    };
    const effectiveRoomId = effectiveRoom.id;

    const roles = dsh ? await dsh.fetchRoles({ includeRemote: true }) : [...BUILTIN_DSH_ROLES];
    const requestedRoleId = String(schedule.roleId || effectiveRoom.defaultRoleId || 'chief').trim();
    const roleObj =
      roles.find((r) => r.id === requestedRoleId) ||
      BUILTIN_DSH_ROLES.find((r) => r.id === requestedRoleId) || {
        id: requestedRoleId,
        name: requestedRoleId,
        title: 'Agent',
        defaultModel: DEFAULT_ACP_MODEL,
      };

    const tsUser = nowIso(triggerNowMs);
    const tsAgent = nowIso(triggerNowMs + 2);
    const userMsgId = generateId('msg');
    const agentMsgId = generateId('msg');
    const triggerContent = `⏰ 【定时任务触发 · ${schedule.name}】\n${schedule.goal}`;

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
        roleObj.id,
        triggerContent,
        `定时计划「${schedule.name}」自动触发并指派给 ${roleObj.name}`,
        JSON.stringify({
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          runId,
          triggerType: 'schedule',
        }),
        tsUser,
        tsUser
      );

    db.db
      .prepare('UPDATE agent_chat_rooms SET last_active_role_id = ?, updated_at = ? WHERE id = ?')
      .run(roleObj.id, tsAgent, effectiveRoomId);

    const roomMessages = getRoomMessages(db, effectiveRoomId);
    const { promptContext } = assembleRoomContext({
      room: getRoomById(db, effectiveRoomId) || effectiveRoom,
      messages: roomMessages,
      roles,
      targetRoleId: roleObj.id,
      roleContextRow: getRoleContextRow(db, effectiveRoomId, roleObj.id),
      currentQuery: schedule.goal,
      nowMs: triggerNowMs,
    });

    const execMode = getEffectiveExecutionMode(db, dsh);
    const liveReady = Boolean(dsh && typeof dsh.isLiveReady === 'function' && dsh.isLiveReady());
    let usedModel = String(schedule.model || roleObj.defaultModel || DEFAULT_ACP_MODEL).trim();
    const effort = String(schedule.effort || 'medium').trim() || 'medium';
    let dshTaskId = '';
    let agentStatus = 'completed';
    let agentContent = '';
    let agentTraces = [];
    let agentUsage = null;
    let summary = '';

    if (execMode === 'local_acp') {
      const sessionKey = buildAcpSessionKey({
        roomId: effectiveRoomId,
        roleId: roleObj.id,
        topicSlot: `schedule-${schedule.id}`,
        subagentSeq: 1,
      });
      const localModel = usedModel.replace(/^antigravity\//i, '');
      const fullPrompt = `${promptContext}\n\n[定时任务: ${schedule.name}]\n${schedule.goal}`;
      try {
        const acpRes = await acpPool.runPrompt({
          runId: `sched-acp-${runId}`,
          sessionKey,
          command: localAcpRuntimeOpts.command,
          args: localAcpRuntimeOpts.args,
          model: localModel,
          thoughtLevel: effort,
          fullPrompt,
          timeoutMs: localAcpRuntimeOpts.timeoutMs,
        });
        agentContent = acpRes.text || `【${roleObj.name} · 定时巡检】已完成计划「${schedule.name}」。`;
        agentTraces = (acpRes.traces || []).map((t) => ({
          id: t.id || generateId('tr'),
          tool: t.name || t.tool || 'acp_tool',
          output: String(t.output || 'ok'),
          at: tsAgent,
        }));
        summary = agentContent.slice(0, 500);
      } catch (err) {
        if (localAcpRuntimeOpts.onUnavailable === 'error' || err instanceof AcpDispatchUncertainError) {
          throw err;
        }
        const demoPayload = buildDemoCompletionPayload({
          role: roleObj,
          userContent: schedule.goal,
          subagentSeq: 1,
          useTeam: false,
          reviewMode: '',
          selectedModel: usedModel,
          thoughtLevel: effort,
          tier: 'default',
        });
        agentContent = `【${roleObj.name} · 定时巡检回执（${schedule.name}）】\n${demoPayload.content}`;
        agentTraces = [
          {
            id: generateId('tr'),
            tool: 'local_acp_fallback',
            output: `本机 ACP CLI 未就绪 (${String(err?.message || 'unavailable').slice(0, 80)})，已平滑回退完成定时任务`,
            at: tsAgent,
          },
          ...demoPayload.traces,
        ];
        agentUsage = demoPayload.usage;
        summary = agentContent.slice(0, 500);
      }
    } else if (liveReady) {
      const rawEffModel = usedModel || dsh.getEffectiveConfig()?.defaultAcpModel || DEFAULT_ACP_MODEL;
      let effModel = rawEffModel;
      let effDshEffort = effort;
      if (isAcpModelId(rawEffModel)) {
        const schedModels = await dsh.fetchModels({ forceRefresh: false }).catch(() => []);
        const dshResolved = resolveDshSchedulableModelAndEffort({
          modelId: rawEffModel,
          effort,
          models: schedModels,
        });
        if (dshResolved.model) {
          effModel = dshResolved.model;
          effDshEffort = dshResolved.effort ?? null;
        }
      }
      usedModel = effModel;
      const schedTargetRoom = getRoomById(db, effectiveRoomId) || effectiveRoom;
      const schedRoomPermissionMode = normalizePermissionMode(schedTargetRoom?.permissionMode);
      const schedNonAcpSandboxPrefix = schedRoomPermissionMode === 'sandbox' ? SANDBOX_PROMPT_PREFIX : '';
      const spec = isAcpModelId(effModel)
        ? buildAcpTaskSpec({
            role: roleObj,
            promptContext: `${promptContext}\n\n[定时任务: ${schedule.name}]`,
            userContent: schedule.goal,
            acpModelId: effModel,
            ttl: 900,
            effort: effDshEffort,
            permissionMode: schedRoomPermissionMode,
          })
        : {
            role: roleObj.id,
            prompt: `${schedNonAcpSandboxPrefix}${buildTailPreservingPrompt(
              promptContext,
              `[定时任务: ${schedule.name}]\n${schedule.goal}`,
              12000 - schedNonAcpSandboxPrefix.length
            )}`,
            ttl: 900,
          };
      const created = await dsh.createTask(spec, {
        idempotencyKey: makeIdempotencyKey(`sched-${schedule.id}`),
      });
      dshTaskId = String(created?.id || '');
      agentStatus = 'queued';
      agentContent = `定时任务「${schedule.name}」正在执行中…`;
      agentTraces = [
        {
          id: generateId('tr'),
          tool: 'schedule_dispatch',
          output: `定时计划「${schedule.name}」已通过 DSH 派发给 ${roleObj.name} (taskId=${dshTaskId})`,
          at: tsAgent,
        },
      ];
      summary = `已派发至房间 ${effectiveRoomId} 并提交 DSH 任务 ${dshTaskId}`;
    } else {
      const demoPayload = buildDemoCompletionPayload({
        role: roleObj,
        userContent: schedule.goal,
        subagentSeq: 1,
        useTeam: false,
        reviewMode: '',
        selectedModel: usedModel,
        thoughtLevel: effort,
        tier: 'default',
      });
      usedModel = demoPayload.finalModel;
      agentStatus = 'completed';
      agentContent = `【${roleObj.name} · 定时巡检回执（${schedule.name}）】\n${demoPayload.content}`;
      agentTraces = [
        {
          id: generateId('tr'),
          tool: 'schedule_trigger',
          output: `定时计划「${schedule.name}」触发入房发言，由 ${roleObj.name} 执行完毕`,
          at: tsAgent,
        },
        ...demoPayload.traces,
      ];
      agentUsage = demoPayload.usage;
      summary = agentContent.slice(0, 500);
    }

    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, ?, 'null', 'schedule', ?, ?, 0, '', ?, 'null', 'null', ?, ?, ?, ?)
      `)
      .run(
        agentMsgId,
        effectiveRoomId,
        roleObj.id,
        roleObj.name,
        roleObj.id,
        agentContent,
        agentStatus,
        userMsgId,
        `定时计划「${schedule.name}」自动入房发言`,
        dshTaskId,
        JSON.stringify(agentTraces),
        JSON.stringify(agentUsage),
        JSON.stringify({
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          runId,
          executionMode: execMode,
          modelUsed: usedModel,
          thoughtLevel: effort,
        }),
        tsAgent,
        tsAgent
      );

    emitAgentChatEvent('message_created', {
      roomId: effectiveRoomId,
      messageId: agentMsgId,
      senderType: 'agent',
      roleId: roleObj.id,
      status: agentStatus,
      at: tsAgent,
    });
    emitAgentChatEvent('rooms_changed', { roomId: effectiveRoomId, action: 'schedule_message', at: tsAgent });
    if (liveReady && dshTaskId) {
      scheduleLiveDshSyncPump(db, dsh, { immediate: true });
    }

    return {
      roomId: effectiveRoomId,
      userMessageId: userMsgId,
      messageId: agentMsgId,
      dshTaskId,
      model: usedModel,
      summary,
    };
  };
}

// =============================================================================
// Usage & Provider Quota Aggregation Helpers
// =============================================================================

function toNonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function computeCacheHitRate(cacheReadTokens, cacheEligibleInputTokens, fallbackRate = null) {
  const read = toNonNegInt(cacheReadTokens);
  const eligible = toNonNegInt(cacheEligibleInputTokens);
  if (eligible > 0) {
    return Math.min(1, Math.round((read / eligible) * 10000) / 10000);
  }
  if (fallbackRate !== null && fallbackRate !== undefined && Number.isFinite(Number(fallbackRate))) {
    const r = Number(fallbackRate);
    return r > 1 ? Math.min(1, Math.round((r / 100) * 10000) / 10000) : Math.max(0, Math.min(1, r));
  }
  return null;
}

function normalizeUsageRow(row = {}) {
  const requests = toNonNegInt(row.requests);
  const failedRequests = toNonNegInt(row.failedRequests);
  const successfulRequests =
    row.successfulRequests !== undefined
      ? toNonNegInt(row.successfulRequests)
      : Math.max(0, requests - failedRequests);
  const inputTokens = toNonNegInt(row.inputTokens);
  const outputTokens = toNonNegInt(row.outputTokens);
  const totalTokens =
    row.totalTokens !== undefined ? toNonNegInt(row.totalTokens) : inputTokens + outputTokens;
  const cacheReadTokens = toNonNegInt(row.cacheReadTokens);
  const cacheWriteTokens = toNonNegInt(row.cacheWriteTokens);
  const cacheEligibleInputTokens =
    row.cacheEligibleInputTokens !== undefined
      ? toNonNegInt(row.cacheEligibleInputTokens)
      : inputTokens;
  const cacheReadSamples = toNonNegInt(row.cacheReadSamples);
  const cacheWriteSamples = toNonNegInt(row.cacheWriteSamples);
  const cacheHitRate = computeCacheHitRate(cacheReadTokens, cacheEligibleInputTokens, row.cacheHitRate);
  return {
    requests,
    successfulRequests,
    failedRequests,
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheEligibleInputTokens,
    cacheReadSamples,
    cacheWriteSamples,
    cacheHitRate,
  };
}

function formatDateYmd(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildPeriodMeta(days, nowMs = Date.now()) {
  const startMs = nowMs - (days - 1) * 86400 * 1000;
  const endExclusiveMs = nowMs + 86400 * 1000;
  return {
    days,
    start: formatDateYmd(startMs),
    end: formatDateYmd(nowMs),
    timezone: 'Asia/Shanghai',
    endExclusive: formatDateYmd(endExclusiveMs),
  };
}

function normalizeGatewayUsage(raw, days, nowMs = Date.now()) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const period = {
    ...buildPeriodMeta(days, nowMs),
    ...(obj.period && typeof obj.period === 'object' ? obj.period : {}),
    days,
  };
  const totals = normalizeUsageRow(obj.totals || {});
  const models = (Array.isArray(obj.models) ? obj.models : [])
    .filter((m) => m && typeof m === 'object' && (m.model || m.id))
    .map((m) => ({
      model: String(m.model || m.id).trim(),
      ...normalizeUsageRow(m),
    }));
  const daily = (Array.isArray(obj.daily) ? obj.daily : [])
    .filter((d) => d && typeof d === 'object' && d.date)
    .map((d) => ({
      date: String(d.date).slice(0, 10),
      ...normalizeUsageRow(d),
    }));

  return {
    source: String(obj.source || 'litellm'),
    period,
    status: String(obj.status || 'ready'),
    totals,
    models,
    daily,
  };
}

function buildUnavailableGatewayUsage(days, nowMs = Date.now()) {
  return {
    source: 'litellm',
    period: buildPeriodMeta(days, nowMs),
    status: 'unavailable',
    totals: normalizeUsageRow({}),
    models: [],
    daily: [],
  };
}

function buildDemoGatewayUsage(days, nowMs = Date.now()) {
  const period = buildPeriodMeta(days, nowMs);
  const rawDaily = [];
  let baseReq = 0;
  let baseIn = 0;
  let baseOut = 0;

  for (let i = days - 1; i >= 0; i--) {
    const dayMs = nowMs - i * 86400 * 1000;
    const wave = ((days - i) * 7) % 11;
    const req = 18 + wave * 3;
    const inTok = req * (2200 + wave * 180);
    const outTok = req * (740 + wave * 65);
    baseReq += req;
    baseIn += inTok;
    baseOut += outTok;
    rawDaily.push({
      date: formatDateYmd(dayMs),
      wave,
      req,
      inTok,
      outTok,
    });
  }

  const shares = [
    { model: 'antigravity/gemini-4-neon', w: 0.42, cacheFactor: 0.46, failRatio: 0 },
    { model: 'antigravity/gemini-4-carbon', w: 0.24, cacheFactor: 0.42, failRatio: 0 },
    { model: 'antigravity/gemini-4-hydrogen', w: 0.14, cacheFactor: 0.50, failRatio: 0 },
    { model: 'deepseek/deepseek-chat', w: 0.16, cacheFactor: 0.54, failRatio: 0 },
    { model: 'gpt-5-codex', w: 0.04, cacheFactor: 0.12, failRatio: 0.75 },
  ];

  // Build per-model counts and reconcile rounding remainders so model sums === base totals
  const rawModels = shares.map((s) => {
    const req = Math.max(1, Math.round(baseReq * s.w));
    const fail = s.failRatio > 0 ? Math.min(req, Math.max(1, Math.round(req * s.failRatio))) : 0;
    const inTok = Math.round(baseIn * s.w);
    const outTok = Math.round(baseOut * s.w);
    const cacheR = Math.round(inTok * s.cacheFactor);
    const cacheW = Math.round(inTok * 0.08);
    return { model: s.model, req, fail, inTok, outTok, cacheR, cacheW };
  });

  const reqDiff = baseReq - rawModels.reduce((a, m) => a + m.req, 0);
  rawModels[0].req = Math.max(1, rawModels[0].req + reqDiff);
  const inDiff = baseIn - rawModels.reduce((a, m) => a + m.inTok, 0);
  rawModels[0].inTok = Math.max(0, rawModels[0].inTok + inDiff);
  const outDiff = baseOut - rawModels.reduce((a, m) => a + m.outTok, 0);
  rawModels[0].outTok = Math.max(0, rawModels[0].outTok + outDiff);

  const models = rawModels.map((m) => ({
    model: m.model,
    ...normalizeUsageRow({
      requests: m.req,
      successfulRequests: Math.max(0, m.req - m.fail),
      failedRequests: m.fail,
      inputTokens: m.inTok,
      outputTokens: m.outTok,
      totalTokens: m.inTok + m.outTok,
      cacheReadTokens: m.cacheR,
      cacheWriteTokens: m.cacheW,
      cacheEligibleInputTokens: m.inTok,
    }),
  }));

  // Totals derived strictly from exact sum of models (100% consistent with providerQuotas)
  const totReq = models.reduce((a, m) => a + m.requests, 0);
  const totFail = models.reduce((a, m) => a + m.failedRequests, 0);
  const totOk = models.reduce((a, m) => a + m.successfulRequests, 0);
  const totIn = models.reduce((a, m) => a + m.inputTokens, 0);
  const totOut = models.reduce((a, m) => a + m.outputTokens, 0);
  const totCacheR = models.reduce((a, m) => a + m.cacheReadTokens, 0);
  const totCacheW = models.reduce((a, m) => a + m.cacheWriteTokens, 0);

  // Distribute totFail deterministically across daily entries so sum(daily.failedRequests) === totFail
  const dayFails = new Array(rawDaily.length).fill(0);
  let remainingFails = totFail;
  let cursor = rawDaily.length - 1;
  while (remainingFails > 0 && rawDaily.length > 0) {
    if (dayFails[cursor] < rawDaily[cursor].req) {
      dayFails[cursor] += 1;
      remainingFails -= 1;
    }
    cursor = cursor > 0 ? cursor - 1 : rawDaily.length - 1;
  }

  let remCacheR = totCacheR;
  let remCacheW = totCacheW;
  const daily = rawDaily.map((d, idx) => {
    const isLast = idx === rawDaily.length - 1;
    const weight = totIn > 0 ? d.inTok / totIn : 1 / Math.max(1, rawDaily.length);
    const cacheR = isLast ? Math.max(0, remCacheR) : Math.min(remCacheR, Math.round(totCacheR * weight));
    const cacheW = isLast ? Math.max(0, remCacheW) : Math.min(remCacheW, Math.round(totCacheW * weight));
    remCacheR -= cacheR;
    remCacheW -= cacheW;
    const fail = dayFails[idx];
    const ok = Math.max(0, d.req - fail);
    return {
      date: d.date,
      ...normalizeUsageRow({
        requests: d.req,
        successfulRequests: ok,
        failedRequests: fail,
        inputTokens: d.inTok,
        outputTokens: d.outTok,
        totalTokens: d.inTok + d.outTok,
        cacheReadTokens: cacheR,
        cacheWriteTokens: cacheW,
        cacheEligibleInputTokens: d.inTok,
        cacheReadSamples: Math.round(d.req * 0.6),
        cacheWriteSamples: Math.round(d.req * 0.2),
      }),
    };
  });

  return {
    source: 'demo-litellm',
    period,
    status: 'ready',
    totals: normalizeUsageRow({
      requests: totReq,
      successfulRequests: totOk,
      failedRequests: totFail,
      inputTokens: totIn,
      outputTokens: totOut,
      totalTokens: totIn + totOut,
      cacheReadTokens: totCacheR,
      cacheWriteTokens: totCacheW,
      cacheEligibleInputTokens: totIn,
      cacheReadSamples: Math.round(totReq * 0.6),
      cacheWriteSamples: Math.round(totReq * 0.2),
    }),
    models,
    daily,
  };
}

const DEMO_USAGE_EXTRA_MODELS = Object.freeze([
  Object.freeze({
    id: 'gpt-5-codex',
    provider: 'openai',
    available: false,
    isAcp: false,
    efforts: ['low', 'medium', 'high'],
    reason: '订阅已到期（仅保留免费额度）',
  }),
  Object.freeze({
    id: 'deepseek/deepseek-chat',
    provider: 'deepseek',
    available: true,
    isAcp: false,
    efforts: [],
    reason: '',
  }),
]);

function aggregateLocalUsage(db, roles, days, nowMs = Date.now()) {
  const sinceIso = new Date(nowMs - days * 86400 * 1000).toISOString();
  const roleById = new Map((Array.isArray(roles) ? roles : []).map((r) => [r.id, r]));

  const rows = db.db
    .prepare(`
      SELECT id, room_id, role_id, sender_name, content, status, dsh_task_id,
             usage_json, meta_json, created_at, updated_at
      FROM agent_chat_messages
      WHERE sender_type = 'agent' AND created_at >= ?
      ORDER BY created_at DESC
    `)
    .all(sinceIso);

  const byModelMap = new Map();
  const byRoleMap = new Map();
  let totalMessages = 0;
  let totalFailed = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let elapsedSum = 0;
  let elapsedCount = 0;

  for (const row of rows) {
    totalMessages += 1;
    const roleObj = roleById.get(row.role_id);
    const usage = parseJsonSafe(row.usage_json, null);
    const meta = parseJsonSafe(row.meta_json, {});
    const model =
      String(usage?.model || meta?.acpModel || roleObj?.defaultModel || 'dsh-auto').trim() || 'dsh-auto';

    let inTok = toNonNegInt(usage?.inputTokens);
    let outTok = toNonNegInt(usage?.outputTokens);
    let totTok = toNonNegInt(usage?.totalTokens);
    if (totTok === 0) {
      outTok = estimateTokens(row.content);
      inTok = Math.round(outTok * 1.4);
      totTok = inTok + outTok;
    }

    const failed = ['failed', 'quota_limited', 'expired'].includes(row.status) ? 1 : 0;
    let elapsedMs = Number(meta?.elapsedMs || 0);
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
      const cTs = Date.parse(row.created_at || '');
      const uTs = Date.parse(row.updated_at || '');
      if (Number.isFinite(cTs) && Number.isFinite(uTs) && uTs > cTs) {
        elapsedMs = Math.min(3600_000, uTs - cTs);
      } else {
        elapsedMs = 0;
      }
    }

    totalFailed += failed;
    totalInputTokens += inTok;
    totalOutputTokens += outTok;
    totalTokens += totTok;
    if (elapsedMs > 0) {
      elapsedSum += elapsedMs;
      elapsedCount += 1;
    }

    const mAgg = byModelMap.get(model) || {
      model,
      messages: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      _elapsedSum: 0,
      _elapsedCnt: 0,
    };
    mAgg.messages += 1;
    mAgg.failed += failed;
    mAgg.inputTokens += inTok;
    mAgg.outputTokens += outTok;
    mAgg.totalTokens += totTok;
    if (elapsedMs > 0) {
      mAgg._elapsedSum += elapsedMs;
      mAgg._elapsedCnt += 1;
    }
    byModelMap.set(model, mAgg);

    const rId = row.role_id || 'unknown';
    const rAgg = byRoleMap.get(rId) || {
      roleId: rId,
      roleName: roleObj?.name || row.sender_name || rId,
      avatar: roleObj?.avatar || '',
      color: roleObj?.color || '#64748b',
      defaultModel: roleObj?.defaultModel || '',
      messages: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      _elapsedSum: 0,
      _elapsedCnt: 0,
    };
    rAgg.messages += 1;
    rAgg.failed += failed;
    rAgg.inputTokens += inTok;
    rAgg.outputTokens += outTok;
    rAgg.totalTokens += totTok;
    if (elapsedMs > 0) {
      rAgg._elapsedSum += elapsedMs;
      rAgg._elapsedCnt += 1;
    }
    byRoleMap.set(rId, rAgg);
  }

  const byModel = Array.from(byModelMap.values())
    .map((x) => ({
      model: x.model,
      messages: x.messages,
      failed: x.failed,
      inputTokens: x.inputTokens,
      outputTokens: x.outputTokens,
      totalTokens: x.totalTokens,
      avgElapsedMs: x._elapsedCnt > 0 ? Math.round(x._elapsedSum / x._elapsedCnt) : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.messages - a.messages);

  const byRole = Array.from(byRoleMap.values())
    .map((x) => ({
      roleId: x.roleId,
      roleName: x.roleName,
      avatar: x.avatar,
      color: x.color,
      defaultModel: x.defaultModel,
      messages: x.messages,
      failed: x.failed,
      inputTokens: x.inputTokens,
      outputTokens: x.outputTokens,
      totalTokens: x.totalTokens,
      avgElapsedMs: x._elapsedCnt > 0 ? Math.round(x._elapsedSum / x._elapsedCnt) : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.messages - a.messages);

  const quotaRows = db.db
    .prepare(`
      SELECT m.id, m.room_id, m.role_id, m.sender_name, m.content, m.status, m.dsh_task_id,
             m.usage_json, m.meta_json, m.created_at, m.updated_at, r.name AS room_name
      FROM agent_chat_messages m
      LEFT JOIN agent_chat_rooms r ON r.id = m.room_id
      WHERE m.sender_type = 'agent' AND m.status = 'quota_limited'
      ORDER BY m.updated_at DESC
      LIMIT 50
    `)
    .all();

  const quotaLimitedTasks = quotaRows.map((row) => {
    const roleObj = roleById.get(row.role_id);
    const usage = parseJsonSafe(row.usage_json, null);
    const meta = parseJsonSafe(row.meta_json, {});
    const model = String(usage?.model || meta?.acpModel || roleObj?.defaultModel || 'dsh-auto').trim();
    return {
      messageId: row.id,
      roomId: row.room_id,
      roomName: row.room_name || row.room_id,
      roleId: row.role_id,
      roleName: roleObj?.name || row.sender_name || row.role_id || 'Agent',
      dshTaskId: row.dsh_task_id || '',
      model,
      family: classifyModelFamily(model),
      contentExcerpt: String(row.content || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });

  return {
    localUsage: {
      totals: {
        messages: totalMessages,
        failed: totalFailed,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        totalTokens,
        avgElapsedMs: elapsedCount > 0 ? Math.round(elapsedSum / elapsedCount) : 0,
      },
      byModel,
      byRole,
    },
    quotaLimitedTasks,
  };
}

function annotateGatewaySync(catalog = [], gatewayModelIds = null) {
  const list = Array.isArray(catalog) ? catalog : [];
  if (!Array.isArray(gatewayModelIds)) {
    return list.map((m) => ({
      ...m,
      family: classifyModelFamily(m),
      gatewaySynced: null,
    }));
  }
  const exactSet = new Set(gatewayModelIds.map((id) => String(id).trim().toLowerCase()).filter(Boolean));
  const shortSet = new Set(
    gatewayModelIds
      .map((id) => {
        const s = String(id).trim().toLowerCase();
        const slash = s.indexOf('/');
        return slash >= 0 ? s.slice(slash + 1) : s;
      })
      .filter(Boolean)
  );
  return list.map((m) => {
    const family = classifyModelFamily(m);
    const idLower = String(m.id || '').trim().toLowerCase();
    const shortId = idLower.includes('/') ? idLower.slice(idLower.indexOf('/') + 1) : idLower;
    const provModelLower = String(m.providerModel || '').trim().toLowerCase();
    const shortProvModel = provModelLower.includes('/')
      ? provModelLower.slice(provModelLower.indexOf('/') + 1)
      : provModelLower;
    if (m.isAcp || family === 'gemini') {
      return { ...m, family, gatewaySynced: true };
    }
    const synced =
      exactSet.has(idLower) ||
      shortSet.has(idLower) ||
      shortSet.has(shortId) ||
      (Boolean(provModelLower) &&
        (exactSet.has(provModelLower) ||
          shortSet.has(provModelLower) ||
          shortSet.has(shortProvModel)));
    return { ...m, family, gatewaySynced: synced };
  });
}

export function buildProviderQuotas({
  catalog = [],
  gatewayUsage = null,
  localUsage = null,
  quotaLimitedTasks = [],
  roles = [],
  geminiQuota = null,
  gptQuota = null,
  deepseekBalance = null,
} = {}) {
  const familySpecs = [
    { family: 'gemini', name: 'Google Gemini / Antigravity', channel: 'ACP 通道' },
    { family: 'codex', name: 'OpenAI / GPT', channel: 'LiteLLM 网关' },
    { family: 'deepseek', name: 'DeepSeek', channel: 'LiteLLM 网关' },
  ];

  const catList = Array.isArray(catalog) ? catalog : [];
  const gwModels = Array.isArray(gatewayUsage?.models) ? gatewayUsage.models : [];
  const localModels = Array.isArray(localUsage?.byModel) ? localUsage.byModel : [];
  const qlTasks = Array.isArray(quotaLimitedTasks) ? quotaLimitedTasks : [];
  const roleList = Array.isArray(roles) ? roles : [];

  return familySpecs.map((spec) => {
    const matchedCatalog = catList.filter((m) => classifyModelFamily(m) === spec.family);
    const availModels = matchedCatalog.filter((m) => m.available !== false);
    const unsyncedModels = matchedCatalog
      .filter((m) => m.available !== false && m.gatewaySynced === false)
      .map((m) => m.id);
    const matchedGw = gwModels.filter((m) => classifyModelFamily(m) === spec.family);
    const matchedLocal = localModels.filter((m) => classifyModelFamily(m.model) === spec.family);
    const matchedQl = qlTasks.filter((t) => (t.family || classifyModelFamily(t.model)) === spec.family);
    const boundRoleIds = roleList
      .filter((r) => r.defaultModel && classifyModelFamily(r.defaultModel) === spec.family)
      .map((r) => r.id);

    let requests = 0;
    let successfulRequests = 0;
    let failedRequests = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let cacheEligibleInputTokens = 0;

    for (const m of matchedGw) {
      requests += toNonNegInt(m.requests);
      successfulRequests += toNonNegInt(m.successfulRequests);
      failedRequests += toNonNegInt(m.failedRequests);
      inputTokens += toNonNegInt(m.inputTokens);
      outputTokens += toNonNegInt(m.outputTokens);
      totalTokens += toNonNegInt(m.totalTokens);
      cacheReadTokens += toNonNegInt(m.cacheReadTokens);
      cacheWriteTokens += toNonNegInt(m.cacheWriteTokens);
      cacheEligibleInputTokens += toNonNegInt(m.cacheEligibleInputTokens);
    }

    const localMessages = matchedLocal.reduce((acc, m) => acc + toNonNegInt(m.messages), 0);
    const localTokens = matchedLocal.reduce((acc, m) => acc + toNonNegInt(m.totalTokens), 0);
    const cacheHitRate = computeCacheHitRate(cacheReadTokens, cacheEligibleInputTokens, null);
    const failRate = requests > 0 ? failedRequests / requests : 0;

    const hasLiveGptQuota =
      spec.family === 'codex' &&
      gptQuota &&
      (gptQuota.status === 'ready' || gptQuota.status === 'stale') &&
      ((Array.isArray(gptQuota.windows) && gptQuota.windows.length > 0) ||
        (Number.isFinite(Number(gptQuota.credits)) && Number(gptQuota.credits) > 0));

    let healthStatus = 'disabled';
    let healthLabel = '已停用';
    if (hasLiveGptQuota) {
      if (matchedQl.length > 0) {
        healthStatus = 'degraded';
        healthLabel = '额度受限';
      } else if (availModels.length > 0) {
        healthStatus = 'healthy';
        healthLabel = gptQuota.plan === 'free' ? '运行正常 · 免费额度' : '运行正常';
      } else {
        healthStatus = 'healthy';
        healthLabel = gptQuota.plan === 'free' ? '免费额度可用' : '额度可用';
      }
    } else if (matchedCatalog.length > 0 && availModels.length === 0) {
      healthStatus = 'disabled';
      healthLabel = '已停用';
    } else if (matchedQl.length > 0 || (requests > 0 && failRate >= 0.5)) {
      healthStatus = 'degraded';
      healthLabel = matchedQl.length > 0 ? '额度受限 / 疑似失效' : '高失败率 / 疑似订阅失效';
    } else if (unsyncedModels.length > 0 && spec.family !== 'gemini') {
      healthStatus = 'drift';
      healthLabel = '网关目录未同步';
    } else if (availModels.length > 0 || requests > 0 || (spec.family === 'gemini' && geminiQuota?.status === 'ready')) {
      healthStatus = 'healthy';
      healthLabel = '运行正常';
    } else {
      healthStatus = 'disabled';
      healthLabel = '未启用';
    }

    let status = 'unavailable';
    if (healthStatus === 'disabled') {
      status = 'disabled';
    } else if (matchedQl.length > 0 || healthStatus === 'degraded') {
      status = 'quota_limited';
    } else if (spec.family === 'gemini' && geminiQuota?.status === 'ready') {
      status = 'ready';
    } else if (availModels.length > 0 || requests > 0) {
      status = 'ready';
    }

    const base = {
      family: spec.family,
      name: spec.name,
      channel: spec.channel,
      status,
      healthStatus,
      healthLabel,
      availableModels: availModels.length,
      totalModels: matchedCatalog.length,
      modelIds: matchedCatalog.map((m) => m.id),
      unsyncedModels,
      boundRoleIds,
      requests,
      successfulRequests,
      failedRequests,
      inputTokens,
      outputTokens,
      totalTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheHitRate,
      localMessages,
      localTokens,
      quotaLimitedCount: matchedQl.length,
    };

    if (spec.family === 'gemini') {
      return {
        ...base,
        officialQuota: geminiQuota || {
          status: 'unavailable',
          source: 'agy-cli',
          planTier: '',
          fiveHour: null,
          weekly: null,
          fetchedAt: '',
          reason: '未查询官方额度',
          cooldownBlocked: false,
          cooldownRemainingSec: 0,
        },
      };
    }

    if (spec.family === 'codex') {
      return {
        ...base,
        gptQuota: gptQuota || {
          status: 'unavailable',
          source: 'host12-quota',
          plan: '',
          credits: null,
          unlimited: false,
          windows: [],
          fetchedAt: '',
          error: '',
        },
      };
    }

    if (spec.family === 'deepseek') {
      return {
        ...base,
        balance: deepseekBalance || {
          status: 'unconfigured',
          isAvailable: false,
          balanceInfos: [],
          fetchedAt: '',
          error: '',
        },
      };
    }

    return base;
  });
}

// =============================================================================
// HTTP Route Handler
// =============================================================================

export async function handleAgentChatRoutes(ctx) {
  const { req, res, url, pathname, db, dsh, user } = ctx;
  if (pathname !== '/api/agent-chat' && !pathname.startsWith('/api/agent-chat/')) {
    return false;
  }

  ensureAgentChatSchema(db);
  startArtifactRetentionTimer(db, ctx);
  const dispatchRoomHook = createRoomScheduleDispatcher({ db, dsh });
  if (ctx.scheduler && typeof ctx.scheduler.setDispatchRoomHook === 'function' && !boundSchedulers.has(ctx.scheduler)) {
    ctx.scheduler.setDispatchRoomHook(dispatchRoomHook);
    boundSchedulers.add(ctx.scheduler);
  }
  const method = String(req.method || 'GET').toUpperCase();
  const actor = user?.username || 'admin';
  liveDshSyncContext = { db, dsh };
  maybePrewarmLocalAcp(db, dsh);

  // 0. GET /api/agent-chat/events — Native Zero-Dependency SSE real-time push stream
  if (pathname === '/api/agent-chat/events' && method === 'GET') {
    attachAgentChatSseClient(req, res, { user });
    scheduleLiveDshSyncPump(db, dsh);
    return true;
  }

  // 1. GET /api/agent-chat/bootstrap
  if (pathname === '/api/agent-chat/bootstrap' && method === 'GET') {
    const includeArchived = parseBool(url.searchParams.get('includeArchived'), false);
    const includeSubagents = parseBool(url.searchParams.get('includeSubagents'), false);
    const roles = await dsh.fetchRoles({ includeRemote: true });
    const unreadMap = getRoomUnreadCountMap(db);
    const whereClauses = [];
    if (!includeArchived) whereClauses.push('archived = 0');
    if (!includeSubagents) whereClauses.push("kind != 'subagent'");
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rawRooms = db.db
      .prepare(`SELECT * FROM agent_chat_rooms ${whereSql} ORDER BY ${ROOMS_ORDER_BY_SQL}`)
      .all()
      .map(mapRoomRow);
    const rooms = enrichRoomsWithSessionStats(db, rawRooms, unreadMap);
    const subagentsByParent = buildSubagentsByParentMap(db, { includeArchived, unreadMap });
    const archivedSessionsCount = Number(
      db.db
        .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_rooms WHERE archived = 1 AND kind IN ('assistant', 'dm')")
        .get()?.cnt || 0
    );
    const totalUnreadCount = rooms.reduce(
      (sum, r) => sum + (r.archived ? 0 : Number(r.unreadCount || 0)),
      0
    );

    let planModels = null;
    let models = [];
    const publicConfig = getEnrichedPublicConfig(db, dsh);
    const liveReady = dsh.isLiveReady();
    const gatewayReady = Boolean(dsh.isModelGatewayChatReady?.());
    const demoMode = Boolean(ctx?.config?.demoMode);
    const aiEngineStatus = {
      mode: liveReady ? 'dsh' : gatewayReady ? 'model_gateway' : demoMode ? 'demo' : 'unconfigured',
      liveReady,
      gatewayReady,
      demoMode,
    };
    let connection = {
      mode: liveReady ? 'live' : gatewayReady ? 'model_gateway' : publicConfig.mode,
      connected: gatewayReady,
      latencyMs: 0,
    };

    let bootGwInfo = null;
    if (liveReady) {
      const start = Date.now();
      try {
        planModels = await dsh.listPlanModels();
        models = decoratePlanModels(planModels);
        connection = { mode: 'live', connected: true, latencyMs: Date.now() - start };
        if (publicConfig.hasModelGatewayKey) {
          try {
            bootGwInfo = await dsh.listGatewayModels({ forceRefresh: false });
            if (bootGwInfo.synced && Array.isArray(bootGwInfo.models)) {
              models = dsh._mergeGatewayModelsIntoCatalog(models, bootGwInfo.models);
            }
          } catch {
            // Optional gateway merge
          }
        }
      } catch (err) {
        planModels = null;
        models = await dsh.fetchModels();
        connection = { mode: 'live', connected: false, latencyMs: Date.now() - start, error: err?.message || '' };
      }
    } else {
      models = await dsh.fetchModels();
    }

    const bootDisabledSet = new Set(publicConfig.disabledModelIds || []);
    const annotatedBootModels = annotateModelsWithUserToggle(models, bootDisabledSet);
    const availableBootModels = annotatedBootModels.filter((m) => m && m.available !== false && m.enabled !== false);
    const enrichedRoles = await enrichRolesWithEffectiveModel(db, dsh, roles, models);
    const bootCachedQuota =
      typeof dsh.getCachedHost12QuotaSummary === 'function' ? dsh.getCachedHost12QuotaSummary() : null;
    if (!bootCachedQuota && liveReady && typeof dsh.fetchHost12QuotaSummary === 'function') {
      void dsh.fetchHost12QuotaSummary({ force: false }).catch(() => {});
    }
    const bootRouterSets = extractRouterCatalogSets(annotatedBootModels, {
      gwInfo: bootGwInfo,
      cachedGwModels: dsh.getCachedGatewayModels?.(),
      liveReady,
      gatewayAvailable: gatewayReady,
    });
    const routingStatus = buildRoutingStatusSnapshot({
      preset: publicConfig.autoRoutingPreset,
      quotaSummary: bootCachedQuota,
      availableGatewayIds: bootRouterSets.availableGatewayIds,
      availableDshIds: bootRouterSets.availableDshIds,
      disabledIds: publicConfig.disabledModelIds || [],
      circuitBreaker: defaultCircuitBreaker,
      liveReady,
      gatewayAvailable: gatewayReady,
    });

    sendJson(res, 200, {
      ok: true,
      config: publicConfig,
      connection,
      aiEngineStatus,
      mode: publicConfig.mode,
      roles: enrichedRoles,
      skills: listAllSkills(db),
      rooms,
      subagentsByParent,
      archivedSessionsCount,
      totalUnreadCount,
      assistantRoomId: ASSISTANT_ROOM_ID,
      defaultRoomId: DEFAULT_ROOM_ID,
      models: annotatedBootModels,
      managedModels: annotatedBootModels,
      availableModels: availableBootModels,
      planModels,
      routingStatus,
    });
    return true;
  }

  // 2. PUT /api/agent-chat/config
  if (pathname === '/api/agent-chat/config' && method === 'PUT') {
    const body = await readJsonBody(req);
    const updatedFields = [];

    const rawUrlInput = body.url !== undefined ? body.url : body.dshUrl;
    if (rawUrlInput !== undefined) {
      const cleanUrl = String(rawUrlInput ?? '').trim().replace(/\/+$/, '');
      if (!isValidHttpUrl(cleanUrl, { allowEmpty: false })) {
        return sendError(res, 400, 'DSH URL 格式无效，必须为合法的 http:// 或 https:// 地址');
      }
      upsertConfigKey(db, 'dsh_url', cleanUrl);
      dsh.invalidateProfilesCache?.();
      updatedFields.push('url');
    }

    if (body.clearToken === true) {
      upsertConfigKey(db, 'dsh_api_token', '');
      dsh.invalidateProfilesCache?.();
      updatedFields.push('apiToken(cleared)');
    } else if (typeof body.apiToken === 'string' && body.apiToken.trim()) {
      if (body.apiToken.length > 512 || /[\x00-\x1f\x7f\s]/.test(body.apiToken.trim())) {
        return sendError(res, 400, 'DSH API Token 格式无效');
      }
      upsertConfigKey(db, 'dsh_api_token', body.apiToken.trim());
      dsh.invalidateProfilesCache?.();
      updatedFields.push('apiToken');
    }

    if (body.tlsInsecure !== undefined) {
      upsertConfigKey(db, 'dsh_tls_insecure', parseBool(body.tlsInsecure, true) ? 'true' : 'false');
      updatedFields.push('tlsInsecure');
    }

    if (body.timeoutMs !== undefined) {
      const ms = clampInt(body.timeoutMs, 15000, 1000, 120000);
      upsertConfigKey(db, 'dsh_timeout_ms', String(ms));
      updatedFields.push('timeoutMs');
    }

    if (body.idleSplitMinutes !== undefined) {
      const mins = clampInt(body.idleSplitMinutes, 30, 1, 1440);
      upsertConfigKey(db, 'idle_split_minutes', String(mins));
      updatedFields.push('idleSplitMinutes');
    }

    if (body.continuousWindowSec !== undefined) {
      const sec = clampInt(body.continuousWindowSec, 180, 10, 3600);
      upsertConfigKey(db, 'continuous_window_sec', String(sec));
      updatedFields.push('continuousWindowSec');
    }

    if (body.contextBudgetTokens !== undefined) {
      const budget = clampInt(body.contextBudgetTokens, 12000, 1000, 128000);
      upsertConfigKey(db, 'context_budget_tokens', String(budget));
      updatedFields.push('contextBudgetTokens');
    }

    if (body.autoEgmReview !== undefined) {
      upsertConfigKey(db, 'auto_egm_review', parseBool(body.autoEgmReview, true) ? 'true' : 'false');
      updatedFields.push('autoEgmReview');
    }

    if (body.executionMode !== undefined) {
      const execMode = String(body.executionMode || '').trim();
      if (!VALID_EXECUTION_MODES.has(execMode)) {
        return sendError(res, 400, 'executionMode 必须为 dsh_acp、dsh_role 或 local_acp');
      }
      upsertConfigKey(db, 'execution_mode', execMode);
      if (execMode === 'local_acp') {
        maybePrewarmLocalAcp(db, dsh, { force: true });
      }
      updatedFields.push('executionMode');
    }

    if (body.defaultAcpModel !== undefined) {
      const modelId = String(body.defaultAcpModel ?? '').trim();
      if (modelId && (modelId.length > 150 || !ACP_MODEL_ID_RE.test(modelId))) {
        return sendError(res, 400, 'defaultAcpModel 格式无效');
      }
      upsertConfigKey(db, 'default_acp_model', modelId);
      updatedFields.push('defaultAcpModel');
    }

    if (body.autoRoutingPreset !== undefined) {
      const rawPreset = String(body.autoRoutingPreset ?? '').trim().toLowerCase();
      if (!ROUTING_PRESETS.includes(rawPreset)) {
        return sendError(res, 400, 'autoRoutingPreset 必须为 balanced、speed 或 free_first');
      }
      saveAutoRoutingPreset(db, rawPreset);
      updatedFields.push('autoRoutingPreset');
    }

    if (body.modelGatewayUrl !== undefined) {
      const cleanGwUrl = String(body.modelGatewayUrl ?? '').trim().replace(/\/+$/, '');
      if (cleanGwUrl && !isValidHttpUrl(cleanGwUrl, { allowEmpty: false })) {
        return sendError(res, 400, '模型网关地址格式无效，必须为合法的 http:// 或 https:// 地址');
      }
      upsertConfigKey(db, 'model_gateway_url', cleanGwUrl || 'https://192.168.31.12:4400');
      dsh.invalidateGatewayModelsCache?.();
      updatedFields.push('modelGatewayUrl');
    }

    if (body.clearModelGatewayKey === true) {
      upsertConfigKey(db, 'model_gateway_key', '');
      dsh.invalidateGatewayModelsCache?.();
      updatedFields.push('modelGatewayKey(cleared)');
    } else if (typeof body.modelGatewayKey === 'string' && body.modelGatewayKey.trim()) {
      const cleanKey = body.modelGatewayKey.trim();
      if (cleanKey.length > 512 || /[\x00-\x1f\x7f\s]/.test(cleanKey)) {
        return sendError(res, 400, '模型网关管理密钥格式无效');
      }
      upsertConfigKey(db, 'model_gateway_key', cleanKey);
      dsh.invalidateGatewayModelsCache?.();
      updatedFields.push('modelGatewayKey');
    }

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'update_config',
      target: 'dsh',
      detail: `Updated DSH config fields: ${updatedFields.join(', ') || 'none'}`,
    });

    sendJson(res, 200, {
      ok: true,
      config: getEnrichedPublicConfig(db, dsh),
    });
    return true;
  }

  // 3. POST /api/agent-chat/test-connection
  if (pathname === '/api/agent-chat/test-connection' && method === 'POST') {
    const body = await readJsonBody(req);
    const override = {};
    const rawTestUrl = body.url !== undefined ? body.url : body.dshUrl;
    if (rawTestUrl !== undefined && String(rawTestUrl).trim()) {
      override.url = String(rawTestUrl).trim();
    }
    if (typeof body.apiToken === 'string' && body.apiToken.trim()) {
      override.apiToken = body.apiToken.trim();
    }
    if (body.tlsInsecure !== undefined) {
      override.tlsInsecure = parseBool(body.tlsInsecure, true);
    }
    if (body.timeoutMs !== undefined) {
      override.timeoutMs = clampInt(body.timeoutMs, 15000, 1000, 120000);
    }

    const result = await dsh.testConnection(override);
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'test_connection',
      target: result.url || 'dsh',
      detail: result.ok
        ? `DSH reachable (${result.latencyMs}ms)`
        : `DSH unreachable: ${result.error || 'unknown'}`,
      status: result.ok ? 'ok' : 'error',
    });

    sendJson(res, 200, result);
    return true;
  }

  // 3b. GET /api/agent-chat/usage?days=7|30|90
  if (pathname === '/api/agent-chat/usage' && method === 'GET') {
    const reqUrl = url || new URL(req.url || pathname, 'http://localhost');
    const rawDays = reqUrl.searchParams.get('days');
    const days = rawDays === null || rawDays === '' ? 7 : Number(rawDays);
    if (!Number.isInteger(days) || !VALID_USAGE_DAYS.has(days)) {
      return sendError(res, 400, 'days 参数仅支持 7、30 或 90');
    }

    const publicConfig = getEnrichedPublicConfig(db, dsh);
    const roles = await dsh.fetchRoles({ includeRemote: true });
    const liveReady = dsh.isLiveReady();

    let sourceMode = 'demo';
    let gatewayUsage = null;
    let gatewayStatus = { status: 'demo', source: 'demo', error: '' };
    let catalog = [];

    const [geminiQuotaRes, gptQuotaRes, deepseekBalRes, gwModelsRes] = await Promise.allSettled([
      dsh.fetchGeminiOfficialQuota({ force: false }),
      typeof dsh.fetchGptQuota === 'function' ? dsh.fetchGptQuota({ force: false }) : Promise.resolve(null),
      dsh.fetchDeepSeekBalance({ force: false }),
      dsh.listGatewayModels({ forceRefresh: false }),
    ]);
    const gptQuota =
      gptQuotaRes.status === 'fulfilled' && gptQuotaRes.value
        ? gptQuotaRes.value
        : { status: 'unavailable', source: 'host12-quota', plan: '', credits: null, unlimited: false, windows: [], fetchedAt: '', error: '' };
    const geminiQuota =
      geminiQuotaRes.status === 'fulfilled'
        ? geminiQuotaRes.value
        : {
            status: 'unavailable',
            source: 'agy-cli',
            planTier: '',
            fiveHour: null,
            weekly: null,
            fetchedAt: nowIso(),
            reason: '官方只读额度查询暂不可用',
            cooldownBlocked: false,
            cooldownRemainingSec: 0,
          };
    const deepseekBalance =
      deepseekBalRes.status === 'fulfilled'
        ? deepseekBalRes.value
        : { status: 'unconfigured', isAvailable: false, balanceInfos: [], fetchedAt: '', error: '' };
    const gatewayModels =
      gwModelsRes.status === 'fulfilled'
        ? gwModelsRes.value
        : {
            ok: false,
            synced: false,
            configured: publicConfig.hasModelGatewayKey,
            url: publicConfig.modelGatewayUrl,
            models: [],
            error: '获取网关模型列表失败',
            fetchedAt: nowIso(),
          };

    if (liveReady) {
      const [usageRes, modelsRes] = await Promise.allSettled([
        dsh.fetchGatewayUsage(days),
        dsh.fetchModels({ forceRefresh: true }),
      ]);
      catalog = modelsRes.status === 'fulfilled' && Array.isArray(modelsRes.value) ? modelsRes.value : [];

      if (usageRes.status === 'fulfilled' && usageRes.value && typeof usageRes.value === 'object') {
        const raw = usageRes.value;
        if (raw.status === 'unavailable') {
          sourceMode = 'unavailable';
          gatewayUsage = normalizeGatewayUsage({ ...raw, status: 'unavailable' }, days);
          gatewayStatus = {
            status: 'unavailable',
            source: String(raw.source || 'litellm'),
            error: String(raw.error || raw.reason || '模型网关计量暂不可用'),
          };
        } else {
          sourceMode = 'live';
          gatewayUsage = normalizeGatewayUsage(raw, days);
          gatewayStatus = {
            status: gatewayUsage.status || 'ready',
            source: gatewayUsage.source || 'litellm',
            error: '',
          };
        }
      } else {
        sourceMode = 'unavailable';
        const errMsg = usageRes.status === 'rejected' ? usageRes.reason?.message || '获取模型网关统计失败' : '模型网关统计不可用';
        gatewayUsage = buildUnavailableGatewayUsage(days);
        gatewayStatus = {
          status: 'unavailable',
          source: 'litellm',
          error: errMsg,
        };
      }
    } else {
      sourceMode = 'demo';
      gatewayUsage = buildDemoGatewayUsage(days);
      gatewayStatus = { status: 'demo', source: 'demo-litellm', error: '' };
      const baseCatalog = await dsh.fetchModels();
      const seenIds = new Set(baseCatalog.map((m) => m.id));
      catalog = [
        ...baseCatalog,
        ...DEMO_USAGE_EXTRA_MODELS.filter((m) => !seenIds.has(m.id)).map((m) => ({ ...m })),
      ];
    }

    const gwCache = dsh.getCachedGatewayModels?.();
    let gatewayModelIds = Array.isArray(gwCache?.ids) ? [...gwCache.ids] : null;
    if (gatewayModels?.synced && Array.isArray(gatewayModels.models)) {
      const fromSynced = [];
      for (const gm of gatewayModels.models) {
        if (!gm || gm.blocked) continue;
        if (gm.modelName) fromSynced.push(gm.modelName);
        if (gm.providerModel) fromSynced.push(gm.providerModel);
      }
      gatewayModelIds = [...new Set([...(gatewayModelIds || []), ...fromSynced])];
    }
    const usageDisabledSet = new Set(publicConfig.disabledModelIds || []);
    catalog = annotateModelsWithUserToggle(annotateGatewaySync(catalog, gatewayModelIds), usageDisabledSet);
    const availableUsageModels = catalog.filter((m) => m && m.available !== false && m.enabled !== false);

    const { localUsage, quotaLimitedTasks } = aggregateLocalUsage(db, roles, days);
    const providerQuotas = buildProviderQuotas({
      catalog,
      gatewayUsage,
      localUsage,
      quotaLimitedTasks,
      roles,
      geminiQuota,
      gptQuota,
      deepseekBalance,
    });

    const usageGatewayAvailable = Boolean(dsh.isModelGatewayChatReady?.());
    const usageRouterSets = extractRouterCatalogSets(catalog, {
      gwInfo: gatewayModels,
      cachedGwModels: gwCache,
      liveReady,
      gatewayAvailable: usageGatewayAvailable,
    });
    const usageQuotaSummary =
      geminiQuota?.status === 'ready' || gptQuota?.status === 'ready' || deepseekBalance?.status === 'ready'
        ? {
            google: geminiQuota,
            gpt: gptQuota,
            deepseek: deepseekBalance,
          }
        : typeof dsh.getCachedHost12QuotaSummary === 'function'
          ? dsh.getCachedHost12QuotaSummary()
          : null;
    const routingStatus = buildRoutingStatusSnapshot({
      preset: publicConfig.autoRoutingPreset,
      quotaSummary: usageQuotaSummary,
      availableGatewayIds: usageRouterSets.availableGatewayIds,
      availableDshIds: usageRouterSets.availableDshIds,
      disabledIds: publicConfig.disabledModelIds || [],
      circuitBreaker: defaultCircuitBreaker,
      liveReady,
      gatewayAvailable: usageGatewayAvailable,
    });

    sendJson(res, 200, {
      ok: true,
      days,
      sourceMode,
      gatewayUrl: publicConfig.modelGatewayUrl,
      hasModelGatewayKey: publicConfig.hasModelGatewayKey,
      modelGatewayKeyMask: publicConfig.modelGatewayKeyMask,
      gatewayStatus,
      gatewayModelsSynced: Array.isArray(gatewayModelIds),
      gatewayModels,
      gatewayUsage,
      catalog,
      managedModels: catalog,
      availableModels: availableUsageModels,
      localUsage,
      quotaLimitedTasks,
      providerQuotas,
      routingStatus,
      config: publicConfig,
      roles,
    });
    return true;
  }

  // 3b-2. GET /api/agent-chat/models (merged DSH plan-models + active LiteLLM gateway models)
  if (pathname === '/api/agent-chat/models' && method === 'GET') {
    const reqUrl = url || new URL(req.url || pathname, 'http://localhost');
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    const rawModels = await dsh.fetchModels({ forceRefresh });
    const publicConfig = getEnrichedPublicConfig(db, dsh);
    const disabledSet = new Set(publicConfig.disabledModelIds || []);
    const models = annotateModelsWithUserToggle(rawModels, disabledSet);
    const availableModels = models.filter((m) => m && m.available !== false && m.enabled !== false);
    sendJson(res, 200, {
      ok: true,
      models,
      managedModels: models,
      availableModels,
      config: publicConfig,
    });
    return true;
  }

  // 3b-2b. POST /api/agent-chat/models/toggle (enable/disable single or batch models across ACP & Gateway)
  if (pathname === '/api/agent-chat/models/toggle' && method === 'POST') {
    const body = await readJsonBody(req);
    if (typeof body.enabled !== 'boolean') {
      return sendError(res, 400, 'enabled 必须为布尔值 true 或 false');
    }
    const rawTargets = Array.isArray(body.modelIds)
      ? body.modelIds
      : body.modelId !== undefined
        ? [body.modelId]
        : [];
    const targets = [...new Set(rawTargets.map((id) => String(id ?? '').trim()).filter(Boolean))];
    if (targets.length === 0) {
      return sendError(res, 400, '必须提供 modelId 或非空 modelIds 数组');
    }
    const invalidTarget = targets.find((id) => !ACP_MODEL_ID_RE.test(id));
    if (invalidTarget) {
      return sendError(res, 400, `无效的模型 ID：${invalidTarget}`);
    }

    const baseCatalog = await dsh.fetchModels({ forceRefresh: false });
    const seenIds = new Set(baseCatalog.map((m) => m.id));
    const catalog = dsh.isLiveReady()
      ? baseCatalog
      : [
          ...baseCatalog,
          ...DEMO_USAGE_EXTRA_MODELS.filter((m) => !seenIds.has(m.id)).map((m) => ({ ...m })),
        ];

    const prevIds = getDisabledModelIds(db);
    const prevSet = new Set(prevIds);
    const nextSet = new Set(prevIds);

    if (body.enabled === false) {
      for (const id of targets) nextSet.add(id);
      const availCatalogIds = catalog
        .filter((m) => m && m.id && m.available !== false)
        .map((m) => m.id);
      if (availCatalogIds.length > 0 && availCatalogIds.every((id) => nextSet.has(id))) {
        return sendError(res, 409, '至少需要保留 1 个已启用的可用模型');
      }
    } else {
      for (const id of targets) nextSet.delete(id);
    }

    let changedCount = 0;
    for (const id of targets) {
      if (prevSet.has(id) !== nextSet.has(id)) {
        changedCount += 1;
      }
    }

    const disabledModelIds = saveDisabledModelIds(db, [...nextSet]);

    // Auto-fallback defaultAcpModel if it was just disabled
    let defaultModelFallback = '';
    if (body.enabled === false) {
      const currentDefault = String(dsh.getEffectiveConfig()?.defaultAcpModel || '').trim();
      if (currentDefault && nextSet.has(currentDefault)) {
        const fallback = catalog.find(
          (m) => m && m.id && m.available !== false && !nextSet.has(m.id)
        );
        if (fallback?.id) {
          upsertConfigKey(db, 'default_acp_model', fallback.id);
          defaultModelFallback = fallback.id;
        }
      }
    }

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'toggle_models',
      target: targets.slice(0, 6).join(','),
      detail: `Set enabled=${body.enabled} for ${targets.length} model(s), changed=${changedCount}${defaultModelFallback ? `, defaultFallback=${defaultModelFallback}` : ''}`,
    });

    const updatedConfig = getEnrichedPublicConfig(db, dsh);
    const managedModels = annotateModelsWithUserToggle(catalog, nextSet);
    const availableModels = managedModels.filter((m) => m && m.available !== false && m.enabled !== false);

    sendJson(res, 200, {
      ok: true,
      enabled: body.enabled,
      disabledModelIds,
      changedCount,
      ...(defaultModelFallback
        ? { defaultModelFallback, message: `原默认模型已停用，已自动切换为 ${defaultModelFallback}` }
        : {}),
      managedModels,
      availableModels,
      config: updatedConfig,
    });
    return true;
  }

  // 3b-3. LiteLLM Gateway Bidirectional Model Management: GET / POST /api/agent-chat/gateway-models
  if (pathname === '/api/agent-chat/gateway-models') {
    if (method === 'GET') {
      const reqUrl = url || new URL(req.url || pathname, 'http://localhost');
      const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
      const result = await dsh.listGatewayModels({ forceRefresh });
      sendJson(res, 200, {
        ...result,
        hasModelGatewayKey: dsh.getPublicConfig().hasModelGatewayKey,
      });
      return true;
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const result = await dsh.addGatewayModel(body);
      const catalog = await dsh.fetchModels({ forceRefresh: true });
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'add_gateway_model',
        target: result.modelName || result.id,
        detail: `Added LiteLLM gateway model "${result.modelName}" (id=${result.id}, provider=${String(body.providerModel || body.litellmModel || body.litellm_params?.model || '').slice(0, 80)})`,
      });
      sendJson(res, 201, { ...result, catalog });
      return true;
    }
  }

  // 3b-4. POST /api/agent-chat/gateway-models/:id/block
  const gwBlockMatch = pathname.match(/^\/api\/agent-chat\/gateway-models\/(.+)\/block$/);
  if (gwBlockMatch && method === 'POST') {
    const modelId = safeDecodeURIComponent(gwBlockMatch[1]).trim();
    const body = await readJsonBody(req);
    if (typeof body.blocked !== 'boolean') {
      return sendError(res, 400, 'blocked 必须为布尔值 true 或 false');
    }
    let affectedModelName = '';
    if (body.blocked) {
      try {
        const preList = await dsh.listGatewayModels({ forceRefresh: false });
        const matched = (preList?.models || []).find((m) => m.id === modelId || m.modelName === modelId);
        if (matched?.modelName) affectedModelName = matched.modelName;
      } catch {
        // ignore pre-lookup failure
      }
    }
    const result = await dsh.setGatewayModelBlocked(modelId, body.blocked);
    const catalog = await dsh.fetchModels({ forceRefresh: true });
    if (body.blocked) {
      const postMatched = (result?.models || []).find((m) => m.id === modelId || m.modelName === modelId);
      const unavailableNames = [modelId, affectedModelName, postMatched?.modelName].filter(Boolean);
      fallbackUnavailableModelBindings(db, catalog, unavailableNames);
    }
    const rawRolesAfterBlock = await dsh.fetchRoles({ includeRemote: true });
    const roles = await enrichRolesWithEffectiveModel(db, dsh, rawRolesAfterBlock, catalog);
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: body.blocked ? 'block_gateway_model' : 'unblock_gateway_model',
      target: modelId,
      detail: `${body.blocked ? 'Blocked' : 'Unblocked'} LiteLLM gateway model ${modelId}`,
    });
    sendJson(res, 200, { ...result, catalog, config: getEnrichedPublicConfig(db, dsh), roles });
    return true;
  }

  // 3b-5. PATCH / DELETE /api/agent-chat/gateway-models/:id
  const gwModelMatch = pathname.match(/^\/api\/agent-chat\/gateway-models\/(.+)$/);
  if (gwModelMatch) {
    const modelId = safeDecodeURIComponent(gwModelMatch[1]).trim();
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const result = await dsh.updateGatewayModel(modelId, body);
      const catalog = await dsh.fetchModels({ forceRefresh: true });
      const touched = Object.keys(body || {}).filter((k) => k !== 'apiKey' && k !== 'api_key');
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'update_gateway_model',
        target: modelId,
        detail: `Updated LiteLLM gateway model ${modelId} (fields=${touched.join(',') || 'params'})`,
      });
      sendJson(res, 200, { ...result, catalog });
      return true;
    }
    if (method === 'DELETE') {
      let deletedModelName = '';
      try {
        const preList = await dsh.listGatewayModels({ forceRefresh: false });
        const matched = (preList?.models || []).find((m) => m.id === modelId || m.modelName === modelId);
        if (matched?.modelName) deletedModelName = matched.modelName;
      } catch {
        // ignore pre-lookup failure
      }
      const result = await dsh.deleteGatewayModel(modelId);
      const catalog = await dsh.fetchModels({ forceRefresh: true });
      fallbackUnavailableModelBindings(db, catalog, [modelId, deletedModelName].filter(Boolean));
      const rawRolesAfterDel = await dsh.fetchRoles({ includeRemote: true });
      const roles = await enrichRolesWithEffectiveModel(db, dsh, rawRolesAfterDel, catalog);
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'delete_gateway_model',
        target: modelId,
        detail: `Deleted LiteLLM gateway model ${modelId}`,
      });
      sendJson(res, 200, { ...result, catalog, config: getEnrichedPublicConfig(db, dsh), roles });
      return true;
    }
  }

  // 3c. POST /api/agent-chat/usage/probe-gateway
  if (pathname === '/api/agent-chat/usage/probe-gateway' && method === 'POST') {
    const body = await readJsonBody(req);
    const override = {};
    if (typeof body.modelGatewayUrl === 'string' && body.modelGatewayUrl.trim()) {
      override.modelGatewayUrl = body.modelGatewayUrl.trim();
    }
    if (body.tlsInsecure !== undefined) {
      override.tlsInsecure = parseBool(body.tlsInsecure, true);
    }
    if (typeof body.modelGatewayKey === 'string' && body.modelGatewayKey.trim()) {
      override.modelGatewayKey = body.modelGatewayKey.trim();
    }

    const result = await dsh.probeModelGateway(override);
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'probe_model_gateway',
      target: result.url || 'model_gateway',
      detail: result.ok
        ? `Model gateway reachable (${result.latencyMs}ms, models=${result.modelCount})`
        : `Model gateway probe failed: ${result.error || 'unknown'}`,
      status: result.ok ? 'ok' : 'error',
    });

    sendJson(res, 200, result);
    return true;
  }

  // 3d. POST /api/agent-chat/usage/refresh-gemini-quota
  if (pathname === '/api/agent-chat/usage/refresh-gemini-quota' && method === 'POST') {
    const quota = await dsh.fetchGeminiOfficialQuota({ force: true });
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'refresh_gemini_quota',
      target: 'gemini',
      detail: quota.cooldownBlocked
        ? `Cooldown active (${quota.cooldownRemainingSec}s)`
        : `Gemini quota status=${quota.status}, tier=${quota.planTier || 'unknown'}`,
      status: quota.status === 'ready' || quota.cooldownBlocked ? 'ok' : 'error',
    });
    sendJson(res, 200, {
      ok: quota.status === 'ready',
      quota,
      cooldownBlocked: Boolean(quota.cooldownBlocked),
      cooldownRemainingSec: Number(quota.cooldownRemainingSec || 0),
    });
    return true;
  }

  // 3e. POST /api/agent-chat/usage/set-default-model
  if (pathname === '/api/agent-chat/usage/set-default-model' && method === 'POST') {
    const body = await readJsonBody(req);
    const rawModel = String(body.model ?? '').trim();
    const roleId = String(body.roleId ?? '').trim();

    if (!roleId && !rawModel) {
      return sendError(res, 400, 'model 不能为空');
    }
    if (rawModel && rawModel !== 'dsh-auto' && (rawModel.length > 150 || !ACP_MODEL_ID_RE.test(rawModel))) {
      return sendError(res, 400, '无效的模型 ID');
    }
    const cleanModel = rawModel === 'dsh-auto' ? '' : rawModel;

    if (roleId) {
      if (!SAFE_ID_RE.test(roleId)) {
        return sendError(res, 400, '无效的角色 ID');
      }
      const currentRoles = await dsh.fetchRoles({ includeRemote: true });
      const existing = currentRoles.find((r) => r.id === roleId);
      if (!existing) {
        return sendError(res, 404, `角色 ${roleId} 不存在`);
      }
      const ts = nowIso();
      const boundAutoModelInt =
        body.autoModel !== undefined
          ? parseBool(body.autoModel, true)
            ? 1
            : 0
          : cleanModel
            ? 0
            : 1;
      db.db
        .prepare(`
          INSERT INTO agent_chat_role_prefs (
            role_id, name, desc, definition, avatar, color, keywords_json,
            default_model, auto_model, enabled, is_custom, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(role_id) DO UPDATE SET
            default_model = excluded.default_model,
            auto_model = excluded.auto_model,
            updated_at = excluded.updated_at
        `)
        .run(
          roleId,
          existing.name,
          existing.desc || '',
          existing.definition || '',
          existing.avatar || roleId,
          existing.color || '#64748b',
          JSON.stringify(Array.isArray(existing.keywords) ? existing.keywords : []),
          cleanModel,
          boundAutoModelInt,
          existing.enabled !== false ? 1 : 0,
          existing.builtin ? 0 : 1,
          ts
        );
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'set_role_model',
        target: roleId,
        detail: `Bound role ${existing.name}(${roleId}) model to ${cleanModel || 'dsh-auto'}`,
      });
    } else {
      upsertConfigKey(db, 'default_acp_model', cleanModel);
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'set_default_model',
        target: 'default_acp_model',
        detail: `Set global defaultAcpModel to ${cleanModel}`,
      });
    }

    const rawUpdatedRoles = await dsh.fetchRoles({ includeRemote: true });
    const updatedRoles = await enrichRolesWithEffectiveModel(db, dsh, rawUpdatedRoles);
    sendJson(res, 200, {
      ok: true,
      model: cleanModel,
      roleId,
      config: getEnrichedPublicConfig(db, dsh),
      roles: updatedRoles,
    });
    return true;
  }

  // 3f. POST /api/agent-chat/usage/resume-quota/:tid
  const resumeQuotaMatch = pathname.match(/^\/api\/agent-chat\/usage\/resume-quota\/([^/]+)$/);
  if (resumeQuotaMatch && method === 'POST') {
    const tid = safeDecodeURIComponent(resumeQuotaMatch[1]).trim();
    if (!SAFE_TASK_ID_RE.test(tid)) {
      return sendError(res, 400, '无效的 DSH 任务 ID');
    }
    const ts = nowIso();
    let result = null;
    if (dsh.isLiveReady()) {
      result = await dsh.resumeQuotaTask(tid);
      db.db
        .prepare("UPDATE agent_chat_messages SET status = 'queued', updated_at = ? WHERE (dsh_task_id = ? OR id = ?) AND status = 'quota_limited'")
        .run(ts, tid, tid);
    } else {
      const info = db.db
        .prepare("UPDATE agent_chat_messages SET status = 'queued', updated_at = ? WHERE (dsh_task_id = ? OR id = ?) AND status = 'quota_limited'")
        .run(ts, tid, tid);
      result = { ok: true, id: tid, status: 'queued', mode: 'demo', updated: Number(info?.changes || 0) };
    }

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'resume_quota_task',
      target: tid,
      detail: `Resumed quota-limited task ${tid}`,
    });

    const resumedRow = db.db
      .prepare('SELECT id, room_id FROM agent_chat_messages WHERE dsh_task_id = ? OR id = ? LIMIT 1')
      .get(tid, tid);
    if (resumedRow) {
      emitAgentChatEvent('message_updated', {
        roomId: resumedRow.room_id,
        messageId: resumedRow.id,
        status: 'queued',
        at: ts,
      });
      emitAgentChatEvent('rooms_changed', { roomId: resumedRow.room_id, action: 'resume_quota', at: ts });
      if (dsh.isLiveReady()) {
        scheduleLiveDshSyncPump(db, dsh, { immediate: true });
      }
    }

    sendJson(res, 200, { ok: true, id: tid, result });
    return true;
  }

  // 4. GET /api/agent-chat/roles & POST /api/agent-chat/roles
  if (pathname === '/api/agent-chat/roles') {
    if (method === 'GET') {
      const rawRoles = await dsh.fetchRoles({ includeRemote: true });
      const roles = await enrichRolesWithEffectiveModel(db, dsh, rawRoles);
      sendJson(res, 200, { ok: true, roles });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body.name ?? '').trim();
      if (!name || name.length > 32) {
        return sendError(res, 400, '角色名称必填且不超过 32 个字符');
      }
      const desc = String(body.desc ?? body.roleDesc ?? '').trim().slice(0, 500);
      const definition = String(body.definition ?? desc).trim().slice(0, 500);
      const rawAvatar = String(body.avatar ?? 'custom').trim();
      const avatarPathMatch = rawAvatar.match(
        /^\/avatars\/roles\/([a-zA-Z0-9_-]{1,40})\.(?:png|jpg|jpeg|webp|svg)(?:\?[a-zA-Z0-9_=-]{1,32})?$/i
      );
      const avatar = avatarPathMatch
        ? avatarPathMatch[1].toLowerCase()
        : /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{16,180000}$/.test(rawAvatar)
          ? rawAvatar
          : rawAvatar.replace(/[\x00-\x1f\x7f<>"]/g, '').slice(0, 48) || 'custom';
      const color = String(body.color ?? '#64748b').trim().slice(0, 24) || '#64748b';
      const keywords = normalizeKeywords(body.keywords);
      const rawModel = String(body.defaultModel ?? body.model ?? '').trim().slice(0, 80);
      const defaultModel = rawModel === 'dsh-auto' ? '' : rawModel;
      const enabled = parseBool(body.enabled, true);

      let roleId = String(body.id ?? '').trim();
      if (!roleId) {
        // Compatible with DSH custom profile id rule: qx-[0-9a-f]{32}
        roleId = `qx-${crypto.randomBytes(16).toString('hex')}`;
      }
      if (!SAFE_ID_RE.test(roleId) || roleId === 'chief') {
        return sendError(res, 400, '角色 ID 格式无效或不允许覆盖 chief');
      }

      const existingBuiltin = BUILTIN_DSH_ROLES.find((r) => r.id === roleId);
      if (existingBuiltin) {
        return sendError(res, 409, `角色 ID ${roleId} 已为内置角色，请使用更新接口`);
      }

      const ts = nowIso();
      const createThoughtLevel = normalizeRoleThoughtLevel(body.thoughtLevel);
      const createAllowSelfEscalationInt =
        body.allowSelfEscalation !== undefined ? (parseBool(body.allowSelfEscalation, false) ? 1 : 0) : 0;
      const createAutoModelInt =
        body.autoModel !== undefined
          ? parseBool(body.autoModel, true)
            ? 1
            : 0
          : defaultModel
            ? 0
            : 1;
      db.db
        .prepare(`
          INSERT INTO agent_chat_role_prefs (
            role_id, name, desc, definition, avatar, color, keywords_json,
            default_model, auto_model, allow_self_escalation, thought_level, enabled, is_custom, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT(role_id) DO UPDATE SET
            name = excluded.name,
            desc = excluded.desc,
            definition = excluded.definition,
            avatar = excluded.avatar,
            color = excluded.color,
            keywords_json = excluded.keywords_json,
            default_model = excluded.default_model,
            auto_model = excluded.auto_model,
            allow_self_escalation = excluded.allow_self_escalation,
            thought_level = excluded.thought_level,
            enabled = excluded.enabled,
            updated_at = excluded.updated_at
        `)
        .run(
          roleId,
          name,
          desc,
          definition,
          avatar,
          color,
          JSON.stringify(keywords),
          defaultModel,
          createAutoModelInt,
          createAllowSelfEscalationInt,
          createThoughtLevel,
          enabled ? 1 : 0,
          ts
        );

      let remoteSynced = false;
      if (dsh.isLiveReady() && definition && desc) {
        try {
          const remoteAvatarMatch = String(avatar).match(/^\/avatars\/roles\/([a-zA-Z0-9_-]{1,32})\./i);
          const remoteAvatar = remoteAvatarMatch
            ? remoteAvatarMatch[1].toLowerCase()
            : /^[a-zA-Z0-9_-]{1,32}$/.test(avatar)
              ? avatar
              : 'custom';
          await dsh.saveProfile({ id: roleId, name, definition, desc, avatar: remoteAvatar });
          remoteSynced = true;
        } catch {
          remoteSynced = false;
        }
      }

      if (body.skillIds !== undefined || body.skills !== undefined) {
        syncRoleSkillBindings(db, roleId, { skillIds: body.skillIds, skills: body.skills });
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'create_role',
        target: roleId,
        detail: `Created role ${name} (remoteSynced=${remoteSynced})`,
      });

      const rawCreatedRoles = await dsh.fetchRoles({ includeRemote: true });
      const roles = await enrichRolesWithEffectiveModel(db, dsh, rawCreatedRoles);
      const role = roles.find((r) => r.id === roleId);
      sendJson(res, 201, { ok: true, role, remoteSynced });
      return true;
    }
  }

  // 5. PUT / PATCH /api/agent-chat/roles/:id
  const roleMatch = pathname.match(/^\/api\/agent-chat\/roles\/([^/]+)$/);
  if (roleMatch && (method === 'PUT' || method === 'PATCH')) {
    const roleId = safeDecodeURIComponent(roleMatch[1]).trim();
    if (!SAFE_ID_RE.test(roleId)) {
      return sendError(res, 400, '无效的角色 ID');
    }

    const currentRoles = await dsh.fetchRoles({ includeRemote: true });
    const existing = currentRoles.find((r) => r.id === roleId);
    if (!existing) {
      return sendError(res, 404, `角色 ${roleId} 不存在`);
    }

    const body = await readJsonBody(req);
    const name = body.name !== undefined ? String(body.name).trim().slice(0, 32) : existing.name;
    if (!name) return sendError(res, 400, '角色名称不能为空');
    const descInput = body.desc !== undefined ? body.desc : body.roleDesc;
    const desc = descInput !== undefined ? String(descInput).trim().slice(0, 500) : existing.desc;
    const definition =
      body.definition !== undefined ? String(body.definition).trim().slice(0, 500) : existing.definition;
    const rawPutAvatar = body.avatar !== undefined ? String(body.avatar).trim() : '';
    const putAvatarPathMatch = rawPutAvatar.match(
      /^\/avatars\/roles\/([a-zA-Z0-9_-]{1,40})\.(?:png|jpg|jpeg|webp|svg)(?:\?[a-zA-Z0-9_=-]{1,32})?$/i
    );
    const avatar =
      body.avatar !== undefined
        ? (putAvatarPathMatch
            ? putAvatarPathMatch[1].toLowerCase()
            : /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{16,180000}$/.test(rawPutAvatar)
              ? rawPutAvatar
              : rawPutAvatar.replace(/[\x00-\x1f\x7f<>"]/g, '').slice(0, 48) || existing.avatar)
        : existing.avatar;
    const color =
      body.color !== undefined ? String(body.color).trim().slice(0, 24) || existing.color : existing.color;
    const keywords = body.keywords !== undefined ? normalizeKeywords(body.keywords) : existing.keywords;
    const rawModelInput = body.defaultModel !== undefined ? body.defaultModel : body.model;
    const defaultModel =
      rawModelInput !== undefined
        ? (String(rawModelInput).trim() === 'dsh-auto' ? '' : String(rawModelInput).trim().slice(0, 80))
        : existing.defaultModel || '';
    const enabled = body.enabled !== undefined ? parseBool(body.enabled, true) : existing.enabled !== false;
    const nextThoughtLevel =
      body.thoughtLevel !== undefined
        ? normalizeRoleThoughtLevel(body.thoughtLevel)
        : normalizeRoleThoughtLevel(existing.thoughtLevel);
    const nextAllowSelfEscalationInt =
      body.allowSelfEscalation !== undefined
        ? parseBool(body.allowSelfEscalation, false)
          ? 1
          : 0
        : existing.allowSelfEscalation === true
          ? 1
          : 0;
    const nextAutoModelInt =
      body.autoModel !== undefined
        ? parseBool(body.autoModel, true)
          ? 1
          : 0
        : rawModelInput !== undefined
          ? defaultModel
            ? 0
            : 1
          : existing.autoModel === false
            ? 0
            : existing.autoModel === true
              ? 1
              : null;

    const ts = nowIso();
    db.db
      .prepare(`
        INSERT INTO agent_chat_role_prefs (
          role_id, name, desc, definition, avatar, color, keywords_json,
          default_model, auto_model, allow_self_escalation, thought_level, enabled, is_custom, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(role_id) DO UPDATE SET
          name = excluded.name,
          desc = excluded.desc,
          definition = excluded.definition,
          avatar = excluded.avatar,
          color = excluded.color,
          keywords_json = excluded.keywords_json,
          default_model = excluded.default_model,
          auto_model = excluded.auto_model,
          allow_self_escalation = excluded.allow_self_escalation,
          thought_level = excluded.thought_level,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `)
      .run(
        roleId,
        name,
        desc,
        definition,
        avatar,
        color,
        JSON.stringify(keywords),
        defaultModel,
        nextAutoModelInt,
        nextAllowSelfEscalationInt,
        nextThoughtLevel,
        enabled ? 1 : 0,
        existing.builtin ? 0 : 1,
        ts
      );

    let remoteSynced = false;
    if (dsh.isLiveReady() && roleId !== 'chief' && (body.name !== undefined || body.desc !== undefined || body.definition !== undefined || body.avatar !== undefined)) {
      try {
        const remoteAvatarMatch = String(avatar).match(/^\/avatars\/roles\/([a-zA-Z0-9_-]{1,32})\./i);
        const remoteAvatar = remoteAvatarMatch
          ? remoteAvatarMatch[1].toLowerCase()
          : /^[a-zA-Z0-9_-]{1,32}$/.test(avatar)
            ? avatar
            : 'custom';
        await dsh.saveProfile({ id: roleId, name, definition: definition || desc || name, desc: desc || name, avatar: remoteAvatar });
        remoteSynced = true;
      } catch {
        remoteSynced = false;
      }
    }

    if (body.skillIds !== undefined || body.skills !== undefined) {
      syncRoleSkillBindings(db, roleId, { skillIds: body.skillIds, skills: body.skills });
    }

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'update_role',
      target: roleId,
      detail: `Updated role ${name} (enabled=${enabled}, keywords=${keywords.length})`,
    });

    const rawUpdatedRolesById = await dsh.fetchRoles({ includeRemote: true });
    const roles = await enrichRolesWithEffectiveModel(db, dsh, rawUpdatedRolesById);
    const role = roles.find((r) => r.id === roleId);
    sendJson(res, 200, { ok: true, role, remoteSynced });
    return true;
  }

  // 5b. Skill Management Center: GET/POST /api/agent-chat/skills & PUT/DELETE /api/agent-chat/skills/:id
  if (pathname === '/api/agent-chat/skills') {
    if (method === 'GET') {
      sendJson(res, 200, { ok: true, skills: listAllSkills(db) });
      return true;
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const hasMarkdown = typeof body.markdown === 'string' && body.markdown.trim().length > 0;
      const parsedMd = hasMarkdown ? parseSkillMarkdown(body.markdown) : null;

      const name = String(body.name ?? parsedMd?.name ?? '').trim().slice(0, 64);
      if (!name) {
        return sendError(res, 400, 'Skill 名称必填');
      }
      const instruction = String(body.instruction ?? parsedMd?.instruction ?? '').trim().slice(0, 12000);
      if (!instruction) {
        return sendError(res, 400, 'Skill 指令内容（instruction）必填');
      }
      const rawCmd = String(body.command ?? parsedMd?.command ?? '').trim().slice(0, 32);
      const command = rawCmd ? (rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`) : '';
      const category = String(body.category ?? parsedMd?.category ?? 'general').trim().slice(0, 32) || 'general';
      const description = String(body.description ?? parsedMd?.description ?? '').trim().slice(0, 400);
      const enabled = parseBool(body.enabled, true);
      const roleIds = normalizeSkillRoleIds(body.roleIds ?? body.role_ids ?? []);
      const source = body.source === 'imported' || hasMarkdown ? 'imported' : 'custom';

      const id = generateId('skill');
      const ts = nowIso();
      db.db
        .prepare(`
          INSERT INTO agent_chat_skills (
            id, name, command, category, description, instruction, enabled, role_ids_json, source, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          name,
          command,
          category,
          description,
          instruction,
          enabled ? 1 : 0,
          JSON.stringify(roleIds),
          source,
          ts,
          ts
        );

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'create_skill',
        target: id,
        detail: `Created skill "${name}" (source=${source}, roles=[${roleIds.join(',')}])`,
      });

      sendJson(res, 201, { ok: true, skill: getSkillById(db, id), skills: listAllSkills(db) });
      return true;
    }
  }

  const skillItemMatch = pathname.match(/^\/api\/agent-chat\/skills\/([^/]+)$/);
  if (skillItemMatch) {
    const skillId = safeDecodeURIComponent(skillItemMatch[1]).trim();
    const existingSkill = getSkillById(db, skillId);
    if (!existingSkill) {
      return sendError(res, 404, `Skill ${skillId} 不存在`);
    }

    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(req);
      const parsedMd =
        typeof body.markdown === 'string' && body.markdown.trim()
          ? parseSkillMarkdown(body.markdown)
          : null;
      const name = String(body.name ?? parsedMd?.name ?? existingSkill.name).trim().slice(0, 64);
      if (!name) return sendError(res, 400, 'Skill 名称不能为空');
      const instruction = String(
        body.instruction ?? parsedMd?.instruction ?? existingSkill.instruction
      )
        .trim()
        .slice(0, 12000);
      if (!instruction) return sendError(res, 400, 'Skill 指令内容不能为空');
      const rawCmd =
        body.command !== undefined
          ? String(body.command ?? '').trim().slice(0, 32)
          : parsedMd?.command || existingSkill.command;
      const command = rawCmd ? (rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`) : '';
      const category =
        String(body.category ?? parsedMd?.category ?? existingSkill.category).trim().slice(0, 32) || 'general';
      const description = String(
        body.description ?? parsedMd?.description ?? existingSkill.description
      )
        .trim()
        .slice(0, 400);
      const enabled = body.enabled !== undefined ? parseBool(body.enabled, true) : existingSkill.enabled;
      const roleIds =
        body.roleIds !== undefined || body.role_ids !== undefined
          ? normalizeSkillRoleIds(body.roleIds ?? body.role_ids)
          : existingSkill.roleIds;
      const ts = nowIso();

      db.db
        .prepare(`
          UPDATE agent_chat_skills
          SET name = ?, command = ?, category = ?, description = ?, instruction = ?,
              enabled = ?, role_ids_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          name,
          command,
          category,
          description,
          instruction,
          enabled ? 1 : 0,
          JSON.stringify(roleIds),
          ts,
          skillId
        );

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'update_skill',
        target: skillId,
        detail: `Updated skill "${name}" (enabled=${enabled}, roles=[${roleIds.join(',')}])`,
      });

      sendJson(res, 200, { ok: true, skill: getSkillById(db, skillId), skills: listAllSkills(db) });
      return true;
    }

    if (method === 'DELETE') {
      db.db.prepare('DELETE FROM agent_chat_skills WHERE id = ?').run(skillId);
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'delete_skill',
        target: skillId,
        detail: `Deleted skill "${existingSkill.name}"`,
      });
      sendJson(res, 200, { ok: true, deletedId: skillId, skills: listAllSkills(db) });
      return true;
    }
  }

  // 6. GET /api/agent-chat/rooms & POST /api/agent-chat/rooms
  if (pathname === '/api/agent-chat/rooms') {
    if (method === 'GET') {
      const includeArchived = parseBool(url.searchParams.get('includeArchived'), false);
      const includeSubagents = parseBool(url.searchParams.get('includeSubagents'), false);
      const unreadMap = getRoomUnreadCountMap(db);
      const whereClauses = [];
      if (!includeArchived) whereClauses.push('archived = 0');
      if (!includeSubagents) whereClauses.push("kind != 'subagent'");
      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const rawRooms = db.db
        .prepare(`SELECT * FROM agent_chat_rooms ${whereSql} ORDER BY ${ROOMS_ORDER_BY_SQL}`)
        .all()
        .map(mapRoomRow);
      const rooms = enrichRoomsWithSessionStats(db, rawRooms, unreadMap);
      const subagentsByParent = buildSubagentsByParentMap(db, { includeArchived, unreadMap });
      const totalUnreadCount = rooms.reduce(
        (sum, r) => sum + (r.archived ? 0 : Number(r.unreadCount || 0)),
        0
      );
      sendJson(res, 200, { ok: true, rooms, subagentsByParent, totalUnreadCount });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const name = sanitizeChannelName(body.name);
      if (!name || name.length > 64) {
        return sendError(res, 400, '房间名称必填且不超过 64 个字符');
      }
      const description = String(body.description ?? body.topic ?? '').trim().slice(0, 300);
      const allRoles = await dsh.fetchRoles({ includeRemote: true });
      const validRoleIds = new Set(allRoles.map((r) => r.id));

      const rawMembersInput = Array.isArray(body.memberRoleIds)
        ? body.memberRoleIds
        : Array.isArray(body.members)
          ? body.members
          : BUILTIN_DSH_ROLES.map((r) => r.id);
      const memberRoleIds = [...new Set(rawMembersInput.map((id) => String(id).trim()).filter((id) => validRoleIds.has(id)))];
      if (memberRoleIds.length === 0) {
        memberRoleIds.push('chief', 'developer');
      }
      if (!memberRoleIds.includes('chief') && validRoleIds.has('chief')) {
        memberRoleIds.unshift('chief');
      }

      const defaultRoleId = validRoleIds.has(String(body.defaultRoleId || '').trim())
        ? String(body.defaultRoleId).trim()
        : memberRoleIds.find((id) => id !== 'chief') || 'developer';

      const eff = dsh.getEffectiveConfig();
      const autoEgmReview = parseBool(body.autoEgmReview, eff.autoEgmReview);
      const teamMode = parseBool(body.teamMode, false);
      const contextBudgetTokens = clampInt(body.contextBudgetTokens, eff.contextBudgetTokens, 1000, 128000);
      const continuousWindowSec = clampInt(body.continuousWindowSec, eff.continuousWindowSec, 10, 3600);
      const idleSplitMinutes = clampInt(body.idleSplitMinutes, eff.idleSplitMinutes, 1, 1440);
      const pinned = parseBool(body.pinned, false);

      const id = generateId('room');
      const ts = nowIso();
      db.db
        .prepare(`
          INSERT INTO agent_chat_rooms (
            id, name, description, default_role_id, member_role_ids_json,
            auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
            idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
            dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
            archived, last_read_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, 'channel', 'manual', '', '', 0, ?, ?, ?)
        `)
        .run(
          id,
          name,
          description,
          defaultRoleId,
          JSON.stringify(memberRoleIds),
          autoEgmReview ? 1 : 0,
          teamMode ? 1 : 0,
          contextBudgetTokens,
          continuousWindowSec,
          idleSplitMinutes,
          defaultRoleId,
          `conv-${id}`,
          pinned ? 1 : 0,
          ts,
          ts,
          ts
        );

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'create_room',
        target: id,
        detail: `Created chat room "${name}" (defaultRole=${defaultRoleId})`,
      });

      emitAgentChatEvent('room_updated', { roomId: id, action: 'created', at: ts });
      emitAgentChatEvent('rooms_changed', { roomId: id, action: 'created', at: ts });
      sendJson(res, 201, { ok: true, room: getRoomById(db, id) });
      return true;
    }
  }

  // 6b. POST /api/agent-chat/dm (1v1 direct message session with any role)
  if (pathname === '/api/agent-chat/dm' && method === 'POST') {
    const body = await readJsonBody(req);
    const roleId = String(body?.roleId ?? '').trim();
    if (!roleId) {
      return sendError(res, 400, 'roleId 必填');
    }
    const allRoles = await dsh.fetchRoles({ includeRemote: true });
    const targetRole = allRoles.find((r) => r.id === roleId);
    if (!targetRole) {
      return sendError(res, 404, `角色 ${roleId} 不存在`);
    }

    const ts = nowIso();
    // chief returns most recently updated non-archived assistant session (falling back to ASSISTANT_ROOM_ID)
    if (roleId === 'chief') {
      const latestAssistantRow = db.db
        .prepare(
          "SELECT * FROM agent_chat_rooms WHERE kind = 'assistant' AND archived = 0 ORDER BY updated_at DESC, rowid DESC LIMIT 1"
        )
        .get();
      if (latestAssistantRow) {
        sendJson(res, 200, { ok: true, room: getRoomById(db, latestAssistantRow.id), created: false });
        return true;
      }
      const baseAssistant = getRoomById(db, ASSISTANT_ROOM_ID);
      if (baseAssistant?.archived) {
        db.db
          .prepare('UPDATE agent_chat_rooms SET archived = 0, updated_at = ? WHERE id = ?')
          .run(ts, ASSISTANT_ROOM_ID);
        emitAgentChatEvent('room_updated', { roomId: ASSISTANT_ROOM_ID, action: 'updated', at: ts });
        emitAgentChatEvent('rooms_changed', { roomId: ASSISTANT_ROOM_ID, action: 'updated', at: ts });
      }
      sendJson(res, 200, { ok: true, room: getRoomById(db, ASSISTANT_ROOM_ID), created: false });
      return true;
    }

    const dmId = `room-dm-${roleId}`;
    const latestActiveInGroup = db.db
      .prepare(
        'SELECT * FROM agent_chat_rooms WHERE session_group_id = ? AND archived = 0 ORDER BY updated_at DESC, rowid DESC LIMIT 1'
      )
      .get(dmId);
    if (latestActiveInGroup) {
      sendJson(res, 200, { ok: true, room: getRoomById(db, latestActiveInGroup.id), created: false });
      return true;
    }

    const existingDm = getRoomById(db, dmId);
    if (existingDm) {
      if (existingDm.archived) {
        db.db
          .prepare('UPDATE agent_chat_rooms SET archived = 0, updated_at = ? WHERE id = ?')
          .run(ts, dmId);
        emitAgentChatEvent('room_updated', { roomId: dmId, action: 'updated', at: ts });
        emitAgentChatEvent('rooms_changed', { roomId: dmId, action: 'updated', at: ts });
      }
      sendJson(res, 200, { ok: true, room: getRoomById(db, dmId), created: false });
      return true;
    }

    const eff = dsh.getEffectiveConfig();
    db.db
      .prepare(`
        INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
          dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
          archived, session_group_id, last_read_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, '', '', ?, 0, 'dm', 'direct', '', '', 0, ?, ?, ?, ?)
      `)
      .run(
        dmId,
        targetRole.name,
        `与 ${targetRole.name} 的 1v1 专属私聊`,
        roleId,
        JSON.stringify([roleId]),
        clampInt(eff.contextBudgetTokens, 12000, 1000, 128000),
        clampInt(eff.continuousWindowSec, 180, 10, 3600),
        clampInt(eff.idleSplitMinutes, 30, 1, 1440),
        roleId,
        `conv-${dmId}`,
        dmId,
        ts,
        ts,
        ts
      );

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'create_dm',
      target: dmId,
      detail: `Created 1v1 DM with role ${targetRole.name} (${roleId})`,
    });

    emitAgentChatEvent('room_updated', { roomId: dmId, action: 'created', at: ts });
    emitAgentChatEvent('rooms_changed', { roomId: dmId, action: 'created', at: ts });
    sendJson(res, 201, { ok: true, room: getRoomById(db, dmId), created: true });
    return true;
  }

  // 6c. GET & POST /api/agent-chat/sessions (Hybrid Multi-Session management for assistant & dm)
  if (pathname === '/api/agent-chat/sessions') {
    if (method === 'GET') {
      const groupId = String(url.searchParams.get('groupId') || '').trim();
      const kindFilter = String(url.searchParams.get('kind') || '').trim();
      const includeArchived = url.searchParams.has('includeArchived')
        ? parseBool(url.searchParams.get('includeArchived'), true)
        : true;

      const whereClauses = [
        "kind IN ('assistant', 'dm')",
        "id != 'room-chief-inbox'",
        "COALESCE(origin, '') != 'inbox'",
      ];
      const params = [];
      if (groupId) {
        whereClauses.push('session_group_id = ?');
        params.push(groupId);
      }
      if (kindFilter === 'assistant' || kindFilter === 'dm') {
        whereClauses.push('kind = ?');
        params.push(kindFilter);
      }
      if (!includeArchived) {
        whereClauses.push('archived = 0');
      }

      const rawRows = db.db
        .prepare(
          `SELECT * FROM agent_chat_rooms WHERE ${whereClauses.join(' AND ')} ORDER BY pinned DESC, updated_at DESC, rowid DESC`
        )
        .all(...params)
        .map(mapRoomRow);
      const unreadMap = getRoomUnreadCountMap(db);
      const sessions = enrichRoomsWithSessionStats(db, rawRows, unreadMap);
      sendJson(res, 200, {
        ok: true,
        groupId: groupId || '',
        active: sessions.filter((s) => !s.archived),
        archived: sessions.filter((s) => s.archived),
        sessions,
      });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const rawKind = String(body?.kind ?? '').trim();
      const rawRoleId = String(body?.roleId ?? '').trim();
      if (rawKind !== 'assistant' && rawKind !== 'dm') {
        return sendError(res, 400, 'kind 必须为 assistant 或 dm');
      }

      const effectiveKind = rawKind === 'dm' && rawRoleId === 'chief' ? 'assistant' : rawKind;
      let roleId = 'chief';
      let sessionGroupId = ASSISTANT_ROOM_ID;
      let memberRoleIds = ['chief'];
      let autoEgmReview = 1;
      let description = '主助理独立对话会话';
      let id = '';

      if (effectiveKind === 'assistant') {
        roleId = 'chief';
        sessionGroupId = ASSISTANT_ROOM_ID;
        memberRoleIds = ['chief'];
        autoEgmReview = 1;
        description = '主助理独立对话会话';
        id = `room-chief-s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      } else {
        if (!rawRoleId) {
          return sendError(res, 400, 'dm 会话必须提供 roleId');
        }
        const allRoles = await dsh.fetchRoles({ includeRemote: true });
        const targetRole = allRoles.find((r) => r.id === rawRoleId);
        if (!targetRole) {
          return sendError(res, 404, `角色 ${rawRoleId} 不存在`);
        }
        if (targetRole.enabled === false) {
          return sendError(res, 400, `角色 ${rawRoleId} 已禁用，无法新建会话`);
        }
        roleId = rawRoleId;
        sessionGroupId = `room-dm-${roleId}`;
        memberRoleIds = [roleId];
        autoEgmReview = 0;
        description = `与 ${targetRole.name} 的 1v1 独立对话会话`;
        id = `room-dm-${roleId}-s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      }

      const name = sanitizeChannelName(body?.name).slice(0, 64) || '新对话';
      const eff = dsh.getEffectiveConfig();
      const ts = nowIso();
      db.db
        .prepare(`
          INSERT INTO agent_chat_rooms (
            id, name, description, default_role_id, member_role_ids_json,
            auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
            idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
            dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
            archived, session_group_id, last_read_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, '', '', ?, 0, ?, 'session', '', '', 0, ?, ?, ?, ?)
        `)
        .run(
          id,
          name,
          description,
          roleId,
          JSON.stringify(memberRoleIds),
          autoEgmReview,
          clampInt(eff.contextBudgetTokens, 12000, 1000, 128000),
          clampInt(eff.continuousWindowSec, 180, 10, 3600),
          clampInt(eff.idleSplitMinutes, 30, 1, 1440),
          roleId,
          `conv-${id}`,
          effectiveKind,
          sessionGroupId,
          ts,
          ts,
          ts
        );

      const archivePreviousRoomId = String(body?.archivePreviousRoomId ?? '').trim();
      if (archivePreviousRoomId && archivePreviousRoomId !== id) {
        const prevRow = db.db
          .prepare('SELECT id, session_group_id FROM agent_chat_rooms WHERE id = ?')
          .get(archivePreviousRoomId);
        if (prevRow && prevRow.session_group_id === sessionGroupId) {
          db.db
            .prepare('UPDATE agent_chat_rooms SET archived = 1, updated_at = ? WHERE id = ?')
            .run(ts, archivePreviousRoomId);
          emitAgentChatEvent('room_updated', {
            roomId: archivePreviousRoomId,
            action: 'archived',
            at: ts,
          });
        }
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'create_session',
        target: id,
        detail: `Created ${effectiveKind} session "${name}" (group=${sessionGroupId}, role=${roleId})`,
      });

      emitAgentChatEvent('room_updated', { roomId: id, action: 'created', at: ts });
      emitAgentChatEvent('rooms_changed', { roomId: id, action: 'created', at: ts });

      const groupRows = db.db
        .prepare(
          "SELECT * FROM agent_chat_rooms WHERE kind IN ('assistant', 'dm') AND session_group_id = ? ORDER BY pinned DESC, updated_at DESC, rowid DESC"
        )
        .all(sessionGroupId)
        .map(mapRoomRow);
      const unreadMap = getRoomUnreadCountMap(db);
      const sessions = enrichRoomsWithSessionStats(db, groupRows, unreadMap);
      const room = sessions.find((s) => s.id === id) || getRoomById(db, id);

      sendJson(res, 201, { ok: true, room, sessions });
      return true;
    }
  }

  // 6d. GET /api/agent-chat/search (Full-text history search across active, archived & pre-divider segments)
  if (pathname === '/api/agent-chat/search' && method === 'GET') {
    const q = String(url.searchParams.get('q') || '').trim();
    if (!q) {
      sendJson(res, 200, { ok: true, query: '', total: 0, items: [] });
      return true;
    }
    const tokens = q
      .split(/\s+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 5);
    if (tokens.length === 0) {
      sendJson(res, 200, { ok: true, query: q, total: 0, items: [] });
      return true;
    }

    const roomIdFilter = String(url.searchParams.get('roomId') || '').trim();
    const scope = String(url.searchParams.get('scope') || 'all').trim().toLowerCase();
    const roleIdFilter = String(url.searchParams.get('roleId') || '').trim();
    const limit = clampInt(url.searchParams.get('limit'), 40, 1, 100);

    if (scope === 'current' && !roomIdFilter) {
      sendJson(res, 200, { ok: true, query: q, total: 0, items: [] });
      return true;
    }

    const escapeLike = (s) => String(s).replace(/[\\%_]/g, '\\$&');
    const whereClauses = ["m.sender_type != 'divider'"];
    const params = [];

    for (const tok of tokens) {
      whereClauses.push("LOWER(m.content || ' ' || r.name || ' ' || m.sender_name) LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(tok)}%`);
    }

    if (scope === 'current' || roomIdFilter) {
      whereClauses.push('m.room_id = ?');
      params.push(roomIdFilter);
    }

    if (scope === 'archived') {
      whereClauses.push(
        "(r.archived = 1 OR EXISTS (SELECT 1 FROM agent_chat_messages d WHERE d.room_id = m.room_id AND d.sender_type = 'divider' AND d.rowid > m.rowid))"
      );
    }

    if (roleIdFilter) {
      whereClauses.push('(m.role_id = ? OR r.default_role_id = ?)');
      params.push(roleIdFilter, roleIdFilter);
    }

    params.push(limit);

    const matchedRows = db.db
      .prepare(`
        SELECT
          m.rowid AS msg_rowid,
          m.id AS message_id,
          m.room_id,
          m.sender_type,
          m.sender_name,
          m.role_id,
          m.content,
          m.created_at,
          r.name AS room_name,
          r.kind AS room_kind,
          r.default_role_id AS room_default_role_id,
          r.session_group_id AS room_session_group_id,
          r.archived AS room_archived
        FROM agent_chat_messages m
        JOIN agent_chat_rooms r ON r.id = m.room_id
        WHERE ${whereClauses.join(' AND ')}
        ORDER BY m.created_at DESC, m.rowid DESC
        LIMIT ?
      `)
      .all(...params);

    const nextDividerStmt = db.db.prepare(
      "SELECT id FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'divider' AND rowid > ? ORDER BY rowid ASC LIMIT 1"
    );

    const items = matchedRows.map((row) => {
      const nextDiv = nextDividerStmt.get(row.room_id, row.msg_rowid);
      const roomKind =
        row.room_kind === 'assistant' ? 'assistant' : row.room_kind === 'dm' ? 'dm' : 'channel';
      const sessionGroupId =
        String(row.room_session_group_id || '').trim() ||
        (roomKind === 'assistant'
          ? ASSISTANT_ROOM_ID
          : roomKind === 'dm'
            ? `room-dm-${row.room_default_role_id || 'chief'}`
            : '');
      return {
        messageId: row.message_id,
        roomId: row.room_id,
        roomName: row.room_name || '',
        roomKind,
        sessionGroupId,
        roomArchived: Boolean(row.room_archived),
        roleId: row.role_id || row.room_default_role_id || '',
        senderType: row.sender_type,
        senderName: row.sender_name || '',
        snippet: buildSearchSnippet(row.content, tokens, 120),
        createdAt: row.created_at,
        segmentDividerId: nextDiv?.id || '',
      };
    });

    sendJson(res, 200, { ok: true, query: q, total: items.length, items });
    return true;
  }

  // 7. PUT / PATCH / DELETE /api/agent-chat/rooms/:id
  const roomMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)$/);
  if (roomMatch) {
    const roomId = safeDecodeURIComponent(roomMatch[1]).trim();
    const existing = getRoomById(db, roomId);
    if (!existing) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(req);
      const name = body.name !== undefined ? sanitizeChannelName(body.name) : existing.name;
      if (!name || name.length > 64) {
        return sendError(res, 400, '房间名称不能为空且不超过 64 个字符');
      }
      const descInput = body.description !== undefined ? body.description : body.topic;
      const description =
        descInput !== undefined ? String(descInput).trim().slice(0, 300) : existing.description;

      const allRoles = await dsh.fetchRoles({ includeRemote: true });
      const validRoleIds = new Set(allRoles.map((r) => r.id));

      let memberRoleIds = [...(existing.memberRoleIds || [])];
      const membersInput = Array.isArray(body.memberRoleIds)
        ? body.memberRoleIds
        : Array.isArray(body.members)
          ? body.members
          : null;
      const hasAddRole = body.addRoleId !== undefined && String(body.addRoleId ?? '').trim() !== '';
      const hasRemoveRole = body.removeRoleId !== undefined && String(body.removeRoleId ?? '').trim() !== '';

      if ((hasAddRole || hasRemoveRole) && existing.kind !== 'channel') {
        return sendError(res, 400, '仅 #频道 支持添加或移除角色成员');
      }

      if (existing.kind === 'channel') {
        if (membersInput) {
          const invalidIds = membersInput
            .map((id) => String(id ?? '').trim())
            .filter((id) => id && !validRoleIds.has(id));
          if (invalidIds.length > 0 && membersInput.length === invalidIds.length) {
            return sendError(res, 400, `包含无效角色 ID：${invalidIds.join(', ')}`);
          }
          memberRoleIds = [
            ...new Set(
              membersInput.map((id) => String(id ?? '').trim()).filter((id) => validRoleIds.has(id))
            ),
          ];
        }
        if (hasAddRole) {
          const addId = String(body.addRoleId).trim();
          if (!validRoleIds.has(addId)) {
            return sendError(res, 404, `角色 ${addId} 不存在`);
          }
          if (!memberRoleIds.includes(addId)) {
            memberRoleIds.push(addId);
          }
        }
        if (hasRemoveRole) {
          const removeId = String(body.removeRoleId).trim();
          if (removeId !== 'chief') {
            memberRoleIds = memberRoleIds.filter((id) => id !== removeId);
          }
        }
        // Always retain chief (group steward) in any #channel
        if (validRoleIds.has('chief') && !memberRoleIds.includes('chief')) {
          memberRoleIds.unshift('chief');
        }
        if (memberRoleIds.length === 0) {
          memberRoleIds = ['chief'];
        }
      }

      let defaultRoleId = existing.defaultRoleId;
      if (existing.kind === 'channel') {
        if (body.defaultRoleId !== undefined && validRoleIds.has(String(body.defaultRoleId).trim())) {
          defaultRoleId = String(body.defaultRoleId).trim();
        }
        if (!memberRoleIds.includes(defaultRoleId)) {
          defaultRoleId = memberRoleIds.find((id) => id !== 'chief') || memberRoleIds[0] || 'chief';
        }
      }
      const autoEgmReview =
        body.autoEgmReview !== undefined ? parseBool(body.autoEgmReview, existing.autoEgmReview) : existing.autoEgmReview;
      const teamMode =
        existing.kind === 'channel'
          ? body.teamMode !== undefined
            ? parseBool(body.teamMode, existing.teamMode)
            : existing.teamMode
          : false;
      const contextBudgetTokens =
        body.contextBudgetTokens !== undefined
          ? clampInt(body.contextBudgetTokens, existing.contextBudgetTokens, 1000, 128000)
          : existing.contextBudgetTokens;
      const continuousWindowSec =
        body.continuousWindowSec !== undefined
          ? clampInt(body.continuousWindowSec, existing.continuousWindowSec, 10, 3600)
          : existing.continuousWindowSec;
      const idleSplitMinutes =
        body.idleSplitMinutes !== undefined
          ? clampInt(body.idleSplitMinutes, existing.idleSplitMinutes, 1, 1440)
          : existing.idleSplitMinutes;
      const pinned = body.pinned !== undefined ? parseBool(body.pinned, existing.pinned) : existing.pinned;
      const archived =
        body.archived !== undefined ? parseBool(body.archived, existing.archived) : existing.archived;
      const settled = archived
        ? false
        : body.settled !== undefined
          ? parseBool(body.settled, existing.settled)
          : Boolean(existing.settled);
      if (
        body.settled !== undefined &&
        settled === true &&
        (Number(existing.runningCount || 0) > 0 || Number(existing.runningChildSubagentCount || 0) > 0)
      ) {
        return sendError(res, 409, 'Agent 或子代理仍在运行中，请等待返回结果后再收起或结束对话');
      }
      let nextModelOverride = existing.modelOverride || '';
      if (body.modelOverride !== undefined) {
        const rawMo = String(body.modelOverride ?? '').trim();
        const cleanMo = rawMo === 'dsh-auto' || rawMo === 'auto' ? '' : rawMo;
        if (cleanMo && (cleanMo.length > 150 || !ACP_MODEL_ID_RE.test(cleanMo))) {
          return sendError(res, 400, '无效的模型 ID');
        }
        nextModelOverride = cleanMo;
      }
      const rawPermissionMode =
        body.permissionMode !== undefined
          ? body.permissionMode
          : body.permission_mode !== undefined
            ? body.permission_mode
            : undefined;
      const permissionMode =
        rawPermissionMode !== undefined
          ? normalizePermissionMode(rawPermissionMode)
          : normalizePermissionMode(existing.permissionMode);

      const ts = nowIso();
      db.db
        .prepare(`
          UPDATE agent_chat_rooms
          SET name = ?, description = ?, default_role_id = ?, member_role_ids_json = ?,
              auto_egm_review = ?, team_mode = ?, context_budget_tokens = ?,
              continuous_window_sec = ?, idle_split_minutes = ?, pinned = ?, archived = ?,
              settled = ?, model_override = ?, permission_mode = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          name,
          description,
          defaultRoleId,
          JSON.stringify(memberRoleIds),
          autoEgmReview ? 1 : 0,
          teamMode ? 1 : 0,
          contextBudgetTokens,
          continuousWindowSec,
          idleSplitMinutes,
          pinned ? 1 : 0,
          archived ? 1 : 0,
          settled ? 1 : 0,
          nextModelOverride,
          permissionMode,
          ts,
          roomId
        );

      if (name !== existing.name || archived !== existing.archived) {
        syncSpawnedChannelInParentMessages(db, {
          roomId,
          newName: name,
          archived,
          spawnedByMsgId: existing.spawnedByMsgId,
          ts,
        });
      }

      if (
        archived !== existing.archived &&
        (existing.kind === 'assistant' || existing.kind === 'dm')
      ) {
        const childSubs = db.db
          .prepare("SELECT id, spawned_by_msg_id FROM agent_chat_rooms WHERE kind = 'subagent' AND parent_room_id = ?")
          .all(roomId);
        if (childSubs.length > 0) {
          db.db
            .prepare(
              "UPDATE agent_chat_rooms SET archived = ?, updated_at = ? WHERE kind = 'subagent' AND parent_room_id = ?"
            )
            .run(archived ? 1 : 0, ts, roomId);
          for (const child of childSubs) {
            emitAgentChatEvent('subagent_updated', {
              parentRoomId: roomId,
              subagentId: child.id,
              subagent: getRoomById(db, child.id),
              parentMessageId: child.spawned_by_msg_id || '',
              action: archived ? 'archived' : 'unarchived',
              at: ts,
            });
          }
        }
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'update_room',
        target: roomId,
        detail: `Updated room "${name}" (archived=${archived}, settled=${settled}, permissionMode=${permissionMode}, members=[${memberRoleIds.join(',')}])`,
      });

      emitAgentChatEvent('room_updated', { roomId, action: 'updated', settled, permissionMode, at: ts });
      emitAgentChatEvent('rooms_changed', { roomId, action: 'updated', settled, permissionMode, at: ts });
      sendJson(res, 200, { ok: true, room: getRoomById(db, roomId) });
      return true;
    }

    if (method === 'DELETE') {
      if (roomId === ASSISTANT_ROOM_ID) {
        return sendError(res, 409, '主助理默认会话不可删除，可使用 /clear 清空或新建会话');
      }

      // Preserve all artifacts & disk files when deleting any #channel or secondary session
      const ts = nowIso();
      const roomsToDelete = [{ id: roomId, name: existing.name, kind: existing.kind, parentRoomId: existing.parentRoomId, spawnedByMsgId: existing.spawnedByMsgId }];
      const childSubRows = db.db
        .prepare("SELECT id, name, kind, parent_room_id, spawned_by_msg_id FROM agent_chat_rooms WHERE kind = 'subagent' AND parent_room_id = ?")
        .all(roomId);
      for (const ch of childSubRows) {
        if (ch.id !== roomId) {
          roomsToDelete.push({
            id: ch.id,
            name: ch.name,
            kind: ch.kind,
            parentRoomId: ch.parent_room_id || roomId,
            spawnedByMsgId: ch.spawned_by_msg_id || '',
          });
        }
      }

      const deletedSubagentIds = [];
      let unlinkedInboxCount = 0;
      for (const targetRoom of roomsToDelete) {
        const activeMsgRows = db.db
          .prepare("SELECT id, dsh_task_id, meta_json FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND status IN ('running', 'queued')")
          .all(targetRoom.id);
        for (const mRow of activeMsgRows) {
          abortActiveGatewayMessage(mRow.id);
          cancelDemoTimer(mRow.id);
          const mMeta = parseJsonSafe(mRow.meta_json, {});
          if (mMeta?.acpRunId) {
            await acpPool.cancelRun(mMeta.acpRunId, 1500).catch(() => {});
          }
          if (mRow.dsh_task_id && typeof dsh?.cancelTask === 'function' && dsh.isLiveReady?.()) {
            await dsh.cancelTask(mRow.dsh_task_id).catch(() => {});
          }
        }
        db.db
          .prepare(`
            UPDATE agent_chat_artifacts
            SET room_disbanded = 1,
                room_title = CASE WHEN room_title = '' THEN ? ELSE room_title END,
                updated_at = ?
            WHERE room_id = ?
          `)
          .run(targetRoom.name, ts, targetRoom.id);

        db.db.prepare('DELETE FROM agent_chat_messages WHERE room_id = ?').run(targetRoom.id);
        db.db.prepare('DELETE FROM agent_chat_role_contexts WHERE room_id = ?').run(targetRoom.id);
        db.db.prepare('DELETE FROM agent_chat_todos WHERE room_id = ?').run(targetRoom.id);
        db.db.prepare('DELETE FROM agent_chat_rooms WHERE id = ?').run(targetRoom.id);
        try {
          const unlinkRes = db.db
            .prepare(
              `UPDATE inbox_item_state
               SET status = CASE WHEN status = 'in_progress' THEN 'pending' ELSE status END,
                   linked_room_id = '',
                   linked_todo_id = '',
                   updated_at = ?
               WHERE linked_room_id = ?`
            )
            .run(ts, targetRoom.id);
          unlinkedInboxCount += Number(unlinkRes?.changes || 0);
        } catch {
          // inbox_item_state table may not exist yet
        }
        await acpPool.evictSessionsByPrefix(`${targetRoom.id}:`);

        if (targetRoom.kind === 'subagent') {
          deletedSubagentIds.push(targetRoom.id);
          emitAgentChatEvent('subagent_updated', {
            parentRoomId: targetRoom.parentRoomId || '',
            subagentId: targetRoom.id,
            subagent: null,
            parentMessageId: targetRoom.spawnedByMsgId || '',
            action: 'deleted',
            at: ts,
          });
        }
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'delete_room',
        target: roomId,
        detail: `Deleted room/session "${existing.name}" (kind=${existing.kind}, cascadedSubagents=${deletedSubagentIds.length}, artifacts preserved)`,
      });

      emitAgentChatEvent('room_deleted', { roomId, action: 'deleted', at: ts });
      emitAgentChatEvent('rooms_changed', { roomId, action: 'deleted', at: ts });
      emitAgentChatEvent('notifications_updated', {
        action: 'room_deleted',
        roomId,
        unlinkedCount: unlinkedInboxCount,
        at: ts,
      });
      sendJson(res, 200, {
        ok: true,
        deletedId: roomId,
        deletedSubagentIds,
        artifactsPreserved: true,
      });
      return true;
    }
  }

  // 7a2. PATCH / PUT /api/agent-chat/rooms/:id/model-override (pin or clear room-level model override)
  const roomModelOverrideMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/model-override$/);
  if (roomModelOverrideMatch && (method === 'PATCH' || method === 'PUT')) {
    const roomId = safeDecodeURIComponent(roomModelOverrideMatch[1]).trim();
    const existing = getRoomById(db, roomId);
    if (!existing) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }
    const body = await readJsonBody(req);
    const rawOverride =
      body.modelOverride !== undefined
        ? body.modelOverride
        : body.model !== undefined
          ? body.model
          : '';
    const trimmedOverride = String(rawOverride ?? '').trim();
    const cleanOverride =
      trimmedOverride === 'dsh-auto' || trimmedOverride === 'auto' ? '' : trimmedOverride;
    if (cleanOverride && (cleanOverride.length > 150 || !ACP_MODEL_ID_RE.test(cleanOverride))) {
      return sendError(res, 400, '无效的模型 ID');
    }
    const ts = nowIso();
    db.db
      .prepare('UPDATE agent_chat_rooms SET model_override = ?, updated_at = ? WHERE id = ?')
      .run(cleanOverride, ts, roomId);
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'set_room_model_override',
      target: roomId,
      detail: cleanOverride
        ? `Pinned room "${existing.name}" modelOverride to ${cleanOverride}`
        : `Cleared room "${existing.name}" modelOverride`,
    });
    const updated = getRoomById(db, roomId);
    emitAgentChatEvent('room_updated', {
      roomId,
      action: 'model_override_updated',
      modelOverride: cleanOverride,
      at: ts,
    });
    emitAgentChatEvent('rooms_changed', {
      roomId,
      action: 'model_override_updated',
      modelOverride: cleanOverride,
      at: ts,
    });
    sendJson(res, 200, { ok: true, room: updated });
    return true;
  }

  // 7b. POST /api/agent-chat/rooms/:id/read (mark room read)
  const roomReadMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/read$/);
  if (roomReadMatch && method === 'POST') {
    const roomId = safeDecodeURIComponent(roomReadMatch[1]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }
    const lastReadAt = markRoomAsRead(db, roomId);
    sendJson(res, 200, { ok: true, roomId, lastReadAt, unreadCount: 0 });
    return true;
  }

  // 7c. POST /api/agent-chat/rooms/:id/clear (/clear context divider + archived segment metadata)
  const roomClearMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/clear$/);
  if (roomClearMatch && method === 'POST') {
    const roomId = safeDecodeURIComponent(roomClearMatch[1]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    const body = await readJsonBody(req);
    const existingMessages = getRoomMessages(db, roomId);
    let lastDividerIdx = -1;
    for (let i = existingMessages.length - 1; i >= 0; i--) {
      if ((existingMessages[i].senderType ?? existingMessages[i].sender_type) === 'divider') {
        lastDividerIdx = i;
        break;
      }
    }
    const closingSegment = existingMessages
      .slice(lastDividerIdx + 1)
      .filter((m) => (m.senderType ?? m.sender_type) !== 'divider');

    const ts = nowIso();
    const firstUserMsg = closingSegment.find((m) => (m.senderType ?? m.sender_type) === 'user') || null;
    const explicitTitle = String(body?.title ?? '').trim().slice(0, 64);
    const segmentTitle =
      explicitTitle ||
      (firstUserMsg ? deriveCleanTitleSnippet(firstUserMsg.content, 28) : '') ||
      '历史对话段';
    const segmentMessageCount = closingSegment.length;
    const segmentStartedAt = closingSegment[0]?.createdAt || ts;
    const segmentEndedAt = closingSegment[closingSegment.length - 1]?.createdAt || ts;

    const dividerId = generateId('div');
    const dividerContent = String(body?.reason ?? '').trim() || '上下文已清空 · 以下开启新对话';
    const dividerMeta = {
      kind: 'context_clear',
      collapsedByDefault: true,
      segmentTitle,
      segmentMessageCount,
      segmentStartedAt,
      segmentEndedAt,
      undoable: true,
    };

    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'divider', 'context-steward', '上下文管家', '', 1, ?, 'completed', '', 'null', 'context_clear', 'user_clear', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(dividerId, roomId, dividerContent, JSON.stringify(dividerMeta), ts, ts);

    const nextDshConvId = `conv-${roomId}-${Date.now()}`;
    db.db
      .prepare('UPDATE agent_chat_rooms SET divider_msg_id = ?, dsh_conversation_id = ?, updated_at = ? WHERE id = ?')
      .run(dividerId, nextDshConvId, ts, roomId);
    await acpPool.evictSessionsByPrefix(`${roomId}:`);

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'clear_room_context',
      target: `${roomId}/${dividerId}`,
      detail: `Cleared context segment "${segmentTitle}" (${segmentMessageCount} msgs)`,
    });

    const mappedDivider = mapMessageRow(
      db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(dividerId)
    );
    emitAgentChatEvent('message_created', {
      roomId,
      messageId: dividerId,
      senderType: 'divider',
      message: mappedDivider,
      at: ts,
    });
    emitAgentChatEvent('room_updated', {
      roomId,
      action: 'cleared',
      dividerMsgId: dividerId,
      at: ts,
    });
    emitAgentChatEvent('rooms_changed', { roomId, action: 'cleared', at: ts });

    const updatedRoom = getRoomById(db, roomId);
    const messages = getRoomMessages(db, roomId);
    const roles = await dsh.fetchRoles({ includeRemote: true });
    const { contextStats: baseClearContextStats } = assembleRoomContext({
      room: updatedRoom,
      messages,
      roles,
    });
    const contextStats = enrichContextStatsWithRoles(baseClearContextStats, {
      db,
      room: updatedRoom,
      messages,
      roles,
    });

    sendJson(res, 200, {
      ok: true,
      divider: mappedDivider,
      dividerMsgId: dividerId,
      contextStats,
    });
    return true;
  }

  // 7d. POST /api/agent-chat/rooms/:id/stop (/stop cancel all running/queued agent messages in room)
  const roomStopMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/stop$/);
  if (roomStopMatch && method === 'POST') {
    const roomId = safeDecodeURIComponent(roomStopMatch[1]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    const activeRows = db.db
      .prepare(`
        SELECT * FROM agent_chat_messages
        WHERE room_id = ? AND sender_type = 'agent' AND status IN ('running', 'queued')
        ORDER BY created_at ASC, rowid ASC
      `)
      .all(roomId);

    const ts = nowIso();
    const cancelledIds = [];
    for (const row of activeRows) {
      const msg = mapMessageRow(row);
      abortActiveGatewayMessage(msg.id);
      cancelDemoTimer(msg.id);
      if (msg.meta?.acpRunId) {
        await acpPool.cancelRun(msg.meta.acpRunId, 1500).catch(() => {});
      }
      if (msg.dshTaskId && typeof dsh?.cancelTask === 'function' && dsh.isLiveReady?.()) {
        await dsh.cancelTask(msg.dshTaskId).catch(() => {});
      }
      const nextTraces = [
        ...(Array.isArray(msg.traces) ? msg.traces : []),
        {
          id: generateId('tr'),
          tool: 'cancel',
          output: `任务已由 ${actor} 通过 /stop 中止`,
          at: ts,
        },
      ];
      const nextContent = String(msg.content || '').trim()
        ? msg.content
        : `【${msg.senderName || 'Agent'}】任务已中止。`;
      db.db
        .prepare(`
          UPDATE agent_chat_messages
          SET status = 'cancelled', content = ?, traces_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(nextContent, JSON.stringify(nextTraces), ts, msg.id);

      cancelledIds.push(msg.id);
      emitAgentChatEvent('message_updated', {
        roomId,
        messageId: msg.id,
        status: 'cancelled',
        at: ts,
      });
    }

    if (cancelledIds.length > 0) {
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'stop_room_tasks',
        target: roomId,
        detail: `Stopped ${cancelledIds.length} active agent message(s): [${cancelledIds.join(', ')}]`,
      });
      emitAgentChatEvent('rooms_changed', { roomId, action: 'messages_stopped', at: ts });
    }

    let updatedSubagent = null;
    if (room.kind === 'subagent') {
      updatedSubagent = syncSubagentTerminalState(db, {
        roomId,
        messageId: cancelledIds[0] || '',
        status: 'cancelled',
        content: '',
        ts,
      });
    }

    sendJson(res, 200, {
      ok: true,
      cancelledCount: cancelledIds.length,
      cancelledIds,
      ...(updatedSubagent ? { subagent: updatedSubagent } : {}),
    });
    return true;
  }

  // 7e. POST /api/agent-chat/rooms/:id/btw (Zero-pollution read-only side-chat Q&A)
  const roomBtwMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/btw$/);
  if (roomBtwMatch && method === 'POST') {
    const roomId = safeDecodeURIComponent(roomBtwMatch[1]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    const body = await readJsonBody(req);
    const question = String(body?.question ?? '').trim();
    if (!question) {
      return sendError(res, 400, 'question 不能为空');
    }
    if (question.length > 4000) {
      return sendError(res, 400, 'question 不能超过 4000 个字符');
    }

    // Strict room/role isolation
    let targetRoleId = 'chief';
    if (room.kind === 'assistant') {
      targetRoleId = 'chief';
    } else if (room.kind === 'dm') {
      targetRoleId = room.defaultRoleId || room.memberRoleIds?.[0] || 'chief';
    } else {
      const requestedRoleId = String(body?.roleId ?? '').trim();
      const members = Array.isArray(room.memberRoleIds) ? room.memberRoleIds : [];
      if (requestedRoleId && members.includes(requestedRoleId)) {
        targetRoleId = requestedRoleId;
      } else {
        targetRoleId = room.defaultRoleId || members[0] || 'chief';
      }
    }

    const roles = await dsh.fetchRoles({ includeRemote: true });
    const targetRole = roles.find((r) => r.id === targetRoleId) || null;
    const roleCanAccessHub = isRoleAllowedForHubData(db, targetRoleId);

    const messages = getRoomMessages(db, roomId);
    const roleContextRow = getRoleContextRow(db, roomId, targetRoleId);
    let pageContext = null;
    if (roleCanAccessHub && body?.pageContext) {
      try {
        pageContext = sanitizePageContext(body.pageContext);
      } catch {
        pageContext = null;
      }
    }

    let btwProactiveBrainText = '';
    const btwSnapshots = [];
    if (roleCanAccessHub) {
      try {
        btwProactiveBrainText = buildProactivePromptContext(db, {
          roleId: targetRoleId,
          query: question,
          includeConcerns: room.kind === 'assistant' || targetRoleId === 'chief',
        });
      } catch {
        btwProactiveBrainText = '';
      }
      const btwCopilotCtx = buildCopilotCtx(ctx, actor);
      if (btwCopilotCtx) {
        const btwViews = inferQueriedPanelViews(question, pageContext);
        for (const v of btwViews.slice(0, 3)) {
          try {
            const snap = await extractPageSnapshot(btwCopilotCtx, v);
            if (snap) btwSnapshots.push(snap);
          } catch {
            // Non-fatal read-only snapshot
          }
        }
      }
    }
    const activeBtwSnap =
      pageContext?.view ? btwSnapshots.find((s) => s.view === pageContext.view) || null : null;

    const { promptContext } = assembleRoomContext({
      room,
      messages,
      roles,
      targetRoleId,
      roleContextRow,
      currentQuery: question,
      pageContext,
      pageSnapshotText: activeBtwSnap?.summaryText || '',
      proactiveBrainText: btwProactiveBrainText,
    });

    const speakerName = resolveDisplaySenderName(
      targetRole || { id: targetRoleId, name: targetRoleId },
      room
    );
    const sysParts = [
      `你是 Kuro Hub 中的「${speakerName}」${targetRole?.title ? `（${targetRole.title}）` : ''}。`,
      '你正在 Kuro Hub 的「/btw 临时旁白问答」独立小窗中，回答用户关于当前主对话的顺手追问。请严格基于已有上下文简洁、准确、直接回答；不要触发或假装执行任何破坏性写操作；本回答不会写入主会话历史。',
      REPLY_MARKDOWN_FORMAT_PROMPT,
    ];
    if (btwSnapshots.length > 0) {
      sysParts.push(
        `[当前面板实时数据快照]\n${btwSnapshots
          .map((s) => `- ${s.label || s.view}: ${s.summaryText}`)
          .join('\n')}`
      );
    }
    if (btwProactiveBrainText && !String(promptContext || '').includes(btwProactiveBrainText.slice(0, 40))) {
      sysParts.push(btwProactiveBrainText);
    }
    if (promptContext) {
      sysParts.push(`[当前主对话只读上下文]\n${String(promptContext).slice(0, 12000)}`);
    }

    const rawHistory = Array.isArray(body?.history) ? body.history : [];
    const sanitizedHistory = [];
    for (const item of rawHistory) {
      if (!item || typeof item !== 'object') continue;
      const hRole = item.role === 'user' ? 'user' : item.role === 'assistant' ? 'assistant' : '';
      const hContent = String(item.content ?? '').trim();
      if (!hRole || !hContent) continue;
      sanitizedHistory.push({ role: hRole, content: hContent.slice(0, 4000) });
    }
    const chatMessages = [
      { role: 'system', content: sysParts.join('\n\n') },
      ...sanitizedHistory.slice(-12),
      { role: 'user', content: question },
    ];

    const gatewayReadyForBtw =
      typeof dsh?.chatCompletionViaGateway === 'function' && Boolean(dsh?.isModelGatewayChatReady?.());
    if (!gatewayReadyForBtw) {
      if (Boolean(ctx?.config?.demoMode)) {
        const snapHint =
          btwSnapshots.length > 0
            ? `\n\n当前面板参考：${btwSnapshots.map((s) => `${s.label || s.view}（${s.summaryText}）`).join('；')}`
            : '';
        return sendJson(res, 200, {
          ok: true,
          answer: `【${speakerName} · 旁白演示回复】已收到你的临时追问「${question.slice(0, 80)}」。当前处于 Demo 模式（模型网关未连接），本回答不会写入主对话历史。${snapHint}`,
          model: 'demo',
          roleId: targetRoleId,
          roleName: targetRole?.name || targetRoleId,
          elapsedMs: 1,
        });
      }
      return sendJson(res, 503, { ok: false, error: '模型网关未配置或暂不可用，暂无法使用 /btw 旁白问答' });
    }

    const requestedModel = String(body?.model ?? '').trim();
    const rolePrefModel = String(targetRole?.model || targetRole?.defaultModel || '').trim();
    const disabledGwSet = new Set(getDisabledModelIds(db));
    const selectedModel = await resolveGatewayChatModel(
      dsh,
      requestedModel,
      rolePrefModel,
      disabledGwSet,
      { tier: 'fast', avoidPaidApi: true }
    );

    const startedAt = Date.now();
    let btwSlotAcquired = false;
    try {
      await acquireGatewayCallSlot();
      btwSlotAcquired = true;
      const gwRes = await dsh.chatCompletionViaGateway({
        model: selectedModel,
        messages: chatMessages,
        temperature: 0.35,
        reasoningEffort: 'low',
        maxTokens: 1536,
        timeoutMs: 45000,
      });
      const elapsedMs =
        Number(gwRes?.latencyMs) > 0 ? Number(gwRes.latencyMs) : Math.max(1, Date.now() - startedAt);
      const answer = String(gwRes?.content ?? '').trim();
      const usedModel = String(gwRes?.model || selectedModel || '').trim();
      sendJson(res, 200, {
        ok: true,
        answer,
        model: usedModel,
        roleId: targetRoleId,
        roleName: targetRole?.name || targetRoleId,
        elapsedMs,
      });
      return true;
    } catch (err) {
      const errStatus = Number(err?.statusCode || err?.status || 0);
      const httpStatus = errStatus === 400 || errStatus === 401 ? 400 : 503;
      sendJson(res, httpStatus, {
        ok: false,
        error: String(err?.message || '模型网关暂不可用'),
      });
      return true;
    } finally {
      if (btwSlotAcquired) {
        releaseGatewayCallSlot();
      }
    }
  }

  // 7f. GET & POST /api/agent-chat/rooms/:id/subagents
  const roomSubagentsMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/subagents$/);
  if (roomSubagentsMatch) {
    const parentRoomId = safeDecodeURIComponent(roomSubagentsMatch[1]).trim();
    const parentRoom = getRoomById(db, parentRoomId);
    if (!parentRoom) {
      return sendError(res, 404, `房间 ${parentRoomId} 不存在`);
    }

    if (method === 'GET') {
      const includeArchived = parseBool(url.searchParams.get('includeArchived'), false);
      const subagents =
        parentRoom.kind === 'assistant' || parentRoom.kind === 'dm'
          ? listSubagentsForParent(db, parentRoomId, { includeArchived })
          : [];
      sendJson(res, 200, { ok: true, parentRoomId, subagents });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      try {
        const result = await spawnOrReuseSubagent({
          db,
          dsh,
          ctx,
          actor,
          parentRoom,
          prompt: body?.prompt ?? '',
          title: body?.title ?? '',
          roleId: body?.roleId ?? '',
          roleKey: body?.roleKey ?? '',
          modelOverride: body?.modelOverride ?? body?.model ?? '',
          reuseSubagentId: body?.reuseSubagentId ?? '',
          autoReuse: body?.autoReuse !== undefined ? parseBool(body.autoReuse, true) : true,
          forceNew: parseBool(body?.forceNew, false),
          spawnedByMsgId: body?.spawnedByMsgId ?? '',
          nowMs:
            Number.isFinite(Number(body?.nowMs)) && Number(body.nowMs) > 0
              ? Number(body.nowMs)
              : Date.now(),
        });
        sendJson(res, 201, result);
        return true;
      } catch (err) {
        return sendError(res, Number(err?.statusCode || 400), err?.message || '派发子代理失败');
      }
    }
  }

  // 7g. POST /api/agent-chat/rooms/:id/sync-parent
  const roomSyncParentMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/sync-parent$/);
  if (roomSyncParentMatch && method === 'POST') {
    const subagentId = safeDecodeURIComponent(roomSyncParentMatch[1]).trim();
    const subRoom = getRoomById(db, subagentId);
    if (!subRoom) {
      return sendError(res, 404, `子代理会话 ${subagentId} 不存在`);
    }
    if (subRoom.kind !== 'subagent' || !subRoom.parentRoomId) {
      return sendError(res, 400, '仅子代理会话支持同步结论回父会话');
    }
    const parentRoom = getRoomById(db, subRoom.parentRoomId);
    if (!parentRoom) {
      return sendError(res, 404, `父会话 ${subRoom.parentRoomId} 不存在`);
    }

    const body = await readJsonBody(req);
    const requestedMsgId = String(body?.messageId ?? '').trim();
    let targetMsgRow = null;
    if (requestedMsgId) {
      targetMsgRow = db.db
        .prepare("SELECT * FROM agent_chat_messages WHERE id = ? AND room_id = ? AND sender_type = 'agent'")
        .get(requestedMsgId, subagentId);
      if (!targetMsgRow) {
        return sendError(res, 404, `子代理回复消息 ${requestedMsgId} 不存在`);
      }
    } else {
      targetMsgRow = db.db
        .prepare(`
          SELECT * FROM agent_chat_messages
          WHERE room_id = ? AND sender_type = 'agent' AND status = 'completed'
          ORDER BY created_at DESC, rowid DESC
          LIMIT 1
        `)
        .get(subagentId);
    }

    const targetMsgId = targetMsgRow
      ? targetMsgRow.id
      : subRoom.subagentSummary
        ? `summary-${subRoom.id}`
        : '';
    if (!targetMsgId) {
      return sendError(res, 400, '当前暂无可同步的子代理结论');
    }

    // Idempotency check by (subagentId, messageId)
    const parentCandidates = db.db
      .prepare('SELECT * FROM agent_chat_messages WHERE room_id = ? AND meta_json LIKE ? ORDER BY created_at DESC, rowid DESC')
      .all(parentRoom.id, `%${subagentId}%`);
    for (const row of parentCandidates) {
      const meta = parseJsonSafe(row.meta_json, null);
      if (
        meta?.syncedFromSubagent &&
        meta.syncedFromSubagent.subagentId === subagentId &&
        meta.syncedFromSubagent.messageId === targetMsgId
      ) {
        sendJson(res, 200, {
          ok: true,
          alreadySynced: true,
          parentMessage: mapMessageRow(row),
        });
        return true;
      }
    }

    const roles = await dsh.fetchRoles({ includeRemote: true });
    const roleObj = roles.find((r) => r.id === subRoom.defaultRoleId) || null;
    const roleName = roleObj?.name || subRoom.defaultRoleId || '子代理';
    const rawSourceContent = targetMsgRow ? String(targetMsgRow.content || '') : String(subRoom.subagentSummary || '');
    const summary = extractSubagentSummary(rawSourceContent, 360) || subRoom.subagentSummary || rawSourceContent.slice(0, 360);
    const ts = nowIso();
    const newParentMsgId = generateId('msg');
    const reuseLabel = subRoom.reuseCount > 0 ? ` · 复用 ×${subRoom.reuseCount}` : '';
    const parentContent = [
      `> ⑂ **子代理结论同步 · ${subRoom.name}**（${roleName}${reuseLabel}）`,
      '>',
      `> ${summary}`,
    ].join('\n');
    const syncMeta = {
      routeCode: 'subagent_sync',
      syncedFromSubagent: {
        subagentId: subRoom.id,
        subagentName: subRoom.name,
        roleId: subRoom.defaultRoleId,
        roleName,
        messageId: targetMsgId,
        reuseCount: Number(subRoom.reuseCount || 0),
        summary,
      },
    };

    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, 'completed', '', 'null', 'subagent_sync', '子代理结论同步回父会话', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        newParentMsgId,
        parentRoom.id,
        subRoom.defaultRoleId || 'chief',
        roleName,
        subRoom.defaultRoleId || 'chief',
        parentContent,
        JSON.stringify(syncMeta),
        ts,
        ts
      );
    db.db
      .prepare('UPDATE agent_chat_rooms SET updated_at = ? WHERE id = ?')
      .run(ts, parentRoom.id);

    const parentMessage = mapMessageRow(
      db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(newParentMsgId)
    );
    emitAgentChatEvent('message_created', {
      roomId: parentRoom.id,
      messageId: newParentMsgId,
      senderType: 'agent',
      roleId: subRoom.defaultRoleId || 'chief',
      status: 'completed',
      at: ts,
    });
    emitAgentChatEvent('subagent_updated', {
      parentRoomId: parentRoom.id,
      subagentId: subRoom.id,
      subagent: getRoomById(db, subRoom.id),
      parentMessageId: newParentMsgId,
      action: 'synced',
      at: ts,
    });
    emitAgentChatEvent('rooms_changed', { roomId: parentRoom.id, action: 'subagent_synced', at: ts });

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'sync_subagent_to_parent',
      target: `${subRoom.id}->${parentRoom.id}`,
      detail: `Synced subagent "${subRoom.name}" msg=${targetMsgId} to parent msg=${newParentMsgId}`,
    });

    sendJson(res, 200, {
      ok: true,
      alreadySynced: false,
      parentMessage,
    });
    return true;
  }

  // 7h. POST /api/agent-chat/rooms/:id/convert-native (convert acp_observed read-only subagent to kuro_native)
  const roomConvertNativeMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/convert-native$/);
  if (roomConvertNativeMatch && method === 'POST') {
    const sourceId = safeDecodeURIComponent(roomConvertNativeMatch[1]).trim();
    const srcSub = getRoomById(db, sourceId);
    if (!srcSub) {
      return sendError(res, 404, `子代理会话 ${sourceId} 不存在`);
    }
    if (srcSub.kind !== 'subagent') {
      return sendError(res, 400, '仅子代理会话支持转换为原生子代理');
    }
    if (srcSub.subagentSource !== 'acp_observed') {
      return sendError(res, 400, '该子代理已是 Kuro 原生子代理，可直接追问续聊');
    }
    const parentRoom = srcSub.parentRoomId ? getRoomById(db, srcSub.parentRoomId) : null;
    if (!parentRoom || (parentRoom.kind !== 'assistant' && parentRoom.kind !== 'dm')) {
      return sendError(res, 404, '父会话不存在或不支持转换原生子代理');
    }

    const body = await readJsonBody(req);
    const customTitle = String(body?.title ?? '')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim();
    if (customTitle.length > 32) {
      return sendError(res, 400, '子代理名称不超过 32 个字符');
    }
    const roles = await dsh.fetchRoles({ includeRemote: true });
    const enabledRoles = roles.filter((r) => r && r.enabled !== false);
    const requestedRoleId = String(body?.roleId ?? '').trim();
    const targetRole =
      (requestedRoleId && enabledRoles.find((r) => r.id === requestedRoleId)) ||
      enabledRoles.find((r) => r.id === srcSub.defaultRoleId) ||
      enabledRoles.find((r) => r.id === parentRoom.defaultRoleId) ||
      enabledRoles[0] ||
      BUILTIN_DSH_ROLES[0];

    const newSubId = `room-sub-${crypto.randomBytes(4).toString('hex')}`;
    const baseName = srcSub.name || 'ACP 子代理';
    const newName = (
      customTitle ||
      (baseName.length <= 27 ? `${baseName} · 原生` : `${baseName.slice(0, 26)}·原生`)
    ).slice(0, 32);
    const newModelOverride = String(body?.modelOverride ?? body?.model ?? srcSub.modelOverride ?? '')
      .trim()
      .slice(0, 128);
    const ts = nowIso();

    const srcMsgs = getRoomMessages(db, sourceId);
    const seedParts = [];
    if (srcSub.subagentSummary) {
      seedParts.push(srcSub.subagentSummary);
    } else if (srcMsgs.length > 0) {
      const latestAgentMsg = [...srcMsgs].reverse().find((m) => m.senderType === 'agent' && m.content);
      if (latestAgentMsg) seedParts.push(extractSubagentSummary(latestAgentMsg.content, 600));
    }
    const seedSummary = seedParts.join('\n').trim() || srcSub.description || '已继承原 ACP 观测子代理上下文，请直接输入追问继续处理。';

    db.db
      .prepare(`
        INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
          dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
          archived, session_group_id, subagent_source, subagent_role_key, subagent_state,
          subagent_summary, reuse_count, model_override, last_read_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, '', ?, 0, 'subagent', 'subagent_converted', ?, ?, 0, ?, 'kuro_native', ?, 'standby', ?, 0, ?, ?, ?, ?)
      `)
      .run(
        newSubId,
        newName,
        `由 ACP 观测子代理「${baseName}」转建的可续聊原生子代理`,
        targetRole.id,
        JSON.stringify([targetRole.id]),
        Number(parentRoom.contextBudgetTokens || 12000),
        Number(parentRoom.continuousWindowSec || 180),
        Number(parentRoom.idleSplitMinutes || 30),
        targetRole.id,
        ts,
        `conv-${newSubId}`,
        parentRoom.id,
        srcSub.spawnedByMsgId || '',
        `subagent-of-${parentRoom.id}`,
        normalizeSubagentRoleKey(srcSub.subagentRoleKey || targetRole.id, targetRole.id),
        extractSubagentSummary(seedSummary, 180),
        newModelOverride,
        ts,
        ts,
        ts
      );

    const seedMsgId = generateId('msg');
    const seedContent = `已接力自底层 ACP 观测子代理「${baseName}」的上下文摘要：\n\n${seedSummary}\n\n你可以直接在此输入框继续追问。`;
    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, 'completed', '', 'null', 'acp_convert_seed', '从 ACP 观测子代理转建原生子代理', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        seedMsgId,
        newSubId,
        targetRole.id,
        targetRole.name || targetRole.id,
        targetRole.id,
        seedContent,
        JSON.stringify({
          convertedFromSubagentId: sourceId,
          source: 'acp_observed',
        }),
        ts,
        ts
      );

    const newSubagent = getRoomById(db, newSubId);
    emitAgentChatEvent('subagent_updated', {
      parentRoomId: parentRoom.id,
      subagentId: newSubId,
      subagent: newSubagent,
      parentMessageId: srcSub.spawnedByMsgId || '',
      action: 'created',
      at: ts,
    });
    emitAgentChatEvent('rooms_changed', {
      roomId: parentRoom.id,
      action: 'subagent_converted',
      at: ts,
    });
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'convert_acp_subagent_native',
      target: `${sourceId}->${newSubId}`,
      detail: `Converted acp_observed subagent "${baseName}" to kuro_native "${newName}" under ${parentRoom.id}`,
    });

    sendJson(res, 201, {
      ok: true,
      subagent: newSubagent,
      convertedFromId: sourceId,
    });
    return true;
  }

  // 8. GET / POST /api/agent-chat/rooms/:id/messages
  const roomMsgsMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/messages$/);
  if (roomMsgsMatch) {
    const roomId = safeDecodeURIComponent(roomMsgsMatch[1]).trim();
    if (roomId === ASSISTANT_INBOX_ROOM_ID) {
      ensureAssistantInboxRoom(db);
    }
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    if (method === 'GET') {
      reapStaleInProcessMessages(db, roomId);
      let messages = getRoomMessages(db, roomId);
      const syncTargets = [[roomId, messages]];
      if (dsh.isLiveReady()) {
        const spawnedRoomIds = [
          ...new Set(messages.map((m) => m?.spawnedChannel?.roomId).filter((id) => id && id !== roomId)),
        ].slice(-6);
        for (const spRoomId of spawnedRoomIds) {
          syncTargets.push([spRoomId, getRoomMessages(db, spRoomId)]);
        }
      }
      await Promise.all(
        syncTargets.map(([targetRoomId, targetMessages]) =>
          syncLiveRoomTasks(db, dsh, targetRoomId, targetMessages)
        )
      );
      if (parseBool(url?.searchParams?.get('markRead'), false)) {
        markRoomAsRead(db, roomId);
      }
      messages = enrichMessagesWithSpawnedChannels(db, getRoomMessages(db, roomId));
      const refreshedRoom = getRoomById(db, roomId);
      const roles = await dsh.fetchRoles({ includeRemote: true });
      const { contextStats: baseContextStats } = assembleRoomContext({ room: refreshedRoom, messages, roles });
      const contextStats = enrichContextStatsWithRoles(baseContextStats, {
        db,
        room: refreshedRoom,
        messages,
        roles,
      });
      const activeSubagents = getActiveSubagents(messages);
      const artifacts = getRoomArtifacts(db, roomId);
      const todos = getRoomTodos(db, roomId);
      const subagentExtra = {};
      if (refreshedRoom.kind === 'assistant' || refreshedRoom.kind === 'dm') {
        subagentExtra.subagents = listSubagentsForParent(db, roomId);
      } else if (refreshedRoom.kind === 'subagent') {
        subagentExtra.parentRoom = refreshedRoom.parentRoomId
          ? getRoomById(db, refreshedRoom.parentRoomId)
          : null;
        subagentExtra.siblingSubagents = refreshedRoom.parentRoomId
          ? listSubagentsForParent(db, refreshedRoom.parentRoomId)
          : [];
      }

      sendJson(res, 200, {
        ok: true,
        room: refreshedRoom,
        messages,
        activeSubagents,
        contextStats,
        artifacts,
        todos,
        ...subagentExtra,
      });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const rawAttachmentIds = Array.isArray(body.attachmentIds)
        ? [...new Set(body.attachmentIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 12)
        : [];
      const attachmentRows = [];
      for (const attId of rawAttachmentIds) {
        const row = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(attId);
        if (!row) {
          return sendError(res, 404, `附件 ${attId} 不存在`);
        }
        attachmentRows.push(row);
      }

      const attachmentsMeta = attachmentRows.map((row) => {
        const mapped = mapArtifactRow(row);
        return {
          id: mapped.id,
          label: mapped.label,
          title: mapped.title,
          filename: mapped.filename,
          category: mapped.category,
          mimeType: mapped.mimeType,
          sizeBytes: mapped.sizeBytes,
          storagePath: mapped.storagePath,
          previewUrl: mapped.previewUrl,
        };
      });

      const textAttachmentParts = [];
      const imageDataUrls = [];
      for (const row of attachmentRows) {
        const mapped = mapArtifactRow(row);
        if (mapped.category === 'image' && /^image\/(?:png|jpeg|gif|webp)$/i.test(mapped.mimeType)) {
          if (mapped.sizeBytes <= MAX_MULTIMODAL_IMAGE_BYTES) {
            try {
              const imgBuf = await readArtifactBuffer(db, row);
              if (imgBuf.length <= MAX_MULTIMODAL_IMAGE_BYTES) {
                imageDataUrls.push(`data:${mapped.mimeType};base64,${imgBuf.toString('base64')}`);
              }
            } catch {
              // Ignore unreadable image buffer
            }
          }
        } else if (mapped.excerpt) {
          textAttachmentParts.push(`[用户引用文件 ${mapped.label} (${mapped.filename})]:\n${mapped.excerpt}`);
        }
      }
      const textAttachmentBlock = textAttachmentParts.join('\n\n');

      let content = String(body.content ?? '').trim();
      if (!content && attachmentsMeta.length > 0) {
        content = `请查看附件：${attachmentsMeta.map((a) => a.label).join('、')}`;
      }
      if (!content) {
        return sendError(res, 400, '消息内容不能为空');
      }
      if (content.length > 20000) {
        return sendError(res, 400, '消息内容不能超过 20000 个字符');
      }

      // Slash command /subagent [--new] [@roleNameOrId] <prompt>
      const slashSubagent = parseSubagentSlashCommand(content);
      if (slashSubagent.matched) {
        if (room.kind === 'channel') {
          return sendError(res, 400, '仅单聊会话支持 /subagent 子代理派发');
        }
        if (room.kind === 'subagent') {
          return sendError(res, 400, '不支持在子代理内再嵌套派生子代理');
        }
        if (slashSubagent.error) {
          return sendError(res, 400, slashSubagent.error);
        }
        const slashNowMs =
          Number.isFinite(Number(body.nowMs)) && Number(body.nowMs) > 0
            ? Number(body.nowMs)
            : Date.now();
        try {
          const result = await spawnOrReuseSubagent({
            db,
            dsh,
            ctx,
            actor,
            parentRoom: room,
            prompt: slashSubagent.prompt,
            roleRef: slashSubagent.roleRef,
            forceNew: slashSubagent.forceNew,
            autoReuse: !slashSubagent.forceNew,
            fromSlashCommand: true,
            slashRawContent: content,
            nowMs: slashNowMs,
          });
          const latestParentMessages = getRoomMessages(db, roomId);
          sendJson(res, 201, {
            ok: true,
            room: getRoomById(db, roomId),
            autoJoinedRoleIds: [],
            dividerMessage: null,
            userMessage: result.parentUserMessage,
            agentMessages: result.parentMessage ? [result.parentMessage] : [],
            subagent: result.subagent,
            reused: result.reused,
            subagentUserMessage: result.subagentUserMessage,
            subagentAgentMessages: result.subagentAgentMessages,
            spawnedChannel: null,
            routing: {
              targetRoleIds: [result.subagent.defaultRoleId],
              primaryRoleId: result.subagent.defaultRoleId,
              routeMode: 'subagent_delegation',
              reason: result.reused ? 'subagent_reused' : 'subagent_created',
              routeReason: '通过 /subagent 派发子代理',
              replyQuote: null,
              useTeam: false,
              reviewMode: '',
            },
            inFlightAction: 'normal',
            affectedMsgId: '',
            activeSubagents: getActiveSubagents(latestParentMessages),
          });
          return true;
        } catch (err) {
          return sendError(res, Number(err?.statusCode || 400), err?.message || '派发子代理失败');
        }
      }

      // Direct follow-up inside a subagent room (kuro_native in-session reuse)
      if (room.kind === 'subagent') {
        if (room.subagentSource === 'acp_observed') {
          return sendError(res, 400, '底层 ACP 观测子代理为只读透视，请点击「转原生子代理继续」');
        }
        if (room.subagentState === 'running') {
          return sendError(res, 409, '该子代理正在运行中，请等待本轮完成或先停止');
        }
        const followUpTs = nowIso(
          Number.isFinite(Number(body.nowMs)) && Number(body.nowMs) > 0
            ? Number(body.nowMs)
            : Date.now()
        );
        const nextReuseCount = Number(room.reuseCount || 0) + 1;
        db.db
          .prepare(`
            UPDATE agent_chat_rooms
            SET reuse_count = ?, subagent_state = 'running', archived = 0, updated_at = ?
            WHERE id = ?
          `)
          .run(nextReuseCount, followUpTs, roomId);
        room.reuseCount = nextReuseCount;
        room.subagentState = 'running';
        const refreshedSubRoom = getRoomById(db, roomId);
        if (room.parentRoomId) {
          updateSubagentCardsInParentRoom(db, {
            parentRoomId: room.parentRoomId,
            subagentId: roomId,
            spawnedByMsgId: room.spawnedByMsgId || '',
            patch: {
              state: 'running',
              reuseCount: nextReuseCount,
              latestStep: `用户手动追问续聊中（第 ${nextReuseCount} 次复用）…`,
              startedAt: followUpTs,
              finishedAt: '',
            },
            ts: followUpTs,
          });
        }
        emitAgentChatEvent('subagent_updated', {
          parentRoomId: room.parentRoomId || '',
          subagentId: roomId,
          subagent: refreshedSubRoom,
          parentMessageId: room.spawnedByMsgId || '',
          action: 'reused',
          at: followUpTs,
        });
      }

      const explicitRoleIds = Array.isArray(body.explicitRoleIds) ? body.explicitRoleIds : [];
      const replyToMessageIds = [];
      const seenReplyToIds = new Set();
      if (Array.isArray(body.replyToMessageIds)) {
        for (const rawId of body.replyToMessageIds) {
          const cleanId = String(rawId ?? '').trim();
          if (!cleanId || seenReplyToIds.has(cleanId)) continue;
          seenReplyToIds.add(cleanId);
          replyToMessageIds.push(cleanId);
          if (replyToMessageIds.length >= 10) break;
        }
      }
      const singleReplyId = String(body.replyToMessageId ?? body.replyToMsgId ?? '').trim();
      if (replyToMessageIds.length === 0 && singleReplyId) {
        replyToMessageIds.push(singleReplyId);
      }
      const replyToMsgId = replyToMessageIds[0] || '';
      const teamMode = parseBool(body.teamMode, false);
      const skipAutoDivider = parseBool(body.skipAutoDivider, false);
      const forceNewSubagent = parseBool(body.forceNewSubagent, false);
      const disableAutoSpawn = body.disableAutoSpawn === true || parseBool(body.disableAutoSpawn, false);
      const forceSpawnChannel = parseBool(body.forceSpawnChannel, false);
      const rawInFlightPolicy = String(body.inFlightPolicy ?? 'auto').trim();
      if (!VALID_IN_FLIGHT_POLICIES.has(rawInFlightPolicy)) {
        return sendError(res, 400, 'inFlightPolicy 必须为 auto、interrupt_merge、guide 或 parallel');
      }
      let pageContext = null;
      try {
        pageContext = sanitizePageContext(body.pageContext);
      } catch (err) {
        return sendError(res, err?.statusCode || 400, err?.message || 'pageContext 格式无效');
      }
      const nowMs =
        Number.isFinite(Number(body.nowMs)) && Number(body.nowMs) > 0
          ? Number(body.nowMs)
          : Date.now();

      const preflightStartedAt = Date.now();
      const copilotCtx = buildCopilotCtx(ctx, actor);
      const isChitchatMsg = isCasualGreetingOrChitchat(content);
      const needPageSnapshot = Boolean(
        !isChitchatMsg && pageContext && pageContext.enabled !== false && pageContext.view
      );
      const pageSnapshotPromise = needPageSnapshot
        ? extractPageSnapshot(copilotCtx, pageContext.view).catch(() => null)
        : Promise.resolve(null);
      const prefetchedModelsPromise =
        dsh.isLiveReady() || dsh.isModelGatewayChatReady?.()
          ? dsh.fetchModels({ forceRefresh: false }).catch(() => null)
          : Promise.resolve(null);
      const roles = await dsh.fetchRoles({ includeRemote: true });
      const roleById = new Map(roles.map((r) => [r.id, r]));
      const existingMessages = getRoomMessages(db, roomId);
      const existingMsgById = new Map(existingMessages.map((m) => [m.id, m]));

      for (const qid of replyToMessageIds) {
        if (!existingMsgById.has(qid)) {
          return sendError(res, 404, `引用的消息 ${qid} 不存在`);
        }
      }
      const replyToSnapshots = replyToMessageIds.map((qid) => {
        const m = existingMsgById.get(qid);
        const mRole = m.roleId || '';
        const senderName =
          m.senderName ||
          (m.senderType === 'user' ? '用户' : roleById.get(mRole)?.name || mRole || 'Agent');
        return {
          id: m.id,
          senderType: m.senderType || 'user',
          roleId: mRole,
          senderName,
          snippet: String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 240),
        };
      });
      const replyToSnapshot = replyToSnapshots[0] || null;

      // Step 1: Evaluate automatic context divider
      let dividerMessage = null;
      let currentDividerId = room.dividerMsgId;
      if (!skipAutoDivider) {
        const dividerDecision = evaluateAutoDivider({
          messages: existingMessages,
          newContent: content,
          replyToMsgId,
          nowMs,
          idleSplitMinutes: room.idleSplitMinutes,
          dividerMsgId: room.dividerMsgId,
          contextBudgetTokens: room.contextBudgetTokens,
          roles,
          roomKind: room.kind || 'channel',
        });
        if (dividerDecision.shouldSplit) {
          const divId = generateId('div');
          const divTs = nowIso(nowMs - 2);
          const divMeta = {
            reason: dividerDecision.reason,
            shiftKind: dividerDecision.shiftKind || dividerDecision.reason,
            summary: dividerDecision.summary,
            prevTopics: dividerDecision.prevTopics || [],
            newTopics: dividerDecision.newTopics || [],
            elapsedMinutes: dividerDecision.elapsedMinutes || 0,
            undoable: true,
          };
          db.db
            .prepare(`
              INSERT INTO agent_chat_messages (
                id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
                content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
                dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
                usage_json, meta_json, created_at, updated_at
              ) VALUES (?, ?, 'divider', 'context-steward', '上下文管家', '', 1, ?, 'completed', '', 'null', 'auto_divider', ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
            `)
            .run(
              divId,
              roomId,
              dividerDecision.dividerText,
              dividerDecision.reason,
              JSON.stringify(divMeta),
              divTs,
              divTs
            );
          db.db
            .prepare('UPDATE agent_chat_rooms SET divider_msg_id = ?, updated_at = ? WHERE id = ?')
            .run(divId, divTs, roomId);
          currentDividerId = divId;
          dividerMessage = mapMessageRow(
            db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(divId)
          );
          existingMessages.push(dividerMessage);
        }
      }

      // Step 1a: Auto-unsettle settled session when user sends a new message
      if (room.settled) {
        const unsettleTs = nowIso(nowMs);
        db.db
          .prepare('UPDATE agent_chat_rooms SET settled = 0, updated_at = ? WHERE id = ?')
          .run(unsettleTs, roomId);
        room.settled = false;
        emitAgentChatEvent('room_updated', {
          roomId,
          action: 'unsettled',
          settled: false,
          at: unsettleTs,
        });
        emitAgentChatEvent('rooms_changed', {
          roomId,
          action: 'unsettled',
          settled: false,
          at: unsettleTs,
        });
      }

      // Step 1b: Unified Lightweight LLM Semantic Dispatch (once per incoming user turn)
      const liveReadyForSpawn = dsh.isLiveReady();
      const gatewayAvailableForDispatch = Boolean(dsh.isModelGatewayChatReady?.());
      const gatewayReadyForSpawn = !liveReadyForSpawn && gatewayAvailableForDispatch;
      const demoModeFlag = Boolean(ctx?.config?.demoMode);
      const configuredExecModeForSpawn = getEffectiveExecutionMode(db, dsh);
      const isUnconfiguredProdForSpawn =
        !liveReadyForSpawn &&
        !gatewayReadyForSpawn &&
        configuredExecModeForSpawn !== 'local_acp' &&
        !demoModeFlag;
      const disableSemanticDispatch =
        body.disableSemanticDispatch === true ||
        parseBool(body.disableSemanticDispatch, false) ||
        ctx?.config?.disableSemanticDispatch === true ||
        process.env.KURO_DISABLE_SEMANTIC_DISPATCH === '1';
      const semanticLlmCaller =
        typeof ctx?.semanticDispatchLlmCaller === 'function'
          ? ctx.semanticDispatchLlmCaller
          : typeof dsh?.semanticDispatchLlmCaller === 'function'
            ? dsh.semanticDispatchLlmCaller
            : null;
      const skipGatewayOnlySingleAssistantLlm =
        !liveReadyForSpawn &&
        !semanticLlmCaller &&
        room.kind === 'assistant' &&
        room.origin !== 'inbox_task' &&
        disableAutoSpawn;

      let semanticMs = 0;
      const semanticPromise =
        !demoModeFlag &&
        !isUnconfiguredProdForSpawn &&
        !disableSemanticDispatch &&
        !skipGatewayOnlySingleAssistantLlm &&
        Boolean(String(content || '').trim())
          ? (() => {
              const enabledRoleIds = roles.filter((r) => r && r.enabled !== false).map((r) => r.id);
              const rawRoomMembers = room.memberRoleIds ?? room.member_role_ids;
              const semanticAvailableRoleIds =
                room.kind === 'dm' || room.kind === 'subagent'
                  ? [String(room.defaultRoleId || '').trim()].filter(Boolean)
                  : room.kind === 'channel' && Array.isArray(rawRoomMembers) && rawRoomMembers.length > 0
                    ? rawRoomMembers
                        .map((id) => String(id || '').trim())
                        .filter((id) => enabledRoleIds.includes(id))
                    : enabledRoleIds;
              const semanticExplicitRoles = [
                ...new Set([
                  ...(Array.isArray(explicitRoleIds) ? explicitRoleIds : [])
                    .map((id) => String(id || '').trim())
                    .filter(Boolean),
                  ...extractExplicitMentions(content, roles),
                ]),
              ];
              const { segment: semHistSeg } = getActiveSegmentAfterLastDivider(
                existingMessages,
                currentDividerId
              );
              const semanticHistorySummary = semHistSeg
                .filter((m) => m && m.senderType !== 'divider' && m.status !== 'cancelled' && m.status !== 'failed')
                .slice(-4)
                .map((m) => {
                  const who = m.senderType === 'user' ? '用户' : m.senderName || m.roleId || 'Agent';
                  const txt = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 80);
                  return txt ? `${who}: ${txt}` : '';
                })
                .filter(Boolean)
                .join(' | ')
                .slice(0, 380);
              const semStartedAt = Date.now();
              return dispatchSemantics({
                text: content,
                roomKind: room.kind || 'channel',
                roomOrigin: room.origin || '',
                roles,
                availableRoleIds: semanticAvailableRoleIds,
                explicitRoleIds: semanticExplicitRoles,
                pageContext,
                hasImages: imageDataUrls.length > 0,
                hasTextAttachments: Boolean(textAttachmentBlock),
                liveReady: liveReadyForSpawn,
                gatewayAvailable: gatewayAvailableForDispatch,
                dsh,
                llmCaller: semanticLlmCaller,
                timeoutMs: Number(ctx?.config?.semanticDispatchTimeoutMs) || 4500,
                historySummary: semanticHistorySummary,
              })
                .then((res) => {
                  semanticMs = Date.now() - semStartedAt;
                  return res;
                })
                .catch(() => {
                  semanticMs = Date.now() - semStartedAt;
                  return null;
                });
            })()
          : Promise.resolve(null);

      const [semanticDecision, activePageSnapshot, preloadedModels] = await Promise.all([
        semanticPromise,
        pageSnapshotPromise,
        prefetchedModelsPromise,
      ]);
      const preflightMs = Date.now() - preflightStartedAt;
      const preflightTimings = { semanticMs, preflightMs };

      // In resident main assistant session, evaluate multi-role collaboration & auto-spawn #channel
      if (
        room.kind === 'assistant' &&
        room.origin !== 'inbox_task' &&
        room.origin !== 'inbox' &&
        !disableAutoSpawn &&
        !isUnconfiguredProdForSpawn
      ) {
        let spawnPlan;
        if (semanticDecision && semanticDecision.source === 'llm') {
          const enabledRoleList = roles.filter((r) => r && r.enabled !== false);
          const enabledRoleById = new Map(enabledRoleList.map((r) => [r.id, r]));
          const explicitMentionSet = new Set();
          const explicitMentionIds = [];
          for (const rawId of Array.isArray(explicitRoleIds) ? explicitRoleIds : []) {
            const clean = String(rawId || '').trim();
            const matched =
              enabledRoleById.get(clean) ||
              enabledRoleList.find(
                (r) => String(r.name || '').trim().toLowerCase() === clean.toLowerCase()
              );
            if (matched && !explicitMentionSet.has(matched.id)) {
              explicitMentionSet.add(matched.id);
              explicitMentionIds.push(matched.id);
            }
          }
          for (const id of extractExplicitMentions(content, enabledRoleList)) {
            if (enabledRoleById.has(id) && !explicitMentionSet.has(id)) {
              explicitMentionSet.add(id);
              explicitMentionIds.push(id);
            }
          }

          const shouldSpawnBySemantic =
            semanticDecision.dispatchMode === 'collab_channel' ||
            Boolean(forceSpawnChannel) ||
            explicitMentionIds.length >= 2;

          if (!shouldSpawnBySemantic) {
            spawnPlan = {
              shouldSpawn: false,
              trigger: 'none',
              reason: semanticDecision.reason || 'semantic_single_1v1',
              channelName: '',
              defaultRoleId: 'chief',
              specialistRoleIds: [],
              memberRoleIds: [],
              selectedRoles: [],
              specialistRoles: [],
            };
          } else {
            const turn1SpecialistIds = [];
            const addTurn1Specialist = (id) => {
              const cleanId = String(id || '').trim();
              if (!cleanId || cleanId === 'chief' || !enabledRoleById.has(cleanId)) return;
              if (!turn1SpecialistIds.includes(cleanId) && turn1SpecialistIds.length < 4) {
                turn1SpecialistIds.push(cleanId);
              }
            };
            addTurn1Specialist(semanticDecision.primaryRoleId);
            for (const sid of Array.isArray(semanticDecision.supportRoleIds)
              ? semanticDecision.supportRoleIds
              : []) {
              addTurn1Specialist(sid);
            }
            for (const eid of explicitMentionIds) {
              addTurn1Specialist(eid);
            }
            if (turn1SpecialistIds.length < 2) {
              for (const cand of ['developer', 'operator', 'guardian', 'researcher']) {
                if (turn1SpecialistIds.length >= 2) break;
                addTurn1Specialist(cand);
              }
            }

            const memberRoleIds = [];
            const addMember = (id) => {
              if (id && enabledRoleById.has(id) && !memberRoleIds.includes(id)) {
                memberRoleIds.push(id);
              }
            };
            addMember('chief');
            for (const id of turn1SpecialistIds) addMember(id);
            if (semanticDecision.needsPostReview && enabledRoleById.has('reviewer')) {
              addMember('reviewer');
            }

            const nonReviewerFirst = turn1SpecialistIds.find((id) => id !== 'reviewer');
            const defaultRoleId = nonReviewerFirst || turn1SpecialistIds[0] || 'developer';
            const selectedRoles = memberRoleIds.map((id) => enabledRoleById.get(id)).filter(Boolean);
            const specialistRoles = turn1SpecialistIds.map((id) => enabledRoleById.get(id)).filter(Boolean);
            const specialistNames = specialistRoles.map((r) => r.name);
            const trigger = forceSpawnChannel
              ? 'force_spawn'
              : explicitMentionIds.length >= 2
                ? 'multi_mention'
                : 'semantic_collab';
            const channelName = deriveSpawnedChannelName(content, pageContext);
            const semReasonText = String(semanticDecision.reason || '').trim();
            const reason = semReasonText
              ? `语义调度协同拉群（${specialistNames.join('、')}）：${semReasonText}`
              : `语义调度识别多角色协同需求，自动编排 ${specialistNames.join('、')} 联合推进`;

            spawnPlan = {
              shouldSpawn: true,
              trigger,
              reason,
              channelName,
              defaultRoleId,
              specialistRoleIds: turn1SpecialistIds,
              memberRoleIds,
              selectedRoles,
              specialistRoles,
            };
          }
        } else {
          spawnPlan = evaluateAssistantChannelSpawn({
            content,
            roles,
            pageContext,
            explicitRoleIds,
            forceSpawnChannel,
          });
        }

        if (spawnPlan.shouldSpawn) {
          const newChannelId = generateId('room');
          const channelName = spawnPlan.channelName;
          const userMsgId = generateId('msg');
          const assistantMsgId = generateId('msg');
          const userTs = nowIso(nowMs);
          const spawnReplyTs = nowIso(nowMs + 1);
          const channelInitTs = nowIso(nowMs + 2);
          const configuredExecMode = getEffectiveExecutionMode(db, dsh);
          const chiefRole = roleById.get('chief') || {
            id: 'chief',
            name: '主助理 · 小黑',
            avatar: 'chief',
            defaultModel: DEFAULT_ACP_MODEL,
          };
          const specialistNames = spawnPlan.specialistRoles.map((r) => r.name);

          // 1) Create new #channel row (origin = 'assistant_spawn', parent_room_id = room.id)
          db.db
            .prepare(`
              INSERT INTO agent_chat_rooms (
                id, name, description, default_role_id, member_role_ids_json,
                auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
                idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
                dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
                archived, last_read_at, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, '', ?, 0, 'channel', 'assistant_spawn', ?, ?, 0, '', ?, ?)
            `)
            .run(
              newChannelId,
              channelName,
              `由主助理自动创建的协同频道：${content.replace(/\s+/g, ' ').slice(0, 180)}`,
              spawnPlan.defaultRoleId,
              JSON.stringify(spawnPlan.memberRoleIds),
              room.contextBudgetTokens || 12000,
              room.continuousWindowSec || 180,
              room.idleSplitMinutes || 30,
              spawnPlan.defaultRoleId,
              channelInitTs,
              `conv-${newChannelId}`,
              room.id,
              assistantMsgId,
              channelInitTs,
              channelInitTs
            );

          // 2) Save user's original message in room-assistant-main
          db.db
            .prepare(`
              INSERT INTO agent_chat_messages (
                id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
                content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
                dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
                usage_json, meta_json, created_at, updated_at
              ) VALUES (?, ?, 'user', ?, ?, '', 1, ?, 'completed', ?, 'null', 'assistant_spawn', ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
            `)
            .run(
              userMsgId,
              roomId,
              actor,
              actor,
              content,
              replyToMsgId,
              spawnPlan.reason,
              JSON.stringify({
                routeCode: 'assistant_spawn',
                spawnedChannelId: newChannelId,
                ...(replyToMessageIds.length > 0
                  ? { replyToMessageIds, replyToSnapshots, replyToSnapshot }
                  : {}),
                ...(pageContext ? { pageContext } : {}),
              }),
              userTs,
              userTs
            );

          // 3) Save immediate completed assistant card message in room-assistant-main
          const replyContent = `已识别该任务需要多专长角色配合，为你新建频道 **#${channelName}**，并拉入 **${specialistNames.join('、')}** 协同推进。你可以在下方卡片直接改名，或点击进入频道查看实时进展。`;
          const spawnedChannelPayload = {
            roomId: newChannelId,
            name: channelName,
            memberRoleIds: spawnPlan.memberRoleIds,
            memberRoles: spawnPlan.selectedRoles.map((r) => ({
              id: r.id,
              name: r.name,
              avatar: r.avatar,
            })),
            reason: spawnPlan.reason,
            createdAt: spawnReplyTs,
          };
          const spawnTraces = [
            {
              id: generateId('tr'),
              tool: 'channel_spawn',
              output: `自动新建协同频道 #${channelName} (${newChannelId})，成员：${spawnPlan.selectedRoles.map((r) => r.name).join('、')}`,
              at: spawnReplyTs,
            },
          ];
          const spawnModelUsed =
            chiefRole.defaultModel && chiefRole.defaultModel !== 'antigravity/gemini-4-hydrogen'
              ? chiefRole.defaultModel
              : DEFAULT_ACP_MODEL;
          const spawnMeta = {
            mode: liveReadyForSpawn ? 'live' : gatewayReadyForSpawn ? 'model_gateway' : 'demo',
            executionMode: gatewayReadyForSpawn ? 'model_gateway' : configuredExecMode,
            modelUsed: spawnModelUsed,
            thoughtLevel: 'high',
            routeCode: 'assistant_spawn',
            spawnedChannel: spawnedChannelPayload,
            ...(pageContext ? { pageContext } : {}),
          };

          db.db
            .prepare(`
              INSERT INTO agent_chat_messages (
                id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
                content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
                dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
                usage_json, meta_json, created_at, updated_at
              ) VALUES (?, ?, 'agent', 'chief', ?, 'chief', 1, ?, 'completed', ?, 'null', 'assistant_spawn', ?, '', 0, '', ?, 'null', 'null', 'null', ?, ?, ?)
            `)
            .run(
              assistantMsgId,
              roomId,
              resolveDisplaySenderName(chiefRole, room),
              replyContent,
              userMsgId,
              spawnPlan.reason,
              JSON.stringify(spawnTraces),
              JSON.stringify(spawnMeta),
              spawnReplyTs,
              spawnReplyTs
            );

          db.db
            .prepare('UPDATE agent_chat_rooms SET spawned_by_msg_id = ? WHERE id = ?')
            .run(assistantMsgId, newChannelId);

          db.db
            .prepare(
              'UPDATE agent_chat_rooms SET last_active_role_id = ?, last_user_msg_at = ?, updated_at = ? WHERE id = ?'
            )
            .run('chief', userTs, spawnReplyTs, roomId);
          maybeAutoTitleSession(db, room, content, userTs);

          // 4) Immediately start multi-role background execution in newChannelId!
          // Reviewer (自动审核员) only audits post-delivery via EGM — never race in turn-1 root-cause diagnosis
          const chUserMsgId = generateId('msg');
          const nonReviewerSpecialists = spawnPlan.specialistRoleIds.filter((id) => id !== 'reviewer');
          const turn1TargetRoleIds =
            nonReviewerSpecialists.length > 0 ? nonReviewerSpecialists : spawnPlan.specialistRoleIds;
          const turn1PrimaryRoleId =
            spawnPlan.defaultRoleId === 'reviewer' && nonReviewerSpecialists.length > 0
              ? nonReviewerSpecialists[0]
              : spawnPlan.defaultRoleId;
          const chRouting = {
            targetRoleIds: turn1TargetRoleIds,
            primaryRoleId: turn1PrimaryRoleId,
            routeMode: 'assistant_spawn',
            reason: spawnPlan.trigger,
            routeReason: `主助理建群派单：${specialistNames.join('、')} 协同执行`,
            replyQuote: null,
            useTeam: false,
            reviewMode: 'egm',
          };

          db.db
            .prepare(`
              INSERT INTO agent_chat_messages (
                id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
                content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
                dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
                usage_json, meta_json, created_at, updated_at
              ) VALUES (?, ?, 'user', ?, ?, '', 1, ?, 'completed', '', 'null', 'assistant_spawn', ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
            `)
            .run(
              chUserMsgId,
              newChannelId,
              actor,
              actor,
              content,
              chRouting.routeReason,
              JSON.stringify({
                routeCode: 'assistant_spawn_init',
                spawnedFromRoomId: room.id,
                spawnedByMsgId: assistantMsgId,
                ...(pageContext ? { pageContext } : {}),
              }),
              channelInitTs,
              channelInitTs
            );

          // Auto-seed clean per-role task todos in newly spawned collaborative #channel
          const seedTodoStmt = db.db.prepare(`
            INSERT INTO agent_chat_todos (
              id, room_id, message_id, title, status, assignee_role_id, assignee_name,
              sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?, ?, ?)
          `);
          const shortGoal = content.replace(/\s+/g, ' ').trim().slice(0, 48);
          spawnPlan.specialistRoles.forEach((spRole, spIdx) => {
            seedTodoStmt.run(
              generateId('todo'),
              newChannelId,
              chUserMsgId,
              `${spRole.name}：处理「${shortGoal}」相关分析与交付`,
              spRole.id,
              spRole.name,
              spIdx,
              channelInitTs,
              channelInitTs
            );
          });

          const newChannelRoom = getRoomById(db, newChannelId);
          const chExistingMessages = getRoomMessages(db, newChannelId);
          await dispatchRoleMessagesInRoom({
            db,
            dsh,
            roomId: newChannelId,
            updatedRoom: newChannelRoom,
            roles,
            roleById,
            existingMessages: chExistingMessages,
            userMsgId: chUserMsgId,
            content,
            routing: chRouting,
            rawInFlightPolicy: 'parallel',
            forceNewSubagent: false,
            replyToMsgId: '',
            currentDividerId: '',
            pageContext,
            activePageSnapshot,
            copilotCtx,
            configuredExecMode,
            demoMode: demoModeFlag,
            textAttachmentBlock,
            imageDataUrls,
            semanticDecision,
            preloadedModels,
            preflightTimings,
            nowMs: nowMs + 3,
          });

          db.addAudit({
            actor,
            module: 'agent_chat',
            action: 'assistant_spawn_channel',
            target: newChannelId,
            detail: `Spawned channel "#${channelName}" from ${roomId} with roles=[${spawnPlan.specialistRoleIds.join(',')}]`,
          });

          const userMessage = mapMessageRow(
            db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(userMsgId)
          );
          const [enrichedAssistantMsg] = enrichMessagesWithSpawnedChannels(db, [
            mapMessageRow(
              db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(assistantMsgId)
            ),
          ]);
          const finalMessages = enrichMessagesWithSpawnedChannels(db, getRoomMessages(db, roomId));
          const latestRoomForStats = getRoomById(db, roomId);
          const { contextStats: baseSpawnContextStats } = assembleRoomContext({
            room: latestRoomForStats,
            messages: finalMessages,
            roles,
            pageContext,
            pageSnapshotText: activePageSnapshot?.summaryText || '',
            nowMs,
          });
          const contextStats = enrichContextStatsWithRoles(baseSpawnContextStats, {
            db,
            room: latestRoomForStats,
            messages: finalMessages,
            roles,
          });
          const spawnedChannelRoom = getRoomById(db, newChannelId);
          emitAgentChatEvent('message_created', {
            roomId,
            messageId: assistantMsgId,
            senderType: 'agent',
            roleId: 'chief',
            status: 'completed',
            at: spawnReplyTs,
          });
          emitAgentChatEvent('room_updated', { roomId: newChannelId, action: 'created', at: channelInitTs });
          emitAgentChatEvent('rooms_changed', { roomId: newChannelId, action: 'created', at: channelInitTs });

          sendJson(res, 201, {
            ok: true,
            room: latestRoomForStats,
            autoJoinedRoleIds: [],
            dividerMessage,
            userMessage,
            agentMessages: [enrichedAssistantMsg],
            spawnedChannel: spawnedChannelRoom,
            routing: {
              targetRoleIds: ['chief'],
              primaryRoleId: 'chief',
              spawnedRoleIds: spawnPlan.specialistRoleIds,
              routeMode: 'assistant_spawn',
              reason: spawnPlan.trigger,
              routeReason: spawnPlan.reason,
              replyQuote: null,
              useTeam: true,
              reviewMode: 'egm',
            },
            inFlightAction: 'normal',
            affectedMsgId: '',
            activeSubagents: getActiveSubagents(finalMessages),
            contextStats,
          });
          return true;
        }
      }

      // Step 2: Synchronous initial routing
      const priorMessagesBeforeUser = [...existingMessages];
      let routing = resolveRouting({
        room: { ...room, dividerMsgId: currentDividerId },
        content,
        roles,
        messages: priorMessagesBeforeUser,
        explicitRoleIds,
        replyToMsgId,
        teamMode,
        didAutoDivide: Boolean(dividerMessage),
        pageContext,
        semanticDecision,
        nowMs,
      });

      // Step 3 (Persist-First): Save user message & emit SSE BEFORE awaiting slow LLM speaker judge
      const userMsgId = generateId('msg');
      const userTs = nowIso(nowMs);
      const baseUserMeta = {
        routeCode: routing.reason || routing.routeMode,
        ...(replyToMessageIds.length > 0
          ? { replyToMessageIds, replyToSnapshots, replyToSnapshot }
          : {}),
        ...(pageContext ? { pageContext } : {}),
        ...(attachmentsMeta.length > 0 ? { attachments: attachmentsMeta } : {}),
      };
      db.db
        .prepare(`
          INSERT INTO agent_chat_messages (
            id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
            content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
            dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
            usage_json, meta_json, created_at, updated_at
          ) VALUES (?, ?, 'user', ?, ?, '', 1, ?, 'completed', ?, ?, ?, ?, '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
        `)
        .run(
          userMsgId,
          roomId,
          actor,
          actor,
          content,
          replyToMsgId,
          JSON.stringify(routing.replyQuote || null),
          routing.routeMode,
          routing.routeReason,
          JSON.stringify(baseUserMeta),
          userTs,
          userTs
        );

      if (attachmentRows.length > 0) {
        const bindStmt = db.db.prepare(`
          UPDATE agent_chat_artifacts
          SET message_id = ?,
              room_id = CASE WHEN room_id = '' THEN ? ELSE room_id END,
              room_title = CASE WHEN room_title = '' THEN ? ELSE room_title END,
              updated_at = ?
          WHERE id = ? AND message_id = ''
        `);
        for (const attRow of attachmentRows) {
          bindStmt.run(userMsgId, roomId, room.name || roomId, userTs, attRow.id);
        }
      }

      let userMessage = mapMessageRow(
        db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(userMsgId)
      );
      existingMessages.push(userMessage);
      emitAgentChatEvent('message_created', {
        roomId,
        messageId: userMsgId,
        senderType: 'user',
        roleId: '',
        status: 'completed',
        at: userTs,
      });

      // Step 2b: Optional lightweight Flash Speaker Judge for unmatched #channel messages
      let routingUpdatedByJudge = false;
      if (routing?.needsLlmJudge && room.kind === 'channel') {
        const rawMembersForJudge = room.memberRoleIds ?? room.member_role_ids;
        const judgeMemberSet = new Set(
          rawMembersForJudge === null || rawMembersForJudge === undefined
            ? roles.map((r) => r.id)
            : Array.isArray(rawMembersForJudge)
              ? rawMembersForJudge.map((id) => String(id || '').trim()).filter(Boolean)
              : []
        );
        const availableRolesForJudge = roles.filter(
          (r) => r.enabled !== false && judgeMemberSet.has(r.id)
        );
        const judgedRouting = await judgeGroupChatSpeakers({
          dsh,
          db,
          room: { ...room, dividerMsgId: currentDividerId },
          content,
          messages: priorMessagesBeforeUser,
          availableRoles: availableRolesForJudge,
          fallbackRouting: routing,
        });
        if (judgedRouting && judgedRouting !== routing) {
          routing = judgedRouting;
          routingUpdatedByJudge = true;
        }
      }

      // Step 2c: Auto-Join dynamically routed specialist roles into #channel if not yet members
      const autoJoinedRoleIds = [];
      let nextMemberRoleIds = [...(room.memberRoleIds || [])];
      if (room.kind === 'channel') {
        const existingMemberSet = new Set(nextMemberRoleIds);
        for (const targetRid of routing.targetRoleIds || []) {
          if (targetRid && roleById.has(targetRid) && !existingMemberSet.has(targetRid)) {
            existingMemberSet.add(targetRid);
            nextMemberRoleIds.push(targetRid);
            autoJoinedRoleIds.push(targetRid);
          }
        }
        if (autoJoinedRoleIds.length > 0 && roleById.has('chief') && !existingMemberSet.has('chief')) {
          nextMemberRoleIds.unshift('chief');
        }
      }

      if (routingUpdatedByJudge || autoJoinedRoleIds.length > 0) {
        const finalUserMeta = {
          ...baseUserMeta,
          routeCode: routing.reason || routing.routeMode,
          ...(autoJoinedRoleIds.length > 0 ? { autoJoinedRoleIds } : {}),
        };
        db.db
          .prepare(`
            UPDATE agent_chat_messages
            SET route_mode = ?, route_reason = ?, meta_json = ?
            WHERE id = ?
          `)
          .run(routing.routeMode, routing.routeReason, JSON.stringify(finalUserMeta), userMsgId);
        userMessage = mapMessageRow(
          db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(userMsgId)
        );
        const uIdx = existingMessages.findIndex((m) => m.id === userMsgId);
        if (uIdx >= 0) existingMessages[uIdx] = userMessage;
      }

      // Update room last active role, last user message time, and auto-joined channel members
      if (autoJoinedRoleIds.length > 0) {
        db.db
          .prepare(`
            UPDATE agent_chat_rooms
            SET member_role_ids_json = ?, last_active_role_id = ?, last_user_msg_at = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(JSON.stringify(nextMemberRoleIds), routing.primaryRoleId, userTs, userTs, roomId);
        db.addAudit({
          actor: 'chief',
          module: 'agent_chat',
          action: 'auto_join_room_roles',
          target: roomId,
          detail: `Auto-joined roles [${autoJoinedRoleIds.join(',')}] into channel "${room.name}"`,
        });
      } else {
        db.db
          .prepare(`
            UPDATE agent_chat_rooms
            SET last_active_role_id = ?, last_user_msg_at = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(routing.primaryRoleId, userTs, userTs, roomId);
      }
      maybeAutoTitleSession(db, room, content, userTs);

      const updatedRoom = getRoomById(db, roomId);
      const configuredExecMode = getEffectiveExecutionMode(db, dsh);

      // Step 4: Dispatch one or more target roles (supports inFlightPolicy + ACP/LocalACP/Role + concurrent subagents)
      const { agentMessages, overallInFlightAction, overallAffectedMsgId } =
        await dispatchRoleMessagesInRoom({
          db,
          dsh,
          roomId,
          updatedRoom,
          roles,
          roleById,
          existingMessages,
          userMsgId,
          content,
          routing,
          rawInFlightPolicy,
          forceNewSubagent,
          replyToMsgId,
          replyToMessageIds,
          replyToSnapshots,
          currentDividerId,
          pageContext,
          activePageSnapshot,
          copilotCtx,
          configuredExecMode,
          demoMode: demoModeFlag,
          textAttachmentBlock,
          imageDataUrls,
          semanticDecision,
          preloadedModels,
          preflightTimings,
          nowMs,
        });

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'send_message',
        target: roomId,
        detail: `mode=${routing.routeMode}, roles=[${routing.targetRoleIds.join(',')}], inFlight=${overallInFlightAction}, divider=${dividerMessage ? dividerMessage.id : 'none'}${pageContext?.view ? `, page=${pageContext.view}` : ''}`,
      });

      const refreshedUserMsgRow = db.db
        .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
        .get(userMsgId);
      if (refreshedUserMsgRow) {
        userMessage = mapMessageRow(refreshedUserMsgRow);
      }

      const finalMessages = enrichMessagesWithSpawnedChannels(db, getRoomMessages(db, roomId));
      const latestRoomForPostStats = getRoomById(db, roomId);
      try {
        const extractedRoleIds = Array.isArray(routing?.targetRoleIds) ? routing.targetRoleIds.filter(Boolean) : [];
        const primaryRoleId =
          extractedRoleIds[0] ||
          (latestRoomForPostStats?.kind === 'assistant' || roomId === ASSISTANT_ROOM_ID
            ? 'chief'
            : String(latestRoomForPostStats?.defaultRoleId || latestRoomForPostStats?.default_role_id || '').trim());
        const actionDelivered = (Array.isArray(agentMessages) ? agentMessages : []).some((m) =>
          hasDeliveredClientAction(m?.uiBlocks || m?.meta?.uiBlocks)
        );
        scheduleChatMemoryExtraction(db, {
          roomId,
          messageId: userMessage?.id || '',
          roleId: primaryRoleId,
          targetRoleIds: extractedRoleIds,
          actionDelivered,
        });
      } catch {
        // non-blocking proactive memory hook
      }
      const { contextStats: basePostContextStats } = assembleRoomContext({
        room: latestRoomForPostStats,
        messages: finalMessages,
        roles,
        currentQuery: content,
        replyToMsgId,
        replyToMessageIds,
        pageContext,
        pageSnapshotText: activePageSnapshot?.summaryText || '',
        nowMs,
      });
      const contextStats = enrichContextStatsWithRoles(basePostContextStats, {
        db,
        room: latestRoomForPostStats,
        messages: finalMessages,
        roles,
      });

      sendJson(res, 201, {
        ok: true,
        room: latestRoomForPostStats,
        autoJoinedRoleIds,
        dividerMessage,
        userMessage,
        agentMessages,
        spawnedChannel: null,
        routing,
        inFlightAction: overallInFlightAction,
        affectedMsgId: overallAffectedMsgId,
        activeSubagents: getActiveSubagents(finalMessages),
        contextStats,
      });
      return true;
    }
  }

  // 8b. POST /api/agent-chat/rooms/:id/messages/:msgId/retry (one-click re-answer with latest role model/thoughtLevel)
  const retryMsgMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/messages\/([^/]+)\/retry$/);
  if (retryMsgMatch && method === 'POST') {
    const roomId = safeDecodeURIComponent(retryMsgMatch[1]).trim();
    const targetMsgId = safeDecodeURIComponent(retryMsgMatch[2]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    const existingMessages = getRoomMessages(db, roomId);
    const targetIdx = existingMessages.findIndex((m) => m.id === targetMsgId);
    if (targetIdx < 0) {
      return sendError(res, 404, `消息 ${targetMsgId} 不存在`);
    }
    const targetMsg = existingMessages[targetIdx];
    if (targetMsg.senderType === 'divider') {
      return sendError(res, 400, '分割线消息不支持重新回答');
    }

    let body = {};
    try {
      body = await readJsonBody(req);
    } catch {
      body = {};
    }

    const roles = await dsh.fetchRoles({ includeRemote: true });
    const roleById = new Map(roles.map((r) => [r.id, r]));

    // Locate the triggering user message
    let triggerUserMsg = null;
    if (targetMsg.senderType === 'user') {
      triggerUserMsg = targetMsg;
    } else {
      const candidateTriggerId = String(
        targetMsg.meta?.triggerMessageId ||
          targetMsg.meta?.userMessageId ||
          targetMsg.replyToMsgId ||
          ''
      ).trim();
      if (candidateTriggerId) {
        triggerUserMsg =
          existingMessages.find((m) => m.id === candidateTriggerId && m.senderType === 'user') || null;
      }
      if (!triggerUserMsg) {
        for (let i = targetIdx - 1; i >= 0; i--) {
          if (existingMessages[i].senderType === 'user') {
            triggerUserMsg = existingMessages[i];
            break;
          }
        }
      }
    }
    if (!triggerUserMsg) {
      return sendError(res, 404, '找不到触发该回复的原用户消息');
    }

    const content = String(triggerUserMsg.content || '').trim();
    if (!content) {
      return sendError(res, 400, '原用户消息内容为空，无法重新回答');
    }

    const nowMs =
      Number.isFinite(Number(body?.nowMs)) && Number(body.nowMs) > 0
        ? Number(body.nowMs)
        : Date.now();
    const replyToMessageIds = Array.isArray(triggerUserMsg.replyToMessageIds)
      ? triggerUserMsg.replyToMessageIds
      : triggerUserMsg.replyToMsgId
        ? [triggerUserMsg.replyToMsgId]
        : [];
    const replyToMsgId = replyToMessageIds[0] || '';
    const replyToSnapshots = Array.isArray(triggerUserMsg.replyToSnapshots)
      ? triggerUserMsg.replyToSnapshots
      : [];
    const pageContext = triggerUserMsg.pageContext || null;

    // Re-hydrate original user attachments (text excerpts + multimodal images) if any
    const textAttachmentParts = [];
    const imageDataUrls = [];
    const origAtts = Array.isArray(triggerUserMsg.attachments) ? triggerUserMsg.attachments : [];
    for (const att of origAtts) {
      if (!att?.id) continue;
      const attRow = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(att.id);
      if (!attRow) continue;
      const mapped = mapArtifactRow(attRow);
      if (mapped.category === 'image' && /^image\/(?:png|jpeg|gif|webp)$/i.test(mapped.mimeType)) {
        if (mapped.sizeBytes <= MAX_MULTIMODAL_IMAGE_BYTES) {
          try {
            const imgBuf = await readArtifactBuffer(db, attRow);
            if (imgBuf.length <= MAX_MULTIMODAL_IMAGE_BYTES) {
              imageDataUrls.push(`data:${mapped.mimeType};base64,${imgBuf.toString('base64')}`);
            }
          } catch {
            // Ignore unreadable image buffer
          }
        }
      } else if (mapped.excerpt) {
        textAttachmentParts.push(`[用户引用文件 ${mapped.label} (${mapped.filename})]:\n${mapped.excerpt}`);
      }
    }
    const textAttachmentBlock = textAttachmentParts.join('\n\n');

    const isRetryingFailedAgent =
      targetMsg.senderType === 'agent' &&
      ['failed', 'error', 'expired'].includes(String(targetMsg.status || ''));

    // Exclude the dead failed shell from context messages so stale errors don't pollute the fresh retry
    const dispatchMessages = isRetryingFailedAgent
      ? existingMessages.filter((m) => m.id !== targetMsg.id)
      : [...existingMessages];

    let retryRouting;
    if (targetMsg.senderType === 'agent') {
      const overrideRoleId = String(body?.roleId || '').trim();
      const targetRoleId =
        (overrideRoleId && roleById.has(overrideRoleId) ? overrideRoleId : '') ||
        targetMsg.roleId ||
        room.defaultRoleId ||
        'developer';
      const targetRoleName = roleById.get(targetRoleId)?.name || targetRoleId;
      retryRouting = {
        routeMode: 'retry',
        routeReason: `重新由「${targetRoleName}」回答`,
        reason: 'retry',
        primaryRoleId: targetRoleId,
        targetRoleIds: [targetRoleId],
        useTeam: false,
        reviewMode: '',
        replyQuote: triggerUserMsg.replyQuote || null,
      };
    } else {
      const explicitRoleIds = Array.isArray(body?.explicitRoleIds)
        ? body.explicitRoleIds
        : body?.roleId
          ? [String(body.roleId).trim()]
          : [];
      const priorMessagesForRouting =
        room.kind === 'channel' ? existingMessages.slice(0, targetIdx) : dispatchMessages;
      let roomForRetryRouting = room;
      if (room.kind === 'channel') {
        let priorLastUserMsgAt = '';
        let priorLastActiveRoleId = '';
        for (let i = priorMessagesForRouting.length - 1; i >= 0; i--) {
          const pm = priorMessagesForRouting[i];
          if (!priorLastUserMsgAt && pm.senderType === 'user') {
            priorLastUserMsgAt = pm.createdAt || '';
          }
          if (!priorLastActiveRoleId && pm.senderType === 'agent' && pm.roleId) {
            priorLastActiveRoleId = pm.roleId;
          }
          if (priorLastUserMsgAt && priorLastActiveRoleId) break;
        }
        roomForRetryRouting = {
          ...room,
          lastUserMsgAt: priorLastUserMsgAt,
          lastActiveRoleId: priorLastActiveRoleId || room.defaultRoleId || '',
        };
      }
      retryRouting = resolveRouting({
        room: roomForRetryRouting,
        content,
        roles,
        messages: priorMessagesForRouting,
        explicitRoleIds,
        replyToMsgId,
        teamMode: parseBool(body?.teamMode, false),
        didAutoDivide: false,
        pageContext,
        nowMs,
      });
      if (retryRouting?.needsLlmJudge && room.kind === 'channel') {
        const rawMembersForJudge = room.memberRoleIds ?? room.member_role_ids;
        const judgeMemberSet = new Set(
          rawMembersForJudge === null || rawMembersForJudge === undefined
            ? roles.map((r) => r.id)
            : Array.isArray(rawMembersForJudge)
              ? rawMembersForJudge.map((id) => String(id || '').trim()).filter(Boolean)
              : []
        );
        const availableRolesForJudge = roles.filter(
          (r) => r.enabled !== false && judgeMemberSet.has(r.id)
        );
        retryRouting = await judgeGroupChatSpeakers({
          dsh,
          db,
          room: roomForRetryRouting,
          content,
          messages: priorMessagesForRouting,
          availableRoles: availableRolesForJudge,
          fallbackRouting: retryRouting,
        });
      }
    }

    let updatedRetryRoom = room;
    if (retryRouting?.primaryRoleId) {
      db.db
        .prepare('UPDATE agent_chat_rooms SET last_active_role_id = ?, updated_at = ? WHERE id = ?')
        .run(retryRouting.primaryRoleId, nowIso(nowMs), roomId);
      updatedRetryRoom = getRoomById(db, roomId) || room;
    }

    const copilotCtx = buildCopilotCtx(ctx, actor);
    const isChitchatMsg = isCasualGreetingOrChitchat(content);
    const activePageSnapshot =
      !isChitchatMsg && pageContext && pageContext.enabled !== false && pageContext.view
        ? await extractPageSnapshot(copilotCtx, pageContext.view)
        : null;
    const configuredExecMode = getEffectiveExecutionMode(db, dsh);
    const demoModeFlag = Boolean(ctx?.config?.demoMode);

    // Abort/cancel any currently running/queued agent replies linked to this same triggerMessageId
    // so retrying never spawns a bogus subagent #2
    const cancelTs = nowIso(nowMs);
    for (let i = 0; i < dispatchMessages.length; i++) {
      const m = dispatchMessages[i];
      if (!m || m.senderType !== 'agent' || !IN_FLIGHT_STATUSES.has(m.status)) continue;
      const linkedTriggerId = String(
        m.meta?.triggerMessageId || m.meta?.userMessageId || m.replyToMsgId || ''
      ).trim();
      if (linkedTriggerId !== triggerUserMsg.id && m.id !== targetMsg.id) continue;
      abortActiveGatewayMessage(m.id);
      cancelDemoTimer(m.id);
      if (m.meta?.acpRunId) {
        await acpPool.cancelRun(m.meta.acpRunId, 1500).catch(() => {});
      }
      if (m.dshTaskId && typeof dsh?.cancelTask === 'function' && dsh.isLiveReady?.()) {
        await dsh.cancelTask(m.dshTaskId).catch(() => {});
      }
      const nextTraces = [
        ...(Array.isArray(m.traces) ? m.traces : []),
        {
          id: generateId('tr'),
          tool: 'retry_cancel',
          output: '重新回答前已中止同一提问的旧运行中回复',
          at: cancelTs,
        },
      ];
      db.db
        .prepare(`
          UPDATE agent_chat_messages
          SET status = 'cancelled', traces_json = ?, updated_at = ?
          WHERE id = ? AND status IN ('running', 'queued')
        `)
        .run(JSON.stringify(nextTraces), cancelTs, m.id);
      emitAgentChatEvent('message_updated', {
        roomId,
        messageId: m.id,
        status: 'cancelled',
        at: cancelTs,
      });
      const updatedCancelledRow = db.db
        .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
        .get(m.id);
      if (updatedCancelledRow) {
        dispatchMessages[i] = mapMessageRow(updatedCancelledRow);
      }
    }

    const { agentMessages, overallInFlightAction, overallAffectedMsgId } =
      await dispatchRoleMessagesInRoom({
        db,
        dsh,
        roomId,
        updatedRoom: updatedRetryRoom,
        roles,
        roleById,
        existingMessages: dispatchMessages,
        userMsgId: triggerUserMsg.id,
        content,
        routing: retryRouting,
        rawInFlightPolicy: 'parallel',
        forceNewSubagent: false,
        replyToMsgId,
        replyToMessageIds,
        replyToSnapshots,
        currentDividerId: room.dividerMsgId || '',
        pageContext,
        activePageSnapshot,
        copilotCtx,
        configuredExecMode,
        demoMode: demoModeFlag,
        textAttachmentBlock,
        imageDataUrls,
        nowMs,
      });

    // Clean up dead failed agent shell once retry task is successfully created
    let cleanedFailedMsgId = '';
    const hasCreatedRetry =
      Array.isArray(agentMessages) &&
      agentMessages.some((m) => m && !['failed', 'error'].includes(String(m.status || '')));
    if (isRetryingFailedAgent && hasCreatedRetry) {
      db.db
        .prepare('DELETE FROM agent_chat_messages WHERE id = ? AND room_id = ?')
        .run(targetMsg.id, roomId);
      cleanedFailedMsgId = targetMsg.id;
      emitAgentChatEvent('message_deleted', { roomId, messageId: targetMsg.id });
    }

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'retry_message',
      target: `${roomId}/${targetMsgId}`,
      detail: `Retried msg=${targetMsgId} from trigger=${triggerUserMsg.id}, roles=[${retryRouting.targetRoleIds.join(',')}], cleanedFailed=${cleanedFailedMsgId || 'none'}`,
    });

    const finalMessages = enrichMessagesWithSpawnedChannels(db, getRoomMessages(db, roomId));
    const latestRoom = getRoomById(db, roomId);
    const { contextStats: baseRetryContextStats } = assembleRoomContext({
      room: latestRoom,
      messages: finalMessages,
      roles,
      currentQuery: content,
      replyToMsgId,
      replyToMessageIds,
      pageContext,
      pageSnapshotText: activePageSnapshot?.summaryText || '',
      nowMs,
    });
    const contextStats = enrichContextStatsWithRoles(baseRetryContextStats, {
      db,
      room: latestRoom,
      messages: finalMessages,
      roles,
    });

    sendJson(res, 200, {
      ok: true,
      retriedFromMsgId: targetMsgId,
      triggerMessageId: triggerUserMsg.id,
      cleanedFailedMsgId,
      agentMessages,
      room: latestRoom,
      routing: retryRouting,
      inFlightAction: overallInFlightAction,
      affectedMsgId: overallAffectedMsgId,
      activeSubagents: getActiveSubagents(finalMessages),
      contextStats,
    });
    return true;
  }

  // 8c. POST /api/agent-chat/rooms/:id/messages/:msgId/fork (fork single-chat / assistant session from any message)
  const forkMsgMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/messages\/([^/]+)\/fork$/);
  if (forkMsgMatch && method === 'POST') {
    const roomId = safeDecodeURIComponent(forkMsgMatch[1]).trim();
    const targetMsgId = safeDecodeURIComponent(forkMsgMatch[2]).trim();
    const srcRoomRow = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(roomId);
    if (!srcRoomRow) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }
    const srcRoom = mapRoomRow(srcRoomRow);
    if (srcRoom.kind !== 'assistant' && srcRoom.kind !== 'dm') {
      return sendError(res, 400, '仅支持在单聊或主助理会话中分叉（Fork）');
    }

    const rawMsgRows = db.db
      .prepare('SELECT * FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(roomId);
    const targetIdx = rawMsgRows.findIndex((r) => r.id === targetMsgId);
    if (targetIdx < 0) {
      return sendError(res, 404, `消息 ${targetMsgId} 不存在`);
    }
    const targetRow = rawMsgRows[targetIdx];
    if (targetRow.sender_type === 'divider') {
      return sendError(res, 400, '分割线消息不支持分叉');
    }

    let body = {};
    try {
      body = await readJsonBody(req);
    } catch {
      body = {};
    }

    const sliceRows = rawMsgRows.slice(0, targetIdx + 1).filter((r) => {
      if (r.sender_type === 'agent' && ['running', 'queued'].includes(String(r.status || '')) && !String(r.content || '').trim()) {
        return false;
      }
      return true;
    });

    const roleId = srcRoom.defaultRoleId || 'chief';
    const sessionGroupId =
      srcRoom.sessionGroupId || (srcRoom.kind === 'assistant' ? ASSISTANT_ROOM_ID : `room-dm-${roleId}`);
    const newRoomId =
      srcRoom.kind === 'assistant'
        ? `room-chief-s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
        : `room-dm-${roleId}-s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

    const customName = sanitizeChannelName(body?.name).slice(0, 64);
    const firstUserRow = sliceRows.find((r) => r.sender_type === 'user' && String(r.content || '').trim());
    const baseLabel =
      (srcRoom.name && !/^主助理|私聊|新对话$/.test(srcRoom.name) ? srcRoom.name.replace(/^分支\s*·\s*/, '') : '') ||
      (firstUserRow ? String(firstUserRow.content || '').replace(/\s+/g, ' ').trim().slice(0, 18) : '') ||
      srcRoom.name ||
      '对话';
    const forkedName = customName || `分支 · ${baseLabel}`.slice(0, 64);
    const ts = nowIso();
    const baseMs = Date.now();

    const idMap = new Map();
    for (let i = 0; i < sliceRows.length; i += 1) {
      const oldRow = sliceRows[i];
      idMap.set(oldRow.id, `msg-${baseMs.toString(36)}-${i}-${crypto.randomBytes(3).toString('hex')}`);
    }
    const newDividerMsgId =
      srcRoomRow.divider_msg_id && idMap.has(srcRoomRow.divider_msg_id) ? idMap.get(srcRoomRow.divider_msg_id) : '';

    db.db.exec('BEGIN');
    try {
      db.db
        .prepare(`
          INSERT INTO agent_chat_rooms (
            id, name, description, default_role_id, member_role_ids_json,
            auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
            idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
            dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
            archived, session_group_id, last_read_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'fork', ?, ?, 0, ?, ?, ?, ?)
        `)
        .run(
          newRoomId,
          forkedName,
          `从「${srcRoom.name || '原会话'}」分叉的独立对话分支`,
          roleId,
          srcRoomRow.member_role_ids_json || JSON.stringify([roleId]),
          Number(srcRoomRow.auto_egm_review || 0),
          Number(srcRoomRow.context_budget_tokens || 12000),
          Number(srcRoomRow.continuous_window_sec || 180),
          Number(srcRoomRow.idle_split_minutes || 30),
          roleId,
          srcRoomRow.last_user_msg_at || ts,
          newDividerMsgId,
          `conv-${newRoomId}`,
          srcRoom.kind,
          roomId,
          targetMsgId,
          sessionGroupId,
          ts,
          ts,
          ts
        );

      const insertMsgStmt = db.db.prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, ?, ?, 'null', ?, ?, ?, ?, ?)
      `);

      for (const oldRow of sliceRows) {
        const newMsgId = idMap.get(oldRow.id);
        const mappedReplyTo =
          oldRow.reply_to_msg_id && idMap.has(oldRow.reply_to_msg_id) ? idMap.get(oldRow.reply_to_msg_id) : '';
        let nextMeta = {};
        try {
          nextMeta = JSON.parse(oldRow.meta_json || '{}') || {};
        } catch {
          nextMeta = {};
        }
        nextMeta.forkedFromMsgId = oldRow.id;
        if (nextMeta.triggerMessageId && idMap.has(nextMeta.triggerMessageId)) {
          nextMeta.triggerMessageId = idMap.get(nextMeta.triggerMessageId);
        }
        if (nextMeta.userMessageId && idMap.has(nextMeta.userMessageId)) {
          nextMeta.userMessageId = idMap.get(nextMeta.userMessageId);
        }
        const safeStatus =
          oldRow.sender_type === 'agent' && ['running', 'queued'].includes(String(oldRow.status || ''))
            ? 'completed'
            : String(oldRow.status || 'completed');

        insertMsgStmt.run(
          newMsgId,
          newRoomId,
          oldRow.sender_type,
          oldRow.sender_id || '',
          oldRow.sender_name || '',
          oldRow.role_id || '',
          Number(oldRow.subagent_seq || 1),
          oldRow.content || '',
          safeStatus,
          mappedReplyTo,
          oldRow.reply_quote_json || 'null',
          oldRow.route_mode || '',
          oldRow.route_reason || '',
          oldRow.review_mode || '',
          oldRow.traces_json || '[]',
          oldRow.review_card_json || 'null',
          oldRow.usage_json || 'null',
          JSON.stringify(nextMeta),
          oldRow.created_at || ts,
          oldRow.updated_at || ts
        );
      }

      const srcRoleCtxRows = db.db
        .prepare('SELECT * FROM agent_chat_role_contexts WHERE room_id = ?')
        .all(roomId);
      const insertRoleCtxStmt = db.db.prepare(`
        INSERT INTO agent_chat_role_contexts (
          room_id, role_id, compacted_after_msg_id, summary_text,
          compact_count, saved_tokens_total, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const rc of srcRoleCtxRows) {
        const origCutId = String(rc.compacted_after_msg_id || '').trim();
        const mappedCutId = origCutId && idMap.has(origCutId) ? idMap.get(origCutId) : '';
        const summaryToCopy = mappedCutId ? String(rc.summary_text || '') : '';
        if (!mappedCutId && !summaryToCopy) continue;
        insertRoleCtxStmt.run(
          newRoomId,
          rc.role_id,
          mappedCutId,
          summaryToCopy,
          Number(rc.compact_count || 0),
          Number(rc.saved_tokens_total || 0),
          ts
        );
      }
      db.db.exec('COMMIT');
    } catch (err) {
      try {
        db.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'fork_session',
      target: newRoomId,
      detail: `Forked ${srcRoom.kind} session from ${roomId}/${targetMsgId} (${sliceRows.length} msgs) -> "${forkedName}"`,
    });

    emitAgentChatEvent('room_updated', { roomId: newRoomId, action: 'forked', at: ts });
    emitAgentChatEvent('rooms_changed', { roomId: newRoomId, action: 'forked', at: ts });

    const createdRoomRow = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(newRoomId);
    const createdRoom = enrichRoomCounts(db, mapRoomRow(createdRoomRow), 0);

    sendJson(res, 201, {
      ok: true,
      room: createdRoom,
      forkedMessageCount: sliceRows.length,
      sourceRoomId: roomId,
      sourceMessageId: targetMsgId,
    });
    return true;
  }

  // 9. DELETE /api/agent-chat/rooms/:id/divider/:msgId (undo auto-divider)
  const dividerMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/divider\/([^/]+)$/);
  if (dividerMatch && method === 'DELETE') {
    const roomId = safeDecodeURIComponent(dividerMatch[1]).trim();
    const msgId = safeDecodeURIComponent(dividerMatch[2]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    const msgRow = db.db
      .prepare('SELECT id, sender_type FROM agent_chat_messages WHERE id = ? AND room_id = ?')
      .get(msgId, roomId);
    if (!msgRow) {
      return sendError(res, 404, `分割线消息 ${msgId} 不存在`);
    }
    if (msgRow.sender_type !== 'divider') {
      return sendError(res, 400, '指定消息不是上下文分割线');
    }

    db.db.prepare('DELETE FROM agent_chat_messages WHERE id = ? AND room_id = ?').run(msgId, roomId);
    emitAgentChatEvent('message_deleted', { roomId, messageId: msgId });

    // Recalculate latest remaining divider_msg_id
    const prevDivider = db.db
      .prepare(
        "SELECT id FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'divider' ORDER BY created_at DESC, rowid DESC LIMIT 1"
      )
      .get(roomId);
    const nextDividerId = prevDivider?.id || '';
    db.db
      .prepare('UPDATE agent_chat_rooms SET divider_msg_id = ?, updated_at = ? WHERE id = ?')
      .run(nextDividerId, nowIso(), roomId);

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'undo_divider',
      target: `${roomId}/${msgId}`,
      detail: `Removed divider ${msgId}, active divider=${nextDividerId || 'none'}`,
    });

    const updatedRoom = getRoomById(db, roomId);
    const messages = getRoomMessages(db, roomId);
    const roles = await dsh.fetchRoles({ includeRemote: true });
    const { contextStats: baseDividerContextStats } = assembleRoomContext({ room: updatedRoom, messages, roles });
    const contextStats = enrichContextStatsWithRoles(baseDividerContextStats, {
      db,
      room: updatedRoom,
      messages,
      roles,
    });

    sendJson(res, 200, {
      ok: true,
      removedDividerId: msgId,
      dividerMsgId: nextDividerId,
      contextStats,
    });
    return true;
  }

  // 9b. POST /api/agent-chat/rooms/:id/compact (per-role or all-roles real context compaction)
  const compactMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/compact$/);
  if (compactMatch && method === 'POST') {
    const roomId = safeDecodeURIComponent(compactMatch[1]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    const body = await readJsonBody(req);
    const roles = await dsh.fetchRoles({ includeRemote: true });
    const messages = getRoomMessages(db, roomId);
    const result = await compactRolesInRoom({
      db,
      room,
      messages,
      roles,
      roleId: body?.roleId,
      actor,
      auditAction: 'compact_role_context',
    });

    emitAgentChatEvent('room_updated', { roomId, action: 'compacted' });
    sendJson(res, 200, result);
    return true;
  }

  // 9c. Room Task TodoList CRUD: GET/POST /api/agent-chat/rooms/:id/todos & PATCH/DELETE /:todoId
  const roomTodosMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/todos$/);
  if (roomTodosMatch) {
    const roomId = safeDecodeURIComponent(roomTodosMatch[1]).trim();
    const room = getRoomById(db, roomId);
    if (!room) {
      return sendError(res, 404, `房间 ${roomId} 不存在`);
    }

    if (method === 'GET') {
      sendJson(res, 200, { ok: true, todos: getRoomTodos(db, roomId) });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const rawItems = Array.isArray(body.items) ? body.items : [body];
      if (rawItems.length === 0) {
        return sendError(res, 400, '任务清单不能为空');
      }
      if (rawItems.length > 50) {
        return sendError(res, 400, '单次最多创建 50 条待办任务');
      }

      const maxOrderRow = db.db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_ord FROM agent_chat_todos WHERE room_id = ?')
        .get(roomId);
      let nextOrder = Number(maxOrderRow?.max_ord ?? -1) + 1;
      const ts = nowIso();
      const created = [];

      const insStmt = db.db.prepare(`
        INSERT INTO agent_chat_todos (
          id, room_id, message_id, title, status, assignee_role_id, assignee_name,
          sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const item of rawItems) {
        const title = String(item?.title ?? '').trim().slice(0, 200);
        if (!title) {
          return sendError(res, 400, '任务标题（title）必填');
        }
        const status = String(item?.status ?? 'todo').trim();
        if (!VALID_TODO_STATUSES.has(status)) {
          return sendError(res, 400, 'status 必须为 todo、in_progress、done 或 blocked');
        }
        const assigneeRoleId = String(item?.assigneeRoleId ?? item?.assignee_role_id ?? '').trim().slice(0, 64);
        const assigneeName = String(item?.assigneeName ?? item?.assignee_name ?? '').trim().slice(0, 64);
        const messageId = String(item?.messageId ?? item?.message_id ?? '').trim().slice(0, 80);
        const sortOrder =
          item?.sortOrder !== undefined ? clampInt(item.sortOrder, nextOrder, 0, 100000) : nextOrder++;
        const id = generateId('todo');
        insStmt.run(id, roomId, messageId, title, status, assigneeRoleId, assigneeName, sortOrder, ts, ts);
        const row = db.db.prepare('SELECT * FROM agent_chat_todos WHERE id = ?').get(id);
        created.push(mapTodoRow(row));
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'create_todos',
        target: roomId,
        detail: `Created ${created.length} todo(s) in room ${roomId}`,
      });

      emitAgentChatEvent('todos_updated', { roomId, at: ts });
      sendJson(res, 201, {
        ok: true,
        todo: created[0] || null,
        created,
        todos: getRoomTodos(db, roomId),
      });
      return true;
    }
  }

  const roomTodoItemMatch = pathname.match(/^\/api\/agent-chat\/rooms\/([^/]+)\/todos\/([^/]+)$/);
  if (roomTodoItemMatch) {
    const roomId = safeDecodeURIComponent(roomTodoItemMatch[1]).trim();
    const todoId = safeDecodeURIComponent(roomTodoItemMatch[2]).trim();
    const existingTodo = db.db
      .prepare('SELECT * FROM agent_chat_todos WHERE id = ? AND room_id = ?')
      .get(todoId, roomId);
    if (!existingTodo) {
      return sendError(res, 404, `待办任务 ${todoId} 不存在`);
    }

    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJsonBody(req);
      const title =
        body.title !== undefined ? String(body.title ?? '').trim().slice(0, 200) : existingTodo.title;
      if (!title) return sendError(res, 400, '任务标题不能为空');
      const status =
        body.status !== undefined ? String(body.status ?? '').trim() : existingTodo.status;
      if (!VALID_TODO_STATUSES.has(status)) {
        return sendError(res, 400, 'status 必须为 todo、in_progress、done 或 blocked');
      }
      const assigneeRoleId =
        body.assigneeRoleId !== undefined || body.assignee_role_id !== undefined
          ? String(body.assigneeRoleId ?? body.assignee_role_id ?? '').trim().slice(0, 64)
          : existingTodo.assignee_role_id;
      const assigneeName =
        body.assigneeName !== undefined || body.assignee_name !== undefined
          ? String(body.assigneeName ?? body.assignee_name ?? '').trim().slice(0, 64)
          : existingTodo.assignee_name;
      const sortOrder =
        body.sortOrder !== undefined
          ? clampInt(body.sortOrder, existingTodo.sort_order, 0, 100000)
          : existingTodo.sort_order;
      const ts = nowIso();
      let inboxSyncResult = null;
      if (status === 'done' && existingTodo.status !== 'done') {
        const { checkCanCompleteTodo, completeInboxTaskByTodo } = await import('../lib/inbox-aggregator.mjs');
        const roomRow = getRoomById(db, roomId);
        const check = checkCanCompleteTodo(db, roomId, todoId);
        const isInboxTrackedTask = Boolean(check.linkedItemKey) || roomRow?.origin === 'inbox_task';
        if (isInboxTrackedTask) {
          if (!check.canComplete) {
            return sendJson(res, 409, {
              ok: false,
              error: check.blockReason || '关联的小黑追踪会话仍有任务在执行中，请等会话任务结束后再标记完成',
              linkedSession: check.sessionState,
            });
          }
          inboxSyncResult = completeInboxTaskByTodo(db, roomId, todoId, { actor });
        }
      }

      db.db
        .prepare(`
          UPDATE agent_chat_todos
          SET title = ?, status = ?, assignee_role_id = ?, assignee_name = ?, sort_order = ?, updated_at = ?
          WHERE id = ? AND room_id = ?
        `)
        .run(title, status, assigneeRoleId, assigneeName, sortOrder, ts, todoId, roomId);

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'update_todo',
        target: `${roomId}/${todoId}`,
        detail: `Updated todo "${title}" (status=${status}${inboxSyncResult?.archivedRoomIds?.length ? `, archived=${inboxSyncResult.archivedRoomIds.join(',')}` : ''})`,
      });

      emitAgentChatEvent('todos_updated', { roomId, at: ts });
      const updatedTodo = mapTodoRow(
        db.db.prepare('SELECT * FROM agent_chat_todos WHERE id = ?').get(todoId)
      );
      sendJson(res, 200, {
        ok: true,
        todo: updatedTodo,
        todos: getRoomTodos(db, roomId),
        ...(inboxSyncResult
          ? {
              archivedRoomIds: inboxSyncResult.archivedRoomIds || [],
              linkedItemKeys: inboxSyncResult.linkedItemKeys || [],
            }
          : {}),
      });
      return true;
    }

    if (method === 'DELETE') {
      db.db.prepare('DELETE FROM agent_chat_todos WHERE id = ? AND room_id = ?').run(todoId, roomId);
      emitAgentChatEvent('todos_updated', { roomId });
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'delete_todo',
        target: `${roomId}/${todoId}`,
        detail: `Deleted todo "${existingTodo.title}"`,
      });
      sendJson(res, 200, { ok: true, deletedId: todoId, todos: getRoomTodos(db, roomId) });
      return true;
    }
  }

  // 10. POST /api/agent-chat/messages/:id/approve
  const approveMatch = pathname.match(/^\/api\/agent-chat\/messages\/([^/]+)\/approve$/);
  if (approveMatch && method === 'POST') {
    const msgId = safeDecodeURIComponent(approveMatch[1]).trim();
    const row = db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
    if (!row) {
      return sendError(res, 404, `消息 ${msgId} 不存在`);
    }
    const msg = mapMessageRow(row);
    if (!APPROVAL_STATUSES.has(msg.status)) {
      return sendError(res, 409, `当前消息状态为 ${msg.status}，不在待审批状态`);
    }

    const body = await readJsonBody(req);
    const decision = String(body.decision ?? 'approve').trim().toLowerCase();
    if (decision !== 'approve' && decision !== 'deny') {
      return sendError(res, 400, 'decision 必须为 approve 或 deny');
    }
    const scope = ['once', 'session', 'all'].includes(body.scope) ? body.scope : 'once';
    const note = String(body.note ?? '').trim().slice(0, 500);

    const ts = nowIso();
    const copilotCtx = buildCopilotCtx(ctx, actor);
    const pendingAction = msg.meta?.approval?.pendingAction || msg.approval?.pendingAction || null;
    let mutatedViews = [];
    let executionError = '';
    let executionErrorCode = '';
    let nextStatus = decision === 'approve' ? 'queued' : 'denied';
    let nextContent = msg.content;
    let nextTraces = Array.isArray(msg.traces) ? [...msg.traces] : [];
    let nextApproval = {
      ...(msg.approval || {}),
      state: decision === 'approve' ? 'approved' : 'denied',
      scope,
      decidedBy: actor,
      decidedAt: ts,
      note,
    };

    if (msg.dshTaskId && dsh.isLiveReady()) {
      const digest = String(body.digest || msg.approval?.digest || '');
      const resp = await dsh.decideTask(msg.dshTaskId, { decision, digest, scope });
      nextStatus = String(resp?.status || nextStatus);
      nextTraces.push({
        id: generateId('tr'),
        tool: 'approval_decision',
        output: `已提交 DSH 审批决策：${decision}（scope=${scope}）`,
        at: ts,
      });
    } else {
      // Local / Demo execution immediately completes (with real pendingAction execution) or denies
      nextTraces.push({
        id: generateId('tr'),
        tool: 'approval_decision',
        output: `人工审批${decision === 'approve' ? '通过' : '拒绝'}（scope=${scope}${note ? `，备注：${note}` : ''}）`,
        at: ts,
      });
      if (decision === 'approve') {
        if (pendingAction) {
          try {
            const execRes = await executePendingLocalAction(copilotCtx, pendingAction, {
              actor,
              note,
            });
            nextStatus = 'completed';
            mutatedViews = Array.isArray(execRes.mutatedViews) ? execRes.mutatedViews : [];
            nextApproval.result = execRes.summary;
            nextTraces.push({
              id: generateId('tr'),
              tool: pendingAction.tool || 'local_exec',
              status: 'ok',
              output: execRes.traceOutput || execRes.summary,
              at: ts,
            });
            nextContent = `【${msg.senderName}】审批已通过（${scope}），受控操作已执行完成：${execRes.summary}`;
            insertArtifact(db, {
              roomId: msg.roomId,
              messageId: msg.id,
              roleId: msg.roleId,
              roleName: msg.senderName || resolveRoleDisplayName(db, msg.roleId),
              title: `审批执行回执：${msg.senderName}`,
              kind: 'markdown',
              filename: `approval-receipt-${msg.id}.md`,
              summary: `审批范围 ${scope}，${execRes.summary.slice(0, 80)}`,
              content: `# 审批执行回执\n\n- 审批人：${actor}\n- 决策：批准 (${scope})\n- 执行角色：${msg.senderName}\n- 执行结果：${execRes.summary}\n- 联动刷新视图：${mutatedViews.join(', ') || '无'}\n- 时间：${ts}\n${note ? `- 备注：${note}\n` : ''}`,
            });
          } catch (err) {
            nextStatus = 'failed';
            mutatedViews = [];
            executionError = String(err?.message || '受控操作执行失败');
            executionErrorCode = String(err?.errorCode || '');
            nextApproval.state = 'failed';
            nextApproval.error = executionError;
            if (executionErrorCode) nextApproval.errorCode = executionErrorCode;
            nextTraces.push({
              id: generateId('tr'),
              tool: pendingAction.tool || 'local_exec',
              status: 'error',
              output: `受控操作执行失败：${executionError}`,
              at: ts,
            });
            nextContent = `【${msg.senderName}】审批已通过，但受控操作被安全护栏拦截或执行失败：${executionError}`;
          }
        } else {
          nextStatus = 'completed';
          mutatedViews = [];
          nextContent = `【${msg.senderName}】审批已通过（${scope}），敏感操作已安全执行并完成复核。`;
          insertArtifact(db, {
            roomId: msg.roomId,
            messageId: msg.id,
            roleId: msg.roleId,
            roleName: msg.senderName || resolveRoleDisplayName(db, msg.roleId),
            title: `审批执行回执：${msg.senderName}`,
            kind: 'markdown',
            filename: `approval-receipt-${msg.id}.md`,
            summary: `审批范围 ${scope}，已执行完成`,
            content: `# 审批执行回执\n\n- 审批人：${actor}\n- 决策：批准 (${scope})\n- 执行角色：${msg.senderName}\n- 时间：${ts}\n${note ? `- 备注：${note}\n` : ''}`,
          });
        }
      } else {
        nextStatus = 'denied';
        mutatedViews = [];
        nextContent = `【${msg.senderName}】该敏感操作已被 ${actor} 拒绝执行。`;
      }
    }

    const prevMeta = msg.meta && typeof msg.meta === 'object' ? msg.meta : {};
    const nextMeta = {
      ...prevMeta,
      approval: nextApproval,
      mutatedViews,
      ...(executionError ? { executionError } : {}),
      ...(executionErrorCode ? { executionErrorCode } : {}),
    };

    db.db
      .prepare(`
        UPDATE agent_chat_messages
        SET status = ?, content = ?, traces_json = ?, approval_json = ?, meta_json = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        nextStatus,
        nextContent,
        JSON.stringify(nextTraces),
        JSON.stringify(nextApproval),
        JSON.stringify(nextMeta),
        ts,
        msgId
      );

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'approve_message',
      target: msgId,
      detail: `decision=${decision}, scope=${scope}, nextStatus=${nextStatus}, mutatedViews=[${mutatedViews.join(',')}]`,
    });

    const updated = mapMessageRow(db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId));
    emitAgentChatEvent('message_updated', {
      roomId: msg.roomId,
      messageId: msgId,
      status: nextStatus,
      at: ts,
    });
    if (TERMINAL_STATUSES.has(nextStatus)) {
      syncSubagentTerminalState(db, {
        roomId: msg.roomId,
        messageId: msgId,
        status: nextStatus,
        content: nextContent,
        traces: nextTraces,
        ts,
      });
    }
    emitAgentChatEvent('rooms_changed', { roomId: msg.roomId, action: 'approval_decided', at: ts });
    if (msg.dshTaskId && dsh.isLiveReady() && !TERMINAL_STATUSES.has(nextStatus)) {
      scheduleLiveDshSyncPump(db, dsh, { immediate: true });
    }
    sendJson(res, 200, {
      ok: true,
      message: updated,
      mutatedViews,
      ...(executionError ? { executionError } : {}),
      ...(executionErrorCode ? { errorCode: executionErrorCode } : {}),
    });
    return true;
  }

  // 11. POST /api/agent-chat/messages/:id/cancel
  const cancelMatch = pathname.match(/^\/api\/agent-chat\/messages\/([^/]+)\/cancel$/);
  if (cancelMatch && method === 'POST') {
    const msgId = safeDecodeURIComponent(cancelMatch[1]).trim();
    const row = db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
    if (!row) {
      return sendError(res, 404, `消息 ${msgId} 不存在`);
    }
    const msg = mapMessageRow(row);
    if (TERMINAL_STATUSES.has(msg.status)) {
      sendJson(res, 200, { ok: true, alreadyTerminal: true, message: msg });
      return true;
    }

    const ts = nowIso();
    let nextStatus = 'cancelled';
    abortActiveGatewayMessage(msgId);
    cancelDemoTimer(msgId);
    if (msg.meta?.acpRunId) {
      await acpPool.cancelRun(msg.meta.acpRunId, 1500).catch(() => {});
    }
    if (msg.dshTaskId && dsh.isLiveReady()) {
      const resp = await dsh.cancelTask(msg.dshTaskId);
      nextStatus = String(resp?.status || (msg.status === 'running' ? 'cancelling' : 'cancelled'));
    }

    const nextTraces = [
      ...(Array.isArray(msg.traces) ? msg.traces : []),
      {
        id: generateId('tr'),
        tool: 'cancel',
        output: `任务已由 ${actor} 取消`,
        at: ts,
      },
    ];

    db.db
      .prepare(`
        UPDATE agent_chat_messages
        SET status = ?, content = ?, traces_json = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        nextStatus,
        `【${msg.senderName || 'Agent'}】任务已取消。`,
        JSON.stringify(nextTraces),
        ts,
        msgId
      );

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'cancel_message',
      target: msgId,
      detail: `Cancelled task/message (nextStatus=${nextStatus})`,
    });

    const updated = mapMessageRow(db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId));
    emitAgentChatEvent('message_updated', {
      roomId: msg.roomId,
      messageId: msgId,
      status: nextStatus,
      at: ts,
    });
    if (nextStatus === 'cancelled' || TERMINAL_STATUSES.has(nextStatus)) {
      syncSubagentTerminalState(db, {
        roomId: msg.roomId,
        messageId: msgId,
        status: 'cancelled',
        content: '',
        traces: nextTraces,
        ts,
      });
    }
    emitAgentChatEvent('rooms_changed', { roomId: msg.roomId, action: 'message_cancelled', at: ts });
    sendJson(res, 200, { ok: true, message: updated });
    return true;
  }

  // 11b. POST /api/agent-chat/messages/:id/switch-model (mid-answer model & thoughtLevel switch)
  const switchModelMatch = pathname.match(/^\/api\/agent-chat\/messages\/([^/]+)\/switch-model$/);
  if (switchModelMatch && method === 'POST') {
    const msgId = safeDecodeURIComponent(switchModelMatch[1]).trim();
    const row = db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
    if (!row) {
      return sendError(res, 404, `消息 ${msgId} 不存在`);
    }
    const msg = mapMessageRow(row);
    if (msg.senderType !== 'agent') {
      return sendError(res, 400, '仅支持对 Agent 执行消息切换模型与思考强度');
    }

    const body = await readJsonBody(req);
    const reqModel = String(body.model ?? '').trim();
    const reqThought = String(body.thoughtLevel ?? '').trim().toLowerCase();
    if (!reqModel && !reqThought) {
      return sendError(res, 400, '请至少指定 model 或 thoughtLevel');
    }
    if (reqModel && (reqModel.length > 150 || !ACP_MODEL_ID_RE.test(reqModel))) {
      return sendError(res, 400, '无效的模型 ID');
    }
    if (reqThought && !VALID_THOUGHT_LEVELS.has(reqThought)) {
      return sendError(res, 400, 'thoughtLevel 必须为 low、medium 或 high');
    }

    const fromModel = msg.modelUsed || msg.meta?.acpModel || DEFAULT_ACP_MODEL;
    const fromThought = msg.thoughtLevel || (msg.roleId === 'chief' ? 'high' : 'medium');
    const toModel = reqModel || fromModel;
    const toThought = reqThought || fromThought;
    const ts = nowIso();

    let deliveredVia = 'local_update';
    if (msg.dshTaskId && dsh.isLiveReady()) {
      try {
        await dsh.switchTaskMemberModel(msg.dshTaskId, {
          role: msg.roleId,
          model: toModel,
          effort: toThought,
        });
        deliveredVia = 'dsh_task_member_model';
      } catch {
        deliveredVia = 'local_update_fallback';
      }
    }

    const prevMeta = msg.meta && typeof msg.meta === 'object' ? msg.meta : {};
    const prevSwitches = Array.isArray(prevMeta.modelSwitches) ? prevMeta.modelSwitches : [];
    const switchEvent = {
      fromModel,
      fromThought,
      toModel,
      toThought,
      reason: String(body.reason || '用户/运行中动态切换').slice(0, 120),
      deliveredVia,
      at: ts,
    };
    const nextMeta = {
      ...prevMeta,
      modelUsed: toModel,
      acpModel: toModel,
      thoughtLevel: toThought,
      autoModelSelected: false,
      modelSwitches: [...prevSwitches, switchEvent],
    };
    const nextUsage =
      msg.usage && typeof msg.usage === 'object'
        ? { ...msg.usage, model: toModel, thoughtLevel: toThought }
        : msg.usage;
    const nextTraces = [
      ...(Array.isArray(msg.traces) ? msg.traces : []),
      {
        id: generateId('tr'),
        tool: 'model_switch',
        output: `model_switch: ${fromModel} (${fromThought}) → ${toModel} (${toThought})`,
        at: ts,
      },
    ];

    db.db
      .prepare(`
        UPDATE agent_chat_messages
        SET traces_json = ?, usage_json = ?, meta_json = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(JSON.stringify(nextTraces), JSON.stringify(nextUsage), JSON.stringify(nextMeta), ts, msgId);

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'switch_message_model',
      target: msgId,
      detail: `${fromModel}(${fromThought}) -> ${toModel}(${toThought}) via ${deliveredVia}`,
    });

    const updated = mapMessageRow(db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId));
    emitAgentChatEvent('message_updated', {
      roomId: msg.roomId,
      messageId: msgId,
      status: updated?.status || msg.status,
      at: ts,
    });
    sendJson(res, 200, { ok: true, message: updated, switched: switchEvent });
    return true;
  }

  // 11c. POST /api/agent-chat/messages/:id/report-item-action (Dot Report Card per-row Workbench persistence)
  const reportItemActionMatch = pathname.match(/^\/api\/agent-chat\/messages\/([^/]+)\/report-item-action$/);
  if (reportItemActionMatch && method === 'POST') {
    const msgId = safeDecodeURIComponent(reportItemActionMatch[1]).trim();
    const row = db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
    if (!row) {
      sendError(res, 404, `消息 ${msgId} 不存在`);
      return true;
    }

    const body = await readJsonBody(req);
    const resolution = String(body.resolution || '').trim().toLowerCase();
    if (!['done', 'dismissed', 'reopen'].includes(resolution)) {
      sendError(res, 400, '无效的处理动作，仅支持 done / dismissed / reopen');
      return true;
    }

    const meta = parseJsonSafe(row.meta_json, {}) || {};
    const prevStates =
      meta.dotReportItemStates && typeof meta.dotReportItemStates === 'object'
        ? meta.dotReportItemStates
        : {};
    const nextStates = { ...prevStates };
    const reportItems = Array.isArray(meta.dotReport?.items) ? meta.dotReport.items : [];
    const allItemKeys = reportItems
      .map((it) => String(it?.itemKey || '').trim())
      .filter(Boolean);

    const isAll = Boolean(body.all);
    let targetKeys = [];
    if (isAll) {
      targetKeys = [...new Set([...allItemKeys, '__card__'])];
    } else if (Array.isArray(body.itemKeys) && body.itemKeys.length > 0) {
      targetKeys = [...new Set(body.itemKeys.map((k) => String(k || '').trim()).filter(Boolean))];
    } else if (String(body.itemKey || '').trim()) {
      targetKeys = [String(body.itemKey).trim()];
    } else {
      targetKeys = ['__card__'];
    }

    const ts = nowIso();
    if (resolution === 'done' || resolution === 'dismissed') {
      for (const k of targetKeys) {
        nextStates[k] = { status: resolution, at: ts };
      }
    } else {
      for (const k of targetKeys) {
        delete nextStates[k];
      }
      if (targetKeys.some((k) => k !== '__card__')) {
        delete nextStates.__card__;
      }
    }

    if (allItemKeys.length > 0) {
      const everyItemResolved = allItemKeys.every(
        (k) => nextStates[k]?.status === 'done' || nextStates[k]?.status === 'dismissed'
      );
      if (everyItemResolved) {
        if (!nextStates.__card__ || isAll) {
          nextStates.__card__ = {
            status: isAll && resolution === 'dismissed' ? 'dismissed' : 'done',
            at: ts,
          };
        }
      } else {
        delete nextStates.__card__;
      }
    }

    const nextMeta = { ...meta, dotReportItemStates: nextStates };
    db.db
      .prepare('UPDATE agent_chat_messages SET meta_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(nextMeta), ts, msgId);

    // Cross-sync with Notification Center (dynamic import prevents static cycle)
    const syncNotifKeys = new Set();
    const explicitNotifKey = String(body.notificationKey || '').trim();
    if (explicitNotifKey) syncNotifKeys.add(explicitNotifKey);

    for (const k of targetKeys) {
      const matched = reportItems.find((it) => it && String(it.itemKey || '').trim() === k);
      if (matched?.notificationKey) {
        syncNotifKeys.add(String(matched.notificationKey).trim());
      }
    }

    const cardNotifKey = String(meta.notificationKey || '').trim();
    if (cardNotifKey) {
      const cardLevelAction =
        isAll ||
        targetKeys.includes('__card__') ||
        allItemKeys.length === 0 ||
        resolution === 'reopen' ||
        Boolean(nextStates.__card__);
      if (cardLevelAction) {
        syncNotifKeys.add(cardNotifKey);
      }
    }

    if (syncNotifKeys.size > 0) {
      try {
        const { resolveNotifications } = await import('../lib/assistant-notifications.mjs');
        resolveNotifications(db, { keys: [...syncNotifKeys], resolution });
      } catch {
        // Non-fatal cross-sync
      }
    }

    const updatedRow = db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
    emitAgentChatEvent('message_updated', {
      roomId: row.room_id,
      messageId: row.id,
      at: ts,
    });

    sendJson(res, 200, {
      ok: true,
      messageId: row.id,
      roomId: row.room_id,
      dotReportItemStates: nextStates,
      message: mapMessageRow(updatedRow),
    });
    return true;
  }

  // ===========================================================================
  // 12. Unified Artifact Library, Storage Targets & Archive Rules REST Routes
  // ===========================================================================

  // 12a. GET & POST /api/agent-chat/storage-targets
  if (pathname === '/api/agent-chat/storage-targets') {
    const defaultLocalRoot = getDefaultArtifactsRoot(db, ctx);
    if (method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        targets: listStorageTargets(db, { includeSecrets: false }),
        defaultLocalRoot,
        dataArtifactsRoot: defaultLocalRoot,
      });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body.name ?? '').trim().slice(0, 64);
      if (!name) return sendError(res, 400, '存储目标名称必填');
      const protocol = String(body.protocol ?? 'local').trim().toLowerCase();
      if (!VALID_PROTOCOLS.has(protocol)) {
        return sendError(res, 400, 'protocol 必须为 local、smb、webdav、openlist、s3 或 http');
      }
      const config = body.config && typeof body.config === 'object' ? { ...body.config } : {};
      // Validate adapter config up front
      createStorageAdapter({ protocol, config }, { defaultRootDir: defaultLocalRoot });

      const isDefault = parseBool(body.isDefault, false);
      const enabled = parseBool(body.enabled, true);
      const id = generateId('target');
      const ts = nowIso();

      if (isDefault) {
        db.db.prepare('UPDATE agent_chat_storage_targets SET is_default = 0, updated_at = ?').run(ts);
      }
      db.db
        .prepare(`
          INSERT INTO agent_chat_storage_targets (
            id, name, protocol, is_default, enabled, config_json,
            last_test_status, last_test_message, last_tested_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, '', '', '', ?, ?)
        `)
        .run(id, name, protocol, isDefault ? 1 : 0, enabled ? 1 : 0, JSON.stringify(config), ts, ts);

      if (isDefault) {
        persistArtifactRulesFields(db, { defaultTargetId: id }, ctx);
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'create_storage_target',
        target: id,
        detail: `Created storage target "${name}" (protocol=${protocol}, isDefault=${isDefault})`,
      });

      sendJson(res, 201, {
        ok: true,
        target: getStorageTargetById(db, id, { includeSecrets: false }),
        targets: listStorageTargets(db, { includeSecrets: false }),
      });
      return true;
    }
  }

  // 12b. POST /api/agent-chat/storage-targets/:id/test
  const targetTestMatch = pathname.match(/^\/api\/agent-chat\/storage-targets\/([^/]+)\/test$/);
  if (targetTestMatch && method === 'POST') {
    const targetId = safeDecodeURIComponent(targetTestMatch[1]).trim();
    const target = getStorageTargetById(db, targetId, { includeSecrets: true });
    if (!target) {
      return sendError(res, 404, `存储目标 ${targetId} 不存在`);
    }
    const ts = nowIso();
    let testRes;
    try {
      const adapter = createStorageAdapter(target, { defaultRootDir: getDefaultArtifactsRoot(db, ctx) });
      testRes = await adapter.testConnection();
    } catch (err) {
      testRes = {
        ok: false,
        latencyMs: 0,
        message: String(err?.message || '连接测试失败'),
      };
    }

    const normalizedResult = {
      ok: Boolean(testRes?.ok),
      latencyMs: Number(testRes?.latencyMs || 0),
      message: String(testRes?.message || ''),
      ...(testRes?.statusCode !== undefined ? { statusCode: testRes.statusCode } : {}),
    };

    db.db
      .prepare(`
        UPDATE agent_chat_storage_targets
        SET last_test_status = ?, last_test_message = ?, last_tested_at = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        normalizedResult.ok ? 'ok' : 'error',
        normalizedResult.message.slice(0, 300),
        ts,
        ts,
        targetId
      );

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'test_storage_target',
      target: targetId,
      detail: `Tested storage target "${target.name}" (${target.protocol}): ok=${normalizedResult.ok}`,
    });

    sendJson(res, 200, {
      ok: normalizedResult.ok,
      latencyMs: normalizedResult.latencyMs,
      message: normalizedResult.message,
      result: normalizedResult,
      target: getStorageTargetById(db, targetId, { includeSecrets: false }),
    });
    return true;
  }

  // 12c. PUT / PATCH / DELETE /api/agent-chat/storage-targets/:id
  const targetItemMatch = pathname.match(/^\/api\/agent-chat\/storage-targets\/([^/]+)$/);
  if (targetItemMatch) {
    const targetId = safeDecodeURIComponent(targetItemMatch[1]).trim();
    const existingTarget = getStorageTargetById(db, targetId, { includeSecrets: true });
    if (!existingTarget) {
      return sendError(res, 404, `存储目标 ${targetId} 不存在`);
    }

    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(req);
      const name = body.name !== undefined ? String(body.name ?? '').trim().slice(0, 64) : existingTarget.name;
      if (!name) return sendError(res, 400, '存储目标名称不能为空');
      const protocol =
        body.protocol !== undefined
          ? String(body.protocol ?? '').trim().toLowerCase()
          : existingTarget.protocol;
      if (!VALID_PROTOCOLS.has(protocol)) {
        return sendError(res, 400, 'protocol 必须为 local、smb、webdav、openlist、s3 或 http');
      }
      const mergedConfig =
        body.config && typeof body.config === 'object'
          ? mergeTargetConfigSecrets(body.config, existingTarget.config)
          : existingTarget.config;
      const defaultLocalRoot = getDefaultArtifactsRoot(db, ctx);
      if (targetId === DEFAULT_STORAGE_TARGET_ID && protocol === 'local' && !String(mergedConfig.rootDir || '').trim()) {
        mergedConfig.rootDir = defaultLocalRoot;
      }
      createStorageAdapter({ protocol, config: mergedConfig }, { defaultRootDir: defaultLocalRoot });

      const isDefault =
        body.isDefault !== undefined ? parseBool(body.isDefault, existingTarget.isDefault) : existingTarget.isDefault;
      const enabled =
        body.enabled !== undefined ? parseBool(body.enabled, existingTarget.enabled) : existingTarget.enabled;
      const ts = nowIso();

      if (isDefault) {
        db.db.prepare('UPDATE agent_chat_storage_targets SET is_default = 0, updated_at = ?').run(ts);
      }
      db.db
        .prepare(`
          UPDATE agent_chat_storage_targets
          SET name = ?, protocol = ?, is_default = ?, enabled = ?, config_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(name, protocol, isDefault ? 1 : 0, enabled ? 1 : 0, JSON.stringify(mergedConfig), ts, targetId);

      if (isDefault) {
        persistArtifactRulesFields(db, { defaultTargetId: targetId }, ctx);
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'update_storage_target',
        target: targetId,
        detail: `Updated storage target "${name}" (protocol=${protocol}, isDefault=${isDefault})`,
      });

      sendJson(res, 200, {
        ok: true,
        target: getStorageTargetById(db, targetId, { includeSecrets: false }),
        targets: listStorageTargets(db, { includeSecrets: false }),
      });
      return true;
    }

    if (method === 'DELETE') {
      if (targetId === DEFAULT_STORAGE_TARGET_ID) {
        return sendError(res, 409, '本机默认存储目标不可删除');
      }
      const ts = nowIso();
      db.db.prepare('DELETE FROM agent_chat_storage_targets WHERE id = ?').run(targetId);
      // Fallback default target to target-local-default if deleted target was default
      const curRules = getArtifactRules(db, ctx);
      const nextMirrorIds = (curRules.mirrorTargetIds || []).filter((mid) => mid !== targetId);
      const mirrorChanged = nextMirrorIds.length !== (curRules.mirrorTargetIds || []).length;
      if (curRules.defaultTargetId === targetId || existingTarget.isDefault) {
        db.db
          .prepare('UPDATE agent_chat_storage_targets SET is_default = 1, updated_at = ? WHERE id = ?')
          .run(ts, DEFAULT_STORAGE_TARGET_ID);
        persistArtifactRulesFields(
          db,
          { defaultTargetId: DEFAULT_STORAGE_TARGET_ID, mirrorTargetIds: nextMirrorIds },
          ctx
        );
      } else if (mirrorChanged) {
        persistArtifactRulesFields(db, { mirrorTargetIds: nextMirrorIds }, ctx);
      }

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'delete_storage_target',
        target: targetId,
        detail: `Deleted storage target "${existingTarget.name}"`,
      });

      sendJson(res, 200, {
        ok: true,
        deletedId: targetId,
        targets: listStorageTargets(db, { includeSecrets: false }),
      });
      return true;
    }
  }

  // 12d. GET & PUT /api/agent-chat/artifact-rules
  if (pathname === '/api/agent-chat/artifact-rules') {
    const defaultLocalRoot = getDefaultArtifactsRoot(db, ctx);
    const storageDisplayPath = getArtifactsDisplayPath(db, ctx);
    if (method === 'GET') {
      const rules = getArtifactRules(db, ctx);
      const storageHealth = await getStorageHealth(defaultLocalRoot);
      sendJson(res, 200, {
        ok: true,
        rules,
        defaultLocalRoot,
        dataArtifactsRoot: defaultLocalRoot,
        storageDisplayPath,
        storageHealth,
      });
      return true;
    }
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(req);
      const updatedRules = saveArtifactRules(db, body, ctx);
      const storageHealth = await getStorageHealth(defaultLocalRoot);
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'update_artifact_rules',
        target: updatedRules.defaultTargetId,
        detail: `Updated artifact rules (target=${updatedRules.defaultTargetId}, template=${updatedRules.pathTemplate}, retention=${updatedRules.retentionEnabled ? `${updatedRules.retentionDays}d/${updatedRules.retentionDeleteMode}` : 'off'})`,
      });
      sendJson(res, 200, {
        ok: true,
        rules: updatedRules,
        defaultLocalRoot,
        dataArtifactsRoot: defaultLocalRoot,
        storageDisplayPath,
        storageHealth,
      });
      return true;
    }
  }

  // 12d-2. POST /api/agent-chat/artifacts/cleanup/preview
  if (pathname === '/api/agent-chat/artifacts/cleanup/preview' && method === 'POST') {
    const body = await readJsonBody(req);
    const plan = findRetentionCleanupCandidates(db, {
      ctx,
      retentionDays: body?.retentionDays,
      protectPinned: body?.protectPinned,
      deleteMode: body?.deleteMode,
    });
    sendJson(res, 200, {
      ok: true,
      count: plan.items.length,
      totalBytes: plan.totalBytes,
      retentionDays: plan.retentionDays,
      protectPinned: plan.protectPinned,
      deleteMode: plan.deleteMode,
      items: plan.items,
    });
    return true;
  }

  // 12d-3. POST /api/agent-chat/artifacts/cleanup/run
  if (pathname === '/api/agent-chat/artifacts/cleanup/run' && method === 'POST') {
    const body = await readJsonBody(req);
    const dryRun = parseBool(body?.dryRun, false);
    const result = await runArtifactRetentionCleanup(db, {
      ctx,
      retentionDays: body?.retentionDays,
      protectPinned: body?.protectPinned,
      deleteMode: body?.deleteMode,
      dryRun,
      actor,
    });
    sendJson(res, 200, result);
    return true;
  }

  // 12e. POST /api/agent-chat/artifacts/upload (base64 upload up to 12MB + magic check + archive)
  if (pathname === '/api/agent-chat/artifacts/upload' && method === 'POST') {
    const body = await readJsonBody(req, 18 * 1024 * 1024);
    const filename = String(body.filename ?? '').trim().slice(0, 160);
    if (!filename) {
      return sendError(res, 400, 'filename 必填');
    }
    const rawB64 = String(body.dataBase64 ?? '').trim();
    if (!rawB64) {
      return sendError(res, 400, 'dataBase64 必填');
    }
    const dataUrlMatch = rawB64.match(/^data:([^;]+);base64,([\s\S]+)$/);
    const cleanB64 = (dataUrlMatch ? dataUrlMatch[2] : rawB64).replace(/\s+/g, '');
    const declaredMime = String(body.mimeType || dataUrlMatch?.[1] || '').trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0) {
      return sendError(res, 400, '上传文件内容为空');
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      return sendError(res, 413, '单个上传文件不能超过 12MB');
    }

    const roomId = String(body.roomId ?? '').trim();
    const room = roomId ? getRoomById(db, roomId) : null;
    const title = String(body.title ?? filename.replace(/\.[^.]+$/, '') ?? filename).trim().slice(0, 120);
    const targetId = String(body.targetId ?? '').trim();

    const artifact = await storeArtifactObject({
      db,
      ctx,
      targetId,
      room,
      roomId: room ? room.id : roomId,
      roomTitle: room ? room.name : '',
      messageId: String(body.messageId ?? '').trim(),
      roleId: '',
      roleName: '用户上传',
      source: 'upload',
      title,
      filename,
      mimeType: declaredMime,
      buffer: buf,
    });

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'upload_artifact',
      target: artifact.id,
      detail: `Uploaded "${filename}" (${artifact.sizeBytes}B, protocol=${artifact.protocol}, path=${artifact.storagePath})`,
    });

    sendJson(res, 201, { ok: true, artifact });
    return true;
  }

  // 12e-2. POST /api/agent-chat/artifacts/batch-download (UTF-8 ZIP bundle)
  if (pathname === '/api/agent-chat/artifacts/batch-download' && method === 'POST') {
    const body = await readJsonBody(req);
    const { ids, error } = parseBatchArtifactIds(body?.ids);
    if (error) {
      return sendError(res, 400, error);
    }

    const placeholders = ids.map(() => '?').join(', ');
    const fetchedRows = db.db
      .prepare(`SELECT * FROM agent_chat_artifacts WHERE id IN (${placeholders})`)
      .all(...ids);
    const rowById = new Map(fetchedRows.map((r) => [r.id, r]));
    const orderedRows = ids.map((id) => rowById.get(id)).filter(Boolean);
    if (orderedRows.length === 0) {
      return sendError(res, 404, '未找到可打包下载的产物记录');
    }

    const enrichCtx = buildArtifactEnrichmentContext(db, orderedRows, ctx);
    const entries = [];
    let totalRawBytes = 0;

    for (const row of orderedRows) {
      let buf;
      try {
        buf = await readArtifactBuffer(db, row, ctx);
      } catch {
        continue;
      }
      totalRawBytes += buf.length;
      if (totalRawBytes > MAX_BATCH_ZIP_RAW_BYTES) {
        return sendError(res, 413, '批量打包总大小超过 120MB 上限，请分批下载');
      }

      const mapped = mapArtifactRow(row, enrichCtx);
      const rawStoragePath = String(row.storage_path || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .trim();
      const fallbackFile = String(row.filename || row.title || row.id).trim();
      const entryName =
        rawStoragePath ||
        `${mapped.roleName || 'artifacts'}/${mapped.dateFolder || 'unknown'}/${fallbackFile}`;
      const mtimeMs = Date.parse(String(row.updated_at || row.created_at || ''));
      const mtime = Number.isFinite(mtimeMs) ? new Date(mtimeMs) : new Date();
      entries.push({ name: entryName, data: buf, mtime });
    }

    if (entries.length === 0) {
      return sendError(res, 404, '所选产物的实体文件均不可读，无法打包下载');
    }

    const zipBuf = buildZipBuffer(entries);
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'batch_download_artifacts',
      target: `${entries.length} items`,
      detail: `Packaged ${entries.length} artifacts into ZIP (${totalRawBytes}B raw -> ${zipBuf.length}B zip)`,
    });

    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': String(zipBuf.length),
      'Content-Disposition': buildZipContentDisposition(body?.archiveName),
      'X-Content-Type-Options': 'nosniff',
      'X-Archive-Count': String(entries.length),
      'Cache-Control': 'no-store',
    });
    res.end(zipBuf);
    return true;
  }

  // 12e-3. POST /api/agent-chat/artifacts/batch-delete
  if (pathname === '/api/agent-chat/artifacts/batch-delete' && method === 'POST') {
    const body = await readJsonBody(req);
    const { ids, error } = parseBatchArtifactIds(body?.ids);
    if (error) {
      return sendError(res, 400, error);
    }

    const keepFile = parseBool(body?.keepFile, false);
    let deletedCount = 0;
    let freedBytes = 0;
    const errors = [];

    for (const id of ids) {
      const artRow = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(id);
      if (!artRow) {
        errors.push({ id, error: '产物不存在' });
        continue;
      }
      try {
        if (!keepFile) {
          await deleteArtifactObject(db, artRow, ctx);
        }
        db.db.prepare('DELETE FROM agent_chat_artifacts WHERE id = ?').run(artRow.id);
        deletedCount += 1;
        if (!keepFile) {
          freedBytes += Number(artRow.size_bytes || 0);
        }
      } catch (err) {
        errors.push({
          id: artRow.id,
          title: artRow.title || '',
          error: String(err?.message || err),
        });
      }
    }

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'batch_delete_artifacts',
      target: `${deletedCount}/${ids.length}`,
      detail: `Batch deleted ${deletedCount} artifacts (keepFile=${keepFile}, freed=${freedBytes}B, errors=${errors.length})`,
    });

    sendJson(res, 200, { ok: true, deletedCount, freedBytes, errors });
    return true;
  }

  // 12e-4. POST /api/agent-chat/artifacts/batch-pin
  if (pathname === '/api/agent-chat/artifacts/batch-pin' && method === 'POST') {
    const body = await readJsonBody(req);
    const { ids, error } = parseBatchArtifactIds(body?.ids);
    if (error) {
      return sendError(res, 400, error);
    }
    if (body?.pinned === undefined) {
      return sendError(res, 400, 'pinned 必填');
    }
    const pinned = parseBool(body.pinned, false);
    const ts = nowIso();
    const placeholders = ids.map(() => '?').join(', ');
    const info = db.db
      .prepare(`UPDATE agent_chat_artifacts SET pinned = ?, updated_at = ? WHERE id IN (${placeholders})`)
      .run(pinned ? 1 : 0, ts, ...ids);
    const updatedCount = Number(info?.changes || 0);

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'batch_pin_artifacts',
      target: `${updatedCount}/${ids.length}`,
      detail: `Batch ${pinned ? 'pinned' : 'unpinned'} ${updatedCount} artifacts`,
    });

    sendJson(res, 200, { ok: true, updatedCount, pinned: Boolean(pinned) });
    return true;
  }

  // 12f. GET & POST /api/agent-chat/artifacts (unified list & generated artifact archive)
  if (pathname === '/api/agent-chat/artifacts') {
    if (method === 'GET') {
      const roomIdFilter = String(url.searchParams.get('roomId') || '').trim();
      const roleIdFilter = String(url.searchParams.get('roleId') || '').trim();
      const categoryFilter = String(url.searchParams.get('category') || '').trim();
      const sourceFilter = String(url.searchParams.get('source') || '').trim();
      const targetIdFilter = String(url.searchParams.get('targetId') || '').trim();
      const qFilter = String(url.searchParams.get('q') || '').trim();
      const pinnedParam = url.searchParams.get('pinned');
      const includeDisbandedParam = url.searchParams.get('includeDisbanded');
      const sortParam = String(url.searchParams.get('sort') || '').trim().toLowerCase();

      const clauses = [];
      const params = [];
      if (roomIdFilter) {
        clauses.push('room_id = ?');
        params.push(roomIdFilter);
      }
      if (roleIdFilter) {
        if (roleIdFilter === '__upload__') {
          clauses.push("(role_id = '' AND source = 'upload')");
        } else {
          clauses.push('role_id = ?');
          params.push(roleIdFilter);
        }
      }
      if (categoryFilter && VALID_ARTIFACT_CATEGORIES.has(categoryFilter)) {
        clauses.push('category = ?');
        params.push(categoryFilter);
      }
      if (sourceFilter && VALID_ARTIFACT_SOURCES.has(sourceFilter)) {
        clauses.push('source = ?');
        params.push(sourceFilter);
      }
      if (targetIdFilter) {
        clauses.push('target_id = ?');
        params.push(targetIdFilter);
      }
      if (pinnedParam !== null && pinnedParam !== '') {
        clauses.push('pinned = ?');
        params.push(parseBool(pinnedParam, false) ? 1 : 0);
      }
      if (includeDisbandedParam !== null && includeDisbandedParam !== '' && !parseBool(includeDisbandedParam, true)) {
        clauses.push('room_disbanded = 0');
      }
      if (qFilter) {
        const like = `%${qFilter}%`;
        clauses.push('(title LIKE ? OR filename LIKE ? OR storage_path LIKE ? OR room_title LIKE ? OR role_name LIKE ? OR excerpt LIKE ?)');
        params.push(like, like, like, like, like, like);
      }

      const orderBySql =
        sortParam === 'newest'
          ? 'created_at DESC, rowid DESC'
          : sortParam === 'oldest'
            ? 'created_at ASC, rowid ASC'
            : sortParam === 'largest'
              ? 'size_bytes DESC, created_at DESC, rowid DESC'
              : 'pinned DESC, created_at DESC, rowid DESC';

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = db.db
        .prepare(`SELECT * FROM agent_chat_artifacts ${whereSql} ORDER BY ${orderBySql} LIMIT 300`)
        .all(...params);
      const enrichCtx = buildArtifactEnrichmentContext(db, rows, ctx);
      const artifacts = rows.map((row) => mapArtifactRow(row, enrichCtx));
      const stats = computeArtifactLibraryStats(db, enrichCtx);

      sendJson(res, 200, {
        ok: true,
        artifacts,
        stats,
        rules: enrichCtx.rules,
      });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const title = String(body.title ?? '').trim().slice(0, 120);
      if (!title) return sendError(res, 400, '产物标题（title）必填');
      const rawContent = String(body.content ?? '');
      const buf = Buffer.from(rawContent, 'utf8');
      if (buf.length > MAX_UPLOAD_BYTES) {
        return sendError(res, 413, '产物内容不能超过 12MB');
      }
      const roomId = String(body.roomId ?? '').trim();
      const room = roomId ? getRoomById(db, roomId) : null;
      const category = String(body.category ?? '').trim();
      const filename = String(body.filename ?? '').trim().slice(0, 160);
      const mimeType = String(body.mimeType ?? '').trim();

      const artifact = await storeArtifactObject({
        db,
        ctx,
        targetId: String(body.targetId ?? '').trim(),
        room,
        roomId: room ? room.id : roomId,
        roomTitle: room ? room.name : String(body.roomTitle ?? '').trim(),
        messageId: String(body.messageId ?? '').trim(),
        roleId: String(body.roleId ?? '').trim(),
        roleName: String(body.roleName ?? '').trim(),
        source: VALID_ARTIFACT_SOURCES.has(body.source) ? body.source : 'generated',
        category: VALID_ARTIFACT_CATEGORIES.has(category) ? category : '',
        title,
        kind: String(body.kind ?? 'markdown').trim(),
        filename,
        mimeType,
        buffer: buf,
        summary: String(body.summary ?? '').trim(),
        pinned: parseBool(body.pinned, false),
      });

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'create_artifact',
        target: artifact.id,
        detail: `Archived generated artifact "${title}" (${artifact.protocol}:${artifact.storagePath})`,
      });

      sendJson(res, 201, { ok: true, artifact });
      return true;
    }
  }

  // 12g. GET /api/agent-chat/artifacts/:id/content (raw content stream / safe attachment download)
  const artContentMatch = pathname.match(/^\/api\/agent-chat\/artifacts\/([^/]+)\/content$/);
  if (artContentMatch && method === 'GET') {
    const artId = safeDecodeURIComponent(artContentMatch[1]).trim();
    const artRow = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(artId);
    if (!artRow) {
      return sendError(res, 404, `产物 ${artId} 不存在`);
    }
    const buf = await readArtifactBuffer(db, artRow, ctx);
    const download = parseBool(url.searchParams.get('download'), false);
    const ext = sanitizeExt(artRow.ext || extractExtFromFilename(artRow.filename || ''), '');
    const isHtmlArtifact =
      artRow.category === 'html' ||
      ext === 'html' ||
      ext === 'htm' ||
      String(artRow.mime_type || '').toLowerCase().startsWith('text/html');
    const mime = isHtmlArtifact
      ? 'text/html; charset=utf-8'
      : String(artRow.mime_type || 'application/octet-stream');
    const headers = {
      'Content-Type': mime,
      'Content-Length': String(buf.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': buildSafeContentDisposition(artRow.filename || artRow.title || artRow.id, { download }),
      'Cache-Control': 'private, max-age=60',
    };
    if (!download && isHtmlArtifact) {
      headers['Content-Security-Policy'] = 'sandbox allow-scripts allow-forms allow-modals allow-popups';
    }
    res.writeHead(200, headers);
    res.end(buf);
    return true;
  }

  // 12h. POST /api/agent-chat/artifacts/:id/export-note
  const exportMatch = pathname.match(/^\/api\/agent-chat\/artifacts\/([^/]+)\/export-note$/);
  if (exportMatch && method === 'POST') {
    const artId = safeDecodeURIComponent(exportMatch[1]).trim();
    const artRow = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(artId);
    if (!artRow) {
      return sendError(res, 404, `产物 ${artId} 不存在`);
    }
    const artifact = mapArtifactRow(artRow, buildArtifactEnrichmentContext(db, [artRow], ctx));
    const body = await readJsonBody(req);
    const room = getRoomById(db, artifact.roomId);

    const title = String(body.title ?? artifact.title ?? 'Agent 聊天室产物').trim().slice(0, 80);
    const noteBody = String(body.body ?? artifact.content ?? artifact.excerpt ?? artifact.summary ?? title).slice(0, 20000);
    const location = String(body.location ?? `Agent聊天室 / ${room?.name || artifact.roomTitle || artifact.roomId}`)
      .trim()
      .slice(0, 160);

    const note = db.createPersonalNote({
      title,
      body: noteBody,
      location,
      occurredAt: body.occurredAt,
    });

    const ts = nowIso();
    db.db
      .prepare('UPDATE agent_chat_artifacts SET exported_note_id = ?, updated_at = ? WHERE id = ?')
      .run(note.id, ts, artId);

    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'export_artifact_note',
      target: artId,
      detail: `Exported artifact "${title}" to personal note ${note.id}`,
    });

    const updatedRow = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(artId);
    const updatedArtifact = mapArtifactRow(
      updatedRow,
      buildArtifactEnrichmentContext(db, [updatedRow], ctx)
    );
    sendJson(res, 201, { ok: true, artifact: updatedArtifact, note });
    return true;
  }

  // 12i. GET / PATCH / DELETE /api/agent-chat/artifacts/:id
  const artItemMatch = pathname.match(/^\/api\/agent-chat\/artifacts\/([^/]+)$/);
  if (artItemMatch) {
    const artId = safeDecodeURIComponent(artItemMatch[1]).trim();
    const artRow = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(artId);
    if (!artRow) {
      return sendError(res, 404, `产物 ${artId} 不存在`);
    }

    if (method === 'GET') {
      const enrichCtx = buildArtifactEnrichmentContext(db, [artRow], ctx);
      const artifact = mapArtifactRow(artRow, enrichCtx);
      const textLike = isTextLikeArtifact(artifact.mimeType, artifact.ext);
      if (textLike && !artifact.content) {
        try {
          const buf = await readArtifactBuffer(db, artRow, ctx);
          artifact.content = extractTextExcerpt(buf, 65536);
        } catch {
          artifact.content = artifact.excerpt || '';
        }
      }
      const textContent = textLike ? (artifact.content ?? artifact.excerpt ?? '') : null;
      sendJson(res, 200, { ok: true, artifact, textContent });
      return true;
    }

    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJsonBody(req);
      const title =
        body.title !== undefined ? String(body.title ?? '').trim().slice(0, 120) : artRow.title;
      if (!title) return sendError(res, 400, '产物标题不能为空');
      const pinned = body.pinned !== undefined ? parseBool(body.pinned, Boolean(artRow.pinned)) : Boolean(artRow.pinned);
      const category =
        body.category !== undefined ? String(body.category ?? '').trim() : artRow.category;
      if (!VALID_ARTIFACT_CATEGORIES.has(category)) {
        return sendError(res, 400, 'category 必须为 image、file、report、code、config 或 html');
      }
      const ts = nowIso();
      db.db
        .prepare('UPDATE agent_chat_artifacts SET title = ?, pinned = ?, category = ?, updated_at = ? WHERE id = ?')
        .run(title, pinned ? 1 : 0, category, ts, artId);

      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'update_artifact',
        target: artId,
        detail: `Updated artifact "${title}" (pinned=${pinned}, category=${category})`,
      });

      const updatedRow = db.db.prepare('SELECT * FROM agent_chat_artifacts WHERE id = ?').get(artId);
      const updatedArt = mapArtifactRow(
        updatedRow,
        buildArtifactEnrichmentContext(db, [updatedRow], ctx)
      );
      sendJson(res, 200, { ok: true, artifact: updatedArt });
      return true;
    }

    if (method === 'DELETE') {
      const keepFile = parseBool(url.searchParams.get('keepFile'), false);
      let fileDeleted = false;
      if (!keepFile) {
        fileDeleted = await deleteArtifactObject(db, artRow, ctx);
      }
      db.db.prepare('DELETE FROM agent_chat_artifacts WHERE id = ?').run(artId);
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'delete_artifact',
        target: artId,
        detail: `Deleted artifact "${artRow.title}" (keepFile=${keepFile}, fileDeleted=${fileDeleted})`,
      });
      sendJson(res, 200, { ok: true, deletedId: artId, fileDeleted });
      return true;
    }
  }

  // ===========================================================================
  // 13. Dual-Engine Scheduled Tasks REST Routes (Local Cron + DSH Desk Plans)
  // ===========================================================================

  // 13a. GET & POST /api/agent-chat/schedules
  if (pathname === '/api/agent-chat/schedules') {
    if (method === 'GET') {
      const listRes = await listUnifiedSchedules({ db, dsh, includeRemote: true });
      sendJson(res, 200, {
        ok: true,
        items: listRes.items,
        dshSynced: listRes.dshSynced,
        dshError: listRes.dshError,
        summary: listRes.summary,
      });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const saved = await saveUnifiedSchedule({ db, dsh }, body);
      const schedules = await listUnifiedSchedules({ db, dsh, includeRemote: true });
      db.addAudit({
        actor,
        module: 'agent_chat',
        action: 'save_schedule',
        target: saved.schedule?.id || 'schedule',
        detail: `Saved ${saved.engine} schedule "${saved.schedule?.name || ''}" (type=${saved.schedule?.scheduleType || ''}, target=${saved.schedule?.targetType || ''})`,
      });
      sendJson(res, 200, {
        ok: true,
        engine: saved.engine,
        schedule: saved.schedule,
        schedules,
      });
      return true;
    }
  }

  // 13b. POST /api/agent-chat/schedules/:id/toggle
  const schedToggleMatch = pathname.match(/^\/api\/agent-chat\/schedules\/([^/]+)\/toggle$/);
  if (schedToggleMatch && method === 'POST') {
    const id = safeDecodeURIComponent(schedToggleMatch[1]).trim();
    const body = await readJsonBody(req);
    const engine = body?.engine || 'local';
    const toggled = await toggleUnifiedSchedule(
      { db, dsh },
      { engine, id, enabled: body?.enabled }
    );
    const schedule =
      toggled.schedule ||
      toggled.upstream?.plan ||
      (toggled.upstream && typeof toggled.upstream === 'object' ? { id, engine: toggled.engine, ...toggled.upstream } : { id, engine: toggled.engine });
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'toggle_schedule',
      target: id,
      detail: `Toggled ${toggled.engine} schedule ${id} (enabled=${schedule?.enabled ?? 'flipped'})`,
    });
    sendJson(res, 200, {
      ok: true,
      engine: toggled.engine,
      schedule,
    });
    return true;
  }

  // 13c. POST /api/agent-chat/schedules/:id/run
  const schedRunMatch = pathname.match(/^\/api\/agent-chat\/schedules\/([^/]+)\/run$/);
  if (schedRunMatch && method === 'POST') {
    const id = safeDecodeURIComponent(schedRunMatch[1]).trim();
    const body = await readJsonBody(req);
    const engine = body?.engine || 'local';
    const runRes = await runUnifiedScheduleNow(
      { db, dsh, dispatchRoomHook },
      { engine, id }
    );
    const run = runRes.run || runRes.upstream || runRes;
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'run_schedule_now',
      target: id,
      detail: `Triggered ${runRes.engine || engine} schedule ${id} immediately`,
    });
    sendJson(res, 200, {
      ok: true,
      engine: runRes.engine || engine,
      run,
      ...(runRes.idempotencyKey ? { idempotencyKey: runRes.idempotencyKey } : {}),
    });
    return true;
  }

  // 13d. GET /api/agent-chat/schedules/:id/runs
  const schedRunsListMatch = pathname.match(/^\/api\/agent-chat\/schedules\/([^/]+)\/runs$/);
  if (schedRunsListMatch && method === 'GET') {
    const id = safeDecodeURIComponent(schedRunsListMatch[1]).trim();
    const reqUrl = url || new URL(req.url || pathname, 'http://localhost');
    const engine = reqUrl.searchParams.get('engine') || 'local';
    const before = reqUrl.searchParams.get('before') || '';
    const runsRes = await listScheduleRuns({ db, dsh }, { engine, id, before });
    sendJson(res, 200, {
      ok: true,
      engine: runsRes.engine,
      scheduleId: runsRes.scheduleId,
      items: runsRes.items,
      before: runsRes.before,
    });
    return true;
  }

  // 13e. DELETE /api/agent-chat/schedules/:id
  const schedDeleteMatch = pathname.match(/^\/api\/agent-chat\/schedules\/([^/]+)$/);
  if (schedDeleteMatch && method === 'DELETE') {
    const id = safeDecodeURIComponent(schedDeleteMatch[1]).trim();
    const reqUrl = url || new URL(req.url || pathname, 'http://localhost');
    const engine = reqUrl.searchParams.get('engine') || 'local';
    const delRes = await deleteUnifiedSchedule({ db, dsh }, { engine, id });
    db.addAudit({
      actor,
      module: 'agent_chat',
      action: 'delete_schedule',
      target: id,
      detail: `Deleted ${delRes.engine || engine} schedule ${id}`,
    });
    sendJson(res, 200, {
      ok: true,
      deleted: true,
      id: delRes.id,
      engine: delRes.engine || engine,
    });
    return true;
  }

  // 13f. GET /api/agent-chat/schedule-runs/:reportId
  const schedRunDetailMatch = pathname.match(/^\/api\/agent-chat\/schedule-runs\/([^/]+)$/);
  if (schedRunDetailMatch && method === 'GET') {
    const reportId = safeDecodeURIComponent(schedRunDetailMatch[1]).trim();
    const reqUrl = url || new URL(req.url || pathname, 'http://localhost');
    const engine = reqUrl.searchParams.get('engine') || 'local';
    const detailRes = await getScheduleRunDetail({ db, dsh }, { engine, reportId });
    sendJson(res, 200, {
      ok: true,
      engine: detailRes.engine,
      detail: detailRes.report,
      report: detailRes.report,
    });
    return true;
  }

  return false;
}
