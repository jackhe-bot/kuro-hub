/**
 * HomeNet Hub — 首页 (Approved Scheme B v2 Zero-Stretch iPadOS Bento)
 * Left Column (328px): 3 independent natural-height cards (Mascot Clock + Health KPI/Sparkline + Alerts/Activity)
 * Right Column: Compact Services Card (iOS segmented group filter) + Larger 6-card 3x2 PVE Live Grid
 */

import { apiGet, apiPost } from '../api.js';
import { esc, safeUrl, fmtBytes, fmtRelative, toast } from '../components.js';
import { auditPresentation } from '../audit-format.js';
import { createPollingLoop } from '../pve-refresh-loop.mjs';
import { normalizeDomainHost } from '../hub-linkage.js';
import { uploadPersonalImage } from '../personal-utils.js';
import { createKuroRichEditor } from '../kuro-rich-editor.js?v=20261205v14';

const HOME_SVC_PAGE_SIZE = 6;
const HOME_PVE_PAGE_SIZE = 6;
const HOME_SVG_IMAGE = '<svg class="home-svg-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>';
const HOME_SVG_SHIELD = '<svg class="home-svg-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
const HOME_SVG_PIN = '<svg class="home-svg-ic" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';

function renderTextWithHashTags(rawText, compact = true) {
  const str = String(rawText || '');
  if (!str) return '';
  const re = /(^|[\s,，。；;、()（）【】「」])#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})(?=$|[\s,，。；;、()（）【】「」!?！？])/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(m[2])) {
      continue;
    }
    out += esc(str.slice(last, m.index));
    out += esc(m[1]);
    out += `<span class="hn-hash-label is-tag${compact ? ' is-sm' : ''}"><span class="hn-hash-mark">#</span>${esc(m[2])}</span>`;
    last = m.index + m[0].length;
  }
  out += esc(str.slice(last));
  return out;
}

function ringColor(pct) {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return 'var(--ios-ring-missing)';
  if (pct >= 85) return 'var(--danger)';
  if (pct >= 70) return 'var(--warn)';
  return 'var(--accent)';
}

function renderMiniRing(pct, label, sublabel, toneColor = null, title = '') {
  const missing = pct === null || pct === undefined || !Number.isFinite(Number(pct));
  const clamped = missing ? 0 : Math.max(0, Math.min(100, Number(pct)));
  const sz = 52;
  const sw = 5;
  const r = (sz - sw) / 2;
  const cx = sz / 2;
  const cy = sz / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamped / 100);
  const stroke = missing ? 'var(--ios-ring-missing)' : toneColor || ringColor(clamped);

  return `
    <div class="bring"${title ? ` title="${esc(title)}"` : ''}>
      <div class="bring-ring" style="position:relative;width:${sz}px;height:${sz}px;display:grid;place-items:center;">
        <svg width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}" fill="none" aria-hidden="true">
          <circle
            cx="${cx}" cy="${cy}" r="${r.toFixed(1)}"
            stroke="${missing ? 'var(--ios-ring-missing)' : 'var(--ios-ring-track)'}"
            stroke-width="${sw}"
            ${missing ? 'stroke-dasharray="3 3" opacity="0.65"' : ''}
          />
          ${
            missing
              ? ''
              : `<circle
                  cx="${cx}" cy="${cy}" r="${r.toFixed(1)}"
                  stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"
                  stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
                  transform="rotate(-90 ${cx} ${cy})"
                />`
          }
        </svg>
        <span class="mono" style="position:absolute;font-size:${missing ? '10px' : '11.5px'};font-weight:700;color:${missing ? 'var(--text-muted)' : 'var(--text-primary)'};">
          ${missing ? '—' : `${Math.round(clamped)}%`}
        </span>
      </div>
      <span class="bring-lbl">${esc(label)}</span>
      <span class="bring-sub mono">${esc(sublabel)}</span>
    </div>
  `;
}

