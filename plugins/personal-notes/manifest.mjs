/**
 * Kuro Hub 内置插件：Personal Notes（随手记与附件空间）
 */

export default {
  schemaVersion: 2,
  id: 'personal-notes',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '随手记 Personal Notes',
  description: '支持 Markdown 富文本、时间线、日历视图、附件粘贴与一键导出的个人灵感与笔记空间。',
  category: 'personal',
  defaultEnabled: true,

  provides: ['personal.notes'],
  consumes: [],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'personal',
    items: [
      {
        viewId: 'notes',
        name: '随手记',
        shortName: '随手记',
        order: 10,
        aliases: ['personal-notes', 'memo', 'notebook'],
        icon: {
          type: 'lucide',
          value: 'book-open',
          tone: 'indigo',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/notes.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'quick-notes',
      title: '随手记速写',
      defaultEnabled: true,
      slot: 'main-right',
      order: 10,
      size: 'md',
      allowedSizes: ['sm', 'md', 'lg'],
      renderMode: 'native-widget',
      template: null,
      dataEndpoint: '/api/personal/notes?limit=5',
      clickTargetView: 'notes',
      refresh: {
        intervalMs: 60000,
        onFocus: true,
      },
      defaultProps: {
        maxItems: 5,
        pinnedFirst: true,
        coverCarouselEnabled: true,
        coverIntervalSec: 6,
        coverImages: [
          '/assets/bg-xiaohei-notes.jpg',
          '/assets/bg-xiaohei-notes-2.jpg',
          '/assets/bg-xiaohei-notes-3.jpg',
          '/assets/bg-xiaohei-notes-4.jpg',
          '/assets/bg-xiaohei-notes-5.jpg',
        ],
      },
      userPropsSchema: [
        {
          key: 'maxItems',
          label: '展示最近笔记条数',
          type: 'number',
          default: 5,
          min: 3,
          max: 15,
        },
        {
          key: 'pinnedFirst',
          label: '置顶笔记优先',
          type: 'boolean',
          default: true,
        },
        {
          key: 'coverCarouselEnabled',
          label: '启用首页罗小黑封面轮播',
          type: 'boolean',
          default: true,
        },
        {
          key: 'coverIntervalSec',
          label: '封面自动轮播间隔（秒）',
          type: 'number',
          default: 6,
          min: 3,
          max: 60,
        },
      ],
    },
  ],

  mcp: {
    enabledByDefault: true,
    mode: 'native',
    namespace: 'personal_notes',
    systemHint: '提供个人随手记的检索、新建、编辑、归档与导出 Markdown 能力，属于独立个人数据授权域。',
    legacyToolPrefixes: ['personal_notes_'],
    policy: {
      scopeKey: 'personal_notes',
      defaultRoles: ['chief', 'office'],
      maxOutputChars: 14000,
    },
    tools: [
      {
        name: 'personal_notes_manage',
        description: '查询、创建、更新、置顶、归档或导出个人随手记条目',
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
        id: 'save_to_notes',
        label: '摘录保存到随手记',
        riskLevel: 'write',
        requiresConfirmation: false,
        method: 'POST',
        path: '/api/personal/notes',
      },
    ],
    routing: {
      preferredRoles: ['chief', 'office'],
      keywords: ['随手记', '笔记', '备忘', 'memo', 'notes', '灵感', '记录'],
    },
  },

  configSchema: [
    {
      key: 'coverCarouselEnabled',
      label: '启用首页封面插图自动轮播',
      type: 'boolean',
      default: true,
      description: '开启后，首页「快速随手记」封面将按设定间隔平滑轮播多张罗小黑插图（悬停录入时自动暂停）。',
    },
    {
      key: 'coverIntervalSec',
      label: '封面轮播间隔（秒）',
      type: 'number',
      default: 6,
      min: 3,
      max: 60,
      description: '建议 4 ~ 15 秒，平滑淡入淡出切换。',
    },
    {
      key: 'coverImages',
      label: '首页封面罗小黑插图列表（每行一张图片路径或 URL）',
      type: 'textarea',
      previewImages: true,
      default: [
        '/assets/bg-xiaohei-notes.jpg',
        '/assets/bg-xiaohei-notes-2.jpg',
        '/assets/bg-xiaohei-notes-3.jpg',
        '/assets/bg-xiaohei-notes-4.jpg',
        '/assets/bg-xiaohei-notes-5.jpg',
      ].join('\n'),
      description: '支持本地 /assets/... 静态插图路径或外部图片 URL；留空将自动回退默认 5 张罗小黑插图。',
    },
  ],

  backupPaths: ['personal-attachments/'],

  health: {
    endpoint: '/api/personal/notes?limit=1',
    method: 'GET',
    timeoutMs: 5000,
  },
};
