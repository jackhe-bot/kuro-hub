import { esc, fmtBytes } from '../components.js';

const bytes = (value) => esc(fmtBytes(value).replace(/\b([KMGT])B\b/g, '$1iB'));
const tone = (pct) => pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'ok';
const bar = (pct) => `<div class="progress-bar"><div class="progress-fill ${tone(pct)}" style="width:${Math.min(100, Math.max(0, Number(pct) || 0))}%"></div></div>`;

const facts = (rows) => `<dl class="pve-usage-facts">${rows.map(([label,value]) => `<dt>${label}</dt><dd class="mono">${value}</dd>`).join('')}</dl>`;

export function guestMemoryHtml(vm) {
  const m = vm.memoryUsage;
  if (m?.status === 'reported') return `<div class="pve-usage" title="系统已用按总内存减可用内存估算；可用内存包含预计可回收的部分缓存，不等于进程内存合计。">
    <div class="pve-usage-label">系统已用 <span>${Math.round(m.usedPct)}%</span></div>
    <div class="pve-usage-value mono">${bytes(m.usedBytes)} <span class="muted">/ ${bytes(m.totalBytes)}</span></div>
    ${bar(m.usedPct)}${facts([['可用', bytes(m.availableBytes)], ['当前分配', bytes(m.currentBytes ?? m.allocatedBytes)], ...(m.dynamic ? [['动态范围', `${bytes(m.minBytes)}–${bytes(m.allocatedBytes)}`]] : [])])}</div>`;
  if (vm.status !== 'running') return `<div class="pve-usage"><div class="pve-usage-label">未运行</div><div class="pve-usage-note">分配 ${bytes(vm.maxmem)}</div></div>`;
  return `<div class="pve-usage" title="系统未上报内部内存数据。宿主侧占用可包含缓存和虚拟机开销，不能据此判断系统已用满。">
    <div class="pve-usage-label">系统用量未上报</div><div class="pve-usage-value mono">宿主占用 ${bytes(m?.hostBytes ?? vm.mem)}</div>
    <div class="pve-usage-note">分配 ${bytes(m?.allocatedBytes ?? vm.maxmem)} · 含缓存与虚拟机开销</div></div>`;
}

export function guestDiskHtml(vm) {
  const d = vm.diskUsage;
  if (d?.filesystem) {
    const fs = d.filesystem;
    return `<div class="pve-usage" title="系统盘 ${esc(fs.mountpoint || '/')} 的文件系统计数，不含其他独立挂载盘；虚拟盘分配与存储映射另列。"><div class="pve-usage-label">系统盘已用 / 容量</div>
      <div class="pve-usage-value mono">${bytes(fs.usedBytes)} <span class="muted">/ ${bytes(fs.totalBytes)}</span></div>
      ${bar(fs.usedBytes / fs.totalBytes * 100)}${facts([...(fs.availableBytes !== undefined ? [[fs.sourceType === 'qga-fsinfo' ? '可用' : '普通用户可用', bytes(fs.availableBytes)]] : []), ['虚拟盘分配', bytes(d.allocatedBytes)], ...(d.mappedBytes != null ? [['宿主已映射', bytes(d.mappedBytes)]] : [])])}</div>`;
  }
  if (d?.status === 'reported' && d.mappedBytes !== null) return `<div class="pve-usage" title="已映射指虚拟磁盘在宿主存储上已分配的数据块，按存储映射比例估算；不是客户机文件占用。快照共享块不能按独占空间相加。">
    <div class="pve-usage-label">宿主存储已映射 / 磁盘分配</div><div class="pve-usage-value mono">${bytes(d.mappedBytes)} <span class="muted">/ ${bytes(d.allocatedBytes)}</span></div>
    ${bar(d.mappedPct)}<div class="pve-usage-note">系统内文件占用未上报</div></div>`;
  return `<div class="pve-usage"><div class="pve-usage-label">实际用量未上报</div><div class="pve-usage-value mono">分配 ${bytes(d?.allocatedBytes ?? vm.maxdisk)}</div></div>`;
}

