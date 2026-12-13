/**
 * Kuro Hub 4-Pool Unified Auto-Router & Orthogonal Reasoning Effort Engine.
 *
 * Pure JS, zero external dependencies, deterministic <1ms decision pipeline:
 *   Stage 0: Hard constraints (disabled models, inline directives, vision/transport)
 *   Stage 1: 12-dimension weighted prompt complexity scorer (0..100 -> L0..L5) + intent + multi-turn hysteresis
 *   Stage 2: Orthogonal reasoning effort calculation + per-model capability clamping
 *   Stage 3: Quota-aware 4-pool waterline scheduling (OpenCode Free / Codex / Antigravity Gemini & Claude / DeepSeek Paid Standby)
 *   Stage 4: Per-model circuit breaker & cross-pool fallback chain construction
 *   Stage 5: Transparent observability metadata (routingBadge, tierReason, routingMeta, status snapshot)
 */

export const DEFAULT_ROUTING_PRESET = 'balanced';
export const ROUTING_PRESETS = Object.freeze(['balanced', 'speed', 'free_first']);
const VALID_PRESET_SET = new Set(ROUTING_PRESETS);

export const PRESET_META = Object.freeze([
  Object.freeze({
    id: 'balanced',
    label: '均衡省额',
    shortDesc: '4 池智能调度：Claude/Codex 主力、保护低水位 Gemini、后台走免费池、DeepSeek 仅熔断兜底',
  }),
  Object.freeze({
    id: 'speed',
    label: '极速优先',
    shortDesc: '前台优先 LiteLLM 流式高速池（Codex / Claude / Gemini），绝不排队非流式免费队列',
  }),
  Object.freeze({
    id: 'free_first',
    label: '免费优先',
    shortDesc: '后台及前台 L0–L2 优先走 OpenCode 免费池（零订阅消耗），L3+ 再启用订阅池',
  }),
]);

export const POOL_META = Object.freeze({
  opencode_free: Object.freeze({
    id: 'opencode_free',
    label: 'OpenCode 免费池',
    shortLabel: '免费池',
    costTier: 'free',
    defaultTransport: 'dsh_acp',
  }),
  codex: Object.freeze({
    id: 'codex',
    label: 'Codex 订阅池',
    shortLabel: 'Codex 池',
    costTier: 'subscription',
    defaultTransport: 'gateway',
  }),
  antigravity_gemini: Object.freeze({
    id: 'antigravity_gemini',
    label: 'Gemini 子池',
    shortLabel: 'Gemini 池',
    costTier: 'subscription',
    defaultTransport: 'gateway',
  }),
  antigravity_claude: Object.freeze({
    id: 'antigravity_claude',
    label: 'Claude 子池',
    shortLabel: 'Claude 池',
    costTier: 'subscription',
    defaultTransport: 'gateway',
  }),
  deepseek_paid: Object.freeze({
    id: 'deepseek_paid',
    label: 'DeepSeek 兜底池',
    shortLabel: '付费兜底',
    costTier: 'paid',
    defaultTransport: 'gateway',
  }),
});

export const TIER_ORDER = Object.freeze(['L0', 'L1', 'L2', 'L3', 'L4', 'L5']);

export const TIER_META = Object.freeze({
  L0: Object.freeze({ id: 'L0', index: 0, label: '极简秒回', legacyTier: 'fast', minScore: 0, maxScore: 14 }),
  L1: Object.freeze({ id: 'L1', index: 1, label: '轻量快答', legacyTier: 'fast', minScore: 15, maxScore: 29 }),
  L2: Object.freeze({ id: 'L2', index: 2, label: '常规分析', legacyTier: 'balanced', minScore: 30, maxScore: 47 }),
  L3: Object.freeze({ id: 'L3', index: 3, label: '前端UI/编码', legacyTier: 'balanced', minScore: 48, maxScore: 66 }),
  L4: Object.freeze({ id: 'L4', index: 4, label: '深度架构', legacyTier: 'deep', minScore: 67, maxScore: 83 }),
  L5: Object.freeze({ id: 'L5', index: 5, label: '极限攻坚', legacyTier: 'deep', minScore: 84, maxScore: 100 }),
});

export const INTENT_META = Object.freeze({
  chat_quick: Object.freeze({ id: 'chat_quick', label: '轻量快答' }),
  hub_query: Object.freeze({ id: 'hub_query', label: '本机直查' }),
  coding_ui: Object.freeze({ id: 'coding_ui', label: '前端/编码' }),
  debug_ops: Object.freeze({ id: 'debug_ops', label: '排错/运维' }),
  architecture: Object.freeze({ id: 'architecture', label: '架构/推理' }),
  writing_vision: Object.freeze({ id: 'writing_vision', label: '写作/视觉' }),
  research: Object.freeze({ id: 'research', label: '深度调研' }),
  office_doc: Object.freeze({ id: 'office_doc', label: '事务/助理' }),
  background_aux: Object.freeze({ id: 'background_aux', label: '后台任务' }),
});

const cap = (entry) => Object.freeze({ ...entry, efforts: Object.freeze([...(entry.efforts || [])]) });

export const MODEL_CAPABILITIES = Object.freeze({
  // Pool 0: OpenCode Free Pool (DSH ACP, zero subscription/API cost)
  'opencode/deepseek-v4.1-flash-free': cap({
    id: 'opencode/deepseek-v4.1-flash-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 4500,
  }),
  'opencode/mimo-v2.6-flash-free': cap({
    id: 'opencode/mimo-v2.6-flash-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 4800,
  }),
  'opencode/hy4-flash-free': cap({
    id: 'opencode/hy4-flash-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 5000,
  }),
  'opencode/nemotron-3.5-lightning-free': cap({
    id: 'opencode/nemotron-3.5-lightning-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 4200,
  }),
  'opencode/flint-40b-free': cap({
    id: 'opencode/flint-40b-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 5200,
  }),
  'opencode/nemotron-3.5-super-vl-free': cap({
    id: 'opencode/nemotron-3.5-super-vl-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: true,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 6000,
  }),
  'opencode/seaglass-alpha-free': cap({
    id: 'opencode/seaglass-alpha-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 5500,
  }),
  'opencode/tidepool-alpha-free': cap({
    id: 'opencode/tidepool-alpha-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 5500,
  }),
  'opencode/tinsel-alpha-free': cap({
    id: 'opencode/tinsel-alpha-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 5500,
  }),
  'opencode/iceman-free': cap({
    id: 'opencode/iceman-free',
    pool: 'opencode_free',
    transport: 'dsh_acp',
    efforts: [],
    vision: false,
    streaming: false,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 128000,
    ttftMs: 5500,
  }),

  // Pool 1: Codex / OpenAI Subscription Pool (LiteLLM streaming, fastest TTFT; stripped YAML profile on DSH ACP)
  'codex/gpt-5.6-luna': cap({
    id: 'codex/gpt-5.6-luna',
    pool: 'codex',
    transport: 'gateway',
    efforts: ['none', 'low', 'medium', 'high'],
    vision: true,
    streaming: true,
    isPaidFallback: false,
    acpFullTools: false,
    contextWindow: 256000,
    ttftMs: 690,
  }),
  'codex/gpt-6-luna': cap({
    id: 'codex/gpt-6-luna',
    pool: 'codex',
    transport: 'gateway',
    efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    vision: true,
    streaming: true,
    isPaidFallback: false,
    acpFullTools: false,
    contextWindow: 256000,
    ttftMs: 970,
  }),

  // Pool 2A: Antigravity Gemini Sub-pool (full-tool ACP executor on DSH)
  'antigravity/gemini-4-hydrogen': cap({
    id: 'antigravity/gemini-4-hydrogen',
    pool: 'antigravity_gemini',
    transport: 'gateway',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    vision: true,
    streaming: true,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 1000000,
    ttftMs: 3000,
  }),
  'antigravity/gemini-4-neon': cap({
    id: 'antigravity/gemini-4-neon',
    pool: 'antigravity_gemini',
    transport: 'gateway',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    vision: true,
    streaming: true,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 1000000,
    ttftMs: 5000,
  }),
  'antigravity/gemini-4-carbon': cap({
    id: 'antigravity/gemini-4-carbon',
    pool: 'antigravity_gemini',
    transport: 'gateway',
    efforts: ['low', 'medium', 'high'],
    vision: true,
    streaming: true,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 1000000,
    ttftMs: 8000,
  }),

  // Pool 2B: Antigravity Claude Sub-pool (full-tool ACP executor on DSH)
  'antigravity/claude-sonnet-5-5': cap({
    id: 'antigravity/claude-sonnet-5-5',
    pool: 'antigravity_claude',
    transport: 'gateway',
    efforts: ['low', 'medium', 'high'],
    vision: true,
    streaming: true,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 200000,
    ttftMs: 2200,
  }),
  'antigravity/claude-opus-5-5': cap({
    id: 'antigravity/claude-opus-5-5',
    pool: 'antigravity_claude',
    transport: 'gateway',
    efforts: ['low', 'medium', 'high'],
    vision: true,
    streaming: true,
    isPaidFallback: false,
    acpFullTools: true,
    contextWindow: 200000,
    ttftMs: 3500,
  }),

  // Pool 3: DeepSeek Paid API Last-Resort Pool
  'deepseek-flash': cap({
    id: 'deepseek-flash',
    pool: 'deepseek_paid',
    transport: 'gateway',
    efforts: [],
    vision: false,
    streaming: true,
    isPaidFallback: true,
    acpFullTools: false,
    contextWindow: 128000,
    ttftMs: 1400,
  }),
  'deepseek-v4-pro': cap({
    id: 'deepseek-v4-pro',
    pool: 'deepseek_paid',
    transport: 'gateway',
    efforts: [],
    vision: false,
    streaming: true,
    isPaidFallback: true,
    acpFullTools: false,
    contextWindow: 128000,
    ttftMs: 2700,
  }),
});

const EFFORT_LADDER = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
const ADJUST_LADDER = Object.freeze(['none', 'low', 'medium', 'high', 'xhigh']);

const INLINE_DIRECTIVE_RE = /^\s*\/(free|fast|deep|max)(?:\s+([\s\S]*))?$/i;
const LEADING_MENTIONS_RE = /^(?:@[a-zA-Z0-9_\u4e00-\u9fa5-]+\s+)+/;

// 12-dimension patterns
const CODE_FENCE_RE = /```[\s\S]*?```/g;
const STRUCTURED_SNIPPET_RE =
  /(?:^|\n)\s*(?:@@\s*-\d+|[+-]{3}\s+\S)|\b(?:SELECT\s+.+?\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE)\b|<[a-z][a-z0-9-]*(?:\s+[^>]*)?>[\s\S]*?<\/[a-z][a-z0-9-]*>|^\s*\{[\s\S]*"[^"]+"\s*:|(?:at\s+\S+\s+\([^)]+:\d+:\d+\)|Traceback\s+\(most recent)/im;

const D3_CODING_UI_RE =
  /(?:写一个|写个|编写|实现|开发|重构|脚本|\bhtml\b|\bcss\b|前端|单页|组件|接口|\bapi\b|爬虫|动画|\bsvg\b|\bcanvas\b|\breact\b|\bvue\b|\btailwind\b|弹窗|表单|样式|布局|代码|函数|单元测试|\bsql\b|\bpython\b|\bjavascript\b|\btypescript\b|\bnode\.?js\b|\bc\+\+|\brust\b|\bgolang\b|\bdockerfile\b|nginx\s*配置|\bci\b|github\s*actions|gitlab\s*ci|工作流|workflow|流水线|构建失败|测试失败|run\s+failed|仓库|提交\s*[0-9a-f]{6,}|commit|修复验证|页面设计|网页设计|界面设计|(?:做个|做一个|设计|构建|搭建|生成|制作|新增|添加|加上|修改|改一下|改下|调整|美化|优化)[^，,。；;、\n]{0,8}(?:页面|按钮|网站|网页|界面|移动端|\bapp\b))/i;

const D4_DEBUG_OPS_RE =
  /(?:报错|异常|堆栈|stack\s*trace|traceback|\b(?:502|503|504|404|500|429)\b|不生效|卡死|内存泄漏|泄漏|崩溃|crash|死锁|deadlock|排查|排障|诊断|根因|为什么失败|无法启动|断连|超时|timeout|\bbug\b|\bdebug\b|修复|回归定位|竞态|race\s*condition|(?<!(?<!有)没|(?<!有)没有|无|没啥|(?<!有)没什么|(?<!有)没有什么)(?:大的|主要|核心|什么|哪些|潜在|存在|排查|诊断|解决|分析|有什么|还有什么)[^，,。；;、\n]{0,4}(?<!(?<!有)没|(?<!有)没有|无|没啥|(?<!有)没什么|(?<!有)没有什么)问题(?!反思)|隐患|瓶颈|不稳定|风险|短板|缺陷|故障|卡顿|丢包|体检|巡检)/i;

