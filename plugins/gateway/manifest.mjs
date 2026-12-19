/**
 * Kuro Hub 内置插件：Service Gateway（内置反向代理与统一认证服务网关）
 */

export default {
  schemaVersion: 2,
  id: 'gateway',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '服务网关 Service Gateway',
  description: '内置同域反向代理与统一登录网关，将后端自托管 Web 服务挂载至受控路由并统计访问流量。',
  category: 'infra',
  defaultEnabled: true,

  provides: ['service-gateway'],
  consumes: [],
  requires: [],

  nav: {
    zone: 'hidden',
    items: [],
  },

  homeWidgets: [
    {
      id: 'gateway-traffic',
      title: '网关请求趋势',
      defaultEnabled: false,
      slot: 'main-left',
      order: 30,
      size: 'md',
      allowedSizes: ['sm', 'md', 'lg'],
      renderMode: 'declarative',
      template: 'sparkline-chart',
      dataEndpoint: '/api/gateway/routes',
      clickTargetView: 'openlucky',
      refresh: {
        intervalMs: 30000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'windowHours',
          label: '统计时间窗（小时）',
          type: 'number',
          default: 24,
          min: 1,
          max: 168,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'gateway',
    systemHint: '用于查看或管理内置 Service Gateway 代理路由表；增删修改网关路由属于高危网络变更。',
    legacyToolPrefixes: ['gateway_'],
    policy: {
      scopeKey: 'high_risk',
      defaultRoles: ['operator'],
      maxOutputChars: 8000,
    },
    tools: [
      {
        name: 'gateway_routes_list',
        description: '列举所有内置服务网关的代理路由、目标上游与鉴权模式',
        riskLevel: 'read',
      },
      {
        name: 'gateway_route_manage',
        description: '创建、更新或删除服务网关路由规则（高危网络控制）',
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
      preferredRoles: ['operator', 'guardian'],
      keywords: ['网关', 'gateway', '代理路由', '转发', '上游服务'],
    },
  },

  configSchema: [],

  backupPaths: [],

  health: {
    endpoint: '/api/gateway/routes',
    method: 'GET',
    timeoutMs: 5000,
  },
};