function renderDualSparkline(points) {
  const w = 132;
  const h = 34;
  const list = Array.isArray(points) ? points : [];
  const downs = list.map((p) => Number(p.downloadBytes || p.downBytes || p.rxBytes || p.bytes || 0));
  const ups = list.map((p) => Number(p.uploadBytes || p.upBytes || p.txBytes || 0));
  const maxV = Math.max(0, ...downs, ...ups);

  if (list.length < 2 || maxV <= 0) {
    const y = (h - 6).toFixed(1);
    return `
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true">
        <line x1="3" y1="${y}" x2="${w - 3}" y2="${y}" stroke="var(--text-muted)" stroke-width="1.5" stroke-dasharray="3 3" opacity="0.55"/>
      </svg>
    `;
  }

  const toPath = (arr) =>
    arr
      .map((v, i) => {
        const x = 3 + (i / (arr.length - 1)) * (w - 6);
        const y = h - 4 - (v / maxV) * (h - 8);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  const downPath = toPath(downs);
  const upPath = toPath(ups);
  return `
    <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true">
      <path d="${upPath}" stroke="var(--indigo)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.72"/>
      <path d="${downPath}" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;
}

function formatClock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const weeks = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const dateStr = `${now.getMonth() + 1}月${now.getDate()}日 · ${weeks[now.getDay()]}`;
  return { time: `${hh}:${mm}`, date: dateStr };
}

function fmtShortGiB(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0G';
  const g = n / (1024 ** 3);
  if (g >= 100) return `${Math.round(g)}G`;
  if (g >= 1) return `${g.toFixed(1)}G`;
  return `${Math.round(n / (1024 ** 2))}M`;
}

function fmtUptimeCompact(sec) {
  const s = Number(sec || 0);
  if (!Number.isFinite(s) || s <= 0) return '已关机';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function finiteNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function extractVmMetrics(vm) {
  const running = vm.status === 'running';
  const rawCpuPct = finiteNum(vm.cpuPct);
  const rawCpu = finiteNum(vm.cpu);
  const cpuPct = running ? (rawCpuPct !== null ? rawCpuPct : rawCpu !== null ? rawCpu * 100 : null) : null;
  const cpuSub = vm.cpus ? `${vm.cpus} vCPU` : running ? '运行中' : '未运行';

  // Balloon-aware memory accounting matching server/adapters/pve-metrics.mjs (vm.memoryUsage)
  const m = vm.memoryUsage || null;
  let memPct = null;
  let memSub = '未上报';
  let memTitle = '';
  const maxMem = finiteNum(m?.allocatedBytes) ?? finiteNum(vm.maxmem);
  const allocMem = finiteNum(m?.currentBytes) ?? maxMem;
  const rawMem = finiteNum(vm.mem);
  if (running) {
    const usedMem = finiteNum(m?.usedBytes);
    const totalMem = finiteNum(m?.totalBytes);
    const directMemPct = finiteNum(vm.memUsagePct) ?? finiteNum(vm.memPct);
    if (m && m.status === 'reported' && usedMem !== null) {
      const denom = allocMem !== null && allocMem > 0 ? allocMem : totalMem;
      memPct = denom !== null && denom > 0 ? Math.min(100, Math.max(0, (usedMem / denom) * 100)) : finiteNum(m.usedPct);
      memSub = denom !== null && denom > 0 ? `${fmtShortGiB(usedMem)}/${fmtShortGiB(denom)}` : fmtShortGiB(usedMem);
      memTitle = `系统已用 ${fmtBytes(usedMem)}${m.availableBytes != null ? ` · 可用 ${fmtBytes(m.availableBytes)}` : ''}${denom ? ` · 当前分配 ${fmtBytes(denom)}` : ''}`;
    } else if (m && m.status === 'unavailable') {
      memPct = null;
      memSub = '未上报';
      memTitle = `客户机未上报内部内存；分配 ${fmtBytes(allocMem ?? 0)}，宿主占用 ${fmtBytes(m.hostBytes ?? rawMem ?? 0)}（含缓存与虚拟机开销）`;
    } else if (directMemPct !== null && maxMem !== null && maxMem > 0) {
      memPct = directMemPct;
      memSub = `${fmtShortGiB(rawMem ?? (directMemPct / 100) * maxMem)}/${fmtShortGiB(maxMem)}`;
    } else if (maxMem !== null && maxMem > 0 && rawMem !== null) {
      memPct = (rawMem / maxMem) * 100;
      memSub = `${fmtShortGiB(rawMem)}/${fmtShortGiB(maxMem)}`;
    }
  } else {
    memSub = maxMem !== null && maxMem > 0 ? `配额 ${fmtShortGiB(maxMem)}` : '已关机';
  }

  // Real guest filesystem / host thin-mapping disk accounting matching pve-metrics.mjs (vm.diskUsage)
  const d = vm.diskUsage || null;
  const fs = d?.filesystem || null;
  let diskPct = null;
  let diskLabel = '磁盘';
  let diskSub = '未上报';
  let diskTitle = '';
  const allocatedDisk = finiteNum(d?.allocatedBytes) ?? finiteNum(vm.maxdisk);
  const fsUsed = finiteNum(fs?.usedBytes);
  const fsTotal = finiteNum(fs?.totalBytes);
  const mappedDisk = finiteNum(d?.mappedBytes);
  const rawDisk = finiteNum(vm.disk);

  if (fs && fsUsed !== null) {
    const cap = allocatedDisk !== null && allocatedDisk > 0 ? allocatedDisk : fsTotal;
    diskPct = cap !== null && cap > 0 ? Math.min(100, Math.max(0, (fsUsed / cap) * 100)) : null;
    diskLabel = '磁盘';
    diskSub = cap !== null && cap > 0 ? `${fmtShortGiB(fsUsed)}/${fmtShortGiB(cap)}` : fmtShortGiB(fsUsed);
    diskTitle = `系统盘 ${fs.mountpoint || '/'} 已用 ${fmtBytes(fsUsed)}${cap ? ` / 分配 ${fmtBytes(cap)}` : ''}${fsTotal ? `（文件系统总量 ${fmtBytes(fsTotal)}）` : ''}`;
  } else if (d?.status === 'reported' && mappedDisk !== null && allocatedDisk !== null && allocatedDisk > 0) {
    diskPct = finiteNum(d.mappedPct) ?? Math.min(100, Math.max(0, (mappedDisk / allocatedDisk) * 100));
    diskLabel = '磁盘映射';
    diskSub = `${fmtShortGiB(mappedDisk)}/${fmtShortGiB(allocatedDisk)}`;
    diskTitle = `宿主存储已映射 ${fmtBytes(mappedDisk)} / 虚拟盘分配 ${fmtBytes(allocatedDisk)}（按存储映射估算，非客户机文件大小）`;
  } else if (!d && rawDisk !== null && rawDisk > 0 && allocatedDisk !== null && allocatedDisk > 0) {
    diskPct = Math.min(100, Math.max(0, (rawDisk / allocatedDisk) * 100));
    diskLabel = '磁盘';
    diskSub = `${fmtShortGiB(rawDisk)}/${fmtShortGiB(allocatedDisk)}`;
  } else if (allocatedDisk !== null && allocatedDisk > 0) {
    diskSub = running ? '未上报' : `盘 ${fmtShortGiB(allocatedDisk)}`;
    diskTitle = `实际磁盘用量未上报；虚拟磁盘分配容量 ${fmtBytes(allocatedDisk)}`;
  }

  return { running, cpuPct, cpuSub, memPct, memSub, memTitle, diskPct, diskLabel, diskSub, diskTitle };
}

function extractHostLabel(href) {
  try {
    return new URL(href).host;
  } catch {
    return href || '';
  }
}

export async function renderView(hostEl, ctx) {
  let destroyed = false;
  let overview = ctx.store.get().overview || null;
  let portal = null;
  let pveData = null;
  let gwByDomain = new Map();
  let serviceStatuses = {};
  let statusLoaded = false;
  let notesTotal = 0;

  let activeGroupId = 'all';
  let svcPage = 1;
  let pvePage = 1;
  let pveFilter = 'all'; // all | running | stopped

  // Home cover-reveal quick-note state (never exposes private note content on default state)
  let shellMounted = false;
  let quickEditor = null;
  let quickBody = '';
  let quickUploadingCount = 0;
  let quickSaving = false;

  const isQuickDraftActive = () => {
    if (quickUploadingCount > 0 || quickSaving) return true;
    if (quickBody.trim()) return true;
    if (quickEditor && typeof quickEditor.isEmpty === 'function') {
      try {
        return !quickEditor.isEmpty();
      } catch {
        return false;
      }
    }
    return false;
  };

  function syncQuickDraftClass() {
    const card = hostEl.querySelector('#homeNotesCard');
    if (card) card.classList.toggle('is-draft-active', isQuickDraftActive());
  }

  function syncNotesCountUi() {
    const cntEl = hostEl.querySelector('#homeNotesCoverCnt');
    if (cntEl) cntEl.textContent = String(notesTotal);
  }

  function syncQuickComposerUi() {
    const pickBtn = hostEl.querySelector('#btnHomeQuickPickImg');
    const saveBtn = hostEl.querySelector('#btnHomeSaveQuickNote');
    const uploading = quickUploadingCount > 0;
    if (pickBtn) {
      pickBtn.disabled = uploading || quickSaving;
      pickBtn.innerHTML = uploading ? '上传中…' : `${HOME_SVG_IMAGE}<span>图片</span>`;
    }
    if (saveBtn) {
      saveBtn.disabled = quickSaving || uploading;
      saveBtn.textContent = quickSaving ? '发布中…' : '发布';
    }
  }

  async function refreshHomeNotesCount() {
    try {
      const res = await apiGet('/api/personal/notes?status=active&limit=1');
      if (destroyed || !res) return;
      notesTotal = Number(res.total || 0);
      ctx.store.set({ personalNotesSummary: { total: notesTotal } });
      syncNotesCountUi();
    } catch {
      // silent refresh error
    }
  }

  async function uploadQuickImage(file) {
    if (!file) throw new Error('未选择图片');
    quickUploadingCount += 1;
    syncQuickComposerUi();
    syncQuickDraftClass();
    try {
      const url = await uploadPersonalImage(file, 'notes');
      const alt = (file.name || '').replace(/\.[^.]+$/, '') || '图片';
      return { url, alt };
    } catch (err) {
      toast(err?.message || `上传 ${file.name || '图片'} 失败`, 'danger');
      throw err;
    } finally {
      quickUploadingCount = Math.max(0, quickUploadingCount - 1);
      if (!destroyed) {
        syncQuickComposerUi();
        syncQuickDraftClass();
      }
    }
  }

  function insertQuickImageIntoEditor(url, alt = '图片') {
    if (!quickEditor || !url) return;
    if (typeof quickEditor.insertImage === 'function') {
      quickEditor.insertImage(url, alt);
    } else if (typeof quickEditor.setMarkdown === 'function') {
      const cur = String(quickEditor.getMarkdown?.() || '');
      const mdImg = `![${alt}](${url})`;
      const nextMd = cur ? `${cur}${cur.endsWith('\n') ? '' : '\n'}${mdImg}` : mdImg;
      quickEditor.setMarkdown(nextMd);
      quickBody = nextMd;
    }
    quickEditor.focus?.();
    syncQuickDraftClass();
  }

  async function uploadAndInsertQuickFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.size > 0 && (!f.type || f.type.startsWith('image/')));
    if (!files.length) return;
    let okCount = 0;
    for (const file of files) {
      if (destroyed) return;
      try {
        const res = await uploadQuickImage(file);
        if (destroyed || !res?.url) continue;
        insertQuickImageIntoEditor(res.url, res.alt);
        okCount++;
      } catch {
        // uploadQuickImage already reported the error toast
      }
    }
    if (okCount > 0 && !destroyed) {
      toast(`已插入 ${okCount} 张图片`, 'ok');
    }
  }

  async function submitQuickNote() {
    if (destroyed || quickSaving || quickUploadingCount > 0) return;
    const rawMd = quickEditor && typeof quickEditor.getMarkdown === 'function' ? String(quickEditor.getMarkdown() || '') : quickBody;
    const bodyText = rawMd.trim();
    if (!bodyText) {
      toast('请输入随手记内容或粘贴图片', 'warn');
      quickEditor?.focus?.();
      return;
    }
    quickSaving = true;
    syncQuickComposerUi();
    syncQuickDraftClass();
    try {
      await apiPost('/api/personal/notes', {
        body: bodyText,
        images: [],
      });
      quickBody = '';
      if (quickEditor && typeof quickEditor.setMarkdown === 'function') {
        quickEditor.setMarkdown('');
      }
      toast('已记入随手记', 'ok');
      await refreshHomeNotesCount();
    } catch (err) {
      toast(err?.message || '保存随手记失败', 'danger');
    } finally {
      quickSaving = false;
      if (!destroyed) {
        const notesCard = hostEl.querySelector('#homeNotesCard');
        if (notesCard && document.activeElement && notesCard.contains(document.activeElement)) {
          try {
            document.activeElement.blur();
          } catch {
            // ignore blur errors
          }
        }
        syncQuickComposerUi();
        syncQuickDraftClass();
        syncNotesCountUi();
      }
    }
  }

  function getHomeStatusMeta(serviceId) {
    const st = serviceStatuses && serviceId ? serviceStatuses[serviceId] : null;
    if (!statusLoaded && !st) {
      return { cls: 'is-pending', title: '检测在线状态中…' };
    }
    if (st && st.online === true) {
      const ms = Number(st.latencyMs);
      const label = Number.isFinite(ms) && ms > 0 ? `在线 · ${ms}ms` : '在线';
      return { cls: 'is-online', title: label };
    }
    if (st && st.online === false) {
      return { cls: 'is-offline', title: '离线或不可达' };
    }
    return { cls: 'is-pending', title: '检测在线状态中…' };
  }

  function applyHomeStatusDots() {
    hostEl.querySelectorAll('[data-home-status-dot]').forEach((dot) => {
      const svcId = dot.getAttribute('data-home-status-dot') || '';
      const meta = getHomeStatusMeta(svcId);
      dot.className = `hp-status-dot is-home ${meta.cls}`;
      dot.title = meta.title;
      dot.setAttribute('aria-label', meta.title);
    });
  }

  async function loadHomePortalStatuses() {
    if (destroyed) return;
    try {
      const res = await apiGet('/api/portal/status');
      if (destroyed) return;
      if (res && typeof res.statuses === 'object' && res.statuses !== null) {
        serviceStatuses = res.statuses;
      }
      statusLoaded = true;
      applyHomeStatusDots();
    } catch {
      // silent non-blocking probe error
    }
  }

  async function loadAll() {
    const [ovRes, portalRes, pveRes, gwRes, notesRes] = await Promise.allSettled([
      ctx.refreshOverview(),
      apiGet('/api/portal'),
      apiGet('/api/pve/overview'),
      apiGet('/api/gateway/routes'),
      apiGet('/api/personal/notes?status=active&limit=1'),
    ]);
    if (destroyed) return;
    if (ovRes.status === 'fulfilled' && ovRes.value) overview = ovRes.value;
    if (portalRes.status === 'fulfilled' && portalRes.value) {
      portal = portalRes.value;
      ctx.store.set({ portalSummary: { total: portal.services?.length || 0 } });
    }
    if (pveRes.status === 'fulfilled' && pveRes.value) {
      pveData = pveRes.value;
      const summary = pveData.summary || null;
      if (summary) ctx.store.set({ pveSummary: summary });
    }
    gwByDomain = new Map();
    if (gwRes.status === 'fulfilled' && Array.isArray(gwRes.value?.routes)) {
      for (const rt of gwRes.value.routes) {
        const host = normalizeDomainHost(rt?.domain);
        if (host) gwByDomain.set(host, rt);
      }
    }
    if (notesRes.status === 'fulfilled' && notesRes.value) {
      notesTotal = Number(notesRes.value.total || 0);
      ctx.store.set({ personalNotesSummary: { total: notesTotal } });
    }
    render();
    loadHomePortalStatuses();
  }

  function getAllVms() {
    const vms = [];
    if (Array.isArray(pveData?.vms) && pveData.vms.length) {
      for (const vm of pveData.vms) {
        vms.push({ ...vm, _hostId: vm.hostId || pveData.activeHostId, _hostName: vm.hostName || vm.node || 'pve' });
      }
    } else if (Array.isArray(pveData?.hosts)) {
      for (const h of pveData.hosts) {
        const list = Array.isArray(h.vms) ? h.vms : Array.isArray(h.guests) ? h.guests : [];
        for (const vm of list) {
          vms.push({ ...vm, _hostId: h.id, _hostName: h.name || h.id });
        }
      }
    }
    // Sort running first, then by vmid ascending
    vms.sort((a, b) => {
      const ra = a.status === 'running' ? 0 : 1;
      const rb = b.status === 'running' ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return Number(a.vmid || 0) - Number(b.vmid || 0);
    });
    return vms;
  }

  function bindNavButtons(root) {
    if (!root) return;
    root.querySelectorAll('[data-home-nav]').forEach((el) => {
      el.addEventListener('click', () => {
        ctx.navigate(el.getAttribute('data-home-nav'));
      });
    });
  }

  function ensureShell() {
    if (shellMounted || destroyed) return;
    hostEl.innerHTML = `
      <div class="home-page-stack">
      <div class="home-bento">
        <!-- LEFT COLUMN (328px): 3 Independent Natural-Height Cards -->
        <div class="home-col-left" id="homeColLeft"></div>

        <!-- RIGHT COLUMN: Top Row (Services + Quick Notes Side Card) + Larger 6-Card PVE Monitor -->
        <div class="home-col-right">
          <div class="home-top-row">
            <!-- Top Card Left: Pinned Services Grid (Fixed Height + Clean Pagination) -->
            <section class="bento-card home-svc-card" id="homeSvcCard"></section>

            <!-- Top Card Right: 快速随手记（默认全幅罗小黑隐私封面，Hover / 聚焦 / 有草稿丝滑切换录入层） -->
            <section
              id="homeNotesCard"
              class="bento-card home-notes-card is-cover-mode${isQuickDraftActive() ? ' is-draft-active' : ''}"
              aria-label="快速随手记"
            >
              <!-- Cover Layer: Full-bleed Luo Xiaohei illustration + frosted bottom bar -->
              <div class="home-notes-cover">
                <img
                  src="/assets/bg-xiaohei-notes.jpg?v=20261205v9"
                  alt="快速随手记"
                  class="home-notes-cover-img"
                  loading="eager"
                />
                <div class="home-notes-cover-bar">
                  <div class="home-notes-cover-left">
                    <span class="pulse-dot ok"></span>
                    <span class="home-notes-cover-title">快速随手记</span>
                    <span class="home-notes-cover-cnt mono" id="homeNotesCoverCnt">${notesTotal}</span>
                  </div>
                  <div class="home-notes-cover-right">
                    <span class="home-notes-cover-hint">悬停记录</span>
                    <button type="button" class="home-notes-cover-all" data-home-nav="notes">全部 ↗</button>
                  </div>
                </div>
              </div>

              <!-- Composer Layer: Smoothly revealed on hover / focus-within / draft-active -->
              <div class="home-notes-composer-layer">
                <div class="home-notes-comp-head">
                  <div class="home-notes-head-left">
                    <span class="pulse-dot ok"></span>
                    <h2 class="home-card-title">随手记一笔</h2>
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" data-home-nav="notes">全部 ↗</button>
                </div>

                <form class="home-notes-quickbar is-compact-card" id="homeNotesQuickForm">
                  <div class="home-note-rich-host" id="homeNoteRichHost"></div>
                  <div class="home-notes-compact-foot">
                    <button type="button" class="btn btn-tonal btn-sm" id="btnHomeQuickPickImg">
                      ${HOME_SVG_IMAGE}<span>图片</span>
                    </button>
                    <button type="submit" class="btn btn-primary btn-sm" id="btnHomeSaveQuickNote">
                      发布
                    </button>
                  </div>
                </form>
              </div>
            </section>
          </div>

          <!-- Bottom Larger Card: PVE VMs & Containers (3x2 Spacious Ring Cards) -->
          <section class="bento-card home-pve-card" id="homePveCard"></section>
        </div>
      </div>
      </div>
    `;
    shellMounted = true;

    const notesCard = hostEl.querySelector('#homeNotesCard');
    const quickForm = hostEl.querySelector('#homeNotesQuickForm');
    const richHost = hostEl.querySelector('#homeNoteRichHost');

    bindNavButtons(notesCard);

    if (richHost) {
      quickEditor = createKuroRichEditor(richHost, {
        compact: true,
        initialMarkdown: quickBody,
        placeholder: '输入文字、键入 / 插入标题/表格/待办/代码，或直接 Ctrl+V 粘贴截图，支持 #标签…',
        onChange: (md) => {
          quickBody = String(md || '');
          syncQuickDraftClass();
        },
        onSubmit: () => {
          submitQuickNote();
        },
        onUploadImage: (file) => uploadQuickImage(file),
      });
    }

    hostEl.querySelector('#btnHomeQuickPickImg')?.addEventListener('click', () => {
      if (quickUploadingCount > 0 || quickSaving) return;
      quickEditor?.triggerImagePick?.();
    });

    quickForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      submitQuickNote();
    });

    // Cover-reveal dragover highlight + fallback drop handler when dropped outside the rich editor
    let dragDepth = 0;
    notesCard?.addEventListener('dragenter', (e) => {
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      notesCard.classList.add('is-dragover');
    });
    notesCard?.addEventListener('dragover', (e) => {
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault();
      notesCard.classList.add('is-dragover');
    });
    notesCard?.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) notesCard.classList.remove('is-dragover');
    });
    notesCard?.addEventListener(
      'drop',
      () => {
        dragDepth = 0;
        notesCard.classList.remove('is-dragover');
      },
      true
    );
    notesCard?.addEventListener('drop', (e) => {
      if (e.defaultPrevented || (richHost && richHost.contains(e.target))) return;
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      uploadAndInsertQuickFiles(e.dataTransfer.files);
    });

    syncQuickComposerUi();
    syncNotesCountUi();
    syncQuickDraftClass();
  }

  function renderLeftCol() {
    if (destroyed) return;
    const colLeft = hostEl.querySelector('#homeColLeft');
    if (!colLeft) return;

    const clk = formatClock();
    const s = overview?.summary || {};
    const alerts = Array.isArray(overview?.alerts) ? overview.alerts.slice(0, 3) : [];
    const audits = Array.isArray(overview?.recentAudits) ? overview.recentAudits.slice(0, 2) : [];
    const traffic24h = Array.isArray(overview?.trafficSeries?.h24)
      ? overview.trafficSeries.h24
      : Array.isArray(overview?.trafficSeries?.hours24)
        ? overview.trafficSeries.hours24
        : Array.isArray(overview?.traffic24h)
          ? overview.traffic24h
          : [];
    const total24hDown = traffic24h.reduce((acc, p) => acc + Number(p.downloadBytes || p.downBytes || p.rxBytes || p.bytes || 0), 0);
    const total24hUp = traffic24h.reduce((acc, p) => acc + Number(p.uploadBytes || p.upBytes || p.txBytes || 0), 0);

    const allPinned = (Array.isArray(portal?.services) ? portal.services : []).filter((item) => item.pinned !== false);
    const allVms = getAllVms();
    const runningCount = allVms.filter((v) => v.status === 'running').length;

    const anomalyHits = Number(s.anomalyHits24h || 0);
    const attackHits = Number(s.attackHits24h || 0);
    const vpsOfflineCount =
      Number.isFinite(Number(s.vpsTotal)) && Number.isFinite(Number(s.vpsOnline))
        ? Math.max(0, Number(s.vpsTotal) - Number(s.vpsOnline))
        : 0;
    const hasDangerAlert = (Array.isArray(overview?.alerts) ? overview.alerts : []).some(
      (a) => (a.severity || a.level) === 'danger' || (a.severity || a.level) === 'error'
    );
    const overallStatus =
      vpsOfflineCount > 0 || hasDangerAlert
        ? { label: vpsOfflineCount > 0 ? `离线 ${vpsOfflineCount} 节点` : '部分异常', dot: 'danger' }
        : { label: '全网在线', dot: 'ok ping' };

    colLeft.innerHTML = `
      <!-- Card 1: Mascot Artwork + Frosted Clock Bar -->
      <section class="home-art-card" aria-label="欢迎与时钟">
        <img src="/portal-icons/mascot.webp" alt="Kuro Hub" />
        <div class="home-art-bar">
          <div>
            <div class="home-art-clock" id="homeLiveClock">${esc(clk.time)}</div>
            <div class="home-art-date" id="homeLiveDate">${esc(clk.date)}</div>
          </div>
          <div class="home-art-status">
            <div style="display:inline-flex;align-items:center;gap:5px;font-weight:600;">
              <span class="pulse-dot ${overallStatus.dot}"></span>
              <span>${esc(overallStatus.label)}</span>
            </div>
            <div class="mono" style="opacity:0.84;font-size:10.5px;">
              PVE ${runningCount}/${allVms.length} · 服务 ${allPinned.length}
            </div>
          </div>
        </div>
      </section>

      <!-- Card 2: Network & Security Health (2x2 Pastel KPIs + 24h Sparkline) -->
      <section class="bento-card home-health-card">
        <div class="home-card-head">
          <h2 class="home-card-title">网络与安全健康</h2>
          <button type="button" class="btn btn-ghost btn-sm" data-home-nav="overview">总览 ›</button>
        </div>
        <div class="hw-grid">
          <button type="button" class="hw-cell blue" data-home-nav="vps-sub">
            <div class="hw-k">VPS 代理节点</div>
            <div class="hw-v mono">${s.vpsOnline ?? '—'}/${s.vpsTotal ?? '—'}</div>
          </button>
          <button type="button" class="hw-cell purple" data-home-nav="mesh">
            <div class="hw-k">私有组网 Mesh</div>
            <div class="hw-v mono">${s.meshOnline ?? '—'}/${s.meshTotal ?? '—'}</div>
            <div class="hw-s">${Number(s.meshPendingRoutes ?? s.pendingRoutes ?? 0) > 0 ? `${s.meshPendingRoutes ?? s.pendingRoutes} 条待审批` : '路由已同步'}</div>
          </button>
          <button type="button" class="hw-cell green" data-home-nav="openlucky">
            <div class="hw-k">反代与证书</div>
            <div class="hw-v mono">${s.proxyTotal ?? '—'}</div>
            <div class="hw-s">TLS ${s.certTotal ?? s.certsTotal ?? 0} 张</div>
          </button>
          <button type="button" class="hw-cell amber" data-home-nav="logs">
            <div class="hw-k">24h 安全与异常</div>
            <div class="hw-v mono">${anomalyHits}</div>
            <div class="hw-s">${attackHits > 0 ? `拦截攻击 ${attackHits} 次` : '运行平稳'}</div>
          </button>
        </div>
        <div class="spark-strip">
          <div style="min-width:0;">
            <div style="font-size:11px;font-weight:600;color:var(--text-secondary);">24h 代理流量趋势</div>
            <div class="mono muted home-traffic-vals" style="font-size:11px;margin-top:2px;">
              <span>↓ ${esc(fmtBytes(total24hDown))}</span>
              <span aria-hidden="true">·</span>
              <span>↑ ${esc(fmtBytes(total24hUp))}</span>
            </div>
          </div>
          ${renderDualSparkline(traffic24h)}
        </div>
      </section>

      <!-- Card 3: Pending Alerts & Recent Activity -->
      <section class="bento-card home-alerts-card">
        <div class="home-card-head">
          <h2 class="home-card-title">待处理与动态</h2>
          <button type="button" class="btn btn-ghost btn-sm" data-home-nav="logs">全部 ›</button>
        </div>
        ${
          alerts.length
            ? alerts
                .map((al) => {
                  const sev = al.severity || al.level || 'info';
                  const tone = sev === 'danger' || sev === 'error' ? 'danger' : sev === 'warn' ? 'warn' : 'info';
                  const targetView =
                    al.targetView ||
                    (al.module === 'vps' || al.module === 'vps-sub' || al.module === 'sub'
                      ? 'vps-sub'
                      : al.module === 'mesh'
                        ? 'mesh'
                        : al.module === 'openlucky'
                          ? 'openlucky'
                          : al.module === 'pve'
                            ? 'pve'
                            : 'logs');
                  return `
                    <button type="button" class="home-al-row" data-home-nav="${targetView}">
                      <span class="pulse-dot ${tone}" style="margin-top:5px;"></span>
                      <div style="min-width:0;flex:1;">
                        <div style="font-size:12.5px;font-weight:600;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(al.title || al.message || '系统告警')}</div>
                        <div class="muted" style="font-size:11px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(al.detail || al.source || '')}</div>
                      </div>
                    </button>
                  `;
                })
                .join('')
            : `<div class="tonal-panel" style="padding:11px 12px;border-radius:13px;background:var(--ios-surface-low);border:1px solid var(--ios-divider);font-size:12px;color:var(--ok-text);display:flex;align-items:center;gap:8px;">
                 <span class="pulse-dot ok"></span>
                 <span>当前暂无待处理告警，各链路运行正常</span>
               </div>`
        }
        ${
          audits.length
            ? `<div style="margin-top:2px;display:flex;flex-direction:column;gap:6px;">
                ${audits
                  .map((row) => {
                    const pres = auditPresentation(row);
                    return `
                      <button type="button" class="home-al-row" data-home-nav="logs">
                        <span class="badge badge-neutral" style="font-size:10px;padding:1px 7px;">动态</span>
                        <div style="min-width:0;flex:1;">
                          <div style="font-size:12px;font-weight:550;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(pres.action)} · ${esc(pres.target)}</div>
                          <div class="muted" style="font-size:10.5px;">${esc(fmtRelative(row.createdAt))}</div>
                        </div>
                      </button>
                    `;
                  })
                  .join('')}
              </div>`
            : ''
        }
      </section>
    `;

    bindNavButtons(colLeft);
  }

  function renderSvcCard() {
    if (destroyed) return;
    const svcCard = hostEl.querySelector('#homeSvcCard');
    if (!svcCard) return;

    // Portal services (pinned only on Homepage — fixed-height paged grid, no category tabs)
    const allPinned = (Array.isArray(portal?.services) ? portal.services : []).filter((item) => item.pinned !== false);
    const filteredSvcs = allPinned;
    const svcPages = Math.max(1, Math.ceil(filteredSvcs.length / HOME_SVC_PAGE_SIZE));
    svcPage = Math.max(1, Math.min(svcPages, svcPage));
    const pageSvcs = filteredSvcs.slice((svcPage - 1) * HOME_SVC_PAGE_SIZE, svcPage * HOME_SVC_PAGE_SIZE);

    svcCard.innerHTML = `
      <div class="home-svc-head-row">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <h2 class="home-card-title">常用服务</h2>
          <span class="badge badge-indigo mono">${allPinned.length}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          <button type="button" class="btn btn-tonal btn-sm" data-home-nav="homepage">管理服务</button>
        </div>
      </div>

      <div class="home-svc-body">
      ${
        pageSvcs.length
          ? `<div class="home-svc-grid">
              ${pageSvcs
                .map((svc) => {
                  const href = safeUrl(svc.href);
                  const icon = safeUrl(svc.icon, { allowRelative: true });
                  const host = normalizeDomainHost(svc.href);
                  const gw = host ? gwByDomain.get(host) : null;
                  const isGatewayProtected = Boolean(gw && gw.authMode === 'gateway' && gw.enabled);
                  const stMeta = getHomeStatusMeta(svc.id);
                  return `
                    <a class="home-svc-tile" href="${esc(href || '#')}" target="_blank" rel="noopener noreferrer" title="${esc(svc.name)} · ${esc(svc.href)}${isGatewayProtected ? ' · 面板登录代理保护' : ''}">
                      <span class="home-svc-icon-wrap">
                        ${
                          icon
                            ? `<img src="${esc(icon)}" alt="${esc(svc.name)}" loading="lazy" />`
                            : `<span class="home-svc-fallback">${esc((svc.name || '?').slice(0, 2))}</span>`
                        }
                        <span class="hp-status-dot is-home ${stMeta.cls}" data-home-status-dot="${esc(svc.id)}" title="${esc(stMeta.title)}" aria-label="${esc(stMeta.title)}"></span>
                      </span>
                      <div class="home-svc-meta">
                        <div class="home-svc-name" style="display:flex;align-items:center;gap:4px;">
                          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(svc.name)}</span>
                          ${isGatewayProtected ? `<span style="display:inline-flex;color:var(--ok-text);flex-shrink:0;" title="受 Kuro Hub 面板登录代理保护">${HOME_SVG_SHIELD}</span>` : ''}
                        </div>
                        <div class="home-svc-host mono">${esc(svc.description || extractHostLabel(svc.href))}</div>
                      </div>
                    </a>
                  `;
                })
                .join('')}
            </div>`
          : `<div class="empty-state" style="padding:20px 12px;">
              <div class="empty-state-title">暂无首页常用服务</div>
              <div class="empty-state-desc">前往「Homepage 管理」添加或从 OpenLucky 一键导入服务入口</div>
              <button type="button" class="btn btn-primary btn-sm" style="margin-top:8px;" data-home-nav="homepage">前往管理</button>
            </div>`
      }
      </div>
      <div class="home-svc-pager">
        ${
          svcPages > 1
            ? `<button type="button" class="home-pager-btn" data-svc-page="${svcPage - 1}" ${svcPage <= 1 ? 'disabled' : ''} aria-label="上一页">‹</button>
               <div class="home-pager-dots" role="tablist" aria-label="常用服务分页">
                 ${Array.from({ length: svcPages }, (_, i) => {
                   const p = i + 1;
                   return `<button type="button" class="home-pager-dot ${p === svcPage ? 'active' : ''}" data-svc-page="${p}" aria-label="第 ${p} 页" title="第 ${p} 页"></button>`;
                 }).join('')}
               </div>
               <span class="mono muted home-pager-num">${svcPage} / ${svcPages}</span>
               <button type="button" class="home-pager-btn" data-svc-page="${svcPage + 1}" ${svcPage >= svcPages ? 'disabled' : ''} aria-label="下一页">›</button>`
            : `<span class="mono muted home-pager-num">共 ${allPinned.length} 项服务</span>`
        }
      </div>
    `;

    bindNavButtons(svcCard);

    svcCard.querySelectorAll('[data-svc-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeGroupId = btn.getAttribute('data-svc-group') || 'all';
        svcPage = 1;
        renderSvcCard();
      });
    });

    svcCard.querySelectorAll('[data-svc-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        svcPage = Number(btn.getAttribute('data-svc-page')) || 1;
        renderSvcCard();
      });
    });

    svcCard.querySelectorAll('.home-svc-tile img').forEach((img) => {
      img.addEventListener('error', () => {
        const fb = document.createElement('span');
        fb.className = 'home-svc-fallback';
        fb.textContent = (img.alt || '?').slice(0, 2);
        img.replaceWith(fb);
      });
    });
  }

  function renderPveCard() {
    if (destroyed) return;
    const pveCard = hostEl.querySelector('#homePveCard');
    if (!pveCard) return;

    const allVms = getAllVms();
    const runningCount = allVms.filter((v) => v.status === 'running').length;
    const filteredVms =
      pveFilter === 'running'
        ? allVms.filter((v) => v.status === 'running')
        : pveFilter === 'stopped'
          ? allVms.filter((v) => v.status !== 'running')
          : allVms;
    const pvePages = Math.max(1, Math.ceil(filteredVms.length / HOME_PVE_PAGE_SIZE));
    pvePage = Math.max(1, Math.min(pvePages, pvePage));
    const pageVms = filteredVms.slice((pvePage - 1) * HOME_PVE_PAGE_SIZE, pvePage * HOME_PVE_PAGE_SIZE);

    pveCard.innerHTML = `
      <div class="home-card-head">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <h2 class="home-card-title">PVE 虚拟机与容器</h2>
          <span class="badge badge-ok mono">运行中 ${runningCount} / ${allVms.length}</span>
          <div class="ios-segmented" role="tablist" aria-label="PVE 状态筛选">
            <button type="button" class="ios-seg-btn ${pveFilter === 'all' ? 'active' : ''}" data-pve-filter="all">全部 (${allVms.length})</button>
            <button type="button" class="ios-seg-btn ${pveFilter === 'running' ? 'active' : ''}" data-pve-filter="running">运行中 (${runningCount})</button>
            <button type="button" class="ios-seg-btn ${pveFilter === 'stopped' ? 'active' : ''}" data-pve-filter="stopped">已关机 (${allVms.length - runningCount})</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${
            pvePages > 1
              ? `<div class="list-page-btns">
                  <button type="button" class="list-page-btn" data-pve-page="${pvePage - 1}" ${pvePage <= 1 ? 'disabled' : ''} aria-label="上一页">‹</button>
                  <span class="mono muted" style="font-size:11.5px;padding:0 5px;">${pvePage} / ${pvePages}</span>
                  <button type="button" class="list-page-btn" data-pve-page="${pvePage + 1}" ${pvePage >= pvePages ? 'disabled' : ''} aria-label="下一页">›</button>
                </div>`
              : ''
          }
          <button type="button" class="btn btn-tonal btn-sm" data-home-nav="pve">全部控制 ›</button>
        </div>
      </div>

      ${
        pageVms.length
          ? `<div class="home-pve-grid">
              ${pageVms
                .map((vm) => {
                  const m = extractVmMetrics(vm);
                  const isLxc = String(vm.type || '').toLowerCase() === 'lxc';
                  const ip = (Array.isArray(vm.ips) && vm.ips.length ? vm.ips[0] : '') || vm.ipHint || vm.ip || '—';
                  const uptimeSec = vm.uptimeSec ?? vm.uptime ?? 0;
                  return `
                    <article class="home-vm-box" data-open-pve-vm="${esc(vm.vmid)}">
                      <div class="home-vm-head">
                        <div class="home-vm-ident">
                          <span class="vm-os-pill ${isLxc ? 'lxc' : 'qemu'} mono">${isLxc ? 'LXC' : 'VM'}</span>
                          <div style="min-width:0;">
                            <div style="font-size:13px;font-weight:650;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(vm.name || `VM ${vm.vmid}`)}</div>
                            <div class="hn-hash-group" style="margin-top:3px;">
                              <span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(vm.vmid)}</span>
                              <span class="hn-hash-label is-node is-sm">${esc(vm.node || vm._hostName || 'pve')}</span>
                            </div>
                          </div>
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                          ${vm.protected ? `<span class="vm-prot-tag">保护</span>` : ''}
                          <span class="pulse-dot ${m.running ? 'ok' : ''}" title="${m.running ? '运行中' : '已关机'}"></span>
                        </div>
                      </div>

                      <div class="vm-rings-3">
                        ${renderMiniRing(m.cpuPct, 'CPU', m.cpuSub)}
                        ${renderMiniRing(m.memPct, '内存', m.memSub, m.memPct !== null && m.memPct >= 80 ? 'var(--warn)' : 'var(--indigo)', m.memTitle)}
                        ${renderMiniRing(m.diskPct, m.diskLabel, m.diskSub, m.diskPct !== null && m.diskPct >= 85 ? 'var(--danger)' : 'var(--ok)', m.diskTitle)}
                      </div>

                      <div class="home-vm-foot">
                        <span class="mono muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ip)} · ${esc(fmtUptimeCompact(uptimeSec))}</span>
                        <button type="button" class="vm-quick-btn" data-pve-console="${esc(vm.vmid)}">${isLxc ? 'Shell' : 'VNC'}</button>
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>`
          : `<div class="empty-state" style="padding:36px 16px;">
              <div class="empty-state-title">暂无匹配的 PVE 实例</div>
              <div class="empty-state-desc">前往「虚拟机 PVE」配置主机连接或切换筛选条件</div>
            </div>`
      }
    `;

    bindNavButtons(pveCard);

    pveCard.querySelectorAll('[data-pve-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pveFilter = btn.getAttribute('data-pve-filter') || 'all';
        pvePage = 1;
        renderPveCard();
      });
    });

    pveCard.querySelectorAll('[data-pve-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pvePage = Number(btn.getAttribute('data-pve-page')) || 1;
        renderPveCard();
      });
    });

    pveCard.querySelectorAll('[data-pve-console]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const vmid = btn.getAttribute('data-pve-console');
        try {
          sessionStorage.setItem('homenet.pveIntent', JSON.stringify({ action: 'console', vmid: Number(vmid) || vmid, ts: Date.now() }));
        } catch {}
        ctx.navigate('pve', { vmid, openConsole: true });
      });
    });

    pveCard.querySelectorAll('[data-open-pve-vm]').forEach((card) => {
      card.addEventListener('click', () => {
        const vmid = card.getAttribute('data-open-pve-vm');
        try {
          sessionStorage.setItem('homenet.pveIntent', JSON.stringify({ action: 'detail', vmid: Number(vmid) || vmid, ts: Date.now() }));
        } catch {}
        ctx.navigate('pve', { vmid });
      });
    });
  }

  function render() {
    if (destroyed) return;
    ensureShell();
    renderLeftCol();
    renderSvcCard();
    renderPveCard();
    syncNotesCountUi();
  }

  await loadAll();

  // Live clock tick (15s)
  const clockTimer = setInterval(() => {
    if (destroyed) return;
    const clk = formatClock();
    const cEl = document.getElementById('homeLiveClock');
    const dEl = document.getElementById('homeLiveDate');
    if (cEl) cEl.textContent = clk.time;
    if (dEl) dEl.textContent = clk.date;
  }, 15000);

  // Foreground 8s / background 30s PVE telemetry polling (never touches #homeNotesCard / rich editor)
  const poller = createPollingLoop({
    foregroundMs: 8000,
    backgroundMs: 30000,
    request: async () => {
      const next = await apiGet('/api/pve/overview');
      if (destroyed || !next) return;
      pveData = next;
      if (next.summary) ctx.store.set({ pveSummary: next.summary });
      ensureShell();
      renderLeftCol();
      renderPveCard();
    },
    onError: () => {
      // silent background refresh error
    },
  });
  poller.start({ immediate: false });

  // Zero-click hover paste: when hovering over the revealed notes card without focusing another input,
  // pressing Ctrl+V directly pastes text and/or clipboard screenshots into the rich quick note editor.
  const onDocHoverPaste = (e) => {
    if (destroyed) return;
    const card = hostEl.querySelector('#homeNotesCard');
    if (!card) return;
    const richHost = hostEl.querySelector('#homeNoteRichHost');
    if (richHost && richHost.contains(e.target)) return;
    if (!card.matches(':hover') && !card.contains(e.target)) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) {
      return;
    }
    const cd = e.clipboardData;
    if (!cd) return;
    const seen = new Set();
    const imgFiles = [];
    const pushImg = (file) => {
      if (!file || !file.size || (file.type && !file.type.startsWith('image/'))) return;
      const key = `${file.name || ''}:${file.size}:${file.type || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      imgFiles.push(file);
    };
    for (const it of Array.from(cd.items || [])) {
      if (it.kind === 'file' && it.type && it.type.startsWith('image/')) pushImg(it.getAsFile());
    }
    for (const f of Array.from(cd.files || [])) {
      if (f && f.type && f.type.startsWith('image/')) pushImg(f);
    }
    const plainText = String(cd.getData?.('text/plain') || '');
    if (!imgFiles.length && !plainText) return;
    e.preventDefault();
    if (plainText && quickEditor) {
      const cur = typeof quickEditor.getMarkdown === 'function' ? String(quickEditor.getMarkdown() || '') : quickBody;
      const nextMd = cur ? `${cur}${cur.endsWith('\n') ? '' : '\n'}${plainText}` : plainText;
      quickEditor.setMarkdown?.(nextMd);
      quickBody = nextMd;
      quickEditor.focus?.();
      syncQuickDraftClass();
    }
    if (imgFiles.length) {
      uploadAndInsertQuickFiles(imgFiles);
    }
  };
  document.addEventListener('paste', onDocHoverPaste);

  return () => {
    destroyed = true;
    document.removeEventListener('paste', onDocHoverPaste);
    clearInterval(clockTimer);
    poller.stop();
    if (quickEditor) {
      try {
        quickEditor.destroy?.();
      } catch {
        // ignore teardown errors
      }
      quickEditor = null;
    }
  };
}
