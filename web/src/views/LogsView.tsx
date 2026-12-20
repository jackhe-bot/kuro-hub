import React, { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { copyText, fmtDate, fmtLatency, fmtRelative } from "@/lib/format";
import {
  ConfirmDialog,
  EmptyBlock,
  KpiCard,
  KpiStrip,
  LoadingGrid,
  PageFrame,
  PageHeader,
  SectionCard,
  StatusPill,
  ToolbarBar,
} from "@/components/page-kit";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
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
  Input,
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
} from "@/components/ui";
import {
  ArrowsClockwiseIcon,
  BroomIcon,
  CaretLeftIcon,
  CaretRightIcon,
  ClipboardTextIcon,
  CopyIcon,
  CpuIcon,
  EyeIcon,
  MagnifyingGlassIcon,
  PushPinIcon,
  PushPinSlashIcon,
  ScissorsIcon,
  ShieldWarningIcon,
  TrashIcon,
  WrenchIcon,
  XIcon,
} from "@phosphor-icons/react";

// ============================================================================
// Types matching server/routes/logs.mjs, server/lib/log-center.mjs, server/db.mjs
// ============================================================================

type TimeWindowValue = "6" | "24" | "72" | "168" | "all";
type LogsTabId = "security" | "tasks" | "tools" | "audits";

interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
}

interface LogsOverviewResponse {
  hours: number;
  security: {
    total: number;
    errorCount: number;
    attackCount: number;
    proxyErrorCount: number;
    gatewayErrorCount: number;
    permanentCount: number;
  };
  tasks: {
    total: number;
    errorCount: number;
    runningCount: number;
    okCount: number;
    byModule: Record<string, number>;
  };
  tools: {
    total: number;
    errorCount: number;
    rawErrorCount: number;
    deniedCount: number;
    pendingCount: number;
    mcpCount: number;
    vaultCount: number;
  };
  audits: {
    total: number;
    errorCount: number;
  };
}

interface SecurityEventItem {
  id: string;
  dedupeKey: string;
  createdAt: string;
  category: string;
  source: string;
  severity: "danger" | "warn" | "info" | string;
  host: string;
  listener: string;
  method: string;
  path: string;
  statusCode: number;
  clientIp: string;
  durationMs: number;
  title: string;
  detail: string;
  retentionTier: "permanent" | "standard";
  pinned: boolean;
}

interface TopHostSummary {
  host: string;
  count: number;
  attackCount: number;
}

interface SecuritySummary {
  total: number;
  filteredTotal: number;
  attackCount: number;
  proxyErrorCount: number;
  authFailCount: number;
  infraLimitCount: number;
  permanentCount: number;
  permanentAttackTotal: number;
  topHosts: TopHostSummary[];
  statusCodes: Array<{ statusCode: number; count: number }>;
}

interface AuditLogItem {
  id: number | string;
  createdAt: string;
  actor: string;
  module: string;
  action: string;
  target: string;
  detail: string;
  status: string;
}

interface UnifiedLogsResponse {
  pagination: PaginationMeta;
  hours: number;
  retentionDays: number;
  summary: SecuritySummary;
  items: SecurityEventItem[];
  audits: AuditLogItem[];
}

interface AggregatedLogEntry {
  id: string;
  timestamp: string;
  tab: string;
  module: string;
  moduleLabel: string;
  source: string;
  level: "info" | "warn" | "error" | string;
  status: string;
  title: string;
  summary: string;
  target: string;
  actor: string;
  durationMs: number;
  detail: string;
  meta: Record<string, unknown>;
}

interface TaskLogsResponse {
  hours: number;
  pagination: PaginationMeta;
  summary: {
    total: number;
    filteredTotal: number;
    okCount: number;
    errorCount: number;
    runningCount: number;
    byModule: Record<string, number>;
  };
  items: AggregatedLogEntry[];
}

interface ToolLogsResponse {
  hours: number;
  pagination: PaginationMeta;
  summary: {
    total: number;
    filteredTotal: number;
    mcpCount: number;
    vaultCount: number;
    okCount: number;
    deniedCount: number;
    errorCount: number;
    pendingCount: number;
  };
  items: AggregatedLogEntry[];
}

interface ClearPreviewResponse {
  ids: string[];
  count: number;
  skipped: number;
  total: number;
  truncated: boolean;
}

interface PruneResponse {
  ok: boolean;
  prunedEvents: number;
  prunedAudits: number;
  retentionDays: number;
  permanentKept: number;
}

type DetailSheetItem =
  | { kind: "security"; item: SecurityEventItem }
  | { kind: "entry"; item: AggregatedLogEntry };

const PAGE_LIMIT = 50;

const TIME_WINDOWS: Array<{ value: TimeWindowValue; label: string }> = [
  { value: "6", label: "6h" },
  { value: "24", label: "24h" },
  { value: "72", label: "72h" },
  { value: "168", label: "7天" },
  { value: "all", label: "全部" },
];

const SECURITY_CATEGORIES: Array<{ value: string; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "attack", label: "WAF 攻击拦截" },
  { value: "proxy_error", label: "反代访问异常" },
  { value: "auth_system", label: "鉴权 / 证书 / 系统" },
  { value: "infra_limit", label: "节点离线 / 配额超限" },
  { value: "auth_fail", label: "登录失败" },
  { value: "cert", label: "证书告警" },
  { value: "vps_offline", label: "VPS 离线" },
  { value: "sub_limit", label: "订阅配额" },
  { value: "system", label: "系统事件" },
];

const TASK_MODULES: Array<{ value: string; label: string }> = [
  { value: "all", label: "全部模块" },
  { value: "schedule", label: "定时任务" },
  { value: "cli_updater", label: "CLI 升级" },
  { value: "proactive", label: "主动管家" },
  { value: "backup", label: "备份快照" },
  { value: "system", label: "系统运维" },
];

function getCategoryLabel(cat?: string): string {
  switch (cat) {
    case "attack":
      return "攻击拦截";
    case "proxy_error":
      return "反代异常";
    case "auth_fail":
      return "登录失败";
    case "vps_offline":
      return "节点离线";
    case "sub_limit":
      return "订阅超限";
    case "cert":
      return "证书告警";
    case "system":
      return "系统事件";
    default:
      return cat || "事件";
  }
}

function getSeverityMeta(sev?: string): {
  status: "destructive" | "warning" | "info" | "secondary";
  label: string;
} {
  switch (sev) {
    case "danger":
      return { status: "destructive", label: "高危" };
    case "warn":
      return { status: "warning", label: "警告" };
    case "info":
      return { status: "info", label: "信息" };
    default:
      return { status: "secondary", label: sev || "未知" };
  }
}

