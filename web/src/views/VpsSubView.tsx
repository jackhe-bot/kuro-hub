import React, { useCallback, useEffect, useMemo, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtBytes, fmtDate, fmtLatency, fmtRelative } from "@/lib/format";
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
  Badge,
  Button,
  Checkbox,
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
  Progress,
  ScrollArea,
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
  ArrowsClockwiseIcon,
  ChartBarIcon,
  CheckCircleIcon,
  CodeIcon,
  CopySimpleIcon,
  DevicesIcon,
  DownloadSimpleIcon,
  FileCodeIcon,
  FunnelIcon,
  GaugeIcon,
  HardDrivesIcon,
  KeyIcon,
  LinkSimpleIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  PulseIcon,
  SlidersHorizontalIcon,
  StackIcon,
  StarIcon,
  TrashIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";

// ==================== Types ====================

interface VpsNode {
  id: string;
  name: string;
  region: string;
  provider: string;
  domain: string;
  publicIp: string;
  tailscaleIp: string;
  sshHost: string;
  sshPort: number;
  sshUser: string;
  monthlyQuotaGb: number;
  quotaVerified: boolean;
  warnThresholdPct: number;
  resetDay: number;
  uploadBytes: number;
  downloadBytes: number;
  monthlyCost: string;
  renewalDate: string;
  protocol: string;
  port: number;
  network: string;
  tls: boolean;
  udp: boolean;
  flow: string;
  sni: string;
  fingerprint: string;
  realityPublicKey: string;
  realityShortId: string;
  wsPath: string;
  wsHost: string;
  credentialMode: "node_static" | "per_subscription" | string;
  hasStaticCredential: boolean;
  staticCredentialMasked: string;
  adapterType: string;
  adapterEndpoint: string;
  adapterInboundId: number;
  hasAdapterSecret: boolean;
  enabled: boolean;
  autoCircuitBreak: boolean;
  status: "online" | "offline" | "unknown" | string;
  latencyMs: number;
  lastProbedAt: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

interface VpsSummary {
  total: number;
  online: number;
  enabled: number;
  usedBytes: number;
  quotaBytes: number;
  avgLatencyMs: number;
}

interface SubscriptionItem {
  id: string;
  name: string;
  email: string;
  token: string;
  uuid: string;
  status: "active" | "exhausted" | "paused" | "expired" | string;
  quotaBytes: number;
  uploadBytes: number;
  downloadBytes: number;
  expireAt: string | null;
  nodeIds: string[];
  ruleTemplate: string;
  maxDevices: number;
  activeDeviceCount: number;
  pullCount: number;
  lastPullAt: string | null;
  revokedAt: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

interface SubSummary {
  total: number;
  active: number;
  exhausted: number;
  paused: number;
  expired: number;
  usedBytes: number;
  quotaBytes: number;
}

interface SubscriptionDevice {
  id: string;
  subscriptionId: string;
  deviceFingerprint: string;
  deviceName: string;
  clientApp: string;
  ip: string;
  userAgent: string;
  firstSeenAt: string;
  lastSeenAt: string;
  pullCount: number;
  revoked: boolean;
  active: boolean;
}

interface RemoteRuleSource {
  name: string;
  url: string;
  action: "DIRECT" | "PROXY" | "REJECT";
  behavior: "classical" | "domain" | "ipcidr";
  format: "text" | "yaml";
  ruleCount?: number;
  checkedAt?: string;
}

interface ManualRuleRow {
  type: string;
  content: string;
  policy: string;
  position: "prepend" | "append";
  options: string[];
}

interface RuleGroup {
  id: string;
  name: string;
  description: string;
  kind: "direct" | "remote" | "manual";
  directDomains: string[];
  directCidrs: string[];
  remoteSources: RemoteRuleSource[];
  manualRules: ManualRuleRow[];
  templateCount: number;
  createdAt?: string;
  updatedAt?: string;
}

interface RuleTemplate {
  id: string;
  name: string;
  description: string;
  baseTemplate: "standard" | "minimal";
  builtin?: boolean;
  directDomains: string[];
  directCidrs: string[];
  groupIds?: string[];
  groups?: Array<{ id: string; name: string; kind: string }>;
  remoteSources?: RemoteRuleSource[];
  manualRules?: ManualRuleRow[];
  inUseCount: number;
  createdAt?: string;
  updatedAt?: string;
}

interface ParsedImportNode {
  name?: string;
  protocol?: string;
  domain?: string;
  port?: number;
  network?: string;
  tls?: boolean;
  udp?: boolean;
  flow?: string;
  sni?: string;
  fingerprint?: string;
  realityPublicKey?: string;
  realityShortId?: string;
  wsPath?: string;
  wsHost?: string;
  credentialMode?: string;
  staticCredential?: string;
}

interface NodeFormState {
  name: string;
  region: string;
  provider: string;
  domain: string;
  publicIp: string;
  tailscaleIp: string;
  monthlyQuotaGb: string;
  warnThresholdPct: string;
  resetDay: string;
  monthlyCost: string;
  renewalDate: string;
  protocol: string;
  port: string;
  network: string;
  tls: boolean;
  udp: boolean;
  flow: string;
  sni: string;
  fingerprint: string;
  realityPublicKey: string;
  realityShortId: string;
  wsPath: string;
  wsHost: string;
  credentialMode: "node_static" | "per_subscription";
  staticCredential: string;
  enabled: boolean;
  autoCircuitBreak: boolean;
  notes: string;
}

interface SubFormState {
  name: string;
  email: string;
  status: string;
  quotaGb: string;
  maxDevices: string;
  expireAt: string;
  ruleTemplate: string;
  nodeIds: string[];
  notes: string;
}

const EMPTY_NODE_FORM: NodeFormState = {
  name: "",
  region: "",
  provider: "",
  domain: "",
  publicIp: "",
  tailscaleIp: "",
  monthlyQuotaGb: "1000",
  warnThresholdPct: "80",
  resetDay: "1",
  monthlyCost: "",
  renewalDate: "",
  protocol: "vless",
  port: "443",
  network: "tcp",
  tls: true,
  udp: true,
  flow: "",
  sni: "",
  fingerprint: "chrome",
  realityPublicKey: "",
  realityShortId: "",
  wsPath: "",
  wsHost: "",
  credentialMode: "node_static",
  staticCredential: "",
  enabled: true,
  autoCircuitBreak: true,
  notes: "",
};

const MANUAL_RULE_TYPES = [
  "DOMAIN-SUFFIX",
  "DOMAIN",
  "DOMAIN-KEYWORD",
  "DOMAIN-WILDCARD",
  "IP-CIDR",
  "IP-CIDR6",
  "GEOIP",
  "GEOSITE",
  "DST-PORT",
  "PROCESS-NAME",
  "RULE-SET",
  "MATCH",
];

const MANUAL_RULE_POLICIES = ["DIRECT", "PROXY", "AUTO", "REJECT", "REJECT-DROP", "PASS"];

const NO_RESOLVE_TYPES = new Set(["IP-CIDR", "IP-CIDR6", "IP-SUFFIX", "IP-ASN", "GEOIP", "RULE-SET"]);

function splitLines(text: string): string[] {
  return text
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function getTrafficPct(usedBytes: number, quotaBytes: number): number {
  if (!quotaBytes || quotaBytes <= 0) return 0;
  return Math.min(100, Math.round((usedBytes / quotaBytes) * 1000) / 10);
}

function getTrafficTone(pct: number, warnPct = 80): "default" | "warning" | "destructive" {
  if (pct >= 95) return "destructive";
  if (pct >= warnPct) return "warning";
  return "default";
}

function subStatusMeta(status: string): {
  status: "success" | "warning" | "destructive" | "secondary";
  label: string;
} {
  switch (status) {
    case "active":
      return { status: "success", label: "活跃" };
    case "exhausted":
      return { status: "destructive", label: "已超限" };
    case "paused":
      return { status: "warning", label: "已暂停" };
    case "expired":
      return { status: "secondary", label: "已过期" };
    default:
      return { status: "secondary", label: status || "未知" };
  }
}

function nodeStatusMeta(node: VpsNode): {
  status: "success" | "destructive" | "secondary";
  label: string;
} {
  if (!node.enabled) return { status: "secondary", label: "已停用" };
  if (node.status === "online") return { status: "success", label: "在线" };
  if (node.status === "offline") return { status: "destructive", label: "离线" };
  return { status: "secondary", label: "未探测" };
}

function groupKindMeta(kind: string): {
  variant: "info" | "success" | "warning" | "secondary";
  label: string;
} {
  if (kind === "direct") return { variant: "success", label: "直连规则" };
  if (kind === "remote") return { variant: "info", label: "GitHub 远程源" };
  if (kind === "manual") return { variant: "warning", label: "手动 Mihomo 规则" };
  return { variant: "secondary", label: kind };
}

function toLocalDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function VpsSubView() {
  const { auth, pushToast } = useApp();

  const [activeTab, setActiveTab] = useState<"vps" | "subs" | "rules">("vps");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Core data
  const [nodes, setNodes] = useState<VpsNode[]>([]);
  const [nodeSummary, setNodeSummary] = useState<VpsSummary>({
    total: 0,
    online: 0,
    enabled: 0,
    usedBytes: 0,
    quotaBytes: 0,
    avgLatencyMs: 0,
  });
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [subSummary, setSubSummary] = useState<SubSummary>({
    total: 0,
    active: 0,
    exhausted: 0,
    paused: 0,
    expired: 0,
    usedBytes: 0,
    quotaBytes: 0,
  });
  const [ruleGroups, setRuleGroups] = useState<RuleGroup[]>([]);
  const [ruleTemplates, setRuleTemplates] = useState<RuleTemplate[]>([]);
  const [defaultTemplateId, setDefaultTemplateId] = useState<string>("standard");

  // Filters
  const [nodeSearch, setNodeSearch] = useState("");
  const [nodeFilter, setNodeFilter] = useState<"all" | "online" | "offline" | "disabled">("all");
  const [subSearch, setSubSearch] = useState("");
  const [subFilter, setSubFilter] = useState<"all" | "active" | "exhausted" | "paused" | "expired">("all");
  const [groupKindFilter, setGroupKindFilter] = useState<"all" | "direct" | "remote" | "manual">("all");

  // Busy states
  const [probingAll, setProbingAll] = useState(false);
  const [probingNodeId, setProbingNodeId] = useState<string | null>(null);
  const [settingDefaultTplId, setSettingDefaultTplId] = useState<string | null>(null);

  // Node Add/Edit Dialog
  const [nodeDialogOpen, setNodeDialogOpen] = useState(false);
  const [editingNode, setEditingNode] = useState<VpsNode | null>(null);
  const [nodeForm, setNodeForm] = useState<NodeFormState>(EMPTY_NODE_FORM);
  const [savingNode, setSavingNode] = useState(false);

  // Share-Link Import Dialog
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [importRaw, setImportRaw] = useState("");
  const [parsingImport, setParsingImport] = useState(false);
  const [parsedImport, setParsedImport] = useState<ParsedImportNode | null>(null);
  const [importError, setImportError] = useState("");

  // Node Traffic Dialog
  const [trafficNode, setTrafficNode] = useState<VpsNode | null>(null);
  const [trafficMode, setTrafficMode] = useState<"add" | "set" | "reset">("add");
  const [trafficUnit, setTrafficUnit] = useState<"GB" | "MB" | "B">("GB");
  const [trafficUpload, setTrafficUpload] = useState("0");
  const [trafficDownload, setTrafficDownload] = useState("0");
  const [savingTraffic, setSavingTraffic] = useState(false);

  // Node Delete Confirm
  const [deleteNodeTarget, setDeleteNodeTarget] = useState<VpsNode | null>(null);
  const [deletingNode, setDeletingNode] = useState(false);

  // Subscription Add/Edit Dialog
  const [subDialogOpen, setSubDialogOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<SubscriptionItem | null>(null);
  const [subForm, setSubForm] = useState<SubFormState>({
    name: "",
    email: "",
    status: "active",
    quotaGb: "500",
    maxDevices: "0",
    expireAt: "",
    ruleTemplate: "standard",
    nodeIds: [],
    notes: "",
  });
  const [savingSub, setSavingSub] = useState(false);

  // Subscription YAML Preview Dialog
  const [yamlSub, setYamlSub] = useState<SubscriptionItem | null>(null);
  const [yamlLoading, setYamlLoading] = useState(false);
  const [yamlData, setYamlData] = useState<{
    yaml: string;
    headers?: Record<string, string>;
    blocked?: boolean;
    reason?: string;
  } | null>(null);

  // Subscription Devices Dialog
  const [devicesSub, setDevicesSub] = useState<SubscriptionItem | null>(null);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesList, setDevicesList] = useState<SubscriptionDevice[]>([]);
  const [devicesMeta, setDevicesMeta] = useState<{
    activeCount: number;
    maxDevices: number;
    deviceWindowHours: number;
  }>({ activeCount: 0, maxDevices: 0, deviceWindowHours: 24 });
  const [clearingDevices, setClearingDevices] = useState(false);

  // Subscription Consume Dialog
  const [consumeSub, setConsumeSub] = useState<SubscriptionItem | null>(null);
  const [consumeUpMb, setConsumeUpMb] = useState("0");
  const [consumeDownMb, setConsumeDownMb] = useState("1024");
  const [savingConsume, setSavingConsume] = useState(false);

  // Subscription Confirm actions (reset / rotate / delete)
  const [subConfirm, setSubConfirm] = useState<{
    type: "reset" | "rotate" | "delete";
    sub: SubscriptionItem;
  } | null>(null);
  const [subConfirmBusy, setSubConfirmBusy] = useState(false);

  // Rule Group Dialog
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<RuleGroup | null>(null);
  const [groupName, setGroupName] = useState("");
  const [groupDesc, setGroupDesc] = useState("");
  const [groupKind, setGroupKind] = useState<"direct" | "remote" | "manual">("direct");
  const [groupDomainsText, setGroupDomainsText] = useState("");
  const [groupCidrsText, setGroupCidrsText] = useState("");
  const [groupRemoteSources, setGroupRemoteSources] = useState<RemoteRuleSource[]>([]);
  const [groupManualRules, setGroupManualRules] = useState<ManualRuleRow[]>([]);
  const [savingGroup, setSavingGroup] = useState(false);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<RuleGroup | null>(null);
  const [deletingGroup, setDeletingGroup] = useState(false);

  // Rule Template Dialog
  const [tplDialogOpen, setTplDialogOpen] = useState(false);
  const [editingTpl, setEditingTpl] = useState<RuleTemplate | null>(null);
  const [tplName, setTplName] = useState("");
  const [tplDesc, setTplDesc] = useState("");
  const [tplBase, setTplBase] = useState<"standard" | "minimal">("standard");
  const [tplGroupIds, setTplGroupIds] = useState<string[]>([]);
  const [tplDomainsText, setTplDomainsText] = useState("");
  const [tplCidrsText, setTplCidrsText] = useState("");
  const [savingTpl, setSavingTpl] = useState(false);
  const [deleteTplTarget, setDeleteTplTarget] = useState<RuleTemplate | null>(null);
  const [deletingTpl, setDeletingTpl] = useState(false);

  const baseOrigin = useMemo(() => {
    const configured = auth?.app?.baseUrl?.trim();
    if (configured) return configured.replace(/\/+$/, "");
    return window.location.origin.replace(/\/+$/, "");
  }, [auth?.app?.baseUrl]);

  const loadAll = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const [nodesRes, subsRes, groupsRes, tplsRes] = await Promise.all([
          apiGet<{ nodes: VpsNode[]; summary: VpsSummary }>("/api/vps/nodes"),
          apiGet<{ subscriptions: SubscriptionItem[]; summary: SubSummary }>("/api/subscriptions"),
          apiGet<{ groups: RuleGroup[] }>("/api/rule-groups"),
          apiGet<{ templates: RuleTemplate[]; defaultTemplateId: string }>("/api/rule-templates"),
        ]);
        setNodes(Array.isArray(nodesRes?.nodes) ? nodesRes.nodes : []);
        if (nodesRes?.summary) setNodeSummary(nodesRes.summary);
        setSubscriptions(Array.isArray(subsRes?.subscriptions) ? subsRes.subscriptions : []);
        if (subsRes?.summary) setSubSummary(subsRes.summary);
        setRuleGroups(Array.isArray(groupsRes?.groups) ? groupsRes.groups : []);
        setRuleTemplates(Array.isArray(tplsRes?.templates) ? tplsRes.templates : []);
        setDefaultTemplateId(tplsRes?.defaultTemplateId || "standard");
      } catch (err: any) {
        pushToast(err?.message || "加载 VPS 与订阅数据失败", "error");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pushToast]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  // Filtered lists
  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return nodes.filter((n) => {
      if (nodeFilter === "online" && (!n.enabled || n.status !== "online")) return false;
      if (nodeFilter === "offline" && (!n.enabled || n.status !== "offline")) return false;
      if (nodeFilter === "disabled" && n.enabled) return false;
      if (!q) return true;
      return [n.name, n.region, n.provider, n.domain, n.publicIp, n.tailscaleIp, n.protocol, n.notes]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [nodes, nodeSearch, nodeFilter]);

  const filteredSubs = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return subscriptions.filter((s) => {
      if (subFilter !== "all" && s.status !== subFilter) return false;
      if (!q) return true;
      return [s.name, s.email, s.token, s.notes, s.ruleTemplate]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [subscriptions, subSearch, subFilter]);

  const filteredGroups = useMemo(() => {
    if (groupKindFilter === "all") return ruleGroups;
    return ruleGroups.filter((g) => g.kind === groupKindFilter);
  }, [ruleGroups, groupKindFilter]);

  const templateNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of ruleTemplates) map.set(t.id, t.name);
    return map;
  }, [ruleTemplates]);

