import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtBytes, fmtDate, fmtRelative, safeUrl } from "@/lib/format";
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
} from "@/components/ui";
import {
  ArchiveBoxIcon,
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  CertificateIcon,
  CheckCircleIcon,
  ClockCounterClockwiseIcon,
  GlobeHemisphereWestIcon,
  LockKeyIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  ShieldCheckIcon,
  ShieldWarningIcon,
  TrashIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";

// ============================================================================
// Types matching server/routes/openlucky.mjs & server/routes/gateway.mjs
// ============================================================================

interface OpenLuckyGroup {
  id: string;
  name: string;
  position: number;
}

interface OpenLuckyWebRule {
  id: string;
  name: string;
  domain: string;
  listener: string; // 'default' | 'home'
  target: string;
  certificateId: string;
  groupId: string;
  enabled: boolean;
  httpsRedirect: boolean;
  preserveHost: boolean;
  sanitizeLanAuthHeader: boolean;
  viaWaf?: boolean;
  wafRegistered?: boolean;
  wafRealUpstream?: string;
  anomalyHits24h?: number;
  options?: Record<string, unknown>;
}

interface OpenLuckyPairedDomain {
  domain: string;
  groupId: string;
  groupName: string;
  defaultRule: OpenLuckyWebRule | null;
  homeRule: OpenLuckyWebRule | null;
  allEnabled: boolean;
  certificateId: string;
  certName: string;
  certDaysLeft: number | null;
}

interface OpenLuckySite {
  domain: string;
  name: string;
  target: string;
  groupId: string;
  certificateId: string;
  publicEnabled: boolean;
  lanEnabled: boolean;
  revision: string;
  splitTargets: boolean;
  publicRule: OpenLuckyWebRule | null;
  lanRule: OpenLuckyWebRule | null;
}

interface OpenLuckyCertificate {
  id: string;
  name: string;
  domains: string[];
  issuer: string;
  state: string;
  autoRenew: boolean;
  imported: boolean;
  expiresAt: string;
  daysLeft: number | null;
  lastAttempt: string;
}

interface OpenLuckyBackup {
  filename: string;
  createdAt: string;
  reason: string;
  sizeBytes: number;
}

interface WafRoute {
  listener: string;
  domain: string;
  realUpstream: string;
}

interface WafStatus {
  mode: string;
  status: string;
  engine: string;
  wafMode: "blocking" | "detection" | "unknown" | string;
  publicUrl: string;
  defaultUpstream: string;
  homeUpstream: string;
  syncEnabled?: boolean;
  protectedCount: number;
  routes: WafRoute[];
  message?: string;
}

interface CertPolicy {
  certAutoRenewEnabled: boolean;
  certRenewBeforeDays: number;
}

interface OpenLuckyOverviewResponse {
  mode: string;
  status: "connected" | "demo" | "unconfigured" | "error" | string;
  message?: string;
  publicUrl?: string;
  groups: OpenLuckyGroup[];
  webRules: OpenLuckyWebRule[];
  pairedDomains: OpenLuckyPairedDomain[];
  sites: OpenLuckySite[];
  certificates: OpenLuckyCertificate[];
  backups: OpenLuckyBackup[];
  waf: WafStatus | null;
  certPolicy: CertPolicy;
  summary: {
    rulesTotal: number;
    rulesEnabled: number;
    domainsTotal: number;
    certsTotal: number;
    certsExpiringSoon: number;
    ddnsTotal: number;
  };
}

type GatewayAuthMode = "gateway" | "oidc" | "direct";

interface GatewayRoute {
  domain: string;
  serviceName: string;
  upstreamUrl: string;
  authMode: GatewayAuthMode;
  tlsInsecure: boolean;
  useLanAutologin: boolean;
  icon: string;
  enabled: boolean;
  createdAt?: string;
  updatedAt?: string;
}

interface GatewayRoutesResponse {
  routes: GatewayRoute[];
  gatewayUpstreamUrl: string;
  cookieDomain: string;
  lanAutologinUrl: string;
  lanAutologinConfigured: boolean;
}

interface AutoRenewCheckResult {
  ok: boolean;
  beforeDays: number;
  checked: number;
  renewed: Array<{ id: string; name: string }>;
  skipped: Array<{ id: string; name: string; reason: string }>;
  failed: Array<{ id: string; name: string; error: string }>;
  error?: string;
}

interface SiteRowModel {
  domain: string;
  name: string;
  groupId: string;
  groupName: string;
  certificateId: string;
  certName: string;
  certDaysLeft: number | null;
  revision: string;
  publicEnabled: boolean;
  lanEnabled: boolean;
  splitTargets: boolean;
  target: string;
  defaultRule: OpenLuckyWebRule | null;
  homeRule: OpenLuckyWebRule | null;
  wafRule: OpenLuckyWebRule | null;
  viaWaf: boolean;
  wafRegistered: boolean;
  wafRealUpstream: string;
  anomalyHits24h: number;
  gatewayRoute: GatewayRoute | null;
}

const NONE_SENTINEL = "__none__";

function getConnectionStatusBadge(status?: string): {
  tone: "success" | "info" | "secondary" | "destructive";
  label: string;
} {
  switch (status) {
    case "connected":
      return { tone: "success", label: "已连接" };
    case "demo":
      return { tone: "info", label: "演示模式" };
    case "error":
      return { tone: "destructive", label: "连接异常" };
    default:
      return { tone: "secondary", label: "未配置" };
  }
}

function getWafModeLabel(waf?: WafStatus | null): string {
  if (!waf || waf.status === "unconfigured" || waf.mode === "unconfigured") return "未启用";
  if (waf.wafMode === "blocking") return "拦截模式 (blocking)";
  if (waf.wafMode === "detection") return "仅检测 (detection)";
  return waf.wafMode || "未知";
}

function getGatewayAuthBadge(route: GatewayRoute | null): {
  label: string;
  variant: "info" | "success" | "secondary" | "outline";
} {
  if (!route || !route.enabled) {
    return { label: "未接管", variant: "outline" };
  }
  switch (route.authMode) {
    case "gateway":
      return { label: "gateway", variant: "info" };
    case "oidc":
      return { label: "oidc", variant: "success" };
    default:
      return { label: "direct", variant: "secondary" };
  }
}

function getCertExpiryBadge(daysLeft: number | null): {
  label: string;
  status: "success" | "warning" | "destructive" | "secondary";
} {
  if (daysLeft === null || daysLeft === undefined) {
    return { label: "未知到期", status: "secondary" };
  }
  if (daysLeft <= 0) {
    return { label: `已过期 ${Math.abs(daysLeft)} 天`, status: "destructive" };
  }
  if (daysLeft <= 14) {
    return { label: `剩余 ${daysLeft} 天`, status: "warning" };
  }
  return { label: `剩余 ${daysLeft} 天`, status: "success" };
}

export function OpenLuckyView() {
  const { pushToast } = useApp();

  // Core data state
  const [overview, setOverview] = useState<OpenLuckyOverviewResponse | null>(null);
  const [wafStatus, setWafStatus] = useState<WafStatus | null>(null);
  const [gatewayMeta, setGatewayMeta] = useState<GatewayRoutesResponse | null>(null);
  const [backups, setBackups] = useState<OpenLuckyBackup[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");

  // Navigation & filters
  const [activeTab, setActiveTab] = useState<"sites" | "certificates" | "backups">("sites");
  const [searchQuery, setSearchQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [wafFilter, setWafFilter] = useState<"all" | "waf" | "anomaly">("all");

  // Busy maps for per-row actions
  const [togglingSiteKeys, setTogglingSiteKeys] = useState<Record<string, boolean>>({});
  const [togglingWafIds, setTogglingWafIds] = useState<Record<string, boolean>>({});
  const [togglingCertIds, setTogglingCertIds] = useState<Record<string, boolean>>({});
  const [renewingCertIds, setRenewingCertIds] = useState<Record<string, boolean>>({});

  // Global Cert Policy form
  const [policyEnabled, setPolicyEnabled] = useState(true);
  const [policyBeforeDays, setPolicyBeforeDays] = useState("15");
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [checkingAutoRenew, setCheckingAutoRenew] = useState(false);
  const [autoRenewResult, setAutoRenewResult] = useState<AutoRenewCheckResult | null>(null);

  // Backups state
  const [backupReason, setBackupReason] = useState("");
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [loadingBackups, setLoadingBackups] = useState(false);

  // Add / Edit Site & Rule Dialog
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorIsNew, setEditorIsNew] = useState(true);
  const [editorMode, setEditorMode] = useState<"site" | "rule">("site");
  const [editingRow, setEditingRow] = useState<SiteRowModel | null>(null);
  const [editingRuleId, setEditingRuleId] = useState<string>("");

  // Site / Rule form fields
  const [formDomain, setFormDomain] = useState("");
  const [formName, setFormName] = useState("");
  const [formGroupId, setFormGroupId] = useState(NONE_SENTINEL);
  const [formCertId, setFormCertId] = useState(NONE_SENTINEL);
  const [formTarget, setFormTarget] = useState("");
  const [formPublicEnabled, setFormPublicEnabled] = useState(true);
  const [formLanEnabled, setFormLanEnabled] = useState(true);

  // Rule-level form fields (for POST /api/openlucky/web or PUT /api/openlucky/web/:id)
  const [formListener, setFormListener] = useState<"both" | "default" | "home">("both");
  const [formHomeTarget, setFormHomeTarget] = useState("");
  const [formRuleEnabled, setFormRuleEnabled] = useState(true);
  const [formHttpsRedirect, setFormHttpsRedirect] = useState(true);
  const [formPreserveHost, setFormPreserveHost] = useState(true);
  const [formSanitizeLanHeader, setFormSanitizeLanHeader] = useState(true);

  // Gateway route fields synced inside Add/Edit Dialog
  const [formGwConfigured, setFormGwConfigured] = useState(false);
  const [formGwAuthMode, setFormGwAuthMode] = useState<GatewayAuthMode>("gateway");
  const [formGwUpstream, setFormGwUpstream] = useState("");
  const [formGwServiceName, setFormGwServiceName] = useState("");
  const [formGwTlsInsecure, setFormGwTlsInsecure] = useState(false);
  const [formGwLanAutologin, setFormGwLanAutologin] = useState(false);
  const [formGwEnabled, setFormGwEnabled] = useState(true);

  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState("");

  // WAF fallbackTarget Dialog (when disabling/enabling WAF cannot infer real upstream)
  const [wafFallbackCtx, setWafFallbackCtx] = useState<{
    rule: OpenLuckyWebRule;
    enableWaf: boolean;
    message: string;
  } | null>(null);
  const [wafFallbackTarget, setWafFallbackTarget] = useState("");
  const [wafFallbackSaving, setWafFallbackSaving] = useState(false);

  // Delete ConfirmDialog
  const [deleteTarget, setDeleteTarget] = useState<{
    domain: string;
    rules: OpenLuckyWebRule[];
    hasGatewayRoute: boolean;
    label: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchAll = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setLoadError("");
      try {
        const [ovRes, wafRes, gwRes, bkRes] = await Promise.all([
          apiGet<OpenLuckyOverviewResponse>("/api/openlucky/overview"),
          apiGet<WafStatus>("/api/openlucky/waf").catch(() => null),
          apiGet<GatewayRoutesResponse>("/api/gateway/routes").catch(() => null),
          apiGet<{ backups: OpenLuckyBackup[] }>("/api/openlucky/backups").catch(() => null),
        ]);
        setOverview(ovRes);
        setWafStatus(wafRes || ovRes?.waf || null);
        if (gwRes) setGatewayMeta(gwRes);
        setBackups(Array.isArray(bkRes?.backups) ? bkRes.backups : ovRes?.backups || []);
        if (ovRes?.certPolicy) {
          setPolicyEnabled(Boolean(ovRes.certPolicy.certAutoRenewEnabled));
          setPolicyBeforeDays(String(ovRes.certPolicy.certRenewBeforeDays ?? 15));
        }
      } catch (err: any) {
        const msg = err?.message || "加载 OpenLucky 状态失败";
        setLoadError(msg);
        if (!silent) pushToast(msg, "error");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pushToast]
  );

  const fetchBackupsOnly = useCallback(async () => {
    setLoadingBackups(true);
    try {
      const res = await apiGet<{ backups: OpenLuckyBackup[] }>("/api/openlucky/backups");
      setBackups(Array.isArray(res?.backups) ? res.backups : []);
    } catch (err: any) {
      pushToast(err?.message || "刷新快照列表失败", "error");
    } finally {
      setLoadingBackups(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void fetchAll(false);
  }, [fetchAll]);

  const gatewayRouteMap = useMemo(() => {
    const map = new Map<string, GatewayRoute>();
    for (const r of gatewayMeta?.routes || []) {
      map.set(r.domain.toLowerCase(), r);
    }
    return map;
  }, [gatewayMeta]);

  const groupMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of overview?.groups || []) {
      map.set(g.id, g.name);
    }
    return map;
  }, [overview?.groups]);

  // Merge pairedDomains + sites + gateway routes into unified site rows
  const siteRows = useMemo<SiteRowModel[]>(() => {
    if (!overview) return [];
    const siteByDomain = new Map<string, OpenLuckySite>();
    for (const s of overview.sites || []) {
      if (s?.domain) siteByDomain.set(s.domain.toLowerCase(), s);
    }
    const pairedByDomain = new Map<string, OpenLuckyPairedDomain>();
    for (const p of overview.pairedDomains || []) {
      if (p?.domain) pairedByDomain.set(p.domain.toLowerCase(), p);
    }

    const domains = Array.from(
      new Set([...pairedByDomain.keys(), ...siteByDomain.keys()])
    ).sort((a, b) => a.localeCompare(b));

    return domains.map((domain) => {
      const pair = pairedByDomain.get(domain);
      const site = siteByDomain.get(domain);
      const defaultRule = pair?.defaultRule || site?.publicRule || null;
      const homeRule = pair?.homeRule || site?.lanRule || null;
      const wafRule = defaultRule || homeRule;
      const hits =
        Number(defaultRule?.anomalyHits24h || 0) + Number(homeRule?.anomalyHits24h || 0);
      const groupId = site?.groupId || pair?.groupId || "";
      const groupName =
        pair?.groupName || (groupId ? groupMap.get(groupId) || "未分组" : "未分组");

      return {
        domain,
        name: site?.name || defaultRule?.name || homeRule?.name || domain,
        groupId,
        groupName,
        certificateId: site?.certificateId || pair?.certificateId || "",
        certName: pair?.certName || "",
        certDaysLeft: pair?.certDaysLeft ?? null,
        revision: site?.revision || "",
        publicEnabled: site ? site.publicEnabled : defaultRule?.enabled === true,
        lanEnabled: site ? site.lanEnabled : homeRule?.enabled === true,
        splitTargets: site
          ? site.splitTargets
          : Boolean(defaultRule && homeRule && defaultRule.target !== homeRule.target),
        target: site?.target || defaultRule?.target || homeRule?.target || "",
        defaultRule,
        homeRule,
        wafRule,
        viaWaf: Boolean(wafRule?.viaWaf),
        wafRegistered: Boolean(wafRule?.wafRegistered),
        wafRealUpstream: wafRule?.wafRealUpstream || "",
        anomalyHits24h: hits,
        gatewayRoute: gatewayRouteMap.get(domain) || null,
      };
    });
  }, [overview, groupMap, gatewayRouteMap]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return siteRows.filter((row) => {
      if (groupFilter !== "all") {
        if (groupFilter === NONE_SENTINEL) {
          if (row.groupId) return false;
        } else if (row.groupId !== groupFilter) {
          return false;
        }
      }
      if (wafFilter === "waf" && !row.viaWaf) return false;
      if (wafFilter === "anomaly" && row.anomalyHits24h <= 0) return false;
      if (!q) return true;
      const hay = [
        row.domain,
        row.name,
        row.groupName,
        row.target,
        row.defaultRule?.target,
        row.homeRule?.target,
        row.wafRealUpstream,
        row.gatewayRoute?.authMode,
        row.gatewayRoute?.serviceName,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [siteRows, searchQuery, groupFilter, wafFilter]);

  const kpiStats = useMemo(() => {
    const rulesTotal = overview?.summary?.rulesTotal ?? overview?.webRules?.length ?? 0;
    const rulesEnabled =
      overview?.summary?.rulesEnabled ??
      (overview?.webRules || []).filter((r) => r.enabled).length;
    const domainsTotal = siteRows.length;
    const wafProtected =
      wafStatus?.protectedCount ?? siteRows.filter((r) => r.viaWaf).length;
    const certsTotal = overview?.summary?.certsTotal ?? overview?.certificates?.length ?? 0;
    const certsExpiringSoon =
      overview?.summary?.certsExpiringSoon ??
      (overview?.certificates || []).filter((c) => c.daysLeft !== null && c.daysLeft <= 14).length;
    const totalHits24h = siteRows.reduce((sum, r) => sum + r.anomalyHits24h, 0);
    const affectedDomains = siteRows.filter((r) => r.anomalyHits24h > 0).length;
    return {
      rulesTotal,
      rulesEnabled,
      domainsTotal,
      wafProtected,
      certsTotal,
      certsExpiringSoon,
      totalHits24h,
      affectedDomains,
    };
  }, [overview, siteRows, wafStatus]);

  // ============================================================================
  // Handlers: Site Access Toggles (PATCH /api/openlucky/sites/:domain with 409)
  // ============================================================================

  async function handleToggleSiteAccess(
    row: SiteRowModel,
    side: "publicEnabled" | "lanEnabled",
    checked: boolean
  ) {
    const busyKey = `${row.domain}:${side}`;
    if (togglingSiteKeys[busyKey]) return;
    setTogglingSiteKeys((prev) => ({ ...prev, [busyKey]: true }));
    try {
      await apiPatch(`/api/openlucky/sites/${encodeURIComponent(row.domain)}`, {
        revision: row.revision,
        [side]: checked,
      });
      pushToast(
        `${row.domain} ${side === "publicEnabled" ? "公网访问" : "内网访问"}已${checked ? "开启" : "关闭"}`,
        "success"
      );
      await fetchAll(true);
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 409) {
        pushToast("站点配置已变化 (409)，已自动刷新最新数据，请重试", "warning");
        await fetchAll(true);
      } else {
        pushToast(err?.message || "更新访问开关失败", "error");
      }
    } finally {
      setTogglingSiteKeys((prev) => {
        const next = { ...prev };
        delete next[busyKey];
        return next;
      });
    }
  }

  // ============================================================================
  // Handlers: Zero-Downtime WAF Toggle
  // ============================================================================

  async function executeToggleWaf(
    rule: OpenLuckyWebRule,
    enableWaf: boolean,
    fallbackTarget?: string
  ) {
    if (togglingWafIds[rule.id]) return;
    setTogglingWafIds((prev) => ({ ...prev, [rule.id]: true }));
    try {
      const payload: { enableWaf: boolean; fallbackTarget?: string } = { enableWaf };
      if (fallbackTarget && fallbackTarget.trim()) {
        payload.fallbackTarget = fallbackTarget.trim();
      }
      await apiPost(`/api/openlucky/web/${encodeURIComponent(rule.id)}/toggle-waf`, payload);
      pushToast(
        `${rule.domain} 已${enableWaf ? "零停机接入 WAF 防护" : "平滑切回直连上游"}`,
        "success"
      );
      setWafFallbackCtx(null);
      setWafFallbackTarget("");
      await fetchAll(true);
    } catch (err: any) {
      const msg = String(err?.message || "切换 WAF 状态失败");
      if (
        err instanceof ApiError &&
        err.status === 400 &&
        (msg.includes("fallbackTarget") || msg.includes("真实后端")) &&
        !fallbackTarget
      ) {
        setWafFallbackCtx({ rule, enableWaf, message: msg });
        setWafFallbackTarget(rule.wafRealUpstream || "");
      } else {
        pushToast(msg, "error");
      }
    } finally {
      setTogglingWafIds((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
    }
  }

  async function handleConfirmWafFallback(e: React.FormEvent) {
    e.preventDefault();
    if (!wafFallbackCtx || wafFallbackSaving) return;
    const trimmed = wafFallbackTarget.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      pushToast("请输入合法的 http:// 或 https:// 真实上游地址", "warning");
      return;
    }
    setWafFallbackSaving(true);
    try {
      await executeToggleWaf(wafFallbackCtx.rule, wafFallbackCtx.enableWaf, trimmed);
    } finally {
      setWafFallbackSaving(false);
    }
  }

  // ============================================================================
  // Handlers: Add / Edit Site & Rule Dialog (+ Gateway Route Sync)
  // ============================================================================

  function openCreateDialog() {
    setEditorIsNew(true);
    setEditorMode("site");
    setEditingRow(null);
    setEditingRuleId("");
    setFormDomain("");
    setFormName("");
    setFormGroupId(overview?.groups?.[0]?.id || NONE_SENTINEL);
    setFormCertId(overview?.certificates?.[0]?.id || NONE_SENTINEL);
    setFormTarget("");
    setFormHomeTarget("");
    setFormPublicEnabled(true);
    setFormLanEnabled(true);
    setFormListener("both");
    setFormRuleEnabled(true);
    setFormHttpsRedirect(true);
    setFormPreserveHost(true);
    setFormSanitizeLanHeader(true);

    setFormGwConfigured(false);
    setFormGwAuthMode("gateway");
    setFormGwUpstream("");
    setFormGwServiceName("");
    setFormGwTlsInsecure(false);
    setFormGwLanAutologin(false);
    setFormGwEnabled(true);
    setFormError("");
    setEditorOpen(true);
  }

  function populateRuleForm(rule: OpenLuckyWebRule) {
    setEditingRuleId(rule.id);
    setFormName(rule.name || "");
    setFormDomain(rule.domain || "");
    setFormGroupId(rule.groupId || NONE_SENTINEL);
    setFormCertId(rule.certificateId || NONE_SENTINEL);
    setFormTarget(rule.target || "");
    setFormListener(rule.listener === "home" ? "home" : "default");
    setFormRuleEnabled(rule.enabled !== false);
    setFormHttpsRedirect(rule.httpsRedirect !== false);
    setFormPreserveHost(rule.preserveHost !== false);
    setFormSanitizeLanHeader(rule.sanitizeLanAuthHeader !== false);
  }

  function openEditDialog(row: SiteRowModel) {
    setEditorIsNew(false);
    setEditorMode("site");
    setEditingRow(row);
    setFormDomain(row.domain);
    setFormName(row.name || row.domain);
    setFormGroupId(row.groupId || NONE_SENTINEL);
    setFormCertId(row.certificateId || NONE_SENTINEL);
    setFormTarget(row.viaWaf && row.wafRealUpstream ? row.wafRealUpstream : row.target);
    setFormHomeTarget(row.homeRule?.target || row.target);
    setFormPublicEnabled(row.publicEnabled);
    setFormLanEnabled(row.lanEnabled);

    const firstRule = row.defaultRule || row.homeRule;
    if (firstRule) {
      setEditingRuleId(firstRule.id);
      setFormListener(firstRule.listener === "home" ? "home" : "default");
      setFormRuleEnabled(firstRule.enabled !== false);
      setFormHttpsRedirect(firstRule.httpsRedirect !== false);
      setFormPreserveHost(firstRule.preserveHost !== false);
      setFormSanitizeLanHeader(firstRule.sanitizeLanAuthHeader !== false);
    }

    const gw = row.gatewayRoute;
    setFormGwConfigured(Boolean(gw));
    setFormGwAuthMode(gw?.authMode || "gateway");
    setFormGwUpstream(
      gw?.upstreamUrl || (row.viaWaf && row.wafRealUpstream ? row.wafRealUpstream : row.target)
    );
    setFormGwServiceName(gw?.serviceName || row.name || row.domain);
    setFormGwTlsInsecure(Boolean(gw?.tlsInsecure));
    setFormGwLanAutologin(Boolean(gw?.useLanAutologin));
    setFormGwEnabled(gw ? gw.enabled : true);

    setFormError("");
    setEditorOpen(true);
  }

  function handleSwitchEditorMode(nextMode: "site" | "rule") {
    setEditorMode(nextMode);
    setFormError("");
    if (!editorIsNew && editingRow) {
      if (nextMode === "rule") {
        const rule = editingRow.defaultRule || editingRow.homeRule;
        if (rule) populateRuleForm(rule);
      } else {
        setFormName(editingRow.name || editingRow.domain);
        setFormGroupId(editingRow.groupId || NONE_SENTINEL);
        setFormCertId(editingRow.certificateId || NONE_SENTINEL);
        setFormTarget(
          editingRow.viaWaf && editingRow.wafRealUpstream
            ? editingRow.wafRealUpstream
            : editingRow.target
        );
        setFormPublicEnabled(editingRow.publicEnabled);
        setFormLanEnabled(editingRow.lanEnabled);
      }
    }
  }

  async function syncGatewayRouteForDomain(domain: string, hadExistingGw: boolean) {
    if (formGwConfigured) {
      const upstreamUrl = formGwUpstream.trim() || formTarget.trim();
      if (formGwAuthMode === "gateway" && !/^https?:\/\//i.test(upstreamUrl)) {
        throw new Error("gateway 鉴权模式需要有效的 http:// 或 https:// 网关上游地址");
      }
      await apiPut(`/api/gateway/routes/${encodeURIComponent(domain)}`, {
        serviceName: formGwServiceName.trim() || formName.trim() || domain,
        upstreamUrl: formGwAuthMode === "gateway" ? upstreamUrl : upstreamUrl || "",
        authMode: formGwAuthMode,
        tlsInsecure: formGwTlsInsecure,
        useLanAutologin: formGwLanAutologin,
        enabled: formGwEnabled,
      });
    } else if (hadExistingGw) {
      await apiDelete(`/api/gateway/routes/${encodeURIComponent(domain)}`).catch(() => {});
    }
  }

  async function handleSaveDialog(e: React.FormEvent) {
    e.preventDefault();
    if (formSaving) return;

    const cleanDomain = formDomain.trim().toLowerCase();
    const cleanTarget = formTarget.trim();
    const groupId = formGroupId === NONE_SENTINEL ? "" : formGroupId;
    const certificateId = formCertId === NONE_SENTINEL ? "" : formCertId;

    if (!cleanDomain) {
      setFormError("请输入站点域名");
      return;
    }
    if (!/^https?:\/\//i.test(cleanTarget)) {
      setFormError("上游地址必须以 http:// 或 https:// 开头");
      return;
    }
    if (formGwConfigured && formGwAuthMode === "gateway") {
      const gwUp = formGwUpstream.trim() || cleanTarget;
      if (!/^https?:\/\//i.test(gwUp)) {
        setFormError("gateway 模式下的网关上游地址需为有效 HTTP/HTTPS URL");
        return;
      }
    }

    setFormSaving(true);
    setFormError("");

    try {
      if (editorIsNew) {
        if (editorMode === "site") {
          await apiPost("/api/openlucky/sites", {
            domain: cleanDomain,
            name: formName.trim() || cleanDomain,
            target: cleanTarget,
            groupId,
            certificateId,
            publicEnabled: formPublicEnabled,
            lanEnabled: formLanEnabled,
          });
        } else {
          const homeTarget = formHomeTarget.trim() || cleanTarget;
          if (formListener === "both" && !/^https?:\/\//i.test(homeTarget)) {
            setFormError("内网目标地址必须以 http:// 或 https:// 开头");
            setFormSaving(false);
            return;
          }
          await apiPost("/api/openlucky/web", {
            name: formName.trim() || cleanDomain,
            domain: cleanDomain,
            listener: formListener,
            target: cleanTarget,
            defaultTarget: cleanTarget,
            homeTarget,
            groupId,
            certificateId,
            enabled: formRuleEnabled,
            httpsRedirect: formHttpsRedirect,
            preserveHost: formPreserveHost,
            sanitizeLanAuthHeader: formSanitizeLanHeader,
          });
        }
        await syncGatewayRouteForDomain(cleanDomain, false);
        pushToast(`已创建 ${cleanDomain}`, "success");
      } else if (editingRow) {
        if (editorMode === "site") {
          const sitePatch: Record<string, unknown> = {
            revision: editingRow.revision,
            name: formName.trim() || editingRow.domain,
            groupId,
            certificateId,
            publicEnabled: formPublicEnabled,
            lanEnabled: formLanEnabled,
          };
          // Only overwrite target if user changed it and site is not currently proxied via WAF
          if (!editingRow.viaWaf && cleanTarget !== editingRow.target) {
            sitePatch.target = cleanTarget;
          }
          await apiPatch(
            `/api/openlucky/sites/${encodeURIComponent(editingRow.domain)}`,
            sitePatch
          );
        } else {
          if (!editingRuleId) {
            setFormError("未选中要编辑的反代规则");
            setFormSaving(false);
            return;
          }
          await apiPut(`/api/openlucky/web/${encodeURIComponent(editingRuleId)}`, {
            name: formName.trim() || editingRow.domain,
            domain: cleanDomain,
            listener: formListener,
            target: cleanTarget,
            groupId,
            certificateId,
            enabled: formRuleEnabled,
            httpsRedirect: formHttpsRedirect,
            preserveHost: formPreserveHost,
            sanitizeLanAuthHeader: formSanitizeLanHeader,
          });
        }
        await syncGatewayRouteForDomain(editingRow.domain, Boolean(editingRow.gatewayRoute));
        pushToast(`已保存 ${editingRow.domain} 配置`, "success");
      }

      setEditorOpen(false);
      await fetchAll(true);
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 409) {
        setFormError("站点配置在外部已发生变更 (409)，已自动刷新列表，请关闭弹窗后重试。");
        pushToast("配置冲突 (409)，已重新加载最新状态", "warning");
        await fetchAll(true);
      } else {
        setFormError(err?.message || "保存配置失败");
      }
    } finally {
      setFormSaving(false);
    }
  }

  // ============================================================================
  // Handlers: Delete Web Rule(s)
  // ============================================================================

  function openDeleteSiteConfirm(row: SiteRowModel) {
    const rules = [row.defaultRule, row.homeRule].filter(Boolean) as OpenLuckyWebRule[];
    if (rules.length === 0) return;
    setDeleteTarget({
      domain: row.domain,
      rules,
      hasGatewayRoute: Boolean(row.gatewayRoute),
      label:
        rules.length > 1
          ? `${row.domain}（共 ${rules.length} 条公网/内网反代规则）`
          : `${row.domain}（${rules[0].listener === "home" ? "内网" : "公网"}规则）`,
    });
  }

  function openDeleteSingleRuleConfirm(rule: OpenLuckyWebRule) {
    setDeleteTarget({
      domain: rule.domain,
      rules: [rule],
      hasGatewayRoute: false,
      label: `${rule.domain} · ${rule.listener === "home" ? "内网 (home)" : "公网 (default)"} 规则`,
    });
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      for (const rule of deleteTarget.rules) {
        await apiDelete(`/api/openlucky/web/${encodeURIComponent(rule.id)}`);
      }
      if (deleteTarget.hasGatewayRoute) {
        await apiDelete(
          `/api/gateway/routes/${encodeURIComponent(deleteTarget.domain)}`
        ).catch(() => {});
      }
      pushToast(`已删除 ${deleteTarget.label}（写入前已自动快照备份）`, "success");
      setDeleteTarget(null);
      setEditorOpen(false);
      await fetchAll(true);
    } catch (err: any) {
      pushToast(err?.message || "删除规则失败", "error");
    } finally {
      setDeleting(false);
    }
  }

  // ============================================================================
  // Handlers: SSL Certificates Policy / Toggle / Renew
  // ============================================================================

  async function handleSaveCertPolicy(e: React.FormEvent) {
    e.preventDefault();
    if (savingPolicy) return;
    const days = Math.min(60, Math.max(3, Math.round(Number(policyBeforeDays) || 15)));
    setSavingPolicy(true);
    try {
      const res = await apiPatch<{ ok: boolean; certPolicy: CertPolicy }>(
        "/api/openlucky/certificates/policy",
        {
          certAutoRenewEnabled: policyEnabled,
          certRenewBeforeDays: days,
        }
      );
      setPolicyEnabled(Boolean(res?.certPolicy?.certAutoRenewEnabled ?? policyEnabled));
      setPolicyBeforeDays(String(res?.certPolicy?.certRenewBeforeDays ?? days));
      pushToast(`证书续期策略已保存（提前 ${days} 天）`, "success");
      await fetchAll(true);
    } catch (err: any) {
      pushToast(err?.message || "保存证书策略失败", "error");
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleAutoRenewCheck() {
    if (checkingAutoRenew) return;
    const days = Math.min(60, Math.max(3, Math.round(Number(policyBeforeDays) || 15)));
    setCheckingAutoRenew(true);
    setAutoRenewResult(null);
    try {
      const res = await apiPost<AutoRenewCheckResult>(
        "/api/openlucky/certificates/auto-renew-check",
        { beforeDays: days, force: false }
      );
      setAutoRenewResult(res);
      pushToast(
        `巡检完成：检查 ${res.checked} 个，续期 ${res.renewed.length} 个，跳过 ${res.skipped.length} 个，失败 ${res.failed.length} 个`,
        res.failed.length > 0 ? "warning" : "success"
      );
      await fetchAll(true);
    } catch (err: any) {
      pushToast(err?.message || "执行自动续期检测失败", "error");
    } finally {
      setCheckingAutoRenew(false);
    }
  }

  async function handleToggleCertAutoRenew(cert: OpenLuckyCertificate, checked: boolean) {
    if (togglingCertIds[cert.id]) return;
    setTogglingCertIds((prev) => ({ ...prev, [cert.id]: true }));
    try {
      await apiPut(`/api/openlucky/certificates/${encodeURIComponent(cert.id)}`, {
        autoRenew: checked,
      });
      pushToast(`证书 ${cert.name || cert.id} 自动续期已${checked ? "开启" : "关闭"}`, "success");
      await fetchAll(true);
    } catch (err: any) {
      pushToast(err?.message || "更新证书自动续期开关失败", "error");
    } finally {
      setTogglingCertIds((prev) => {
        const next = { ...prev };
        delete next[cert.id];
        return next;
      });
    }
  }

  async function handleRenewCertNow(cert: OpenLuckyCertificate) {
    if (renewingCertIds[cert.id]) return;
    setRenewingCertIds((prev) => ({ ...prev, [cert.id]: true }));
    try {
      await apiPost(`/api/openlucky/certificates/${encodeURIComponent(cert.id)}/renew`, {});
      pushToast(`已触发证书 ${cert.name || cert.id} 续期`, "success");
      await fetchAll(true);
    } catch (err: any) {
      pushToast(err?.message || "触发证书续期失败", "error");
    } finally {
      setRenewingCertIds((prev) => {
        const next = { ...prev };
        delete next[cert.id];
        return next;
      });
    }
  }

  // ============================================================================
  // Handlers: Config Snapshot Backup
  // ============================================================================

  async function handleCreateBackup() {
    if (creatingBackup) return;
    setCreatingBackup(true);
    try {
      const res = await apiPost<{ ok: boolean; backupFile: string; sizeBytes: number }>(
        "/api/openlucky/backup",
        { reason: backupReason.trim() || "manual" }
      );
      setBackupReason("");
      pushToast(
        `快照已保存：${res.backupFile} (${fmtBytes(res.sizeBytes)})`,
        "success"
      );
      await fetchBackupsOnly();
    } catch (err: any) {
      pushToast(err?.message || "创建配置备份失败", "error");
    } finally {
      setCreatingBackup(false);
    }
  }

  const connBadge = getConnectionStatusBadge(overview?.status);
  const wafConfigured = Boolean(
    wafStatus && wafStatus.status !== "unconfigured" && wafStatus.mode !== "unconfigured"
  );

  return (
    <PageFrame>
      <PageHeader
        title="反代与证书"
        description="统一管理 OpenLucky 反代站点、公网/内网入口开关、零停机 WAF 防护、SSL 证书续期与配置快照。"
        badge={<StatusPill status={connBadge.tone} label={connBadge.label} />}
        actions={
          <>
            {overview?.publicUrl && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open(safeUrl(overview.publicUrl), "_blank", "noopener,noreferrer")
                }
              >
                <ArrowSquareOutIcon size={15} />
                打开 OpenLucky
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              busy={refreshing}
              onClick={() => void fetchAll(true)}
            >
              <ArrowsClockwiseIcon size={15} />
              刷新
            </Button>
            <Button
              size="sm"
              disabled={overview?.status === "unconfigured"}
              onClick={openCreateDialog}
            >
              <PlusIcon size={15} />
              新建站点 / 规则
            </Button>
          </>
        }
      />

      {loadError && !overview && (
        <Alert variant="destructive">
          <AlertTitle>加载失败</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{loadError}</span>
            <Button variant="outline" size="xs" onClick={() => void fetchAll(false)}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {overview?.status === "error" && overview.message && (
        <Alert variant="destructive">
          <AlertTitle>OpenLucky 接口暂不可用</AlertTitle>
          <AlertDescription>{overview.message}</AlertDescription>
        </Alert>
      )}

      {overview?.status === "unconfigured" && (
        <Alert>
          <AlertTitle>OpenLucky 尚未配置</AlertTitle>
          <AlertDescription>
            请在环境变量或系统设置中配置 OPENLUCKY_URL 与认证凭据后刷新本页。历史配置快照仍可在「配置快照备份」标签页查看。
          </AlertDescription>
        </Alert>
      )}

      {/* KPI Strip */}
      {loading && !overview ? (
        <LoadingGrid count={4} />
      ) : (
        <KpiStrip columns={4}>
          <KpiCard
            label="反代站点 / 规则"
            value={`${kpiStats.domainsTotal} / ${kpiStats.rulesTotal}`}
            hint={`已启用 ${kpiStats.rulesEnabled} 条规则`}
            tone={kpiStats.rulesEnabled > 0 ? "info" : "default"}
            icon={<GlobeHemisphereWestIcon size={18} />}
            onClick={() => setActiveTab("sites")}
          />
          <KpiCard
            label="WAF 防护站点"
            value={kpiStats.wafProtected}
            hint={`模式：${getWafModeLabel(wafStatus)}`}
            tone={
              !wafConfigured
                ? "default"
                : wafStatus?.wafMode === "blocking"
                  ? "success"
                  : "warning"
            }
            icon={<ShieldCheckIcon size={18} />}
            onClick={() => setActiveTab("sites")}
          />
          <KpiCard
            label="SSL 证书"
            value={kpiStats.certsTotal}
            hint={
              kpiStats.certsExpiringSoon > 0
                ? `${kpiStats.certsExpiringSoon} 个即将到期 (≤14天)`
                : "全部证书有效期正常"
            }
            tone={kpiStats.certsExpiringSoon > 0 ? "warning" : "success"}
            icon={<CertificateIcon size={18} />}
            onClick={() => setActiveTab("certificates")}
          />
          <KpiCard
            label="24h 拦截 / 异常"
            value={kpiStats.totalHits24h}
            hint={
              kpiStats.affectedDomains > 0
                ? `涉及 ${kpiStats.affectedDomains} 个站点域名`
                : "近 24 小时无拦截或异常命中"
            }
            tone={kpiStats.totalHits24h > 0 ? "destructive" : "default"}
            icon={<ShieldWarningIcon size={18} />}
            onClick={() => {
              setActiveTab("sites");
              if (kpiStats.totalHits24h > 0) setWafFilter("anomaly");
            }}
          />
        </KpiStrip>
      )}

      {/* 3 Main Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(v: any) => {
          if (v === "sites" || v === "certificates" || v === "backups") {
            setActiveTab(v);
            if (v === "backups") void fetchBackupsOnly();
          }
        }}
      >
        <TabsList>
          <TabsTrigger value="sites" className="gap-1.5">
            <GlobeHemisphereWestIcon size={15} />
            <span>站点与反代规则</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {siteRows.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="certificates" className="gap-1.5">
            <CertificateIcon size={15} />
            <span>SSL 证书</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {overview?.certificates?.length ?? 0}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="backups" className="gap-1.5">
            <ArchiveBoxIcon size={15} />
            <span>配置快照备份</span>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {backups.length}
            </Badge>
          </TabsTrigger>
        </TabsList>

        {/* ================================================================ */}
        {/* Tab 1: Sites & Reverse Proxy Rules                               */}
        {/* ================================================================ */}
        <TabsContent value="sites" className="mt-3 space-y-3">
          <ToolbarBar
            left={
              <>
                <div className="relative w-full sm:w-72">
                  <MagnifyingGlassIcon
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    value={searchQuery}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSearchQuery(e.target.value)
                    }
                    placeholder="搜索域名、站点名称、上游目标…"
                    className="pl-9"
                  />
                </div>
                <div className="w-44">
                  <Select
                    value={groupFilter}
                    onValueChange={(v: any) => setGroupFilter(String(v || "all"))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="全部分组" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="all">全部分组</SelectItem>
                        {(overview?.groups || []).map((g) => (
                          <SelectItem key={g.id} value={g.id}>
                            {g.name}
                          </SelectItem>
                        ))}
                        <SelectItem value={NONE_SENTINEL}>未分组</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <SegmentedControl
                  size="sm"
                  value={wafFilter}
                  onValueChange={(v: any) => {
                    if (v === "all" || v === "waf" || v === "anomaly") setWafFilter(v);
                  }}
                >
                  <SegmentedControlItem value="all">全部</SegmentedControlItem>
                  <SegmentedControlItem value="waf">已开启 WAF</SegmentedControlItem>
                  <SegmentedControlItem value="anomaly">24h 有异常</SegmentedControlItem>
                </SegmentedControl>
              </>
            }
            right={
              wafConfigured ? (
                <StatusPill
                  status={wafStatus?.wafMode === "blocking" ? "success" : "warning"}
                  label={`WAF · ${wafStatus?.wafMode === "blocking" ? "blocking" : wafStatus?.wafMode || "detection"}`}
                />
              ) : (
                <StatusPill status="secondary" label="WAF 未配置" />
              )
            }
          />

          <SectionCard flush>
            {loading && !overview ? (
              <div className="p-4">
                <LoadingGrid count={4} />
              </div>
            ) : filteredRows.length === 0 ? (
              <EmptyBlock
                icon={<GlobeHemisphereWestIcon size={22} />}
                title={siteRows.length === 0 ? "暂无反代站点" : "没有匹配的站点规则"}
                description={
                  siteRows.length === 0
                    ? "点击右上角「新建站点 / 规则」添加第一个反向代理站点。"
                    : "请调整搜索关键词、分组或筛选条件。"
                }
                action={
                  siteRows.length > 0 ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearchQuery("");
                        setGroupFilter("all");
                        setWafFilter("all");
                      }}
                    >
                      重置筛选
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      disabled={overview?.status === "unconfigured"}
                      onClick={openCreateDialog}
                    >
                      <PlusIcon size={15} />
                      新建站点
                    </Button>
                  )
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[230px]">站点 / 域名</TableHead>
                      <TableHead className="min-w-[220px]">上游目标</TableHead>
                      <TableHead className="min-w-[160px]">公网 / 内网</TableHead>
                      <TableHead className="min-w-[110px]">网关认证</TableHead>
                      <TableHead className="min-w-[130px]">零停机 WAF</TableHead>
                      <TableHead className="w-[110px] text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRows.map((row) => {
                      const gwBadge = getGatewayAuthBadge(row.gatewayRoute);
                      const pubBusy = Boolean(togglingSiteKeys[`${row.domain}:publicEnabled`]);
                      const lanBusy = Boolean(togglingSiteKeys[`${row.domain}:lanEnabled`]);
                      const wafRule = row.wafRule;
                      const wafBusy = Boolean(wafRule && togglingWafIds[wafRule.id]);
                      const displayTarget =
                        row.viaWaf && row.wafRealUpstream ? row.wafRealUpstream : row.target;

                      return (
                        <TableRow key={row.domain}>
                          <TableCell>
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-xs font-medium text-foreground">
                                  {row.domain}
                                </span>
                                {row.anomalyHits24h > 0 && (
                                  <Badge variant="destructive" className="tabular-nums">
                                    24h {row.anomalyHits24h}
                                  </Badge>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                <span className="max-w-[180px] truncate">{row.name}</span>
                                <Badge variant="secondary">{row.groupName}</Badge>
                                {row.certDaysLeft !== null && row.certDaysLeft <= 14 && (
                                  <Badge
                                    variant={row.certDaysLeft <= 0 ? "destructive" : "warning"}
                                    className="tabular-nums"
                                  >
                                    证书 {row.certDaysLeft <= 0 ? "过期" : `${row.certDaysLeft}天`}
                                  </Badge>
                                )}
                              </div>
                            </div>
                          </TableCell>

                          <TableCell>
                            <div className="space-y-1 font-mono text-xs">
                              {row.splitTargets && row.defaultRule && row.homeRule ? (
                                <>
                                  <div className="flex items-center gap-1.5 text-foreground">
                                    <Badge variant="outline" className="px-1 py-0 text-[10px]">
                                      公网
                                    </Badge>
                                    <span className="max-w-[200px] truncate">
                                      {row.defaultRule.viaWaf && row.defaultRule.wafRealUpstream
                                        ? row.defaultRule.wafRealUpstream
                                        : row.defaultRule.target}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5 text-muted-foreground">
                                    <Badge variant="outline" className="px-1 py-0 text-[10px]">
                                      内网
                                    </Badge>
                                    <span className="max-w-[200px] truncate">
                                      {row.homeRule.target}
                                    </span>
                                  </div>
                                </>
                              ) : (
                                <div className="max-w-[240px] truncate text-foreground">
                                  {displayTarget || "—"}
                                </div>
                              )}
                              {row.viaWaf && (
                                <div className="text-[11px] text-muted-foreground">
                                  经由 WAF 入口转发 ({wafRule?.target})
                                </div>
                              )}
                            </div>
                          </TableCell>

                          <TableCell>
                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 text-xs text-foreground">
                                <Switch
                                  size="sm"
                                  checked={row.publicEnabled}
                                  disabled={pubBusy}
                                  onCheckedChange={(checked: boolean) =>
                                    void handleToggleSiteAccess(row, "publicEnabled", checked)
                                  }
                                />
                                <span>公网</span>
                              </label>
                              <label className="inline-flex items-center gap-1.5 text-xs text-foreground">
                                <Switch
                                  size="sm"
                                  checked={row.lanEnabled}
                                  disabled={lanBusy}
                                  onCheckedChange={(checked: boolean) =>
                                    void handleToggleSiteAccess(row, "lanEnabled", checked)
                                  }
                                />
                                <span>内网</span>
                              </label>
                            </div>
                          </TableCell>

                          <TableCell>
                            <div className="flex flex-col items-start gap-1">
                              <Badge variant={gwBadge.variant} className="font-mono">
                                {gwBadge.label}
                              </Badge>
                              {row.gatewayRoute?.useLanAutologin && (
                                <span className="text-[11px] text-muted-foreground">
                                  内网免登
                                </span>
                              )}
                            </div>
                          </TableCell>

                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Switch
                                size="sm"
                                checked={row.viaWaf}
                                disabled={!wafConfigured || !wafRule || wafBusy}
                                onCheckedChange={(checked: boolean) => {
                                  if (wafRule) void executeToggleWaf(wafRule, checked);
                                }}
                              />
                              <span className="text-xs text-muted-foreground">
                                {wafBusy
                                  ? "切换中…"
                                  : row.viaWaf
                                    ? row.wafRegistered
                                      ? "防护中"
                                      : "待同步"
                                    : "直连"}
                              </span>
                            </div>
                          </TableCell>

                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                title="编辑站点与规则"
                                onClick={() => openEditDialog(row)}
                              >
                                <PencilSimpleIcon size={15} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                title="删除站点规则"
                                onClick={() => openDeleteSiteConfirm(row)}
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

        {/* ================================================================ */}
        {/* Tab 2: SSL Certificates                                          */}
        {/* ================================================================ */}
        <TabsContent value="certificates" className="mt-3 space-y-4">
          <SectionCard
            title="全局自动续期策略"
            description="调度器将按提前天数自动巡检已启用自动续期的证书，并在续期写入前自动创建配置快照。"
            action={
              <Button
                variant="outline"
                size="sm"
                busy={checkingAutoRenew}
                disabled={overview?.status === "unconfigured"}
                onClick={() => void handleAutoRenewCheck()}
              >
                <ArrowsClockwiseIcon size={15} />
                立即检测续期
              </Button>
            }
          >
            <form
              onSubmit={handleSaveCertPolicy}
              className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"
            >
              <div className="flex flex-wrap items-center gap-6">
                <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
                  <Switch
                    checked={policyEnabled}
                    onCheckedChange={(checked: boolean) => setPolicyEnabled(checked)}
                  />
                  <span>启用全局自动续期</span>
                </label>

                <div className="flex items-center gap-2">
                  <Label htmlFor="cert-before-days" className="shrink-0 text-xs text-muted-foreground">
                    到期前提前续期（天）
                  </Label>
                  <Input
                    id="cert-before-days"
                    type="number"
                    min={3}
                    max={60}
                    value={policyBeforeDays}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setPolicyBeforeDays(e.target.value)
                    }
                    className="w-24 font-mono tabular-nums"
                  />
                </div>
              </div>

              <Button type="submit" size="sm" busy={savingPolicy}>
                <CheckCircleIcon size={15} />
                保存策略
              </Button>
            </form>

            {autoRenewResult && (
              <div className="mt-4">
                <Alert variant={autoRenewResult.failed.length > 0 ? "destructive" : "default"}>
                  <AlertTitle>最近一次续期巡检结果</AlertTitle>
                  <AlertDescription className="text-xs">
                    共检查 {autoRenewResult.checked} 张证书（阈值 ≤ {autoRenewResult.beforeDays} 天）：
                    成功续期 {autoRenewResult.renewed.length} 张，跳过 {autoRenewResult.skipped.length} 张，
                    失败 {autoRenewResult.failed.length} 张。
                    {autoRenewResult.failed.length > 0 && (
                      <span className="ml-1">
                        失败详情：{autoRenewResult.failed.map((f) => `${f.name}(${f.error})`).join("；")}
                      </span>
                    )}
                  </AlertDescription>
                </Alert>
              </div>
            )}
          </SectionCard>

          <SectionCard flush title="证书列表" description="支持单证书自动续期开关与手动即时续期。">
            {loading && !overview ? (
              <div className="p-4">
                <LoadingGrid count={3} />
              </div>
            ) : (overview?.certificates || []).length === 0 ? (
              <EmptyBlock
                icon={<CertificateIcon size={22} />}
                title="暂无 SSL 证书"
                description="尚未从 OpenLucky 读取到托管证书记录。"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[180px]">证书名称</TableHead>
                      <TableHead className="min-w-[220px]">覆盖域名</TableHead>
                      <TableHead className="min-w-[120px]">签发机构</TableHead>
                      <TableHead className="min-w-[170px]">有效期 / 到期时间</TableHead>
                      <TableHead className="min-w-[110px]">自动续期</TableHead>
                      <TableHead className="w-[120px] text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(overview?.certificates || []).map((cert) => {
                      const exp = getCertExpiryBadge(cert.daysLeft);
                      const isToggling = Boolean(togglingCertIds[cert.id]);
                      const isRenewing = Boolean(renewingCertIds[cert.id]);
                      return (
                        <TableRow key={cert.id}>
                          <TableCell>
                            <div className="space-y-0.5">
                              <div className="text-sm font-medium text-foreground">
                                {cert.name || cert.id}
                              </div>
                              <div className="font-mono text-[11px] text-muted-foreground">
                                {cert.id}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {cert.domains.length > 0 ? (
                                cert.domains.map((d) => (
                                  <Badge key={d} variant="outline" className="font-mono text-[11px]">
                                    {d}
                                  </Badge>
                                ))
                              ) : (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {cert.issuer || "—"}
                            {cert.imported && (
                              <Badge variant="secondary" className="ml-1.5">
                                导入
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="space-y-1">
                              <StatusPill status={exp.status} label={exp.label} />
                              <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                {fmtDate(cert.expiresAt)}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Switch
                              size="sm"
                              checked={cert.autoRenew}
                              disabled={isToggling}
                              onCheckedChange={(checked: boolean) =>
                                void handleToggleCertAutoRenew(cert, checked)
                              }
                            />
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="outline"
                              size="xs"
                              busy={isRenewing}
                              onClick={() => void handleRenewCertNow(cert)}
                            >
                              <ArrowsClockwiseIcon size={13} />
                              立即续期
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
        {/* Tab 3: Config Snapshot Backups                                   */}
        {/* ================================================================ */}
        <TabsContent value="backups" className="mt-3 space-y-3">
          <ToolbarBar
            left={
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={backupReason}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setBackupReason(e.target.value)
                  }
                  placeholder="可选：快照备注原因（默认 manual）"
                  className="w-64"
                />
                <span className="text-xs text-muted-foreground">
                  每次修改站点、切换 WAF 或续期证书前均会自动保留一份回滚快照（最多保留 30 份）。
                </span>
              </div>
            }
            right={
              <>
                <Button
                  variant="outline"
                  size="sm"
                  busy={loadingBackups}
                  onClick={() => void fetchBackupsOnly()}
                >
                  <ArrowsClockwiseIcon size={15} />
                  刷新快照
                </Button>
                <Button
                  size="sm"
                  busy={creatingBackup}
                  disabled={overview?.status === "unconfigured"}
                  onClick={() => void handleCreateBackup()}
                >
                  <ArchiveBoxIcon size={15} />
                  立即备份配置
                </Button>
              </>
            }
          />

          <SectionCard flush>
            {backups.length === 0 ? (
              <EmptyBlock
                icon={<ClockCounterClockwiseIcon size={22} />}
                title="暂无配置快照"
                description="点击「立即备份配置」导出当前 OpenLucky 规则与证书配置快照。"
                action={
                  <Button
                    size="sm"
                    disabled={overview?.status === "unconfigured"}
                    onClick={() => void handleCreateBackup()}
                  >
                    <ArchiveBoxIcon size={15} />
                    立即备份配置
                  </Button>
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[300px]">快照文件名</TableHead>
                      <TableHead className="min-w-[160px]">触发原因</TableHead>
                      <TableHead className="min-w-[180px]">创建时间</TableHead>
                      <TableHead className="w-[110px] text-right">文件大小</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {backups.map((bk) => (
                      <TableRow key={bk.filename}>
                        <TableCell className="font-mono text-xs text-foreground">
                          {bk.filename}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className="font-mono text-[11px]">
                            {bk.reason}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground tabular-nums">
                          <span className="font-mono text-foreground">{fmtDate(bk.createdAt)}</span>
                          <span className="ml-2">{fmtRelative(bk.createdAt)}</span>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {fmtBytes(bk.sizeBytes)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </SectionCard>
        </TabsContent>
      </Tabs>

      {/* ================================================================== */}
      {/* Add / Edit Site & Rule Dialog (+ Gateway Route Sync)               */}
      {/* ================================================================== */}
      <Dialog
        open={editorOpen}
        onOpenChange={(open: boolean) => {
          if (!open && !formSaving) setEditorOpen(false);
        }}
      >
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>
              {editorIsNew ? "新建反代站点 / 规则" : `编辑站点 · ${editingRow?.domain}`}
            </DialogTitle>
            <DialogDescription>
              支持站点级双端同步配置与单条规则微调，并可同步维护 Service Gateway 认证路由。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveDialog}>
            <DialogBody className="max-h-[70vh] space-y-4 overflow-y-auto">
              {formError && (
                <Alert variant="destructive">
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl
                  size="sm"
                  value={editorMode}
                  onValueChange={(v: any) => {
                    if (v === "site" || v === "rule") handleSwitchEditorMode(v);
                  }}
                >
                  <SegmentedControlItem value="site">
                    {editorIsNew ? "标准站点（公网+内网）" : "站点统一配置"}
                  </SegmentedControlItem>
                  <SegmentedControlItem value="rule">
                    {editorIsNew ? "高级规则（可分流/单端）" : "单条规则微调"}
                  </SegmentedControlItem>
                </SegmentedControl>

                {!editorIsNew && editorMode === "rule" && editingRow && (
                  <div className="flex items-center gap-1.5">
                    {editingRow.defaultRule && (
                      <Button
                        type="button"
                        size="xs"
                        variant={editingRuleId === editingRow.defaultRule.id ? "default" : "outline"}
                        onClick={() => populateRuleForm(editingRow.defaultRule!)}
                      >
                        公网规则 (default)
                      </Button>
                    )}
                    {editingRow.homeRule && (
                      <Button
                        type="button"
                        size="xs"
                        variant={editingRuleId === editingRow.homeRule.id ? "default" : "outline"}
                        onClick={() => populateRuleForm(editingRow.homeRule!)}
                      >
                        内网规则 (home)
                      </Button>
                    )}
                    {editingRuleId && (
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive-outline"
                        onClick={() => {
                          const targetRule =
                            editingRow.defaultRule?.id === editingRuleId
                              ? editingRow.defaultRule
                              : editingRow.homeRule;
                          if (targetRule) openDeleteSingleRuleConfirm(targetRule);
                        }}
                      >
                        删除此条规则
                      </Button>
                    )}
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ol-domain">站点域名 *</Label>
                  <Input
                    id="ol-domain"
                    value={formDomain}
                    readOnly={!editorIsNew && editorMode === "site"}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setFormDomain(e.target.value)
                    }
                    placeholder="例如：app.example.com"
                    className="font-mono"
                    spellCheck={false}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ol-name">显示名称</Label>
                  <Input
                    id="ol-name"
                    value={formName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setFormName(e.target.value)
                    }
                    placeholder="例如：家庭相册 / NAS 控制台"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>所属分组</Label>
                  <Select
                    value={formGroupId}
                    onValueChange={(v: any) => setFormGroupId(String(v || NONE_SENTINEL))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择分组" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value={NONE_SENTINEL}>不指定分组</SelectItem>
                        {(overview?.groups || []).map((g) => (
                          <SelectItem key={g.id} value={g.id}>
                            {g.name}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>关联 SSL 证书</Label>
                  <Select
                    value={formCertId}
                    onValueChange={(v: any) => setFormCertId(String(v || NONE_SENTINEL))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择证书" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value={NONE_SENTINEL}>自动匹配 / 不指定</SelectItem>
                        {(overview?.certificates || []).map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name || c.id}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {editorMode === "site" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="ol-target">后端服务地址 *</Label>
                    <Input
                      id="ol-target"
                      value={formTarget}
                      disabled={!editorIsNew && Boolean(editingRow?.viaWaf)}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setFormTarget(e.target.value)
                      }
                      placeholder="例如：http://10.0.0.20:5000"
                      className="font-mono"
                      spellCheck={false}
                    />
                    {!editorIsNew && editingRow?.viaWaf && (
                      <p className="text-[11px] text-muted-foreground">
                        当前站点正经由 WAF 转发，如需修改真实上游地址请先关闭 WAF 或切换至「单条规则微调」。
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-6 pt-1">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
                      <Switch
                        size="sm"
                        checked={formPublicEnabled}
                        onCheckedChange={(checked: boolean) => setFormPublicEnabled(checked)}
                      />
                      <span>开启公网访问 (default)</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
                      <Switch
                        size="sm"
                        checked={formLanEnabled}
                        onCheckedChange={(checked: boolean) => setFormLanEnabled(checked)}
                      />
                      <span>开启内网访问 (home)</span>
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>监听入口 (Listener)</Label>
                      <Select
                        value={formListener}
                        onValueChange={(v: any) => {
                          if (v === "both" || v === "default" || v === "home") {
                            setFormListener(v);
                          }
                        }}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="选择监听入口" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            {editorIsNew && <SelectItem value="both">双端同时创建 (default + home)</SelectItem>}
                            <SelectItem value="default">公网入口 (default)</SelectItem>
                            <SelectItem value="home">内网入口 (home)</SelectItem>
                          </SelectList>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="ol-rule-target">
                        {editorIsNew && formListener === "both" ? "公网目标地址 *" : "上游目标地址 *"}
                      </Label>
                      <Input
                        id="ol-rule-target"
                        value={formTarget}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setFormTarget(e.target.value)
                        }
                        placeholder="http://10.0.0.20:5000"
                        className="font-mono"
                        spellCheck={false}
                      />
                    </div>
                  </div>

                  {editorIsNew && formListener === "both" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="ol-home-target">内网目标地址（留空则与公网相同）</Label>
                      <Input
                        id="ol-home-target"
                        value={formHomeTarget}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setFormHomeTarget(e.target.value)
                        }
                        placeholder="例如：http://10.0.0.20:5001"
                        className="font-mono"
                        spellCheck={false}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                      <Switch
                        size="sm"
                        checked={formRuleEnabled}
                        onCheckedChange={(checked: boolean) => setFormRuleEnabled(checked)}
                      />
                      <span>启用规则</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                      <Switch
                        size="sm"
                        checked={formHttpsRedirect}
                        onCheckedChange={(checked: boolean) => setFormHttpsRedirect(checked)}
                      />
                      <span>强制 HTTPS 跳转</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                      <Switch
                        size="sm"
                        checked={formPreserveHost}
                        onCheckedChange={(checked: boolean) => setFormPreserveHost(checked)}
                      />
                      <span>透传 Host 头</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                      <Switch
                        size="sm"
                        checked={formSanitizeLanHeader}
                        onCheckedChange={(checked: boolean) => setFormSanitizeLanHeader(checked)}
                      />
                      <span>公网清洗内网绕过头</span>
                    </label>
                  </div>
                </>
              )}

              <Separator />

              {/* Gateway Route Sync Section */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <LockKeyIcon size={15} className="text-muted-foreground" />
                    <span className="text-sm font-medium text-foreground">
                      网关认证路由（Service Gateway）
                    </span>
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <Switch
                      size="sm"
                      checked={formGwConfigured}
                      onCheckedChange={(checked: boolean) => {
                        setFormGwConfigured(checked);
                        if (checked && !formGwUpstream && formTarget) {
                          setFormGwUpstream(formTarget);
                        }
                        if (checked && !formGwServiceName && (formName || formDomain)) {
                          setFormGwServiceName(formName || formDomain);
                        }
                      }}
                    />
                    <span>同步配置网关路由</span>
                  </label>
                </div>

                {formGwConfigured && (
                  <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label>认证模式 (authMode)</Label>
                        <Select
                          value={formGwAuthMode}
                          onValueChange={(v: any) => {
                            if (v === "gateway" || v === "oidc" || v === "direct") {
                              setFormGwAuthMode(v);
                            }
                          }}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="选择认证模式" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              <SelectItem value="gateway">gateway — 网关统一鉴权反代</SelectItem>
                              <SelectItem value="oidc">oidc — 应用原生 OIDC 登录</SelectItem>
                              <SelectItem value="direct">direct — 直连放行</SelectItem>
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="gw-service-name">网关服务名称</Label>
                        <Input
                          id="gw-service-name"
                          value={formGwServiceName}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setFormGwServiceName(e.target.value)
                          }
                          placeholder="例如：NAS 控制台"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="gw-upstream">
                        网关上游地址 {formGwAuthMode === "gateway" ? "*" : "（可选）"}
                      </Label>
                      <Input
                        id="gw-upstream"
                        value={formGwUpstream}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setFormGwUpstream(e.target.value)
                        }
                        placeholder="例如：http://10.0.0.20:5000"
                        className="font-mono"
                        spellCheck={false}
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-5">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                        <Switch
                          size="sm"
                          checked={formGwEnabled}
                          onCheckedChange={(checked: boolean) => setFormGwEnabled(checked)}
                        />
                        <span>启用网关路由</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                        <Switch
                          size="sm"
                          checked={formGwTlsInsecure}
                          onCheckedChange={(checked: boolean) => setFormGwTlsInsecure(checked)}
                        />
                        <span>忽略上游自签名证书</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                        <Switch
                          size="sm"
                          checked={formGwLanAutologin}
                          onCheckedChange={(checked: boolean) => setFormGwLanAutologin(checked)}
                        />
                        <span>启用内网自动登录</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={formSaving}
                onClick={() => setEditorOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" busy={formSaving}>
                {editorIsNew ? "创建并保存" : "保存更改"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* WAF Fallback Target Dialog                                         */}
      {/* ================================================================== */}
      <Dialog
        open={Boolean(wafFallbackCtx)}
        onOpenChange={(open: boolean) => {
          if (!open && !wafFallbackSaving) setWafFallbackCtx(null);
        }}
      >
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <WarningCircleIcon size={18} className="text-warning-soft-foreground" />
              请指定真实上游地址
            </DialogTitle>
            <DialogDescription>
              {wafFallbackCtx?.message ||
                "WAF 路由表中未记录该域名的真实后端地址，请提供 fallbackTarget 以完成安全切换。"}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmWafFallback}>
            <DialogBody className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="waf-fallback-target">真实上游地址 (fallbackTarget) *</Label>
                <Input
                  id="waf-fallback-target"
                  value={wafFallbackTarget}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setWafFallbackTarget(e.target.value)
                  }
                  placeholder="例如：http://10.0.0.20:8080"
                  className="font-mono"
                  spellCheck={false}
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={wafFallbackSaving}
                onClick={() => setWafFallbackCtx(null)}
              >
                取消
              </Button>
              <Button type="submit" busy={wafFallbackSaving}>
                确认并切换 WAF
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* Delete ConfirmDialog                                               */}
      {/* ================================================================== */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open: boolean) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title="确认删除反代规则"
        description={
          <span>
            确定要删除 <span className="font-mono font-medium">{deleteTarget?.label}</span> 吗？
            删除前会自动导出配置快照以便回滚
            {deleteTarget?.hasGatewayRoute ? "，并同步移除该域名的网关路由配置。" : "。"}
          </span>
        }
        confirmLabel={deleting ? "删除中…" : "确认删除"}
        destructive
        busy={deleting}
        onConfirm={handleConfirmDelete}
      />
    </PageFrame>
  );
}
