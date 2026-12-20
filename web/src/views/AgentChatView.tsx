import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { copyText, fmtBytes, fmtTimeShort } from "@/lib/format";
import { kuroSse } from "@/lib/sse";
import { RichMessageRenderer, stripSkillPromptNotes } from "@/components/rich-message-renderer";
import {
  MissionDeckPanel,
  type ChatArtifact,
  type ChatMessage,
  type ChatModel,
  type ChatRole,
  type ChatRoom,
  type ChatSkill,
  type ChatTodo,
  type VaultSecretRequest,
} from "./MissionDeckPanel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Dot,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuList,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectList,
  SelectTrigger,
  SelectValue,
  Separator,
  Spinner,
  Textarea,
  cn,
} from "@/components/ui";
import {
  ArrowBendUpLeftIcon,
  ArrowCounterClockwiseIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  AtIcon,
  BrainIcon,
  BroomIcon,
  CaretDownIcon,
  ChatCircleDotsIcon,
  CheckIcon,
  ArrowsInLineVerticalIcon,
  DotsThreeIcon,
  EyeIcon,
  EyeSlashIcon,
  FileIcon,
  GitBranchIcon,
  GitForkIcon,
  HashIcon,
  KeyIcon,
  LockSimpleIcon,
  PaperPlaneTiltIcon,
  PaperclipIcon,
  PlusIcon,
  RobotIcon,
  ShieldCheckIcon,
  ShieldWarningIcon,
  SidebarSimpleIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  StopCircleIcon,
  TrashIcon,
  WrenchIcon,
  XIcon,
} from "@phosphor-icons/react";

// =============================================================================
// Helpers & Constants
// =============================================================================

const ACTIVE_STATUS_SET = new Set(["running", "queued", "streaming"]);
const APPROVAL_STATUS_SET = new Set(["approval_required", "waiting_approval"]);

function isMsgRunning(m?: ChatMessage | null): boolean {
  return Boolean(m && ACTIVE_STATUS_SET.has(String(m.status || "").toLowerCase()));
}

function getRoleInitial(name?: string): string {
  const s = String(name || "A").trim();
  return s.slice(0, 1).toUpperCase() || "A";
}

