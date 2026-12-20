import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { copyText, fmtDate, fmtRelative } from "@/lib/format";
import { kuroSse } from "@/lib/sse";
import {
  Alert,
  AlertDescription,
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
  ArrowsClockwiseIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  EyeSlashIcon,
  HardDrivesIcon,
  KeyIcon,
  LockKeyIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  ScrollIcon,
  ShieldCheckIcon,
  TrashIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";

const REVEAL_TTL_MS = 15_000;

type SecretCategory = "api_key" | "token" | "password" | "ssh" | "other";
type CategoryFilter = "all" | SecretCategory;
type AuditActionFilter = "all" | "write" | "read" | "reveal" | "delete" | "request";

interface VaultSecret {
  keyName: string;
  label?: string;
  category?: string;
  targetHost?: string;
  description?: string;
  source?: string;
  maskedPreview?: string;
  valueLength?: number;
  lastUsedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

interface VaultAuditLog {
  id?: string | number;
  createdAt?: string;
  action?: string;
  secretKey?: string;
  actorRole?: string;
  riskLevel?: string;
  note?: string;
  roomId?: string;
}

interface RevealedEntry {
  value: string;
  expiresAt: number;
}

const CATEGORY_FILTERS: Array<{ id: CategoryFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "api_key", label: "API Key" },
  { id: "token", label: "Token" },
  { id: "password", label: "密码" },
  { id: "ssh", label: "SSH" },
  { id: "other", label: "其他" },
];

const AUDIT_FILTERS: Array<{ id: AuditActionFilter; label: string }> = [
  { id: "all", label: "全部记录" },
  { id: "write", label: "存入 / 更新" },
  { id: "read", label: "租约读取" },
  { id: "reveal", label: "临时查看" },
  { id: "delete", label: "删除" },
  { id: "request", label: "采集请求" },
];

function normalizeCategory(raw?: string | null): SecretCategory {
  const v = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (!v) return "other";
  if (v === "api_key" || v === "apikey" || v === "api" || v === "key") return "api_key";
  if (v === "token" || v === "bearer" || v === "pat" || v === "access_token" || v === "oauth") {
    return "token";
  }
  if (v === "password" || v === "pass" || v === "pwd" || v === "login" || v === "credential") {
    return "password";
  }
  if (v === "ssh" || v === "ssh_key" || v === "private_key" || v === "pem") return "ssh";
  return "other";
}

function getCategoryMeta(cat: SecretCategory): {
  label: string;
  variant: "info" | "secondary" | "warning" | "success" | "outline";
} {
  switch (cat) {
    case "api_key":
      return { label: "API Key", variant: "info" };
    case "token":
      return { label: "Token", variant: "secondary" };
    case "password":
      return { label: "密码", variant: "warning" };
    case "ssh":
      return { label: "SSH 私钥", variant: "success" };
    default:
      return { label: "其他", variant: "outline" };
  }
}

function getSourceLabel(raw?: string | null): string {
  const v = String(raw || "").trim().toLowerCase();
  if (v.includes("chat") || v.includes("request") || v.includes("capture") || v.includes("dialog")) {
    return "对话安全采集";
  }
  if (v.includes("note") || v.includes("migrat")) return "随手记迁移";
  if (v.includes("import") || v.includes("sync") || v.includes("env")) return "系统导入";
  return "手动录入";
}

function getAuditActionMeta(raw?: string | null): {
  label: string;
  group: Exclude<AuditActionFilter, "all">;
  variant: "warning" | "destructive" | "secondary" | "success" | "info" | "outline";
} {
  const v = String(raw || "").trim().toLowerCase();
  if (v.includes("reveal") || v.includes("view")) {
    return { label: "临时查看", group: "reveal", variant: "warning" };
  }
  if (v.includes("delete") || v.includes("remove") || v.includes("purge")) {
    return { label: "删除凭据", group: "delete", variant: "destructive" };
  }
  if (v.includes("cancel")) {
    return { label: "取消采集", group: "request", variant: "outline" };
  }
  if (v.includes("request")) {
    return { label: "发起采集", group: "request", variant: "secondary" };
  }
  if (
    v.includes("fulfill") ||
    v.includes("create") ||
    v.includes("set") ||
    v.includes("put") ||
    v.includes("store") ||
    v.includes("update") ||
    v.includes("write") ||
    v.includes("migrat")
  ) {
    return {
      label: v.includes("fulfill") ? "对话安全入库" : "加密存入",
      group: "write",
      variant: "success",
    };
  }
  if (
    v.includes("lease") ||
    v.includes("read") ||
    v.includes("inject") ||
    v.includes("use") ||
    v.includes("resolve") ||
    v.includes("get")
  ) {
    return { label: "租约读取", group: "read", variant: "info" };
  }
  return { label: raw || "访问", group: "read", variant: "outline" };
}

function getRiskMeta(raw?: string | null): {
  label: string;
  variant: "destructive" | "warning" | "success";
} | null {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "critical" || v === "high") {
    return { label: v === "critical" ? "极高风险" : "高风险", variant: "destructive" };
  }
  if (v === "medium" || v === "warn") return { label: "中风险", variant: "warning" };
  if (v === "low") return { label: "低风险", variant: "success" };
  return null;
}