export function guestResourceDetailHtml(vm) {
  const d = vm.diskUsage;
  const volumes = d?.volumes || [];
  const extraFilesystems = (d?.filesystem?.filesystems || []).filter(f => f.mountpoint !== d.filesystem.mountpoint);
  return `<section class="tonal-panel pve-resource-detail"><div class="pve-resource-grid"><div><h4>内存</h4>${guestMemoryHtml(vm)}</div><div><h4>磁盘空间</h4>${guestDiskHtml(vm)}</div></div>
    ${volumes.length > 1 ? `<div class="pve-volume-list"><h5>虚拟磁盘明细</h5>${volumes.map(v => `<div><span class="mono">${esc(v.key)}</span><span class="mono">映射 ${bytes(v.mappedBytes)} / 分配 ${bytes(v.allocatedBytes)}</span></div>`).join('')}</div>` : ''}
    ${extraFilesystems.length ? `<div class="pve-volume-list"><h5>其他挂载点</h5>${extraFilesystems.map(f => `<div><span class="mono">${esc(f.mountpoint)}</span><span class="mono">已用 ${bytes(f.usedBytes)} / ${bytes(f.totalBytes)}</span></div>`).join('')}</div>` : ''}
    <p class="pve-usage-note pve-resource-help" title="宿主映射可包含尚未回收或快照共享的数据块，未上报的数据不记为零。">系统盘用量、虚拟盘分配与宿主映射分别统计。</p></section>`;
}

// Compact list/card surfaces retain the original density; full accounting stays in details.
export function guestMemoryCompactHtml(vm, {table = false} = {}) {
  const m = vm.memoryUsage, known = m?.status === 'reported';
  const maximum = Number((m?.allocatedBytes > 0 ? m.allocatedBytes : vm.maxmem) ?? 0);
  const allocated = Number((m?.currentBytes > 0 ? m.currentBytes : maximum) || (known ? m?.totalBytes : 0) || 0);
  const hostRaw = m?.hostBytes !== null && m?.hostBytes !== undefined && Number(m.hostBytes) > 0 ? m.hostBytes : vm.mem;
  const hostBytes = hostRaw !== null && hostRaw !== undefined && Number.isFinite(Number(hostRaw)) ? Number(hostRaw) : null;
  const hasHost = !known && vm.status === 'running' && hostBytes !== null && hostBytes > 0 && allocated > 0;
  const hasHostOnly = !known && vm.status === 'running' && hostBytes !== null && hostBytes > 0 && allocated <= 0;
  const range = m?.dynamic ? `；动态范围 ${fmtBytes(m.minBytes)}–${fmtBytes(maximum)}` : '';
  const percent = known && allocated > 0
    ? Math.min(100, Math.max(0, m.usedBytes / allocated * 100))
    : hasHost
      ? Math.min(100, Math.max(0, hostBytes / allocated * 100))
      : 0;
  const value = known
    ? `${bytes(m.usedBytes)} <span class="muted">/ ${bytes(allocated)}</span>`
    : hasHost
      ? `${table ? '<span class="muted" style="font-size:10px;">宿主 </span>' : ''}${bytes(hostBytes)} <span class="muted">/ ${bytes(allocated)}</span>`
      : hasHostOnly
        ? `${table ? '<span class="muted" style="font-size:10px;">宿主 </span>' : ''}${bytes(hostBytes)}`
        : allocated > 0
          ? `<span class="muted">${vm.status === 'running' ? '分配 ' : '— / '}${bytes(allocated)}</span>`
          : `<span class="muted">${vm.status === 'running' ? '未上报' : '—'} / ${bytes(allocated)}</span>`;
  const title = known
    ? `系统已用 ${fmtBytes(m.usedBytes)}；系统可用 ${fmtBytes(m.availableBytes)}；系统总量 ${fmtBytes(m.totalBytes)}；当前分配 ${fmtBytes(allocated)}；上限 ${fmtBytes(maximum)}${range}。进度条按已用 / 当前分配计算。`
    : `客户机未上报内部用量；虚拟机分配 ${fmtBytes(allocated)}。宿主侧占用 ${fmtBytes(hostBytes ?? 0)} 包括缓存和虚拟机开销（不按系统用满告警）。`;
  const label = (hasHost || hasHostOnly) ? `宿主内存${m?.dynamic ? ' ↕' : ''}` : `内存${m?.dynamic ? ' ↕' : ''}`;
  return `<div class="pve-compact-memory" title="${esc(title)}">${table ? `<div class="mono" style="font-size:12px;">${value}</div>` : `<div class="pve-metric-head"><span>${label}</span><span class="mono">${value}</span></div>`}<div class="progress-bar"${table ? ' style="width:92px;margin-top:4px;"' : ''}><div class="progress-fill ${known ? tone(percent) : ''}" style="width:${percent.toFixed(1)}%;"></div></div></div>`;
}

