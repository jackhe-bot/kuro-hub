/**
 * Kuro Hub 内置插件：Logs（统一日志中心与审计聚合器）
 */

export default {
  schemaVersion: 2,
  id: 'logs',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '日志中心 Logs',
  description: '统一汇聚安全拦截与反代报错、模块任务执行、MCP 工具与密钥调用及全站操作审计日志。',
  category: 'observability',
  defaultEnabled: true,

  provides: ['log-aggregator'],
  consumes: [],
  requires: [],

  nav: {
    zone: 'panel-bottom',
    items: [
      {
        viewId: 'logs',
        name: '日志中心',
        shortName: '日志',
        order: 10,
        aliases: ['audit', 'security-logs', 'events'],
        icon: {
          type: 'lucide',
          value: 'shield-alert',
          tone: 'amber',
        },
        badge: {
          type: 'count',
          sourceEndpoint: '/api/logs/overview',
        },
        render: {
          type: 'native-view',
          module: '/js/views/logs.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'logs-kpi',
      title: '异常与审计动态',
      defaultEnabled: true,
      slot: 'hero-kpi',
      order: 70,
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'stat-kpi',
      dataEndpoint: '/api/logs/overview',
      clickTargetView: 'logs',
      refresh: {
        intervalMs: 30000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'onlyErrors',
          label: '仅统计错误与安全告警',
          type: 'boolean',
          default: true,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'logs',
    systemHint: '用于统一检索安全事件、工具调用审计、任务执行日志及置顶重要线索；清空或裁剪历史日志属于高危操作。',
    legacyToolPrefixes: ['logs_', 'audit_'],
    policy: {
      scopeKey: 'read',
      defaultRoles: ['chief', 'guardian', 'operator', 'reviewer'],
      maxOutputChars: 14000,
    },
    tools: [
      {
        name: 'logs_query',
        description: '按模块、级别、关键词与时间范围检索统一日志流',
        riskLevel: 'read',
      },
      {
        name: 'audits_list',
        description: '分页查询管理员与 AI 角色的后台操作审计记录',
        riskLevel: 'read',
      },
      {
        name: 'logs_pin',
        description: '置顶或取消置顶重点安全事件与排障线索',
        riskLevel: 'write',
      },
      {
        name: 'logs_cleanup',
        description: '预览并按保留策略清理或裁剪过期日志与已确认安全事件（高危）',
        riskLevel: 'high_risk',
      },
    ],
    actions: [],
    connection: null,
  },

  agent: {
    proactiveSource: null,
    inboxActions: [],
    routing: {
      preferredRoles: ['guardian', 'operator', 'reviewer'],
      keywords: ['日志', '审计', '报错', 'logs', 'audit', '安全事件', '调用记录'],
    },
  },

  configSchema: [
    {
      key: 'logRetentionDays',
      label: '普通异常日志保留天数',
      type: 'number',
      required: false,
      secret: false,
      default: 7,
      min: 1,
      max: 30,
      description: '自动清理超出天数的普通异常（1~30 天），安全攻击记录永久留存。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/logs/overview',
    method: 'GET',
    timeoutMs: 5000,
  },
};