function extractThinkingSummary(msg: ChatMessage) {
  const traces = Array.isArray(msg.traces) ? msg.traces : [];
  const thoughtParts: string[] = [];
  const toolSteps: Array<{ name: string; status: string; detail: string }> = [];

  for (const tr of traces) {
    if (!tr || typeof tr !== "object") continue;
    const rawType = String(tr.type || tr.kind || "").trim().toLowerCase();
    if (rawType === "thought" || rawType === "thinking" || rawType === "reasoning") {
      const txt = String(tr.detail || tr.output || tr.summary || tr.text || tr.title || "").trim();
      if (txt) thoughtParts.push(txt);
      continue;
    }
    if (rawType === "progress") continue;
    const name = String(tr.title || tr.label || tr.tool || tr.name || "工具调用").trim();
    const status = String(tr.status || "completed").trim().toLowerCase();
    const detail = String(tr.output || tr.detail || tr.summary || "").trim();
    toolSteps.push({ name, status, detail });
  }
  const liveThought = String(msg.thinkingText || msg.meta?.liveThought || "").trim();
  if (liveThought && !thoughtParts.includes(liveThought)) {
    thoughtParts.push(liveThought);
  }
  return {
    thoughtText: thoughtParts.join("\n\n").trim(),
    toolSteps,
    hasSteps: thoughtParts.length > 0 || toolSteps.length > 0,
  };
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

// =============================================================================
// Sub-Components: Approval Card, Vault Secret Card, GenUI Blocks
// =============================================================================

function ApprovalGateCard({
  msg,
  roomId,
  onResolved,
}: {
  msg: ChatMessage;
  roomId: string;
  onResolved: () => void | Promise<void>;
}) {
  const { pushToast } = useApp();
  const [note, setNote] = useState("");
  const [scope, setScope] = useState<"once" | "session">("once");
  const [submitting, setSubmitting] = useState<"approve" | "deny" | null>(null);

  const isWorkflowApproval = Boolean(
    msg.routeMode === "steward_approval_request" ||
      (msg.meta?.pendingApproval && !APPROVAL_STATUS_SET.has(String(msg.status || "")))
  );
  const info = msg.approval || msg.meta?.pendingApproval || {};

  async function submitDecision(decision: "approve" | "deny") {
    setSubmitting(decision);
    try {
      if (isWorkflowApproval) {
        await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(roomId)}/workflow/decide`, {
          decision: decision === "approve" ? "approve" : "reject",
          batchId: msg.meta?.collabBatchId || "",
          messageId: msg.id,
          note: note.trim(),
        });
      } else {
        await apiPost(`/api/agent-chat/messages/${encodeURIComponent(msg.id)}/approve`, {
          decision,
          scope,
          note: note.trim(),
          digest: info.digest || "",
        });
      }
      pushToast(decision === "approve" ? "已批准执行该操作" : "已拒绝该敏感操作", "success");
      await onResolved();
    } catch (e: any) {
      pushToast(e?.message || "提交审批决策失败", "error");
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <div className="mt-3 rounded-xl border border-warning-border bg-warning-soft/70 p-3.5">
      <div className="flex items-start gap-2.5">
        <ShieldWarningIcon size={18} className="mt-0.5 shrink-0 text-warning-soft-foreground" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-warning-soft-foreground">
              需要人工审批确认
            </span>
            {info.tool && (
              <Badge variant="outline" rounded="default" className="font-mono text-[11px]">
                {info.tool}
              </Badge>
            )}
          </div>
          {(info.reason || info.risk) && (
            <p className="text-xs leading-relaxed text-foreground">
              {info.reason || info.risk}
            </p>
          )}
          {info.command && (
            <pre className="overflow-x-auto rounded-md border border-border bg-background/80 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
              {info.command}
            </pre>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!isWorkflowApproval && (
              <Select value={scope} onValueChange={(v) => setScope(v === "session" ? "session" : "once")}>
                <SelectTrigger size="xs" className="w-28 bg-background">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="once">仅本次放行</SelectItem>
                    <SelectItem value="session">本会话放行</SelectItem>
                  </SelectList>
                </SelectContent>
              </Select>
            )}
            <Input
              size="xs"
              placeholder="可选：补充审批备注..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="max-w-xs flex-1 bg-background"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <Button
              size="xs"
              busy={submitting === "approve"}
              disabled={submitting !== null}
              onClick={() => submitDecision("approve")}
            >
              <CheckIcon size={13} />
              <span>批准执行</span>
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              busy={submitting === "deny"}
              disabled={submitting !== null}
              onClick={() => submitDecision("deny")}
            >
              <XIcon size={13} />
              <span>拒绝</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function VaultFulfillmentCard({
  request,
  onResolved,
}: {
  request: VaultSecretRequest;
  onResolved: () => void | Promise<void>;
}) {
  const { pushToast } = useApp();
  const [secretValue, setSecretValue] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState<"fulfill" | "cancel" | null>(null);

  async function handleFulfill(e: React.FormEvent) {
    e.preventDefault();
    if (!secretValue.trim()) {
      pushToast("请输入凭据内容", "warning");
      return;
    }
    setBusy("fulfill");
    try {
      await apiPost(`/api/vault/requests/${encodeURIComponent(request.id)}/fulfill`, {
        value: secretValue,
        label: request.label,
        category: request.category,
        targetHost: request.targetHost,
      });
      setSecretValue("");
      pushToast(`凭据 vault://${request.secretKey} 已加密入库并续跑任务`, "success");
      await onResolved();
    } catch (err: any) {
      pushToast(err?.message || "凭据入库失败", "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleCancel() {
    setBusy("cancel");
    try {
      await apiPost(`/api/vault/requests/${encodeURIComponent(request.id)}/cancel`, {
        reason: "用户在聊天室取消采集",
      });
      pushToast("已取消凭据采集请求", "default");
      await onResolved();
    } catch (err: any) {
      pushToast(err?.message || "取消失败", "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="my-2.5 rounded-xl border border-info-border bg-info-soft/50 p-3.5">
      <div className="flex items-start gap-2.5">
        <KeyIcon size={18} className="mt-0.5 shrink-0 text-info-soft-foreground" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-foreground">
              安全凭据采集 · 零明文加密入库
            </span>
            <Badge variant="info" rounded="default" className="font-mono text-[11px]">
              vault://{request.secretKey}
            </Badge>
            {request.mode === "update" && (
              <Badge variant="warning" rounded="default">
                更新失效凭据
              </Badge>
            )}
          </div>
          {request.reason && <p className="text-xs text-muted-foreground">{request.reason}</p>}
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            {request.label && <span>名称：{request.label}</span>}
            {request.targetHost && <span>· 目标：{request.targetHost}</span>}
            {request.category && <span>· 类型：{request.category}</span>}
          </div>

          <form onSubmit={handleFulfill} className="space-y-2 pt-1">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Input
                  size="sm"
                  type={showSecret ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="粘贴密钥 / Token / 密码（提交后直接加密存入 Vault，不留明文记录）"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  className="bg-background pr-8 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret((s) => !s)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showSecret ? "隐藏明文" : "显示明文"}
                >
                  {showSecret ? <EyeSlashIcon size={14} /> : <EyeIcon size={14} />}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button type="submit" size="xs" busy={busy === "fulfill"} disabled={busy !== null || !secretValue.trim()}>
                <LockSimpleIcon size={12} />
                <span>加密入库并继续</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                busy={busy === "cancel"}
                disabled={busy !== null}
                onClick={handleCancel}
              >
                取消请求
              </Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

function GenUiBlocksSection({
  blocks,
  disabled,
  onSendPrompt,
  onFillComposer,
  onNavigate,
}: {
  blocks: any[];
  disabled?: boolean;
  onSendPrompt: (text: string) => void;
  onFillComposer: (text: string) => void;
  onNavigate: (view: string) => void;
}) {
  const { pushToast } = useApp();
  if (!Array.isArray(blocks) || blocks.length === 0) return null;

  function handleActionClick(act: any) {
    if (!act || typeof act !== "object") return;
    const kind = String(act.kind || act.action || act.type || "").toLowerCase();
    const view = String(act.view || act.target || act.route || act.params?.view || "").trim();
    const prompt = String(act.prompt ?? act.message ?? act.query ?? act.label ?? act.text ?? "").trim();
    const value = String(act.value ?? act.copy ?? act.textToCopy ?? "").trim();

    if (kind === "navigate" || kind === "nav" || kind === "route" || kind === "open" || (act.actionId === "view.navigate_target" && view)) {
      if (view) onNavigate(view);
      return;
    }
    if (kind === "copy") {
      if (value || prompt) {
        void copyText(value || prompt);
        pushToast("已复制到剪贴板", "success");
      }
      return;
    }
    if (kind === "fill" || kind === "edit" || kind === "prefill" || kind === "compose") {
      if (prompt || value) onFillComposer(prompt || value);
      return;
    }
    if (prompt) {
      onSendPrompt(prompt);
    }
  }

  return (
    <div className="mt-2.5 space-y-2">
      {blocks.map((blk, idx) => {
        if (!blk || typeof blk !== "object") return null;
        const type = String(blk.type || "").toLowerCase();

        // Quick reply / action bars / choice / question / confirm cards
        const actionList = [
          ...(Array.isArray(blk.actions) ? blk.actions : []),
          ...(Array.isArray(blk.options) ? blk.options : []),
          ...(Array.isArray(blk.buttons) ? blk.buttons : []),
          ...(Array.isArray(blk.choices) ? blk.choices : []),
        ].filter(Boolean);

        if (type === "stat_grid" && Array.isArray(blk.items)) {
          return (
            <div key={idx} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {blk.items.map((st: any, j: number) => (
                <div key={j} className="rounded-lg border border-border bg-muted/30 px-3 py-2">
                  <div className="text-[11px] text-muted-foreground">{st.label || st.title}</div>
                  <div className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
                    {st.value}
                    {st.unit ? <span className="ml-0.5 text-xs font-normal text-muted-foreground">{st.unit}</span> : null}
                  </div>
                </div>
              ))}
            </div>
          );
        }

        if (type === "callout" && (blk.title || blk.body || blk.text)) {
          const variant =
            blk.tone === "danger" || blk.tone === "error"
              ? "destructive"
              : blk.tone === "warn" || blk.tone === "warning"
                ? "warning"
                : blk.tone === "ok" || blk.tone === "success"
                  ? "success"
                  : "info";
          return (
            <Alert key={idx} variant={variant}>
              {blk.title && <AlertTitle>{blk.title}</AlertTitle>}
              {(blk.body || blk.text) && <AlertDescription>{blk.body || blk.text}</AlertDescription>}
            </Alert>
          );
        }

        if (actionList.length > 0) {
          return (
            <div key={idx} className="space-y-1.5 rounded-lg border border-border bg-muted/25 p-2.5">
              {(blk.title || blk.question || blk.prompt) && (
                <div className="text-xs font-medium text-foreground">
                  {blk.title || blk.question || blk.prompt}
                </div>
              )}
              {blk.description && (
                <div className="text-[11px] text-muted-foreground">{blk.description}</div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {actionList.map((act: any, ai: number) => {
                  const normalized = typeof act === "string" ? { label: act, prompt: act, kind: "prompt" } : act;
                  const label = String(normalized.label || normalized.text || normalized.title || "选择").trim();
                  const variant =
                    normalized.variant === "primary" || normalized.primary
                      ? "default"
                      : normalized.variant === "danger"
                        ? "destructive-outline"
                        : "outline";
                  return (
                    <Button
                      key={ai}
                      variant={variant}
                      size="xs"
                      disabled={disabled && normalized.kind !== "navigate" && normalized.kind !== "copy"}
                      onClick={() => handleActionClick(normalized)}
                    >
                      <span>{label}</span>
                      {(normalized.kind === "navigate" || normalized.view) && <ArrowSquareOutIcon size={12} />}
                    </Button>
                  );
                })}
              </div>
            </div>
          );
        }

        return null;
      })}
    </div>
  );
}

// =============================================================================
// Main Export: AgentChatView
// =============================================================================

export function AgentChatView() {
  const { activeRoomId, setActiveRoomId, navigate, pushToast } = useApp();

  // Bootstrap state
  const [bootLoading, setBootLoading] = useState(true);
  const [rooms, setRooms] = useState<ChatRoom[]>([]);
  const [roles, setRoles] = useState<ChatRole[]>([]);
  const [skills, setSkills] = useState<ChatSkill[]>([]);
  const [models, setModels] = useState<ChatModel[]>([]);
  const [subagentsByParent, setSubagentsByParent] = useState<Record<string, ChatRoom[]>>({});

  // Active Room state
  const [roomLoading, setRoomLoading] = useState(false);
  const [currentRoom, setCurrentRoom] = useState<ChatRoom | null>(null);
  const [parentRoom, setParentRoom] = useState<ChatRoom | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [subagents, setSubagents] = useState<ChatRoom[]>([]);
  const [artifacts, setArtifacts] = useState<ChatArtifact[]>([]);
  const [todos, setTodos] = useState<ChatTodo[]>([]);
  const [contextStats, setContextStats] = useState<any>(null);
  const [pendingVaultRequests, setPendingVaultRequests] = useState<VaultSecretRequest[]>([]);

  // UI toggles
  const [deckOpen, setDeckOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return window.innerWidth >= 1180;
  });
  const [showArchivedHistory, setShowArchivedHistory] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Composer state
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<ChatArtifact[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);

  // Mention (@) & Slash (/skill) pickers
  const [pickerMode, setPickerMode] = useState<"mention" | "skill" | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerIndex, setPickerIndex] = useState(0);

  // Create Channel / DM dialogs
  const [newRoomDialog, setNewRoomDialog] = useState<"channel" | "dm" | null>(null);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelDesc, setNewChannelDesc] = useState("");
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Header action busy states
  const [headerBusy, setHeaderBusy] = useState("");

  // Refs
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isAtBottomRef = useRef(true);
  const activeRoomIdRef = useRef(activeRoomId);
  activeRoomIdRef.current = activeRoomId;
  const refreshTimerRef = useRef<number | null>(null);

  const effectiveRoomId = activeRoomId || "room-assistant-main";

  // =========================================================================
  // Data Fetching
  // =========================================================================

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await apiGet<any>("/api/agent-chat/bootstrap");
      const nextRooms: ChatRoom[] = Array.isArray(data?.rooms) ? data.rooms : [];
      setRooms(nextRooms);
      setRoles(Array.isArray(data?.roles) ? data.roles : []);
      setSkills(Array.isArray(data?.skills) ? data.skills : []);
      setModels(Array.isArray(data?.availableModels) ? data.availableModels : Array.isArray(data?.models) ? data.models : []);
      setSubagentsByParent(data?.subagentsByParent || {});

      if (
        !activeRoomIdRef.current ||
        (!nextRooms.some((r) => r.id === activeRoomIdRef.current) &&
          !Object.values(data?.subagentsByParent || {})
            .flat()
            .some((s: any) => s?.id === activeRoomIdRef.current))
      ) {
        const fallback = data?.defaultRoomId || data?.assistantRoomId || nextRooms[0]?.id || "room-assistant-main";
        if (fallback && fallback !== activeRoomIdRef.current) {
          setActiveRoomId(fallback);
        }
      }
    } catch (e: any) {
      pushToast(e?.message || "加载 AI 工作台失败", "error");
    } finally {
      setBootLoading(false);
    }
  }, [pushToast, setActiveRoomId]);

  const loadRoomMessages = useCallback(
    async (roomId: string, { silent = false } = {}) => {
      if (!roomId) return;
      if (!silent) setRoomLoading(true);
      try {
        const data = await apiGet<any>(
          `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages?markRead=1`
        );
        if (activeRoomIdRef.current !== roomId && activeRoomIdRef.current) return;
        setCurrentRoom(data?.room || null);
        setParentRoom(data?.parentRoom || null);
        setMessages(Array.isArray(data?.messages) ? data.messages : []);
        setSubagents(
          Array.isArray(data?.subagents)
            ? data.subagents
            : Array.isArray(data?.siblingSubagents)
              ? data.siblingSubagents
              : []
        );
        setArtifacts(Array.isArray(data?.artifacts) ? data.artifacts : []);
        setTodos(Array.isArray(data?.todos) ? data.todos : []);
        setContextStats(data?.contextStats || null);
        if (Array.isArray(data?.pendingSecretRequests)) {
          setPendingVaultRequests(data.pendingSecretRequests);
        } else {
          setPendingVaultRequests([]);
        }
      } catch (e: any) {
        if (!silent) pushToast(e?.message || "加载会话消息失败", "error");
      } finally {
        if (!silent) setRoomLoading(false);
      }
    },
    [pushToast]
  );

  const scheduleSilentRoomRefresh = useCallback(
    (roomId: string) => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        void loadRoomMessages(roomId, { silent: true });
      }, 280);
    },
    [loadRoomMessages]
  );

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    setShowArchivedHistory(false);
    setReplyTarget(null);
    void loadRoomMessages(effectiveRoomId);
  }, [effectiveRoomId, loadRoomMessages]);

  // =========================================================================
  // Live SSE Event Subscriptions
  // =========================================================================

  useEffect(() => {
    const unsub = kuroSse.subscribe(({ event, data }) => {
      const rid = activeRoomIdRef.current || "room-assistant-main";
      const evtRoomId = String(data?.roomId || data?.parentRoomId || data?.message?.roomId || "");

      if (event === "message_delta" && evtRoomId === rid) {
        const msgId = String(data?.messageId || "");
        if (!msgId) return;
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === msgId);
          if (idx < 0) {
            scheduleSilentRoomRefresh(rid);
            return prev;
          }
          const cur = prev[idx];
          const nextContent = data?.resetStream
            ? String(data?.content ?? "")
            : data?.content !== undefined
              ? String(data.content)
              : typeof data?.delta === "string"
                ? `${cur.content || ""}${data.delta}`
                : cur.content;
          const nextThinking = data?.resetStream
            ? String(data?.thinkingText ?? "")
            : data?.thinkingText !== undefined
              ? String(data.thinkingText)
              : typeof data?.thinkingDelta === "string"
                ? `${cur.thinkingText || ""}${data.thinkingDelta}`
                : cur.thinkingText;
          const nextTraces = Array.isArray(data?.traces)
            ? data.traces
            : data?.trace
              ? [...(Array.isArray(cur.traces) ? cur.traces : []), data.trace]
              : cur.traces;

          const updated: ChatMessage = {
            ...cur,
            content: nextContent,
            thinkingText: nextThinking,
            traces: nextTraces,
            status: data?.status || cur.status || "running",
            modelUsed: data?.modelUsed || cur.modelUsed,
            thoughtLevel: data?.thoughtLevel || cur.thoughtLevel,
            meta: {
              ...(cur.meta || {}),
              ...(data?.liveStage ? { liveStage: data.liveStage } : {}),
              ...(nextThinking ? { liveThought: nextThinking } : {}),
            },
          };
          const copy = prev.slice();
          copy[idx] = updated;
          return copy;
        });
        return;
      }

      if (event === "message_created" || event === "message_updated" || event === "message_handoff" || event === "message_deleted") {
        if (evtRoomId === rid || !evtRoomId) {
          if (event === "message_created" && data?.message && data.message.roomId === rid) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === data.message.id)) return prev;
              return [...prev, data.message];
            });
          }
          scheduleSilentRoomRefresh(rid);
        }
        return;
      }

      if (event === "room_updated" || event === "rooms_changed" || event === "room_deleted") {
        void apiGet<any>("/api/agent-chat/rooms")
          .then((res) => {
            if (Array.isArray(res?.rooms)) setRooms(res.rooms);
            if (res?.subagentsByParent) setSubagentsByParent(res.subagentsByParent);
          })
          .catch(() => {});
        if (evtRoomId === rid) {
          scheduleSilentRoomRefresh(rid);
        }
        return;
      }

      if (event === "subagent_updated" || event === "subagent_created" || event === "subagent_done") {
        if (data?.parentRoomId === rid || data?.subagentId === rid) {
          scheduleSilentRoomRefresh(rid);
        }
        void apiGet<any>("/api/agent-chat/rooms")
          .then((res) => {
            if (res?.subagentsByParent) setSubagentsByParent(res.subagentsByParent);
          })
          .catch(() => {});
        return;
      }

      if (event === "todos_updated" && evtRoomId === rid) {
        void apiGet<{ ok: boolean; todos?: ChatTodo[] }>(
          `/api/agent-chat/rooms/${encodeURIComponent(rid)}/todos`
        )
          .then((res) => {
            if (Array.isArray(res?.todos)) setTodos(res.todos);
          })
          .catch(() => {});
        return;
      }

      if (event === "vault_request_created" || event === "vault_request_resolved") {
        void apiGet<{ ok: boolean; requests?: VaultSecretRequest[] }>(
          `/api/vault/requests?roomId=${encodeURIComponent(rid)}&status=pending`
        )
          .then((res) => {
            if (Array.isArray(res?.requests)) setPendingVaultRequests(res.requests);
          })
          .catch(() => {});
        if (evtRoomId === rid || !evtRoomId) {
          scheduleSilentRoomRefresh(rid);
        }
      }
    });

    return () => {
      unsub();
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, [scheduleSilentRoomRefresh]);

  // =========================================================================
  // Scroll management
  // =========================================================================

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  useEffect(() => {
    if (isAtBottomRef.current) {
      scrollToBottom(false);
    }
  }, [messages, scrollToBottom]);

  function handleScroll() {
    const el = scrollContainerRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBot = dist < 80;
    isAtBottomRef.current = atBot;
    setShowScrollBottom(!atBot && messages.length > 4);
  }

  // =========================================================================
  // Derived State
  // =========================================================================

  const hasRunningMessages = useMemo(() => messages.some((m) => isMsgRunning(m)), [messages]);

  const { archivedCount, visibleMessages, lastDividerMsg } = useMemo(() => {
    let lastDivIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].senderType === "divider") {
        lastDivIdx = i;
        break;
      }
    }
    if (lastDivIdx < 0) {
      return { archivedCount: 0, visibleMessages: messages, lastDividerMsg: null as ChatMessage | null };
    }
    const archived = messages.slice(0, lastDivIdx);
    const active = messages.slice(lastDivIdx + 1);
    return {
      archivedCount: archived.length,
      lastDividerMsg: messages[lastDivIdx],
      visibleMessages: showArchivedHistory ? messages : active,
    };
  }, [messages, showArchivedHistory]);

  const roleMap = useMemo(() => {
    const m = new Map<string, ChatRole>();
    for (const r of roles) m.set(r.id, r);
    return m;
  }, [roles]);

  // Mention / Skill picker candidates
  const mentionCandidates = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const list = roles.filter((r) => r.enabled !== false);
    if (!q) return list.slice(0, 10);
    return list
      .filter((r) => r.name.toLowerCase().includes(q) || r.id.toLowerCase().includes(q))
      .slice(0, 10);
  }, [roles, pickerQuery]);

  const skillCandidates = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const list = skills.filter((s) => s.enabled !== false);
    if (!q) return list.slice(0, 12);
    return list
      .filter(
        (s) =>
          s.command.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          (s.description || "").toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [skills, pickerQuery]);

  // =========================================================================
  // Room Header Actions
  // =========================================================================

  function switchRoom(roomId: string) {
    setActiveRoomId(roomId);
    navigate("agent-chat", { roomId });
  }

  async function handleModelOverrideChange(val: string) {
    if (!currentRoom) return;
    const nextOverride = val === "auto" ? "" : val;
    setHeaderBusy("model");
    try {
      const res = await apiPatch<{ ok: boolean; room?: ChatRoom }>(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/model-override`,
        { modelOverride: nextOverride }
      );
      if (res?.room) setCurrentRoom(res.room);
      pushToast(nextOverride ? `已固定房间模型为 ${nextOverride}` : "已恢复自动模型路由", "success");
    } catch (e: any) {
      pushToast(e?.message || "切换模型失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleTogglePermissionMode() {
    if (!currentRoom) return;
    const nextMode = currentRoom.permissionMode === "sandbox" ? "full_access" : "sandbox";
    setHeaderBusy("perm");
    try {
      const res = await apiPatch<{ ok: boolean; room?: ChatRoom }>(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}`,
        { permissionMode: nextMode }
      );
      if (res?.room) setCurrentRoom(res.room);
      pushToast(
        nextMode === "sandbox" ? "已切换为沙箱只读模式" : "已切换为完整访问权限",
        "success"
      );
    } catch (e: any) {
      pushToast(e?.message || "切换权限模式失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleStopRoom() {
    if (!currentRoom) return;
    setStopping(true);
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/stop`, {});
      pushToast("已停止当前生成", "default");
      await loadRoomMessages(currentRoom.id, { silent: true });
    } catch (e: any) {
      pushToast(e?.message || "停止失败", "error");
    } finally {
      setStopping(false);
    }
  }

  async function handleClearContext() {
    if (!currentRoom) return;
    setHeaderBusy("clear");
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/clear`, {});
      pushToast("上下文已清空，以下开启新对话段", "success");
      await loadRoomMessages(currentRoom.id, { silent: true });
    } catch (e: any) {
      pushToast(e?.message || "清空上下文失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleCompactContext() {
    if (!currentRoom) return;
    setHeaderBusy("compact");
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/compact`, {});
      pushToast("上下文摘要压缩完成", "success");
      await loadRoomMessages(currentRoom.id, { silent: true });
    } catch (e: any) {
      pushToast(e?.message || "压缩上下文失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleAiRename() {
    if (!currentRoom) return;
    setHeaderBusy("rename");
    try {
      const res = await apiPost<{ ok: boolean; name?: string; room?: ChatRoom }>(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/ai-rename`,
        {}
      );
      if (res?.room) setCurrentRoom(res.room);
      if (res?.name) pushToast(`已重命名为「${res.name}」`, "success");
    } catch (e: any) {
      pushToast(e?.message || "AI 重命名失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleSyncSubagentToParent() {
    if (!currentRoom) return;
    setHeaderBusy("sync");
    try {
      const res = await apiPost<{ ok: boolean; alreadySynced?: boolean }>(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/sync-parent`,
        {}
      );
      pushToast(res?.alreadySynced ? "该结论已同步过父会话" : "已将子代理结论同步回父会话", "success");
    } catch (e: any) {
      pushToast(e?.message || "同步结论失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleConvertAcpNative() {
    if (!currentRoom) return;
    setHeaderBusy("convert");
    try {
      const res = await apiPost<{ ok: boolean; subagent?: ChatRoom }>(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/convert-native`,
        {}
      );
      if (res?.subagent?.id) {
        pushToast("已转为可续聊原生子代理", "success");
        switchRoom(res.subagent.id);
      }
    } catch (e: any) {
      pushToast(e?.message || "转换原生子代理失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleDeleteCurrentRoom() {
    if (!currentRoom || currentRoom.id === "room-assistant-main") return;
    if (!window.confirm(`确定要删除会话「${currentRoom.name}」吗？房间产物文件将会保留。`)) return;
    setHeaderBusy("delete");
    try {
      await apiDelete(`/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}`);
      pushToast(`已删除「${currentRoom.name}」`, "success");
      switchRoom("room-assistant-main");
      await loadBootstrap();
    } catch (e: any) {
      pushToast(e?.message || "删除失败", "error");
    } finally {
      setHeaderBusy("");
    }
  }

  async function handleCreateChannel(e: React.FormEvent) {
    e.preventDefault();
    if (!newChannelName.trim()) return;
    setCreatingRoom(true);
    try {
      const res = await apiPost<{ ok: boolean; room?: ChatRoom }>("/api/agent-chat/rooms", {
        name: newChannelName.trim(),
        description: newChannelDesc.trim(),
      });
      setNewRoomDialog(null);
      setNewChannelName("");
      setNewChannelDesc("");
      if (res?.room?.id) {
        pushToast(`已创建群聊「${res.room.name}」`, "success");
        await loadBootstrap();
        switchRoom(res.room.id);
      }
    } catch (err: any) {
      pushToast(err?.message || "创建群聊失败", "error");
    } finally {
      setCreatingRoom(false);
    }
  }

  async function handleStartDm(roleId: string) {
    setCreatingRoom(true);
    try {
      const res = await apiPost<{ ok: boolean; room?: ChatRoom }>("/api/agent-chat/dm", { roleId });
      setNewRoomDialog(null);
      if (res?.room?.id) {
        await loadBootstrap();
        switchRoom(res.room.id);
      }
    } catch (err: any) {
      pushToast(err?.message || "发起私聊失败", "error");
    } finally {
      setCreatingRoom(false);
    }
  }

  // =========================================================================
  // Message Actions (Retry, Fork, Cancel)
  // =========================================================================

  async function handleRetryMessage(msg: ChatMessage) {
    if (!currentRoom) return;
    try {
      await apiPost(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/messages/${encodeURIComponent(msg.id)}/retry`,
        {}
      );
      pushToast("已触发重新回答", "default");
      await loadRoomMessages(currentRoom.id, { silent: true });
    } catch (e: any) {
      pushToast(e?.message || "重试失败", "error");
    }
  }

  async function handleForkMessage(msg: ChatMessage) {
    if (!currentRoom) return;
    try {
      const res = await apiPost<{ ok: boolean; room?: ChatRoom }>(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/messages/${encodeURIComponent(msg.id)}/fork`,
        {}
      );
      if (res?.room?.id) {
        pushToast(`已分叉到新会话「${res.room.name}」`, "success");
        await loadBootstrap();
        switchRoom(res.room.id);
      }
    } catch (e: any) {
      pushToast(e?.message || "分叉会话失败", "error");
    }
  }

  async function handleCancelMessage(msg: ChatMessage) {
    try {
      await apiPost(`/api/agent-chat/messages/${encodeURIComponent(msg.id)}/cancel`, {});
      pushToast("已取消该任务", "default");
      if (currentRoom) await loadRoomMessages(currentRoom.id, { silent: true });
    } catch (e: any) {
      pushToast(e?.message || "取消失败", "error");
    }
  }

  // =========================================================================
  // File Upload & Composer Send
  // =========================================================================

  async function handleFilesSelected(fileList: FileList | File[]) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    setUploadingFile(true);
    try {
      for (const file of files.slice(0, 6)) {
        const dataBase64 = await fileToBase64(file);
        const res = await apiPost<{ ok: boolean; artifact?: ChatArtifact }>(
          "/api/agent-chat/artifacts/upload",
          {
            filename: file.name,
            mimeType: file.type || "",
            dataBase64,
            roomId: currentRoom?.id || effectiveRoomId,
          }
        );
        if (res?.artifact) {
          setPendingAttachments((prev) => [...prev, res.artifact!]);
        }
      }
      pushToast(`已上传 ${files.length} 个附件`, "success");
    } catch (e: any) {
      pushToast(e?.message || "上传附件失败", "error");
    } finally {
      setUploadingFile(false);
    }
  }

  async function sendMessage(overrideText?: string) {
    if (!currentRoom) return;
    const text = (overrideText !== undefined ? overrideText : draft).trim();
    if (!text && pendingAttachments.length === 0) return;

    setSending(true);
    setPickerMode(null);
    const attachmentIds = pendingAttachments.map((a) => a.id).filter(Boolean);
    const replyToMessageIds = replyTarget ? [replyTarget.id] : [];

    if (overrideText === undefined) {
      setDraft("");
      setPendingAttachments([]);
      setReplyTarget(null);
    }

    try {
      const res = await apiPost<any>(
        `/api/agent-chat/rooms/${encodeURIComponent(currentRoom.id)}/messages`,
        {
          content: text,
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          ...(replyToMessageIds.length > 0 ? { replyToMessageIds } : {}),
        }
      );
      isAtBottomRef.current = true;
      if (res?.userMessage || Array.isArray(res?.agentMessages)) {
        setMessages((prev) => {
          const ids = new Set(prev.map((m) => m.id));
          const additions: ChatMessage[] = [];
          if (res.userMessage && !ids.has(res.userMessage.id)) {
            additions.push(res.userMessage);
            ids.add(res.userMessage.id);
          }
          if (Array.isArray(res.agentMessages)) {
            for (const am of res.agentMessages) {
              if (am && !ids.has(am.id)) {
                additions.push(am);
                ids.add(am.id);
              }
            }
          }
          return additions.length > 0 ? [...prev, ...additions] : prev;
        });
      }
      scheduleSilentRoomRefresh(currentRoom.id);
    } catch (e: any) {
      if (overrideText === undefined) setDraft(text);
      pushToast(e?.message || "发送消息失败", "error");
    } finally {
      setSending(false);
      composerRef.current?.focus();
    }
  }

  // =========================================================================
  // Composer Input & @mention / /skill Trigger Detection
  // =========================================================================

  function handleDraftChange(nextVal: string) {
    setDraft(nextVal);
    const cursor = composerRef.current?.selectionStart ?? nextVal.length;
    const before = nextVal.slice(0, cursor);

    const mentionMatch = before.match(/(?:^|\s)@([^\s@]{0,24})$/);
    if (mentionMatch) {
      setPickerMode("mention");
      setPickerQuery(mentionMatch[1] || "");
      setPickerIndex(0);
      return;
    }

    const skillMatch = before.match(/(?:^|\s)\/([^\s/]{0,24})$/);
    if (skillMatch) {
      setPickerMode("skill");
      setPickerQuery(skillMatch[1] || "");
      setPickerIndex(0);
      return;
    }

    setPickerMode(null);
  }

  function insertMention(role: ChatRole) {
    const el = composerRef.current;
    const cursor = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, cursor);
    const after = draft.slice(cursor);
    const replacedBefore = before.replace(/(^|\s)@[^\s@]{0,24}$/, `$1@${role.name} `);
    const next = replacedBefore === before ? `${before}@${role.name} ${after}` : `${replacedBefore}${after}`;
    setDraft(next);
    setPickerMode(null);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  }

  function insertSkill(skill: ChatSkill) {
    const cmd = skill.command.startsWith("/") ? skill.command : `/${skill.command}`;
    const instruction = String(skill.prompt || skill.description || "请按技能规范执行").trim();
    const skillTag = `[Skill ${cmd}（${skill.name}）：${instruction}]`;

    const el = composerRef.current;
    const cursor = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, cursor);
    const after = draft.slice(cursor);
    const replacedBefore = before.replace(/(^|\s)\/[^\s/]{0,24}$/, "$1");
    const prefix = replacedBefore.trimEnd();
    const next = prefix ? `${prefix}\n${skillTag}\n${after.trimStart()}` : `${skillTag}\n${after.trimStart()}`;
    setDraft(next);
    setPickerMode(null);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  }

  function handleComposerKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (pickerMode) {
      const list = pickerMode === "mention" ? mentionCandidates : skillCandidates;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setPickerIndex((i) => (list.length ? (i + 1) % list.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setPickerIndex((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setPickerMode(null);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && list.length > 0) {
        e.preventDefault();
        const chosen = list[Math.min(pickerIndex, list.length - 1)];
        if (pickerMode === "mention") insertMention(chosen as ChatRole);
        else insertSkill(chosen as ChatSkill);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(e.clipboardData?.items || []);
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void handleFilesSelected(files);
    }
  }

  // Group rooms for header switcher
  const groupedRooms = useMemo(() => {
    const assistants = rooms.filter((r) => r.kind === "assistant" && !r.archived);
    const channels = rooms.filter((r) => r.kind === "channel" && !r.archived);
    const dms = rooms.filter((r) => r.kind === "dm" && !r.archived);
    const allSubs = Object.values(subagentsByParent).flat().filter((s) => !s.archived);
    return { assistants, channels, dms, allSubs };
  }, [rooms, subagentsByParent]);

  const contextPct = useMemo(() => {
    const used = Number(contextStats?.estimatedTokens ?? contextStats?.usedTokens ?? 0);
    const budget = Number(contextStats?.budgetTokens ?? contextStats?.contextBudgetTokens ?? 0);
    if (!budget || budget <= 0) return null;
    return {
      used,
      budget,
      pct: Math.min(100, Math.round((used / budget) * 100)),
    };
  }, [contextStats]);

  const isReadOnlyAcpSubagent = currentRoom?.kind === "subagent" && currentRoom?.subagentSource === "acp_observed";
  const openTodosCount = todos.filter((t) => t.status !== "done").length;

  // =========================================================================
  // Render
  // =========================================================================

  if (bootLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
          <Spinner />
          <span>正在加载 AI 协同工作台...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-background">
      {/* Main Chat Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* ================================================================ */}
        {/* ROOM HEADER                                                      */}
        {/* ================================================================ */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/70 px-3 sm:px-4">
          {/* Left: Room Switcher & Kind Badge */}
          <div className="flex min-w-0 items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="sm" className="max-w-[240px] gap-1.5 px-2 font-semibold" />
                }
              >
                {currentRoom?.kind === "subagent" ? (
                  <GitBranchIcon size={15} className="shrink-0 text-info-soft-foreground" />
                ) : currentRoom?.kind === "dm" ? (
                  <ChatCircleDotsIcon size={15} className="shrink-0 text-muted-foreground" />
                ) : currentRoom?.kind === "assistant" ? (
                  <RobotIcon size={15} className="shrink-0 text-foreground" />
                ) : (
                  <HashIcon size={15} className="shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{currentRoom?.name || "主管家 · 小黑"}</span>
                <CaretDownIcon size={13} className="shrink-0 opacity-60" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-72">
                <DropdownMenuList>
                  {groupedRooms.assistants.length > 0 && (
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>主管家会话</DropdownMenuLabel>
                      {groupedRooms.assistants.map((r) => (
                        <DropdownMenuItem key={r.id} onSelect={() => switchRoom(r.id)}>
                          <RobotIcon size={14} />
                          <span className="flex-1 truncate">{r.name}</span>
                          {(r.unreadCount || 0) > 0 && (
                            <Badge variant="default" size="default" className="h-4 px-1.5 text-[10px]">
                              {r.unreadCount}
                            </Badge>
                          )}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  )}

                  {groupedRooms.channels.length > 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>多角色协作群聊</DropdownMenuLabel>
                        {groupedRooms.channels.slice(0, 12).map((r) => (
                          <DropdownMenuItem key={r.id} onSelect={() => switchRoom(r.id)}>
                            <HashIcon size={14} />
                            <span className="flex-1 truncate">{r.name}</span>
                            {(r.unreadCount || 0) > 0 && (
                              <Badge variant="default" size="default" className="h-4 px-1.5 text-[10px]">
                                {r.unreadCount}
                              </Badge>
                            )}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </>
                  )}

                  {groupedRooms.dms.length > 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>1v1 角色私聊</DropdownMenuLabel>
                        {groupedRooms.dms.slice(0, 10).map((r) => (
                          <DropdownMenuItem key={r.id} onSelect={() => switchRoom(r.id)}>
                            <ChatCircleDotsIcon size={14} />
                            <span className="flex-1 truncate">{r.name}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </>
                  )}

                  {groupedRooms.allSubs.length > 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>活跃子代理</DropdownMenuLabel>
                        {groupedRooms.allSubs.slice(0, 6).map((s) => (
                          <DropdownMenuItem key={s.id} onSelect={() => switchRoom(s.id)}>
                            <GitBranchIcon size={14} />
                            <span className="flex-1 truncate">{s.name}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </>
                  )}

                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setNewRoomDialog("channel")}>
                    <PlusIcon size={14} />
                    <span>新建多角色协作群聊</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setNewRoomDialog("dm")}>
                    <ChatCircleDotsIcon size={14} />
                    <span>发起 1v1 角色私聊</span>
                  </DropdownMenuItem>
                </DropdownMenuList>
              </DropdownMenuContent>
            </DropdownMenu>

            {contextPct && (
              <span
                className="hidden rounded-md bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums md:inline-block"
                title={`当前上下文约 ${contextPct.used} / ${contextPct.budget} tokens`}
              >
                上下文 {contextPct.pct}%
              </span>
            )}
          </div>

          {/* Right: Model Override, Permission Mode, Stop, Actions, Mission Deck */}
          <div className="flex shrink-0 items-center gap-1.5">
            {/* Model Override Selector */}
            <div className="hidden sm:block">
              <Select
                value={currentRoom?.modelOverride || "auto"}
                onValueChange={(v) => handleModelOverrideChange(String(v || "auto"))}
                disabled={!currentRoom || headerBusy === "model"}
              >
                <SelectTrigger size="xs" className="max-w-[180px] text-xs">
                  <SelectValue placeholder="自动路由" />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="auto">自动模型路由</SelectItem>
                    {models
                      .filter((m) => m.available !== false && m.enabled !== false)
                      .slice(0, 40)
                      .map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.label || m.name || m.id}
                        </SelectItem>
                      ))}
                  </SelectList>
                </SelectContent>
              </Select>
            </div>

            {/* Permission Mode Toggle */}
            <Button
              variant={currentRoom?.permissionMode === "sandbox" ? "outline" : "ghost"}
              size="xs"
              busy={headerBusy === "perm"}
              onClick={handleTogglePermissionMode}
              title={
                currentRoom?.permissionMode === "sandbox"
                  ? "当前为沙箱只读模式（点击切换为完整权限）"
                  : "当前为完整权限模式（点击切换为沙箱只读）"
              }
              className={cn(
                currentRoom?.permissionMode === "sandbox" &&
                  "border-warning-border bg-warning-soft text-warning-soft-foreground"
              )}
            >
              {currentRoom?.permissionMode === "sandbox" ? (
                <LockSimpleIcon size={13} />
              ) : (
                <ShieldCheckIcon size={13} />
              )}
              <span className="hidden md:inline">
                {currentRoom?.permissionMode === "sandbox" ? "沙箱只读" : "完整权限"}
              </span>
            </Button>

            {/* Stop button when active */}
            {hasRunningMessages && (
              <Button variant="destructive-outline" size="xs" busy={stopping} onClick={handleStopRoom}>
                <StopCircleIcon size={14} />
                <span>停止</span>
              </Button>
            )}

            {/* Room Operations Menu */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="icon-xs" aria-label="会话操作" />}
              >
                <DotsThreeIcon size={17} weight="bold" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuList>
                  <DropdownMenuItem onSelect={handleAiRename} disabled={headerBusy === "rename"}>
                    <SparkleIcon size={14} />
                    <span>AI 智能重命名</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={handleCompactContext} disabled={headerBusy === "compact"}>
                    <ArrowsInLineVerticalIcon size={14} />
                    <span>压缩上下文摘要</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={handleClearContext} disabled={headerBusy === "clear"}>
                    <BroomIcon size={14} />
                    <span>清空上下文 (/clear)</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => loadRoomMessages(effectiveRoomId)}>
                    <ArrowsClockwiseIcon size={14} />
                    <span>刷新消息</span>
                  </DropdownMenuItem>
                  {currentRoom && currentRoom.id !== "room-assistant-main" && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={handleDeleteCurrentRoom}>
                        <TrashIcon size={14} className="text-destructive" />
                        <span className="text-destructive">删除此会话</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuList>
              </DropdownMenuContent>
            </DropdownMenu>

            <Separator orientation="vertical" className="h-4" />

            {/* Mission Deck Toggle */}
            <Button
              variant={deckOpen ? "secondary" : "ghost"}
              size="xs"
              onClick={() => setDeckOpen((o) => !o)}
              title="切换右侧作战台"
            >
              <SidebarSimpleIcon size={14} />
              <span className="hidden lg:inline">作战台</span>
              {(subagents.length > 0 || openTodosCount > 0) && (
                <span className="ml-0.5 rounded-full bg-muted px-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                  {subagents.length + openTodosCount}
                </span>
              )}
            </Button>
          </div>
        </div>

        {/* Subagent Room Context Bar */}
        {currentRoom?.kind === "subagent" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              {parentRoom && (
                <Button variant="outline" size="xs" onClick={() => switchRoom(parentRoom.id)}>
                  <ArrowLeftIcon size={12} />
                  <span>返回 {parentRoom.name}</span>
                </Button>
              )}
              <Badge variant={isReadOnlyAcpSubagent ? "secondary" : "info"} rounded="default">
                {isReadOnlyAcpSubagent ? "ACP 观测子代理（只读）" : "Kuro 原生子代理"}
              </Badge>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="xs"
                busy={headerBusy === "sync"}
                onClick={handleSyncSubagentToParent}
              >
                <ArrowRightIcon size={12} />
                <span>同步结论回父会话</span>
              </Button>
              {isReadOnlyAcpSubagent && (
                <Button
                  size="xs"
                  busy={headerBusy === "convert"}
                  onClick={handleConvertAcpNative}
                >
                  <GitBranchIcon size={12} />
                  <span>转为原生子代理继续</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* MESSAGE LIST                                                     */}
        {/* ================================================================ */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="relative min-h-0 flex-1 overflow-y-auto px-3 py-5 sm:px-6"
        >
          <div className="mx-auto max-w-3xl space-y-5">
            {roomLoading && messages.length === 0 ? (
              <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">
                <Spinner className="mr-2" />
                <span>正在加载对话记录...</span>
              </div>
            ) : (
              <>
                {/* Collapsed history banner above divider */}
                {archivedCount > 0 && lastDividerMsg && !showArchivedHistory && (
                  <div className="flex items-center justify-center">
                    <Button
                      variant="outline"
                      size="xs"
                      rounded="full"
                      onClick={() => setShowArchivedHistory(true)}
                    >
                      <span>
                        展开已清空的历史记录（{archivedCount} 条
                        {lastDividerMsg.meta?.segmentTitle ? ` · ${lastDividerMsg.meta.segmentTitle}` : ""}）
                      </span>
                    </Button>
                  </div>
                )}

                {visibleMessages.length === 0 && pendingVaultRequests.length === 0 ? (
                  <Empty className="py-16">
                    <EmptyHeader>
                      <RobotIcon size={28} className="text-muted-foreground" />
                      <EmptyTitle>开始新的协作对话</EmptyTitle>
                      <EmptyDescription>
                        输入消息直接对话，使用 <span className="font-mono">@角色</span> 指定专家，或输入{" "}
                        <span className="font-mono">/</span> 调用内置技能。
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  visibleMessages.map((msg) => {
                    // Context clear divider
                    if (msg.senderType === "divider") {
                      return (
                        <div key={msg.id} className="flex items-center gap-3 py-2 text-xs text-muted-foreground">
                          <Separator className="flex-1" />
                          <span className="shrink-0 rounded-full border border-border bg-muted/50 px-3 py-0.5 text-[11px]">
                            {msg.content || "上下文已清空 · 以下开启新对话"}
                          </span>
                          <Separator className="flex-1" />
                        </div>
                      );
                    }

                    const isUser = msg.senderType === "user";
                    const running = isMsgRunning(msg);
                    const needsApproval =
                      APPROVAL_STATUS_SET.has(String(msg.status || "").toLowerCase()) ||
                      Boolean(
                        msg.meta?.pendingApproval &&
                          !msg.meta?.pendingApprovalDecision &&
                          !msg.meta?.pendingApproval?.resolved
                      );
                    const { thoughtText, toolSteps, hasSteps } = isUser
                      ? { thoughtText: "", toolSteps: [], hasSteps: false }
                      : extractThinkingSummary(msg);

                    const uiBlocks = [
                      ...(Array.isArray(msg.uiBlocks) ? msg.uiBlocks : []),
                      ...(Array.isArray(msg.meta?.uiBlocks) ? msg.meta!.uiBlocks! : []),
                    ];

                    const quote =
                      msg.replyQuote ||
                      (Array.isArray(msg.replyToSnapshots) && msg.replyToSnapshots[0]) ||
                      null;

                    const canFork =
                      currentRoom?.kind === "assistant" || currentRoom?.kind === "dm";

                    if (isUser) {
                      return (
                        <div key={msg.id} className="group flex flex-col items-end">
                          <div className="max-w-[85%] space-y-1.5 rounded-2xl border border-border bg-secondary px-4 py-2.5 text-secondary-foreground sm:max-w-[78%]">
                            {quote && (
                              <div className="rounded-md border-l-2 border-muted-foreground/50 bg-background/60 px-2.5 py-1 text-xs text-muted-foreground">
                                <span className="font-medium text-foreground">
                                  {quote.senderName || "引用"}：
                                </span>{" "}
                                <span className="line-clamp-2">
                                  {stripSkillPromptNotes(quote.excerpt || quote.content || "").text}
                                </span>
                              </div>
                            )}
                            <RichMessageRenderer
                              content={msg.content || ""}
                              attachments={msg.meta?.attachments}
                              stripSkills
                            />
                          </div>

                          <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                            {msg.createdAt && <span className="mr-1 tabular-nums">{fmtTimeShort(msg.createdAt)}</span>}
                            <CopyButton value={stripSkillPromptNotes(msg.content || "").text} size="icon-xs" variant="ghost" />
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              title="引用回复"
                              onClick={() => {
                                setReplyTarget(msg);
                                composerRef.current?.focus();
                              }}
                            >
                              <ArrowBendUpLeftIcon size={13} />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              title="重新回答"
                              onClick={() => handleRetryMessage(msg)}
                            >
                              <ArrowCounterClockwiseIcon size={13} />
                            </Button>
                            {canFork && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="从此消息分叉新会话"
                                onClick={() => handleForkMessage(msg)}
                              >
                                <GitForkIcon size={13} />
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    }

                    // Agent message
                    const roleInfo = msg.roleId ? roleMap.get(msg.roleId) : undefined;
                    const displayName = msg.senderName || roleInfo?.name || msg.roleId || "AI 助手";
                    const modelTag = msg.modelUsed || msg.meta?.modelUsed || msg.meta?.acpModel || "";
                    const totalTokens = Number(msg.usage?.totalTokens || 0);
                    const isFailed = ["failed", "error", "timeout", "denied", "cancelled"].includes(
                      String(msg.status || "").toLowerCase()
                    );

                    return (
                      <div key={msg.id} className="group flex items-start gap-3">
                        <Avatar className="mt-0.5 size-7 shrink-0 border border-border">
                          <AvatarFallback className="bg-muted text-xs font-semibold text-foreground">
                            {getRoleInitial(displayName)}
                          </AvatarFallback>
                        </Avatar>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          {/* Agent Metadata Header */}
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-foreground">{displayName}</span>
                            {running && (
                              <span className="inline-flex items-center gap-1.5 text-info-soft-foreground">
                                <Spinner size="sm" />
                                <span>{msg.meta?.liveStage || "正在思考与执行..."}</span>
                              </span>
                            )}
                            {isFailed && (
                              <Badge variant="destructive" rounded="default">
                                {msg.status === "cancelled"
                                  ? "已中止"
                                  : msg.status === "denied"
                                    ? "已拒绝"
                                    : "执行异常"}
                              </Badge>
                            )}
                            {modelTag && (
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                {modelTag}
                              </span>
                            )}
                            {totalTokens > 0 && (
                              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                                {totalTokens >= 1000
                                  ? `${(totalTokens / 1000).toFixed(1)}k`
                                  : totalTokens}{" "}
                                tok
                              </span>
                            )}
                            {msg.createdAt && (
                              <span className="text-[11px] text-muted-foreground tabular-nums">
                                {fmtTimeShort(msg.createdAt)}
                              </span>
                            )}
                          </div>

                          {/* Reply Quote */}
                          {quote && (
                            <div className="rounded-md border-l-2 border-input bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
                              <span className="font-medium text-foreground">
                                {quote.senderName || "引用"}：
                              </span>{" "}
                              <span className="line-clamp-2">
                                {stripSkillPromptNotes(quote.excerpt || quote.content || "").text}
                              </span>
                            </div>
                          )}

                          {/* Collapsible Thinking & Tool Steps */}
                          {hasSteps && (
                            <Collapsible
                              defaultOpen={running}
                              className="overflow-hidden rounded-lg border border-border bg-muted/30"
                            >
                              <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground">
                                <div className="flex items-center gap-1.5">
                                  <BrainIcon size={13} />
                                  <span className="font-medium">
                                    {running ? "思考与工具调用中" : "思考与执行步骤"}
                                  </span>
                                  {toolSteps.length > 0 && (
                                    <span className="font-mono text-[11px] tabular-nums">
                                      ({toolSteps.length} 步工具)
                                    </span>
                                  )}
                                </div>
                                <CollapsibleChevron />
                              </CollapsibleTrigger>
                              <CollapsibleContent>
                                <div className="space-y-2 border-t border-border px-3 py-2.5 text-xs">
                                  {thoughtText && (
                                    <div className="whitespace-pre-wrap text-muted-foreground leading-relaxed">
                                      {thoughtText}
                                    </div>
                                  )}
                                  {toolSteps.length > 0 && (
                                    <div className="space-y-1.5">
                                      {toolSteps.map((step, si) => (
                                        <div
                                          key={si}
                                          className="rounded-md border border-border/80 bg-card px-2.5 py-1.5"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-foreground">
                                              <WrenchIcon size={12} className="text-muted-foreground" />
                                              {step.name}
                                            </span>
                                            <Dot
                                              tone={
                                                step.status === "failed" || step.status === "error"
                                                  ? "destructive"
                                                  : step.status === "running"
                                                    ? "info"
                                                    : "success"
                                              }
                                              size="sm"
                                              pulse={step.status === "running"}
                                            />
                                          </div>
                                          {step.detail && (
                                            <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-muted-foreground">
                                              {step.detail}
                                            </pre>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </CollapsibleContent>
                            </Collapsible>
                          )}

                          {/* Main Markdown Body */}
                          {msg.content && (
                            <RichMessageRenderer
                              content={msg.content}
                              attachments={msg.meta?.attachments}
                              stripSkills={false}
                            />
                          )}

                          {/* Spawned Channel / Subagent Jump Card */}
                          {msg.spawnedChannel?.roomId && (
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
                              <div className="flex items-center gap-2">
                                <HashIcon size={14} className="text-muted-foreground" />
                                <span className="font-medium text-foreground">
                                  已开启协同频道：{msg.spawnedChannel.name || msg.spawnedChannel.roomId}
                                </span>
                              </div>
                              <Button
                                variant="outline"
                                size="xs"
                                onClick={() => switchRoom(msg.spawnedChannel!.roomId)}
                              >
                                进入频道
                                <ArrowRightIcon size={12} />
                              </Button>
                            </div>
                          )}

                          {msg.meta?.spawnedSubagent?.subagentId && (
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
                              <div className="flex items-center gap-2">
                                <GitBranchIcon size={14} className="text-info-soft-foreground" />
                                <span className="font-medium text-foreground">
                                  子代理：{msg.meta.spawnedSubagent.name || msg.meta.spawnedSubagent.subagentId}
                                </span>
                                {msg.meta.spawnedSubagent.latestStep && (
                                  <span className="truncate text-muted-foreground">
                                    · {msg.meta.spawnedSubagent.latestStep}
                                  </span>
                                )}
                              </div>
                              <Button
                                variant="outline"
                                size="xs"
                                onClick={() => switchRoom(msg.meta!.spawnedSubagent!.subagentId!)}
                              >
                                查看分支
                                <ArrowRightIcon size={12} />
                              </Button>
                            </div>
                          )}

                          {/* Approval Gate Card */}
                          {needsApproval && (
                            <ApprovalGateCard
                              msg={msg}
                              roomId={currentRoom?.id || effectiveRoomId}
                              onResolved={() => loadRoomMessages(effectiveRoomId, { silent: true })}
                            />
                          )}

                          {/* GenUI Interactive Quick-Reply & Action Blocks */}
                          {uiBlocks.length > 0 && (
                            <GenUiBlocksSection
                              blocks={uiBlocks}
                              disabled={sending || hasRunningMessages}
                              onSendPrompt={(txt) => void sendMessage(txt)}
                              onFillComposer={(txt) => {
                                setDraft(txt);
                                composerRef.current?.focus();
                              }}
                              onNavigate={(view) => navigate(view)}
                            />
                          )}

                          {/* Agent Action Bar */}
                          <div className="flex items-center gap-1 pt-0.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                            <CopyButton value={msg.content || ""} size="icon-xs" variant="ghost" />
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              title="引用回复"
                              onClick={() => {
                                setReplyTarget(msg);
                                composerRef.current?.focus();
                              }}
                            >
                              <ArrowBendUpLeftIcon size={13} />
                            </Button>
                            {!running && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="重新生成"
                                onClick={() => handleRetryMessage(msg)}
                              >
                                <ArrowCounterClockwiseIcon size={13} />
                              </Button>
                            )}
                            {canFork && !running && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="从此消息分叉新会话"
                                onClick={() => handleForkMessage(msg)}
                              >
                                <GitForkIcon size={13} />
                              </Button>
                            )}
                            {running && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                title="取消此任务"
                                onClick={() => handleCancelMessage(msg)}
                              >
                                <StopCircleIcon size={13} className="text-destructive" />
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}

                {/* Pending Vault Secret Fulfillment Cards for this room */}
                {pendingVaultRequests.map((req) => (
                  <VaultFulfillmentCard
                    key={req.id}
                    request={req}
                    onResolved={() => loadRoomMessages(effectiveRoomId, { silent: true })}
                  />
                ))}
              </>
            )}
          </div>

          {/* Scroll to bottom floating pill */}
          {showScrollBottom && (
            <div className="sticky bottom-3 flex justify-center pointer-events-none">
              <Button
                variant="outline"
                size="xs"
                rounded="full"
                onClick={() => scrollToBottom(true)}
                className="pointer-events-auto bg-card shadow-sm"
              >
                <ArrowDownIcon size={12} />
                <span>回到底部</span>
              </Button>
            </div>
          )}
        </div>

        {/* ================================================================ */}
        {/* RICH COMPOSER                                                    */}
        {/* ================================================================ */}
        <div
          className="shrink-0 border-t border-border bg-card/70 px-3 py-3 sm:px-6"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (e.dataTransfer.files?.length) {
              void handleFilesSelected(e.dataTransfer.files);
            }
          }}
        >
          <div className="relative mx-auto max-w-3xl">
            {/* @mention / /skill Popover */}
            {pickerMode && (
              <div className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 shadow-sm">
                <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-muted-foreground">
                  <span>
                    {pickerMode === "mention" ? "选择要 @提及 的角色" : "选择内置技能 (/skill)"}
                  </span>
                  <span className="font-mono text-[10px]">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
                </div>

                {pickerMode === "mention" ? (
                  mentionCandidates.length === 0 ? (
                    <div className="px-2.5 py-3 text-xs text-muted-foreground">未匹配到角色</div>
                  ) : (
                    mentionCandidates.map((r, idx) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => insertMention(r)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                          idx === pickerIndex
                            ? "bg-accent text-accent-foreground"
                            : "text-popover-foreground hover:bg-accent/60"
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="font-semibold">@{r.name}</span>
                          <span className="font-mono text-[11px] text-muted-foreground">{r.id}</span>
                        </div>
                        {r.effectiveModel && (
                          <span className="truncate font-mono text-[10px] text-muted-foreground">
                            {r.effectiveModel}
                          </span>
                        )}
                      </button>
                    ))
                  )
                ) : skillCandidates.length === 0 ? (
                  <div className="px-2.5 py-3 text-xs text-muted-foreground">未匹配到技能</div>
                ) : (
                  skillCandidates.map((sk, idx) => (
                    <button
                      key={sk.id}
                      type="button"
                      onClick={() => insertSkill(sk)}
                      className={cn(
                        "flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                        idx === pickerIndex
                          ? "bg-accent text-accent-foreground"
                          : "text-popover-foreground hover:bg-accent/60"
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-info-soft-foreground">
                          {sk.command.startsWith("/") ? sk.command : `/${sk.command}`}
                        </span>
                        <span className="font-medium text-foreground">{sk.name}</span>
                      </div>
                      {sk.description && (
                        <span className="line-clamp-1 text-[11px] text-muted-foreground">
                          {sk.description}
                        </span>
                      )}
                    </button>
                  ))
                )}
              </div>
            )}

            {/* Reply Quote Strip */}
            {replyTarget && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-xs">
                <div className="min-w-0 truncate text-muted-foreground">
                  <span className="font-medium text-foreground">
                    回复 {replyTarget.senderName || (replyTarget.senderType === "user" ? "我" : "助手")}：
                  </span>
                  <span>{stripSkillPromptNotes(replyTarget.content || "").text.slice(0, 80)}</span>
                </div>
                <Button variant="ghost" size="icon-xs" onClick={() => setReplyTarget(null)}>
                  <XIcon size={12} />
                </Button>
              </div>
            )}

            {/* Pending Uploaded Attachments */}
            {pendingAttachments.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-xs"
                  >
                    <FileIcon size={13} className="text-muted-foreground" />
                    <span className="max-w-[160px] truncate">{att.filename || att.title}</span>
                    {att.sizeBytes ? (
                      <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                        {fmtBytes(att.sizeBytes)}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setPendingAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label="移除附件"
                    >
                      <XIcon size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Input Box */}
            <div className="rounded-xl border border-input bg-field p-2 transition-colors focus-within:border-ring">
              <Textarea
                ref={composerRef}
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                onPaste={handlePaste}
                disabled={isReadOnlyAcpSubagent || sending}
                placeholder={
                  isReadOnlyAcpSubagent
                    ? "底层 ACP 观测子代理为只读模式，请点击顶部「转为原生子代理继续」..."
                    : "输入消息，Enter 发送，Shift+Enter 换行；输入 @ 提及角色，输入 / 调用技能..."
                }
                rows={2}
                className="min-h-[44px] max-h-44 border-0 bg-transparent px-1.5 py-1 shadow-none focus-visible:ring-0"
              />

              <div className="mt-1.5 flex items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleFilesSelected(e.target.files);
                        e.target.value = "";
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={isReadOnlyAcpSubagent || uploadingFile}
                    busy={uploadingFile}
                    onClick={() => fileInputRef.current?.click()}
                    title="上传文件或图片附件"
                  >
                    <PaperclipIcon size={14} />
                    <span className="hidden sm:inline">附件</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={isReadOnlyAcpSubagent}
                    onClick={() => {
                      setPickerMode((m) => (m === "mention" ? null : "mention"));
                      setPickerQuery("");
                      setPickerIndex(0);
                    }}
                    title="@提及角色"
                  >
                    <AtIcon size={14} />
                    <span className="hidden sm:inline">角色</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={isReadOnlyAcpSubagent}
                    onClick={() => {
                      setPickerMode((m) => (m === "skill" ? null : "skill"));
                      setPickerQuery("");
                      setPickerIndex(0);
                    }}
                    title="插入 /skill 技能指令"
                  >
                    <SlidersHorizontalIcon size={14} />
                    <span className="hidden sm:inline">技能</span>
                  </Button>
                </div>

                <div className="flex items-center gap-1.5">
                  {hasRunningMessages && (
                    <Button
                      type="button"
                      variant="destructive-outline"
                      size="sm"
                      busy={stopping}
                      onClick={handleStopRoom}
                    >
                      <StopCircleIcon size={15} />
                      <span>停止</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    busy={sending}
                    disabled={
                      isReadOnlyAcpSubagent ||
                      (!draft.trim() && pendingAttachments.length === 0)
                    }
                    onClick={() => void sendMessage()}
                  >
                    <PaperPlaneTiltIcon size={14} weight="fill" />
                    <span>发送</span>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ================================================================== */}
      {/* RIGHT SIDEBAR: CHIEF MISSION DECK                                  */}
      {/* ================================================================== */}
      {deckOpen && (
        <MissionDeckPanel
          room={currentRoom}
          messages={messages}
          roles={roles}
          subagents={subagents}
          artifacts={artifacts}
          todos={todos}
          models={models}
          onOpenRoom={(rid) => switchRoom(rid)}
          onRefreshRoom={() => loadRoomMessages(effectiveRoomId, { silent: true })}
          onTodosChange={setTodos}
          onMessageUpdated={(updated) => {
            setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
          }}
          onClose={() => setDeckOpen(false)}
        />
      )}

      {/* ================================================================== */}
      {/* DIALOG: Create New Channel / Start 1v1 DM                          */}
      {/* ================================================================== */}
      <Dialog open={newRoomDialog !== null} onOpenChange={(o) => !o && setNewRoomDialog(null)}>
        <DialogContent size="default">
          <DialogHeader>
            <DialogTitle>
              {newRoomDialog === "channel" ? "新建多角色协作群聊" : "发起 1v1 角色私聊"}
            </DialogTitle>
          </DialogHeader>

          {newRoomDialog === "channel" ? (
            <form onSubmit={handleCreateChannel}>
              <DialogBody className="space-y-3">
                <div className="space-y-1.5">
                  <Label>群聊名称</Label>
                  <Input
                    placeholder="例如：家庭网络巡检与架构升级"
                    value={newChannelName}
                    onChange={(e) => setNewChannelName(e.target.value)}
                    autoFocus
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>话题描述（可选）</Label>
                  <Textarea
                    placeholder="简述该协作频道的目标或背景..."
                    value={newChannelDesc}
                    onChange={(e) => setNewChannelDesc(e.target.value)}
                    rows={3}
                  />
                </div>
              </DialogBody>
              <DialogFooter>
                <Button type="button" variant="outline" size="sm" onClick={() => setNewRoomDialog(null)}>
                  取消
                </Button>
                <Button type="submit" size="sm" busy={creatingRoom} disabled={!newChannelName.trim()}>
                  创建群聊
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <DialogBody className="max-h-[60vh] space-y-1.5 overflow-y-auto">
              {roles
                .filter((r) => r.enabled !== false)
                .map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    disabled={creatingRoom}
                    onClick={() => void handleStartDm(r.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-left transition-colors hover:bg-accent"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-foreground">{r.name}</div>
                      {r.description && (
                        <div className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                          {r.description}
                        </div>
                      )}
                    </div>
                    <Badge variant="secondary" rounded="default" className="font-mono text-[11px]">
                      {r.id}
                    </Badge>
                  </button>
                ))}
            </DialogBody>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
