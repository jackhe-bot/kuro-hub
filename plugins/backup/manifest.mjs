/**
 * Kuro Hub 内置插件：Backup（零依赖加密整站快照与自动灾备恢复）
 */

export default {
  schemaVersion: 2,
  id: 'backup',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '快照与备份 Backup',
  description: '零外部依赖的整站快照引擎，自动收集核心数据库与已启用插件声明的 backupPaths，支持定时归档、加密导出与恢复前预览保护。',
  category: 'ops',
  defaultEnabled: true,

  provides: ['snapshot-backup'],
  consumes: [],
  requires: [],

  nav: {
    zone: 'settings-tab',
    items: [
      {
        viewId: 'settings-backup',
        name: '备份与快照',
        shortName: '备份',
        order: 30,
        aliases: ['backup', 'snapshots', 'restore'],
        icon: {
          type: 'lucide',
          value: 'hard-drive-download',
          tone: 'green',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/settings.js',
          tab: 'backup',
          entry: '/js/components/plugin-panels/backup-settings-panel.js',
        },
      },
    ],
  },

  homeWidgets: [],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'backup',
    systemHint: '用于查看整站快照列表、自动备份计划或触发手工快照；执行整站恢复属于极高危操作，必须人工在 Web UI 完成预览确认。',
    legacyToolPrefixes: ['backup_'],
    policy: {
      scopeKey: 'write',
      defaultRoles: ['chief', 'guardian', 'operator'],
      maxOutputChars: 8000,
    },
    tools: [
      {
        name: 'backup_status',
        description: '获取历史快照清单、最近一次自动备份结果与保留策略',
        riskLevel: 'read',
      },
      {
        name: 'backup_create',
        description: '立即创建一份包含 SQLite 数据库与各插件 backupPaths 的手工快照',
        riskLevel: 'write',
      },
      {
        name: 'backup_schedule_update',
        description: '调整自动快照的启停状态、频率（daily/every3days/weekly）、执行小时与保留份数',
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
      preferredRoles: ['operator', 'guardian', 'chief'],
      keywords: ['备份', '快照', '恢复', 'backup', 'snapshot', 'restore', '灾备'],
    },
  },

  settingsUI: {
    tabs: ['mcp', 'overview'],
    customPanels: [
      {
        id: 'backup-panel',
        label: '快照与定时备份',
        icon: 'hard-drive-download',
        order: 10,
        entry: '/js/components/plugin-panels/backup-settings-panel.js',
        description: '创建/下载/恢复整站加密快照并管理定时自动备份计划（停用本插件时后台自动快照将同步暂停）。',
      },
    ],
  },

  configSchema: [],

  backupPaths: ['hub-snapshots/'],

  health: {
    endpoint: '/api/backup/status',
    method: 'GET',
    timeoutMs: 5000,
  },
};
