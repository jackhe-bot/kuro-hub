import React, { useMemo, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtBytes, fmtRelative } from "@/lib/format";
import { RichMessageRenderer } from "@/components/rich-message-renderer";
import {
  Badge,
  Button,
  Checkbox,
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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Label,
  Progress,
  ProgressIndicator,
  ProgressTrack,
  Select,
  SelectContent,
  SelectItem,
  SelectList,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  cn,
} from "@/components/ui";
import {
  ArrowCounterClockwiseIcon,
  ArrowRightIcon,
  ArrowSquareOutIcon,
  BrainIcon,
  CheckCircleIcon,
  CheckIcon,
  CheckSquareIcon,
  DownloadSimpleIcon,
  EyeIcon,
  FileArchiveIcon,
  FileCodeIcon,
  FileTextIcon,
  GitBranchIcon,
  ImageIcon,
  ListChecksIcon,
  NotePencilIcon,
  PlusIcon,
  PushPinIcon,
  RobotIcon,
  ShieldWarningIcon,
  TrashIcon,
  WrenchIcon,
  XCircleIcon,
  XIcon,
} from "@phosphor-icons/react";

// =============================================================================
// Shared Agent Chat Types (exported for AgentChatView & SchedulesView)
// =============================================================================

export interface ChatRole {
  id: string;
  name: string;
  title?: string;
  description?: string;
  emoji?: string;
  enabled?: boolean;
  effectiveModel?: string;
  model?: string;
  thoughtLevel?: string;
}

export interface ChatModel {
  id: string;
  name?: string;
  label?: string;
  provider?: string;
  source?: string;
  enabled?: boolean;
  available?: boolean;
  efforts?: string[];
}

export interface ChatSkill {
  id: string;
  command: string;
  name: string;
  description?: string;
  prompt?: string;
  enabled?: boolean;
  category?: string;
}

export interface ChatRoom {
  id: string;
  name: string;
  description?: string;
  kind?: "assistant" | "channel" | "dm" | "subagent" | string;
  origin?: string;
  defaultRoleId?: string;
  memberRoleIds?: string[];
  parentRoomId?: string;
  spawnedByMsgId?: string;
  sessionGroupId?: string;
  archived?: boolean;
  pinned?: boolean;
  settled?: boolean;
  modelOverride?: string;
  permissionMode?: "full_access" | "sandbox" | string;
  unreadCount?: number;
  runningCount?: number;
  runningChildSubagentCount?: number;
  subagentSource?: "kuro_native" | "acp_observed" | string;
  subagentState?: string;
  subagentSummary?: string;
  subagentRoleKey?: string;
  ownerRoleId?: string;
  reuseCount?: number;
  updatedAt?: string;
  createdAt?: string;
}

export interface MessageTrace {
  id?: string;
  type?: string;
  kind?: string;
  tool?: string;
  name?: string;
  title?: string;
  label?: string;
  status?: string;
  args?: any;
  output?: string;
  detail?: string;
  summary?: string;
  text?: string;
  content?: string;
  durationMs?: number;
  at?: string;
}

export interface DotReportItem {
  itemKey: string;
  title?: string;
  summary?: string;
  detail?: string;
  severity?: string;
  source?: string;
  sourceLabel?: string;
  time?: string;
  occurredAt?: string;
  triageLevel?: string;
  notificationKey?: string;
}

