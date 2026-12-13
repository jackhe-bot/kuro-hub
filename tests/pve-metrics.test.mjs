import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import nodeVm from 'node:vm';
import { applyGuestTelemetry } from '../server/adapters/pve-metrics.mjs';
import { PveAdapter, parseQgaFsInfo, parseQemuStatusTelemetry } from '../server/adapters/pve.mjs';

const GiB = 1024 ** 3;
const vm = {vmid: 102, type: 'qemu', status: 'running', mem: Math.round(15.2 * GiB), maxmem: 16 * GiB, maxdisk: 512 * GiB};
const sample = () => ({checkedAt: new Date().toISOString(), memory: {totalBytes: 16 * GiB, availableBytes: 10 * GiB}, disk: {mappedBytes: 200 * GiB, allocatedBytes: 512 * GiB, volumes: []}});

test('guest available memory removes reclaimable cache without changing raw PVE values', () => {
  const result = applyGuestTelemetry(vm, sample());
  assert.equal(result.memoryUsage.usedBytes, 6 * GiB);
  assert.equal(result.memoryUsage.usedPct, 37.5);
  assert.equal(result.mem, vm.mem);
  assert.equal(result.diskUsage.mappedBytes, 200 * GiB);
  assert.equal(result.diskUsage.filesystem, null);
});

test('missing, stale and unsupported guest data stay unknown instead of zero or 100%', () => {
  for (const s of [null, {...sample(), checkedAt: '2000-01-01'}, {...sample(), memory: {totalBytes: 2 ** 64, availableBytes: 2 ** 64}}, {...sample(), memory: {totalBytes: 16 * GiB, availableBytes: null}}]) {
    const m = applyGuestTelemetry(vm, s).memoryUsage;
    assert.equal(m.status, 'unavailable'); assert.equal(m.usedBytes, null); assert.equal(m.usedPct, null);
  }
  assert.equal(applyGuestTelemetry(vm).diskUsage.mappedBytes, null);
  assert.equal(applyGuestTelemetry(vm, {...sample(), disk: {mappedBytes: null}}).diskUsage.status, 'unavailable');
});

test('zero mapped disk is valid while stopped VM memory is not reported as active usage', () => {
  const d = applyGuestTelemetry(vm, {...sample(), disk: {mappedBytes: 0, allocatedBytes: GiB}}).diskUsage;
  assert.equal(d.status, 'reported'); assert.equal(d.mappedBytes, 0);
  assert.equal(applyGuestTelemetry({...vm, status: 'stopped'}, sample()).memoryUsage.status, 'stopped');
});

test('LXC filesystem disk values are kept separate from thin disk mapping', () => {
  const result = applyGuestTelemetry({...vm, type: 'lxc', mem: GiB, maxmem: 4 * GiB, disk: 2 * GiB, maxdisk: 10 * GiB});
  assert.equal(result.memoryUsage.usedPct, 25);
  assert.equal(result.diskUsage.source, 'pve-lxc-filesystem');
  assert.equal(result.diskUsage.filesystem.usedBytes, 2 * GiB);
  assert.equal(result.diskUsage.mappedBytes, null);
});

