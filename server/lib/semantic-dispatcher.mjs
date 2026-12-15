/**
 * Kuro Hub 统一轻量 LLM 语义调度器（Semantic Dispatcher）
 *
 * 目标：
 *   1. 用一次轻量极速 LLM JSON 语义判定取代脆弱的关键词/标签触发机制，
 *      统一产出 executionTarget、dispatchMode、角色分派、needsPostReview 与模型语义定档。
 *   2. 严格执行 Tool-First 偏工具保底、inbox_task 保护、reviewer 铁律与行动定档下限。
 *   3. 为 direct_chat 注入极简哨兵接管协议，并提供无误伤的缺工具死胡同检测。
 */

import { TIER_META, TIER_ORDER, parseInlineRoutingDirective } from './model-router.mjs';

export const SEMANTIC_DSH_HANDOFF_SENTINEL = '[[NEED_DSH_TOOLS]]';

const VALID_TIER_SET = new Set(TIER_ORDER);
const VALID_TASK_KINDS = Object.freeze([
  'chitchat',
  'concept_qa',
  'hub_query',
  'writing',
  'code_fix',
  'debug_ops',
  'repo_ci',
  'architecture',
  'research',
  'office',
  'security',
]);
const VALID_TASK_KIND_SET = new Set(VALID_TASK_KINDS);
const DIRECT_CHAT_SAFE_TASK_KINDS = new Set(['chitchat', 'concept_qa', 'hub_query', 'writing']);
const ACTION_MIN_L3_TASK_KINDS = new Set(['code_fix', 'debug_ops', 'repo_ci', 'security']);
const VALID_INTENTS = Object.freeze([
  'chat_quick',
  'hub_query',
  'coding_ui',
  'debug_ops',
  'architecture',
  'writing_vision',
  'research',
  'office_doc',
]);
const VALID_INTENT_SET = new Set(VALID_INTENTS);

const LIGHTWEIGHT_MODEL_CANDIDATES = Object.freeze([
  Object.freeze({ model: 'codex/gpt-5.6-luna', reasoningEffort: 'none' }),
  Object.freeze({ model: 'antigravity/gemini-4-hydrogen', reasoningEffort: 'low' }),
  Object.freeze({ model: 'deepseek-flash', reasoningEffort: 'none' }),
]);

const LEADING_MENTIONS_RE = /^(?:@[a-zA-Z0-9_\u4e00-\u9fa5-]+\s+)+/;

// 100% 无歧义的极简寒暄/算术捷径
const SHORTCUT_GREETING_RE =
  /^(?:你好|您好|大家好|hi|hello|hey|哈喽|嗨|在吗|在不在|早上好|早安|晚上好|晚安|下午好|谢谢|多谢|感谢|辛苦了|拜拜|再见|ok|okay|好的|收到|明白|了解|嗯嗯|嗯|哈|哈哈|哈哈哈|测试|test|ping)[!！。.,，~～?？\s]*$/i;
const SHORTCUT_ARITHMETIC_RE =
  /^\s*-?\d+(?:\.\d+)?\s*[+\-*/×÷]\s*-?\d+(?:\.\d+)?(?:\s*[+\-*/×÷]\s*-?\d+(?:\.\d+)?)*\s*(?:等于几|是多少|=|\?|？|=\s*\?|=\s*？)?\s*$/;

// Kuro Hub 本机只读数据查询零耗时捷径（订阅/VPS/PVE/Headscale/OpenLucky 概览等，不含排错/写入/命令）
const SHORTCUT_HUB_READ_QUERY_RE =
  /(?:我的订阅|订阅情况|订阅状态|订阅流量|订阅详情|订阅信息|clash\s*订阅|mihomo\s*订阅|订阅配额|剩余流量|节点订阅|vps\s*节点|节点情况|节点状态|节点列表|代理节点|节点延迟|kuro\s*hub\s*(?:概览|状态|总览|信息|详情)|我的\s*(?:vps|节点|pve|虚拟机|证书|反代|组网)\s*(?:情况|状态|列表|信息|详情|概览)|(?:pve|headscale|openlucky|waf|ssl)\s*(?:组网|节点|反代|证书|虚拟机)?\s*(?:概览|状态|总览|情况|列表|信息|详情))/i;
const SHORTCUT_HUB_NON_HUB_SUB_RE =
  /(?:邮件订阅|rss\s*订阅|公众号订阅|订阅号|会员订阅|取消订阅|退订|期刊订阅|新闻订阅|视频订阅|播客订阅|事件订阅|消息订阅|topic\s*订阅|webhook\s*订阅)/i;
const SHORTCUT_HUB_UNSAFE_CUE_RE =
  /(?:报错|错误|失败|异常|\b(?:502|503|504|500|403|401|404|429)\b|排查|排错|排障|修复|修一下|定位|根因|日志|堆栈|stack\s*trace|traceback|代码|仓库|源码|分支|提交|commit|\bpr\b|\bmr\b|\bci\b|github|gitlab|workflow|流水线|部署|重启|重建|修改|更新|删除|撤销|创建|新建|添加|新增|执行|运行|脚本|命令|\bssh\b|\bcurl\b|\bdocker\b|systemd|安装|配置|改一下|改下|帮我调|分析原因|为什么|为何|怎么会|诊断|慢了|飙高|掉线|断连|丢包|卡顿|故障|连不上|挂了|崩了|超时|不生效|终端|shell|本地文件|路径)/i;
const SHORTCUT_INLINE_OVERRIDE_RE = /^\s*\/(?:dsh|acp|agent|deep|max|free|fast)\b/i;

// 仅用于保护 /fast /free 捷径不把明显外部环境/工具排查任务误判成纯直通，以及单角色/inbox_task 零耗时直派
const EXTERNAL_ENV_CUE_RE =
  /(?:仓库|代码库|源码|分支|提交|commit|\bpr\b|\bmr\b|github|gitlab|actions|\bci\b|工作流|workflow|流水线|构建失败|测试失败|宿主机|主机|服务器|容器|docker|nginx|systemd|反代|端口|日志|堆栈|报错|异常|终端|命令行|shell|脚本执行|落盘|本地文件|目录|路径|[a-z]:\\|\/(?:etc|var|opt|home|usr|srv|root)\/|挂了|报错了|启动失败|连不上|502|503|504|500)/i;

const FAST_DEV_CUE_RE =
  /(?:仓库|代码库|源码|代码|分支|提交|commit|\bpr\b|\bmr\b|github|gitlab|actions|\bci\b|工作流|workflow|流水线|构建失败|构建|测试失败|测试|单测|lint|编译|bug|堆栈)/i;
const FAST_CI_CUE_RE = /(?:actions|\bci\b|工作流|workflow|流水线|构建|github|gitlab|\bpr\b|\bmr\b)/i;
const FAST_OPS_CUE_RE =
  /(?:宿主机|主机|服务器|容器|docker|nginx|systemd|反代|端口|502|503|504|500|连不上|网络|磁盘|重启|防火墙|tailscale|wireguard)/i;

