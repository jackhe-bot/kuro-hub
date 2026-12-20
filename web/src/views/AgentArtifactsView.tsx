import React, { useCallback, useEffect, useMemo, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { copyText, fmtBytes, fmtDate, fmtRelative, safeUrl } from "@/lib/format";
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
  Checkbox,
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
  Skeleton,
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
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  BroomIcon,
  CheckIcon,
  ClockCountdownIcon,
  CloudIcon,
  CopyIcon,
  DatabaseIcon,
  DownloadSimpleIcon,
  EyeIcon,
  FileArchiveIcon,
  FileCodeIcon,
  FileHtmlIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  GearIcon,
  HardDrivesIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
  NotebookIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlugsConnectedIcon,
  PlusIcon,
  PushPinIcon,
  SquaresFourIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react";

type ArtifactCategory = "all" | "html" | "image" | "report" | "code" | "config" | "file";
type SortMode = "newest" | "name" | "largest";
type StorageProtocol = "local" | "smb" | "webdav" | "openlist" | "s3" | "http";

interface ArtifactItem {
  id: string;
  title?: string;
  filename?: string;
  ext?: string;
  category?: string;
  mimeType?: string;
  sizeBytes?: number;
  pinned?: boolean;
  isExpired?: boolean;
  daysRemaining?: number;
  roleId?: string;
  roleName?: string;
  roomId?: string;
  roomTitle?: string;
  roomName?: string;
  roomDisbanded?: boolean;
  storagePath?: string;
  previewUrl?: string;
  downloadUrl?: string;
  excerpt?: string;
  content?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface ArtifactStats {
  total?: number;
  totalBytes?: number;
  pinnedCount?: number;
  expiringSoonCount?: number;
}

interface ArtifactRules {
  defaultTargetId: string;
  mirrorTargetIds: string[];
  archivePreset: string;
  pathTemplate: string;
  storageDisplayPath?: string;
  autoArchiveGenerated: boolean;
  autoArchiveUploads: boolean;
  keepLocalMirror: boolean;
  retentionEnabled: boolean;
  retentionDays: number;
  retentionProtectPinned: boolean;
  retentionDeleteMode: string;
  retentionLastRunAt?: string;
  retentionLastSummary?: string;
}

interface StorageTarget {
  id: string;
  name: string;
  protocol: StorageProtocol | string;
  enabled?: boolean;
  isDefault?: boolean;
  builtin?: boolean;
  config?: Record<string, any>;
  lastTestStatus?: string;
  lastTestMessage?: string;
  lastTestedAt?: string;
}

interface CleanupPreviewResult {
  count: number;
  totalBytes: number;
  items: ArtifactItem[];
}

interface TargetFormState {
  name: string;
  protocol: StorageProtocol;
  enabled: boolean;
  isDefault: boolean;
  rootDir: string;
  host: string;
  share: string;
  port: string;
  rootPath: string;
  domain: string;
  authMode: "token" | "password";
  baseUrl: string;
  rootPrefix: string;
  username: string;
  password: string;
  bearerToken: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  keyPrefix: string;
  forcePathStyle: boolean;
  uploadUrl: string;
  uploadMethod: "PUT" | "POST";
  authHeader: string;
  publicBaseUrl: string;
}

const DEFAULT_PATH_TEMPLATE = "{role}/{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}";

const CATEGORY_TABS: Array<{ id: ArtifactCategory; label: string }> = [
  { id: "all", label: "全部" },
  { id: "html", label: "HTML" },
  { id: "image", label: "图片" },
  { id: "report", label: "报告" },
  { id: "code", label: "代码" },
  { id: "config", label: "配置" },
  { id: "file", label: "文件" },
];

const ARCHIVE_PRESETS = [
  {
    id: "role_room_date",
    label: "角色 / 对话 / 日期",
    tpl: "{role}/{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}",
  },
  {
    id: "room_date",
    label: "对话 / 日期",
    tpl: "{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}",
  },
  {
    id: "category_date",
    label: "类型 / 日期",
    tpl: "{category}/{YYYY-MM-DD}/{title}-{shortId}.{ext}",
  },
  {
    id: "date_role",
    label: "日期 / 角色",
    tpl: "{YYYY-MM-DD}/{role}/{title}-{shortId}.{ext}",
  },
];

const PATH_VAR_CHIPS = [
  "{role}",
  "{room}",
  "{category}",
  "{YYYY-MM-DD}",
  "{title}",
  "{shortId}",
  "{ext}",
];

const RETENTION_PRESETS = [7, 14, 30, 90];

const PROTOCOL_LABELS: Record<string, string> = {
  local: "本地 / 挂载目录",
  smb: "SMB (2/3)",
  webdav: "WebDAV",
  openlist: "OpenList (AList)",
  s3: "S3 兼容对象存储",
  http: "HTTP / Webhook",
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "m4v"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "flac", "m4a", "aac"]);
const HTML_EXTS = new Set(["html", "htm", "svg"]);
const TEXT_EXTS = new Set([
  "md",
  "markdown",
  "txt",
  "log",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "ini",
  "conf",
  "cfg",
  "env",
  "xml",
  "js",
  "mjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "sh",
  "bash",
  "ps1",
  "sql",
  "css",
  "scss",
  "go",
  "rs",
  "java",
  "c",
  "cpp",
  "h",
  "dockerfile",
]);

function getArtifactExt(art?: ArtifactItem | null): string {
  if (!art) return "";
  const explicit = String(art.ext || "")
    .trim()
    .toLowerCase()
    .replace(/^\.+/, "");
  if (explicit) return explicit;
  const fn = String(art.filename || art.storagePath || art.title || "").trim();
  const idx = fn.lastIndexOf(".");
  if (idx > 0 && idx < fn.length - 1) {
    return fn.slice(idx + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
  }
  return "";
}

function getDisplayName(art?: ArtifactItem | null): string {
  if (!art) return "未命名文件";
  const title = String(art.title || "").trim();
  const fn = String(art.filename || "").trim();
  const ext = getArtifactExt(art);
  if (title) {
    if (
      ext &&
      !title.toLowerCase().endsWith(`.${ext}`) &&
      fn &&
      fn.toLowerCase().endsWith(`.${ext}`)
    ) {
      return `${title}.${ext}`;
    }
    return title;
  }
  return fn || art.id || "未命名文件";
}

function detectPreviewKind(
  art?: ArtifactItem | null
): "image" | "video" | "audio" | "pdf" | "html" | "text" | "binary" {
  if (!art) return "binary";
  const ext = getArtifactExt(art);
  const mime = String(art.mimeType || "").toLowerCase();
  const cat = String(art.category || "").toLowerCase();
  if (HTML_EXTS.has(ext) || mime.includes("text/html") || mime.includes("image/svg+xml") || cat === "html") {
    return "html";
  }
  if (IMAGE_EXTS.has(ext) || mime.startsWith("image/") || cat === "image") return "image";
  if (VIDEO_EXTS.has(ext) || mime.startsWith("video/")) return "video";
  if (AUDIO_EXTS.has(ext) || mime.startsWith("audio/")) return "audio";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (
    TEXT_EXTS.has(ext) ||
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    cat === "code" ||
    cat === "config" ||
    cat === "report"
  ) {
    return "text";
  }
  return "binary";
}

function getCategoryBadge(art: ArtifactItem): {
  label: string;
  variant: "info" | "warning" | "secondary" | "success" | "outline";
} {
  const c = String(art.category || "").toLowerCase();
  if (c === "html") return { label: "HTML", variant: "info" };
  if (c === "image") return { label: "图片", variant: "warning" };
  if (c === "report") return { label: "报告", variant: "secondary" };
  if (c === "code") return { label: "代码", variant: "success" };
  if (c === "config") return { label: "配置", variant: "outline" };
  return { label: "文件", variant: "outline" };
}

function renderArtifactIcon(art: ArtifactItem) {
  const kind = detectPreviewKind(art);
  if (kind === "image") return <FileImageIcon size={17} className="text-warning-soft-foreground" />;
  if (kind === "video") return <FileVideoIcon size={17} className="text-info-soft-foreground" />;
  if (kind === "html") return <FileHtmlIcon size={17} className="text-info-soft-foreground" />;
  if (kind === "text") {
    const c = String(art.category || "").toLowerCase();
    if (c === "code" || c === "config") {
      return <FileCodeIcon size={17} className="text-success-soft-foreground" />;
    }
    return <FileTextIcon size={17} className="text-muted-foreground" />;
  }
  return <FileArchiveIcon size={17} className="text-muted-foreground" />;
}

function getContentUrl(art: ArtifactItem): string {
  const candidate = art.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`;
  return safeUrl(candidate);
}

function getDownloadUrl(art: ArtifactItem): string {
  if (art.downloadUrl) return safeUrl(art.downloadUrl);
  const base = getContentUrl(art);
  return `${base}${base.includes("?") ? "&" : "?"}download=1`;
}

function triggerBrowserDownload(url: string, filename?: string) {
  const a = document.createElement("a");
  a.href = url;
  if (filename) a.download = filename;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function extractFilenameFromDisposition(header: string | null, fallback: string): string {
  const raw = String(header || "");
  const utf8Match = raw.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // ignore
    }
  }
  const basicMatch = raw.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
  if (basicMatch) {
    return (basicMatch[1] || basicMatch[2] || "").trim() || fallback;
  }
  return fallback;
}

function isProtectedLocalTarget(t?: StorageTarget | null): boolean {
  if (!t) return false;
  return Boolean(t.builtin || t.id === "target-local-default" || t.id === "local-default");
}

function formatTargetLocation(t: StorageTarget, defaultLocalRoot: string): string {
  const cfg = t.config || {};
  const proto = String(t.protocol || "local").toLowerCase();
  if (proto === "local") return cfg.rootDir || cfg.baseDir || defaultLocalRoot;
  if (proto === "smb") {
    const host = cfg.host || "未配置主机";
    const port = cfg.port && Number(cfg.port) !== 445 ? `:${cfg.port}` : "";
    const share = String(cfg.share || "").replace(/^\/+|\/+$/g, "");
    const sub = String(cfg.rootPath || cfg.subPath || "").replace(/^\/+|\/+$/g, "");
    return `smb://${host}${port}${share ? `/${share}` : ""}${sub ? `/${sub}` : ""}`;
  }
  if (proto === "openlist") {
    const base = String(cfg.baseUrl || cfg.endpoint || "").replace(/\/+$/, "") || "未配置地址";
    const rp = String(cfg.rootPath || cfg.rootPrefix || "").trim();
    return rp ? `${base} · ${rp.startsWith("/") ? rp : `/${rp}`}` : base;
  }
  if (proto === "webdav") {
    const base = String(cfg.baseUrl || cfg.endpoint || "").replace(/\/+$/, "") || "未配置地址";
    const rp = String(cfg.rootPrefix || cfg.rootPath || "").replace(/^\/+|\/+$/g, "");
    return rp ? `${base}/${rp}` : base;
  }
  if (proto === "s3") {
    const ep = String(cfg.endpoint || "").replace(/\/+$/, "") || "未配置 Endpoint";
    const bucket = String(cfg.bucket || "").trim();
    const kp = String(cfg.keyPrefix || cfg.prefix || "").replace(/^\/+|\/+$/g, "");
    return `${ep}${bucket ? ` / ${bucket}` : ""}${kp ? `/${kp}` : ""}`;
  }
  return cfg.uploadUrl || cfg.endpoint || "未配置地址";
}

function renderPathPreview(template: string, rootBase: string): string {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const rel = (template.trim() || DEFAULT_PATH_TEMPLATE)
    .replace(/\{role\}/g, "开发员")
    .replace(/\{room\}/g, "主助理")
    .replace(/\{category\}/g, "report")
    .replace(/\{YYYY-MM-DD\}/g, `${yyyy}-${mm}-${dd}`)
    .replace(/\{YYYY\}/g, yyyy)
    .replace(/\{MM\}/g, mm)
    .replace(/\{DD\}/g, dd)
    .replace(/\{title\}/g, "系统诊断报告")
    .replace(/\{shortId\}/g, "a1b2c3d4")
    .replace(/\{ext\}/g, "md")
    .replace(/^\/+/, "");
  return `${rootBase.replace(/[\\/]+$/, "")}/${rel}`;
}

function createEmptyTargetForm(protocol: StorageProtocol = "smb"): TargetFormState {
  return {
    name: "",
    protocol,
    enabled: true,
    isDefault: false,
    rootDir: "",
    host: "",
    share: "",
    port: "445",
    rootPath: "",
    domain: "",
    authMode: "token",
    baseUrl: "",
    rootPrefix: "",
    username: "",
    password: "",
    bearerToken: "",
    endpoint: "",
    region: "us-east-1",
    bucket: "",
    accessKeyId: "",
    secretAccessKey: "",
    keyPrefix: "kuro-artifacts",
    forcePathStyle: true,
    uploadUrl: "",
    uploadMethod: "PUT",
    authHeader: "",
    publicBaseUrl: "",
  };
}

function targetToForm(t: StorageTarget): TargetFormState {
  const cfg = t.config || {};
  const proto = (["local", "smb", "webdav", "openlist", "s3", "http"].includes(
    String(t.protocol || "")
  )
    ? t.protocol
    : "local") as StorageProtocol;
  return {
    ...createEmptyTargetForm(proto),
    name: t.name || "",
    protocol: proto,
    enabled: t.enabled !== false,
    isDefault: Boolean(t.isDefault),
    rootDir: cfg.rootDir || cfg.baseDir || "",
    host: cfg.host || "",
    share: cfg.share || "",
    port: String(cfg.port || 445),
    rootPath: cfg.rootPath || cfg.subPath || "",
    domain: cfg.domain || "",
    authMode: cfg.authMode === "password" ? "password" : "token",
    baseUrl: cfg.baseUrl || cfg.endpoint || "",
    rootPrefix: cfg.rootPrefix || cfg.rootPath || "",
    username: cfg.username || "",
    password: "",
    bearerToken: "",
    endpoint: cfg.endpoint || "",
    region: cfg.region || "us-east-1",
    bucket: cfg.bucket || "",
    accessKeyId: cfg.accessKeyId || "",
    secretAccessKey: "",
    keyPrefix: cfg.keyPrefix || cfg.prefix || "kuro-artifacts",
    forcePathStyle: cfg.forcePathStyle !== false,
    uploadUrl: cfg.uploadUrl || "",
    uploadMethod: String(cfg.uploadMethod || "PUT").toUpperCase() === "POST" ? "POST" : "PUT",
    authHeader: "",
    publicBaseUrl: cfg.publicBaseUrl || cfg.downloadUrlTemplate || "",
  };
}

export function AgentArtifactsView() {
  const { pushToast } = useApp();

  const [activeTab, setActiveTab] = useState<"vault" | "storage">("vault");

  // Vault explorer state
  const [artifacts, setArtifacts] = useState<ArtifactItem[]>([]);
  const [stats, setStats] = useState<ArtifactStats>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [filterCategory, setFilterCategory] = useState<ArtifactCategory>("all");
  const [filterPinned, setFilterPinned] = useState(false);
  const [filterQ, setFilterQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [filterSort, setFilterSort] = useState<SortMode>("newest");
  const [viewMode, setViewMode] = useState<"table" | "grid">("table");

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [zipDownloading, setZipDownloading] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  // Inline rename & single actions
  const [renamingId, setRenamingId] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [exportingNoteId, setExportingNoteId] = useState("");
  const [singleDeleteTarget, setSingleDeleteTarget] = useState<ArtifactItem | null>(null);
  const [singleDeleteBusy, setSingleDeleteBusy] = useState(false);

  // Preview dialog state
  const [previewItem, setPreviewItem] = useState<ArtifactItem | null>(null);
  const [previewDetail, setPreviewDetail] = useState<ArtifactItem | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewHtmlMode, setPreviewHtmlMode] = useState<"sandbox" | "source">("sandbox");

  // Storage & retention rules state
  const [storageLoading, setStorageLoading] = useState(false);
  const [defaultLocalRoot, setDefaultLocalRoot] = useState("/app/kuro-cache");
  const [targets, setTargets] = useState<StorageTarget[]>([]);
  const [rules, setRules] = useState<ArtifactRules>({
    defaultTargetId: "target-local-default",
    mirrorTargetIds: [],
    archivePreset: "role_room_date",
    pathTemplate: DEFAULT_PATH_TEMPLATE,
    storageDisplayPath: "",
    autoArchiveGenerated: true,
    autoArchiveUploads: true,
    keepLocalMirror: true,
    retentionEnabled: true,
    retentionDays: 30,
    retentionProtectPinned: true,
    retentionDeleteMode: "file_and_record",
    retentionLastRunAt: "",
    retentionLastSummary: "",
  });
  const [rulesSaving, setRulesSaving] = useState(false);
  const [cleanupPreviewLoading, setCleanupPreviewLoading] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<CleanupPreviewResult | null>(null);
  const [cleanupConfirmOpen, setCleanupConfirmOpen] = useState(false);
  const [cleanupRunning, setCleanupRunning] = useState(false);

  // Storage target CRUD state
  const [testingTargetId, setTestingTargetId] = useState("");
  const [targetDialogOpen, setTargetDialogOpen] = useState(false);
  const [editingTargetId, setEditingTargetId] = useState("");
  const [targetForm, setTargetForm] = useState<TargetFormState>(() => createEmptyTargetForm("smb"));
  const [targetFormSaving, setTargetFormSaving] = useState(false);
  const [deleteTargetConfirm, setDeleteTargetConfirm] = useState<StorageTarget | null>(null);
  const [deleteTargetBusy, setDeleteTargetBusy] = useState(false);

  // Debounce search query
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(filterQ.trim()), 260);
    return () => window.clearTimeout(t);
  }, [filterQ]);

  const fetchArtifacts = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setLoadError("");
      }
      try {
        const qs = new URLSearchParams({
          includeDisbanded: "1",
          sort: filterSort,
        });
        if (filterCategory !== "all") qs.set("category", filterCategory);
        if (filterPinned) qs.set("pinned", "1");
        if (debouncedQ) qs.set("q", debouncedQ);

        const data = await apiGet<any>(`/api/agent-chat/artifacts?${qs.toString()}`);
        const list: ArtifactItem[] = Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.artifacts)
            ? data.artifacts
            : [];
        setArtifacts(list);
        if (data?.stats) {
          setStats(data.stats);
        }
        setSelectedIds((prev) => {
          const valid = new Set(list.map((a) => a.id));
          const next = new Set<string>();
          prev.forEach((id) => {
            if (valid.has(id)) next.add(id);
          });
          return next;
        });
        setLoadError("");
      } catch (err: any) {
        const msg = err?.message || "加载文件库失败";
        setLoadError(msg);
        if (!silent) pushToast(msg, "error");
      } finally {
        setLoading(false);
      }
    },
    [filterCategory, filterPinned, debouncedQ, filterSort, pushToast]
  );

  const fetchStorageAndRules = useCallback(async () => {
    setStorageLoading(true);
    try {
      const [tRes, rRes] = await Promise.all([
        apiGet<any>("/api/agent-chat/storage-targets").catch(() => null),
        apiGet<any>("/api/agent-chat/artifact-rules").catch(() => null),
      ]);
      if (Array.isArray(tRes?.targets)) setTargets(tRes.targets);
      if (typeof tRes?.defaultLocalRoot === "string" && tRes.defaultLocalRoot.trim()) {
        setDefaultLocalRoot(tRes.defaultLocalRoot.trim());
      }
      if (rRes && typeof rRes === "object") {
        const src = rRes.rules && typeof rRes.rules === "object" ? rRes.rules : rRes;
        if (typeof rRes.defaultLocalRoot === "string" && rRes.defaultLocalRoot.trim()) {
          setDefaultLocalRoot(rRes.defaultLocalRoot.trim());
        }
        setRules((prev) => ({
          ...prev,
          defaultTargetId: src.defaultTargetId || prev.defaultTargetId,
          mirrorTargetIds: Array.isArray(src.mirrorTargetIds)
            ? src.mirrorTargetIds
            : prev.mirrorTargetIds,
          archivePreset: src.archivePreset ?? prev.archivePreset,
          pathTemplate: String(src.pathTemplate || "").trim() || prev.pathTemplate,
          storageDisplayPath: src.storageDisplayPath || rRes.storageDisplayPath || prev.storageDisplayPath,
          autoArchiveGenerated:
            src.autoArchiveGenerated !== undefined
              ? Boolean(src.autoArchiveGenerated)
              : prev.autoArchiveGenerated,
          autoArchiveUploads:
            src.autoArchiveUploads !== undefined
              ? Boolean(src.autoArchiveUploads)
              : prev.autoArchiveUploads,
          keepLocalMirror:
            src.keepLocalMirror !== undefined ? Boolean(src.keepLocalMirror) : prev.keepLocalMirror,
          retentionEnabled:
            src.retentionEnabled !== undefined
              ? Boolean(src.retentionEnabled)
              : prev.retentionEnabled,
          retentionDays:
            Number.isFinite(Number(src.retentionDays)) && Number(src.retentionDays) > 0
              ? Math.round(Number(src.retentionDays))
              : prev.retentionDays,
          retentionProtectPinned:
            src.retentionProtectPinned !== undefined
              ? Boolean(src.retentionProtectPinned)
              : prev.retentionProtectPinned,
          retentionDeleteMode: src.retentionDeleteMode || prev.retentionDeleteMode,
          retentionLastRunAt: src.retentionLastRunAt ?? prev.retentionLastRunAt,
          retentionLastSummary: src.retentionLastSummary ?? prev.retentionLastSummary,
        }));
      }
    } finally {
      setStorageLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchArtifacts(false);
  }, [fetchArtifacts]);

  useEffect(() => {
    if (activeTab === "storage") {
      fetchStorageAndRules();
    }
  }, [activeTab, fetchStorageAndRules]);

  const kpiTotal = stats.total ?? artifacts.length;
  const kpiBytes =
    stats.totalBytes ?? artifacts.reduce((sum, a) => sum + Number(a.sizeBytes || 0), 0);
  const kpiPinned =
    stats.pinnedCount ?? artifacts.filter((a) => Boolean(a.pinned)).length;
  const kpiExpiring =
    stats.expiringSoonCount ??
    artifacts.filter(
      (a) =>
        !a.pinned &&
        (a.isExpired ||
          (typeof a.daysRemaining === "number" && a.daysRemaining <= 7))
    ).length;

  const allSelected = artifacts.length > 0 && selectedIds.size === artifacts.length;

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(artifacts.map((a) => a.id)));
    }
  }

  // Batch actions
  async function handleBatchDownload() {
    const ids = Array.from(selectedIds);
    if (!ids.length || zipDownloading) return;
    setZipDownloading(true);
    try {
      const res = await fetch("/api/agent-chat/artifacts/batch-download", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, archiveName: "kuro-artifacts" }),
      });
      if (!res.ok) {
        let msg = `打包下载失败 (${res.status})`;
        try {
          const errJson = await res.json();
          msg = errJson?.error || errJson?.message || msg;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const dlName = extractFilenameFromDisposition(
        res.headers.get("content-disposition"),
        "kuro-artifacts.zip"
      );
      const blobUrl = URL.createObjectURL(blob);
      triggerBrowserDownload(blobUrl, dlName);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 6000);
      pushToast(`已打包下载 ${ids.length} 个文件`, "success", dlName);
    } catch (err: any) {
      pushToast(err?.message || "打包下载失败", "error");
    } finally {
      setZipDownloading(false);
    }
  }

  async function handleBatchPin(pinned: boolean) {
    const ids = Array.from(selectedIds);
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      await apiPost("/api/agent-chat/artifacts/batch-pin", { ids, pinned });
      const idSet = new Set(ids);
      setArtifacts((prev) => prev.map((a) => (idSet.has(a.id) ? { ...a, pinned } : a)));
      pushToast(
        pinned ? `已批量收藏 ${ids.length} 个文件（自动清理免删）` : `已取消 ${ids.length} 个文件的收藏`,
        "success"
      );
      fetchArtifacts(true);
    } catch (err: any) {
      pushToast(err?.message || "批量收藏操作失败", "error");
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleBatchDelete(keepFile: boolean) {
    const ids = Array.from(selectedIds);
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      await apiPost("/api/agent-chat/artifacts/batch-delete", { ids, keepFile });
      const idSet = new Set(ids);
      setArtifacts((prev) => prev.filter((a) => !idSet.has(a.id)));
      setSelectedIds(new Set());
      setBatchDeleteOpen(false);
      pushToast(
        keepFile ? `已移除 ${ids.length} 条索引记录（原文件已保留）` : `已删除 ${ids.length} 个文件与记录`,
        "success"
      );
      fetchArtifacts(true);
    } catch (err: any) {
      pushToast(err?.message || "批量删除失败", "error");
    } finally {
      setBatchBusy(false);
    }
  }

  // Single item actions
  async function handleTogglePin(art: ArtifactItem) {
    const nextPinned = !art.pinned;
    try {
      await apiPatch(`/api/agent-chat/artifacts/${encodeURIComponent(art.id)}`, {
        pinned: nextPinned,
      });
      setArtifacts((prev) =>
        prev.map((a) => (a.id === art.id ? { ...a, pinned: nextPinned } : a))
      );
      if (previewDetail?.id === art.id) {
        setPreviewDetail((prev) => (prev ? { ...prev, pinned: nextPinned } : prev));
      }
      pushToast(nextPinned ? "已收藏（自动清理免删）" : "已取消收藏", "success");
      fetchArtifacts(true);
    } catch (err: any) {
      pushToast(err?.message || "更新收藏状态失败", "error");
    }
  }

  function startInlineRename(art: ArtifactItem) {
    setRenamingId(art.id);
    setRenameDraft(art.title || art.filename || "");
  }

  async function commitInlineRename(art: ArtifactItem) {
    const nextTitle = renameDraft.trim();
    if (!nextTitle) {
      setRenamingId("");
      return;
    }
    setRenameBusy(true);
    try {
      const res = await apiPatch<any>(`/api/agent-chat/artifacts/${encodeURIComponent(art.id)}`, {
        title: nextTitle,
      });
      const updated = res?.artifact;
      setArtifacts((prev) =>
        prev.map((a) =>
          a.id === art.id ? { ...a, ...(updated || {}), title: nextTitle } : a
        )
      );
      setRenamingId("");
      pushToast("文件已重命名", "success");
    } catch (err: any) {
      pushToast(err?.message || "重命名失败", "error");
    } finally {
      setRenameBusy(false);
    }
  }

  async function handleExportNote(art: ArtifactItem) {
    if (exportingNoteId) return;
    setExportingNoteId(art.id);
    try {
      await apiPost(`/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/export-note`, {});
      pushToast("已转存至「个人空间 → 随手记」", "success");
    } catch (err: any) {
      pushToast(err?.message || "转存随手记失败", "error");
    } finally {
      setExportingNoteId("");
    }
  }

  async function handleConfirmSingleDelete(keepFile: boolean) {
    if (!singleDeleteTarget || singleDeleteBusy) return;
    const id = singleDeleteTarget.id;
    setSingleDeleteBusy(true);
    try {
      await apiDelete(
        `/api/agent-chat/artifacts/${encodeURIComponent(id)}${keepFile ? "?keepFile=1" : ""}`
      );
      setArtifacts((prev) => prev.filter((a) => a.id !== id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      if (previewItem?.id === id) setPreviewItem(null);
      setSingleDeleteTarget(null);
      pushToast(keepFile ? "已移除产物索引（原文件保留）" : "已删除文件与记录", "success");
      fetchArtifacts(true);
    } catch (err: any) {
      pushToast(err?.message || "删除失败", "error");
    } finally {
      setSingleDeleteBusy(false);
    }
  }

  async function openPreview(art: ArtifactItem) {
    setPreviewItem(art);
    setPreviewDetail(art);
    setPreviewText(null);
    setPreviewHtmlMode("sandbox");
    setPreviewLoading(true);

    try {
      const detailRes = await apiGet<any>(
        `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}`
      ).catch(() => null);
      const merged: ArtifactItem = detailRes?.artifact ? { ...art, ...detailRes.artifact } : art;
      setPreviewDetail(merged);

      const kind = detectPreviewKind(merged);
      if (kind === "text" || kind === "html") {
        if (typeof merged.content === "string" && merged.content.length > 0) {
          setPreviewText(merged.content);
        } else {
          const url = getContentUrl(merged);
          const resp = await fetch(url, { credentials: "same-origin" });
          if (resp.ok) {
            const txt = await resp.text();
            setPreviewText(txt.slice(0, 400_000));
          }
        }
      }
    } catch {
      // ignore preview error, fallback download still available
    } finally {
      setPreviewLoading(false);
    }
  }

  // Storage & rules handlers
  async function handleSaveRules() {
    if (rulesSaving) return;
    setRulesSaving(true);
    try {
      const clampedDays = Math.max(1, Math.min(3650, Math.round(Number(rules.retentionDays) || 30)));
      const payload = {
        defaultTargetId: rules.defaultTargetId || "target-local-default",
        mirrorTargetIds: rules.mirrorTargetIds.filter((id) => id !== rules.defaultTargetId),
        archivePreset: rules.archivePreset || undefined,
        pathTemplate: rules.pathTemplate.trim() || DEFAULT_PATH_TEMPLATE,
        autoArchiveGenerated: rules.autoArchiveGenerated,
        autoArchiveUploads: rules.autoArchiveUploads,
        keepLocalMirror: rules.keepLocalMirror,
        retentionEnabled: rules.retentionEnabled,
        retentionDays: clampedDays,
        retentionProtectPinned: rules.retentionProtectPinned,
        retentionDeleteMode: rules.retentionDeleteMode || "file_and_record",
      };
      const res = await apiPut<any>("/api/agent-chat/artifact-rules", payload);
      const src = res?.rules && typeof res.rules === "object" ? res.rules : payload;
      setRules((prev) => ({ ...prev, ...src, retentionDays: clampedDays }));
      setCleanupPreview(null);
      pushToast("存储与清理规则已保存并生效", "success");
    } catch (err: any) {
      pushToast(err?.message || "保存规则失败", "error");
    } finally {
      setRulesSaving(false);
    }
  }

  async function handleCleanupPreview() {
    if (cleanupPreviewLoading) return;
    setCleanupPreviewLoading(true);
    try {
      const res = await apiPost<any>("/api/agent-chat/artifacts/cleanup/preview", {
        retentionDays: Math.max(1, Math.min(3650, Math.round(Number(rules.retentionDays) || 30))),
        protectPinned: rules.retentionProtectPinned,
        deleteMode: rules.retentionDeleteMode,
      });
      const result: CleanupPreviewResult = {
        count: Number(res?.count ?? (Array.isArray(res?.items) ? res.items.length : 0)),
        totalBytes: Number(res?.totalBytes ?? 0),
        items: Array.isArray(res?.items) ? res.items : [],
      };
      setCleanupPreview(result);
      if (result.count === 0) {
        pushToast("当前没有符合清理条件的过期文件", "success");
      }
    } catch (err: any) {
      pushToast(err?.message || "预演待清理清单失败", "error");
    } finally {
      setCleanupPreviewLoading(false);
    }
  }

  async function handleCleanupRun() {
    if (cleanupRunning) return;
    setCleanupRunning(true);
    try {
      const res = await apiPost<any>("/api/agent-chat/artifacts/cleanup/run", {
        retentionDays: Math.max(1, Math.min(3650, Math.round(Number(rules.retentionDays) || 30))),
        protectPinned: rules.retentionProtectPinned,
        deleteMode: rules.retentionDeleteMode,
      });
      const deletedCount = Number(res?.deletedCount ?? 0);
      const freedBytes = Number(res?.freedBytes ?? 0);
      setCleanupConfirmOpen(false);
      setCleanupPreview(null);
      if (res?.lastRunAt || res?.summary) {
        setRules((prev) => ({
          ...prev,
          retentionLastRunAt: res.lastRunAt || prev.retentionLastRunAt,
          retentionLastSummary: res.summary || prev.retentionLastSummary,
        }));
      }
      pushToast(
        deletedCount > 0
          ? `已清理 ${deletedCount} 个过期文件，释放 ${fmtBytes(freedBytes)}`
          : "执行完成：当前没有需要清理的过期文件",
        "success"
      );
      await Promise.all([fetchArtifacts(true), fetchStorageAndRules()]);
    } catch (err: any) {
      pushToast(err?.message || "执行清理失败", "error");
    } finally {
      setCleanupRunning(false);
    }
  }

  // Storage targets CRUD
  function openAddTargetDialog() {
    setEditingTargetId("");
    setTargetForm(createEmptyTargetForm("smb"));
    setTargetDialogOpen(true);
  }

  function openEditTargetDialog(t: StorageTarget) {
    setEditingTargetId(t.id);
    setTargetForm(targetToForm(t));
    setTargetDialogOpen(true);
  }

  async function handleSaveTarget(e: React.FormEvent) {
    e.preventDefault();
    if (targetFormSaving) return;
    const name = targetForm.name.trim();
    if (!name) {
      pushToast("请填写存储目标名称", "warning");
      return;
    }

    const config: Record<string, any> = {};
    const proto = targetForm.protocol;
    if (proto === "local") {
      config.rootDir = targetForm.rootDir.trim();
    } else if (proto === "smb") {
      config.host = targetForm.host.trim();
      config.share = targetForm.share.trim();
      config.port = Math.max(1, Math.min(65535, Number(targetForm.port) || 445));
      config.rootPath = targetForm.rootPath.trim();
      config.username = targetForm.username.trim();
      config.domain = targetForm.domain.trim();
      if (targetForm.password.trim()) config.password = targetForm.password.trim();
      if (!config.host || !config.share) {
        pushToast("请填写 SMB 主机地址和共享名", "warning");
        return;
      }
    } else if (proto === "openlist") {
      config.baseUrl = targetForm.baseUrl.trim();
      config.rootPath = targetForm.rootPath.trim() || "/kuro-artifacts";
      config.authMode = targetForm.authMode;
      if (targetForm.authMode === "token") {
        if (targetForm.bearerToken.trim()) {
          config.bearerToken = targetForm.bearerToken.trim();
          config.token = targetForm.bearerToken.trim();
        }
      } else {
        config.username = targetForm.username.trim();
        if (targetForm.password.trim()) config.password = targetForm.password.trim();
      }
      if (!config.baseUrl) {
        pushToast("请填写 OpenList 服务地址", "warning");
        return;
      }
    } else if (proto === "webdav") {
      config.baseUrl = targetForm.baseUrl.trim();
      config.username = targetForm.username.trim();
      config.rootPrefix = targetForm.rootPrefix.trim();
      config.rootPath = targetForm.rootPrefix.trim();
      if (targetForm.password.trim()) config.password = targetForm.password.trim();
      if (targetForm.bearerToken.trim()) config.bearerToken = targetForm.bearerToken.trim();
      if (!config.baseUrl) {
        pushToast("请填写 WebDAV 服务地址", "warning");
        return;
      }
    } else if (proto === "s3") {
      config.endpoint = targetForm.endpoint.trim();
      config.region = targetForm.region.trim() || "us-east-1";
      config.bucket = targetForm.bucket.trim();
      config.accessKeyId = targetForm.accessKeyId.trim();
      config.keyPrefix = targetForm.keyPrefix.trim();
      config.prefix = targetForm.keyPrefix.trim();
      config.forcePathStyle = targetForm.forcePathStyle;
      if (targetForm.secretAccessKey.trim()) {
        config.secretAccessKey = targetForm.secretAccessKey.trim();
      }
      if (!config.endpoint || !config.bucket) {
        pushToast("请填写 S3 Endpoint 和 Bucket", "warning");
        return;
      }
    } else if (proto === "http") {
      config.uploadUrl = targetForm.uploadUrl.trim();
      config.uploadMethod = targetForm.uploadMethod;
      if (targetForm.publicBaseUrl.trim()) {
        config.publicBaseUrl = targetForm.publicBaseUrl.trim();
        config.downloadUrlTemplate = targetForm.publicBaseUrl.trim();
      }
      if (targetForm.authHeader.trim()) config.authHeader = targetForm.authHeader.trim();
      if (!config.uploadUrl) {
        pushToast("请填写 HTTP 上传地址", "warning");
        return;
      }
    }

    const payload = {
      name,
      protocol: proto,
      enabled: targetForm.enabled,
      isDefault: targetForm.isDefault,
      config,
    };

    setTargetFormSaving(true);
    try {
      if (editingTargetId) {
        await apiPut(
          `/api/agent-chat/storage-targets/${encodeURIComponent(editingTargetId)}`,
          payload
        );
        pushToast(`已更新存储目标「${name}」`, "success");
      } else {
        await apiPost("/api/agent-chat/storage-targets", payload);
        pushToast(`已新增存储目标「${name}」`, "success");
      }
      setTargetDialogOpen(false);
      await fetchStorageAndRules();
    } catch (err: any) {
      pushToast(err?.message || "保存存储目标失败", "error");
    } finally {
      setTargetFormSaving(false);
    }
  }

  async function handleTestTarget(id: string) {
    if (testingTargetId) return;
    setTestingTargetId(id);
    try {
      const res = await apiPost<any>(
        `/api/agent-chat/storage-targets/${encodeURIComponent(id)}/test`,
        {}
      );
      const inner = res?.result && typeof res.result === "object" ? res.result : null;
      const ok = inner ? Boolean(inner.ok) : Boolean(res?.ok);
      const latencyMs = inner?.latencyMs ?? res?.latencyMs ?? 0;
      const message = inner?.message ?? res?.message ?? res?.error ?? (ok ? "连通正常" : "测试失败");
      setTargets((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                ...(res?.target || {}),
                lastTestStatus: ok ? "ok" : "error",
                lastTestMessage: message,
                lastTestedAt: res?.target?.lastTestedAt || new Date().toISOString(),
              }
            : t
        )
      );
      pushToast(
        ok ? `连通测试成功 (${latencyMs}ms)` : "连通测试失败",
        ok ? "success" : "warning",
        message
      );
    } catch (err: any) {
      pushToast(err?.message || "测试连通失败", "error");
    } finally {
      setTestingTargetId("");
    }
  }

  async function handleConfirmDeleteTarget() {
    if (!deleteTargetConfirm || deleteTargetBusy) return;
    const id = deleteTargetConfirm.id;
    setDeleteTargetBusy(true);
    try {
      await apiDelete(`/api/agent-chat/storage-targets/${encodeURIComponent(id)}`);
      setDeleteTargetConfirm(null);
      pushToast("已删除外置存储目标", "success");
      await fetchStorageAndRules();
    } catch (err: any) {
      pushToast(err?.message || "删除存储目标失败", "error");
    } finally {
      setDeleteTargetBusy(false);
    }
  }

  const activePreviewKind = useMemo(() => detectPreviewKind(previewDetail || previewItem), [
    previewDetail,
    previewItem,
  ]);

  const previewExamplePath = useMemo(() => {
    const defTarget = targets.find((t) => t.id === rules.defaultTargetId);
    const rootBase = defTarget
      ? formatTargetLocation(defTarget, defaultLocalRoot)
      : defaultLocalRoot;
    return renderPathPreview(rules.pathTemplate, rootBase);
  }, [rules.pathTemplate, rules.defaultTargetId, targets, defaultLocalRoot]);

  return (
    <PageFrame>
      <PageHeader
        title="产物文件中心"
        description="集中管理 AI 协同生成的文档、网页、图片与代码产物，支持打包导出、随手记归档与多协议外置存储。"
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (activeTab === "storage") fetchStorageAndRules();
                else fetchArtifacts(false);
              }}
            >
              <ArrowsClockwiseIcon size={15} />
              刷新
            </Button>
            {activeTab === "storage" && (
              <Button size="sm" onClick={openAddTargetDialog}>
                <PlusIcon size={15} />
                新增存储目标
              </Button>
            )}
          </>
        }
      />

      {/* Main Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(v: any) => setActiveTab(v === "storage" ? "storage" : "vault")}
        className="space-y-3.5"
      >
        <ToolbarBar
          className="border-b border-border pb-2.5"
          left={
            <TabsList>
              <TabsTrigger value="vault" className="gap-1.5">
                <FileArchiveIcon size={15} />
                <span>文件库</span>
                <Badge variant="secondary" className="ml-0.5 font-mono tabular-nums">
                  {kpiTotal}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="storage" className="gap-1.5">
                <HardDrivesIcon size={15} />
                <span>存储与清理规则</span>
              </TabsTrigger>
            </TabsList>
          }
        />

        {/* Tab 1: Vault Explorer */}
        <TabsContent value="vault" className="space-y-3.5">
          {/* Compact KPI Strip */}
          <KpiStrip columns={4}>
            <KpiCard
              label="产物总数"
              value={<span className="font-mono">{kpiTotal}</span>}
              hint={`当前视图显示 ${artifacts.length} 项`}
              icon={<FileArchiveIcon size={15} />}
            />
            <KpiCard
              label="总占用空间"
              value={<span className="font-mono">{fmtBytes(kpiBytes)}</span>}
              hint="含本地缓存与已归档产物"
              icon={<HardDrivesIcon size={15} />}
            />
            <KpiCard
              label="已收藏（免清理）"
              value={<span className="font-mono">{kpiPinned}</span>}
              hint="受保留策略保护，跳过过期删除"
              tone="warning"
            />
            <KpiCard
              label="7 天内即将过期"
              value={<span className="font-mono">{kpiExpiring}</span>}
              hint="可在「存储与清理规则」调整保留周期"
              tone={kpiExpiring > 0 ? "destructive" : "default"}
            />
          </KpiStrip>

          {/* Flat Filter Toolbar */}
          <div className="space-y-2.5 border-b border-border pb-3">
            <ToolbarBar
              left={
                <>
                  <div className="relative min-w-52 flex-1 sm:max-w-xs">
                    <MagnifyingGlassIcon
                      size={14}
                      className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      size="sm"
                      value={filterQ}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setFilterQ(e.target.value)
                      }
                      placeholder="搜索文件名、角色、对话或路径…"
                      className="pl-8"
                    />
                  </div>

                  <Button
                    variant={filterPinned ? "default" : "outline"}
                    size="sm"
                    onClick={() => setFilterPinned((v) => !v)}
                  >
                    <PushPinIcon size={14} weight={filterPinned ? "fill" : "regular"} />
                    仅看已收藏
                  </Button>
                </>
              }
              right={
                <>
                  <Select
                    value={filterSort}
                    onValueChange={(v: any) => {
                      if (v) setFilterSort(v as SortMode);
                    }}
                    size="sm"
                  >
                    <SelectTrigger className="w-32">
                      <SelectValue placeholder="排序方式" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="newest">最新优先</SelectItem>
                        <SelectItem value="name">按名称排序</SelectItem>
                        <SelectItem value="largest">按大小排序</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>

                  <SegmentedControl
                    value={viewMode}
                    onValueChange={(v: any) => {
                      if (v === "table" || v === "grid") setViewMode(v);
                    }}
                    size="sm"
                  >
                    <SegmentedControlItem value="table" aria-label="列表视图">
                      <ListBulletsIcon size={15} />
                    </SegmentedControlItem>
                    <SegmentedControlItem value="grid" aria-label="网格视图">
                      <SquaresFourIcon size={15} />
                    </SegmentedControlItem>
                  </SegmentedControl>
                </>
              }
            />

            <div className="overflow-x-auto">
              <SegmentedControl
                value={filterCategory}
                onValueChange={(v: any) => {
                  if (v) setFilterCategory(v as ArtifactCategory);
                }}
                size="sm"
              >
                {CATEGORY_TABS.map((cat) => (
                  <SegmentedControlItem key={cat.id} value={cat.id}>
                    {cat.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          </div>

          {/* Multi-select Batch Bar */}
          {selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Badge variant="default" className="font-mono tabular-nums">
                  已选 {selectedIds.size} 项
                </Badge>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setSelectedIds(new Set())}
                >
                  取消选择
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  busy={zipDownloading}
                  onClick={handleBatchDownload}
                >
                  <DownloadSimpleIcon size={14} />
                  打包下载 ZIP
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={batchBusy}
                  onClick={() => handleBatchPin(true)}
                >
                  <PushPinIcon size={14} />
                  批量收藏
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={batchBusy}
                  onClick={() => handleBatchPin(false)}
                >
                  取消收藏
                </Button>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={batchBusy}
                  onClick={() => setBatchDeleteOpen(true)}
                >
                  <TrashIcon size={14} />
                  批量删除
                </Button>
              </div>
            </div>
          )}

          {/* Content Area */}
          {loading && artifacts.length === 0 ? (
            <LoadingGrid count={4} />
          ) : loadError && artifacts.length === 0 ? (
            <Alert variant="destructive">
              <AlertDescription className="flex items-center justify-between gap-3">
                <span>{loadError}</span>
                <Button variant="outline" size="xs" onClick={() => fetchArtifacts(false)}>
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          ) : artifacts.length === 0 ? (
            <EmptyBlock
              icon={<FileArchiveIcon size={22} />}
              title="当前筛选下暂无产物文件"
              description="AI 协同对话中生成的网页、图片、代码和报告会自动归档到此处。"
              action={
                filterCategory !== "all" || filterPinned || filterQ ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setFilterCategory("all");
                      setFilterPinned(false);
                      setFilterQ("");
                    }}
                  >
                    重置筛选条件
                  </Button>
                ) : undefined
              }
            />
          ) : viewMode === "table" ? (
            <SectionCard flush>
              <div className="overflow-x-auto border-b border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          checked={allSelected}
                          onCheckedChange={() => toggleSelectAll()}
                          aria-label="全选"
                        />
                      </TableHead>
                      <TableHead>文件名称</TableHead>
                      <TableHead className="w-24">类型</TableHead>
                      <TableHead className="w-40">来源角色 / 会话</TableHead>
                      <TableHead className="w-24 text-right">大小</TableHead>
                      <TableHead className="w-28">创建时间</TableHead>
                      <TableHead className="w-44 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {artifacts.map((art) => {
                      const checked = selectedIds.has(art.id);
                      const catBadge = getCategoryBadge(art);
                      const isRenaming = renamingId === art.id;
                      const displayName = getDisplayName(art);

                      return (
                        <TableRow key={art.id}>
                          <TableCell>
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => toggleSelect(art.id)}
                              aria-label={`选择 ${displayName}`}
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2.5">
                              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/60">
                                {renderArtifactIcon(art)}
                              </span>
                              <div className="min-w-0 flex-1">
                                {isRenaming ? (
                                  <div className="flex items-center gap-1.5">
                                    <Input
                                      value={renameDraft}
                                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                        setRenameDraft(e.target.value)
                                      }
                                      onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                                        if (e.key === "Enter") commitInlineRename(art);
                                        if (e.key === "Escape") setRenamingId("");
                                      }}
                                      size="sm"
                                      className="h-7 max-w-xs text-xs"
                                      autoFocus
                                    />
                                    <Button
                                      size="icon-xs"
                                      variant="default"
                                      busy={renameBusy}
                                      onClick={() => commitInlineRename(art)}
                                      aria-label="保存名称"
                                    >
                                      <CheckIcon size={13} />
                                    </Button>
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      onClick={() => setRenamingId("")}
                                      aria-label="取消重命名"
                                    >
                                      <XIcon size={13} />
                                    </Button>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => openPreview(art)}
                                      className="max-w-xs truncate text-left text-sm font-medium text-foreground hover:underline sm:max-w-md"
                                      title={displayName}
                                    >
                                      {displayName}
                                    </button>
                                    {art.pinned && (
                                      <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                                        已收藏
                                      </Badge>
                                    )}
                                    {!art.pinned && art.isExpired && (
                                      <Badge variant="destructive" className="px-1.5 py-0 text-[10px]">
                                        已到期
                                      </Badge>
                                    )}
                                    {!art.pinned &&
                                      !art.isExpired &&
                                      typeof art.daysRemaining === "number" &&
                                      art.daysRemaining <= 7 && (
                                        <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                                          剩 {Math.max(0, Math.ceil(art.daysRemaining))} 天
                                        </Badge>
                                      )}
                                  </div>
                                )}
                                {art.storagePath && (
                                  <div className="max-w-md truncate font-mono text-[11px] text-muted-foreground">
                                    {art.storagePath}
                                  </div>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={catBadge.variant}>{catBadge.label}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            <div className="truncate font-medium text-foreground">
                              {art.roleName || "主助理"}
                            </div>
                            <div className="truncate text-[11px]">
                              {art.roomTitle || art.roomName || "主对话"}
                            </div>
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                            {fmtBytes(art.sizeBytes)}
                          </TableCell>
                          <TableCell
                            className="text-xs text-muted-foreground"
                            title={fmtDate(art.createdAt)}
                          >
                            {fmtRelative(art.createdAt)}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center justify-end gap-0.5">
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => openPreview(art)}
                                title="预览"
                                aria-label="预览"
                              >
                                <EyeIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => handleTogglePin(art)}
                                title={art.pinned ? "取消收藏" : "收藏（免清理）"}
                                aria-label="收藏"
                                className={art.pinned ? "text-warning-soft-foreground" : ""}
                              >
                                <PushPinIcon size={14} weight={art.pinned ? "fill" : "regular"} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => startInlineRename(art)}
                                title="重命名"
                                aria-label="重命名"
                              >
                                <PencilSimpleIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                busy={exportingNoteId === art.id}
                                onClick={() => handleExportNote(art)}
                                title="转存到随手记"
                                aria-label="转存随手记"
                              >
                                <NotebookIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() =>
                                  triggerBrowserDownload(getDownloadUrl(art), displayName)
                                }
                                title="下载文件"
                                aria-label="下载"
                              >
                                <DownloadSimpleIcon size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => setSingleDeleteTarget(art)}
                                title="删除"
                                aria-label="删除"
                                className="text-destructive-soft-foreground hover:bg-destructive-soft"
                              >
                                <TrashIcon size={14} />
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
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {artifacts.map((art) => {
                const checked = selectedIds.has(art.id);
                const kind = detectPreviewKind(art);
                const catBadge = getCategoryBadge(art);
                const displayName = getDisplayName(art);
                const isRenaming = renamingId === art.id;

                return (
                  <div
                    key={art.id}
                    className={cn(
                      "overflow-hidden rounded-lg border border-border bg-card/35 transition-colors",
                      checked && "border-primary"
                    )}
                  >
                    <div
                      className="relative flex h-32 cursor-pointer items-center justify-center overflow-hidden border-b border-border bg-muted/35"
                      onClick={() => openPreview(art)}
                    >
                      {kind === "image" ? (
                        <img
                          src={getContentUrl(art)}
                          alt={displayName}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1.5 text-muted-foreground">
                          <div className="flex size-10 items-center justify-center rounded-lg bg-background/80">
                            {renderArtifactIcon(art)}
                          </div>
                          <span className="font-mono text-[11px] uppercase">
                            {getArtifactExt(art) || catBadge.label}
                          </span>
                        </div>
                      )}

                      <div
                        className="absolute top-2 left-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => toggleSelect(art.id)}
                          aria-label={`选择 ${displayName}`}
                        />
                      </div>

                      <div className="absolute top-2 right-2 flex items-center gap-1">
                        {art.pinned && (
                          <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                            已收藏
                          </Badge>
                        )}
                        <Badge variant={catBadge.variant}>{catBadge.label}</Badge>
                      </div>
                    </div>

                    <div className="space-y-2 p-3">
                      {isRenaming ? (
                        <div className="flex items-center gap-1">
                          <Input
                            value={renameDraft}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                              setRenameDraft(e.target.value)
                            }
                            onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                              if (e.key === "Enter") commitInlineRename(art);
                              if (e.key === "Escape") setRenamingId("");
                            }}
                            size="sm"
                            className="h-7 text-xs"
                            autoFocus
                          />
                          <Button
                            size="icon-xs"
                            busy={renameBusy}
                            onClick={() => commitInlineRename(art)}
                          >
                            <CheckIcon size={12} />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => setRenamingId("")}
                          >
                            <XIcon size={12} />
                          </Button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openPreview(art)}
                          className="block w-full truncate text-left text-sm font-medium text-foreground hover:underline"
                          title={displayName}
                        >
                          {displayName}
                        </button>
                      )}

                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span className="truncate">
                          {art.roleName || "主助理"} · {art.roomTitle || art.roomName || "主对话"}
                        </span>
                        <span className="shrink-0 font-mono tabular-nums">
                          {fmtBytes(art.sizeBytes)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between border-t border-border pt-2">
                        <span className="text-[11px] text-muted-foreground">
                          {fmtRelative(art.createdAt)}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => handleTogglePin(art)}
                            title={art.pinned ? "取消收藏" : "收藏"}
                            className={art.pinned ? "text-warning-soft-foreground" : ""}
                          >
                            <PushPinIcon size={13} weight={art.pinned ? "fill" : "regular"} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => startInlineRename(art)}
                            title="重命名"
                          >
                            <PencilSimpleIcon size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            busy={exportingNoteId === art.id}
                            onClick={() => handleExportNote(art)}
                            title="转存随手记"
                          >
                            <NotebookIcon size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() =>
                              triggerBrowserDownload(getDownloadUrl(art), displayName)
                            }
                            title="下载"
                          >
                            <DownloadSimpleIcon size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => setSingleDeleteTarget(art)}
                            title="删除"
                            className="text-destructive-soft-foreground hover:bg-destructive-soft"
                          >
                            <TrashIcon size={13} />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Tab 2: Storage & Retention Rules */}
        <TabsContent value="storage" className="space-y-6">
          {storageLoading && targets.length === 0 ? (
            <LoadingGrid count={4} />
          ) : (
            <>
              {/* Archive & Retention Rules Section */}
              <SectionCard
                title={
                  <span className="inline-flex items-center gap-1.5">
                    <GearIcon size={16} />
                    归档路径与定时清理规则
                  </span>
                }
                description="配置默认归档目标、目录模板以及超期自动清理策略。"
                action={
                  <Button size="sm" busy={rulesSaving} onClick={handleSaveRules}>
                    保存规则
                  </Button>
                }
                contentClassName="space-y-5"
              >
                {/* Archive routing */}
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label>默认主存储目标</Label>
                    <Select
                      value={rules.defaultTargetId}
                      onValueChange={(v: any) => {
                        if (v) {
                          setRules((prev) => ({
                            ...prev,
                            defaultTargetId: v,
                            mirrorTargetIds: prev.mirrorTargetIds.filter((id) => id !== v),
                          }));
                        }
                      }}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="选择默认存储目标" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          {targets.length === 0 ? (
                            <SelectItem value="target-local-default">
                              本地默认缓存目录
                            </SelectItem>
                          ) : (
                            targets.map((t) => (
                              <SelectItem key={t.id} value={t.id}>
                                {t.name} ({PROTOCOL_LABELS[t.protocol] || t.protocol})
                              </SelectItem>
                            ))
                          )}
                        </SelectList>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="art-path-template">目录路径模板</Label>
                    <Input
                      id="art-path-template"
                      value={rules.pathTemplate}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setRules((prev) => ({
                          ...prev,
                          pathTemplate: e.target.value,
                          archivePreset: "",
                        }))
                      }
                      className="font-mono text-xs"
                      placeholder={DEFAULT_PATH_TEMPLATE}
                    />
                  </div>
                </div>

                {/* Presets & variable chips */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">快速预设：</span>
                    {ARCHIVE_PRESETS.map((p) => (
                      <Button
                        key={p.id}
                        type="button"
                        size="xs"
                        variant={rules.pathTemplate === p.tpl ? "default" : "outline"}
                        onClick={() =>
                          setRules((prev) => ({
                            ...prev,
                            archivePreset: p.id,
                            pathTemplate: p.tpl,
                          }))
                        }
                      >
                        {p.label}
                      </Button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">插入变量：</span>
                    {PATH_VAR_CHIPS.map((token) => (
                      <button
                        key={token}
                        type="button"
                        onClick={() =>
                          setRules((prev) => ({
                            ...prev,
                            pathTemplate: `${prev.pathTemplate}${prev.pathTemplate.endsWith("/") ? "" : "/"}${token}`,
                          }))
                        }
                        className="rounded bg-muted/70 px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:bg-accent"
                      >
                        {token}
                      </button>
                    ))}
                  </div>

                  <div className="border-l-2 border-border bg-muted/30 px-3 py-1.5 font-mono text-xs text-muted-foreground">
                    示例落盘路径：
                    <span className="ml-1 text-foreground">{previewExamplePath}</span>
                  </div>
                </div>

                {/* Auto-archive switches (flat hairline strip) */}
                <div className="grid grid-cols-1 divide-y divide-border border-y border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                  <label className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-muted/25">
                    <div>
                      <div className="text-sm font-medium text-foreground">自动归档 AI 产物</div>
                      <div className="text-xs text-muted-foreground">自动保存对话生成文件</div>
                    </div>
                    <Switch
                      checked={rules.autoArchiveGenerated}
                      onCheckedChange={(checked: boolean) =>
                        setRules((prev) => ({ ...prev, autoArchiveGenerated: checked }))
                      }
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-muted/25">
                    <div>
                      <div className="text-sm font-medium text-foreground">自动归档用户上传</div>
                      <div className="text-xs text-muted-foreground">聊天上传附件纳入管理</div>
                    </div>
                    <Switch
                      checked={rules.autoArchiveUploads}
                      onCheckedChange={(checked: boolean) =>
                        setRules((prev) => ({ ...prev, autoArchiveUploads: checked }))
                      }
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-muted/25">
                    <div>
                      <div className="text-sm font-medium text-foreground">保留本地缓存副本</div>
                      <div className="text-xs text-muted-foreground">外置存储时加速预览</div>
                    </div>
                    <Switch
                      checked={rules.keepLocalMirror}
                      onCheckedChange={(checked: boolean) =>
                        setRules((prev) => ({ ...prev, keepLocalMirror: checked }))
                      }
                    />
                  </label>
                </div>

                {/* Retention & Cleanup */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ClockCountdownIcon size={16} className="text-muted-foreground" />
                      <div>
                        <div className="text-sm font-semibold text-foreground">
                          自动过期清理策略
                        </div>
                        <div className="text-xs text-muted-foreground">
                          定期清理超期未收藏的产物文件，释放磁盘空间。
                        </div>
                      </div>
                    </div>
                    <Switch
                      checked={rules.retentionEnabled}
                      onCheckedChange={(checked: boolean) =>
                        setRules((prev) => ({ ...prev, retentionEnabled: checked }))
                      }
                    />
                  </div>

                  <div className="grid gap-4 md:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="art-retention-days">保留天数</Label>
                      <div className="flex items-center gap-2">
                        <Input
                          id="art-retention-days"
                          type="number"
                          min={1}
                          max={3650}
                          value={String(rules.retentionDays)}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setRules((prev) => ({
                              ...prev,
                              retentionDays: Number(e.target.value) || 30,
                            }))
                          }
                          className="w-24 font-mono tabular-nums"
                        />
                        <div className="flex flex-wrap gap-1">
                          {RETENTION_PRESETS.map((d) => (
                            <Button
                              key={d}
                              type="button"
                              size="xs"
                              variant={rules.retentionDays === d ? "default" : "outline"}
                              onClick={() =>
                                setRules((prev) => ({ ...prev, retentionDays: d }))
                              }
                            >
                              {d}天
                            </Button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label>清理删除方式</Label>
                      <Select
                        value={rules.retentionDeleteMode}
                        onValueChange={(v: any) => {
                          if (v) {
                            setRules((prev) => ({ ...prev, retentionDeleteMode: v }));
                          }
                        }}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="选择删除方式" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            <SelectItem value="file_and_record">
                              删除原文件与索引记录
                            </SelectItem>
                            <SelectItem value="file_only">
                              仅删除原文件（保留索引记录）
                            </SelectItem>
                          </SelectList>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="flex flex-col justify-end">
                      <label className="flex cursor-pointer items-center justify-between gap-3 border-b border-border py-2">
                        <div>
                          <div className="text-sm font-medium text-foreground">
                            保护已收藏文件
                          </div>
                          <div className="text-xs text-muted-foreground">
                            清理时跳过已收藏产物
                          </div>
                        </div>
                        <Switch
                          checked={rules.retentionProtectPinned}
                          onCheckedChange={(checked: boolean) =>
                            setRules((prev) => ({ ...prev, retentionProtectPinned: checked }))
                          }
                        />
                      </label>
                    </div>
                  </div>

                  <Separator />

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-muted-foreground">
                      {rules.retentionLastRunAt ? (
                        <span>
                          最近执行：{fmtDate(rules.retentionLastRunAt)}
                          {rules.retentionLastSummary ? ` · ${rules.retentionLastSummary}` : ""}
                        </span>
                      ) : (
                        <span>尚未执行过自动或手动清理。</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        busy={cleanupPreviewLoading}
                        onClick={handleCleanupPreview}
                      >
                        <EyeIcon size={14} />
                        预演待清理清单
                      </Button>
                      <Button
                        variant="destructive-outline"
                        size="sm"
                        busy={cleanupRunning}
                        onClick={() => setCleanupConfirmOpen(true)}
                      >
                        <BroomIcon size={14} />
                        立即执行清理
                      </Button>
                    </div>
                  </div>

                  {cleanupPreview && (
                    <div className="space-y-2 border-l-2 border-warning bg-warning-soft/30 px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="font-medium text-foreground">
                          预演结果：将清理{" "}
                          <span className="font-mono tabular-nums">{cleanupPreview.count}</span>{" "}
                          件过期文件，预计释放{" "}
                          <span className="font-mono tabular-nums">
                            {fmtBytes(cleanupPreview.totalBytes)}
                          </span>
                        </span>
                        {cleanupPreview.count > 0 && (
                          <Button
                            size="xs"
                            variant="destructive"
                            onClick={() => setCleanupConfirmOpen(true)}
                          >
                            确认执行清理
                          </Button>
                        )}
                      </div>
                      {cleanupPreview.items.length > 0 && (
                        <div className="max-h-40 divide-y divide-border/60 overflow-y-auto pt-1 text-xs">
                          {cleanupPreview.items.slice(0, 20).map((it) => (
                            <div
                              key={it.id}
                              className="flex items-center justify-between gap-2 py-1.5"
                            >
                              <span className="truncate font-medium text-foreground">
                                {getDisplayName(it)}
                              </span>
                              <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                                {fmtBytes(it.sizeBytes)} · {fmtRelative(it.createdAt)}
                              </span>
                            </div>
                          ))}
                          {cleanupPreview.items.length > 20 && (
                            <div className="py-1 text-center text-muted-foreground">
                              仅展示前 20 项，共 {cleanupPreview.count} 项
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </SectionCard>

              {/* Storage Targets Section */}
              <SectionCard
                flush
                title={
                  <span className="inline-flex items-center gap-1.5">
                    <CloudIcon size={16} />
                    多协议存储目标
                  </span>
                }
                description="支持本地挂载目录、SMB 2/3、WebDAV、OpenList、S3 兼容对象存储与 HTTP Webhook。"
                action={
                  <Button size="sm" onClick={openAddTargetDialog}>
                    <PlusIcon size={15} />
                    新增存储目标
                  </Button>
                }
              >
                {targets.length === 0 ? (
                  <EmptyBlock
                    icon={<DatabaseIcon size={20} />}
                    title="暂无存储目标"
                    description="点击右上角新增 SMB、WebDAV 或 S3 存储目标实现外置归档。"
                  />
                ) : (
                  <div className="divide-y divide-border border-b border-border">
                    {targets.map((t) => {
                      const isDefault = t.id === rules.defaultTargetId || Boolean(t.isDefault);
                      const isMirror = rules.mirrorTargetIds.includes(t.id);
                      const isProtected = isProtectedLocalTarget(t);
                      const testOk = t.lastTestStatus === "ok";
                      const testErr = t.lastTestStatus === "error";

                      return (
                        <div
                          key={t.id}
                          className="flex flex-col gap-2.5 px-2 py-3 transition-colors hover:bg-muted/25 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-foreground">
                                {t.name}
                              </span>
                              <Badge variant="outline">
                                {PROTOCOL_LABELS[t.protocol] || t.protocol}
                              </Badge>
                              {isDefault && <Badge variant="success">主存储</Badge>}
                              {isMirror && <Badge variant="info">异步镜像</Badge>}
                              {t.enabled === false && (
                                <Badge variant="secondary">已停用</Badge>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                              <span className="truncate font-mono text-muted-foreground">
                                {formatTargetLocation(t, defaultLocalRoot)}
                              </span>
                              {(t.lastTestMessage || t.lastTestedAt) && (
                                <span className="inline-flex items-center gap-1.5">
                                  <StatusPill
                                    status={testOk ? "success" : testErr ? "destructive" : "secondary"}
                                    label={testOk ? "连通正常" : testErr ? "测试异常" : "已检测"}
                                  />
                                  <span className="truncate text-muted-foreground">
                                    {t.lastTestMessage || fmtRelative(t.lastTestedAt)}
                                  </span>
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="xs"
                              variant="outline"
                              busy={testingTargetId === t.id}
                              onClick={() => handleTestTarget(t.id)}
                            >
                              <PlugsConnectedIcon size={13} />
                              测试连通
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => openEditTargetDialog(t)}
                            >
                              <PencilSimpleIcon size={13} />
                              编辑
                            </Button>
                            {!isProtected && (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => setDeleteTargetConfirm(t)}
                                className="text-destructive-soft-foreground hover:bg-destructive-soft"
                              >
                                <TrashIcon size={13} />
                                删除
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </SectionCard>
            </>
          )}
        </TabsContent>
      </Tabs>

      {/* Single Item Preview Dialog */}
      <Dialog
        open={Boolean(previewItem)}
        onOpenChange={(open: boolean) => {
          if (!open) {
            setPreviewItem(null);
            setPreviewDetail(null);
            setPreviewText(null);
          }
        }}
      >
        <DialogContent size="xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-6">
              {previewDetail && renderArtifactIcon(previewDetail)}
              <span className="truncate">{getDisplayName(previewDetail || previewItem)}</span>
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-2 font-mono text-xs">
              <span>{fmtBytes((previewDetail || previewItem)?.sizeBytes)}</span>
              <span>·</span>
              <span>{(previewDetail || previewItem)?.roleName || "主助理"}</span>
              <span>·</span>
              <span>{fmtDate((previewDetail || previewItem)?.createdAt)}</span>
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-3">
            {previewLoading ? (
              <div className="space-y-3 py-8">
                <Skeleton className="h-64 w-full" />
              </div>
            ) : !previewDetail ? null : activePreviewKind === "image" ? (
              <div className="flex max-h-[65vh] items-center justify-center overflow-auto rounded-lg border border-border bg-muted/30 p-3">
                <img
                  src={getContentUrl(previewDetail)}
                  alt={getDisplayName(previewDetail)}
                  className="max-h-[60vh] max-w-full rounded object-contain"
                />
              </div>
            ) : activePreviewKind === "video" ? (
              <video
                src={getContentUrl(previewDetail)}
                controls
                className="max-h-[60vh] w-full rounded-lg border border-border bg-black"
              />
            ) : activePreviewKind === "audio" ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-border bg-muted/30 p-8">
                <PlayIcon size={28} className="text-muted-foreground" />
                <audio src={getContentUrl(previewDetail)} controls className="w-full max-w-md" />
              </div>
            ) : activePreviewKind === "pdf" ? (
              <iframe
                src={getContentUrl(previewDetail)}
                title={getDisplayName(previewDetail)}
                className="h-[62vh] w-full rounded-lg border border-border bg-background"
              />
            ) : activePreviewKind === "html" ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <SegmentedControl
                    value={previewHtmlMode}
                    onValueChange={(v: any) => {
                      if (v === "sandbox" || v === "source") setPreviewHtmlMode(v);
                    }}
                    size="xs"
                  >
                    <SegmentedControlItem value="sandbox">沙箱预览</SegmentedControlItem>
                    <SegmentedControlItem value="source">源码视图</SegmentedControlItem>
                  </SegmentedControl>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const u = getContentUrl(previewDetail);
                      window.open(
                        `${u}${u.includes("?") ? "&" : "?"}inline=1`,
                        "_blank",
                        "noopener,noreferrer"
                      );
                    }}
                  >
                    <ArrowSquareOutIcon size={13} />
                    新标签打开
                  </Button>
                </div>

                {previewHtmlMode === "sandbox" ? (
                  <iframe
                    sandbox="allow-scripts allow-forms allow-modals allow-popups"
                    referrerPolicy="no-referrer"
                    srcDoc={previewText ?? undefined}
                    src={previewText == null ? `${getContentUrl(previewDetail)}?inline=1` : undefined}
                    title={getDisplayName(previewDetail)}
                    className="h-[58vh] w-full rounded-lg border border-border bg-background"
                  />
                ) : (
                  <pre className="max-h-[58vh] overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                    {previewText || "暂无可展示文本内容"}
                  </pre>
                )}
              </div>
            ) : activePreviewKind === "text" ? (
              <pre className="max-h-[60vh] overflow-auto rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                {previewText ?? previewDetail.excerpt ?? "暂无可预览文本内容"}
              </pre>
            ) : (
              <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-border bg-muted/30 py-12 text-center">
                <FileArchiveIcon size={32} className="text-muted-foreground" />
                <div className="text-sm font-medium text-foreground">
                  此格式暂不支持直接预览
                </div>
                <div className="font-mono text-xs text-muted-foreground">
                  {previewDetail.mimeType || getArtifactExt(previewDetail) || "二进制文件"}
                </div>
              </div>
            )}
          </DialogBody>

          {previewDetail && (
            <DialogFooter className="flex-wrap justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {previewText && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      const ok = await copyText(previewText);
                      pushToast(ok ? "已复制文本内容" : "复制失败", ok ? "success" : "warning");
                    }}
                  >
                    <CopyIcon size={14} />
                    复制文本
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleTogglePin(previewDetail)}
                >
                  <PushPinIcon size={14} weight={previewDetail.pinned ? "fill" : "regular"} />
                  {previewDetail.pinned ? "取消收藏" : "收藏"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  busy={exportingNoteId === previewDetail.id}
                  onClick={() => handleExportNote(previewDetail)}
                >
                  <NotebookIcon size={14} />
                  转存随手记
                </Button>
              </div>
              <Button
                size="sm"
                onClick={() =>
                  triggerBrowserDownload(
                    getDownloadUrl(previewDetail),
                    getDisplayName(previewDetail)
                  )
                }
              >
                <DownloadSimpleIcon size={14} />
                下载原文件
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      {/* Single Delete AlertDialog */}
      <AlertDialog
        open={Boolean(singleDeleteTarget)}
        onOpenChange={(open: boolean) => {
          if (!open && !singleDeleteBusy) setSingleDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除产物文件</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除「{getDisplayName(singleDeleteTarget)}」吗？你可以选择仅移除记录，或彻底删除底层文件与记录。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-wrap gap-2">
            <AlertDialogCancel disabled={singleDeleteBusy}>取消</AlertDialogCancel>
            <Button
              variant="outline"
              disabled={singleDeleteBusy}
              onClick={() => handleConfirmSingleDelete(true)}
            >
              仅删记录（留文件）
            </Button>
            <AlertDialogAction
              variant="destructive"
              disabled={singleDeleteBusy}
              onClick={() => handleConfirmSingleDelete(false)}
            >
              {singleDeleteBusy ? "删除中…" : "彻底删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Batch Delete AlertDialog */}
      <AlertDialog
        open={batchDeleteOpen}
        onOpenChange={(open: boolean) => {
          if (!open && !batchBusy) setBatchDeleteOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>批量删除 {selectedIds.size} 个产物</AlertDialogTitle>
            <AlertDialogDescription>
              此操作将批量移除所选的 {selectedIds.size} 个产物，请选择删除方式。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-wrap gap-2">
            <AlertDialogCancel disabled={batchBusy}>取消</AlertDialogCancel>
            <Button
              variant="outline"
              disabled={batchBusy}
              onClick={() => handleBatchDelete(true)}
            >
              仅删索引（留文件）
            </Button>
            <AlertDialogAction
              variant="destructive"
              disabled={batchBusy}
              onClick={() => handleBatchDelete(false)}
            >
              {batchBusy ? "删除中…" : "彻底删除文件"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Cleanup Run Confirm Dialog */}
      <ConfirmDialog
        open={cleanupConfirmOpen}
        onOpenChange={(open: boolean) => {
          if (!open && !cleanupRunning) setCleanupConfirmOpen(false);
        }}
        title="立即执行过期清理"
        description={`将按当前策略（保留 ${rules.retentionDays} 天、${
          rules.retentionProtectPinned ? "保护已收藏文件" : "不保护已收藏"
        }）清理所有超期产物。操作不可恢复，是否继续？`}
        confirmLabel={cleanupRunning ? "清理中…" : "确认清理"}
        destructive
        busy={cleanupRunning}
        onConfirm={handleCleanupRun}
      />

      {/* Add / Edit Storage Target Dialog */}
      <Dialog open={targetDialogOpen} onOpenChange={setTargetDialogOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>
              {editingTargetId ? "编辑存储目标" : "新增外置存储目标"}
            </DialogTitle>
            <DialogDescription>
              配置产物归档协议与连接参数，保存后可点击「测试连通」验证写入权限。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveTarget}>
            <DialogBody className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="stg-name">目标名称 *</Label>
                  <Input
                    id="stg-name"
                    value={targetForm.name}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setTargetForm((p) => ({ ...p, name: e.target.value }))
                    }
                    placeholder="例如：NAS 归档盘 / MinIO 对象存储"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>存储协议</Label>
                  <Select
                    value={targetForm.protocol}
                    onValueChange={(v: any) => {
                      if (v) setTargetForm((p) => ({ ...p, protocol: v as StorageProtocol }));
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择协议" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="local">本地 / 挂载目录</SelectItem>
                        <SelectItem value="smb">SMB (2/3)</SelectItem>
                        <SelectItem value="webdav">WebDAV</SelectItem>
                        <SelectItem value="openlist">OpenList (AList)</SelectItem>
                        <SelectItem value="s3">S3 兼容对象存储</SelectItem>
                        <SelectItem value="http">HTTP / Webhook</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {targetForm.protocol === "local" && (
                <div className="space-y-1.5">
                  <Label htmlFor="stg-rootDir">本地根目录路径</Label>
                  <Input
                    id="stg-rootDir"
                    value={targetForm.rootDir}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setTargetForm((p) => ({ ...p, rootDir: e.target.value }))
                    }
                    placeholder="/app/kuro-cache 或 /mnt/nas/kuro"
                    className="font-mono"
                  />
                </div>
              )}

              {targetForm.protocol === "smb" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-smb-host">SMB 主机地址 *</Label>
                    <Input
                      id="stg-smb-host"
                      value={targetForm.host}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, host: e.target.value }))
                      }
                      placeholder="192.168.1.10"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-smb-share">共享名称 *</Label>
                    <Input
                      id="stg-smb-share"
                      value={targetForm.share}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, share: e.target.value }))
                      }
                      placeholder="kuro-archive"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-smb-port">端口</Label>
                    <Input
                      id="stg-smb-port"
                      value={targetForm.port}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, port: e.target.value }))
                      }
                      placeholder="445"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-smb-sub">子目录路径（可选）</Label>
                    <Input
                      id="stg-smb-sub"
                      value={targetForm.rootPath}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, rootPath: e.target.value }))
                      }
                      placeholder="artifacts"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-smb-user">用户名</Label>
                    <Input
                      id="stg-smb-user"
                      value={targetForm.username}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, username: e.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-smb-pass">
                      密码{editingTargetId ? "（留空保持不变）" : ""}
                    </Label>
                    <Input
                      id="stg-smb-pass"
                      type="password"
                      value={targetForm.password}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, password: e.target.value }))
                      }
                      autoComplete="new-password"
                    />
                  </div>
                </div>
              )}

              {targetForm.protocol === "webdav" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="stg-dav-url">WebDAV 地址 *</Label>
                    <Input
                      id="stg-dav-url"
                      value={targetForm.baseUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, baseUrl: e.target.value }))
                      }
                      placeholder="https://nas.example.com:5006/dav"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-dav-prefix">根路径前缀</Label>
                    <Input
                      id="stg-dav-prefix"
                      value={targetForm.rootPrefix}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, rootPrefix: e.target.value }))
                      }
                      placeholder="kuro-artifacts"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-dav-user">用户名</Label>
                    <Input
                      id="stg-dav-user"
                      value={targetForm.username}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, username: e.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="stg-dav-pass">
                      密码{editingTargetId ? "（留空保持不变）" : ""}
                    </Label>
                    <Input
                      id="stg-dav-pass"
                      type="password"
                      value={targetForm.password}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, password: e.target.value }))
                      }
                      autoComplete="new-password"
                    />
                  </div>
                </div>
              )}

              {targetForm.protocol === "openlist" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="stg-ol-url">OpenList 服务地址 *</Label>
                    <Input
                      id="stg-ol-url"
                      value={targetForm.baseUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, baseUrl: e.target.value }))
                      }
                      placeholder="http://192.168.1.10:5244"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-ol-root">挂载根路径</Label>
                    <Input
                      id="stg-ol-root"
                      value={targetForm.rootPath}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, rootPath: e.target.value }))
                      }
                      placeholder="/kuro-artifacts"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>认证方式</Label>
                    <Select
                      value={targetForm.authMode}
                      onValueChange={(v: any) =>
                        setTargetForm((p) => ({
                          ...p,
                          authMode: v === "password" ? "password" : "token",
                        }))
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          <SelectItem value="token">访问令牌 (Token)</SelectItem>
                          <SelectItem value="password">用户名 + 密码</SelectItem>
                        </SelectList>
                      </SelectContent>
                    </Select>
                  </div>
                  {targetForm.authMode === "token" ? (
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="stg-ol-tok">
                        Access Token{editingTargetId ? "（留空保持不变）" : " *"}
                      </Label>
                      <Input
                        id="stg-ol-tok"
                        type="password"
                        value={targetForm.bearerToken}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setTargetForm((p) => ({ ...p, bearerToken: e.target.value }))
                        }
                        className="font-mono"
                        autoComplete="new-password"
                      />
                    </div>
                  ) : (
                    <>
                      <div className="space-y-1.5">
                        <Label htmlFor="stg-ol-user">用户名</Label>
                        <Input
                          id="stg-ol-user"
                          value={targetForm.username}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setTargetForm((p) => ({ ...p, username: e.target.value }))
                          }
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="stg-ol-pass">密码</Label>
                        <Input
                          id="stg-ol-pass"
                          type="password"
                          value={targetForm.password}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setTargetForm((p) => ({ ...p, password: e.target.value }))
                          }
                          autoComplete="new-password"
                        />
                      </div>
                    </>
                  )}
                </div>
              )}

              {targetForm.protocol === "s3" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-s3-ep">Endpoint *</Label>
                    <Input
                      id="stg-s3-ep"
                      value={targetForm.endpoint}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, endpoint: e.target.value }))
                      }
                      placeholder="https://s3.example.com"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-s3-bucket">Bucket *</Label>
                    <Input
                      id="stg-s3-bucket"
                      value={targetForm.bucket}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, bucket: e.target.value }))
                      }
                      placeholder="kuro-artifacts"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-s3-region">Region</Label>
                    <Input
                      id="stg-s3-region"
                      value={targetForm.region}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, region: e.target.value }))
                      }
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-s3-prefix">Key 前缀</Label>
                    <Input
                      id="stg-s3-prefix"
                      value={targetForm.keyPrefix}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, keyPrefix: e.target.value }))
                      }
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-s3-ak">Access Key ID</Label>
                    <Input
                      id="stg-s3-ak"
                      value={targetForm.accessKeyId}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, accessKeyId: e.target.value }))
                      }
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-s3-sk">
                      Secret Access Key{editingTargetId ? "（留空保持不变）" : ""}
                    </Label>
                    <Input
                      id="stg-s3-sk"
                      type="password"
                      value={targetForm.secretAccessKey}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, secretAccessKey: e.target.value }))
                      }
                      className="font-mono"
                      autoComplete="new-password"
                    />
                  </div>
                </div>
              )}

              {targetForm.protocol === "http" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="stg-http-url">上传 URL *</Label>
                    <Input
                      id="stg-http-url"
                      value={targetForm.uploadUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, uploadUrl: e.target.value }))
                      }
                      placeholder="https://files.example.com/upload"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>HTTP 方法</Label>
                    <Select
                      value={targetForm.uploadMethod}
                      onValueChange={(v: any) =>
                        setTargetForm((p) => ({
                          ...p,
                          uploadMethod: v === "POST" ? "POST" : "PUT",
                        }))
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          <SelectItem value="PUT">PUT</SelectItem>
                          <SelectItem value="POST">POST</SelectItem>
                        </SelectList>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stg-http-pub">公开访问前缀（可选）</Label>
                    <Input
                      id="stg-http-pub"
                      value={targetForm.publicBaseUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, publicBaseUrl: e.target.value }))
                      }
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="stg-http-auth">
                      Authorization Header{editingTargetId ? "（留空保持不变）" : ""}
                    </Label>
                    <Input
                      id="stg-http-auth"
                      type="password"
                      value={targetForm.authHeader}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTargetForm((p) => ({ ...p, authHeader: e.target.value }))
                      }
                      placeholder="Bearer ..."
                      className="font-mono"
                      autoComplete="new-password"
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-6 pt-1">
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Switch
                    checked={targetForm.enabled}
                    onCheckedChange={(checked: boolean) =>
                      setTargetForm((p) => ({ ...p, enabled: checked }))
                    }
                  />
                  <span>启用此目标</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Switch
                    checked={targetForm.isDefault}
                    onCheckedChange={(checked: boolean) =>
                      setTargetForm((p) => ({ ...p, isDefault: checked }))
                    }
                  />
                  <span>设为默认主存储</span>
                </label>
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setTargetDialogOpen(false)}
                disabled={targetFormSaving}
              >
                取消
              </Button>
              <Button type="submit" busy={targetFormSaving}>
                {editingTargetId ? "保存修改" : "添加存储目标"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Storage Target Confirm */}
      <ConfirmDialog
        open={Boolean(deleteTargetConfirm)}
        onOpenChange={(open: boolean) => {
          if (!open && !deleteTargetBusy) setDeleteTargetConfirm(null);
        }}
        title="删除存储目标"
        description={`确定要删除存储目标「${deleteTargetConfirm?.name || ""}」吗？已有本地索引不会丢失，但新产物将不再向此目标归档。`}
        confirmLabel={deleteTargetBusy ? "删除中…" : "确认删除"}
        destructive
        busy={deleteTargetBusy}
        onConfirm={handleConfirmDeleteTarget}
      />
    </PageFrame>
  );
}
