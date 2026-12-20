import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtBytes, fmtDate, fmtDuration, fmtLatency, fmtRelative, safeUrl } from "@/lib/format";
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
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  CopyButton,
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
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
  Skeleton,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@/components/ui";
import {
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  CheckCircleIcon,
  CloudArrowUpIcon,
  CpuIcon,
  DownloadSimpleIcon,
  GearIcon,
  HardDrivesIcon,
  KeyIcon,
  LightningIcon,
  LinkSimpleIcon,
  LockKeyIcon,
  MoonIcon,
  PencilSimpleIcon,
  PlugsConnectedIcon,
  PlusIcon,
  PuzzlePieceIcon,
  RobotIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SunIcon,
  TrashIcon,
  UploadSimpleIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";

// ============================================================================
// Constants & Tab Normalization
// ============================================================================

type SettingsTabId = "general" | "account" | "model-gateway" | "ai-engine" | "backup";

const SETTINGS_NAV: Array<{
  id: SettingsTabId;
  label: string;
  desc: string;
  icon: React.ComponentType<any>;
}> = [
  { id: "general", label: "系统偏好与健康", desc: "主题、数据保留与运行时健康状态", icon: GearIcon },
  { id: "account", label: "账号与安全", desc: "管理员密码修改与 OIDC 单点登录", icon: ShieldCheckIcon },
  { id: "model-gateway", label: "模型网关与路由", desc: "多协议提供方、5 槽位路由与 /v1 兼容网关", icon: CpuIcon },
  { id: "ai-engine", label: "AI 引擎与 DSH", desc: "执行模式、自动路由、上下文预算与 DSH 连接", icon: RobotIcon },
  { id: "backup", label: "备份与快照", desc: "全站快照、定时策略、安全恢复与脱敏导出", icon: HardDrivesIcon },
];

function normalizeSettingsTab(raw?: string): SettingsTabId {
  const k = String(raw || "").trim().toLowerCase();
  if (k === "account" || k === "security") return "account";
  if (
    k === "model-gateway" ||
    k === "gateway" ||
    k === "providers" ||
    k === "models" ||
    k === "settings-model-gateway"
  ) {
    return "model-gateway";
  }
  if (k === "ai-engine" || k === "agent" || k === "dsh" || k === "agent-ops") return "ai-engine";
  if (k === "backup" || k === "snapshots" || k === "restore" || k === "audit" || k === "settings-backup") {
    return "backup";
  }
  return "general";
}

const MODEL_PROTOCOLS = [
  { id: "openai-chat", label: "OpenAI Chat Completions" },
  { id: "openai-responses", label: "OpenAI Responses API" },
  { id: "openai-codex-oauth", label: "OpenAI Codex (ChatGPT OAuth)" },
  { id: "anthropic-messages", label: "Anthropic Messages API" },
  { id: "gemini-native", label: "Google Gemini Native" },
  { id: "ollama-native", label: "Ollama Native (Local)" },
];

const MODEL_SLOTS_META = [
  { id: "fast", name: "极速槽位 (Fast)", desc: "日常闲聊、摘要与快速响应" },
  { id: "balanced", name: "均衡槽位 (Balanced)", desc: "常规对话、编码与工具调用主力" },
  { id: "deep", name: "深度推理 (Deep)", desc: "复杂架构设计、排错与深度推理" },
  { id: "vision", name: "视觉多模态 (Vision)", desc: "图片理解、截图分析与 OCR" },
  { id: "triage", name: "后台分诊 (Triage)", desc: "语义路由、标题生成与低成本批处理" },
];

const CAPABILITY_TAGS = ["vision", "reasoning", "tools", "free"];
const NONE_SENTINEL = "__none__";

function healthStatusMeta(entry: any): { label: string; variant: "success" | "warning" | "destructive" | "info" | "secondary" } {
  const st = String(entry?.status || "").trim().toLowerCase();
  const mode = String(entry?.mode || "").trim().toLowerCase();
  if (mode === "demo" || st === "demo") return { label: "演示模式", variant: "info" };
  if (st === "unconfigured") return { label: "未配置", variant: "secondary" };
  if (st === "degraded" || st === "warn") return { label: "降级", variant: "warning" };
  if (st === "error" || st === "offline" || entry?.ok === false) return { label: "异常", variant: "destructive" };
  if (["healthy", "ok", "connected", "online", "ready"].includes(st)) return { label: "运行正常", variant: "success" };
  return { label: st || "未知", variant: "secondary" };
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取本地快照文件失败"));
    reader.onload = () => {
      const raw = String(reader.result || "");
      const idx = raw.indexOf(",");
      const b64 = idx >= 0 ? raw.slice(idx + 1) : raw;
      if (!b64) {
        reject(new Error("所选文件内容为空"));
        return;
      }
      resolve(b64);
    };
    reader.readAsDataURL(file);
  });
}

// ============================================================================
// Tab 1: General (系统偏好与健康)
// ============================================================================

