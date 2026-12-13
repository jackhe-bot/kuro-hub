/**
 * Kuro Hub 内置插件：Mesh（Headscale / Tailscale 私有组网控制面）
 */

export default {
  schemaVersion: 2,
  id: 'mesh',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '组网 Mesh',
  description: 'Headscale / Tailscale 设备在线拓扑、子网路由审批、策略分流预览、Split DNS 与 Pre-Auth Key 管理。',
  category: 'infra',
  defaultEnabled: false,

  provides: ['mesh.headscale'],
  consumes: ['secret-store'],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'infra',
    items: [
      {
        viewId: 'mesh',
        name: '组网 Mesh',
        shortName: '组网',
        order: 30,
        aliases: ['headscale', 'tailscale', 'vpn'],
        icon: {
          type: 'lucide',
          value: 'network',
          tone: 'purple',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/mesh.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'mesh-kpi',
      title: 'Mesh 组网拓扑',
      defaultEnabled: true,
      slot: 'hero-kpi',
      order: 40,
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'stat-kpi',
      dataEndpoint: '/api/mesh/overview',
      clickTargetView: 'mesh',
      refresh: {
        intervalMs: 30000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'highlightPendingRoutes',
          label: '高亮待审批子网路由',
          type: 'boolean',
          default: true,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: false,
    mode: 'native',
    namespace: 'mesh',
    systemHint: '用于查看 Headscale 节点在线状态、IP 分配、路由审批与 Pre-Auth Key；删除节点或修改全局路由属高危操作。',
    legacyToolPrefixes: ['mesh_'],
    policy: {
      scopeKey: 'write',
      defaultRoles: ['chief', 'guardian', 'operator'],
      maxOutputChars: 12000,
    },
    tools: [
      {
        name: 'mesh_overview',
        description: '获取 Headscale 用户、节点在线状态、已批准/待批准路由及有效预授权密钥概览',
        riskLevel: 'read',
      },
      {
        name: 'mesh_node_rename',
        description: '重命名指定的 Mesh 组网节点展示名称',
        riskLevel: 'write',
      },
      {
        name: 'mesh_admin',
        description: '审批/撤销子网路由、签发或吊销 Pre-Auth Key 及移除离线节点（高危）',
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
      keywords: ['mesh', 'headscale', 'tailscale', '组网', '子网路由', 'split dns', 'preauth'],
    },
  },

  configSchema: [
    {
      key: 'headscaleUrl',
      env: 'HEADSCALE_URL',
      label: 'Headscale API 地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: 'Headscale 管理接口地址，例如 http://headscale:8080。',
    },
    {
      key: 'headscaleControlUrl',
      env: 'HEADSCALE_CONTROL_URL',
      label: 'Headscale 外部控制面 URL',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '客户端执行 `tailscale up --login-server=...` 使用的公网控制地址。',
    },
    {
      key: 'headscaleApiKey',
      env: 'HEADSCALE_API_KEY',
      label: 'Headscale API Key',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'api_key',
      default: '',
      description: '用于调用 Headscale gRPC-Gateway API，支持 HEADSCALE_API_KEY_FILE 或 Vault 托管。',
    },
    {
      key: 'headplanePublicUrl',
      env: 'HEADPLANE_PUBLIC_URL',
      label: '外部面板跳转链接',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选外部 Headplane 控制台地址。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/mesh/overview',
    method: 'GET',
    timeoutMs: 8000,
  },
};
