/**
 * Kuro Hub 内置插件：WAF（ModSecurity / Coraza 应用防火墙联动与攻击异常主动巡检）
 */

export default {
  schemaVersion: 2,
  id: 'waf',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '应用防火墙 WAF',
  description: 'ModSecurity / Coraza 边缘安全防护状态监测、路由保护同步与高频攻击拦截异常主动告警。',
  category: 'infra',
  defaultEnabled: false,

  provides: ['waf.modsecurity'],
  consumes: ['secret-store'],
  requires: [],

  nav: {
    zone: 'hidden',
    items: [],
  },

  homeWidgets: [
    {
      id: 'waf-kpi',
      title: 'WAF 防护与拦截',
      defaultEnabled: false,
      slot: 'hero-kpi',
      order: 60,
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'stat-kpi',
      dataEndpoint: '/api/openlucky/waf',
      clickTargetView: 'openlucky',
      refresh: {
        intervalMs: 30000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'attackSpikeThreshold',
          label: '单位窗口拦截告警阈值',
          type: 'number',
          default: 20,
          min: 1,
          max: 1000,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: false,
    mode: 'native',
    namespace: 'waf',
    systemHint: '用于查询 WAF 健康状态、受保护站点映射及攻击拦截事件；关闭或绕过 WAF 防护属于高危安全变更。',
    legacyToolPrefixes: ['waf_'],
    policy: {
      scopeKey: 'high_risk',
      defaultRoles: ['guardian', 'operator'],
      maxOutputChars: 10000,
    },
    tools: [
      {
        name: 'waf_status',
        description: '查询 WAF 引擎健康状态、路由映射列表与近期拦截统计',
        riskLevel: 'read',
      },
      {
        name: 'waf_sync_routes',
        description: '将受保护站点映射同步至上游 WAF 引擎并验证重载结果',
        riskLevel: 'write',
      },
      {
        name: 'waf_toggle_protection',
        description: '开启或关闭指定域名的 WAF 拦截模式（高危安全操作）',
        riskLevel: 'high_risk',
      },
    ],
    actions: [],
    connection: null,
  },

  agent: {
    proactiveSource: {
      enabledByDefault: true,
      sourceId: 'waf-attack-anomaly-monitor',
      label: 'WAF 攻击异常主动巡检',
      pollIntervalMs: 120000,
      endpoint: '/api/openlucky/waf',
      dedupeKey: 'dedupe_hash',
      severityField: 'severity',
      defaultSeverity: 'warning',
      triagePrompt: '分析 WAF 拦截日志中的来源 IP、目标域名、触发规则 ID 与命中频率，区分常规扫描与定向攻击并给出处置建议。',
    },
    inboxActions: [
      {
        id: 'inspect_waf_logs',
        label: '前往日志中心排查',
        riskLevel: 'read',
        requiresConfirmation: false,
        navigateView: 'logs',
      },
      {
        id: 'dispatch_guardian_triage',
        label: '交由安全守卫研判',
        riskLevel: 'read',
        requiresConfirmation: false,
        dispatchRole: 'guardian',
        promptTemplate: '请结合 WAF 攻击事件 {{eventId}} 与近期安全日志，评估攻击面并给出加固建议（禁止自动关闭防护）。',
      },
    ],
    routing: {
      preferredRoles: ['guardian', 'operator'],
      keywords: ['waf', '防火墙', 'modsecurity', '攻击', '拦截', 'sqli', 'xss', '扫描', 'cc'],
    },
  },

  configSchema: [
    {
      key: 'wafHealthUrl',
      env: 'WAF_HEALTH_URL',
      label: 'WAF 健康检查地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: 'WAF 引擎内置健康探针 URL。',
    },
    {
      key: 'wafPublicUrl',
      env: 'WAF_PUBLIC_URL',
      label: 'WAF 外部控制台链接',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选外部安全面板访问地址。',
    },
    {
      key: 'wafRoutesFile',
      env: 'WAF_ROUTES_FILE',
      label: 'WAF 路由映射文件路径',
      type: 'string',
      required: false,
      secret: false,
      default: '',
      description: 'WAF 边缘路由配置文件路径（由宿主机卷共享挂载）。',
    },
    {
      key: 'wafSyncUrl',
      env: 'WAF_SYNC_URL',
      label: '路由热同步接口 URL',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '修改站点保护状态后触发上游 WAF 配置重载的回调地址。',
    },
    {
      key: 'wafSyncToken',
      env: 'WAF_SYNC_TOKEN',
      label: '路由同步鉴权令牌',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'token',
      default: '',
      description: '调用 `WAF_SYNC_URL` 时的 Bearer 密钥，推荐由 Vault 托管。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/openlucky/waf',
    method: 'GET',
    timeoutMs: 8000,
  },
};