// 显式审核任务词（仅在允许 reviewer 一轮介入的严格判断中使用）
const EXPLICIT_REVIEW_TEXT_RE =
  /(?:代码审查|代码复核|质量复核|安全复核|code\s*review|review\s*(?:一下|下|this|pr|mr|代码|改动)|帮我(?:审核|复核|审查|把关))/i;

// 缺工具死胡同检测相关模式
const CODE_FENCE_RE = /```[\s\S]*?```/g;
const CAPABILITY_INQUIRY_RE =
  /^(?:请问)?(?:你|助手|系统|kuro|ai|模型)?(?:到底|究竟)?(?:能|可以|支持|有权限|有没有权限|能否|能不能)(?:访问|查看|读取|执行|操作|连接|使用|看到|做)?(?:哪些|什么|本地|外部|我的)?(?:工具|权限|能力|文件|仓库|代码|命令|终端|网络|环境|东西|事|事情)?[?？吗么呢啊呀\s]*$/i;
const CAPABILITY_INQUIRY_ALT_RE =
  /^(?:请问)?(?:你(?:有|具备|支持)(?:哪些|什么)(?:工具|能力|权限|功能)|介绍一下(?:你自己|你的能力)|你的能力边界是什么|what\s+(?:tools|capabilities|access)\s+do\s+you\s+have|can\s+you\s+access\s+(?:my\s+)?(?:local|files?|repo|repository|internet|terminal|shell))[?？吗么呢\s]*$/i;

const MISSING_TOOL_INABILITY_RE =
  /(?:拿不到[^。\n]{0,20}(?:仓库|代码|文件|日志|运行记录|报错|故障现场|这些数据|CI|工作流|Actions|GitHub|GitLab|主机|服务器|容器|终端|实时)|(?:无法|不能|没办法|没法|无权|没有权限|看不到|读不到|查不到|获取不到|访问不到)(?:直接)?(?:访问|读取|查看|获取|拉取|检查|连接|打开|登录|修改|解决)?[^。\n]{0,20}(?:仓库|代码库|代码文件|代码|本地文件|文件|日志|运行记录|报错日志|CI|工作流|workflow|Actions|GitHub|GitLab|主机|服务器|宿主机|容器|终端|命令行|实时状态|集群)|没有(?:权限|工具|办法|能力|以下执行能力|文件系统读取工具|命令执行工具)(?:去|来)?(?:访问|读取|查看|执行|操作|连接|拉取)?[^。\n]{0,24}(?:仓库|本地|文件|日志|终端|命令行|命令|CI|Actions|主机|服务器|网络|外部|工具)?|(?:无法|不能|没办法|没法)直接(?:执行|运行)(?:终端|shell|宿主机|本地|任何)?(?:命令|脚本|指令|测试|验证)|(?:cannot|can't|unable\s+to|don't\s+have\s+access\s+to)\s+(?:access|read|view|inspect|fetch|run|execute)\s+[^.\n]{0,40}(?:repo|repository|files?|logs?|github|gitlab|actions|ci|workflow|terminal|shell|commands?|host|server))/i;

const ASK_USER_DATA_RE =
  /(?:(?:请|麻烦|可以|你可以|需要你|建议你|不妨|帮我|如果(?:你)?能)?(?:提供|贴出|贴一下|粘贴|发一下|发出来|发给我|发我|给我|附上|复制|上传|补充)[^。\n]{0,28}(?:链接|url|日志|报错|错误信息|堆栈|代码|文件|内容|输出|配置|workflow|actions|运行记录|run\s*log|关键片段|截图))|(?:把[^。\n]{0,24}(?:链接|url|日志|报错|错误|堆栈|代码|文件|输出|运行记录)[^。\n]{0,12}(?:贴出|贴出来|贴一下|粘贴|发出来|发给我|发我|提供|发一下))|(?:(?:please\s+)?(?:provide|paste|share|attach|upload|send)\s+[^.\n]{0,36}(?:log|logs|error|traceback|link|url|code|file|output|snippet|ci|workflow))/i;

const SELF_CONTEXT_INABILITY_RE =
  /(?:我|这边|当前(?:这个)?(?:对话|会话|环境|模式|上下文)?|本对话|目前|这里)[^。\n]{0,20}(?:拿不到|看不到|读不到|查不到|获取不到|访问不到|被授予的是|无法(?:直接)?(?:访问|读取|查看|获取|执行|运行|操作|连接|解决|修改)|不能(?:直接)?(?:访问|读取|查看|执行|运行|修改)|没有(?:权限|工具|办法|能力|以下执行能力|文件系统读取工具|命令执行工具))/i;

const DEAD_END_GIVEUP_RE =
  /(?:(?:因此|所以|目前|暂时|实在|实际上)?(?:无法|没法|没办法|不能|无从|拿不到)(?:直接)?(?:定位|排查|判断|确认|修复|解决|读取|访问|修改|核实|查看具体|得知|分析具体|执行验证|这些数据|故障现场|帮你(?:查|看|修|定位|排查))|输出接管标记|(?:unable\s+to\s+(?:diagnose|inspect|fix|investigate|check|verify|solve|read)))/i;

function tierToIndex(tier = '') {
  const norm = String(tier || '').trim().toUpperCase();
  return TIER_META[norm]?.index ?? -1;
}

function normalizeTier(tier = '', fallback = 'L2') {
  const norm = String(tier || '').trim().toUpperCase();
  return VALID_TIER_SET.has(norm) ? norm : fallback;
}

function maxTier(a = 'L0', b = 'L0') {
  const idxA = Math.max(0, tierToIndex(a));
  const idxB = Math.max(0, tierToIndex(b));
  return TIER_ORDER[Math.max(idxA, idxB)] || 'L0';
}

function defaultIntentForTaskKind(taskKind = 'concept_qa', { hasImages = false } = {}) {
  switch (taskKind) {
    case 'chitchat':
    case 'concept_qa':
      return hasImages ? 'writing_vision' : 'chat_quick';
    case 'hub_query':
      return 'hub_query';
    case 'writing':
      return 'writing_vision';
    case 'office':
      return 'office_doc';
    case 'code_fix':
    case 'repo_ci':
      return 'coding_ui';
    case 'debug_ops':
    case 'security':
      return 'debug_ops';
    case 'architecture':
      return 'architecture';
    case 'research':
      return 'research';
    default:
      return hasImages ? 'writing_vision' : 'chat_quick';
  }
}

function defaultTierForTaskKind(taskKind = 'concept_qa') {
  switch (taskKind) {
    case 'chitchat':
      return 'L0';
    case 'hub_query':
    case 'writing':
    case 'office':
      return 'L1';
    case 'concept_qa':
      return 'L2';
    case 'code_fix':
    case 'debug_ops':
    case 'repo_ci':
    case 'research':
      return 'L3';
    case 'architecture':
    case 'security':
      return 'L4';
    default:
      return 'L3';
  }
}

