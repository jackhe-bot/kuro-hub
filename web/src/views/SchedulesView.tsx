import React, { useCallback, useEffect, useMemo, useState } from "react";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtDate, fmtDuration, fmtRelative } from "@/lib/format";
import { kuroSse } from "@/lib/sse";
import { RichMessageRenderer } from "@/components/rich-message-renderer";
import type { ChatModel, ChatRole, ChatRoom, MessageTrace } from "./MissionDeckPanel";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Dot,
  Input,
  Label,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectList,
  SelectTrigger,
  SelectValue,
  Spinner,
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
  cn,
} from "@/components/ui";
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
  ArrowCounterClockwiseIcon,
  ArrowsClockwiseIcon,
  CalendarCheckIcon,
  ChatCircleDotsIcon,
  CheckCircleIcon,
  ChecksIcon,
  ClockCounterClockwiseIcon,
  EyeIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
  WarningCircleIcon,
  WrenchIcon,
} from "@phosphor-icons/react";

// =============================================================================
// Types
// =============================================================================

interface ScheduleItem {
  engine: "local" | "dsh" | string;
  id: string;
  name: string;
  goal: string;
  scheduleType?: string;
  freq?: string;
  cronExpr?: string;
  intervalMinutes?: number;
  time?: string;
  timeHm?: string;
  date?: string;
  dateYmd?: string;
  weekday?: number;
  targetType?: string;
  roomId?: string;
  roleId?: string;
  model?: string;
  effort?: string;
  enabled: boolean;
  finished?: boolean;
  notifyPolicy?: "always" | "only_on_issue" | string;
  alertEmail?: string;
  nextRunAt?: number | null;
  nextRunIso?: string;
  lastRunAt?: number | null;
  lastRunIso?: string;
  lastStatus?: string;
  unreadRunCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

interface ScheduleResultItem {
  engine: "local" | "dsh" | string;
  id: string;
  scheduleId: string;
  scheduleName?: string;
  scheduleGoal?: string;
  title?: string;
  status: string;
  outcome?: "issue_found" | "silent_ok" | "normal" | "failed" | string;
  startedAt?: number | string;
  finishedAt?: number | string | null;
  durationMs?: number | null;
  model?: string;
  roleId?: string;
  roomId?: string;
  followupRoomId?: string;
  followupRoomName?: string;
  summary?: string;
  answer?: string;
  error?: string;
  seenAt?: number | null;
  isPending?: boolean;
  isUnread?: boolean;
  alertEmailStatus?: string;
  traces?: MessageTrace[];
}

interface ScheduleFormState {
  id: string;
  engine: "local" | "dsh";
  name: string;
  goal: string;
  scheduleType: "daily" | "weekdays" | "weekly" | "interval" | "cron" | "once";
  timeHm: string;
  weekday: number;
  intervalMinutes: number;
  cronExpr: string;
  dateYmd: string;
  targetType: "room_message" | "dsh_role" | "dsh_team" | "dsh_acp";
  roomId: string;
  roleId: string;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh";
  notifyPolicy: "only_on_issue" | "always";
  alertEmail: string;
}

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function defaultScheduleForm(): ScheduleFormState {
  const today = new Date().toISOString().slice(0, 10);
  return {
    id: "",
    engine: "local",
    name: "",
    goal: "",
    scheduleType: "daily",
    timeHm: "09:00",
    weekday: 1,
    intervalMinutes: 60,
    cronExpr: "0 9 * * *",
    dateYmd: today,
    targetType: "room_message",
    roomId: "room-assistant-main",
    roleId: "chief",
    model: "auto",
    effort: "medium",
    notifyPolicy: "only_on_issue",
    alertEmail: "",
  };
}

function formatScheduleRule(item: ScheduleItem): string {
  const st = String(item.scheduleType || item.freq || "daily").toLowerCase();
  const hm = item.timeHm || item.time || "09:00";
  if (st === "cron") return `Cron: ${item.cronExpr || "—"}`;
  if (st === "interval") return `每 ${item.intervalMinutes || 60} 分钟`;
  if (st === "daily") return `每天 ${hm}`;
  if (st === "weekdays") return `工作日 ${hm}`;
  if (st === "weekly") return `每${WEEKDAY_LABELS[Number(item.weekday ?? 1)] || "周一"} ${hm}`;
  if (st === "once") return `单次 ${item.dateYmd || item.date || ""} ${hm}`;
  return `${st} ${hm}`;
}

function outcomeBadge(item: ScheduleResultItem): {
  label: string;
  variant: "destructive" | "warning" | "success" | "secondary" | "info";
} {
  const st = String(item.status || "").toLowerCase();
  const out = String(item.outcome || "").toLowerCase();
  if (st === "running" || st === "queued") return { label: "执行中", variant: "info" };
  if (st === "failed" || st === "error" || out === "failed") return { label: "执行失败", variant: "destructive" };
  if (out === "issue_found") return { label: "发现异常", variant: "warning" };
  if (out === "silent_ok") return { label: "静默正常", variant: "success" };
  return { label: "已完成", variant: "secondary" };
}

// =============================================================================
// SchedulesView Component
// =============================================================================

export function SchedulesView() {
  const { navigate, pushToast } = useApp();

  const [activeTab, setActiveTab] = useState("results");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Schedules state
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [dshSynced, setDshSynced] = useState(false);
  const [dshError, setDshError] = useState("");
  const [summary, setSummary] = useState({
    total: 0,
    enabledCount: 0,
    dshCount: 0,
    localCount: 0,
    unreadResultsCount: 0,
  });

  // Results inbox state
  const [results, setResults] = useState<ScheduleResultItem[]>([]);
  const [resultsState, setResultsState] = useState<"pending" | "handled" | "all">("pending");
  const [resultsStatus, setResultsStatus] = useState<"all" | "completed" | "failed">("all");
  const [resultsSearch, setResultsSearch] = useState("");
  const [resultCounts, setResultCounts] = useState({ pendingCount: 0, handledCount: 0, silentCount: 0 });
  const [resultsLoading, setResultsLoading] = useState(false);

  // Supporting metadata for create/edit modal
  const [rooms, setRooms] = useState<ChatRoom[]>([]);
  const [roles, setRoles] = useState<ChatRole[]>([]);
  const [models, setModels] = useState<ChatModel[]>([]);

  // Modal states
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<ScheduleFormState>(defaultScheduleForm);
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ScheduleItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  // History modal
  const [historyTarget, setHistoryTarget] = useState<ScheduleItem | null>(null);
  const [historyRuns, setHistoryRuns] = useState<ScheduleResultItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Full report viewer modal
  const [reportViewer, setReportViewer] = useState<{
    item: ScheduleResultItem;
    detail: ScheduleResultItem | null;
    loading: boolean;
  } | null>(null);

  // Action busy tracker
  const [busyKey, setBusyKey] = useState("");

  // =========================================================================
  // Data Fetching
  // =========================================================================

  const loadSchedules = useCallback(async () => {
    const res = await apiGet<any>("/api/agent-chat/schedules");
    setSchedules(Array.isArray(res?.items) ? res.items : []);
    setDshSynced(Boolean(res?.dshSynced));
    setDshError(String(res?.dshError || ""));
    if (res?.summary) {
      setSummary({
        total: Number(res.summary.total || 0),
        enabledCount: Number(res.summary.enabledCount || 0),
        dshCount: Number(res.summary.dshCount || 0),
        localCount: Number(res.summary.localCount || 0),
        unreadResultsCount: Number(res.summary.unreadResultsCount ?? res.unreadResultsCount ?? 0),
      });
    }
  }, []);

  const loadResults = useCallback(
    async (opts?: { state?: string; status?: string; search?: string }) => {
      setResultsLoading(true);
      try {
        const st = opts?.state ?? resultsState;
        const status = opts?.status ?? resultsStatus;
        const search = opts?.search ?? resultsSearch;
        const qs = new URLSearchParams({
          state: st,
          status,
          ...(search.trim() ? { search: search.trim() } : {}),
          limit: "80",
        });
        const res = await apiGet<any>(`/api/agent-chat/schedules/results?${qs.toString()}`);
        setResults(Array.isArray(res?.items) ? res.items : []);
        setResultCounts({
          pendingCount: Number(res?.pendingCount || 0),
          handledCount: Number(res?.handledCount || 0),
          silentCount: Number(res?.silentCount || 0),
        });
      } finally {
        setResultsLoading(false);
      }
    },
    [resultsState, resultsStatus, resultsSearch]
  );

  const loadMeta = useCallback(async () => {
    try {
      const boot = await apiGet<any>("/api/agent-chat/bootstrap");
      setRooms(Array.isArray(boot?.rooms) ? boot.rooms.filter((r: any) => !r.archived) : []);
      setRoles(Array.isArray(boot?.roles) ? boot.roles : []);
      setModels(
        Array.isArray(boot?.availableModels)
          ? boot.availableModels
          : Array.isArray(boot?.models)
            ? boot.models
            : []
      );
    } catch {
      // optional metadata
    }
  }, []);

  const refreshAll = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setRefreshing(true);
      try {
        await Promise.all([loadSchedules(), loadResults()]);
      } catch (e: any) {
        pushToast(e?.message || "刷新定时任务数据失败", "error");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [loadSchedules, loadResults, pushToast]
  );

  useEffect(() => {
    void loadMeta();
    void refreshAll(false);
  }, [loadMeta, refreshAll]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadResults();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [resultsState, resultsStatus, resultsSearch, loadResults]);

  useEffect(() => {
    const unsub = kuroSse.subscribe(({ event }) => {
      if (event === "schedules_changed") {
        void loadSchedules();
        void loadResults();
      }
    });
    return unsub;
  }, [loadSchedules, loadResults]);

  // =========================================================================
  // Actions
  // =========================================================================

  function openCreateModal() {
    setForm(defaultScheduleForm());
    setEditorOpen(true);
  }

  function openEditModal(item: ScheduleItem) {
    const st = String(item.scheduleType || item.freq || "daily").toLowerCase();
    const validTypes = new Set(["daily", "weekdays", "weekly", "interval", "cron", "once"]);
    const tt = String(item.targetType || "room_message").toLowerCase();
    const validTargets = new Set(["room_message", "dsh_role", "dsh_team", "dsh_acp"]);
    setForm({
      id: item.id,
      engine: item.engine === "dsh" ? "dsh" : "local",
      name: item.name || "",
      goal: item.goal || "",
      scheduleType: (validTypes.has(st) ? st : "daily") as ScheduleFormState["scheduleType"],
      timeHm: item.timeHm || item.time || "09:00",
      weekday: Number(item.weekday ?? 1),
      intervalMinutes: Number(item.intervalMinutes || 60),
      cronExpr: item.cronExpr || "0 9 * * *",
      dateYmd: item.dateYmd || item.date || new Date().toISOString().slice(0, 10),
      targetType: (validTargets.has(tt) ? tt : "room_message") as ScheduleFormState["targetType"],
      roomId: item.roomId || "room-assistant-main",
      roleId: item.roleId || "chief",
      model: item.model || "auto",
      effort: (["low", "medium", "high", "xhigh"].includes(String(item.effort || ""))
        ? item.effort
        : "medium") as ScheduleFormState["effort"],
      notifyPolicy: item.notifyPolicy === "always" ? "always" : "only_on_issue",
      alertEmail: item.alertEmail || "",
    });
    setEditorOpen(true);
  }

  async function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim() || !form.goal.trim()) {
      pushToast("请填写任务名称和执行指令", "warning");
      return;
    }
    setSaving(true);
    try {
      await apiPost("/api/agent-chat/schedules", {
        ...(form.id ? { id: form.id } : {}),
        engine: form.engine,
        name: form.name.trim(),
        goal: form.goal.trim(),
        scheduleType: form.scheduleType,
        freq: form.scheduleType,
        timeHm: form.timeHm,
        time: form.timeHm,
        weekday: Number(form.weekday),
        intervalMinutes: Number(form.intervalMinutes),
        cronExpr: form.cronExpr.trim(),
        dateYmd: form.dateYmd.trim(),
        targetType: form.targetType,
        roomId: form.roomId,
        roleId: form.roleId,
        model: form.model === "auto" ? "" : form.model,
        effort: form.effort,
        notifyPolicy: form.notifyPolicy,
        alertEmail: form.alertEmail.trim(),
      });
      setEditorOpen(false);
      pushToast(form.id ? "定时任务已更新" : "定时任务已创建", "success");
      await loadSchedules();
    } catch (err: any) {
      pushToast(err?.message || "保存定时任务失败", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleSchedule(item: ScheduleItem, nextEnabled: boolean) {
    const key = `toggle-${item.id}`;
    setBusyKey(key);
    try {
      await apiPost(`/api/agent-chat/schedules/${encodeURIComponent(item.id)}/toggle`, {
        engine: item.engine || "local",
        enabled: nextEnabled,
      });
      setSchedules((prev) =>
        prev.map((s) => (s.id === item.id && s.engine === item.engine ? { ...s, enabled: nextEnabled } : s))
      );
      pushToast(nextEnabled ? `已启用「${item.name}」` : `已暂停「${item.name}」`, "success");
    } catch (err: any) {
      pushToast(err?.message || "切换启停状态失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleRunNow(item: ScheduleItem) {
    const key = `run-${item.id}`;
    setBusyKey(key);
    try {
      await apiPost(`/api/agent-chat/schedules/${encodeURIComponent(item.id)}/run`, {
        engine: item.engine || "local",
      });
      pushToast(`已立即触发「${item.name}」后台执行`, "success");
      await refreshAll(false);
    } catch (err: any) {
      pushToast(err?.message || "触发执行失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const eng = encodeURIComponent(deleteTarget.engine || "local");
      await apiDelete(`/api/agent-chat/schedules/${encodeURIComponent(deleteTarget.id)}?engine=${eng}`);
      pushToast(`已删除定时任务「${deleteTarget.name}」`, "success");
      setDeleteTarget(null);
      await refreshAll(false);
    } catch (err: any) {
      pushToast(err?.message || "删除失败", "error");
    } finally {
      setDeleting(false);
    }
  }

  async function handleOpenHistory(item: ScheduleItem) {
    setHistoryTarget(item);
    setHistoryRuns([]);
    setHistoryLoading(true);
    try {
      const eng = encodeURIComponent(item.engine || "local");
      const res = await apiGet<any>(`/api/agent-chat/schedules/${encodeURIComponent(item.id)}/runs?engine=${eng}`);
      setHistoryRuns(Array.isArray(res?.items) ? res.items : []);
    } catch (err: any) {
      pushToast(err?.message || "加载执行历史失败", "error");
    } finally {
      setHistoryLoading(false);
    }
  }

  async function handleOpenReport(item: ScheduleResultItem) {
    setReportViewer({ item, detail: null, loading: true });
    try {
      const eng = encodeURIComponent(item.engine || "local");
      const res = await apiGet<any>(
        `/api/agent-chat/schedule-runs/${encodeURIComponent(item.id)}?engine=${eng}`
      );
      const detail = res?.detail || res?.report || item;
      setReportViewer({ item, detail, loading: false });
    } catch (err: any) {
      pushToast(err?.message || "加载完整报告失败", "error");
      setReportViewer({ item, detail: item, loading: false });
    }
  }

  async function handleMarkSeen(item: ScheduleResultItem, seen: boolean) {
    const key = `seen-${item.id}`;
    setBusyKey(key);
    try {
      const ep = seen ? "seen" : "unseen";
      await apiPost(`/api/agent-chat/schedules/runs/${encodeURIComponent(item.id)}/${ep}`, {});
      pushToast(seen ? "已标记为已读" : "已恢复为待处理", "success");
      await Promise.all([loadSchedules(), loadResults()]);
    } catch (err: any) {
      pushToast(err?.message || "操作失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleMarkAllSeen() {
    setBusyKey("seen-all");
    try {
      await apiPost("/api/agent-chat/schedules/results/seen-all", {});
      pushToast("已将全部待处理巡检结果标记为已读", "success");
      await Promise.all([loadSchedules(), loadResults()]);
    } catch (err: any) {
      pushToast(err?.message || "全部已读失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleStartSessionFromResult(item: ScheduleResultItem) {
    if (item.followupRoomId) {
      navigate("agent-chat", { roomId: item.followupRoomId });
      return;
    }
    const key = `followup-${item.id}`;
    setBusyKey(key);
    try {
      const title = `跟进 · ${(item.scheduleName || item.title || "巡检结果").slice(0, 24)}`;
      const summaryExcerpt = String(item.answer || item.summary || item.error || "").trim();
      const res = await apiPost<{ ok: boolean; room?: ChatRoom }>("/api/agent-chat/rooms", {
        name: title,
        description: `基于定时巡检「${item.scheduleName || item.title || item.id}」执行结果开启的跟进会话`,
        defaultRoleId: item.roleId || "chief",
        sourceScheduleRunId: item.id,
      });
      if (res?.room?.id) {
        // Mark run seen automatically & seed context message into the new room
        void apiPost(`/api/agent-chat/schedules/runs/${encodeURIComponent(item.id)}/seen`, {}).catch(() => {});
        if (summaryExcerpt) {
          const seedPrompt = `请基于以下定时巡检执行结果继续协助我排查或处理：\n\n**巡检任务**：${item.scheduleName || item.title || item.id}\n**执行状态**：${outcomeBadge(item).label}\n\n${summaryExcerpt.slice(0, 6000)}`;
          void apiPost(`/api/agent-chat/rooms/${encodeURIComponent(res.room.id)}/messages`, {
            content: seedPrompt,
          }).catch(() => {});
        }
        pushToast(`已开启跟进会话「${res.room.name}」`, "success");
        setReportViewer(null);
        navigate("agent-chat", { roomId: res.room.id });
      }
    } catch (err: any) {
      pushToast(err?.message || "开启跟进会话失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  const roomNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rooms) m.set(r.id, r.name);
    return m;
  }, [rooms]);

  const roleNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of roles) m.set(r.id, r.name);
    return m;
  }, [roles]);

  // =========================================================================
  // Render
  // =========================================================================

  return (
    <PageFrame className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="定时任务与巡检结果"
        description="统一管理本地 Cron 巡检与 DSH 定时计划，支持静默巡检、异常告警与一键开启跟进会话"
        badge={
          resultCounts.pendingCount > 0 ? (
            <StatusPill status="warning" label={`${resultCounts.pendingCount} 条待处理`} />
          ) : undefined
        }
        actions={
          <>
            {resultCounts.pendingCount > 0 && (
              <Button
                variant="outline"
                size="sm"
                busy={busyKey === "seen-all"}
                onClick={handleMarkAllSeen}
              >
                <ChecksIcon size={15} />
                <span>全部标记已读</span>
              </Button>
            )}
            <Button variant="outline" size="sm" busy={refreshing} onClick={() => refreshAll(true)}>
              <ArrowsClockwiseIcon size={15} />
              <span>刷新</span>
            </Button>
            <Button size="sm" onClick={openCreateModal}>
              <PlusIcon size={15} />
              <span>新建定时任务</span>
            </Button>
          </>
        }
      />

      <KpiStrip columns={4}>
        <KpiCard
          label="已启用 / 总计划"
          value={
            <span className="inline-flex items-baseline gap-1 font-mono">
              <span>{summary.enabledCount}</span>
              <span className="text-xs font-normal text-muted-foreground">/ {summary.total}</span>
            </span>
          }
          hint={`本地 ${summary.localCount} · DSH ${summary.dshCount}`}
          icon={<CalendarCheckIcon size={15} />}
        />
        <KpiCard
          label="待处理巡检结果"
          value={<span className="font-mono">{resultCounts.pendingCount}</span>}
          hint={`已处理 ${resultCounts.handledCount} 条`}
          tone={resultCounts.pendingCount > 0 ? "warning" : "default"}
          onClick={() => {
            setActiveTab("results");
            setResultsState("pending");
          }}
        />
        <KpiCard
          label="静默正常归档"
          value={<span className="font-mono">{resultCounts.silentCount}</span>}
          hint="无异常自动静默记录"
          tone="success"
        />
        <KpiCard
          label="DSH 同步状态"
          value={
            <span className="text-sm font-medium">
              {dshSynced ? `已同步 (${summary.dshCount})` : "仅本地引擎"}
            </span>
          }
          hint={dshSynced ? "支持双引擎统一调度" : "当前运行于本地 Cron 引擎"}
          tone={dshSynced ? "success" : "default"}
        />
      </KpiStrip>

      {dshError && !dshSynced && (
        <Alert variant="default">
          <AlertDescription className="text-xs text-muted-foreground">{dshError}</AlertDescription>
        </Alert>
      )}

      {/* Main Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(String(v))}
        className="flex min-h-0 flex-1 flex-col gap-3"
      >
        <ToolbarBar
          className="border-b border-border pb-2.5"
          left={
            <TabsList>
              <TabsTrigger value="results">
                <span>巡检结果收件箱</span>
                {resultCounts.pendingCount > 0 && (
                  <Badge variant="warning" className="ml-1.5 h-4 px-1.5 text-[10px]">
                    {resultCounts.pendingCount}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="schedules">
                <span>定时计划管理</span>
                <span className="ml-1.5 font-mono text-[11px] opacity-70 tabular-nums">
                  {schedules.length}
                </span>
              </TabsTrigger>
            </TabsList>
          }
          right={
            activeTab === "results" ? (
              <>
                <SegmentedControl
                  size="sm"
                  value={resultsState}
                  onValueChange={(v: any) => {
                    if (v === "pending" || v === "handled" || v === "all") setResultsState(v);
                  }}
                >
                  <SegmentedControlItem value="pending">
                    待处理 ({resultCounts.pendingCount})
                  </SegmentedControlItem>
                  <SegmentedControlItem value="handled">
                    已处理 ({resultCounts.handledCount})
                  </SegmentedControlItem>
                  <SegmentedControlItem value="all">全部</SegmentedControlItem>
                </SegmentedControl>

                <Select
                  value={resultsStatus}
                  onValueChange={(v) => setResultsStatus((v as any) || "all")}
                >
                  <SelectTrigger size="sm" className="w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      <SelectItem value="all">全部状态</SelectItem>
                      <SelectItem value="completed">执行成功</SelectItem>
                      <SelectItem value="failed">执行失败</SelectItem>
                    </SelectList>
                  </SelectContent>
                </Select>

                <div className="relative w-48">
                  <MagnifyingGlassIcon
                    size={14}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    size="sm"
                    placeholder="搜索结果摘要..."
                    value={resultsSearch}
                    onChange={(e) => setResultsSearch(e.target.value)}
                    className="pl-8"
                  />
                </div>
              </>
            ) : undefined
          }
        />

        {/* ================================================================ */}
        {/* TAB 1: PATROL RESULTS INBOX                                      */}
        {/* ================================================================ */}
        <TabsContent value="results" className="min-h-0 flex-1 overflow-y-auto pb-6">
          {loading || (resultsLoading && results.length === 0) ? (
            <LoadingGrid count={4} />
          ) : results.length === 0 ? (
            <EmptyBlock
              icon={<CheckCircleIcon size={24} />}
              title={resultsState === "pending" ? "暂无待处理的巡检结果" : "没有符合条件的巡检记录"}
              description="定时任务执行后产生的异常告警与定时汇报会自动汇聚到这里"
            />
          ) : (
            <SectionCard flush>
              <div className="divide-y divide-border border-b border-border">
                {results.map((item) => {
                  const badge = outcomeBadge(item);
                  const snippet = String(item.error || item.summary || item.answer || "")
                    .replace(/^\[(?:ALL_CLEAR|ISSUE_FOUND)\]\s*/i, "")
                    .replace(/\s+/g, " ")
                    .trim();
                  const isUnread = Boolean(item.isPending || item.isUnread);

                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "flex flex-col gap-2.5 px-2 py-3 transition-colors hover:bg-muted/30 sm:flex-row sm:items-start sm:justify-between",
                        isUnread && "bg-muted/20"
                      )}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {isUnread && <Dot tone="warning" size="sm" />}
                          <button
                            type="button"
                            onClick={() => void handleOpenReport(item)}
                            className="truncate text-left text-sm font-semibold text-foreground hover:underline"
                          >
                            {item.scheduleName || item.title || "定时任务"}
                          </button>
                          <StatusPill status={badge.variant} label={badge.label} />
                          {item.model && (
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {item.model}
                            </span>
                          )}
                        </div>

                        {snippet && (
                          <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                            {snippet}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                          {item.startedAt && <span>执行于 {fmtDate(item.startedAt)}</span>}
                          {item.durationMs != null && item.durationMs > 0 && (
                            <span>· 耗时 {fmtDuration(Math.round(item.durationMs / 1000))}</span>
                          )}
                          {item.alertEmailStatus && (
                            <span>· 邮件：{item.alertEmailStatus}</span>
                          )}
                          {item.followupRoomId && (
                            <Badge variant="info" rounded="default" className="text-[10px]">
                              已关联跟进会话
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button variant="outline" size="xs" onClick={() => void handleOpenReport(item)}>
                          <EyeIcon size={13} />
                          <span>查看报告</span>
                        </Button>
                        <Button
                          variant={item.followupRoomId ? "secondary" : "default"}
                          size="xs"
                          busy={busyKey === `followup-${item.id}`}
                          onClick={() => void handleStartSessionFromResult(item)}
                        >
                          <ChatCircleDotsIcon size={13} />
                          <span>{item.followupRoomId ? "打开跟进会话" : "基于此结果开启会话"}</span>
                        </Button>
                        {isUnread ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            busy={busyKey === `seen-${item.id}`}
                            onClick={() => void handleMarkSeen(item, true)}
                          >
                            <CheckCircleIcon size={13} />
                            <span>已读</span>
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="xs"
                            busy={busyKey === `seen-${item.id}`}
                            onClick={() => void handleMarkSeen(item, false)}
                          >
                            <ArrowCounterClockwiseIcon size={13} />
                            <span>标为未读</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          )}
        </TabsContent>

        {/* ================================================================ */}
        {/* TAB 2: SCHEDULES MANAGEMENT                                      */}
        {/* ================================================================ */}
        <TabsContent value="schedules" className="min-h-0 flex-1 overflow-y-auto pb-6">
          {loading ? (
            <LoadingGrid count={4} />
          ) : schedules.length === 0 ? (
            <EmptyBlock
              icon={<CalendarCheckIcon size={24} />}
              title="还没有创建任何定时任务"
              description="创建一个定时巡检或定时汇总计划，让 AI 在后台自动执行并沉淀结果"
              action={
                <Button size="sm" onClick={openCreateModal}>
                  <PlusIcon size={14} />
                  <span>新建定时任务</span>
                </Button>
              }
            />
          ) : (
            <SectionCard flush>
              <div className="overflow-x-auto border-b border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>计划名称与目标</TableHead>
                      <TableHead>触发规则</TableHead>
                      <TableHead>通知策略</TableHead>
                      <TableHead>最近执行 / 下次触发</TableHead>
                      <TableHead className="w-16 text-center">启用</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {schedules.map((item) => {
                      const targetLabel =
                        item.targetType === "room_message"
                          ? `${roomNameMap.get(item.roomId || "") || item.roomId || "主助理"} · ${roleNameMap.get(item.roleId || "") || item.roleId || "chief"}`
                          : `${item.targetType || "dsh"} · ${roleNameMap.get(item.roleId || "") || item.roleId || "chief"}`;

                      return (
                        <TableRow key={`${item.engine}-${item.id}`}>
                          <TableCell className="max-w-[280px]">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-foreground">{item.name}</span>
                              <Badge
                                variant={item.engine === "dsh" ? "info" : "secondary"}
                                rounded="default"
                                className="text-[10px]"
                              >
                                {item.engine === "dsh" ? "DSH" : "本地"}
                              </Badge>
                              {(item.unreadRunCount || 0) > 0 && (
                                <Badge variant="warning" className="h-4 px-1.5 text-[10px]">
                                  {item.unreadRunCount} 未读
                                </Badge>
                              )}
                            </div>
                            <div className="mt-0.5 truncate text-xs text-muted-foreground">
                              {targetLabel}
                            </div>
                          </TableCell>

                          <TableCell className="whitespace-nowrap font-mono text-xs text-foreground">
                            {formatScheduleRule(item)}
                          </TableCell>

                          <TableCell className="whitespace-nowrap">
                            <Badge
                              variant={item.notifyPolicy === "only_on_issue" ? "outline" : "secondary"}
                              rounded="default"
                            >
                              {item.notifyPolicy === "only_on_issue" ? "仅异常告警" : "每次通知"}
                            </Badge>
                          </TableCell>

                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                            <div>
                              上次：
                              {item.lastRunAt ? (
                                <span className="text-foreground">{fmtRelative(item.lastRunAt)}</span>
                              ) : (
                                "—"
                              )}
                              {item.lastStatus && (
                                <span
                                  className={cn(
                                    "ml-1",
                                    item.lastStatus === "failed"
                                      ? "text-destructive-soft-foreground"
                                      : "text-success-soft-foreground"
                                  )}
                                >
                                  ({item.lastStatus})
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px]">
                              下次：{item.nextRunAt ? fmtDate(item.nextRunAt) : "—"}
                            </div>
                          </TableCell>

                          <TableCell className="text-center">
                            <Switch
                              size="sm"
                              checked={Boolean(item.enabled)}
                              disabled={busyKey === `toggle-${item.id}`}
                              onCheckedChange={(checked) => void handleToggleSchedule(item, Boolean(checked))}
                              aria-label={`切换 ${item.name} 启用状态`}
                            />
                          </TableCell>

                          <TableCell className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="立即执行一次"
                                busy={busyKey === `run-${item.id}`}
                                onClick={() => void handleRunNow(item)}
                              >
                                <PlayIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="查看执行历史"
                                onClick={() => void handleOpenHistory(item)}
                              >
                                <ClockCounterClockwiseIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="编辑计划"
                                onClick={() => openEditModal(item)}
                              >
                                <PencilSimpleIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="删除计划"
                                onClick={() => setDeleteTarget(item)}
                              >
                                <TrashIcon size={14} className="text-destructive" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </SectionCard>
          )}
        </TabsContent>
      </Tabs>

      {/* ================================================================== */}
      {/* DIALOG: Create / Edit Schedule                                     */}
      {/* ================================================================== */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{form.id ? "编辑定时任务" : "新建定时任务"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveSchedule}>
            <DialogBody className="max-h-[70vh] space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>任务名称</Label>
                  <Input
                    size="sm"
                    placeholder="例如：每日凌晨 PVE 与反代服务健康巡检"
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>调度引擎</Label>
                  <Select
                    value={form.engine}
                    disabled={Boolean(form.id)}
                    onValueChange={(v) => setForm((f) => ({ ...f, engine: v === "dsh" ? "dsh" : "local" }))}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="local">本地增强引擎</SelectItem>
                        <SelectItem value="dsh">DSH 原生计划</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>触发频率</Label>
                  <Select
                    value={form.scheduleType}
                    onValueChange={(v) =>
                      setForm((f) => ({ ...f, scheduleType: (v as ScheduleFormState["scheduleType"]) || "daily" }))
                    }
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="daily">每天</SelectItem>
                        <SelectItem value="weekdays">工作日（周一至周五）</SelectItem>
                        <SelectItem value="weekly">每周指定星期</SelectItem>
                        <SelectItem value="interval">固定间隔（分钟）</SelectItem>
                        <SelectItem value="cron">Cron 表达式</SelectItem>
                        <SelectItem value="once">单次定时</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                {form.scheduleType === "cron" ? (
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label>5 段 Cron 表达式（上海时区）</Label>
                    <Input
                      size="sm"
                      placeholder="0 9 * * *"
                      className="font-mono"
                      value={form.cronExpr}
                      onChange={(e) => setForm((f) => ({ ...f, cronExpr: e.target.value }))}
                    />
                  </div>
                ) : form.scheduleType === "interval" ? (
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label>间隔分钟数（1 ~ 10080）</Label>
                    <Input
                      size="sm"
                      type="number"
                      min={1}
                      max={10080}
                      value={String(form.intervalMinutes)}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, intervalMinutes: Math.max(1, Number(e.target.value) || 60) }))
                      }
                    />
                  </div>
                ) : (
                  <>
                    {form.scheduleType === "weekly" && (
                      <div className="space-y-1.5">
                        <Label>星期几</Label>
                        <Select
                          value={String(form.weekday)}
                          onValueChange={(v) => setForm((f) => ({ ...f, weekday: Number(v ?? 1) }))}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              {WEEKDAY_LABELS.map((lbl, idx) => (
                                <SelectItem key={idx} value={String(idx)}>
                                  {lbl}
                                </SelectItem>
                              ))}
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    {form.scheduleType === "once" && (
                      <div className="space-y-1.5">
                        <Label>执行日期</Label>
                        <Input
                          size="sm"
                          type="date"
                          value={form.dateYmd}
                          onChange={(e) => setForm((f) => ({ ...f, dateYmd: e.target.value }))}
                        />
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <Label>执行时间（HH:mm）</Label>
                      <Input
                        size="sm"
                        type="time"
                        value={form.timeHm}
                        onChange={(e) => setForm((f) => ({ ...f, timeHm: e.target.value }))}
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>执行会话</Label>
                  <Select
                    value={form.roomId}
                    onValueChange={(v) => setForm((f) => ({ ...f, roomId: String(v || "room-assistant-main") }))}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue placeholder="选择房间" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {rooms.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.name}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>执行角色</Label>
                  <Select
                    value={form.roleId}
                    onValueChange={(v) => setForm((f) => ({ ...f, roleId: String(v || "chief") }))}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {roles
                          .filter((r) => r.enabled !== false)
                          .map((r) => (
                            <SelectItem key={r.id} value={r.id}>
                              {r.name}
                            </SelectItem>
                          ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>通知策略</Label>
                  <Select
                    value={form.notifyPolicy}
                    onValueChange={(v) =>
                      setForm((f) => ({ ...f, notifyPolicy: v === "always" ? "always" : "only_on_issue" }))
                    }
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="only_on_issue">仅异常告警（静默巡检）</SelectItem>
                        <SelectItem value="always">每次都产生未读汇报</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>模型覆盖（可选）</Label>
                  <Select
                    value={form.model}
                    onValueChange={(v) => setForm((f) => ({ ...f, model: String(v || "auto") }))}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue placeholder="自动路由" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="auto">跟随角色 / 自动路由</SelectItem>
                        {models
                          .filter((m) => m.available !== false && m.enabled !== false)
                          .slice(0, 30)
                          .map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.label || m.name || m.id}
                            </SelectItem>
                          ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>思考深度</Label>
                  <Select
                    value={form.effort}
                    onValueChange={(v) =>
                      setForm((f) => ({ ...f, effort: (v as ScheduleFormState["effort"]) || "medium" }))
                    }
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="low">低 (low)</SelectItem>
                        <SelectItem value="medium">中 (medium)</SelectItem>
                        <SelectItem value="high">高 (high)</SelectItem>
                        <SelectItem value="xhigh">极高 (xhigh)</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>告警收件邮箱（可选）</Label>
                  <Input
                    size="sm"
                    placeholder="留空则使用全局默认"
                    value={form.alertEmail}
                    onChange={(e) => setForm((f) => ({ ...f, alertEmail: e.target.value }))}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>定时执行提示词 / 巡检目标 (Goal)</Label>
                <Textarea
                  placeholder="描述巡检检查项、分析范围和输出格式要求..."
                  value={form.goal}
                  onChange={(e) => setForm((f) => ({ ...f, goal: e.target.value }))}
                  rows={5}
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setEditorOpen(false)}>
                取消
              </Button>
              <Button type="submit" size="sm" busy={saving} disabled={!form.name.trim() || !form.goal.trim()}>
                {form.id ? "保存修改" : "创建计划"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* DIALOG: Schedule Run History                                       */}
      {/* ================================================================== */}
      <Dialog open={Boolean(historyTarget)} onOpenChange={(o) => !o && setHistoryTarget(null)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-8">
              <ClockCounterClockwiseIcon size={17} className="text-muted-foreground" />
              <span className="truncate">执行历史 · {historyTarget?.name}</span>
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="max-h-[65vh] overflow-y-auto">
            {historyLoading ? (
              <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
                <Spinner className="mr-2" />
                <span>正在加载执行记录...</span>
              </div>
            ) : historyRuns.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted-foreground">该计划暂无执行记录</div>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border">
                {historyRuns.map((run) => {
                  const badge = outcomeBadge(run);
                  return (
                    <div
                      key={run.id}
                      className="flex items-center justify-between gap-3 p-3 transition-colors hover:bg-muted/30"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={badge.variant} rounded="default">
                            {badge.label}
                          </Badge>
                          <span className="text-xs font-medium text-foreground tabular-nums">
                            {run.startedAt ? fmtDate(run.startedAt) : "—"}
                          </span>
                          {run.durationMs != null && run.durationMs > 0 && (
                            <span className="text-[11px] text-muted-foreground tabular-nums">
                              耗时 {fmtDuration(Math.round(run.durationMs / 1000))}
                            </span>
                          )}
                        </div>
                        {(run.summary || run.error) && (
                          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                            {run.error || run.summary}
                          </p>
                        )}
                      </div>
                      <Button variant="outline" size="xs" onClick={() => void handleOpenReport(run)}>
                        查看报告
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* DIALOG: Full Schedule Run Report Viewer                            */}
      {/* ================================================================== */}
      <Dialog open={Boolean(reportViewer)} onOpenChange={(o) => !o && setReportViewer(null)}>
        <DialogContent size="xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2 pr-8">
              <span className="truncate">
                {reportViewer?.detail?.scheduleName ||
                  reportViewer?.item.scheduleName ||
                  reportViewer?.item.title ||
                  "执行报告"}
              </span>
              {reportViewer && (
                <Badge variant={outcomeBadge(reportViewer.detail || reportViewer.item).variant} rounded="default">
                  {outcomeBadge(reportViewer.detail || reportViewer.item).label}
                </Badge>
              )}
            </DialogTitle>
          </DialogHeader>

          <DialogBody className="max-h-[68vh] space-y-4 overflow-y-auto">
            {reportViewer?.loading ? (
              <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
                <Spinner className="mr-2" />
                <span>正在加载完整巡检报告...</span>
              </div>
            ) : reportViewer?.detail ? (
              <>
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground tabular-nums">
                  {reportViewer.detail.startedAt && (
                    <span>触发时间：{fmtDate(reportViewer.detail.startedAt)}</span>
                  )}
                  {reportViewer.detail.durationMs != null && reportViewer.detail.durationMs > 0 && (
                    <span>· 耗时：{fmtDuration(Math.round(reportViewer.detail.durationMs / 1000))}</span>
                  )}
                  {reportViewer.detail.model && (
                    <span className="font-mono">· 模型：{reportViewer.detail.model}</span>
                  )}
                </div>

                {reportViewer.detail.error && (
                  <Alert variant="destructive">
                    <WarningCircleIcon size={16} />
                    <AlertDescription className="font-mono text-xs">
                      {reportViewer.detail.error}
                    </AlertDescription>
                  </Alert>
                )}

                <RichMessageRenderer
                  content={String(
                    reportViewer.detail.answer || reportViewer.detail.summary || "无正文输出"
                  )}
                  stripSkills={false}
                />

                {Array.isArray(reportViewer.detail.traces) && reportViewer.detail.traces.length > 0 && (
                  <Collapsible className="border-y border-border">
                    <CollapsibleTrigger className="flex w-full items-center justify-between py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                      <span className="flex items-center gap-1.5">
                        <WrenchIcon size={13} />
                        <span>执行轨迹与工具调用 ({reportViewer.detail.traces.length} 步)</span>
                      </span>
                      <CollapsibleChevron />
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <div className="divide-y divide-border border-t border-border">
                        {reportViewer.detail.traces.map((tr, idx) => (
                          <div key={idx} className="py-2 text-xs">
                            <div className="font-mono font-medium text-foreground">
                              {tr.title || tr.tool || tr.kind || "step"}
                            </div>
                            {(tr.output || tr.detail || tr.summary) && (
                              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">
                                {tr.output || tr.detail || tr.summary}
                              </pre>
                            )}
                          </div>
                        ))}
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                )}
              </>
            ) : null}
          </DialogBody>

          <DialogFooter>
            {reportViewer && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleMarkSeen(reportViewer.item, true)}
                >
                  <CheckCircleIcon size={14} />
                  <span>标记已读</span>
                </Button>
                <Button
                  size="sm"
                  busy={busyKey === `followup-${reportViewer.item.id}`}
                  onClick={() => void handleStartSessionFromResult(reportViewer.detail || reportViewer.item)}
                >
                  <ChatCircleDotsIcon size={14} />
                  <span>
                    {(reportViewer.detail || reportViewer.item).followupRoomId
                      ? "打开跟进会话"
                      : "基于此结果开启会话"}
                  </span>
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* CONFIRM DIALOG: Delete Schedule                                    */}
      {/* ================================================================== */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(o) => {
          if (!o && !deleting) setDeleteTarget(null);
        }}
        title="删除定时任务"
        description={`确定要删除定时任务「${deleteTarget?.name || ""}」吗？删除后将不再按计划自动触发。`}
        confirmLabel={deleting ? "删除中..." : "确认删除"}
        destructive
        busy={deleting}
        onConfirm={handleConfirmDelete}
      />
    </PageFrame>
  );
}
