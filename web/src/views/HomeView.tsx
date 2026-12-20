import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtBytes, fmtDuration, fmtLatency, fmtRelative, safeUrl } from "@/lib/format";
import type {
  BentoSize,
  HomeLayout,
  HomeSlotId,
  HomeWidgetManifest,
  PortalData,
  PortalService,
  PortalStatusResponse,
  PveVm,
} from "@/lib/types";
import { ArcGauge, EmptyBlock, PageFrame } from "@/components/page-kit";
import {
  Badge,
  Button,
  Dot,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectList,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Skeleton,
  Spinner,
  Switch,
  Textarea,
  cn,
} from "@/components/ui";
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CheckIcon,
  EyeIcon,
  EyeSlashIcon,
  ImageIcon,
  LayoutIcon,
  LightningIcon,
  PaperPlaneRightIcon,
  PuzzlePieceIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  TerminalWindowIcon,
  XIcon,
} from "@phosphor-icons/react";

// ============================================================================
// Constants & Metadata
// ============================================================================

const HOME_SLOTS: Array<{ id: HomeSlotId; label: string; shortLabel: string; desc: string }> = [
  { id: "hero-kpi", label: "顶部扩展栏", shortLabel: "顶部栏", desc: "插件扩展卡片顶部通栏槽位" },
  { id: "main-left", label: "主栏 · 左区", shortLabel: "左栏", desc: "时钟、健康概览、待处理动态与左侧扩展" },
  { id: "main-right", label: "主栏 · 右区", shortLabel: "右栏", desc: "常用服务、快速随手记与右侧扩展" },
  { id: "full-bottom", label: "底部通栏区", shortLabel: "底部通栏", desc: "PVE 集群监控与宽幅扩展卡片" },
];

const VALID_SLOT_SET = new Set<HomeSlotId>(HOME_SLOTS.map((s) => s.id));
const ALL_SIZES: BentoSize[] = ["sm", "md", "lg", "full"];

const SIZE_LABEL: Record<BentoSize, string> = {
  sm: "小",
  md: "中",
  lg: "大",
  full: "通栏",
};

const SIZE_COL_CLASS: Record<BentoSize, string> = {
  sm: "lg:col-span-3",
  md: "lg:col-span-4",
  lg: "lg:col-span-6",
  full: "lg:col-span-12",
};

const BUILTIN_PLUGIN_WIDGET_IDS = new Set([
  "portal-quick-links",
  "quick-notes",
  "pve-live-grid",
]);

const LEGACY_BUILTIN_WIDGET_STUBS = new Set([
  "quota-kpi",
  "pve-kpi",
  "vps-kpi",
  "mesh-kpi",
  "openlucky-kpi",
  "waf-kpi",
  "logs-kpi",
  "gateway-traffic",
]);

const DEFAULT_NOTES_COVER_IMAGES = [
  "/assets/bg-xiaohei-notes.jpg",
  "/assets/bg-xiaohei-notes-2.jpg",
  "/assets/bg-xiaohei-notes-3.jpg",
  "/assets/bg-xiaohei-notes-4.jpg",
  "/assets/bg-xiaohei-notes-5.jpg",
];

const PORTAL_PAGE_SIZE = 6;
const PVE_PAGE_SIZE = 6;
const PVE_POLL_MS = 8000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const AUDIT_MODULE_LABELS: Record<string, string> = {
  logs: "日志",
  pve: "虚拟机",
  openlucky: "反代",
  auth: "认证",
  mesh: "组网",
  sub: "订阅",
  vps: "节点",
  settings: "设置",
  system: "系统",
  scheduler: "定时任务",
  iconhub: "图标库",
  portal: "服务门户",
  personal: "个人空间",
  proactive_assistant: "主动中枢",
  agent_chat: "AI 协同",
  model_gateway: "模型网关",
  vault: "密钥库",
  mcp: "MCP 工具",
  plugins: "插件中心",
  backup: "备份恢复",
  gateway: "服务网关",
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  pve_vnc_open: "打开 VNC 控制台",
  pve_term_open: "打开终端",
  toggle_waf: "调整 WAF 防护",
  delete_web_rule: "删除反代规则",
  create_web_rule: "新增反代规则",
  update_web_rule: "更新反代规则",
  oidc_login: "单点登录",
  login: "用户登录",
  logout: "退出登录",
  update_settings: "更新系统设置",
  update_home_layout: "更新首页布局",
  reset_home_layout: "恢复默认布局",
  upsert_route: "更新网关路由",
  delete_route: "删除网关路由",
  enable_plugin: "启用插件",
  disable_plugin: "停用插件",
  update_plugin_config: "更新插件配置",
  create_custom_plugin: "新增自定义插件",
  delete_custom_plugin: "删除自定义插件",
  rescan_plugins: "重新扫描插件",
  unlock_ledger: "解锁往来账",
  send_message: "发送消息",
  create_room: "新建协作群聊",
};

// ============================================================================
// Types
// ============================================================================

interface CatalogWidget {
  id: string;
  title: string;
  description?: string;
  pluginId: string;
  pluginLabel: string;
  isCore?: boolean;
  defaultSlot: HomeSlotId;
  defaultSize: BentoSize;
  allowedSizes: BentoSize[];
  kind: "builtin" | "template-card";
  manifest?: HomeWidgetManifest;
}

interface GatewayRoute {
  domain: string;
  serviceName?: string;
  upstreamUrl?: string;
  authMode?: string;
  enabled?: boolean;
}

interface PveOverviewResponse {
  status?: string;
  mode?: string;
  configured?: boolean;
  message?: string;
  hosts?: any[];
  nodes?: any[];
  vms?: PveVm[];
  summary?: {
    vmsTotal?: number;
    vmsRunning?: number;
    lxcTotal?: number;
    lxcRunning?: number;
    totalVms?: number;
    runningVms?: number;
  };
}

interface UploadedNoteImage {
  url: string;
  name: string;
}

interface DynamicWidgetState {
  loading: boolean;
  data: any;
  error: string;
}

// ============================================================================
// Pure Helpers
// ============================================================================

function normalizeLayout(raw?: Partial<HomeLayout> | null): HomeLayout {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawSlots = (src.slots && typeof src.slots === "object" ? src.slots : {}) as Record<
    string,
    unknown
  >;
  return {
    id: src.id || "default",
    slots: {
      "hero-kpi": Array.isArray(rawSlots["hero-kpi"]) ? [...(rawSlots["hero-kpi"] as string[])] : [],
      "main-left": Array.isArray(rawSlots["main-left"]) ? [...(rawSlots["main-left"] as string[])] : [],
      "main-right": Array.isArray(rawSlots["main-right"]) ? [...(rawSlots["main-right"] as string[])] : [],
      "full-bottom": Array.isArray(rawSlots["full-bottom"]) ? [...(rawSlots["full-bottom"] as string[])] : [],
    },
    hiddenWidgets: Array.isArray(src.hiddenWidgets) ? [...src.hiddenWidgets] : [],
    widgetSizes:
      src.widgetSizes && typeof src.widgetSizes === "object" ? { ...src.widgetSizes } : {},
    widgetSpans:
      src.widgetSpans && typeof src.widgetSpans === "object" ? { ...src.widgetSpans } : {},
    widgetProps:
      src.widgetProps && typeof src.widgetProps === "object"
        ? Object.fromEntries(
            Object.entries(src.widgetProps).map(([k, v]) => [
              k,
              v && typeof v === "object" ? { ...v } : {},
            ])
          )
        : {},
    cards: src.cards && typeof src.cards === "object" ? { ...src.cards } : {},
    updatedAt: src.updatedAt,
  };
}

function formatClockParts(now: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const weeks = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return {
    hhmm: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    dateShort: `${now.getMonth() + 1}月${now.getDate()}日 · ${weeks[now.getDay()]}`,
  };
}