test('live overview and detail attach the same telemetry to the matching guest', async () => {
  const adapter = new PveAdapter({mode: 'demo'});
  const host = {id:'test', name:'test', url:'https://192.0.2.1:8006', protectedVmids:[], vmIpHints:{}};
  const raw = {...vm, name:'ubuntu', cpu:0.01, cpus:8, uptime:100};
  adapter._resolveTargetHost = () => host;
  adapter._getGuestTelemetry = async () => new Map([[102, sample()]]);
  adapter._requestHost = async (_h, _m, path) => {
    if (path === '/api2/json/nodes') return [{node:'pve',status:'online'}];
    if (path.endsWith('/qemu')) return [raw, {...raw, vmid:103, name:'windows'}];
    if (path.endsWith('/status/current')) return raw;
    if (path.endsWith('/config')) return {name:'ubuntu',memory:16384,cores:8};
    if (path.endsWith('/status')) return {memory:{used:32*GiB,total:48*GiB},cpuinfo:{cpus:16},rootfs:{used:GiB,total:10*GiB}};
    if (path.includes('/access/permissions')) return {'/':{'VM.Audit':1}};
    if (path.endsWith('/version')) return {version:'9.2'};
    return [];
  };
  const overview = await adapter._fetchSingleHostOverview(host);
  assert.equal(overview.vms.find(v=>v.vmid===102).memoryUsage.usedBytes, 6*GiB);
  assert.equal(overview.vms.find(v=>v.vmid===103).memoryUsage.status, 'unavailable');
  const detail = await adapter.getGuestDetail('pve','qemu',102);
  assert.equal(detail.memoryUsage.usedBytes, 6*GiB);
  assert.equal(detail.diskUsage.mappedBytes, 200*GiB);
});


test('cached collection does not extend balloon sample age or stale host RSS', () => {
  const now = Date.now();
  const result = applyGuestTelemetry(vm, {...sample(), memory:{...sample().memory,sampledAt:(now-121000)/1000}}, now);
  assert.equal(result.memoryUsage.status,'unavailable');
  const stale = applyGuestTelemetry(vm,{...sample(),checkedAt:'2000-01-01',hostMemoryBytes:123},now);
  assert.equal(stale.memoryUsage.hostBytes,vm.mem);
});

test('current allocation and dynamic minimum stay separate from configured maximum', () => {
  const result = applyGuestTelemetry(vm,{...sample(),allocation:{currentBytes:12*GiB,minBytes:8*GiB}});
  assert.equal(result.memoryUsage.currentBytes,12*GiB);
  assert.equal(result.memoryUsage.minBytes,8*GiB);
  assert.equal(result.memoryUsage.allocatedBytes,16*GiB);
  assert.equal(result.memoryUsage.dynamic,true);
});