const D5_ARCHITECTURE_RE =
  /(?:架构|系统设计|方案对比|技术选型|权衡|trade-?off|分布式|状态机|state\s*machine|安全审计|数学证明|严格证明|算法复杂度|时间复杂度|空间复杂度|详细设计|设计文档|\bprd\b|协议设计|schema\s*设计|数据库设计|多池|自动路由|熔断降级|高并发架构|并发控制|并发模型|竞态.{0,10}(?:重构|分析)|跨模块重构|微服务|重新设计|怎么设计|如何设计|整体设计|架构设计|网络枢纽|家庭网络|拓扑|系统评估|改造方案|演进|重构方案|评估一下|整体方案|重新规划|优化方案)/i;

const D6_NUMBERED_LIST_RE = /(?:^|\n)\s*1[.、)）]\s*\S[\s\S]{1,400}(?:\n|\s)2[.、)）]\s*\S/;
const D6_MULTI_CUE_RE =
  /(?:同时支持|包含以下|以下功能|分步骤|分阶段|完整可运行|完整代码|端到端|全栈|从零开始|并且支持|还要支持|以及以下)/i;
const D6_SUPPORT_ENUM_RE = /(?:支持|包含|具备|需要|实现)[^。\n]{2,120}[、,，][^。\n]{2,120}[、,，]/;
const D6_MULTI_QUESTION_RE =
  /(?:[，,；;][^，,。；;\n]{2,}(?:呢|吗|么|怎么|如何|为什么)|什么.{0,24}(?:怎么|如何)|还有什么.{0,24}应该怎么)/;

const D7_DEEP_MODIFIER_RE =
  /(?:深入|彻底|详尽|详细分析|严谨|边界条件|逐步推导|严格证明|高标准|生产级|深度(?:分析|思考|排查|审计|复核|调研)|全面评估|production[- ]ready|step[- ]by[- ]step|thorough)/i;

const D8_FAST_MODIFIER_RE =
  /(?:简短|一句话|快速|直接给答案|直接给|不用展开|随便聊聊|简要|briefly|tl;?dr|in one sentence|short answer)/i;

const D12_GREETING_RE =
  /^(?:你好|您好|大家好|hi|hello|hey|哈喽|嗨|在吗|在不在|早上好|早安|晚上好|晚安|下午好|谢谢|多谢|感谢|拜拜|再见|ok|okay|好的|收到|明白|了解|测试|test)[!！。.,，~～\s]*$/i;
const D12_ARITHMETIC_RE = /^\s*\d+(?:\.\d+)?\s*[+\-*/×÷]\s*\d+(?:\.\d+)?\s*(?:等于几|是多少|=|\?|？)?\s*$/;
const D12_TRANSLATE_RE = /^(?:把这(?:句话|段话|个词)?|请)?(?:帮我)?翻译(?:一下|成)?(?:\s+\S+|(?:英文|中文|英语|汉语|日语|韩语|法语))/i;
const D12_DEFINE_RE = /^[^。！？?!\n]{1,28}(?:是什么意思|是什么|啥意思|的定义|含义)[?？]?$/i;

const WRITING_VISION_RE =
  /(?:写作|写一份|撰写|文章|润色|改写|文案|总结|摘要|周报|日报|纪要|大纲|博客|方案|报告|翻译|审阅|看图|截图|图片|复盘)/i;

const HYSTERESIS_FOLLOWUP_RE =
  /(?:继续|再改|改下|改一下|调|优化|加上|报错|还是不行|不对|修复|这里|这个|再来|补充|导出|样式|颜色)/i;
const HYSTERESIS_RESET_RE = /(?:换个话题|换个问题|另外问|顺便问|新问题|重新开始|别管上面|聊点别的)/i;

const EFFORT_BOOST_RE = /(?:逐步|推导|严谨|深入|边界条件|彻底|严格证明|深度思考)/i;
const EFFORT_REDUCE_RE = /(?:简短|一句话|快速|直接给|不用展开)/i;

const WATERLINE_THRESHOLDS = Object.freeze({
  NORMAL: 35,
  CONSERVE: 15,
  CRITICAL: 5,
});

export function normalizeRoutingPreset(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return VALID_PRESET_SET.has(clean) ? clean : DEFAULT_ROUTING_PRESET;
}

export function getModelCapability(modelId = '') {
  const clean = String(modelId || '').trim();
  if (!clean) return null;
  if (MODEL_CAPABILITIES[clean]) return MODEL_CAPABILITIES[clean];
  // Strip effort suffix e.g. antigravity/gemini-4-neon-high -> antigravity/gemini-4-neon
  const withoutSuffix = clean.replace(/-(?:minimal|low|medium|high|xhigh)$/i, '');
  if (withoutSuffix !== clean && MODEL_CAPABILITIES[withoutSuffix]) {
    return MODEL_CAPABILITIES[withoutSuffix];
  }
  // Check codex/ alias e.g. gpt-6-luna -> codex/gpt-6-luna
  if (!clean.includes('/') && MODEL_CAPABILITIES[`codex/${clean}`]) {
    return MODEL_CAPABILITIES[`codex/${clean}`];
  }
  // Infer unknown opencode/*-free or deepseek* gracefully
  if (/^opencode\//i.test(clean)) {
    return cap({
      id: clean,
      pool: 'opencode_free',
      transport: 'dsh_acp',
      efforts: [],
      vision: /vl|vision/i.test(clean),
      streaming: false,
      isPaidFallback: false,
      acpFullTools: true,
      contextWindow: 128000,
      ttftMs: 5500,
    });
  }
  if (/(?:^|\/)deepseek/i.test(clean)) {
    return cap({
      id: clean,
      pool: 'deepseek_paid',
      transport: 'gateway',
      efforts: [],
      vision: false,
      streaming: true,
      isPaidFallback: true,
      acpFullTools: false,
      contextWindow: 128000,
      ttftMs: 2000,
    });
  }
  if (/^codex\/|^(?:openai\/)?gpt-[56]/i.test(clean)) {
    return cap({
      id: clean,
      pool: 'codex',
      transport: 'gateway',
      efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      vision: true,
      streaming: true,
      isPaidFallback: false,
      acpFullTools: false,
      contextWindow: 256000,
      ttftMs: 1000,
    });
  }
  if (/claude/i.test(clean)) {
    return cap({
      id: clean,
      pool: 'antigravity_claude',
      transport: 'gateway',
      efforts: ['low', 'medium', 'high'],
      vision: true,
      streaming: true,
      isPaidFallback: false,
      acpFullTools: true,
      contextWindow: 200000,
      ttftMs: 2500,
    });
  }
  if (/gemini/i.test(clean)) {
    return cap({
      id: clean,
      pool: 'antigravity_gemini',
      transport: 'gateway',
      efforts: ['low', 'medium', 'high'],
      vision: true,
      streaming: true,
      isPaidFallback: false,
      acpFullTools: true,
      contextWindow: 1000000,
      ttftMs: 4000,
    });
  }
  return null;
}

export function isAcpFullToolModel(modelId = '') {
  const capInfo = getModelCapability(modelId);
  return Boolean(capInfo?.acpFullTools);
}

export function parseInlineRoutingDirective(text = '') {
  const raw = String(text ?? '');
  const m = raw.match(INLINE_DIRECTIVE_RE);
  if (!m) {
    return { directive: '', strippedText: raw };
  }
  return {
    directive: String(m[1] || '').toLowerCase(),
    strippedText: String(m[2] ?? '').trim(),
  };
}

// Natural escalation intent patterns (compositional, not a single hardcoded phrase)
const DOMAIN_MODEL_COMPOUND_RE =
  /(?:数据|业务|领域|对象|物理|3d|三维|数学|概率|统计|神经网络|机器学习|深度学习|商业|表|视图|盒|事件|并发|内存|权限|语言|基础|多模态|训练|微调|部署|评估|开源)模型/gi;

const NATURAL_UPGRADE_L5_ZH_RE =
  /(?:换|切换|切|改用|改|用|使用|上|升|升级|升档|提档|调用|挑|选|启用|开启|直接上|直接用|帮我换|帮我用|给我换|给我上|麻烦换|麻烦用)[^，,。；;！？?!\n]{0,12}(?:最强|最好|最顶级|顶级|最高级|最高阶|旗舰|满血|顶配|终极|极限|最厉害|最聪明|最牛|最专业|\bL5\b)(?:的|一点|一些|个|款|那个|那款|级别|档位)?(?:模型|大脑|引擎|主力|档位|档|AI)/i;

const NATURAL_UPGRADE_L5_NOUN_FIRST_ZH_RE =
  /(?:模型|档位)[^，,。；;！？?!\n]{0,4}(?:换|切|升|升级|调|提)(?:成|到|为|一下|个)?[^，,。；;！？?!\n]{0,8}(?:最强|最好|最顶级|顶级|最高级|最高阶|旗舰|满血|顶配|终极|极限|\bL5\b)/i;

const NATURAL_UPGRADE_L5_EN_RE =
  /\b(?:use|switch(?:\s+to)?|upgrade(?:\s+to)?|escalate(?:\s+to)?|try|run\s+with|hand\s*(?:off|over)\s+to)\s+(?:the\s+|a\s+|an\s+|your\s+)?(?:best|strongest|top[- ]?tier|most\s+capable|highest[- ]?tier|flagship|ultimate|max(?:imum)?)\s+(?:model|llm|engine|tier|ai)\b/i;

const NATURAL_UPGRADE_L4_ZH_RE =
  /(?:换|切换|切|改用|改|用|使用|上|升|升级|升档|提档|调用|挑|选|启用|开启|直接上|直接用|帮我换|帮我用|给我换|给我上|麻烦换|麻烦用)[^，,。；;！？?!\n]{0,12}(?:更强|强一点|强一些|强点|更高级|高级|高阶|更高阶|更高|更好|更聪明|更厉害|更专业|厉害一点|厉害些|聪明一点|聪明些|靠谱一点|重型|大一点|高配|深度推理|深度思考|\bL4\b)(?:的|一点|一些|个|款|级别|档位)?(?:模型|大脑|引擎|主力|档位|档|AI)/i;

const NATURAL_UPGRADE_L4_NOUN_FIRST_ZH_RE =
  /(?:模型|档位)[^，,。；;！？?!\n]{0,4}(?:换|切|升|升级|调|提)(?:成|到|为|一下|个)?[^，,。；;！？?!\n]{0,8}(?:更强|强一点|强一些|更高级|高级|高阶|更高|更好|更聪明|更厉害|高配|\bL4\b)/i;

const NATURAL_UPGRADE_DISSATISFIED_ZH_RE =
  /(?:这个|当前|现在这个|你这个)?模型(?:太弱|不够强|不太行|回答太浅|太浅了|能力不够|搞不定)[^。\n]{0,18}(?:换|切|升|用|来个)/i;

const NATURAL_UPGRADE_ACTION_MODEL_ZH_RE =
  /(?:给?(?:我|本轮)?(?:升级|升档|提档))(?:一下|个)?(?:当前)?(?:对话|回复|思考|推理)?(?:的)?(?:模型|档位)/i;

const NATURAL_UPGRADE_L4_EN_RE =
  /\b(?:use|switch(?:\s+to)?|upgrade(?:\s+to)?|escalate(?:\s+to)?|try|run\s+with|hand\s*(?:off|over)\s+to)\s+(?:a\s+|the\s+|an\s+|your\s+)?(?:stronger|better|smarter|higher[- ]?tier|more\s+(?:capable|powerful|advanced)|advanced|deeper|heavyweight)\s+(?:model|llm|engine|tier|ai)\b/i;

const NATURAL_ESCALATE_VERB_EN_RE =
  /\b(?:escalate|upgrade)\s+(?:this\s+)?(?:to\s+(?:a\s+|the\s+)?)?(?:stronger\s+|higher\s+|better\s+|best\s+|top\s+|advanced\s+)?model\b/i;

const NATURAL_DEEP_REASONING_ZH_RE =
  /(?:深度(?:分析|思考|推演|剖析|排查|审计|复核|调研|研判)|仔细(?:推演|分析|思考|想想|研究|排查|核查)|认真(?:想想|思考|分析|推演|评估)|架构级(?:权衡|设计|分析|评估)|全面(?:剖析|推演|权衡)|深入(?:剖析|推演|探讨)|系统性(?:分析|剖析|评估)|多维度(?:对比|权衡|分析)|严格(?:推导|论证|证明))/i;

const NATURAL_DEEP_REASONING_EN_RE =
  /\b(?:deep(?:ly)?\s+(?:analyze|analysis|think|thinking|reasoning|dive|audit)|think\s+(?:deeply|carefully|hard|thoroughly)|careful(?:ly)?\s+(?:reason|analyze|evaluate)|architectural\s+trade-?offs?|rigorous(?:ly)?\s+(?:analyze|prove|derive))\b/i;