function parseNotesCoverImages(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/\r?\n/)
      : [];
  const cleaned = arr
    .map((s) => String(s || "").trim())
    .filter((s) => /^(\/|https?:\/\/)/i.test(s) && !/[\x00-\x1f"'<>]/.test(s))
    .slice(0, 16);
  return cleaned.length > 0 ? cleaned : [...DEFAULT_NOTES_COVER_IMAGES];
}

function normalizeHost(raw?: string | null): string {
  if (!raw) return "";
  const s = String(raw).trim();
  if (!s) return "";
  try {
    const u = /^https?:\/\//i.test(s) ? new URL(s) : new URL(`https://${s}`);
    return u.hostname.toLowerCase();
  } catch {
    return s.toLowerCase().replace(/^https?:\/\//i, "").split("/")[0].split(":")[0];
  }
}

function extractHostLabel(href?: string | null): string {
  if (!href) return "";
  try {
    return new URL(href).host;
  } catch {
    return String(href);
  }
}

function finiteNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function positiveNum(v: unknown): number | null {
  const n = finiteNum(v);
  return n !== null && n > 0 ? n : null;
}

function fmtShortGiB(bytes?: number | null): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0G";
  const g = n / 1024 ** 3;
  if (g >= 100) return `${Math.round(g)}G`;
  if (g >= 1) return `${g.toFixed(1)}G`;
  return `${Math.round(n / 1024 ** 2)}M`;
}

function extractVmMetrics(vm: PveVm) {
  const running = vm.status === "running";
  const rawCpuPct = finiteNum(vm.cpuPct);
  const rawCpu = finiteNum(vm.cpu);
  const cpuPct = running
    ? rawCpuPct !== null
      ? Math.max(0, Math.min(100, rawCpuPct))
      : rawCpu !== null
        ? Math.max(0, Math.min(100, rawCpu * 100))
        : null
    : null;
  const cpuSub = vm.cpus ? `${vm.cpus} vCPU` : running ? "运行中" : "已关机";

  const m = vm.memoryUsage as any;
  const maxMem =
    positiveNum(m?.allocatedBytes) ??
    positiveNum(vm.maxmem) ??
    finiteNum(m?.allocatedBytes) ??
    finiteNum(vm.maxmem);
  const allocMem = positiveNum(m?.currentBytes) ?? maxMem;
  const rawMem = finiteNum(vm.mem);
  const hostMem = positiveNum(m?.hostBytes) ?? positiveNum(rawMem) ?? rawMem;
  let memPct: number | null = null;
  let memSub = "未上报";

  if (running) {
    const usedMem = finiteNum(m?.usedBytes);
    const totalMem = finiteNum(m?.totalBytes);
    const directMemPct = finiteNum(vm.memUsagePct) ?? finiteNum(vm.memPct);
    const denom = allocMem !== null && allocMem > 0 ? allocMem : maxMem;
    if (m && m.status === "reported" && usedMem !== null) {
      const cap = denom !== null && denom > 0 ? denom : totalMem;
      memPct =
        cap !== null && cap > 0
          ? Math.min(100, Math.max(0, (usedMem / cap) * 100))
          : finiteNum(m.usedPct);
      memSub =
        cap !== null && cap > 0 ? `${fmtShortGiB(usedMem)}/${fmtShortGiB(cap)}` : fmtShortGiB(usedMem);
    } else if (hostMem !== null && hostMem > 0 && denom !== null && denom > 0) {
      memPct = Math.min(100, Math.max(0, (hostMem / denom) * 100));
      memSub = `${fmtShortGiB(hostMem)}/${fmtShortGiB(denom)}`;
    } else if (directMemPct !== null && directMemPct > 0 && denom !== null && denom > 0) {
      memPct = Math.min(100, Math.max(0, directMemPct));
      memSub = `${fmtShortGiB((memPct / 100) * denom)}/${fmtShortGiB(denom)}`;
    } else if (denom !== null && denom > 0) {
      memSub = `配额 ${fmtShortGiB(denom)}`;
    }
  } else {
    memSub = maxMem !== null && maxMem > 0 ? `配额 ${fmtShortGiB(maxMem)}` : "已关机";
  }

  const d = vm.diskUsage;
  const fs = d?.filesystem;
  const allocatedDisk = positiveNum(d?.allocatedBytes) ?? positiveNum(vm.maxdisk);
  const fsUsed = finiteNum(fs?.usedBytes);
  const fsTotal = finiteNum(fs?.totalBytes);
  const mappedDisk = finiteNum(d?.mappedBytes);
  const rawDisk = finiteNum(vm.disk);
  let diskPct: number | null = null;
  let diskSub = "未上报";

  if (fs && fsUsed !== null) {
    const cap = allocatedDisk !== null && allocatedDisk > 0 ? allocatedDisk : fsTotal;
    diskPct = cap !== null && cap > 0 ? Math.min(100, Math.max(0, (fsUsed / cap) * 100)) : null;
    diskSub =
      cap !== null && cap > 0 ? `${fmtShortGiB(fsUsed)}/${fmtShortGiB(cap)}` : fmtShortGiB(fsUsed);
  } else if (
    d?.status === "reported" &&
    mappedDisk !== null &&
    allocatedDisk !== null &&
    allocatedDisk > 0
  ) {
    diskPct =
      finiteNum(d.mappedPct) ?? Math.min(100, Math.max(0, (mappedDisk / allocatedDisk) * 100));
    diskSub = `${fmtShortGiB(mappedDisk)}/${fmtShortGiB(allocatedDisk)}`;
  } else if (rawDisk !== null && rawDisk > 0 && allocatedDisk !== null && allocatedDisk > 0) {
    diskPct = Math.min(100, Math.max(0, (rawDisk / allocatedDisk) * 100));
    diskSub = `${fmtShortGiB(rawDisk)}/${fmtShortGiB(allocatedDisk)}`;
  } else if (allocatedDisk !== null && allocatedDisk > 0) {
    diskSub = `分配 ${fmtShortGiB(allocatedDisk)}`;
  }

  return { running, cpuPct, cpuSub, memPct, memSub, diskPct, diskSub };
}

function mapDotTone(raw: unknown): "neutral" | "success" | "warning" | "info" | "destructive" {
  const s = String(raw ?? "").trim().toLowerCase();
  if (["ok", "online", "running", "healthy", "success", "up", "active", "green"].includes(s)) {
    return "success";
  }
  if (["warn", "warning", "degraded", "pending", "amber", "yellow"].includes(s)) {
    return "warning";
  }
  if (
    ["danger", "error", "offline", "down", "critical", "failed", "stopped", "red"].includes(s)
  ) {
    return "destructive";
  }
  if (["info", "blue", "accent"].includes(s)) {
    return "info";
  }
  return "neutral";
}

function formatAuditRow(row: {
  module?: string;
  action?: string;
  target?: string;
  summary?: string;
  detail?: string;
  actor?: string;
  status?: string;
  createdAt?: string;
}) {
  const modKey = String(row.module || "system");
  const modLabel = AUDIT_MODULE_LABELS[modKey] || modKey;
  const actKey = String(row.action || "");
  const actLabel = AUDIT_ACTION_LABELS[actKey] || row.summary || actKey || "管理操作";
  const target = String(row.target || "").replace(/\s*\([0-9a-f]{8}-[0-9a-f-]{27,}\)$/i, "");
  return { modLabel, actLabel, target };
}

function resolveAlertTargetView(alert: {
  targetView?: string;
  actionView?: string;
  module?: string;
}) {
  if (alert.targetView) return alert.targetView;
  if (alert.actionView) return alert.actionView;
  const m = String(alert.module || "").toLowerCase();
  if (m === "vps" || m === "vps-sub" || m === "sub") return "vps-sub";
  if (m === "mesh") return "mesh";
  if (m === "openlucky") return "openlucky";
  if (m === "pve") return "pve";
  return "logs";
}

// ============================================================================
// Compact Dual-Line 24h Sparkline (Left Health Card Strip)
// ============================================================================

function CompactDualSparkline({
  points,
}: {
  points: Array<{
    ts?: string | number;
    downloadBytes?: number;
    downBytes?: number;
    rxBytes?: number;
    bytes?: number;
    uploadBytes?: number;
    upBytes?: number;
    txBytes?: number;
  }>;
}) {
  const w = 116;
  const h = 32;
  const downs = points.map((p) => Number(p.downloadBytes ?? p.downBytes ?? p.rxBytes ?? p.bytes ?? 0));
  const ups = points.map((p) => Number(p.uploadBytes ?? p.upBytes ?? p.txBytes ?? 0));
  const maxVal = Math.max(0, ...downs, ...ups);

  if (points.length < 2 || maxVal <= 0) {
    return (
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} fill="none" className="shrink-0" aria-hidden="true">
        <line
          x1="3"
          y1={h - 6}
          x2={w - 3}
          y2={h - 6}
          stroke="var(--muted-foreground)"
          strokeWidth="1.5"
          strokeDasharray="3 3"
          strokeOpacity="0.45"
        />
      </svg>
    );
  }

  const toPath = (arr: number[]) =>
    arr
      .map((v, idx) => {
        const x = 3 + (idx / (arr.length - 1)) * (w - 6);
        const y = h - 4 - (v / maxVal) * (h - 8);
        return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      fill="none"
      className="shrink-0"
      aria-label="24 小时代理流量趋势"
    >
      <path
        d={toPath(ups)}
        stroke="var(--hue-5)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.78"
      />
      <path
        d={toPath(downs)}
        stroke="var(--info)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ============================================================================
// Card Edit Mode Toolbar
// ============================================================================

function BentoEditToolbar({
  widget,
  slotId,
  size,
  rowSpan,
  canMoveUp,
  canMoveDown,
  allowSlotSwitch = false,
  allowSizeSwitch = false,
  onChangeSize,
  onToggleRowSpan,
  onChangeSlot,
  onMoveUp,
  onMoveDown,
  onHide,
}: {
  widget: CatalogWidget;
  slotId: HomeSlotId;
  size: BentoSize;
  rowSpan: 1 | 2;
  canMoveUp: boolean;
  canMoveDown: boolean;
  allowSlotSwitch?: boolean;
  allowSizeSwitch?: boolean;
  onChangeSize: (sz: BentoSize) => void;
  onToggleRowSpan: () => void;
  onChangeSlot: (slot: HomeSlotId) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onHide: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border bg-muted/75 px-2.5 py-1.5 text-xs">
      <div className="flex min-w-0 items-center gap-1.5">
        <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px]">
          {widget.pluginLabel}
        </Badge>
        <span className="truncate text-[11px] font-medium text-foreground">{widget.title}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {allowSizeSwitch && (
          <>
            <SegmentedControl
              value={size}
              onValueChange={(val: unknown) => {
                if (val === "sm" || val === "md" || val === "lg" || val === "full") {
                  onChangeSize(val);
                }
              }}
              size="xs"
            >
              {widget.allowedSizes.map((sz) => (
                <SegmentedControlItem key={sz} value={sz}>
                  {SIZE_LABEL[sz]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>

            <Button
              type="button"
              variant={rowSpan === 2 ? "default" : "outline"}
              size="xs"
              onClick={onToggleRowSpan}
              title="切换卡片高度（1x / 2x）"
              className="font-mono tabular-nums"
            >
              {rowSpan}x
            </Button>
          </>
        )}

        {allowSlotSwitch && (
          <Select
            value={slotId}
            onValueChange={(val) => {
              if (val && VALID_SLOT_SET.has(val as HomeSlotId)) {
                onChangeSlot(val as HomeSlotId);
              }
            }}
            size="xs"
          >
            <SelectTrigger className="w-[88px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectList>
                {HOME_SLOTS.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.shortLabel}
                  </SelectItem>
                ))}
              </SelectList>
            </SelectContent>
          </Select>
        )}

        <div className="inline-flex items-center gap-0.5">
          {canMoveUp || canMoveDown ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={!canMoveUp}
                onClick={onMoveUp}
                aria-label="前移卡片"
                title="前移"
              >
                <ArrowUpIcon size={12} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={!canMoveDown}
                onClick={onMoveDown}
                aria-label="后移卡片"
                title="后移"
              >
                <ArrowDownIcon size={12} />
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onHide}
            aria-label="隐藏卡片"
            title="从首页隐藏"
            className="text-muted-foreground hover:text-destructive"
          >
            <EyeSlashIcon size={12} />
          </Button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// Dynamic Template Card Widget Renderer (all 5 templates)
// ============================================================================

function DynamicTemplateCardBody({
  widget,
  state,
  onRetry,
  onNavigate,
  onRunTool,
  runningToolKey,
}: {
  widget: HomeWidgetManifest;
  state: DynamicWidgetState;
  onRetry: () => void;
  onNavigate: (view: string) => void;
  onRunTool: (pluginId: string, toolName: string, args?: Record<string, any>) => void;
  runningToolKey: string;
}) {
  const tpl = String(widget.template || "status-list").trim().toLowerCase();

  if (state.loading) {
    return (
      <div className="space-y-2.5">
        <Skeleton className="h-6 w-2/5" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-4/5" />
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive-border bg-destructive-soft px-3 py-2.5 text-xs text-destructive-soft-foreground">
        <span className="min-w-0 truncate">{state.error}</span>
        <Button type="button" variant="outline" size="xs" onClick={onRetry}>
          重试
        </Button>
      </div>
    );
  }

  const data = state.data;

  // 1. stat-kpi
  if (tpl === "stat-kpi") {
    const d = data && typeof data === "object" && !Array.isArray(data) ? data : { value: data };
    const val = d.value ?? d.count ?? d.total ?? d.metric ?? d.primary ?? "—";
    const unit = d.unit ?? d.suffix ?? "";
    const delta = d.delta ?? d.change ?? d.trendLabel ?? "";
    const rawTrend = String(d.trend || "").toLowerCase();
    const deltaVariant =
      rawTrend === "up" || String(delta).trim().startsWith("+")
        ? "success"
        : rawTrend === "down" || String(delta).trim().startsWith("-")
          ? "destructive"
          : "secondary";
    const sub = d.sublabel ?? d.subtitle ?? d.description ?? widget.description ?? "";
    const metrics = Array.isArray(d.metrics) ? d.metrics.slice(0, 4) : [];

    return (
      <div className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1.5">
            <span className="text-3xl font-semibold tracking-tight text-foreground tabular-nums">
              {String(val)}
            </span>
            {unit ? <span className="text-xs text-muted-foreground">{String(unit)}</span> : null}
          </div>
          {delta !== "" && delta !== null && delta !== undefined ? (
            <Badge variant={deltaVariant} className="font-mono tabular-nums">
              {String(delta)}
            </Badge>
          ) : null}
        </div>
        {sub ? <p className="text-xs text-muted-foreground">{String(sub)}</p> : null}
        {metrics.length > 0 && (
          <div className="grid grid-cols-2 divide-x divide-border/70 border-t border-border/70 pt-2.5">
            {metrics.map((m: any, idx: number) => (
              <div
                key={idx}
                className={cn(
                  "px-2.5 py-1",
                  idx % 2 === 0 && "pl-0",
                  idx >= 2 && "border-t border-border/70 pt-2"
                )}
              >
                <div className="truncate text-[11px] text-muted-foreground">
                  {String(m?.label ?? m?.name ?? "指标")}
                </div>
                <div className="mt-0.5 truncate font-mono text-sm font-semibold text-foreground tabular-nums">
                  {String(m?.value ?? "—")}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // 2. quick-links
  if (tpl === "quick-links") {
    const rawLinks = Array.isArray(data)
      ? data
      : Array.isArray(data?.links)
        ? data.links
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.services)
            ? data.services
            : [];

    if (rawLinks.length === 0) {
      return <p className="py-4 text-center text-xs text-muted-foreground">暂无快捷入口</p>;
    }

    return (
      <div className="grid grid-cols-1 gap-1 @sm:grid-cols-2 @xl:grid-cols-3">
        {rawLinks.slice(0, 12).map((lk: any, idx: number) => {
          const item = lk && typeof lk === "object" ? lk : {};
          const name = String(item.name ?? item.label ?? item.title ?? "链接");
          const desc = String(item.description ?? item.subtitle ?? item.host ?? "");
          const href = safeUrl(item.href ?? item.url ?? "");
          const iconSrc = item.icon ? safeUrl(item.icon) : "#";
          const targetView = String(item.view ?? item.targetView ?? "").trim();
          const initials = name.slice(0, 2);

          const inner = (
            <>
              <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-xs font-medium text-foreground">
                {iconSrc !== "#" ? (
                  <img src={iconSrc} alt={name} className="size-4 object-contain" loading="lazy" />
                ) : (
                  <span>{String(item.emoji || initials)}</span>
                )}
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-xs font-medium text-foreground">{name}</span>
                {desc ? (
                  <span className="block truncate text-[11px] text-muted-foreground">{desc}</span>
                ) : null}
              </span>
            </>
          );

          if (targetView) {
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onNavigate(targetView)}
                className="flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/60"
              >
                {inner}
              </button>
            );
          }

          return (
            <a
              key={idx}
              href={href}
              target={href !== "#" ? "_blank" : undefined}
              rel={href !== "#" ? "noopener noreferrer" : undefined}
              className="flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/60"
            >
              {inner}
            </a>
          );
        })}
      </div>
    );
  }

  // 3. sparkline-chart
  if (tpl === "sparkline-chart") {
    const d =
      data && typeof data === "object" && !Array.isArray(data)
        ? data
        : { points: Array.isArray(data) ? data : [] };
    const rawPts = Array.isArray(d.points)
      ? d.points
      : Array.isArray(d.series)
        ? d.series
        : Array.isArray(d.values)
          ? d.values
          : [];
    const nums: number[] = rawPts
      .map((p: any) => {
        if (typeof p === "number") return p;
        if (p && typeof p === "object") {
          return Number(p.value ?? p.y ?? p.count ?? p.bytes ?? p.total ?? 0);
        }
        return Number(p);
      })
      .filter((n: number) => Number.isFinite(n));

    const unit = String(d.unit ?? "");
    const latest = d.current ?? d.latest ?? (nums.length ? nums[nums.length - 1] : "—");
    const minVal = nums.length ? Math.min(...nums) : 0;
    const maxVal = nums.length ? Math.max(...nums) : 0;
    const gradId = `tplSpark_${widget.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

    const w = 280;
    const h = 64;
    const padX = 4;
    const padY = 6;
    const span = maxVal - minVal || 1;
    const coords =
      nums.length >= 2
        ? nums.map((v, idx) => {
            const x = padX + (idx / (nums.length - 1)) * (w - padX * 2);
            const y = h - padY - ((v - minVal) / span) * (h - padY * 2);
            return [x, y] as const;
          })
        : [];
    const linePath = coords
      .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(" ");
    const areaPath =
      coords.length >= 2
        ? `${linePath} L${coords[coords.length - 1][0].toFixed(1)},${(h - padY).toFixed(1)} L${coords[0][0].toFixed(1)},${(h - padY).toFixed(1)} Z`
        : "";
    const lastPt = coords.length ? coords[coords.length - 1] : null;

    return (
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
              {String(latest)}
            </span>
            {unit ? <span className="text-xs text-muted-foreground">{unit}</span> : null}
          </div>
          {d.subtitle ? (
            <span className="truncate text-xs text-muted-foreground">{String(d.subtitle)}</span>
          ) : null}
        </div>
        <svg viewBox={`0 0 ${w} ${h}`} className="h-16 w-full" preserveAspectRatio="none" aria-hidden="true">
          {coords.length >= 2 ? (
            <>
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--info)" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="var(--info)" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              <path d={areaPath} fill={`url(#${gradId})`} />
              <path
                d={linePath}
                fill="none"
                stroke="var(--info)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {lastPt ? (
                <circle
                  cx={lastPt[0]}
                  cy={lastPt[1]}
                  r="3.2"
                  fill="var(--info)"
                  stroke="var(--card)"
                  strokeWidth="1.5"
                />
              ) : null}
            </>
          ) : (
            <line
              x1={padX}
              y1={h - 10}
              x2={w - padX}
              y2={h - 10}
              stroke="var(--muted-foreground)"
              strokeOpacity="0.4"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />
          )}
        </svg>
        <div className="flex items-center justify-between font-mono text-[11px] text-muted-foreground tabular-nums">
          <span>
            最小 {nums.length ? minVal : "—"}
            {unit ? ` ${unit}` : ""}
          </span>
          <span>{String(d.rangeLabel || `${nums.length} 采样点`)}</span>
          <span>
            最大 {nums.length ? maxVal : "—"}
            {unit ? ` ${unit}` : ""}
          </span>
        </div>
      </div>
    );
  }

  // 4. action-panel
  if (tpl === "action-panel") {
    const d = data && typeof data === "object" ? data : {};
    const desc = String(d.description ?? d.summary ?? widget.description ?? "");
    const actions: any[] = Array.isArray(d.actions)
      ? d.actions
      : Array.isArray((widget as any).defaultProps?.actions)
        ? (widget as any).defaultProps.actions
        : [];

    return (
      <div className="space-y-3">
        {desc ? <p className="text-xs leading-relaxed text-muted-foreground">{desc}</p> : null}
        {actions.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {actions.slice(0, 8).map((act: any, idx: number) => {
              const tone = String(act?.tone || "").toLowerCase();
              const variant =
                tone === "primary" || tone === "blue"
                  ? "default"
                  : tone === "danger"
                    ? "destructive"
                    : "outline";
              const label = String(act?.label || act?.title || `操作 ${idx + 1}`);
              const view = String(act?.view || "").trim();
              const toolName = String(act?.toolName || "").trim();
              const href = safeUrl(act?.url || act?.href || "");
              const tKey = `${widget.pluginId}:${toolName}`;

              if (view) {
                return (
                  <Button
                    key={idx}
                    type="button"
                    variant={variant}
                    size="sm"
                    onClick={() => onNavigate(view)}
                  >
                    {label}
                  </Button>
                );
              }
              if (toolName) {
                return (
                  <Button
                    key={idx}
                    type="button"
                    variant={variant}
                    size="sm"
                    busy={runningToolKey === tKey}
                    onClick={() => onRunTool(widget.pluginId, toolName, act?.args || {})}
                  >
                    <LightningIcon size={14} />
                    {label}
                  </Button>
                );
              }
              if (href !== "#") {
                return (
                  <Button
                    key={idx}
                    variant={variant}
                    size="sm"
                    render={<a href={href} target="_blank" rel="noopener noreferrer" />}
                  >
                    {label}
                  </Button>
                );
              }
              return (
                <Button key={idx} type="button" variant={variant} size="sm" onClick={onRetry}>
                  {label}
                </Button>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">暂未配置快捷操作</p>
        )}
      </div>
    );
  }

  // 5. status-list (default)
  const items = Array.isArray(data)
    ? data
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.rows)
        ? data.rows
        : Array.isArray(data?.list)
          ? data.list
          : [];

  if (items.length === 0) {
    return <p className="py-4 text-center text-xs text-muted-foreground">暂无状态条目</p>;
  }

  return (
    <div className="divide-y divide-border">
      {items.slice(0, 8).map((it: any, idx: number) => {
        const item = it && typeof it === "object" ? it : { title: String(it ?? "") };
        const tone = mapDotTone(item.status ?? item.level ?? item.tone ?? item.state);
        const title = String(item.title ?? item.name ?? item.label ?? item.id ?? "条目");
        const sub = String(item.subtitle ?? item.detail ?? item.summary ?? item.meta ?? "");
        const right = item.value ?? item.badge ?? item.statusLabel ?? item.status ?? "";

        return (
          <div key={idx} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
            <div className="flex min-w-0 items-center gap-2.5">
              <Dot tone={tone} size="default" />
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-foreground">{title}</div>
                {sub ? <div className="truncate text-[11px] text-muted-foreground">{sub}</div> : null}
              </div>
            </div>
            {right !== "" && right !== null && right !== undefined ? (
              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {String(right)}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

// ============================================================================
// Main HomeView (Approved Scheme B v2 Asymmetric Bento + Gelatin UI Craft)
// ============================================================================

export function HomeView() {
  const {
    bootstrap,
    isPluginEnabled,
    overview,
    refreshOverview,
    homeLayout,
    saveHomeLayout,
    resetHomeLayout,
    navigate,
    pushToast,
  } = useApp();

  // ---- Live Clock ----
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10000);
    return () => window.clearInterval(timer);
  }, []);
  const clock = useMemo(() => formatClockParts(now), [now]);

  // ---- Edit Mode & Optimistic Layout with Revision Guard ----
  const [editMode, setEditMode] = useState(false);
  const [manageSheetOpen, setManageSheetOpen] = useState(false);
  const [layoutSaving, setLayoutSaving] = useState(false);
  const [resettingLayout, setResettingLayout] = useState(false);

  const [localLayout, setLocalLayout] = useState<HomeLayout>(() => normalizeLayout(homeLayout));
  const localLayoutRef = useRef<HomeLayout>(localLayout);
  localLayoutRef.current = localLayout;

  const layoutRevRef = useRef(0);
  const persistSeqRef = useRef(0);
  const persistTimerRef = useRef<number | null>(null);
  const inflightCountRef = useRef(0);

  useEffect(() => {
    if (!homeLayout) return;
    if (persistTimerRef.current !== null || inflightCountRef.current > 0) return;
    setLocalLayout(normalizeLayout(homeLayout));
  }, [homeLayout]);

  // ---- Data States ----
  const [refreshingAll, setRefreshingAll] = useState(false);

  // Portal
  const portalEnabled = isPluginEnabled("portal");
  const [portalData, setPortalData] = useState<PortalData | null>(null);
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalStatuses, setPortalStatuses] = useState<
    Record<string, { online: boolean; latencyMs: number | null }>
  >({});
  const [portalStatusLoaded, setPortalStatusLoaded] = useState(false);
  const [portalRefreshing, setPortalRefreshing] = useState(false);
  const [gwByDomain, setGwByDomain] = useState<Map<string, GatewayRoute>>(() => new Map());
  const [portalPage, setPortalPage] = useState(1);

  // Quick Notes (Luo Xiaohei Privacy Cover Carousel + Hover Reveal Composer)
  const notesEnabled = isPluginEnabled("personal-notes");
  const [notesCount, setNotesCount] = useState<number>(0);
  const [noteBody, setNoteBody] = useState("");
  const [noteImages, setNoteImages] = useState<UploadedNoteImage[]>([]);
  const [noteUploading, setNoteUploading] = useState(false);
  const [noteSaving, setNoteSaving] = useState(false);
  const [notesHovered, setNotesHovered] = useState(false);
  const [notesDotsHovered, setNotesDotsHovered] = useState(false);
  const [notesFocused, setNotesFocused] = useState(false);
  const [notesDragOver, setNotesDragOver] = useState(false);
  const [coverIndex, setCoverIndex] = useState(0);
  const noteFileInputRef = useRef<HTMLInputElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const notesCardRef = useRef<HTMLElement | null>(null);
  const notesDragDepthRef = useRef(0);

  // PVE Live Grid
  const pveEnabled = isPluginEnabled("pve");
  const [pveData, setPveData] = useState<PveOverviewResponse | null>(null);
  const [pveLoading, setPveLoading] = useState(false);
  const [pveFilter, setPveFilter] = useState<"all" | "running" | "stopped">("all");
  const [pvePage, setPvePage] = useState(1);

  // Dynamic Plugin Template Widgets
  const [dynamicStates, setDynamicStates] = useState<Record<string, DynamicWidgetState>>({});
  const [runningToolKey, setRunningToolKey] = useState("");

  // ---- Resolve Quick Notes Cover Carousel Config from Plugin Bootstrap ----
  const notesCoverConfig = useMemo(() => {
    const bootWidgets = Array.isArray(bootstrap?.homeWidgets) ? bootstrap.homeWidgets : [];
    const widget = bootWidgets.find((w) => w && w.id === "quick-notes") as any;
    const pCfg =
      widget?.pluginConfig && typeof widget.pluginConfig === "object" ? widget.pluginConfig : {};
    const uProps =
      widget?.userProps && typeof widget.userProps === "object" ? widget.userProps : {};
    const images = parseNotesCoverImages(pCfg.coverImages ?? uProps.coverImages);
    const enabledRaw = pCfg.coverCarouselEnabled ?? uProps.coverCarouselEnabled;
    const enabled = enabledRaw === undefined ? true : Boolean(enabledRaw);
    const intervalSecRaw = Number(pCfg.coverIntervalSec ?? uProps.coverIntervalSec ?? 6);
    const intervalSec = Number.isFinite(intervalSecRaw)
      ? Math.max(3, Math.min(60, Math.round(intervalSecRaw)))
      : 6;
    return { images, enabled, intervalSec };
  }, [bootstrap?.homeWidgets]);

  const hasQuickDraft =
    noteBody.trim().length > 0 || noteImages.length > 0 || noteUploading || noteSaving;
  const isNotesRevealed =
    !editMode &&
    ((notesHovered && !notesDotsHovered) || notesFocused || hasQuickDraft || notesDragOver);

  // Auto-advance Luo Xiaohei cover slides while cover is showing
  useEffect(() => {
    if (!notesEnabled || !notesCoverConfig.enabled || notesCoverConfig.images.length <= 1) return;
    if (isNotesRevealed) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setCoverIndex((prev) => (prev + 1) % notesCoverConfig.images.length);
    }, notesCoverConfig.intervalSec * 1000);
    return () => window.clearInterval(timer);
  }, [
    isNotesRevealed,
    notesCoverConfig.enabled,
    notesCoverConfig.images.length,
    notesCoverConfig.intervalSec,
    notesEnabled,
  ]);

  useEffect(() => {
    if (coverIndex >= notesCoverConfig.images.length) {
      setCoverIndex(0);
    }
  }, [coverIndex, notesCoverConfig.images.length]);

  // ---- Build Widget Catalog (Matches Original Approved Scheme B v2 Defaults) ----
  const catalogWidgets = useMemo<CatalogWidget[]>(() => {
    const list: CatalogWidget[] = [
      {
        id: "core-mascot-clock",
        title: "时钟与全网状态",
        description: "罗小黑插画时钟与全网实时在线态",
        pluginId: "core",
        pluginLabel: "核心",
        isCore: true,
        defaultSlot: "main-left",
        defaultSize: "md",
        allowedSizes: ["sm", "md", "lg"],
        kind: "builtin",
      },
      {
        id: "core-health-kpi",
        title: "网络与安全健康",
        description: "VPS、Mesh、反代证书、异常计数与 24h 流量",
        pluginId: "core",
        pluginLabel: "核心",
        isCore: true,
        defaultSlot: "main-left",
        defaultSize: "md",
        allowedSizes: ["sm", "md", "lg"],
        kind: "builtin",
      },
      {
        id: "core-alerts-activity",
        title: "待处理与动态",
        description: "活跃告警与近期系统操作动态",
        pluginId: "core",
        pluginLabel: "核心",
        isCore: true,
        defaultSlot: "main-left",
        defaultSize: "md",
        allowedSizes: ["sm", "md", "lg"],
        kind: "builtin",
      },
    ];

    if (portalEnabled) {
      list.push({
        id: "portal-quick-links",
        title: "常用服务",
        description: "已置顶的家庭服务入口与在线探测",
        pluginId: "portal",
        pluginLabel: "门户",
        defaultSlot: "main-right",
        defaultSize: "lg",
        allowedSizes: ["md", "lg", "full"],
        kind: "builtin",
      });
    }

    if (notesEnabled) {
      list.push({
        id: "quick-notes",
        title: "快速随手记",
        description: "罗小黑隐私封面轮播，悬停即刻记录",
        pluginId: "personal-notes",
        pluginLabel: "随手记",
        defaultSlot: "main-right",
        defaultSize: "md",
        allowedSizes: ["sm", "md", "lg"],
        kind: "builtin",
      });
    }

    if (pveEnabled) {
      list.push({
        id: "pve-live-grid",
        title: "PVE 虚拟机与容器",
        description: "实时监控虚拟机 / LXC 圆形仪表盘与快捷控制台",
        pluginId: "pve",
        pluginLabel: "PVE",
        defaultSlot: "full-bottom",
        defaultSize: "full",
        allowedSizes: ["lg", "full"],
        kind: "builtin",
      });
    }

    // Dynamic custom plugin template cards
    const seen = new Set(list.map((w) => w.id));
    const bootWidgets = Array.isArray(bootstrap?.homeWidgets) ? bootstrap.homeWidgets : [];
    for (const w of bootWidgets) {
      if (!w || !w.id || seen.has(w.id) || BUILTIN_PLUGIN_WIDGET_IDS.has(w.id)) continue;
      if (w.pluginId && !isPluginEnabled(w.pluginId)) continue;
      if (w.renderMode && w.renderMode !== "template-card") continue;
      const wExt = w as HomeWidgetManifest & {
        dataEndpoint?: string;
        dataSource?: Record<string, unknown> | null;
        defaultEnabled?: boolean;
      };
      if (LEGACY_BUILTIN_WIDGET_STUBS.has(w.id) && !wExt.dataSource) continue;
      if (wExt.dataEndpoint && !wExt.dataSource) continue;
      if (wExt.defaultEnabled === false && !wExt.dataSource) continue;

      const rawSlot = (w.slot || w.defaultSlot || "main-right") as HomeSlotId;
      const defaultSlot: HomeSlotId = VALID_SLOT_SET.has(rawSlot) ? rawSlot : "main-right";
      const rawSize = (w.size || w.defaultSize || "md") as BentoSize;
      const defaultSize: BentoSize = ALL_SIZES.includes(rawSize) ? rawSize : "md";
      const allowedSizes =
        Array.isArray(w.allowedSizes) && w.allowedSizes.length > 0
          ? w.allowedSizes.filter((s): s is BentoSize => ALL_SIZES.includes(s))
          : ALL_SIZES;

      seen.add(w.id);
      list.push({
        id: w.id,
        title: w.title || w.name || w.id,
        description: w.description,
        pluginId: w.pluginId || "plugin",
        pluginLabel: w.pluginId || "扩展",
        defaultSlot,
        defaultSize,
        allowedSizes: allowedSizes.length > 0 ? allowedSizes : ALL_SIZES,
        kind: "template-card",
        manifest: w,
      });
    }

    return list;
  }, [bootstrap?.homeWidgets, isPluginEnabled, notesEnabled, portalEnabled, pveEnabled]);

  const catalogById = useMemo(
    () => new Map(catalogWidgets.map((w) => [w.id, w])),
    [catalogWidgets]
  );

  const hiddenSet = useMemo(() => new Set(localLayout.hiddenWidgets), [localLayout.hiddenWidgets]);

  // Core Left Column Ordered Widgets
  const leftCoreWidgets = useMemo(() => {
    const coreLeftIds = ["core-mascot-clock", "core-health-kpi", "core-alerts-activity"];
    const order = localLayout.slots["main-left"] || [];
    const rank = new Map(order.map((id, i) => [id, i]));
    return coreLeftIds
      .filter((id) => !hiddenSet.has(id) && catalogById.has(id))
      .sort((a, b) => (rank.get(a) ?? 100) - (rank.get(b) ?? 100))
      .map((id) => catalogById.get(id)!);
  }, [catalogById, hiddenSet, localLayout.slots]);

  // Top Right Row Ordered Widgets (Services + Quick Notes)
  const topRightWidgets = useMemo(() => {
    const ids = ["portal-quick-links", "quick-notes"];
    const order = localLayout.slots["main-right"] || [];
    const rank = new Map(order.map((id, i) => [id, i]));
    return ids
      .filter((id) => !hiddenSet.has(id) && catalogById.has(id))
      .sort((a, b) => (rank.get(a) ?? 100) - (rank.get(b) ?? 100))
      .map((id) => catalogById.get(id)!);
  }, [catalogById, hiddenSet, localLayout.slots]);

  const pveWidget = useMemo(
    () =>
      !hiddenSet.has("pve-live-grid") && catalogById.has("pve-live-grid")
        ? catalogById.get("pve-live-grid")!
        : null,
    [catalogById, hiddenSet]
  );

  // Dynamic Custom Plugin Widgets grouped by slot
  const dynamicSlots = useMemo<Record<HomeSlotId, CatalogWidget[]>>(() => {
    const out: Record<HomeSlotId, CatalogWidget[]> = {
      "hero-kpi": [],
      "main-left": [],
      "main-right": [],
      "full-bottom": [],
    };
    const dynList = catalogWidgets.filter((w) => w.kind === "template-card" && !hiddenSet.has(w.id));
    const placed = new Set<string>();
    for (const s of HOME_SLOTS) {
      for (const id of localLayout.slots[s.id] || []) {
        const w = dynList.find((item) => item.id === id);
        if (w && !placed.has(w.id)) {
          out[s.id].push(w);
          placed.add(w.id);
        }
      }
    }
    for (const w of dynList) {
      if (!placed.has(w.id)) {
        out[w.defaultSlot].push(w);
        placed.add(w.id);
      }
    }
    return out;
  }, [catalogWidgets, hiddenSet, localLayout.slots]);

  const getWidgetSize = useCallback(
    (meta: CatalogWidget): BentoSize => {
      const saved = localLayout.widgetSizes?.[meta.id];
      if (saved && meta.allowedSizes.includes(saved)) return saved;
      return meta.allowedSizes.includes(meta.defaultSize)
        ? meta.defaultSize
        : meta.allowedSizes[0] || "md";
    },
    [localLayout.widgetSizes]
  );

  const getWidgetRowSpan = useCallback(
    (wid: string): 1 | 2 => {
      const rs = Number(localLayout.widgetProps?.[wid]?.rowSpan || 1);
      return rs >= 2 ? 2 : 1;
    },
    [localLayout.widgetProps]
  );

  const getWidgetCurrentSlot = useCallback(
    (meta: CatalogWidget): HomeSlotId => {
      for (const s of HOME_SLOTS) {
        if ((localLayout.slots[s.id] || []).includes(meta.id)) return s.id;
      }
      return meta.defaultSlot;
    },
    [localLayout.slots]
  );

  // ---- Persist Layout with Optimistic Update & Revision Guard ----
  const persistLayoutNow = useCallback(
    async (nextLayout: HomeLayout, expectedRev: number, silent = true) => {
      const seq = ++persistSeqRef.current;
      inflightCountRef.current += 1;
      setLayoutSaving(true);
      try {
        const saved = await saveHomeLayout(nextLayout);
        if (saved && expectedRev === layoutRevRef.current && persistTimerRef.current === null) {
          setLocalLayout(normalizeLayout(saved));
        }
        if (!silent && seq === persistSeqRef.current) {
          pushToast("首页布局已保存", "success");
        }
      } catch (err: any) {
        if (seq === persistSeqRef.current) {
          pushToast(err?.message || "保存首页布局失败", "error");
        }
      } finally {
        inflightCountRef.current = Math.max(0, inflightCountRef.current - 1);
        if (inflightCountRef.current === 0) {
          setLayoutSaving(false);
        }
      }
    },
    [pushToast, saveHomeLayout]
  );

  const commitLayoutEdit = useCallback(
    (mutator: (draft: HomeLayout) => HomeLayout, immediate = false) => {
      const base = normalizeLayout(localLayoutRef.current);
      const placed = new Set<string>();
      for (const s of HOME_SLOTS) {
        base.slots[s.id] = base.slots[s.id].filter((id) => {
          if (placed.has(id)) return false;
          placed.add(id);
          return true;
        });
      }
      for (const w of catalogWidgets) {
        if (!placed.has(w.id)) {
          base.slots[w.defaultSlot].push(w.id);
          placed.add(w.id);
        }
      }

      const next = mutator(base);
      const nextRev = ++layoutRevRef.current;
      localLayoutRef.current = next;
      setLocalLayout(next);

      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }

      if (immediate) {
        void persistLayoutNow(next, nextRev, true);
      } else {
        persistTimerRef.current = window.setTimeout(() => {
          persistTimerRef.current = null;
          void persistLayoutNow(localLayoutRef.current, layoutRevRef.current, true);
        }, 300);
      }
    },
    [catalogWidgets, persistLayoutNow]
  );

  const flushPendingLayoutSave = useCallback(() => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
      void persistLayoutNow(localLayoutRef.current, layoutRevRef.current, true);
    }
  }, [persistLayoutNow]);

  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
    };
  }, []);

  const handleResetLayout = useCallback(async () => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    setResettingLayout(true);
    try {
      const nextRev = ++layoutRevRef.current;
      const saved = await resetHomeLayout();
      if (nextRev === layoutRevRef.current) {
        setLocalLayout(normalizeLayout(saved));
      }
      pushToast("已恢复默认首页布局", "success");
    } catch (err: any) {
      pushToast(err?.message || "恢复默认布局失败", "error");
    } finally {
      setResettingLayout(false);
    }
  }, [pushToast, resetHomeLayout]);

  const handleSetWidgetSize = useCallback(
    (wid: string, sz: BentoSize) => {
      commitLayoutEdit((draft) => ({
        ...draft,
        widgetSizes: { ...draft.widgetSizes, [wid]: sz },
      }));
    },
    [commitLayoutEdit]
  );

  const handleToggleRowSpan = useCallback(
    (wid: string) => {
      commitLayoutEdit((draft) => {
        const cur = Number(draft.widgetProps?.[wid]?.rowSpan || 1) >= 2 ? 2 : 1;
        return {
          ...draft,
          widgetProps: {
            ...draft.widgetProps,
            [wid]: { ...(draft.widgetProps?.[wid] || {}), rowSpan: cur === 2 ? 1 : 2 },
          },
        };
      });
    },
    [commitLayoutEdit]
  );

  const handleReorderIdsInSlot = useCallback(
    (slotId: HomeSlotId, visibleIds: string[], wid: string, delta: -1 | 1) => {
      const pos = visibleIds.indexOf(wid);
      const swapPos = pos + delta;
      if (pos < 0 || swapPos < 0 || swapPos >= visibleIds.length) return;
      const targetId = visibleIds[swapPos];
      commitLayoutEdit((draft) => {
        const slotIds = [...draft.slots[slotId]];
        const idxA = slotIds.indexOf(wid);
        const idxB = slotIds.indexOf(targetId);
        if (idxA < 0 || idxB < 0) return draft;
        [slotIds[idxA], slotIds[idxB]] = [slotIds[idxB], slotIds[idxA]];
        return {
          ...draft,
          slots: { ...draft.slots, [slotId]: slotIds },
        };
      });
    },
    [commitLayoutEdit]
  );

  const handleSwitchWidgetSlot = useCallback(
    (wid: string, nextSlot: HomeSlotId) => {
      commitLayoutEdit((draft) => {
        const nextSlots: Record<HomeSlotId, string[]> = {
          "hero-kpi": draft.slots["hero-kpi"].filter((id) => id !== wid),
          "main-left": draft.slots["main-left"].filter((id) => id !== wid),
          "main-right": draft.slots["main-right"].filter((id) => id !== wid),
          "full-bottom": draft.slots["full-bottom"].filter((id) => id !== wid),
        };
        nextSlots[nextSlot].push(wid);
        return { ...draft, slots: nextSlots };
      });
    },
    [commitLayoutEdit]
  );

  const handleSetWidgetVisible = useCallback(
    (wid: string, visible: boolean) => {
      commitLayoutEdit((draft) => {
        const set = new Set(draft.hiddenWidgets);
        if (visible) set.delete(wid);
        else set.add(wid);
        return { ...draft, hiddenWidgets: Array.from(set) };
      });
    },
    [commitLayoutEdit]
  );

  const handleShowAllWidgets = useCallback(() => {
    commitLayoutEdit((draft) => ({ ...draft, hiddenWidgets: [] }), true);
  }, [commitLayoutEdit]);

  // ---- Data Fetchers ----
  const loadPortal = useCallback(
    async (forceStatusRefresh = false) => {
      if (!portalEnabled) return;
      if (forceStatusRefresh) setPortalRefreshing(true);
      else setPortalLoading((prev) => (portalData ? prev : true));

      try {
        const [pRes, gwRes, stRes] = await Promise.allSettled([
          apiGet<PortalData>("/api/portal"),
          apiGet<{ routes?: GatewayRoute[] }>("/api/gateway/routes"),
          apiGet<PortalStatusResponse>(
            forceStatusRefresh ? "/api/portal/status?refresh=1" : "/api/portal/status"
          ),
        ]);
        if (pRes.status === "fulfilled" && pRes.value) setPortalData(pRes.value);
        if (gwRes.status === "fulfilled" && Array.isArray(gwRes.value?.routes)) {
          const map = new Map<string, GatewayRoute>();
          for (const rt of gwRes.value.routes) {
            const host = normalizeHost(rt?.domain);
            if (host) map.set(host, rt);
          }
          setGwByDomain(map);
        }
        if (stRes.status === "fulfilled" && stRes.value?.statuses) {
          setPortalStatuses(stRes.value.statuses);
          setPortalStatusLoaded(true);
        }
        if (forceStatusRefresh) pushToast("已刷新服务探测状态", "success");
      } catch {
        // isolated
      } finally {
        setPortalLoading(false);
        setPortalRefreshing(false);
      }
    },
    [portalData, portalEnabled, pushToast]
  );

  const loadNotesCount = useCallback(async () => {
    if (!notesEnabled) return;
    try {
      const res = await apiGet<{ total?: number }>("/api/personal/notes?status=active&limit=1");
      if (res && typeof res.total === "number") setNotesCount(res.total);
    } catch {
      // silent
    }
  }, [notesEnabled]);

  const loadPve = useCallback(
    async (initial = false) => {
      if (!pveEnabled) return;
      if (initial) setPveLoading(true);
      try {
        const res = await apiGet<PveOverviewResponse>("/api/pve/overview");
        if (res) setPveData(res);
      } catch {
        // silent
      } finally {
        if (initial) setPveLoading(false);
      }
    },
    [pveEnabled]
  );

  const dynamicManifests = useMemo(
    () =>
      catalogWidgets
        .filter((w) => w.kind === "template-card" && w.manifest)
        .map((w) => w.manifest!),
    [catalogWidgets]
  );

  const fetchSingleDynamicWidget = useCallback(async (w: HomeWidgetManifest) => {
    setDynamicStates((prev) => ({
      ...prev,
      [w.id]: { loading: true, data: prev[w.id]?.data ?? null, error: "" },
    }));
    try {
      const res = await apiGet<{ ok?: boolean; data?: any }>(
        `/api/plugins/${encodeURIComponent(w.pluginId)}/widget/${encodeURIComponent(w.id)}/data`
      );
      setDynamicStates((prev) => ({
        ...prev,
        [w.id]: { loading: false, data: res?.data ?? res ?? null, error: "" },
      }));
    } catch (err: any) {
      setDynamicStates((prev) => ({
        ...prev,
        [w.id]: {
          loading: false,
          data: prev[w.id]?.data ?? null,
          error: err?.message || "加载插件卡片数据失败",
        },
      }));
    }
  }, []);

  const loadAllDynamicWidgets = useCallback(async () => {
    if (dynamicManifests.length === 0) return;
    await Promise.allSettled(dynamicManifests.map((w) => fetchSingleDynamicWidget(w)));
  }, [dynamicManifests, fetchSingleDynamicWidget]);

  useEffect(() => {
    if (portalEnabled) void loadPortal(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portalEnabled]);

  useEffect(() => {
    if (notesEnabled) void loadNotesCount();
  }, [loadNotesCount, notesEnabled]);

  useEffect(() => {
    if (pveEnabled) void loadPve(true);
  }, [loadPve, pveEnabled]);

  useEffect(() => {
    void loadAllDynamicWidgets();
  }, [loadAllDynamicWidgets]);

  // PVE 8s Polling (paused when hidden or editing)
  useEffect(() => {
    if (!pveEnabled) return;
    if (hiddenSet.has("pve-live-grid") || editMode) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadPve(false);
    }, PVE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [editMode, hiddenSet, loadPve, pveEnabled]);

  const handleRefreshAll = useCallback(async () => {
    setRefreshingAll(true);
    try {
      await Promise.allSettled([
        refreshOverview(),
        portalEnabled ? loadPortal(false) : Promise.resolve(),
        notesEnabled ? loadNotesCount() : Promise.resolve(),
        pveEnabled ? loadPve(false) : Promise.resolve(),
        loadAllDynamicWidgets(),
      ]);
      pushToast("首页数据已刷新", "success");
    } finally {
      setRefreshingAll(false);
    }
  }, [
    loadAllDynamicWidgets,
    loadNotesCount,
    loadPortal,
    loadPve,
    notesEnabled,
    portalEnabled,
    pushToast,
    pveEnabled,
    refreshOverview,
  ]);

  // ---- Quick Notes Upload & Save ----
  const handleUploadNoteImages = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files || []).filter((f) => f && f.size > 0);
      if (list.length === 0) return;
      setNoteUploading(true);
      let okCount = 0;
      try {
        for (const file of list) {
          if (file.type && !ALLOWED_IMAGE_TYPES.has(file.type)) {
            pushToast(`「${file.name}」仅支持 PNG、JPEG、WebP 或 GIF`, "warning");
            continue;
          }
          if (file.size > MAX_IMAGE_BYTES) {
            pushToast(`「${file.name}」超过 5 MB 大小上限`, "warning");
            continue;
          }
          const formData = new FormData();
          const safeName = file.name || `image-${Date.now()}.png`;
          formData.append("module", "notes");
          formData.append("filename", safeName);
          formData.append("file", file, safeName);
          try {
            const res = await apiPost<{
              ok?: boolean;
              attachment?: { url?: string; filename?: string };
            }>("/api/personal/attachments", formData);
            const url = res?.attachment?.url;
            if (url) {
              setNoteImages((prev) => [
                ...prev,
                { url, name: res.attachment?.filename || safeName },
              ]);
              okCount += 1;
            }
          } catch (err: any) {
            pushToast(err?.message || `上传「${safeName}」失败`, "error");
          }
        }
        if (okCount > 0) pushToast(`已上传 ${okCount} 张图片`, "success");
      } finally {
        setNoteUploading(false);
      }
    },
    [pushToast]
  );

  const handleSaveQuickNote = useCallback(async () => {
    if (noteSaving || noteUploading) return;
    const trimmed = noteBody.trim();
    if (!trimmed && noteImages.length === 0) {
      pushToast("请输入随手记内容或粘贴图片", "warning");
      noteTextareaRef.current?.focus();
      return;
    }
    setNoteSaving(true);
    try {
      await apiPost("/api/personal/notes", {
        body: trimmed,
        images: noteImages.map((img) => img.url),
      });
      setNoteBody("");
      setNoteImages([]);
      setNotesFocused(false);
      noteTextareaRef.current?.blur();
      pushToast("已记入随手记", "success");
      await loadNotesCount();
    } catch (err: any) {
      pushToast(err?.message || "保存随手记失败", "error");
    } finally {
      setNoteSaving(false);
    }
  }, [loadNotesCount, noteBody, noteImages, noteSaving, noteUploading, pushToast]);

  // Zero-click Hover Paste onto Quick Notes Card (Original Signature Feature!)
  useEffect(() => {
    if (!notesEnabled || editMode) return;
    const onDocPaste = (e: ClipboardEvent) => {
      if (!notesHovered) return;
      const ae = document.activeElement as HTMLElement | null;
      if (
        ae &&
        (ae.tagName === "INPUT" ||
          ae.tagName === "TEXTAREA" ||
          ae.tagName === "SELECT" ||
          ae.isContentEditable)
      ) {
        return;
      }
      const cd = e.clipboardData;
      if (!cd) return;
      const imgFiles: File[] = [];
      for (const it of Array.from(cd.items || [])) {
        if (it.kind === "file" && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) imgFiles.push(f);
        }
      }
      const plainText = cd.getData("text/plain") || "";
      if (imgFiles.length === 0 && !plainText) return;
      e.preventDefault();
      if (plainText) {
        setNoteBody((prev) => (prev ? `${prev}${prev.endsWith("\n") ? "" : "\n"}${plainText}` : plainText));
        noteTextareaRef.current?.focus();
      }
      if (imgFiles.length > 0) {
        void handleUploadNoteImages(imgFiles);
      }
    };
    document.addEventListener("paste", onDocPaste);
    return () => document.removeEventListener("paste", onDocPaste);
  }, [editMode, handleUploadNoteImages, notesEnabled, notesHovered]);

  const handleRunPluginTool = useCallback(
    async (pluginId: string, toolName: string, args: Record<string, any> = {}) => {
      const key = `${pluginId}:${toolName}`;
      setRunningToolKey(key);
      try {
        await apiPost(`/api/plugins/${encodeURIComponent(pluginId)}/mcp/test`, {
          toolName,
          args,
        });
        pushToast(`已执行工具「${toolName}」`, "success");
      } catch (err: any) {
        pushToast(err?.message || `工具「${toolName}」执行失败`, "error");
      } finally {
        setRunningToolKey("");
      }
    },
    [pushToast]
  );

  const openPveVm = useCallback(
    (vm: PveVm, action: "detail" | "console") => {
      try {
        sessionStorage.setItem(
          "homenet.pveIntent",
          JSON.stringify({
            action,
            vmid: Number(vm.vmid) || vm.vmid,
            ts: Date.now(),
          })
        );
      } catch {
        // ignore
      }
      navigate("pve");
    },
    [navigate]
  );

  // ---- Derived Overview Metrics ----
  const summary = overview?.summary;
  const alerts = useMemo(() => (Array.isArray(overview?.alerts) ? overview.alerts : []), [overview?.alerts]);
  const recentAudits = useMemo(
    () => (Array.isArray(overview?.recentAudits) ? overview.recentAudits : []),
    [overview?.recentAudits]
  );
  const h24Points = useMemo(() => {
    const ts = overview?.trafficSeries as any;
    if (Array.isArray(ts?.h24)) return ts.h24;
    if (Array.isArray(ts?.hours24)) return ts.hours24;
    return [];
  }, [overview?.trafficSeries]);

  const total24hDown = useMemo(
    () =>
      h24Points.reduce(
        (acc: number, p: any) =>
          acc + Number(p?.downloadBytes ?? p?.downBytes ?? p?.rxBytes ?? p?.bytes ?? 0),
        0
      ),
    [h24Points]
  );
  const total24hUp = useMemo(
    () =>
      h24Points.reduce(
        (acc: number, p: any) => acc + Number(p?.uploadBytes ?? p?.upBytes ?? p?.txBytes ?? 0),
        0
      ),
    [h24Points]
  );

  const allVms = useMemo<PveVm[]>(() => {
    const list: PveVm[] = [];
    if (Array.isArray(pveData?.vms) && pveData.vms.length > 0) {
      for (const vm of pveData.vms) list.push(vm);
    } else if (Array.isArray(pveData?.hosts)) {
      for (const h of pveData.hosts) {
        const guests = Array.isArray(h.vms) ? h.vms : Array.isArray(h.guests) ? h.guests : [];
        for (const vm of guests) list.push({ ...vm, hostId: vm.hostId || h.id, hostName: vm.hostName || h.name });
      }
    }
    return list.sort((a, b) => {
      const ra = a.status === "running" ? 0 : 1;
      const rb = b.status === "running" ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return Number(a.vmid || 0) - Number(b.vmid || 0);
    });
  }, [pveData]);

  const pveRunningCount = useMemo(
    () => allVms.filter((v) => v.status === "running").length,
    [allVms]
  );
  const pinnedServices = useMemo<PortalService[]>(
    () => (portalData?.services || []).filter((svc) => svc.pinned !== false),
    [portalData?.services]
  );

  const vpsOfflineCount =
    summary?.vpsTotal != null && summary?.vpsOnline != null
      ? Math.max(0, Number(summary.vpsTotal) - Number(summary.vpsOnline))
      : 0;
  const hasDangerAlert = alerts.some((a) =>
    ["danger", "error", "critical"].includes(String(a.severity || a.level || "").toLowerCase())
  );
  const overallStatus =
    vpsOfflineCount > 0 || hasDangerAlert
      ? {
          label: vpsOfflineCount > 0 ? `离线 ${vpsOfflineCount} 节点` : "部分异常",
          tone: "destructive" as const,
        }
      : { label: "全网在线", tone: "success" as const };

  const clockSubLine = useMemo(() => {
    const bits: string[] = [];
    if (pveEnabled) bits.push(`PVE ${pveRunningCount}/${allVms.length}`);
    if (portalEnabled) bits.push(`服务 ${pinnedServices.length}`);
    return bits.join(" · ") || "Kuro Hub 运行中";
  }, [allVms.length, pinnedServices.length, portalEnabled, pveEnabled, pveRunningCount]);

  // ============================================================================
  // Render Core Left Cards (1. Mascot Clock, 2. Health KPI, 3. Alerts & Activity)
  // ============================================================================

  const renderLeftCoreCard = (meta: CatalogWidget, idx: number, list: CatalogWidget[]) => {
    const editBar = editMode ? (
      <BentoEditToolbar
        widget={meta}
        slotId="main-left"
        size={getWidgetSize(meta)}
        rowSpan={getWidgetRowSpan(meta.id)}
        canMoveUp={idx > 0}
        canMoveDown={idx < list.length - 1}
        onChangeSize={(sz) => handleSetWidgetSize(meta.id, sz)}
        onToggleRowSpan={() => handleToggleRowSpan(meta.id)}
        onChangeSlot={(nextSlot) => handleSwitchWidgetSlot(meta.id, nextSlot)}
        onMoveUp={() =>
          handleReorderIdsInSlot(
            "main-left",
            list.map((w) => w.id),
            meta.id,
            -1
          )
        }
        onMoveDown={() =>
          handleReorderIdsInSlot(
            "main-left",
            list.map((w) => w.id),
            meta.id,
            1
          )
        }
        onHide={() => handleSetWidgetVisible(meta.id, false)}
      />
    ) : null;

    // Card 1: Full-Bleed Luo Xiaohei Mascot Artwork + Floating Clock Bar
    if (meta.id === "core-mascot-clock") {
      return (
        <section
          key={meta.id}
          aria-label="欢迎与时钟"
          className={cn(
            "relative overflow-hidden rounded-xl border border-border/80 bg-card",
            editMode && "border-primary/45 ring-1 ring-primary/20"
          )}
        >
          {editBar}
          <div className="relative h-[228px] w-full overflow-hidden">
            <img
              src="/portal-icons/mascot.webp"
              alt="Kuro Hub 罗小黑"
              className="h-full w-full object-cover object-[center_26%]"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-neutral-950/70 via-neutral-950/20 to-transparent"
            />
            <div className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between gap-2.5 rounded-xl border border-white/18 bg-neutral-950/78 px-3 py-2.5 text-neutral-50">
              <div className="min-w-0">
                <div className="font-mono text-[23px] leading-none font-bold tracking-tight tabular-nums">
                  {clock.hhmm}
                </div>
                <div className="mt-1 text-[11px] text-neutral-200/85">{clock.dateShort}</div>
              </div>
              <div className="shrink-0 text-right">
                <div className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold">
                  <Dot tone={overallStatus.tone} size="sm" />
                  <span>{overallStatus.label}</span>
                </div>
                <div className="mt-0.5 font-mono text-[10.5px] text-neutral-300/85 tabular-nums">
                  {clockSubLine}
                </div>
              </div>
            </div>
          </div>
        </section>
      );
    }

    // Card 2: Network & Security Health (2x2 Tinted Semantic Cells + Compact 24h Sparkline)
    if (meta.id === "core-health-kpi") {
      const vpsEnabled = isPluginEnabled("vps-sub");
      const meshEnabled = isPluginEnabled("mesh");
      const openluckyEnabled = isPluginEnabled("openlucky");
      const anomalyHits = Number(summary?.anomalyHits24h ?? 0);
      const attackHits = Number(summary?.attackHits24h ?? 0);
      const pendingRoutes = Number(
        (summary as any)?.meshPendingRoutes ?? (summary as any)?.pendingRoutes ?? 0
      );
      const certTotal = Number(summary?.certTotal ?? (summary as any)?.certsTotal ?? 0);

      return (
        <section
          key={meta.id}
          aria-label="网络与安全健康"
          className={cn(
            "overflow-hidden rounded-xl border border-border/80 bg-card/70",
            editMode && "border-primary/45 ring-1 ring-primary/20"
          )}
        >
          {editBar}
          <div className="flex flex-col gap-2.5 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
                网络与安全健康
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => navigate("logs")}
                className="h-6 px-1.5 text-xs text-muted-foreground"
              >
                日志
                <CaretRightIcon size={11} />
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {vpsEnabled && (
                <button
                  type="button"
                  onClick={() => navigate("vps-sub")}
                  className="rounded-xl border border-info-border/60 bg-info-soft/75 px-3 py-2 text-left transition-colors hover:bg-info-soft"
                >
                  <div className="text-[11px] font-medium text-muted-foreground">VPS 代理节点</div>
                  <div className="mt-0.5 font-mono text-[17px] leading-tight font-bold tracking-tight text-foreground tabular-nums">
                    {summary?.vpsOnline ?? "—"}/{summary?.vpsTotal ?? "—"}
                  </div>
                </button>
              )}

              {meshEnabled && (
                <button
                  type="button"
                  onClick={() => navigate("mesh")}
                  className="rounded-xl border border-hue-5/30 bg-hue-5/12 px-3 py-2 text-left transition-colors hover:bg-hue-5/18"
                >
                  <div className="text-[11px] font-medium text-muted-foreground">私有组网 Mesh</div>
                  <div className="mt-0.5 font-mono text-[17px] leading-tight font-bold tracking-tight text-foreground tabular-nums">
                    {summary?.meshOnline ?? "—"}/{summary?.meshTotal ?? "—"}
                  </div>
                  <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                    {pendingRoutes > 0 ? `${pendingRoutes} 条待审批` : "路由已同步"}
                  </div>
                </button>
              )}

              {openluckyEnabled && (
                <button
                  type="button"
                  onClick={() => navigate("openlucky")}
                  className="rounded-xl border border-success-border/60 bg-success-soft/75 px-3 py-2 text-left transition-colors hover:bg-success-soft"
                >
                  <div className="text-[11px] font-medium text-muted-foreground">反代与证书</div>
                  <div className="mt-0.5 font-mono text-[17px] leading-tight font-bold tracking-tight text-foreground tabular-nums">
                    {summary?.proxyTotal ?? "—"}
                  </div>
                  <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                    TLS {certTotal} 张
                  </div>
                </button>
              )}

              <button
                type="button"
                onClick={() => navigate("logs")}
                className="rounded-xl border border-warning-border/60 bg-warning-soft/75 px-3 py-2 text-left transition-colors hover:bg-warning-soft"
              >
                <div className="text-[11px] font-medium text-muted-foreground">24h 安全与异常</div>
                <div className="mt-0.5 font-mono text-[17px] leading-tight font-bold tracking-tight text-foreground tabular-nums">
                  {anomalyHits}
                </div>
                <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                  {attackHits > 0 ? `拦截攻击 ${attackHits} 次` : "运行平稳"}
                </div>
              </button>
            </div>

            <div className="flex items-center justify-between gap-2.5 rounded-xl border border-border/70 bg-muted/40 px-3 py-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-foreground/85">24h 代理流量趋势</div>
                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                  <span>↓ {fmtBytes(total24hDown)}</span>
                  <span aria-hidden="true">·</span>
                  <span>↑ {fmtBytes(total24hUp)}</span>
                </div>
              </div>
              <CompactDualSparkline points={h24Points} />
            </div>
          </div>
        </section>
      );
    }

    // Card 3: Pending Alerts & Recent Activity (Compact 3 alerts + 2 audits)
    if (meta.id === "core-alerts-activity") {
      const topAlerts = alerts.slice(0, 3);
      const topAudits = recentAudits.slice(0, 2);

      return (
        <section
          key={meta.id}
          aria-label="待处理与动态"
          className={cn(
            "overflow-hidden rounded-xl border border-border/80 bg-card/70",
            editMode && "border-primary/45 ring-1 ring-primary/20"
          )}
        >
          {editBar}
          <div className="flex flex-col gap-2 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
                待处理与动态
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => navigate("logs")}
                className="h-6 px-1.5 text-xs text-muted-foreground"
              >
                全部
                <CaretRightIcon size={11} />
              </Button>
            </div>

            {topAlerts.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {topAlerts.map((al, i) => {
                  const sev = String(al.severity || al.level || "info").toLowerCase();
                  const tone =
                    sev === "danger" || sev === "error" || sev === "critical"
                      ? "destructive"
                      : sev === "warn" || sev === "warning"
                        ? "warning"
                        : "info";
                  return (
                    <button
                      key={al.id || i}
                      type="button"
                      onClick={() => navigate(resolveAlertTargetView(al))}
                      className="flex w-full items-start gap-2 rounded-xl border border-border/60 bg-muted/35 px-2.5 py-2 text-left transition-colors hover:bg-accent/60"
                    >
                      <Dot tone={tone} size="sm" className="mt-1.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-semibold text-foreground">
                          {al.title || "系统告警"}
                        </div>
                        {al.detail ? (
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {al.detail}
                          </div>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl border border-success-border/50 bg-success-soft/50 px-3 py-2.5 text-xs text-success-soft-foreground">
                <CheckCircleIcon size={14} className="shrink-0" />
                <span>当前暂无待处理告警，各链路运行正常</span>
              </div>
            )}

            {topAudits.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-0.5">
                {topAudits.map((row, i) => {
                  const fmt = formatAuditRow(row as any);
                  return (
                    <button
                      key={row.id || i}
                      type="button"
                      onClick={() => navigate("logs")}
                      className="flex w-full items-center gap-2 rounded-xl border border-border/60 bg-muted/35 px-2.5 py-2 text-left transition-colors hover:bg-accent/60"
                    >
                      <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                        动态
                      </Badge>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11.5px] font-medium text-foreground">
                          {fmt.actLabel}
                          {fmt.target ? ` · ${fmt.target}` : ""}
                        </div>
                        <div className="text-[10.5px] text-muted-foreground">
                          {fmtRelative(row.createdAt)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      );
    }

    return null;
  };

  // ============================================================================
  // Render Top-Right Row Cards (1. Pinned Services, 2. Luo Xiaohei Quick Notes)
  // ============================================================================

  const renderTopRightCard = (meta: CatalogWidget, idx: number, list: CatalogWidget[]) => {
    const editBar = editMode ? (
      <BentoEditToolbar
        widget={meta}
        slotId="main-right"
        size={getWidgetSize(meta)}
        rowSpan={getWidgetRowSpan(meta.id)}
        canMoveUp={idx > 0}
        canMoveDown={idx < list.length - 1}
        onChangeSize={(sz) => handleSetWidgetSize(meta.id, sz)}
        onToggleRowSpan={() => handleToggleRowSpan(meta.id)}
        onChangeSlot={(nextSlot) => handleSwitchWidgetSlot(meta.id, nextSlot)}
        onMoveUp={() =>
          handleReorderIdsInSlot(
            "main-right",
            list.map((w) => w.id),
            meta.id,
            -1
          )
        }
        onMoveDown={() =>
          handleReorderIdsInSlot(
            "main-right",
            list.map((w) => w.id),
            meta.id,
            1
          )
        }
        onHide={() => handleSetWidgetVisible(meta.id, false)}
      />
    ) : null;

    // Top-Right Left: Pinned Services Grid (Fixed 316px height + classic dot pagination)
    if (meta.id === "portal-quick-links") {
      const totalPages = Math.max(1, Math.ceil(pinnedServices.length / PORTAL_PAGE_SIZE));
      const safePage = Math.max(1, Math.min(totalPages, portalPage));
      const pageItems = pinnedServices.slice(
        (safePage - 1) * PORTAL_PAGE_SIZE,
        safePage * PORTAL_PAGE_SIZE
      );

      return (
        <section
          key={meta.id}
          aria-label="常用服务"
          className={cn(
            "flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card/70 lg:h-[316px]",
            editMode && "border-primary/45 ring-1 ring-primary/20"
          )}
        >
          {editBar}
          <div className="flex min-h-0 flex-1 flex-col justify-between p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
                  常用服务
                </h2>
                <Badge variant="info" className="px-1.5 py-0 font-mono text-[10.5px] tabular-nums">
                  {pinnedServices.length}
                </Badge>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  busy={portalRefreshing}
                  onClick={() => void loadPortal(true)}
                  aria-label="刷新服务探测状态"
                  title="重新探测在线状态"
                >
                  <ArrowClockwiseIcon size={13} />
                </Button>
                <Button type="button" variant="outline" size="xs" onClick={() => navigate("homepage")}>
                  管理服务
                </Button>
              </div>
            </div>

            <div className="my-2.5 min-h-0 flex-1 overflow-hidden">
              {portalLoading && !portalData ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <Skeleton key={i} className="h-[52px] w-full rounded-xl" />
                  ))}
                </div>
              ) : pageItems.length === 0 ? (
                <EmptyBlock
                  className="py-6"
                  title="暂无首页常用服务"
                  description="前往「服务门户」添加或从 OpenLucky 一键导入服务入口"
                  action={
                    <Button type="button" variant="outline" size="xs" onClick={() => navigate("homepage")}>
                      前往管理
                    </Button>
                  }
                />
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {pageItems.map((svc) => {
                    const href = safeUrl(svc.href);
                    const iconUrl = svc.icon ? safeUrl(svc.icon) : "#";
                    const host = normalizeHost(svc.href);
                    const gw = host ? gwByDomain.get(host) : undefined;
                    const isGatewayProtected = Boolean(
                      gw && gw.authMode === "gateway" && gw.enabled
                    );
                    const st = portalStatuses[svc.id];
                    const dotTone =
                      !portalStatusLoaded && !st
                        ? "neutral"
                        : st?.online === true
                          ? "success"
                          : st?.online === false
                            ? "destructive"
                            : "neutral";
                    const stTitle =
                      st?.online === true
                        ? `在线${st.latencyMs ? ` · ${fmtLatency(st.latencyMs)}` : ""}`
                        : st?.online === false
                          ? "离线或不可达"
                          : "检测在线状态中…";

                    return (
                      <a
                        key={svc.id}
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${svc.name} · ${svc.href}${isGatewayProtected ? " · 面板登录代理保护" : ""}`}
                        className="group flex min-w-0 items-center gap-2.5 rounded-xl border border-border/65 bg-muted/35 px-2.5 py-2 transition-colors hover:border-border hover:bg-accent/60"
                      >
                        <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-info-soft text-xs font-bold text-info-soft-foreground">
                          {iconUrl !== "#" ? (
                            <img
                              src={iconUrl}
                              alt={svc.name}
                              className="size-5 rounded object-contain"
                              loading="lazy"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = "none";
                              }}
                            />
                          ) : (
                            <span>{(svc.name || "?").slice(0, 2)}</span>
                          )}
                          <span
                            title={stTitle}
                            className="absolute -right-0.5 -bottom-0.5 flex size-2.5 items-center justify-center rounded-full bg-card"
                          >
                            <Dot tone={dotTone} size="sm" />
                          </span>
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1">
                            <span className="truncate text-[12.5px] font-semibold text-foreground">
                              {svc.name}
                            </span>
                            {isGatewayProtected && (
                              <ShieldCheckIcon
                                size={12}
                                className="shrink-0 text-success"
                                aria-label="网关鉴权保护"
                              />
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-1.5 font-mono text-[10.5px] text-muted-foreground">
                            <span className="truncate">
                              {svc.description || extractHostLabel(svc.href)}
                            </span>
                            {st?.online === true && st.latencyMs != null && (
                              <span className="shrink-0 tabular-nums opacity-75">
                                {fmtLatency(st.latencyMs)}
                              </span>
                            )}
                          </div>
                        </div>
                      </a>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Classic Centered Dot Pagination (< ● • 1 / 2 >) */}
            <div className="flex items-center justify-center gap-2 pt-0.5 text-xs text-muted-foreground">
              {totalPages > 1 ? (
                <>
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPortalPage((p) => Math.max(1, p - 1))}
                    aria-label="上一页"
                    className="inline-flex size-6 items-center justify-center rounded-full border border-border/80 bg-muted/40 text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <CaretLeftIcon size={12} />
                  </button>
                  <div className="inline-flex items-center gap-1.5" role="tablist" aria-label="常用服务分页">
                    {Array.from({ length: totalPages }, (_, i) => {
                      const p = i + 1;
                      const active = p === safePage;
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setPortalPage(p)}
                          aria-label={`第 ${p} 页`}
                          className={cn(
                            "h-1.5 rounded-full transition-all duration-200",
                            active
                              ? "w-4 bg-info"
                              : "w-1.5 bg-muted-foreground/35 hover:bg-muted-foreground/60"
                          )}
                        />
                      );
                    })}
                  </div>
                  <span className="min-w-[34px] text-center font-mono text-[11px] tabular-nums">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPortalPage((p) => Math.min(totalPages, p + 1))}
                    aria-label="下一页"
                    className="inline-flex size-6 items-center justify-center rounded-full border border-border/80 bg-muted/40 text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <CaretRightIcon size={12} />
                  </button>
                </>
              ) : (
                <span className="font-mono text-[11px] tabular-nums">
                  共 {pinnedServices.length} 项服务
                </span>
              )}
            </div>
          </div>
        </section>
      );
    }

    // Top-Right Right: Luo Xiaohei Privacy Cover Carousel Quick Notes (Hover/Focus/Draft Reveal!)
    if (meta.id === "quick-notes") {
      const imgs = notesCoverConfig.images;

      return (
        <section
          key={meta.id}
          ref={notesCardRef}
          aria-label="快速随手记"
          onMouseEnter={() => setNotesHovered(true)}
          onMouseLeave={() => {
            setNotesHovered(false);
            setNotesDotsHovered(false);
          }}
          onFocusCapture={() => setNotesFocused(true)}
          onBlurCapture={(e) => {
            if (!notesCardRef.current?.contains(e.relatedTarget as Node | null)) {
              setNotesFocused(false);
            }
          }}
          onDragEnter={(e) => {
            if (!Array.from(e.dataTransfer?.types || []).includes("Files")) return;
            e.preventDefault();
            notesDragDepthRef.current += 1;
            setNotesDragOver(true);
          }}
          onDragOver={(e) => {
            if (!Array.from(e.dataTransfer?.types || []).includes("Files")) return;
            e.preventDefault();
            setNotesDragOver(true);
          }}
          onDragLeave={() => {
            notesDragDepthRef.current = Math.max(0, notesDragDepthRef.current - 1);
            if (notesDragDepthRef.current === 0) setNotesDragOver(false);
          }}
          onDrop={(e) => {
            notesDragDepthRef.current = 0;
            setNotesDragOver(false);
            if (e.dataTransfer?.files?.length) {
              e.preventDefault();
              void handleUploadNoteImages(e.dataTransfer.files);
            }
          }}
          className={cn(
            "relative flex h-[316px] flex-col overflow-hidden rounded-xl border border-border/80 bg-card",
            notesDragOver && "border-info ring-2 ring-info/30",
            editMode && "border-primary/45 ring-1 ring-primary/20"
          )}
        >
          {editBar}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {/* Layer 1: Full-Bleed Luo Xiaohei Privacy Cover Carousel */}
            <div
              className={cn(
                "absolute inset-0 z-10 transition-all duration-300 ease-out",
                isNotesRevealed
                  ? "pointer-events-none -translate-y-1.5 scale-105 opacity-0"
                  : "pointer-events-auto translate-y-0 scale-100 opacity-100"
              )}
            >
              <div className="absolute inset-0 overflow-hidden">
                {imgs.map((src, i) => (
                  <img
                    key={`${src}-${i}`}
                    src={src}
                    alt={`快速随手记 · 罗小黑插图 ${i + 1}`}
                    loading={i === 0 ? "eager" : "lazy"}
                    className={cn(
                      "pointer-events-none absolute inset-0 h-full w-full object-cover object-[center_22%] transition-all duration-700 ease-out dark:brightness-90 dark:saturate-95",
                      i === coverIndex ? "z-[1] scale-100 opacity-100" : "z-0 scale-105 opacity-0"
                    )}
                  />
                ))}
              </div>

              {/* Subtle bottom dark gradient scrim */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-28 bg-gradient-to-t from-neutral-950/60 via-neutral-950/15 to-transparent"
              />

              {/* Top-Right Slide Indicator Dots */}
              {imgs.length > 1 && (
                <div
                  onMouseEnter={() => setNotesDotsHovered(true)}
                  onMouseLeave={() => setNotesDotsHovered(false)}
                  className="absolute top-2.5 right-2.5 z-[3] inline-flex items-center gap-1.5 rounded-full border border-white/18 bg-neutral-950/60 px-2 py-1.5"
                >
                  {imgs.map((_, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setCoverIndex(i);
                      }}
                      aria-label={`切换到第 ${i + 1} 张罗小黑插图`}
                      className={cn(
                        "h-1.5 rounded-full transition-all duration-200",
                        i === coverIndex
                          ? "w-4 bg-white/95"
                          : "w-1.5 bg-white/45 hover:bg-white/80"
                      )}
                    />
                  ))}
                </div>
              )}

              {/* Floating Bottom Cover Bar */}
              <div className="absolute inset-x-2.5 bottom-2.5 z-[3] flex items-center justify-between gap-2 rounded-xl border border-white/18 bg-neutral-950/78 px-3 py-2 text-neutral-50">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Dot tone="success" size="sm" />
                  <span className="truncate text-[12.5px] font-semibold">快速随手记</span>
                  <span className="rounded-full border border-white/20 bg-white/15 px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold tabular-nums">
                    {notesCount}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="text-[10.5px] text-neutral-200/75">悬停记录</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate("notes");
                    }}
                    className="inline-flex items-center gap-0.5 rounded-full border border-white/22 bg-white/15 px-2 py-0.5 text-[10.5px] font-semibold text-neutral-50 transition-colors hover:bg-white/25"
                  >
                    全部
                    <ArrowUpRightIcon size={10} />
                  </button>
                </div>
              </div>
            </div>

            {/* Layer 2: Smoothly Revealed Quick Composer */}
            <div
              className={cn(
                "absolute inset-0 z-20 flex flex-col justify-between gap-2.5 bg-card p-3.5 transition-all duration-300 ease-out",
                isNotesRevealed
                  ? "pointer-events-auto translate-y-0 scale-100 opacity-100"
                  : "pointer-events-none translate-y-2 scale-[0.985] opacity-0"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Dot tone="success" size="sm" />
                  <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
                    随手记一笔
                  </h2>
                  <Badge variant="secondary" className="px-1.5 py-0 font-mono text-[10px] tabular-nums">
                    {notesCount}
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => navigate("notes")}
                  className="h-6 px-1.5 text-xs text-muted-foreground"
                >
                  全部
                  <ArrowUpRightIcon size={11} />
                </Button>
              </div>

              <div className="flex min-h-0 flex-1 flex-col gap-2">
                <Textarea
                  ref={noteTextareaRef}
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      void handleSaveQuickNote();
                    }
                  }}
                  onPaste={(e) => {
                    const items = e.clipboardData?.items;
                    if (!items) return;
                    const imgFiles: File[] = [];
                    for (let i = 0; i < items.length; i++) {
                      const it = items[i];
                      if (it.kind === "file" && it.type.startsWith("image/")) {
                        const f = it.getAsFile();
                        if (f) imgFiles.push(f);
                      }
                    }
                    if (imgFiles.length > 0) {
                      e.preventDefault();
                      void handleUploadNoteImages(imgFiles);
                    }
                  }}
                  placeholder="记下灵感、备忘或 #标签…（支持 Ctrl+V 粘贴截图，Ctrl+Enter 发布）"
                  className="min-h-0 w-full flex-1 resize-none text-xs"
                />

                {noteImages.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {noteImages.map((img, i) => (
                      <div
                        key={`${img.url}-${i}`}
                        className="relative size-11 overflow-hidden rounded-md border border-border bg-muted"
                      >
                        <img src={safeUrl(img.url)} alt={img.name} className="size-full object-cover" />
                        <button
                          type="button"
                          onClick={() => setNoteImages((prev) => prev.filter((_, idx2) => idx2 !== i))}
                          aria-label="移除图片"
                          className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-background/90 text-foreground hover:bg-destructive hover:text-destructive-foreground"
                        >
                          <XIcon size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <input
                    data-raw-control
                    ref={noteFileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) {
                        void handleUploadNoteImages(e.target.files);
                        e.target.value = "";
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    busy={noteUploading}
                    onClick={() => noteFileInputRef.current?.click()}
                  >
                    <ImageIcon size={13} />
                    图片
                  </Button>
                  {noteImages.length > 0 && (
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {noteImages.length} 张
                    </span>
                  )}
                </div>

                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  busy={noteSaving}
                  disabled={noteUploading || (!noteBody.trim() && noteImages.length === 0)}
                  onClick={() => void handleSaveQuickNote()}
                >
                  <PaperPlaneRightIcon size={13} />
                  发布
                </Button>
              </div>
            </div>
          </div>
        </section>
      );
    }

    return null;
  };

  // ============================================================================
  // Render Right-Bottom PVE Live Grid (3x2 Circular Meter Cards)
  // ============================================================================

  const renderPveLiveCard = () => {
    if (!pveWidget) return null;

    const stoppedCount = allVms.length - pveRunningCount;
    const filteredVms =
      pveFilter === "running"
        ? allVms.filter((v) => v.status === "running")
        : pveFilter === "stopped"
          ? allVms.filter((v) => v.status !== "running")
          : allVms;

    const totalPages = Math.max(1, Math.ceil(filteredVms.length / PVE_PAGE_SIZE));
    const safePage = Math.max(1, Math.min(totalPages, pvePage));
    const pageVms = filteredVms.slice((safePage - 1) * PVE_PAGE_SIZE, safePage * PVE_PAGE_SIZE);

    return (
      <section
        aria-label="PVE 虚拟机与容器"
        className={cn(
          "@container flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card/70",
          editMode && "border-primary/45 ring-1 ring-primary/20"
        )}
      >
        {editMode && (
          <BentoEditToolbar
            widget={pveWidget}
            slotId="full-bottom"
            size={getWidgetSize(pveWidget)}
            rowSpan={getWidgetRowSpan(pveWidget.id)}
            canMoveUp={false}
            canMoveDown={false}
            onChangeSize={(sz) => handleSetWidgetSize(pveWidget.id, sz)}
            onToggleRowSpan={() => handleToggleRowSpan(pveWidget.id)}
            onChangeSlot={(nextSlot) => handleSwitchWidgetSlot(pveWidget.id, nextSlot)}
            onMoveUp={() => {}}
            onMoveDown={() => {}}
            onHide={() => handleSetWidgetVisible(pveWidget.id, false)}
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
              PVE 虚拟机与容器
            </h2>
            <Badge variant="success" className="px-1.5 py-0 font-mono text-[10.5px] tabular-nums">
              运行中 {pveRunningCount} / {allVms.length}
            </Badge>
            <SegmentedControl
              value={pveFilter}
              onValueChange={(val: unknown) => {
                if (val === "all" || val === "running" || val === "stopped") {
                  setPveFilter(val);
                  setPvePage(1);
                }
              }}
              size="xs"
            >
              <SegmentedControlItem value="all">全部 ({allVms.length})</SegmentedControlItem>
              <SegmentedControlItem value="running">运行中 ({pveRunningCount})</SegmentedControlItem>
              <SegmentedControlItem value="stopped">已关机 ({stoppedCount})</SegmentedControlItem>
            </SegmentedControl>
          </div>

          <div className="flex items-center gap-1.5">
            {totalPages > 1 && (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  disabled={safePage <= 1}
                  onClick={() => setPvePage((p) => Math.max(1, p - 1))}
                  aria-label="上一页"
                >
                  <CaretLeftIcon size={12} />
                </Button>
                <span className="min-w-[34px] text-center font-mono text-[11px] text-muted-foreground tabular-nums">
                  {safePage} / {totalPages}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setPvePage((p) => Math.min(totalPages, p + 1))}
                  aria-label="下一页"
                >
                  <CaretRightIcon size={12} />
                </Button>
              </div>
            )}
            <Button type="button" variant="outline" size="xs" onClick={() => navigate("pve")}>
              全部控制
              <CaretRightIcon size={11} />
            </Button>
          </div>
        </div>

        <div className="p-3">
          {pveLoading && !pveData ? (
            <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2 @[740px]:grid-cols-3">
              {Array.from({ length: 3 }).map((_, idx) => (
                <Skeleton key={idx} className="h-[192px] w-full rounded-xl" />
              ))}
            </div>
          ) : pageVms.length === 0 ? (
            <EmptyBlock
              className="py-8"
              title={pveData?.configured === false ? "尚未配置 PVE 宿主机" : "暂无匹配的虚拟机或容器"}
              description="前往「PVE 虚拟化」添加宿主机连接或切换上方状态筛选条件。"
              action={
                <Button type="button" variant="outline" size="xs" onClick={() => navigate("pve")}>
                  前往 PVE 管理
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2 @[740px]:grid-cols-3">
              {pageVms.map((vm) => {
                const m = extractVmMetrics(vm);
                const isLxc = String(vm.type || "").toLowerCase() === "lxc";
                const ip =
                  (Array.isArray(vm.ips) && vm.ips.length > 0 ? vm.ips[0] : "") ||
                  vm.ipHint ||
                  vm.ip ||
                  "—";
                const uptimeSec = vm.uptimeSec ?? vm.uptime ?? 0;

                return (
                  <article
                    key={`${vm.hostId || ""}-${vm.node || ""}-${vm.vmid}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => openPveVm(vm, "detail")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openPveVm(vm, "detail");
                      }
                    }}
                    className="group flex cursor-pointer flex-col justify-between gap-2.5 rounded-xl border border-border/65 bg-muted/25 p-3 text-left transition-colors hover:border-border hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2">
                        <Badge
                          variant={isLxc ? "info" : "secondary"}
                          className="mt-0.5 shrink-0 px-1.5 py-0 font-mono text-[10px]"
                        >
                          {isLxc ? "LXC" : "VM"}
                        </Badge>
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-semibold text-foreground">
                            {vm.name || `VM ${vm.vmid}`}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
                            <span>#{vm.vmid}</span>
                            <span>·</span>
                            <span className="truncate">{vm.node || vm.hostName || "pve"}</span>
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {vm.protected && (
                          <Badge variant="outline" className="px-1 py-0 text-[10px]">
                            保护
                          </Badge>
                        )}
                        <Dot
                          tone={m.running ? "success" : "neutral"}
                          size="default"
                          title={m.running ? "运行中" : "已关机"}
                        />
                      </div>
                    </div>

                    {/* Gelatin CircularMeter Full Rings (CPU / Mem / Disk) */}
                    <div className="grid grid-cols-3 gap-1 py-0.5">
                      <ArcGauge
                        label="CPU"
                        value={m.cpuPct ?? 0}
                        sublabel={m.cpuSub}
                        unknown={!m.running || m.cpuPct === null}
                      />
                      <ArcGauge
                        label="内存"
                        value={m.memPct ?? 0}
                        sublabel={m.memSub}
                        tone={
                          !m.running || m.memPct === null
                            ? "muted"
                            : m.memPct >= 80
                              ? "warning"
                              : "info"
                        }
                        unknown={!m.running || m.memPct === null}
                      />
                      <ArcGauge
                        label="磁盘"
                        value={m.diskPct ?? 0}
                        sublabel={m.diskSub}
                        tone={
                          m.diskPct === null
                            ? "muted"
                            : m.diskPct >= 85
                              ? "destructive"
                              : "success"
                        }
                        unknown={m.diskPct === null}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                      <div className="min-w-0 truncate font-mono text-[10.5px] text-muted-foreground tabular-nums">
                        <span>{ip}</span>
                        <span className="mx-1">·</span>
                        <span>{m.running ? fmtDuration(uptimeSec) : "已关机"}</span>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          openPveVm(vm, "console");
                        }}
                      >
                        <TerminalWindowIcon size={12} />
                        {isLxc ? "Shell" : "VNC"}
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>
    );
  };

  // ============================================================================
  // Render Dynamic Plugin Slot
  // ============================================================================

  const renderDynamicSlot = (slotId: HomeSlotId) => {
    const widgets = dynamicSlots[slotId];
    if (widgets.length === 0 && !editMode) return null;
    const slotMeta = HOME_SLOTS.find((s) => s.id === slotId)!;

    if (widgets.length === 0) {
      return (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 px-3 py-3 text-center text-[11px] text-muted-foreground">
          {slotMeta.label} · 暂无扩展插件卡片
        </div>
      );
    }

    return (
      <div
        className={cn(
          "grid grid-cols-1 gap-3",
          slotId !== "main-left" && "lg:grid-cols-12 lg:grid-flow-row-dense"
        )}
      >
        {widgets.map((widget, idx) => {
          const manifest = widget.manifest!;
          const size = getWidgetSize(widget);
          const rowSpan = getWidgetRowSpan(widget.id);
          const st: DynamicWidgetState = dynamicStates[manifest.id] || {
            loading: true,
            data: null,
            error: "",
          };
          const clickTarget = manifest.targetView || (manifest as any).clickTargetView;

          return (
            <article
              key={widget.id}
              className={cn(
                "@container flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card/70",
                slotId !== "main-left" && SIZE_COL_CLASS[size],
                slotId !== "main-left" && rowSpan === 2 && "lg:row-span-2",
                editMode && "border-primary/45 ring-1 ring-primary/20"
              )}
            >
              {editMode && (
                <BentoEditToolbar
                  widget={widget}
                  slotId={slotId}
                  size={size}
                  rowSpan={rowSpan}
                  allowSlotSwitch
                  allowSizeSwitch={slotId !== "main-left"}
                  canMoveUp={idx > 0}
                  canMoveDown={idx < widgets.length - 1}
                  onChangeSize={(sz) => handleSetWidgetSize(widget.id, sz)}
                  onToggleRowSpan={() => handleToggleRowSpan(widget.id)}
                  onChangeSlot={(nextSlot) => handleSwitchWidgetSlot(widget.id, nextSlot)}
                  onMoveUp={() =>
                    handleReorderIdsInSlot(
                      slotId,
                      widgets.map((w) => w.id),
                      widget.id,
                      -1
                    )
                  }
                  onMoveDown={() =>
                    handleReorderIdsInSlot(
                      slotId,
                      widgets.map((w) => w.id),
                      widget.id,
                      1
                    )
                  }
                  onHide={() => handleSetWidgetVisible(widget.id, false)}
                />
              )}
              <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[13.5px] font-semibold tracking-tight text-foreground">
                    <PuzzlePieceIcon size={14} className="shrink-0 text-muted-foreground" />
                    <span className="truncate">{widget.title}</span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {manifest.pluginId}
                    </Badge>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    busy={st.loading}
                    onClick={() => void fetchSingleDynamicWidget(manifest)}
                    aria-label="刷新插件卡片"
                  >
                    <ArrowClockwiseIcon size={13} />
                  </Button>
                  {clickTarget ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => navigate(clickTarget)}
                    >
                      查看
                      <ArrowRightIcon size={12} />
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="flex-1 p-3.5">
                <DynamicTemplateCardBody
                  widget={manifest}
                  state={st}
                  onRetry={() => void fetchSingleDynamicWidget(manifest)}
                  onNavigate={(v) => navigate(v)}
                  onRunTool={(pid, tn, args) => void handleRunPluginTool(pid, tn, args)}
                  runningToolKey={runningToolKey}
                />
              </div>
            </article>
          );
        })}
      </div>
    );
  };

  // ============================================================================
  // Visible Count & Page Render
  // ============================================================================

  const hiddenCount = useMemo(
    () => catalogWidgets.filter((w) => hiddenSet.has(w.id)).length,
    [catalogWidgets, hiddenSet]
  );

  const totalVisibleCards =
    leftCoreWidgets.length +
    topRightWidgets.length +
    (pveWidget ? 1 : 0) +
    HOME_SLOTS.reduce((acc, s) => acc + dynamicSlots[s.id].length, 0);

  const hasLeftColumn = leftCoreWidgets.length > 0 || dynamicSlots["main-left"].length > 0 || editMode;
  const hasRightColumn =
    topRightWidgets.length > 0 ||
    Boolean(pveWidget) ||
    dynamicSlots["main-right"].length > 0 ||
    editMode;

  return (
    <PageFrame className="space-y-3 px-4 py-3 md:px-5 md:py-3.5">
      {/* Slim Action Strip (No bloated duplicate page title) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {editMode ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <SlidersHorizontalIcon size={14} />
              首页布局编辑模式
              {layoutSaving ? (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Spinner size="sm" />
                  保存中…
                </span>
              ) : (
                <Badge variant="secondary" className="text-[10px]">
                  自动保存
                </Badge>
              )}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {editMode ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setManageSheetOpen(true)}
              >
                <EyeIcon size={13} />
                选择展示卡片
                {hiddenCount > 0 && (
                  <Badge variant="secondary" className="ml-0.5 px-1 py-0 font-mono text-[10px] tabular-nums">
                    {hiddenCount}
                  </Badge>
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                busy={resettingLayout}
                onClick={() => void handleResetLayout()}
              >
                <ArrowCounterClockwiseIcon size={13} />
                恢复默认
              </Button>
              <Button
                type="button"
                variant="default"
                size="xs"
                onClick={() => {
                  flushPendingLayoutSave();
                  setEditMode(false);
                }}
              >
                <CheckIcon size={13} />
                完成编辑
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                busy={refreshingAll}
                onClick={handleRefreshAll}
                title="刷新首页全部数据"
              >
                <ArrowClockwiseIcon size={13} />
                刷新
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => navigate("plugins")}
                title="前往插件配置中心"
              >
                <PuzzlePieceIcon size={13} />
                插件中心
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setEditMode(true)}
              >
                <LayoutIcon size={13} />
                编辑首页
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Slot 1: Dynamic hero-kpi (hidden unless custom widgets exist or editMode) */}
      {renderDynamicSlot("hero-kpi")}

      {/* Empty Fallback when all cards hidden */}
      {totalVisibleCards === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-muted/20">
          <EmptyBlock
            title="当前没有显示任何首页卡片"
            description="你可以打开「选择展示卡片」重新开启所需模块，或一键恢复默认布局。"
            action={
              <div className="flex items-center gap-2">
                <Button type="button" variant="default" size="sm" onClick={handleShowAllWidgets}>
                  显示全部卡片
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  busy={resettingLayout}
                  onClick={() => void handleResetLayout()}
                >
                  恢复默认布局
                </Button>
              </div>
            }
          />
        </div>
      )}

      {/* Main Approved Scheme B v2 Bento Grid: 320px Left Col + Fluid Right Col */}
      {(hasLeftColumn || hasRightColumn) && totalVisibleCards > 0 && (
        <div
          className={cn(
            "grid grid-cols-1 items-start gap-3",
            hasLeftColumn && hasRightColumn && "xl:grid-cols-[320px_minmax(0,1fr)]"
          )}
        >
          {/* LEFT COLUMN (320px): 3 Independent Natural-Height Cards + main-left plugin slot */}
          {hasLeftColumn && (
            <div className="flex min-w-0 flex-col gap-3">
              {leftCoreWidgets.map((w, idx) => renderLeftCoreCard(w, idx, leftCoreWidgets))}
              {renderDynamicSlot("main-left")}
            </div>
          )}

          {/* RIGHT COLUMN: Top Row (Services + Luo Xiaohei Cover Quick Notes) + main-right plugins + PVE Ring Grid */}
          {hasRightColumn && (
            <div className="flex min-w-0 flex-col gap-3">
              {topRightWidgets.length > 0 && (
                <div
                  className={cn(
                    "grid grid-cols-1 gap-3",
                    topRightWidgets.length === 2 &&
                      (topRightWidgets[0].id === "portal-quick-links"
                        ? "lg:grid-cols-[minmax(0,1fr)_312px]"
                        : "lg:grid-cols-[312px_minmax(0,1fr)]")
                  )}
                >
                  {topRightWidgets.map((w, idx) => renderTopRightCard(w, idx, topRightWidgets))}
                </div>
              )}

              {renderDynamicSlot("main-right")}
              {renderPveLiveCard()}
            </div>
          )}
        </div>
      )}

      {/* Slot 4: Dynamic full-bottom */}
      {renderDynamicSlot("full-bottom")}

      {/* Manage Hidden / Visible Cards Sheet */}
      <Sheet open={manageSheetOpen} onOpenChange={setManageSheetOpen}>
        <SheetContent className="flex w-full max-w-md flex-col">
          <SheetHeader>
            <SheetTitle>选择展示卡片</SheetTitle>
            <SheetDescription>
              开启或隐藏首页卡片；已停用插件的卡片会自动从列表移除。
            </SheetDescription>
          </SheetHeader>

          <Separator className="my-2.5" />

          <ScrollArea className="flex-1 pr-2">
            <div className="divide-y divide-border">
              {catalogWidgets.map((w) => {
                const isVisible = !hiddenSet.has(w.id);
                const curSlot = getWidgetCurrentSlot(w);
                const slotLabel =
                  HOME_SLOTS.find((s) => s.id === curSlot)?.shortLabel || curSlot;

                return (
                  <div
                    key={w.id}
                    className={cn(
                      "flex items-center justify-between gap-3 py-2.5 transition-opacity",
                      !isVisible && "opacity-65"
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {w.title}
                        </span>
                        <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                          {w.pluginLabel}
                        </Badge>
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                        <span>区域：{slotLabel}</span>
                        {w.description ? (
                          <>
                            <span>·</span>
                            <span className="truncate">{w.description}</span>
                          </>
                        ) : null}
                      </div>
                    </div>

                    <Switch
                      checked={isVisible}
                      onCheckedChange={(checked) => handleSetWidgetVisible(w.id, Boolean(checked))}
                      aria-label={`切换显示 ${w.title}`}
                    />
                  </div>
                );
              })}
            </div>
          </ScrollArea>

          <Separator className="my-2.5" />

          <SheetFooter className="flex flex-row items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={hiddenCount === 0}
              onClick={handleShowAllWidgets}
            >
              全部显示
            </Button>
            <Button type="button" variant="default" size="sm" onClick={() => setManageSheetOpen(false)}>
              完成
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </PageFrame>
  );
}
