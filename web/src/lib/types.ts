export interface UserInfo {
  id: string;
  username: string;
  role: string;
  authMethod?: string;
}

export interface AuthStatus {
  authenticated: boolean;
  setupRequired: boolean;
  user: UserInfo | null;
  oidc?: {
    enabled: boolean;
    providerName?: string;
    loginUrl?: string;
  };
  app?: {
    name?: string;
    version?: string;
    baseUrl?: string;
    openluckyPublicUrl?: string;
    headplanePublicUrl?: string;
    demoMode?: boolean;
  };
}

export type HomeSlotId = "hero-kpi" | "main-left" | "main-right" | "full-bottom";
export type BentoSize = "sm" | "md" | "lg" | "full";

export interface HomeLayout {
  id?: string;
  slots: Record<HomeSlotId, string[]>;
  hiddenWidgets: string[];
  widgetSizes: Record<string, BentoSize>;
  widgetSpans?: Record<string, number>;
  widgetProps: Record<string, Record<string, any>>;
  cards?: Record<string, any>;
  updatedAt?: string;
}

export interface HomeWidgetManifest {
  id: string;
  pluginId: string;
  title?: string;
  name?: string;
  description?: string;
  slot?: HomeSlotId;
  defaultSlot?: HomeSlotId;
  size?: BentoSize;
  defaultSize?: BentoSize;
  allowedSizes?: BentoSize[];
  renderMode?: "template-card" | "native-widget" | string;
  template?: "stat-kpi" | "status-list" | "quick-links" | "sparkline-chart" | "action-panel" | string;
  entry?: string;
  module?: string;
  render?: { entry?: string; styles?: string[] };
  styles?: string[];
  userProps?: Record<string, any>;
  pluginConfig?: Record<string, any>;
  hidden?: boolean;
  targetView?: string;
}

export interface PluginNavItem {
  id: string;
  view?: string;
  viewId?: string;
  pluginId?: string;
  protocol?: string;
  zone?: "panel-top" | "panel-group" | "panel-bottom" | "chat-sidebar" | "settings-tab" | "hidden" | string;
  groupId?: string;
  label?: string;
  name?: string;
  shortLabel?: string;
  shortName?: string;
  icon?: string;
  badge?: string | number;
  order?: number;
  hiddenInNav?: boolean;
  render?: any;
  iframe?: { url?: string; src?: string; [k: string]: any };
}

export interface PluginNavGroup {
  id: string;
  zone?: string;
  label: string;
  tone?: string;
  order?: number;
  items?: PluginNavItem[];
}

export interface PluginSettingsTab {
  id: string;
  tabId?: string;
  viewId?: string;
  pluginId: string;
  pluginName?: string;
  label: string;
  shortLabel?: string;
  description?: string;
  order?: number;
  aliases?: string[];
  icon?: string;
  module?: string;
  entry?: string;
  customPanelId?: string;
}

export interface PanelLayout {
  groups: Array<{ id: string; label: string; tone?: string; order?: number }>;
  placements: Record<
    string,
    { groupId?: string; order?: number; standalone?: boolean; hidden?: boolean }
  >;
}

export interface PluginsBootstrap {
  ok?: boolean;
  enabledPluginIds: string[];
  capabilities?: any[];
  navGroups: PluginNavGroup[];
  views: PluginNavItem[];
  settingsTabs: PluginSettingsTab[];
  viewAliases: Record<string, string>;
  homeWidgets: HomeWidgetManifest[];
  homeLayout: HomeLayout;
  panelLayout?: PanelLayout;
  quickAskChips?: any[];
  spotlightActions?: any[];
  proactiveSources?: any[];
  inboxActionsMap?: Record<string, any[]>;
  mcpScopes?: Record<string, any>;
}

export interface OverviewSummary {
  vpsOnline?: number;
  vpsTotal?: number;
  meshOnline?: number;
  meshTotal?: number;
  meshPendingRoutes?: number;
  proxyTotal?: number;
  certTotal?: number;
  anomalyHits24h?: number;
  attackHits24h?: number;
  [key: string]: any;
}

export interface OverviewData {
  summary: OverviewSummary;
  trafficSeries?: {
    h24?: Array<{ ts?: string | number; downloadBytes?: number; uploadBytes?: number }>;
  };
  alerts?: Array<{
    id?: string;
    severity?: string;
    level?: string;
    module?: string;
    title: string;
    detail?: string;
    targetView?: string;
    actionView?: string;
    createdAt?: string;
  }>;
  recentAudits?: Array<{
    id?: string;
    action?: string;
    target?: string;
    summary?: string;
    actor?: string;
    createdAt?: string;
  }>;
  [key: string]: any;
}

export interface AssistantNotificationItem {
  key: string;
  id?: string;
  title: string;
  summary?: string;
  detail?: string;
  body?: string;
  source?: string;
  module?: string;
  triageLevel?: "action_required" | "alert" | "notice" | string;
  severity?: string;
  read?: boolean;
  resolved?: boolean;
  resolution?: string;
  createdAt?: string;
  updatedAt?: string;
  roomId?: string;
  targetView?: string;
  [key: string]: any;
}

export interface AssistantNotificationsResponse {
  ok: boolean;
  badgeCount: number;
  unreadCount: number;
  highUnreadCount: number;
  actionRequiredCount: number;
  alertCount: number;
  noticeCount: number;
  unreadActionRequiredCount: number;
  unreadAlertCount: number;
  unreadNoticeCount: number;
  totalCount: number;
  resolvedCount: number;
  items: AssistantNotificationItem[];
  resolvedItems?: AssistantNotificationItem[];
}

export interface PortalService {
  id: string;
  name: string;
  href: string;
  groupId?: string;
  pinned?: boolean;
  icon?: string;
  description?: string;
}

export interface PortalData {
  revision?: number;
  groups: Array<{ id: string; name: string }>;
  services: PortalService[];
  sourceWarning?: string;
}

export interface PortalStatusResponse {
  checkedAt?: string;
  statuses: Record<string, { online: boolean; latencyMs: number | null }>;
}

export interface PveVm {
  vmid: number | string;
  name: string;
  type: "lxc" | "qemu" | string;
  status: string;
  node?: string;
  hostId?: string;
  hostName?: string;
  cpus?: number;
  cpuPct?: number;
  cpu?: number;
  mem?: number;
  maxmem?: number;
  memUsagePct?: number;
  memPct?: number;
  memoryUsage?: {
    status?: string;
    usedBytes?: number;
    totalBytes?: number;
    usedPct?: number;
  };
  disk?: number;
  maxdisk?: number;
  diskUsage?: {
    status?: string;
    allocatedBytes?: number;
    mappedBytes?: number;
    mappedPct?: number;
    filesystem?: {
      mountpoint?: string;
      usedBytes?: number;
      totalBytes?: number;
    };
  };
  ips?: string[];
  ipHint?: string;
  ip?: string;
  uptimeSec?: number;
  uptime?: number;
  protected?: boolean;
}
