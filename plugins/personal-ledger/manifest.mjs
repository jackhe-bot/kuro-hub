/**
 * Kuro Hub 内置插件：Personal Ledger（往来账 · 二级 PIN 保护）
 */

export default {
  schemaVersion: 2,
  id: 'personal-ledger',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '往来账 Personal Ledger',
  description: '个人人情、借贷与分组往来账本，强制受二级 PIN 锁与防爆破退避机制保护。',
  category: 'personal',
  defaultEnabled: false,

  provides: ['personal.ledger'],
  consumes: [],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'personal',
    items: [
      {
        viewId: 'ledger',
        name: '往来账',
        shortName: '往来账',
        order: 20,
        aliases: ['personal-ledger', 'accounting', 'finance'],
        icon: {
          type: 'lucide',
          value: 'wallet',
          tone: 'indigo',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/ledger.js',
        },
      },
    ],
  },

  homeWidgets: [],

  mcp: {
    enabledByDefault: false,
    mode: 'native',
    namespace: 'personal_ledger',
    systemHint: '用于管理受二级 PIN 锁保护的个人往来账。未解锁会话不得读写明细；所有修改需确认金额与往来对象。',
    legacyToolPrefixes: ['personal_ledger_'],
    policy: {
      scopeKey: 'personal_ledger',
      defaultRoles: ['chief', 'office'],
      maxOutputChars: 10000,
    },
    tools: [
      {
        name: 'personal_ledger_lock',
        description: '查询账本 PIN 锁状态或主动锁定账本会话',
        riskLevel: 'write',
      },
      {
        name: 'personal_ledger_manage',
        description: '在已解锁状态下查询汇总、记账、维护分类/往来分组及导出账单',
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
      preferredRoles: ['chief', 'office'],
      keywords: ['往来账', '账本', '借贷', '人情账', 'ledger', '收支'],
    },
  },

  configSchema: [
    {
      key: 'pinAutoLockMinutes',
      label: '二级密码自动锁定时间（分钟）',
      type: 'number',
      required: false,
      secret: false,
      default: 15,
      min: 1,
      max: 240,
      description: '往来账解锁后自动重新锁定时间（分钟）；二级密码本身请在「往来账」页面顶部安全按钮中设置或修改。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/personal/ledger/lock-status',
    method: 'GET',
    timeoutMs: 5000,
  },
};
