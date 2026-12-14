/**
 * Kuro Hub 内置插件：Secret Vault（密钥保险库与零信任代理）
 */

export default {
  schemaVersion: 2,
  id: 'vault',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '密钥保险库 Vault',
  description: 'AES-256-GCM 静态加密密钥库、短期租约签发（Secret Lease）与零明文出站 HTTP 代理（Secret Broker）。',
  category: 'security',
  defaultEnabled: true,

  provides: ['secret-store', 'secret-lease', 'secret-broker'],
  consumes: [],
  requires: [],

  nav: {
    zone: 'chat-sidebar',
    items: [
      {
        viewId: 'agent-vault',
        name: '密钥保险库',
        shortName: 'Vault',
        order: 40,
        aliases: ['secret-vault', 'secrets', 'vault'],
        icon: {
          type: 'lucide',
          value: 'lock-keyhole',
          tone: 'amber',
        },
        badge: {
          type: 'count',
          sourceEndpoint: '/api/vault/requests?status=pending',
        },
        render: {
          type: 'native-view',
          module: '/js/views/agent-vault.js',
        },
      },
    ],
  },

  homeWidgets: [],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'vault',
    systemHint: '用于零信任密钥管理：默认仅枚举密钥元数据、提交凭据录入申请或通过代理转发请求；签发短期租约仅限安全守卫角色（guardian）。',
    legacyToolPrefixes: ['vault_'],
    policy: {
      scopeKey: 'vault_lease',
      defaultRoles: ['guardian'],
      maxOutputChars: 6000,
    },
    tools: [
      {
        name: 'vault_list',
        legacyAlias: 'vault_list_keys',
        description: '列举密钥库中的键名、分类、脱敏预览与风险等级（绝不返回明文）',
        riskLevel: 'read',
      },
      {
        name: 'vault_request',
        legacyAlias: 'vault_request_secret',
        description: '向管理员发起缺失密钥的录入申请（在 UI 中弹出待审批录入卡片）',
        riskLevel: 'write',
      },
      {
        name: 'vault_lease_issue',
        legacyAlias: 'vault_issue_lease',
        description: '为已授权目标签发带 TTL 与审计记录的一次性短期密钥租约（极高敏）',
        riskLevel: 'vault_lease',
      },
      {
        name: 'vault_http_request',
        description: '通过零明文 Secret Broker 代发已注入凭据的受控 HTTP 请求，防止明文进入模型上下文',
        riskLevel: 'write',
      },
    ],
    actions: [],
    connection: null,
  },

  agent: {
    proactiveSource: null,
    inboxActions: [
      {
        id: 'fulfill_secret_request',
        label: '前往 Vault 录入密钥',
        riskLevel: 'write',
        requiresConfirmation: false,
        navigateView: 'agent-vault',
      },
    ],
    routing: {
      preferredRoles: ['guardian', 'chief'],
      keywords: ['密钥', '凭据', 'vault', 'secret', 'token', '租约', '密码库'],
    },
  },

  configSchema: [
    {
      key: 'masterKey',
      env: 'VAULT_MASTER_KEY',
      label: 'Vault 主密钥',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'other',
      default: '',
      description: '可选外部主密钥（64 位十六进制或 32 字节 Base64）；未设置时自动在 DATA_DIR/.vault.key 生成并持久化。',
    },
    {
      key: 'masterKeyFile',
      env: 'VAULT_MASTER_KEY_FILE',
      label: '主密钥文件路径',
      type: 'string',
      required: false,
      secret: false,
      default: '',
      description: '从挂载密钥文件读取主密钥，优先级高于明文环境变量。',
    },
  ],

  backupPaths: ['.vault.key'],

  health: {
    endpoint: '/api/vault/secrets',
    method: 'GET',
    timeoutMs: 5000,
  },

  registerCapabilities(capabilityBus, ctx) {
    const vault = ctx.hostServices?.vault || ctx.vault;
    if (!vault) return;
    capabilityBus.register('secret-store', vault, { pluginId: 'vault', priority: 100 });
    capabilityBus.register('secret-lease', vault, { pluginId: 'vault', priority: 100 });
    capabilityBus.register('secret-broker', vault, { pluginId: 'vault', priority: 100 });
  },
};
