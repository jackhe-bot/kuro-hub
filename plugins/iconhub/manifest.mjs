/**
 * Kuro Hub 内置插件：IconHub（自托管图标资产库）
 */

export default {
  schemaVersion: 2,
  id: 'iconhub',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: 'IconHub 图标库',
  description: '自托管图标资产管理中心，支持本地上传、远程抓取导入、去背优化与 /i/:slug 稳定直链分发。',
  category: 'workspace',
  defaultEnabled: true,

  provides: ['icon-provider'],
  consumes: ['portal-icon-refs'],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'workspace',
    items: [
      {
        viewId: 'iconhub',
        name: 'IconHub 图标库',
        shortName: '图标库',
        order: 20,
        aliases: ['icons', 'icon-library'],
        icon: {
          type: 'lucide',
          value: 'image',
          tone: 'teal',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/iconhub.js',
        },
      },
    ],
  },

  homeWidgets: [],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'iconhub',
    systemHint: '用于检索已托管的图标 slug 与直链，以便门户导航与插件卡片统一复用自托管图标资产。',
    legacyToolPrefixes: ['iconhub_'],
    policy: {
      scopeKey: 'read',
      defaultRoles: ['chief', 'operator', 'creator'],
      maxOutputChars: 8000,
    },
    tools: [
      {
        name: 'iconhub_list',
        description: '按关键词或分类检索已入库图标的 slug、格式与 /i/:slug 访问直链',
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
      preferredRoles: ['chief', 'creator'],
      keywords: ['图标', 'icon', 'iconhub', 'logo', '直链'],
    },
  },

  configSchema: [
    {
      key: 'engineUrl',
      env: 'ICONHUB_ENGINE_URL',
      label: '图标处理引擎地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选外部图标检索或裁剪处理引擎 HTTP 地址。',
    },
    {
      key: 'engineToken',
      env: 'ICONHUB_ENGINE_TOKEN',
      label: '图标引擎令牌',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'token',
      default: '',
      description: '调用外部图标处理引擎的鉴权令牌，支持 ICONHUB_ENGINE_TOKEN_FILE 或 Vault 托管。',
    },
  ],

  backupPaths: ['iconhub-icons/'],

  health: {
    endpoint: '/api/iconhub/status',
    method: 'GET',
    timeoutMs: 5000,
  },
};
