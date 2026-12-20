/**
 * Chief Mission Control Deck — pure browser/Node compatible ES module.
 *
 * Extracts active steward collaboration workflows from chat message streams,
 * computes topological DAG layouts with cubic Bézier edges, builds zero-LLM
 * rolling digests, and renders the Mission Deck, Subagent Context Drawer, and
 * Synthesis Evidence Chips using semantic `ac-mc-*` classes.
 */

const BUILTIN_ROLE_NAMES = Object.freeze({
  chief: '群管家',
  operator: '运维专员',
  guardian: '安全官',
  developer: '开发员',
  analyst: '分析师',
  creator: '创作者',
  secretary: '秘书',
  researcher: '研究员',
  architect: '架构师',
  qa: '测试官',
  reviewer: '自动审核员',
  office: '办公助理',
});

const STATUS_LABELS = Object.freeze({
  running: '执行中',
  done: '已完成',
  alert: '待确认',
  blocked: '受阻',
  failed: '失败',
  waiting: '待命',
});

const STEP_INTERACTION_KIND_LABELS = Object.freeze({
  peer_reply: '答复提问',
  peer_resume: '续推',
  resume: '续推',
  review_revision: '审查修订',
  handoff_review: '协查评审',
});

function defaultEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function defaultFmtTokens(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num < 0) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.round(num));
}

function defaultFmtClock(isoOrMs) {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function fmtElapsed(ms) {
  const num = Number(ms || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num < 1000) return `${Math.round(num)}ms`;
  if (num < 60_000) return `${(num / 1000).toFixed(1)}s`;
  let m = Math.floor(num / 60_000);
  let s = Math.round((num % 60_000) / 1000);
  if (s >= 60) {
    m += 1;
    s = 0;
  }
  return `${m}m${String(s).padStart(2, '0')}s`;
}

const RUNNING_PLACEHOLDER_RE =
  /^(?:正在思考中?|思考中|正在分析中?|正在执行中?|正在处理中?|正在生成中?|正在汇总中?|正在派发中?|排队中|等待执行|正在准备中?|Thinking|Working|Processing|Generating|Running|Queued)[.。…\s]*$/i;

export function isRunningPlaceholderContent(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return true;
  return RUNNING_PLACEHOLDER_RE.test(s);
}

function stripMarkdownNoise(raw) {
  return String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[`?([^\]`\n]{1,120})`?\]\((?:file:\/\/|https?:\/\/)[^\s)<>"]+\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/^\s*>\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const LEGACY_EN_NARRATION_RE =
  /^(?:(?:(?:First|Now|Next|Then|Finally|Okay|OK|Sure|Alright|Great|Good)[,:\s]+)*(?:I(?:'ll| will|'m going to| am going to| need to| should| want to)\s+(?:start by|begin by|pull|check|inspect|read|look(?:\s+at|\s+into)?|review|fetch|verify|run|execute|query|examine|analyze|investigate|gather|collect|list|search|find|open|test|debug|audit|scan|diagnose|trace|update|edit|fix|create|write|add|build|deploy|proceed|continue|compare|confirm|summarize|draft|prepare|retry)\b|I(?:'m| am)\s+(?:starting|beginning|pulling|checking|inspecting|reading|looking(?:\s+at|\s+into)?|reviewing|fetching|verifying|running|executing|querying|examining|analyzing|investigating|gathering|collecting|listing|searching|finding|opening|testing|debugging|auditing|scanning|diagnosing|tracing|updating|editing|fixing|creating|writing|adding|building|deploying|proceeding|continuing|comparing|confirming|summarizing|drafting|preparing|retrying)\b|Let(?:'s| me)\s+(?:start by|begin by|pull|check|inspect|read|look(?:\s+at|\s+into)?|review|fetch|verify|run|execute|query|examine|analyze|investigate|gather|collect|list|search|find|open|test|debug|audit|scan|diagnose|trace|write|add|update|fix|compare|confirm|summarize)\b)|(?:Now|Next|Then|First)[,:\s]+(?:write|add|run|check|verify|inspect|read|test|create|update|apply|pull|fetch|review|audit|build|compare|confirm|collect|gather|summarize|prepare|draft|fix|patch|list|search|find|open|diagnose|trace)\b|This is a retry\b|Retrying\s+(?:the\s+)?(?:step|task|check|audit|command|run)\b)[^。\n!?]*(?:[.!?](?:\s+|$)|\n+|$)/i;

const PURE_EN_PROGRESS_RE =
  /^(?:(?:First|Now|Next|Then|Finally|Okay|OK|Sure|Alright)[,:\s]+)?(?:I(?:'ll| will|'m going to| am going to|'m| am| need to| should)\s+(?:start|begin|pull|check|inspect|read|look|review|fetch|verify|run|execute|query|examine|analyze|investigate|gather|collect|list|search|find|open|test|debug|audit|scan|diagnose|trace|update|edit|fix|create|write|add|build|deploy|compare|confirm|summarize|draft|prepare|retry|starting|beginning|pulling|checking|inspecting|reading|looking|reviewing|fetching|verifying|running|executing|querying|examining|analyzing|investigating|gathering|collecting|listing|searching|finding|opening|testing|debugging|auditing|scanning|diagnosing|tracing|updating|editing|fixing|creating|writing|adding|building|deploying|comparing|confirming|summarizing|drafting|preparing|retrying)\b|Let(?:'s| me)\s+(?:start|pull|check|inspect|read|look|review|fetch|verify|run|write|add|verify|compare|confirm)\b|(?:Now|Next|Then|First)[,:\s]+(?:write|add|run|check|verify|inspect|read|test|create|update|apply|pull|fetch|review|audit|build|compare|confirm|collect|gather|summarize|prepare|draft|fix|patch)\b|This is a retry\b|Retrying\b|Checking\s+|Inspecting\s+|Reading\s+|Verifying\s+|Running\s+|Analyzing\s+)/i;

function stripLegacyEnglishNarration(raw) {
  let text = stripMarkdownNoise(raw);
  if (!text) return '';
  for (let i = 0; i < 4; i += 1) {
    const next = text.replace(LEGACY_EN_NARRATION_RE, '').trim();
    if (next === text) break;
    text = next;
    if (!text) break;
  }
  // If only an unpunctuated English pre-tool lead-in remained, drop it so callers fall back to clean Chinese
  if (text && !/[\u4e00-\u9fff]/.test(text) && PURE_EN_PROGRESS_RE.test(text)) {
    return '';
  }
  return text;
}

function trimSnippet(raw, maxLen = 28) {
  const clean = stripMarkdownNoise(raw);
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function trimCleanDisplaySnippet(raw, maxLen = 28) {
  const clean = stripLegacyEnglishNarration(raw);
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function getMissionRetryStepKey({ batchId = '', stepId = '', stepIndex = '', roleId = '', msgId = '' } = {}) {
  const b = String(batchId || '').trim();
  const s = String(stepId || '').trim() || (stepIndex !== '' && stepIndex !== null && stepIndex !== undefined ? String(stepIndex) : '');
  const r = String(roleId || '').trim() || String(msgId || '').trim();
  return `${b}::${s}::${r}`;
}

function stripBareFailurePrefix(raw) {
  return String(raw ?? '')
    .replace(/^\s*(?:执行失败|运行失败|调用失败|任务失败|失败|Error|Failed)\s*[：:]\s*/i, '')
    .trim();
}

function computeMessageElapsedMs(msg, step) {
  const direct = Number(msg?.elapsedMs || step?.elapsedMs || 0);
  if (Number.isFinite(direct) && direct > 0) return direct;
  if (msg?.createdAt && msg?.updatedAt) {
    const diff = new Date(msg.updatedAt).getTime() - new Date(msg.createdAt).getTime();
    if (Number.isFinite(diff) && diff > 0) return diff;
  }
  return 0;
}

function extractLastSubstantiveThought(msg, maxLen = 140) {
  if (!msg || typeof msg !== 'object') return '';
  const traces = Array.isArray(msg.traces) ? msg.traces : [];
  for (let i = traces.length - 1; i >= 0; i -= 1) {
    const tr = traces[i];
    if (!tr || typeof tr !== 'object') continue;
    const rawType = String(tr.type || tr.kind || '').trim().toLowerCase();
    if (rawType !== 'thought' && rawType !== 'thinking' && rawType !== 'reasoning') continue;
    const rawText = tr.detail || tr.text || tr.summary || tr.output || tr.title || '';
    const cleaned = trimCleanDisplaySnippet(rawText, maxLen) || trimSnippet(rawText, maxLen);
    if (cleaned) return cleaned;
  }
  const live = trimCleanDisplaySnippet(msg.meta?.liveThought || msg.thinkingText || '', maxLen);
  return live || '';
}

/**
 * Derive a structured, user-readable Chinese failure diagnosis for a blocked/failed mission node.
 */
export function diagnoseMissionNodeFailure(node) {
  const step = node?.step && typeof node.step === 'object' ? node.step : null;
  const msg =
    node?.msg && typeof node.msg === 'object'
      ? node.msg
      : Array.isArray(node?.msgs) && node.msgs.length > 0
        ? node.msgs[node.msgs.length - 1]
        : null;

  const elapsedMs = computeMessageElapsedMs(msg, step);
  const durationText = elapsedMs > 0 ? fmtElapsed(elapsedMs) : '';
  const traces = Array.isArray(msg?.traces) ? msg.traces : [];
  const traceCount = traces.length;
  const autoRetryCount = Math.max(0, Number(step?.autoRetryCount ?? msg?.meta?.autoRetryCount ?? 0) || 0);
  const metricSuffix = [durationText, traceCount > 0 ? `${traceCount}步` : ''].filter(Boolean).join(' · ');
  const lastThought = extractLastSubstantiveThought(msg, 140);

  const preset =
    (step?.failureDiagnosis && typeof step.failureDiagnosis === 'object' ? step.failureDiagnosis : null) ||
    (msg?.meta?.failureDiagnosis && typeof msg.meta.failureDiagnosis === 'object' ? msg.meta.failureDiagnosis : null);
  if (preset) {
    const category = String(preset.category || 'failed').trim() || 'failed';
    const label = String(preset.label || '执行失败').trim() || '执行失败';
    const presetShort = String(preset.shortBadge || '').trim();
    const shortBadge =
      presetShort ||
      (category === 'timeout' && metricSuffix ? `超时 ${metricSuffix}` : metricSuffix ? `${label} ${metricSuffix}` : label);
    const summary = String(preset.summary || '').trim() || `${label}，可点击重试重新执行该步骤。`;
    const partialFindings = String(preset.partialFindings || '').trim() || lastThought;
    return {
      category,
      label,
      shortBadge,
      summary,
      partialFindings,
      retryable: preset.retryable !== false,
      durationText,
      traceCount,
      autoRetryCount,
    };
  }

  const msgSt = String(msg?.status || '').trim().toLowerCase();
  const stepSt = String(step?.status || '').trim().toLowerCase();
  const rawErr = String(msg?.meta?.error || step?.error || '').trim();
  const rawContent = String(msg?.content || '').trim();
  const combined = `${rawErr}\n${rawContent}`.toLowerCase();
  const cleanErr = stripBareFailurePrefix(rawErr || rawContent);

  const isTimeout =
    msgSt === 'expired' ||
    stepSt === 'timeout' ||
    /timeout|timed\s*out|deadline\s*exceeded|etimedout|超时|过期/.test(combined);
  if (isTimeout) {
    const shortBadge = metricSuffix ? `超时 ${metricSuffix}` : '执行超时';
    const summaryParts = [
      `该步骤连续执行${durationText ? ` ${durationText}` : ''}${traceCount > 0 ? `（共 ${traceCount} 步轨迹）` : ''}后触发超时上限，未能完成最终收敛。`,
    ];
    if (lastThought) {
      summaryParts.push(`超时前最后进展：${lastThought}`);
    }
    return {
      category: 'timeout',
      label: '执行超时',
      shortBadge,
      summary: summaryParts.join(' '),
      partialFindings: lastThought,
      retryable: true,
      durationText,
      traceCount,
      autoRetryCount,
    };
  }

  const isQuota = /quota|rate[_\s-]?limit|429|insufficient[_\s-]?quota|credit|balance|额度|配额|限流|超限/.test(combined);
  if (isQuota) {
    return {
      category: 'quota_limited',
      label: '模型额度受限',
      shortBadge: '配额受限',
      summary: cleanErr
        ? `当前模型调用触发配额或限流保护（${trimSnippet(cleanErr, 100)}），建议稍后重试或切换可用模型。`
        : '当前模型调用触发配额或限流保护，建议稍后重试或切换可用模型。',
      partialFindings: lastThought,
      retryable: true,
      durationText,
      traceCount,
      autoRetryCount,
    };
  }

  const isExecutorDown =
    /executor|offline|econnrefused|enotfound|unreachable|502|503|504|gateway|socket\s*hang\s*up|执行器|离线|不可用|连接失败|无法连接/.test(
      combined
    );
  if (isExecutorDown) {
    return {
      category: 'executor_unavailable',
      label: '执行器离线',
      shortBadge: '执行器不可用',
      summary: cleanErr
        ? `执行器或网关暂时不可用（${trimSnippet(cleanErr, 100)}），待节点恢复后可一键重试。`
        : '执行器或网关暂时不可用，待节点恢复后可一键重试。',
      partialFindings: lastThought,
      retryable: true,
      durationText,
      traceCount,
      autoRetryCount,
    };
  }

  const isCancelled = msgSt === 'cancelled' || stepSt === 'cancelled' || /cancel|aborted|中止|已取消/.test(combined);
  if (isCancelled) {
    return {
      category: 'cancelled',
      label: '已手动中止',
      shortBadge: '已中止',
      summary: `该步骤已手动中止${durationText ? `（已执行 ${durationText}）` : ''}，如需继续可点击重试重新派发。`,
      partialFindings: lastThought,
      retryable: true,
      durationText,
      traceCount,
      autoRetryCount,
    };
  }

  const errSnippet = trimCleanDisplaySnippet(cleanErr, 160) || trimSnippet(cleanErr, 160);
  const shortErr = trimCleanDisplaySnippet(cleanErr, 18) || trimSnippet(cleanErr, 18);
  return {
    category: 'failed',
    label: '执行失败',
    shortBadge: shortErr || '执行失败',
    summary: errSnippet ? `执行异常：${errSnippet}` : '该步骤执行失败，未返回有效结果；可点击重试重新执行。',
    partialFindings: lastThought,
    retryable: true,
    durationText,
    traceCount,
    autoRetryCount,
  };
}

function formatFailureSummaryForDisplay(failure, { allowRetry = true } = {}) {
  const raw = String(failure?.summary || '').trim();
  if (!raw) return '';
  if (String(failure?.category || '').trim().toLowerCase() === 'cancelled' && (failure?.retryable === false || !allowRetry)) {
    return raw.replace(/如需继续可点击重试重新派发/g, '可在左侧群聊继续追问或重新发起');
  }
  return raw;
}

function resolveRoleInfo(roleId, roles = [], fallbackName = '') {
  const rid = String(roleId || '').trim();
  const list = Array.isArray(roles) ? roles : [];
  const found = list.find((r) => r && String(r.id || '').trim() === rid) || null;
  const roleName =
    String(found?.name || found?.title || '').trim() ||
    String(fallbackName || '').trim() ||
    BUILTIN_ROLE_NAMES[rid] ||
    rid ||
    '协作成员';
  return {
    roleId: rid || 'chief',
    roleName,
    roleObj: found || { id: rid || 'chief', name: roleName },
  };
}

function isPlanMessage(m) {
  if (!m || typeof m !== 'object' || m.senderType === 'user') return false;
  const isPlanRoute = m.routeMode === 'steward_plan' || m.meta?.collabStage === 'plan';
  if (!isPlanRoute) return false;
  const wf = m.meta?.workflow;
  return Boolean(wf && typeof wf === 'object' && Array.isArray(wf.steps) && wf.steps.length > 0);
}

function isSynthesisMessage(m) {
  if (!m || typeof m !== 'object' || m.senderType === 'user') return false;
  return m.routeMode === 'steward_synthesis' || m.meta?.collabStage === 'synthesis';
}

function getUnresolvedPendingApproval(m) {
  if (!m || typeof m !== 'object') return null;
  const pa = m.meta?.pendingApproval && typeof m.meta.pendingApproval === 'object' ? m.meta.pendingApproval : null;
  const isApprovalReq = Boolean(
    pa || m.routeMode === 'steward_approval_request' || String(m.meta?.collabStage || '').toLowerCase() === 'awaiting_user_approval'
  );
  if (!isApprovalReq) return null;
  const metaDecision = String(m.meta?.pendingApprovalDecision || '').trim().toLowerCase();
  if (metaDecision || metaDecision === 'cancelled' || metaDecision === 'superseded') return null;
  if (pa) {
    const paResolved = typeof pa.resolved === 'string' ? pa.resolved.trim().toLowerCase() : pa.resolved;
    const paDecision = String(pa.decision || '').trim().toLowerCase();
    const paState = String(pa.state || '').trim().toLowerCase();
    if (
      paResolved === 'cancelled' ||
      paDecision === 'cancelled' ||
      paDecision === 'superseded' ||
      paState === 'cancelled' ||
      paState === 'superseded' ||
      pa.resolved ||
      pa.decision
    ) {
      return null;
    }
  }
  return {
    msgId: String(m.id || ''),
    risk: String(pa?.risk || '').trim(),
    reason: String(pa?.reason || pa?.conditions || '').trim(),
    stepId: String(pa?.stepId || '').trim(),
    roleId: String(pa?.roleId || m.roleId || '').trim(),
    payload: pa,
  };
}

function isPendingDshApprovalMsg(m) {
  if (!m || typeof m !== 'object') return false;
  const st = String(m.status || '').trim().toLowerCase();
  const apState = String(m.approval?.state || '').trim().toLowerCase();
  if (st === 'cancelled' || apState === 'approved' || apState === 'denied' || apState === 'rejected' || apState === 'cancelled') {
    return false;
  }
  return st === 'waiting_approval' || st === 'approval_required' || apState === 'pending';
}

function isApprovalExemptFromFold(m, stepWorkerMsgIdSet = null) {
  if (!m || typeof m !== 'object') return false;
  if (m.routeMode === 'steward_approval_request') return true;
  if (String(m.meta?.collabStage || '').trim().toLowerCase() === 'awaiting_user_approval') return true;
  if (isPendingDshApprovalMsg(m)) return true;
  if (getUnresolvedPendingApproval(m)) {
    const mid = String(m.id || '').trim();
    const isCompletedStepWorker =
      String(m.status || '').trim().toLowerCase() === 'completed' &&
      ((stepWorkerMsgIdSet instanceof Set && mid && stepWorkerMsgIdSet.has(mid)) ||
        (m.meta?.collabStepIndex !== undefined && m.meta?.collabStepIndex !== null));
    if (!isCompletedStepWorker) return true;
  }
  return false;
}

function renderDshApprovalActionCardHtml(msg, { esc = defaultEsc } = {}) {
  if (!isPendingDshApprovalMsg(msg)) return '';
  const msgId = String(msg?.id || '').trim();
  if (!msgId) return '';
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const ap = msg.approval && typeof msg.approval === 'object' ? msg.approval : {};
  const scopes = Array.isArray(ap.scopes) && ap.scopes.length > 0 ? ap.scopes : ['once', 'session', 'all'];
  const selectedScope = String(ap.scope || 'once').trim() || 'once';
  const digest = String(ap.digest || '').trim();
  const toolLabel = String(ap.tool || 'dsh.task').trim();
  const desc = String(ap.desc || ap.summary || '该操作需要你的审批确认后方可继续执行').trim();
  const scopeOptionsHtml = scopes
    .map((s) => {
      const sv = String(s || '').trim();
      const label =
        sv === 'once'
          ? '仅本次生效'
          : sv === 'session'
            ? '本会话 24h 内同类免批'
            : sv === 'all'
              ? '全部会话 30 天同类免批'
              : sv;
      return `<option value="${safeEsc(sv)}"${sv === selectedScope ? ' selected' : ''}>${safeEsc(label)}</option>`;
    })
    .join('');

  return `
    <div class="ac-approval-card ac-mc-approval-card" data-approval-msg="${safeEsc(msgId)}">
      <div class="ac-mc-approval-head">
        <span class="ac-mc-approval-title">🛡️ 业务操作待审批</span>
        <span class="ac-msg-model">${safeEsc(toolLabel)}</span>
      </div>
      <div class="ac-mc-approval-desc">${safeEsc(desc)}</div>
      <div class="ac-mc-approval-actions">
        <select class="ac-input ac-compact-select" data-approve-scope="${safeEsc(msgId)}">
          ${scopeOptionsHtml}
        </select>
        <button type="button" class="ac-btn ok sm" data-approve-btn="${safeEsc(msgId)}" data-approve-digest="${safeEsc(digest)}" data-decision="approve">✓ 批准执行</button>
        <button type="button" class="ac-btn danger sm" data-approve-btn="${safeEsc(msgId)}" data-approve-digest="${safeEsc(digest)}" data-decision="deny">拒绝</button>
      </div>
    </div>
  `.trim();
}

function renderRedlineApprovalActionCardHtml(
  pendingApproval,
  { batchId = '', busyRedlineMsgIds = new Set(), esc = defaultEsc } = {}
) {
  if (!pendingApproval || typeof pendingApproval !== 'object') return '';
  const rMsgId = String(pendingApproval.msgId || '').trim();
  if (!rMsgId) return '';
  const rBatchId = String(batchId || '').trim();
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const isBusy =
    busyRedlineMsgIds instanceof Set
      ? busyRedlineMsgIds.has(rMsgId)
      : Array.isArray(busyRedlineMsgIds) && busyRedlineMsgIds.includes(rMsgId);
  const riskText = String(pendingApproval.risk || pendingApproval.reason || '').trim();
  return `
    <div class="ac-redline-action-bar ac-mc-drawer-redline" data-redline-bar="${safeEsc(rMsgId)}">
      <div class="ac-redline-bar-head">
        <span class="ac-redline-bar-ico" aria-hidden="true">⚠</span>
        <span class="ac-redline-bar-title">不可逆红线操作待你确认</span>
        ${riskText ? `<span class="ac-redline-bar-risk" title="${safeEsc(riskText)}">${safeEsc(riskText)}</span>` : ''}
      </div>
      <div class="ac-redline-bar-btns">
        <button type="button" class="ac-mc-redline-btn is-approve" data-redline-decide="approve" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '提交中…' : '确认放行并继续'}</button>
        <button type="button" class="ac-mc-redline-btn is-reject" data-redline-decide="reject" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '处理中…' : '拒绝并取消'}</button>
      </div>
    </div>
  `.trim();
}

const INTERACTIVE_UI_BLOCK_TYPES = new Set([
  'action_bar',
  'actions',
  'choice_card',
  'confirm_card',
  'form_card',
  'approval_card',
  'question_card',
  'quick_replies',
]);

const MENTION_ALL_TOKENS = new Set(['all', 'everyone', '所有人', '全体', '全体成员', '大家']);

function isUserReplyTargetingOtherRoleOnly(userMsg, targetMsg, allMessages = [], opts = null) {
  const msgRoleId = String(targetMsg?.roleId || '').trim();
  const msgSenderName = String(targetMsg?.senderName || '').trim();
  const selfTokens = new Set();
  if (msgRoleId) {
    selfTokens.add(msgRoleId.toLowerCase());
    if (BUILTIN_ROLE_NAMES[msgRoleId]) {
      selfTokens.add(String(BUILTIN_ROLE_NAMES[msgRoleId]).trim().toLowerCase());
    }
  }
  if (msgSenderName) selfTokens.add(msgSenderName.toLowerCase());

  const knownRoleTokenToId = new Map();
  const registerRole = (id, name) => {
    const cleanId = String(id || '').trim();
    const cleanName = String(name || '').trim();
    if (cleanId) knownRoleTokenToId.set(cleanId.toLowerCase(), cleanId);
    if (cleanName) knownRoleTokenToId.set(cleanName.toLowerCase(), cleanId || cleanName);
    if (cleanId && msgRoleId && cleanId.toLowerCase() === msgRoleId.toLowerCase() && cleanName) {
      selfTokens.add(cleanName.toLowerCase());
    }
  };
  for (const [bid, bname] of Object.entries(BUILTIN_ROLE_NAMES)) {
    registerRole(bid, bname);
  }
  if (Array.isArray(opts?.roles)) {
    for (const r of opts.roles) {
      if (!r || typeof r !== 'object') continue;
      registerRole(r.id, r.name || r.title);
    }
  }
  if (Array.isArray(allMessages)) {
    for (const m of allMessages) {
      if (!m || typeof m !== 'object' || m.senderType === 'user') continue;
      if (m.roleId || m.senderName) registerRole(m.roleId, m.senderName);
    }
  }

  if (selfTokens.size === 0) return false;

  const mentionedTargets = new Set();
  let mentionsAll = false;
  let mentionsSelf = false;

  const structuredIds = [
    ...(Array.isArray(userMsg?.mentions) ? userMsg.mentions : []),
    ...(Array.isArray(userMsg?.meta?.mentionRoleIds) ? userMsg.meta.mentionRoleIds : []),
    ...(Array.isArray(userMsg?.meta?.explicitRoleIds) ? userMsg.meta.explicitRoleIds : []),
  ];
  for (const sid of structuredIds) {
    const low = String(sid || '').trim().toLowerCase();
    if (!low) continue;
    if (MENTION_ALL_TOKENS.has(low)) {
      mentionsAll = true;
    } else if (selfTokens.has(low)) {
      mentionsSelf = true;
    } else {
      mentionedTargets.add(low);
    }
  }

  const contentStr = String(userMsg?.content || '');
  const mentionRe =
    /(?:^|[\s(（【\[「『“‘《〈,，。！？:：;；、])@([\u4e00-\u9fa5A-Za-z0-9_-]{1,20})(?![./])/g;
  const knownRoleNamesSorted = [...knownRoleTokenToId.keys()]
    .filter((k) => k.length >= 2)
    .sort((a, b) => b.length - a.length);

  let match = null;
  while ((match = mentionRe.exec(contentStr)) !== null) {
    const rawHandle = String(match[1] || '').trim();
    if (!rawHandle) continue;
    const low = rawHandle.toLowerCase();
    if (MENTION_ALL_TOKENS.has(low)) {
      mentionsAll = true;
      continue;
    }
    if (selfTokens.has(low)) {
      mentionsSelf = true;
      continue;
    }
    if (knownRoleTokenToId.has(low)) {
      const resolvedId = knownRoleTokenToId.get(low);
      if (resolvedId && selfTokens.has(resolvedId.toLowerCase())) {
        mentionsSelf = true;
      } else {
        mentionedTargets.add(resolvedId ? resolvedId.toLowerCase() : low);
      }
      continue;
    }
    const prefixRole = knownRoleNamesSorted.find((k) => low.startsWith(k));
    if (prefixRole) {
      const resolvedId = knownRoleTokenToId.get(prefixRole);
      if (resolvedId && selfTokens.has(resolvedId.toLowerCase())) {
        mentionsSelf = true;
      } else {
        mentionedTargets.add(resolvedId ? resolvedId.toLowerCase() : prefixRole);
      }
      continue;
    }
    if (opts?.isChannel && !(Array.isArray(opts?.roles) && opts.roles.length > 0)) {
      mentionedTargets.add(low);
    }
  }

  return !mentionsAll && !mentionsSelf && mentionedTargets.size > 0;
}

/**
 * Determine whether a settled agent message still awaits a blocking/decision-required
 * user interaction (approval, secret request, or interactive GenUI prompt).
 */
export function hasUnresolvedUserInteraction(msg, allMessages = [], actedMsgIds = null, opts = null) {
  if (!msg || typeof msg !== 'object' || msg.senderType === 'user') return false;
  if (msg.meta?.interactionDismissed === true) return false;
  if (
    String(msg.approval?.state || '').trim().toLowerCase() === 'cancelled' ||
    String(msg.status || '').trim().toLowerCase() === 'cancelled'
  ) {
    return false;
  }

  const msgIdStr = msg.id !== undefined && msg.id !== null ? String(msg.id).trim() : '';
  if (msgIdStr && actedMsgIds) {
    if (actedMsgIds instanceof Set) {
      if (actedMsgIds.has(msgIdStr) || actedMsgIds.has(msg.id)) return false;
    } else if (Array.isArray(actedMsgIds)) {
      if (actedMsgIds.some((id) => String(id ?? '').trim() === msgIdStr)) return false;
    }
  }

  const hasPendingApproval = Boolean(getUnresolvedPendingApproval(msg));

  const sr = msg.meta?.secretRequest;
  const srStatus = String(sr?.status || '').trim().toLowerCase();
  const hasPendingSecret = Boolean(
    sr && typeof sr === 'object' && srStatus !== 'submitted' && srStatus !== 'cancelled' && srStatus !== 'resolved'
  );

  const uiBlocks = [
    ...(Array.isArray(msg.meta?.uiBlocks) ? msg.meta.uiBlocks : []),
    ...(Array.isArray(msg.uiBlocks) ? msg.uiBlocks : []),
  ];
  const hasInteractiveUiBlock = uiBlocks.some((blk) => {
    if (!blk || typeof blk !== 'object') return false;
    if (blk.resolved === true || blk.dismissed === true || blk.submitted === true || blk.answered === true) {
      return false;
    }
    const t = String(blk.type || '').trim().toLowerCase();
    if (INTERACTIVE_UI_BLOCK_TYPES.has(t)) return true;
    if (Array.isArray(blk.actions) && blk.actions.length > 0) return true;
    if (Array.isArray(blk.options) && blk.options.length > 0) return true;
    if (Array.isArray(blk.buttons) && blk.buttons.length > 0) return true;
    return false;
  });

  if (!hasPendingApproval && !hasPendingSecret && !hasInteractiveUiBlock) {
    return false;
  }

  const list = Array.isArray(allMessages) ? allMessages : [];
  const settledTs = Date.parse(msg.updatedAt || msg.completedAt || msg.createdAt || '');
  const msgIdx = msgIdStr
    ? list.findIndex((m) => m && String(m.id ?? '').trim() === msgIdStr)
    : list.indexOf(msg);
  const msgRoleId = String(msg.roleId || '').trim();

  for (let i = 0; i < list.length; i += 1) {
    const later = list[i];
    if (!later || typeof later !== 'object' || later === msg) continue;
    const laterIdStr = later.id !== undefined && later.id !== null ? String(later.id).trim() : '';
    if (msgIdStr && laterIdStr && laterIdStr === msgIdStr) continue;
    if (later.senderType === 'divider' || later.senderType === 'system') continue;

    const laterTs = Date.parse(later.createdAt || later.updatedAt || '');
    const isStrictlyAfter =
      Number.isFinite(settledTs) && Number.isFinite(laterTs)
        ? laterTs > settledTs
        : msgIdx >= 0 && i > msgIdx;
    if (!isStrictlyAfter) continue;

    if (later.senderType === 'user') {
      const steerTarget = String(
        later.meta?.steerTargetMsgId ||
          later.meta?.steeringTargetMsgId ||
          later.meta?.steerTargetId ||
          later.meta?.guidedTargetMsgId ||
          later.meta?.steeringForMsgId ||
          ''
      ).trim();
      if (
        (steerTarget && msgIdStr && steerTarget === msgIdStr) ||
        later.meta?.absorbedSteer ||
        later.meta?.isSteeringNote ||
        later.meta?.steerAbsorbed
      ) {
        continue;
      }
      if (isUserReplyTargetingOtherRoleOnly(later, msg, list, opts)) {
        continue;
      }
      return false;
    }

    if (later.senderType === 'agent') {
      const laterStatus = String(later.status || '').trim().toLowerCase();
      if (laterStatus === 'queued' || laterStatus === 'running') continue;
      if (later.meta?.supersededByRetry) continue;
      const laterContent = String(later.content || '').trim();
      const hasSubstantialContent = Boolean(laterContent && !isRunningPlaceholderContent(laterContent));
      const hasLaterUiBlocks =
        (Array.isArray(later.meta?.uiBlocks) && later.meta.uiBlocks.length > 0) ||
        (Array.isArray(later.uiBlocks) && later.uiBlocks.length > 0);
      const hasLaterApproval = Boolean(later.meta?.pendingApproval) || Boolean(later.approval);
      if (!hasSubstantialContent && !hasLaterUiBlocks && !hasLaterApproval) continue;
      const laterRoleId = String(later.roleId || '').trim();
      if (!msgRoleId || !laterRoleId || laterRoleId === msgRoleId) {
        return false;
      }
    }
  }

  return true;
}

function looksLikeRawShellSnippet(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s || /[\u4e00-\u9fff]/.test(s)) return false;
  if (/^(?:cd\s+\S+\s*[;&]|set\s+-[a-z]+|[A-Z_][A-Z0-9_]*=\S+\s*[;&\s]|export\s+[A-Z_]|docker\s+exec\b|sh\s+-c\b|bash\s+-c\b|pwsh\s+-|powershell\s+-|sed\s+-n\b|awk\s+|grep\s+-|rg\s+-|cat\s+\/|ls\s+-|find\s+\/|sqlite3\s+|curl\s+-|node\s+-e\b|python3?\s+-c\b)/i.test(s)) {
    return true;
  }
  if (/[;&|]{1,2}\s*(?:[A-Z_][A-Z0-9_]*=|grep|sed|awk|head|tail|cat|wc|cut|sort|tr|docker|node)\b/.test(s)) {
    return true;
  }
  return false;
}

function summarizeLiveShellLabel(rawTool, rawTitle, rawCmd, maxLen = 28) {
  const cls = classifyToolStep(rawTool || 'run_command', rawTitle || '', rawCmd || '');
  const summary = String(cls?.shortTitle || '').trim();
  if (summary && !looksLikeRawShellSnippet(summary)) {
    return summary.length <= maxLen ? summary : `${summary.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
  }
  if (/\bdocker\b/i.test(rawCmd || rawTitle)) return '执行容器检查命令';
  if (/\bsqlite3?\b/i.test(rawCmd || rawTitle)) return '查询数据库状态';
  if (/\b(?:grep|rg|sed|awk|cat|head|tail)\b/i.test(rawCmd || rawTitle)) return '检索源码与配置';
  if (/\b(?:curl|ss|netstat|mtr|ping)\b/i.test(rawCmd || rawTitle)) return '探测服务与网络状态';
  return '执行 Shell 检查命令';
}

function extractLiveTraceSnippet(msg, maxLen = 28) {
  if (!msg || typeof msg !== 'object') return '';
  const traces = Array.isArray(msg.traces) ? msg.traces : [];
  for (let i = traces.length - 1; i >= 0; i -= 1) {
    const tr = traces[i];
    if (!tr || typeof tr !== 'object') continue;
    const rawType = String(tr.type || tr.kind || '').trim().toLowerCase();
    const isThought = rawType === 'thought' || rawType === 'thinking' || rawType === 'reasoning';
    if (!isThought) {
      const rawTool = String(tr.tool || tr.name || '').trim();
      const rawTitle = String(tr.title || tr.label || '').trim();
      const rawCmd = extractCommandFromToolCallTrace(tr).command || '';
      const candidate = rawTitle || rawTool || tr.summary || tr.detail || '';
      if (looksLikeRawShellSnippet(candidate) || (!candidate && looksLikeRawShellSnippet(rawCmd))) {
        return summarizeLiveShellLabel(rawTool, rawTitle, rawCmd || candidate, maxLen);
      }
      const trimmed = trimCleanDisplaySnippet(candidate, maxLen);
      if (trimmed && !looksLikeRawShellSnippet(trimmed)) return trimmed;
      continue;
    }
    const candidate = tr.detail || tr.text || tr.summary || tr.output || tr.title || '';
    if (looksLikeRawShellSnippet(candidate)) continue;
    const trimmed = trimCleanDisplaySnippet(candidate, maxLen);
    if (trimmed && !looksLikeRawShellSnippet(trimmed)) return trimmed;
  }
  const thoughtRaw = msg.meta?.liveThought || msg.thinkingText || '';
  if (looksLikeRawShellSnippet(thoughtRaw)) return '';
  const thought = trimCleanDisplaySnippet(thoughtRaw, maxLen);
  return thought && !looksLikeRawShellSnippet(thought) ? thought : '';
}

function resolveStepNodeStatus({
  step,
  msg,
  workflow,
  stepIndex,
  roleId,
  isMultiRole,
  hasNodePendingRedline,
  siblingHasPendingRedline,
}) {
  const stepSt = String(step?.status || '').trim().toLowerCase();
  const msgSt = String(msg?.status || '').trim().toLowerCase();
  const wfSt = String(workflow?.status || '').trim().toLowerCase();

  if (hasNodePendingRedline || isPendingDshApprovalMsg(msg)) {
    return 'alert';
  }

  const pendingRoleId = String(workflow?.pendingApproval?.roleId || '').trim();
  const wfMatchesStep =
    wfSt === 'awaiting_user_approval' &&
    ((workflow?.pendingApproval?.stepId && String(workflow.pendingApproval.stepId) === String(step?.stepId || '')) ||
      (Number.isInteger(workflow?.currentStepIndex) && workflow.currentStepIndex === stepIndex));
  const wfTargetsThisRole =
    wfMatchesStep &&
    (!isMultiRole ||
      (pendingRoleId ? pendingRoleId === roleId : !siblingHasPendingRedline && msgSt !== 'running'));

  if (wfTargetsThisRole || (stepSt === 'awaiting_user_approval' && (!isMultiRole || !siblingHasPendingRedline))) {
    return 'alert';
  }
  if (
    ['blocked', 'failed', 'error', 'cancelled'].includes(stepSt) ||
    ['failed', 'error', 'cancelled', 'expired'].includes(msgSt)
  ) {
    return 'blocked';
  }
  if (msgSt === 'running' || msgSt === 'queued') {
    return 'running';
  }
  if (msgSt === 'completed') {
    return 'done';
  }
  if (stepSt === 'in_progress' || stepSt === 'running') {
    return 'running';
  }
  if (stepSt === 'done' || stepSt === 'completed') {
    return 'done';
  }
  return 'waiting';
}

function extractDetailedUsage(m, resolveMessageUsageTokens) {
  const result = {
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    cachedTokens: null,
    isEstimated: false,
    unmetered: false,
  };
  if (!m || typeof m !== 'object') return result;

  const u =
    (m.usage && typeof m.usage === 'object' ? m.usage : null) ||
    (m.meta?.usage && typeof m.meta.usage === 'object' ? m.meta.usage : null);
  const totals = u?.totals && typeof u.totals === 'object' ? u.totals : null;

  const toNum = (val) => {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  result.inputTokens = toNum(
    u?.inputTokens ??
      u?.promptTokens ??
      u?.input_tokens ??
      u?.prompt_tokens ??
      totals?.inputTokens ??
      totals?.promptTokens ??
      totals?.input_tokens ??
      totals?.prompt_tokens
  );
  result.outputTokens = toNum(
    u?.outputTokens ??
      u?.completionTokens ??
      u?.output_tokens ??
      u?.completion_tokens ??
      totals?.outputTokens ??
      totals?.completionTokens ??
      totals?.output_tokens ??
      totals?.completion_tokens
  );
  result.cachedTokens = toNum(u?.cachedTokens ?? u?.cached_tokens ?? totals?.cachedTokens ?? totals?.cached_tokens);
  result.totalTokens = toNum(u?.totalTokens ?? totals?.totalTokens);

  const msgSt = String(m.status || '').trim().toLowerCase();
  const isRunningPlaceholder =
    (msgSt === 'running' || msgSt === 'queued') && isRunningPlaceholderContent(m.content);

  if (typeof resolveMessageUsageTokens === 'function') {
    const resolved = resolveMessageUsageTokens(m);
    if (resolved && typeof resolved === 'object') {
      const skipPlaceholderEst = isRunningPlaceholder && Boolean(resolved.isEstimated);
      if (!skipPlaceholderEst && result.totalTokens === null && resolved.totalTokens !== null && resolved.totalTokens !== undefined) {
        result.totalTokens = toNum(resolved.totalTokens);
      }
      if (!skipPlaceholderEst) {
        result.isEstimated = Boolean(resolved.isEstimated);
      }
      result.unmetered = Boolean(resolved.unmetered);
    }
  }

  if (result.totalTokens === null && (result.inputTokens !== null || result.outputTokens !== null)) {
    result.totalTokens = (result.inputTokens || 0) + (result.outputTokens || 0);
  }
  return result;
}

function defaultExtractThinkingData(m, { isRunning = false } = {}) {
  const traces = Array.isArray(m?.traces) ? m.traces : [];
  const thoughtParts = [];
  const toolSteps = [];

  for (const tr of traces) {
    if (!tr || typeof tr !== 'object') continue;
    const rawType = String(tr.type || '').trim().toLowerCase();
    const rawKind = String(tr.kind || '').trim().toLowerCase();
    if (rawType === 'thought' || rawType === 'thinking' || rawKind === 'thought' || rawKind === 'thinking') {
      const txt = String(tr.detail || tr.output || tr.summary || tr.text || tr.title || '').trim();
      if (txt) thoughtParts.push(txt);
      continue;
    }
    if (rawType === 'progress' || rawKind === 'progress') continue;
    const name = String(tr.title || tr.label || tr.tool || '工具调用').trim();
    const rawSt = String(tr.status || '').trim().toLowerCase();
    let status = ['error', 'failed', 'cancelled'].includes(rawSt)
      ? 'failed'
      : ['running', 'pending', 'in_progress', 'started'].includes(rawSt)
        ? 'running'
        : 'completed';
    if (!isRunning && status === 'running') {
      status = ['failed', 'error', 'cancelled', 'expired'].includes(String(m?.status || '').toLowerCase())
        ? 'failed'
        : 'completed';
    }
    const detail = String(tr.output || tr.detail || tr.summary || tr.args || '').trim();
    toolSteps.push({
      name,
      status,
      detail,
      durationMs: Number(tr.durationMs) > 0 ? Number(tr.durationMs) : 0,
    });
  }

  const liveThought = String(m?.thinkingText || m?.meta?.liveThought || '').trim();
  if (liveThought && !thoughtParts.includes(liveThought)) {
    thoughtParts.push(liveThought);
  }
  const thoughtText = thoughtParts.join('\n\n').trim();
  const runningTool = toolSteps.slice().reverse().find((s) => s.status === 'running') || null;
  const failedToolCount = toolSteps.filter((s) => s.status === 'failed').length;
  return {
    thoughtText,
    thoughtTailSnippet: trimSnippet(thoughtText, 48),
    toolSteps,
    toolCount: toolSteps.length,
    runningTool,
    failedToolCount,
    hasContent: Boolean(thoughtText || toolSteps.length > 0),
  };
}

function defaultRenderRoleAvatar(role, sizeCls = '', esc = defaultEsc) {
  const name = String(role?.name || role?.id || '?').trim();
  const initial = name.slice(0, 1).toUpperCase() || '?';
  return `<span class="ac-mc-avatar-fallback${sizeCls ? ` ${esc(sizeCls)}` : ''}" aria-hidden="true">${esc(initial)}</span>`;
}

function defaultRenderMarkdownLite(raw, esc = defaultEsc) {
  const text = String(raw || '').trim();
  if (!text) return '';
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${esc(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function buildBatchModel(planMsg, activeMessages, roles) {
  const workflow = planMsg.meta.workflow;
  const batchId = String(workflow.batchId || planMsg.meta?.collabBatchId || planMsg.id);
  const steps = Array.isArray(workflow.steps) ? workflow.steps : [];

  // Find active (non-superseded) synthesis message belonging to this batch (latest if multiple)
  let synthMsg = null;
  for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
    const m = activeMessages[i];
    if (!isSynthesisMessage(m)) continue;
    if (m.meta?.supersededByRetry) continue;
    const mBatchId = String(m.meta?.collabBatchId || '');
    const mPlanId = String(m.meta?.collabPlanMsgId || '');
    if (mBatchId === batchId || (mPlanId && mPlanId === String(planMsg.id))) {
      synthMsg = m;
      break;
    }
  }

  // Collect all workerMsgIds (and superseded failedWorkerMsgIds) referenced across steps
  const stepWorkerMsgIdSet = new Set();
  for (const step of steps) {
    if (Array.isArray(step?.workerMsgIds)) {
      for (const id of step.workerMsgIds) {
        if (id) stepWorkerMsgIdSet.add(String(id));
      }
    }
    if (Array.isArray(step?.failedWorkerMsgIds)) {
      for (const id of step.failedWorkerMsgIds) {
        if (id) stepWorkerMsgIdSet.add(String(id));
      }
    }
  }

  // Collect intermediate messages belonging to this batch (for folding & redline scan)
  const batchIntermediateMsgs = [];
  for (const m of activeMessages) {
    if (!m || !m.id) continue;
    if (m.senderType === 'user') continue;
    if (m.id === planMsg.id) continue;
    if (isSynthesisMessage(m) && !m.meta?.supersededByRetry) continue;
    const mBatchId = String(m.meta?.collabBatchId || '');
    const mPlanId = String(m.meta?.collabPlanMsgId || '');
    if (mBatchId === batchId || stepWorkerMsgIdSet.has(String(m.id)) || (m.meta?.supersededByRetry && mPlanId === String(planMsg.id))) {
      batchIntermediateMsgs.push(m);
    }
  }

  const msgById = new Map();
  for (const m of activeMessages) {
    if (m && m.id) msgById.set(String(m.id), m);
  }

  // First pass: map each step to its generated node key(s) & role metadata
  const stepEntries = steps.map((step, idx) => {
    const stepIndex = Number.isInteger(step?.stepIndex) ? step.stepIndex : idx;
    const stepId = String(step?.stepId || `step-${stepIndex + 1}`).trim();
    const rawRoles =
      Array.isArray(step?.roles) && step.roles.length > 0
        ? step.roles
        : step?.roleId
          ? [step.roleId]
          : ['operator'];
    const stepRoles = [...new Set(rawRoles.map((r) => String(r || '').trim()).filter(Boolean))];
    if (stepRoles.length === 0) stepRoles.push('operator');

    const isMultiRole = stepRoles.length > 1;
    const nodeKeys = isMultiRole
      ? stepRoles.map((rid) => `step-${stepIndex}-${rid}`)
      : [`step-${stepIndex}`];

    // Resolve active messages belonging to this step (exclude superseded failedWorkerMsgIds!)
    const failedIdSet = new Set(
      (Array.isArray(step?.failedWorkerMsgIds) ? step.failedWorkerMsgIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    );
    const stepMsgs = [];
    const seenMsgIds = new Set();
    const explicitIds = Array.isArray(step?.workerMsgIds) ? step.workerMsgIds : [];
    for (const id of explicitIds) {
      const sid = String(id || '').trim();
      if (!sid || failedIdSet.has(sid)) continue;
      const m = msgById.get(sid);
      if (m && m.senderType !== 'user' && !isSynthesisMessage(m) && m.id !== planMsg.id && !seenMsgIds.has(m.id)) {
        seenMsgIds.add(m.id);
        stepMsgs.push(m);
      }
    }
    for (const m of batchIntermediateMsgs) {
      if (seenMsgIds.has(m.id) || failedIdSet.has(String(m.id)) || isSynthesisMessage(m)) continue;
      if (
        String(m.meta?.collabBatchId || '') === batchId &&
        Number(m.meta?.collabStepIndex) === stepIndex
      ) {
        seenMsgIds.add(m.id);
        stepMsgs.push(m);
      }
    }
    stepMsgs.sort((a, b) => (Date.parse(a?.createdAt || '') || 0) - (Date.parse(b?.createdAt || '') || 0));

    const failedStepMsgs = [];
    const seenFailedIds = new Set();
    for (const fid of failedIdSet) {
      if (seenFailedIds.has(fid)) continue;
      const fm = msgById.get(fid);
      if (fm && fm.senderType !== 'user' && fm.id !== planMsg.id) {
        seenFailedIds.add(fid);
        failedStepMsgs.push(fm);
      }
    }
    failedStepMsgs.sort((a, b) => (Date.parse(a?.createdAt || '') || 0) - (Date.parse(b?.createdAt || '') || 0));

    return {
      step,
      stepIndex,
      stepId,
      stepRoles,
      isMultiRole,
      nodeKeys,
      stepMsgs,
      failedStepMsgs,
    };
  });

  // Build resilient step reference lookup (prefer exact stepId, then stepIndex)
  const entryByStepId = new Map();
  const entryByStepIndex = new Map();
  for (const entry of stepEntries) {
    entryByStepId.set(entry.stepId, entry);
    entryByStepIndex.set(entry.stepIndex, entry);
  }

  function resolveDepEntry(depRef) {
    if (depRef === null || depRef === undefined) return null;
    if (typeof depRef === 'number' && Number.isInteger(depRef)) {
      return entryByStepIndex.get(depRef) || null;
    }
    const raw = String(depRef).trim();
    if (!raw) return null;
    if (entryByStepId.has(raw)) return entryByStepId.get(raw);
    const m = /^step-(\d+)$/i.exec(raw);
    if (m) {
      const num = Number(m[1]);
      if (entryByStepIndex.has(num)) return entryByStepIndex.get(num);
      if (entryByStepIndex.has(num - 1)) return entryByStepIndex.get(num - 1);
    }
    if (/^\d+$/.test(raw)) {
      const num = Number(raw);
      if (entryByStepIndex.has(num)) return entryByStepIndex.get(num);
      if (entryByStepIndex.has(num - 1)) return entryByStepIndex.get(num - 1);
    }
    return null;
  }

  const chiefInfo = resolveRoleInfo('chief', roles, planMsg.senderName || '群管家');
  const planNode = {
    key: 'plan',
    kind: 'plan',
    roleId: 'chief',
    roleName: chiefInfo.roleName,
    roleObj: chiefInfo.roleObj,
    title: '任务拆解与派单',
    status: 'done',
    dependsOn: [],
    dependsOnLabels: [],
    step: null,
    msg: planMsg,
    msgs: [planMsg],
    failedMsgs: [],
    handoffSummary: String(workflow.summary || '').trim(),
    upstreamSummaries: [],
    liveText: trimCleanDisplaySnippet(workflow.summary || planMsg.content || '已完成拆解并下发执行', 34) || '已完成拆解并下发执行',
  };

  const stepNodes = [];
  const referencedByOtherStep = new Set();

  for (const entry of stepEntries) {
    const { step, stepIndex, stepId, stepRoles, isMultiRole, stepMsgs, failedStepMsgs = [] } = entry;
    const rawDeps = Array.isArray(step?.dependsOn) ? step.dependsOn : [];
    const resolvedDepEntries = [];
    const seenDepStepIds = new Set();
    for (const depRef of rawDeps) {
      const target = resolveDepEntry(depRef);
      if (target && target.stepId !== stepId && !seenDepStepIds.has(target.stepId)) {
        seenDepStepIds.add(target.stepId);
        resolvedDepEntries.push(target);
      }
    }

    const upstreamNodeKeys = [];
    const upstreamRoleLabels = [];
    const upstreamSummaries = [];

    for (const depEntry of resolvedDepEntries) {
      for (const k of depEntry.nodeKeys) {
        upstreamNodeKeys.push(k);
        referencedByOtherStep.add(k);
      }
      const depRoleNames = depEntry.stepRoles.map((rid) => resolveRoleInfo(rid, roles).roleName);
      for (const rn of depRoleNames) {
        if (!upstreamRoleLabels.includes(rn)) upstreamRoleLabels.push(rn);
      }
      const depSummary =
        String(depEntry.step?.handoffSummary || '').trim() ||
        (depEntry.stepMsgs.length > 0 && depEntry.stepMsgs[depEntry.stepMsgs.length - 1]?.status === 'completed'
          ? trimSnippet(depEntry.stepMsgs[depEntry.stepMsgs.length - 1].content, 160)
          : '');
      if (depSummary) {
        upstreamSummaries.push({
          stepId: depEntry.stepId,
          roleId: depEntry.stepRoles[0],
          roleName: depRoleNames.join(' / '),
          stepTitle: String(depEntry.step?.title || depEntry.stepId),
          summary: depSummary,
        });
      }
    }

    const dependsOn = upstreamNodeKeys.length > 0 ? upstreamNodeKeys : ['plan'];

    const stepAnyPendingRedline = stepMsgs.some((m) => Boolean(getUnresolvedPendingApproval(m)));

    for (let rIdx = 0; rIdx < stepRoles.length; rIdx += 1) {
      const roleId = stepRoles[rIdx];
      const key = isMultiRole ? `step-${stepIndex}-${roleId}` : `step-${stepIndex}`;
      const roleMsgs = isMultiRole
        ? stepMsgs.filter((m) => String(m.roleId || m.senderId || '').trim() === roleId)
        : stepMsgs;
      const roleFailedMsgs = isMultiRole
        ? failedStepMsgs.filter((m) => String(m.roleId || m.senderId || '').trim() === roleId)
        : failedStepMsgs;
      const primaryMsg = roleMsgs.length > 0 ? roleMsgs[roleMsgs.length - 1] : null;
      const roleInfo = resolveRoleInfo(roleId, roles, primaryMsg?.senderName || '');
      const nodePending = primaryMsg ? getUnresolvedPendingApproval(primaryMsg) : null;

      const status = resolveStepNodeStatus({
        step,
        msg: primaryMsg,
        workflow,
        stepIndex,
        roleId,
        isMultiRole,
        hasNodePendingRedline: Boolean(nodePending),
        siblingHasPendingRedline: stepAnyPendingRedline && !nodePending,
      });

      let failureDiagnosis = null;
      let liveText = '';
      if (status === 'running') {
        liveText = extractLiveTraceSnippet(primaryMsg, 28) || '正在执行…';
      } else if (status === 'alert') {
        liveText = trimCleanDisplaySnippet(nodePending?.risk || workflow.pendingApproval?.risk || '等待你的确认', 32) || '等待你的确认';
      } else if (status === 'blocked') {
        failureDiagnosis = diagnoseMissionNodeFailure({ step, msg: primaryMsg, status });
        liveText = failureDiagnosis.shortBadge || trimSnippet(failureDiagnosis.summary, 32) || '执行受阻/超时';
      } else if (status === 'done') {
        liveText =
          trimCleanDisplaySnippet(step?.handoffSummary || '', 32) ||
          trimCleanDisplaySnippet(primaryMsg?.content || '', 32) ||
          '已完成 · 已交接';
      } else {
        liveText = upstreamRoleLabels.length > 0 ? `等待 ${upstreamRoleLabels.join('/')}` : '排队待命';
      }

      const rawStepKind = String(step?.kind || '').trim();
      const interactionKind = STEP_INTERACTION_KIND_LABELS[rawStepKind] || '';

      stepNodes.push({
        key,
        kind: 'step',
        stepKind: rawStepKind,
        interactionKind,
        stepIndex,
        stepId,
        roleId: roleInfo.roleId,
        roleName: roleInfo.roleName,
        roleObj: roleInfo.roleObj,
        title: String(step?.title || step?.goal || `${roleInfo.roleName}执行`).trim(),
        status,
        dependsOn,
        dependsOnLabels: upstreamRoleLabels,
        step,
        msg: primaryMsg,
        msgs: roleMsgs,
        failedMsgs: roleFailedMsgs,
        handoffSummary: String(step?.handoffSummary || '').trim(),
        upstreamSummaries,
        liveText,
        failureDiagnosis,
      });
    }
  }

  // Leaf step nodes (no other step depends on them) feed into synthesis
  let leafStepKeys = stepNodes.filter((n) => !referencedByOtherStep.has(n.key)).map((n) => n.key);
  if (leafStepKeys.length === 0) {
    leafStepKeys = stepNodes.length > 0 ? stepNodes.map((n) => n.key) : ['plan'];
  }

  const wfStatus = String(workflow.status || '').trim().toLowerCase();
  const synthMsgStatus = String(synthMsg?.status || '').trim().toLowerCase();
  let synthStatus = 'waiting';
  if (synthMsgStatus === 'completed') {
    synthStatus = 'done';
  } else if (synthMsgStatus === 'running' || synthMsgStatus === 'queued') {
    synthStatus = 'running';
  } else if (['failed', 'error', 'cancelled', 'expired'].includes(synthMsgStatus)) {
    synthStatus = 'blocked';
  } else if (wfStatus === 'awaiting_user_approval') {
    synthStatus = 'alert';
  } else if (['blocked', 'failed', 'cancelled'].includes(wfStatus)) {
    synthStatus = 'blocked';
  }

  let synthFailureDiagnosis = null;
  let synthLiveText = '等待全部前置角色交接';
  if (synthStatus === 'done') {
    synthLiveText = trimCleanDisplaySnippet(synthMsg?.content || '验收结论已写入主对话流', 32) || '验收结论已写入主对话流';
  } else if (synthStatus === 'running') {
    synthLiveText = extractLiveTraceSnippet(synthMsg, 28) || '正在对齐证据与汇总…';
  } else if (synthStatus === 'alert') {
    synthLiveText = '红线待确认，暂缓总验收';
  } else if (synthStatus === 'blocked') {
    synthFailureDiagnosis = synthMsg ? diagnoseMissionNodeFailure({ msg: synthMsg, status: synthStatus }) : null;
    synthLiveText = synthFailureDiagnosis?.shortBadge || '流程已中止/受阻';
  }

  const synthUpstreamSummaries = stepNodes
    .filter((n) => n.handoffSummary)
    .map((n) => ({
      stepId: n.stepId,
      roleId: n.roleId,
      roleName: n.roleName,
      stepTitle: n.title,
      summary: n.handoffSummary,
    }));

  const synthesisNode = {
    key: 'synthesis',
    kind: 'synthesis',
    roleId: 'chief',
    roleName: chiefInfo.roleName,
    roleObj: chiefInfo.roleObj,
    title: '证据对齐与总验收',
    status: synthStatus,
    dependsOn: leafStepKeys,
    dependsOnLabels: stepNodes.filter((n) => leafStepKeys.includes(n.key)).map((n) => n.roleName),
    step: null,
    msg: synthMsg,
    msgs: synthMsg ? [synthMsg] : [],
    failedMsgs: [],
    handoffSummary: synthStatus === 'done' ? trimSnippet(synthMsg?.content || '', 180) : '',
    upstreamSummaries: synthUpstreamSummaries,
    liveText: synthLiveText,
    failureDiagnosis: synthFailureDiagnosis,
  };

  const nodes = [planNode, ...stepNodes, synthesisNode];
  const nodesByKey = Object.create(null);
  for (const n of nodes) nodesByKey[n.key] = n;

  // Detect pendingRedline
  let pendingRedline = null;
  const redlineCandidates = [...batchIntermediateMsgs, planMsg, ...(synthMsg ? [synthMsg] : [])];
  for (let i = redlineCandidates.length - 1; i >= 0; i -= 1) {
    const pa = getUnresolvedPendingApproval(redlineCandidates[i]);
    if (pa) {
      pendingRedline = {
        msgId: pa.msgId,
        batchId,
        risk: pa.risk || String(workflow.pendingApproval?.risk || '').trim(),
        reason: pa.reason || String(workflow.pendingApproval?.reason || '').trim(),
      };
      break;
    }
  }
  if (!pendingRedline && wfStatus === 'awaiting_user_approval') {
    const pa = workflow.pendingApproval && typeof workflow.pendingApproval === 'object' ? workflow.pendingApproval : {};
    pendingRedline = {
      msgId: String(pa.msgId || planMsg.id),
      batchId,
      risk: String(pa.risk || '').trim(),
      reason: String(pa.reason || pa.conditions || '').trim(),
    };
  }

  const countableNodes = nodes.filter((n) => n.kind !== 'plan');
  const totalCount = countableNodes.length;
  const doneCount = countableNodes.filter((n) => n.status === 'done').length;
  const allStepsDone = totalCount > 0 && doneCount === totalCount && !pendingRedline;
  const isCompleted = Boolean(
    (wfStatus === 'completed' || allStepsDone) && synthMsg && synthMsgStatus === 'completed'
  );

  const missionTitle =
    String(workflow.missionTitle || workflow.mission_title || '').trim() ||
    trimSnippet(workflow.summary || planMsg.content || '协同任务', 26) ||
    '协同任务';

  const workerNodes = stepNodes.map((n) => ({
    key: n.key,
    msgId: n.msg?.id ? String(n.msg.id) : '',
    roleId: n.roleId,
    roleName: n.roleName,
    title: n.title,
    status: n.status,
    interactionKind: n.interactionKind || '',
    node: n,
  }));

  const interactions = Array.isArray(workflow.interactions) ? workflow.interactions : [];

  const foldableIds = new Set();
  if (planMsg?.id && !isApprovalExemptFromFold(planMsg, stepWorkerMsgIdSet)) {
    foldableIds.add(String(planMsg.id));
  }
  for (const m of batchIntermediateMsgs) {
    if (m?.id && !isApprovalExemptFromFold(m, stepWorkerMsgIdSet)) {
      foldableIds.add(String(m.id));
    }
  }

  return {
    batchId,
    planMsg,
    synthMsg,
    workflow,
    interactions,
    missionTitle,
    summary: String(workflow.summary || '').trim(),
    nodes,
    nodesByKey,
    workerNodes,
    foldableIds,
    pendingRedline,
    isCompleted,
    doneCount,
    totalCount,
  };
}

function computeBatchElapsedMs(b) {
  if (!b || typeof b !== 'object') return 0;
  const startRaw = b.planMsg?.createdAt || b.planMsg?.updatedAt || '';
  const endRaw = b.synthMsg?.updatedAt || b.synthMsg?.createdAt || '';
  if (startRaw && endRaw) {
    const diff = Date.parse(endRaw) - Date.parse(startRaw);
    if (Number.isFinite(diff) && diff > 0) return diff;
  }
  let sum = 0;
  const stepNodes = (Array.isArray(b.nodes) ? b.nodes : []).filter((n) => n && n.kind === 'step');
  for (const n of stepNodes) {
    const ms = computeMessageElapsedMs(n.msg, n.step);
    if (ms > 0) sum += ms;
  }
  if (sum <= 0 && b.synthMsg) {
    const sMs = computeMessageElapsedMs(b.synthMsg, null);
    if (sMs > 0) sum += sMs;
  }
  return sum;
}

function computeBatchTotalTokens(b, resolveMessageUsageTokens = null) {
  if (!b || typeof b !== 'object') return 0;
  let total = 0;
  const seenIds = new Set();
  const addMsgTokens = (m) => {
    if (!m || typeof m !== 'object') return;
    const mid = m.id ? String(m.id) : '';
    if (mid && seenIds.has(mid)) return;
    if (mid) seenIds.add(mid);
    const u = extractDetailedUsage(m, resolveMessageUsageTokens);
    if (u && Number.isFinite(u.totalTokens) && u.totalTokens > 0) {
      total += u.totalTokens;
    }
  };
  const stepNodes = (Array.isArray(b.nodes) ? b.nodes : []).filter((n) => n && n.kind === 'step');
  for (const n of stepNodes) {
    if (Array.isArray(n.msgs) && n.msgs.length > 0) {
      for (const m of n.msgs) addMsgTokens(m);
    } else if (n.msg) {
      addMsgTokens(n.msg);
    }
  }
  if (b.synthMsg) {
    addMsgTokens(b.synthMsg);
  }
  return total;
}

function buildBatchSnapshot(b, isEarlier, resolveMessageUsageTokens = null) {
  const digest = b.digest || buildRollingChiefDigest(b);
  const interactions = Array.isArray(b.interactions)
    ? b.interactions
    : Array.isArray(b.workflow?.interactions)
      ? b.workflow.interactions
      : [];
  return {
    batchId: b.batchId,
    missionTitle: b.missionTitle,
    planMsgId: b.planMsg?.id ? String(b.planMsg.id) : '',
    synthMsgId: b.synthMsg?.id ? String(b.synthMsg.id) : '',
    planMsg: b.planMsg,
    synthMsg: b.synthMsg,
    workflow: b.workflow,
    interactions,
    digest,
    nodes: b.nodes,
    workerNodes: b.workerNodes,
    doneCount: b.doneCount,
    totalCount: b.totalCount,
    isCompleted: b.isCompleted,
    pendingRedline: b.pendingRedline,
    elapsedMs: computeBatchElapsedMs(b),
    totalTokens: computeBatchTotalTokens(b, resolveMessageUsageTokens),
    keyPrefix: isEarlier ? `${b.batchId}::` : '',
  };
}

function isLiveDividerMessage(m) {
  if (!m || typeof m !== 'object') return false;
  const st = String(m.senderType || '').trim().toLowerCase();
  const ty = String(m.type || '').trim().toLowerCase();
  return st === 'divider' || st === 'topic_divider' || ty === 'topic_divider';
}

function isLiveRunningStatus(rawStatus) {
  const st = String(rawStatus || '').trim().toLowerCase();
  return st === 'running' || st === 'queued';
}

function isLiveFailedStatus(rawStatus) {
  const st = String(rawStatus || '').trim().toLowerCase();
  return st === 'failed' || st === 'error' || st === 'cancelled' || st === 'expired';
}

const LIVE_GENERIC_SECTION_HEADINGS = new Set([
  '结论',
  '总结',
  '概要',
  '摘要',
  '说明',
  '当前画面',
  '当前状态',
  '下一步',
  '待确认',
  '需要你确认',
  '建议方案',
  '候选项目',
  '已执行',
  '需要注意',
  '风险',
  '补充说明',
  '本次补充核验',
  '核查结论',
  '排查结论',
  '分析结论',
  '核心结论',
  '最终结论',
  '执行摘要',
  '执行结果',
  '检查结果',
  '现状',
  '背景',
  '概述',
  '综述',
  '注意事项',
  '风险提示',
  '后续建议',
  '下一步建议',
]);

const LIVE_EN_PROCESS_NARRATION_RE =
  /^(?:authorized\b|focus\s+is\s+on\b|let(?:'s|\s+me)\b|i(?:'ll|'m|\s+will|\s+am|\s+need\s+to|\s+should|\s+want\s+to)\b|we(?:'re|'ll|\s+are|\s+will)\b|checking\b|looking\b|trying\b|now\s+|next\s+|then\s+|first\s+|okay\b|ok\b|sure\b|alright\b|great\b|inspecting\b|reading\b|running\b|verifying\b|updating\b|editing\b|searching\b|finding\b|reviewing\b|analyzing\b|starting\b|continuing\b|retrying\b|this\s+is\s+a\s+retry\b|back(?:ing)?\s+up\b)/i;

function isGenericSectionHeading(line) {
  const raw = String(line ?? '').trim();
  if (!raw) return false;
  const cleaned = raw
    .replace(/^\s*#{1,6}\s*/, '')
    .replace(
      /^\s*(?:[-*+•·>]|\d{1,2}\s*[.、)）]|[一二三四五六七八九十]+\s*[.、)）]|[(（]\s*\d{1,2}\s*[)）])\s*/,
      ''
    )
    .replace(/[`*_~[\]()（）【】「」『』<>《》"'“”‘’]/g, '')
    .replace(
      /^[\s:：;；,，.。!！?？—–\-·•✦●✓⚠◆▪■▸►]+|[\s:：;；,，.。!！?？—–\-·•✦●✓⚠◆▪■▸►]+$/g,
      ''
    )
    .replace(/\s+/g, '');
  if (!cleaned) return false;
  return LIVE_GENERIC_SECTION_HEADINGS.has(cleaned);
}

function isMostlyEnglishProcessNarration(line) {
  const clean = String(line ?? '').trim();
  if (!clean) return false;
  if (/[\u4e00-\u9fff]/.test(clean)) return false;
  return LIVE_EN_PROCESS_NARRATION_RE.test(clean) || PURE_EN_PROGRESS_RE.test(clean);
}

function extractCleanUserTopic(rawPrompt, maxLen = 22) {
  let text = String(rawPrompt ?? '').replace(/\r\n/g, ' ').trim();
  if (!text) return '';
  for (let i = 0; i < 6; i += 1) {
    const next = text
      .replace(/^[\s;；,，:：.。、\-—–~·•]+/, '')
      .replace(/^@[^\s;；,，:：.。、!?！？]+/, '')
      .trim();
    if (next === text) break;
    text = next;
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const safeMax = Math.max(4, Number(maxLen) || 22);
  if (text.length <= safeMax) return text;
  return `${text.slice(0, safeMax - 1).trimEnd()}…`;
}

function cleanLiveMarkdownLine(rawLine) {
  const s = String(rawLine ?? '').trim();
  if (!s) return '';
  return s
    .replace(/^\s*>\s*/, '')
    .replace(/^\s*[-*+•·]\s+\[[ xX]\]\s*/, '')
    .replace(/^\s*[-*+•·]\s+/, '')
    .replace(/!\[([^\]]*)\]\([^)\n]+\)/g, '$1')
    .replace(/\[`([^`\n]{1,160})`\]\([^)\n]+\)/g, '$1')
    .replace(/\[([^\]\n]{1,160})\]\([^)\n]+\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLiveTurnConclusion(rawContent, maxLen = 72) {
  let raw = String(rawContent ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw || isRunningPlaceholderContent(raw)) return '';
  raw = raw
    .replace(/\[\[[\s\S]*?\]\]/g, '\n')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/~~~[\s\S]*?~~~/g, '\n')
    .replace(/```[a-zA-Z0-9_-]*[\s\S]*$/g, '\n');

  const safeMax = Math.max(8, Number(maxLen) || 72);
  const clipText = (t) => (t.length <= safeMax ? t : `${t.slice(0, safeMax - 1).trimEnd()}…`);

  const lines = raw.split('\n');
  let firstChineseTableFallback = '';
  let firstNonChineseFallback = '';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Skip Markdown heading-only lines (`^#{1,6}\s+...`)
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    // Skip table separator rows and horizontal rules
    if (
      /^\|[\s:-]+\|/.test(trimmed) ||
      /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed) ||
      /^(?:[-*_]\s*){3,}$/.test(trimmed)
    ) {
      continue;
    }
    if (isGenericSectionHeading(trimmed)) continue;
    // Skip bare bracketed AI prompt section tags (`【系统指令】`, `【任务目标】`, `[dispatch]`, etc.)
    if (/^(?:\[[a-z0-9_\-\s]{1,24}\]|【[^】]{1,16}】)\s*[:：]?$/i.test(trimmed)) continue;

    // Defer markdown table rows so real Chinese prose always wins
    const isTableRow = /^\|.+\|$/.test(trimmed) || (trimmed.match(/\|/g) || []).length >= 2;
    let clean = cleanLiveMarkdownLine(trimmed);
    if (!clean) continue;
    if (/^[\s|—–\-_:;；,，.。·•]+$/.test(clean)) continue;
    if (isGenericSectionHeading(clean)) continue;

    if (isTableRow) {
      const cells = clean
        .split('|')
        .map((c) => c.trim())
        .filter((c) => c && !/^:?-+:?$/.test(c));
      const flat = cells.join(' · ').trim();
      if (flat && /[\u4e00-\u9fff]/.test(flat) && !firstChineseTableFallback) {
        firstChineseTableFallback = flat;
      }
      continue;
    }

    if (/[\u4e00-\u9fff]/.test(clean)) {
      if (LIVE_EN_PROCESS_NARRATION_RE.test(clean) || PURE_EN_PROGRESS_RE.test(clean)) {
        const zhIdx = clean.search(/[\u4e00-\u9fff]/);
        if (zhIdx > 0) {
          const after = clean.slice(zhIdx).trim();
          if (after && !isGenericSectionHeading(after)) {
            clean = after;
          }
        }
      }
      if (!isGenericSectionHeading(clean)) {
        return clipText(clean);
      }
      continue;
    }

    if (isMostlyEnglishProcessNarration(clean)) continue;
    if (!firstNonChineseFallback) {
      firstNonChineseFallback = clean;
    }
  }

  if (firstChineseTableFallback) return clipText(firstChineseTableFallback);
  return firstNonChineseFallback ? clipText(firstNonChineseFallback) : '';
}

function buildLiveChannelCollabMission({
  activeMessages = [],
  allMsgsById = new Map(),
  roles = [],
  contextStats = null,
  resolveMessageUsageTokens = null,
  actedInteractiveMsgIds = null,
  lastDividerMsg = null,
  batchBySynthMsgId = new Map(),
  allNodesByMsgId = new Map(),
  allNodesByKey = new Map(),
  allowSingleRole = false,
  pinnedMsgId = '',
  selectedRoleId = '',
  activeSubagentId = '',
  subagents = [],
} = {}) {
  const LIVE_SCAN_WINDOW = 60;
  const pinnedId = String(pinnedMsgId || '').trim();
  const baseWindow = activeMessages.slice(-LIVE_SCAN_WINDOW);
  let recentWindow = baseWindow;
  if (pinnedId) {
    const inBaseWindow = baseWindow.some((m) => m && String(m.id || '').trim() === pinnedId);
    if (!inBaseWindow) {
      const pinnedMsg =
        activeMessages.find((m) => m && String(m.id || '').trim() === pinnedId) ||
        (allMsgsById instanceof Map && allMsgsById.has(pinnedId) ? allMsgsById.get(pinnedId) : null);
      if (pinnedMsg && typeof pinnedMsg === 'object') {
        recentWindow = [pinnedMsg, ...baseWindow];
      }
    }
  }
  if (recentWindow.length === 0) return null;

  const activeIndexByMsg = new Map();
  for (let i = 0; i < activeMessages.length; i += 1) {
    if (activeMessages[i]) activeIndexByMsg.set(activeMessages[i], i);
  }

  const meaningfulAgentMsgs = [];
  for (const m of recentWindow) {
    if (!m || typeof m !== 'object') continue;
    if (m.senderType !== 'agent') continue;
    if (
      m.isSystem ||
      m.meta?.isSystemNotice ||
      m.meta?.systemOnly ||
      m.meta?.systemNoise ||
      m.meta?.ephemeralNotice ||
      m.meta?.isErrorNotice ||
      String(m.routeMode || '').trim().toLowerCase() === 'system'
    ) {
      continue;
    }
    const roleId = String(m.roleId || m.senderId || '').trim();
    if (!roleId || roleId.toLowerCase() === 'system') continue;

    const isRunning = isLiveRunningStatus(m.status);
    const isFailed = isLiveFailedStatus(m.status);
    const isWaitingApproval = isPendingDshApprovalMsg(m) || Boolean(getUnresolvedPendingApproval(m));
    const hasSubstance = Boolean(
      String(m.content || '').trim() ||
        String(m.thinkingText || m.meta?.liveThought || '').trim() ||
        (Array.isArray(m.traces) && m.traces.length > 0) ||
        (Array.isArray(m.meta?.uiBlocks) && m.meta.uiBlocks.length > 0) ||
        (Array.isArray(m.uiBlocks) && m.uiBlocks.length > 0) ||
        Boolean(m.approval)
    );
    if (!isRunning && !isFailed && !isWaitingApproval && !hasSubstance) continue;
    meaningfulAgentMsgs.push(m);
  }

  if (meaningfulAgentMsgs.length === 0) return null;

  const runningAgentMsgs = meaningfulAgentMsgs.filter((m) => isLiveRunningStatus(m.status));
  const distinctRoleIds = new Set(
    meaningfulAgentMsgs.map((m) => String(m.roleId || m.senderId || '').trim()).filter(Boolean)
  );

  const hasActiveSubagents =
    Array.isArray(subagents) && subagents.some((s) => s && typeof s === 'object' && !s.archived);
  const explicitSingleRoleTrigger = Boolean(
    allowSingleRole ||
      pinnedId ||
      String(selectedRoleId || '').trim() ||
      String(activeSubagentId || '').trim() ||
      hasActiveSubagents
  );
  const hasSingleRoleRichActivity =
    explicitSingleRoleTrigger ||
    meaningfulAgentMsgs.some((m) => {
      if (String(m.thinkingText || m.meta?.liveThought || '').trim().length > 0) return true;
      if (Array.isArray(m.traces) && m.traces.length > 0) return true;
      if (isPendingDshApprovalMsg(m) || Boolean(getUnresolvedPendingApproval(m))) return true;
      if ((Array.isArray(m.meta?.uiBlocks) && m.meta.uiBlocks.length > 0) || (Array.isArray(m.uiBlocks) && m.uiBlocks.length > 0)) {
        return true;
      }
      if (
        (Array.isArray(m.meta?.subagents) && m.meta.subagents.length > 0) ||
        (Array.isArray(m.meta?.spawnedSubagents) && m.meta.spawnedSubagents.length > 0) ||
        Boolean(m.meta?.subagentId)
      ) {
        return true;
      }
      const trimmedContent = String(m.content || '').trim();
      if (trimmedContent.length >= 160 && !isRunningPlaceholderContent(trimmedContent)) return true;
      return false;
    });

  // Trigger for concurrent multi-agent execution, multi-role collaboration, OR rich/explicit single-role inspection
  if (runningAgentMsgs.length < 2 && distinctRoleIds.size < 2 && !hasSingleRoleRichActivity) {
    return null;
  }

  const MAX_LIVE_NODES = 24;
  let selectedMsgs = meaningfulAgentMsgs;
  if (meaningfulAgentMsgs.length > MAX_LIVE_NODES) {
    const pickedIndices = new Set();

    // 0. Always guarantee pinnedMsgId is preserved for historical "右侧查看 →" jump
    if (pinnedId) {
      const pinnedIdx = meaningfulAgentMsgs.findIndex((m) => m && String(m.id || '').trim() === pinnedId);
      if (pinnedIdx >= 0) {
        pickedIndices.add(pinnedIdx);
      }
    }

    // 1. Prioritize all currently running / queued / waiting_approval turns (latest up to cap)
    for (let i = meaningfulAgentMsgs.length - 1; i >= 0 && pickedIndices.size < MAX_LIVE_NODES; i -= 1) {
      if (
        isLiveRunningStatus(meaningfulAgentMsgs[i].status) ||
        isPendingDshApprovalMsg(meaningfulAgentMsgs[i]) ||
        Boolean(getUnresolvedPendingApproval(meaningfulAgentMsgs[i]))
      ) {
        pickedIndices.add(i);
      }
    }

    // 2. Ensure every participating role in the window has at least its latest turn
    const coveredRoles = new Set();
    for (const idx of pickedIndices) {
      const rid = String(meaningfulAgentMsgs[idx].roleId || meaningfulAgentMsgs[idx].senderId || '').trim();
      if (rid) coveredRoles.add(rid);
    }
    for (let i = meaningfulAgentMsgs.length - 1; i >= 0 && pickedIndices.size < MAX_LIVE_NODES; i -= 1) {
      if (pickedIndices.has(i)) continue;
      const rid = String(meaningfulAgentMsgs[i].roleId || meaningfulAgentMsgs[i].senderId || '').trim();
      if (rid && !coveredRoles.has(rid)) {
        coveredRoles.add(rid);
        pickedIndices.add(i);
      }
    }

    // 3. Fill remaining slots with the most recent turns
    for (let i = meaningfulAgentMsgs.length - 1; i >= 0 && pickedIndices.size < MAX_LIVE_NODES; i -= 1) {
      pickedIndices.add(i);
    }

    selectedMsgs = [...pickedIndices]
      .sort((a, b) => a - b)
      .map((i) => meaningfulAgentMsgs[i]);
  }

  const findTriggerContext = (msg) => {
    const directRefId = String(
      msg.replyToMsgId ||
        msg.replyToId ||
        msg.meta?.triggerMessageId ||
        msg.meta?.triggerMsgId ||
        msg.meta?.replyToMsgId ||
        ''
    ).trim();
    let triggerUserMsg = null;
    let replyToAgentMsgId = '';

    if (directRefId && allMsgsById.has(directRefId)) {
      const refMsg = allMsgsById.get(directRefId);
      if (refMsg?.senderType === 'user') {
        triggerUserMsg = refMsg;
      } else if (refMsg?.senderType === 'agent') {
        replyToAgentMsgId = directRefId;
      }
    }

    if (!triggerUserMsg) {
      const pos = activeIndexByMsg.has(msg) ? activeIndexByMsg.get(msg) : activeMessages.lastIndexOf(msg);
      for (let i = pos - 1; i >= 0; i -= 1) {
        const cand = activeMessages[i];
        if (cand && cand.senderType === 'user' && String(cand.content || '').trim()) {
          triggerUserMsg = cand;
          break;
        }
      }
    }

    return {
      triggerUserMsg,
      userPrompt: String(triggerUserMsg?.content || '').trim(),
      replyToAgentMsgId,
    };
  };

  const usedKeys = new Set();
  const nodes = selectedMsgs.map((msg, idx) => {
    const rawRoleId = String(msg.roleId || msg.senderId || '').trim();
    const roleInfo = resolveRoleInfo(rawRoleId, roles, msg.senderName || '');
    const avatarUrl = String(roleInfo.roleObj?.avatarUrl || roleInfo.roleObj?.avatar || msg.avatarUrl || '').trim();
    const { userPrompt, replyToAgentMsgId } = findTriggerContext(msg);

    const baseKey = msg.id ? `live_${String(msg.id)}` : `${roleInfo.roleId}_${idx}`;
    const key = usedKeys.has(baseKey) ? `${baseKey}_${idx}` : baseKey;
    usedKeys.add(key);

    const isRunning = isLiveRunningStatus(msg.status);
    const isFailed = isLiveFailedStatus(msg.status);
    const isDshPending = isPendingDshApprovalMsg(msg);
    const nodePending = getUnresolvedPendingApproval(msg);
    let status = nodePending || isDshPending ? 'alert' : isRunning ? 'running' : isFailed ? 'failed' : 'done';
    let hasPendingInteraction = false;
    if (status === 'done' && hasUnresolvedUserInteraction(msg, activeMessages, actedInteractiveMsgIds, { isChannel: true, roles })) {
      status = 'alert';
      hasPendingInteraction = true;
    }

    const rawFailureDiagnosis =
      status === 'failed'
        ? { ...diagnoseMissionNodeFailure({ msg, status: 'failed' }), retryable: false }
        : null;
    const failureDiagnosis = rawFailureDiagnosis
      ? {
          ...rawFailureDiagnosis,
          summary: formatFailureSummaryForDisplay(rawFailureDiagnosis, { allowRetry: false }),
        }
      : null;

    const thinkingText = String(msg.thinkingText || msg.meta?.liveThought || '').trim();
    const traces = Array.isArray(msg.traces) ? msg.traces : [];
    const toolCount = countNodeToolCalls({ msg, status });
    const modelUsed = String(msg.meta?.modelUsed || msg.model || '').trim();
    const elapsedMs = computeMessageElapsedMs(msg, null);
    const usage = extractDetailedUsage(msg, resolveMessageUsageTokens);
    const usageTokens = usage.totalTokens;
    const routeMode = String(msg.routeMode || '').trim();

    const explicitTitleRaw = trimCleanDisplaySnippet(msg.meta?.stepTitle || msg.meta?.taskTitle || '', 24);
    const explicitTitle =
      explicitTitleRaw &&
      !isGenericSectionHeading(explicitTitleRaw) &&
      !isMostlyEnglishProcessNarration(explicitTitleRaw)
        ? explicitTitleRaw
        : '';
    const cleanPrompt = extractCleanUserTopic(userPrompt, 24);
    const conclusionSnippet = !isRunningPlaceholderContent(msg.content)
      ? extractLiveTurnConclusion(msg.content, 88)
      : '';
    const chineseConclusionTitle =
      conclusionSnippet && /[\u4e00-\u9fff]/.test(conclusionSnippet)
        ? conclusionSnippet.length <= 24
          ? conclusionSnippet
          : `${conclusionSnippet.slice(0, 23).trimEnd()}…`
        : '';
    const rawRunningTrace24 = status === 'running' ? extractLiveTraceSnippet(msg, 24) : '';
    const cleanRunningTrace24 =
      rawRunningTrace24 && !isMostlyEnglishProcessNarration(rawRunningTrace24) ? rawRunningTrace24 : '';

    let title = explicitTitle;
    if (!title) {
      if (status === 'running') {
        title = cleanPrompt || cleanRunningTrace24 || `${roleInfo.roleName}协作处理`;
      } else if (status === 'failed') {
        title = cleanPrompt || failureDiagnosis?.label || `${roleInfo.roleName}执行异常`;
      } else {
        title = chineseConclusionTitle || cleanPrompt || `${roleInfo.roleName}协作回复`;
      }
    }

    let liveText = '';
    let summary = '';
    if (status === 'running') {
      const trace28 = extractLiveTraceSnippet(msg, 28);
      const trace64 = extractLiveTraceSnippet(msg, 64);
      liveText = trace28 && !isMostlyEnglishProcessNarration(trace28) ? trace28 : '正在执行…';
      summary = trace64 && !isMostlyEnglishProcessNarration(trace64) ? trace64 : liveText;
    } else if (status === 'alert') {
      liveText = hasPendingInteraction
        ? '等待你交互确认'
        : isDshPending && !nodePending
          ? trimCleanDisplaySnippet(msg.approval?.desc || msg.approval?.summary || '等待你的审批', 32) || '等待你的审批'
          : trimCleanDisplaySnippet(nodePending?.risk || '等待你的确认', 32) || '等待你的确认';
      summary = hasPendingInteraction ? conclusionSnippet || liveText : liveText;
    } else if (status === 'failed') {
      liveText = failureDiagnosis?.shortBadge || trimSnippet(failureDiagnosis?.summary || '', 32) || '执行失败';
      summary = failureDiagnosis?.summary || '执行失败';
    } else {
      const doneFallback =
        toolCount > 0
          ? `已完成 · 调用 ${toolCount} 次工具`
          : cleanPrompt
            ? `已回复「${cleanPrompt}」`
            : '已完成';
      summary = conclusionSnippet || doneFallback;
      liveText = conclusionSnippet
        ? conclusionSnippet.length <= 36
          ? conclusionSnippet
          : `${conclusionSnippet.slice(0, 35).trimEnd()}…`
        : doneFallback;
    }

    const syntheticStep = {
      stepId: key,
      stepIndex: idx,
      title,
      roles: [roleInfo.roleId],
      goal: trimSnippet(userPrompt, 180) || title,
      status: status === 'running' ? 'in_progress' : status,
    };

    return {
      key,
      kind: 'step',
      stepId: key,
      stepIndex: idx,
      roleId: roleInfo.roleId,
      roleName: roleInfo.roleName,
      roleObj: roleInfo.roleObj,
      avatarUrl,
      title,
      status,
      hasPendingInteraction,
      dependsOn: [],
      dependsOnLabels: [],
      upstreamSummaries: [],
      step: syntheticStep,
      msgId: msg.id ? String(msg.id) : '',
      msg,
      message: msg,
      msgs: [msg],
      messages: [msg],
      failedMsgs: [],
      prompt: userPrompt,
      userPrompt,
      summary,
      handoffSummary: status === 'done' ? summary : '',
      liveText,
      thinkingText,
      traces,
      toolCount,
      modelUsed,
      elapsedMs,
      usageTokens,
      routeMode,
      failureDiagnosis,
      _replyToAgentMsgId: replyToAgentMsgId,
    };
  });

  // Build collaboration edges (`dependsOn` + `interactions`)
  const nodeByKey = new Map(nodes.map((n) => [n.key, n]));
  const nodeByMsgId = new Map();
  for (const n of nodes) {
    if (n.msgId) nodeByMsgId.set(n.msgId, n);
  }

  const interactions = [];
  const resolveEdgeMeta = (fromNode, toNode) => {
    if (fromNode.roleId === 'chief' && toNode.roleId !== 'chief') {
      return { type: 'dispatch', label: '分派' };
    }
    if (fromNode.roleId !== 'chief' && toNode.roleId === 'chief') {
      return { type: 'handoff', label: '交接' };
    }
    if (fromNode.roleId === toNode.roleId) {
      return { type: 'handoff', label: '续推' };
    }
    return { type: 'handoff', label: '接力' };
  };

  let lastSettledNode = null;
  for (let i = 0; i < nodes.length; i += 1) {
    const cur = nodes[i];
    if (i === 0) {
      if (cur.status !== 'running') lastSettledNode = cur;
      continue;
    }

    const prev = nodes[i - 1];
    const inConcurrentRunningWave = cur.status === 'running' && prev.status === 'running';

    let parentNode = null;
    if (inConcurrentRunningWave) {
      // Parallel peer branch: attach to the same preceding settled node (or leave as parallel root)
      parentNode = lastSettledNode;
    } else if (cur._replyToAgentMsgId && nodeByMsgId.has(cur._replyToAgentMsgId)) {
      const candidate = nodeByMsgId.get(cur._replyToAgentMsgId);
      if (candidate && candidate !== cur && nodes.indexOf(candidate) < i) {
        parentNode = candidate;
      }
    } else {
      parentNode = prev;
    }

    if (parentNode) {
      cur.dependsOn = [parentNode.key];
      const { type, label } = resolveEdgeMeta(parentNode, cur);
      interactions.push({
        fromStepId: parentNode.key,
        toStepId: cur.key,
        fromRoleId: parentNode.roleId,
        toRoleId: cur.roleId,
        type,
        label,
      });
    }

    if (cur.status !== 'running') {
      lastSettledNode = cur;
    }
  }

  // If all nodes are parallel roots (e.g. 2 concurrent running agents with no prior settled turn),
  // connect them with a same-column collaboration interaction edge while preserving parallel root layout.
  if (interactions.length === 0 && nodes.length >= 2) {
    const chiefIdx = nodes.findIndex((n) => n.roleId === 'chief');
    const anchor = chiefIdx >= 0 ? nodes[chiefIdx] : nodes[0];
    for (const peer of nodes) {
      if (peer === anchor) continue;
      interactions.push({
        fromStepId: anchor.key,
        toStepId: peer.key,
        fromRoleId: anchor.roleId,
        toRoleId: peer.roleId,
        type: anchor.roleId === 'chief' && peer.roleId !== 'chief' ? 'dispatch' : 'handoff',
        label: '并行协同',
      });
    }
  }

  // Populate dependsOnLabels & upstreamSummaries from resolved parents
  for (const n of nodes) {
    delete n._replyToAgentMsgId;
    const labels = [];
    const upstreams = [];
    for (const pk of n.dependsOn) {
      const pNode = nodeByKey.get(pk);
      if (!pNode) continue;
      if (!labels.includes(pNode.roleName)) labels.push(pNode.roleName);
      if (pNode.summary) {
        upstreams.push({
          stepId: pNode.stepId,
          roleId: pNode.roleId,
          roleName: pNode.roleName,
          stepTitle: pNode.title,
          summary: pNode.summary,
        });
      }
    }
    n.dependsOnLabels = labels;
    n.upstreamSummaries = upstreams;
  }

  const runningCount = nodes.filter((n) => n.status === 'running').length;
  const doneCount = nodes.filter((n) => n.status === 'done').length;
  const failedCount = nodes.filter((n) => n.status === 'failed' || n.status === 'blocked').length;
  const totalCount = nodes.length;
  const hasRunning = runningCount > 0;
  const phase = hasRunning ? 'running' : failedCount > 0 ? 'failed' : 'done';

  let pendingRedline = null;
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const pa = getUnresolvedPendingApproval(nodes[i].msg);
    if (pa) {
      pendingRedline = {
        msgId: pa.msgId,
        batchId: '',
        risk: pa.risk,
        reason: pa.reason,
      };
      break;
    }
  }

  const isDone = !hasRunning && failedCount === 0 && totalCount > 0;
  const isCompleted = Boolean(isDone && !pendingRedline);

  const anchorId = String(lastDividerMsg?.id || activeMessages[0]?.id || 'channel').trim();
  const batchId = `live-collab:${anchorId}`;
  if (pendingRedline) pendingRedline.batchId = batchId;

  const roleCount = distinctRoleIds.size;
  const missionTitle =
    roleCount >= 2
      ? `频道多角色协同（${roleCount} 角色）`
      : runningCount >= 2
        ? `频道并发协同（${runningCount} 路）`
        : `${nodes[0]?.roleName || '角色'} · 协作详情`;

  const latestMsg = selectedMsgs[selectedMsgs.length - 1] || null;
  const workflow = {
    batchId,
    missionTitle,
    summary: '',
    status: hasRunning ? 'in_progress' : failedCount > 0 ? 'failed' : 'completed',
    steps: nodes.map((n) => n.step),
    interactions,
    updatedAt: latestMsg?.updatedAt || latestMsg?.createdAt || '',
  };

  const nodesByKey = Object.create(null);
  for (const n of nodes) {
    n._batchNodes = nodes;
    n._batchKeyPrefix = '';
    n._batchId = batchId;
    nodesByKey[n.key] = n;
    allNodesByKey.set(n.key, n);
    allNodesByKey.set(`${batchId}::${n.key}`, n);
    if (n.msgId) {
      allNodesByMsgId.set(n.msgId, n);
    }
  }

  const workerNodes = nodes.map((n) => ({
    key: n.key,
    msgId: n.msgId,
    roleId: n.roleId,
    roleName: n.roleName,
    title: n.title,
    status: n.status,
    interactionKind: '',
    node: n,
  }));

  // CRITICAL: NEVER fold regular channel messages on the left chat stream!
  const liveFoldedBatchMsgIds = new Set();

  const mission = {
    isChannelLiveCollab: true,
    batchId,
    title: missionTitle,
    missionTitle,
    summary: '',
    phase,
    hasRunning,
    isDone,
    isCompleted,
    runningCount,
    doneCount,
    failedCount,
    totalCount,
    planMsg: null,
    synthMsg: null,
    workflow,
    interactions,
    nodes,
    nodesByKey,
    workerNodes,
    foldedBatchMsgIds: liveFoldedBatchMsgIds,
    batchBySynthMsgId,
    allNodesByMsgId,
    allNodesByKey,
    allMsgsById,
    msgById: allMsgsById,
    pendingRedline,
    roles: Array.isArray(roles) ? roles : [],
    contextStats: contextStats && typeof contextStats === 'object' ? contextStats : null,
  };

  mission.digest = buildRollingChiefDigest(mission);

  const featuredBatch = buildBatchSnapshot(
    {
      batchId,
      missionTitle,
      planMsg: null,
      synthMsg: null,
      workflow,
      interactions,
      digest: mission.digest,
      nodes,
      workerNodes,
      doneCount,
      totalCount,
      isCompleted,
      pendingRedline,
    },
    false,
    resolveMessageUsageTokens
  );
  mission.featuredBatch = featuredBatch;
  mission.batches = [featuredBatch];

  const nodeSig = nodes
    .map((n) => {
      const m = n.msg;
      const msgSig = m
        ? `${m.id || ''}:${m.status || ''}:${Array.isArray(m.traces) ? m.traces.length : 0}:${String(m.content || '').length}:${String(m.meta?.liveThought || '').length}`
        : '';
      return `${n.key}|${n.status}|${n.hasPendingInteraction ? 'pi' : ''}|${n.liveText}|${msgSig}`;
    })
    .join(';');
  const ctxSig = mission.contextStats
    ? `${Number(mission.contextStats.usedTokens || 0)}/${Number(mission.contextStats.budgetTokens || 0)}`
    : '';
  const interSig = interactions
    .map((it) => `${it?.fromStepId || ''}->${it?.toStepId || ''}:${it?.type || ''}`)
    .join(',');

  mission.signature = [
    'live-collab',
    batchId,
    phase,
    `${doneCount}/${totalCount}`,
    `r${runningCount}/f${failedCount}`,
    mission.digest.tone,
    mission.digest.stageLabel,
    mission.digest.text,
    ctxSig,
    interSig,
    nodeSig,
  ].join('||');

  return mission;
}

/**
 * 1. Extract the active post-divider Chief Mission and folding metadata.
 */
export function extractActiveChiefMission(messages = [], roles = [], contextStats = null, opts = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const resolveMessageUsageTokens =
    typeof opts?.resolveMessageUsageTokens === 'function' ? opts.resolveMessageUsageTokens : null;
  const actedInteractiveMsgIds = opts?.actedInteractiveMsgIds || null;

  let lastDividerIdx = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (isLiveDividerMessage(list[i])) {
      lastDividerIdx = i;
      break;
    }
  }
  const activeMessages = lastDividerIdx >= 0 ? list.slice(lastDividerIdx + 1) : list.slice();
  const preDividerMessages = lastDividerIdx >= 0 ? list.slice(0, lastDividerIdx) : [];
  const lastDividerMsg = lastDividerIdx >= 0 ? list[lastDividerIdx] : null;

  const planMessages = activeMessages.filter(isPlanMessage);
  const preDividerPlanMessages = preDividerMessages.filter(isPlanMessage);

  const foldedBatchMsgIds = new Set();
  const batchBySynthMsgId = new Map();
  const allNodesByMsgId = new Map();
  const allNodesByKey = new Map();
  const allMsgsById = new Map();
  for (const m of list) {
    if (m && m.id) {
      allMsgsById.set(String(m.id), m);
    }
  }

  function registerNodes(batchModel, prefixKeys = false) {
    const batchNodes = Array.isArray(batchModel.nodes) ? batchModel.nodes : [];
    const batchKeyPrefix = prefixKeys ? `${batchModel.batchId}::` : '';
    for (const node of batchNodes) {
      node._batchNodes = batchNodes;
      node._batchKeyPrefix = batchKeyPrefix;
      node._batchId = batchModel.batchId;
      if (!prefixKeys) {
        allNodesByKey.set(node.key, node);
        allNodesByKey.set(`${batchModel.batchId}::${node.key}`, node);
      } else {
        allNodesByKey.set(`${batchModel.batchId}::${node.key}`, node);
      }
      for (const m of node.msgs) {
        if (m && m.id) {
          allNodesByMsgId.set(String(m.id), node);
          allMsgsById.set(String(m.id), m);
        }
      }
      if (Array.isArray(node.failedMsgs)) {
        for (const fm of node.failedMsgs) {
          if (fm && fm.id) {
            const fid = String(fm.id);
            if (!allNodesByMsgId.has(fid)) {
              allNodesByMsgId.set(fid, node);
            }
            allMsgsById.set(fid, fm);
          }
        }
      }
      // Also map superseded failedWorkerMsgIds to the active step node so task-panel jumps resolve cleanly
      if (Array.isArray(node.step?.failedWorkerMsgIds)) {
        for (const failedId of node.step.failedWorkerMsgIds) {
          const fid = String(failedId || '').trim();
          if (fid && !allNodesByMsgId.has(fid)) {
            allNodesByMsgId.set(fid, node);
          }
        }
      }
    }
  }

  // Also scan earlier pre-/clear batches so expanded history retains drill-down details (and Inline Run Strips when synth exists)
  for (let i = 0; i < preDividerPlanMessages.length; i += 1) {
    const prePlan = preDividerPlanMessages[i];
    const preBatch = buildBatchModel(prePlan, preDividerMessages, roles);
    preBatch.digest = buildRollingChiefDigest(preBatch);
    registerNodes(preBatch, true);
    if (preBatch.synthMsg?.id) {
      if (String(preBatch.synthMsg.status || '').toLowerCase() === 'completed') {
        for (const id of preBatch.foldableIds) {
          foldedBatchMsgIds.add(id);
        }
      }
      batchBySynthMsgId.set(
        String(preBatch.synthMsg.id),
        buildBatchSnapshot(preBatch, true, resolveMessageUsageTokens)
      );
    }
  }

  if (planMessages.length === 0) {
    const liveCollabMission = buildLiveChannelCollabMission({
      activeMessages,
      allMsgsById,
      roles,
      contextStats,
      resolveMessageUsageTokens,
      actedInteractiveMsgIds,
      lastDividerMsg,
      batchBySynthMsgId,
      allNodesByMsgId,
      allNodesByKey,
      allowSingleRole: Boolean(opts?.allowSingleRole),
      pinnedMsgId: String(opts?.pinnedMsgId || opts?.selectedMsgId || '').trim(),
      selectedRoleId: String(opts?.selectedRoleId || '').trim(),
      activeSubagentId: String(opts?.activeSubagentId || '').trim(),
      subagents: Array.isArray(opts?.subagents) ? opts.subagents : [],
    });
    if (liveCollabMission) {
      return liveCollabMission;
    }
    if (allNodesByMsgId.size === 0) return null;
    const histSynthIds = [...batchBySynthMsgId.keys()].sort().join(',');
    const ctxSig = contextStats && typeof contextStats === 'object'
      ? `${Number(contextStats.usedTokens || 0)}/${Number(contextStats.budgetTokens || 0)}`
      : '';
    return {
      batchId: '',
      planMsg: null,
      synthMsg: null,
      workflow: { status: 'completed', steps: [] },
      interactions: [],
      missionTitle: '',
      summary: '',
      nodes: [],
      nodesByKey: Object.create(null),
      workerNodes: [],
      foldedBatchMsgIds,
      batchBySynthMsgId,
      allNodesByMsgId,
      allNodesByKey,
      allMsgsById,
      msgById: allMsgsById,
      pendingRedline: null,
      isCompleted: true,
      isHistoricalOnly: true,
      doneCount: 0,
      totalCount: 0,
      contextStats: contextStats && typeof contextStats === 'object' ? contextStats : null,
      digest: buildRollingChiefDigest(null),
      signature: `hist-only||${histSynthIds}||${allNodesByMsgId.size}||${ctxSig}||${foldedBatchMsgIds.size}`,
    };
  }

  const featuredPlanMsg = planMessages[planMessages.length - 1];
  const featured = buildBatchModel(featuredPlanMsg, activeMessages, roles);
  featured.digest = buildRollingChiefDigest(featured);

  for (const id of featured.foldableIds) {
    foldedBatchMsgIds.add(id);
  }

  registerNodes(featured, false);
  if (featured.synthMsg?.id) {
    batchBySynthMsgId.set(
      String(featured.synthMsg.id),
      buildBatchSnapshot(featured, false, resolveMessageUsageTokens)
    );
  }

  // Register all earlier batches for detail drill-down; fold only completed ones with completed synthesis
  for (let i = 0; i < planMessages.length - 1; i += 1) {
    const earlierPlan = planMessages[i];
    const earlier = buildBatchModel(earlierPlan, activeMessages, roles);
    earlier.digest = buildRollingChiefDigest(earlier);
    registerNodes(earlier, true);
    if (earlier.synthMsg && String(earlier.synthMsg.status || '').toLowerCase() === 'completed') {
      for (const id of earlier.foldableIds) {
        foldedBatchMsgIds.add(id);
      }
      batchBySynthMsgId.set(
        String(earlier.synthMsg.id),
        buildBatchSnapshot(earlier, true, resolveMessageUsageTokens)
      );
    }
  }

  const mission = {
    batchId: featured.batchId,
    planMsg: featured.planMsg,
    synthMsg: featured.synthMsg,
    workflow: featured.workflow,
    interactions: featured.interactions,
    missionTitle: featured.missionTitle,
    summary: featured.summary,
    nodes: featured.nodes,
    nodesByKey: featured.nodesByKey,
    workerNodes: featured.workerNodes,
    foldedBatchMsgIds,
    batchBySynthMsgId,
    allNodesByMsgId,
    allNodesByKey,
    allMsgsById,
    msgById: allMsgsById,
    pendingRedline: featured.pendingRedline,
    isCompleted: featured.isCompleted,
    doneCount: featured.doneCount,
    totalCount: featured.totalCount,
    contextStats: contextStats && typeof contextStats === 'object' ? contextStats : null,
  };

  mission.digest = featured.digest;

  // Build deterministic lightweight signature for zero-flicker DOM diffing
  const nodeSig = mission.nodes
    .map((n) => {
      const msgSig = n.msgs
        .map(
          (m) =>
            `${m.id || ''}:${m.status || ''}:${Array.isArray(m.traces) ? m.traces.length : 0}:${String(m.content || '').length}:${String(m.meta?.liveThought || '').length}`
        )
        .join(',');
      return `${n.key}|${n.status}|${n.hasPendingInteraction ? 'pi' : ''}|${n.liveText}|${msgSig}`;
    })
    .join(';');

  const ctxSig = mission.contextStats
    ? `${Number(mission.contextStats.usedTokens || 0)}/${Number(mission.contextStats.budgetTokens || 0)}`
    : '';
  const redlineSig = mission.pendingRedline
    ? `${mission.pendingRedline.msgId}:${mission.pendingRedline.risk}`
    : '';
  const synthSig = mission.synthMsg ? `${mission.synthMsg.id}:${mission.synthMsg.status}` : '';
  const interSig = mission.interactions
    .map((it) => `${it?.fromStepId || ''}->${it?.toStepId || ''}:${it?.type || ''}`)
    .join(',');

  mission.signature = [
    mission.batchId,
    String(mission.workflow.status || ''),
    mission.isCompleted ? '1' : '0',
    `${mission.doneCount}/${mission.totalCount}`,
    redlineSig,
    synthSig,
    mission.digest.tone,
    mission.digest.stageLabel,
    mission.digest.text,
    ctxSig,
    String(mission.foldedBatchMsgIds.size),
    interSig,
    nodeSig,
  ].join('||');

  return mission;
}

/**
 * 2. Compute topological column layout, coordinates, and cubic Bézier edges.
 */
export function computeDagLayout(nodes = [], interactions = [], opts = {}) {
  const effectiveOpts =
    !Array.isArray(interactions) && interactions && typeof interactions === 'object'
      ? interactions
      : opts && typeof opts === 'object'
        ? opts
        : {};
  const effectiveInteractions = Array.isArray(interactions) ? interactions : [];
  const isAsymmetric = effectiveOpts.asymmetric === true;

  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  if (list.length === 0) {
    return { columns: [], nodesByKey: Object.create(null), edges: [], viewBoxW: 0, viewBoxH: 0 };
  }

  const nodeMap = new Map(list.map((n) => [String(n.key), n]));
  const planNode = list.find((n) => n.kind === 'plan' || n.key === 'plan') || null;
  const stepNodes = list.filter((n) => n.kind !== 'plan' && n.kind !== 'synthesis' && n.key !== 'plan' && n.key !== 'synthesis');

  // Determine effective parent keys for each node
  const parentsByKey = new Map();
  const referencedSteps = new Set();

  for (const n of list) {
    const key = String(n.key);
    if (n.kind === 'plan' || key === 'plan') {
      parentsByKey.set(key, []);
      continue;
    }
    const validDeps = (Array.isArray(n.dependsOn) ? n.dependsOn : [])
      .map((d) => String(d))
      .filter((d) => d !== key && nodeMap.has(d));

    if (validDeps.length > 0) {
      parentsByKey.set(key, validDeps);
      if (n.kind !== 'synthesis' && key !== 'synthesis') {
        for (const d of validDeps) referencedSteps.add(d);
      }
    } else if (n.kind === 'synthesis' || key === 'synthesis') {
      parentsByKey.set(key, []); // filled after leaf detection
    } else {
      parentsByKey.set(key, planNode ? [String(planNode.key)] : []);
    }
  }

  // If synthesis had empty dependsOn, link from leaf step nodes (or planNode)
  for (const n of list) {
    const key = String(n.key);
    if (n.kind === 'synthesis' || key === 'synthesis') {
      const existing = parentsByKey.get(key) || [];
      if (existing.length === 0) {
        const leaves = stepNodes.filter((s) => !referencedSteps.has(String(s.key))).map((s) => String(s.key));
        parentsByKey.set(key, leaves.length > 0 ? leaves : planNode ? [String(planNode.key)] : []);
      }
    }
  }

  // Memoized topological column calculation with cycle guard
  const colByKey = new Map();
  const visiting = new Set();

  function getCol(key) {
    if (colByKey.has(key)) return colByKey.get(key);
    const n = nodeMap.get(key);
    if (!n || n.kind === 'plan' || key === 'plan') {
      colByKey.set(key, 0);
      return 0;
    }
    if (visiting.has(key)) {
      return planNode ? 1 : 0;
    }
    visiting.add(key);
    const parents = parentsByKey.get(key) || [];
    let col = planNode ? 1 : 0;
    if (parents.length > 0) {
      let maxParentCol = -1;
      for (const pk of parents) {
        const pc = getCol(pk);
        if (pc > maxParentCol) maxParentCol = pc;
      }
      col = maxParentCol + 1;
    }
    visiting.delete(key);
    colByKey.set(key, col);
    return col;
  }

  let maxNonSynthCol = 0;
  for (const n of list) {
    const key = String(n.key);
    if (n.kind === 'synthesis' || key === 'synthesis') continue;
    const c = getCol(key);
    if (c > maxNonSynthCol) maxNonSynthCol = c;
  }

  // Ensure synthesis sits in the final column (K + 1)
  for (const n of list) {
    const key = String(n.key);
    if (n.kind === 'synthesis' || key === 'synthesis') {
      const c = getCol(key);
      colByKey.set(key, Math.max(c, maxNonSynthCol + 1));
    }
  }

  // Group into dense ordered columns
  const colIndices = [...new Set([...colByKey.values()])].sort((a, b) => a - b);
  const denseColIndex = new Map(colIndices.map((c, i) => [c, i]));
  const columns = colIndices.map(() => []);
  for (const n of list) {
    const rawCol = colByKey.get(String(n.key)) ?? 0;
    const dCol = denseColIndex.get(rawCol) ?? 0;
    columns[dCol].push(n);
  }

  const COL_W = 200;
  const COL_GAP = isAsymmetric ? 18 : 48;
  const NODE_H = 88;
  const ANCHOR_W = 104;
  const ANCHOR_H = 64;
  const ROW_GAP = 16;
  const PAD_X = isAsymmetric ? 0 : 12;
  const PAD_Y = 12;

  const anchorColFlags = columns.map(
    (colNodes) =>
      Array.isArray(colNodes) &&
      colNodes.length > 0 &&
      colNodes.every((n) => n.kind === 'plan' || n.kind === 'synthesis')
  );

  const colX = [];
  const colWidth = [];
  let viewBoxW = 0;

  if (isAsymmetric) {
    const cols = columns.length;
    const anchorColCount = anchorColFlags.filter(Boolean).length;
    const workerColCount = cols - anchorColCount;
    const targetWidth = Number(effectiveOpts.targetWidth || 850);
    const workerColW =
      workerColCount > 0
        ? Math.max(
            200,
            (targetWidth - anchorColCount * ANCHOR_W - Math.max(0, cols - 1) * COL_GAP) / workerColCount
          )
        : 200;
    let curX = PAD_X;
    for (let c = 0; c < cols; c += 1) {
      const w = anchorColFlags[c] ? ANCHOR_W : workerColW;
      colX.push(curX);
      colWidth.push(w);
      curX += w + (c < cols - 1 ? COL_GAP : 0);
    }
    viewBoxW = Math.round((curX + PAD_X) * 10) / 10;
  } else {
    for (let c = 0; c < columns.length; c += 1) {
      colX.push(PAD_X + c * (COL_W + COL_GAP));
      colWidth.push(COL_W);
    }
    viewBoxW = columns.length * COL_W + Math.max(0, columns.length - 1) * COL_GAP + PAD_X * 2;
  }

  const maxRows = Math.max(1, ...columns.map((c) => c.length));
  const viewBoxH = maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP + PAD_Y * 2;

  const nodesByKey = Object.create(null);
  columns.forEach((colNodes, cIdx) => {
    const isAnchorCol = isAsymmetric && anchorColFlags[cIdx];
    const nodeH = isAnchorCol ? ANCHOR_H : NODE_H;
    const w = colWidth[cIdx];
    const colTotalH = colNodes.length * nodeH + Math.max(0, colNodes.length - 1) * ROW_GAP;
    const startY = isAnchorCol && colNodes.length === 1 ? (viewBoxH - ANCHOR_H) / 2 : (viewBoxH - colTotalH) / 2;
    colNodes.forEach((node, rIdx) => {
      const x = colX[cIdx] + w / 2;
      const y = startY + rIdx * (nodeH + ROW_GAP) + nodeH / 2;
      nodesByKey[String(node.key)] = {
        ...node,
        col: cIdx,
        row: rIdx,
        x,
        y,
        w,
        h: nodeH,
      };
    });
  });

  const round = (v) => Math.round(v * 10) / 10;
  const minDx = isAsymmetric ? 6 : 24;
  const buildEdgePath = (from, to) => {
    let x1;
    let y1;
    let x2;
    let y2;
    let cx1;
    let cy1;
    let cx2;
    let cy2;

    if (from.col < to.col) {
      x1 = from.x + from.w / 2;
      y1 = from.y;
      x2 = to.x - to.w / 2;
      y2 = to.y;
      const dx = Math.max(minDx, (x2 - x1) * 0.5);
      cx1 = x1 + dx;
      cy1 = y1;
      cx2 = x2 - dx;
      cy2 = y2;
    } else if (from.col > to.col) {
      x1 = from.x - from.w / 2;
      y1 = from.y;
      x2 = to.x + to.w / 2;
      y2 = to.y;
      const dx = Math.max(minDx, (x1 - x2) * 0.5);
      const arcOffset = y1 === y2 ? (from.col - to.col >= 2 ? -54 : -36) : 0;
      cx1 = x1 - dx;
      cy1 = Math.max(4, y1 + arcOffset);
      cx2 = x2 + dx;
      cy2 = Math.max(4, y2 + arcOffset);
    } else {
      const goingDown = from.y <= to.y;
      x1 = from.x;
      y1 = goingDown ? from.y + from.h / 2 : from.y - from.h / 2;
      x2 = to.x;
      y2 = goingDown ? to.y - to.h / 2 : to.y + to.h / 2;
      const bulgeX = Math.min(viewBoxW - 4, x1 + 28);
      cx1 = bulgeX;
      cy1 = y1;
      cx2 = bulgeX;
      cy2 = y2;
    }

    return `M ${round(x1)} ${round(y1)} C ${round(cx1)} ${round(cy1)}, ${round(cx2)} ${round(cy2)}, ${round(x2)} ${round(y2)}`;
  };

  const resolveEdgeState = (from, to) => {
    if (to.status === 'alert' || to.status === 'blocked' || to.status === 'failed') {
      return 'alert';
    }
    if (from.status === 'done' && to.status === 'done') {
      return 'done';
    }
    if ((from.status === 'done' || from.kind === 'plan' || from.key === 'plan') && to.status === 'running') {
      return 'active';
    }
    return 'idle';
  };

  const edges = [];

  for (const n of list) {
    const toKey = String(n.key);
    const to = nodesByKey[toKey];
    if (!to) continue;
    const parents = parentsByKey.get(toKey) || [];
    for (const fromKey of parents) {
      const from = nodesByKey[fromKey];
      if (!from) continue;

      const d = buildEdgePath(from, to);
      const state = resolveEdgeState(from, to);

      edges.push({ fromKey, toKey, d, state });
    }
  }

  const interList = effectiveInteractions.filter((it) => it && typeof it === 'object');
  if (interList.length > 0) {
    const keysByStepId = new Map();
    for (const n of list) {
      const sid = String(n.stepId || n.step?.stepId || '').trim();
      if (!sid) continue;
      if (!keysByStepId.has(sid)) keysByStepId.set(sid, []);
      keysByStepId.get(sid).push(String(n.key));
    }

    const resolveInteractionKeys = (stepRef, roleHint = '') => {
      const ref = String(stepRef || '').trim();
      if (!ref) return [];
      let matched = keysByStepId.has(ref) ? keysByStepId.get(ref) : nodeMap.has(ref) ? [ref] : [];
      const rh = String(roleHint || '').trim();
      if (rh && matched.length > 1) {
        const narrowed = matched.filter((k) => String(nodeMap.get(k)?.roleId || '').trim() === rh);
        if (narrowed.length > 0) matched = narrowed;
      }
      return matched;
    };

    for (const inter of interList) {
      const interType = String(inter.type || '').trim();
      if (!interType) continue;
      const interLabel = String(inter.label || '').trim();
      const fromKeys = resolveInteractionKeys(inter.fromStepId, inter.fromRoleId);
      const toKeys = resolveInteractionKeys(inter.toStepId, inter.toRoleId);

      for (const fromKey of fromKeys) {
        const from = nodesByKey[fromKey];
        if (!from) continue;
        for (const toKey of toKeys) {
          if (fromKey === toKey) continue;
          const to = nodesByKey[toKey];
          if (!to) continue;

          const existing = edges.find(
            (e) =>
              e.fromKey === fromKey &&
              e.toKey === toKey &&
              (!e.interactionType || e.interactionType === interType)
          );
          if (existing) {
            existing.interactionType = interType;
            existing.interactionLabel = interLabel;
            continue;
          }

          const duplicateInter = edges.find(
            (e) => e.fromKey === fromKey && e.toKey === toKey && e.interactionType === interType
          );
          if (duplicateInter) continue;

          edges.push({
            fromKey,
            toKey,
            d: buildEdgePath(from, to),
            state: resolveEdgeState(from, to),
            interactionType: interType,
            interactionLabel: interLabel,
          });
        }
      }
    }
  }

  return { columns, nodesByKey, edges, viewBoxW, viewBoxH };
}

function formatBlockedReasonForDigest(node) {
  const diag = node?.failureDiagnosis || diagnoseMissionNodeFailure(node);
  const metrics = [diag.durationText, diag.traceCount > 0 ? `${diag.traceCount}步` : ''].filter(Boolean).join(' · ');
  const detailParen = metrics
    ? `（${metrics}）`
    : diag.shortBadge && diag.shortBadge !== diag.label
      ? `（${diag.shortBadge}）`
      : '';
  return `${node.roleName || '协作成员'}因${diag.label}${detailParen}受阻`;
}

/**
 * 3. Build a zero-LLM rolling chief digest summarizing current mission state.
 */
export function buildRollingChiefDigest(mission) {
  if (!mission || typeof mission !== 'object') {
    return {
      stageLabel: '待命',
      text: '暂无进行中的协同任务。',
      tone: 'done',
    };
  }

  if (mission.pendingRedline) {
    const riskText = trimSnippet(
      mission.pendingRedline.risk || mission.pendingRedline.reason || '检测到需要人工审批的不可逆红线操作',
      140
    );
    return {
      stageLabel: '待你拍板确认',
      text: `流程已在红线门禁暂停：${riskText}。请确认是否放行继续，或拒绝并安全取消。`,
      tone: 'alert',
    };
  }

  const stepNodes = (Array.isArray(mission.nodes) ? mission.nodes : []).filter((n) => n.kind === 'step');
  const blockedNodes = stepNodes.filter((n) => n.status === 'blocked' || n.status === 'failed');

  if (mission.isCompleted) {
    if (blockedNodes.length > 0) {
      const reasons = blockedNodes.map(formatBlockedReasonForDigest).join('；');
      return {
        stageLabel: mission.isChannelLiveCollab ? '部分执行异常' : '部分受阻 · 已出初版验收',
        text: mission.isChannelLiveCollab
          ? `${reasons}。点击节点可查看完整上下文与错误详情。`
          : `${reasons}，可点击红框节点「↻ 重试」单独补跑并刷新验收。`,
        tone: 'warn',
      };
    }
    const roleNames = [...new Set(stepNodes.map((n) => n.roleName).filter(Boolean))];
    const who = roleNames.length > 0 ? roleNames.join('、') : '各协同角色';
    if (mission.isChannelLiveCollab) {
      return {
        stageLabel: '频道协同 · 已同步',
        text: `${who} 已完成近期多角色协同回复；点击上方任意节点可查看思考过程、工具轨迹与完整产出。`,
        tone: 'done',
      };
    }
    return {
      stageLabel: '已闭环 · 验收报告已落盘',
      text: `${who} 已完成全部分工交接，完整总验收报告已写入主对话流；点击上方任意节点可下钻查看思考过程与工具证据。`,
      tone: 'done',
    };
  }

  const synthSt = String(mission.synthMsg?.status || '').toLowerCase();
  if (mission.synthMsg && (synthSt === 'running' || synthSt === 'queued')) {
    return {
      stageLabel: '总验收汇总中',
      text: '全部前置角色已完成取证，群管家正在对齐去重并生成最终验收结论…',
      tone: 'live',
    };
  }

  const runningNodes = stepNodes.filter((n) => n.status === 'running');
  const doneWithHandoff = stepNodes.filter((n) => n.status === 'done' && n.handoffSummary);
  const latestHandoffNode = doneWithHandoff.length > 0 ? doneWithHandoff[doneWithHandoff.length - 1] : null;

  if (runningNodes.length === 0 && blockedNodes.length > 0) {
    const reasons = blockedNodes.map(formatBlockedReasonForDigest).join('；');
    return {
      stageLabel: mission.isChannelLiveCollab ? '协作异常' : '协同受阻',
      text: mission.isChannelLiveCollab
        ? `${reasons}。点击节点可查看失败诊断与上下文。`
        : `${reasons}，可点击红框节点「↻ 重试」单独补跑并刷新验收。`,
      tone: 'warn',
    };
  }

  let activeSentence = '';
  if (runningNodes.length > 1) {
    const parallelList = runningNodes.map((n) => `${n.roleName}「${n.title}」`).join('、');
    activeSentence = `${runningNodes.length} 路并行执行中：${parallelList}。`;
  } else if (runningNodes.length === 1) {
    const cur = runningNodes[0];
    const detail = cur.liveText && cur.liveText !== '正在执行…' ? `（${cur.liveText}）` : '';
    activeSentence = `${cur.roleName} 正在执行「${cur.title}」${detail}。`;
  } else {
    activeSentence = `任务编排已就绪（已完成 ${mission.doneCount || 0}/${mission.totalCount || stepNodes.length}），等待下一阶段调度。`;
  }

  const blockedHint =
    blockedNodes.length > 0
      ? ` 另外，${blockedNodes.map(formatBlockedReasonForDigest).join('；')}，可点击红框节点「↻ 重试」补跑。`
      : '';
  const handoffSentence = latestHandoffNode
    ? ` 最新交接（${latestHandoffNode.roleName}）：${trimCleanDisplaySnippet(latestHandoffNode.handoffSummary, 140) || trimSnippet(latestHandoffNode.handoffSummary, 140)}`
    : '';

  return {
    stageLabel: runningNodes.length > 1 ? `并行协同中 · ${runningNodes.length} 路` : '协同执行中',
    text: `${activeSentence}${blockedHint}${handoffSentence}`.trim(),
    tone: 'live',
  };
}

function countNodeToolCalls(node) {
  const msg =
    node?.msg || (Array.isArray(node?.msgs) && node.msgs.length > 0 ? node.msgs[node.msgs.length - 1] : null);
  if (!msg || !Array.isArray(msg.traces) || msg.traces.length === 0) return 0;
  return extractRichToolStepsForModal(msg, [], { isRunning: node.status === 'running' }).length;
}

const GROUP_BRIEF_BARE_HEADER_RE =
  /^(?:(?:\d{1,2}|[一二三四五六七八九十]+)\s*[.、)）]\s*)?(?:[\u{1F300}-\u{1FAFF}✦●✓⚠◆▪■▸►]\s*)?(?:结论|总结论|总体结论|最终结论|核心结论|核查结论|审计结论|评审结论|审查结论|验收结论|复核结论|验证结论|缺陷定位|问题定位|根因定位|核心发现|关键发现|主要发现|核心问题|问题清单|风险清单|影响说明|风险评估|修复建议|整改建议|优化建议|处理建议|后续建议|下一步建议|下一步|排查结论|巡检结论|检查结果|核查结果|执行结果|分析结果|总结|摘要|执行摘要|结论摘要|概况|概述|综述|总览|背景|现状|详情|详细信息|数据明细|关键指标|交接摘要|参考证据|证据清单)\s*[：:]?$/u;

const GROUP_BRIEF_FALLBACK_LINE = '已完成分析并生成结构化报告，请在右侧查看完整明细。';

function isStandaloneAtxHeading(trimmedRaw) {
  if (!/^\s{0,3}#{1,6}\s+\S/.test(trimmedRaw)) return false;
  const body = trimmedRaw
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/\s+#+\s*$/, '')
    .trim();
  if (!body) return true;
  if (/[。！？]/.test(body)) return false;
  const colonMatch = /[：:]\s*(.+)$/.exec(body);
  if (colonMatch && colonMatch[1].trim().length >= 18) return false;
  const dotSentence = /[^\d.]\.\s+(.+)$/.exec(body);
  if (dotSentence && dotSentence[1].trim().length >= 18) return false;
  return true;
}

function stripBriefInlineMarks(txt) {
  return String(txt || '')
    .replace(/`([^`\n]{1,120})`/g, '$1')
    .replace(/\*\*([^*\n]{1,120})\*\*/g, '$1')
    .trim();
}

function hasBalancedInlineMarks(txt) {
  const s = String(txt || '');
  let inCode = false;
  let inBold = false;
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '`') {
      inCode = !inCode;
    } else if (!inCode && s[i] === '*' && s[i + 1] === '*') {
      inBold = !inBold;
      i += 1;
    }
  }
  return !inCode && !inBold;
}

function clipBriefLineSafely(line, maxLen) {
  const safeMax = Math.max(1, Number(maxLen) || 1);
  if (line.length <= safeMax) return line;
  if (safeMax === 1) return '…';

  const targetLen = safeMax - 1;
  let inCode = false;
  let codeStart = -1;
  let inBold = false;
  let boldStart = -1;
  let splitStarAt = -1;

  for (let i = 0; i < targetLen; ) {
    if (line[i] === '`') {
      if (!inCode) {
        inCode = true;
        codeStart = i;
      } else {
        inCode = false;
        codeStart = -1;
      }
      i += 1;
    } else if (!inCode && line[i] === '*' && line[i + 1] === '*') {
      if (i + 1 >= targetLen) {
        splitStarAt = i;
        break;
      }
      if (!inBold) {
        inBold = true;
        boldStart = i;
      } else {
        inBold = false;
        boldStart = -1;
      }
      i += 2;
    } else {
      i += 1;
    }
  }

  if (!inCode && !inBold) {
    const endIdx = splitStarAt >= 0 ? splitStarAt : targetLen;
    const prefix = line.slice(0, endIdx).trimEnd();
    return `${prefix || stripBriefInlineMarks(line).slice(0, targetLen).trimEnd()}…`;
  }

  let openStart = targetLen;
  if (inCode && codeStart >= 0) openStart = Math.min(openStart, codeStart);
  if (inBold && boldStart >= 0) openStart = Math.min(openStart, boldStart);

  const beforeOpen = line.slice(0, openStart).trimEnd();
  if (beforeOpen.length >= 4) {
    return `${beforeOpen}…`;
  }

  // Open marker starts near index 0: try closing cleanly within targetLen
  const closer = inCode && inBold ? '`**' : inCode ? '`' : '**';
  const innerCut = targetLen - closer.length;
  const minContentEnd = inCode ? codeStart + 1 : boldStart + 2;
  if (innerCut > minContentEnd) {
    let body = line.slice(0, innerCut).trimEnd();
    if (inBold && !inCode) {
      while (body.length > minContentEnd && body.endsWith('*')) {
        body = body.slice(0, -1).trimEnd();
      }
    }
    if (body.length > minContentEnd) {
      return `${body}${closer}…`;
    }
  }

  const plain = stripBriefInlineMarks(line).replace(/[`*]/g, '');
  return `${plain.slice(0, targetLen).trimEnd()}…`;
}

function cleanTextForGroupChatBrief(raw) {
  let s = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!s) return { candidates: [], hadRichNoise: false };

  let hadRichNoise = false;

  // 1. Strip [[...]] workflow directives
  s = s.replace(/\[\[[\s\S]*?\]\]/g, '\n');

  // 2. Strip fenced code blocks (including ```genui and unclosed streaming fences)
  const beforeFences = s;
  s = s.replace(/```[\s\S]*?```/g, '\n');
  s = s.replace(/~~~[\s\S]*?~~~/g, '\n');
  s = s.replace(/```[a-zA-Z0-9_-]*[\s\S]*$/g, '\n');
  if (s !== beforeFences) hadRichNoise = true;

  // 3. Strip leading English preambles
  s = stripLeadingEnglishPreamble(s);

  // 4. Clean <br> and file:///http(s):// markdown links
  s = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\[`([^`\n]{1,120})`\]\((?:file:\/\/|https?:\/\/)[^\s)<>"]+\)/g, '`$1`')
    .replace(/\[([^\]\n]{1,120})\]\((?:file:\/\/|https?:\/\/)[^\s)<>"]+\)/g, '$1')
    .replace(/\bfile:\/\/[^\s)<>"]+/gi, '');

  const rawLines = s.split('\n');
  const rawCandidates = [];

  for (const rawLine of rawLines) {
    const trimmedRaw = rawLine.trim();
    if (!trimmedRaw) continue;

    // Skip markdown table rows, table dividers, and horizontal rules
    if (
      /^\s*\|/.test(trimmedRaw) ||
      /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(trimmedRaw) ||
      /^\s*(?:[-*_]\s*){3,}$/.test(trimmedRaw) ||
      (trimmedRaw.match(/\|/g) || []).length >= 2
    ) {
      hadRichNoise = true;
      continue;
    }

    // Discard standalone ATX headings before stripping `#` so peeled titles never eat brief lines
    if (isStandaloneAtxHeading(trimmedRaw)) {
      hadRichNoise = true;
      continue;
    }

    let line = trimmedRaw
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*>\s*/, '')
      .replace(/^\s*[-*+•·]\s+\[[ xX]\]\s*/, '')
      .replace(/^\s*[-*+•·]\s+/, '');

    // Preserve single-line paired `code` and **bold** spans while stripping other markdown noise
    const preservedCodes = [];
    line = line.replace(/`([^`\n]{1,120})`/g, (match) => {
      const idx = preservedCodes.length;
      preservedCodes.push(match);
      return `\uE000C${idx}\uE001`;
    });

    const preservedBolds = [];
    line = line.replace(/\*\*([^*\n]{1,120})\*\*/g, (match) => {
      const idx = preservedBolds.length;
      preservedBolds.push(match);
      return `\uE000B${idx}\uE001`;
    });

    line = line
      .replace(/__([^\n_]+?)__/g, '$1')
      .replace(/~~([^\n~]+?)~~/g, '$1')
      .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '$1')
      .replace(/(^|\s)_([^_\n]+?)_(?=\s|$)/g, '$1$2')
      .replace(/\*\*/g, '')
      .replace(/`/g, '');

    line = line
      .replace(/\uE000B(\d+)\uE001/g, (_, idx) => preservedBolds[Number(idx)] || '')
      .replace(/\uE000C(\d+)\uE001/g, (_, idx) => preservedCodes[Number(idx)] || '')
      .replace(/\s+/g, ' ')
      .trim();

    if (/[\u4e00-\u9fff]/.test(line)) {
      for (let i = 0; i < 3; i += 1) {
        const next = line.replace(INLINE_EN_PREAMBLE_RE, '').trim();
        if (next === line) break;
        line = next;
      }
    }

    const plainCheck = stripBriefInlineMarks(line);
    if (!plainCheck || /^[-—–_:|\s·;；.。,，]+$/.test(plainCheck)) continue;
    if (
      !/[\u4e00-\u9fff]/.test(plainCheck) &&
      (LEADING_EN_PREAMBLE_LINE_RE.test(plainCheck) || PURE_EN_PROGRESS_RE.test(plainCheck))
    ) {
      continue;
    }
    if (GROUP_BRIEF_BARE_HEADER_RE.test(plainCheck)) {
      hadRichNoise = true;
      continue;
    }

    rawCandidates.push(line);
  }

  // Split overly long prose blocks into crisp sentences for readability
  const candidates = [];
  for (const cand of rawCandidates) {
    if (rawCandidates.length <= 2 && cand.length > 85) {
      const parts = cand
        .split(/(?<=[。！？!?])\s*/)
        .map((p) => p.trim())
        .filter((p) => p && !GROUP_BRIEF_BARE_HEADER_RE.test(stripBriefInlineMarks(p)));
      if (parts.length > 1 && parts.every(hasBalancedInlineMarks)) {
        candidates.push(...parts);
        continue;
      }
    }
    candidates.push(cand);
  }

  return { candidates, hadRichNoise };
}

/**
 * Extract a crisp, scannable 2-4 line brief (<= 220 chars) for the Left Half Group Chat.
 * Strips GenUI JSON fences, markdown tables, code fences, workflow directives,
 * English preambles, file:// links, and bare section headings.
 */
export function extractKeyBriefForGroupChat(
  msg,
  { handoffSummary = '', maxChars = 220, maxLines = 3 } = {}
) {
  const safeMaxChars = Math.max(20, Number(maxChars) || 220);
  const safeMaxLines = Math.max(1, Number(maxLines) || 3);

  const msgStatus = String(msg?.status || '').trim().toLowerCase();
  if (msgStatus === 'running' && isRunningPlaceholderContent(msg?.content)) {
    return {
      lines: [],
      text: '',
      charCount: 0,
      isTruncated: false,
      statusHint: '正在分析与调用工具…',
      isRunningPlaceholder: true,
    };
  }

  const primaryRaw = String(msg?.content || '').trim();
  const handoffRaw = String(handoffSummary || '').trim();

  let parsed = primaryRaw ? cleanTextForGroupChatBrief(primaryRaw) : { candidates: [], hadRichNoise: false };
  if (parsed.candidates.length === 0 && handoffRaw) {
    const handoffParsed = cleanTextForGroupChatBrief(handoffRaw);
    parsed = {
      candidates: handoffParsed.candidates,
      hadRichNoise: parsed.hadRichNoise || handoffParsed.hadRichNoise || Boolean(primaryRaw),
    };
  }

  if (parsed.candidates.length === 0) {
    const fallbackText =
      GROUP_BRIEF_FALLBACK_LINE.length > safeMaxChars
        ? `${GROUP_BRIEF_FALLBACK_LINE.slice(0, Math.max(1, safeMaxChars - 1)).trimEnd()}…`
        : GROUP_BRIEF_FALLBACK_LINE;
    return {
      lines: [fallbackText],
      text: fallbackText,
      charCount: fallbackText.length,
      isTruncated: Boolean(primaryRaw),
      isRunningPlaceholder: false,
    };
  }

  const keptLines = [];
  let usedChars = 0;
  let isTruncated = parsed.hadRichNoise;

  for (let i = 0; i < parsed.candidates.length; i += 1) {
    if (keptLines.length >= safeMaxLines) {
      isTruncated = true;
      break;
    }
    const line = parsed.candidates[i];
    const sepLen = keptLines.length > 0 ? 1 : 0;
    const remaining = safeMaxChars - usedChars - sepLen;
    if (remaining <= 0) {
      isTruncated = true;
      break;
    }
    if (line.length <= remaining) {
      keptLines.push(line);
      usedChars += sepLen + line.length;
    } else if (remaining >= 14 || keptLines.length === 0) {
      const clipped = clipBriefLineSafely(line, remaining);
      keptLines.push(clipped);
      usedChars += sepLen + clipped.length;
      isTruncated = true;
      break;
    } else {
      isTruncated = true;
      break;
    }
  }

  const text = keptLines.join('\n');
  return {
    lines: keptLines,
    text,
    charCount: text.length,
    isTruncated,
    isRunningPlaceholder: false,
  };
}

/**
 * Smart auto-follow selector for the Right Half `协同作战台` when no node is manually pinned:
 * 1. Running step node
 * 2. Alert (pendingRedline) or blocked step node
 * 3. Synthesis node if `mission.synthMsg` / synthesis node exists and has non-placeholder content
 * 4. Latest completed step node (or first mission node)
 */
export function resolveDefaultSplitNodeKey(mission) {
  if (!mission || typeof mission !== 'object') return '';
  const nodes = Array.isArray(mission.nodes) ? mission.nodes.filter(Boolean) : [];
  if (nodes.length === 0) {
    const synthContentOnly = String(mission.synthMsg?.content || '').trim();
    if (mission.synthMsg && synthContentOnly && !isRunningPlaceholderContent(synthContentOnly)) {
      return 'synthesis';
    }
    return '';
  }

  const stepNodes = nodes.filter((n) => n.kind === 'step');

  // 1. Running step node
  const runningStep = stepNodes.find((n) => n.status === 'running');
  if (runningStep) return String(runningStep.key);

  // 2. Alert (pendingRedline) or blocked/failed step node
  const alertStep = stepNodes.find((n) => n.status === 'alert');
  if (alertStep) return String(alertStep.key);
  const blockedStep = stepNodes.find((n) => n.status === 'blocked' || n.status === 'failed');
  if (blockedStep) return String(blockedStep.key);

  // 3. Synthesis node with substantive content
  const synthNode = nodes.find((n) => n.kind === 'synthesis' || n.key === 'synthesis') || null;
  const synthMsg = mission.synthMsg || synthNode?.msg || null;
  const synthContent = String(synthMsg?.content || '').trim();
  if ((synthNode || mission.synthMsg) && synthContent && !isRunningPlaceholderContent(synthContent)) {
    return String(synthNode?.key || 'synthesis');
  }

  // 4. Latest completed step node, else latest node (for live channel collab) or first node
  for (let i = stepNodes.length - 1; i >= 0; i -= 1) {
    if (stepNodes[i].status === 'done') return String(stepNodes[i].key);
  }
  return String((mission.isChannelLiveCollab ? nodes[nodes.length - 1] : nodes[0])?.key || '');
}

/**
 * Determine whether a mission node has real non-placeholder output text.
 */
export function hasRealNodeOutput(node) {
  if (!node || typeof node !== 'object') return false;
  const primaryMsg =
    node.msg ||
    (Array.isArray(node.msgs) && node.msgs.length > 0 ? node.msgs[node.msgs.length - 1] : null) ||
    node.message ||
    null;
  const rawContent = String(primaryMsg?.content ?? node.content ?? '').trim();
  if (!rawContent || isRunningPlaceholderContent(rawContent)) return false;
  return Boolean(stripLeadingEnglishPreamble(rawContent).trim());
}

/**
 * Shared A2 rule for default split detail tab:
 * - If user explicitly selected a tab, respect it.
 * - Default to `output` (思考结果).
 * - ONLY when the selected node is currently running AND has no real non-placeholder
 *   output text yet, automatically show `trace` (思考与工具).
 */
export function resolveDefaultSplitTab(node, { userSelectedTab = '' } = {}) {
  const pinned = String(userSelectedTab || '').trim().toLowerCase();
  if (pinned) {
    if (pinned === 'output') return 'output';
    if (pinned === 'trace') return 'trace';
    if (pinned === 'handoff' || pinned === 'context') return 'handoff';
  }
  if (!node || typeof node !== 'object') return 'output';
  const primaryMsg =
    node.msg ||
    (Array.isArray(node.msgs) && node.msgs.length > 0 ? node.msgs[node.msgs.length - 1] : null) ||
    node.message ||
    null;
  const msgSt = String(primaryMsg?.status || '').trim().toLowerCase();
  const isRunning = node.status === 'running' || msgSt === 'running' || msgSt === 'queued';
  if (isRunning && !hasRealNodeOutput(node)) {
    return 'trace';
  }
  return 'output';
}

/**
 * 3.5 Shared asymmetric wide-card DAG renderer used by both the floating live overlay
 *     and the inline synthesis DAG panel.
 */
export function renderAsymmetricDagHtml(nodes = [], opts = {}) {
  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  if (list.length === 0) return '';
  const {
    batchId = '',
    keyPrefix = '',
    selectedNodeKey = '',
    retryingStepKeys = new Set(),
    interactions = [],
    targetWidth = 850,
    renderRoleAvatar = null,
    esc = defaultEsc,
  } = opts || {};

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const layout = computeDagLayout(list, interactions, { asymmetric: true, targetWidth });
  if (!layout.columns || layout.columns.length === 0) return '';

  const isStepRetrying = (key) =>
    retryingStepKeys instanceof Set
      ? retryingStepKeys.has(key)
      : Array.isArray(retryingStepKeys) && retryingStepKeys.includes(key);

  const renderAvatar = (node) => {
    const roleArg = node.roleObj || { id: node.roleId, name: node.roleName };
    if (typeof renderRoleAvatar === 'function') {
      return renderRoleAvatar(roleArg, 'xs');
    }
    return defaultRenderRoleAvatar(roleArg, 'xs', safeEsc);
  };

  const cols = layout.columns.length;
  const gridCols = layout.columns
    .map((colNodes) => {
      const isAnchorCol =
        Array.isArray(colNodes) &&
        colNodes.length > 0 &&
        colNodes.every((n) => n.kind === 'plan' || n.kind === 'synthesis');
      return isAnchorCol ? '104px' : 'minmax(200px, 1fr)';
    })
    .join(' ');

  const svgPathsHtml = layout.edges
    .map((edge) => {
      const interCls = edge.interactionType ? ` is-inter-${safeEsc(edge.interactionType)}` : '';
      const interAttrs = edge.interactionType
        ? ` data-mc-inter-type="${safeEsc(edge.interactionType)}"${edge.interactionLabel ? ` data-mc-inter-label="${safeEsc(edge.interactionLabel)}"` : ''}`
        : '';
      return `<path class="ac-mc-edge is-${safeEsc(edge.state)}${interCls}" d="${safeEsc(edge.d)}" data-mc-from="${safeEsc(edge.fromKey)}" data-mc-to="${safeEsc(edge.toKey)}"${interAttrs} />`;
    })
    .join('');

  const colsHtml = layout.columns
    .map((colNodes) => {
      const isAnchorCol =
        Array.isArray(colNodes) &&
        colNodes.length > 0 &&
        colNodes.every((n) => n.kind === 'plan' || n.kind === 'synthesis');

      const nodesHtml = colNodes
        .map((node) => {
          const fullKey = `${keyPrefix}${node.key}`;
          const isSelected = Boolean(
            selectedNodeKey && (selectedNodeKey === fullKey || (!keyPrefix && selectedNodeKey === node.key))
          );
          const statusLabel = STATUS_LABELS[node.status] || '待命';

          const msgIdAttr = node.msg?.id
            ? ` data-mc-msg="${safeEsc(node.msg.id)}" data-mc-scroll-msg="${safeEsc(node.msg.id)}"`
            : '';

          if (node.kind === 'plan' || node.kind === 'synthesis') {
            const anchorLabel = node.kind === 'plan' ? '派单' : '总验收';
            return `
              <div role="button" tabindex="0" class="ac-mc-anchor-node is-${safeEsc(node.status)}${isSelected ? ' is-selected' : ''}" data-mc-node="${safeEsc(fullKey)}" data-mc-kind="${safeEsc(node.kind)}"${msgIdAttr} title="${safeEsc(`${node.roleName} · ${node.title}（${statusLabel}）`)}">
                <span class="ac-mc-anchor-dot" aria-hidden="true"></span>
                <span class="ac-mc-anchor-label">${safeEsc(anchorLabel)}</span>
                <span class="ac-mc-anchor-role">${safeEsc(node.roleName)}</span>
              </div>
            `.trim();
          }

          const isBlockedStep = node.kind === 'step' && (node.status === 'blocked' || node.status === 'failed');
          const failure = isBlockedStep ? node.failureDiagnosis || diagnoseMissionNodeFailure(node) : null;

          let metricDisplay = node.liveText || '';
          let metricTitle = node.liveText || '';
          if (isBlockedStep) {
            metricDisplay = failure?.shortBadge || failure?.summary || node.liveText || '执行受阻';
            metricTitle = failure?.summary || metricDisplay;
          } else if (node.status === 'done') {
            const elapsedMs = computeMessageElapsedMs(node.msg, node.step);
            const toolCount = countNodeToolCalls(node);
            const parts = [
              elapsedMs > 0 ? fmtElapsed(elapsedMs) : '',
              toolCount > 0 ? `${toolCount} 次工具` : '',
            ].filter(Boolean);
            metricDisplay = parts.length > 0 ? parts.join(' · ') : node.liveText || '已完成';
            metricTitle = node.liveText || metricDisplay;
          } else if (node.status === 'running') {
            metricDisplay = node.liveText || '正在执行…';
            metricTitle = metricDisplay;
          } else if (node.status === 'alert') {
            metricDisplay = node.liveText || '等待确认';
            metricTitle = metricDisplay;
          } else {
            metricDisplay = node.liveText || '排队待命';
            metricTitle = metricDisplay;
          }

          let retryBtnHtml = '';
          if (isBlockedStep && failure?.retryable !== false) {
            const stepIdVal = String(node.step?.stepId || node.stepId || '');
            const stepIdxVal = node.stepIndex !== undefined && node.stepIndex !== null ? String(node.stepIndex) : '';
            const msgIdVal = String(node.msg?.id || '');
            const effectiveBatchId = String(batchId || node._batchId || '');
            const retryKey = getMissionRetryStepKey({
              batchId: effectiveBatchId,
              stepId: stepIdVal,
              stepIndex: stepIdxVal,
              roleId: node.roleId,
              msgId: msgIdVal,
            });
            const isRetrying = isStepRetrying(retryKey);
            retryBtnHtml = `<button type="button" class="ac-mc-node-retry-btn${isRetrying ? ' is-busy' : ''}" data-mc-retry-step="1" data-mc-batch="${safeEsc(effectiveBatchId)}" data-mc-step-id="${safeEsc(stepIdVal)}" data-mc-step-index="${safeEsc(stepIdxVal)}" data-mc-role="${safeEsc(node.roleId)}" data-mc-msg="${safeEsc(msgIdVal)}"${isRetrying ? ' disabled' : ''}>${isRetrying ? '重试中…' : '↻ 重试'}</button>`;
          }

          const rawStepKind = String(node.step?.kind || node.stepKind || '').trim();
          const kindLabel =
            String(node.interactionKind || '').trim() || STEP_INTERACTION_KIND_LABELS[rawStepKind] || '';
          const kindPillHtml =
            rawStepKind && kindLabel
              ? `<span class="ac-mc-node-kind-pill is-${safeEsc(rawStepKind)}">${safeEsc(kindLabel)}</span>`
              : '';

          const statusCls = node.status === 'failed' ? 'is-failed is-blocked' : `is-${safeEsc(node.status)}`;
          return `
            <div role="button" tabindex="0" class="ac-mc-node ${statusCls}${isSelected ? ' is-selected' : ''}" data-mc-node="${safeEsc(fullKey)}" data-mc-kind="${safeEsc(node.kind)}"${msgIdAttr}>
              <div class="ac-mc-node-top">
                <span class="ac-mc-node-avatar${node.status === 'running' ? ' is-pulsing' : ''}">${renderAvatar(node)}</span>
                <span class="ac-mc-node-role">${safeEsc(node.roleName)}</span>
                ${kindPillHtml}
                <span class="ac-mc-node-tag ${statusCls}">${safeEsc(statusLabel)}</span>
              </div>
              <div class="ac-mc-node-title" title="${safeEsc(node.title)}">${safeEsc(node.title)}</div>
              <div class="ac-mc-node-foot">
                <span class="ac-mc-node-metric ac-mc-node-live" title="${safeEsc(metricTitle)}">${safeEsc(metricDisplay)}</span>
                ${retryBtnHtml}
                <span class="ac-mc-node-drill">详情 ›</span>
              </div>
            </div>
          `.trim();
        })
        .join('');

      return `<div class="ac-mc-col${isAnchorCol ? ' is-anchor-col' : ''}">${nodesHtml}</div>`;
    })
    .join('');

  return `
    <div class="ac-mc-dag-stage is-asymmetric" style="--mc-cols:${cols};grid-template-columns:${gridCols};">
      <svg class="ac-mc-svg" viewBox="0 0 ${layout.viewBoxW} ${layout.viewBoxH}" preserveAspectRatio="none" aria-hidden="true">${svgPathsHtml}</svg>
      ${colsHtml}
    </div>
  `.trim();
}

/**
 * 3.6 Zero-horizontal-scroll Role Collaboration Board renderer for live multi-role channel collab.
 *     Aggregates turns by participating role into a 2-column role card matrix + wrapping handoff chain.
 */
export function renderLiveCollabBoardHtml(
  nodes = [],
  { batchId = '', keyPrefix = '', selectedNodeKey = '', renderRoleAvatar = null, esc = defaultEsc } = {}
) {
  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  if (list.length === 0) return '';
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;

  const renderAvatar = (node) => {
    const roleArg = node.roleObj || {
      id: node.roleId,
      name: node.roleName,
      avatarUrl: node.avatarUrl || '',
    };
    if (typeof renderRoleAvatar === 'function') {
      return renderRoleAvatar(roleArg, 'xs');
    }
    return defaultRenderRoleAvatar(roleArg, 'xs', safeEsc);
  };

  const matchesSelected = (n) => {
    if (!selectedNodeKey || !n) return false;
    const fk = `${keyPrefix}${n.key}`;
    return (
      selectedNodeKey === fk ||
      (!keyPrefix && selectedNodeKey === n.key) ||
      (n.msgId && selectedNodeKey === n.msgId)
    );
  };

  // Group turns by roleId preserving chronological order within each role
  const groupMap = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const node = list[i];
    const rid = String(node.roleId || node.roleName || `role_${i}`).trim();
    if (!groupMap.has(rid)) {
      groupMap.set(rid, {
        roleId: rid,
        roleName: String(node.roleName || rid),
        roleObj: node.roleObj || null,
        roleTurns: [],
      });
    }
    const grp = groupMap.get(rid);
    if (!grp.roleObj && node.roleObj) grp.roleObj = node.roleObj;
    grp.roleTurns.push({ node, orderIdx: i });
  }

  // Sort: any role with a currently running/alert turn FIRST, then most recent activity (latest stepIndex desc)
  const groups = [...groupMap.values()].map((grp) => {
    const hasRunningOrAlert = grp.roleTurns.some(
      (t) => t.node.status === 'running' || t.node.status === 'alert'
    );
    const latestTurn = grp.roleTurns[grp.roleTurns.length - 1];
    const latestStepIndex = Number.isFinite(Number(latestTurn?.node?.stepIndex))
      ? Number(latestTurn.node.stepIndex)
      : latestTurn?.orderIdx ?? 0;
    return {
      ...grp,
      isPriority: hasRunningOrAlert,
      latestStepIndex,
      latestOrderIdx: latestTurn?.orderIdx ?? 0,
    };
  });

  groups.sort((a, b) => {
    if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
    if (b.latestStepIndex !== a.latestStepIndex) return b.latestStepIndex - a.latestStepIndex;
    return b.latestOrderIdx - a.latestOrderIdx;
  });

  const roleCardsHtml = groups
    .map((grp) => {
      const { roleTurns } = grp;
      const selectedTurn = roleTurns.find((t) => matchesSelected(t.node)) || null;
      const runningTurn = [...roleTurns].reverse().find((t) => t.node.status === 'running') || null;
      const alertTurn = [...roleTurns].reverse().find((t) => t.node.status === 'alert') || null;
      const displayTurn = selectedTurn || runningTurn || alertTurn || roleTurns[roleTurns.length - 1];
      const activeNode = displayTurn.node;
      const isSelected = Boolean(selectedTurn);
      const status = String(activeNode.status || 'done');
      const statusLabel = STATUS_LABELS[status] || '待命';
      const targetFullKey = `${keyPrefix}${activeNode.key}`;
      const avatarHtml = renderAvatar(activeNode);

      const explicitTask = trimCleanDisplaySnippet(
        activeNode.msg?.meta?.stepTitle || activeNode.msg?.meta?.taskTitle || '',
        24
      );
      const taskCandidate =
        (explicitTask && !isGenericSectionHeading(explicitTask) && !isMostlyEnglishProcessNarration(explicitTask)
          ? explicitTask
          : '') || extractCleanUserTopic(activeNode.userPrompt, 24);
      const summaryText = String(activeNode.summary || activeNode.liveText || '已完成').trim() || '已完成';
      const showTaskLine = Boolean(
        taskCandidate &&
          taskCandidate !== summaryText &&
          !summaryText.includes(taskCandidate) &&
          !taskCandidate.includes(summaryText)
      );
      const taskLineHtml = showTaskLine
        ? `<div class="ac-lc-role-task" title="${safeEsc(taskCandidate)}">${safeEsc(taskCandidate)}</div>`
        : '';

      // Compute single-turn or cumulative metrics across this role's turns
      let totalElapsedMs = 0;
      let totalTools = 0;
      for (const t of roleTurns) {
        const ems = Number(t.node.elapsedMs || 0) || computeMessageElapsedMs(t.node.msg, t.node.step);
        if (ems > 0) totalElapsedMs += ems;
        const tc = Number(t.node.toolCount ?? countNodeToolCalls(t.node)) || 0;
        if (tc > 0) totalTools += tc;
      }
      const activeElapsedMs =
        Number(activeNode.elapsedMs || 0) || computeMessageElapsedMs(activeNode.msg, activeNode.step);
      const activeTools = Number(activeNode.toolCount ?? countNodeToolCalls(activeNode)) || 0;

      let metricsText = '';
      if (status === 'running') {
        const bits = [
          '执行中',
          activeTools > 0 ? `${activeTools} 次工具` : '',
          activeElapsedMs > 0 ? fmtElapsed(activeElapsedMs) : '',
        ].filter(Boolean);
        metricsText = bits.join(' · ');
      } else if (status === 'alert') {
        const bits = ['待确认', totalTools > 0 ? `${totalTools} 次工具` : ''].filter(Boolean);
        metricsText = bits.join(' · ');
      } else if (roleTurns.length > 1) {
        const bits = [
          totalElapsedMs > 0 ? `累计 ${fmtElapsed(totalElapsedMs)}` : '',
          totalTools > 0 ? `${totalTools} 次工具` : '',
        ].filter(Boolean);
        metricsText = bits.length > 0 ? bits.join(' · ') : `共 ${roleTurns.length} 轮协作`;
      } else {
        const bits = [
          activeElapsedMs > 0 ? fmtElapsed(activeElapsedMs) : '',
          activeTools > 0 ? `${activeTools} 次工具` : '',
        ].filter(Boolean);
        metricsText = bits.length > 0 ? bits.join(' · ') : status === 'failed' ? '执行异常' : '已完成回复';
      }

      let roundsBarHtml = '';
      if (roleTurns.length > 1) {
        const roundBtnsHtml = roleTurns
          .map((t, rIdx) => {
            const tn = t.node;
            const turnFullKey = `${keyPrefix}${tn.key}`;
            const isTurnActive = tn === activeNode;
            const turnStatus = String(tn.status || 'done');
            const turnStatusLabel = STATUS_LABELS[turnStatus] || '待命';
            const turnTip = `第 ${rIdx + 1} 轮 · ${tn.title || grp.roleName}（${turnStatusLabel}）`;
            return `<button type="button" class="ac-lc-round-btn is-${safeEsc(turnStatus)}${isTurnActive ? ' is-active' : ''}" data-mc-modal-switch="${safeEsc(turnFullKey)}" title="${safeEsc(turnTip)}">#${rIdx + 1}</button>`;
          })
          .join('');
        roundsBarHtml = `<div class="ac-lc-rounds-bar" aria-label="${safeEsc(`${grp.roleName} 历史轮次`)}">${roundBtnsHtml}</div>`;
      }

      return `
        <div class="ac-lc-role-card is-${safeEsc(status)}${isSelected ? ' is-selected' : ''}" data-lc-role="${safeEsc(grp.roleId)}">
          <button type="button" class="ac-lc-role-card-main" data-mc-modal-switch="${safeEsc(targetFullKey)}">
            <div class="ac-lc-role-top">
              <span class="ac-lc-role-avatar${status === 'running' ? ' is-pulsing' : ''}">${avatarHtml}</span>
              <span class="ac-lc-role-name">${safeEsc(grp.roleName)}</span>
              <span class="ac-lc-role-rounds">${safeEsc(`${roleTurns.length} 轮`)}</span>
              <span class="ac-lc-role-status is-${safeEsc(status)}">${safeEsc(statusLabel)}</span>
            </div>
            ${taskLineHtml}
            <div class="ac-lc-role-summary" title="${safeEsc(summaryText)}">${safeEsc(summaryText)}</div>
            <div class="ac-lc-role-metrics">${safeEsc(metricsText)}</div>
          </button>
          ${roundsBarHtml}
        </div>
      `.trim();
    })
    .join('');

  // Wrapping handoff chain: collapse consecutive identical-role turns when > 6 turns, keep up to last 6 segments
  let flowSegments = [];
  if (list.length <= 6) {
    flowSegments = list.map((n, idx) => ({
      roleId: n.roleId,
      roleName: n.roleName,
      turns: [{ node: n, globalIdx: idx + 1 }],
    }));
  } else {
    for (let i = 0; i < list.length; i += 1) {
      const n = list[i];
      const prev = flowSegments[flowSegments.length - 1];
      if (prev && prev.roleId === n.roleId) {
        prev.turns.push({ node: n, globalIdx: i + 1 });
      } else {
        flowSegments.push({
          roleId: n.roleId,
          roleName: n.roleName,
          turns: [{ node: n, globalIdx: i + 1 }],
        });
      }
    }
    if (flowSegments.length > 6) {
      flowSegments = flowSegments.slice(-6);
    }
  }

  const flowPillsHtml = flowSegments
    .map((seg) => {
      const matchedTurn = seg.turns.find((t) => matchesSelected(t.node)) || null;
      const runningTurn = [...seg.turns].reverse().find((t) => t.node.status === 'running') || null;
      const alertTurn = [...seg.turns].reverse().find((t) => t.node.status === 'alert') || null;
      const targetTurn = matchedTurn || runningTurn || alertTurn || seg.turns[seg.turns.length - 1];
      const tn = targetTurn.node;
      const turnFullKey = `${keyPrefix}${tn.key}`;
      const isPillSelected = Boolean(matchedTurn);
      const pillStatus = String(tn.status || 'done');

      let shortTag = '';
      if (seg.turns.length > 1) {
        shortTag = pillStatus === 'running' ? `×${seg.turns.length}·中` : `×${seg.turns.length}`;
      } else if (pillStatus === 'running') {
        shortTag = '执行中';
      } else if (pillStatus === 'alert') {
        shortTag = '待确认';
      } else if (pillStatus === 'failed' || pillStatus === 'blocked') {
        shortTag = '异常';
      } else {
        shortTag = `#${targetTurn.globalIdx}`;
      }

      const pillTip =
        seg.turns.length > 1
          ? `${seg.roleName} 连续 ${seg.turns.length} 轮 · ${tn.title || ''}`
          : `#${targetTurn.globalIdx} ${seg.roleName} · ${tn.title || ''}`;

      return `<button type="button" class="ac-lc-flow-pill is-${safeEsc(pillStatus)}${isPillSelected ? ' is-selected' : ''}" data-mc-modal-switch="${safeEsc(turnFullKey)}" title="${safeEsc(pillTip)}"><span class="ac-lc-flow-dot" aria-hidden="true"></span><span class="ac-lc-flow-role">${safeEsc(seg.roleName)}</span><span class="ac-lc-flow-tag">${safeEsc(shortTag)}</span></button>`;
    })
    .join('<span class="ac-lc-flow-arrow" aria-hidden="true">→</span>');

  const flowHtml = flowPillsHtml
    ? `<div class="ac-lc-flow"><span class="ac-lc-flow-label">接力链路</span>${flowPillsHtml}</div>`
    : '';

  return `
    <div class="ac-lc-board"${batchId ? ` data-lc-batch="${safeEsc(batchId)}"` : ''}>
      <div class="ac-lc-role-grid">${roleCardsHtml}</div>
      ${flowHtml}
    </div>
  `.trim();
}

function toStringSet(val) {
  if (val instanceof Set) return val;
  if (Array.isArray(val)) return new Set(val.map((x) => String(x || '').trim()).filter(Boolean));
  return new Set();
}

function fmtTreeTime(isoOrMs, fmtClockFn = defaultFmtClock) {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '';
  const raw =
    typeof fmtClockFn === 'function' ? String(fmtClockFn(isoOrMs) || '').trim() : defaultFmtClock(isoOrMs);
  if (!raw) return '';
  const hm = /^(\d{2}:\d{2})(?::\d{2})?$/.exec(raw);
  return hm ? hm[1] : raw;
}

function resolveTreeTurnTitle(node, maxLen = 28) {
  if (!node || typeof node !== 'object') return '已完成回复';
  const rawTitle = String(node.title || '').trim();
  const cleanTitle =
    rawTitle && !isRunningPlaceholderContent(rawTitle) ? trimCleanDisplaySnippet(rawTitle, maxLen) : '';
  if (cleanTitle) return cleanTitle;
  const rawSummary = String(node.summary || '').trim();
  const cleanSummary =
    rawSummary && !isRunningPlaceholderContent(rawSummary) ? trimCleanDisplaySnippet(rawSummary, maxLen) : '';
  if (cleanSummary) return cleanSummary;
  const rawLive = String(node.liveText || '').trim();
  const cleanLive = rawLive ? trimCleanDisplaySnippet(rawLive, maxLen) : '';
  if (cleanLive) return cleanLive;
  if (node.status === 'running') return '思考中…';
  if (node.status === 'alert') return '等待确认';
  if (node.status === 'failed' || node.status === 'blocked') return '执行异常';
  return '已完成回复';
}

/**
 * Crisp inline SVG status icon for the collaboration navigation tree.
 */
export function renderCollabStatusIconSvg(status) {
  const st = String(status || 'done').trim().toLowerCase();
  if (st === 'running') {
    return '<span class="ac-ct-ico is-running" title="思考 / 执行中" aria-label="思考 / 执行中"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.8" opacity="0.24"/><path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>';
  }
  if (st === 'alert') {
    return '<span class="ac-ct-ico is-alert" title="待确认 / 审批" aria-label="待确认 / 审批"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.5"/><path d="M8 4.8v3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="11.2" r="0.9" fill="currentColor"/></svg></span>';
  }
  if (st === 'cancelled') {
    return '<span class="ac-ct-ico is-cancelled" title="已中止" aria-label="已中止"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.5"/><rect x="5.75" y="5.75" width="4.5" height="4.5" rx="0.9" fill="currentColor"/></svg></span>';
  }
  if (st === 'failed' || st === 'blocked') {
    return '<span class="ac-ct-ico is-failed" title="执行异常" aria-label="执行异常"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.5"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>';
  }
  if (st === 'waiting') {
    return '<span class="ac-ct-ico is-waiting" title="待命" aria-label="待命"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.5 2.5"/></svg></span>';
  }
  return '<span class="ac-ct-ico is-done" title="已完成" aria-label="已完成"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.5"/><path d="M5.2 8.2l1.9 1.9 3.7-3.9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
}

/**
 * 3.7 Compact vertical Role & Turn Navigation Tree for Master-Detail live channel collaboration.
 *     Supports 2-level expandable role grouping (`treeMode: 'role'`) and reverse-chronological
 *     timeline (`treeMode: 'timeline'`) with SVG status icons and unread reply dots.
 */
export function renderCollabTreePaneHtml(nodes = [], opts = {}) {
  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  if (list.length === 0) return '';

  const {
    batchId = '',
    keyPrefix = '',
    selectedNodeKey = '',
    treeMode = 'role',
    expandedRoleIds = null,
    collapsedRoleIds = null,
    unreadMsgIds = null,
    renderRoleAvatar = null,
    fmtClock = defaultFmtClock,
    esc = defaultEsc,
  } = opts || {};

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeFmtClock = typeof fmtClock === 'function' ? fmtClock : defaultFmtClock;
  const mode = String(treeMode || 'role').trim().toLowerCase() === 'timeline' ? 'timeline' : 'role';

  const expandedSet = toStringSet(expandedRoleIds);
  const collapsedSet = toStringSet(collapsedRoleIds);
  const unreadSet = toStringSet(unreadMsgIds);

  const renderAvatar = (node) => {
    const roleArg = node.roleObj || {
      id: node.roleId,
      name: node.roleName,
      avatarUrl: node.avatarUrl || '',
    };
    if (typeof renderRoleAvatar === 'function') {
      return renderRoleAvatar(roleArg, 'xs');
    }
    return defaultRenderRoleAvatar(roleArg, 'xs', safeEsc);
  };

  const matchesSelected = (n) => {
    if (!selectedNodeKey || !n) return false;
    const fk = `${keyPrefix}${n.key}`;
    return (
      selectedNodeKey === fk ||
      (!keyPrefix && selectedNodeKey === n.key) ||
      (n.msgId && selectedNodeKey === n.msgId) ||
      (n.msg?.id && selectedNodeKey === String(n.msg.id))
    );
  };

  const isNodeUnread = (n) => {
    if (!n || unreadSet.size === 0) return false;
    const mid = String(n.msgId || n.msg?.id || '').trim();
    return Boolean(mid && unreadSet.has(mid));
  };

  // Group turns by roleId preserving chronological order within each role
  const groupMap = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const node = list[i];
    const rid = String(node.roleId || node.roleName || `role_${i}`).trim();
    if (!groupMap.has(rid)) {
      groupMap.set(rid, {
        roleId: rid,
        roleName: String(node.roleName || rid),
        roleObj: node.roleObj || null,
        roleTurns: [],
      });
    }
    const grp = groupMap.get(rid);
    if (!grp.roleObj && node.roleObj) grp.roleObj = node.roleObj;
    grp.roleTurns.push({ node, orderIdx: i, turnNumber: grp.roleTurns.length + 1 });
  }

  const groups = [...groupMap.values()].map((grp) => {
    const hasRunning = grp.roleTurns.some((t) => t.node.status === 'running');
    const hasAlert = grp.roleTurns.some((t) => t.node.status === 'alert');
    const hasPendingApproval = grp.roleTurns.some((t) => Boolean(getUnresolvedPendingApproval(t.node?.msg)));
    const hasPendingInteraction = grp.roleTurns.some((t) => Boolean(t.node?.hasPendingInteraction));
    const latestTurn = grp.roleTurns[grp.roleTurns.length - 1];
    const latestStepIndex = Number.isFinite(Number(latestTurn?.node?.stepIndex))
      ? Number(latestTurn.node.stepIndex)
      : latestTurn?.orderIdx ?? 0;
    return {
      ...grp,
      hasRunning,
      hasAlert,
      isPriority: hasRunning || hasAlert,
      latestStepIndex,
      latestOrderIdx: latestTurn?.orderIdx ?? 0,
    };
  });

  groups.sort((a, b) => {
    if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
    if (a.hasRunning !== b.hasRunning) return a.hasRunning ? -1 : 1;
    if (b.latestStepIndex !== a.latestStepIndex) return b.latestStepIndex - a.latestStepIndex;
    return b.latestOrderIdx - a.latestOrderIdx;
  });

  const roleCount = groups.length;
  const totalTurns = list.length;
  const runningCount = list.filter((n) => n.status === 'running').length;

  const summaryInnerHtml =
    runningCount > 0
      ? `<span class="ac-collab-tree-stat is-live"><span class="ac-mc-live-dot" aria-hidden="true"></span><span>${safeEsc(`${runningCount} 思考中`)}</span></span><span class="ac-collab-tree-sub">${safeEsc(`${roleCount} 角色 · ${totalTurns} 轮`)}</span>`
      : `<span class="ac-collab-tree-stat">${safeEsc(`${roleCount} 角色 · ${totalTurns} 轮`)}</span>`;

  let bodyInnerHtml = '';
  if (mode === 'timeline') {
    const timelineItemsHtml = [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const tn = list[i];
      const globalIdx = i + 1;
      const turnFullKey = `${keyPrefix}${tn.key}`;
      const turnMsgId = String(tn.msgId || tn.msg?.id || '').trim();
      const turnStatus = String(tn.status || 'done');
      const isTurnSelected = matchesSelected(tn);
      const isTurnUnread = isNodeUnread(tn);
      const shortTitle = resolveTreeTurnTitle(tn, 28);
      const timeStr = fmtTreeTime(tn.msg?.updatedAt || tn.msg?.createdAt || tn.updatedAt || tn.createdAt || '', safeFmtClock);
      const statusLabel = STATUS_LABELS[turnStatus] || '待命';
      const turnTooltip = `#${globalIdx} ${tn.roleName} · ${tn.title || shortTitle}（${statusLabel}）`;
      const unreadDotHtml = isTurnUnread
        ? '<span class="ac-ct-unread-dot" title="有新回答" aria-label="有新回答"></span>'
        : '';

      timelineItemsHtml.push(`
        <button type="button" class="ac-ct-turn-btn is-timeline is-${safeEsc(turnStatus)}${isTurnSelected ? ' is-active' : ''}${isTurnUnread ? ' is-unread' : ''}" data-mc-modal-switch="${safeEsc(turnFullKey)}" data-collab-role="${safeEsc(tn.roleId)}"${turnMsgId ? ` data-collab-msg="${safeEsc(turnMsgId)}"` : ''} title="${safeEsc(turnTooltip)}">
          <span class="ac-ct-tl-top">
            <span class="ac-ct-tl-avatar${turnStatus === 'running' ? ' is-pulsing' : ''}">${renderAvatar(tn)}</span>
            <span class="ac-ct-tl-role">${safeEsc(tn.roleName)}</span>
            <span class="ac-ct-tl-tail">
              ${unreadDotHtml}
              ${renderCollabStatusIconSvg(turnStatus)}
              ${timeStr ? `<span class="ac-ct-turn-time">${safeEsc(timeStr)}</span>` : `<span class="ac-ct-turn-num">#${globalIdx}</span>`}
            </span>
          </span>
          <span class="ac-ct-turn-title">${safeEsc(shortTitle)}</span>
        </button>
      `.trim());
    }
    bodyInnerHtml = `<div class="ac-ct-timeline-list" role="list">${timelineItemsHtml.join('')}</div>`;
  } else {
    const roleGroupsHtml = groups
      .map((grp) => {
        const { roleTurns } = grp;
        const selectedTurn = roleTurns.find((t) => matchesSelected(t.node)) || null;
        const runningTurn = [...roleTurns].reverse().find((t) => t.node.status === 'running') || null;
        const alertTurn = [...roleTurns].reverse().find((t) => t.node.status === 'alert') || null;
        const latestTurn = roleTurns[roleTurns.length - 1];
        const targetTurn = selectedTurn || runningTurn || alertTurn || latestTurn;
        const activeNode = targetTurn.node;
        const roleTargetFullKey = `${keyPrefix}${activeNode.key}`;
        const roleTargetMsgId = String(activeNode.msgId || activeNode.msg?.id || '').trim();

        const roleContainsSelected = Boolean(selectedTurn);
        const roleHasRunning = grp.hasRunning;
        const roleStatus = runningTurn
          ? 'running'
          : alertTurn
            ? 'alert'
            : String(latestTurn?.node?.status || 'done');
        const roleHasUnread = roleTurns.some((t) => isNodeUnread(t.node));
        const roleUnreadDotHtml = roleHasUnread
          ? '<span class="ac-ct-unread-dot" title="有新回答" aria-label="有新回答"></span>'
          : '';

        const isExpanded =
          expandedSet.has(grp.roleId) ||
          (!collapsedSet.has(grp.roleId) && (roleContainsSelected || roleHasRunning));

        const chevronBtnHtml = `<button type="button" class="ac-ct-chevron${isExpanded ? ' is-expanded' : ''}" data-collab-toggle-role="${safeEsc(grp.roleId)}" aria-expanded="${isExpanded ? 'true' : 'false'}" aria-label="${safeEsc(`${isExpanded ? '收起' : '展开'} ${grp.roleName} 的历史轮次`)}" title="${safeEsc(isExpanded ? '收起轮次' : '展开轮次')}"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><path d="M4.25 2.75L7.75 6L4.25 9.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;

        const roleBtnHtml = `
          <button type="button" class="ac-ct-role-btn is-${safeEsc(roleStatus)}${roleContainsSelected ? ' is-active' : ''}${roleHasUnread ? ' is-unread' : ''}" data-mc-modal-switch="${safeEsc(roleTargetFullKey)}"${roleTargetMsgId ? ` data-collab-msg="${safeEsc(roleTargetMsgId)}"` : ''} title="${safeEsc(`${grp.roleName}（${roleTurns.length} 轮）`)}">
            <span class="ac-ct-role-avatar${roleStatus === 'running' ? ' is-pulsing' : ''}">${renderAvatar(activeNode)}</span>
            <span class="ac-ct-role-name">${safeEsc(grp.roleName)}</span>
            <span class="ac-ct-role-tail">
              ${roleUnreadDotHtml}
              ${renderCollabStatusIconSvg(roleStatus)}
              <span class="ac-ct-role-count">${safeEsc(String(roleTurns.length))}</span>
            </span>
          </button>
        `.trim();

        let childrenHtml = '';
        if (isExpanded) {
          const childBtnsHtml = [...roleTurns]
            .reverse()
            .map((t) => {
              const tn = t.node;
              const turnFullKey = `${keyPrefix}${tn.key}`;
              const turnMsgId = String(tn.msgId || tn.msg?.id || '').trim();
              const turnStatus = String(tn.status || 'done');
              const isTurnSelected = matchesSelected(tn);
              const isTurnUnread = isNodeUnread(tn);
              const shortTitle = resolveTreeTurnTitle(tn, 28);
              const timeStr = fmtTreeTime(
                tn.msg?.updatedAt || tn.msg?.createdAt || tn.updatedAt || tn.createdAt || '',
                safeFmtClock
              );
              const statusLabel = STATUS_LABELS[turnStatus] || '待命';
              const turnTooltip = `第 ${t.turnNumber} 轮 · ${tn.title || shortTitle}（${statusLabel}）`;
              const turnUnreadDotHtml = isTurnUnread
                ? '<span class="ac-ct-unread-dot" title="有新回答" aria-label="有新回答"></span>'
                : '';

              return `
                <button type="button" class="ac-ct-turn-btn is-${safeEsc(turnStatus)}${isTurnSelected ? ' is-active' : ''}${isTurnUnread ? ' is-unread' : ''}" data-mc-modal-switch="${safeEsc(turnFullKey)}"${turnMsgId ? ` data-collab-msg="${safeEsc(turnMsgId)}"` : ''} title="${safeEsc(turnTooltip)}">
                  <span class="ac-ct-turn-main">
                    ${renderCollabStatusIconSvg(turnStatus)}
                    <span class="ac-ct-turn-title">${safeEsc(shortTitle)}</span>
                    ${turnUnreadDotHtml}
                  </span>
                  <span class="ac-ct-turn-meta">
                    <span class="ac-ct-turn-num">#${t.turnNumber}</span>
                    ${timeStr ? `<span class="ac-ct-turn-time">${safeEsc(timeStr)}</span>` : ''}
                  </span>
                </button>
              `.trim();
            })
            .join('');
          childrenHtml = `<div class="ac-ct-role-children" role="group" aria-label="${safeEsc(`${grp.roleName} 轮次列表`)}">${childBtnsHtml}</div>`;
        }

        return `
          <div class="ac-ct-role-group is-${safeEsc(roleStatus)}${isExpanded ? ' is-expanded' : ' is-collapsed'}${roleContainsSelected ? ' is-selected' : ''}${roleHasUnread ? ' is-unread' : ''}" data-collab-role-group="${safeEsc(grp.roleId)}" data-lc-role="${safeEsc(grp.roleId)}">
            <div class="ac-ct-role-row">
              ${chevronBtnHtml}
              ${roleBtnHtml}
            </div>
            ${childrenHtml}
          </div>
        `.trim();
      })
      .join('');
    bodyInnerHtml = `<div class="ac-ct-role-tree" role="tree">${roleGroupsHtml}</div>`;
  }

  return `
<aside class="ac-collab-tree-pane" aria-label="协作角色导航树"${batchId ? ` data-collab-batch="${safeEsc(batchId)}"` : ''}>
  <header class="ac-collab-tree-head">
    <div class="ac-collab-tree-summary">
      ${summaryInnerHtml}
    </div>
    <div class="ac-collab-tree-mode-seg" role="tablist" aria-label="排序方式">
      <button type="button" class="ac-ct-mode-btn${mode === 'role' ? ' is-active' : ''}" data-collab-tree-mode="role" role="tab" aria-selected="${mode === 'role' ? 'true' : 'false'}">按角色</button>
      <button type="button" class="ac-ct-mode-btn${mode === 'timeline' ? ' is-active' : ''}" data-collab-tree-mode="timeline" role="tab" aria-selected="${mode === 'timeline' ? 'true' : 'false'}">按时间</button>
    </div>
  </header>
  <div class="ac-collab-tree-body">
    ${bodyInnerHtml}
  </div>
</aside>
  `.trim();
}

const ROLE_CARD_STATUS_LABELS = Object.freeze({
  running: '思考中',
  alert: '待确认',
  cancelled: '已中止',
  failed: '异常',
  blocked: '异常',
  waiting: '待命',
  done: '已回复',
});

function getRoleCardStatusLabel(status, { hasPendingInteraction = false, hasPendingApproval = false } = {}) {
  const st = String(status || 'done').trim().toLowerCase();
  if (st === 'alert' && hasPendingInteraction && !hasPendingApproval) {
    return '待交互';
  }
  return ROLE_CARD_STATUS_LABELS[st] || '已回复';
}

function getSubagentOwnerRoleId(s) {
  if (!s || typeof s !== 'object') return '';
  return String(
    s.ownerRoleId || s.owner_role_id || s.defaultRoleId || s.default_role_id || s.roleId || ''
  ).trim();
}

function getSubagentStatusMeta(s) {
  const archived = Boolean(s?.archived);
  const rawState = String(s?.subagentState || s?.state || '').trim().toLowerCase();
  const source = String(s?.subagentSource || '').trim().toLowerCase();
  const isRunning = !archived && (rawState === 'running' || Number(s?.runningCount || 0) > 0);
  const isReadonly = source === 'acp_observed' || rawState === 'readonly';
  const reuseCnt = Math.max(
    0,
    Number(s?.reuseCount ?? s?.subagentReuseCount ?? s?.reuse_count ?? 0) || 0
  );

  if (isRunning) {
    return {
      pillState: 'running',
      iconState: 'running',
      stateText: '运行中',
      statusPillCls: 'running',
      isRunning: true,
      isCached: false,
      isReadonly,
      reuseCnt,
    };
  }
  if (isReadonly) {
    return {
      pillState: 'readonly',
      iconState: 'done',
      stateText: '只读',
      statusPillCls: 'done',
      isRunning: false,
      isCached: false,
      isReadonly: true,
      reuseCnt,
    };
  }
  if (rawState === 'stopped' || rawState === 'cancelled' || rawState === 'terminated') {
    return {
      pillState: 'stopped',
      iconState: 'cancelled',
      stateText: '已中止',
      statusPillCls: 'cancelled',
      isRunning: false,
      isCached: false,
      isReadonly: false,
      reuseCnt,
    };
  }
  if (rawState === 'failed' || rawState === 'error') {
    return {
      pillState: 'failed',
      iconState: 'failed',
      stateText: '异常',
      statusPillCls: 'failed',
      isRunning: false,
      isCached: false,
      isReadonly: false,
      reuseCnt,
    };
  }
  return {
    pillState: 'standby',
    iconState: 'waiting',
    stateText: '待命缓存',
    statusPillCls: 'waiting',
    isRunning: false,
    isCached: !archived && (rawState === 'standby' || rawState === 'cached' || rawState === ''),
    isReadonly: false,
    reuseCnt,
  };
}

function filterAndSortRoleSubagents(subagents = [], roleId = '') {
  const list = Array.isArray(subagents) ? subagents : [];
  const rid = String(roleId || '').trim();
  if (!rid) return [];
  const rank = (s) => {
    const meta = getSubagentStatusMeta(s);
    if (meta.isRunning) return 0;
    if (meta.pillState === 'standby') return 1;
    if (meta.isReadonly) return 2;
    return 3;
  };
  return list
    .filter((s) => s && typeof s === 'object' && !s.archived && String(s.subagentState || s.state || '').trim().toLowerCase() !== 'archived')
    .filter((s) => getSubagentOwnerRoleId(s) === rid)
    .slice()
    .sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      const ta = Date.parse(a.updatedAt || a.createdAt || '') || 0;
      const tb = Date.parse(b.updatedAt || b.createdAt || '') || 0;
      return tb - ta;
    });
}

function resolveUserAvatarInitial(userSenderName) {
  const trimmed = String(userSenderName || '').trim();
  return trimmed.slice(0, 1).toUpperCase() || '我';
}

function renderSubagentPillBarHtml(roleGroup, roleSubagents = [], { activeSubagentId = '', esc = defaultEsc } = {}) {
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const roleId = String(roleGroup?.roleId || '').trim();
  const roleName = String(roleGroup?.roleName || roleId || '角色').trim();
  const activeId = String(activeSubagentId || '').trim();

  const pillsHtml = (Array.isArray(roleSubagents) ? roleSubagents : [])
    .map((sub) => {
      const subId = String(sub?.id || '').trim();
      if (!subId) return '';
      const meta = getSubagentStatusMeta(sub);
      const isCurrentSub = Boolean(activeId && activeId === subId);
      const displayName = String(sub.name || sub.subagentRoleKey || '子代理').trim();
      const titleText = `${sub.name || subId} · ${meta.stateText}${meta.reuseCnt > 0 ? ` · 已复用 ${meta.reuseCnt} 次` : ''}`;
      return `
        <button type="button"
          class="ac-rs-sub-pill is-${safeEsc(meta.pillState)}${isCurrentSub ? ' is-active' : ''}"
          data-collab-open-subagent="${safeEsc(subId)}"
          data-collab-sub-owner="${safeEsc(roleId)}"
          title="${safeEsc(titleText)}">
          ${renderCollabStatusIconSvg(meta.iconState)}
          <span class="ac-rs-sub-pill-name">${safeEsc(displayName)}</span>
          ${meta.reuseCnt > 0 ? `<span class="ac-rs-sub-reuse">×${meta.reuseCnt}</span>` : ''}
        </button>
      `.trim();
    })
    .filter(Boolean)
    .join('');

  return `
    <div class="ac-rs-sub-bar" data-collab-sub-bar="${safeEsc(roleId)}">
      <span class="ac-rs-sub-bar-label">子代理</span>
      ${pillsHtml}
      <button type="button" class="ac-rs-sub-add-btn" data-collab-spawn-subagent="${safeEsc(roleId)}" title="${safeEsc(`为 ${roleName} 新建或唤醒子代理`)}">+ 派发子代理</button>
    </div>
  `.trim();
}

function isCancelledCollabNode(node, msg = null, failure = null) {
  const pm = msg || node?.msg || node?.msgs?.[0] || null;
  const pmSt = String(pm?.status || '').trim().toLowerCase();
  const nodeSt = String(node?.status || '').trim().toLowerCase();
  const failCat = String(failure?.category || node?.failureDiagnosis?.category || '').trim().toLowerCase();
  return pmSt === 'cancelled' || nodeSt === 'cancelled' || failCat === 'cancelled';
}

function formatShortModelName(rawModel, maxLen = 20) {
  const s = String(rawModel || '').trim();
  if (!s || s === '默认模型') return '';
  const stripped = s.includes('/') ? s.slice(s.lastIndexOf('/') + 1).trim() : s;
  if (!stripped) return '';
  return stripped.length <= maxLen ? stripped : `${stripped.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function resolveRoleCardPreview(roleStatus, { runningTurn = null, alertTurn = null, latestTurn = null } = {}) {
  const clip = (txt, maxLen = 68) => {
    const s = String(txt || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.length <= maxLen ? s : `${s.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
  };
  const isCleanCandidate = (txt) => {
    const s = String(txt || '').trim();
    if (!s) return false;
    if (isRunningPlaceholderContent(s)) return false;
    if (isGenericSectionHeading(s)) return false;
    if (isMostlyEnglishProcessNarration(s)) return false;
    return true;
  };

  if (roleStatus === 'running' && runningTurn?.node) {
    const rn = runningTurn.node;
    const trace = extractLiveTraceSnippet(rn.msg, 64);
    if (isCleanCandidate(trace)) return clip(trace, 68);
    const live = trimCleanDisplaySnippet(rn.liveText || '', 64);
    if (isCleanCandidate(live)) return clip(live, 68);
    return '正在思考处理…';
  }

  if (roleStatus === 'alert' && alertTurn?.node) {
    const an = alertTurn.node;
    const alertTxt = trimCleanDisplaySnippet(an.liveText || an.summary || '', 64);
    if (isCleanCandidate(alertTxt)) return clip(alertTxt, 68);
    return '等待你的确认';
  }

  if (roleStatus === 'cancelled') {
    const cn = latestTurn?.node || null;
    const cancelContent = cn?.msg?.content ? trimCleanDisplaySnippet(cn.msg.content, 64) : '';
    if (isCleanCandidate(cancelContent)) return clip(cancelContent, 68);
    return '已手动中止';
  }

  if ((roleStatus === 'failed' || roleStatus === 'blocked') && latestTurn?.node) {
    const fn = latestTurn.node;
    if (isCancelledCollabNode(fn)) {
      const cancelContent = fn.msg?.content ? trimCleanDisplaySnippet(fn.msg.content, 64) : '';
      if (isCleanCandidate(cancelContent)) return clip(cancelContent, 68);
      return '已手动中止';
    }
    const badge = String(fn.failureDiagnosis?.shortBadge || '').trim();
    if (badge && !isRunningPlaceholderContent(badge)) return clip(badge, 68);
    const failTxt = trimCleanDisplaySnippet(fn.liveText || fn.summary || '', 64);
    if (isCleanCandidate(failTxt)) return clip(failTxt, 68);
    return '执行异常';
  }

  const ln = latestTurn?.node || null;
  if (!ln) return '已完成回复';

  const candidates = [
    String(ln.summary || '').trim(),
    ln.msg?.content ? extractLiveTurnConclusion(ln.msg.content, 64) : '',
    resolveTreeTurnTitle(ln, 64),
    trimCleanDisplaySnippet(ln.liveText || '', 64),
  ];
  for (const cand of candidates) {
    const cleaned = trimCleanDisplaySnippet(cand, 68) || clip(cand, 68);
    if (isCleanCandidate(cleaned)) return clip(cleaned, 68);
  }
  return '已完成回复';
}

/**
 * 3.8 Group live channel collaboration nodes by roleId in chronological order per role,
 *     sorted with running roles first, alert roles next, then most recently active descending.
 */
export function groupLiveCollabNodesByRole(nodes = []) {
  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  if (list.length === 0) return [];

  const groupMap = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const node = list[i];
    const rid = String(node.roleId || node.roleName || `role_${i}`).trim();
    if (!groupMap.has(rid)) {
      groupMap.set(rid, {
        roleId: rid,
        roleName: String(node.roleName || rid),
        roleObj: node.roleObj || null,
        avatarUrl: String(node.avatarUrl || node.roleObj?.avatarUrl || node.roleObj?.avatar || '').trim(),
        roleTurns: [],
      });
    }
    const grp = groupMap.get(rid);
    if (!grp.roleObj && node.roleObj) grp.roleObj = node.roleObj;
    if (!grp.avatarUrl) {
      const av = String(node.avatarUrl || node.roleObj?.avatarUrl || node.roleObj?.avatar || '').trim();
      if (av) grp.avatarUrl = av;
    }
    grp.roleTurns.push({ node, orderIdx: i, turnNumber: grp.roleTurns.length + 1 });
  }

  const groups = [...groupMap.values()].map((grp) => {
    const hasRunning = grp.roleTurns.some((t) => t.node.status === 'running');
    const hasAlert = grp.roleTurns.some((t) => t.node.status === 'alert');
    const hasPendingApproval = grp.roleTurns.some((t) => Boolean(getUnresolvedPendingApproval(t.node?.msg)));
    const hasPendingInteraction = grp.roleTurns.some((t) => Boolean(t.node?.hasPendingInteraction));
    const latestTurn = grp.roleTurns[grp.roleTurns.length - 1];
    const latestTurnNode = latestTurn?.node || null;
    const roleStatus = hasRunning
      ? 'running'
      : hasAlert
        ? 'alert'
        : isCancelledCollabNode(latestTurnNode)
          ? 'cancelled'
          : String(latestTurnNode?.status || 'done');

    let totalTools = 0;
    let modelName = '';
    let latestContextTokens = 0;
    for (const t of grp.roleTurns) {
      const n = t.node;
      const counted = countNodeToolCalls(n);
      const explicitCount =
        n.toolCount !== undefined && n.toolCount !== null && Number.isFinite(Number(n.toolCount))
          ? Number(n.toolCount)
          : 0;
      const tc = Math.max(explicitCount, counted);
      if (tc > 0) totalTools += tc;
      const mName = String(n.modelUsed || n.msg?.meta?.modelUsed || n.msg?.model || '').trim();
      if (mName) modelName = mName;
      const usage = extractDetailedUsage(n.msg || n);
      const turnTok = Number(usage?.totalTokens || usage?.inputTokens || n.tokens || 0);
      if (Number.isFinite(turnTok) && turnTok > 0) latestContextTokens = turnTok;
    }

    const latestNode = latestTurn?.node || null;
    const latestTimeRaw =
      latestNode?.msg?.updatedAt ||
      latestNode?.msg?.createdAt ||
      latestNode?.updatedAt ||
      latestNode?.createdAt ||
      '';
    const latestStepIndex = Number.isFinite(Number(latestNode?.stepIndex))
      ? Number(latestNode.stepIndex)
      : latestTurn?.orderIdx ?? 0;

    return {
      ...grp,
      hasRunning,
      hasAlert,
      hasPendingApproval,
      hasPendingInteraction,
      latestTurn,
      roleStatus,
      totalTools,
      latestContextTokens,
      latestTimeRaw,
      modelName,
      latestStepIndex,
      latestOrderIdx: latestTurn?.orderIdx ?? 0,
    };
  });

  groups.sort((a, b) => {
    if (a.hasRunning !== b.hasRunning) return a.hasRunning ? -1 : 1;
    if (a.hasAlert !== b.hasAlert) return a.hasAlert ? -1 : 1;
    if (b.latestStepIndex !== a.latestStepIndex) return b.latestStepIndex - a.latestStepIndex;
    return b.latestOrderIdx - a.latestOrderIdx;
  });

  return groups;
}

/**
 * 3.8.1 Left Role Card Rail for Live Channel Collaboration.
 *       Renders one standalone rich Role Card per participating role (no nested buttons, no turn splitting).
 */
export function renderCollabRoleCardRailHtml(nodes = [], opts = {}) {
  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  if (list.length === 0) return '';

  const {
    batchId = '',
    keyPrefix = '',
    selectedRoleId = '',
    selectedNodeKey = '',
    unreadMsgIds = null,
    subagents = [],
    renderRoleAvatar = null,
    fmtClock = defaultFmtClock,
    esc = defaultEsc,
  } = opts || {};

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeFmtClock = typeof fmtClock === 'function' ? fmtClock : defaultFmtClock;
  const unreadSet = toStringSet(unreadMsgIds);

  const subagentsByRole = new Map();
  let totalRunningSubs = 0;
  if (Array.isArray(subagents)) {
    for (const s of subagents) {
      if (!s || typeof s !== 'object' || s.archived) continue;
      const rawSt = String(s.subagentState || s.state || '').trim().toLowerCase();
      if (rawSt === 'archived') continue;
      const ownerId = getSubagentOwnerRoleId(s);
      if (ownerId) {
        if (!subagentsByRole.has(ownerId)) subagentsByRole.set(ownerId, []);
        subagentsByRole.get(ownerId).push(s);
      }
      if (rawSt === 'running' || Number(s.runningCount || 0) > 0) {
        totalRunningSubs += 1;
      }
    }
  }

  const groups = groupLiveCollabNodesByRole(list);
  if (groups.length === 0) return '';

  const matchesSelected = (n) => {
    if (!selectedNodeKey || !n) return false;
    const fk = `${keyPrefix}${n.key}`;
    return (
      selectedNodeKey === fk ||
      (!keyPrefix && selectedNodeKey === n.key) ||
      (n.msgId && selectedNodeKey === n.msgId) ||
      (n.msg?.id && selectedNodeKey === String(n.msg.id))
    );
  };

  const isTurnUnread = (n) => {
    if (!n || unreadSet.size === 0 || n.status === 'running') return false;
    const mid = String(n.msgId || n.msg?.id || '').trim();
    return Boolean(mid && unreadSet.has(mid));
  };

  const reqRoleId = String(selectedRoleId || '').trim();
  let activeRoleId = '';
  if (reqRoleId && groups.some((g) => g.roleId === reqRoleId)) {
    activeRoleId = reqRoleId;
  } else if (selectedNodeKey) {
    const matchedGroup = groups.find((g) => g.roleTurns.some((t) => matchesSelected(t.node)));
    if (matchedGroup) activeRoleId = matchedGroup.roleId;
  }
  if (!activeRoleId) {
    activeRoleId = groups[0].roleId;
  }

  const runningRoleCount = groups.filter((g) => g.hasRunning).length;
  const roleCount = groups.length;
  const totalTurns = list.length;

  let totalUnreadCount = 0;
  const unreadCountByRole = new Map();
  for (const grp of groups) {
    const cnt = grp.roleTurns.filter((t) => isTurnUnread(t.node)).length;
    unreadCountByRole.set(grp.roleId, cnt);
    totalUnreadCount += cnt;
  }

  const subRunningSummarySuffix = totalRunningSubs > 0 ? ` · ${totalRunningSubs} 子代理运行中` : '';
  const summaryInnerHtml =
    runningRoleCount > 0
      ? `<span class="ac-collab-rail-stat is-live"><span class="ac-ct-live-dot" aria-hidden="true"></span><span>${safeEsc(`${runningRoleCount} 思考中`)}</span></span><span class="ac-collab-rail-sub">${safeEsc(`${roleCount} 角色 · ${totalTurns} 轮${subRunningSummarySuffix}`)}</span>`
      : `<span class="ac-collab-rail-stat">${safeEsc(`${roleCount} 个角色`)}</span><span class="ac-collab-rail-sub">${safeEsc(`共 ${totalTurns} 轮对话${subRunningSummarySuffix}`)}</span>`;

  const railUnreadHtml =
    totalUnreadCount > 0
      ? `<span class="ac-collab-rail-unread" title="${safeEsc(`有 ${totalUnreadCount} 条未读新回复`)}">${safeEsc(`${totalUnreadCount} 新回复`)}</span>`
      : '';

  const cardsHtml = groups
    .map((grp) => {
      const { roleTurns, roleStatus, latestTurn } = grp;
      const isRoleSelected = grp.roleId === activeRoleId;
      const runningTurn = [...roleTurns].reverse().find((t) => t.node.status === 'running') || null;
      const alertTurn = [...roleTurns].reverse().find((t) => t.node.status === 'alert') || null;
      const targetTurn = runningTurn || alertTurn || latestTurn;
      const activeNode = targetTurn.node;
      const roleTargetFullKey = `${keyPrefix}${activeNode.key}`;
      const roleTargetMsgId = String(activeNode.msgId || activeNode.msg?.id || '').trim();
      const statusShortLabel = getRoleCardStatusLabel(roleStatus, {
        hasPendingInteraction: Boolean(grp.hasPendingInteraction),
        hasPendingApproval: Boolean(grp.hasPendingApproval),
      });

      const roleArg = grp.roleObj || activeNode.roleObj || {
        id: grp.roleId,
        name: grp.roleName,
        avatarUrl: grp.avatarUrl || activeNode.avatarUrl || '',
      };
      const avatarHtml =
        typeof renderRoleAvatar === 'function'
          ? renderRoleAvatar(roleArg, 'sm')
          : defaultRenderRoleAvatar(roleArg, 'sm', safeEsc);

      const roleUnreadCount = unreadCountByRole.get(grp.roleId) || 0;
      let unreadBadgeHtml = '';
      if (roleUnreadCount === 1) {
        unreadBadgeHtml = '<span class="ac-cr-unread-badge is-dot" title="有 1 条新回复" aria-label="有 1 条新回复"></span>';
      } else if (roleUnreadCount > 1) {
        unreadBadgeHtml = `<span class="ac-cr-unread-badge is-count" title="${safeEsc(`有 ${roleUnreadCount} 条新回复`)}" aria-label="${safeEsc(`有 ${roleUnreadCount} 条新回复`)}">${roleUnreadCount > 9 ? '9+' : roleUnreadCount}</span>`;
      }

      const previewText = resolveRoleCardPreview(roleStatus, { runningTurn, alertTurn, latestTurn });
      const shortModel = formatShortModelName(grp.modelName, 18);
      const metaParts = [
        `共 ${roleTurns.length} 轮`,
        grp.totalTools > 0 ? `${grp.totalTools} 工具` : '',
        shortModel,
      ].filter(Boolean);
      const metaText = metaParts.join(' · ');
      const timeStr = fmtTreeTime(grp.latestTimeRaw, safeFmtClock);

      const roleSubs = subagentsByRole.get(grp.roleId) || [];
      const subRunning = roleSubs.filter(
        (s) => s.subagentState === 'running' || s.state === 'running' || Number(s.runningCount || 0) > 0
      ).length;
      const subCached = roleSubs.filter(
        (s) =>
          !s.archived &&
          !(s.subagentState === 'running' || s.state === 'running' || Number(s.runningCount || 0) > 0) &&
          (s.subagentState === 'standby' || s.state === 'standby')
      ).length;
      const ctxTokNum = Number(grp.latestContextTokens || 0);
      const ctxTokText = ctxTokNum > 0 ? defaultFmtTokens(ctxTokNum) : '';
      const modelLower = String(grp.modelName || '').toLowerCase();
      const ctxMaxNum = /gemini|2\.5|3-pro|3\.1/.test(modelLower)
        ? 1000000
        : /claude|sonnet|opus|haiku|gpt-5/.test(modelLower)
          ? 200000
          : 128000;
      const ctxMaxText = defaultFmtTokens(ctxMaxNum);
      const ctxPct = ctxTokNum > 0 ? Math.min(100, Math.max(2, Math.round((ctxTokNum / ctxMaxNum) * 100))) : 0;
      const ctxTone = ctxPct >= 85 ? 'is-danger' : ctxPct >= 65 ? 'is-warn' : 'is-ok';
      const ctxBarHtml =
        ctxTokNum > 0
          ? `
          <div class="ac-cr-ctx-meter" title="${safeEsc(`上下文占用 ${ctxTokText} / ${ctxMaxText} (${ctxPct}%)`)}">
            <div class="ac-cr-ctx-track"><span class="ac-cr-ctx-fill ${ctxTone}" style="width:${ctxPct}%"></span></div>
            <span class="ac-cr-ctx-val">${safeEsc(`${ctxTokText}/${ctxMaxText}`)}</span>
          </div>
          `.trim()
          : '';
      const subStripHtml =
        subRunning > 0 || subCached > 0
          ? `
          <div class="ac-cr-sub-strip">
            ${subRunning > 0 ? `<span class="ac-cr-sub-badge is-running">${renderCollabStatusIconSvg('running')}<span>子代理 ${subRunning} 运行中</span></span>` : ''}
            ${subCached > 0 ? `<span class="ac-cr-sub-badge is-cached"><span>缓存 ${subCached}</span></span>` : ''}
          </div>
          `.trim()
          : '';

      return `
        <button type="button"
          class="ac-cr-card is-${safeEsc(roleStatus)}${isRoleSelected ? ' is-active' : ''}${roleUnreadCount > 0 ? ' is-unread' : ''}"
          role="listitem"
          aria-current="${isRoleSelected ? 'true' : 'false'}"
          data-collab-select-role="${safeEsc(grp.roleId)}"
          data-mc-modal-switch="${safeEsc(roleTargetFullKey)}"
          ${roleTargetMsgId ? `data-collab-msg="${safeEsc(roleTargetMsgId)}"` : ''}
          title="${safeEsc(`${grp.roleName} · 共 ${roleTurns.length} 轮（${statusShortLabel}）`)}">
          <div class="ac-cr-top">
            <span class="ac-cr-avatar${roleStatus === 'running' ? ' is-pulsing' : ''}">${avatarHtml}</span>
            <div class="ac-cr-ident">
              <span class="ac-cr-name">${safeEsc(grp.roleName)}</span>
            </div>
            <div class="ac-cr-badges">
              ${unreadBadgeHtml}
              <span class="ac-cr-status-pill is-${safeEsc(roleStatus)}">${renderCollabStatusIconSvg(roleStatus)}<span>${safeEsc(statusShortLabel)}</span></span>
            </div>
          </div>
          <div class="ac-cr-preview">${safeEsc(previewText)}</div>
          ${ctxBarHtml}
          ${subStripHtml}
          <div class="ac-cr-foot">
            <span class="ac-cr-meta">${safeEsc(metaText)}</span>
            ${timeStr ? `<span class="ac-cr-time">${safeEsc(timeStr)}</span>` : ''}
          </div>
        </button>
      `.trim();
    })
    .join('');

  return `
<aside class="ac-collab-role-rail" aria-label="参与角色列表"${batchId ? ` data-collab-batch="${safeEsc(batchId)}"` : ''}>
  <header class="ac-collab-rail-head">
    <div class="ac-collab-rail-summary">
      ${summaryInnerHtml}
    </div>
    ${railUnreadHtml}
  </header>
  <div class="ac-collab-rail-body" role="list">
    ${cardsHtml}
  </div>
</aside>
  `.trim();
}

/**
 * Condense user questions, chief dispatches, or peer handoff context into concise,
 * human-readable Chinese/plain text without AI prompt boilerplate or Markdown/JSON noise.
 */
export function condenseContextForHuman(rawText, { kind = 'handoff', maxLen = kind === 'user' ? 220 : 130 } = {}) {
  const limit = Number.isFinite(Number(maxLen)) && Number(maxLen) > 0 ? Math.floor(Number(maxLen)) : kind === 'user' ? 220 : 130;
  let text = String(rawText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text || isRunningPlaceholderContent(text)) return '';

  const clipClean = (s, cap) => {
    const cleaned = String(s || '')
      .replace(/([：:])\s+/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return '';
    return cleaned.length <= cap ? cleaned : `${cleaned.slice(0, Math.max(1, cap - 1)).trimEnd()}…`;
  };

  // Remove fenced code blocks (closed and unclosed trailing)
  text = text.replace(/```[\s\S]*?```/g, '\n').replace(/```[\s\S]*$/g, '\n');

  if (kind === 'user') {
    // Strip standalone JSON blocks if any
    text = text.replace(/^\s*\{[\s\S]*?"[^"\n]+"\s*:[\s\S]*?\}\s*$/gm, '\n');
    // Lightly clean markdown syntax while preserving natural user wording
    let userClean = text
      .replace(/\[`?([^\]`\n]{1,120})`?\]\((?:file:\/\/|https?:\/\/|\/)[^\s)<>"]+\)/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*>\s*/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
    // Strip leading punctuation + @角色名 mentions ONLY if actual question text remains
    const strippedMention = userClean
      .replace(/^(?:[;；,，\s]*@[\u4e00-\u9fffA-Za-z0-9_\-.]{1,24}[,，:：\s]*)+/, '')
      .replace(/^[;；,，:：\s]+/, '')
      .trim();
    if (strippedMention) {
      userClean = strippedMention;
    }
    return clipClean(userClean, limit);
  }

  // Strip leading English AI preamble first
  text = stripLeadingEnglishPreamble(text);
  if (!text || isRunningPlaceholderContent(text)) return '';

  // Remove standalone multi-line JSON objects/arrays and inline JSON payloads with quoted keys
  text = text
    .replace(/^\s*\{[\s\S]*?"[^"\n]+"\s*:[\s\S]*?\}\s*$/gm, '\n')
    .replace(/^\s*\[[\s\S]*?\{[\s\S]*?"[^"\n]+"\s*:[\s\S]*?\}[\s\S]*?\]\s*$/gm, '\n')
    .replace(/\{[^{}\n]{2,400}"[^"\n]{1,40}"\s*:[^{}\n]{1,400}\}/g, ' ');

  const BOILERPLATE_SECTION_HEADER_RE =
    /^(?:【\s*(?:系统指令|输出格式|回复格式|格式要求|输出要求|注意事项|注意|执行约束|约束条件|角色设定|角色指令|禁止事项|回答要求|提示词|规则|约束)\s*】\s*[:：]?|(?:系统指令|输出格式|回复格式|格式要求|输出要求|注意事项|执行约束|约束条件|角色设定|角色指令|禁止事项|回答要求)\s*[:：])\s*(.*)$/;
  const SUBSTANTIVE_SECTION_HEADER_RE =
    /^(?:【\s*(?:任务目标|任务要求|任务背景|任务说明|上下文|背景信息|背景|要求|交接摘要|交接信息|交接上下文|派发说明|派发指令|核心结论|结论|总结|摘要|问题|目标|行动项|补充说明|参考信息)\s*】\s*[:：]?|(?:任务目标|任务要求|任务背景|交接摘要|核心结论|派发说明)\s*[:：])\s*(.*)$/;
  const BRACKET_AI_TAG_RE =
    /^\s*(?:\[(?:handoff|dispatch|task|context|system|instruction|meta|note|summary|plan|steward|role|prompt|output|format|json)[^\]]*\]\s*)+/i;
  const LEADING_MENTION_RE = /^(?:[;；,，\s]*@[\u4e00-\u9fffA-Za-z0-9_\-.]{1,24}[,，:：\s]*)+/;
  const PURE_INTRO_LINE_RE =
    /^(?:以下是|下面是|以上是)[^。\n]{0,28}(?:上下文|背景|信息|内容|结果|摘要|要求|说明|规范|指令|约束|目标)\s*[:：]?\s*$/;
  const BOILERPLATE_INSTRUCTION_LINE_RE =
    /^(?:请)?(?:严格按照|遵循以下|注意以下|直接输出|仅返回|必须使用|严禁|不要输出|不要包含|切勿|务必保持|请用中文(?:简洁|清晰|直接)?(?:回复|回答|输出)|回复(?:时请|必须|请勿)|输出(?:时请|必须|格式)|仅输出|只输出)/;

  const rawLines = text.split('\n');
  const keptLines = [];
  const seenKeys = new Set();
  let inBoilerplateSection = false;

  for (const rawLine of rawLines) {
    const trimmedRaw = rawLine.trim();
    if (!trimmedRaw) {
      inBoilerplateSection = false;
      continue;
    }

    // Skip markdown table rows & raw JSON lines
    if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(trimmedRaw)) continue;
    if (/^\|.*\|$/.test(trimmedRaw)) continue;
    if (/^[{}\[\],]+$/.test(trimmedRaw)) continue;
    if (/^"[^"\n]{1,40}"\s*:/.test(trimmedRaw)) continue;

    // Strip leading markdown structural syntax (headings, quotes, lists)
    const isListLine = /^(?:[-*+•▪▸◦]|(?:\d{1,2}[.)、]))\s+/.test(trimmedRaw);
    let line = trimmedRaw
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^(?:[-*+•▪▸◦]|(?:\d{1,2}[.)、]))\s+/, '')
      .replace(BRACKET_AI_TAG_RE, '')
      .trim();

    if (!line) continue;

    // Strip inline markdown formatting
    line = line
      .replace(/\[`?([^\]`\n]{1,120})`?\]\((?:file:\/\/|https?:\/\/|\/)[^\s)<>"]+\)/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/<br\s*\/?>/gi, ' ')
      .trim();

    // Detect boilerplate vs substantive section headers
    if (BOILERPLATE_SECTION_HEADER_RE.test(line)) {
      inBoilerplateSection = true;
      continue;
    }

    const subHeaderMatch = SUBSTANTIVE_SECTION_HEADER_RE.exec(line);
    if (subHeaderMatch) {
      inBoilerplateSection = false;
      line = String(subHeaderMatch[1] || '').trim();
      if (!line) continue;
    }

    if (inBoilerplateSection) {
      const isRoleplayLine = /^(?:请你?|你)(?:现在)?(?:作为|扮演|担任|是)(?:一名|一位|一个)?[^，,。:：\n]{1,26}[。！!]?$/.test(line);
      if (isListLine || BOILERPLATE_INSTRUCTION_LINE_RE.test(line) || isRoleplayLine) {
        continue;
      }
      // Substantive non-list prose resets boilerplate section immediately
      inBoilerplateSection = false;
    }

    // Strip leading @角色名 mentions & AI framing prefixes iteratively
    for (let pass = 0; pass < 3; pass += 1) {
      const before = line;
      line = line
        .replace(BRACKET_AI_TAG_RE, '')
        .replace(LEADING_MENTION_RE, '')
        .replace(/^(?:请你?|你)(?:现在)?(?:作为|扮演|担任|是)(?:一名|一位|一个)?[^，,。:：\n]{1,26}[，,。:：\s]+/, '')
        .replace(/^(?:请)?(?:根据|结合|基于|参考)(?:以上|上述|下面|以下|前面)[^，,。:：\n]{0,22}[，,:：\s]+/, '')
        .replace(/^请(?:严格)?(?:按照|遵循|依据|参照)(?:以下|上述)?[^，,。:：\n]{0,24}[，,:：\s]+/, '')
        .replace(/^[;；,，:：\s]+/, '')
        .trim();
      if (line === before) break;
    }

    if (!line) continue;
    if (PURE_INTRO_LINE_RE.test(line)) continue;
    if (BOILERPLATE_INSTRUCTION_LINE_RE.test(line)) continue;
    if (/^(?:请你?|你)(?:现在)?(?:作为|扮演|担任|是)(?:一名|一位|一个)?[^，,。:：\n]{1,26}[。！!]?$/.test(line)) continue;
    if (isRunningPlaceholderContent(line)) continue;
    if (isGenericSectionHeading(line)) continue;
    if (isMostlyEnglishProcessNarration(line)) continue;

    // Strip leftover inline English preamble if present at start of line
    line = stripLegacyEnglishNarration(line);
    if (!line || isRunningPlaceholderContent(line) || isGenericSectionHeading(line)) continue;

    const dedupKey = line.replace(/\s+/g, '').toLowerCase();
    if (!dedupKey || seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    keptLines.push(line);
  }

  if (keptLines.length === 0) return '';

  // Pick 1-2 natural human-readable sentences up to `limit`
  const sentences = [];
  for (const ln of keptLines) {
    const parts = ln
      .split(/(?<=[。！？!?])\s*/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const p of parts) {
      if (BOILERPLATE_INSTRUCTION_LINE_RE.test(p)) continue;
      if (isGenericSectionHeading(p) || isRunningPlaceholderContent(p)) continue;
      sentences.push(p);
      if (sentences.length >= 2) break;
    }
    if (sentences.length >= 2) break;
  }

  if (sentences.length === 0) return clipClean(keptLines[0], limit);

  let combined = sentences[0];
  if (sentences.length > 1) {
    const sep = /[。！？!?.]$/.test(combined) ? '' : '；';
    const candidate = `${combined}${sep}${sentences[1]}`;
    if (candidate.length <= limit) {
      combined = candidate;
    } else if (combined.length < Math.floor(limit * 0.55)) {
      combined = candidate;
    }
  }

  return clipClean(combined, limit);
}

/**
 * 3.8.15 T3 Code style Drill-Down Subagent Session View for a role's subagent.
 */
export function renderCollabSubagentDrillViewHtml(subagent, opts = {}) {
  if (!subagent || typeof subagent !== 'object') return '';

  const {
    roleGroup = null,
    roleSubagents = [],
    messages = [],
    activeSubagentMessages = null,
    subagentLoading = false,
    subagentSending = false,
    backLabel = '',
    batchId = '',
    busyRedlineMsgIds = new Set(),
    renderRoleAvatar = null,
    renderMarkdownLite = null,
    renderGenUiForMsg = null,
    renderHtmlPreviewForMsg = null,
    renderAttachmentsForMsg = null,
    extractUnifiedThinkingData = null,
    fmtClock = defaultFmtClock,
    esc = defaultEsc,
  } = opts || {};

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeFmtClock = typeof fmtClock === 'function' ? fmtClock : defaultFmtClock;

  const subId = String(subagent.id || '').trim();
  const ownerRoleId = String(roleGroup?.roleId || getSubagentOwnerRoleId(subagent) || 'chief').trim();
  const ownerRoleName = String(
    roleGroup?.roleName || BUILTIN_ROLE_NAMES[ownerRoleId] || ownerRoleId || '主角色'
  ).trim();
  const subTitle = String(subagent.name || subagent.subagentRoleKey || subId || '子代理').trim();
  const meta = getSubagentStatusMeta(subagent);
  const isSubRunning = meta.isRunning;
  const isReadonly = meta.isReadonly;
  const isObserved = String(subagent.subagentSource || '').trim().toLowerCase() === 'acp_observed';
  const rawModel = String(subagent.model || subagent.modelId || subagent.meta?.modelUsed || '').trim();
  const shortModel = formatShortModelName(rawModel, 22);
  const subSummary = String(subagent.subagentSummary || subagent.summary || '').trim();

  const effectiveRoleGroup = roleGroup || { roleId: ownerRoleId, roleName: ownerRoleName };
  const siblingList =
    Array.isArray(roleSubagents) && roleSubagents.length > 0 ? roleSubagents : [subagent];
  const subBarHtml = renderSubagentPillBarHtml(effectiveRoleGroup, siblingList, {
    activeSubagentId: subId,
    esc: safeEsc,
  });

  const subRoleArg = {
    id: ownerRoleId,
    name: subTitle,
    avatarUrl: String(subagent.avatarUrl || roleGroup?.avatarUrl || roleGroup?.roleObj?.avatarUrl || '').trim(),
  };
  const subAvatarHtml =
    typeof renderRoleAvatar === 'function'
      ? renderRoleAvatar(subRoleArg, 'xs')
      : defaultRenderRoleAvatar(subRoleArg, 'xs', safeEsc);

  const subActionHtml = isSubRunning
    ? `<button type="button" class="ac-split-action-btn is-danger" data-collab-stop-subagent="${safeEsc(subId)}">停止</button>`
    : !isReadonly
      ? `<button type="button" class="ac-split-action-btn" data-collab-destroy-subagent="${safeEsc(subId)}" title="关闭并清理该子代理缓存">销毁缓存</button>`
      : '';

  const subMsgs = Array.isArray(activeSubagentMessages)
    ? activeSubagentMessages.filter(Boolean)
    : Array.isArray(messages)
      ? messages.filter(Boolean)
      : [];

  let streamBodyHtml = '';
  if (subagentLoading && subMsgs.length === 0) {
    streamBodyHtml =
      '<div class="ac-rs-running-live"><span class="ac-ct-live-dot" aria-hidden="true"></span><span>正在加载子代理对话记录…</span></div>';
  } else if (subMsgs.length > 0) {
    streamBodyHtml = subMsgs
      .map((m, idx) => {
        const mId = String(m.id || `sub-m-${idx}`).trim();
        const mSenderType = String(m.senderType || m.role || '').trim().toLowerCase();
        const mClock = fmtTreeTime(m.updatedAt || m.createdAt || '', safeFmtClock);

        if (mSenderType === 'user' || mSenderType === 'parent' || m.meta?.isParentDispatch) {
          const senderName = String(m.senderName || '').trim();
          const initial = resolveUserAvatarInitial(senderName);
          const isParentDispatch = Boolean(mSenderType === 'parent' || m.meta?.isParentDispatch || idx === 0);
          const badgeLabel = isParentDispatch ? '派发指令' : '追问';
          const cleanText = String(m.content || '').trim();
          return `
            <div class="ac-rs-msg-row is-right" data-sub-msg="${safeEsc(mId)}">
              <span class="ac-rs-row-av is-user" title="${safeEsc(senderName || '杰')}" aria-hidden="true">${safeEsc(initial)}</span>
              <div class="ac-rs-ctx-card is-user-question">
                <div class="ac-rs-ctx-head">
                  <span class="ac-rs-ctx-badge is-user">${safeEsc(badgeLabel)}</span>
                  ${senderName ? `<span class="ac-rs-ctx-sender">${safeEsc(senderName)}</span>` : ''}
                  ${mClock ? `<span class="ac-rs-ctx-time">${safeEsc(mClock)}</span>` : ''}
                </div>
                <div class="ac-rs-ctx-body">${safeEsc(cleanText || '（空指令）')}</div>
              </div>
            </div>
          `.trim();
        }

        const mSt = String(m.status || '').trim().toLowerCase();
        const mIsRunning = mSt === 'running' || mSt === 'queued';
        const rawContent = String(m.content || '').trim();
        const cleanedContent = isRunningPlaceholderContent(rawContent) ? '' : stripLeadingEnglishPreamble(rawContent);
        const genUiHtml =
          typeof renderGenUiForMsg === 'function' ? String(renderGenUiForMsg(m) || '').trim() : '';

        const thinkData =
          typeof extractUnifiedThinkingData === 'function'
            ? extractUnifiedThinkingData(m, { isRunning: mIsRunning })
            : defaultExtractThinkingData(m, { isRunning: mIsRunning });
        const richToolSteps = extractRichToolStepsForModal(
          m,
          Array.isArray(thinkData?.toolSteps) ? thinkData.toolSteps : [],
          { isRunning: mIsRunning }
        );
        const rawThought = String(thinkData?.thoughtText || '').trim();
        const activeTool = richToolSteps.slice().reverse().find((s) => s.status === 'running') || null;
        const activeToolName = String(activeTool?.shortTitle || thinkData?.runningTool?.name || '').trim();

        let thinkFoldHtml = '';
        if (mIsRunning || rawThought || richToolSteps.length > 0) {
          const foldMetaBits = [
            rawThought ? `约 ${rawThought.replace(/\s+/g, '').length} 字` : '',
            richToolSteps.length > 0 ? `${richToolSteps.length} 次工具` : '',
          ].filter(Boolean);
          const foldBodyParts = [];
          if (rawThought) {
            foldBodyParts.push(`<div class="ac-mc-think-prose">${formatThoughtProseHtml(rawThought, safeEsc)}</div>`);
          }
          if (richToolSteps.length > 0) {
            const toolsHtml = richToolSteps
              .map((st, tIdx) => {
                const stStatus = String(st.status || 'done');
                const sym = stStatus === 'running' ? '◌' : stStatus === 'failed' ? '✕' : '✓';
                const dur = Number(st.durationMs) > 0 ? fmtElapsed(st.durationMs) : '';
                const toolKey = `sub-${mId}-${st.callId || tIdx}`;
                return `
                  <details class="ac-mc-tool-item is-${safeEsc(stStatus)}" data-mc-tool-key="${safeEsc(toolKey)}">
                    <summary class="ac-mc-tool-head">
                      <span class="ac-mc-tool-ico" aria-hidden="true">${sym}</span>
                      <span class="ac-mc-tool-badge is-${safeEsc(st.kindKey || 'tool')}">${safeEsc(st.kindLabel || '工具')}</span>
                      <span class="ac-mc-tool-name" title="${safeEsc(st.command || st.shortTitle)}">${safeEsc(st.shortTitle || '工具调用')}</span>
                      ${dur ? `<span class="ac-mc-tool-dur">${safeEsc(dur)}</span>` : ''}
                      <span class="ac-mc-tool-chev" aria-hidden="true">▸</span>
                    </summary>
                    <div class="ac-mc-tool-body">${st.command ? `<pre class="ac-mc-tool-cmd">${safeEsc(st.command)}</pre>` : ''}${st.output ? `<pre class="ac-mc-tool-out">${safeEsc(st.output)}</pre>` : '<div class="ac-mc-tool-empty">无额外输出</div>'}</div>
                  </details>
                `.trim();
              })
              .join('');
            foldBodyParts.push(`<div class="ac-mc-tool-list">${toolsHtml}</div>`);
          }
          thinkFoldHtml = `
            <details class="ac-mc-fold-sec ac-rs-think-fold" data-mc-fold-key="sub-think-${safeEsc(mId)}"${mIsRunning ? ' open' : ''}>
              <summary class="ac-mc-fold-head">
                <span class="ac-mc-fold-chev" aria-hidden="true">▸</span>
                <span class="ac-mc-fold-title">思考与工具</span>
                ${foldMetaBits.length > 0 ? `<span class="ac-mc-fold-meta">${safeEsc(foldMetaBits.join(' · '))}</span>` : ''}
              </summary>
              <div class="ac-mc-fold-body">${foldBodyParts.join('') || '<div class="ac-mc-tool-empty">正在执行…</div>'}</div>
            </details>
          `.trim();
        }

        const htmlPreviewHtml =
          typeof renderHtmlPreviewForMsg === 'function'
            ? String(renderHtmlPreviewForMsg(m, cleanedContent) || '').trim()
            : '';
        const attachmentsHtml =
          typeof renderAttachmentsForMsg === 'function'
            ? String(renderAttachmentsForMsg(m) || '').trim()
            : '';

        let outputHtml = '';
        if (cleanedContent || genUiHtml || htmlPreviewHtml || attachmentsHtml) {
          const rendered = cleanedContent
            ? typeof renderMarkdownLite === 'function'
              ? renderMarkdownLite(cleanedContent, m)
              : defaultRenderMarkdownLite(cleanedContent, safeEsc)
            : '';
          outputHtml = `<div class="ac-rs-output">${rendered ? `<div class="ac-mc-output-md ac-msg-text">${rendered}</div>` : ''}${htmlPreviewHtml}${attachmentsHtml}${genUiHtml ? `<div class="ac-split-genui-wrap">${genUiHtml}</div>` : ''}</div>`;
        } else if (mIsRunning) {
          outputHtml = `<div class="ac-rs-running-live"><span class="ac-ct-live-dot" aria-hidden="true"></span><span>${safeEsc(activeToolName ? `正在执行：${activeToolName}` : '子代理正在生成回复…')}</span></div>`;
        } else {
          outputHtml = '<div class="ac-rs-empty-turn">本轮暂无正文输出。</div>';
        }

        const dshApprovalHtml = renderDshApprovalActionCardHtml(m, { esc: safeEsc });
        const subPendingRedline = getUnresolvedPendingApproval(m);
        const redlineApprovalHtml = subPendingRedline
          ? renderRedlineApprovalActionCardHtml(subPendingRedline, {
              batchId: String(batchId || m.meta?.collabBatchId || '').trim(),
              busyRedlineMsgIds,
              esc: safeEsc,
            })
          : '';
        const subApprovalHtml = [dshApprovalHtml, redlineApprovalHtml].filter(Boolean).join('');

        return `
          <div class="ac-rs-msg-row is-left is-reply-row" data-sub-msg="${safeEsc(mId)}">
            <span class="ac-rs-row-av is-agent">${subAvatarHtml}</span>
            <div class="ac-rs-sub-bubble is-${safeEsc(mIsRunning ? 'running' : mSt || 'done')}">
              <div class="ac-rs-sub-bubble-head">
                <span class="ac-rs-sub-bubble-name">${safeEsc(String(m.senderName || subTitle))}</span>
                ${mClock ? `<span class="ac-rs-turn-time">${safeEsc(mClock)}</span>` : ''}
                ${mIsRunning ? '<span class="ac-mc-fold-badge is-live ac-mc-live-pill"><span class="ac-mc-fold-live-dot" aria-hidden="true"></span><span class="ac-mc-fold-badge-text">运行中</span></span>' : ''}
              </div>
              ${subApprovalHtml}
              ${thinkFoldHtml}
              ${outputHtml}
            </div>
          </div>
        `.trim();
      })
      .join('');
  } else if (isSubRunning) {
    streamBodyHtml = `<div class="ac-rs-running-live"><span class="ac-ct-live-dot" aria-hidden="true"></span><span>${safeEsc(subSummary || '子代理正在运行中，输出将实时呈现…')}</span></div>`;
  } else {
    streamBodyHtml = `<div class="ac-rs-empty-turn">${safeEsc(subSummary || '子代理已就绪，输入指令即可唤醒续聊。')}</div>`;
  }

  const composerHtml = !isObserved
    ? `
      <div class="ac-rs-sub-composer">
        <input type="text" class="ac-rs-sub-input" data-collab-subagent-input="${safeEsc(subId)}" placeholder="${isSubRunning ? '子代理正在运行中，可稍后追问…' : '向该子代理追问（自动唤醒缓存上下文）…'}"${isSubRunning || subagentSending ? ' disabled' : ''} />
        <button type="button" class="ac-rs-sub-send-btn" data-collab-subagent-send="${safeEsc(subId)}"${isSubRunning || subagentSending ? ' disabled' : ''}>${subagentSending ? '发送中…' : '发送'}</button>
      </div>
    `.trim()
    : '';

  const resolvedBackLabel = String(backLabel || '').trim() || `← 返回「${ownerRoleName}」`;

  return `
<div class="ac-rs-sub-view" data-collab-subagent-view="${safeEsc(subId)}">
  <header class="ac-rs-sub-head ac-split-detail-head">
    <div class="ac-rs-sub-head-l">
      <button type="button" class="ac-rs-sub-back-btn" data-collab-close-subagent="1" data-rs-subagent-back="1">${safeEsc(resolvedBackLabel)}</button>
      <span class="ac-rs-sub-title" title="${safeEsc(subTitle)}">${safeEsc(subTitle)}</span>
      <span class="ac-cr-status-pill is-${safeEsc(meta.statusPillCls)}">${renderCollabStatusIconSvg(meta.iconState)}<span>${safeEsc(meta.stateText)}</span></span>
      ${meta.reuseCnt > 0 ? `<span class="ac-rs-sub-reuse-badge">复用 ×${meta.reuseCnt}</span>` : ''}
      ${shortModel ? `<span class="ac-rs-turn-chip" title="${safeEsc(rawModel)}">${safeEsc(shortModel)}</span>` : ''}
    </div>
    <div class="ac-rs-sub-head-actions">
      ${subActionHtml}
    </div>
  </header>
  ${subBarHtml}
  <div class="ac-rs-sub-stream ac-rs-stream ac-split-detail-body" data-collab-subagent-stream="${safeEsc(subId)}">
    ${streamBodyHtml}
  </div>
  ${composerHtml}
</div>
  `.trim();
}

/**
 * 3.8.2 Right Unified Continuous Role Stream Pane for Live Channel Collaboration.
 *       Renders ALL turns of the selected role chronologically in one scrollable stream
 *       with typed absorbed context cards, collapsible turn detail cards, and thinking/tool accordions.
 */
export function renderCollabRoleStreamPaneHtml(mission, roleGroup, opts = {}) {
  if (!roleGroup || !Array.isArray(roleGroup.roleTurns) || roleGroup.roleTurns.length === 0) {
    return '';
  }

  const {
    batchId = '',
    keyPrefix = '',
    selectedMsgId = '',
    messages = null,
    roles = null,
    unreadMsgIds = null,
    subagents = [],
    activeSubagentId = '',
    activeSubagentMessages = [],
    subagentLoading = false,
    subagentSending = false,
    retryingStepKeys = new Set(),
    busyRedlineMsgIds = new Set(),
    renderRoleAvatar = null,
    renderMarkdownLite = null,
    renderGenUiForMsg = null,
    renderHtmlPreviewForMsg = null,
    renderAttachmentsForMsg = null,
    extractUnifiedThinkingData = null,
    resolveMessageUsageTokens = null,
    fmtClock = defaultFmtClock,
    fmtTokens = defaultFmtTokens,
    esc = defaultEsc,
  } = opts || {};

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeFmtClock = typeof fmtClock === 'function' ? fmtClock : defaultFmtClock;
  const safeFmtTokens = typeof fmtTokens === 'function' ? fmtTokens : defaultFmtTokens;
  const unreadSet = toStringSet(unreadMsgIds);

  const turns = roleGroup.roleTurns;
  const latestTurn = roleGroup.latestTurn || turns[turns.length - 1];
  const latestNode = latestTurn.node;
  const latestMsg = latestNode.msg || latestNode.msgs?.[0] || null;
  const latestMsgId = String(latestNode.msgId || latestMsg?.id || '').trim();
  const activeFullKey = `${keyPrefix}${latestNode.key}`;
  const effectiveBatchId = String(batchId || mission?.batchId || latestNode._batchId || '');

  const roleSubagents = filterAndSortRoleSubagents(subagents, roleGroup.roleId);
  const activeSubId = String(activeSubagentId || '').trim();
  const allSubagentsList = Array.isArray(subagents) ? subagents.filter((s) => s && typeof s === 'object') : [];
  const matchedActiveSubagent = activeSubId
    ? roleSubagents.find((s) => String(s.id || '').trim() === activeSubId) ||
      allSubagentsList.find((s) => String(s.id || '').trim() === activeSubId) ||
      null
    : null;
  if (matchedActiveSubagent) {
    const matchedOwnerId = String(getSubagentOwnerRoleId(matchedActiveSubagent) || roleGroup.roleId || '').trim();
    const isOwnerDifferent = Boolean(matchedOwnerId && matchedOwnerId !== String(roleGroup.roleId || '').trim());
    const effectiveRolesForSub =
      Array.isArray(roles) && roles.length > 0 ? roles : Array.isArray(mission?.roles) ? mission.roles : [];
    const drillRoleGroup = isOwnerDifferent
      ? {
          ...roleGroup,
          roleId: matchedOwnerId,
          roleName: resolveRoleInfo(matchedOwnerId, effectiveRolesForSub, '').roleName || roleGroup.roleName,
        }
      : roleGroup;
    const rawDrillSubagents = isOwnerDifferent
      ? filterAndSortRoleSubagents(subagents, matchedOwnerId)
      : roleSubagents;
    const drillRoleSubagents = rawDrillSubagents.some((s) => String(s.id || '').trim() === activeSubId)
      ? rawDrillSubagents
      : [matchedActiveSubagent, ...rawDrillSubagents];
    const drillViewHtml = renderCollabSubagentDrillViewHtml(matchedActiveSubagent, {
      roleGroup: drillRoleGroup,
      roleSubagents: drillRoleSubagents,
      messages: activeSubagentMessages,
      subagentLoading,
      subagentSending,
      batchId: effectiveBatchId,
      busyRedlineMsgIds,
      renderRoleAvatar,
      renderMarkdownLite,
      renderGenUiForMsg,
      renderHtmlPreviewForMsg,
      renderAttachmentsForMsg,
      extractUnifiedThinkingData,
      fmtClock: safeFmtClock,
      esc: safeEsc,
    });
    return `
<section class="ac-collab-role-stream-pane ac-split-detail-sec is-subagent-drill" data-mc-drawer-node="${safeEsc(activeFullKey)}" data-collab-active-role="${safeEsc(drillRoleGroup.roleId)}" data-collab-active-subagent="${safeEsc(activeSubId)}"${latestMsgId ? ` data-mc-drawer-msg="${safeEsc(latestMsgId)}"` : ''}>
  ${drillViewHtml}
</section>
    `.trim();
  }

  const subagentBarHtml = renderSubagentPillBarHtml(roleGroup, roleSubagents, {
    activeSubagentId: activeSubId,
    esc: safeEsc,
  });

  const rawRoleStatus =
    roleGroup.roleStatus ||
    (turns.some((t) => t.node.status === 'running')
      ? 'running'
      : turns.some((t) => t.node.status === 'alert')
        ? 'alert'
        : String(latestNode.status || 'done'));
  const roleStatus =
    rawRoleStatus !== 'running' && rawRoleStatus !== 'alert' && isCancelledCollabNode(latestNode, latestMsg)
      ? 'cancelled'
      : rawRoleStatus;

  const roleArg = roleGroup.roleObj || latestNode.roleObj || {
    id: roleGroup.roleId,
    name: roleGroup.roleName,
    avatarUrl: roleGroup.avatarUrl || latestNode.avatarUrl || '',
  };
  const avatarHtml =
    typeof renderRoleAvatar === 'function'
      ? renderRoleAvatar(roleArg, 'sm')
      : defaultRenderRoleAvatar(roleArg, 'sm', safeEsc);
  const roleRowAvatarHtml =
    typeof renderRoleAvatar === 'function'
      ? renderRoleAvatar(roleArg, 'xs')
      : defaultRenderRoleAvatar(roleArg, 'xs', safeEsc);

  const effectiveRoles = Array.isArray(roles) && roles.length > 0 ? roles : Array.isArray(mission?.roles) ? mission.roles : [];
  const resolveUpstreamRoleObj = (rid, fallbackName, fallbackMsg = null) => {
    const targetId = String(rid || '').trim();
    if (targetId && Array.isArray(mission?.nodes)) {
      const matchedNode = mission.nodes.find((n) => n && String(n.roleId || '').trim() === targetId);
      if (matchedNode) {
        return (
          matchedNode.roleObj || {
            id: targetId,
            name: matchedNode.roleName || fallbackName || targetId,
            avatarUrl: matchedNode.avatarUrl || '',
          }
        );
      }
    }
    if (targetId && effectiveRoles.length > 0) {
      const info = resolveRoleInfo(targetId, effectiveRoles, fallbackName);
      if (info?.roleObj) return info.roleObj;
    }
    return {
      id: targetId || 'chief',
      name: fallbackName || BUILTIN_ROLE_NAMES[targetId] || targetId || '协作成员',
      avatarUrl: String(fallbackMsg?.avatarUrl || '').trim(),
    };
  };

  const lookupMsgById = (id) => {
    const sid = String(id || '').trim();
    if (!sid) return null;
    if (mission?.allMsgsById instanceof Map && mission.allMsgsById.has(sid)) {
      return mission.allMsgsById.get(sid);
    }
    if (
      mission?.allMsgsById &&
      typeof mission.allMsgsById === 'object' &&
      !(mission.allMsgsById instanceof Map) &&
      mission.allMsgsById[sid]
    ) {
      return mission.allMsgsById[sid];
    }
    if (mission?.msgById instanceof Map && mission.msgById.has(sid)) {
      return mission.msgById.get(sid);
    }
    if (Array.isArray(messages)) {
      return messages.find((m) => m && String(m.id || '') === sid) || null;
    }
    return null;
  };

  let totalTools = 0;
  let totalTokens = 0;
  let latestModelName = String(roleGroup.modelName || '').trim();
  let rolePendingApproval = null;
  let roleHasDshPendingApproval = false;

  const preparedTurns = turns.map((t) => {
    const node = t.node;
    const pm = node.msg || node.msgs?.[0] || null;
    const turnMsgId = String(node.msgId || pm?.id || '').trim();
    const pmSt = String(pm?.status || '').trim().toLowerCase();
    const turnStatus = String(node.status || 'done');
    const isTurnRunning = turnStatus === 'running' || pmSt === 'running' || pmSt === 'queued';
    const isFailedTurn =
      turnStatus === 'failed' ||
      turnStatus === 'blocked' ||
      turnStatus === 'cancelled' ||
      ['failed', 'error', 'cancelled', 'expired'].includes(pmSt);
    const failure = isFailedTurn
      ? node.failureDiagnosis || diagnoseMissionNodeFailure({ step: node.step, msg: pm, status: 'failed' })
      : null;
    const isCancelledTurn = isCancelledCollabNode(node, pm, failure);
    const effectiveTurnStatus = isCancelledTurn ? 'cancelled' : turnStatus;

    const rawContent = String(pm?.content || '').trim();
    const cleanedContent = isRunningPlaceholderContent(rawContent) ? '' : stripLeadingEnglishPreamble(rawContent);
    const genUiHtml =
      pm && typeof renderGenUiForMsg === 'function' ? String(renderGenUiForMsg(pm) || '').trim() : '';
    const htmlPreviewHtml =
      pm && typeof renderHtmlPreviewForMsg === 'function'
        ? String(renderHtmlPreviewForMsg(pm, cleanedContent) || '').trim()
        : '';
    const attachmentsHtml =
      pm && typeof renderAttachmentsForMsg === 'function'
        ? String(renderAttachmentsForMsg(pm) || '').trim()
        : '';
    const hasOutput = Boolean(cleanedContent || genUiHtml || htmlPreviewHtml || attachmentsHtml);

    const thinkData = pm
      ? typeof extractUnifiedThinkingData === 'function'
        ? extractUnifiedThinkingData(pm, { isRunning: isTurnRunning })
        : defaultExtractThinkingData(pm, { isRunning: isTurnRunning })
      : { thoughtText: '', toolSteps: [], toolCount: 0, runningTool: null, failedToolCount: 0, hasContent: false };

    const richToolSteps = pm
      ? extractRichToolStepsForModal(pm, Array.isArray(thinkData?.toolSteps) ? thinkData.toolSteps : [], {
          isRunning: isTurnRunning,
        })
      : [];

    const explicitTools =
      node.toolCount !== undefined && node.toolCount !== null && Number.isFinite(Number(node.toolCount))
        ? Number(node.toolCount)
        : 0;
    const turnToolCount = Math.max(richToolSteps.length, explicitTools);
    totalTools += turnToolCount;

    const usage = extractDetailedUsage(pm, resolveMessageUsageTokens);
    const turnTokens =
      usage.totalTokens !== null && Number.isFinite(usage.totalTokens)
        ? usage.totalTokens
        : Number.isFinite(Number(node.usageTokens)) && Number(node.usageTokens) > 0
          ? Number(node.usageTokens)
          : 0;
    if (turnTokens > 0) totalTokens += turnTokens;

    const turnModelName = String(node.modelUsed || pm?.meta?.modelUsed || pm?.model || '').trim();
    if (turnModelName) latestModelName = turnModelName;

    const pending = getUnresolvedPendingApproval(pm);
    const dshPending = isPendingDshApprovalMsg(pm);
    if (pending) rolePendingApproval = pending;
    if (dshPending) roleHasDshPendingApproval = true;
    const turnHasPendingInteraction = Boolean(
      node.hasPendingInteraction || (effectiveTurnStatus === 'alert' && !pending && !dshPending)
    );

    return {
      t,
      node,
      pm,
      turnMsgId,
      turnStatus: effectiveTurnStatus,
      isTurnRunning,
      isFailedTurn,
      isCancelledTurn,
      turnPendingApproval: pending,
      turnDshPending: dshPending,
      turnHasPendingInteraction,
      failure,
      cleanedContent,
      genUiHtml,
      htmlPreviewHtml,
      attachmentsHtml,
      hasOutput,
      thinkData,
      richToolSteps,
      turnTokens,
      turnModelName,
    };
  });

  const roleHasPendingInteraction = preparedTurns.some((it) => it.turnHasPendingInteraction);
  const statusShortLabel = getRoleCardStatusLabel(roleStatus, {
    hasPendingInteraction: roleHasPendingInteraction,
    hasPendingApproval: Boolean(rolePendingApproval || roleHasDshPendingApproval),
  });

  const latestCopyableTurn = [...preparedTurns].reverse().find((it) => it.turnMsgId && it.hasOutput) || null;
  const copyLatestMsgId = latestCopyableTurn?.turnMsgId || '';

  const headerMetaBits = [
    `共 ${turns.length} 轮`,
    totalTools > 0 ? `${totalTools} 次工具` : '',
    latestModelName,
    totalTokens > 0 ? `${safeFmtTokens(totalTokens)} tok` : '',
  ].filter(Boolean);

  let inlineRedlineHtml = '';
  if (rolePendingApproval) {
    const rMsgId = String(rolePendingApproval.msgId || '');
    const rBatchId = effectiveBatchId;
    const isBusy =
      busyRedlineMsgIds instanceof Set
        ? busyRedlineMsgIds.has(rMsgId)
        : Array.isArray(busyRedlineMsgIds) && busyRedlineMsgIds.includes(rMsgId);
    inlineRedlineHtml = `
      <div class="ac-mc-bar-redline" data-redline-bar="${safeEsc(rMsgId)}">
        <button type="button" class="ac-mc-redline-btn ac-mc-bar-redline-btn is-approve" data-redline-decide="approve" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '提交中…' : '放行'}</button>
        <button type="button" class="ac-mc-redline-btn ac-mc-bar-redline-btn is-reject" data-redline-decide="reject" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '处理中…' : '拒绝'}</button>
      </div>
    `.trim();
  }

  const getMsgReplyId = (m) =>
    String(
      m?.replyToMsgId ||
        m?.replyToId ||
        m?.meta?.triggerMessageId ||
        m?.meta?.triggerMsgId ||
        m?.meta?.replyToMsgId ||
        ''
    ).trim();

  const findNearestPrecedingUserMsg = (pm) => {
    if (!Array.isArray(messages) || messages.length === 0) return null;
    const pmId = String(pm?.id || '').trim();
    if (pmId) {
      const idx = messages.findIndex((m) => m && String(m.id || '').trim() === pmId);
      if (idx > 0) {
        for (let i = idx - 1; i >= 0; i -= 1) {
          const cand = messages[i];
          if (cand && cand.senderType === 'user' && String(cand.content || '').trim()) return cand;
        }
      }
    }
    const pmTs = pm?.createdAt ? Date.parse(pm.createdAt) : NaN;
    if (Number.isFinite(pmTs)) {
      let best = null;
      let bestTs = -Infinity;
      for (const cand of messages) {
        if (!cand || cand.senderType !== 'user' || !String(cand.content || '').trim()) continue;
        const cTs = cand.createdAt ? Date.parse(cand.createdAt) : NaN;
        if (Number.isFinite(cTs) && cTs <= pmTs && cTs >= bestTs) {
          best = cand;
          bestTs = cTs;
        }
      }
      if (best) return best;
    }
    return null;
  };

  const normalizeCompareText = (s) =>
    String(s || '')
      .replace(/[\s，,。\.！!？?；;：:]+/g, '')
      .toLowerCase();

  let prevUserQuestionKey = '';
  const turnsHtml = preparedTurns
    .map((item) => {
      const {
        t,
        node,
        pm,
        turnMsgId,
        turnStatus,
        isTurnRunning,
        isFailedTurn,
        isCancelledTurn,
        turnPendingApproval,
        turnDshPending,
        turnHasPendingInteraction,
        failure,
        cleanedContent,
        genUiHtml,
        htmlPreviewHtml,
        attachmentsHtml,
        hasOutput,
        thinkData,
        richToolSteps,
        turnTokens,
        turnModelName,
      } = item;

      // 1. Resolve typed absorbed context cards (user question + chief dispatch / peer handoff + mid-run steering)
      const directReplyId = getMsgReplyId(pm);
      const directReplyTarget = directReplyId ? lookupMsgById(directReplyId) : null;

      // 1a. Resolve originating user question (direct -> walk up to 4 hops -> node.userPrompt/prompt -> nearest preceding user msg)
      let originatingUserMsg = null;
      if (directReplyTarget) {
        let cursor = directReplyTarget;
        const visited = new Set([turnMsgId, directReplyId].filter(Boolean));
        for (let hop = 0; hop < 4 && cursor; hop += 1) {
          if (cursor.senderType === 'user') {
            originatingUserMsg = cursor;
            break;
          }
          const nextId = getMsgReplyId(cursor);
          if (!nextId || visited.has(nextId)) break;
          visited.add(nextId);
          cursor = lookupMsgById(nextId);
        }
      }
      const explicitUserPrompt = String(node.userPrompt || node.prompt || '').trim();
      if (!originatingUserMsg && !explicitUserPrompt) {
        originatingUserMsg = findNearestPrecedingUserMsg(pm);
      }
      const stripSkillNotesForQuestion = (txt) => {
        const s = String(txt || '');
        if (!s.includes('[Skill ')) return s;
        const headerRe = /(?:\r?\n){0,2}\[Skill\s+(\/[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,24})(?:（([^）\r\n]{1,80})）|\(([^)\r\n]{1,80})\))?[：:]/g;
        const titles = new Map();
        let out = '';
        let cur = 0;
        let m;
        while ((m = headerRe.exec(s)) !== null) {
          if (m.index < cur) continue;
          const cmd = String(m[1] || '').trim();
          const title = String(m[2] || m[3] || '').trim();
          let depth = 1;
          let endIdx = -1;
          for (let i = headerRe.lastIndex; i < s.length; i += 1) {
            if (s[i] === '[') depth += 1;
            else if (s[i] === ']') {
              depth -= 1;
              if (depth === 0) {
                endIdx = i + 1;
                break;
              }
            }
          }
          if (endIdx < 0) continue;
          out += s.slice(cur, m.index);
          cur = endIdx;
          headerRe.lastIndex = endIdx;
          if (cmd && title) titles.set(cmd.toLowerCase(), title);
        }
        if (cur === 0) return s;
        out = (out + s.slice(cur)).replace(/(?:\r?\n){3,}/g, '\n\n').trim();
        if (titles.size > 0) {
          out = out.replace(
            /(^|[\s(（「『“‘])(\/[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,24})(?=$|[\s)）」』”’，。！？,;:：])/g,
            (full, lead, cmd) => {
              const t = titles.get(String(cmd || '').toLowerCase());
              return t ? `${lead}${cmd}（${t}）` : full;
            }
          );
        }
        return out;
      };
      const rawUserQuestion = stripSkillNotesForQuestion(originatingUserMsg?.content || explicitUserPrompt || '').trim();
      const cleanUserQuestion = rawUserQuestion
        ? condenseContextForHuman(rawUserQuestion, { kind: 'user', maxLen: 220 })
        : '';
      const userSenderName = String(originatingUserMsg?.senderName || '').trim();
      const userInitial = resolveUserAvatarInitial(userSenderName);
      const userClock = originatingUserMsg
        ? fmtTreeTime(originatingUserMsg.createdAt || originatingUserMsg.updatedAt || '', safeFmtClock)
        : '';
      const userQuestionKey = originatingUserMsg?.id
        ? `user:${originatingUserMsg.id}`
        : cleanUserQuestion
          ? `prompt:${cleanUserQuestion.slice(0, 80)}`
          : '';

      // 1b. Resolve Chief Dispatch OR Peer Role Handoff card
      const currentRoleId = String(node.roleId || roleGroup.roleId || '').trim();
      const agentReplyTarget =
        directReplyTarget && directReplyTarget.senderType === 'agent'
          ? directReplyTarget
          : node._replyToAgentMsgId
            ? (() => {
                const candidate = lookupMsgById(node._replyToAgentMsgId);
                return candidate && candidate.senderType === 'agent' ? candidate : null;
              })()
            : null;
      const interaction =
        pm?.meta?.interaction && typeof pm.meta.interaction === 'object' ? pm.meta.interaction : null;
      const interactionType = String(interaction?.type || '').trim().toLowerCase();
      const upstreamItem =
        Array.isArray(node.upstreamSummaries) && node.upstreamSummaries.length > 0
          ? node.upstreamSummaries.find((u) => u && String(u.roleId || '').trim() !== currentRoleId) || null
          : null;
      const routeModeLower = String(pm?.routeMode || node.routeMode || '').trim().toLowerCase();
      const isStewardDispatchRoute = Boolean(
        currentRoleId !== 'chief' && (routeModeLower.includes('dispatch') || routeModeLower.includes('steward'))
      );

      let fromRoleId = String(
        agentReplyTarget?.roleId ||
          agentReplyTarget?.senderId ||
          interaction?.fromRoleId ||
          interaction?.sourceRoleId ||
          upstreamItem?.roleId ||
          ''
      ).trim();
      let fromRoleName = String(
        agentReplyTarget?.senderName ||
          interaction?.fromRoleName ||
          interaction?.sourceRoleName ||
          upstreamItem?.roleName ||
          ''
      ).trim();
      if (!fromRoleId && !fromRoleName && isStewardDispatchRoute) {
        fromRoleId = 'chief';
        fromRoleName = '群管家';
      }
      if (fromRoleId && !fromRoleName) {
        fromRoleName = resolveRoleInfo(fromRoleId, mission?.roles || [], '').roleName;
      }

      const isSelfAgentReply = Boolean(fromRoleId && currentRoleId && fromRoleId === currentRoleId);
      const isChiefSource = Boolean(
        currentRoleId !== 'chief' &&
          !isSelfAgentReply &&
          (fromRoleId === 'chief' ||
            fromRoleName === '群管家' ||
            (isStewardDispatchRoute && (!fromRoleId || fromRoleId === 'chief')) ||
            (interactionType === 'dispatch' && (!fromRoleId || fromRoleId === 'chief')))
      );
      const hasPeerSource = Boolean(
        !isChiefSource &&
          !isSelfAgentReply &&
          (agentReplyTarget ||
            upstreamItem ||
            (interaction && (fromRoleId || fromRoleName || interactionType === 'handoff' || interactionType === 'dispatch')))
      );

      let dispatchOrHandoffCardHtml = '';
      if (isChiefSource) {
        const rawDispatchCandidates = [
          String(pm?.meta?.taskGoal || pm?.meta?.stepGoal || '').trim(),
          String(interaction?.summary || interaction?.message || interaction?.goal || '').trim(),
          String(agentReplyTarget?.content || '').trim(),
          String(upstreamItem?.summary || '').trim(),
          String(node.step?.goal || '').trim(),
        ].filter(Boolean);
        let condensedDispatch = '';
        for (const cand of rawDispatchCandidates) {
          const c = condenseContextForHuman(cand, { kind: 'dispatch', maxLen: 130 });
          if (c) {
            condensedDispatch = c;
            break;
          }
        }
        if (
          !condensedDispatch ||
          (cleanUserQuestion && normalizeCompareText(condensedDispatch) === normalizeCompareText(cleanUserQuestion))
        ) {
          condensedDispatch = `已由群管家分派给${roleGroup.roleName || node.roleName || '该角色'}执行此问题`;
        }
        const dispatchClock = fmtTreeTime(
          agentReplyTarget?.createdAt || agentReplyTarget?.updatedAt || pm?.createdAt || '',
          safeFmtClock
        );
        const chiefRoleObj = resolveUpstreamRoleObj('chief', '群管家', agentReplyTarget);
        const chiefAvatarHtml =
          typeof renderRoleAvatar === 'function'
            ? renderRoleAvatar(chiefRoleObj, 'xs')
            : defaultRenderRoleAvatar(chiefRoleObj, 'xs', safeEsc);
        dispatchOrHandoffCardHtml = `
          <div class="ac-rs-msg-row is-left is-ctx-row">
            <span class="ac-rs-row-av is-agent">${chiefAvatarHtml}</span>
            <div class="ac-rs-ctx-card is-chief-dispatch ac-rs-trigger is-handoff">
              <div class="ac-rs-ctx-head">
                <span class="ac-rs-ctx-badge is-chief">群管家 · 任务派发</span>
                ${dispatchClock ? `<span class="ac-rs-ctx-time">${safeEsc(dispatchClock)}</span>` : ''}
              </div>
              <div class="ac-rs-ctx-body">${safeEsc(condensedDispatch)}</div>
            </div>
          </div>
        `.trim();
      } else if (hasPeerSource) {
        const upstreamRoleName = fromRoleName || '上游角色';
        const rawHandoffCandidates = [
          String(interaction?.summary || interaction?.message || '').trim(),
          String(agentReplyTarget?.content || '').trim(),
          String(upstreamItem?.summary || '').trim(),
        ].filter(Boolean);
        let condensedHandoff = '';
        for (const cand of rawHandoffCandidates) {
          const c = condenseContextForHuman(cand, { kind: 'handoff', maxLen: 130 });
          if (c) {
            condensedHandoff = c;
            break;
          }
        }
        if (!condensedHandoff) {
          condensedHandoff = `承接${upstreamRoleName}的前置输出继续处理`;
        }
        const handoffClock = fmtTreeTime(
          agentReplyTarget?.updatedAt || agentReplyTarget?.createdAt || '',
          safeFmtClock
        );
        const upstreamRoleObj = resolveUpstreamRoleObj(fromRoleId, upstreamRoleName, agentReplyTarget);
        const upstreamAvatarHtml =
          typeof renderRoleAvatar === 'function'
            ? renderRoleAvatar(upstreamRoleObj, 'xs')
            : defaultRenderRoleAvatar(upstreamRoleObj, 'xs', safeEsc);
        dispatchOrHandoffCardHtml = `
          <div class="ac-rs-msg-row is-left is-ctx-row">
            <span class="ac-rs-row-av is-agent">${upstreamAvatarHtml}</span>
            <div class="ac-rs-ctx-card is-role-handoff ac-rs-trigger is-handoff">
              <div class="ac-rs-ctx-head">
                <span class="ac-rs-ctx-badge is-handoff">${safeEsc(upstreamRoleName)} · 角色交接</span>
                ${handoffClock ? `<span class="ac-rs-ctx-time">${safeEsc(handoffClock)}</span>` : ''}
              </div>
              <div class="ac-rs-ctx-body">${safeEsc(condensedHandoff)}</div>
            </div>
          </div>
        `.trim();
      }

      // 1c. Resolve Mid-run User Steering Card (`guided_notes`, `guidedNotes`, `steering.latestText`)
      const rawSteerEntries = [
        ...(Array.isArray(pm?.meta?.guided_notes) ? pm.meta.guided_notes : []),
        ...(Array.isArray(pm?.meta?.guidedNotes) ? pm.meta.guidedNotes : []),
      ];
      const steerSeen = new Set();
      const steerList = [];
      for (const entry of rawSteerEntries) {
        const txt =
          typeof entry === 'string'
            ? entry
            : entry && typeof entry === 'object'
              ? String(entry.text || entry.content || entry.note || '')
              : '';
        const cleaned = condenseContextForHuman(txt, { kind: 'user', maxLen: 120 });
        const key = normalizeCompareText(cleaned);
        if (cleaned && key && !steerSeen.has(key)) {
          steerSeen.add(key);
          steerList.push(cleaned);
        }
      }
      if (steerList.length === 0 && pm?.meta?.steering?.latestText) {
        const cleaned = condenseContextForHuman(pm.meta.steering.latestText, { kind: 'user', maxLen: 160 });
        if (cleaned) steerList.push(cleaned);
      }
      let steerCardHtml = '';
      if (steerList.length > 0) {
        const steerJoinedRaw = steerList.join('；');
        const steerJoinedText =
          steerJoinedRaw.length <= 220 ? steerJoinedRaw : `${steerJoinedRaw.slice(0, 219).trimEnd()}…`;
        steerCardHtml = `
          <div class="ac-rs-msg-row is-right">
            <span class="ac-rs-row-av is-user" title="${safeEsc(userSenderName || '杰')}" aria-hidden="true">${safeEsc(userInitial)}</span>
            <div class="ac-rs-ctx-card is-user-steer">
              <div class="ac-rs-ctx-head">
                <span class="ac-rs-ctx-badge is-steer">中途补充引导${steerList.length > 1 ? ` · ${steerList.length} 条` : ''}</span>
              </div>
              <div class="ac-rs-ctx-body">${safeEsc(steerJoinedText)}</div>
            </div>
          </div>
        `.trim();
      }

      // 1d. Assemble context stack (deduplicate consecutive identical pure-user-question turns)
      const isRepeatedUserQuestionOnly = Boolean(
        userQuestionKey &&
          userQuestionKey === prevUserQuestionKey &&
          !dispatchOrHandoffCardHtml &&
          !steerCardHtml
      );
      let triggerHtml = '';
      if (isRepeatedUserQuestionOnly) {
        triggerHtml = '<div class="ac-rs-trigger is-continuation"><span class="ac-rs-trigger-tag">↳ 承接上轮继续</span></div>';
      } else {
        const ctxCards = [];
        if (cleanUserQuestion && (!prevUserQuestionKey || userQuestionKey !== prevUserQuestionKey)) {
          ctxCards.push(
            `
              <div class="ac-rs-msg-row is-right">
                <span class="ac-rs-row-av is-user" title="${safeEsc(userSenderName || '杰')}" aria-hidden="true">${safeEsc(userInitial)}</span>
                <div class="ac-rs-ctx-card is-user-question ac-rs-trigger is-user">
                  <div class="ac-rs-ctx-head">
                    <span class="ac-rs-ctx-badge is-user">我的提问</span>
                    ${userSenderName ? `<span class="ac-rs-ctx-sender">${safeEsc(userSenderName)}</span>` : ''}
                    ${userClock ? `<span class="ac-rs-ctx-time">${safeEsc(userClock)}</span>` : ''}
                  </div>
                  <div class="ac-rs-ctx-body">${safeEsc(cleanUserQuestion)}</div>
                </div>
              </div>
            `.trim()
          );
        }
        if (dispatchOrHandoffCardHtml) ctxCards.push(dispatchOrHandoffCardHtml);
        if (steerCardHtml) ctxCards.push(steerCardHtml);
        if (ctxCards.length > 0) {
          triggerHtml = `<div class="ac-rs-ctx-stack">${ctxCards.join('')}</div>`;
        }
      }
      if (userQuestionKey) prevUserQuestionKey = userQuestionKey;

      // 2. Output content preparation (cleanedContent / genUiHtml / hasOutput precomputed in preparedTurns)

      // 3. Turn header
      const turnStatusShort = isCancelledTurn
        ? '已中止'
        : turnDshPending
          ? '待审批'
          : getRoleCardStatusLabel(turnStatus, {
              hasPendingInteraction: turnHasPendingInteraction,
              hasPendingApproval: Boolean(turnPendingApproval),
            });
      const turnTimeStr = fmtTreeTime(
        pm?.updatedAt || pm?.createdAt || node.updatedAt || node.createdAt || '',
        safeFmtClock
      );
      const turnShortModel = formatShortModelName(turnModelName, 18);
      const turnChipParts = [turnShortModel, turnTokens > 0 ? `${safeFmtTokens(turnTokens)} tok` : ''].filter(Boolean);
      const turnChipHtml =
        turnChipParts.length > 0 ? `<span class="ac-rs-turn-chip">${safeEsc(turnChipParts.join(' · '))}</span>` : '';
      const isTurnUnread = Boolean(!isTurnRunning && turnMsgId && unreadSet.has(turnMsgId));
      const isTurnSelectedMsg = Boolean(selectedMsgId && turnMsgId && String(selectedMsgId) === turnMsgId);

      // 4. Failure card
      let failCardHtml = '';
      if (isFailedTurn && failure) {
        const metricsBadge = [failure.durationText, failure.traceCount > 0 ? `${failure.traceCount}步` : '']
          .filter(Boolean)
          .join(' · ');
        const autoRetryBadgeHtml =
          failure.autoRetryCount > 0
            ? `<span class="ac-mc-fail-badge is-retry-count">已自动重试 ${safeEsc(String(failure.autoRetryCount))} 次</span>`
            : '';
        const metricsBadgeHtml = metricsBadge ? `<span class="ac-mc-fail-badge">${safeEsc(metricsBadge)}</span>` : '';
        const canShowRetryBtn = Boolean(!mission?.isChannelLiveCollab && node.kind === 'step' && failure.retryable !== false);
        const failureSummaryText = formatFailureSummaryForDisplay(failure, { allowRetry: canShowRetryBtn });
        const partialHtml =
          failure.partialFindings && !failureSummaryText.includes(failure.partialFindings)
            ? `<div class="ac-mc-fail-findings">中断前阶段进展：${safeEsc(failure.partialFindings)}</div>`
            : '';

        let failRetryBtnHtml = '';
        if (canShowRetryBtn) {
          const stepIdVal = String(node.step?.stepId || node.stepId || '');
          const stepIdxVal = node.stepIndex !== undefined && node.stepIndex !== null ? String(node.stepIndex) : '';
          const retryKey = getMissionRetryStepKey({
            batchId: effectiveBatchId,
            stepId: stepIdVal,
            stepIndex: stepIdxVal,
            roleId: node.roleId,
            msgId: turnMsgId,
          });
          const isRetrying =
            retryingStepKeys instanceof Set
              ? retryingStepKeys.has(retryKey)
              : Array.isArray(retryingStepKeys) && retryingStepKeys.includes(retryKey);
          failRetryBtnHtml = `
            <div class="ac-mc-fail-actions">
              <button type="button" class="ac-mc-fail-retry-btn${isRetrying ? ' is-busy' : ''}" data-mc-retry-step="1" data-mc-batch="${safeEsc(effectiveBatchId)}" data-mc-step-id="${safeEsc(stepIdVal)}" data-mc-step-index="${safeEsc(stepIdxVal)}" data-mc-role="${safeEsc(node.roleId)}" data-mc-msg="${safeEsc(turnMsgId)}"${isRetrying ? ' disabled' : ''}>${isRetrying ? '正在重新派发…' : '↻ 重试该步并续接验收'}</button>
            </div>
          `.trim();
        }

        failCardHtml = `
          <div class="ac-mc-fail-card" data-mc-fail-category="${safeEsc(failure.category)}">
            <div class="ac-mc-fail-head">
              <span class="ac-mc-fail-title">⚠️ ${safeEsc(failure.label)}</span>
              <div class="ac-mc-fail-badges">${metricsBadgeHtml}${autoRetryBadgeHtml}</div>
            </div>
            <div class="ac-mc-fail-summary">${safeEsc(failureSummaryText)}</div>
            ${partialHtml}
            ${failRetryBtnHtml}
          </div>
        `.trim();
      }

      // 5. Collapsible Thinking & Tools Accordion
      const rawThought = String(thinkData?.thoughtText || '').trim();
      const activeRunningTool = richToolSteps.slice().reverse().find((s) => s.status === 'running') || null;
      const activeToolName = String(activeRunningTool?.shortTitle || thinkData?.runningTool?.name || '').trim();

      let thinkFoldHtml = '';
      if (isTurnRunning || rawThought || richToolSteps.length > 0) {
        const thoughtCharCount = rawThought.replace(/\s+/g, '').length;
        const thoughtCharLabel =
          thoughtCharCount >= 1000
            ? `约 ${(thoughtCharCount / 1000).toFixed(1).replace(/\.0$/, '')}k 字`
            : thoughtCharCount > 0
              ? `约 ${thoughtCharCount} 字`
              : '';
        const toolCountLabel = richToolSteps.length > 0 ? `${richToolSteps.length} 次工具` : '';
        const foldMetaBits = [thoughtCharLabel, toolCountLabel].filter(Boolean);
        const foldMetaHtml =
          foldMetaBits.length > 0 ? `<span class="ac-mc-fold-meta">${safeEsc(foldMetaBits.join(' · '))}</span>` : '';

        const thoughtSnippetRaw = rawThought
          .replace(/\r?\n+/g, ' ')
          .replace(/[*`#>_~\[\]]+/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        const thoughtSnippet =
          thoughtSnippetRaw.length > 45 ? `${thoughtSnippetRaw.slice(0, 45).trim()}…` : thoughtSnippetRaw;

        let foldTailHtml = '';
        if (isTurnRunning) {
          foldTailHtml = `<span class="ac-mc-fold-badge is-live ac-mc-live-pill"><span class="ac-mc-fold-live-dot" aria-hidden="true"></span><span class="ac-mc-fold-badge-text">${activeToolName ? `调用中: ${safeEsc(activeToolName)}` : '思考中'}</span></span>`;
        } else if (thoughtSnippet) {
          foldTailHtml = `<span class="ac-mc-fold-preview" title="${safeEsc(thoughtSnippet)}">${safeEsc(thoughtSnippet)}</span>`;
        }

        const foldBodyParts = [];
        if (rawThought) {
          foldBodyParts.push(`<div class="ac-mc-think-prose">${formatThoughtProseHtml(rawThought, safeEsc)}</div>`);
        }
        if (richToolSteps.length > 0) {
          const toolItemsHtml = richToolSteps
            .map((st, idx) => {
              const stStatus = String(st.status || 'done');
              const sym = stStatus === 'running' ? '◌' : stStatus === 'failed' ? '✕' : '✓';
              const dur = Number(st.durationMs) > 0 ? fmtElapsed(st.durationMs) : '';
              const toolKey = `${turnMsgId || node.key}-${st.callId || `${st.kindKey || 'tool'}-${idx}`}`;
              const blocks = [];
              if (st.command) {
                blocks.push(`
                  <div class="ac-mc-tool-block">
                    <div class="ac-mc-tool-block-label">执行指令 / 参数</div>
                    <pre class="ac-mc-tool-cmd">${safeEsc(st.command)}</pre>
                  </div>
                `.trim());
              }
              if (st.output) {
                blocks.push(`
                  <div class="ac-mc-tool-block">
                    <div class="ac-mc-tool-block-label">输出结果${st.exitCode !== null && st.exitCode !== undefined ? ` (exit ${safeEsc(String(st.exitCode))})` : ''}</div>
                    <pre class="ac-mc-tool-out">${safeEsc(st.output)}</pre>
                  </div>
                `.trim());
              }
              const innerBody =
                blocks.length > 0
                  ? `<div class="ac-mc-tool-body">${blocks.join('')}</div>`
                  : `<div class="ac-mc-tool-empty">${stStatus === 'running' ? '正在执行…' : '无额外输出'}</div>`;

              return `
                <details class="ac-mc-tool-item is-${safeEsc(stStatus)}" data-mc-tool-key="${safeEsc(toolKey)}">
                  <summary class="ac-mc-tool-head">
                    <span class="ac-mc-tool-ico" aria-hidden="true">${sym}</span>
                    <span class="ac-mc-tool-badge is-${safeEsc(st.kindKey || 'tool')}">${safeEsc(st.kindLabel || '工具')}</span>
                    <span class="ac-mc-tool-name" title="${safeEsc(st.command || st.shortTitle)}">${safeEsc(st.shortTitle || '工具调用')}</span>
                    ${dur ? `<span class="ac-mc-tool-dur">${safeEsc(dur)}</span>` : ''}
                    <span class="ac-mc-tool-chev" aria-hidden="true">▸</span>
                  </summary>
                  ${innerBody}
                </details>
              `.trim();
            })
            .join('');
          foldBodyParts.push(`<div class="ac-mc-tool-list">${toolItemsHtml}</div>`);
        }
        if (isTurnRunning && !rawThought && richToolSteps.length === 0) {
          foldBodyParts.push('<div class="ac-mc-tool-empty">正在启动推理与工具链路…</div>');
        }

        thinkFoldHtml = `
          <details class="ac-mc-fold-sec ac-rs-think-fold" data-mc-fold-key="rs-think-${safeEsc(turnMsgId || node.key)}"${isTurnRunning ? ' open' : ''}>
            <summary class="ac-mc-fold-head">
              <span class="ac-mc-fold-chev" aria-hidden="true">▸</span>
              <span class="ac-mc-fold-title">思考与工具</span>
              ${foldMetaHtml}
              ${foldTailHtml}
            </summary>
            <div class="ac-mc-fold-body">
              ${foldBodyParts.join('')}
            </div>
          </details>
        `.trim();
      }

      // 6. Default Visible Thinking Output (inside collapsible turn card)
      let outputHtml = '';
      if (hasOutput) {
        const rendered = cleanedContent
          ? typeof renderMarkdownLite === 'function'
            ? renderMarkdownLite(cleanedContent, pm)
            : defaultRenderMarkdownLite(cleanedContent, safeEsc)
          : '';
        outputHtml = `<div class="ac-rs-output">${rendered ? `<div class="ac-mc-output-md ac-msg-text">${rendered}</div>` : ''}${htmlPreviewHtml}${attachmentsHtml}${genUiHtml ? `<div class="ac-split-genui-wrap">${genUiHtml}</div>` : ''}</div>`;
      } else if (isTurnRunning) {
        outputHtml = `<div class="ac-rs-running-live"><span class="ac-ct-live-dot" aria-hidden="true"></span><span>${safeEsc(activeToolName ? `正在执行：${activeToolName}` : '正在生成思考结果，完成后将直接呈现在此…')}</span></div>`;
      } else if (!isFailedTurn) {
        outputHtml = '<div class="ac-rs-empty-turn">本轮暂无正文输出。</div>';
      }

      // 7. Collapsible turn fold: open while running / explicitly jumped to / awaiting approval or interactive prompt; collapsed once finished
      const shouldExpandTurnCard = Boolean(
        isTurnRunning ||
          isTurnSelectedMsg ||
          turnPendingApproval ||
          turnDshPending ||
          turnStatus === 'alert' ||
          turnHasPendingInteraction
      );
      const turnSummaryRightHtml = isTurnRunning
        ? `<span class="ac-mc-fold-badge is-live ac-mc-live-pill"><span class="ac-mc-fold-live-dot" aria-hidden="true"></span><span class="ac-mc-fold-badge-text">${activeToolName ? `调用中: ${safeEsc(activeToolName)}` : '思考中'}</span></span>`
        : '<span class="ac-rs-turn-toggle-cue"><span class="ac-rs-turn-cue-open">展开详情 ▾</span><span class="ac-rs-turn-cue-close">收起 ▴</span></span>';

      let turnSummaryPreview = '';
      if (isTurnRunning) {
        const liveTrace = extractLiveTraceSnippet(pm, 96);
        const cleanLiveTrace =
          liveTrace && !isRunningPlaceholderContent(liveTrace) && !isMostlyEnglishProcessNarration(liveTrace)
            ? liveTrace
            : '';
        turnSummaryPreview = activeToolName ? `正在执行：${activeToolName}` : cleanLiveTrace || '正在思考处理…';
      } else if (isCancelledTurn) {
        turnSummaryPreview = (cleanedContent ? extractLiveTurnConclusion(cleanedContent, 96) : '') || '已手动中止';
      } else if (isFailedTurn) {
        turnSummaryPreview =
          (cleanedContent ? extractLiveTurnConclusion(cleanedContent, 96) : '') ||
          String(failure?.shortBadge || failure?.label || '执行异常').trim();
      } else if (turnDshPending) {
        turnSummaryPreview =
          trimCleanDisplaySnippet(pm?.approval?.desc || pm?.approval?.summary || '', 96) || '等待你的审批确认';
      } else if (turnPendingApproval) {
        turnSummaryPreview =
          trimCleanDisplaySnippet(turnPendingApproval.risk || turnPendingApproval.reason || '', 96) || '等待你的确认';
      } else if (turnStatus === 'alert' || turnHasPendingInteraction) {
        turnSummaryPreview =
          (cleanedContent ? extractLiveTurnConclusion(cleanedContent, 96) : '') || '等待你交互确认';
      } else {
        turnSummaryPreview =
          (cleanedContent ? extractLiveTurnConclusion(cleanedContent, 96) || trimCleanDisplaySnippet(cleanedContent, 96) : '') ||
          (htmlPreviewHtml ? '已生成可视化 HTML 页面，点击展开预览' : attachmentsHtml ? '已生成图片/媒体附件，点击展开查看' : genUiHtml ? '已生成结构化内容，点击展开查看详情' : '本轮暂无正文输出');
      }

      const turnDshApprovalHtml = turnDshPending ? renderDshApprovalActionCardHtml(pm, { esc: safeEsc }) : '';
      const turnRedlineApprovalHtml = turnPendingApproval
        ? renderRedlineApprovalActionCardHtml(turnPendingApproval, {
            batchId: effectiveBatchId,
            busyRedlineMsgIds,
            esc: safeEsc,
          })
        : '';
      const turnApprovalHtml = [turnDshApprovalHtml, turnRedlineApprovalHtml].filter(Boolean).join('');

      const turnBodyActions = [
        turnMsgId && turnStatus === 'alert' && turnHasPendingInteraction && !turnPendingApproval && !turnDshPending
          ? `<button type="button" class="ac-rs-mini-btn is-dismiss-ask" data-dismiss-interaction-msg="${safeEsc(turnMsgId)}" title="暂不回答此问题，直接标记该轮结束">暂不回答 · 结束</button>`
          : '',
        turnMsgId
          ? `<button type="button" class="ac-rs-mini-btn" data-jump-msg="${safeEsc(turnMsgId)}" title="定位左侧群聊消息">定位群聊 ↖</button>`
          : '',
        turnMsgId && hasOutput
          ? `<button type="button" class="ac-rs-mini-btn" data-mc-copy-output="1" data-mc-copy-msg="${safeEsc(turnMsgId)}" title="复制本轮思考结果">复制</button>`
          : '',
      ].filter(Boolean);
      const turnBodyBarHtml =
        turnBodyActions.length > 0
          ? `<div class="ac-rs-turn-body-bar"><div class="ac-rs-turn-actions">${turnBodyActions.join('')}</div></div>`
          : '';

      return `
        <article class="ac-rs-turn is-${safeEsc(turnStatus)}${isTurnUnread ? ' is-unread' : ''}${isTurnSelectedMsg ? ' is-highlighted' : ''}" data-rs-turn-idx="${t.turnNumber}" data-rs-turn="${t.turnNumber}"${turnMsgId ? ` data-rs-msg-id="${safeEsc(turnMsgId)}" data-rs-msg="${safeEsc(turnMsgId)}"` : ''}>
          ${triggerHtml}
          <div class="ac-rs-reply is-${safeEsc(turnStatus)}${isTurnUnread ? ' is-unread' : ''}">
            <div class="ac-rs-msg-row is-left is-reply-row">
              <span class="ac-rs-row-av is-agent">${roleRowAvatarHtml}</span>
              <details class="ac-mc-fold-sec ac-rs-turn-fold is-${safeEsc(turnStatus)}" data-mc-fold-key="rs-turn-${safeEsc(turnMsgId || node.key)}"${shouldExpandTurnCard ? ' open' : ''}>
                <summary class="ac-rs-turn-summary">
                  <div class="ac-rs-turn-head">
                    <div class="ac-rs-turn-head-l">
                      <span class="ac-mc-fold-chev" aria-hidden="true">▸</span>
                      <span class="ac-rs-turn-num">#${t.turnNumber}</span>
                      ${renderCollabStatusIconSvg(turnStatus)}
                      <span class="ac-rs-turn-status is-${safeEsc(turnStatus)}">${safeEsc(turnStatusShort)}</span>
                      ${turnTimeStr ? `<span class="ac-rs-turn-time">${safeEsc(turnTimeStr)}</span>` : ''}
                      ${turnChipHtml}
                    </div>
                    <div class="ac-rs-turn-head-r">
                      ${turnSummaryRightHtml}
                    </div>
                  </div>
                  ${turnSummaryPreview ? `<div class="ac-rs-turn-summary-preview" title="${safeEsc(turnSummaryPreview)}">${safeEsc(turnSummaryPreview)}</div>` : ''}
                </summary>
                <div class="ac-rs-turn-body">
                  ${turnBodyBarHtml}
                  ${turnApprovalHtml}
                  ${failCardHtml}
                  ${thinkFoldHtml}
                  ${outputHtml}
                </div>
              </details>
            </div>
          </div>
        </article>
      `.trim();
    })
    .join('');

  return `
<section class="ac-collab-role-stream-pane ac-split-detail-sec" data-mc-drawer-node="${safeEsc(activeFullKey)}" data-collab-active-role="${safeEsc(roleGroup.roleId)}"${latestMsgId ? ` data-mc-drawer-msg="${safeEsc(latestMsgId)}"` : ''}>
  <header class="ac-rs-head ac-split-detail-head">
    <div class="ac-rs-head-l ac-split-detail-head-l">
      <span class="ac-mc-drawer-avatar">${avatarHtml}</span>
      <div class="ac-rs-heading ac-mc-drawer-heading">
        <div class="ac-rs-title-row ac-mc-drawer-title-row">
          <div class="ac-rs-title ac-mc-drawer-title">${safeEsc(roleGroup.roleName)}</div>
          <span class="ac-cr-status-pill is-${safeEsc(roleStatus)}">${renderCollabStatusIconSvg(roleStatus)}<span>${safeEsc(statusShortLabel)}</span></span>
        </div>
        <div class="ac-rs-meta ac-mc-drawer-meta">${safeEsc(headerMetaBits.join(' · '))}</div>
      </div>
    </div>
    <div class="ac-rs-head-actions ac-split-detail-actions">
      ${inlineRedlineHtml}
      ${latestMsgId ? `<button type="button" class="ac-split-action-btn" data-jump-msg="${safeEsc(latestMsgId)}" title="定位到左侧群聊最新消息">定位最新 ↖</button>` : ''}
      ${copyLatestMsgId ? `<button type="button" class="ac-split-action-btn ac-mc-copy-btn" data-mc-copy-output="1" data-mc-copy-msg="${safeEsc(copyLatestMsgId)}" title="复制最新一轮思考结果">📋 复制最新</button>` : ''}
    </div>
  </header>
  ${subagentBarHtml}
  <div class="ac-rs-stream ac-split-detail-body" data-mc-drawer-pane="output" data-split-pane="output" data-collab-role-stream="${safeEsc(roleGroup.roleId)}">
    ${turnsHtml}
  </div>
</section>
  `.trim();
}

/**
 * 4. Render the pinned slim 36px Chief Mission Control Live Strip HTML.
 */
export function renderChiefMissionDeckHtml(mission, opts = {}) {
  if (!mission || typeof mission !== 'object') return '';
  const {
    collapsed = true,
    selectedNodeKey = '',
    showRawStream = false,
    busyRedlineMsgIds = new Set(),
    retryingStepKeys = new Set(),
    renderRoleAvatar = null,
    fmtTokens = defaultFmtTokens,
    esc = defaultEsc,
  } = opts;

  const isStepRetrying = (key) =>
    retryingStepKeys instanceof Set
      ? retryingStepKeys.has(key)
      : Array.isArray(retryingStepKeys) && retryingStepKeys.includes(key);

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeFmtTokens = typeof fmtTokens === 'function' ? fmtTokens : defaultFmtTokens;
  const digest = mission.digest || buildRollingChiefDigest(mission);

  const allNodes = Array.isArray(mission.nodes) ? mission.nodes : [];
  const stepNodes = allNodes.filter((n) => n.kind === 'step');
  const runningNodes = stepNodes.filter((n) => n.status === 'running');
  const blockedNodes = stepNodes.filter((n) => n.status === 'blocked' || n.status === 'failed');
  const blockedNode = blockedNodes[0] || null;
  const blockedFailure = blockedNode ? blockedNode.failureDiagnosis || diagnoseMissionNodeFailure(blockedNode) : null;

  let firstRetryableBlocked = null;
  for (const bn of blockedNodes) {
    const diag = bn.failureDiagnosis || diagnoseMissionNodeFailure(bn);
    if (diag?.retryable !== false) {
      firstRetryableBlocked = { node: bn, failure: diag };
      break;
    }
  }

  let compactStageText = '协同中';
  if (mission.pendingRedline) {
    compactStageText = '待审批';
  } else if (digest.tone === 'warn') {
    compactStageText = '有阻塞';
  } else if (mission.isCompleted) {
    compactStageText = '已闭环';
  } else if (runningNodes.length > 1) {
    compactStageText = '并行协同';
  } else if (runningNodes.length === 1) {
    compactStageText = '协同中';
  }

  let barStatusText = mission.missionTitle || '';
  if (runningNodes.length === 1) {
    const cur = runningNodes[0];
    barStatusText = `${cur.roleName} · ${cur.liveText || cur.title}`;
  } else if (runningNodes.length > 1) {
    barStatusText = `${runningNodes.map((n) => n.roleName).join(' + ')} 并行执行中`;
  } else if (mission.pendingRedline) {
    barStatusText = `红线审批待确认 · ${mission.pendingRedline.reason || mission.missionTitle}`;
  } else if (blockedNode) {
    barStatusText = `${blockedNode.roleName} 受阻 · ${blockedFailure?.shortBadge || '点击重试'}`;
  }
  const fullTooltip =
    mission.missionTitle && barStatusText && barStatusText !== mission.missionTitle
      ? `${mission.missionTitle} · ${barStatusText}`
      : barStatusText || mission.missionTitle || '';

  const miniSource = allNodes.filter((n) => n.kind !== 'plan');
  const miniNodes = miniSource.length > 0 ? miniSource : allNodes;
  const miniChipsHtml = miniNodes
    .map((node) => {
      const chipLabel = node.kind === 'synthesis' ? '总验收' : node.roleName;
      const isSelected = Boolean(selectedNodeKey && selectedNodeKey === node.key);
      return `<button type="button" class="ac-mc-mini-chip is-${safeEsc(node.status)}${isSelected ? ' is-selected' : ''}" data-mc-node="${safeEsc(node.key)}" data-mc-kind="${safeEsc(node.kind)}"${node.msg?.id ? ` data-mc-msg="${safeEsc(node.msg.id)}"` : ''} title="${safeEsc(`${node.roleName} · ${node.title}（${STATUS_LABELS[node.status] || '待命'}）`)}"><span class="ac-mc-mini-dot" aria-hidden="true"></span><span class="ac-mc-mini-label">${safeEsc(chipLabel)}</span></button>`;
    })
    .join('');

  const usedTok = Number(mission.contextStats?.usedTokens || 0);
  const budgetTok = Number(mission.contextStats?.budgetTokens || 0);
  const tokenPillHtml =
    usedTok > 0 || budgetTok > 0
      ? `<span class="ac-mc-pill ac-mc-tokens" title="当前会话上下文 Token 占用">${safeEsc(safeFmtTokens(usedTok))}${budgetTok > 0 ? ` / ${safeEsc(safeFmtTokens(budgetTok))}` : ''} tok</span>`
      : '';

  const missionInteractions = Array.isArray(mission.interactions)
    ? mission.interactions
    : Array.isArray(mission.workflow?.interactions)
      ? mission.workflow.interactions
      : [];

  const asymmetricDagHtml = renderAsymmetricDagHtml(mission.nodes, {
    batchId: mission.batchId,
    keyPrefix: '',
    selectedNodeKey,
    retryingStepKeys,
    interactions: missionInteractions,
    renderRoleAvatar,
    esc: safeEsc,
  });

  let redlineActionsHtml = '';
  let barRedlineActionsHtml = '';
  if (mission.pendingRedline) {
    const rMsgId = String(mission.pendingRedline.msgId || '');
    const rBatchId = String(mission.pendingRedline.batchId || mission.batchId || '');
    const isBusy =
      busyRedlineMsgIds instanceof Set
        ? busyRedlineMsgIds.has(rMsgId)
        : Array.isArray(busyRedlineMsgIds) && busyRedlineMsgIds.includes(rMsgId);
    redlineActionsHtml = `
      <div class="ac-mc-redline-actions" data-redline-bar="${safeEsc(rMsgId)}">
        <button type="button" class="ac-mc-redline-btn is-approve" data-redline-decide="approve" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '提交中…' : '确认放行并继续'}</button>
        <button type="button" class="ac-mc-redline-btn is-reject" data-redline-decide="reject" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '处理中…' : '拒绝并取消'}</button>
      </div>
    `.trim();
    barRedlineActionsHtml = `
      <div class="ac-mc-bar-redline" data-redline-bar="${safeEsc(rMsgId)}">
        <button type="button" class="ac-mc-redline-btn ac-mc-bar-redline-btn is-approve" data-redline-decide="approve" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '提交中…' : '放行'}</button>
        <button type="button" class="ac-mc-redline-btn ac-mc-bar-redline-btn is-reject" data-redline-decide="reject" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '处理中…' : '拒绝'}</button>
      </div>
    `.trim();
  }

  let barRetryBtnHtml = '';
  if (!mission.pendingRedline && firstRetryableBlocked) {
    const bn = firstRetryableBlocked.node;
    const stepIdVal = String(bn.step?.stepId || bn.stepId || '');
    const stepIdxVal = bn.stepIndex !== undefined && bn.stepIndex !== null ? String(bn.stepIndex) : '';
    const msgIdVal = String(bn.msg?.id || '');
    const retryKey = getMissionRetryStepKey({
      batchId: mission.batchId,
      stepId: stepIdVal,
      stepIndex: stepIdxVal,
      roleId: bn.roleId,
      msgId: msgIdVal,
    });
    const isRetrying = isStepRetrying(retryKey);
    barRetryBtnHtml = `<button type="button" class="ac-mc-bar-retry-btn${isRetrying ? ' is-busy' : ''}" data-mc-retry-step="1" data-mc-batch="${safeEsc(mission.batchId)}" data-mc-step-id="${safeEsc(stepIdVal)}" data-mc-step-index="${safeEsc(stepIdxVal)}" data-mc-role="${safeEsc(bn.roleId)}" data-mc-msg="${safeEsc(msgIdVal)}" title="${safeEsc(`重试 ${bn.roleName} · ${bn.title}`)}"${isRetrying ? ' disabled' : ''}>${isRetrying ? '重试中…' : '↻ 重试'}</button>`;
  }

  const stamp = defaultFmtClock(mission.workflow?.updatedAt || mission.synthMsg?.updatedAt || mission.planMsg?.updatedAt);
  const digestPanelHtml =
    digest.tone !== 'done'
      ? `
      <div class="ac-mc-digest is-tone-${safeEsc(digest.tone)}">
        <div class="ac-mc-digest-head">
          <span class="ac-mc-digest-label">群管家实时战报 · ${safeEsc(digest.stageLabel)}</span>
          ${stamp ? `<span class="ac-mc-digest-stamp">${safeEsc(stamp)}</span>` : ''}
        </div>
        <div class="ac-mc-digest-text">${safeEsc(digest.text)}</div>
        ${redlineActionsHtml}
      </div>
    `.trim()
      : '';

  return `
<div class="ac-mc-dock" data-mc-batch="${safeEsc(mission.batchId)}">
  <section class="ac-mc-card${collapsed ? ' is-collapsed' : ' is-expanded'} is-tone-${safeEsc(digest.tone)}">
    <header class="ac-mc-head ac-mc-bar" data-mc-head="1">
      <div class="ac-mc-bar-l">
        <span class="ac-mc-badge">${digest.tone === 'live' ? '<span class="ac-mc-live-dot" aria-hidden="true"></span>' : ''}<span>${safeEsc(compactStageText)}</span><span class="ac-mc-badge-ratio">${safeEsc(`${mission.doneCount}/${mission.totalCount}`)}</span></span>
        <span class="ac-mc-bar-status" title="${safeEsc(fullTooltip)}">${safeEsc(barStatusText)}</span>
      </div>
      <div class="ac-mc-mini-nodes">${miniChipsHtml}</div>
      <div class="ac-mc-bar-r">
        ${barRedlineActionsHtml || barRetryBtnHtml}
        ${tokenPillHtml}
        <button type="button" class="ac-mc-btn ac-mc-btn-collapse${!collapsed ? ' is-active' : ''}" data-mc-toggle-collapse="1" aria-expanded="${collapsed ? 'false' : 'true'}">${collapsed ? '拓扑 ▾' : '收起拓扑 ▴'}</button>
      </div>
    </header>
    <div class="ac-mc-body ac-mc-overlay-panel">
      <div class="ac-mc-overlay-head">
        <div class="ac-mc-overlay-title-wrap">
          <span class="ac-mc-overlay-title" title="${safeEsc(mission.missionTitle)}">${safeEsc(mission.missionTitle)}</span>
          <span class="ac-mc-pill ac-mc-progress">${safeEsc(`${mission.doneCount} / ${mission.totalCount}`)}</span>
        </div>
        <div class="ac-mc-overlay-actions">
          <button type="button" class="ac-mc-btn ac-mc-btn-raw${showRawStream ? ' is-active' : ''}" data-mc-toggle-raw="1">${showRawStream ? '仅看结论' : '显示原始流'}</button>
          <button type="button" class="ac-mc-btn ac-mc-overlay-close" data-mc-toggle-collapse="1" aria-label="收起拓扑浮层">✕</button>
        </div>
      </div>
      <div class="ac-mc-dag-wrap">
        ${asymmetricDagHtml}
      </div>
      ${digestPanelHtml}
    </div>
  </section>
</div>
  `.trim();
}

/**
 * 4.5 Render inline Mission Run Strip (with expandable asymmetric DAG) anchored directly
 *     above each steward_synthesis card in the chat timeline.
 */
export function renderInlineMissionRunStripHtml(batchInfo, opts = {}) {
  if (!batchInfo || typeof batchInfo !== 'object') return '';
  const {
    expanded = false,
    selectedNodeKey = '',
    retryingStepKeys = new Set(),
    busyRedlineMsgIds = new Set(),
    renderRoleAvatar = null,
    fmtTokens = defaultFmtTokens,
    esc = defaultEsc,
  } = opts || {};

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeFmtTokens = typeof fmtTokens === 'function' ? fmtTokens : defaultFmtTokens;

  const batchId = String(batchInfo.batchId || '');
  const keyPrefix = String(batchInfo.keyPrefix || '');
  const nodes = Array.isArray(batchInfo.nodes) ? batchInfo.nodes : [];
  const workerNodes = Array.isArray(batchInfo.workerNodes) ? batchInfo.workerNodes : [];
  const digest = batchInfo.digest || buildRollingChiefDigest(batchInfo);

  const totalCount = Number.isFinite(Number(batchInfo.totalCount))
    ? Number(batchInfo.totalCount)
    : nodes.filter((n) => n && n.kind !== 'plan').length || workerNodes.length;
  const doneCount = Number.isFinite(Number(batchInfo.doneCount))
    ? Number(batchInfo.doneCount)
    : nodes.filter((n) => n && n.kind !== 'plan' && n.status === 'done').length;

  const hasAlert = Boolean(batchInfo.pendingRedline) || digest.tone === 'alert';
  const hasBlocked =
    workerNodes.some((w) => String(w.status || w.node?.status || '') === 'blocked') || digest.tone === 'warn';

  let badgeTone = 'live';
  let badgeText = `协同中 ${doneCount}/${totalCount}`;
  if (hasAlert) {
    badgeTone = 'alert';
    badgeText = `⚠ ${doneCount}/${totalCount} 待确认`;
  } else if (hasBlocked) {
    badgeTone = 'warn';
    badgeText = `⚠ ${doneCount}/${totalCount} 部分受阻`;
  } else if (batchInfo.isCompleted || digest.tone === 'done') {
    badgeTone = 'done';
    badgeText = `✓ ${doneCount}/${totalCount} 已闭环`;
  }

  const chipsHtml = workerNodes
    .map((w) => {
      const rawKey = String(w.key || w.node?.key || '');
      const fullKey = `${keyPrefix}${rawKey}`;
      const msgId = String(w.msgId || w.node?.msg?.id || '');
      const status = String(w.status || w.node?.status || 'done');
      const roleName = String(w.roleName || w.node?.roleName || w.roleId || '角色');
      const title = String(w.title || w.node?.title || roleName);
      const isSelected = Boolean(
        selectedNodeKey && (selectedNodeKey === fullKey || (!keyPrefix && selectedNodeKey === rawKey))
      );
      return `<button type="button" class="ac-inline-run-chip is-${safeEsc(status)}${isSelected ? ' is-selected' : ''}" data-mc-node="${safeEsc(fullKey)}"${msgId ? ` data-mc-open-msg="${safeEsc(msgId)}"` : ''} title="${safeEsc(`${roleName} · ${title}（${STATUS_LABELS[status] || '已完成'}）`)}"><span class="ac-inline-run-dot" aria-hidden="true"></span><span>${safeEsc(roleName)}</span></button>`;
    })
    .join('');

  const elapsedMs = Number(batchInfo.elapsedMs || 0);
  const totalTokens = Number(batchInfo.totalTokens || 0);
  const metaParts = [
    elapsedMs > 0 ? fmtElapsed(elapsedMs) : '',
    totalTokens > 0 ? `${safeFmtTokens(totalTokens)} tok` : '',
  ].filter(Boolean);
  const metaHtml =
    metaParts.length > 0 ? `<span class="ac-inline-run-meta">· ${safeEsc(metaParts.join(' · '))}</span>` : '';

  const batchInteractions = Array.isArray(batchInfo.interactions)
    ? batchInfo.interactions
    : Array.isArray(batchInfo.workflow?.interactions)
      ? batchInfo.workflow.interactions
      : [];
  let interChipHtml = '';
  if (batchInteractions.length > 0) {
    const qaCount = batchInteractions.filter((it) => it && String(it.type || '').trim() === 'peer_qa').length;
    const revCount = batchInteractions.filter((it) => {
      const t = String(it?.type || '').trim();
      return t === 'review_challenge' || t === 'revision' || t === 'review_revision';
    }).length;
    const interParts = [];
    if (qaCount > 0) interParts.push(`${qaCount} 次问答`);
    if (revCount > 0) interParts.push(`${revCount} 次互审修订`);
    if (interParts.length === 0) interParts.push(`${batchInteractions.length} 次协作互动`);
    interChipHtml = `<span class="ac-inline-run-inter" data-mc-inter-count="${safeEsc(String(batchInteractions.length))}">· ${safeEsc(interParts.join(' / '))}</span>`;
  }

  let expandedPanelHtml = '';
  if (expanded) {
    const asymmetricDagHtml = renderAsymmetricDagHtml(nodes, {
      batchId,
      keyPrefix,
      selectedNodeKey,
      retryingStepKeys,
      interactions: batchInteractions,
      renderRoleAvatar,
      esc: safeEsc,
    });

    let inlineDigestHtml = '';
    if (digest.tone !== 'done') {
      let redlineActionsHtml = '';
      if (batchInfo.pendingRedline) {
        const rMsgId = String(batchInfo.pendingRedline.msgId || '');
        const rBatchId = String(batchInfo.pendingRedline.batchId || batchId || '');
        const isBusy =
          busyRedlineMsgIds instanceof Set
            ? busyRedlineMsgIds.has(rMsgId)
            : Array.isArray(busyRedlineMsgIds) && busyRedlineMsgIds.includes(rMsgId);
        redlineActionsHtml = `
          <div class="ac-mc-redline-actions" data-redline-bar="${safeEsc(rMsgId)}">
            <button type="button" class="ac-mc-redline-btn is-approve" data-redline-decide="approve" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '提交中…' : '确认放行并继续'}</button>
            <button type="button" class="ac-mc-redline-btn is-reject" data-redline-decide="reject" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '处理中…' : '拒绝并取消'}</button>
          </div>
        `.trim();
      }
      const stamp = defaultFmtClock(
        batchInfo.workflow?.updatedAt || batchInfo.synthMsg?.updatedAt || batchInfo.planMsg?.updatedAt
      );
      inlineDigestHtml = `
        <div class="ac-mc-digest is-tone-${safeEsc(digest.tone)}">
          <div class="ac-mc-digest-head">
            <span class="ac-mc-digest-label">群管家实时战报 · ${safeEsc(digest.stageLabel)}</span>
            ${stamp ? `<span class="ac-mc-digest-stamp">${safeEsc(stamp)}</span>` : ''}
          </div>
          <div class="ac-mc-digest-text">${safeEsc(digest.text)}</div>
          ${redlineActionsHtml}
        </div>
      `.trim();
    }

    expandedPanelHtml = `
      <div class="ac-inline-dag-panel">
        <div class="ac-mc-dag-wrap">${asymmetricDagHtml}</div>
        ${inlineDigestHtml}
      </div>
    `.trim();
  }

  return `
<div class="ac-inline-run-wrap${expanded ? ' is-expanded' : ''}" data-mc-inline-batch="${safeEsc(batchId)}">
  <div class="ac-inline-run-strip">
    <div class="ac-inline-run-l">
      <span class="ac-inline-run-badge is-${safeEsc(badgeTone)}">${safeEsc(badgeText)}</span>
      ${chipsHtml ? `<div class="ac-inline-run-chips">${chipsHtml}</div>` : ''}
      ${metaHtml}
      ${interChipHtml}
    </div>
    <button type="button" class="ac-inline-run-dag-btn${expanded ? ' is-active' : ''}" data-mc-toggle-inline-dag="${safeEsc(batchId)}" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? '收起拓扑 ▴' : '拓扑 ▾'}</button>
  </div>
  ${expandedPanelHtml}
</div>
  `.trim();
}

function lookupMissionNode(mission, selectedNodeKey) {
  if (!mission || !selectedNodeKey) return null;
  const key = String(selectedNodeKey);
  if (mission.allNodesByKey instanceof Map && mission.allNodesByKey.has(key)) {
    return mission.allNodesByKey.get(key);
  }
  if (
    mission.allNodesByKey &&
    typeof mission.allNodesByKey === 'object' &&
    !(mission.allNodesByKey instanceof Map) &&
    mission.allNodesByKey[key]
  ) {
    return mission.allNodesByKey[key];
  }
  if (mission.nodesByKey && mission.nodesByKey[key]) {
    return mission.nodesByKey[key];
  }
  if (Array.isArray(mission.nodes)) {
    const direct = mission.nodes.find((n) => n && String(n.key) === key);
    if (direct) return direct;
  }
  if (mission.allNodesByMsgId instanceof Map && mission.allNodesByMsgId.has(key)) {
    return mission.allNodesByMsgId.get(key);
  }
  if (
    mission.allNodesByMsgId &&
    typeof mission.allNodesByMsgId === 'object' &&
    !(mission.allNodesByMsgId instanceof Map) &&
    mission.allNodesByMsgId[key]
  ) {
    return mission.allNodesByMsgId[key];
  }
  if (key.includes('::') && mission.batchBySynthMsgId instanceof Map) {
    const sepIdx = key.indexOf('::');
    const targetBatchId = key.slice(0, sepIdx);
    const rawNodeKey = key.slice(sepIdx + 2);
    for (const snap of mission.batchBySynthMsgId.values()) {
      if (snap && snap.batchId === targetBatchId && Array.isArray(snap.nodes)) {
        const found = snap.nodes.find((n) => n && String(n.key) === rawNodeKey);
        if (found) return found;
      }
    }
  }
  return null;
}

const MODAL_LIFECYCLE_TRACE_TOOLS = new Set([
  'queued',
  'running',
  'completed',
  'event',
  'pending',
  'started',
  'finished',
]);

const MODAL_INTERNAL_META_TRACE_TOOLS = new Set([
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

const LEADING_EN_PREAMBLE_LINE_RE =
  /^(?:(?:(?:First|Now|Next|Then|Finally|Okay|OK|Sure|Alright|Great|Good)[,:\s]+)*(?:I(?:'ll| will|'m going to| am going to| need to| should| want to)\s+(?:start by|begin by|pull|check|inspect|read|look(?:\s+at|\s+into)?|review|fetch|verify|run|execute|query|examine|analyze|investigate|gather|collect|list|search|find|open|test|debug|audit|scan|diagnose|trace|update|edit|fix|create|write|add|build|deploy|proceed|continue|compare|confirm|summarize|draft|prepare|retry)\b|I(?:'m| am)\s+(?:starting|beginning|pulling|checking|inspecting|reading|looking(?:\s+at|\s+into)?|reviewing|fetching|verifying|running|executing|querying|examining|analyzing|investigating|gathering|collecting|listing|searching|finding|opening|testing|debugging|auditing|scanning|diagnosing|tracing|updating|editing|fixing|creating|writing|adding|building|deploying|proceeding|continuing|comparing|confirming|summarizing|drafting|preparing|retrying)\b|Let(?:'s| me)\s+(?:start by|begin by|pull|check|inspect|read|look(?:\s+at|\s+into)?|review|fetch|verify|run|execute|query|examine|analyze|investigate|gather|collect|list|search|find|open|test|debug|audit|scan|diagnose|trace|write|add|update|fix|compare|confirm|summarize)\b)|(?:Now|Next|Then|First)[,:\s]+(?:write|add|run|check|verify|inspect|read|test|create|update|apply|pull|fetch|review|audit|build|compare|confirm|collect|gather|summarize|prepare|draft|fix|patch|list|search|find|open|diagnose|trace)\b|This is a retry\b|Retrying\s+(?:the\s+)?(?:step|task|check|audit|command|run)\b)[^。\n]*$/i;

const INLINE_EN_PREAMBLE_RE =
  /^(?:(?:(?:First|Now|Next|Then|Finally|Okay|OK|Sure|Alright|Great|Good)[,:\s]+)*(?:I(?:'ll| will|'m going to| am going to| need to| should| want to)\s+(?:start by|begin by|pull|check|inspect|read|look(?:\s+at|\s+into)?|review|fetch|verify|run|execute|query|examine|analyze|investigate|gather|collect|list|search|find|open|test|debug|audit|scan|diagnose|trace|update|edit|fix|create|write|add|build|deploy|proceed|continue|compare|confirm|summarize|draft|prepare|retry)\b|I(?:'m| am)\s+(?:starting|beginning|pulling|checking|inspecting|reading|looking(?:\s+at|\s+into)?|reviewing|fetching|verifying|running|executing|querying|examining|analyzing|investigating|gathering|collecting|listing|searching|finding|opening|testing|debugging|auditing|scanning|diagnosing|tracing|updating|editing|fixing|creating|writing|adding|building|deploying|proceeding|continuing|comparing|confirming|summarizing|drafting|preparing|retrying)\b|Let(?:'s| me)\s+(?:start by|begin by|pull|check|inspect|read|look(?:\s+at|\s+into)?|review|fetch|verify|run|execute|query|examine|analyze|investigate|gather|collect|list|search|find|open|test|debug|audit|scan|diagnose|trace|write|add|update|fix|compare|confirm|summarize)\b)|(?:Now|Next|Then|First)[,:\s]+(?:write|add|run|check|verify|inspect|read|test|create|update|apply|pull|fetch|review|audit|build|compare|confirm|collect|gather|summarize|prepare|draft|fix|patch|list|search|find|open|diagnose|trace)\b|This is a retry\b|Retrying\s+(?:the\s+)?(?:step|task|check|audit|command|run)\b)[^。\n\u4e00-\u9fff!?]*?[.!?][ \t]+/i;

/**
 * Strip legacy pre-tool English narration lines before Chinese Markdown output
 * while preserving all Markdown formatting (headings, tables, lists, code fences).
 */
export function stripLeadingEnglishPreamble(rawContent) {
  const original = String(rawContent ?? '').trim();
  if (!original) return '';
  if (original.startsWith('```')) return original;

  let text = original.replace(/\r\n/g, '\n');

  // 1. Strip up to 4 leading standalone English narration lines
  for (let i = 0; i < 4; i += 1) {
    const nlIdx = text.indexOf('\n');
    if (nlIdx < 0) break;
    const firstLine = text.slice(0, nlIdx).trim();
    if (!firstLine) {
      text = text.slice(nlIdx + 1);
      continue;
    }
    if (/[\u4e00-\u9fff]/.test(firstLine) || firstLine.startsWith('```')) break;
    if (LEADING_EN_PREAMBLE_LINE_RE.test(firstLine)) {
      const rest = text.slice(nlIdx + 1).replace(/^\n+/, '');
      if (!rest.trim()) break;
      text = rest;
      continue;
    }
    break;
  }

  // 2. Also handle single-line prefix like "I'll start by checking... ### 结论" or "Now I'll check nodes. 集群正常"
  if (/[\u4e00-\u9fff]/.test(text)) {
    for (let i = 0; i < 3; i += 1) {
      const next = text.replace(INLINE_EN_PREAMBLE_RE, '');
      if (next === text || !next.trim()) break;
      text = next;
    }
  }

  return text.trim() || original;
}

function decodeJsonEscapedFragment(str) {
  return String(str || '')
    .replace(/\\(?:u([0-9a-fA-F]{4})|([nrt"\\/bf]))/g, (m, hex, escChar) => {
      if (hex) {
        return String.fromCharCode(parseInt(hex, 16));
      }
      switch (escChar) {
        case 'n':
          return '\n';
        case 'r':
          return '\r';
        case 't':
          return '\t';
        case '"':
          return '"';
        case '\\':
          return '\\';
        case '/':
          return '/';
        case 'b':
          return '\b';
        case 'f':
          return '\f';
        default:
          return m;
      }
    })
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function extractTextFromParsedToolJson(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { text: '', exitCode: null };
  let exitCode = null;
  for (const k of ['exitCode', 'exit_code', 'code', 'returnCode', 'return_code']) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
      const n = Number(obj[k]);
      if (Number.isInteger(n)) {
        exitCode = n;
        break;
      }
    }
  }

  const stdout = typeof obj.stdout === 'string' ? obj.stdout : '';
  const stderr = typeof obj.stderr === 'string' ? obj.stderr : '';
  if (stdout || stderr) {
    const parts = [];
    if (stdout.trim()) parts.push(stdout);
    if (stderr.trim()) parts.push(stdout.trim() ? `[stderr]\n${stderr}` : stderr);
    return { text: parts.join('\n\n'), exitCode };
  }

  const primaryKeys = ['output', 'result', 'content', 'text', 'message', 'error'];
  for (const k of primaryKeys) {
    if (typeof obj[k] === 'string' && obj[k].trim()) {
      let val = obj[k];
      if (k !== 'error' && typeof obj.error === 'string' && obj.error.trim() && !val.includes(obj.error.trim())) {
        val = `${val}\n[error]\n${obj.error}`;
      }
      return { text: val, exitCode };
    }
  }
  try {
    return { text: JSON.stringify(obj, null, 2), exitCode };
  } catch {
    return { text: String(obj), exitCode };
  }
}

/**
 * Unwrap JSON-wrapped or mid-JSON-truncated tool outputs into clean multiline text
 * and extract any leading `Command exited with code N.` status.
 */
export function unwrapToolOutputPayload(raw) {
  if (raw === null || raw === undefined) {
    return { text: '', exitCode: null };
  }

  let text = '';
  let exitCode = null;

  if (typeof raw === 'object') {
    const extracted = extractTextFromParsedToolJson(raw);
    text = extracted.text;
    exitCode = extracted.exitCode;
  } else {
    const trimmed = String(raw).trim();
    if (!trimmed) return { text: '', exitCode: null };
    text = trimmed;

    if (trimmed.startsWith('{')) {
      let parsed = null;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }

      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const extracted = extractTextFromParsedToolJson(parsed);
        text = extracted.text;
        exitCode = extracted.exitCode;
      } else {
        // Handle mid-JSON truncated trace payload such as:
        // {"output": "Command exited with code 0.\n\nCommand output:\n...
        const truncMatch =
          /^\{\s*"(?:output|stdout|stderr|result|error|message|content|text)"\s*:\s*"([\s\S]+)$/.exec(trimmed);
        if (truncMatch) {
          let body = truncMatch[1];
          // Strip trailing partial JSON closing or dangling escape sequence
          body = body.replace(/"\s*,?\s*\}?\s*$/, '').replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, '');
          text = decodeJsonEscapedFragment(body);
        }
      }
    }
  }

  text = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Condense verbose DSH truncation notice preamble if present before command output
  const dshTruncHeaderRe =
    /^The tool's output was truncated due to being too long\.[\s\S]*?(?:Here is a preview[^\n]*:\n+|\n{2,})(?=Command exited with code\b)/i;
  if (dshTruncHeaderRe.test(text)) {
    text = text.replace(dshTruncHeaderRe, '');
  }

  // Parse and strip leading "Command exited with code N.\n\nCommand output:\n"
  const exitHeaderRe = /^\s*Command exited with code\s+(-?\d+)\.?[ \t]*(?:\n+|$)/i;
  const exitMatch = exitHeaderRe.exec(text);
  if (exitMatch) {
    const parsedCode = Number(exitMatch[1]);
    if (Number.isInteger(parsedCode)) {
      exitCode = parsedCode;
    }
    text = text.slice(exitMatch[0].length);
  }
  text = text.replace(/^[ \t]*Command output:[ \t]*(?:\n|$)/i, '');

  text = text.replace(/^\n+/, '').replace(/\s+$/, '');
  return { text, exitCode };
}

function capModalPreText(text, maxLen) {
  const s = String(text || '');
  if (!s || s.length <= maxLen) return s;
  return `${s.slice(0, maxLen).trimEnd()}\n…（已省略剩余内容）`;
}

function isModalNonToolTrace(tr) {
  if (!tr || typeof tr !== 'object') return true;
  const rawType = String(tr.type || '').trim().toLowerCase();
  const rawKind = String(tr.kind || '').trim().toLowerCase();
  const toolKey = String(tr.tool || '').trim().toLowerCase();
  const nameKey = String(tr.name || '').trim().toLowerCase();
  const titleStr = String(tr.title || tr.label || '').trim();
  const titleLower = titleStr.toLowerCase();

  // Thought / progress traces
  if (
    rawKind === 'thought' ||
    rawType === 'thought' ||
    rawType === 'thinking' ||
    rawType === 'reasoning' ||
    rawKind === 'thinking' ||
    toolKey === 'thought' ||
    nameKey === 'thought' ||
    titleStr === '思考过程'
  ) {
    return true;
  }
  if (rawKind === 'progress' || rawType === 'progress' || toolKey === 'progress') {
    return true;
  }

  // Internal meta traces
  if (
    (toolKey && MODAL_INTERNAL_META_TRACE_TOOLS.has(toolKey)) ||
    (nameKey && MODAL_INTERNAL_META_TRACE_TOOLS.has(nameKey))
  ) {
    return true;
  }

  // Lifecycle-only traces
  const lifeName = titleLower || nameKey || toolKey;
  const isLifeName = MODAL_LIFECYCLE_TRACE_TOOLS.has(lifeName) || (!lifeName && MODAL_LIFECYCLE_TRACE_TOOLS.has(rawType));
  if (isLifeName) {
    const detail = String(tr.detail || tr.summary || tr.output || '').trim().toLowerCase();
    const hasArgs = Boolean(tr.args && String(tr.args).trim());
    if (!hasArgs && (!detail || detail === lifeName || MODAL_LIFECYCLE_TRACE_TOOLS.has(detail))) {
      return true;
    }
  }
  return false;
}

function getModalToolMatchKey(tr) {
  const raw = String(tr?.tool || tr?.name || tr?.title || tr?.label || '')
    .trim()
    .toLowerCase();
  return raw.replace(/^run\s+/i, '').trim();
}

function extractCommandLineField(text) {
  const s = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!s) return '';
  const m = /(?:^|\n)CommandLine\s*:\s*([\s\S]+?)(?=\n(?:Cwd|WaitMsBeforeAsync|SafeToAutoRun|IsDaemon|NotificationTimeoutSeconds|toolSummary)\s*:|$)/i.exec(
    s
  );
  if (m && m[1]) return m[1].trim();
  const pathM = /(?:^|\n)(?:Path|FilePath|TargetFile)\s*:\s*([^\n]+)/i.exec(s);
  if (pathM && pathM[1]) return pathM[1].trim();
  return '';
}

function extractCommandFromToolCallTrace(tr) {
  if (!tr || typeof tr !== 'object') return { command: '', consumedOutput: false };

  // 1. Explicit args field (object or string)
  if (tr.args !== undefined && tr.args !== null && tr.args !== '') {
    if (typeof tr.args === 'object') {
      const a = tr.args;
      const cmd = a.CommandLine || a.commandLine || a.command || a.cmd;
      if (typeof cmd === 'string' && cmd.trim()) return { command: cmd.trim(), consumedOutput: false };
      const path = a.Path || a.path || a.filePath || a.TargetFile;
      if (typeof path === 'string' && path.trim()) {
        const range =
          a.StartLine || a.EndLine ? ` (L${a.StartLine || 1}-${a.EndLine || ''})` : '';
        return { command: `${path.trim()}${range}`, consumedOutput: false };
      }
      try {
        return { command: JSON.stringify(a, null, 2), consumedOutput: false };
      } catch {
        return { command: String(a), consumedOutput: false };
      }
    }
    const argStr = String(tr.args).trim();
    if (argStr) {
      if (argStr.startsWith('{')) {
        try {
          const parsed = JSON.parse(argStr);
          if (parsed && typeof parsed === 'object') {
            return extractCommandFromToolCallTrace({ args: parsed });
          }
        } catch {
          // fall through
        }
      }
      const extracted = extractCommandLineField(argStr);
      return { command: extracted || argStr, consumedOutput: false };
    }
  }

  // 2. Check tr.detail and tr.output for explicit CommandLine: / Path: fields
  const detailStr = typeof tr.detail === 'string' ? tr.detail.trim() : '';
  const outputStr = typeof tr.output === 'string' ? tr.output.trim() : '';
  const summaryStr = typeof tr.summary === 'string' ? tr.summary.trim() : '';

  const fromDetail = extractCommandLineField(detailStr);
  if (fromDetail) return { command: fromDetail, consumedOutput: false };

  const fromOutput = extractCommandLineField(outputStr);
  if (fromOutput) return { command: fromOutput, consumedOutput: true };

  if (detailStr && !detailStr.startsWith('{') && !/^Command exited with code\b/i.test(detailStr)) {
    return { command: detailStr, consumedOutput: false };
  }
  if (summaryStr && summaryStr !== String(tr.title || '').trim()) {
    return { command: summaryStr, consumedOutput: false };
  }

  // 3. Fallback to tr.title when it looks like a command rather than a generic tool name or Chinese label
  const titleStr = String(tr.title || '').trim();
  const toolStr = String(tr.tool || tr.name || '').trim();
  if (
    titleStr &&
    titleStr.toLowerCase() !== toolStr.toLowerCase() &&
    !/[\u4e00-\u9fff]/.test(titleStr)
  ) {
    return { command: titleStr, consumedOutput: false };
  }

  return { command: '', consumedOutput: false };
}

function summarizeShellCommand(command, fallbackTitle = '') {
  const rawCmd = String(command || '').replace(/\r\n/g, '\n').trim();
  const rawTitle = String(fallbackTitle || '').replace(/\s+/g, ' ').trim();
  if (rawTitle && /[\u4e00-\u9fff]/.test(rawTitle) && rawTitle.length <= 64) {
    return rawTitle;
  }
  const source = rawCmd || rawTitle;
  if (!source) return '执行命令';

  const oneLine = source.replace(/\s+/g, ' ').trim();

  const dockerExecMatch = /^docker\s+exec(?:\s+-[a-zA-Z]+)*\s+([A-Za-z0-9_.-]+)\s+([\s\S]+)$/i.exec(oneLine);
  if (dockerExecMatch) {
    const container = dockerExecMatch[1];
    const inner = dockerExecMatch[2]
      .replace(/^(?:(?:ba)?sh|zsh|pwsh|powershell)\s+(?:-[a-zA-Z]+\s+)*["']?([\s\S]+?)["']?$/i, '$1')
      .trim();
    const ops = [];
    if (/\bsed\b/.test(inner)) ops.push('sed');
    if (/\b(?:grep|rg|egrep|fgrep)\b/.test(inner)) ops.push('grep');
    if (/\b(?:cat|head|tail|nl)\b/.test(inner)) ops.push('cat');
    if (/\b(?:node|npm|npx)\b/.test(inner)) ops.push('node');
    if (/\b(?:ls|find|stat)\b/.test(inner)) ops.push('ls/find');
    const fileMatch = inner.match(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}/);
    if (ops.length > 0 && inner.length > 40) {
      const target = fileMatch ? fileMatch[0] : '源码';
      return `docker exec ${container} · ${ops.slice(0, 2).join('/')} ${target}`;
    }
    const shortInner = inner.length > 44 ? `${inner.slice(0, 43).trimEnd()}…` : inner;
    return `docker exec ${container} · ${shortInner}`;
  }

  const unwrapped = oneLine
    .replace(/^(?:pwsh|powershell)(?:\.exe)?\s+(?:-[A-Za-z]+\s+)*-Command\s+["']?([\s\S]+?)["']?$/i, '$1')
    .replace(/^(?:(?:ba)?sh|zsh)\s+-[a-zA-Z]*c\s+["']?([\s\S]+?)["']?$/i, '$1')
    .trim();

  const finalLine = unwrapped || oneLine;
  return finalLine.length > 68 ? `${finalLine.slice(0, 67).trimEnd()}…` : finalLine;
}

function classifyToolStep(rawTool, rawTitle, command) {
  const tool = String(rawTool || '').trim().toLowerCase();
  const title = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  const cmd = String(command || '').trim();

  const isShell =
    /^(?:run_command|shell_exec|ssh_exec|bash|sh|exec|execute_command|terminal|powershell|pwsh|cmd)$/.test(tool) ||
    (!tool && /^(?:docker|ssh|curl|grep|sed|cat|git|node|npm|ss|mtr|ping|iptables|nft|uptime)\b/i.test(cmd || title));
  if (isShell) {
    return {
      kindKey: 'shell',
      kindLabel: 'Shell',
      shortTitle: summarizeShellCommand(cmd, title && title.toLowerCase() !== tool ? title : ''),
    };
  }

  if (/^(?:read_file|view_file|read|cat_file)$/.test(tool)) {
    const target = cmd || (title && title.toLowerCase() !== tool ? title : '');
    const shortTarget = target.length > 64 ? `…${target.slice(-63)}` : target;
    return {
      kindKey: 'read',
      kindLabel: '读文件',
      shortTitle: shortTarget || '读取文件内容',
    };
  }

  if (/^(?:write_file|edit_file|replace_file_content|multi_replace_file_content|apply_patch|write_to_file)$/.test(tool)) {
    const target = cmd || (title && title.toLowerCase() !== tool ? title : '');
    const shortTarget = target.length > 64 ? `…${target.slice(-63)}` : target;
    return {
      kindKey: 'edit',
      kindLabel: '改文件',
      shortTitle: shortTarget || '修改文件',
    };
  }

  if (/^(?:grep_search|find_by_name|search_files|list_dir|glob|rg|ripgrep)$/.test(tool)) {
    const label = title && title.toLowerCase() !== tool ? title : cmd || '代码检索';
    return {
      kindKey: 'search',
      kindLabel: '检索',
      shortTitle: label.length > 64 ? `${label.slice(0, 63)}…` : label,
    };
  }

  if (/^(?:search_web|web_search|fetch_url|read_url_content|http_request|curl)$/.test(tool)) {
    const label = title && title.toLowerCase() !== tool ? title : cmd || '网络请求';
    return {
      kindKey: 'web',
      kindLabel: '网络',
      shortTitle: label.length > 64 ? `${label.slice(0, 63)}…` : label,
    };
  }

  if (tool === 'model_gateway_chat' || tool === 'llm_chat') {
    const label = title && title.toLowerCase() !== tool ? title : '模型对话推理';
    return {
      kindKey: 'model',
      kindLabel: '模型直连',
      shortTitle: label.length > 64 ? `${label.slice(0, 63)}…` : label,
    };
  }

  if (/^(?:fw_check|firewall|security_scan|audit)/.test(tool)) {
    const label = title && title.toLowerCase() !== tool ? title : cmd || tool;
    return {
      kindKey: 'security',
      kindLabel: '安全核查',
      shortTitle: label.length > 64 ? `${label.slice(0, 63)}…` : label,
    };
  }

  if (/^(?:session_|hub_session_|recall_cleared_history)/.test(tool)) {
    const label = title && title.toLowerCase() !== tool ? title : tool;
    return {
      kindKey: 'session',
      kindLabel: '会话',
      shortTitle: label.length > 64 ? `${label.slice(0, 63)}…` : label,
    };
  }

  const fallbackName = title || tool || cmd || '工具调用';
  return {
    kindKey: 'tool',
    kindLabel: '工具',
    shortTitle: fallbackName.length > 68 ? `${fallbackName.slice(0, 67)}…` : fallbackName,
  };
}

/**
 * Extract rich, paired, un-truncated tool steps directly from `primaryMsg.traces`
 * for the Subagent Context Modal, with graceful fallback to `fallbackSteps`.
 */
export function extractRichToolStepsForModal(primaryMsg, fallbackSteps = [], { isRunning = false } = {}) {
  const traces = Array.isArray(primaryMsg?.traces) ? primaryMsg.traces : [];
  const steps = [];

  for (const tr of traces) {
    if (isModalNonToolTrace(tr)) continue;

    const rawType = String(tr.type || '').trim().toLowerCase();
    const rawKind = String(tr.kind || '').trim().toLowerCase();
    const isToolResult = rawType === 'tool_result' || rawKind === 'tool_result';
    const callId = String(tr.callId || tr.toolCallId || '').trim();
    const matchKey = getModalToolMatchKey(tr);
    const rawTool = String(tr.tool || tr.name || '').trim();
    const rawTitle = String(tr.title || tr.label || '').trim();
    const rawSt = String(tr.status || '').trim().toLowerCase();
    const parsedStatus = ['error', 'failed', 'cancelled'].includes(rawSt)
      ? 'failed'
      : ['running', 'pending', 'in_progress', 'started'].includes(rawSt)
        ? 'running'
        : 'completed';
    const dur = Number(tr.durationMs) > 0 ? Number(tr.durationMs) : 0;

    if (isToolResult) {
      const rawOut = tr.output ?? tr.detail ?? tr.summary ?? '';
      const unwrapped = unwrapToolOutputPayload(rawOut);
      let matched = null;
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        const cand = steps[i];
        if (cand._hasResult) continue;
        if (callId && cand.callId && cand.callId === callId) {
          matched = cand;
          break;
        }
        if (matchKey && cand._matchKey === matchKey) {
          matched = cand;
          break;
        }
      }
      if (!matched && (!matchKey || matchKey === 'tool' || matchKey === 'tool_result')) {
        for (let i = steps.length - 1; i >= 0; i -= 1) {
          if (!steps[i]._hasResult && steps[i].status === 'running') {
            matched = steps[i];
            break;
          }
        }
      }

      const effectiveStatus =
        parsedStatus === 'failed' || (unwrapped.exitCode !== null && unwrapped.exitCode !== 0)
          ? 'failed'
          : 'completed';

      if (matched) {
        matched.status = effectiveStatus;
        matched._hasResult = true;
        if (dur > 0) matched.durationMs = dur;
        if (unwrapped.exitCode !== null) matched.exitCode = unwrapped.exitCode;
        if (unwrapped.text) matched.output = capModalPreText(unwrapped.text, 6000);
        continue;
      }

      const cls = classifyToolStep(rawTool, rawTitle, '');
      steps.push({
        callId,
        _matchKey: matchKey,
        _hasResult: true,
        tool: rawTool,
        kindKey: cls.kindKey,
        kindLabel: cls.kindLabel,
        shortTitle: cls.shortTitle,
        status: effectiveStatus,
        command: '',
        output: capModalPreText(unwrapped.text, 6000),
        exitCode: unwrapped.exitCode,
        durationMs: dur,
      });
      continue;
    }

    // tool_call (or combined single-entry tool trace)
    const { command, consumedOutput } = extractCommandFromToolCallTrace(tr);
    let inlineOutput = '';
    let inlineExitCode = null;
    if (!consumedOutput && tr.output !== undefined && tr.output !== null && String(tr.output).trim()) {
      const unwrapped = unwrapToolOutputPayload(tr.output);
      inlineOutput = capModalPreText(unwrapped.text, 6000);
      inlineExitCode = unwrapped.exitCode;
    }

    const effectiveStatus =
      parsedStatus === 'failed' || (inlineExitCode !== null && inlineExitCode !== 0)
        ? 'failed'
        : parsedStatus;

    if (callId) {
      const existing = steps.find((s) => s.callId && s.callId === callId);
      if (existing) {
        existing.status = effectiveStatus;
        if (dur > 0) existing.durationMs = dur;
        if (command && !existing.command) {
          existing.command = capModalPreText(command, 2000);
          const cls = classifyToolStep(existing.tool || rawTool, rawTitle, command);
          existing.kindKey = cls.kindKey;
          existing.kindLabel = cls.kindLabel;
          existing.shortTitle = cls.shortTitle;
        }
        if (inlineOutput) {
          existing.output = inlineOutput;
          existing._hasResult = true;
        }
        if (inlineExitCode !== null) existing.exitCode = inlineExitCode;
        continue;
      }
    }

    const cls = classifyToolStep(rawTool, rawTitle, command);
    steps.push({
      callId,
      _matchKey: matchKey,
      _hasResult: Boolean(inlineOutput),
      tool: rawTool,
      kindKey: cls.kindKey,
      kindLabel: cls.kindLabel,
      shortTitle: cls.shortTitle,
      status: effectiveStatus,
      command: capModalPreText(command, 2000),
      output: inlineOutput,
      exitCode: inlineExitCode,
      durationMs: dur,
    });
  }

  // Fallback to extractUnifiedThinkingData's toolSteps if primaryMsg.traces yielded nothing
  if (steps.length === 0 && Array.isArray(fallbackSteps) && fallbackSteps.length > 0) {
    for (const st of fallbackSteps) {
      if (!st || typeof st !== 'object') continue;
      const unwrapped = unwrapToolOutputPayload(st.detail || st.output || '');
      const cls = classifyToolStep(st.tool || st.key || '', st.name || '', '');
      const rawStatus = String(st.status || 'completed').toLowerCase();
      const status =
        rawStatus === 'failed' || (unwrapped.exitCode !== null && unwrapped.exitCode !== 0)
          ? 'failed'
          : rawStatus === 'running'
            ? 'running'
            : 'completed';
      steps.push({
        callId: String(st.callId || ''),
        tool: String(st.tool || st.key || ''),
        kindKey: cls.kindKey,
        kindLabel: cls.kindLabel,
        shortTitle: cls.shortTitle,
        status,
        command: '',
        output: capModalPreText(unwrapped.text, 6000),
        exitCode: unwrapped.exitCode,
        durationMs: Number(st.durationMs) > 0 ? Number(st.durationMs) : 0,
      });
    }
  }

  if (!isRunning) {
    const msgFailed = ['failed', 'error', 'cancelled', 'expired'].includes(
      String(primaryMsg?.status || '').toLowerCase()
    );
    for (const st of steps) {
      if (st.status === 'running') {
        st.status = msgFailed ? 'failed' : 'completed';
      }
    }
  }

  return steps.map(({ _matchKey, _hasResult, ...publicStep }) => publicStep);
}

function highlightInlineCodeEscaped(rawText, safeEsc) {
  const escaped = safeEsc(rawText);
  if (!escaped) return '';

  // Step 1: Convert explicit backtick spans `...` into <code> tokens first
  const codeTokens = [];
  const withBackticks = escaped.replace(/`([^`\n]+)`/g, (_, inner) => {
    const idx = codeTokens.push(`<code class="ac-inline-code">${inner}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });

  // Step 2: Safely highlight technical tokens outside HTML entities and existing code spans
  const tokenRe =
    /(\u0000CODE\d+\u0000|&(?:[a-z]+|#\d+|#x[0-9a-f]+);)|((?:\.{0,2}\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]{1,8}|:\d+(?::\d+)?)|\/(?:etc|var|opt|usr|app|home|tmp|srv|proc|sys|root)(?:\/[A-Za-z0-9_.-]+)+(?::\d+)?|\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2}|:\d{1,5})\b|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b)/g;

  const highlighted = withBackticks.replace(tokenRe, (full, passthrough, tech) => {
    if (passthrough) return passthrough;
    if (tech) return `<code class="ac-inline-code">${tech}</code>`;
    return full;
  });

  return highlighted.replace(/\u0000CODE(\d+)\u0000/g, (_, idxStr) => codeTokens[Number(idxStr)] || '');
}

const HANDOFF_VERDICT_RE =
  /^(?:【[^】]{1,28}】|(?:评审结论|验收结论|核查结论|审计结论|总结论|总体结论|最终结论|结论|判定)\s*[：:])/;

const BARE_SECTION_HEADER_RE =
  /^(?:结论|总结论|总体结论|最终结论|核心结论|核查结论|审计结论|评审结论|验收结论|缺陷定位|问题定位|关键发现|主要发现|问题清单|风险清单|影响说明|风险评估|修复建议|整改建议|优化建议|排查结论|巡检结论|检查结果|核查结果|总结|摘要|概况|背景|现状|执行结果|交接摘要)\s*[：:]?$/;

function cleanHandoffInlineMarkdown(line) {
  return String(line ?? '')
    .replace(/<br\s*\/?>/gi, '；')
    .replace(/\[`([^`\n]{1,120})`\]\((?:file:\/\/|https?:\/\/)[^\s)<>"]+\)/g, '`$1`')
    .replace(/\[([^\]\n]{1,120})\]\(file:\/\/[^\s)<>"]+\)/g, '`$1`')
    .replace(/\[([^\]\n]{1,120})\]\(https?:\/\/[^\s)<>"]+\)/g, '$1')
    .replace(/\*\*([^\n*]+?)\*\*/g, '$1')
    .replace(/__([^\n_]+?)__/g, '$1')
    .replace(/~~([^\n~]+?)~~/g, '$1')
    .replace(/([。！？：；:;.!?])\s*；+/g, '$1 ')
    .replace(/；{2,}/g, '；')
    .replace(/^\s*[-*+•]\s+\[[ xX]\]\s*/, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .trim();
}

/**
 * Format a dense handoff summary into structured HTML:
 * - strips Markdown table divider noise, file:// markdown links, and orphan section headings
 * - cleans double punctuation (`。；` / `：；`)
 * - splits on `；`, newlines, and inline `1) ... 2) ...` enumerations
 * - promotes verdict lead into `.ac-mc-handoff-lead`
 * - renders items as `.ac-mc-handoff-list` with safe `<code class="ac-inline-code">` highlighting
 */
export function formatStructuredHandoffHtml(rawText, esc = defaultEsc) {
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const raw = String(rawText ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '';

  // Clean Markdown table divider noise, markdown links, & standalone divider dashes
  const cleanedLines = raw
    .split('\n')
    .map((line) =>
      cleanHandoffInlineMarkdown(
        line
          .replace(/\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+(?:\|)?/g, ' ')
          .replace(/(?:^|[\s；;])(?::?-{2,}:?\s+){1,}:?-{2,}:?(?=[\s；;]|$)/g, ' ')
          .replace(/^\s*\|+|\|+\s*$/g, '')
          .replace(/\s*\|\s*/g, ' · ')
          .trim()
      )
    )
    .filter((line) => line && !/^[-—–_:|\s·;；]+$/.test(line));

  if (cleanedLines.length === 0) return '';

  const items = [];
  for (const line of cleanedLines) {
    const noBullet = line.replace(/^\s*[-*+•·]\s+/, '').trim();
    const semiParts = noBullet
      .split(/\s*；\s*/)
      .map((s) => s.replace(/([。！？：:])\s*$/, '$1').trim())
      .filter((s) => s && !/^[-—–_:|\s·;；]+$/.test(s) && !BARE_SECTION_HEADER_RE.test(s));

    for (const part of semiParts) {
      // Split inline numbered points like "1) ... 2) ... 3) ..."
      const hasInlineNumbered = /(?:^|[\s：:】])1[)）]\s*\S[\s\S]*[\s；;，,。]2[)）]\s*\S/.test(part);
      if (hasInlineNumbered) {
        const subParts = part
          .split(/(?:(?<=[：:】])\s*|\s+)(?=\d{1,2}[)）]\s*)/)
          .map((s) => s.trim())
          .filter((s) => s && !BARE_SECTION_HEADER_RE.test(s));
        for (const sp of subParts) {
          if (sp) items.push(sp);
        }
      } else {
        items.push(part);
      }
    }
  }

  if (items.length === 0) return '';

  let leadHtml = '';
  let listItems = items;
  if (HANDOFF_VERDICT_RE.test(items[0])) {
    leadHtml = `<div class="ac-mc-handoff-lead">${highlightInlineCodeEscaped(items[0], safeEsc)}</div>`;
    listItems = items.slice(1);
  }

  const listHtml =
    listItems.length > 0
      ? `<ul class="ac-mc-handoff-list">${listItems
          .map((it) => `<li>${highlightInlineCodeEscaped(it, safeEsc)}</li>`)
          .join('')}</ul>`
      : '';

  return `${leadHtml}${listHtml}`;
}

function formatThoughtProseHtml(rawThought, safeEsc) {
  const norm = String(rawThought || '').replace(/\r\n/g, '\n').trim();
  if (!norm) return '';
  let blocks = norm
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 1 && blocks[0].includes('\n')) {
    blocks = blocks[0]
      .split(/\n+/)
      .map((b) => b.trim())
      .filter(Boolean);
  }
  return blocks.map((b) => `<p>${safeEsc(b).replace(/\n/g, '<br>')}</p>`).join('');
}

function buildInteractionSummaryText(interactions = []) {
  const list = Array.isArray(interactions) ? interactions.filter(Boolean) : [];
  if (list.length === 0) return '';
  const qaCount = list.filter((it) => String(it.type || '').trim() === 'peer_qa').length;
  const revCount = list.filter((it) => {
    const t = String(it?.type || '').trim();
    return t === 'review_challenge' || t === 'revision' || t === 'review_revision';
  }).length;
  const parts = [];
  if (qaCount > 0) parts.push(`${qaCount} 次问答`);
  if (revCount > 0) parts.push(`${revCount} 次互审修订`);
  if (parts.length === 0) parts.push(`${list.length} 次协作互动`);
  return parts.join(' / ');
}

function resolvePrimaryMsgForNode(mission, node, selectedMsgId = '', extraMessages = null) {
  const defaultPrimary =
    node?.msg || (Array.isArray(node?.msgs) && node.msgs.length > 0 ? node.msgs[node.msgs.length - 1] : null);
  const targetId = String(selectedMsgId || '').trim();
  if (!targetId) return { primaryMsg: defaultPrimary, isSelectedOverride: false };

  if (node?.msg && String(node.msg.id || '') === targetId) {
    return { primaryMsg: node.msg, isSelectedOverride: false };
  }

  const nodeLists = [node?.msgs, node?.stepMsgs, node?.failedMsgs];
  for (const arr of nodeLists) {
    if (!Array.isArray(arr)) continue;
    const hit = arr.find((m) => m && String(m.id || '') === targetId);
    if (hit) {
      return { primaryMsg: hit, isSelectedOverride: hit !== defaultPrimary };
    }
  }

  const stepWorkerIds = Array.isArray(node?.step?.workerMsgIds)
    ? node.step.workerMsgIds.map((x) => String(x || '').trim())
    : [];
  const stepFailedIds = Array.isArray(node?.step?.failedWorkerMsgIds)
    ? node.step.failedWorkerMsgIds.map((x) => String(x || '').trim())
    : [];
  const mappedNode =
    mission?.allNodesByMsgId instanceof Map
      ? mission.allNodesByMsgId.get(targetId)
      : mission?.allNodesByMsgId && typeof mission.allNodesByMsgId === 'object'
        ? mission.allNodesByMsgId[targetId]
        : null;
  const isAssociated =
    stepWorkerIds.includes(targetId) ||
    stepFailedIds.includes(targetId) ||
    mappedNode === node;

  if (isAssociated) {
    const lookupInMap = (mp) => {
      if (mp instanceof Map && mp.has(targetId)) return mp.get(targetId);
      if (mp && typeof mp === 'object' && !(mp instanceof Map) && mp[targetId]) return mp[targetId];
      return null;
    };
    const found =
      lookupInMap(mission?.allMsgsById) ||
      lookupInMap(mission?.msgById) ||
      (Array.isArray(extraMessages) ? extraMessages.find((m) => m && String(m.id || '') === targetId) || null : null);
    if (found) {
      return { primaryMsg: found, isSelectedOverride: found !== defaultPrimary };
    }
  }

  return { primaryMsg: defaultPrimary, isSelectedOverride: false };
}

function buildNodeDetailParts(mission, node, opts = {}) {
  const {
    tab = 'output',
    mode = 'modal', // 'modal' | 'split'
    selectedMsgId = '',
    messages = null,
    retryingStepKeys = new Set(),
    busyRedlineMsgIds = new Set(),
    renderRoleAvatar = null,
    renderMarkdownLite = null,
    renderGenUiForMsg = null,
    renderHtmlPreviewForMsg = null,
    renderAttachmentsForMsg = null,
    extractUnifiedThinkingData = null,
    resolveMessageUsageTokens = null,
    fmtClock = defaultFmtClock,
    fmtTokens = defaultFmtTokens,
    esc = defaultEsc,
  } = opts;

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeFmtTokens = typeof fmtTokens === 'function' ? fmtTokens : defaultFmtTokens;
  const safeFmtClock = typeof fmtClock === 'function' ? fmtClock : defaultFmtClock;

  const { primaryMsg, isSelectedOverride } = resolvePrimaryMsgForNode(mission, node, selectedMsgId, messages);
  const primaryMsgSt = String(primaryMsg?.status || '').trim().toLowerCase();
  const isRunning = isSelectedOverride
    ? primaryMsgSt === 'running'
    : node.status === 'running' || primaryMsgSt === 'running';
  const isFailedNode = isSelectedOverride
    ? ['failed', 'error', 'cancelled', 'expired'].includes(primaryMsgSt)
    : node.status === 'blocked' || node.status === 'failed' || ['failed', 'error', 'cancelled', 'expired'].includes(primaryMsgSt);

  let failCardHtml = '';
  if (isFailedNode) {
    const failure = isSelectedOverride
      ? diagnoseMissionNodeFailure({ step: node.step, msg: primaryMsg, status: 'blocked' })
      : node.failureDiagnosis || diagnoseMissionNodeFailure(node);
    const metricsBadge = [failure.durationText, failure.traceCount > 0 ? `${failure.traceCount}步` : '']
      .filter(Boolean)
      .join(' · ');
    const autoRetryBadgeHtml =
      failure.autoRetryCount > 0
        ? `<span class="ac-mc-fail-badge is-retry-count">已自动重试 ${safeEsc(String(failure.autoRetryCount))} 次</span>`
        : '';
    const metricsBadgeHtml = metricsBadge ? `<span class="ac-mc-fail-badge">${safeEsc(metricsBadge)}</span>` : '';
    const canShowRetryBtn = Boolean(
      node.kind === 'step' && (!isSelectedOverride || node.status === 'blocked') && failure.retryable !== false
    );
    const failureSummaryText = formatFailureSummaryForDisplay(failure, { allowRetry: canShowRetryBtn });
    const partialHtml =
      failure.partialFindings && !failureSummaryText.includes(failure.partialFindings)
        ? `<div class="ac-mc-fail-findings">中断前阶段进展：${safeEsc(failure.partialFindings)}</div>`
        : '';
    let failRetryBtnHtml = '';
    if (canShowRetryBtn) {
      const nodeBatchId = String(node._batchId || mission.batchId || '');
      const stepIdVal = String(node.step?.stepId || node.stepId || '');
      const stepIdxVal = node.stepIndex !== undefined && node.stepIndex !== null ? String(node.stepIndex) : '';
      const msgIdVal = String(primaryMsg?.id || '');
      const retryKey = getMissionRetryStepKey({
        batchId: nodeBatchId,
        stepId: stepIdVal,
        stepIndex: stepIdxVal,
        roleId: node.roleId,
        msgId: msgIdVal,
      });
      const isRetrying =
        retryingStepKeys instanceof Set
          ? retryingStepKeys.has(retryKey)
          : Array.isArray(retryingStepKeys) && retryingStepKeys.includes(retryKey);
      failRetryBtnHtml = `
        <div class="ac-mc-fail-actions">
          <button type="button" class="ac-mc-fail-retry-btn${isRetrying ? ' is-busy' : ''}" data-mc-retry-step="1" data-mc-batch="${safeEsc(nodeBatchId)}" data-mc-step-id="${safeEsc(stepIdVal)}" data-mc-step-index="${safeEsc(stepIdxVal)}" data-mc-role="${safeEsc(node.roleId)}" data-mc-msg="${safeEsc(msgIdVal)}"${isRetrying ? ' disabled' : ''}>${isRetrying ? '正在重新派发…' : '↻ 重试该步并续接验收'}</button>
        </div>
      `.trim();
    }
    failCardHtml = `
      <div class="ac-mc-fail-card" data-mc-fail-category="${safeEsc(failure.category)}">
        <div class="ac-mc-fail-head">
          <span class="ac-mc-fail-title">⚠️ ${safeEsc(failure.label)}</span>
          <div class="ac-mc-fail-badges">${metricsBadgeHtml}${autoRetryBadgeHtml}</div>
        </div>
        <div class="ac-mc-fail-summary">${safeEsc(failureSummaryText)}</div>
        ${partialHtml}
        ${failRetryBtnHtml}
      </div>
    `.trim();
  }

  const thinkData = primaryMsg
    ? typeof extractUnifiedThinkingData === 'function'
      ? extractUnifiedThinkingData(primaryMsg, { isRunning })
      : defaultExtractThinkingData(primaryMsg, { isRunning })
    : { thoughtText: '', toolSteps: [], toolCount: 0, runningTool: null, failedToolCount: 0, hasContent: false };

  const richToolSteps = primaryMsg
    ? extractRichToolStepsForModal(primaryMsg, Array.isArray(thinkData?.toolSteps) ? thinkData.toolSteps : [], {
        isRunning,
      })
    : [];
  const toolCount = richToolSteps.length;

  const usage = extractDetailedUsage(primaryMsg, resolveMessageUsageTokens);
  const modelName =
    String(primaryMsg?.meta?.modelUsed || primaryMsg?.model || mission.workflow?.modelUsed || '').trim() || '默认模型';
  const statusLabel = STATUS_LABELS[node.status] || node.status || '待命';

  const roleArg = node.roleObj || { id: node.roleId, name: node.roleName };
  const avatarHtml =
    typeof renderRoleAvatar === 'function'
      ? renderRoleAvatar(roleArg, 'sm')
      : defaultRenderRoleAvatar(roleArg, 'sm', safeEsc);

  const clockText = safeFmtClock(primaryMsg?.updatedAt || primaryMsg?.createdAt || '');
  const metaBits = [
    modelName,
    `${toolCount} 次工具`,
    usage.totalTokens !== null ? `${safeFmtTokens(usage.totalTokens)} tok` : '',
    clockText,
  ].filter(Boolean);

  // Batch Role Stepper + Prev/Next navigation (scoped to the batch this node actually belongs to)
  const rawMissionNodes = Array.isArray(mission.nodes) ? mission.nodes.filter(Boolean) : [];
  const belongsToFeatured = rawMissionNodes.includes(node);
  const missionNodes = belongsToFeatured
    ? rawMissionNodes
    : Array.isArray(node._batchNodes) && node._batchNodes.length > 0
      ? node._batchNodes.filter(Boolean)
      : rawMissionNodes.some((n) => String(n.key) === String(node.key))
        ? rawMissionNodes
        : [node];
  const switchPrefix = belongsToFeatured ? '' : String(node._batchKeyPrefix || '');
  const toSwitchKey = (n) => (n ? `${switchPrefix}${n.key}` : '');
  let currentIdx = missionNodes.indexOf(node);
  if (currentIdx < 0) {
    currentIdx = missionNodes.findIndex((n) => String(n.key) === String(node.key));
  }
  const prevNode = currentIdx > 0 ? missionNodes[currentIdx - 1] : null;
  const nextNode = currentIdx >= 0 && currentIdx < missionNodes.length - 1 ? missionNodes[currentIdx + 1] : null;

  const navBtnsHtml =
    missionNodes.length > 1
      ? `
        <div class="ac-mc-modal-nav" role="group" aria-label="切换协同角色">
          <button type="button" class="ac-mc-modal-nav-btn" data-mc-modal-switch="${prevNode ? safeEsc(toSwitchKey(prevNode)) : ''}" title="${prevNode ? safeEsc(`上一个：${prevNode.roleName} · ${prevNode.title}`) : '已是第一个节点'}" aria-label="上一个角色"${prevNode ? '' : ' disabled'}>←</button>
          <button type="button" class="ac-mc-modal-nav-btn" data-mc-modal-switch="${nextNode ? safeEsc(toSwitchKey(nextNode)) : ''}" title="${nextNode ? safeEsc(`下一个：${nextNode.roleName} · ${nextNode.title}`) : '已是最后一个节点'}" aria-label="下一个角色"${nextNode ? '' : ' disabled'}>→</button>
        </div>
      `.trim()
      : '';

  let stepperHtml = '';
  if (missionNodes.length > 1) {
    const stepperItemsHtml = missionNodes
      .map((n, idx) => {
        const isCurrent = idx === currentIdx;
        const stepTag =
          n.kind === 'plan'
            ? '派单'
            : n.kind === 'synthesis'
              ? '验收'
              : `S${Number.isInteger(n.stepIndex) ? n.stepIndex + 1 : idx}`;
        const nStatus = String(n.status || 'waiting');
        return `<button type="button" class="ac-mc-stepper-item is-${safeEsc(nStatus)}${isCurrent ? ' is-current' : ''}" data-mc-modal-switch="${safeEsc(toSwitchKey(n))}" title="${safeEsc(`${n.roleName} · ${n.title}`)}"${isCurrent ? ' aria-current="step"' : ''}><span class="ac-mc-stepper-dot" aria-hidden="true"></span><span class="ac-mc-stepper-step">${safeEsc(stepTag)}</span><span class="ac-mc-stepper-role">${safeEsc(n.roleName)}</span></button>`;
      })
      .join('');
    const stepperCls = mode === 'split' ? 'ac-split-stepper ac-mc-modal-stepper' : 'ac-mc-modal-stepper';
    stepperHtml = `<div class="${stepperCls}" role="navigation" aria-label="协同角色步进条">${stepperItemsHtml}</div>`;
  }

  let bodyHtml = '';
  if (tab === 'output') {
    const rawContent = String(primaryMsg?.content || '').trim();
    const cleanedContent = isRunningPlaceholderContent(rawContent) ? '' : stripLeadingEnglishPreamble(rawContent);
    const genUiHtml =
      primaryMsg && typeof renderGenUiForMsg === 'function'
        ? String(renderGenUiForMsg(primaryMsg) || '').trim()
        : '';
    const htmlPreviewHtml =
      primaryMsg && typeof renderHtmlPreviewForMsg === 'function'
        ? String(renderHtmlPreviewForMsg(primaryMsg, cleanedContent) || '').trim()
        : '';
    const attachmentsHtml =
      primaryMsg && typeof renderAttachmentsForMsg === 'function'
        ? String(renderAttachmentsForMsg(primaryMsg) || '').trim()
        : '';

    if (cleanedContent || genUiHtml || htmlPreviewHtml || attachmentsHtml) {
      const charCount = cleanedContent.replace(/\s+/g, '').length;
      const rendered = cleanedContent
        ? typeof renderMarkdownLite === 'function'
          ? renderMarkdownLite(cleanedContent, primaryMsg)
          : defaultRenderMarkdownLite(cleanedContent, safeEsc)
        : '';
      const genUiWrapHtml = genUiHtml ? `<div class="ac-split-genui-wrap">${genUiHtml}</div>` : '';
      const statLabel = charCount > 0 ? `约 ${charCount} 字` : htmlPreviewHtml ? '可视化页面预览' : attachmentsHtml ? '媒体/文件附件' : '结构化组件报告';
      const outputBarCopyHtml =
        mode === 'split'
          ? ''
          : `<button type="button" class="ac-mc-copy-btn" data-mc-copy-output="1" title="复制完整产出内容">📋 复制完整产出</button>`;
      bodyHtml = `
        <div class="ac-mc-output-bar">
          <div class="ac-mc-output-bar-meta">
            <span class="ac-mc-output-stat">${safeEsc(statLabel)}</span>
            <span class="ac-mc-output-model">${safeEsc(modelName)}</span>
          </div>
          ${outputBarCopyHtml}
        </div>
        ${rendered ? `<div class="ac-mc-output-md ac-msg-text">${rendered}</div>` : ''}
        ${htmlPreviewHtml}
        ${attachmentsHtml}
        ${genUiWrapHtml}
      `.trim();
    } else if (isRunning) {
      const activeTool = richToolSteps.slice().reverse().find((s) => s.status === 'running') || null;
      const runningToolName = activeTool?.shortTitle || thinkData?.runningTool?.name || '';
      const thoughtTail =
        String(thinkData?.thoughtTailSnippet || '').trim() || extractLastSubstantiveThought(primaryMsg, 120);
      bodyHtml = `
        <div class="ac-mc-empty is-running ac-mc-running-box">
          <div class="ac-mc-running-title">该角色仍在执行中，完整产出将在生成后实时显示…</div>
          ${runningToolName ? `<div class="ac-mc-running-sub">当前执行：${safeEsc(runningToolName)}</div>` : ''}
          ${thoughtTail ? `<div class="ac-mc-running-thought">${safeEsc(thoughtTail)}</div>` : ''}
          <button type="button" class="ac-mc-switch-tab-btn" data-mc-drawer-tab="trace" data-split-tab="trace">查看实时思考与工具 →</button>
        </div>
      `.trim();
    } else {
      bodyHtml = '<div class="ac-mc-empty">暂无产出内容。</div>';
    }
  } else if (tab === 'trace') {
    const parts = [];
    const activeRunningTools = isRunning
      ? richToolSteps.filter((st) => st && st.status === 'running')
      : [];
    const hasThoughtOrTools = Boolean(thinkData?.thoughtText || activeRunningTools.length > 0);

    // 1. Thinking Prose FIRST (collapsible: open while running, collapsed once completed)
    if (thinkData?.thoughtText) {
      const rawThought = String(thinkData.thoughtText || '');
      const thoughtCharCount = rawThought.replace(/\s+/g, '').length;
      const thoughtCharLabel =
        thoughtCharCount >= 1000
          ? `约 ${(thoughtCharCount / 1000).toFixed(1).replace(/\.0$/, '')}k 字`
          : thoughtCharCount > 0
            ? `约 ${thoughtCharCount} 字`
            : '';
      const thoughtSnippetRaw = rawThought
        .replace(/\r?\n+/g, ' ')
        .replace(/[*`#>_~\[\]]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const thoughtSnippet =
        thoughtSnippetRaw.length > 45
          ? `${thoughtSnippetRaw.slice(0, 45).trim()}…`
          : thoughtSnippetRaw;
      const thoughtHtml = formatThoughtProseHtml(rawThought, safeEsc);
      const thinkTailHtml = isRunning
        ? '<span class="ac-mc-fold-badge is-live"><span class="ac-mc-fold-live-dot" aria-hidden="true"></span><span class="ac-mc-fold-badge-text">流式输出中</span></span>'
        : thoughtSnippet
          ? `<span class="ac-mc-fold-preview" title="${safeEsc(thoughtSnippet)}">${safeEsc(thoughtSnippet)}</span>`
          : '';
      parts.push(`
        <details class="ac-mc-fold-sec ac-mc-think-sec" data-mc-fold-key="think"${isRunning ? ' open' : ''}>
          <summary class="ac-mc-fold-head">
            <span class="ac-mc-fold-chev" aria-hidden="true">▸</span>
            <span class="ac-mc-fold-title">思考过程</span>
            ${thoughtCharLabel ? `<span class="ac-mc-fold-meta">${safeEsc(thoughtCharLabel)}</span>` : ''}
            ${thinkTailHtml}
          </summary>
          <div class="ac-mc-fold-body">
            <div class="ac-mc-think-prose">${thoughtHtml}</div>
          </div>
        </details>
      `.trim());
    }

    // 2. Active Running Tool Calls ONLY (always collapsed by default; finished tool logs are no longer displayed)
    if (isRunning && activeRunningTools.length > 0) {
      const runningToolStep = activeRunningTools[activeRunningTools.length - 1] || null;
      const activeToolName = String(
        runningToolStep?.shortTitle || thinkData?.runningTool?.name || ''
      ).trim();
      const toolsBadgeHtml = activeToolName
        ? `<span class="ac-mc-fold-badge is-live" title="${safeEsc(runningToolStep?.command || activeToolName)}"><span class="ac-mc-fold-live-dot" aria-hidden="true"></span><span class="ac-mc-fold-badge-text">调用中: ${safeEsc(activeToolName)}</span></span>`
        : '';

      const toolsHtml = activeRunningTools
        .map((st, idx) => {
          const sym = '◌';
          const dur = Number(st.durationMs) > 0 ? fmtElapsed(st.durationMs) : '';
          const toolKey = st.callId || `${st.kindKey || 'tool'}-${idx}`;
          const bodyBlocks = [];
          if (st.command) {
            bodyBlocks.push(`
              <div class="ac-mc-tool-block">
                <div class="ac-mc-tool-block-label">执行指令 / 参数</div>
                <pre class="ac-mc-tool-cmd">${safeEsc(st.command)}</pre>
              </div>
            `.trim());
          }
          const innerBody =
            bodyBlocks.length > 0
              ? `<div class="ac-mc-tool-body">${bodyBlocks.join('')}</div>`
              : '<div class="ac-mc-tool-empty">正在执行…</div>';

          return `
            <details class="ac-mc-tool-item is-running" data-mc-tool-key="${safeEsc(toolKey)}">
              <summary class="ac-mc-tool-head">
                <span class="ac-mc-tool-ico" aria-hidden="true">${sym}</span>
                <span class="ac-mc-tool-badge is-${safeEsc(st.kindKey || 'tool')}">${safeEsc(st.kindLabel || '工具')}</span>
                <span class="ac-mc-tool-name" title="${safeEsc(st.command || st.shortTitle)}">${safeEsc(st.shortTitle || '工具调用')}</span>
                ${dur ? `<span class="ac-mc-tool-dur">${safeEsc(dur)}</span>` : ''}
                <span class="ac-mc-tool-chev" aria-hidden="true">▸</span>
              </summary>
              ${innerBody}
            </details>
          `.trim();
        })
        .join('');
      parts.push(`
        <details class="ac-mc-fold-sec ac-mc-tools-sec" data-mc-fold-key="tools">
          <summary class="ac-mc-fold-head">
            <span class="ac-mc-fold-chev" aria-hidden="true">▸</span>
            <span class="ac-mc-fold-title">工具调用中 · ${activeRunningTools.length} 项</span>
            ${toolsBadgeHtml}
          </summary>
          <div class="ac-mc-fold-body">
            <div class="ac-mc-tool-list">${toolsHtml}</div>
          </div>
        </details>
      `.trim());
    }

    // 2.5 Helpful summary card when a node has no standalone thinking/tool trace (split mode)
    if (!hasThoughtOrTools && mode === 'split') {
      let statusDesc = '该步骤未记录独立的思考或工具调用轨迹，已直接输出结论。';
      if (isRunning) {
        statusDesc = '该角色正在运行中，思考链路与工具调用记录将在执行过程中实时呈现…';
      } else if (node.kind === 'plan') {
        statusDesc = '派单阶段由群管家直接完成任务拆解与路由编排，无独立工具调用轨迹。';
      } else if (node.kind === 'synthesis') {
        statusDesc = '总验收阶段基于各前置角色的交接证据直接对齐汇总，无独立工具调用轨迹。';
      } else if (node.status === 'waiting') {
        statusDesc = '该步骤尚未启动，待前置依赖完成后将在此实时呈现思考链路与工具调用。';
      }

      const briefData =
        node.status !== 'waiting' && (primaryMsg?.content || node.handoffSummary)
          ? extractKeyBriefForGroupChat(primaryMsg, {
              handoffSummary: node.handoffSummary,
              maxChars: 220,
              maxLines: 3,
            })
          : null;
      const briefLines =
        briefData && !briefData.isRunningPlaceholder && Array.isArray(briefData.lines) ? briefData.lines : [];
      const formatFallbackBriefLine = (ln) =>
        safeEsc(ln)
          .replace(/`([^`\n]{1,120})`/g, '<code class="ac-inline-code">$1</code>')
          .replace(/\*\*([^*\n]{1,120})\*\*/g, '<strong>$1</strong>');
      const fallbackBriefHtml =
        briefLines.length > 0
          ? `<ul class="ac-split-trace-fallback-list">${briefLines.map((ln) => `<li>${formatFallbackBriefLine(ln)}</li>`).join('')}</ul>`
          : node.liveText
            ? `<div class="ac-split-trace-fallback-note">${safeEsc(node.liveText)}</div>`
            : '';

      const switchOutputBtnHtml =
        node.status !== 'waiting'
          ? `<button type="button" class="ac-mc-switch-tab-btn ac-split-to-output-btn" data-split-tab="output" data-mc-drawer-tab="output">查看完整产出 →</button>`
          : '';

      parts.push(`
        <div class="ac-split-trace-fallback is-${safeEsc(node.status || 'done')}">
          <div class="ac-split-trace-fallback-head">
            <span class="ac-split-trace-fallback-title">${safeEsc(`${node.roleName} · ${statusLabel}`)}</span>
            <span class="ac-split-trace-fallback-model">${safeEsc(modelName)}</span>
          </div>
          <div class="ac-split-trace-fallback-desc">${safeEsc(statusDesc)}</div>
          ${fallbackBriefHtml}
          ${switchOutputBtnHtml ? `<div class="ac-split-trace-fallback-actions">${switchOutputBtnHtml}</div>` : ''}
        </div>
      `.trim());
    }

    // 3. Upstream Handoff Input (collapsible, collapsed by default)
    if (Array.isArray(node.upstreamSummaries) && node.upstreamSummaries.length > 0) {
      const upstreamRoles = [
        ...new Set(node.upstreamSummaries.map((up) => String(up.roleName || '上游角色').trim()).filter(Boolean)),
      ].join('、');
      const itemsHtml = node.upstreamSummaries
        .map((up) => {
          const structuredHtml = formatStructuredHandoffHtml(up.summary, safeEsc);
          return `
            <div class="ac-mc-upstream-item">
              <div class="ac-mc-upstream-item-head">
                <span class="ac-mc-upstream-role">${safeEsc(up.roleName || '上游角色')}</span>
                ${up.stepTitle ? `<span class="ac-mc-upstream-step">${safeEsc(up.stepTitle)}</span>` : ''}
              </div>
              <div class="ac-mc-upstream-text">${structuredHtml || safeEsc(up.summary)}</div>
            </div>
          `.trim();
        })
        .join('');
      parts.push(`
        <details class="ac-mc-upstream-details">
          <summary class="ac-mc-upstream-summary">
            <span>上游交接输入 · 来自 ${safeEsc(upstreamRoles || '上游角色')}（点击展开）</span>
            <span class="ac-mc-tool-chev" aria-hidden="true">▸</span>
          </summary>
          <div class="ac-mc-upstream-body">${itemsHtml}</div>
        </details>
      `.trim());
    }

    if (parts.length === 0) {
      parts.push(
        `<div class="ac-mc-empty">${isRunning ? '正在等待思考流或工具调用输出…' : '该节点暂无记录的思考或工具轨迹。'}</div>`
      );
    }
    bodyHtml = parts.join('');
  } else {
    // context / handoff tab
    let elapsedMs = Number(primaryMsg?.elapsedMs || 0);
    if ((!Number.isFinite(elapsedMs) || elapsedMs <= 0) && primaryMsg?.createdAt && primaryMsg?.updatedAt) {
      const diff = new Date(primaryMsg.updatedAt).getTime() - new Date(primaryMsg.createdAt).getTime();
      if (Number.isFinite(diff) && diff > 0) elapsedMs = diff;
    }
    const elapsedText = elapsedMs > 0 ? fmtElapsed(elapsedMs) : '—';

    const hasTokenUsage =
      usage.totalTokens !== null || usage.inputTokens !== null || usage.outputTokens !== null;
    const tokenPrimary = hasTokenUsage
      ? `${usage.totalTokens !== null ? safeFmtTokens(usage.totalTokens) : '—'}${usage.isEstimated ? '（估）' : ''}`
      : isRunning
        ? '计费中…'
        : '未计量';
    const tokenSubHtml =
      usage.inputTokens !== null || usage.outputTokens !== null
        ? `<span class="ac-mc-ctx-sub">入 ${safeEsc(usage.inputTokens !== null ? safeFmtTokens(usage.inputTokens) : '—')} · 出 ${safeEsc(usage.outputTokens !== null ? safeFmtTokens(usage.outputTokens) : '—')}</span>`
        : '';

    const blocks = [
      `
        <div class="ac-mc-ctx-grid">
          <div class="ac-mc-ctx-kv">
            <span class="ac-mc-ctx-k">模型</span>
            <span class="ac-mc-ctx-v" title="${safeEsc(modelName)}">${safeEsc(modelName)}</span>
          </div>
          <div class="ac-mc-ctx-kv">
            <span class="ac-mc-ctx-k">状态</span>
            <span class="ac-mc-ctx-v ac-mc-ctx-status is-${safeEsc(node.status || 'waiting')}">${safeEsc(statusLabel)}</span>
          </div>
          <div class="ac-mc-ctx-kv">
            <span class="ac-mc-ctx-k">耗时</span>
            <span class="ac-mc-ctx-v">${safeEsc(elapsedText)}</span>
          </div>
          <div class="ac-mc-ctx-kv">
            <span class="ac-mc-ctx-k">Token</span>
            <span class="ac-mc-ctx-v">${safeEsc(tokenPrimary)}</span>
            ${tokenSubHtml}
          </div>
        </div>
      `.trim(),
    ];

    // Recovered auto/manual retry history note (for steps that succeeded or are retrying after earlier failure)
    const autoRetryCount = Math.max(0, Number(node.step?.autoRetryCount ?? primaryMsg?.meta?.autoRetryCount ?? 0) || 0);
    const manualRetryCount = Math.max(
      0,
      Number(node.step?.manualRetryCount ?? primaryMsg?.meta?.manualRetryCount ?? 0) || 0
    );
    const priorFailedCount = Array.isArray(node.step?.failedWorkerMsgIds)
      ? node.step.failedWorkerMsgIds.filter(Boolean).length
      : 0;
    if (!isFailedNode && (autoRetryCount > 0 || manualRetryCount > 0 || priorFailedCount > 0)) {
      const retryMetaParts = [];
      if (autoRetryCount > 0) retryMetaParts.push(`自动重试 ${autoRetryCount} 次`);
      if (manualRetryCount > 0) retryMetaParts.push(`手动重试 ${manualRetryCount} 次`);
      if (priorFailedCount > 0) retryMetaParts.push(`已替代 ${priorFailedCount} 次历史失败尝试`);
      const priorReason = String(
        node.step?.lastRetryReason || node.step?.failureDiagnosis?.label || ''
      ).trim();
      const noteText =
        node.status === 'done'
          ? `该步骤曾触发${priorReason ? `「${priorReason}」` : '异常'}并在重试后恢复闭环，当前展示的是最新成功执行结果。`
          : `该步骤正在进行重试恢复${priorReason ? `（前次原因：${priorReason}）` : ''}，历史失败消息已自动折叠。`;
      blocks.push(`
        <div class="ac-mc-retry-note" data-mc-retry-recovered="1">
          <div class="ac-mc-retry-note-head">
            <span class="ac-mc-retry-note-badge">${node.status === 'done' ? '↻ 重试已恢复' : '↻ 正在重试恢复'}</span>
            <span class="ac-mc-retry-note-meta">${safeEsc(retryMetaParts.join(' · '))}</span>
          </div>
          <div class="ac-mc-retry-note-text">${safeEsc(noteText)}</div>
        </div>
      `.trim());
    }

    // Goal & Boundary: side-by-side 2-column grid when both exist
    const hasGoal = Boolean(node.step?.goal);
    const hasBoundary = Boolean(node.step?.boundary);
    if (hasGoal && hasBoundary) {
      blocks.push(`
        <div class="ac-mc-ctx-pair">
          <div class="ac-mc-ctx-block">
            <div class="ac-mc-sec-title">步骤目标（Goal）</div>
            <div class="ac-mc-ctx-text">${safeEsc(node.step.goal)}</div>
          </div>
          <div class="ac-mc-ctx-block">
            <div class="ac-mc-sec-title">协作边界（Boundary）</div>
            <div class="ac-mc-ctx-text">${safeEsc(node.step.boundary)}</div>
          </div>
        </div>
      `.trim());
    } else if (hasGoal) {
      blocks.push(`
        <div class="ac-mc-ctx-block">
          <div class="ac-mc-sec-title">步骤目标（Goal）</div>
          <div class="ac-mc-ctx-text">${safeEsc(node.step.goal)}</div>
        </div>
      `.trim());
    } else if (hasBoundary) {
      blocks.push(`
        <div class="ac-mc-ctx-block">
          <div class="ac-mc-sec-title">协作边界（Boundary）</div>
          <div class="ac-mc-ctx-text">${safeEsc(node.step.boundary)}</div>
        </div>
      `.trim());
    }

    // Clickable Dependency Pills
    const rawDepKeys = Array.isArray(node.dependsOnKeys)
      ? node.dependsOnKeys
      : Array.isArray(node.dependsOn)
        ? node.dependsOn
        : [];
    const depKeys = rawDepKeys.map((k) => String(k || '').trim()).filter((k) => k && k !== 'plan');
    const depPills = [];
    const matchedRoleNames = new Set();
    for (const dk of depKeys) {
      const targetNode =
        missionNodes.find((n) => String(n.key) === dk) || lookupMissionNode(mission, `${switchPrefix}${dk}`) || lookupMissionNode(mission, dk);
      if (targetNode) {
        matchedRoleNames.add(targetNode.roleName);
        depPills.push(
          `<button type="button" class="ac-mc-dep-pill is-clickable is-${safeEsc(targetNode.status || 'waiting')}" data-mc-modal-switch="${safeEsc(toSwitchKey(targetNode))}" title="${safeEsc(`查看上游：${targetNode.roleName} · ${targetNode.title}`)}"><span class="ac-mc-dep-dot" aria-hidden="true"></span><span>${safeEsc(targetNode.roleName)}</span><span class="ac-mc-dep-arrow" aria-hidden="true">↗</span></button>`
        );
      }
    }
    if (Array.isArray(node.dependsOnLabels)) {
      for (const lbl of node.dependsOnLabels) {
        const cleanLbl = String(lbl || '').trim();
        if (cleanLbl && !matchedRoleNames.has(cleanLbl)) {
          depPills.push(`<span class="ac-mc-dep-pill is-static">${safeEsc(cleanLbl)}</span>`);
        }
      }
    }

    blocks.push(`
      <div class="ac-mc-ctx-block">
        <div class="ac-mc-sec-title">前置依赖</div>
        <div class="ac-mc-dep-list">${depPills.length > 0 ? depPills.join('') : '<span class="ac-mc-ctx-muted">无前置依赖（首轮启动）</span>'}</div>
      </div>
    `.trim());

    if (node.handoffSummary) {
      const handoffHtml = formatStructuredHandoffHtml(node.handoffSummary, safeEsc);
      blocks.push(`
        <div class="ac-mc-ctx-block ac-mc-ctx-handoff">
          <div class="ac-mc-sec-title">产出的交接摘要</div>
          <div class="ac-mc-handoff-body">${handoffHtml || safeEsc(node.handoffSummary)}</div>
        </div>
      `.trim());
    }
    bodyHtml = blocks.join('');
  }

  const dshApprovalCardHtml = renderDshApprovalActionCardHtml(primaryMsg, { esc: safeEsc });
  const nodePendingRedline = getUnresolvedPendingApproval(primaryMsg);
  const redlineApprovalCardHtml = nodePendingRedline
    ? renderRedlineApprovalActionCardHtml(nodePendingRedline, {
        batchId: String(node._batchId || mission.batchId || ''),
        busyRedlineMsgIds,
        esc: safeEsc,
      })
    : '';
  const approvalCardHtml = [dshApprovalCardHtml, redlineApprovalCardHtml].filter(Boolean).join('');

  return {
    primaryMsg,
    isRunning,
    isFailedNode,
    failCardHtml,
    approvalCardHtml,
    toolCount,
    modelName,
    statusLabel,
    avatarHtml,
    metaBits,
    belongsToFeatured,
    missionNodes,
    switchPrefix,
    toSwitchKey,
    navBtnsHtml,
    stepperHtml,
    bodyHtml,
  };
}

/**
 * 5. Render the Subagent Context Modal HTML (output / trace / context tabs).
 *    Retained as responsive fallback modal when right split pane is collapsed or on mobile.
 */
export function renderSubagentContextDrawerHtml(mission, opts = {}) {
  const {
    selectedNodeKey = '',
    selectedMsgId = '',
    messages = null,
    activeTab = 'output',
    retryingStepKeys = new Set(),
    busyRedlineMsgIds = new Set(),
    renderRoleAvatar = null,
    renderMarkdownLite = null,
    renderGenUiForMsg = null,
    renderHtmlPreviewForMsg = null,
    renderAttachmentsForMsg = null,
    extractUnifiedThinkingData = null,
    resolveMessageUsageTokens = null,
    fmtClock = defaultFmtClock,
    fmtTokens = defaultFmtTokens,
    esc = defaultEsc,
  } = opts;

  const requestedKey = String(selectedNodeKey || '').trim() || String(selectedMsgId || '').trim();
  if (!mission || !requestedKey) return '';
  const node = lookupMissionNode(mission, requestedKey);
  if (!node) return '';

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const rawTab = String(activeTab || 'output').trim().toLowerCase();
  const tab = rawTab === 'trace' ? 'trace' : rawTab === 'context' || rawTab === 'handoff' ? 'context' : 'output';

  const parts = buildNodeDetailParts(mission, node, {
    tab,
    mode: 'modal',
    selectedMsgId,
    messages,
    retryingStepKeys,
    busyRedlineMsgIds,
    renderRoleAvatar,
    renderMarkdownLite,
    renderGenUiForMsg,
    renderHtmlPreviewForMsg,
    renderAttachmentsForMsg,
    extractUnifiedThinkingData,
    resolveMessageUsageTokens,
    fmtClock,
    fmtTokens,
    esc: safeEsc,
  });

  return `
<div class="ac-mc-modal-backdrop" data-mc-modal-backdrop="1">
  <aside class="ac-mc-drawer ac-mc-modal" id="acMissionDrawer" role="dialog" aria-modal="true" aria-label="${safeEsc(`${node.roleName} · ${node.title}`)}" data-mc-drawer-node="${safeEsc(`${parts.switchPrefix}${node.key}`)}"${parts.primaryMsg?.id ? ` data-mc-drawer-msg="${safeEsc(parts.primaryMsg.id)}"` : ''}>
    <header class="ac-mc-drawer-head">
      <div class="ac-mc-drawer-head-l">
        <span class="ac-mc-drawer-avatar">${parts.avatarHtml}</span>
        <div class="ac-mc-drawer-heading">
          <div class="ac-mc-drawer-title-row">
            <div class="ac-mc-drawer-title">${safeEsc(`${node.roleName} · ${node.title}`)}</div>
            <span class="ac-mc-modal-status is-${safeEsc(node.status || 'waiting')}${node.status === 'failed' ? ' is-blocked' : ''}">${safeEsc(parts.statusLabel)}</span>
          </div>
          <div class="ac-mc-drawer-meta">${safeEsc(parts.metaBits.join(' · '))}</div>
        </div>
      </div>
      <div class="ac-mc-modal-head-r">
        ${parts.navBtnsHtml}
        <button type="button" class="ac-mc-drawer-close" data-mc-drawer-close="1" title="关闭 (Esc)" aria-label="关闭详情弹窗">✕</button>
      </div>
    </header>
    ${parts.stepperHtml}
    <nav class="ac-mc-drawer-tabs" role="tablist">
      <button type="button" class="ac-mc-drawer-tab${tab === 'output' ? ' is-active' : ''}" data-mc-drawer-tab="output" role="tab" aria-selected="${tab === 'output' ? 'true' : 'false'}">完整产出</button>
      <button type="button" class="ac-mc-drawer-tab${tab === 'trace' ? ' is-active' : ''}" data-mc-drawer-tab="trace" role="tab" aria-selected="${tab === 'trace' ? 'true' : 'false'}">实时思考与工具${parts.toolCount > 0 ? ` (${parts.toolCount})` : ''}</button>
      <button type="button" class="ac-mc-drawer-tab${tab === 'context' ? ' is-active' : ''}" data-mc-drawer-tab="context" role="tab" aria-selected="${tab === 'context' ? 'true' : 'false'}">交接与上下文</button>
    </nav>
    <div class="ac-mc-drawer-body" data-mc-drawer-pane="${safeEsc(tab)}">
      ${parts.approvalCardHtml}
      ${parts.failCardHtml}
      ${parts.bodyHtml}
    </div>
  </aside>
</div>
  `.trim();
}

/**
 * 5.5 Render the Full-Height Embedded Right Half `协同作战台` (no modal backdrop).
 *     Upper half: Compact Coordination Graph (asymmetric DAG, collapsible).
 *     Lower half: Embedded Role Detail Reader with tab order:
 *       1. 思考与工具 (`trace`, default!)
 *       2. 完整产出 (`output`, Markdown + GenUI slot)
 *       3. 交接与上下文 (`handoff` / `context`)
 */
export function renderSplitWorkbenchRightPaneHtml(mission, opts = {}) {
  const {
    selectedRoleId = '',
    selectedNodeKey = '',
    selectedMsgId = '',
    messages = null,
    roles = null,
    activeDetailTab,
    activeTab,
    graphCollapsed = false,
    treeMode = 'role',
    expandedRoleIds = null,
    collapsedRoleIds = null,
    unreadMsgIds = null,
    subagents = [],
    activeSubagentId = '',
    activeSubagentMessages = [],
    subagentLoading = false,
    subagentSending = false,
    retryingStepKeys = new Set(),
    busyRedlineMsgIds = new Set(),
    renderRoleAvatar = null,
    renderMarkdownLite = null,
    renderGenUiForMsg = null,
    renderHtmlPreviewForMsg = null,
    renderAttachmentsForMsg = null,
    extractUnifiedThinkingData = null,
    resolveMessageUsageTokens = null,
    fmtClock = defaultFmtClock,
    fmtTokens = defaultFmtTokens,
    esc = defaultEsc,
  } = opts || {};

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;

  const emptyHtml = `
<div class="ac-split-empty" id="acSplitWorkbench">
  <div class="ac-split-empty-text">✦ 发起多角色协作后，右侧将实时展示协调关系图与各角色完整详情</div>
</div>
  `.trim();

  const requestedKey = String(selectedNodeKey || '').trim();
  const requestedMsgId = String(selectedMsgId || '').trim();
  const requestedActiveSubId = String(activeSubagentId || '').trim();
  const effectiveRolesList = Array.isArray(roles) ? roles : [];
  const subagentsList = Array.isArray(subagents) ? subagents.filter((s) => s && typeof s === 'object') : [];

  let effectiveMission = mission && typeof mission === 'object' ? mission : null;

  // Fallback: if mission is null (e.g. single-role room or ad-hoc inspection), synthesize a temporary single-role live view
  // from messages / selectedRoleId / activeSubagentId instead of immediately returning emptyHtml!
  if (!effectiveMission) {
    if (Array.isArray(messages) && messages.length > 0) {
      const hasFallbackSignal = Boolean(
        requestedActiveSubId ||
          String(selectedRoleId || '').trim() ||
          requestedMsgId ||
          messages.some(
            (m) =>
              m &&
              m.senderType === 'agent' &&
              !m.isSystem &&
              String(m.roleId || m.senderId || '').trim() &&
              String(m.roleId || m.senderId || '').trim().toLowerCase() !== 'system'
          )
      );
      if (hasFallbackSignal) {
        effectiveMission = extractActiveChiefMission(messages, effectiveRolesList, null, {
          allowSingleRole: true,
          pinnedMsgId: requestedMsgId,
          selectedRoleId,
          activeSubagentId: requestedActiveSubId,
          subagents: subagentsList,
          actedInteractiveMsgIds: opts?.actedInteractiveMsgIds || null,
          resolveMessageUsageTokens,
        });
      }
    }
    if (!effectiveMission && requestedActiveSubId) {
      const standaloneSub = subagentsList.find((s) => String(s.id || '').trim() === requestedActiveSubId) || null;
      if (standaloneSub) {
        const subOwnerId = String(getSubagentOwnerRoleId(standaloneSub) || selectedRoleId || 'chief').trim();
        const subOwnerInfo = resolveRoleInfo(subOwnerId, effectiveRolesList, '');
        const siblingSubs = filterAndSortRoleSubagents(subagentsList, subOwnerId);
        const drillSubList = siblingSubs.some((s) => String(s.id || '').trim() === requestedActiveSubId)
          ? siblingSubs
          : [standaloneSub, ...siblingSubs];
        const drillHtml = renderCollabSubagentDrillViewHtml(standaloneSub, {
          roleGroup: { roleId: subOwnerId, roleName: subOwnerInfo.roleName, roleObj: subOwnerInfo.roleObj },
          roleSubagents: drillSubList,
          messages: activeSubagentMessages,
          subagentLoading,
          subagentSending,
          backLabel: '← 返回协同',
          busyRedlineMsgIds,
          renderRoleAvatar,
          renderMarkdownLite,
          renderGenUiForMsg,
          renderHtmlPreviewForMsg,
          renderAttachmentsForMsg,
          extractUnifiedThinkingData,
          fmtClock,
          esc: safeEsc,
        });
        return `
<div class="ac-split-workbench is-subagent-drill" id="acSplitWorkbench">
  <section class="ac-collab-role-stream-pane ac-split-detail-sec is-subagent-drill" data-collab-active-role="${safeEsc(subOwnerId)}" data-collab-active-subagent="${safeEsc(requestedActiveSubId)}">
    ${drillHtml}
  </section>
</div>
        `.trim();
      }
    }
    if (!effectiveMission) return emptyHtml;
  } else if (
    effectiveMission.isChannelLiveCollab &&
    requestedMsgId &&
    Array.isArray(messages) &&
    messages.length > 0 &&
    !(effectiveMission.allNodesByMsgId instanceof Map && effectiveMission.allNodesByMsgId.has(requestedMsgId))
  ) {
    // If user clicked "右侧查看 →" on an older historical message outside the default scan window, re-synthesize with pinnedMsgId
    const hasMsgInRoom = messages.some((m) => m && String(m.id || '').trim() === requestedMsgId);
    if (hasMsgInRoom) {
      const pinnedMission = extractActiveChiefMission(
        messages,
        effectiveRolesList.length > 0 ? effectiveRolesList : effectiveMission.roles || [],
        effectiveMission.contextStats || null,
        {
          allowSingleRole: true,
          pinnedMsgId: requestedMsgId,
          selectedRoleId,
          activeSubagentId: requestedActiveSubId,
          subagents: subagentsList,
          actedInteractiveMsgIds: opts?.actedInteractiveMsgIds || null,
          resolveMessageUsageTokens,
        }
      );
      if (pinnedMission) {
        effectiveMission = pinnedMission;
      }
    }
  }

  mission = effectiveMission;

  const defaultKey = resolveDefaultSplitNodeKey(mission);
  const targetKey = requestedKey || requestedMsgId || defaultKey;
  let node = targetKey ? lookupMissionNode(mission, targetKey) : null;
  if (!node && defaultKey && defaultKey !== targetKey) {
    node = lookupMissionNode(mission, defaultKey);
  }
  if (!node && Array.isArray(mission.nodes) && mission.nodes.length > 0) {
    node = mission.nodes[0];
  }
  if (!node) return emptyHtml;

  const isLiveCollab = Boolean(mission.isChannelLiveCollab);
  const explicitRawTab = String(activeDetailTab ?? activeTab ?? '').trim().toLowerCase();
  let tab;
  if (isLiveCollab) {
    tab = explicitRawTab
      ? resolveDefaultSplitTab(node, { userSelectedTab: explicitRawTab })
      : resolveDefaultSplitTab(node);
  } else {
    const rawTab = explicitRawTab || 'trace';
    tab = rawTab === 'output' ? 'output' : rawTab === 'handoff' || rawTab === 'context' ? 'handoff' : 'trace';
  }

  const parts = buildNodeDetailParts(mission, node, {
    tab,
    mode: 'split',
    selectedMsgId: requestedMsgId,
    messages,
    retryingStepKeys,
    busyRedlineMsgIds,
    renderRoleAvatar,
    renderMarkdownLite,
    renderGenUiForMsg,
    renderHtmlPreviewForMsg,
    renderAttachmentsForMsg,
    extractUnifiedThinkingData,
    resolveMessageUsageTokens,
    fmtClock,
    fmtTokens,
    esc: safeEsc,
  });

  // Resolve the batch displayed in the coordination view (active batch or historical batch)
  const rawMissionNodes = Array.isArray(mission.nodes) ? mission.nodes.filter(Boolean) : [];
  let histSnap = null;
  if (!parts.belongsToFeatured && mission.batchBySynthMsgId instanceof Map) {
    const targetHistBatchId = String(node._batchId || '').trim();
    for (const snap of mission.batchBySynthMsgId.values()) {
      if (snap && targetHistBatchId && String(snap.batchId || '') === targetHistBatchId) {
        histSnap = snap;
        break;
      }
    }
  }

  const activeBatchNodes = parts.belongsToFeatured
    ? rawMissionNodes
    : Array.isArray(node._batchNodes) && node._batchNodes.length > 0
      ? node._batchNodes.filter(Boolean)
      : Array.isArray(histSnap?.nodes) && histSnap.nodes.length > 0
        ? histSnap.nodes.filter(Boolean)
        : [node];
  const activeBatchId = parts.belongsToFeatured
    ? String(mission.batchId || '')
    : String(node._batchId || histSnap?.batchId || '');
  const activeKeyPrefix = parts.belongsToFeatured
    ? ''
    : String(node._batchKeyPrefix || histSnap?.keyPrefix || (activeBatchId ? `${activeBatchId}::` : ''));
  const activeBatchInteractions = parts.belongsToFeatured
    ? Array.isArray(mission.interactions)
      ? mission.interactions
      : Array.isArray(mission.workflow?.interactions)
        ? mission.workflow.interactions
        : []
    : Array.isArray(histSnap?.interactions)
      ? histSnap.interactions
      : Array.isArray(histSnap?.workflow?.interactions)
        ? histSnap.workflow.interactions
        : [];
  const activeBatchDigest = parts.belongsToFeatured
    ? mission.digest || buildRollingChiefDigest(mission)
    : histSnap?.digest || buildRollingChiefDigest(histSnap || { nodes: activeBatchNodes });
  const activeBatchTitle = parts.belongsToFeatured
    ? String(mission.missionTitle || '多角色协同任务').trim() || '多角色协同任务'
    : String(histSnap?.missionTitle || '历史协同批次').trim() || '历史协同批次';
  const activeCountable = activeBatchNodes.filter((n) => n && n.kind !== 'plan');
  const activeBatchTotal = parts.belongsToFeatured
    ? Number(mission.totalCount ?? activeCountable.length)
    : Number(histSnap?.totalCount ?? activeCountable.length);
  const activeBatchDone = parts.belongsToFeatured
    ? Number(mission.doneCount ?? activeCountable.filter((n) => n.status === 'done').length)
    : Number(histSnap?.doneCount ?? activeCountable.filter((n) => n.status === 'done').length);
  const activePendingRedline = parts.belongsToFeatured ? mission.pendingRedline : histSnap?.pendingRedline || null;
  const activeBatchCompleted = parts.belongsToFeatured
    ? Boolean(mission.isCompleted)
    : Boolean(histSnap?.isCompleted || activeBatchDigest.tone === 'done');
  const isViewingHistory = Boolean(!parts.belongsToFeatured && !mission.isHistoricalOnly && rawMissionNodes.length > 0);

  const stepNodes = activeBatchNodes.filter((n) => n.kind === 'step');
  const runningNodes = stepNodes.filter((n) => n.status === 'running');
  const blockedNodes = stepNodes.filter((n) => n.status === 'blocked' || n.status === 'failed');

  let compactStageText = '协同中';
  if (activePendingRedline) {
    compactStageText = '待审批';
  } else if (activeBatchDigest.tone === 'warn') {
    compactStageText = isLiveCollab ? '有异常' : '有阻塞';
  } else if (activeBatchCompleted) {
    compactStageText = isLiveCollab ? '已同步' : '已闭环';
  } else if (runningNodes.length > 1) {
    compactStageText = '并行协同';
  }

  let firstRetryableBlocked = null;
  for (const bn of blockedNodes) {
    const diag = bn.failureDiagnosis || diagnoseMissionNodeFailure(bn);
    if (diag?.retryable !== false) {
      firstRetryableBlocked = { node: bn, failure: diag };
      break;
    }
  }

  const isStepRetrying = (key) =>
    retryingStepKeys instanceof Set
      ? retryingStepKeys.has(key)
      : Array.isArray(retryingStepKeys) && retryingStepKeys.includes(key);

  let inlineRedlineHtml = '';
  if (activePendingRedline) {
    const rMsgId = String(activePendingRedline.msgId || '');
    const rBatchId = String(activePendingRedline.batchId || activeBatchId || '');
    const isBusy =
      busyRedlineMsgIds instanceof Set
        ? busyRedlineMsgIds.has(rMsgId)
        : Array.isArray(busyRedlineMsgIds) && busyRedlineMsgIds.includes(rMsgId);
    inlineRedlineHtml = `
      <div class="ac-mc-bar-redline" data-redline-bar="${safeEsc(rMsgId)}">
        <button type="button" class="ac-mc-redline-btn ac-mc-bar-redline-btn is-approve" data-redline-decide="approve" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '提交中…' : '放行'}</button>
        <button type="button" class="ac-mc-redline-btn ac-mc-bar-redline-btn is-reject" data-redline-decide="reject" data-redline-msg="${safeEsc(rMsgId)}" data-redline-batch="${safeEsc(rBatchId)}"${isBusy ? ' disabled' : ''}>${isBusy ? '处理中…' : '拒绝'}</button>
      </div>
    `.trim();
  }

  const jumpChatBtnHtml = parts.primaryMsg?.id
    ? `<button type="button" class="ac-split-action-btn" data-jump-msg="${safeEsc(parts.primaryMsg.id)}" title="定位到左侧群聊消息">定位群聊 ↖</button>`
    : '';

  const resolvedSelectedFullKey = `${activeKeyPrefix}${node.key}`;

  // Live Channel Collaboration: Role Card Rail + Unified Continuous Role Stream
  if (isLiveCollab) {
    const roleGroups = groupLiveCollabNodesByRole(activeBatchNodes);
    if (roleGroups.length === 0) return emptyHtml;

    const reqRoleId = String(selectedRoleId || '').trim();
    let activeRoleGroup =
      (reqRoleId && roleGroups.find((g) => g.roleId === reqRoleId)) ||
      (node && roleGroups.find((g) => g.roleId === String(node.roleId || '').trim())) ||
      roleGroups[0];

    const roleRailHtml = renderCollabRoleCardRailHtml(activeBatchNodes, {
      batchId: activeBatchId,
      keyPrefix: activeKeyPrefix,
      selectedRoleId: activeRoleGroup.roleId,
      selectedNodeKey: resolvedSelectedFullKey,
      unreadMsgIds,
      subagents,
      renderRoleAvatar,
      fmtClock,
      esc: safeEsc,
    });

    const roleStreamHtml = renderCollabRoleStreamPaneHtml(mission, activeRoleGroup, {
      batchId: activeBatchId,
      keyPrefix: activeKeyPrefix,
      selectedMsgId: requestedMsgId,
      messages,
      roles,
      unreadMsgIds,
      subagents,
      activeSubagentId,
      activeSubagentMessages,
      subagentLoading,
      subagentSending,
      retryingStepKeys,
      busyRedlineMsgIds,
      renderRoleAvatar,
      renderMarkdownLite,
      renderGenUiForMsg,
      renderHtmlPreviewForMsg,
      renderAttachmentsForMsg,
      extractUnifiedThinkingData,
      resolveMessageUsageTokens,
      fmtClock,
      fmtTokens,
      esc: safeEsc,
    });

    return `
<div class="ac-split-workbench is-role-cards-layout" id="acSplitWorkbench" data-mc-batch="${safeEsc(activeBatchId)}">
  <div class="ac-collab-split-shell is-role-cards">
    ${roleRailHtml}
    ${roleStreamHtml}
  </div>
</div>
    `.trim();
  }

  // DAG mode (steward_plan): prioritize subagent drill-down view when activeSubagentId matches a subagent
  if (requestedActiveSubId && subagentsList.length > 0) {
    const matchedDagSubagent =
      subagentsList.find((s) => String(s.id || '').trim() === requestedActiveSubId) || null;
    if (matchedDagSubagent) {
      const dagSubOwnerId = String(
        getSubagentOwnerRoleId(matchedDagSubagent) || selectedRoleId || node.roleId || 'chief'
      ).trim();
      const dagRolesList =
        effectiveRolesList.length > 0 ? effectiveRolesList : Array.isArray(mission?.roles) ? mission.roles : [];
      const dagSubOwnerInfo = resolveRoleInfo(dagSubOwnerId, dagRolesList, '');
      const dagSiblingSubagents = filterAndSortRoleSubagents(subagentsList, dagSubOwnerId);
      const effectiveDagSubagents = dagSiblingSubagents.some((s) => String(s.id || '').trim() === requestedActiveSubId)
        ? dagSiblingSubagents
        : [matchedDagSubagent, ...dagSiblingSubagents];
      const dagDrillHtml = renderCollabSubagentDrillViewHtml(matchedDagSubagent, {
        roleGroup: { roleId: dagSubOwnerId, roleName: dagSubOwnerInfo.roleName, roleObj: dagSubOwnerInfo.roleObj },
        roleSubagents: effectiveDagSubagents,
        messages: activeSubagentMessages,
        subagentLoading,
        subagentSending,
        backLabel: '← 返回协同',
        batchId: activeBatchId,
        busyRedlineMsgIds,
        renderRoleAvatar,
        renderMarkdownLite,
        renderGenUiForMsg,
        renderHtmlPreviewForMsg,
        renderAttachmentsForMsg,
        extractUnifiedThinkingData,
        fmtClock,
        esc: safeEsc,
      });
      return `
<div class="ac-split-workbench is-subagent-drill" id="acSplitWorkbench" data-mc-batch="${safeEsc(activeBatchId)}">
  <section class="ac-collab-role-stream-pane ac-split-detail-sec is-subagent-drill" data-mc-drawer-node="${safeEsc(`${parts.switchPrefix}${node.key}`)}" data-collab-active-role="${safeEsc(dagSubOwnerId)}" data-collab-active-subagent="${safeEsc(requestedActiveSubId)}"${parts.primaryMsg?.id ? ` data-mc-drawer-msg="${safeEsc(parts.primaryMsg.id)}"` : ''}>
    ${dagDrillHtml}
  </section>
</div>
      `.trim();
    }
  }

  let inlineRetryHtml = '';
  if (!activePendingRedline && firstRetryableBlocked) {
    const bn = firstRetryableBlocked.node;
    const stepIdVal = String(bn.step?.stepId || bn.stepId || '');
    const stepIdxVal = bn.stepIndex !== undefined && bn.stepIndex !== null ? String(bn.stepIndex) : '';
    const msgIdVal = String(bn.msg?.id || '');
    const retryKey = getMissionRetryStepKey({
      batchId: activeBatchId,
      stepId: stepIdVal,
      stepIndex: stepIdxVal,
      roleId: bn.roleId,
      msgId: msgIdVal,
    });
    const isRetrying = isStepRetrying(retryKey);
    inlineRetryHtml = `<button type="button" class="ac-mc-bar-retry-btn${isRetrying ? ' is-busy' : ''}" data-mc-retry-step="1" data-mc-batch="${safeEsc(activeBatchId)}" data-mc-step-id="${safeEsc(stepIdVal)}" data-mc-step-index="${safeEsc(stepIdxVal)}" data-mc-role="${safeEsc(bn.roleId)}" data-mc-msg="${safeEsc(msgIdVal)}" title="${safeEsc(`重试 ${bn.roleName} · ${bn.title}`)}"${isRetrying ? ' disabled' : ''}>${isRetrying ? '重试中…' : '↻ 重试'}</button>`;
  }

  const interSummary = buildInteractionSummaryText(activeBatchInteractions);
  const interBadgeHtml =
    activeBatchInteractions.length > 0
      ? `<span class="ac-split-inter-badge" data-mc-inter-count="${safeEsc(String(activeBatchInteractions.length))}" title="${safeEsc(`角色协作互动：${interSummary}`)}">${safeEsc(interSummary)}</span>`
      : '';

  const returnCurrentBtnHtml = isViewingHistory
    ? `<button type="button" class="ac-split-graph-btn is-return" data-mc-return-current="1" data-mc-modal-switch="${safeEsc(defaultKey)}">回到当前批次</button>`
    : '';

  const graphBodyHtml = graphCollapsed
    ? ''
    : `
      <div class="ac-split-graph-body">
        <div class="ac-mc-dag-wrap is-split">
          ${renderAsymmetricDagHtml(activeBatchNodes, {
            batchId: activeBatchId,
            keyPrefix: activeKeyPrefix,
            selectedNodeKey: resolvedSelectedFullKey,
            retryingStepKeys,
            interactions: activeBatchInteractions,
            targetWidth: 680,
            renderRoleAvatar,
            esc: safeEsc,
          })}
        </div>
      </div>
    `.trim();

  const headerBadgeHtml = `<span class="ac-mc-badge is-tone-${safeEsc(activeBatchDigest.tone)}">${activeBatchDigest.tone === 'live' ? '<span class="ac-mc-live-dot" aria-hidden="true"></span>' : ''}<span>${safeEsc(compactStageText)}</span><span class="ac-mc-badge-ratio">${safeEsc(`${activeBatchDone}/${activeBatchTotal}`)}</span></span>`;

  const headerTitleText = activeBatchTitle;
  const headerTitleTooltip = activeBatchTitle;
  const graphToggleLabel = graphCollapsed ? '展开图 ▾' : '收起图 ▴';

  return `
<div class="ac-split-workbench" id="acSplitWorkbench" data-mc-batch="${safeEsc(activeBatchId)}">
  <section class="ac-split-graph-sec is-tone-${safeEsc(activeBatchDigest.tone)}${graphCollapsed ? ' is-collapsed' : ''}">
    <header class="ac-split-graph-head">
      <div class="ac-split-graph-head-l">
        ${headerBadgeHtml}
        <span class="ac-split-graph-title" title="${safeEsc(headerTitleTooltip)}">${safeEsc(headerTitleText)}</span>
      </div>
      <div class="ac-split-graph-actions">
        ${returnCurrentBtnHtml}
        ${interBadgeHtml}
        ${inlineRedlineHtml || inlineRetryHtml}
        <button type="button" class="ac-split-graph-btn ac-split-graph-toggle${!graphCollapsed ? ' is-active' : ''}" data-mc-toggle-split-graph="1" aria-expanded="${graphCollapsed ? 'false' : 'true'}">${graphToggleLabel}</button>
      </div>
    </header>
    ${graphBodyHtml}
  </section>
  <section class="ac-split-detail-sec" data-mc-drawer-node="${safeEsc(`${parts.switchPrefix}${node.key}`)}"${parts.primaryMsg?.id ? ` data-mc-drawer-msg="${safeEsc(parts.primaryMsg.id)}"` : ''}>
    <header class="ac-split-detail-head">
      <div class="ac-split-detail-head-l">
        <span class="ac-mc-drawer-avatar">${parts.avatarHtml}</span>
        <div class="ac-mc-drawer-heading">
          <div class="ac-mc-drawer-title-row">
            <div class="ac-mc-drawer-title">${safeEsc(`${node.roleName} · ${node.title}`)}</div>
            <span class="ac-mc-modal-status is-${safeEsc(node.status || 'waiting')}${node.status === 'failed' ? ' is-blocked' : ''}">${safeEsc(parts.statusLabel)}</span>
          </div>
          <div class="ac-mc-drawer-meta">${safeEsc(parts.metaBits.join(' · '))}</div>
        </div>
      </div>
      <div class="ac-split-detail-actions">
        ${parts.navBtnsHtml}
        ${jumpChatBtnHtml}
        <button type="button" class="ac-split-action-btn ac-mc-copy-btn" data-mc-copy-output="1" title="复制完整产出内容">📋 复制</button>
      </div>
    </header>
    ${parts.stepperHtml}
    <nav class="ac-drawer-tabs ac-mc-drawer-tabs ac-split-tabs" role="tablist">
      <button type="button" class="ac-mc-drawer-tab${tab === 'trace' ? ' is-active' : ''}" data-split-tab="trace" data-mc-drawer-tab="trace" role="tab" aria-selected="${tab === 'trace' ? 'true' : 'false'}">思考与工具${parts.toolCount > 0 ? ` (${parts.toolCount})` : ''}</button>
      <button type="button" class="ac-mc-drawer-tab${tab === 'output' ? ' is-active' : ''}" data-split-tab="output" data-mc-drawer-tab="output" role="tab" aria-selected="${tab === 'output' ? 'true' : 'false'}">完整产出</button>
      <button type="button" class="ac-mc-drawer-tab${tab === 'handoff' ? ' is-active' : ''}" data-split-tab="handoff" data-mc-drawer-tab="handoff" role="tab" aria-selected="${tab === 'handoff' ? 'true' : 'false'}">交接与上下文</button>
    </nav>
    <div class="ac-split-detail-body" data-mc-drawer-pane="${safeEsc(tab)}" data-split-pane="${safeEsc(tab)}">
      ${parts.approvalCardHtml}
      ${parts.failCardHtml}
      ${parts.bodyHtml}
    </div>
  </section>
</div>
  `.trim();
}

/**
 * 6. Render clickable role evidence citation chips for steward_synthesis cards (legacy / compat).
 */
export function renderSynthesisEvidenceChipsHtml(missionOrBatch, { esc = defaultEsc } = {}) {
  if (!missionOrBatch || typeof missionOrBatch !== 'object') return '';
  const workers = Array.isArray(missionOrBatch.workerNodes) ? missionOrBatch.workerNodes : [];
  if (workers.length === 0) return '';
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const batchId = String(missionOrBatch.batchId || '');
  const keyPrefix = String(missionOrBatch.keyPrefix || '');

  const chipsHtml = workers
    .map((w) => {
      const msgId = String(w.msgId || w.node?.msg?.id || '');
      const nodeKey = `${keyPrefix}${String(w.key || '')}`;
      const roleName = String(w.roleName || w.roleId || '角色');
      const title = String(w.title || '');
      const status = String(w.status || 'done');
      return `<button type="button" class="ac-mc-ev-chip is-${safeEsc(status)}" data-mc-open-msg="${safeEsc(msgId)}" data-mc-node="${safeEsc(nodeKey)}" title="${safeEsc(title || roleName)}"><span class="ac-mc-ev-role">${safeEsc(roleName)}</span>${title ? `<span class="ac-mc-ev-step">${safeEsc(title)}</span>` : ''}</button>`;
    })
    .join('');

  return `<div class="ac-mc-ev-chips"${batchId ? ` data-mc-ev-batch="${safeEsc(batchId)}"` : ''}><span class="ac-mc-ev-label">协同证据</span>${chipsHtml}</div>`;
}

/**
 * 7. Render sleek inline text-link evidence footer for steward_synthesis cards.
 */
export function renderQuietEvidenceFooterHtml(batchInfo, opts = {}) {
  if (!batchInfo || typeof batchInfo !== 'object') return '';
  const workers = Array.isArray(batchInfo.workerNodes) ? batchInfo.workerNodes : [];
  if (workers.length === 0) return '';
  const { esc = defaultEsc } = opts || {};
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const batchId = String(batchInfo.batchId || '');
  const keyPrefix = String(batchInfo.keyPrefix || '');

  const linksHtml = workers
    .map((w) => {
      const msgId = String(w.msgId || w.node?.msg?.id || '');
      const rawKey = String(w.key || w.node?.key || '');
      const fullKey = `${keyPrefix}${rawKey}`;
      const roleName = String(w.roleName || w.node?.roleName || w.roleId || '角色');
      const title = String(w.title || w.node?.title || roleName);
      return `<button type="button" class="ac-quiet-ev-link" data-mc-node="${safeEsc(fullKey)}"${msgId ? ` data-mc-open-msg="${safeEsc(msgId)}"` : ''} title="${safeEsc(title)}">${safeEsc(roleName)}</button>`;
    })
    .join('<span class="ac-quiet-ev-sep" aria-hidden="true">·</span>');

  const topoLinkHtml = batchId
    ? `<span class="ac-quiet-ev-sep" aria-hidden="true">·</span><button type="button" class="ac-quiet-ev-link is-topo" data-mc-toggle-inline-dag="${safeEsc(batchId)}">拓扑 ↗</button>`
    : '';

  return `<div class="ac-quiet-ev-wrap"${batchId ? ` data-mc-ev-batch="${safeEsc(batchId)}"` : ''}><span class="ac-quiet-ev-label">协同证据</span>${linksHtml}${topoLinkHtml}</div>`;
}

/**
 * 8. Render a semantic multi-bot group chat interaction badge for a message.
 *    Reads `msg.meta.interaction` and falls back gracefully for older workflow messages.
 *    Returns `''` for casual messages without workflow/interaction metadata.
 */
export function renderGroupInteractionBadgeHtml(msg, { roles = [], esc = defaultEsc } = {}) {
  if (!msg || typeof msg !== 'object') return '';
  if (msg.senderType === 'user' || msg.senderType === 'divider') return '';

  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const meta = msg.meta && typeof msg.meta === 'object' ? msg.meta : null;
  const inter = meta?.interaction && typeof meta.interaction === 'object' ? meta.interaction : null;

  let type = String(inter?.type || '').trim();
  if (!type) {
    if (msg.routeMode === 'steward_plan' || meta?.collabStage === 'plan') {
      type = 'dispatch';
    } else if (msg.routeMode === 'steward_synthesis' || meta?.collabStage === 'synthesis') {
      type = 'synthesis';
    } else if (
      meta?.collabStepId ||
      (meta?.collabBatchId &&
        meta.collabStepIndex !== undefined &&
        meta.collabStepIndex !== null &&
        Number.isInteger(Number(meta.collabStepIndex)))
    ) {
      type = 'report';
    }
  }
  if (!type) return '';

  let rawToRoleIds = Array.isArray(inter?.toRoleIds) ? inter.toRoleIds : [];
  if (rawToRoleIds.length === 0 && type === 'dispatch' && Array.isArray(meta?.workflow?.steps)) {
    const collected = [];
    for (const step of meta.workflow.steps) {
      if (Array.isArray(step?.roles) && step.roles.length > 0) {
        collected.push(...step.roles);
      } else if (step?.roleId) {
        collected.push(step.roleId);
      }
    }
    rawToRoleIds = collected;
  }

  const toNames = [
    ...new Set(
      rawToRoleIds
        .map((rid) => String(rid || '').trim())
        .filter(Boolean)
        .map((rid) => resolveRoleInfo(rid, roles).roleName)
    ),
  ].join(' · ');

  const replyName =
    String(inter?.replyToRoleName || '').trim() ||
    (inter?.replyToRoleId ? resolveRoleInfo(inter.replyToRoleId, roles).roleName : '');

  const msgSt = String(msg.status || '').trim().toLowerCase();
  let tone = '';
  let ico = '';
  let label = '';

  switch (type) {
    case 'ack':
      tone = 'live';
      ico = '⚡';
      label = '快速响应 · 编排中';
      break;
    case 'dispatch':
      tone = 'dispatch';
      ico = '→';
      label = `派单 → ${toNames || '群成员'}`;
      break;
    case 'report':
      tone = 'report';
      ico = '●';
      label = '接单汇报';
      break;
    case 'handoff':
      tone = 'handoff';
      ico = '↪';
      label = `承接 ${replyName || '上游'} 推进`;
      break;
    case 'peer_ask':
      tone = 'qa';
      ico = '❓';
      label = `提问 → @${toNames || '同事'}`;
      break;
    case 'peer_reply':
      tone = 'qa';
      ico = '💬';
      label = `答复 ${replyName || toNames || '同事'}`;
      break;
    case 'review_challenge':
      tone = 'challenge';
      ico = '⚠';
      label = `审查 ${replyName || toNames || '同事'} · 提修订意见`;
      break;
    case 'review_pending':
      if (msgSt === 'running' || msgSt === 'queued') {
        tone = 'live';
        ico = '◌';
        label = `审查 ${replyName || toNames || '同事'} · 核验中`;
      } else if (!msgSt || msgSt === 'completed') {
        tone = 'handoff';
        ico = '✓';
        label = `审查 ${replyName || toNames || '同事'} · 已核验`;
      } else {
        tone = 'report';
        ico = '●';
        label = '审查未完成';
      }
      break;
    case 'review_approve':
      if (msgSt === 'running' || msgSt === 'queued') {
        tone = 'live';
        ico = '◌';
        label = `审查 ${replyName || toNames || '同事'} · 核验中`;
      } else if (['failed', 'error', 'cancelled', 'expired'].includes(msgSt)) {
        tone = 'report';
        ico = '●';
        label = '审查未完成';
      } else {
        tone = 'approve';
        ico = '✓';
        label = `审查 ${replyName || toNames || '同事'} · 通过`;
      }
      break;
    case 'revision':
    case 'review_revision':
      if (msgSt === 'running' || msgSt === 'queued') {
        tone = 'live';
        ico = '◌';
        label = '回应审查 · 修订中';
      } else if (!msgSt || msgSt === 'completed') {
        tone = 'revision';
        ico = '↻';
        label = '回应审查 · 已修订';
      } else {
        tone = 'report';
        ico = '●';
        label = '回应审查';
      }
      break;
    case 'synthesis':
      tone = 'synthesis';
      ico = '✦';
      label = '管家总验收';
      break;
    default: {
      const customLabel = String(inter?.relationLabel || '').trim();
      if (!customLabel) return '';
      tone = 'report';
      ico = '●';
      label = customLabel;
      break;
    }
  }

  return `<span class="ac-inter-badge is-${safeEsc(tone)}" data-inter-type="${safeEsc(type)}"><span class="ac-inter-ico" aria-hidden="true">${ico}</span><span>${safeEsc(label)}</span></span>`;
}
