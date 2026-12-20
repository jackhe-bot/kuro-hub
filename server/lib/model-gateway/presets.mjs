/**
 * Fixed 5-Protocol Catalog & Open-Source Model Provider Presets.
 * Pure JS, zero external dependencies.
 */

export const FIXED_WIRE_PROTOCOLS = Object.freeze([
  Object.freeze({
    id: 'openai-chat',
    name: 'OpenAI Chat Completions',
    shortName: 'OpenAI Chat',
    endpointPath: '/v1/chat/completions',
    modelsPath: '/v1/models',
    supportsStreaming: true,
    supportsTools: true,
    supportsVision: true,
    description: '标准 OpenAI /v1/chat/completions 兼容协议（覆盖绝大多数厂商与聚合网关）',
  }),
  Object.freeze({
    id: 'openai-responses',
    name: 'OpenAI Responses API',
    shortName: 'OpenAI Responses',
    endpointPath: '/v1/responses',
    modelsPath: '/v1/models',
    supportsStreaming: true,
    supportsTools: true,
    supportsVision: true,
    description: 'OpenAI 新一代 /v1/responses 协议（支持推理链与结构化工具调用）',
  }),
  Object.freeze({
    id: 'anthropic-messages',
    name: 'Anthropic Messages API',
    shortName: 'Anthropic',
    endpointPath: '/v1/messages',
    modelsPath: '/v1/models',
    supportsStreaming: true,
    supportsTools: true,
    supportsVision: true,
    description: 'Anthropic 官方 /v1/messages 协议（x-api-key + anthropic-version）',
  }),
  Object.freeze({
    id: 'gemini-native',
    name: 'Google Gemini Native',
    shortName: 'Gemini Native',
    endpointPath: '/v1beta/models/{model}:streamGenerateContent',
    modelsPath: '/v1beta/models',
    supportsStreaming: true,
    supportsTools: true,
    supportsVision: true,
    description: 'Google Gemini 原生 v1beta API（x-goog-api-key + SSE）',
  }),
  Object.freeze({
    id: 'ollama-native',
    name: 'Ollama Native (Local)',
    shortName: 'Ollama',
    endpointPath: '/api/chat',
    modelsPath: '/api/tags',
    supportsStreaming: true,
    supportsTools: true,
    supportsVision: true,
    description: 'Ollama 本地原生协议（/api/tags + /api/chat，无需 API Key）',
  }),
  Object.freeze({
    id: 'openai-codex-oauth',
    name: 'OpenAI Codex OAuth (ChatGPT 直连)',
    shortName: 'Codex OAuth',
    endpointPath: '/backend-api/codex/responses',
    modelsPath: '',
    supportsStreaming: true,
    supportsTools: true,
    supportsVision: true,
    description: '直连 ChatGPT / Codex OAuth Responses 流式接口（自动 refresh_token 续期，免 ACP 子进程开销）',
  }),
]);

export const VALID_WIRE_PROTOCOL_SET = Object.freeze(
  new Set(FIXED_WIRE_PROTOCOLS.map((p) => p.id))
);

export const MODEL_SLOTS_META = Object.freeze([
  Object.freeze({
    id: 'fast',
    name: '极速槽位 (Fast)',
    description: '日常闲聊、摘要、轻量翻译与快速响应',
  }),
  Object.freeze({
    id: 'balanced',
    name: '均衡槽位 (Balanced)',
    description: '常规对话、编码、工具调用与综合分析默认主力',
  }),
  Object.freeze({
    id: 'deep',
    name: '深度推理 (Deep)',
    description: '复杂架构设计、疑难排错与深度多步推理',
  }),
  Object.freeze({
    id: 'vision',
    name: '视觉多模态 (Vision)',
    description: '图片理解、截图分析、OCR 与图文混合对话',
  }),
  Object.freeze({
    id: 'triage',
    name: '后台分诊 (Triage)',
    description: '语义路由、标题生成、后台巡检与低成本批处理',
  }),
]);

export const VALID_MODEL_SLOTS = Object.freeze(MODEL_SLOTS_META.map((s) => s.id));