test('PVE REST API QGA get-fsinfo fallback populates guest disk without SSH helper', async () => {
  const prevHost = process.env.PVE_ISO_RENAME_HOST;
  delete process.env.PVE_ISO_RENAME_HOST;
  try {
    const adapter = new PveAdapter({ mode: 'demo' });
    const host = { id: 'pve1', name: 'pve1', url: 'https://192.0.2.10:8006', protectedVmids: [], vmIpHints: {} };
    const calls = [];
    adapter._requestHost = async (_h, _m, path) => {
      calls.push(path);
      if (path === '/api2/json/nodes') return [{ node: 'pve', status: 'online' }];
      if (path.endsWith('/qemu')) {
        return [
          { vmid: 100, name: 'istoreos', status: 'running', cpu: 0.03, cpus: 2, mem: Math.round(0.8 * GiB), maxmem: 2 * GiB, disk: 0, maxdisk: 16 * GiB, uptime: 1000 },
          { vmid: 102, name: 'ubuntu', status: 'running', cpu: 0.07, cpus: 8, mem: Math.round(12 * GiB), maxmem: 16 * GiB, disk: 0, maxdisk: 512 * GiB, uptime: 2000 },
          { vmid: 103, name: 'windows', status: 'running', cpu: 0.05, cpus: 8, mem: Math.round(9 * GiB), maxmem: 12 * GiB, disk: 0, maxdisk: 512 * GiB, uptime: 3000 },
          { vmid: 104, name: 'dsh-center', status: 'running', cpu: 0.01, cpus: 4, mem: Math.round(4 * GiB), maxmem: 8 * GiB, disk: 0, maxdisk: 100 * GiB, uptime: 4000 },
        ];
      }
      if (path.endsWith('/qemu/100/agent/get-fsinfo')) {
        return {
          result: [
            { name: 'root', mountpoint: '/', type: 'squashfs', 'total-bytes': 100 * 1024 ** 2, 'used-bytes': 100 * 1024 ** 2 },
            { name: 'sda2', mountpoint: '/overlay', type: 'ext4', 'total-bytes': 14 * GiB, 'used-bytes': 3 * GiB },
          ],
        };
      }
      if (path.endsWith('/qemu/102/agent/get-fsinfo')) {
        return {
          result: [
            { name: 'loop0', mountpoint: '/snap/core20/1', type: 'squashfs', 'total-bytes': 64 * 1024 ** 2, 'used-bytes': 64 * 1024 ** 2 },
            { name: 'sda1', mountpoint: '/boot/efi', type: 'vfat', 'total-bytes': 512 * 1024 ** 2, 'used-bytes': 10 * 1024 ** 2 },
            { name: 'sda2', mountpoint: '/', type: 'ext4', 'total-bytes': 500 * GiB, 'used-bytes': 174 * GiB },
          ],
        };
      }
      if (path.endsWith('/qemu/103/agent/get-fsinfo')) {
        return {
          result: [
            { name: '\\\\?\\Volume{win}\\', mountpoint: 'C:\\', type: 'NTFS', 'total-bytes': 411 * GiB, 'used-bytes': 157 * GiB },
            { name: '\\\\?\\Volume{cd}\\', mountpoint: 'D:\\', type: 'CDFS' },
          ],
        };
      }
      if (path.endsWith('/qemu/104/agent/get-fsinfo')) {
        throw new Error('QEMU guest agent is not running');
      }
      if (path.endsWith('/status')) return { memory: { used: 32 * GiB, total: 48 * GiB }, cpuinfo: { cpus: 16 }, rootfs: { used: GiB, total: 10 * GiB } };
      if (path.includes('/access/permissions')) return { '/': { 'VM.Audit': 1 } };
      if (path.endsWith('/version')) return { version: '9.2' };
      return [];
    };

    const overview = await adapter._fetchSingleHostOverview(host);
    const istore = overview.vms.find((v) => v.vmid === 100);
    const ubuntu = overview.vms.find((v) => v.vmid === 102);
    const win = overview.vms.find((v) => v.vmid === 103);
    const dsh = overview.vms.find((v) => v.vmid === 104);

    assert.equal(istore.diskUsage.status, 'reported');
    assert.equal(istore.diskUsage.filesystem.mountpoint, '/');
    assert.equal(istore.diskUsage.filesystem.usedBytes, 3 * GiB);

    assert.equal(ubuntu.diskUsage.status, 'reported');
    assert.equal(ubuntu.diskUsage.filesystem.mountpoint, '/');
    assert.equal(ubuntu.diskUsage.filesystem.usedBytes, 174 * GiB);
    assert.equal(ubuntu.diskUsage.filesystem.filesystems.length, 1);

    assert.equal(win.diskUsage.status, 'reported');
    assert.equal(win.diskUsage.filesystem.mountpoint, 'C:\\');
    assert.equal(win.diskUsage.filesystem.usedBytes, 157 * GiB);

    // VM without QGA fails gracefully without breaking other VMs
    assert.equal(dsh.diskUsage.status, 'unavailable');
    assert.equal(dsh.diskUsage.allocatedBytes, 100 * GiB);
    assert.equal(dsh.memoryUsage.status, 'unavailable');
    assert.equal(dsh.memoryUsage.hostBytes, Math.round(4 * GiB));

    // Second immediate call uses cached QGA fsinfo without spamming PVE API
    const qgaCallsBefore = calls.filter((p) => p.includes('/agent/get-fsinfo')).length;
    assert.equal(qgaCallsBefore, 4);
    await adapter._fetchSingleHostOverview(host);
    const qgaCallsAfter = calls.filter((p) => p.includes('/agent/get-fsinfo')).length;
    assert.equal(qgaCallsAfter, 4);
  } finally {
    if (prevHost !== undefined) process.env.PVE_ISO_RENAME_HOST = prevHost;
  }
});

