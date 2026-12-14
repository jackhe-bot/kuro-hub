/**
 * Kuro Hub 内置插件：Portal（门户导航与快捷服务入口）
 */

export default {
  schemaVersion: 2,
  id: 'portal',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '门户导航 Portal',
  description: '卡片化管理自托管服务分组、快捷入口、首页置顶槽位与反向代理条目一键导入。',
  category: 'workspace',
  defaultEnabled: true,

  provides: ['portal-nav', 'portal-icon-refs'],
  consumes: ['icon-provider', 'reverse-proxy'],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'workspace',
    items: [
      {
        viewId: 'homepage',
        name: 'Homepage 管理',
        shortName: '门户',
        order: 10,
        aliases: ['portal', 'bookmarks', 'links'],
        icon: {
          type: 'lucide',
          value: 'layout-grid',
          tone: 'teal',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/homepage.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'portal-quick-links',
      title: '常用服务入口',
      defaultEnabled: true,
      slot: 'main-left',
      order: 10,
      size: 'lg',
      allowedSizes: ['md', 'lg', 'full'],
      renderMode: 'declarative',
      template: 'quick-links',
      dataEndpoint: '/api/portal/status',
      clickTargetView: 'homepage',
      refresh: {
        intervalMs: 120000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'groupFilter',
          label: '限定显示的分组名称',
          type: 'string',
          default: '',
        },
        {
          key: 'columns',
          label: '每行列数',
          type: 'number',
          default: 4,
          min: 2,
          max: 6,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'portal',
    systemHint: '用于查询或增量维护门户导航分组与服务快捷卡片，避免覆盖无关分组配置。',
    legacyToolPrefixes: ['portal_'],
    policy: {
      scopeKey: 'write',
      defaultRoles: ['chief', 'operator'],
      maxOutputChars: 12000,
    },
    tools: [
      {
        name: 'portal_get',
        description: '读取当前门户分组、快捷服务卡片清单及配置修订号',
        riskLevel: 'read',
      },
      {
        name: 'portal_upsert_item',
        description: '新增或更新单个门户服务卡片（自动匹配图标与跳转地址）',
        riskLevel: 'write',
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
      keywords: ['门户', '导航', 'homepage', 'portal', '快捷入口', '书签'],
    },
  },

  configSchema: [
    {
      key: 'baseUrl',
      env: 'BASE_URL',
      label: '门户外部基准地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '用于生成门户分享链接与相对入口跳转的规范化站点前缀。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/portal/status',
    method: 'GET',
    timeoutMs: 5000,
  },

  registerCapabilities(capabilityBus, ctx) {
    const listRefs = ctx.hostServices?.listPortalIconRefs;
    const rewriteRefs = ctx.hostServices?.rewritePortalIconRefs;
    if (typeof listRefs !== 'function' || typeof rewriteRefs !== 'function') return;
    capabilityBus.register(
      'portal-icon-refs',
      {
        listServices: () => (ctx.isPluginEnabled?.('portal') !== false ? listRefs(ctx.db) : []),
        rewriteIconRefs: (oldUrls, newUrl) =>
          ctx.isPluginEnabled?.('portal') !== false ? rewriteRefs(ctx.db, oldUrls, newUrl) : 0,
      },
      { pluginId: 'portal', priority: 100 }
    );
  },
};
