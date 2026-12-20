import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { copyText, fmtBytes, fmtRelative, safeUrl } from "@/lib/format";
import { EmptyBlock, PageFrame, SectionCard, ToolbarBar } from "@/components/page-kit";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  CopyButton,
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Dot,
  Input,
  Label,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectList,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@/components/ui";
import {
  ArrowCounterClockwiseIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowsClockwiseIcon,
  BookOpenTextIcon,
  CheckIcon,
  CpuIcon,
  DatabaseIcon,
  EyeIcon,
  EyeSlashIcon,
  FolderPlusIcon,
  KeyIcon,
  LayoutIcon,
  LockKeyIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlusIcon,
  PuzzlePieceIcon,
  RobotIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  TrashIcon,
  WarningCircleIcon,
  WebhooksLogoIcon,
  WrenchIcon,
} from "@phosphor-icons/react";

// ============================================================================
// Types
// ============================================================================

type SubTabId = "catalog" | "role-matrix" | "panel-layout";
type InspectorTabId = "config" | "appearance" | "mcp" | "agent";
type StatusFilter = "all" | "enabled" | "disabled";
type SourceFilter = "all" | "builtin" | "extension" | "custom";

interface PluginConfigField {
  key: string;
  label?: string;
  type?: "string" | "text" | "number" | "boolean" | "select" | "textarea" | string;
  secret?: boolean;
  env?: string;
  default?: any;
  min?: number;
  max?: number;
  description?: string;
  options?: Array<string | { value: string; label?: string }>;
}

interface PluginMcpTool {
  name?: string;
  fullName: string;
  description?: string;
  riskLevel?: string;
  approvalMode?: "auto" | "confirm" | "disabled" | string;
}

interface PluginSummary {
  id: string;
  name: string;
  shortName?: string;
  version?: string;
  author?: string;
  description?: string;
  source?: "builtin" | "extension" | "custom" | string;
  protocol?: string;
  category?: string;
  uiCategory?: "panel" | "background" | string;
  uiCategoryLabel?: string;
  tone?: string;
  enabled: boolean;
  mcpEnabled?: boolean;
  secretConfigured?: boolean;
  provides?: string[];
  requires?: string[];
  dependents?: string[];
  config?: Record<string, any>;
  uiOverride?: {
    customName?: string;
    customShortName?: string;
    customZone?: string;
    customGroupId?: string;
    customOrder?: number | null;
    customIcon?: { type?: string; value?: string; tone?: string } | null;
    hiddenInNav?: boolean;
  };
  mcpSummary?: {
    mode?: string;
    namespace?: string;
    scopeKey?: string;
    systemHint?: string;
    defaultApprovalMode?: string;
    defaultRoles?: string[];
    toolCount?: number;
    tools?: PluginMcpTool[];
    syncedAt?: string;
    lastError?: string;
  };
  mcpOverrides?: {
    namespace?: string;
    systemHint?: string;
    defaultApprovalMode?: string;
    defaultRoles?: string[];
    tools?: Record<string, { approvalMode?: string }>;
  };
  agentSummary?: {
    proactiveSource?: {
      enabled?: boolean;
      triggerMode?: string;
      pollEndpoint?: string;
      endpoint?: string;
      intervalSec?: number;
      triagePromptHint?: string;
      triagePrompt?: string;
      defaultAutonomy?: string;
      redlines?: Array<string | { rule?: string }>;
    };
    inboxActions?: Array<{
      id?: string;
      label?: string;
      toolName?: string;
      method?: string;
      path?: string;
      confirmRequired?: boolean;
    }>;
  };
  storage?: {
    storageMode?: string;
    dbPath?: string;
    exists?: boolean;
    sizeBytes?: number;
  };
  dbStats?: {
    dbPath?: string;
    exists?: boolean;
    sizeBytes?: number;
  };
  nav?: {
    zone?: string;
    group?: { id?: string; label?: string; order?: number } | string | null;
    items?: Array<{ id?: string; view?: string; viewId?: string; label?: string; name?: string; icon?: any }>;
  };
  homeWidgets?: any[];
  manifest?: {
    protocol?: string;
    configSchema?: PluginConfigField[];
    iframe?: { url?: string };
    http?: { baseUrl?: string; authType?: string };
    mcp?: any;
    agent?: any;
    nav?: any;
    storage?: any;
  };
}

interface NavDraft {
  customName: string;
  customShortName: string;
  customZone: string;
  customGroupId: string;
  customOrder: string;
  iconType: string;
  iconValue: string;
  iconTone: string;
  hiddenInNav: boolean;
}

interface McpDraft {
  mcpEnabled: boolean;
  namespace: string;
  systemHint: string;
  defaultApprovalMode: string;
  defaultRoles: string[];
  toolApprovals: Record<string, string>;
  explicitToolOverrides: Record<string, string>;
}

interface AgentDraft {
  enabled: boolean;
  triggerMode: "poll" | "webhook";
  pollEndpoint: string;
  intervalSec: number;
  triagePromptHint: string;
  defaultAutonomy: "notify_only" | "propose" | "auto_execute";
  redlinesText: string;
}

interface CascadeConfirmState {
  pluginId: string;
  pluginName: string;
  nextEnabled: boolean;
  code: "PLUGIN_DEPENDENCY_BLOCKED" | "PLUGIN_DEPENDENCY_DISABLED";
  deps: string[];
}

interface LayoutGroup {
  id: string;
  label: string;
  tone: string;
  order: number;
}

interface LayoutPlacement {
  groupId: string;
  order: number;
  hidden: boolean;
  standalone: boolean;
}

interface PanelLayoutState {
  version?: number;
  groups: LayoutGroup[];
  placements: Record<string, LayoutPlacement>;
}

interface RolePolicyEntry {
  coreScopes: string[];
  plugins: string[];
  homenetScopes: string[];
  externalMcps: string[];
}

interface RolePolicyPluginItem {
  id: string;
  key?: string;
  name: string;
  kind: "builtin" | "external_mcp" | string;
  category?: string;
  tone?: string;
  description?: string;
  scopeKey?: string;
  status?: string;
  statusLabel?: string;
  toolCount?: number | null;
}

interface CoreScopeMeta {
  id: string;
  key: string;
  label: string;
  sub?: string;
  tone?: string;
  isVault?: boolean;
  description?: string;
}

// ============================================================================
// Constants & Helpers
// ============================================================================

const STANDALONE_GROUP_ID = "__standalone__";
const DEFAULT_GROUP_SENTINEL = "__follow_default__";

const NAV_ZONES = [
  { id: "panel-group", label: "Panel 左侧分组 (panel-group)" },
  { id: "panel-bottom", label: "Panel 顶级独立入口 (panel-bottom)" },
  { id: "panel-top", label: "Panel 顶部独立项 (panel-top)" },
  { id: "chat-sidebar", label: "Chat 侧边栏 (chat-sidebar)" },
  { id: "settings-tab", label: "设置页签 (settings-tab)" },
  { id: "hidden", label: "隐藏导航 (hidden)" },
];

const TONE_OPTIONS = [
  { id: "teal", label: "青绿 (teal)" },
  { id: "indigo", label: "靛蓝 (indigo)" },
  { id: "purple", label: "紫色 (purple)" },
  { id: "green", label: "翠绿 (green)" },
  { id: "blue", label: "海蓝 (blue)" },
  { id: "amber", label: "琥珀 (amber)" },
  { id: "danger", label: "珊瑚红 (danger)" },
  { id: "neutral", label: "石墨灰 (neutral)" },
];

const DEFAULT_ROLES = [
  { id: "chief", name: "群管家 · 小黑", shortName: "群管家" },
  { id: "guardian", name: "安全守卫", shortName: "安全守卫" },
  { id: "reviewer", name: "自动审核员", shortName: "审核员" },
  { id: "operator", name: "运维专员", shortName: "运维" },
  { id: "developer", name: "开发员", shortName: "开发员" },
  { id: "office", name: "办公助理", shortName: "办公" },
  { id: "researcher", name: "调研员", shortName: "调研员" },
  { id: "creator", name: "创作者", shortName: "创作者" },
];

const DEFAULT_CORE_SCOPES_META: CoreScopeMeta[] = [
  { id: "read", key: "read", label: "只读", sub: "read", description: "全栈只读巡检" },
  { id: "write", key: "write", label: "变更", sub: "write", description: "常规运维变更" },
  { id: "high_risk", key: "high_risk", label: "高危", sub: "high_risk", description: "高危系统控制" },
  {
    id: "vault_lease",
    key: "vault_lease",
    label: "密钥租约",
    sub: "vault_lease",
    isVault: true,
    description: "极高敏密钥租约签发权限，默认仅安全守卫独占",
  },
];

const CORE_SCOPE_SET = new Set(["read", "write", "high_risk", "vault_lease"]);
const BUILTIN_SCOPE_KEYS = new Set(["personal_notes", "personal_ledger"]);

const DEFAULT_PANEL_GROUPS: LayoutGroup[] = [
  { id: "portal-assets", label: "导航与图标", tone: "teal", order: 10 },
  { id: "personal", label: "个人空间", tone: "indigo", order: 20 },
  { id: "net-compute", label: "网络与计算", tone: "purple", order: 30 },
  { id: "gateway-sec", label: "网关与安全", tone: "green", order: 40 },
];

const BUILTIN_PLUGIN_PRIMARY_VIEW: Record<string, string> = {
  portal: "homepage",
  iconhub: "iconhub",
  "personal-notes": "notes",
  "personal-ledger": "ledger",
  pve: "pve",
  "vps-sub": "vps-sub",
  mesh: "mesh",
  openlucky: "openlucky",
  logs: "logs",
};

const CUSTOM_PRESETS = [
  {
    id: "agent-mail-ticket",
    title: "工单 / 邮件 Agent 源",
    desc: "HTTP 桥接 + 定时轮询 + 收件箱提案",
    values: {
      id: "custom-ticket-agent",
      name: "工单与邮件助理源",
      shortName: "工单源",
      protocol: "http-service",
      tone: "teal",
      description: "轮询外部邮件/工单 API，由 Agent 自动分诊摘要并生成回复草稿。",
      navZone: "hidden",
      navGroup: "portal-assets",
      baseUrl: "http://127.0.0.1:8787",
      authType: "bearer",
      mcpUrl: "",
      mcpTransport: "streamable-http",
      mcpNamespace: "ticket_agent",
      mcpSystemHint: "用于检索外部待处理工单并生成回复草稿，外发动作需人工确认。",
      iframeUrl: "",
      widgetTemplate: "stat-kpi",
      widgetSlot: "hero-kpi",
      widgetSize: "sm",
      widgetDataUrl: "",
      widgetStaticJson: "",
      proactiveEnabled: true,
      triggerMode: "poll",
      pollEndpoint: "/v1/events?status=open",
      intervalSec: 180,
      defaultAutonomy: "propose",
      triagePromptHint: "阅读来信或工单标题与正文，提炼关键诉求并起草礼貌回复；严禁未经确认直接外发。",
      redlines: "禁止未经人工确认对外发送邮件或回复\n禁止自动关闭高优先级工单",
    },
  },
  {
    id: "webhook-alert",
    title: "Webhook 主动告警源",
    desc: "接收外部告警推送，写入收件箱",
    values: {
      id: "custom-webhook-alerts",
      name: "外部 Webhook 告警源",
      shortName: "告警源",
      protocol: "http-service",
      tone: "amber",
      description: "接收 Alertmanager / Uptime Kuma / CI Webhook 推送并交由小黑分诊。",
      navZone: "hidden",
      navGroup: "portal-assets",
      baseUrl: "",
      authType: "bearer",
      mcpUrl: "",
      mcpTransport: "streamable-http",
      mcpNamespace: "webhook_alerts",
      mcpSystemHint: "接收外部监控告警 Webhook 事件。",
      iframeUrl: "",
      widgetTemplate: "stat-kpi",
      widgetSlot: "hero-kpi",
      widgetSize: "sm",
      widgetDataUrl: "",
      widgetStaticJson: "",
      proactiveEnabled: true,
      triggerMode: "webhook",
      pollEndpoint: "",
      intervalSec: 300,
      defaultAutonomy: "notify_only",
      triagePromptHint: "评估告警严重程度、定位可能根因并整理排查步骤。",
      redlines: "仅推送诊断与建议，禁止自动重启生产服务",
    },
  },
  {
    id: "external-mcp",
    title: "外部 MCP 工具服务",
    desc: "Streamable HTTP / SSE MCP Server",
    values: {
      id: "custom-mcp-server",
      name: "外部 MCP 工具集",
      shortName: "外部MCP",
      protocol: "mcp-only",
      tone: "indigo",
      description: "通过 Streamable HTTP / SSE 连接外部 MCP Server，让多角色按权限调用其工具。",
      navZone: "hidden",
      navGroup: "portal-assets",
      baseUrl: "",
      authType: "bearer",
      mcpUrl: "http://127.0.0.1:3001/mcp",
      mcpTransport: "streamable-http",
      mcpNamespace: "ext_mcp",
      mcpSystemHint: "外部扩展 MCP 工具，遵循角色与单工具审批策略。",
      iframeUrl: "",
      widgetTemplate: "stat-kpi",
      widgetSlot: "hero-kpi",
      widgetSize: "sm",
      widgetDataUrl: "",
      widgetStaticJson: "",
      proactiveEnabled: false,
      triggerMode: "poll",
      pollEndpoint: "",
      intervalSec: 300,
      defaultAutonomy: "notify_only",
      triagePromptHint: "",
      redlines: "",
    },
  },
  {
    id: "iframe-panel",
    title: "Web 面板 iframe 嵌入",
    desc: "将内网 Web 面板嵌入左侧导航",
    values: {
      id: "custom-web-panel",
      name: "自托管 Web 面板",
      shortName: "Web面板",
      protocol: "iframe-embed",
      tone: "blue",
      description: "以沙盒化视图嵌入左侧导航，支持快速访问外部自托管控制台。",
      navZone: "panel-group",
      navGroup: "portal-assets",
      baseUrl: "",
      authType: "none",
      mcpUrl: "",
      mcpTransport: "streamable-http",
      mcpNamespace: "",
      mcpSystemHint: "",
      iframeUrl: "http://127.0.0.1:3000",
      widgetTemplate: "stat-kpi",
      widgetSlot: "hero-kpi",
      widgetSize: "sm",
      widgetDataUrl: "",
      widgetStaticJson: "",
      proactiveEnabled: false,
      triggerMode: "poll",
      pollEndpoint: "",
      intervalSec: 300,
      defaultAutonomy: "notify_only",
      triagePromptHint: "",
      redlines: "",
    },
  },
  {
    id: "declarative-card",
    title: "零代码 JSON 首页卡片",
    desc: "通过内置 Bento 模板展示 JSON 数据",
    values: {
      id: "custom-home-kpi",
      name: "自定义 JSON 指标卡片",
      shortName: "JSON卡片",
      protocol: "declarative-card",
      tone: "green",
      description: "零代码配置 HTTP JSON 数据源与字段映射，直接作为首页 Bento 卡片展示。",
      navZone: "panel-group",
      navGroup: "portal-assets",
      baseUrl: "",
      authType: "none",
      mcpUrl: "",
      mcpTransport: "streamable-http",
      mcpNamespace: "",
      mcpSystemHint: "",
      iframeUrl: "",
      widgetTemplate: "stat-kpi",
      widgetSlot: "hero-kpi",
      widgetSize: "sm",
      widgetDataUrl: "",
      widgetStaticJson: JSON.stringify(
        { value: "99.98", unit: "%", delta: "+0.02%", trend: "up", subtitle: "最近 24 小时服务可用率" },
        null,
        2
      ),
      proactiveEnabled: false,
      triggerMode: "poll",
      pollEndpoint: "",
      intervalSec: 300,
      defaultAutonomy: "notify_only",
      triagePromptHint: "",
      redlines: "",
    },
  },
];

function resolvePluginUiCategory(plugin: PluginSummary): "panel" | "background" {
  const explicit = String(plugin.uiCategory || "").trim().toLowerCase();
  if (explicit === "panel" || explicit === "background") return explicit;
  const zone = String(plugin.uiOverride?.customZone || plugin.nav?.zone || plugin.manifest?.nav?.zone || "")
    .trim()
    .toLowerCase();
  const protocol = String(plugin.protocol || plugin.manifest?.protocol || "").trim().toLowerCase();
  const hasNavItems = Array.isArray(plugin.nav?.items) && plugin.nav.items.length > 0;
  const hasHomeWidgets = Array.isArray(plugin.homeWidgets) && plugin.homeWidgets.length > 0;
  if (zone.startsWith("panel-") && hasNavItems) return "panel";
  if (protocol === "iframe-embed" || protocol === "declarative-card") return "panel";
  if (hasHomeWidgets && zone !== "chat-sidebar" && zone !== "settings-tab" && zone !== "hidden") return "panel";
  return "background";
}

function getPluginPrimaryViewKey(plugin: PluginSummary): string {
  const first = Array.isArray(plugin.nav?.items) ? plugin.nav.items[0] : null;
  const raw = first?.view || first?.viewId || first?.id || BUILTIN_PLUGIN_PRIMARY_VIEW[plugin.id] || plugin.id || "";
  return String(raw).trim().toLowerCase();
}

function resolveRawToolName(tool: { name?: string; fullName?: string }, namespace: string): string {
  if (tool?.name && !String(tool.name).includes("__")) return String(tool.name);
  const full = String(tool?.fullName || tool?.name || "");
  const prefix = namespace ? `${namespace}__` : "";
  if (prefix && full.startsWith(prefix)) return full.slice(prefix.length);
  const idx = full.indexOf("__");
  return idx >= 0 ? full.slice(idx + 2) : full;
}