export function AgentVaultView() {
  const { pushToast } = useApp();

  const [activeTab, setActiveTab] = useState<"secrets" | "audit">("secrets");
  const [secrets, setSecrets] = useState<VaultSecret[]>([]);
  const [auditLogs, setAuditLogs] = useState<VaultAuditLog[]>([]);
  const [loadingSecrets, setLoadingSecrets] = useState(true);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [secretsError, setSecretsError] = useState("");
  const [auditError, setAuditError] = useState("");

  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [auditActionFilter, setAuditActionFilter] = useState<AuditActionFilter>("all");
  const [auditSearchQuery, setAuditSearchQuery] = useState("");

  // Plaintext reveal map — strictly in-memory, auto-wiped at 15s and on unmount
  const [revealedMap, setRevealedMap] = useState<Record<string, RevealedEntry>>({});
  const revealedRef = useRef<Record<string, RevealedEntry>>({});
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [revealingKeys, setRevealingKeys] = useState<Record<string, boolean>>({});

  // Add / Update Secret Dialog state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSecret, setEditingSecret] = useState<VaultSecret | null>(null);
  const [formKeyName, setFormKeyName] = useState("");
  const [formLabel, setFormLabel] = useState("");
  const [formCategory, setFormCategory] = useState<SecretCategory>("api_key");
  const [formValue, setFormValue] = useState("");
  const [formMultiline, setFormMultiline] = useState(false);
  const [formShowPlain, setFormShowPlain] = useState(false);
  const [formTargetHost, setFormTargetHost] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState("");

  // Delete AlertDialog state
  const [deleteTarget, setDeleteTarget] = useState<VaultSecret | null>(null);
  const [deleting, setDeleting] = useState(false);

  const wipeRevealedKey = useCallback((keyName: string) => {
    setRevealedMap((prev) => {
      if (!prev[keyName]) return prev;
      const next = { ...prev };
      if (next[keyName]) {
        next[keyName] = { value: "", expiresAt: 0 };
      }
      delete next[keyName];
      revealedRef.current = next;
      return next;
    });
  }, []);

  const wipeAllRevealed = useCallback(() => {
    const cur = revealedRef.current;
    for (const k of Object.keys(cur)) {
      if (cur[k]) cur[k].value = "";
    }
    revealedRef.current = {};
    setRevealedMap({});
  }, []);

  // Wipe all revealed plaintext secrets on unmount
  useEffect(() => {
    return () => {
      const cur = revealedRef.current;
      for (const k of Object.keys(cur)) {
        if (cur[k]) cur[k].value = "";
      }
      revealedRef.current = {};
    };
  }, []);

  // Active 15-second auto-expiring countdown ticker
  const revealedCount = Object.keys(revealedMap).length;
  useEffect(() => {
    if (revealedCount === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTs(now);
      setRevealedMap((prev) => {
        let changed = false;
        const next: Record<string, RevealedEntry> = {};
        for (const [k, entry] of Object.entries(prev)) {
          if (entry.expiresAt <= now) {
            entry.value = "";
            changed = true;
          } else {
            next[k] = entry;
          }
        }
        if (!changed) return prev;
        revealedRef.current = next;
        return next;
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [revealedCount]);

  const fetchSecrets = useCallback(async (silent = false) => {
    if (!silent) {
      setLoadingSecrets(true);
      setSecretsError("");
    }
    try {
      const res = await apiGet<{ secrets?: VaultSecret[] }>("/api/vault/secrets");
      setSecrets(Array.isArray(res?.secrets) ? res.secrets : []);
      setSecretsError("");
    } catch (err: any) {
      const msg = err?.message || "加载凭据库失败";
      setSecretsError(msg);
      if (!silent) pushToast(msg, "error");
    } finally {
      setLoadingSecrets(false);
    }
  }, [pushToast]);

  const fetchAudit = useCallback(async (silent = false) => {
    if (!silent) {
      setLoadingAudit(true);
      setAuditError("");
    }
    try {
      const res = await apiGet<{ logs?: VaultAuditLog[] }>("/api/vault/audit");
      setAuditLogs(Array.isArray(res?.logs) ? res.logs : []);
      setAuditError("");
    } catch (err: any) {
      const msg = err?.message || "加载访问审计日志失败";
      setAuditError(msg);
      if (!silent) pushToast(msg, "error");
    } finally {
      setLoadingAudit(false);
    }
  }, [pushToast]);

  useEffect(() => {
    fetchSecrets(false);
    fetchAudit(true);
    const unsub = kuroSse.subscribe(({ event }) => {
      if (event === "vault_request_created" || event === "vault_request_resolved") {
        fetchSecrets(true);
        fetchAudit(true);
      }
    });
    return () => unsub();
  }, [fetchSecrets, fetchAudit]);

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      all: secrets.length,
      api_key: 0,
      token: 0,
      password: 0,
      ssh: 0,
      other: 0,
    };
    for (const s of secrets) {
      const cat = normalizeCategory(s.category);
      counts[cat] += 1;
    }
    return counts;
  }, [secrets]);

  const filteredSecrets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return secrets.filter((s) => {
      const cat = normalizeCategory(s.category);
      if (categoryFilter !== "all" && cat !== categoryFilter) return false;
      if (!q) return true;
      const hay = [
        s.keyName,
        `vault://${s.keyName}`,
        s.label,
        s.category,
        s.targetHost,
        s.description,
        s.source,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [secrets, categoryFilter, searchQuery]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearchQuery.trim().toLowerCase();
    return auditLogs.filter((log) => {
      const meta = getAuditActionMeta(log.action);
      if (auditActionFilter !== "all" && meta.group !== auditActionFilter) return false;
      if (!q) return true;
      const hay = [
        log.secretKey,
        `vault://${log.secretKey || ""}`,
        log.action,
        meta.label,
        log.actorRole,
        log.roomId,
        log.note,
        log.riskLevel,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [auditLogs, auditActionFilter, auditSearchQuery]);

  async function handleCopyRef(keyName: string) {
    const ref = `vault://${keyName}`;
    const ok = await copyText(ref);
    pushToast(ok ? `已复制引用 ${ref}` : "复制失败，请手动复制", ok ? "success" : "warning");
  }

  async function handleCopyPlaintext(keyName: string) {
    const entry = revealedRef.current[keyName];
    if (!entry || !entry.value || entry.expiresAt <= Date.now()) {
      wipeRevealedKey(keyName);
      pushToast("临时明文已过期清除，请重新点击查看", "warning");
      return;
    }
    const ok = await copyText(entry.value);
    pushToast(
      ok ? "已复制凭据明文，请注意剪贴板安全" : "复制失败，请手动复制",
      ok ? "success" : "warning"
    );
  }

  async function handleRevealToggle(keyName: string) {
    if (!keyName || revealingKeys[keyName]) return;
    if (revealedRef.current[keyName]) {
      wipeRevealedKey(keyName);
      return;
    }
    setRevealingKeys((prev) => ({ ...prev, [keyName]: true }));
    try {
      const res = await apiPost<{ value?: string; secret?: { value?: string } }>(
        `/api/vault/secrets/${encodeURIComponent(keyName)}/reveal`,
        {}
      );
      const plain =
        typeof res?.value === "string"
          ? res.value
          : typeof res?.secret?.value === "string"
            ? res.secret.value
            : "";
      if (!plain) {
        pushToast("未获取到凭据明文内容", "warning");
        return;
      }
      const now = Date.now();
      setNowTs(now);
      setRevealedMap((prev) => {
        const next = { ...prev, [keyName]: { value: plain, expiresAt: now + REVEAL_TTL_MS } };
        revealedRef.current = next;
        return next;
      });
      fetchAudit(true);
    } catch (err: any) {
      pushToast(err?.message || "临时解密失败", "error");
    } finally {
      setRevealingKeys((prev) => {
        const next = { ...prev };
        delete next[keyName];
        return next;
      });
    }
  }

  function openAddDialog() {
    setEditingSecret(null);
    setFormKeyName("");
    setFormLabel("");
    setFormCategory("api_key");
    setFormValue("");
    setFormMultiline(false);
    setFormShowPlain(false);
    setFormTargetHost("");
    setFormDescription("");
    setFormError("");
    setEditorOpen(true);
  }

  function openEditDialog(secret: VaultSecret) {
    const cat = normalizeCategory(secret.category);
    setEditingSecret(secret);
    setFormKeyName(secret.keyName);
    setFormLabel(secret.label || "");
    setFormCategory(cat);
    setFormValue("");
    setFormMultiline(cat === "ssh");
    setFormShowPlain(false);
    setFormTargetHost(secret.targetHost || "");
    setFormDescription(secret.description || "");
    setFormError("");
    setEditorOpen(true);
  }

  function handleEditorOpenChange(open: boolean) {
    setEditorOpen(open);
    if (!open) {
      setFormValue("");
      setFormShowPlain(false);
      setFormError("");
    }
  }

  async function handleSaveSecret(e: React.FormEvent) {
    e.preventDefault();
    if (formSaving) return;
    const keyName = formKeyName.trim();
    const secretValue = formValue.trim();

    if (!keyName) {
      setFormError("请输入凭据键名");
      return;
    }
    if (!/^[a-zA-Z0-9._:-]{2,96}$/.test(keyName)) {
      setFormError("键名仅支持 2-96 位英文字母、数字及 . _ : -");
      return;
    }
    if (!secretValue) {
      setFormError("请输入凭据明文值");
      return;
    }

    setFormSaving(true);
    setFormError("");
    try {
      await apiPost("/api/vault/secrets", {
        keyName,
        value: secretValue,
        label: formLabel.trim() || keyName,
        category: formCategory,
        targetHost: formTargetHost.trim(),
        description: formDescription.trim(),
      });
      setFormValue("");
      wipeRevealedKey(keyName);
      setEditorOpen(false);
      pushToast(
        editingSecret ? `凭据 vault://${keyName} 已加密更新` : `凭据 vault://${keyName} 已安全入库`,
        "success"
      );
      await Promise.all([fetchSecrets(true), fetchAudit(true)]);
    } catch (err: any) {
      setFormError(err?.message || "保存凭据失败");
    } finally {
      setFormSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleting) return;
    const keyName = deleteTarget.keyName;
    setDeleting(true);
    wipeRevealedKey(keyName);
    try {
      await apiDelete(`/api/vault/secrets/${encodeURIComponent(keyName)}`);
      setDeleteTarget(null);
      pushToast(`已永久删除凭据 vault://${keyName}`, "success");
      await Promise.all([fetchSecrets(true), fetchAudit(true)]);
    } catch (err: any) {
      pushToast(err?.message || "删除凭据失败", "error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="凭据保险库"
        description="敏感凭据仅加密落盘于本机密钥库，对话流与模型上下文全程零明文，临时查看将在 15 秒后自动销毁。"
        badge={<StatusPill status="success" label="AES-256-GCM 本地加密" />}
        actions={
          <>
            {revealedCount > 0 && (
              <Button variant="outline" size="sm" onClick={wipeAllRevealed}>
                <EyeSlashIcon size={15} />
                立即隐藏全部 ({revealedCount})
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (activeTab === "audit") {
                  fetchAudit(false);
                } else {
                  fetchSecrets(false);
                  fetchAudit(true);
                }
              }}
            >
              <ArrowsClockwiseIcon size={15} />
              刷新
            </Button>
            <Button size="sm" onClick={openAddDialog}>
              <PlusIcon size={15} />
              新增凭据
            </Button>
          </>
        }
      />

      <KpiStrip columns={4}>
        <KpiCard
          label="托管凭据总数"
          value={<span className="font-mono">{secrets.length}</span>}
          hint={`当前筛选显示 ${filteredSecrets.length} 项`}
          icon={<KeyIcon size={15} />}
        />
        <KpiCard
          label="API Key / Token"
          value={<span className="font-mono">{categoryCounts.api_key + categoryCounts.token}</span>}
          hint={`API Key ${categoryCounts.api_key} · Token ${categoryCounts.token}`}
          tone="info"
        />
        <KpiCard
          label="密码 / SSH 私钥"
          value={<span className="font-mono">{categoryCounts.password + categoryCounts.ssh}</span>}
          hint={`密码 ${categoryCounts.password} · SSH ${categoryCounts.ssh}`}
          tone="success"
        />
        <KpiCard
          label={revealedCount > 0 ? "临时明文视图中" : "访问审计记录"}
          value={<span className="font-mono">{revealedCount > 0 ? revealedCount : auditLogs.length}</span>}
          hint={revealedCount > 0 ? "15 秒后自动内存清除" : "全链路零明文访问留痕"}
          tone={revealedCount > 0 ? "warning" : "default"}
          icon={<ScrollIcon size={15} />}
        />
      </KpiStrip>

      {/* Main Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(val: any) => {
          const next = val === "audit" ? "audit" : "secrets";
          setActiveTab(next);
          if (next === "audit") fetchAudit(auditLogs.length > 0);
        }}
        className="space-y-3"
      >
        <ToolbarBar
          className="border-b border-border pb-2.5"
          left={
            <TabsList>
              <TabsTrigger value="secrets" className="gap-1.5">
                <KeyIcon size={15} />
                <span>凭据库</span>
                <Badge variant="secondary" className="ml-0.5 font-mono tabular-nums">
                  {secrets.length}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="audit" className="gap-1.5">
                <ScrollIcon size={15} />
                <span>访问审计</span>
                <Badge variant="secondary" className="ml-0.5 font-mono tabular-nums">
                  {auditLogs.length}
                </Badge>
              </TabsTrigger>
            </TabsList>
          }
          right={
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheckIcon size={14} className="text-success-soft-foreground" />
              <span>引用格式：</span>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                vault://&lt;keyName&gt;
              </code>
            </div>
          }
        />

        {/* Tab 1: Secrets Vault */}
        <TabsContent value="secrets" className="space-y-3">
          <ToolbarBar
            left={
              <div className="relative w-full sm:w-72">
                <MagnifyingGlassIcon
                  size={14}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  size="sm"
                  value={searchQuery}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setSearchQuery(e.target.value)
                  }
                  placeholder="搜索键名、名称、主机或用途备注…"
                  className="pl-8"
                />
              </div>
            }
            right={
              <div className="overflow-x-auto">
                <SegmentedControl
                  value={categoryFilter}
                  onValueChange={(v: any) => {
                    if (v) setCategoryFilter(v as CategoryFilter);
                  }}
                  size="sm"
                >
                  {CATEGORY_FILTERS.map((cat) => (
                    <SegmentedControlItem key={cat.id} value={cat.id}>
                      <span className="inline-flex items-center gap-1.5">
                        <span>{cat.label}</span>
                        <span className="font-mono text-[11px] opacity-70 tabular-nums">
                          {categoryCounts[cat.id]}
                        </span>
                      </span>
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
            }
          />

          {loadingSecrets && secrets.length === 0 ? (
            <LoadingGrid count={4} />
          ) : secretsError && secrets.length === 0 ? (
            <Alert variant="destructive">
              <AlertDescription className="flex items-center justify-between gap-3">
                <span>{secretsError}</span>
                <Button variant="outline" size="xs" onClick={() => fetchSecrets(false)}>
                  重试加载
                </Button>
              </AlertDescription>
            </Alert>
          ) : secrets.length === 0 ? (
            <EmptyBlock
              icon={<LockKeyIcon size={22} />}
              title="凭据库暂无托管密钥"
              description="点击「新增凭据」提前录入 API Key、密码或 SSH 私钥，后续可在对话和自动化任务中通过 vault:// 引用。"
              action={
                <Button size="sm" onClick={openAddDialog}>
                  <PlusIcon size={15} />
                  新增第一条凭据
                </Button>
              }
            />
          ) : filteredSecrets.length === 0 ? (
            <EmptyBlock
              icon={<MagnifyingGlassIcon size={22} />}
              title="未找到匹配的凭据"
              description="尝试更换搜索关键词或切换全部分类查看。"
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearchQuery("");
                    setCategoryFilter("all");
                  }}
                >
                  重置筛选
                </Button>
              }
            />
          ) : (
            <SectionCard flush>
              <div className="divide-y divide-border border-y border-border">
                {filteredSecrets.map((s) => {
                  const cat = normalizeCategory(s.category);
                  const catMeta = getCategoryMeta(cat);
                  const revealed = revealedMap[s.keyName] || null;
                  const remainSec = revealed
                    ? Math.max(1, Math.ceil((revealed.expiresAt - nowTs) / 1000))
                    : 0;
                  const isRevealing = Boolean(revealingKeys[s.keyName]);
                  const vaultRef = `vault://${s.keyName}`;

                  return (
                    <div
                      key={s.keyName}
                      className={cn(
                        "space-y-2 px-2 py-3 transition-colors hover:bg-muted/25",
                        revealed && "bg-warning-soft/20"
                      )}
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-foreground">
                              {s.label || s.keyName}
                            </span>
                            <Badge variant={catMeta.variant}>{catMeta.label}</Badge>
                            <Badge variant="outline">{getSourceLabel(s.source)}</Badge>
                            <button
                              type="button"
                              onClick={() => handleCopyRef(s.keyName)}
                              title={`点击复制引用 ${vaultRef}`}
                              className="inline-flex max-w-full items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:bg-accent"
                            >
                              <KeyIcon size={11} className="shrink-0 text-muted-foreground" />
                              <span className="truncate">{vaultRef}</span>
                              <CopyIcon size={11} className="shrink-0 text-muted-foreground" />
                            </button>
                            {s.targetHost && (
                              <span
                                title="目标主机 / 作用域"
                                className="inline-flex items-center gap-1 rounded bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                              >
                                <HardDrivesIcon size={11} />
                                <span className="max-w-44 truncate">{s.targetHost}</span>
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            {!revealed && (
                              <span className="inline-flex items-center gap-1.5 font-mono text-foreground/90">
                                <span className="font-sans text-[11px] text-muted-foreground">掩码</span>
                                <code>{s.maskedPreview || "••••••••"}</code>
                                {Number(s.valueLength) > 0 && (
                                  <span className="text-[11px] text-muted-foreground tabular-nums">
                                    ({Number(s.valueLength)} 字符)
                                  </span>
                                )}
                              </span>
                            )}
                            {s.description && (
                              <span className="truncate text-muted-foreground">{s.description}</span>
                            )}
                            <span
                              className="inline-flex items-center gap-1 text-[11px]"
                              title={s.lastUsedAt ? fmtDate(s.lastUsedAt) : "尚未被租约使用"}
                            >
                              <ClockIcon size={11} />
                              最近使用：{s.lastUsedAt ? fmtRelative(s.lastUsedAt) : "从未"}
                            </span>
                            <span className="text-[11px]" title={fmtDate(s.updatedAt || s.createdAt)}>
                              更新于 {fmtRelative(s.updatedAt || s.createdAt)}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant={revealed ? "secondary" : "outline"}
                            size="xs"
                            busy={isRevealing}
                            onClick={() => handleRevealToggle(s.keyName)}
                            title={
                              revealed
                                ? "立即隐藏并清除明文"
                                : "临时查看明文（15 秒后自动清除）"
                            }
                          >
                            {revealed ? <EyeSlashIcon size={13} /> : <EyeIcon size={13} />}
                            <span>{revealed ? "隐藏" : "查看"}</span>
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => openEditDialog(s)}
                            title="更新凭据值或元信息"
                            aria-label="更新凭据"
                          >
                            <PencilSimpleIcon size={14} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => setDeleteTarget(s)}
                            title="永久删除此凭据"
                            aria-label="删除凭据"
                            className="text-destructive-soft-foreground hover:bg-destructive-soft"
                          >
                            <TrashIcon size={14} />
                          </Button>
                        </div>
                      </div>

                      {revealed && (
                        <div className="space-y-1.5 border-l-2 border-warning bg-warning-soft/35 px-3 py-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-1 font-medium text-warning-soft-foreground">
                              <WarningCircleIcon size={14} weight="fill" />
                              临时明文视图 · 严禁截图或发入对话
                            </span>
                            <Badge variant="warning" className="font-mono tabular-nums">
                              {remainSec}s 后销毁
                            </Badge>
                          </div>
                          <div className="flex items-start gap-2">
                            <pre className="max-h-28 flex-1 overflow-auto rounded bg-background/90 px-2.5 py-1.5 font-mono text-xs break-all whitespace-pre-wrap text-foreground select-all">
                              {revealed.value}
                            </pre>
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => handleCopyPlaintext(s.keyName)}
                            >
                              <CopyIcon size={13} />
                              复制
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          )}
        </TabsContent>

        {/* Tab 2: Access Audit Log */}
        <TabsContent value="audit" className="space-y-3">
          <ToolbarBar
            left={
              <div className="relative w-full sm:w-72">
                <MagnifyingGlassIcon
                  size={14}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  size="sm"
                  value={auditSearchQuery}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setAuditSearchQuery(e.target.value)
                  }
                  placeholder="搜索凭据键名、角色、会话 ID 或备注…"
                  className="pl-8"
                />
              </div>
            }
            right={
              <div className="overflow-x-auto">
                <SegmentedControl
                  value={auditActionFilter}
                  onValueChange={(v: any) => {
                    if (v) setAuditActionFilter(v as AuditActionFilter);
                  }}
                  size="sm"
                >
                  {AUDIT_FILTERS.map((f) => (
                    <SegmentedControlItem key={f.id} value={f.id}>
                      {f.label}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
            }
          />

          {loadingAudit && auditLogs.length === 0 ? (
            <LoadingGrid count={4} />
          ) : auditError && auditLogs.length === 0 ? (
            <Alert variant="destructive">
              <AlertDescription className="flex items-center justify-between gap-3">
                <span>{auditError}</span>
                <Button variant="outline" size="xs" onClick={() => fetchAudit(false)}>
                  重试加载
                </Button>
              </AlertDescription>
            </Alert>
          ) : filteredAuditLogs.length === 0 ? (
            <EmptyBlock
              icon={<ScrollIcon size={22} />}
              title={auditLogs.length > 0 ? "没有匹配的审计记录" : "暂无凭据访问审计日志"}
              description="每一次凭据存入、对话采集、角色租约读取、临时查看与删除都会在此留痕（全程零明文）。"
            />
          ) : (
            <SectionCard flush>
              <div className="overflow-x-auto border-y border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-40">时间</TableHead>
                      <TableHead className="w-28">动作</TableHead>
                      <TableHead>凭据引用</TableHead>
                      <TableHead className="w-32">角色 / 主体</TableHead>
                      <TableHead className="w-24">风险等级</TableHead>
                      <TableHead>说明 / 关联会话</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredAuditLogs.map((log, idx) => {
                      const actMeta = getAuditActionMeta(log.action);
                      const riskMeta = getRiskMeta(log.riskLevel);
                      return (
                        <TableRow key={log.id ?? `${log.createdAt}-${idx}`}>
                          <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                            {fmtDate(log.createdAt)}
                          </TableCell>
                          <TableCell>
                            <Badge variant={actMeta.variant}>{actMeta.label}</Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-foreground">
                            {log.secretKey ? `vault://${log.secretKey}` : "—"}
                          </TableCell>
                          <TableCell className="text-xs text-foreground">
                            {log.actorRole || "系统"}
                          </TableCell>
                          <TableCell>
                            {riskMeta ? (
                              <Badge variant={riskMeta.variant}>{riskMeta.label}</Badge>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            <div className="flex flex-wrap items-center gap-2">
                              <span>{log.note || "—"}</span>
                              {log.roomId && (
                                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                                  {log.roomId}
                                </code>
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
          )}
        </TabsContent>
      </Tabs>

      {/* Add / Update Secret Dialog */}
      <Dialog open={editorOpen} onOpenChange={handleEditorOpenChange}>
        <DialogContent size="default">
          <DialogHeader>
            <DialogTitle>
              {editingSecret
                ? `更新凭据 · ${editingSecret.label || editingSecret.keyName}`
                : "新增托管凭据"}
            </DialogTitle>
            <DialogDescription>
              凭据将在服务端使用 AES-256-GCM 加密落盘，不会写入对话消息或模型提示词。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveSecret}>
            <DialogBody className="space-y-4">
              {formError && (
                <Alert variant="destructive">
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="vault-key-name">键名 *</Label>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                    vault://{formKeyName.trim() || "my_secret_key"}
                  </code>
                </div>
                <Input
                  id="vault-key-name"
                  value={formKeyName}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setFormKeyName(e.target.value)
                  }
                  readOnly={Boolean(editingSecret)}
                  placeholder="例如：openai_api_key / prod_db_password"
                  className="font-mono"
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="text-[11px] text-muted-foreground">
                  {editingSecret
                    ? "键名创建后不可修改，提交新值将原地覆盖加密密文。"
                    : "仅支持 2-96 位字母、数字及 . _ : -，用于 vault://<键名> 引用。"}
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="vault-label">显示名称</Label>
                  <Input
                    id="vault-label"
                    value={formLabel}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setFormLabel(e.target.value)
                    }
                    placeholder="例如：OpenAI 生产密钥"
                    autoComplete="off"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>分类</Label>
                  <Select
                    value={formCategory}
                    onValueChange={(val: any) => {
                      const next = (val || "other") as SecretCategory;
                      setFormCategory(next);
                      if (next === "ssh") setFormMultiline(true);
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择分类" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="api_key">API Key</SelectItem>
                        <SelectItem value="token">Token</SelectItem>
                        <SelectItem value="password">密码</SelectItem>
                        <SelectItem value="ssh">SSH 私钥</SelectItem>
                        <SelectItem value="other">其他</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="vault-value">
                    {editingSecret ? "新凭据值 *" : "凭据值 *"}
                  </Label>
                  <div className="flex items-center gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                      <Switch
                        size="sm"
                        checked={formMultiline}
                        onCheckedChange={(checked: boolean) => setFormMultiline(checked)}
                      />
                      <span>多行私钥模式</span>
                    </label>
                    {!formMultiline && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setFormShowPlain((v) => !v)}
                      >
                        {formShowPlain ? <EyeSlashIcon size={13} /> : <EyeIcon size={13} />}
                        {formShowPlain ? "隐藏" : "显示"}
                      </Button>
                    )}
                  </div>
                </div>

                {formMultiline ? (
                  <Textarea
                    id="vault-value"
                    rows={5}
                    value={formValue}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setFormValue(e.target.value)
                    }
                    placeholder="粘贴完整 SSH 私钥或多行凭据内容…"
                    className="font-mono text-xs"
                    autoComplete="off"
                    spellCheck={false}
                  />
                ) : (
                  <Input
                    id="vault-value"
                    type={formShowPlain ? "text" : "password"}
                    value={formValue}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setFormValue(e.target.value)
                    }
                    placeholder={
                      editingSecret ? "输入新的凭据明文以覆盖旧密文" : "输入或粘贴敏感凭据明文"
                    }
                    className="font-mono"
                    autoComplete="new-password"
                    spellCheck={false}
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="vault-host">目标主机 / 作用域（可选）</Label>
                <Input
                  id="vault-host"
                  value={formTargetHost}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setFormTargetHost(e.target.value)
                  }
                  placeholder="例如：api.openai.com / 192.168.1.12 / github.com"
                  className="font-mono"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="vault-desc">用途备注（可选）</Label>
                <Input
                  id="vault-desc"
                  value={formDescription}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setFormDescription(e.target.value)
                  }
                  placeholder="说明该凭据的授权用途与权限边界（请勿填写明文）"
                  autoComplete="off"
                />
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleEditorOpenChange(false)}
                disabled={formSaving}
              >
                取消
              </Button>
              <Button type="submit" busy={formSaving}>
                <LockKeyIcon size={15} />
                {editingSecret ? "加密更新凭据" : "加密存入凭据库"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open: boolean) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title="永久删除托管凭据"
        description={
          <>
            确定要永久删除凭据「{deleteTarget?.label || deleteTarget?.keyName}」（
            <span className="font-mono">vault://{deleteTarget?.keyName}</span>
            ）吗？删除后，引用该凭据的自动化任务或角色工具将无法继续租约使用。
          </>
        }
        confirmLabel={deleting ? "删除中…" : "确认删除"}
        destructive
        busy={deleting}
        onConfirm={handleConfirmDelete}
      />
    </PageFrame>
  );
}