test('parseQgaFsInfo rejects invalid/overflowing byte counts safely', () => {
  assert.equal(parseQgaFsInfo({ result: [{ name: 'sda1', mountpoint: '/', type: 'ext4', 'total-bytes': 100, 'used-bytes': 101 }] }), null);
  assert.equal(parseQgaFsInfo({ result: [{ name: 'sda1', mountpoint: '/', type: 'tmpfs', 'total-bytes': 100, 'used-bytes': 10 }] }), null);
});

test('Home PVE card and pve-usage compact cards fall back cleanly when guest telemetry is unavailable', () => {
  const homeSrc = readFileSync(new URL('../public/js/views/home.js', import.meta.url), 'utf8');
  const startIdx = homeSrc.indexOf('function fmtShortGiB(');
  const endIdx = homeSrc.indexOf('function extractHostLabel(');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'extractVmMetrics section located in home.js');
  const homeCtx = nodeVm.createContext({ fmtBytes: (n) => `${n} B` });
  nodeVm.runInContext(homeSrc.slice(startIdx, endIdx), homeCtx);

  // 1) Running VM with unavailable guest telemetry falls back to PVE host memory & disk allocation
  const hostOnlyVm = applyGuestTelemetry(vm, null);
  const mHost = homeCtx.extractVmMetrics(hostOnlyVm);
  assert.equal(mHost.memLabel, '宿主内存');
  assert.equal(mHost.memIsHostOnly, true);
  assert.equal(Math.round(mHost.memPct), 95);
  assert.equal(mHost.memSub, '15.2G/16.0G');
  assert.equal(mHost.diskPct, null);
  assert.equal(mHost.diskSub, '分配 512G');

  // 2) Running VM with guest telemetry preserves guest-internal accuracy as primary source
  const reportedVm = applyGuestTelemetry(vm, sample());
  const mRep = homeCtx.extractVmMetrics(reportedVm);
  assert.equal(mRep.memLabel, '内存');
  assert.equal(mRep.memIsHostOnly, false);
  assert.equal(mRep.memPct, 37.5);
  assert.equal(mRep.memSub, '6.0G/16.0G');
  assert.equal(mRep.diskLabel, '磁盘映射');
  assert.equal(mRep.diskSub, '200G/512G');

  // 3) Truly empty/unreported capacity stays 未上报
  const emptyVm = applyGuestTelemetry({ vmid: 109, type: 'qemu', status: 'running', mem: 0, maxmem: 0, disk: 0, maxdisk: 0 }, null);
  const mEmpty = homeCtx.extractVmMetrics(emptyVm);
  assert.equal(mEmpty.memPct, null);
  assert.equal(mEmpty.memSub, '未上报');
  assert.equal(mEmpty.diskPct, null);
  assert.equal(mEmpty.diskSub, '未上报');

  // 4) pve-usage compact memory card displays host memory without false danger alarm
  const usageSrc = readFileSync(new URL('../public/js/views/pve-usage.js', import.meta.url), 'utf8')
    .replace(/^import[^\n]+\n/, '')
    .replaceAll('export function ', 'function ');
  const usageCtx = nodeVm.createContext({ esc: (s) => String(s).replaceAll('"', '&quot;'), fmtBytes: (n) => `${n} B` });
  nodeVm.runInContext(usageSrc, usageCtx);
  const compactHtml = usageCtx.guestMemoryCompactHtml(hostOnlyVm);
  assert.match(compactHtml, /<span>宿主内存<\/span>/);
  assert.match(compactHtml, /width:95\.0%/);
  assert.doesNotMatch(compactHtml.replace(/title="[^"]*"/, ''), /未上报/);
  assert.doesNotMatch(compactHtml, /progress-fill danger/);
});

