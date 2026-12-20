import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, apiDelete, apiGet, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtDate, fmtLatency, fmtRelative, safeUrl } from "@/lib/format";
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
  CopyButton,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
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
} from "@/components/ui";
import {
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  CheckCircleIcon,
  CompassIcon,
  GitBranchIcon,
  HardDrivesIcon,
  KeyIcon,
  MagnifyingGlassIcon,
  NetworkIcon,
  PencilSimpleIcon,
  PlusIcon,
  ProhibitIcon,
  ShareNetworkIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  TerminalWindowIcon,
  TrashIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";

// ==================== Types ====================

interface MeshUser {
  id: string;
  name: string;
  displayName?: string;
  email?: string;
}

interface LinkedVps {
  id: string;
  name: string;
  region: string;
  domain: string;
  publicIp: string;
  latencyMs: number;
}

interface MeshNode {
  id: string;
  name: string;
  givenName: string;
  user: string;
  os?: string;
  clientVersion?: string;
  ipAddresses: string[];
  ipv4: string;
  ipv6: string;
  online: boolean;
  lastSeen: string;
  createdAt: string;
  expiry: string | null;
  registerMethod: string;
  availableRoutes: string[];
  approvedRoutes: string[];
  pendingRoutes: string[];
  hasExitNode: boolean;
  exitNodeApproved: boolean;
  tags: string[];
  linkedVps?: LinkedVps | null;
}

interface MeshPreAuthKey {
  id: string;
  user: string;
  reusable: boolean;
  ephemeral: boolean;
  used: boolean;
  expired: boolean;
  expiration: string;
  createdAt: string;
  aclTags: string[];
}

interface MeshOverview {
  mode: string;
  status: "connected" | "demo" | "unconfigured" | "error" | string;
  message?: string;
  controlUrl?: string;
  headplanePublicUrl?: string;
  users: MeshUser[];
  nodes: MeshNode[];
  preAuthKeys: MeshPreAuthKey[];
  summary: {
    total: number;
    online: number;
    offline: number;
    approvedRoutes: number;
    pendingRoutes: number;
    activeKeys: number;
  };
}

interface RoutingRuleRow {
  cidr: string;
  label: string;
  domains: string[];
  nameservers: string[];
  enabled: boolean;
  advertised?: boolean;
  online?: boolean;
  status?: "distributed" | "unapproved" | "unadvertised" | "offline" | string;
  domainStatus?: "none" | "disabled" | "unavailable" | "applied" | "pending" | string;
}

interface NodeRoutingRulesState {
  nodeId: string;
  nodeName: string;
  rules: RoutingRuleRow[];
  revision: string;
  advertisedRoutes: string[];
  exitRoutes: string[];
  dns: {
    configured: boolean;
    effective: Record<string, string[]>;
    managed: Record<string, string[]>;
    revision: string | null;
    error?: string;
  };
}

interface CreatedPreAuthKeyResult {
  preAuthKey: {
    id: string;
    user: string;
    key: string;
    reusable: boolean;
    ephemeral: boolean;
    expiration: string;
    aclTags: string[];
  };
  commands: {
    linux: string;
    macos: string;
    windows: string;
    docker: string;
    subnetRouter: string;
    exitNode: string;
  };
  controlUrl: string;
}

interface RoutingPreviewAnswer {
  ip: string;
  kind: "peer" | "mesh" | "default" | string;
  matches: Array<{
    nodeId: string;
    nodeName: string;
    cidr: string;
    advertised?: boolean;
    online: boolean;
  }>;
  pending: Array<{
    nodeId: string;
    nodeName: string;
    cidr: string;
    advertised?: boolean;
    online: boolean;
  }>;
}

interface RoutingPreviewResult {
  target: string;
  source: "ip" | "policy-dns" | "server-dns" | string;
  matchedDomain?: string;
  nameservers?: string[];
  answers: RoutingPreviewAnswer[];
}

const EXIT_ROUTES = new Set(["0.0.0.0/0", "::/0"]);
const DEFAULT_DNS = ["1.1.1.1", "1.0.0.1"];

function splitTokens(raw: string): string[] {
  return raw
    .split(/[\s,;\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function ruleStatusMeta(status?: string): {
  status: "success" | "warning" | "destructive" | "secondary";
  label: string;
} {
  switch (status) {
    case "distributed":
      return { status: "success", label: "已下发" };
    case "unapproved":
      return { status: "warning", label: "待批准" };
    case "offline":
      return { status: "destructive", label: "节点离线" };
    default:
      return { status: "secondary", label: "设备未宣告" };
  }
}

function domainStatusMeta(status?: string): {
  variant: "success" | "warning" | "destructive" | "secondary" | "outline";
  label: string;
} {
  switch (status) {
    case "applied":
      return { variant: "success", label: "Split DNS 已生效" };
    case "pending":
      return { variant: "warning", label: "DNS 待同步" };
    case "unavailable":
      return { variant: "destructive", label: "DNS 服务不可用" };
    case "disabled":
      return { variant: "secondary", label: "未启用" };
    default:
      return { variant: "outline", label: "无域名规则" };
  }
}

export function MeshView() {
  const { pushToast } = useApp();

  const [activeTab, setActiveTab] = useState<"nodes" | "keys" | "preview">("nodes");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [overview, setOverview] = useState<MeshOverview | null>(null);

  // Node filters
  const [nodeSearch, setNodeSearch] = useState("");
  const [nodeFilter, setNodeFilter] = useState<"all" | "online" | "offline" | "pending">("all");
  const [userFilter, setUserFilter] = useState<string>("all");
  const [approvingNodeId, setApprovingNodeId] = useState<string | null>(null);

  // Rename Dialog
  const [renameNode, setRenameNode] = useState<MeshNode | null>(null);
  const [renameInput, setRenameInput] = useState("");
  const [renaming, setRenaming] = useState(false);

  // Delete Confirm
  const [deleteNodeTarget, setDeleteNodeTarget] = useState<MeshNode | null>(null);
  const [deletingNode, setDeletingNode] = useState(false);

  // Routing Rules Sheet
  const [sheetNode, setSheetNode] = useState<MeshNode | null>(null);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [sheetState, setSheetState] = useState<NodeRoutingRulesState | null>(null);
  const [draftRules, setDraftRules] = useState<
    Array<{
      cidr: string;
      label: string;
      domainsText: string;
      nameserversText: string;
      enabled: boolean;
      status?: string;
      domainStatus?: string;
    }>
  >([]);
  const [newCidr, setNewCidr] = useState("");
  const [validatingCidr, setValidatingCidr] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [conflictMsg, setConflictMsg] = useState("");

  // Pre-Auth Keys
  const [keyFilter, setKeyFilter] = useState<"all" | "active" | "inactive">("all");
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [keyUser, setKeyUser] = useState("");
  const [keyExpireHours, setKeyExpireHours] = useState("24");
  const [keyReusable, setKeyReusable] = useState(false);
  const [keyEphemeral, setKeyEphemeral] = useState(false);
  const [keyTagsText, setKeyTagsText] = useState("");
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdKey, setCreatedKey] = useState<CreatedPreAuthKeyResult | null>(null);
  const [cmdPlatform, setCmdPlatform] = useState<
    "linux" | "macos" | "windows" | "docker" | "subnetRouter" | "exitNode"
  >("linux");
  const [expireKeyTarget, setExpireKeyTarget] = useState<MeshPreAuthKey | null>(null);
  const [expiringKey, setExpiringKey] = useState(false);

  // Routing Preview
  const [previewTarget, setPreviewTarget] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [previewResult, setPreviewResult] = useState<RoutingPreviewResult | null>(null);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const data = await apiGet<MeshOverview>("/api/mesh/overview");
        setOverview(data);
        if (!keyUser && data?.users?.length) {
          setKeyUser(data.users[0].name);
        }
      } catch (err: any) {
        pushToast(err?.message || "加载 Mesh 组网总览失败", "error");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pushToast, keyUser]
  );

  useEffect(() => {
    void loadOverview(false);
  }, [loadOverview]);

  const nodes = overview?.nodes || [];
  const users = overview?.users || [];
  const preAuthKeys = overview?.preAuthKeys || [];
  const summary = overview?.summary || {
    total: 0,
    online: 0,
    offline: 0,
    approvedRoutes: 0,
    pendingRoutes: 0,
    activeKeys: 0,
  };

  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return nodes.filter((n) => {
      if (nodeFilter === "online" && !n.online) return false;
      if (nodeFilter === "offline" && n.online) return false;
      if (nodeFilter === "pending" && n.pendingRoutes.length === 0) return false;
      if (userFilter !== "all" && n.user !== userFilter) return false;
      if (!q) return true;
      return [
        n.givenName,
        n.name,
        n.user,
        n.ipv4,
        n.ipv6,
        ...(n.approvedRoutes || []),
        ...(n.pendingRoutes || []),
        ...(n.tags || []),
        n.linkedVps?.name || "",
        n.linkedVps?.publicIp || "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [nodes, nodeSearch, nodeFilter, userFilter]);

  const filteredKeys = useMemo(() => {
    return preAuthKeys.filter((k) => {
      const isActive = !k.expired && (!k.used || k.reusable);
      if (keyFilter === "active") return isActive;
      if (keyFilter === "inactive") return !isActive;
      return true;
    });
  }, [preAuthKeys, keyFilter]);

  const previewSamples = useMemo(() => {
    const list: string[] = [];
    for (const n of nodes) {
      if (n.ipv4 && list.length < 2) list.push(n.ipv4);
      for (const cidr of n.approvedRoutes) {
        if (!EXIT_ROUTES.has(cidr) && list.length < 4) {
          const baseIp = cidr.split("/")[0];
          const parts = baseIp.split(".");
          if (parts.length === 4) {
            list.push(`${parts[0]}.${parts[1]}.${parts[2]}.${Math.min(254, Number(parts[3]) + 1)}`);
          }
        }
      }
    }
    return Array.from(new Set(list)).slice(0, 4);
  }, [nodes]);

  // ==================== Node Actions ====================

  async function handleApproveRoutes(node: MeshNode, nextRoutes: string[], toastLabel: string) {
    setApprovingNodeId(node.id);
    try {
      await apiPost(`/api/mesh/nodes/${encodeURIComponent(node.id)}/approve-routes`, {
        routes: Array.from(new Set(nextRoutes)),
      });
      pushToast(toastLabel, "success");
      await loadOverview(true);
    } catch (err: any) {
      pushToast(err?.message || "更新节点路由审批失败", "error");
    } finally {
      setApprovingNodeId(null);
    }
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!renameNode) return;
    const clean = renameInput.trim();
    if (!clean) {
      pushToast("请输入新的节点名称", "warning");
      return;
    }
    setRenaming(true);
    try {
      await apiPost(`/api/mesh/nodes/${encodeURIComponent(renameNode.id)}/rename`, { name: clean });
      pushToast(`已将节点重命名为「${clean}」`, "success");
      setRenameNode(null);
      await loadOverview(true);
    } catch (err: any) {
      pushToast(err?.message || "重命名节点失败", "error");
    } finally {
      setRenaming(false);
    }
  }

  async function handleDeleteNode() {
    if (!deleteNodeTarget) return;
    setDeletingNode(true);
    try {
      await apiDelete(`/api/mesh/nodes/${encodeURIComponent(deleteNodeTarget.id)}`);
      pushToast(`已移除节点「${deleteNodeTarget.givenName || deleteNodeTarget.name}」`, "success");
      setDeleteNodeTarget(null);
      await loadOverview(true);
    } catch (err: any) {
      pushToast(err?.message || "删除节点失败", "error");
    } finally {
      setDeletingNode(false);
    }
  }

  // ==================== Routing Rules Sheet ====================

  const loadNodeRoutingRules = useCallback(
    async (node: MeshNode) => {
      setSheetLoading(true);
      setConflictMsg("");
      try {
        const data = await apiGet<NodeRoutingRulesState>(
          `/api/mesh/nodes/${encodeURIComponent(node.id)}/routing-rules`
        );
        setSheetState(data);
        setDraftRules(
          (data.rules || []).map((r) => ({
            cidr: r.cidr,
            label: r.label || "",
            domainsText: (r.domains || []).join(", "),
            nameserversText: (r.nameservers?.length ? r.nameservers : DEFAULT_DNS).join(", "),
            enabled: Boolean(r.enabled),
            status: r.status,
            domainStatus: r.domainStatus,
          }))
        );
      } catch (err: any) {
        pushToast(err?.message || "加载节点路由与 Split DNS 规则失败", "error");
      } finally {
        setSheetLoading(false);
      }
    },
    [pushToast]
  );

  function openRoutingSheet(node: MeshNode) {
    setSheetNode(node);
    setNewCidr("");
    setConflictMsg("");
    void loadNodeRoutingRules(node);
  }

  async function handleValidateAndAddCidr() {
    const raw = newCidr.trim();
    if (!raw) {
      pushToast("请输入要添加的网段 CIDR（例如 10.0.0.0/24）", "warning");
      return;
    }
    setValidatingCidr(true);
    try {
      const res = await apiPost<{ cidr: string }>("/api/mesh/validate-routing-rule", { cidr: raw });
      const normalized = res.cidr;
      if (draftRules.some((r) => r.cidr === normalized)) {
        pushToast(`网段 ${normalized} 已存在于列表中`, "warning");
        return;
      }
      setDraftRules((prev) => [
        ...prev,
        {
          cidr: normalized,
          label: "",
          domainsText: "",
          nameserversText: DEFAULT_DNS.join(", "),
          enabled: true,
          status: "unadvertised",
          domainStatus: "none",
        },
      ]);
      setNewCidr("");
      pushToast(`已校验并添加网段 ${normalized}`, "success");
    } catch (err: any) {
      pushToast(err?.message || "CIDR 格式校验失败", "error");
    } finally {
      setValidatingCidr(false);
    }
  }

  async function handleSaveRoutingRules() {
    if (!sheetNode || !sheetState) return;
    setSavingRules(true);
    setConflictMsg("");
    try {
      const rulesPayload = draftRules.map((row) => {
        const domains = splitTokens(row.domainsText);
        const ns = splitTokens(row.nameserversText);
        return {
          cidr: row.cidr.trim(),
          label: row.label.trim(),
          domains,
          nameservers: domains.length > 0 ? (ns.length ? ns : DEFAULT_DNS) : ns,
          enabled: row.enabled,
        };
      });
      const updated = await apiPost<NodeRoutingRulesState>(
        `/api/mesh/nodes/${encodeURIComponent(sheetNode.id)}/routing-rules`,
        {
          rules: rulesPayload,
          revision: sheetState.revision,
          dnsRevision: sheetState.dns?.revision ?? null,
        }
      );
      setSheetState(updated);
      setDraftRules(
        (updated.rules || []).map((r) => ({
          cidr: r.cidr,
          label: r.label || "",
          domainsText: (r.domains || []).join(", "),
          nameserversText: (r.nameservers?.length ? r.nameservers : DEFAULT_DNS).join(", "),
          enabled: Boolean(r.enabled),
          status: r.status,
          domainStatus: r.domainStatus,
        }))
      );
      pushToast("已保存并同步子网路由与 Split DNS 规则", "success");
      await loadOverview(true);
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 409) {
        setConflictMsg(err.message || "控制面路由或 DNS 版本已发生变化（409 冲突），请先刷新最新状态再保存。");
      } else {
        pushToast(err?.message || "保存路由规则失败", "error");
      }
    } finally {
      setSavingRules(false);
    }
  }

  const advertiseCommand = useMemo(() => {
    const cidrs = draftRules.map((r) => r.cidr.trim()).filter(Boolean);
    if (cidrs.length === 0) return "sudo tailscale set --advertise-routes=";
    return `sudo tailscale set --advertise-routes=${cidrs.join(",")}`;
  }, [draftRules]);

  // ==================== Pre-Auth Key Actions ====================

  function openCreateKeyDialog() {
    setCreatedKey(null);
    setKeyUser(users[0]?.name || "homelab");
    setKeyExpireHours("24");
    setKeyReusable(false);
    setKeyEphemeral(false);
    setKeyTagsText("");
    setCmdPlatform("linux");
    setCreateKeyOpen(true);
  }

  async function handleCreateKey(e: React.FormEvent) {
    e.preventDefault();
    const userVal = keyUser.trim();
    if (!userVal) {
      pushToast("请选择或输入所属用户", "warning");
      return;
    }
    setCreatingKey(true);
    try {
      const aclTags = splitTokens(keyTagsText).map((t) =>
        t.startsWith("tag:") ? t : `tag:${t}`
      );
      const res = await apiPost<CreatedPreAuthKeyResult>("/api/mesh/preauthkeys", {
        user: userVal,
        reusable: keyReusable,
        ephemeral: keyEphemeral,
        expirationHours: Math.max(1, Number(keyExpireHours) || 24),
        aclTags,
      });
      setCreatedKey(res);
      pushToast("已生成预授权密钥，请及时复制保存", "success");
      await loadOverview(true);
    } catch (err: any) {
      pushToast(err?.message || "创建预授权密钥失败", "error");
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleExpireKey() {
    if (!expireKeyTarget) return;
    setExpiringKey(true);
    try {
      await apiPost("/api/mesh/preauthkeys/expire", {
        user: expireKeyTarget.user,
        keyId: expireKeyTarget.id,
      });
      pushToast(`已吊销预授权密钥 #${expireKeyTarget.id}`, "success");
      setExpireKeyTarget(null);
      await loadOverview(true);
    } catch (err: any) {
      pushToast(err?.message || "吊销预授权密钥失败", "error");
    } finally {
      setExpiringKey(false);
    }
  }

  // ==================== Routing Preview ====================

  async function handleRunPreview(targetValue?: string) {
    const target = (targetValue ?? previewTarget).trim();
    if (!target) {
      setPreviewError("请输入需要诊断的 IPv4 / IPv6 地址或完整域名");
      return;
    }
    if (targetValue !== undefined) setPreviewTarget(targetValue);
    setPreviewLoading(true);
    setPreviewError("");
    try {
      const res = await apiPost<RoutingPreviewResult>("/api/mesh/routing-preview", { target });
      setPreviewResult(res);
    } catch (err: any) {
      setPreviewResult(null);
      setPreviewError(err?.message || "路由诊断失败");
    } finally {
      setPreviewLoading(false);
    }
  }

  const headscaleStatusBadge = useMemo(() => {
    const st = overview?.status;
    if (st === "connected") return <StatusPill status="success" label="Headscale 已连接" />;
    if (st === "demo") return <StatusPill status="info" label="演示模式" />;
    if (st === "unconfigured") return <StatusPill status="warning" label="未配置控制端" />;
    if (st === "error") return <StatusPill status="destructive" label="控制端异常" />;
    return null;
  }, [overview?.status]);

  return (
    <PageFrame>
      <PageHeader
        title="组网 Mesh"
        description="基于 Headscale / Tailscale 管理私有组网节点拓扑、子网与 Split DNS 路由审批及预授权密钥。"
        badge={
          <div className="flex flex-wrap items-center gap-2">
            {headscaleStatusBadge}
            {overview?.controlUrl && (
              <Badge variant="outline" className="font-mono text-[11px]">
                {overview.controlUrl}
              </Badge>
            )}
          </div>
        }
        actions={
          <>
            {overview?.headplanePublicUrl && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open(safeUrl(overview.headplanePublicUrl), "_blank", "noopener,noreferrer")
                }
              >
                <ArrowSquareOutIcon size={15} />
                打开 Headplane
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadOverview(true)}
              disabled={refreshing}
            >
              <ArrowsClockwiseIcon size={15} className={refreshing ? "animate-spin" : undefined} />
              刷新
            </Button>
            <Button size="sm" onClick={openCreateKeyDialog}>
              <KeyIcon size={15} />
              创建预授权密钥
            </Button>
          </>
        }
      />

      {overview?.status === "error" && (
        <Alert variant="destructive">
          <WarningCircleIcon />
          <AlertTitle>Headscale 控制端连接失败</AlertTitle>
          <AlertDescription>{overview.message || "无法拉取节点列表，请检查 HEADSCALE_URL 与 API Key 配置。"}</AlertDescription>
        </Alert>
      )}

      {overview?.status === "unconfigured" && (
        <Alert variant="warning">
          <WarningCircleIcon />
          <AlertTitle>尚未配置 Headscale 控制端</AlertTitle>
          <AlertDescription>
            请在环境变量或系统设置中配置 HEADSCALE_URL 与 HEADSCALE_API_KEY 后刷新页面。
          </AlertDescription>
        </Alert>
      )}

      {loading ? (
        <LoadingGrid count={5} />
      ) : (
        <>
          <KpiStrip columns={5}>
            <KpiCard
              label="总节点"
              value={summary.total}
              hint={`离线 ${summary.offline} 台`}
              icon={<ShareNetworkIcon size={16} />}
            />
            <KpiCard
              label="在线节点"
              value={summary.online}
              hint={summary.total > 0 ? `在线率 ${Math.round((summary.online / summary.total) * 100)}%` : "暂无设备"}
              tone={summary.online > 0 ? "success" : "default"}
              icon={<CheckCircleIcon size={16} />}
            />
            <KpiCard
              label="已批准路由"
              value={summary.approvedRoutes}
              hint="已生效的子网与出口路由"
              tone="info"
              icon={<GitBranchIcon size={16} />}
            />
            <KpiCard
              label="待审批路由"
              value={summary.pendingRoutes}
              hint={summary.pendingRoutes > 0 ? "可在节点拓扑中一键批准" : "无待处理路由"}
              tone={summary.pendingRoutes > 0 ? "warning" : "default"}
              onClick={
                summary.pendingRoutes > 0
                  ? () => {
                      setActiveTab("nodes");
                      setNodeFilter("pending");
                    }
                  : undefined
              }
              icon={<WarningCircleIcon size={16} />}
            />
            <KpiCard
              label="有效预授权密钥"
              value={summary.activeKeys}
              hint={`共 ${preAuthKeys.length} 条密钥记录`}
              onClick={() => setActiveTab("keys")}
              icon={<KeyIcon size={16} />}
            />
          </KpiStrip>

          <Tabs
            value={activeTab}
            onValueChange={(val) => {
              if (val === "nodes" || val === "keys" || val === "preview") setActiveTab(val);
            }}
          >
            <TabsList>
              <TabsTrigger value="nodes" className="gap-1.5">
                <NetworkIcon size={15} />
                <span>节点拓扑</span>
                <Badge variant="secondary" className="font-mono tabular-nums">
                  {nodes.length}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="keys" className="gap-1.5">
                <KeyIcon size={15} />
                <span>预授权密钥 (Pre-Auth Keys)</span>
                <Badge variant="secondary" className="font-mono tabular-nums">
                  {summary.activeKeys}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="preview" className="gap-1.5">
                <CompassIcon size={15} />
                <span>路由诊断预览</span>
              </TabsTrigger>
            </TabsList>

            {/* ==================== Tab 1: 节点拓扑 ==================== */}
            <TabsContent value="nodes" className="mt-4 space-y-4">
              <ToolbarBar
                left={
                  <>
                    <div className="relative w-full sm:w-64">
                      <MagnifyingGlassIcon
                        size={15}
                        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        value={nodeSearch}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setNodeSearch(e.target.value)
                        }
                        placeholder="搜索节点名、Tailscale IP、网段或 VPS…"
                        className="pl-9"
                      />
                    </div>
                    <SegmentedControl
                      size="sm"
                      value={nodeFilter}
                      onValueChange={(v) => {
                        if (v) setNodeFilter(v as typeof nodeFilter);
                      }}
                    >
                      <SegmentedControlItem value="all">全部</SegmentedControlItem>
                      <SegmentedControlItem value="online">在线</SegmentedControlItem>
                      <SegmentedControlItem value="offline">离线</SegmentedControlItem>
                      <SegmentedControlItem value="pending">
                        待审批 ({summary.pendingRoutes})
                      </SegmentedControlItem>
                    </SegmentedControl>
                  </>
                }
                right={
                  users.length > 0 ? (
                    <Select
                      size="sm"
                      value={userFilter}
                      onValueChange={(v) => setUserFilter(String(v || "all"))}
                    >
                      <SelectTrigger className="w-40">
                        <SelectValue placeholder="按用户筛选" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          <SelectItem value="all">
                            <SelectItemText>全部用户</SelectItemText>
                          </SelectItem>
                          {users.map((u) => (
                            <SelectItem key={u.id || u.name} value={u.name}>
                              <SelectItemText>{u.name}</SelectItemText>
                            </SelectItem>
                          ))}
                        </SelectList>
                      </SelectContent>
                    </Select>
                  ) : undefined
                }
              />

              <SectionCard flush>
                {filteredNodes.length === 0 ? (
                  <EmptyBlock
                    icon={<NetworkIcon size={24} />}
                    title={nodes.length === 0 ? "暂无组网节点" : "没有匹配的节点"}
                    description={
                      nodes.length === 0
                        ? "创建预授权密钥后，在终端执行 tailscale up 即可接入当前 Headscale 网络。"
                        : "请尝试调整搜索词或状态筛选条件。"
                    }
                    action={
                      nodes.length === 0 ? (
                        <Button size="sm" onClick={openCreateKeyDialog}>
                          <KeyIcon size={14} />
                          创建预授权密钥
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>节点与用户</TableHead>
                          <TableHead>状态</TableHead>
                          <TableHead>Tailscale IP 与关联 VPS</TableHead>
                          <TableHead className="min-w-[240px]">子网与出口路由</TableHead>
                          <TableHead className="text-right">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredNodes.map((node) => {
                          const displayName = node.givenName || node.name;
                          const isApproving = approvingNodeId === node.id;
                          return (
                            <TableRow key={node.id}>
                              <TableCell>
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium text-foreground">
                                      {displayName}
                                    </span>
                                    {node.user && (
                                      <Badge variant="outline" className="text-[11px]">
                                        {node.user}
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                    {node.name && node.name !== displayName && (
                                      <span className="font-mono text-[11px]">{node.name}</span>
                                    )}
                                    {node.os && <span>· {node.os}</span>}
                                    {node.tags.map((tag) => (
                                      <Badge
                                        key={tag}
                                        variant="secondary"
                                        className="font-mono text-[10px]"
                                      >
                                        {tag}
                                      </Badge>
                                    ))}
                                  </div>
                                </div>
                              </TableCell>

                              <TableCell>
                                <div className="space-y-1">
                                  <StatusPill
                                    status={node.online ? "success" : "secondary"}
                                    label={node.online ? "在线" : "离线"}
                                  />
                                  <div className="text-[11px] text-muted-foreground">
                                    {node.lastSeen ? fmtRelative(node.lastSeen) : "—"}
                                  </div>
                                </div>
                              </TableCell>

                              <TableCell>
                                <div className="space-y-1">
                                  {node.ipv4 && (
                                    <div className="flex items-center gap-1">
                                      <code className="font-mono text-xs text-foreground">
                                        {node.ipv4}
                                      </code>
                                      <CopyButton
                                        value={node.ipv4}
                                        size="icon-xs"
                                        onCopy={() => pushToast(`已复制 ${node.ipv4}`, "success")}
                                      />
                                    </div>
                                  )}
                                  {node.ipv6 && (
                                    <div className="font-mono text-[11px] text-muted-foreground">
                                      {node.ipv6}
                                    </div>
                                  )}
                                  {node.linkedVps && (
                                    <div className="pt-0.5">
                                      <Badge variant="info" className="gap-1 text-[11px]">
                                        <HardDrivesIcon size={11} />
                                        <span>VPS: {node.linkedVps.name}</span>
                                        {node.linkedVps.region && (
                                          <span>({node.linkedVps.region})</span>
                                        )}
                                        {node.linkedVps.latencyMs > 0 && (
                                          <span className="font-mono tabular-nums">
                                            {fmtLatency(node.linkedVps.latencyMs)}
                                          </span>
                                        )}
                                      </Badge>
                                    </div>
                                  )}
                                </div>
                              </TableCell>

                              <TableCell>
                                <div className="space-y-1.5">
                                  {node.approvedRoutes.length === 0 &&
                                  node.pendingRoutes.length === 0 ? (
                                    <span className="text-xs text-muted-foreground">未宣告子网路由</span>
                                  ) : (
                                    <>
                                      {node.approvedRoutes.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-1">
                                          {node.approvedRoutes.map((route) => (
                                            <Badge
                                              key={`app-${route}`}
                                              variant="success"
                                              className="font-mono text-[11px]"
                                            >
                                              {EXIT_ROUTES.has(route) ? `出口 ${route}` : route}
                                            </Badge>
                                          ))}
                                        </div>
                                      )}
                                      {node.pendingRoutes.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          {node.pendingRoutes.map((route) => (
                                            <Badge
                                              key={`pend-${route}`}
                                              variant="warning"
                                              className="font-mono text-[11px]"
                                            >
                                              待批 {EXIT_ROUTES.has(route) ? `出口 ${route}` : route}
                                            </Badge>
                                          ))}
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            disabled={isApproving}
                                            onClick={() =>
                                              void handleApproveRoutes(
                                                node,
                                                [...node.approvedRoutes, ...node.pendingRoutes],
                                                `已批准「${displayName}」的 ${node.pendingRoutes.length} 条待审批路由`
                                              )
                                            }
                                          >
                                            <ShieldCheckIcon size={13} />
                                            {isApproving ? "审批中…" : "一键批准"}
                                          </Button>
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
                              </TableCell>

                              <TableCell className="text-right">
                                <div className="flex items-center justify-end gap-1">
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() => openRoutingSheet(node)}
                                  >
                                    <SlidersHorizontalIcon size={13} />
                                    路由与 DNS
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title="重命名节点"
                                    onClick={() => {
                                      setRenameNode(node);
                                      setRenameInput(displayName);
                                    }}
                                  >
                                    <PencilSimpleIcon size={15} />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title="删除节点"
                                    onClick={() => setDeleteNodeTarget(node)}
                                  >
                                    <TrashIcon size={15} className="text-destructive" />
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

            {/* ==================== Tab 2: 预授权密钥 ==================== */}
            <TabsContent value="keys" className="mt-4 space-y-4">
              <ToolbarBar
                left={
                  <SegmentedControl
                    size="sm"
                    value={keyFilter}
                    onValueChange={(v) => {
                      if (v) setKeyFilter(v as typeof keyFilter);
                    }}
                  >
                    <SegmentedControlItem value="all">
                      全部 ({preAuthKeys.length})
                    </SegmentedControlItem>
                    <SegmentedControlItem value="active">
                      有效 ({summary.activeKeys})
                    </SegmentedControlItem>
                    <SegmentedControlItem value="inactive">
                      已使用 / 过期 ({Math.max(0, preAuthKeys.length - summary.activeKeys)})
                    </SegmentedControlItem>
                  </SegmentedControl>
                }
                right={
                  <Button size="sm" onClick={openCreateKeyDialog}>
                    <PlusIcon size={15} />
                    创建预授权密钥
                  </Button>
                }
              />

              <SectionCard flush>
                {filteredKeys.length === 0 ? (
                  <EmptyBlock
                    icon={<KeyIcon size={24} />}
                    title="暂无预授权密钥"
                    description="生成一次性或可复用的 Headscale Pre-Auth Key，并一键复制各平台接入命令。"
                    action={
                      <Button size="sm" onClick={openCreateKeyDialog}>
                        <PlusIcon size={14} />
                        创建预授权密钥
                      </Button>
                    }
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>密钥 ID</TableHead>
                          <TableHead>所属用户</TableHead>
                          <TableHead>属性与 ACL 标签</TableHead>
                          <TableHead>状态</TableHead>
                          <TableHead>创建 / 过期时间</TableHead>
                          <TableHead className="text-right">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredKeys.map((k) => {
                          const isActive = !k.expired && (!k.used || k.reusable);
                          return (
                            <TableRow key={`${k.user}-${k.id}`}>
                              <TableCell className="font-mono text-xs text-foreground">
                                #{k.id}
                              </TableCell>
                              <TableCell>
                                <Badge variant="outline">{k.user || "—"}</Badge>
                              </TableCell>
                              <TableCell>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge variant={k.reusable ? "info" : "secondary"}>
                                    {k.reusable ? "可复用" : "一次性"}
                                  </Badge>
                                  {k.ephemeral && <Badge variant="warning">临时节点</Badge>}
                                  {k.aclTags.map((tag) => (
                                    <Badge
                                      key={tag}
                                      variant="outline"
                                      className="font-mono text-[11px]"
                                    >
                                      {tag}
                                    </Badge>
                                  ))}
                                </div>
                              </TableCell>
                              <TableCell>
                                {k.expired ? (
                                  <StatusPill status="secondary" label="已过期" />
                                ) : k.used && !k.reusable ? (
                                  <StatusPill status="info" label="已使用" />
                                ) : (
                                  <StatusPill status="success" label="有效" />
                                )}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground tabular-nums">
                                <div>创建：{fmtDate(k.createdAt)}</div>
                                <div>到期：{fmtDate(k.expiration)}</div>
                              </TableCell>
                              <TableCell className="text-right">
                                <Button
                                  variant="destructive-outline"
                                  size="xs"
                                  disabled={!isActive}
                                  onClick={() => setExpireKeyTarget(k)}
                                >
                                  <ProhibitIcon size={13} />
                                  吊销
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

            {/* ==================== Tab 3: 路由诊断预览 ==================== */}
            <TabsContent value="preview" className="mt-4 space-y-4">
              <SectionCard
                title="控制面路由与 Split DNS 诊断预览"
                description="输入 IPv4 / IPv6 地址或完整域名，基于 Headscale 已批准子网与 Split DNS 策略预测流量去向（仅控制面只读预测，非客户端连通性测试）。"
              >
                <div className="space-y-4">
                  <form
                    className="flex flex-col gap-2 sm:flex-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRunPreview();
                    }}
                  >
                    <Input
                      className="font-mono"
                      value={previewTarget}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setPreviewTarget(e.target.value)
                      }
                      placeholder="例如：10.0.0.10、100.64.0.1 或 corp.example.net"
                    />
                    <Button type="submit" disabled={previewLoading} className="shrink-0">
                      <CompassIcon size={15} />
                      {previewLoading ? "诊断中…" : "开始诊断"}
                    </Button>
                  </form>

                  {previewSamples.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span>快捷测试：</span>
                      {previewSamples.map((sample) => (
                        <Button
                          key={sample}
                          type="button"
                          variant="outline"
                          size="xs"
                          className="font-mono"
                          onClick={() => void handleRunPreview(sample)}
                        >
                          {sample}
                        </Button>
                      ))}
                    </div>
                  )}

                  {previewError && (
                    <Alert variant="destructive">
                      <AlertDescription>{previewError}</AlertDescription>
                    </Alert>
                  )}

                  {previewResult && (
                    <div className="space-y-3 pt-1">
                      <Separator />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-foreground">诊断目标：</span>
                          <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
                            {previewResult.target}
                          </code>
                          <Badge
                            variant={
                              previewResult.source === "policy-dns"
                                ? "success"
                                : previewResult.source === "ip"
                                  ? "info"
                                  : "secondary"
                            }
                          >
                            {previewResult.source === "policy-dns"
                              ? "命中 Split DNS 策略"
                              : previewResult.source === "ip"
                                ? "直接 IP 匹配"
                                : "服务端默认 DNS 解析"}
                          </Badge>
                        </div>
                        {previewResult.matchedDomain && (
                          <div className="text-xs text-muted-foreground">
                            匹配域名策略：
                            <span className="font-mono text-foreground">
                              {previewResult.matchedDomain}
                            </span>
                            {previewResult.nameservers?.length ? (
                              <span className="ml-2 font-mono">
                                (DNS: {previewResult.nameservers.join(", ")})
                              </span>
                            ) : null}
                          </div>
                        )}
                      </div>

                      <div className="overflow-x-auto rounded-lg border border-border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>解析 IP</TableHead>
                              <TableHead>路由类型</TableHead>
                              <TableHead>命中节点与网段</TableHead>
                              <TableHead>未宣告候选</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {previewResult.answers.map((ans) => (
                              <TableRow key={ans.ip}>
                                <TableCell className="font-mono text-xs font-medium text-foreground">
                                  {ans.ip}
                                </TableCell>
                                <TableCell>
                                  {ans.kind === "peer" ? (
                                    <StatusPill status="success" label="直连 Mesh 节点" />
                                  ) : ans.kind === "mesh" ? (
                                    <StatusPill status="info" label="经子网路由转发" />
                                  ) : (
                                    <StatusPill status="secondary" label="走客户端默认网络" />
                                  )}
                                </TableCell>
                                <TableCell>
                                  {ans.matches.length === 0 ? (
                                    <span className="text-xs text-muted-foreground">
                                      未命中任何已发布子网（直连默认网关）
                                    </span>
                                  ) : (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {ans.matches.map((m) => (
                                        <Badge
                                          key={`${m.nodeId}-${m.cidr}`}
                                          variant={m.online ? "success" : "warning"}
                                          className="gap-1 font-mono text-[11px]"
                                        >
                                          <span>{m.nodeName}</span>
                                          <span>·</span>
                                          <span>{m.cidr}</span>
                                          {!m.online && <span>(离线)</span>}
                                        </Badge>
                                      ))}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell>
                                  {ans.pending.length === 0 ? (
                                    <span className="text-xs text-muted-foreground">—</span>
                                  ) : (
                                    <div className="flex flex-wrap items-center gap-1">
                                      {ans.pending.map((p) => (
                                        <Badge
                                          key={`${p.nodeId}-${p.cidr}`}
                                          variant="outline"
                                          className="font-mono text-[11px]"
                                        >
                                          {p.nodeName} ({p.cidr} 未宣告)
                                        </Badge>
                                      ))}
                                    </div>
                                  )}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </div>
                  )}
                </div>
              </SectionCard>
            </TabsContent>
          </Tabs>
        </>
      )}

      {/* ==================== Sheet: 子网与 Split DNS 路由规则 ==================== */}
      <Sheet open={Boolean(sheetNode)} onOpenChange={(o) => !o && setSheetNode(null)}>
        <SheetContent className="flex w-full flex-col sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>
              子网与 Split DNS 路由规则 · {sheetNode?.givenName || sheetNode?.name}
            </SheetTitle>
            <SheetDescription>
              管理该节点宣告的私有网段审批状态及关联域名 Split DNS 解析服务器；公网流量始终沿用客户端默认网络。
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
            {conflictMsg && (
              <Alert variant="destructive">
                <WarningCircleIcon />
                <AlertTitle>版本冲突 (409)</AlertTitle>
                <AlertDescription className="space-y-2">
                  <p>{conflictMsg}</p>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => sheetNode && void loadNodeRoutingRules(sheetNode)}
                  >
                    <ArrowsClockwiseIcon size={13} />
                    刷新最新规则状态
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            {sheetState && !sheetState.dns?.configured && (
              <Alert variant="warning">
                <WarningCircleIcon />
                <AlertTitle>Split DNS 服务未就绪</AlertTitle>
                <AlertDescription>
                  {sheetState.dns?.error || "当前未配置 Headscale DNS 同步服务；仅可保存纯子网网段审批，暂不支持应用域名分流。"}
                </AlertDescription>
              </Alert>
            )}

            {sheetLoading ? (
              <LoadingGrid count={2} />
            ) : (
              <>
                {/* Advertise command box */}
                <div className="space-y-1.5 rounded-lg border border-border bg-muted/40 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <TerminalWindowIcon size={14} />
                      客户端宣告子网命令
                    </span>
                    <CopyButton
                      value={advertiseCommand}
                      size="xs"
                      variant="outline"
                      onCopy={() => pushToast("已复制 tailscale set 命令", "success")}
                    >
                      复制命令
                    </CopyButton>
                  </div>
                  <code className="block break-all font-mono text-xs text-muted-foreground">
                    {advertiseCommand}
                  </code>
                </div>

                {/* Add & Validate CIDR */}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    className="font-mono"
                    value={newCidr}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewCidr(e.target.value)}
                    placeholder="新增子网 CIDR，例如 192.168.10.0/24 或 10.20.0.0/16"
                    onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleValidateAndAddCidr();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={validatingCidr || !newCidr.trim()}
                    onClick={() => void handleValidateAndAddCidr()}
                    className="shrink-0"
                  >
                    <PlusIcon size={14} />
                    {validatingCidr ? "校验中…" : "校验并添加网段"}
                  </Button>
                </div>

                {/* Rules List */}
                {draftRules.length === 0 ? (
                  <EmptyBlock
                    icon={<GitBranchIcon size={22} />}
                    title="暂无子网路由规则"
                    description="在上方输入私有网段 CIDR 并点击「校验并添加网段」，或在设备上宣告路由后刷新。"
                  />
                ) : (
                  <div className="space-y-3">
                    {draftRules.map((row, idx) => {
                      const stMeta = ruleStatusMeta(row.status);
                      const dnsMeta = domainStatusMeta(row.domainStatus);
                      return (
                        <div
                          key={`${row.cidr}-${idx}`}
                          className="space-y-3 rounded-lg border border-border p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <code className="font-mono text-sm font-semibold text-foreground">
                                {row.cidr}
                              </code>
                              <StatusPill status={stMeta.status} label={stMeta.label} />
                              {row.domainsText.trim() && (
                                <Badge variant={dnsMeta.variant} className="text-[11px]">
                                  {dnsMeta.label}
                                </Badge>
                              )}
                            </div>
                            <div className="flex items-center gap-3">
                              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground">
                                <Switch
                                  size="sm"
                                  checked={row.enabled}
                                  onCheckedChange={(checked: boolean) =>
                                    setDraftRules((prev) =>
                                      prev.map((it, i) =>
                                        i === idx ? { ...it, enabled: checked } : it
                                      )
                                    )
                                  }
                                />
                                <span>批准网段</span>
                              </label>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                title="移除规则"
                                onClick={() =>
                                  setDraftRules((prev) => prev.filter((_, i) => i !== idx))
                                }
                              >
                                <TrashIcon size={14} className="text-destructive" />
                              </Button>
                            </div>
                          </div>

                          <div className="grid gap-2.5 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label className="text-xs">规则备注</Label>
                              <Input
                                value={row.label}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                  setDraftRules((prev) =>
                                    prev.map((it, i) =>
                                      i === idx ? { ...it, label: e.target.value } : it
                                    )
                                  )
                                }
                                placeholder="例如：家庭内网 / 办公室段"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">关联 Split DNS 域名（逗号分隔）</Label>
                              <Input
                                className="font-mono text-xs"
                                value={row.domainsText}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                  setDraftRules((prev) =>
                                    prev.map((it, i) =>
                                      i === idx ? { ...it, domainsText: e.target.value } : it
                                    )
                                  )
                                }
                                placeholder="corp.example.net, nas.local"
                              />
                            </div>
                          </div>

                          {row.domainsText.trim() && (
                            <div className="space-y-1">
                              <Label className="text-xs">DNS 解析服务器（1–4 个单播 IP，逗号分隔）</Label>
                              <Input
                                className="font-mono text-xs"
                                value={row.nameserversText}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                  setDraftRules((prev) =>
                                    prev.map((it, i) =>
                                      i === idx ? { ...it, nameserversText: e.target.value } : it
                                    )
                                  )
                                }
                                placeholder="192.168.1.1, 1.1.1.1"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {sheetState?.exitRoutes && sheetState.exitRoutes.length > 0 && (
                  <div className="text-xs text-muted-foreground">
                    已保留出口路由：{sheetState.exitRoutes.join(", ")}（保存子网规则不会覆盖出口审批）。
                  </div>
                )}
              </>
            )}
          </div>

          <SheetFooter className="border-t border-border px-4 py-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => sheetNode && void loadNodeRoutingRules(sheetNode)}
              disabled={sheetLoading || savingRules}
            >
              <ArrowsClockwiseIcon size={14} />
              刷新
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSheetNode(null)}
              disabled={savingRules}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={sheetLoading || savingRules || !sheetState}
              onClick={() => void handleSaveRoutingRules()}
            >
              {savingRules ? "保存并同步…" : "保存并应用规则"}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* ==================== Dialog: Rename Node ==================== */}
      <Dialog open={Boolean(renameNode)} onOpenChange={(o) => !o && setRenameNode(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>重命名节点</DialogTitle>
            <DialogDescription>
              修改 Headscale 中的节点展示名称（givenName），不会中断现有连接。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRenameSubmit}>
            <DialogBody className="space-y-1.5">
              <Label htmlFor="mesh-rename-input">新名称</Label>
              <Input
                id="mesh-rename-input"
                value={renameInput}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRenameInput(e.target.value)}
                placeholder="例如：nas-gateway"
              />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameNode(null)}>
                取消
              </Button>
              <Button type="submit" disabled={renaming}>
                {renaming ? "保存中…" : "确认重命名"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Create Pre-Auth Key ==================== */}
      <Dialog open={createKeyOpen} onOpenChange={setCreateKeyOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>
              {createdKey ? "预授权密钥已生成（仅显示一次）" : "创建 Headscale 预授权密钥"}
            </DialogTitle>
            <DialogDescription>
              {createdKey
                ? "关闭弹窗后将无法再次查看明文密钥，请立即复制保存或执行下方接入命令。"
                : "生成用于新设备自动加入 Mesh 网络的预授权密钥。"}
            </DialogDescription>
          </DialogHeader>

          {!createdKey ? (
            <form onSubmit={handleCreateKey}>
              <DialogBody className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label>所属用户 *</Label>
                    {users.length > 0 ? (
                      <Select value={keyUser} onValueChange={(v) => setKeyUser(String(v || ""))}>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="选择用户" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            {users.map((u) => (
                              <SelectItem key={u.id || u.name} value={u.name}>
                                <SelectItemText>
                                  {u.name}
                                  {u.displayName && u.displayName !== u.name
                                    ? ` (${u.displayName})`
                                    : ""}
                                </SelectItemText>
                              </SelectItem>
                            ))}
                          </SelectList>
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={keyUser}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setKeyUser(e.target.value)
                        }
                        placeholder="homelab"
                      />
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="pak-hours">有效期（小时）</Label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        id="pak-hours"
                        type="number"
                        min="1"
                        className="font-mono tabular-nums"
                        value={keyExpireHours}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setKeyExpireHours(e.target.value)
                        }
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setKeyExpireHours("24")}
                      >
                        1天
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setKeyExpireHours("168")}
                      >
                        7天
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setKeyExpireHours("720")}
                      >
                        30天
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="pak-tags">ACL 标签（可选，逗号分隔）</Label>
                  <Input
                    id="pak-tags"
                    className="font-mono text-xs"
                    value={keyTagsText}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setKeyTagsText(e.target.value)
                    }
                    placeholder="tag:server, tag:lan-gateway"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-6 pt-1">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                    <Switch
                      size="sm"
                      checked={keyReusable}
                      onCheckedChange={(checked: boolean) => setKeyReusable(checked)}
                    />
                    <span>可复用（允许多台设备使用同一密钥）</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                    <Switch
                      size="sm"
                      checked={keyEphemeral}
                      onCheckedChange={(checked: boolean) => setKeyEphemeral(checked)}
                    />
                    <span>临时节点（Ephemeral，离线自动清理）</span>
                  </label>
                </div>
              </DialogBody>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setCreateKeyOpen(false)}>
                  取消
                </Button>
                <Button type="submit" disabled={creatingKey}>
                  {creatingKey ? "生成中…" : "生成密钥"}
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <>
              <DialogBody className="space-y-4">
                <Alert variant="warning">
                  <WarningCircleIcon />
                  <AlertTitle>请立即保存此明文密钥</AlertTitle>
                  <AlertDescription>
                    服务端不会在列表中再次返回明文密钥；如需重新接入请新建或提前保管。
                  </AlertDescription>
                </Alert>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label>明文 Pre-Auth Key</Label>
                    <CopyButton
                      value={createdKey.preAuthKey.key}
                      variant="outline"
                      size="xs"
                      onCopy={() => pushToast("已复制明文预授权密钥", "success")}
                    >
                      复制密钥
                    </CopyButton>
                  </div>
                  <div className="break-all rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
                    {createdKey.preAuthKey.key}
                  </div>
                </div>

                <Separator />

                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label>快速接入命令（tailscale up）</Label>
                    <CopyButton
                      value={createdKey.commands[cmdPlatform]}
                      variant="outline"
                      size="xs"
                      onCopy={() => pushToast("已复制接入命令", "success")}
                    >
                      复制命令
                    </CopyButton>
                  </div>
                  <SegmentedControl
                    size="sm"
                    value={cmdPlatform}
                    onValueChange={(v) => {
                      if (v) setCmdPlatform(v as typeof cmdPlatform);
                    }}
                  >
                    <SegmentedControlItem value="linux">Linux</SegmentedControlItem>
                    <SegmentedControlItem value="macos">macOS</SegmentedControlItem>
                    <SegmentedControlItem value="windows">Windows</SegmentedControlItem>
                    <SegmentedControlItem value="docker">Docker</SegmentedControlItem>
                    <SegmentedControlItem value="subnetRouter">子网路由</SegmentedControlItem>
                    <SegmentedControlItem value="exitNode">出口节点</SegmentedControlItem>
                  </SegmentedControl>
                  <pre className="overflow-x-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground">
                    {createdKey.commands[cmdPlatform]}
                  </pre>
                </div>
              </DialogBody>
              <DialogFooter>
                <Button onClick={() => setCreateKeyOpen(false)}>我已保存，关闭</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* ==================== Confirm Dialogs ==================== */}
      <ConfirmDialog
        open={Boolean(deleteNodeTarget)}
        onOpenChange={(o) => !o && setDeleteNodeTarget(null)}
        title="移除 Mesh 节点"
        description={`确定从 Headscale 网络中移除节点「${deleteNodeTarget?.givenName || deleteNodeTarget?.name || ""}」吗？该设备将断开组网连接并需重新认证才能加入。`}
        confirmLabel="确认移除"
        destructive
        busy={deletingNode}
        onConfirm={handleDeleteNode}
      />

      <ConfirmDialog
        open={Boolean(expireKeyTarget)}
        onOpenChange={(o) => !o && setExpireKeyTarget(null)}
        title="吊销预授权密钥"
        description={`确定立即吊销用户「${expireKeyTarget?.user || ""}」的密钥 #${expireKeyTarget?.id || ""} 吗？已使用该密钥加入的设备不受影响，但新设备将无法继续使用它。`}
        confirmLabel="确认吊销"
        destructive
        busy={expiringKey}
        onConfirm={handleExpireKey}
      />
    </PageFrame>
  );
}