export function detectNaturalEscalationIntent(text = '') {
  const raw = String(text ?? '');
  const parsed = parseInlineRoutingDirective(raw);
  const directive = parsed.directive;
  if (directive === 'max') {
    return {
      isExplicitUpgradeRequest: true,
      isDeepReasoningCue: true,
      targetTier: 'L5',
      directive: 'max',
      matchedCues: ['directive:/max'],
      reason: '显式指令 /max 要求使用最高阶模型',
    };
  }
  if (directive === 'deep') {
    return {
      isExplicitUpgradeRequest: true,
      isDeepReasoningCue: true,
      targetTier: 'L4',
      directive: 'deep',
      matchedCues: ['directive:/deep'],
      reason: '显式指令 /deep 要求使用高阶深度模型',
    };
  }
  if (directive === 'fast' || directive === 'free') {
    return {
      isExplicitUpgradeRequest: false,
      isDeepReasoningCue: false,
      targetTier: '',
      directive,
      matchedCues: [],
      reason: '',
    };
  }

  const stripped = parsed.strippedText.replace(LEADING_MENTIONS_RE, '').trim();
  if (!stripped) {
    return {
      isExplicitUpgradeRequest: false,
      isDeepReasoningCue: false,
      targetTier: '',
      directive: '',
      matchedCues: [],
      reason: '',
    };
  }

  // Strip fenced code blocks and domain compound nouns ("数据模型", "深度学习模型" etc.) to avoid false positives
  const proseOnly = stripped.replace(CODE_FENCE_RE, ' ');
  const modelIntentText = proseOnly.replace(DOMAIN_MODEL_COMPOUND_RE, ' ');

  const matchedCues = [];
  let isExplicitUpgradeRequest = false;
  let targetTier = '';

  if (
    NATURAL_UPGRADE_L5_ZH_RE.test(modelIntentText) ||
    NATURAL_UPGRADE_L5_NOUN_FIRST_ZH_RE.test(modelIntentText) ||
    NATURAL_UPGRADE_L5_EN_RE.test(modelIntentText)
  ) {
    isExplicitUpgradeRequest = true;
    targetTier = 'L5';
    matchedCues.push('explicit_upgrade:L5');
  } else if (
    NATURAL_UPGRADE_L4_ZH_RE.test(modelIntentText) ||
    NATURAL_UPGRADE_L4_NOUN_FIRST_ZH_RE.test(modelIntentText) ||
    NATURAL_UPGRADE_DISSATISFIED_ZH_RE.test(modelIntentText) ||
    NATURAL_UPGRADE_ACTION_MODEL_ZH_RE.test(modelIntentText) ||
    NATURAL_UPGRADE_L4_EN_RE.test(modelIntentText) ||
    NATURAL_ESCALATE_VERB_EN_RE.test(modelIntentText)
  ) {
    isExplicitUpgradeRequest = true;
    targetTier = /\b(?:best|strongest|top|max)\b|最强|最好|顶级/i.test(modelIntentText) ? 'L5' : 'L4';
    matchedCues.push(`explicit_upgrade:${targetTier}`);
  }

  const isDeepReasoningCue =
    NATURAL_DEEP_REASONING_ZH_RE.test(proseOnly) || NATURAL_DEEP_REASONING_EN_RE.test(proseOnly);
  if (isDeepReasoningCue) {
    matchedCues.push('deep_reasoning_cue');
    if (!targetTier) targetTier = 'L4';
  }

  const reason = isExplicitUpgradeRequest
    ? targetTier === 'L5'
      ? '用户自然语言明确要求切换至最高阶模型作答'
      : '用户自然语言明确要求使用更强/高阶模型作答'
    : isDeepReasoningCue
      ? '检测到深度推理/架构权衡诉求'
      : '';

  return {
    isExplicitUpgradeRequest,
    isDeepReasoningCue,
    targetTier,
    directive: '',
    matchedCues,
    reason,
  };
}

const CANONICAL_MODEL_TIER_RANKS = Object.freeze({
  'opencode/deepseek-v4.1-flash-free': 0,
  'opencode/mimo-v2.6-flash-free': 0,
  'opencode/hy4-flash-free': 0,
  'opencode/nemotron-3.5-lightning-free': 0,
  'opencode/flint-40b-free': 1,
  'opencode/nemotron-3.5-super-vl-free': 1,
  'opencode/seaglass-alpha-free': 1,
  'opencode/tidepool-alpha-free': 1,
  'opencode/tinsel-alpha-free': 1,
  'opencode/iceman-free': 1,
  'antigravity/gemini-4-hydrogen': 1,
  'deepseek-flash': 1,
  'codex/gpt-5.6-luna': 2,
  'antigravity/claude-sonnet-5-5': 3,
  'codex/gpt-6-luna': 4,
  'antigravity/gemini-4-neon': 4,
  'deepseek-v4-pro': 4,
  'antigravity/claude-opus-5-5': 5,
  'antigravity/gemini-4-carbon': 5,
});

export function getModelTierRank(modelId = '') {
  const clean = String(modelId || '').trim().toLowerCase();
  if (!clean) return 0;
  const withoutSuffix = clean.replace(/-(?:minimal|low|medium|high|xhigh)$/i, '');
  if (CANONICAL_MODEL_TIER_RANKS[clean] !== undefined) return CANONICAL_MODEL_TIER_RANKS[clean];
  if (CANONICAL_MODEL_TIER_RANKS[withoutSuffix] !== undefined) return CANONICAL_MODEL_TIER_RANKS[withoutSuffix];
  if (!withoutSuffix.includes('/') && CANONICAL_MODEL_TIER_RANKS[`codex/${withoutSuffix}`] !== undefined) {
    return CANONICAL_MODEL_TIER_RANKS[`codex/${withoutSuffix}`];
  }

  if (/^opencode\//i.test(withoutSuffix)) {
    return /(?:flash|lightning|mini|lite|nano)/i.test(withoutSuffix) ? 0 : 1;
  }
  if (/(?:opus|carbon|ultra|\bmax\b)/i.test(withoutSuffix)) return 5;
  if (/(?:6-luna|neon|\bpro\b|o3|o4)/i.test(withoutSuffix)) return 4;
  if (/sonnet/i.test(withoutSuffix)) return 3;
  if (/(?:5\.6-luna|deepseek-chat)/i.test(withoutSuffix)) return 2;
  if (/(?:hydrogen|flash|mini|haiku|nano|lite|free)/i.test(withoutSuffix)) return 1;
  return 2;
}

export function resolveEscalationTarget({
  fromModel = '',
  fromTier = '',
  targetTier = 'L4',
  roleId = '',
  preset = DEFAULT_ROUTING_PRESET,
  quotaSummary = null,
  availableGatewayIds = null,
  availableDshIds = null,
  disabledIds = [],
  circuitBreaker = defaultCircuitBreaker,
  liveReady = true,
  gatewayAvailable = true,
  hasImages = false,
  nowMs = Date.now(),
} = {}) {
  const cleanFromModel = String(fromModel || '').trim();
  const cleanFromBase = cleanFromModel.replace(/-(?:minimal|low|medium|high|xhigh)$/i, '');
  const fromRank = cleanFromModel
    ? getModelTierRank(cleanFromModel)
    : TIER_META[String(fromTier || '').toUpperCase()]?.index ?? 0;

  const rawTargetTier = String(targetTier || 'L4').trim().toUpperCase();
  const wantL5 = rawTargetTier === 'L5' || rawTargetTier === 'MAX' || fromRank >= 4;
  const desiredTier = wantL5 ? 'L5' : 'L4';

  const disabledSet = disabledIds instanceof Set
    ? disabledIds
    : new Set((Array.isArray(disabledIds) ? disabledIds : []).map((x) => String(x || '').trim()));
  const gwSet = toIdSet(availableGatewayIds);
  const dshSet = toIdSet(availableDshIds);
  const unrestrictedCatalog = gwSet === null && dshSet === null;

  const pools = evaluatePoolStates({
    quotaSummary,
    availableGatewayIds: gwSet,
    availableDshIds: dshSet,
    disabledIds: disabledSet,
    circuitBreaker,
    liveReady,
    gatewayAvailable,
    nowMs,
  });

  // Ordered escalation blueprint favoring top-tier streaming models; deepseek_paid strictly last resort
  const baseBlueprint = wantL5
    ? [
        'antigravity/claude-opus-5-5',
        'antigravity/gemini-4-carbon',
        'codex/gpt-6-luna',
        'antigravity/gemini-4-neon',
        'antigravity/claude-sonnet-5-5',
        'deepseek-v4-pro',
      ]
    : [
        'antigravity/claude-opus-5-5',
        'codex/gpt-6-luna',
        'antigravity/gemini-4-neon',
        'antigravity/gemini-4-carbon',
        'antigravity/claude-sonnet-5-5',
        'deepseek-v4-pro',
      ];

  // Also allow any unlisted higher-rank gateway models in catalog
  const extraIds = [];
  if (gatewayAvailable && gwSet) {
    for (const id of gwSet) {
      if (!baseBlueprint.includes(id) && getModelTierRank(id) > fromRank) {
        extraIds.push(id);
      }
    }
  }
  const rawIds = [...new Set([...baseBlueprint, ...extraIds])];

  const nonPaid = [];
  const paid = [];

  for (let idx = 0; idx < rawIds.length; idx++) {
    const candId = rawIds[idx];
    if (!candId || disabledSet.has(candId)) continue;
    const candBase = candId.replace(/-(?:minimal|low|medium|high|xhigh)$/i, '');
    if (candId === cleanFromModel || (cleanFromBase && candBase === cleanFromBase)) continue;

    const candRank = getModelTierRank(candId);
    // Strict upward-only invariant (只升不降)
    if (candRank <= fromRank) continue;

    const cb = circuitBreaker?.isCoolingDown ? circuitBreaker.isCoolingDown(candId, nowMs) : { cooling: false };
    if (cb.cooling) continue;

    const capInfo = getModelCapability(candId);
    if (hasImages && capInfo && capInfo.vision === false) continue;

    const poolId = capInfo?.pool || 'codex';
    const poolInfo = pools[poolId];
    if (poolInfo && (poolInfo.state === 'UNAVAILABLE' || poolInfo.state === 'EXHAUSTED')) continue;

    let transport = '';
    if (unrestrictedCatalog) {
      if (poolId === 'opencode_free') {
        if (!liveReady) continue;
        transport = 'dsh_acp';
      } else if (gatewayAvailable) {
        transport = 'gateway';
      } else if (liveReady) {
        transport = 'dsh_acp';
      } else {
        continue;
      }
    } else {
      const inGw = Boolean(gatewayAvailable && gwSet && gwSet.has(candId));
      const inDsh = Boolean(liveReady && dshSet && dshSet.has(candId));
      if (inGw) transport = 'gateway';
      else if (inDsh) transport = 'dsh_acp';
      else continue;
    }

    const poolState = poolInfo?.state || 'NORMAL';
    const stateWeight =
      poolState === 'NORMAL'
        ? 0
        : poolState === 'CONSERVE'
          ? hasImages && poolId === 'antigravity_gemini'
            ? 0
            : 1
          : 2;
    const transportWeight = gatewayAvailable && transport === 'gateway' ? 0 : 1;
    const acpFullToolsWeight = transport === 'dsh_acp' && !capInfo?.acpFullTools ? 1 : 0;
    const tierMatchWeight = wantL5 ? (candRank >= 5 ? 0 : 1) : candRank >= 4 ? 0 : 1;

    const item = {
      model: candId,
      rank: candRank,
      transport,
      pool: poolId,
      poolLabel: POOL_META[poolId]?.label || poolId,
      poolState,
      isPaidFallback: Boolean(capInfo?.isPaidFallback),
      acpFullTools: Boolean(capInfo?.acpFullTools),
      stateWeight,
      transportWeight,
      acpFullToolsWeight,
      tierMatchWeight,
      orderIdx: idx,
    };

    if (item.isPaidFallback) paid.push(item);
    else nonPaid.push(item);
  }

  const cmp = (a, b) =>
    a.transportWeight - b.transportWeight ||
    a.acpFullToolsWeight - b.acpFullToolsWeight ||
    a.stateWeight - b.stateWeight ||
    a.tierMatchWeight - b.tierMatchWeight ||
    b.rank - a.rank ||
    a.orderIdx - b.orderIdx;

  nonPaid.sort(cmp);
  paid.sort(cmp);

  const chosen = nonPaid[0] || paid[0] || null;
  if (!chosen) {
    return {
      canEscalate: false,
      model: '',
      effort: '',
      tier: '',
      tierLabel: '',
      pool: '',
      poolLabel: '',
      transport: '',
      isPaidFallback: false,
      fromRank,
      toRank: fromRank,
      reason: fromRank >= 5 ? '当前已是最高阶模型，无需升级' : '当前无更高阶可用模型',
    };
  }

  const resolvedTier = chosen.rank >= 5 ? 'L5' : chosen.rank >= 4 ? 'L4' : 'L3';
  const rawEffort = wantL5 || resolvedTier === 'L5' ? 'xhigh' : 'high';
  const chosenCap = getModelCapability(chosen.model);
  const effort = chosenCap ? clampEffortToModel(rawEffort, chosen.model) : rawEffort;

  return {
    canEscalate: true,
    model: chosen.model,
    effort,
    tier: resolvedTier,
    tierLabel: TIER_META[resolvedTier]?.label || '深度架构',
    pool: chosen.pool,
    poolLabel: chosen.poolLabel,
    transport: chosen.transport,
    isPaidFallback: chosen.isPaidFallback,
    fromRank,
    toRank: chosen.rank,
    reason: `${cleanFromModel || fromTier || '当前模型'} → 升级至 ${chosen.model} (${resolvedTier}${effort ? ` · ${effort}` : ''})`,
  };
}

