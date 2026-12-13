/**
 * Kuro Hub 内置插件：VPS & Subscriptions（VPS 节点探针、配额追踪与 Clash 订阅/分流工坊）
 */

export default {
  schemaVersion: 2,
  id: 'vps-sub',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '订阅与规则 VPS Sub',
  description: 'VPS 节点连通性探针、月度流量配额采集、Clash 订阅聚合分发与可视化分流规则工坊。',
  category: 'infra',
  defaultEnabled: false,

  provides: ['vps.nodes', 'clash.subscriptions'],
  consumes: ['secret-store'],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'infra',
    items: [
      {
        viewId: 'vps-sub',
        name: '订阅与规则',
        shortName: '订阅规则',
        order: 20,
        aliases: ['vps', 'subscriptions', 'rules', 'clash'],
        icon: {
          type: 'lucide',
          value: 'layers',
          tone: 'purple',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/vps-sub.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'vps-kpi',
      title: 'VPS 与订阅状态',
      defaultEnabled: true,
      slot: 'hero-kpi',
      order: 30,
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'stat-kpi',
      dataEndpoint: '/api/vps/nodes',
      clickTargetView: 'vps-sub',
      refresh: {
        intervalMs: 60000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'quotaWarnPct',
          label: '流量预警阈值（%）',
          type: 'number',
          default: 80,
          min: 50,
          max: 99,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: false,
    mode: 'native',
    namespace: 'vps_sub',
    systemHint: '用于巡检 VPS 节点在线状态、流量配额、Clash 订阅链接与分流规则模板；删除节点或重置订阅属于高危操作。',
    legacyToolPrefixes: ['vps_', 'subscriptions_', 'rules_'],
    policy: {
      scopeKey: 'write',
      defaultRoles: ['chief', 'operator'],
      maxOutputChars: 14000,
    },
    tools: [
      {
        name: 'vps_nodes_list',
        description: '列出所有已纳管的 VPS 节点、探针延迟、流量配额与到期时间',
        riskLevel: 'read',
      },
      {
        name: 'subscriptions_list',
        description: '列举已生成的订阅配置、关联节点与客户端拉取设备记录',
        riskLevel: 'read',
      },
      {
        name: 'rules_list',
        description: '查询已启用的分流规则组与内置规则模板',
        riskLevel: 'read',
      },
      {
        name: 'vps_node_manage',
        description: '新增、更新或主动探测 VPS 节点信息',
        riskLevel: 'write',
      },
      {
        name: 'subscription_manage',
        description: '创建或调整 Clash 订阅参数与节点编排',
        riskLevel: 'write',
      },
      {
        name: 'rule_manage',
        description: '增改分流规则组条目与规则源',
        riskLevel: 'write',
      },
      {
        name: 'vps_sub_admin',
        description: '执行删除节点、吊销订阅令牌或清理设备等高危操作',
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
      preferredRoles: ['operator', 'chief'],
      keywords: ['vps', '订阅', 'clash', '节点', '流量', '分流规则', '配额'],
    },
  },

  configSchema: [
    {
      key: 'webhookSecret',
      env: 'WEBHOOK_SECRET',
      label: '流量上报 Webhook 密钥',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'token',
      default: '',
      description: '用于校验外部节点上报 `/api/webhook/usage` 与 `/api/webhook/usage-snapshot` 的签名令牌。',
    },
    {
      key: 'probeIntervalMin',
      env: 'PROBE_INTERVAL_MIN',
      label: '节点自动探测周期（分钟）',
      type: 'number',
      required: false,
      secret: false,
      default: 15,
      description: '后台定时对已启用 VPS 节点进行连通性与配额巡检的间隔（设 0 关闭）。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/vps/nodes',
    method: 'GET',
    timeoutMs: 8000,
  },
};