const freezeModel = (m) =>
  Object.freeze({
    id: m.id,
    label: m.label || m.id,
    contextWindow: Number(m.contextWindow || 0),
    tags: Object.freeze(Array.isArray(m.tags) ? [...m.tags] : []),
    inputPricePer1M: Number(m.inputPricePer1M || 0),
    outputPricePer1M: Number(m.outputPricePer1M || 0),
  });

const freezePreset = (p) =>
  Object.freeze({
    id: p.id,
    name: p.name,
    category: p.category,
    protocol: p.protocol,
    defaultBaseUrl: p.defaultBaseUrl || '',
    requiresApiKey: p.requiresApiKey !== false,
    supportsTools: p.supportsTools !== false,
    adminExtension: p.adminExtension || 'none',
    defaultQuotaMode: p.defaultQuotaMode || 'local-metering',
    defaultQuotaAdapterId: p.defaultQuotaAdapterId || '',
    icon: p.icon || 'cpu',
    description: p.description || '',
    sampleModels: Object.freeze((p.sampleModels || []).map(freezeModel)),
  });

export const MODEL_PROVIDER_PRESETS = Object.freeze([
  freezePreset({
    id: 'openai',
    name: 'OpenAI',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'openai',
    description: 'OpenAI 官方 API（GPT-4.1 / GPT-4o / o3 系列）',
    sampleModels: [
      { id: 'gpt-4.1', label: 'GPT-4.1', contextWindow: 1047576, tags: ['vision', 'tools'], inputPricePer1M: 2.0, outputPricePer1M: 8.0 },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini', contextWindow: 1047576, tags: ['vision', 'tools'], inputPricePer1M: 0.4, outputPricePer1M: 1.6 },
      { id: 'gpt-4o', label: 'GPT-4o', contextWindow: 128000, tags: ['vision', 'tools'], inputPricePer1M: 2.5, outputPricePer1M: 10.0 },
      { id: 'gpt-4o-mini', label: 'GPT-4o Mini', contextWindow: 128000, tags: ['vision', 'tools'], inputPricePer1M: 0.15, outputPricePer1M: 0.6 },
      { id: 'o3-mini', label: 'o3-mini', contextWindow: 200000, tags: ['reasoning', 'tools'], inputPricePer1M: 1.1, outputPricePer1M: 4.4 },
    ],
  }),
  freezePreset({
    id: 'openai-codex-oauth',
    name: 'OpenAI Codex (ChatGPT OAuth)',
    category: 'direct',
    protocol: 'openai-codex-oauth',
    defaultBaseUrl: 'https://chatgpt.com/backend-api/codex/responses',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'provider-balance-api',
    defaultQuotaAdapterId: 'codex-wham-quota',
    icon: 'openai',
    description: '直连 ChatGPT / Codex OAuth Responses 流式接口（支持 PKCE 授权与 ~/.codex/auth.json 导入，自动续期与官方额度监控）',
    sampleModels: [
      { id: 'gpt-5.4', label: 'GPT-5.4 (Codex)', contextWindow: 272000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', contextWindow: 272000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex', contextWindow: 272000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'gpt-5.1-codex-max', label: 'GPT-5.1 Codex Max', contextWindow: 272000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'gpt-5.1-codex-mini', label: 'GPT-5.1 Codex Mini', contextWindow: 272000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', contextWindow: 272000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', contextWindow: 272000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
    ],
  }),
  freezePreset({
    id: 'anthropic',
    name: 'Anthropic Claude',
    category: 'direct',
    protocol: 'anthropic-messages',
    defaultBaseUrl: 'https://api.anthropic.com',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'anthropic',
    description: 'Anthropic 官方 Claude API（原生 Messages 协议）',
    sampleModels: [
      { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4', contextWindow: 200000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 3.0, outputPricePer1M: 15.0 },
      { id: 'claude-opus-4-20250514', label: 'Claude Opus 4', contextWindow: 200000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 15.0, outputPricePer1M: 75.0 },
      { id: 'claude-3-7-sonnet-20250219', label: 'Claude 3.7 Sonnet', contextWindow: 200000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 3.0, outputPricePer1M: 15.0 },
      { id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku', contextWindow: 200000, tags: ['vision', 'tools'], inputPricePer1M: 0.8, outputPricePer1M: 4.0 },
    ],
  }),
  freezePreset({
    id: 'gemini',
    name: 'Google Gemini',
    category: 'direct',
    protocol: 'gemini-native',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'gemini',
    description: 'Google AI Studio / Gemini 原生 API（超长上下文与多模态）',
    sampleModels: [
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', contextWindow: 1048576, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 1.25, outputPricePer1M: 10.0 },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', contextWindow: 1048576, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 0.15, outputPricePer1M: 0.6 },
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', contextWindow: 1048576, tags: ['vision', 'tools'], inputPricePer1M: 0.1, outputPricePer1M: 0.4 },
    ],
  }),
  freezePreset({
    id: 'deepseek',
    name: 'DeepSeek',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'provider-balance-api',
    defaultQuotaAdapterId: 'deepseek-balance',
    icon: 'deepseek',
    description: 'DeepSeek 官方 API（支持实时余额直查）',
    sampleModels: [
      { id: 'deepseek-chat', label: 'DeepSeek-V3 (Chat)', contextWindow: 65536, tags: ['tools'], inputPricePer1M: 0.27, outputPricePer1M: 1.1 },
      { id: 'deepseek-reasoner', label: 'DeepSeek-R1 (Reasoner)', contextWindow: 65536, tags: ['reasoning'], inputPricePer1M: 0.55, outputPricePer1M: 2.19 },
    ],
  }),
  freezePreset({
    id: 'openrouter',
    name: 'OpenRouter',
    category: 'gateway',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'provider-balance-api',
    defaultQuotaAdapterId: 'openrouter-credits',
    icon: 'openrouter',
    description: 'OpenRouter 多模型聚合网关（支持 Credits 余额查询与免费模型）',
    sampleModels: [
      { id: 'openai/gpt-4o-mini', label: 'GPT-4o Mini (OR)', contextWindow: 128000, tags: ['vision', 'tools'], inputPricePer1M: 0.15, outputPricePer1M: 0.6 },
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4 (OR)', contextWindow: 200000, tags: ['vision', 'reasoning', 'tools'], inputPricePer1M: 3.0, outputPricePer1M: 15.0 },
      { id: 'deepseek/deepseek-chat-v3-0324:free', label: 'DeepSeek V3 Free', contextWindow: 131072, tags: ['free', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
    ],
  }),
  freezePreset({
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    category: 'gateway',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'provider-balance-api',
    defaultQuotaAdapterId: 'siliconflow-info',
    icon: 'siliconflow',
    description: '硅基流动国内高速开源模型 API（支持账户余额直查）',
    sampleModels: [
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek-V3', contextWindow: 65536, tags: ['tools'], inputPricePer1M: 0.28, outputPricePer1M: 1.1 },
      { id: 'deepseek-ai/DeepSeek-R1', label: 'DeepSeek-R1', contextWindow: 65536, tags: ['reasoning'], inputPricePer1M: 0.55, outputPricePer1M: 2.2 },
      { id: 'Qwen/Qwen2.5-72B-Instruct', label: 'Qwen2.5-72B-Instruct', contextWindow: 32768, tags: ['tools'], inputPricePer1M: 0.58, outputPricePer1M: 0.58 },
      { id: 'Qwen/Qwen2.5-7B-Instruct', label: 'Qwen2.5-7B (Free)', contextWindow: 32768, tags: ['free', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
    ],
  }),
  freezePreset({
    id: 'groq',
    name: 'Groq',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'groq',
    description: 'Groq LPU 超低延迟推理 API（适合极速槽位与分诊）',
    sampleModels: [
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B', contextWindow: 128000, tags: ['tools'], inputPricePer1M: 0.59, outputPricePer1M: 0.79 },
      { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant', contextWindow: 128000, tags: ['tools'], inputPricePer1M: 0.05, outputPricePer1M: 0.08 },
      { id: 'qwen-qwq-32b', label: 'QwQ-32B', contextWindow: 131072, tags: ['reasoning', 'tools'], inputPricePer1M: 0.29, outputPricePer1M: 0.39 },
    ],
  }),
  freezePreset({
    id: 'xai',
    name: 'xAI Grok',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.x.ai/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'xai',
    description: 'xAI 官方 Grok API（OpenAI 兼容接口）',
    sampleModels: [
      { id: 'grok-3', label: 'Grok 3', contextWindow: 131072, tags: ['tools'], inputPricePer1M: 3.0, outputPricePer1M: 15.0 },
      { id: 'grok-3-mini', label: 'Grok 3 Mini', contextWindow: 131072, tags: ['reasoning', 'tools'], inputPricePer1M: 0.3, outputPricePer1M: 0.5 },
      { id: 'grok-2-vision-1212', label: 'Grok 2 Vision', contextWindow: 32768, tags: ['vision', 'tools'], inputPricePer1M: 2.0, outputPricePer1M: 10.0 },
    ],
  }),
  freezePreset({
    id: 'qwen',
    name: '通义千问 DashScope',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'qwen',
    description: '阿里云百炼 DashScope（Qwen / QwQ / Qwen-VL 系列）',
    sampleModels: [
      { id: 'qwen-max', label: 'Qwen-Max', contextWindow: 32768, tags: ['tools'], inputPricePer1M: 0.33, outputPricePer1M: 1.33 },
      { id: 'qwen-plus', label: 'Qwen-Plus', contextWindow: 131072, tags: ['tools'], inputPricePer1M: 0.11, outputPricePer1M: 0.28 },
      { id: 'qwen-turbo', label: 'Qwen-Turbo', contextWindow: 1000000, tags: ['tools'], inputPricePer1M: 0.04, outputPricePer1M: 0.08 },
      { id: 'qwq-plus', label: 'QwQ-Plus', contextWindow: 131072, tags: ['reasoning'], inputPricePer1M: 0.22, outputPricePer1M: 0.66 },
      { id: 'qwen-vl-max', label: 'Qwen-VL-Max', contextWindow: 32768, tags: ['vision'], inputPricePer1M: 0.42, outputPricePer1M: 1.25 },
    ],
  }),
  freezePreset({
    id: 'moonshot',
    name: 'Moonshot Kimi',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'provider-balance-api',
    defaultQuotaAdapterId: 'moonshot-balance',
    icon: 'moonshot',
    description: '月之暗面 Kimi 官方 API（支持账户余额直查）',
    sampleModels: [
      { id: 'kimi-latest', label: 'Kimi Latest', contextWindow: 131072, tags: ['vision', 'tools'], inputPricePer1M: 0.28, outputPricePer1M: 1.4 },
      { id: 'moonshot-v1-32k', label: 'Moonshot v1 32K', contextWindow: 32768, tags: ['tools'], inputPricePer1M: 0.33, outputPricePer1M: 0.33 },
      { id: 'moonshot-v1-8k', label: 'Moonshot v1 8K', contextWindow: 8192, tags: ['tools'], inputPricePer1M: 0.17, outputPricePer1M: 0.17 },
    ],
  }),
  freezePreset({
    id: 'zhipu',
    name: '智谱 BigModel (GLM)',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'zhipu',
    description: '智谱 AI BigModel 开放平台（GLM-4 / GLM-4V / 免费 Flash 模型）',
    sampleModels: [
      { id: 'glm-4-plus', label: 'GLM-4-Plus', contextWindow: 128000, tags: ['tools'], inputPricePer1M: 0.7, outputPricePer1M: 0.7 },
      { id: 'glm-4-flash', label: 'GLM-4-Flash (Free)', contextWindow: 128000, tags: ['free', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'glm-4v-plus', label: 'GLM-4V-Plus', contextWindow: 8192, tags: ['vision'], inputPricePer1M: 0.56, outputPricePer1M: 0.56 },
    ],
  }),
  freezePreset({
    id: 'volcengine',
    name: '火山方舟 Doubao',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'volcengine',
    description: '字节跳动火山方舟 Ark API（豆包 1.5 Pro / Thinking / 满血 DeepSeek）',
    sampleModels: [
      { id: 'doubao-1-5-pro-32k-250115', label: 'Doubao 1.5 Pro 32K', contextWindow: 32768, tags: ['tools'], inputPricePer1M: 0.11, outputPricePer1M: 0.28 },
      { id: 'doubao-1-5-thinking-pro-250415', label: 'Doubao 1.5 Thinking Pro', contextWindow: 128000, tags: ['reasoning', 'tools'], inputPricePer1M: 0.55, outputPricePer1M: 2.2 },
      { id: 'deepseek-r1-250120', label: 'DeepSeek-R1 (Ark)', contextWindow: 65536, tags: ['reasoning'], inputPricePer1M: 0.55, outputPricePer1M: 2.2 },
    ],
  }),
  freezePreset({
    id: 'mistral',
    name: 'Mistral AI',
    category: 'direct',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'mistral',
    description: 'Mistral 官方 API（Mistral Large / Small / Codestral 代码模型）',
    sampleModels: [
      { id: 'mistral-large-latest', label: 'Mistral Large', contextWindow: 128000, tags: ['tools'], inputPricePer1M: 2.0, outputPricePer1M: 6.0 },
      { id: 'mistral-small-latest', label: 'Mistral Small', contextWindow: 128000, tags: ['tools'], inputPricePer1M: 0.1, outputPricePer1M: 0.3 },
      { id: 'codestral-latest', label: 'Codestral', contextWindow: 256000, tags: ['tools'], inputPricePer1M: 0.3, outputPricePer1M: 0.9 },
    ],
  }),
  freezePreset({
    id: 'ollama',
    name: 'Ollama (本地模型)',
    category: 'local',
    protocol: 'ollama-native',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    requiresApiKey: false,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'ollama',
    description: '本地或局域网 Ollama 推理服务（免 API Key，自动拉取 /api/tags 模型）',
    sampleModels: [
      { id: 'qwen2.5:14b', label: 'Qwen2.5 14B (Local)', contextWindow: 32768, tags: ['free', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'deepseek-r1:14b', label: 'DeepSeek-R1 14B (Local)', contextWindow: 32768, tags: ['free', 'reasoning'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'llama3.2:latest', label: 'Llama 3.2 (Local)', contextWindow: 131072, tags: ['free', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
    ],
  }),
  freezePreset({
    id: 'cli-acp-bridge',
    name: '本地 CLI / ACP 桥接',
    category: 'local',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:8788/v1',
    requiresApiKey: false,
    supportsTools: false,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'terminal',
    description: '通过本地 CLI/ACP OpenAI 兼容桥接（如 agy acp / codex / claude / opencode bridge）零配置接入模型',
    sampleModels: [
      { id: 'agy-acp/default', label: 'Antigravity ACP', contextWindow: 200000, tags: ['reasoning'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'codex/gpt-5', label: 'Codex CLI', contextWindow: 200000, tags: ['reasoning'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'claude-code/sonnet', label: 'Claude Code CLI', contextWindow: 200000, tags: ['vision', 'reasoning'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'opencode/default', label: 'OpenCode CLI', contextWindow: 128000, tags: [], inputPricePer1M: 0, outputPricePer1M: 0 },
    ],
  }),
  freezePreset({
    id: 'lmstudio',
    name: 'LM Studio (本地桌面)',
    category: 'local',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    requiresApiKey: false,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'server',
    description: '本地 LM Studio OpenAI 兼容服务（默认端口 1234，免 API Key 自动拉取已加载模型）',
    sampleModels: [
      { id: 'qwen2.5-coder-14b-instruct', label: 'Qwen2.5 Coder 14B', contextWindow: 32768, tags: ['free', 'tools'], inputPricePer1M: 0, outputPricePer1M: 0 },
      { id: 'deepseek-r1-distill-qwen-14b', label: 'DeepSeek-R1 Distill 14B', contextWindow: 32768, tags: ['free', 'reasoning'], inputPricePer1M: 0, outputPricePer1M: 0 },
    ],
  }),
  freezePreset({
    id: 'litellm',
    name: 'LiteLLM Proxy',
    category: 'gateway',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:4000',
    requiresApiKey: true,
    adminExtension: 'litellm-admin',
    defaultQuotaMode: 'gateway-admin-api',
    defaultQuotaAdapterId: 'litellm-key-info',
    icon: 'litellm',
    description: '自建 LiteLLM 统一代理网关（支持 /model/info 同步与 /key/info 预算监控）',
    sampleModels: [],
  }),
  freezePreset({
    id: 'newapi',
    name: 'New-API / One-API',
    category: 'gateway',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:3000/v1',
    requiresApiKey: true,
    adminExtension: 'newapi-admin',
    defaultQuotaMode: 'gateway-admin-api',
    defaultQuotaAdapterId: 'newapi-self',
    icon: 'newapi',
    description: '自建 New-API / One-API 聚合分发网关（支持 /api/user/self 额度查询）',
    sampleModels: [],
  }),
  freezePreset({
    id: 'cliproxyapi',
    name: 'CLIProxyAPI',
    category: 'gateway',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:8317/v1',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'terminal',
    description: '本地 CLIProxyAPI 代理网关（将订阅 CLI 暴露为 OpenAI 兼容接口）',
    sampleModels: [],
  }),
  freezePreset({
    id: 'vllm',
    name: 'vLLM / SGLang / llama.cpp',
    category: 'local',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:8000/v1',
    requiresApiKey: false,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'server',
    description: '本地或自建高性能 OpenAI 兼容推理服务器（vLLM / SGLang / llama.cpp）',
    sampleModels: [],
  }),
  freezePreset({
    id: 'custom',
    name: '自定义厂商 / 网关',
    category: 'custom',
    protocol: 'openai-chat',
    defaultBaseUrl: '',
    requiresApiKey: true,
    adminExtension: 'none',
    defaultQuotaMode: 'local-metering',
    icon: 'sliders',
    description: '自定义任意符合 5 大标准协议的模型接口或中转站',
    sampleModels: [],
  }),
]);

const PRESET_BY_ID = new Map(MODEL_PROVIDER_PRESETS.map((p) => [p.id, p]));

export function getProviderPreset(id) {
  const key = String(id || '').trim().toLowerCase();
  return PRESET_BY_ID.get(key) || null;
}

export function isValidWireProtocol(protocol) {
  return VALID_WIRE_PROTOCOL_SET.has(String(protocol || '').trim().toLowerCase());
}

export function inferModelTags(modelId = '', existingTags = [], opts = {}) {
  const tags = new Set(
    (Array.isArray(existingTags) ? existingTags : [])
      .map((t) => String(t || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const presetId = String(
    typeof opts === 'string'
      ? opts
      : opts?.presetId || opts?.provider?.presetId || opts?.provider?.preset_id || ''
  )
    .trim()
    .toLowerCase();
  const isCliAcpBridge =
    presetId === 'cli-acp-bridge' ||
    opts?.supportsTools === false ||
    opts?.provider?.supportsTools === false;
  if (isCliAcpBridge) {
    tags.delete('tools');
  }

  const id = String(modelId || '').trim().toLowerCase();
  if (!id) return [...tags];

  if (
    /(?:vision|vl|4o|4\.1|gpt-5|gpt-6|claude-3|claude-4|claude-sonnet|claude-opus|gemini|pixtral|llava|minicpm-v|kimi-latest|grok-2-vision)/i.test(
      id
    )
  ) {
    tags.add('vision');
  }
  if (
    /(?:reasoner|r1|qwq|thinking|\bo1\b|\bo3\b|\bo4\b|codex|gpt-5|gpt-6|gemini-2\.5|gemini-4|claude-3-7|claude-sonnet-4|claude-opus-4|grok-3-mini)/i.test(
      id
    )
  ) {
    tags.add('reasoning');
  }
  if (/(?::free|-free$|\bfree\b|glm-4-flash)/i.test(id)) {
    tags.add('free');
  }
  if (
    !isCliAcpBridge &&
    !/(?:embedding|embed|tts|whisper|dall-e|imagen|moderation|rerank|bge-)/i.test(id) &&
    tags.size === 0
  ) {
    tags.add('tools');
  }
  return [...tags];
}