function tierFromScore(score) {
  if (score <= 14) return TIER_META.L0;
  if (score <= 29) return TIER_META.L1;
  if (score <= 47) return TIER_META.L2;
  if (score <= 66) return TIER_META.L3;
  if (score <= 83) return TIER_META.L4;
  return TIER_META.L5;
}

function resolvePrevTierIndex(previousTurnMeta) {
  if (!previousTurnMeta || typeof previousTurnMeta !== 'object') return -1;
  const raw = String(previousTurnMeta.tier || previousTurnMeta.routingTier || '').trim().toUpperCase();
  if (TIER_META[raw]) return TIER_META[raw].index;
  const legacy = String(previousTurnMeta.legacyTier || previousTurnMeta.tier || '').trim().toLowerCase();
  if (legacy === 'deep') return 4;
  if (legacy === 'balanced') return 2;
  if (legacy === 'fast') return 0;
  return -1;
}

function resolveTierLabel(tierId, intent) {
  if (intent === 'hub_query') return '本机直查';
  if (tierId === 'L3') {
    if (intent === 'debug_ops') return '中重度排错';
    if (intent === 'writing_vision') return '长文/视觉分析';
    if (intent === 'office_doc') return '事务/助理';
    if (intent === 'research') return '深度调研';
    return '前端UI/编码';
  }
  return TIER_META[tierId]?.label || '常规分析';
}

export function scorePromptComplexity({
  text = '',
  roleId = '',
  historyTokens = 0,
  hasImages = false,
  hasTextAttachments = false,
  previousTurnMeta = null,
  taskType = '',
  directive: explicitDirective = '',
} = {}) {
  const parsed = parseInlineRoutingDirective(text);
  const directive = String(explicitDirective || parsed.directive || '').toLowerCase();
  const strippedText = parsed.strippedText;
  const clean = strippedText.replace(LEADING_MENTIONS_RE, '').trim();
  const len = clean.length;

  // Background system tasks always map to background_aux / L0
  if (taskType === 'background' || taskType === 'background_aux') {
    return {
      score: 5,
      tier: 'L0',
      tierIndex: 0,
      tierLabel: '后台任务',
      legacyTier: 'fast',
      intent: 'background_aux',
      intentLabel: INTENT_META.background_aux.label,
      dimensions: { D1: 0, D2: 0, D3: 0, D4: 0, D5: 0, D6: 0, D7: 0, D8: 0, D9: 0, D10: 0, D11: 0, D12: 0 },
      stickyFrom: '',
      stickyPool: '',
      directive,
      strippedText,
    };
  }

  // D1: Text length & information density (0..+30)
  let d1 = 0;
  if (len >= 1200) d1 = 30;
  else if (len >= 400) d1 = 22;
  else if (len >= 120) d1 = 14;
  else if (len >= 25) {
    d1 = 6;
    // Compact high-density Chinese specification with >=3 enumerated clauses (e.g. "支持A、B、C、D")
    const enumMarks = (clean.match(/[、；;]/g) || []).length;
    if (len >= 32 && enumMarks >= 2) {
      d1 = 10;
    }
  }

  // D2: Code / structured snippets (0 / +15 / +22)
  const fenceMatches = clean.match(CODE_FENCE_RE) || [];
  const hasStructured = STRUCTURED_SNIPPET_RE.test(clean);
  let d2 = 0;
  if (fenceMatches.length >= 2 || (fenceMatches.length >= 1 && hasStructured)) {
    d2 = 22;
  } else if (fenceMatches.length === 1 || hasStructured) {
    d2 = 15;
  }

  // D3: Coding & frontend UI generation intent (+24)
  const d3 = D3_CODING_UI_RE.test(clean) ? 24 : 0;

  // D4: Debug & root cause analysis intent (+24)
  const d4 = D4_DEBUG_OPS_RE.test(clean) ? 24 : 0;

  // D5: Architecture & deep reasoning intent (+32)
  const d5 = D5_ARCHITECTURE_RE.test(clean) ? 32 : 0;

  // D6: Multi-constraint & step-by-step requirements (+14)
  const questionMarks = (clean.match(/[?？]/g) || []).length;
  const d6 =
    D6_NUMBERED_LIST_RE.test(clean) ||
    questionMarks >= 2 ||
    D6_MULTI_CUE_RE.test(clean) ||
    D6_SUPPORT_ENUM_RE.test(clean) ||
    D6_MULTI_QUESTION_RE.test(clean)
      ? 14
      : 0;

  // D7: Explicit deep modifiers (+16)
  const d7 = D7_DEEP_MODIFIER_RE.test(clean) ? 16 : 0;

  // D8: Explicit fast/brief modifiers (-18)
  const d8 = D8_FAST_MODIFIER_RE.test(clean) ? -18 : 0;

  // D9: Multi-turn context tokens (0..+24)
  const histTok = Math.max(0, Number(historyTokens) || 0);
  let d9 = 0;
  if (histTok > 60000) d9 = 24;
  else if (histTok > 24000) d9 = 16;
  else if (histTok > 8000) d9 = 8;

  // D10: Attachment complexity (0..+20)
  let d10 = 0;
  if (hasTextAttachments) d10 = 20;
  else if (hasImages) d10 = 14;

  // D11: Role base bias (0..+6)
  const normRole = String(roleId || '').trim().toLowerCase();
  const isTechRole = normRole === 'developer' || normRole === 'architect' || normRole === 'reviewer';
  const d11 = isTechRole && (d2 > 0 || d3 > 0 || d4 > 0 || d5 > 0) ? 6 : 0;

  // D12: Simple task negative anchor (-25)
  const isSimpleAnchor =
    d2 === 0 &&
    d3 === 0 &&
    d4 === 0 &&
    d5 === 0 &&
    d10 === 0 &&
    len <= 60 &&
    (len === 0 ||
      D12_GREETING_RE.test(clean) ||
      D12_ARITHMETIC_RE.test(clean) ||
      (D12_TRANSLATE_RE.test(clean) && len <= 50) ||
      D12_DEFINE_RE.test(clean));
  const d12 = isSimpleAnchor ? -25 : 0;

  const rawScore = d1 + d2 + d3 + d4 + d5 + d6 + d7 + d8 + d9 + d10 + d11 + d12;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  // Intent classification
  let intent = 'chat_quick';
  if (d5 > 0) intent = 'architecture';
  else if (d4 > 0) intent = 'debug_ops';
  else if (d3 > 0 || d2 > 0) intent = 'coding_ui';
  else if (hasImages || hasTextAttachments || (WRITING_VISION_RE.test(clean) && !isSimpleAnchor)) {
    intent = 'writing_vision';
  }

  let tierObj = tierFromScore(score);
  let tierIndex = tierObj.index;
  let stickyFrom = '';
  let stickyPool = '';

  // Multi-turn hysteresis: keep short follow-up from L3+ at >= prevTier - 1
  const prevTierIndex = resolvePrevTierIndex(previousTurnMeta);
  if (
    prevTierIndex >= 3 &&
    len > 0 &&
    len < 60 &&
    directive !== 'fast' &&
    directive !== 'free' &&
    HYSTERESIS_FOLLOWUP_RE.test(clean) &&
    !HYSTERESIS_RESET_RE.test(clean)
  ) {
    const floorIndex = Math.max(0, prevTierIndex - 1);
    stickyFrom = TIER_ORDER[prevTierIndex];
    stickyPool = String(previousTurnMeta?.pool || '').trim();
    if (tierIndex < floorIndex) {
      tierIndex = floorIndex;
      tierObj = TIER_META[TIER_ORDER[tierIndex]];
    }
    if (intent === 'chat_quick' && previousTurnMeta?.intent && INTENT_META[previousTurnMeta.intent]) {
      intent = previousTurnMeta.intent;
    }
  }

  return {
    score,
    tier: tierObj.id,
    tierIndex,
    tierLabel: resolveTierLabel(tierObj.id, intent),
    legacyTier: tierObj.legacyTier,
    intent,
    intentLabel: INTENT_META[intent]?.label || '常规',
    dimensions: { D1: d1, D2: d2, D3: d3, D4: d4, D5: d5, D6: d6, D7: d7, D8: d8, D9: d9, D10: d10, D11: d11, D12: d12 },
    stickyFrom,
    stickyPool,
    directive,
    strippedText,
  };
}

export function clampEffortToModel(effort = '', modelId = '') {
  const cleanEffort = String(effort || '').trim().toLowerCase();
  if (!modelId) return cleanEffort;
  const capInfo = getModelCapability(modelId);
  if (!capInfo) return cleanEffort;
  const supported = Array.isArray(capInfo.efforts) ? capInfo.efforts : [];
  if (supported.length === 0) return '';
  if (supported.includes(cleanEffort)) return cleanEffort;

  const targetIdx = EFFORT_LADDER.indexOf(cleanEffort);
  if (targetIdx < 0) {
    return supported.includes('medium') ? 'medium' : supported[0];
  }

  // First try walking down (so xhigh -> high, minimal -> none)
  for (let i = targetIdx - 1; i >= 0; i--) {
    if (supported.includes(EFFORT_LADDER[i])) return EFFORT_LADDER[i];
  }
  // Otherwise walk up (so none/minimal -> low on models whose minimum is low)
  for (let i = targetIdx + 1; i < EFFORT_LADDER.length; i++) {
    if (supported.includes(EFFORT_LADDER[i])) return EFFORT_LADDER[i];
  }
  return supported[0];
}

export function computeReasoningEffort({
  tier = 'L2',
  intent = 'chat_quick',
  text = '',
  directive = '',
  poolState = 'NORMAL',
  modelId = '',
  roleThoughtLevel = '',
} = {}) {
  const pinnedRaw = String(roleThoughtLevel || '').trim().toLowerCase();
  if (pinnedRaw && pinnedRaw !== 'auto' && EFFORT_LADDER.includes(pinnedRaw)) {
    return modelId ? clampEffortToModel(pinnedRaw, modelId) : pinnedRaw;
  }

  const normTier = String(tier || 'L2').toUpperCase();
  const normDir = String(directive || '').trim().toLowerCase();
  const cleanText = String(text || '');

  // BaseEffort(L0..L5)
  let baseEffort = 'medium';
  if (normTier === 'L0') baseEffort = 'none';
  else if (normTier === 'L1') baseEffort = 'low';
  else if (normTier === 'L2') baseEffort = intent === 'coding_ui' || intent === 'debug_ops' ? 'medium' : 'low';
  else if (normTier === 'L3') baseEffort = 'medium';
  else if (normTier === 'L4') baseEffort = 'high';
  else if (normTier === 'L5') baseEffort = 'xhigh';

  let idx = ADJUST_LADDER.indexOf(baseEffort);
  if (idx < 0) idx = 2; // medium

  // Prompt & directive modifiers
  if (normDir === 'max') {
    idx = ADJUST_LADDER.indexOf('xhigh');
  } else if (normDir === 'deep') {
    idx = Math.max(idx, ADJUST_LADDER.indexOf('high'));
    if (EFFORT_BOOST_RE.test(cleanText)) {
      idx = Math.min(ADJUST_LADDER.length - 1, idx + 1);
    }
  } else if (normDir === 'fast') {
    idx = Math.min(idx, ADJUST_LADDER.indexOf('low'));
    if (normTier === 'L0') idx = ADJUST_LADDER.indexOf('none');
  } else {
    const hasBoost = EFFORT_BOOST_RE.test(cleanText);
    const hasReduce = EFFORT_REDUCE_RE.test(cleanText);
    if (hasBoost && !hasReduce) {
      idx = Math.min(ADJUST_LADDER.length - 1, idx + 1);
    } else if (hasReduce && !hasBoost) {
      idx = Math.max(0, idx - 1);
    }
  }

  // Waterline conservation cap: CONSERVE/CRITICAL cap at medium for L0..L3
  const normPoolState = String(poolState || 'NORMAL').toUpperCase();
  const tierIdx = TIER_META[normTier]?.index ?? 2;
  if ((normPoolState === 'CONSERVE' || normPoolState === 'CRITICAL') && tierIdx <= 3) {
    idx = Math.min(idx, ADJUST_LADDER.indexOf('medium'));
  }

  const desired = ADJUST_LADDER[idx];
  return modelId ? clampEffortToModel(desired, modelId) : desired;
}

