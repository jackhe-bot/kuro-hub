/**
 * Kuro Hub 内置插件：OpenLucky（反向代理、SSL 证书与配置快照）
 */

export default {
  schemaVersion: 2,
  id: 'openlucky',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '反代与证书 OpenLucky',
  description: 'OpenLucky 公网/内网配对反代规则管理、SSL 证书自动续期监测、DDNS 状态与写前自动快照回滚。',
  category: 'infra',
  defaultEnabled: true,

  provides: ['reverse-proxy', 'reverse-proxy.openlucky'],
  consumes: ['secret-store'],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'infra',
    items: [
      {
        viewId: 'openlucky',
        name: '反代与证书',
        shortName: '反代证书',
        order: 40,
        aliases: ['reverse-proxy', 'proxy', 'certs', 'ssl'],
        icon: {
          type: 'lucide',
          value: 'globe',
          tone: 'green',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/openlucky.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'openlucky-kpi',
      title: '反代与证书健康',
      defaultEnabled: true,
      slot: 'hero-kpi',
      order: 50,
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'stat-kpi',
      dataEndpoint: '/api/openlucky/overview',
      clickTargetView: 'openlucky',
      refresh: {
        intervalMs: 60000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'certWarnDays',
          label: '证书临期提醒天数',
          type: 'number',
          default: 14,
          min: 3,
          max: 60,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'openlucky',
    systemHint: '用于巡检 OpenLucky 反向代理规则、SSL 证书有效期与 DDNS 状态。所有规则变更前必须先触发写前快照备份。',
    legacyToolPrefixes: ['openlucky_'],
    policy: {
      scopeKey: 'write',
      defaultRoles: ['chief', 'guardian', 'operator'],
      maxOutputChars: 14000,
    },
    tools: [
      {
        name: 'openlucky_overview',
        description: '读取 OpenLucky 反代规则组、配对域名、SSL 证书到期状态、DDNS 与备份摘要',
        riskLevel: 'read',
      },
      {
        name: 'openlucky_backup',
        description: '立即创建一份 OpenLucky 当前配置快照并存入本地备份目录',
        riskLevel: 'write',
      },
      {
        name: 'openlucky_site_save',
        description: '新建或更新成对的公网/内网站点反代条目（自动写前快照）',
        riskLevel: 'write',
      },
      {
        name: 'openlucky_rule_save',
        description: '保存或调整指定 Web 服务规则集与上游地址',
        riskLevel: 'write',
      },
      {
        name: 'openlucky_cert_manage',
        description: '检查证书自动续期策略或触发临期证书续期校验',
        riskLevel: 'write',
      },
      {
        name: 'openlucky_waf_delete',
        description: '删除反代规则或切换关联 WAF 保护模式（高危）',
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
      keywords: ['openlucky', '反代', '反向代理', '证书', 'ssl', 'ddns', '域名映射'],
    },
  },

  configSchema: [
    {
      key: 'openluckyUrl',
      env: 'OPENLUCKY_URL',
      label: 'OpenLucky 管理接口地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: 'OpenLucky 实例 HTTP 管理地址，例如 http://openlucky.example.internal:16601。',
    },
    {
      key: 'openluckyUsername',
      env: 'OPENLUCKY_USERNAME',
      label: '管理员账号',
      type: 'string',
      required: false,
      secret: false,
      default: '',
      description: '用于鉴权登录 OpenLucky 控制面的用户名。',
    },
    {
      key: 'openluckyPassword',
      env: 'OPENLUCKY_PASSWORD',
      label: '管理员密码',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'password',
      default: '',
      description: '建议通过 Vault 密钥库托管，避免明文配置。',
    },
    {
      key: 'openluckyPublicUrl',
      env: 'OPENLUCKY_PUBLIC_URL',
      label: '外部控制台链接',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选用于快捷打开原生 OpenLucky Web 面板。',
    },
    {
      key: 'lanAuthHeader',
      env: 'OPENLUCKY_LAN_AUTH_HEADER',
      label: '内网免登透传头',
      type: 'string',
      required: false,
      secret: false,
      default: 'X-Lan-Auth-Bypass',
      description: '反代配对规则中用于标识受信内网请求的自定义 HTTP 请求头名称。',
    },
  ],

  backupPaths: ['backups/openlucky/'],

  health: {
    endpoint: '/api/openlucky/overview',
    method: 'GET',
    timeoutMs: 10000,
  },

  registerCapabilities(capabilityBus, ctx) {
    const openlucky = ctx.hostServices?.openlucky;
    if (!openlucky) return;
    capabilityBus.register(
      'reverse-proxy',
      {
        getOverview: () => {
          if (ctx.isPluginEnabled?.('openlucky') === false) return null;
          return openlucky.getOverview();
        },
      },
      { pluginId: 'openlucky', priority: 100 }
    );
  },
};