export function guestDiskCompactHtml(vm, {inlineSource = true} = {}) {
  const d = vm.diskUsage, fs = d?.filesystem;
  const allocated = Number((d?.allocatedBytes > 0 ? d.allocatedBytes : vm.maxdisk) ?? 0);
  const gi = (n) => (Number(n) / 1024 ** 3).toFixed(Number(n) < 10 * 1024 ** 3 ? 2 : 1).replace(/\.0$/, '');
  const pair = (used) => `${gi(used)} <span class="muted">/ ${gi(allocated)} GiB</span>`;
  if (fs) return `<span title="系统盘 ${esc(fs.mountpoint || '/')} 文件已用 / 虚拟盘分配；文件系统容量 ${esc(fmtBytes(fs.totalBytes))}。独立挂载盘见详情。">${pair(fs.usedBytes)}</span>`;
  const known = d?.status === 'reported' && d.mappedBytes !== null;
  if (known) return `<span title="宿主存储已映射 / 虚拟盘分配；不是客户机文件大小，含尚未回收的数据块，快照可能共享。系统内文件用量见详情。">${inlineSource ? '<span class="muted" style="font-size:10px;">映射 </span>' : ''}${pair(d.mappedBytes)}</span>`;
  const rawDisk = vm.disk !== null && vm.disk !== undefined && Number.isFinite(Number(vm.disk)) ? Number(vm.disk) : null;
  if (rawDisk !== null && rawDisk > 0 && allocated > 0) {
    return `<span title="PVE 上报磁盘已用 / 虚拟盘分配。">${pair(rawDisk)}</span>`;
  }
  return `<span title="实际磁盘用量未上报；这里只显示虚拟磁盘分配容量。"><span class="muted">— / ${gi(allocated)} GiB</span></span>`;
}


export function guestDiskMeterHtml(vm, {table = false} = {}) {
  const d = vm.diskUsage;
  const rawDisk = vm.disk !== null && vm.disk !== undefined && Number.isFinite(Number(vm.disk)) && Number(vm.disk) > 0 ? Number(vm.disk) : null;
  const used = d?.filesystem?.usedBytes ?? d?.mappedBytes ?? rawDisk;
  const capacity = Number((d?.allocatedBytes > 0 ? d.allocatedBytes : vm.maxdisk) ?? 0);
  const known = used !== null && used !== undefined && capacity > 0;
  const percent = known ? Math.min(100, Math.max(0, used / capacity * 100)) : 0;
  const value = guestDiskCompactHtml(vm, {inlineSource:table});
  const label = d?.filesystem ? '磁盘' : d?.status === 'reported' && d.mappedBytes !== null ? '磁盘映射' : '磁盘';
  return `<div class="pve-compact-disk">${table ? `<div class="mono" style="font-size:12px;">${value}</div>` : `<div class="pve-metric-head"><span>${label}</span><span class="mono">${value}</span></div>`}<div class="progress-bar"${table ? ' style="width:92px;margin-top:4px;"' : ''}><div class="progress-fill ${known ? tone(percent) : ''}" style="width:${percent.toFixed(1)}%;"></div></div></div>`;
}