test('PVE /status/current ballooninfo populates reported guest memory without SSH and caches for 25s', async () => {
  const prevHost = process.env.PVE_ISO_RENAME_HOST;
  delete process.env.PVE_ISO_RENAME_HOST;
  try {
    const adapter = new PveAdapter({ mode: 'demo' });
    const host = { id: 'pve-bal', name: 'pve-bal', url: 'https://192.0.2.20:8006', protectedVmids: [], vmIpHints: {} };
    const calls = [];
    adapter._requestHost = async (_h, _m, path) => {
      calls.push(path);
      if (path === '/api2/json/nodes') return [{ node: 'pve', status: 'online' }];
      if (path.endsWith('/qemu')) {
        return [
          { vmid: 201, name: 'ubuntu-bal', status: 'running', cpu: 0.05, cpus: 4, mem: Math.round(14 * GiB), maxmem: 16 * GiB, disk: 0, maxdisk: 100 * GiB, uptime: 5000 },
          { vmid: 202, name: 'no-balloon', status: 'running', cpu: 0.02, cpus: 2, mem: 0, maxmem: 0, disk: 0, maxdisk: 0, uptime: 3000 },
        ];
      }
      if (path.endsWith('/qemu/201/status/current')) {
        return {
          vmid: 201,
          status: 'running',
          mem: Math.round(14 * GiB),
          maxmem: 16 * GiB,
          maxdisk: 100 * GiB,
          balloon_min: 8 * GiB,
          ballooninfo: {
            total_mem: 16 * GiB,
            free_mem: 10 * GiB,
            actual: 12 * GiB,
            max_mem: 16 * GiB,
          },
        };
      }
      if (path.endsWith('/qemu/202/status/current')) {
        return {
          vmid: 202,
          status: 'running',
          mem: 3 * GiB,
          maxmem: 8 * GiB,
          maxdisk: 64 * GiB,
        };
      }
      if (path.includes('/agent/get-fsinfo')) throw new Error('QGA unavailable');
      if (path.endsWith('/status')) return { memory: { used: 20 * GiB, total: 64 * GiB }, cpuinfo: { cpus: 16 }, rootfs: { used: GiB, total: 10 * GiB } };
      if (path.includes('/access/permissions')) return { '/': { 'VM.Audit': 1 } };
      if (path.endsWith('/version')) return { version: '8.3.2' };
      return [];
    };

    const overview = await adapter._fetchSingleHostOverview(host);
    const balVm = overview.vms.find((v) => v.vmid === 201);
    const fallbackVm = overview.vms.find((v) => v.vmid === 202);

    assert.equal(balVm.memoryUsage.status, 'reported');
    assert.equal(balVm.memoryUsage.source, 'pve-ballooninfo');
    assert.equal(balVm.memoryUsage.totalBytes, 16 * GiB);
    assert.equal(balVm.memoryUsage.availableBytes, 10 * GiB);
    assert.equal(balVm.memoryUsage.usedBytes, 6 * GiB);
    assert.equal(balVm.memoryUsage.usedPct, 37.5);
    assert.equal(balVm.memoryUsage.currentBytes, 12 * GiB);
    assert.equal(balVm.memoryUsage.minBytes, 8 * GiB);
    assert.equal(balVm.memoryUsage.dynamic, true);
    assert.equal(balVm.memoryUsage.hostBytes, Math.round(14 * GiB));

    // VM without ballooninfo enriches 0 list fields from /status/current and falls back cleanly to hostBytes/allocatedBytes
    assert.equal(fallbackVm.memoryUsage.status, 'unavailable');
    assert.equal(fallbackVm.memoryUsage.source, 'host-only');
    assert.equal(fallbackVm.memoryUsage.hostBytes, 3 * GiB);
    assert.equal(fallbackVm.memoryUsage.allocatedBytes, 8 * GiB);
    assert.equal(fallbackVm.mem, 3 * GiB);
    assert.equal(fallbackVm.maxmem, 8 * GiB);
    assert.equal(fallbackVm.diskUsage.status, 'unavailable');
    assert.equal(fallbackVm.diskUsage.allocatedBytes, 64 * GiB);
    assert.equal(fallbackVm.maxdisk, 64 * GiB);

    // Second immediate overview call reuses 25s status cache without extra /status/current requests
    const statusCallsBefore = calls.filter((p) => p.endsWith('/status/current')).length;
    assert.equal(statusCallsBefore, 2);
    await adapter._fetchSingleHostOverview(host);
    const statusCallsAfter = calls.filter((p) => p.endsWith('/status/current')).length;
    assert.equal(statusCallsAfter, 2);
  } finally {
    if (prevHost !== undefined) process.env.PVE_ISO_RENAME_HOST = prevHost;
  }
});

