import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { copyText, fmtBytes } from "@/lib/format";
import type { PortalData, PortalService } from "@/lib/types";
import {
  ConfirmDialog,
  EmptyBlock,
  KpiCard,
  KpiStrip,
  LoadingGrid,
  PageFrame,
  PageHeader,
  PluginIframeView,
  SectionCard,
  StatusPill,
  ToolbarBar,
} from "@/components/page-kit";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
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
  Sheet,
  SheetContent,
  SheetDescription,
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
  cn,
} from "@/components/ui";
import {
  ArrowCounterClockwiseIcon,
  ArrowsClockwiseIcon,
  CheckIcon,
  CloudArrowDownIcon,
  CopyIcon,
  CubeIcon,
  GlobeIcon,
  ImageIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparkleIcon,
  SquaresFourIcon,
  TrashIcon,
  UploadSimpleIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";

const MAX_ICON_BYTES = 1536 * 1024;
const DEFAULT_CATEGORIES = ["常用应用", "创作与工具", "设备管理", "存储与下载", "自定义图标"];

interface IconRef {
  id: string;
  name: string;
  groupId?: string;
}

interface IconHubItem {
  slug: string;
  name: string;
  category: string;
  mimeType?: string;
  ext?: string;
  sizeBytes?: number;
  url: string;
  legacyUrl?: string;
  builtin?: boolean;
  overridden?: boolean;
  engine?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  referencedBy?: IconRef[];
}

interface IconHubListResponse {
  icons: IconHubItem[];
  categories: string[];
  total: number;
  customCount: number;
  builtinCount: number;
  engine?: string;
}

interface GatewayRoute {
  domain: string;
  serviceName?: string;
  upstreamUrl?: string;
  authMode?: string;
  tlsInsecure?: boolean;
  useLanAutologin?: boolean;
  icon?: string;
  enabled?: boolean;
}

type SourceFilter = "all" | "custom" | "builtin";
type BindingFilter = "all" | "missing" | "bound";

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

function suggestSlug(raw: string): string {
  return String(raw || "")
    .replace(/^https?:\/\/[^/]+\//i, "")
    .split(/[?#]/)[0]
    .split("/")
    .pop()!
    .replace(/\.[^.]+$/, "")
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 60);
}

function monogramFor(name?: string | null): string {
  const clean = String(name || "?").trim();
  if (!clean) return "IC";
  const ascii = clean.replace(/[^a-zA-Z0-9]/g, "");
  if (ascii.length >= 2) return ascii.slice(0, 2).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function extractSlugFromIconUrl(iconUrl?: string | null): string {
  const raw = String(iconUrl || "").trim();
  if (!raw) return "";
  let p = raw;
  try {
    if (/^https?:\/\//i.test(raw)) p = new URL(raw).pathname;
  } catch {
    p = raw;
  }
  const m = p.match(/^\/i\/([^/?#]+)/i);
  if (!m) return "";
  try {
    return decodeURIComponent(m[1]).trim().toLowerCase();
  } catch {
    return m[1].trim().toLowerCase();
  }
}

function isBrokenIconRef(iconUrl: string | undefined, icons: IconHubItem[]): boolean {
  const raw = String(iconUrl || "").trim();
  if (!raw || !icons.length) return false;
  const slug = extractSlugFromIconUrl(raw);
  if (!slug && !raw.startsWith("/portal-icons/")) return false;
  return !icons.some((ic) => {
    const icSlug = String(ic.slug || "").trim().toLowerCase();
    return (
      (slug && icSlug === slug) ||
      ic.url === raw ||
      `/i/${ic.slug}` === raw ||
      (Boolean(ic.legacyUrl) && ic.legacyUrl === raw)
    );
  });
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
    if (parts.length >= 3 && parts[1]) candidates.push(parts[1]);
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
      if (SUBDOMAIN_ICON_ALIASES[firstWord]) candidates.push(...SUBDOMAIN_ICON_ALIASES[firstWord]);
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

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取本地图标文件失败"));
    reader.readAsDataURL(file);
  });
}

function withCacheBust(url: string, bust: number): string {
  if (!url || !bust || url.startsWith("data:")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${bust}`;
}

function IconThumb({
  src,
  name,
  bust = 0,
  size = "md",
}: {
  src?: string;
  name: string;
  bust?: number;
  size?: "sm" | "md" | "lg";
}) {
  const [failed, setFailed] = useState(false);
  const resolved = src ? withCacheBust(src, bust) : "";

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  const cls =
    size === "sm"
      ? "size-8 rounded-md p-1 text-[11px]"
      : size === "lg"
        ? "size-14 rounded-xl p-2.5 text-sm"
        : "size-11 rounded-lg p-1.5 text-xs";

  if (!resolved || failed) {
    return (
      <div
        className={cn(
          "flex shrink-0 items-center justify-center border border-border bg-muted font-semibold text-muted-foreground select-none",
          cls
        )}
      >
        {monogramFor(name)}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden border border-border bg-muted/40",
        cls
      )}
    >
      <img
        src={resolved}
        alt={name}
        loading="lazy"
        onError={() => setFailed(true)}
        className="size-full object-contain"
      />
    </div>
  );
}

export function IconHubView() {
  const { isPluginEnabled, pushToast } = useApp();

  const portalEnabled = isPluginEnabled("portal");
  const gatewayEnabled = isPluginEnabled("gateway");

  const [engine, setEngine] = useState<"builtin" | "iconhub-original">("builtin");
  const [viewMode, setViewMode] = useState<"native" | "embed">("native");
  const [activeTab, setActiveTab] = useState<"library" | "bindings">("library");
  const [bindingSheetOpen, setBindingSheetOpen] = useState(false);

  const [icons, setIcons] = useState<IconHubItem[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [counts, setCounts] = useState({ total: 0, customCount: 0, builtinCount: 0 });
  const [portal, setPortal] = useState<PortalData>({ revision: 0, groups: [], services: [] });
  const [gatewayRoutes, setGatewayRoutes] = useState<GatewayRoute[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [cacheBust, setCacheBust] = useState(0);

  // Library Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");

  // Service Binding Filters
  const [bindingSearch, setBindingSearch] = useState("");
  const [bindingFilter, setBindingFilter] = useState<BindingFilter>("all");
  const [bindingBusyId, setBindingBusyId] = useState<string | null>(null);
  const [pickerService, setPickerService] = useState<PortalService | null>(null);
  const [pickerSearch, setPickerSearch] = useState("");

  // Upload / Import Dialog
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadMethod, setUploadMethod] = useState<"file" | "url">("file");
  const [uploadName, setUploadName] = useState("");
  const [uploadSlug, setUploadSlug] = useState("");
  const [uploadCategory, setUploadCategory] = useState("自定义图标");
  const [uploadCustomCategory, setUploadCustomCategory] = useState("");
  const [uploadDataBase64, setUploadDataBase64] = useState("");
  const [uploadMimeType, setUploadMimeType] = useState("");
  const [uploadFileInfo, setUploadFileInfo] = useState<{ name: string; size: number } | null>(null);
  const [uploadSourceUrl, setUploadSourceUrl] = useState("");
  const [uploadSaving, setUploadSaving] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const uploadFileInputRef = useRef<HTMLInputElement | null>(null);

  // Edit Dialog
  const [editTarget, setEditTarget] = useState<IconHubItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editSlug, setEditSlug] = useState("");
  const [editCategory, setEditCategory] = useState("常用应用");
  const [editCustomCategory, setEditCustomCategory] = useState("");
  const [editReplaceMode, setEditReplaceMode] = useState<"none" | "file" | "url">("none");
  const [editDataBase64, setEditDataBase64] = useState("");
  const [editMimeType, setEditMimeType] = useState("");
  const [editFileInfo, setEditFileInfo] = useState<{ name: string; size: number } | null>(null);
  const [editSourceUrl, setEditSourceUrl] = useState("");
  const [editUpdatePortalRefs, setEditUpdatePortalRefs] = useState(true);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState("");
  const editFileInputRef = useRef<HTMLInputElement | null>(null);

  // Delete / Reset Confirm
  const [deleteTarget, setDeleteTarget] = useState<IconHubItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setLoadError("");
      }

      const [stRes, icRes, pRes, gwRes] = await Promise.allSettled([
        apiGet<{ ok?: boolean; engine?: string }>("/api/iconhub/status"),
        apiGet<IconHubListResponse>("/api/iconhub/icons"),
        portalEnabled ? apiGet<PortalData>("/api/portal") : Promise.resolve(null),
        gatewayEnabled ? apiGet<{ routes?: GatewayRoute[] }>("/api/gateway/routes") : Promise.resolve(null),
      ]);

      if (stRes.status === "fulfilled" && stRes.value?.engine === "iconhub-original") {
        setEngine("iconhub-original");
      } else {
        setEngine("builtin");
      }

      if (icRes.status === "fulfilled" && icRes.value) {
        const list = Array.isArray(icRes.value.icons) ? icRes.value.icons : [];
        const cats = Array.isArray(icRes.value.categories) ? icRes.value.categories : [];
        setIcons(list);
        setCategories(cats);
        setCounts({
          total: Number(icRes.value.total ?? list.length),
          customCount: Number(icRes.value.customCount ?? list.filter((i) => !i.builtin).length),
          builtinCount: Number(icRes.value.builtinCount ?? list.filter((i) => i.builtin).length),
        });
        setLoadError("");
      } else if (icRes.status === "rejected") {
        const msg = icRes.reason?.message || "加载 IconHub 图标库失败";
        setLoadError(msg);
        if (!silent) pushToast(msg, "error");
      }

      if (pRes.status === "fulfilled" && pRes.value) {
        setPortal({
          revision: Number.isInteger(pRes.value.revision) ? pRes.value.revision : 0,
          groups: Array.isArray(pRes.value.groups) ? pRes.value.groups : [],
          services: Array.isArray(pRes.value.services) ? pRes.value.services : [],
        });
      }

      if (gwRes.status === "fulfilled" && Array.isArray(gwRes.value?.routes)) {
        setGatewayRoutes(gwRes.value.routes);
      }

      setLoading(false);
    },
    [gatewayEnabled, portalEnabled, pushToast]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const allCategoryOptions = useMemo(() => {
    const set = new Set<string>([...DEFAULT_CATEGORIES, ...categories]);
    return Array.from(set).filter(Boolean);
  }, [categories]);

  const gatewayByDomain = useMemo(() => {
    const map = new Map<string, GatewayRoute>();
    for (const rt of gatewayRoutes) {
      const host = normalizeHost(rt.domain);
      if (host) map.set(host, rt);
    }
    return map;
  }, [gatewayRoutes]);

  const groupNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of portal.groups || []) {
      map.set(g.id, g.name);
    }
    return map;
  }, [portal.groups]);

  const referencedStats = useMemo(() => {
    let referencedIcons = 0;
    let totalLinks = 0;
    for (const ic of icons) {
      const len = ic.referencedBy?.length || 0;
      if (len > 0) {
        referencedIcons += 1;
        totalLinks += len;
      }
    }
    return { referencedIcons, totalLinks };
  }, [icons]);

  const filteredIcons = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return icons.filter((ic) => {
      if (categoryFilter !== "all" && ic.category !== categoryFilter) return false;
      if (sourceFilter === "custom" && ic.builtin) return false;
      if (sourceFilter === "builtin" && !ic.builtin) return false;
      if (!q) return true;
      return [ic.name, ic.slug, ic.category, ic.ext]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [categoryFilter, icons, searchQuery, sourceFilter]);

  const serviceBindingRows = useMemo(() => {
    const list = Array.isArray(portal.services) ? portal.services : [];
    return list.map((svc) => {
      const domain = normalizeHost(svc.href);
      const gw = domain ? gatewayByDomain.get(domain) || null : null;
      const currentIcon = svc.icon || "";
      const missing = !currentIcon;
      const broken = !missing && isBrokenIconRef(currentIcon, icons);
      const suggested =
        missing || broken ? findBestIconMatch(icons, { name: svc.name, domain }) : null;
      return {
        service: svc,
        domain,
        groupName: groupNameById.get(svc.groupId || "") || "默认分组",
        gatewayRoute: gw,
        currentIcon,
        missing,
        broken,
        needsAttention: missing || broken,
        suggested,
      };
    });
  }, [gatewayByDomain, groupNameById, icons, portal.services]);

  const missingOrBrokenCount = useMemo(
    () => serviceBindingRows.filter((r) => r.needsAttention).length,
    [serviceBindingRows]
  );

  const filteredBindingRows = useMemo(() => {
    const q = bindingSearch.trim().toLowerCase();
    return serviceBindingRows.filter((row) => {
      if (bindingFilter === "missing" && !row.needsAttention) return false;
      if (bindingFilter === "bound" && row.needsAttention) return false;
      if (!q) return true;
      return [row.service.name, row.domain, row.groupName, row.currentIcon]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [bindingFilter, bindingSearch, serviceBindingRows]);

  const filteredPickerIcons = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return icons;
    return icons.filter((ic) =>
      [ic.name, ic.slug, ic.category].filter(Boolean).join(" ").toLowerCase().includes(q)
    );
  }, [icons, pickerSearch]);

  // Actions
  async function handleCopyUrl(icon: IconHubItem) {
    const url = icon.url || `/i/${encodeURIComponent(icon.slug)}`;
    const ok = await copyText(url);
    pushToast(ok ? `已复制图标路径 ${url}` : "复制失败，请手动复制", ok ? "success" : "warning");
  }

  // Upload / Import Dialog handlers
  function openUploadDialog() {
    setUploadMethod("file");
    setUploadName("");
    setUploadSlug("");
    setUploadCategory("自定义图标");
    setUploadCustomCategory("");
    setUploadDataBase64("");
    setUploadMimeType("");
    setUploadFileInfo(null);
    setUploadSourceUrl("");
    setUploadError("");
    setUploadOpen(true);
  }

  async function handleUploadFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_ICON_BYTES) {
      setUploadError("图标文件超过 1.5 MB 上限，请压缩后再上传");
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setUploadDataBase64(dataUrl);
      setUploadMimeType(file.type || "");
      setUploadFileInfo({ name: file.name, size: file.size });
      setUploadError("");
      const baseSlug = suggestSlug(file.name);
      if (!uploadName.trim() && baseSlug) setUploadName(baseSlug);
      if (!uploadSlug.trim() && baseSlug) setUploadSlug(baseSlug);
    } catch (err: any) {
      setUploadError(err?.message || "读取文件失败");
    }
  }

  async function handleSubmitUpload(e: React.FormEvent) {
    e.preventDefault();
    if (uploadSaving) return;

    const name = uploadName.trim();
    const slug = uploadSlug.trim();
    const category =
      uploadCategory === "__custom__"
        ? uploadCustomCategory.trim() || "自定义图标"
        : uploadCategory;

    if (!name) {
      setUploadError("请输入图标名称");
      return;
    }
    if (uploadMethod === "file" && !uploadDataBase64) {
      setUploadError("请选择要上传的本地图标文件");
      return;
    }
    if (uploadMethod === "url" && !uploadSourceUrl.trim()) {
      setUploadError("请输入远程图标的 http(s) 地址");
      return;
    }

    setUploadSaving(true);
    setUploadError("");
    try {
      const payload: Record<string, any> = {
        name,
        category,
        ...(slug ? { slug } : {}),
      };
      if (uploadMethod === "file") {
        payload.dataBase64 = uploadDataBase64;
        if (uploadMimeType) payload.mimeType = uploadMimeType;
      } else {
        payload.sourceUrl = uploadSourceUrl.trim();
      }

      const created = await apiPost<IconHubItem>("/api/iconhub/icons", payload);
      setUploadOpen(false);
      setCacheBust(Date.now());
      pushToast(`图标「${created?.name || name}」已入库 (${created?.url || ""})`, "success");
      await loadAll(true);
    } catch (err: any) {
      setUploadError(err?.message || "上传图标失败");
    } finally {
      setUploadSaving(false);
    }
  }

  // Edit Dialog handlers
  function openEditDialog(icon: IconHubItem) {
    setEditTarget(icon);
    setEditName(icon.name || icon.slug);
    setEditSlug(icon.slug);
    const cat = icon.category || "常用应用";
    if (allCategoryOptions.includes(cat)) {
      setEditCategory(cat);
      setEditCustomCategory("");
    } else {
      setEditCategory("__custom__");
      setEditCustomCategory(cat);
    }
    setEditReplaceMode("none");
    setEditDataBase64("");
    setEditMimeType("");
    setEditFileInfo(null);
    setEditSourceUrl("");
    setEditUpdatePortalRefs(true);
    setEditError("");
  }

  async function handleEditFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_ICON_BYTES) {
      setEditError("替换文件超过 1.5 MB 上限");
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setEditDataBase64(dataUrl);
      setEditMimeType(file.type || "");
      setEditFileInfo({ name: file.name, size: file.size });
      setEditError("");
    } catch (err: any) {
      setEditError(err?.message || "读取文件失败");
    }
  }

  async function handleSubmitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget || editSaving) return;

    const name = editName.trim();
    const nextSlug = editSlug.trim();
    const category =
      editCategory === "__custom__"
        ? editCustomCategory.trim() || "自定义图标"
        : editCategory;

    if (!name) {
      setEditError("图标名称不能为空");
      return;
    }
    if (!editTarget.builtin && !nextSlug) {
      setEditError("图标标识不能为空");
      return;
    }
    if (editReplaceMode === "file" && !editDataBase64) {
      setEditError("请选择新的图标文件，或将图片替换切换为「保持当前」");
      return;
    }
    if (editReplaceMode === "url" && !editSourceUrl.trim()) {
      setEditError("请输入远程图标地址，或将图片替换切换为「保持当前」");
      return;
    }

    setEditSaving(true);
    setEditError("");
    try {
      const payload: Record<string, any> = {
        name,
        category,
        updatePortalRefs: editUpdatePortalRefs,
      };
      if (!editTarget.builtin && nextSlug !== editTarget.slug) {
        payload.newSlug = nextSlug;
      }
      if (editReplaceMode === "file" && editDataBase64) {
        payload.dataBase64 = editDataBase64;
        if (editMimeType) payload.mimeType = editMimeType;
      } else if (editReplaceMode === "url" && editSourceUrl.trim()) {
        payload.sourceUrl = editSourceUrl.trim();
      }

      const res = await apiPut<IconHubItem & { portalUpdated?: number; gatewayUpdated?: number }>(
        `/api/iconhub/icons/${encodeURIComponent(editTarget.slug)}`,
        payload
      );
      setEditTarget(null);
      setCacheBust(Date.now());
      const syncParts: string[] = [];
      if (res?.portalUpdated) syncParts.push(`同步 ${res.portalUpdated} 处门户引用`);
      if (res?.gatewayUpdated) syncParts.push(`同步 ${res.gatewayUpdated} 处网关引用`);
      pushToast(
        syncParts.length ? `已更新图标「${name}」（${syncParts.join("，")}）` : `已更新图标「${name}」`,
        "success"
      );
      await loadAll(true);
    } catch (err: any) {
      setEditError(err?.message || "保存图标失败");
    } finally {
      setEditSaving(false);
    }
  }

  // Delete / Reset handler
  async function handleConfirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const res = await apiDelete<{
        deleted?: boolean;
        resetToBuiltin?: boolean;
        portalCleared?: number;
        gatewayCleared?: number;
      }>(`/api/iconhub/icons/${encodeURIComponent(deleteTarget.slug)}`);
      const wasBuiltin = Boolean(deleteTarget.builtin || res?.resetToBuiltin);
      const label = deleteTarget.name || deleteTarget.slug;
      setDeleteTarget(null);
      setCacheBust(Date.now());
      pushToast(
        wasBuiltin ? `已将「${label}」恢复为内置默认图标` : `已删除自定义图标「${label}」`,
        "success"
      );
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "操作失败", "error");
    } finally {
      setDeleting(false);
    }
  }

  // Service Icon Binding (updates PUT /api/portal + syncs matching PUT /api/gateway/routes/:domain)
  async function bindIconToService(service: PortalService, nextIconUrl: string) {
    if (bindingBusyId) return;
    setBindingBusyId(service.id);
    try {
      const latestPortal = await apiGet<PortalData>("/api/portal");
      const currentServices = Array.isArray(latestPortal?.services) ? latestPortal.services : [];
      const nextServices = currentServices.map((s) =>
        s.id === service.id ? { ...s, icon: nextIconUrl } : s
      );
      const savedPortal = await apiPut<PortalData>("/api/portal", {
        revision: latestPortal.revision ?? 0,
        groups: latestPortal.groups,
        services: nextServices,
      });
      setPortal(savedPortal);

      // Sync matching Gateway route if one exists for the domain
      let gatewaySynced = false;
      const domain = normalizeHost(service.href);
      if (gatewayEnabled && domain) {
        const existingGw = gatewayByDomain.get(domain);
        if (existingGw) {
          try {
            const gwRes = await apiPut<{ ok?: boolean; route?: GatewayRoute }>(
              `/api/gateway/routes/${encodeURIComponent(domain)}`,
              {
                serviceName: existingGw.serviceName || service.name || "",
                upstreamUrl: existingGw.upstreamUrl || "",
                authMode: existingGw.authMode || "direct",
                tlsInsecure: Boolean(existingGw.tlsInsecure),
                useLanAutologin: Boolean(existingGw.useLanAutologin),
                icon: nextIconUrl,
                enabled: existingGw.enabled === undefined ? true : Boolean(existingGw.enabled),
              }
            );
            if (gwRes?.route) {
              setGatewayRoutes((prev) =>
                prev.map((rt) =>
                  normalizeHost(rt.domain) === domain ? (gwRes.route as GatewayRoute) : rt
                )
              );
              gatewaySynced = true;
            }
          } catch {
            // Non-blocking gateway sync
          }
        }
      }

      setPickerService(null);
      pushToast(
        nextIconUrl
          ? gatewaySynced
            ? `已为「${service.name}」绑定图标并同步至服务网关`
            : `已为「${service.name}」绑定图标`
          : `已清除「${service.name}」的图标绑定`,
        "success"
      );
      await loadAll(true);
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 409) {
        pushToast("门户配置已被更新，已刷新最新状态，请重试绑定", "warning");
        await loadAll(true);
      } else {
        pushToast(err?.message || "绑定图标失败", "error");
      }
    } finally {
      setBindingBusyId(null);
    }
  }

  // Reusable Service Binding Panel (used in both Native Tab & Embed Sheet)
  function renderServiceBindingsPanel(compact = false) {
    if (!portalEnabled) {
      return (
        <EmptyBlock
          icon={<LinkIcon size={22} />}
          title="门户导航插件未启用"
          description="启用门户导航（portal）插件后，可在此集中检查并为各服务一键绑定图标。"
        />
      );
    }

    return (
      <div className="space-y-4">
        <ToolbarBar
          left={
            <>
              <div className={cn("relative", compact ? "w-full sm:w-52" : "w-full sm:w-64")}>
                <MagnifyingGlassIcon
                  size={15}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={bindingSearch}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setBindingSearch(e.target.value)
                  }
                  placeholder="搜索服务名称或域名…"
                  className="pl-9"
                />
              </div>

              <SegmentedControl
                size="sm"
                value={bindingFilter}
                onValueChange={(v: any) => {
                  if (v) setBindingFilter(v as BindingFilter);
                }}
              >
                <SegmentedControlItem value="all">
                  全部 ({serviceBindingRows.length})
                </SegmentedControlItem>
                <SegmentedControlItem value="missing">
                  缺失/异常 ({missingOrBrokenCount})
                </SegmentedControlItem>
                <SegmentedControlItem value="bound">
                  已绑定 ({serviceBindingRows.length - missingOrBrokenCount})
                </SegmentedControlItem>
              </SegmentedControl>
            </>
          }
          right={
            <Button variant="outline" size="sm" onClick={() => void loadAll(true)}>
              <ArrowsClockwiseIcon size={14} />
              刷新列表
            </Button>
          }
        />

        {serviceBindingRows.length === 0 ? (
          <SectionCard>
            <EmptyBlock
              icon={<LinkIcon size={22} />}
              title="门户暂无服务"
              description="先在「服务门户」添加或导入服务入口，即可在此一键绑定图标。"
            />
          </SectionCard>
        ) : filteredBindingRows.length === 0 ? (
          <SectionCard>
            <EmptyBlock
              icon={<CheckIcon size={22} />}
              title={
                bindingFilter === "missing"
                  ? "所有服务图标状态均正常"
                  : "未找到匹配的服务"
              }
              description={
                bindingFilter === "missing"
                  ? "当前没有缺失或引用失效的服务图标。"
                  : "尝试更换关键词或切换筛选状态。"
              }
            />
          </SectionCard>
        ) : (
          <SectionCard flush>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16">图标</TableHead>
                  <TableHead>服务名称与域名</TableHead>
                  <TableHead className="w-28">状态</TableHead>
                  <TableHead className="text-right">绑定操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredBindingRows.map((row) => {
                  const busy = bindingBusyId === row.service.id;
                  return (
                    <TableRow key={row.service.id}>
                      <TableCell>
                        <IconThumb
                          src={row.currentIcon}
                          name={row.service.name}
                          bust={cacheBust}
                          size="sm"
                        />
                      </TableCell>
                      <TableCell>
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">
                              {row.service.name}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {row.groupName}
                            </Badge>
                            {row.gatewayRoute && (
                              <Badge
                                variant="info"
                                className="gap-1 text-[10px]"
                                title="修改图标时将自动同步至服务网关"
                              >
                                <ShieldCheckIcon size={10} weight="fill" />
                                同步网关
                              </Badge>
                            )}
                          </div>
                          <div className="truncate font-mono text-xs text-muted-foreground">
                            {row.domain || row.service.href}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        {row.broken ? (
                          <StatusPill status="destructive" label="引用失效" />
                        ) : row.missing ? (
                          <StatusPill status="warning" label="未设置" />
                        ) : (
                          <StatusPill status="success" label="正常" />
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {row.suggested && (
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={busy}
                              onClick={() =>
                                void bindIconToService(row.service, row.suggested!.url)
                              }
                            >
                              <SparkleIcon size={12} />
                              采用 {row.suggested.name}
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            size="xs"
                            disabled={busy}
                            onClick={() => {
                              setPickerService(row.service);
                              setPickerSearch("");
                            }}
                          >
                            <ImageIcon size={12} />
                            选择图标
                          </Button>
                          {row.currentIcon && (
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={busy}
                              title="清除图标"
                              onClick={() => void bindIconToService(row.service, "")}
                            >
                              <XIcon size={12} />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </SectionCard>
        )}
      </div>
    );
  }

  // Mode Switcher control (only shown when external IconHub engine is available)
  const engineModeSwitch =
    engine === "iconhub-original" ? (
      <SegmentedControl
        size="sm"
        value={viewMode}
        onValueChange={(v: any) => {
          if (v === "native" || v === "embed") setViewMode(v);
        }}
      >
        <SegmentedControlItem value="native">本地图标库</SegmentedControlItem>
        <SegmentedControlItem value="embed">原生 IconHub 引擎</SegmentedControlItem>
      </SegmentedControl>
    ) : null;

  // Shared Service Icon Picker Dialog
  const servicePickerDialog = (
    <Dialog
      open={Boolean(pickerService)}
      onOpenChange={(open) => {
        if (!open) setPickerService(null);
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>
            为「{pickerService?.name || ""}」选择图标
          </DialogTitle>
          <DialogDescription>
            点击任意图标即可一键写入门户配置，并自动同步至匹配的网关路由。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <div className="relative">
            <MagnifyingGlassIcon
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={pickerSearch}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setPickerSearch(e.target.value)
              }
              placeholder="搜索图标名称、slug 或分类…"
              className="pl-9"
            />
          </div>

          <div className="grid max-h-80 grid-cols-3 gap-2 overflow-y-auto rounded-lg border border-border p-2.5 sm:grid-cols-5">
            {filteredPickerIcons.map((ic) => {
              const isCurrent =
                pickerService?.icon === ic.url ||
                (Boolean(ic.legacyUrl) && pickerService?.icon === ic.legacyUrl);
              return (
                <button
                  key={ic.slug}
                  type="button"
                  disabled={Boolean(bindingBusyId)}
                  onClick={() => {
                    if (pickerService) void bindIconToService(pickerService, ic.url);
                  }}
                  className={cn(
                    "flex flex-col items-center gap-1.5 rounded-lg border p-2.5 text-center transition-colors",
                    isCurrent
                      ? "border-foreground bg-muted"
                      : "border-transparent hover:border-border hover:bg-muted/50"
                  )}
                >
                  <IconThumb src={ic.url} name={ic.name} bust={cacheBust} size="sm" />
                  <span className="w-full truncate text-xs font-medium text-foreground">
                    {ic.name}
                  </span>
                  <span className="w-full truncate font-mono text-[10px] text-muted-foreground">
                    {ic.slug}
                  </span>
                </button>
              );
            })}
            {filteredPickerIcons.length === 0 && (
              <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                未找到匹配的图标
              </div>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setPickerService(null)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  // Full-bleed Embedded Native IconHub Engine Mode
  if (engine === "iconhub-original" && viewMode === "embed") {
    return (
      <PageFrame fullBleed>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5 md:px-6">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              IconHub 图标库
            </h2>
            <StatusPill status="info" label="原生引擎" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {engineModeSwitch}
            {portalEnabled && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void loadAll(true);
                  setBindingSheetOpen(true);
                }}
              >
                <LinkIcon size={15} />
                服务绑定
                {missingOrBrokenCount > 0 && (
                  <Badge variant="warning" className="ml-0.5 font-mono text-[11px] tabular-nums">
                    {missingOrBrokenCount}
                  </Badge>
                )}
              </Button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1">
          <PluginIframeView src="/iconhub-embed/" title="IconHub" />
        </div>

        <Sheet open={bindingSheetOpen} onOpenChange={setBindingSheetOpen}>
          <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
            <SheetHeader>
              <SheetTitle>门户与网关服务图标绑定</SheetTitle>
              <SheetDescription>
                查看缺失或失效的服务图标，一键绑定并同步至门户与服务网关。
              </SheetDescription>
            </SheetHeader>
            <div className="mt-4">{renderServiceBindingsPanel(true)}</div>
          </SheetContent>
        </Sheet>

        {servicePickerDialog}
      </PageFrame>
    );
  }

  const hasLibraryFilters = Boolean(
    searchQuery.trim() || categoryFilter !== "all" || sourceFilter !== "all"
  );

  return (
    <PageFrame>
      <PageHeader
        title="IconHub 图标库"
        description="统一管理自托管应用图标资源，提供 /i/:slug 直链托管与门户、网关一键绑定。"
        badge={
          <StatusPill
            status={engine === "iconhub-original" ? "info" : "success"}
            label={engine === "iconhub-original" ? "外部引擎已连接" : "内置托管引擎"}
          />
        }
        actions={
          <>
            {engineModeSwitch}
            <Button variant="outline" size="sm" onClick={() => void loadAll(false)}>
              <ArrowsClockwiseIcon size={15} />
              刷新
            </Button>
            <Button size="sm" onClick={openUploadDialog}>
              <PlusIcon size={15} />
              上传 / 导入图标
            </Button>
          </>
        }
      />

      <Tabs
        value={activeTab}
        onValueChange={(v: any) => {
          if (v === "library" || v === "bindings") setActiveTab(v);
        }}
      >
        <TabsList>
          <TabsTrigger value="library" className="gap-1.5">
            <SquaresFourIcon size={15} />
            <span>图标库</span>
            <Badge variant="secondary" className="ml-0.5 font-mono text-[11px] tabular-nums">
              {counts.total}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="bindings" className="gap-1.5">
            <LinkIcon size={15} />
            <span>服务绑定</span>
            <Badge
              variant={missingOrBrokenCount > 0 ? "warning" : "secondary"}
              className="ml-0.5 font-mono text-[11px] tabular-nums"
            >
              {missingOrBrokenCount > 0 ? `${missingOrBrokenCount} 待处理` : serviceBindingRows.length}
            </Badge>
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Icon Library */}
        <TabsContent value="library" className="mt-4 space-y-5">
          <KpiStrip columns={4}>
            <KpiCard
              label="图标总数"
              value={counts.total}
              hint={`${categories.length} 个分类`}
              icon={<SquaresFourIcon size={17} />}
            />
            <KpiCard
              label="自定义图标"
              value={counts.customCount}
              hint="支持改名、替换与删除"
              tone="info"
              onClick={() => setSourceFilter((prev) => (prev === "custom" ? "all" : "custom"))}
              icon={<UploadSimpleIcon size={17} />}
            />
            <KpiCard
              label="内置图标"
              value={counts.builtinCount}
              hint="支持覆写替换与一键恢复"
              tone="default"
              onClick={() => setSourceFilter((prev) => (prev === "builtin" ? "all" : "builtin"))}
              icon={<CubeIcon size={17} />}
            />
            <KpiCard
              label="已引用图标"
              value={referencedStats.referencedIcons}
              hint={`共关联 ${referencedStats.totalLinks} 项门户服务`}
              tone="success"
              icon={<LinkIcon size={17} />}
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
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSearchQuery(e.target.value)
                    }
                    placeholder="搜索名称、slug 或格式…"
                    className="pl-9"
                  />
                </div>

                <div className="w-40">
                  <Select
                    value={categoryFilter}
                    onValueChange={(v) => setCategoryFilter(v || "all")}
                    size="sm"
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="全部分类" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="all">
                          <SelectItemText>全部分类</SelectItemText>
                        </SelectItem>
                        {categories.map((cat) => (
                          <SelectItem key={cat} value={cat}>
                            <SelectItemText>{cat}</SelectItemText>
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>

                <SegmentedControl
                  size="sm"
                  value={sourceFilter}
                  onValueChange={(v: any) => {
                    if (v) setSourceFilter(v as SourceFilter);
                  }}
                >
                  <SegmentedControlItem value="all">全部</SegmentedControlItem>
                  <SegmentedControlItem value="custom">自定义</SegmentedControlItem>
                  <SegmentedControlItem value="builtin">内置</SegmentedControlItem>
                </SegmentedControl>
              </>
            }
            right={
              hasLibraryFilters ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSearchQuery("");
                    setCategoryFilter("all");
                    setSourceFilter("all");
                  }}
                >
                  <XIcon size={14} />
                  重置筛选 ({filteredIcons.length}/{icons.length})
                </Button>
              ) : undefined
            }
          />

          {loading ? (
            <LoadingGrid count={8} />
          ) : loadError && icons.length === 0 ? (
            <Alert variant="destructive">
              <AlertDescription className="flex items-center justify-between gap-3">
                <span>{loadError}</span>
                <Button variant="outline" size="xs" onClick={() => void loadAll(false)}>
                  重试加载
                </Button>
              </AlertDescription>
            </Alert>
          ) : filteredIcons.length === 0 ? (
            <SectionCard>
              <EmptyBlock
                icon={<ImageIcon size={22} />}
                title={icons.length === 0 ? "图标库暂无图标" : "未找到匹配的图标"}
                description={
                  icons.length === 0
                    ? "点击「上传 / 导入图标」添加本地图片或拉取远程图标。"
                    : "尝试更换关键词、分类或来源筛选条件。"
                }
                action={
                  icons.length === 0 ? (
                    <Button size="sm" onClick={openUploadDialog}>
                      <PlusIcon size={15} />
                      上传第一个图标
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearchQuery("");
                        setCategoryFilter("all");
                        setSourceFilter("all");
                      }}
                    >
                      重置筛选
                    </Button>
                  )
                }
              />
            </SectionCard>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {filteredIcons.map((ic) => {
                const refCount = ic.referencedBy?.length || 0;
                const canDeleteOrReset = !ic.builtin || Boolean(ic.overridden);
                const extLabel = String(ic.ext || "png").toUpperCase();

                return (
                  <Card
                    key={ic.slug}
                    size="sm"
                    className="group transition-colors hover:border-foreground/25"
                  >
                    <CardContent className="flex h-full flex-col justify-between gap-2.5">
                      <div className="space-y-2">
                        <div className="flex h-20 items-center justify-center rounded-lg border border-border/70 bg-muted/40 p-3">
                          <IconThumb
                            src={ic.url}
                            name={ic.name}
                            bust={cacheBust}
                            size="lg"
                          />
                        </div>

                        <div className="min-w-0 space-y-0.5">
                          <div
                            className="truncate text-sm font-medium text-foreground"
                            title={ic.name}
                          >
                            {ic.name}
                          </div>
                          <div
                            className="truncate font-mono text-[11px] text-muted-foreground"
                            title={ic.url}
                          >
                            /i/{ic.slug}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                          {ic.builtin ? (
                            <Badge
                              variant={ic.overridden ? "warning" : "secondary"}
                              className="h-5 px-1.5 text-[10px]"
                            >
                              {ic.overridden ? "已覆写" : "内置"}
                            </Badge>
                          ) : (
                            <Badge variant="info" className="h-5 px-1.5 text-[10px]">
                              自定义
                            </Badge>
                          )}
                          <Badge variant="outline" className="h-5 px-1.5 font-mono text-[10px]">
                            {extLabel}
                          </Badge>
                          {refCount > 0 && (
                            <Badge
                              variant="success"
                              className="h-5 px-1.5 font-mono text-[10px] tabular-nums"
                              title={`被 ${ic.referencedBy?.map((r) => r.name).join("、")} 引用`}
                            >
                              {refCount} 引用
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-1 border-t border-border/60 pt-2">
                        <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                          {ic.sizeBytes ? fmtBytes(ic.sizeBytes) : "—"}
                        </span>

                        <div className="flex items-center gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            title={`复制路径 ${ic.url}`}
                            onClick={() => void handleCopyUrl(ic)}
                          >
                            <CopyIcon size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            title="编辑图标"
                            onClick={() => openEditDialog(ic)}
                          >
                            <PencilSimpleIcon size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            disabled={!canDeleteOrReset}
                            title={
                              ic.builtin
                                ? ic.overridden
                                  ? "恢复内置默认图标"
                                  : "内置默认图标不可删除"
                                : "删除图标"
                            }
                            onClick={() => setDeleteTarget(ic)}
                          >
                            {ic.builtin ? (
                              <ArrowCounterClockwiseIcon size={13} />
                            ) : (
                              <TrashIcon size={13} />
                            )}
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Tab 2: Service Bindings */}
        <TabsContent value="bindings" className="mt-4">
          {renderServiceBindingsPanel(false)}
        </TabsContent>
      </Tabs>

      {/* Upload / Import Icon Dialog */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent size="default">
          <form onSubmit={handleSubmitUpload}>
            <DialogHeader>
              <DialogTitle>上传 / 导入图标</DialogTitle>
              <DialogDescription>
                支持 PNG、SVG、WebP、JPEG、GIF 与 ICO，单个文件不超过 1.5 MB。
              </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4">
              {uploadError && (
                <Alert variant="destructive">
                  <AlertDescription>{uploadError}</AlertDescription>
                </Alert>
              )}

              <SegmentedControl
                size="sm"
                fullWidth
                value={uploadMethod}
                onValueChange={(v: any) => {
                  if (v === "file" || v === "url") {
                    setUploadMethod(v);
                    setUploadError("");
                  }
                }}
              >
                <SegmentedControlItem value="file">
                  <span className="inline-flex items-center gap-1.5">
                    <UploadSimpleIcon size={14} />
                    本地文件上传
                  </span>
                </SegmentedControlItem>
                <SegmentedControlItem value="url">
                  <span className="inline-flex items-center gap-1.5">
                    <CloudArrowDownIcon size={14} />
                    远程 URL 导入
                  </span>
                </SegmentedControlItem>
              </SegmentedControl>

              {uploadMethod === "file" ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-3 rounded-lg border border-dashed border-border bg-muted/30 p-3">
                    <IconThumb
                      src={uploadDataBase64}
                      name={uploadName || "图标"}
                      size="lg"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        {uploadFileInfo
                          ? `${uploadFileInfo.name} (${fmtBytes(uploadFileInfo.size)})`
                          : "选择本地图片文件"}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        SVG 会自动执行安全净化，剔除脚本与内联事件。
                      </div>
                      <div className="pt-1">
                        <input ref={uploadFileInputRef} type="file" accept="image/png,image/svg+xml,image/webp,image/jpeg,image/gif,image/x-icon,.ico" onChange={handleUploadFileChange} className="hidden" data-raw-control />
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => uploadFileInputRef.current?.click()}
                        >
                          <UploadSimpleIcon size={13} />
                          {uploadFileInfo ? "重新选择文件" : "选择图片"}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="ih-upload-url">远程图标地址</Label>
                  <div className="flex items-center gap-2">
                    <GlobeIcon size={16} className="shrink-0 text-muted-foreground" />
                    <Input
                      id="ih-upload-url"
                      value={uploadSourceUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                        const val = e.target.value;
                        setUploadSourceUrl(val);
                        const suggested = suggestSlug(val);
                        if (!uploadName.trim() && suggested) setUploadName(suggested);
                        if (!uploadSlug.trim() && suggested) setUploadSlug(suggested);
                      }}
                      placeholder="https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/docker.svg"
                      className="font-mono text-xs"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ih-upload-name">图标名称</Label>
                  <Input
                    id="ih-upload-name"
                    value={uploadName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setUploadName(e.target.value)
                    }
                    placeholder="例如：Docker"
                    maxLength={60}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ih-upload-slug">图标标识 (Slug)</Label>
                  <Input
                    id="ih-upload-slug"
                    value={uploadSlug}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setUploadSlug(e.target.value)
                    }
                    placeholder="留空则按名称生成"
                    className="font-mono"
                    maxLength={64}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>分组分类</Label>
                <Select
                  value={uploadCategory}
                  onValueChange={(v) => {
                    if (v) setUploadCategory(v);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择分类" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      {allCategoryOptions.map((cat) => (
                        <SelectItem key={cat} value={cat}>
                          <SelectItemText>{cat}</SelectItemText>
                        </SelectItem>
                      ))}
                      <SelectItem value="__custom__">
                        <SelectItemText>+ 自定义分类名称…</SelectItemText>
                      </SelectItem>
                    </SelectList>
                  </SelectContent>
                </Select>
                {uploadCategory === "__custom__" && (
                  <Input
                    value={uploadCustomCategory}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setUploadCustomCategory(e.target.value)
                    }
                    placeholder="输入新的分类名称（最多 32 字）"
                    maxLength={32}
                    className="mt-2"
                  />
                )}
              </div>

              <div className="rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-xs text-muted-foreground">
                托管直链预览：
                <span className="text-foreground">
                  /i/{uploadSlug.trim() || suggestSlug(uploadName) || "<slug>"}
                </span>
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={uploadSaving}
                onClick={() => setUploadOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={uploadSaving}>
                {uploadSaving ? "正在提交…" : "保存入库"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Icon Dialog */}
      <Dialog
        open={Boolean(editTarget)}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null);
        }}
      >
        <DialogContent size="default">
          <form onSubmit={handleSubmitEdit}>
            <DialogHeader>
              <DialogTitle>编辑图标</DialogTitle>
              <DialogDescription>
                修改图标名称、分类或替换图片文件。
                {editTarget?.builtin && "内置图标标识固定不可改名，可覆写名称或图片。"}
              </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4">
              {editError && (
                <Alert variant="destructive">
                  <AlertDescription>{editError}</AlertDescription>
                </Alert>
              )}

              <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 p-3">
                <IconThumb
                  src={
                    editReplaceMode === "file" && editDataBase64
                      ? editDataBase64
                      : editTarget?.url
                  }
                  name={editName || editTarget?.name || "图标"}
                  bust={cacheBust}
                  size="lg"
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="truncate text-sm font-medium text-foreground">
                    {editName || editTarget?.name}
                  </div>
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    /i/{editSlug || editTarget?.slug}
                  </div>
                  {editTarget?.referencedBy && editTarget.referencedBy.length > 0 && (
                    <div className="text-[11px] text-muted-foreground">
                      正被 {editTarget.referencedBy.length} 项服务引用
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ih-edit-name">图标名称</Label>
                  <Input
                    id="ih-edit-name"
                    value={editName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setEditName(e.target.value)
                    }
                    maxLength={60}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ih-edit-slug">图标标识 (Slug)</Label>
                  <Input
                    id="ih-edit-slug"
                    value={editSlug}
                    disabled={Boolean(editTarget?.builtin)}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setEditSlug(e.target.value)
                    }
                    className="font-mono"
                    maxLength={64}
                  />
                </div>
              </div>

              {!editTarget?.builtin && editSlug.trim() !== editTarget?.slug && (
                <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2">
                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-foreground">
                      同步更新门户与网关引用
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      改名后自动重写现有服务卡片和网关路由中的 /i/{editTarget?.slug} 链接
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    checked={editUpdatePortalRefs}
                    onCheckedChange={(c) => setEditUpdatePortalRefs(Boolean(c))}
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <Label>分组分类</Label>
                <Select
                  value={editCategory}
                  onValueChange={(v) => {
                    if (v) setEditCategory(v);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择分类" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      {allCategoryOptions.map((cat) => (
                        <SelectItem key={cat} value={cat}>
                          <SelectItemText>{cat}</SelectItemText>
                        </SelectItem>
                      ))}
                      <SelectItem value="__custom__">
                        <SelectItemText>+ 自定义分类名称…</SelectItemText>
                      </SelectItem>
                    </SelectList>
                  </SelectContent>
                </Select>
                {editCategory === "__custom__" && (
                  <Input
                    value={editCustomCategory}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setEditCustomCategory(e.target.value)
                    }
                    placeholder="输入自定义分类名称"
                    maxLength={32}
                    className="mt-2"
                  />
                )}
              </div>

              <div className="space-y-2">
                <Label>替换图片（可选）</Label>
                <SegmentedControl
                  size="sm"
                  fullWidth
                  value={editReplaceMode}
                  onValueChange={(v: any) => {
                    if (v === "none" || v === "file" || v === "url") {
                      setEditReplaceMode(v);
                      setEditError("");
                    }
                  }}
                >
                  <SegmentedControlItem value="none">保持当前</SegmentedControlItem>
                  <SegmentedControlItem value="file">上传新文件</SegmentedControlItem>
                  <SegmentedControlItem value="url">远程 URL</SegmentedControlItem>
                </SegmentedControl>

                {editReplaceMode === "file" && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-muted/30 px-3 py-2.5">
                    <span className="truncate text-xs text-muted-foreground">
                      {editFileInfo
                        ? `${editFileInfo.name} (${fmtBytes(editFileInfo.size)})`
                        : "未选择替换文件"}
                    </span>
                    <input ref={editFileInputRef} type="file" accept="image/png,image/svg+xml,image/webp,image/jpeg,image/gif,image/x-icon,.ico" onChange={handleEditFileChange} className="hidden" data-raw-control />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => editFileInputRef.current?.click()}
                    >
                      选择图片
                    </Button>
                  </div>
                )}

                {editReplaceMode === "url" && (
                  <Input
                    value={editSourceUrl}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setEditSourceUrl(e.target.value)
                    }
                    placeholder="https://example.com/icon.svg"
                    className="font-mono text-xs"
                  />
                )}
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={editSaving}
                onClick={() => setEditTarget(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={editSaving}>
                {editSaving ? "保存中…" : "保存修改"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete / Reset Confirm */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={deleteTarget?.builtin ? "恢复内置默认图标" : "删除自定义图标"}
        description={
          deleteTarget ? (
            deleteTarget.builtin ? (
              `确定将「${deleteTarget.name}」(${deleteTarget.slug}) 的自定义覆写删除并恢复为内置默认图标吗？`
            ) : (
              <span className="space-y-1">
                <span>
                  确定永久删除图标「{deleteTarget.name}」(/i/{deleteTarget.slug}) 吗？
                </span>
                {deleteTarget.referencedBy && deleteTarget.referencedBy.length > 0 && (
                  <span className="mt-1 flex items-center gap-1 text-xs text-destructive">
                    <WarningCircleIcon size={14} />
                    该图标当前被 {deleteTarget.referencedBy.length} 项服务引用，删除后将自动清空其图标配置。
                  </span>
                )}
              </span>
            )
          ) : (
            ""
          )
        }
        confirmLabel={deleteTarget?.builtin ? "确认恢复" : "确认删除"}
        destructive={!deleteTarget?.builtin}
        busy={deleting}
        onConfirm={handleConfirmDelete}
      />

      {servicePickerDialog}
    </PageFrame>
  );
}
