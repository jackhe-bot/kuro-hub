import {spawn} from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { isValidHttpUrl } from '../http-utils.mjs';
import { applyGuestTelemetry } from './pve-metrics.mjs';
import { validateGuestRename } from './pve-guest-name.mjs';
import { createTelemetryCache } from './pve-telemetry-cache.mjs';

const NODE_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const VALID_TYPES = new Set(['qemu', 'lxc']);
const VALID_POWER_ACTIONS = new Set([
  'start',
  'shutdown',
  'stop',
  'reboot',
  'reset',
  'suspend',
  'resume',
]);
const DESTRUCTIVE_POWER_ACTIONS = new Set([
  'shutdown',
  'stop',
  'reboot',
  'reset',
  'suspend',
]);
const SNAPNAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const VALID_RRD_TIMEFRAMES = new Set(['hour', 'day', 'week', 'month']);
const STORAGE_ID_RE = /^[a-zA-Z][a-zA-Z0-9._-]{0,31}$/;
const GUEST_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/;
const DISK_KEY_RE = /^(scsi|virtio|sata|ide|mp)\d+$|^rootfs$/;
const RESIZE_INCREMENT_RE = /^\+(\d{1,4})([GM])$/i;
const BRIDGE_RE = /^[a-zA-Z0-9._-]{1,32}$/;
const TAGS_RE = /^[a-zA-Z0-9._;-]{1,200}$/;
const ISO_VOLID_RE = /^[a-zA-Z][a-zA-Z0-9._-]{0,31}:iso\/[a-zA-Z0-9._\-() +]{1,180}\.iso$/i;
const BACKUP_VOLID_RE = /^[a-zA-Z][a-zA-Z0-9._-]{0,31}:backup\/[a-zA-Z0-9._\-+@:\/]{1,200}$/;
const VALID_STORAGE_TYPES = new Set(['cifs', 'nfs', 'pbs', 'dir']);
const VALID_STORAGE_CONTENTS = new Set(['images', 'rootdir', 'vztmpl', 'iso', 'backup', 'snippets', 'import']);
const VALID_CONTENT_FILTERS = new Set(['iso', 'vztmpl', 'backup', 'images', 'rootdir', 'snippets']);
const VALID_DOWNLOAD_CONTENTS = new Set(['iso', 'vztmpl']);
const VALID_SMB_VERSIONS = new Set(['default', '2.0', '2.1', '3', '3.0', '3.11']);
const VALID_BACKUP_MODES = new Set(['snapshot', 'suspend', 'stop']);
const VALID_BACKUP_COMPRESS = new Set(['zstd', 'gzip', 'lzo', '0']);
const VALID_CHECKSUM_ALGOS = new Set(['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512']);
const SERVER_HOST_RE = /^[a-zA-Z0-9._:\[\]-]{1,128}$/;
const CIFS_SHARE_RE = /^[a-zA-Z0-9._\- $]{1,128}$/;
const DATASTORE_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const FILENAME_RE = /^[a-zA-Z0-9._-]{1,180}$/;
const UPID_RE = /^UPID:[a-zA-Z0-9._:!@/-]{8,240}$/;
const BACKUP_JOB_ID_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
const SCHEDULE_RE = /^[a-zA-Z0-9:*.,\/\- ]{1,64}$/;
const CORE_SERVICES = ['pveproxy', 'pvedaemon', 'pvestatd', 'pve-cluster', 'sshd', 'cron', 'corosync'];
const CORE_SERVICE_SET = new Set(CORE_SERVICES);
const BUILTIN_STORAGES = new Set(['local', 'local-lvm']);
const PVE_TIMEOUT_MS = 6000;

function emptyCapabilities() {
  return {
    canAudit: false,
    canRename: false,
    canPower: false,
    canSnapshot: false,
    canConsole: false,
    canConfig: false,
    canBackup: false,
    canStorage: false,
    canSysModify: false,
    canSysConsole: false,
    canAllocate: false,
  };
}

function createHttpError(statusCode, message, { errorCode = null, extra = null } = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (errorCode) err.errorCode = errorCode;
  if (extra) err.extra = extra;
  return err;
}

export function validateNodeName(rawNode) {
  const node = String(rawNode ?? '').trim();
  if (!NODE_RE.test(node)) {
    throw createHttpError(400, 'Invalid PVE node name');
  }
  return node;
}

export function validateGuestType(rawType) {
  const type = String(rawType ?? '').trim().toLowerCase();
  if (!VALID_TYPES.has(type)) {
    throw createHttpError(400, 'Invalid PVE guest type (must be qemu or lxc)');
  }
  return type;
}

export function validateVmid(rawVmid) {
  const str = String(rawVmid ?? '').trim();
  if (!/^\d+$/.test(str)) {
    throw createHttpError(400, 'Invalid VMID (must be an integer between 100 and 999999999)');
  }
  const n = Number.parseInt(str, 10);
  if (!Number.isInteger(n) || n < 100 || n > 999999999) {
    throw createHttpError(400, 'Invalid VMID (must be an integer between 100 and 999999999)');
  }
  return n;
}

export function validatePowerAction(rawAction) {
  const action = String(rawAction ?? '').trim().toLowerCase();
  if (!VALID_POWER_ACTIONS.has(action)) {
    throw createHttpError(400, `Invalid power action: ${action || '(empty)'}`);
  }
  return action;
}

export function validateSnapname(rawSnapname) {
  const snapname = String(rawSnapname ?? '').trim();
  if (!SNAPNAME_RE.test(snapname)) {
    throw createHttpError(
      400,
      'Invalid snapshot name (must start with a letter and contain 1-40 letters, digits, _ or -)'
    );
  }
  return snapname;
}

export function validateTimeframe(rawTimeframe) {
  const tf = String(rawTimeframe ?? '').trim().toLowerCase() || 'hour';
  if (!VALID_RRD_TIMEFRAMES.has(tf)) {
    throw createHttpError(400, 'Invalid timeframe (must be hour, day, week, or month)');
  }
  return tf;
}

export function validateStorageId(rawStorage) {
  const storage = String(rawStorage ?? '').trim();
  if (!STORAGE_ID_RE.test(storage)) {
    throw createHttpError(400, 'Invalid storage ID');
  }
  return storage;
}

export function validateUpid(rawUpid) {
  const upid = String(rawUpid ?? '').trim();
  if (!UPID_RE.test(upid)) {
    throw createHttpError(400, 'Invalid PVE task UPID');
  }
  return upid;
}

function validateUnixAbsPath(rawPath, label = 'path') {
  const val = String(rawPath ?? '').trim();
  if (!val || !val.startsWith('/') || val.length > 255 || val.includes('..') || /[\x00-\x1f\x7f]/.test(val)) {
    throw createHttpError(400, `Invalid ${label} (must be an absolute path without '..' or control characters)`);
  }
  return val;
}

function validateStorageContentList(rawContent) {
  const raw = Array.isArray(rawContent) ? rawContent.join(',') : String(rawContent ?? '');
  const parts = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw createHttpError(400, 'Storage content list must contain at least one valid type');
  }
  const unique = [];
  for (const item of parts) {
    if (!VALID_STORAGE_CONTENTS.has(item)) {
      throw createHttpError(400, `Unsupported storage content type: ${item}`);
    }
    if (!unique.includes(item)) unique.push(item);
  }
  return unique.join(',');
}

function sanitizeDescription(raw, maxLen = 1024) {
  return String(raw ?? '')
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
    .slice(0, maxLen);
}

function formatRrdLabel(unixSec, timeframe = 'hour') {
  const dt = new Date(Number(unixSec || 0) * 1000);
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  if (timeframe === 'month') return `${mm}-${dd}`;
  if (timeframe === 'week') return `${mm}-${dd} ${hh}:${min}`;
  return `${hh}:${min}`;
}

function parsePruneBackups(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  const out = {};
  for (const part of String(raw).split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const k = part.slice(0, eq).trim();
      const v = Number(part.slice(eq + 1).trim());
      if (k && Number.isFinite(v)) out[k] = v;
    }
  }
  return out;
}

function updateNetConfigString(rawNet, { bridge, disconnect, tag, isQemu = true } = {}) {
  const entries = [];
  for (const part of String(rawNet || '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      entries.push([trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim()]);
    } else {
      entries.push([trimmed, null]);
    }
  }

  const setKey = (key, val) => {
    const idx = entries.findIndex(([k]) => k === key);
    if (idx >= 0) {
      entries[idx][1] = val;
    } else {
      entries.push([key, val]);
    }
  };
  const delKey = (key) => {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i][0] === key) entries.splice(i, 1);
    }
  };

  if (bridge !== undefined) {
    setKey('bridge', bridge);
  }
  if (disconnect !== undefined) {
    if (isQemu && disconnect) {
      setKey('link_down', '1');
    } else {
      delKey('link_down');
    }
  }
  if (tag !== undefined) {
    if (tag === '' || tag === null) {
      delKey('tag');
    } else {
      setKey('tag', String(tag));
    }
  }

  return entries.map(([k, v]) => (v === null ? k : `${k}=${v}`)).join(',');
}

function addDiskSizeString(rawSize, addAmount, addUnit) {
  const addMb = addUnit === 'G' ? addAmount * 1024 : addAmount;
  let curMb = 0;
  const m = String(rawSize || '').trim().match(/^(\d+(?:\.\d+)?)([KMGT])$/i);
  if (m) {
    const val = Number(m[1]);
    const u = m[2].toUpperCase();
    if (u === 'K') curMb = Math.round(val / 1024);
    else if (u === 'M') curMb = Math.round(val);
    else if (u === 'G') curMb = Math.round(val * 1024);
    else if (u === 'T') curMb = Math.round(val * 1024 * 1024);
  }
  const totalMb = curMb + addMb;
  const formatted = totalMb % 1024 === 0 ? `${totalMb / 1024}G` : `${totalMb}M`;
  return { formatted, deltaBytes: addMb * 1024 * 1024 };
}

export function parseCapabilities(permsData, vmid = null) {
  if (!permsData || typeof permsData !== 'object') {
    return emptyCapabilities();
  }

  const checkPaths = (priv) => {
    if (permsData['/']?.[priv]) return true;
    if (permsData['/vms']?.[priv]) return true;
    if (vmid !== null && vmid !== undefined) {
      if (permsData[`/vms/${vmid}`]?.[priv]) return true;
      return false;
    }
    for (const [p, map] of Object.entries(permsData)) {
      if (p.startsWith('/vms/') && map && map[priv]) {
        return true;
      }
    }
    return false;
  };

  const canAudit = Boolean(
    permsData['/']?.['Sys.Audit'] ||
      permsData['/']?.['VM.Audit'] ||
      permsData['/nodes']?.['Sys.Audit'] ||
      checkPaths('VM.Audit')
  );
  const canRename = checkPaths('VM.Config.Options');
  const canPower = checkPaths('VM.PowerMgmt');
  const canSnapshot = checkPaths('VM.Snapshot');
  const canConsole = checkPaths('VM.Console');
  const canConfig =
    checkPaths('VM.Config.CPU') ||
    checkPaths('VM.Config.Memory') ||
    checkPaths('VM.Config.Disk') ||
    checkPaths('VM.Config.Options');
  const canBackup =
    checkPaths('VM.Backup') ||
    Boolean(permsData['/']?.['Datastore.AllocateSpace']) ||
    Boolean(permsData['/storage']?.['Datastore.AllocateSpace']);
  const canStorage = Boolean(
    permsData['/']?.['Datastore.Allocate'] || permsData['/storage']?.['Datastore.Allocate']
  );
  const canSysModify = Boolean(
    permsData['/']?.['Sys.Modify'] || permsData['/nodes']?.['Sys.Modify']
  );
  const canSysConsole = Boolean(
    permsData['/']?.['Sys.Console'] || permsData['/nodes']?.['Sys.Console']
  );
  const canAllocate = checkPaths('VM.Allocate') || checkPaths('VM.Clone');

  return {
    canAudit,
    canRename,
    canPower,
    canSnapshot,
    canConsole,
    canConfig,
    canBackup,
    canStorage,
    canSysModify,
    canSysConsole,
    canAllocate,
  };
}

function round1(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

function parseGuestConfig(rawConfig = {}, type = 'qemu') {
  const disks = [];
  const networks = [];
  const pciDevices = [];

  const diskKeyRe = /^(scsi|virtio|ide|sata|efidisk|tpmstate|mp)\d+$|^rootfs$/;
  const netKeyRe = /^net\d+$/;
  const pciKeyRe = /^hostpci\d+$/;

  for (const [key, rawVal] of Object.entries(rawConfig || {})) {
    const val = String(rawVal ?? '');
    if (diskKeyRe.test(key)) {
      const parts = val.split(',');
      const volume = parts[0] || '';
      const opts = {};
      for (const p of parts.slice(1)) {
        const eq = p.indexOf('=');
        if (eq > 0) opts[p.slice(0, eq).trim()] = p.slice(eq + 1).trim();
      }
      disks.push({
        key,
        volume,
        size: opts.size || '',
        media: opts.media || 'disk',
        mountPoint: opts.mp || (key === 'rootfs' ? '/' : ''),
        raw: val,
      });
    } else if (netKeyRe.test(key)) {
      const parts = val.split(',');
      const opts = {};
      let model = '';
      let mac = '';
      for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq > 0) {
          const k = p.slice(0, eq).trim();
          const v = p.slice(eq + 1).trim();
          if (['virtio', 'e1000', 'rtl8139', 'vmxnet3'].includes(k.toLowerCase())) {
            model = k;
            mac = v;
          } else {
            opts[k] = v;
          }
        }
      }
      if (!mac && opts.hwaddr) mac = opts.hwaddr;
      networks.push({
        key,
        name: opts.name || key,
        model: model || (type === 'lxc' ? 'veth' : 'virtio'),
        mac,
        bridge: opts.bridge || '',
        tag: opts.tag || '',
        ip: opts.ip || '',
        gw: opts.gw || '',
        linkDown: opts.link_down === '1',
        raw: val,
      });
    } else if (pciKeyRe.test(key)) {
      const parts = val.split(',');
      const deviceId = parts[0] || '';
      const opts = {};
      for (const p of parts.slice(1)) {
        const eq = p.indexOf('=');
        if (eq > 0) opts[p.slice(0, eq).trim()] = p.slice(eq + 1).trim();
      }
      pciDevices.push({
        key,
        deviceId,
        pcie: opts.pcie === '1',
        rombar: opts.rombar !== '0',
        romfile: opts.romfile || '',
        mdev: opts.mdev || '',
        raw: val,
      });
    }
  }

  return {
    disks,
    networks,
    pciDevices,
    onboot: Number(rawConfig?.onboot || 0) === 1,
    ostype: String(rawConfig?.ostype || ''),
    bios: String(rawConfig?.bios || ''),
    machine: String(rawConfig?.machine || ''),
    scsihw: String(rawConfig?.scsihw || ''),
    agentEnabled: String(rawConfig?.agent || '').startsWith('1'),
    boot: String(rawConfig?.boot || ''),
    cores: Number(rawConfig?.cores || 0),
    sockets: Number(rawConfig?.sockets || 1),
    memoryMb: Number(rawConfig?.memory || 0),
    description: String(rawConfig?.description || ''),
  };
}

function extractAgentIps(agentData) {
  const ips = [];
  const ifaces = Array.isArray(agentData?.result) ? agentData.result : [];
  for (const iface of ifaces) {
    if (!iface || iface.name === 'lo') continue;
    const addrs = Array.isArray(iface['ip-addresses']) ? iface['ip-addresses'] : [];
    for (const a of addrs) {
      const ip = String(a?.['ip-address'] || '').trim();
      if (!ip || ip === '127.0.0.1' || ip === '::1' || ip.startsWith('fe80:')) continue;
      ips.push({
        interface: String(iface.name || ''),
        type: String(a['ip-address-type'] || (ip.includes(':') ? 'ipv6' : 'ipv4')),
        ip,
        prefix: Number(a.prefix || 0),
      });
    }
  }
  return ips;
}

const QGA_IGNORED_FS_TYPES = new Set([
  'tmpfs', 'devtmpfs', 'squashfs', 'proc', 'sysfs', 'cgroup', 'cgroup2',
  'iso9660', 'udf', 'cdfs', 'efivarfs', 'nfs', 'nfs4', 'cifs', 'smb', 'smb3',
  'autofs', 'tracefs', 'debugfs', 'ramfs', 'hugetlbfs', 'mqueue', 'pstore',
  'securityfs', 'configfs', 'rpc_pipefs', 'devpts', 'binfmt_misc', 'fusectl',
]);

function isIgnoredQgaMount(mountpoint, fsType) {
  const mp = String(mountpoint || '');
  const ft = String(fsType || '').toLowerCase();
  if (!mp || mp.length > 512) return true;
  if (QGA_IGNORED_FS_TYPES.has(ft) || ft.startsWith('fuse.')) return true;
  if (mp === '/boot' || mp.startsWith('/boot/') || mp.startsWith('/snap/') || mp.startsWith('/run/') || mp === '/run' || mp.startsWith('/dev') || mp.startsWith('/proc') || mp.startsWith('/sys') || mp.startsWith('/var/lib/docker') || mp.startsWith('/var/lib/containerd')) {
    return true;
  }
  return false;
}

export function parseQgaFsInfo(agentFsData, checkedAt = new Date().toISOString()) {
  const rawList = Array.isArray(agentFsData) ? agentFsData : agentFsData?.result;
  const list = Array.isArray(rawList) ? rawList : [];
  if (list.length === 0) return null;

  const validEntries = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const mountpoint = String(entry.mountpoint || '').trim();
    const fsType = String(entry.type || '').trim();
    const rawTotal = entry['total-bytes'];
    const rawUsed = entry['used-bytes'];
    if (
      typeof rawTotal === 'boolean' ||
      typeof rawUsed === 'boolean' ||
      rawTotal === null ||
      rawTotal === undefined ||
      rawTotal === '' ||
      rawUsed === null ||
      rawUsed === undefined ||
      rawUsed === ''
    ) {
      continue;
    }
    const totalBytes = Number(rawTotal);
    const usedBytes = Number(rawUsed);
    if (!mountpoint || !Number.isSafeInteger(totalBytes) || !Number.isSafeInteger(usedBytes)) continue;
    if (totalBytes <= 0 || usedBytes < 0 || usedBytes > totalBytes) continue;
    const freeBytes = totalBytes - usedBytes;
    const source = String(entry.name || mountpoint).slice(0, 512);
    validEntries.push({
      source,
      device: source,
      mountpoint,
      fsType: fsType.slice(0, 128),
      totalBytes,
      usedBytes,
      freeBytes,
      availableBytes: freeBytes,
    });
  }
  if (validEntries.length === 0) return null;

  // Windows QGA: strictly report only the single C:\ volume (matches normalizeGuestFilesystem contract)
  const winRoot = validEntries.find((e) => /^c:[\\/]$/i.test(e.mountpoint));
  if (winRoot) {
    const row = { ...winRoot, mountpoint: 'C:\\', device: 'C:' };
    return {
      checkedAt,
      sourceType: 'qga-fsinfo',
      rootFilesystem: row,
      filesystems: [row],
    };
  }

  // Linux / OpenWrt QGA: filter local writable filesystems, deduplicating by source (shortest mountpoint wins)
  const bySource = new Map();
  let overlayEntry = null;
  let rootOverlayEntry = null;
  for (const e of validEntries) {
    const ft = e.fsType.toLowerCase();
    if (e.mountpoint === '/overlay' && !QGA_IGNORED_FS_TYPES.has(ft) && ft !== 'overlay') {
      overlayEntry = e;
      continue;
    }
    if (e.mountpoint === '/' && ft === 'overlay') {
      rootOverlayEntry = e;
      continue;
    }
    if (ft === 'overlay' || isIgnoredQgaMount(e.mountpoint, e.fsType)) continue;
    const prev = bySource.get(e.source);
    if (!prev || e.mountpoint.length < prev.mountpoint.length) {
      bySource.set(e.source, e);
    }
  }

  const rows = Array.from(bySource.values()).slice(0, 64);
  let root = rows.find((r) => r.mountpoint === '/');
  if (!root && (overlayEntry || rootOverlayEntry)) {
    const chosen = overlayEntry || rootOverlayEntry;
    root = { ...chosen, mountpoint: '/' };
    rows.unshift(root);
  }
  if (!root) return null;

  return {
    checkedAt,
    sourceType: 'pve-qga-fsinfo',
    rootFilesystem: root,
    filesystems: rows.slice(0, 64),
  };
}

