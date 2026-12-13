/**
 * Kuro Hub 内置插件：Agent Chat（多角色协同频道、统一收件箱与定时调度引擎）
 */

export default {
  schemaVersion: 2,
  id: 'agent-chat',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: 'AI 协同工作台 Agent Chat',
  description: '多角色协作频道、统一主动收件箱、Cron 定时任务引擎、产物管理与智能体配置中心。',
  category: 'ai',
  defaultEnabled: true,

  provides: ['agent-runtime', 'inbox-host', 'schedule-engine'],
  consumes: ['llm-gateway', 'mcp-hub'],
  requires: [],

  nav: {
    zone: 'chat-sidebar',
    items: [
      {
        viewId: 'agent-chat',
        name: '协同频道',
        shortName: '频道',
        order: 10,
        aliases: ['chat', 'channels', 'rooms'],
        icon: {
          type: 'lucide',
          value: 'message-square',
          tone: 'blue',
        },
        badge: {
          type: 'count',
          sourceEndpoint: '/api/agent-chat/bootstrap',
        },
        render: {
          type: 'native-view',
          module: '/js/views/agent-chat.js',
        },
      },
      {
        viewId: 'agent-inbox',
        name: '统一收件箱',
        shortName: '收件箱',
        order: 15,
        aliases: ['inbox', 'digest', 'agent-digest'],
        icon: {
          type: 'lucide',
          value: 'inbox',
          tone: 'teal',
        },
        badge: {
          type: 'count',
          sourceEndpoint: '/api/inbox/feed?unreadOnly=true',
        },
        render: {
          type: 'native-view',
          module: '/js/views/inbox.js',
        },
      },
      {
        viewId: 'agent-schedules',
        name: '定时任务',
        shortName: '定时',
        order: 20,
        aliases: ['schedules', 'cron'],
        icon: {
          type: 'lucide',
          value: 'clock',
          tone: 'teal',
        },
        badge: {
          type: 'count',
          sourceEndpoint: '/api/agent-chat/schedules/results?unreadOnly=true',
        },
        render: {
          type: 'native-view',
          module: '/js/views/agent-schedules.js',
        },
      },
      {
        viewId: 'agent-artifacts',
        name: '产物管理',
        shortName: '产物',
        order: 25,
        aliases: ['artifacts', 'files'],
        icon: {
          type: 'lucide',
          value: 'package',
          tone: 'indigo',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/agent-artifacts.js',
        },
      },
      {
        viewId: 'agent-settings',
        name: '智能体设置',
        shortName: '角色设置',
        order: 50,
        aliases: ['roles', 'agent-config'],
        icon: {
          type: 'lucide',
          value: 'bot',
          tone: 'purple',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/agent-settings.js',
        },
      },
    ],
  },

  homeWidgets: [],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'chat',
    systemHint: '提供协同频道状态查询、跨角色消息派发、定时任务管理、子代理会话协同与技能加载能力。',
    legacyToolPrefixes: ['chat_', 'schedule_', 'schedules_', 'hub_subagent_', 'hub_session_', 'skill_'],
    policy: {
      scopeKey: 'write',
      defaultRoles: ['chief', 'guardian', 'operator'],
      maxOutputChars: 16000,
    },
    tools: [
      {
        name: 'chat_status',
        description: '查看协同频道列表、在线角色与当前运行时连接状态',
        riskLevel: 'read',
      },
      {
        name: 'chat_dispatch',
        description: '向指定协作频道或角色发送任务指令与上下文消息',
        riskLevel: 'write',
      },
      {
        name: 'schedules_list',
        description: '列举已配置的 Cron 定时巡检与自动化计划',
        riskLevel: 'read',
      },
      {
        name: 'schedule_manage',
        description: '新建、修改、启停或立即触发定时任务',
        riskLevel: 'write',
      },
      {
        name: 'hub_subagent_spawn_or_reuse',
        description: '创建或复用指定角色的子代理协同线程',
        riskLevel: 'write',
      },
      {
        name: 'hub_session_list',
        description: '列出当前用户或协作频道的会话摘要',
        riskLevel: 'read',
      },
      {
        name: 'skill_list',
        description: '列举当前空间可用的 Agent 技能包定义',
        riskLevel: 'read',
      },
    ],
    actions: [],
    connection: null,
  },

  agent: {
    proactiveSource: {
      enabledByDefault: true,
      sourceId: 'assistant-open-loops',
      label: '待办闭环与简报引擎',
      pollIntervalMs: 300000,
      endpoint: '/api/assistant/proactive/events',
      dedupeKey: 'id',
      severityField: 'severity',
      defaultSeverity: 'info',
    },
    inboxActions: [
      {
        id: 'open_session',
        label: '在协同频道打开',
        riskLevel: 'read',
        requiresConfirmation: false,
        method: 'POST',
        path: '/api/assistant/notifications/open-session',
      },
      {
        id: 'fork_session',
        label: '派生新会话深入处理',
        riskLevel: 'write',
        requiresConfirmation: false,
        method: 'POST',
        path: '/api/assistant/notifications/fork-session',
      },
      {
        id: 'resolve_item',
        label: '标记为已解决',
        riskLevel: 'write',
        requiresConfirmation: false,
        method: 'POST',
        path: '/api/assistant/notifications/resolve',
      },
    ],
    routing: {
      preferredRoles: ['chief', 'office', 'operator', 'reviewer', 'developer', 'researcher', 'creator', 'guardian'],
      keywords: ['频道', '定时任务', 'cron', '收件箱', '产物', '简报', '助理', '子代理', '技能'],
    },
  },

  configSchema: [
    {
      key: 'agentArtifactsRoot',
      env: 'AGENT_ARTIFACTS_ROOT',
      label: '产物存储根目录',
      type: 'string',
      required: false,
      secret: false,
      default: '',
      description: '可选自定义 Agent 生成文件的持久化根目录。',
    },
    {
      key: 'agentArtifactsDisplayPath',
      env: 'AGENT_ARTIFACTS_DISPLAY_PATH',
      label: '产物展示路径前缀',
      type: 'string',
      required: false,
      secret: false,
      default: '',
      description: '在前端产物视图中向用户展示的逻辑路径提示。',
    },
    {
      key: 'enableScheduler',
      env: 'ENABLE_SCHEDULER',
      label: '启用后台定时调度器',
      type: 'boolean',
      required: false,
      secret: false,
      default: true,
      description: '控制是否运行内置 Cron 定时任务与主动巡检调度循环。',
    },
    {
      key: 'timezone',
      env: 'TZ',
      label: '调度时区',
      type: 'string',
      required: false,
      secret: false,
      default: 'UTC',
      description: '定时任务与每日简报使用的 IANA 时区名称（如 Asia/Shanghai）。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/agent-chat/bootstrap',
    method: 'GET',
    timeoutMs: 8000,
  },
};
