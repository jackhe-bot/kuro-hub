import React, { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { fmtDate, fmtRelative } from "@/lib/format";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Progress,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectList,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";
import {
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
  ChartBarIcon,
  CpuIcon,
  GearIcon,
  LightningIcon,
  PlayIcon,
  PlugsConnectedIcon,
  SparkleIcon,
  StarIcon,
  WarningIcon,
} from "@phosphor-icons/react";

type UsageMode = "quotas" | "engine";
type PeriodDays = 7 | 30 | 90;

interface DailyBarItem {
  date: string;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  requests: number;
}

interface ModelUsageRow {
  modelId: string;
  providerId?: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
}

interface RoleUsageRow {
  roleId: string;
  roleName: string;
  requests: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

function fmtTokens(n?: number | null): string {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtCurrency(amount?: number | null, currency = "USD"): string {
  const num = Number(amount);
  if (!Number.isFinite(num)) return "—";
  const cur = String(currency || "USD").trim().toUpperCase();
  if (cur === "%") return `${num.toFixed(1).replace(/\.0$/, "")}%`;
  const abs = Math.abs(num);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  const formatted = num.toFixed(digits);
  if (cur === "USD" || cur === "$") return `$${formatted}`;
  if (cur === "CNY" || cur === "RMB" || cur === "¥") return `¥${formatted}`;
  return `${formatted} ${cur}`;
}

function fmtPct(val?: number | null): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return "—";
  const clamped = Math.max(0, Math.min(100, n));
  return `${clamped.toFixed(1).replace(/\.0$/, "")}%`;
}

function formatResetCountdown(resetVal?: string | number | null): string {
  if (resetVal == null || resetVal === "") return "";
  let ts = NaN;
  if (typeof resetVal === "number") {
    ts = resetVal < 1e12 ? resetVal * 1000 : resetVal;
  } else if (/^\d+(\.\d+)?$/.test(String(resetVal).trim())) {
    const n = Number(resetVal);
    ts = n < 1e12 ? n * 1000 : n;
  } else {
    ts = Date.parse(String(resetVal));
  }
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.floor((ts - Date.now()) / 1000);
  if (diffSec <= 0) return "即将重置";
  const d = Math.floor(diffSec / 86400);
  const h = Math.floor((diffSec % 86400) / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  if (d >= 1) return `${d}天${h > 0 ? `${h}小时` : ""}后重置`;
  if (h >= 1) return `${h}小时${m > 0 ? `${m}分` : ""}后重置`;
  return `${Math.max(1, m)}分钟后重置`;
}

function protocolShortName(proto?: string): string {
  const p = String(proto || "openai-chat").toLowerCase();
  if (p === "openai-chat") return "OpenAI Chat";
  if (p === "openai-responses") return "OpenAI Responses";
  if (p === "openai-codex-oauth") return "Codex OAuth";
  if (p === "anthropic-messages") return "Anthropic";
  if (p === "gemini-native") return "Gemini Native";
  if (p === "ollama-native") return "Ollama";
  return p;
}

function quotaModeLabel(mode?: string): string {
  switch (mode) {
    case "provider-balance-api":
      return "官方余额 API";
    case "gateway-admin-api":
      return "网关管理额度";
    case "custom-http-quota":
      return "自定义 HTTP";
    case "extension-hook":
      return "扩展 Hook";
    default:
      return "本地计量";
  }
}

function statusBadgeMeta(status?: string): {
  label: string;
  variant: "success" | "warning" | "destructive";
} {
  if (status === "exhausted") return { label: "已耗尽", variant: "destructive" };
  if (status === "warning") return { label: "接近上限", variant: "warning" };
  if (status === "degraded") return { label: "查询降级", variant: "warning" };
  return { label: "正常", variant: "success" };
}

function progressToneFromUsedPct(
  usedPct: number,
  status?: string
): "default" | "success" | "warning" | "destructive" {
  if (status === "exhausted" || usedPct >= 95) return "destructive";
  if (status === "warning" || usedPct >= 80) return "warning";
  return "success";
}

function progressToneFromRemainingPct(remainingPct: number): "success" | "warning" | "destructive" {
  if (remainingPct <= 10) return "destructive";
  if (remainingPct <= 25) return "warning";
  return "success";
}

function DailyTokenBarChart({
  data,
  days,
}: {
  data: DailyBarItem[];
  days: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const normalized = useMemo(
    () =>
      data.map((d) => ({
        date: String(d.date || ""),
        totalTokens: Math.max(0, Number(d.totalTokens || 0)),
        promptTokens: Math.max(0, Number(d.promptTokens || 0)),
        completionTokens: Math.max(0, Number(d.completionTokens || 0)),
        cachedTokens: Math.max(0, Number(d.cachedTokens || 0)),
        requests: Math.max(0, Number(d.requests || 0)),
      })),
    [data]
  );

  const maxVal = useMemo(() => {
    const m = normalized.reduce((acc, d) => Math.max(acc, d.totalTokens), 0);
    return m > 0 ? m : 1;
  }, [normalized]);

  const hovered = hoverIdx !== null ? normalized[hoverIdx] : null;

  const svgW = 720;
  const svgH = 210;
  const padL = 52;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const count = Math.max(1, normalized.length);
  const step = plotW / count;
  const barW = Math.max(4, Math.min(28, step * 0.62));

  const yTicks = [0, 0.33, 0.66, 1].map((frac) => ({
    val: maxVal * frac,
    y: padT + plotH * (1 - frac),
  }));

  const labelInterval = count <= 10 ? 1 : count <= 35 ? 5 : 15;

  return (
    <SectionCard
      title={`近 ${days} 天每日 Token 趋势`}
      description={
        <span className="font-mono tabular-nums">
          {hovered
            ? `${hovered.date} · 总计 ${fmtTokens(hovered.totalTokens)} tok（输入 ${fmtTokens(hovered.promptTokens)} / 输出 ${fmtTokens(hovered.completionTokens)}）· ${hovered.requests} 次请求`
            : "悬停任意柱体查看当日输入/输出与请求详情"}
        </span>
      }
      action={
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs bg-foreground/85" />
            总 Token
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs bg-foreground/35" />
            缓存命中
          </span>
        </div>
      }
    >
      {normalized.length === 0 ? (
        <div className="border-b border-border py-8 text-center text-xs text-muted-foreground">
          近 {days} 天暂无每日 Token 记录
        </div>
      ) : (
        <div className="w-full overflow-x-auto border-b border-border pb-2">
          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="h-48 w-full min-w-[520px]"
            role="img"
            aria-label={`近 ${days} 天每日 Token 消耗柱状图`}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {yTicks.map((t, idx) => (
              <g key={idx}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={svgW - padR}
                  y2={t.y}
                  stroke="var(--border)"
                  strokeDasharray={idx === 0 ? undefined : "3 3"}
                />
                <text
                  x={padL - 8}
                  y={t.y + 3.5}
                  textAnchor="end"
                  fill="var(--muted-foreground)"
                  fontSize="10"
                  className="font-mono"
                >
                  {fmtTokens(t.val)}
                </text>
              </g>
            ))}

            {normalized.map((d, idx) => {
              const cx = padL + idx * step + step / 2;
              const x = cx - barW / 2;
              const h = d.totalTokens > 0 ? Math.max(2, (d.totalTokens / maxVal) * plotH) : 0;
              const y = padT + plotH - h;
              const cacheH =
                d.cachedTokens > 0
                  ? Math.min(h, Math.max(2, (d.cachedTokens / maxVal) * plotH))
                  : 0;
              const isActive = hoverIdx === idx;
              const showXLabel = idx % labelInterval === 0 || idx === normalized.length - 1;

              return (
                <g
                  key={`${d.date}-${idx}`}
                  onMouseEnter={() => setHoverIdx(idx)}
                  className="cursor-pointer"
                >
                  <rect
                    x={padL + idx * step}
                    y={padT}
                    width={step}
                    height={plotH}
                    fill={isActive ? "var(--accent)" : "transparent"}
                    opacity={isActive ? 0.45 : 0}
                    rx={4}
                  />
                  {h > 0 && (
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={h}
                      rx={3}
                      fill={isActive ? "var(--primary)" : "var(--chart-1)"}
                      opacity={hoverIdx !== null && !isActive ? 0.55 : 0.9}
                    />
                  )}
                  {cacheH > 0 && (
                    <rect
                      x={x}
                      y={padT + plotH - cacheH}
                      width={barW}
                      height={cacheH}
                      rx={2}
                      fill="var(--chart-2)"
                    />
                  )}
                  {showXLabel && (
                    <text
                      x={cx}
                      y={svgH - 8}
                      textAnchor="middle"
                      fill="var(--muted-foreground)"
                      fontSize="10"
                      className="font-mono"
                    >
                      {d.date.length >= 10 ? d.date.slice(5) : d.date}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </SectionCard>
  );
}

export function AgentUsageView() {
  const { openSettings, pushToast } = useApp();

  const [activeMode, setActiveMode] = useState<UsageMode>("quotas");
  const [days, setDays] = useState<PeriodDays>(30);

  // Tab 1: Multi-protocol Quota Wall
  const [quotaData, setQuotaData] = useState<any>(null);
  const [quotaLoading, setQuotaLoading] = useState(true);
  const [quotaRefreshing, setQuotaRefreshing] = useState(false);
  const [quotaError, setQuotaError] = useState("");
  const [modelSortBy, setModelSortBy] = useState<"tokens" | "requests">("tokens");

  // Tab 2: Engine Models & Quota Overview
  const [engineData, setEngineData] = useState<any>(null);
  const [engineLoading, setEngineLoading] = useState(false);
  const [engineError, setEngineError] = useState("");
  const [geminiRefreshing, setGeminiRefreshing] = useState(false);
  const [gatewayProbing, setGatewayProbing] = useState(false);
  const [gatewayProbe, setGatewayProbe] = useState<any>(null);
  const [modelActionBusy, setModelActionBusy] = useState("");
  const [resumingTid, setResumingTid] = useState("");
  const [hideDisabledModels, setHideDisabledModels] = useState(false);

  const fetchQuotas = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setQuotaRefreshing(true);
      else setQuotaLoading(true);
      setQuotaError("");
      try {
        const res = await apiGet<any>(
          `/api/model-gateway/quotas?days=${days}&refresh=${forceRefresh ? "1" : "0"}`
        );
        setQuotaData(res || {});
        if (forceRefresh) {
          pushToast("已刷新多协议实时额度", "success");
        }
      } catch (err: any) {
        const msg = err?.message || "加载多协议额度墙失败";
        setQuotaError(msg);
        if (forceRefresh) pushToast(msg, "error");
      } finally {
        setQuotaLoading(false);
        setQuotaRefreshing(false);
      }
    },
    [days, pushToast]
  );

  const fetchEngineUsage = useCallback(
    async (forceRefresh = false, silent = false) => {
      if (!silent) setEngineLoading(true);
      setEngineError("");
      try {
        const res = await apiGet<any>(
          `/api/agent-chat/usage?days=${days}&refresh=${forceRefresh ? "1" : "0"}`
        );
        setEngineData(res || {});
        if (forceRefresh && !silent) {
          pushToast("已刷新引擎模型与配额总览", "success");
        }
      } catch (err: any) {
        const msg = err?.message || "加载引擎模型与配额总览失败";
        setEngineError(msg);
        if (!silent) pushToast(msg, "error");
      } finally {
        setEngineLoading(false);
      }
    },
    [days, pushToast]
  );

  useEffect(() => {
    if (activeMode === "quotas") {
      fetchQuotas(false);
    } else {
      fetchEngineUsage(false, false);
    }
  }, [activeMode, days, fetchQuotas, fetchEngineUsage]);

  // Engine actions
  async function handleRefreshGeminiQuota() {
    if (geminiRefreshing) return;
    setGeminiRefreshing(true);
    try {
      const res = await apiPost<any>("/api/agent-chat/usage/refresh-gemini-quota", {});
      if (res?.cooldownBlocked) {
        pushToast(`防风控冷却中，请 ${res.cooldownRemainingSec} 秒后再试`, "warning");
      } else if (res?.ok) {
        pushToast("已刷新 Gemini 官方实时额度", "success");
      } else {
        pushToast(res?.quota?.reason || "当前暂无法查询官方额度", "default");
      }
      await fetchEngineUsage(false, true);
    } catch (err: any) {
      pushToast(err?.message || "刷新 Gemini 官方额度失败", "error");
    } finally {
      setGeminiRefreshing(false);
    }
  }

  async function handleProbeGateway() {
    if (gatewayProbing) return;
    setGatewayProbing(true);
    try {
      const res = await apiPost<any>("/api/agent-chat/usage/probe-gateway", {});
      setGatewayProbe(res);
      if (res?.ok) {
        pushToast(
          `模型网关可达 (${res.latencyMs}ms${res.modelCount ? ` · ${res.modelCount} 个模型` : ""})`,
          "success"
        );
      } else {
        pushToast(res?.error || "模型网关探测失败", "warning");
      }
      await fetchEngineUsage(false, true);
    } catch (err: any) {
      pushToast(err?.message || "探测网关失败", "error");
    } finally {
      setGatewayProbing(false);
    }
  }

  async function handleSetDefaultModel(model: string, roleId = "") {
    if (!model) return;
    const key = roleId ? `role:${roleId}` : "global";
    setModelActionBusy(key);
    try {
      await apiPost("/api/agent-chat/usage/set-default-model", {
        model,
        ...(roleId ? { roleId } : {}),
      });
      pushToast(
        roleId ? `已将角色默认模型更新为 ${model}` : `已将全局默认模型设为 ${model}`,
        "success"
      );
      await fetchEngineUsage(false, true);
    } catch (err: any) {
      pushToast(err?.message || "设置默认模型失败", "error");
    } finally {
      setModelActionBusy("");
    }
  }

  async function handleToggleModel(modelId: string, enabled: boolean) {
    if (!modelId) return;
    setModelActionBusy(`toggle:${modelId}`);
    try {
      const res = await apiPost<any>("/api/agent-chat/models/toggle", {
        modelId,
        enabled,
      });
      setEngineData((prev: any) => {
        if (!prev) return prev;
        const nextCatalog = Array.isArray(res?.managedModels)
          ? res.managedModels
          : Array.isArray(res?.catalog)
            ? res.catalog
            : (Array.isArray(prev.catalog) ? prev.catalog : []).map((m: any) =>
                m.id === modelId
                  ? { ...m, enabled, disabled: !enabled, userDisabled: !enabled, available: enabled }
                  : m
              );
        return { ...prev, catalog: nextCatalog, ...(res?.config ? { config: res.config } : {}) };
      });
      pushToast(enabled ? `已启用模型 ${modelId}` : `已停用模型 ${modelId}`, "success");
    } catch (err: any) {
      pushToast(err?.message || "切换模型状态失败", "error");
    } finally {
      setModelActionBusy("");
    }
  }

  async function handleResumeQuotaTask(tid: string) {
    if (!tid || resumingTid) return;
    setResumingTid(tid);
    try {
      await apiPost(`/api/agent-chat/usage/resume-quota/${encodeURIComponent(tid)}`, {});
      pushToast("已提交恢复受限任务", "success");
      await fetchEngineUsage(false, true);
    } catch (err: any) {
      pushToast(err?.message || "恢复受限任务失败", "error");
    } finally {
      setResumingTid("");
    }
  }

  // Derived data for Tab 1 (Quotas)
  const quotaSummary = quotaData?.summary || {};
  const providers: any[] = Array.isArray(quotaData?.providers) ? quotaData.providers : [];
  const extensions: any[] = Array.isArray(quotaData?.extensions) ? quotaData.extensions : [];
  const quotaByDay: DailyBarItem[] = Array.isArray(quotaData?.breakdown?.byDay)
    ? quotaData.breakdown.byDay
    : [];
  const quotaByModel: ModelUsageRow[] = useMemo(() => {
    const raw: any[] = Array.isArray(quotaData?.breakdown?.byModel)
      ? quotaData.breakdown.byModel
      : [];
    return raw
      .map((m) => ({
        modelId: String(m?.modelId || "unknown"),
        providerId: String(m?.providerId || ""),
        requests: Math.max(0, Number(m?.requests || 0)),
        promptTokens: Math.max(0, Number(m?.promptTokens || 0)),
        completionTokens: Math.max(0, Number(m?.completionTokens || 0)),
        totalTokens: Math.max(0, Number(m?.totalTokens || 0)),
        cachedTokens: Math.max(0, Number(m?.cachedTokens || 0)),
        estimatedCostUsd: Math.max(0, Number(m?.estimatedCostUsd || 0)),
      }))
      .sort((a, b) =>
        modelSortBy === "requests"
          ? b.requests - a.requests || b.totalTokens - a.totalTokens
          : b.totalTokens - a.totalTokens || b.requests - a.requests
      );
  }, [quotaData, modelSortBy]);

  const quotaByRole: RoleUsageRow[] = useMemo(() => {
    const raw: any[] = Array.isArray(quotaData?.breakdown?.byRole)
      ? quotaData.breakdown.byRole
      : [];
    return raw
      .map((r) => ({
        roleId: String(r?.roleId || "default"),
        roleName: String(r?.roleName || r?.roleId || "默认角色"),
        requests: Math.max(0, Number(r?.requests || 0)),
        totalTokens: Math.max(0, Number(r?.totalTokens || 0)),
        estimatedCostUsd: Math.max(0, Number(r?.estimatedCostUsd || 0)),
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);
  }, [quotaData]);

  const todayTokens = useMemo(() => {
    if (
      quotaSummary.todayTokens !== undefined &&
      quotaSummary.todayTokens !== null &&
      Number.isFinite(Number(quotaSummary.todayTokens))
    ) {
      return Number(quotaSummary.todayTokens);
    }
    return providers.reduce((s, p) => s + (Number(p?.localUsage?.todayTokens) || 0), 0);
  }, [quotaSummary, providers]);

  const todayCostUsd = useMemo(() => {
    if (
      quotaSummary.todayCostUsd !== undefined &&
      quotaSummary.todayCostUsd !== null &&
      Number.isFinite(Number(quotaSummary.todayCostUsd))
    ) {
      return Number(quotaSummary.todayCostUsd);
    }
    return providers.reduce((s, p) => s + (Number(p?.localUsage?.todayCostUsd) || 0), 0);
  }, [quotaSummary, providers]);

  // Derived data for Tab 2 (Engine)
  const engineCatalog: any[] = Array.isArray(engineData?.catalog) ? engineData.catalog : [];
  const engineRoles: any[] = Array.isArray(engineData?.roles) ? engineData.roles : [];
  const quotaTasks: any[] = Array.isArray(engineData?.quotaLimitedTasks)
    ? engineData.quotaLimitedTasks
    : [];
  const currentDefaultModel = String(engineData?.config?.defaultAcpModel || "").trim();

  const engineDaily: DailyBarItem[] = useMemo(() => {
    const raw: any[] = Array.isArray(engineData?.gatewayUsage?.daily)
      ? engineData.gatewayUsage.daily
      : [];
    return raw.map((d) => ({
      date: String(d?.date || d?.day || ""),
      totalTokens: Math.max(0, Number(d?.totalTokens || d?.tokens || 0)),
      promptTokens: Math.max(0, Number(d?.inputTokens || d?.promptTokens || 0)),
      completionTokens: Math.max(0, Number(d?.outputTokens || d?.completionTokens || 0)),
      cachedTokens: Math.max(0, Number(d?.cachedTokens || 0)),
      requests: Math.max(0, Number(d?.requests || 0)),
    }));
  }, [engineData]);

  const engineProviderQuotas: any[] = Array.isArray(engineData?.providerQuotas)
    ? engineData.providerQuotas
    : [];
  const agFamily = engineProviderQuotas.find((f) => f.family === "gemini") || {};
  const cdxFamily = engineProviderQuotas.find((f) => f.family === "codex") || {};
  const dsFamily = engineProviderQuotas.find((f) => f.family === "deepseek") || {};
  const geminiQuota = engineData?.geminiQuota || agFamily.officialQuota || {};
  const gptQuota = engineData?.gptQuota || cdxFamily.gptQuota || null;
  const geminiCooldownSec = Number(geminiQuota?.cooldownRemainingSec || 0);

  const agTiles = useMemo(() => {
    const tiles: Array<{ title: string; windowLabel: string; remainingPct: number; reset: string }> = [];
    const groups = Array.isArray(geminiQuota?.groups) ? geminiQuota.groups : [];
    if (groups.length > 0) {
      for (const g of groups) {
        const title = String(g?.label || g?.name || "Antigravity");
        if (g.fiveHour) {
          tiles.push({
            title,
            windowLabel: "5 小时窗口",
            remainingPct: Number(g.fiveHour.remainingPct ?? g.fiveHour.remainingPercent ?? 0),
            reset: formatResetCountdown(g.fiveHour.resetAt || g.fiveHour.resetAtUtc) || g.fiveHour.resetLabel || "",
          });
        }
        if (g.weekly) {
          tiles.push({
            title,
            windowLabel: "周额度",
            remainingPct: Number(g.weekly.remainingPct ?? g.weekly.remainingPercent ?? 0),
            reset: formatResetCountdown(g.weekly.resetAt || g.weekly.resetAtUtc) || g.weekly.resetLabel || "",
          });
        }
        if (!g.fiveHour && !g.weekly) {
          tiles.push({
            title,
            windowLabel: g.windowLabel || "配额窗口",
            remainingPct: Number(g.remainingPct ?? g.remainingPercent ?? 0),
            reset: formatResetCountdown(g.resetAt || g.resetAtUtc) || g.resetLabel || "",
          });
        }
      }
    } else {
      if (geminiQuota?.fiveHour) {
        tiles.push({
          title: "Gemini Models",
          windowLabel: "5 小时窗口",
          remainingPct: Number(geminiQuota.fiveHour.remainingPct ?? geminiQuota.fiveHour.remainingPercent ?? 0),
          reset: formatResetCountdown(geminiQuota.fiveHour.resetAt || geminiQuota.fiveHour.resetAtUtc),
        });
      }
      if (geminiQuota?.weekly) {
        tiles.push({
          title: "Gemini Models",
          windowLabel: "周额度",
          remainingPct: Number(geminiQuota.weekly.remainingPct ?? geminiQuota.weekly.remainingPercent ?? 0),
          reset: formatResetCountdown(geminiQuota.weekly.resetAt || geminiQuota.weekly.resetAtUtc),
        });
      }
    }
    return tiles;
  }, [geminiQuota]);

  const codexTiles = useMemo(() => {
    const windows = Array.isArray(gptQuota?.windows) ? gptQuota.windows : [];
    return windows.map((w: any) => {
      const rem =
        w.remainingPercent != null
          ? Number(w.remainingPercent)
          : w.remainingPct != null
            ? Number(w.remainingPct)
            : w.usedPercent != null
              ? Math.max(0, 100 - Number(w.usedPercent))
              : 0;
      return {
        title: String(w.group || "Codex 订阅窗口"),
        windowLabel: String(w.windowLabel || w.label || "周期额度"),
        remainingPct: rem,
        reset: formatResetCountdown(w.resetAt) || w.resetLabel || "",
      };
    });
  }, [gptQuota]);

  const deepseekBalanceText = useMemo(() => {
    const raw = engineData?.deepseekBalance ?? dsFamily?.balance ?? null;
    if (!raw) return "";
    if (typeof raw === "string") return raw;
    if (typeof raw === "number") return fmtCurrency(raw, "CNY");
    if (raw.total_balance != null) return fmtCurrency(Number(raw.total_balance), raw.currency || "CNY");
    if (raw.balance != null) return fmtCurrency(Number(raw.balance), raw.currency || "CNY");
    if (raw.remaining != null) return fmtCurrency(Number(raw.remaining), raw.currency || "CNY");
    return "";
  }, [engineData, dsFamily]);

  const filteredCatalog = useMemo(() => {
    return engineCatalog.filter((m) => {
      const enabled = !(m.disabled || m.userDisabled || m.enabled === false);
      if (hideDisabledModels && !enabled) return false;
      return true;
    });
  }, [engineCatalog, hideDisabledModels]);

  const enabledCatalogModels = useMemo(
    () =>
      engineCatalog.filter(
        (m) => !(m.disabled || m.userDisabled || m.enabled === false) && m.available !== false
      ),
    [engineCatalog]
  );

  const engineRoleRows: RoleUsageRow[] = useMemo(() => {
    const raw: any[] = Array.isArray(engineData?.localUsage?.byRole)
      ? engineData.localUsage.byRole
      : [];
    return raw
      .map((r) => ({
        roleId: String(r?.roleId || r?.id || "default"),
        roleName: String(r?.roleName || r?.name || r?.roleId || "默认角色"),
        requests: Math.max(0, Number(r?.requests || r?.count || 0)),
        totalTokens: Math.max(0, Number(r?.totalTokens || r?.tokens || 0)),
        estimatedCostUsd: Math.max(0, Number(r?.estimatedCostUsd || 0)),
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);
  }, [engineData]);

  return (
    <PageFrame>
      <PageHeader
        title="模型额度与用量"
        badge={
          <SegmentedControl
            value={activeMode}
            onValueChange={(v: any) => {
              if (v === "quotas" || v === "engine") setActiveMode(v);
            }}
            size="sm"
          >
            <SegmentedControlItem value="quotas">多协议额度墙</SegmentedControlItem>
            <SegmentedControlItem value="engine">引擎模型与配额总览</SegmentedControlItem>
          </SegmentedControl>
        }
        description={
          activeMode === "quotas"
            ? quotaData?.fetchedAt
              ? `实时聚合各已启用 Provider 余额、预算与 Token 计量 · 最近同步 ${fmtRelative(quotaData.fetchedAt)}`
              : "实时聚合各已启用模型 Provider 余额、预算水位与本地 Token 计量"
            : "查看官方订阅配额、探测模型网关连通性、配置默认模型与启停目录"
        }
        actions={
          <>
            <SegmentedControl
              value={String(days)}
              onValueChange={(v: any) => {
                const n = Number(v);
                if (n === 7 || n === 30 || n === 90) setDays(n);
              }}
              size="sm"
            >
              <SegmentedControlItem value="7">7天</SegmentedControlItem>
              <SegmentedControlItem value="30">30天</SegmentedControlItem>
              <SegmentedControlItem value="90">90天</SegmentedControlItem>
            </SegmentedControl>

            <Button
              variant="outline"
              size="sm"
              busy={activeMode === "quotas" ? quotaRefreshing : engineLoading}
              onClick={() => {
                if (activeMode === "quotas") fetchQuotas(true);
                else fetchEngineUsage(true, false);
              }}
            >
              <ArrowsClockwiseIcon size={15} />
              强制刷新
            </Button>

            <Button size="sm" onClick={() => openSettings("model-gateway")}>
              <GearIcon size={15} />
              模型网关设置
            </Button>
          </>
        }
      />

      {/* TAB 1: Multi-Protocol Quota Wall */}
      {activeMode === "quotas" ? (
        quotaLoading && !quotaData ? (
          <div className="space-y-4">
            <LoadingGrid count={4} />
            <Skeleton className="h-44 w-full" />
          </div>
        ) : quotaError && !quotaData ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{quotaError}</span>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="xs" onClick={() => fetchQuotas(true)}>
                  重试
                </Button>
                <Button size="xs" onClick={() => openSettings("model-gateway")}>
                  前往配置模型网关
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : (
          <div className="space-y-5">
            {/* 5 KPI Strip */}
            <KpiStrip columns={5}>
              <KpiCard
                label={`近 ${days} 天请求数`}
                value={
                  <span className="font-mono">
                    {Number(quotaSummary.totalRequests || 0).toLocaleString()}
                  </span>
                }
                hint={`已启用 ${Number(quotaSummary.enabledProviders || providers.length)} / ${Number(quotaSummary.totalProviders || providers.length)} Provider`}
              />
              <KpiCard
                label={`近 ${days} 天总 Tokens`}
                value={<span className="font-mono">{fmtTokens(quotaSummary.totalTokens || 0)}</span>}
                hint={`输入 ${fmtTokens(quotaSummary.totalPromptTokens || 0)} / 输出 ${fmtTokens(quotaSummary.totalCompletionTokens || 0)}`}
              />
              <KpiCard
                label="缓存命中 Tokens"
                value={<span className="font-mono">{fmtTokens(quotaSummary.totalCachedTokens || 0)}</span>}
                hint={`命中率 ${
                  Number(quotaSummary.totalTokens || 0) > 0
                    ? fmtPct(
                        (Number(quotaSummary.totalCachedTokens || 0) /
                          Number(quotaSummary.totalTokens || 1)) *
                          100
                      )
                    : "0%"
                }`}
                tone="info"
              />
              <KpiCard
                label={`近 ${days} 天估算花费`}
                value={
                  <span className="font-mono">
                    {fmtCurrency(quotaSummary.totalEstimatedCostUsd || 0, "USD")}
                  </span>
                }
                hint={`今日估算 ${fmtCurrency(todayCostUsd, "USD")}`}
              />
              <KpiCard
                label="今日 Token 消耗"
                value={<span className="font-mono">{fmtTokens(todayTokens)}</span>}
                hint={`健康 ${Number(quotaSummary.healthyCount || 0)}${
                  Number(quotaSummary.warningCount || 0) > 0
                    ? ` · 预警 ${quotaSummary.warningCount}`
                    : ""
                }${
                  Number(quotaSummary.exhaustedCount || 0) > 0
                    ? ` · 耗尽 ${quotaSummary.exhaustedCount}`
                    : ""
                }`}
                tone={
                  Number(quotaSummary.exhaustedCount || 0) > 0
                    ? "destructive"
                    : Number(quotaSummary.warningCount || 0) > 0
                      ? "warning"
                      : "success"
                }
              />
            </KpiStrip>

            {/* Provider Quota Grid (flat hairline dividers, zero box clutter) */}
            {providers.length === 0 && extensions.length === 0 ? (
              <EmptyBlock
                icon={<ChartBarIcon size={22} />}
                title="尚未配置已启用的模型 Provider"
                description="前往「模型网关设置」接入 OpenAI、Anthropic、Gemini、DeepSeek、Ollama 或 LiteLLM 后，此处将实时呈现余额与预算水位。"
                action={
                  <Button size="sm" onClick={() => openSettings("model-gateway")}>
                    <GearIcon size={15} />
                    配置第一个模型 Provider
                  </Button>
                }
              />
            ) : (
              <SectionCard
                title="多协议 Provider 实时额度"
                description="已启用模型提供商余额、预算水位与本地 Token 计量"
              >
                <div className="grid gap-x-6 md:grid-cols-2 lg:grid-cols-3">
                  {providers.map((card, idx) => {
                    const st = statusBadgeMeta(card.status);
                    const isPercent =
                      card.unit === "%" ||
                      card.currency === "%" ||
                      card.adapterId === "codex-wham-quota";
                    const cur = isPercent ? "%" : card.currency || card.unit || "USD";
                    const pctUsed =
                      card.percentUsed != null && Number.isFinite(Number(card.percentUsed))
                        ? Math.max(0, Math.min(100, Number(card.percentUsed)))
                        : null;
                    const windows: any[] = Array.isArray(card?.details?.windows)
                      ? card.details.windows
                      : [];
                    const isUnlimited = Boolean(card?.details?.unlimited);

                    return (
                      <div
                        key={card.providerId || idx}
                        className="flex flex-col justify-between gap-2.5 border-b border-border py-3.5"
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="truncate text-sm font-semibold text-foreground">
                                {card.providerName || card.providerId}
                              </div>
                              <div className="flex flex-wrap items-center gap-1">
                                <Badge variant="outline">
                                  {protocolShortName(card.protocol)}
                                </Badge>
                                <Badge variant="secondary">
                                  {quotaModeLabel(card.mode)}
                                </Badge>
                                {card?.details?.planType && (
                                  <Badge variant="info">{String(card.details.planType)}</Badge>
                                )}
                              </div>
                            </div>
                            <StatusPill status={st.variant} label={st.label} />
                          </div>

                          {isPercent && (pctUsed !== null || card.remaining != null || isUnlimited) ? (
                            <div className="space-y-1.5">
                              <div className="flex items-baseline justify-between gap-2">
                                <div>
                                  <div className="font-mono text-xl font-semibold tabular-nums">
                                    {isUnlimited
                                      ? "∞"
                                      : fmtPct(
                                          card.remaining != null
                                            ? Number(card.remaining)
                                            : Math.max(0, 100 - (pctUsed || 0))
                                        )}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {isUnlimited ? "订阅无限额度" : "剩余可用额度"}
                                  </div>
                                </div>
                                <div className="font-mono text-xs text-muted-foreground tabular-nums">
                                  已用 {fmtPct(pctUsed ?? 0)}
                                </div>
                              </div>
                              <Progress
                                value={pctUsed ?? 0}
                                max={100}
                                tone={progressToneFromUsedPct(pctUsed ?? 0, card.status)}
                                thickness="thin"
                              />
                              {card.resetAt && (
                                <div
                                  className="text-[11px] text-muted-foreground"
                                  title={fmtDate(card.resetAt)}
                                >
                                  {formatResetCountdown(card.resetAt)}
                                </div>
                              )}
                            </div>
                          ) : card.remaining != null && card.total == null ? (
                            <div className="flex items-baseline justify-between gap-2">
                              <div>
                                <div className="font-mono text-xl font-semibold tabular-nums">
                                  {fmtCurrency(card.remaining, cur)}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  账户可用余额 ({cur})
                                </div>
                              </div>
                              {Number(card.localUsage?.estimatedCostUsd || 0) > 0 && (
                                <div className="font-mono text-xs text-muted-foreground tabular-nums">
                                  本地估算 {fmtCurrency(card.localUsage.estimatedCostUsd, "USD")}
                                </div>
                              )}
                            </div>
                          ) : pctUsed !== null && card.total != null ? (
                            <div className="space-y-1.5">
                              <div className="flex items-baseline justify-between gap-2">
                                <div>
                                  <div className="font-mono text-xl font-semibold tabular-nums">
                                    {card.remaining != null
                                      ? fmtCurrency(card.remaining, cur)
                                      : fmtPct(pctUsed)}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {card.budgetPeriod === "daily"
                                      ? "今日预算剩余"
                                      : card.budgetPeriod === "monthly"
                                        ? "本月预算剩余"
                                        : "额度剩余"}
                                  </div>
                                </div>
                                <div className="font-mono text-xs text-muted-foreground tabular-nums">
                                  {fmtCurrency(card.used ?? 0, cur)} / {fmtCurrency(card.total, cur)}
                                </div>
                              </div>
                              <Progress
                                value={pctUsed}
                                max={100}
                                tone={progressToneFromUsedPct(pctUsed, card.status)}
                                thickness="thin"
                              />
                            </div>
                          ) : (
                            <div>
                              <div className="font-mono text-xl font-semibold tabular-nums">
                                {fmtTokens(card.localUsage?.totalTokens || 0)}{" "}
                                <span className="text-xs font-normal text-muted-foreground">
                                  tok
                                </span>
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                近 {days} 天本地计量 · {Number(card.localUsage?.requests || 0)} 次请求
                              </div>
                            </div>
                          )}

                          {windows.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {windows.map((w, wi) => {
                                const rem =
                                  w.remainingPercent != null
                                    ? Number(w.remainingPercent)
                                    : w.usedPercent != null
                                      ? Math.max(0, 100 - Number(w.usedPercent))
                                      : null;
                                return (
                                  <Badge key={wi} variant="outline" className="font-mono text-[11px]">
                                    {w.label || w.group || "窗口"}:{" "}
                                    {rem !== null ? fmtPct(rem) : "—"}
                                  </Badge>
                                );
                              })}
                            </div>
                          )}

                          {card.error && (
                            <div className="border-l-2 border-destructive bg-destructive-soft/50 px-2.5 py-1 text-xs text-destructive-soft-foreground">
                              {card.error}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                          <span className="font-mono tabular-nums">
                            {Number(card.localUsage?.requests || 0)} 次 · 今日{" "}
                            {fmtTokens(card.localUsage?.todayTokens || 0)}
                          </span>
                          <span>
                            {card.fetchedAt ? fmtRelative(card.fetchedAt) : "刚刚"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </SectionCard>
            )}

            {/* Extensions Quotas */}
            {extensions.length > 0 && (
              <SectionCard
                title="扩展额度监控源"
                description="来自已注册的外部配额扩展 Hook"
              >
                <div className="grid gap-x-6 md:grid-cols-2 lg:grid-cols-3">
                  {extensions.map((ext, i) => {
                    const st = statusBadgeMeta(ext.status);
                    const pct =
                      ext?.data?.percentUsed != null ? Number(ext.data.percentUsed) : null;
                    return (
                      <div
                        key={ext.id || i}
                        className="space-y-2 border-b border-border py-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium text-foreground">
                            {ext.name || ext.id}
                          </span>
                          <StatusPill status={st.variant} label={st.label} />
                        </div>
                        {pct !== null && (
                          <Progress
                            value={pct}
                            max={100}
                            tone={progressToneFromUsedPct(pct, ext.status)}
                            thickness="thin"
                          />
                        )}
                        {ext.error && (
                          <div className="text-xs text-destructive-soft-foreground">{ext.error}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </SectionCard>
            )}

            {/* Daily Token Bar Chart */}
            <DailyTokenBarChart data={quotaByDay} days={days} />

            {/* Breakdown Tables: By Model & By Role */}
            <div className="grid gap-6 lg:grid-cols-2">
              <SectionCard
                flush
                title="按模型消耗分布"
                description={`近 ${days} 天各模型 Token 与请求统计`}
                action={
                  <SegmentedControl
                    value={modelSortBy}
                    onValueChange={(v: any) => {
                      if (v === "tokens" || v === "requests") setModelSortBy(v);
                    }}
                    size="xs"
                  >
                    <SegmentedControlItem value="tokens">按 Token</SegmentedControlItem>
                    <SegmentedControlItem value="requests">按请求</SegmentedControlItem>
                  </SegmentedControl>
                }
              >
                {quotaByModel.length === 0 ? (
                  <div className="border-b border-border py-8 text-center text-xs text-muted-foreground">
                    暂无模型用量记录
                  </div>
                ) : (
                  <div className="overflow-x-auto border-b border-border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>模型标识</TableHead>
                          <TableHead className="text-right">请求</TableHead>
                          <TableHead className="text-right">总 Tokens</TableHead>
                          <TableHead className="text-right">估算花费</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {quotaByModel.slice(0, 15).map((m) => (
                          <TableRow key={`${m.providerId}-${m.modelId}`}>
                            <TableCell className="max-w-52 truncate font-mono text-xs text-foreground">
                              {m.modelId}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {m.requests}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {fmtTokens(m.totalTokens)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                              {m.estimatedCostUsd > 0 ? fmtCurrency(m.estimatedCostUsd, "USD") : "—"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </SectionCard>

              <SectionCard
                flush
                title="按角色消耗分布"
                description={`近 ${days} 天各协同角色调用量与占比`}
              >
                {quotaByRole.length === 0 ? (
                  <div className="border-b border-border py-8 text-center text-xs text-muted-foreground">
                    暂无角色用量记录
                  </div>
                ) : (
                  <div className="overflow-x-auto border-b border-border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>角色</TableHead>
                          <TableHead className="text-right">请求</TableHead>
                          <TableHead className="text-right">总 Tokens</TableHead>
                          <TableHead className="text-right">均次 Token</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {quotaByRole.slice(0, 15).map((r) => (
                          <TableRow key={r.roleId}>
                            <TableCell className="text-xs font-medium text-foreground">
                              {r.roleName}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {r.requests}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {fmtTokens(r.totalTokens)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                              {r.requests > 0 ? fmtTokens(r.totalTokens / r.requests) : "—"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </SectionCard>
            </div>
          </div>
        )
      ) : (
        /* TAB 2: Engine Models & Quota Overview */
        engineLoading && !engineData ? (
          <div className="space-y-4">
            <LoadingGrid count={3} />
            <Skeleton className="h-56 w-full" />
          </div>
        ) : engineError && !engineData ? (
          <Alert variant="destructive">
            <AlertDescription className="flex items-center justify-between gap-3">
              <span>{engineError}</span>
              <Button variant="outline" size="xs" onClick={() => fetchEngineUsage(false, false)}>
                重试加载
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <div className="space-y-5">
            {/* Engine Action Toolbar */}
            <ToolbarBar
              className="border-b border-border pb-3"
              left={
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <StatusPill
                    status={
                      gatewayProbe
                        ? gatewayProbe.ok
                          ? "success"
                          : "destructive"
                        : engineData?.gatewayModels?.synced
                          ? "success"
                          : "secondary"
                    }
                    label={
                      gatewayProbe
                        ? gatewayProbe.ok
                          ? `网关可达 · ${gatewayProbe.latencyMs}ms`
                          : "网关探测异常"
                        : engineData?.gatewayModels?.synced
                          ? `网关已同步 · ${engineData.gatewayModels.models?.length || 0} 模型`
                          : "本地引擎模式"
                    }
                  />
                  {engineData?.gatewayUrl && (
                    <span className="font-mono text-muted-foreground">
                      {engineData.gatewayUrl}
                    </span>
                  )}
                </div>
              }
              right={
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    busy={geminiRefreshing}
                    disabled={geminiCooldownSec > 0}
                    onClick={handleRefreshGeminiQuota}
                  >
                    <SparkleIcon size={14} />
                    {geminiCooldownSec > 0
                      ? `Gemini 冷却 ${geminiCooldownSec}s`
                      : "刷新 Gemini 官方额度"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    busy={gatewayProbing}
                    onClick={handleProbeGateway}
                  >
                    <PlugsConnectedIcon size={14} />
                    探测网关连通性
                  </Button>
                </>
              }
            />

            {/* Quota-Limited Tasks Banner */}
            {quotaTasks.length > 0 && (
              <SectionCard
                title={
                  <span className="inline-flex items-center gap-1.5 text-warning-soft-foreground">
                    <WarningIcon size={16} weight="fill" />
                    额度受限暂停任务 ({quotaTasks.length})
                  </span>
                }
                description="配额恢复或切换备用模型后，可手动一键恢复受限任务执行。"
              >
                <div className="divide-y divide-border border-y border-warning-border/60 bg-warning-soft/20">
                  {quotaTasks.map((task: any) => {
                    const tid = String(task.id || task.tid || task.taskId || "");
                    return (
                      <div
                        key={tid || task.title}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-foreground">
                            {task.title || task.name || tid}
                          </div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {task.model || task.reason || "等待额度恢复"}
                          </div>
                        </div>
                        <Button
                          size="xs"
                          busy={resumingTid === tid}
                          onClick={() => handleResumeQuotaTask(tid)}
                        >
                          <PlayIcon size={13} />
                          恢复执行
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </SectionCard>
            )}

            {/* 3 Official Subscription Quota Strip (hairline divided, zero box-in-box) */}
            <div className="grid grid-cols-1 divide-y divide-border border-y border-border lg:grid-cols-3 lg:divide-x lg:divide-y-0">
              {/* Antigravity / Gemini */}
              <div className="space-y-2.5 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-foreground">Antigravity / Gemini</div>
                    <div className="text-[11px] text-muted-foreground">Google 官方订阅配额池</div>
                  </div>
                  <Badge variant={geminiQuota?.stale ? "warning" : "success"}>
                    {geminiQuota?.stale ? "缓存快照" : "官方实时"}
                  </Badge>
                </div>
                {agTiles.length === 0 ? (
                  <div className="py-2 text-xs text-muted-foreground">
                    {geminiQuota?.reason || "点击上方「刷新 Gemini 官方额度」获取 5 小时与周剩余配额。"}
                  </div>
                ) : (
                  <div className="divide-y divide-border/60">
                    {agTiles.map((t, i) => (
                      <div key={i} className="space-y-1.5 py-2 first:pt-0 last:pb-0">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-foreground">
                            {t.title} · {t.windowLabel}
                          </span>
                          <span className="font-mono font-semibold tabular-nums">
                            剩余 {fmtPct(t.remainingPct)}
                          </span>
                        </div>
                        <Progress
                          value={t.remainingPct}
                          max={100}
                          tone={progressToneFromRemainingPct(t.remainingPct)}
                          thickness="thin"
                        />
                        {t.reset && (
                          <div className="text-[11px] text-muted-foreground">{t.reset}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Codex / OpenAI */}
              <div className="space-y-2.5 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-foreground">Codex / OpenAI</div>
                    <div className="text-[11px] text-muted-foreground">
                      {gptQuota?.plan ? `套餐: ${gptQuota.plan}` : "OpenAI 订阅通道"}
                    </div>
                  </div>
                  <Badge variant={gptQuota?.status === "ready" ? "success" : "secondary"}>
                    {gptQuota?.unlimited
                      ? "无限额度"
                      : gptQuota?.status === "ready"
                        ? "自动同步"
                        : "待同步"}
                  </Badge>
                </div>
                {codexTiles.length === 0 ? (
                  <div className="py-2 text-xs text-muted-foreground">
                    暂未读取到 Codex 订阅滚动窗口。
                  </div>
                ) : (
                  <div className="divide-y divide-border/60">
                    {codexTiles.map((t: any, i: number) => (
                      <div key={i} className="space-y-1.5 py-2 first:pt-0 last:pb-0">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-foreground">
                            {t.title} · {t.windowLabel}
                          </span>
                          <span className="font-mono font-semibold tabular-nums">
                            剩余 {fmtPct(t.remainingPct)}
                          </span>
                        </div>
                        <Progress
                          value={t.remainingPct}
                          max={100}
                          tone={progressToneFromRemainingPct(t.remainingPct)}
                          thickness="thin"
                        />
                        {t.reset && (
                          <div className="text-[11px] text-muted-foreground">{t.reset}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* DeepSeek */}
              <div className="space-y-2 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-foreground">DeepSeek API</div>
                    <div className="text-[11px] text-muted-foreground">按量计费账户余额</div>
                  </div>
                  <Badge variant={deepseekBalanceText ? "success" : "secondary"}>
                    {deepseekBalanceText ? "按量计费" : "未配置"}
                  </Badge>
                </div>
                <div className="font-mono text-2xl font-semibold tabular-nums">
                  {deepseekBalanceText || "—"}
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  日常对话默认优先走订阅通道，仅在显式选用 API 模型时消耗按量余额。
                </p>
              </div>
            </div>

            {/* Engine Daily Trend & Role Breakdown */}
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <DailyTokenBarChart data={engineDaily} days={days} />
              </div>

              <SectionCard
                flush
                title="本地角色消耗"
                description={`近 ${days} 天各角色对话用量`}
              >
                {engineRoleRows.length === 0 ? (
                  <div className="border-b border-border py-8 text-center text-xs text-muted-foreground">
                    暂无角色统计数据
                  </div>
                ) : (
                  <div className="overflow-x-auto border-b border-border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>角色</TableHead>
                          <TableHead className="text-right">请求</TableHead>
                          <TableHead className="text-right">Tokens</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {engineRoleRows.slice(0, 10).map((r) => (
                          <TableRow key={r.roleId}>
                            <TableCell className="text-xs font-medium">{r.roleName}</TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {r.requests}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {fmtTokens(r.totalTokens)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </SectionCard>
            </div>

            {/* Global & Role Default Model Bindings */}
            <SectionCard
              flush
              title={
                <span className="inline-flex items-center gap-1.5">
                  <LightningIcon size={15} />
                  全局与角色默认模型绑定
                </span>
              }
              description="设置全局默认兜底模型，或为单个协同角色指定专用默认模型。"
              action={
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">全局默认：</span>
                  <Select
                    value={currentDefaultModel}
                    onValueChange={(v: any) => {
                      if (v && v !== currentDefaultModel) handleSetDefaultModel(v);
                    }}
                    size="sm"
                  >
                    <SelectTrigger className="w-60 font-mono text-xs">
                      <SelectValue placeholder="选择全局默认模型" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {enabledCatalogModels.map((m) => (
                          <SelectItem key={m.id} value={m.id}>
                            {m.id}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              }
            >
              {engineRoles.length > 0 && (
                <div className="overflow-x-auto border-b border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>角色名称</TableHead>
                        <TableHead>标识</TableHead>
                        <TableHead className="w-72">绑定默认模型</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {engineRoles.map((r) => {
                        const bound = String(r.model || r.defaultModel || "dsh-auto");
                        return (
                          <TableRow key={r.id}>
                            <TableCell className="text-sm font-medium text-foreground">
                              {r.name || r.id}
                            </TableCell>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              @{r.id}
                            </TableCell>
                            <TableCell>
                              <Select
                                value={bound}
                                onValueChange={(v: any) => {
                                  if (v && v !== bound) handleSetDefaultModel(v, r.id);
                                }}
                                size="sm"
                                disabled={modelActionBusy === `role:${r.id}`}
                              >
                                <SelectTrigger className="w-full font-mono text-xs">
                                  <SelectValue placeholder="跟随全局默认" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectList>
                                    <SelectItem value="dsh-auto">智能自动路由 (dsh-auto)</SelectItem>
                                    {enabledCatalogModels.map((m) => (
                                      <SelectItem key={m.id} value={m.id}>
                                        {m.id}
                                      </SelectItem>
                                    ))}
                                  </SelectList>
                                </SelectContent>
                              </Select>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </SectionCard>

            {/* Model Catalog Enable/Disable Switches */}
            <SectionCard
              flush
              title={
                <span className="inline-flex items-center gap-1.5">
                  <CpuIcon size={15} />
                  模型目录启停管理
                </span>
              }
              description={`共 ${engineCatalog.length} 个模型，当前可用 ${enabledCatalogModels.length} 个`}
              action={
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <Switch
                    size="sm"
                    checked={hideDisabledModels}
                    onCheckedChange={(checked: boolean) => setHideDisabledModels(checked)}
                  />
                  <span>仅看已启用</span>
                </label>
              }
            >
              {filteredCatalog.length === 0 ? (
                <div className="border-b border-border py-8 text-center text-xs text-muted-foreground">
                  当前筛选下暂无模型
                </div>
              ) : (
                <div className="overflow-x-auto border-b border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>模型 ID</TableHead>
                        <TableHead className="w-28">通道 / 提供商</TableHead>
                        <TableHead className="w-28">状态</TableHead>
                        <TableHead className="w-28 text-center">设为默认</TableHead>
                        <TableHead className="w-24 text-right">启用</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredCatalog.map((m) => {
                        const isEnabled = !(m.disabled || m.userDisabled || m.enabled === false);
                        const isDefault = currentDefaultModel === m.id;
                        const busy = modelActionBusy === `toggle:${m.id}`;

                        return (
                          <TableRow key={m.id}>
                            <TableCell className="font-mono text-xs text-foreground">
                              <div className="flex items-center gap-2">
                                <span>{m.id}</span>
                                {isDefault && <Badge variant="info">默认兜底</Badge>}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {m.provider || (m.isAcp ? "ACP" : "网关")}
                            </TableCell>
                            <TableCell>
                              <StatusPill
                                status={
                                  !isEnabled
                                    ? "secondary"
                                    : m.available === false
                                      ? "destructive"
                                      : "success"
                                }
                                label={
                                  !isEnabled
                                    ? "已停用"
                                    : m.available === false
                                      ? "不可用"
                                      : "可用"
                                }
                              />
                            </TableCell>
                            <TableCell className="text-center">
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                disabled={!isEnabled || m.available === false || isDefault}
                                onClick={() => handleSetDefaultModel(m.id)}
                                title={isDefault ? "当前默认模型" : "设为全局默认模型"}
                                className={isDefault ? "text-warning-soft-foreground" : ""}
                              >
                                <StarIcon size={14} weight={isDefault ? "fill" : "regular"} />
                              </Button>
                            </TableCell>
                            <TableCell className="text-right">
                              <Switch
                                size="sm"
                                checked={isEnabled}
                                disabled={busy}
                                onCheckedChange={(checked: boolean) =>
                                  handleToggleModel(m.id, checked)
                                }
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </SectionCard>
          </div>
        )
      )}
    </PageFrame>
  );
}