export function parseQemuStatusTelemetry(statusRes, checkedAt = new Date().toISOString()) {
  if (!statusRes || typeof statusRes !== 'object' || Array.isArray(statusRes)) return null;

  const b =
    statusRes.ballooninfo && typeof statusRes.ballooninfo === 'object' && !Array.isArray(statusRes.ballooninfo)
      ? statusRes.ballooninfo
      : null;

  let memory = null;
  let allocation = null;

  if (b) {
    const totalBytes = Number(b.total_mem || b.actual || b.max_mem || 0);
    const rawFree = b.free_mem;
    const hasFreeMem =
      rawFree !== null && rawFree !== undefined && rawFree !== '' && typeof rawFree !== 'boolean';
    const freeBytes = hasFreeMem ? Number(rawFree) : NaN;
    if (
      Number.isSafeInteger(totalBytes) &&
      Number.isSafeInteger(freeBytes) &&
      freeBytes >= 0 &&
      totalBytes > 0 &&
      freeBytes <= totalBytes
    ) {
      memory = {
        totalBytes,
        availableBytes: freeBytes,
        source: 'pve-ballooninfo',
      };
    }
    const rawCurrent = Number(b.actual || statusRes.maxmem || 0);
    const rawMin = Number(statusRes.balloon_min || b.min_mem || 0);
    const currentBytes = Number.isSafeInteger(rawCurrent) && rawCurrent > 0 ? rawCurrent : 0;
    const minBytes = Number.isSafeInteger(rawMin) && rawMin > 0 ? rawMin : 0;
    if (currentBytes > 0 || minBytes > 0) {
      allocation = { currentBytes, minBytes };
    }
  } else {
    const rawCurrent = Number(statusRes.maxmem || 0);
    const rawMin = Number(statusRes.balloon_min || 0);
    const currentBytes = Number.isSafeInteger(rawCurrent) && rawCurrent > 0 ? rawCurrent : 0;
    const minBytes = Number.isSafeInteger(rawMin) && rawMin > 0 ? rawMin : 0;
    if (minBytes > 0) {
      allocation = { currentBytes, minBytes };
    }
  }

  const rawMem = Number(statusRes.mem || 0);
  const rawMaxMem = Number(statusRes.maxmem || b?.max_mem || b?.total_mem || 0);
  const rawMaxDisk = Number(statusRes.maxdisk || 0);
  const statusMem = Number.isSafeInteger(rawMem) && rawMem > 0 ? rawMem : 0;
  const statusMaxMem = Number.isSafeInteger(rawMaxMem) && rawMaxMem > 0 ? rawMaxMem : 0;
  const statusMaxDisk = Number.isSafeInteger(rawMaxDisk) && rawMaxDisk > 0 ? rawMaxDisk : 0;

  if (!memory && !allocation && !statusMem && !statusMaxMem && !statusMaxDisk) {
    return null;
  }

  const out = { checkedAt };
  if (memory) out.memory = memory;
  if (allocation) out.allocation = allocation;
  if (statusMem > 0) {
    out.hostMemoryBytes = statusMem;
    out.statusMem = statusMem;
  }
  if (statusMaxMem > 0) out.statusMaxMem = statusMaxMem;
  if (statusMaxDisk > 0) out.statusMaxDisk = statusMaxDisk;
  return out;
}

function normalizeSnapshots(rawSnapshots) {
  if (!Array.isArray(rawSnapshots)) return [];
  return rawSnapshots
    .filter((s) => s && s.name && s.name !== 'current')
    .map((s) => ({
      name: String(s.name),
      description: String(s.description || ''),
      snaptime: Number(s.snaptime || 0),
      vmstate: Boolean(s.vmstate),
      parent: String(s.parent || ''),
    }))
    .sort((a, b) => (b.snaptime || 0) - (a.snaptime || 0));
}

function buildDemoRrd(timeframe = 'hour', node = 'pve-demo') {
  const nowSec = Math.floor(Date.now() / 1000);
  const spec =
    timeframe === 'month'
      ? { count: 30, stepSec: 86400 }
      : timeframe === 'week'
        ? { count: 28, stepSec: 21600 }
        : timeframe === 'day'
          ? { count: 24, stepSec: 3600 }
          : { count: 24, stepSec: 150 };
  const points = [];
  for (let i = spec.count - 1; i >= 0; i--) {
    const t = nowSec - i * spec.stepSec;
    const idx = spec.count - 1 - i;
    points.push({
      hostId: 'demo',
      node,
      time: t,
      label: formatRrdLabel(t, timeframe),
      cpuPct: round1(16 + Math.sin(idx / 3.5) * 6.5 + (idx % 4) * 1.4),
      memPct: round1(62 + Math.cos(idx / 5) * 2.5 + (idx % 3) * 0.4),
      netInMbps: round1(18 + Math.abs(Math.sin(idx / 2.8)) * 42),
      netOutMbps: round1(9 + Math.abs(Math.cos(idx / 3.2)) * 24),
      loadavg: round1(0.55 + Math.abs(Math.sin(idx / 4)) * 0.45),
    });
  }
  return points;
}

function buildDemoGuestRrd(guest, timeframe = 'hour') {
  const nowSec = Math.floor(Date.now() / 1000);
  const spec =
    timeframe === 'month'
      ? { count: 30, stepSec: 86400 }
      : timeframe === 'week'
        ? { count: 28, stepSec: 21600 }
        : timeframe === 'day'
          ? { count: 24, stepSec: 3600 }
          : { count: 24, stepSec: 150 };
  const baseCpu = guest.status === 'running' ? Math.max(2, Number(guest.cpu || 0.1) * 100) : 0;
  const baseMem =
    guest.status === 'running' && guest.maxmem > 0 ? (guest.mem / guest.maxmem) * 100 : 0;
  const points = [];
  for (let i = spec.count - 1; i >= 0; i--) {
    const t = nowSec - i * spec.stepSec;
    const idx = spec.count - 1 - i;
    points.push({
      time: t,
      label: formatRrdLabel(t, timeframe),
      cpuPct:
        guest.status === 'running'
          ? round1(Math.min(100, Math.max(0.5, baseCpu + Math.sin(idx / 3.1) * 4.2)))
          : 0,
      memPct:
        guest.status === 'running'
          ? round1(Math.min(100, Math.max(1, baseMem + Math.cos(idx / 4.5) * 2.1)))
          : 0,
      netInMbps:
        guest.status === 'running' ? round1(4 + Math.abs(Math.sin(idx / 2.5)) * 18) : 0,
      netOutMbps:
        guest.status === 'running' ? round1(2 + Math.abs(Math.cos(idx / 2.9)) * 11) : 0,
      diskReadMbps:
        guest.status === 'running' ? round1(1.5 + Math.abs(Math.sin(idx / 3.7)) * 12) : 0,
      diskWriteMbps:
        guest.status === 'running' ? round1(0.8 + Math.abs(Math.cos(idx / 4.1)) * 7) : 0,
    });
  }
  return points;
}

export class PveAdapter {
  constructor(config, db = null) {
    this.config = config;
    this.db = db;
    // Dedicated per-TLS-policy HTTPS agents — NEVER touch process.env.NODE_TLS_REJECT_UNAUTHORIZED
    this._secureAgent = new https.Agent({ rejectUnauthorized: true, keepAlive: false });
    this._insecureAgent = new https.Agent({ rejectUnauthorized: false, keepAlive: false });
    this._guestTelemetryCache = createTelemetryCache((context, operation) => this._loadGuestTelemetrySnapshot(context.host, context.node, operation));
    this._qgaFsCache = new Map();
    this._qemuStatusCache = new Map();
    this._guestOsCache = new Map();
    this._lastGuestHostIndex = new Map();
    this._lastNodeHostIndex = new Map();
    this._initDemoState();
  }

  _initDemoState() {
    const nowSec = Math.floor(Date.now() / 1000);
    const gib = 1024 ** 3;
    this._demoCapabilities = {
      canAudit: true,
      canRename: true,
      canPower: true,
      canSnapshot: true,
      canConsole: true,
      canConfig: true,
      canBackup: true,
      canStorage: true,
      canSysModify: true,
      canSysConsole: true,
      canAllocate: true,
    };
    this._demoVersion = {
      version: '8.3.2',
      release: '8.3',
      repoid: 'demo0001',
    };
    this._demoNode = {
      node: 'pve-demo',
      status: 'online',
      online: true,
      cpu: 0.184,
      maxcpu: 8,
      mem: Math.round(20.4 * gib),
      maxmem: 32 * gib,
      disk: 28 * gib,
      maxdisk: 100 * gib,
      uptime: 1428600,
      loadavg: ['0.68', '0.74', '0.62'],
      pveversion: 'pve-manager/8.3.2/demo',
      kernel: 'Linux 6.8.12-4-pve',
      cpuModel: 'Intel(R) Xeon(R) E-2388G CPU @ 3.20GHz (Demo)',
    };
    this._demoGuests = [
      {
        node: 'pve-demo',
        type: 'qemu',
        vmid: 100,
        name: 'router-gateway',
        status: 'running',
        cpus: 2,
        cpu: 0.062,
        mem: Math.round(1.2 * gib),
        maxmem: 2 * gib,
        maxdisk: 16 * gib,
        uptime: 1428500,
        tags: 'network;gateway',
        ipHint: '10.0.0.1',
        config: {
          cores: 2,
          sockets: 1,
          memory: 2048,
          onboot: 1,
          ostype: 'l26',
          bios: 'ovmf',
          machine: 'q35',
          scsihw: 'virtio-scsi-single',
          agent: '1',
          boot: 'order=scsi0',
          scsi0: 'local-lvm:vm-100-disk-0,size=16G',
          net0: 'virtio=BC:24:11:00:01:00,bridge=vmbr0',
          net1: 'virtio=BC:24:11:00:01:0A,bridge=vmbr1',
          description: 'HomeLab main gateway VM (Demo)',
        },
        agentIps: [{ interface: 'eth0', type: 'ipv4', ip: '10.0.0.1', prefix: 24 }],
        snapshots: [],
      },
      {
        node: 'pve-demo',
        type: 'qemu',
        vmid: 101,
        name: 'core-services',
        status: 'running',
        cpus: 4,
        cpu: 0.241,
        mem: Math.round(6.4 * gib),
        maxmem: 8 * gib,
        maxdisk: 120 * gib,
        uptime: 1428100,
        tags: 'core;protected',
        ipHint: '10.0.0.11',
        config: {
          cores: 4,
          sockets: 1,
          memory: 8192,
          onboot: 1,
          ostype: 'l26',
          bios: 'ovmf',
          machine: 'q35',
          scsihw: 'virtio-scsi-single',
          agent: '1',
          boot: 'order=scsi0',
          scsi0: 'local-lvm:vm-101-disk-0,size=120G',
          net0: 'virtio=BC:24:11:00:01:01,bridge=vmbr0',
          description: 'Protected core services node (Demo)',
        },
        agentIps: [{ interface: 'ens18', type: 'ipv4', ip: '10.0.0.11', prefix: 24 }],
        snapshots: [
          {
            name: 'baseline-clean',
            description: 'Initial verified core services baseline',
            snaptime: nowSec - 86400 * 7,
            vmstate: false,
            parent: '',
          },
        ],
      },
      {
        node: 'pve-demo',
        type: 'qemu',
        vmid: 103,
        name: 'nas-storage',
        status: 'running',
        cpus: 4,
        cpu: 0.145,
        mem: Math.round(10.2 * gib),
        maxmem: 16 * gib,
        maxdisk: 64 * gib,
        uptime: 864200,
        tags: 'storage;pci',
        ipHint: '10.0.0.20',
        config: {
          cores: 4,
          sockets: 1,
          memory: 16384,
          onboot: 1,
          ostype: 'l26',
          bios: 'ovmf',
          machine: 'q35',
          scsihw: 'virtio-scsi-single',
          agent: '1',
          boot: 'order=scsi0',
          scsi0: 'local-lvm:vm-103-disk-0,size=64G',
          net0: 'virtio=BC:24:11:00:01:03,bridge=vmbr0',
          hostpci0: '0000:03:00.0,pcie=1',
          hostpci1: '0000:04:00.0,pcie=1,rombar=1',
          description: 'Storage VM with HBA & NIC PCI passthrough (Demo)',
        },
        agentIps: [{ interface: 'ens18', type: 'ipv4', ip: '10.0.0.20', prefix: 24 }],
        snapshots: [
          {
            name: 'pre-upgrade',
            description: 'Snapshot before storage OS upgrade',
            snaptime: nowSec - 86400 * 2,
            vmstate: false,
            parent: '',
          },
        ],
      },
      {
        node: 'pve-demo',
        type: 'lxc',
        vmid: 201,
        name: 'media-runner',
        status: 'running',
        cpus: 2,
        cpu: 0.088,
        mem: Math.round(1.1 * gib),
        maxmem: 4 * gib,
        maxdisk: 32 * gib,
        uptime: 432100,
        tags: 'lxc;media',
        ipHint: '10.0.0.31',
        config: {
          cores: 2,
          memory: 4096,
          onboot: 1,
          ostype: 'debian',
          rootfs: 'local-lvm:subvol-201-disk-0,size=32G',
          net0: 'name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:02:01,ip=10.0.0.31/24,gw=10.0.0.1',
          description: 'Lightweight LXC media worker (Demo)',
        },
        agentIps: [],
        snapshots: [],
      },
    ];
    this._demoStorages = [
      {
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: 'pve-demo',
        storage: 'local',
        type: 'dir',
        content: 'iso,vztmpl,backup',
        active: true,
        enabled: true,
        online: true,
        status: 'available',
        used: 28 * gib,
        total: 100 * gib,
        avail: 72 * gib,
        usedPct: 28,
      },
      {
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: 'pve-demo',
        storage: 'local-lvm',
        type: 'lvmthin',
        content: 'images,rootdir',
        active: true,
        enabled: true,
        online: true,
        status: 'available',
        used: 412 * gib,
        total: 1000 * gib,
        avail: 588 * gib,
        usedPct: 41.2,
      },
      {
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: 'pve-demo',
        storage: 'pbs-offsite',
        type: 'pbs',
        content: 'backup',
        active: false,
        enabled: true,
        online: false,
        status: 'offline',
        used: 0,
        total: 2000 * gib,
        avail: 0,
        usedPct: 0,
      },
    ];
    this._demoTasks = [
      {
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: 'pve-demo',
        upid: `UPID:pve-demo:0000A1B2:00112233:${(nowSec - 1800).toString(16)}:vzdump:103:root@pam:`,
        type: 'vzdump',
        id: '103',
        user: 'root@pam',
        status: 'TASK ERROR: storage pbs-offsite is not online',
        ok: false,
        starttime: nowSec - 1840,
        endtime: nowSec - 1800,
        durationSec: 40,
      },
      {
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: 'pve-demo',
        upid: `UPID:pve-demo:0000A101:00110011:${(nowSec - 7200).toString(16)}:qmsnapshot:103:root@pam:`,
        type: 'qmsnapshot',
        id: '103',
        user: 'root@pam',
        status: 'OK',
        ok: true,
        starttime: nowSec - 7215,
        endtime: nowSec - 7200,
        durationSec: 15,
      },
      {
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: 'pve-demo',
        upid: `UPID:pve-demo:0000A088:00109900:${(nowSec - 86400).toString(16)}:qmstart:101:root@pam:`,
        type: 'qmstart',
        id: '101',
        user: 'root@pam',
        status: 'OK',
        ok: true,
        starttime: nowSec - 86408,
        endtime: nowSec - 86400,
        durationSec: 8,
      },
      {
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: 'pve-demo',
        upid: `UPID:pve-demo:0000A055:00108800:${(nowSec - 172800).toString(16)}:vzstart:201:root@pam:`,
        type: 'vzstart',
        id: '201',
        user: 'root@pam',
        status: 'OK',
        ok: true,
        starttime: nowSec - 172804,
        endtime: nowSec - 172800,
        durationSec: 4,
      },
    ];
    this._demoTaskSeq = 1;
    this._demoStorageConfigs = [
      {
        storage: 'local',
        type: 'dir',
        content: 'iso,vztmpl,backup',
        disable: false,
        enabled: true,
        server: '',
        share: '',
        export: '',
        path: '/var/lib/vz',
        datastore: '',
        username: '',
        nodes: '',
        shared: false,
        builtin: true,
      },
      {
        storage: 'local-lvm',
        type: 'lvmthin',
        content: 'images,rootdir',
        disable: false,
        enabled: true,
        server: '',
        share: '',
        export: '',
        path: '',
        datastore: '',
        username: '',
        nodes: '',
        shared: false,
        builtin: true,
      },
      {
        storage: 'pbs-offsite',
        type: 'pbs',
        content: 'backup',
        disable: false,
        enabled: true,
        server: '10.0.0.50',
        share: '',
        export: '',
        path: '',
        datastore: 'homelab-backups',
        username: 'backup@pbs',
        nodes: '',
        shared: true,
        builtin: false,
      },
    ];
    this._demoStorageContents = {
      local: [
        {
          volid: 'local:iso/debian-12.7.0-amd64-netinst.iso',
          content: 'iso',
          format: 'iso',
          size: 660602880,
          ctime: nowSec - 86400 * 14,
          vmid: null,
          notes: '',
        },
        {
          volid: 'local:iso/ubuntu-24.04.1-live-server-amd64.iso',
          content: 'iso',
          format: 'iso',
          size: 2789212160,
          ctime: nowSec - 86400 * 9,
          vmid: null,
          notes: '',
        },
        {
          volid: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst',
          content: 'vztmpl',
          format: 'tzst',
          size: 126877696,
          ctime: nowSec - 86400 * 21,
          vmid: null,
          notes: '',
        },
        {
          volid: 'local:backup/vzdump-qemu-103-2026_11_20-02_00_01.vma.zst',
          content: 'backup',
          format: 'vma.zst',
          size: 4620912640,
          ctime: nowSec - 86400 * 5,
          vmid: 103,
          notes: 'nas-storage weekly snapshot',
        },
        {
          volid: 'local:backup/vzdump-lxc-201-2026_11_21-02_10_00.tar.zst',
          content: 'backup',
          format: 'tar.zst',
          size: 842006528,
          ctime: nowSec - 86400 * 4,
          vmid: 201,
          notes: 'media-runner weekly snapshot',
        },
      ],
      'local-lvm': [
        {
          volid: 'local-lvm:vm-100-disk-0',
          content: 'images',
          format: 'raw',
          size: 16 * gib,
          ctime: nowSec - 86400 * 30,
          vmid: 100,
          notes: '',
        },
        {
          volid: 'local-lvm:vm-101-disk-0',
          content: 'images',
          format: 'raw',
          size: 120 * gib,
          ctime: nowSec - 86400 * 30,
          vmid: 101,
          notes: '',
        },
        {
          volid: 'local-lvm:vm-103-disk-0',
          content: 'images',
          format: 'raw',
          size: 64 * gib,
          ctime: nowSec - 86400 * 20,
          vmid: 103,
          notes: '',
        },
        {
          volid: 'local-lvm:subvol-201-disk-0',
          content: 'rootdir',
          format: 'subvol',
          size: 32 * gib,
          ctime: nowSec - 86400 * 15,
          vmid: 201,
          notes: '',
        },
      ],
      'pbs-offsite': [],
    };
    this._demoBackupJobs = [
      {
        id: 'backup-weekly-demo',
        enabled: true,
        all: true,
        vmid: '',
        storage: 'local',
        schedule: 'sun 02:00',
        mode: 'snapshot',
        compress: 'zstd',
        nextRun: nowSec + 86400 * 2,
        pruneBackups: { 'keep-last': 4 },
        notesTemplate: '{{guestname}}',
      },
    ];
    this._demoBackupJobSeq = 1;
    this._demoSystem = {
      disks: [
        {
          devpath: '/dev/nvme0n1',
          model: 'Samsung SSD 980 PRO 1TB (Demo)',
          size: 1000204886016,
          health: 'PASSED',
          type: 'nvme',
          wearout: 96,
          used: 'LVM',
          serial: 'DEMO-NVME-980P-001',
          vendor: 'Samsung',
        },
        {
          devpath: '/dev/sda',
          model: 'Crucial MX500 2TB (Demo)',
          size: 2000398934016,
          health: 'PASSED',
          type: 'ssd',
          wearout: 99,
          used: 'ext4',
          serial: 'DEMO-SATA-MX500-002',
          vendor: 'Crucial',
        },
      ],
      services: [
        { service: 'pveproxy', name: 'pveproxy', state: 'running', activeState: 'active', unitState: 'enabled', desc: 'PVE API Proxy Server' },
        { service: 'pvedaemon', name: 'pvedaemon', state: 'running', activeState: 'active', unitState: 'enabled', desc: 'PVE API Daemon' },
        { service: 'pvestatd', name: 'pvestatd', state: 'running', activeState: 'active', unitState: 'enabled', desc: 'PVE Status Daemon' },
        { service: 'pve-cluster', name: 'pve-cluster', state: 'running', activeState: 'active', unitState: 'enabled', desc: 'The Proxmox VE cluster filesystem' },
        { service: 'sshd', name: 'sshd', state: 'running', activeState: 'active', unitState: 'enabled', desc: 'OpenBSD Secure Shell server' },
        { service: 'cron', name: 'cron', state: 'running', activeState: 'active', unitState: 'enabled', desc: 'Regular background program processing daemon' },
      ],
      aptUpdates: [
        { pkg: 'pve-manager', title: 'Proxmox Virtual Environment Management Tools', oldVersion: '8.3.1', newVersion: '8.3.2', priority: 'optional', origin: 'Proxmox' },
        { pkg: 'pve-qemu-kvm', title: 'Full virtualization on x86 hardware', oldVersion: '9.0.2-3', newVersion: '9.0.2-4', priority: 'optional', origin: 'Proxmox' },
        { pkg: 'proxmox-kernel-6.8', title: 'Latest Proxmox VE Kernel Image', oldVersion: '6.8.12-3', newVersion: '6.8.12-4', priority: 'optional', origin: 'Proxmox' },
        { pkg: 'libpve-storage-perl', title: 'Proxmox VE storage management library', oldVersion: '8.2.8', newVersion: '8.2.9', priority: 'optional', origin: 'Proxmox' },
        { pkg: 'qemu-server', title: 'Qemu Server Tools', oldVersion: '8.3.0', newVersion: '8.3.1', priority: 'optional', origin: 'Proxmox' },
        { pkg: 'lxc-pve', title: 'Linux containers userspace tools', oldVersion: '6.0.0-1', newVersion: '6.0.0-2', priority: 'optional', origin: 'Proxmox' },
        { pkg: 'openssl', title: 'Secure Sockets Layer toolkit', oldVersion: '3.0.14-1~deb12u2', newVersion: '3.0.15-1~deb12u1', priority: 'optional', origin: 'Debian' },
        { pkg: 'openssh-server', title: 'secure shell (SSH) server', oldVersion: '1:9.2p1-2+deb12u2', newVersion: '1:9.2p1-2+deb12u3', priority: 'optional', origin: 'Debian' },
        { pkg: 'systemd', title: 'system and service manager', oldVersion: '252.30-1~deb12u2', newVersion: '252.31-1~deb12u1', priority: 'important', origin: 'Debian' },
        { pkg: 'curl', title: 'command line tool for transferring data', oldVersion: '7.88.1-10+deb12u7', newVersion: '7.88.1-10+deb12u8', priority: 'optional', origin: 'Debian' },
        { pkg: 'ca-certificates', title: 'Common CA certificates', oldVersion: '20230311', newVersion: '20240203~deb12u1', priority: 'optional', origin: 'Debian' },
        { pkg: 'tzdata', title: 'time zone and daylight-saving time data', oldVersion: '2024a-0+deb12u1', newVersion: '2024b-0+deb12u1', priority: 'required', origin: 'Debian' },
      ],
    };
  }