export function createCircuitBreaker() {
  const stateMap = new Map();

  function recordFailure(modelId, { statusCode = 0, reason = '', nowMs = Date.now() } = {}) {
    const id = String(modelId || '').trim();
    if (!id) return null;
    const prev = stateMap.get(id) || { failCount: 0, cooldownUntil: 0, lastStatusCode: 0, lastReason: '' };
    const code = Number(statusCode) || 0;
    const reasonStr = String(reason || '').trim();
    const isQuotaOr429 =
      code === 429 || /(?:429|quota|rate.?limit|too many requests|exhausted|余额不足|限流)/i.test(reasonStr);
    const isExecutorUnavailable =
      /(?:executor.?unavailable|执行器.*不可用)/i.test(reasonStr);
    const failCount = prev.failCount + 1;
    let cooldownUntil = prev.cooldownUntil;
    if (isQuotaOr429) {
      cooldownUntil = Math.max(cooldownUntil, nowMs + 180_000);
    } else if (isExecutorUnavailable) {
      cooldownUntil = Math.max(cooldownUntil, nowMs + 120_000);
    } else if (failCount >= 2) {
      cooldownUntil = Math.max(cooldownUntil, nowMs + 90_000);
    }
    const next = {
      failCount,
      cooldownUntil,
      lastStatusCode: code,
      lastReason: reasonStr || (isQuotaOr429 ? 'HTTP 429 / Quota' : `HTTP ${code || 'error'}`),
      updatedAt: nowMs,
    };
    stateMap.set(id, next);
    return { ...next };
  }

  function recordSuccess(modelId) {
    const id = String(modelId || '').trim();
    if (!id) return;
    stateMap.delete(id);
  }

  function isCoolingDown(modelId, nowMs = Date.now()) {
    const id = String(modelId || '').trim();
    if (!id) return { cooling: false, remainingSec: 0, reason: '', failCount: 0 };
    const entry = stateMap.get(id);
    if (!entry) return { cooling: false, remainingSec: 0, reason: '', failCount: 0 };
    if (entry.cooldownUntil > nowMs) {
      return {
        cooling: true,
        remainingSec: Math.max(1, Math.ceil((entry.cooldownUntil - nowMs) / 1000)),
        reason: entry.lastReason || '',
        failCount: entry.failCount,
      };
    }
    if (entry.cooldownUntil > 0 && entry.cooldownUntil <= nowMs) {
      stateMap.delete(id);
      return { cooling: false, remainingSec: 0, reason: '', failCount: 0 };
    }
    return { cooling: false, remainingSec: 0, reason: entry.lastReason || '', failCount: entry.failCount };
  }

  function getSnapshot(nowMs = Date.now()) {
    const out = {};
    for (const [id] of stateMap) {
      const status = isCoolingDown(id, nowMs);
      if (status.cooling || status.failCount > 0) {
        out[id] = status;
      }
    }
    return out;
  }

  function reset() {
    stateMap.clear();
  }

  return { recordFailure, recordSuccess, isCoolingDown, getSnapshot, reset };
}

export const defaultCircuitBreaker = createCircuitBreaker();

function toPctNumber(win) {
  if (win === null || win === undefined) return null;
  if (typeof win === 'number' && Number.isFinite(win)) {
    return Math.round(Math.max(0, Math.min(100, win)) * 100) / 100;
  }
  if (typeof win !== 'object') return null;
  const raw =
    win.remaining_pct ??
    win.remainingPct ??
    win.remainingPercent ??
    (win.remaining_fraction !== undefined && win.remaining_fraction !== null
      ? Number(win.remaining_fraction) * 100
      : null);
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.max(0, Math.min(100, n)) * 100) / 100;
}

function parseGroupWindows(grp) {
  if (!grp || typeof grp !== 'object') return { fiveHourPct: null, weeklyPct: null };
  let fiveHourPct = toPctNumber(grp.fiveHour ?? grp.five_hour);
  let weeklyPct = toPctNumber(grp.weekly ?? grp.seven_day ?? grp.sevenDay);
  if ((fiveHourPct === null || weeklyPct === null) && Array.isArray(grp.buckets)) {
    for (const b of grp.buckets) {
      const w = String(b?.window || '').toLowerCase();
      if (fiveHourPct === null && (w === '5h' || w === 'five_hour')) fiveHourPct = toPctNumber(b);
      if (weeklyPct === null && (w === 'weekly' || w === '7d')) weeklyPct = toPctNumber(b);
    }
  }
  return { fiveHourPct, weeklyPct };
}

function waterlineFromPct(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return 'NORMAL';
  if (pct >= WATERLINE_THRESHOLDS.NORMAL) return 'NORMAL';
  if (pct >= WATERLINE_THRESHOLDS.CONSERVE) return 'CONSERVE';
  if (pct >= WATERLINE_THRESHOLDS.CRITICAL) return 'CRITICAL';
  return 'EXHAUSTED';
}

function minNonNull(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (nums.length === 0) return null;
  return Math.min(...nums);
}

function toIdSet(input) {
  if (input === null || input === undefined) return null;
  if (input instanceof Set) return input;
  if (Array.isArray(input)) {
    return new Set(input.map((x) => String(typeof x === 'object' ? x?.id || x?.modelName || '' : x || '').trim()).filter(Boolean));
  }
  return null;
}

export function evaluatePoolStates({
  quotaSummary = null,
  availableGatewayIds = null,
  availableDshIds = null,
  disabledIds = [],
  circuitBreaker = defaultCircuitBreaker,
  liveReady = true,
  gatewayAvailable = true,
  nowMs = Date.now(),
} = {}) {
  const disabledSet = disabledIds instanceof Set ? disabledIds : new Set((Array.isArray(disabledIds) ? disabledIds : []).map((x) => String(x || '').trim()));
  const gwSet = toIdSet(availableGatewayIds);
  const dshSet = toIdSet(availableDshIds);
  const unrestrictedCatalog = gwSet === null && dshSet === null;

  const isModelUsable = (modelId, capInfo) => {
    if (disabledSet.has(modelId)) return false;
    if (unrestrictedCatalog) {
      if (capInfo.pool === 'opencode_free' && !liveReady) return false;
      if (capInfo.pool !== 'opencode_free' && !gatewayAvailable && !liveReady) return false;
      return true;
    }
    const inGw = Boolean(gatewayAvailable && gwSet && gwSet.has(modelId));
    const inDsh = Boolean(liveReady && dshSet && dshSet.has(modelId));
    return inGw || inDsh;
  };

  // Collect available & healthy models per pool
  const poolModels = {
    opencode_free: { available: [], healthy: [], cooling: [] },
    codex: { available: [], healthy: [], cooling: [] },
    antigravity_gemini: { available: [], healthy: [], cooling: [] },
    antigravity_claude: { available: [], healthy: [], cooling: [] },
    deepseek_paid: { available: [], healthy: [], cooling: [] },
  };

  // Scan canonical models
  const seenModelIds = new Set();
  for (const [modelId, capInfo] of Object.entries(MODEL_CAPABILITIES)) {
    seenModelIds.add(modelId);
    if (!isModelUsable(modelId, capInfo)) continue;
    const bucket = poolModels[capInfo.pool];
    if (!bucket) continue;
    bucket.available.push(modelId);
    const cb = circuitBreaker?.isCoolingDown ? circuitBreaker.isCoolingDown(modelId, nowMs) : { cooling: false };
    if (cb.cooling) bucket.cooling.push({ id: modelId, remainingSec: cb.remainingSec, reason: cb.reason });
    else bucket.healthy.push(modelId);
  }

  // Also capture any extra non-disabled opencode/*-free models from dshSet
  if (liveReady && dshSet) {
    for (const id of dshSet) {
      if (seenModelIds.has(id) || disabledSet.has(id)) continue;
      if (/^opencode\/.*free/i.test(id)) {
        seenModelIds.add(id);
        poolModels.opencode_free.available.push(id);
        const cb = circuitBreaker?.isCoolingDown ? circuitBreaker.isCoolingDown(id, nowMs) : { cooling: false };
        if (cb.cooling) poolModels.opencode_free.cooling.push({ id, remainingSec: cb.remainingSec, reason: cb.reason });
        else poolModels.opencode_free.healthy.push(id);
      }
    }
  }

  // Parse quota summary (supports both raw host12 /v1/quota/summary and normalized Kuro Hub structures)
  const qs = quotaSummary && typeof quotaSummary === 'object' ? quotaSummary : {};

  // 1) Google / Antigravity Gemini & Claude
  const googleRoot = qs.google?.data || qs.google || qs.gemini || null;
  const googleGroups = Array.isArray(googleRoot?.groups) ? googleRoot.groups : [];
  const geminiGrp = googleGroups.find((g) => /gemini/i.test(String(g?.name || ''))) || null;
  const claudeGrp = googleGroups.find((g) => /claude/i.test(String(g?.name || ''))) || null;

  const geminiWin = geminiGrp
    ? parseGroupWindows(geminiGrp)
    : googleRoot
      ? parseGroupWindows(googleRoot)
      : { fiveHourPct: null, weeklyPct: null };
  const claudeWin = claudeGrp ? parseGroupWindows(claudeGrp) : { fiveHourPct: null, weeklyPct: null };

  const geminiRemain = minNonNull([geminiWin.fiveHourPct, geminiWin.weeklyPct]);
  const claudeRemain = minNonNull([claudeWin.fiveHourPct, claudeWin.weeklyPct]);

  // 2) Codex / GPT
  const gptRoot = qs.gpt?.data || qs.gpt || qs.codex || null;
  const gptWindows = Array.isArray(gptRoot?.windows) ? gptRoot.windows : [];
  const gptWindowPcts = gptWindows.map((w) => toPctNumber(w)).filter((n) => n !== null);
  const directGptPct = toPctNumber(gptRoot);
  const codexRemain = gptWindowPcts.length > 0 ? Math.min(...gptWindowPcts) : directGptPct;
  const codexCredits =
    gptRoot?.credits !== undefined && gptRoot?.credits !== null && Number.isFinite(Number(gptRoot.credits))
      ? Number(gptRoot.credits)
      : null;

  // 3) DeepSeek paid balance
  const dsRoot = qs.deepseek?.data || qs.deepseek || null;
  const dsBalances = Array.isArray(dsRoot?.balanceInfos)
    ? dsRoot.balanceInfos
    : Array.isArray(dsRoot?.balances)
      ? dsRoot.balances
      : [];
  let dsBalanceText = '';
  let dsHasPositiveBalance = true;
  if (dsRoot) {
    if (dsRoot.status === 'unconfigured' || dsRoot.isAvailable === false || dsRoot.available === false) {
      dsHasPositiveBalance = false;
    }
    if (dsBalances.length > 0) {
      const first = dsBalances[0];
      const val = Number(first.totalBalance ?? first.total_balance ?? 0);
      const cur = String(first.currency || 'CNY').toUpperCase();
      dsBalanceText = `${cur === 'CNY' ? '¥' : `${cur} `}${Number.isFinite(val) ? val.toFixed(2) : '0.00'}`;
      if (Number.isFinite(val) && val <= 0) dsHasPositiveBalance = false;
    }
  }

  const buildPoolEntry = (poolId, extra = {}) => {
    const meta = POOL_META[poolId];
    const bucket = poolModels[poolId];
    let state = extra.baseState || 'NORMAL';
    let reason = extra.reason || '';

    if (bucket.available.length === 0) {
      state = 'UNAVAILABLE';
      reason = '无可用启用模型';
    } else if (bucket.healthy.length === 0) {
      state = 'EXHAUSTED';
      reason = '模型熔断冷却中';
    } else if (extra.forceUnavailable) {
      state = 'UNAVAILABLE';
      reason = extra.reason || '未配置或余额耗尽';
    }

    const summaryParts = [];
    if (poolId === 'antigravity_gemini' || poolId === 'antigravity_claude') {
      if (extra.fiveHourPct !== null && extra.fiveHourPct !== undefined && extra.weeklyPct !== null && extra.weeklyPct !== undefined) {
        summaryParts.push(`5h ${Math.round(extra.fiveHourPct)}% / 周 ${Math.round(extra.weeklyPct)}%`);
      } else if (reason) {
        summaryParts.push(reason);
      }
      if (state === 'CONSERVE') summaryParts.push('保护态');
      else if (state === 'CRITICAL') summaryParts.push('告急');
    } else if (poolId === 'codex') {
      if (extra.remainingPct !== null && extra.remainingPct !== undefined) {
        summaryParts.push(`月额 ${Math.round(extra.remainingPct)}%`);
      }
      if (extra.credits !== null && extra.credits !== undefined) {
        summaryParts.push(`积分 ${Math.round(extra.credits)}`);
      }
      if (!summaryParts.length && reason) summaryParts.push(reason);
    } else if (poolId === 'deepseek_paid') {
      summaryParts.push(state === 'STANDBY' ? '仅熔断兜底' : reason || '不可用');
      if (extra.balanceText) summaryParts.push(extra.balanceText);
    } else if (poolId === 'opencode_free') {
      summaryParts.push(bucket.healthy.length > 0 ? `0 成本 · ${bucket.healthy.length} 个可用` : reason || '不可用');
    } else if (reason) {
      summaryParts.push(reason);
    }
    const summary = summaryParts.join(' · ') || reason || '就绪';

    return {
      id: poolId,
      label: meta.label,
      shortLabel: meta.shortLabel,
      costTier: meta.costTier,
      state,
      remainingPct: extra.remainingPct ?? null,
      fiveHourPct: extra.fiveHourPct ?? null,
      weeklyPct: extra.weeklyPct ?? null,
      credits: extra.credits ?? null,
      balanceText: extra.balanceText || '',
      availableModels: bucket.available,
      healthyModels: bucket.healthy,
      activeModels: bucket.healthy,
      coolingModels: bucket.cooling,
      healthyCount: bucket.healthy.length,
      totalCount: bucket.available.length,
      reason,
      summary,
    };
  };

  return {
    opencode_free: buildPoolEntry('opencode_free', {
      baseState: liveReady ? 'NORMAL' : 'UNAVAILABLE',
      forceUnavailable: !liveReady,
      reason: liveReady ? '零订阅消耗免费池' : 'DSH 12 未就绪',
    }),
    codex: buildPoolEntry('codex', {
      baseState: waterlineFromPct(codexRemain),
      remainingPct: codexRemain,
      credits: codexCredits,
      reason: codexRemain !== null ? `剩余 ${codexRemain}%` : '配额就绪',
    }),
    antigravity_gemini: buildPoolEntry('antigravity_gemini', {
      baseState: waterlineFromPct(geminiRemain),
      remainingPct: geminiRemain,
      fiveHourPct: geminiWin.fiveHourPct,
      weeklyPct: geminiWin.weeklyPct,
      reason:
        geminiWin.weeklyPct !== null
          ? `周额 ${geminiWin.weeklyPct}%`
          : geminiRemain !== null
            ? `剩余 ${geminiRemain}%`
            : '配额就绪',
    }),
    antigravity_claude: buildPoolEntry('antigravity_claude', {
      baseState: waterlineFromPct(claudeRemain),
      remainingPct: claudeRemain,
      fiveHourPct: claudeWin.fiveHourPct,
      weeklyPct: claudeWin.weeklyPct,
      reason:
        claudeWin.weeklyPct !== null
          ? `周额 ${claudeWin.weeklyPct}%`
          : claudeRemain !== null
            ? `剩余 ${claudeRemain}%`
            : '配额就绪',
    }),
    deepseek_paid: buildPoolEntry('deepseek_paid', {
      baseState: 'STANDBY',
      forceUnavailable: !dsHasPositiveBalance,
      balanceText: dsBalanceText,
      reason: !dsHasPositiveBalance
        ? '未配置或余额为 0'
        : dsBalanceText
          ? `按量兜底（余额 ${dsBalanceText}）`
          : '按量兜底（待命）',
    }),
  };
}