function normalizeInspectorTab(raw?: string): InspectorTabId {
  const key = String(raw || "").trim().toLowerCase();
  if (key === "nav" || key === "appearance") return "appearance";
  if (key === "mcp" || key === "tools") return "mcp";
  if (key === "agent" || key === "overview" || key === "readme") return "agent";
  return "config";
}

function sourceLabel(src?: string): string {
  const s = String(src || "builtin").toLowerCase();
  if (s === "extension") return "扩展";
  if (s === "custom") return "自定义";
  return "内置";
}

function buildNavDraft(p: PluginSummary): NavDraft {
  const ov = p.uiOverride || {};
  const primaryItem = p.nav?.items?.[0];
  const baseIcon = ov.customIcon || primaryItem?.icon || { type: "builtin", value: "puzzle", tone: p.tone || "teal" };
  const rawGroup =
    ov.customGroupId ||
    (typeof p.nav?.group === "object" && p.nav?.group ? p.nav.group.id : typeof p.nav?.group === "string" ? p.nav.group : "") ||
    "";
  return {
    customName: ov.customName || "",
    customShortName: ov.customShortName || "",
    customZone: ov.customZone || p.nav?.zone || "panel-group",
    customGroupId: rawGroup || DEFAULT_GROUP_SENTINEL,
    customOrder: ov.customOrder !== null && ov.customOrder !== undefined ? String(ov.customOrder) : "",
    iconType: baseIcon?.type || "builtin",
    iconValue: baseIcon?.value || "",
    iconTone: baseIcon?.tone || p.tone || "teal",
    hiddenInNav: Boolean(ov.hiddenInNav),
  };
}

function buildMcpDraft(p: PluginSummary): McpDraft {
  const ms = p.mcpSummary || p.manifest?.mcp || {};
  const mOv = p.mcpOverrides || {};
  const ns = mOv.namespace || ms.namespace || p.id.replace(/[^a-z0-9_]+/g, "_");
  const existingOverrides = mOv.tools && typeof mOv.tools === "object" ? mOv.tools : {};
  const toolApprovals: Record<string, string> = {};
  const explicitToolOverrides: Record<string, string> = {};
  for (const t of (ms.tools || []) as PluginMcpTool[]) {
    const rawName = resolveRawToolName(t, ns);
    toolApprovals[t.fullName] = t.approvalMode || "auto";
    const savedOv = existingOverrides[rawName] || existingOverrides[t.fullName];
    if (savedOv?.approvalMode) {
      explicitToolOverrides[rawName] = savedOv.approvalMode;
    }
  }
  return {
    mcpEnabled: Boolean(p.mcpEnabled),
    namespace: ns,
    systemHint: mOv.systemHint ?? ms.systemHint ?? "",
    defaultApprovalMode: mOv.defaultApprovalMode || ms.defaultApprovalMode || "auto",
    defaultRoles: Array.isArray(mOv.defaultRoles)
      ? [...mOv.defaultRoles]
      : Array.isArray(ms.defaultRoles)
        ? [...ms.defaultRoles]
        : ["chief"],
    toolApprovals,
    explicitToolOverrides,
  };
}

function buildAgentDraft(p: PluginSummary): AgentDraft {
  const ps = p.agentSummary?.proactiveSource || p.manifest?.agent?.proactiveSource || {};
  const rawRedlines = Array.isArray(ps.redlines)
    ? ps.redlines
    : Array.isArray(p.manifest?.agent?.redlines)
      ? p.manifest.agent.redlines
      : [];
  const redlinesArr = rawRedlines
    .map((r: any) => (typeof r === "string" ? r : r?.rule || ""))
    .filter(Boolean);
  const rawAutonomy = String(ps.defaultAutonomy || "notify_only").toLowerCase();
  const normAutonomy: AgentDraft["defaultAutonomy"] =
    rawAutonomy === "propose"
      ? "propose"
      : rawAutonomy === "auto_execute"
        ? "auto_execute"
        : "notify_only";
  const trig = String(ps.triggerMode || "poll").toLowerCase() === "webhook" ? "webhook" : "poll";
  return {
    enabled: Boolean(ps.enabled),
    triggerMode: trig,
    pollEndpoint: ps.pollEndpoint || ps.endpoint || "",
    intervalSec: Number(ps.intervalSec) || 300,
    triagePromptHint: ps.triagePromptHint || ps.triagePrompt || "",
    defaultAutonomy: normAutonomy,
    redlinesText: redlinesArr.join("\n"),
  };
}

