/**
 * Kuro Hub 内置插件：Proxmox VE（多主机虚拟化集群与原生控制台）
 */

export default {
  schemaVersion: 2,
  id: 'pve',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '虚拟机 PVE',
  description: 'Proxmox VE 多主机集群监控、VM/LXC 电源与快照管理、存储池巡检以及内置 VNC/终端控制台。',
  category: 'infra',
  defaultEnabled: false,

  provides: ['pve.cluster', 'pve.console'],
  consumes: ['secret-store'],
  requires: [],

  nav: {
    zone: 'panel-group',
    group: 'infra',
    items: [
      {
        viewId: 'pve',
        name: '虚拟机 PVE',
        shortName: 'PVE',
        order: 10,
        aliases: ['proxmox', 'vms', 'pve-usage'],
        icon: {
          type: 'lucide',
          value: 'server',
          tone: 'purple',
        },
        badge: null,
        render: {
          type: 'native-view',
          module: '/js/views/pve.js',
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'pve-kpi',
      title: 'PVE 集群概览',
      defaultEnabled: true,
      slot: 'hero-kpi',
      order: 20,
      size: 'sm',
      allowedSizes: ['sm', 'md'],
      renderMode: 'declarative',
      template: 'stat-kpi',
      dataEndpoint: '/api/pve/overview',
      clickTargetView: 'pve',
      refresh: {
        intervalMs: 15000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'showMemoryPct',
          label: '显示集群内存占比',
          type: 'boolean',
          default: true,
        },
      ],
    },
    {
      id: 'pve-live-grid',
      title: 'PVE 虚拟机实时监控',
      defaultEnabled: true,
      slot: 'full-bottom',
      order: 10,
      size: 'full',
      allowedSizes: ['lg', 'full'],
      renderMode: 'native-widget',
      template: null,
      dataEndpoint: '/api/pve/overview',
      clickTargetView: 'pve',
      refresh: {
        intervalMs: 8000,
        onFocus: true,
      },
      userPropsSchema: [
        {
          key: 'onlyRunning',
          label: '仅显示运行中的 VM/LXC',
          type: 'boolean',
          default: false,
        },
      ],
    },
  ],

  clientActions: ['pve.open_vnc', 'pve.open_terminal', 'pve.guest_power'],

  mcp: {
    enabledByDefault: false,
    mode: 'native',
    namespace: 'pve',
    systemHint: '用于巡检 Proxmox VE 宿主机、VM/LXC 状态与创建备份快照；电源开关与销毁操作受保护列表与高危审批约束。',
    legacyToolPrefixes: ['pve_'],
    policy: {
      scopeKey: 'write',
      defaultRoles: ['chief', 'guardian', 'operator'],
      maxOutputChars: 14000,
    },
    tools: [
      {
        name: 'pve_overview',
        description: '获取全部 Proxmox VE 宿主机、VM/LXC、存储与近期任务汇总',
        riskLevel: 'read',
      },
      {
        name: 'pve_guest_detail',
        description: '查询指定 VM/LXC 的硬件配置、实时指标、IP 与快照列表',
        riskLevel: 'read',
      },
      {
        name: 'pve_node_info',
        description: '查询宿主机 CPU、内存、磁盘、网络与硬件传感信息',
        riskLevel: 'read',
      },
      {
        name: 'pve_guest_backup_snap',
        description: '为指定 VM/LXC 创建快照或触发备份任务',
        riskLevel: 'write',
      },
      {
        name: 'pve_power_admin',
        description: '执行 VM/LXC 启动、关机、重启或强制断电（高危且受受保护 VMID 列表拦截）',
        riskLevel: 'high_risk',
      },
    ],
    actions: [],
    connection: null,
  },

  agent: {
    proactiveSource: null,
    inboxActions: [],
    clientActions: ['pve.open_vnc', 'pve.open_terminal', 'pve.guest_power'],
    routing: {
      preferredRoles: ['operator', 'guardian', 'chief'],
      keywords: ['pve', 'proxmox', '虚拟机', 'vm', 'lxc', '快照', 'vnc', '宿主机'],
    },
  },

  configSchema: [
    {
      key: 'pveUrl',
      env: 'PVE_URL',
      label: '默认 PVE 管理地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: 'Proxmox VE API 地址，例如 https://pve.example.internal:8006（亦可在界面添加多主机）。',
    },
    {
      key: 'pveApiToken',
      env: 'PVE_API_TOKEN',
      label: 'PVE API Token',
      type: 'string',
      required: false,
      secret: true,
      vaultCategory: 'token',
      default: '',
      description: '格式如 user@pam!tokenid=secret，支持 PVE_API_TOKEN_FILE 或 Vault 托管。',
    },
    {
      key: 'pveTlsInsecure',
      env: 'PVE_TLS_INSECURE',
      label: '跳过自签名 TLS 校验',
      type: 'boolean',
      required: false,
      secret: false,
      default: false,
      description: '局域网自签名证书场景按需开启。',
    },
    {
      key: 'pvePublicUrl',
      env: 'PVE_PUBLIC_URL',
      label: 'PVE 外部访问链接',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选用于快捷跳转打开外部 PVE 控制台页面。',
    },
    {
      key: 'protectedVmids',
      env: 'PVE_PROTECTED_VMIDS',
      label: '受保护 VMID 列表',
      type: 'string',
      required: false,
      secret: false,
      default: '',
      description: '逗号分隔的关键 VM/LXC ID（如 100,101），阻止 AI 误触发关机或销毁。',
    },
  ],

  backupPaths: [],

  health: {
    endpoint: '/api/pve/overview',
    method: 'GET',
    timeoutMs: 10000,
  },
};
