/**
 * Kuro Hub 内置插件：Model Gateway（多模型网关与自适应配额引擎）
 */

export default {
  schemaVersion: 2,
  id: 'model-gateway',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '模型网关 Model Gateway',
  description: '统一管理多厂商大语言模型提供商、模型槽位路由、降级策略与实时额度消耗监测。',
  category: 'ai',
  defaultEnabled: true,

  provides: ['llm-gateway', 'quota-hub'],
  consumes: ['secret-store'],
  requires: [],

  nav: {
    zone: 'settings-tab',
    items: [
      {
        viewId: 'settings-model-gateway',
        zone: 'settings-tab',
        name: '模型网关与槽位',
        shortName: '模型网关',
        order: 20,
        aliases: ['model-gateway', 'llm-providers'],
        icon: {
          type: 'lucide',
          value: 'cpu',
          tone: 'indigo',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/settings.js',
          tab: 'model-gateway',
          entry: '/js/components/plugin-panels/model-gateway-settings-panel.js',
        },
      },
      {
        viewId: 'agent-usage',
        zone: 'chat-sidebar',
        name: '额度与用量',
        shortName: '用量',
        order: 30,
        aliases: ['usage', 'quota', 'model-usage'],
        icon: {
          type: 'lucide',
          value: 'activity',
          tone: 'blue',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/agent-usage.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'quota-kpi',
      title: '模型额度与健康',
      defaultEnabled: true,
      slot: 'hero-kpi',
      order: 10,
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'stat-kpi',
      dataEndpoint: '/api/model-gateway/quotas',
      clickTargetView: 'agent-usage',
      refresh: {
        intervalMs: 60000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'warnThresholdPct',
          label: '额度预警阈值（%）',
          type: 'number',
          default: 20,
          min: 5,
          max: 80,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'model_gateway',
    systemHint: '用于查询当前已配置的模型供应商、可用模型清单与实时配额消耗，辅助调度与成本分析。',
    legacyToolPrefixes: ['model_gateway_'],
    policy: {
      scopeKey: 'read',
      defaultRoles: ['chief', 'guardian', 'operator', 'reviewer'],
      maxOutputChars: 10000,
    },
    tools: [
      {
        name: 'list_providers',
        description: '列举已接入的模型供应商、连通性状态与启停标记（密钥脱敏）',
        riskLevel: 'read',
      },
      {
        name: 'list_models',
        description: '查询所有已启用模型及其所属槽位（主对话、轻量归纳、代码推理等）',
        riskLevel: 'read',
      },
      {
        name: 'get_quotas',
        description: '获取各模型通道的实时剩余额度、Token 统计与限流告警',
        riskLevel: 'read',
      },
    ],
    actions: [],
    connection: null,
  },

  agent: {
    proactiveSource: null,
    inboxActions: [],
    routing: {
      preferredRoles: ['chief', 'operator'],
      keywords: ['模型', '配额', 'quota', 'token', '用量', '模型网关', 'provider', 'llm'],
    },
  },

  settingsUI: {
    tabs: ['mcp', 'overview'],
    customPanels: [
      {
        id: 'model-gateway-panel',
        label: '模型网关与槽位',
        icon: 'cpu',
        order: 10,
        entry: '/js/components/plugin-panels/model-gateway-settings-panel.js',
        description: '管理多厂商模型供应商、模型槽位路由、降级策略与实时额度（与系统设置共享同一面板）。',
      },
    ],
  },

  configSchema: [],

  backupPaths: [],

  health: {
    endpoint: '/api/model-gateway/providers',
    method: 'GET',
    timeoutMs: 8000,
  },

  registerCapabilities(capabilityBus, ctx) {
    const modelGateway = ctx.hostServices?.modelGateway;
    if (!modelGateway) return;
    capabilityBus.register('llm-gateway', modelGateway, { pluginId: 'model-gateway', priority: 100 });
    capabilityBus.register('quota-hub', modelGateway, { pluginId: 'model-gateway', priority: 100 });
  },
};