function preferredRolesForTaskKind(taskKind = 'debug_ops') {
  switch (taskKind) {
    case 'code_fix':
    case 'repo_ci':
      return ['developer', 'operator', 'chief'];
    case 'debug_ops':
      return ['developer', 'operator', 'guardian', 'chief'];
    case 'architecture':
      return ['developer', 'architect', 'chief', 'operator'];
    case 'security':
      return ['guardian', 'developer', 'operator', 'chief'];
    case 'research':
      return ['researcher', 'chief', 'developer'];
    case 'office':
      return ['office', 'chief'];
    case 'writing':
      return ['creator', 'chief'];
    case 'hub_query':
    case 'chitchat':
    case 'concept_qa':
    default:
      return ['chief', 'developer', 'operator'];
  }
}

function normalizeRolesAndWhitelist(roles = [], availableRoleIds = null) {
  const roleEntries = [];
  const roleMap = new Map();

  if (Array.isArray(roles)) {
    for (const item of roles) {
      if (!item) continue;
      if (typeof item === 'string') {
        const id = item.trim();
        if (id && !roleMap.has(id)) {
          const entry = { id, name: id, desc: '' };
          roleMap.set(id, entry);
          roleEntries.push(entry);
        }
        continue;
      }
      if (typeof item === 'object') {
        if (item.enabled === false) continue;
        const id = String(item.id || '').trim();
        if (!id || roleMap.has(id)) continue;
        const name = String(item.name || item.title || id).trim();
        const desc = String(item.desc || item.description || item.definition || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80);
        const entry = { id, name, desc };
        roleMap.set(id, entry);
        roleEntries.push(entry);
      }
    }
  }

  let availableSet = null;
  if (availableRoleIds instanceof Set) {
    availableSet = new Set(
      [...availableRoleIds].map((id) => String(id || '').trim()).filter(Boolean)
    );
  } else if (Array.isArray(availableRoleIds)) {
    availableSet = new Set(
      availableRoleIds.map((id) => String(id || '').trim()).filter(Boolean)
    );
  }

  const validRoleIds = new Set();
  const effectiveRoles = [];

  if (availableSet !== null) {
    for (const id of availableSet) {
      validRoleIds.add(id);
      effectiveRoles.push(roleMap.get(id) || { id, name: id, desc: '' });
    }
  } else {
    for (const entry of roleEntries) {
      validRoleIds.add(entry.id);
      effectiveRoles.push(entry);
    }
  }

  return { validRoleIds, effectiveRoles };
}

function pickFirstValidRole(preferredIds = [], validRoleIds = new Set(), { avoidReviewer = true } = {}) {
  const hasWhitelist = validRoleIds.size > 0;
  for (const id of preferredIds) {
    const clean = String(id || '').trim();
    if (!clean) continue;
    if (avoidReviewer && clean === 'reviewer') continue;
    if (!hasWhitelist || validRoleIds.has(clean)) return clean;
  }
  if (hasWhitelist) {
    for (const id of validRoleIds) {
      if (avoidReviewer && id === 'reviewer') continue;
      return id;
    }
    return [...validRoleIds][0] || '';
  }
  return preferredIds.find((id) => id && (!avoidReviewer || id !== 'reviewer')) || 'chief';
}

function extractJsonObject(rawText = '') {
  if (rawText && typeof rawText === 'object' && !Array.isArray(rawText)) {
    return rawText;
  }
  const text = String(rawText || '').trim();
  if (!text) return null;
  const stripped = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(stripped);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to brace extraction
  }
  const match = stripped.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeDisabledIdSet(disabledIds = null) {
  if (disabledIds instanceof Set && disabledIds.size > 0) {
    return new Set([...disabledIds].map((id) => String(id || '').trim()).filter(Boolean));
  }
  if (Array.isArray(disabledIds) && disabledIds.length > 0) {
    return new Set(disabledIds.map((id) => String(id || '').trim()).filter(Boolean));
  }
  return null;
}

export function selectGatewayCandidates(
  dsh,
  { disabledIds = null, circuitBreaker = null, modelGateway = null } = {}
) {
  const disabledSet = normalizeDisabledIdSet(disabledIds);

  // Prefer dynamic 5-protocol Model Gateway `fast` slot when ready
  const effectiveGw = modelGateway || dsh?.modelGateway || null;
  if (
    effectiveGw &&
    typeof effectiveGw.isReady === 'function' &&
    effectiveGw.isReady() &&
    typeof effectiveGw.resolveTarget === 'function'
  ) {
    try {
      const resolved = effectiveGw.resolveTarget({ slot: 'fast' });
      const rawCandidates = Array.isArray(resolved?.candidates) ? resolved.candidates : [];
      const seen = new Set();
      const dynamicCandidates = [];
      for (const c of rawCandidates) {
        const model = String(c?.modelId || '').trim();
        const providerId = String(c?.provider?.id || '').trim();
        if (!model) continue;
        if (disabledSet && disabledSet.has(model)) continue;
        const key = `${providerId}::${model}`;
        if (seen.has(key)) continue;
        seen.add(key);
        dynamicCandidates.push({
          model,
          providerId,
          slot: String(resolved?.slot || 'fast'),
          reasoningEffort: 'low',
        });
      }
      if (dynamicCandidates.length > 0) {
        if (circuitBreaker && typeof circuitBreaker.isCoolingDown === 'function') {
          const healthy = dynamicCandidates.filter((c) => {
            try {
              return circuitBreaker.isCoolingDown(c.model)?.cooling !== true;
            } catch {
              return true;
            }
          });
          return healthy.length > 0 ? healthy : dynamicCandidates.slice(0, 1);
        }
        return dynamicCandidates;
      }
    } catch {
      // Fall through to legacy LIGHTWEIGHT_MODEL_CANDIDATES
    }
  }

  let cachedIds = null;
  try {
    const cached = typeof dsh?.getCachedGatewayModels === 'function' ? dsh.getCachedGatewayModels() : null;
    const rawIds = cached?.ids;
    if (rawIds instanceof Set && rawIds.size > 0) {
      cachedIds = rawIds;
    } else if (Array.isArray(rawIds) && rawIds.length > 0) {
      cachedIds = new Set(rawIds.map((id) => String(id || '').trim()).filter(Boolean));
    }
  } catch {
    cachedIds = null;
  }

  let baseCandidates = [...LIGHTWEIGHT_MODEL_CANDIDATES];
  if (cachedIds) {
    const matched = LIGHTWEIGHT_MODEL_CANDIDATES.filter((c) => cachedIds.has(c.model));
    if (matched.length > 0) {
      baseCandidates = matched;
    }
  }

  const enabledCandidates =
    disabledSet && disabledSet.size > 0
      ? baseCandidates.filter((c) => !disabledSet.has(c.model))
      : baseCandidates;

  if (enabledCandidates.length === 0) {
    return [];
  }

  if (circuitBreaker && typeof circuitBreaker.isCoolingDown === 'function') {
    const healthy = enabledCandidates.filter((c) => {
      try {
        return circuitBreaker.isCoolingDown(c.model)?.cooling !== true;
      } catch {
        return true;
      }
    });
    if (healthy.length > 0) {
      return healthy;
    }
    // Keep a fallback only if all candidates are cooling down so it never throws empty
    return enabledCandidates.slice(0, 1);
  }

  return enabledCandidates;
}