function GeneralSettingsTab({ onGoPlugins }: { onGoPlugins: (pluginId?: string) => void }) {
  const { theme, setTheme, auth, pushToast } = useApp();
  const [loading, setLoading] = useState(true);
  const [refreshingHealth, setRefreshingHealth] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [systemInfo, setSystemInfo] = useState<any>({});
  const [deviceWindowHours, setDeviceWindowHours] = useState<string>("24");
  const [logRetentionDays, setLogRetentionDays] = useState<string>("7");
  const [coreHealth, setCoreHealth] = useState<Record<string, any>>({});
  const [pluginHealthItems, setPluginHealthItems] = useState<any[]>([]);
  const [checkedAt, setCheckedAt] = useState<string>("");

  const loadData = useCallback(async (forceHealth = false) => {
    if (forceHealth) setRefreshingHealth(true);
    else setLoading(true);
    try {
      const [settingsRes, healthRes, pluginsHealthRes] = await Promise.allSettled([
        apiGet<any>("/api/settings"),
        apiGet<any>(`/api/health/plugins${forceHealth ? "?refresh=1" : ""}`),
        apiGet<any>("/api/plugins/health"),
      ]);
      if (settingsRes.status === "fulfilled" && settingsRes.value) {
        const s = settingsRes.value.settings || {};
        setSystemInfo(settingsRes.value.system || {});
        if (s.deviceWindowHours !== undefined) setDeviceWindowHours(String(s.deviceWindowHours));
        if (s.logRetentionDays !== undefined) setLogRetentionDays(String(s.logRetentionDays));
      }
      if (healthRes.status === "fulfilled" && healthRes.value) {
        setCoreHealth(healthRes.value.plugins || {});
        setCheckedAt(healthRes.value.checkedAt || "");
      }
      if (pluginsHealthRes.status === "fulfilled" && pluginsHealthRes.value) {
        const raw = pluginsHealthRes.value;
        const list = Array.isArray(raw.plugins)
          ? raw.plugins
          : Array.isArray(raw.items)
            ? raw.items
            : raw.statuses && typeof raw.statuses === "object"
              ? Object.entries(raw.statuses).map(([id, v]: [string, any]) => ({ id, ...(v || {}) }))
              : [];
        setPluginHealthItems(list);
      }
    } finally {
      setLoading(false);
      setRefreshingHealth(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  async function handleSavePrefs(e: React.FormEvent) {
    e.preventDefault();
    const dw = Number(deviceWindowHours);
    const lr = Number(logRetentionDays);
    if (!Number.isFinite(dw) || dw < 0 || dw > 720) {
      pushToast("设备活跃统计窗口需在 0 ~ 720 小时之间", "warning");
      return;
    }
    if (!Number.isFinite(lr) || lr < 1 || lr > 30) {
      pushToast("日志保留天数需在 1 ~ 30 天之间", "warning");
      return;
    }
    setSavingPrefs(true);
    try {
      await apiPatch("/api/settings", {
        deviceWindowHours: Math.round(dw),
        logRetentionDays: Math.round(lr),
      });
      pushToast("系统偏好设置已保存", "success");
    } catch (err: any) {
      pushToast(err?.message || "保存系统偏好失败", "error");
    } finally {
      setSavingPrefs(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-44 w-full rounded-xl" />
      </div>
    );
  }

  const serviceLabels: Record<string, { label: string; pluginId?: string }> = {
    core: { label: "核心控制平面" },
    modelGateway: { label: "模型网关", pluginId: "model-gateway" },
    pve: { label: "PVE 虚拟化", pluginId: "pve" },
    headscale: { label: "Mesh 组网", pluginId: "mesh" },
    openlucky: { label: "OpenLucky 反代", pluginId: "openlucky" },
    waf: { label: "WAF 防火墙", pluginId: "waf" },
    dsh: { label: "DSH 执行引擎", pluginId: "agent-chat" },
    cliUpdater: { label: "CLI 巡检探针" },
  };

  return (
    <div className="space-y-5">
      {/* Theme */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-4">
          <div>
            <div className="text-sm font-semibold">界面主题外观</div>
            <p className="text-xs text-muted-foreground">即时切换全局浅色 / 深色模式并同步保存偏好。</p>
          </div>
          <SegmentedControl
            size="sm"
            value={theme}
            onValueChange={(v: any) => {
              if (v === "light" || v === "dark") {
                setTheme(v);
                pushToast(v === "dark" ? "已切换至深色主题" : "已切换至浅色主题", "success");
              }
            }}
          >
            <SegmentedControlItem value="light">
              <SunIcon size={14} /> 浅色
            </SegmentedControlItem>
            <SegmentedControlItem value="dark">
              <MoonIcon size={14} /> 深色
            </SegmentedControlItem>
          </SegmentedControl>
        </CardContent>
      </Card>

      {/* Global Retention Settings */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">统计窗口与日志保留</CardTitle>
          <CardDescription>配置设备活跃窗口和审计/访问日志自动清理周期。</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSavePrefs} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="set-dev-win">设备活跃窗口（小时，0-720）</Label>
                <Input
                  id="set-dev-win"
                  type="number"
                  min={0}
                  max={720}
                  className="font-mono tabular-nums"
                  value={deviceWindowHours}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDeviceWindowHours(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="set-log-ret">日志保留天数（1-30 天）</Label>
                <Input
                  id="set-log-ret"
                  type="number"
                  min={1}
                  max={30}
                  className="font-mono tabular-nums"
                  value={logRetentionDays}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setLogRetentionDays(e.target.value)}
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" busy={savingPrefs}>
                保存偏好
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Runtime Info */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-sm">控制平面运行时</CardTitle>
            <Badge variant="secondary" className="font-mono">
              v{systemInfo.version || auth?.app?.version || "1.0.0"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <DataList>
            <DataListItem>
              <DataListLabel>Node.js 运行时</DataListLabel>
              <DataListValue className="font-mono text-xs">{systemInfo.nodeVersion || "Node.js"}</DataListValue>
            </DataListItem>
            <DataListItem>
              <DataListLabel>连续运行时长</DataListLabel>
              <DataListValue className="font-mono text-xs tabular-nums">
                {fmtDuration(systemInfo.uptimeSec)}
              </DataListValue>
            </DataListItem>
            {systemInfo.dbFile && (
              <DataListItem>
                <DataListLabel>核心数据库</DataListLabel>
                <DataListValue className="font-mono text-xs">{systemInfo.dbFile}</DataListValue>
              </DataListItem>
            )}
          </DataList>
        </CardContent>
      </Card>

      {/* Health Badges & Plugin Center Deep-link */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">核心服务与插件健康状态</CardTitle>
              <CardDescription>
                {checkedAt ? `最近检测：${fmtRelative(checkedAt)}` : "实时探针状态总览"}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                busy={refreshingHealth}
                onClick={() => loadData(true)}
              >
                <ArrowsClockwiseIcon size={13} />
                强制刷新
              </Button>
              <Button size="xs" variant="secondary" onClick={() => onGoPlugins()}>
                <PuzzlePieceIcon size={13} />
                插件配置中心
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {Object.entries(coreHealth).map(([key, info]) => {
              const meta = serviceLabels[key] || { label: key };
              const badge = healthStatusMeta(info);
              return (
                <div
                  key={key}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium">{meta.label}</div>
                    {info?.message && (
                      <div className="truncate text-[11px] text-muted-foreground" title={info.message}>
                        {info.message}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                    {meta.pluginId && (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        onClick={() => onGoPlugins(meta.pluginId)}
                        aria-label={`配置 ${meta.label}`}
                      >
                        <ArrowSquareOutIcon size={13} />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {pluginHealthItems.length > 0 && (
            <>
              <Separator />
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-muted-foreground">插件扩展健康快照</div>
                <div className="flex flex-wrap gap-2">
                  {pluginHealthItems.map((it: any) => {
                    const badge = healthStatusMeta(it);
                    return (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => onGoPlugins(it.id)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs transition-colors hover:bg-accent"
                      >
                        <Dot
                          size="sm"
                          tone={
                            badge.variant === "success"
                              ? "success"
                              : badge.variant === "destructive"
                                ? "destructive"
                                : badge.variant === "warning"
                                  ? "warning"
                                  : "neutral"
                          }
                        />
                        <span className="font-medium">{it.name || it.id}</span>
                        <span className="text-[11px] text-muted-foreground">{badge.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// Tab 2: Account & Security (账号与安全)
// ============================================================================

function AccountSettingsTab() {
  const { auth, pushToast } = useApp();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);

  const origin = window.location.origin;
  const oidcEnabled = Boolean(auth?.oidc?.enabled);
  const oidcProvider = auth?.oidc?.providerName || "OIDC SSO";
  const oidcEnvTemplate = `OIDC_PROVIDER_NAME=Authentik SSO
OIDC_ISSUER=https://sso.example.com/application/o/homenet-hub
OIDC_CLIENT_ID=homenet-hub
OIDC_CLIENT_SECRET=<YOUR_CLIENT_SECRET>
OIDC_REDIRECT_URI=${origin}/auth/oidc/callback
OIDC_ALLOWED_USERS=admin,admin@example.com`;

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!currentPassword) {
      pushToast("请输入当前管理员密码", "warning");
      return;
    }
    if (newPassword.length < 8) {
      pushToast("新密码长度至少为 8 位", "warning");
      return;
    }
    if (newPassword !== confirmPassword) {
      pushToast("两次输入的新密码不一致", "warning");
      return;
    }
    setSavingPwd(true);
    try {
      await apiPut("/api/auth/password", { currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      pushToast("管理员密码已更新，其他历史会话已自动吊销", "success");
    } catch (err: any) {
      pushToast(err?.message || "修改密码失败", "error");
    } finally {
      setSavingPwd(false);
    }
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">当前管理员身份</CardTitle>
              <CardDescription>修改密码后将自动吊销其他设备的历史登录会话。</CardDescription>
            </div>
            <Badge variant="secondary" className="font-mono">
              {auth?.user?.username || "admin"} · {auth?.user?.role || "admin"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleChangePassword} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="acc-cur-pwd">当前密码</Label>
                <Input
                  id="acc-cur-pwd"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCurrentPassword(e.target.value)}
                  placeholder="输入当前密码"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="acc-new-pwd">新密码（至少 8 位）</Label>
                <Input
                  id="acc-new-pwd"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewPassword(e.target.value)}
                  placeholder="输入新密码"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="acc-confirm-pwd">确认新密码</Label>
                <Input
                  id="acc-confirm-pwd"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入新密码"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" busy={savingPwd}>
                <LockKeyIcon size={14} />
                更新登录密码
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">OIDC 单点登录 (SSO)</CardTitle>
              <CardDescription>
                兼容 Authentik / Authelia / Pocket ID，默认启用 PKCE S256 与 State/Nonce 校验。
              </CardDescription>
            </div>
            <Badge variant={oidcEnabled ? "success" : "secondary"}>
              {oidcEnabled ? `已激活 · ${oidcProvider}` : "未启用"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
            <div>
              <span className="text-muted-foreground">回调地址：</span>
              <code className="font-mono text-foreground">{origin}/auth/oidc/callback</code>
            </div>
            <CopyButton
              value={`${origin}/auth/oidc/callback`}
              size="xs"
              variant="outline"
              onCopy={() => pushToast("已复制 OIDC 回调地址", "success")}
            >
              复制地址
            </CopyButton>
          </div>

          <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
            <div className="flex items-center justify-between border-b border-border bg-muted px-3 py-1.5">
              <span className="font-mono text-[11px] text-muted-foreground">.env 参考配置</span>
              <CopyButton
                value={oidcEnvTemplate}
                size="xs"
                variant="ghost"
                onCopy={() => pushToast("已复制 OIDC .env 配置模板", "success")}
              >
                复制模板
              </CopyButton>
            </div>
            <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
              {oidcEnvTemplate}
            </pre>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// Tab 3: Model Gateway & 5-Slot Router (模型网关与路由)
// ============================================================================

function ModelGatewaySettingsTab() {
  const { pushToast } = useApp();
  const [subTab, setSubTab] = useState<"providers" | "slots" | "compat">("providers");
  const [loading, setLoading] = useState(true);
  const [providers, setProviders] = useState<any[]>([]);
  const [presets, setPresets] = useState<any[]>([]);
  const [slotsDraft, setSlotsDraft] = useState<
    Record<string, { primaryProviderId: string; primaryModelId: string; fallbacks: Array<{ providerId: string; modelId: string }> }>
  >({});
  const [compatStatus, setCompatStatus] = useState<any>(null);
  const [revealedKey, setRevealedKey] = useState("");
  const [rotatingKey, setRotatingKey] = useState(false);
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false);
  const [savingSlots, setSavingSlots] = useState(false);

  // Per-provider action loading
  const [busyProviderId, setBusyProviderId] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<any>(null);

  // Provider Add/Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<any>(null);
  const [savingProvider, setSavingProvider] = useState(false);
  const [testingDraft, setTestingDraft] = useState(false);
  const [probeBanner, setProbeBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [newModelId, setNewModelId] = useState("");
  const [newModelLabel, setNewModelLabel] = useState("");
  const [addingModel, setAddingModel] = useState(false);

  // Provider Draft State
  const [draft, setDraft] = useState<any>({
    name: "",
    presetId: "custom",
    enabled: true,
    protocol: "openai-chat",
    baseUrl: "",
    apiKey: "",
    clearApiKey: false,
    proxyUrl: "",
    allowNoKey: false,
    tlsInsecure: false,
    extraHeadersText: "",
    models: [],
  });

  // Codex OAuth State inside Provider Modal
  const [oauthTab, setOauthTab] = useState<"browser" | "import">("browser");
  const [oauthSessionId, setOauthSessionId] = useState("");
  const [oauthAuthorizeUrl, setOauthAuthorizeUrl] = useState("");
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState("");
  const [oauthRawJson, setOauthRawJson] = useState("");
  const [oauthMeta, setOauthMeta] = useState<any>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthError, setOauthError] = useState("");

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [presetsRes, provRes, slotsRes, compatRes] = await Promise.allSettled([
        apiGet<any>("/api/model-gateway/presets"),
        apiGet<any>("/api/model-gateway/providers?includeDisabled=1&includeModels=1"),
        apiGet<any>("/api/model-gateway/slots"),
        apiGet<any>("/api/model-gateway/compat-status"),
      ]);
      if (presetsRes.status === "fulfilled") {
        setPresets(Array.isArray(presetsRes.value?.presets) ? presetsRes.value.presets : []);
      }
      if (provRes.status === "fulfilled") {
        setProviders(Array.isArray(provRes.value?.providers) ? provRes.value.providers : []);
      }
      if (slotsRes.status === "fulfilled") {
        const rawSlots = slotsRes.value?.slots || {};
        const next: Record<string, any> = {};
        for (const m of MODEL_SLOTS_META) {
          const cur = rawSlots[m.id] || {};
          next[m.id] = {
            primaryProviderId: String(cur.primaryProviderId || ""),
            primaryModelId: String(cur.primaryModelId || ""),
            fallbacks: Array.isArray(cur.fallbacks) ? cur.fallbacks : [],
          };
        }
        setSlotsDraft(next);
      }
      if (compatRes.status === "fulfilled") {
        setCompatStatus(compatRes.value);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll(false);
  }, [loadAll]);

  function resetOAuthState() {
    setOauthTab("browser");
    setOauthSessionId("");
    setOauthAuthorizeUrl("");
    setOauthCallbackUrl("");
    setOauthRawJson("");
    setOauthMeta(null);
    setOauthError("");
  }

  function openAddProviderModal(preset?: any) {
    setEditingProvider(null);
    setProbeBanner(null);
    resetOAuthState();
    setDraft({
      name: preset?.name || "",
      presetId: preset?.id || "custom",
      enabled: true,
      protocol: preset?.protocol || "openai-chat",
      baseUrl: preset?.defaultBaseUrl || preset?.baseUrl || "",
      apiKey: "",
      clearApiKey: false,
      proxyUrl: "",
      allowNoKey: Boolean(preset?.allowNoKey || preset?.protocol === "ollama-native"),
      tlsInsecure: false,
      extraHeadersText: "",
      models: [],
    });
    setModalOpen(true);
  }

  function openEditProviderModal(prov: any) {
    setEditingProvider(prov);
    setProbeBanner(null);
    resetOAuthState();
    setOauthMeta(prov.oauthMeta || null);
    setDraft({
      id: prov.id,
      name: prov.name || "",
      presetId: prov.presetId || "custom",
      enabled: prov.enabled !== false,
      protocol: prov.protocol || "openai-chat",
      baseUrl: prov.baseUrl || "",
      apiKey: "",
      clearApiKey: false,
      proxyUrl: prov.proxyUrl || "",
      allowNoKey: Boolean(prov.allowNoKey),
      tlsInsecure: Boolean(prov.tlsInsecure),
      extraHeadersText:
        prov.extraHeaders && Object.keys(prov.extraHeaders).length > 0
          ? JSON.stringify(prov.extraHeaders, null, 2)
          : "",
      models: Array.isArray(prov.models) ? prov.models : [],
    });
    setModalOpen(true);
  }

  function buildProviderPayload() {
    let extraHeaders: Record<string, string> = {};
    const rawH = String(draft.extraHeadersText || "").trim();
    if (rawH) {
      const parsed = JSON.parse(rawH);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("自定义请求头必须是 JSON 键值对对象");
      }
      extraHeaders = parsed;
    }
    const payload: Record<string, any> = {
      name: String(draft.name || "").trim(),
      presetId: String(draft.presetId || "custom").trim(),
      enabled: Boolean(draft.enabled),
      protocol: String(draft.protocol || "openai-chat").trim(),
      baseUrl: String(draft.baseUrl || "").trim(),
      proxyUrl: String(draft.proxyUrl || "").trim(),
      tlsInsecure: Boolean(draft.tlsInsecure),
      allowNoKey: Boolean(draft.allowNoKey),
      extraHeaders,
    };
    if (draft.clearApiKey) payload.clearApiKey = true;
    else if (String(draft.apiKey || "").trim()) payload.apiKey = String(draft.apiKey).trim();
    return payload;
  }

  async function handleSaveProvider(e: React.FormEvent) {
    e.preventDefault();
    let payload: Record<string, any>;
    try {
      payload = buildProviderPayload();
    } catch (err: any) {
      pushToast(err?.message || "请求头 JSON 格式错误", "warning");
      return;
    }
    if (!payload.name || !payload.baseUrl) {
      pushToast("请填写提供方名称与 Base URL", "warning");
      return;
    }
    setSavingProvider(true);
    try {
      if (editingProvider) {
        const res = await apiPut<any>(
          `/api/model-gateway/providers/${encodeURIComponent(editingProvider.id)}`,
          payload
        );
        if (res?.provider) setEditingProvider(res.provider);
        pushToast(`已更新提供方「${payload.name}」`, "success");
      } else {
        await apiPost("/api/model-gateway/providers", payload);
        pushToast(`已创建提供方「${payload.name}」`, "success");
        setModalOpen(false);
      }
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "保存模型提供方失败", "error");
    } finally {
      setSavingProvider(false);
    }
  }

  async function handleTestDraftProvider() {
    let payload: Record<string, any>;
    try {
      payload = buildProviderPayload();
    } catch (err: any) {
      pushToast(err?.message || "表单格式有误", "warning");
      return;
    }
    setTestingDraft(true);
    setProbeBanner(null);
    try {
      const res = editingProvider
        ? await apiPost<any>(`/api/model-gateway/providers/${encodeURIComponent(editingProvider.id)}/test`, payload)
        : await apiPost<any>("/api/model-gateway/providers/test", payload);
      const r = res?.result || res;
      if (r?.ok) {
        setProbeBanner({
          ok: true,
          text: `连接成功 · ${fmtLatency(r.latencyMs)} · 发现 ${r.modelCount ?? 0} 个模型`,
        });
        pushToast("连接探测成功", "success");
      } else {
        setProbeBanner({ ok: false, text: r?.error || "连接探测失败" });
        pushToast(r?.error || "连接探测失败", "error");
      }
    } catch (err: any) {
      setProbeBanner({ ok: false, text: err?.message || "连接探测异常" });
      pushToast(err?.message || "连接探测异常", "error");
    } finally {
      setTestingDraft(false);
    }
  }

  // Codex OAuth handlers
  async function handleCodexStart() {
    setOauthBusy(true);
    setOauthError("");
    try {
      const res = await apiPost<any>("/api/model-gateway/codex-oauth/start", {});
      if (!res?.ok || !res?.authorizeUrl || !res?.sessionId) {
        throw new Error(res?.error || "未能创建 OAuth 授权会话");
      }
      setOauthSessionId(String(res.sessionId));
      setOauthAuthorizeUrl(String(res.authorizeUrl));
      const cleanUrl = safeUrl(res.authorizeUrl);
      if (cleanUrl !== "#") window.open(cleanUrl, "_blank", "noopener,noreferrer");
      pushToast("已生成 ChatGPT 授权链接，完成后请粘贴回调 URL", "success");
    } catch (err: any) {
      setOauthError(err?.message || "发起 OAuth 失败");
    } finally {
      setOauthBusy(false);
    }
  }

  async function handleCodexExchange() {
    if (!oauthSessionId || !oauthCallbackUrl.trim()) {
      pushToast("请先生成授权链接并粘贴回调 URL", "warning");
      return;
    }
    setOauthBusy(true);
    setOauthError("");
    try {
      const body: Record<string, any> = {
        sessionId: oauthSessionId,
        callbackUrl: oauthCallbackUrl.trim(),
        proxyUrl: String(draft.proxyUrl || "").trim(),
      };
      if (editingProvider?.id) body.providerId = editingProvider.id;
      const res = await apiPost<any>("/api/model-gateway/codex-oauth/exchange", body);
      if (!res?.ok || !res?.authBundleJson) throw new Error(res?.error || "换取凭据失败");
      setDraft((d: any) => ({ ...d, apiKey: String(res.authBundleJson), clearApiKey: false }));
      setOauthMeta(res.oauthMeta || { configured: true });
      pushToast("已成功换取 Codex OAuth 凭据", "success");
    } catch (err: any) {
      setOauthError(err?.message || "换取 OAuth 凭据失败");
    } finally {
      setOauthBusy(false);
    }
  }

  async function handleCodexParse(rawText?: string) {
    const trimmed = String(rawText ?? oauthRawJson).trim();
    if (!trimmed) {
      pushToast("请粘贴 auth.json 内容或选择文件", "warning");
      return;
    }
    setOauthBusy(true);
    setOauthError("");
    try {
      const res = await apiPost<any>("/api/model-gateway/codex-oauth/parse", { rawJson: trimmed });
      if (!res?.ok || !res?.oauthMeta) throw new Error(res?.error || "auth.json 格式无效");
      setDraft((d: any) => ({ ...d, apiKey: trimmed, clearApiKey: false }));
      setOauthMeta(res.oauthMeta);
      pushToast("Codex auth.json 校验通过", "success");
    } catch (err: any) {
      setOauthError(err?.message || "校验 auth.json 失败");
    } finally {
      setOauthBusy(false);
    }
  }

  // Provider Card Quick Actions
  async function handleToggleProvider(prov: any, enabled: boolean) {
    setBusyProviderId(prov.id);
    try {
      await apiPut(`/api/model-gateway/providers/${encodeURIComponent(prov.id)}`, { enabled });
      await loadAll(true);
      pushToast(enabled ? `已启用「${prov.name}」` : `已停用「${prov.name}」`, "success");
    } catch (err: any) {
      pushToast(err?.message || "切换状态失败", "error");
    } finally {
      setBusyProviderId("");
    }
  }

  async function handleTestProviderCard(prov: any) {
    setBusyProviderId(prov.id);
    try {
      const res = await apiPost<any>(`/api/model-gateway/providers/${encodeURIComponent(prov.id)}/test`, {});
      const r = res?.result || res;
      if (r?.ok) {
        pushToast(`「${prov.name}」连通正常 (${fmtLatency(r.latencyMs)})`, "success");
      } else {
        pushToast(r?.error || `「${prov.name}」测试失败`, "error");
      }
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "连接测试失败", "error");
    } finally {
      setBusyProviderId("");
    }
  }

  async function handleSyncProviderModels(provId: string) {
    setBusyProviderId(provId);
    try {
      const res = await apiPost<any>(
        `/api/model-gateway/providers/${encodeURIComponent(provId)}/models/sync`,
        {}
      );
      if (Array.isArray(res?.models) && editingProvider?.id === provId) {
        setDraft((d: any) => ({ ...d, models: res.models }));
      }
      pushToast(`同步完成：发现 ${res?.discoveredCount ?? res?.models?.length ?? 0} 个模型`, "success");
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "同步模型列表失败", "error");
    } finally {
      setBusyProviderId("");
    }
  }

  async function handleRefreshOAuth(provId: string) {
    setBusyProviderId(provId);
    try {
      const res = await apiPost<any>(
        `/api/model-gateway/providers/${encodeURIComponent(provId)}/refresh-oauth`,
        {}
      );
      if (res?.oauthMeta && editingProvider?.id === provId) setOauthMeta(res.oauthMeta);
      pushToast("Codex OAuth Token 已刷新并存入 Vault", "success");
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "刷新 OAuth Token 失败", "error");
    } finally {
      setBusyProviderId("");
    }
  }

  async function handleDeleteProviderConfirmed() {
    if (!deleteTarget) return;
    setBusyProviderId(deleteTarget.id);
    try {
      await apiDelete(`/api/model-gateway/providers/${encodeURIComponent(deleteTarget.id)}`);
      pushToast(`已删除提供方「${deleteTarget.name}」`, "success");
      setDeleteTarget(null);
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "删除提供方失败", "error");
    } finally {
      setBusyProviderId("");
    }
  }

  async function handleAddManualModel() {
    if (!editingProvider || !newModelId.trim()) return;
    setAddingModel(true);
    try {
      const res = await apiPost<any>(
        `/api/model-gateway/providers/${encodeURIComponent(editingProvider.id)}/models`,
        {
          modelId: newModelId.trim(),
          label: newModelLabel.trim() || newModelId.trim(),
          enabled: true,
          source: "manual",
        }
      );
      if (res?.model) {
        setDraft((d: any) => ({
          ...d,
          models: [res.model, ...(d.models || []).filter((m: any) => m.modelId !== res.model.modelId)],
        }));
      }
      setNewModelId("");
      setNewModelLabel("");
      pushToast("已添加模型", "success");
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "添加模型失败", "error");
    } finally {
      setAddingModel(false);
    }
  }

  async function handleDeleteModel(modelId: string) {
    if (!editingProvider) return;
    try {
      await apiDelete(
        `/api/model-gateway/providers/${encodeURIComponent(editingProvider.id)}/models/${encodeURIComponent(modelId)}`
      );
      setDraft((d: any) => ({ ...d, models: (d.models || []).filter((m: any) => m.modelId !== modelId) }));
      pushToast(`已删除模型 ${modelId}`, "success");
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "删除模型失败", "error");
    }
  }

  async function handleToggleModelTag(model: any, tag: string) {
    if (!editingProvider) return;
    const cur: string[] = Array.isArray(model.tags) ? model.tags : [];
    const next = cur.includes(tag) ? cur.filter((t) => t !== tag) : [...cur, tag];
    try {
      const res = await apiPost<any>(
        `/api/model-gateway/providers/${encodeURIComponent(editingProvider.id)}/models`,
        { modelId: model.modelId, tags: next }
      );
      if (res?.model) {
        setDraft((d: any) => ({
          ...d,
          models: (d.models || []).map((m: any) => (m.modelId === model.modelId ? res.model : m)),
        }));
      }
    } catch (err: any) {
      pushToast(err?.message || "更新模型标签失败", "error");
    }
  }

  // 5-Slot Router helpers
  const allSelectableModels = useMemo(() => {
    const out: Array<{ key: string; providerId: string; providerName: string; modelId: string; label: string }> = [];
    for (const p of providers) {
      if (p.enabled === false) continue;
      for (const m of p.models || []) {
        if (m.enabled === false) continue;
        out.push({
          key: `${p.id}::${m.modelId}`,
          providerId: p.id,
          providerName: p.name,
          modelId: m.modelId,
          label: `${p.name} / ${m.label || m.modelId}`,
        });
      }
    }
    return out;
  }, [providers]);

  async function handleSaveSlots() {
    setSavingSlots(true);
    try {
      const payloadSlots: Record<string, any> = {};
      for (const m of MODEL_SLOTS_META) {
        const cur = slotsDraft[m.id] || { primaryProviderId: "", primaryModelId: "", fallbacks: [] };
        payloadSlots[m.id] = {
          primaryProviderId: cur.primaryProviderId,
          primaryModelId: cur.primaryModelId,
          fallbacks: cur.fallbacks || [],
        };
      }
      await apiPut("/api/model-gateway/slots", { slots: payloadSlots });
      pushToast("5 槽位智能路由配置已保存", "success");
      await loadAll(true);
    } catch (err: any) {
      pushToast(err?.message || "保存槽位路由失败", "error");
    } finally {
      setSavingSlots(false);
    }
  }

  async function handleRotateCompatKey() {
    setRotatingKey(true);
    try {
      const res = await apiPost<any>("/api/model-gateway/compat-key/rotate", {});
      setRevealedKey(res?.apiKey || "");
      if (res?.keyInfo) {
        setCompatStatus((prev: any) => (prev ? { ...prev, keyInfo: res.keyInfo } : prev));
      }
      pushToast("已生成新的对外兼容网关 API Key，请立即复制保存", "success");
    } catch (err: any) {
      pushToast(err?.message || "轮换网关 Key 失败", "error");
    } finally {
      setRotatingKey(false);
      setRotateConfirmOpen(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64 rounded-lg" />
        <Skeleton className="h-44 w-full rounded-xl" />
      </div>
    );
  }

  const compatEndpoint = `${window.location.origin}${compatStatus?.mainPathPrefix || "/v1"}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl size="sm" value={subTab} onValueChange={(v: any) => v && setSubTab(v)}>
          <SegmentedControlItem value="providers">模型提供方 ({providers.length})</SegmentedControlItem>
          <SegmentedControlItem value="slots">5 槽位路由</SegmentedControlItem>
          <SegmentedControlItem value="compat">对外 /v1 网关</SegmentedControlItem>
        </SegmentedControl>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => loadAll(true)}>
            <ArrowsClockwiseIcon size={14} />
            刷新
          </Button>
          {subTab === "providers" && (
            <Button size="sm" onClick={() => openAddProviderModal(null)}>
              <PlusIcon size={14} />
              添加提供方
            </Button>
          )}
        </div>
      </div>

      {/* Subtab 1: Providers */}
      {subTab === "providers" && (
        <div className="space-y-3">
          {providers.length === 0 ? (
            <Card>
              <CardContent className="py-10">
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>尚未接入任何模型提供方</EmptyTitle>
                    <EmptyDescription>支持 OpenAI、Codex OAuth、Anthropic、Gemini、DeepSeek、Ollama 及聚合网关。</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </CardContent>
            </Card>
          ) : (
            providers.map((prov) => {
              const isBusy = busyProviderId === prov.id;
              const isCodex = prov.protocol === "openai-codex-oauth";
              const modelCount = Array.isArray(prov.models) ? prov.models.length : Number(prov.modelCount || 0);
              return (
                <Card key={prov.id} className={prov.enabled === false ? "opacity-75" : ""}>
                  <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-4">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Dot
                          size="sm"
                          tone={
                            prov.lastTestStatus === "ok"
                              ? "success"
                              : prov.lastTestStatus === "error"
                                ? "destructive"
                                : "neutral"
                          }
                        />
                        <span className="text-sm font-semibold">{prov.name}</span>
                        <Badge variant="outline" className="font-mono text-[11px]">
                          {prov.protocol}
                        </Badge>
                        <Badge variant="secondary" className="font-mono text-[11px] tabular-nums">
                          {modelCount} 模型
                        </Badge>
                        {prov.lastTestLatencyMs > 0 && (
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {fmtLatency(prov.lastTestLatencyMs)}
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-xs text-muted-foreground">{prov.baseUrl}</div>
                      {prov.lastTestError && (
                        <div className="truncate text-xs text-destructive">{prov.lastTestError}</div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => handleTestProviderCard(prov)}
                      >
                        测试
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => handleSyncProviderModels(prov.id)}
                      >
                        同步模型
                      </Button>
                      {isCodex && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => handleRefreshOAuth(prov.id)}
                        >
                          刷新 OAuth
                        </Button>
                      )}
                      <Button size="xs" variant="secondary" onClick={() => openEditProviderModal(prov)}>
                        <PencilSimpleIcon size={13} />
                        编辑
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="text-destructive"
                        onClick={() => setDeleteTarget(prov)}
                        aria-label="删除提供方"
                      >
                        <TrashIcon size={13} />
                      </Button>
                      <Switch
                        size="sm"
                        checked={prov.enabled !== false}
                        disabled={isBusy}
                        onCheckedChange={(v) => handleToggleProvider(prov, Boolean(v))}
                      />
                    </div>
                  </CardContent>
                </Card>
              );
            })
          )}
        </div>
      )}

      {/* Subtab 2: 5-Slot Router */}
      {subTab === "slots" && (
        <div className="space-y-4">
          {allSelectableModels.length === 0 && (
            <Alert variant="warning">
              <WarningCircleIcon size={16} />
              <AlertDescription>
                请先在「模型提供方」中添加至少一个已启用提供方并同步模型，再配置 5 槽位路由。
              </AlertDescription>
            </Alert>
          )}
          <div className="space-y-3">
            {MODEL_SLOTS_META.map((slot) => {
              const cur = slotsDraft[slot.id] || { primaryProviderId: "", primaryModelId: "", fallbacks: [] };
              const primaryKey =
                cur.primaryProviderId && cur.primaryModelId
                  ? `${cur.primaryProviderId}::${cur.primaryModelId}`
                  : NONE_SENTINEL;
              const fallback0 = cur.fallbacks?.[0];
              const fallbackKey =
                fallback0?.providerId && fallback0?.modelId
                  ? `${fallback0.providerId}::${fallback0.modelId}`
                  : NONE_SENTINEL;

              return (
                <Card key={slot.id}>
                  <CardContent className="space-y-3 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold">{slot.name}</div>
                        <div className="text-xs text-muted-foreground">{slot.desc}</div>
                      </div>
                      <Badge variant="outline" className="font-mono">
                        {slot.id}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-xs">主模型 (Primary)</Label>
                        <Select
                          size="sm"
                          value={primaryKey}
                          onValueChange={(v: any) => {
                            const val = String(v || NONE_SENTINEL);
                            setSlotsDraft((prev) => {
                              const existing = prev[slot.id] || {
                                primaryProviderId: "",
                                primaryModelId: "",
                                fallbacks: [],
                              };
                              if (val === NONE_SENTINEL) {
                                return {
                                  ...prev,
                                  [slot.id]: { ...existing, primaryProviderId: "", primaryModelId: "" },
                                };
                              }
                              const [pid, ...rest] = val.split("::");
                              return {
                                ...prev,
                                [slot.id]: {
                                  ...existing,
                                  primaryProviderId: pid,
                                  primaryModelId: rest.join("::"),
                                },
                              };
                            });
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="未指定（自动回退）" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              <SelectItem value={NONE_SENTINEL}>未指定（自动）</SelectItem>
                              {allSelectableModels.map((m) => (
                                <SelectItem key={m.key} value={m.key}>
                                  {m.label}
                                </SelectItem>
                              ))}
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">备选容灾模型 (Fallback)</Label>
                        <Select
                          size="sm"
                          value={fallbackKey}
                          onValueChange={(v: any) => {
                            const val = String(v || NONE_SENTINEL);
                            setSlotsDraft((prev) => {
                              const existing = prev[slot.id] || {
                                primaryProviderId: "",
                                primaryModelId: "",
                                fallbacks: [],
                              };
                              if (val === NONE_SENTINEL) {
                                return { ...prev, [slot.id]: { ...existing, fallbacks: [] } };
                              }
                              const [pid, ...rest] = val.split("::");
                              return {
                                ...prev,
                                [slot.id]: {
                                  ...existing,
                                  fallbacks: [{ providerId: pid, modelId: rest.join("::") }],
                                },
                              };
                            });
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="无备选模型" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectList>
                              <SelectItem value={NONE_SENTINEL}>无备选模型</SelectItem>
                              {allSelectableModels.map((m) => (
                                <SelectItem key={m.key} value={m.key}>
                                  {m.label}
                                </SelectItem>
                              ))}
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
          <div className="flex justify-end">
            <Button size="sm" busy={savingSlots} onClick={handleSaveSlots}>
              保存 5 槽位路由
            </Button>
          </div>
        </div>
      )}

      {/* Subtab 3: Outbound /v1 OpenAI-Compat */}
      {subTab === "compat" && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm">对外 OpenAI 兼容网关 (/v1)</CardTitle>
                <CardDescription>
                  允许外部客户端（如 Cursor、Open WebUI、脚本）复用 Kuro Hub 的模型提供方与额度池。
                </CardDescription>
              </div>
              <Badge variant={compatStatus?.keyInfo?.configured ? "success" : "secondary"}>
                {compatStatus?.keyInfo?.configured ? "已配置访问 Key" : "未生成 Key"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <DataList>
              <DataListItem>
                <DataListLabel>Base Endpoint</DataListLabel>
                <DataListValue className="flex items-center gap-2 font-mono text-xs">
                  <span>{compatEndpoint}</span>
                  <CopyButton
                    value={compatEndpoint}
                    size="xs"
                    variant="outline"
                    onCopy={() => pushToast("已复制 /v1 Endpoint", "success")}
                  >
                    复制
                  </CopyButton>
                </DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>可用模型规模</DataListLabel>
                <DataListValue className="font-mono text-xs tabular-nums">
                  {compatStatus?.enabledProvidersCount ?? 0} 提供方 · {compatStatus?.enabledModelsCount ?? 0} 模型
                </DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>当前 Key 状态</DataListLabel>
                <DataListValue className="font-mono text-xs">
                  {compatStatus?.keyInfo?.maskedHint || "尚未在 Vault 中生成 Key"}
                </DataListValue>
              </DataListItem>
            </DataList>

            {revealedKey && (
              <Alert variant="success">
                <KeyIcon size={16} />
                <AlertTitle>新生成的 API Key（仅显示一次，请立即保存）</AlertTitle>
                <AlertDescription className="mt-1.5 flex items-center justify-between gap-2">
                  <code className="break-all font-mono text-xs">{revealedKey}</code>
                  <CopyButton
                    value={revealedKey}
                    size="xs"
                    variant="outline"
                    onCopy={() => pushToast("已复制新网关 Key", "success")}
                  >
                    复制 Key
                  </CopyButton>
                </AlertDescription>
              </Alert>
            )}

            <div className="flex justify-end">
              <Button
                size="sm"
                variant="outline"
                busy={rotatingKey}
                onClick={() => {
                  if (compatStatus?.keyInfo?.hasVaultKey) setRotateConfirmOpen(true);
                  else handleRotateCompatKey();
                }}
              >
                <KeyIcon size={14} />
                {compatStatus?.keyInfo?.hasVaultKey ? "轮换 API Key" : "生成 API Key"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Add / Edit Provider Dialog */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent size="xl" className="max-h-[86vh]">
          <DialogHeader>
            <DialogTitle>{editingProvider ? `编辑提供方：${editingProvider.name}` : "添加模型提供方"}</DialogTitle>
            <DialogDescription>API Key 与 OAuth 凭据均由后端 Vault (AES-256-GCM) 加密存储。</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <form id="mg-provider-form" onSubmit={handleSaveProvider} className="space-y-4 py-2">
              {!editingProvider && presets.length > 0 && (
                <div className="space-y-1.5">
                  <Label>快速厂商预设</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {presets.slice(0, 14).map((pr) => (
                      <Button
                        key={pr.id}
                        type="button"
                        size="xs"
                        variant={draft.presetId === pr.id ? "default" : "outline"}
                        onClick={() =>
                          setDraft((d: any) => ({
                            ...d,
                            name: pr.name || d.name,
                            presetId: pr.id,
                            protocol: pr.protocol || "openai-chat",
                            baseUrl: pr.defaultBaseUrl || pr.baseUrl || "",
                            allowNoKey: Boolean(pr.allowNoKey || pr.protocol === "ollama-native"),
                          }))
                        }
                      >
                        {pr.name}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="mg-name">提供方名称</Label>
                  <Input
                    id="mg-name"
                    required
                    value={draft.name}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setDraft((d: any) => ({ ...d, name: e.target.value }))
                    }
                    placeholder="如 OpenAI / DeepSeek / 本地 Ollama"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>接口协议</Label>
                  <Select
                    value={draft.protocol}
                    onValueChange={(v: any) => v && setDraft((d: any) => ({ ...d, protocol: String(v) }))}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {MODEL_PROTOCOLS.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.label}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="mg-baseurl">API Base URL</Label>
                  <Input
                    id="mg-baseurl"
                    required
                    className="font-mono"
                    value={draft.baseUrl}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setDraft((d: any) => ({ ...d, baseUrl: e.target.value }))
                    }
                    placeholder="https://api.openai.com/v1"
                  />
                </div>
              </div>

              {/* Codex OAuth Flow vs Standard API Key */}
              {draft.protocol === "openai-codex-oauth" ? (
                <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold">Codex ChatGPT OAuth 凭据</span>
                    <SegmentedControl
                      size="sm"
                      value={oauthTab}
                      onValueChange={(v: any) => v && setOauthTab(v)}
                    >
                      <SegmentedControlItem value="browser">浏览器 OAuth 登录</SegmentedControlItem>
                      <SegmentedControlItem value="import">导入 auth.json</SegmentedControlItem>
                    </SegmentedControl>
                  </div>

                  {oauthError && (
                    <Alert variant="destructive">
                      <AlertDescription>{oauthError}</AlertDescription>
                    </Alert>
                  )}

                  {oauthMeta && (
                    <Alert variant="success">
                      <CheckCircleIcon size={16} />
                      <AlertDescription className="text-xs">
                        凭据有效
                        {oauthMeta.accountIdMasked ? ` · 账号: ${oauthMeta.accountIdMasked}` : ""}
                        {oauthMeta.planType ? ` · 套餐: ${oauthMeta.planType}` : ""}
                        {oauthMeta.expiresAt ? ` · 到期: ${fmtDate(oauthMeta.expiresAt)}` : ""}
                      </AlertDescription>
                    </Alert>
                  )}

                  {oauthTab === "browser" ? (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button type="button" size="sm" busy={oauthBusy} onClick={handleCodexStart}>
                          <LinkSimpleIcon size={14} />
                          生成授权链接并打开
                        </Button>
                        {oauthAuthorizeUrl && (
                          <CopyButton value={oauthAuthorizeUrl} size="xs" variant="outline">
                            复制授权链接
                          </CopyButton>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <Input
                          className="font-mono text-xs"
                          value={oauthCallbackUrl}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setOauthCallbackUrl(e.target.value)}
                          placeholder="粘贴授权回调完整 URL（http://localhost:1455/auth/callback?code=...）"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={!oauthSessionId || oauthBusy}
                          onClick={handleCodexExchange}
                        >
                          换取凭据
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Textarea
                        rows={3}
                        className="font-mono text-xs"
                        value={oauthRawJson}
                        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setOauthRawJson(e.target.value)}
                        placeholder='粘贴 ~/.codex/auth.json 内容，例如 {"tokens":{"access_token":"..."}}'
                      />
                      <Button type="button" size="xs" variant="secondary" busy={oauthBusy} onClick={() => handleCodexParse()}>
                        校验 auth.json
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="mg-apikey">API Key</Label>
                  <Input
                    id="mg-apikey"
                    type="password"
                    value={draft.apiKey}
                    disabled={draft.clearApiKey}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setDraft((d: any) => ({ ...d, apiKey: e.target.value }))
                    }
                    placeholder={
                      editingProvider?.hasApiKey
                        ? "已加密托管，留空保持不变"
                        : "sk-..."
                    }
                  />
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="mg-proxy">HTTP 代理地址（可选）</Label>
                  <Input
                    id="mg-proxy"
                    className="font-mono"
                    value={draft.proxyUrl}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setDraft((d: any) => ({ ...d, proxyUrl: e.target.value }))
                    }
                    placeholder="http://127.0.0.1:7890"
                  />
                </div>
                <div className="flex flex-col justify-end gap-2 pb-1">
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <Checkbox
                      checked={Boolean(draft.allowNoKey)}
                      onCheckedChange={(v) => setDraft((d: any) => ({ ...d, allowNoKey: Boolean(v) }))}
                    />
                    <span>允许免 API Key（本地模型适用）</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <Checkbox
                      checked={Boolean(draft.tlsInsecure)}
                      onCheckedChange={(v) => setDraft((d: any) => ({ ...d, tlsInsecure: Boolean(v) }))}
                    />
                    <span>跳过自签 TLS 证书校验</span>
                  </label>
                </div>
              </div>

              {probeBanner && (
                <Alert variant={probeBanner.ok ? "success" : "destructive"}>
                  <AlertDescription>{probeBanner.text}</AlertDescription>
                </Alert>
              )}

              {/* Models Management inside Edit Mode */}
              {editingProvider && (
                <div className="space-y-3 rounded-xl border border-border p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold">
                      已登记模型 ({Array.isArray(draft.models) ? draft.models.length : 0})
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => handleSyncProviderModels(editingProvider.id)}
                    >
                      <ArrowsClockwiseIcon size={12} />
                      从上游同步模型
                    </Button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Input
                      size="sm"
                      className="min-w-44 flex-1 font-mono"
                      value={newModelId}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewModelId(e.target.value)}
                      placeholder="手动添加模型 ID（如 gpt-4o-mini）"
                    />
                    <Input
                      size="sm"
                      className="w-36"
                      value={newModelLabel}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewModelLabel(e.target.value)}
                      placeholder="展示名（可选）"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      busy={addingModel}
                      disabled={!newModelId.trim()}
                      onClick={handleAddManualModel}
                    >
                      添加
                    </Button>
                  </div>

                  {Array.isArray(draft.models) && draft.models.length > 0 && (
                    <div className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                      {draft.models.map((m: any) => (
                        <div key={m.modelId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <div className="min-w-0">
                            <div className="truncate font-mono text-xs font-medium">{m.modelId}</div>
                          </div>
                          <div className="flex items-center gap-1">
                            {CAPABILITY_TAGS.map((tag) => {
                              const has = Array.isArray(m.tags) && m.tags.includes(tag);
                              return (
                                <Button
                                  key={tag}
                                  type="button"
                                  size="xs"
                                  variant={has ? "secondary" : "ghost"}
                                  className="h-5 px-1.5 text-[10px]"
                                  onClick={() => handleToggleModelTag(m, tag)}
                                >
                                  {tag}
                                </Button>
                              );
                            })}
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              className="text-destructive"
                              onClick={() => handleDeleteModel(m.modelId)}
                              aria-label={`删除 ${m.modelId}`}
                            >
                              <TrashIcon size={12} />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </form>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" busy={testingDraft} onClick={handleTestDraftProvider}>
              <PlugsConnectedIcon size={14} />
              测试连接
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setModalOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="mg-provider-form" size="sm" busy={savingProvider}>
              {editingProvider ? "保存更改" : "创建提供方"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Provider Confirm */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除模型提供方「{deleteTarget?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              将一并清除关联的 Vault API Key、模型目录并从 5 槽位路由中解绑。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleDeleteProviderConfirmed}>
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rotate Compat Key Confirm */}
      <AlertDialog open={rotateConfirmOpen} onOpenChange={setRotateConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>轮换对外 /v1 网关 API Key？</AlertDialogTitle>
            <AlertDialogDescription>
              轮换后旧的 Vault Key 将立即失效，请及时更新外部客户端配置。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleRotateCompatKey}>
              确认轮换
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ============================================================================
// Tab 4: AI Engine & DSH (AI 引擎与 DSH)
// ============================================================================

function AiEngineSettingsTab() {
  const { pushToast } = useApp();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState<any>(null);
  const [availableModels, setAvailableModels] = useState<Array<{ id: string; label: string }>>([]);
  const [hasToken, setHasToken] = useState(false);
  const [tokenMask, setTokenMask] = useState("");
  const [probeMsg, setProbeMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Config fields
  const [executionMode, setExecutionMode] = useState("dsh_role");
  const [defaultAcpModel, setDefaultAcpModel] = useState("");
  const [autoRoutingPreset, setAutoRoutingPreset] = useState("balanced");
  const [backgroundUtilityMode, setBackgroundUtilityMode] = useState("auto");
  const [backgroundUtilityModel, setBackgroundUtilityModel] = useState("");
  const [url, setUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [tlsInsecure, setTlsInsecure] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState("30000");
  const [idleSplitMinutes, setIdleSplitMinutes] = useState("0");
  const [contextBudgetTokens, setContextBudgetTokens] = useState("12000");
  const [autoEgmReview, setAutoEgmReview] = useState(true);

  const loadBootstrap = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiGet<any>("/api/agent-chat/bootstrap");
      const cfg = res?.config || {};
      setConnection(res?.connection || null);
      setHasToken(Boolean(cfg.hasToken));
      setTokenMask(String(cfg.tokenMask || ""));
      setExecutionMode(String(cfg.executionMode || "dsh_role"));
      setDefaultAcpModel(String(cfg.defaultAcpModel || ""));
      setAutoRoutingPreset(String(cfg.autoRoutingPreset || "balanced"));
      setBackgroundUtilityMode(String(cfg.backgroundUtilityMode || "auto"));
      setBackgroundUtilityModel(String(cfg.backgroundUtilityModel || ""));
      setUrl(String(cfg.url || cfg.dshUrl || ""));
      setTlsInsecure(Boolean(cfg.tlsInsecure));
      setTimeoutMs(String(cfg.timeoutMs ?? 30000));
      setIdleSplitMinutes(String(cfg.idleSplitMinutes ?? 0));
      setContextBudgetTokens(String(cfg.contextBudgetTokens ?? 12000));
      setAutoEgmReview(cfg.autoEgmReview !== false);
      setApiToken("");
      setClearToken(false);

      const rawModels = Array.isArray(res?.availableModels)
        ? res.availableModels
        : Array.isArray(res?.models)
          ? res.models
          : [];
      setAvailableModels(
        rawModels
          .map((m: any) => ({
            id: String(m.id || m.modelId || ""),
            label: String(m.label || m.name || m.id || m.modelId || ""),
          }))
          .filter((m: any) => Boolean(m.id))
      );
    } catch (err: any) {
      pushToast(err?.message || "加载 AI 引擎配置失败", "error");
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    loadBootstrap(false);
  }, [loadBootstrap]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Record<string, any> = {
        executionMode,
        defaultAcpModel: defaultAcpModel.trim(),
        autoRoutingPreset,
        backgroundUtilityMode,
        backgroundUtilityModel: backgroundUtilityModel.trim(),
        tlsInsecure,
        timeoutMs: Number(timeoutMs) || 30000,
        idleSplitMinutes: Number(idleSplitMinutes) || 0,
        contextBudgetTokens: Number(contextBudgetTokens) || 12000,
        autoEgmReview,
      };
      if (url.trim()) payload.url = url.trim();
      if (clearToken) payload.clearToken = true;
      else if (apiToken.trim()) payload.apiToken = apiToken.trim();

      await apiPut("/api/agent-chat/config", payload);
      pushToast("AI 引擎与 DSH 配置已保存", "success");
      await loadBootstrap(true);
    } catch (err: any) {
      pushToast(err?.message || "保存 AI 引擎配置失败", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    setProbeMsg(null);
    try {
      const res = await apiPost<any>("/api/agent-chat/test-connection", {
        url: url.trim() || undefined,
        dshUrl: url.trim() || undefined,
        apiToken: apiToken.trim() || undefined,
        tlsInsecure,
      });
      const ok = Boolean(res?.connected || res?.ok);
      setProbeMsg({
        ok,
        text: ok ? `DSH 连接正常（${fmtLatency(res?.latencyMs ?? 0)}）` : res?.error || "DSH 连接失败",
      });
      pushToast(ok ? "DSH 连通正常" : res?.error || "DSH 连接异常", ok ? "success" : "error");
    } catch (err: any) {
      setProbeMsg({ ok: false, text: err?.message || "探测请求失败" });
      pushToast(err?.message || "探测失败", "error");
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-36 w-full rounded-xl" />
        <Skeleton className="h-44 w-full rounded-xl" />
      </div>
    );
  }

  const isLive = connection?.mode === "live" && connection?.connected;

  return (
    <form onSubmit={handleSave} className="space-y-5">
      {/* DSH Connection */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">DSH 执行引擎连接</CardTitle>
              <CardDescription>负责主机工具执行、多角色编排与 ACP 代理通信。</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={isLive ? "success" : hasToken ? "destructive" : "warning"}>
                {isLive ? `在线 · ${fmtLatency(connection.latencyMs)}` : hasToken ? "连接异常" : "未配置 / 演示"}
              </Badge>
              <Button type="button" size="xs" variant="outline" busy={testing} onClick={handleTestConnection}>
                <PlugsConnectedIcon size={13} />
                测试连接
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {probeMsg && (
            <Alert variant={probeMsg.ok ? "success" : "destructive"}>
              <AlertDescription>{probeMsg.text}</AlertDescription>
            </Alert>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ai-dsh-url">DSH 服务地址 (url)</Label>
              <Input
                id="ai-dsh-url"
                className="font-mono"
                value={url}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUrl(e.target.value)}
                placeholder="http://192.168.31.12:8765"
              />
            </div>
            <div className="space-y-1.5">
              <Label>执行协议模式 (executionMode)</Label>
              <Select value={executionMode} onValueChange={(v: any) => v && setExecutionMode(String(v))}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="dsh_role">DSH Role（推荐）</SelectItem>
                    <SelectItem value="dsh_acp">DSH ACP 直通</SelectItem>
                    <SelectItem value="local_acp">本地 ACP 池</SelectItem>
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ai-dsh-token">
                DSH API Token {hasToken ? `（当前：${tokenMask || "已托管"}）` : ""}
              </Label>
              <Input
                id="ai-dsh-token"
                type="password"
                value={apiToken}
                disabled={clearToken}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setApiToken(e.target.value)}
                placeholder={hasToken ? "留空保持不变，输入新令牌覆盖" : "输入 DSH 访问令牌"}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ai-timeout">请求超时 (timeoutMs，1000-120000)</Label>
              <Input
                id="ai-timeout"
                type="number"
                min={1000}
                max={120000}
                className="font-mono tabular-nums"
                value={timeoutMs}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTimeoutMs(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <Checkbox checked={tlsInsecure} onCheckedChange={(v) => setTlsInsecure(Boolean(v))} />
              <span>跳过自签 TLS 证书校验</span>
            </label>
            {hasToken && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={clearToken}
                  onCheckedChange={(v) => {
                    setClearToken(Boolean(v));
                    if (v) setApiToken("");
                  }}
                />
                <span>保存时清空已托管令牌</span>
              </label>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Routing & Context Budget */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">模型调度、上下文预算与协作策略</CardTitle>
          <CardDescription>控制默认 ACP 模型、路由偏好、后台边角料模型与自动评审。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ai-default-model">默认 ACP 模型 (defaultAcpModel)</Label>
              <Input
                id="ai-default-model"
                className="font-mono"
                list="ai-available-models-datalist"
                value={defaultAcpModel}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDefaultAcpModel(e.target.value)}
                placeholder="留空按智能路由自动选择"
              />
              <datalist id="ai-available-models-datalist">
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label>自动路由预设 (autoRoutingPreset)</Label>
              <Select value={autoRoutingPreset} onValueChange={(v: any) => v && setAutoRoutingPreset(String(v))}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="balanced">均衡优先 (balanced)</SelectItem>
                    <SelectItem value="speed">速度优先 (speed)</SelectItem>
                    <SelectItem value="free_first">免费额度优先 (free_first)</SelectItem>
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>后台边角料模型模式 (backgroundUtilityMode)</Label>
              <Select
                value={backgroundUtilityMode}
                onValueChange={(v: any) => v && setBackgroundUtilityMode(String(v))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="auto">自动挑选轻量模型 (auto)</SelectItem>
                    <SelectItem value="custom">手动指定模型 (custom)</SelectItem>
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ai-bg-model">后台边角料指定模型 (backgroundUtilityModel)</Label>
              <Input
                id="ai-bg-model"
                className="font-mono"
                disabled={backgroundUtilityMode !== "custom"}
                list="ai-available-models-datalist"
                value={backgroundUtilityModel}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBackgroundUtilityModel(e.target.value)}
                placeholder={backgroundUtilityMode === "custom" ? "输入模型 ID" : "当前为自动模式"}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ai-idle-split">空闲自动切分会话（分钟，0 关闭）</Label>
              <Input
                id="ai-idle-split"
                type="number"
                min={0}
                max={10080}
                className="font-mono tabular-nums"
                value={idleSplitMinutes}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setIdleSplitMinutes(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ai-ctx-budget">上下文 Token 预算 (1000-128000)</Label>
              <Input
                id="ai-ctx-budget"
                type="number"
                min={1000}
                max={128000}
                step={1000}
                className="font-mono tabular-nums"
                value={contextBudgetTokens}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setContextBudgetTokens(e.target.value)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <div className="text-xs font-semibold">自动质量评审 (autoEgmReview)</div>
              <div className="text-[11px] text-muted-foreground">
                在多角色团队协作任务中启用自动审核员进行结果复核。
              </div>
            </div>
            <Switch checked={autoEgmReview} onCheckedChange={(v) => setAutoEgmReview(Boolean(v))} />
          </div>

          <div className="flex justify-end">
            <Button type="submit" size="sm" busy={saving}>
              保存 AI 引擎配置
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}

// ============================================================================
// Tab 5: Backup & Snapshots (备份与快照)
// ============================================================================

function BackupSettingsTab() {
  const { pushToast } = useApp();
  const [loading, setLoading] = useState(true);
  const [backupData, setBackupData] = useState<any>(null);
  const [error, setError] = useState("");

  // Create Snapshot state
  const [snapLabel, setSnapLabel] = useState("");
  const [snapEncrypt, setSnapEncrypt] = useState(false);
  const [snapPassphrase, setSnapPassphrase] = useState("");
  const [creating, setCreating] = useState(false);

  // Schedule state
  const [schedEnabled, setSchedEnabled] = useState(false);
  const [schedFreq, setSchedFreq] = useState("daily");
  const [schedHour, setSchedHour] = useState("4");
  const [schedRetention, setSchedRetention] = useState("7");
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Delete snapshot confirm
  const [deleteSnapTarget, setDeleteSnapTarget] = useState<any>(null);
  const [deletingSnap, setDeletingSnap] = useState(false);

  // Preview & Restore state
  const [restoreState, setRestoreState] = useState<{
    source: "snapshot" | "upload";
    snapshotId?: string;
    fileBase64?: string;
    filename: string;
    loading: boolean;
    needsPassphrase: boolean;
    passphrase: string;
    preview: any;
    confirmed: boolean;
    restoring: boolean;
    error: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBackupStatus = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      const res = await apiGet<any>("/api/backup/status");
      setBackupData(res || {});
      const s = res?.schedule || {};
      setSchedEnabled(Boolean(s.enabled));
      setSchedFreq(["daily", "every3days", "weekly"].includes(s.frequency) ? s.frequency : "daily");
      setSchedHour(String(Number.isFinite(Number(s.hour)) ? Math.floor(Number(s.hour)) : 4));
      setSchedRetention(String(Number.isFinite(Number(s.retentionCount)) ? Math.round(Number(s.retentionCount)) : 7));
    } catch (err: any) {
      setError(err?.message || "无法加载备份中心状态");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBackupStatus(false);
  }, [loadBackupStatus]);

  function triggerDownload(snapshotId: string, filename = "") {
    const a = document.createElement("a");
    a.href = `/api/backup/snapshots/${encodeURIComponent(snapshotId)}/download`;
    if (filename) a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function handleCreateSnapshot(downloadAfter = false) {
    if (snapEncrypt && snapPassphrase.length < 4) {
      pushToast("加密口令至少需要 4 位字符", "warning");
      return;
    }
    setCreating(true);
    try {
      const payload: Record<string, any> = {};
      if (snapLabel.trim()) payload.label = snapLabel.trim();
      if (snapEncrypt) payload.passphrase = snapPassphrase;
      const res = await apiPost<any>("/api/backup/create", payload);
      setSnapLabel("");
      setSnapPassphrase("");
      setSnapEncrypt(false);
      if (downloadAfter && res?.snapshot?.id) {
        triggerDownload(res.snapshot.id, res.snapshot.filename || "");
        pushToast("快照已创建，正在下载归档", "success");
      } else {
        pushToast("全站快照已创建", "success");
      }
      await loadBackupStatus(true);
    } catch (err: any) {
      pushToast(err?.message || "创建快照失败", "error");
    } finally {
      setCreating(false);
    }
  }

  async function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    setSavingSchedule(true);
    try {
      await apiPut("/api/backup/schedule", {
        enabled: schedEnabled,
        frequency: schedFreq,
        hour: Math.min(23, Math.max(0, Number(schedHour) || 0)),
        retentionCount: Math.min(30, Math.max(1, Number(schedRetention) || 7)),
      });
      pushToast(schedEnabled ? "定时自动快照策略已启用" : "定时自动快照已暂停", "success");
      await loadBackupStatus(true);
    } catch (err: any) {
      pushToast(err?.message || "保存自动快照策略失败", "error");
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleDeleteSnapshotConfirmed() {
    if (!deleteSnapTarget) return;
    setDeletingSnap(true);
    try {
      await apiDelete(`/api/backup/snapshots/${encodeURIComponent(deleteSnapTarget.id)}`);
      pushToast("已删除本地快照", "success");
      setDeleteSnapTarget(null);
      await loadBackupStatus(true);
    } catch (err: any) {
      pushToast(err?.message || "删除快照失败", "error");
    } finally {
      setDeletingSnap(false);
    }
  }

  async function runPreview(state: NonNullable<typeof restoreState>, passOverride?: string) {
    const pass = passOverride !== undefined ? passOverride : state.passphrase;
    setRestoreState({ ...state, passphrase: pass, loading: true, error: "", preview: null, confirmed: false });
    try {
      const payload: Record<string, any> =
        state.source === "snapshot"
          ? { snapshotId: state.snapshotId }
          : { fileBase64: state.fileBase64, filename: state.filename };
      if (pass) payload.passphrase = pass;
      const res = await apiPost<any>("/api/backup/preview", payload);
      if (res?.needsPassphrase) {
        setRestoreState((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                needsPassphrase: true,
                preview: null,
                error: pass ? "解密口令不正确，请重试" : "",
              }
            : null
        );
      } else {
        setRestoreState((prev) =>
          prev ? { ...prev, loading: false, needsPassphrase: false, preview: res, error: "" } : null
        );
      }
    } catch (err: any) {
      const needsPass = Boolean(err?.data?.needsPassphrase || state.needsPassphrase);
      setRestoreState((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              needsPassphrase: needsPass,
              preview: null,
              error: err?.message || "快照校验失败",
            }
          : null
      );
    }
  }

  async function handleUploadFile(file: File) {
    if (file.size > 64 * 1024 * 1024) {
      pushToast("快照文件超出 64 MB 限制", "warning");
      return;
    }
    try {
      const fileBase64 = await readFileAsBase64(file);
      const init = {
        source: "upload" as const,
        fileBase64,
        filename: file.name,
        loading: true,
        needsPassphrase: false,
        passphrase: "",
        preview: null,
        confirmed: false,
        restoring: false,
        error: "",
      };
      await runPreview(init);
    } catch (err: any) {
      pushToast(err?.message || "读取文件失败", "error");
    }
  }

  async function handleExecuteRestore() {
    if (!restoreState || !restoreState.preview || !restoreState.confirmed) return;
    setRestoreState((prev) => (prev ? { ...prev, restoring: true, error: "" } : null));
    try {
      const payload: Record<string, any> =
        restoreState.source === "snapshot"
          ? { snapshotId: restoreState.snapshotId, confirmRestore: true }
          : { fileBase64: restoreState.fileBase64, filename: restoreState.filename, confirmRestore: true };
      if (restoreState.passphrase) payload.passphrase = restoreState.passphrase;
      await apiPost("/api/backup/restore", payload);
      pushToast("安全恢复已完成（已自动生成恢复前保护快照），即将刷新页面…", "success");
      window.setTimeout(() => window.location.reload(), 1200);
    } catch (err: any) {
      setRestoreState((prev) =>
        prev ? { ...prev, restoring: false, error: err?.message || "恢复失败，当前数据未被破坏" } : null
      );
      pushToast(err?.message || "快照恢复失败", "error");
    }
  }

  async function handleExportConfig() {
    try {
      const exported = await apiGet<any>("/api/export-config");
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = `kuro-hub-config-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      pushToast("已导出脱敏配置 JSON", "success");
    } catch (err: any) {
      pushToast(err?.message || "导出配置失败", "error");
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-44 w-full rounded-xl" />
      </div>
    );
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <WarningCircleIcon size={16} />
        <AlertTitle>备份中心加载失败</AlertTitle>
        <AlertDescription className="flex items-center justify-between gap-2">
          <span>{error}</span>
          <Button size="sm" variant="outline" onClick={() => loadBackupStatus(false)}>
            重试
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const fp = backupData?.footprint || {};
  const counts = fp.counts || {};
  const sched = backupData?.schedule || {};
  const snapshots: any[] = Array.isArray(backupData?.snapshots) ? backupData.snapshots : [];

  return (
    <div className="space-y-5">
      {/* Footprint Metrics */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">总数据体积</div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">{fmtBytes(fp.totalBytes)}</div>
          <div className="font-mono text-[11px] text-muted-foreground">主库 {fmtBytes(fp.dbBytes)}</div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">AI 会话与消息</div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">
            {Number(counts.chatRooms) || 0} / {Number(counts.chatMessages) || 0}
          </div>
          <div className="text-[11px] text-muted-foreground">房间 / 消息数</div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">长期记忆</div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">
            {Number(counts.memories) || 0} 条
          </div>
          <div className="text-[11px] text-muted-foreground">已持久化记忆</div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">本地快照</div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">{snapshots.length} 份</div>
          <div className="font-mono text-[11px] text-muted-foreground">
            附件 {fmtBytes((Number(fp.attachmentsBytes) || 0) + (Number(fp.artifactsBytes) || 0))}
          </div>
        </div>
      </div>

      {/* Create Manual Snapshot */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">创建手动快照</CardTitle>
          <CardDescription>打包核心数据库、插件隔离库与附件，可选口令加密生成 .kurobak 归档。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Input
              className="min-w-48 flex-1"
              value={snapLabel}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSnapLabel(e.target.value)}
              placeholder="备注标签（可选，例如：升级前备份）"
              maxLength={80}
            />
            <Button size="sm" busy={creating} onClick={() => handleCreateSnapshot(false)}>
              立即创建快照
            </Button>
            <Button size="sm" variant="outline" busy={creating} onClick={() => handleCreateSnapshot(true)}>
              <DownloadSimpleIcon size={14} />
              创建并下载
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <Checkbox
                checked={snapEncrypt}
                onCheckedChange={(v) => {
                  setSnapEncrypt(Boolean(v));
                  if (!v) setSnapPassphrase("");
                }}
              />
              <span>口令加密 (.kurobak)</span>
            </label>
            {snapEncrypt && (
              <Input
                size="sm"
                type="password"
                className="w-64"
                value={snapPassphrase}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSnapPassphrase(e.target.value)}
                placeholder="输入加密口令（至少 4 位）"
              />
            )}
          </div>
        </CardContent>
      </Card>

      {/* Auto-Backup Schedule */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">定时自动快照策略</CardTitle>
              <CardDescription>
                上次执行：{sched.lastAutoBackupAt ? fmtDate(sched.lastAutoBackupAt) : "尚未执行"}
                {sched.enabled && sched.nextRunAt ? ` · 下次预计：${fmtRelative(sched.nextRunAt)}` : ""}
              </CardDescription>
            </div>
            <Switch checked={schedEnabled} onCheckedChange={(v) => setSchedEnabled(Boolean(v))} />
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveSchedule} className="flex flex-wrap items-end gap-3">
            <div className="w-36 space-y-1">
              <Label className="text-xs">频率</Label>
              <Select value={schedFreq} onValueChange={(v: any) => v && setSchedFreq(String(v))}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="daily">每天</SelectItem>
                    <SelectItem value="every3days">每 3 天</SelectItem>
                    <SelectItem value="weekly">每周</SelectItem>
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
            <div className="w-28 space-y-1">
              <Label className="text-xs">执行时刻</Label>
              <Select value={schedHour} onValueChange={(v: any) => v && setSchedHour(String(v))}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    {Array.from({ length: 24 }, (_, h) => (
                      <SelectItem key={h} value={String(h)}>
                        {String(h).padStart(2, "0")}:00
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
            <div className="w-28 space-y-1">
              <Label htmlFor="bk-ret" className="text-xs">
                保留份数 (1-30)
              </Label>
              <Input
                id="bk-ret"
                type="number"
                min={1}
                max={30}
                className="font-mono tabular-nums"
                value={schedRetention}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSchedRetention(e.target.value)}
              />
            </div>
            <Button type="submit" size="sm" variant="secondary" busy={savingSchedule}>
              保存策略
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Restore Preview Inline Card */}
      {restoreState && (
        <Card className="border-primary/40">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CardTitle className="text-sm">安全恢复预览与确认</CardTitle>
                <Badge variant="info">{restoreState.source === "upload" ? "上传文件" : "本地快照"}</Badge>
              </div>
              <Button
                size="xs"
                variant="ghost"
                disabled={restoreState.restoring}
                onClick={() => setRestoreState(null)}
              >
                关闭
              </Button>
            </div>
            <CardDescription className="font-mono text-xs">{restoreState.filename}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {restoreState.loading ? (
              <p className="text-xs text-muted-foreground">正在校验快照完整性与清单…</p>
            ) : restoreState.needsPassphrase ? (
              <div className="space-y-2.5">
                {restoreState.error && (
                  <Alert variant="destructive">
                    <AlertDescription>{restoreState.error}</AlertDescription>
                  </Alert>
                )}
                <div className="flex gap-2">
                  <Input
                    type="password"
                    value={restoreState.passphrase}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setRestoreState((prev) => (prev ? { ...prev, passphrase: e.target.value } : null))
                    }
                    placeholder="输入该加密快照的解密口令"
                  />
                  <Button size="sm" onClick={() => runPreview(restoreState, restoreState.passphrase)}>
                    解密并校验
                  </Button>
                </div>
              </div>
            ) : restoreState.error && !restoreState.preview ? (
              <Alert variant="destructive">
                <AlertDescription>{restoreState.error}</AlertDescription>
              </Alert>
            ) : restoreState.preview ? (
              <>
                <DataList>
                  <DataListItem>
                    <DataListLabel>拍摄时间</DataListLabel>
                    <DataListValue className="font-mono text-xs">
                      {fmtDate(restoreState.preview.manifest?.createdAt || restoreState.preview.meta?.createdAt)}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>归档体积</DataListLabel>
                    <DataListValue className="font-mono text-xs tabular-nums">
                      {fmtBytes(restoreState.preview.sizeBytes)}
                    </DataListValue>
                  </DataListItem>
                  {restoreState.preview.sha256 && (
                    <DataListItem>
                      <DataListLabel>SHA-256</DataListLabel>
                      <DataListValue className="font-mono text-xs">
                        {String(restoreState.preview.sha256).slice(0, 20)}…
                      </DataListValue>
                    </DataListItem>
                  )}
                </DataList>
                <Alert variant="warning">
                  <AlertDescription className="text-xs">
                    执行恢复前，系统会自动为当前数据拍摄一份「恢复前保护快照」，随时可回滚。
                  </AlertDescription>
                </Alert>
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <Checkbox
                    checked={restoreState.confirmed}
                    disabled={restoreState.restoring}
                    onCheckedChange={(v) =>
                      setRestoreState((prev) => (prev ? { ...prev, confirmed: Boolean(v) } : null))
                    }
                  />
                  <span>我已核对快照内容，确认覆盖当前全站数据</span>
                </label>
                <div className="flex justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={restoreState.restoring}
                    onClick={() => setRestoreState(null)}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    busy={restoreState.restoring}
                    disabled={!restoreState.confirmed}
                    onClick={handleExecuteRestore}
                  >
                    确认安全恢复
                  </Button>
                </div>
              </>
            ) : null}
          </CardContent>
        </Card>
      )}

      {/* Snapshots History + Upload Restore */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm">本地快照历史 ({snapshots.length})</CardTitle>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".tar.gz,.tgz,.kurobak,.gz"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) handleUploadFile(file);
                }}
              />
              <Button size="xs" variant="outline" onClick={() => fileInputRef.current?.click()}>
                <UploadSimpleIcon size={13} />
                上传快照恢复
              </Button>
              <Button size="xs" variant="outline" onClick={handleExportConfig}>
                <DownloadSimpleIcon size={13} />
                导出脱敏配置 JSON
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {snapshots.length === 0 ? (
            <div className="py-8">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂无本地快照</EmptyTitle>
                  <EmptyDescription>点击上方「立即创建快照」或上传本地备份文件恢复。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {snapshots.map((snap) => (
                <div key={snap.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={snap.kind === "pre_restore" ? "warning" : "secondary"}>
                        {snap.kind === "auto" ? "定时" : snap.kind === "pre_restore" ? "恢复前保护" : "手动"}
                      </Badge>
                      {snap.encrypted && <Badge variant="info">加密</Badge>}
                      <span className="truncate text-sm font-medium">{snap.label || snap.filename || snap.id}</span>
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {fmtDate(snap.createdAt)} · {fmtBytes(snap.sizeBytes)}
                      {snap.sha256 ? ` · SHA ${String(snap.sha256).slice(0, 10)}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => triggerDownload(snap.id, snap.filename || "")}
                    >
                      下载
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        runPreview({
                          source: "snapshot",
                          snapshotId: snap.id,
                          filename: snap.filename || snap.label || snap.id,
                          loading: true,
                          needsPassphrase: false,
                          passphrase: "",
                          preview: null,
                          confirmed: false,
                          restoring: false,
                          error: "",
                        })
                      }
                    >
                      恢复预览
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      className="text-destructive"
                      onClick={() => setDeleteSnapTarget(snap)}
                      aria-label="删除快照"
                    >
                      <TrashIcon size={13} />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={Boolean(deleteSnapTarget)} onOpenChange={(o) => !o && setDeleteSnapTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除本地快照？</AlertDialogTitle>
            <AlertDialogDescription>
              将永久删除快照「{deleteSnapTarget?.label || deleteSnapTarget?.filename}」，无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={deletingSnap} onClick={handleDeleteSnapshotConfirmed}>
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ============================================================================
// Main Export: SettingsModal
// ============================================================================

export function SettingsModal() {
  const { settingsOpen, settingsTab, openSettings, closeSettings, navigate } = useApp();
  const activeTab = normalizeSettingsTab(settingsTab);
  const currentMeta = SETTINGS_NAV.find((n) => n.id === activeTab) || SETTINGS_NAV[0];

  function handleGoPlugins(pluginId?: string) {
    closeSettings();
    navigate("plugins", pluginId ? { pluginId } : undefined);
  }

  return (
    <Dialog
      open={settingsOpen}
      onOpenChange={(open) => {
        if (!open) closeSettings();
      }}
    >
      <DialogContent
        size="xl"
        className="flex h-[min(86vh,780px)] w-[min(96vw,1040px)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-[1040px]"
      >
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Vertical Navigation Sidebar */}
          <aside className="flex shrink-0 flex-col border-b border-border bg-sidebar md:w-56 md:border-r md:border-b-0">
            <div className="px-4 py-4">
              <DialogTitle className="text-sm font-semibold tracking-tight text-sidebar-foreground">
                系统设置
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-[11px] text-muted-foreground">
                Kuro Hub 全局控制中心
              </DialogDescription>
            </div>
            <Separator />
            <nav
              className="flex gap-1 overflow-x-auto p-2 md:flex-col md:overflow-x-visible"
              aria-label="系统设置导航"
            >
              {SETTINGS_NAV.map((item) => {
                const Icon = item.icon;
                const isActive = item.id === activeTab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openSettings(item.id)}
                    className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                      isActive
                        ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-2xs"
                        : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
                    }`}
                  >
                    <Icon size={16} weight={isActive ? "duotone" : "regular"} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>

          {/* Right Scrollable Content Pane */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            <div className="border-b border-border px-6 py-4 pr-12">
              <h2 className="text-base font-semibold tracking-tight text-foreground">{currentMeta.label}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{currentMeta.desc}</p>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="p-6">
                {activeTab === "general" && <GeneralSettingsTab onGoPlugins={handleGoPlugins} />}
                {activeTab === "account" && <AccountSettingsTab />}
                {activeTab === "model-gateway" && <ModelGatewaySettingsTab />}
                {activeTab === "ai-engine" && <AiEngineSettingsTab />}
                {activeTab === "backup" && <BackupSettingsTab />}
              </div>
            </ScrollArea>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
