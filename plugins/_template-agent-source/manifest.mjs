/**
 * Kuro Hub 参考样板：可定制的 Agent 主动交互插件（邮件 / 工单 / Webhook 通用桥接）
 *
 * 适用场景：
 * - 将任意外部通知源（如邮箱、工单系统、代码平台 MR/PR、CI 告警、Webhook 聚合器）接入 Kuro Hub；
 * - 零侵入接入 Agent 主动巡检（proactiveSource）、收件箱交互卡片（inboxActions）与 MCP 工具；
 * - 通过 `redlines` 明确界定不可越权的红线动作，保障高敏操作必须经过人工审批。
 *
 * 使用方式：
 * 1. 复制本目录到 `extensions/<your-source-id>/`，替换 `id`、`namespace` 与接口路径；
 * 2. 或直接将等效 JSON 清单粘贴到 Kuro Hub Web UI 的插件导入向导。
 */

export default {
  schemaVersion: 2,
  id: 'template-agent-source',
  version: '1.0.0',
  protocol: 'http-service',

  name: '通用事件源桥接（Agent 主动样板）',
  description: '演示如何通过 http-action-bridge 将外部邮件、工单或 Webhook 系统接入 Agent 主动巡检与收件箱审批流。',
  category: 'ai',
  defaultEnabled: false,

  provides: ['agent.proactive-source', 'external.inbox-bridge'],
  consumes: ['secret-store', 'inbox-host', 'agent-runtime'],
  requires: ['inbox-host'],

  nav: {
    zone: 'hidden',
    items: [],
  },

  homeWidgets: [
    {
      id: 'template-agent-source-queue',
      title: '外部待办事件',
      defaultEnabled: false,
      slot: 'main-right',
      order: 60,
      size: 'md',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'event-list',
      dataEndpoint: '/api/plugins/template-agent-source/events?status=open&limit=6',
      clickTargetView: 'agent-inbox',
      refresh: {
        intervalMs: 60000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'onlyHighPriority',
          label: '仅显示高优先级事件',
          type: 'boolean',
          default: false,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: false,
    mode: 'http-action-bridge',
    namespace: 'agent_source',
    systemHint: '用于检索外部邮件/工单/Webhook 事件并起草处理建议。严禁在未经用户确认的情况下对外发送邮件、关闭工单或执行破坏性变更。',
    legacyToolPrefixes: [],
    policy: {
      scopeKey: 'external_agent_source',
      defaultRoles: ['chief', 'office'],
      maxOutputChars: 12000,
    },
    connection: {
      baseUrlConfigKey: 'bridgeBaseUrl',
      authType: 'bearer',
      secretConfigKey: 'bridgeApiToken',
      timeoutMs: 15000,
    },
    tools: [
      {
        name: 'agent_source_list_events',
        description: '按状态与时间窗口拉取外部未处理事件（邮件/工单/告警）',
        riskLevel: 'read',
        inputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['open', 'snoozed', 'resolved'], default: 'open' },
            limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
            since: { type: 'string', description: 'ISO-8601 起始时间戳' },
          },
          additionalProperties: false,
        },
      },
      {
        name: 'agent_source_get_detail',
        description: '获取单条外部事件的完整正文、上下文线程与附件摘要',
        riskLevel: 'read',
        inputSchema: {
          type: 'object',
          properties: {
            eventId: { type: 'string', description: '外部事件唯一标识' },
          },
          required: ['eventId'],
          additionalProperties: false,
        },
      },
      {
        name: 'agent_source_create_draft',
        description: '针对指定事件生成回复草稿（不会自动对外发送）',
        riskLevel: 'write',
        inputSchema: {
          type: 'object',
          properties: {
            eventId: { type: 'string' },
            body: { type: 'string', description: '草稿正文内容' },
          },
          required: ['eventId', 'body'],
          additionalProperties: false,
        },
      },
      {
        name: 'agent_source_send_reply',
        description: '向外部系统正式发送回复或更新状态（受红线保护，须人工审批）',
        riskLevel: 'high_risk',
        requiresConfirmation: true,
        inputSchema: {
          type: 'object',
          properties: {
            eventId: { type: 'string' },
            draftId: { type: 'string' },
            confirmToken: { type: 'string', description: '用户审批后签发的一次性确认令牌' },
          },
          required: ['eventId', 'draftId'],
          additionalProperties: false,
        },
      },
    ],
    actions: [
      {
        toolName: 'agent_source_list_events',
        method: 'GET',
        path: '/v1/events',
        riskLevel: 'read',
        queryParams: ['status', 'limit', 'since'],
      },
      {
        toolName: 'agent_source_get_detail',
        method: 'GET',
        path: '/v1/events/{{eventId}}',
        riskLevel: 'read',
      },
      {
        toolName: 'agent_source_create_draft',
        method: 'POST',
        path: '/v1/events/{{eventId}}/drafts',
        riskLevel: 'write',
        bodyFields: ['body'],
      },
      {
        toolName: 'agent_source_send_reply',
        method: 'POST',
        path: '/v1/events/{{eventId}}/send',
        riskLevel: 'high_risk',
        requiresConfirmation: true,
        bodyFields: ['draftId', 'confirmToken'],
      },
    ],
  },

  agent: {
    proactiveSource: {
      enabledByDefault: true,
      sourceId: 'generic-event-source',
      label: '外部事件主动巡检',
      pollIntervalMs: 180000,
      endpoint: '/v1/events?status=open&unread=true',
      dedupeKey: 'eventId',
      titleField: 'subject',
      summaryField: 'snippet',
      severityField: 'priority',
      defaultSeverity: 'normal',
      triagePrompt: '阅读事件摘要与发件来源，判断紧急程度并归类为：立即处理 / 生成草稿 / 稍后提醒 / 自动折叠。',
      autoFoldRules: {
        ignoreCategories: ['newsletter', 'marketing', 'automated-receipt'],
        maxAutoFoldPerCycle: 30,
      },
    },
    inboxActions: [
      {
        id: 'draft_reply',
        label: '让助理起草回复',
        riskLevel: 'write',
        requiresConfirmation: false,
        dispatchRole: 'office',
        promptTemplate: '请读取事件 {{eventId}} 的完整上下文，并起草一份礼貌、简洁的回复草稿（仅保存草稿，不要发送）。',
      },
      {
        id: 'approve_and_send',
        label: '确认并发送回复',
        riskLevel: 'high_risk',
        requiresConfirmation: true,
        toolName: 'agent_source_send_reply',
      },
      {
        id: 'snooze_2h',
        label: '2 小时后提醒',
        riskLevel: 'write',
        requiresConfirmation: false,
        method: 'POST',
        path: '/v1/events/{{eventId}}/snooze',
        payload: { minutes: 120 },
      },
      {
        id: 'ignore_sender',
        label: '折叠此类通知',
        riskLevel: 'write',
        requiresConfirmation: false,
        method: 'POST',
        path: '/v1/events/{{eventId}}/mute',
      },
    ],
    routing: {
      preferredRoles: ['chief', 'office'],
      keywords: ['邮件', '工单', '告警', '收件箱', 'webhook', 'ticket', 'mail'],
    },
    // 红线约束：注入给 Agent 运行时与审批网关的硬性安全边界
    redlines: [
      {
        id: 'no-auto-external-send',
        rule: '严禁在未获得用户显式审批前调用 agent_source_send_reply 对外发送任何消息或邮件。',
        appliesToTools: ['agent_source_send_reply'],
        enforcement: 'require_human_approval',
      },
      {
        id: 'no-secret-echo',
        rule: '严禁在回复草稿或群聊摘要中回显第三方 Webhook Secret、OAuth Token 或凭据片段。',
        appliesToTools: ['agent_source_create_draft', 'agent_source_send_reply'],
        enforcement: 'redact_and_block',
      },
      {
        id: 'no-bulk-close',
        rule: '单次巡检禁止批量关闭或删除未读高优先级事件，仅允许生成提案等待人工确认。',
        appliesToTools: ['agent_source_list_events'],
        enforcement: 'proposal_only',
      },
    ],
  },

  configSchema: [
    {
      key: 'bridgeBaseUrl',
      env: 'AGENT_SOURCE_BRIDGE_URL',
      label: '桥接服务地址',
      type: 'url',
      required: true,
      secret: false,
      default: '',
      description: '外部邮件/工单/Webhook 桥接服务的基础地址（如 http://mail-bridge:8080）。',
    },
    {
      key: 'bridgeApiToken',
      env: 'AGENT_SOURCE_BRIDGE_TOKEN',
      label: '桥接访问令牌',
      type: 'string',
      required: true,
      secret: true,
      vaultCategory: 'token',
      default: '',
      description: '用于调用桥接服务 API 的 Bearer Token，推荐由 Vault 托管。',
    },
    {
      key: 'webhookSecret',
      env: 'AGENT_SOURCE_WEBHOOK_SECRET',
      label: 'Webhook 签名密钥',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'token',
      default: '',
      description: '启用推送模式时用于校验 HMAC-SHA256 签名。',
    },
    {
      key: 'pollIntervalSec',
      env: 'AGENT_SOURCE_POLL_SEC',
      label: '轮询间隔（秒）',
      type: 'number',
      required: false,
      secret: false,
      default: 180,
      description: '主动巡检引擎拉取新事件的时间间隔。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/plugins/template-agent-source/health',
    method: 'GET',
    timeoutMs: 5000,
  },
};
