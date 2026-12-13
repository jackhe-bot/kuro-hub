import { normalizeGuestFilesystem } from './pve-filesystem-normalize.mjs';
// Keep guest pressure, QEMU host allocation and thin disk mappings separate.
const finiteBytes = (value) => value !== null && value !== undefined && value !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const pct = (used, total) => total > 0 ? Math.round(Math.min(100, Math.max(0, used / total * 100)) * 10) / 10 : null;

function normalizePveApiQgaFilesystem(sample, now = Date.now()) {
  if (!sample || sample.sourceType !== 'pve-qga-fsinfo') return null;
  const age = now - Date.parse(sample.checkedAt);
  if (!Number.isFinite(age) || Math.abs(age) > 120000 || !Array.isArray(sample.filesystems) || sample.filesystems.length === 0 || sample.filesystems.length > 64) {
    return null;
  }
  const clean = [];
  for (const row of sample.filesystems) {
    if (!row || !['totalBytes', 'usedBytes', 'freeBytes', 'availableBytes'].every((key) => typeof row[key] === 'number' && Number.isSafeInteger(row[key]) && row[key] >= 0)) {
      return null;
    }
    if (row.totalBytes <= 0 || row.usedBytes + row.freeBytes !== row.totalBytes || row.availableBytes > row.freeBytes) {
      return null;
    }
    if (!['source', 'mountpoint', 'fsType', 'device'].every((key) => typeof row[key] === 'string' && row[key].length <= 512)) {
      return null;
    }
    clean.push({
      source: row.source,
      mountpoint: row.mountpoint,
      fsType: row.fsType,
      device: row.device,
      totalBytes: row.totalBytes,
      usedBytes: row.usedBytes,
      freeBytes: row.freeBytes,
      availableBytes: row.availableBytes,
    });
  }
  const root = clean.find((row) => row.mountpoint === '/' && row.device === sample.rootFilesystem?.device);
  if (!root) return null;
  return {
    ...root,
    sourceType: 'qga-fsinfo',
    checkedAt: sample.checkedAt,
    reservedBytes: root.freeBytes - root.availableBytes,
    filesystems: clean,
  };
}

export function applyGuestTelemetry(vm, sample = null, now = Date.now()) {
  const running = vm.status === 'running';
  const fresh = sample && Number.isFinite(Date.parse(sample.checkedAt)) && Math.abs(now - Date.parse(sample.checkedAt)) <= 120000;
  const m = fresh ? sample.memory : null;
  const total = finiteBytes(m?.totalBytes), available = finiteBytes(m?.availableBytes);
  const sampledAt = m?.sampledAt === undefined ? null : Number(m.sampledAt) * 1000;
  const memoryFresh = sampledAt === null || (Number.isFinite(sampledAt) && Math.abs(now - sampledAt) <= 120000);
  const memoryReported = running && memoryFresh && total > 0 && available !== null && available <= total;
  const lxc = running && vm.type === 'lxc' && finiteBytes(vm.mem) !== null && vm.maxmem > 0;
  const used = memoryReported ? total - available : lxc ? Number(vm.mem) : null;
  const memoryTotal = memoryReported ? total : lxc ? Number(vm.maxmem) : null;
  const diskAt = sample?.disk?.checkedAt || sample?.checkedAt;
  const diskFresh = fresh && Number.isFinite(Date.parse(diskAt)) && Math.abs(now - Date.parse(diskAt)) <= 120000;
  const d = diskFresh ? sample.disk : null;
  const mapped = finiteBytes(d?.mappedBytes);
  const allocated = finiteBytes(d?.allocatedBytes) || finiteBytes(vm.maxdisk) || 0;
  const lxcDisk = vm.type === 'lxc' && running && finiteBytes(vm.disk) !== null && vm.maxdisk > 0;
  const rawFs = fresh ? sample.filesystem : null;
  const guestFilesystem = running ? (normalizeGuestFilesystem(rawFs, now) || normalizePveApiQgaFilesystem(rawFs, now)) : null;
  const allocation = fresh ? sample.allocation : null;
  const maximum = Number(vm.maxmem || 0);
  const current = finiteBytes(allocation?.currentBytes);
  const minimum = finiteBytes(allocation?.minBytes);
  const currentBytes = current > 0 && current <= maximum ? current : maximum;
  const minBytes = minimum > 0 && minimum <= maximum ? minimum : maximum;
  return {
    ...vm,
    memoryUsage: {
      status: !running ? 'stopped' : used !== null ? 'reported' : 'unavailable',
      usedBytes: running ? used : null, totalBytes: memoryTotal,
      availableBytes: memoryReported ? available : lxc ? Math.max(0, memoryTotal - used) : null,
      currentBytes, minBytes, dynamic: minBytes < maximum,
      allocatedBytes: maximum, hostBytes: finiteBytes((fresh ? sample.hostMemoryBytes : null) ?? vm.memhost ?? vm.mem),
      usedPct: used !== null ? pct(used, memoryTotal) : null,
      source: memoryReported
        ? (m.source === 'pve-ballooninfo'
            ? 'pve-ballooninfo'
            : m.source === 'windows-available-physical'
              ? 'virtio-balloon-windows-available'
              : 'virtio-balloon-available')
        : lxc
          ? 'pve-lxc'
          : 'host-only',
      checkedAt: fresh ? sample.checkedAt : null,
      sampledAt: memoryReported ? (sampledAt === null ? sample.checkedAt : new Date(sampledAt).toISOString()) : null,
    },
    diskUsage: {
      status: mapped !== null || guestFilesystem || lxcDisk ? 'reported' : 'unavailable',
      mappedBytes: mapped, allocatedBytes: allocated,
      mappedPct: mapped !== null ? pct(mapped, allocated) : null,
      source: mapped !== null ? 'lvm-thin-mapped' : guestFilesystem ? guestFilesystem.sourceType : lxcDisk ? 'pve-lxc-filesystem' : null,
      volumes: Array.isArray(d?.volumes) ? d.volumes : [],
      filesystem: guestFilesystem || (lxcDisk ? {usedBytes: Number(vm.disk), totalBytes: Number(vm.maxdisk)} : null),
      checkedAt: d ? diskAt : guestFilesystem?.checkedAt || (lxcDisk ? new Date(now).toISOString() : null),
    },
  };
}