function getCandidateBlueprint({ preset, directive, tier, intent, hasImages, historyTokens, pools }) {
  const opencodeFast = [
    'opencode/deepseek-v4.1-flash-free',
    'opencode/mimo-v2.6-flash-free',
    'opencode/nemotron-3.5-lightning-free',
    'opencode/hy4-flash-free',
    'opencode/flint-40b-free',
  ];
  const opencodeQuality = [
    'opencode/flint-40b-free',
    'opencode/seaglass-alpha-free',
    'opencode/deepseek-v4.1-flash-free',
    'opencode/mimo-v2.6-flash-free',
    'opencode/tidepool-alpha-free',
    'opencode/tinsel-alpha-free',
    'opencode/iceman-free',
  ];
  const opencodeVision = ['opencode/nemotron-3.5-super-vl-free', ...opencodeFast];

  // Inline /free directive forces OpenCode free pool first
  if (directive === 'free') {
    return [
      ...(hasImages ? opencodeVision : opencodeQuality),
      'codex/gpt-5.6-luna',
      'antigravity/gemini-4-hydrogen',
      'codex/gpt-6-luna',
      'deepseek-flash',
    ];
  }

  // Background auxiliary tasks always prefer OpenCode free pool first
  if (intent === 'background_aux') {
    return [
      ...opencodeFast,
      'codex/gpt-5.6-luna',
      'antigravity/gemini-4-hydrogen',
      'deepseek-flash',
    ];
  }

  // Read-only Kuro Hub built-in data queries prefer Model Gateway tool-calling models first
  if (intent === 'hub_query' && !hasImages) {
    return [
      'codex/gpt-5.6-luna',
      'antigravity/gemini-4-hydrogen',
      'codex/gpt-6-luna',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-neon',
      ...opencodeQuality,
      'deepseek-flash',
    ];
  }

  const geminiState = pools?.antigravity_gemini?.state || 'NORMAL';

  if (preset === 'speed') {
    // Speed preset: foreground never puts non-streaming OpenCode ahead of gateway streaming models
    if (hasImages) {
      return [
        'antigravity/gemini-4-hydrogen',
        'antigravity/gemini-4-neon',
        'codex/gpt-6-luna',
        'antigravity/claude-sonnet-5-5',
        'codex/gpt-5.6-luna',
        'antigravity/claude-opus-5-5',
        'opencode/nemotron-3.5-super-vl-free',
      ];
    }
    if (tier === 'L0' || tier === 'L1') {
      return [
        'codex/gpt-5.6-luna',
        'codex/gpt-6-luna',
        'antigravity/gemini-4-hydrogen',
        'antigravity/claude-sonnet-5-5',
        'antigravity/gemini-4-neon',
        ...opencodeFast,
        'deepseek-flash',
      ];
    }
    if (tier === 'L2') {
      return [
        'codex/gpt-6-luna',
        'codex/gpt-5.6-luna',
        'antigravity/claude-sonnet-5-5',
        'antigravity/gemini-4-hydrogen',
        'antigravity/gemini-4-neon',
        ...opencodeQuality,
        'deepseek-flash',
      ];
    }
    if (tier === 'L3') {
      return [
        'antigravity/claude-sonnet-5-5',
        'codex/gpt-6-luna',
        'antigravity/gemini-4-neon',
        'antigravity/claude-opus-5-5',
        'antigravity/gemini-4-carbon',
        'deepseek-v4-pro',
      ];
    }
    return [
      'codex/gpt-6-luna',
      'antigravity/claude-opus-5-5',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-carbon',
      'antigravity/gemini-4-neon',
      'deepseek-v4-pro',
    ];
  }

  if (preset === 'free_first') {
    if (tier === 'L0') {
      return [
        ...(hasImages ? opencodeVision : opencodeFast),
        'codex/gpt-5.6-luna',
        'antigravity/gemini-4-hydrogen',
        'codex/gpt-6-luna',
        'deepseek-flash',
      ];
    }
    if (tier === 'L1') {
      return [
        ...(hasImages ? opencodeVision : opencodeQuality),
        'codex/gpt-5.6-luna',
        'antigravity/gemini-4-hydrogen',
        'codex/gpt-6-luna',
        'deepseek-flash',
      ];
    }
    if (tier === 'L2') {
      return [
        ...(hasImages ? opencodeVision : opencodeQuality),
        'codex/gpt-6-luna',
        'antigravity/claude-sonnet-5-5',
        'antigravity/gemini-4-neon',
        'codex/gpt-5.6-luna',
        'deepseek-flash',
      ];
    }
    // L3..L5 in free_first use subscriptions (fall through to balanced L3..L5)
  }

  // Default: balanced preset (and L3..L5 for free_first)
  if (tier === 'L0') {
    if (hasImages) {
      return [
        'antigravity/gemini-4-hydrogen',
        'codex/gpt-5.6-luna',
        'antigravity/claude-sonnet-5-5',
        'antigravity/gemini-4-neon',
        'opencode/nemotron-3.5-super-vl-free',
      ];
    }
    return [
      'codex/gpt-5.6-luna',
      ...opencodeFast,
      'antigravity/gemini-4-hydrogen',
      'codex/gpt-6-luna',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-neon',
      'deepseek-flash',
    ];
  }

  if (tier === 'L1') {
    if (hasImages) {
      return [
        'antigravity/gemini-4-hydrogen',
        'antigravity/gemini-4-neon',
        'codex/gpt-5.6-luna',
        'antigravity/claude-sonnet-5-5',
        'opencode/nemotron-3.5-super-vl-free',
      ];
    }
    if (intent === 'writing_vision' && geminiState === 'NORMAL') {
      return [
        'antigravity/gemini-4-hydrogen',
        'codex/gpt-5.6-luna',
        'antigravity/claude-sonnet-5-5',
        ...opencodeQuality,
        'codex/gpt-6-luna',
        'deepseek-flash',
      ];
    }
    return [
      'codex/gpt-5.6-luna',
      'antigravity/gemini-4-hydrogen',
      ...opencodeQuality,
      'codex/gpt-6-luna',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-neon',
      'deepseek-flash',
    ];
  }

  if (tier === 'L2') {
    if (hasImages) {
      return [
        'antigravity/gemini-4-neon',
        'antigravity/gemini-4-hydrogen',
        'antigravity/claude-sonnet-5-5',
        'codex/gpt-6-luna',
        'opencode/nemotron-3.5-super-vl-free',
      ];
    }
    if (intent === 'writing_vision') {
      if (geminiState === 'NORMAL') {
        return [
          'antigravity/gemini-4-neon',
          'codex/gpt-6-luna',
          'antigravity/claude-sonnet-5-5',
          'antigravity/gemini-4-hydrogen',
          ...opencodeQuality,
          'deepseek-flash',
        ];
      }
      return [
        'codex/gpt-6-luna',
        'antigravity/claude-sonnet-5-5',
        'antigravity/gemini-4-neon',
        'codex/gpt-5.6-luna',
        ...opencodeQuality,
        'deepseek-flash',
      ];
    }
    return [
      'codex/gpt-6-luna',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-neon',
      'codex/gpt-5.6-luna',
      ...opencodeQuality,
      'deepseek-flash',
    ];
  }

  if (tier === 'L3') {
    if (hasImages) {
      return [
        'antigravity/gemini-4-neon',
        'antigravity/claude-sonnet-5-5',
        'codex/gpt-6-luna',
        'antigravity/gemini-4-carbon',
        'antigravity/claude-opus-5-5',
      ];
    }
    return [
      'antigravity/claude-sonnet-5-5',
      'codex/gpt-6-luna',
      'antigravity/gemini-4-neon',
      'antigravity/claude-opus-5-5',
      'antigravity/gemini-4-carbon',
      'codex/gpt-5.6-luna',
      'deepseek-v4-pro',
      'deepseek-flash',
    ];
  }

  if (tier === 'L4') {
    if (intent === 'debug_ops') {
      return [
        'codex/gpt-6-luna',
        'antigravity/claude-opus-5-5',
        'antigravity/claude-sonnet-5-5',
        'antigravity/gemini-4-carbon',
        'antigravity/gemini-4-neon',
        'deepseek-v4-pro',
      ];
    }
    return [
      'antigravity/claude-opus-5-5',
      'codex/gpt-6-luna',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-carbon',
      'antigravity/gemini-4-neon',
      'deepseek-v4-pro',
    ];
  }

  // L5
  if (Number(historyTokens) > 60000) {
    return [
      'antigravity/gemini-4-carbon',
      'antigravity/claude-opus-5-5',
      'codex/gpt-6-luna',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-neon',
      'deepseek-v4-pro',
    ];
  }
  return [
    'antigravity/claude-opus-5-5',
    'codex/gpt-6-luna',
    'antigravity/gemini-4-carbon',
    'antigravity/claude-sonnet-5-5',
    'antigravity/gemini-4-neon',
    'deepseek-v4-pro',
  ];
}

