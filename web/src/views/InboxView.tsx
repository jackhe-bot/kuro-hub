import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtDate, fmtRelative } from "@/lib/format";
import { kuroSse } from "@/lib/sse";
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
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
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
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
  Switch,
  Textarea,
} from "@/components/ui";
import {
  ArrowCounterClockwiseIcon,
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  BroadcastIcon,
  ChatCircleDotsIcon,
  CheckCircleIcon,
  CheckIcon,
  EnvelopeIcon,
  EnvelopeOpenIcon,
  GitForkIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  PaperPlaneTiltIcon,
  PencilSimpleIcon,
  PlusIcon,
  RobotIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  StopCircleIcon,
  TrashIcon,
  TrayIcon,
  XIcon,
} from "@phosphor-icons/react";

type QueueTab = "all" | "unread" | "mail" | "in_progress" | "archived";
type InboxAction = "read" | "unread" | "done" | "dismissed" | "reopen";

interface LinkedSession {
  roomId: string;
  archived?: boolean;
  isBusy?: boolean;
  canComplete?: boolean;
  blockReason?: string;
  name?: string;
  updatedAt?: string | null;
}

interface ProposalInfo {
  id: string;
  title?: string;
  summary?: string;
  actionType?: string;
  status?: string;
  errorText?: string;
  payload?: Record<string, any>;
}

interface QuickThreadMsg {
  id?: string;
  role: string;
  content: string;
  modelUsed?: string;
  createdAt?: string;
}

interface InboxItem {
  key: string;
  kind: string;
  triageLevel: string;
  severity: string;
  source: string;
  title: string;
  summary: string;
  sender?: string;
  reason?: string;
  rawDetail?: string;
  status: string;
  unread: boolean;
  readAt?: string;
  taskState?: string;
  linkedSession: LinkedSession | null;
  canComplete: boolean;
  completeBlockReason: string;
  createdAt: string | null;
  updatedAt: string | null;
  emailMeta?: Record<string, any>;
  meta?: Record<string, any>;
  dotReport?: Record<string, any> | null;
  proposal: ProposalInfo | null;
  investigations: Array<Record<string, any>>;
  nextActions: Array<{ id?: string; title: string; reason?: string; prompt: string; mode?: string }>;
  thread: QuickThreadMsg[];
  threadCount: number;
}

interface RoomMessage {
  id: string;
  role?: string;
  senderType?: string;
  roleId?: string;
  roleName?: string;
  content?: string;
  status?: string;
  modelUsed?: string;
  createdAt?: string;
}

interface ProactiveConfigState {
  enabled: boolean;
  dndEnabled: boolean;
  dndStart: string;
  dndEnd: string;
  sources: {
    chat: boolean;
    gmail: boolean;
    infra: boolean;
    ledger: boolean;
    notes: boolean;
  };
  gmailPollMinutes: number;
  ledgerAlertAmount: number;
  maxProactivePerHour: number;
  focusInstructions: string;
}

interface ConcernItem {
  id: string;
  title: string;
  criteria: string;
  sources: string[];
  priority: "high" | "normal" | "low";
  notifyLevel: "digest_only" | "proactive_chat" | "proposal" | "auto_execute";
  cooldownMinutes: number;
  checkIntervalMinutes: number;
  maxAutoRunsPerDay: number;
  fullAutonomy: boolean;
  enabled: boolean;
}

interface ConcernDraft {
  title: string;
  criteria: string;
  sources: string[];
  priority: "high" | "normal" | "low";
  notifyLevel: "digest_only" | "proactive_chat" | "proposal" | "auto_execute";
  cooldownMinutes: number;
  checkIntervalMinutes: number;
  maxAutoRunsPerDay: number;
  fullAutonomy: boolean;
}

const SOURCE_LABELS: Record<string, string> = {
  infra: "基础设施",
  gmail: "邮件",
  mail: "邮件",
  proposal: "提案建议",
  open_loop: "待办任务",
  task: "任务",
  schedule: "定时巡检",
  ledger: "往来账",
  notes: "随手记",
  dnd: "免打扰",
};

const TRIAGE_META: Record<
  string,
  { label: string; variant: "destructive" | "warning" | "info" | "secondary" }
> = {
  action_required: { label: "需处理", variant: "destructive" },
  alert: { label: "告警", variant: "warning" },
  notice: { label: "通知", variant: "info" },
};

const PROPOSAL_STATUS_META: Record<
  string,
  { label: string; variant: "info" | "success" | "secondary" | "destructive" | "warning" }
> = {
  pending: { label: "待审批", variant: "info" },
  executed: { label: "已执行", variant: "success" },
  approved: { label: "已批准", variant: "success" },
  dismissed: { label: "已忽略", variant: "secondary" },
  failed: { label: "执行失败", variant: "destructive" },
  expired: { label: "已过期", variant: "warning" },
};

const CONCERN_SOURCES_OPTIONS = [
  { key: "gmail", label: "Gmail 邮件" },
  { key: "infra", label: "基础设施" },
  { key: "notes", label: "随手记" },
  { key: "ledger", label: "往来账" },
];

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

const FEED_REFRESH_SSE = new Set([
  "notifications_updated",
  "notification_created",
  "proposal_created",
  "proposal_updated",
  "subagent_updated",
  "subagent_created",
  "subagent_done",
  "proactive_updated",
]);

const ROOM_SSE_EVENTS = new Set([
  "message_created",
  "message_updated",
  "message_delta",
  "message_handoff",
  "room_updated",
]);

function isMailItem(it: InboxItem): boolean {
  return it.source === "gmail" || it.source === "mail" || Boolean(it.emailMeta || it.meta?.emailMeta);
}

function isInProgressItem(it: InboxItem): boolean {
  if (it.status === "done" || it.status === "dismissed") return false;
  return (
    it.status === "in_progress" ||
    it.taskState === "in_progress" ||
    Boolean(it.linkedSession?.roomId && !it.linkedSession.archived)
  );
}

function isRoomMessageInFlight(msg: RoomMessage): boolean {
  const st = String(msg.status || "").toLowerCase();
  return st === "running" || st === "streaming" || st === "queued" || st === "pending";
}

function normalizeInboxItem(raw: any): InboxItem {
  const thread = Array.isArray(raw?.thread) ? raw.thread : [];
  const investigations = Array.isArray(raw?.investigations) ? raw.investigations : [];
  const status = String(raw?.status || "pending");
  const kind = String(raw?.kind || (raw?.proposal ? "proposal" : "notice"));
  const triageLevel = String(
    raw?.triageLevel ||
      (kind === "proposal" ? "action_required" : kind === "alert" ? "alert" : "notice")
  );
  const linkedSession: LinkedSession | null =
    raw?.linkedSession && typeof raw.linkedSession === "object" && raw.linkedSession.roomId
      ? {
          roomId: String(raw.linkedSession.roomId).trim(),
          archived: Boolean(raw.linkedSession.archived),
          isBusy: Boolean(raw.linkedSession.isBusy),
          canComplete:
            raw.linkedSession.canComplete !== undefined
              ? Boolean(raw.linkedSession.canComplete)
              : !raw.linkedSession.isBusy,
          blockReason: String(raw.linkedSession.blockReason || "").trim(),
          name: String(raw.linkedSession.name || raw.linkedSession.title || "").trim(),
          updatedAt: raw.linkedSession.updatedAt || null,
        }
      : null;
  const active = status !== "done" && status !== "dismissed";
  const unread =
    raw?.unread !== undefined ? Boolean(raw.unread) && active : active && !raw?.readAt;

  return {
    ...raw,
    key: String(raw?.key || raw?.id || ""),
    kind,
    triageLevel,
    severity: String(raw?.severity || (triageLevel === "alert" ? "warn" : "info")),
    source: String(raw?.source || "infra").trim().toLowerCase(),
    title: String(raw?.title || "未命名收件"),
    summary: String(raw?.summary || ""),
    status,
    unread,
    readAt: raw?.readAt || "",
    taskState: String(
      raw?.taskState || (active && linkedSession && !linkedSession.archived ? "in_progress" : "")
    ),
    linkedSession,
    canComplete:
      raw?.canComplete !== undefined
        ? Boolean(raw.canComplete)
        : linkedSession
          ? Boolean(linkedSession.canComplete)
          : true,
    completeBlockReason: String(raw?.completeBlockReason || linkedSession?.blockReason || ""),
    createdAt: raw?.createdAt || raw?.updatedAt || null,
    updatedAt: raw?.updatedAt || raw?.createdAt || null,
    dotReport: raw?.dotReport && typeof raw.dotReport === "object" ? raw.dotReport : null,
    proposal: raw?.proposal && typeof raw.proposal === "object" ? raw.proposal : null,
    investigations,
    nextActions: Array.isArray(raw?.nextActions) ? raw.nextActions : [],
    thread,
    threadCount: Number.isFinite(Number(raw?.threadCount))
      ? Number(raw.threadCount)
      : thread.length,
  };
}

