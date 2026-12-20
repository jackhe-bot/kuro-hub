import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, apiGet, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtLatency, fmtTimeShort, safeUrl } from "@/lib/format";
import type { PortalData, PortalService, PortalStatusResponse } from "@/lib/types";
import {
  ConfirmDialog,
  EmptyBlock,
  KpiCard,
  KpiStrip,
  LoadingGrid,
  PageFrame,
  PageHeader,
  SectionCard,
  ToolbarBar,
} from "@/components/page-kit";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  Checkbox,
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
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectList,
  SelectTrigger,
  SelectValue,
  Separator,
  Switch,
  cn,
} from "@/components/ui";
import {
  ArrowDownIcon,
  ArrowSquareOutIcon,
  ArrowUpIcon,
  ArrowsClockwiseIcon,
  CheckCircleIcon,
  CompassIcon,
  DownloadSimpleIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  ImageIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  PushPinIcon,
  ShieldCheckIcon,
  SparkleIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react";

interface PortalGroup {
  id: string;
  name: string;
}

interface PortalServiceExtended extends PortalService {
  useBackendProxy?: boolean;
  proxyDomain?: string;
}

interface PortalState {
  revision: number;
  groups: PortalGroup[];
  services: PortalServiceExtended[];
  sourceWarning?: string;
}

interface GatewayRoute {
  domain: string;
  serviceName?: string;
  upstreamUrl?: string;
  authMode?: "gateway" | "oidc" | "direct" | string;
  enabled?: boolean;
  icon?: string;
}

interface IconHubItem {
  slug: string;
  name: string;
  category: string;
  url: string;
  legacyUrl?: string;
  builtin?: boolean;
}

interface OpenLuckyPairedDomain {
  domain: string;
  groupName?: string;
  defaultRule?: { name?: string; target?: string } | null;
  homeRule?: { name?: string; target?: string } | null;
}

const DEFAULT_PORTAL: PortalState = {
  revision: 0,
  groups: [{ id: "default", name: "常用服务" }],
  services: [],
};

const SUBDOMAIN_ICON_ALIASES: Record<string, string[]> = {
  auth: ["authentik"],
  bitwarden: ["vaultwarden", "bitwarden"],
  code: ["vscode", "code-server"],
  fn: ["fnos"],
  git: ["folder-gitea", "gitea"],
  kuro: ["kuro-hub", "homenet-hub"],
  homenet: ["kuro-hub", "homenet-hub"],
  istore: ["istoreos"],
  lucky: ["lucky", "openlucky"],
  monitor: ["vps-monitor"],
  pt: ["pt-accelerator"],
  qb: ["qbittorrent"],
  router: ["asus"],
  adguard: ["adguard"],
};

function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeHost(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withScheme);
    return u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  } catch {
    return s
      .replace(/^https?:\/\//i, "")
      .split(/[/:?#]/)[0]
      .replace(/\.$/, "")
      .toLowerCase();
  }
}

function hostDisplayFromHref(href?: string | null): string {
  try {
    return new URL(String(href || "")).host;
  } catch {
    return String(href || "");
  }
}

function monogramFor(name?: string | null): string {
  const clean = String(name || "?").trim();
  if (!clean) return "?";
  const ascii = clean.replace(/[^a-zA-Z0-9]/g, "");
  if (ascii.length >= 2) return ascii.slice(0, 2).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function findBestIconMatch(
  icons: IconHubItem[],
  opts: { name?: string; domain?: string }
): IconHubItem | null {
  if (!icons.length) return null;
  const bySlug = new Map<string, IconHubItem>();
  const byName = new Map<string, IconHubItem>();
  for (const ic of icons) {
    const s = String(ic.slug || "").trim().toLowerCase();
    const n = String(ic.name || "").trim().toLowerCase();
    if (s && !bySlug.has(s)) bySlug.set(s, ic);
    if (n && !byName.has(n)) byName.set(n, ic);
  }

  const host = normalizeHost(opts.domain);
  const candidates: string[] = [];
  if (host) {
    const parts = host.split(".").filter(Boolean);
    const sub = parts[0] || "";
    if (sub) {
      candidates.push(sub);
      if (SUBDOMAIN_ICON_ALIASES[sub]) candidates.push(...SUBDOMAIN_ICON_ALIASES[sub]);
    }
    if (parts.length >= 3 && parts[1]) {
      candidates.push(parts[1]);
    }
  }

  const cleanTitle = String(opts.name || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:cn|home|内网|外网)\s*[/\-·]\s*/i, "")
    .trim();
  if (cleanTitle) {
    candidates.push(cleanTitle);
    const firstWord = cleanTitle.split(/[\s/·-]+/)[0];
    if (firstWord) {
      candidates.push(firstWord);
      if (SUBDOMAIN_ICON_ALIASES[firstWord]) {
        candidates.push(...SUBDOMAIN_ICON_ALIASES[firstWord]);
      }
    }
  }

  for (const key of candidates) {
    if (!key) continue;
    if (bySlug.has(key)) return bySlug.get(key) || null;
    if (byName.has(key)) return byName.get(key) || null;
  }

  const tokens = candidates.filter((k) => k && k.length >= 3);
  for (const tok of tokens) {
    const found = icons.find((ic) => {
      const s = String(ic.slug || "").toLowerCase();
      const n = String(ic.name || "").toLowerCase();
      return (s && (s.includes(tok) || tok.includes(s))) || (n && (n.includes(tok) || tok.includes(n)));
    });
    if (found) return found;
  }
  return null;
}

function ServiceIconThumb({
  src,
  name,
  size = "md",
}: {
  src?: string;
  name: string;
  size?: "sm" | "md";
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const boxClass = size === "sm" ? "size-7 rounded-md text-[11px]" : "size-10 rounded-lg text-xs";

  if (!src || failed) {
    return (
      <div
        className={cn(
          "flex shrink-0 items-center justify-center border border-border bg-muted font-semibold text-muted-foreground select-none",
          boxClass
        )}
      >
        {monogramFor(name)}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden border border-border bg-muted/40 p-1.5",
        boxClass
      )}
    >
      <img
        src={src}
        alt={name}
        loading="lazy"
        onError={() => setFailed(true)}
        className="size-full object-contain"
      />
    </div>
  );
}

export function HomepageView() {
  const { isPluginEnabled, pushToast } = useApp();

  const iconhubEnabled = isPluginEnabled("iconhub");
  const openluckyEnabled = isPluginEnabled("openlucky");
  const gatewayEnabled = isPluginEnabled("gateway");

  const [portal, setPortal] = useState<PortalState>(DEFAULT_PORTAL);
  const [icons, setIcons] = useState<IconHubItem[]>([]);
  const [gatewayRoutes, setGatewayRoutes] = useState<GatewayRoute[]>([]);
  const [pairedDomains, setPairedDomains] = useState<OpenLuckyPairedDomain[]>([]);
  const [statuses, setStatuses] = useState<Record<string, { online: boolean; latencyMs: number | null }>>({});
  const [statusCheckedAt, setStatusCheckedAt] = useState<string>("");
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [statusChecking, setStatusChecking] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [dismissedWarning, setDismissedWarning] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("all");
  const [pinnedOnly, setPinnedOnly] = useState(false);

  // Service Editor Dialog
  const [serviceDialogOpen, setServiceDialogOpen] = useState(false);
  const [editingService, setEditingService] = useState<PortalServiceExtended | null>(null);
  const [svcName, setSvcName] = useState("");
  const [svcHref, setSvcHref] = useState("");
  const [svcGroupId, setSvcGroupId] = useState("default");
  const [svcDescription, setSvcDescription] = useState("");
  const [svcIcon, setSvcIcon] = useState("");
  const [svcPinned, setSvcPinned] = useState(true);
  const [svcFormError, setSvcFormError] = useState("");
  const [iconPickerSearch, setIconPickerSearch] = useState("");

  // Group Dialog (create / rename)
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<PortalGroup | null>(null);
  const [groupNameInput, setGroupNameInput] = useState("");
  const [groupFormError, setGroupFormError] = useState("");

  // Import from OpenLucky Dialog
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [importSearch, setImportSearch] = useState("");
  const [importSelected, setImportSelected] = useState<Set<string>>(new Set());
  const [importTargetGroup, setImportTargetGroup] = useState("__auto__");
  const [importPinned, setImportPinned] = useState(true);
  const [importRefreshing, setImportRefreshing] = useState(false);

  // Confirm Dialogs
  const [deleteServiceTarget, setDeleteServiceTarget] = useState<PortalServiceExtended | null>(null);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<PortalGroup | null>(null);

  const fetchStatuses = useCallback(
    async (forceRefresh = false) => {
      setStatusChecking(true);
      try {
        const endpoint = forceRefresh ? "/api/portal/status?refresh=1" : "/api/portal/status";
        const res = await apiGet<PortalStatusResponse>(endpoint);
        if (res && typeof res.statuses === "object" && res.statuses !== null) {
          setStatuses(res.statuses);
        }
        if (res?.checkedAt) setStatusCheckedAt(res.checkedAt);
        setStatusLoaded(true);
        if (forceRefresh) {
          pushToast("服务连通性探测已刷新", "success");
        }
      } catch (err: any) {
        if (forceRefresh) {
          pushToast(err?.message || "探测服务状态失败", "error");
        }
      } finally {
        setStatusChecking(false);
      }
    },
    [pushToast]
  );

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setLoadError("");
      }
      const [pRes, iRes, gwRes, olRes] = await Promise.allSettled([
        apiGet<PortalData>("/api/portal"),
        iconhubEnabled ? apiGet<{ icons?: IconHubItem[] }>("/api/iconhub/icons") : Promise.resolve(null),
        gatewayEnabled ? apiGet<{ routes?: GatewayRoute[] }>("/api/gateway/routes") : Promise.resolve(null),
        openluckyEnabled
          ? apiGet<{ pairedDomains?: OpenLuckyPairedDomain[]; webRules?: any[] }>("/api/openlucky/overview")
          : Promise.resolve(null),
      ]);

      if (pRes.status === "fulfilled" && pRes.value) {
        const raw = pRes.value;
        const groups: PortalGroup[] =
          Array.isArray(raw.groups) && raw.groups.length > 0
            ? raw.groups
            : [{ id: "default", name: "常用服务" }];
        setPortal({
          revision: Number.isInteger(raw.revision) ? (raw.revision as number) : 0,
          groups,
          services: Array.isArray(raw.services) ? (raw.services as PortalServiceExtended[]) : [],
          sourceWarning: raw.sourceWarning || "",
        });
        setLoadError("");
      } else if (pRes.status === "rejected") {
        const msg = pRes.reason?.message || "加载门户服务配置失败";
        setLoadError(msg);
        if (!silent) pushToast(msg, "error");
      }

      if (iRes.status === "fulfilled" && Array.isArray(iRes.value?.icons)) {
        setIcons(iRes.value.icons);
      }

      if (gwRes.status === "fulfilled" && Array.isArray(gwRes.value?.routes)) {
        setGatewayRoutes(gwRes.value.routes);
      }

      if (olRes.status === "fulfilled" && olRes.value) {
        const rawPairs = Array.isArray(olRes.value.pairedDomains) ? olRes.value.pairedDomains : [];
        const cleanPairs: OpenLuckyPairedDomain[] = [];
        for (const p of rawPairs) {
          const dom = normalizeHost(p?.domain);
          if (!dom || dom.includes("*")) continue;
          cleanPairs.push({ ...p, domain: dom });
        }
        setPairedDomains(cleanPairs);
      }

      setLoading(false);
    },
    [gatewayEnabled, iconhubEnabled, openluckyEnabled, pushToast]
  );

  useEffect(() => {
    void loadAll(false);
    void fetchStatuses(false);
  }, [loadAll, fetchStatuses]);

  const persistPortal = useCallback(
    async (
      nextGroups: PortalGroup[],
      nextServices: PortalServiceExtended[],
      successMsg?: string
    ): Promise<boolean> => {
      setSaving(true);
      try {
        const saved = await apiPut<PortalData>("/api/portal", {
          revision: portal.revision,
          groups: nextGroups,
          services: nextServices,
        });
        setPortal({
          revision: Number.isInteger(saved.revision) ? (saved.revision as number) : portal.revision + 1,
          groups: Array.isArray(saved.groups) && saved.groups.length ? saved.groups : nextGroups,
          services: Array.isArray(saved.services) ? (saved.services as PortalServiceExtended[]) : nextServices,
          sourceWarning: "",
        });
        if (successMsg) pushToast(successMsg, "success");
        return true;
      } catch (err: any) {
        if (err instanceof ApiError && err.status === 409) {
          pushToast("配置已在其他页面更新，已自动重新加载最新配置，请重试操作", "warning");
          await loadAll(true);
          return false;
        }
        pushToast(err?.message || "保存门户配置失败", "error");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [loadAll, portal.revision, pushToast]
  );

  // Derived maps & KPIs
  const gatewayByDomain = useMemo(() => {
    const map = new Map<string, GatewayRoute>();
    for (const rt of gatewayRoutes) {
      const host = normalizeHost(rt.domain);
      if (host) map.set(host, rt);
    }
    return map;
  }, [gatewayRoutes]);

  const existingHostsSet = useMemo(() => {
    const set = new Set<string>();
    for (const svc of portal.services) {
      const host = normalizeHost(svc.href);
      if (host) set.add(host);
    }
    return set;
  }, [portal.services]);

  const kpiStats = useMemo(() => {
    const total = portal.services.length;
    let online = 0;
    let offline = 0;
    let pinned = 0;
    let gatewayProtected = 0;
    for (const svc of portal.services) {
      if (svc.pinned) pinned += 1;
      const st = statuses[svc.id];
      if (st?.online === true) online += 1;
      else if (st?.online === false) offline += 1;
      const host = normalizeHost(svc.href);
      const gw = host ? gatewayByDomain.get(host) : undefined;
      if (gw && gw.enabled && gw.authMode === "gateway") {
        gatewayProtected += 1;
      }
    }
    return { total, online, offline, pinned, gatewayProtected };
  }, [gatewayByDomain, portal.services, statuses]);

  const hasActiveFilters = Boolean(searchQuery.trim() || groupFilter !== "all" || pinnedOnly);

  const filteredServices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return portal.services.filter((svc) => {
      if (groupFilter !== "all" && svc.groupId !== groupFilter) return false;
      if (pinnedOnly && !svc.pinned) return false;
      if (!q) return true;
      const host = normalizeHost(svc.href);
      const hay = [svc.name, svc.href, host, svc.description].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
  }, [groupFilter, pinnedOnly, portal.services, searchQuery]);

  const servicesByGroup = useMemo(() => {
    const map = new Map<string, PortalServiceExtended[]>();
    for (const g of portal.groups) map.set(g.id, []);
    for (const svc of filteredServices) {
      const gid = map.has(svc.groupId || "") ? (svc.groupId as string) : portal.groups[0]?.id || "default";
      const list = map.get(gid);
      if (list) list.push(svc);
      else map.set(gid, [svc]);
    }
    return map;
  }, [filteredServices, portal.groups]);

  const visibleGroups = useMemo(() => {
    return portal.groups.filter((g) => {
      if (groupFilter !== "all" && g.id !== groupFilter) return false;
      if (searchQuery.trim() || pinnedOnly) {
        return (servicesByGroup.get(g.id)?.length || 0) > 0;
      }
      return true;
    });
  }, [groupFilter, pinnedOnly, portal.groups, searchQuery, servicesByGroup]);

  const filteredPickerIcons = useMemo(() => {
    const q = iconPickerSearch.trim().toLowerCase();
    if (!q) return icons;
    return icons.filter((ic) =>
      [ic.name, ic.slug, ic.category].filter(Boolean).join(" ").toLowerCase().includes(q)
    );
  }, [iconPickerSearch, icons]);

  // Handlers — Pin Toggle
  async function handleTogglePin(svc: PortalServiceExtended) {
    if (saving) return;
    const nextPinned = !svc.pinned;
    const nextServices = portal.services.map((s) =>
      s.id === svc.id ? { ...s, pinned: nextPinned } : s
    );
    await persistPortal(
      portal.groups,
      nextServices,
      nextPinned ? `已将「${svc.name}」置顶到工作台首页` : `已取消「${svc.name}」首页置顶`
    );
  }

  // Handlers — Group CRUD & Reorder
  function openCreateGroupDialog() {
    setEditingGroup(null);
    setGroupNameInput("");
    setGroupFormError("");
    setGroupDialogOpen(true);
  }

  function openRenameGroupDialog(group: PortalGroup) {
    setEditingGroup(group);
    setGroupNameInput(group.name);
    setGroupFormError("");
    setGroupDialogOpen(true);
  }

  async function handleSaveGroup(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const name = groupNameInput.trim();
    if (!name) {
      setGroupFormError("请输入分组名称");
      return;
    }
    if (name.length > 40) {
      setGroupFormError("分组名称最多 40 个字符");
      return;
    }
    const duplicate = portal.groups.some(
      (g) => g.name.trim() === name && (!editingGroup || g.id !== editingGroup.id)
    );
    if (duplicate) {
      setGroupFormError("已存在同名分组，请更换名称");
      return;
    }

    let nextGroups: PortalGroup[];
    if (editingGroup) {
      nextGroups = portal.groups.map((g) => (g.id === editingGroup.id ? { ...g, name } : g));
    } else {
      if (portal.groups.length >= 30) {
        setGroupFormError("分组数量已达上限（30 个）");
        return;
      }
      nextGroups = [...portal.groups, { id: genId("grp"), name }];
    }

    const ok = await persistPortal(
      nextGroups,
      portal.services,
      editingGroup ? `分组已重命名为「${name}」` : `已新建分组「${name}」`
    );
    if (ok) setGroupDialogOpen(false);
  }

  async function handleMoveGroup(index: number, direction: -1 | 1) {
    if (saving) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= portal.groups.length) return;
    const nextGroups = [...portal.groups];
    const [moved] = nextGroups.splice(index, 1);
    nextGroups.splice(targetIdx, 0, moved);
    await persistPortal(nextGroups, portal.services, "分组顺序已更新");
  }

  async function handleConfirmDeleteGroup() {
    if (!deleteGroupTarget || saving) return;
    if (portal.groups.length <= 1) {
      pushToast("至少保留一个分组", "warning");
      setDeleteGroupTarget(null);
      return;
    }
    const targetId = deleteGroupTarget.id;
    const nextGroups = portal.groups.filter((g) => g.id !== targetId);
    const fallbackGroupId = nextGroups[0].id;
    const nextServices = portal.services.map((s) =>
      s.groupId === targetId ? { ...s, groupId: fallbackGroupId } : s
    );
    const ok = await persistPortal(
      nextGroups,
      nextServices,
      `已删除分组「${deleteGroupTarget.name}」`
    );
    if (ok) {
      if (groupFilter === targetId) setGroupFilter("all");
      setDeleteGroupTarget(null);
    }
  }

  // Handlers — Service CRUD
  function openCreateServiceDialog(presetGroupId?: string) {
    const validGroup =
      presetGroupId && portal.groups.some((g) => g.id === presetGroupId)
        ? presetGroupId
        : portal.groups[0]?.id || "default";
    setEditingService(null);
    setSvcName("");
    setSvcHref("https://");
    setSvcGroupId(validGroup);
    setSvcDescription("");
    setSvcIcon("");
    setSvcPinned(true);
    setSvcFormError("");
    setIconPickerSearch("");
    setServiceDialogOpen(true);
  }

  function openEditServiceDialog(svc: PortalServiceExtended) {
    setEditingService(svc);
    setSvcName(svc.name || "");
    setSvcHref(svc.href || "");
    setSvcGroupId(
      portal.groups.some((g) => g.id === svc.groupId)
        ? (svc.groupId as string)
        : portal.groups[0]?.id || "default"
    );
    setSvcDescription(svc.description || "");
    setSvcIcon(svc.icon || "");
    setSvcPinned(Boolean(svc.pinned));
    setSvcFormError("");
    setIconPickerSearch("");
    setServiceDialogOpen(true);
  }

  function handleAutoMatchIcon() {
    const matched = findBestIconMatch(icons, { name: svcName, domain: svcHref });
    if (matched) {
      setSvcIcon(matched.url);
      pushToast(`已自动匹配图标「${matched.name}」`, "success");
    } else {
      pushToast("未找到匹配的内置或自定义图标，可手动选择", "warning");
    }
  }

  async function handleSaveService(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;

    const name = svcName.trim();
    const rawHref = svcHref.trim();
    if (!name) {
      setSvcFormError("请输入服务名称");
      return;
    }
    if (name.length > 80) {
      setSvcFormError("服务名称最多 80 个字符");
      return;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawHref);
    } catch {
      setSvcFormError("请输入完整的 http:// 或 https:// 服务地址");
      return;
    }
    if (!["http:", "https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      setSvcFormError("服务地址仅支持不含账号密码的 http(s) 链接");
      return;
    }
    if (!portal.groups.some((g) => g.id === svcGroupId)) {
      setSvcFormError("请选择有效的所属分组");
      return;
    }

    const description = svcDescription.trim().slice(0, 120);
    const nextItem: PortalServiceExtended = {
      ...(editingService ? editingService : {}),
      id: editingService ? editingService.id : genId("svc"),
      name,
      href: parsedUrl.href,
      groupId: svcGroupId,
      icon: svcIcon.trim(),
      pinned: svcPinned,
      ...(description ? { description } : {}),
    };
    if (!description) delete nextItem.description;

    let nextServices: PortalServiceExtended[];
    if (editingService) {
      nextServices = portal.services.map((s) => (s.id === editingService.id ? nextItem : s));
    } else {
      if (portal.services.length >= 300) {
        setSvcFormError("服务数量已达上限（300 项）");
        return;
      }
      nextServices = [...portal.services, nextItem];
    }

    const ok = await persistPortal(
      portal.groups,
      nextServices,
      editingService ? `已更新服务「${name}」` : `已添加服务「${name}」`
    );
    if (ok) {
      setServiceDialogOpen(false);
      void fetchStatuses(true);
    }
  }

  async function handleConfirmDeleteService() {
    if (!deleteServiceTarget || saving) return;
    const nextServices = portal.services.filter((s) => s.id !== deleteServiceTarget.id);
    const ok = await persistPortal(
      portal.groups,
      nextServices,
      `已删除服务「${deleteServiceTarget.name}」`
    );
    if (ok) setDeleteServiceTarget(null);
  }

  // Handlers — Import from OpenLucky
  function openImportDialog() {
    setImportSearch("");
    setImportTargetGroup("__auto__");
    setImportPinned(true);
    const initialSelected = new Set<string>();
    for (const p of pairedDomains) {
      if (!existingHostsSet.has(p.domain)) {
        initialSelected.add(p.domain);
      }
    }
    setImportSelected(initialSelected);
    setImportDialogOpen(true);
  }

  async function handleRefreshPairedDomains() {
    if (!openluckyEnabled) return;
    setImportRefreshing(true);
    try {
      const res = await apiGet<{ pairedDomains?: OpenLuckyPairedDomain[] }>("/api/openlucky/overview");
      const rawPairs = Array.isArray(res?.pairedDomains) ? res.pairedDomains : [];
      const clean = rawPairs
        .map((p) => ({ ...p, domain: normalizeHost(p?.domain) }))
        .filter((p) => Boolean(p.domain) && !p.domain.includes("*"));
      setPairedDomains(clean);
      pushToast(`已刷新反代域名列表（共 ${clean.length} 项）`, "success");
    } catch (err: any) {
      pushToast(err?.message || "读取反代规则失败", "error");
    } finally {
      setImportRefreshing(false);
    }
  }

  const filteredImportDomains = useMemo(() => {
    const q = importSearch.trim().toLowerCase();
    return pairedDomains.filter((p) => {
      if (!q) return true;
      const ruleName = p.defaultRule?.name || p.homeRule?.name || "";
      return [p.domain, ruleName, p.groupName].filter(Boolean).join(" ").toLowerCase().includes(q);
    });
  }, [importSearch, pairedDomains]);

  function toggleImportDomain(domain: string) {
    setImportSelected((prev) => {
      const next = new Set(prev);
      if (next.has(domain)) next.delete(domain);
      else next.add(domain);
      return next;
    });
  }

  async function handleConfirmImport() {
    if (saving || importSelected.size === 0) return;

    const nextGroups = [...portal.groups];
    const nextServices = [...portal.services];
    let added = 0;

    for (const pair of pairedDomains) {
      if (!importSelected.has(pair.domain)) continue;
      if (nextServices.length >= 300) break;

      const name = String(pair.defaultRule?.name || pair.homeRule?.name || pair.domain)
        .trim()
        .slice(0, 80);
      let targetGid = nextGroups[0]?.id || "default";

      if (importTargetGroup === "__auto__") {
        const gName = String(pair.groupName || "常用服务").trim().slice(0, 40) || "常用服务";
        const found = nextGroups.find((g) => g.name === gName);
        if (found) {
          targetGid = found.id;
        } else if (nextGroups.length < 30) {
          const created = { id: genId("grp"), name: gName };
          nextGroups.push(created);
          targetGid = created.id;
        }
      } else if (nextGroups.some((g) => g.id === importTargetGroup)) {
        targetGid = importTargetGroup;
      }

      const gw = gatewayByDomain.get(pair.domain);
      const matchedIcon =
        gw?.icon || findBestIconMatch(icons, { name, domain: pair.domain })?.url || "";

      nextServices.push({
        id: genId("svc"),
        name,
        href: `https://${pair.domain}/`,
        groupId: targetGid,
        icon: matchedIcon,
        pinned: importPinned,
      });
      added += 1;
    }

    if (added === 0) {
      setImportDialogOpen(false);
      return;
    }

    const ok = await persistPortal(nextGroups, nextServices, `已从反代导入 ${added} 项服务`);
    if (ok) {
      setImportDialogOpen(false);
      void fetchStatuses(true);
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="服务门户"
        description="集中管理自托管服务入口、分组编排、实时连通性探测与网关保护状态。"
        badge={
          statusCheckedAt ? (
            <Badge variant="secondary" className="font-mono text-xs tabular-nums">
              探测于 {fmtTimeShort(statusCheckedAt)}
            </Badge>
          ) : undefined
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={statusChecking}
              onClick={() => void fetchStatuses(true)}
            >
              <ArrowsClockwiseIcon
                size={15}
                className={cn(statusChecking && "animate-spin")}
              />
              刷新探测
            </Button>
            {openluckyEnabled && (
              <Button variant="outline" size="sm" onClick={openImportDialog}>
                <DownloadSimpleIcon size={15} />
                从反代导入
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={openCreateGroupDialog}>
              <FolderPlusIcon size={15} />
              新建分组
            </Button>
            <Button size="sm" onClick={() => openCreateServiceDialog()}>
              <PlusIcon size={15} />
              添加服务
            </Button>
          </>
        }
      />

      {portal.sourceWarning && !dismissedWarning && (
        <Alert variant="warning">
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{portal.sourceWarning}</span>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setDismissedWarning(true)}
            >
              知道了
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <KpiStrip columns={4}>
        <KpiCard
          label="服务总数"
          value={kpiStats.total}
          hint={`${portal.groups.length} 个分组`}
          icon={<CompassIcon size={17} />}
        />
        <KpiCard
          label="在线服务"
          value={statusLoaded ? kpiStats.online : "—"}
          hint={
            statusLoaded
              ? kpiStats.offline > 0
                ? `${kpiStats.offline} 项离线或不可达`
                : "全部探测服务可达"
              : "正在探测连通性…"
          }
          tone={kpiStats.offline > 0 ? "warning" : "success"}
          icon={<CheckCircleIcon size={17} />}
        />
        <KpiCard
          label="已置顶首页"
          value={kpiStats.pinned}
          hint={pinnedOnly ? "当前仅显示置顶项（点击取消）" : "点击筛选已置顶服务"}
          tone="info"
          onClick={() => setPinnedOnly((p) => !p)}
          icon={<PushPinIcon size={17} />}
        />
        <KpiCard
          label="网关保护"
          value={kpiStats.gatewayProtected}
          hint={gatewayEnabled ? "已接入服务网关鉴权" : "服务网关插件未启用"}
          tone="default"
          icon={<ShieldCheckIcon size={17} />}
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
                value={searchQuery}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
                placeholder="搜索服务名称、域名或描述…"
                className="pl-9"
              />
            </div>

            <div className="w-44">
              <Select
                value={groupFilter}
                onValueChange={(val) => setGroupFilter(val || "all")}
                size="sm"
              >
                <SelectTrigger>
                  <SelectValue placeholder="全部分组" />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="all">
                      <SelectItemText>全部分组 ({portal.services.length})</SelectItemText>
                    </SelectItem>
                    {portal.groups.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        <SelectItemText>
                          {g.name} ({portal.services.filter((s) => s.groupId === g.id).length})
                        </SelectItemText>
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground select-none">
              <Switch
                size="sm"
                checked={pinnedOnly}
                onCheckedChange={(checked) => setPinnedOnly(Boolean(checked))}
              />
              <span>仅看已置顶</span>
            </label>
          </>
        }
        right={
          hasActiveFilters ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearchQuery("");
                setGroupFilter("all");
                setPinnedOnly(false);
              }}
            >
              <XIcon size={14} />
              重置筛选 ({filteredServices.length}/{portal.services.length})
            </Button>
          ) : undefined
        }
      />

      {loading ? (
        <LoadingGrid count={8} />
      ) : loadError && portal.services.length === 0 ? (
        <Alert variant="destructive">
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{loadError}</span>
            <Button variant="outline" size="xs" onClick={() => void loadAll(false)}>
              重试加载
            </Button>
          </AlertDescription>
        </Alert>
      ) : portal.services.length === 0 ? (
        <SectionCard>
          <EmptyBlock
            icon={<CompassIcon size={22} />}
            title="暂无服务入口"
            description="你可以手动添加自托管服务卡片，或从 OpenLucky 反向代理规则一键导入。"
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => openCreateServiceDialog()}>
                  <PlusIcon size={15} />
                  添加第一个服务
                </Button>
                {openluckyEnabled && (
                  <Button variant="outline" size="sm" onClick={openImportDialog}>
                    <DownloadSimpleIcon size={15} />
                    从反代导入
                  </Button>
                )}
              </div>
            }
          />
        </SectionCard>
      ) : visibleGroups.length === 0 ? (
        <SectionCard>
          <EmptyBlock
            icon={<MagnifyingGlassIcon size={22} />}
            title="未找到匹配的服务"
            description="尝试更换搜索关键词、切换分组或关闭「仅看已置顶」筛选。"
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchQuery("");
                  setGroupFilter("all");
                  setPinnedOnly(false);
                }}
              >
                重置筛选
              </Button>
            }
          />
        </SectionCard>
      ) : (
        <div className="space-y-6">
          {visibleGroups.map((group) => {
            const groupIdx = portal.groups.findIndex((g) => g.id === group.id);
            const groupServices = servicesByGroup.get(group.id) || [];
            const totalInGroup = portal.services.filter((s) => s.groupId === group.id).length;

            return (
              <section key={group.id} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FolderIcon size={16} className="text-muted-foreground" />
                    <h3 className="text-sm font-semibold tracking-tight text-foreground">
                      {group.name}
                    </h3>
                    <Badge variant="secondary" className="font-mono text-[11px] tabular-nums">
                      {groupServices.length}
                      {groupServices.length !== totalInGroup ? ` / ${totalInGroup}` : ""}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="上移分组"
                      disabled={saving || groupIdx <= 0}
                      onClick={() => void handleMoveGroup(groupIdx, -1)}
                    >
                      <ArrowUpIcon size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="下移分组"
                      disabled={saving || groupIdx < 0 || groupIdx >= portal.groups.length - 1}
                      onClick={() => void handleMoveGroup(groupIdx, 1)}
                    >
                      <ArrowDownIcon size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="重命名分组"
                      disabled={saving}
                      onClick={() => openRenameGroupDialog(group)}
                    >
                      <PencilSimpleIcon size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="在此分组添加服务"
                      disabled={saving}
                      onClick={() => openCreateServiceDialog(group.id)}
                    >
                      <PlusIcon size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title={portal.groups.length <= 1 ? "至少保留一个分组" : "删除分组"}
                      disabled={saving || portal.groups.length <= 1}
                      onClick={() => setDeleteGroupTarget(group)}
                    >
                      <TrashIcon size={14} />
                    </Button>
                  </div>
                </div>

                <Separator />

                {groupServices.length === 0 ? (
                  <div className="flex items-center justify-between rounded-lg border border-dashed border-border px-4 py-5 text-xs text-muted-foreground">
                    <span>该分组暂无服务入口</span>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => openCreateServiceDialog(group.id)}
                    >
                      <PlusIcon size={13} />
                      添加服务
                    </Button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {groupServices.map((svc) => {
                      const host = normalizeHost(svc.href);
                      const displayHost = hostDisplayFromHref(svc.href);
                      const st = statuses[svc.id];
                      const gw = host ? gatewayByDomain.get(host) : undefined;
                      const isGatewayProtected = Boolean(
                        gw && gw.enabled && gw.authMode === "gateway"
                      );
                      const isOidcProtected = Boolean(gw && gw.enabled && gw.authMode === "oidc");

                      return (
                        <Card
                          key={svc.id}
                          size="sm"
                          className="group transition-colors hover:border-foreground/25"
                        >
                          <CardContent className="flex h-full flex-col justify-between gap-3">
                            <div className="space-y-2">
                              <div className="flex items-start gap-3">
                                <ServiceIconThumb src={svc.icon} name={svc.name} />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <a
                                      href={safeUrl(svc.href)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex min-w-0 items-center gap-1 text-sm font-medium text-foreground transition-colors hover:underline"
                                      title={`打开 ${svc.href}`}
                                    >
                                      <span className="truncate">{svc.name}</span>
                                      <ArrowSquareOutIcon
                                        size={13}
                                        className="shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100"
                                      />
                                    </a>
                                  </div>
                                  <div
                                    className="truncate font-mono text-xs text-muted-foreground"
                                    title={svc.href}
                                  >
                                    {displayHost}
                                  </div>
                                </div>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  disabled={saving}
                                  title={svc.pinned ? "取消置顶首页" : "置顶到工作台首页"}
                                  className={cn(
                                    "shrink-0",
                                    svc.pinned
                                      ? "text-foreground"
                                      : "text-muted-foreground opacity-60 hover:opacity-100"
                                  )}
                                  onClick={() => void handleTogglePin(svc)}
                                >
                                  <PushPinIcon
                                    size={14}
                                    weight={svc.pinned ? "fill" : "regular"}
                                  />
                                </Button>
                              </div>

                              {svc.description && (
                                <p
                                  className="line-clamp-2 text-xs text-muted-foreground"
                                  title={svc.description}
                                >
                                  {svc.description}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span
                                  className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
                                  title={
                                    st
                                      ? st.online
                                        ? `在线 · 延迟 ${fmtLatency(st.latencyMs)}`
                                        : "离线或不可达"
                                      : "正在探测在线状态"
                                  }
                                >
                                  <Dot
                                    size="sm"
                                    tone={
                                      st
                                        ? st.online
                                          ? "success"
                                          : "destructive"
                                        : "neutral"
                                    }
                                    variant={st ? "default" : "muted"}
                                  />
                                  <span className="font-mono text-[11px] tabular-nums">
                                    {st
                                      ? st.online
                                        ? fmtLatency(st.latencyMs)
                                        : "离线"
                                      : "探测中"}
                                  </span>
                                </span>

                                {isGatewayProtected && (
                                  <Badge
                                    variant="info"
                                    className="h-5 gap-1 px-1.5 text-[11px]"
                                    title={`已启用服务网关鉴权 (${gw?.upstreamUrl || host})`}
                                  >
                                    <ShieldCheckIcon size={11} weight="fill" />
                                    网关
                                  </Badge>
                                )}

                                {!isGatewayProtected && isOidcProtected && (
                                  <Badge
                                    variant="secondary"
                                    className="h-5 gap-1 px-1.5 text-[11px]"
                                    title="已启用 OIDC 认证"
                                  >
                                    <ShieldCheckIcon size={11} />
                                    OIDC
                                  </Badge>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-0.5">
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  title="编辑服务"
                                  onClick={() => openEditServiceDialog(svc)}
                                >
                                  <PencilSimpleIcon size={14} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  title="删除服务"
                                  onClick={() => setDeleteServiceTarget(svc)}
                                >
                                  <TrashIcon size={14} />
                                </Button>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Service Create / Edit Dialog */}
      <Dialog open={serviceDialogOpen} onOpenChange={setServiceDialogOpen}>
        <DialogContent size="lg">
          <form onSubmit={handleSaveService}>
            <DialogHeader>
              <DialogTitle>{editingService ? "编辑服务入口" : "添加服务入口"}</DialogTitle>
              <DialogDescription>
                配置服务访问链接、所属分组与图标，保存后将同步更新门户导航。
              </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4">
              {svcFormError && (
                <Alert variant="destructive">
                  <AlertDescription>{svcFormError}</AlertDescription>
                </Alert>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="portal-svc-name">服务名称</Label>
                  <Input
                    id="portal-svc-name"
                    value={svcName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSvcName(e.target.value)}
                    placeholder="例如：飞牛 NAS / Emby"
                    maxLength={80}
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>所属分组</Label>
                  <Select
                    value={svcGroupId}
                    onValueChange={(val) => {
                      if (val) setSvcGroupId(val);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择分组" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {portal.groups.map((g) => (
                          <SelectItem key={g.id} value={g.id}>
                            <SelectItemText>{g.name}</SelectItemText>
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="portal-svc-href">服务地址</Label>
                <Input
                  id="portal-svc-href"
                  value={svcHref}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSvcHref(e.target.value)}
                  placeholder="https://service.example.com"
                  className="font-mono"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="portal-svc-desc">简短描述（可选）</Label>
                <Input
                  id="portal-svc-desc"
                  value={svcDescription}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setSvcDescription(e.target.value)
                  }
                  placeholder="最多 120 字，展示在卡片名称下方"
                  maxLength={120}
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2.5">
                <div className="space-y-0.5">
                  <div className="text-sm font-medium text-foreground">置顶到工作台首页</div>
                  <div className="text-xs text-muted-foreground">
                    开启后将在工作台首页快捷服务卡片中优先展示
                  </div>
                </div>
                <Switch
                  checked={svcPinned}
                  onCheckedChange={(checked) => setSvcPinned(Boolean(checked))}
                />
              </div>

              {/* IconHub Picker */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="inline-flex items-center gap-1.5">
                    <ImageIcon size={14} />
                    <span>服务图标</span>
                  </Label>
                  <div className="flex items-center gap-1.5">
                    {icons.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={handleAutoMatchIcon}
                      >
                        <SparkleIcon size={13} />
                        自动匹配
                      </Button>
                    )}
                    {svcIcon && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setSvcIcon("")}
                      >
                        清除图标
                      </Button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2">
                  <ServiceIconThumb src={svcIcon} name={svcName || "服务"} />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-foreground">
                      {svcIcon ? "已选择图标" : "未选择图标（使用首字母占位）"}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {svcIcon || "从下方 IconHub 图标库点击选择"}
                    </div>
                  </div>
                </div>

                {icons.length > 0 ? (
                  <div className="space-y-2">
                    <div className="relative">
                      <MagnifyingGlassIcon
                        size={14}
                        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        value={iconPickerSearch}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setIconPickerSearch(e.target.value)
                        }
                        placeholder="搜索 IconHub 图标名称或 slug…"
                        className="h-8 pl-8 text-xs"
                      />
                    </div>
                    <div className="grid max-h-48 grid-cols-4 gap-1.5 overflow-y-auto rounded-lg border border-border p-2 sm:grid-cols-6">
                      {filteredPickerIcons.map((ic) => {
                        const selected =
                          svcIcon === ic.url ||
                          (Boolean(ic.legacyUrl) && svcIcon === ic.legacyUrl);
                        return (
                          <button
                            key={ic.slug}
                            type="button"
                            onClick={() => setSvcIcon(ic.url)}
                            title={`${ic.name} (${ic.slug})`}
                            className={cn(
                              "flex flex-col items-center gap-1 rounded-md border p-2 text-center transition-colors",
                              selected
                                ? "border-foreground bg-muted text-foreground"
                                : "border-transparent hover:border-border hover:bg-muted/50"
                            )}
                          >
                            <ServiceIconThumb src={ic.url} name={ic.name} size="sm" />
                            <span className="w-full truncate text-[11px] text-muted-foreground">
                              {ic.name}
                            </span>
                          </button>
                        );
                      })}
                      {filteredPickerIcons.length === 0 && (
                        <div className="col-span-full py-6 text-center text-xs text-muted-foreground">
                          未找到匹配图标
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {iconhubEnabled
                      ? "图标库暂无可用图标，可前往「IconHub 图标库」上传。"
                      : "IconHub 图标库插件未启用，当前使用名称首字母占位。"}
                  </p>
                )}
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setServiceDialogOpen(false)}
                disabled={saving}
              >
                取消
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "保存中…" : editingService ? "保存修改" : "添加服务"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Group Create / Rename Dialog */}
      <Dialog open={groupDialogOpen} onOpenChange={setGroupDialogOpen}>
        <DialogContent size="sm">
          <form onSubmit={handleSaveGroup}>
            <DialogHeader>
              <DialogTitle>{editingGroup ? "重命名分组" : "新建分组"}</DialogTitle>
              <DialogDescription>
                使用分组归类影音、存储、网络与开发类自托管服务。
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3">
              {groupFormError && (
                <Alert variant="destructive">
                  <AlertDescription>{groupFormError}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="portal-group-name">分组名称</Label>
                <Input
                  id="portal-group-name"
                  value={groupNameInput}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setGroupNameInput(e.target.value)
                  }
                  placeholder="例如：影音娱乐 / 设备管理"
                  maxLength={40}
                  required
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setGroupDialogOpen(false)}
                disabled={saving}
              >
                取消
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "保存中…" : "确认"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Import from OpenLucky Reverse Proxy Dialog */}
      <Dialog open={importDialogOpen} onOpenChange={setImportDialogOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>从反代规则导入服务</DialogTitle>
            <DialogDescription>
              从 OpenLucky 已配对的反向代理域名中批量挑选导入门户，并自动匹配 IconHub 图标。
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <MagnifyingGlassIcon
                  size={14}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={importSearch}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setImportSearch(e.target.value)
                  }
                  placeholder="搜索反代域名或规则名称…"
                  className="pl-8"
                />
              </div>
              <div className="w-44">
                <Select
                  value={importTargetGroup}
                  onValueChange={(v) => setImportTargetGroup(v || "__auto__")}
                  size="sm"
                >
                  <SelectTrigger>
                    <SelectValue placeholder="目标分组" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      <SelectItem value="__auto__">
                        <SelectItemText>按反代分组自动归类</SelectItemText>
                      </SelectItem>
                      {portal.groups.map((g) => (
                        <SelectItem key={g.id} value={g.id}>
                          <SelectItemText>{g.name}</SelectItemText>
                        </SelectItem>
                      ))}
                    </SelectList>
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={importRefreshing}
                onClick={() => void handleRefreshPairedDomains()}
              >
                <ArrowsClockwiseIcon
                  size={14}
                  className={cn(importRefreshing && "animate-spin")}
                />
                刷新
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    const allNew = new Set<string>();
                    for (const p of filteredImportDomains) {
                      if (!existingHostsSet.has(p.domain)) allNew.add(p.domain);
                    }
                    setImportSelected(allNew);
                  }}
                >
                  全选未导入项
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setImportSelected(new Set())}
                >
                  清空选择
                </Button>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-foreground select-none">
                <Switch
                  size="sm"
                  checked={importPinned}
                  onCheckedChange={(c) => setImportPinned(Boolean(c))}
                />
                <span>导入后默认置顶首页</span>
              </label>
            </div>

            {filteredImportDomains.length === 0 ? (
              <EmptyBlock
                icon={<GlobeIcon size={20} />}
                title="没有可导入的反代域名"
                description="请确认 OpenLucky 已配置非泛解析域名，或点击上方刷新按钮重试。"
              />
            ) : (
              <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {filteredImportDomains.map((pair) => {
                  const exists = existingHostsSet.has(pair.domain);
                  const checked = importSelected.has(pair.domain);
                  const ruleName =
                    pair.defaultRule?.name || pair.homeRule?.name || pair.domain;
                  const matchedIcon =
                    gatewayByDomain.get(pair.domain)?.icon ||
                    findBestIconMatch(icons, { name: ruleName, domain: pair.domain })?.url ||
                    "";

                  return (
                    <label
                      key={pair.domain}
                      className={cn(
                        "flex cursor-pointer items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40",
                        exists && "opacity-65"
                      )}
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleImportDomain(pair.domain)}
                      />
                      <ServiceIconThumb src={matchedIcon} name={ruleName} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">
                            {ruleName}
                          </span>
                          {pair.groupName && (
                            <Badge variant="outline" className="text-[10px]">
                              {pair.groupName}
                            </Badge>
                          )}
                        </div>
                        <div className="truncate font-mono text-xs text-muted-foreground">
                          https://{pair.domain}
                        </div>
                      </div>
                      {exists ? (
                        <Badge variant="secondary">已在门户</Badge>
                      ) : (
                        <Badge variant="success">可导入</Badge>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setImportDialogOpen(false)}
              disabled={saving}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={saving || importSelected.size === 0}
              onClick={() => void handleConfirmImport()}
            >
              {saving ? "导入中…" : `导入所选 (${importSelected.size})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Service Confirm */}
      <ConfirmDialog
        open={Boolean(deleteServiceTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteServiceTarget(null);
        }}
        title="删除服务入口"
        description={
          deleteServiceTarget
            ? `确定从门户移除「${deleteServiceTarget.name}」吗？该操作仅删除门户卡片，不会影响后端服务与反代规则。`
            : ""
        }
        confirmLabel="确认删除"
        destructive
        busy={saving}
        onConfirm={handleConfirmDeleteService}
      />

      {/* Delete Group Confirm */}
      <ConfirmDialog
        open={Boolean(deleteGroupTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteGroupTarget(null);
        }}
        title="删除分组"
        description={
          deleteGroupTarget
            ? `确定删除分组「${deleteGroupTarget.name}」吗？该分组下的现有服务将自动迁移至第一个保留分组。`
            : ""
        }
        confirmLabel="确认删除"
        destructive
        busy={saving}
        onConfirm={handleConfirmDeleteGroup}
      />
    </PageFrame>
  );
}