function buildRoutingBadge({ primary, tier, intent, taskKind = '' }) {
  if (primary.isPaidFallback) return '⚡ 熔断兜底';
  if (primary.pool === 'opencode_free') return '✦ 免费';
  if (taskKind === 'hub_query' || intent === 'hub_query') {
    return `✦ ${tier} 直查`;
  }
  if (tier === 'L0') return '✦ L0 极速';
  if (tier === 'L1') return '✦ L1 快答';
  if (tier === 'L2') {
    if (intent === 'coding_ui') return '✦ L2 编码';
    if (intent === 'debug_ops') return '✦ L2 排错';
    return '✦ L2 均衡';
  }
  if (tier === 'L3') {
    if (intent === 'debug_ops') return '✦ L3 排错';
    if (intent === 'coding_ui') return '✦ L3 编码';
    if (intent === 'research' || taskKind === 'research') return '✦ L3 调研';
    if (
      intent === 'office_doc' ||
      intent === 'writing_vision' ||
      taskKind === 'office' ||
      taskKind === 'writing'
    ) {
      return '✦ L3 助理';
    }
    return '✦ L3 编码';
  }
  if (tier === 'L4') return '✦ L4 架构';
  return '✦ L5 攻坚';
}

function buildTierReason({
  tier,
  score,
  intentLabel,
  preset,
  directive,
  primary,
  pools,
  stickyFrom,
  waterlineShiftNote,
  semanticTierNote = '',
}) {
  const parts = [];
  if (primary.isPaidFallback) {
    parts.push(`${tier} ${intentLabel} (${score}分)`);
    if (semanticTierNote) {
      parts.push(semanticTierNote);
    }
    parts.push('免费与订阅池全部不可用或熔断冷却 → 触发 DeepSeek 付费兜底');
    return parts.join(' · ');
  }

  parts.push(`${tier} ${intentLabel} (${score}分)`);
  if (directive) {
    parts.push(`指令 /${directive}`);
  } else if (semanticTierNote) {
    parts.push(semanticTierNote);
  }
  if (stickyFrom) {
    parts.push(`继承上轮 ${stickyFrom} 粘性`);
  }
  if (waterlineShiftNote) {
    parts.push(waterlineShiftNote);
  } else {
    const presetInfo = PRESET_META.find((p) => p.id === preset);
    if (presetInfo && preset !== 'balanced') {
      parts.push(presetInfo.label);
    }
  }

  const targetPool = pools?.[primary.pool];
  const pctSuffix =
    targetPool && targetPool.remainingPct !== null && targetPool.remainingPct !== undefined
      ? ` (${Math.round(targetPool.remainingPct)}%)`
      : '';
  parts.push(`→ 路由至 ${primary.poolLabel}${pctSuffix}`);
  return parts.join(' · ');
}

export function routeModelRequest({
  text = '',
  roleId = '',
  historyTokens = 0,
  hasImages = false,
  hasTextAttachments = false,
  previousTurnMeta = null,
  taskType = '',
  preset = DEFAULT_ROUTING_PRESET,
  quotaSummary = null,
  availableGatewayIds = null,
  availableDshIds = null,
  disabledIds = [],
  roleThoughtLevel = '',
  circuitBreaker = defaultCircuitBreaker,
  liveReady = true,
  gatewayAvailable = true,
  nowMs = Date.now(),
  semanticDecision = null,
  forceDshAcp = false,
  executionTarget = '',
} = {}) {
  const normPreset = normalizeRoutingPreset(preset);
  const disabledSet = disabledIds instanceof Set
    ? disabledIds
    : new Set((Array.isArray(disabledIds) ? disabledIds : []).map((x) => String(x || '').trim()));
  const gwSet = toIdSet(availableGatewayIds);
  const dshSet = toIdSet(availableDshIds);
  const unrestrictedCatalog = gwSet === null && dshSet === null;

  // Stage 0 & 1: inline directive + 12-dimension scoring + hysteresis
  const scoring = scorePromptComplexity({
    text,
    roleId,
    historyTokens,
    hasImages,
    hasTextAttachments,
    previousTurnMeta,
    taskType,
  });

  const directive = scoring.directive;
  let tier = scoring.tier;
  let tierIndex = scoring.tierIndex;
  let legacyTier = scoring.legacyTier;
  let effectiveIntent = scoring.intent;
  let effectiveIntentLabel = scoring.intentLabel;

  // Optional semantic dispatcher decision (overridden by explicit /free|/fast|/deep|/max directives & background tasks)
  const normSemTier = (raw) => {
    const up = String(raw || '').trim().toUpperCase();
    return TIER_META[up] ? up : '';
  };
  const semObj = semanticDecision && typeof semanticDecision === 'object' ? semanticDecision : null;
  const semModelTier = semObj ? normSemTier(semObj.modelTier) : '';
  const semMinTier = semObj ? normSemTier(semObj.minTier) : '';
  const semIntentRaw = semObj ? String(semObj.intent || '').trim().toLowerCase() : '';
  const semTaskKind = semObj ? String(semObj.taskKind || '').trim().toLowerCase() : '';
  const semIntent =
    semIntentRaw && semIntentRaw !== 'background_aux' && INTENT_META[semIntentRaw]
      ? semIntentRaw
      : semTaskKind === 'hub_query'
        ? 'hub_query'
        : '';
  const semSource = semObj ? String(semObj.source || '').trim() : '';
  const semReason = semObj ? String(semObj.reason || '').replace(/\s+/g, ' ').trim() : '';
  const semExecutionTarget = semObj ? String(semObj.executionTarget || '').trim() : '';
  const hasValidSemantic = Boolean(semObj && (semModelTier || semMinTier || semIntent));
  let semanticTierNote = '';

  const isBackgroundTask = taskType === 'background' || taskType === 'background_aux';

  // Apply inline directive tier overrides (highest precedence)
  if (directive === 'fast') {
    tierIndex = scoring.score >= 15 ? 1 : 0;
    tier = TIER_ORDER[tierIndex];
    legacyTier = 'fast';
  } else if (directive === 'deep') {
    if (tierIndex < 4) {
      tierIndex = 4;
      tier = 'L4';
      legacyTier = 'deep';
    }
  } else if (directive === 'max') {
    tierIndex = 5;
    tier = 'L5';
    legacyTier = 'deep';
  } else if (!directive && !isBackgroundTask && hasValidSemantic) {
    const semBaseIdx = semModelTier ? TIER_META[semModelTier].index : -1;
    const semMinIdx = semMinTier ? TIER_META[semMinTier].index : -1;
    if (semSource === 'llm' || semSource === 'shortcut') {
      const drivenIdx = semBaseIdx >= 0 ? semBaseIdx : tierIndex;
      tierIndex = semMinIdx >= 0 ? Math.max(drivenIdx, semMinIdx) : drivenIdx;
    } else {
      tierIndex = Math.max(tierIndex, semBaseIdx, semMinIdx);
    }
    tier = TIER_ORDER[tierIndex];
    legacyTier = TIER_META[tier].legacyTier;

    if (semIntent) {
      effectiveIntent = semIntent;
      effectiveIntentLabel = INTENT_META[semIntent]?.label || effectiveIntentLabel;
    }

    const semTag =
      semSource === 'llm' ? '语义定档' : semSource === 'shortcut' ? '快捷语义定档' : '语义保底定档';
    semanticTierNote = semReason ? `${semTag}(${tier} · ${semReason})` : `${semTag}(${tier})`;
  }

  // Gently apply natural escalation intent in Auto mode (never overrides /fast, /free, or background tasks)
  const naturalEscalation =
    isBackgroundTask || directive === 'fast' || directive === 'free'
      ? {
          isExplicitUpgradeRequest: false,
          isDeepReasoningCue: false,
          targetTier: '',
          directive: '',
          matchedCues: [],
          reason: '',
        }
      : detectNaturalEscalationIntent(text);
  let naturalEscalationNote = '';
  let effectiveEffortDirective = directive;
  if (!directive && naturalEscalation.isExplicitUpgradeRequest) {
    const floorIdx = naturalEscalation.targetTier === 'L5' ? 5 : 4;
    if (tierIndex < floorIdx) {
      tierIndex = floorIdx;
      tier = TIER_ORDER[tierIndex];
      legacyTier = 'deep';
    }
    effectiveEffortDirective = naturalEscalation.targetTier === 'L5' ? 'max' : 'deep';
    naturalEscalationNote = naturalEscalation.targetTier === 'L5' ? '自然语言升档(L5)' : '自然语言升档(L4)';
  } else if (!directive && naturalEscalation.isDeepReasoningCue) {
    const cueFloorIdx =
      scoring.dimensions.D4 > 0 || scoring.dimensions.D5 > 0 || scoring.dimensions.D3 > 0 ? 4 : 3;
    if (tierIndex < cueFloorIdx) {
      tierIndex = cueFloorIdx;
      tier = TIER_ORDER[tierIndex];
      legacyTier = tierIndex >= 4 ? 'deep' : 'balanced';
      naturalEscalationNote = '深度推理意图提档';
    }
  }

  const tierLabel = resolveTierLabel(tier, effectiveIntent);

  // Stage 3: Evaluate real-time pool waterlines
  const pools = evaluatePoolStates({
    quotaSummary,
    availableGatewayIds: gwSet,
    availableDshIds: dshSet,
    disabledIds: disabledSet,
    circuitBreaker,
    liveReady,
    gatewayAvailable,
    nowMs,
  });

  // Build ordered blueprint candidate IDs
  const blueprintIds = getCandidateBlueprint({
    preset: normPreset,
    directive,
    tier,
    intent: effectiveIntent,
    hasImages,
    historyTokens,
    pools,
  });

  // Also include any extra enabled opencode/*-free models from dshSet in free flows
  const extraOpenCode = pools.opencode_free?.healthyModels || [];
  const rawCandidateIds = [...new Set([...blueprintIds, ...(directive === 'free' || normPreset === 'free_first' || effectiveIntent === 'background_aux' ? extraOpenCode : [])])];

  // Resolve each candidate's transport, availability, circuit breaker & vision support
  const resolvedNonPaid = [];
  const resolvedPaid = [];
  let waterlineShiftNote = '';

  const geminiPool = pools.antigravity_gemini;
  const isGeminiConserve = geminiPool?.state === 'CONSERVE' || geminiPool?.state === 'CRITICAL';

  for (const candId of rawCandidateIds) {
    if (disabledSet.has(candId)) continue;
    const capInfo = getModelCapability(candId);
    if (!capInfo) continue;

    // Vision hard filter
    if (hasImages && !capInfo.vision) continue;

    // Circuit breaker filter
    const cb = circuitBreaker?.isCoolingDown ? circuitBreaker.isCoolingDown(candId, nowMs) : { cooling: false };
    if (cb.cooling) continue;

    const poolInfo = pools[capInfo.pool];
    if (!poolInfo) continue;

    // Pool unavailable or exhausted filter
    if (poolInfo.state === 'UNAVAILABLE' || poolInfo.state === 'EXHAUSTED') continue;

    // Determine transport & catalog availability
    let transport = '';
    if (unrestrictedCatalog) {
      if (capInfo.pool === 'opencode_free' || forceDshAcp) {
        if (!liveReady) continue;
        transport = 'dsh_acp';
      } else if (gatewayAvailable) {
        transport = 'gateway';
      } else if (liveReady) {
        transport = 'dsh_acp';
      } else {
        continue;
      }
    } else {
      const inGw = Boolean(gatewayAvailable && gwSet && gwSet.has(candId));
      const inDsh = Boolean(liveReady && dshSet && dshSet.has(candId));
      if (forceDshAcp) {
        if (!inDsh) continue;
        transport = 'dsh_acp';
      } else if (capInfo.pool === 'opencode_free') {
        if (inGw) transport = 'gateway';
        else if (inDsh) transport = 'dsh_acp';
        else continue;
      } else if (inGw) {
        transport = 'gateway';
      } else if (inDsh) {
        transport = 'dsh_acp';
      } else {
        continue;
      }
    }

    const effort = computeReasoningEffort({
      tier,
      intent: effectiveIntent,
      text: scoring.strippedText,
      directive: effectiveEffortDirective,
      poolState: poolInfo.state,
      modelId: candId,
      roleThoughtLevel,
    });

    const entry = {
      model: candId,
      effort,
      transport,
      pool: capInfo.pool,
      poolLabel: POOL_META[capInfo.pool]?.label || capInfo.pool,
      poolState: poolInfo.state,
      isPaidFallback: Boolean(capInfo.isPaidFallback),
      acpFullTools: Boolean(capInfo.acpFullTools),
    };

    if (entry.isPaidFallback) {
      resolvedPaid.push(entry);
    } else {
      resolvedNonPaid.push(entry);
    }
  }

  // Waterline priority sorting among non-paid candidates
  // Keep NORMAL pools first; demote CONSERVE pools when task does not specifically require images;
  // demote CRITICAL pools for L0..L3 behind NORMAL/CONSERVE.
  const normalNonPaid = [];
  const conserveNonPaid = [];
  const criticalNonPaid = [];

  for (const item of resolvedNonPaid) {
    if (item.poolState === 'CRITICAL') {
      if (tierIndex <= 3 && !hasImages) {
        criticalNonPaid.push(item);
      } else {
        conserveNonPaid.push(item);
      }
    } else if (item.poolState === 'CONSERVE') {
      // Protect Gemini CONSERVE for image vision tasks; shift other tasks to NORMAL pools
      if (hasImages && item.pool === 'antigravity_gemini') {
        normalNonPaid.push(item);
      } else {
        conserveNonPaid.push(item);
      }
    } else {
      normalNonPaid.push(item);
    }
  }

  // In speed preset (foreground) or hub_query, ensure gateway streaming/tool models always precede non-streaming dsh_acp models
  const sortForSpeed = (arr) => {
    if (
      (normPreset !== 'speed' && effectiveIntent !== 'hub_query') ||
      effectiveIntent === 'background_aux' ||
      directive === 'free'
    ) {
      return arr;
    }
    const gw = arr.filter((x) => x.transport === 'gateway');
    const dsh = arr.filter((x) => x.transport !== 'gateway');
    return [...gw, ...dsh];
  };

  let orderedNonPaid = [
    ...sortForSpeed(normalNonPaid),
    ...sortForSpeed(conserveNonPaid),
    ...sortForSpeed(criticalNonPaid),
  ];

  // For hub_query (unless /free), keep healthy Model Gateway tool-capable candidates ahead of dsh_acp across waterline buckets
  if (effectiveIntent === 'hub_query' && directive !== 'free') {
    const gw = orderedNonPaid.filter((x) => x.transport === 'gateway');
    const dsh = orderedNonPaid.filter((x) => x.transport !== 'gateway');
    orderedNonPaid = [...gw, ...dsh];
  }

  // For DSH Agent tool execution (dsh_agent / forceDshAcp / foreground dsh_acp), prioritize
  // full-tool ACP pools (antigravity/* -> opencode_free) strictly ahead of stripped codex/* profiles.
  const explicitExecTarget = String(executionTarget || '').trim().toLowerCase();
  const effectiveSemExecTarget =
    !directive && !isBackgroundTask ? semExecutionTarget.toLowerCase() : '';
  const isExplicitDshAgentTarget = Boolean(
    forceDshAcp ||
      explicitExecTarget === 'dsh_agent' ||
      effectiveSemExecTarget === 'dsh_agent'
  );
  const isDshOnlyForeground = Boolean(
    !isBackgroundTask &&
      directive !== 'free' &&
      normPreset !== 'free_first' &&
      orderedNonPaid.length > 0 &&
      (orderedNonPaid.every((x) => x.transport === 'dsh_acp') ||
        (orderedNonPaid[0].transport === 'dsh_acp' && !orderedNonPaid[0].acpFullTools))
  );
  const preferAcpFullTools = Boolean(
    !isBackgroundTask &&
      directive !== 'free' &&
      (isExplicitDshAgentTarget || isDshOnlyForeground)
  );

  if (preferAcpFullTools && orderedNonPaid.length > 1) {
    if (normPreset === 'free_first') {
      const fullTool = orderedNonPaid.filter((x) => x.acpFullTools);
      const nonFullTool = orderedNonPaid.filter((x) => !x.acpFullTools);
      orderedNonPaid = [...fullTool, ...nonFullTool];
    } else {
      const antigravityFullTool = orderedNonPaid.filter(
        (x) => x.acpFullTools && (x.pool === 'antigravity_claude' || x.pool === 'antigravity_gemini')
      );
      const otherFullTool = orderedNonPaid.filter(
        (x) => x.acpFullTools && x.pool !== 'antigravity_claude' && x.pool !== 'antigravity_gemini'
      );
      const nonFullTool = orderedNonPaid.filter((x) => !x.acpFullTools);
      orderedNonPaid = [...antigravityFullTool, ...otherFullTool, ...nonFullTool];
    }
  }

  // Multi-turn hysteresis: gently keep same NORMAL pool if present in top normal candidates and no directive override
  if (
    scoring.stickyFrom &&
    scoring.stickyPool &&
    !directive &&
    pools[scoring.stickyPool]?.state === 'NORMAL' &&
    orderedNonPaid.length > 1
  ) {
    const stickyIdx = orderedNonPaid.findIndex(
      (x) => x.pool === scoring.stickyPool && x.poolState === 'NORMAL'
    );
    if (
      stickyIdx > 0 &&
      stickyIdx <= 2 &&
      !(normPreset === 'speed' && orderedNonPaid[stickyIdx].transport !== 'gateway') &&
      !(preferAcpFullTools && !orderedNonPaid[stickyIdx].acpFullTools)
    ) {
      const [stickyItem] = orderedNonPaid.splice(stickyIdx, 1);
      orderedNonPaid.unshift(stickyItem);
    }
  }

  // Detect if waterline shifting moved a CONSERVE/CRITICAL Gemini task away from Gemini
  if (
    isGeminiConserve &&
    !hasImages &&
    orderedNonPaid.length > 0 &&
    orderedNonPaid[0].pool !== 'antigravity_gemini' &&
    (conserveNonPaid.some((x) => x.pool === 'antigravity_gemini') ||
      criticalNonPaid.some((x) => x.pool === 'antigravity_gemini') ||
      (effectiveIntent === 'writing_vision' && tierIndex <= 2))
  ) {
    const pct = geminiPool.weeklyPct ?? geminiPool.remainingPct;
    waterlineShiftNote = `Gemini周额${pct !== null ? `${Math.round(pct)}%` : ''}保护`;
  }

  // Strict Paid API protection: paid models ONLY at the very end of fallbackChain!
  const fullChain = [...orderedNonPaid, ...resolvedPaid];
  const fallbackChain = fullChain.map(({ model, effort, transport, pool, poolLabel, isPaidFallback, acpFullTools }) => ({
    model,
    effort,
    transport,
    pool,
    poolLabel,
    isPaidFallback,
    acpFullTools,
  }));

  const semanticMetaFields = hasValidSemantic
    ? {
        semanticSource: semSource,
        semanticTaskKind: semTaskKind,
        semanticReason: semReason,
        semanticExecutionTarget: semExecutionTarget,
      }
    : {};

  if (fallbackChain.length === 0) {
    const noCandReasonParts = [`${tier} ${effectiveIntentLabel} (${scoring.score}分)`];
    if (semanticTierNote) noCandReasonParts.push(semanticTierNote);
    noCandReasonParts.push('当前无匹配候选模型');
    return {
      model: '',
      effort: '',
      transport: '',
      pool: '',
      poolLabel: '',
      tier,
      tierLabel,
      legacyTier,
      score: scoring.score,
      intent: effectiveIntent,
      intentLabel: effectiveIntentLabel,
      preset: normPreset,
      directive,
      strippedText: scoring.strippedText,
      isPaidFallback: false,
      fallbackChain: [],
      routingBadge: `✦ ${tier}`,
      tierReason: noCandReasonParts.join(' · '),
      routingMeta: {
        tier,
        tierLabel,
        legacyTier,
        score: scoring.score,
        intent: effectiveIntent,
        intentLabel: effectiveIntentLabel,
        preset: normPreset,
        directive,
        ...semanticMetaFields,
        pool: '',
        poolLabel: '',
        transport: '',
        effort: '',
        isPaidFallback: false,
        stickyFrom: scoring.stickyFrom,
        dimensions: scoring.dimensions,
        noCandidate: true,
      },
    };
  }

  const primary = fallbackChain[0];
  const effectiveTaskKind = !directive && !isBackgroundTask ? semTaskKind : '';
  const routingBadge = buildRoutingBadge({
    primary,
    tier,
    intent: effectiveIntent,
    taskKind: effectiveTaskKind,
  });
  const baseTierReason = buildTierReason({
    tier,
    score: scoring.score,
    intentLabel: effectiveIntentLabel,
    preset: normPreset,
    directive,
    primary,
    pools,
    stickyFrom: scoring.stickyFrom,
    waterlineShiftNote,
    semanticTierNote,
  });
  const tierReason = naturalEscalationNote ? `${naturalEscalationNote} · ${baseTierReason}` : baseTierReason;

  const routingMeta = {
    tier,
    tierLabel,
    legacyTier,
    score: scoring.score,
    intent: effectiveIntent,
    intentLabel: effectiveIntentLabel,
    preset: normPreset,
    directive,
    ...semanticMetaFields,
    ...(naturalEscalation.isExplicitUpgradeRequest ? { naturalUpgradeRequest: true } : {}),
    ...(naturalEscalation.isDeepReasoningCue ? { naturalDeepCue: true } : {}),
    pool: primary.pool,
    poolLabel: primary.poolLabel,
    transport: primary.transport,
    effort: primary.effort,
    isPaidFallback: primary.isPaidFallback,
    acpFullTools: primary.acpFullTools,
    ...(preferAcpFullTools ? { preferAcpFullTools: true } : {}),
    stickyFrom: scoring.stickyFrom,
    waterlineShiftNote,
    dimensions: scoring.dimensions,
    candidateCount: fallbackChain.length,
    poolStates: Object.fromEntries(
      Object.entries(pools).map(([k, v]) => [k, { state: v.state, remainingPct: v.remainingPct }])
    ),
  };

  return {
    model: primary.model,
    effort: primary.effort,
    transport: primary.transport,
    pool: primary.pool,
    poolLabel: primary.poolLabel,
    tier,
    tierLabel,
    legacyTier,
    score: scoring.score,
    intent: effectiveIntent,
    intentLabel: effectiveIntentLabel,
    preset: normPreset,
    directive,
    strippedText: scoring.strippedText,
    isPaidFallback: primary.isPaidFallback,
    fallbackChain,
    routingBadge,
    tierReason,
    routingMeta,
  };
}