test('parseQgaFsInfo accepts direct arrays and case-insensitive Windows C root variants', () => {
  const checkedAt = new Date().toISOString();
  const directLower = parseQgaFsInfo(
    [{ name: '\\\\?\\Volume{win}\\', mountpoint: 'c:/', type: 'NTFS', 'total-bytes': 200 * GiB, 'used-bytes': 80 * GiB }],
    checkedAt
  );
  assert.ok(directLower);
  assert.equal(directLower.sourceType, 'qga-fsinfo');
  assert.equal(directLower.rootFilesystem.mountpoint, 'C:\\');
  assert.equal(directLower.rootFilesystem.device, 'C:');
  assert.equal(directLower.filesystems.length, 1);

  const upperSlash = parseQgaFsInfo(
    { result: [{ name: '\\\\?\\Volume{win}\\', mountpoint: 'C:/', type: 'NTFS', 'total-bytes': 250 * GiB, 'used-bytes': 100 * GiB }] },
    checkedAt
  );
  assert.ok(upperSlash);
  assert.equal(upperSlash.rootFilesystem.mountpoint, 'C:\\');

  // Verify applyGuestTelemetry + normalizeGuestFilesystem accepts normalized C:\ payload
  const applied = applyGuestTelemetry(vm, { checkedAt, filesystem: directLower });
  assert.equal(applied.diskUsage.status, 'reported');
  assert.equal(applied.diskUsage.source, 'qga-fsinfo');
  assert.equal(applied.diskUsage.filesystem.mountpoint, 'C:\\');
  assert.equal(applied.diskUsage.filesystem.usedBytes, 80 * GiB);

  // Direct array for Linux also works
  const directLinux = parseQgaFsInfo(
    [{ name: 'sda2', mountpoint: '/', type: 'ext4', 'total-bytes': 100 * GiB, 'used-bytes': 30 * GiB }],
    checkedAt
  );
  assert.ok(directLinux);
  assert.equal(directLinux.rootFilesystem.mountpoint, '/');
  assert.equal(directLinux.rootFilesystem.usedBytes, 30 * GiB);
});

test('parseQemuStatusTelemetry ignores missing or invalid ballooninfo while preserving host fallback', () => {
  assert.equal(parseQemuStatusTelemetry(null), null);
  assert.equal(parseQemuStatusTelemetry([]), null);

  const invalidFree = parseQemuStatusTelemetry({
    mem: 4 * GiB,
    maxmem: 8 * GiB,
    maxdisk: 50 * GiB,
    ballooninfo: { total_mem: 8 * GiB, free_mem: 9 * GiB },
  });
  assert.equal(invalidFree.memory, undefined);
  assert.equal(invalidFree.hostMemoryBytes, 4 * GiB);
  assert.equal(invalidFree.statusMaxMem, 8 * GiB);
  assert.equal(invalidFree.statusMaxDisk, 50 * GiB);

  const missingFree = parseQemuStatusTelemetry({
    mem: 4 * GiB,
    maxmem: 8 * GiB,
    ballooninfo: { total_mem: 8 * GiB },
  });
  assert.equal(missingFree.memory, undefined);
  assert.equal(missingFree.hostMemoryBytes, 4 * GiB);
});
