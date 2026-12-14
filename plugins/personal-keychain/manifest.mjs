/**
 * Kuro Hub 内置插件：个人钥匙串 Keychain（物理隔离存储 · 独立二级密码锁 · 零明文 MCP）
 */

import { getMasterKey } from './server/crypto.mjs';
import {
  ensureKeychainSchema,
  ensureSyncSchema,
  getSyncSourceConfig,
  KEYCHAIN_SCHEMA_SQL,
} from './server/store.mjs';
import { executeBitwardenSync } from './server/bitwarden-sync.mjs';
import { handleKeychainRoutes } from './server/routes.mjs';
import { createKeychainMcpTools } from './server/mcp-tools.mjs';

export default {
  schemaVersion: 2,
  id: 'personal-keychain',
  version: '1.1.0',
  protocol: 'native-fullstack',

  name: '个人钥匙串 Keychain',
  description:
    '物理隔离的个人登录账号、密码与密钥管家：独立二级密码锁、防窥工作台、Bitwarden/Vaultwarden 直连同步、品牌图标定制与零明文 MCP。',
  category: 'personal',
  defaultEnabled: true,

  provides: ['personal.keychain'],
  consumes: [],
  requires: [],

  storage: {
    mode: 'data-root',
  },

  migrations: [
    {
      version: 1,
      name: 'init_personal_keychain_schema',
      sql: KEYCHAIN_SCHEMA_SQL,
    },
    {
      version: 2,
      name: 'add_bitwarden_sync_and_item_icons',
      up(sqliteDb) {
        ensureSyncSchema(sqliteDb);
      },
    },
  ],

  jobs: [
    {
      id: 'bitwarden-auto-sync',
      intervalMs: 5 * 60 * 1000,
      runOnBoot: false,
      async run(pluginCtx) {
        const pluginDb = pluginCtx?.pluginDb;
        const baseDir = pluginCtx?.storage?.baseDir;
        if (!pluginDb || !baseDir) return;
        ensureKeychainSchema(pluginDb);
        const masterKey = getMasterKey(baseDir);
        const cfg = getSyncSourceConfig(pluginDb, masterKey, 'bitwarden');
        if (!cfg.configured || !cfg.enabled || !cfg.autoSyncEnabled) return;
        const intervalMs = Math.max(15, Number(cfg.syncIntervalMinutes) || 360) * 60 * 1000;
        const lastMs = cfg.lastSyncAt ? Date.parse(cfg.lastSyncAt) : 0;
        if (Number.isFinite(lastMs) && lastMs > 0 && Date.now() - lastMs < intervalMs) {
          return;
        }
        await executeBitwardenSync({
          pluginDb,
          masterKey,
          actor: 'scheduler:bitwarden',
        });
      },
    },
  ],

  routePrefixes: ['/api/personal/keychain'],
  handleRoute: handleKeychainRoutes,

  async healthCheck(pluginCtx) {
    const row = pluginCtx.pluginDb.prepare('SELECT COUNT(*) AS cnt FROM keychain_items').get();
    const pinRow = pluginCtx.pluginDb.prepare('SELECT pin_hash FROM keychain_pin_state WHERE id = 1').get();
    return {
      status: 'healthy',
      detail: `items=${Number(row?.cnt || 0)}, pinConfigured=${Boolean(pinRow?.pin_hash)}`,
    };
  },

  nav: {
    zone: 'panel-group',
    group: 'personal',
    items: [
      {
        viewId: 'keychain',
        name: '钥匙串',
        shortName: '钥匙串',
        order: 30,
        aliases: ['personal-keychain', 'passwords', 'keychain'],
        icon: { type: 'lucide', value: 'key-round', tone: 'teal' },
        badge: null,
        render: {
          mode: 'native-esm',
          entry: '/plugin-assets/personal-keychain/view.js',
          styles: ['/plugin-assets/personal-keychain/style.css'],
        },
      },
    ],
  },

  homeWidgets: [],

  mcp: {
    enabledByDefault: true,
    mode: 'in-process',
    namespace: 'keychain',
    systemHint:
      '用于零明文检索与协助管理个人钥匙串：只能检索元数据或提交待用户批准的保存提案；代理调用 HTTP 接口使用 keychain_broker_http；严禁要求用户透露明文密码。',
    policy: {
      scopeKey: 'plugin:personal-keychain',
      defaultRoles: ['chief', 'guardian'],
      maxOutputChars: 8000,
    },
    tools: createKeychainMcpTools(),
  },

  agent: {
    proactiveSource: null,
    inboxActions: [],
    routing: {
      preferredRoles: ['chief', 'guardian'],
      keywords: ['钥匙串', '密码', '账号', '凭据', 'keychain', 'token', 'ssh', '恢复码'],
    },
  },

  backupPaths: [],
};