  // ==================== VPS Node Actions ====================

  function openAddNode(prefill?: Partial<NodeFormState>) {
    setEditingNode(null);
    setNodeForm({ ...EMPTY_NODE_FORM, ...prefill });
    setNodeDialogOpen(true);
  }

  function openEditNode(node: VpsNode) {
    setEditingNode(node);
    setNodeForm({
      name: node.name || "",
      region: node.region || "",
      provider: node.provider || "",
      domain: node.domain || "",
      publicIp: node.publicIp || "",
      tailscaleIp: node.tailscaleIp || "",
      monthlyQuotaGb: String(node.monthlyQuotaGb ?? 1000),
      warnThresholdPct: String(node.warnThresholdPct ?? 80),
      resetDay: String(node.resetDay ?? 1),
      monthlyCost: node.monthlyCost || "",
      renewalDate: node.renewalDate || "",
      protocol: node.protocol || "vless",
      port: String(node.port ?? 443),
      network: node.network || "tcp",
      tls: node.tls !== false,
      udp: node.udp !== false,
      flow: node.flow || "",
      sni: node.sni || "",
      fingerprint: node.fingerprint || "chrome",
      realityPublicKey: node.realityPublicKey || "",
      realityShortId: node.realityShortId || "",
      wsPath: node.wsPath || "",
      wsHost: node.wsHost || "",
      credentialMode: node.credentialMode === "per_subscription" ? "per_subscription" : "node_static",
      staticCredential: "",
      enabled: node.enabled !== false,
      autoCircuitBreak: node.autoCircuitBreak !== false,
      notes: node.notes || "",
    });
    setNodeDialogOpen(true);
  }

  async function handleSaveNode(e: React.FormEvent) {
    e.preventDefault();
    if (!nodeForm.name.trim()) {
      pushToast("请输入节点名称", "warning");
      return;
    }
    const portNum = Number(nodeForm.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      pushToast("端口须为 1–65535 的整数", "warning");
      return;
    }
    setSavingNode(true);
    try {
      const payload: Record<string, unknown> = {
        name: nodeForm.name.trim(),
        region: nodeForm.region.trim(),
        provider: nodeForm.provider.trim(),
        domain: nodeForm.domain.trim(),
        publicIp: nodeForm.publicIp.trim(),
        tailscaleIp: nodeForm.tailscaleIp.trim(),
        monthlyQuotaGb: Math.max(0, Number(nodeForm.monthlyQuotaGb) || 0),
        warnThresholdPct: Math.min(100, Math.max(1, Number(nodeForm.warnThresholdPct) || 80)),
        resetDay: Math.min(28, Math.max(1, Number(nodeForm.resetDay) || 1)),
        monthlyCost: nodeForm.monthlyCost.trim(),
        renewalDate: nodeForm.renewalDate.trim(),
        protocol: nodeForm.protocol,
        port: portNum,
        network: nodeForm.network,
        tls: nodeForm.tls,
        udp: nodeForm.udp,
        flow: nodeForm.flow.trim(),
        sni: nodeForm.sni.trim(),
        fingerprint: nodeForm.fingerprint.trim() || "chrome",
        realityPublicKey: nodeForm.realityPublicKey.trim(),
        realityShortId: nodeForm.realityShortId.trim(),
        wsPath: nodeForm.wsPath.trim(),
        wsHost: nodeForm.wsHost.trim(),
        credentialMode: nodeForm.credentialMode,
        enabled: nodeForm.enabled,
        autoCircuitBreak: nodeForm.autoCircuitBreak,
        notes: nodeForm.notes.trim(),
      };
      if (nodeForm.staticCredential.trim()) {
        payload.staticCredential = nodeForm.staticCredential.trim();
      }
      if (editingNode) {
        await apiPatch(`/api/vps/nodes/${encodeURIComponent(editingNode.id)}`, payload);
        pushToast(`已更新节点「${nodeForm.name.trim()}」`, "success");
      } else {
        await apiPost("/api/vps/nodes", payload);
        pushToast(`已创建节点「${nodeForm.name.trim()}」`, "success");
      }
      setNodeDialogOpen(false);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "保存节点失败", "error");
    } finally {
      setSavingNode(false);
    }
  }

