import {paginateElements} from '../pagination.js';
/**
 * HomeNet Hub — Proxmox VE (PVE) Full-Featured Personal HomeLab Control Plane
 * Apple Porcelain (Light) × Apple Graphite (Dark) Expressive Bento Design System
 * Strictly CSP-safe (script-src 'self'), zero inline event handlers, zero external deps.
 */

import { apiGet, apiPost, apiPatch, apiPut, apiDelete } from '../api.js';
import { store } from '../state.js';
import {
  esc,
  safeUrl,
  fmtBytes,
  fmtDate,
  toast,
  openDrawer,
  closeDrawer,
  openModal,
  closeModal,
  confirmAction,
  copyText,
  badgeHtml,
  emptyStateHtml,
  skeletonCardsHtml,
  ringGaugeSvg,
  sparklineSvg,
  bindSegmentedIndicators,
  bindPopoverMenus,
  bindRichTooltips,
  hideRichTooltip,
} from '../components.js';
import { animateCountUps, staggerReveal } from '../effects.js';
import { VncClient } from '../vnc-client.js';
import { PveTermClient } from '../term-client.js';
import { createPollingLoop, createRefreshQueue } from '../pve-refresh-loop.mjs';
import { patchLiveHtml, updateGuestUsage } from '../pve-live-dom.mjs';
import { guestMemoryCompactHtml, guestDiskMeterHtml, guestResourceDetailHtml } from './pve-usage.js';
import { registerClientActionHandler, consumePendingAction } from '../client-action-bridge.js';
import { launchStewardInvestigation, STEWARD_SPARKLE_SVG } from '../steward-handoff.js';
import { detectSystemOsMeta, renderOsIconSvg } from '../os-icons.js';

const STORAGE_VIEW_MODE = 'homenet.pve.viewMode';
const STORAGE_ACTIVE_HOST = 'homenet.pve.activeHostId';

const PVE_ACL_EXAMPLE = [
  'pveum role add HomeNetHub -privs "Sys.Audit,Sys.Console,Sys.Modify,VM.Audit,VM.PowerMgmt,VM.Snapshot,VM.Console,VM.Config.Options,VM.Config.CPU,VM.Config.Memory,VM.Config.Disk,VM.Config.CDROM,VM.Config.Network,VM.Backup,VM.Allocate,VM.Clone,Datastore.Audit,Datastore.Allocate,Datastore.AllocateSpace"',
  "pveum aclmod / -token 'user@pam!homenet' -role HomeNetHub",
].join('\n');

const SNAP_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const GUEST_NAME_REGEX = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/;
const ISO_FILENAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._() +\-]{0,175}\.iso$/i;

const ICONS = {
  search:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7.5"/><line x1="20" y1="20" x2="16.4" y2="16.4"/></svg>',
  refresh:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  plus:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  extLink:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M10 14L20 4"/><path d="M20 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4"/></svg>',
  cpu:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/></svg>',
  memory:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2.5"/><path d="M6 10v4M10 10v4M14 10v4M18 10v4"/><path d="M6 18v2M10 18v2M14 18v2M18 18v2"/></svg>',
  vm:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2.5"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  lxc:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  storage:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>',
  disk:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><line x1="3" y1="14" x2="21" y2="14"/><circle cx="7.5" cy="17" r="1" fill="currentColor"/><line x1="11" y1="17" x2="17" y2="17"/></svg>',
  shield:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  unlock:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>',
  shieldAlert:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  console:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="15" rx="2.5"/><polyline points="7 9 10.5 11.5 7 14"/><line x1="12.5" y1="14" x2="17" y2="14"/><line x1="8" y1="21" x2="16" y2="21"/></svg>',
  terminal:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  power:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>',
  play:
    '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  reboot:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
  more:
    '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  grid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8"/></svg>',
  list:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
  camera:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
  fullscreen:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  x:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  bolt:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  download:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  archive:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5" rx="1"/><line x1="10" y1="12" x2="14" y2="12"/></svg>',
  clock:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  doc:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
  clone:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  spinner:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" style="animation:hnhSpin 0.8s linear infinite;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>',
};

const TASK_TYPE_LABELS = {
  qmstart: '启动虚拟机',
  qmshutdown: '优雅关机',
  qmstop: '强制断电',
  qmreboot: '重启虚拟机',
  qmreset: '硬件重置',
  qmsuspend: '挂起虚拟机',
  qmresume: '恢复虚拟机',
  qmsnapshot: '创建快照',
  qmrollback: '回滚快照',
  qmdelsnapshot: '删除快照',
  qmclone: '克隆虚拟机',
  qmrestore: '还原虚拟机',
  qmdestroy: '销毁虚拟机',
  qmresize: '在线扩容磁盘',
  vzstart: '启动容器',
  vzshutdown: '关闭容器',
  vzstop: '强制停止容器',
  vzreboot: '重启容器',
  vzsnapshot: '容器快照',
  vzrollback: '容器回滚',
  vzdelsnapshot: '删除容器快照',
  vzclone: '克隆容器',
  vzrestore: '还原容器',
  vzdestroy: '销毁容器',
  vncproxy: 'VNC 控制台会话',
  termproxy: 'Web 终端会话',
  vzdump: '备份任务',
  aptupdate: '检查系统更新',
  download: 'URL 拉取镜像',
  imgcopy: '磁盘镜像同步',
  srvrestart: '重启系统服务',
};

const POWER_ACTION_META = {
  start: { label: '开机', danger: false, disruptive: false },
  shutdown: { label: '优雅关机', danger: true, disruptive: true },
  reboot: { label: '重启', danger: true, disruptive: true },
  stop: { label: '强制断电 (Stop)', danger: true, disruptive: true },
  reset: { label: '硬件重置 (Reset)', danger: true, disruptive: true },
  suspend: { label: '挂起 (Suspend)', danger: true, disruptive: true },
  resume: { label: '恢复 (Resume)', danger: false, disruptive: false },
};

const STORAGE_TYPE_LABELS = {
  cifs: 'SMB/CIFS',
  nfs: 'NFS',
  pbs: 'PBS',
  dir: '本地目录',
  lvmthin: 'LVM-Thin',
  lvm: 'LVM',
  zfspool: 'ZFS',
  btrfs: 'Btrfs',
  iscsi: 'iSCSI',
};

const CONTENT_TYPE_LABELS = {
  iso: 'ISO',
  backup: '备份',
  vztmpl: 'CT 模板',
  images: '磁盘镜像',
  rootdir: '容器根卷',
  snippets: '片段',
};

const BUILTIN_STORAGES = new Set(['local', 'local-lvm']);

const TIMEFRAME_LABELS = {
  hour: '1小时',
  day: '24小时',
  week: '7天',
  month: '30天',
};

/* ============================================================================
 * Formatting & Normalization Helpers
 * ============================================================================ */
function fmtUptime(seconds) {
  const s = Math.floor(Number(seconds) || 0);
  if (s <= 0) return '已关机';
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  return `${Math.max(1, mins)} 分钟`;
}

function fmtPct(val, digits = 1) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0%';
  const clamped = Math.max(0, Math.min(100, n));
  return `${clamped >= 10 || digits === 0 ? Math.round(clamped) : clamped.toFixed(digits)}%`;
}

function fmtEpoch(ts) {
  if (!ts) return '—';
  const num = Number(ts);
  if (Number.isFinite(num) && num > 0) {
    const ms = num < 1e12 ? num * 1000 : num;
    return fmtDate(new Date(ms).toISOString());
  }
  return fmtDate(ts);
}

function fmtDuration(startTs, endTs) {
  const s = Number(startTs);
  const e = Number(endTs);
  if (!Number.isFinite(s) || s <= 0) return '—';
  if (!Number.isFinite(e) || e <= 0) return '进行中';
  const sec = Math.max(0, Math.round((e < 1e12 ? e : e / 1000) - (s < 1e12 ? s : s / 1000)));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return `${m}m ${r}s`;
}

function pctTone(pct, highIsDanger = true) {
  const n = Number(pct) || 0;
  if (highIsDanger && n >= 90) return 'danger';
  if (n >= 75) return 'warn';
  return 'accent';
}

function extractHostShort(rawUrl) {
  const safe = safeUrl(rawUrl || '');
  if (!safe) return '';
  try {
    const u = new URL(safe);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return '';
  }
}

function withHostQuery(path, hostId) {
  if (!hostId || hostId === 'all') return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}hostId=${encodeURIComponent(String(hostId))}`;
}

function getGuestOsMeta(vm, extra = {}) {
  return detectSystemOsMeta({
    ostype: extra.ostype ?? vm?.ostype ?? '',
    os: extra.os ?? vm?.osName ?? vm?.os ?? '',
    distro: extra.distro ?? vm?.distro ?? '',
    name: extra.name ?? vm?.name ?? '',
    type: extra.type ?? vm?.type ?? '',
    tags: extra.tags ?? vm?.tags,
  });
}

async function fetchPveTaskLogTail(node, upid, hostId, timeoutMs = 3000) {
  const targetNode = String(node || '').trim();
  const targetUpid = String(upid || '').trim();
  if (!targetNode || !targetUpid) return '';
  const url = withHostQuery(
    `/api/pve/nodes/${encodeURIComponent(targetNode)}/tasks/${encodeURIComponent(targetUpid)}/log`,
    hostId
  );
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) return '';
    const data = await res.json().catch(() => null);
    const rawLines = Array.isArray(data?.lines)
      ? data.lines
      : Array.isArray(data?.log)
        ? data.log
        : [];
    const textLines = rawLines
      .map((ln) => (typeof ln === 'string' ? ln : String(ln?.t ?? ln?.text ?? '')))
      .filter((ln) => ln.length > 0);
    return textLines.slice(-120).join('\n');
  } catch {
    return '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function parseContentList(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function storageTypeLabel(type) {
  const key = String(type || '').toLowerCase();
  return STORAGE_TYPE_LABELS[key] || (type ? String(type).toUpperCase() : '存储');
}

function contentTypeLabel(c) {
  const key = String(c || '').toLowerCase();
  return CONTENT_TYPE_LABELS[key] || c;
}

function shortVolName(volid) {
  const s = String(volid || '');
  const idx = s.indexOf('/');
  if (idx >= 0) return s.slice(idx + 1);
  const col = s.indexOf(':');
  return col >= 0 ? s.slice(col + 1) : s;
}

function parseBackupVmid(item) {
  if (item?.vmid !== undefined && item?.vmid !== null && String(item.vmid).trim() !== '') {
    const n = Number(item.vmid);
    if (Number.isFinite(n)) return n;
  }
  const m = String(item?.volid || '').match(/vzdump-(?:qemu|lxc)-(\d+)-/i);
  return m ? Number(m[1]) : null;
}

function parseBackupGuestType(item) {
  const s = String(item?.volid || '');
  if (/vzdump-lxc-/i.test(s) || item?.guestType === 'lxc') return 'lxc';
  return 'qemu';
}

function parseProtectedVmidsInput(raw) {
  return Array.from(
    new Set(
      String(raw || '')
        .split(/[\s,，;；]+/)
        .map((x) => x.trim())
        .filter((x) => /^\d+$/.test(x))
        .map((x) => Number(x))
    )
  );
}

function formatProtectedVmids(val) {
  if (Array.isArray(val)) return val.map((x) => String(x)).join(', ');
  return String(val || '');
}

function parseVmIpMapInput(raw) {
  const out = {};
  String(raw || '')
    .split(/[\n,，;；]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((pair) => {
      const idx = pair.indexOf('=');
      if (idx <= 0) return;
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (/^\d+$/.test(k) && v) out[k] = v;
    });
  return out;
}

function formatVmIpMap(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object') {
    return Object.entries(val)
      .filter(([k, v]) => k && v)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
  }
  return '';
}

function formatPveVersion(v) {
  if (!v) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'object') return String(v.version || v.release || '').trim();
  return String(v);
}

function normalizeHost(h) {
  if (!h || typeof h !== 'object') return null;
  const id = String(h.id ?? h.hostId ?? '').trim();
  if (!id) return null;
  const rawIpHints = h.vmIpHints ?? h.vmIpMap;
  return {
    id,
    name: String(h.name || h.label || id).trim(),
    apiUrl: String(h.url || h.apiUrl || h.baseUrl || '').trim(),
    tokenMasked: String(h.tokenMasked || h.maskedToken || h.tokenId || '').trim(),
    hasToken: Boolean(h.hasToken ?? (h.tokenMasked || h.maskedToken || h.tokenId)),
    tlsInsecure: Boolean(h.tlsInsecure),
    publicUrl: String(h.publicUrl || '').trim(),
    protectedVmids: Array.isArray(h.protectedVmids)
      ? h.protectedVmids.map((x) => Number(x)).filter(Number.isFinite)
      : parseProtectedVmidsInput(h.protectedVmids),
    vmIpMap:
      typeof rawIpHints === 'object' && rawIpHints !== null
        ? rawIpHints
        : parseVmIpMapInput(rawIpHints),
    status: String(h.status || 'configured'),
    source: String(h.source || 'db'),
    readOnly: Boolean(h.readOnly),
  };
}

function modeBadge(mode, status) {
  if (status === 'error') return badgeHtml('连接异常', 'danger');
  if (mode === 'demo' || status === 'demo') return badgeHtml('DEMO 演示模式', 'warn');
  return badgeHtml('LIVE 实时直连', 'ok');
}

function guestStatusMeta(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'running') return { label: '运行中', dot: 'ok ping', badge: 'ok' };
  if (s === 'paused' || s === 'suspended') return { label: '已挂起', dot: 'warn', badge: 'warn' };
  return { label: '已关机', dot: 'muted', badge: 'neutral' };
}

function normalizeArrayResponse(res, ...keys) {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== 'object') return [];
  for (const k of keys) {
    if (Array.isArray(res[k])) return res[k];
  }
  return [];
}

function parseKeepLastFromJob(job) {
  if (Number.isFinite(Number(job?.keepLast)) && Number(job.keepLast) > 0) {
    return Number(job.keepLast);
  }
  const pbObj = job?.pruneBackups;
  if (pbObj && typeof pbObj === 'object') {
    const kl = Number(pbObj['keep-last'] ?? pbObj.keepLast ?? 0);
    if (Number.isFinite(kl) && kl > 0) return kl;
  }
  const prune = String(job?.['prune-backups'] || (typeof pbObj === 'string' ? pbObj : '') || '');
  const m = prune.match(/keep-last=(\d+)/i);
  if (m) return Number(m[1]);
  if (Number.isFinite(Number(job?.maxfiles)) && Number(job.maxfiles) > 0) {
    return Number(job.maxfiles);
  }
  return 0;
}

/* ============================================================================
 * Theme-Adaptive RRD Smooth Area Charts (Single & Dual Series)
 * ============================================================================ */
function buildSmoothPath(pts) {
  if (!pts.length) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function renderRrdChart(hostEl, rrd, fieldKey, { colorVar = '--accent', label = '使用率', emptyText = '暂无 RRD 采样数据', height = 200 } = {}) {
  if (!hostEl) return;
  const data = Array.isArray(rrd) ? rrd : [];
  if (!data.length) {
    hostEl.innerHTML = `<div class="empty-state" style="padding:38px 16px;"><div class="empty-state-desc">${esc(emptyText)}</div></div>`;
    return;
  }

  const cs = getComputedStyle(document.documentElement);
  const getV = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  const isDark = document.documentElement.dataset.theme === 'dark';
  const strokeColor = getV(colorVar, isDark ? '#0A84FF' : '#007AFF');
  const gridColor = getV('--chart-grid', isDark ? 'rgba(255,255,255,0.065)' : 'rgba(15,23,42,0.075)');
  const axisColor = getV('--chart-axis', '#64748B');
  const dotFill = getV('--chart-dot-fill', isDark ? '#181A20' : '#FFFFFF');

  const W = 560;
  const H = height;
  const pad = { top: 16, right: 14, bottom: 26, left: 42 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const vals = data.map((d) => Math.max(0, Math.min(100, Number(d?.[fieldKey]) || 0)));
  const xAt = (i) => pad.left + (vals.length === 1 ? plotW / 2 : (i / (vals.length - 1)) * plotW);
  const yAt = (v) => pad.top + plotH - (v / 100) * plotH;

  const pts = vals.map((v, i) => ({ x: xAt(i), y: yAt(v), v, label: data[i]?.label || '' }));
  const linePath = buildSmoothPath(pts);
  const baseY = (pad.top + plotH).toFixed(1);
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`;

  const yTicks = [0, 25, 50, 75, 100];
  const gridSvg = yTicks
    .map((tick) => {
      const y = yAt(tick);
      return `
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${gridColor}" stroke-dasharray="${tick === 0 ? 'none' : '3 5'}"/>
        <text x="${pad.left - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${axisColor}" font-size="10" font-family="var(--font-mono)">${tick}%</text>
      `;
    })
    .join('');

  const step = Math.max(1, Math.ceil(data.length / 6));
  const xLabels = data
    .map((d, i) => {
      if (i % step !== 0 && i !== data.length - 1) return '';
      return `<text x="${xAt(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="${axisColor}" font-size="10" font-family="var(--font-mono)">${esc(d.label || '')}</text>`;
    })
    .join('');

  const uid = `pveRrd_${fieldKey}_${Math.random().toString(36).slice(2, 7)}`;

  hostEl.innerHTML = `
    <div class="pve-rrd-stage" style="height:${H + 4}px;">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${strokeColor}" stop-opacity="${isDark ? '0.32' : '0.24'}"/>
            <stop offset="100%" stop-color="${strokeColor}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        ${gridSvg}
        ${xLabels}
        <path d="${areaPath}" fill="url(#${uid})"/>
        <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        <line id="${uid}_cross" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="${strokeColor}" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="3 3" opacity="0"/>
        <circle id="${uid}_dot" cx="0" cy="0" r="4.2" fill="${dotFill}" stroke="${strokeColor}" stroke-width="2.2" opacity="0"/>
        <rect id="${uid}_hit" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair;"/>
      </svg>
      <div class="pve-rrd-tip mono" id="${uid}_tip" style="display:none;"></div>
    </div>
  `;

  const hit = hostEl.querySelector(`#${uid}_hit`);
  const cross = hostEl.querySelector(`#${uid}_cross`);
  const dot = hostEl.querySelector(`#${uid}_dot`);
  const tip = hostEl.querySelector(`#${uid}_tip`);

  hit?.addEventListener('mousemove', (e) => {
    const rect = hit.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (pts.length - 1));
    const pt = pts[idx];
    if (!pt) return;
    cross?.setAttribute('x1', pt.x.toFixed(1));
    cross?.setAttribute('x2', pt.x.toFixed(1));
    cross?.setAttribute('opacity', '1');
    dot?.setAttribute('cx', pt.x.toFixed(1));
    dot?.setAttribute('cy', pt.y.toFixed(1));
    dot?.setAttribute('opacity', '1');
    if (tip) {
      tip.style.display = 'block';
      tip.textContent = `${pt.label ? `${pt.label} · ` : ''}${label} ${pt.v.toFixed(1)}%`;
      const leftPct = Math.max(14, Math.min(86, (pt.x / W) * 100));
      tip.style.left = `${leftPct}%`;
    }
  });

  hit?.addEventListener('mouseleave', () => {
    cross?.setAttribute('opacity', '0');
    dot?.setAttribute('opacity', '0');
    if (tip) tip.style.display = 'none';
  });
}

function renderDualRrdChart(hostEl, rrd, seriesA, seriesB, { unit = '%', fixedMax = null, emptyText = '暂无趋势数据', height = 166 } = {}) {
  if (!hostEl) return;
  const data = Array.isArray(rrd) ? rrd : [];
  if (!data.length) {
    hostEl.innerHTML = `<div class="empty-state" style="padding:28px 12px;"><div class="empty-state-desc">${esc(emptyText)}</div></div>`;
    return;
  }

  const cs = getComputedStyle(document.documentElement);
  const getV = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  const isDark = document.documentElement.dataset.theme === 'dark';
  const colorA = getV(seriesA.colorVar || '--accent', '#007AFF');
  const colorB = getV(seriesB.colorVar || '--indigo', '#5856D6');
  const gridColor = getV('--chart-grid', isDark ? 'rgba(255,255,255,0.065)' : 'rgba(15,23,42,0.075)');
  const axisColor = getV('--chart-axis', '#64748B');
  const dotFill = getV('--chart-dot-fill', isDark ? '#181A20' : '#FFFFFF');

  const W = 520;
  const H = height;
  const pad = { top: 14, right: 12, bottom: 24, left: 46 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const valsA = data.map((d) => Math.max(0, Number(seriesA.getter(d)) || 0));
  const valsB = data.map((d) => Math.max(0, Number(seriesB.getter(d)) || 0));
  const maxVal = fixedMax !== null ? fixedMax : Math.max(1, ...valsA, ...valsB) * 1.15;

  const xAt = (i) => pad.left + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const yAt = (v) => pad.top + plotH - (Math.min(maxVal, Math.max(0, v)) / maxVal) * plotH;

  const ptsA = valsA.map((v, i) => ({ x: xAt(i), y: yAt(v), v, label: data[i]?.label || '' }));
  const ptsB = valsB.map((v, i) => ({ x: xAt(i), y: yAt(v), v, label: data[i]?.label || '' }));

  const lineA = buildSmoothPath(ptsA);
  const lineB = buildSmoothPath(ptsB);
  const baseY = (pad.top + plotH).toFixed(1);
  const areaA = `${lineA} L ${ptsA[ptsA.length - 1].x.toFixed(1)} ${baseY} L ${ptsA[0].x.toFixed(1)} ${baseY} Z`;
  const areaB = `${lineB} L ${ptsB[ptsB.length - 1].x.toFixed(1)} ${baseY} L ${ptsB[0].x.toFixed(1)} ${baseY} Z`;

  const yTicks = [0, 0.5, 1].map((r) => r * maxVal);
  const fmtTick = (val) => {
    if (unit === '%') return `${Math.round(val)}%`;
    return val >= 10 ? `${Math.round(val)}${unit}` : `${val.toFixed(1)}${unit}`;
  };
  const gridSvg = yTicks
    .map((tick, idx) => {
      const y = yAt(tick);
      return `
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${gridColor}" stroke-dasharray="${idx === 0 ? 'none' : '3 5'}"/>
        <text x="${pad.left - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${axisColor}" font-size="9.5" font-family="var(--font-mono)">${esc(fmtTick(tick))}</text>
      `;
    })
    .join('');

  const step = Math.max(1, Math.ceil(data.length / 5));
  const xLabels = data
    .map((d, i) => {
      if (i % step !== 0 && i !== data.length - 1) return '';
      return `<text x="${xAt(i).toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="${axisColor}" font-size="9.5" font-family="var(--font-mono)">${esc(d.label || '')}</text>`;
    })
    .join('');

  const uid = `pveDual_${Math.random().toString(36).slice(2, 8)}`;

  hostEl.innerHTML = `
    <div class="pve-rrd-stage" style="height:${H + 4}px;">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="${uid}_a" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${colorA}" stop-opacity="${isDark ? '0.26' : '0.20'}"/>
            <stop offset="100%" stop-color="${colorA}" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="${uid}_b" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${colorB}" stop-opacity="${isDark ? '0.22' : '0.16'}"/>
            <stop offset="100%" stop-color="${colorB}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        ${gridSvg}
        ${xLabels}
        <path d="${areaA}" fill="url(#${uid}_a)"/>
        <path d="${areaB}" fill="url(#${uid}_b)"/>
        <path d="${lineA}" fill="none" stroke="${colorA}" stroke-width="2" stroke-linecap="round"/>
        <path d="${lineB}" fill="none" stroke="${colorB}" stroke-width="2" stroke-linecap="round"/>
        <line id="${uid}_cross" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="${axisColor}" stroke-opacity="0.45" stroke-width="1.1" stroke-dasharray="3 3" opacity="0"/>
        <circle id="${uid}_dotA" cx="0" cy="0" r="3.6" fill="${dotFill}" stroke="${colorA}" stroke-width="2" opacity="0"/>
        <circle id="${uid}_dotB" cx="0" cy="0" r="3.6" fill="${dotFill}" stroke="${colorB}" stroke-width="2" opacity="0"/>
        <rect id="${uid}_hit" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair;"/>
      </svg>
      <div class="pve-rrd-tip mono" id="${uid}_tip" style="display:none;"></div>
    </div>
  `;

  const hit = hostEl.querySelector(`#${uid}_hit`);
  const cross = hostEl.querySelector(`#${uid}_cross`);
  const dotA = hostEl.querySelector(`#${uid}_dotA`);
  const dotB = hostEl.querySelector(`#${uid}_dotB`);
  const tip = hostEl.querySelector(`#${uid}_tip`);

  hit?.addEventListener('mousemove', (e) => {
    const rect = hit.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (ptsA.length - 1));
    const a = ptsA[idx];
    const b = ptsB[idx];
    if (!a || !b) return;
    cross?.setAttribute('x1', a.x.toFixed(1));
    cross?.setAttribute('x2', a.x.toFixed(1));
    cross?.setAttribute('opacity', '1');
    dotA?.setAttribute('cx', a.x.toFixed(1));
    dotA?.setAttribute('cy', a.y.toFixed(1));
    dotA?.setAttribute('opacity', '1');
    dotB?.setAttribute('cx', b.x.toFixed(1));
    dotB?.setAttribute('cy', b.y.toFixed(1));
    dotB?.setAttribute('opacity', '1');
    if (tip) {
      tip.style.display = 'block';
      tip.textContent = `${a.label ? `${a.label} · ` : ''}${seriesA.label} ${a.v.toFixed(1)}${unit} / ${seriesB.label} ${b.v.toFixed(1)}${unit}`;
      const leftPct = Math.max(18, Math.min(82, (a.x / W) * 100));
      tip.style.left = `${leftPct}%`;
    }
  });

  hit?.addEventListener('mouseleave', () => {
    cross?.setAttribute('opacity', '0');
    dotA?.setAttribute('opacity', '0');
    dotB?.setAttribute('opacity', '0');
    if (tip) tip.style.display = 'none';
  });
}

/* ============================================================================
 * Shared Cross-View Console Runtime & Standalone PVE Action Executors
 * ============================================================================ */
function getPveConsoleRuntime() {
  if (!globalThis.__HOMENET_PVE_CONSOLE_RUNTIME__) {
    globalThis.__HOMENET_PVE_CONSOLE_RUNTIME__ = {
      activeVncClient: null,
      activeVncCleanup: null,
      activeTermClient: null,
      activeTermCleanup: null,
      activeView: null,
    };
  }
  return globalThis.__HOMENET_PVE_CONSOLE_RUNTIME__;
}

function closeActiveVncSession() {
  const rt = getPveConsoleRuntime();
  if (typeof rt.activeVncCleanup === 'function') {
    try {
      rt.activeVncCleanup();
    } catch {
      // ignore
    }
    rt.activeVncCleanup = null;
  }
  if (rt.activeVncClient) {
    try {
      rt.activeVncClient.disconnect();
    } catch {
      // ignore
    }
    rt.activeVncClient = null;
  }
}

function closeActiveTermSession() {
  const rt = getPveConsoleRuntime();
  if (typeof rt.activeTermCleanup === 'function') {
    try {
      rt.activeTermCleanup();
    } catch {
      // ignore
    }
    rt.activeTermCleanup = null;
  }
  if (rt.activeTermClient) {
    try {
      rt.activeTermClient.disconnect();
    } catch {
      // ignore
    }
    rt.activeTermClient = null;
  }
}

function computeCapabilitiesFromOverview(data) {
  const c = data?.capabilities || {};
  const isDemo = data?.mode === 'demo' || data?.status === 'demo';
  return {
    canAudit: c.canAudit !== false,
    canRename: c.canRename !== undefined ? Boolean(c.canRename) : isDemo,
    canPower: Boolean(c.canPower),
    canSnapshot: Boolean(c.canSnapshot),
    canConsole: Boolean(c.canConsole),
    canConfig: c.canConfig !== undefined ? Boolean(c.canConfig) : isDemo,
    canBackup: c.canBackup !== undefined ? Boolean(c.canBackup) : Boolean(c.canSnapshot || isDemo),
    canStorage: c.canStorage !== undefined ? Boolean(c.canStorage) : Boolean(c.canConfig || isDemo),
    canSysModify: c.canSysModify !== undefined ? Boolean(c.canSysModify) : Boolean(c.canConsole || isDemo),
  };
}

function getPrimaryNodeFromOverview(data) {
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const online = nodes.find((n) => n.online !== false && String(n.status || '').toLowerCase() !== 'offline');
  return String(online?.node || nodes[0]?.node || '').trim();
}

function readStoredActiveHostId() {
  try {
    return typeof localStorage !== 'undefined' ? String(localStorage.getItem(STORAGE_ACTIVE_HOST) || '').trim() : '';
  } catch {
    return '';
  }
}

function openProtectedLockModal({ vm, actionLabel, actionDesc = '', heading = '核心保护锁二次验证', bannerTitle = '高危防断网保护拦截' }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeModal(false);
      resolve(val);
    };

    const targetName = String(vm.name || `VM ${vm.vmid}`).trim();

    openModal({
      title: heading,
      subtitle: `节点 #${vm.vmid} (${targetName}) · 操作：${actionLabel}`,
      width: 470,
      contentHtml: `
        <div class="pve-lock-banner">
          <div class="pve-lock-banner-icon">${ICONS.shieldAlert}</div>
          <div>
            <div class="pve-lock-banner-title">${esc(bannerTitle)}</div>
            <div class="pve-lock-banner-desc">
              ${
                actionDesc
                  ? esc(actionDesc)
                  : '该节点属于核心网络基础设施，误操作可能导致 <strong>Kuro Hub 与家庭网络断连</strong>。'
              }
            </div>
          </div>
        </div>

        <div class="field" style="margin-top:16px;">
          <label for="pveProtectedConfirmInput">
            <span>请手工准确输入虚拟机名称以确认</span>
            <span class="mono text-danger" style="font-size:11.5px;">${esc(targetName)}</span>
          </label>
          <input
            id="pveProtectedConfirmInput"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="请输入 ${esc(targetName)}"
          />
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:20px;">
          <button type="button" class="btn btn-tonal" id="pveLockCancelBtn">取消</button>
          <button type="button" class="btn btn-danger" id="pveLockConfirmBtn" disabled>
            ${ICONS.shieldAlert}<span>确认执行「${esc(actionLabel)}」</span>
          </button>
        </div>
      `,
      onMount(bodyEl) {
        const inputEl = bodyEl.querySelector('#pveProtectedConfirmInput');
        const confirmBtn = bodyEl.querySelector('#pveLockConfirmBtn');
        const cancelBtn = bodyEl.querySelector('#pveLockCancelBtn');
        const backdrop = document.getElementById('activeModalBackdrop');
        const closeBtn = document.getElementById('activeModalClose');

        inputEl?.addEventListener('input', () => {
          const matched = inputEl.value.trim() === targetName;
          if (confirmBtn) confirmBtn.disabled = !matched;
        });

        inputEl?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && inputEl.value.trim() === targetName) {
            finish({ confirmed: true, forceProtected: true, confirmVmName: targetName });
          }
        });

        confirmBtn?.addEventListener('click', () => {
          if (inputEl?.value.trim() !== targetName) return;
          finish({ confirmed: true, forceProtected: true, confirmVmName: targetName });
        });
        cancelBtn?.addEventListener('click', () => finish({ confirmed: false }));
        closeBtn?.addEventListener('click', () => finish({ confirmed: false }));
        backdrop?.addEventListener('click', (e) => {
          if (e.target === backdrop) finish({ confirmed: false });
        });

        setTimeout(() => inputEl?.focus(), 60);
      },
    });
  });
}

async function launchVncConsoleModal(vm, runtimeOpts = {}) {
  const rt = getPveConsoleRuntime();
  if (runtimeOpts.caps && runtimeOpts.caps.canConsole === false) {
    toast('当前 API Token 缺少 VM.Console 权限，请先在 PVE 授权', 'warn');
    return { ok: false, error: '当前 API Token 缺少 VM.Console 权限，请先在 PVE 授权' };
  }

  closeActiveTermSession();
  closeActiveVncSession();
  closeModal(true);

  let host = document.getElementById('modalHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'modalHost';
    document.body.appendChild(host);
  }

  const vmLabel = `#${vm.vmid} ${vm.name || ''}`.trim();
  const fallbackExtUrl = safeUrl(runtimeOpts.publicUrl || '');

  host.innerHTML = `
    <div class="vnc-modal-backdrop" id="pveVncBackdrop">
      <div class="vnc-modal" id="pveVncModal" role="dialog" aria-modal="true" aria-label="VNC 控制台 ${esc(vmLabel)}">
        <div class="vnc-toolbar">
          <div class="vnc-toolbar-left">
            <span class="pulse-dot warn ping" id="pveVncDot"></span>
            <span class="vnc-title truncate">${esc(vm.name || `VM ${vm.vmid}`)}</span>
            <span class="hn-hash-group">
              <span class="hn-hash-label is-id"><span class="hn-hash-mark">#</span>${esc(vm.vmid)}</span>
              <span class="hn-hash-label is-node">${esc(String(vm.type || 'qemu').toUpperCase())}</span>
            </span>
            <span class="badge badge-accent mono" id="pveVncStatusPill">正在请求会话…</span>
            <span class="badge badge-neutral mono" id="pveVncResPill" style="display:none;"></span>
          </div>
          <div class="vnc-toolbar-right">
            <button type="button" class="btn btn-tonal btn-sm" id="btnVncCad" title="向远程虚拟机发送 Ctrl+Alt+Del 组合键">
              <span>Ctrl+Alt+Del</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnVncFullscreen" title="切换全屏显示">
              ${ICONS.fullscreen}<span>全屏</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnVncReconnect" title="重新建立 VNC 会话">
              ${ICONS.refresh}<span>重连</span>
            </button>
            <a
              class="btn btn-accent-outline btn-sm"
              id="btnVncNativeExt"
              href="${esc(fallbackExtUrl || '#')}"
              target="_blank"
              rel="noopener noreferrer"
              style="${fallbackExtUrl ? '' : 'display:none;'}"
            >${ICONS.extLink}<span>PVE 原生 ↗</span></a>
            <button type="button" class="btn btn-danger btn-sm" id="btnVncClose">
              ${ICONS.x}<span>断开</span>
            </button>
          </div>
        </div>

        <div class="vnc-stage" id="pveVncStage">
          <canvas id="pveVncCanvas" class="vnc-canvas" tabindex="0"></canvas>
          <div class="vnc-overlay" id="pveVncOverlay">
            <div class="vnc-overlay-card">
              <div class="vnc-overlay-spin">${ICONS.spinner}</div>
              <div class="vnc-overlay-title" id="pveVncOverlayTitle">正在申请 Proxmox VNC Ticket…</div>
              <div class="vnc-overlay-sub" id="pveVncOverlaySub">通过安全加密 WebSocket 代理直连 RFB 3.8 桌面</div>
              <button type="button" class="btn btn-primary btn-sm" id="btnVncOverlayRetry" style="display:none;margin-top:10px;">重新连接</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const backdrop = document.getElementById('pveVncBackdrop');
  const modalEl = document.getElementById('pveVncModal');
  const canvas = document.getElementById('pveVncCanvas');
  const dotEl = document.getElementById('pveVncDot');
  const statusPill = document.getElementById('pveVncStatusPill');
  const resPill = document.getElementById('pveVncResPill');
  const overlay = document.getElementById('pveVncOverlay');
  const overlayTitle = document.getElementById('pveVncOverlayTitle');
  const overlaySub = document.getElementById('pveVncOverlaySub');
  const overlayRetry = document.getElementById('btnVncOverlayRetry');
  const nativeExtEl = document.getElementById('btnVncNativeExt');

  let modalClosed = false;

  const setStatusUi = (st, detail = '') => {
    if (modalClosed) return;
    if (st === 'connected') {
      if (dotEl) dotEl.className = 'pulse-dot ok ping';
      if (statusPill) {
        statusPill.className = 'badge badge-ok mono';
        statusPill.textContent = detail === '演示模式' ? 'DEMO 演示' : '已连接';
      }
      if (overlay) overlay.style.display = 'none';
      canvas?.focus({ preventScroll: true });
    } else if (st === 'connecting') {
      if (dotEl) dotEl.className = 'pulse-dot warn ping';
      if (statusPill) {
        statusPill.className = 'badge badge-warn mono';
        statusPill.textContent = '连接中…';
      }
      if (overlay) overlay.style.display = 'flex';
      if (overlayTitle) overlayTitle.textContent = detail || '正在建立 VNC 连接…';
      if (overlaySub) overlaySub.textContent = 'RFB 3.8 握手与帧缓冲初始化';
      if (overlayRetry) overlayRetry.style.display = 'none';
    } else if (st === 'error') {
      if (dotEl) dotEl.className = 'pulse-dot danger';
      if (statusPill) {
        statusPill.className = 'badge badge-danger mono';
        statusPill.textContent = '连接异常';
      }
      if (overlay) overlay.style.display = 'flex';
      if (overlayTitle) overlayTitle.textContent = 'VNC 控制台连接失败';
      if (overlaySub) overlaySub.textContent = detail || '请检查 PVE 主机可达性、VM 运行状态或 VM.Console 权限';
      if (overlayRetry) overlayRetry.style.display = 'inline-flex';
    } else {
      if (dotEl) dotEl.className = 'pulse-dot muted';
      if (statusPill) {
        statusPill.className = 'badge badge-neutral mono';
        statusPill.textContent = '已断开';
      }
      if (overlay) overlay.style.display = 'flex';
      if (overlayTitle) overlayTitle.textContent = 'VNC 会话已断开';
      if (overlaySub) overlaySub.textContent = detail || '可点击重连重新接入控制台';
      if (overlayRetry) overlayRetry.style.display = 'inline-flex';
    }
  };

  const startSession = async () => {
    if (modalClosed) return { ok: false, error: 'VNC 窗口已关闭' };
    if (rt.activeVncClient) {
      rt.activeVncClient.disconnect();
      rt.activeVncClient = null;
    }
    setStatusUi('connecting', '正在向后端申请 VNC Ticket…');

    const hostId = vm.hostId || runtimeOpts.activeHostId || '';
    try {
      const sessionUrl = withHostQuery(
        `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/vnc-session`,
        hostId
      );
      const session = await apiPost(sessionUrl, hostId ? { hostId } : {});
      if (modalClosed) return { ok: false, error: 'VNC 窗口已关闭' };

      const safeNative = '/native/pve/';
      if (nativeExtEl) {
        if (safeNative) {
          nativeExtEl.href = safeNative;
          nativeExtEl.style.display = '';
        } else {
          nativeExtEl.style.display = 'none';
        }
      }

      const isDemo = Boolean(session?.isDemo || session?.demoMode || runtimeOpts.isDemo);
      const wsPath =
        safeUrl(session?.wsPath || '', { allowRelative: true }) ||
        (String(session?.wsPath || '').startsWith('/') ? session.wsPath : '');

      rt.activeVncClient = new VncClient(canvas, {
        wsUrl: wsPath,
        // The server completes PVE challenge authentication; no ticket reaches JS.
        demoMode: isDemo,
        vmLabel,
        onStateChange: (st, detail) => setStatusUi(st, detail),
        onResize: ({ width, height }) => {
          if (resPill && !modalClosed) {
            resPill.textContent = `${width}×${height}`;
            resPill.style.display = '';
          }
        },
      });
      rt.activeVncClient.connect();
      return { ok: true };
    } catch (err) {
      const msg = err?.message || '申请 VNC 会话失败';
      setStatusUi('error', msg);
      return { ok: false, error: msg };
    }
  };

  const onEscKey = (e) => {
    if (e.key !== 'Escape' || modalClosed) return;
    // Allow Escape inside the remote desktop canvas while connected
    const overlayVisible = overlay && overlay.style.display !== 'none';
    if (document.activeElement === canvas && !overlayVisible) return;
    e.preventDefault();
    teardown();
  };

  const teardown = () => {
    if (modalClosed) return;
    modalClosed = true;
    window.removeEventListener('keydown', onEscKey);
    if (document.fullscreenElement === modalEl && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    if (rt.activeVncClient) {
      rt.activeVncClient.disconnect();
      rt.activeVncClient = null;
    }
    if (rt.activeVncCleanup === teardown) {
      rt.activeVncCleanup = null;
    }
    if (host.contains(backdrop)) {
      host.innerHTML = '';
    }
  };

  rt.activeVncCleanup = teardown;
  window.addEventListener('keydown', onEscKey);

  document.getElementById('btnVncClose')?.addEventListener('click', teardown);
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) teardown();
  });

  document.getElementById('btnVncCad')?.addEventListener('click', () => {
    if (rt.activeVncClient?.sendCtrlAltDel()) {
      toast('已发送 Ctrl+Alt+Del 到远程虚拟机', 'info');
    } else {
      toast('当前会话未处于实时连接状态', 'warn');
    }
  });

  document.getElementById('btnVncFullscreen')?.addEventListener('click', () => {
    if (!modalEl) return;
    if (document.fullscreenElement === modalEl) {
      document.exitFullscreen?.().catch(() => {});
    } else if (modalEl.requestFullscreen) {
      modalEl.requestFullscreen().catch(() => toast('当前浏览器阻止了全屏切换', 'warn'));
    }
  });

  document.getElementById('btnVncReconnect')?.addEventListener('click', () => startSession());
  overlayRetry?.addEventListener('click', () => startSession());

  return await startSession();
}

async function launchTermConsoleModal({ node, type = 'node', vmid = null, hostId = '', title = '' } = {}, runtimeOpts = {}) {
  const rt = getPveConsoleRuntime();
  const targetNode = String(node || runtimeOpts.primaryNode || '').trim();
  if (!targetNode) {
    toast('未检测到在线的 PVE 宿主机节点', 'warn');
    return { ok: false, error: '未检测到在线的 PVE 宿主机节点' };
  }

  closeActiveVncSession();
  closeActiveTermSession();
  closeModal(true);

  let host = document.getElementById('modalHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'modalHost';
    document.body.appendChild(host);
  }

  const effectiveHostId = hostId || runtimeOpts.activeHostId || '';
  const displayTitle = title || (type === 'lxc' && vmid ? `#${vmid} 容器终端` : `宿主机终端 · ${targetNode}`);

  host.innerHTML = `
    <div class="vnc-modal-backdrop" id="pveTermBackdrop">
      <div class="vnc-modal pve-term-modal" id="pveTermModal" role="dialog" aria-modal="true" aria-label="${esc(displayTitle)}">
        <div class="vnc-toolbar">
          <div class="vnc-toolbar-left">
            <span class="pulse-dot warn ping" id="pveTermDot"></span>
            <span class="vnc-title truncate">${esc(displayTitle)}</span>
            ${
              type === 'lxc'
                ? `<span class="hn-hash-group"><span class="hn-hash-label is-node">LXC</span><span class="hn-hash-label is-id"><span class="hn-hash-mark">#</span>${esc(vmid)}</span></span>`
                : `<span class="hn-hash-label is-node">${esc(targetNode)}</span>`
            }
            <span class="badge badge-accent mono" id="pveTermStatusPill">正在建立会话…</span>
            <span class="badge badge-neutral mono" id="pveTermSizePill" style="display:none;"></span>
          </div>
          <div class="vnc-toolbar-right">
            <button type="button" class="btn btn-tonal btn-sm" id="btnTermCtrlC" title="发送 Ctrl+C 中断信号">
              <span class="mono">Ctrl+C</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnTermPaste" title="粘贴剪贴板文本到终端">
              <span>粘贴</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnTermClear" title="清空当前终端屏幕">
              <span>清屏</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnTermFullscreen" title="切换全屏">
              ${ICONS.fullscreen}<span>全屏</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnTermReconnect" title="重新连接终端">
              ${ICONS.refresh}<span>重连</span>
            </button>
            <button type="button" class="btn btn-danger btn-sm" id="btnTermClose">
              ${ICONS.x}<span>断开</span>
            </button>
          </div>
        </div>

        <div class="pve-term-stage">
          <div id="pveTermViewport" class="pve-term-viewport"></div>
          <div class="vnc-overlay" id="pveTermOverlay">
            <div class="vnc-overlay-card">
              <div class="vnc-overlay-spin">${ICONS.spinner}</div>
              <div class="vnc-overlay-title" id="pveTermOverlayTitle">正在申请 Proxmox 终端 Ticket…</div>
              <div class="vnc-overlay-sub" id="pveTermOverlaySub">通过加密 WebSocket 代理直连 termproxy 会话</div>
              <button type="button" class="btn btn-primary btn-sm" id="btnTermOverlayRetry" style="display:none;margin-top:10px;">重新连接</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const backdrop = document.getElementById('pveTermBackdrop');
  const modalEl = document.getElementById('pveTermModal');
  const viewport = document.getElementById('pveTermViewport');
  const dotEl = document.getElementById('pveTermDot');
  const statusPill = document.getElementById('pveTermStatusPill');
  const sizePill = document.getElementById('pveTermSizePill');
  const overlay = document.getElementById('pveTermOverlay');
  const overlayTitle = document.getElementById('pveTermOverlayTitle');
  const overlaySub = document.getElementById('pveTermOverlaySub');
  const overlayRetry = document.getElementById('btnTermOverlayRetry');

  let modalClosed = false;

  const setStatusUi = (st, detail = '') => {
    if (modalClosed) return;
    if (st === 'connected') {
      if (dotEl) dotEl.className = 'pulse-dot ok ping';
      if (statusPill) {
        statusPill.className = 'badge badge-ok mono';
        statusPill.textContent = detail === '演示模式' ? 'DEMO 终端' : '已连接';
      }
      if (overlay) overlay.style.display = 'none';
    } else if (st === 'connecting') {
      if (dotEl) dotEl.className = 'pulse-dot warn ping';
      if (statusPill) {
        statusPill.className = 'badge badge-warn mono';
        statusPill.textContent = '连接中…';
      }
      if (overlay) overlay.style.display = 'flex';
      if (overlayTitle) overlayTitle.textContent = detail || '正在建立终端连接…';
      if (overlaySub) overlaySub.textContent = '正在握手 termproxy 安全代理通道';
      if (overlayRetry) overlayRetry.style.display = 'none';
    } else if (st === 'error') {
      if (dotEl) dotEl.className = 'pulse-dot danger';
      if (statusPill) {
        statusPill.className = 'badge badge-danger mono';
        statusPill.textContent = '连接失败';
      }
      if (overlay) overlay.style.display = 'flex';
      if (overlayTitle) overlayTitle.textContent = 'Web 终端连接失败';
      if (overlaySub) overlaySub.textContent = detail || '请检查 Sys.Console / VM.Console 权限或宿主机可达性';
      if (overlayRetry) overlayRetry.style.display = 'inline-flex';
    } else {
      if (dotEl) dotEl.className = 'pulse-dot muted';
      if (statusPill) {
        statusPill.className = 'badge badge-neutral mono';
        statusPill.textContent = '已断开';
      }
    }
  };

  const startSession = async () => {
    if (modalClosed) return { ok: false, error: '终端窗口已关闭' };
    if (rt.activeTermClient) {
      rt.activeTermClient.disconnect();
      rt.activeTermClient = null;
    }
    setStatusUi('connecting', '正在向后端申请终端会话…');

    try {
      const sessionUrl = withHostQuery(
        `/api/pve/nodes/${encodeURIComponent(targetNode)}/term-session`,
        effectiveHostId
      );
      const payload = {
        type,
        ...(type === 'lxc' && vmid !== null && vmid !== undefined ? { vmid: Number(vmid) } : {}),
        ...(effectiveHostId ? { hostId: effectiveHostId } : {}),
      };
      const session = await apiPost(sessionUrl, payload);
      if (modalClosed) return { ok: false, error: '终端窗口已关闭' };

      const isDemo = Boolean(session?.isDemo || session?.demoMode || runtimeOpts.isDemo);
      const wsPath =
        safeUrl(session?.wsPath || '', { allowRelative: true }) ||
        (String(session?.wsPath || '').startsWith('/') ? session.wsPath : '');

      rt.activeTermClient = new PveTermClient(viewport, {
        wsUrl: wsPath,
        demoMode: isDemo,
        title: displayTitle,
        onStatusChange: (st, detail) => setStatusUi(st, detail),
        onResize: ({ cols, rows }) => {
          if (sizePill && !modalClosed) {
            sizePill.textContent = `${cols}×${rows}`;
            sizePill.style.display = '';
          }
        },
      });
      rt.activeTermClient.connect();
      return { ok: true };
    } catch (err) {
      const msg = err?.message || '申请 Web 终端会话失败';
      setStatusUi('error', msg);
      return { ok: false, error: msg };
    }
  };

  const onEscKey = (e) => {
    if (e.key !== 'Escape' || modalClosed) return;
    const overlayVisible = overlay && overlay.style.display !== 'none';
    if (viewport && viewport.contains(document.activeElement) && !overlayVisible) return;
    e.preventDefault();
    teardown();
  };

  const teardown = () => {
    if (modalClosed) return;
    modalClosed = true;
    window.removeEventListener('keydown', onEscKey);
    if (document.fullscreenElement === modalEl && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    if (rt.activeTermClient) {
      rt.activeTermClient.disconnect();
      rt.activeTermClient = null;
    }
    if (rt.activeTermCleanup === teardown) {
      rt.activeTermCleanup = null;
    }
    if (host.contains(backdrop)) {
      host.innerHTML = '';
    }
  };

  rt.activeTermCleanup = teardown;
  window.addEventListener('keydown', onEscKey);

  document.getElementById('btnTermClose')?.addEventListener('click', teardown);
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) teardown();
  });
  document.getElementById('btnTermCtrlC')?.addEventListener('click', () => {
    rt.activeTermClient?.sendCtrlC();
    rt.activeTermClient?.focus();
  });
  document.getElementById('btnTermClear')?.addEventListener('click', () => {
    rt.activeTermClient?.clear();
    rt.activeTermClient?.focus();
  });
  document.getElementById('btnTermPaste')?.addEventListener('click', async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        if (text) {
          rt.activeTermClient?.sendText(text.replace(/\r?\n/g, '\r'));
          rt.activeTermClient?.focus();
          toast('已粘贴至终端', 'ok');
          return;
        }
      }
      toast('请直接点击终端区域后使用 Ctrl+V / Cmd+V 粘贴', 'info');
      rt.activeTermClient?.focus();
    } catch {
      toast('浏览器未授权剪贴板读取，请直接使用 Ctrl+V / Cmd+V 粘贴', 'warn');
      rt.activeTermClient?.focus();
    }
  });
  document.getElementById('btnTermFullscreen')?.addEventListener('click', () => {
    if (!modalEl) return;
    if (document.fullscreenElement === modalEl) {
      document.exitFullscreen?.().catch(() => {});
    } else if (modalEl.requestFullscreen) {
      modalEl.requestFullscreen().catch(() => toast('当前浏览器阻止了全屏切换', 'warn'));
    }
  });
  document.getElementById('btnTermReconnect')?.addEventListener('click', () => startSession());
  overlayRetry?.addEventListener('click', () => startSession());

  return await startSession();
}

function matchGuestInOverview(overview, { vmid = null, name = '', type = '', node = '' } = {}) {
  const list = Array.isArray(overview?.vms) ? overview.vms : [];
  if (!list.length) return null;

  const protSet = new Set((overview?.protectedVmids || []).map((x) => Number(x)).filter(Number.isFinite));
  const typeLower = String(type || '').trim().toLowerCase();
  const nodeLower = String(node || '').trim().toLowerCase();
  const enrich = (vm) => ({
    ...vm,
    hostId: vm.hostId || overview?.activeHostId || overview?.hostId || '',
    protected: Boolean(vm.protected || protSet.has(Number(vm.vmid))),
  });

  const cleanVmidStr = vmid !== undefined && vmid !== null ? String(vmid).trim().replace(/^#/, '') : '';
  const hasVmid = /^\d+$/.test(cleanVmidStr);
  if (hasVmid) {
    const vmidNum = Number(cleanVmidStr);
    const byId = list.filter((v) => Number(v.vmid) === vmidNum);
    if (byId.length > 0) {
      const exact =
        byId.find(
          (v) =>
            (!typeLower || String(v.type || '').toLowerCase() === typeLower) &&
            (!nodeLower || String(v.node || '').toLowerCase() === nodeLower)
        ) || byId[0];
      return enrich(exact);
    }
  }

  const nameLower = String(name || '').trim().toLowerCase();
  if (nameLower) {
    const exactMatches = list.filter((v) => String(v.name || '').trim().toLowerCase() === nameLower);
    if (exactMatches.length > 0) {
      const pick =
        exactMatches.find((v) => String(v.status || '').toLowerCase() === 'running') || exactMatches[0];
      return enrich(pick);
    }

    const partialMatches = list.filter((v) => String(v.name || '').trim().toLowerCase().includes(nameLower));
    if (partialMatches.length === 1) {
      return enrich(partialMatches[0]);
    }
    if (partialMatches.length > 1) {
      const runningPartial = partialMatches.filter((v) => String(v.status || '').toLowerCase() === 'running');
      if (runningPartial.length === 1) return enrich(runningPartial[0]);
    }
  }

  return null;
}

async function resolvePveOverviewAndGuest({ hostId = '', node = '', type = '', vmid = null, name = '' } = {}) {
  const rt = getPveConsoleRuntime();
  const requestedHostId = String(hostId || '').trim();
  const preferredHostId = requestedHostId || rt.activeView?.getActiveHostId?.() || readStoredActiveHostId();

  // Fast path: reuse mounted PVE view cache when host matches
  const mountedData = rt.activeView?.getData?.() || null;
  if (mountedData && (!requestedHostId || String(mountedData.activeHostId || mountedData.hostId || '') === requestedHostId)) {
    const cachedVm = matchGuestInOverview(mountedData, { vmid, name, type, node });
    if (cachedVm || (!vmid && !name)) {
      return {
        overview: mountedData,
        vm: cachedVm,
        hostId: String(cachedVm?.hostId || mountedData.activeHostId || mountedData.hostId || preferredHostId || ''),
        caps: computeCapabilitiesFromOverview(mountedData),
        primaryNode: getPrimaryNodeFromOverview(mountedData),
      };
    }
  }

  const overview = await apiGet(withHostQuery('/api/pve/overview', preferredHostId));
  let matchedVm = matchGuestInOverview(overview, { vmid, name, type, node });
  let resolvedOverview = overview;

  // Fallback scan across other configured PVE hosts if caller did not pin hostId
  if (!matchedVm && !requestedHostId && (vmid !== null && vmid !== undefined && String(vmid).trim() !== '' || String(name || '').trim() !== '')) {
    const currentHostId = String(overview?.activeHostId || overview?.hostId || preferredHostId || '').trim();
    let hostList = Array.isArray(overview?.hosts) ? overview.hosts : [];
    if (!hostList.length) {
      try {
        const hostsRes = await apiGet('/api/pve/hosts');
        hostList = Array.isArray(hostsRes) ? hostsRes : Array.isArray(hostsRes?.hosts) ? hostsRes.hosts : [];
      } catch {
        hostList = [];
      }
    }
    for (const h of hostList) {
      const hid = String(h?.id ?? h?.hostId ?? '').trim();
      if (!hid || hid === currentHostId) continue;
      try {
        const otherOv = await apiGet(withHostQuery('/api/pve/overview', hid));
        const otherVm = matchGuestInOverview(otherOv, { vmid, name, type, node });
        if (otherVm) {
          matchedVm = otherVm;
          resolvedOverview = otherOv;
          break;
        }
      } catch {
        // ignore unreachable secondary host
      }
    }
  }

  return {
    overview: resolvedOverview,
    vm: matchedVm,
    hostId: String(matchedVm?.hostId || resolvedOverview?.activeHostId || resolvedOverview?.hostId || preferredHostId || ''),
    caps: computeCapabilitiesFromOverview(resolvedOverview),
    primaryNode: getPrimaryNodeFromOverview(resolvedOverview),
  };
}

function formatGuestNotFoundError({ vmid, name } = {}) {
  const parts = [];
  if (name) parts.push(`名为「${name}」`);
  if (vmid !== null && vmid !== undefined && String(vmid).trim() !== '') parts.push(`VMID ${String(vmid).replace(/^#/, '')}`);
  const targetDesc = parts.length ? parts.join(' 或 ') : '目标';
  return `未找到${targetDesc}的虚拟机，或当前无控制台权限`;
}

/**
 * Standalone cross-view VNC launcher (safe to invoke from agent-chat or any view).
 */
export async function openPveVncByTarget({ hostId = '', node = '', type = '', vmid = null, name = '' } = {}) {
  const cleanVmid = vmid !== null && vmid !== undefined && String(vmid).trim() !== '' ? Number(String(vmid).trim().replace(/^#/, '')) : null;
  const hasCompleteCoords = Boolean(
    String(hostId || '').trim() &&
      String(node || '').trim() &&
      String(type || '').trim() &&
      Number.isFinite(cleanVmid)
  );

  let targetVm = null;
  let caps = null;
  let publicUrl = '';
  let isDemo = false;
  let effectiveHostId = String(hostId || '').trim();

  if (hasCompleteCoords) {
    const rt = getPveConsoleRuntime();
    const mountedData = rt.activeView?.getData?.() || null;
    const cachedVm = mountedData ? matchGuestInOverview(mountedData, { vmid: cleanVmid, name, type, node }) : null;
    if (mountedData) {
      caps = computeCapabilitiesFromOverview(mountedData);
      publicUrl = mountedData.publicUrl || '';
      isDemo = mountedData.mode === 'demo' || mountedData.status === 'demo';
    }
    targetVm = cachedVm || {
      hostId: effectiveHostId,
      node: String(node).trim(),
      type: String(type).trim().toLowerCase(),
      vmid: cleanVmid,
      name: String(name || `VM ${cleanVmid}`).trim(),
    };
  } else {
    const resolved = await resolvePveOverviewAndGuest({ hostId, node, type, vmid, name });
    targetVm = resolved.vm;
    caps = resolved.caps;
    publicUrl = resolved.overview?.publicUrl || '';
    isDemo = resolved.overview?.mode === 'demo' || resolved.overview?.status === 'demo';
    effectiveHostId = resolved.hostId || effectiveHostId;
  }

  if (!targetVm) {
    return { ok: false, error: formatGuestNotFoundError({ vmid, name }) };
  }
  if (caps && caps.canConsole === false) {
    return { ok: false, error: '当前 API Token 缺少 VM.Console 权限，请先在 PVE 授权' };
  }
  if (targetVm.status && String(targetVm.status).toLowerCase() !== 'running') {
    const stLabel = guestStatusMeta(targetVm.status).label;
    return {
      ok: false,
      error: `虚拟机 #${targetVm.vmid} (${targetVm.name || '未命名'}) 当前状态为「${stLabel}」，无法打开 VNC 控制台，请先开机`,
    };
  }

  const launchRes = await launchVncConsoleModal(
    { ...targetVm, hostId: targetVm.hostId || effectiveHostId },
    { activeHostId: effectiveHostId, publicUrl, isDemo, caps }
  );
  if (launchRes && launchRes.ok === false) {
    return launchRes;
  }
  return {
    ok: true,
    vm: targetVm,
    detail: `已打开 #${targetVm.vmid} ${targetVm.name || ''} VNC 控制台`.trim(),
  };
}

/**
 * Standalone cross-view Web Terminal launcher (Node Shell or LXC Container Shell).
 */
export async function openPveTerminalByTarget({ hostId = '', node = '', type = '', vmid = null, name = '' } = {}) {
  const rawType = String(type || '').trim().toLowerCase();
  const hasGuestHint = Boolean(
    (vmid !== null && vmid !== undefined && String(vmid).trim() !== '') || String(name || '').trim()
  );

  // Node shell mode (no vmid/name or explicitly type === 'node')
  if (rawType === 'node' || !hasGuestHint) {
    let targetNode = String(node || '').trim();
    let effectiveHostId = String(hostId || '').trim();
    let caps = null;
    let isDemo = false;

    if (!targetNode || !effectiveHostId) {
      const resolved = await resolvePveOverviewAndGuest({ hostId, node, type: 'node' });
      targetNode = targetNode || resolved.primaryNode;
      effectiveHostId = effectiveHostId || resolved.hostId;
      caps = resolved.caps;
      isDemo = resolved.overview?.mode === 'demo' || resolved.overview?.status === 'demo';
    }
    if (!targetNode) {
      return { ok: false, error: '未检测到在线的 PVE 宿主机节点' };
    }
    if (caps && caps.canConsole === false) {
      return { ok: false, error: '当前 API Token 缺少控制台权限 (Sys.Console / VM.Console)，请先在 PVE 授权' };
    }

    const launchRes = await launchTermConsoleModal(
      {
        node: targetNode,
        type: 'node',
        vmid: null,
        hostId: effectiveHostId,
        title: `宿主机终端 · ${targetNode}`,
      },
      { activeHostId: effectiveHostId, primaryNode: targetNode, isDemo }
    );
    if (launchRes && launchRes.ok === false) return launchRes;
    return { ok: true, node: targetNode, type: 'node', detail: `已打开宿主机 ${targetNode} Web 终端` };
  }

  // LXC guest shell mode
  const cleanVmid = vmid !== null && vmid !== undefined && String(vmid).trim() !== '' ? Number(String(vmid).trim().replace(/^#/, '')) : null;
  const hasCompleteCoords = Boolean(
    String(hostId || '').trim() &&
      String(node || '').trim() &&
      rawType === 'lxc' &&
      Number.isFinite(cleanVmid)
  );

  let targetVm = null;
  let caps = null;
  let isDemo = false;
  let effectiveHostId = String(hostId || '').trim();

  if (hasCompleteCoords) {
    const rt = getPveConsoleRuntime();
    const mountedData = rt.activeView?.getData?.() || null;
    const cachedVm = mountedData ? matchGuestInOverview(mountedData, { vmid: cleanVmid, name, type: 'lxc', node }) : null;
    if (mountedData) {
      caps = computeCapabilitiesFromOverview(mountedData);
      isDemo = mountedData.mode === 'demo' || mountedData.status === 'demo';
    }
    targetVm = cachedVm || {
      hostId: effectiveHostId,
      node: String(node).trim(),
      type: 'lxc',
      vmid: cleanVmid,
      name: String(name || `LXC ${cleanVmid}`).trim(),
    };
  } else {
    const resolved = await resolvePveOverviewAndGuest({ hostId, node, type: rawType, vmid, name });
    targetVm = resolved.vm;
    caps = resolved.caps;
    isDemo = resolved.overview?.mode === 'demo' || resolved.overview?.status === 'demo';
    effectiveHostId = resolved.hostId || effectiveHostId;
  }

  if (!targetVm) {
    return { ok: false, error: formatGuestNotFoundError({ vmid, name }) };
  }
  if (caps && caps.canConsole === false) {
    return { ok: false, error: '当前 API Token 缺少 VM.Console 权限，请先在 PVE 授权' };
  }
  if (String(targetVm.type || '').toLowerCase() !== 'lxc') {
    return {
      ok: false,
      error: `虚拟机 #${targetVm.vmid} (${targetVm.name || '未命名'}) 为 QEMU 虚拟机，不支持容器 Web 终端，请使用 VNC 控制台`,
    };
  }
  if (targetVm.status && String(targetVm.status).toLowerCase() !== 'running') {
    const stLabel = guestStatusMeta(targetVm.status).label;
    return {
      ok: false,
      error: `容器 #${targetVm.vmid} (${targetVm.name || '未命名'}) 当前状态为「${stLabel}」，无法打开终端，请先启动`,
    };
  }

  const launchRes = await launchTermConsoleModal(
    {
      node: targetVm.node,
      type: 'lxc',
      vmid: targetVm.vmid,
      hostId: targetVm.hostId || effectiveHostId,
      title: `#${targetVm.vmid} ${targetVm.name || 'LXC'} · 容器终端`,
    },
    { activeHostId: effectiveHostId, primaryNode: targetVm.node, isDemo }
  );
  if (launchRes && launchRes.ok === false) return launchRes;
  return {
    ok: true,
    vm: targetVm,
    detail: `已打开 #${targetVm.vmid} ${targetVm.name || 'LXC'} Web 终端`.trim(),
  };
}

/**
 * Standalone cross-view PVE guest power action executor (called after user confirmation).
 */
export async function executePveGuestPowerByTarget({
  hostId = '',
  node = '',
  type = '',
  vmid = null,
  action = '',
  name = '',
  forceProtected = false,
  confirmVmName = '',
} = {}) {
  const powerAction = String(action || '').trim().toLowerCase();
  const meta = POWER_ACTION_META[powerAction];
  if (!meta) {
    return { ok: false, error: `不支持的电源操作：${action || '未指定'}` };
  }

  const resolved = await resolvePveOverviewAndGuest({ hostId, node, type, vmid, name });
  let targetVm = resolved.vm;
  const effectiveHostId = resolved.hostId || String(hostId || '').trim();
  const caps = resolved.caps;

  if (!targetVm) {
    const cleanVmid = vmid !== null && vmid !== undefined && String(vmid).trim() !== '' ? Number(String(vmid).trim().replace(/^#/, '')) : null;
    if (String(node || '').trim() && String(type || '').trim() && Number.isFinite(cleanVmid)) {
      targetVm = {
        hostId: effectiveHostId,
        node: String(node).trim(),
        type: String(type).trim().toLowerCase(),
        vmid: cleanVmid,
        name: String(name || `VM ${cleanVmid}`).trim(),
        protected: false,
      };
    } else {
      return { ok: false, error: formatGuestNotFoundError({ vmid, name }) };
    }
  }

  if (caps && caps.canPower === false) {
    return { ok: false, error: '当前 API Token 缺少 VM.PowerMgmt 权限，请先在 PVE 授权' };
  }

  const payload = { action: powerAction };
  if (effectiveHostId) payload.hostId = effectiveHostId;

  if (targetVm.protected && meta.disruptive && !forceProtected) {
    const check = await openProtectedLockModal({
      vm: targetVm,
      actionLabel: meta.label,
    });
    if (!check?.confirmed) {
      return { ok: false, cancelled: true, error: '已取消核心保护节点电源操作' };
    }
    payload.forceProtected = true;
    payload.confirmVmName = check.confirmVmName;
  } else if (forceProtected) {
    payload.forceProtected = true;
    if (confirmVmName) payload.confirmVmName = confirmVmName;
  }

  const url = withHostQuery(
    `/api/pve/nodes/${encodeURIComponent(targetVm.node)}/${encodeURIComponent(targetVm.type)}/${encodeURIComponent(targetVm.vmid)}/power`,
    effectiveHostId
  );
  const result = await apiPost(url, payload);
  toast(`已向 #${targetVm.vmid} (${targetVm.name || `VM ${targetVm.vmid}`}) 下发「${meta.label}」指令`, 'ok');

  const rt = getPveConsoleRuntime();
  if (rt.activeView?.refreshSilent) {
    setTimeout(() => {
      try {
        rt.activeView?.refreshSilent?.();
      } catch {
        // ignore
      }
    }, 900);
  }

  return {
    ok: true,
    vm: targetVm,
    action: powerAction,
    result,
    detail: `已向 #${targetVm.vmid} (${targetVm.name || `VM ${targetVm.vmid}`}) 下发「${meta.label}」指令`,
  };
}

/* ============================================================================
 * Main PVE View Entry Point
 * ============================================================================ */
export async function renderView(containerEl, ctx = {}) {
  const pageMemory={};
  let destroyed = false;
  let shellMounted = false;
  let segCleanup = null;
  let searchTimer = null;
  let isComposing = false;
  let activeTaskLogTimer = null;
  let lastRenderedGuestSignature = '';
  const overviewQueue = createRefreshQueue(performOverviewFetch);

  const state = {
    data: null,
    hosts: [],
    activeHostId: localStorage.getItem(STORAGE_ACTIVE_HOST) || '',
    mainTab: 'guests', // guests | storage | backups | system | tasks
    search: '',
    filter: 'all', // all | running | stopped | protected | qemu | lxc
    taskFilter: 'all', // all | ok | failed | running
    taskSearch: '',
    viewMode: localStorage.getItem(STORAGE_VIEW_MODE) === 'table' ? 'table' : 'card',
    loading: true,
    refreshing: false,
    error: null,
    lastSuccessfulAt: 0,
    lastRefreshError: '',
    busyGuests: new Set(),
    didInitialAnimate: false,

    // Tab 2: Storage & Content Browser
    storageConfigs: [],
    storageConfigsLoadedForHost: null,
    selectedStorage: '',
    storageContentFilter: 'all', // all | iso | backup | vztmpl | images
    storageContentItems: [],
    storageContentLoading: false,
    storageContentError: '',

    // Tab 3: Backups & Schedules
    backupJobs: [],
    backupJobsLoading: false,
    backupJobsLoadedForHost: null,
    globalBackups: [],
    globalBackupsLoading: false,
    globalBackupsLoadedForHost: null,
    backupSearch: '',
    backupVmidFilter: 'all',

    // Tab 4: System Ops & RRD
    hostRrdTimeframe: 'hour', // hour | day | week | month
    hostRrdData: [],
    hostRrdLoading: false,
    systemInfo: null,
    systemInfoLoading: false,
    systemInfoLoadedForHost: null,
  };

  containerEl.innerHTML = `${skeletonCardsHtml(4, 'kpi')}${skeletonCardsHtml(6, 'card')}`;

  function rebindSegments(root = containerEl) {
    if (root === containerEl && typeof segCleanup === 'function') {
      segCleanup();
      segCleanup = null;
    }
    const clean = bindSegmentedIndicators(root);
    if (root === containerEl) segCleanup = clean;
  }

  function stopTaskLogPolling() {
    if (activeTaskLogTimer) {
      clearInterval(activeTaskLogTimer);
      activeTaskLogTimer = null;
    }
  }

  function closeActiveVnc() {
    closeActiveVncSession();
  }

  function closeActiveTerm() {
    closeActiveTermSession();
  }

  function getPrimaryNodeName() {
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    const online = nodes.find((n) => n.online !== false && String(n.status || '').toLowerCase() !== 'offline');
    return String(online?.node || nodes[0]?.node || '').trim();
  }

  function resetPerHostCaches() {
    state.storageConfigs = [];
    state.storageConfigsLoadedForHost = null;
    state.selectedStorage = '';
    state.storageContentItems = [];
    state.backupJobs = [];
    state.backupJobsLoadedForHost = null;
    state.globalBackups = [];
    state.globalBackupsLoadedForHost = null;
    state.hostRrdTimeframe = 'hour';
    state.hostRrdData = [];
    state.systemInfo = null;
    state.systemInfoLoadedForHost = null;
  }

  function syncStoreSummary(data) {
    const s = data?.summary || null;
    const nextApp = { ...(store.get().app || {}) };
    if (data?.publicUrl) nextApp.pvePublicUrl = data.publicUrl;
    store.set({ pveSummary: s, app: nextApp });
  }

  async function fetchHostsSilent() {
    try {
      const res = await apiGet('/api/pve/hosts');
      const rawList = Array.isArray(res) ? res : Array.isArray(res?.hosts) ? res.hosts : [];
      const normalized = rawList.map(normalizeHost).filter(Boolean);
      if (normalized.length > 0 || Array.isArray(res?.hosts) || Array.isArray(res)) {
        state.hosts = normalized;
      }
      return state.hosts;
    } catch {
      return state.hosts;
    }
  }

  function fetchOverview(options = {}) { return overviewQueue.request(options); }

  async function performOverviewFetch({ silent = false, showToast = false, automatic = false } = {}) {
    const requestedHost = state.activeHostId;
    const hadData = Boolean(state.data);
    if (!silent) {
      state.loading = true;
      state.error = null;
    }
    state.refreshing = true;
    if (!automatic) updateRefreshBtn();

    try {
      const [, overviewRes] = await Promise.all([
        automatic && state.hosts.length ? Promise.resolve(state.hosts) : fetchHostsSilent(),
        apiGet(withHostQuery('/api/pve/overview', requestedHost)),
      ]);
      if (destroyed || requestedHost !== state.activeHostId) return;

      const data = overviewRes || {
        mode: 'demo',
        status: 'demo',
        publicUrl: '',
        version: '',
        capabilities: { canAudit: true, canPower: false, canSnapshot: false, canConsole: false, canConfig: false },
        nodes: [],
        vms: [],
        storages: [],
        rrd: [],
        tasks: [],
        protectedVmids: [],
        summary: {
          nodesTotal: 0,
          nodesOnline: 0,
          vmsTotal: 0,
          vmsRunning: 0,
          lxcTotal: 0,
          lxcRunning: 0,
          cpuPct: 0,
          memUsedBytes: 0,
          memTotalBytes: 0,
          memPct: 0,
          storageTotal: 0,
          storageOffline: 0,
          tasksFailed: 0,
        },
      };

      if (Array.isArray(data.hosts) && data.hosts.length > 0 && state.hosts.length === 0) {
        state.hosts = data.hosts.map(normalizeHost).filter(Boolean);
      }
      if (data.activeHostId || data.hostId) {
        const resolved = String(data.activeHostId || data.hostId);
        state.activeHostId = resolved;
        localStorage.setItem(STORAGE_ACTIVE_HOST, resolved);
      } else if (state.hosts.length > 0 && !state.hosts.some((h) => h.id === state.activeHostId)) {
        state.activeHostId = state.hosts[0].id;
        localStorage.setItem(STORAGE_ACTIVE_HOST, state.activeHostId);
      }

      state.data = data;
      if (state.hostRrdTimeframe === 'hour') {
        state.hostRrdData = Array.isArray(data.rrd) ? data.rrd : [];
      }
      state.loading = false;
      state.refreshing = false;
      state.lastSuccessfulAt = Date.now();
      state.lastRefreshError = '';
      syncStoreSummary(data);
      if (automatic && hadData && shellMounted) renderLiveOverview();
      else renderAll();
      updateRefreshHint();

      if (showToast) toast('PVE 集群与宿主机状态已刷新', 'ok');
    } catch (err) {
      if (destroyed) return;
      state.loading = false;
      state.refreshing = false;
      if (automatic && state.data) {
        state.lastRefreshError = err?.message || '自动刷新失败';
        updateRefreshHint();
        return; // Keep existing controls/dialogs and their last valid values alive.
      }
      state.error = err?.message || '获取 PVE 集群状态失败';
      shellMounted = false;
      renderError();
    } finally {
      if (!destroyed) {
        state.refreshing = false;
        if (!automatic) updateRefreshBtn();
        updateRefreshHint();
      }
    }
  }

  function upgradeRichTooltips(root = containerEl) {
    if (!root) return;
    // Upgrade native title attributes emitted by read-only pve-usage.js (and metric helpers)
    // to crisp iOS frosted glass tooltips while preserving aria-label for accessibility.
    root.querySelectorAll('.pve-compact-memory[title], .pve-compact-disk [title], .pve-usage[title], .pve-resource-help[title]').forEach((el) => {
      const tip = el.getAttribute('title');
      if (!tip) return;
      const isMem = el.classList.contains('pve-compact-memory') || Boolean(el.closest('.pve-resource-grid > div:first-child'));
      const isDisk = Boolean(el.closest('.pve-compact-disk')) || Boolean(el.closest('.pve-resource-grid > div:last-child'));
      const tipTitle = el.classList.contains('pve-resource-help')
        ? '资源统计口径说明'
        : isMem
          ? '内存占用口径说明'
          : isDisk
            ? '磁盘占用口径说明'
            : '资源口径说明';
      el.setAttribute('data-rich-tip', tip);
      el.setAttribute('data-rich-tip-title', tipTitle);
      if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', `${tipTitle}：${tip}`);
      el.removeAttribute('title');
    });
    bindRichTooltips(root);
  }

  function updateRefreshHint() {
    const button = containerEl.querySelector('#btn-pve-refresh');
    if (!button) return;
    const samples = (state.data?.vms || []).flatMap((vm) => [vm.memoryUsage?.sampledAt || vm.memoryUsage?.checkedAt]).filter(Boolean);
    const latest = samples.map(Date.parse).filter(Number.isFinite).sort((a,b) => b-a)[0];
    const clock = (value) => value ? new Date(value).toLocaleTimeString() : '尚未读取';
    const hint = `前台约 5 秒更新 CPU/内存，磁盘约 25 秒，后台 30 秒。\n最近刷新：${clock(state.lastSuccessfulAt)}\n最近内存采样：${clock(latest)}${state.lastRefreshError ? `\n自动刷新异常（保留上次数据）：${state.lastRefreshError}` : ''}`;
    button.setAttribute('data-rich-tip-title', '实时遥测刷新策略');
    button.setAttribute('data-rich-tip', hint);
    button.setAttribute('aria-label', `刷新状态。${hint.replace(/\n/g, ' ')}`);
    button.removeAttribute('title');
    bindRichTooltips(button.parentElement || containerEl);
  }

  function guestRenderSignature() {
    return JSON.stringify({caps:getCaps(),guests:getVms().map((vm) => [vm.node,vm.type,vm.vmid,vm.name,vm.status,vm.protected,vm.cpus,vm.ipHint,vm.tags])});
  }

  function structuralRefreshBlocked() {
    if (state.busyGuests.size) return true;
    if (document.querySelector('#pveVncBackdrop,#pveTermBackdrop,#activeDrawerBackdrop,#activeModalBackdrop,.popover-menu.open,[role="combobox"][aria-expanded="true"]')) return true;
    return Boolean(document.activeElement?.matches?.('input,textarea,select,[contenteditable="true"]'));
  }

  function renderLiveOverview() {
    renderKpis({live:true});
    updateTabLabels();
    updateGuestFilterCounts();
    if (state.mainTab === 'guests') {
      const stageEl = containerEl.querySelector('#pve-stage');
      if (guestRenderSignature() !== lastRenderedGuestSignature && !structuralRefreshBlocked()) {
        renderGuestsStage();
      } else {
        updateGuestUsage(stageEl, getVms(), {
          renderMemory: guestMemoryCompactHtml, renderDisk: guestDiskMeterHtml, fmtPct, fmtUptime,
        });
        upgradeRichTooltips(stageEl);
      }
    } else if (state.mainTab === 'tasks' && !structuralRefreshBlocked()) {
      renderTasksPane();
    }
  }

  function updateRefreshBtn() {
    const btn = containerEl.querySelector('#btn-pve-refresh');
    if (!btn) return;
    btn.disabled = state.refreshing;
    btn.innerHTML = `${state.refreshing ? ICONS.spinner : ICONS.refresh}<span>${state.refreshing ? '刷新中…' : '刷新状态'}</span>`;
  }

  function renderError() {
    containerEl.innerHTML = `
      <section class="bento-card">
        ${emptyStateHtml({
          title: 'Proxmox VE 数据加载失败',
          desc: state.error,
          actionHtml: `
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" id="btn-pve-retry">重试连接</button>
              <button type="button" class="btn btn-tonal" id="btn-pve-err-config">配置 PVE 节点</button>
            </div>
          `,
        })}
      </section>
    `;
    containerEl.querySelector('#btn-pve-retry')?.addEventListener('click', () => fetchOverview({ silent: false }));
    containerEl.querySelector('#btn-pve-err-config')?.addEventListener('click', () => openHostConfigDrawer());
  }

  function getCaps() {
    const c = state.data?.capabilities || {};
    const isDemo = state.data?.mode === 'demo' || state.data?.status === 'demo';
    return {
      canAudit: c.canAudit !== false,
      canRename: c.canRename !== undefined ? Boolean(c.canRename) : isDemo,
      canPower: Boolean(c.canPower),
      canSnapshot: Boolean(c.canSnapshot),
      canConsole: Boolean(c.canConsole),
      canConfig: c.canConfig !== undefined ? Boolean(c.canConfig) : isDemo,
      canBackup: c.canBackup !== undefined ? Boolean(c.canBackup) : Boolean(c.canSnapshot || isDemo),
      canStorage: c.canStorage !== undefined ? Boolean(c.canStorage) : Boolean(c.canConfig || isDemo),
      canSysModify: c.canSysModify !== undefined ? Boolean(c.canSysModify) : Boolean(c.canConsole || isDemo),
    };
  }

  function normalizeGuestMemory(vm) {
    if (!vm || typeof vm !== 'object') return vm;
    const m = vm.memoryUsage;
    if (m?.status === 'reported') return vm;
    if (m?.status === 'unavailable') return vm;
    if (String(vm.status || '').toLowerCase() !== 'running') return vm;

    const finite = (v) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const maxMem = finite(m?.allocatedBytes) ?? finite(vm.maxmem);
    if (maxMem === null || maxMem <= 0) return vm;

    const rawMem = finite(vm.mem);
    const ratio = finite(vm.memRatio);
    const directPct = finite(vm.memUsagePct) ?? finite(vm.memPct) ?? finite(vm.memPercent) ?? (ratio !== null ? (ratio <= 1 ? ratio * 100 : ratio) : null);

    let usedBytes = null;
    let usedPct = null;
    if (rawMem !== null && rawMem >= 0) {
      usedBytes = rawMem;
      usedPct = directPct !== null ? Math.min(100, Math.max(0, directPct)) : Math.min(100, Math.max(0, (rawMem / maxMem) * 100));
    } else if (directPct !== null) {
      usedPct = Math.min(100, Math.max(0, directPct));
      usedBytes = Math.round((usedPct / 100) * maxMem);
    }

    if (usedBytes === null) return vm;
    return {
      ...vm,
      memoryUsage: {
        ...(m && typeof m === 'object' ? m : {}),
        status: 'reported',
        usedBytes,
        totalBytes: maxMem,
        allocatedBytes: maxMem,
        currentBytes: maxMem,
        availableBytes: Math.max(0, maxMem - usedBytes),
        usedPct,
      },
    };
  }

  function getVms() {
    const list = Array.isArray(state.data?.vms) ? state.data.vms : [];
    const protSet = new Set((state.data?.protectedVmids || []).map((x) => Number(x)));
    return list.map((vm) => normalizeGuestMemory({
      ...vm,
      protected: Boolean(vm.protected || protSet.has(Number(vm.vmid))),
    }));
  }

  function getFilteredVms() {
    const vms = getVms();
    const q = state.search.trim().toLowerCase();
    return vms.filter((vm) => {
      const isRunning = String(vm.status || '').toLowerCase() === 'running';
      const type = String(vm.type || 'qemu').toLowerCase();
      if (state.filter === 'running' && !isRunning) return false;
      if (state.filter === 'stopped' && isRunning) return false;
      if (state.filter === 'protected' && !vm.protected) return false;
      if (state.filter === 'qemu' && type !== 'qemu') return false;
      if (state.filter === 'lxc' && type !== 'lxc') return false;

      if (!q) return true;
      const hay = [
        vm.vmid,
        `#${vm.vmid}`,
        vm.name,
        vm.node,
        vm.type,
        vm.ipHint,
        Array.isArray(vm.tags) ? vm.tags.join(' ') : vm.tags,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function getOnlineStoragesByContent(contentType) {
    const storages = Array.isArray(state.data?.storages) ? state.data.storages : [];
    return storages.filter((st) => {
      const active = st.active !== false && st.online !== false;
      if (!active) return false;
      if (!contentType) return true;
      return parseContentList(st.content).includes(contentType);
    });
  }

  /* ==========================================================================
   * Shell Mount & 5-Tab Independent Switcher (2-Layer iOS Glass Host Bar)
   * ========================================================================== */
  function mountShell() {
    containerEl.innerHTML = `
      <section class="bento-card" id="pve-header-host" style="padding:0;overflow:hidden;"></section>

      <div id="pve-perm-host"></div>

      <section class="bento-grid-4" id="pve-kpi-host"></section>

      <section id="pve-guests-pane" style="${state.mainTab === 'guests' ? '' : 'display:none;'}">
        <section class="bento-card" style="padding:14px 18px;margin-bottom:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div class="toolbar-group" style="flex:1;min-width:240px;">
              <div class="search-box">
                ${ICONS.search}
                <input id="pve-search" type="search" autocomplete="off" placeholder="搜索名称、VMID 或 IP…" value="${esc(state.search)}" />
              </div>
              <div class="filter-pills">
                ${[
                  ['all', '全部'],
                  ['running', '运行中'],
                  ['stopped', '已关机'],
                  ['protected', '核心保护'],
                  ['qemu', 'QEMU'],
                  ['lxc', 'LXC'],
                ]
                  .map(
                    ([val, label]) =>
                      `<button type="button" class="pill ${state.filter === val ? 'active' : ''}" data-pve-filter="${val}">${esc(label)} <span class="count" data-pf-cnt="${val}">0</span></button>`
                  )
                  .join('')}
              </div>
            </div>
            <div class="ios-segmented" id="pve-view-seg" role="group" aria-label="实例视图切换">
              <button type="button" class="ios-seg-btn ${state.viewMode === 'card' ? 'active' : ''}" data-pve-view="card" aria-pressed="${state.viewMode === 'card'}">
                ${ICONS.grid}<span>卡片</span>
              </button>
              <button type="button" class="ios-seg-btn ${state.viewMode === 'table' ? 'active' : ''}" data-pve-view="table" aria-pressed="${state.viewMode === 'table'}">
                ${ICONS.list}<span>紧凑表</span>
              </button>
            </div>
          </div>
        </section>
        <div id="pve-stage"></div>
      </section>

      <section id="pve-storage-pane" style="${state.mainTab === 'storage' ? '' : 'display:none;'}"></section>

      <section id="pve-backups-pane" style="${state.mainTab === 'backups' ? '' : 'display:none;'}"></section>

      <section id="pve-system-pane" style="${state.mainTab === 'system' ? '' : 'display:none;'}"></section>

      <section id="pve-tasks-pane" style="${state.mainTab === 'tasks' ? '' : 'display:none;'}"></section>
    `;

    shellMounted = true;
    bindShellEvents();
    rebindSegments(containerEl);
  }

  function bindShellEvents() {
    const searchEl = containerEl.querySelector('#pve-search');
    searchEl?.addEventListener('compositionstart', () => {
      isComposing = true;
    });
    searchEl?.addEventListener('compositionend', (e) => {
      isComposing = false;
      state.search = e.target.value;
      clearTimeout(searchTimer);
      renderGuestsStage();
    });
    searchEl?.addEventListener('input', (e) => {
      state.search = e.target.value;
      if (isComposing) return;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (!destroyed) renderGuestsStage();
      }, 130);
    });

    containerEl.querySelectorAll('[data-pve-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter = btn.getAttribute('data-pve-filter') || 'all';
        containerEl.querySelectorAll('[data-pve-filter]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-pve-filter') === state.filter);
        });
        renderGuestsStage();
      });
    });

    containerEl.querySelectorAll('[data-pve-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-pve-view') || 'card';
        if (mode === state.viewMode) return;
        state.viewMode = mode;
        localStorage.setItem(STORAGE_VIEW_MODE, mode);
        containerEl.querySelectorAll('[data-pve-view]').forEach((b) => {
          const active = b.getAttribute('data-pve-view') === mode;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        renderGuestsStage();
      });
    });
  }

  function switchMainTab(nextTab) {
    state.mainTab = ['guests', 'storage', 'backups', 'system', 'tasks'].includes(nextTab) ? nextTab : 'guests';
    hideRichTooltip();
    containerEl.querySelectorAll('[data-pve-tab]').forEach((b) => {
      const active = b.getAttribute('data-pve-tab') === state.mainTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    const panes = {
      guests: containerEl.querySelector('#pve-guests-pane'),
      storage: containerEl.querySelector('#pve-storage-pane'),
      backups: containerEl.querySelector('#pve-backups-pane'),
      system: containerEl.querySelector('#pve-system-pane'),
      tasks: containerEl.querySelector('#pve-tasks-pane'),
    };
    for (const [k, el] of Object.entries(panes)) {
      if (el) el.style.display = state.mainTab === k ? '' : 'none';
    }

    rebindSegments(containerEl);
    if (state.mainTab === 'storage') {
      ensureStorageTabLoaded();
    } else if (state.mainTab === 'backups') {
      ensureBackupsTabLoaded();
    } else if (state.mainTab === 'system') {
      ensureSystemTabLoaded();
    } else if (state.mainTab === 'tasks') {
      renderTasksPane();
    } else {
      renderGuestsStage();
    }
  }

  function renderAll() {
    if (!shellMounted) mountShell();
    renderHeader();
    renderPermBanner();
    renderKpis();
    updateTabLabels();

    const panes = {
      guests: containerEl.querySelector('#pve-guests-pane'),
      storage: containerEl.querySelector('#pve-storage-pane'),
      backups: containerEl.querySelector('#pve-backups-pane'),
      system: containerEl.querySelector('#pve-system-pane'),
      tasks: containerEl.querySelector('#pve-tasks-pane'),
    };
    for (const [k, el] of Object.entries(panes)) {
      if (el) el.style.display = state.mainTab === k ? '' : 'none';
    }

    if (state.mainTab === 'guests') {
      renderGuestsStage();
    } else if (state.mainTab === 'storage') {
      ensureStorageTabLoaded();
    } else if (state.mainTab === 'backups') {
      ensureBackupsTabLoaded();
    } else if (state.mainTab === 'system') {
      ensureSystemTabLoaded();
    } else if (state.mainTab === 'tasks') {
      renderTasksPane();
    }

    rebindSegments(containerEl);
    if (!state.didInitialAnimate) {
      state.didInitialAnimate = true;
      staggerReveal(containerEl);
      animateCountUps(containerEl);
    } else {
      // Explicit refreshes replace KPI nodes; reveal them without replaying entry motion.
      containerEl.querySelectorAll('.reveal-item').forEach((item) => item.classList.add('revealed'));
    }
  }

  function updateTabLabels() {
    const vms = getVms();
    const storages = Array.isArray(state.data?.storages) ? state.data.storages : [];
    const tasks = Array.isArray(state.data?.tasks) ? state.data.tasks : [];
    const failedCount = tasks.filter(
      (t) => t.endtime && !(t.ok === true || String(t.status || '').toUpperCase() === 'OK')
    ).length;

    const gCnt = containerEl.querySelector('#pve-tab-cnt-guests');
    const sCnt = containerEl.querySelector('#pve-tab-cnt-storage');
    const tCnt = containerEl.querySelector('#pve-tab-cnt-tasks');
    if (gCnt) gCnt.textContent = String(vms.length);
    if (sCnt) sCnt.textContent = String(storages.length);
    if (tCnt) {
      tCnt.textContent = failedCount > 0 ? `${tasks.length} · ${failedCount}异常` : String(tasks.length);
      tCnt.className = `badge ${failedCount > 0 ? 'badge-danger' : 'badge-neutral'} mono`;
    }
  }

  /* ==========================================================================
   * 1. Compact 2-Layer iOS Rounded Glass Host Bar (Header + Host Switcher + 5 Tabs)
   * ========================================================================== */
  function renderHeader() {
    const hostEl = containerEl.querySelector('#pve-header-host');
    if (!hostEl) return;

    const d = state.data || {};
    const nodes = Array.isArray(d.nodes) ? d.nodes : [];
    const primaryNode = nodes[0] || null;
    const publicHref = safeUrl(d.publicUrl || '/native/pve/', { allowRelative: true }) || '/native/pve/';
    const hasHosts = state.hosts.length > 0;

    const uptimeSec = primaryNode?.uptimeSec ?? primaryNode?.uptime ?? 0;
    const uptimeText = uptimeSec ? `已运行 ${fmtUptime(uptimeSec)}` : '';
    const pveVerStr = formatPveVersion(d.version);
    const vms = getVms();
    const storages = Array.isArray(d.storages) ? d.storages : [];
    const tasks = Array.isArray(d.tasks) ? d.tasks : [];
    const failedTasks = tasks.filter(
      (t) => t.endtime && !(t.ok === true || String(t.status || '').toUpperCase() === 'OK')
    ).length;

    hostEl.innerHTML = `
      <!-- Layer 1: Title, Status Badges, Inline Multi-Host Switcher & Actions -->
      <div style="padding:14px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;flex:1;">
          <div class="pve-title-line" style="gap:8px;">
            <h1 class="pve-page-title" style="font-size:16.5px;">
              <svg class="pve-brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="m5 4 14 16M19 4 5 20M3 4l8 8-8 8M21 4l-8 8 8 8"/></svg>
              <span>虚拟机与宿主机</span>
            </h1>
            ${modeBadge(d.mode, d.status)}
            ${pveVerStr ? `<span class="badge badge-indigo mono">PVE ${esc(pveVerStr)}</span>` : ''}
            ${uptimeText ? `<span class="badge badge-neutral mono">${esc(uptimeText)}</span>` : ''}
          </div>
          ${
            hasHosts
              ? `
                <div class="pve-host-pills" role="region" aria-label="PVE 主机切换" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  ${state.hosts
                    .map((h) => {
                      const isActive = h.id === state.activeHostId;
                      const shortAddr = extractHostShort(h.apiUrl);
                      const dotCls = h.status === 'error' ? 'danger' : isActive ? 'ok ping' : 'ok';
                      return `
                        <button
                          type="button"
                          class="pve-host-pill ${isActive ? 'active' : ''}"
                          data-pve-switch-host="${esc(h.id)}"
                          ${shortAddr ? `data-rich-tip-title="${esc(h.name)}" data-rich-tip="API 地址：${esc(shortAddr)}"` : ''}
                        >
                          <span class="pulse-dot ${dotCls}"></span>
                          <span class="pve-host-pill-name">${esc(h.name)}</span>
                          ${shortAddr ? `<span class="pve-host-pill-addr mono">${esc(shortAddr)}</span>` : ''}
                        </button>
                      `;
                    })
                    .join('')}
                  <button type="button" class="pve-host-pill pve-host-pill-add" id="btn-pve-strip-add" aria-label="添加新的 PVE 主机">
                    ${ICONS.plus}<span>添加主机</span>
                  </button>
                </div>
              `
              : ''
          }
        </div>
        <div class="section-actions" style="flex-shrink:0;">
          <button type="button" class="btn ${hasHosts ? 'btn-tonal' : 'btn-primary'} btn-sm" id="btn-pve-manage-hosts">
            ${hasHosts ? ICONS.settings : ICONS.plus}
            <span>${hasHosts ? '管理节点' : '添加 PVE 主机'}</span>
          </button>
          <button type="button" class="btn btn-tonal btn-sm" id="btn-pve-refresh" ${state.refreshing ? 'disabled' : ''}>
            ${state.refreshing ? ICONS.spinner : ICONS.refresh}
            <span>${state.refreshing ? '刷新中…' : '刷新状态'}</span>
          </button>
          <a class="btn btn-accent-outline btn-sm" href="${esc(publicHref)}" target="_blank" rel="noopener noreferrer">
            ${ICONS.extLink}<span>原生面板 ↗</span>
          </a>
        </div>
      </div>

      <!-- Layer 2: 5 Independent iOS Segmented Tabs -->
      <div style="padding:10px 18px;border-top:1px solid var(--ios-divider);background:var(--ios-surface-low);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div class="ios-segmented" id="pve-main-tabs" role="tablist" aria-label="PVE 功能视图切换">
          <button type="button" role="tab" class="ios-seg-btn ${state.mainTab === 'guests' ? 'active' : ''}" aria-selected="${state.mainTab === 'guests'}" data-pve-tab="guests" id="pve-tab-btn-guests">
            <span>实例管理</span>
            <span class="badge badge-neutral mono" id="pve-tab-cnt-guests" style="padding:0 6px;font-size:10.5px;">${vms.length}</span>
          </button>
          <button type="button" role="tab" class="ios-seg-btn ${state.mainTab === 'storage' ? 'active' : ''}" aria-selected="${state.mainTab === 'storage'}" data-pve-tab="storage" id="pve-tab-btn-storage">
            <span>存储池</span>
            <span class="badge badge-neutral mono" id="pve-tab-cnt-storage" style="padding:0 6px;font-size:10.5px;">${storages.length}</span>
          </button>
          <button type="button" role="tab" class="ios-seg-btn ${state.mainTab === 'backups' ? 'active' : ''}" aria-selected="${state.mainTab === 'backups'}" data-pve-tab="backups" id="pve-tab-btn-backups">
            <span>备份与定时</span>
          </button>
          <button type="button" role="tab" class="ios-seg-btn ${state.mainTab === 'system' ? 'active' : ''}" aria-selected="${state.mainTab === 'system'}" data-pve-tab="system" id="pve-tab-btn-system">
            <span>宿主机运维</span>
          </button>
          <button type="button" role="tab" class="ios-seg-btn ${state.mainTab === 'tasks' ? 'active' : ''}" aria-selected="${state.mainTab === 'tasks'}" data-pve-tab="tasks" id="pve-tab-btn-tasks">
            <span>任务日志</span>
            <span class="badge ${failedTasks > 0 ? 'badge-danger' : 'badge-neutral'} mono" id="pve-tab-cnt-tasks" style="padding:0 6px;font-size:10.5px;">${failedTasks > 0 ? `${tasks.length} · ${failedTasks}异常` : tasks.length}</span>
          </button>
        </div>
      </div>
    `;

    hostEl.querySelector('#btn-pve-manage-hosts')?.addEventListener('click', () => {
      openHostConfigDrawer(hasHosts ? null : '__new__');
    });
    hostEl.querySelector('#btn-pve-strip-add')?.addEventListener('click', () => {
      openHostConfigDrawer('__new__');
    });
    hostEl.querySelector('#btn-pve-refresh')?.addEventListener('click', () => {
      resetPerHostCaches();
      fetchOverview({ silent: true, showToast: true });
    });
    hostEl.querySelectorAll('[data-pve-switch-host]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.getAttribute('data-pve-switch-host') || '';
        if (!nextId || nextId === state.activeHostId) return;
        state.activeHostId = nextId;
        localStorage.setItem(STORAGE_ACTIVE_HOST, nextId);
        resetPerHostCaches();
        renderHeader();
        fetchOverview({ silent: true, showToast: true });
      });
    });
    hostEl.querySelectorAll('[data-pve-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-pve-tab') || 'guests';
        switchMainTab(nextTab);
      });
    });

    updateRefreshHint();
    bindRichTooltips(hostEl);
  }

  /* ==========================================================================
   * 2. Permission Guidance Banner
   * ========================================================================== */
  function renderPermBanner() {
    const hostEl = containerEl.querySelector('#pve-perm-host');
    if (!hostEl) return;

    const caps = getCaps();
    const noHosts = state.hosts.length === 0 && (state.data?.mode === 'demo' || state.data?.status === 'demo');
    const missingPower = !caps.canPower;
    const missingConsole = !caps.canConsole;
    const missingSnap = !caps.canSnapshot;
    const missingConfig = !caps.canConfig;

    if (!noHosts && !missingPower && !missingConsole && !missingConfig) {
      hostEl.innerHTML = '';
      return;
    }

    const enabledList = [
      '实时监控 (Sys.Audit)',
      '配置与状态查看 (VM.Audit)',
      ...(caps.canPower ? ['电源控制 (VM.PowerMgmt)'] : []),
      ...(caps.canSnapshot ? ['快照管理 (VM.Snapshot)'] : []),
      ...(caps.canConsole ? ['VNC / 终端 (VM.Console)'] : []),
      ...(caps.canConfig ? ['资源配置与扩容 (VM.Config.*)'] : []),
    ];

    const missingList = [
      ...(missingPower ? ['VM.PowerMgmt（开/关机与重启）'] : []),
      ...(missingSnap ? ['VM.Snapshot（快照与回滚）'] : []),
      ...(missingConsole ? ['VM.Console / Sys.Console（VNC & 终端）'] : []),
      ...(missingConfig ? ['VM.Config.* / Datastore.Allocate（配置、扩容与外置存储）'] : []),
    ];

    hostEl.innerHTML = `
      <section class="pve-perm-banner">
        <div class="pve-perm-top">
          <div style="display:flex;align-items:flex-start;gap:12px;min-width:0;">
            <span class="icon-tile sm tone-warn" aria-hidden="true">${ICONS.shieldAlert}</span>
            <div style="min-width:0;">
              <div class="pve-perm-title">
                ${noHosts ? '当前处于演示模式 — 尚未配置真实 PVE 管理主机' : '当前 API Token 处于受限模式，部分高级控制能力待授权'}
              </div>
              <div class="pve-perm-sub">
                ${
                  noHosts
                    ? '可立即添加一台或多台 Proxmox VE 主机并配置 API Token，统一接管虚拟机配置、外置存储、备份计划与 Web 终端。'
                    : '只读监控与审计已就绪；为 API Token 补齐下方权限即可解锁全部电源、配置扩容、外置存储与 Web 终端能力。'
                }
              </div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0;">
            <button type="button" class="btn btn-primary btn-sm" id="btn-pve-perm-config">
              ${ICONS.settings}<span>更新 Token / 添加节点</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btn-pve-perm-copy">
              ${ICONS.copy}<span>复制授权命令</span>
            </button>
          </div>
        </div>

        <div class="pve-perm-matrix">
          <div class="pve-perm-col">
            <span class="pve-perm-col-label">已开启能力</span>
            <div class="chip-row">
              ${enabledList.map((t) => `<span class="badge badge-ok">${esc(t)}</span>`).join('')}
            </div>
          </div>
          ${
            missingList.length
              ? `
                <div class="pve-perm-col">
                  <span class="pve-perm-col-label">待授权权限</span>
                  <div class="chip-row">
                    ${missingList.map((t) => `<span class="badge badge-warn">${esc(t)}</span>`).join('')}
                  </div>
                </div>
              `
              : ''
          }
        </div>

        <details class="details-fold" style="margin-top:10px;background:var(--bg-card);">
          <summary>
            <span>查看 Proxmox VE 推荐角色授权命令（pveum）</span>
            <span class="muted" style="font-size:11.5px;">展开 / 收起</span>
          </summary>
          <div>
            <div class="code-block" style="font-size:11.5px;">${esc(PVE_ACL_EXAMPLE)}</div>
          </div>
        </details>
      </section>
    `;

    hostEl.querySelector('#btn-pve-perm-config')?.addEventListener('click', () => {
      openHostConfigDrawer(state.hosts.length ? state.activeHostId : '__new__');
    });
    hostEl.querySelector('#btn-pve-perm-copy')?.addEventListener('click', () => {
      copyText(PVE_ACL_EXAMPLE, '已复制 PVE 推荐角色授权命令');
    });
  }

  /* ==========================================================================
   * 3. Four Bento Hero KPI Cards
   * ========================================================================== */
  function renderKpis({live = false} = {}) {
    const hostEl = containerEl.querySelector('#pve-kpi-host');
    if (!hostEl) return;

    const d = state.data || {};
    const s = d.summary || {};
    const nodes = Array.isArray(d.nodes) ? d.nodes : [];
    const storages = Array.isArray(d.storages) ? d.storages : [];
    const rrd = Array.isArray(d.rrd) ? d.rrd : [];
    const primaryNode = nodes[0] || {};

    const cpuPct = Math.max(0, Math.min(100, Number(s.cpuPct ?? primaryNode.cpuPct ?? 0)));
    const memPct = Math.max(0, Math.min(100, Number(s.memPct ?? primaryNode.memPct ?? 0)));
    const memUsed = Number(s.memUsedBytes ?? primaryNode.mem ?? 0);
    const memTotal = Number(s.memTotalBytes ?? primaryNode.maxmem ?? 0);

    const vmsTotal = Number(s.vmsTotal ?? 0);
    const vmsRunning = Number(s.vmsRunning ?? 0);
    const lxcTotal = Number(s.lxcTotal ?? 0);
    const lxcRunning = Number(s.lxcRunning ?? 0);
    const guestsTotal = vmsTotal + lxcTotal;
    const guestsRunning = vmsRunning + lxcRunning;
    const guestRunPct = guestsTotal > 0 ? Math.round((guestsRunning / guestsTotal) * 100) : 0;

    const storageTotal = Number(s.storageTotal ?? storages.length);
    const storageOffline = Number(s.storageOffline ?? storages.filter((st) => st.active === false || st.online === false).length);
    const storageOnline = Math.max(0, storageTotal - storageOffline);
    const topStorage = storages
      .slice()
      .sort((a, b) => Number(b.usedPct || 0) - Number(a.usedPct || 0))[0];
    const maxStoragePct = Math.round(Number(topStorage?.usedPct || 0));

    const rrdCpuVals = rrd.map((pt) => Number(pt.cpuPct || 0));
    const cpuSpark = rrdCpuVals.length >= 2 ? rrdCpuVals.slice(-16) : [cpuPct, cpuPct];
    const loadArr = Array.isArray(primaryNode.loadavg) ? primaryNode.loadavg : [];
    const loadText = loadArr.length ? loadArr.slice(0, 3).map((x) => Number(x).toFixed(2)).join(' / ') : '—';
    const totalCores = nodes.reduce((acc, n) => acc + (Number(n.maxcpu) || 0), 0) || Number(primaryNode.maxcpu || 0);

    const memTone = pctTone(memPct, true);
    const cpuTone = pctTone(cpuPct, true);
    const storageTone = storageOffline > 0 ? 'danger' : pctTone(maxStoragePct, true);

    const markup = `
      <article class="bento-card bento-kpi interactive reveal-item" id="pve-kpi-sys-jump" role="button" tabindex="0" data-rich-tip-title="宿主机运维" data-rich-tip="点击直达「宿主机运维」，查看多时间窗口 RRD 趋势、物理硬盘 S.M.A.R.T 与核心服务。">
        <div class="bento-kpi-top">
          <span class="icon-tile tone-blue" aria-hidden="true">${ICONS.cpu}</span>
          ${badgeHtml(`负载 ${loadText}`, cpuTone === 'danger' ? 'danger' : 'accent')}
        </div>
        <div class="bento-kpi-mid">
          <div style="min-width:0;">
            <div class="muted" style="font-size:12px;font-weight:500;">宿主机 CPU & 负载</div>
            <div class="kpi-value" style="margin-top:4px;">
              <span data-countup="${Math.round(cpuPct)}">${Math.round(cpuPct)}</span>
              <span class="kpi-unit">% · ${totalCores || '—'} 核</span>
            </div>
          </div>
          ${sparklineSvg(cpuSpark, { width: 82, height: 34, tone: cpuTone })}
        </div>
        <div class="bento-kpi-foot">
          <span class="truncate">${esc(primaryNode.cpuModel || 'Proxmox VE 宿主机')}</span>
          <span class="text-accent" style="font-weight:600;flex-shrink:0;">运维 →</span>
        </div>
      </article>

      <article class="bento-card bento-kpi reveal-item ${memPct >= 90 ? 'pve-kpi-alert' : ''}" data-rich-tip-title="宿主机内存水位" data-rich-tip="展示 Proxmox VE 物理宿主机当前已分配/占用内存与总物理内存之比（含缓存与虚拟机开销）。">
        <div class="bento-kpi-top">
          <span class="icon-tile tone-${memTone === 'danger' ? 'danger' : memTone === 'warn' ? 'warn' : 'indigo'}" aria-hidden="true">${ICONS.memory}</span>
          ${
            memPct >= 90
              ? badgeHtml('高水位告警 ≥90%', 'danger')
              : memPct >= 75
                ? badgeHtml('水位偏高', 'warn')
                : badgeHtml('内存充裕', 'ok')
          }
        </div>
        <div class="bento-kpi-mid">
          <div style="min-width:0;">
            <div class="muted" style="font-size:12px;font-weight:500;">宿主机内存水位</div>
            <div class="kpi-value" style="margin-top:4px;">
              <span>${esc(fmtBytes(memUsed))}</span>
            </div>
          </div>
          ${ringGaugeSvg(memPct, { size: 58, stroke: 5.5, tone: memTone })}
        </div>
        <div class="bento-kpi-foot">
          <span class="mono truncate">总内存 ${esc(fmtBytes(memTotal))}</span>
          <span class="mono ${memPct >= 90 ? 'text-danger' : memPct >= 75 ? 'text-warn' : ''}" style="font-weight:650;">${fmtPct(memPct)}</span>
        </div>
      </article>

      <article class="bento-card bento-kpi interactive reveal-item" id="pve-kpi-guests-jump" role="button" tabindex="0" data-rich-tip-title="实例管理" data-rich-tip="点击切换至「实例管理」，控制 QEMU 虚拟机与 LXC 容器电源、控制台与核心保护锁。">
        <div class="bento-kpi-top">
          <span class="icon-tile tone-ok" aria-hidden="true">${ICONS.vm}</span>
          ${badgeHtml(`${Number(s.nodesOnline ?? nodes.length)}/${Number(s.nodesTotal ?? nodes.length)} 宿主机在线`, 'ok')}
        </div>
        <div class="bento-kpi-mid">
          <div style="min-width:0;">
            <div class="muted" style="font-size:12px;font-weight:500;">虚拟机 & LXC 在线比</div>
            <div class="kpi-value" style="margin-top:4px;">
              <span data-countup="${guestsRunning}">${guestsRunning}</span>
              <span class="kpi-unit">/ ${guestsTotal} 运行中</span>
            </div>
          </div>
          ${ringGaugeSvg(guestRunPct, { size: 58, stroke: 5.5, tone: 'ok' })}
        </div>
        <div class="bento-kpi-foot">
          <span class="mono">QEMU ${vmsRunning}/${vmsTotal}</span>
          <span class="mono">LXC ${lxcRunning}/${lxcTotal}</span>
        </div>
      </article>

      <article class="bento-card bento-kpi interactive reveal-item" id="pve-kpi-storage-jump" role="button" tabindex="0" data-rich-tip-title="存储池健康度" data-rich-tip="点击直达「存储池」，管理本地盘、SMB/NFS 外置 NAS、ISO 镜像与备份归档。">
        <div class="bento-kpi-top">
          <span class="icon-tile tone-${storageOffline > 0 ? 'danger' : 'teal'}" aria-hidden="true">${ICONS.storage}</span>
          ${
            storageOffline > 0
              ? badgeHtml(`${storageOffline} 池离线告警`, 'danger')
              : badgeHtml('存储池健康', 'ok')
          }
        </div>
        <div class="bento-kpi-mid">
          <div style="min-width:0;">
            <div class="muted" style="font-size:12px;font-weight:500;">存储池健康度</div>
            <div class="kpi-value" style="margin-top:4px;">
              <span data-countup="${storageOnline}">${storageOnline}</span>
              <span class="kpi-unit">/ ${storageTotal} 在线</span>
            </div>
          </div>
          ${ringGaugeSvg(maxStoragePct, { size: 58, stroke: 5.5, tone: storageTone })}
        </div>
        <div class="bento-kpi-foot">
          <span class="truncate">${topStorage ? `最高 ${esc(topStorage.storage)} (${maxStoragePct}%)` : '查看存储池明细'}</span>
          <span class="text-accent" style="font-weight:600;flex-shrink:0;">管理 →</span>
        </div>
      </article>
    `;

    if (live) {
      patchLiveHtml(hostEl, markup);
      bindRichTooltips(hostEl);
      return;
    }
    hostEl.innerHTML = markup;

    const bindJump = (sel, tab) => {
      const el = hostEl.querySelector(sel);
      if (!el) return;
      el.addEventListener('click', () => switchMainTab(tab));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          switchMainTab(tab);
        }
      });
    };
    bindJump('#pve-kpi-storage-jump', 'storage');
    bindJump('#pve-kpi-sys-jump', 'system');
    bindJump('#pve-kpi-guests-jump', 'guests');
    bindRichTooltips(hostEl);
  }

  /* ==========================================================================
   * 4. Tab 1 — Guests (VM & LXC) Cards & Compact Table
   * ========================================================================== */
  function updateGuestFilterCounts() {
    const vms = getVms();
    const counts = {
      all: vms.length,
      running: vms.filter((v) => String(v.status || '').toLowerCase() === 'running').length,
      stopped: vms.filter((v) => String(v.status || '').toLowerCase() !== 'running').length,
      protected: vms.filter((v) => v.protected).length,
      qemu: vms.filter((v) => String(v.type || 'qemu').toLowerCase() === 'qemu').length,
      lxc: vms.filter((v) => String(v.type || 'qemu').toLowerCase() === 'lxc').length,
    };
    for (const [k, cnt] of Object.entries(counts)) {
      const el = containerEl.querySelector(`[data-pf-cnt="${k}"]`);
      if (el) el.textContent = String(cnt);
    }
  }

  function renderGuestsStage() {
    updateGuestFilterCounts();
    const stageEl = containerEl.querySelector('#pve-stage');
    if (!stageEl) return;

    lastRenderedGuestSignature = guestRenderSignature();
    const list = getFilteredVms();
    if (!list.length) {
      stageEl.innerHTML = `
        <section class="bento-card">
          ${emptyStateHtml({
            title: getVms().length ? '没有匹配的虚拟机或容器' : '暂无虚拟机或 LXC 容器',
            desc: getVms().length
              ? '请调整搜索关键字或筛选条件重试'
              : '请检查 PVE 节点连接状态或 API Token 是否具有 VM.Audit 权限',
            actionHtml: getVms().length
              ? '<button type="button" class="btn btn-tonal btn-sm" id="btn-pve-reset-filter">重置筛选</button>'
              : '<button type="button" class="btn btn-primary btn-sm" id="btn-pve-empty-config">配置 PVE 节点</button>',
          })}
        </section>
      `;
      stageEl.querySelector('#btn-pve-reset-filter')?.addEventListener('click', () => {
        state.search = '';
        state.filter = 'all';
        const inp = containerEl.querySelector('#pve-search');
        if (inp) inp.value = '';
        containerEl.querySelectorAll('[data-pve-filter]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-pve-filter') === 'all');
        });
        renderGuestsStage();
      });
      stageEl.querySelector('#btn-pve-empty-config')?.addEventListener('click', () => openHostConfigDrawer());
      return;
    }

    if (state.viewMode === 'table') {
      renderGuestsTable(stageEl, list);
      const tableHost = stageEl.querySelector('.pve-table-band') || stageEl;
      paginateElements(tableHost, 'tbody > tr', 'guests-' + state.filter, pageMemory, '实例列表分页');
    } else {
      renderGuestsCards(stageEl, list);
      paginateElements(stageEl, '[data-card-key]', 'guests-' + state.filter, pageMemory, '实例列表分页');
    }

    bindGuestStageActions(stageEl, list);
    bindPopoverMenus(stageEl);
    upgradeRichTooltips(stageEl);
  }

  function renderGuestSymmetricalActionsHtml(vm, caps, publicHref, { compact = false } = {}) {
    const key = `${vm.node}:${vm.type}:${vm.vmid}`;
    const isQemu = String(vm.type || 'qemu').toLowerCase() === 'qemu';
    const isLxc = !isQemu;
    const isRunning = String(vm.status || '').toLowerCase() === 'running';
    const isPaused = ['paused', 'suspended'].includes(String(vm.status || '').toLowerCase());
    const isBusy = state.busyGuests.has(key);
    const powerDisabled = !caps.canPower || isBusy;
    const powerTip = !caps.canPower
      ? '需要 VM.PowerMgmt 权限'
      : isBusy
        ? '正在执行电源操作，请稍候'
        : '';

    const vncDisabled = !caps.canConsole || !isRunning;
    const vncTip = !caps.canConsole ? '需要 VM.Console 权限' : !isRunning ? '实例未运行，无法打开 VNC' : '打开原生 VNC 图形控制台';
    const shellDisabled = !caps.canConsole || !isRunning;
    const shellTip = !caps.canConsole ? '需要 VM.Console 权限' : !isRunning ? '容器未运行，无法打开 Shell' : '打开 LXC 容器 Web Shell 终端';

    const consoleHtml = `
      <button
        type="button"
        class="btn btn-primary btn-sm"
        data-pve-vnc="${esc(key)}"
        ${vncDisabled ? 'disabled' : ''}
        data-rich-tip-title="VNC 控制台"
        data-rich-tip="${esc(vncTip)}"
        aria-label="${esc(`VNC 控制台 · ${vncTip}`)}"
      >${ICONS.console}<span>VNC</span></button>
      ${
        isLxc
          ? `
            <button
              type="button"
              class="btn btn-accent-outline btn-sm"
              data-pve-term-lxc="${esc(key)}"
              ${shellDisabled ? 'disabled' : ''}
              data-rich-tip-title="Web Shell"
              data-rich-tip="${esc(shellTip)}"
              aria-label="${esc(`Shell 终端 · ${shellTip}`)}"
            >${ICONS.terminal}<span>Shell</span></button>
          `
          : ''
      }
    `;

    const powerHtml = isRunning
      ? `
        <button
          type="button"
          class="btn btn-tonal btn-sm ${compact ? 'btn-icon' : ''}"
          data-pve-power="shutdown"
          data-guest-key="${esc(key)}"
          ${powerDisabled ? 'disabled' : ''}
          data-rich-tip-title="优雅关机"
          data-rich-tip="${esc(powerTip || '发送 ACPI 优雅关机信号（核心保护节点将触发名称二次验证）')}"
          aria-label="优雅关机"
        >${isBusy ? ICONS.spinner : ICONS.power}${compact ? '' : '<span>关机</span>'}</button>
        <button
          type="button"
          class="btn btn-tonal btn-sm ${compact ? 'btn-icon' : ''}"
          data-pve-power="reboot"
          data-guest-key="${esc(key)}"
          ${powerDisabled ? 'disabled' : ''}
          data-rich-tip-title="重启实例"
          data-rich-tip="${esc(powerTip || '优雅重启该实例（核心保护节点将触发名称二次验证）')}"
          aria-label="重启实例"
        >${isBusy ? ICONS.spinner : ICONS.reboot}${compact ? '' : '<span>重启</span>'}</button>
      `
      : isPaused && isQemu
        ? `
          <button
            type="button"
            class="btn btn-accent-outline btn-sm"
            data-pve-power="resume"
            data-guest-key="${esc(key)}"
            ${powerDisabled ? 'disabled' : ''}
            data-rich-tip-title="恢复运行"
            data-rich-tip="${esc(powerTip || '从挂起状态恢复运行该虚拟机')}"
            aria-label="恢复运行"
          >${isBusy ? ICONS.spinner : ICONS.play}<span>恢复</span></button>
        `
        : `
          <button
            type="button"
            class="btn btn-accent-outline btn-sm"
            data-pve-power="start"
            data-guest-key="${esc(key)}"
            ${powerDisabled ? 'disabled' : ''}
            data-rich-tip-title="启动实例"
            data-rich-tip="${esc(powerTip || '开机启动该实例')}"
            aria-label="启动实例"
          >${isBusy ? ICONS.spinner : ICONS.play}<span>启动</span></button>
        `;

    const protectHtml = `
      <button
        type="button"
        class="btn btn-tonal btn-icon btn-sm pve-protection-toggle ${vm.protected ? 'is-protected' : ''}"
        aria-pressed="${Boolean(vm.protected)}"
        aria-label="${vm.protected ? '已启用核心保护，点击取消保护' : '未启用核心保护，点击启用保护'}"
        data-pve-toggle-protect="${esc(key)}"
        ${isBusy ? 'disabled' : ''}
        data-rich-tip-title="${vm.protected ? '核心保护已开启' : '核心保护未开启'}"
        data-rich-tip="${vm.protected ? '已开启防误关机安全锁：关机/重启/回滚/销毁前需准确输入实例名称。点击可取消保护。' : '点击将该实例加入核心保护清单，防止误操作导致网络中断。'}"
      >${ICONS.shield}</button>
    `;

    const detailHtml = `
      <button type="button" class="btn btn-ghost btn-sm" data-pve-open-detail="${esc(key)}">详情</button>
      ${renderGuestPopoverHtml(vm, caps, publicHref)}
    `;

    return { consoleHtml, powerHtml, protectHtml, detailHtml };
  }

  function renderGuestPopoverHtml(vm, caps, publicHref) {
    const isRunning = String(vm.status || '').toLowerCase() === 'running';
    const isPaused = ['paused', 'suspended'].includes(String(vm.status || '').toLowerCase());
    const isQemu = String(vm.type || 'qemu').toLowerCase() === 'qemu';
    const key = `${vm.node}:${vm.type}:${vm.vmid}`;
    const isBusy = state.busyGuests.has(key);
    const disabledPower = !caps.canPower
      ? 'disabled title="需要 VM.PowerMgmt 权限"'
      : isBusy
        ? 'disabled title="正在执行操作，请稍候"'
        : '';
    const disabledBusy = isBusy ? 'disabled title="正在执行操作，请稍候"' : '';
    const disabledSnap = !caps.canSnapshot ? 'disabled title="需要 VM.Snapshot 权限"' : '';

    const menuBtn = ({ icon, label, attrs = '', danger = false }) => `
      <button type="button" class="popover-item ${danger ? 'danger' : ''}" role="menuitem" ${attrs}>
        <span class="popover-item-icon" aria-hidden="true">${icon || ''}</span>
        <span class="popover-item-label">${esc(label)}</span>
      </button>
    `;

    // Normal instance lifecycle actions (separated from forced/destructive power actions)
    const normalPowerItems = [];
    if (isRunning) {
      normalPowerItems.push(menuBtn({icon: ICONS.power, label: '优雅关机', attrs: `data-pve-power="shutdown" data-guest-key="${esc(key)}" ${disabledPower}`}));
      normalPowerItems.push(
        menuBtn({
          icon: ICONS.reboot,
          label: '重启 (Reboot)',
          attrs: `data-pve-power="reboot" data-guest-key="${esc(key)}" ${disabledPower}`,
        })
      );
      if (isQemu) {
        normalPowerItems.push(
          menuBtn({
            icon: ICONS.pause,
            label: '挂起 (Suspend)',
            attrs: `data-pve-power="suspend" data-guest-key="${esc(key)}" ${disabledPower}`,
          })
        );
      }
    } else if (isPaused) {
      if (isQemu) {
        normalPowerItems.push(
          menuBtn({
            icon: ICONS.play,
            label: '恢复运行 (Resume)',
            attrs: `data-pve-power="resume" data-guest-key="${esc(key)}" ${disabledPower}`,
          })
        );
      }
    } else {
      normalPowerItems.push(
        menuBtn({
          icon: ICONS.play,
          label: '开机 (Start)',
          attrs: `data-pve-power="start" data-guest-key="${esc(key)}" ${disabledPower}`,
        })
      );
    }

    // Forced / high-risk power actions
    const dangerPowerItems = [];
    if (isRunning || isPaused) {
      dangerPowerItems.push(
        menuBtn({
          icon: ICONS.power,
          label: '强制断电 (Stop)',
          attrs: `data-pve-power="stop" data-guest-key="${esc(key)}" ${disabledPower}`,
          danger: true,
        })
      );
      if (isQemu && isRunning) {
        dangerPowerItems.push(
          menuBtn({
            icon: ICONS.bolt,
            label: '硬件重置 (Reset)',
            attrs: `data-pve-power="reset" data-guest-key="${esc(key)}" ${disabledPower}`,
            danger: true,
          })
        );
      }
    }

    const sections = [];
    if (normalPowerItems.length) {
      sections.push(`<div class="popover-group-label">实例状态</div>${normalPowerItems.join('')}`);
    }
    if (dangerPowerItems.length) {
      sections.push(`<div class="popover-group-label">强制电源</div>${dangerPowerItems.join('')}`);
    }
    sections.push(`
      <div class="popover-group-label">实例运维</div>
      ${menuBtn({
        icon: vm.protected ? ICONS.unlock : ICONS.shield,
        label: vm.protected ? '取消核心保护' : '设为核心保护',
        attrs: `data-pve-toggle-protect="${esc(key)}" ${disabledBusy}`,
        danger: Boolean(vm.protected),
      })}
      ${menuBtn({
        icon: ICONS.settings,
        label: '调整配置与扩容',
        attrs: `data-pve-open-config="${esc(key)}"`,
      })}
      ${menuBtn({
        icon: ICONS.camera,
        label: '快照管理',
        attrs: `data-pve-open-snap="${esc(key)}" ${disabledSnap}`,
      })}
      ${menuBtn({
        icon: ICONS.archive,
        label: '备份与克隆',
        attrs: `data-pve-open-backup="${esc(key)}"`,
      })}
    `);
    if (publicHref) {
      sections.push(`
        <a class="popover-item" role="menuitem" href="${esc(publicHref)}" target="_blank" rel="noopener noreferrer">
          <span class="popover-item-icon" aria-hidden="true">${ICONS.extLink}</span>
          <span class="popover-item-label">在 PVE 原生打开</span>
          <span class="popover-item-ext" aria-hidden="true">↗</span>
        </a>
      `);
    }

    return `
      <div class="popover-wrap">
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-popover-trigger aria-label="更多操作" title="更多操作">
          ${ICONS.more}
        </button>
        <div class="popover-menu pve-guest-menu" role="menu">
          ${sections.join('<div class="popover-sep"></div>')}
        </div>
      </div>
    `;
  }

  function renderGuestsCards(stageEl, list) {
    const caps = getCaps();
    const publicHref = '/native/pve/';

    stageEl.innerHTML = `
      <div class="bento-grid-3">
        ${list
          .map((vm) => {
            const key = `${vm.node}:${vm.type}:${vm.vmid}`;
            const isQemu = String(vm.type || 'qemu').toLowerCase() === 'qemu';
            const isRunning = String(vm.status || '').toLowerCase() === 'running';
            const isPaused = ['paused', 'suspended'].includes(String(vm.status || '').toLowerCase());
            const st = guestStatusMeta(vm.status);
            const cpuPct = Math.max(0, Math.min(100, Number(vm.cpuPct) || 0));
            const cpuBarCls = cpuPct >= 90 ? 'danger' : cpuPct >= 75 ? 'warn' : '';
            const uptimeVal = vm.uptimeSec ?? vm.uptime ?? 0;
            const uptimeDisplay = isRunning ? fmtUptime(uptimeVal) : isPaused ? '已挂起' : '已关机';
            const tags = Array.isArray(vm.tags)
              ? vm.tags.filter(Boolean)
              : typeof vm.tags === 'string'
                ? vm.tags.split(/[;,]+/).map((t) => t.trim()).filter(Boolean)
                : [];
            const osMeta = getGuestOsMeta(vm);
            const osBadgeLabel = osMeta?.shortLabel || osMeta?.label || '';
            const actions = renderGuestSymmetricalActionsHtml(vm, caps, publicHref, { compact: true });

            return `
              <article class="bento-card pve-vm-card ${vm.protected ? 'is-protected' : ''} ${!isRunning ? 'is-stopped' : ''}" data-card-key="${esc(key)}">
                <div class="pve-vm-head">
                  <div class="pve-vm-title-wrap pve-vm-clickable" data-pve-open-detail="${esc(key)}" data-rich-tip-title="${esc(vm.name || `VM ${vm.vmid}`)}" data-rich-tip="点击打开实例详情抽屉，查看单机 RRD 趋势、资源配置、快照与备份。">
                    <span class="icon-tile sm os-icon-tile tone-${esc(osMeta?.tone || (isQemu ? 'blue' : 'teal'))}" title="${esc(osMeta?.label || (isQemu ? 'QEMU 虚拟机' : 'LXC 容器'))}" aria-label="${esc(osMeta?.label || (isQemu ? 'QEMU 虚拟机' : 'LXC 容器'))}">
                      ${renderOsIconSvg(osMeta, { size: 20 })}
                    </span>
                    <div class="pve-vm-identity">
                      <div class="pve-vm-name-row">
                        <span class="pve-vm-name truncate">${esc(vm.name || `VM ${vm.vmid}`)}</span>
                        <span class="hn-hash-label is-id is-sm pve-vmid-tag"><span class="hn-hash-mark">#</span>${esc(vm.vmid)}</span>
                      </div>
                      <div class="pve-vm-sub-row">
                        <span class="pve-vm-type-tag ${isQemu ? 'is-qemu' : 'is-lxc'}">${isQemu ? 'QEMU' : 'LXC'}</span>
                        ${osBadgeLabel ? `<span class="badge badge-neutral pve-vm-os-tag" style="padding:1px 6px;font-size:10px;" title="${esc(osMeta.label)}">${esc(osBadgeLabel)}</span>` : ''}
                        <span class="hn-hash-label is-node is-sm pve-vm-node-tag">${esc(vm.node)}</span>
                        ${
                          vm.protected
                            ? `<span class="pve-protection-status" role="img" aria-label="已启用核心保护" data-rich-tip-title="核心保护" data-rich-tip="高危操作前需准确输入实例名称二次验证。">${ICONS.shield}</span>`
                            : ''
                        }
                        ${
                          vm.hasPciPassthrough
                            ? `<span class="badge badge-indigo" style="padding:1px 6px;font-size:10px;">PCI 直通</span>`
                            : ''
                        }
                      </div>
                    </div>
                  </div>
                  <div class="pve-vm-state-meta">
                    <span class="badge badge-${st.badge} pve-vm-status-badge">
                      <span class="pulse-dot ${st.dot}"></span><span>${esc(st.label)}</span>
                    </span>
                    <span class="pve-vm-uptime mono">${esc(uptimeDisplay)}</span>
                  </div>
                </div>

                <div class="tonal-panel pve-vm-telemetry">
                  <div class="pve-vm-meters">
                    <div class="pve-metric-row">
                      <div class="pve-metric-head">
                        <span>CPU</span>
                        <span class="mono">${fmtPct(cpuPct)} · ${esc(vm.cpus || 1)} vCPU</span>
                      </div>
                      <div class="progress-bar">
                        <div class="progress-fill ${cpuBarCls}" style="width:${Math.round(cpuPct)}%;"></div>
                      </div>
                    </div>

                    <div class="pve-metric-row">${guestMemoryCompactHtml(vm)}</div>
                    <div class="pve-metric-row">${guestDiskMeterHtml(vm)}</div>
                  </div>

                  <div class="pve-spec-grid">
                    <div class="pve-spec-cell is-full">
                      <span class="pve-spec-label">IP 地址</span>
                      ${
                        vm.ipHint
                          ? `<button type="button" class="pve-ip-chip mono" data-pve-copy-ip="${esc(vm.ipHint)}" data-rich-tip-title="复制 IP 地址" data-rich-tip="点击复制 ${esc(vm.ipHint)} 到剪贴板"><span class="pve-ip-full">${esc(vm.ipHint)}</span> ${ICONS.copy}</button>`
                          : '<span class="pve-spec-val is-muted mono">未配置</span>'
                      }
                    </div>
                  </div>

                  ${
                    tags.length
                      ? `
                        <div class="pve-vm-tags-row">
                          ${tags.slice(0, 3).map((t) => `<span class="hn-hash-label is-tag is-sm"><span class="hn-hash-mark">#</span>${esc(t)}</span>`).join('')}
                          ${tags.length > 3 ? `<span class="muted mono" style="font-size:10.5px;">+${tags.length - 3}</span>` : ''}
                        </div>
                      `
                      : ''
                  }
                </div>

                <div class="pve-card-footer" style="flex-wrap:wrap;gap:6px;">
                  <div class="pve-card-actions-left">
                    ${actions.consoleHtml}
                    ${actions.powerHtml}
                  </div>
                  <div class="pve-card-actions-right">
                    ${actions.protectHtml}
                    ${actions.detailHtml}
                  </div>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderGuestsTable(stageEl, list) {
    const caps = getCaps();
    const publicHref = '/native/pve/';

    stageEl.innerHTML = `
      <section class="bento-card pve-table-band" style="padding:0;overflow:hidden;">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>VMID / 名称</th>
                <th>状态</th>
                <th>CPU</th>
                <th>
                  <span
                    tabindex="0"
                    style="cursor:help;border-bottom:1px dashed var(--ios-outline-variant);"
                    data-rich-tip-title="内存口径说明"
                    data-rich-tip="优先显示客户机系统内已用 / 当前分配内存；未上报时仅展示分配容量。悬浮具体数值条可查看动态范围、上限与宿主侧占用明细。"
                    aria-label="内存口径说明：系统已用与当前分配"
                  >内存</span>
                </th>
                <th>
                  <span
                    tabindex="0"
                    style="cursor:help;border-bottom:1px dashed var(--ios-outline-variant);"
                    data-rich-tip-title="磁盘口径说明"
                    data-rich-tip="优先展示客户机系统盘文件已用 / 虚拟盘分配容量；带有「映射」前缀表示宿主存储映射块估算，不含客户机文件细粒度计数。"
                    aria-label="磁盘口径说明：文件已用或宿主存储映射与虚拟盘分配"
                  >磁盘占用 / 分配</span>
                </th>
                <th>IP 地址</th>
                <th style="text-align:right;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${list
                .map((vm) => {
                  const key = `${vm.node}:${vm.type}:${vm.vmid}`;
                  const isQemu = String(vm.type || 'qemu').toLowerCase() === 'qemu';
                  const isRunning = String(vm.status || '').toLowerCase() === 'running';
                  const st = guestStatusMeta(vm.status);
                  const cpuPct = Math.max(0, Math.min(100, Number(vm.cpuPct) || 0));
                  const uptimeVal = vm.uptimeSec ?? vm.uptime ?? 0;
                  const osMeta = getGuestOsMeta(vm);
                  const osBadgeLabel = osMeta?.shortLabel || osMeta?.label || '';
                  const actions = renderGuestSymmetricalActionsHtml(vm, caps, publicHref, { compact: true });

                  return `
                    <tr data-row-id="${esc(key)}">
                      <td>
                        <div class="pve-vm-clickable" data-pve-open-detail="${esc(key)}" style="display:flex;align-items:center;gap:9px;min-width:160px;">
                          <span class="icon-tile sm os-icon-tile tone-${esc(osMeta?.tone || (isQemu ? 'blue' : 'teal'))}" style="width:28px;height:28px;border-radius:8px;flex-shrink:0;" title="${esc(osMeta?.label || (isQemu ? 'QEMU 虚拟机' : 'LXC 容器'))}" aria-label="${esc(osMeta?.label || (isQemu ? 'QEMU 虚拟机' : 'LXC 容器'))}">
                            ${renderOsIconSvg(osMeta, { size: 18 })}
                          </span>
                          <span class="hn-hash-label is-id pve-vmid-tag"><span class="hn-hash-mark">#</span>${esc(vm.vmid)}</span>
                          <div style="min-width:0;">
                            <div style="font-weight:650;color:var(--text-primary);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <span>${esc(vm.name || `VM ${vm.vmid}`)}</span>
                              <span class="badge ${isQemu ? 'badge-accent' : 'badge-teal'}" style="padding:1px 6px;font-size:10px;">${isQemu ? 'QEMU' : 'LXC'}</span>
                              ${osBadgeLabel ? `<span class="badge badge-neutral pve-vm-os-tag" style="padding:1px 6px;font-size:10px;" title="${esc(osMeta.label)}">${esc(osBadgeLabel)}</span>` : ''}
                              ${vm.protected ? `<span class="pve-protection-status" role="img" aria-label="已启用核心保护" data-rich-tip-title="核心保护" data-rich-tip="高危操作前需准确输入实例名称二次验证。">${ICONS.shield}</span>` : ''}
                            </div>
                            <div class="muted mono pve-table-identity-meta" style="font-size:11px;display:flex;align-items:center;gap:6px;margin-top:2px;"><span class="hn-hash-label is-node is-sm">${esc(vm.node)}</span><span>${esc(isRunning ? fmtUptime(uptimeVal) : '—')}</span></div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span class="badge badge-${st.badge}">
                          <span class="pulse-dot ${st.dot}"></span>
                          <span>${esc(st.label)}</span>
                        </span>
                      </td>
                      <td>
                        <div class="mono" style="font-size:12px;">${fmtPct(cpuPct)} <span class="muted">/ ${esc(vm.cpus || 1)}C</span></div>
                        <div class="progress-bar" style="width:76px;margin-top:4px;">
                          <div class="progress-fill ${cpuPct >= 90 ? 'danger' : cpuPct >= 75 ? 'warn' : ''}" style="width:${Math.round(cpuPct)}%;"></div>
                        </div>
                      </td>
                      <td>
                        ${guestMemoryCompactHtml(vm, {table:true})}
                      </td>
                      <td>
                        ${guestDiskMeterHtml(vm, {table:true})}
                      </td>
                      <td>
                        ${
                          vm.ipHint
                            ? `<button type="button" class="pve-ip-chip mono" data-pve-copy-ip="${esc(vm.ipHint)}" data-rich-tip-title="复制 IP 地址" data-rich-tip="点击复制 ${esc(vm.ipHint)} 到剪贴板">${esc(vm.ipHint)} ${ICONS.copy}</button>`
                            : '<span class="muted">—</span>'
                        }
                      </td>
                      <td style="text-align:right;">
                        <div class="table-actions">
                          ${actions.consoleHtml}
                          ${actions.powerHtml}
                          ${actions.protectHtml}
                          ${actions.detailHtml}
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  function bindGuestStageActions(stageEl, list) {
    const byKey = new Map(list.map((vm) => [`${vm.node}:${vm.type}:${vm.vmid}`, vm]));

    stageEl.querySelectorAll('[data-pve-copy-ip]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const ip = btn.getAttribute('data-pve-copy-ip') || '';
        if (ip) copyText(ip, `已复制 IP ${ip}`);
      });
    });

    stageEl.querySelectorAll('[data-pve-vnc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vm = byKey.get(btn.getAttribute('data-pve-vnc') || '');
        if (vm) openVncConsoleModal(vm);
      });
    });

    stageEl.querySelectorAll('[data-pve-term-lxc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vm = byKey.get(btn.getAttribute('data-pve-term-lxc') || '');
        if (vm) {
          openTermConsoleModal({
            node: vm.node,
            type: 'lxc',
            vmid: vm.vmid,
            hostId: vm.hostId || state.activeHostId,
            title: `#${vm.vmid} ${vm.name || 'LXC'} · 容器终端`,
          });
        }
      });
    });

    stageEl.querySelectorAll('[data-pve-power]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-pve-power') || '';
        const vm = byKey.get(btn.getAttribute('data-guest-key') || '');
        if (vm && action) handlePowerAction(vm, action);
      });
    });

    stageEl.querySelectorAll('[data-pve-open-detail]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vm = byKey.get(btn.getAttribute('data-pve-open-detail') || '');
        if (vm) openGuestDetailDrawer(vm, 'overview');
      });
    });

    stageEl.querySelectorAll('[data-pve-open-config]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vm = byKey.get(btn.getAttribute('data-pve-open-config') || '');
        if (vm) openGuestDetailDrawer(vm, 'config');
      });
    });

    stageEl.querySelectorAll('[data-pve-open-snap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vm = byKey.get(btn.getAttribute('data-pve-open-snap') || '');
        if (vm) openGuestDetailDrawer(vm, 'snapshots');
      });
    });

    stageEl.querySelectorAll('[data-pve-open-backup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vm = byKey.get(btn.getAttribute('data-pve-open-backup') || '');
        if (vm) openGuestDetailDrawer(vm, 'backup');
      });
    });

    stageEl.querySelectorAll('[data-pve-toggle-protect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vm = byKey.get(btn.getAttribute('data-pve-toggle-protect') || '');
        if (vm) toggleGuestProtection(vm);
      });
    });
  }


  async function toggleGuestProtection(vm, { onUpdated } = {}) {
    const vmidNum = Number(vm.vmid);
    if (!Number.isFinite(vmidNum)) return false;

    const currentlyProtected = Boolean(vm.protected);
    const nextProtected = !currentlyProtected;
    const vmTitle = `#${vm.vmid} (${vm.name || `VM ${vm.vmid}`})`;

    if (currentlyProtected) {
      const ok = await confirmAction({
        title: `取消核心保护 · ${vmTitle}？`,
        message: '取消核心保护后，对该节点执行关机、重启、强制断电、快照回滚或还原覆盖将不再要求手工输入名称二次确认。确定继续吗？',
        confirmLabel: '确认取消保护',
        danger: true,
      });
      if (!ok) return false;
    }

    const hostId = String(vm.hostId || state.activeHostId || state.hosts[0]?.id || '').trim();
    const host = state.hosts.find((h) => h.id === hostId) || null;
    const baseList = Array.isArray(host?.protectedVmids)
      ? host.protectedVmids
      : Array.isArray(state.data?.protectedVmids)
        ? state.data.protectedVmids
        : [];
    const nextSet = new Set(baseList.map((x) => Number(x)).filter(Number.isFinite));
    if (nextProtected) nextSet.add(vmidNum);
    else nextSet.delete(vmidNum);
    const nextList = Array.from(nextSet).sort((a, b) => a - b);

    if (!hostId || host?.readOnly || hostId === 'demo') {
      toast('当前为只读/演示节点，请先在「管理 PVE 节点」中保存为持久化主机后再调整核心保护锁', 'warn');
      openHostConfigDrawer(hostId && hostId !== 'demo' ? hostId : '__new__');
      return false;
    }

    const key = `${vm.node}:${vm.type}:${vm.vmid}`;
    state.busyGuests.add(key);
    if (state.mainTab === 'guests') renderGuestsStage();

    try {
      await apiPatch(`/api/pve/hosts/${encodeURIComponent(hostId)}`, {
        protectedVmids: nextList,
      });

      if (host) host.protectedVmids = nextList;
      if (state.data) {
        state.data.protectedVmids = nextList;
        if (Array.isArray(state.data.vms)) {
          state.data.vms = state.data.vms.map((item) =>
            Number(item.vmid) === vmidNum ? { ...item, protected: nextProtected } : item
          );
        }
      }
      vm.protected = nextProtected;

      toast(
        nextProtected ? `已将 ${vmTitle} 设为核心保护节点` : `已取消 ${vmTitle} 的核心保护标记`,
        'ok'
      );
      if (typeof onUpdated === 'function') onUpdated(nextProtected);
      if (!destroyed && state.mainTab === 'guests') renderGuestsStage();
      fetchOverview({ silent: true });
      return true;
    } catch (err) {
      const msg = err?.message || '更新核心保护标记失败';
      if (hostId === 'env_default' || /env|只读|read.?only|未找到|not found/i.test(msg)) {
        toast('当前主机来自环境变量默认配置，请先在配置抽屉中保存为持久化主机以自定义核心保护锁', 'warn');
      } else {
        toast(msg, 'danger');
      }
      return false;
    } finally {
      state.busyGuests.delete(key);
      if (!destroyed && state.mainTab === 'guests') renderGuestsStage();
    }
  }

  /* ==========================================================================
   * 5. Power Control (Delegates protected lock modal to shared module helper)
   * ========================================================================== */
  async function handlePowerAction(vm, action) {
    const caps = getCaps();
    if (!caps.canPower) {
      toast('当前 API Token 缺少 VM.PowerMgmt 权限，请先授权', 'warn');
      return;
    }

    const meta = POWER_ACTION_META[action] || { label: action, danger: true, disruptive: true };
    const payload = { action };

    if (vm.protected && meta.disruptive) {
      const check = await openProtectedLockModal({
        vm,
        actionLabel: meta.label,
      });
      if (!check?.confirmed) return;
      payload.forceProtected = true;
      payload.confirmVmName = check.confirmVmName;
    } else if (meta.disruptive) {
      const ok = await confirmAction({
        title: `确认${meta.label} #${vm.vmid} (${vm.name})？`,
        message:
          action === 'stop' || action === 'reset'
            ? '强制断电或硬件重置等同于直接拔掉电源，可能导致未保存数据丢失或文件系统损坏。'
            : `即将向 #${vm.vmid} (${vm.name}) 发送「${meta.label}」指令，确定继续吗？`,
        confirmLabel: `确认${meta.label}`,
        danger: meta.danger,
      });
      if (!ok) return;
    }

    const hostId = vm.hostId || state.activeHostId;
    if (hostId) payload.hostId = hostId;
    const key = `${vm.node}:${vm.type}:${vm.vmid}`;
    state.busyGuests.add(key);
    renderGuestsStage();

    try {
      const url = withHostQuery(
        `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/power`,
        hostId
      );
      await apiPost(url, payload);
      toast(`已向 #${vm.vmid} (${vm.name}) 下发「${meta.label}」指令`, 'ok');
      setTimeout(() => {
        if (!destroyed) fetchOverview({ silent: true });
      }, 900);
    } catch (err) {
      toast(err?.message || `${meta.label} 失败`, 'danger');
    } finally {
      state.busyGuests.delete(key);
      if (!destroyed && state.mainTab === 'guests') renderGuestsStage();
    }
  }

  /* ==========================================================================
   * 6A & 6B. Native VNC & Web Terminal Modals (Shared with Cross-View Bridge)
   * ========================================================================== */
  async function openVncConsoleModal(vm) {
    return await launchVncConsoleModal(vm, {
      activeHostId: state.activeHostId,
      publicUrl: state.data?.publicUrl || '',
      isDemo: state.data?.mode === 'demo',
      caps: getCaps(),
    });
  }

  async function openTermConsoleModal({ node, type = 'node', vmid = null, hostId = '', title = '' } = {}) {
    return await launchTermConsoleModal(
      { node, type, vmid, hostId, title },
      {
        activeHostId: state.activeHostId,
        primaryNode: getPrimaryNodeName(),
        isDemo: state.data?.mode === 'demo',
      }
    );
  }

  /* ==========================================================================
   * 6C. Live Task Log Stream Drawer (Auto-poll 1.5s + Abort Running Task)
   * ========================================================================== */
  function openTaskLogDrawer({ node, upid, type = '', id = '', hostId = '', status = '', user = '', starttime = 0, endtime = 0 } = {}) {
    const targetNode = String(node || getPrimaryNodeName()).trim();
    const targetUpid = String(upid || '').trim();
    if (!targetNode || !targetUpid) {
      toast('缺少有效的任务 UPID', 'warn');
      return;
    }

    stopTaskLogPolling();
    const effectiveHostId = hostId || state.activeHostId;
    const typeLabel = TASK_TYPE_LABELS[type] || type || 'PVE 后台任务';
    let drawerClosed = false;
    let latestLogLines = [];
    let latestExitStatus = String(status || '');

    const bodyEl = openDrawer({
      title: `实时任务日志 · ${typeLabel}`,
      subtitle: `${targetNode}${id ? ` · #${id}` : ''}`,
      width: 660,
      contentHtml: `
        <div class="pve-task-log-wrap">
          <div class="pve-task-log-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
              <span class="badge badge-accent" id="pveTaskLogStatus"><span class="pulse-dot ping"></span><span>加载中…</span></span>
              <span class="muted mono" style="font-size:11px;" id="pveTaskLogCount">0 行</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="btnTaskLogAskSteward" style="display:none;">${STEWARD_SPARKLE_SVG}<span>交由管家排查</span></button>
              <button type="button" class="btn btn-tonal btn-sm" id="btnTaskLogCopyUpid">${ICONS.copy}<span>复制 UPID</span></button>
              <button type="button" class="btn btn-tonal btn-sm" id="btnTaskLogRefresh">${ICONS.refresh}<span>刷新</span></button>
              <button type="button" class="btn btn-danger btn-sm" id="btnTaskLogAbort" style="display:none;">${ICONS.x}<span>中止任务</span></button>
            </div>
          </div>
          <div class="pve-task-log-upid mono">${esc(targetUpid)}</div>
          <pre class="pve-task-log-box mono" id="pveTaskLogBox">正在拉取任务输出流…</pre>
        </div>
      `,
      onMount(el, { close }) {
        el.querySelector('#btnTaskLogAskSteward')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          if (!btn || btn.disabled) return;
          const origHtml = btn.innerHTML;
          btn.disabled = true;
          btn.innerHTML = `${STEWARD_SPARKLE_SVG}<span>发起中…</span>`;
          try {
            const result = await launchStewardInvestigation({
              sourcePlugin: 'pve',
              title: `${typeLabel}失败${id ? ` (#${id})` : ''}`,
              summary: `PVE 后台任务「${typeLabel}」(${type || 'task'}) 执行失败，退出状态：${latestExitStatus || 'ERROR'}`,
              target: `${targetNode}${id ? ` / #${id}` : ''}`,
              errorText: latestExitStatus || 'ERROR',
              logExcerpt: latestLogLines.join('\n'),
              metadata: {
                节点: targetNode,
                实例ID: id ? `#${id}` : '宿主机任务',
                任务类型: type ? `${typeLabel} (${type})` : typeLabel,
                操作者: user || '—',
                开始时间: starttime ? fmtEpoch(starttime) : '—',
                耗时: starttime ? fmtDuration(starttime, endtime) : '—',
                UPID: targetUpid,
              },
              ctx,
            });
            if (result?.ok) {
              drawerClosed = true;
              stopTaskLogPolling();
              close?.();
            }
          } finally {
            if (document.body.contains(btn)) {
              btn.disabled = false;
              btn.innerHTML = origHtml;
            }
          }
        });
        el.querySelector('#btnTaskLogCopyUpid')?.addEventListener('click', () => {
          copyText(targetUpid, '已复制任务 UPID');
        });
        el.querySelector('#btnTaskLogRefresh')?.addEventListener('click', () => pollOnce(el));
        el.querySelector('#btnTaskLogAbort')?.addEventListener('click', async () => {
          const ok = await confirmAction({
            title: '中止正在执行的后台任务？',
            message: `确定向宿主机 ${targetNode} 发送中止信号以终止该任务吗？`,
            confirmLabel: '确认中止',
            danger: true,
          });
          if (!ok) return;
          try {
            const url = withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(targetNode)}/tasks/${encodeURIComponent(targetUpid)}`,
              effectiveHostId
            );
            await apiDelete(url);
            toast('已发送任务中止请求', 'ok');
            await pollOnce(el);
          } catch (err) {
            toast(err?.message || '中止任务失败', 'danger');
          }
        });
      },
    });

    const renderLogState = (el, res) => {
      if (!el || !document.body.contains(el)) {
        drawerClosed = true;
        stopTaskLogPolling();
        return;
      }
      const statusEl = el.querySelector('#pveTaskLogStatus');
      const countEl = el.querySelector('#pveTaskLogCount');
      const boxEl = el.querySelector('#pveTaskLogBox');
      const abortBtn = el.querySelector('#btnTaskLogAbort');
      const stewardBtn = el.querySelector('#btnTaskLogAskSteward');

      const rawLines = Array.isArray(res?.lines)
        ? res.lines
        : Array.isArray(res?.log)
          ? res.log
          : [];
      const textLines = rawLines.map((ln) => (typeof ln === 'string' ? ln : String(ln?.t ?? ln?.text ?? '')));
      const isActive = Boolean(res?.active || String(res?.status || '').toLowerCase() === 'running');
      const exitStatus = String(res?.exitstatus || res?.exitStatus || res?.status || '');
      const isOk = !isActive && (exitStatus === 'OK' || exitStatus.startsWith('WARNINGS:') || res?.ok === true);
      latestLogLines = textLines;
      latestExitStatus = exitStatus || latestExitStatus;

      if (statusEl) {
        if (isActive) {
          statusEl.className = 'badge badge-accent';
          statusEl.innerHTML = '<span class="pulse-dot ping"></span><span>执行中 (每 1.5s 自动刷新)</span>';
        } else if (isOk) {
          statusEl.className = 'badge badge-ok';
          statusEl.textContent = `已完成 · ${exitStatus || 'OK'}`;
        } else {
          statusEl.className = 'badge badge-danger';
          statusEl.textContent = `执行结束 · ${exitStatus || 'ERROR'}`;
        }
      }
      if (abortBtn) abortBtn.style.display = isActive ? '' : 'none';
      if (stewardBtn) stewardBtn.style.display = !isActive && !isOk ? '' : 'none';
      if (countEl) countEl.textContent = `${textLines.length} 行`;
      if (boxEl) {
        const atBottom = boxEl.scrollHeight - boxEl.scrollTop - boxEl.clientHeight < 40;
        boxEl.textContent = textLines.length ? textLines.join('\n') : '(暂无日志输出)';
        if (atBottom) boxEl.scrollTop = boxEl.scrollHeight;
      }

      if (!isActive) {
        stopTaskLogPolling();
        if (!destroyed) fetchOverview({ silent: true });
      }
    };

    const pollOnce = async (el) => {
      if (destroyed || drawerClosed || !el || !document.body.contains(el)) {
        stopTaskLogPolling();
        return;
      }
      try {
        const url = withHostQuery(
          `/api/pve/nodes/${encodeURIComponent(targetNode)}/tasks/${encodeURIComponent(targetUpid)}/log`,
          effectiveHostId
        );
        const res = await apiGet(url);
        renderLogState(el, res);
      } catch (err) {
        stopTaskLogPolling();
        const boxEl = el?.querySelector('#pveTaskLogBox');
        const statusEl = el?.querySelector('#pveTaskLogStatus');
        const stewardBtn = el?.querySelector('#btnTaskLogAskSteward');
        latestExitStatus = err?.message || latestExitStatus || '拉取任务日志失败';
        if (statusEl) {
          statusEl.className = 'badge badge-danger';
          statusEl.textContent = '拉取失败';
        }
        if (stewardBtn) stewardBtn.style.display = '';
        if (boxEl) boxEl.textContent = err?.message || '无法读取任务日志';
      }
    };

    pollOnce(bodyEl);
    activeTaskLogTimer = setInterval(() => {
      if (destroyed || drawerClosed || !document.body.contains(bodyEl)) {
        stopTaskLogPolling();
        return;
      }
      pollOnce(bodyEl);
    }, 1500);
  }

  /* ==========================================================================
   * 7. Upgraded 4-Subtab Single-VM / LXC Inspector Drawer
   *    1) 概览与监控  2) 资源配置  3) 快照管理  4) 备份与克隆
   * ========================================================================== */
  async function openGuestDetailDrawer(vm, initialTab = 'overview') {
    const validTabs = ['overview', 'config', 'snapshots', 'backup'];
    let activeTab = validTabs.includes(initialTab) ? initialTab : 'overview';
    let detailData = null;
    let guestRrdTimeframe = 'hour';
    let guestRrdData = [];
    let guestRrdLoading = false;
    let isoOptions = null; // cached list of { volid, storage }
    let vmBackups = null; // cached backups for this vmid
    let lastTaskBanner = null; // { upid, node, type, label }
    const hostId = vm.hostId || state.activeHostId;
    const caps = getCaps();
    const isQemu = String(vm.type || 'qemu').toLowerCase() === 'qemu';
    const isRunning = String(vm.status || '').toLowerCase() === 'running';

    const renderDrawerProtectBtn = (el) => {
      const btn = el?.querySelector('#btn-pve-drawer-protect');
      if (!btn) return;
      const isProt = Boolean(vm.protected);
      btn.className = `btn ${isProt ? 'btn-danger' : 'btn-tonal'} btn-sm`;
      btn.innerHTML = `${isProt ? ICONS.unlock : ICONS.shield}<span>${isProt ? '取消保护' : '核心保护'}</span>`;
    };

    const bodyEl = openDrawer({
      title: `${vm.name || `VM ${vm.vmid}`}`,
      subtitle: `#${vm.vmid} · ${String(vm.type || 'qemu').toUpperCase()} · 宿主机 ${vm.node}`,
      width: 660,
      contentHtml: `
        <div class="pve-drawer-head-bar">
          <div class="seg-control pve-drawer-seg" id="pve-drawer-tabs">
            <button type="button" class="${activeTab === 'overview' ? 'active' : ''}" data-drawer-tab="overview">概览与监控</button>
            <button type="button" class="${activeTab === 'config' ? 'active' : ''}" data-drawer-tab="config">资源配置</button>
            <button type="button" class="${activeTab === 'snapshots' ? 'active' : ''}" data-drawer-tab="snapshots">快照管理</button>
            <button type="button" class="${activeTab === 'backup' ? 'active' : ''}" data-drawer-tab="backup">备份与克隆</button>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${
              !isQemu && isRunning
                ? `<button type="button" class="btn btn-accent-outline btn-sm" id="btn-pve-drawer-shell" ${!caps.canConsole ? 'disabled' : ''}>${ICONS.terminal}<span>Shell</span></button>`
                : ''
            }
            <button type="button" class="btn ${vm.protected ? 'btn-danger' : 'btn-tonal'} btn-sm" id="btn-pve-drawer-protect">
              ${vm.protected ? ICONS.unlock : ICONS.shield}<span>${vm.protected ? '取消保护' : '核心保护'}</span>
            </button>
            <button type="button" class="btn btn-tonal btn-icon btn-sm" id="btn-pve-drawer-refresh" title="刷新详情">${ICONS.refresh}</button>
          </div>
        </div>
        <div id="pve-drawer-task-banner"></div>
        <div id="pve-drawer-stage">${skeletonCardsHtml(3, 'list')}</div>
      `,
      onMount(el) {
        bindSegmentedIndicators(el);
        el.querySelectorAll('[data-drawer-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activeTab = btn.getAttribute('data-drawer-tab') || 'overview';
            el.querySelectorAll('[data-drawer-tab]').forEach((b) => {
              b.classList.toggle('active', b.getAttribute('data-drawer-tab') === activeTab);
            });
            bindSegmentedIndicators(el);
            renderDrawerStage(el);
          });
        });
        el.querySelector('#btn-pve-drawer-shell')?.addEventListener('click', () => {
          openTermConsoleModal({
            node: vm.node,
            type: 'lxc',
            vmid: vm.vmid,
            hostId,
            title: `#${vm.vmid} ${vm.name || 'LXC'} · 容器终端`,
          });
        });
        el.querySelector('#btn-pve-drawer-protect')?.addEventListener('click', async () => {
          await toggleGuestProtection(vm, {
            onUpdated: () => {
              renderDrawerProtectBtn(el);
              if (detailData) renderDrawerStage(el);
            },
          });
        });
        el.querySelector('#btn-pve-drawer-refresh')?.addEventListener('click', () => {
          isoOptions = null;
          vmBackups = null;
          loadDetail(el);
        });
      },
    });

    function showTaskBanner(el, info) {
      lastTaskBanner = info;
      const host = el?.querySelector('#pve-drawer-task-banner');
      if (!host) return;
      if (!info?.upid) {
        host.innerHTML = '';
        return;
      }
      host.innerHTML = `
        <div class="pve-inline-task-banner">
          <div style="display:flex;align-items:center;gap:8px;min-width:0;">
            <span class="pulse-dot ok ping"></span>
            <span class="truncate" style="font-size:12.5px;font-weight:600;">${esc(info.label || '后台任务已提交')}</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btnDrawerOpenLiveLog">${ICONS.doc}<span>查看实时日志</span></button>
        </div>
      `;
      host.querySelector('#btnDrawerOpenLiveLog')?.addEventListener('click', () => {
        openTaskLogDrawer({
          node: info.node || vm.node,
          upid: info.upid,
          type: info.type || '',
          id: String(vm.vmid),
          hostId,
        });
      });
    }

    async function loadGuestRrd(el, timeframe = guestRrdTimeframe) {
      guestRrdTimeframe = timeframe;
      guestRrdLoading = true;
      const rrdHost = el?.querySelector('#pve-guest-rrd-wrap');
      if (rrdHost) {
        rrdHost.innerHTML = `<div class="tonal-panel" style="text-align:center;padding:24px;"><span class="muted" style="font-size:12px;">正在加载 ${esc(TIMEFRAME_LABELS[timeframe] || timeframe)} 趋势数据…</span></div>`;
      }
      try {
        const url = withHostQuery(
          `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/rrd?timeframe=${encodeURIComponent(timeframe)}`,
          hostId
        );
        const res = await apiGet(url);
        guestRrdData = normalizeArrayResponse(res, 'rrd', 'points', 'data');
      } catch {
        guestRrdData = [];
      } finally {
        guestRrdLoading = false;
        if (document.body.contains(el) && activeTab === 'overview') {
          renderGuestRrdSection(el);
        }
      }
    }

    function renderGuestRrdSection(el) {
      const wrap = el?.querySelector('#pve-guest-rrd-wrap');
      if (!wrap) return;
      wrap.innerHTML = `
        <div class="pve-guest-rrd-grid">
          <div class="pve-rrd-mini-card">
            <div class="pve-rrd-mini-head">
              <span>CPU & 内存趋势</span>
              <div class="pve-rrd-legend">
                <span class="pve-leg-item"><i style="background:var(--accent);"></i>CPU</span>
                <span class="pve-leg-item" tabindex="0" style="cursor:help;" data-rich-tip-title="PVE 历史内存曲线说明" data-rich-tip="PVE 历史原始上报，包含缓存与虚拟机开销，与上方客户机系统内已用统计口径不同。" aria-label="PVE 历史内存曲线说明：包含缓存与虚拟机开销"><i style="background:var(--indigo);"></i>PVE 内存</span>
              </div>
            </div>
            <div id="pve-guest-rrd-cm"></div>
          </div>
          <div class="pve-rrd-mini-card">
            <div class="pve-rrd-mini-head">
              <span>网络 & 磁盘 I/O</span>
              <div class="pve-rrd-legend">
                <span class="pve-leg-item"><i style="background:var(--teal);"></i>网络</span>
                <span class="pve-leg-item"><i style="background:var(--warn);"></i>磁盘</span>
              </div>
            </div>
            <div id="pve-guest-rrd-io"></div>
          </div>
        </div>
      `;

      bindRichTooltips(wrap);

      renderDualRrdChart(
        wrap.querySelector('#pve-guest-rrd-cm'),
        guestRrdData,
        { label: 'CPU', colorVar: '--accent', getter: (d) => d.cpuPct ?? (Number(d.cpu || 0) * 100) },
        {
          label: 'PVE 内存（含缓存 / 开销）',
          colorVar: '--indigo',
          getter: (d) => d.memPct ?? (d.maxmem ? (Number(d.mem || 0) / Number(d.maxmem)) * 100 : 0),
        },
        { unit: '%', fixedMax: 100, emptyText: '暂无 CPU / 内存采样数据' }
      );

      renderDualRrdChart(
        wrap.querySelector('#pve-guest-rrd-io'),
        guestRrdData,
        {
          label: '网络',
          colorVar: '--teal',
          getter: (d) => {
            if (d.netInMbps !== undefined || d.netOutMbps !== undefined) {
              return (Number(d.netInMbps || 0) + Number(d.netOutMbps || 0)) / 8; // MB/s
            }
            return (Number(d.netin || 0) + Number(d.netout || 0)) / (1024 * 1024);
          },
        },
        {
          label: '磁盘',
          colorVar: '--warn',
          getter: (d) => {
            if (d.diskReadMBps !== undefined || d.diskWriteMBps !== undefined) {
              return Number(d.diskReadMBps || 0) + Number(d.diskWriteMBps || 0);
            }
            if (d.diskReadMbps !== undefined || d.diskWriteMbps !== undefined) {
              return Number(d.diskReadMbps || 0) + Number(d.diskWriteMbps || 0);
            }
            return (Number(d.diskread || 0) + Number(d.diskwrite || 0)) / (1024 * 1024);
          },
        },
        { unit: 'MB/s', fixedMax: null, emptyText: '暂无网络 / 磁盘 I/O 数据' }
      );
    }

    async function loadIsoListForNode() {
      if (isoOptions !== null) return isoOptions;
      const isoStorages = getOnlineStoragesByContent('iso').filter((s) => !s.node || s.node === vm.node);
      const out = [];
      await Promise.all(
        isoStorages.map(async (st) => {
          try {
            const url = withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(vm.node)}/storage/${encodeURIComponent(st.storage)}/content?content=iso`,
              hostId
            );
            const res = await apiGet(url);
            const items = normalizeArrayResponse(res, 'items', 'content', 'files', 'data');
            items.forEach((it) => {
              if (it?.volid) out.push({ volid: String(it.volid), storage: st.storage, size: Number(it.size || 0) });
            });
          } catch {
            // ignore individual storage failure
          }
        })
      );
      isoOptions = out;
      return out;
    }

    async function loadBackupsForVm() {
      if (vmBackups !== null) return vmBackups;
      const bakStorages = getOnlineStoragesByContent('backup').filter((s) => !s.node || s.node === vm.node);
      const out = [];
      await Promise.all(
        bakStorages.map(async (st) => {
          try {
            const url = withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(vm.node)}/storage/${encodeURIComponent(st.storage)}/content?content=backup`,
              hostId
            );
            const res = await apiGet(url);
            const items = normalizeArrayResponse(res, 'items', 'content', 'files', 'data');
            items.forEach((it) => {
              const bVmid = parseBackupVmid(it);
              if (bVmid === Number(vm.vmid)) {
                out.push({ ...it, storage: st.storage, node: vm.node, vmid: bVmid });
              }
            });
          } catch {
            // ignore
          }
        })
      );
      out.sort((a, b) => Number(b.ctime || 0) - Number(a.ctime || 0));
      vmBackups = out;
      return out;
    }

    async function loadDetail(el) {
      const stage = el?.querySelector('#pve-drawer-stage');
      if (!stage) return;
      stage.innerHTML = skeletonCardsHtml(3, 'list');
      try {
        const url = withHostQuery(
          `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/detail`,
          hostId
        );
        detailData = await apiGet(url);
        if (!document.body.contains(el)) return;
        if (detailData?.name) {
          vm.name = detailData.name;
          const title = el.closest('.drawer')?.querySelector('.drawer-title');
          if (title) title.textContent = detailData.name;
        }
        renderDrawerStage(el);
      } catch (err) {
        if (!document.body.contains(el)) return;
        stage.innerHTML = emptyStateHtml({
          title: '详情加载失败',
          desc: err?.message || '无法读取虚拟机配置与快照',
        });
      }
    }

    function extractNormalizedDetail() {
      const d = detailData || {};
      const cfg = d.config && typeof d.config === 'object' ? d.config : {};
      const disks = Array.isArray(d.disks) ? d.disks : Array.isArray(cfg.disks) ? cfg.disks : [];
      const networks = Array.isArray(d.networks)
        ? d.networks
        : Array.isArray(d.nics)
          ? d.nics
          : Array.isArray(cfg.nics)
            ? cfg.nics
            : [];
      const pciDevices = Array.isArray(d.pciDevices)
        ? d.pciDevices
        : Array.isArray(cfg.hostpci)
          ? cfg.hostpci
          : [];
      const rawIps = Array.isArray(d.ips) ? d.ips : Array.isArray(cfg.ips) ? cfg.ips : [];
      const ipList = [];
      const seenIp = new Set();
      rawIps.forEach((item) => {
        const ipStr = typeof item === 'string' ? item.trim() : String(item?.ip || '').trim();
        if (!ipStr || seenIp.has(ipStr)) return;
        seenIp.add(ipStr);
        ipList.push({
          ip: ipStr,
          iface: typeof item === 'object' ? String(item.interface || item.iface || '') : '',
        });
      });
      const hintIp = String(d.ipHint || vm.ipHint || '').trim();
      if (hintIp && !seenIp.has(hintIp)) {
        seenIp.add(hintIp);
        ipList.push({ ip: hintIp, iface: 'hint' });
      }
      return {
        guest: normalizeGuestMemory(d.guest || d || vm),
        disks,
        networks,
        pciDevices,
        ipList,
        cores: Number(d.cores || cfg.cores || vm.cpus || 1),
        sockets: Number(d.sockets || cfg.sockets || 1),
        memoryMb: Number(d.memoryMb || cfg.memoryMb || Math.round(Number(vm.maxmem || 0) / (1024 * 1024)) || 1024),
        onboot: Boolean(d.onboot ?? cfg.onboot),
        ostype: String(d.ostype || cfg.ostype || (isQemu ? 'l26' : 'Linux Container')),
        bios: String(d.bios || cfg.bios || ''),
        tags: String(d.tags ?? vm.tags ?? ''),
        description: String(d.description ?? cfg.description ?? ''),
        snapshots: Array.isArray(d.snapshots) ? d.snapshots : [],
        detailCaps: d.capabilities || caps,
      };
    }

    function renderDrawerStage(el) {
      const stage = el?.querySelector('#pve-drawer-stage');
      if (!stage || !detailData) return;

      const info = extractNormalizedDetail();
      const effectiveCaps = {
        ...caps,
        ...(info.detailCaps || {}),
      };

      /* ---- Subtab 1: 概览与监控 ---- */
      if (activeTab === 'overview') {
        const hasGpuPci = info.pciDevices.some((p) =>
          /gpu|amd|vga|radeon|nvidia|0300|pcie/i.test(String(typeof p === 'string' ? p : JSON.stringify(p)))
        );
        const detailOsMeta = getGuestOsMeta(vm, {
          ostype: info.ostype,
          os: detailData?.osName || detailData?.os || vm.osName || vm.os || '',
          tags: info.tags,
        });

        stage.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:16px;">
            <form id="pve-detail-name-form" class="pve-detail-name-form" novalidate>
              <label for="pve-detail-name-input">${isQemu ? '虚拟机名称' : '容器主机名'}</label>
              <div class="pve-detail-name-row">
                <input id="pve-detail-name-input" type="text" value="${esc(detailData.name || vm.name || '')}" maxlength="255" required autocomplete="off" spellcheck="false" ${effectiveCaps.canRename ? '' : 'disabled'} />
                <button type="button" class="btn btn-tonal btn-sm" id="btnPveDetailNameCancel" disabled>取消</button>
                <button type="submit" class="btn btn-primary btn-sm" id="btnPveDetailNameSave" disabled>保存名称</button>
              </div>
              <p class="pve-detail-name-feedback" role="status" aria-live="polite">${effectiveCaps.canRename ? (isQemu ? '仅修改显示名称，保存不会重启。支持英文字母、数字、连字符与点。' : '修改容器主机名配置，保存不会重启。支持英文字母、数字、连字符与点。') : '需要 VM.Config.Options 权限才能修改名称。'}</p>
            </form>
            ${guestResourceDetailHtml(info.guest)}
            <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;">
              <div class="stat-mini">
                <span class="stat-mini-label">处理器拓扑</span>
                <span class="stat-mini-value">${esc(info.sockets)} × ${esc(info.cores)} 核</span>
              </div>
              <div class="stat-mini">
                <span class="stat-mini-label">分配内存</span>
                <span class="stat-mini-value">${esc(info.memoryMb)} MB <span class="muted" style="font-size:12px;">(${(info.memoryMb / 1024).toFixed(1)} GiB)</span></span>
              </div>
              <div class="stat-mini">
                <span class="stat-mini-label">开机自启 / 保护</span>
                <span class="stat-mini-value" style="font-size:14px;">${info.onboot ? '开机自启' : '手动启动'} · ${vm.protected ? '已保护' : '标准'}</span>
              </div>
              <div class="stat-mini">
                <span class="stat-mini-label">系统类型 / 固件</span>
                <span class="stat-mini-value" style="font-size:14px;display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;" title="${esc(detailOsMeta?.label || info.ostype)}">
                  ${renderOsIconSvg(detailOsMeta, { size: 16 })}
                  <span>${esc(detailOsMeta?.label || info.ostype)}</span>
                  <span class="muted mono" style="font-size:11.5px;">(${esc(info.ostype)}${info.bios ? ` · ${esc(info.bios.toUpperCase())}` : ''})</span>
                </span>
              </div>
            </div>

            ${
              info.pciDevices.length
                ? `
                  <div class="pve-pci-warn">
                    <div style="display:flex;align-items:center;gap:8px;font-weight:700;color:var(--warn-text);">
                      ${ICONS.shieldAlert}
                      <span>PCI 硬件直通设备清单 (${info.pciDevices.length})</span>
                    </div>
                    <p style="font-size:12px;color:var(--text-secondary);margin-top:5px;line-height:1.55;">
                      ${
                        hasGpuPci
                          ? '检测到 GPU / PCIe 硬件直通设备：关机或重启请务必优先使用「优雅关机」，避免强制断电触发宿主机 PCI Reset Bug。'
                          : '挂载了物理 PCI 直通设备：请优先执行优雅关机，并注意直通虚拟机通常不支持带内存状态快照。'
                      }
                    </p>
                    <div class="pve-pci-list">
                      ${info.pciDevices
                        .map((item) => {
                          if (typeof item === 'string') {
                            return `<div class="mono pve-pci-item">${esc(item)}</div>`;
                          }
                          const keyName = item.key || 'hostpci';
                          const devId = item.deviceId || item.device || item.value || '';
                          return `
                            <div class="pve-pci-item pve-pci-item-rich">
                              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                <span class="badge badge-warn mono" style="padding:1px 7px;font-size:10.5px;">${esc(keyName)}</span>
                                <span class="mono" style="font-weight:700;font-size:12px;">${esc(devId)}</span>
                                ${item.pcie ? `<span class="badge badge-indigo mono" style="padding:1px 6px;font-size:10px;">PCIe</span>` : ''}
                                ${item.romfile ? `<span class="badge badge-neutral mono" style="padding:1px 6px;font-size:10px;">romfile=${esc(item.romfile)}</span>` : ''}
                                ${item.rombar === false ? `<span class="badge badge-neutral mono" style="padding:1px 6px;font-size:10px;">rombar=0</span>` : ''}
                                ${item.mdev ? `<span class="badge badge-teal mono" style="padding:1px 6px;font-size:10px;">mdev=${esc(item.mdev)}</span>` : ''}
                              </div>
                            </div>
                          `;
                        })
                        .join('')}
                    </div>
                  </div>
                `
                : ''
            }

            <!-- Single-VM RRD Trends -->
            <div class="mesh-inset-group">
              <div class="mesh-inset-header" style="margin-bottom:8px;">
                <span class="mesh-inset-title">单机性能监控趋势 (RRD)</span>
                <div class="ios-segmented" id="pve-guest-rrd-tf" role="tablist" aria-label="单机监控时间窗口">
                  ${Object.entries(TIMEFRAME_LABELS)
                    .map(
                      ([tf, lbl]) =>
                        `<button type="button" class="ios-seg-btn ${guestRrdTimeframe === tf ? 'active' : ''}" data-guest-rrd-tf="${tf}" aria-selected="${guestRrdTimeframe === tf}">${esc(lbl)}</button>`
                    )
                    .join('')}
                </div>
              </div>
              <div id="pve-guest-rrd-wrap"></div>
            </div>

            <!-- IP Addresses -->
            <div class="mesh-inset-group">
              <div class="mesh-inset-header">
                <span class="mesh-inset-title">关联 IP 清单 (${info.ipList.length})</span>
              </div>
              <div class="mesh-inset-card">
                ${
                  info.ipList.length
                    ? info.ipList
                        .map(
                          (item) => `
                            <div class="mesh-ip-list-row">
                              <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                                <span class="mesh-ip-list-val">${esc(item.ip)}</span>
                                ${item.iface ? `<span class="badge badge-neutral mono" style="font-size:10px;padding:1px 6px;">${esc(item.iface)}</span>` : ''}
                              </div>
                              <button type="button" class="btn btn-tonal btn-sm" data-drawer-copy="${esc(item.ip)}">${ICONS.copy}<span>复制</span></button>
                            </div>
                          `
                        )
                        .join('')
                    : `<div class="mesh-inset-row"><span class="muted">未检测到 IP（可安装 QEMU Guest Agent 或在主机配置中补充静态映射）</span></div>`
                }
              </div>
            </div>

            <!-- Disks & NICs Compact Readout -->
            <div class="mesh-inset-group">
              <div class="mesh-inset-header">
                <span class="mesh-inset-title">磁盘与网络摘要</span>
              </div>
              <div class="mesh-inset-card">
                ${info.disks
                  .map((d) => {
                    const k = typeof d === 'string' ? d.split(':')[0] : d.key || 'disk';
                    const v = typeof d === 'string' ? d.slice(k.length + 1).trim() || d : d.raw || d.volume || '';
                    return `
                      <div class="mesh-inset-row">
                        <span class="mesh-inset-key mono">${esc(k)}</span>
                        <span class="mesh-inset-val mono" style="word-break:break-all;font-size:11.5px;">${esc(v)}</span>
                      </div>
                    `;
                  })
                  .join('')}
                ${info.networks
                  .map((n) => {
                    const k = typeof n === 'string' ? n.split(':')[0] : n.key || 'net';
                    const v = typeof n === 'string' ? n.slice(k.length + 1).trim() || n : n.raw || [n.model, n.mac, n.bridge].filter(Boolean).join(', ');
                    return `
                      <div class="mesh-inset-row">
                        <span class="mesh-inset-key mono">${esc(k)}</span>
                        <span class="mesh-inset-val mono" style="word-break:break-all;font-size:11.5px;">${esc(v)}</span>
                      </div>
                    `;
                  })
                  .join('')}
                ${!info.disks.length && !info.networks.length ? `<div class="mesh-inset-row"><span class="muted">无硬件明细</span></div>` : ''}
              </div>
            </div>
          </div>
        `;

        const nameForm = stage.querySelector('#pve-detail-name-form');
        const nameInput = nameForm?.querySelector('#pve-detail-name-input');
        const nameSaveBtn = nameForm?.querySelector('#btnPveDetailNameSave');
        const nameCancelBtn = nameForm?.querySelector('#btnPveDetailNameCancel');
        const nameFeedback = nameForm?.querySelector('.pve-detail-name-feedback');
        let savedGuestName = String(detailData.name || vm.name || '').trim();
        const defaultNameHint = effectiveCaps.canRename
          ? isQemu
            ? '仅修改显示名称，保存不会重启。支持英文字母、数字、连字符与点。'
            : '修改容器主机名配置，保存不会重启。支持英文字母、数字、连字符与点。'
          : '需要 VM.Config.Options 权限才能修改名称。';

        const validateGuestNameField = () => {
          if (!nameInput || !nameSaveBtn || !nameCancelBtn || !nameFeedback) return false;
          if (!effectiveCaps.canRename) {
            nameSaveBtn.disabled = true;
            nameCancelBtn.disabled = true;
            return false;
          }
          const raw = nameInput.value;
          const trimmed = raw.trim();
          const dirty = trimmed !== savedGuestName || raw !== savedGuestName;
          nameCancelBtn.disabled = !dirty;

          if (!trimmed) {
            nameFeedback.textContent = '名称不能为空，请输入有效的 DNS 主机名格式。';
            nameFeedback.classList.add('is-error');
            nameSaveBtn.disabled = true;
            return false;
          }
          if (trimmed.length > 255) {
            nameFeedback.textContent = `名称长度超出 255 个字符上限（当前 ${trimmed.length}）。`;
            nameFeedback.classList.add('is-error');
            nameSaveBtn.disabled = true;
            return false;
          }
          if (!GUEST_NAME_REGEX.test(trimmed)) {
            nameFeedback.textContent = '仅允许英文字母、数字、连字符 (-) 或点 (.)，每段需以字母或数字开头和结尾（不支持空格、下划线或中文）。';
            nameFeedback.classList.add('is-error');
            nameSaveBtn.disabled = true;
            return false;
          }
          if (trimmed === savedGuestName) {
            nameFeedback.textContent = defaultNameHint;
            nameFeedback.classList.remove('is-error');
            nameSaveBtn.disabled = true;
            return false;
          }
          nameFeedback.textContent = `名称格式有效，点击「保存名称」将更名为 ${trimmed}`;
          nameFeedback.classList.remove('is-error');
          nameSaveBtn.disabled = false;
          return true;
        };

        nameInput?.addEventListener('input', validateGuestNameField);
        nameCancelBtn?.addEventListener('click', () => {
          if (!nameInput) return;
          nameInput.value = savedGuestName;
          validateGuestNameField();
          nameInput.focus();
        });

        nameForm?.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (!validateGuestNameField()) {
            nameInput?.focus();
            return;
          }
          const name = nameInput.value.trim();
          nameSaveBtn.disabled = true;
          nameCancelBtn.disabled = true;
          nameInput.disabled = true;
          nameSaveBtn.textContent = '保存中…';
          nameFeedback.classList.remove('is-error');
          nameFeedback.textContent = '正在更新实例名称…';
          try {
            const result = await apiPatch(
              `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/name`,
              { name, hostId }
            );
            savedGuestName = result.name;
            vm.name = result.name;
            detailData.name = result.name;
            if (detailData.guest) detailData.guest.name = result.name;
            if (detailData.config) detailData.config[isQemu ? 'name' : 'hostname'] = result.name;
            const title = el.closest('.drawer')?.querySelector('.drawer-title');
            if (title) title.textContent = result.name;
            for (const item of state.data?.vms || []) {
              if (item.node === vm.node && item.type === vm.type && Number(item.vmid) === Number(vm.vmid)) {
                item.name = result.name;
              }
            }
            nameInput.value = result.name;
            nameFeedback.textContent = '名称已保存';
            toast(`已将 #${vm.vmid} 重命名为 ${result.name}`, 'ok');
            if (!destroyed && state.mainTab === 'guests') renderGuestsStage();
          } catch (error) {
            nameFeedback.classList.add('is-error');
            nameFeedback.textContent = error?.message || '名称保存失败';
          } finally {
            nameInput.disabled = false;
            nameSaveBtn.textContent = '保存名称';
            if (nameInput.value.trim() !== savedGuestName) {
              validateGuestNameField();
            } else {
              nameSaveBtn.disabled = true;
              nameCancelBtn.disabled = true;
            }
          }
        });

        upgradeRichTooltips(stage);
        stage.querySelectorAll('[data-guest-rrd-tf]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const tf = btn.getAttribute('data-guest-rrd-tf') || 'hour';
            stage.querySelectorAll('[data-guest-rrd-tf]').forEach((b) => {
              const active = b.getAttribute('data-guest-rrd-tf') === tf;
              b.classList.toggle('active', active);
              b.setAttribute('aria-selected', String(active));
            });
            loadGuestRrd(el, tf);
          });
        });
        stage.querySelectorAll('[data-drawer-copy]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const val = btn.getAttribute('data-drawer-copy') || '';
            if (val) copyText(val, `已复制 ${val}`);
          });
        });

        loadGuestRrd(el, guestRrdTimeframe);
        return;
      }

      /* ---- Subtab 2: 资源配置 ---- */
      if (activeTab === 'config') {
        const canCfg = Boolean(effectiveCaps.canConfig);
        const disabledAttr = !canCfg ? 'disabled title="当前 API Token 缺少 VM.Config.* 配置权限"' : '';
        const cdromDisk = info.disks.find((d) => d.media === 'cdrom' || d.key === 'ide2' || String(d.raw || '').includes('media=cdrom'));
        const curIso = cdromDisk ? String(cdromDisk.volume || 'none') : 'none';
        const resizableDisks = info.disks.filter((d) => {
          const k = String(d.key || '');
          const isCd = d.media === 'cdrom' || String(d.raw || '').includes('media=cdrom');
          if (isCd) return false;
          if (/^(efidisk|tpmstate|unused)/i.test(k)) return false;
          return /^(scsi|virtio|ide|sata|mp)\d+$|^rootfs$/i.test(k);
        });
        const net0 = info.networks.find((n) => n.key === 'net0') || info.networks[0] || null;
        const net0Disconnected = net0 ? /link_down=1/i.test(String(net0.raw || '')) || Boolean(net0.linkDown) : false;
        const net0Vlan = net0 ? String(net0.tag || '') : '';

        stage.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:18px;">
            <form id="pveGuestConfigForm" class="tonal-panel" style="display:flex;flex-direction:column;gap:14px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="font-size:14px;font-weight:700;">计算与基础参数</span>
                ${!canCfg ? badgeHtml('只读 · 缺少 VM.Config.* 权限', 'warn') : ''}
              </div>

              <div class="form-grid">
                <div class="field">
                  <label for="pveCfgCores"><span>CPU 核数 (Cores)</span></label>
                  <input id="pveCfgCores" type="number" min="1" max="128" step="1" value="${esc(info.cores)}" ${disabledAttr} />
                </div>
                <div class="field">
                  <label for="pveCfgMem">
                    <span>内存 (MB)</span>
                    <span class="hint mono" id="pveCfgMemPreview">= ${(info.memoryMb / 1024).toFixed(2)} GiB</span>
                  </label>
                  <input id="pveCfgMem" type="number" min="128" max="524288" step="128" value="${esc(info.memoryMb)}" ${disabledAttr} />
                </div>
                <div class="field field-full">
                  <div class="field-inline" style="background:var(--bg-card);">
                    <div>
                      <div style="font-size:12.5px;font-weight:600;">宿主机开机自动启动 (Start at boot)</div>
                      <div class="muted" style="font-size:11.5px;">PVE 宿主机重启后自动拉起此节点</div>
                    </div>
                    <label class="switch">
                      <input type="checkbox" id="pveCfgOnboot" ${info.onboot ? 'checked' : ''} ${disabledAttr} />
                      <span class="switch-thumb"></span>
                    </label>
                  </div>
                </div>
                <div class="field">
                  <label for="pveCfgTags"><span>标签 (Tags)</span><span class="hint">分号或逗号分隔</span></label>
                  <input id="pveCfgTags" type="text" value="${esc(info.tags)}" placeholder="core;network" ${disabledAttr} />
                </div>
                <div class="field">
                  <label for="pveCfgDesc"><span>备注说明</span></label>
                  <input id="pveCfgDesc" type="text" value="${esc(info.description)}" placeholder="用途与维护备忘" ${disabledAttr} />
                </div>

                ${
                  isQemu
                    ? `
                      <div class="field field-full">
                        <label for="pveCfgIso">
                          <span>光驱 ISO 挂载 / 弹出 (${esc(cdromDisk?.key || 'ide2')})</span>
                          <span class="hint mono">${esc(curIso === 'none' ? '未挂载' : shortVolName(curIso))}</span>
                        </label>
                        <select id="pveCfgIso" ${disabledAttr}>
                          <option value="__unchanged__">保持当前 (${esc(curIso === 'none' ? '空光驱' : shortVolName(curIso))})</option>
                          <option value="none">⏏ 弹出光驱 (none)</option>
                        </select>
                      </div>
                    `
                    : ''
                }

                ${
                  net0
                    ? `
                      <div class="field field-full">
                        <div class="pve-net-quick-card">
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                            <div style="font-size:12.5px;font-weight:700;">网卡快捷管理 (${esc(net0.key || 'net0')})</div>
                            <div class="mono muted" style="font-size:11px;">
                              ${esc(net0.bridge || 'vmbr0')}${net0.mac ? ` · ${esc(net0.mac)}` : ''}${net0.model ? ` · ${esc(net0.model)}` : ''}
                            </div>
                          </div>
                          <div class="form-grid" style="gap:10px;">
                            <div class="field">
                              <label for="pveCfgNetVlan"><span>VLAN Tag（可选）</span></label>
                              <input id="pveCfgNetVlan" type="number" min="1" max="4094" placeholder="留空不设 VLAN" value="${esc(net0Vlan)}" ${disabledAttr} />
                            </div>
                            <div class="field" style="justify-content:flex-end;">
                              <div class="field-inline" style="background:var(--bg-tonal);height:38px;padding:0 12px;">
                                <span style="font-size:12px;font-weight:600;">断开网卡 (Link Down)</span>
                                <label class="switch">
                                  <input type="checkbox" id="pveCfgNetDown" ${net0Disconnected ? 'checked' : ''} ${disabledAttr} />
                                  <span class="switch-thumb"></span>
                                </label>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    `
                    : ''
                }
              </div>

              <div style="display:flex;justify-content:flex-end;gap:8px;align-items:center;">
                <span class="muted" style="font-size:11.5px;margin-right:auto;">部分 CPU/内存变更可能需要重启虚拟机后生效</span>
                <button type="submit" class="btn btn-primary btn-sm" id="btnPveCfgSave" ${disabledAttr}>
                  ${ICONS.check}<span>保存资源配置</span>
                </button>
              </div>
            </form>

            <!-- Online Disk Resize Cards -->
            <div class="mesh-inset-group">
              <div class="mesh-inset-header" style="margin-bottom:8px;">
                <span class="mesh-inset-title">磁盘在线扩容 (${resizableDisks.length})</span>
                <span class="muted" style="font-size:11.5px;">仅支持向上扩容，安全无损</span>
              </div>
              ${
                resizableDisks.length
                  ? `
                    <div class="pve-disk-resize-list">
                      ${resizableDisks
                        .map(
                          (d) => `
                            <div class="pve-disk-resize-card" data-resize-disk="${esc(d.key)}">
                              <div class="pve-disk-resize-top">
                                <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;">
                                  <span class="badge badge-accent mono">${esc(d.key)}</span>
                                  <span class="mono truncate" style="font-size:12px;font-weight:600;">${esc(d.volume || d.raw)}</span>
                                </div>
                                ${d.size ? `<span class="badge badge-neutral mono">当前 ${esc(d.size)}</span>` : ''}
                              </div>
                              <div class="pve-disk-resize-actions">
                                <div class="pve-resize-chips">
                                  ${['+10G', '+20G', '+50G']
                                    .map(
                                      (inc) =>
                                        `<button type="button" class="btn btn-tonal btn-sm mono" data-disk-quick-inc="${inc}" data-disk-key="${esc(d.key)}" ${disabledAttr}>${inc}</button>`
                                    )
                                    .join('')}
                                </div>
                                <div class="pve-resize-custom">
                                  <input type="text" class="mono pve-resize-input" data-disk-custom-input="${esc(d.key)}" placeholder="+10G" ${disabledAttr} />
                                  <button type="button" class="btn btn-accent-outline btn-sm" data-disk-custom-btn="${esc(d.key)}" ${disabledAttr}>扩容</button>
                                </div>
                              </div>
                            </div>
                          `
                        )
                        .join('')}
                    </div>
                  `
                  : `<div class="tonal-panel muted" style="font-size:12px;">未检测到可在线扩容的虚拟磁盘</div>`
              }
            </div>
          </div>
        `;

        const memInput = stage.querySelector('#pveCfgMem');
        const memPreview = stage.querySelector('#pveCfgMemPreview');
        memInput?.addEventListener('input', () => {
          const val = Number(memInput.value) || 0;
          if (memPreview) memPreview.textContent = `= ${(val / 1024).toFixed(2)} GiB`;
        });

        if (isQemu) {
          loadIsoListForNode().then((isos) => {
            const sel = stage.querySelector('#pveCfgIso');
            if (!sel || !document.body.contains(sel)) return;
            isos.forEach((iso) => {
              const opt = document.createElement('option');
              opt.value = iso.volid;
              opt.textContent = `[${iso.storage}] ${shortVolName(iso.volid)}${iso.size ? ` (${fmtBytes(iso.size)})` : ''}`;
              sel.appendChild(opt);
            });
          });
        }

        stage.querySelector('#pveGuestConfigForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!canCfg) return;
          const saveBtn = stage.querySelector('#btnPveCfgSave');
          const cores = Number(stage.querySelector('#pveCfgCores')?.value);
          const memory = Number(stage.querySelector('#pveCfgMem')?.value);
          const onboot = Boolean(stage.querySelector('#pveCfgOnboot')?.checked);
          const tags = String(stage.querySelector('#pveCfgTags')?.value || '').trim();
          const description = String(stage.querySelector('#pveCfgDesc')?.value || '').trim();

          const payload = {
            ...(Number.isFinite(cores) && cores >= 1 ? { cores } : {}),
            ...(Number.isFinite(memory) && memory >= 128 ? { memory } : {}),
            onboot,
            tags,
            description,
            ...(hostId ? { hostId } : {}),
          };

          if (isQemu) {
            const isoVal = stage.querySelector('#pveCfgIso')?.value || '__unchanged__';
            if (isoVal !== '__unchanged__') {
              payload.cdrom = isoVal;
              payload.cdromDevice = cdromDisk?.key || 'ide2';
            }
          }

          if (net0) {
            const vlanRaw = String(stage.querySelector('#pveCfgNetVlan')?.value || '').trim();
            payload.net0Disconnect = Boolean(stage.querySelector('#pveCfgNetDown')?.checked);
            payload.net0Tag = vlanRaw ? Number(vlanRaw) : '';
          }

          if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = `${ICONS.spinner}<span>保存中…</span>`;
          }
          try {
            const url = withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/config`,
              hostId
            );
            await apiPatch(url, payload);
            toast(`已更新 #${vm.vmid} (${vm.name}) 资源配置`, 'ok');
            await loadDetail(el);
            fetchOverview({ silent: true });
          } catch (err) {
            toast(err?.message || '保存配置失败', 'danger');
            if (saveBtn) {
              saveBtn.disabled = false;
              saveBtn.innerHTML = `${ICONS.check}<span>保存资源配置</span>`;
            }
          }
        });

        const runDiskResize = async (diskKey, sizeSpec) => {
          if (!canCfg) return;
          const clean = String(sizeSpec || '').trim().toUpperCase();
          if (!/^\+\d+[MGT]$/.test(clean)) {
            toast('扩容增量格式应为 +10G、+20G 或 +512M', 'warn');
            return;
          }
          const ok = await confirmAction({
            title: `确认扩容磁盘 ${diskKey} (${clean})？`,
            message: `将为 #${vm.vmid} (${vm.name}) 的 ${diskKey} 在线增加 ${clean} 容量。扩容后不可直接缩容，且客户机内文件系统可能需扩展分区。`,
            confirmLabel: `确认扩容 ${clean}`,
            danger: false,
          });
          if (!ok) return;
          try {
            const url = withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/resize`,
              hostId
            );
            await apiPost(url, { disk: diskKey, size: clean, ...(hostId ? { hostId } : {}) });
            toast(`磁盘 ${diskKey} 已成功扩容 ${clean}`, 'ok');
            await loadDetail(el);
            fetchOverview({ silent: true });
          } catch (err) {
            toast(err?.message || '磁盘扩容失败', 'danger');
          }
        };

        stage.querySelectorAll('[data-disk-quick-inc]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const inc = btn.getAttribute('data-disk-quick-inc') || '';
            const dk = btn.getAttribute('data-disk-key') || '';
            if (dk && inc) runDiskResize(dk, inc);
          });
        });

        stage.querySelectorAll('[data-disk-custom-btn]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const dk = btn.getAttribute('data-disk-custom-btn') || '';
            const inp = stage.querySelector(`[data-disk-custom-input="${CSS.escape(dk)}"]`);
            const raw = String(inp?.value || '').trim();
            const normalized = /^\d+$/.test(raw) ? `+${raw}G` : raw.startsWith('+') ? raw : `+${raw}`;
            if (dk && raw) runDiskResize(dk, normalized);
          });
        });
        return;
      }

      /* ---- Subtab 3: 快照管理 ---- */
      if (activeTab === 'snapshots') {
        const filteredSnaps = info.snapshots.filter((s) => s.name !== 'current');

        stage.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:18px;">
            <div class="tonal-panel">
              <div style="font-size:13.5px;font-weight:700;margin-bottom:12px;">新建快照</div>
              <form id="pveCreateSnapForm" style="display:flex;flex-direction:column;gap:12px;">
                <div class="field">
                  <label for="pveSnapName">
                    <span>快照名称</span>
                    <span class="hint">字母开头，仅含字母/数字/_/-</span>
                  </label>
                  <input id="pveSnapName" type="text" autocomplete="off" placeholder="例如：before_upgrade_2026" maxlength="40" ${!effectiveCaps.canSnapshot ? 'disabled' : ''} />
                  <div id="pveSnapNameHint" class="mesh-rename-rule-hint" style="display:none;"></div>
                </div>
                <div class="field">
                  <label for="pveSnapDesc"><span>备注说明（可选）</span></label>
                  <input id="pveSnapDesc" type="text" autocomplete="off" placeholder="记录此次变更背景" ${!effectiveCaps.canSnapshot ? 'disabled' : ''} />
                </div>
                ${
                  isQemu
                    ? `
                      <div class="field-inline" style="background:var(--bg-card);">
                        <div>
                          <div style="font-size:12.5px;font-weight:600;">同时保存内存状态 (VM State)</div>
                          <div class="muted" style="font-size:11.5px;">开启后可热回滚至当前运行瞬间（直通 PCI 设备建议关闭）</div>
                        </div>
                        <label class="switch">
                          <input type="checkbox" id="pveSnapVmstate" ${!effectiveCaps.canSnapshot ? 'disabled' : ''} />
                          <span class="switch-thumb"></span>
                        </label>
                      </div>
                    `
                    : ''
                }
                <div style="display:flex;justify-content:flex-end;gap:8px;align-items:center;">
                  ${!effectiveCaps.canSnapshot ? `<span class="muted" style="font-size:11.5px;margin-right:auto;">缺少 VM.Snapshot 权限</span>` : ''}
                  <button type="submit" class="btn btn-primary btn-sm" id="btnPveSnapSubmit" ${!effectiveCaps.canSnapshot ? 'disabled' : ''}>
                    ${ICONS.camera}<span>创建快照</span>
                  </button>
                </div>
              </form>
            </div>

            <div>
              <div class="mesh-inset-header" style="margin-bottom:8px;">
                <span class="mesh-inset-title">快照时间线 (${filteredSnaps.length})</span>
              </div>
              ${
                filteredSnaps.length
                  ? `
                    <div class="pve-snap-timeline">
                      ${filteredSnaps
                        .map(
                          (sn) => `
                            <div class="pve-snap-item">
                              <div class="pve-snap-dot"></div>
                              <div class="pve-snap-card">
                                <div class="pve-snap-head">
                                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0;">
                                    <span class="mono" style="font-weight:700;font-size:13px;color:var(--text-primary);">${esc(sn.name)}</span>
                                    ${sn.vmstate ? badgeHtml('含内存状态', 'indigo') : badgeHtml('仅磁盘', 'neutral')}
                                    ${sn.parent ? `<span class="muted mono" style="font-size:11px;">父级: ${esc(sn.parent)}</span>` : ''}
                                  </div>
                                  <span class="muted mono" style="font-size:11px;flex-shrink:0;">${esc(fmtEpoch(sn.snaptime))}</span>
                                </div>
                                ${sn.description ? `<div class="pve-snap-desc">${esc(sn.description)}</div>` : ''}
                                <div class="pve-snap-actions">
                                  <button type="button" class="btn btn-tonal btn-sm" data-snap-rollback="${esc(sn.name)}" ${!effectiveCaps.canSnapshot ? 'disabled title="需要 VM.Snapshot 权限"' : ''}>回滚到此快照</button>
                                  <button type="button" class="btn btn-danger btn-sm" data-snap-delete="${esc(sn.name)}" ${!effectiveCaps.canSnapshot ? 'disabled title="需要 VM.Snapshot 权限"' : ''}>删除</button>
                                </div>
                              </div>
                            </div>
                          `
                        )
                        .join('')}
                    </div>
                  `
                  : emptyStateHtml({
                      title: '暂无快照记录',
                      desc: '可在上方创建变更前快照以便随时快速回滚',
                    })
              }
            </div>
          </div>
        `;

        const nameInput = stage.querySelector('#pveSnapName');
        const nameHint = stage.querySelector('#pveSnapNameHint');
        const submitBtn = stage.querySelector('#btnPveSnapSubmit');

        const validateSnapName = () => {
          const val = (nameInput?.value || '').trim();
          if (!val) {
            if (nameHint) nameHint.style.display = 'none';
            if (submitBtn) submitBtn.disabled = true;
            return false;
          }
          const ok = SNAP_NAME_REGEX.test(val);
          if (nameHint) {
            nameHint.style.display = 'flex';
            nameHint.className = `mesh-rename-rule-hint ${ok ? 'is-valid' : 'is-invalid'}`;
            nameHint.textContent = ok
              ? '快照名称符合 PVE 规范 [a-zA-Z][a-zA-Z0-9_-]'
              : '必须以英文字母开头，且仅允许英文字母、数字、下划线 _ 和连字符 -';
          }
          if (submitBtn) submitBtn.disabled = !effectiveCaps.canSnapshot || !ok;
          return ok;
        };

        if (submitBtn) submitBtn.disabled = true;
        nameInput?.addEventListener('input', validateSnapName);

        stage.querySelector('#pveCreateSnapForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!effectiveCaps.canSnapshot || !validateSnapName()) return;
          const snapname = nameInput.value.trim();
          const description = (stage.querySelector('#pveSnapDesc')?.value || '').trim();
          const vmstate = Boolean(stage.querySelector('#pveSnapVmstate')?.checked);

          submitBtn.disabled = true;
          submitBtn.innerHTML = `${ICONS.spinner}<span>创建中…</span>`;
          try {
            const url = withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/snapshots`,
              hostId
            );
            const res = await apiPost(url, { snapname, description, vmstate, ...(hostId ? { hostId } : {}) });
            toast(`已提交快照「${snapname}」创建任务`, 'ok');
            if (res?.upid) showTaskBanner(el, { upid: res.upid, node: vm.node, type: 'qmsnapshot', label: `快照 ${snapname} 创建任务` });
            await loadDetail(el);
          } catch (err) {
            toast(err?.message || '创建快照失败', 'danger');
            submitBtn.disabled = false;
            submitBtn.innerHTML = `${ICONS.camera}<span>创建快照</span>`;
          }
        });

        stage.querySelectorAll('[data-snap-rollback]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const snapname = btn.getAttribute('data-snap-rollback') || '';
            if (!snapname || !effectiveCaps.canSnapshot) return;
            const body = { ...(hostId ? { hostId } : {}) };

            if (vm.protected) {
              const check = await openProtectedLockModal({
                vm,
                actionLabel: `回滚快照 ${snapname}`,
                actionDesc: '回滚快照将覆盖当前虚拟机磁盘与运行状态。',
              });
              if (!check?.confirmed) return;
              body.forceProtected = true;
              body.confirmVmName = check.confirmVmName;
            } else {
              const ok = await confirmAction({
                title: `确认回滚至快照「${snapname}」？`,
                message: `节点 #${vm.vmid} (${vm.name}) 当前未保存的数据将被该快照状态覆盖。`,
                confirmLabel: '确认回滚',
                danger: true,
              });
              if (!ok) return;
            }

            try {
              const url = withHostQuery(
                `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/snapshots/${encodeURIComponent(snapname)}/rollback`,
                hostId
              );
              const res = await apiPost(url, body);
              toast(`已下发回滚至快照「${snapname}」任务`, 'ok');
              if (res?.upid) showTaskBanner(el, { upid: res.upid, node: vm.node, type: 'qmrollback', label: `回滚快照 ${snapname}` });
              await loadDetail(el);
              fetchOverview({ silent: true });
            } catch (err) {
              toast(err?.message || '快照回滚失败', 'danger');
            }
          });
        });

        stage.querySelectorAll('[data-snap-delete]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const snapname = btn.getAttribute('data-snap-delete') || '';
            if (!snapname || !effectiveCaps.canSnapshot) return;
            const ok = await confirmAction({
              title: `删除快照「${snapname}」？`,
              message: '快照删除后无法恢复，但不会影响虚拟机当前运行状态。',
              confirmLabel: '确认删除',
              danger: true,
            });
            if (!ok) return;

            try {
              const url = withHostQuery(
                `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/snapshots/${encodeURIComponent(snapname)}`,
                hostId
              );
              await apiDelete(url);
              toast(`快照「${snapname}」已删除`, 'ok');
              await loadDetail(el);
            } catch (err) {
              toast(err?.message || '删除快照失败', 'danger');
            }
          });
        });
        return;
      }

      /* ---- Subtab 4: 备份与克隆 ---- */
      const backupStorages = getOnlineStoragesByContent('backup').filter((s) => !s.node || s.node === vm.node);
      const diskStorages = getOnlineStoragesByContent(isQemu ? 'images' : 'rootdir').filter((s) => !s.node || s.node === vm.node);
      const currentlyRunning = String(info.guest?.status || vm.status || '').toLowerCase() === 'running';

      stage.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:18px;">
          <!-- 1. Immediate Backup -->
          <form id="pveDrawerBackupForm" class="tonal-panel" style="display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:14px;font-weight:700;">一键立即备份本机</span>
            </div>
            <div class="form-grid">
              <div class="field field-full">
                <label for="pveBakStorage"><span>目标备份存储</span></label>
                <select id="pveBakStorage" ${!backupStorages.length ? 'disabled' : ''}>
                  ${
                    backupStorages.length
                      ? backupStorages
                          .map((s) => `<option value="${esc(s.storage)}">${esc(s.storage)} (${esc(storageTypeLabel(s.type))} · 可用 ${esc(fmtBytes(s.avail))})</option>`)
                          .join('')
                      : '<option value="">无可用的在线备份存储池</option>'
                  }
                </select>
              </div>
              <div class="field">
                <label for="pveBakMode"><span>备份模式</span></label>
                <select id="pveBakMode">
                  <option value="snapshot" selected>Snapshot（在线快照，推荐）</option>
                  <option value="suspend">Suspend（短暂停机）</option>
                  <option value="stop">Stop（停机冷备，最稳妥）</option>
                </select>
              </div>
              <div class="field">
                <label for="pveBakCompress"><span>压缩算法</span></label>
                <select id="pveBakCompress">
                  <option value="zstd" selected>ZSTD（极速高压缩，推荐）</option>
                  <option value="gzip">GZIP（通用）</option>
                  <option value="lzo">LZO（低 CPU 占用）</option>
                </select>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end;">
              <button type="submit" class="btn btn-primary btn-sm" id="btnPveDrawerBakNow" ${!backupStorages.length ? 'disabled' : ''}>
                ${ICONS.archive}<span>立即开始备份</span>
              </button>
            </div>
          </form>

          <!-- 2. Existing Backups for this VM -->
          <div class="mesh-inset-group">
            <div class="mesh-inset-header" style="margin-bottom:8px;">
              <span class="mesh-inset-title">本机已有备份</span>
            </div>
            <div id="pveDrawerVmBackups" class="mesh-inset-card">
              <div class="mesh-inset-row"><span class="muted">正在扫描在线备份存储…</span></div>
            </div>
          </div>

          <!-- 3. Clone VM/LXC -->
          <form id="pveDrawerCloneForm" class="tonal-panel" style="display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:14px;font-weight:700;">一键克隆新机器</span>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="pveCloneName"><span>新机器名称 *</span></label>
                <input id="pveCloneName" type="text" required value="${esc(`${vm.name || `vm-${vm.vmid}`}-clone`)}" placeholder="例如：ubuntu-lab-2" />
              </div>
              <div class="field">
                <label for="pveCloneNewid"><span>目标 VMID（可选）</span></label>
                <input id="pveCloneNewid" type="number" min="100" max="999999999" placeholder="自动分配" />
              </div>
              <div class="field">
                <label for="pveCloneStorage"><span>目标存储（可选）</span></label>
                <select id="pveCloneStorage">
                  <option value="">跟随源存储</option>
                  ${diskStorages.map((s) => `<option value="${esc(s.storage)}">${esc(s.storage)} (${esc(fmtBytes(s.avail))} 可用)</option>`).join('')}
                </select>
              </div>
              <div class="field" style="justify-content:flex-end;">
                <div class="field-inline" style="background:var(--bg-card);height:38px;padding:0 12px;">
                  <span style="font-size:12px;font-weight:600;">完整克隆 (Full Clone)</span>
                  <label class="switch">
                    <input type="checkbox" id="pveCloneFull" checked />
                    <span class="switch-thumb"></span>
                  </label>
                </div>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end;">
              <button type="submit" class="btn btn-accent-outline btn-sm" id="btnPveDrawerClone">
                ${ICONS.clone}<span>开始克隆</span>
              </button>
            </div>
          </form>

          <!-- 4. Danger Zone: Destroy -->
          <div class="pve-danger-zone">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;">
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:7px;font-weight:700;color:var(--danger-text);font-size:13.5px;">
                  ${ICONS.shieldAlert}
                  <span>高危区 · 永久销毁机器</span>
                </div>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;line-height:1.55;">
                  销毁将永久移除 <span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(vm.vmid)}</span> (${esc(vm.name)}) 的全部虚拟磁盘与配置，操作不可逆。
                  ${currentlyRunning ? '当前处于运行状态，<strong>请先关机后再销毁</strong>。' : ''}
                </div>
              </div>
              <button
                type="button"
                class="btn btn-danger btn-sm"
                id="btnPveDrawerDestroy"
                ${currentlyRunning ? 'disabled title="请先关机后再销毁"' : ''}
              >
                ${ICONS.trash}<span>${currentlyRunning ? '请先关机后再销毁' : '销毁机器'}</span>
              </button>
            </div>
          </div>
        </div>
      `;

      // Bind Immediate Backup
      stage.querySelector('#pveDrawerBackupForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const storage = stage.querySelector('#pveBakStorage')?.value || '';
        const mode = stage.querySelector('#pveBakMode')?.value || 'snapshot';
        const compress = stage.querySelector('#pveBakCompress')?.value || 'zstd';
        if (!storage) {
          toast('请先选择目标备份存储', 'warn');
          return;
        }
        const btn = stage.querySelector('#btnPveDrawerBakNow');
        if (btn) {
          btn.disabled = true;
          btn.innerHTML = `${ICONS.spinner}<span>提交中…</span>`;
        }
        try {
          const url = withHostQuery(`/api/pve/nodes/${encodeURIComponent(vm.node)}/backup`, hostId);
          const res = await apiPost(url, {
            vmid: Number(vm.vmid),
            storage,
            mode,
            compress,
            ...(hostId ? { hostId } : {}),
          });
          toast(`已提交 #${vm.vmid} 备份任务至 ${storage}`, 'ok');
          if (res?.upid) {
            showTaskBanner(el, { upid: res.upid, node: vm.node, type: 'vzdump', label: `正在备份 #${vm.vmid} 至 ${storage}` });
          }
          vmBackups = null;
          state.globalBackupsLoadedForHost = null;
        } catch (err) {
          toast(err?.message || '触发备份失败', 'danger');
        } finally {
          if (btn && document.body.contains(btn)) {
            btn.disabled = false;
            btn.innerHTML = `${ICONS.archive}<span>立即开始备份</span>`;
          }
        }
      });

      // Load existing backups for this VM
      loadBackupsForVm().then((baks) => {
        const bakBox = stage.querySelector('#pveDrawerVmBackups');
        if (!bakBox || !document.body.contains(bakBox)) return;
        if (!baks.length) {
          bakBox.innerHTML = `<div class="mesh-inset-row"><span class="muted">暂未在在线存储中发现 <span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(vm.vmid)}</span> 的历史备份包</span></div>`;
          return;
        }
        bakBox.innerHTML = baks
          .map(
            (b, idx) => `
              <div class="pve-drawer-bak-row">
                <div style="min-width:0;flex:1;">
                  <div class="mono truncate" style="font-size:12px;font-weight:600;" title="${esc(b.volid)}">${esc(shortVolName(b.volid))}</div>
                  <div class="muted mono" style="font-size:11px;margin-top:2px;">
                    ${esc(b.storage)} · ${esc(fmtBytes(b.size))} · ${esc(fmtEpoch(b.ctime))}
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                  <button type="button" class="btn btn-accent-outline btn-sm" data-drawer-bak-restore="${idx}">还原</button>
                  <button type="button" class="btn btn-danger btn-sm" data-drawer-bak-del="${idx}">删除</button>
                </div>
              </div>
            `
          )
          .join('');

        bakBox.querySelectorAll('[data-drawer-bak-restore]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const item = baks[Number(btn.getAttribute('data-drawer-bak-restore'))];
            if (item) openRestoreBackupModal(item);
          });
        });
        bakBox.querySelectorAll('[data-drawer-bak-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const item = baks[Number(btn.getAttribute('data-drawer-bak-del'))];
            if (!item) return;
            const ok = await confirmAction({
              title: '删除此备份归档？',
              message: `确定永久删除 ${shortVolName(item.volid)}（${fmtBytes(item.size)}）吗？此操作不可恢复。`,
              confirmLabel: '确认删除',
              danger: true,
            });
            if (!ok) return;
            try {
              const delUrl = withHostQuery(
                `/api/pve/nodes/${encodeURIComponent(item.node || vm.node)}/storage/${encodeURIComponent(item.storage)}/content/${encodeURIComponent(item.volid)}`,
                hostId
              );
              await apiDelete(delUrl);
              toast('备份归档已删除', 'ok');
              vmBackups = null;
              state.globalBackupsLoadedForHost = null;
              renderDrawerStage(el);
            } catch (err) {
              toast(err?.message || '删除备份失败', 'danger');
            }
          });
        });
      });

      // Bind Clone
      stage.querySelector('#pveDrawerCloneForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = String(stage.querySelector('#pveCloneName')?.value || '').trim();
        const newidRaw = String(stage.querySelector('#pveCloneNewid')?.value || '').trim();
        const storage = String(stage.querySelector('#pveCloneStorage')?.value || '').trim();
        const full = Boolean(stage.querySelector('#pveCloneFull')?.checked);
        if (!name) {
          toast('请输入新机器名称', 'warn');
          return;
        }
        const btn = stage.querySelector('#btnPveDrawerClone');
        if (btn) {
          btn.disabled = true;
          btn.innerHTML = `${ICONS.spinner}<span>克隆中…</span>`;
        }
        try {
          const url = withHostQuery(
            `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}/clone`,
            hostId
          );
          const payload = {
            name,
            full,
            ...(newidRaw ? { newid: Number(newidRaw) } : {}),
            ...(storage ? { storage } : {}),
            ...(hostId ? { hostId } : {}),
          };
          const res = await apiPost(url, payload);
          toast(`已提交克隆任务：${name}`, 'ok');
          if (res?.upid) {
            showTaskBanner(el, { upid: res.upid, node: vm.node, type: isQemu ? 'qmclone' : 'vzclone', label: `正在克隆为 ${name}` });
          }
          setTimeout(() => {
            if (!destroyed) fetchOverview({ silent: true });
          }, 1400);
        } catch (err) {
          toast(err?.message || '克隆失败', 'danger');
        } finally {
          if (btn && document.body.contains(btn)) {
            btn.disabled = false;
            btn.innerHTML = `${ICONS.clone}<span>开始克隆</span>`;
          }
        }
      });

      // Bind Destroy
      stage.querySelector('#btnPveDrawerDestroy')?.addEventListener('click', async () => {
        if (currentlyRunning) return;
        const check = await openProtectedLockModal({
          vm,
          actionLabel: '永久销毁机器',
          heading: '危险操作 · 永久销毁确认',
          bannerTitle: vm.protected ? '核心保护节点销毁拦截' : '不可逆销毁警告',
          actionDesc: `即将永久删除 #${vm.vmid} (${vm.name}) 及其所有虚拟磁盘与关联配置，删除后无法恢复！`,
        });
        if (!check?.confirmed) return;

        try {
          const url = withHostQuery(
            `/api/pve/nodes/${encodeURIComponent(vm.node)}/${encodeURIComponent(vm.type)}/${encodeURIComponent(vm.vmid)}`,
            hostId
          );
          await apiDelete(url, {
            confirmVmName: check.confirmVmName,
            forceProtected: true,
            purge: true,
            ...(hostId ? { hostId } : {}),
          });
          toast(`已销毁 #${vm.vmid} (${vm.name})`, 'ok');
          closeDrawer(false);
          fetchOverview({ silent: true });
        } catch (err) {
          toast(err?.message || '销毁失败', 'danger');
        }
      });
    }

    await loadDetail(bodyEl);
  }

  /* ==========================================================================
   * 8. Tab 2 — Storage Pools, External NAS Mounting & Content Browser
   * ========================================================================== */
  async function ensureStorageTabLoaded(forceReload = false) {
    renderStoragePane();
    const curHost = state.activeHostId || 'default';
    if (forceReload || state.storageConfigsLoadedForHost !== curHost) {
      state.storageConfigsLoadedForHost = curHost;
      try {
        const res = await apiGet(withHostQuery('/api/pve/storages/config', state.activeHostId));
        state.storageConfigs = normalizeArrayResponse(res, 'storages', 'configs', 'items', 'data');
      } catch {
        state.storageConfigs = [];
      }
      if (!destroyed && state.mainTab === 'storage') {
        renderStoragePane();
      }
    }

    // Default-select first online storage that has iso/backup/vztmpl
    const storages = Array.isArray(state.data?.storages) ? state.data.storages : [];
    if (!state.selectedStorage || !storages.some((s) => s.storage === state.selectedStorage)) {
      const preferred =
        storages.find((s) => {
          const c = parseContentList(s.content);
          return s.active !== false && s.online !== false && (c.includes('iso') || c.includes('backup') || c.includes('vztmpl'));
        }) || storages.find((s) => s.active !== false && s.online !== false);
      if (preferred) {
        state.selectedStorage = preferred.storage;
        await loadStorageContent(preferred.storage, preferred.node || getPrimaryNodeName());
      }
    } else if (!state.storageContentItems.length && !state.storageContentLoading) {
      const cur = storages.find((s) => s.storage === state.selectedStorage);
      if (cur && cur.active !== false && cur.online !== false) {
        await loadStorageContent(cur.storage, cur.node || getPrimaryNodeName());
      }
    }
  }

  async function loadStorageContent(storageName, nodeName = '') {
    const targetNode = String(nodeName || getPrimaryNodeName()).trim();
    if (!storageName || !targetNode) return;
    state.selectedStorage = storageName;
    state.storageContentLoading = true;
    state.storageContentError = '';
    if (state.mainTab === 'storage') renderStorageContentPanel();

    try {
      const url = withHostQuery(
        `/api/pve/nodes/${encodeURIComponent(targetNode)}/storage/${encodeURIComponent(storageName)}/content`,
        state.activeHostId
      );
      const res = await apiGet(url);
      state.storageContentItems = normalizeArrayResponse(res, 'items', 'content', 'files', 'data').sort(
        (a, b) => Number(b.ctime || 0) - Number(a.ctime || 0)
      );
    } catch (err) {
      state.storageContentItems = [];
      state.storageContentError = err?.message || '读取存储内容失败';
    } finally {
      state.storageContentLoading = false;
      if (!destroyed && state.mainTab === 'storage') {
        renderStorageContentPanel();
      }
    }
  }

  function getMergedStorages() {
    const liveList = Array.isArray(state.data?.storages) ? state.data.storages : [];
    const cfgMap = new Map(state.storageConfigs.map((c) => [String(c.storage || c.id || ''), c]));
    return liveList.map((st) => {
      const cfg = cfgMap.get(String(st.storage || '')) || {};
      const type = String(st.type || cfg.type || 'dir');
      let locationHint = '';
      if (type === 'cifs') locationHint = [cfg.server ? `//${cfg.server}` : '', cfg.share].filter(Boolean).join('/');
      else if (type === 'nfs') locationHint = [cfg.server, cfg.export].filter(Boolean).join(':');
      else if (type === 'pbs') locationHint = [cfg.server, cfg.datastore].filter(Boolean).join(' / ');
      else if (cfg.path) locationHint = String(cfg.path);
      else if (cfg.thinpool) locationHint = `${cfg.vgname || 'pve'}/${cfg.thinpool}`;

      return {
        ...cfg,
        ...st,
        type,
        locationHint,
        isBuiltin: Boolean(cfg.builtin) || BUILTIN_STORAGES.has(String(st.storage || '')),
        contentList: parseContentList(st.content || cfg.content),
      };
    });
  }

  function renderStoragePane() {
    const pane = containerEl.querySelector('#pve-storage-pane');
    if (!pane) return;

    const storages = getMergedStorages();

    pane.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:18px;">
        <section>
          <div class="section-head">
            <div class="section-head-left">
              <div class="section-title">
                <span>存储池与外置盘</span>
                <span class="badge badge-teal mono">${storages.length} 个存储池</span>
              </div>
            </div>
            <div class="section-actions">
              <button type="button" class="btn btn-primary btn-sm" id="btnPveAddStorage">
                ${ICONS.plus}<span>添加外置存储</span>
              </button>
              <button type="button" class="btn btn-tonal btn-sm" id="btnPveRefreshStorage">
                ${ICONS.refresh}<span>刷新存储</span>
              </button>
            </div>
          </div>

          ${
            storages.length
              ? `
                <div class="bento-grid-3">
                  ${storages
                    .map((st) => {
                      const active = st.active !== false && st.online !== false;
                      const usedPct = Math.max(0, Math.min(100, Number(st.usedPct) || (st.total ? (st.used / st.total) * 100 : 0)));
                      const barCls = !active ? 'danger' : usedPct >= 90 ? 'danger' : usedPct >= 75 ? 'warn' : '';
                      const isSelected = st.storage === state.selectedStorage;

                      return `
                        <article class="bento-card pve-storage-card ${active ? '' : 'is-offline'} ${isSelected ? 'is-selected' : ''}">
                          <div class="pve-storage-top">
                            <div style="min-width:0;flex:1;">
                              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                                <span style="font-size:15px;font-weight:700;color:var(--text-primary);">${esc(st.storage)}</span>
                                <span class="badge badge-indigo mono">${esc(storageTypeLabel(st.type))}</span>
                                ${!active ? badgeHtml('离线', 'danger') : badgeHtml('在线', 'ok')}
                              </div>
                              <div class="muted mono truncate" style="font-size:11.5px;margin-top:4px;" title="${esc(st.locationHint || st.node || '')}">
                                ${esc(st.locationHint || `宿主机 ${st.node || '—'}`)}
                              </div>
                            </div>
                          </div>

                          <div class="tonal-panel" style="padding:11px 13px;">
                            <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:6px;">
                              <span class="mono" style="font-weight:600;">${active ? `${esc(fmtBytes(st.used))} / ${esc(fmtBytes(st.total))}` : '不可达 / 未挂载'}</span>
                              <span class="mono muted">${active ? `${Math.round(usedPct)}%` : 'OFF'}</span>
                            </div>
                            <div class="progress-bar">
                              <div class="progress-fill ${barCls}" style="width:${active ? Math.round(usedPct) : 0}%;"></div>
                            </div>
                            <div style="display:flex;justify-content:space-between;font-size:11px;margin-top:6px;">
                              <span class="muted">剩余可用</span>
                              <span class="mono">${active ? esc(fmtBytes(st.avail)) : '—'}</span>
                            </div>
                          </div>

                          ${
                            st.contentList.length
                              ? `<div class="chip-row">${st.contentList.map((tag) => `<span class="badge badge-neutral" style="padding:2px 8px;font-size:10.5px;">${esc(contentTypeLabel(tag))}</span>`).join('')}</div>`
                              : ''
                          }

                          <div class="pve-storage-actions">
                            <button type="button" class="btn ${isSelected ? 'btn-primary' : 'btn-accent-outline'} btn-sm" data-st-browse="${esc(st.storage)}" data-st-node="${esc(st.node || '')}" ${!active ? 'disabled' : ''}>
                              ${ICONS.folder}<span>${isSelected ? '当前浏览' : '浏览内容'}</span>
                            </button>
                            <button type="button" class="btn btn-tonal btn-sm" data-st-edit="${esc(st.storage)}">编辑</button>
                            ${
                              !st.isBuiltin
                                ? `<button type="button" class="btn btn-danger btn-sm" data-st-remove="${esc(st.storage)}">移除</button>`
                                : ''
                            }
                          </div>
                        </article>
                      `;
                    })
                    .join('')}
                </div>
              `
              : `<section class="bento-card">${emptyStateHtml({ title: '暂无存储池信息', desc: '请确认 API Token 具备 Datastore.Audit 权限，或点击右上角添加外置存储' })}</section>`
          }
        </section>

        <section id="pve-storage-browser-host"></section>
      </div>
    `;

    pane.querySelector('#btnPveAddStorage')?.addEventListener('click', () => openAddStorageDrawer());
    pane.querySelector('#btnPveRefreshStorage')?.addEventListener('click', async () => {
      state.storageConfigsLoadedForHost = null;
      await fetchOverview({ silent: true });
      await ensureStorageTabLoaded(true);
      toast('存储池列表已刷新', 'ok');
    });

    pane.querySelectorAll('[data-st-browse]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-st-browse') || '';
        const node = btn.getAttribute('data-st-node') || getPrimaryNodeName();
        if (!name) return;
        state.selectedStorage = name;
        renderStoragePane();
        loadStorageContent(name, node);
        pane.querySelector('#pve-storage-browser-host')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });

    pane.querySelectorAll('[data-st-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-st-edit') || '';
        const st = storages.find((x) => x.storage === name);
        if (st) openEditStorageDrawer(st);
      });
    });

    pane.querySelectorAll('[data-st-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.getAttribute('data-st-remove') || '';
        if (!name) return;
        const ok = await confirmAction({
          title: `移除外置存储「${name}」？`,
          message: '此操作仅解除 PVE 的存储挂载配置，不会删除您 NAS / 外置硬盘上的任何底层数据。确定继续吗？',
          confirmLabel: '确认解除挂载',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiDelete(withHostQuery(`/api/pve/storages/${encodeURIComponent(name)}`, state.activeHostId));
          toast(`已解除存储「${name}」挂载配置`, 'ok');
          if (state.selectedStorage === name) {
            state.selectedStorage = '';
            state.storageContentItems = [];
          }
          state.storageConfigsLoadedForHost = null;
          await fetchOverview({ silent: true });
          await ensureStorageTabLoaded(true);
        } catch (err) {
          toast(err?.message || '移除存储失败', 'danger');
        }
      });
    });

    renderStorageContentPanel();
  }

  function renderStorageContentPanel() {
    const host = containerEl.querySelector('#pve-storage-browser-host');
    if (!host) return;

    const storages = getMergedStorages();
    const curSt = storages.find((s) => s.storage === state.selectedStorage) || null;
    if (!curSt) {
      host.innerHTML = '';
      return;
    }

    const canDownloadIso = curSt.contentList.includes('iso') || curSt.contentList.includes('vztmpl');
    const items = Array.isArray(state.storageContentItems) ? state.storageContentItems : [];
    const filtered = items.filter((it) => {
      const c = String(it.content || '').toLowerCase();
      if (state.storageContentFilter === 'all') return true;
      if (state.storageContentFilter === 'images') return c === 'images' || c === 'rootdir';
      return c === state.storageContentFilter;
    });

    const cnt = {
      all: items.length,
      iso: items.filter((i) => String(i.content).toLowerCase() === 'iso').length,
      backup: items.filter((i) => String(i.content).toLowerCase() === 'backup').length,
      vztmpl: items.filter((i) => String(i.content).toLowerCase() === 'vztmpl').length,
      images: items.filter((i) => ['images', 'rootdir'].includes(String(i.content).toLowerCase())).length,
    };

    host.innerHTML = `
      <section class="bento-card" id="pve-storage-content-card" style="padding:0;overflow:hidden;">
        <div class="toolbar">
          <div class="toolbar-group" style="flex:1;min-width:220px;">
            <span style="font-weight:700;font-size:14px;">存储内容浏览 · <span class="mono text-accent">${esc(curSt.storage)}</span></span>
            <div class="filter-pills">
              ${[
                ['all', '全部'],
                ['iso', 'ISO 镜像'],
                ['backup', '备份包'],
                ['vztmpl', 'CT 模板'],
                ['images', '虚拟磁盘'],
              ]
                .map(
                  ([k, lbl]) =>
                    `<button type="button" class="pill ${state.storageContentFilter === k ? 'active' : ''}" data-st-content-filter="${k}">${esc(lbl)} <span class="count">${cnt[k]}</span></button>`
                )
                .join('')}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${
              canDownloadIso
                ? `<button type="button" class="btn btn-primary btn-sm" id="btnPveDownloadIso">${ICONS.download}<span>从 URL 拉取 ISO</span></button>`
                : ''
            }
            <button type="button" class="btn btn-tonal btn-sm" id="btnPveReloadStContent">${ICONS.refresh}<span>刷新目录</span></button>
          </div>
        </div>

        ${
          state.storageContentLoading
            ? `<div style="padding:28px;text-align:center;" class="muted">正在扫描 ${esc(curSt.storage)} 内容列表…</div>`
            : state.storageContentError
              ? emptyStateHtml({ title: '无法读取存储内容', desc: state.storageContentError })
              : filtered.length
                ? `
                  <div class="table-wrap">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>文件 / 卷标识</th>
                          <th>类型</th>
                          <th>大小</th>
                          <th>创建时间</th>
                          <th style="text-align:right;">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${filtered
                          .map((it, idx) => {
                            const cType = String(it.content || '').toLowerCase();
                            const canDelete = ['iso', 'vztmpl', 'backup'].includes(cType);
                            const tone =
                              cType === 'iso'
                                ? 'accent'
                                : cType === 'backup'
                                  ? 'teal'
                                  : cType === 'vztmpl'
                                    ? 'indigo'
                                    : 'neutral';
                            return `
                              <tr data-row-id="${esc(it.volid || `vol-${idx}`)}">
                                <td>
                                  <div class="mono" style="font-size:12.5px;font-weight:600;color:var(--text-primary);word-break:break-all;">${esc(shortVolName(it.volid))}</div>
                                  <div class="muted mono" style="font-size:10.5px;margin-top:2px;word-break:break-all;">${esc(it.volid)}</div>
                                </td>
                                <td>${badgeHtml(contentTypeLabel(cType), tone)}</td>
                                <td class="mono" style="font-size:12px;">${esc(fmtBytes(it.size))}</td>
                                <td class="mono muted" style="font-size:12px;">${esc(fmtEpoch(it.ctime))}</td>
                                <td style="text-align:right;">
                                  <div class="table-actions">
                                    ${cType==='iso'?`<button type="button" class="btn btn-tonal btn-sm" data-st-iso-rename="${idx}">重命名</button>`:''}
                                    ${
                                      cType === 'backup'
                                        ? `<button type="button" class="btn btn-accent-outline btn-sm" data-st-vol-restore="${idx}">还原</button>`
                                        : ''
                                    }
                                    ${
                                      canDelete
                                        ? `<button type="button" class="btn btn-danger btn-sm" data-st-vol-del="${idx}">删除</button>`
                                        : `<span class="muted" style="font-size:11px;">关联磁盘</span>`
                                    }
                                  </div>
                                </td>
                              </tr>
                            `;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                `
                : emptyStateHtml({
                    title: '当前分类下暂无文件',
                    desc: canDownloadIso ? '可点击右上角「从 URL 拉取 ISO」直接下载系统安装镜像' : '该存储池暂未发现匹配类型的文件',
                  })
        }
      </section>
    `;

    const contentCard = host.querySelector('#pve-storage-content-card') || host;
    paginateElements(contentCard, 'tbody > tr', 'storage-' + curSt.storage + '-' + state.storageContentFilter, pageMemory, '存储文件分页');
    host.querySelectorAll('[data-st-content-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.storageContentFilter = btn.getAttribute('data-st-content-filter') || 'all';
        renderStorageContentPanel();
      });
    });

    host.querySelector('#btnPveReloadStContent')?.addEventListener('click', () => {
      loadStorageContent(curSt.storage, curSt.node || getPrimaryNodeName());
    });

    host.querySelector('#btnPveDownloadIso')?.addEventListener('click', () => {
      openDownloadIsoModal(curSt);
    });

    host.querySelectorAll('[data-st-iso-rename]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = filtered[Number(btn.dataset.stIsoRename)];
        if (!item) return;
        const originalName = shortVolName(item.volid);
        openModal({
          title: '重命名 ISO 镜像',
          subtitle: `当前文件：${originalName} · 存储池 ${curSt.storage}`,
          width: 480,
          contentHtml: `
            <form id="isoRenameForm" novalidate style="display:flex;flex-direction:column;gap:14px;">
              <div class="field">
                <label for="isoRenameInput">
                  <span>新文件名（须保留 .iso 后缀）</span>
                  <span class="hint mono">最长 180 字符</span>
                </label>
                <input
                  id="isoRenameInput"
                  class="iso-rename-input mono"
                  name="filename"
                  type="text"
                  aria-label="ISO 新文件名"
                  value="${esc(originalName)}"
                  required
                  maxlength="180"
                  autocomplete="off"
                  spellcheck="false"
                />
                <div id="isoRenameRuleHint" class="mesh-rename-rule-hint" style="display:none;" aria-live="polite"></div>
              </div>
              <p class="muted" style="font-size:12px;line-height:1.55;margin:0;">
                已挂载或被快照引用的 ISO 镜像不能改名；目标文件名若已存在不会覆盖。仅支持英文字母、数字及 <span class="mono">._() +-</span>。
              </p>
              <div role="alert" id="isoRenameError" class="text-danger" style="font-size:12.5px;min-height:18px;"></div>
              <div style="display:flex;justify-content:flex-end;gap:10px;">
                <button type="button" class="btn btn-tonal" id="btnIsoRenameCancel">取消</button>
                <button type="submit" class="btn btn-primary" id="btnIsoRenameSubmit" disabled>保存名称</button>
              </div>
            </form>
          `,
          onMount: (el) => {
            const form = el.querySelector('#isoRenameForm');
            const input = el.querySelector('#isoRenameInput');
            const hintEl = el.querySelector('#isoRenameRuleHint');
            const errEl = el.querySelector('#isoRenameError');
            const submitBtn = el.querySelector('#btnIsoRenameSubmit');
            const cancelBtn = el.querySelector('#btnIsoRenameCancel');

            const validateIsoName = () => {
              const val = String(input?.value || '').trim();
              if (errEl) errEl.textContent = '';

              if (!val) {
                if (hintEl) {
                  hintEl.style.display = 'flex';
                  hintEl.className = 'mesh-rename-rule-hint is-invalid';
                  hintEl.textContent = '文件名不能为空，请输入以 .iso 结尾的新文件名。';
                }
                if (submitBtn) submitBtn.disabled = true;
                return false;
              }
              if (val.includes('..') || val.includes('/') || val.includes('\\')) {
                if (hintEl) {
                  hintEl.style.display = 'flex';
                  hintEl.className = 'mesh-rename-rule-hint is-invalid';
                  hintEl.textContent = '文件名不允许包含路径分隔符（/、\\）或连续点（..）。';
                }
                if (submitBtn) submitBtn.disabled = true;
                return false;
              }
              if (!/\.iso$/i.test(val)) {
                if (hintEl) {
                  hintEl.style.display = 'flex';
                  hintEl.className = 'mesh-rename-rule-hint is-invalid';
                  hintEl.textContent = '文件名必须保留 .iso 后缀（例如 ubuntu-24.04.iso）。';
                }
                if (submitBtn) submitBtn.disabled = true;
                return false;
              }
              if (!ISO_FILENAME_REGEX.test(val)) {
                if (hintEl) {
                  hintEl.style.display = 'flex';
                  hintEl.className = 'mesh-rename-rule-hint is-invalid';
                  hintEl.textContent = '需以英文字母或数字开头，仅允许英文字母、数字、._() +- 且不超过 180 字符。';
                }
                if (submitBtn) submitBtn.disabled = true;
                return false;
              }
              if (val === originalName) {
                if (hintEl) {
                  hintEl.style.display = 'flex';
                  hintEl.className = 'mesh-rename-rule-hint';
                  hintEl.textContent = '新文件名与当前文件名一致，请修改后再保存。';
                }
                if (submitBtn) submitBtn.disabled = true;
                return false;
              }
              if (hintEl) {
                hintEl.style.display = 'flex';
                hintEl.className = 'mesh-rename-rule-hint is-valid';
                hintEl.textContent = `文件名校验通过，将重命名为 ${val}`;
              }
              if (submitBtn) submitBtn.disabled = false;
              return true;
            };

            input?.addEventListener('input', validateIsoName);
            cancelBtn?.addEventListener('click', () => closeModal(false));

            // Focus and select basename before .iso for effortless renaming
            setTimeout(() => {
              if (!input) return;
              input.focus();
              const dotIdx = input.value.toLowerCase().lastIndexOf('.iso');
              if (dotIdx > 0) input.setSelectionRange(0, dotIdx);
              else input.select();
            }, 50);

            form?.addEventListener('submit', async (e) => {
              e.preventDefault();
              if (!validateIsoName()) {
                input?.focus();
                return;
              }
              const filename = input.value.trim();
              submitBtn.disabled = true;
              if (cancelBtn) cancelBtn.disabled = true;
              input.disabled = true;
              submitBtn.innerHTML = `${ICONS.spinner}<span>保存中…</span>`;
              if (errEl) errEl.textContent = '';
              try {
                await apiPost(
                  `/api/pve/nodes/${encodeURIComponent(curSt.node || getPrimaryNodeName())}/storage/${encodeURIComponent(curSt.storage)}/rename-iso`,
                  { hostId: state.activeHostId, volid: item.volid, filename }
                );
                closeModal(false);
                toast(`ISO 已重命名为 ${filename}`, 'ok');
                await loadStorageContent(curSt.storage, curSt.node || getPrimaryNodeName());
              } catch (err) {
                if (errEl) errEl.textContent = err?.message || 'ISO 重命名失败';
                input.disabled = false;
                if (cancelBtn) cancelBtn.disabled = false;
                submitBtn.innerHTML = '保存名称';
                validateIsoName();
              }
            });
          },
        });
      });
    });

    host.querySelectorAll('[data-st-vol-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = filtered[Number(btn.getAttribute('data-st-vol-restore'))];
        if (item) {
          openRestoreBackupModal({
            ...item,
            storage: curSt.storage,
            node: curSt.node || getPrimaryNodeName(),
          });
        }
      });
    });

    host.querySelectorAll('[data-st-vol-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const item = filtered[Number(btn.getAttribute('data-st-vol-del'))];
        if (!item) return;
        const ok = await confirmAction({
          title: `删除文件「${shortVolName(item.volid)}」？`,
          message: `将从存储池 ${curSt.storage} 永久删除该文件（${fmtBytes(item.size)}），操作不可恢复。`,
          confirmLabel: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          const url = withHostQuery(
            `/api/pve/nodes/${encodeURIComponent(curSt.node || getPrimaryNodeName())}/storage/${encodeURIComponent(curSt.storage)}/content/${encodeURIComponent(item.volid)}`,
            state.activeHostId
          );
          await apiDelete(url);
          toast(`已删除 ${shortVolName(item.volid)}`, 'ok');
          state.globalBackupsLoadedForHost = null;
          await loadStorageContent(curSt.storage, curSt.node || getPrimaryNodeName());
        } catch (err) {
          toast(err?.message || '删除文件失败', 'danger');
        }
      });
    });
  }

  function openAddStorageDrawer() {
    let storageType = 'cifs'; // cifs | nfs | pbs | dir
    let scannedPaths = [];
    let scanning = false;
    const nodeName = getPrimaryNodeName();

    const bodyEl = openDrawer({
      title: '添加外置存储',
      width: 600,
      contentHtml: `<div id="pveAddStorageRoot"></div>`,
    });

    const renderForm = () => {
      const root = bodyEl?.querySelector('#pveAddStorageRoot');
      if (!root) return;

      const defaultContents =
        storageType === 'pbs' ? ['backup'] : ['backup', 'iso', 'vztmpl'];

      root.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:16px;">
          <div class="seg-control" id="pveAddStTypeSeg" style="width:100%;">
            <button type="button" class="${storageType === 'cifs' ? 'active' : ''}" data-add-st-type="cifs" style="flex:1;">SMB / CIFS</button>
            <button type="button" class="${storageType === 'nfs' ? 'active' : ''}" data-add-st-type="nfs" style="flex:1;">NFS</button>
            <button type="button" class="${storageType === 'pbs' ? 'active' : ''}" data-add-st-type="pbs" style="flex:1;">PBS 备份库</button>
            <button type="button" class="${storageType === 'dir' ? 'active' : ''}" data-add-st-type="dir" style="flex:1;">本地目录</button>
          </div>

          <form id="pveAddStorageForm" class="form-grid">
            <div class="field field-full">
              <label for="stFormId"><span>存储标识名称 (ID) *</span><span class="hint">字母开头，仅含字母/数字/_/-</span></label>
              <input id="stFormId" type="text" required placeholder="${storageType === 'cifs' ? 'nas-smb' : storageType === 'nfs' ? 'nas-nfs' : storageType === 'pbs' ? 'pbs-backup' : 'local-ext'}" />
            </div>

            ${
              storageType === 'cifs'
                ? `
                  <div class="field">
                    <label for="stFormServer"><span>NAS 服务器 IP / 域名 *</span></label>
                    <input id="stFormServer" type="text" required placeholder="10.0.0.20" />
                  </div>
                  <div class="field">
                    <label for="stFormSmbVer"><span>SMB 协议版本</span></label>
                    <select id="stFormSmbVer">
                      <option value="">自动协商（推荐）</option>
                      <option value="3.0">SMB 3.0</option>
                      <option value="2.1">SMB 2.1</option>
                      <option value="2.0">SMB 2.0</option>
                    </select>
                  </div>
                  <div class="field">
                    <label for="stFormUser"><span>用户名（可选）</span></label>
                    <input id="stFormUser" type="text" autocomplete="off" placeholder="pve-backup" />
                  </div>
                  <div class="field">
                    <label for="stFormPass"><span>密码（可选）</span></label>
                    <input id="stFormPass" type="password" autocomplete="new-password" placeholder="SMB 访问密码" />
                  </div>
                  <div class="field field-full">
                    <label for="stFormShare">
                      <span>共享目录名称 (Share) *</span>
                      <button type="button" class="btn btn-tonal btn-sm" id="btnStScan" ${scanning ? 'disabled' : ''}>
                        ${scanning ? ICONS.spinner : ICONS.search}<span>扫描共享目录</span>
                      </button>
                    </label>
                    <input id="stFormShare" type="text" required placeholder="例如：proxmox-backup" />
                    ${
                      scannedPaths.length
                        ? `<div class="chip-row" style="margin-top:6px;">
                             ${scannedPaths
                               .map(
                                 (sp) =>
                                   `<button type="button" class="pill" data-pick-scan="${esc(sp)}">${esc(sp)}</button>`
                               )
                               .join('')}
                           </div>`
                        : ''
                    }
                  </div>
                `
                : ''
            }

            ${
              storageType === 'nfs'
                ? `
                  <div class="field field-full">
                    <label for="stFormServer">
                      <span>NFS 服务器 IP / 域名 *</span>
                      <button type="button" class="btn btn-tonal btn-sm" id="btnStScan" ${scanning ? 'disabled' : ''}>
                        ${scanning ? ICONS.spinner : ICONS.search}<span>扫描导出路径</span>
                      </button>
                    </label>
                    <input id="stFormServer" type="text" required placeholder="10.0.0.20" />
                  </div>
                  <div class="field field-full">
                    <label for="stFormExport"><span>导出路径 (Export) *</span></label>
                    <input id="stFormExport" type="text" required placeholder="/volume1/proxmox" />
                    ${
                      scannedPaths.length
                        ? `<div class="chip-row" style="margin-top:6px;">
                             ${scannedPaths
                               .map(
                                 (sp) =>
                                   `<button type="button" class="pill" data-pick-scan="${esc(sp)}">${esc(sp)}</button>`
                               )
                               .join('')}
                           </div>`
                        : ''
                    }
                  </div>
                `
                : ''
            }

            ${
              storageType === 'pbs'
                ? `
                  <div class="field">
                    <label for="stFormServer"><span>PBS 服务器地址 *</span></label>
                    <input id="stFormServer" type="text" required placeholder="10.0.0.25" />
                  </div>
                  <div class="field">
                    <label for="stFormDatastore"><span>Datastore 名称 *</span></label>
                    <input id="stFormDatastore" type="text" required placeholder="homelab-bak" />
                  </div>
                  <div class="field">
                    <label for="stFormUser"><span>用户名 / API Token *</span></label>
                    <input id="stFormUser" type="text" required placeholder="backup@pbs!pve" />
                  </div>
                  <div class="field">
                    <label for="stFormPass"><span>密码 / Token Secret *</span></label>
                    <input id="stFormPass" type="password" required autocomplete="new-password" />
                  </div>
                  <div class="field field-full">
                    <label for="stFormFp"><span>TLS 指纹 Fingerprint（自签证书必填）</span></label>
                    <input id="stFormFp" type="text" class="mono" placeholder="aa:bb:cc:..." />
                  </div>
                `
                : ''
            }

            ${
              storageType === 'dir'
                ? `
                  <div class="field field-full">
                    <label for="stFormPath"><span>宿主机本地挂载路径 *</span></label>
                    <input id="stFormPath" type="text" class="mono" required placeholder="/mnt/pve/usb-disk" />
                  </div>
                `
                : ''
            }

            ${
              storageType !== 'pbs'
                ? `
                  <div class="field field-full">
                    <label><span>存储用途勾选</span></label>
                    <div class="pve-check-grid">
                      ${['backup', 'iso', 'vztmpl', 'images', 'rootdir']
                        .map(
                          (c) => `
                            <label class="pve-check-pill">
                              <input type="checkbox" name="stContent" value="${c}" ${defaultContents.includes(c) ? 'checked' : ''} />
                              <span>${esc(contentTypeLabel(c))} <span class="mono muted">(${c})</span></span>
                            </label>
                          `
                        )
                        .join('')}
                    </div>
                  </div>
                `
                : ''
            }

            <div class="field field-full" style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
              <button type="button" class="btn btn-tonal" id="btnStCancel">取消</button>
              <button type="submit" class="btn btn-primary" id="btnStSubmit">${ICONS.plus}<span>确认添加存储</span></button>
            </div>
          </form>
        </div>
      `;

      bindSegmentedIndicators(root);

      root.querySelectorAll('[data-add-st-type]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-add-st-type') || 'cifs';
          if (next === storageType) return;
          storageType = next;
          scannedPaths = [];
          renderForm();
        });
      });

      root.querySelector('#btnStCancel')?.addEventListener('click', () => closeDrawer(false));

      root.querySelectorAll('[data-pick-scan]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const val = chip.getAttribute('data-pick-scan') || '';
          const targetInp = root.querySelector(storageType === 'cifs' ? '#stFormShare' : '#stFormExport');
          if (targetInp) targetInp.value = val;
        });
      });

      root.querySelector('#btnStScan')?.addEventListener('click', async () => {
        const server = String(root.querySelector('#stFormServer')?.value || '').trim();
        if (!server) {
          toast('请先填写服务器 IP 或域名后再扫描', 'warn');
          return;
        }
        const scanBtn = root.querySelector('#btnStScan');
        if (scanBtn) {
          scanBtn.disabled = true;
          scanBtn.innerHTML = `${ICONS.spinner}<span>扫描中…</span>`;
        }
        try {
          const scanPayload = {
            type: storageType,
            server,
            ...(storageType === 'cifs'
              ? {
                  username: String(root.querySelector('#stFormUser')?.value || '').trim(),
                  password: String(root.querySelector('#stFormPass')?.value || ''),
                }
              : {}),
            ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
          };
          const url = withHostQuery(`/api/pve/nodes/${encodeURIComponent(nodeName)}/scan-storage`, state.activeHostId);
          const res = await apiPost(url, scanPayload);
          const list = normalizeArrayResponse(res, 'shares', 'exports', 'items', 'data');
          scannedPaths = list
            .map((it) => (typeof it === 'string' ? it : String(it?.share || it?.path || it?.export || '')))
            .filter(Boolean);
          if (!scannedPaths.length) {
            toast('连接成功，但未扫描到公开共享/导出目录，可手动填写路径', 'warn');
          } else {
            toast(`扫描到 ${scannedPaths.length} 个可用目录，点击下方标签即可填入`, 'ok');
          }
          // Preserve entered values before rerendering chips
          const savedVals = {
            id: root.querySelector('#stFormId')?.value || '',
            server,
            user: root.querySelector('#stFormUser')?.value || '',
            pass: root.querySelector('#stFormPass')?.value || '',
            smbver: root.querySelector('#stFormSmbVer')?.value || '',
            share: root.querySelector('#stFormShare')?.value || '',
            exp: root.querySelector('#stFormExport')?.value || '',
          };
          renderForm();
          const r2 = bodyEl?.querySelector('#pveAddStorageRoot');
          if (r2) {
            if (r2.querySelector('#stFormId')) r2.querySelector('#stFormId').value = savedVals.id;
            if (r2.querySelector('#stFormServer')) r2.querySelector('#stFormServer').value = savedVals.server;
            if (r2.querySelector('#stFormUser')) r2.querySelector('#stFormUser').value = savedVals.user;
            if (r2.querySelector('#stFormPass')) r2.querySelector('#stFormPass').value = savedVals.pass;
            if (r2.querySelector('#stFormSmbVer')) r2.querySelector('#stFormSmbVer').value = savedVals.smbver;
            if (r2.querySelector('#stFormShare')) r2.querySelector('#stFormShare').value = savedVals.share || scannedPaths[0] || '';
            if (r2.querySelector('#stFormExport')) r2.querySelector('#stFormExport').value = savedVals.exp || scannedPaths[0] || '';
          }
        } catch (err) {
          toast(err?.message || '扫描共享目录失败', 'danger');
          if (scanBtn && document.body.contains(scanBtn)) {
            scanBtn.disabled = false;
            scanBtn.innerHTML = `${ICONS.search}<span>${storageType === 'cifs' ? '扫描共享目录' : '扫描导出路径'}</span>`;
          }
        }
      });

      root.querySelector('#pveAddStorageForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const storage = String(root.querySelector('#stFormId')?.value || '').trim();
        if (!storage) {
          toast('请填写存储标识名称', 'warn');
          return;
        }
        const checkedContents = Array.from(root.querySelectorAll('input[name="stContent"]:checked')).map((el) => el.value);
        const payload = {
          storage,
          type: storageType,
          content: storageType === 'pbs' ? 'backup' : checkedContents.join(',') || 'backup,iso',
          ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
        };

        if (storageType === 'cifs') {
          payload.server = String(root.querySelector('#stFormServer')?.value || '').trim();
          payload.share = String(root.querySelector('#stFormShare')?.value || '').trim();
          const username = String(root.querySelector('#stFormUser')?.value || '').trim();
          const password = String(root.querySelector('#stFormPass')?.value || '');
          const smbversion = String(root.querySelector('#stFormSmbVer')?.value || '').trim();
          if (username) payload.username = username;
          if (password) payload.password = password;
          if (smbversion) payload.smbversion = smbversion;
        } else if (storageType === 'nfs') {
          payload.server = String(root.querySelector('#stFormServer')?.value || '').trim();
          payload.export = String(root.querySelector('#stFormExport')?.value || '').trim();
        } else if (storageType === 'pbs') {
          payload.server = String(root.querySelector('#stFormServer')?.value || '').trim();
          payload.datastore = String(root.querySelector('#stFormDatastore')?.value || '').trim();
          payload.username = String(root.querySelector('#stFormUser')?.value || '').trim();
          payload.password = String(root.querySelector('#stFormPass')?.value || '');
          const fp = String(root.querySelector('#stFormFp')?.value || '').trim();
          if (fp) payload.fingerprint = fp;
        } else {
          payload.path = String(root.querySelector('#stFormPath')?.value || '').trim();
        }

        const subBtn = root.querySelector('#btnStSubmit');
        if (subBtn) {
          subBtn.disabled = true;
          subBtn.innerHTML = `${ICONS.spinner}<span>挂载中…</span>`;
        }
        try {
          await apiPost(withHostQuery('/api/pve/storages', state.activeHostId), payload);
          toast(`外置存储「${storage}」已成功添加并挂载`, 'ok');
          closeDrawer(false);
          state.storageConfigsLoadedForHost = null;
          state.selectedStorage = storage;
          await fetchOverview({ silent: true });
          await ensureStorageTabLoaded(true);
        } catch (err) {
          toast(err?.message || '添加外置存储失败', 'danger');
          if (subBtn && document.body.contains(subBtn)) {
            subBtn.disabled = false;
            subBtn.innerHTML = `${ICONS.plus}<span>确认添加存储</span>`;
          }
        }
      });
    };

    renderForm();
  }

  function openEditStorageDrawer(st) {
    const contentSet = new Set(st.contentList || []);
    const enabled = st.enabled !== false && !st.disable;

    openDrawer({
      title: `编辑存储 · ${st.storage}`,
      subtitle: `${storageTypeLabel(st.type)}${st.locationHint ? ` · ${st.locationHint}` : ''}`,
      width: 500,
      contentHtml: `
        <form id="pveEditStorageForm" style="display:flex;flex-direction:column;gap:16px;">
          <div class="field-inline">
            <div>
              <div style="font-size:13px;font-weight:600;">启用该存储池</div>
              <div class="muted" style="font-size:11.5px;">禁用后 PVE 将停止挂载与轮询，不会删除底层数据</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="editStEnabled" ${enabled ? 'checked' : ''} />
              <span class="switch-thumb"></span>
            </label>
          </div>

          <div class="field">
            <label><span>允许存放的内容类型</span></label>
            <div class="pve-check-grid">
              ${['backup', 'iso', 'vztmpl', 'images', 'rootdir', 'snippets']
                .map(
                  (c) => `
                    <label class="pve-check-pill">
                      <input type="checkbox" name="editStContent" value="${c}" ${contentSet.has(c) ? 'checked' : ''} />
                      <span>${esc(contentTypeLabel(c))} <span class="mono muted">(${c})</span></span>
                    </label>
                  `
                )
                .join('')}
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:8px;">
            <button type="button" class="btn btn-tonal" id="btnEditStCancel">取消</button>
            <button type="submit" class="btn btn-primary" id="btnEditStSave">${ICONS.check}<span>保存修改</span></button>
          </div>
        </form>
      `,
      onMount(el) {
        el.querySelector('#btnEditStCancel')?.addEventListener('click', () => closeDrawer(false));
        el.querySelector('#pveEditStorageForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const isEn = Boolean(el.querySelector('#editStEnabled')?.checked);
          const selected = Array.from(el.querySelectorAll('input[name="editStContent"]:checked')).map((c) => c.value);
          if (!selected.length) {
            toast('请至少选择一种内容类型', 'warn');
            return;
          }
          const btn = el.querySelector('#btnEditStSave');
          if (btn) {
            btn.disabled = true;
            btn.innerHTML = `${ICONS.spinner}<span>保存中…</span>`;
          }
          try {
            await apiPatch(withHostQuery(`/api/pve/storages/${encodeURIComponent(st.storage)}`, state.activeHostId), {
              content: selected.join(','),
              disable: !isEn,
              ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
            });
            toast(`存储「${st.storage}」配置已更新`, 'ok');
            closeDrawer(false);
            state.storageConfigsLoadedForHost = null;
            await fetchOverview({ silent: true });
            await ensureStorageTabLoaded(true);
          } catch (err) {
            toast(err?.message || '更新存储配置失败', 'danger');
            if (btn && document.body.contains(btn)) {
              btn.disabled = false;
              btn.innerHTML = `${ICONS.check}<span>保存修改</span>`;
            }
          }
        });
      },
    });
  }

  function openDownloadIsoModal(st) {
    const supportsIso = st.contentList.includes('iso');
    const supportsTmpl = st.contentList.includes('vztmpl');

    openModal({
      title: `从 URL 拉取镜像到 ${st.storage}`,
      width: 500,
      contentHtml: `
        <form id="pveDownloadUrlForm" style="display:flex;flex-direction:column;gap:14px;">
          <div class="field">
            <label for="dlUrlInput"><span>镜像直链 URL (http/https) *</span></label>
            <input id="dlUrlInput" type="url" required placeholder="https://releases.ubuntu.com/24.04/ubuntu-24.04.1-live-server-amd64.iso" />
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="dlFilenameInput"><span>保存文件名 *</span></label>
              <input id="dlFilenameInput" type="text" required placeholder="ubuntu-24.04.iso" />
            </div>
            <div class="field">
              <label for="dlContentSelect"><span>镜像类型</span></label>
              <select id="dlContentSelect">
                ${supportsIso ? '<option value="iso">ISO 镜像 (iso)</option>' : ''}
                ${supportsTmpl ? '<option value="vztmpl">CT 容器模板 (vztmpl)</option>' : ''}
              </select>
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
            <button type="button" class="btn btn-tonal" id="btnDlCancel">取消</button>
            <button type="submit" class="btn btn-primary" id="btnDlSubmit">${ICONS.download}<span>开始拉取</span></button>
          </div>
        </form>
      `,
      onMount(bodyEl) {
        const urlInp = bodyEl.querySelector('#dlUrlInput');
        const nameInp = bodyEl.querySelector('#dlFilenameInput');
        urlInp?.addEventListener('blur', () => {
          if (nameInp && !nameInp.value.trim() && urlInp.value.trim()) {
            try {
              const u = new URL(urlInp.value.trim());
              const seg = u.pathname.split('/').filter(Boolean).pop() || '';
              if (seg) nameInp.value = decodeURIComponent(seg);
            } catch {
              // ignore
            }
          }
        });
        bodyEl.querySelector('#btnDlCancel')?.addEventListener('click', () => closeModal(false));
        bodyEl.querySelector('#pveDownloadUrlForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const rawUrl = String(urlInp?.value || '').trim();
          const filename = String(nameInp?.value || '').trim();
          const content = String(bodyEl.querySelector('#dlContentSelect')?.value || 'iso');
          if (!safeUrl(rawUrl)) {
            toast('请输入有效的 http:// 或 https:// 下载地址', 'warn');
            return;
          }
          const btn = bodyEl.querySelector('#btnDlSubmit');
          if (btn) {
            btn.disabled = true;
            btn.innerHTML = `${ICONS.spinner}<span>提交任务…</span>`;
          }
          try {
            const node = st.node || getPrimaryNodeName();
            const ep = withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(st.storage)}/download-url`,
              state.activeHostId
            );
            const res = await apiPost(ep, {
              url: rawUrl,
              filename,
              content,
              ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
            });
            closeModal(false);
            toast(`已开始拉取 ${filename} 到 ${st.storage}`, 'ok');
            if (res?.upid) {
              openTaskLogDrawer({ node, upid: res.upid, type: 'download', id: filename, hostId: state.activeHostId });
            }
          } catch (err) {
            toast(err?.message || '提交 URL 拉取任务失败', 'danger');
            if (btn && document.body.contains(btn)) {
              btn.disabled = false;
              btn.innerHTML = `${ICONS.download}<span>开始拉取</span>`;
            }
          }
        });
      },
    });
  }

  /* ==========================================================================
   * 9. Tab 3 — Backups & Schedules
   * ========================================================================== */
  async function ensureBackupsTabLoaded(forceReload = false) {
    renderBackupsPane();
    const curHost = state.activeHostId || 'default';
    const tasks = [];

    if (forceReload || state.backupJobsLoadedForHost !== curHost) {
      state.backupJobsLoadedForHost = curHost;
      state.backupJobsLoading = true;
      tasks.push(
        apiGet(withHostQuery('/api/pve/backup-jobs', state.activeHostId))
          .then((res) => {
            state.backupJobs = normalizeArrayResponse(res, 'jobs', 'items', 'data');
          })
          .catch(() => {
            state.backupJobs = [];
          })
          .finally(() => {
            state.backupJobsLoading = false;
          })
      );
    }

    if (forceReload || state.globalBackupsLoadedForHost !== curHost) {
      state.globalBackupsLoadedForHost = curHost;
      state.globalBackupsLoading = true;
      tasks.push(
        loadAllOnlineBackups()
          .then((list) => {
            state.globalBackups = list;
          })
          .finally(() => {
            state.globalBackupsLoading = false;
          })
      );
    }

    if (tasks.length) {
      renderBackupsPane();
      await Promise.all(tasks);
      if (!destroyed && state.mainTab === 'backups') {
        renderBackupsPane();
      }
    }
  }

  async function loadAllOnlineBackups() {
    const bakStorages = getOnlineStoragesByContent('backup');
    const out = [];
    await Promise.all(
      bakStorages.map(async (st) => {
        const node = st.node || getPrimaryNodeName();
        if (!node) return;
        try {
          const url = withHostQuery(
            `/api/pve/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(st.storage)}/content?content=backup`,
            state.activeHostId
          );
          const res = await apiGet(url);
          const items = normalizeArrayResponse(res, 'items', 'content', 'files', 'data');
          items.forEach((it) => {
            if (!it?.volid) return;
            out.push({
              ...it,
              storage: st.storage,
              node,
              vmid: parseBackupVmid(it),
              guestType: parseBackupGuestType(it),
            });
          });
        } catch {
          // ignore
        }
      })
    );
    out.sort((a, b) => Number(b.ctime || 0) - Number(a.ctime || 0));
    return out;
  }

  function renderBackupsPane() {
    const pane = containerEl.querySelector('#pve-backups-pane');
    if (!pane) return;

    const jobs = Array.isArray(state.backupJobs) ? state.backupJobs : [];
    const allBackups = Array.isArray(state.globalBackups) ? state.globalBackups : [];
    const vmMap = new Map(getVms().map((v) => [Number(v.vmid), v]));

    const uniqueVmids = Array.from(
      new Set(allBackups.map((b) => b.vmid).filter((id) => Number.isFinite(id)))
    ).sort((a, b) => a - b);

    const q = state.backupSearch.trim().toLowerCase();
    const filteredBackups = allBackups.filter((b) => {
      if (state.backupVmidFilter !== 'all' && String(b.vmid) !== state.backupVmidFilter) return false;
      if (!q) return true;
      const vmName = vmMap.get(b.vmid)?.name || '';
      return `${b.vmid || ''} ${vmName} ${b.volid || ''} ${b.storage || ''}`.toLowerCase().includes(q);
    });

    pane.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:20px;">
        <!-- Top Action Bar + Scheduled Backup Jobs -->
        <section>
          <div class="section-head">
            <div class="section-head-left">
              <div class="section-title">
                <span>定时备份计划</span>
                <span class="badge badge-indigo mono">${jobs.length} 条计划</span>
              </div>
            </div>
            <div class="section-actions">
              <button type="button" class="btn btn-primary btn-sm" id="btnPveQuickBackupNow">
                ${ICONS.archive}<span>立即备份虚拟机</span>
              </button>
              <button type="button" class="btn btn-tonal btn-sm" id="btnPveAddBackupJob">
                ${ICONS.plus}<span>新建定时计划</span>
              </button>
              <button type="button" class="btn btn-tonal btn-icon btn-sm" id="btnPveRefreshBackups" title="刷新备份与计划">
                ${ICONS.refresh}
              </button>
            </div>
          </div>

          ${
            state.backupJobsLoading
              ? skeletonCardsHtml(2, 'card')
              : jobs.length
                ? `
                  <div class="bento-grid-3">
                    ${jobs
                      .map((job) => {
                        const enabled = job.enabled !== false && Number(job.enabled ?? 1) !== 0;
                        const isAll = Boolean(job.all) || String(job.vmid || '') === '' && job.all !== false;
                        const scopeHtml = isAll
                          ? `<span class="mono" style="font-weight:600;">全部机器</span>`
                          : `<span class="hn-hash-group" style="justify-content:flex-end;">${String(job.vmid || '')
                              .split(',')
                              .map((x) => x.trim())
                              .filter(Boolean)
                              .map((x) => `<span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(x)}</span>`)
                              .join('') || '<span class="mono" style="font-weight:600;">全部机器</span>'}</span>`;
                        const keepLast = parseKeepLastFromJob(job);
                        const nextRun = job['next-run'] || job.nextRun || '';
                        return `
                          <article class="bento-card pve-job-card ${enabled ? '' : 'is-disabled'}">
                            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
                              <div style="min-width:0;">
                                <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                                  <span class="icon-tile sm tone-${enabled ? 'indigo' : 'neutral'}">${ICONS.clock}</span>
                                  <span class="mono" style="font-size:14px;font-weight:700;color:var(--text-primary);">${esc(job.schedule || 'daily')}</span>
                                </div>
                                ${nextRun ? `<div class="muted mono" style="font-size:11px;margin-top:5px;">下次运行：${esc(fmtEpoch(nextRun))}</div>` : ''}
                              </div>
                              <label class="switch" title="${enabled ? '已启用，点击暂停' : '已暂停，点击启用'}">
                                <input type="checkbox" data-job-toggle="${esc(job.id)}" ${enabled ? 'checked' : ''} />
                                <span class="switch-thumb"></span>
                              </label>
                            </div>

                            <div class="tonal-panel" style="padding:10px 12px;display:flex;flex-direction:column;gap:5px;font-size:12px;">
                              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                                <span class="muted">备份范围</span>
                                ${scopeHtml}
                              </div>
                              <div style="display:flex;justify-content:space-between;gap:8px;">
                                <span class="muted">目标存储</span>
                                <span class="mono" style="font-weight:600;">${esc(job.storage || '—')}</span>
                              </div>
                              <div style="display:flex;justify-content:space-between;gap:8px;">
                                <span class="muted">模式 / 压缩</span>
                                <span class="mono">${esc(job.mode || 'snapshot')} · ${esc(job.compress || 'zstd')}</span>
                              </div>
                              ${
                                keepLast > 0
                                  ? `<div style="display:flex;justify-content:space-between;gap:8px;"><span class="muted">保留策略</span><span class="mono">保留最近 ${esc(keepLast)} 份</span></div>`
                                  : ''
                              }
                            </div>

                            <div style="display:flex;justify-content:flex-end;gap:6px;">
                              <button type="button" class="btn btn-tonal btn-sm" data-job-edit="${esc(job.id)}">编辑</button>
                              <button type="button" class="btn btn-danger btn-sm" data-job-del="${esc(job.id)}">删除</button>
                            </div>
                          </article>
                        `;
                      })
                      .join('')}
                  </div>
                `
                : `<section class="bento-card">${emptyStateHtml({
                    title: '尚未设置定时备份计划',
                    desc: '建议为 HomeLab 核心虚拟机配置每周自动备份到外置 NAS，防止硬件故障丢失数据',
                    actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnPveEmptyAddJob">${ICONS.plus}<span>新建第一个定时计划</span></button>`,
                  })}</section>`
          }
        </section>

        <!-- Section B: Global Backup Archives -->
        <section class="bento-card" id="pve-backup-archives-card" style="padding:0;overflow:hidden;">
          <div class="toolbar">
            <div class="toolbar-group" style="flex:1;min-width:220px;">
              <span style="font-weight:700;font-size:14px;">全局备份归档列表</span>
              <div class="search-box" style="max-width:240px;">
                ${ICONS.search}
                <input id="pve-backup-search" type="search" autocomplete="off" placeholder="筛选 VMID、名称或存储…" value="${esc(state.backupSearch)}" />
              </div>
              <div class="filter-pills">
                <button type="button" class="pill ${state.backupVmidFilter === 'all' ? 'active' : ''}" data-bak-vmid="all">全部 <span class="count">${allBackups.length}</span></button>
                ${uniqueVmids
                  .slice(0, 8)
                  .map(
                    (vid) =>
                      `<button type="button" class="pill mono ${state.backupVmidFilter === String(vid) ? 'active' : ''}" data-bak-vmid="${vid}"><span class="hn-hash-mark">#</span>${vid}</button>`
                  )
                  .join('')}
              </div>
            </div>
            <span class="muted mono" style="font-size:11.5px;">共 ${filteredBackups.length} 份归档</span>
          </div>

          ${
            state.globalBackupsLoading
              ? `<div style="padding:30px;text-align:center;" class="muted">正在汇总所有在线存储的备份归档…</div>`
              : filteredBackups.length
                ? `
                  <div class="table-wrap">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>VMID / 归档文件名</th>
                          <th>存储池</th>
                          <th>大小</th>
                          <th>备份时间</th>
                          <th style="text-align:right;">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${filteredBackups
                          .map((b, idx) => {
                            const matchedVm = b.vmid !== null ? vmMap.get(b.vmid) : null;
                            return `
                              <tr data-row-id="${esc(b.volid || `bak-${idx}`)}">
                                <td>
                                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                                    ${b.vmid !== null ? `<span class="hn-hash-label is-id is-sm pve-vmid-tag"><span class="hn-hash-mark">#</span>${esc(b.vmid)}</span>` : ''}
                                    <span class="badge ${b.guestType === 'lxc' ? 'badge-teal' : 'badge-accent'}" style="padding:1px 6px;font-size:10px;">${b.guestType === 'lxc' ? 'LXC' : 'QEMU'}</span>
                                    ${matchedVm ? `<span style="font-weight:600;font-size:12.5px;">${esc(matchedVm.name)}</span>` : ''}
                                  </div>
                                  <div class="muted mono" style="font-size:11px;margin-top:3px;word-break:break-all;">${esc(shortVolName(b.volid))}</div>
                                </td>
                                <td><span class="badge badge-neutral mono">${esc(b.storage)}</span></td>
                                <td class="mono" style="font-size:12px;">${esc(fmtBytes(b.size))}</td>
                                <td class="mono muted" style="font-size:12px;">${esc(fmtEpoch(b.ctime))}</td>
                                <td style="text-align:right;">
                                  <div class="table-actions">
                                    <button type="button" class="btn btn-primary btn-sm" data-bak-restore="${idx}">一键还原</button>
                                    <button type="button" class="btn btn-danger btn-sm" data-bak-del="${idx}">删除</button>
                                  </div>
                                </td>
                              </tr>
                            `;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                `
                : emptyStateHtml({
                    title: '暂无可还原的备份归档',
                    desc: '点击上方「立即备份虚拟机」创建第一份安全备份',
                  })
          }
        </section>
      </div>
    `;

    const archive=pane.querySelector('table.data-table')?.closest('section');
    if(archive)paginateElements(archive,'tbody > tr','backup-archives-'+state.backupVmidFilter+'-'+state.backupSearch,pageMemory,'备份归档分页');
    const plans=pane.querySelector('.pve-job-card')?.closest('section');
    if(plans)paginateElements(plans,'.pve-job-card','backup-plans',pageMemory,'备份计划分页');
    pane.querySelector('#btnPveQuickBackupNow')?.addEventListener('click', () => openImmediateBackupModal());
    pane.querySelector('#btnPveAddBackupJob')?.addEventListener('click', () => openBackupJobDrawer(null));
    pane.querySelector('#btnPveEmptyAddJob')?.addEventListener('click', () => openBackupJobDrawer(null));
    pane.querySelector('#btnPveRefreshBackups')?.addEventListener('click', () => ensureBackupsTabLoaded(true));

    const bakSearch = pane.querySelector('#pve-backup-search');
    bakSearch?.addEventListener('input', (e) => {
      state.backupSearch = e.target.value;
      renderBackupsPane();
      const restored = containerEl.querySelector('#pve-backup-search');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });

    pane.querySelectorAll('[data-bak-vmid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.backupVmidFilter = btn.getAttribute('data-bak-vmid') || 'all';
        renderBackupsPane();
      });
    });

    pane.querySelectorAll('[data-job-toggle]').forEach((chk) => {
      chk.addEventListener('change', async () => {
        const jobId = chk.getAttribute('data-job-toggle') || '';
        const enabled = chk.checked;
        try {
          await apiPatch(withHostQuery(`/api/pve/backup-jobs/${encodeURIComponent(jobId)}`, state.activeHostId), {
            enabled: Boolean(enabled),
            ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
          });
          toast(enabled ? '定时备份计划已启用' : '定时备份计划已暂停', 'ok');
          ensureBackupsTabLoaded(true);
        } catch (err) {
          chk.checked = !enabled;
          toast(err?.message || '切换计划状态失败', 'danger');
        }
      });
    });

    pane.querySelectorAll('[data-job-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jobId = btn.getAttribute('data-job-edit') || '';
        const job = jobs.find((j) => String(j.id) === jobId);
        if (job) openBackupJobDrawer(job);
      });
    });

    pane.querySelectorAll('[data-job-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-del') || '';
        const ok = await confirmAction({
          title: '删除此定时备份计划？',
          message: '仅删除定时调度规则，不会删除已生成的历史备份文件。',
          confirmLabel: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiDelete(withHostQuery(`/api/pve/backup-jobs/${encodeURIComponent(jobId)}`, state.activeHostId));
          toast('定时备份计划已删除', 'ok');
          ensureBackupsTabLoaded(true);
        } catch (err) {
          toast(err?.message || '删除定时计划失败', 'danger');
        }
      });
    });

    pane.querySelectorAll('[data-bak-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = filteredBackups[Number(btn.getAttribute('data-bak-restore'))];
        if (item) openRestoreBackupModal(item);
      });
    });

    pane.querySelectorAll('[data-bak-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const item = filteredBackups[Number(btn.getAttribute('data-bak-del'))];
        if (!item) return;
        const ok = await confirmAction({
          title: `删除备份归档？`,
          message: `确定永久删除 ${shortVolName(item.volid)}（${fmtBytes(item.size)}）吗？`,
          confirmLabel: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          const url = withHostQuery(
            `/api/pve/nodes/${encodeURIComponent(item.node || getPrimaryNodeName())}/storage/${encodeURIComponent(item.storage)}/content/${encodeURIComponent(item.volid)}`,
            state.activeHostId
          );
          await apiDelete(url);
          toast('备份归档已删除', 'ok');
          ensureBackupsTabLoaded(true);
        } catch (err) {
          toast(err?.message || '删除备份失败', 'danger');
        }
      });
    });
  }

  function openImmediateBackupModal() {
    const vms = getVms();
    const backupStorages = getOnlineStoragesByContent('backup');
    if (!vms.length) {
      toast('当前没有可备份的虚拟机或容器', 'warn');
      return;
    }
    if (!backupStorages.length) {
      toast('未检测到在线的备份存储池，请先在「存储与外置盘」挂载或启用', 'warn');
      return;
    }

    openModal({
      title: '立即备份虚拟机 / 容器',
      width: 490,
      contentHtml: `
        <form id="pveQuickBakForm" style="display:flex;flex-direction:column;gap:14px;">
          <div class="field">
            <label for="qbVmSelect"><span>选择虚拟机 / 容器 *</span></label>
            <select id="qbVmSelect">
              ${vms
                .map(
                  (v) =>
                    `<option value="${esc(`${v.node}:${v.vmid}`)}">#${esc(v.vmid)} ${esc(v.name)} (${String(v.type).toUpperCase()} · ${esc(v.node)})</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="qbStorageSelect"><span>目标备份存储 *</span></label>
            <select id="qbStorageSelect">
              ${backupStorages
                .map((s) => `<option value="${esc(s.storage)}">${esc(s.storage)} (${esc(storageTypeLabel(s.type))} · 可用 ${esc(fmtBytes(s.avail))})</option>`)
                .join('')}
            </select>
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="qbMode"><span>备份模式</span></label>
              <select id="qbMode">
                <option value="snapshot" selected>Snapshot（在线快照）</option>
                <option value="suspend">Suspend（挂起）</option>
                <option value="stop">Stop（停机冷备）</option>
              </select>
            </div>
            <div class="field">
              <label for="qbCompress"><span>压缩方式</span></label>
              <select id="qbCompress">
                <option value="zstd" selected>ZSTD（推荐）</option>
                <option value="gzip">GZIP</option>
                <option value="lzo">LZO</option>
              </select>
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
            <button type="button" class="btn btn-tonal" id="btnQbCancel">取消</button>
            <button type="submit" class="btn btn-primary" id="btnQbSubmit">${ICONS.archive}<span>立即备份</span></button>
          </div>
        </form>
      `,
      onMount(bodyEl) {
        bodyEl.querySelector('#btnQbCancel')?.addEventListener('click', () => closeModal(false));
        bodyEl.querySelector('#pveQuickBakForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const val = String(bodyEl.querySelector('#qbVmSelect')?.value || '');
          const [node, vmidStr] = val.split(':');
          const storage = String(bodyEl.querySelector('#qbStorageSelect')?.value || '');
          const mode = String(bodyEl.querySelector('#qbMode')?.value || 'snapshot');
          const compress = String(bodyEl.querySelector('#qbCompress')?.value || 'zstd');
          const btn = bodyEl.querySelector('#btnQbSubmit');
          if (btn) {
            btn.disabled = true;
            btn.innerHTML = `${ICONS.spinner}<span>提交中…</span>`;
          }
          try {
            const ep = withHostQuery(`/api/pve/nodes/${encodeURIComponent(node)}/backup`, state.activeHostId);
            const res = await apiPost(ep, {
              vmid: Number(vmidStr),
              storage,
              mode,
              compress,
              ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
            });
            closeModal(false);
            toast(`已提交 #${vmidStr} 备份任务`, 'ok');
            state.globalBackupsLoadedForHost = null;
            if (res?.upid) {
              openTaskLogDrawer({ node, upid: res.upid, type: 'vzdump', id: vmidStr, hostId: state.activeHostId });
            }
          } catch (err) {
            toast(err?.message || '触发备份失败', 'danger');
            if (btn && document.body.contains(btn)) {
              btn.disabled = false;
              btn.innerHTML = `${ICONS.archive}<span>立即备份</span>`;
            }
          }
        });
      },
    });
  }

  function openBackupJobDrawer(existingJob = null) {
    const isEdit = Boolean(existingJob?.id);
    const vms = getVms();
    const backupStorages = getOnlineStoragesByContent('backup');
    const initAll = isEdit
      ? Boolean(existingJob.all) || (!existingJob.vmid && existingJob.all !== false)
      : true;
    const initVmidSet = new Set(
      String(existingJob?.vmid || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    );
    const initKeepLast = isEdit ? parseKeepLastFromJob(existingJob) || 3 : 3;
    const initEnabled = isEdit ? existingJob.enabled !== false && Number(existingJob.enabled ?? 1) !== 0 : true;

    let scopeMode = initAll ? 'all' : 'selected';

    openDrawer({
      title: isEdit ? '编辑定时备份计划' : '新建定时备份计划',
      width: 580,
      contentHtml: `
        <form id="pveBackupJobForm" style="display:flex;flex-direction:column;gap:16px;">
          <div class="field">
            <label for="jobSchedule"><span>执行周期 (PVE Calendar 表达式) *</span></label>
            <div class="chip-row" style="margin-bottom:6px;">
              ${[
                ['每天 03:00', '*-*-* 03:00'],
                ['每周日 01:00', 'sun 01:00'],
                ['每 6 小时', '0/6:00'],
              ]
                .map(
                  ([lbl, expr]) =>
                    `<button type="button" class="pill" data-sched-preset="${esc(expr)}">${esc(lbl)}</button>`
                )
                .join('')}
            </div>
            <input id="jobSchedule" type="text" class="mono" required value="${esc(existingJob?.schedule || 'sun 01:00')}" placeholder="sun 01:00" />
          </div>

          <div class="form-grid">
            <div class="field">
              <label for="jobStorage"><span>目标备份存储 *</span></label>
              <select id="jobStorage" required>
                ${
                  backupStorages.length
                    ? backupStorages
                        .map(
                          (s) =>
                            `<option value="${esc(s.storage)}" ${existingJob?.storage === s.storage ? 'selected' : ''}>${esc(s.storage)} (${esc(storageTypeLabel(s.type))})</option>`
                        )
                        .join('')
                    : `<option value="${esc(existingJob?.storage || 'local')}">${esc(existingJob?.storage || 'local')}</option>`
                }
              </select>
            </div>
            <div class="field">
              <label for="jobKeepLast"><span>保留最近份数 (Keep Last)</span></label>
              <input id="jobKeepLast" type="number" min="1" max="100" value="${esc(initKeepLast)}" />
            </div>
            <div class="field">
              <label for="jobMode"><span>备份模式</span></label>
              <select id="jobMode">
                ${[
                  ['snapshot', 'Snapshot（在线快照）'],
                  ['suspend', 'Suspend（短暂停机）'],
                  ['stop', 'Stop（停机冷备）'],
                ]
                  .map(([v, l]) => `<option value="${v}" ${(existingJob?.mode || 'snapshot') === v ? 'selected' : ''}>${esc(l)}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="jobCompress"><span>压缩方式</span></label>
              <select id="jobCompress">
                ${[
                  ['zstd', 'ZSTD（推荐）'],
                  ['gzip', 'GZIP'],
                  ['lzo', 'LZO'],
                  ['0', '不压缩'],
                ]
                  .map(([v, l]) => `<option value="${v}" ${(existingJob?.compress || 'zstd') === v ? 'selected' : ''}>${esc(l)}</option>`)
                  .join('')}
              </select>
            </div>
          </div>

          <div class="field">
            <label><span>备份范围</span></label>
            <div class="seg-control" id="jobScopeSeg" style="width:100%;">
              <button type="button" class="${scopeMode === 'all' ? 'active' : ''}" data-job-scope="all" style="flex:1;">全部机器</button>
              <button type="button" class="${scopeMode === 'selected' ? 'active' : ''}" data-job-scope="selected" style="flex:1;">指定虚拟机/容器</button>
            </div>
          </div>

          <div id="jobVmPickerWrap" style="${scopeMode === 'selected' ? '' : 'display:none;'}">
            <div class="pve-check-grid">
              ${vms
                .map(
                  (v) => `
                    <label class="pve-check-pill">
                      <input type="checkbox" name="jobVmid" value="${esc(v.vmid)}" ${initVmidSet.has(String(v.vmid)) ? 'checked' : ''} />
                      <span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(v.vmid)}</span>
                      <span class="truncate">${esc(v.name)}</span>
                    </label>
                  `
                )
                .join('')}
            </div>
          </div>

          <div class="field-inline">
            <div>
              <div style="font-size:13px;font-weight:600;">启用该计划</div>
              <div class="muted" style="font-size:11.5px;">开启后由 PVE 宿主机自动按周期执行</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="jobEnabled" ${initEnabled ? 'checked' : ''} />
              <span class="switch-thumb"></span>
            </label>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-tonal" id="btnJobCancel">取消</button>
            <button type="submit" class="btn btn-primary" id="btnJobSave">${ICONS.check}<span>${isEdit ? '更新计划' : '创建计划'}</span></button>
          </div>
        </form>
      `,
      onMount(el) {
        bindSegmentedIndicators(el);
        el.querySelectorAll('[data-sched-preset]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const expr = btn.getAttribute('data-sched-preset') || '';
            const inp = el.querySelector('#jobSchedule');
            if (inp) inp.value = expr;
          });
        });
        el.querySelectorAll('[data-job-scope]').forEach((btn) => {
          btn.addEventListener('click', () => {
            scopeMode = btn.getAttribute('data-job-scope') || 'all';
            el.querySelectorAll('[data-job-scope]').forEach((b) => {
              b.classList.toggle('active', b.getAttribute('data-job-scope') === scopeMode);
            });
            const wrap = el.querySelector('#jobVmPickerWrap');
            if (wrap) wrap.style.display = scopeMode === 'selected' ? '' : 'none';
            bindSegmentedIndicators(el);
          });
        });
        el.querySelector('#btnJobCancel')?.addEventListener('click', () => closeDrawer(false));

        el.querySelector('#pveBackupJobForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const schedule = String(el.querySelector('#jobSchedule')?.value || '').trim();
          const storage = String(el.querySelector('#jobStorage')?.value || '').trim();
          const mode = String(el.querySelector('#jobMode')?.value || 'snapshot');
          const compress = String(el.querySelector('#jobCompress')?.value || 'zstd');
          const keepLast = Math.max(1, Number(el.querySelector('#jobKeepLast')?.value) || 3);
          const enabled = Boolean(el.querySelector('#jobEnabled')?.checked);

          const selectedVmids = Array.from(el.querySelectorAll('input[name="jobVmid"]:checked')).map((c) => c.value);
          if (scopeMode === 'selected' && !selectedVmids.length) {
            toast('请至少勾选一台需要备份的虚拟机或容器', 'warn');
            return;
          }

          const payload = {
            schedule,
            storage,
            mode,
            compress,
            keepLast,
            enabled: Boolean(enabled),
            all: scopeMode === 'all',
            ...(scopeMode === 'selected' ? { vmid: selectedVmids.join(',') } : {}),
            ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
          };

          const btn = el.querySelector('#btnJobSave');
          if (btn) {
            btn.disabled = true;
            btn.innerHTML = `${ICONS.spinner}<span>保存中…</span>`;
          }
          try {
            if (isEdit) {
              await apiPatch(
                withHostQuery(`/api/pve/backup-jobs/${encodeURIComponent(existingJob.id)}`, state.activeHostId),
                payload
              );
              toast('定时备份计划已更新', 'ok');
            } else {
              await apiPost(withHostQuery('/api/pve/backup-jobs', state.activeHostId), payload);
              toast('定时备份计划已创建', 'ok');
            }
            closeDrawer(false);
            ensureBackupsTabLoaded(true);
          } catch (err) {
            toast(err?.message || '保存定时备份计划失败', 'danger');
            if (btn && document.body.contains(btn)) {
              btn.disabled = false;
              btn.innerHTML = `${ICONS.check}<span>${isEdit ? '更新计划' : '创建计划'}</span>`;
            }
          }
        });
      },
    });
  }

  function openRestoreBackupModal(bak) {
    const vms = getVms();
    const origVmid = parseBackupVmid(bak);
    const existingVm = origVmid !== null ? vms.find((v) => Number(v.vmid) === origVmid) || null : null;
    const guestType = parseBackupGuestType(bak);
    const targetStorages = getOnlineStoragesByContent(guestType === 'lxc' ? 'rootdir' : 'images');

    let restoreMode = 'new'; // 'new' (safe default!) | 'overwrite'

    openModal({
      title: '一键还原备份归档',
      subtitle: `${shortVolName(bak.volid)} (${fmtBytes(bak.size)})`,
      width: 510,
      contentHtml: `
        <form id="pveRestoreForm" style="display:flex;flex-direction:column;gap:14px;">
          <div class="field">
            <label><span>还原目标模式</span></label>
            <div class="seg-control" id="pveRestoreModeSeg" style="width:100%;">
              <button type="button" class="active" data-restore-mode="new" style="flex:1;">恢复为新机器 (推荐 · 自动分配 VMID)</button>
              <button type="button" data-restore-mode="overwrite" style="flex:1;" ${origVmid === null ? 'disabled' : ''}>覆盖原 VMID ${origVmid !== null ? `#${esc(origVmid)}` : ''}</button>
            </div>
          </div>

          <div id="pveRestoreNewFields" class="field">
            <label for="restoreNewVmid"><span>指定新 VMID（留空自动分配）</span></label>
            <input id="restoreNewVmid" type="number" min="100" max="999999999" placeholder="自动分配下一个空闲 VMID" />
          </div>

          <div id="pveRestoreOverwriteWarn" style="display:none;">
            <div class="pve-lock-banner">
              <div class="pve-lock-banner-icon">${ICONS.shieldAlert}</div>
              <div>
                <div class="pve-lock-banner-title">
                  ${existingVm?.protected ? '核心保护节点覆盖拦截' : '高危操作 · 覆盖原虚拟机'}
                </div>
                <div class="pve-lock-banner-desc">
                  覆盖模式将直接清空并替换 <span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(origVmid)}</span>${existingVm ? ` (${esc(existingVm.name)})` : ''} 的当前磁盘与配置。
                </div>
              </div>
            </div>
            ${
              existingVm
                ? `
                  <div class="field" style="margin-top:10px;">
                    <label for="restoreConfirmVmName">
                      <span>请准确输入原机器名称以确认覆盖</span>
                      <span class="mono text-danger">${esc(existingVm.name)}</span>
                    </label>
                    <input id="restoreConfirmVmName" type="text" autocomplete="off" placeholder="请输入 ${esc(existingVm.name)}" />
                  </div>
                `
                : ''
            }
          </div>

          <div class="field">
            <label for="restoreTargetStorage"><span>目标磁盘存储 *</span></label>
            <select id="restoreTargetStorage" required>
              ${
                targetStorages.length
                  ? targetStorages
                      .map((s) => `<option value="${esc(s.storage)}">${esc(s.storage)} (${esc(storageTypeLabel(s.type))} · 可用 ${esc(fmtBytes(s.avail))})</option>`)
                      .join('')
                  : '<option value="local-lvm">local-lvm</option>'
              }
            </select>
          </div>

          <div class="field-inline">
            <div>
              <div style="font-size:12.5px;font-weight:600;">还原完成后自动开机</div>
              <div class="muted" style="font-size:11.5px;">勾选后 PVE 会在磁盘恢复结束时立即启动该机器</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="restoreAutoStart" />
              <span class="switch-thumb"></span>
            </label>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
            <button type="button" class="btn btn-tonal" id="btnRestoreCancel">取消</button>
            <button type="submit" class="btn btn-primary" id="btnRestoreSubmit">${ICONS.check}<span>开始还原</span></button>
          </div>
        </form>
      `,
      onMount(bodyEl) {
        bindSegmentedIndicators(bodyEl);
        const newWrap = bodyEl.querySelector('#pveRestoreNewFields');
        const owWrap = bodyEl.querySelector('#pveRestoreOverwriteWarn');
        const confirmInp = bodyEl.querySelector('#restoreConfirmVmName');
        const submitBtn = bodyEl.querySelector('#btnRestoreSubmit');

        const syncSubmitEnabled = () => {
          if (!submitBtn) return;
          if (restoreMode === 'overwrite' && existingVm) {
            const matched = String(confirmInp?.value || '').trim() === String(existingVm.name || '').trim();
            submitBtn.disabled = !matched;
            submitBtn.className = 'btn btn-danger';
          } else if (restoreMode === 'overwrite') {
            submitBtn.disabled = false;
            submitBtn.className = 'btn btn-danger';
          } else {
            submitBtn.disabled = false;
            submitBtn.className = 'btn btn-primary';
          }
        };

        bodyEl.querySelectorAll('[data-restore-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            restoreMode = btn.getAttribute('data-restore-mode') || 'new';
            bodyEl.querySelectorAll('[data-restore-mode]').forEach((b) => {
              b.classList.toggle('active', b.getAttribute('data-restore-mode') === restoreMode);
            });
            if (newWrap) newWrap.style.display = restoreMode === 'new' ? '' : 'none';
            if (owWrap) owWrap.style.display = restoreMode === 'overwrite' ? '' : 'none';
            bindSegmentedIndicators(bodyEl);
            syncSubmitEnabled();
          });
        });

        confirmInp?.addEventListener('input', syncSubmitEnabled);
        bodyEl.querySelector('#btnRestoreCancel')?.addEventListener('click', () => closeModal(false));

        bodyEl.querySelector('#pveRestoreForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const storage = String(bodyEl.querySelector('#restoreTargetStorage')?.value || '').trim();
          const start = Boolean(bodyEl.querySelector('#restoreAutoStart')?.checked);
          const newVmidRaw = String(bodyEl.querySelector('#restoreNewVmid')?.value || '').trim();
          const confirmVmName = String(confirmInp?.value || '').trim();

          const payload = {
            archive: bak.volid,
            volid: bak.volid,
            type: guestType,
            storage,
            start,
            force: restoreMode === 'overwrite',
            ...(restoreMode === 'overwrite'
              ? {
                  vmid: origVmid,
                  forceProtected: Boolean(existingVm?.protected),
                  confirmVmName,
                }
              : newVmidRaw
                ? { vmid: Number(newVmidRaw) }
                : {}),
            ...(state.activeHostId ? { hostId: state.activeHostId } : {}),
          };

          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = `${ICONS.spinner}<span>提交还原…</span>`;
          }
          try {
            const node = bak.node || getPrimaryNodeName();
            const ep = withHostQuery(`/api/pve/nodes/${encodeURIComponent(node)}/backup/restore`, state.activeHostId);
            const res = await apiPost(ep, payload);
            closeModal(false);
            toast('已提交备份还原任务', 'ok');
            if (res?.upid) {
              openTaskLogDrawer({
                node,
                upid: res.upid,
                type: guestType === 'lxc' ? 'vzrestore' : 'qmrestore',
                id: String(res.vmid || origVmid || ''),
                hostId: state.activeHostId,
              });
            }
            setTimeout(() => {
              if (!destroyed) fetchOverview({ silent: true });
            }, 1500);
          } catch (err) {
            toast(err?.message || '备份还原失败', 'danger');
            if (submitBtn && document.body.contains(submitBtn)) {
              submitBtn.innerHTML = `${ICONS.check}<span>开始还原</span>`;
              syncSubmitEnabled();
            }
          }
        });
      },
    });
  }

  /* ==========================================================================
   * 10. Tab 4 — Host System Ops, Multi-Timeframe RRD, SMART & Core Services
   * ========================================================================== */
  async function ensureSystemTabLoaded(forceReload = false) {
    renderSystemPane();
    const curHost = state.activeHostId || 'default';
    const nodeName = getPrimaryNodeName();
    if (!nodeName) return;

    const loads = [];
    if (forceReload || state.systemInfoLoadedForHost !== curHost) {
      state.systemInfoLoadedForHost = curHost;
      state.systemInfoLoading = true;
      loads.push(
        apiGet(withHostQuery(`/api/pve/nodes/${encodeURIComponent(nodeName)}/system`, state.activeHostId))
          .then((res) => {
            state.systemInfo = res || null;
          })
          .catch(() => {
            state.systemInfo = null;
          })
          .finally(() => {
            state.systemInfoLoading = false;
          })
      );
    }

    if (forceReload || !state.hostRrdData.length) {
      if (state.hostRrdTimeframe === 'hour' && Array.isArray(state.data?.rrd) && state.data.rrd.length && !forceReload) {
        state.hostRrdData = state.data.rrd;
      } else {
        loads.push(loadHostRrd(state.hostRrdTimeframe, false));
      }
    }

    if (loads.length) {
      renderSystemPane();
      await Promise.all(loads);
      if (!destroyed && state.mainTab === 'system') {
        renderSystemPane();
      }
    }
  }

  async function loadHostRrd(timeframe = 'hour', rerender = true) {
    const nodeName = getPrimaryNodeName();
    state.hostRrdTimeframe = timeframe;
    if (!nodeName) return;
    state.hostRrdLoading = true;
    if (rerender && state.mainTab === 'system') renderSystemPane();

    try {
      const url = withHostQuery(
        `/api/pve/nodes/${encodeURIComponent(nodeName)}/rrd?timeframe=${encodeURIComponent(timeframe)}`,
        state.activeHostId
      );
      const res = await apiGet(url);
      state.hostRrdData = normalizeArrayResponse(res, 'rrd', 'points', 'data');
    } catch {
      state.hostRrdData = timeframe === 'hour' && Array.isArray(state.data?.rrd) ? state.data.rrd : [];
    } finally {
      state.hostRrdLoading = false;
      if (rerender && !destroyed && state.mainTab === 'system') {
        renderSystemPane();
      }
    }
  }

  function renderSystemPane() {
    const pane = containerEl.querySelector('#pve-system-pane');
    if (!pane) return;

    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    const primaryNode = nodes[0] || {};
    const nodeName = getPrimaryNodeName();
    const sys = state.systemInfo || {};
    const disks = normalizeArrayResponse(sys.disks, 'disks', 'items');
    const services = normalizeArrayResponse(sys.services, 'services', 'items');
    const rrd = Array.isArray(state.hostRrdData) && state.hostRrdData.length
      ? state.hostRrdData
      : state.hostRrdTimeframe === 'hour' && Array.isArray(state.data?.rrd)
        ? state.data.rrd
        : [];
    const tfLabel = TIMEFRAME_LABELS[state.hostRrdTimeframe] || '1小时';

    pane.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:20px;">
        <!-- Hero Host Operations Bar -->
        <section class="bento-card pve-sys-hero">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="pulse-dot ${primaryNode.online === false ? 'danger' : 'ok ping'}"></span>
              <span style="font-size:16px;font-weight:700;color:var(--text-primary);">宿主机 ${esc(nodeName || '未在线')}</span>
              ${primaryNode.pveversion ? `<span class="badge badge-indigo mono">${esc(primaryNode.pveversion)}</span>` : ''}
            </div>
            <div class="muted mono" style="font-size:12px;margin-top:5px;">
              ${esc([primaryNode.cpuModel, primaryNode.kernel, primaryNode.uptimeSec ? `已持续运行 ${fmtUptime(primaryNode.uptimeSec)}` : ''].filter(Boolean).join(' · ') || 'Proxmox VE 物理宿主机运维中心')}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0;">
            <button type="button" class="btn btn-primary btn-sm" id="btnPveOpenHostTerm" ${!nodeName ? 'disabled' : ''}>
              ${ICONS.terminal}<span>打开宿主机终端</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnPveAptRefresh" ${!nodeName ? 'disabled' : ''}>
              ${ICONS.refresh}<span>检查系统更新</span>
            </button>
          </div>
        </section>

        <!-- Multi-Timeframe Host RRD Performance Charts -->
        <section>
          <div class="section-head">
            <div class="section-head-left">
              <div class="section-title">
                <span>宿主机性能趋势 (RRD)</span>
                <span class="badge badge-accent mono">${rrd.length} 采样点 · 近 ${esc(tfLabel)}</span>
              </div>
            </div>
            <div class="ios-segmented" id="pve-host-rrd-tf" role="tablist" aria-label="宿主机性能时间窗口">
              ${Object.entries(TIMEFRAME_LABELS)
                .map(
                  ([tf, lbl]) =>
                    `<button type="button" class="ios-seg-btn ${state.hostRrdTimeframe === tf ? 'active' : ''}" data-host-rrd-tf="${tf}" aria-selected="${state.hostRrdTimeframe === tf}">${esc(lbl)}</button>`
                )
                .join('')}
            </div>
          </div>

          <div class="split-grid">
            <div class="bento-card" style="padding:18px 20px;">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
                <span style="font-weight:700;font-size:14px;">CPU 使用率趋势</span>
                <span class="badge badge-accent mono">近 ${esc(tfLabel)}</span>
              </div>
              <div id="pve-sys-rrd-cpu"></div>
            </div>

            <div class="bento-card" style="padding:18px 20px;">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
                <span style="font-weight:700;font-size:14px;">内存水位趋势</span>
                <span class="badge badge-indigo mono">近 ${esc(tfLabel)}</span>
              </div>
              <div id="pve-sys-rrd-mem"></div>
            </div>
          </div>
        </section>

        <!-- Physical Disks & S.M.A.R.T Health (Read-Only Safe) -->
        <section>
          <div class="section-head">
            <div class="section-head-left">
              <div class="section-title">
                <span>物理硬盘与 S.M.A.R.T 健康状态</span>
                <span class="badge badge-teal mono">${disks.length} 块磁盘</span>
              </div>
            </div>
          </div>

          ${
            state.systemInfoLoading
              ? skeletonCardsHtml(3, 'card')
              : disks.length
                ? `
                  <div class="bento-grid-3">
                    ${disks
                      .map((dk) => {
                        const healthStr = String(dk.health || dk.smart || 'UNKNOWN').toUpperCase();
                        const isPassed = healthStr === 'PASSED' || healthStr === 'OK';
                        const isWarn = !isPassed && healthStr !== 'UNKNOWN';
                        const rawType = String(dk.type || '').toLowerCase();
                        const devPath = String(dk.devpath || dk.dev || '');
                        const diskKind = devPath.includes('nvme')
                          ? 'NVMe'
                          : rawType === 'ssd'
                            ? 'SSD'
                            : rawType === 'hdd'
                              ? 'HDD'
                              : rawType ? rawType.toUpperCase() : 'DISK';
                        const wearVal = Number(dk.wearout);
                        const hasWear = Number.isFinite(wearVal) && wearVal >= 0 && wearVal <= 100 && dk.wearout !== 'N/A' && dk.wearout !== '';
                        return `
                          <article class="bento-card pve-disk-card">
                            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
                              <div style="display:flex;align-items:center;gap:9px;min-width:0;">
                                <span class="icon-tile sm tone-${isWarn ? 'danger' : isPassed ? 'ok' : 'neutral'}">${ICONS.disk}</span>
                                <div style="min-width:0;">
                                  <div class="mono truncate" style="font-size:13.5px;font-weight:700;color:var(--text-primary);">${esc(devPath || dk.name || 'disk')}</div>
                                  <div class="muted truncate" style="font-size:11.5px;margin-top:2px;" ${dk.model ? `data-rich-tip-title="磁盘型号" data-rich-tip="${esc(dk.model)}"` : ''}>${esc(dk.model || '物理硬盘')}</div>
                                </div>
                              </div>
                              ${badgeHtml(isPassed ? 'PASSED' : healthStr, isPassed ? 'ok' : isWarn ? 'danger' : 'neutral')}
                            </div>
                            <div class="tonal-panel" style="padding:10px 12px;display:flex;flex-direction:column;gap:6px;">
                              <div style="display:flex;justify-content:space-between;font-size:12px;">
                                <span class="muted">容量 / 介质</span>
                                <span class="mono" style="font-weight:600;">${esc(fmtBytes(dk.size))} · <span class="badge badge-indigo" style="padding:0 6px;font-size:10px;">${esc(diskKind)}</span></span>
                              </div>
                              ${
                                hasWear
                                  ? `
                                    <div>
                                      <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:4px;">
                                        <span class="muted">介质磨损度 (Wearout)</span>
                                        <span class="mono">${Math.round(wearVal)}%</span>
                                      </div>
                                      <div class="progress-bar">
                                        <div class="progress-fill ${wearVal >= 85 ? 'danger' : wearVal >= 65 ? 'warn' : 'ok'}" style="width:${Math.round(wearVal)}%;"></div>
                                      </div>
                                    </div>
                                  `
                                  : ''
                              }
                              ${dk.used ? `<div style="display:flex;justify-content:space-between;font-size:11px;"><span class="muted">用途</span><span class="mono">${esc(dk.used)}</span></div>` : ''}
                            </div>
                          </article>
                        `;
                      })
                      .join('')}
                  </div>
                `
                : `<section class="bento-card">${emptyStateHtml({ title: '暂无物理硬盘 SMART 数据', desc: '请确认 API Token 具备 Sys.Audit 权限' })}</section>`
          }
        </section>

        <!-- Core Services -->
        <section class="pve-core-services">
          <div class="bento-card" style="padding:18px 20px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;">
              <div>
                <div style="font-weight:700;font-size:14.5px;">核心服务状态</div>
              </div>
              <span class="badge badge-ok mono">${services.filter((s) => String(s.state || s.status).toLowerCase() === 'running').length}/${services.length} 运行中</span>
            </div>
            ${
              services.length
                ? `
                  <div class="pve-service-list">
                    ${services
                      .map((sv) => {
                        const svName = String(sv.service || sv.name || '');
                        const running = String(sv.state || sv.status || '').toLowerCase() === 'running';
                        return `
                          <div class="pve-service-row">
                            <div style="display:flex;align-items:center;gap:9px;min-width:0;">
                              <span class="pulse-dot ${running ? 'ok' : 'danger'}"></span>
                              <div style="min-width:0;">
                                <div class="mono" style="font-size:12.5px;font-weight:650;color:var(--text-primary);">${esc(svName)}</div>
                                ${sv.desc ? `<div class="muted truncate" style="font-size:11px;">${esc(sv.desc)}</div>` : ''}
                              </div>
                            </div>
                            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                              ${badgeHtml(running ? 'running' : String(sv.state || 'stopped'), running ? 'ok' : 'danger')}
                              <button type="button" class="btn btn-tonal btn-sm" data-sys-svc-restart="${esc(svName)}">重启</button>
                            </div>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
                `
                : `<div class="empty-state" style="padding:28px 12px;"><div class="empty-state-desc">暂无服务状态数据</div></div>`
            }
          </div>
        </section>
      </div>
    `;

    // Render Host RRD Charts
    renderRrdChart(pane.querySelector('#pve-sys-rrd-cpu'), rrd, 'cpuPct', {
      colorVar: '--accent',
      label: 'CPU',
      emptyText: state.hostRrdLoading ? '正在加载 CPU 趋势…' : `暂无近 ${tfLabel} CPU 采样数据`,
    });
    renderRrdChart(pane.querySelector('#pve-sys-rrd-mem'), rrd, 'memPct', {
      colorVar: '--indigo',
      label: '内存',
      emptyText: state.hostRrdLoading ? '正在加载内存趋势…' : `暂无近 ${tfLabel} 内存采样数据`,
    });

    // Bind Hero Buttons
    pane.querySelector('#btnPveOpenHostTerm')?.addEventListener('click', () => {
      openTermConsoleModal({
        node: nodeName,
        type: 'node',
        hostId: state.activeHostId,
        title: `宿主机终端 · ${nodeName}`,
      });
    });

    const triggerAptRefresh = async () => {
      if (!nodeName) return;
      try {
        const res = await apiPost(
          withHostQuery(`/api/pve/nodes/${encodeURIComponent(nodeName)}/apt/refresh`, state.activeHostId),
          state.activeHostId ? { hostId: state.activeHostId } : {}
        );
        toast('已触发宿主机 APT 软件源更新检查', 'ok');
        if (res?.upid) {
          openTaskLogDrawer({ node: nodeName, upid: res.upid, type: 'aptupdate', hostId: state.activeHostId });
        }
        setTimeout(() => {
          if (!destroyed && state.mainTab === 'system') ensureSystemTabLoaded(true);
        }, 2500);
      } catch (err) {
        toast(err?.message || '检查系统更新失败', 'danger');
      }
    };

    pane.querySelector('#btnPveAptRefresh')?.addEventListener('click', triggerAptRefresh);

    // Bind RRD Timeframe Switcher
    pane.querySelectorAll('[data-host-rrd-tf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tf = btn.getAttribute('data-host-rrd-tf') || 'hour';
        if (tf === state.hostRrdTimeframe) return;
        loadHostRrd(tf, true);
      });
    });

    // Bind Service Restart
    pane.querySelectorAll('[data-sys-svc-restart]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const svc = btn.getAttribute('data-sys-svc-restart') || '';
        if (!svc || !nodeName) return;
        const ok = await confirmAction({
          title: `重启宿主机服务「${svc}」？`,
          message:
            svc === 'pveproxy' || svc === 'pvedaemon'
              ? `重启 ${svc} 将导致 PVE Web / API 短暂中断数秒，完成后会自动恢复。确定继续吗？`
              : `确定在宿主机 ${nodeName} 上重启系统服务 ${svc} 吗？`,
          confirmLabel: '确认重启',
          danger: true,
        });
        if (!ok) return;
        try {
          const res = await apiPost(
            withHostQuery(
              `/api/pve/nodes/${encodeURIComponent(nodeName)}/services/${encodeURIComponent(svc)}/restart`,
              state.activeHostId
            ),
            state.activeHostId ? { hostId: state.activeHostId } : {}
          );
          toast(`已向服务 ${svc} 下发重启指令`, 'ok');
          if (res?.upid) {
            openTaskLogDrawer({ node: nodeName, upid: res.upid, type: 'srvrestart', id: svc, hostId: state.activeHostId });
          }
          setTimeout(() => {
            if (!destroyed && state.mainTab === 'system') ensureSystemTabLoaded(true);
          }, 1500);
        } catch (err) {
          toast(err?.message || `重启服务 ${svc} 失败`, 'danger');
        }
      });
    });

    bindRichTooltips(pane);
  }

  /* ==========================================================================
   * 10B. Tab 5 — Dedicated Independent Live Task Log Stream Pane
   * ========================================================================== */
  function renderTasksPane() {
    const pane = containerEl.querySelector('#pve-tasks-pane');
    if (!pane) return;

    const nodeName = getPrimaryNodeName();
    const allTasks = Array.isArray(state.data?.tasks) ? state.data.tasks : [];
    const isTaskRunning = (t) => !t.endtime && (!t.status || String(t.status).toLowerCase() === 'running');
    const isTaskOk = (t) => !isTaskRunning(t) && (t.ok === true || String(t.status || '').toUpperCase() === 'OK');
    const isTaskFailed = (t) => !isTaskRunning(t) && !isTaskOk(t);

    const taskCounts = {
      all: allTasks.length,
      ok: allTasks.filter(isTaskOk).length,
      failed: allTasks.filter(isTaskFailed).length,
      running: allTasks.filter(isTaskRunning).length,
    };

    const q = state.taskSearch.trim().toLowerCase();
    const filteredTasks = allTasks.filter((t) => {
      if (state.taskFilter === 'ok' && !isTaskOk(t)) return false;
      if (state.taskFilter === 'failed' && !isTaskFailed(t)) return false;
      if (state.taskFilter === 'running' && !isTaskRunning(t)) return false;
      if (!q) return true;
      const typeCode = String(t.type || '');
      const typeLabel = TASK_TYPE_LABELS[typeCode] || '';
      const hay = `${typeCode} ${typeLabel} ${t.id || ''} #${t.id || ''} ${t.node || ''} ${t.user || ''} ${t.status || ''}`.toLowerCase();
      return hay.includes(q);
    });

    pane.innerHTML = `
      <section class="bento-card" id="pve-tasks-card" style="padding:0;overflow:hidden;">
        <div class="toolbar">
          <div class="toolbar-group" style="flex:1;min-width:240px;">
            <span style="font-weight:700;font-size:14px;">实时任务日志</span>
            <div class="search-box" style="max-width:220px;">
              ${ICONS.search}
              <input id="pve-task-search" type="search" autocomplete="off" placeholder="筛选任务类型、VMID 或操作者…" value="${esc(state.taskSearch)}" />
            </div>
            <div class="filter-pills">
              ${[
                ['all', '全部'],
                ['ok', '成功'],
                ['failed', '失败'],
                ['running', '进行中'],
              ]
                .map(
                  ([k, lbl]) =>
                    `<button type="button" class="pill ${state.taskFilter === k ? 'active' : ''}" data-pve-task-filter="${k}">${esc(lbl)} <span class="count">${taskCounts[k]}</span></button>`
                )
                .join('')}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-tonal btn-sm" id="btnPveTasksRefresh">
              ${ICONS.refresh}<span>刷新任务</span>
            </button>
          </div>
        </div>

        ${
          filteredTasks.length
            ? `
              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>开始时间 / 耗时</th>
                      <th>任务类型</th>
                      <th>目标节点 / VMID</th>
                      <th>操作者</th>
                      <th>执行状态</th>
                      <th style="text-align:right;">日志</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filteredTasks
                      .map((t, idx) => {
                        const running = isTaskRunning(t);
                        const ok = isTaskOk(t);
                        const failed = isTaskFailed(t);
                        const typeCode = String(t.type || 'task');
                        const typeLabel = TASK_TYPE_LABELS[typeCode] || typeCode;
                        const statusText = running ? '进行中' : ok ? 'OK' : String(t.status || 'ERROR');
                        const rowId = String(t.upid || `${t.node || ''}-${t.starttime || ''}-${idx}`);

                        return `
                          <tr class="${failed ? 'row-danger' : ''} pve-task-row-clickable" data-row-id="${esc(rowId)}" data-task-row-idx="${idx}">
                            <td>
                              <div class="mono" style="font-size:12px;">${esc(fmtEpoch(t.starttime))}</div>
                              <div class="muted mono" style="font-size:11px;">耗时 ${esc(fmtDuration(t.starttime, t.endtime))}</div>
                            </td>
                            <td>
                              <div style="font-weight:600;color:var(--text-primary);">${esc(typeLabel)}</div>
                              <div class="muted mono" style="font-size:11px;">${esc(typeCode)}</div>
                            </td>
                            <td>
                              <div class="hn-hash-group">
                                ${t.id ? `<span class="hn-hash-label is-id is-sm pve-vmid-tag"><span class="hn-hash-mark">#</span>${esc(t.id)}</span>` : '<span class="hn-hash-label is-node is-sm">宿主机</span>'}
                                ${t.node ? `<span class="hn-hash-label is-node is-sm">${esc(t.node)}</span>` : ''}
                              </div>
                            </td>
                            <td class="mono" style="font-size:12px;color:var(--text-secondary);">${esc(t.user || '—')}</td>
                            <td>
                              ${
                                running
                                  ? `<span class="badge badge-accent"><span class="pulse-dot ping"></span><span>进行中</span></span>`
                                  : ok
                                    ? badgeHtml('成功 · OK', 'ok')
                                    : `
                                      <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                                        ${badgeHtml('执行失败', 'danger')}
                                        <span class="mono text-danger" style="font-size:11px;word-break:break-word;max-width:240px;">${esc(statusText)}</span>
                                      </div>
                                    `
                              }
                            </td>
                            <td style="text-align:right;">
                              <div style="display:inline-flex;gap:6px;align-items:center;justify-content:flex-end;flex-wrap:nowrap;">
                                ${
                                  failed
                                    ? `<button type="button" class="btn btn-primary btn-sm" data-task-ask-steward="${idx}">${STEWARD_SPARKLE_SVG}<span>交由管家排查</span></button>`
                                    : ''
                                }
                                <button type="button" class="btn btn-tonal btn-sm" data-task-open-log="${idx}">
                                  ${ICONS.doc}<span>查看日志</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        `;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>
            `
            : emptyStateHtml({
                title: '暂无匹配的任务日志',
                desc: '宿主机与虚拟机电源、快照、备份与更新任务将实时汇总于此',
              })
        }
      </section>
    `;

    const tasksCard = pane.querySelector('#pve-tasks-card');
    if (tasksCard && filteredTasks.length > 0) {
      paginateElements(tasksCard, 'tbody > tr', 'tasks-' + state.taskFilter + '-' + state.taskSearch, pageMemory, '任务日志分页');
    }

    const searchInp = pane.querySelector('#pve-task-search');
    searchInp?.addEventListener('input', (e) => {
      state.taskSearch = e.target.value;
      renderTasksPane();
      const restored = containerEl.querySelector('#pve-task-search');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });

    pane.querySelector('#btnPveTasksRefresh')?.addEventListener('click', () => {
      fetchOverview({ silent: true, showToast: true });
    });

    pane.querySelectorAll('[data-pve-task-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.taskFilter = btn.getAttribute('data-pve-task-filter') || 'all';
        renderTasksPane();
      });
    });

    const openTaskByIdx = (idx) => {
      const t = filteredTasks[idx];
      if (!t?.upid) {
        toast('该任务记录不包含可追踪的 UPID', 'warn');
        return;
      }
      openTaskLogDrawer({
        node: t.node || nodeName,
        upid: t.upid,
        type: t.type || '',
        id: t.id || '',
        hostId: t.hostId || state.activeHostId,
        status: t.status || '',
        user: t.user || '',
        starttime: t.starttime || 0,
        endtime: t.endtime || 0,
      });
    };

    pane.querySelectorAll('[data-task-ask-steward]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (btn.disabled) return;
        const idx = Number(btn.getAttribute('data-task-ask-steward'));
        const t = filteredTasks[idx];
        if (!t) return;
        const origHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = `${STEWARD_SPARKLE_SVG}<span>发起中…</span>`;
        try {
          const targetNode = t.node || nodeName;
          const taskHostId = t.hostId || state.activeHostId;
          const typeCode = String(t.type || 'task');
          const typeLabel = TASK_TYPE_LABELS[typeCode] || typeCode;
          const statusText = String(t.status || 'ERROR');
          const logExcerpt = t.upid
            ? await fetchPveTaskLogTail(targetNode, t.upid, taskHostId, 3000)
            : '';
          await launchStewardInvestigation({
            sourcePlugin: 'pve',
            title: `${typeLabel}失败${t.id ? ` (#${t.id})` : ''}`,
            summary: `PVE 后台任务「${typeLabel}」(${typeCode}) 执行失败，退出状态：${statusText}`,
            target: `${targetNode}${t.id ? ` / #${t.id}` : ''}`,
            errorText: statusText,
            logExcerpt,
            metadata: {
              节点: targetNode,
              实例ID: t.id ? `#${t.id}` : '宿主机任务',
              任务类型: `${typeLabel} (${typeCode})`,
              操作者: t.user || '—',
              开始时间: fmtEpoch(t.starttime),
              耗时: fmtDuration(t.starttime, t.endtime),
              UPID: t.upid || '—',
            },
            ctx,
          });
        } finally {
          if (document.body.contains(btn)) {
            btn.disabled = false;
            btn.innerHTML = origHtml;
          }
        }
      });
    });

    pane.querySelectorAll('[data-task-open-log]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTaskByIdx(Number(btn.getAttribute('data-task-open-log')));
      });
    });

    pane.querySelectorAll('[data-task-row-idx]').forEach((tr) => {
      tr.addEventListener('click', (e) => {
        if (e.target?.closest?.('[data-task-ask-steward], [data-task-open-log]')) return;
        openTaskByIdx(Number(tr.getAttribute('data-task-row-idx')));
      });
    });
  }

  /* ==========================================================================
   * 11. Multi-PVE Host Connection & API Token Config Drawer
   * ========================================================================== */
  async function openHostConfigDrawer(initialEditId = null) {
    await fetchHostsSilent();

    let editingId = initialEditId && initialEditId !== '__new__' ? String(initialEditId) : null;
    let testResult = null;
    let testing = false;
    let saving = false;

    const getEditingHost = () => (editingId ? state.hosts.find((h) => h.id === editingId) || null : null);

    const bodyEl = openDrawer({
      title: 'PVE 节点连接配置',
      width: 630,
      contentHtml: `<div id="pve-host-drawer-root"></div>`,
    });

    function renderDrawerContent() {
      const root = bodyEl?.querySelector('#pve-host-drawer-root');
      if (!root) return;

      const curEdit = getEditingHost();
      const isEditMode = Boolean(curEdit);

      root.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:20px;">
          <div class="mesh-inset-group">
            <div class="mesh-inset-header">
              <span class="mesh-inset-title">已配置的 PVE 主机 (${state.hosts.length})</span>
              ${
                isEditMode
                  ? `<button type="button" class="btn btn-tonal btn-sm" id="btnPveHostNewMode">${ICONS.plus}<span>切换为新增主机</span></button>`
                  : ''
              }
            </div>

            ${
              state.hosts.length
                ? `
                  <div class="pve-host-list">
                    ${state.hosts
                      .map((h) => {
                        const isActive = h.id === state.activeHostId;
                        const isEditing = h.id === editingId;
                        return `
                          <div class="pve-host-list-card ${isActive ? 'is-active' : ''} ${isEditing ? 'is-editing' : ''}">
                            <div class="pve-host-card-top">
                              <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;">
                                <span class="pulse-dot ${h.status === 'error' ? 'danger' : 'ok'}"></span>
                                <span style="font-weight:700;font-size:13.5px;color:var(--text-primary);">${esc(h.name)}</span>
                                ${isActive ? badgeHtml('当前使用', 'accent') : ''}
                                ${h.tlsInsecure ? badgeHtml('允许自签证书', 'warn') : badgeHtml('严格 TLS', 'ok')}
                                ${h.source === 'env' ? badgeHtml('环境变量', 'neutral') : ''}
                              </div>
                              <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                                ${
                                  !isActive
                                    ? `<button type="button" class="btn btn-tonal btn-sm" data-host-use="${esc(h.id)}">切换</button>`
                                    : ''
                                }
                                <button type="button" class="btn btn-tonal btn-sm" data-host-test="${esc(h.id)}">测试</button>
                                ${
                                  !h.readOnly
                                    ? `<button type="button" class="btn btn-tonal btn-sm" data-host-edit="${esc(h.id)}">编辑</button>
                                       <button type="button" class="btn btn-danger btn-sm" data-host-del="${esc(h.id)}">删除</button>`
                                    : ''
                                }
                              </div>
                            </div>
                            <div class="pve-host-card-meta mono">
                              <span>API: ${esc(h.apiUrl || '—')}</span>
                              <span>Token: ${esc(h.tokenMasked || (h.hasToken ? '已配置（已脱敏）' : '未配置'))}</span>
                            </div>
                            ${
                              h.protectedVmids.length
                                ? `<div class="chip-row" style="margin-top:6px;">
                                     <span class="muted" style="font-size:11px;">核心保护锁：</span>
                                     ${h.protectedVmids.map((id) => `<span class="hn-hash-label is-danger is-sm"><span class="hn-hash-mark">#</span>${esc(id)}</span>`).join('')}
                                   </div>`
                                : ''
                            }
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
                `
                : `
                  <div class="tonal-panel" style="text-align:center;padding:18px;">
                    <div style="font-weight:600;color:var(--text-primary);font-size:13px;">尚未添加 PVE 管理主机</div>
                    <div class="muted" style="font-size:12px;margin-top:4px;">请在下方填写您的 Proxmox VE API 地址与 API Token 并测试连接</div>
                  </div>
                `
            }
          </div>

          <div class="bento-card" style="padding:18px;border-radius:18px;box-shadow:var(--shadow-xs);">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;">
              <div>
                <div style="font-size:14.5px;font-weight:700;color:var(--text-primary);">
                  ${isEditMode ? `编辑 PVE 主机 · ${esc(curEdit.name)}` : '新增 PVE 主机'}
                </div>
              </div>
              ${
                isEditMode
                  ? `<button type="button" class="btn btn-ghost btn-sm" id="btnPveCancelEdit">取消编辑</button>`
                  : ''
              }
            </div>

            <form id="pveHostForm" class="form-grid">
              <div class="field">
                <label for="pveFormName"><span>节点显示名称 *</span></label>
                <input id="pveFormName" type="text" required placeholder="例如：主力 PVE / 实验室 PVE" value="${esc(curEdit?.name || '')}" />
              </div>

              <div class="field">
                <label for="pveFormApiUrl"><span>PVE API 地址 *</span></label>
                <input id="pveFormApiUrl" type="url" required placeholder="https://10.0.0.10:8006" value="${esc(curEdit?.apiUrl || '')}" />
              </div>

              <div class="field field-full">
                <label for="pveFormToken">
                  <span>API Token 授权密钥 ${isEditMode ? '（留空保持不变）' : '*'}</span>
                  <span class="hint mono">USER@REALM!TOKENID=SECRET</span>
                </label>
                <input
                  id="pveFormToken"
                  type="password"
                  autocomplete="new-password"
                  ${isEditMode ? '' : 'required'}
                  placeholder="${isEditMode ? '留空表示保持当前已保存的密钥不变' : 'user@pam!homenet=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'}"
                />
              </div>

              <div class="field field-full">
                <details class="details-fold">
                  <summary>
                    <span>Proxmox VE 推荐角色授权指引（pveum）</span>
                    <span class="muted" style="font-size:11px;">点击展开</span>
                  </summary>
                  <div>
                    <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;line-height:1.55;">
                      建议取消勾选「Privilege Separation」或为独立 Token 创建 HomeNetHub 角色：
                    </div>
                    <div class="code-block" style="font-size:11.5px;">${esc(PVE_ACL_EXAMPLE)}</div>
                    <div style="margin-top:8px;display:flex;justify-content:flex-end;">
                      <button type="button" class="btn btn-tonal btn-sm" id="btnPveFormCopyAcl">${ICONS.copy}<span>复制命令</span></button>
                    </div>
                  </div>
                </details>
              </div>

              <div class="field field-full">
                <div class="field-inline">
                  <div>
                    <div style="font-size:12.5px;font-weight:600;color:var(--text-primary);">允许自签 / 不安全 TLS 证书</div>
                    <div class="muted" style="font-size:11.5px;margin-top:2px;">仅作用于此 PVE 主机 API、VNC 与终端代理连接</div>
                  </div>
                  <label class="switch">
                    <input type="checkbox" id="pveFormTlsInsecure" ${curEdit ? (curEdit.tlsInsecure ? 'checked' : '') : 'checked'} />
                    <span class="switch-thumb"></span>
                  </label>
                </div>
              </div>

              <div class="field field-full">
                <label for="pveFormPublicUrl">
                  <span>原生 PVE Web 入口（可选）</span>
                  <span class="hint">用于顶部「PVE 原生面板 ↗」外链</span>
                </label>
                <input id="pveFormPublicUrl" type="url" placeholder="https://pve.example.com:8006" value="${esc(curEdit?.publicUrl || '')}" />
              </div>

              <div class="field">
                <label for="pveFormProtected">
                  <span>核心保护 VMIDs</span>
                  <span class="hint">逗号分隔，防误关机</span>
                </label>
                <input id="pveFormProtected" type="text" placeholder="100, 101" value="${esc(formatProtectedVmids(curEdit?.protectedVmids))}" />
              </div>

              <div class="field">
                <label for="pveFormIpMap">
                  <span>VM IP 静态映射（可选）</span>
                  <span class="hint">无 Guest Agent 时展示</span>
                </label>
                <input id="pveFormIpMap" type="text" placeholder="100=10.0.0.2, 101=10.0.0.11" value="${esc(formatVmIpMap(curEdit?.vmIpMap))}" />
              </div>

              <div class="field field-full" id="pveHostTestResultHost"></div>

              <div class="field field-full" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:4px;">
                <button type="button" class="btn btn-accent-outline" id="btnPveTestConn" ${testing ? 'disabled' : ''}>
                  ${testing ? ICONS.spinner : ICONS.bolt}
                  <span>${testing ? '正在检测连接与权限…' : '测试连接并检测权限'}</span>
                </button>
                <button type="submit" class="btn btn-primary" id="btnPveSaveHost" ${saving ? 'disabled' : ''}>
                  ${saving ? ICONS.spinner : ICONS.check}
                  <span>${saving ? '保存中…' : isEditMode ? '更新配置' : '保存配置'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      `;

      renderTestResultPanel(root);
      bindHostDrawerEvents(root);
    }

    function renderTestResultPanel(root) {
      const host = root.querySelector('#pveHostTestResultHost');
      if (!host) return;
      if (!testResult) {
        host.innerHTML = '';
        return;
      }

      if (!testResult.ok) {
        host.innerHTML = `
          <div class="pve-test-card is-error">
            <div style="display:flex;align-items:center;gap:8px;font-weight:700;color:var(--danger-text);">
              ${ICONS.x}<span>连接测试失败</span>
            </div>
            <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">${esc(testResult.error || '无法连接到目标 PVE API')}</div>
          </div>
        `;
        return;
      }

      const caps = testResult.capabilities || {};
      const capItems = [
        { key: 'canAudit', label: 'VM.Audit', desc: '监控与审计', ok: caps.canAudit !== false },
        { key: 'canPower', label: 'VM.PowerMgmt', desc: '电源控制', ok: Boolean(caps.canPower) },
        { key: 'canSnapshot', label: 'VM.Snapshot', desc: '快照管理', ok: Boolean(caps.canSnapshot) },
        { key: 'canConsole', label: 'VM.Console', desc: 'VNC / Web 终端', ok: Boolean(caps.canConsole) },
        { key: 'canConfig', label: 'VM.Config.*', desc: '配置与扩容', ok: Boolean(caps.canConfig) },
        { key: 'canBackup', label: 'VM.Backup', desc: '备份与还原', ok: Boolean(caps.canBackup ?? caps.canSnapshot) },
      ];

      host.innerHTML = `
        <div class="pve-test-card is-ok">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:8px;font-weight:700;color:var(--ok-text);">
              ${ICONS.check}
              <span>连接成功${testResult.version ? ` · PVE ${esc(testResult.version)}` : ''}</span>
            </div>
            <div class="mono muted" style="font-size:11px;">
              ${testResult.nodeCount ? `${esc(testResult.nodeCount)} 节点` : ''}${testResult.latencyMs ? ` · ${esc(testResult.latencyMs)} ms` : ''}
            </div>
          </div>
          <div class="pve-cap-grid">
            ${capItems
              .map(
                (c) => `
                  <div class="pve-cap-cell ${c.ok ? 'is-ok' : 'is-miss'}">
                    <span class="pve-cap-icon">${c.ok ? ICONS.check : ICONS.x}</span>
                    <div>
                      <div class="mono" style="font-size:11.5px;font-weight:700;">${esc(c.label)}</div>
                      <div style="font-size:10.5px;opacity:0.85;">${esc(c.desc)}</div>
                    </div>
                  </div>
                `
              )
              .join('')}
          </div>
        </div>
      `;
    }

    function readFormPayload(root) {
      const name = (root.querySelector('#pveFormName')?.value || '').trim();
      const url = (root.querySelector('#pveFormApiUrl')?.value || '').trim();
      const apiToken = (root.querySelector('#pveFormToken')?.value || '').trim();
      const tlsInsecure = Boolean(root.querySelector('#pveFormTlsInsecure')?.checked);
      const publicUrl = (root.querySelector('#pveFormPublicUrl')?.value || '').trim();
      const protectedVmids = parseProtectedVmidsInput(root.querySelector('#pveFormProtected')?.value || '');
      const vmIpHints = parseVmIpMapInput(root.querySelector('#pveFormIpMap')?.value || '');

      return {
        name,
        url,
        ...(apiToken ? { apiToken } : {}),
        tlsInsecure,
        publicUrl,
        protectedVmids,
        vmIpHints,
        ...(editingId ? { id: editingId } : {}),
      };
    }

    async function runHostTest(payload, root) {
      testing = true;
      const btn = root.querySelector('#btnPveTestConn');
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = `${ICONS.spinner}<span>正在检测连接与权限…</span>`;
      }
      try {
        const res = await apiPost('/api/pve/hosts/test', {
          id: payload.id || '',
          url: payload.url || '',
          apiToken: payload.apiToken || '',
          tlsInsecure: payload.tlsInsecure,
        });
        testResult = {
          ok: res?.ok !== false,
          version: formatPveVersion(res?.version),
          nodeCount: res?.nodeCount ?? (Array.isArray(res?.nodes) ? res.nodes.length : 0),
          latencyMs: res?.latencyMs || null,
          capabilities: res?.capabilities || {},
          error: res?.error || res?.message || '',
        };
        toast(testResult.ok ? 'PVE 连接与权限矩阵检测完成' : testResult.error || '连接失败', testResult.ok ? 'ok' : 'danger');
      } catch (err) {
        testResult = { ok: false, error: err?.message || '连接测试失败' };
        toast(testResult.error, 'danger');
      } finally {
        testing = false;
        renderTestResultPanel(root);
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = `${ICONS.bolt}<span>测试连接并检测权限</span>`;
        }
      }
    }

    function bindHostDrawerEvents(root) {
      root.querySelector('#btnPveHostNewMode')?.addEventListener('click', () => {
        editingId = null;
        testResult = null;
        renderDrawerContent();
      });

      root.querySelector('#btnPveCancelEdit')?.addEventListener('click', () => {
        editingId = null;
        testResult = null;
        renderDrawerContent();
      });

      root.querySelector('#btnPveFormCopyAcl')?.addEventListener('click', () => {
        copyText(PVE_ACL_EXAMPLE, '已复制 PVE 推荐角色授权命令');
      });

      root.querySelectorAll('[data-host-use]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-host-use') || '';
          if (!id) return;
          state.activeHostId = id;
          localStorage.setItem(STORAGE_ACTIVE_HOST, id);
          resetPerHostCaches();
          closeDrawer(false);
          await fetchOverview({ silent: true, showToast: true });
        });
      });

      root.querySelectorAll('[data-host-edit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          editingId = btn.getAttribute('data-host-edit') || null;
          testResult = null;
          renderDrawerContent();
        });
      });

      root.querySelectorAll('[data-host-test]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-host-test') || '';
          const h = state.hosts.find((item) => item.id === id);
          if (!h) return;
          editingId = h.id;
          testResult = null;
          renderDrawerContent();
          const freshRoot = bodyEl?.querySelector('#pve-host-drawer-root');
          if (freshRoot) {
            await runHostTest({ id: h.id, url: h.apiUrl, tlsInsecure: h.tlsInsecure }, freshRoot);
          }
        });
      });

      root.querySelectorAll('[data-host-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-host-del') || '';
          const h = state.hosts.find((item) => item.id === id);
          if (!h) return;
          const ok = await confirmAction({
            title: `移除 PVE 主机「${h.name}」？`,
            message: '仅从 Kuro Hub 移除该连接配置与密钥，不会影响 Proxmox VE 宿主机上的任何虚拟机。',
            confirmLabel: '确认移除',
            danger: true,
          });
          if (!ok) return;
          try {
            await apiDelete(`/api/pve/hosts/${encodeURIComponent(id)}`);
            toast(`已移除 PVE 主机「${h.name}」`, 'ok');
            if (editingId === id) editingId = null;
            if (state.activeHostId === id) {
              state.activeHostId = '';
              localStorage.removeItem(STORAGE_ACTIVE_HOST);
              resetPerHostCaches();
            }
            await fetchHostsSilent();
            renderDrawerContent();
            fetchOverview({ silent: true });
          } catch (err) {
            toast(err?.message || '删除 PVE 主机失败', 'danger');
          }
        });
      });

      root.querySelector('#btnPveTestConn')?.addEventListener('click', async () => {
        const payload = readFormPayload(root);
        if (!payload.url) {
          toast('请先填写 PVE API 地址', 'warn');
          return;
        }
        if (!editingId && !payload.apiToken) {
          toast('请先填写 API Token 授权密钥', 'warn');
          return;
        }
        await runHostTest(payload, root);
      });

      root.querySelector('#pveHostForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = readFormPayload(root);
        if (!payload.name || !payload.url) {
          toast('请填写节点显示名称和 PVE API 地址', 'warn');
          return;
        }
        if (!safeUrl(payload.url)) {
          toast('PVE API 地址格式无效，需以 http:// 或 https:// 开头', 'warn');
          return;
        }
        if (payload.publicUrl && !safeUrl(payload.publicUrl)) {
          toast('原生 PVE Web 入口格式无效，需以 http:// 或 https:// 开头', 'warn');
          return;
        }
        if (!editingId && !payload.apiToken) {
          toast('新增 PVE 主机时必须填写 API Token 授权密钥', 'warn');
          return;
        }

        saving = true;
        const saveBtn = root.querySelector('#btnPveSaveHost');
        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.innerHTML = `${ICONS.spinner}<span>保存中…</span>`;
        }

        try {
          let saved;
          if (editingId) {
            saved = await apiPatch(`/api/pve/hosts/${encodeURIComponent(editingId)}`, payload);
            toast(`已更新 PVE 主机「${payload.name}」配置`, 'ok');
          } else {
            saved = await apiPost('/api/pve/hosts', payload);
            const newId = saved?.host?.id || saved?.id || '';
            if (newId) {
              state.activeHostId = String(newId);
              localStorage.setItem(STORAGE_ACTIVE_HOST, state.activeHostId);
              resetPerHostCaches();
            }
            toast(`已添加 PVE 主机「${payload.name}」`, 'ok');
          }
          editingId = null;
          testResult = null;
          await fetchHostsSilent();
          renderDrawerContent();
          await fetchOverview({ silent: true });
        } catch (err) {
          toast(err?.message || '保存 PVE 主机配置失败', 'danger');
        } finally {
          saving = false;
          if (saveBtn && document.body.contains(saveBtn)) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = `${ICONS.check}<span>${editingId ? '更新配置' : '保存配置'}</span>`;
          }
        }
      });
    }

    renderDrawerContent();
  }

  /* ==========================================================================
   * Global Listeners & View Unmount Cleanup
   * ========================================================================== */
  const onThemeChange = () => {
    if (destroyed || !shellMounted) return;
    if (state.mainTab === 'system') {
      const rrd = Array.isArray(state.hostRrdData) && state.hostRrdData.length
        ? state.hostRrdData
        : Array.isArray(state.data?.rrd)
          ? state.data.rrd
          : [];
      renderRrdChart(containerEl.querySelector('#pve-sys-rrd-cpu'), rrd, 'cpuPct', { colorVar: '--accent', label: 'CPU' });
      renderRrdChart(containerEl.querySelector('#pve-sys-rrd-mem'), rrd, 'memPct', { colorVar: '--indigo', label: '内存' });
    }
  };
  const onOpenHostsEvent = () => {
    if (!destroyed) openHostConfigDrawer();
  };

  window.addEventListener('homenet:theme-change', onThemeChange);
  window.addEventListener('homenet:pve-open-hosts', onOpenHostsEvent);

  const viewRuntimeHandle = {
    getData: () => state.data,
    getActiveHostId: () => state.activeHostId,
    getCaps: () => getCaps(),
    getPrimaryNodeName: () => getPrimaryNodeName(),
    refreshSilent: () => {
      if (!destroyed) fetchOverview({ silent: true });
    },
  };
  getPveConsoleRuntime().activeView = viewRuntimeHandle;

  const polling = createPollingLoop({
    request: () => fetchOverview({silent:true, automatic:true}),
    visibilityTarget: document,
    isVisible: () => document.visibilityState !== 'hidden',
  });
  await fetchOverview({ silent: false });
  if (!destroyed) {
    polling.start();
    // Consume cross-view pending navigation action if queued via client-action-bridge
    const pendingNav = consumePendingAction('pve');
    if (pendingNav) {
      const validTabs = ['guests', 'storage', 'backups', 'system', 'tasks'];
      if (pendingNav.tab && validTabs.includes(pendingNav.tab) && state.mainTab !== pendingNav.tab) {
        state.mainTab = pendingNav.tab;
        renderAll();
      }
      if (pendingNav.query) {
        state.search = String(pendingNav.query);
        if (state.mainTab === 'guests') renderGuestsStage();
      }
      if (pendingNav.targetId) {
        const targetVmFromPending = getVms().find((v) => String(v.vmid) === String(pendingNav.targetId));
        if (targetVmFromPending) openGuestDetailDrawer(targetVmFromPending, 'overview');
      }
    }
    // Consume one-shot deep-link intent from Home PVE card or VNC button
    let intent = null;
    try {
      const raw = sessionStorage.getItem('homenet.pveIntent');
      if (raw) {
        sessionStorage.removeItem('homenet.pveIntent');
        const parsed = JSON.parse(raw);
        if (parsed && (!parsed.ts || Date.now() - Number(parsed.ts) < 15000)) {
          intent = parsed;
        }
      }
    } catch {}
    if (!intent && ctx?.params?.vmid) {
      intent = {
        action: ctx.params.openConsole ? 'console' : 'detail',
        vmid: ctx.params.vmid,
      };
    }
    if (intent && intent.vmid != null) {
      const targetVm = getVms().find((v) => String(v.vmid) === String(intent.vmid));
      if (targetVm) {
        if (intent.action === 'console') {
          if (targetVm.type === 'lxc') {
            openTermConsoleModal({
              node: targetVm.node,
              type: 'lxc',
              vmid: targetVm.vmid,
              hostId: targetVm.hostId || state.activeHostId,
              title: `#${targetVm.vmid} ${targetVm.name || 'LXC'} · 容器终端`,
            });
          } else {
            openVncConsoleModal(targetVm);
          }
        } else {
          openGuestDetailDrawer(targetVm, 'overview');
        }
      }
    }
  }

  return () => {
    destroyed = true;
    const rt = getPveConsoleRuntime();
    if (rt.activeView === viewRuntimeHandle) {
      rt.activeView = null;
    }
    polling.stop();
    overviewQueue.stop();
    clearTimeout(searchTimer);
    stopTaskLogPolling();
    closeActiveVnc();
    closeActiveTerm();
    hideRichTooltip();
    window.removeEventListener('homenet:theme-change', onThemeChange);
    window.removeEventListener('homenet:pve-open-hosts', onOpenHostsEvent);
    if (typeof segCleanup === 'function') {
      segCleanup();
      segCleanup = null;
    }
  };
}

// Auto-register PVE client action handlers on module load
registerClientActionHandler('pve.open_vnc', (action) => openPveVncByTarget(action?.params || {}));
registerClientActionHandler('pve.open_terminal', (action) => openPveTerminalByTarget(action?.params || {}));
registerClientActionHandler('pve.guest_power', (action) => executePveGuestPowerByTarget(action?.params || {}));
