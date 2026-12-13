/**
 * Kuro Hub Plugin Manifest V2 — 完整开发者脚手架模板
 *
 * 使用说明：
 * 1. 复制本目录至 `plugins/<your-id>/`（内置）或 `extensions/<your-id>/`（私有/第三方扩展）。
 * 2. 将 `id` 修改为全局唯一的小写短横线标识，并选择适配的 `protocol`。
 * 3. 按需删减未使用的区块（如无首页卡片可设 `homeWidgets: []`，无侧栏入口可设 `nav.zone = 'hidden'`）。
 * 4. 执行 `node --check manifest.mjs` 校验 ESM 语法，确保零外部依赖。
 */

export default {
  schemaVersion: 2,
  id: 'example-plugin',
  version: '1.0.0',

  // 可选协议：
  // - 'native-fullstack' : 同进程原生全栈插件（含后端路由与前端视图）
  // - 'http-service'     : 语言无关 HTTP 微服务插件（通过 HTTP Action Bridge 对接）
  // - 'iframe-embed'     : 受控安全 iframe 嵌入的外部 Web 系统
  // - 'mcp-only'         : 纯 MCP 工具提供者（无独立 UI 视图）
  // - 'declarative-card' : 纯声明式首页卡片插件
  protocol: 'http-service',

  name: '示例插件',
  description: 'Kuro Hub Plugin Manifest V2 完整字段参考模板，覆盖能力声明、导航、首页卡片、MCP、Agent 与配置模式。',

  // 推荐分类：'security' | 'ai' | 'workspace' | 'personal' | 'infra' | 'observability' | 'ops' | 'custom'
  category: 'custom',
  defaultEnabled: false,

  // 能力图谱声明：用于插件间解耦依赖与按需激活
  provides: ['example.service'],
  consumes: ['secret-store'],
  requires: [],

  // 导航注册配置
  nav: {
    // 可选区域：'chat-sidebar' | 'panel-group' | 'panel-bottom' | 'settings-tab' | 'hidden'
    zone: 'panel-group',
    // 当 zone === 'panel-group' 时生效：'workspace' | 'personal' | 'infra' | 'custom'
    group: 'workspace',
    items: [
      {
        viewId: 'example-plugin',
        name: '示例插件',
        shortName: '示例',
        order: 90,
        aliases: ['example', 'sample-plugin'],
        icon: {
          // type: 'lucide' | 'svg' | 'iconhub' | 'emoji'
          type: 'lucide',
          value: 'puzzle',
          // tone: 'teal' | 'blue' | 'indigo' | 'purple' | 'amber' | 'rose' | 'green' | 'slate'
          tone: 'blue',
        },
        // 可选动态角标：{ type: 'count' | 'dot' | 'status', sourceEndpoint: '/api/...' } 或 null
        badge: {
          type: 'count',
          sourceEndpoint: '/api/plugins/example-plugin/badge',
        },
        // 渲染方式：
        // - { type: 'native-view', module: '/js/views/example.js' }
        // - { type: 'iframe', urlConfigKey: 'embedUrl', sandbox: 'allow-same-origin allow-scripts allow-forms' }
        // - { type: 'declarative', layout: 'dashboard' }
        render: {
          type: 'iframe',
          urlConfigKey: 'baseUrl',
          sandbox: 'allow-same-origin allow-scripts allow-forms',
        },
      },
    ],
  },

  // 首页工作台卡片声明
  homeWidgets: [
    {
      id: 'example-kpi',
      title: '示例服务状态',
      defaultEnabled: false,
      // 可选槽位：'hero-kpi' | 'main-left' | 'main-right' | 'full-bottom'
      slot: 'hero-kpi',
      order: 90,
      // 尺寸：'sm' | 'md' | 'lg' | 'full'
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      // renderMode: 'declarative' | 'native-widget' | 'iframe-card'
      renderMode: 'declarative',
      // 当 renderMode === 'declarative' 时的内置模板：
      // 'stat-kpi' | 'quick-links' | 'sparkline-chart' | 'event-list' | 'status-grid'
      template: 'stat-kpi',
      dataEndpoint: '/api/plugins/example-plugin/summary',
      clickTargetView: 'example-plugin',
      refresh: {
        intervalMs: 30000,
        onFocus: true,
      },
      // 用户可在首页自定义卡片属性时使用的字段模式
      userPropsSchema: [
        {
          key: 'showOffline',
          label: '显示离线条目',
          type: 'boolean',
          default: true,
        },
        {
          key: 'limit',
          label: '最大展示条数',
          type: 'number',
          default: 5,
          min: 1,
          max: 20,
        },
      ],
    },
  ],

  // MCP 工具暴露与权限策略
  mcp: {
    enabledByDefault: false,
    // mode: 'native' | 'http-action-bridge' | 'streamable-http' | 'stdio' | 'disabled'
    mode: 'http-action-bridge',
    namespace: 'example',
    systemHint: '用于查询和操作示例外部服务。调用写操作前应确认目标对象 ID。',
    legacyToolPrefixes: [],
    policy: {
      // 角色权限矩阵中的独立作用域键（或复用核心作用域 'read' / 'write' / 'high_risk'）
      scopeKey: 'example_service',
      defaultRoles: ['chief', 'operator'],
      maxOutputChars: 8000,
    },
    // 当 mode === 'streamable-http' 或 'http-action-bridge' 时的连接声明
    connection: {
      baseUrlConfigKey: 'baseUrl',
      authType: 'bearer',
      secretConfigKey: 'apiToken',
      timeoutMs: 12000,
    },
    // 声明式工具列表（可用于 MCP 目录索引与文档生成）
    tools: [
      {
        name: 'example_status',
        description: '查询示例服务当前健康状态与关键指标',
        riskLevel: 'read',
        inputSchema: {
          type: 'object',
          properties: {
            verbose: { type: 'boolean', description: '是否返回详细诊断信息' },
          },
          additionalProperties: false,
        },
      },
    ],
    // 当 mode === 'http-action-bridge' 时，可将工具直接映射到上游 HTTP 接口
    actions: [
      {
        toolName: 'example_status',
        method: 'GET',
        path: '/api/status',
        riskLevel: 'read',
        queryParams: ['verbose'],
      },
    ],
  },

  // Agent 主动巡检、收件箱动作与路由引导
  agent: {
    proactiveSource: {
      enabledByDefault: false,
      sourceId: 'example-monitor',
      label: '示例异常巡检',
      pollIntervalMs: 300000,
      endpoint: '/api/plugins/example-plugin/events',
      dedupeKey: 'eventId',
      severityField: 'severity',
      defaultSeverity: 'info',
    },
    inboxActions: [
      {
        id: 'acknowledge',
        label: '标记已阅',
        riskLevel: 'write',
        requiresConfirmation: false,
        method: 'POST',
        path: '/api/events/{{eventId}}/ack',
      },
      {
        id: 'trigger_remediation',
        label: '执行修复动作',
        riskLevel: 'high_risk',
        requiresConfirmation: true,
        method: 'POST',
        path: '/api/events/{{eventId}}/remediate',
      },
    ],
    routing: {
      preferredRoles: ['chief', 'operator'],
      keywords: ['示例', 'example', '插件状态'],
    },
  },

  // 配置项模式：驱动插件设置表单、环境变量映射与 Vault 密钥绑定
  configSchema: [
    {
      key: 'baseUrl',
      env: 'EXAMPLE_PLUGIN_URL',
      label: '服务基础地址',
      type: 'url',
      required: true,
      secret: false,
      default: '',
      description: '示例服务的内部 HTTP/HTTPS 地址，例如 http://example-service:9000',
    },
    {
      key: 'apiToken',
      env: 'EXAMPLE_PLUGIN_TOKEN',
      label: 'API 访问令牌',
      type: 'string',
      required: true,
      secret: true,
      vaultCategory: 'api_key',
      default: '',
      description: '建议通过 Vault 密钥库托管，勿明文写入仓库。',
    },
    {
      key: 'pollIntervalSec',
      env: 'EXAMPLE_PLUGIN_POLL_SEC',
      label: '巡检周期（秒）',
      type: 'number',
      required: false,
      secret: false,
      default: 300,
      description: '主动巡检间隔，最小 30 秒。',
    },
  ],

  // 备份管理器需纳入快照的数据相对路径（相对于 DATA_DIR）
  backupPaths: [],

  // 健康检查声明
  health: {
    endpoint: '/api/plugins/example-plugin/health',
    method: 'GET',
    timeoutMs: 5000,
  },
};