  async function handleToggleNodeEnabled(node: VpsNode, enabled: boolean) {
    try {
      await apiPatch(`/api/vps/nodes/${encodeURIComponent(node.id)}`, { enabled });
      pushToast(enabled ? `已启用「${node.name}」` : `已停用「${node.name}」`, "success");
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "更新节点状态失败", "error");
    }
  }

  async function handleProbeAll() {
    setProbingAll(true);
    try {
      const res = await apiPost<{ results: Array<{ reachable: boolean }> }>("/api/vps/nodes/probe-all");
      const total = res?.results?.length ?? 0;
      const ok = res?.results?.filter((r) => r.reachable).length ?? 0;
      pushToast(`批量探针完成：${ok}/${total} 个节点可达`, ok === total ? "success" : "warning");
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "批量探针失败", "error");
    } finally {
      setProbingAll(false);
    }
  }

  async function handleProbeNode(node: VpsNode) {
    setProbingNodeId(node.id);
    try {
      const res = await apiPost<{ reachable: boolean; latencyMs: number; error?: string }>(
        `/api/vps/nodes/${encodeURIComponent(node.id)}/probe`
      );
      if (res.reachable) {
        pushToast(`「${node.name}」可达，延迟 ${fmtLatency(res.latencyMs)}`, "success");
      } else {
        pushToast(`「${node.name}」不可达：${res.error || "连接超时"}`, "warning");
      }
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "节点探针失败", "error");
    } finally {
      setProbingNodeId(null);
    }
  }

  async function handleParseImport() {
    if (!importRaw.trim()) {
      setImportError("请粘贴 vless/trojan/hysteria2/vmess 分享链接或 Clash 节点 YAML 片段");
      return;
    }
    setParsingImport(true);
    setImportError("");
    try {
      const res = await apiPost<{ parsed: ParsedImportNode }>("/api/vps/parse-import", {
        raw: importRaw.trim(),
      });
      setParsedImport(res.parsed);
    } catch (err: any) {
      setParsedImport(null);
      setImportError(err?.message || "解析分享链接失败");
    } finally {
      setParsingImport(false);
    }
  }

  async function handleCreateFromImport() {
    if (!parsedImport) return;
    setSavingNode(true);
    try {
      await apiPost("/api/vps/nodes", {
        ...parsedImport,
        name: parsedImport.name || parsedImport.domain || "导入节点",
      });
      pushToast(`已导入节点「${parsedImport.name || parsedImport.domain}」`, "success");
      setImportDialogOpen(false);
      setImportRaw("");
      setParsedImport(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "创建节点失败", "error");
    } finally {
      setSavingNode(false);
    }
  }

  function handleFillNodeFormFromImport() {
    if (!parsedImport) return;
    setImportDialogOpen(false);
    openAddNode({
      name: parsedImport.name || "",
      protocol: parsedImport.protocol || "vless",
      domain: parsedImport.domain || "",
      port: String(parsedImport.port ?? 443),
      network: parsedImport.network || "tcp",
      tls: parsedImport.tls !== false,
      udp: parsedImport.udp !== false,
      flow: parsedImport.flow || "",
      sni: parsedImport.sni || "",
      fingerprint: parsedImport.fingerprint || "chrome",
      realityPublicKey: parsedImport.realityPublicKey || "",
      realityShortId: parsedImport.realityShortId || "",
      wsPath: parsedImport.wsPath || "",
      wsHost: parsedImport.wsHost || "",
      credentialMode:
        parsedImport.credentialMode === "per_subscription" ? "per_subscription" : "node_static",
      staticCredential: parsedImport.staticCredential || "",
    });
  }

  function openTrafficDialog(node: VpsNode) {
    setTrafficNode(node);
    setTrafficMode("add");
    setTrafficUnit("GB");
    setTrafficUpload("0");
    setTrafficDownload("0");
  }

  async function handleSaveTraffic(e: React.FormEvent) {
    e.preventDefault();
    if (!trafficNode) return;
    const multiplier = trafficUnit === "GB" ? 1024 ** 3 : trafficUnit === "MB" ? 1024 ** 2 : 1;
    const uploadBytes = Math.max(0, Math.round((Number(trafficUpload) || 0) * multiplier));
    const downloadBytes = Math.max(0, Math.round((Number(trafficDownload) || 0) * multiplier));
    setSavingTraffic(true);
    try {
      await apiPost(`/api/vps/nodes/${encodeURIComponent(trafficNode.id)}/traffic`, {
        mode: trafficMode,
        uploadBytes,
        downloadBytes,
      });
      pushToast(
        trafficMode === "reset"
          ? `已重置「${trafficNode.name}」流量计数`
          : `已更新「${trafficNode.name}」流量数据`,
        "success"
      );
      setTrafficNode(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "调整流量失败", "error");
    } finally {
      setSavingTraffic(false);
    }
  }

  async function handleDeleteNode() {
    if (!deleteNodeTarget) return;
    setDeletingNode(true);
    try {
      await apiDelete(`/api/vps/nodes/${encodeURIComponent(deleteNodeTarget.id)}`);
      pushToast(`已删除节点「${deleteNodeTarget.name}」`, "success");
      setDeleteNodeTarget(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "删除节点失败", "error");
    } finally {
      setDeletingNode(false);
    }
  }

  // ==================== Subscription Actions ====================

  function openAddSub() {
    setEditingSub(null);
    setSubForm({
      name: "",
      email: "",
      status: "active",
      quotaGb: "500",
      maxDevices: "0",
      expireAt: "",
      ruleTemplate: defaultTemplateId || "standard",
      nodeIds: [],
      notes: "",
    });
    setSubDialogOpen(true);
  }

  function openEditSub(sub: SubscriptionItem) {
    setEditingSub(sub);
    setSubForm({
      name: sub.name || "",
      email: sub.email || "",
      status: sub.status || "active",
      quotaGb: String(Math.round((sub.quotaBytes / 1024 ** 3) * 100) / 100),
      maxDevices: String(sub.maxDevices ?? 0),
      expireAt: toLocalDateInput(sub.expireAt),
      ruleTemplate: sub.ruleTemplate || defaultTemplateId || "standard",
      nodeIds: Array.isArray(sub.nodeIds) ? sub.nodeIds : [],
      notes: sub.notes || "",
    });
    setSubDialogOpen(true);
  }

  async function handleSaveSub(e: React.FormEvent) {
    e.preventDefault();
    if (!subForm.name.trim()) {
      pushToast("请输入订阅名称", "warning");
      return;
    }
    setSavingSub(true);
    try {
      const expireAt = subForm.expireAt.trim()
        ? new Date(`${subForm.expireAt.trim()}T23:59:59`).toISOString()
        : null;
      const payload = {
        name: subForm.name.trim(),
        email: subForm.email.trim(),
        status: subForm.status,
        quotaGb: Math.max(0, Number(subForm.quotaGb) || 0),
        maxDevices: Math.max(0, Math.round(Number(subForm.maxDevices) || 0)),
        expireAt,
        ruleTemplate: subForm.ruleTemplate,
        nodeIds: subForm.nodeIds,
        notes: subForm.notes.trim(),
      };
      if (editingSub) {
        await apiPatch(`/api/subscriptions/${encodeURIComponent(editingSub.id)}`, payload);
        pushToast(`已更新订阅「${payload.name}」`, "success");
      } else {
        await apiPost("/api/subscriptions", payload);
        pushToast(`已创建订阅「${payload.name}」`, "success");
      }
      setSubDialogOpen(false);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "保存订阅失败", "error");
    } finally {
      setSavingSub(false);
    }
  }

  async function handleOpenYamlPreview(sub: SubscriptionItem) {
    setYamlSub(sub);
    setYamlLoading(true);
    setYamlData(null);
    try {
      const res = await apiGet<{
        yaml: string;
        headers?: Record<string, string>;
        blocked?: boolean;
        reason?: string;
      }>(`/api/subscriptions/${encodeURIComponent(sub.id)}/yaml`);
      setYamlData(res);
    } catch (err: any) {
      pushToast(err?.message || "加载 Clash YAML 预览失败", "error");
      setYamlSub(null);
    } finally {
      setYamlLoading(false);
    }
  }

  async function loadSubDevices(sub: SubscriptionItem) {
    setDevicesLoading(true);
    try {
      const res = await apiGet<{
        devices: SubscriptionDevice[];
        activeCount: number;
        maxDevices: number;
        deviceWindowHours: number;
      }>(`/api/subscriptions/${encodeURIComponent(sub.id)}/devices`);
      setDevicesList(Array.isArray(res.devices) ? res.devices : []);
      setDevicesMeta({
        activeCount: Number(res.activeCount || 0),
        maxDevices: Number(res.maxDevices || 0),
        deviceWindowHours: Number(res.deviceWindowHours || 24),
      });
    } catch (err: any) {
      pushToast(err?.message || "加载活跃设备失败", "error");
    } finally {
      setDevicesLoading(false);
    }
  }

  function handleOpenDevices(sub: SubscriptionItem) {
    setDevicesSub(sub);
    void loadSubDevices(sub);
  }

  async function handleRemoveDevice(deviceId: string) {
    if (!devicesSub) return;
    try {
      await apiDelete(
        `/api/subscriptions/${encodeURIComponent(devicesSub.id)}/devices/${encodeURIComponent(deviceId)}`
      );
      pushToast("已移除该设备记录", "success");
      await loadSubDevices(devicesSub);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "移除设备失败", "error");
    }
  }

  async function handleClearDevices() {
    if (!devicesSub) return;
    setClearingDevices(true);
    try {
      await apiPost(`/api/subscriptions/${encodeURIComponent(devicesSub.id)}/devices/clear`);
      pushToast("已清空该订阅的全部设备记录", "success");
      await loadSubDevices(devicesSub);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "清空设备失败", "error");
    } finally {
      setClearingDevices(false);
    }
  }

  async function handleConsumeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!consumeSub) return;
    setSavingConsume(true);
    try {
      const res = await apiPost<{ newlyExhausted?: boolean }>(
        `/api/subscriptions/${encodeURIComponent(consumeSub.id)}/consume`,
        {
          uploadMb: Math.max(0, Number(consumeUpMb) || 0),
          downloadMb: Math.max(0, Number(consumeDownMb) || 0),
        }
      );
      pushToast(
        res?.newlyExhausted
          ? `已记账，订阅「${consumeSub.name}」达到配额上限并已自动熔断`
          : `已为「${consumeSub.name}」记入流量消耗`,
        res?.newlyExhausted ? "warning" : "success"
      );
      setConsumeSub(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "流量记账失败", "error");
    } finally {
      setSavingConsume(false);
    }
  }

  async function handleSubConfirmAction() {
    if (!subConfirm) return;
    setSubConfirmBusy(true);
    const { type, sub } = subConfirm;
    try {
      if (type === "reset") {
        await apiPost(`/api/subscriptions/${encodeURIComponent(sub.id)}/reset`);
        pushToast(`已重置「${sub.name}」的周期流量并恢复活跃`, "success");
      } else if (type === "rotate") {
        await apiPost(`/api/subscriptions/${encodeURIComponent(sub.id)}/rotate-token`);
        pushToast(`已轮换「${sub.name}」的订阅 Token，旧链接已失效`, "success");
      } else if (type === "delete") {
        await apiDelete(`/api/subscriptions/${encodeURIComponent(sub.id)}`);
        pushToast(`已删除订阅「${sub.name}」`, "success");
      }
      setSubConfirm(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "操作失败", "error");
    } finally {
      setSubConfirmBusy(false);
    }
  }

  // ==================== Rule Groups & Templates Actions ====================

  function openAddGroup() {
    setEditingGroup(null);
    setGroupName("");
    setGroupDesc("");
    setGroupKind("direct");
    setGroupDomainsText("");
    setGroupCidrsText("");
    setGroupRemoteSources([
      { name: "GitHub 规则集", url: "", action: "DIRECT", behavior: "classical", format: "text" },
    ]);
    setGroupManualRules([
      { type: "DOMAIN-SUFFIX", content: "", policy: "DIRECT", position: "prepend", options: [] },
    ]);
    setGroupDialogOpen(true);
  }

  function openEditGroup(group: RuleGroup) {
    setEditingGroup(group);
    setGroupName(group.name || "");
    setGroupDesc(group.description || "");
    setGroupKind(group.kind || "direct");
    setGroupDomainsText((group.directDomains || []).join("\n"));
    setGroupCidrsText((group.directCidrs || []).join("\n"));
    setGroupRemoteSources(
      group.remoteSources?.length
        ? group.remoteSources.map((s) => ({
            name: s.name || "",
            url: s.url || "",
            action: s.action || "DIRECT",
            behavior: s.behavior || "classical",
            format: s.format || "text",
          }))
        : [{ name: "GitHub 规则集", url: "", action: "DIRECT", behavior: "classical", format: "text" }]
    );
    setGroupManualRules(
      group.manualRules?.length
        ? group.manualRules.map((r) => ({
            type: r.type || "DOMAIN-SUFFIX",
            content: r.content || "",
            policy: r.policy || "DIRECT",
            position: r.position === "append" ? "append" : "prepend",
            options: Array.isArray(r.options) ? r.options : [],
          }))
        : [{ type: "DOMAIN-SUFFIX", content: "", policy: "DIRECT", position: "prepend", options: [] }]
    );
    setGroupDialogOpen(true);
  }

  async function handleSaveGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!groupName.trim()) {
      pushToast("请输入规则分组名称", "warning");
      return;
    }
    setSavingGroup(true);
    try {
      const payload: Record<string, unknown> = {
        name: groupName.trim(),
        description: groupDesc.trim(),
        kind: groupKind,
      };
      if (groupKind === "direct") {
        payload.directDomains = splitLines(groupDomainsText);
        payload.directCidrs = splitLines(groupCidrsText);
      } else if (groupKind === "remote") {
        payload.remoteSources = groupRemoteSources
          .filter((s) => s.url.trim())
          .map((s) => ({
            name: s.name.trim() || "GitHub 规则",
            url: s.url.trim(),
            action: s.action,
            behavior: s.behavior,
            format: s.format,
          }));
      } else if (groupKind === "manual") {
        payload.manualRules = groupManualRules
          .filter((r) => r.type === "MATCH" || r.content.trim())
          .map((r) => ({
            type: r.type,
            content: r.type === "MATCH" ? "" : r.content.trim(),
            policy: r.policy,
            position: r.type === "MATCH" ? "append" : r.position,
            options: NO_RESOLVE_TYPES.has(r.type) ? r.options : [],
          }));
      }

      if (editingGroup) {
        await apiPatch(`/api/rule-groups/${encodeURIComponent(editingGroup.id)}`, payload);
        pushToast(`已更新规则分组「${groupName.trim()}」`, "success");
      } else {
        await apiPost("/api/rule-groups", payload);
        pushToast(`已创建规则分组「${groupName.trim()}」`, "success");
      }
      setGroupDialogOpen(false);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "保存规则分组失败", "error");
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleDeleteGroup() {
    if (!deleteGroupTarget) return;
    setDeletingGroup(true);
    try {
      await apiDelete(`/api/rule-groups/${encodeURIComponent(deleteGroupTarget.id)}`);
      pushToast(`已删除规则分组「${deleteGroupTarget.name}」`, "success");
      setDeleteGroupTarget(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "删除规则分组失败", "error");
    } finally {
      setDeletingGroup(false);
    }
  }

  function openAddTemplate(copyFrom?: RuleTemplate) {
    setEditingTpl(null);
    setTplName(copyFrom ? `${copyFrom.name}（副本）` : "");
    setTplDesc(copyFrom?.description || "");
    setTplBase(copyFrom?.baseTemplate === "minimal" ? "minimal" : "standard");
    setTplGroupIds(Array.isArray(copyFrom?.groupIds) ? [...copyFrom.groupIds] : []);
    setTplDomainsText(
      copyFrom && !copyFrom.builtin ? (copyFrom.directDomains || []).join("\n") : ""
    );
    setTplCidrsText(copyFrom && !copyFrom.builtin ? (copyFrom.directCidrs || []).join("\n") : "");
    setTplDialogOpen(true);
  }

  function openEditTemplate(tpl: RuleTemplate) {
    setEditingTpl(tpl);
    setTplName(tpl.name || "");
    setTplDesc(tpl.description || "");
    setTplBase(tpl.baseTemplate === "minimal" ? "minimal" : "standard");
    setTplGroupIds(Array.isArray(tpl.groupIds) ? [...tpl.groupIds] : []);
    // Note: template directDomains returned by listRuleTemplates merges group domains;
    // subtract selected group directDomains so editing doesn't duplicate them.
    const groupDomainSet = new Set(
      ruleGroups
        .filter((g) => (tpl.groupIds || []).includes(g.id))
        .flatMap((g) => g.directDomains || [])
    );
    const groupCidrSet = new Set(
      ruleGroups
        .filter((g) => (tpl.groupIds || []).includes(g.id))
        .flatMap((g) => g.directCidrs || [])
    );
    setTplDomainsText((tpl.directDomains || []).filter((d) => !groupDomainSet.has(d)).join("\n"));
    setTplCidrsText((tpl.directCidrs || []).filter((c) => !groupCidrSet.has(c)).join("\n"));
    setTplDialogOpen(true);
  }

  async function handleSaveTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!tplName.trim()) {
      pushToast("请输入模板名称", "warning");
      return;
    }
    setSavingTpl(true);
    try {
      const payload = {
        name: tplName.trim(),
        description: tplDesc.trim(),
        baseTemplate: tplBase,
        groupIds: tplGroupIds,
        directDomains: splitLines(tplDomainsText),
        directCidrs: splitLines(tplCidrsText),
      };
      if (editingTpl) {
        await apiPatch(`/api/rule-templates/${encodeURIComponent(editingTpl.id)}`, payload);
        pushToast(`已更新模板「${payload.name}」`, "success");
      } else {
        await apiPost("/api/rule-templates", payload);
        pushToast(`已创建模板「${payload.name}」`, "success");
      }
      setTplDialogOpen(false);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "保存规则模板失败", "error");
    } finally {
      setSavingTpl(false);
    }
  }

  async function handleSetDefaultTemplate(tpl: RuleTemplate) {
    setSettingDefaultTplId(tpl.id);
    try {
      await apiPatch("/api/settings", { defaultRuleTemplate: tpl.id });
      setDefaultTemplateId(tpl.id);
      pushToast(`已将「${tpl.name}」设为新建订阅的默认模板`, "success");
    } catch (err: any) {
      pushToast(err?.message || "设置默认模板失败", "error");
    } finally {
      setSettingDefaultTplId(null);
    }
  }

  async function handleDeleteTemplate() {
    if (!deleteTplTarget) return;
    setDeletingTpl(true);
    try {
      await apiDelete(`/api/rule-templates/${encodeURIComponent(deleteTplTarget.id)}`);
      pushToast(`已删除模板「${deleteTplTarget.name}」`, "success");
      setDeleteTplTarget(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "删除模板失败", "error");
    } finally {
      setDeletingTpl(false);
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="VPS 与订阅管理"
        description="统一管理代理节点探针与配额、Clash 订阅分发与设备并发限制，以及可复用分流规则模板。"
        badge={
          <StatusPill
            status={nodeSummary.online > 0 ? "success" : "secondary"}
            label={`${nodeSummary.online}/${nodeSummary.total} 节点在线`}
          />
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void loadAll(true)} disabled={refreshing}>
              <ArrowsClockwiseIcon size={15} className={refreshing ? "animate-spin" : undefined} />
              刷新
            </Button>
            {activeTab === "vps" && (
              <Button size="sm" onClick={() => openAddNode()}>
                <PlusIcon size={15} />
                新增节点
              </Button>
            )}
            {activeTab === "subs" && (
              <Button size="sm" onClick={openAddSub}>
                <PlusIcon size={15} />
                新建订阅
              </Button>
            )}
            {activeTab === "rules" && (
              <Button size="sm" onClick={() => openAddTemplate()}>
                <PlusIcon size={15} />
                新建模板
              </Button>
            )}
          </>
        }
      />

      {loading ? (
        <LoadingGrid count={4} />
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={(val) => {
            if (val === "vps" || val === "subs" || val === "rules") setActiveTab(val);
          }}
        >
          <TabsList>
            <TabsTrigger value="vps" className="gap-1.5">
              <HardDrivesIcon size={15} />
              <span>VPS 节点</span>
              <Badge variant="secondary" className="font-mono tabular-nums">
                {nodes.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="subs" className="gap-1.5">
              <LinkSimpleIcon size={15} />
              <span>订阅管理</span>
              <Badge variant="secondary" className="font-mono tabular-nums">
                {subscriptions.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="rules" className="gap-1.5">
              <StackIcon size={15} />
              <span>Clash 规则与模板</span>
              <Badge variant="secondary" className="font-mono tabular-nums">
                {ruleTemplates.length}
              </Badge>
            </TabsTrigger>
          </TabsList>

          {/* ==================== Tab 1: VPS 节点 ==================== */}
          <TabsContent value="vps" className="mt-4 space-y-4">
            <KpiStrip columns={4}>
              <KpiCard
                label="VPS 节点总数"
                value={nodeSummary.total}
                hint={`已启用 ${nodeSummary.enabled} 个`}
                icon={<HardDrivesIcon size={16} />}
              />
              <KpiCard
                label="在线节点"
                value={nodeSummary.online}
                hint={
                  nodeSummary.enabled > nodeSummary.online
                    ? `${nodeSummary.enabled - nodeSummary.online} 个异常或未探测`
                    : "全部启用节点可达"
                }
                tone={nodeSummary.online > 0 ? "success" : "warning"}
                icon={<CheckCircleIcon size={16} />}
              />
              <KpiCard
                label="平均 TCP 延迟"
                value={nodeSummary.avgLatencyMs > 0 ? fmtLatency(nodeSummary.avgLatencyMs) : "—"}
                hint="基于最近一次探针结果"
                tone="info"
                icon={<PulseIcon size={16} />}
              />
              <KpiCard
                label="当月累计流量"
                value={fmtBytes(nodeSummary.usedBytes)}
                hint={`总额度 ${fmtBytes(nodeSummary.quotaBytes)}`}
                icon={<GaugeIcon size={16} />}
              />
            </KpiStrip>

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
                      placeholder="搜索节点名、地区、域名或 IP…"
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
                    <SegmentedControlItem value="disabled">已停用</SegmentedControlItem>
                  </SegmentedControl>
                </>
              }
              right={
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleProbeAll()}
                    disabled={probingAll || nodes.length === 0}
                  >
                    <PulseIcon size={15} className={probingAll ? "animate-pulse" : undefined} />
                    {probingAll ? "探针检测中…" : "批量探针"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setImportRaw("");
                      setParsedImport(null);
                      setImportError("");
                      setImportDialogOpen(true);
                    }}
                  >
                    <DownloadSimpleIcon size={15} />
                    导入分享链接
                  </Button>
                  <Button size="sm" onClick={() => openAddNode()}>
                    <PlusIcon size={15} />
                    新增节点
                  </Button>
                </>
              }
            />

            <SectionCard flush>
              {filteredNodes.length === 0 ? (
                <EmptyBlock
                  icon={<HardDrivesIcon size={24} />}
                  title={nodes.length === 0 ? "尚未配置任何 VPS 节点" : "无匹配节点"}
                  description={
                    nodes.length === 0
                      ? "支持手动创建，或粘贴 vless / trojan / hysteria2 / vmess 链接及 Clash 片段快速导入。"
                      : "尝试调整搜索关键词或状态筛选条件。"
                  }
                  action={
                    nodes.length === 0 ? (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setImportDialogOpen(true)}
                        >
                          <DownloadSimpleIcon size={14} />
                          导入分享链接
                        </Button>
                        <Button size="sm" onClick={() => openAddNode()}>
                          <PlusIcon size={14} />
                          新增节点
                        </Button>
                      </div>
                    ) : undefined
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>节点</TableHead>
                        <TableHead>协议与入口</TableHead>
                        <TableHead>连通状态</TableHead>
                        <TableHead className="min-w-[200px]">月度流量</TableHead>
                        <TableHead>启用</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredNodes.map((node) => {
                        const usedBytes = (node.uploadBytes || 0) + (node.downloadBytes || 0);
                        const quotaBytes = Math.round((node.monthlyQuotaGb || 0) * 1024 ** 3);
                        const pct = getTrafficPct(usedBytes, quotaBytes);
                        const tone = getTrafficTone(pct, node.warnThresholdPct || 80);
                        const st = nodeStatusMeta(node);
                        const endpoint = `${node.domain || node.publicIp || "—"}:${node.port}`;

                        return (
                          <TableRow key={node.id}>
                            <TableCell>
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-1.5 font-medium text-foreground">
                                  <span>{node.name}</span>
                                  {node.region && (
                                    <Badge variant="outline" className="text-[11px]">
                                      {node.region}
                                    </Badge>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                  {node.provider && <span>{node.provider}</span>}
                                  {node.monthlyCost && <span>{node.monthlyCost}</span>}
                                  {node.tailscaleIp && (
                                    <span className="font-mono text-[11px]">
                                      TS: {node.tailscaleIp}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5">
                                  <Badge variant="secondary" className="font-mono uppercase">
                                    {node.protocol}
                                  </Badge>
                                  <Badge variant="outline" className="font-mono text-[11px]">
                                    {node.network}
                                  </Badge>
                                  {node.realityPublicKey && (
                                    <Badge variant="info" className="text-[11px]">
                                      Reality
                                    </Badge>
                                  )}
                                </div>
                                <div className="font-mono text-xs text-muted-foreground">
                                  {endpoint}
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <div className="space-y-1">
                                <div className="flex items-center gap-2">
                                  <StatusPill status={st.status} label={st.label} />
                                  {node.latencyMs > 0 && (
                                    <span className="font-mono text-xs text-foreground tabular-nums">
                                      {fmtLatency(node.latencyMs)}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  {node.lastProbedAt ? `探测 ${fmtRelative(node.lastProbedAt)}` : "尚未探测"}
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                                  <span className="font-medium text-foreground">
                                    {fmtBytes(usedBytes)}
                                  </span>
                                  <span className="text-muted-foreground">
                                    {quotaBytes > 0 ? `${pct}% / ${node.monthlyQuotaGb} GB` : "不限配额"}
                                  </span>
                                </div>
                                <Progress
                                  value={quotaBytes > 0 ? pct : 0}
                                  tone={tone}
                                  thickness="thin"
                                />
                                <div className="text-[11px] text-muted-foreground tabular-nums">
                                  ↑ {fmtBytes(node.uploadBytes)} · ↓ {fmtBytes(node.downloadBytes)} · 每月 {node.resetDay} 日重置
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <Switch
                                size="sm"
                                checked={node.enabled}
                                onCheckedChange={(checked: boolean) =>
                                  void handleToggleNodeEnabled(node, checked)
                                }
                              />
                            </TableCell>

                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="TCP 探针检测"
                                  disabled={probingNodeId === node.id}
                                  onClick={() => void handleProbeNode(node)}
                                >
                                  <PulseIcon
                                    size={15}
                                    className={probingNodeId === node.id ? "animate-pulse" : undefined}
                                  />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="校准 / 重置流量"
                                  onClick={() => openTrafficDialog(node)}
                                >
                                  <ChartBarIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="编辑节点"
                                  onClick={() => openEditNode(node)}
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

          {/* ==================== Tab 2: 订阅管理 ==================== */}
          <TabsContent value="subs" className="mt-4 space-y-4">
            <KpiStrip columns={4}>
              <KpiCard
                label="订阅总数"
                value={subSummary.total}
                hint={`暂停 ${subSummary.paused} · 过期 ${subSummary.expired}`}
                icon={<LinkSimpleIcon size={16} />}
              />
              <KpiCard
                label="活跃订阅"
                value={subSummary.active}
                hint="正常下发 Clash 配置"
                tone="success"
                icon={<CheckCircleIcon size={16} />}
              />
              <KpiCard
                label="超限 / 受限"
                value={subSummary.exhausted + subSummary.paused + subSummary.expired}
                hint={`流量熔断 ${subSummary.exhausted} 个`}
                tone={subSummary.exhausted > 0 ? "destructive" : "default"}
                icon={<WarningCircleIcon size={16} />}
              />
              <KpiCard
                label="订阅已用流量"
                value={fmtBytes(subSummary.usedBytes)}
                hint={`分配总额 ${fmtBytes(subSummary.quotaBytes)}`}
                tone="info"
                icon={<GaugeIcon size={16} />}
              />
            </KpiStrip>

            <ToolbarBar
              left={
                <>
                  <div className="relative w-full sm:w-64">
                    <MagnifyingGlassIcon
                      size={15}
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      value={subSearch}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setSubSearch(e.target.value)
                      }
                      placeholder="搜索订阅名、邮箱、Token 或备注…"
                      className="pl-9"
                    />
                  </div>
                  <SegmentedControl
                    size="sm"
                    value={subFilter}
                    onValueChange={(v) => {
                      if (v) setSubFilter(v as typeof subFilter);
                    }}
                  >
                    <SegmentedControlItem value="all">全部</SegmentedControlItem>
                    <SegmentedControlItem value="active">活跃</SegmentedControlItem>
                    <SegmentedControlItem value="exhausted">已超限</SegmentedControlItem>
                    <SegmentedControlItem value="paused">已暂停</SegmentedControlItem>
                    <SegmentedControlItem value="expired">已过期</SegmentedControlItem>
                  </SegmentedControl>
                </>
              }
              right={
                <Button size="sm" onClick={openAddSub}>
                  <PlusIcon size={15} />
                  新建订阅
                </Button>
              }
            />

            <SectionCard flush>
              {filteredSubs.length === 0 ? (
                <EmptyBlock
                  icon={<LinkSimpleIcon size={24} />}
                  title={subscriptions.length === 0 ? "尚未创建任何订阅" : "无匹配订阅"}
                  description={
                    subscriptions.length === 0
                      ? "创建订阅后即可生成独立 Clash Verge / Mihomo 订阅链接与公开分享页。"
                      : "尝试调整搜索关键词或状态筛选。"
                  }
                  action={
                    subscriptions.length === 0 ? (
                      <Button size="sm" onClick={openAddSub}>
                        <PlusIcon size={14} />
                        新建订阅
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>订阅与归属</TableHead>
                        <TableHead>状态与到期</TableHead>
                        <TableHead className="min-w-[190px]">流量配额</TableHead>
                        <TableHead>模板与设备</TableHead>
                        <TableHead>快速复制</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredSubs.map((sub) => {
                        const usedBytes = (sub.uploadBytes || 0) + (sub.downloadBytes || 0);
                        const pct = getTrafficPct(usedBytes, sub.quotaBytes);
                        const tone = getTrafficTone(pct, 80);
                        const st = subStatusMeta(sub.status);
                        const subUrl = `${baseOrigin}/sub/${sub.token}`;
                        const shareUrl = `${baseOrigin}/share/${sub.token}`;

                        return (
                          <TableRow key={sub.id}>
                            <TableCell>
                              <div className="space-y-0.5">
                                <div className="font-medium text-foreground">{sub.name}</div>
                                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                  {sub.email && <span>{sub.email}</span>}
                                  <span className="tabular-nums">
                                    节点：{sub.nodeIds.length === 0 ? "全部启用" : `${sub.nodeIds.length} 个`}
                                  </span>
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <div className="space-y-1">
                                <StatusPill status={st.status} label={st.label} />
                                <div className="text-[11px] text-muted-foreground tabular-nums">
                                  {sub.expireAt ? `到期 ${fmtDate(sub.expireAt).slice(0, 10)}` : "长期有效"}
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                                  <span className="font-medium text-foreground">
                                    {fmtBytes(usedBytes)}
                                  </span>
                                  <span className="text-muted-foreground">
                                    {sub.quotaBytes > 0 ? `${pct}% / ${fmtBytes(sub.quotaBytes)}` : "不限"}
                                  </span>
                                </div>
                                <Progress
                                  value={sub.quotaBytes > 0 ? pct : 0}
                                  tone={tone}
                                  thickness="thin"
                                />
                                <div className="text-[11px] text-muted-foreground tabular-nums">
                                  拉取 {sub.pullCount} 次
                                  {sub.lastPullAt ? ` · ${fmtRelative(sub.lastPullAt)}` : ""}
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <div className="space-y-1">
                                <Badge variant="outline" className="text-[11px]">
                                  {templateNameMap.get(sub.ruleTemplate) || sub.ruleTemplate}
                                </Badge>
                                <div>
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    className="h-6 px-1.5 font-mono text-[11px] tabular-nums"
                                    onClick={() => handleOpenDevices(sub)}
                                  >
                                    <DevicesIcon size={13} />
                                    {sub.activeDeviceCount} / {sub.maxDevices > 0 ? sub.maxDevices : "不限"} 设备
                                  </Button>
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <CopyButton
                                  value={subUrl}
                                  variant="outline"
                                  size="xs"
                                  onCopy={() => pushToast("已复制 Clash 订阅链接", "success")}
                                >
                                  订阅链接
                                </CopyButton>
                                <CopyButton
                                  value={shareUrl}
                                  variant="ghost"
                                  size="xs"
                                  onCopy={() => pushToast("已复制状态分享页链接", "success")}
                                >
                                  分享页
                                </CopyButton>
                              </div>
                            </TableCell>

                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="预览 Clash YAML"
                                  onClick={() => void handleOpenYamlPreview(sub)}
                                >
                                  <FileCodeIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="设备并发管理"
                                  onClick={() => handleOpenDevices(sub)}
                                >
                                  <DevicesIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="流量记账 / 模拟消耗"
                                  onClick={() => {
                                    setConsumeSub(sub);
                                    setConsumeUpMb("0");
                                    setConsumeDownMb("1024");
                                  }}
                                >
                                  <ChartBarIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="重置周期流量"
                                  onClick={() => setSubConfirm({ type: "reset", sub })}
                                >
                                  <ArrowsClockwiseIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="轮换订阅 Token"
                                  onClick={() => setSubConfirm({ type: "rotate", sub })}
                                >
                                  <KeyIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="编辑订阅"
                                  onClick={() => openEditSub(sub)}
                                >
                                  <PencilSimpleIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="删除订阅"
                                  onClick={() => setSubConfirm({ type: "delete", sub })}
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

          {/* ==================== Tab 3: Clash 规则与模板 ==================== */}
          <TabsContent value="rules" className="mt-4 space-y-5">
            <SectionCard
              title="分流规则模板"
              description="为不同订阅组合内置底座、直连列表与可复用规则分组；标星模板将作为新建订阅的默认选择。"
              action={
                <Button size="sm" onClick={() => openAddTemplate()}>
                  <PlusIcon size={15} />
                  新建模板
                </Button>
              }
              flush
            >
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>模板名称</TableHead>
                      <TableHead>底座</TableHead>
                      <TableHead>编排摘要</TableHead>
                      <TableHead>引用订阅</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ruleTemplates.map((tpl) => {
                      const isDefault = tpl.id === defaultTemplateId;
                      return (
                        <TableRow key={tpl.id}>
                          <TableCell>
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                                <span>{tpl.name}</span>
                                {tpl.builtin && <Badge variant="secondary">内置</Badge>}
                                {isDefault && (
                                  <Badge variant="success" className="gap-1">
                                    <StarIcon size={11} weight="fill" />
                                    默认模板
                                  </Badge>
                                )}
                              </div>
                              {tpl.description && (
                                <p className="max-w-md text-xs text-muted-foreground">
                                  {tpl.description}
                                </p>
                              )}
                            </div>
                          </TableCell>

                          <TableCell>
                            <Badge variant="outline">
                              {tpl.baseTemplate === "minimal" ? "极简分流" : "标准分流"}
                            </Badge>
                          </TableCell>

                          <TableCell>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                              {(tpl.groups?.length || 0) > 0 && (
                                <Badge variant="info">{tpl.groups?.length} 个分组</Badge>
                              )}
                              <span>域名 {tpl.directDomains?.length || 0}</span>
                              <span>·</span>
                              <span>网段 {tpl.directCidrs?.length || 0}</span>
                              {(tpl.remoteSources?.length || 0) > 0 && (
                                <>
                                  <span>·</span>
                                  <span>远程源 {tpl.remoteSources?.length}</span>
                                </>
                              )}
                              {(tpl.manualRules?.length || 0) > 0 && (
                                <>
                                  <span>·</span>
                                  <span>手动规则 {tpl.manualRules?.length}</span>
                                </>
                              )}
                            </div>
                          </TableCell>

                          <TableCell className="font-mono text-xs tabular-nums">
                            {tpl.inUseCount || 0} 个订阅
                          </TableCell>

                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1">
                              {!isDefault && (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  disabled={settingDefaultTplId === tpl.id}
                                  onClick={() => void handleSetDefaultTemplate(tpl)}
                                >
                                  <StarIcon size={13} />
                                  设为默认
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                title="复制为新模板"
                                onClick={() => openAddTemplate(tpl)}
                              >
                                <CopySimpleIcon size={15} />
                              </Button>
                              {!tpl.builtin && (
                                <>
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title="编辑模板"
                                    onClick={() => openEditTemplate(tpl)}
                                  >
                                    <PencilSimpleIcon size={15} />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title={
                                      tpl.inUseCount > 0 || isDefault
                                        ? "默认或使用中的模板无法删除"
                                        : "删除模板"
                                    }
                                    disabled={tpl.inUseCount > 0 || isDefault}
                                    onClick={() => setDeleteTplTarget(tpl)}
                                  >
                                    <TrashIcon size={15} className="text-destructive" />
                                  </Button>
                                </>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </SectionCard>

            <SectionCard
              title="可复用规则分组"
              description="支持三种分组类型：直连域名/网段（direct）、GitHub / jsDelivr 远程规则源（remote）、手动 Mihomo 规则（manual）。"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedControl
                    size="sm"
                    value={groupKindFilter}
                    onValueChange={(v) => {
                      if (v) setGroupKindFilter(v as typeof groupKindFilter);
                    }}
                  >
                    <SegmentedControlItem value="all">全部</SegmentedControlItem>
                    <SegmentedControlItem value="direct">直连</SegmentedControlItem>
                    <SegmentedControlItem value="remote">远程源</SegmentedControlItem>
                    <SegmentedControlItem value="manual">手动规则</SegmentedControlItem>
                  </SegmentedControl>
                  <Button size="sm" variant="outline" onClick={openAddGroup}>
                    <PlusIcon size={15} />
                    新建分组
                  </Button>
                </div>
              }
              flush
            >
              {filteredGroups.length === 0 ? (
                <EmptyBlock
                  icon={<FunnelIcon size={24} />}
                  title={ruleGroups.length === 0 ? "尚未创建规则分组" : "当前分类下暂无分组"}
                  description="规则分组可被多个 Clash 规则模板复用，修改分组会自动同步到关联模板。"
                  action={
                    <Button size="sm" variant="outline" onClick={openAddGroup}>
                      <PlusIcon size={14} />
                      新建规则分组
                    </Button>
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>分组名称</TableHead>
                        <TableHead>类型</TableHead>
                        <TableHead>规则内容</TableHead>
                        <TableHead>关联模板</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredGroups.map((g) => {
                        const km = groupKindMeta(g.kind);
                        return (
                          <TableRow key={g.id}>
                            <TableCell>
                              <div className="space-y-0.5">
                                <div className="font-medium text-foreground">{g.name}</div>
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                  <span className="font-mono text-[11px]">{g.id}</span>
                                  {g.description && <span>· {g.description}</span>}
                                </div>
                              </div>
                            </TableCell>

                            <TableCell>
                              <Badge variant={km.variant}>{km.label}</Badge>
                            </TableCell>

                            <TableCell className="text-xs text-muted-foreground tabular-nums">
                              {g.kind === "direct" && (
                                <span>
                                  直连域名 {g.directDomains?.length || 0} 条 · 网段{" "}
                                  {g.directCidrs?.length || 0} 条
                                </span>
                              )}
                              {g.kind === "remote" && (
                                <span>
                                  {g.remoteSources?.length || 0} 个规则源（共{" "}
                                  {(g.remoteSources || []).reduce(
                                    (sum, s) => sum + Number(s.ruleCount || 0),
                                    0
                                  )}{" "}
                                  条规则）
                                </span>
                              )}
                              {g.kind === "manual" && (
                                <span>{g.manualRules?.length || 0} 条 Mihomo 手动规则</span>
                              )}
                            </TableCell>

                            <TableCell className="font-mono text-xs tabular-nums">
                              {g.templateCount || 0} 个模板
                            </TableCell>

                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="编辑分组"
                                  onClick={() => openEditGroup(g)}
                                >
                                  <PencilSimpleIcon size={15} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title={g.templateCount > 0 ? "已被模板引用，无法删除" : "删除分组"}
                                  disabled={g.templateCount > 0}
                                  onClick={() => setDeleteGroupTarget(g)}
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
        </Tabs>
      )}

      {/* ==================== Dialog: Share-link Import ==================== */}
      <Dialog open={importDialogOpen} onOpenChange={setImportDialogOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>导入节点分享链接或 Clash 片段</DialogTitle>
            <DialogDescription>
              支持解析 vless://、trojan://、hysteria2://、hy2://、vmess:// 分享链接或单条 Clash YAML 节点配置。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="vps-import-raw">分享链接 / YAML 片段</Label>
              <Textarea
                id="vps-import-raw"
                rows={4}
                className="font-mono text-xs"
                value={importRaw}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setImportRaw(e.target.value)}
                placeholder="vless://uuid@example.com:443?security=reality&sni=www.apple.com&pbk=...#HK-Edge-01"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={parsingImport || !importRaw.trim()}
                onClick={() => void handleParseImport()}
              >
                <CodeIcon size={15} />
                {parsingImport ? "正在解析…" : "解析内容"}
              </Button>
            </div>

            {importError && (
              <Alert variant="destructive">
                <AlertDescription>{importError}</AlertDescription>
              </Alert>
            )}

            {parsedImport && (
              <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">解析预览</span>
                  <Badge variant="success">格式有效</Badge>
                </div>
                <Separator />
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <span className="text-muted-foreground">名称：</span>
                    <span className="font-medium text-foreground">{parsedImport.name || "—"}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">协议：</span>
                    <span className="font-mono uppercase text-foreground">
                      {parsedImport.protocol || "vless"} / {parsedImport.network || "tcp"}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">地址端口：</span>
                    <span className="font-mono text-foreground">
                      {parsedImport.domain || "—"}:{parsedImport.port || 443}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">SNI / TLS：</span>
                    <span className="font-mono text-foreground">
                      {parsedImport.sni || "—"} ({parsedImport.tls !== false ? "TLS" : "Plain"})
                    </span>
                  </div>
                  {parsedImport.realityPublicKey && (
                    <div className="sm:col-span-2">
                      <span className="text-muted-foreground">Reality Public Key：</span>
                      <span className="font-mono text-foreground">
                        {parsedImport.realityPublicKey}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setImportDialogOpen(false)}>
              取消
            </Button>
            {parsedImport && (
              <>
                <Button variant="outline" onClick={handleFillNodeFormFromImport}>
                  <SlidersHorizontalIcon size={14} />
                  填入编辑表单
                </Button>
                <Button disabled={savingNode} onClick={() => void handleCreateFromImport()}>
                  {savingNode ? "创建中…" : "直接创建节点"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Add / Edit VPS Node ==================== */}
      <Dialog open={nodeDialogOpen} onOpenChange={setNodeDialogOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{editingNode ? `编辑节点 · ${editingNode.name}` : "新增 VPS 节点"}</DialogTitle>
            <DialogDescription>
              配置代理协议入口、传输层参数与月度流量配额；静态凭据仅在填写新值时更新。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveNode}>
            <DialogBody className="max-h-[68vh] space-y-4 overflow-y-auto">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="node-name">节点名称 *</Label>
                  <Input
                    id="node-name"
                    value={nodeForm.name}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, name: e.target.value }))
                    }
                    placeholder="例如：HK-Edge-01"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-region">地区</Label>
                  <Input
                    id="node-region"
                    value={nodeForm.region}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, region: e.target.value }))
                    }
                    placeholder="香港 / 日本 / 美国"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-provider">服务商</Label>
                  <Input
                    id="node-provider"
                    value={nodeForm.provider}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, provider: e.target.value }))
                    }
                    placeholder="DMIT / BandwagonHost"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="node-domain">域名</Label>
                  <Input
                    id="node-domain"
                    className="font-mono"
                    value={nodeForm.domain}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, domain: e.target.value }))
                    }
                    placeholder="hk01.example.com"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-ip">公网 IP</Label>
                  <Input
                    id="node-ip"
                    className="font-mono"
                    value={nodeForm.publicIp}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, publicIp: e.target.value }))
                    }
                    placeholder="203.0.113.10"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-tsip">Tailscale IP（用于 Mesh 关联）</Label>
                  <Input
                    id="node-tsip"
                    className="font-mono"
                    value={nodeForm.tailscaleIp}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, tailscaleIp: e.target.value }))
                    }
                    placeholder="100.64.0.10"
                  />
                </div>
              </div>

              <Separator />

              <div className="grid gap-3 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <Label>协议</Label>
                  <Select
                    value={nodeForm.protocol}
                    onValueChange={(v) => setNodeForm((f) => ({ ...f, protocol: String(v || "vless") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="vless"><SelectItemText>VLESS</SelectItemText></SelectItem>
                        <SelectItem value="hysteria2"><SelectItemText>Hysteria2</SelectItemText></SelectItem>
                        <SelectItem value="trojan"><SelectItemText>Trojan</SelectItemText></SelectItem>
                        <SelectItem value="vmess"><SelectItemText>VMess</SelectItemText></SelectItem>
                        <SelectItem value="shadowsocks"><SelectItemText>Shadowsocks</SelectItemText></SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-port">端口</Label>
                  <Input
                    id="node-port"
                    type="number"
                    className="font-mono tabular-nums"
                    value={nodeForm.port}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, port: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>传输网络</Label>
                  <Select
                    value={nodeForm.network}
                    onValueChange={(v) => setNodeForm((f) => ({ ...f, network: String(v || "tcp") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="tcp"><SelectItemText>TCP</SelectItemText></SelectItem>
                        <SelectItem value="ws"><SelectItemText>WebSocket (ws)</SelectItemText></SelectItem>
                        <SelectItem value="grpc"><SelectItemText>gRPC</SelectItemText></SelectItem>
                        <SelectItem value="udp"><SelectItemText>UDP</SelectItemText></SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-sni">SNI / ServerName</Label>
                  <Input
                    id="node-sni"
                    className="font-mono"
                    value={nodeForm.sni}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, sni: e.target.value }))
                    }
                    placeholder="默认同域名"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="node-flow">Flow</Label>
                  <Input
                    id="node-flow"
                    className="font-mono"
                    value={nodeForm.flow}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, flow: e.target.value }))
                    }
                    placeholder="xtls-rprx-vision"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-pbk">Reality Public Key</Label>
                  <Input
                    id="node-pbk"
                    className="font-mono"
                    value={nodeForm.realityPublicKey}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, realityPublicKey: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-sid">Reality Short ID</Label>
                  <Input
                    id="node-sid"
                    className="font-mono"
                    value={nodeForm.realityShortId}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, realityShortId: e.target.value }))
                    }
                  />
                </div>
              </div>

              {nodeForm.network === "ws" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="node-wspath">WS Path</Label>
                    <Input
                      id="node-wspath"
                      className="font-mono"
                      value={nodeForm.wsPath}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setNodeForm((f) => ({ ...f, wsPath: e.target.value }))
                      }
                      placeholder="/ws"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="node-wshost">WS Host</Label>
                    <Input
                      id="node-wshost"
                      className="font-mono"
                      value={nodeForm.wsHost}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setNodeForm((f) => ({ ...f, wsHost: e.target.value }))
                      }
                    />
                  </div>
                </div>
              )}

              <Separator />

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>凭据模式</Label>
                  <Select
                    value={nodeForm.credentialMode}
                    onValueChange={(v) =>
                      setNodeForm((f) => ({
                        ...f,
                        credentialMode: v === "per_subscription" ? "per_subscription" : "node_static",
                      }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="node_static">
                          <SelectItemText>节点共享凭据 (node_static)</SelectItemText>
                        </SelectItem>
                        <SelectItem value="per_subscription">
                          <SelectItemText>按订阅独立 UUID (per_subscription)</SelectItemText>
                        </SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-cred">静态 UUID / 密码</Label>
                  <Input
                    id="node-cred"
                    className="font-mono"
                    value={nodeForm.staticCredential}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, staticCredential: e.target.value }))
                    }
                    placeholder={
                      editingNode?.hasStaticCredential
                        ? `已设置 (${editingNode.staticCredentialMasked})，留空则保持不变`
                        : "UUID 或节点密码"
                    }
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <Label htmlFor="node-quota">月流量配额 (GB)</Label>
                  <Input
                    id="node-quota"
                    type="number"
                    className="font-mono tabular-nums"
                    value={nodeForm.monthlyQuotaGb}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, monthlyQuotaGb: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-warn">告警阈值 (%)</Label>
                  <Input
                    id="node-warn"
                    type="number"
                    className="font-mono tabular-nums"
                    value={nodeForm.warnThresholdPct}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, warnThresholdPct: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-reset">重置日 (1-28)</Label>
                  <Input
                    id="node-reset"
                    type="number"
                    className="font-mono tabular-nums"
                    value={nodeForm.resetDay}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, resetDay: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="node-cost">月度费用</Label>
                  <Input
                    id="node-cost"
                    value={nodeForm.monthlyCost}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setNodeForm((f) => ({ ...f, monthlyCost: e.target.value }))
                    }
                    placeholder="$5/月"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <Switch
                    size="sm"
                    checked={nodeForm.tls}
                    onCheckedChange={(checked: boolean) => setNodeForm((f) => ({ ...f, tls: checked }))}
                  />
                  启用 TLS
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <Switch
                    size="sm"
                    checked={nodeForm.udp}
                    onCheckedChange={(checked: boolean) => setNodeForm((f) => ({ ...f, udp: checked }))}
                  />
                  启用 UDP 转发
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <Switch
                    size="sm"
                    checked={nodeForm.enabled}
                    onCheckedChange={(checked: boolean) =>
                      setNodeForm((f) => ({ ...f, enabled: checked }))
                    }
                  />
                  启用该节点
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <Switch
                    size="sm"
                    checked={nodeForm.autoCircuitBreak}
                    onCheckedChange={(checked: boolean) =>
                      setNodeForm((f) => ({ ...f, autoCircuitBreak: checked }))
                    }
                  />
                  超限自动熔断
                </label>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="node-notes">备注</Label>
                <Textarea
                  id="node-notes"
                  rows={2}
                  value={nodeForm.notes}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setNodeForm((f) => ({ ...f, notes: e.target.value }))
                  }
                  placeholder="机房信息、线路特性或续费提示…"
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setNodeDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={savingNode}>
                {savingNode ? "保存中…" : editingNode ? "保存修改" : "创建节点"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Node Traffic Adjust ==================== */}
      <Dialog open={Boolean(trafficNode)} onOpenChange={(o) => !o && setTrafficNode(null)}>
        <DialogContent size="default">
          <DialogHeader>
            <DialogTitle>流量校准 · {trafficNode?.name}</DialogTitle>
            <DialogDescription>
              当前已记录：上传 {fmtBytes(trafficNode?.uploadBytes)} · 下载{" "}
              {fmtBytes(trafficNode?.downloadBytes)}。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveTraffic}>
            <DialogBody className="space-y-4">
              <div className="space-y-1.5">
                <Label>操作模式</Label>
                <SegmentedControl
                  value={trafficMode}
                  onValueChange={(v) => {
                    if (v === "add" || v === "set" || v === "reset") setTrafficMode(v);
                  }}
                >
                  <SegmentedControlItem value="add">累加流量 (add)</SegmentedControlItem>
                  <SegmentedControlItem value="set">覆盖设定 (set)</SegmentedControlItem>
                  <SegmentedControlItem value="reset">清零重置 (reset)</SegmentedControlItem>
                </SegmentedControl>
              </div>

              {trafficMode !== "reset" ? (
                <>
                  <div className="space-y-1.5">
                    <Label>输入单位</Label>
                    <SegmentedControl
                      size="sm"
                      value={trafficUnit}
                      onValueChange={(v) => {
                        if (v === "GB" || v === "MB" || v === "B") setTrafficUnit(v);
                      }}
                    >
                      <SegmentedControlItem value="GB">GB</SegmentedControlItem>
                      <SegmentedControlItem value="MB">MB</SegmentedControlItem>
                      <SegmentedControlItem value="B">Bytes</SegmentedControlItem>
                    </SegmentedControl>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="traffic-up">上传 ({trafficUnit})</Label>
                      <Input
                        id="traffic-up"
                        type="number"
                        step="any"
                        min="0"
                        className="font-mono tabular-nums"
                        value={trafficUpload}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setTrafficUpload(e.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="traffic-down">下载 ({trafficUnit})</Label>
                      <Input
                        id="traffic-down"
                        type="number"
                        step="any"
                        min="0"
                        className="font-mono tabular-nums"
                        value={trafficDownload}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setTrafficDownload(e.target.value)
                        }
                      />
                    </div>
                  </div>
                </>
              ) : (
                <Alert variant="warning">
                  <AlertDescription>
                    将把该节点的上传与下载流量计数清零，用于账单周期手动重置。
                  </AlertDescription>
                </Alert>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setTrafficNode(null)}>
                取消
              </Button>
              <Button
                type="submit"
                variant={trafficMode === "reset" ? "destructive" : "default"}
                disabled={savingTraffic}
              >
                {savingTraffic ? "提交中…" : "确认更新"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Add / Edit Subscription ==================== */}
      <Dialog open={subDialogOpen} onOpenChange={setSubDialogOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{editingSub ? `编辑订阅 · ${editingSub.name}` : "新建订阅"}</DialogTitle>
            <DialogDescription>
              为成员或设备分配独立 Token、流量配额、并发设备上限与分流规则模板。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveSub}>
            <DialogBody className="max-h-[68vh] space-y-4 overflow-y-auto">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="sub-name">订阅名称 *</Label>
                  <Input
                    id="sub-name"
                    value={subForm.name}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSubForm((f) => ({ ...f, name: e.target.value }))
                    }
                    placeholder="例如：主力设备 / 家人共享"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-email">归属邮箱 / 标识</Label>
                  <Input
                    id="sub-email"
                    value={subForm.email}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSubForm((f) => ({ ...f, email: e.target.value }))
                    }
                    placeholder="user@example.com"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <Label>状态</Label>
                  <Select
                    value={subForm.status}
                    onValueChange={(v) => setSubForm((f) => ({ ...f, status: String(v || "active") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="active"><SelectItemText>活跃 (active)</SelectItemText></SelectItem>
                        <SelectItem value="paused"><SelectItemText>暂停 (paused)</SelectItemText></SelectItem>
                        <SelectItem value="exhausted"><SelectItemText>已超限 (exhausted)</SelectItemText></SelectItem>
                        <SelectItem value="expired"><SelectItemText>已过期 (expired)</SelectItemText></SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-quota">配额 (GB, 0=不限)</Label>
                  <Input
                    id="sub-quota"
                    type="number"
                    step="any"
                    min="0"
                    className="font-mono tabular-nums"
                    value={subForm.quotaGb}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSubForm((f) => ({ ...f, quotaGb: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-maxdev">最大设备数 (0=不限)</Label>
                  <Input
                    id="sub-maxdev"
                    type="number"
                    min="0"
                    className="font-mono tabular-nums"
                    value={subForm.maxDevices}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSubForm((f) => ({ ...f, maxDevices: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-expire">到期日期（留空永不过期）</Label>
                  <Input
                    id="sub-expire"
                    type="date"
                    value={subForm.expireAt}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSubForm((f) => ({ ...f, expireAt: e.target.value }))
                    }
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>Clash 分流规则模板</Label>
                <Select
                  value={subForm.ruleTemplate}
                  onValueChange={(v) =>
                    setSubForm((f) => ({ ...f, ruleTemplate: String(v || "standard") }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="选择规则模板" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      {ruleTemplates.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          <SelectItemText>
                            {t.name}
                            {t.id === defaultTemplateId ? "（默认）" : ""}
                          </SelectItemText>
                        </SelectItem>
                      ))}
                    </SelectList>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>可用节点范围</Label>
                  <span className="text-xs text-muted-foreground">
                    {subForm.nodeIds.length === 0
                      ? "未勾选任何节点时默认包含全部启用节点"
                      : `已限定 ${subForm.nodeIds.length} 个节点`}
                  </span>
                </div>
                <div className="grid max-h-40 gap-2 overflow-y-auto rounded-lg border border-border p-3 sm:grid-cols-2">
                  {nodes.length === 0 ? (
                    <span className="text-xs text-muted-foreground">暂无可用 VPS 节点</span>
                  ) : (
                    nodes.map((node) => {
                      const checked = subForm.nodeIds.includes(node.id);
                      return (
                        <label
                          key={node.id}
                          className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(next) => {
                              const isChecked = Boolean(next);
                              setSubForm((f) => ({
                                ...f,
                                nodeIds: isChecked
                                  ? [...f.nodeIds, node.id]
                                  : f.nodeIds.filter((id) => id !== node.id),
                              }));
                            }}
                          />
                          <span className="truncate">{node.name}</span>
                          {!node.enabled && (
                            <Badge variant="secondary" className="text-[10px]">
                              停用
                            </Badge>
                          )}
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sub-notes">备注</Label>
                <Textarea
                  id="sub-notes"
                  rows={2}
                  value={subForm.notes}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setSubForm((f) => ({ ...f, notes: e.target.value }))
                  }
                  placeholder="用途说明或使用人备注…"
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSubDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={savingSub}>
                {savingSub ? "保存中…" : editingSub ? "保存修改" : "创建订阅"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: YAML Preview ==================== */}
      <Dialog open={Boolean(yamlSub)} onOpenChange={(o) => !o && setYamlSub(null)}>
        <DialogContent size="xl">
          <DialogHeader>
            <DialogTitle>Clash YAML 配置预览 · {yamlSub?.name}</DialogTitle>
            <DialogDescription>
              实时生成该订阅的 Mihomo / Clash Verge 配置内容，与客户端拉取 /sub/:token 结果一致。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            {yamlLoading ? (
              <LoadingGrid count={2} />
            ) : yamlData ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill
                      status={yamlData.blocked ? "warning" : "success"}
                      label={yamlData.blocked ? `拦截提示模式 (${yamlData.reason || "restricted"})` : "正常下发"}
                    />
                    {yamlData.headers?.["Subscription-Userinfo"] && (
                      <code className="rounded bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {yamlData.headers["Subscription-Userinfo"]}
                      </code>
                    )}
                  </div>
                  <CopyButton
                    value={yamlData.yaml}
                    variant="outline"
                    size="sm"
                    onCopy={() => pushToast("已复制完整 Clash YAML", "success")}
                  >
                    复制 YAML
                  </CopyButton>
                </div>
                <ScrollArea className="h-[55vh] rounded-lg border border-border bg-muted/40">
                  <pre className="p-4 font-mono text-xs leading-relaxed text-foreground">
                    {yamlData.yaml}
                  </pre>
                </ScrollArea>
              </>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setYamlSub(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Subscription Devices ==================== */}
      <Dialog open={Boolean(devicesSub)} onOpenChange={(o) => !o && setDevicesSub(null)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>设备并发追踪 · {devicesSub?.name}</DialogTitle>
            <DialogDescription>
              活跃窗口 {devicesMeta.deviceWindowHours} 小时 · 当前活跃 {devicesMeta.activeCount} /{" "}
              {devicesMeta.maxDevices > 0 ? devicesMeta.maxDevices : "不限"} 台设备。
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {devicesLoading ? (
              <LoadingGrid count={2} />
            ) : devicesList.length === 0 ? (
              <EmptyBlock
                icon={<DevicesIcon size={22} />}
                title="暂无已记录的客户端设备"
                description="当客户端首次拉取订阅链接后，系统会自动记录设备指纹与活跃状态。"
              />
            ) : (
              <div className="max-h-[52vh] overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>设备与客户端</TableHead>
                      <TableHead>来源 IP</TableHead>
                      <TableHead>拉取 / 最近活跃</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {devicesList.map((dev) => (
                      <TableRow key={dev.id}>
                        <TableCell>
                          <div className="space-y-0.5">
                            <div className="font-medium text-foreground">
                              {dev.deviceName || dev.clientApp || "未知设备"}
                            </div>
                            <div className="font-mono text-[11px] text-muted-foreground">
                              {dev.clientApp} · {dev.deviceFingerprint.slice(0, 16)}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{dev.ip || "—"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground tabular-nums">
                          <div>{dev.pullCount} 次</div>
                          <div className="text-[11px]">{fmtRelative(dev.lastSeenAt)}</div>
                        </TableCell>
                        <TableCell>
                          <StatusPill
                            status={dev.active ? "success" : "secondary"}
                            label={dev.active ? "活跃" : "离线"}
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            title="移除此设备"
                            onClick={() => void handleRemoveDevice(dev.id)}
                          >
                            <TrashIcon size={14} className="text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            {devicesList.length > 0 && (
              <Button
                variant="destructive-outline"
                disabled={clearingDevices}
                onClick={() => void handleClearDevices()}
              >
                {clearingDevices ? "清空中…" : "清空全部设备"}
              </Button>
            )}
            <Button variant="outline" onClick={() => setDevicesSub(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Subscription Consume ==================== */}
      <Dialog open={Boolean(consumeSub)} onOpenChange={(o) => !o && setConsumeSub(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>记入流量消耗 · {consumeSub?.name}</DialogTitle>
            <DialogDescription>
              手动累加上下行流量（MB）；若累计用量达到配额且开启自动熔断，订阅将立即切换为已超限。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConsumeSubmit}>
            <DialogBody className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="consume-up">上传增量 (MB)</Label>
                <Input
                  id="consume-up"
                  type="number"
                  step="any"
                  min="0"
                  className="font-mono tabular-nums"
                  value={consumeUpMb}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setConsumeUpMb(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="consume-down">下载增量 (MB)</Label>
                <Input
                  id="consume-down"
                  type="number"
                  step="any"
                  min="0"
                  className="font-mono tabular-nums"
                  value={consumeDownMb}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setConsumeDownMb(e.target.value)
                  }
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConsumeSub(null)}>
                取消
              </Button>
              <Button type="submit" disabled={savingConsume}>
                {savingConsume ? "提交中…" : "确认记账"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Rule Group Add/Edit ==================== */}
      <Dialog open={groupDialogOpen} onOpenChange={setGroupDialogOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>
              {editingGroup ? `编辑规则分组 · ${editingGroup.name}` : "新建规则分组"}
            </DialogTitle>
            <DialogDescription>
              创建可复用的直连域名/网段、GitHub 远程规则源或手动 Mihomo 规则集合。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveGroup}>
            <DialogBody className="max-h-[68vh] space-y-4 overflow-y-auto">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="grp-name">分组名称 *</Label>
                  <Input
                    id="grp-name"
                    value={groupName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setGroupName(e.target.value)}
                    placeholder="例如：公司内网直连 / 流媒体规则"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>分组类型</Label>
                  <Select
                    value={groupKind}
                    onValueChange={(v) => {
                      if (v === "direct" || v === "remote" || v === "manual") setGroupKind(v);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="direct">
                          <SelectItemText>直连域名与网段 (direct)</SelectItemText>
                        </SelectItem>
                        <SelectItem value="remote">
                          <SelectItemText>GitHub 远程规则源 (remote)</SelectItemText>
                        </SelectItem>
                        <SelectItem value="manual">
                          <SelectItemText>手动 Mihomo 规则 (manual)</SelectItemText>
                        </SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="grp-desc">说明</Label>
                <Input
                  id="grp-desc"
                  value={groupDesc}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setGroupDesc(e.target.value)}
                  placeholder="简要说明该分组用途"
                />
              </div>

              <Separator />

              {groupKind === "direct" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="grp-domains">直连域名（每行一个）</Label>
                    <Textarea
                      id="grp-domains"
                      rows={5}
                      className="font-mono text-xs"
                      value={groupDomainsText}
                      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                        setGroupDomainsText(e.target.value)
                      }
                      placeholder={"corp.example.com\ninternal.lan"}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="grp-cidrs">直连网段 CIDR（每行一个）</Label>
                    <Textarea
                      id="grp-cidrs"
                      rows={5}
                      className="font-mono text-xs"
                      value={groupCidrsText}
                      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                        setGroupCidrsText(e.target.value)
                      }
                      placeholder={"10.10.0.0/16\n192.168.50.0/24"}
                    />
                  </div>
                </div>
              )}

              {groupKind === "remote" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Label>远程规则源列表（支持 GitHub Raw / Blob 与 jsDelivr /gh/）</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        setGroupRemoteSources((prev) => [
                          ...prev,
                          {
                            name: `规则源 #${prev.length + 1}`,
                            url: "",
                            action: "DIRECT",
                            behavior: "classical",
                            format: "text",
                          },
                        ])
                      }
                    >
                      <PlusIcon size={13} />
                      添加规则源
                    </Button>
                  </div>
                  {groupRemoteSources.map((src, idx) => (
                    <div key={idx} className="space-y-2 rounded-lg border border-border p-3">
                      <div className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
                        <Input
                          value={src.name}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setGroupRemoteSources((list) =>
                              list.map((it, i) => (i === idx ? { ...it, name: e.target.value } : it))
                            )
                          }
                          placeholder="规则源名称"
                        />
                        <Input
                          className="font-mono text-xs"
                          value={src.url}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setGroupRemoteSources((list) =>
                              list.map((it, i) => (i === idx ? { ...it, url: e.target.value } : it))
                            )
                          }
                          placeholder="https://raw.githubusercontent.com/..."
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={groupRemoteSources.length <= 1}
                          onClick={() =>
                            setGroupRemoteSources((list) => list.filter((_, i) => i !== idx))
                          }
                        >
                          <TrashIcon size={14} className="text-destructive" />
                        </Button>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <Select
                          value={src.action}
                          onValueChange={(v) =>
                            setGroupRemoteSources((list) =>
                              list.map((it, i) =>
                                i === idx
                                  ? { ...it, action: (v || "DIRECT") as RemoteRuleSource["action"] }
                                  : it
                              )
                            )
                          }
                        >
                          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              <SelectItem value="DIRECT"><SelectItemText>DIRECT 直连</SelectItemText></SelectItem>
                              <SelectItem value="PROXY"><SelectItemText>PROXY 代理</SelectItemText></SelectItem>
                              <SelectItem value="REJECT"><SelectItemText>REJECT 拦截</SelectItemText></SelectItem>
                            </SelectList>
                          </SelectContent>
                        </Select>
                        <Select
                          value={src.behavior}
                          onValueChange={(v) =>
                            setGroupRemoteSources((list) =>
                              list.map((it, i) =>
                                i === idx
                                  ? {
                                      ...it,
                                      behavior: (v || "classical") as RemoteRuleSource["behavior"],
                                    }
                                  : it
                              )
                            )
                          }
                        >
                          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              <SelectItem value="classical"><SelectItemText>classical</SelectItemText></SelectItem>
                              <SelectItem value="domain"><SelectItemText>domain</SelectItemText></SelectItem>
                              <SelectItem value="ipcidr"><SelectItemText>ipcidr</SelectItemText></SelectItem>
                            </SelectList>
                          </SelectContent>
                        </Select>
                        <Select
                          value={src.format}
                          onValueChange={(v) =>
                            setGroupRemoteSources((list) =>
                              list.map((it, i) =>
                                i === idx
                                  ? { ...it, format: (v || "text") as RemoteRuleSource["format"] }
                                  : it
                              )
                            )
                          }
                        >
                          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              <SelectItem value="text"><SelectItemText>text</SelectItemText></SelectItem>
                              <SelectItem value="yaml"><SelectItemText>yaml</SelectItemText></SelectItem>
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  ))}
                  <p className="text-[11px] text-muted-foreground">
                    保存时服务端将自动拉取并校验规则源语法与条目数量。
                  </p>
                </div>
              )}

              {groupKind === "manual" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Label>手动 Mihomo 规则条目</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        setGroupManualRules((prev) => [
                          ...prev,
                          {
                            type: "DOMAIN-SUFFIX",
                            content: "",
                            policy: "DIRECT",
                            position: "prepend",
                            options: [],
                          },
                        ])
                      }
                    >
                      <PlusIcon size={13} />
                      添加规则
                    </Button>
                  </div>
                  {groupManualRules.map((row, idx) => (
                    <div
                      key={idx}
                      className="grid items-center gap-2 rounded-lg border border-border p-2.5 sm:grid-cols-[150px_1fr_115px_100px_auto]"
                    >
                      <Select
                        value={row.type}
                        onValueChange={(v) =>
                          setGroupManualRules((list) =>
                            list.map((it, i) =>
                              i === idx
                                ? {
                                    ...it,
                                    type: String(v || "DOMAIN-SUFFIX"),
                                    position: v === "MATCH" ? "append" : it.position,
                                  }
                                : it
                            )
                          )
                        }
                      >
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            {MANUAL_RULE_TYPES.map((t) => (
                              <SelectItem key={t} value={t}>
                                <SelectItemText>{t}</SelectItemText>
                              </SelectItem>
                            ))}
                          </SelectList>
                        </SelectContent>
                      </Select>
                      <Input
                        className="font-mono text-xs"
                        disabled={row.type === "MATCH"}
                        value={row.type === "MATCH" ? "" : row.content}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setGroupManualRules((list) =>
                            list.map((it, i) =>
                              i === idx ? { ...it, content: e.target.value } : it
                            )
                          )
                        }
                        placeholder={row.type === "MATCH" ? "兜底无需填写" : "example.com / 10.0.0.0/8"}
                      />
                      <Select
                        value={row.policy}
                        onValueChange={(v) =>
                          setGroupManualRules((list) =>
                            list.map((it, i) =>
                              i === idx ? { ...it, policy: String(v || "DIRECT") } : it
                            )
                          )
                        }
                      >
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            {MANUAL_RULE_POLICIES.map((p) => (
                              <SelectItem key={p} value={p}>
                                <SelectItemText>{p}</SelectItemText>
                              </SelectItem>
                            ))}
                          </SelectList>
                        </SelectContent>
                      </Select>
                      <Select
                        value={row.position}
                        onValueChange={(v) =>
                          setGroupManualRules((list) =>
                            list.map((it, i) =>
                              i === idx
                                ? { ...it, position: v === "append" ? "append" : "prepend" }
                                : it
                            )
                          )
                        }
                      >
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            <SelectItem value="prepend"><SelectItemText>前置</SelectItemText></SelectItem>
                            <SelectItem value="append"><SelectItemText>后置</SelectItemText></SelectItem>
                          </SelectList>
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={groupManualRules.length <= 1}
                        onClick={() =>
                          setGroupManualRules((list) => list.filter((_, i) => i !== idx))
                        }
                      >
                        <TrashIcon size={14} className="text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setGroupDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={savingGroup}>
                {savingGroup ? "校验并保存…" : editingGroup ? "保存修改" : "创建分组"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Dialog: Rule Template Add/Edit ==================== */}
      <Dialog open={tplDialogOpen} onOpenChange={setTplDialogOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>
              {editingTpl ? `编辑规则模板 · ${editingTpl.name}` : "新建分流规则模板"}
            </DialogTitle>
            <DialogDescription>
              选择基础底座并勾选已创建的规则分组，支持追加模板专属的直连域名与网段。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveTemplate}>
            <DialogBody className="max-h-[68vh] space-y-4 overflow-y-auto">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="tpl-name">模板名称 *</Label>
                  <Input
                    id="tpl-name"
                    value={tplName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTplName(e.target.value)}
                    placeholder="例如：办公开发增强分流"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>基础底座</Label>
                  <Select
                    value={tplBase}
                    onValueChange={(v) => setTplBase(v === "minimal" ? "minimal" : "standard")}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="standard">
                          <SelectItemText>标准分流（含广告过滤与国内直连）</SelectItemText>
                        </SelectItem>
                        <SelectItem value="minimal">
                          <SelectItemText>极简分流（仅内网与国内直连）</SelectItemText>
                        </SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="tpl-desc">模板说明</Label>
                <Input
                  id="tpl-desc"
                  value={tplDesc}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTplDesc(e.target.value)}
                  placeholder="说明适用人群或场景"
                />
              </div>

              <div className="space-y-2">
                <Label>挂载规则分组</Label>
                <div className="grid max-h-40 gap-2 overflow-y-auto rounded-lg border border-border p-3 sm:grid-cols-2">
                  {ruleGroups.length === 0 ? (
                    <span className="text-xs text-muted-foreground">
                      暂无可复用分组，可直接填写下方直连域名/网段。
                    </span>
                  ) : (
                    ruleGroups.map((g) => {
                      const checked = tplGroupIds.includes(g.id);
                      const km = groupKindMeta(g.kind);
                      return (
                        <label
                          key={g.id}
                          className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(next) => {
                              const isChecked = Boolean(next);
                              setTplGroupIds((prev) =>
                                isChecked ? [...prev, g.id] : prev.filter((id) => id !== g.id)
                              );
                            }}
                          />
                          <span className="truncate">{g.name}</span>
                          <Badge variant={km.variant} className="text-[10px]">
                            {km.label}
                          </Badge>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="tpl-domains">模板直连域名（每行一个）</Label>
                  <Textarea
                    id="tpl-domains"
                    rows={4}
                    className="font-mono text-xs"
                    value={tplDomainsText}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setTplDomainsText(e.target.value)
                    }
                    placeholder={"example.com\nlan.home"}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="tpl-cidrs">模板直连网段 CIDR（每行一个）</Label>
                  <Textarea
                    id="tpl-cidrs"
                    rows={4}
                    className="font-mono text-xs"
                    value={tplCidrsText}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setTplCidrsText(e.target.value)
                    }
                    placeholder={"10.0.0.0/8\n192.168.1.0/24"}
                  />
                </div>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setTplDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={savingTpl}>
                {savingTpl ? "保存中…" : editingTpl ? "保存模板" : "创建模板"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================== Confirm Dialogs ==================== */}
      <ConfirmDialog
        open={Boolean(deleteNodeTarget)}
        onOpenChange={(o) => !o && setDeleteNodeTarget(null)}
        title="删除 VPS 节点"
        description={`确定删除节点「${deleteNodeTarget?.name || ""}」吗？已关联该节点的订阅会自动清理引用。`}
        confirmLabel="确认删除"
        destructive
        busy={deletingNode}
        onConfirm={handleDeleteNode}
      />

      <ConfirmDialog
        open={Boolean(subConfirm)}
        onOpenChange={(o) => !o && setSubConfirm(null)}
        title={
          subConfirm?.type === "reset"
            ? "重置周期流量"
            : subConfirm?.type === "rotate"
              ? "轮换订阅 Token"
              : "删除订阅"
        }
        description={
          subConfirm?.type === "reset"
            ? `将清零「${subConfirm.sub.name}」的已用流量，并在其为已超限状态时恢复活跃。`
            : subConfirm?.type === "rotate"
              ? `轮换后「${subConfirm.sub.name}」的旧订阅链接和分享页将立即失效，需向客户端重新下发新链接。`
              : `确定永久删除订阅「${subConfirm?.sub.name || ""}」及其设备追踪记录吗？此操作不可撤销。`
        }
        confirmLabel={
          subConfirm?.type === "reset"
            ? "确认重置"
            : subConfirm?.type === "rotate"
              ? "确认轮换"
              : "确认删除"
        }
        destructive={subConfirm?.type !== "reset"}
        busy={subConfirmBusy}
        onConfirm={handleSubConfirmAction}
      />

      <ConfirmDialog
        open={Boolean(deleteGroupTarget)}
        onOpenChange={(o) => !o && setDeleteGroupTarget(null)}
        title="删除规则分组"
        description={`确定删除规则分组「${deleteGroupTarget?.name || ""}」吗？`}
        confirmLabel="确认删除"
        destructive
        busy={deletingGroup}
        onConfirm={handleDeleteGroup}
      />

      <ConfirmDialog
        open={Boolean(deleteTplTarget)}
        onOpenChange={(o) => !o && setDeleteTplTarget(null)}
        title="删除规则模板"
        description={`确定删除规则模板「${deleteTplTarget?.name || ""}」吗？`}
        confirmLabel="确认删除"
        destructive
        busy={deletingTpl}
        onConfirm={handleDeleteTemplate}
      />
    </PageFrame>
  );
}