function getExecutionStatusMeta(status?: string): {
  tone: "success" | "destructive" | "warning" | "info" | "secondary";
  label: string;
} {
  const s = String(status || "ok").toLowerCase();
  if (s === "ok" || s === "success" || s === "completed") {
    return { tone: "success", label: "成功" };
  }
  if (s === "error" || s === "failed") {
    return { tone: "destructive", label: "失败" };
  }
  if (s === "denied" || s === "forbidden") {
    return { tone: "warning", label: "已拒绝" };
  }
  if (s === "running") {
    return { tone: "info", label: "运行中" };
  }
  if (s === "pending") {
    return { tone: "warning", label: "待处理" };
  }
  return { tone: "secondary", label: status || "未知" };
}

function PaginationBar({
  pagination,
  loading,
  onPageChange,
}: {
  pagination: PaginationMeta;
  loading: boolean;
  onPageChange: (nextPage: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(pagination.total / Math.max(1, pagination.limit)));
  const currentPage = Math.min(totalPages, Math.max(1, pagination.page));
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <div className="tabular-nums">
        共 <span className="font-medium text-foreground">{pagination.total}</span> 条记录 · 第{" "}
        <span className="font-medium text-foreground">{currentPage}</span> / {totalPages} 页
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          variant="outline"
          size="xs"
          disabled={loading || currentPage <= 1}
          onClick={() => onPageChange(currentPage - 1)}
        >
          <CaretLeftIcon size={13} />
          上一页
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={loading || currentPage >= totalPages}
          onClick={() => onPageChange(currentPage + 1)}
        >
          下一页
          <CaretRightIcon size={13} />
        </Button>
      </div>
    </div>
  );
}