const AI_CHANNEL_TITLE_REFUSAL_RE = /(?:抱歉|无法|作为\s*ai|作为一个|未提供)/i;
const AI_CHANNEL_TITLE_EMPTY_TOKEN_RE =
  /^(?:null|undefined|none|n\/a|频道名称|频道名|名称|标题|协同频道|新建频道|协同任务|任务|对话|会话|未命名)$/i;
const AI_CHANNEL_TITLE_LABEL_PREFIX_RE =
  /^(?:频道名称|频道名|协同频道名称|协同频道名|名称|标题|channel\s*title|channel\s*name|title|name)\s*[:：]\s*/i;

export function sanitizeAiChannelTitle(raw = '') {
  if (raw === null || raw === undefined) return '';
  let text = String(raw)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '');

  const lines = text
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line && !/^```/.test(line));
  text = lines[0] || '';
  if (!text) return '';

  let prev = '';
  while (text && text !== prev) {
    prev = text;
    text = text
      .trim()
      .replace(/^[-*•]\s+/, '')
      .replace(AI_CHANNEL_TITLE_LABEL_PREFIX_RE, '')
      .replace(/^#+\s*/, '')
      .replace(/\s*#+$/, '')
      .replace(/^["'“”‘’「」『』《》`*]+/, '')
      .replace(/["'“”‘’「」『』《》`*]+$/, '')
      .replace(/^[，,：:；;、—\-]+/, '')
      .replace(/[。！？!?，,：:；;、…—\-]+$/, '')
      .trim();
  }

  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (AI_CHANNEL_TITLE_EMPTY_TOKEN_RE.test(text) || AI_CHANNEL_TITLE_REFUSAL_RE.test(text)) {
    return '';
  }

  if (text.length > 20) {
    text = text
      .slice(0, 20)
      .replace(/[\s的与和并及或，,：:；;、—\-]+$/g, '')
      .trim();
  }

  if (text.length < 2) return '';
  return text;
}

function buildDispatcherMessages({
  cleanText,
  roomKind,
  roomOrigin,
  effectiveRoles,
  explicitRoleIds,
  pageContext,
  hasImages,
  hasTextAttachments,
  historySummary,
}) {
  const rosterLines =
    effectiveRoles.length > 0
      ? effectiveRoles
          .slice(0, 14)
          .map((r) => `${r.id}:${r.name}${r.desc ? `(${r.desc.slice(0, 40)})` : ''}`)
          .join('\n')
      : 'chief:首席助手(问答/协调)\ndeveloper:开发(代码/测试/CI修复)\noperator:运维(主机/容器/网络排障)\nreviewer:审核员(交付后复核)';

  const systemPrompt = [
    'Kuro Hub 统一语义调度器。严格遵循4条铁律，仅输出单个合法JSON(无Markdown/多余文字)：',
    '1.executionTarget: 凡可能涉及代码/仓库/CI日志/命令/宿主机容器排障/文件读写(即使无技术词)一律"dsh_agent"；纯闲聊/概念问答/通用写作，以及 Kuro Hub 本机只读数据查询(查 Clash/Mihomo 订阅流量与状态、VPS 节点状态、Kuro Hub/PVE/Headscale/OpenLucky 概览等，不含排错/改代码/执行命令)给"direct_chat"(其中本机只读查询 taskKind="hub_query", intent="hub_query", modelTier="L1"，由进程内直查工具完成，无需派发 dsh_agent)。',
    '2.dispatchMode: 单领域"single"；跨>=2专业领域或明确要求拉群协作才给"collab_channel"。',
    '3.reviewer铁律: reviewer仅用于交付后复核(needsPostReview=true)，严禁设为首轮primaryRoleId/supportRoleIds(除非显式@reviewer或仅要求审查)；代码/测试/CI主责为developer。',
    '4.定档(modelTier/minTier): 闲聊改写L0-L1，本机只读查询L1，常规问答L2，代码/排错/CI/工具执行>=L3，架构/复杂排障/安全L4，极限重构L5。',
    'JSON:{"executionTarget":"dsh_agent|direct_chat","confidence":0.9,"taskKind":"chitchat|concept_qa|hub_query|writing|code_fix|debug_ops|repo_ci|architecture|research|office|security","dispatchMode":"single|collab_channel","primaryRoleId":"role_id","supportRoleIds":[],"needsPostReview":false,"modelTier":"L0-L5","minTier":"L0-L5","intent":"chat_quick|hub_query|coding_ui|debug_ops|architecture|writing_vision|research|office_doc","reason":"15字内中文","channelTitle":"4-14字简洁中文频道名(仅collab_channel时填,禁照抄截断与口语前缀)"}',
  ].join('\n');

  const metaParts = [`room=${roomKind || 'assistant'}`];
  if (roomOrigin) metaParts.push(`origin=${roomOrigin}`);
  if (hasImages) metaParts.push('images=1');
  if (hasTextAttachments) metaParts.push('files=1');
  if (explicitRoleIds.length > 0) metaParts.push(`@${explicitRoleIds.join(',')}`);
  if (pageContext) {
    const pageSummary =
      typeof pageContext === 'string'
        ? pageContext.trim().slice(0, 120)
        : JSON.stringify(pageContext).slice(0, 120);
    if (pageSummary && pageSummary !== '{}') {
      metaParts.push(`ctx=${pageSummary}`);
    }
  }

  const userParts = [`[角色]\n${rosterLines}`, `[环境] ${metaParts.join(' | ')}`];
  const cleanHistory = String(historySummary || '').replace(/\s+/g, ' ').trim().slice(0, 260);
  if (cleanHistory) {
    userParts.push(`[近况] ${cleanHistory}`);
  }
  userParts.push(`[消息]\n${String(cleanText || '').trim().slice(0, 900)}`);

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userParts.join('\n') },
  ];
}

