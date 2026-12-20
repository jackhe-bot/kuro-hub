import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { copyText, fmtBytes, fmtDate, fmtDuration, safeUrl } from "@/lib/format";
import {
  ArcGauge,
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
  Checkbox,
  cn,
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
  Input,
  Label,
  Progress,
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
  Spinner,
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
  ArchiveIcon,
  ArrowClockwiseIcon,
  ArrowsClockwiseIcon,
  ArrowSquareOutIcon,
  CameraIcon,
  CheckCircleIcon,
  ClockCounterClockwiseIcon,
  CloudArrowDownIcon,
  CopyIcon,
  CpuIcon,
  CubeIcon,
  DatabaseIcon,
  DesktopIcon,
  FloppyDiskIcon,
  FolderOpenIcon,
  GearSixIcon,
  HardDrivesIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
  MemoryIcon,
  MonitorIcon,
  PackageIcon,
  PauseIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlugsConnectedIcon,
  PlusIcon,
  PowerIcon,
  PulseIcon,
  ScrollIcon,
  ShieldCheckIcon,
  ShieldWarningIcon,
  SquaresFourIcon,
  StopIcon,
  TerminalWindowIcon,
  TrashIcon,
  WarningCircleIcon,
  WrenchIcon,
} from "@phosphor-icons/react";

// ============================================================================
// Types
// ============================================================================

type GaugeTone = "default" | "success" | "warning" | "destructive" | "info";
type PillStatus = "success" | "warning" | "destructive" | "info" | "secondary";
type RrdTimeframe = "hour" | "day" | "week" | "month";
type PowerAction = "start" | "shutdown" | "stop" | "reboot" | "reset" | "suspend" | "resume";

interface PveCapabilities {
  canAudit?: boolean;
  canRename?: boolean;
  canPower?: boolean;
  canSnapshot?: boolean;
  canConsole?: boolean;
  canConfig?: boolean;
  canBackup?: boolean;
  canStorage?: boolean;
  canSysModify?: boolean;
  canSysConsole?: boolean;
  canAllocate?: boolean;
}

interface PveHost {
  id: string;
  name: string;
  url: string;
  publicUrl?: string;
  tlsInsecure?: boolean;
  enabled: boolean;
  source?: string;
  hasToken?: boolean;
  tokenMasked?: string;
  protectedVmids?: number[];
  vmIpHints?: Record<string, string>;
  status?: string;
  mode?: string;
  version?: string;
  error?: string;
  nodesCount?: number;
  guestsCount?: number;
}

interface PveNode {
  hostId: string;
  hostName?: string;
  node: string;
  status: string;
  online: boolean;
  cpuPct: number;
  maxcpu: number;
  mem: number;
  maxmem: number;
  memPct: number;
  disk: number;
  maxdisk: number;
  diskPct: number;
  uptimeSec: number;
  loadavg?: string[];
  pveversion?: string;
  kernel?: string;
  cpuModel?: string;
}

interface PveMemoryUsage {
  status?: "reported" | "unavailable" | "stopped" | string;
  usedBytes?: number | null;
  totalBytes?: number | null;
  availableBytes?: number | null;
  currentBytes?: number | null;
  minBytes?: number | null;
  dynamic?: boolean;
  allocatedBytes?: number | null;
  hostBytes?: number | null;
  usedPct?: number | null;
  source?: string | null;
  checkedAt?: string | null;
}

interface PveDiskFs {
  source?: string;
  device?: string;
  mountpoint?: string;
  fsType?: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes?: number;
  availableBytes?: number;
  filesystems?: Array<{
    mountpoint?: string;
    fsType?: string;
    totalBytes: number;
    usedBytes: number;
  }>;
}

interface PveDiskUsage {
  status?: "reported" | "unavailable" | string;
  mappedBytes?: number | null;
  allocatedBytes?: number | null;
  mappedPct?: number | null;
  source?: string | null;
  volumes?: Array<{ key?: string; volume?: string; mappedBytes?: number; allocatedBytes?: number }>;
  filesystem?: PveDiskFs | null;
  checkedAt?: string | null;
}

interface PveGuest {
  hostId: string;
  hostName?: string;
  node: string;
  type: "qemu" | "lxc";
  vmid: number;
  name: string;
  status: string;
  protected?: boolean;
  ipHint?: string;
  cpuPct: number;
  memPct: number;
  uptimeSec: number;
  maxmem: number;
  mem: number;
  maxdisk: number;
  disk?: number;
  cpus: number;
  tags?: string;
  ostype?: string;
  osName?: string;
  snapshotCount?: number;
  hasPciPassthrough?: boolean;
  memoryUsage?: PveMemoryUsage;
  diskUsage?: PveDiskUsage;
}

interface PveGuestDisk {
  key: string;
  volume: string;
  size: string;
  media: string;
  mountPoint: string;
  raw: string;
}

interface PveGuestNetwork {
  key: string;
  name: string;
  model: string;
  mac: string;
  bridge: string;
  tag: string;
  ip: string;
  gw: string;
  linkDown: boolean;
  raw: string;
}

interface PveGuestPci {
  key: string;
  deviceId: string;
  pcie: boolean;
  rombar: boolean;
  romfile: string;
  mdev: string;
  raw: string;
}

interface PveGuestSnapshot {
  name: string;
  description: string;
  snaptime: number;
  vmstate: boolean;
  parent: string;
}

interface PveGuestDetail extends PveGuest {
  ips?: Array<{ interface: string; type: string; ip: string; prefix: number }>;
  disks: PveGuestDisk[];
  networks: PveGuestNetwork[];
  pciDevices: PveGuestPci[];
  onboot: boolean;
  bios: string;
  machine: string;
  scsihw: string;
  agentEnabled: boolean;
  boot: string;
  cores: number;
  sockets: number;
  memoryMb: number;
  description: string;
  snapshots: PveGuestSnapshot[];
  capabilities: PveCapabilities;
}

interface PveStorageRuntime {
  hostId: string;
  hostName?: string;
  node: string;
  storage: string;
  type: string;
  content: string;
  active: boolean;
  enabled: boolean;
  online: boolean;
  status: string;
  used: number;
  total: number;
  avail: number;
  usedPct: number;
}

interface PveStorageConfig {
  storage: string;
  type: string;
  content: string;
  disable: boolean;
  enabled: boolean;
  server: string;
  share: string;
  export: string;
  path: string;
  datastore: string;
  username: string;
  nodes: string;
  shared: boolean;
  builtin: boolean;
}

interface PveStorageContentItem {
  volid: string;
  content: string;
  format: string;
  size: number;
  ctime: number;
  vmid: number | null;
  notes: string;
}

interface PveBackupJob {
  id: string;
  enabled: boolean;
  all: boolean;
  vmid: string;
  storage: string;
  schedule: string;
  mode: string;
  compress: string;
  nextRun: number;
  pruneBackups: Record<string, number>;
  notesTemplate: string;
}

interface PveTask {
  hostId: string;
  hostName?: string;
  node: string;
  upid: string;
  type: string;
  id: string;
  user: string;
  status: string;
  ok: boolean;
  starttime: number;
  endtime: number;
  durationSec: number;
}

interface PveTaskLogResponse {
  hostId: string;
  node: string;
  upid: string;
  status: string;
  exitstatus: string;
  active: boolean;
  lines: Array<{ n: number; t: string }>;
}

interface PveRrdPoint {
  time: number;
  label: string;
  cpuPct: number;
  memPct: number;
  netInMbps: number;
  netOutMbps: number;
  loadavg?: number;
  diskReadMbps?: number;
  diskWriteMbps?: number;
}

interface PveNodeSystem {
  hostId: string;
  node: string;
  disks: Array<{
    devpath: string;
    model: string;
    size: number;
    health: string;
    type: string;
    wearout: number | null;
    used: string;
    serial: string;
    vendor: string;
  }>;
  services: Array<{
    service: string;
    name: string;
    state: string;
    activeState: string;
    unitState: string;
    desc: string;
  }>;
  aptUpdatesCount: number;
  aptUpdates: Array<{
    pkg: string;
    title: string;
    oldVersion: string;
    newVersion: string;
    priority: string;
    origin: string;
  }>;
}

interface PveOverviewSummary {
  nodesTotal: number;
  nodesOnline: number;
  vmsTotal: number;
  vmsRunning: number;
  lxcTotal: number;
  lxcRunning: number;
  cpuPct: number;
  memUsedBytes: number;
  memTotalBytes: number;
  memPct: number;
  storageTotal: number;
  storageOffline: number;
  tasksFailed: number;
}

interface PveOverviewResponse {
  mode: string;
  status: string;
  configured?: boolean;
  message?: string;
  version?: { version?: string; release?: string; repoid?: string };
  publicUrl?: string;
  activeHostId?: string;
  hosts: PveHost[];
  capabilities: PveCapabilities;
  nodes: PveNode[];
  vms: PveGuest[];
  storages: PveStorageRuntime[];
  rrd: PveRrdPoint[];
  tasks: PveTask[];
  summary: PveOverviewSummary;
}

interface ConsoleSessionState {
  kind: "term" | "vnc";
  title: string;
  wsPath: string;
  expiresInSec: number;
  issuedAt: number;
  hostId: string;
  hostName?: string;
  node: string;
  type: string;
  vmid?: number | null;
  isDemo?: boolean;
  publicUrl?: string;
}

interface ProtectedPromptState {
  title: string;
  description: string;
  expectedName: string;
  vmid: number;
  confirmLabel: string;
  showPurge?: boolean;
  onExecute: (confirmVmName: string, purge: boolean) => Promise<void>;
}

// ============================================================================
// Constants & Helpers
// ============================================================================

const ALL_STORAGE_CONTENTS = [
  { id: "images", label: "磁盘镜像 (images)" },
  { id: "rootdir", label: "容器根盘 (rootdir)" },
  { id: "iso", label: "ISO 镜像 (iso)" },
  { id: "vztmpl", label: "CT 模板 (vztmpl)" },
  { id: "backup", label: "备份归档 (backup)" },
  { id: "snippets", label: "代码片段 (snippets)" },
  { id: "import", label: "导入源 (import)" },
];

const POWER_LABELS: Record<PowerAction, string> = {
  start: "开机",
  shutdown: "安全关机",
  stop: "强制断电",
  reboot: "重启",
  reset: "强制复位",
  suspend: "挂起",
  resume: "恢复运行",
};

function appendQuery(base: string, params: Record<string, string | number | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== "" && !(k === "hostId" && v === "all")) {
      qs.set(k, String(v));
    }
  }
  const s = qs.toString();
  return s ? `${base}?${s}` : base;
}

function isProtectedVmLocked(err: unknown): { vmName?: string; vmid?: number; action?: string } | null {
  if (!(err instanceof ApiError) || err.status !== 403) return null;
  const data = (err.data || {}) as Record<string, any>;
  if (
    data.error === "protected_vm_locked" ||
    data.errorCode === "protected_vm_locked" ||
    err.message === "protected_vm_locked"
  ) {
    return {
      vmName: typeof data.vmName === "string" ? data.vmName : undefined,
      vmid: typeof data.vmid === "number" ? data.vmid : undefined,
      action: typeof data.action === "string" ? data.action : undefined,
    };
  }
  return null;
}

function errMsg(err: unknown, fallback = "操作失败"): string {
  if (err instanceof ApiError) {
    const d = (err.data || {}) as Record<string, any>;
    return String(d.message || err.message || fallback);
  }
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}

function pctTone(pct: number | null | undefined): GaugeTone {
  if (pct == null || !Number.isFinite(pct)) return "default";
  if (pct >= 90) return "destructive";
  if (pct >= 75) return "warning";
  return "info";
}

function guestStatusPill(status: string): { status: PillStatus; label: string } {
  const s = String(status || "").toLowerCase();
  if (s === "running") return { status: "success", label: "运行中" };
  if (s === "paused" || s === "suspended") return { status: "warning", label: "已挂起" };
  if (s === "stopped") return { status: "secondary", label: "已停止" };
  return { status: "info", label: status || "未知" };
}

function getMemoryMeter(vm: PveGuest): {
  pct: number | null;
  primary: string;
  secondary: string;
  tone: GaugeTone;
} {
  const running = String(vm.status).toLowerCase() === "running";
  const mu = vm.memoryUsage;
  if (!running) {
    return {
      pct: 0,
      primary: "—",
      secondary: `配额 ${fmtBytes(vm.maxmem)}`,
      tone: "default",
    };
  }
  if (mu?.status === "reported" && mu.usedBytes != null && mu.totalBytes != null && mu.totalBytes > 0) {
    const pct = mu.usedPct != null ? mu.usedPct : Math.round((mu.usedBytes / mu.totalBytes) * 1000) / 10;
    const srcTag =
      mu.source === "pve-lxc"
        ? "LXC"
        : mu.source === "pve-ballooninfo"
          ? "Balloon"
          : "客户机";
    return {
      pct,
      primary: `${pct.toFixed(1)}%`,
      secondary: `${fmtBytes(mu.usedBytes)} / ${fmtBytes(mu.totalBytes)} · ${srcTag}`,
      tone: pctTone(pct),
    };
  }
  const hostUsed = mu?.hostBytes ?? vm.mem;
  const maxmem = mu?.allocatedBytes ?? vm.maxmem;
  if (maxmem > 0 && hostUsed != null && hostUsed >= 0) {
    const pct = Math.min(100, Math.round((hostUsed / maxmem) * 1000) / 10);
    return {
      pct,
      primary: `${pct.toFixed(1)}%`,
      secondary: `${fmtBytes(hostUsed)} / ${fmtBytes(maxmem)} · 宿主机分配`,
      tone: pctTone(pct),
    };
  }
  return {
    pct: null,
    primary: "未上报",
    secondary: maxmem > 0 ? `配额 ${fmtBytes(maxmem)}` : "—",
    tone: "default",
  };
}

function getDiskMeter(vm: PveGuest): {
  pct: number | null;
  primary: string;
  secondary: string;
  tone: GaugeTone;
} {
  const du = vm.diskUsage;
  const fs = du?.filesystem;
  if (fs && fs.totalBytes > 0 && Number.isFinite(fs.usedBytes)) {
    const pct = Math.min(100, Math.round((fs.usedBytes / fs.totalBytes) * 1000) / 10);
    const mp = fs.mountpoint ? ` (${fs.mountpoint})` : "";
    return {
      pct,
      primary: `${pct.toFixed(1)}%`,
      secondary: `${fmtBytes(fs.usedBytes)} / ${fmtBytes(fs.totalBytes)}${mp}`,
      tone: pctTone(pct),
    };
  }
  if (du?.mappedBytes != null && du.allocatedBytes != null && du.allocatedBytes > 0) {
    const pct = du.mappedPct != null ? du.mappedPct : Math.round((du.mappedBytes / du.allocatedBytes) * 1000) / 10;
    return {
      pct,
      primary: `${pct.toFixed(1)}%`,
      secondary: `${fmtBytes(du.mappedBytes)} / ${fmtBytes(du.allocatedBytes)} · 精简映射`,
      tone: pctTone(pct),
    };
  }
  const alloc = du?.allocatedBytes || vm.maxdisk;
  return {
    pct: null,
    primary: alloc > 0 ? fmtBytes(alloc) : "—",
    secondary: alloc > 0 ? "已分配容量 (未采集使用率)" : "无磁盘信息",
    tone: "default",
  };
}

function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
}

function encodePveTermStdin(input: string): string {
  const byteLen = new TextEncoder().encode(input).length;
  return `0:${byteLen}:${input}`;
}

function formatUnixTime(sec?: number | null): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return "—";
  return fmtDate(sec * 1000);
}

// ============================================================================
// RRD SVG Chart Component
// ============================================================================

interface RrdSeriesSpec {
  key: keyof PveRrdPoint;
  label: string;
  unit: string;
  strokeClass: string;
  dotClass: string;
}