export function LogsView() {
  const { pushToast } = useApp();

  // Global controls
  const [hours, setHours] = useState<TimeWindowValue>("24");
  const [activeTab, setActiveTab] = useState<LogsTabId>("security");
  const [forceRefreshing, setForceRefreshing] = useState(false);

  // Overview KPI state
  const [overview, setOverview] = useState<LogsOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [retentionDays, setRetentionDays] = useState<number>(30);

  // Tab 1: Security Events
  const [secCategory, setSecCategory] = useState("all");
  const [secSeverity, setSecSeverity] = useState("all");
  const [secRetention, setSecRetention] = useState("all");
  const [secHost, setSecHost] = useState("");
  const [secSearchInput, setSecSearchInput] = useState("");
  const [secSearch, setSecSearch] = useState("");
  const [secPage, setSecPage] = useState(1);
  const [secItems, setSecItems] = useState<SecurityEventItem[]>([]);
  const [secSummary, setSecSummary] = useState<SecuritySummary | null>(null);
  const [secPagination, setSecPagination] = useState<PaginationMeta>({
    page: 1,
    limit: PAGE_LIMIT,
    total: 0,
  });
  const [loadingSec, setLoadingSec] = useState(true);
  const [pinningIds, setPinningIds] = useState<Record<string, boolean>>({});

  // Tab 2: Task Logs
  const [taskModule, setTaskModule] = useState("all");
  const [taskStatus, setTaskStatus] = useState("all");
  const [taskSearchInput, setTaskSearchInput] = useState("");
  const [taskSearch, setTaskSearch] = useState("");
  const [taskPage, setTaskPage] = useState(1);
  const [taskItems, setTaskItems] = useState<AggregatedLogEntry[]>([]);
  const [taskSummary, setTaskSummary] = useState<TaskLogsResponse["summary"] | null>(null);
  const [taskPagination, setTaskPagination] = useState<PaginationMeta>({
    page: 1,
    limit: PAGE_LIMIT,
    total: 0,
  });
  const [loadingTasks, setLoadingTasks] = useState(false);

  // Tab 3: Tool & Vault Logs
  const [toolSource, setToolSource] = useState("all");
  const [toolStatus, setToolStatus] = useState("all");
  const [toolSearchInput, setToolSearchInput] = useState("");
  const [toolSearch, setToolSearch] = useState("");
  const [toolPage, setToolPage] = useState(1);
  const [toolItems, setToolItems] = useState<AggregatedLogEntry[]>([]);
  const [toolSummary, setToolSummary] = useState<ToolLogsResponse["summary"] | null>(null);
  const [toolPagination, setToolPagination] = useState<PaginationMeta>({
    page: 1,
    limit: PAGE_LIMIT,
    total: 0,
  });
  const [loadingTools, setLoadingTools] = useState(false);

  // Tab 4: Audits (from unified?includeAudits=1)
  const [auditSearchInput, setAuditSearchInput] = useState("");
  const [auditSearch, setAuditSearch] = useState("");
  const [auditPage, setAuditPage] = useState(1);
  const [auditItems, setAuditItems] = useState<AuditLogItem[]>([]);
  const [auditPagination, setAuditPagination] = useState<PaginationMeta>({
    page: 1,
    limit: PAGE_LIMIT,
    total: 0,
  });
  const [loadingAudits, setLoadingAudits] = useState(false);

  // Detail Sheet
  const [detailTarget, setDetailTarget] = useState<DetailSheetItem | null>(null);

  // 2-step Clear by Filter Dialog
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [clearPreviewLoading, setClearPreviewLoading] = useState(false);
  const [clearPreview, setClearPreview] = useState<ClearPreviewResponse | null>(null);
  const [clearError, setClearError] = useState("");
  const [clearing, setClearing] = useState(false);

  // Prune ConfirmDialog
  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruning, setPruning] = useState(false);

  // Debounce search inputs
  useEffect(() => {
    const t = window.setTimeout(() => {
      setSecSearch(secSearchInput.trim());
      setSecPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [secSearchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setTaskSearch(taskSearchInput.trim());
      setTaskPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [taskSearchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setToolSearch(toolSearchInput.trim());
      setToolPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [toolSearchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setAuditSearch(auditSearchInput.trim());
      setAuditPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [auditSearchInput]);

  // ============================================================================
  // Fetchers
  // ============================================================================

  const fetchOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const qs = new URLSearchParams({ hours });
      const res = await apiGet<LogsOverviewResponse>(`/api/logs/overview?${qs.toString()}`);
      setOverview(res);
    } catch (err: any) {
      pushToast(err?.message || "加载日志总览失败", "error");
    } finally {
      setLoadingOverview(false);
    }
  }, [hours, pushToast]);

  const fetchSecurity = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      setLoadingSec(true);
      try {
        const qs = new URLSearchParams({
          hours,
          category: secCategory,
          severity: secSeverity,
          retention: secRetention,
          search: secSearch,
          page: String(secPage),
          limit: String(PAGE_LIMIT),
          includeAudits: "0",
        });
        if (secHost) qs.set("host", secHost);
        if (opts?.forceRefresh) qs.set("refresh", "1");
        const res = await apiGet<UnifiedLogsResponse>(`/api/logs/unified?${qs.toString()}`);
        setSecItems(Array.isArray(res?.items) ? res.items : []);
        setSecSummary(res?.summary || null);
        if (res?.retentionDays) setRetentionDays(res.retentionDays);
        setSecPagination(
          res?.pagination || {
            page: secPage,
            limit: PAGE_LIMIT,
            total: res?.summary?.filteredTotal ?? res?.items?.length ?? 0,
          }
        );
      } catch (err: any) {
        pushToast(err?.message || "加载安全与异常事件失败", "error");
      } finally {
        setLoadingSec(false);
      }
    },
    [hours, secCategory, secSeverity, secRetention, secHost, secSearch, secPage, pushToast]
  );

  const fetchTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      const qs = new URLSearchParams({
        hours,
        module: taskModule,
        status: taskStatus,
        search: taskSearch,
        page: String(taskPage),
        limit: String(PAGE_LIMIT),
      });
      const res = await apiGet<TaskLogsResponse>(`/api/logs/tasks?${qs.toString()}`);
      setTaskItems(Array.isArray(res?.items) ? res.items : []);
      setTaskSummary(res?.summary || null);
      setTaskPagination(
        res?.pagination || { page: taskPage, limit: PAGE_LIMIT, total: res?.items?.length ?? 0 }
      );
    } catch (err: any) {
      pushToast(err?.message || "加载任务执行日志失败", "error");
    } finally {
      setLoadingTasks(false);
    }
  }, [hours, taskModule, taskStatus, taskSearch, taskPage, pushToast]);

  const fetchTools = useCallback(async () => {
    setLoadingTools(true);
    try {
      const qs = new URLSearchParams({
        hours,
        source: toolSource,
        status: toolStatus,
        search: toolSearch,
        page: String(toolPage),
        limit: String(PAGE_LIMIT),
      });
      const res = await apiGet<ToolLogsResponse>(`/api/logs/tools?${qs.toString()}`);
      setToolItems(Array.isArray(res?.items) ? res.items : []);
      setToolSummary(res?.summary || null);
      setToolPagination(
        res?.pagination || { page: toolPage, limit: PAGE_LIMIT, total: res?.items?.length ?? 0 }
      );
    } catch (err: any) {
      pushToast(err?.message || "加载工具与凭据调用日志失败", "error");
    } finally {
      setLoadingTools(false);
    }
  }, [hours, toolSource, toolStatus, toolSearch, toolPage, pushToast]);

  const fetchAudits = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      setLoadingAudits(true);
      try {
        const qs = new URLSearchParams({
          hours,
          search: auditSearch,
          page: String(auditPage),
          limit: String(PAGE_LIMIT),
          includeAudits: "1",
        });
        if (opts?.forceRefresh) qs.set("refresh", "1");
        const res = await apiGet<UnifiedLogsResponse>(`/api/logs/unified?${qs.toString()}`);
        setAuditItems(Array.isArray(res?.audits) ? res.audits : []);
        if (res?.retentionDays) setRetentionDays(res.retentionDays);
        setAuditPagination(
          res?.pagination || { page: auditPage, limit: PAGE_LIMIT, total: res?.audits?.length ?? 0 }
        );
      } catch (err: any) {
        pushToast(err?.message || "加载操作审计失败", "error");
      } finally {
        setLoadingAudits(false);
      }
    },
    [hours, auditSearch, auditPage, pushToast]
  );

  // Trigger overview when time window changes
  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview]);

  // Trigger active tab fetcher when filters / page / tab change
  useEffect(() => {
    if (activeTab === "security") void fetchSecurity();
  }, [activeTab, fetchSecurity]);

  useEffect(() => {
    if (activeTab === "tasks") void fetchTasks();
  }, [activeTab, fetchTasks]);

  useEffect(() => {
    if (activeTab === "tools") void fetchTools();
  }, [activeTab, fetchTools]);

  useEffect(() => {
    if (activeTab === "audits") void fetchAudits();
  }, [activeTab, fetchAudits]);

  function handleWindowChange(next: TimeWindowValue) {
    setHours(next);
    setSecPage(1);
    setTaskPage(1);
    setToolPage(1);
    setAuditPage(1);
  }

  // Force Refresh (refresh=1 ingests latest external anomalies from WAF/OpenLucky)
  async function handleForceRefresh() {
    if (forceRefreshing) return;
    setForceRefreshing(true);
    try {
      if (activeTab === "security") {
        await fetchSecurity({ forceRefresh: true });
      } else if (activeTab === "audits") {
        await fetchAudits({ forceRefresh: true });
      } else {
        // Still trigger external anomaly ingestion on force refresh
        await apiGet(`/api/logs/unified?hours=${encodeURIComponent(hours)}&limit=1&refresh=1`).catch(
          () => {}
        );
        if (activeTab === "tasks") await fetchTasks();
        if (activeTab === "tools") await fetchTools();
      }
      await fetchOverview();
      pushToast("已完成外部异常抓取与日志刷新", "success");
    } finally {
      setForceRefreshing(false);
    }
  }

  // Pin / Unpin Security Event
  async function handleTogglePin(evt: SecurityEventItem) {
    if (pinningIds[evt.id]) return;
    const nextPinned = !evt.pinned;
    setPinningIds((prev) => ({ ...prev, [evt.id]: true }));
    try {
      const res = await apiPost<{ ok: boolean; event: SecurityEventItem }>(
        `/api/logs/${encodeURIComponent(evt.id)}/pin`,
        { pinned: nextPinned }
      );
      const updated = res?.event || { ...evt, pinned: nextPinned };
      setSecItems((prev) => prev.map((it) => (it.id === evt.id ? updated : it)));
      setDetailTarget((prev) =>
        prev && prev.kind === "security" && prev.item.id === evt.id
          ? { kind: "security", item: updated }
          : prev
      );
      pushToast(
        nextPinned ? "已置顶永久留存，修剪与清理将自动跳过该记录" : "已取消置顶",
        "success"
      );
      void fetchOverview();
    } catch (err: any) {
      pushToast(err?.message || "更新置顶状态失败", "error");
    } finally {
      setPinningIds((prev) => {
        const next = { ...prev };
        delete next[evt.id];
        return next;
      });
    }
  }

  // 2-step Clear by Filter (Preview -> Confirm)
  async function openClearByFilterDialog() {
    setClearDialogOpen(true);
    setClearPreview(null);
    setClearError("");
    setClearPreviewLoading(true);
    try {
      const res = await apiPost<ClearPreviewResponse>("/api/logs/clear-preview", {
        filters: {
          hours: hours === "all" ? 0 : Number(hours),
          category: secCategory,
          severity: secSeverity,
          retention: secRetention,
          host: secHost,
          search: secSearch,
        },
      });
      setClearPreview(res);
    } catch (err: any) {
      setClearError(err?.message || "预览可清理记录失败");
    } finally {
      setClearPreviewLoading(false);
    }
  }

  async function handleConfirmClear() {
    if (!clearPreview || clearPreview.ids.length === 0 || clearing) return;
    setClearing(true);
    setClearError("");
    try {
      const res = await apiPost<{ ok: boolean; cleared: number; skipped: number }>(
        "/api/logs/clear",
        { ids: clearPreview.ids }
      );
      pushToast(
        `已清理 ${res.cleared} 条普通异常${res.skipped > 0 ? `，自动保护跳过 ${res.skipped} 条` : ""}`,
        "success"
      );
      setClearDialogOpen(false);
      setClearPreview(null);
      await Promise.all([fetchOverview(), fetchSecurity()]);
    } catch (err: any) {
      setClearError(err?.message || "执行清理失败");
    } finally {
      setClearing(false);
    }
  }

  // Retention Prune (POST /api/logs/prune)
  async function handleConfirmPrune() {
    if (pruning) return;
    setPruning(true);
    try {
      const res = await apiPost<PruneResponse>("/api/logs/prune", {});
      pushToast(
        `修剪完成（保留期 ${res.retentionDays} 天）：清理过期异常 ${res.prunedEvents} 条、审计 ${res.prunedAudits} 条，保留永久/置顶 ${res.permanentKept} 条`,
        "success"
      );
      setPruneOpen(false);
      await Promise.all([
        fetchOverview(),
        activeTab === "security" ? fetchSecurity() : Promise.resolve(),
        activeTab === "audits" ? fetchAudits() : Promise.resolve(),
      ]);
    } catch (err: any) {
      pushToast(err?.message || "执行保留期修剪失败", "error");
    } finally {
      setPruning(false);
    }
  }

  async function handleCopyDetail(text: string) {
    const ok = await copyText(text);
    pushToast(ok ? "已复制日志详情到剪贴板" : "复制失败，请手动复制", ok ? "success" : "warning");
  }

  return (
    <PageFrame>
      <PageHeader
        title="日志与审计中心"
        description="统一检索安全拦截与反代异常、模块任务执行、MCP 与密钥库调用及平台操作审计。"
        badge={
          <Badge variant="outline" className="font-mono tabular-nums">
            标准保留 {retentionDays} 天
          </Badge>
        }
        actions={
          <>
            <SegmentedControl
              size="sm"
              value={hours}
              onValueChange={(v: any) => {
                if (v === "6" || v === "24" || v === "72" || v === "168" || v === "all") {
                  handleWindowChange(v);
                }
              }}
            >
              {TIME_WINDOWS.map((w) => (
                <SegmentedControlItem key={w.value} value={w.value}>
                  {w.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>

            <Button
              variant="outline"
              size="sm"
              busy={forceRefreshing}
              onClick={() => void handleForceRefresh()}
            >
              <ArrowsClockwiseIcon size={15} />
              强制刷新
            </Button>

            <Button variant="outline" size="sm" onClick={() => void openClearByFilterDialog()}>
              <BroomIcon size={15} />
              按筛选清理
            </Button>

            <Button variant="outline" size="sm" onClick={() => setPruneOpen(true)}>
              <ScissorsIcon size={15} />
              执行保留期修剪
            </Button>
          </>
        }
      />

      {/* KPI Strip from /api/logs/overview */}
      {loadingOverview && !overview ? (
        <LoadingGrid count={4} />
      ) : (
        <KpiStrip columns={4}>
          <KpiCard
            label="安全与异常事件"
            value={overview?.security.total ?? 0}
            hint={`高危/异常 ${overview?.security.errorCount ?? 0} · 永久留存 ${overview?.security.permanentCount ?? 0}`}
            tone={(overview?.security.errorCount ?? 0) > 0 ? "destructive" : "default"}
            icon={<ShieldWarningIcon size={18} />}
            onClick={() => setActiveTab("security")}
          />
          <KpiCard
            label="任务执行日志"
            value={overview?.tasks.total ?? 0}
            hint={`失败 ${overview?.tasks.errorCount ?? 0} · 运行中 ${overview?.tasks.runningCount ?? 0}`}
            tone={(overview?.tasks.errorCount ?? 0) > 0 ? "warning" : "success"}
            icon={<CpuIcon size={18} />}
            onClick={() => setActiveTab("tasks")}
          />
          <KpiCard
            label="工具与凭据调用"
            value={overview?.tools.total ?? 0}
            hint={`异常/拒绝 ${overview?.tools.errorCount ?? 0} · MCP ${overview?.tools.mcpCount ?? 0} / 密钥 ${overview?.tools.vaultCount ?? 0}`}
            tone={(overview?.tools.errorCount ?? 0) > 0 ? "warning" : "info"}
            icon={<WrenchIcon size={18} />}
            onClick={() => setActiveTab("tools")}
          />
          <KpiCard
            label="操作审计"
            value={overview?.audits.total ?? 0}
            hint={`失败记录 ${overview?.audits.errorCount ?? 0}`}
            tone={(overview?.audits.errorCount ?? 0) > 0 ? "warning" : "default"}
            icon={<ClipboardTextIcon size={18} />}
            onClick={() => setActiveTab("audits")}
          />
        </KpiStrip>
      )}

      {/* 4 Main Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(v: any) => {
          if (v === "security" || v === "tasks" || v === "tools" || v === "audits") {
            setActiveTab(v);
          }
        }}
      >
        <TabsList>
          <TabsTrigger value="security" className="gap-1.5">
            <ShieldWarningIcon size={15} />
            <span>安全与异常事件</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {overview?.security.total ?? 0}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="tasks" className="gap-1.5">
            <CpuIcon size={15} />
            <span>任务执行日志</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {overview?.tasks.total ?? 0}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="tools" className="gap-1.5">
            <WrenchIcon size={15} />
            <span>工具与凭据调用</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {overview?.tools.total ?? 0}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="audits" className="gap-1.5">
            <ClipboardTextIcon size={15} />
            <span>操作审计</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {overview?.audits.total ?? 0}
            </Badge>
          </TabsTrigger>
        </TabsList>

        {/* ================================================================ */}
        {/* Tab 1: Security & Anomaly Events                                 */}
        {/* ================================================================ */}
        <TabsContent value="security" className="mt-3 space-y-3">
          {/* Top Hosts Summary */}
          {secSummary && secSummary.topHosts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
              <span className="font-medium text-muted-foreground">高频命中主机：</span>
              {secSummary.topHosts.map((h) => {
                const isSelected = secHost.toLowerCase() === h.host.toLowerCase();
                return (
                  <Button
                    key={h.host}
                    type="button"
                    size="xs"
                    variant={isSelected ? "default" : "outline"}
                    onClick={() => {
                      setSecHost(isSelected ? "" : h.host);
                      setSecPage(1);
                    }}
                    className="gap-1.5 font-mono"
                  >
                    <span>{h.host}</span>
                    <span className="tabular-nums opacity-80">{h.count}</span>
                    {h.attackCount > 0 && (
                      <Badge variant="destructive" className="px-1 py-0 text-[10px] tabular-nums">
                        攻 {h.attackCount}
                      </Badge>
                    )}
                  </Button>
                );
              })}
              {secHost && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setSecHost("");
                    setSecPage(1);
                  }}
                >
                  <XIcon size={12} />
                  清除主机筛选
                </Button>
              )}
            </div>
          )}

          <ToolbarBar
            left={
              <>
                <div className="relative w-full sm:w-64">
                  <MagnifyingGlassIcon
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    value={secSearchInput}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSecSearchInput(e.target.value)
                    }
                    placeholder="搜索主机、路径、IP、状态码…"
                    className="pl-9"
                  />
                </div>

                <div className="w-40">
                  <Select
                    value={secCategory}
                    onValueChange={(v: any) => {
                      setSecCategory(String(v || "all"));
                      setSecPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="事件类型" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {SECURITY_CATEGORIES.map((c) => (
                          <SelectItem key={c.value} value={c.value}>
                            {c.label}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="w-32">
                  <Select
                    value={secSeverity}
                    onValueChange={(v: any) => {
                      setSecSeverity(String(v || "all"));
                      setSecPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="级别" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="all">全部级别</SelectItem>
                        <SelectItem value="danger">高危 (danger)</SelectItem>
                        <SelectItem value="warn">警告 (warn)</SelectItem>
                        <SelectItem value="info">信息 (info)</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="w-36">
                  <Select
                    value={secRetention}
                    onValueChange={(v: any) => {
                      setSecRetention(String(v || "all"));
                      setSecPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="留存层级" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="all">全部留存</SelectItem>
                        <SelectItem value="permanent">永久 / 已置顶</SelectItem>
                        <SelectItem value="standard">标准保留期</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </>
            }
            right={
              secSummary && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                  <span>攻击 {secSummary.attackCount}</span>
                  <span>·</span>
                  <span>反代异常 {secSummary.proxyErrorCount}</span>
                </div>
              )
            }
          />

          <SectionCard
            flush
            footer={
              <PaginationBar
                pagination={secPagination}
                loading={loadingSec}
                onPageChange={(p) => setSecPage(p)}
              />
            }
          >
            {loadingSec && secItems.length === 0 ? (
              <div className="p-4">
                <LoadingGrid count={4} />
              </div>
            ) : secItems.length === 0 ? (
              <EmptyBlock
                icon={<ShieldWarningIcon size={22} />}
                title="当前条件下暂无安全或异常事件"
                description="可扩大时间窗口、切换筛选条件或点击「强制刷新」立即同步最新外部日志。"
                action={
                  (secCategory !== "all" ||
                    secSeverity !== "all" ||
                    secRetention !== "all" ||
                    secHost !== "" ||
                    secSearch !== "") && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSecCategory("all");
                        setSecSeverity("all");
                        setSecRetention("all");
                        setSecHost("");
                        setSecSearchInput("");
                        setSecSearch("");
                        setSecPage(1);
                      }}
                    >
                      重置筛选
                    </Button>
                  )
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[148px]">时间</TableHead>
                      <TableHead className="w-[150px]">级别 / 类型</TableHead>
                      <TableHead className="min-w-[280px]">事件与请求摘要</TableHead>
                      <TableHead className="w-[130px]">来源 IP</TableHead>
                      <TableHead className="w-[100px]">留存</TableHead>
                      <TableHead className="w-[100px] text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {secItems.map((evt) => {
                      const sev = getSeverityMeta(evt.severity);
                      const isPinning = Boolean(pinningIds[evt.id]);
                      const isPerm = evt.retentionTier === "permanent" || evt.pinned;
                      return (
                        <TableRow
                          key={evt.id}
                          className="cursor-pointer"
                          onClick={() => setDetailTarget({ kind: "security", item: evt })}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                            <div>{fmtDate(evt.createdAt)}</div>
                            <div className="text-[11px]">{fmtRelative(evt.createdAt)}</div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusPill status={sev.status} label={sev.label} />
                              <Badge variant="outline">{getCategoryLabel(evt.category)}</Badge>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="space-y-1">
                              <div className="line-clamp-1 text-sm font-medium text-foreground">
                                {evt.title || evt.detail || "未命名事件"}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                                {evt.host && (
                                  <Badge variant="secondary" className="font-mono text-[11px]">
                                    {evt.host}
                                  </Badge>
                                )}
                                {evt.statusCode > 0 && (
                                  <Badge
                                    variant={evt.statusCode >= 500 ? "destructive" : "warning"}
                                    className="font-mono text-[11px] tabular-nums"
                                  >
                                    HTTP {evt.statusCode}
                                  </Badge>
                                )}
                                {(evt.method || evt.path) && (
                                  <span className="max-w-[260px] truncate">
                                    {evt.method} {evt.path}
                                  </span>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            <div>{evt.clientIp || "—"}</div>
                            <div className="text-[11px]">{evt.source}</div>
                          </TableCell>
                          <TableCell>
                            {isPerm ? (
                              <Badge variant="info" className="gap-1">
                                <PushPinIcon size={11} weight="fill" />
                                {evt.pinned ? "已置顶" : "永久"}
                              </Badge>
                            ) : (
                              <Badge variant="outline">标准</Badge>
                            )}
                          </TableCell>
                          <TableCell
                            className="text-right"
                            onClick={(e: React.MouseEvent) => e.stopPropagation()}
                          >
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                title={evt.pinned ? "取消置顶" : "置顶永久保留"}
                                disabled={isPinning}
                                onClick={() => void handleTogglePin(evt)}
                              >
                                {evt.pinned ? (
                                  <PushPinSlashIcon size={15} />
                                ) : (
                                  <PushPinIcon size={15} />
                                )}
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                title="查看详情"
                                onClick={() => setDetailTarget({ kind: "security", item: evt })}
                              >
                                <EyeIcon size={15} />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </SectionCard>
        </TabsContent>

        {/* ================================================================ */}
        {/* Tab 2: Task Execution Logs                                       */}
        {/* ================================================================ */}
        <TabsContent value="tasks" className="mt-3 space-y-3">
          <ToolbarBar
            left={
              <>
                <div className="relative w-full sm:w-64">
                  <MagnifyingGlassIcon
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    value={taskSearchInput}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setTaskSearchInput(e.target.value)
                    }
                    placeholder="搜索任务标题、摘要、目标…"
                    className="pl-9"
                  />
                </div>

                <div className="w-36">
                  <Select
                    value={taskModule}
                    onValueChange={(v: any) => {
                      setTaskModule(String(v || "all"));
                      setTaskPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="模块" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {TASK_MODULES.map((m) => (
                          <SelectItem key={m.value} value={m.value}>
                            {m.label}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="w-32">
                  <Select
                    value={taskStatus}
                    onValueChange={(v: any) => {
                      setTaskStatus(String(v || "all"));
                      setTaskPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="状态" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="all">全部状态</SelectItem>
                        <SelectItem value="ok">成功</SelectItem>
                        <SelectItem value="running">运行中</SelectItem>
                        <SelectItem value="error">失败</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </>
            }
            right={
              taskSummary && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                  <span>成功 {taskSummary.okCount}</span>
                  <span>·</span>
                  <span>运行中 {taskSummary.runningCount}</span>
                  <span>·</span>
                  <span>失败 {taskSummary.errorCount}</span>
                </div>
              )
            }
          />

          <SectionCard
            flush
            footer={
              <PaginationBar
                pagination={taskPagination}
                loading={loadingTasks}
                onPageChange={(p) => setTaskPage(p)}
              />
            }
          >
            {loadingTasks && taskItems.length === 0 ? (
              <div className="p-4">
                <LoadingGrid count={4} />
              </div>
            ) : taskItems.length === 0 ? (
              <EmptyBlock
                icon={<CpuIcon size={22} />}
                title="暂无任务执行记录"
                description="当前时间窗口和筛选条件下没有定时任务、升级或备份执行日志。"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[148px]">时间</TableHead>
                      <TableHead className="w-[110px]">模块</TableHead>
                      <TableHead className="w-[100px]">状态</TableHead>
                      <TableHead className="min-w-[260px]">任务标题与摘要</TableHead>
                      <TableHead className="min-w-[160px]">目标 / 执行者</TableHead>
                      <TableHead className="w-[90px] text-right">耗时</TableHead>
                      <TableHead className="w-[64px] text-right">详情</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {taskItems.map((entry) => {
                      const st = getExecutionStatusMeta(entry.status);
                      return (
                        <TableRow
                          key={entry.id}
                          className="cursor-pointer"
                          onClick={() => setDetailTarget({ kind: "entry", item: entry })}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                            {fmtDate(entry.timestamp)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary">{entry.moduleLabel}</Badge>
                          </TableCell>
                          <TableCell>
                            <StatusPill status={st.tone} label={st.label} />
                          </TableCell>
                          <TableCell>
                            <div className="space-y-0.5">
                              <div className="line-clamp-1 text-sm font-medium text-foreground">
                                {entry.title}
                              </div>
                              <div className="line-clamp-1 text-xs text-muted-foreground">
                                {entry.summary}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            <div className="max-w-[180px] truncate font-mono text-foreground">
                              {entry.target || "—"}
                            </div>
                            <div className="max-w-[180px] truncate">{entry.actor || "—"}</div>
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                            {entry.durationMs > 0 ? fmtLatency(entry.durationMs) : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={(e: React.MouseEvent) => {
                                e.stopPropagation();
                                setDetailTarget({ kind: "entry", item: entry });
                              }}
                            >
                              <EyeIcon size={15} />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </SectionCard>
        </TabsContent>

        {/* ================================================================ */}
        {/* Tab 3: Tool & Vault Call Logs                                    */}
        {/* ================================================================ */}
        <TabsContent value="tools" className="mt-3 space-y-3">
          <ToolbarBar
            left={
              <>
                <div className="relative w-full sm:w-64">
                  <MagnifyingGlassIcon
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    value={toolSearchInput}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setToolSearchInput(e.target.value)
                    }
                    placeholder="搜索工具名、密钥键名、角色…"
                    className="pl-9"
                  />
                </div>

                <div className="w-36">
                  <Select
                    value={toolSource}
                    onValueChange={(v: any) => {
                      setToolSource(String(v || "all"));
                      setToolPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="调用来源" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="all">全部来源</SelectItem>
                        <SelectItem value="mcp">MCP 工具</SelectItem>
                        <SelectItem value="vault">密钥库 (Vault)</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="w-32">
                  <Select
                    value={toolStatus}
                    onValueChange={(v: any) => {
                      setToolStatus(String(v || "all"));
                      setToolPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="状态" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="all">全部状态</SelectItem>
                        <SelectItem value="ok">成功</SelectItem>
                        <SelectItem value="denied">已拒绝</SelectItem>
                        <SelectItem value="error">错误</SelectItem>
                        <SelectItem value="pending">待处理</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </>
            }
            right={
              toolSummary && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                  <span>MCP {toolSummary.mcpCount}</span>
                  <span>·</span>
                  <span>密钥库 {toolSummary.vaultCount}</span>
                  <span>·</span>
                  <span>拒绝/错误 {toolSummary.deniedCount + toolSummary.errorCount}</span>
                </div>
              )
            }
          />

          <SectionCard
            flush
            footer={
              <PaginationBar
                pagination={toolPagination}
                loading={loadingTools}
                onPageChange={(p) => setToolPage(p)}
              />
            }
          >
            {loadingTools && toolItems.length === 0 ? (
              <div className="p-4">
                <LoadingGrid count={4} />
              </div>
            ) : toolItems.length === 0 ? (
              <EmptyBlock
                icon={<WrenchIcon size={22} />}
                title="暂无工具或凭据调用日志"
                description="当前时间窗口内没有 MCP 工具调用或 Vault 凭据访问记录。"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[148px]">时间</TableHead>
                      <TableHead className="w-[110px]">来源</TableHead>
                      <TableHead className="w-[100px]">状态</TableHead>
                      <TableHead className="min-w-[260px]">调用内容与摘要</TableHead>
                      <TableHead className="min-w-[160px]">目标 / 调用身份</TableHead>
                      <TableHead className="w-[90px] text-right">耗时</TableHead>
                      <TableHead className="w-[64px] text-right">详情</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {toolItems.map((entry) => {
                      const st = getExecutionStatusMeta(entry.status);
                      return (
                        <TableRow
                          key={entry.id}
                          className="cursor-pointer"
                          onClick={() => setDetailTarget({ kind: "entry", item: entry })}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                            {fmtDate(entry.timestamp)}
                          </TableCell>
                          <TableCell>
                            <Badge variant={entry.source === "mcp" ? "info" : "secondary"}>
                              {entry.moduleLabel}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <StatusPill status={st.tone} label={st.label} />
                          </TableCell>
                          <TableCell>
                            <div className="space-y-0.5">
                              <div className="line-clamp-1 text-sm font-medium text-foreground">
                                {entry.title}
                              </div>
                              <div className="line-clamp-1 text-xs text-muted-foreground">
                                {entry.summary}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            <div className="max-w-[180px] truncate font-mono text-foreground">
                              {entry.target || "—"}
                            </div>
                            <div className="max-w-[180px] truncate">{entry.actor || "—"}</div>
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                            {entry.durationMs > 0 ? fmtLatency(entry.durationMs) : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={(e: React.MouseEvent) => {
                                e.stopPropagation();
                                setDetailTarget({ kind: "entry", item: entry });
                              }}
                            >
                              <EyeIcon size={15} />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </SectionCard>
        </TabsContent>

        {/* ================================================================ */}
        {/* Tab 4: Portal Operation Audits (unified?includeAudits=1)         */}
        {/* ================================================================ */}
        <TabsContent value="audits" className="mt-3 space-y-3">
          <ToolbarBar
            left={
              <div className="relative w-full sm:w-80">
                <MagnifyingGlassIcon
                  size={15}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={auditSearchInput}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setAuditSearchInput(e.target.value)
                  }
                  placeholder="搜索操作者、模块、动作、目标或详情…"
                  className="pl-9"
                />
              </div>
            }
          />

          <SectionCard
            flush
            footer={
              <PaginationBar
                pagination={auditPagination}
                loading={loadingAudits}
                onPageChange={(p) => setAuditPage(p)}
              />
            }
          >
            {loadingAudits && auditItems.length === 0 ? (
              <div className="p-4">
                <LoadingGrid count={4} />
              </div>
            ) : auditItems.length === 0 ? (
              <EmptyBlock
                icon={<ClipboardTextIcon size={22} />}
                title="暂无操作审计记录"
                description="当前时间窗口内没有管理端操作审计流水。"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[148px]">时间</TableHead>
                      <TableHead className="w-[110px]">操作者</TableHead>
                      <TableHead className="w-[110px]">模块</TableHead>
                      <TableHead className="w-[150px]">动作</TableHead>
                      <TableHead className="min-w-[150px]">目标</TableHead>
                      <TableHead className="min-w-[240px]">操作详情</TableHead>
                      <TableHead className="w-[90px] text-right">结果</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {auditItems.map((aud) => {
                      const st = getExecutionStatusMeta(aud.status);
                      return (
                        <TableRow key={aud.id}>
                          <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                            {fmtDate(aud.createdAt)}
                          </TableCell>
                          <TableCell className="text-xs font-medium text-foreground">
                            {aud.actor || "system"}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary" className="font-mono text-[11px]">
                              {aud.module}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-foreground">
                            {aud.action}
                          </TableCell>
                          <TableCell className="max-w-[180px] truncate font-mono text-xs text-muted-foreground">
                            {aud.target || "—"}
                          </TableCell>
                          <TableCell className="max-w-[360px] text-xs text-muted-foreground">
                            <span className="line-clamp-2 break-all">{aud.detail || "—"}</span>
                          </TableCell>
                          <TableCell className="text-right">
                            <StatusPill status={st.tone} label={st.label} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </SectionCard>
        </TabsContent>
      </Tabs>

      {/* ================================================================== */}
      {/* Detail Sheet (Security Event / Task / Tool Log)                    */}
      {/* ================================================================== */}
      <Sheet
        open={Boolean(detailTarget)}
        onOpenChange={(open: boolean) => {
          if (!open) setDetailTarget(null);
        }}
      >
        <SheetContent className="flex w-full flex-col sm:max-w-lg">
          {detailTarget?.kind === "security" ? (
            <>
              <SheetHeader>
                <SheetTitle>{detailTarget.item.title || "安全事件详情"}</SheetTitle>
                <SheetDescription className="font-mono text-xs">
                  ID: {detailTarget.item.id} · {fmtDate(detailTarget.item.createdAt)}
                </SheetDescription>
              </SheetHeader>

              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill
                    status={getSeverityMeta(detailTarget.item.severity).status}
                    label={getSeverityMeta(detailTarget.item.severity).label}
                  />
                  <Badge variant="outline">{getCategoryLabel(detailTarget.item.category)}</Badge>
                  <Badge variant="secondary" className="font-mono">
                    {detailTarget.item.source}
                  </Badge>
                  {(detailTarget.item.retentionTier === "permanent" ||
                    detailTarget.item.pinned) && (
                    <Badge variant="info">
                      {detailTarget.item.pinned ? "已置顶 · 永久留存" : "永久留存"}
                    </Badge>
                  )}
                </div>

                <DataList divider>
                  <DataListItem>
                    <DataListLabel>目标主机</DataListLabel>
                    <DataListValue className="font-mono">
                      {detailTarget.item.host || "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>监听入口</DataListLabel>
                    <DataListValue className="font-mono">
                      {detailTarget.item.listener || "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>请求方法与路径</DataListLabel>
                    <DataListValue className="break-all font-mono">
                      {detailTarget.item.method || detailTarget.item.path
                        ? `${detailTarget.item.method} ${detailTarget.item.path}`.trim()
                        : "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>HTTP 状态码</DataListLabel>
                    <DataListValue className="font-mono tabular-nums">
                      {detailTarget.item.statusCode > 0 ? detailTarget.item.statusCode : "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>来源客户端 IP</DataListLabel>
                    <DataListValue className="font-mono">
                      {detailTarget.item.clientIp || "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>响应耗时</DataListLabel>
                    <DataListValue className="font-mono tabular-nums">
                      {detailTarget.item.durationMs > 0
                        ? fmtLatency(detailTarget.item.durationMs)
                        : "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>去重键</DataListLabel>
                    <DataListValue className="break-all font-mono text-xs">
                      {detailTarget.item.dedupeKey || "—"}
                    </DataListValue>
                  </DataListItem>
                </DataList>

                <Separator />

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-muted-foreground">详细日志内容</div>
                  <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all text-foreground">
                    {detailTarget.item.detail || "（无附加详情）"}
                  </pre>
                </div>
              </div>

              <SheetFooter>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void handleCopyDetail(JSON.stringify(detailTarget.item, null, 2))
                  }
                >
                  <CopyIcon size={14} />
                  复制 JSON
                </Button>
                <Button
                  size="sm"
                  variant={detailTarget.item.pinned ? "outline" : "default"}
                  disabled={Boolean(pinningIds[detailTarget.item.id])}
                  onClick={() => void handleTogglePin(detailTarget.item)}
                >
                  {detailTarget.item.pinned ? (
                    <>
                      <PushPinSlashIcon size={14} />
                      取消置顶
                    </>
                  ) : (
                    <>
                      <PushPinIcon size={14} />
                      置顶永久保留
                    </>
                  )}
                </Button>
              </SheetFooter>
            </>
          ) : detailTarget?.kind === "entry" ? (
            <>
              <SheetHeader>
                <SheetTitle>{detailTarget.item.title}</SheetTitle>
                <SheetDescription className="font-mono text-xs">
                  {detailTarget.item.id} · {fmtDate(detailTarget.item.timestamp)}
                </SheetDescription>
              </SheetHeader>

              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill
                    status={getExecutionStatusMeta(detailTarget.item.status).tone}
                    label={getExecutionStatusMeta(detailTarget.item.status).label}
                  />
                  <Badge variant="secondary">{detailTarget.item.moduleLabel}</Badge>
                  <Badge variant="outline" className="font-mono">
                    {detailTarget.item.source}
                  </Badge>
                </div>

                <DataList divider>
                  <DataListItem>
                    <DataListLabel>目标</DataListLabel>
                    <DataListValue className="break-all font-mono">
                      {detailTarget.item.target || "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>执行者 / 身份</DataListLabel>
                    <DataListValue className="font-mono">
                      {detailTarget.item.actor || "—"}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>耗时</DataListLabel>
                    <DataListValue className="font-mono tabular-nums">
                      {detailTarget.item.durationMs > 0
                        ? fmtLatency(detailTarget.item.durationMs)
                        : "—"}
                    </DataListValue>
                  </DataListItem>
                </DataList>

                <Separator />

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-muted-foreground">执行详情（已脱敏）</div>
                  <pre className="max-h-60 overflow-auto rounded-lg border border-border bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all text-foreground">
                    {detailTarget.item.detail || detailTarget.item.summary || "—"}
                  </pre>
                </div>

                {detailTarget.item.meta && Object.keys(detailTarget.item.meta).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-muted-foreground">结构化元数据</div>
                    <pre className="max-h-56 overflow-auto rounded-lg border border-border bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all text-foreground">
                      {JSON.stringify(detailTarget.item.meta, null, 2)}
                    </pre>
                  </div>
                )}
              </div>

              <SheetFooter>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void handleCopyDetail(JSON.stringify(detailTarget.item, null, 2))
                  }
                >
                  <CopyIcon size={14} />
                  复制 JSON
                </Button>
                <Button size="sm" onClick={() => setDetailTarget(null)}>
                  关闭
                </Button>
              </SheetFooter>
            </>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* ================================================================== */}
      {/* 2-Step Clear by Filter Dialog (clear-preview -> clear)             */}
      {/* ================================================================== */}
      <Dialog
        open={clearDialogOpen}
        onOpenChange={(open: boolean) => {
          if (!open && !clearing) setClearDialogOpen(false);
        }}
      >
        <DialogContent size="default">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <BroomIcon size={18} />
              按当前筛选条件清理普通异常
            </DialogTitle>
            <DialogDescription>
              系统已先快照锁定匹配 ID，避免清理期间新到达的事件被误删；永久留存、已置顶与 WAF 攻击拦截记录将自动受到保护。
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <Badge variant="outline">
                时间窗口：{TIME_WINDOWS.find((w) => w.value === hours)?.label || hours}
              </Badge>
              <Badge variant="outline">
                类型：{SECURITY_CATEGORIES.find((c) => c.value === secCategory)?.label || secCategory}
              </Badge>
              <Badge variant="outline">级别：{secSeverity}</Badge>
              <Badge variant="outline">留存：{secRetention}</Badge>
              {secHost && <Badge variant="secondary">主机：{secHost}</Badge>}
              {secSearch && <Badge variant="secondary">关键词：{secSearch}</Badge>}
            </div>

            {clearError && (
              <Alert variant="destructive">
                <AlertDescription>{clearError}</AlertDescription>
              </Alert>
            )}

            {clearPreviewLoading ? (
              <div className="rounded-lg border border-border bg-muted/40 p-4 text-center text-sm text-muted-foreground">
                正在统计当前筛选条件下的可清理记录…
              </div>
            ) : clearPreview ? (
              <div className="space-y-3">
                <DataList divider>
                  <DataListItem>
                    <DataListLabel>筛选命中总数</DataListLabel>
                    <DataListValue className="font-mono tabular-nums">
                      {clearPreview.total} 条
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>本次将被清理（普通异常）</DataListLabel>
                    <DataListValue className="font-mono font-semibold text-destructive tabular-nums">
                      {clearPreview.count} 条
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>受保护自动跳过（永久 / 置顶 / 攻击）</DataListLabel>
                    <DataListValue className="font-mono tabular-nums">
                      {clearPreview.skipped} 条
                    </DataListValue>
                  </DataListItem>
                </DataList>

                {clearPreview.truncated && (
                  <Alert>
                    <AlertTitle>单次清理上限提示</AlertTitle>
                    <AlertDescription className="text-xs">
                      命中总数超过 10,000 条，本次仅预览前 10,000 条中的可清理项，清理完成后可再次执行。
                    </AlertDescription>
                  </Alert>
                )}

                {clearPreview.count === 0 && (
                  <Alert>
                    <AlertDescription className="text-xs">
                      当前筛选结果中没有可清理的普通异常记录（所有命中记录均为受保护条目或列表为空）。
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            ) : null}
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={clearing}
              onClick={() => setClearDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              busy={clearing}
              disabled={clearPreviewLoading || !clearPreview || clearPreview.count === 0}
              onClick={() => void handleConfirmClear()}
            >
              <TrashIcon size={15} />
              确认清理 {clearPreview ? `(${clearPreview.count} 条)` : ""}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* Retention Prune ConfirmDialog                                      */}
      {/* ================================================================== */}
      <ConfirmDialog
        open={pruneOpen}
        onOpenChange={(open: boolean) => {
          if (!open && !pruning) setPruneOpen(false);
        }}
        title="执行日志保留期修剪"
        description={`将物理删除超过 ${retentionDays} 天保留期的标准异常事件与历史操作审计；所有标记为永久留存或已置顶的事件将严格保留不会被删除。`}
        confirmLabel={pruning ? "修剪中…" : "确认执行修剪"}
        destructive
        busy={pruning}
        onConfirm={handleConfirmPrune}
      />
    </PageFrame>
  );
}