  _getConfiguredHostsWithSecrets() {
    if (this.db && typeof this.db.listPveHostsWithSecrets === 'function') {
      return this.db.listPveHostsWithSecrets();
    }
    if (this.config?.pve?.url) {
      return [
        {
          id: 'env_default',
          name: 'PVE (ENV)',
          url: this.config.pve.url,
          apiToken: this.config.pve.apiToken || '',
          hasToken: Boolean(this.config.pve.apiToken),
          tokenMasked: this.config.pve.apiToken ? 'env=****' : '',
          tlsInsecure: Boolean(this.config.pve.tlsInsecure),
          publicUrl: this.config.pve.publicUrl || '',
          protectedVmids: this.config.pve.protectedVmids || [],
          vmIpHints: this.config.pve.vmIpHints || {},
          enabled: true,
          source: 'env',
        },
      ];
    }
    return [];
  }

  _getDemoProtectedVmids() {
    const base = new Set([101, ...(this.config?.pve?.protectedVmids || [])]);
    return Array.from(base);
  }

  _getDemoIpHints() {
    return {
      '100': '10.0.0.1',
      '101': '10.0.0.11',
      '103': '10.0.0.20',
      '201': '10.0.0.31',
      ...(this.config?.pve?.vmIpHints || {}),
    };
  }

  _isDemoEffective() {
    return Boolean(this.config?.demoMode);
  }

  getHostWithSecret(hostId) {
    if (!hostId || hostId === 'demo') return null;
    if (this.db && typeof this.db.getPveHostWithSecret === 'function') {
      return this.db.getPveHostWithSecret(hostId);
    }
    return this._getConfiguredHostsWithSecrets().find((h) => h.id === hostId) || null;
  }

  _resolveTargetHost({ hostId = '', node = '', type = '', vmid = null } = {}) {
    if (this._isDemoEffective()) {
      return {
        id: 'demo',
        name: 'PVE Demo Cluster',
        url: 'https://10.0.0.10:8006',
        publicUrl: this.config?.pve?.publicUrl || 'https://pve.example.com',
        tlsInsecure: false,
        protectedVmids: this._getDemoProtectedVmids(),
        vmIpHints: this._getDemoIpHints(),
        enabled: true,
        source: 'demo',
        isDemo: true,
      };
    }

    const allHosts = this._getConfiguredHostsWithSecrets();
    const enabledHosts = allHosts.filter((h) => h.enabled);

    if (hostId && hostId !== 'all') {
      const exact = allHosts.find((h) => h.id === hostId);
      if (!exact) {
        throw createHttpError(404, `PVE host not found: ${hostId}`);
      }
      return { ...exact, isDemo: false };
    }

    if (node && type && vmid !== null) {
      const idxKey = `${node}:${type}:${vmid}`;
      const mappedId = this._lastGuestHostIndex.get(idxKey);
      if (mappedId) {
        const mapped = enabledHosts.find((h) => h.id === mappedId);
        if (mapped) return { ...mapped, isDemo: false };
      }
    }

    if (node) {
      const nodeMappedId = this._lastNodeHostIndex.get(node);
      if (nodeMappedId) {
        const mapped = enabledHosts.find((h) => h.id === nodeMappedId);
        if (mapped) return { ...mapped, isDemo: false };
      }
    }

    if (enabledHosts.length === 0) {
      throw createHttpError(503, 'No enabled PVE hosts configured');
    }
    return { ...enabledHosts[0], isDemo: false };
  }

  _requestHost(host, method, apiPath, formParams = null, timeoutMs = PVE_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      let targetUrl;
      try {
        targetUrl = new URL(`${String(host.url || '').replace(/\/+$/, '')}${apiPath}`);
      } catch {
        reject(createHttpError(400, 'Invalid PVE host URL'));
        return;
      }

      const isHttps = targetUrl.protocol === 'https:';
      if (!isHttps && targetUrl.protocol !== 'http:') {
        reject(createHttpError(400, 'PVE host URL must use http:// or https://'));
        return;
      }

      const bodyStr =
        formParams && Object.keys(formParams).length > 0
          ? new URLSearchParams(
              Object.entries(formParams)
                .filter(([, v]) => v !== undefined && v !== null)
                .map(([k, v]) => [k, String(v)])
            ).toString()
          : '';

      const headers = {
        Accept: 'application/json',
      };
      if (host.apiToken) {
        headers.Authorization = `PVEAPIToken=${host.apiToken}`;
      }
      if (bodyStr) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        headers['Content-Length'] = String(Buffer.byteLength(bodyStr));
      }

      const transport = isHttps ? https : http;
      const reqOptions = {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: method.toUpperCase(),
        headers,
        ...(isHttps
          ? { agent: host.tlsInsecure ? this._insecureAgent : this._secureAgent }
          : {}),
      };