const PREVIEW_PROBES = Object.freeze([
  Object.freeze({ tier: 'background', label: '后台摘要/标题', taskType: 'background', text: '生成简短会话标题' }),
  Object.freeze({ tier: 'L0', label: 'L0 极简秒回', text: '你好' }),
  Object.freeze({ tier: 'L1', label: 'L1 轻量快答', text: '写个 Docker 查看容器实时日志的命令' }),
  Object.freeze({ tier: 'L2', label: 'L2 常规分析/单点编码', text: '写一个 Python 脚本用来合并多个 CSV 文件并去重排序' }),
  Object.freeze({
    tier: 'L3',
    label: 'L3 前端UI/中重度编码',
    roleId: 'developer',
    text: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
  }),
  Object.freeze({
    tier: 'L4',
    label: 'L4 深度架构/复杂重构',
    roleId: 'developer',
    text: '请深入分析并设计一套多池配额感知 LLM 自动路由系统架构，包含状态机、熔断降级方案、多方案对比权衡与边界条件',
  }),
  Object.freeze({
    tier: 'L5',
    label: 'L5 极限攻坚/长上下文',
    roleId: 'developer',
    historyTokens: 32000,
    text: '请彻底重构这套跨模块分布式异步状态机架构，结合以下报错堆栈做安全审计与算法复杂度数学证明，逐步推导最优解并列出边界条件：\n```js\nfunction run() {}\n```\n```sql\nSELECT * FROM jobs;\n```',
  }),
]);

export function buildRoutingStatusSnapshot({
  preset = DEFAULT_ROUTING_PRESET,
  quotaSummary = null,
  availableGatewayIds = null,
  availableDshIds = null,
  disabledIds = [],
  circuitBreaker = defaultCircuitBreaker,
  liveReady = true,
  gatewayAvailable = true,
  nowMs = Date.now(),
} = {}) {
  const normPreset = normalizeRoutingPreset(preset);
  const poolsById = evaluatePoolStates({
    quotaSummary,
    availableGatewayIds,
    availableDshIds,
    disabledIds,
    circuitBreaker,
    liveReady,
    gatewayAvailable,
    nowMs,
  });

  const pools = ['opencode_free', 'codex', 'antigravity_gemini', 'antigravity_claude', 'deepseek_paid'].map(
    (id) => poolsById[id]
  );

  const tierPreview = PREVIEW_PROBES.map((probe) => {
    const decision = routeModelRequest({
      text: probe.text,
      roleId: probe.roleId || '',
      historyTokens: probe.historyTokens || 0,
      taskType: probe.taskType || '',
      preset: normPreset,
      quotaSummary,
      availableGatewayIds,
      availableDshIds,
      disabledIds,
      circuitBreaker,
      liveReady,
      gatewayAvailable,
      nowMs,
    });
    return {
      tier: probe.tier,
      label: probe.label,
      primary: decision.model,
      model: decision.model,
      effort: decision.effort,
      transport: decision.transport,
      pool: decision.pool,
      poolLabel: decision.poolLabel,
      routingBadge: decision.routingBadge,
      isPaidFallback: decision.isPaidFallback,
      tierReason: decision.tierReason,
    };
  });

  return {
    preset: normPreset,
    presets: PRESET_META,
    pools,
    poolsById,
    tierPreview,
    updatedAt: new Date(nowMs).toISOString(),
  };
}