function normalizeProactiveConfig(raw: any): ProactiveConfigState {
  const c = raw && typeof raw === "object" ? raw : {};
  const dndStart = String(c.dndStart || "23:00");
  const dndEnd = String(c.dndEnd || "08:00");
  const dndEnabled =
    c.dndEnabled !== undefined ? Boolean(c.dndEnabled) : dndStart !== dndEnd;
  const src = c.sources && typeof c.sources === "object" ? c.sources : {};
  return {
    enabled: c.enabled !== false,
    dndEnabled,
    dndStart: HOUR_OPTIONS.includes(dndStart) ? dndStart : "23:00",
    dndEnd: HOUR_OPTIONS.includes(dndEnd) ? dndEnd : "08:00",
    sources: {
      chat: src.chat !== false,
      gmail: src.gmail !== false,
      infra: src.infra !== false,
      ledger: src.ledger !== false,
      notes: src.notes !== false,
    },
    gmailPollMinutes: Number(c.gmailPollMinutes) || 30,
    ledgerAlertAmount: Number.isFinite(Number(c.ledgerAlertAmount))
      ? Number(c.ledgerAlertAmount)
      : 500,
    maxProactivePerHour: Math.min(10, Math.max(1, Number(c.maxProactivePerHour) || 3)),
    focusInstructions: String(c.focusInstructions || c.focusNote || ""),
  };
}

function normalizeConcern(raw: any): ConcernItem {
  return {
    id: String(raw?.id || ""),
    title: String(raw?.title || ""),
    criteria: String(raw?.criteria || ""),
    sources: Array.isArray(raw?.sources) && raw.sources.length ? raw.sources : ["gmail", "infra"],
    priority: ["high", "normal", "low"].includes(raw?.priority) ? raw.priority : "normal",
    notifyLevel: ["digest_only", "proactive_chat", "proposal", "auto_execute"].includes(
      raw?.notifyLevel
    )
      ? raw.notifyLevel
      : "proactive_chat",
    cooldownMinutes: Number(raw?.cooldownMinutes) || 360,
    checkIntervalMinutes: Number(raw?.checkIntervalMinutes) || 0,
    maxAutoRunsPerDay: Number(raw?.maxAutoRunsPerDay) || 10,
    fullAutonomy: Boolean(raw?.fullAutonomy),
    enabled: raw?.enabled !== false,
  };
}

function createEmptyConcernDraft(): ConcernDraft {
  return {
    title: "",
    criteria: "",
    sources: ["gmail", "infra"],
    priority: "normal",
    notifyLevel: "proactive_chat",
    cooldownMinutes: 360,
    checkIntervalMinutes: 0,
    maxAutoRunsPerDay: 10,
    fullAutonomy: false,
  };
}