function uniqueLower(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const val = String(item ?? "").trim().toLowerCase();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function syncRoleEntry(
  entry: { coreScopes: string[]; plugins: string[] },
  builtinScopeMap: Map<string, string>
): RolePolicyEntry {
  const cleanCore = uniqueLower(entry.coreScopes).filter((s) => CORE_SCOPE_SET.has(s));
  const cleanPlugins = uniqueLower(entry.plugins);
  const builtinScopes: string[] = [];
  const externalMcps: string[] = [];
  for (const pid of cleanPlugins) {
    if (builtinScopeMap.has(pid) || BUILTIN_SCOPE_KEYS.has(pid)) {
      builtinScopes.push(builtinScopeMap.get(pid) || pid);
    } else if (!CORE_SCOPE_SET.has(pid)) {
      externalMcps.push(pid);
    }
  }
  const scopeSet = new Set([...cleanCore, ...builtinScopes]);
  const canonicalOrder = ["read", "write", "high_risk", "personal_notes", "personal_ledger", "vault_lease"];
  const homenetScopes = canonicalOrder.filter((s) => scopeSet.has(s));
  for (const sc of scopeSet) {
    if (!homenetScopes.includes(sc)) homenetScopes.push(sc);
  }
  return { coreScopes: cleanCore, plugins: cleanPlugins, homenetScopes, externalMcps };
}

function normalizeRolePolicyMap(
  rawPolicy: Record<string, any> | undefined,
  builtinScopeMap: Map<string, string>
): Record<string, RolePolicyEntry> {
  const out: Record<string, RolePolicyEntry> = {};
  if (!rawPolicy || typeof rawPolicy !== "object") return out;
  for (const [roleId, raw] of Object.entries(rawPolicy)) {
    if (!raw || typeof raw !== "object") continue;
    const rawHomenet = uniqueLower(raw.homenetScopes);
    const rawExternals = uniqueLower(raw.externalMcps);
    const coreScopes = Array.isArray(raw.coreScopes)
      ? uniqueLower(raw.coreScopes).filter((s) => CORE_SCOPE_SET.has(s))
      : rawHomenet.filter((s) => CORE_SCOPE_SET.has(s));
    let plugins: string[];
    if (Array.isArray(raw.plugins)) {
      plugins = uniqueLower(raw.plugins);
    } else {
      const builtinIds: string[] = [];
      for (const [pid, scopeKey] of builtinScopeMap.entries()) {
        if (rawHomenet.includes(scopeKey) || rawHomenet.includes(pid)) builtinIds.push(pid);
      }
      plugins = uniqueLower([...builtinIds, ...rawExternals]);
    }
    out[roleId] = syncRoleEntry({ coreScopes, plugins }, builtinScopeMap);
  }
  return out;
}

// ============================================================================
// Lightweight Safe Markdown Block Renderer for README Dialog
// ============================================================================

function MarkdownPreview({ content }: { content: string }) {
  const blocks = useMemo(() => {
    const lines = String(content || "").replace(/\r\n/g, "\n").split("\n");
    const result: Array<{ type: string; text: string; lang?: string; items?: string[] }> = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }
      const fence = trimmed.match(/^```([a-zA-Z0-9_+-]*)/);
      if (fence) {
        const lang = fence[1] || "code";
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        result.push({ type: "code", lang, text: codeLines.join("\n") });
        continue;
      }
      const h = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (h) {
        result.push({ type: `h${h[1].length}`, text: h[2] });
        i += 1;
        continue;
      }
      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
          i += 1;
        }
        result.push({ type: "ul", text: "", items });
        continue;
      }
      if (trimmed.startsWith(">")) {
        result.push({ type: "quote", text: trimmed.replace(/^>\s?/, "") });
        i += 1;
        continue;
      }
      result.push({ type: "p", text: trimmed });
      i += 1;
    }
    return result;
  }, [content]);

  if (!content.trim()) {
    return <p className="text-sm text-muted-foreground">该插件暂未提供 README.md 文档说明。</p>;
  }

  return (
    <div className="space-y-3 text-sm leading-relaxed text-foreground">
      {blocks.map((b, idx) => {
        if (b.type === "h1")
          return (
            <h2 key={idx} className="border-b border-border pb-1.5 text-lg font-semibold tracking-tight">
              {b.text}
            </h2>
          );
        if (b.type === "h2")
          return (
            <h3 key={idx} className="pt-2 text-base font-semibold tracking-tight">
              {b.text}
            </h3>
          );
        if (b.type === "h3" || b.type === "h4")
          return (
            <h4 key={idx} className="pt-1 text-sm font-semibold">
              {b.text}
            </h4>
          );
        if (b.type === "code")
          return (
            <div key={idx} className="overflow-hidden rounded-lg border border-border bg-muted/60">
              <div className="flex items-center justify-between border-b border-border bg-muted px-3 py-1">
                <span className="font-mono text-[11px] text-muted-foreground">{b.lang}</span>
                <CopyButton value={b.text} size="xs" variant="ghost">
                  复制
                </CopyButton>
              </div>
              <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">{b.text}</pre>
            </div>
          );
        if (b.type === "ul")
          return (
            <ul key={idx} className="list-disc space-y-1 pl-5 text-sm text-foreground/90">
              {(b.items || []).map((it, j) => (
                <li key={j}>{it}</li>
              ))}
            </ul>
          );
        if (b.type === "quote")
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-primary/50 bg-muted/40 py-1.5 pl-3 text-xs text-muted-foreground"
            >
              {b.text}
            </blockquote>
          );
        return (
          <p key={idx} className="text-sm text-foreground/90">
            {b.text}
          </p>
        );
      })}
    </div>
  );
}

// ============================================================================
// Sub-Component: Role × Plugin Permission Matrix
// ============================================================================

function RolePermissionMatrixTab() {
  const { pushToast } = useApp();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState("");
  const [serverPolicy, setServerPolicy] = useState<Record<string, RolePolicyEntry>>({});
  const [draft, setDraft] = useState<Record<string, RolePolicyEntry>>({});
  const [defaults, setDefaults] = useState<Record<string, RolePolicyEntry>>({});
  const [coreScopesMeta, setCoreScopesMeta] = useState<CoreScopeMeta[]>(DEFAULT_CORE_SCOPES_META);
  const [pluginCatalog, setPluginCatalog] = useState<RolePolicyPluginItem[]>([]);
  const [kindFilter, setKindFilter] = useState<"all" | "builtin" | "external_mcp" | "diff">("all");
  const [search, setSearch] = useState("");
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  const builtinScopeMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of pluginCatalog) {
      if (p.kind === "builtin" && p.id) map.set(p.id, p.scopeKey || p.id);
    }
    if (map.size === 0) {
      map.set("personal_notes", "personal_notes");
      map.set("personal_ledger", "personal_ledger");
    }
    return map;
  }, [pluginCatalog]);

  const applyResponse = useCallback((res: any) => {
    const catalog: RolePolicyPluginItem[] =
      Array.isArray(res?.pluginCatalog) && res.pluginCatalog.length > 0
        ? res.pluginCatalog
        : [
            {
              id: "personal_notes",
              name: "随手记",
              kind: "builtin",
              category: "个人空间",
              description: "随手记读写授权域",
              scopeKey: "personal_notes",
            },
            {
              id: "personal_ledger",
              name: "账本",
              kind: "builtin",
              category: "个人空间",
              description: "往来账本授权域（受 PIN 保护）",
              scopeKey: "personal_ledger",
            },
          ];
    const bMap = new Map<string, string>();
    for (const p of catalog) {
      if (p.kind === "builtin" && p.id) bMap.set(p.id, p.scopeKey || p.id);
    }
    if (bMap.size === 0) {
      bMap.set("personal_notes", "personal_notes");
      bMap.set("personal_ledger", "personal_ledger");
    }

    setPluginCatalog(catalog);
    setCoreScopesMeta(
      Array.isArray(res?.coreScopesMeta) && res.coreScopesMeta.length > 0
        ? res.coreScopesMeta
        : DEFAULT_CORE_SCOPES_META
    );
    const normDefaults = normalizeRolePolicyMap(res?.defaults || {}, bMap);
    const normPolicy = normalizeRolePolicyMap(res?.policy || res?.defaults || {}, bMap);
    setDefaults(normDefaults);
    setServerPolicy(normPolicy);
    setDraft(normPolicy);
  }, []);

  const loadMatrix = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiGet<any>("/api/mcp-admin/role-policy");
      applyResponse(res);
    } catch (err: any) {
      setError(err?.message || "加载角色权限矩阵失败");
    } finally {
      setLoading(false);
    }
  }, [applyResponse]);

  useEffect(() => {
    loadMatrix();
  }, [loadMatrix]);

  const roleItems = useMemo(() => {
    const items = DEFAULT_ROLES.map((r) => ({ ...r }));
    const seen = new Set(items.map((r) => r.id));
    for (const rid of Object.keys(draft)) {
      if (!seen.has(rid)) {
        seen.add(rid);
        items.push({ id: rid, name: rid, shortName: rid.slice(0, 6) });
      }
    }
    return items;
  }, [draft]);

  const isDirty = useMemo(() => {
    const keys = new Set([...Object.keys(draft), ...Object.keys(serverPolicy)]);
    for (const rid of keys) {
      const a = draft[rid] || { coreScopes: [], plugins: [] };
      const b = serverPolicy[rid] || { coreScopes: [], plugins: [] };
      if ([...a.coreScopes].sort().join(",") !== [...b.coreScopes].sort().join(",")) return true;
      if ([...a.plugins].sort().join(",") !== [...b.plugins].sort().join(",")) return true;
    }
    return false;
  }, [draft, serverPolicy]);

  const diffPluginIds = useMemo(() => {
    const set = new Set<string>();
    for (const r of roleItems) {
      const cur = new Set(draft[r.id]?.plugins || []);
      const def = new Set(defaults[r.id]?.plugins || []);
      for (const p of pluginCatalog) {
        if (cur.has(p.id) !== def.has(p.id)) set.add(p.id);
      }
    }
    return set;
  }, [draft, defaults, pluginCatalog, roleItems]);

  const filteredPlugins = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pluginCatalog.filter((p) => {
      if (kindFilter === "builtin" && p.kind !== "builtin") return false;
      if (kindFilter === "external_mcp" && p.kind !== "external_mcp") return false;
      if (kindFilter === "diff" && !diffPluginIds.has(p.id)) return false;
      if (!q) return true;
      return `${p.name} ${p.id} ${p.category || ""} ${p.description || ""}`.toLowerCase().includes(q);
    });
  }, [pluginCatalog, kindFilter, search, diffPluginIds]);

  const vaultHolders = useMemo(
    () => roleItems.filter((r) => draft[r.id]?.coreScopes?.includes("vault_lease")).map((r) => r.name),
    [roleItems, draft]
  );

  function toggleCoreScope(roleId: string, scopeKey: string) {
    setDraft((prev) => {
      const cur = prev[roleId] || syncRoleEntry({ coreScopes: [], plugins: [] }, builtinScopeMap);
      const nextSet = new Set(cur.coreScopes);
      if (nextSet.has(scopeKey)) nextSet.delete(scopeKey);
      else nextSet.add(scopeKey);
      return {
        ...prev,
        [roleId]: syncRoleEntry({ coreScopes: [...nextSet], plugins: cur.plugins }, builtinScopeMap),
      };
    });
  }

  function togglePluginScope(roleId: string, pluginId: string) {
    setDraft((prev) => {
      const cur = prev[roleId] || syncRoleEntry({ coreScopes: [], plugins: [] }, builtinScopeMap);
      const nextSet = new Set(cur.plugins);
      if (nextSet.has(pluginId)) nextSet.delete(pluginId);
      else nextSet.add(pluginId);
      return {
        ...prev,
        [roleId]: syncRoleEntry({ coreScopes: cur.coreScopes, plugins: [...nextSet] }, builtinScopeMap),
      };
    });
  }

  function togglePluginBatch(pluginId: string) {
    const allOn = roleItems.every((r) => draft[r.id]?.plugins?.includes(pluginId));
    setDraft((prev) => {
      const next = { ...prev };
      for (const r of roleItems) {
        const cur = next[r.id] || syncRoleEntry({ coreScopes: [], plugins: [] }, builtinScopeMap);
        const set = new Set(cur.plugins);
        if (allOn) set.delete(pluginId);
        else set.add(pluginId);
        next[r.id] = syncRoleEntry({ coreScopes: cur.coreScopes, plugins: [...set] }, builtinScopeMap);
      }
      return next;
    });
  }

  async function handleSave() {
    setSaving(true);
    try {
      const cleanPolicy: Record<string, RolePolicyEntry> = {};
      for (const [rid, entry] of Object.entries(draft)) {
        cleanPolicy[rid] = syncRoleEntry(entry, builtinScopeMap);
      }
      const res = await apiPut<any>("/api/mcp-admin/role-policy", {
        policyFormat: "pluginized",
        policy: cleanPolicy,
      });
      applyResponse(res);
      pushToast("角色权限矩阵已保存并立即生效", "success");
    } catch (err: any) {
      pushToast(err?.message || "保存权限矩阵失败", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    setResetting(true);
    try {
      const res = await apiPut<any>("/api/mcp-admin/role-policy", { reset: true });
      applyResponse(res);
      pushToast("已恢复最小权限默认策略", "success");
    } catch (err: any) {
      pushToast(err?.message || "恢复默认策略失败", "error");
    } finally {
      setResetting(false);
      setResetDialogOpen(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-3.5">
        <Skeleton className="h-14 w-full rounded-md" />
        <Skeleton className="h-64 w-full rounded-md" />
      </div>
    );
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <WarningCircleIcon size={16} />
        <AlertTitle>加载角色权限矩阵失败</AlertTitle>
        <AlertDescription className="flex items-center justify-between gap-3">
          <span>{error}</span>
          <Button size="sm" variant="outline" onClick={loadMatrix}>
            重试
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-5">
      <ToolbarBar
        className="border-b border-border pb-3"
        left={
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheckIcon size={16} className="text-primary" />
              <h2 className="text-sm font-semibold">角色 × 插件权限矩阵</h2>
              <Badge variant="secondary">双层最小权限隔离</Badge>
              {isDirty && <Badge variant="warning">有未保存修改</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">
              Zone A 管理 4 级核心底座权限，Zone B 纵横转置管理内置业务域与外部 MCP 插件授权。
            </p>
          </div>
        }
        right={
          <>
            <Badge variant={vaultHolders.length > 1 ? "warning" : "outline"} className="gap-1">
              <LockKeyIcon size={12} />
              vault_lease: {vaultHolders.length === 0 ? "无" : vaultHolders.join("、")}
            </Badge>
            <Button variant="ghost" size="sm" onClick={loadMatrix} disabled={saving || resetting}>
              <ArrowsClockwiseIcon size={14} />
              刷新
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setResetDialogOpen(true)}
              disabled={saving || resetting}
            >
              <ArrowCounterClockwiseIcon size={14} />
              恢复默认
            </Button>
            <Button size="sm" busy={saving} onClick={handleSave} disabled={!isDirty || resetting}>
              <CheckIcon size={14} />
              保存矩阵
            </Button>
          </>
        }
      />

      {/* Zone A: Core Scopes */}
      <SectionCard
        flush
        title={
          <span className="inline-flex items-center gap-2">
            <Badge variant="default">Zone A</Badge>
            <span>核心底座能力分级（角色 × 4 项固定作用域）</span>
          </span>
        }
        action={<span className="text-xs text-muted-foreground">虚线边框表示偏离最小权限默认</span>}
      >
        <div className="overflow-x-auto border-b border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-40">角色</TableHead>
                {coreScopesMeta.map((col) => (
                  <TableHead key={col.key} className="text-center">
                    <div className="flex flex-col items-center gap-0.5">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold">
                        {col.isVault && <LockKeyIcon size={12} className="text-warning-soft-foreground" />}
                        {col.label}
                      </span>
                      <span className="font-mono text-[10px] font-normal text-muted-foreground">
                        {col.sub || col.key}
                      </span>
                    </div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {roleItems.map((role) => {
                const curSet = new Set(draft[role.id]?.coreScopes || []);
                const defSet = new Set(defaults[role.id]?.coreScopes || []);
                return (
                  <TableRow key={role.id}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="text-sm font-medium">{role.name}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">{role.id}</span>
                      </div>
                    </TableCell>
                    {coreScopesMeta.map((col) => {
                      const isOn = curSet.has(col.key);
                      const isDiff = defSet.has(col.key) !== isOn;
                      return (
                        <TableCell key={col.key} className="text-center">
                          <Button
                            size="xs"
                            variant={
                              isOn
                                ? col.isVault
                                  ? "destructive"
                                  : col.key === "high_risk"
                                    ? "secondary"
                                    : "default"
                                : "outline"
                            }
                            className={isDiff ? "border-dashed ring-1 ring-warning/60" : ""}
                            onClick={() => toggleCoreScope(role.id, col.key)}
                            disabled={saving || resetting}
                          >
                            {isOn ? (col.isVault ? "租约" : "允许") : "—"}
                          </Button>
                        </TableCell>
                      );
                    })}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </SectionCard>

      {/* Zone B: Plugins × Roles */}
      <SectionCard
        flush
        title={
          <span className="inline-flex items-center gap-2">
            <Badge variant="info">Zone B</Badge>
            <span>插件与扩展能力授权（插件 × 角色）</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {filteredPlugins.length}/{pluginCatalog.length}
            </Badge>
          </span>
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              size="sm"
              value={kindFilter}
              onValueChange={(v: any) => v && setKindFilter(v)}
            >
              <SegmentedControlItem value="all">全部</SegmentedControlItem>
              <SegmentedControlItem value="builtin">内置模块</SegmentedControlItem>
              <SegmentedControlItem value="external_mcp">外部 MCP</SegmentedControlItem>
              <SegmentedControlItem value="diff">已偏离 ({diffPluginIds.size})</SegmentedControlItem>
            </SegmentedControl>
            <div className="relative w-52">
              <MagnifyingGlassIcon
                size={14}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                size="sm"
                value={search}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearch(e.target.value)}
                placeholder="筛选插件名称或 ID..."
                className="pl-8"
              />
            </div>
          </div>
        }
      >
        {filteredPlugins.length === 0 ? (
          <EmptyBlock
            title="无匹配插件能力"
            description="可尝试清空关键词或切换筛选类别。"
          />
        ) : (
          <div className="overflow-x-auto border-b border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-60">插件 / 扩展能力</TableHead>
                  {roleItems.map((r) => (
                    <TableHead key={r.id} className="text-center text-xs">
                      {r.shortName}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredPlugins.map((plugin) => {
                  const grantedCount = roleItems.filter((r) =>
                    draft[r.id]?.plugins?.includes(plugin.id)
                  ).length;
                  return (
                    <TableRow key={plugin.id}>
                      <TableCell>
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={plugin.kind === "builtin" ? "secondary" : "info"}>
                              {plugin.kind === "builtin" ? "内置" : "MCP"}
                            </Badge>
                            <span className="text-sm font-medium">{plugin.name || plugin.id}</span>
                            <Button
                              size="xs"
                              variant="ghost"
                              className="h-5 px-1.5 font-mono text-[11px] tabular-nums"
                              onClick={() => togglePluginBatch(plugin.id)}
                              title="全选 / 全不选该插件"
                            >
                              {grantedCount}/{roleItems.length}
                            </Button>
                          </div>
                          <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                            <span>{plugin.id}</span>
                            {Number.isFinite(plugin.toolCount) && (plugin.toolCount || 0) > 0 && (
                              <span>· {plugin.toolCount} 工具</span>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      {roleItems.map((role) => {
                        const isOn = Boolean(draft[role.id]?.plugins?.includes(plugin.id));
                        const isDiff = Boolean(defaults[role.id]?.plugins?.includes(plugin.id)) !== isOn;
                        return (
                          <TableCell key={role.id} className="text-center">
                            <Button
                              size="xs"
                              variant={isOn ? "default" : "outline"}
                              className={isDiff ? "border-dashed ring-1 ring-warning/60" : ""}
                              onClick={() => togglePluginScope(role.id, plugin.id)}
                              disabled={saving || resetting}
                            >
                              {isOn ? "允许" : "—"}
                            </Button>
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </SectionCard>

      <AlertDialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>恢复最小权限默认策略？</AlertDialogTitle>
            <AlertDialogDescription>
              此操作将重置所有角色的核心权限与插件授权为系统最小权限基线（仅安全守卫持有 vault_lease）。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleReset}>
              确认恢复默认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ============================================================================
// Sub-Component: Panel Layout Organizer
// ============================================================================

function PanelLayoutTab({
  plugins,
  onJumpToPlugin,
}: {
  plugins: PluginSummary[];
  onJumpToPlugin: (pluginId: string, tab: InspectorTabId) => void;
}) {
  const { refreshBootstrap, pushToast } = useApp();
  const [layout, setLayout] = useState<PanelLayoutState>({
    version: 1,
    groups: DEFAULT_PANEL_GROUPS,
    placements: {},
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupTone, setNewGroupTone] = useState("blue");
  const [renamingGroupId, setRenamingGroupId] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  const enabledPanelItems = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ viewKey: string; plugin: PluginSummary; displayName: string }> = [];
    for (const p of plugins) {
      if (!p.enabled || resolvePluginUiCategory(p) !== "panel") continue;
      const vk = getPluginPrimaryViewKey(p);
      if (!vk || seen.has(vk)) continue;
      seen.add(vk);
      const navItem = Array.isArray(p.nav?.items) ? p.nav.items[0] : null;
      out.push({
        viewKey: vk,
        plugin: p,
        displayName: p.uiOverride?.customName || navItem?.label || navItem?.name || p.name,
      });
    }
    return out;
  }, [plugins]);

  const loadLayout = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<any>("/api/panel-layout");
      const raw = res?.layout;
      if (raw && Array.isArray(raw.groups)) {
        setLayout({
          version: 1,
          groups: [...raw.groups].sort((a: any, b: any) => (Number(a.order) || 0) - (Number(b.order) || 0)),
          placements: raw.placements && typeof raw.placements === "object" ? raw.placements : {},
        });
      }
    } catch (err: any) {
      pushToast(err?.message || "加载侧栏布局失败", "error");
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    loadLayout();
  }, [loadLayout]);

  const resolvedLayout = useMemo(() => {
    const groups = layout.groups.length > 0 ? layout.groups : DEFAULT_PANEL_GROUPS;
    const validIds = new Set(groups.map((g) => g.id));
    const placements: Record<string, LayoutPlacement> = { ...layout.placements };
    for (let i = 0; i < enabledPanelItems.length; i += 1) {
      const it = enabledPanelItems[i];
      if (!placements[it.viewKey]) {
        const rawGid =
          it.plugin.uiOverride?.customGroupId ||
          (typeof it.plugin.nav?.group === "object" ? it.plugin.nav?.group?.id : "") ||
          groups[0]?.id ||
          STANDALONE_GROUP_ID;
        const isStandalone = !validIds.has(rawGid) || it.plugin.nav?.zone === "panel-bottom";
        placements[it.viewKey] = {
          groupId: isStandalone ? STANDALONE_GROUP_ID : rawGid,
          order: (i + 1) * 10,
          hidden: Boolean(it.plugin.uiOverride?.hiddenInNav),
          standalone: isStandalone,
        };
      }
    }
    return { version: 1, groups, placements };
  }, [layout, enabledPanelItems]);

  async function persistLayout(next: PanelLayoutState, msg?: string) {
    setSaving(true);
    const normalizedGroups = next.groups.map((g, idx) => ({ ...g, order: (idx + 1) * 10 }));
    const validIds = new Set(normalizedGroups.map((g) => g.id));
    const buckets = new Map<string, Array<{ vk: string; pl: LayoutPlacement }>>();
    for (const g of normalizedGroups) buckets.set(g.id, []);
    buckets.set(STANDALONE_GROUP_ID, []);

    for (const [vk, pl] of Object.entries(next.placements)) {
      const isStandalone = pl.standalone || pl.groupId === STANDALONE_GROUP_ID || !validIds.has(pl.groupId);
      const gid = isStandalone ? STANDALONE_GROUP_ID : pl.groupId;
      buckets.get(gid)!.push({ vk, pl: { ...pl, groupId: gid, standalone: isStandalone } });
    }
    const normalizedPlacements: Record<string, LayoutPlacement> = {};
    for (const [gid, list] of buckets.entries()) {
      list.sort((a, b) => a.pl.order - b.pl.order || a.vk.localeCompare(b.vk));
      list.forEach((entry, idx) => {
        normalizedPlacements[entry.vk] = {
          groupId: gid,
          order: (idx + 1) * 10,
          hidden: Boolean(entry.pl.hidden),
          standalone: gid === STANDALONE_GROUP_ID,
        };
      });
    }

    const payload = { groups: normalizedGroups, placements: normalizedPlacements };
    setLayout({ version: 1, ...payload });
    try {
      const res = await apiPut<any>("/api/panel-layout", payload);
      if (res?.layout) setLayout(res.layout);
      await refreshBootstrap();
      if (msg) pushToast(msg, "success");
    } catch (err: any) {
      pushToast(err?.message || "保存侧栏布局失败", "error");
      await loadLayout();
    } finally {
      setSaving(false);
    }
  }

  function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    const label = newGroupName.trim();
    if (!label) return;
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 18);
    const id = `grp-${slug || "custom"}-${Date.now().toString(36).slice(-4)}`;
    const next: PanelLayoutState = {
      ...resolvedLayout,
      groups: [
        ...resolvedLayout.groups,
        { id, label, tone: newGroupTone, order: (resolvedLayout.groups.length + 1) * 10 },
      ],
    };
    setNewGroupName("");
    persistLayout(next, `已新建分组「${label}」`);
  }

  function moveGroup(groupId: string, delta: number) {
    const groups = [...resolvedLayout.groups];
    const idx = groups.findIndex((g) => g.id === groupId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= groups.length) return;
    [groups[idx], groups[target]] = [groups[target], groups[idx]];
    persistLayout({ ...resolvedLayout, groups }, "分组顺序已更新");
  }

  function deleteGroup(groupId: string) {
    const groups = resolvedLayout.groups.filter((g) => g.id !== groupId);
    const placements = { ...resolvedLayout.placements };
    for (const [vk, pl] of Object.entries(placements)) {
      if (pl.groupId === groupId) {
        placements[vk] = { ...pl, groupId: STANDALONE_GROUP_ID, standalone: true, order: 500 + pl.order };
      }
    }
    persistLayout({ ...resolvedLayout, groups, placements }, "已删除分组，成员已移至顶级独立入口");
  }

  function commitRenameGroup(groupId: string) {
    const label = renameDraft.trim();
    setRenamingGroupId("");
    if (!label) return;
    const groups = resolvedLayout.groups.map((g) => (g.id === groupId ? { ...g, label } : g));
    persistLayout({ ...resolvedLayout, groups }, `分组已重命名为「${label}」`);
  }

  function getContainerItems(containerId: string) {
    return enabledPanelItems
      .filter((it) => {
        const pl = resolvedLayout.placements[it.viewKey];
        const cid =
          !pl || pl.standalone || pl.groupId === STANDALONE_GROUP_ID ? STANDALONE_GROUP_ID : pl.groupId;
        return cid === containerId;
      })
      .sort(
        (a, b) =>
          (resolvedLayout.placements[a.viewKey]?.order ?? 100) -
            (resolvedLayout.placements[b.viewKey]?.order ?? 100) ||
          a.displayName.localeCompare(b.displayName)
      );
  }

  function moveItemGroup(viewKey: string, targetGroupId: string) {
    const placements = { ...resolvedLayout.placements };
    const existing = placements[viewKey] || { groupId: targetGroupId, order: 999, hidden: false, standalone: false };
    placements[viewKey] = {
      ...existing,
      groupId: targetGroupId,
      standalone: targetGroupId === STANDALONE_GROUP_ID,
      order: 999,
    };
    persistLayout({ ...resolvedLayout, placements }, "已调整导航分组");
  }

  function moveItemStep(viewKey: string, containerId: string, delta: number) {
    const list = getContainerItems(containerId).map((x) => x.viewKey);
    const idx = list.indexOf(viewKey);
    const swap = idx + delta;
    if (idx < 0 || swap < 0 || swap >= list.length) return;
    [list[idx], list[swap]] = [list[swap], list[idx]];
    const placements = { ...resolvedLayout.placements };
    list.forEach((vk, i) => {
      placements[vk] = {
        ...(placements[vk] || { hidden: false }),
        groupId: containerId,
        standalone: containerId === STANDALONE_GROUP_ID,
        order: (i + 1) * 10,
      };
    });
    persistLayout({ ...resolvedLayout, placements });
  }

  function toggleItemVisibility(viewKey: string, visible: boolean) {
    const placements = { ...resolvedLayout.placements };
    if (!placements[viewKey]) return;
    placements[viewKey] = { ...placements[viewKey], hidden: !visible };
    persistLayout({ ...resolvedLayout, placements }, visible ? "已在侧边栏显示" : "已在侧边栏隐藏");
  }

  async function handleResetLayout() {
    setSaving(true);
    try {
      const res = await apiDelete<any>("/api/panel-layout");
      if (res?.layout) setLayout(res.layout);
      await refreshBootstrap();
      pushToast("已恢复默认侧栏布局", "success");
    } catch (err: any) {
      pushToast(err?.message || "恢复默认布局失败", "error");
    } finally {
      setSaving(false);
      setResetDialogOpen(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-3.5">
        <Skeleton className="h-14 w-full rounded-md" />
        <Skeleton className="h-44 w-full rounded-md" />
      </div>
    );
  }

  const renderContainerRows = (containerId: string) => {
    const list = getContainerItems(containerId);
    if (list.length === 0) {
      return (
        <div className="border-b border-dashed border-border py-4 text-center text-xs text-muted-foreground">
          此区域暂无面板插件，可通过下方其他条目的分组下拉菜单移入。
        </div>
      );
    }
    return (
      <div className="divide-y divide-border/80 border-b border-border">
        {list.map((it, idx) => {
          const pl = resolvedLayout.placements[it.viewKey];
          const hidden = Boolean(pl?.hidden);
          const groupVal = pl?.standalone || containerId === STANDALONE_GROUP_ID ? STANDALONE_GROUP_ID : containerId;
          return (
            <div
              key={it.viewKey}
              className={`flex flex-wrap items-center justify-between gap-3 py-2 ${hidden ? "opacity-60" : ""}`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{it.displayName}</span>
                  <span className="font-mono text-xs text-muted-foreground">#/{it.viewKey}</span>
                  {hidden && <Badge variant="secondary">已隐藏</Badge>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  size="sm"
                  value={groupVal}
                  onValueChange={(v: any) => v && moveItemGroup(it.viewKey, String(v))}
                >
                  <SelectTrigger className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      {resolvedLayout.groups.map((g) => (
                        <SelectItem key={g.id} value={g.id}>
                          {g.label}
                        </SelectItem>
                      ))}
                      <SelectItem value={STANDALONE_GROUP_ID}>顶级独立入口</SelectItem>
                    </SelectList>
                  </SelectContent>
                </Select>
                <div className="flex items-center gap-1">
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={idx === 0 || saving}
                    onClick={() => moveItemStep(it.viewKey, containerId, -1)}
                    aria-label="上移"
                  >
                    <ArrowUpIcon size={12} />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={idx === list.length - 1 || saving}
                    onClick={() => moveItemStep(it.viewKey, containerId, 1)}
                    aria-label="下移"
                  >
                    <ArrowDownIcon size={12} />
                  </Button>
                </div>
                <div className="flex items-center gap-1.5 pl-1">
                  <Switch
                    size="sm"
                    checked={!hidden}
                    disabled={saving}
                    onCheckedChange={(checked) => toggleItemVisibility(it.viewKey, Boolean(checked))}
                    aria-label="在侧栏显示"
                  />
                  <span className="text-xs text-muted-foreground">
                    {hidden ? <EyeSlashIcon size={14} /> : <EyeIcon size={14} />}
                  </span>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => onJumpToPlugin(it.plugin.id, "appearance")}
                >
                  外观
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <ToolbarBar
        className="border-b border-border pb-3"
        left={
          <div className="flex items-center gap-2">
            <LayoutIcon size={16} className="text-primary" />
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">侧栏布局编排</h2>
                {saving && <Badge variant="info">同步中…</Badge>}
              </div>
              <p className="text-xs text-muted-foreground">
                与左侧控制面板导航 1:1 同步，支持新建分组、排序、隐藏与独立入口管理。
              </p>
            </div>
          </div>
        }
        right={
          <Button variant="outline" size="sm" onClick={() => setResetDialogOpen(true)} disabled={saving}>
            <ArrowCounterClockwiseIcon size={14} />
            恢复默认布局
          </Button>
        }
      />

      {/* Create Group Inline Row */}
      <form
        onSubmit={handleCreateGroup}
        className="flex flex-wrap items-end gap-3 border-b border-border pb-4"
      >
        <div className="min-w-52 flex-1 space-y-1.5">
          <Label htmlFor="pl-new-group">新建侧栏分组</Label>
          <Input
            id="pl-new-group"
            value={newGroupName}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewGroupName(e.target.value)}
            placeholder="例如：媒体中心 / 开发工具 / 智能家居"
            maxLength={32}
          />
        </div>
        <div className="w-40 space-y-1.5">
          <Label>分组色调</Label>
          <Select value={newGroupTone} onValueChange={(v: any) => v && setNewGroupTone(String(v))}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectList>
                {TONE_OPTIONS.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectList>
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" disabled={!newGroupName.trim() || saving}>
          <FolderPlusIcon size={15} />
          创建分组
        </Button>
      </form>

      {/* Groups */}
      <div className="space-y-5">
        {resolvedLayout.groups.map((grp, gIdx) => {
          const isRenaming = renamingGroupId === grp.id;
          const count = getContainerItems(grp.id).length;
          return (
            <SectionCard
              key={grp.id}
              title={
                isRenaming ? (
                  <div className="flex items-center gap-2">
                    <Input
                      size="sm"
                      value={renameDraft}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRenameDraft(e.target.value)}
                      className="w-48"
                      autoFocus
                    />
                    <Button size="xs" onClick={() => commitRenameGroup(grp.id)}>
                      保存
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setRenamingGroupId("")}>
                      取消
                    </Button>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-2">
                    <span>{grp.label}</span>
                    <Badge variant="secondary" className="font-mono tabular-nums">
                      {count}
                    </Badge>
                    {count === 0 && (
                      <span className="text-xs font-normal text-muted-foreground">空分组在侧栏自动隐藏</span>
                    )}
                  </span>
                )
              }
              action={
                <div className="flex items-center gap-1">
                  {!isRenaming && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setRenamingGroupId(grp.id);
                        setRenameDraft(grp.label);
                      }}
                    >
                      <PencilSimpleIcon size={13} />
                      重命名
                    </Button>
                  )}
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={gIdx === 0 || saving}
                    onClick={() => moveGroup(grp.id, -1)}
                    aria-label="分组上移"
                  >
                    <ArrowUpIcon size={12} />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={gIdx === resolvedLayout.groups.length - 1 || saving}
                    onClick={() => moveGroup(grp.id, 1)}
                    aria-label="分组下移"
                  >
                    <ArrowDownIcon size={12} />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-destructive"
                    disabled={saving}
                    onClick={() => deleteGroup(grp.id)}
                    aria-label="删除分组"
                  >
                    <TrashIcon size={13} />
                  </Button>
                </div>
              }
            >
              {renderContainerRows(grp.id)}
            </SectionCard>
          );
        })}

        {/* Standalone zone */}
        <SectionCard
          title={
            <span className="inline-flex items-center gap-2">
              <span>顶级独立入口（不归属分组）</span>
              <Badge variant="secondary" className="font-mono tabular-nums">
                {getContainerItems(STANDALONE_GROUP_ID).length}
              </Badge>
            </span>
          }
          description="显示在左侧导航分组下方，适合系统日志等高频直达入口。"
        >
          {renderContainerRows(STANDALONE_GROUP_ID)}
        </SectionCard>
      </div>

      <AlertDialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>恢复默认侧栏布局？</AlertDialogTitle>
            <AlertDialogDescription>
              将恢复系统预设的分组结构与默认归属，不会停用或修改任何已安装插件的数据配置。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleResetLayout}>
              确认恢复
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ============================================================================
// Main View: PluginsView
// ============================================================================

export function PluginsView() {
  const { refreshBootstrap, pluginConfigTarget, clearPluginConfigTarget, pushToast } = useApp();

  const [subTab, setSubTab] = useState<SubTabId>("catalog");
  const [plugins, setPlugins] = useState<PluginSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState("");
  const [rescanning, setRescanning] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");

  // Toggle & Cascade AlertDialog
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());
  const [cascadeConfirm, setCascadeConfirm] = useState<CascadeConfirmState | null>(null);

  // Selected Plugin & Inspector State
  const [selectedId, setSelectedId] = useState<string>("");
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId>("config");
  const [detail, setDetail] = useState<PluginSummary | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [storageInfo, setStorageInfo] = useState<any>(null);
  const [readmeContent, setReadmeContent] = useState("");
  const [readmeExists, setReadmeExists] = useState(false);
  const [readmeDialogOpen, setReadmeDialogOpen] = useState(false);

  // Per-tab Independent Drafts & Dirty Tracking
  const [dirtyTabs, setDirtyTabs] = useState<Set<InspectorTabId>>(new Set());
  const [configDraft, setConfigDraft] = useState<Record<string, any>>({});
  const [secretDraft, setSecretDraft] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [navDraft, setNavDraft] = useState<NavDraft | null>(null);
  const [mcpDraft, setMcpDraft] = useState<McpDraft | null>(null);
  const [agentDraft, setAgentDraft] = useState<AgentDraft | null>(null);

  // Save / Action states
  const [savingTab, setSavingTab] = useState<InspectorTabId | null>(null);
  const [syncingMcp, setSyncingMcp] = useState(false);
  const [purgingStorage, setPurgingStorage] = useState(false);
  const [purgeDialogOpen, setPurgeDialogOpen] = useState(false);
  const [deleteCustomDialogOpen, setDeleteCustomDialogOpen] = useState(false);
  const [deletingCustom, setDeletingCustom] = useState(false);

  // Dirty switch confirmation
  const [pendingSwitch, setPendingSwitch] = useState<{ pluginId: string; tab?: InspectorTabId } | null>(null);

  // Inline MCP Tool Tester
  const [openTesterTool, setOpenTesterTool] = useState("");
  const [toolArgsMap, setToolArgsMap] = useState<Record<string, string>>({});
  const [toolResultMap, setToolResultMap] = useState<Record<string, string>>({});
  const [toolRunning, setToolRunning] = useState("");

  // Custom Plugin Create / Edit Modal
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [editingCustomPlugin, setEditingCustomPlugin] = useState<PluginSummary | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState(CUSTOM_PRESETS[0].id);
  const [customForm, setCustomForm] = useState<any>({ ...CUSTOM_PRESETS[0].values, secretValue: "" });
  const [savingCustom, setSavingCustom] = useState(false);

  // Layout groups for appearance dropdown
  const [layoutGroups, setLayoutGroups] = useState<LayoutGroup[]>(DEFAULT_PANEL_GROUPS);

  const detailReqSeq = useRef(0);

  const markDirty = useCallback((tab: InspectorTabId) => {
    setDirtyTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, []);

  const clearDirty = useCallback((tab: InspectorTabId) => {
    setDirtyTabs((prev) => {
      if (!prev.has(tab)) return prev;
      const next = new Set(prev);
      next.delete(tab);
      return next;
    });
  }, []);

  const initDraftsForPlugin = useCallback(
    (p: PluginSummary, options?: { onlyTab?: InspectorTabId; preserveDirty?: boolean }) => {
      const only = options?.onlyTab;
      const preserve = options?.preserveDirty;
      const should = (t: InspectorTabId) => {
        if (only && only !== t) return false;
        if (preserve && dirtyTabs.has(t)) return false;
        return true;
      };
      if (should("config")) {
        setConfigDraft({ ...(p.config && typeof p.config === "object" ? p.config : {}) });
        setSecretDraft("");
        setClearSecret(false);
      }
      if (should("appearance")) {
        setNavDraft(buildNavDraft(p));
      }
      if (should("mcp")) {
        setMcpDraft(buildMcpDraft(p));
      }
      if (should("agent")) {
        setAgentDraft(buildAgentDraft(p));
      }
    },
    [dirtyTabs]
  );

  const loadPluginDetail = useCallback(
    async (pid: string, opts?: { silent?: boolean; preserveDirty?: boolean; onlyResetTab?: InspectorTabId }) => {
      if (!pid) return;
      const seq = ++detailReqSeq.current;
      if (!opts?.silent) {
        setLoadingDetail(true);
        setDetailError("");
      }
      try {
        const [dRes, rRes, sRes] = await Promise.allSettled([
          apiGet<any>(`/api/plugins/${encodeURIComponent(pid)}`),
          apiGet<any>(`/api/plugins/${encodeURIComponent(pid)}/readme`),
          apiGet<any>(`/api/plugins/${encodeURIComponent(pid)}/storage`),
        ]);
        if (seq !== detailReqSeq.current) return;
        if (dRes.status !== "fulfilled" || !dRes.value?.plugin) {
          throw (dRes as PromiseRejectedResult).reason || new Error("读取插件详情失败");
        }
        const p: PluginSummary = dRes.value.plugin;
        setDetail(p);
        setReadmeContent(rRes.status === "fulfilled" ? String(rRes.value?.content || "") : "");
        setReadmeExists(rRes.status === "fulfilled" ? Boolean(rRes.value?.exists) : false);
        setStorageInfo(sRes.status === "fulfilled" ? sRes.value?.storage || p.storage || null : p.storage || null);
        initDraftsForPlugin(p, {
          onlyTab: opts?.onlyResetTab,
          preserveDirty: opts?.preserveDirty,
        });
        if (!opts?.preserveDirty && !opts?.onlyResetTab) {
          setDirtyTabs(new Set());
        }
        setDetailError("");
      } catch (err: any) {
        if (seq !== detailReqSeq.current) return;
        setDetailError(err?.message || "无法加载插件详情");
      } finally {
        if (seq === detailReqSeq.current) setLoadingDetail(false);
      }
    },
    [initDraftsForPlugin]
  );

  const loadPlugins = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) {
      setLoadingList(true);
      setListError("");
    }
    try {
      const [pRes, lRes] = await Promise.allSettled([
        apiGet<any>("/api/plugins"),
        apiGet<any>("/api/panel-layout"),
      ]);
      if (pRes.status !== "fulfilled") throw pRes.reason;
      const list: PluginSummary[] = Array.isArray(pRes.value?.plugins) ? pRes.value.plugins : [];
      setPlugins(list);
      if (lRes.status === "fulfilled" && Array.isArray(lRes.value?.layout?.groups)) {
        setLayoutGroups(lRes.value.layout.groups);
      }
      setListError("");
      return list;
    } catch (err: any) {
      setListError(err?.message || "加载插件列表失败");
      return [];
    } finally {
      if (!opts?.silent) setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    loadPlugins().then((list) => {
      if (list.length > 0 && !selectedId && !pluginConfigTarget?.pluginId) {
        setSelectedId(list[0].id);
        loadPluginDetail(list[0].id);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply deep-link from useApp().pluginConfigTarget
  useEffect(() => {
    if (!pluginConfigTarget?.pluginId || plugins.length === 0) return;
    const targetId = pluginConfigTarget.pluginId.toLowerCase();
    const match = plugins.find((p) => p.id.toLowerCase() === targetId);
    if (match) {
      setSubTab("catalog");
      setSelectedId(match.id);
      if (pluginConfigTarget.tab) {
        setInspectorTab(normalizeInspectorTab(pluginConfigTarget.tab));
      }
      setDirtyTabs(new Set());
      setOpenTesterTool("");
      loadPluginDetail(match.id);
    }
    clearPluginConfigTarget();
  }, [pluginConfigTarget, plugins, clearPluginConfigTarget, loadPluginDetail]);

  const applySelectPlugin = useCallback(
    (pid: string, tab?: InspectorTabId, skipConfirm = false) => {
      if (!pid) return;
      if (pid === selectedId) {
        if (tab) setInspectorTab(tab);
        return;
      }
      if (!skipConfirm && dirtyTabs.size > 0) {
        setPendingSwitch({ pluginId: pid, tab });
        return;
      }
      setSelectedId(pid);
      if (tab) setInspectorTab(tab);
      setDirtyTabs(new Set());
      setOpenTesterTool("");
      setToolArgsMap({});
      setToolResultMap({});
      loadPluginDetail(pid);
    },
    [selectedId, dirtyTabs.size, loadPluginDetail]
  );

  // Filtered & Grouped plugin list
  const filteredPlugins = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return plugins.filter((p) => {
      if (statusFilter === "enabled" && !p.enabled) return false;
      if (statusFilter === "disabled" && p.enabled) return false;
      if (sourceFilter !== "all" && String(p.source || "builtin").toLowerCase() !== sourceFilter) return false;
      if (!q) return true;
      return (
        String(p.name || "").toLowerCase().includes(q) ||
        String(p.uiOverride?.customName || "").toLowerCase().includes(q) ||
        String(p.id || "").toLowerCase().includes(q) ||
        String(p.description || "").toLowerCase().includes(q) ||
        (p.provides || []).some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [plugins, searchQuery, statusFilter, sourceFilter]);

  const groupedPlugins = useMemo(() => {
    const customExt: PluginSummary[] = [];
    const panelList: PluginSummary[] = [];
    const backgroundList: PluginSummary[] = [];
    for (const p of filteredPlugins) {
      const src = String(p.source || "builtin").toLowerCase();
      if (src === "custom" || src === "extension") {
        customExt.push(p);
      } else if (resolvePluginUiCategory(p) === "panel") {
        panelList.push(p);
      } else {
        backgroundList.push(p);
      }
    }
    return [
      { id: "panel", label: "面板插件", items: panelList },
      { id: "background", label: "后台与能力", items: backgroundList },
      { id: "custom", label: "自定义扩展", items: customExt },
    ];
  }, [filteredPlugins]);

  const stats = useMemo(() => {
    const total = plugins.length;
    const enabled = plugins.filter((p) => p.enabled).length;
    const mcpTools = plugins.reduce(
      (sum, p) => sum + (p.enabled && p.mcpEnabled ? Number(p.mcpSummary?.toolCount || p.mcpSummary?.tools?.length || 0) : 0),
      0
    );
    const customCount = plugins.filter((p) => p.source === "custom" || p.source === "extension").length;
    return { total, enabled, disabled: total - enabled, mcpTools, customCount };
  }, [plugins]);

  // Actions
  async function handleRescan() {
    setRescanning(true);
    try {
      const res = await apiPost<any>("/api/plugins/rescan", {});
      const added = Number(res?.added?.length ?? res?.addedCount ?? 0);
      await loadPlugins({ silent: true });
      await refreshBootstrap();
      if (selectedId) await loadPluginDetail(selectedId, { silent: true, preserveDirty: true });
      pushToast(added > 0 ? `扫描完成，新增 ${added} 个扩展插件` : "扩展目录扫描完成，暂无新增", "success");
    } catch (err: any) {
      pushToast(err?.message || "重扫插件失败", "error");
    } finally {
      setRescanning(false);
    }
  }

  async function handleTogglePlugin(pluginId: string, nextEnabled: boolean, cascade = false) {
    if (!pluginId || togglingIds.has(pluginId)) return;
    setTogglingIds((prev) => new Set(prev).add(pluginId));
    try {
      const res = await apiPost<any>(`/api/plugins/${encodeURIComponent(pluginId)}/toggle`, {
        enabled: nextEnabled,
        cascade,
      });
      const affected: string[] = Array.isArray(res?.affectedIds) ? res.affectedIds : [pluginId];
      pushToast(
        nextEnabled ? `已启用插件（影响 ${affected.length} 项）` : `已停用插件（影响 ${affected.length} 项）`,
        "success"
      );
      await loadPlugins({ silent: true });
      await refreshBootstrap();
      if (selectedId && affected.includes(selectedId)) {
        await loadPluginDetail(selectedId, { silent: true, preserveDirty: true });
      }
    } catch (err: any) {
      const apiErr = err instanceof ApiError ? err : null;
      const data: any = apiErr?.data;
      const code = data?.code;
      if (apiErr?.status === 409 && (code === "PLUGIN_DEPENDENCY_BLOCKED" || code === "PLUGIN_DEPENDENCY_DISABLED")) {
        const deps: string[] =
          code === "PLUGIN_DEPENDENCY_BLOCKED"
            ? Array.isArray(data?.dependents)
              ? data.dependents
              : []
            : Array.isArray(data?.disabledDependencies)
              ? data.disabledDependencies
              : [];
        const pName = plugins.find((p) => p.id === pluginId)?.name || pluginId;
        setCascadeConfirm({ pluginId, pluginName: pName, nextEnabled, code, deps });
      } else {
        pushToast(err?.message || "切换插件状态失败", "error");
      }
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(pluginId);
        return next;
      });
    }
  }

  // Save Tab 1: Config
  async function handleSaveConfig() {
    if (!detail || savingTab) return;
    setSavingTab("config");
    try {
      const payload: Record<string, any> = { config: configDraft };
      if (clearSecret) payload.clearSecret = true;
      else if (secretDraft.trim()) payload.secretValue = secretDraft.trim();
      const res = await apiPut<any>(`/api/plugins/${encodeURIComponent(detail.id)}/config`, payload);
      const updated: PluginSummary = res?.plugin || detail;
      setDetail(updated);
      // Only reset config draft — preserve unsaved edits in other tabs!
      setConfigDraft({ ...(updated.config && typeof updated.config === "object" ? updated.config : {}) });
      setSecretDraft("");
      setClearSecret(false);
      clearDirty("config");
      pushToast("参数配置已保存", "success");
      await loadPlugins({ silent: true });
      await refreshBootstrap();
    } catch (err: any) {
      pushToast(err?.message || "保存参数配置失败", "error");
    } finally {
      setSavingTab(null);
    }
  }

  async function handlePurgeStorage() {
    if (!detail) return;
    setPurgingStorage(true);
    try {
      await apiDelete(`/api/plugins/${encodeURIComponent(detail.id)}/storage`);
      pushToast("已清空插件隔离存储数据", "success");
      const sRes = await apiGet<any>(`/api/plugins/${encodeURIComponent(detail.id)}/storage`).catch(() => null);
      if (sRes?.storage) setStorageInfo(sRes.storage);
      await loadPlugins({ silent: true });
    } catch (err: any) {
      pushToast(err?.message || "清空隔离存储失败", "error");
    } finally {
      setPurgingStorage(false);
      setPurgeDialogOpen(false);
    }
  }

  // Save Tab 2: Appearance & Navigation
  async function handleSaveAppearance(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !navDraft || savingTab) return;
    setSavingTab("appearance");
    try {
      const chosenGroup = navDraft.customGroupId === DEFAULT_GROUP_SENTINEL ? "" : navDraft.customGroupId.trim();
      const isStandalone = chosenGroup === STANDALONE_GROUP_ID || navDraft.customZone === "panel-bottom";
      const payload = {
        customName: navDraft.customName.trim(),
        customShortName: navDraft.customShortName.trim(),
        customZone: isStandalone ? "panel-bottom" : navDraft.customZone,
        customGroupId: isStandalone ? "" : chosenGroup,
        customOrder: navDraft.customOrder !== "" ? Number(navDraft.customOrder) : null,
        customIcon: navDraft.iconValue.trim()
          ? { type: navDraft.iconType, value: navDraft.iconValue.trim(), tone: navDraft.iconTone }
          : null,
        hiddenInNav: Boolean(navDraft.hiddenInNav),
      };
      await apiPut(`/api/plugins/${encodeURIComponent(detail.id)}/ui-override`, payload);
      clearDirty("appearance");
      pushToast("导航与外观已更新", "success");
      await loadPlugins({ silent: true });
      await refreshBootstrap();
      await loadPluginDetail(detail.id, { silent: true, preserveDirty: true, onlyResetTab: "appearance" });
    } catch (err: any) {
      pushToast(err?.message || "保存导航与外观失败", "error");
    } finally {
      setSavingTab(null);
    }
  }

  async function handleResetAppearance() {
    if (!detail || savingTab) return;
    setSavingTab("appearance");
    try {
      await apiDelete(`/api/plugins/${encodeURIComponent(detail.id)}/ui-override`);
      clearDirty("appearance");
      pushToast("已恢复默认导航与外观", "success");
      await loadPlugins({ silent: true });
      await refreshBootstrap();
      await loadPluginDetail(detail.id, { silent: true, preserveDirty: true, onlyResetTab: "appearance" });
    } catch (err: any) {
      pushToast(err?.message || "恢复默认外观失败", "error");
    } finally {
      setSavingTab(null);
    }
  }

  // Save Tab 3: MCP & Tools
  async function handleSaveMcp(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !mcpDraft || savingTab) return;
    setSavingTab("mcp");
    try {
      // CRITICAL: only submit explicitly overridden tools
      const toolsOverride: Record<string, { approvalMode: string }> = {};
      for (const [rawName, modeVal] of Object.entries(mcpDraft.explicitToolOverrides || {})) {
        if (rawName && modeVal) {
          toolsOverride[rawName] = { approvalMode: modeVal };
        }
      }
      const res = await apiPut<any>(`/api/plugins/${encodeURIComponent(detail.id)}/config`, {
        mcpEnabled: mcpDraft.mcpEnabled,
        mcpOverrides: {
          namespace: mcpDraft.namespace.trim(),
          systemHint: mcpDraft.systemHint.trim(),
          defaultApprovalMode: mcpDraft.defaultApprovalMode,
          defaultRoles: mcpDraft.defaultRoles,
          tools: toolsOverride,
        },
      });
      const updated: PluginSummary = res?.plugin || detail;
      setDetail(updated);
      setMcpDraft(buildMcpDraft(updated));
      clearDirty("mcp");
      pushToast("MCP 与工具策略已保存", "success");
      await loadPlugins({ silent: true });
      await refreshBootstrap();
    } catch (err: any) {
      pushToast(err?.message || "保存 MCP 配置失败", "error");
    } finally {
      setSavingTab(null);
    }
  }

  async function handleSyncMcpTools() {
    if (!detail || syncingMcp) return;
    setSyncingMcp(true);
    try {
      const res = await apiPost<any>(`/api/plugins/${encodeURIComponent(detail.id)}/mcp/sync`, { force: true });
      pushToast(`已同步 ${res?.tools?.length ?? 0} 个外部 MCP 工具`, "success");
      await loadPluginDetail(detail.id, { silent: true, preserveDirty: true });
    } catch (err: any) {
      pushToast(err?.message || "同步外部 MCP 工具失败", "error");
    } finally {
      setSyncingMcp(false);
    }
  }

  async function handleRunToolTest(fullName: string) {
    if (!detail || toolRunning) return;
    let parsedArgs: Record<string, any> = {};
    const raw = (toolArgsMap[fullName] ?? "{}").trim();
    if (raw) {
      try {
        parsedArgs = JSON.parse(raw);
      } catch {
        pushToast("工具调用参数不是合法的 JSON 格式", "warning");
        return;
      }
    }
    setToolRunning(fullName);
    try {
      const res = await apiPost<any>(`/api/plugins/${encodeURIComponent(detail.id)}/mcp/test`, {
        toolName: fullName,
        args: parsedArgs,
      });
      setToolResultMap((prev) => ({ ...prev, [fullName]: JSON.stringify(res, null, 2) }));
      pushToast(`工具测试完成 (${res?.durationMs ?? 0} ms)`, res?.ok === false ? "warning" : "success");
    } catch (err: any) {
      setToolResultMap((prev) => ({
        ...prev,
        [fullName]: `ERROR (${err?.status || "ERR"}): ${err?.message || String(err)}`,
      }));
      pushToast(err?.message || "工具调用测试失败", "error");
    } finally {
      setToolRunning("");
    }
  }

  // Save Tab 4: Agent
  async function handleSaveAgent(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !agentDraft || savingTab) return;
    setSavingTab("agent");
    try {
      const redlines = agentDraft.redlinesText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await apiPut<any>(`/api/plugins/${encodeURIComponent(detail.id)}/config`, {
        agentOverrides: {
          proactiveSource: {
            enabled: Boolean(agentDraft.enabled),
            triggerMode: agentDraft.triggerMode,
            pollEndpoint: agentDraft.pollEndpoint.trim(),
            intervalSec: Math.max(15, Number(agentDraft.intervalSec) || 300),
            triagePromptHint: agentDraft.triagePromptHint.trim(),
            defaultAutonomy: agentDraft.defaultAutonomy,
            redlines,
          },
        },
      });
      const updated: PluginSummary = res?.plugin || detail;
      setDetail(updated);
      setAgentDraft(buildAgentDraft(updated));
      clearDirty("agent");
      pushToast("Agent 主动接入配置已保存", "success");
      await loadPlugins({ silent: true });
      await refreshBootstrap();
    } catch (err: any) {
      pushToast(err?.message || "保存 Agent 配置失败", "error");
    } finally {
      setSavingTab(null);
    }
  }

  // Custom Plugin Create / Edit / Delete
  function openCreateCustomModal(existing?: PluginSummary | null) {
    if (existing) {
      setEditingCustomPlugin(existing);
      setSelectedPresetId("");
      setCustomForm({
        id: existing.id || "",
        name: existing.name || "",
        shortName: existing.shortName || "",
        protocol: existing.protocol || "http-service",
        tone: existing.tone || "teal",
        description: existing.description || "",
        navZone: existing.nav?.zone || "panel-group",
        navGroup:
          (typeof existing.nav?.group === "object" ? existing.nav?.group?.id : "") ||
          layoutGroups[0]?.id ||
          "portal-assets",
        iframeUrl: existing.manifest?.iframe?.url || "",
        baseUrl: existing.manifest?.http?.baseUrl || "",
        authType:
          existing.manifest?.http?.authType || existing.manifest?.mcp?.connection?.authType || "bearer",
        mcpUrl: existing.manifest?.mcp?.connection?.url || "",
        mcpTransport: existing.manifest?.mcp?.connection?.transport || "streamable-http",
        mcpNamespace: existing.manifest?.mcp?.namespace || existing.id || "",
        mcpSystemHint: existing.manifest?.mcp?.systemHint || "",
        widgetTemplate: existing.homeWidgets?.[0]?.template || "stat-kpi",
        widgetSlot: existing.homeWidgets?.[0]?.slot || "hero-kpi",
        widgetSize: existing.homeWidgets?.[0]?.size || "sm",
        widgetDataUrl: existing.homeWidgets?.[0]?.dataSource?.url || "",
        widgetStaticJson: existing.homeWidgets?.[0]?.dataSource?.staticData
          ? JSON.stringify(existing.homeWidgets[0].dataSource.staticData, null, 2)
          : "",
        proactiveEnabled: Boolean(existing.agentSummary?.proactiveSource?.enabled),
        triggerMode: existing.agentSummary?.proactiveSource?.triggerMode || "poll",
        pollEndpoint: existing.agentSummary?.proactiveSource?.pollEndpoint || "",
        intervalSec: existing.agentSummary?.proactiveSource?.intervalSec || 300,
        defaultAutonomy: existing.agentSummary?.proactiveSource?.defaultAutonomy || "propose",
        triagePromptHint: existing.agentSummary?.proactiveSource?.triagePromptHint || "",
        redlines: (existing.agentSummary?.proactiveSource?.redlines || [])
          .map((r: any) => (typeof r === "string" ? r : r?.rule || ""))
          .filter(Boolean)
          .join("\n"),
        secretValue: "",
      });
    } else {
      setEditingCustomPlugin(null);
      setSelectedPresetId(CUSTOM_PRESETS[0].id);
      setCustomForm({ ...CUSTOM_PRESETS[0].values, secretValue: "" });
    }
    setCustomModalOpen(true);
  }

  async function handleSubmitCustomPlugin(e: React.FormEvent) {
    e.preventDefault();
    const cleanId = String(customForm.id || "").trim().toLowerCase();
    if (!cleanId) {
      pushToast("请填写合法的插件 ID", "warning");
      return;
    }
    let staticData: any = undefined;
    if (customForm.protocol === "declarative-card" && String(customForm.widgetStaticJson || "").trim()) {
      try {
        staticData = JSON.parse(customForm.widgetStaticJson);
      } catch (err: any) {
        pushToast(`静态 JSON 数据格式无效：${err?.message}`, "warning");
        return;
      }
    }

    const matchedGrp = layoutGroups.find((g) => g.id === customForm.navGroup);
    const navItems =
      customForm.navZone && customForm.navZone !== "hidden"
        ? [
            {
              id: cleanId,
              view: cleanId,
              label: customForm.name.trim() || cleanId,
              shortLabel: customForm.shortName.trim() || customForm.name.trim() || cleanId,
              order: 80,
              icon: { type: "builtin", value: "puzzle", tone: customForm.tone || "teal" },
            },
          ]
        : [];

    const manifest: Record<string, any> = {
      id: cleanId,
      name: customForm.name.trim() || cleanId,
      shortName: customForm.shortName.trim() || customForm.name.trim() || cleanId,
      version: "1.0.0",
      protocol: customForm.protocol,
      category: "custom",
      tone: customForm.tone || "teal",
      description: String(customForm.description || "").trim(),
      defaultEnabled: true,
      nav: {
        zone: customForm.navZone || "hidden",
        group:
          customForm.navGroup && customForm.navGroup !== STANDALONE_GROUP_ID
            ? {
                id: customForm.navGroup,
                label: matchedGrp?.label || customForm.navGroup,
                order: matchedGrp?.order || 60,
              }
            : null,
        items: navItems,
      },
    };

    if (customForm.protocol === "iframe-embed") {
      manifest.iframe = {
        url: String(customForm.iframeUrl || "").trim(),
        sandbox: "allow-same-origin allow-scripts allow-forms allow-popups",
        height: "100%",
      };
    }
    if (customForm.protocol === "http-service" || customForm.baseUrl) {
      manifest.http = {
        baseUrl: String(customForm.baseUrl || "").trim(),
        authType: customForm.authType || "bearer",
        allowPrivateLan: true,
      };
    }
    if (customForm.protocol === "mcp-only") {
      manifest.mcp = {
        enabled: true,
        mode: "external-endpoint",
        namespace: customForm.mcpNamespace?.trim() || cleanId.replace(/[^a-z0-9_]+/g, "_"),
        systemHint: String(customForm.mcpSystemHint || "").trim(),
        connection: {
          url: String(customForm.mcpUrl || "").trim(),
          transport: customForm.mcpTransport || "streamable-http",
          authType: customForm.authType || "bearer",
          allowPrivateLan: true,
        },
        policy: { defaultRoles: ["chief", "operator"], defaultApprovalMode: "auto" },
      };
    } else if (customForm.protocol === "http-service" && customForm.baseUrl) {
      manifest.mcp = {
        enabled: true,
        mode: "http-action-bridge",
        namespace: customForm.mcpNamespace?.trim() || cleanId.replace(/[^a-z0-9_]+/g, "_"),
        systemHint: String(customForm.mcpSystemHint || "").trim(),
        connection: {
          baseUrl: String(customForm.baseUrl || "").trim(),
          authType: customForm.authType || "bearer",
        },
        actions: [
          {
            name: "list_events",
            description: "拉取外部服务待处理事件列表",
            method: "GET",
            path: String(customForm.pollEndpoint || "").trim() || "/v1/events",
            riskLevel: "low",
            approvalMode: "auto",
          },
        ],
      };
    }
    if (customForm.protocol === "declarative-card") {
      manifest.homeWidgets = [
        {
          id: `${cleanId}-card`,
          title: customForm.name.trim() || cleanId,
          description: String(customForm.description || "").trim(),
          slot: customForm.widgetSlot || "hero-kpi",
          size: customForm.widgetSize || "sm",
          allowedSizes: ["sm", "md", "lg", "full"],
          renderMode: "template-card",
          template: customForm.widgetTemplate || "stat-kpi",
          dataSource: customForm.widgetDataUrl?.trim()
            ? { url: customForm.widgetDataUrl.trim(), method: "GET" }
            : staticData !== undefined
              ? { staticData }
              : { staticData: { value: "0", subtitle: "待配置数据源" } },
        },
      ];
    }
    if (customForm.proactiveEnabled) {
      const redlines = String(customForm.redlines || "")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      manifest.agent = {
        proactiveSource: {
          enabled: true,
          sourceId: cleanId,
          label: customForm.name.trim() || cleanId,
          triggerMode: customForm.triggerMode || "poll",
          pollEndpoint: String(customForm.pollEndpoint || "").trim(),
          intervalSec: Math.max(15, Number(customForm.intervalSec) || 300),
          triagePromptHint: String(customForm.triagePromptHint || "").trim(),
          defaultAutonomy: customForm.defaultAutonomy || "propose",
          redlines,
        },
      };
    }

    setSavingCustom(true);
    try {
      const body: Record<string, any> = { manifest };
      if (customForm.secretValue) body.secretValue = customForm.secretValue;
      if (editingCustomPlugin) {
        await apiPut(`/api/plugins/custom/${encodeURIComponent(cleanId)}`, body);
        pushToast(`已更新自定义插件「${manifest.name}」`, "success");
      } else {
        await apiPost("/api/plugins/custom", body);
        pushToast(`已创建并启用自定义插件「${manifest.name}」`, "success");
      }
      setCustomModalOpen(false);
      await loadPlugins({ silent: true });
      await refreshBootstrap();
      setSelectedId(cleanId);
      setDirtyTabs(new Set());
      await loadPluginDetail(cleanId);
    } catch (err: any) {
      pushToast(err?.message || "保存自定义插件失败", "error");
    } finally {
      setSavingCustom(false);
    }
  }

  async function handleDeleteCustomPlugin() {
    if (!detail) return;
    setDeletingCustom(true);
    try {
      await apiDelete(`/api/plugins/custom/${encodeURIComponent(detail.id)}`);
      pushToast(`已删除自定义插件「${detail.name}」`, "success");
      setDeleteCustomDialogOpen(false);
      setDirtyTabs(new Set());
      const nextList = await loadPlugins({ silent: true });
      await refreshBootstrap();
      if (nextList.length > 0) {
        setSelectedId(nextList[0].id);
        await loadPluginDetail(nextList[0].id);
      } else {
        setSelectedId("");
        setDetail(null);
      }
    } catch (err: any) {
      pushToast(err?.message || "删除自定义插件失败", "error");
    } finally {
      setDeletingCustom(false);
    }
  }

  const webhookUrl = detail
    ? `${window.location.origin}/api/plugins/${encodeURIComponent(detail.id)}/webhook`
    : "";

  const schemaFields: PluginConfigField[] = Array.isArray(detail?.manifest?.configSchema)
    ? detail!.manifest!.configSchema!
    : [];
  const mcpTools: PluginMcpTool[] = Array.isArray(detail?.mcpSummary?.tools) ? detail!.mcpSummary!.tools! : [];
  const mcpMode = detail?.mcpSummary?.mode || detail?.manifest?.mcp?.mode || "none";
  const inboxActions = Array.isArray(detail?.agentSummary?.inboxActions) ? detail!.agentSummary!.inboxActions! : [];

  return (
    <PageFrame fullBleed className="bg-background">
      {/* Top Workbench Header & Subtab Switcher */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-border bg-background px-4 py-2.5 md:px-5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-base font-semibold tracking-tight text-foreground">插件配置中心</h1>
            <Badge variant="secondary" className="font-mono text-[11px] tabular-nums">
              已启用 {stats.enabled}/{stats.total}
            </Badge>
            <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
              MCP 工具 {stats.mcpTools}
            </Badge>
            <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
              扩展/自定义 {stats.customCount}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            统一管理面板模块、后台能力、MCP 工具审批策略、角色权限矩阵与侧栏导航编排。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <SegmentedControl
            size="sm"
            value={subTab}
            onValueChange={(v: any) => v && setSubTab(v as SubTabId)}
          >
            <SegmentedControlItem value="catalog">插件目录</SegmentedControlItem>
            <SegmentedControlItem value="role-matrix">角色权限矩阵</SegmentedControlItem>
            <SegmentedControlItem value="panel-layout">侧栏布局编排</SegmentedControlItem>
          </SegmentedControl>

          <Button variant="outline" size="sm" busy={rescanning} onClick={handleRescan}>
            <ArrowsClockwiseIcon size={14} />
            重扫插件
          </Button>
          <Button size="sm" onClick={() => openCreateCustomModal(null)}>
            <PlusIcon size={14} />
            新建自定义插件
          </Button>
        </div>
      </div>

      {/* Subtab Content */}
      {subTab === "role-matrix" ? (
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3.5 md:px-5 md:py-4">
          <RolePermissionMatrixTab />
        </div>
      ) : subTab === "panel-layout" ? (
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3.5 md:px-5 md:py-4">
          <PanelLayoutTab
            plugins={plugins}
            onJumpToPlugin={(pid, tab) => {
              setSubTab("catalog");
              applySelectPlugin(pid, tab);
            }}
          />
        </div>
      ) : loadingList ? (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="w-full shrink-0 space-y-2.5 border-b border-border p-3 lg:w-[320px] lg:border-r lg:border-b-0">
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-64 w-full rounded-md" />
          </div>
          <div className="flex-1 space-y-3 p-5">
            <Skeleton className="h-10 w-1/2 rounded-md" />
            <Skeleton className="h-64 w-full rounded-md" />
          </div>
        </div>
      ) : listError ? (
        <div className="p-4 md:p-5">
          <Alert variant="destructive">
            <WarningCircleIcon size={16} />
            <AlertTitle>插件列表加载失败</AlertTitle>
            <AlertDescription className="flex items-center justify-between gap-3">
              <span>{listError}</span>
              <Button size="sm" variant="outline" onClick={() => loadPlugins()}>
                重试
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : (
        /* Full-Bleed Flat Split-Pane Workbench */
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Left Master List Pane */}
          <aside className="flex min-h-[300px] w-full shrink-0 flex-col border-b border-border bg-muted/15 lg:min-h-0 lg:w-[312px] lg:border-r lg:border-b-0 xl:w-[336px]">
            <div className="shrink-0 space-y-2 border-b border-border px-3 py-2.5">
              <div className="relative">
                <MagnifyingGlassIcon
                  size={15}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  size="sm"
                  value={searchQuery}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
                  placeholder="搜索插件名称、ID 或能力..."
                  className="pl-8"
                />
              </div>

              <SegmentedControl
                size="sm"
                fullWidth
                value={statusFilter}
                onValueChange={(v: any) => v && setStatusFilter(v as StatusFilter)}
              >
                <SegmentedControlItem value="all">全部 ({stats.total})</SegmentedControlItem>
                <SegmentedControlItem value="enabled">已启用 ({stats.enabled})</SegmentedControlItem>
                <SegmentedControlItem value="disabled">已停用 ({stats.disabled})</SegmentedControlItem>
              </SegmentedControl>

              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "all", label: "全部来源" },
                    { id: "builtin", label: "内置" },
                    { id: "extension", label: "扩展" },
                    { id: "custom", label: "自定义" },
                  ] as const
                ).map((src) => (
                  <Button
                    key={src.id}
                    size="xs"
                    variant={sourceFilter === src.id ? "secondary" : "ghost"}
                    onClick={() => setSourceFilter(src.id)}
                  >
                    {src.label}
                  </Button>
                ))}
              </div>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="space-y-3 py-2">
                {filteredPlugins.length === 0 ? (
                  <EmptyBlock
                    className="py-8"
                    title="未找到匹配插件"
                    description="可尝试清除搜索词或调整状态与来源筛选。"
                  />
                ) : (
                  groupedPlugins.map((group) => {
                    if (group.items.length === 0) return null;
                    return (
                      <div key={group.id} className="space-y-0.5">
                        <div className="flex items-center justify-between px-3 py-1 text-[11px] font-medium text-muted-foreground">
                          <span>{group.label}</span>
                          <span className="font-mono tabular-nums">{group.items.length}</span>
                        </div>
                        <div className="divide-y divide-border/40">
                          {group.items.map((p) => {
                            const isSelected = p.id === selectedId;
                            const isToggling = togglingIds.has(p.id);
                            const displayName = p.uiOverride?.customName || p.name;
                            return (
                              <div
                                key={p.id}
                                role="button"
                                tabIndex={0}
                                onClick={() => applySelectPlugin(p.id)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    applySelectPlugin(p.id);
                                  }
                                }}
                                className={`group flex cursor-pointer items-center justify-between gap-2.5 border-l-2 px-3 py-2 transition-colors ${
                                  isSelected
                                    ? "border-l-primary bg-accent text-accent-foreground"
                                    : "border-l-transparent hover:bg-muted/60"
                                } ${!p.enabled ? "opacity-70" : ""}`}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <Dot tone={p.enabled ? "success" : "neutral"} size="sm" />
                                    <span className="truncate text-sm font-medium">{displayName}</span>
                                    <Badge variant="outline" className="h-4 px-1 text-[10px]">
                                      {sourceLabel(p.source)}
                                    </Badge>
                                  </div>
                                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                                    <span className="truncate font-mono">{p.id}</span>
                                    {p.secretConfigured && (
                                      <span className="inline-flex items-center gap-0.5 text-foreground/70">
                                        <KeyIcon size={10} /> Vault
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  onKeyDown={(e) => e.stopPropagation()}
                                >
                                  <Switch
                                    size="sm"
                                    checked={p.enabled}
                                    disabled={isToggling}
                                    onCheckedChange={(checked) => handleTogglePlugin(p.id, Boolean(checked))}
                                    aria-label={`切换 ${displayName}`}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </ScrollArea>
          </aside>

          {/* Right Detail Inspector Pane */}
          <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            {!selectedId ? (
              <div className="flex flex-1 items-center justify-center p-8">
                <EmptyBlock
                  icon={<PuzzlePieceIcon size={24} />}
                  title="选择一个插件查看与配置"
                  description="从左侧列表选择任意插件，即可配置参数、导航外观、MCP 工具与主动源。"
                />
              </div>
            ) : loadingDetail ? (
              <div className="space-y-3.5 p-5">
                <Skeleton className="h-10 w-2/3 rounded-md" />
                <Skeleton className="h-8 w-full rounded-md" />
                <Skeleton className="h-56 w-full rounded-md" />
              </div>
            ) : detailError || !detail ? (
              <div className="p-5">
                <Alert variant="destructive">
                  <WarningCircleIcon size={16} />
                  <AlertTitle>加载插件详情失败</AlertTitle>
                  <AlertDescription className="flex items-center justify-between">
                    <span>{detailError || "未找到该插件"}</span>
                    <Button size="sm" variant="outline" onClick={() => loadPluginDetail(selectedId)}>
                      重试
                    </Button>
                  </AlertDescription>
                </Alert>
              </div>
            ) : (
              <>
                {/* Inspector Header */}
                <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold tracking-tight">
                        {detail.uiOverride?.customName || detail.name}
                      </h2>
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {detail.id} · v{detail.version || "1.0.0"}
                      </Badge>
                      <Badge variant="secondary">
                        {resolvePluginUiCategory(detail) === "panel" ? "面板插件" : "后台能力"}
                      </Badge>
                      <Badge variant="outline">{sourceLabel(detail.source)}</Badge>
                      {dirtyTabs.size > 0 && <Badge variant="warning">有未保存修改</Badge>}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {detail.description || "暂无插件描述信息"}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button variant="outline" size="sm" onClick={() => setReadmeDialogOpen(true)}>
                      <BookOpenTextIcon size={14} />
                      README
                    </Button>
                    {detail.source === "custom" && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openCreateCustomModal(detail)}
                        >
                          <PencilSimpleIcon size={14} />
                          编辑定义
                        </Button>
                        <Button
                          variant="destructive-outline"
                          size="sm"
                          onClick={() => setDeleteCustomDialogOpen(true)}
                        >
                          <TrashIcon size={14} />
                          删除
                        </Button>
                      </>
                    )}
                    <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1">
                      <span className="text-xs font-medium">{detail.enabled ? "已启用" : "已停用"}</span>
                      <Switch
                        size="sm"
                        checked={detail.enabled}
                        disabled={togglingIds.has(detail.id)}
                        onCheckedChange={(checked) => handleTogglePlugin(detail.id, Boolean(checked))}
                      />
                    </div>
                  </div>
                </div>

                {/* Inspector Tabs */}
                <Tabs
                  value={inspectorTab}
                  onValueChange={(v: any) => v && setInspectorTab(v as InspectorTabId)}
                  className="flex min-h-0 flex-1 flex-col gap-0"
                >
                  <div className="shrink-0 border-b border-border px-5 py-2">
                    <TabsList>
                      <TabsTrigger value="config">
                        <SlidersHorizontalIcon size={14} />
                        <span>参数配置</span>
                        {dirtyTabs.has("config") && <Dot tone="warning" size="sm" />}
                      </TabsTrigger>
                      <TabsTrigger value="appearance">
                        <LayoutIcon size={14} />
                        <span>导航与外观</span>
                        {dirtyTabs.has("appearance") && <Dot tone="warning" size="sm" />}
                      </TabsTrigger>
                      <TabsTrigger value="mcp">
                        <WrenchIcon size={14} />
                        <span>MCP 与工具</span>
                        {mcpTools.length > 0 && (
                          <span className="font-mono text-[11px] opacity-75">({mcpTools.length})</span>
                        )}
                        {dirtyTabs.has("mcp") && <Dot tone="warning" size="sm" />}
                      </TabsTrigger>
                      <TabsTrigger value="agent">
                        <RobotIcon size={14} />
                        <span>Agent 与详情</span>
                        {dirtyTabs.has("agent") && <Dot tone="warning" size="sm" />}
                      </TabsTrigger>
                    </TabsList>
                  </div>

                  <ScrollArea className="min-h-0 flex-1">
                    {/* TAB 1: 参数配置 */}
                    <TabsContent value="config" className="space-y-6 px-5 py-4">
                      <SectionCard
                        title="运行参数与 Vault 凭据"
                        description="保存此页签不会影响其他页签尚未保存的草稿。"
                        action={
                          <Badge variant={detail.secretConfigured ? "success" : "secondary"}>
                            {detail.secretConfigured ? "已托管 Vault 密钥" : "未配置密钥"}
                          </Badge>
                        }
                        footer={
                          <>
                            <span>密钥以 vault:// 引用持久化，永不回显明文</span>
                            <Button size="sm" busy={savingTab === "config"} onClick={handleSaveConfig}>
                              保存参数配置
                            </Button>
                          </>
                        }
                      >
                        <div className="space-y-4">

                        {schemaFields.length === 0 ? (
                          <div className="space-y-3">
                            <p className="text-xs text-muted-foreground">
                              该插件未声明结构化参数 Schema，你仍可托管或清空其 Vault 凭据。
                            </p>
                            <div className="space-y-1.5">
                              <Label htmlFor="plugin-secret-fallback">Vault 访问凭据 / Token</Label>
                              <Input
                                id="plugin-secret-fallback"
                                type="password"
                                value={secretDraft}
                                disabled={clearSecret}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                  setSecretDraft(e.target.value);
                                  markDirty("config");
                                }}
                                placeholder={
                                  detail.secretConfigured
                                    ? "已配置，留空保持不变，输入新值覆盖"
                                    : "输入密钥或 Token（AES-256-GCM 加密存储）"
                                }
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            {schemaFields.map((field) => {
                              if (!field.key) return null;
                              if (field.secret) {
                                return (
                                  <div key={field.key} className="space-y-1.5 md:col-span-2">
                                    <Label>
                                      {field.label || field.key}
                                      {field.env && (
                                        <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                                          ({field.env})
                                        </span>
                                      )}
                                    </Label>
                                    <Input
                                      type="password"
                                      value={secretDraft}
                                      disabled={clearSecret}
                                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                        setSecretDraft(e.target.value);
                                        markDirty("config");
                                      }}
                                      placeholder={
                                        detail.secretConfigured
                                          ? "已加密托管，留空保持不变"
                                          : "输入密钥 / API Token"
                                      }
                                    />
                                    {field.description && (
                                      <p className="text-[11px] text-muted-foreground">{field.description}</p>
                                    )}
                                  </div>
                                );
                              }
                              if (field.type === "boolean") {
                                const checked =
                                  configDraft[field.key] !== undefined
                                    ? Boolean(configDraft[field.key])
                                    : Boolean(field.default);
                                return (
                                  <div
                                    key={field.key}
                                    className="flex items-start justify-between gap-3 rounded-lg border border-border p-3"
                                  >
                                    <div className="space-y-0.5">
                                      <Label className="text-xs font-medium">{field.label || field.key}</Label>
                                      {field.description && (
                                        <p className="text-[11px] text-muted-foreground">{field.description}</p>
                                      )}
                                    </div>
                                    <Switch
                                      size="sm"
                                      checked={checked}
                                      onCheckedChange={(v) => {
                                        setConfigDraft((prev) => ({ ...prev, [field.key]: Boolean(v) }));
                                        markDirty("config");
                                      }}
                                    />
                                  </div>
                                );
                              }
                              if (field.type === "select" && Array.isArray(field.options) && field.options.length > 0) {
                                const curVal = String(configDraft[field.key] ?? field.default ?? "");
                                return (
                                  <div key={field.key} className="space-y-1.5">
                                    <Label>{field.label || field.key}</Label>
                                    <Select
                                      value={curVal}
                                      onValueChange={(v: any) => {
                                        if (v !== null && v !== undefined) {
                                          setConfigDraft((prev) => ({ ...prev, [field.key]: String(v) }));
                                          markDirty("config");
                                        }
                                      }}
                                    >
                                      <SelectTrigger>
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectList>
                                          {field.options.map((opt) => {
                                            const val = typeof opt === "object" ? String(opt.value) : String(opt);
                                            const lbl = typeof opt === "object" ? String(opt.label ?? val) : val;
                                            return (
                                              <SelectItem key={val} value={val}>
                                                {lbl}
                                              </SelectItem>
                                            );
                                          })}
                                        </SelectList>
                                      </SelectContent>
                                    </Select>
                                    {field.description && (
                                      <p className="text-[11px] text-muted-foreground">{field.description}</p>
                                    )}
                                  </div>
                                );
                              }
                              if (field.type === "textarea") {
                                const raw = configDraft[field.key] ?? field.default ?? "";
                                const textVal = Array.isArray(raw) ? raw.join("\n") : String(raw);
                                return (
                                  <div key={field.key} className="space-y-1.5 md:col-span-2">
                                    <Label>{field.label || field.key}</Label>
                                    <Textarea
                                      rows={3}
                                      className="font-mono text-xs"
                                      value={textVal}
                                      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
                                        setConfigDraft((prev) => ({ ...prev, [field.key]: e.target.value }));
                                        markDirty("config");
                                      }}
                                      placeholder={field.description || ""}
                                    />
                                    {field.description && (
                                      <p className="text-[11px] text-muted-foreground">{field.description}</p>
                                    )}
                                  </div>
                                );
                              }
                              if (field.type === "number") {
                                const val = configDraft[field.key] ?? field.default ?? "";
                                return (
                                  <div key={field.key} className="space-y-1.5">
                                    <Label>{field.label || field.key}</Label>
                                    <Input
                                      type="number"
                                      className="font-mono tabular-nums"
                                      value={val === "" ? "" : String(val)}
                                      min={field.min}
                                      max={field.max}
                                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                        const raw = e.target.value.trim();
                                        setConfigDraft((prev) => {
                                          const next = { ...prev };
                                          if (raw === "") delete next[field.key];
                                          else next[field.key] = Number.isFinite(Number(raw)) ? Number(raw) : raw;
                                          return next;
                                        });
                                        markDirty("config");
                                      }}
                                      placeholder={field.description || ""}
                                    />
                                    {field.description && (
                                      <p className="text-[11px] text-muted-foreground">{field.description}</p>
                                    )}
                                  </div>
                                );
                              }
                              return (
                                <div key={field.key} className="space-y-1.5">
                                  <Label>{field.label || field.key}</Label>
                                  <Input
                                    value={String(configDraft[field.key] ?? field.default ?? "")}
                                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                      setConfigDraft((prev) => ({ ...prev, [field.key]: e.target.value }));
                                      markDirty("config");
                                    }}
                                    placeholder={field.description || ""}
                                  />
                                  {field.description && (
                                    <p className="text-[11px] text-muted-foreground">{field.description}</p>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {detail.secretConfigured && (
                          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                            <Checkbox
                              checked={clearSecret}
                              onCheckedChange={(v) => {
                                setClearSecret(Boolean(v));
                                if (v) setSecretDraft("");
                                markDirty("config");
                              }}
                            />
                            <span>保存时清空已托管的 Vault 密钥</span>
                          </label>
                        )}
                        </div>
                      </SectionCard>

                      {/* Isolated SQLite Storage Section */}
                      <SectionCard
                        title={
                          <span className="inline-flex items-center gap-1.5">
                            <DatabaseIcon size={15} className="text-muted-foreground" />
                            <span>物理隔离 SQLite 存储</span>
                          </span>
                        }
                        action={
                          <Badge variant="outline" className="font-mono text-[11px]">
                            {storageInfo?.storageMode || "data-root"}
                          </Badge>
                        }
                      >
                        <div className="space-y-3">
                          <DataList>
                            <DataListItem>
                              <DataListLabel>隔离库路径</DataListLabel>
                              <DataListValue className="break-all font-mono text-xs">
                                {storageInfo?.dbPath || `<DATA_DIR>/plugins/${detail.id}/${detail.id}.sqlite`}
                              </DataListValue>
                            </DataListItem>
                            <DataListItem>
                              <DataListLabel>磁盘占用</DataListLabel>
                              <DataListValue className="font-mono text-xs tabular-nums">
                                {storageInfo?.exists ? fmtBytes(storageInfo.sizeBytes || 0) : "尚未初始化 (0 B)"}
                              </DataListValue>
                            </DataListItem>
                          </DataList>

                          {!detail.enabled ? (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive-soft/40 p-3">
                              <div className="space-y-0.5">
                                <div className="text-xs font-semibold text-destructive-soft-foreground">
                                  清空插件隔离数据
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  永久删除该插件独立 SQLite 数据库与附件目录，不影响核心库。
                                </div>
                              </div>
                              <Button
                                size="sm"
                                variant="destructive"
                                busy={purgingStorage}
                                onClick={() => setPurgeDialogOpen(true)}
                              >
                                清空隔离数据
                              </Button>
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              提示：如需清空该插件的物理隔离数据，请先在右上角停用插件。
                            </p>
                          )}
                        </div>
                      </SectionCard>
                    </TabsContent>

                    {/* TAB 2: 导航与外观 */}
                    <TabsContent value="appearance" className="px-5 py-4">
                      {navDraft && (
                        <form onSubmit={handleSaveAppearance}>
                          <SectionCard
                            title="导航位置与外观覆盖"
                            description="保存后立即同步到侧边栏导航，无需刷新页面。"
                            footer={
                              <>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={handleResetAppearance}
                                  disabled={savingTab === "appearance"}
                                >
                                  恢复默认
                                </Button>
                                <Button type="submit" size="sm" busy={savingTab === "appearance"}>
                                  保存导航与外观
                                </Button>
                              </>
                            }
                          >
                            <div className="space-y-4">

                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div className="space-y-1.5">
                              <Label htmlFor="nav-custom-name">自定义显示名称</Label>
                              <Input
                                id="nav-custom-name"
                                value={navDraft.customName}
                                placeholder={detail.name}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                  setNavDraft((prev) => (prev ? { ...prev, customName: e.target.value } : prev));
                                  markDirty("appearance");
                                }}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor="nav-custom-short">自定义简称</Label>
                              <Input
                                id="nav-custom-short"
                                value={navDraft.customShortName}
                                placeholder={detail.shortName || detail.name}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                  setNavDraft((prev) => (prev ? { ...prev, customShortName: e.target.value } : prev));
                                  markDirty("appearance");
                                }}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>导航区域 (zone)</Label>
                              <Select
                                value={navDraft.customZone}
                                onValueChange={(v: any) => {
                                  if (!v) return;
                                  setNavDraft((prev) => (prev ? { ...prev, customZone: String(v) } : prev));
                                  markDirty("appearance");
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    {NAV_ZONES.map((z) => (
                                      <SelectItem key={z.id} value={z.id}>
                                        {z.label}
                                      </SelectItem>
                                    ))}
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label>所属侧栏分组</Label>
                              <Select
                                value={navDraft.customGroupId}
                                onValueChange={(v: any) => {
                                  if (!v) return;
                                  setNavDraft((prev) => (prev ? { ...prev, customGroupId: String(v) } : prev));
                                  markDirty("appearance");
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    <SelectItem value={DEFAULT_GROUP_SENTINEL}>跟随默认分组</SelectItem>
                                    {layoutGroups.map((g) => (
                                      <SelectItem key={g.id} value={g.id}>
                                        {g.label}
                                      </SelectItem>
                                    ))}
                                    <SelectItem value={STANDALONE_GROUP_ID}>顶级独立入口</SelectItem>
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor="nav-order">排序权重（越小越靠前）</Label>
                              <Input
                                id="nav-order"
                                type="number"
                                className="font-mono tabular-nums"
                                value={navDraft.customOrder}
                                placeholder="例如 10 / 20"
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                  setNavDraft((prev) => (prev ? { ...prev, customOrder: e.target.value } : prev));
                                  markDirty("appearance");
                                }}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>图标色调</Label>
                              <Select
                                value={navDraft.iconTone}
                                onValueChange={(v: any) => {
                                  if (!v) return;
                                  setNavDraft((prev) => (prev ? { ...prev, iconTone: String(v) } : prev));
                                  markDirty("appearance");
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    {TONE_OPTIONS.map((t) => (
                                      <SelectItem key={t.id} value={t.id}>
                                        {t.label}
                                      </SelectItem>
                                    ))}
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label>图标类型</Label>
                              <Select
                                value={navDraft.iconType}
                                onValueChange={(v: any) => {
                                  if (!v) return;
                                  setNavDraft((prev) => (prev ? { ...prev, iconType: String(v) } : prev));
                                  markDirty("appearance");
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    <SelectItem value="builtin">内置标识 (builtin)</SelectItem>
                                    <SelectItem value="iconhub">IconHub 图标 (iconhub)</SelectItem>
                                    <SelectItem value="emoji">Emoji 表情 (emoji)</SelectItem>
                                    <SelectItem value="url">自定义 URL (url)</SelectItem>
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor="nav-icon-val">图标值</Label>
                              <Input
                                id="nav-icon-val"
                                className="font-mono"
                                value={navDraft.iconValue}
                                placeholder="slug / emoji / https://..."
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                  setNavDraft((prev) => (prev ? { ...prev, iconValue: e.target.value } : prev));
                                  markDirty("appearance");
                                }}
                              />
                            </div>
                          </div>

                              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                                <Checkbox
                                  checked={navDraft.hiddenInNav}
                                  onCheckedChange={(v) => {
                                    setNavDraft((prev) => (prev ? { ...prev, hiddenInNav: Boolean(v) } : prev));
                                    markDirty("appearance");
                                  }}
                                />
                                <span>在左侧导航栏隐藏此入口（保留 API 与 MCP 工具可用）</span>
                              </label>
                            </div>
                          </SectionCard>
                        </form>
                      )}
                    </TabsContent>

                    {/* TAB 3: MCP 与工具 */}
                    <TabsContent value="mcp" className="px-5 py-4">
                      {mcpDraft && (
                        <form onSubmit={handleSaveMcp} className="space-y-6">
                          <SectionCard
                            title="AI 与 MCP 能力开关"
                            description="四重门禁：插件启用 × MCP 开关 × 角色授权 × 单工具审批策略"
                            action={
                              <Switch
                                checked={mcpDraft.mcpEnabled}
                                onCheckedChange={(v) => {
                                  setMcpDraft((prev) => (prev ? { ...prev, mcpEnabled: Boolean(v) } : prev));
                                  markDirty("mcp");
                                }}
                              />
                            }
                          >
                            <div className="space-y-4">

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                              <div className="space-y-1.5">
                                <Label>接入模式</Label>
                                <div className="flex h-9 items-center">
                                  <Badge variant="outline" className="font-mono">
                                    {mcpMode}
                                  </Badge>
                                </div>
                              </div>
                              <div className="space-y-1.5">
                                <Label htmlFor="mcp-ns">工具命名空间</Label>
                                <Input
                                  id="mcp-ns"
                                  className="font-mono"
                                  value={mcpDraft.namespace}
                                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                    setMcpDraft((prev) => (prev ? { ...prev, namespace: e.target.value } : prev));
                                    markDirty("mcp");
                                  }}
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label>默认审批策略</Label>
                                <Select
                                  value={mcpDraft.defaultApprovalMode}
                                  onValueChange={(v: any) => {
                                    if (!v) return;
                                    setMcpDraft((prev) =>
                                      prev ? { ...prev, defaultApprovalMode: String(v) } : prev
                                    );
                                    markDirty("mcp");
                                  }}
                                >
                                  <SelectTrigger>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectList>
                                      <SelectItem value="auto">自动执行 (auto)</SelectItem>
                                      <SelectItem value="confirm">需人工确认 (confirm)</SelectItem>
                                      <SelectItem value="disabled">默认禁用 (disabled)</SelectItem>
                                    </SelectList>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <Label htmlFor="mcp-hint">系统提示词摘要 (systemHint)</Label>
                              <Textarea
                                id="mcp-hint"
                                rows={2}
                                value={mcpDraft.systemHint}
                                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
                                  setMcpDraft((prev) => (prev ? { ...prev, systemHint: e.target.value } : prev));
                                  markDirty("mcp");
                                }}
                                placeholder="告诉 Agent 何时以及如何安全调用此插件的工具..."
                              />
                            </div>

                            <div className="space-y-1.5">
                              <Label>默认授权角色</Label>
                              <div className="flex flex-wrap gap-2">
                                {DEFAULT_ROLES.map((r) => {
                                  const active = mcpDraft.defaultRoles.includes(r.id);
                                  return (
                                    <Button
                                      key={r.id}
                                      type="button"
                                      size="xs"
                                      variant={active ? "default" : "outline"}
                                      onClick={() => {
                                        setMcpDraft((prev) => {
                                          if (!prev) return prev;
                                          const nextRoles = active
                                            ? prev.defaultRoles.filter((id) => id !== r.id)
                                            : [...prev.defaultRoles, r.id];
                                          return { ...prev, defaultRoles: nextRoles };
                                        });
                                        markDirty("mcp");
                                      }}
                                    >
                                      {r.shortName}
                                    </Button>
                                  );
                                })}
                              </div>
                            </div>

                              {mcpMode === "external-endpoint" && (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
                                  <div className="text-xs">
                                    <div className="font-medium">外部 MCP 工具目录同步</div>
                                    <div className="text-muted-foreground">
                                      上次同步：{detail.mcpSummary?.syncedAt ? fmtRelative(detail.mcpSummary.syncedAt) : "尚未同步"}
                                      {detail.mcpSummary?.lastError ? ` · 错误：${detail.mcpSummary.lastError}` : ""}
                                    </div>
                                  </div>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    busy={syncingMcp}
                                    onClick={handleSyncMcpTools}
                                  >
                                    <ArrowsClockwiseIcon size={14} />
                                    同步工具
                                  </Button>
                                </div>
                              )}
                            </div>
                          </SectionCard>

                          {/* Tools List + Inline Tool Tester */}
                          <SectionCard
                            title={`工具列表与在线测试 (${mcpTools.length})`}
                            action={
                              <span className="text-xs text-muted-foreground">
                                仅显式修改的工具会写入覆盖配置
                              </span>
                            }
                            footer={
                              <>
                                <span className="font-mono text-xs text-muted-foreground">
                                  scope: {detail.mcpSummary?.scopeKey || `plugin:${detail.id}`}
                                </span>
                                <Button type="submit" size="sm" busy={savingTab === "mcp"}>
                                  保存 MCP 策略
                                </Button>
                              </>
                            }
                          >
                            {mcpTools.length === 0 ? (
                              <p className="py-4 text-center text-xs text-muted-foreground">
                                该插件当前未声明可调用的 MCP 工具。
                              </p>
                            ) : (
                              <div className="divide-y divide-border/80">
                                {mcpTools.map((t) => {
                                  const rawName = resolveRawToolName(t, mcpDraft.namespace);
                                  const curMode = mcpDraft.toolApprovals[t.fullName] || t.approvalMode || "auto";
                                  const isOverridden = Boolean(mcpDraft.explicitToolOverrides[rawName]);
                                  const isTesterOpen = openTesterTool === t.fullName;
                                  const argsVal = toolArgsMap[t.fullName] ?? "{}";
                                  const resVal = toolResultMap[t.fullName] || "";
                                  return (
                                    <div key={t.fullName} className="space-y-2.5 py-2.5">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="min-w-0 flex-1">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-mono text-xs font-semibold">{t.fullName}</span>
                                            <Badge
                                              variant={
                                                t.riskLevel === "high"
                                                  ? "destructive"
                                                  : t.riskLevel === "medium"
                                                    ? "warning"
                                                    : "secondary"
                                              }
                                            >
                                              {t.riskLevel || "low"}
                                            </Badge>
                                            {isOverridden && <Badge variant="info">已覆盖</Badge>}
                                          </div>
                                          {t.description && (
                                            <p className="mt-0.5 text-xs text-muted-foreground">{t.description}</p>
                                          )}
                                        </div>
                                        <div className="flex items-center gap-2">
                                          <Select
                                            size="sm"
                                            value={curMode}
                                            onValueChange={(v: any) => {
                                              if (!v) return;
                                              const val = String(v);
                                              setMcpDraft((prev) => {
                                                if (!prev) return prev;
                                                return {
                                                  ...prev,
                                                  toolApprovals: { ...prev.toolApprovals, [t.fullName]: val },
                                                  explicitToolOverrides: {
                                                    ...prev.explicitToolOverrides,
                                                    [rawName]: val,
                                                  },
                                                };
                                              });
                                              markDirty("mcp");
                                            }}
                                          >
                                            <SelectTrigger className="w-28">
                                              <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                              <SelectList>
                                                <SelectItem value="auto">自动执行</SelectItem>
                                                <SelectItem value="confirm">需确认</SelectItem>
                                                <SelectItem value="disabled">已禁用</SelectItem>
                                              </SelectList>
                                            </SelectContent>
                                          </Select>
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant={isTesterOpen ? "secondary" : "outline"}
                                            onClick={() =>
                                              setOpenTesterTool((prev) => (prev === t.fullName ? "" : t.fullName))
                                            }
                                          >
                                            <PlayIcon size={12} />
                                            {isTesterOpen ? "收起" : "测试"}
                                          </Button>
                                        </div>
                                      </div>

                                      {isTesterOpen && (
                                        <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
                                          <Label className="text-xs">调用参数 (JSON Object)</Label>
                                          <Textarea
                                            rows={3}
                                            className="font-mono text-xs"
                                            value={argsVal}
                                            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                                              setToolArgsMap((prev) => ({ ...prev, [t.fullName]: e.target.value }))
                                            }
                                          />
                                          <div className="flex justify-end">
                                            <Button
                                              type="button"
                                              size="xs"
                                              busy={toolRunning === t.fullName}
                                              onClick={() => handleRunToolTest(t.fullName)}
                                            >
                                              执行测试
                                            </Button>
                                          </div>
                                          {resVal && (
                                            <pre className="max-h-56 overflow-auto rounded-md border border-border bg-background p-2.5 font-mono text-[11px] leading-relaxed">
                                              {resVal}
                                            </pre>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </SectionCard>
                        </form>
                      )}
                    </TabsContent>

                    {/* TAB 4: Agent 与详情 */}
                    <TabsContent value="agent" className="space-y-6 px-5 py-4">
                      {agentDraft && (
                        <form onSubmit={handleSaveAgent}>
                          <SectionCard
                            title="Agent 主动信息源 (proactiveSource)"
                            description="通过定时轮询或 Webhook 主动感知事件并分诊至收件箱。"
                            action={
                              <Switch
                                checked={agentDraft.enabled}
                                onCheckedChange={(v) => {
                                  setAgentDraft((prev) => (prev ? { ...prev, enabled: Boolean(v) } : prev));
                                  markDirty("agent");
                                }}
                              />
                            }
                            footer={
                              <>
                                <span className="text-xs text-muted-foreground">
                                  保存后由主动中枢按周期或 Webhook 生效
                                </span>
                                <Button type="submit" size="sm" busy={savingTab === "agent"}>
                                  保存主动源配置
                                </Button>
                              </>
                            }
                          >
                            <div className="space-y-4">

                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div className="space-y-1.5">
                              <Label>触发模式</Label>
                              <Select
                                value={agentDraft.triggerMode}
                                onValueChange={(v: any) => {
                                  if (!v) return;
                                  setAgentDraft((prev) =>
                                    prev ? { ...prev, triggerMode: v === "webhook" ? "webhook" : "poll" } : prev
                                  );
                                  markDirty("agent");
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    <SelectItem value="poll">定时轮询 (poll)</SelectItem>
                                    <SelectItem value="webhook">外部 Webhook 推送 (webhook)</SelectItem>
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label>默认自治级别</Label>
                              <Select
                                value={agentDraft.defaultAutonomy}
                                onValueChange={(v: any) => {
                                  if (!v) return;
                                  setAgentDraft((prev) => (prev ? { ...prev, defaultAutonomy: v } : prev));
                                  markDirty("agent");
                                }}
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    <SelectItem value="notify_only">仅通知摘要 (notify_only)</SelectItem>
                                    <SelectItem value="propose">生成待审批提案 (propose)</SelectItem>
                                    <SelectItem value="auto_execute">低风险自动执行 (auto_execute)</SelectItem>
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>

                            {agentDraft.triggerMode === "poll" && (
                              <>
                                <div className="space-y-1.5">
                                  <Label htmlFor="agent-poll-ep">轮询端点 (pollEndpoint)</Label>
                                  <Input
                                    id="agent-poll-ep"
                                    className="font-mono"
                                    value={agentDraft.pollEndpoint}
                                    placeholder="/v1/events?status=open"
                                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                      setAgentDraft((prev) =>
                                        prev ? { ...prev, pollEndpoint: e.target.value } : prev
                                      );
                                      markDirty("agent");
                                    }}
                                  />
                                </div>
                                <div className="space-y-1.5">
                                  <Label htmlFor="agent-interval">轮询间隔（秒，最小 15）</Label>
                                  <Input
                                    id="agent-interval"
                                    type="number"
                                    min={15}
                                    className="font-mono tabular-nums"
                                    value={String(agentDraft.intervalSec)}
                                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                      setAgentDraft((prev) =>
                                        prev ? { ...prev, intervalSec: Number(e.target.value) || 300 } : prev
                                      );
                                      markDirty("agent");
                                    }}
                                  />
                                </div>
                              </>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <Label className="inline-flex items-center gap-1.5">
                              <WebhooksLogoIcon size={14} /> Webhook 接收地址
                            </Label>
                            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-1.5">
                              <code className="min-w-0 flex-1 truncate font-mono text-xs">{webhookUrl}</code>
                              <CopyButton
                                value={webhookUrl}
                                size="xs"
                                variant="outline"
                                onCopy={() => pushToast("已复制 Webhook URL", "success")}
                              >
                                复制
                              </CopyButton>
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <Label htmlFor="agent-triage">分诊提示词 (triagePromptHint)</Label>
                            <Textarea
                              id="agent-triage"
                              rows={2}
                              value={agentDraft.triagePromptHint}
                              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
                                setAgentDraft((prev) =>
                                  prev ? { ...prev, triagePromptHint: e.target.value } : prev
                                );
                                markDirty("agent");
                              }}
                              placeholder="告诉主助理如何归类、摘要或起草建议..."
                            />
                          </div>

                              <div className="space-y-1.5">
                                <Label htmlFor="agent-redlines">安全红线（每行一条硬性约束）</Label>
                                <Textarea
                                  id="agent-redlines"
                                  rows={2}
                                  value={agentDraft.redlinesText}
                                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
                                    setAgentDraft((prev) =>
                                      prev ? { ...prev, redlinesText: e.target.value } : prev
                                    );
                                    markDirty("agent");
                                  }}
                                  placeholder="例如：禁止在未确认前对外发送回复"
                                />
                              </div>
                            </div>
                          </SectionCard>
                        </form>
                      )}

                      {/* Capabilities & Metadata */}
                      <SectionCard
                        title="插件元信息与能力声明"
                        action={
                          <Button variant="outline" size="xs" onClick={() => setReadmeDialogOpen(true)}>
                            <BookOpenTextIcon size={13} />
                            完整 README
                          </Button>
                        }
                      >
                        <DataList>
                          <DataListItem>
                            <DataListLabel>版本 / 作者</DataListLabel>
                            <DataListValue className="font-mono text-xs">
                              v{detail.version || "1.0.0"} · {detail.author || "Kuro Hub"}
                            </DataListValue>
                          </DataListItem>
                          <DataListItem>
                            <DataListLabel>协议类型</DataListLabel>
                            <DataListValue className="font-mono text-xs">
                              {detail.protocol || detail.manifest?.protocol || "builtin"}
                            </DataListValue>
                          </DataListItem>
                          <DataListItem>
                            <DataListLabel>提供能力 (provides)</DataListLabel>
                            <DataListValue className="font-mono text-xs">
                              {(detail.provides || []).join(", ") || "—"}
                            </DataListValue>
                          </DataListItem>
                          <DataListItem>
                            <DataListLabel>依赖 / 被依赖</DataListLabel>
                            <DataListValue className="font-mono text-xs">
                              {(detail.requires || []).join(", ") || "无"} /{" "}
                              {(detail.dependents || []).join(", ") || "无"}
                            </DataListValue>
                          </DataListItem>
                        </DataList>

                        {inboxActions.length > 0 && (
                          <div className="space-y-1.5 pt-2.5">
                            <div className="text-xs font-medium text-muted-foreground">
                              收件箱交互动作 ({inboxActions.length})
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {inboxActions.map((a, idx) => (
                                <Badge key={a.id || idx} variant="secondary">
                                  {a.label || a.id}
                                </Badge>
                              ))}
                            </div>
                          </div>
                        )}
                      </SectionCard>
                    </TabsContent>
                  </ScrollArea>
                </Tabs>
              </>
            )}
          </section>
        </div>
      )}

      {/* README Dialog */}
      <Dialog open={readmeDialogOpen} onOpenChange={setReadmeDialogOpen}>
        <DialogContent size="xl" className="max-h-[85vh]">
          <DialogHeader>
            <DialogTitle>{detail?.uiOverride?.customName || detail?.name || "插件"} — README 文档</DialogTitle>
            <DialogDescription className="font-mono text-xs">
              {detail?.id} · {readmeExists ? "已加载 README.md" : "使用插件简介"}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="py-3">
            <MarkdownPreview content={readmeContent || detail?.description || ""} />
          </DialogBody>
          <DialogFooter>
            {readmeContent && (
              <CopyButton
                value={readmeContent}
                variant="outline"
                size="sm"
                onCopy={() => pushToast("已复制 README 原文", "success")}
              >
                复制 Markdown
              </CopyButton>
            )}
            <Button size="sm" onClick={() => setReadmeDialogOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create / Edit Custom Plugin Dialog */}
      <Dialog open={customModalOpen} onOpenChange={setCustomModalOpen}>
        <DialogContent size="xl" className="max-h-[88vh]">
          <DialogHeader>
            <DialogTitle>
              {editingCustomPlugin ? `编辑自定义插件：${editingCustomPlugin.name}` : "新建自定义插件"}
            </DialogTitle>
            <DialogDescription>
              零代码接入 HTTP 主动源、外部 MCP Server、iframe Web 面板或首页 JSON 卡片。
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <form id="custom-plugin-form" onSubmit={handleSubmitCustomPlugin} className="space-y-4 py-2">
              {!editingCustomPlugin && (
                <div className="space-y-2">
                  <Label>快速模板预设</Label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {CUSTOM_PRESETS.map((pr) => (
                      <button
                        key={pr.id}
                        type="button"
                        onClick={() => {
                          setSelectedPresetId(pr.id);
                          setCustomForm({ ...pr.values, secretValue: "" });
                        }}
                        className={`rounded-lg border p-2.5 text-left transition-colors ${
                          selectedPresetId === pr.id
                            ? "border-primary bg-accent text-accent-foreground"
                            : "border-border hover:bg-muted/60"
                        }`}
                      >
                        <div className="text-xs font-semibold">{pr.title}</div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">{pr.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="cp-id">插件 ID</Label>
                  <Input
                    id="cp-id"
                    required
                    readOnly={Boolean(editingCustomPlugin)}
                    className="font-mono"
                    value={customForm.id}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setCustomForm((f: any) => ({ ...f, id: e.target.value }))
                    }
                    placeholder="my-custom-plugin"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>协议类型</Label>
                  <Select
                    value={customForm.protocol}
                    onValueChange={(v: any) => v && setCustomForm((f: any) => ({ ...f, protocol: String(v) }))}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="http-service">http-service（HTTP 服务 / 主动源）</SelectItem>
                        <SelectItem value="mcp-only">mcp-only（外部 MCP 服务）</SelectItem>
                        <SelectItem value="iframe-embed">iframe-embed（Web 面板嵌入）</SelectItem>
                        <SelectItem value="declarative-card">declarative-card（首页 JSON 卡片）</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cp-name">显示名称</Label>
                  <Input
                    id="cp-name"
                    required
                    value={customForm.name}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setCustomForm((f: any) => ({ ...f, name: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>导航区域</Label>
                  <Select
                    value={customForm.navZone}
                    onValueChange={(v: any) => v && setCustomForm((f: any) => ({ ...f, navZone: String(v) }))}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {NAV_ZONES.map((z) => (
                          <SelectItem key={z.id} value={z.id}>
                            {z.label}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="cp-desc">简介说明</Label>
                  <Input
                    id="cp-desc"
                    value={customForm.description}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setCustomForm((f: any) => ({ ...f, description: e.target.value }))
                    }
                  />
                </div>
              </div>

              {customForm.protocol === "iframe-embed" && (
                <div className="space-y-1.5">
                  <Label htmlFor="cp-iframe-url">嵌入目标 URL</Label>
                  <Input
                    id="cp-iframe-url"
                    required
                    className="font-mono"
                    value={customForm.iframeUrl}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setCustomForm((f: any) => ({ ...f, iframeUrl: e.target.value }))
                    }
                    placeholder="http://192.168.1.10:3000"
                  />
                </div>
              )}

              {customForm.protocol === "mcp-only" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="cp-mcp-url">MCP Server Endpoint URL</Label>
                    <Input
                      id="cp-mcp-url"
                      required
                      className="font-mono"
                      value={customForm.mcpUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setCustomForm((f: any) => ({ ...f, mcpUrl: e.target.value }))
                      }
                      placeholder="http://127.0.0.1:3001/mcp"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>传输协议</Label>
                    <Select
                      value={customForm.mcpTransport}
                      onValueChange={(v: any) =>
                        v && setCustomForm((f: any) => ({ ...f, mcpTransport: String(v) }))
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          <SelectItem value="streamable-http">Streamable HTTP</SelectItem>
                          <SelectItem value="sse">SSE (Legacy)</SelectItem>
                        </SelectList>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cp-mcp-ns">工具命名空间</Label>
                    <Input
                      id="cp-mcp-ns"
                      className="font-mono"
                      value={customForm.mcpNamespace}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setCustomForm((f: any) => ({ ...f, mcpNamespace: e.target.value }))
                      }
                    />
                  </div>
                </div>
              )}

              {customForm.protocol === "http-service" && (
                <div className="space-y-3 rounded-lg border border-border p-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="cp-base-url">上游 Base URL（Webhook 模式可留空）</Label>
                      <Input
                        id="cp-base-url"
                        className="font-mono"
                        value={customForm.baseUrl}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setCustomForm((f: any) => ({ ...f, baseUrl: e.target.value }))
                        }
                        placeholder="http://127.0.0.1:8787"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>认证方式</Label>
                      <Select
                        value={customForm.authType}
                        onValueChange={(v: any) =>
                          v && setCustomForm((f: any) => ({ ...f, authType: String(v) }))
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            <SelectItem value="bearer">Bearer Token</SelectItem>
                            <SelectItem value="api-key">X-API-Key</SelectItem>
                            <SelectItem value="none">无认证 (none)</SelectItem>
                          </SelectList>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <Checkbox
                      checked={Boolean(customForm.proactiveEnabled)}
                      onCheckedChange={(v) => setCustomForm((f: any) => ({ ...f, proactiveEnabled: Boolean(v) }))}
                    />
                    <span>启用 Agent 主动信息源（轮询或 Webhook 推送至收件箱）</span>
                  </label>
                </div>
              )}

              {customForm.protocol === "declarative-card" && (
                <div className="space-y-3 rounded-lg border border-border p-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>卡片模板</Label>
                      <Select
                        value={customForm.widgetTemplate}
                        onValueChange={(v: any) =>
                          v && setCustomForm((f: any) => ({ ...f, widgetTemplate: String(v) }))
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            <SelectItem value="stat-kpi">stat-kpi（核心指标）</SelectItem>
                            <SelectItem value="status-list">status-list（状态清单）</SelectItem>
                            <SelectItem value="quick-links">quick-links（快捷入口）</SelectItem>
                            <SelectItem value="sparkline-chart">sparkline-chart（趋势折线）</SelectItem>
                            <SelectItem value="action-panel">action-panel（动作面板）</SelectItem>
                          </SelectList>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="cp-w-url">远程 JSON URL（可选）</Label>
                      <Input
                        id="cp-w-url"
                        className="font-mono"
                        value={customForm.widgetDataUrl}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setCustomForm((f: any) => ({ ...f, widgetDataUrl: e.target.value }))
                        }
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cp-w-json">静态测试 JSON（可选）</Label>
                    <Textarea
                      id="cp-w-json"
                      rows={3}
                      className="font-mono text-xs"
                      value={customForm.widgetStaticJson}
                      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                        setCustomForm((f: any) => ({ ...f, widgetStaticJson: e.target.value }))
                      }
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="cp-secret">访问凭据 / Webhook Secret（可选，Vault 加密托管）</Label>
                <Input
                  id="cp-secret"
                  type="password"
                  value={customForm.secretValue}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setCustomForm((f: any) => ({ ...f, secretValue: e.target.value }))
                  }
                  placeholder={editingCustomPlugin?.secretConfigured ? "已配置，留空保持不变" : "Bearer Token / API Key"}
                />
              </div>
            </form>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCustomModalOpen(false)} disabled={savingCustom}>
              取消
            </Button>
            <Button type="submit" form="custom-plugin-form" busy={savingCustom}>
              {editingCustomPlugin ? "保存修改" : "创建并启用"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AlertDialog: 409 Dependency Cascade */}
      <AlertDialog
        open={Boolean(cascadeConfirm)}
        onOpenChange={(open) => {
          if (!open) setCascadeConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {cascadeConfirm?.code === "PLUGIN_DEPENDENCY_BLOCKED"
                ? "存在依赖插件，是否级联停用？"
                : "前置依赖未启用，是否级联启用？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {cascadeConfirm?.code === "PLUGIN_DEPENDENCY_BLOCKED"
                ? `以下已启用插件依赖「${cascadeConfirm.pluginName}」：${cascadeConfirm.deps
                    .map((id) => plugins.find((p) => p.id === id)?.name || id)
                    .join("、")}。确认后将一并停用。`
                : `启用「${cascadeConfirm?.pluginName}」需要先启用以下依赖插件：${(cascadeConfirm?.deps || [])
                    .map((id) => plugins.find((p) => p.id === id)?.name || id)
                    .join("、")}。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant={cascadeConfirm?.code === "PLUGIN_DEPENDENCY_BLOCKED" ? "destructive" : "default"}
              onClick={() => {
                if (!cascadeConfirm) return;
                const { pluginId, nextEnabled } = cascadeConfirm;
                setCascadeConfirm(null);
                handleTogglePlugin(pluginId, nextEnabled, true);
              }}
            >
              {cascadeConfirm?.code === "PLUGIN_DEPENDENCY_BLOCKED" ? "级联停用" : "级联启用"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* AlertDialog: Dirty Switch Confirm */}
      <AlertDialog
        open={Boolean(pendingSwitch)}
        onOpenChange={(open) => {
          if (!open) setPendingSwitch(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>有未保存的配置修改</AlertDialogTitle>
            <AlertDialogDescription>
              当前插件仍有 {dirtyTabs.size} 个页签存在未保存的修改，切换插件将放弃这些草稿。是否继续？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>留在当前</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (!pendingSwitch) return;
                const { pluginId, tab } = pendingSwitch;
                setPendingSwitch(null);
                applySelectPlugin(pluginId, tab, true);
              }}
            >
              放弃并切换
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* AlertDialog: Purge Isolated Storage */}
      <AlertDialog open={purgeDialogOpen} onOpenChange={setPurgeDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空「{detail?.name}」隔离数据？</AlertDialogTitle>
            <AlertDialogDescription>
              将永久删除该插件独立 SQLite 数据库与关联附件，操作无法撤销，不影响核心平台数据。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handlePurgeStorage}>
              确认清空
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* AlertDialog: Delete Custom Plugin */}
      <AlertDialog open={deleteCustomDialogOpen} onOpenChange={setDeleteCustomDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除自定义插件「{detail?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              删除后将永久移除插件清单、配置及关联的 Vault 加密凭据，无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleDeleteCustomPlugin}
              disabled={deletingCustom}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageFrame>
  );
}