export interface DotReportPayload {
  kind?: string;
  title?: string;
  headline?: string;
  summary?: string;
  source?: string;
  sourceLabel?: string;
  severity?: string;
  target?: string;
  channel?: string;
  occurredAt?: string;
  occurredAtLocal?: string;
  occurrenceCount?: number;
  items?: DotReportItem[];
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderType: "user" | "agent" | "divider" | string;
  senderId?: string;
  senderName?: string;
  roleId?: string;
  content: string;
  status?: string;
  replyToMsgId?: string;
  replyToMessageIds?: string[];
  replyQuote?: {
    id?: string;
    senderName?: string;
    excerpt?: string;
    content?: string;
  } | null;
  replyToSnapshots?: Array<{
    id?: string;
    senderName?: string;
    excerpt?: string;
    content?: string;
  }>;
  routeMode?: string;
  routeReason?: string;
  dshTaskId?: string;
  traces?: MessageTrace[];
  thinkingText?: string;
  approval?: {
    state?: string;
    reason?: string;
    risk?: string;
    tool?: string;
    command?: string;
    digest?: string;
    scope?: string;
    decidedBy?: string;
    decidedAt?: string;
    pendingAction?: any;
    [k: string]: any;
  } | null;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cachedTokens?: number;
    model?: string;
    [k: string]: any;
  } | null;
  modelUsed?: string;
  thoughtLevel?: string;
  uiBlocks?: any[];
  spawnedChannel?: {
    roomId: string;
    name?: string;
    archived?: boolean;
  } | null;
  meta?: {
    attachments?: any[];
    uiBlocks?: any[];
    workflow?: {
      batchId?: string;
      status?: string;
      goal?: string;
      currentStepIndex?: number;
      pendingApproval?: {
        risk?: string;
        reason?: string;
        stepId?: string;
        roleId?: string;
      };
      steps?: Array<{
        stepId?: string;
        stepIndex?: number;
        title?: string;
        goal?: string;
        status?: string;
        roleId?: string;
        roles?: string[];
        workerMsgIds?: string[];
        failedWorkerMsgIds?: string[];
        error?: string;
      }>;
    };
    collabStage?: string;
    collabBatchId?: string;
    collabPlanMsgId?: string;
    pendingApproval?: any;
    pendingApprovalDecision?: any;
    secretRequest?: any;
    dotReport?: DotReportPayload;
    dotReportItemStates?: Record<string, { status: string; at?: string }>;
    liveThought?: string;
    liveStage?: string;
    modelUsed?: string;
    acpModel?: string;
    segmentTitle?: string;
    segmentMessageCount?: number;
    spawnedSubagent?: {
      subagentId?: string;
      name?: string;
      roleId?: string;
      state?: string;
      latestStep?: string;
    };
    syncedFromSubagent?: {
      subagentId?: string;
      subagentName?: string;
      roleName?: string;
      summary?: string;
    };
    [k: string]: any;
  } | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ChatTodo {
  id: string;
  roomId: string;
  messageId?: string;
  title: string;
  status: "todo" | "in_progress" | "done" | "blocked" | string;
  assigneeRoleId?: string;
  assigneeName?: string;
  sortOrder?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface ChatArtifact {
  id: string;
  roomId?: string;
  roomTitle?: string;
  messageId?: string;
  roleId?: string;
  roleName?: string;
  source?: string;
  category?: string;
  title: string;
  filename?: string;
  ext?: string;
  mimeType?: string;
  sizeBytes?: number;
  summary?: string;
  excerpt?: string;
  content?: string;
  previewUrl?: string;
  pinned?: boolean;
  exportedNoteId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface VaultSecretRequest {
  id: string;
  secretKey: string;
  mode?: "create" | "update" | string;
  label?: string;
  category?: string;
  targetHost?: string;
  reason?: string;
  riskLevel?: string;
  roomId?: string;
  messageId?: string;
  status?: string;
  createdAt?: string;
}

export interface MissionDeckPanelProps {
  room: ChatRoom | null;
  messages: ChatMessage[];
  roles: ChatRole[];
  subagents: ChatRoom[];
  artifacts: ChatArtifact[];
  todos: ChatTodo[];
  models?: ChatModel[];
  onOpenRoom?: (roomId: string) => void;
  onRefreshRoom?: () => void | Promise<void>;
  onTodosChange?: (todos: ChatTodo[]) => void;
  onMessageUpdated?: (msg: ChatMessage) => void;
  onClose?: () => void;
  className?: string;
}

// =============================================================================
// Helpers
// =============================================================================

const BUILTIN_ROLE_NAMES: Record<string, string> = {
  chief: "群管家",
  operator: "运维专员",
  guardian: "安全官",
  developer: "开发员",
  analyst: "分析师",
  creator: "创作者",
  secretary: "秘书",
  researcher: "研究员",
  architect: "架构师",
  qa: "测试官",
  reviewer: "自动审核员",
  office: "办公助理",
};

function getRoleDisplayName(roleId: string | undefined, roles: ChatRole[], fallback?: string): string {
  const rid = String(roleId || "").trim();
  const found = roles.find((r) => r.id === rid);
  return found?.name || fallback || BUILTIN_ROLE_NAMES[rid] || rid || "协作成员";
}

function fmtTokensShort(n?: number | null): string {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return "";
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.round(num));
}

function extractThoughtsAndTools(msg: ChatMessage) {
  const traces = Array.isArray(msg.traces) ? msg.traces : [];
  const thoughts: string[] = [];
  const tools: Array<{ name: string; status: string; detail: string; at?: string }> = [];

  for (const tr of traces) {
    if (!tr || typeof tr !== "object") continue;
    const kind = String(tr.type || tr.kind || "").toLowerCase();
    if (kind === "thought" || kind === "thinking" || kind === "reasoning") {
      const t = String(tr.detail || tr.output || tr.summary || tr.text || tr.title || "").trim();
      if (t) thoughts.push(t);
      continue;
    }
    if (kind === "progress") continue;
    const name = String(tr.title || tr.label || tr.tool || tr.name || "工具调用").trim();
    const detail = String(tr.output || tr.detail || tr.summary || "").trim();
    const st = String(tr.status || "completed").toLowerCase();
    tools.push({ name, status: st, detail, at: tr.at });
  }
  const live = String(msg.thinkingText || msg.meta?.liveThought || "").trim();
  if (live && !thoughts.includes(live)) thoughts.push(live);

  return { thoughtText: thoughts.join("\n\n").trim(), tools };
}

function statusToTone(status?: string): "success" | "warning" | "destructive" | "info" | "neutral" {
  const s = String(status || "").toLowerCase();
  if (s === "completed" || s === "done" || s === "ok" || s === "standby") return "success";
  if (s === "running" || s === "queued" || s === "in_progress") return "info";
  if (s === "approval_required" || s === "waiting_approval" || s === "awaiting_user_approval" || s === "alert") {
    return "warning";
  }
  if (s === "failed" || s === "error" || s === "blocked" || s === "cancelled" || s === "timeout" || s === "denied") {
    return "destructive";
  }
  return "neutral";
}

function statusLabelCn(status?: string): string {
  const s = String(status || "").toLowerCase();
  switch (s) {
    case "running":
    case "in_progress":
      return "执行中";
    case "queued":
      return "排队中";
    case "completed":
    case "done":
      return "已完成";
    case "standby":
      return "待命";
    case "awaiting_user_approval":
    case "approval_required":
    case "waiting_approval":
      return "待确认";
    case "failed":
    case "error":
      return "失败";
    case "blocked":
      return "受阻";
    case "cancelled":
      return "已中止";
    case "denied":
      return "已拒绝";
    default:
      return "待开始";
  }
}

function todoStatusBadge(status: string): { label: string; variant: "secondary" | "info" | "success" | "destructive" } {
  switch (status) {
    case "done":
      return { label: "已完成", variant: "success" };
    case "in_progress":
      return { label: "进行中", variant: "info" };
    case "blocked":
      return { label: "受阻", variant: "destructive" };
    default:
      return { label: "待办", variant: "secondary" };
  }
}

// =============================================================================
// MissionDeckPanel Component
// =============================================================================

export function MissionDeckPanel({
  room,
  messages,
  roles,
  subagents,
  artifacts,
  todos,
  models = [],
  onOpenRoom,
  onRefreshRoom,
  onTodosChange,
  onMessageUpdated,
  onClose,
  className,
}: MissionDeckPanelProps) {
  const { pushToast } = useApp();
  const [tab, setTab] = useState("overview");

  // Todo creation state
  const [newTodoTitle, setNewTodoTitle] = useState("");
  const [addingTodo, setAddingTodo] = useState(false);

  // Spawn Subagent modal state
  const [spawnOpen, setSpawnOpen] = useState(false);
  const [spawnRoleId, setSpawnRoleId] = useState("developer");
  const [spawnTitle, setSpawnTitle] = useState("");
  const [spawnPrompt, setSpawnPrompt] = useState("");
  const [spawnModel, setSpawnModel] = useState("auto");
  const [spawning, setSpawning] = useState(false);

  // Artifact preview modal state
  const [previewArt, setPreviewArt] = useState<{
    artifact: ChatArtifact;
    textContent: string | null;
    loading: boolean;
  } | null>(null);

  // Action loading trackers
  const [busyKey, setBusyKey] = useState<string>("");

  // Active segment messages (after latest divider)
  const activeMessages = useMemo(() => {
    let lastDivIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].senderType === "divider") {
        lastDivIdx = i;
        break;
      }
    }
    return lastDivIdx >= 0 ? messages.slice(lastDivIdx + 1) : messages;
  }, [messages]);

  // Latest workflow plan message
  const activePlanMsg = useMemo(() => {
    for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
      const m = activeMessages[i];
      if (
        m.senderType === "agent" &&
        (m.routeMode === "steward_plan" || m.meta?.collabStage === "plan") &&
        Array.isArray(m.meta?.workflow?.steps) &&
        m.meta!.workflow!.steps!.length > 0
      ) {
        return m;
      }
    }
    return null;
  }, [activeMessages]);

  // Live agent collaboration turns grouped by role
  const roleTurnGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        roleId: string;
        roleName: string;
        messages: ChatMessage[];
        latestStatus: string;
        totalTokens: number;
        toolCount: number;
      }
    >();
    const agentMsgs = activeMessages.filter((m) => m.senderType === "agent");
    for (const m of agentMsgs) {
      const rid = m.roleId || m.senderId || "chief";
      const rname = getRoleDisplayName(rid, roles, m.senderName);
      const { tools } = extractThoughtsAndTools(m);
      const tok = Number(m.usage?.totalTokens || 0);
      const existing = map.get(rid);
      if (existing) {
        existing.messages.push(m);
        existing.latestStatus = m.status || existing.latestStatus;
        existing.totalTokens += tok;
        existing.toolCount += tools.length;
      } else {
        map.set(rid, {
          roleId: rid,
          roleName: rname,
          messages: [m],
          latestStatus: m.status || "completed",
          totalTokens: tok,
          toolCount: tools.length,
        });
      }
    }
    return [...map.values()];
  }, [activeMessages, roles]);

  // Dot Report structured cards in active messages
  const dotReportMessages = useMemo(
    () =>
      activeMessages
        .filter((m) => m.senderType === "agent" && m.meta?.dotReport && typeof m.meta.dotReport === "object")
        .slice(-5)
        .reverse(),
    [activeMessages]
  );

  // Todos stats
  const doneTodosCount = useMemo(() => todos.filter((t) => t.status === "done").length, [todos]);
  const todoPct = todos.length > 0 ? Math.round((doneTodosCount / todos.length) * 100) : 0;

  // =========================================================================
  // Handlers
  // =========================================================================

  async function handleWorkflowDecision(decision: "approve" | "reject") {
    if (!room || !activePlanMsg) return;
    const key = `wf-${decision}`;
    setBusyKey(key);
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(room.id)}/workflow/decide`, {
        decision,
        batchId: activePlanMsg.meta?.workflow?.batchId || activePlanMsg.meta?.collabBatchId || "",
        messageId: activePlanMsg.id,
      });
      pushToast(decision === "approve" ? "已批准红线步骤，流程继续执行" : "已拒绝该红线步骤", "success");
      await onRefreshRoom?.();
    } catch (e: any) {
      pushToast(e?.message || "操作失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleRetryWorkflowStep(step: { stepId?: string; stepIndex?: number; roleId?: string; roles?: string[] }) {
    if (!room || !activePlanMsg) return;
    const key = `retry-${step.stepId || step.stepIndex}`;
    setBusyKey(key);
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(room.id)}/workflow/retry-step`, {
        batchId: activePlanMsg.meta?.workflow?.batchId || activePlanMsg.meta?.collabBatchId || "",
        stepId: step.stepId || "",
        stepIndex: step.stepIndex,
        roleId: step.roleId || step.roles?.[0] || "",
      });
      pushToast("已重新派发该协作步骤", "success");
      await onRefreshRoom?.();
    } catch (e: any) {
      pushToast(e?.message || "重试步骤失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleDotReportAction(
    msgId: string,
    resolution: "done" | "dismissed" | "reopen",
    opts: { itemKey?: string; all?: boolean }
  ) {
    const key = `dot-${msgId}-${opts.all ? "all" : opts.itemKey}-${resolution}`;
    setBusyKey(key);
    try {
      const res = await apiPost<{ ok: boolean; message?: ChatMessage }>(
        `/api/agent-chat/messages/${encodeURIComponent(msgId)}/report-item-action`,
        {
          resolution,
          ...(opts.all ? { all: true } : { itemKey: opts.itemKey }),
        }
      );
      if (res?.message) {
        onMessageUpdated?.(res.message);
      } else {
        await onRefreshRoom?.();
      }
      pushToast(
        resolution === "done" ? "已标记为已处理" : resolution === "dismissed" ? "已忽略该项" : "已重新打开",
        "success"
      );
    } catch (e: any) {
      pushToast(e?.message || "更新情报卡状态失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleSpawnSubagent(e: React.FormEvent) {
    e.preventDefault();
    if (!room) return;
    if (!spawnPrompt.trim()) {
      pushToast("请输入子代理任务指令", "warning");
      return;
    }
    setSpawning(true);
    try {
      const res = await apiPost<{ ok: boolean; subagent?: ChatRoom }>(
        `/api/agent-chat/rooms/${encodeURIComponent(room.id)}/subagents`,
        {
          roleId: spawnRoleId,
          title: spawnTitle.trim(),
          prompt: spawnPrompt.trim(),
          modelOverride: spawnModel === "auto" ? "" : spawnModel,
        }
      );
      setSpawnOpen(false);
      setSpawnTitle("");
      setSpawnPrompt("");
      pushToast(`已派发子代理「${res?.subagent?.name || spawnTitle || spawnRoleId}」`, "success");
      await onRefreshRoom?.();
      if (res?.subagent?.id) {
        onOpenRoom?.(res.subagent.id);
      }
    } catch (err: any) {
      pushToast(err?.message || "派发子代理失败", "error");
    } finally {
      setSpawning(false);
    }
  }

  async function handleArchiveSubagent(subagentId: string) {
    if (!room) return;
    setBusyKey(`sub-del-${subagentId}`);
    try {
      await apiDelete(
        `/api/agent-chat/rooms/${encodeURIComponent(room.id)}/subagents/${encodeURIComponent(subagentId)}`
      );
      pushToast("已回收子代理", "success");
      await onRefreshRoom?.();
    } catch (err: any) {
      pushToast(err?.message || "回收子代理失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleAddTodo(e: React.FormEvent) {
    e.preventDefault();
    if (!room || !newTodoTitle.trim()) return;
    setAddingTodo(true);
    try {
      const res = await apiPost<{ ok: boolean; todos?: ChatTodo[] }>(
        `/api/agent-chat/rooms/${encodeURIComponent(room.id)}/todos`,
        { title: newTodoTitle.trim(), status: "todo" }
      );
      setNewTodoTitle("");
      if (Array.isArray(res?.todos)) onTodosChange?.(res.todos);
      else await onRefreshRoom?.();
    } catch (err: any) {
      pushToast(err?.message || "添加待办失败", "error");
    } finally {
      setAddingTodo(false);
    }
  }

  async function handleToggleTodo(todo: ChatTodo) {
    if (!room) return;
    const nextStatus = todo.status === "done" ? "todo" : "done";
    setBusyKey(`todo-${todo.id}`);
    try {
      const res = await apiPatch<{ ok: boolean; todos?: ChatTodo[] }>(
        `/api/agent-chat/rooms/${encodeURIComponent(room.id)}/todos/${encodeURIComponent(todo.id)}`,
        { status: nextStatus }
      );
      if (Array.isArray(res?.todos)) onTodosChange?.(res.todos);
      else await onRefreshRoom?.();
    } catch (err: any) {
      pushToast(err?.message || "更新待办失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleDeleteTodo(todoId: string) {
    if (!room) return;
    setBusyKey(`todo-del-${todoId}`);
    try {
      const res = await apiDelete<{ ok: boolean; todos?: ChatTodo[] }>(
        `/api/agent-chat/rooms/${encodeURIComponent(room.id)}/todos/${encodeURIComponent(todoId)}`
      );
      if (Array.isArray(res?.todos)) onTodosChange?.(res.todos);
      else await onRefreshRoom?.();
    } catch (err: any) {
      pushToast(err?.message || "删除待办失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handlePreviewArtifact(art: ChatArtifact) {
    setPreviewArt({ artifact: art, textContent: null, loading: true });
    try {
      const res = await apiGet<{ ok: boolean; artifact?: ChatArtifact; textContent?: string | null }>(
        `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}`
      );
      setPreviewArt({
        artifact: res?.artifact || art,
        textContent: res?.textContent ?? null,
        loading: false,
      });
    } catch {
      setPreviewArt({ artifact: art, textContent: art.excerpt || null, loading: false });
    }
  }

  async function handleTogglePinArtifact(art: ChatArtifact) {
    setBusyKey(`art-pin-${art.id}`);
    try {
      await apiPatch(`/api/agent-chat/artifacts/${encodeURIComponent(art.id)}`, {
        pinned: !art.pinned,
      });
      pushToast(art.pinned ? "已取消置顶" : "已置顶产物", "success");
      await onRefreshRoom?.();
    } catch (err: any) {
      pushToast(err?.message || "操作失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function handleExportArtifactNote(art: ChatArtifact) {
    setBusyKey(`art-note-${art.id}`);
    try {
      await apiPost(`/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/export-note`, {});
      pushToast("已转存到个人随手记", "success");
      await onRefreshRoom?.();
    } catch (err: any) {
      pushToast(err?.message || "转存随手记失败", "error");
    } finally {
      setBusyKey("");
    }
  }

  const canSpawnSubagent = Boolean(
    room && room.kind !== "subagent" && (room.kind === "assistant" || room.kind === "dm" || room.kind === "channel")
  );

  return (
    <aside
      className={cn(
        "flex h-full w-80 shrink-0 flex-col border-l border-border bg-card lg:w-[360px]",
        className
      )}
    >
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <RobotIcon size={16} className="shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-semibold text-foreground">作战台</span>
          {subagents.some((s) => s.subagentState === "running" || (s.runningCount || 0) > 0) && (
            <Badge variant="info" size="default">
              运行中
            </Badge>
          )}
        </div>
        {onClose && (
          <Button variant="ghost" size="icon-xs" onClick={onClose} aria-label="关闭作战台">
            <XIcon size={15} />
          </Button>
        )}
      </div>

      {/* Tabs */}
      <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="flex min-h-0 flex-1 flex-col gap-0">
        <div className="shrink-0 border-b border-border px-3 py-2">
          <TabsList size="sm" className="w-full">
            <TabsTrigger value="overview">总览</TabsTrigger>
            <TabsTrigger value="todos">
              <span>待办</span>
              {todos.length > 0 && (
                <span className="ml-1 font-mono text-[10px] opacity-70 tabular-nums">
                  {doneTodosCount}/{todos.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="artifacts">
              <span>产物</span>
              {artifacts.length > 0 && (
                <span className="ml-1 font-mono text-[10px] opacity-70 tabular-nums">
                  {artifacts.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </div>

        {/* ================================================================ */}
        {/* TAB 1: OVERVIEW (Workflow + Role Turns + Subagents + Dot Reports) */}
        {/* ================================================================ */}
        <TabsContent value="overview" className="min-h-0 flex-1 overflow-y-auto p-3.5">
          <div className="space-y-5">
            {/* 1. Structured Workflow Plan */}
            {activePlanMsg?.meta?.workflow && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <ListChecksIcon size={14} />
                    <span>协作工作流</span>
                  </h3>
                  <Badge
                    variant={
                      activePlanMsg.meta.workflow.status === "completed"
                        ? "success"
                        : activePlanMsg.meta.workflow.status === "awaiting_user_approval"
                          ? "warning"
                          : activePlanMsg.meta.workflow.status === "failed"
                            ? "destructive"
                            : "info"
                    }
                  >
                    {statusLabelCn(activePlanMsg.meta.workflow.status)}
                  </Badge>
                </div>

                {activePlanMsg.meta.workflow.status === "awaiting_user_approval" && (
                  <div className="space-y-2 rounded-lg border border-warning-border bg-warning-soft p-2.5 text-xs">
                    <div className="flex items-start gap-2 font-medium text-warning-soft-foreground">
                      <ShieldWarningIcon size={15} className="mt-0.5 shrink-0" />
                      <div>
                        <div>需要人工确认红线操作</div>
                        {activePlanMsg.meta.workflow.pendingApproval?.risk && (
                          <div className="mt-0.5 font-normal opacity-90">
                            {activePlanMsg.meta.workflow.pendingApproval.risk}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <Button
                        size="xs"
                        busy={busyKey === "wf-approve"}
                        onClick={() => handleWorkflowDecision("approve")}
                      >
                        批准继续
                      </Button>
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        busy={busyKey === "wf-reject"}
                        onClick={() => handleWorkflowDecision("reject")}
                      >
                        拒绝执行
                      </Button>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-border rounded-lg border border-border bg-background">
                  {(activePlanMsg.meta.workflow.steps || []).map((step, idx) => {
                    const st = String(step.status || "waiting").toLowerCase();
                    const tone = statusToTone(st);
                    const stepRoles =
                      Array.isArray(step.roles) && step.roles.length > 0
                        ? step.roles
                        : step.roleId
                          ? [step.roleId]
                          : ["operator"];
                    const isFailed = ["failed", "error", "blocked", "cancelled"].includes(st);
                    return (
                      <div key={step.stepId || idx} className="flex items-start justify-between gap-2 p-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <Dot tone={tone} size="sm" pulse={st === "running" || st === "in_progress"} />
                            <span className="truncate text-xs font-medium text-foreground">
                              {step.title || step.goal || `步骤 ${idx + 1}`}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                            {stepRoles.map((rid) => (
                              <span key={rid} className="rounded bg-muted px-1.5 py-0.5">
                                {getRoleDisplayName(rid, roles)}
                              </span>
                            ))}
                            <span>· {statusLabelCn(st)}</span>
                          </div>
                          {step.error && (
                            <p className="line-clamp-2 text-[11px] text-destructive-soft-foreground">
                              {step.error}
                            </p>
                          )}
                        </div>
                        {isFailed && (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            title="重试此步骤"
                            busy={busyKey === `retry-${step.stepId || step.stepIndex}`}
                            onClick={() => handleRetryWorkflowStep(step)}
                          >
                            <ArrowCounterClockwiseIcon size={13} />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 2. Subagent Pills & Spawn */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <GitBranchIcon size={14} />
                  <span>子代理 ({subagents.length})</span>
                </h3>
                {canSpawnSubagent && (
                  <Button variant="outline" size="xs" onClick={() => setSpawnOpen(true)}>
                    <PlusIcon size={12} />
                    <span>派发子代理</span>
                  </Button>
                )}
              </div>

              {subagents.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
                  暂无活跃子代理，可点击上方派发并行分支任务
                </div>
              ) : (
                <div className="space-y-1.5">
                  {subagents.map((sub) => {
                    const st = sub.subagentState || ((sub.runningCount || 0) > 0 ? "running" : "standby");
                    const tone = statusToTone(st);
                    const rName = getRoleDisplayName(sub.defaultRoleId, roles);
                    return (
                      <div
                        key={sub.id}
                        className="group flex items-start justify-between gap-2 rounded-lg border border-border bg-background p-2.5 transition-colors hover:border-foreground/20"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenRoom?.(sub.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <Dot tone={tone} size="sm" pulse={st === "running"} />
                            <span className="truncate text-xs font-medium text-foreground">
                              {sub.name}
                            </span>
                            <Badge variant="secondary" rounded="default" className="text-[10px]">
                              {rName}
                            </Badge>
                            {(sub.reuseCount || 0) > 0 && (
                              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                                ×{sub.reuseCount}
                              </span>
                            )}
                          </div>
                          {sub.subagentSummary && (
                            <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
                              {sub.subagentSummary}
                            </p>
                          )}
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            title="进入子代理会话"
                            onClick={() => onOpenRoom?.(sub.id)}
                          >
                            <ArrowRightIcon size={13} />
                          </Button>
                          {canSpawnSubagent && (
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              title="回收子代理"
                              busy={busyKey === `sub-del-${sub.id}`}
                              onClick={() => handleArchiveSubagent(sub.id)}
                              className="opacity-0 transition-opacity group-hover:opacity-100"
                            >
                              <TrashIcon size={13} />
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 3. Dot Report Structured Action Cards */}
            {dotReportMessages.length > 0 && (
              <section className="space-y-2.5">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <CheckCircleIcon size={14} />
                  <span>结构化情报卡 ({dotReportMessages.length})</span>
                </h3>
                <div className="space-y-2.5">
                  {dotReportMessages.map((msg) => {
                    const report = msg.meta!.dotReport!;
                    const states = msg.meta?.dotReportItemStates || {};
                    const items = Array.isArray(report.items) ? report.items : [];
                    const cardDone = states.__card__?.status === "done" || states.__card__?.status === "dismissed";

                    return (
                      <div key={msg.id} className="overflow-hidden rounded-lg border border-border bg-background">
                        <div className="flex items-start justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Badge
                                variant={
                                  report.severity === "critical" || report.severity === "high"
                                    ? "destructive"
                                    : report.severity === "medium" || report.severity === "warning"
                                      ? "warning"
                                      : "secondary"
                                }
                                rounded="default"
                              >
                                {report.sourceLabel || "巡检情报"}
                              </Badge>
                              {cardDone && (
                                <Badge variant="success" rounded="default">
                                  已结案
                                </Badge>
                              )}
                            </div>
                            <div className="mt-1 truncate text-xs font-semibold text-foreground">
                              {report.title || report.headline || "结构化汇报"}
                            </div>
                          </div>
                          {!cardDone ? (
                            <Button
                              variant="outline"
                              size="xs"
                              busy={busyKey === `dot-${msg.id}-all-done`}
                              onClick={() => handleDotReportAction(msg.id, "done", { all: true })}
                            >
                              全部完成
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="xs"
                              busy={busyKey === `dot-${msg.id}-all-reopen`}
                              onClick={() => handleDotReportAction(msg.id, "reopen", { all: true })}
                            >
                              重开
                            </Button>
                          )}
                        </div>

                        {items.length > 0 ? (
                          <div className="divide-y divide-border">
                            {items.map((it, idx) => {
                              const key = it.itemKey || `item-${idx}`;
                              const itemState = states[key]?.status || "";
                              const isResolved = itemState === "done" || itemState === "dismissed";
                              return (
                                <div key={key} className="flex items-start justify-between gap-2 px-2.5 py-2 text-xs">
                                  <div className="min-w-0 flex-1">
                                    <div
                                      className={cn(
                                        "font-medium text-foreground",
                                        isResolved && "text-muted-foreground line-through"
                                      )}
                                    >
                                      {it.title || it.summary || "事项"}
                                    </div>
                                    {it.detail && (
                                      <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                                        {it.detail}
                                      </div>
                                    )}
                                  </div>
                                  <div className="flex shrink-0 items-center gap-0.5">
                                    {isResolved ? (
                                      <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        title="重新打开"
                                        busy={busyKey === `dot-${msg.id}-${key}-reopen`}
                                        onClick={() => handleDotReportAction(msg.id, "reopen", { itemKey: key })}
                                      >
                                        <ArrowCounterClockwiseIcon size={12} />
                                      </Button>
                                    ) : (
                                      <>
                                        <Button
                                          variant="ghost"
                                          size="icon-xs"
                                          title="标记完成"
                                          busy={busyKey === `dot-${msg.id}-${key}-done`}
                                          onClick={() => handleDotReportAction(msg.id, "done", { itemKey: key })}
                                        >
                                          <CheckIcon size={13} className="text-success-soft-foreground" />
                                        </Button>
                                        <Button
                                          variant="ghost"
                                          size="icon-xs"
                                          title="忽略"
                                          busy={busyKey === `dot-${msg.id}-${key}-dismissed`}
                                          onClick={() => handleDotReportAction(msg.id, "dismissed", { itemKey: key })}
                                        >
                                          <XCircleIcon size={13} className="text-muted-foreground" />
                                        </Button>
                                      </>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          report.summary && (
                            <div className="px-2.5 py-2 text-xs text-muted-foreground">{report.summary}</div>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 4. Live Collab Turns Grouped by Role (Thinking & Tool-Call Timeline) */}
            <section className="space-y-2.5">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <BrainIcon size={14} />
                <span>角色协作与执行轨迹 ({roleTurnGroups.length})</span>
              </h3>

              {roleTurnGroups.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                  发送消息后，各角色的思考过程与工具调用将实时汇聚于此
                </div>
              ) : (
                <div className="space-y-2">
                  {roleTurnGroups.map((grp) => {
                    const tone = statusToTone(grp.latestStatus);
                    const isRunning = grp.latestStatus === "running" || grp.latestStatus === "queued";
                    const latestMsg = grp.messages[grp.messages.length - 1];
                    const { thoughtText, tools } = extractThoughtsAndTools(latestMsg);

                    return (
                      <Collapsible
                        key={grp.roleId}
                        defaultOpen={isRunning || tools.length > 0}
                        className="overflow-hidden rounded-lg border border-border bg-background"
                      >
                        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-muted/40">
                          <div className="flex min-w-0 items-center gap-2">
                            <Dot tone={tone} size="sm" pulse={isRunning} />
                            <span className="truncate text-xs font-semibold text-foreground">
                              {grp.roleName}
                            </span>
                            <span className="text-[11px] text-muted-foreground tabular-nums">
                              {grp.messages.length} 轮
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                            {grp.toolCount > 0 && <span>{grp.toolCount} 工具</span>}
                            {grp.totalTokens > 0 && <span>{fmtTokensShort(grp.totalTokens)} tok</span>}
                            <CollapsibleChevron />
                          </div>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <div className="space-y-2 border-t border-border px-2.5 py-2 text-xs">
                            {thoughtText && (
                              <div className="rounded-md bg-muted/50 p-2 text-[11px] leading-relaxed text-muted-foreground">
                                <div className="mb-1 flex items-center gap-1 font-medium text-foreground">
                                  <BrainIcon size={12} />
                                  <span>最新思考摘要</span>
                                </div>
                                <p className="line-clamp-4 whitespace-pre-wrap">{thoughtText}</p>
                              </div>
                            )}
                            {tools.length > 0 ? (
                              <div className="space-y-1.5">
                                {tools.slice(-8).map((tl, idx) => (
                                  <div
                                    key={idx}
                                    className="flex items-start gap-2 rounded-md border border-border/70 bg-card px-2 py-1.5"
                                  >
                                    <WrenchIcon size={12} className="mt-0.5 shrink-0 text-muted-foreground" />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center justify-between gap-1">
                                        <span className="truncate font-mono text-[11px] font-medium text-foreground">
                                          {tl.name}
                                        </span>
                                        <Dot
                                          tone={statusToTone(tl.status)}
                                          size="sm"
                                          pulse={tl.status === "running"}
                                        />
                                      </div>
                                      {tl.detail && (
                                        <p className="mt-0.5 line-clamp-2 font-mono text-[10px] text-muted-foreground">
                                          {tl.detail}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              !thoughtText && (
                                <div className="text-[11px] text-muted-foreground">
                                  状态：{statusLabelCn(grp.latestStatus)}
                                  {latestMsg.modelUsed ? ` · ${latestMsg.modelUsed}` : ""}
                                </div>
                              )
                            )}
                          </div>
                        </CollapsibleContent>
                      </Collapsible>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </TabsContent>

        {/* ================================================================ */}
        {/* TAB 2: TODOS CHECKLIST                                           */}
        {/* ================================================================ */}
        <TabsContent value="todos" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="shrink-0 space-y-2.5 border-b border-border p-3.5">
            {todos.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>完成进度</span>
                  <span className="font-mono tabular-nums">
                    {doneTodosCount} / {todos.length} ({todoPct}%)
                  </span>
                </div>
                <Progress value={todoPct}>
                  <ProgressTrack className="h-1.5">
                    <ProgressIndicator />
                  </ProgressTrack>
                </Progress>
              </div>
            )}

            <form onSubmit={handleAddTodo} className="flex items-center gap-1.5">
              <Input
                size="sm"
                placeholder="新增房间待办事项..."
                value={newTodoTitle}
                onChange={(e) => setNewTodoTitle(e.target.value)}
                disabled={!room || addingTodo}
              />
              <Button type="submit" size="sm" disabled={!room || !newTodoTitle.trim()} busy={addingTodo}>
                <PlusIcon size={14} />
              </Button>
            </form>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
            {todos.length === 0 ? (
              <Empty className="py-10">
                <EmptyHeader>
                  <CheckSquareIcon size={24} className="text-muted-foreground" />
                  <EmptyTitle className="text-sm">暂无待办任务</EmptyTitle>
                  <EmptyDescription className="text-xs">
                    对话中拆分出的任务或手动添加的清单都会显示在这里
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-1.5">
                {todos.map((todo) => {
                  const isDone = todo.status === "done";
                  const badge = todoStatusBadge(todo.status);
                  return (
                    <div
                      key={todo.id}
                      className="group flex items-start gap-2.5 rounded-lg border border-border bg-background p-2.5 transition-colors hover:border-foreground/20"
                    >
                      <Checkbox
                        checked={isDone}
                        disabled={busyKey === `todo-${todo.id}`}
                        onCheckedChange={() => handleToggleTodo(todo)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className={cn(
                            "text-xs leading-snug font-medium text-foreground",
                            isDone && "text-muted-foreground line-through"
                          )}
                        >
                          {todo.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <Badge variant={badge.variant} rounded="default" className="text-[10px]">
                            {badge.label}
                          </Badge>
                          {(todo.assigneeName || todo.assigneeRoleId) && (
                            <span className="text-[11px] text-muted-foreground">
                              @{todo.assigneeName || getRoleDisplayName(todo.assigneeRoleId, roles)}
                            </span>
                          )}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        title="删除待办"
                        busy={busyKey === `todo-del-${todo.id}`}
                        onClick={() => handleDeleteTodo(todo.id)}
                        className="opacity-0 transition-opacity group-hover:opacity-100"
                      >
                        <TrashIcon size={13} />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </TabsContent>

        {/* ================================================================ */}
        {/* TAB 3: ROOM ARTIFACTS                                            */}
        {/* ================================================================ */}
        <TabsContent value="artifacts" className="min-h-0 flex-1 overflow-y-auto p-3.5">
          {artifacts.length === 0 ? (
            <Empty className="py-10">
              <EmptyHeader>
                <FileArchiveIcon size={24} className="text-muted-foreground" />
                <EmptyTitle className="text-sm">暂无房间产物</EmptyTitle>
                <EmptyDescription className="text-xs">
                  上传的附件、生成的报告、截图和交互式网页会自动归档到这里
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="space-y-2">
              {artifacts.map((art) => {
                const isImage = art.category === "image" || (art.mimeType || "").startsWith("image/");
                const isCode = art.category === "code" || art.category === "html" || art.category === "config";
                const downloadUrl = `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content?download=1`;

                return (
                  <div
                    key={art.id}
                    className="group rounded-lg border border-border bg-background p-2.5 transition-colors hover:border-foreground/20"
                  >
                    <div className="flex items-start gap-2">
                      <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        {isImage ? (
                          <ImageIcon size={15} />
                        ) : isCode ? (
                          <FileCodeIcon size={15} />
                        ) : (
                          <FileTextIcon size={15} />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground" title={art.title}>
                            {art.title || art.filename || "未命名产物"}
                          </span>
                          {art.pinned && (
                            <PushPinIcon size={11} weight="fill" className="shrink-0 text-warning-soft-foreground" />
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span className="uppercase">{art.category || "file"}</span>
                          {art.sizeBytes ? (
                            <span className="font-mono tabular-nums">· {fmtBytes(art.sizeBytes)}</span>
                          ) : null}
                          {art.createdAt && <span>· {fmtRelative(art.createdAt)}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2 flex items-center justify-end gap-1 border-t border-border/60 pt-1.5">
                      <Button variant="ghost" size="xs" onClick={() => handlePreviewArtifact(art)}>
                        <EyeIcon size={12} />
                        <span>预览</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        busy={busyKey === `art-pin-${art.id}`}
                        onClick={() => handleTogglePinArtifact(art)}
                      >
                        <PushPinIcon size={12} />
                        <span>{art.pinned ? "取消置顶" : "置顶"}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        busy={busyKey === `art-note-${art.id}`}
                        onClick={() => handleExportArtifactNote(art)}
                      >
                        <NotePencilIcon size={12} />
                        <span>转随手记</span>
                      </Button>
                      <a
                        href={downloadUrl}
                        download={art.filename || art.title}
                        className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <DownloadSimpleIcon size={12} />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* ================================================================== */}
      {/* DIALOG: Spawn Subagent                                             */}
      {/* ================================================================== */}
      <Dialog open={spawnOpen} onOpenChange={setSpawnOpen}>
        <DialogContent size="default">
          <DialogHeader>
            <DialogTitle>派发子代理</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSpawnSubagent}>
            <DialogBody className="space-y-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>执行角色</Label>
                  <Select value={spawnRoleId} onValueChange={(v) => setSpawnRoleId(String(v || "developer"))}>
                    <SelectTrigger size="sm">
                      <SelectValue placeholder="选择角色" />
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
                  <Label>指定模型（可选）</Label>
                  <Select value={spawnModel} onValueChange={(v) => setSpawnModel(String(v || "auto"))}>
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
              </div>

              <div className="space-y-1.5">
                <Label>分支标题（可选）</Label>
                <Input
                  size="sm"
                  placeholder="例如：排查 OpenLucky 502 错误日志"
                  value={spawnTitle}
                  onChange={(e) => setSpawnTitle(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label>子代理任务指令</Label>
                <Textarea
                  placeholder="明确描述该子代理需要独立完成的目标、范围和期望交付物..."
                  value={spawnPrompt}
                  onChange={(e) => setSpawnPrompt(e.target.value)}
                  rows={4}
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setSpawnOpen(false)}>
                取消
              </Button>
              <Button type="submit" size="sm" busy={spawning} disabled={!spawnPrompt.trim()}>
                立即派发
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* DIALOG: Artifact Preview                                           */}
      {/* ================================================================== */}
      <Dialog open={Boolean(previewArt)} onOpenChange={(o) => !o && setPreviewArt(null)}>
        <DialogContent size="xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-8">
              <span className="truncate">{previewArt?.artifact.title || "产物预览"}</span>
              {previewArt?.artifact && (
                <Button
                  variant="outline"
                  size="xs"
                  className="ml-auto"
                  onClick={() =>
                    window.open(
                      `/api/agent-chat/artifacts/${encodeURIComponent(previewArt.artifact.id)}/content`,
                      "_blank",
                      "noopener,noreferrer"
                    )
                  }
                >
                  <ArrowSquareOutIcon size={13} />
                  新标签打开
                </Button>
              )}
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="max-h-[70vh] overflow-auto">
            {previewArt?.loading ? (
              <div className="flex items-center justify-center py-12">
                <Spinner />
              </div>
            ) : previewArt?.artifact ? (
              (() => {
                const art = previewArt.artifact;
                const contentUrl = `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`;
                if (art.category === "image" || (art.mimeType || "").startsWith("image/")) {
                  return (
                    <div className="flex justify-center bg-muted/30 p-4 rounded-lg">
                      <img src={contentUrl} alt={art.title} className="max-h-[60vh] max-w-full object-contain" />
                    </div>
                  );
                }
                if (art.category === "html" || (art.mimeType || "").includes("text/html")) {
                  return (
                    <iframe
                      src={contentUrl}
                      title={art.title}
                      sandbox="allow-scripts allow-forms allow-modals allow-popups"
                      referrerPolicy="no-referrer"
                      className="h-[62vh] w-full rounded-lg border border-border bg-background"
                    />
                  );
                }
                if (previewArt.textContent) {
                  return <RichMessageRenderer content={previewArt.textContent} stripSkills={false} />;
                }
                return (
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    该文件类型暂不支持文本预览，请点击右上角新标签打开或下载查看。
                  </div>
                );
              })()
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