export function InboxView() {
  const { navigate, pushToast, refreshNotifications } = useApp();

  // Feed state
  const [items, setItems] = useState<InboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  // Left queue filters & selection
  const [activeTab, setActiveTab] = useState<QueueTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [mobileShowReader, setMobileShowReader] = useState(false);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);

  // Action busy states
  const [scanning, setScanning] = useState(false);
  const [itemBusy, setItemBusy] = useState<Record<string, boolean>>({});
  const [investigatingKey, setInvestigatingKey] = useState("");
  const [forkingKey, setForkingKey] = useState("");
  const [decidingProposalId, setDecidingProposalId] = useState("");

  // Embedded 小黑 context chat state
  const [detailMode, setDetailMode] = useState<"detail" | "chat">("detail");
  const [composerText, setComposerText] = useState("");
  const [askingBusy, setAskingBusy] = useState(false);
  const [roomMessages, setRoomMessages] = useState<Record<string, RoomMessage[]>>({});
  const [roomLoading, setRoomLoading] = useState(false);
  const [roomSending, setRoomSending] = useState(false);
  const [roomStopping, setRoomStopping] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Slide-out Sheet: Proactive Config & Concerns
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [proactiveConfig, setProactiveConfig] = useState<ProactiveConfigState>(() =>
    normalizeProactiveConfig({})
  );
  const [savingConfig, setSavingConfig] = useState(false);
  const [concerns, setConcerns] = useState<ConcernItem[]>([]);
  const [concernFormOpen, setConcernFormOpen] = useState(false);
  const [editingConcernId, setEditingConcernId] = useState<string | null>(null);
  const [concernDraft, setConcernDraft] = useState<ConcernDraft>(() => createEmptyConcernDraft());
  const [savingConcern, setSavingConcern] = useState(false);
  const [deleteConcernTarget, setDeleteConcernTarget] = useState<ConcernItem | null>(null);
  const [deletingConcern, setDeletingConcern] = useState(false);

  const selectedItem = useMemo(
    () => items.find((it) => it.key === selectedKey) || null,
    [items, selectedKey]
  );

  const activeRoomId = selectedItem?.linkedSession?.roomId || "";
  const activeRoomMsgs = activeRoomId ? roomMessages[activeRoomId] || [] : [];
  const activeRoomRunning = useMemo(
    () =>
      Boolean(selectedItem?.linkedSession?.isBusy) ||
      activeRoomMsgs.some((m) => isRoomMessageInFlight(m)),
    [selectedItem, activeRoomMsgs]
  );

  const loadFeed = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError("");
      } else {
        setRefreshing(true);
      }
      try {
        const res = await apiGet<any>("/api/inbox/feed?includeResolved=1&limit=100");
        const rawList: any[] = Array.isArray(res?.items) ? res.items : [];
        const normalized = rawList.map(normalizeInboxItem).filter((it) => Boolean(it.key));
        setItems(normalized);
        setCheckedKeys((prev) => {
          const valid = new Set(normalized.map((i) => i.key));
          const next = new Set<string>();
          prev.forEach((k) => {
            if (valid.has(k)) next.add(k);
          });
          return next;
        });
        setError("");
      } catch (err: any) {
        const msg = err?.message || "加载收件箱数据失败";
        setError(msg);
        if (!silent) pushToast(msg, "error");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pushToast]
  );

  const loadRoomMessages = useCallback(async (roomId: string, silent = false) => {
    if (!roomId) return;
    if (!silent) setRoomLoading(true);
    try {
      const res = await apiGet<any>(
        `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`
      );
      const msgs: RoomMessage[] = Array.isArray(res?.messages) ? res.messages : [];
      setRoomMessages((prev) => ({ ...prev, [roomId]: msgs }));
    } catch {
      // ignore room fetch error
    } finally {
      if (!silent) setRoomLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFeed(false);
  }, [loadFeed]);

  // Load messages when selecting an item with an active linked room
  useEffect(() => {
    if (activeRoomId) {
      loadRoomMessages(activeRoomId, false);
    }
  }, [activeRoomId, loadRoomMessages]);

  // Subscribe to kuroSse for live feed & active linked room updates
  useEffect(() => {
    const unsub = kuroSse.subscribe(({ event, data }) => {
      if (FEED_REFRESH_SSE.has(event)) {
        loadFeed(true);
      }
      if (activeRoomId && ROOM_SSE_EVENTS.has(event)) {
        const evRoomId = data?.roomId || data?.room?.id || data?.message?.roomId || "";
        if (!evRoomId || evRoomId === activeRoomId) {
          loadRoomMessages(activeRoomId, true);
        }
      }
    });
    return () => unsub();
  }, [activeRoomId, loadFeed, loadRoomMessages]);

  // Tab counts
  const tabCounts = useMemo(() => {
    const counts = { all: 0, unread: 0, mail: 0, in_progress: 0, archived: 0 };
    for (const it of items) {
      if (it.status === "dismissed") continue;
      if (it.status === "done") {
        counts.archived += 1;
        continue;
      }
      counts.all += 1;
      if (it.unread) counts.unread += 1;
      if (isMailItem(it)) counts.mail += 1;
      if (isInProgressItem(it)) counts.in_progress += 1;
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((it) => {
      if (it.status === "dismissed") return false;
      if (activeTab === "archived") {
        if (it.status !== "done") return false;
      } else {
        if (it.status === "done") return false;
        if (activeTab === "unread" && !it.unread) return false;
        if (activeTab === "mail" && !isMailItem(it)) return false;
        if (activeTab === "in_progress" && !isInProgressItem(it)) return false;
      }
      if (!q) return true;
      const em = it.emailMeta || it.meta?.emailMeta || {};
      const hay = [
        it.title,
        it.summary,
        it.sender,
        it.reason,
        it.source,
        SOURCE_LABELS[it.source],
        em.from,
        em.subject,
        em.snippet,
        it.proposal?.title,
        it.proposal?.summary,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, activeTab, searchQuery]);

  // Keep selection valid
  useEffect(() => {
    if (!filteredItems.length) return;
    if (!selectedKey || !filteredItems.some((i) => i.key === selectedKey)) {
      setSelectedKey(filteredItems[0].key);
    }
  }, [filteredItems, selectedKey]);

  function selectItem(item: InboxItem) {
    setSelectedKey(item.key);
    setMobileShowReader(true);
    setDetailMode(item.linkedSession?.roomId ? "chat" : "detail");
    setComposerText("");

    if (item.unread) {
      setItems((prev) =>
        prev.map((it) => (it.key === item.key ? { ...it, unread: false } : it))
      );
      apiPost(`/api/inbox/items/${encodeURIComponent(item.key)}/action`, {
        action: "read",
      })
        .then(() => refreshNotifications())
        .catch(() => {});
    }
  }

  function toggleChecked(key: string) {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // Batch action
  async function handleBatchAction(action: InboxAction) {
    const keys = Array.from(checkedKeys);
    if (!keys.length || batchBusy) return;
    setBatchBusy(true);
    try {
      await apiPost("/api/inbox/items/action", { keys, action });
      setCheckedKeys(new Set());
      const labelMap: Record<InboxAction, string> = {
        read: `已将 ${keys.length} 项标为已读`,
        unread: `已将 ${keys.length} 项标为未读`,
        done: `已完成并归档 ${keys.length} 项`,
        dismissed: `已忽略 ${keys.length} 项`,
        reopen: `已重新打开 ${keys.length} 项`,
      };
      pushToast(labelMap[action], "success");
      await Promise.all([loadFeed(true), refreshNotifications()]);
    } catch (err: any) {
      pushToast(err?.message || "批量操作失败", "error");
    } finally {
      setBatchBusy(false);
    }
  }

  // Single item action
  async function handleSingleAction(item: InboxItem, action: InboxAction) {
    if (itemBusy[item.key]) return;
    setItemBusy((prev) => ({ ...prev, [item.key]: true }));
    try {
      await apiPost(`/api/inbox/items/${encodeURIComponent(item.key)}/action`, { action });
      const msgMap: Record<InboxAction, string> = {
        read: "已标为已读",
        unread: "已标为未读",
        done: "已标记完成并归档",
        dismissed: "已忽略此收件",
        reopen: "已恢复到收件箱",
      };
      pushToast(msgMap[action], "success");
      await Promise.all([loadFeed(true), refreshNotifications()]);
    } catch (err: any) {
      pushToast(err?.message || "操作失败", "error");
    } finally {
      setItemBusy((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
    }
  }

  // Manual proactive scan
  async function handleManualScan() {
    if (scanning) return;
    setScanning(true);
    try {
      const res = await apiPost<any>("/api/assistant/proactive/scan", {});
      const scanned = res?.scanned ?? res?.count ?? 0;
      const newItems = res?.notifiedCount ?? res?.digestCount ?? res?.queued ?? 0;
      const proposalCount = res?.proposalCount ?? res?.proposals ?? 0;
      pushToast(
        res?.message || `扫描完成：巡检 ${scanned} 项，新增 ${newItems} 条，新建议 ${proposalCount} 项`,
        "success"
      );
      await Promise.all([loadFeed(true), refreshNotifications()]);
    } catch (err: any) {
      pushToast(err?.message || "主动扫描失败", "error");
    } finally {
      setScanning(false);
    }
  }

  // Proposal approve / dismiss
  async function handleDecideProposal(proposalId: string, decision: "approve" | "dismiss") {
    if (!proposalId || decidingProposalId) return;
    setDecidingProposalId(proposalId);
    try {
      const res = await apiPost<any>(
        `/api/assistant/proposals/${encodeURIComponent(proposalId)}/decide`,
        { action: decision, decision }
      );
      const st = res?.proposal?.status;
      if (decision === "approve") {
        pushToast(
          st === "failed" ? `提案执行失败：${res?.proposal?.errorText || "请检查配置"}` : "提案已批准并执行",
          st === "failed" ? "error" : "success"
        );
      } else {
        pushToast("已忽略该提案", "default");
      }
      await Promise.all([loadFeed(true), refreshNotifications()]);
    } catch (err: any) {
      pushToast(err?.message || "处理提案失败", "error");
    } finally {
      setDecidingProposalId("");
    }
  }

  // Deep investigate
  async function handleInvestigate(item: InboxItem) {
    if (investigatingKey) return;
    setInvestigatingKey(item.key);
    try {
      await apiPost(`/api/inbox/items/${encodeURIComponent(item.key)}/investigate`, {});
      pushToast("已派发子代理深度调查，完成后将自动回写结论", "success");
      await loadFeed(true);
    } catch (err: any) {
      pushToast(err?.message || "派发深度调查失败", "error");
    } finally {
      setInvestigatingKey("");
    }
  }

  // Fork to tracking room
  async function handleForkToRoom(item: InboxItem) {
    if (forkingKey) return;
    if (item.linkedSession?.roomId && !item.linkedSession.archived) {
      setDetailMode("chat");
      loadRoomMessages(item.linkedSession.roomId, false);
      return;
    }
    setForkingKey(item.key);
    try {
      const res = await apiPost<any>(`/api/inbox/items/${encodeURIComponent(item.key)}/fork`, {});
      const roomId = res?.roomId || res?.linkedSession?.roomId || res?.room?.id;
      if (roomId) {
        const nextLinked: LinkedSession = {
          roomId: String(roomId),
          archived: false,
          isBusy: Boolean(res?.linkedSession?.isBusy),
          canComplete: res?.linkedSession?.canComplete ?? true,
          blockReason: res?.linkedSession?.blockReason || "",
        };
        setItems((prev) =>
          prev.map((it) =>
            it.key === item.key
              ? { ...it, status: "in_progress", unread: false, linkedSession: nextLinked }
              : it
          )
        );
        setDetailMode("chat");
        pushToast("已转入独立追踪会话，可直接与小黑对话", "success");
        await loadRoomMessages(String(roomId), false);
      } else {
        await loadFeed(true);
      }
    } catch (err: any) {
      pushToast(err?.message || "转入追踪会话失败", "error");
    } finally {
      setForkingKey("");
    }
  }

  // Inline composer send (either "轻问一句" or linked room message)
  async function handleSendComposer(promptOverride?: string) {
    if (!selectedItem) return;
    const prompt = (promptOverride ?? composerText).trim();
    if (!prompt) return;

    if (activeRoomId && !selectedItem.linkedSession?.archived) {
      if (roomSending) return;
      setRoomSending(true);
      if (!promptOverride) setComposerText("");
      try {
        await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/messages`, {
          content: prompt,
          inFlightPolicy: "auto",
        });
        setDetailMode("chat");
        await loadRoomMessages(activeRoomId, true);
        chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
      } catch (err: any) {
        pushToast(err?.message || "发送消息失败", "error");
      } finally {
        setRoomSending(false);
      }
    } else {
      if (askingBusy) return;
      setAskingBusy(true);
      if (!promptOverride) setComposerText("");
      setDetailMode("chat");
      try {
        const res = await apiPost<any>(
          `/api/inbox/items/${encodeURIComponent(selectedItem.key)}/ask`,
          { prompt }
        );
        setItems((prev) =>
          prev.map((it) => {
            if (it.key !== selectedItem.key) return it;
            let nextThread: QuickThreadMsg[];
            if (Array.isArray(res?.thread)) {
              nextThread = res.thread;
            } else {
              const nowIso = new Date().toISOString();
              const replyContent =
                typeof res?.reply === "string"
                  ? res.reply
                  : String(res?.reply?.content || "已收到回复");
              nextThread = [
                ...it.thread,
                { id: `u-${Date.now()}`, role: "user", content: prompt, createdAt: nowIso },
                {
                  id: `a-${Date.now() + 1}`,
                  role: "assistant",
                  content: replyContent,
                  modelUsed: res?.reply?.modelUsed || res?.modelUsed || "",
                  createdAt: nowIso,
                },
              ];
            }
            return { ...it, thread: nextThread, threadCount: nextThread.length };
          })
        );
        window.setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
      } catch (err: any) {
        pushToast(err?.message || "轻问小黑失败", "error");
      } finally {
        setAskingBusy(false);
      }
    }
  }

  async function handleStopRoom() {
    if (!activeRoomId || roomStopping) return;
    setRoomStopping(true);
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/stop`, {});
      pushToast("已请求停止生成", "default");
      await loadRoomMessages(activeRoomId, true);
    } catch (err: any) {
      pushToast(err?.message || "停止失败", "error");
    } finally {
      setRoomStopping(false);
    }
  }

  // Proactive Config & Concerns Sheet
  const loadProactiveSheetData = useCallback(async () => {
    setSheetLoading(true);
    try {
      const [cfgRes, conRes] = await Promise.allSettled([
        apiGet<any>("/api/assistant/proactive/config"),
        apiGet<any>("/api/assistant/concerns"),
      ]);
      if (cfgRes.status === "fulfilled" && cfgRes.value) {
        setProactiveConfig(normalizeProactiveConfig(cfgRes.value.config || cfgRes.value));
      }
      if (conRes.status === "fulfilled" && conRes.value) {
        const list = Array.isArray(conRes.value.concerns) ? conRes.value.concerns : [];
        setConcerns(list.map(normalizeConcern));
      }
    } finally {
      setSheetLoading(false);
    }
  }, []);

  function openProactiveSheet() {
    setSheetOpen(true);
    setConcernFormOpen(false);
    setEditingConcernId(null);
    loadProactiveSheetData();
  }

  async function handleSaveProactiveConfig() {
    if (savingConfig) return;
    if (proactiveConfig.dndEnabled && proactiveConfig.dndStart === proactiveConfig.dndEnd) {
      pushToast("开启夜间免打扰时，开始与结束时间不能相同", "warning");
      return;
    }
    setSavingConfig(true);
    try {
      const payload = {
        enabled: proactiveConfig.enabled,
        dndStart: proactiveConfig.dndEnabled ? proactiveConfig.dndStart : "00:00",
        dndEnd: proactiveConfig.dndEnabled ? proactiveConfig.dndEnd : "00:00",
        sources: proactiveConfig.sources,
        gmailPollMinutes: proactiveConfig.gmailPollMinutes,
        ledgerAlertAmount: proactiveConfig.ledgerAlertAmount,
        maxProactivePerHour: proactiveConfig.maxProactivePerHour,
        focusInstructions: proactiveConfig.focusInstructions.trim().slice(0, 4000),
      };
      const res = await apiPut<any>("/api/assistant/proactive/config", payload);
      setProactiveConfig(
        normalizeProactiveConfig(res?.config || { ...payload, dndEnabled: proactiveConfig.dndEnabled })
      );
      pushToast("主动感知与免打扰配置已保存", "success");
    } catch (err: any) {
      pushToast(err?.message || "保存主动感知配置失败", "error");
    } finally {
      setSavingConfig(false);
    }
  }

  function startAddConcern() {
    setEditingConcernId(null);
    setConcernDraft(createEmptyConcernDraft());
    setConcernFormOpen(true);
  }

  function startEditConcern(c: ConcernItem) {
    setEditingConcernId(c.id);
    setConcernDraft({
      title: c.title,
      criteria: c.criteria,
      sources: [...c.sources],
      priority: c.priority,
      notifyLevel: c.notifyLevel,
      cooldownMinutes: c.cooldownMinutes,
      checkIntervalMinutes: c.checkIntervalMinutes,
      maxAutoRunsPerDay: c.maxAutoRunsPerDay,
      fullAutonomy: c.fullAutonomy,
    });
    setConcernFormOpen(true);
  }

  async function handleSaveConcern(e: React.FormEvent) {
    e.preventDefault();
    if (savingConcern) return;
    const title = concernDraft.title.trim();
    const criteria = concernDraft.criteria.trim();
    if (title.length < 2 || title.length > 60) {
      pushToast("关注项标题需为 2–60 字", "warning");
      return;
    }
    if (criteria.length < 5) {
      pushToast("匹配规则描述至少 5 个字", "warning");
      return;
    }
    const payload = {
      title,
      criteria,
      sources: concernDraft.sources.length ? concernDraft.sources : ["gmail", "infra"],
      priority: concernDraft.priority,
      notifyLevel: concernDraft.notifyLevel,
      cooldownMinutes: concernDraft.cooldownMinutes,
      checkIntervalMinutes: concernDraft.checkIntervalMinutes,
      maxAutoRunsPerDay: concernDraft.maxAutoRunsPerDay,
      fullAutonomy:
        concernDraft.notifyLevel === "auto_execute" ? concernDraft.fullAutonomy : false,
    };

    setSavingConcern(true);
    try {
      if (editingConcernId) {
        const res = await apiPatch<any>(
          `/api/assistant/concerns/${encodeURIComponent(editingConcernId)}`,
          payload
        );
        const updated = normalizeConcern(res?.concern || { ...payload, id: editingConcernId });
        setConcerns((prev) => prev.map((c) => (c.id === editingConcernId ? updated : c)));
        pushToast("已更新关注规则", "success");
      } else {
        const res = await apiPost<any>("/api/assistant/concerns", payload);
        const created = normalizeConcern(res?.concern || res);
        setConcerns((prev) => [created, ...prev]);
        pushToast(`已新增关注规则「${created.title}」`, "success");
      }
      setConcernFormOpen(false);
      setEditingConcernId(null);
    } catch (err: any) {
      pushToast(err?.message || "保存关注规则失败", "error");
    } finally {
      setSavingConcern(false);
    }
  }

  async function handleToggleConcern(c: ConcernItem, enabled: boolean) {
    setConcerns((prev) => prev.map((x) => (x.id === c.id ? { ...x, enabled } : x)));
    try {
      await apiPatch(`/api/assistant/concerns/${encodeURIComponent(c.id)}`, { enabled });
    } catch (err: any) {
      setConcerns((prev) => prev.map((x) => (x.id === c.id ? { ...x, enabled: !enabled } : x)));
      pushToast(err?.message || "切换关注规则失败", "error");
    }
  }

  async function handleConfirmDeleteConcern() {
    if (!deleteConcernTarget || deletingConcern) return;
    const id = deleteConcernTarget.id;
    setDeletingConcern(true);
    try {
      await apiDelete(`/api/assistant/concerns/${encodeURIComponent(id)}`);
      setConcerns((prev) => prev.filter((c) => c.id !== id));
      setDeleteConcernTarget(null);
      pushToast("已删除关注规则", "success");
    } catch (err: any) {
      pushToast(err?.message || "删除关注规则失败", "error");
    } finally {
      setDeletingConcern(false);
    }
  }

  const mailMeta = selectedItem?.emailMeta || selectedItem?.meta?.emailMeta || null;

  return (
    <div className="flex h-[calc(100svh-3.5rem)] w-full overflow-hidden bg-background">
      {/* LEFT PANE: Queue */}
      <aside
        className={`flex h-full w-full flex-col border-r border-border bg-card md:w-[390px] lg:w-[430px] md:shrink-0 ${
          mobileShowReader ? "hidden md:flex" : "flex"
        }`}
      >
        {/* Top Queue Header */}
        <div className="space-y-3 border-b border-border p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrayIcon size={18} className="text-foreground" />
              <h1 className="text-base font-semibold tracking-tight text-foreground">
                收件箱
              </h1>
              {tabCounts.unread > 0 && (
                <Badge variant="destructive" className="font-mono tabular-nums">
                  {tabCounts.unread}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant="outline"
                busy={scanning}
                onClick={handleManualScan}
                title="立即触发一次全量主动巡检扫描"
              >
                <BroadcastIcon size={14} />
                立即扫描
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                busy={refreshing}
                onClick={() => loadFeed(true)}
                aria-label="刷新收件箱"
                title="刷新"
              >
                <ArrowsClockwiseIcon size={14} />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={openProactiveSheet}
                aria-label="主动感知配置"
                title="主动感知配置与关注项"
              >
                <SlidersHorizontalIcon size={15} />
              </Button>
            </div>
          </div>

          <div className="relative">
            <MagnifyingGlassIcon
              size={14}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              size="sm"
              value={searchQuery}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setSearchQuery(e.target.value)
              }
              placeholder="搜索标题、发件人、来源或内容…"
              className="pl-8"
            />
          </div>

          {/* 5 Filter Tabs */}
          <div className="overflow-x-auto">
            <SegmentedControl
              value={activeTab}
              onValueChange={(v: any) => {
                if (v) {
                  setActiveTab(v as QueueTab);
                  setCheckedKeys(new Set());
                }
              }}
              size="xs"
              fullWidth
            >
              <SegmentedControlItem value="all">
                全部 {tabCounts.all > 0 ? tabCounts.all : ""}
              </SegmentedControlItem>
              <SegmentedControlItem value="unread">
                未读 {tabCounts.unread > 0 ? tabCounts.unread : ""}
              </SegmentedControlItem>
              <SegmentedControlItem value="mail">
                邮件 {tabCounts.mail > 0 ? tabCounts.mail : ""}
              </SegmentedControlItem>
              <SegmentedControlItem value="in_progress">
                任务中 {tabCounts.in_progress > 0 ? tabCounts.in_progress : ""}
              </SegmentedControlItem>
              <SegmentedControlItem value="archived">
                已归档 {tabCounts.archived > 0 ? tabCounts.archived : ""}
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        </div>

        {/* Multi-select Batch Toolbar */}
        {checkedKeys.size > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border bg-muted/60 px-3 py-2">
            <div className="flex items-center gap-1.5">
              <Badge variant="default" className="font-mono text-[11px] tabular-nums">
                已选 {checkedKeys.size}
              </Badge>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setCheckedKeys(new Set())}
              >
                清空
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="xs"
                variant="outline"
                disabled={batchBusy}
                onClick={() => handleBatchAction("read")}
              >
                已读
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={batchBusy}
                onClick={() => handleBatchAction("unread")}
              >
                未读
              </Button>
              {activeTab === "archived" ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={batchBusy}
                  onClick={() => handleBatchAction("reopen")}
                >
                  重开
                </Button>
              ) : (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={batchBusy}
                    onClick={() => handleBatchAction("done")}
                  >
                    完成
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={batchBusy}
                    onClick={() => handleBatchAction("dismissed")}
                  >
                    忽略
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {/* Queue Scroll List */}
        <ScrollArea className="flex-1">
          {loading && items.length === 0 ? (
            <div className="space-y-2.5 p-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded-lg" />
              ))}
            </div>
          ) : error && items.length === 0 ? (
            <div className="p-4">
              <Alert variant="destructive">
                <AlertDescription className="space-y-2">
                  <div>{error}</div>
                  <Button size="xs" variant="outline" onClick={() => loadFeed(false)}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="px-4 py-14">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <TrayIcon size={20} />
                  </EmptyMedia>
                  <EmptyTitle>当前分组暂无收件</EmptyTitle>
                  <EmptyDescription>
                    新的邮件摘要、系统告警、待批提案或巡检报告将自动同步到这里。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {filteredItems.map((it) => {
                const isSelected = it.key === selectedKey;
                const isChecked = checkedKeys.has(it.key);
                const triage = TRIAGE_META[it.triageLevel] || TRIAGE_META.notice;
                const srcLabel = SOURCE_LABELS[it.source] || it.source;

                return (
                  <div
                    key={it.key}
                    onClick={() => selectItem(it)}
                    className={`group flex cursor-pointer items-start gap-2.5 px-3.5 py-3 transition-colors ${
                      isSelected
                        ? "bg-accent/80"
                        : "hover:bg-accent/40"
                    }`}
                  >
                    <div
                      className="pt-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        size="sm"
                        checked={isChecked}
                        onCheckedChange={() => toggleChecked(it.key)}
                        aria-label={`勾选 ${it.title}`}
                      />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {it.unread && (
                            <span
                              className="size-2 shrink-0 rounded-full bg-primary"
                              aria-label="未读"
                            />
                          )}
                          <span
                            className={`truncate text-sm ${
                              it.unread
                                ? "font-semibold text-foreground"
                                : "font-medium text-foreground/85"
                            }`}
                          >
                            {it.title}
                          </span>
                        </div>
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                          {fmtRelative(it.updatedAt || it.createdAt)}
                        </span>
                      </div>

                      {it.summary && (
                        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {it.summary}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                          {srcLabel}
                        </Badge>
                        {it.triageLevel !== "notice" && (
                          <Badge variant={triage.variant} className="px-1.5 py-0 text-[10px]">
                            {triage.label}
                          </Badge>
                        )}
                        {it.proposal?.status === "pending" && (
                          <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                            待审批
                          </Badge>
                        )}
                        {it.linkedSession?.roomId && !it.linkedSession.archived && (
                          <Badge variant="success" className="px-1.5 py-0 text-[10px]">
                            {it.linkedSession.isBusy ? "追踪执行中" : "追踪会话"}
                          </Badge>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </aside>

      {/* RIGHT PANE: Reader + Embedded 小黑 Context Chat */}
      <main
        className={`flex h-full min-w-0 flex-1 flex-col bg-background ${
          mobileShowReader ? "flex" : "hidden md:flex"
        }`}
      >
        {!selectedItem ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <EnvelopeOpenIcon size={24} />
                </EmptyMedia>
                <EmptyTitle>选择一条收件查看详情</EmptyTitle>
                <EmptyDescription>
                  在左侧列表点选任意通知、邮件或提案，即可审阅内容并与小黑展开上下文协作。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <>
            {/* Reader Header */}
            <div className="space-y-3 border-b border-border bg-card px-4 py-3.5 md:px-6">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="mt-0.5 md:hidden"
                    onClick={() => setMobileShowReader(false)}
                    aria-label="返回列表"
                  >
                    <ArrowLeftIcon size={15} />
                  </Button>
                  <div className="min-w-0 space-y-1.5">
                    <h2 className="text-base font-semibold leading-snug text-foreground md:text-lg">
                      {selectedItem.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge variant="outline">
                        {SOURCE_LABELS[selectedItem.source] || selectedItem.source}
                      </Badge>
                      <Badge
                        variant={(TRIAGE_META[selectedItem.triageLevel] || TRIAGE_META.notice).variant}
                      >
                        {(TRIAGE_META[selectedItem.triageLevel] || TRIAGE_META.notice).label}
                      </Badge>
                      {selectedItem.status === "done" && <Badge variant="success">已归档</Badge>}
                      <span>·</span>
                      <span>{fmtDate(selectedItem.updatedAt || selectedItem.createdAt)}</span>
                    </div>
                  </div>
                </div>

                {/* Quick Actions */}
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                  {selectedItem.status === "done" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      busy={Boolean(itemBusy[selectedItem.key])}
                      onClick={() => handleSingleAction(selectedItem, "reopen")}
                    >
                      <ArrowCounterClockwiseIcon size={13} />
                      重开
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        busy={Boolean(itemBusy[selectedItem.key])}
                        disabled={!selectedItem.canComplete}
                        title={
                          selectedItem.canComplete
                            ? "标记完成并归档"
                            : selectedItem.completeBlockReason || "会话执行中"
                        }
                        onClick={() => handleSingleAction(selectedItem, "done")}
                      >
                        <CheckIcon size={13} />
                        完成
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        busy={Boolean(itemBusy[selectedItem.key])}
                        onClick={() => handleSingleAction(selectedItem, "dismissed")}
                      >
                        <XIcon size={13} />
                        忽略
                      </Button>
                    </>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    busy={Boolean(itemBusy[selectedItem.key])}
                    onClick={() =>
                      handleSingleAction(selectedItem, selectedItem.unread ? "read" : "unread")
                    }
                    title={selectedItem.unread ? "标为已读" : "标为未读"}
                  >
                    {selectedItem.unread ? <EnvelopeOpenIcon size={13} /> : <EnvelopeIcon size={13} />}
                    {selectedItem.unread ? "已读" : "未读"}
                  </Button>
                </div>
              </div>

              {/* AI Action Bar + Mode Switch */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <SegmentedControl
                  value={detailMode}
                  onValueChange={(v: any) => {
                    if (v === "detail" || v === "chat") setDetailMode(v);
                  }}
                  size="xs"
                >
                  <SegmentedControlItem value="detail">收件详情</SegmentedControlItem>
                  <SegmentedControlItem value="chat">
                    小黑对话{" "}
                    {activeRoomId
                      ? `(${activeRoomMsgs.length})`
                      : selectedItem.thread.length > 0
                        ? `(${selectedItem.thread.length})`
                        : ""}
                  </SegmentedControlItem>
                </SegmentedControl>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    busy={investigatingKey === selectedItem.key}
                    onClick={() => handleInvestigate(selectedItem)}
                  >
                    <SparkleIcon size={13} />
                    深度调查
                  </Button>
                  <Button
                    size="xs"
                    variant={activeRoomId ? "secondary" : "default"}
                    busy={forkingKey === selectedItem.key}
                    onClick={() => handleForkToRoom(selectedItem)}
                  >
                    <GitForkIcon size={13} />
                    {activeRoomId ? "查看追踪会话" : "转入追踪会话"}
                  </Button>
                  {activeRoomId && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => navigate("agent-chat", { roomId: activeRoomId })}
                      title="在完整 AI 协同工作台打开此会话"
                    >
                      <ArrowSquareOutIcon size={13} />
                      全屏会话
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* Body Area */}
            <ScrollArea className="flex-1">
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 md:p-6">
                {/* Proposal Decision Card (always visible at top if present) */}
                {selectedItem.proposal && (
                  <Card className="border-info-border bg-info-soft/20">
                    <CardHeader className="pb-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                          <CheckCircleIcon size={16} className="text-info-soft-foreground" />
                          <span>{selectedItem.proposal.title || "小黑待批提案"}</span>
                        </CardTitle>
                        <Badge
                          variant={
                            (
                              PROPOSAL_STATUS_META[selectedItem.proposal.status || "pending"] ||
                              PROPOSAL_STATUS_META.pending
                            ).variant
                          }
                        >
                          {
                            (
                              PROPOSAL_STATUS_META[selectedItem.proposal.status || "pending"] ||
                              PROPOSAL_STATUS_META.pending
                            ).label
                          }
                        </Badge>
                      </div>
                      {selectedItem.proposal.summary && (
                        <CardDescription className="text-foreground/80">
                          {selectedItem.proposal.summary}
                        </CardDescription>
                      )}
                    </CardHeader>

                    <CardContent className="space-y-3 pt-0">
                      {selectedItem.proposal.errorText && (
                        <div className="rounded-md border border-destructive-border bg-destructive-soft px-3 py-2 text-xs text-destructive-soft-foreground">
                          {selectedItem.proposal.errorText}
                        </div>
                      )}

                      {(selectedItem.proposal.status === "pending" ||
                        selectedItem.proposal.status === "failed") && (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="sm"
                            busy={decidingProposalId === selectedItem.proposal.id}
                            onClick={() =>
                              handleDecideProposal(selectedItem.proposal!.id, "approve")
                            }
                          >
                            <CheckIcon size={14} />
                            {selectedItem.proposal.status === "failed" ? "重试批准执行" : "批准并执行"}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={decidingProposalId === selectedItem.proposal.id}
                            onClick={() =>
                              handleDecideProposal(selectedItem.proposal!.id, "dismiss")
                            }
                          >
                            <XIcon size={14} />
                            忽略提案
                          </Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )}

                {detailMode === "detail" ? (
                  <>
                    {/* Mail Header Meta */}
                    {mailMeta && (
                      <Card>
                        <CardContent className="space-y-1.5 p-4 text-xs">
                          {mailMeta.from && (
                            <div className="flex gap-2">
                              <span className="w-14 shrink-0 text-muted-foreground">发件人</span>
                              <span className="font-mono text-foreground">{mailMeta.from}</span>
                            </div>
                          )}
                          {mailMeta.to && (
                            <div className="flex gap-2">
                              <span className="w-14 shrink-0 text-muted-foreground">收件人</span>
                              <span className="font-mono text-foreground">{mailMeta.to}</span>
                            </div>
                          )}
                          {mailMeta.subject && (
                            <div className="flex gap-2">
                              <span className="w-14 shrink-0 text-muted-foreground">主题</span>
                              <span className="font-medium text-foreground">{mailMeta.subject}</span>
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    )}

                    {/* Main Summary / Detail */}
                    <Card>
                      <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-semibold">事件摘要与正文</CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-3 text-sm leading-relaxed text-foreground">
                        {selectedItem.summary && (
                          <p className="whitespace-pre-wrap">{selectedItem.summary}</p>
                        )}
                        {selectedItem.reason && selectedItem.reason !== selectedItem.summary && (
                          <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground whitespace-pre-wrap">
                            {selectedItem.reason}
                          </div>
                        )}
                        {selectedItem.dotReport?.summary && (
                          <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm whitespace-pre-wrap">
                            {String(selectedItem.dotReport.summary)}
                          </div>
                        )}
                        {selectedItem.rawDetail && (
                          <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
                            {selectedItem.rawDetail}
                          </pre>
                        )}
                      </CardContent>
                    </Card>

                    {/* Investigations Results */}
                    {selectedItem.investigations.length > 0 && (
                      <Card>
                        <CardHeader className="pb-2">
                          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                            <SparkleIcon size={15} />
                            深度调查结论 ({selectedItem.investigations.length})
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3">
                          {selectedItem.investigations.map((inv, idx) => (
                            <div
                              key={inv.id || idx}
                              className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-foreground">
                                  {inv.title || `深度排查 #${idx + 1}`}
                                </span>
                                <Badge variant={inv.status === "done" ? "success" : "secondary"}>
                                  {inv.status || "已完成"}
                                </Badge>
                              </div>
                              <p className="whitespace-pre-wrap leading-relaxed text-muted-foreground">
                                {inv.result || inv.summary || inv.output || "正在执行排查…"}
                              </p>
                            </div>
                          ))}
                        </CardContent>
                      </Card>
                    )}

                    {/* Suggested Quick Actions */}
                    {selectedItem.nextActions.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-xs font-medium text-muted-foreground">
                          推荐快捷指令（点击即向小黑发起提问）
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {selectedItem.nextActions.slice(0, 3).map((act, idx) => (
                            <Button
                              key={act.id || idx}
                              size="xs"
                              variant="outline"
                              onClick={() => handleSendComposer(act.prompt)}
                            >
                              <ChatCircleDotsIcon size={13} />
                              {act.title}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  /* Embedded 小黑 Context Chat */
                  <div className="space-y-3">
                    <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <RobotIcon size={14} className="text-foreground" />
                        {activeRoomId
                          ? `已关联追踪会话 (${activeRoomId})`
                          : "轻量上下文问答模式（点击右上「转入追踪会话」可升级为持久化任务会话）"}
                      </span>
                      {activeRoomId && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => loadRoomMessages(activeRoomId, false)}
                        >
                          <ArrowsClockwiseIcon size={12} />
                          同步
                        </Button>
                      )}
                    </div>

                    {activeRoomId ? (
                      roomLoading && activeRoomMsgs.length === 0 ? (
                        <div className="space-y-3">
                          <Skeleton className="h-16 w-3/4 rounded-xl" />
                          <Skeleton className="ml-auto h-14 w-2/3 rounded-xl" />
                        </div>
                      ) : activeRoomMsgs.length === 0 ? (
                        <div className="py-10 text-center text-sm text-muted-foreground">
                          追踪会话已就绪，在下方输入指令即可与小黑继续协作。
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {activeRoomMsgs.map((msg) => {
                            const isUser =
                              msg.role === "user" || msg.senderType === "user";
                            const inFlight = isRoomMessageInFlight(msg);
                            return (
                              <div
                                key={msg.id}
                                className={`flex flex-col gap-1 ${
                                  isUser ? "items-end" : "items-start"
                                }`}
                              >
                                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                  <span>{isUser ? "我" : msg.roleName || "小黑"}</span>
                                  {msg.modelUsed && (
                                    <span className="font-mono opacity-75">{msg.modelUsed}</span>
                                  )}
                                  <span>·</span>
                                  <span>{fmtRelative(msg.createdAt)}</span>
                                </div>
                                <div
                                  className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                                    isUser
                                      ? "bg-primary text-primary-foreground"
                                      : "border border-border bg-card text-foreground"
                                  }`}
                                >
                                  {msg.content || (inFlight ? "小黑正在思考并执行中…" : "（空消息）")}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )
                    ) : selectedItem.thread.length === 0 ? (
                      <div className="py-10 text-center text-sm text-muted-foreground">
                        暂无对话记录。直接在下方「轻问一句」，或点击「转入追踪会话」开启多步排查。
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {selectedItem.thread.map((msg, idx) => {
                          const isUser = msg.role === "user";
                          return (
                            <div
                              key={msg.id || idx}
                              className={`flex flex-col gap-1 ${
                                isUser ? "items-end" : "items-start"
                              }`}
                            >
                              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span>{isUser ? "我" : "小黑"}</span>
                                {msg.modelUsed && (
                                  <span className="font-mono opacity-75">{msg.modelUsed}</span>
                                )}
                                <span>·</span>
                                <span>{fmtRelative(msg.createdAt)}</span>
                              </div>
                              <div
                                className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                                  isUser
                                    ? "bg-primary text-primary-foreground"
                                    : "border border-border bg-card text-foreground"
                                }`}
                              >
                                {msg.content}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div ref={chatEndRef} />
                  </div>
                )}
              </div>
            </ScrollArea>

            {/* Bottom Persistent 小黑 Context Composer */}
            <div className="border-t border-border bg-card p-3 md:px-6">
              <div className="mx-auto flex w-full max-w-3xl items-end gap-2">
                <Textarea
                  rows={2}
                  value={composerText}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setComposerText(e.target.value)
                  }
                  onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSendComposer();
                    }
                  }}
                  placeholder={
                    activeRoomId
                      ? "在追踪会话中继续向小黑下达指令…（Enter 发送，Shift+Enter 换行）"
                      : "围绕此条收件向小黑轻问一句…（Enter 发送，Shift+Enter 换行）"
                  }
                  className="min-h-11 resize-none text-sm"
                />

                {activeRoomId && activeRoomRunning ? (
                  <Button
                    variant="destructive-outline"
                    size="sm"
                    busy={roomStopping}
                    onClick={handleStopRoom}
                  >
                    <StopCircleIcon size={15} />
                    停止
                  </Button>
                ) : null}

                <Button
                  size="sm"
                  busy={askingBusy || roomSending}
                  disabled={!composerText.trim()}
                  onClick={() => handleSendComposer()}
                >
                  <PaperPlaneTiltIcon size={15} />
                  {activeRoomId ? "发送" : "轻问一句"}
                </Button>
              </div>
            </div>
          </>
        )}
      </main>

      {/* Slide-out Sheet: Proactive Config & Concerns */}
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent className="flex w-full flex-col sm:max-w-xl">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <SlidersHorizontalIcon size={18} />
              主动感知配置与关注项
            </SheetTitle>
            <SheetDescription>
              控制小黑的后台主动巡检频率、夜间免打扰窗口、数据源范围与自定义关注规则。
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="mt-4 flex-1 pr-2">
            {sheetLoading ? (
              <div className="space-y-4">
                <Skeleton className="h-32 w-full rounded-xl" />
                <Skeleton className="h-44 w-full rounded-xl" />
              </div>
            ) : (
              <div className="space-y-5 pb-6">
                {/* Section 1: Proactive Config */}
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <CardTitle className="text-sm font-semibold">巡检与免打扰设置</CardTitle>
                        <CardDescription>开启后小黑将按周期扫描异常并汇总至收件箱</CardDescription>
                      </div>
                      <Switch
                        checked={proactiveConfig.enabled}
                        onCheckedChange={(checked: boolean) =>
                          setProactiveConfig((p) => ({ ...p, enabled: checked }))
                        }
                      />
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-4">
                    {/* DND Window */}
                    <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                          <MoonIcon size={15} />
                          夜间免打扰窗口
                        </span>
                        <Switch
                          size="sm"
                          checked={proactiveConfig.dndEnabled}
                          onCheckedChange={(checked: boolean) =>
                            setProactiveConfig((p) => ({ ...p, dndEnabled: checked }))
                          }
                        />
                      </div>

                      {proactiveConfig.dndEnabled && (
                        <div className="grid grid-cols-2 gap-3 pt-1">
                          <div className="space-y-1">
                            <Label className="text-xs">开始时间</Label>
                            <Select
                              value={proactiveConfig.dndStart}
                              onValueChange={(v: any) => {
                                if (v) setProactiveConfig((p) => ({ ...p, dndStart: v }));
                              }}
                              size="sm"
                            >
                              <SelectTrigger className="w-full font-mono">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectList>
                                  {HOUR_OPTIONS.map((h) => (
                                    <SelectItem key={h} value={h}>
                                      {h}
                                    </SelectItem>
                                  ))}
                                </SelectList>
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="space-y-1">
                            <Label className="text-xs">结束时间</Label>
                            <Select
                              value={proactiveConfig.dndEnd}
                              onValueChange={(v: any) => {
                                if (v) setProactiveConfig((p) => ({ ...p, dndEnd: v }));
                              }}
                              size="sm"
                            >
                              <SelectTrigger className="w-full font-mono">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectList>
                                  {HOUR_OPTIONS.map((h) => (
                                    <SelectItem key={h} value={h}>
                                      {h}
                                    </SelectItem>
                                  ))}
                                </SelectList>
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Data Sources Toggles */}
                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">感知数据源开关</Label>
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            ["gmail", "Gmail 邮件"],
                            ["infra", "基础设施告警"],
                            ["notes", "随手记待办"],
                            ["ledger", "往来账波动"],
                          ] as const
                        ).map(([k, lbl]) => (
                          <label
                            key={k}
                            className="flex cursor-pointer items-center justify-between rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs"
                          >
                            <span>{lbl}</span>
                            <Switch
                              size="sm"
                              checked={proactiveConfig.sources[k]}
                              onCheckedChange={(checked: boolean) =>
                                setProactiveConfig((p) => ({
                                  ...p,
                                  sources: { ...p.sources, [k]: checked },
                                }))
                              }
                            />
                          </label>
                        ))}
                      </div>
                    </div>

                    {/* Rate Limit & Poll Interval */}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-xs">每小时主动提醒上限</Label>
                        <Select
                          value={String(proactiveConfig.maxProactivePerHour)}
                          onValueChange={(v: any) => {
                            const n = Number(v);
                            if (Number.isFinite(n)) {
                              setProactiveConfig((p) => ({ ...p, maxProactivePerHour: n }));
                            }
                          }}
                          size="sm"
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              {Array.from({ length: 10 }, (_, idx) => idx + 1).map((n) => (
                                <SelectItem key={n} value={String(n)}>
                                  {n} 条 / 小时
                                </SelectItem>
                              ))}
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1">
                        <Label className="text-xs">Gmail 巡检周期</Label>
                        <Select
                          value={String(proactiveConfig.gmailPollMinutes)}
                          onValueChange={(v: any) => {
                            const n = Number(v);
                            if (Number.isFinite(n)) {
                              setProactiveConfig((p) => ({ ...p, gmailPollMinutes: n }));
                            }
                          }}
                          size="sm"
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              {[15, 30, 60, 120, 240].map((m) => (
                                <SelectItem key={m} value={String(m)}>
                                  每 {m} 分钟
                                </SelectItem>
                              ))}
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {/* Focus Instructions */}
                    <div className="space-y-1.5">
                      <Label htmlFor="ibx-focus-note" className="text-xs">
                        全局关注偏好与过滤指令
                      </Label>
                      <Textarea
                        id="ibx-focus-note"
                        rows={3}
                        value={proactiveConfig.focusInstructions}
                        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                          setProactiveConfig((p) => ({ ...p, focusInstructions: e.target.value }))
                        }
                        placeholder="例如：重点盯紧域名续费、异地登录安全提醒；自动忽略营销邮件和日常构建成功通知…"
                        className="text-xs"
                      />
                    </div>

                    <div className="flex justify-end">
                      <Button size="sm" busy={savingConfig} onClick={handleSaveProactiveConfig}>
                        保存感知配置
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                <Separator />

                {/* Section 2: Concerns CRUD */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">
                        自定义关注项 ({concerns.length})
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        配置小黑重点盯防的事件模式与提醒级别
                      </p>
                    </div>
                    <Button size="xs" onClick={startAddConcern}>
                      <PlusIcon size={13} />
                      新增关注项
                    </Button>
                  </div>

                  {/* Inline Add / Edit Concern Form */}
                  {concernFormOpen && (
                    <Card className="border-primary/40">
                      <CardHeader className="pb-2">
                        <CardTitle className="text-sm">
                          {editingConcernId ? "编辑关注项" : "新建关注项"}
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <form onSubmit={handleSaveConcern} className="space-y-3">
                          <div className="space-y-1">
                            <Label htmlFor="concern-title" className="text-xs">
                              规则标题 *
                            </Label>
                            <Input
                              id="concern-title"
                              size="sm"
                              value={concernDraft.title}
                              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                setConcernDraft((p) => ({ ...p, title: e.target.value }))
                              }
                              placeholder="例如：GitHub CI 构建失败 / 账号异地登录"
                            />
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor="concern-criteria" className="text-xs">
                              匹配规则与处理说明 *
                            </Label>
                            <Textarea
                              id="concern-criteria"
                              rows={3}
                              value={concernDraft.criteria}
                              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                                setConcernDraft((p) => ({ ...p, criteria: e.target.value }))
                              }
                              placeholder="描述需要重点捕获的信号与应忽略的场景…"
                              className="text-xs"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <Label className="text-xs">监控数据源</Label>
                            <div className="flex flex-wrap gap-3">
                              {CONCERN_SOURCES_OPTIONS.map((opt) => {
                                const checked = concernDraft.sources.includes(opt.key);
                                return (
                                  <label
                                    key={opt.key}
                                    className="inline-flex cursor-pointer items-center gap-1.5 text-xs"
                                  >
                                    <Checkbox
                                      size="sm"
                                      checked={checked}
                                      onCheckedChange={(next) => {
                                        const isOn = next === true;
                                        setConcernDraft((p) => ({
                                          ...p,
                                          sources: isOn
                                            ? Array.from(new Set([...p.sources, opt.key]))
                                            : p.sources.filter((s) => s !== opt.key),
                                        }));
                                      }}
                                    />
                                    <span>{opt.label}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="space-y-1">
                              <Label className="text-xs">优先级</Label>
                              <Select
                                value={concernDraft.priority}
                                onValueChange={(v: any) => {
                                  if (v) setConcernDraft((p) => ({ ...p, priority: v }));
                                }}
                                size="sm"
                              >
                                <SelectTrigger className="w-full">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    <SelectItem value="high">高优</SelectItem>
                                    <SelectItem value="normal">普通</SelectItem>
                                    <SelectItem value="low">低</SelectItem>
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>

                            <div className="space-y-1">
                              <Label className="text-xs">触发响应方式</Label>
                              <Select
                                value={concernDraft.notifyLevel}
                                onValueChange={(v: any) => {
                                  if (v) setConcernDraft((p) => ({ ...p, notifyLevel: v }));
                                }}
                                size="sm"
                              >
                                <SelectTrigger className="w-full">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    <SelectItem value="digest_only">仅记入收件箱</SelectItem>
                                    <SelectItem value="proactive_chat">提醒并给建议</SelectItem>
                                    <SelectItem value="proposal">生成待批提案</SelectItem>
                                    <SelectItem value="auto_execute">自主处理（免审）</SelectItem>
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </div>
                          </div>

                          <div className="flex justify-end gap-2 pt-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                setConcernFormOpen(false);
                                setEditingConcernId(null);
                              }}
                            >
                              取消
                            </Button>
                            <Button type="submit" size="xs" busy={savingConcern}>
                              {editingConcernId ? "保存规则" : "添加规则"}
                            </Button>
                          </div>
                        </form>
                      </CardContent>
                    </Card>
                  )}

                  {/* Concerns List */}
                  {concerns.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                      暂无自定义关注项，点击「新增关注项」添加需要盯防的事件。
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {concerns.map((c) => (
                        <div
                          key={c.id}
                          className="space-y-2 rounded-xl border border-border bg-card p-3.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-medium text-foreground">
                                  {c.title}
                                </span>
                                <Badge
                                  variant={
                                    c.priority === "high"
                                      ? "destructive"
                                      : c.priority === "low"
                                        ? "secondary"
                                        : "info"
                                  }
                                >
                                  {c.priority === "high"
                                    ? "高优"
                                    : c.priority === "low"
                                      ? "低"
                                      : "普通"}
                                </Badge>
                              </div>
                              <p className="line-clamp-2 text-xs text-muted-foreground whitespace-pre-wrap">
                                {c.criteria}
                              </p>
                            </div>

                            <Switch
                              size="sm"
                              checked={c.enabled}
                              onCheckedChange={(checked: boolean) =>
                                handleToggleConcern(c, checked)
                              }
                            />
                          </div>

                          <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                            <div className="flex flex-wrap gap-1">
                              {c.sources.map((s) => (
                                <Badge key={s} variant="outline" className="text-[10px]">
                                  {SOURCE_LABELS[s] || s}
                                </Badge>
                              ))}
                            </div>
                            <div className="flex items-center gap-1">
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                onClick={() => startEditConcern(c)}
                                aria-label="编辑关注项"
                              >
                                <PencilSimpleIcon size={13} />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                onClick={() => setDeleteConcernTarget(c)}
                                aria-label="删除关注项"
                                className="text-destructive-soft-foreground hover:bg-destructive-soft"
                              >
                                <TrashIcon size={13} />
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* Delete Concern Confirm */}
      <AlertDialog
        open={Boolean(deleteConcernTarget)}
        onOpenChange={(open: boolean) => {
          if (!open && !deletingConcern) setDeleteConcernTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除关注规则</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除关注规则「{deleteConcernTarget?.title}」吗？删除后小黑将不再按此规则主动提醒。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingConcern}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deletingConcern}
              onClick={handleConfirmDeleteConcern}
            >
              {deletingConcern ? "删除中…" : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