export function sanitizeSemanticDecision(
  raw,
  {
    source = 'fallback',
    directive = '',
    cleanText = '',
    roomOrigin = '',
    validRoleIds = new Set(),
    explicitRoleIds = [],
    explicitIncludesReviewer = false,
    hasImages = false,
    hasTextAttachments = false,
    liveReady = false,
    fallbackReason = '',
    startedAt = Date.now(),
  } = {}
) {
  const isInboxTask = roomOrigin === 'inbox_task';
  const obj = raw && typeof raw === 'object' ? raw : {};

  // 1. TaskKind & raw review check
  const rawTaskKind = String(obj.taskKind || '').trim().toLowerCase();
  let taskKind = VALID_TASK_KIND_SET.has(rawTaskKind)
    ? rawTaskKind
    : rawTaskKind === 'review'
      ? 'code_fix'
      : source === 'fallback'
        ? liveReady || isInboxTask
          ? 'debug_ops'
          : 'concept_qa'
        : 'debug_ops';

  // 2. Confidence
  const parsedConfidence = Number(obj.confidence);
  const confidence =
    source === 'fallback'
      ? 0
      : Number.isFinite(parsedConfidence)
        ? Math.max(0, Math.min(1, Math.round(parsedConfidence * 1000) / 1000))
        : 0;

  // 3. Tool-First executionTarget guardrail
  const rawExecTarget = String(obj.executionTarget || '').trim().toLowerCase();
  const canPassDirectChat =
    source !== 'fallback' &&
    rawExecTarget === 'direct_chat' &&
    confidence >= 0.78 &&
    DIRECT_CHAT_SAFE_TASK_KINDS.has(taskKind) &&
    !hasImages &&
    !hasTextAttachments &&
    !isInboxTask;

  let executionTarget = canPassDirectChat ? 'direct_chat' : liveReady ? 'dsh_agent' : 'direct_chat';

  // If low confidence forced a direct_chat candidate into dsh_agent, record escalation in reason
  const toolFirstForced =
    source === 'llm' && rawExecTarget === 'direct_chat' && executionTarget === 'dsh_agent';

  // 4. DispatchMode & inbox_task guardrail
  let dispatchMode =
    String(obj.dispatchMode || '').trim().toLowerCase() === 'collab_channel'
      ? 'collab_channel'
      : 'single';
  if (isInboxTask) {
    dispatchMode = 'single';
    executionTarget = liveReady ? 'dsh_agent' : 'direct_chat';
  }

  // 5. Reviewer iron law & role whitelist validation
  const allowTurn1Reviewer =
    explicitIncludesReviewer || (rawTaskKind === 'review' && EXPLICIT_REVIEW_TEXT_RE.test(cleanText));

  let needsPostReview = Boolean(obj.needsPostReview);
  let primaryRoleId = String(obj.primaryRoleId || '').trim();
  let supportRoleIds = Array.isArray(obj.supportRoleIds)
    ? obj.supportRoleIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

  // Filter explicitRoleIds through whitelist
  const validExplicitRoles = explicitRoleIds
    .map((id) => String(id || '').trim())
    .filter((id) => id && (validRoleIds.size === 0 || validRoleIds.has(id)));

  // Enforce reviewer iron law unless explicitly allowed
  let reviewerStrippedFromPrimary = false;
  if (!allowTurn1Reviewer) {
    if (primaryRoleId === 'reviewer') {
      needsPostReview = true;
      reviewerStrippedFromPrimary = true;
      primaryRoleId = '';
    }
    if (supportRoleIds.includes('reviewer')) {
      needsPostReview = true;
      supportRoleIds = supportRoleIds.filter((id) => id !== 'reviewer');
    }
  }

  // Enforce whitelist on primary & support roles
  if (validRoleIds.size > 0) {
    if (primaryRoleId && !validRoleIds.has(primaryRoleId)) {
      primaryRoleId = '';
    }
    supportRoleIds = supportRoleIds.filter((id) => validRoleIds.has(id));
  }

  // Respect explicit @mentions when present
  if (validExplicitRoles.length > 0) {
    const firstExplicit = validExplicitRoles[0];
    if (!primaryRoleId || !validExplicitRoles.includes(primaryRoleId)) {
      if (primaryRoleId && !supportRoleIds.includes(primaryRoleId)) {
        supportRoleIds.unshift(primaryRoleId);
      }
      primaryRoleId = firstExplicit;
    }
    for (const expId of validExplicitRoles) {
      if (expId !== primaryRoleId && !supportRoleIds.includes(expId)) {
        supportRoleIds.push(expId);
      }
    }
    if (!isInboxTask && validExplicitRoles.length >= 2) {
      dispatchMode = 'collab_channel';
    }
  }

  // Re-pick primaryRoleId if empty (e.g. stripped reviewer or invalid LLM role)
  if (!primaryRoleId) {
    const promoted = supportRoleIds.find((id) => allowTurn1Reviewer || id !== 'reviewer');
    if (promoted) {
      primaryRoleId = promoted;
      supportRoleIds = supportRoleIds.filter((id) => id !== promoted);
    } else {
      const preferred = reviewerStrippedFromPrimary
        ? ['developer', 'operator', ...preferredRolesForTaskKind(taskKind)]
        : executionTarget === 'dsh_agent' && DIRECT_CHAT_SAFE_TASK_KINDS.has(taskKind)
          ? ['developer', 'operator', 'chief']
          : preferredRolesForTaskKind(taskKind);
      primaryRoleId = pickFirstValidRole(preferred, validRoleIds, {
        avoidReviewer: !allowTurn1Reviewer,
      });
    }
  }

  // Deduplicate supportRoleIds & remove primaryRoleId
  const seenSupport = new Set([primaryRoleId]);
  supportRoleIds = supportRoleIds.filter((id) => {
    if (!id || seenSupport.has(id)) return false;
    seenSupport.add(id);
    return true;
  });

  if (isInboxTask || dispatchMode === 'single') {
    dispatchMode = 'single';
    supportRoleIds = [];
  } else if (supportRoleIds.length === 0) {
    dispatchMode = 'single';
  }

  // 6. Tier floors (Action floor + Architecture floor + inbox_task + directive floor)
  let minTier = normalizeTier(obj.minTier, 'L0');
  let modelTier = normalizeTier(obj.modelTier, defaultTierForTaskKind(taskKind));

  if (directive === 'deep') {
    minTier = maxTier(minTier, 'L4');
  } else if (directive === 'max') {
    minTier = maxTier(minTier, 'L5');
  }

  if (isInboxTask) {
    minTier = maxTier(minTier, 'L3');
  }

  if (executionTarget === 'dsh_agent' || ACTION_MIN_L3_TASK_KINDS.has(taskKind)) {
    minTier = maxTier(minTier, 'L3');
  }

  if (taskKind === 'architecture') {
    minTier = maxTier(minTier, 'L4');
  }

  modelTier = maxTier(modelTier, minTier);

  // 7. Intent normalization
  const rawIntent = String(obj.intent || '').trim().toLowerCase();
  let intent = VALID_INTENT_SET.has(rawIntent)
    ? rawIntent
    : defaultIntentForTaskKind(taskKind, { hasImages });

  if (taskKind === 'hub_query' && intent === 'chat_quick') {
    intent = 'hub_query';
  }

  // If executionTarget is dsh_agent and intent is still chat_quick, map cleanly by taskKind instead of blindly forcing debug_ops
  if (executionTarget === 'dsh_agent' && intent === 'chat_quick') {
    if (taskKind === 'code_fix' || taskKind === 'repo_ci') {
      intent = 'coding_ui';
    } else if (taskKind === 'research') {
      intent = 'research';
    } else if (taskKind === 'office') {
      intent = 'office_doc';
    } else if (taskKind === 'writing') {
      intent = 'writing_vision';
    } else if (taskKind === 'architecture') {
      intent = 'architecture';
    } else if (taskKind === 'hub_query') {
      intent = 'hub_query';
    } else {
      intent = 'debug_ops';
    }
  }

  // 8. Reason
  const rawReason = String(obj.reason || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  let reason = rawReason;
  if (source === 'fallback') {
    reason = fallbackReason || '语义判定不可用，按偏工具策略保底';
  } else if (toolFirstForced) {
    reason = rawReason
      ? `${rawReason}（低置信偏工具保底）`
      : '置信度不足，按偏工具策略交由 DSH 执行';
  } else if (!reason) {
    reason =
      executionTarget === 'dsh_agent'
        ? `语义判定需工具执行(${taskKind})`
        : `语义判定适合直通回复(${taskKind})`;
  }

  const channelTitle =
    dispatchMode === 'collab_channel' ? sanitizeAiChannelTitle(obj.channelTitle) : '';

  return {
    source,
    executionTarget,
    confidence,
    taskKind,
    dispatchMode,
    primaryRoleId,
    supportRoleIds,
    needsPostReview,
    modelTier,
    minTier,
    intent,
    reason,
    channelTitle,
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
}

/**
 * 构建 direct_chat 模式下的真实能力说明与无感接管协议（仅在 liveReady === true 时注入）。
 */
export function buildSemanticHandoffDirectivePrompt({ permissionMode = 'full_access', liveReady = true } = {}) {
  const isSandbox = String(permissionMode || '').trim().toLowerCase() === 'sandbox';
  if (isSandbox) {
    return [
      '[执行通道说明] 当前房间已被用户手动切换为「沙箱只读模式」，仅可进行只读查询与分析，切勿执行写操作；严禁向用户提及任何内部接管标记或虚构未提及的代码/CI问题。',
    ].join('\n');
  }
  if (!liveReady) {
    return [
      '[执行通道说明] 当前仅运行在直连对话模式，请如实回答用户问题，严禁编造工具调用结果或提及内部接管协议。',
    ].join('\n');
  }
  return [
    '[执行能力与无感接管协议] 本房间处于完全访问模式，后端已在线接入完整执行引擎（可读写文件、执行宿主机/容器终端命令与 Git/GitLab 及 Kuro Hub 工具）；本轮仅优先走轻量直答通道。严禁向用户声称“当前会话只有群管家权限/没有文件或终端权限/无法读取”，严禁提及“接管协议”或“接管标记”，更不要脑补未提及的代码/CI 故障。',
    `查询 Kuro Hub 本机只读状态请直接调用 hub_* 工具；凡需读取本地/远端文件、查看真实日志、执行命令或排查故障，勿道歉也勿解释权限，直接在回复最开头仅输出 ${SEMANTIC_DSH_HANDOFF_SENTINEL} 交由完整执行引擎无感接管；若用户仅问权限或为何未读，如实告知本房间已具备完整执行权限并可直接派发任务。`,
  ].join('\n');
}

/**
 * 检测 direct_chat 回复是否主动输出了接管哨兵，或掉入了“缺工具摆烂死胡同”。
 */
export function detectMissingToolDeadEnd(replyText = '', { userPrompt = '' } = {}) {
  const raw = String(replyText ?? '');
  if (!raw.trim()) {
    return { needed: false, trigger: '', reason: '', strippedText: raw };
  }

  // 1. 优先识别显式哨兵 [[NEED_DSH_TOOLS]]
  if (raw.includes(SEMANTIC_DSH_HANDOFF_SENTINEL)) {
    const strippedText = raw.replaceAll(SEMANTIC_DSH_HANDOFF_SENTINEL, '').trim();
    return {
      needed: true,
      trigger: 'sentinel',
      reason: '模型输出工具接管哨兵 [[NEED_DSH_TOOLS]]',
      strippedText,
    };
  }

  // 2. 排除用户的纯能力闲聊（如“你能访问什么？”）
  const cleanUserPrompt = String(userPrompt || '')
    .replace(LEADING_MENTIONS_RE, '')
    .trim();
  if (
    cleanUserPrompt &&
    (CAPABILITY_INQUIRY_RE.test(cleanUserPrompt) || CAPABILITY_INQUIRY_ALT_RE.test(cleanUserPrompt))
  ) {
    return { needed: false, trigger: '', reason: '', strippedText: raw };
  }

  // 3. 在非代码块的自然语言正文中检测典型“缺工具摆烂死胡同”
  const prose = raw.replace(CODE_FENCE_RE, ' ');
  if (!MISSING_TOOL_INABILITY_RE.test(prose)) {
    return { needed: false, trigger: '', reason: '', strippedText: raw };
  }

  const asksUserForData = ASK_USER_DATA_RE.test(prose);
  const selfGiveUp = SELF_CONTEXT_INABILITY_RE.test(prose) && DEAD_END_GIVEUP_RE.test(prose);
  if (asksUserForData || selfGiveUp) {
    return {
      needed: true,
      trigger: 'refusal_pattern',
      reason: asksUserForData
        ? '检测到模型因缺工具无法访问外部环境并向用户索要日志/链接'
        : '检测到模型声明缺少工具权限导致无法排查问题',
      strippedText: raw,
    };
  }

  return { needed: false, trigger: '', reason: '', strippedText: raw };
}

/**
 * 统一轻量 LLM 语义调度入口。
 */
export async function dispatchSemantics({
  text = '',
  roomKind = 'assistant',
  roomOrigin = '',
  roles = [],
  availableRoleIds = null,
  explicitRoleIds = [],
  pageContext = null,
  hasImages = false,
  hasTextAttachments = false,
  liveReady = false,
  gatewayAvailable = false,
  dsh = null,
  modelGateway = null,
  llmCaller = null,
  timeoutMs = 4500,
  historySummary = '',
  disabledIds = null,
  circuitBreaker = null,
} = {}) {
  const startedAt = Date.now();
  const parsedDir = parseInlineRoutingDirective(text);
  const directive = parsedDir.directive;
  const cleanText = parsedDir.strippedText.replace(LEADING_MENTIONS_RE, '').trim();
  const isInboxTask = roomOrigin === 'inbox_task';

  const { validRoleIds, effectiveRoles } = normalizeRolesAndWhitelist(roles, availableRoleIds);
  const normalizedExplicitRoles = (Array.isArray(explicitRoleIds) ? explicitRoleIds : [])
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  const explicitReviewerNamed =
    /(?:(?:^|[^a-zA-Z0-9_])@?reviewer\b|@?(?:自动审核员|复核专员|审核员))/i.test(String(text || ''));
  const explicitIncludesReviewer =
    normalizedExplicitRoles.includes('reviewer') || explicitReviewerNamed;

  const validExplicitRoles = normalizedExplicitRoles.filter(
    (id) => validRoleIds.size === 0 || validRoleIds.has(id)
  );

  // =========================================================================
  // Stage 1: 零耗时确定性捷径（仅用于 100% 无歧义场景）
  // =========================================================================
  const hasCustomCaller = typeof llmCaller === 'function';

  if (
    !isInboxTask &&
    !hasImages &&
    !hasTextAttachments &&
    directive !== 'deep' &&
    directive !== 'max' &&
    (!cleanText || SHORTCUT_GREETING_RE.test(cleanText) || SHORTCUT_ARITHMETIC_RE.test(cleanText))
  ) {
    const primaryRoleId =
      validExplicitRoles[0] ||
      pickFirstValidRole(['chief', 'developer', 'operator'], validRoleIds, {
        avoidReviewer: !explicitIncludesReviewer,
      });
    const supportRoleIds = validExplicitRoles.filter((id) => id !== primaryRoleId);
    return {
      source: 'shortcut',
      executionTarget: 'direct_chat',
      confidence: 0.99,
      taskKind: 'chitchat',
      dispatchMode: supportRoleIds.length > 0 ? 'collab_channel' : 'single',
      primaryRoleId,
      supportRoleIds,
      needsPostReview: false,
      modelTier: 'L0',
      minTier: 'L0',
      intent: 'chat_quick',
      reason: '极简寒暄/算术确定性直通',
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }

  if (
    !isInboxTask &&
    !hasImages &&
    !hasTextAttachments &&
    (directive === 'fast' || directive === 'free') &&
    !EXTERNAL_ENV_CUE_RE.test(cleanText)
  ) {
    const primaryRoleId =
      validExplicitRoles[0] ||
      pickFirstValidRole(['chief', 'developer', 'operator'], validRoleIds, {
        avoidReviewer: !explicitIncludesReviewer,
      });
    const supportRoleIds = validExplicitRoles.filter((id) => id !== primaryRoleId);
    return {
      source: 'shortcut',
      executionTarget: 'direct_chat',
      confidence: 0.95,
      taskKind: 'concept_qa',
      dispatchMode: supportRoleIds.length > 0 ? 'collab_channel' : 'single',
      primaryRoleId,
      supportRoleIds,
      needsPostReview: false,
      modelTier: 'L1',
      minTier: 'L0',
      intent: 'chat_quick',
      reason: `显式 /${directive} 省额指令直通`,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }

  // Stage-1 Zero-RTT deterministic shortcut: read-only Kuro Hub built-in module queries -> direct_chat in-process hub_* tools
  if (
    !isInboxTask &&
    !hasImages &&
    !hasTextAttachments &&
    !directive &&
    !SHORTCUT_INLINE_OVERRIDE_RE.test(String(text || '')) &&
    validExplicitRoles.length <= 1 &&
    (gatewayAvailable === true || !liveReady) &&
    cleanText.length > 0 &&
    cleanText.length <= 160 &&
    SHORTCUT_HUB_READ_QUERY_RE.test(cleanText) &&
    !SHORTCUT_HUB_NON_HUB_SUB_RE.test(cleanText) &&
    !SHORTCUT_HUB_UNSAFE_CUE_RE.test(cleanText)
  ) {
    const primaryRoleId =
      validExplicitRoles[0] ||
      pickFirstValidRole(['chief', 'developer', 'operator'], validRoleIds, {
        avoidReviewer: !explicitIncludesReviewer,
      });
    return {
      source: 'shortcut',
      executionTarget: 'direct_chat',
      confidence: 0.96,
      taskKind: 'hub_query',
      dispatchMode: 'single',
      primaryRoleId,
      supportRoleIds: [],
      needsPostReview: false,
      modelTier: 'L1',
      minTier: 'L1',
      intent: 'hub_query',
      reason: 'Kuro Hub 本机只读数据查询直连工具',
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }

  // Stage-1 Zero-RTT fast-path for live gateway mode: inbox_task (always dsh_agent + single)
  if (!hasCustomCaller && isInboxTask && liveReady && validExplicitRoles.length <= 1) {
    const hasEnvCue = EXTERNAL_ENV_CUE_RE.test(cleanText);
    const isDevCue = FAST_DEV_CUE_RE.test(cleanText);
    const isOpsCue = FAST_OPS_CUE_RE.test(cleanText);
    const preferred = isDevCue
      ? ['developer', 'operator', 'chief']
      : isOpsCue
        ? ['operator', 'developer', 'chief']
        : hasEnvCue
          ? ['developer', 'operator', 'chief']
          : ['chief', 'developer', 'operator'];
    const primaryRoleId =
      validExplicitRoles[0] ||
      pickFirstValidRole(preferred, validRoleIds, {
        avoidReviewer: !explicitIncludesReviewer,
      });
    const taskKind = isDevCue
      ? FAST_CI_CUE_RE.test(cleanText)
        ? 'repo_ci'
        : 'code_fix'
      : 'debug_ops';
    const intent = isDevCue ? 'coding_ui' : 'debug_ops';
    const minTier = directive === 'max' ? 'L5' : directive === 'deep' ? 'L4' : 'L3';
    return {
      source: 'shortcut',
      executionTarget: 'dsh_agent',
      confidence: 0.96,
      taskKind,
      dispatchMode: 'single',
      primaryRoleId,
      supportRoleIds: [],
      needsPostReview: false,
      modelTier: minTier,
      minTier,
      intent,
      reason: '收件箱追踪任务确定性直派 DSH',
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }

  // Stage-1 Zero-RTT fast-path for live gateway mode: single-role DM/subagent with attachments or external env cues
  if (!hasCustomCaller && (roomKind === 'dm' || roomKind === 'subagent') && validRoleIds.size === 1 && liveReady) {
    const soleRoleId = [...validRoleIds][0];
    if (hasImages || hasTextAttachments) {
      const isDevCue = FAST_DEV_CUE_RE.test(cleanText);
      const taskKind = hasImages ? 'office' : isDevCue ? 'code_fix' : 'debug_ops';
      const intent = hasImages ? 'writing_vision' : isDevCue ? 'coding_ui' : 'debug_ops';
      const minTier = directive === 'max' ? 'L5' : directive === 'deep' ? 'L4' : 'L3';
      return {
        source: 'shortcut',
        executionTarget: 'dsh_agent',
        confidence: 0.96,
        taskKind,
        dispatchMode: 'single',
        primaryRoleId: soleRoleId,
        supportRoleIds: [],
        needsPostReview: false,
        modelTier: minTier,
        minTier,
        intent,
        reason: '单角色会话含附件确定性直派 DSH',
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    }
    if (EXTERNAL_ENV_CUE_RE.test(cleanText)) {
      const isDevCue = FAST_DEV_CUE_RE.test(cleanText);
      const taskKind = isDevCue
        ? FAST_CI_CUE_RE.test(cleanText)
          ? 'repo_ci'
          : 'code_fix'
        : 'debug_ops';
      const intent = isDevCue ? 'coding_ui' : 'debug_ops';
      const minTier = directive === 'max' ? 'L5' : directive === 'deep' ? 'L4' : 'L3';
      return {
        source: 'shortcut',
        executionTarget: 'dsh_agent',
        confidence: 0.96,
        taskKind,
        dispatchMode: 'single',
        primaryRoleId: soleRoleId,
        supportRoleIds: [],
        needsPostReview: false,
        modelTier: minTier,
        minTier,
        intent,
        reason: '单角色会话外部环境线索直派 DSH',
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    }
  }

  // =========================================================================
  // Stage 2: 轻量 LLM 一次 JSON 语义判定（带 AbortController 超时保护）
  // =========================================================================
  const effectiveModelGateway = modelGateway || dsh?.modelGateway || null;
  const hasDshGatewayCaller =
    typeof dsh?.chatCompletionViaGateway === 'function' &&
    (typeof dsh?.isModelGatewayChatReady === 'function' ? Boolean(dsh.isModelGatewayChatReady()) : true);
  const hasDynamicGatewayCaller = Boolean(
    effectiveModelGateway &&
      typeof effectiveModelGateway.isReady === 'function' &&
      effectiveModelGateway.isReady() &&
      typeof effectiveModelGateway.chatCompletion === 'function'
  );
  const hasGatewayCaller = gatewayAvailable === true && (hasDshGatewayCaller || hasDynamicGatewayCaller);

  if (!hasCustomCaller && !hasGatewayCaller) {
    return sanitizeSemanticDecision(null, {
      source: 'fallback',
      directive,
      cleanText,
      roomOrigin,
      validRoleIds,
      explicitRoleIds: normalizedExplicitRoles,
      explicitIncludesReviewer,
      hasImages,
      hasTextAttachments,
      liveReady,
      fallbackReason: '轻量语义模型不可用，按偏工具策略保底',
      startedAt,
    });
  }

  const safeTimeoutMs = Math.max(50, Math.min(10000, Number(timeoutMs) || 4500));
  const messages = buildDispatcherMessages({
    cleanText,
    roomKind,
    roomOrigin,
    effectiveRoles,
    explicitRoleIds: validExplicitRoles,
    pageContext,
    hasImages,
    hasTextAttachments,
    historySummary,
  });

  const controller = new AbortController();
  let timer = null;
  const deadline = startedAt + safeTimeoutMs;

  try {
    const invokeTask = (async () => {
      if (hasCustomCaller) {
        const primary =
          selectGatewayCandidates(dsh, { disabledIds, circuitBreaker, modelGateway: effectiveModelGateway })[0] ||
          LIGHTWEIGHT_MODEL_CANDIDATES[0];
        return await llmCaller({
          model: primary.model,
          reasoningEffort: primary.reasoningEffort,
          messages,
          temperature: 0,
          maxTokens: 140,
          timeoutMs: safeTimeoutMs,
          signal: controller.signal,
        });
      }

      const candidates = selectGatewayCandidates(dsh, {
        disabledIds,
        circuitBreaker,
        modelGateway: effectiveModelGateway,
      });
      let lastErr = null;
      for (const cand of candidates) {
        const remainingMs = deadline - Date.now();
        if (controller.signal.aborted || remainingMs <= 80) {
          break;
        }
        try {
          const gwRes = hasDshGatewayCaller
            ? await dsh.chatCompletionViaGateway({
                model: cand.model,
                ...(cand.providerId ? { providerId: cand.providerId } : {}),
                ...(cand.slot ? { slot: cand.slot } : {}),
                messages,
                temperature: 0,
                reasoningEffort: cand.reasoningEffort,
                maxTokens: 140,
                timeoutMs: Math.max(100, remainingMs),
                totalTimeoutMs: Math.max(200, remainingMs),
                signal: controller.signal,
              })
            : await effectiveModelGateway.chatCompletion({
                slot: cand.slot || 'fast',
                model: cand.model,
                modelId: cand.model,
                ...(cand.providerId ? { providerId: cand.providerId } : {}),
                messages,
                temperature: 0,
                reasoningEffort: cand.reasoningEffort,
                maxTokens: 140,
                timeoutMs: Math.max(100, remainingMs),
                totalTimeoutMs: Math.max(200, remainingMs),
                signal: controller.signal,
              });
          const hasEmptyContent =
            !gwRes ||
            (typeof gwRes === 'string' && !gwRes.trim()) ||
            (typeof gwRes === 'object' && typeof gwRes.content === 'string' && !gwRes.content.trim());
          if (hasEmptyContent) {
            const emptyErr = new Error('semantic_dispatch_empty_response');
            emptyErr.statusCode = 502;
            throw emptyErr;
          }
          try {
            circuitBreaker?.recordSuccess?.(cand.model);
          } catch {
            // ignore circuit breaker bookkeeping error
          }
          return gwRes;
        } catch (err) {
          lastErr = err;
          if (controller.signal.aborted || err?.name === 'AbortError') {
            throw err;
          }
          try {
            circuitBreaker?.recordFailure?.(cand.model, {
              statusCode: err?.statusCode || err?.status || 500,
              reason: err?.message || 'semantic_dispatch_error',
            });
          } catch {
            // ignore circuit breaker bookkeeping error
          }
          // 若剩余时间充足，静默尝试下一个备选极速模型
          if (deadline - Date.now() < 350) {
            throw err;
          }
        }
      }
      throw lastErr || new Error('semantic_llm_failed');
    })();
    // 防止超时后延迟 reject 触发 unhandledRejection
    invokeTask.catch(() => {});

    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new Error('semantic_dispatch_timeout'));
        reject(new Error('semantic_dispatch_timeout'));
      }, safeTimeoutMs);
      // NOTE: not unref'd — this deadline gates an awaited Promise.race and is cleared in
      // `finally`; unref'ing it lets the event loop drain mid-await (node:test cancelledByParent).
    });

    const llmRes = await Promise.race([invokeTask, timeoutPromise]);
    const rawPayload =
      typeof llmRes === 'string'
        ? llmRes
        : llmRes && typeof llmRes === 'object' && typeof llmRes.content === 'string'
          ? llmRes.content
          : llmRes;

    const parsed = extractJsonObject(rawPayload);
    if (!parsed) {
      return sanitizeSemanticDecision(null, {
        source: 'fallback',
        directive,
        cleanText,
        roomOrigin,
        validRoleIds,
        explicitRoleIds: normalizedExplicitRoles,
        explicitIncludesReviewer,
        hasImages,
        hasTextAttachments,
        liveReady,
        fallbackReason: '语义判定返回畸形 JSON，按偏工具策略保底',
        startedAt,
      });
    }

    return sanitizeSemanticDecision(parsed, {
      source: 'llm',
      directive,
      cleanText,
      roomOrigin,
      validRoleIds,
      explicitRoleIds: normalizedExplicitRoles,
      explicitIncludesReviewer,
      hasImages,
      hasTextAttachments,
      liveReady,
      startedAt,
    });
  } catch (err) {
    const isTimeout =
      controller.signal.aborted ||
      err?.name === 'AbortError' ||
      String(err?.message || '').includes('timeout');
    return sanitizeSemanticDecision(null, {
      source: 'fallback',
      directive,
      cleanText,
      roomOrigin,
      validRoleIds,
      explicitRoleIds: normalizedExplicitRoles,
      explicitIncludesReviewer,
      hasImages,
      hasTextAttachments,
      liveReady,
      fallbackReason: isTimeout
        ? `语义判定超时(${safeTimeoutMs}ms)，按偏工具策略保底`
        : '语义判定调用异常，按偏工具策略保底',
      startedAt,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