function RrdSvgChart({
  title,
  points,
  series,
  fixedMax,
  height = 176,
}: {
  title: string;
  points: PveRrdPoint[];
  series: RrdSeriesSpec[];
  fixedMax?: number;
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 640;
  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const maxVal = useMemo(() => {
    if (fixedMax != null) return fixedMax;
    let max = 1;
    for (const pt of points) {
      for (const s of series) {
        const v = Number(pt[s.key] ?? 0);
        if (Number.isFinite(v) && v > max) max = v;
      }
    }
    return Math.ceil(max * 1.15);
  }, [points, series, fixedMax]);

  const xAt = (idx: number) => {
    if (points.length <= 1) return padL;
    return padL + (idx / (points.length - 1)) * innerW;
  };

  const yAt = (val: number) => {
    const clamped = Math.max(0, Math.min(maxVal, val));
    return padT + innerH - (clamped / maxVal) * innerH;
  };

  const hovered = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : points[points.length - 1] || null;
  const gridSteps = [0, 0.25, 0.5, 0.75, 1];
  const tickIndices =
    points.length <= 1
      ? [0]
      : [0, Math.floor((points.length - 1) / 3), Math.floor(((points.length - 1) * 2) / 3), points.length - 1];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-medium text-muted-foreground">{title}</div>
        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
          {series.map((s) => {
            const v = hovered ? Number(hovered[s.key] ?? 0) : null;
            return (
              <span key={String(s.key)} className="inline-flex items-center gap-1.5 text-foreground">
                <span className={cn("inline-block size-2 rounded-full", s.dotClass)} />
                <span className="text-muted-foreground">{s.label}:</span>
                <span className="font-medium font-mono">
                  {v != null && Number.isFinite(v) ? `${v.toFixed(1)}${s.unit}` : "—"}
                </span>
              </span>
            );
          })}
          {hovered?.label && (
            <span className="font-mono text-muted-foreground">{hovered.label}</span>
          )}
        </div>
      </div>

      {points.length === 0 ? (
        <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 text-xs text-muted-foreground">
          暂无监控采样数据
        </div>
      ) : (
        <div className="w-full overflow-hidden rounded-lg border border-border bg-muted/20 p-2">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-auto w-full select-none"
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              if (!rect.width || points.length === 0) return;
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const ratio = Math.max(0, Math.min(1, (relX - padL) / innerW));
              setHoverIdx(Math.round(ratio * (points.length - 1)));
            }}
          >
            {gridSteps.map((step) => {
              const val = maxVal * step;
              const y = yAt(val);
              return (
                <g key={step}>
                  <line
                    x1={padL}
                    x2={width - padR}
                    y1={y}
                    y2={y}
                    className="stroke-border"
                    strokeWidth={1}
                    strokeDasharray={step === 0 ? undefined : "3 3"}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-muted-foreground text-[10px] font-mono"
                  >
                    {maxVal >= 10 ? Math.round(val) : val.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {series.map((s) => {
              const pts = points
                .map((pt, i) => `${xAt(i).toFixed(1)},${yAt(Number(pt[s.key] ?? 0)).toFixed(1)}`)
                .join(" ");
              return (
                <polyline
                  key={String(s.key)}
                  fill="none"
                  points={pts}
                  className={s.strokeClass}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              );
            })}

            {hoverIdx != null && points[hoverIdx] && (
              <g>
                <line
                  x1={xAt(hoverIdx)}
                  x2={xAt(hoverIdx)}
                  y1={padT}
                  y2={padT + innerH}
                  className="stroke-foreground/30"
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
                {series.map((s) => (
                  <circle
                    key={String(s.key)}
                    cx={xAt(hoverIdx)}
                    cy={yAt(Number(points[hoverIdx][s.key] ?? 0))}
                    r={3.5}
                    className={cn("fill-background stroke-2", s.strokeClass)}
                  />
                ))}
              </g>
            )}

            {tickIndices.map((idx, pos) => {
              const pt = points[idx];
              if (!pt) return null;
              return (
                <text
                  key={`${idx}-${pos}`}
                  x={xAt(idx)}
                  y={height - 6}
                  textAnchor={pos === 0 ? "start" : pos === tickIndices.length - 1 ? "end" : "middle"}
                  className="fill-muted-foreground text-[10px] font-mono"
                >
                  {pt.label}
                </text>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Live Console / VNC Modal
// ============================================================================

function ConsoleModal({
  session,
  onClose,
  onReconnect,
}: {
  session: ConsoleSessionState | null;
  onClose: () => void;
  onReconnect: () => Promise<void>;
}) {
  const { pushToast } = useApp();
  const [wsStatus, setWsStatus] = useState<"connecting" | "connected" | "closed" | "error">("connecting");
  const [output, setOutput] = useState<string>("");
  const [cmdInput, setCmdInput] = useState<string>("");
  const [ttlLeft, setTtlLeft] = useState<number>(0);
  const [reconnecting, setReconnecting] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const outEndRef = useRef<HTMLDivElement | null>(null);

  const fullWsUrl = useMemo(() => {
    if (!session?.wsPath) return "";
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}${session.wsPath}`;
  }, [session?.wsPath]);

  useEffect(() => {
    if (!session) return;
    const tick = () => {
      const elapsed = Math.floor((Date.now() - session.issuedAt) / 1000);
      setTtlLeft(Math.max(0, session.expiresInSec - elapsed));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [session]);

  useEffect(() => {
    if (!session || session.kind !== "term") {
      setWsStatus("connected");
      return;
    }
    setOutput("");
    setWsStatus("connecting");

    const ws = new WebSocket(fullWsUrl);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    let pingTimer: number | null = null;
    const decoder = new TextDecoder("utf-8");

    ws.onopen = () => {
      setWsStatus("connected");
      try {
        ws.send("1:100:28:");
      } catch {
        // ignore resize send error
      }
      pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send("2");
          } catch {
            // ignore keepalive failure
          }
        }
      }, 20000);
    };

    ws.onmessage = (ev) => {
      let text = "";
      if (typeof ev.data === "string") {
        text = ev.data;
      } else if (ev.data instanceof ArrayBuffer) {
        text = decoder.decode(new Uint8Array(ev.data), { stream: true });
      }
      if (!text) return;
      const clean = stripAnsi(text).replace(/\r\n/g, "\n");
      setOutput((prev) => {
        const next = prev + clean;
        return next.length > 60000 ? next.slice(next.length - 60000) : next;
      });
    };

    ws.onerror = () => {
      setWsStatus("error");
    };

    ws.onclose = () => {
      setWsStatus("closed");
      if (pingTimer) window.clearInterval(pingTimer);
    };

    return () => {
      if (pingTimer) window.clearInterval(pingTimer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    };
  }, [session, fullWsUrl]);

  useEffect(() => {
    outEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [output]);

  const sendRawInput = (raw: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      pushToast("终端 WebSocket 未连接", "warning");
      return;
    }
    ws.send(encodePveTermStdin(raw));
  };

  const handleSubmitCmd = (e: React.FormEvent) => {
    e.preventDefault();
    sendRawInput(`${cmdInput}\r`);
    setCmdInput("");
  };

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      await onReconnect();
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <Dialog open={Boolean(session)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {session?.kind === "term" ? (
              <TerminalWindowIcon className="size-4 text-primary" />
            ) : (
              <MonitorIcon className="size-4 text-primary" />
            )}
            <span>{session?.title || "远程控制台"}</span>
            {session?.isDemo && <Badge variant="info">演示模式</Badge>}
          </DialogTitle>
          <DialogDescription>
            {session?.kind === "term"
              ? `节点 ${session.node} · 一次性 WebSocket 终端会话`
              : `节点 ${session?.node} · ${session?.type?.toUpperCase()} #${session?.vmid ?? ""} 一次性 VNC 会话`}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {session?.kind === "term" ? (
                <StatusPill
                  status={
                    wsStatus === "connected"
                      ? "success"
                      : wsStatus === "connecting"
                        ? "info"
                        : wsStatus === "error"
                          ? "destructive"
                          : "secondary"
                  }
                  label={
                    wsStatus === "connected"
                      ? "WebSocket 已连接"
                      : wsStatus === "connecting"
                        ? "正在握手..."
                        : wsStatus === "error"
                          ? "连接异常"
                          : "连接已关闭"
                  }
                />
              ) : (
                <StatusPill
                  status={ttlLeft > 0 ? "success" : "warning"}
                  label={ttlLeft > 0 ? `会话有效 (${ttlLeft}s)` : "一次性票据已过期"}
                />
              )}
              {session?.hostName && <Badge variant="outline">{session.hostName}</Badge>}
            </div>

            <div className="flex items-center gap-2">
              {session?.kind === "term" && (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={wsStatus !== "connected"}
                    onClick={() => sendRawInput("\x03")}
                  >
                    Ctrl+C
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => setOutput("")}>
                    清屏
                  </Button>
                </>
              )}
              <Button size="xs" variant="outline" disabled={reconnecting} onClick={() => void handleReconnect()}>
                <ArrowsClockwiseIcon className={cn("size-3.5", reconnecting && "animate-spin")} />
                重新签发会话
              </Button>
            </div>
          </div>

          {session?.kind === "term" ? (
            <div className="space-y-3">
              <ScrollArea className="h-80 rounded-lg border border-border bg-muted/40 p-3">
                <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-foreground">
                  {output || (wsStatus === "connecting" ? "正在建立 Proxmox VE 终端通道..." : "等待终端输出...")}
                </pre>
                <div ref={outEndRef} />
              </ScrollArea>
              <form onSubmit={handleSubmitCmd} className="flex items-center gap-2">
                <Input
                  value={cmdInput}
                  onChange={(e) => setCmdInput(e.target.value)}
                  placeholder="输入 Shell 命令后回车发送（演示模式支持 help / uname -a / uptime / free -h / ls）"
                  className="font-mono text-xs"
                  disabled={wsStatus !== "connected"}
                />
                <Button type="submit" size="sm" disabled={wsStatus !== "connected"}>
                  发送
                </Button>
              </form>
            </div>
          ) : (
            <div className="space-y-3">
              <Alert>
                <MonitorIcon className="size-4" />
                <AlertTitle>VNC 代理会话已就绪</AlertTitle>
                <AlertDescription>
                  后端已通过当前登录态签发单次有效的 RFB WebSocket 代理通道（绝不暴露 PVE API Token 或内部地址）。可使用兼容的 noVNC 客户端连接下方通道，或直接前往 PVE 原生 Web 控制台。
                </AlertDescription>
              </Alert>

              <DataList>
                <DataListItem>
                  <DataListLabel>目标实例</DataListLabel>
                  <DataListValue className="font-mono">
                    {session?.node} / {session?.type} / #{session?.vmid}
                  </DataListValue>
                </DataListItem>
                <DataListItem>
                  <DataListLabel>WebSocket 路径</DataListLabel>
                  <DataListValue className="flex items-center gap-2 font-mono text-xs">
                    <span className="truncate">{session?.wsPath}</span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      onClick={async () => {
                        if (await copyText(fullWsUrl)) pushToast("已复制 WebSocket 地址", "success");
                      }}
                    >
                      <CopyIcon className="size-3.5" />
                    </Button>
                  </DataListValue>
                </DataListItem>
                <DataListItem>
                  <DataListLabel>单次票据 TTL</DataListLabel>
                  <DataListValue className="font-mono tabular-nums">{ttlLeft} 秒</DataListValue>
                </DataListItem>
              </DataList>

              {session?.publicUrl && (
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => window.open(safeUrl(session.publicUrl), "_blank", "noopener,noreferrer")}
                  >
                    <ArrowSquareOutIcon className="size-4" />
                    打开 PVE 原生 Web 控制台
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogBody>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================================
// Main PveView
// ============================================================================

export function PveView() {
  const { pushToast } = useApp();

  // ---- Core Overview & Host Selection State ----
  const [selectedHostId, setSelectedHostId] = useState<string>("all");
  const [overview, setOverview] = useState<PveOverviewResponse | null>(null);
  const [hostsList, setHostsList] = useState<PveHost[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>("");
  const [activeTab, setActiveTab] = useState<string>("guests");

  // ---- Guests Filter & View State ----
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [guestViewMode, setGuestViewMode] = useState<"cards" | "table">("cards");
  const [powerBusyKey, setPowerBusyKey] = useState<string>("");

  // ---- Host Config Sheet State ----
  const [hostsSheetOpen, setHostsSheetOpen] = useState<boolean>(false);
  const [editingHostId, setEditingHostId] = useState<string | null>(null);
  const [hostForm, setHostForm] = useState({
    name: "",
    url: "",
    apiToken: "",
    publicUrl: "",
    tlsInsecure: true,
    enabled: true,
    protectedVmids: "",
    vmIpHints: "",
  });
  const [hostSaving, setHostSaving] = useState(false);
  const [hostTesting, setHostTesting] = useState(false);
  const [hostTestResult, setHostTestResult] = useState<{
    ok: boolean;
    version?: string;
    nodes?: Array<{ node: string; status: string }>;
    capabilities?: PveCapabilities;
    error?: string;
  } | null>(null);

  // ---- Guest Detail Sheet State ----
  const [selectedGuestRef, setSelectedGuestRef] = useState<{
    hostId: string;
    node: string;
    type: "qemu" | "lxc";
    vmid: number;
  } | null>(null);
  const [guestDetail, setGuestDetail] = useState<PveGuestDetail | null>(null);
  const [guestDetailLoading, setGuestDetailLoading] = useState(false);
  const [guestSubTab, setGuestSubTab] = useState<string>("overview");
  const [guestRrdTf, setGuestRrdTf] = useState<RrdTimeframe>("hour");
  const [guestRrd, setGuestRrd] = useState<PveRrdPoint[]>([]);
  const [guestRrdLoading, setGuestRrdLoading] = useState(false);

  // Guest Rename / Config / Resize / Snapshot / Clone / Quick Backup Forms
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);

  const [cfgForm, setCfgForm] = useState({
    cores: "",
    sockets: "",
    memory: "",
    onboot: false,
    tags: "",
    description: "",
    cdrom: "",
    net0Bridge: "",
    net0Tag: "",
    net0Disconnect: false,
  });
  const [cfgSaving, setCfgSaving] = useState(false);

  const [resizeForm, setResizeForm] = useState({ disk: "", amount: "10", unit: "G" });
  const [resizeSaving, setResizeSaving] = useState(false);

  const [snapForm, setSnapForm] = useState({ snapname: "", description: "", vmstate: false });
  const [snapBusy, setSnapBusy] = useState(false);

  const [cloneForm, setCloneForm] = useState({
    name: "",
    newid: "",
    full: true,
    storage: "",
    description: "",
  });
  const [cloneBusy, setCloneBusy] = useState(false);

  const [guestBackupForm, setGuestBackupForm] = useState({
    storage: "",
    mode: "snapshot",
    compress: "zstd",
    notesTemplate: "{{guestname}}",
  });
  const [guestBackupBusy, setGuestBackupBusy] = useState(false);

  // ---- Storage Management Tab State ----
  const [storageConfigs, setStorageConfigs] = useState<PveStorageConfig[]>([]);
  const [storageCfgLoading, setStorageCfgLoading] = useState(false);
  const [browseNode, setBrowseNode] = useState<string>("");
  const [browseStorage, setBrowseStorage] = useState<string>("");
  const [browseContentFilter, setBrowseContentFilter] = useState<string>("all");
  const [storageContents, setStorageContents] = useState<PveStorageContentItem[]>([]);
  const [storageContentLoading, setStorageContentLoading] = useState(false);

  const [storageDialogOpen, setStorageDialogOpen] = useState(false);
  const [storageDialogMode, setStorageDialogMode] = useState<"create" | "edit">("create");
  const [storageForm, setStorageForm] = useState({
    storage: "",
    type: "cifs",
    content: ["iso", "backup"] as string[],
    disable: false,
    server: "",
    share: "",
    exportPath: "",
    path: "",
    datastore: "",
    username: "",
    password: "",
    smbversion: "default",
    fingerprint: "",
  });
  const [storageSaving, setStorageSaving] = useState(false);

  const [downloadDialogOpen, setDownloadDialogOpen] = useState(false);
  const [downloadForm, setDownloadForm] = useState({
    url: "",
    filename: "",
    content: "iso",
    checksum: "",
    checksumAlgorithm: "",
  });
  const [downloadBusy, setDownloadBusy] = useState(false);

  // ---- Backup & Schedule Tab State ----
  const [backupJobs, setBackupJobs] = useState<PveBackupJob[]>([]);
  const [backupJobsLoading, setBackupJobsLoading] = useState(false);
  const [backupArchives, setBackupArchives] = useState<Array<PveStorageContentItem & { node: string; storage: string }>>([]);
  const [backupArchivesLoading, setBackupArchivesLoading] = useState(false);

  const [jobDialogOpen, setJobDialogOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [jobForm, setJobForm] = useState({
    schedule: "sun 02:00",
    storage: "",
    mode: "snapshot",
    compress: "zstd",
    all: true,
    vmid: "",
    enabled: true,
    keepLast: "4",
    notesTemplate: "{{guestname}}",
  });
  const [jobSaving, setJobSaving] = useState(false);

  const [manualBackupOpen, setManualBackupOpen] = useState(false);
  const [manualBackupForm, setManualBackupForm] = useState({
    node: "",
    vmid: "",
    storage: "",
    mode: "snapshot",
    compress: "zstd",
    notesTemplate: "{{guestname}}",
  });
  const [manualBackupBusy, setManualBackupBusy] = useState(false);

  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [restoreForm, setRestoreForm] = useState({
    node: "",
    archive: "",
    type: "qemu",
    vmid: "",
    storage: "",
    force: false,
    start: false,
  });
  const [restoreBusy, setRestoreBusy] = useState(false);

  // ---- Node Maintenance & Tasks Tab State ----
  const [selectedNodeName, setSelectedNodeName] = useState<string>("");
  const [nodeRrdTf, setNodeRrdTf] = useState<RrdTimeframe>("hour");
  const [nodeRrd, setNodeRrd] = useState<PveRrdPoint[]>([]);
  const [nodeRrdLoading, setNodeRrdLoading] = useState(false);
  const [nodeSystem, setNodeSystem] = useState<PveNodeSystem | null>(null);
  const [nodeSystemLoading, setNodeSystemLoading] = useState(false);
  const [aptRefreshing, setAptRefreshing] = useState(false);

  // Task Log Dialog
  const [taskLogTarget, setTaskLogTarget] = useState<PveTask | null>(null);
  const [taskLogData, setTaskLogData] = useState<PveTaskLogResponse | null>(null);
  const [taskLogLoading, setTaskLogLoading] = useState(false);

  // Console Modal & Confirm Dialogs
  const [consoleSession, setConsoleSession] = useState<ConsoleSessionState | null>(null);
  const [consoleReconnectFn, setConsoleReconnectFn] = useState<(() => Promise<void>) | null>(null);
  const [protectedPrompt, setProtectedPrompt] = useState<ProtectedPromptState | null>(null);
  const [protectedTypedName, setProtectedTypedName] = useState("");
  const [protectedPurge, setProtectedPurge] = useState(true);
  const [protectedBusy, setProtectedBusy] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: React.ReactNode;
    confirmLabel?: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const intentHandledRef = useRef(false);
  const overviewInFlightRef = useRef(false);

  // ============================================================================
  // Data Loaders
  // ============================================================================

  const loadHosts = useCallback(async () => {
    try {
      const res = await apiGet<{ hosts: PveHost[] }>("/api/pve/hosts");
      setHostsList(Array.isArray(res?.hosts) ? res.hosts : []);
    } catch {
      // fallback to overview.hosts
    }
  }, []);

  const loadOverview = useCallback(
    async (opts?: { silent?: boolean; hostIdOverride?: string }) => {
      if (overviewInFlightRef.current) return;
      overviewInFlightRef.current = true;
      const targetHost = opts?.hostIdOverride ?? selectedHostId;
      if (!opts?.silent) setRefreshing(true);
      try {
        const data = await apiGet<PveOverviewResponse>(
          appendQuery("/api/pve/overview", { hostId: targetHost })
        );
        setOverview(data);
        setLoadError("");
      } catch (err) {
        const msg = errMsg(err, "加载 PVE 概览失败");
        setLoadError(msg);
        if (!opts?.silent) pushToast(msg, "error");
      } finally {
        setLoading(false);
        setRefreshing(false);
        overviewInFlightRef.current = false;
      }
    },
    [selectedHostId, pushToast]
  );

  useEffect(() => {
    void loadHosts();
  }, [loadHosts]);

  useEffect(() => {
    void loadOverview({ silent: false });
  }, [loadOverview]);

  // Auto-poll every 10s when tab is visible
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") {
        void loadOverview({ silent: true });
      }
    };
    const timer = window.setInterval(tick, 10000);
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void loadOverview({ silent: true });
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [loadOverview]);

  // Derived active hostId for single-host APIs
  const effectiveHostId = useMemo(() => {
    if (selectedHostId && selectedHostId !== "all") return selectedHostId;
    if (overview?.activeHostId && overview.activeHostId !== "all") return overview.activeHostId;
    return overview?.nodes?.[0]?.hostId || "";
  }, [selectedHostId, overview]);

  // Sync default node/storage selections when overview arrives
  useEffect(() => {
    const nodes = overview?.nodes || [];
    if (nodes.length > 0 && !nodes.some((n) => n.node === selectedNodeName)) {
      setSelectedNodeName(nodes[0].node);
    }
    if (nodes.length > 0 && !nodes.some((n) => n.node === browseNode)) {
      setBrowseNode(nodes[0].node);
    }
    const storages = overview?.storages || [];
    if (storages.length > 0 && !storages.some((s) => s.storage === browseStorage)) {
      setBrowseStorage(storages[0].storage);
    }
    if (storages.length > 0) {
      setGuestBackupForm((prev) => {
        if (prev.storage && storages.some((s) => s.storage === prev.storage)) return prev;
        const preferred =
          storages.find((s) => s.content.includes("backup"))?.storage || storages[0].storage;
        return { ...prev, storage: preferred };
      });
    }
  }, [overview, selectedNodeName, browseNode, browseStorage]);

  // ============================================================================
  // Guest Detail Loaders & Intent Handling
  // ============================================================================

  const loadGuestDetail = useCallback(
    async (ref: { hostId: string; node: string; type: "qemu" | "lxc"; vmid: number }) => {
      setGuestDetailLoading(true);
      try {
        const d = await apiGet<PveGuestDetail>(
          appendQuery(
            `/api/pve/nodes/${encodeURIComponent(ref.node)}/${ref.type}/${ref.vmid}/detail`,
            { hostId: ref.hostId }
          )
        );
        setGuestDetail(d);
        const net0 = d.networks?.find((n) => n.key === "net0") || d.networks?.[0];
        const cdDisk = d.disks?.find((dk) => dk.media === "cdrom" || dk.key === "ide2");
        setCfgForm({
          cores: String(d.cores || d.cpus || 1),
          sockets: String(d.sockets || 1),
          memory: String(d.memoryMb || Math.round((d.maxmem || 0) / (1024 * 1024)) || 1024),
          onboot: Boolean(d.onboot),
          tags: d.tags || "",
          description: d.description || "",
          cdrom: cdDisk?.volume && cdDisk.volume !== "none" ? cdDisk.volume : "",
          net0Bridge: net0?.bridge || "",
          net0Tag: net0?.tag || "",
          net0Disconnect: Boolean(net0?.linkDown),
        });
        const resizableDisks = (d.disks || []).filter(
          (dk) => dk.media !== "cdrom" && /^(scsi|virtio|sata|ide|mp)\d+$|^rootfs$/.test(dk.key)
        );
        setResizeForm((prev) => ({
          ...prev,
          disk: resizableDisks[0]?.key || "",
        }));
        setCloneForm({
          name: `${d.name}-clone`,
          newid: "",
          full: true,
          storage: "",
          description: `Clone of ${d.name} (#${d.vmid})`,
        });
      } catch (err) {
        pushToast(errMsg(err, "获取实例详情失败"), "error");
      } finally {
        setGuestDetailLoading(false);
      }
    },
    [pushToast]
  );

  const loadGuestRrd = useCallback(
    async (
      ref: { hostId: string; node: string; type: "qemu" | "lxc"; vmid: number },
      tf: RrdTimeframe
    ) => {
      setGuestRrdLoading(true);
      try {
        const res = await apiGet<{ points: PveRrdPoint[] }>(
          appendQuery(
            `/api/pve/nodes/${encodeURIComponent(ref.node)}/${ref.type}/${ref.vmid}/rrd`,
            { timeframe: tf, hostId: ref.hostId }
          )
        );
        setGuestRrd(Array.isArray(res?.points) ? res.points : []);
      } catch {
        setGuestRrd([]);
      } finally {
        setGuestRrdLoading(false);
      }
    },
    []
  );

  const openGuestDetail = useCallback(
    (vm: PveGuest) => {
      const ref = { hostId: vm.hostId, node: vm.node, type: vm.type, vmid: vm.vmid };
      setSelectedGuestRef(ref);
      setGuestSubTab("overview");
      setGuestRrdTf("hour");
      setRenameOpen(false);
      void loadGuestDetail(ref);
      void loadGuestRrd(ref, "hour");
    },
    [loadGuestDetail, loadGuestRrd]
  );

  // Console Launchers
  const openVncConsole = useCallback(
    async (vm: { hostId: string; node: string; type: "qemu" | "lxc"; vmid: number; name?: string }) => {
      const issue = async () => {
        const res = await apiPost<any>(
          `/api/pve/nodes/${encodeURIComponent(vm.node)}/${vm.type}/${vm.vmid}/vnc-session`,
          { hostId: vm.hostId }
        );
        setConsoleSession({
          kind: "vnc",
          title: `${res.vmName || vm.name || `VM ${vm.vmid}`} (#${vm.vmid}) VNC`,
          wsPath: res.wsPath,
          expiresInSec: Number(res.expiresInSec || 30),
          issuedAt: Date.now(),
          hostId: res.hostId,
          hostName: res.hostName,
          node: res.node,
          type: res.type,
          vmid: res.vmid,
          isDemo: res.isDemo,
          publicUrl: overview?.publicUrl || "",
        });
      };
      try {
        await issue();
        setConsoleReconnectFn(() => issue);
      } catch (err) {
        pushToast(errMsg(err, "启动 VNC 会话失败"), "error");
      }
    },
    [overview?.publicUrl, pushToast]
  );

  const openTermConsole = useCallback(
    async (target: { hostId?: string; node: string; type: "node" | "lxc"; vmid?: number }) => {
      const issue = async () => {
        const res = await apiPost<any>(
          `/api/pve/nodes/${encodeURIComponent(target.node)}/term-session`,
          {
            hostId: target.hostId || effectiveHostId,
            type: target.type,
            ...(target.type === "lxc" && target.vmid ? { vmid: target.vmid } : {}),
          }
        );
        setConsoleSession({
          kind: "term",
          title: res.title || `${target.node} 终端`,
          wsPath: res.wsPath,
          expiresInSec: Number(res.expiresInSec || 30),
          issuedAt: Date.now(),
          hostId: res.hostId,
          hostName: res.hostName,
          node: res.node,
          type: res.type,
          vmid: res.vmid,
          isDemo: res.isDemo,
          publicUrl: overview?.publicUrl || "",
        });
      };
      try {
        await issue();
        setConsoleReconnectFn(() => issue);
      } catch (err) {
        pushToast(errMsg(err, "启动终端会话失败"), "error");
      }
    },
    [effectiveHostId, overview?.publicUrl, pushToast]
  );

  // Honor sessionStorage['homenet.pveIntent'] on mount once overview loads
  useEffect(() => {
    if (intentHandledRef.current || !overview?.vms) return;
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem("homenet.pveIntent");
    } catch {
      raw = null;
    }
    if (!raw) {
      intentHandledRef.current = true;
      return;
    }
    let targetVmid: number | null = null;
    let targetAction = "detail";
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        targetVmid = Number(parsed.vmid);
        targetAction = String(parsed.action || "detail");
      } else {
        targetVmid = Number(parsed);
      }
    } catch {
      targetVmid = Number(raw);
    }
    try {
      sessionStorage.removeItem("homenet.pveIntent");
    } catch {
      // ignore
    }
    intentHandledRef.current = true;

    if (targetVmid && Number.isFinite(targetVmid)) {
      const match = overview.vms.find((v) => Number(v.vmid) === targetVmid);
      if (match) {
        openGuestDetail(match);
        if (targetAction === "console") {
          if (match.type === "lxc") {
            void openTermConsole({ hostId: match.hostId, node: match.node, type: "lxc", vmid: match.vmid });
          } else {
            void openVncConsole(match);
          }
        }
      }
    }
  }, [overview, openGuestDetail, openTermConsole, openVncConsole]);

  // ============================================================================
  // Tab-Specific Loaders (Storage / Backup / Maintenance)
  // ============================================================================

  const loadStorageConfigs = useCallback(async () => {
    setStorageCfgLoading(true);
    try {
      const res = await apiGet<{ storages: PveStorageConfig[] }>(
        appendQuery("/api/pve/storages/config", { hostId: effectiveHostId })
      );
      setStorageConfigs(Array.isArray(res?.storages) ? res.storages : []);
    } catch (err) {
      pushToast(errMsg(err, "加载存储配置失败"), "error");
    } finally {
      setStorageCfgLoading(false);
    }
  }, [effectiveHostId, pushToast]);

  const loadStorageContent = useCallback(
    async (node: string, storage: string, contentFilter = "all") => {
      if (!node || !storage) return;
      setStorageContentLoading(true);
      try {
        const res = await apiGet<{ items: PveStorageContentItem[] }>(
          appendQuery(
            `/api/pve/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/content`,
            {
              content: contentFilter === "all" ? "" : contentFilter,
              hostId: effectiveHostId,
            }
          )
        );
        setStorageContents(Array.isArray(res?.items) ? res.items : []);
      } catch (err) {
        setStorageContents([]);
        pushToast(errMsg(err, "获取存储卷内容失败"), "error");
      } finally {
        setStorageContentLoading(false);
      }
    },
    [effectiveHostId, pushToast]
  );

  const loadBackupJobs = useCallback(async () => {
    setBackupJobsLoading(true);
    try {
      const res = await apiGet<{ jobs: PveBackupJob[] }>(
        appendQuery("/api/pve/backup-jobs", { hostId: effectiveHostId })
      );
      setBackupJobs(Array.isArray(res?.jobs) ? res.jobs : []);
    } catch (err) {
      pushToast(errMsg(err, "获取备份计划失败"), "error");
    } finally {
      setBackupJobsLoading(false);
    }
  }, [effectiveHostId, pushToast]);

  const loadBackupArchives = useCallback(async () => {
    const storages = (overview?.storages || []).filter(
      (s) => s.online && s.content.split(",").map((c) => c.trim()).includes("backup")
    );
    if (storages.length === 0) {
      setBackupArchives([]);
      return;
    }
    setBackupArchivesLoading(true);
    try {
      const results = await Promise.all(
        storages.slice(0, 6).map(async (st) => {
          try {
            const res = await apiGet<{ items: PveStorageContentItem[] }>(
              appendQuery(
                `/api/pve/nodes/${encodeURIComponent(st.node)}/storage/${encodeURIComponent(st.storage)}/content`,
                { content: "backup", hostId: st.hostId }
              )
            );
            return (res?.items || []).map((item) => ({ ...item, node: st.node, storage: st.storage }));
          } catch {
            return [];
          }
        })
      );
      setBackupArchives(results.flat().sort((a, b) => (b.ctime || 0) - (a.ctime || 0)));
    } finally {
      setBackupArchivesLoading(false);
    }
  }, [overview?.storages]);

  const loadNodeRrd = useCallback(
    async (node: string, tf: RrdTimeframe) => {
      if (!node) return;
      const nodeObj = overview?.nodes?.find((n) => n.node === node);
      setNodeRrdLoading(true);
      try {
        const res = await apiGet<{ points: PveRrdPoint[] }>(
          appendQuery(`/api/pve/nodes/${encodeURIComponent(node)}/rrd`, {
            timeframe: tf,
            hostId: nodeObj?.hostId || effectiveHostId,
          })
        );
        setNodeRrd(Array.isArray(res?.points) ? res.points : []);
      } catch {
        setNodeRrd([]);
      } finally {
        setNodeRrdLoading(false);
      }
    },
    [overview?.nodes, effectiveHostId]
  );

  const loadNodeSystem = useCallback(
    async (node: string) => {
      if (!node) return;
      const nodeObj = overview?.nodes?.find((n) => n.node === node);
      setNodeSystemLoading(true);
      try {
        const res = await apiGet<PveNodeSystem>(
          appendQuery(`/api/pve/nodes/${encodeURIComponent(node)}/system`, {
            hostId: nodeObj?.hostId || effectiveHostId,
          })
        );
        setNodeSystem(res);
      } catch (err) {
        setNodeSystem(null);
        pushToast(errMsg(err, "加载节点系统信息失败"), "error");
      } finally {
        setNodeSystemLoading(false);
      }
    },
    [overview?.nodes, effectiveHostId, pushToast]
  );

  useEffect(() => {
    if (activeTab === "storage" && overview && overview.status !== "unconfigured") {
      void loadStorageConfigs();
    } else if (activeTab === "backup" && overview && overview.status !== "unconfigured") {
      void loadBackupJobs();
      void loadBackupArchives();
    } else if (activeTab === "maintenance" && selectedNodeName) {
      void loadNodeRrd(selectedNodeName, nodeRrdTf);
      void loadNodeSystem(selectedNodeName);
    }
  }, [activeTab, selectedNodeName, nodeRrdTf, effectiveHostId]);

  useEffect(() => {
    if (activeTab === "storage" && browseNode && browseStorage) {
      void loadStorageContent(browseNode, browseStorage, browseContentFilter);
    }
  }, [activeTab, browseNode, browseStorage, browseContentFilter, loadStorageContent]);

  // Task Log Polling
  const loadTaskLog = useCallback(async (task: PveTask) => {
    setTaskLogLoading(true);
    try {
      const res = await apiGet<PveTaskLogResponse>(
        appendQuery(
          `/api/pve/nodes/${encodeURIComponent(task.node)}/tasks/${encodeURIComponent(task.upid)}/log`,
          { start: 0, limit: 300, hostId: task.hostId }
        )
      );
      setTaskLogData(res);
    } catch (err) {
      pushToast(errMsg(err, "获取任务日志失败"), "error");
    } finally {
      setTaskLogLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (!taskLogTarget) return;
    void loadTaskLog(taskLogTarget);
  }, [taskLogTarget, loadTaskLog]);

  useEffect(() => {
    if (!taskLogTarget || !taskLogData?.active) return;
    const timer = window.setInterval(() => {
      void loadTaskLog(taskLogTarget);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [taskLogTarget, taskLogData?.active, loadTaskLog]);

  // ============================================================================
  // Actions: Power, Rename, Config, Resize, Snapshot, Clone, Destroy
  // ============================================================================

  const openProtectedPrompt = (opts: ProtectedPromptState) => {
    setProtectedTypedName("");
    setProtectedPurge(true);
    setProtectedPrompt(opts);
  };

  const executePowerAction = async (
    vm: { hostId: string; node: string; type: "qemu" | "lxc"; vmid: number; name: string },
    action: PowerAction,
    extra?: { forceProtected?: boolean; confirmVmName?: string }
  ) => {
    const busyKey = `${vm.hostId}:${vm.node}:${vm.type}:${vm.vmid}:${action}`;
    setPowerBusyKey(busyKey);
    try {
      await apiPost(
        `/api/pve/nodes/${encodeURIComponent(vm.node)}/${vm.type}/${vm.vmid}/power`,
        {
          hostId: vm.hostId,
          action,
          ...(extra?.forceProtected ? { forceProtected: true, confirmVmName: extra.confirmVmName } : {}),
        }
      );
      pushToast(`已向 ${vm.name} (#${vm.vmid}) 发送「${POWER_LABELS[action]}」指令`, "success");
      await loadOverview({ silent: true });
      if (selectedGuestRef && selectedGuestRef.vmid === vm.vmid && selectedGuestRef.node === vm.node) {
        void loadGuestDetail(selectedGuestRef);
      }
    } catch (err) {
      const locked = isProtectedVmLocked(err);
      if (locked) {
        const expected = locked.vmName || vm.name;
        openProtectedPrompt({
          title: `受保护实例二次确认 · ${POWER_LABELS[action]}`,
          description: `实例 #${vm.vmid} (${expected}) 已启用保护锁。请输入精确实例名称「${expected}」以强制执行「${POWER_LABELS[action]}」。`,
          expectedName: expected,
          vmid: vm.vmid,
          confirmLabel: `确认执行${POWER_LABELS[action]}`,
          onExecute: async (confirmVmName) => {
            await executePowerAction(vm, action, { forceProtected: true, confirmVmName });
          },
        });
        return;
      }
      pushToast(errMsg(err, `执行${POWER_LABELS[action]}失败`), "error");
    } finally {
      setPowerBusyKey("");
    }
  };

  const handleRenameGuest = async () => {
    if (!guestDetail || !renameValue.trim()) return;
    setRenameBusy(true);
    try {
      await apiPatch(
        `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}/name`,
        { hostId: guestDetail.hostId, name: renameValue.trim() }
      );
      pushToast(`实例 #${guestDetail.vmid} 已重命名为 ${renameValue.trim()}`, "success");
      setRenameOpen(false);
      await loadOverview({ silent: true });
      if (selectedGuestRef) await loadGuestDetail(selectedGuestRef);
    } catch (err) {
      pushToast(errMsg(err, "重命名失败"), "error");
    } finally {
      setRenameBusy(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestDetail) return;
    setCfgSaving(true);
    try {
      const payload: Record<string, any> = {
        hostId: guestDetail.hostId,
        cores: Number(cfgForm.cores),
        memory: Number(cfgForm.memory),
        onboot: cfgForm.onboot,
        tags: cfgForm.tags.trim(),
        description: cfgForm.description,
      };
      if (guestDetail.type === "qemu") {
        payload.sockets = Number(cfgForm.sockets || 1);
        if (cfgForm.cdrom.trim() !== "") {
          payload.cdrom = cfgForm.cdrom.trim();
        }
      }
      if (guestDetail.networks.some((n) => n.key === "net0")) {
        if (cfgForm.net0Bridge.trim()) payload.net0Bridge = cfgForm.net0Bridge.trim();
        payload.net0Tag = cfgForm.net0Tag.trim() === "" ? "" : Number(cfgForm.net0Tag);
        if (guestDetail.type === "qemu") {
          payload.net0Disconnect = cfgForm.net0Disconnect;
        }
      }
      await apiPatch(
        `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}/config`,
        payload
      );
      pushToast("实例配置已更新", "success");
      await loadOverview({ silent: true });
      if (selectedGuestRef) await loadGuestDetail(selectedGuestRef);
    } catch (err) {
      pushToast(errMsg(err, "更新配置失败"), "error");
    } finally {
      setCfgSaving(false);
    }
  };

  const handleResizeDisk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestDetail || !resizeForm.disk) return;
    const amt = Number.parseInt(resizeForm.amount, 10);
    if (!Number.isInteger(amt) || amt <= 0) {
      pushToast("请输入有效的正整数扩容增量", "warning");
      return;
    }
    const sizeStr = `+${amt}${resizeForm.unit}`;
    setConfirmState({
      open: true,
      title: "确认磁盘扩容",
      description: `即将为 ${guestDetail.name} (#${guestDetail.vmid}) 的磁盘 ${resizeForm.disk} 扩容 ${sizeStr}。磁盘扩容不可逆，确认继续？`,
      confirmLabel: "确认扩容",
      onConfirm: async () => {
        setResizeSaving(true);
        try {
          await apiPost(
            `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}/resize`,
            { hostId: guestDetail.hostId, disk: resizeForm.disk, size: sizeStr }
          );
          pushToast(`磁盘 ${resizeForm.disk} 已扩容 ${sizeStr}`, "success");
          await loadOverview({ silent: true });
          if (selectedGuestRef) await loadGuestDetail(selectedGuestRef);
        } finally {
          setResizeSaving(false);
        }
      },
    });
  };

  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestDetail || !snapForm.snapname.trim()) return;
    setSnapBusy(true);
    try {
      await apiPost(
        `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}/snapshots`,
        {
          hostId: guestDetail.hostId,
          snapname: snapForm.snapname.trim(),
          description: snapForm.description.trim(),
          vmstate: guestDetail.type === "qemu" ? snapForm.vmstate : false,
        }
      );
      pushToast(`快照「${snapForm.snapname.trim()}」创建任务已提交`, "success");
      setSnapForm({ snapname: "", description: "", vmstate: false });
      if (selectedGuestRef) await loadGuestDetail(selectedGuestRef);
    } catch (err) {
      pushToast(errMsg(err, "创建快照失败"), "error");
    } finally {
      setSnapBusy(false);
    }
  };

  const executeRollbackSnapshot = async (
    snapname: string,
    extra?: { forceProtected?: boolean; confirmVmName?: string }
  ) => {
    if (!guestDetail) return;
    try {
      await apiPost(
        `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}/snapshots/${encodeURIComponent(snapname)}/rollback`,
        {
          hostId: guestDetail.hostId,
          ...(extra?.forceProtected ? { forceProtected: true, confirmVmName: extra.confirmVmName } : {}),
        }
      );
      pushToast(`已提交回滚至快照「${snapname}」`, "success");
      await loadOverview({ silent: true });
      if (selectedGuestRef) await loadGuestDetail(selectedGuestRef);
    } catch (err) {
      const locked = isProtectedVmLocked(err);
      if (locked) {
        const expected = locked.vmName || guestDetail.name;
        openProtectedPrompt({
          title: "受保护实例快照回滚确认",
          description: `实例 #${guestDetail.vmid} (${expected}) 已启用保护锁。请输入精确实例名称「${expected}」以回滚至快照「${snapname}」。`,
          expectedName: expected,
          vmid: guestDetail.vmid,
          confirmLabel: "确认回滚快照",
          onExecute: async (confirmVmName) => {
            await executeRollbackSnapshot(snapname, { forceProtected: true, confirmVmName });
          },
        });
        return;
      }
      pushToast(errMsg(err, "快照回滚失败"), "error");
    }
  };

  const handleDeleteSnapshot = (snapname: string) => {
    if (!guestDetail) return;
    setConfirmState({
      open: true,
      title: "删除快照",
      description: `确认永久删除 ${guestDetail.name} 的快照「${snapname}」？此操作不可撤销。`,
      confirmLabel: "删除快照",
      destructive: true,
      onConfirm: async () => {
        await apiDelete(
          appendQuery(
            `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}/snapshots/${encodeURIComponent(snapname)}`,
            { hostId: guestDetail.hostId }
          )
        );
        pushToast(`快照「${snapname}」已删除`, "success");
        if (selectedGuestRef) await loadGuestDetail(selectedGuestRef);
      },
    });
  };

  const fetchNextVmid = async (hostId: string): Promise<string> => {
    try {
      const res = await apiGet<{ nextid: number }>(appendQuery("/api/pve/cluster/nextid", { hostId }));
      return res?.nextid ? String(res.nextid) : "";
    } catch (err) {
      pushToast(errMsg(err, "获取下一个可用 VMID 失败"), "error");
      return "";
    }
  };

  const handleCloneGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestDetail || !cloneForm.name.trim()) return;
    setCloneBusy(true);
    try {
      const res = await apiPost<{ newid: number; name: string }>(
        `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}/clone`,
        {
          hostId: guestDetail.hostId,
          name: cloneForm.name.trim(),
          ...(cloneForm.newid.trim() ? { newid: Number(cloneForm.newid) } : {}),
          full: cloneForm.full,
          ...(cloneForm.storage ? { storage: cloneForm.storage } : {}),
          description: cloneForm.description.trim(),
        }
      );
      pushToast(`克隆任务已启动：新实例 ${res.name} (#${res.newid})`, "success");
      await loadOverview({ silent: true });
    } catch (err) {
      pushToast(errMsg(err, "克隆实例失败"), "error");
    } finally {
      setCloneBusy(false);
    }
  };

  const handleQuickGuestBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestDetail || !guestBackupForm.storage) {
      pushToast("请选择目标备份存储", "warning");
      return;
    }
    setGuestBackupBusy(true);
    try {
      await apiPost(`/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/backup`, {
        hostId: guestDetail.hostId,
        vmid: guestDetail.vmid,
        storage: guestBackupForm.storage,
        mode: guestBackupForm.mode,
        compress: guestBackupForm.compress,
        notesTemplate: guestBackupForm.notesTemplate,
      });
      pushToast(`已启动 ${guestDetail.name} (#${guestDetail.vmid}) 备份任务`, "success");
      await loadOverview({ silent: true });
    } catch (err) {
      pushToast(errMsg(err, "发起备份失败"), "error");
    } finally {
      setGuestBackupBusy(false);
    }
  };

  const handleDestroyGuestPrompt = () => {
    if (!guestDetail) return;
    openProtectedPrompt({
      title: `销毁实例 · ${guestDetail.name} (#${guestDetail.vmid})`,
      description: `高危操作！销毁将永久删除实例 #${guestDetail.vmid} 及其关联磁盘（实例需先处于停止状态）。请输入精确名称「${guestDetail.name}」确认销毁。`,
      expectedName: guestDetail.name,
      vmid: guestDetail.vmid,
      confirmLabel: "永久销毁实例",
      showPurge: true,
      onExecute: async (confirmVmName, purge) => {
        await apiDelete(
          `/api/pve/nodes/${encodeURIComponent(guestDetail.node)}/${guestDetail.type}/${guestDetail.vmid}`,
          {
            hostId: guestDetail.hostId,
            confirmVmName,
            forceProtected: true,
            purge,
          }
        );
        pushToast(`已销毁实例 ${guestDetail.name} (#${guestDetail.vmid})`, "success");
        setSelectedGuestRef(null);
        setGuestDetail(null);
        await loadOverview({ silent: true });
      },
    });
  };

  // ============================================================================
  // Actions: Multi-Host CRUD
  // ============================================================================

  const resetHostForm = () => {
    setEditingHostId(null);
    setHostTestResult(null);
    setHostForm({
      name: "",
      url: "",
      apiToken: "",
      publicUrl: "",
      tlsInsecure: true,
      enabled: true,
      protectedVmids: "",
      vmIpHints: "",
    });
  };

  const startEditHost = (h: PveHost) => {
    setEditingHostId(h.id);
    setHostTestResult(null);
    setHostForm({
      name: h.name || "",
      url: h.url || "",
      apiToken: "",
      publicUrl: h.publicUrl || "",
      tlsInsecure: Boolean(h.tlsInsecure),
      enabled: h.enabled !== false,
      protectedVmids: (h.protectedVmids || []).join(","),
      vmIpHints: Object.entries(h.vmIpHints || {})
        .map(([k, v]) => `${k}=${v}`)
        .join(","),
    });
  };

  const handleTestHost = async (target?: PveHost) => {
    setHostTesting(true);
    setHostTestResult(null);
    try {
      const payload = target
        ? { id: target.id }
        : {
            id: editingHostId || "",
            url: hostForm.url.trim(),
            apiToken: hostForm.apiToken.trim(),
            tlsInsecure: hostForm.tlsInsecure,
          };
      const res = await apiPost<any>("/api/pve/hosts/test", payload);
      setHostTestResult({
        ok: Boolean(res?.ok),
        version: res?.version?.version || "",
        nodes: Array.isArray(res?.nodes) ? res.nodes : [],
        capabilities: res?.capabilities,
        error: res?.error,
      });
      if (res?.ok) {
        pushToast(`连接测试成功 · PVE ${res.version?.version || ""}`, "success");
      } else {
        pushToast(`连接测试失败：${res?.error || "未知错误"}`, "error");
      }
    } catch (err) {
      const msg = errMsg(err, "连接测试异常");
      setHostTestResult({ ok: false, error: msg });
      pushToast(msg, "error");
    } finally {
      setHostTesting(false);
    }
  };

  const handleSaveHost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hostForm.name.trim() || !hostForm.url.trim()) {
      pushToast("请填写主机名称与 PVE API 地址", "warning");
      return;
    }
    setHostSaving(true);
    try {
      const body: Record<string, any> = {
        name: hostForm.name.trim(),
        url: hostForm.url.trim(),
        publicUrl: hostForm.publicUrl.trim(),
        tlsInsecure: hostForm.tlsInsecure,
        enabled: hostForm.enabled,
        protectedVmids: hostForm.protectedVmids.trim(),
        vmIpHints: hostForm.vmIpHints.trim(),
      };
      if (hostForm.apiToken.trim()) {
        body.apiToken = hostForm.apiToken.trim();
      }
      if (editingHostId) {
        await apiPatch(`/api/pve/hosts/${encodeURIComponent(editingHostId)}`, body);
        pushToast(`已更新 PVE 主机「${body.name}」`, "success");
      } else {
        await apiPost("/api/pve/hosts", body);
        pushToast(`已添加 PVE 主机「${body.name}」`, "success");
      }
      resetHostForm();
      await loadHosts();
      await loadOverview({ silent: false });
    } catch (err) {
      pushToast(errMsg(err, "保存 PVE 主机失败"), "error");
    } finally {
      setHostSaving(false);
    }
  };

  const handleDeleteHost = (h: PveHost) => {
    setConfirmState({
      open: true,
      title: "删除 PVE 主机配置",
      description: `确认移除主机配置「${h.name}」(${h.url})？不会影响实际 Proxmox VE 服务器数据。`,
      confirmLabel: "删除配置",
      destructive: true,
      onConfirm: async () => {
        await apiDelete(`/api/pve/hosts/${encodeURIComponent(h.id)}`);
        pushToast(`已移除主机「${h.name}」`, "success");
        if (selectedHostId === h.id) setSelectedHostId("all");
        await loadHosts();
        await loadOverview({ silent: false });
      },
    });
  };

  // ============================================================================
  // Actions: Storage CRUD & Content
  // ============================================================================

  const openCreateStorageDialog = () => {
    setStorageDialogMode("create");
    setStorageForm({
      storage: "",
      type: "cifs",
      content: ["iso", "backup"],
      disable: false,
      server: "",
      share: "",
      exportPath: "",
      path: "",
      datastore: "",
      username: "",
      password: "",
      smbversion: "default",
      fingerprint: "",
    });
    setStorageDialogOpen(true);
  };

  const openEditStorageDialog = (cfg: PveStorageConfig) => {
    setStorageDialogMode("edit");
    setStorageForm({
      storage: cfg.storage,
      type: cfg.type,
      content: cfg.content
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean),
      disable: cfg.disable,
      server: cfg.server,
      share: cfg.share,
      exportPath: cfg.export,
      path: cfg.path,
      datastore: cfg.datastore,
      username: cfg.username,
      password: "",
      smbversion: "default",
      fingerprint: "",
    });
    setStorageDialogOpen(true);
  };

  const handleSaveStorage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!storageForm.storage.trim() || storageForm.content.length === 0) {
      pushToast("请填写存储 ID 并至少勾选一项内容类型", "warning");
      return;
    }
    setStorageSaving(true);
    try {
      if (storageDialogMode === "create") {
        const body: Record<string, any> = {
          hostId: effectiveHostId,
          storage: storageForm.storage.trim(),
          type: storageForm.type,
          content: storageForm.content.join(","),
        };
        if (storageForm.type === "cifs") {
          body.server = storageForm.server.trim();
          body.share = storageForm.share.trim();
          if (storageForm.username.trim()) body.username = storageForm.username.trim();
          if (storageForm.password) body.password = storageForm.password;
          if (storageForm.smbversion) body.smbversion = storageForm.smbversion;
        } else if (storageForm.type === "nfs") {
          body.server = storageForm.server.trim();
          body.export = storageForm.exportPath.trim();
        } else if (storageForm.type === "pbs") {
          body.server = storageForm.server.trim();
          body.datastore = storageForm.datastore.trim();
          body.username = storageForm.username.trim();
          body.password = storageForm.password;
          if (storageForm.fingerprint.trim()) body.fingerprint = storageForm.fingerprint.trim();
        } else if (storageForm.type === "dir") {
          body.path = storageForm.path.trim();
        }
        await apiPost("/api/pve/storages", body);
        pushToast(`已添加存储「${body.storage}」`, "success");
      } else {
        await apiPatch(`/api/pve/storages/${encodeURIComponent(storageForm.storage)}`, {
          hostId: effectiveHostId,
          content: storageForm.content.join(","),
          disable: storageForm.disable,
        });
        pushToast(`已更新存储「${storageForm.storage}」`, "success");
      }
      setStorageDialogOpen(false);
      await loadStorageConfigs();
      await loadOverview({ silent: true });
    } catch (err) {
      pushToast(errMsg(err, "保存存储配置失败"), "error");
    } finally {
      setStorageSaving(false);
    }
  };

  const handleDeleteStorage = (storageName: string) => {
    setConfirmState({
      open: true,
      title: "移除存储定义",
      description: `确认从 PVE 配置中移除存储「${storageName}」？该操作不会格式化底层共享或磁盘数据。`,
      confirmLabel: "移除存储",
      destructive: true,
      onConfirm: async () => {
        await apiDelete(
          appendQuery(`/api/pve/storages/${encodeURIComponent(storageName)}`, { hostId: effectiveHostId })
        );
        pushToast(`已移除存储「${storageName}」`, "success");
        await loadStorageConfigs();
        await loadOverview({ silent: true });
      },
    });
  };

  const handleDownloadUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!browseNode || !browseStorage) return;
    setDownloadBusy(true);
    try {
      await apiPost(
        `/api/pve/nodes/${encodeURIComponent(browseNode)}/storage/${encodeURIComponent(browseStorage)}/download-url`,
        {
          hostId: effectiveHostId,
          url: downloadForm.url.trim(),
          filename: downloadForm.filename.trim(),
          content: downloadForm.content,
          ...(downloadForm.checksum.trim() ? { checksum: downloadForm.checksum.trim() } : {}),
          ...(downloadForm.checksumAlgorithm ? { checksumAlgorithm: downloadForm.checksumAlgorithm } : {}),
        }
      );
      pushToast(`已提交下载任务：${downloadForm.filename.trim()}`, "success");
      setDownloadDialogOpen(false);
      setDownloadForm({ url: "", filename: "", content: "iso", checksum: "", checksumAlgorithm: "" });
      await loadStorageContent(browseNode, browseStorage, browseContentFilter);
      await loadOverview({ silent: true });
    } catch (err) {
      pushToast(errMsg(err, "发起 URL 下载失败"), "error");
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleDeleteVolume = (item: PveStorageContentItem) => {
    setConfirmState({
      open: true,
      title: "删除存储卷文件",
      description: `确认从 ${browseStorage} 永久删除「${item.volid}」(${fmtBytes(item.size)})？`,
      confirmLabel: "永久删除",
      destructive: true,
      onConfirm: async () => {
        await apiDelete(
          appendQuery(
            `/api/pve/nodes/${encodeURIComponent(browseNode)}/storage/${encodeURIComponent(browseStorage)}/content/${encodeURIComponent(item.volid)}`,
            { hostId: effectiveHostId }
          )
        );
        pushToast(`已删除卷 ${item.volid}`, "success");
        await loadStorageContent(browseNode, browseStorage, browseContentFilter);
      },
    });
  };

  // ============================================================================
  // Actions: Backup Jobs, Manual Backup & Restore
  // ============================================================================

  const openCreateJobDialog = () => {
    setEditingJobId(null);
    const defaultBackupStorage =
      (overview?.storages || []).find((s) => s.content.includes("backup"))?.storage ||
      overview?.storages?.[0]?.storage ||
      "local";
    setJobForm({
      schedule: "sun 02:00",
      storage: defaultBackupStorage,
      mode: "snapshot",
      compress: "zstd",
      all: true,
      vmid: "",
      enabled: true,
      keepLast: "4",
      notesTemplate: "{{guestname}}",
    });
    setJobDialogOpen(true);
  };

  const openEditJobDialog = (job: PveBackupJob) => {
    setEditingJobId(job.id);
    setJobForm({
      schedule: job.schedule,
      storage: job.storage,
      mode: job.mode || "snapshot",
      compress: job.compress || "zstd",
      all: job.all,
      vmid: job.vmid || "",
      enabled: job.enabled,
      keepLast: job.pruneBackups?.["keep-last"] ? String(job.pruneBackups["keep-last"]) : "",
      notesTemplate: job.notesTemplate || "",
    });
    setJobDialogOpen(true);
  };

  const handleSaveBackupJob = async (e: React.FormEvent) => {
    e.preventDefault();
    setJobSaving(true);
    try {
      const payload: Record<string, any> = {
        hostId: effectiveHostId,
        schedule: jobForm.schedule.trim(),
        storage: jobForm.storage.trim(),
        mode: jobForm.mode,
        compress: jobForm.compress,
        all: jobForm.all,
        enabled: jobForm.enabled,
        notesTemplate: jobForm.notesTemplate.trim(),
      };
      if (!jobForm.all) payload.vmid = jobForm.vmid.trim();
      if (jobForm.keepLast.trim()) payload.keepLast = Number(jobForm.keepLast);

      if (editingJobId) {
        await apiPatch(`/api/pve/backup-jobs/${encodeURIComponent(editingJobId)}`, payload);
        pushToast(`备份计划「${editingJobId}」已更新`, "success");
      } else {
        await apiPost("/api/pve/backup-jobs", payload);
        pushToast("已创建定时备份计划", "success");
      }
      setJobDialogOpen(false);
      await loadBackupJobs();
    } catch (err) {
      pushToast(errMsg(err, "保存备份计划失败"), "error");
    } finally {
      setJobSaving(false);
    }
  };

  const handleToggleJobEnabled = async (job: PveBackupJob, nextEnabled: boolean) => {
    try {
      await apiPatch(`/api/pve/backup-jobs/${encodeURIComponent(job.id)}`, {
        hostId: effectiveHostId,
        enabled: nextEnabled,
      });
      pushToast(`备份计划「${job.id}」已${nextEnabled ? "启用" : "停用"}`, "success");
      await loadBackupJobs();
    } catch (err) {
      pushToast(errMsg(err, "切换计划状态失败"), "error");
    }
  };

  const handleDeleteBackupJob = (job: PveBackupJob) => {
    setConfirmState({
      open: true,
      title: "删除备份计划",
      description: `确认删除定时备份计划「${job.id}」(${job.schedule} -> ${job.storage})？`,
      confirmLabel: "删除计划",
      destructive: true,
      onConfirm: async () => {
        await apiDelete(
          appendQuery(`/api/pve/backup-jobs/${encodeURIComponent(job.id)}`, { hostId: effectiveHostId })
        );
        pushToast(`已删除备份计划「${job.id}」`, "success");
        await loadBackupJobs();
      },
    });
  };

  const openManualBackupDialog = () => {
    const firstVm = overview?.vms?.[0];
    const defaultBackupStorage =
      (overview?.storages || []).find((s) => s.content.includes("backup"))?.storage ||
      overview?.storages?.[0]?.storage ||
      "local";
    setManualBackupForm({
      node: firstVm?.node || overview?.nodes?.[0]?.node || "",
      vmid: firstVm ? String(firstVm.vmid) : "",
      storage: defaultBackupStorage,
      mode: "snapshot",
      compress: "zstd",
      notesTemplate: "{{guestname}}",
    });
    setManualBackupOpen(true);
  };

  const handleRunManualBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualBackupForm.node || !manualBackupForm.vmid || !manualBackupForm.storage) {
      pushToast("请完整选择节点、实例与目标存储", "warning");
      return;
    }
    setManualBackupBusy(true);
    try {
      await apiPost(`/api/pve/nodes/${encodeURIComponent(manualBackupForm.node)}/backup`, {
        hostId: effectiveHostId,
        vmid: Number(manualBackupForm.vmid),
        storage: manualBackupForm.storage,
        mode: manualBackupForm.mode,
        compress: manualBackupForm.compress,
        notesTemplate: manualBackupForm.notesTemplate.trim(),
      });
      pushToast(`已发起实例 #${manualBackupForm.vmid} 的即时备份`, "success");
      setManualBackupOpen(false);
      await loadOverview({ silent: true });
      if (activeTab === "backup") void loadBackupArchives();
    } catch (err) {
      pushToast(errMsg(err, "发起备份任务失败"), "error");
    } finally {
      setManualBackupBusy(false);
    }
  };

  const openRestoreDialog = async (prefill?: { node?: string; archive?: string }) => {
    const archive = prefill?.archive || "";
    const inferredType = /vzdump-lxc-/i.test(archive) ? "lxc" : "qemu";
    const nextid = await fetchNextVmid(effectiveHostId);
    setRestoreForm({
      node: prefill?.node || overview?.nodes?.[0]?.node || "",
      archive,
      type: inferredType,
      vmid: nextid,
      storage:
        (overview?.storages || []).find((s) => s.content.includes("images") || s.content.includes("rootdir"))
          ?.storage || "",
      force: false,
      start: false,
    });
    setRestoreDialogOpen(true);
  };

  const executeRestoreBackup = async (extra?: { forceProtected?: boolean; confirmVmName?: string }) => {
    if (!restoreForm.node || !restoreForm.archive.trim()) {
      pushToast("请填写节点与备份归档 volid", "warning");
      return;
    }
    setRestoreBusy(true);
    try {
      const res = await apiPost<{ vmid: number; type: string }>(
        `/api/pve/nodes/${encodeURIComponent(restoreForm.node)}/backup/restore`,
        {
          hostId: effectiveHostId,
          archive: restoreForm.archive.trim(),
          type: restoreForm.type,
          ...(restoreForm.vmid.trim() ? { vmid: Number(restoreForm.vmid) } : {}),
          ...(restoreForm.storage.trim() ? { storage: restoreForm.storage.trim() } : {}),
          force: restoreForm.force,
          start: restoreForm.start,
          ...(extra?.forceProtected ? { forceProtected: true, confirmVmName: extra.confirmVmName } : {}),
        }
      );
      pushToast(`恢复任务已提交：${res.type.toUpperCase()} #${res.vmid}`, "success");
      setRestoreDialogOpen(false);
      await loadOverview({ silent: true });
    } catch (err) {
      const locked = isProtectedVmLocked(err);
      if (locked) {
        const expected = locked.vmName || `${restoreForm.type}-${restoreForm.vmid}`;
        openProtectedPrompt({
          title: "受保护实例覆盖恢复确认",
          description: `目标实例 #${restoreForm.vmid} (${expected}) 已启用保护锁。请输入精确实例名称「${expected}」以覆盖恢复。`,
          expectedName: expected,
          vmid: Number(restoreForm.vmid) || 0,
          confirmLabel: "确认覆盖恢复",
          onExecute: async (confirmVmName) => {
            await executeRestoreBackup({ forceProtected: true, confirmVmName });
          },
        });
        return;
      }
      pushToast(errMsg(err, "恢复备份失败"), "error");
    } finally {
      setRestoreBusy(false);
    }
  };

  // ============================================================================
  // Actions: Node Maintenance (APT / Services / Tasks)
  // ============================================================================

  const handleRefreshApt = async () => {
    if (!selectedNodeName) return;
    setAptRefreshing(true);
    try {
      const nodeObj = overview?.nodes?.find((n) => n.node === selectedNodeName);
      await apiPost(`/api/pve/nodes/${encodeURIComponent(selectedNodeName)}/apt/refresh`, {
        hostId: nodeObj?.hostId || effectiveHostId,
      });
      pushToast(`已触发节点 ${selectedNodeName} 的 APT 软件源刷新`, "success");
      await loadNodeSystem(selectedNodeName);
      await loadOverview({ silent: true });
    } catch (err) {
      pushToast(errMsg(err, "刷新 APT 失败"), "error");
    } finally {
      setAptRefreshing(false);
    }
  };

  const handleRestartService = (serviceName: string) => {
    if (!selectedNodeName) return;
    setConfirmState({
      open: true,
      title: `重启核心服务 · ${serviceName}`,
      description: `确认在节点 ${selectedNodeName} 上重启服务「${serviceName}」？重启 pveproxy 或网络相关服务可能导致短暂连接抖动。`,
      confirmLabel: "确认重启",
      destructive: true,
      onConfirm: async () => {
        const nodeObj = overview?.nodes?.find((n) => n.node === selectedNodeName);
        await apiPost(
          `/api/pve/nodes/${encodeURIComponent(selectedNodeName)}/services/${encodeURIComponent(serviceName)}/restart`,
          { hostId: nodeObj?.hostId || effectiveHostId }
        );
        pushToast(`已触发重启服务 ${serviceName}`, "success");
        await loadNodeSystem(selectedNodeName);
        await loadOverview({ silent: true });
      },
    });
  };

  const handleStopTask = (task: PveTask) => {
    setConfirmState({
      open: true,
      title: "中止运行中的任务",
      description: `确认中止节点 ${task.node} 上的任务 ${task.type} (${task.upid})？`,
      confirmLabel: "中止任务",
      destructive: true,
      onConfirm: async () => {
        await apiDelete(
          appendQuery(
            `/api/pve/nodes/${encodeURIComponent(task.node)}/tasks/${encodeURIComponent(task.upid)}`,
            { hostId: task.hostId }
          )
        );
        pushToast("已发送中止任务信号", "success");
        await loadOverview({ silent: true });
        if (taskLogTarget?.upid === task.upid) {
          void loadTaskLog(task);
        }
      },
    });
  };

  // ============================================================================
  // Computed Values
  // ============================================================================

  const hostOptions = useMemo(() => {
    const byId = new Map<string, PveHost>();
    for (const h of hostsList) byId.set(h.id, h);
    for (const h of overview?.hosts || []) {
      byId.set(h.id, { ...(byId.get(h.id) || {}), ...h });
    }
    return Array.from(byId.values());
  }, [hostsList, overview?.hosts]);

  const filteredGuests = useMemo(() => {
    const list = overview?.vms || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((vm) => {
      if (typeFilter !== "all" && vm.type !== typeFilter) return false;
      if (statusFilter === "running" && vm.status !== "running") return false;
      if (statusFilter === "stopped" && vm.status === "running") return false;
      if (!q) return true;
      return (
        String(vm.vmid).includes(q) ||
        vm.name.toLowerCase().includes(q) ||
        vm.node.toLowerCase().includes(q) ||
        (vm.ipHint || "").toLowerCase().includes(q) ||
        (vm.tags || "").toLowerCase().includes(q) ||
        (vm.osName || "").toLowerCase().includes(q)
      );
    });
  }, [overview?.vms, searchQuery, typeFilter, statusFilter]);

  const storageSummary = useMemo(() => {
    const list = overview?.storages || [];
    const online = list.filter((s) => s.online);
    const used = online.reduce((acc, s) => acc + (s.used || 0), 0);
    const total = online.reduce((acc, s) => acc + (s.total || 0), 0);
    const pct = total > 0 ? Math.round((used / total) * 1000) / 10 : 0;
    return { used, total, pct, onlineCount: online.length, totalCount: list.length };
  }, [overview?.storages]);

  const totalCores = useMemo(
    () => (overview?.nodes || []).reduce((acc, n) => acc + (n.online ? n.maxcpu || 0 : 0), 0),
    [overview?.nodes]
  );

  const backupCapableStorages = useMemo(
    () => (overview?.storages || []).filter((s) => s.content.includes("backup")),
    [overview?.storages]
  );

  const diskCapableStorages = useMemo(
    () =>
      (overview?.storages || []).filter(
        (s) => s.content.includes("images") || s.content.includes("rootdir")
      ),
    [overview?.storages]
  );

  const overallBadge = useMemo(() => {
    if (!overview) return null;
    if (overview.mode === "demo") return <StatusPill status="info" label="演示模式" />;
    if (overview.status === "connected") return <StatusPill status="success" label="集群在线" />;
    if (overview.status === "degraded") return <StatusPill status="warning" label="部分降级" />;
    if (overview.status === "unconfigured") return <StatusPill status="secondary" label="未配置" />;
    return <StatusPill status="destructive" label="连接异常" />;
  }, [overview]);

  // ============================================================================
  // Render
  // ============================================================================

  return (
    <PageFrame>
      <PageHeader
        title="Proxmox VE 虚拟化"
        description={
          overview?.version?.version
            ? `PVE ${overview.version.version} · 自动 10 秒刷新监控与实例状态`
            : "统一管理多台 Proxmox VE 宿主机、虚拟机、LXC 容器、存储与备份计划"
        }
        badge={overallBadge}
        actions={
          <>
            <Select
              value={selectedHostId}
              onValueChange={(val: any) => setSelectedHostId(String(val || "all"))}
              size="sm"
            >
              <SelectTrigger className="w-48">
                <SelectValue placeholder="选择 PVE 主机" />
              </SelectTrigger>
              <SelectContent>
                <SelectList>
                  <SelectItem value="all">全部已启用主机</SelectItem>
                  {hostOptions.map((h) => (
                    <SelectItem key={h.id} value={h.id}>
                      {h.name}
                    </SelectItem>
                  ))}
                </SelectList>
              </SelectContent>
            </Select>

            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void loadHosts();
                setHostsSheetOpen(true);
              }}
            >
              <GearSixIcon className="size-4" />
              主机配置
            </Button>

            {selectedNodeName && overview?.status !== "unconfigured" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void openTermConsole({ hostId: effectiveHostId, node: selectedNodeName, type: "node" })
                }
              >
                <TerminalWindowIcon className="size-4" />
                节点终端
              </Button>
            )}

            {overview?.publicUrl && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => window.open(safeUrl(overview.publicUrl), "_blank", "noopener,noreferrer")}
              >
                <ArrowSquareOutIcon className="size-4" />
                PVE Web
              </Button>
            )}

            <Button
              size="sm"
              variant="secondary"
              disabled={refreshing}
              onClick={() => void loadOverview({ silent: false })}
            >
              <ArrowsClockwiseIcon className={cn("size-4", refreshing && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      {loadError && (
        <Alert variant="destructive">
          <WarningCircleIcon className="size-4" />
          <AlertTitle>PVE 数据拉取异常</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      {overview && (overview.status === "degraded" || overview.status === "error") && overview.message && (
        <Alert variant={overview.status === "error" ? "destructive" : "default"}>
          <WarningCircleIcon className="size-4" />
          <AlertTitle>{overview.status === "error" ? "主机连接失败" : "部分主机连接异常"}</AlertTitle>
          <AlertDescription>{overview.message}</AlertDescription>
        </Alert>
      )}

      {loading ? (
        <LoadingGrid count={4} />
      ) : overview?.status === "unconfigured" ? (
        <SectionCard>
          <EmptyBlock
            icon={<HardDrivesIcon className="size-6" />}
            title="尚未配置 Proxmox VE 主机"
            description="添加一个或多个 Proxmox VE 节点的 API Token 后，即可管理虚拟机、容器、存储池与定时备份。"
            action={
              <Button onClick={() => setHostsSheetOpen(true)}>
                <PlusIcon className="size-4" />
                配置 PVE 主机
              </Button>
            }
          />
        </SectionCard>
      ) : (
        <>
          {/* KPI Strip */}
          <KpiStrip columns={5}>
            <KpiCard
              label="宿主机状态"
              value={`${overview?.summary?.nodesOnline ?? 0} / ${overview?.summary?.nodesTotal ?? 0}`}
              hint={
                overview?.nodes?.[0]
                  ? `${overview.nodes[0].node} · 运行 ${fmtDuration(overview.nodes[0].uptimeSec)}`
                  : `已配置 ${hostOptions.length} 台主机`
              }
              tone={
                (overview?.summary?.nodesOnline ?? 0) > 0
                  ? (overview?.summary?.nodesOnline ?? 0) === (overview?.summary?.nodesTotal ?? 0)
                    ? "success"
                    : "warning"
                  : "destructive"
              }
              icon={<HardDrivesIcon className="size-4" />}
            />

            <KpiCard
              label="运行中实例"
              value={`${(overview?.summary?.vmsRunning ?? 0) + (overview?.summary?.lxcRunning ?? 0)} / ${(overview?.summary?.vmsTotal ?? 0) + (overview?.summary?.lxcTotal ?? 0)}`}
              hint={`QEMU ${overview?.summary?.vmsRunning ?? 0}/${overview?.summary?.vmsTotal ?? 0} · LXC ${overview?.summary?.lxcRunning ?? 0}/${overview?.summary?.lxcTotal ?? 0}`}
              tone="info"
              icon={<DesktopIcon className="size-4" />}
            />

            <KpiCard
              label="总 CPU 使用率"
              value={`${(overview?.summary?.cpuPct ?? 0).toFixed(1)}%`}
              hint={`共 ${totalCores} 逻辑核心 · 负载 ${overview?.nodes?.[0]?.loadavg?.[0] || "—"}`}
              tone={pctTone(overview?.summary?.cpuPct) === "default" ? "info" : pctTone(overview?.summary?.cpuPct)}
              icon={<CpuIcon className="size-4" />}
            />

            <KpiCard
              label="总内存使用率"
              value={`${(overview?.summary?.memPct ?? 0).toFixed(1)}%`}
              hint={`${fmtBytes(overview?.summary?.memUsedBytes)} / ${fmtBytes(overview?.summary?.memTotalBytes)}`}
              tone={pctTone(overview?.summary?.memPct) === "default" ? "info" : pctTone(overview?.summary?.memPct)}
              icon={<MemoryIcon className="size-4" />}
            />

            <KpiCard
              label="存储使用率"
              value={`${storageSummary.pct.toFixed(1)}%`}
              hint={
                overview?.summary?.storageOffline
                  ? `${fmtBytes(storageSummary.used)} / ${fmtBytes(storageSummary.total)} · ${overview.summary.storageOffline} 离线`
                  : `${fmtBytes(storageSummary.used)} / ${fmtBytes(storageSummary.total)} (${storageSummary.onlineCount} 池)`
              }
              tone={
                (overview?.summary?.storageOffline ?? 0) > 0
                  ? "warning"
                  : pctTone(storageSummary.pct) === "default"
                    ? "success"
                    : pctTone(storageSummary.pct)
              }
              icon={<DatabaseIcon className="size-4" />}
            />
          </KpiStrip>

          {/* 4 Main Tabs */}
          <Tabs value={activeTab} onValueChange={(v: any) => setActiveTab(String(v || "guests"))}>
            <TabsList>
              <TabsTrigger value="guests" className="gap-1.5">
                <DesktopIcon className="size-4" />
                <span>虚拟机与容器</span>
                <Badge variant="secondary" className="font-mono tabular-nums">
                  {overview?.vms?.length ?? 0}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="storage" className="gap-1.5">
                <DatabaseIcon className="size-4" />
                <span>存储管理</span>
                <Badge variant="secondary" className="font-mono tabular-nums">
                  {overview?.storages?.length ?? 0}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="backup" className="gap-1.5">
                <ArchiveIcon className="size-4" />
                <span>备份与计划</span>
              </TabsTrigger>
              <TabsTrigger value="maintenance" className="gap-1.5">
                <WrenchIcon className="size-4" />
                <span>节点维护与任务</span>
                {(overview?.summary?.tasksFailed ?? 0) > 0 && (
                  <Badge variant="destructive" className="font-mono tabular-nums">
                    {overview?.summary?.tasksFailed}
                  </Badge>
                )}
              </TabsTrigger>
            </TabsList>

            {/* ==================== TAB 1: 虚拟机与容器 ==================== */}
            <TabsContent value="guests" className="space-y-4 pt-2">
              <ToolbarBar
                left={
                  <>
                    <div className="relative w-full sm:w-64">
                      <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="搜索名称、VMID、IP、标签..."
                        className="pl-8"
                      />
                    </div>

                    <SegmentedControl
                      size="sm"
                      value={typeFilter}
                      onValueChange={(v: any) => setTypeFilter(String(v || "all"))}
                    >
                      <SegmentedControlItem value="all">全部类型</SegmentedControlItem>
                      <SegmentedControlItem value="qemu">QEMU VM</SegmentedControlItem>
                      <SegmentedControlItem value="lxc">LXC 容器</SegmentedControlItem>
                    </SegmentedControl>

                    <SegmentedControl
                      size="sm"
                      value={statusFilter}
                      onValueChange={(v: any) => setStatusFilter(String(v || "all"))}
                    >
                      <SegmentedControlItem value="all">全部状态</SegmentedControlItem>
                      <SegmentedControlItem value="running">运行中</SegmentedControlItem>
                      <SegmentedControlItem value="stopped">已停止</SegmentedControlItem>
                    </SegmentedControl>
                  </>
                }
                right={
                  <SegmentedControl
                    size="sm"
                    value={guestViewMode}
                    onValueChange={(v: any) => setGuestViewMode(v === "table" ? "table" : "cards")}
                  >
                    <SegmentedControlItem value="cards" aria-label="卡片视图">
                      <SquaresFourIcon className="size-4" />
                    </SegmentedControlItem>
                    <SegmentedControlItem value="table" aria-label="表格视图">
                      <ListBulletsIcon className="size-4" />
                    </SegmentedControlItem>
                  </SegmentedControl>
                }
              />

              {filteredGuests.length === 0 ? (
                <SectionCard>
                  <EmptyBlock
                    icon={<DesktopIcon className="size-6" />}
                    title="未找到匹配的虚拟机或容器"
                    description="请调整搜索关键词或类型/状态筛选条件。"
                    action={
                      searchQuery || typeFilter !== "all" || statusFilter !== "all" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setSearchQuery("");
                            setTypeFilter("all");
                            setStatusFilter("all");
                          }}
                        >
                          重置筛选
                        </Button>
                      ) : undefined
                    }
                  />
                </SectionCard>
              ) : guestViewMode === "cards" ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {filteredGuests.map((vm) => {
                    const pill = guestStatusPill(vm.status);
                    const mem = getMemoryMeter(vm);
                    const disk = getDiskMeter(vm);
                    const isRunning = vm.status === "running";
                    const busyPrefix = `${vm.hostId}:${vm.node}:${vm.type}:${vm.vmid}:`;
                    const isBusy = powerBusyKey.startsWith(busyPrefix);
                    const cpuPct = isRunning ? Math.min(100, vm.cpuPct) : 0;
                    const cpus = vm.cpus;
                    const memPct = mem.pct;
                    const mu = vm.memoryUsage;
                    const memMax = mu?.allocatedBytes ?? vm.maxmem;
                    const memCompactSub = !isRunning
                      ? memMax > 0
                        ? `配额 ${fmtBytes(memMax, 0)}`
                        : undefined
                      : mu?.status === "reported" &&
                          mu.usedBytes != null &&
                          mu.totalBytes != null &&
                          mu.totalBytes > 0
                        ? `${fmtBytes(mu.usedBytes, 1)}/${fmtBytes(mu.totalBytes, 0)}`
                        : memMax > 0 && (mu?.hostBytes ?? vm.mem) != null && (mu?.hostBytes ?? vm.mem) >= 0
                          ? `${fmtBytes(mu?.hostBytes ?? vm.mem, 1)}/${fmtBytes(memMax, 0)}`
                          : memMax > 0
                            ? `配额 ${fmtBytes(memMax, 0)}`
                            : undefined;
                    const diskPct = disk.pct;
                    const du = vm.diskUsage;
                    const diskFs = du?.filesystem;
                    const diskAlloc = du?.allocatedBytes || vm.maxdisk || 0;
                    const diskCompactSub =
                      diskFs && diskFs.totalBytes > 0 && Number.isFinite(diskFs.usedBytes)
                        ? `${fmtBytes(diskFs.usedBytes, 1)}/${fmtBytes(diskFs.totalBytes, 0)}`
                        : du?.mappedBytes != null && du.allocatedBytes != null && du.allocatedBytes > 0
                          ? `${fmtBytes(du.mappedBytes, 1)}/${fmtBytes(du.allocatedBytes, 0)}`
                          : diskAlloc > 0
                            ? "已分配容量"
                            : undefined;

                    return (
                      <div
                        key={`${vm.hostId}:${vm.node}:${vm.type}:${vm.vmid}`}
                        className="flex flex-col justify-between gap-2.5 rounded-lg border border-border/80 bg-background p-3.5 transition-colors hover:border-foreground/20"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
                                #{vm.vmid}
                              </Badge>
                              <Badge variant={vm.type === "qemu" ? "secondary" : "info"} className="text-[11px]">
                                {vm.type === "qemu" ? "QEMU" : "LXC"}
                              </Badge>
                              {vm.protected && (
                                <Badge variant="warning" className="gap-1 text-[11px]">
                                  <ShieldCheckIcon className="size-3" />
                                  受保护
                                </Badge>
                              )}
                            </div>
                            <div
                              className="cursor-pointer truncate text-sm font-semibold text-foreground hover:text-primary"
                              onClick={() => openGuestDetail(vm)}
                            >
                              {vm.name}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                              <span>{vm.node}</span>
                              {vm.ipHint && <span className="font-mono">{vm.ipHint}</span>}
                              {vm.osName && <span className="truncate">{vm.osName}</span>}
                            </div>
                          </div>
                          <StatusPill status={pill.status} label={pill.label} />
                        </div>

                        <div className="grid grid-cols-3 gap-2 border-y border-border/60 py-2">
                          <ArcGauge
                            label="CPU"
                            value={cpuPct}
                            sublabel={cpus ? `${cpus} 核` : undefined}
                            unknown={!isRunning}
                          />
                          <ArcGauge
                            label="内存"
                            value={memPct ?? 0}
                            sublabel={memCompactSub}
                            unknown={memPct === null || !isRunning}
                          />
                          <ArcGauge
                            label="磁盘"
                            value={diskPct ?? 0}
                            valueText={diskPct === null ? (diskAlloc ? fmtBytes(diskAlloc, 0) : "—") : undefined}
                            sublabel={diskCompactSub}
                            unknown={diskPct === null}
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {isRunning ? `已运行 ${fmtDuration(vm.uptimeSec)}` : "已停机"}
                          </span>
                          <div className="flex items-center gap-1">
                            {isRunning ? (
                              <>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  title="重启"
                                  disabled={isBusy}
                                  onClick={() => void executePowerAction(vm, "reboot")}
                                >
                                  <ArrowClockwiseIcon className="size-3.5" />
                                </Button>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  title="安全关机"
                                  disabled={isBusy}
                                  onClick={() => void executePowerAction(vm, "shutdown")}
                                >
                                  <PowerIcon className="size-3.5" />
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                title="开机"
                                disabled={isBusy}
                                onClick={() => void executePowerAction(vm, "start")}
                              >
                                <PlayIcon className="size-3.5" />
                              </Button>
                            )}
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              title={vm.type === "lxc" ? "打开终端" : "打开 VNC"}
                              onClick={() =>
                                vm.type === "lxc"
                                  ? void openTermConsole({
                                      hostId: vm.hostId,
                                      node: vm.node,
                                      type: "lxc",
                                      vmid: vm.vmid,
                                    })
                                  : void openVncConsole(vm)
                              }
                            >
                              {vm.type === "lxc" ? (
                                <TerminalWindowIcon className="size-3.5" />
                              ) : (
                                <MonitorIcon className="size-3.5" />
                              )}
                            </Button>
                            <Button size="xs" variant="outline" onClick={() => openGuestDetail(vm)}>
                              详情
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <SectionCard flush>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-20">VMID</TableHead>
                        <TableHead>名称 / 节点</TableHead>
                        <TableHead className="w-24">状态</TableHead>
                        <TableHead className="w-32">IP</TableHead>
                        <TableHead className="w-28">CPU</TableHead>
                        <TableHead className="w-44">内存</TableHead>
                        <TableHead className="w-44">磁盘</TableHead>
                        <TableHead className="w-44 text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredGuests.map((vm) => {
                        const pill = guestStatusPill(vm.status);
                        const mem = getMemoryMeter(vm);
                        const disk = getDiskMeter(vm);
                        const isRunning = vm.status === "running";
                        const isBusy = powerBusyKey.startsWith(`${vm.hostId}:${vm.node}:${vm.type}:${vm.vmid}:`);
                        return (
                          <TableRow key={`${vm.hostId}:${vm.node}:${vm.type}:${vm.vmid}`}>
                            <TableCell className="font-mono tabular-nums">
                              <div className="flex items-center gap-1.5">
                                <span>{vm.vmid}</span>
                                <Badge variant={vm.type === "qemu" ? "secondary" : "info"} className="text-[10px]">
                                  {vm.type.toUpperCase()}
                                </Badge>
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  className="cursor-pointer font-medium text-foreground hover:text-primary hover:underline"
                                  onClick={() => openGuestDetail(vm)}
                                >
                                  {vm.name}
                                </button>
                                {vm.protected && (
                                  <ShieldCheckIcon className="size-3.5 shrink-0 text-warning" />
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground">{vm.node}</div>
                            </TableCell>
                            <TableCell>
                              <StatusPill status={pill.status} label={pill.label} />
                            </TableCell>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              {vm.ipHint || "—"}
                            </TableCell>
                            <TableCell className="font-mono text-xs tabular-nums">
                              <div>{isRunning ? `${vm.cpuPct.toFixed(1)}%` : "0.0%"}</div>
                              <div className="text-muted-foreground">{vm.cpus} 核</div>
                            </TableCell>
                            <TableCell>
                              <div className="space-y-1">
                                <div className="flex justify-between text-xs tabular-nums">
                                  <span className="font-mono">{mem.primary}</span>
                                  <span className="truncate text-muted-foreground">{fmtBytes(vm.maxmem)}</span>
                                </div>
                                <Progress value={mem.pct ?? 0} tone={mem.tone} thickness="thin" />
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="space-y-1">
                                <div className="flex justify-between text-xs tabular-nums">
                                  <span className="font-mono">{disk.primary}</span>
                                  <span className="truncate text-muted-foreground">{fmtBytes(vm.maxdisk)}</span>
                                </div>
                                <Progress value={disk.pct ?? 0} tone={disk.tone} thickness="thin" />
                              </div>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="inline-flex items-center gap-1">
                                {isRunning ? (
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    title="安全关机"
                                    disabled={isBusy}
                                    onClick={() => void executePowerAction(vm, "shutdown")}
                                  >
                                    <PowerIcon className="size-3.5" />
                                  </Button>
                                ) : (
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    title="开机"
                                    disabled={isBusy}
                                    onClick={() => void executePowerAction(vm, "start")}
                                  >
                                    <PlayIcon className="size-3.5" />
                                  </Button>
                                )}
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  title="控制台"
                                  onClick={() =>
                                    vm.type === "lxc"
                                      ? void openTermConsole({
                                          hostId: vm.hostId,
                                          node: vm.node,
                                          type: "lxc",
                                          vmid: vm.vmid,
                                        })
                                      : void openVncConsole(vm)
                                  }
                                >
                                  {vm.type === "lxc" ? (
                                    <TerminalWindowIcon className="size-3.5" />
                                  ) : (
                                    <MonitorIcon className="size-3.5" />
                                  )}
                                </Button>
                                <Button size="xs" variant="outline" onClick={() => openGuestDetail(vm)}>
                                  详情
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </SectionCard>
              )}
            </TabsContent>

            {/* ==================== TAB 2: 存储管理 ==================== */}
            <TabsContent value="storage" className="space-y-4 pt-2">
              <SectionCard
                title="存储池与配置"
                description="查看节点存储容量、在线状态，并管理外部 CIFS / NFS / PBS / 目录存储挂载"
                action={
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => void loadStorageConfigs()}>
                      <ArrowsClockwiseIcon className={cn("size-4", storageCfgLoading && "animate-spin")} />
                      刷新配置
                    </Button>
                    <Button size="sm" onClick={openCreateStorageDialog}>
                      <PlusIcon className="size-4" />
                      添加存储
                    </Button>
                  </div>
                }
                flush
              >
                {(overview?.storages?.length ?? 0) === 0 && storageConfigs.length === 0 ? (
                  <EmptyBlock
                    icon={<DatabaseIcon className="size-6" />}
                    title="暂无存储池"
                    description="请检查所选主机是否在线，或点击右上角添加存储。"
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>存储名称</TableHead>
                        <TableHead className="w-24">类型</TableHead>
                        <TableHead>内容类型 / 位置</TableHead>
                        <TableHead className="w-24">状态</TableHead>
                        <TableHead className="w-56">空间使用</TableHead>
                        <TableHead className="w-44 text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(overview?.storages || []).map((st) => {
                        const cfg = storageConfigs.find((c) => c.storage === st.storage);
                        const locationHint = cfg
                          ? cfg.server
                            ? `${cfg.server}${cfg.share ? `/${cfg.share}` : cfg.export || (cfg.datastore ? `:${cfg.datastore}` : "")}`
                            : cfg.path || "本地存储"
                          : st.node;
                        return (
                          <TableRow key={`${st.hostId}:${st.node}:${st.storage}`}>
                            <TableCell>
                              <div className="flex items-center gap-1.5 font-medium">
                                <span>{st.storage}</span>
                                {cfg?.builtin && <Badge variant="secondary">内置</Badge>}
                              </div>
                              <div className="text-xs text-muted-foreground">{st.node}</div>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className="font-mono text-xs uppercase">
                                {st.type}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1">
                                {st.content
                                  .split(",")
                                  .filter(Boolean)
                                  .map((c) => (
                                    <Badge key={c} variant="secondary" className="text-[11px]">
                                      {c}
                                    </Badge>
                                  ))}
                              </div>
                              <div className="mt-0.5 font-mono text-xs text-muted-foreground">{locationHint}</div>
                            </TableCell>
                            <TableCell>
                              <StatusPill
                                status={!st.enabled ? "secondary" : st.online ? "success" : "destructive"}
                                label={!st.enabled ? "已禁用" : st.online ? "在线" : "离线"}
                              />
                            </TableCell>
                            <TableCell>
                              <div className="space-y-1">
                                <div className="flex justify-between text-xs tabular-nums">
                                  <span className="font-mono">{st.usedPct.toFixed(1)}%</span>
                                  <span className="text-muted-foreground">
                                    {fmtBytes(st.used)} / {fmtBytes(st.total)}
                                  </span>
                                </div>
                                <Progress value={st.usedPct} tone={pctTone(st.usedPct)} thickness="thin" />
                              </div>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => {
                                    setBrowseNode(st.node);
                                    setBrowseStorage(st.storage);
                                  }}
                                >
                                  <FolderOpenIcon className="size-3.5" />
                                  内容
                                </Button>
                                {cfg && (
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    title="编辑存储"
                                    onClick={() => openEditStorageDialog(cfg)}
                                  >
                                    <PencilSimpleIcon className="size-3.5" />
                                  </Button>
                                )}
                                {cfg && !cfg.builtin && (
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    title="删除存储"
                                    onClick={() => handleDeleteStorage(st.storage)}
                                  >
                                    <TrashIcon className="size-3.5 text-destructive" />
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </SectionCard>

              {/* Storage Content Browser */}
              <SectionCard
                title="存储卷内容浏览"
                description="浏览 ISO 镜像、CT 模板、备份归档与虚拟磁盘卷，支持通过 URL 直接拉取镜像"
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      size="sm"
                      value={browseNode}
                      onValueChange={(v: any) => setBrowseNode(String(v || ""))}
                    >
                      <SelectTrigger className="w-36">
                        <SelectValue placeholder="节点" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          {(overview?.nodes || []).map((n) => (
                            <SelectItem key={n.node} value={n.node}>
                              {n.node}
                            </SelectItem>
                          ))}
                        </SelectList>
                      </SelectContent>
                    </Select>

                    <Select
                      size="sm"
                      value={browseStorage}
                      onValueChange={(v: any) => setBrowseStorage(String(v || ""))}
                    >
                      <SelectTrigger className="w-40">
                        <SelectValue placeholder="存储池" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          {(overview?.storages || [])
                            .filter((s) => !browseNode || s.node === browseNode)
                            .map((s) => (
                              <SelectItem key={s.storage} value={s.storage}>
                                {s.storage}
                              </SelectItem>
                            ))}
                        </SelectList>
                      </SelectContent>
                    </Select>

                    <Select
                      size="sm"
                      value={browseContentFilter}
                      onValueChange={(v: any) => setBrowseContentFilter(String(v || "all"))}
                    >
                      <SelectTrigger className="w-32">
                        <SelectValue placeholder="全部类型" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          <SelectItem value="all">全部类型</SelectItem>
                          <SelectItem value="iso">ISO 镜像</SelectItem>
                          <SelectItem value="vztmpl">CT 模板</SelectItem>
                          <SelectItem value="backup">备份归档</SelectItem>
                          <SelectItem value="images">VM 磁盘</SelectItem>
                          <SelectItem value="rootdir">容器根盘</SelectItem>
                          <SelectItem value="snippets">代码片段</SelectItem>
                        </SelectList>
                      </SelectContent>
                    </Select>

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!browseNode || !browseStorage}
                      onClick={() => setDownloadDialogOpen(true)}
                    >
                      <CloudArrowDownIcon className="size-4" />
                      URL 下载镜像
                    </Button>
                  </div>
                }
                flush
              >
                {storageContentLoading ? (
                  <div className="space-y-2 p-4">
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-8 w-full" />
                  </div>
                ) : storageContents.length === 0 ? (
                  <EmptyBlock
                    icon={<FolderOpenIcon className="size-6" />}
                    title="当前存储暂无匹配文件"
                    description="可切换存储池/筛选类型，或点击右上角「URL 下载镜像」拉取 ISO/CT 模板。"
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>卷标识 (VolID)</TableHead>
                        <TableHead className="w-24">类型</TableHead>
                        <TableHead className="w-24">格式</TableHead>
                        <TableHead className="w-24">VMID</TableHead>
                        <TableHead className="w-28">大小</TableHead>
                        <TableHead className="w-40">创建时间</TableHead>
                        <TableHead className="w-32 text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {storageContents.map((item) => (
                        <TableRow key={item.volid}>
                          <TableCell>
                            <div className="max-w-md truncate font-mono text-xs">{item.volid}</div>
                            {item.notes && (
                              <div className="truncate text-xs text-muted-foreground">{item.notes}</div>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary" className="text-[11px]">
                              {item.content}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {item.format || "—"}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {item.vmid ?? "—"}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {fmtBytes(item.size)}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground tabular-nums">
                            {formatUnixTime(item.ctime)}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1">
                              {item.content === "backup" && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() =>
                                    void openRestoreDialog({ node: browseNode, archive: item.volid })
                                  }
                                >
                                  恢复
                                </Button>
                              )}
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                title="删除文件"
                                onClick={() => handleDeleteVolume(item)}
                              >
                                <TrashIcon className="size-3.5 text-destructive" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </SectionCard>
            </TabsContent>

            {/* ==================== TAB 3: 备份与计划 ==================== */}
            <TabsContent value="backup" className="space-y-4 pt-2">
              <SectionCard
                title="定时备份计划"
                description="管理集群级 vzdump 定时任务、保留策略与启停状态"
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" onClick={openManualBackupDialog}>
                      <FloppyDiskIcon className="size-4" />
                      立即备份
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => void openRestoreDialog()}>
                      <ClockCounterClockwiseIcon className="size-4" />
                      从备份恢复
                    </Button>
                    <Button size="sm" onClick={openCreateJobDialog}>
                      <PlusIcon className="size-4" />
                      新建备份计划
                    </Button>
                  </div>
                }
                flush
              >
                {backupJobsLoading ? (
                  <div className="space-y-2 p-4">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                  </div>
                ) : backupJobs.length === 0 ? (
                  <EmptyBlock
                    icon={<ArchiveIcon className="size-6" />}
                    title="暂无定时备份计划"
                    description="点击右上角「新建备份计划」按周或按日自动备份虚拟机和容器。"
                    action={
                      <Button size="sm" onClick={openCreateJobDialog}>
                        <PlusIcon className="size-4" />
                        新建备份计划
                      </Button>
                    }
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-20">启用</TableHead>
                        <TableHead>计划 ID / 周期</TableHead>
                        <TableHead>备份范围</TableHead>
                        <TableHead className="w-32">目标存储</TableHead>
                        <TableHead className="w-32">模式 / 压缩</TableHead>
                        <TableHead className="w-28">保留策略</TableHead>
                        <TableHead className="w-40">下次运行</TableHead>
                        <TableHead className="w-28 text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {backupJobs.map((job) => (
                        <TableRow key={job.id}>
                          <TableCell>
                            <Switch
                              checked={job.enabled}
                              onCheckedChange={(checked: any) =>
                                void handleToggleJobEnabled(job, Boolean(checked))
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <div className="font-mono text-xs font-medium">{job.id}</div>
                            <div className="font-mono text-xs text-muted-foreground">{job.schedule}</div>
                          </TableCell>
                          <TableCell className="text-xs">
                            {job.all ? (
                              <Badge variant="info">全部实例</Badge>
                            ) : (
                              <span className="font-mono">VMID: {job.vmid || "—"}</span>
                            )}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{job.storage}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {job.mode} · {job.compress}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {job.pruneBackups?.["keep-last"]
                              ? `保留 ${job.pruneBackups["keep-last"]} 份`
                              : "默认"}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground tabular-nums">
                            {formatUnixTime(job.nextRun)}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                title="编辑计划"
                                onClick={() => openEditJobDialog(job)}
                              >
                                <PencilSimpleIcon className="size-3.5" />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                title="删除计划"
                                onClick={() => handleDeleteBackupJob(job)}
                              >
                                <TrashIcon className="size-3.5 text-destructive" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </SectionCard>

              {/* Recent Backup Archives */}
              <SectionCard
                title="可用备份归档"
                description="自动聚合支持 backup 内容的在线存储中的备份文件，支持一键恢复到新或指定 VMID"
                action={
                  <Button size="sm" variant="outline" onClick={() => void loadBackupArchives()}>
                    <ArrowsClockwiseIcon className={cn("size-4", backupArchivesLoading && "animate-spin")} />
                    刷新归档
                  </Button>
                }
                flush
              >
                {backupArchivesLoading ? (
                  <div className="space-y-2 p-4">
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-8 w-full" />
                  </div>
                ) : backupArchives.length === 0 ? (
                  <EmptyBlock
                    icon={<FloppyDiskIcon className="size-6" />}
                    title="未发现备份归档"
                    description="可通过上方「立即备份」生成归档，或在「存储管理」中确认备份存储在线。"
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>归档 VolID</TableHead>
                        <TableHead className="w-28">节点 / 存储</TableHead>
                        <TableHead className="w-24">VMID</TableHead>
                        <TableHead className="w-28">大小</TableHead>
                        <TableHead className="w-40">时间</TableHead>
                        <TableHead className="w-28 text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {backupArchives.map((item) => (
                        <TableRow key={`${item.node}:${item.volid}`}>
                          <TableCell>
                            <div className="max-w-lg truncate font-mono text-xs">{item.volid}</div>
                            {item.notes && (
                              <div className="truncate text-xs text-muted-foreground">{item.notes}</div>
                            )}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {item.node} / {item.storage}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {item.vmid ?? "—"}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {fmtBytes(item.size)}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground tabular-nums">
                            {formatUnixTime(item.ctime)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() =>
                                void openRestoreDialog({ node: item.node, archive: item.volid })
                              }
                            >
                              恢复
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </SectionCard>
            </TabsContent>

            {/* ==================== TAB 4: 节点维护与任务 ==================== */}
            <TabsContent value="maintenance" className="space-y-4 pt-2">
              <ToolbarBar
                left={
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      size="sm"
                      value={selectedNodeName}
                      onValueChange={(v: any) => setSelectedNodeName(String(v || ""))}
                    >
                      <SelectTrigger className="w-44">
                        <SelectValue placeholder="选择节点" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectList>
                          {(overview?.nodes || []).map((n) => (
                            <SelectItem key={n.node} value={n.node}>
                              {n.node} ({n.online ? "在线" : "离线"})
                            </SelectItem>
                          ))}
                        </SelectList>
                      </SelectContent>
                    </Select>

                    <SegmentedControl
                      size="sm"
                      value={nodeRrdTf}
                      onValueChange={(v: any) => setNodeRrdTf((v || "hour") as RrdTimeframe)}
                    >
                      <SegmentedControlItem value="hour">1 小时</SegmentedControlItem>
                      <SegmentedControlItem value="day">24 小时</SegmentedControlItem>
                      <SegmentedControlItem value="week">7 天</SegmentedControlItem>
                      <SegmentedControlItem value="month">30 天</SegmentedControlItem>
                    </SegmentedControl>
                  </div>
                }
                right={
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!selectedNodeName}
                      onClick={() =>
                        void openTermConsole({
                          hostId: effectiveHostId,
                          node: selectedNodeName,
                          type: "node",
                        })
                      }
                    >
                      <TerminalWindowIcon className="size-4" />
                      打开节点 Shell
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!selectedNodeName || nodeSystemLoading}
                      onClick={() => {
                        void loadNodeRrd(selectedNodeName, nodeRrdTf);
                        void loadNodeSystem(selectedNodeName);
                      }}
                    >
                      <ArrowsClockwiseIcon
                        className={cn("size-4", (nodeSystemLoading || nodeRrdLoading) && "animate-spin")}
                      />
                      刷新节点状态
                    </Button>
                  </div>
                }
              />

              {/* Host RRD SVG Charts */}
              <SectionCard
                title={`宿主机监控趋势 · ${selectedNodeName || "—"}`}
                description={
                  overview?.nodes?.find((n) => n.node === selectedNodeName)?.cpuModel ||
                  "实时 RRD 性能曲线"
                }
              >
                {nodeRrdLoading && nodeRrd.length === 0 ? (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <Skeleton className="h-44 w-full" />
                    <Skeleton className="h-44 w-full" />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    <RrdSvgChart
                      title="CPU & 内存使用率 (%)"
                      points={nodeRrd.length > 0 ? nodeRrd : overview?.rrd || []}
                      fixedMax={100}
                      series={[
                        {
                          key: "cpuPct",
                          label: "CPU",
                          unit: "%",
                          strokeClass: "stroke-primary",
                          dotClass: "bg-primary",
                        },
                        {
                          key: "memPct",
                          label: "内存",
                          unit: "%",
                          strokeClass: "stroke-info",
                          dotClass: "bg-info",
                        },
                      ]}
                    />
                    <RrdSvgChart
                      title="网络吞吐 (Mbps)"
                      points={nodeRrd.length > 0 ? nodeRrd : overview?.rrd || []}
                      series={[
                        {
                          key: "netInMbps",
                          label: "入站",
                          unit: " Mbps",
                          strokeClass: "stroke-success",
                          dotClass: "bg-success",
                        },
                        {
                          key: "netOutMbps",
                          label: "出站",
                          unit: " Mbps",
                          strokeClass: "stroke-warning",
                          dotClass: "bg-warning",
                        },
                      ]}
                    />
                  </div>
                )}
              </SectionCard>

              {/* SMART Disks & Core Services */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <SectionCard
                  title="物理磁盘与 SMART 健康"
                  description="节点块设备健康状态与 SSD 磨损评估"
                  flush
                >
                  {nodeSystemLoading && !nodeSystem ? (
                    <div className="space-y-2 p-4">
                      <Skeleton className="h-8 w-full" />
                      <Skeleton className="h-8 w-full" />
                    </div>
                  ) : !nodeSystem?.disks?.length ? (
                    <EmptyBlock
                      icon={<HardDrivesIcon className="size-6" />}
                      title="暂无磁盘信息"
                      description="未能从当前节点读取 SMART 磁盘列表。"
                    />
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>设备 / 型号</TableHead>
                          <TableHead className="w-24">容量</TableHead>
                          <TableHead className="w-24">健康</TableHead>
                          <TableHead className="w-28">寿命/磨损</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {nodeSystem.disks.map((d) => {
                          const ok = d.health.toUpperCase() === "PASSED" || d.health.toUpperCase() === "OK";
                          return (
                            <TableRow key={d.devpath}>
                              <TableCell>
                                <div className="font-mono text-xs font-medium">
                                  {d.devpath}{" "}
                                  <Badge variant="secondary" className="ml-1 text-[10px] uppercase">
                                    {d.type || "disk"}
                                  </Badge>
                                </div>
                                <div className="max-w-xs truncate text-xs text-muted-foreground">
                                  {d.model || "—"} {d.used ? `· ${d.used}` : ""}
                                </div>
                              </TableCell>
                              <TableCell className="font-mono text-xs tabular-nums">
                                {fmtBytes(d.size)}
                              </TableCell>
                              <TableCell>
                                <StatusPill
                                  status={ok ? "success" : d.health === "UNKNOWN" ? "secondary" : "destructive"}
                                  label={d.health}
                                />
                              </TableCell>
                              <TableCell className="font-mono text-xs tabular-nums">
                                {d.wearout != null ? `${d.wearout}%` : "—"}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </SectionCard>

                <SectionCard
                  title="核心系统服务"
                  description="仅开放白名单内 Proxmox 核心服务重启操作"
                  flush
                >
                  {nodeSystemLoading && !nodeSystem ? (
                    <div className="space-y-2 p-4">
                      <Skeleton className="h-8 w-full" />
                      <Skeleton className="h-8 w-full" />
                    </div>
                  ) : !nodeSystem?.services?.length ? (
                    <EmptyBlock
                      icon={<PulseIcon className="size-6" />}
                      title="暂无服务列表"
                      description="未能获取到节点核心服务状态。"
                    />
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>服务名称</TableHead>
                          <TableHead className="w-24">状态</TableHead>
                          <TableHead className="w-24 text-right">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {nodeSystem.services.map((svc) => {
                          const active =
                            svc.state === "running" || svc.activeState === "active";
                          return (
                            <TableRow key={svc.service}>
                              <TableCell>
                                <div className="font-mono text-xs font-medium">{svc.service}</div>
                                <div className="max-w-xs truncate text-xs text-muted-foreground">
                                  {svc.desc || "—"}
                                </div>
                              </TableCell>
                              <TableCell>
                                <StatusPill
                                  status={active ? "success" : "destructive"}
                                  label={svc.state || svc.activeState || "unknown"}
                                />
                              </TableCell>
                              <TableCell className="text-right">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => handleRestartService(svc.service)}
                                >
                                  重启
                                </Button>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </SectionCard>
              </div>

              {/* APT Updates */}
              <SectionCard
                title={
                  <span className="inline-flex items-center gap-2">
                    <span>APT 可用更新</span>
                    <Badge variant={nodeSystem?.aptUpdatesCount ? "warning" : "secondary"} className="font-mono">
                      {nodeSystem?.aptUpdatesCount ?? 0}
                    </Badge>
                  </span>
                }
                description="检查宿主机可升级软件包列表（仅刷新索引与展示，不自动执行升级）"
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!selectedNodeName || aptRefreshing}
                    onClick={() => void handleRefreshApt()}
                  >
                    <ArrowsClockwiseIcon className={cn("size-4", aptRefreshing && "animate-spin")} />
                    刷新软件源
                  </Button>
                }
                flush
              >
                {!nodeSystem?.aptUpdates?.length ? (
                  <EmptyBlock
                    icon={<PackageIcon className="size-6" />}
                    title="暂无待升级软件包"
                    description="当前节点软件包已是最新，或尚未执行过 APT 刷新。"
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>软件包</TableHead>
                        <TableHead className="w-40">当前版本</TableHead>
                        <TableHead className="w-40">新版本</TableHead>
                        <TableHead className="w-24">来源</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {nodeSystem.aptUpdates.slice(0, 15).map((pkg) => (
                        <TableRow key={pkg.pkg}>
                          <TableCell>
                            <div className="font-mono text-xs font-medium">{pkg.pkg}</div>
                            <div className="max-w-md truncate text-xs text-muted-foreground">
                              {pkg.title || "—"}
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {pkg.oldVersion || "—"}
                          </TableCell>
                          <TableCell className="font-mono text-xs text-foreground">
                            {pkg.newVersion || "—"}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-[11px]">
                              {pkg.origin || "Debian"}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </SectionCard>

              {/* Recent Cluster Tasks */}
              <SectionCard
                title="近期节点任务记录"
                description="点击「查看日志」可实时追踪任务输出，运行中的任务支持中止"
                flush
              >
                {!(overview?.tasks?.length) ? (
                  <EmptyBlock
                    icon={<ScrollIcon className="size-6" />}
                    title="暂无任务记录"
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-32">类型</TableHead>
                        <TableHead className="w-24">目标 ID</TableHead>
                        <TableHead className="w-28">节点</TableHead>
                        <TableHead className="w-32">操作人</TableHead>
                        <TableHead className="w-40">开始时间</TableHead>
                        <TableHead className="w-24">耗时</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead className="w-36 text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {overview.tasks.map((t) => {
                        const isRunning = t.status === "running" || !t.endtime;
                        return (
                          <TableRow key={t.upid}>
                            <TableCell className="font-mono text-xs font-medium">{t.type}</TableCell>
                            <TableCell className="font-mono text-xs">{t.id || "—"}</TableCell>
                            <TableCell className="text-xs text-muted-foreground">{t.node}</TableCell>
                            <TableCell className="font-mono text-xs text-muted-foreground">{t.user}</TableCell>
                            <TableCell className="text-xs text-muted-foreground tabular-nums">
                              {formatUnixTime(t.starttime)}
                            </TableCell>
                            <TableCell className="font-mono text-xs tabular-nums">
                              {isRunning ? "进行中" : fmtDuration(t.durationSec)}
                            </TableCell>
                            <TableCell>
                              <StatusPill
                                status={isRunning ? "info" : t.ok ? "success" : "destructive"}
                                label={isRunning ? "运行中" : t.ok ? "OK" : t.status.slice(0, 32)}
                              />
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => setTaskLogTarget(t)}
                                >
                                  日志
                                </Button>
                                {isRunning && (
                                  <Button
                                    size="xs"
                                    variant="destructive-outline"
                                    onClick={() => handleStopTask(t)}
                                  >
                                    中止
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </SectionCard>
            </TabsContent>
          </Tabs>
        </>
      )}

      {/* ==================================================================== */}
      {/* Sheet 1: Multi-Host Configuration                                    */}
      {/* ==================================================================== */}
      <Sheet open={hostsSheetOpen} onOpenChange={setHostsSheetOpen}>
        <SheetContent className="flex h-full flex-col overflow-hidden sm:max-w-2xl">
          <SheetHeader className="shrink-0 border-b border-border pb-3">
            <SheetTitle>PVE 多主机配置</SheetTitle>
            <SheetDescription>
              添加、编辑与连通性测试 Proxmox VE 主机。API Token 仅保存在后端数据库，界面不回传明文。
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
            {/* Existing Hosts List */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">
                  已配置主机 ({hostOptions.length})
                </span>
                {editingHostId && (
                  <Button size="xs" variant="ghost" onClick={resetHostForm}>
                    切换为新增主机
                  </Button>
                )}
              </div>

              {hostOptions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  暂无已保存的 PVE 主机，请在下方表单添加。
                </div>
              ) : (
                <div className="divide-y divide-border rounded-lg border border-border bg-card">
                  {hostOptions.map((h) => (
                    <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm text-foreground">{h.name}</span>
                          <StatusPill
                            status={
                              h.status === "connected" || h.status === "demo"
                                ? "success"
                                : !h.enabled
                                  ? "secondary"
                                  : h.status === "error"
                                    ? "destructive"
                                    : "info"
                            }
                            label={
                              h.status === "demo"
                                ? "演示"
                                : !h.enabled
                                  ? "已禁用"
                                  : h.status === "connected"
                                    ? `在线 ${h.version || ""}`
                                    : h.status === "error"
                                      ? "异常"
                                      : "待检测"
                            }
                          />
                        </div>
                        <div className="truncate font-mono text-xs text-muted-foreground">{h.url}</div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          <span>Token: {h.hasToken ? h.tokenMasked || "已配置" : "未配置"}</span>
                          {h.tlsInsecure && <span>· 跳过 TLS 校验</span>}
                          {(h.protectedVmids?.length ?? 0) > 0 && (
                            <span className="font-mono">
                              · 保护锁: {h.protectedVmids?.join(",")}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        {h.source !== "demo" && (
                          <>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={hostTesting}
                              onClick={() => void handleTestHost(h)}
                            >
                              <PlugsConnectedIcon className="size-3.5" />
                              测试
                            </Button>
                            <Button size="xs" variant="ghost" onClick={() => startEditHost(h)}>
                              编辑
                            </Button>
                            {h.id !== "env_default" && (
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                onClick={() => handleDeleteHost(h)}
                              >
                                <TrashIcon className="size-3.5 text-destructive" />
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <Separator />

            {/* Add / Edit Host Form */}
            <form onSubmit={handleSaveHost} className="space-y-3.5">
              <div className="text-sm font-semibold text-foreground">
                {editingHostId ? `编辑主机 (${editingHostId})` : "新增 PVE 主机"}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>主机名称</Label>
                  <Input
                    value={hostForm.name}
                    onChange={(e) => setHostForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="例如：主节点 PVE"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>API 地址 (URL)</Label>
                  <Input
                    value={hostForm.url}
                    onChange={(e) => setHostForm((p) => ({ ...p, url: e.target.value }))}
                    placeholder="https://192.168.1.10:8006"
                    className="font-mono text-xs"
                    required
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>
                  API Token {editingHostId ? "（留空则保留已有 Token）" : ""}
                </Label>
                <Input
                  type="password"
                  value={hostForm.apiToken}
                  onChange={(e) => setHostForm((p) => ({ ...p, apiToken: e.target.value }))}
                  placeholder="user@pam!tokenid=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label>公网 / 外链 Web 地址（可选）</Label>
                <Input
                  value={hostForm.publicUrl}
                  onChange={(e) => setHostForm((p) => ({ ...p, publicUrl: e.target.value }))}
                  placeholder="https://pve.example.com"
                  className="font-mono text-xs"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>受保护 VMID 列表（逗号分隔）</Label>
                  <Input
                    value={hostForm.protectedVmids}
                    onChange={(e) => setHostForm((p) => ({ ...p, protectedVmids: e.target.value }))}
                    placeholder="100,101"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>VM IP 提示映射（可选）</Label>
                  <Input
                    value={hostForm.vmIpHints}
                    onChange={(e) => setHostForm((p) => ({ ...p, vmIpHints: e.target.value }))}
                    placeholder="100=10.0.0.1,101=10.0.0.11"
                    className="font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 pt-1">
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={hostForm.tlsInsecure}
                    onCheckedChange={(v: any) => setHostForm((p) => ({ ...p, tlsInsecure: Boolean(v) }))}
                  />
                  <span>允许自签名证书 (TLS Insecure)</span>
                </label>

                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={hostForm.enabled}
                    onCheckedChange={(v: any) => setHostForm((p) => ({ ...p, enabled: Boolean(v) }))}
                  />
                  <span>启用该主机</span>
                </label>
              </div>

              {hostTestResult && (
                <Alert variant={hostTestResult.ok ? "default" : "destructive"}>
                  {hostTestResult.ok ? (
                    <CheckCircleIcon className="size-4" />
                  ) : (
                    <WarningCircleIcon className="size-4" />
                  )}
                  <AlertTitle>
                    {hostTestResult.ok
                      ? `连通性正常 · PVE ${hostTestResult.version || ""}`
                      : "连通性测试失败"}
                  </AlertTitle>
                  <AlertDescription className="space-y-1 text-xs">
                    {hostTestResult.ok ? (
                      <>
                        <div>
                          发现节点：
                          {hostTestResult.nodes?.map((n) => `${n.node}(${n.status})`).join("、") || "无"}
                        </div>
                        {hostTestResult.capabilities && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {Object.entries(hostTestResult.capabilities)
                              .filter(([, ok]) => ok)
                              .map(([k]) => (
                                <Badge key={k} variant="secondary" className="font-mono text-[10px]">
                                  {k}
                                </Badge>
                              ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <div>{hostTestResult.error}</div>
                    )}
                  </AlertDescription>
                </Alert>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={hostTesting || !hostForm.url.trim()}
                  onClick={() => void handleTestHost()}
                >
                  {hostTesting ? <Spinner className="size-4" /> : <PlugsConnectedIcon className="size-4" />}
                  测试连接
                </Button>
                <Button type="submit" disabled={hostSaving}>
                  {hostSaving ? "保存中..." : editingHostId ? "保存修改" : "添加主机"}
                </Button>
              </div>
            </form>
          </div>
        </SheetContent>
      </Sheet>

      {/* ==================================================================== */}
      {/* Sheet 2: Guest Detail Drawer                                         */}
      {/* ==================================================================== */}
      <Sheet
        open={Boolean(selectedGuestRef)}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedGuestRef(null);
            setGuestDetail(null);
          }
        }}
      >
        <SheetContent className="flex h-full flex-col overflow-hidden sm:max-w-3xl">
          <SheetHeader className="shrink-0 border-b border-border pb-3">
            <div className="flex flex-wrap items-center gap-2 pr-8">
              <SheetTitle className="flex items-center gap-2">
                {guestDetail?.type === "lxc" ? (
                  <CubeIcon className="size-4 text-primary" />
                ) : (
                  <DesktopIcon className="size-4 text-primary" />
                )}
                <span>{guestDetail?.name || `实例 #${selectedGuestRef?.vmid ?? ""}`}</span>
              </SheetTitle>
              {guestDetail && (
                <>
                  <Badge variant="outline" className="font-mono">
                    #{guestDetail.vmid}
                  </Badge>
                  <Badge variant={guestDetail.type === "qemu" ? "secondary" : "info"}>
                    {guestDetail.type.toUpperCase()}
                  </Badge>
                  <StatusPill
                    status={guestStatusPill(guestDetail.status).status}
                    label={guestStatusPill(guestDetail.status).label}
                  />
                  {guestDetail.protected && (
                    <Badge variant="warning" className="gap-1">
                      <ShieldWarningIcon className="size-3.5" />
                      保护锁
                    </Badge>
                  )}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    title="重命名实例"
                    onClick={() => {
                      setRenameValue(guestDetail.name);
                      setRenameOpen((v) => !v);
                    }}
                  >
                    <PencilSimpleIcon className="size-3.5" />
                  </Button>
                </>
              )}
            </div>
            <SheetDescription>
              {guestDetail
                ? `节点 ${guestDetail.node} · 主机 ${guestDetail.hostName || guestDetail.hostId} · 运行时长 ${fmtDuration(guestDetail.uptimeSec)}`
                : "正在加载实例配置与实时遥测..."}
            </SheetDescription>

            {renameOpen && guestDetail && (
              <div className="mt-2 flex items-center gap-2">
                <Input
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  placeholder="输入新的实例名称"
                  className="h-8 max-w-xs font-mono text-xs"
                />
                <Button size="xs" disabled={renameBusy} onClick={() => void handleRenameGuest()}>
                  保存名称
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setRenameOpen(false)}>
                  取消
                </Button>
              </div>
            )}
          </SheetHeader>

          {guestDetailLoading && !guestDetail ? (
            <div className="space-y-4 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-44 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : guestDetail ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {/* Action Bar */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {guestDetail.status !== "running" ? (
                    <Button
                      size="xs"
                      onClick={() => void executePowerAction(guestDetail, "start")}
                    >
                      <PlayIcon className="size-3.5" />
                      开机
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void executePowerAction(guestDetail, "shutdown")}
                      >
                        <PowerIcon className="size-3.5" />
                        安全关机
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void executePowerAction(guestDetail, "reboot")}
                      >
                        <ArrowClockwiseIcon className="size-3.5" />
                        重启
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void executePowerAction(guestDetail, "suspend")}
                      >
                        <PauseIcon className="size-3.5" />
                        挂起
                      </Button>
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        onClick={() => void executePowerAction(guestDetail, "stop")}
                      >
                        <StopIcon className="size-3.5" />
                        断电
                      </Button>
                      {guestDetail.type === "qemu" && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void executePowerAction(guestDetail, "reset")}
                        >
                          复位
                        </Button>
                      )}
                    </>
                  )}
                  {guestDetail.status === "paused" && (
                    <Button
                      size="xs"
                      onClick={() => void executePowerAction(guestDetail, "resume")}
                    >
                      <PlayIcon className="size-3.5" />
                      恢复
                    </Button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void openVncConsole(guestDetail)}
                  >
                    <MonitorIcon className="size-3.5" />
                    VNC
                  </Button>
                  {guestDetail.type === "lxc" && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void openTermConsole({
                          hostId: guestDetail.hostId,
                          node: guestDetail.node,
                          type: "lxc",
                          vmid: guestDetail.vmid,
                        })
                      }
                    >
                      <TerminalWindowIcon className="size-3.5" />
                      终端
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => selectedGuestRef && void loadGuestDetail(selectedGuestRef)}
                  >
                    <ArrowsClockwiseIcon className={cn("size-3.5", guestDetailLoading && "animate-spin")} />
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    onClick={handleDestroyGuestPrompt}
                  >
                    <TrashIcon className="size-3.5" />
                    销毁
                  </Button>
                </div>
              </div>

              {/* Subtabs Body */}
              <div className="flex-1 overflow-y-auto px-4 py-4">
                <Tabs value={guestSubTab} onValueChange={(v: any) => setGuestSubTab(String(v || "overview"))}>
                  <TabsList className="mb-3">
                    <TabsTrigger value="overview">概览与监控</TabsTrigger>
                    <TabsTrigger value="config">配置与扩容</TabsTrigger>
                    <TabsTrigger value="snapshots">
                      快照管理 ({guestDetail.snapshots?.length ?? 0})
                    </TabsTrigger>
                    <TabsTrigger value="backup">备份与克隆</TabsTrigger>
                  </TabsList>

                  {/* Subtab 1: 概览与监控 */}
                  <TabsContent value="overview" className="space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">实例 RRD 监控曲线</span>
                      <SegmentedControl
                        size="xs"
                        value={guestRrdTf}
                        onValueChange={(v: any) => {
                          const nextTf = (v || "hour") as RrdTimeframe;
                          setGuestRrdTf(nextTf);
                          if (selectedGuestRef) void loadGuestRrd(selectedGuestRef, nextTf);
                        }}
                      >
                        <SegmentedControlItem value="hour">1 小时</SegmentedControlItem>
                        <SegmentedControlItem value="day">24 小时</SegmentedControlItem>
                        <SegmentedControlItem value="week">7 天</SegmentedControlItem>
                      </SegmentedControl>
                    </div>

                    {guestRrdLoading && guestRrd.length === 0 ? (
                      <Skeleton className="h-44 w-full" />
                    ) : (
                      <div className="space-y-4">
                        <RrdSvgChart
                          title="CPU & 内存 (%)"
                          points={guestRrd}
                          fixedMax={100}
                          height={150}
                          series={[
                            {
                              key: "cpuPct",
                              label: "CPU",
                              unit: "%",
                              strokeClass: "stroke-primary",
                              dotClass: "bg-primary",
                            },
                            {
                              key: "memPct",
                              label: "内存",
                              unit: "%",
                              strokeClass: "stroke-info",
                              dotClass: "bg-info",
                            },
                          ]}
                        />
                        <RrdSvgChart
                          title="网络与磁盘 I/O (Mbps)"
                          points={guestRrd}
                          height={140}
                          series={[
                            {
                              key: "netInMbps",
                              label: "网络入",
                              unit: " Mbps",
                              strokeClass: "stroke-success",
                              dotClass: "bg-success",
                            },
                            {
                              key: "netOutMbps",
                              label: "网络出",
                              unit: " Mbps",
                              strokeClass: "stroke-warning",
                              dotClass: "bg-warning",
                            },
                            {
                              key: "diskReadMbps",
                              label: "磁盘读",
                              unit: " MB/s",
                              strokeClass: "stroke-primary",
                              dotClass: "bg-primary",
                            },
                            {
                              key: "diskWriteMbps",
                              label: "磁盘写",
                              unit: " MB/s",
                              strokeClass: "stroke-destructive",
                              dotClass: "bg-destructive",
                            },
                          ]}
                        />
                      </div>
                    )}

                    <Separator />

                    {/* Resource Telemetry Breakdown */}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      {(() => {
                        const mem = getMemoryMeter(guestDetail);
                        const disk = getDiskMeter(guestDetail);
                        return (
                          <>
                            <div className="space-y-1.5">
                              <div className="flex justify-between text-xs">
                                <span className="font-medium text-foreground">内存使用</span>
                                <span className="font-mono tabular-nums">{mem.primary}</span>
                              </div>
                              <Progress value={mem.pct ?? 0} tone={mem.tone} thickness="thin" />
                              <div className="text-xs text-muted-foreground">{mem.secondary}</div>
                            </div>
                            <div className="space-y-1.5">
                              <div className="flex justify-between text-xs">
                                <span className="font-medium text-foreground">磁盘使用</span>
                                <span className="font-mono tabular-nums">{disk.primary}</span>
                              </div>
                              <Progress value={disk.pct ?? 0} tone={disk.tone} thickness="thin" />
                              <div className="text-xs text-muted-foreground">{disk.secondary}</div>
                            </div>
                          </>
                        );
                      })()}
                    </div>

                    <Separator />

                    {/* Hardware & Network DataList */}
                    <DataList>
                      <DataListItem>
                        <DataListLabel>IP 地址</DataListLabel>
                        <DataListValue className="flex flex-wrap gap-1.5 font-mono text-xs">
                          {guestDetail.ips && guestDetail.ips.length > 0 ? (
                            guestDetail.ips.map((entry, idx) => (
                              <Badge key={`${entry.ip}-${idx}`} variant="secondary" className="font-mono">
                                {entry.ip}
                                {entry.interface ? ` (${entry.interface})` : ""}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </DataListValue>
                      </DataListItem>
                      <DataListItem>
                        <DataListLabel>规格</DataListLabel>
                        <DataListValue className="font-mono text-xs">
                          {guestDetail.cpus} vCPU ({guestDetail.sockets || 1}S × {guestDetail.cores || guestDetail.cpus}C) ·{" "}
                          {fmtBytes(guestDetail.maxmem)} 内存 · 开机自启: {guestDetail.onboot ? "是" : "否"}
                        </DataListValue>
                      </DataListItem>
                      <DataListItem>
                        <DataListLabel>系统与虚拟化</DataListLabel>
                        <DataListValue className="font-mono text-xs">
                          OS: {guestDetail.osName || guestDetail.ostype || "—"}
                          {guestDetail.bios ? ` · BIOS: ${guestDetail.bios}` : ""}
                          {guestDetail.machine ? ` · 机型: ${guestDetail.machine}` : ""}
                          {guestDetail.type === "qemu"
                            ? ` · QGA: ${guestDetail.agentEnabled ? "启用" : "未启用"}`
                            : ""}
                        </DataListValue>
                      </DataListItem>
                      {guestDetail.tags && (
                        <DataListItem>
                          <DataListLabel>标签</DataListLabel>
                          <DataListValue className="flex flex-wrap gap-1">
                            {guestDetail.tags
                              .split(";")
                              .filter(Boolean)
                              .map((tg) => (
                                <Badge key={tg} variant="outline" className="font-mono text-[11px]">
                                  {tg}
                                </Badge>
                              ))}
                          </DataListValue>
                        </DataListItem>
                      )}
                      {guestDetail.description && (
                        <DataListItem>
                          <DataListLabel>备注</DataListLabel>
                          <DataListValue className="whitespace-pre-wrap text-xs">
                            {guestDetail.description}
                          </DataListValue>
                        </DataListItem>
                      )}
                    </DataList>

                    {/* Disks & Networks & PCI */}
                    {guestDetail.disks.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-xs font-medium text-muted-foreground">挂载磁盘</div>
                        <div className="divide-y divide-border rounded-lg border border-border">
                          {guestDetail.disks.map((dk) => (
                            <div key={dk.key} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                              <div className="min-w-0">
                                <span className="font-mono font-medium">{dk.key}</span>
                                <span className="ml-2 truncate font-mono text-muted-foreground">{dk.volume}</span>
                              </div>
                              <Badge variant="secondary" className="shrink-0 font-mono">
                                {dk.size || dk.media}
                              </Badge>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {guestDetail.networks.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-xs font-medium text-muted-foreground">网络接口</div>
                        <div className="divide-y divide-border rounded-lg border border-border">
                          {guestDetail.networks.map((net) => (
                            <div key={net.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                              <div className="font-mono">
                                <span className="font-medium">{net.key}</span>
                                <span className="ml-2 text-muted-foreground">
                                  {net.bridge || "—"} · {net.model} · {net.mac || "—"}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                {net.tag && <Badge variant="outline">VLAN {net.tag}</Badge>}
                                {net.linkDown && <Badge variant="destructive">已断开</Badge>}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {guestDetail.pciDevices.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-xs font-medium text-muted-foreground">PCI 直通设备</div>
                        <div className="divide-y divide-border rounded-lg border border-border">
                          {guestDetail.pciDevices.map((pci) => (
                            <div key={pci.key} className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-xs">
                              <span>
                                {pci.key}: {pci.deviceId}
                              </span>
                              <Badge variant="outline">{pci.pcie ? "PCIe" : "PCI"}</Badge>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </TabsContent>

                  {/* Subtab 2: 配置与扩容 */}
                  <TabsContent value="config" className="space-y-5">
                    <form onSubmit={handleSaveConfig} className="space-y-4">
                      <div className="text-sm font-semibold text-foreground">硬件与基本配置</div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="space-y-1.5">
                          <Label>CPU 核心数 (cores)</Label>
                          <Input
                            type="number"
                            min={1}
                            max={128}
                            value={cfgForm.cores}
                            onChange={(e) => setCfgForm((p) => ({ ...p, cores: e.target.value }))}
                          />
                        </div>
                        {guestDetail.type === "qemu" && (
                          <div className="space-y-1.5">
                            <Label>插槽数 (sockets)</Label>
                            <Input
                              type="number"
                              min={1}
                              max={8}
                              value={cfgForm.sockets}
                              onChange={(e) => setCfgForm((p) => ({ ...p, sockets: e.target.value }))}
                            />
                          </div>
                        )}
                        <div className="space-y-1.5">
                          <Label>内存 (MB)</Label>
                          <Input
                            type="number"
                            min={128}
                            max={524288}
                            step={128}
                            value={cfgForm.memory}
                            onChange={(e) => setCfgForm((p) => ({ ...p, memory: e.target.value }))}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label>标签 (分号分隔)</Label>
                          <Input
                            value={cfgForm.tags}
                            onChange={(e) => setCfgForm((p) => ({ ...p, tags: e.target.value }))}
                            placeholder="core;web;homelab"
                            className="font-mono text-xs"
                          />
                        </div>
                        <div className="flex items-end pb-1">
                          <label className="flex items-center gap-2 text-sm">
                            <Switch
                              checked={cfgForm.onboot}
                              onCheckedChange={(v: any) => setCfgForm((p) => ({ ...p, onboot: Boolean(v) }))}
                            />
                            <span>随宿主机开机自启 (onboot)</span>
                          </label>
                        </div>
                      </div>

                      {guestDetail.type === "qemu" && (
                        <div className="space-y-1.5">
                          <Label>CD/DVD 光驱 ISO 卷 (输入 none 弹出)</Label>
                          <Input
                            value={cfgForm.cdrom}
                            onChange={(e) => setCfgForm((p) => ({ ...p, cdrom: e.target.value }))}
                            placeholder="local:iso/debian-12.7.0-amd64-netinst.iso 或 none"
                            className="font-mono text-xs"
                          />
                        </div>
                      )}

                      {guestDetail.networks.some((n) => n.key === "net0") && (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div className="space-y-1.5">
                            <Label>net0 桥接 (bridge)</Label>
                            <Input
                              value={cfgForm.net0Bridge}
                              onChange={(e) => setCfgForm((p) => ({ ...p, net0Bridge: e.target.value }))}
                              placeholder="vmbr0"
                              className="font-mono text-xs"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label>net0 VLAN Tag</Label>
                            <Input
                              value={cfgForm.net0Tag}
                              onChange={(e) => setCfgForm((p) => ({ ...p, net0Tag: e.target.value }))}
                              placeholder="留空为无 VLAN"
                              className="font-mono text-xs"
                            />
                          </div>
                          {guestDetail.type === "qemu" && (
                            <div className="flex items-end pb-1">
                              <label className="flex items-center gap-2 text-sm">
                                <Switch
                                  checked={cfgForm.net0Disconnect}
                                  onCheckedChange={(v: any) =>
                                    setCfgForm((p) => ({ ...p, net0Disconnect: Boolean(v) }))
                                  }
                                />
                                <span>断开 net0 链路</span>
                              </label>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <Label>备注说明</Label>
                        <Textarea
                          rows={2}
                          value={cfgForm.description}
                          onChange={(e) => setCfgForm((p) => ({ ...p, description: e.target.value }))}
                          placeholder="输入实例用途、维护说明..."
                        />
                      </div>

                      <div className="flex justify-end">
                        <Button type="submit" size="sm" disabled={cfgSaving}>
                          {cfgSaving ? "保存中..." : "应用配置变更"}
                        </Button>
                      </div>
                    </form>

                    <Separator />

                    {/* Disk Resize */}
                    <form onSubmit={handleResizeDisk} className="space-y-3">
                      <div>
                        <div className="text-sm font-semibold text-foreground">在线磁盘扩容</div>
                        <p className="text-xs text-muted-foreground">
                          仅支持正向增量扩容（例如 +10G），扩容后需在客户机系统内扩展分区与文件系统。
                        </p>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="space-y-1.5">
                          <Label>目标磁盘</Label>
                          <Select
                            value={resizeForm.disk}
                            onValueChange={(v: any) => setResizeForm((p) => ({ ...p, disk: String(v || "") }))}
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder="选择磁盘" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectList>
                                {guestDetail.disks
                                  .filter(
                                    (dk) =>
                                      dk.media !== "cdrom" &&
                                      /^(scsi|virtio|sata|ide|mp)\d+$|^rootfs$/.test(dk.key)
                                  )
                                  .map((dk) => (
                                    <SelectItem key={dk.key} value={dk.key}>
                                      {dk.key} ({dk.size || "disk"})
                                    </SelectItem>
                                  ))}
                              </SelectList>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>增加容量</Label>
                          <Input
                            type="number"
                            min={1}
                            max={9999}
                            value={resizeForm.amount}
                            onChange={(e) => setResizeForm((p) => ({ ...p, amount: e.target.value }))}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>单位</Label>
                          <Select
                            value={resizeForm.unit}
                            onValueChange={(v: any) => setResizeForm((p) => ({ ...p, unit: String(v || "G") }))}
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectList>
                                <SelectItem value="G">GB (G)</SelectItem>
                                <SelectItem value="M">MB (M)</SelectItem>
                              </SelectList>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <Button type="submit" size="sm" variant="outline" disabled={resizeSaving || !resizeForm.disk}>
                          {resizeSaving ? "扩容中..." : `扩容 +${resizeForm.amount || 0}${resizeForm.unit}`}
                        </Button>
                      </div>
                    </form>
                  </TabsContent>

                  {/* Subtab 3: 快照管理 */}
                  <TabsContent value="snapshots" className="space-y-4">
                    <form onSubmit={handleCreateSnapshot} className="space-y-3 rounded-lg border border-border bg-muted/20 p-3.5">
                      <div className="text-sm font-semibold text-foreground">新建快照</div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label>快照名称</Label>
                          <Input
                            value={snapForm.snapname}
                            onChange={(e) => setSnapForm((p) => ({ ...p, snapname: e.target.value }))}
                            placeholder="例如：pre-upgrade-2026"
                            className="font-mono text-xs"
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>说明（可选）</Label>
                          <Input
                            value={snapForm.description}
                            onChange={(e) => setSnapForm((p) => ({ ...p, description: e.target.value }))}
                            placeholder="升级前状态备份"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {guestDetail.type === "qemu" ? (
                          <label className="flex items-center gap-2 text-xs">
                            <Switch
                              checked={snapForm.vmstate}
                              onCheckedChange={(v: any) => setSnapForm((p) => ({ ...p, vmstate: Boolean(v) }))}
                            />
                            <span>包含内存状态 (vmstate)</span>
                          </label>
                        ) : (
                          <span className="text-xs text-muted-foreground">LXC 容器不支持保存内存状态</span>
                        )}
                        <Button type="submit" size="sm" disabled={snapBusy}>
                          <CameraIcon className="size-4" />
                          {snapBusy ? "创建中..." : "创建快照"}
                        </Button>
                      </div>
                    </form>

                    {guestDetail.snapshots.length === 0 ? (
                      <EmptyBlock
                        icon={<CameraIcon className="size-6" />}
                        title="暂无历史快照"
                        description="在系统升级或关键变更前建议先创建快照。"
                      />
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>快照名</TableHead>
                            <TableHead>创建时间</TableHead>
                            <TableHead>说明</TableHead>
                            <TableHead className="w-36 text-right">操作</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {guestDetail.snapshots.map((sn) => (
                            <TableRow key={sn.name}>
                              <TableCell className="font-mono text-xs font-medium">
                                <span>{sn.name}</span>
                                {sn.vmstate && (
                                  <Badge variant="info" className="ml-1.5 text-[10px]">
                                    含内存
                                  </Badge>
                                )}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground tabular-nums">
                                {formatUnixTime(sn.snaptime)}
                              </TableCell>
                              <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                                {sn.description || "—"}
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    onClick={() =>
                                      setConfirmState({
                                        open: true,
                                        title: "回滚快照",
                                        description: `确认将 ${guestDetail.name} 回滚至快照「${sn.name}」？当前未保存状态将会丢失。`,
                                        confirmLabel: "确认回滚",
                                        destructive: true,
                                        onConfirm: async () => {
                                          await executeRollbackSnapshot(sn.name);
                                        },
                                      })
                                    }
                                  >
                                    回滚
                                  </Button>
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    onClick={() => handleDeleteSnapshot(sn.name)}
                                  >
                                    <TrashIcon className="size-3.5 text-destructive" />
                                  </Button>
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </TabsContent>

                  {/* Subtab 4: 备份与克隆 */}
                  <TabsContent value="backup" className="space-y-5">
                    {/* Clone Guest */}
                    <form onSubmit={handleCloneGuest} className="space-y-3">
                      <div className="text-sm font-semibold text-foreground">克隆实例</div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label>新实例名称</Label>
                          <Input
                            value={cloneForm.name}
                            onChange={(e) => setCloneForm((p) => ({ ...p, name: e.target.value }))}
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>目标 VMID（留空自动分配）</Label>
                          <div className="flex gap-1.5">
                            <Input
                              type="number"
                              value={cloneForm.newid}
                              onChange={(e) => setCloneForm((p) => ({ ...p, newid: e.target.value }))}
                              placeholder="自动获取 NextID"
                              className="font-mono"
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={async () => {
                                const id = await fetchNextVmid(guestDetail.hostId);
                                if (id) setCloneForm((p) => ({ ...p, newid: id }));
                              }}
                            >
                              获取 ID
                            </Button>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label>目标存储（可选）</Label>
                          <Select
                            value={cloneForm.storage || "__same__"}
                            onValueChange={(v: any) =>
                              setCloneForm((p) => ({ ...p, storage: v === "__same__" ? "" : String(v || "") }))
                            }
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectList>
                                <SelectItem value="__same__">与源实例相同</SelectItem>
                                {diskCapableStorages.map((s) => (
                                  <SelectItem key={s.storage} value={s.storage}>
                                    {s.storage} ({fmtBytes(s.avail)} 可用)
                                  </SelectItem>
                                ))}
                              </SelectList>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex items-end pb-1">
                          <label className="flex items-center gap-2 text-sm">
                            <Switch
                              checked={cloneForm.full}
                              onCheckedChange={(v: any) => setCloneForm((p) => ({ ...p, full: Boolean(v) }))}
                            />
                            <span>完整克隆 (Full Clone)</span>
                          </label>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label>备注</Label>
                        <Input
                          value={cloneForm.description}
                          onChange={(e) => setCloneForm((p) => ({ ...p, description: e.target.value }))}
                        />
                      </div>

                      <div className="flex justify-end">
                        <Button type="submit" size="sm" disabled={cloneBusy}>
                          <CopyIcon className="size-4" />
                          {cloneBusy ? "克隆中..." : "开始克隆"}
                        </Button>
                      </div>
                    </form>

                    <Separator />

                    {/* Quick Manual Backup */}
                    <form onSubmit={handleQuickGuestBackup} className="space-y-3">
                      <div className="text-sm font-semibold text-foreground">立即创建 vzdump 备份</div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="space-y-1.5">
                          <Label>备份存储</Label>
                          <Select
                            value={guestBackupForm.storage}
                            onValueChange={(v: any) =>
                              setGuestBackupForm((p) => ({ ...p, storage: String(v || "") }))
                            }
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder="选择存储" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectList>
                                {backupCapableStorages.map((s) => (
                                  <SelectItem key={s.storage} value={s.storage}>
                                    {s.storage}
                                  </SelectItem>
                                ))}
                              </SelectList>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>模式</Label>
                          <Select
                            value={guestBackupForm.mode}
                            onValueChange={(v: any) =>
                              setGuestBackupForm((p) => ({ ...p, mode: String(v || "snapshot") }))
                            }
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectList>
                                <SelectItem value="snapshot">snapshot (快照)</SelectItem>
                                <SelectItem value="suspend">suspend (挂起)</SelectItem>
                                <SelectItem value="stop">stop (停机)</SelectItem>
                              </SelectList>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>压缩算法</Label>
                          <Select
                            value={guestBackupForm.compress}
                            onValueChange={(v: any) =>
                              setGuestBackupForm((p) => ({ ...p, compress: String(v || "zstd") }))
                            }
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectList>
                                <SelectItem value="zstd">ZSTD (推荐)</SelectItem>
                                <SelectItem value="gzip">GZIP</SelectItem>
                                <SelectItem value="lzo">LZO</SelectItem>
                                <SelectItem value="0">不压缩</SelectItem>
                              </SelectList>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <Button type="submit" size="sm" variant="outline" disabled={guestBackupBusy}>
                          <FloppyDiskIcon className="size-4" />
                          {guestBackupBusy ? "提交中..." : "立即备份此实例"}
                        </Button>
                      </div>
                    </form>
                  </TabsContent>
                </Tabs>
              </div>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* ==================================================================== */}
      {/* Dialog: Create / Edit Storage                                        */}
      {/* ==================================================================== */}
      <Dialog open={storageDialogOpen} onOpenChange={setStorageDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{storageDialogMode === "create" ? "添加外部/目录存储" : `编辑存储 · ${storageForm.storage}`}</DialogTitle>
            <DialogDescription>
              {storageDialogMode === "create"
                ? "支持挂载 CIFS (SMB)、NFS、Proxmox Backup Server (PBS) 或本地目录。"
                : "调整存储允许存放的内容类型或启停状态。"}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveStorage}>
            <DialogBody className="space-y-3.5">
              {storageDialogMode === "create" && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label>存储 ID</Label>
                      <Input
                        value={storageForm.storage}
                        onChange={(e) => setStorageForm((p) => ({ ...p, storage: e.target.value }))}
                        placeholder="nas-backup"
                        className="font-mono text-xs"
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>存储类型</Label>
                      <Select
                        value={storageForm.type}
                        onValueChange={(v: any) => setStorageForm((p) => ({ ...p, type: String(v || "cifs") }))}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectList>
                            <SelectItem value="cifs">CIFS / SMB</SelectItem>
                            <SelectItem value="nfs">NFS</SelectItem>
                            <SelectItem value="pbs">Proxmox Backup Server</SelectItem>
                            <SelectItem value="dir">本地目录 (Directory)</SelectItem>
                          </SelectList>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {(storageForm.type === "cifs" || storageForm.type === "nfs" || storageForm.type === "pbs") && (
                    <div className="space-y-1.5">
                      <Label>服务器地址</Label>
                      <Input
                        value={storageForm.server}
                        onChange={(e) => setStorageForm((p) => ({ ...p, server: e.target.value }))}
                        placeholder="10.0.0.50"
                        className="font-mono text-xs"
                        required
                      />
                    </div>
                  )}

                  {storageForm.type === "cifs" && (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label>共享名 (Share)</Label>
                          <Input
                            value={storageForm.share}
                            onChange={(e) => setStorageForm((p) => ({ ...p, share: e.target.value }))}
                            placeholder="backups"
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>SMB 版本</Label>
                          <Select
                            value={storageForm.smbversion}
                            onValueChange={(v: any) =>
                              setStorageForm((p) => ({ ...p, smbversion: String(v || "default") }))
                            }
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectList>
                                <SelectItem value="default">自动协商</SelectItem>
                                <SelectItem value="3.11">SMB 3.11</SelectItem>
                                <SelectItem value="3.0">SMB 3.0</SelectItem>
                                <SelectItem value="2.1">SMB 2.1</SelectItem>
                              </SelectList>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label>用户名（可选）</Label>
                          <Input
                            value={storageForm.username}
                            onChange={(e) => setStorageForm((p) => ({ ...p, username: e.target.value }))}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>密码（可选）</Label>
                          <Input
                            type="password"
                            value={storageForm.password}
                            onChange={(e) => setStorageForm((p) => ({ ...p, password: e.target.value }))}
                          />
                        </div>
                      </div>
                    </>
                  )}

                  {storageForm.type === "nfs" && (
                    <div className="space-y-1.5">
                      <Label>导出路径 (Export)</Label>
                      <Input
                        value={storageForm.exportPath}
                        onChange={(e) => setStorageForm((p) => ({ ...p, exportPath: e.target.value }))}
                        placeholder="/volume1/pve-backups"
                        className="font-mono text-xs"
                        required
                      />
                    </div>
                  )}

                  {storageForm.type === "pbs" && (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label>Datastore</Label>
                          <Input
                            value={storageForm.datastore}
                            onChange={(e) => setStorageForm((p) => ({ ...p, datastore: e.target.value }))}
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>用户名</Label>
                          <Input
                            value={storageForm.username}
                            onChange={(e) => setStorageForm((p) => ({ ...p, username: e.target.value }))}
                            placeholder="backup@pbs"
                            required
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label>密码 / Token</Label>
                          <Input
                            type="password"
                            value={storageForm.password}
                            onChange={(e) => setStorageForm((p) => ({ ...p, password: e.target.value }))}
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>证书指纹（可选）</Label>
                          <Input
                            value={storageForm.fingerprint}
                            onChange={(e) => setStorageForm((p) => ({ ...p, fingerprint: e.target.value }))}
                            className="font-mono text-xs"
                          />
                        </div>
                      </div>
                    </>
                  )}

                  {storageForm.type === "dir" && (
                    <div className="space-y-1.5">
                      <Label>宿主机目录路径</Label>
                      <Input
                        value={storageForm.path}
                        onChange={(e) => setStorageForm((p) => ({ ...p, path: e.target.value }))}
                        placeholder="/mnt/data"
                        className="font-mono text-xs"
                        required
                      />
                    </div>
                  )}
                </>
              )}

              <div className="space-y-2">
                <Label>允许的内容类型</Label>
                <div className="grid grid-cols-2 gap-2">
                  {ALL_STORAGE_CONTENTS.map((c) => {
                    const checked = storageForm.content.includes(c.id);
                    return (
                      <label key={c.id} className="flex items-center gap-2 text-xs">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(val: any) => {
                            const next = Boolean(val);
                            setStorageForm((p) => ({
                              ...p,
                              content: next
                                ? Array.from(new Set([...p.content, c.id]))
                                : p.content.filter((x) => x !== c.id),
                            }));
                          }}
                        />
                        <span>{c.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {storageDialogMode === "edit" && (
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={storageForm.disable}
                    onCheckedChange={(v: any) => setStorageForm((p) => ({ ...p, disable: Boolean(v) }))}
                  />
                  <span>禁用此存储池</span>
                </label>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setStorageDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={storageSaving}>
                {storageSaving ? "保存中..." : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================================================================== */}
      {/* Dialog: Download ISO / Template from URL                             */}
      {/* ==================================================================== */}
      <Dialog open={downloadDialogOpen} onOpenChange={setDownloadDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>从 URL 下载 ISO / 容器模板</DialogTitle>
            <DialogDescription>
              目标节点：{browseNode} · 目标存储：{browseStorage}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleDownloadUrl}>
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <Label>下载链接 (HTTP/HTTPS)</Label>
                <Input
                  value={downloadForm.url}
                  onChange={(e) => {
                    const url = e.target.value;
                    setDownloadForm((p) => {
                      let fn = p.filename;
                      if (!fn) {
                        const seg = url.split("/").pop()?.split("?")[0] || "";
                        if (/^[a-zA-Z0-9._-]+$/.test(seg)) fn = seg;
                      }
                      return { ...p, url, filename: fn };
                    });
                  }}
                  placeholder="https://releases.ubuntu.com/24.04/ubuntu-24.04-live-server-amd64.iso"
                  className="font-mono text-xs"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>保存文件名</Label>
                  <Input
                    value={downloadForm.filename}
                    onChange={(e) => setDownloadForm((p) => ({ ...p, filename: e.target.value }))}
                    placeholder="ubuntu-24.04.iso"
                    className="font-mono text-xs"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>内容类型</Label>
                  <Select
                    value={downloadForm.content}
                    onValueChange={(v: any) => setDownloadForm((p) => ({ ...p, content: String(v || "iso") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="iso">ISO 镜像</SelectItem>
                        <SelectItem value="vztmpl">LXC 模板 (vztmpl)</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>校验算法（可选）</Label>
                  <Select
                    value={downloadForm.checksumAlgorithm || "__none__"}
                    onValueChange={(v: any) =>
                      setDownloadForm((p) => ({
                        ...p,
                        checksumAlgorithm: v === "__none__" ? "" : String(v || ""),
                      }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="__none__">不校验</SelectItem>
                        <SelectItem value="sha256">SHA-256</SelectItem>
                        <SelectItem value="sha512">SHA-512</SelectItem>
                        <SelectItem value="md5">MD5</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>校验值（可选）</Label>
                  <Input
                    value={downloadForm.checksum}
                    onChange={(e) => setDownloadForm((p) => ({ ...p, checksum: e.target.value }))}
                    className="font-mono text-xs"
                  />
                </div>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDownloadDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={downloadBusy}>
                {downloadBusy ? "提交中..." : "开始下载"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================================================================== */}
      {/* Dialog: Create / Edit Backup Job                                     */}
      {/* ==================================================================== */}
      <Dialog open={jobDialogOpen} onOpenChange={setJobDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingJobId ? `编辑备份计划 · ${editingJobId}` : "新建定时备份计划"}</DialogTitle>
            <DialogDescription>使用 Proxmox Calendar Event 语法配置定时周期（如 sun 02:00、daily、03:30）。</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveBackupJob}>
            <DialogBody className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>执行周期 (Schedule)</Label>
                  <Input
                    value={jobForm.schedule}
                    onChange={(e) => setJobForm((p) => ({ ...p, schedule: e.target.value }))}
                    placeholder="sun 02:00"
                    className="font-mono text-xs"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>目标存储</Label>
                  <Select
                    value={jobForm.storage}
                    onValueChange={(v: any) => setJobForm((p) => ({ ...p, storage: String(v || "") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择存储" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {(backupCapableStorages.length > 0 ? backupCapableStorages : overview?.storages || []).map(
                          (s) => (
                            <SelectItem key={s.storage} value={s.storage}>
                              {s.storage}
                            </SelectItem>
                          )
                        )}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label>模式</Label>
                  <Select
                    value={jobForm.mode}
                    onValueChange={(v: any) => setJobForm((p) => ({ ...p, mode: String(v || "snapshot") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="snapshot">snapshot</SelectItem>
                        <SelectItem value="suspend">suspend</SelectItem>
                        <SelectItem value="stop">stop</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>压缩</Label>
                  <Select
                    value={jobForm.compress}
                    onValueChange={(v: any) => setJobForm((p) => ({ ...p, compress: String(v || "zstd") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="zstd">zstd</SelectItem>
                        <SelectItem value="gzip">gzip</SelectItem>
                        <SelectItem value="lzo">lzo</SelectItem>
                        <SelectItem value="0">不压缩</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>保留份数</Label>
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    value={jobForm.keepLast}
                    onChange={(e) => setJobForm((p) => ({ ...p, keepLast: e.target.value }))}
                  />
                </div>
              </div>

              <div className="flex items-center gap-6">
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={jobForm.all}
                    onCheckedChange={(v: any) => setJobForm((p) => ({ ...p, all: Boolean(v) }))}
                  />
                  <span>备份全部实例</span>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={jobForm.enabled}
                    onCheckedChange={(v: any) => setJobForm((p) => ({ ...p, enabled: Boolean(v) }))}
                  />
                  <span>启用计划</span>
                </label>
              </div>

              {!jobForm.all && (
                <div className="space-y-1.5">
                  <Label>指定 VMID 列表（逗号分隔）</Label>
                  <Input
                    value={jobForm.vmid}
                    onChange={(e) => setJobForm((p) => ({ ...p, vmid: e.target.value }))}
                    placeholder="100,101,201"
                    className="font-mono text-xs"
                    required
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <Label>备注模板</Label>
                <Input
                  value={jobForm.notesTemplate}
                  onChange={(e) => setJobForm((p) => ({ ...p, notesTemplate: e.target.value }))}
                  placeholder="{{guestname}}"
                  className="font-mono text-xs"
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setJobDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={jobSaving}>
                {jobSaving ? "保存中..." : "保存计划"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================================================================== */}
      {/* Dialog: Manual Backup                                                */}
      {/* ==================================================================== */}
      <Dialog open={manualBackupOpen} onOpenChange={setManualBackupOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>发起即时备份</DialogTitle>
            <DialogDescription>立即对指定实例执行一次 vzdump 归档备份。</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRunManualBackup}>
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <Label>选择实例</Label>
                <Select
                  value={manualBackupForm.vmid}
                  onValueChange={(v: any) => {
                    const id = String(v || "");
                    const vm = overview?.vms?.find((g) => String(g.vmid) === id);
                    setManualBackupForm((p) => ({
                      ...p,
                      vmid: id,
                      node: vm?.node || p.node,
                    }));
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="选择虚拟机或容器" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      {(overview?.vms || []).map((vm) => (
                        <SelectItem key={vm.vmid} value={String(vm.vmid)}>
                          #{vm.vmid} {vm.name} ({vm.node})
                        </SelectItem>
                      ))}
                    </SelectList>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>目标备份存储</Label>
                <Select
                  value={manualBackupForm.storage}
                  onValueChange={(v: any) =>
                    setManualBackupForm((p) => ({ ...p, storage: String(v || "") }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="选择存储" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      {(backupCapableStorages.length > 0 ? backupCapableStorages : overview?.storages || []).map(
                        (s) => (
                          <SelectItem key={s.storage} value={s.storage}>
                            {s.storage} ({fmtBytes(s.avail)} 可用)
                          </SelectItem>
                        )
                      )}
                    </SelectList>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>模式</Label>
                  <Select
                    value={manualBackupForm.mode}
                    onValueChange={(v: any) =>
                      setManualBackupForm((p) => ({ ...p, mode: String(v || "snapshot") }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="snapshot">snapshot</SelectItem>
                        <SelectItem value="suspend">suspend</SelectItem>
                        <SelectItem value="stop">stop</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>压缩</Label>
                  <Select
                    value={manualBackupForm.compress}
                    onValueChange={(v: any) =>
                      setManualBackupForm((p) => ({ ...p, compress: String(v || "zstd") }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="zstd">zstd</SelectItem>
                        <SelectItem value="gzip">gzip</SelectItem>
                        <SelectItem value="lzo">lzo</SelectItem>
                        <SelectItem value="0">不压缩</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setManualBackupOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={manualBackupBusy}>
                {manualBackupBusy ? "提交中..." : "开始备份"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================================================================== */}
      {/* Dialog: Restore Backup                                               */}
      {/* ==================================================================== */}
      <Dialog open={restoreDialogOpen} onOpenChange={setRestoreDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>从备份归档恢复实例</DialogTitle>
            <DialogDescription>将 vzdump 备份恢复为新的虚拟机/容器，或覆盖恢复已有 VMID。</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void executeRestoreBackup();
            }}
          >
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <Label>备份归档 VolID</Label>
                <Input
                  value={restoreForm.archive}
                  onChange={(e) => {
                    const archive = e.target.value;
                    setRestoreForm((p) => ({
                      ...p,
                      archive,
                      type: /vzdump-lxc-/i.test(archive) ? "lxc" : "qemu",
                    }));
                  }}
                  placeholder="local:backup/vzdump-qemu-103-....vma.zst"
                  className="font-mono text-xs"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>目标节点</Label>
                  <Select
                    value={restoreForm.node}
                    onValueChange={(v: any) => setRestoreForm((p) => ({ ...p, node: String(v || "") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        {(overview?.nodes || []).map((n) => (
                          <SelectItem key={n.node} value={n.node}>
                            {n.node}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>实例类型</Label>
                  <Select
                    value={restoreForm.type}
                    onValueChange={(v: any) => setRestoreForm((p) => ({ ...p, type: String(v || "qemu") }))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="qemu">QEMU 虚拟机</SelectItem>
                        <SelectItem value="lxc">LXC 容器</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>恢复目标 VMID</Label>
                  <Input
                    type="number"
                    value={restoreForm.vmid}
                    onChange={(e) => setRestoreForm((p) => ({ ...p, vmid: e.target.value }))}
                    placeholder="留空自动分配"
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>目标磁盘存储</Label>
                  <Select
                    value={restoreForm.storage || "__default__"}
                    onValueChange={(v: any) =>
                      setRestoreForm((p) => ({ ...p, storage: v === "__default__" ? "" : String(v || "") }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="__default__">默认存储</SelectItem>
                        {diskCapableStorages.map((s) => (
                          <SelectItem key={s.storage} value={s.storage}>
                            {s.storage}
                          </SelectItem>
                        ))}
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 pt-1">
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={restoreForm.force}
                    onCheckedChange={(v: any) => setRestoreForm((p) => ({ ...p, force: Boolean(v) }))}
                  />
                  <span>强制覆盖已有 VMID</span>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={restoreForm.start}
                    onCheckedChange={(v: any) => setRestoreForm((p) => ({ ...p, start: Boolean(v) }))}
                  />
                  <span>恢复后自动开机</span>
                </label>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRestoreDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={restoreBusy}>
                {restoreBusy ? "恢复中..." : "开始恢复"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================================================================== */}
      {/* Dialog: Task Log Viewer                                              */}
      {/* ==================================================================== */}
      <Dialog open={Boolean(taskLogTarget)} onOpenChange={(open) => !open && setTaskLogTarget(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ScrollIcon className="size-4 text-primary" />
              <span>任务日志 · {taskLogTarget?.type}</span>
              {taskLogData && (
                <StatusPill
                  status={
                    taskLogData.active
                      ? "info"
                      : taskLogData.exitstatus === "OK"
                        ? "success"
                        : "destructive"
                  }
                  label={taskLogData.active ? "运行中" : taskLogData.exitstatus || taskLogData.status}
                />
              )}
            </DialogTitle>
            <DialogDescription className="truncate font-mono text-xs">
              {taskLogTarget?.upid}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <ScrollArea className="h-80 rounded-lg border border-border bg-muted/40 p-3">
              {taskLogLoading && !taskLogData ? (
                <div className="space-y-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-2/3" />
                </div>
              ) : (
                <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-foreground">
                  {taskLogData?.lines?.map((l) => l.t).join("\n") || "暂无日志输出"}
                </pre>
              )}
            </ScrollArea>
          </DialogBody>
          <DialogFooter>
            {taskLogTarget && taskLogData?.active && (
              <Button
                variant="destructive"
                size="sm"
                onClick={() => handleStopTask(taskLogTarget)}
              >
                中止任务
              </Button>
            )}
            {taskLogTarget && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void loadTaskLog(taskLogTarget)}
              >
                <ArrowsClockwiseIcon className={cn("size-4", taskLogLoading && "animate-spin")} />
                刷新日志
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setTaskLogTarget(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ==================================================================== */}
      {/* Dialog: Protected VM Typed-Name Confirmation / Destroy               */}
      {/* ==================================================================== */}
      <Dialog
        open={Boolean(protectedPrompt)}
        onOpenChange={(open) => {
          if (!open && !protectedBusy) setProtectedPrompt(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <ShieldWarningIcon className="size-4" />
              <span>{protectedPrompt?.title}</span>
            </DialogTitle>
            <DialogDescription>{protectedPrompt?.description}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!protectedPrompt) return;
              if (protectedTypedName.trim() !== protectedPrompt.expectedName) {
                pushToast("输入的实例名称与目标不匹配", "warning");
                return;
              }
              setProtectedBusy(true);
              try {
                await protectedPrompt.onExecute(protectedTypedName.trim(), protectedPurge);
                setProtectedPrompt(null);
              } catch (err) {
                pushToast(errMsg(err, "操作失败"), "error");
              } finally {
                setProtectedBusy(false);
              }
            }}
          >
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <Label>
                  请输入实例名称{" "}
                  <span className="font-mono font-semibold text-foreground">
                    {protectedPrompt?.expectedName}
                  </span>
                </Label>
                <Input
                  value={protectedTypedName}
                  onChange={(e) => setProtectedTypedName(e.target.value)}
                  placeholder={protectedPrompt?.expectedName}
                  className="font-mono"
                  autoFocus
                />
              </div>

              {protectedPrompt?.showPurge && (
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={protectedPurge}
                    onCheckedChange={(v: any) => setProtectedPurge(Boolean(v))}
                  />
                  <span>同时清理备份任务与 HA 引用 (purge)</span>
                </label>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={protectedBusy}
                onClick={() => setProtectedPrompt(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={
                  protectedBusy ||
                  protectedTypedName.trim() !== (protectedPrompt?.expectedName || "")
                }
              >
                {protectedBusy ? "执行中..." : protectedPrompt?.confirmLabel || "确认执行"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ==================================================================== */}
      {/* Live Console / VNC Modal                                             */}
      {/* ==================================================================== */}
      <ConsoleModal
        session={consoleSession}
        onClose={() => setConsoleSession(null)}
        onReconnect={async () => {
          if (consoleReconnectFn) await consoleReconnectFn();
        }}
      />

      {/* ==================================================================== */}
      {/* Generic ConfirmDialog                                                */}
      {/* ==================================================================== */}
      <ConfirmDialog
        open={Boolean(confirmState?.open)}
        onOpenChange={(open) => {
          if (!open && !confirmBusy) setConfirmState(null);
        }}
        title={confirmState?.title || "确认操作"}
        description={confirmState?.description || ""}
        confirmLabel={confirmState?.confirmLabel || "确认"}
        destructive={confirmState?.destructive}
        busy={confirmBusy}
        onConfirm={async () => {
          if (!confirmState) return;
          setConfirmBusy(true);
          try {
            await confirmState.onConfirm();
            setConfirmState(null);
          } catch (err) {
            pushToast(errMsg(err, "操作失败"), "error");
          } finally {
            setConfirmBusy(false);
          }
        }}
      />
    </PageFrame>
  );
}