      const safeApiPath = String(apiPath || '').split('?')[0];
      const req = transport.request(reqOptions, (res) => {
        const chunks = [];
        let total = 0;
        const maxResponseBytes = 4 * 1024 * 1024;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= maxResponseBytes) chunks.push(chunk);
        });
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : {};
          } catch {
            parsed = null;
          }
          const code = Number(res.statusCode || 500);
          if (code >= 400) {
            const upstreamMsg =
              parsed?.message ||
              (parsed?.errors ? JSON.stringify(parsed.errors) : '') ||
              res.statusMessage ||
              `HTTP ${code}`;
            reject(
              createHttpError(
                code === 401 || code === 403 || code === 404 || code === 400 ? code : 502,
                `PVE API ${safeApiPath} failed (HTTP ${code}): ${String(upstreamMsg).slice(0, 180)}`
              )
            );
            return;
          }
          resolve(parsed && parsed.data !== undefined ? parsed.data : parsed);
        });
      });

      req.setTimeout(timeoutMs, () => {
        req.destroy(createHttpError(504, `PVE API ${safeApiPath} timed out after ${timeoutMs}ms`));
      });
      req.on('error', (err) => {
        if (err.statusCode) {
          reject(err);
        } else {
          reject(createHttpError(502, `PVE connection failed: ${err.code || err.message}`));
        }
      });

      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  _sanitizeHostSummary(host, extra = {}) {
    return {
      id: host.id,
      name: host.name,
      url: host.url,
      publicUrl: host.publicUrl || '',
      tlsInsecure: Boolean(host.tlsInsecure),
      enabled: Boolean(host.enabled),
      source: host.source || 'db',
      hasToken: Boolean(host.hasToken ?? host.apiToken),
      tokenMasked: host.tokenMasked || '',
      protectedVmids: Array.isArray(host.protectedVmids) ? host.protectedVmids : [],
      vmIpHints: host.vmIpHints && typeof host.vmIpHints === 'object' ? host.vmIpHints : {},
      ...extra,
    };
  }

  _applyDemoGuestTelemetry(baseVm, guest) {
    if (guest.status !== 'running' || !(Number(guest.maxmem) > 0)) {
      return applyGuestTelemetry(baseVm, null);
    }
    const maxmem = Number(guest.maxmem);
    const usedBytes = Math.min(maxmem, Math.max(0, Number(guest.mem || 0)));
    const availableBytes = Math.max(0, maxmem - usedBytes);
    const checkedAt = new Date().toISOString();
    return applyGuestTelemetry(baseVm, {
      checkedAt,
      hostMemoryBytes: usedBytes,
      memory: {
        totalBytes: maxmem,
        availableBytes,
        source: guest.type === 'lxc' ? 'pve-lxc' : 'virtio-balloon-available',
      },
    });
  }

  _buildDemoOverview() {
    const protectedSet = new Set(this._getDemoProtectedVmids());
    const ipHints = this._getDemoIpHints();
    const n = this._demoNode;
    const nodeItem = {
      hostId: 'demo',
      hostName: 'PVE Demo Cluster',
      node: n.node,
      status: n.status,
      online: true,
      cpuPct: round1(n.cpu * 100),
      maxcpu: n.maxcpu,
      mem: n.mem,
      maxmem: n.maxmem,
      memPct: n.maxmem > 0 ? round1((n.mem / n.maxmem) * 100) : 0,
      disk: n.disk,
      maxdisk: n.maxdisk,
      diskPct: n.maxdisk > 0 ? round1((n.disk / n.maxdisk) * 100) : 0,
      uptimeSec: n.uptime,
      loadavg: n.loadavg,
      pveversion: n.pveversion,
      kernel: n.kernel,
      cpuModel: n.cpuModel,
    };

    const vms = this._demoGuests.map((g) =>
      this._applyDemoGuestTelemetry(
        {
          hostId: 'demo',
          hostName: 'PVE Demo Cluster',
          node: g.node,
          type: g.type,
          vmid: g.vmid,
          name: g.name,
          status: g.status,
          protected: protectedSet.has(g.vmid),
          ipHint: ipHints[String(g.vmid)] || g.ipHint || '',
          cpuPct: g.status === 'running' ? round1(g.cpu * 100) : 0,
          memPct: g.maxmem > 0 && g.status === 'running' ? round1((g.mem / g.maxmem) * 100) : 0,
          uptimeSec: g.status === 'running' ? g.uptime : 0,
          maxmem: g.maxmem,
          mem: g.status === 'running' ? g.mem : 0,
          maxdisk: g.maxdisk,
          cpus: g.cpus,
          tags: g.tags || '',
          ostype: String(g.config?.ostype || ''),
          osName: String(g.osName || (g.type === 'lxc' && g.config?.ostype ? g.config.ostype : '')),
          snapshotCount: Array.isArray(g.snapshots) ? g.snapshots.length : 0,
          hasPciPassthrough: Object.keys(g.config || {}).some((k) => /^hostpci\d+$/.test(k)),
        },
        g
      )
    );

    const storages = this._demoStorages.map((s) => ({ ...s }));
    const tasks = this._demoTasks.slice(0, 15).map((t) => ({ ...t }));
    const rrd = buildDemoRrd();

    const dbHostsSanitized = (this.db && typeof this.db.listPveHosts === 'function'
      ? this.db.listPveHosts()
      : []
    ).map((h) => ({
      ...h,
      status: 'demo',
      mode: 'demo',
      version: this._demoVersion.version,
      error: '',
      nodesCount: 0,
      guestsCount: 0,
    }));

    const demoHostEntry = {
      id: 'demo',
      name: 'PVE Demo Cluster',
      url: 'https://10.0.0.10:8006',
      publicUrl: this.config?.pve?.publicUrl || 'https://pve.example.com',
      tlsInsecure: false,
      enabled: true,
      source: 'demo',
      hasToken: true,
      tokenMasked: 'demo@pam!homenet=****',
      protectedVmids: this._getDemoProtectedVmids(),
      vmIpHints: ipHints,
      status: 'demo',
      mode: 'demo',
      version: this._demoVersion.version,
      error: '',
      nodesCount: 1,
      guestsCount: vms.length,
    };

    const summary = this._computeSummary({ nodes: [nodeItem], vms, storages, tasks });

    return {
      mode: 'demo',
      status: 'demo',
      message: '',
      version: this._demoVersion,
      publicUrl: this.config?.pve?.publicUrl || 'https://pve.example.com',
      activeHostId: 'demo',
      hosts: [demoHostEntry, ...dbHostsSanitized],
      capabilities: { ...this._demoCapabilities },
      nodes: [nodeItem],
      vms,
      storages,
      rrd,
      tasks,
      summary,
    };
  }

  _computeSummary({ nodes, vms, storages, tasks }) {
    const nodesTotal = nodes.length;
    const nodesOnline = nodes.filter((n) => n.online).length;
    const qemuList = vms.filter((v) => v.type === 'qemu');
    const lxcList = vms.filter((v) => v.type === 'lxc');
    const vmsTotal = qemuList.length;
    const vmsRunning = qemuList.filter((v) => v.status === 'running').length;
    const lxcTotal = lxcList.length;
    const lxcRunning = lxcList.filter((v) => v.status === 'running').length;

    const totalCores = nodes.reduce((acc, n) => acc + (n.online ? n.maxcpu || 0 : 0), 0);
    const weightedCpu = nodes.reduce(
      (acc, n) => acc + (n.online ? (n.cpuPct || 0) * (n.maxcpu || 1) : 0),
      0
    );
    const cpuPct = totalCores > 0 ? round1(weightedCpu / totalCores) : 0;

    const memUsedBytes = nodes.reduce((acc, n) => acc + (n.online ? n.mem || 0 : 0), 0);
    const memTotalBytes = nodes.reduce((acc, n) => acc + (n.online ? n.maxmem || 0 : 0), 0);
    const memPct = memTotalBytes > 0 ? round1((memUsedBytes / memTotalBytes) * 100) : 0;

    const storageTotal = storages.length;
    const storageOffline = storages.filter((s) => !s.online).length;
    const tasksFailed = tasks.filter((t) => t.ok === false).length;

    return {
      nodesTotal,
      nodesOnline,
      vmsTotal,
      vmsRunning,
      lxcTotal,
      lxcRunning,
      cpuPct,
      memUsedBytes,
      memTotalBytes,
      memPct,
      storageTotal,
      storageOffline,
      tasksFailed,
    };
  }

  async _getQgaFilesystemForVm(host, node, vmid) {
    const cacheKey = `${host.id}:${host.url}:${node}:${vmid}`;
    const now = Date.now();
    let entry = this._qgaFsCache.get(cacheKey);
    if (entry?.inFlight) return entry.inFlight;
    if (entry && now - entry.at < 25000) return entry.value;
    if (!entry) {
      if (this._qgaFsCache.size >= 256) {
        this._qgaFsCache.delete(this._qgaFsCache.keys().next().value);
      }
      entry = { at: 0, value: null, inFlight: null };
      this._qgaFsCache.set(cacheKey, entry);
    }
    entry.inFlight = this._requestHost(
      host,
      'GET',
      `/api2/json/nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/get-fsinfo`,
      null,
      1800
    )
      .then((res) => parseQgaFsInfo(res, new Date().toISOString()))
      .catch(() => null)
      .then((parsed) => {
        entry.at = Date.now();
        entry.value = parsed;
        entry.inFlight = null;
        return parsed;
      });
    return entry.inFlight;
  }

  _seedQemuStatusCache(host, node, vmid, statusRes) {
    const parsed = parseQemuStatusTelemetry(statusRes, new Date().toISOString());
    if (!parsed) return;
    const cacheKey = `${host.id}:${host.url}:${node}:${vmid}`;
    let entry = this._qemuStatusCache.get(cacheKey);
    if (!entry) {
      if (this._qemuStatusCache.size >= 256) {
        this._qemuStatusCache.delete(this._qemuStatusCache.keys().next().value);
      }
      entry = { at: 0, value: null, inFlight: null };
      this._qemuStatusCache.set(cacheKey, entry);
    }
    entry.at = Date.now();
    entry.value = parsed;
  }

  async _getQemuStatusForVm(host, node, vmid) {
    const cacheKey = `${host.id}:${host.url}:${node}:${vmid}`;
    const now = Date.now();
    let entry = this._qemuStatusCache.get(cacheKey);
    if (entry?.inFlight) return entry.inFlight;
    if (entry && now - entry.at < 25000) return entry.value;
    if (!entry) {
      if (this._qemuStatusCache.size >= 256) {
        this._qemuStatusCache.delete(this._qemuStatusCache.keys().next().value);
      }
      entry = { at: 0, value: null, inFlight: null };
      this._qemuStatusCache.set(cacheKey, entry);
    }
    entry.inFlight = this._requestHost(
      host,
      'GET',
      `/api2/json/nodes/${encodeURIComponent(node)}/qemu/${vmid}/status/current`,
      null,
      1800
    )
      .then((res) => parseQemuStatusTelemetry(res, new Date().toISOString()))
      .catch(() => null)
      .then((parsed) => {
        entry.at = Date.now();
        entry.value = parsed;
        entry.inFlight = null;
        return parsed;
      });
    return entry.inFlight;
  }

  _parseQgaOsInfo(agentOsData) {
    const info =
      agentOsData?.result && typeof agentOsData.result === 'object' ? agentOsData.result : agentOsData;
    if (!info || typeof info !== 'object' || Array.isArray(info)) return '';
    const pretty = String(info['pretty-name'] || '').trim();
    if (pretty) return pretty.slice(0, 120);
    const name = String(info.name || '').trim();
    const ver = String(info['version-id'] || info.version || '').trim();
    if (name) return (ver && !name.includes(ver) ? `${name} ${ver}` : name).slice(0, 120);
    return String(info.id || '').trim().slice(0, 120);
  }

  _seedGuestOsCache(host, node, type, vmid, { ostype = '', osName = '' } = {}) {
    const cleanType = String(ostype || '').trim();
    const cleanName = String(osName || '').trim();
    if (!cleanType && !cleanName) return;
    const cacheKey = `${host.id}:${host.url}:${node}:${type}:${vmid}`;
    let entry = this._guestOsCache.get(cacheKey);
    if (!entry) {
      if (this._guestOsCache.size >= 512) {
        this._guestOsCache.delete(this._guestOsCache.keys().next().value);
      }
      entry = { at: 0, value: null, inFlight: null };
      this._guestOsCache.set(cacheKey, entry);
    }
    entry.at = Date.now();
    entry.value = {
      ostype: cleanType || entry.value?.ostype || '',
      osName: cleanName || entry.value?.osName || (type === 'lxc' && cleanType && cleanType !== 'unmanaged' ? cleanType : ''),
    };
  }

  async _getGuestOsMeta(host, node, type, vmid, { running = false } = {}) {
    const cacheKey = `${host.id}:${host.url}:${node}:${type}:${vmid}`;
    const now = Date.now();
    let entry = this._guestOsCache.get(cacheKey);
    if (entry?.inFlight) return entry.inFlight;
    if (entry && entry.value) {
      const ttl = entry.value.ostype || entry.value.osName ? 300000 : 60000;
      if (now - entry.at < ttl) return entry.value;
    }
    if (!entry) {
      if (this._guestOsCache.size >= 512) {
        this._guestOsCache.delete(this._guestOsCache.keys().next().value);
      }
      entry = { at: 0, value: null, inFlight: null };
      this._guestOsCache.set(cacheKey, entry);
    }
    const basePath = `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}`;
    entry.inFlight = this._requestHost(host, 'GET', `${basePath}/config`, null, 1800)
      .then(async (cfg) => {
        const ostype = String(cfg?.ostype || '').trim();
        let osName = '';
        if (type === 'qemu' && running && String(cfg?.agent || '').startsWith('1')) {
          const osRes = await this._requestHost(host, 'GET', `${basePath}/agent/get-osinfo`, null, 1200).catch(
            () => null
          );
          osName = this._parseQgaOsInfo(osRes);
        } else if (type === 'lxc' && ostype && ostype !== 'unmanaged') {
          osName = ostype;
        }
        return { ostype, osName };
      })
      .catch(() => ({ ostype: '', osName: '' }))
      .then((meta) => {
        entry.at = Date.now();
        entry.value = meta;
        entry.inFlight = null;
        return meta;
      });
    return entry.inFlight;
  }

  async _getGuestTelemetry(host, node, runningQemuVmids = []) {
    if (host.isDemo) return new Map();
    const target = String(process.env.PVE_ISO_RENAME_HOST || '').trim();
    let sshMap = new Map();
    if (target) {
      let matches = false;
      try {
        matches = new URL(host.url).hostname === target;
      } catch {
        matches = false;
      }
      if (matches) {
        sshMap = await this._guestTelemetryCache.get(`${host.id}:${host.url}:${node}`, { host, node });
      }
    }

    const validVmids = Array.isArray(runningQemuVmids)
      ? runningQemuVmids.filter((id) => Number.isInteger(id))
      : [];
    const fsVmids = validVmids.filter((id) => !sshMap.get(id)?.filesystem).slice(0, 16);
    const statusVmids = validVmids.filter((id) => !sshMap.get(id)?.memory).slice(0, 16);
    if (fsVmids.length === 0 && statusVmids.length === 0) return sshMap;

    const [fsProbed, statusProbed] = await Promise.all([
      Promise.all(fsVmids.map(async (vmid) => [vmid, await this._getQgaFilesystemForVm(host, node, vmid)])),
      Promise.all(statusVmids.map(async (vmid) => [vmid, await this._getQemuStatusForVm(host, node, vmid)])),
    ]);

    let merged = null;
    for (const [vmid, fsInfo] of fsProbed) {
      if (!fsInfo) continue;
      if (!merged) merged = new Map(sshMap);
      const existing = merged.get(vmid);
      merged.set(vmid, {
        ...(existing || { vmid, node }),
        checkedAt: existing?.checkedAt || fsInfo.checkedAt,
        filesystem: fsInfo,
      });
    }
    for (const [vmid, statusInfo] of statusProbed) {
      if (!statusInfo) continue;
      if (!merged) merged = new Map(sshMap);
      const existing = merged.get(vmid);
      const next = {
        ...(existing || { vmid, node }),
        checkedAt: existing?.checkedAt || statusInfo.checkedAt,
      };
      if (statusInfo.memory && !next.memory) next.memory = statusInfo.memory;
      if (statusInfo.allocation && !next.allocation) next.allocation = statusInfo.allocation;
      if (statusInfo.hostMemoryBytes > 0 && !(next.hostMemoryBytes > 0)) {
        next.hostMemoryBytes = statusInfo.hostMemoryBytes;
      }
      if (statusInfo.statusMem > 0) next.statusMem = statusInfo.statusMem;
      if (statusInfo.statusMaxMem > 0) next.statusMaxMem = statusInfo.statusMaxMem;
      if (statusInfo.statusMaxDisk > 0) next.statusMaxDisk = statusInfo.statusMaxDisk;
      merged.set(vmid, next);
    }
    return merged || sshMap;
  }

  _loadGuestTelemetrySnapshot(host, node, operation) {
    const target = process.env.PVE_ISO_RENAME_HOST;
    return new Promise((resolve) => {
      const child = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=3', '-o', 'UserKnownHostsFile=/run/secrets/pve_iso_known_hosts', '-i', '/run/secrets/pve_iso_rename_key', 'root@' + target], {stdio: ['pipe', 'pipe', 'pipe']});
      let output = '', settled = false;
      const finish = (value = null) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => { child.kill('SIGKILL'); finish(); }, 6500);
      child.stdout.on('data', (chunk) => { output += chunk; if (output.length > 262144) { child.kill('SIGKILL'); finish(); } });
      child.stderr.resume();
      child.on('error', () => finish());
      child.on('close', (code) => {
        try {
          const data = JSON.parse(output);
          if (code !== 0 || !data.ok || data.node !== node || !Array.isArray(data.guests)) return finish();
          finish(new Map(data.guests.filter((g) => g.node === node && Number.isInteger(g.vmid)).map((g) => [g.vmid, g])));
        } catch { finish(); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({operation}));
    });
  }

  async _fetchSingleHostOverview(host) {
    const [versionRes, nodesRes, permsRes] = await Promise.all([
      this._requestHost(host, 'GET', '/api2/json/version').catch(() => null),
      this._requestHost(host, 'GET', '/api2/json/nodes'),
      this._requestHost(host, 'GET', '/api2/json/access/permissions').catch(() => ({})),
    ]);

    const capabilities = parseCapabilities(permsRes);
    const protectedSet = new Set(host.protectedVmids || []);
    const ipHints = host.vmIpHints || {};
    const rawNodes = Array.isArray(nodesRes) ? nodesRes : [];

    const nodes = [];
    const vms = [];
    const storages = [];
    const rrd = [];
    const tasks = [];

    await Promise.all(
      rawNodes.map(async (rawNode) => {
        const nodeName = String(rawNode?.node || '').trim();
        if (!nodeName || !NODE_RE.test(nodeName)) return;
        this._lastNodeHostIndex.set(nodeName, host.id);
        const isOnline = String(rawNode.status || '').toLowerCase() === 'online';

        const [statusRes, qemuRes, lxcRes, storageRes, tasksRes, rrdRes] = isOnline
          ? await Promise.all([
              this._requestHost(host, 'GET', `/api2/json/nodes/${encodeURIComponent(nodeName)}/status`).catch(() => null),
              this._requestHost(host, 'GET', `/api2/json/nodes/${encodeURIComponent(nodeName)}/qemu`).catch(() => []),
              this._requestHost(host, 'GET', `/api2/json/nodes/${encodeURIComponent(nodeName)}/lxc`).catch(() => []),
              this._requestHost(host, 'GET', `/api2/json/nodes/${encodeURIComponent(nodeName)}/storage`).catch(() => []),
              this._requestHost(host, 'GET', `/api2/json/nodes/${encodeURIComponent(nodeName)}/tasks?limit=15`).catch(() => []),
              this._requestHost(host, 'GET', `/api2/json/nodes/${encodeURIComponent(nodeName)}/rrddata?timeframe=hour`).catch(() => []),
            ])
          : [null, [], [], [], [], []];

        const memUsed = Number(statusRes?.memory?.used ?? rawNode.mem ?? 0);
        const memTotal = Number(statusRes?.memory?.total ?? rawNode.maxmem ?? 0);
        const diskUsed = Number(statusRes?.rootfs?.used ?? rawNode.disk ?? 0);
        const diskTotal = Number(statusRes?.rootfs?.total ?? rawNode.maxdisk ?? 0);
        const cpuRatio = Number(statusRes?.cpu ?? rawNode.cpu ?? 0);
        const maxcpu = Number(statusRes?.cpuinfo?.cpus ?? rawNode.maxcpu ?? 0);

        nodes.push({
          hostId: host.id,
          hostName: host.name,
          node: nodeName,
          status: String(rawNode.status || 'unknown'),
          online: isOnline,
          cpuPct: round1(cpuRatio * 100),
          maxcpu,
          mem: memUsed,
          maxmem: memTotal,
          memPct: memTotal > 0 ? round1((memUsed / memTotal) * 100) : 0,
          disk: diskUsed,
          maxdisk: diskTotal,
          diskPct: diskTotal > 0 ? round1((diskUsed / diskTotal) * 100) : 0,
          uptimeSec: Number(statusRes?.uptime ?? rawNode.uptime ?? 0),
          loadavg: Array.isArray(statusRes?.loadavg) ? statusRes.loadavg.map(String) : [],
          pveversion: String(statusRes?.pveversion || versionRes?.version || ''),
          kernel: String(statusRes?.kversion || ''),
          cpuModel: String(statusRes?.cpuinfo?.model || ''),
        });

        const rawQemuList = (Array.isArray(qemuRes) ? qemuRes : []).filter((q) => Number(q.template || 0) !== 1);
        const rawLxcList = (Array.isArray(lxcRes) ? lxcRes : []).filter((c) => Number(c.template || 0) !== 1);
        const runningQemuVmids = isOnline
          ? rawQemuList
              .filter((q) => String(q.status || '').toLowerCase() === 'running')
              .map((q) => Number(q.vmid))
              .filter((id) => Number.isInteger(id))
          : [];
        const guestOsTargets = isOnline
          ? [
              ...rawQemuList.map((q) => ({
                type: 'qemu',
                vmid: Number(q.vmid),
                running: String(q.status || '').toLowerCase() === 'running',
              })),
              ...rawLxcList.map((c) => ({
                type: 'lxc',
                vmid: Number(c.vmid),
                running: String(c.status || '').toLowerCase() === 'running',
              })),
            ].filter((t) => Number.isInteger(t.vmid))
          : [];
        const [telemetry, guestOsEntries] = await Promise.all([
          isOnline ? this._getGuestTelemetry(host, nodeName, runningQemuVmids) : Promise.resolve(new Map()),
          Promise.all(
            guestOsTargets.map(async (t) => [
              `${t.type}:${t.vmid}`,
              await this._getGuestOsMeta(host, nodeName, t.type, t.vmid, { running: t.running }),
            ])
          ),
        ]);
        const guestOsMap = new Map(guestOsEntries);
        const mapGuest = (g, type) => {
          const vmid = Number(g.vmid);
          if (!Number.isInteger(vmid)) return null;
          this._lastGuestHostIndex.set(`${nodeName}:${type}:${vmid}`, host.id);
          const sample = telemetry.get(vmid);
          const osMeta = guestOsMap.get(`${type}:${vmid}`) || null;
          const listMem = Number(g.mem || 0);
          const listMaxMem = Number(g.maxmem || 0);
          const listMaxDisk = Number(g.maxdisk || 0);
          const gMem = listMem > 0 ? listMem : (sample?.statusMem > 0 ? sample.statusMem : 0);
          const gMaxMem = listMaxMem > 0 ? listMaxMem : (sample?.statusMaxMem > 0 ? sample.statusMaxMem : 0);
          const gMaxDisk = listMaxDisk > 0 ? listMaxDisk : (sample?.statusMaxDisk > 0 ? sample.statusMaxDisk : 0);
          return applyGuestTelemetry({
            hostId: host.id,
            hostName: host.name,
            node: nodeName,
            type,
            vmid,
            name: String(g.name || `${type}-${vmid}`),
            status: String(g.status || 'unknown'),
            protected: protectedSet.has(vmid),
            ipHint: ipHints[String(vmid)] || '',
            cpuPct: round1(Number(g.cpu || 0) * 100),
            memPct: gMaxMem > 0 ? round1((gMem / gMaxMem) * 100) : 0,
            uptimeSec: Number(g.uptime || 0),
            maxmem: gMaxMem,
            mem: gMem,
            maxdisk: gMaxDisk,
            disk: g.disk,
            cpus: Number(g.cpus || 0),
            tags: String(g.tags || ''),
            ostype: String(osMeta?.ostype || ''),
            osName: String(osMeta?.osName || ''),
          }, sample);
        };

        for (const q of rawQemuList) {
          const item = mapGuest(q, 'qemu');
          if (item) vms.push(item);
        }
        for (const c of rawLxcList) {
          const item = mapGuest(c, 'lxc');
          if (item) vms.push(item);
        }

        for (const s of Array.isArray(storageRes) ? storageRes : []) {
          const enabled = Number(s.enabled ?? 1) !== 0;
          const active = Number(s.active ?? 0) === 1;
          const online = enabled ? active : true;
          const total = Number(s.total || 0);
          const used = Number(s.used || 0);
          const avail = Number(s.avail || Math.max(0, total - used));
          storages.push({
            hostId: host.id,
            hostName: host.name,
            node: nodeName,
            storage: String(s.storage || ''),
            type: String(s.type || ''),
            content: String(s.content || ''),
            active,
            enabled,
            online,
            status: online ? 'available' : 'offline',
            used,
            total,
            avail,
            usedPct: total > 0 ? round1((used / total) * 100) : 0,
          });
        }

        for (const t of Array.isArray(tasksRes) ? tasksRes : []) {
          const statusStr = String(t.status || '');
          const running = !t.endtime && !statusStr;
          const ok = running ? true : statusStr === 'OK' || statusStr.startsWith('WARNINGS:');
          const start = Number(t.starttime || 0);
          const end = Number(t.endtime || 0);
          tasks.push({
            hostId: host.id,
            hostName: host.name,
            node: nodeName,
            upid: String(t.upid || ''),
            type: String(t.type || ''),
            id: String(t.id || ''),
            user: String(t.user || ''),
            status: statusStr || (running ? 'running' : 'unknown'),
            ok,
            starttime: start,
            endtime: end,
            durationSec: end > start ? end - start : 0,
          });
        }

        for (const pt of Array.isArray(rrdRes) ? rrdRes.slice(-24) : []) {
          const t = Number(pt.time || 0);
          if (!t) continue;
          const dt = new Date(t * 1000);
          const label = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
          const ptMemTotal = Number(pt.memtotal || memTotal || 0);
          const ptMemUsed = Number(pt.memused || 0);
          rrd.push({
            hostId: host.id,
            node: nodeName,
            time: t,
            label,
            cpuPct: round1(Number(pt.cpu || 0) * 100),
            memPct: ptMemTotal > 0 ? round1((ptMemUsed / ptMemTotal) * 100) : 0,
            netInMbps: round1((Number(pt.netin || 0) * 8) / 1_000_000),
            netOutMbps: round1((Number(pt.netout || 0) * 8) / 1_000_000),
            loadavg: round1(Number(pt.loadavg || 0)),
          });
        }
      })
    );

    vms.sort((a, b) => a.vmid - b.vmid);
    tasks.sort((a, b) => (b.starttime || 0) - (a.starttime || 0));

    return {
      host,
      status: 'connected',
      version: versionRes || { version: '', release: '', repoid: '' },
      capabilities,
      nodes,
      vms,
      storages,
      rrd,
      tasks: tasks.slice(0, 15),
    };
  }

  async getOverview({ hostId = '' } = {}) {
    if (this._isDemoEffective()) {
      return this._buildDemoOverview();
    }

    const allHosts = this._getConfiguredHostsWithSecrets();
    const enabledHosts = allHosts.filter((h) => h.enabled);

    if (enabledHosts.length === 0 && !(hostId && hostId !== 'all')) {
      const hostsSummary = allHosts.map((h) =>
        this._sanitizeHostSummary(h, {
          mode: 'live',
          status: 'disabled',
          version: '',
          error: '',
          nodesCount: 0,
          guestsCount: 0,
        })
      );
      return {
        status: 'unconfigured',
        mode: 'unconfigured',
        configured: false,
        message: allHosts.length === 0 ? 'PVE is not configured' : 'No enabled PVE hosts configured',
        version: { version: '', release: '', repoid: '' },
        publicUrl: this.config?.pve?.publicUrl || '',
        activeHostId: 'all',
        hosts: hostsSummary,
        capabilities: emptyCapabilities(),
        nodes: [],
        vms: [],
        storages: [],
        rrd: [],
        tasks: [],
        summary: {
          ...this._computeSummary({ nodes: [], vms: [], storages: [], tasks: [] }),
          totalHosts: hostsSummary.length,
          onlineHosts: 0,
          totalVms: 0,
          runningVms: 0,
          totalCpus: 0,
          usedMem: 0,
          totalMem: 0,
        },
      };
    }

    let targetHosts;
    if (hostId && hostId !== 'all') {
      const found = allHosts.find((h) => h.id === hostId);
      if (!found) {
        throw createHttpError(404, `PVE host not found: ${hostId}`);
      }
      targetHosts = [found];
    } else {
      targetHosts = enabledHosts;
    }

    const settled = await Promise.all(
      targetHosts.map(async (h) => {
        try {
          return await this._fetchSingleHostOverview(h);
        } catch (err) {
          return {
            host: h,
            status: 'error',
            error: err.message,
            version: { version: '', release: '', repoid: '' },
            capabilities: emptyCapabilities(),
            nodes: [],
            vms: [],
            storages: [],
            rrd: [],
            tasks: [],
          };
        }
      })
    );

    const settledById = new Map(settled.map((s) => [s.host.id, s]));
    const hostsSummary = allHosts.map((h) => {
      const st = settledById.get(h.id);
      return this._sanitizeHostSummary(h, {
        mode: 'live',
        status: !h.enabled ? 'disabled' : st ? st.status : 'idle',
        version: st?.version?.version || '',
        error: st?.error || '',
        nodesCount: st ? st.nodes.length : 0,
        guestsCount: st ? st.vms.length : 0,
      });
    });

    const nodes = settled.flatMap((s) => s.nodes);
    const vms = settled.flatMap((s) => s.vms).sort((a, b) => a.vmid - b.vmid);
    const storages = settled.flatMap((s) => s.storages);
    const tasks = settled
      .flatMap((s) => s.tasks)
      .sort((a, b) => (b.starttime || 0) - (a.starttime || 0))
      .slice(0, 20);
    const rrd = settled.find((s) => s.rrd.length > 0)?.rrd || [];

    const capabilities = {
      canAudit: settled.some((s) => s.capabilities.canAudit),
      canPower: settled.some((s) => s.capabilities.canPower),
      canSnapshot: settled.some((s) => s.capabilities.canSnapshot),
      canConsole: settled.some((s) => s.capabilities.canConsole),
      canConfig: settled.some((s) => s.capabilities.canConfig),
      canRename: settled.some((s) => s.capabilities.canRename),
      canBackup: settled.some((s) => s.capabilities.canBackup),
      canStorage: settled.some((s) => s.capabilities.canStorage),
      canSysModify: settled.some((s) => s.capabilities.canSysModify),
      canSysConsole: settled.some((s) => s.capabilities.canSysConsole),
      canAllocate: settled.some((s) => s.capabilities.canAllocate),
    };

    const okCount = settled.filter((s) => s.status === 'connected').length;
    const errList = settled.filter((s) => s.status === 'error');
    const overallStatus =
      okCount === settled.length && settled.length > 0
        ? 'connected'
        : okCount > 0
          ? 'degraded'
          : 'error';
    const primaryHost = targetHosts[0] || enabledHosts[0] || allHosts[0] || null;
    const primarySettled = settled.find((s) => s.status === 'connected') || settled[0];

    return {
      mode: 'live',
      status: overallStatus,
      message: errList.map((e) => `${e.host.name}: ${e.error}`).join('; '),
      version: primarySettled?.version || { version: '', release: '', repoid: '' },
      publicUrl: primaryHost?.publicUrl || this.config?.pve?.publicUrl || '',
      activeHostId: hostId && hostId !== 'all' ? hostId : targetHosts.length === 1 ? targetHosts[0].id : 'all',
      hosts: hostsSummary,
      capabilities,
      nodes,
      vms,
      storages,
      rrd,
      tasks,
      summary: this._computeSummary({ nodes, vms, storages, tasks }),
    };
  }

  async testHostConnection({ id = '', url = '', apiToken = '', tlsInsecure = undefined } = {}) {
    let baseHost = null;
    if (id) {
      baseHost = this.getHostWithSecret(id);
      if (!baseHost && id !== 'demo') {
        throw createHttpError(404, `PVE host not found: ${id}`);
      }
    }

    const effectiveUrl = String(url || baseHost?.url || '').trim().replace(/\/+$/, '');
    if (!effectiveUrl || !isValidHttpUrl(effectiveUrl, { allowEmpty: false })) {
      throw createHttpError(400, 'PVE url must be a valid http:// or https:// URL');
    }
    const effectiveToken = String(apiToken || baseHost?.apiToken || '').trim();
    const effectiveInsecure =
      tlsInsecure !== undefined ? Boolean(tlsInsecure) : Boolean(baseHost?.tlsInsecure);

    const probeHost = {
      id: id || 'test',
      name: baseHost?.name || 'test',
      url: effectiveUrl,
      apiToken: effectiveToken,
      tlsInsecure: effectiveInsecure,
    };

    try {
      const [versionRes, nodesRes, permsRes] = await Promise.all([
        this._requestHost(probeHost, 'GET', '/api2/json/version'),
        this._requestHost(probeHost, 'GET', '/api2/json/nodes'),
        this._requestHost(probeHost, 'GET', '/api2/json/access/permissions').catch(() => ({})),
      ]);
      const nodes = (Array.isArray(nodesRes) ? nodesRes : []).map((n) => ({
        node: String(n.node || ''),
        status: String(n.status || 'unknown'),
        maxcpu: Number(n.maxcpu || 0),
        maxmem: Number(n.maxmem || 0),
      }));
      return {
        ok: true,
        version: versionRes || {},
        nodes,
        capabilities: parseCapabilities(permsRes),
      };
    } catch (err) {
      return {
        ok: false,
        version: null,
        nodes: [],
        capabilities: emptyCapabilities(),
        error: err.message,
      };
    }
  }

  _findDemoGuest(node, type, vmid) {
    const guest = this._demoGuests.find(
      (g) => g.node === node && g.type === type && g.vmid === vmid
    );
    if (!guest) {
      throw createHttpError(404, `PVE guest ${type}/${vmid} on node ${node} not found`);
    }
    return guest;
  }

  async getGuestDetail(rawNode, rawType, rawVmid, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });
    const protectedSet = new Set(host.protectedVmids || []);
    const ipHints = host.vmIpHints || {};

    if (host.isDemo) {
      const guest = this._findDemoGuest(node, type, vmid);
      const parsedCfg = parseGuestConfig(guest.config, type);
      const ips = [...(guest.agentIps || [])];
      const hint = ipHints[String(vmid)] || guest.ipHint || '';
      if (hint && !ips.some((i) => i.ip === hint)) {
        ips.push({ interface: 'hint', type: hint.includes(':') ? 'ipv6' : 'ipv4', ip: hint, prefix: 0 });
      }
      return this._applyDemoGuestTelemetry(
        {
          hostId: host.id,
          hostName: host.name,
          node: guest.node,
          type: guest.type,
          vmid: guest.vmid,
          name: guest.name,
          status: guest.status,
          protected: protectedSet.has(vmid),
          ipHint: hint,
          ips,
          cpus: guest.cpus,
          cpuPct: guest.status === 'running' ? round1(guest.cpu * 100) : 0,
          mem: guest.status === 'running' ? guest.mem : 0,
          maxmem: guest.maxmem,
          memPct: guest.maxmem > 0 && guest.status === 'running' ? round1((guest.mem / guest.maxmem) * 100) : 0,
          maxdisk: guest.maxdisk,
          uptimeSec: guest.status === 'running' ? guest.uptime : 0,
          tags: guest.tags || '',
          ...parsedCfg,
          snapshots: normalizeSnapshots(guest.snapshots),
          capabilities: { ...this._demoCapabilities },
        },
        guest
      );
    }

    const basePath = `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}`;
    const [cfgRes, snapRes, statusRes, agentRes, permsRes] = await Promise.all([
      this._requestHost(host, 'GET', `${basePath}/config`),
      this._requestHost(host, 'GET', `${basePath}/snapshot`).catch(() => []),
      this._requestHost(host, 'GET', `${basePath}/status/current`),
      type === 'qemu'
        ? this._requestHost(host, 'GET', `${basePath}/agent/network-get-interfaces`).catch(() => null)
        : Promise.resolve(null),
      this._requestHost(host, 'GET', '/api2/json/access/permissions').catch(() => ({})),
    ]);

    const parsedCfg = parseGuestConfig(cfgRes || {}, type);
    if (parsedCfg.ostype) {
      this._seedGuestOsCache(host, node, type, vmid, { ostype: parsedCfg.ostype });
    }
    const cachedOs = this._guestOsCache.get(`${host.id}:${host.url}:${node}:${type}:${vmid}`)?.value;
    const ips = extractAgentIps(agentRes);
    if (type === 'lxc') {
      for (const net of parsedCfg.networks) {
        if (net.ip && net.ip !== 'dhcp') {
          const cleanIp = net.ip.split('/')[0];
          if (cleanIp && !ips.some((i) => i.ip === cleanIp)) {
            ips.push({
              interface: net.name,
              type: cleanIp.includes(':') ? 'ipv6' : 'ipv4',
              ip: cleanIp,
              prefix: Number(net.ip.split('/')[1] || 0),
            });
          }
        }
      }
    }
    const hint = ipHints[String(vmid)] || '';
    if (hint && !ips.some((i) => i.ip === hint)) {
      ips.push({ interface: 'hint', type: hint.includes(':') ? 'ipv6' : 'ipv4', ip: hint, prefix: 0 });
    }

    const mem = Number(statusRes?.mem || 0);
    const maxmem = Number(statusRes?.maxmem || 0);

    const isRunningQemu = type === 'qemu' && String(statusRes?.status || '').toLowerCase() === 'running';
    if (isRunningQemu && statusRes && typeof statusRes === 'object' && !Array.isArray(statusRes)) {
      this._seedQemuStatusCache(host, node, vmid, statusRes);
    }
    const telemetry = await this._getGuestTelemetry(host, node, isRunningQemu ? [vmid] : []);
    const sample = telemetry.get(vmid);
    const resolvedMem = mem > 0 ? mem : (sample?.statusMem > 0 ? sample.statusMem : 0);
    const resolvedMaxMem = maxmem > 0 ? maxmem : (sample?.statusMaxMem > 0 ? sample.statusMaxMem : 0);
    const rawMaxDisk = Number(statusRes?.maxdisk || 0);
    const resolvedMaxDisk = rawMaxDisk > 0 ? rawMaxDisk : (sample?.statusMaxDisk > 0 ? sample.statusMaxDisk : 0);
    return applyGuestTelemetry({
      hostId: host.id,
      hostName: host.name,
      node,
      type,
      vmid,
      name: String(cfgRes?.name || cfgRes?.hostname || statusRes?.name || `${type}-${vmid}`),
      status: String(statusRes?.status || 'unknown'),
      protected: protectedSet.has(vmid),
      ipHint: hint,
      ips,
      cpus: Number(statusRes?.cpus || parsedCfg.cores || 0),
      cpuPct: round1(Number(statusRes?.cpu || 0) * 100),
      mem: resolvedMem,
      maxmem: resolvedMaxMem,
      memPct: resolvedMaxMem > 0 ? round1((resolvedMem / resolvedMaxMem) * 100) : 0,
      maxdisk: resolvedMaxDisk,
      disk: statusRes?.disk,
      uptimeSec: Number(statusRes?.uptime || 0),
      tags: String(statusRes?.tags || cfgRes?.tags || ''),
      osName: String(cachedOs?.osName || (type === 'lxc' && parsedCfg.ostype && parsedCfg.ostype !== 'unmanaged' ? parsedCfg.ostype : '')),
      ...parsedCfg,
      snapshots: normalizeSnapshots(snapRes),
      capabilities: parseCapabilities(permsRes, vmid),
    }, sample);
  }

  async _getLiveGuestMetaAndCaps(host, node, type, vmid) {
    const basePath = `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}`;
    const [statusRes, permsRes] = await Promise.all([
      this._requestHost(host, 'GET', `${basePath}/status/current`),
      this._requestHost(host, 'GET', '/api2/json/access/permissions').catch(() => ({})),
    ]);
    return {
      guestName: String(statusRes?.name || `${type}-${vmid}`),
      status: String(statusRes?.status || 'unknown'),
      capabilities: parseCapabilities(permsRes, vmid),
    };
  }

  _assertProtectedLock(host, vmid, vmName, action, { forceProtected, confirmVmName } = {}) {
    const protectedSet = new Set(host.protectedVmids || []);
    if (!protectedSet.has(vmid)) return;
    const confirmed =
      forceProtected === true &&
      typeof confirmVmName === 'string' &&
      confirmVmName.trim() === vmName;
    if (!confirmed) {
      throw createHttpError(
        403,
        `Protected VM ${vmid} (${vmName}) requires forceProtected=true and exact confirmVmName="${vmName}" for ${action}`,
        {
          errorCode: 'protected_vm_locked',
          extra: { vmid, vmName, action },
        }
      );
    }
  }

  async powerAction(rawNode, rawType, rawVmid, rawAction, { forceProtected = false, confirmVmName = '', hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const action = validatePowerAction(rawAction);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      if (!this._demoCapabilities.canPower) {
        throw createHttpError(403, 'PVE API token lacks VM.PowerMgmt privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.PowerMgmt' },
        });
      }
      const guest = this._findDemoGuest(node, type, vmid);
      if (DESTRUCTIVE_POWER_ACTIONS.has(action)) {
        this._assertProtectedLock(host, vmid, guest.name, action, { forceProtected, confirmVmName });
      }
      if (action === 'start' || action === 'resume') {
        guest.status = 'running';
        guest.uptime = Math.max(1, guest.uptime || 1);
      } else if (action === 'shutdown' || action === 'stop') {
        guest.status = 'stopped';
        guest.uptime = 0;
      } else if (action === 'suspend') {
        guest.status = 'paused';
      } else if (action === 'reboot' || action === 'reset') {
        guest.status = 'running';
        guest.uptime = 1;
      }
      const nowSec = Math.floor(Date.now() / 1000);
      this._demoTaskSeq += 1;
      const upid = `UPID:${node}:0000D${String(this._demoTaskSeq).padStart(3, '0')}:00120000:${nowSec.toString(16)}:${type === 'qemu' ? 'qm' : 'vz'}${action}:${vmid}:demo@pam:`;
      this._demoTasks.unshift({
        hostId: 'demo',
        hostName: host.name,
        node,
        upid,
        type: `${type === 'qemu' ? 'qm' : 'vz'}${action}`,
        id: String(vmid),
        user: 'demo@pam',
        status: 'OK',
        ok: true,
        starttime: nowSec,
        endtime: nowSec + 1,
        durationSec: 1,
      });
      return { ok: true, upid, hostId: host.id, node, type, vmid, vmName: guest.name, action, status: guest.status };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canPower) {
      throw createHttpError(403, 'PVE API token lacks VM.PowerMgmt privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.PowerMgmt' },
      });
    }
    if (DESTRUCTIVE_POWER_ACTIONS.has(action)) {
      this._assertProtectedLock(host, vmid, guestName, action, { forceProtected, confirmVmName });
    }

    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/status/${action}`
    );
    return {
      ok: true,
      upid: String(upid || ''),
      hostId: host.id,
      node,
      type,
      vmid,
      vmName: guestName,
      action,
    };
  }

  async createSnapshot(rawNode, rawType, rawVmid, { snapname: rawSnapname, description = '', vmstate = false, hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const snapname = validateSnapname(rawSnapname);
    const cleanDesc = String(description || '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, 255);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      if (!this._demoCapabilities.canSnapshot) {
        throw createHttpError(403, 'PVE API token lacks VM.Snapshot privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Snapshot' },
        });
      }
      const guest = this._findDemoGuest(node, type, vmid);
      if (guest.snapshots.some((s) => s.name === snapname)) {
        throw createHttpError(409, `Snapshot "${snapname}" already exists`);
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const snap = {
        name: snapname,
        description: cleanDesc,
        snaptime: nowSec,
        vmstate: type === 'qemu' ? Boolean(vmstate) : false,
        parent: guest.snapshots[0]?.name || '',
      };
      guest.snapshots.unshift(snap);
      this._demoTaskSeq += 1;
      const upid = `UPID:${node}:0000S${String(this._demoTaskSeq).padStart(3, '0')}:00120000:${nowSec.toString(16)}:qmsnapshot:${vmid}:demo@pam:`;
      this._demoTasks.unshift({
        hostId: 'demo',
        hostName: host.name,
        node,
        upid,
        type: 'qmsnapshot',
        id: String(vmid),
        user: 'demo@pam',
        status: 'OK',
        ok: true,
        starttime: nowSec,
        endtime: nowSec + 2,
        durationSec: 2,
      });
      return { ok: true, upid, snapname, snapshot: snap, hostId: host.id, vmName: guest.name };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canSnapshot) {
      throw createHttpError(403, 'PVE API token lacks VM.Snapshot privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Snapshot' },
      });
    }

    const form = { snapname, description: cleanDesc };
    if (type === 'qemu' && vmstate) form.vmstate = 1;
    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/snapshot`,
      form
    );
    return { ok: true, upid: String(upid || ''), snapname, hostId: host.id, vmName: guestName };
  }

  async rollbackSnapshot(rawNode, rawType, rawVmid, rawSnapname, { forceProtected = false, confirmVmName = '', hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const snapname = validateSnapname(rawSnapname);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      if (!this._demoCapabilities.canSnapshot) {
        throw createHttpError(403, 'PVE API token lacks VM.Snapshot privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Snapshot' },
        });
      }
      const guest = this._findDemoGuest(node, type, vmid);
      this._assertProtectedLock(host, vmid, guest.name, 'rollback', { forceProtected, confirmVmName });
      const snap = guest.snapshots.find((s) => s.name === snapname);
      if (!snap) {
        throw createHttpError(404, `Snapshot "${snapname}" not found`);
      }
      const nowSec = Math.floor(Date.now() / 1000);
      this._demoTaskSeq += 1;
      const upid = `UPID:${node}:0000R${String(this._demoTaskSeq).padStart(3, '0')}:00120000:${nowSec.toString(16)}:qmrollback:${vmid}:demo@pam:`;
      this._demoTasks.unshift({
        hostId: 'demo',
        hostName: host.name,
        node,
        upid,
        type: 'qmrollback',
        id: String(vmid),
        user: 'demo@pam',
        status: 'OK',
        ok: true,
        starttime: nowSec,
        endtime: nowSec + 2,
        durationSec: 2,
      });
      return { ok: true, upid, snapname, hostId: host.id, vmName: guest.name };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canSnapshot) {
      throw createHttpError(403, 'PVE API token lacks VM.Snapshot privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Snapshot' },
      });
    }
    this._assertProtectedLock(host, vmid, guestName, 'rollback', { forceProtected, confirmVmName });

    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/snapshot/${encodeURIComponent(snapname)}/rollback`
    );
    return { ok: true, upid: String(upid || ''), snapname, hostId: host.id, vmName: guestName };
  }

  async deleteSnapshot(rawNode, rawType, rawVmid, rawSnapname, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const snapname = validateSnapname(rawSnapname);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      if (!this._demoCapabilities.canSnapshot) {
        throw createHttpError(403, 'PVE API token lacks VM.Snapshot privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Snapshot' },
        });
      }
      const guest = this._findDemoGuest(node, type, vmid);
      const idx = guest.snapshots.findIndex((s) => s.name === snapname);
      if (idx === -1) {
        throw createHttpError(404, `Snapshot "${snapname}" not found`);
      }
      guest.snapshots.splice(idx, 1);
      const nowSec = Math.floor(Date.now() / 1000);
      this._demoTaskSeq += 1;
      const upid = `UPID:${node}:0000X${String(this._demoTaskSeq).padStart(3, '0')}:00120000:${nowSec.toString(16)}:qmdelsnapshot:${vmid}:demo@pam:`;
      return { ok: true, upid, snapname, hostId: host.id, vmName: guest.name };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canSnapshot) {
      throw createHttpError(403, 'PVE API token lacks VM.Snapshot privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Snapshot' },
      });
    }

    const upid = await this._requestHost(
      host,
      'DELETE',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/snapshot/${encodeURIComponent(snapname)}`
    );
    return { ok: true, upid: String(upid || ''), snapname, hostId: host.id, vmName: guestName };
  }

  async createVncProxy(rawNode, rawType, rawVmid, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      if (!this._demoCapabilities.canConsole) {
        throw createHttpError(403, 'PVE API token lacks VM.Console privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Console' },
        });
      }
      const guest = this._findDemoGuest(node, type, vmid);
      const nowSec = Math.floor(Date.now() / 1000);
      return {
        port: 5900,
        ticket: `PVEVNC:demo-${vmid}-${nowSec}`,
        upid: `UPID:${node}:0000VNC1:00120000:${nowSec.toString(16)}:vncproxy:${vmid}:demo@pam:`,
        hostId: host.id,
        hostName: host.name,
        node,
        type,
        vmid,
        vmName: guest.name,
        isDemo: true,
      };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canConsole) {
      throw createHttpError(403, 'PVE API token lacks VM.Console privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Console' },
      });
    }

    const data = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/vncproxy`,
      { websocket: 1 }
    );
    const port = Number(data?.port || 0);
    const ticket = String(data?.ticket || '');
    if (!port || !ticket) {
      throw createHttpError(502, 'PVE vncproxy returned incomplete ticket or port');
    }

    return {
      port,
      ticket,
      upid: String(data?.upid || ''),
      hostId: host.id,
      hostName: host.name,
      node,
      type,
      vmid,
      vmName: guestName,
      isDemo: false,
    };
  }

  _pushDemoTask(host, node, taskType, id = '', { status = 'OK', ok = true, durationSec = 2 } = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    this._demoTaskSeq += 1;
    const seqHex = String(this._demoTaskSeq).padStart(4, '0');
    const upid = `UPID:${node}:0000${seqHex}:00120000:${nowSec.toString(16)}:${taskType}:${id}:demo@pam:`;
    this._demoTasks.unshift({
      hostId: 'demo',
      hostName: host.name,
      node,
      upid,
      type: taskType,
      id: String(id),
      user: 'demo@pam',
      status,
      ok,
      starttime: nowSec,
      endtime: status === 'running' ? 0 : nowSec + durationSec,
      durationSec: status === 'running' ? 0 : durationSec,
    });
    return upid;
  }

  async _getLiveClusterCaps(host) {
    const permsRes = await this._requestHost(host, 'GET', '/api2/json/access/permissions').catch(() => ({}));
    return parseCapabilities(permsRes);
  }

  // ==================== 1. Multi-Timeframe RRD Monitoring ====================

  async getNodeRrd(rawNode, { timeframe: rawTimeframe = 'hour', hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const timeframe = validateTimeframe(rawTimeframe);
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      if (node !== this._demoNode.node) {
        throw createHttpError(404, `PVE node ${node} not found`);
      }
      const points = buildDemoRrd(timeframe, node).map((p) => ({
        time: p.time,
        label: p.label,
        cpuPct: p.cpuPct,
        memPct: p.memPct,
        netInMbps: p.netInMbps,
        netOutMbps: p.netOutMbps,
        loadavg: p.loadavg,
      }));
      return { hostId: host.id, node, timeframe, points };
    }

    const rrdRes = await this._requestHost(
      host,
      'GET',
      `/api2/json/nodes/${encodeURIComponent(node)}/rrddata?timeframe=${encodeURIComponent(timeframe)}`
    );
    const points = [];
    for (const pt of Array.isArray(rrdRes) ? rrdRes : []) {
      const t = Number(pt.time || 0);
      if (!t) continue;
      const ptMemTotal = Number(pt.memtotal || 0);
      const ptMemUsed = Number(pt.memused || 0);
      points.push({
        time: t,
        label: formatRrdLabel(t, timeframe),
        cpuPct: round1(Number(pt.cpu || 0) * 100),
        memPct: ptMemTotal > 0 ? round1((ptMemUsed / ptMemTotal) * 100) : 0,
        netInMbps: round1((Number(pt.netin || 0) * 8) / 1_000_000),
        netOutMbps: round1((Number(pt.netout || 0) * 8) / 1_000_000),
        loadavg: round1(Number(pt.loadavg || 0)),
      });
    }
    return { hostId: host.id, node, timeframe, points };
  }

  async getGuestRrd(rawNode, rawType, rawVmid, { timeframe: rawTimeframe = 'hour', hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const timeframe = validateTimeframe(rawTimeframe);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      const guest = this._findDemoGuest(node, type, vmid);
      const points = buildDemoGuestRrd(guest, timeframe);
      return { hostId: host.id, node, type, vmid, timeframe, points };
    }

    const rrdRes = await this._requestHost(
      host,
      'GET',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/rrddata?timeframe=${encodeURIComponent(timeframe)}`
    );
    const points = [];
    for (const pt of Array.isArray(rrdRes) ? rrdRes : []) {
      const t = Number(pt.time || 0);
      if (!t) continue;
      const maxmem = Number(pt.maxmem || 0);
      const mem = Number(pt.mem || 0);
      points.push({
        time: t,
        label: formatRrdLabel(t, timeframe),
        cpuPct: round1(Number(pt.cpu || 0) * 100),
        memPct: maxmem > 0 ? round1((mem / maxmem) * 100) : 0,
        netInMbps: round1((Number(pt.netin || 0) * 8) / 1_000_000),
        netOutMbps: round1((Number(pt.netout || 0) * 8) / 1_000_000),
        diskReadMbps: round1(Number(pt.diskread || 0) / (1024 * 1024)),
        diskWriteMbps: round1(Number(pt.diskwrite || 0) / (1024 * 1024)),
      });
    }
    return { hostId: host.id, node, type, vmid, timeframe, points };
  }

  // ==================== 2. Single Guest Resource Management ====================

  async renameGuest(rawNode, rawType, rawVmid, rawName, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const { name, field } = validateGuestRename(type, rawName);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });
    const deny = () => createHttpError(403, 'PVE API token lacks VM.Config.Options privilege', {
      errorCode: 'pve_permission_denied', extra: { missingPrivilege: 'VM.Config.Options' },
    });
    if (host.isDemo) {
      if (!this._demoCapabilities.canRename) throw deny();
      const guest = this._findDemoGuest(node, type, vmid);
      const previousName = guest.name;
      guest.name = name;
      guest.config = { ...guest.config, [field]: name };
      return { ok: true, hostId: host.id, node, type, vmid, previousName, name, vmName: name, changed: previousName !== name };
    }
    const { capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canRename) throw deny();
    const path = `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/config`;
    const current = await this._requestHost(host, 'GET', path);
    const previousName = String(current?.[field] || '');
    if (previousName !== name) {
      // Only the name/hostname and the concurrency digest may reach PVE.
      const payload = { [field]: name };
      if (current?.digest) payload.digest = current.digest;
      await this._requestHost(host, 'PUT', path, payload);
    }
    return { ok: true, hostId: host.id, node, type, vmid, previousName, name, vmName: name, changed: previousName !== name };
  }

  async updateGuestConfig(rawNode, rawType, rawVmid, body = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    const payload = {};

    if (body.cores !== undefined && body.cores !== null && body.cores !== '') {
      const cores = Number(body.cores);
      if (!Number.isInteger(cores) || cores < 1 || cores > 128) {
        throw createHttpError(400, 'Invalid cores (must be an integer between 1 and 128)');
      }
      payload.cores = cores;
    }

    if (body.sockets !== undefined && body.sockets !== null && body.sockets !== '') {
      if (type !== 'qemu') {
        throw createHttpError(400, 'sockets is only supported for QEMU VMs');
      }
      const sockets = Number(body.sockets);
      if (!Number.isInteger(sockets) || sockets < 1 || sockets > 8) {
        throw createHttpError(400, 'Invalid sockets (must be an integer between 1 and 8)');
      }
      payload.sockets = sockets;
    }

    if (body.memory !== undefined && body.memory !== null && body.memory !== '') {
      const memory = Number(body.memory);
      if (!Number.isInteger(memory) || memory < 128 || memory > 524288) {
        throw createHttpError(400, 'Invalid memory (must be an integer between 128 and 524288 MB)');
      }
      payload.memory = memory;
    }

    if (body.onboot !== undefined) {
      payload.onboot = Boolean(body.onboot) ? 1 : 0;
    }

    if (body.description !== undefined) {
      if (typeof body.description !== 'string' || body.description.length > 1024) {
        throw createHttpError(400, 'Invalid description (string up to 1024 characters)');
      }
      payload.description = sanitizeDescription(body.description, 1024);
    }

    if (body.tags !== undefined) {
      const tags = String(body.tags ?? '').trim();
      if (tags.length > 200 || (tags && !TAGS_RE.test(tags))) {
        throw createHttpError(400, 'Invalid tags (up to 200 chars, allowed: a-z A-Z 0-9 . _ ; -)');
      }
      payload.tags = tags;
    }

    if (body.cdrom !== undefined) {
      if (type !== 'qemu') {
        throw createHttpError(400, 'CD/DVD ISO mounting is only supported for QEMU VMs');
      }
      const cdrom = String(body.cdrom ?? '').trim();
      if (!cdrom || cdrom.toLowerCase() === 'none') {
        payload.ide2 = 'none,media=cdrom';
      } else {
        if (cdrom.includes('..') || !ISO_VOLID_RE.test(cdrom)) {
          throw createHttpError(400, 'Invalid ISO volume ID format (expected "<storage>:iso/<name>.iso")');
        }
        payload.ide2 = `${cdrom},media=cdrom`;
      }
    }

    const wantsNet0 =
      body.net0Bridge !== undefined ||
      body.net0Disconnect !== undefined ||
      body.net0Tag !== undefined;
    let validatedNetBridge;
    let validatedNetDisconnect;
    let validatedNetTag;

    if (wantsNet0) {
      if (body.net0Bridge !== undefined) {
        const br = String(body.net0Bridge ?? '').trim();
        if (!BRIDGE_RE.test(br)) {
          throw createHttpError(400, 'Invalid net0Bridge (expected 1-32 alphanumeric, ., _, -)');
        }
        validatedNetBridge = br;
      }
      if (body.net0Disconnect !== undefined) {
        validatedNetDisconnect = Boolean(body.net0Disconnect);
      }
      if (body.net0Tag !== undefined) {
        if (body.net0Tag === '' || body.net0Tag === null || body.net0Tag === 0) {
          validatedNetTag = '';
        } else {
          const vlan = Number(body.net0Tag);
          if (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094) {
            throw createHttpError(400, 'Invalid net0Tag VLAN ID (must be 1..4094 or empty)');
          }
          validatedNetTag = vlan;
        }
      }
    }

    if (Object.keys(payload).length === 0 && !wantsNet0) {
      throw createHttpError(400, 'No valid configuration fields provided');
    }

    if (host.isDemo) {
      if (!this._demoCapabilities.canConfig) {
        throw createHttpError(403, 'PVE API token lacks VM.Config.* privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Config.Options' },
        });
      }
      const guest = this._findDemoGuest(node, type, vmid);
      if (wantsNet0) {
        if (!guest.config?.net0) {
          throw createHttpError(400, 'Guest has no net0 interface configured');
        }
        payload.net0 = updateNetConfigString(guest.config.net0, {
          bridge: validatedNetBridge,
          disconnect: validatedNetDisconnect,
          tag: validatedNetTag,
          isQemu: type === 'qemu',
        });
      }
      Object.assign(guest.config, payload);
      if (payload.cores !== undefined || payload.sockets !== undefined) {
        const c = Number(guest.config.cores || guest.cpus || 1);
        const s = type === 'qemu' ? Number(guest.config.sockets || 1) : 1;
        guest.cpus = c * s;
      }
      if (payload.memory !== undefined) {
        guest.maxmem = payload.memory * 1024 * 1024;
        if (guest.mem > guest.maxmem) guest.mem = Math.round(guest.maxmem * 0.7);
      }
      if (payload.tags !== undefined) {
        guest.tags = payload.tags;
      }
      this._pushDemoTask(host, node, `${type === 'qemu' ? 'qm' : 'vz'}config`, String(vmid));
      return {
        ok: true,
        hostId: host.id,
        node,
        type,
        vmid,
        vmName: guest.name,
        updatedFields: Object.keys(payload),
      };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canConfig) {
      throw createHttpError(403, 'PVE API token lacks VM.Config.* privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Config.Options' },
      });
    }

    const basePath = `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}`;
    if (wantsNet0) {
      const currentCfg = await this._requestHost(host, 'GET', `${basePath}/config`);
      if (!currentCfg?.net0) {
        throw createHttpError(400, 'Guest has no net0 interface configured');
      }
      payload.net0 = updateNetConfigString(currentCfg.net0, {
        bridge: validatedNetBridge,
        disconnect: validatedNetDisconnect,
        tag: validatedNetTag,
        isQemu: type === 'qemu',
      });
    }

    await this._requestHost(host, 'PUT', `${basePath}/config`, payload);
    return {
      ok: true,
      hostId: host.id,
      node,
      type,
      vmid,
      vmName: guestName,
      updatedFields: Object.keys(payload),
    };
  }

  async resizeGuestDisk(rawNode, rawType, rawVmid, { disk: rawDisk, size: rawSize, hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const disk = String(rawDisk ?? '').trim();
    if (!DISK_KEY_RE.test(disk)) {
      throw createHttpError(400, 'Invalid disk key (expected scsiN, virtioN, sataN, ideN, mpN, or rootfs)');
    }
    const sizeMatch = String(rawSize ?? '').trim().match(RESIZE_INCREMENT_RE);
    if (!sizeMatch) {
      throw createHttpError(400, 'Invalid disk resize increment (only positive +<1..9999><G|M> expansion is allowed)');
    }
    const amount = Number.parseInt(sizeMatch[1], 10);
    const unit = sizeMatch[2].toUpperCase();
    if (!Number.isInteger(amount) || amount <= 0) {
      throw createHttpError(400, 'Disk resize increment must be positive');
    }
    const normalizedSize = `+${amount}${unit}`;
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      if (!this._demoCapabilities.canConfig) {
        throw createHttpError(403, 'PVE API token lacks VM.Config.Disk privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Config.Disk' },
        });
      }
      const guest = this._findDemoGuest(node, type, vmid);
      const rawDiskVal = guest.config?.[disk];
      if (!rawDiskVal) {
        throw createHttpError(404, `Disk "${disk}" not found on guest ${vmid}`);
      }
      const parts = String(rawDiskVal).split(',');
      let updated = false;
      let deltaBytes = 0;
      const newParts = parts.map((p) => {
        if (p.trim().startsWith('size=')) {
          const cur = p.trim().slice(5);
          const next = addDiskSizeString(cur, amount, unit);
          deltaBytes = next.deltaBytes;
          updated = true;
          return `size=${next.formatted}`;
        }
        return p;
      });
      if (!updated) {
        const next = addDiskSizeString('0G', amount, unit);
        deltaBytes = next.deltaBytes;
        newParts.push(`size=${next.formatted}`);
      }
      guest.config[disk] = newParts.join(',');
      guest.maxdisk = Number(guest.maxdisk || 0) + deltaBytes;
      this._pushDemoTask(host, node, `${type === 'qemu' ? 'qm' : 'vz'}resize`, String(vmid));
      return { ok: true, hostId: host.id, node, type, vmid, vmName: guest.name, disk, size: normalizedSize };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canConfig) {
      throw createHttpError(403, 'PVE API token lacks VM.Config.Disk privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Config.Disk' },
      });
    }

    await this._requestHost(
      host,
      'PUT',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/resize`,
      { disk, size: normalizedSize }
    );
    return { ok: true, hostId: host.id, node, type, vmid, vmName: guestName, disk, size: normalizedSize };
  }

  async getNextId({ hostId = '' } = {}) {
    const host = this._resolveTargetHost({ hostId });
    if (host.isDemo) {
      const maxId = this._demoGuests.reduce((m, g) => Math.max(m, Number(g.vmid || 0)), 100);
      return { ok: true, nextid: maxId + 1, hostId: host.id };
    }
    const res = await this._requestHost(host, 'GET', '/api2/json/cluster/nextid');
    return { ok: true, nextid: Number(res), hostId: host.id };
  }

  async cloneGuest(rawNode, rawType, rawVmid, body = {}) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    const name = String(body.name ?? '').trim();
    if (!GUEST_NAME_RE.test(name)) {
      throw createHttpError(400, 'Invalid guest name (1-63 chars starting with alphanumeric, allowed: a-z A-Z 0-9 . _ -)');
    }
    const full = body.full !== false;
    let storage = '';
    if (body.storage !== undefined && body.storage !== null && String(body.storage).trim() !== '') {
      storage = validateStorageId(body.storage);
    }
    const description =
      body.description !== undefined ? sanitizeDescription(body.description, 1024) : '';

    let newid;
    if (body.newid === undefined || body.newid === null || String(body.newid).trim() === '') {
      const next = await this.getNextId({ hostId: host.id });
      newid = validateVmid(next.nextid);
    } else {
      newid = validateVmid(body.newid);
    }

    if (host.isDemo) {
      if (!this._demoCapabilities.canAllocate) {
        throw createHttpError(403, 'PVE API token lacks VM.Allocate / VM.Clone privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Clone' },
        });
      }
      const source = this._findDemoGuest(node, type, vmid);
      if (this._demoGuests.some((g) => g.vmid === newid)) {
        throw createHttpError(409, `Target VMID ${newid} already exists`);
      }
      const clonedConfig = { ...source.config };
      if (description) clonedConfig.description = description;
      for (const [k, v] of Object.entries(clonedConfig)) {
        if (DISK_KEY_RE.test(k) && typeof v === 'string') {
          clonedConfig[k] = v
            .replace(`vm-${vmid}-`, `vm-${newid}-`)
            .replace(`subvol-${vmid}-`, `subvol-${newid}-`);
        }
      }
      this._demoGuests.push({
        node: source.node,
        type: source.type,
        vmid: newid,
        name,
        status: 'stopped',
        cpus: source.cpus,
        cpu: 0,
        mem: 0,
        maxmem: source.maxmem,
        maxdisk: source.maxdisk,
        uptime: 0,
        tags: source.tags || '',
        ipHint: '',
        config: clonedConfig,
        agentIps: [],
        snapshots: [],
      });
      const upid = this._pushDemoTask(host, node, `${type === 'qemu' ? 'qm' : 'vz'}clone`, String(vmid));
      return { ok: true, upid, newid, name, hostId: host.id, node, type, sourceVmid: vmid };
    }

    const { capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canAllocate) {
      throw createHttpError(403, 'PVE API token lacks VM.Allocate / VM.Clone privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Clone' },
      });
    }

    const form = {
      newid,
      ...(type === 'qemu' ? { name } : { hostname: name }),
      full: full ? 1 : 0,
      ...(storage ? { storage } : {}),
      ...(description ? { description } : {}),
    };
    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/clone`,
      form
    );
    return {
      ok: true,
      upid: String(upid || ''),
      newid,
      name,
      hostId: host.id,
      node,
      type,
      sourceVmid: vmid,
    };
  }

  async destroyGuest(
    rawNode,
    rawType,
    rawVmid,
    { confirmVmName = '', forceProtected = false, purge = true, hostId = '' } = {}
  ) {
    const node = validateNodeName(rawNode);
    const type = validateGuestType(rawType);
    const vmid = validateVmid(rawVmid);
    const host = this._resolveTargetHost({ hostId, node, type, vmid });

    if (host.isDemo) {
      if (!this._demoCapabilities.canAllocate) {
        throw createHttpError(403, 'PVE API token lacks VM.Allocate privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Allocate' },
        });
      }
      const idx = this._demoGuests.findIndex(
        (g) => g.node === node && g.type === type && g.vmid === vmid
      );
      if (idx === -1) {
        throw createHttpError(404, `PVE guest ${type}/${vmid} on node ${node} not found`);
      }
      const guest = this._demoGuests[idx];
      this._assertProtectedLock(host, vmid, guest.name, 'destroy', { forceProtected, confirmVmName });
      if (typeof confirmVmName !== 'string' || confirmVmName.trim() !== guest.name) {
        throw createHttpError(
          400,
          `Destroying guest ${vmid} requires exact confirmVmName="${guest.name}"`
        );
      }
      if (guest.status !== 'stopped') {
        throw createHttpError(409, '请先停止虚拟机/容器后再销毁');
      }
      this._demoGuests.splice(idx, 1);
      const upid = this._pushDemoTask(host, node, `${type === 'qemu' ? 'qm' : 'vz'}destroy`, String(vmid));
      return { ok: true, upid, hostId: host.id, node, type, vmid, vmName: guest.name };
    }

    const { guestName, status, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, type, vmid);
    if (!capabilities.canAllocate) {
      throw createHttpError(403, 'PVE API token lacks VM.Allocate privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Allocate' },
      });
    }
    this._assertProtectedLock(host, vmid, guestName, 'destroy', { forceProtected, confirmVmName });
    if (typeof confirmVmName !== 'string' || confirmVmName.trim() !== guestName) {
      throw createHttpError(
        400,
        `Destroying guest ${vmid} requires exact confirmVmName="${guestName}"`
      );
    }
    if (status !== 'stopped') {
      throw createHttpError(409, '请先停止虚拟机/容器后再销毁');
    }

    const purgeFlag = purge === false ? 0 : 1;
    const upid = await this._requestHost(
      host,
      'DELETE',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}?purge=${purgeFlag}&destroy-unreferenced-disks=1`
    );
    return {
      ok: true,
      upid: String(upid || ''),
      hostId: host.id,
      node,
      type,
      vmid,
      vmName: guestName,
    };
  }

  // ==================== 3. Storage & External Disk Management ====================

  async getStoragesConfig({ hostId = '' } = {}) {
    const host = this._resolveTargetHost({ hostId });
    if (host.isDemo) {
      return {
        hostId: host.id,
        storages: this._demoStorageConfigs.map((s) => ({ ...s })),
      };
    }

    const raw = await this._requestHost(host, 'GET', '/api2/json/storage');
    const storages = (Array.isArray(raw) ? raw : []).map((s) => {
      const name = String(s.storage || '');
      const disable = Number(s.disable || 0) === 1;
      // Whitelist-only sanitization: NEVER return password, encryption-key, keyring, or secrets
      return {
        storage: name,
        type: String(s.type || ''),
        content: String(s.content || ''),
        disable,
        enabled: !disable,
        server: String(s.server || ''),
        share: String(s.share || ''),
        export: String(s.export || ''),
        path: String(s.path || ''),
        datastore: String(s.datastore || ''),
        username: String(s.username || ''),
        nodes: String(s.nodes || ''),
        shared: Number(s.shared || 0) === 1,
        builtin: BUILTIN_STORAGES.has(name),
      };
    });
    return { hostId: host.id, storages };
  }

  async createStorage(body = {}) {
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId });
    const storage = validateStorageId(body.storage);
    const type = String(body.type ?? '').trim().toLowerCase();
    if (!VALID_STORAGE_TYPES.has(type)) {
      throw createHttpError(400, 'Invalid storage type (must be cifs, nfs, pbs, or dir)');
    }
    const content = validateStorageContentList(body.content);

    const form = { storage, type, content };
    const summaryMeta = { server: '', share: '', export: '', path: '', datastore: '', username: '' };

    if (type === 'cifs') {
      const server = String(body.server ?? '').trim();
      const share = String(body.share ?? '').trim();
      if (!SERVER_HOST_RE.test(server)) {
        throw createHttpError(400, 'Invalid CIFS server hostname or IP');
      }
      if (!CIFS_SHARE_RE.test(share)) {
        throw createHttpError(400, 'Invalid CIFS share name');
      }
      form.server = server;
      form.share = share;
      summaryMeta.server = server;
      summaryMeta.share = share;
      if (body.username !== undefined && String(body.username).trim() !== '') {
        const username = String(body.username).trim();
        if (username.length > 128 || /[\x00-\x1f\x7f]/.test(username)) {
          throw createHttpError(400, 'Invalid CIFS username');
        }
        form.username = username;
        summaryMeta.username = username;
      }
      if (body.password !== undefined && String(body.password) !== '') {
        const password = String(body.password);
        if (password.length > 256 || /[\x00-\x1f\x7f]/.test(password)) {
          throw createHttpError(400, 'Invalid CIFS password');
        }
        form.password = password;
      }
      if (body.smbversion !== undefined && String(body.smbversion).trim() !== '') {
        const smbversion = String(body.smbversion).trim();
        if (!VALID_SMB_VERSIONS.has(smbversion)) {
          throw createHttpError(400, 'Invalid SMB version');
        }
        if (smbversion !== 'default') {
          form.smbversion = smbversion;
        }
      }
    } else if (type === 'nfs') {
      const server = String(body.server ?? '').trim();
      if (!SERVER_HOST_RE.test(server)) {
        throw createHttpError(400, 'Invalid NFS server hostname or IP');
      }
      const exp = validateUnixAbsPath(body.export, 'NFS export');
      form.server = server;
      form.export = exp;
      summaryMeta.server = server;
      summaryMeta.export = exp;
    } else if (type === 'pbs') {
      const server = String(body.server ?? '').trim();
      const datastore = String(body.datastore ?? '').trim();
      const username = String(body.username ?? '').trim();
      const password = String(body.password ?? '');
      if (!SERVER_HOST_RE.test(server)) {
        throw createHttpError(400, 'Invalid PBS server hostname or IP');
      }
      if (!DATASTORE_RE.test(datastore)) {
        throw createHttpError(400, 'Invalid PBS datastore name');
      }
      if (!username || username.length > 128 || /[\x00-\x1f\x7f]/.test(username)) {
        throw createHttpError(400, 'Invalid PBS username');
      }
      if (!password || password.length > 256 || /[\x00-\x1f\x7f]/.test(password)) {
        throw createHttpError(400, 'PBS password is required');
      }
      form.server = server;
      form.datastore = datastore;
      form.username = username;
      form.password = password;
      summaryMeta.server = server;
      summaryMeta.datastore = datastore;
      summaryMeta.username = username;
      if (body.fingerprint !== undefined && String(body.fingerprint).trim() !== '') {
        const fp = String(body.fingerprint).trim();
        if (!/^[0-9a-fA-F:]{16,128}$/.test(fp)) {
          throw createHttpError(400, 'Invalid PBS fingerprint');
        }
        form.fingerprint = fp;
      }
    } else if (type === 'dir') {
      const dirPath = validateUnixAbsPath(body.path, 'directory path');
      form.path = dirPath;
      summaryMeta.path = dirPath;
    }

    if (host.isDemo) {
      if (!this._demoCapabilities.canStorage) {
        throw createHttpError(403, 'PVE API token lacks Datastore.Allocate privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'Datastore.Allocate' },
        });
      }
      if (this._demoStorageConfigs.some((s) => s.storage === storage)) {
        throw createHttpError(409, `Storage "${storage}" already exists`);
      }
      const gib = 1024 ** 3;
      this._demoStorageConfigs.push({
        storage,
        type,
        content,
        disable: false,
        enabled: true,
        ...summaryMeta,
        nodes: '',
        shared: type !== 'dir',
        builtin: false,
      });
      this._demoStorages.push({
        hostId: 'demo',
        hostName: 'PVE Demo Cluster',
        node: this._demoNode.node,
        storage,
        type,
        content,
        active: true,
        enabled: true,
        online: true,
        status: 'available',
        used: 12 * gib,
        total: 1000 * gib,
        avail: 988 * gib,
        usedPct: 1.2,
      });
      this._demoStorageContents[storage] = [];
      return { ok: true, storage, type, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canStorage) {
      throw createHttpError(403, 'PVE API token lacks Datastore.Allocate privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'Datastore.Allocate' },
      });
    }

    await this._requestHost(host, 'POST', '/api2/json/storage', form);
    return { ok: true, storage, type, hostId: host.id };
  }

  async updateStorage(rawStorage, body = {}) {
    const storage = validateStorageId(rawStorage);
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId });

    const form = {};
    if (body.content !== undefined) {
      form.content = validateStorageContentList(body.content);
    }
    if (body.disable !== undefined) {
      form.disable = Boolean(body.disable) ? 1 : 0;
    }
    if (Object.keys(form).length === 0) {
      throw createHttpError(400, 'No valid storage fields provided to update');
    }

    if (host.isDemo) {
      if (!this._demoCapabilities.canStorage) {
        throw createHttpError(403, 'PVE API token lacks Datastore.Allocate privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'Datastore.Allocate' },
        });
      }
      const cfg = this._demoStorageConfigs.find((s) => s.storage === storage);
      if (!cfg) {
        throw createHttpError(404, `Storage "${storage}" not found`);
      }
      if (form.content !== undefined) cfg.content = form.content;
      if (form.disable !== undefined) {
        cfg.disable = form.disable === 1;
        cfg.enabled = !cfg.disable;
      }
      const st = this._demoStorages.find((s) => s.storage === storage);
      if (st) {
        if (form.content !== undefined) st.content = form.content;
        if (form.disable !== undefined) {
          st.enabled = form.disable === 0;
          st.online = st.enabled ? st.active : true;
        }
      }
      return { ok: true, storage, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canStorage) {
      throw createHttpError(403, 'PVE API token lacks Datastore.Allocate privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'Datastore.Allocate' },
      });
    }

    await this._requestHost(host, 'PUT', `/api2/json/storage/${encodeURIComponent(storage)}`, form);
    return { ok: true, storage, hostId: host.id };
  }

  async deleteStorage(rawStorage, { hostId = '' } = {}) {
    const storage = validateStorageId(rawStorage);
    if (BUILTIN_STORAGES.has(storage)) {
      throw createHttpError(400, 'Cannot delete built-in storage');
    }
    const host = this._resolveTargetHost({ hostId });

    if (host.isDemo) {
      if (!this._demoCapabilities.canStorage) {
        throw createHttpError(403, 'PVE API token lacks Datastore.Allocate privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'Datastore.Allocate' },
        });
      }
      const cfgIdx = this._demoStorageConfigs.findIndex((s) => s.storage === storage);
      if (cfgIdx === -1) {
        throw createHttpError(404, `Storage "${storage}" not found`);
      }
      this._demoStorageConfigs.splice(cfgIdx, 1);
      const stIdx = this._demoStorages.findIndex((s) => s.storage === storage);
      if (stIdx !== -1) this._demoStorages.splice(stIdx, 1);
      delete this._demoStorageContents[storage];
      return { ok: true, storage, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canStorage) {
      throw createHttpError(403, 'PVE API token lacks Datastore.Allocate privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'Datastore.Allocate' },
      });
    }

    await this._requestHost(host, 'DELETE', `/api2/json/storage/${encodeURIComponent(storage)}`);
    return { ok: true, storage, hostId: host.id };
  }

  async scanStorage(rawNode, body = {}) {
    const node = validateNodeName(rawNode);
    const type = String(body.type ?? '').trim().toLowerCase();
    if (type !== 'cifs' && type !== 'nfs') {
      throw createHttpError(400, 'Invalid scan storage type (must be cifs or nfs)');
    }
    const server = String(body.server ?? '').trim();
    if (!SERVER_HOST_RE.test(server)) {
      throw createHttpError(400, 'Invalid server hostname or IP');
    }
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      const items =
        type === 'cifs'
          ? [
              { share: 'backups', description: 'NAS Backups (Demo)' },
              { share: 'media-iso', description: 'ISO & Templates (Demo)' },
            ]
          : [{ path: '/volume1/pve-backups', options: 'rw' }];
      return { ok: true, type, server, items, hostId: host.id };
    }

    const qs = new URLSearchParams({ server });
    if (type === 'cifs') {
      if (body.username !== undefined && String(body.username).trim() !== '') {
        qs.set('username', String(body.username).trim());
      }
      if (body.password !== undefined && String(body.password) !== '') {
        qs.set('password', String(body.password));
      }
    }
    const raw = await this._requestHost(
      host,
      'GET',
      `/api2/json/nodes/${encodeURIComponent(node)}/scan/${type}?${qs.toString()}`
    );
    const items = Array.isArray(raw) ? raw : [];
    return { ok: true, type, server, items, hostId: host.id };
  }

  async getStorageContent(rawNode, rawStorage, { content = '', hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const storage = validateStorageId(rawStorage);
    const filter = String(content ?? '').trim().toLowerCase();
    if (filter && !VALID_CONTENT_FILTERS.has(filter)) {
      throw createHttpError(400, `Invalid storage content filter: ${filter}`);
    }
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      const list = this._demoStorageContents[storage];
      if (!list) {
        const exists = this._demoStorageConfigs.some((s) => s.storage === storage);
        if (!exists) throw createHttpError(404, `Storage "${storage}" not found`);
      }
      const items = (list || [])
        .filter((i) => !filter || i.content === filter)
        .map((i) => ({ ...i }))
        .sort((a, b) => (b.ctime || 0) - (a.ctime || 0));
      return { hostId: host.id, node, storage, items };
    }

    const qs = filter ? `?content=${encodeURIComponent(filter)}` : '';
    const raw = await this._requestHost(
      host,
      'GET',
      `/api2/json/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/content${qs}`
    );
    const items = (Array.isArray(raw) ? raw : [])
      .map((i) => ({
        volid: String(i.volid || ''),
        content: String(i.content || ''),
        format: String(i.format || ''),
        size: Number(i.size || 0),
        ctime: Number(i.ctime || 0),
        vmid: i.vmid !== undefined && i.vmid !== null ? Number(i.vmid) : null,
        notes: String(i.notes || ''),
      }))
      .sort((a, b) => (b.ctime || 0) - (a.ctime || 0));
    return { hostId: host.id, node, storage, items };
  }

  async downloadStorageUrl(rawNode, rawStorage, body = {}) {
    const node = validateNodeName(rawNode);
    const storage = validateStorageId(rawStorage);
    const downloadUrl = String(body.url ?? '').trim();
    if (!isValidHttpUrl(downloadUrl, { allowEmpty: false })) {
      throw createHttpError(400, 'url must be a valid http:// or https:// URL');
    }
    const filename = String(body.filename ?? '').trim();
    if (!FILENAME_RE.test(filename) || filename.includes('..')) {
      throw createHttpError(400, 'Invalid filename (1-180 safe characters, no "..")');
    }
    const content = String(body.content ?? 'iso').trim().toLowerCase();
    if (!VALID_DOWNLOAD_CONTENTS.has(content)) {
      throw createHttpError(400, 'Invalid download content type (must be iso or vztmpl)');
    }
    const checksum = String(body.checksum ?? '').trim();
    if (checksum && !/^[a-fA-F0-9]{32,128}$/.test(checksum)) {
      throw createHttpError(400, 'Invalid checksum format (expected hex digest)');
    }
    const checksumAlgorithm = String(body.checksumAlgorithm ?? '').trim().toLowerCase();
    if (checksumAlgorithm && !VALID_CHECKSUM_ALGOS.has(checksumAlgorithm)) {
      throw createHttpError(400, 'Invalid checksum algorithm');
    }

    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      if (!this._demoStorageContents[storage]) {
        const exists = this._demoStorageConfigs.some((s) => s.storage === storage);
        if (!exists) throw createHttpError(404, `Storage "${storage}" not found`);
        this._demoStorageContents[storage] = [];
      }
      const volid = `${storage}:${content}/${filename}`;
      if (!this._demoStorageContents[storage].some((i) => i.volid === volid)) {
        this._demoStorageContents[storage].unshift({
          volid,
          content,
          format: content === 'iso' ? 'iso' : 'tzst',
          size: content === 'iso' ? 734003200 : 134217728,
          ctime: Math.floor(Date.now() / 1000),
          vmid: null,
          notes: '',
        });
      }
      const upid = this._pushDemoTask(host, node, 'download', filename);
      return { ok: true, upid, filename, storage, hostId: host.id };
    }

    const form = {
      url: downloadUrl,
      filename,
      content,
      ...(checksum ? { checksum } : {}),
      ...(checksumAlgorithm ? { 'checksum-algorithm': checksumAlgorithm } : {}),
    };
    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/download-url`,
      form
    );
    return { ok: true, upid: String(upid || ''), filename, storage, hostId: host.id };
  }

  async renameStorageIso(rawNode, rawStorage, rawVolid, filename, {hostId=''}={}) {
    const node=validateNodeName(rawNode),storage=validateStorageId(rawStorage);
    const volid=String(rawVolid||'');filename=String(filename||'').trim();
    if(!ISO_VOLID_RE.test(volid)||!volid.startsWith(storage+':iso/')||! /^[a-zA-Z0-9][a-zA-Z0-9._() +\-]{0,175}\.iso$/i.test(filename)||filename.includes('..')) throw createHttpError(400,'请输入有效的 .iso 文件名，不允许路径或 ..');
    const host=this._resolveTargetHost({hostId,node});
    if(host.isDemo) throw createHttpError(501,'演示模式不修改 ISO 文件');
    const target=process.env.PVE_ISO_RENAME_HOST;
    if(!target||new URL(host.url).hostname!==target) throw createHttpError(501,'此主机未配置受限 ISO 重命名通道');
    return await new Promise((resolve,reject)=>{
      const child=spawn('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=5','-o','UserKnownHostsFile=/run/secrets/pve_iso_known_hosts','-i','/run/secrets/pve_iso_rename_key','root@'+target],{stdio:['pipe','pipe','pipe']});
      let out='',err='';const timer=setTimeout(()=>child.kill('SIGKILL'),25000);
      child.stdout.on('data',d=>{out+=d;if(out.length>16384)child.kill();});child.stderr.on('data',d=>{err+=d;});
      child.on('error',e=>{clearTimeout(timer);reject(createHttpError(502,'重命名通道不可用'));});
      child.on('close',code=>{clearTimeout(timer);try{const r=JSON.parse(out);if(code!==0||!r.ok)reject(createHttpError(409,r.error||'ISO 重命名失败'));else resolve({...r,hostId:host.id});}catch{reject(createHttpError(502,'无法连接 ISO 重命名通道，请检查服务配置'));}});
      child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({storage,volid,filename}));
    });
  }

  async deleteStorageContent(rawNode, rawStorage, rawVolid, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const storage = validateStorageId(rawStorage);
    const volid = String(rawVolid ?? '').trim();
    if (
      !volid ||
      volid.length > 256 ||
      !volid.startsWith(`${storage}:`) ||
      volid.includes('..') ||
      /[\x00-\x1f\x7f]/.test(volid)
    ) {
      throw createHttpError(400, `Invalid volume ID for storage "${storage}"`);
    }
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      const list = this._demoStorageContents[storage] || [];
      const idx = list.findIndex((i) => i.volid === volid);
      if (idx === -1) {
        throw createHttpError(404, `Storage volume "${volid}" not found`);
      }
      list.splice(idx, 1);
      const upid = this._pushDemoTask(host, node, 'imgdel', storage);
      return { ok: true, upid, storage, volid, hostId: host.id };
    }

    const upid = await this._requestHost(
      host,
      'DELETE',
      `/api2/json/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/content/${encodeURIComponent(volid)}`
    );
    return { ok: true, upid: String(upid || ''), storage, volid, hostId: host.id };
  }

  // ==================== 4. Backup & Scheduled Backup Jobs ====================

  async runBackup(rawNode, body = {}) {
    const node = validateNodeName(rawNode);
    const vmid = validateVmid(body.vmid);
    const storage = validateStorageId(body.storage);
    const mode = String(body.mode ?? 'snapshot').trim().toLowerCase() || 'snapshot';
    if (!VALID_BACKUP_MODES.has(mode)) {
      throw createHttpError(400, 'Invalid backup mode (must be snapshot, suspend, or stop)');
    }
    const compress = String(body.compress ?? 'zstd').trim().toLowerCase() || 'zstd';
    if (!VALID_BACKUP_COMPRESS.has(compress)) {
      throw createHttpError(400, 'Invalid backup compression (must be zstd, gzip, lzo, or 0)');
    }
    const notesTemplate =
      body.notesTemplate !== undefined ? sanitizeDescription(body.notesTemplate, 256).trim() : '';
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      if (!this._demoCapabilities.canBackup) {
        throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Backup' },
        });
      }
      const guest = this._demoGuests.find((g) => g.node === node && g.vmid === vmid);
      if (!guest) {
        throw createHttpError(404, `Guest ${vmid} on node ${node} not found`);
      }
      if (!this._demoStorageContents[storage]) {
        const exists = this._demoStorageConfigs.some((s) => s.storage === storage);
        if (!exists) throw createHttpError(404, `Storage "${storage}" not found`);
        this._demoStorageContents[storage] = [];
      }
      const now = new Date();
      const stamp = `${now.getFullYear()}_${String(now.getMonth() + 1).padStart(2, '0')}_${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}_${String(now.getMinutes()).padStart(2, '0')}_${String(now.getSeconds()).padStart(2, '0')}`;
      const baseExt = guest.type === 'lxc' ? 'tar' : 'vma';
      const compExt = compress === 'zstd' ? '.zst' : compress === 'gzip' ? '.gz' : compress === 'lzo' ? '.lzo' : '';
      const volid = `${storage}:backup/vzdump-${guest.type}-${vmid}-${stamp}.${baseExt}${compExt}`;
      this._demoStorageContents[storage].unshift({
        volid,
        content: 'backup',
        format: `${baseExt}${compExt}`,
        size: Math.max(512 * 1024 * 1024, Math.round((guest.maxdisk || 16 * 1024 ** 3) * 0.12)),
        ctime: Math.floor(Date.now() / 1000),
        vmid,
        notes: notesTemplate || `${guest.name} manual backup`,
      });
      const upid = this._pushDemoTask(host, node, 'vzdump', String(vmid));
      return { ok: true, upid, vmid, storage, mode, compress, archive: volid, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canBackup) {
      throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Backup' },
      });
    }

    const form = {
      vmid,
      storage,
      mode,
      compress,
      ...(notesTemplate ? { 'notes-template': notesTemplate } : {}),
    };
    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/vzdump`,
      form
    );
    return { ok: true, upid: String(upid || ''), vmid, storage, mode, compress, hostId: host.id };
  }

  async restoreBackup(rawNode, body = {}) {
    const node = validateNodeName(rawNode);
    const archive = String(body.archive ?? '').trim();
    if (!archive || archive.includes('..') || !BACKUP_VOLID_RE.test(archive)) {
      throw createHttpError(400, 'Invalid backup archive volume ID');
    }
    const type = body.type
      ? validateGuestType(body.type)
      : /vzdump-lxc-/i.test(archive)
        ? 'lxc'
        : 'qemu';
    let storage = '';
    if (body.storage !== undefined && body.storage !== null && String(body.storage).trim() !== '') {
      storage = validateStorageId(body.storage);
    }
    const force = body.force === true;
    const start = body.start === true;
    const forceProtected = body.forceProtected === true;
    const confirmVmName = typeof body.confirmVmName === 'string' ? body.confirmVmName : '';
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId, node });

    let vmid;
    if (body.vmid === undefined || body.vmid === null || String(body.vmid).trim() === '') {
      const next = await this.getNextId({ hostId: host.id });
      vmid = validateVmid(next.nextid);
    } else {
      vmid = validateVmid(body.vmid);
    }

    if (host.isDemo) {
      if (!this._demoCapabilities.canBackup) {
        throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Backup' },
        });
      }
      const existingIdx = this._demoGuests.findIndex((g) => g.vmid === vmid);
      const existing = existingIdx >= 0 ? this._demoGuests[existingIdx] : null;
      if (existing && !force) {
        throw createHttpError(409, `Target VMID ${vmid} already exists; set force=true to overwrite`);
      }
      if (force) {
        const targetName = existing ? existing.name : `${type}-${vmid}`;
        this._assertProtectedLock(host, vmid, targetName, 'backup_restore', {
          forceProtected,
          confirmVmName,
        });
      }
      const gib = 1024 ** 3;
      const restoredGuest = {
        node,
        type,
        vmid,
        name: existing ? existing.name : `restored-${type}-${vmid}`,
        status: start ? 'running' : 'stopped',
        cpus: existing ? existing.cpus : 2,
        cpu: start ? 0.05 : 0,
        mem: start ? Math.round(1.0 * gib) : 0,
        maxmem: existing ? existing.maxmem : 4 * gib,
        maxdisk: existing ? existing.maxdisk : 32 * gib,
        uptime: start ? 1 : 0,
        tags: existing ? existing.tags : 'restored',
        ipHint: existing ? existing.ipHint : '',
        config:
          type === 'qemu'
            ? {
                cores: existing?.config?.cores || 2,
                sockets: existing?.config?.sockets || 1,
                memory: existing?.config?.memory || 4096,
                onboot: 0,
                ostype: 'l26',
                scsi0: `${storage || 'local-lvm'}:vm-${vmid}-disk-0,size=32G`,
                net0: `virtio=BC:24:11:00:09:${String(vmid % 100).padStart(2, '0')},bridge=vmbr0`,
                description: `Restored from ${archive}`,
              }
            : {
                cores: existing?.config?.cores || 2,
                memory: existing?.config?.memory || 2048,
                onboot: 0,
                ostype: 'debian',
                rootfs: `${storage || 'local-lvm'}:subvol-${vmid}-disk-0,size=16G`,
                net0: `name=eth0,bridge=vmbr0,ip=dhcp`,
                description: `Restored from ${archive}`,
              },
        agentIps: [],
        snapshots: [],
      };
      if (existingIdx >= 0) {
        this._demoGuests[existingIdx] = restoredGuest;
      } else {
        this._demoGuests.push(restoredGuest);
      }
      const upid = this._pushDemoTask(host, node, `${type === 'qemu' ? 'qm' : 'vz'}restore`, String(vmid));
      return { ok: true, upid, vmid, type, archive, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canBackup && !caps.canAllocate) {
      throw createHttpError(403, 'PVE API token lacks VM.Backup / VM.Allocate privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Backup' },
      });
    }

    if (force) {
      const protectedSet = new Set(host.protectedVmids || []);
      if (protectedSet.has(vmid)) {
        const existingStatus = await this._requestHost(
          host,
          'GET',
          `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${vmid}/status/current`
        ).catch(() => null);
        const existingName = String(existingStatus?.name || `${type}-${vmid}`);
        this._assertProtectedLock(host, vmid, existingName, 'backup_restore', {
          forceProtected,
          confirmVmName,
        });
      }
    }

    const form =
      type === 'qemu'
        ? {
            vmid,
            archive,
            ...(storage ? { storage } : {}),
            ...(force ? { force: 1 } : {}),
            ...(start ? { start: 1 } : {}),
          }
        : {
            vmid,
            ostemplate: archive,
            restore: 1,
            ...(storage ? { storage } : {}),
            ...(force ? { force: 1 } : {}),
            ...(start ? { start: 1 } : {}),
          };

    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/${type}`,
      form
    );
    return { ok: true, upid: String(upid || ''), vmid, type, archive, hostId: host.id };
  }

  async getBackupJobs({ hostId = '' } = {}) {
    const host = this._resolveTargetHost({ hostId });
    if (host.isDemo) {
      return {
        hostId: host.id,
        jobs: this._demoBackupJobs.map((j) => ({ ...j, pruneBackups: { ...(j.pruneBackups || {}) } })),
      };
    }

    const raw = await this._requestHost(host, 'GET', '/api2/json/cluster/backup');
    const jobs = (Array.isArray(raw) ? raw : []).map((j) => ({
      id: String(j.id || ''),
      enabled: Number(j.enabled ?? 1) !== 0,
      all: Number(j.all || 0) === 1,
      vmid: String(j.vmid || ''),
      storage: String(j.storage || ''),
      schedule: String(j.schedule || ''),
      mode: String(j.mode || 'snapshot'),
      compress: String(j.compress || 'zstd'),
      nextRun: Number(j['next-run'] || 0),
      pruneBackups: parsePruneBackups(j['prune-backups']),
      notesTemplate: String(j['notes-template'] || ''),
    }));
    return { hostId: host.id, jobs };
  }

  _validateBackupJobPayload(body, { isPatch = false } = {}) {
    const form = {};
    if (!isPatch || body.schedule !== undefined) {
      const schedule = String(body.schedule ?? '').trim();
      if (!schedule || schedule.length > 64 || !SCHEDULE_RE.test(schedule)) {
        throw createHttpError(400, 'Invalid backup job schedule (e.g., "daily", "sun 01:00", "03:00")');
      }
      form.schedule = schedule;
    }
    if (!isPatch || body.storage !== undefined) {
      form.storage = validateStorageId(body.storage);
    }
    if (body.mode !== undefined || !isPatch) {
      const mode = String(body.mode ?? 'snapshot').trim().toLowerCase() || 'snapshot';
      if (!VALID_BACKUP_MODES.has(mode)) {
        throw createHttpError(400, 'Invalid backup job mode');
      }
      form.mode = mode;
    }
    if (body.compress !== undefined || !isPatch) {
      const compress = String(body.compress ?? 'zstd').trim().toLowerCase() || 'zstd';
      if (!VALID_BACKUP_COMPRESS.has(compress)) {
        throw createHttpError(400, 'Invalid backup job compress');
      }
      form.compress = compress;
    }
    if (body.all !== undefined || !isPatch) {
      const all = body.all === true || (body.all === undefined && !body.vmid);
      form.all = all ? 1 : 0;
      if (!all && body.vmid !== undefined) {
        const list = String(body.vmid)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (list.length === 0) {
          throw createHttpError(400, 'Specify at least one vmid when all=false');
        }
        form.vmid = list.map((id) => validateVmid(id)).join(',');
      }
    } else if (body.vmid !== undefined) {
      const list = String(body.vmid)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      form.vmid = list.map((id) => validateVmid(id)).join(',');
    }
    if (body.enabled !== undefined || !isPatch) {
      form.enabled = body.enabled === false ? 0 : 1;
    }
    if (body.keepLast !== undefined && body.keepLast !== null && body.keepLast !== '') {
      const kl = Number(body.keepLast);
      if (!Number.isInteger(kl) || kl < 1 || kl > 365) {
        throw createHttpError(400, 'Invalid keepLast (must be integer 1..365)');
      }
      form['prune-backups'] = `keep-last=${kl}`;
    }
    if (body.notesTemplate !== undefined) {
      form['notes-template'] = sanitizeDescription(body.notesTemplate, 256).trim();
    }
    return form;
  }

  async createBackupJob(body = {}) {
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId });
    const form = this._validateBackupJobPayload(body, { isPatch: false });

    if (host.isDemo) {
      if (!this._demoCapabilities.canBackup) {
        throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Backup' },
        });
      }
      this._demoBackupJobSeq += 1;
      const id = `backup-job-${this._demoBackupJobSeq}`;
      const job = {
        id,
        enabled: form.enabled !== 0,
        all: form.all === 1,
        vmid: String(form.vmid || ''),
        storage: form.storage,
        schedule: form.schedule,
        mode: form.mode,
        compress: form.compress,
        nextRun: Math.floor(Date.now() / 1000) + 86400,
        pruneBackups: parsePruneBackups(form['prune-backups']),
        notesTemplate: String(form['notes-template'] || ''),
      };
      this._demoBackupJobs.push(job);
      return { ok: true, id, job, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canBackup) {
      throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Backup' },
      });
    }

    await this._requestHost(host, 'POST', '/api2/json/cluster/backup', form);
    return { ok: true, hostId: host.id, schedule: form.schedule, storage: form.storage };
  }

  async updateBackupJob(rawId, body = {}) {
    const id = String(rawId ?? '').trim();
    if (!BACKUP_JOB_ID_RE.test(id)) {
      throw createHttpError(400, 'Invalid backup job ID');
    }
    const hostId = String(body.hostId || '').trim();
    const host = this._resolveTargetHost({ hostId });
    const form = this._validateBackupJobPayload(body, { isPatch: true });
    if (Object.keys(form).length === 0) {
      throw createHttpError(400, 'No valid backup job fields provided');
    }

    if (host.isDemo) {
      if (!this._demoCapabilities.canBackup) {
        throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Backup' },
        });
      }
      const job = this._demoBackupJobs.find((j) => j.id === id);
      if (!job) {
        throw createHttpError(404, `Backup job "${id}" not found`);
      }
      if (form.schedule !== undefined) job.schedule = form.schedule;
      if (form.storage !== undefined) job.storage = form.storage;
      if (form.mode !== undefined) job.mode = form.mode;
      if (form.compress !== undefined) job.compress = form.compress;
      if (form.all !== undefined) job.all = form.all === 1;
      if (form.vmid !== undefined) job.vmid = form.vmid;
      if (form.enabled !== undefined) job.enabled = form.enabled !== 0;
      if (form['prune-backups'] !== undefined) job.pruneBackups = parsePruneBackups(form['prune-backups']);
      if (form['notes-template'] !== undefined) job.notesTemplate = form['notes-template'];
      return { ok: true, id, job: { ...job }, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canBackup) {
      throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Backup' },
      });
    }

    await this._requestHost(host, 'PUT', `/api2/json/cluster/backup/${encodeURIComponent(id)}`, form);
    return { ok: true, id, hostId: host.id };
  }

  async deleteBackupJob(rawId, { hostId = '' } = {}) {
    const id = String(rawId ?? '').trim();
    if (!BACKUP_JOB_ID_RE.test(id)) {
      throw createHttpError(400, 'Invalid backup job ID');
    }
    const host = this._resolveTargetHost({ hostId });

    if (host.isDemo) {
      if (!this._demoCapabilities.canBackup) {
        throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Backup' },
        });
      }
      const idx = this._demoBackupJobs.findIndex((j) => j.id === id);
      if (idx === -1) {
        throw createHttpError(404, `Backup job "${id}" not found`);
      }
      this._demoBackupJobs.splice(idx, 1);
      return { ok: true, id, hostId: host.id };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canBackup) {
      throw createHttpError(403, 'PVE API token lacks VM.Backup privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Backup' },
      });
    }

    await this._requestHost(host, 'DELETE', `/api2/json/cluster/backup/${encodeURIComponent(id)}`);
    return { ok: true, id, hostId: host.id };
  }

  // ==================== 5. Host Maintenance, Task Logs & Terminal Proxy ====================

  async getTaskLog(rawNode, rawUpid, { start: rawStart = 0, limit: rawLimit = 200, hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const upid = validateUpid(rawUpid);
    const start = Math.max(0, Number.parseInt(String(rawStart ?? 0), 10) || 0);
    const limit = Math.min(1000, Math.max(1, Number.parseInt(String(rawLimit ?? 200), 10) || 200));
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      const task = this._demoTasks.find((t) => t.upid === upid);
      const taskType = task?.type || 'task';
      const taskId = task?.id || '-';
      const ok = task ? task.ok !== false : true;
      const exitstatus = task ? task.status : 'OK';
      const allLines = [
        `INFO: starting ${taskType} task for target ${taskId} on node ${node}`,
        `INFO: UPID=${upid}`,
        `INFO: acquiring lock & validating cluster quorum... OK`,
        ok
          ? `INFO: ${taskType} completed successfully in ${task?.durationSec || 2}s`
          : `ERROR: ${exitstatus}`,
        ok ? 'TASK OK' : exitstatus,
      ].map((t, i) => ({ n: i + 1, t }));
      return {
        hostId: host.id,
        node,
        upid,
        status: task?.status === 'running' ? 'running' : 'stopped',
        exitstatus: task?.status === 'running' ? '' : exitstatus,
        active: task?.status === 'running',
        lines: allLines.slice(start, start + limit),
      };
    }

    const baseTaskPath = `/api2/json/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}`;
    const [statusRes, logRes] = await Promise.all([
      this._requestHost(host, 'GET', `${baseTaskPath}/status`),
      this._requestHost(host, 'GET', `${baseTaskPath}/log?start=${start}&limit=${limit}`),
    ]);

    return {
      hostId: host.id,
      node,
      upid,
      status: String(statusRes?.status || ''),
      exitstatus: String(statusRes?.exitstatus || ''),
      active: statusRes?.status === 'running',
      lines: (Array.isArray(logRes) ? logRes : []).map((l) => ({
        n: Number(l.n || 0),
        t: String(l.t ?? ''),
      })),
    };
  }

  async stopTask(rawNode, rawUpid, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const upid = validateUpid(rawUpid);
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      const task = this._demoTasks.find((t) => t.upid === upid);
      if (task) {
        task.status = 'TASK ERROR: interrupted by user';
        task.ok = false;
        task.endtime = Math.floor(Date.now() / 1000);
      }
      return { ok: true, hostId: host.id, node, upid };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canSysModify && !caps.canPower) {
      throw createHttpError(403, 'PVE API token lacks Sys.Modify privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'Sys.Modify' },
      });
    }

    await this._requestHost(
      host,
      'DELETE',
      `/api2/json/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}`
    );
    return { ok: true, hostId: host.id, node, upid };
  }

  async getNodeSystem(rawNode, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      if (node !== this._demoNode.node) {
        throw createHttpError(404, `PVE node ${node} not found`);
      }
      return {
        hostId: host.id,
        node,
        disks: this._demoSystem.disks.map((d) => ({ ...d })),
        services: this._demoSystem.services.map((s) => ({ ...s })),
        aptUpdatesCount: this._demoSystem.aptUpdates.length,
        aptUpdates: this._demoSystem.aptUpdates.slice(0, 30).map((a) => ({ ...a })),
      };
    }

    const baseNode = `/api2/json/nodes/${encodeURIComponent(node)}`;
    const [rawDisks, rawServices, rawApt] = await Promise.all([
      this._requestHost(host, 'GET', `${baseNode}/disks/list`).catch(() => []),
      this._requestHost(host, 'GET', `${baseNode}/services`).catch(() => []),
      this._requestHost(host, 'GET', `${baseNode}/apt/update`).catch(() => []),
    ]);

    const disks = (Array.isArray(rawDisks) ? rawDisks : []).map((d) => ({
      devpath: String(d.devpath || ''),
      model: String(d.model || ''),
      size: Number(d.size || 0),
      health: String(d.health || 'UNKNOWN'),
      type: String(d.type || ''),
      wearout: d.wearout !== undefined && d.wearout !== null && d.wearout !== 'N/A' ? Number(d.wearout) : null,
      used: String(d.used || ''),
      serial: String(d.serial || ''),
      vendor: String(d.vendor || ''),
    }));

    const services = (Array.isArray(rawServices) ? rawServices : [])
      .filter((s) => CORE_SERVICE_SET.has(String(s.service || s.name || '')))
      .map((s) => ({
        service: String(s.service || s.name || ''),
        name: String(s.name || s.service || ''),
        state: String(s.state || ''),
        activeState: String(s['active-state'] || s.activeState || ''),
        unitState: String(s['unit-state'] || s.unitState || ''),
        desc: String(s.desc || ''),
      }));

    const aptList = Array.isArray(rawApt) ? rawApt : [];
    const aptUpdates = aptList.slice(0, 30).map((a) => ({
      pkg: String(a.Package || a.pkg || ''),
      title: String(a.Title || a.title || ''),
      oldVersion: String(a.OldVersion || a.oldVersion || ''),
      newVersion: String(a.Version || a.newVersion || ''),
      priority: String(a.Priority || a.priority || ''),
      origin: String(a.Origin || a.origin || ''),
    }));

    return {
      hostId: host.id,
      node,
      disks,
      services,
      aptUpdatesCount: aptList.length,
      aptUpdates,
    };
  }

  async restartNodeService(rawNode, rawService, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const service = String(rawService ?? '').trim();
    if (!CORE_SERVICE_SET.has(service)) {
      throw createHttpError(
        400,
        `Service "${service}" is not in the curated restart whitelist (${CORE_SERVICES.join(', ')})`
      );
    }
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      if (!this._demoCapabilities.canSysModify) {
        throw createHttpError(403, 'PVE API token lacks Sys.Modify privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'Sys.Modify' },
        });
      }
      const upid = this._pushDemoTask(host, node, 'srvrestart', service);
      return { ok: true, upid, service, hostId: host.id, node };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canSysModify) {
      throw createHttpError(403, 'PVE API token lacks Sys.Modify privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'Sys.Modify' },
      });
    }

    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/services/${encodeURIComponent(service)}/restart`
    );
    return { ok: true, upid: String(upid || ''), service, hostId: host.id, node };
  }

  async refreshNodeApt(rawNode, { hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const host = this._resolveTargetHost({ hostId, node });

    if (host.isDemo) {
      if (!this._demoCapabilities.canSysModify) {
        throw createHttpError(403, 'PVE API token lacks Sys.Modify privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'Sys.Modify' },
        });
      }
      const upid = this._pushDemoTask(host, node, 'aptupdate', node);
      return { ok: true, upid, hostId: host.id, node };
    }

    const caps = await this._getLiveClusterCaps(host);
    if (!caps.canSysModify) {
      throw createHttpError(403, 'PVE API token lacks Sys.Modify privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'Sys.Modify' },
      });
    }

    const upid = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/apt/update`
    );
    return { ok: true, upid: String(upid || ''), hostId: host.id, node };
  }

  async createTermProxy(rawNode, { type: rawType = 'node', vmid: rawVmid = null, hostId = '' } = {}) {
    const node = validateNodeName(rawNode);
    const type = String(rawType ?? 'node').trim().toLowerCase() || 'node';
    if (type !== 'node' && type !== 'lxc') {
      throw createHttpError(400, 'Invalid terminal target type (must be node or lxc)');
    }
    const vmid = type === 'lxc' ? validateVmid(rawVmid) : null;
    const host = this._resolveTargetHost({ hostId, node, type: type === 'lxc' ? 'lxc' : '', vmid });

    if (host.isDemo) {
      if (type === 'node') {
        if (!this._demoCapabilities.canSysConsole) {
          throw createHttpError(403, 'PVE API token lacks Sys.Console privilege', {
            errorCode: 'pve_permission_denied',
            extra: { missingPrivilege: 'Sys.Console' },
          });
        }
        if (node !== this._demoNode.node) {
          throw createHttpError(404, `PVE node ${node} not found`);
        }
        const nowSec = Math.floor(Date.now() / 1000);
        return {
          port: 5900,
          ticket: `PVETERM:demo-node-${nowSec}`,
          termUser: 'demo@pam',
          upid: `UPID:${node}:0000TRM1:00120000:${nowSec.toString(16)}:termproxy::demo@pam:`,
          hostId: host.id,
          hostName: host.name,
          node,
          type: 'node',
          vmid: null,
          title: `${node} Shell`,
          isDemo: true,
        };
      }

      if (!this._demoCapabilities.canConsole) {
        throw createHttpError(403, 'PVE API token lacks VM.Console privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'VM.Console' },
        });
      }
      const guest = this._findDemoGuest(node, 'lxc', vmid);
      const nowSec = Math.floor(Date.now() / 1000);
      return {
        port: 5900,
        ticket: `PVETERM:demo-lxc-${vmid}-${nowSec}`,
        termUser: 'demo@pam',
        upid: `UPID:${node}:0000TRM2:00120000:${nowSec.toString(16)}:vztermproxy:${vmid}:demo@pam:`,
        hostId: host.id,
        hostName: host.name,
        node,
        type: 'lxc',
        vmid,
        title: `${guest.name} (#${vmid})`,
        isDemo: true,
      };
    }

    if (type === 'node') {
      const caps = await this._getLiveClusterCaps(host);
      if (!caps.canSysConsole) {
        throw createHttpError(403, 'PVE API token lacks Sys.Console privilege', {
          errorCode: 'pve_permission_denied',
          extra: { missingPrivilege: 'Sys.Console' },
        });
      }
      const data = await this._requestHost(
        host,
        'POST',
        `/api2/json/nodes/${encodeURIComponent(node)}/termproxy`
      );
      const port = Number(data?.port || 0);
      const ticket = String(data?.ticket || '');
      const termUser = String(data?.user || '');
      if (!port || !ticket || !termUser) {
        throw createHttpError(502, 'PVE termproxy returned incomplete ticket, user, or port');
      }
      return {
        port,
        ticket,
        termUser,
        upid: String(data?.upid || ''),
        hostId: host.id,
        hostName: host.name,
        node,
        type: 'node',
        vmid: null,
        title: `${node} Shell`,
        isDemo: false,
      };
    }

    const { guestName, capabilities } = await this._getLiveGuestMetaAndCaps(host, node, 'lxc', vmid);
    if (!capabilities.canConsole) {
      throw createHttpError(403, 'PVE API token lacks VM.Console privilege', {
        errorCode: 'pve_permission_denied',
        extra: { missingPrivilege: 'VM.Console' },
      });
    }
    const data = await this._requestHost(
      host,
      'POST',
      `/api2/json/nodes/${encodeURIComponent(node)}/lxc/${vmid}/termproxy`
    );
    const port = Number(data?.port || 0);
    const ticket = String(data?.ticket || '');
    const termUser = String(data?.user || '');
    if (!port || !ticket || !termUser) {
      throw createHttpError(502, 'PVE LXC termproxy returned incomplete ticket, user, or port');
    }
    return {
      port,
      ticket,
      termUser,
      upid: String(data?.upid || ''),
      hostId: host.id,
      hostName: host.name,
      node,
      type: 'lxc',
      vmid,
      title: `${guestName} (#${vmid})`,
      isDemo: false,
    };
  }
}
