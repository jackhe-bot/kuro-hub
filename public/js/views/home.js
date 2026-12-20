/**
 * HomeNet Hub — 首页 (Approved Scheme B v2 Zero-Stretch iPadOS Bento)
 * Left Column (328px): 3 independent natural-height cards (Mascot Clock + Health KPI/Sparkline + Alerts/Activity)
 * Right Column: Compact Services Card (iOS segmented group filter) + Larger 6-card 3x2 PVE Live Grid
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import { esc, safeUrl, fmtBytes, fmtRelative, toast } from '../components.js';
import { auditPresentation } from '../audit-format.js';
import { createPollingLoop } from '../pve-refresh-loop.mjs';
import { normalizeDomainHost } from '../hub-linkage.js';
import { uploadPersonalImage } from '../personal-utils.js';
import { createKuroRichEditor } from '../kuro-rich-editor.js';
import {
  ensureHomeBentoStyles,
  HOME_BENTO_SLOTS,
  SIZE_META,
  renderTemplateCardHtml,
  renderCardEditOverlayHtml,
  openHomeLayoutEditor,
  openPluginCardPicker,
} from '../components/home-bento-widgets.js';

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

function positiveNum(v) {
  const n = finiteNum(v);
  return n !== null && n > 0 ? n : null;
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
  let memLabel = '内存';
  let memIsHostOnly = false;
  let memSub = '未上报';
  let memTitle = '';
  const maxMem = positiveNum(m?.allocatedBytes) ?? positiveNum(vm.maxmem) ?? finiteNum(m?.allocatedBytes) ?? finiteNum(vm.maxmem);
  const allocMem = positiveNum(m?.currentBytes) ?? maxMem;
  const rawMem = finiteNum(vm.mem);
  const hostMem = positiveNum(m?.hostBytes) ?? positiveNum(rawMem) ?? finiteNum(m?.hostBytes) ?? rawMem;
  if (running) {
    const usedMem = finiteNum(m?.usedBytes);
    const totalMem = finiteNum(m?.totalBytes);
    const directMemPct = finiteNum(vm.memUsagePct) ?? finiteNum(vm.memPct);
    const denom = allocMem !== null && allocMem > 0 ? allocMem : maxMem;
    if (m && m.status === 'reported' && usedMem !== null) {
      const cap = denom !== null && denom > 0 ? denom : totalMem;
      memPct = cap !== null && cap > 0 ? Math.min(100, Math.max(0, (usedMem / cap) * 100)) : finiteNum(m.usedPct);
      memSub = cap !== null && cap > 0 ? `${fmtShortGiB(usedMem)}/${fmtShortGiB(cap)}` : fmtShortGiB(usedMem);
      memTitle = `系统已用 ${fmtBytes(usedMem)}${m.availableBytes != null ? ` · 可用 ${fmtBytes(m.availableBytes)}` : ''}${cap ? ` · 当前分配 ${fmtBytes(cap)}` : ''}`;
    } else if (hostMem !== null && hostMem > 0 && denom !== null && denom > 0) {
      memPct = Math.min(100, Math.max(0, (hostMem / denom) * 100));
      memLabel = m?.status === 'unavailable' ? '宿主内存' : '内存';
      memIsHostOnly = m?.status === 'unavailable';
      memSub = `${fmtShortGiB(hostMem)}/${fmtShortGiB(denom)}`;
      memTitle = `宿主机视角占用 ${fmtBytes(hostMem)} / 分配 ${fmtBytes(denom)}（含客户机缓存与虚拟机开销；客户机内部内存未上报）`;
    } else if (directMemPct !== null && directMemPct > 0 && denom !== null && denom > 0) {
      memPct = Math.min(100, Math.max(0, directMemPct));
      memLabel = m?.status === 'unavailable' ? '宿主内存' : '内存';
      memIsHostOnly = m?.status === 'unavailable';
      memSub = `${fmtShortGiB((memPct / 100) * denom)}/${fmtShortGiB(denom)}`;
      memTitle = `宿主机视角占比 ${memPct.toFixed(1)}% / 分配 ${fmtBytes(denom)}`;
    } else if (hostMem !== null && hostMem > 0) {
      memPct = null;
      memLabel = m?.status === 'unavailable' ? '宿主内存' : '内存';
      memIsHostOnly = m?.status === 'unavailable';
      memSub = fmtShortGiB(hostMem);
      memTitle = `宿主机视角占用 ${fmtBytes(hostMem)}（客户机内部内存及分配上限未上报）`;
    } else if (denom !== null && denom > 0) {
      memPct = null;
      memSub = `分配 ${fmtShortGiB(denom)}`;
      memTitle = `客户机未上报内存用量；虚拟机分配容量 ${fmtBytes(denom)}`;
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
  const allocatedDisk = positiveNum(d?.allocatedBytes) ?? positiveNum(vm.maxdisk) ?? finiteNum(d?.allocatedBytes) ?? finiteNum(vm.maxdisk);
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
  } else if (rawDisk !== null && rawDisk > 0 && allocatedDisk !== null && allocatedDisk > 0) {
    diskPct = Math.min(100, Math.max(0, (rawDisk / allocatedDisk) * 100));
    diskLabel = '磁盘';
    diskSub = `${fmtShortGiB(rawDisk)}/${fmtShortGiB(allocatedDisk)}`;
    diskTitle = `PVE 上报磁盘已用 ${fmtBytes(rawDisk)} / 分配 ${fmtBytes(allocatedDisk)}`;
  } else if (allocatedDisk !== null && allocatedDisk > 0) {
    diskSub = running ? `分配 ${fmtShortGiB(allocatedDisk)}` : `盘 ${fmtShortGiB(allocatedDisk)}`;
    diskTitle = `虚拟磁盘分配容量 ${fmtBytes(allocatedDisk)}（实际系统盘用量未上报；开启 QEMU Guest Agent 或宿主机统计通道后自动展示）`;
  }

  return { running, cpuPct, cpuSub, memPct, memLabel, memIsHostOnly, memSub, memTitle, diskPct, diskLabel, diskSub, diskTitle };
}

function extractHostLabel(href) {
  try {
    return new URL(href).host;
  } catch {
    return href || '';
  }
}

export async function renderView(hostEl, ctx) {
  ensureHomeBentoStyles();

  let destroyed = false;
  let notesCarouselTimer = null;
  let persistTimer = null;
  let clockTimer = null;
  let poller = null;
  let initialDataLoaded = false;

  const isStale = () => destroyed || Boolean(ctx?.signal?.aborted) || Boolean(ctx?.isStale?.());

  function clearTimers() {
    if (notesCarouselTimer) {
      clearInterval(notesCarouselTimer);
      notesCarouselTimer = null;
    }
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (poller) {
      try {
        poller.stop?.();
      } catch {
        // ignore poller stop errors
      }
      poller = null;
    }
  }

  ctx?.signal?.addEventListener(
    'abort',
    () => {
      destroyed = true;
      clearTimers();
    },
    { once: true }
  );

  if (isStale()) return () => {};

  let overview = ctx.store.get().overview || null;
  let portal = null;
  let pveData = null;
  let gwByDomain = new Map();
  let serviceStatuses = {};
  let statusLoaded = false;
  let notesTotal = 0;

  // Plugin bootstrap & 4-slot Home Bento state (resolved synchronously from cache; refreshed non-blocking below)
  let pluginsBootstrap = ctx.getPluginsBootstrap?.() || ctx.store.get().pluginsBootstrap || null;

  let homeLayout = normalizeLocalHomeLayout(pluginsBootstrap?.homeLayout || {});
  let homeEditMode = false;
  let layoutSaving = false;
  let draggedWidgetId = '';
  let armedDragWid = '';
  let isCanvasInteracting = false;
  let activeResizeCancel = null;
  let persistSeq = 0;
  let layoutRev = 0;
  let pendingPveRefreshAfterEdit = false;
  let editDelegatedBound = false;
  const editAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const flipTimers = new WeakMap();
  const dynamicWidgetData = new Map();
  const dynamicWidgetErrors = new Map();
  const nativeWidgetCleanups = new Map(); // widgetId -> cleanupFn

  const VALID_SLOTS = new Set(HOME_BENTO_SLOTS.map((s) => s.id));
  const BUILTIN_NATIVE_WIDGET_IDS = new Set([
    'core-mascot-clock',
    'core-health-kpi',
    'core-alerts-activity',
    'portal-quick-links',
    'quick-notes',
    'pve-live-grid',
  ]);
  const CORE_DUPLICATE_MANIFEST_WIDGET_IDS = new Set([
    'portal-quick-links',
    'quick-notes',
    'pve-live-grid',
  ]);

  function normalizeLocalHomeLayout(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawSlots = src.slots && typeof src.slots === 'object' ? src.slots : {};
    return {
      slots: {
        'hero-kpi': Array.isArray(rawSlots['hero-kpi']) ? [...rawSlots['hero-kpi']] : [],
        'main-left': Array.isArray(rawSlots['main-left']) ? [...rawSlots['main-left']] : [],
        'main-right': Array.isArray(rawSlots['main-right']) ? [...rawSlots['main-right']] : [],
        'full-bottom': Array.isArray(rawSlots['full-bottom']) ? [...rawSlots['full-bottom']] : [],
      },
      hiddenWidgets: Array.isArray(src.hiddenWidgets) ? [...src.hiddenWidgets] : [],
      widgetSizes: src.widgetSizes && typeof src.widgetSizes === 'object' ? { ...src.widgetSizes } : {},
      widgetProps: src.widgetProps && typeof src.widgetProps === 'object' ? { ...src.widgetProps } : {},
    };
  }

  const DEFAULT_NOTES_COVER_IMAGES = [
    '/assets/bg-xiaohei-notes.jpg',
    '/assets/bg-xiaohei-notes-2.jpg',
    '/assets/bg-xiaohei-notes-3.jpg',
    '/assets/bg-xiaohei-notes-4.jpg',
    '/assets/bg-xiaohei-notes-5.jpg',
  ];

  function parseNotesCoverImages(raw) {
    const arr = Array.isArray(raw)
      ? raw
      : typeof raw === 'string'
        ? raw.split(/\r?\n/)
        : [];
    const cleaned = arr
      .map((s) => String(s || '').trim())
      .filter((s) => /^(\/|https?:\/\/)/i.test(s) && !/[\x00-\x1f"'<>]/.test(s))
      .slice(0, 16);
    return cleaned.length > 0 ? cleaned : [...DEFAULT_NOTES_COVER_IMAGES];
  }

  function resolveQuickNotesCoverConfig() {
    const bootWidgets = Array.isArray(pluginsBootstrap?.homeWidgets) ? pluginsBootstrap.homeWidgets : [];
    const widget = bootWidgets.find((w) => w && w.id === 'quick-notes') || null;
    const pCfg = widget?.pluginConfig && typeof widget.pluginConfig === 'object' ? widget.pluginConfig : {};
    const uProps = widget?.userProps && typeof widget.userProps === 'object' ? widget.userProps : {};
    const images = parseNotesCoverImages(pCfg.coverImages ?? uProps.coverImages);
    const enabledRaw = pCfg.coverCarouselEnabled ?? uProps.coverCarouselEnabled;
    const enabled = enabledRaw === undefined ? true : Boolean(enabledRaw);
    const intervalSecRaw = Number(pCfg.coverIntervalSec ?? uProps.coverIntervalSec ?? 6);
    const intervalSec = Number.isFinite(intervalSecRaw)
      ? Math.max(3, Math.min(60, Math.round(intervalSecRaw)))
      : 6;
    return { images, enabled, intervalSec };
  }

  let notesCarouselIndex = 0;

  function renderNotesCoverSlides(coverConfig) {
    if (isStale()) return;
    const slidesHost = hostEl.querySelector('#homeNotesCoverSlides');
    const dotsHost = hostEl.querySelector('#homeNotesCoverDots');
    if (!slidesHost || !dotsHost) return;
    const imgs = coverConfig.images;
    if (notesCarouselIndex >= imgs.length) notesCarouselIndex = 0;

    slidesHost.innerHTML = imgs
      .map(
        (src, idx) => `
          <img
            src="${esc(src)}"
            alt="快速随手记 · 罗小黑插图 ${idx + 1}"
            class="home-notes-cover-img${idx === notesCarouselIndex ? ' is-active' : ''}"
            data-slide-idx="${idx}"
            loading="${idx === 0 ? 'eager' : 'lazy'}"
          />
        `
      )
      .join('');

    if (imgs.length > 1) {
      dotsHost.hidden = false;
      dotsHost.innerHTML = imgs
        .map(
          (_src, idx) =>
            `<button type="button" class="home-notes-cover-dot${idx === notesCarouselIndex ? ' is-active' : ''}" data-slide-dot="${idx}" aria-label="切换到第 ${idx + 1} 张罗小黑插图"></button>`
        )
        .join('');
      dotsHost.querySelectorAll('[data-slide-dot]').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const idx = Number(btn.getAttribute('data-slide-dot'));
          if (Number.isInteger(idx) && idx >= 0 && idx < imgs.length) {
            setNotesCoverSlide(idx);
          }
          btn.blur?.();
        });
      });
    } else {
      dotsHost.hidden = true;
      dotsHost.innerHTML = '';
    }
  }

  function setNotesCoverSlide(nextIdx) {
    if (isStale()) return;
    const slides = hostEl.querySelectorAll('#homeNotesCoverSlides .home-notes-cover-img');
    const dots = hostEl.querySelectorAll('#homeNotesCoverDots .home-notes-cover-dot');
    if (!slides.length) return;
    const safeIdx = ((nextIdx % slides.length) + slides.length) % slides.length;
    notesCarouselIndex = safeIdx;
    slides.forEach((img, idx) => img.classList.toggle('is-active', idx === safeIdx));
    dots.forEach((dot, idx) => dot.classList.toggle('is-active', idx === safeIdx));
  }

  function setupNotesCoverCarousel() {
    if (notesCarouselTimer) {
      clearInterval(notesCarouselTimer);
      notesCarouselTimer = null;
    }
    if (isStale()) return;
    const cfg = resolveQuickNotesCoverConfig();
    renderNotesCoverSlides(cfg);
    if (!cfg.enabled || cfg.images.length <= 1) return;

    notesCarouselTimer = setInterval(() => {
      if (isStale() || document.hidden) return;
      const card = hostEl.querySelector('#homeNotesCard');
      if (
        !card ||
        card.matches(':hover') ||
        card.matches(':focus-within') ||
        card.classList.contains('is-draft-active') ||
        card.classList.contains('is-dragover')
      ) {
        return;
      }
      setNotesCoverSlide(notesCarouselIndex + 1);
    }, cfg.intervalSec * 1000);
  }

  function isPluginEnabled(pluginId) {
    if (!pluginsBootstrap || !Array.isArray(pluginsBootstrap.enabledPluginIds)) return true;
    return pluginsBootstrap.enabledPluginIds.includes(pluginId);
  }

  function isWidgetHidden(widgetId) {
    return homeLayout.hiddenWidgets.includes(widgetId);
  }

  function getWidgetSize(widgetId, fallback = 'md') {
    const sz = homeLayout.widgetSizes?.[widgetId];
    return ['sm', 'md', 'lg', 'full'].includes(sz) ? sz : fallback;
  }

  function getWidgetRowSpan(widgetId) {
    const rs = Number(homeLayout.widgetProps?.[widgetId]?.rowSpan || 1);
    return rs >= 2 ? 2 : 1;
  }

  function getCatalogWidgets() {
    const list = [
      {
        id: 'core-mascot-clock',
        title: '时钟与全网状态',
        pluginId: 'core',
        pluginName: '核心基础卡片',
        isCore: true,
        slot: 'main-left',
        size: 'md',
        allowedSizes: ['sm', 'md', 'lg'],
        renderMode: 'native-core',
        template: 'native-widget',
      },
      {
        id: 'core-health-kpi',
        title: '网络与安全健康',
        pluginId: 'core',
        pluginName: '核心基础卡片',
        isCore: true,
        slot: 'main-left',
        size: 'md',
        allowedSizes: ['sm', 'md', 'lg'],
        renderMode: 'native-core',
        template: 'native-widget',
      },
      {
        id: 'core-alerts-activity',
        title: '待处理与动态',
        pluginId: 'core',
        pluginName: '核心基础卡片',
        isCore: true,
        slot: 'main-left',
        size: 'md',
        allowedSizes: ['sm', 'md', 'lg'],
        renderMode: 'native-core',
        template: 'native-widget',
      },
    ];
    if (isPluginEnabled('portal')) {
      list.push({
        id: 'portal-quick-links',
        title: '常用服务入口',
        pluginId: 'portal',
        pluginName: '门户导航 Portal',
        slot: 'main-right',
        size: 'lg',
        allowedSizes: ['md', 'lg', 'full'],
        renderMode: 'native-core',
        template: 'quick-links',
      });
    }
    if (isPluginEnabled('personal-notes')) {
      list.push({
        id: 'quick-notes',
        title: '快速随手记',
        pluginId: 'personal-notes',
        pluginName: '随手记',
        slot: 'main-right',
        size: 'md',
        allowedSizes: ['sm', 'md', 'lg'],
        renderMode: 'native-core',
        template: 'native-widget',
      });
    }
    if (isPluginEnabled('pve')) {
      list.push({
        id: 'pve-live-grid',
        title: 'PVE 虚拟机与容器',
        pluginId: 'pve',
        pluginName: '虚拟机 PVE',
        slot: 'full-bottom',
        size: 'full',
        allowedSizes: ['lg', 'full'],
        renderMode: 'native-core',
        template: 'native-widget',
      });
    }

    const seen = new Set(list.map((w) => w.id));
    const bootWidgets = Array.isArray(pluginsBootstrap?.homeWidgets) ? pluginsBootstrap.homeWidgets : [];
    for (const w of bootWidgets) {
      if (!w || !w.id || seen.has(w.id)) continue;
      if (w.pluginId && !isPluginEnabled(w.pluginId)) continue;
      seen.add(w.id);
      list.push({
        ...w,
        pluginName: w.pluginName || w.pluginId || '扩展插件',
        size: getWidgetSize(w.id, w.size || 'md'),
      });
    }
    return list;
  }

  function getDynamicSlotWidgets() {
    const bootWidgets = Array.isArray(pluginsBootstrap?.homeWidgets) ? pluginsBootstrap.homeWidgets : [];
    const explicitlyPlaced = new Set(
      Object.values(homeLayout.slots || {}).flatMap((arr) => (Array.isArray(arr) ? arr : []))
    );
    return bootWidgets.filter((w) => {
      if (!w || !w.id) return false;
      if (CORE_DUPLICATE_MANIFEST_WIDGET_IDS.has(w.id)) return false;
      if (w.pluginId && !isPluginEnabled(w.pluginId)) return false;
      if (isWidgetHidden(w.id)) return false;

      // Custom native-widget with explicit JS entry (zero-core-edit guarantee!)
      const customEntry = String(w.entry || w.render?.entry || w.module || '').trim();
      if (w.renderMode === 'native-widget' && customEntry) {
        return true;
      }

      // Declarative template-card widgets: render if dataSource / defaultProps exist or explicitly placed in layout
      if (w.renderMode === 'template-card') {
        const hasDataSource = Boolean(w.dataSource && Object.keys(w.dataSource).length > 0);
        const hasDefaultProps = Boolean(w.defaultProps && Object.keys(w.defaultProps).length > 0);
        return hasDataSource || hasDefaultProps || explicitlyPlaced.has(w.id);
      }

      return false;
    });
  }

  function resolveWidgetSlot(widget) {
    for (const slotMeta of HOME_BENTO_SLOTS) {
      const ids = homeLayout.slots?.[slotMeta.id] || [];
      if (ids.includes(widget.id)) return slotMeta.id;
    }
    return VALID_SLOTS.has(widget.slot) ? widget.slot : 'main-right';
  }

  function sortBySlotOrder(widgets, slotId) {
    const orderIds = Array.isArray(homeLayout.slots?.[slotId]) ? homeLayout.slots[slotId] : [];
    const rank = new Map(orderIds.map((id, idx) => [id, idx]));
    return [...widgets].sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : 10000 + Number(a.order || 100);
      const rb = rank.has(b.id) ? rank.get(b.id) : 10000 + Number(b.order || 100);
      return ra - rb;
    });
  }

  function injectWidgetStyles(styles) {
    if (!Array.isArray(styles) || typeof document === 'undefined') return;
    for (const rawHref of styles) {
      const href = safeUrl(String(rawHref || '').trim(), { allowRelative: true });
      if (!href) continue;
      const exists = Array.from(document.querySelectorAll('link[rel="stylesheet"][data-plugin-style]')).some(
        (lnk) => lnk.getAttribute('data-plugin-style') === href || lnk.getAttribute('href') === href
      );
      if (exists) continue;
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.setAttribute('data-plugin-style', href);
      document.head.appendChild(link);
    }
  }

  async function persistHomeLayout(nextLayout, { silent = false } = {}) {
    const seq = ++persistSeq;
    const reqRev = layoutRev;
    layoutSaving = true;
    try {
      const res = await apiPut('/api/home-layout', { layout: nextLayout });
      if (isStale() || seq !== persistSeq) return;
      // Only adopt server response if no newer local edits occurred while request was in flight
      if (reqRev === layoutRev && !persistTimer) {
        homeLayout = normalizeLocalHomeLayout(res?.layout || nextLayout);
        if (pluginsBootstrap) {
          pluginsBootstrap = { ...pluginsBootstrap, homeLayout };
        }
      }
      if (!silent) toast('首页布局已保存', 'ok');
    } catch (err) {
      if (seq === persistSeq) {
        toast(err?.message || '保存首页布局失败', 'danger');
      }
      throw err;
    } finally {
      if (seq === persistSeq) {
        layoutSaving = false;
      }
    }
  }

  function schedulePersistHomeLayout() {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (isStale()) return;
      persistHomeLayout(homeLayout, { silent: true }).catch(() => {});
    }, 320);
  }

  function flushPersistHomeLayout() {
    if (!persistTimer) return;
    clearTimeout(persistTimer);
    persistTimer = null;
    persistHomeLayout(homeLayout, { silent: true }).catch(() => {});
  }

  // Smooth FLIP layout transition for every visible card (Android-launcher style glide)
  function captureCardRects() {
    const map = new Map();
    hostEl.querySelectorAll('[data-canvas-wid]').forEach((el) => {
      if (el.offsetParent === null) return;
      const wid = el.getAttribute('data-canvas-wid');
      if (wid) map.set(wid, el.getBoundingClientRect());
    });
    return map;
  }

  function playFlipTransition(prevRects) {
    if (isStale() || !prevRects || prevRects.size === 0) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      return;
    }
    const animated = [];
    hostEl.querySelectorAll('[data-canvas-wid]').forEach((el) => {
      if (el.offsetParent === null) return;
      const wid = el.getAttribute('data-canvas-wid');
      const prev = wid ? prevRects.get(wid) : null;
      if (!prev) return;
      const next = el.getBoundingClientRect();
      if (!next.width || !next.height) return;
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      const sx = prev.width / next.width;
      const sy = prev.height / next.height;
      const changed = Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(sx - 1) > 0.015 || Math.abs(sy - 1) > 0.015;
      if (!changed) return;
      const prevTimer = flipTimers.get(el);
      if (prevTimer) {
        clearTimeout(prevTimer);
        flipTimers.delete(el);
      }
      el.classList.remove('is-flip-animating');
      el.style.transformOrigin = 'top left';
      el.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      animated.push(el);
    });
    if (!animated.length) return;
    // Force single layout flush before enabling transition
    void (hostEl.firstElementChild?.offsetHeight ?? document.body.offsetHeight);
    requestAnimationFrame(() => {
      if (isStale()) return;
      for (const el of animated) {
        el.classList.add('is-flip-animating');
        el.style.transform = '';
        const cleanupEl = () => {
          const t = flipTimers.get(el);
          if (t) {
            clearTimeout(t);
            flipTimers.delete(el);
          }
          el.classList.remove('is-flip-animating');
          el.style.transformOrigin = '';
        };
        const tid = setTimeout(cleanupEl, 300);
        flipTimers.set(el, tid);
        el.addEventListener(
          'transitionend',
          (ev) => {
            if (ev.target === el && ev.propertyName === 'transform') cleanupEl();
          },
          { once: true }
        );
      }
    });
  }

  function withFlipTransition(mutateFn) {
    const before = captureCardRects();
    mutateFn();
    playFlipTransition(before);
  }

  function getWidgetMetaById(wid) {
    return getCatalogWidgets().find((w) => w.id === wid) || null;
  }

  function applyCardSizeAndOrderInPlace() {
    const catalog = getCatalogWidgets();
    const metaById = new Map(catalog.map((w) => [w.id, w]));

    // 1. Apply discrete size & rowSpan classes to ALL visible canvas cards (core + plugin)
    hostEl.querySelectorAll('[data-canvas-wid]').forEach((cardEl) => {
      const wid = cardEl.getAttribute('data-canvas-wid');
      if (!wid) return;
      const meta = metaById.get(wid);
      const allowed = Array.isArray(meta?.allowedSizes) && meta.allowedSizes.length ? meta.allowedSizes : ['sm', 'md', 'lg', 'full'];
      const fallback = meta?.size || 'md';
      let sz = getWidgetSize(wid, fallback);
      if (!allowed.includes(sz)) sz = allowed.includes(fallback) ? fallback : allowed[0];
      const rowSpan = getWidgetRowSpan(wid);

      cardEl.classList.remove('size-sm', 'size-md', 'size-lg', 'size-full');
      cardEl.classList.add(`size-${sz}`);
      cardEl.classList.toggle('row-span-2', rowSpan >= 2);
      cardEl.setAttribute('data-allowed-sizes', allowed.join(','));

      const innerHbw = cardEl.querySelector(':scope > .hbw-card');
      if (innerHbw) {
        innerHbw.classList.remove('size-sm', 'size-md', 'size-lg', 'size-full');
        innerHbw.classList.add(`size-${sz}`);
      }

      // Sync overlay active chips in-place without rebuilding card DOM
      cardEl.querySelectorAll('[data-home-quick-size]').forEach((btn) => {
        if (btn.getAttribute('data-home-size-wid') === wid) {
          btn.classList.toggle('active', btn.getAttribute('data-home-quick-size') === sz);
        }
      });
      cardEl.querySelectorAll('[data-home-rowspan-toggle]').forEach((btn) => {
        if (btn.getAttribute('data-home-rowspan-toggle') === wid) {
          btn.classList.toggle('active', rowSpan >= 2);
          btn.textContent = `${rowSpan}x`;
        }
      });
    });

    // 2. Apply order inside #homeColLeft (core left cards)
    const leftOrder = Array.isArray(homeLayout.slots?.['main-left']) ? homeLayout.slots['main-left'] : [];
    const colLeft = hostEl.querySelector('#homeColLeft');
    if (colLeft && leftOrder.length) {
      const rank = new Map(leftOrder.map((id, i) => [id, i]));
      Array.from(colLeft.children).forEach((el, idx) => {
        const wid = el.getAttribute('data-canvas-wid');
        el.style.order = String(wid && rank.has(wid) ? rank.get(wid) : 100 + idx);
      });
    }

    // 3. Apply order inside #homeTopRow (portal-quick-links & quick-notes)
    const rightOrder = Array.isArray(homeLayout.slots?.['main-right']) ? homeLayout.slots['main-right'] : [];
    const topRow = hostEl.querySelector('#homeTopRow');
    if (topRow) {
      const rank = new Map(rightOrder.map((id, i) => [id, i]));
      const svcEl = topRow.querySelector('#homeSvcCard');
      const notesEl = topRow.querySelector('#homeNotesCard');
      const svcVis = svcEl && svcEl.style.display !== 'none';
      const notesVis = notesEl && notesEl.style.display !== 'none';
      if (svcEl) svcEl.style.order = String(rank.has('portal-quick-links') ? rank.get('portal-quick-links') : 0);
      if (notesEl) {
        notesEl.style.order = String(rank.has('quick-notes') ? rank.get('quick-notes') : 1);
        notesEl.classList.toggle('is-solo', !svcVis && Boolean(notesVis));
      }
      topRow.classList.toggle('is-hidden', !svcVis && !notesVis);
      topRow.classList.toggle('is-single-col', Boolean(svcVis) !== Boolean(notesVis));
    }
  }

  async function resetHomeLayoutAll() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    const seq = ++persistSeq;
    layoutRev += 1;
    layoutSaving = true;
    try {
      const res = await apiDelete('/api/home-layout');
      if (isStale() || seq !== persistSeq) return;
      homeLayout = normalizeLocalHomeLayout(res?.layout || {});
      if (pluginsBootstrap) {
        pluginsBootstrap = { ...pluginsBootstrap, homeLayout };
      }
      toast('已恢复默认首页布局', 'ok');
      withFlipTransition(() => render());
    } catch (err) {
      toast(err?.message || '恢复默认布局失败', 'danger');
      throw err;
    } finally {
      if (seq === persistSeq) layoutSaving = false;
    }
  }

  function syncDraftLayoutSlotsWithAllWidgets() {
    const allWidgets = getCatalogWidgets();
    const placed = new Set();
    const nextSlots = {
      'hero-kpi': [],
      'main-left': [],
      'main-right': [],
      'full-bottom': [],
    };
    for (const s of HOME_BENTO_SLOTS) {
      for (const wid of homeLayout.slots[s.id] || []) {
        if (allWidgets.some((w) => w.id === wid) && !placed.has(wid)) {
          nextSlots[s.id].push(wid);
          placed.add(wid);
        }
      }
    }
    for (const w of allWidgets) {
      if (!placed.has(w.id)) {
        const targetSlot = VALID_SLOTS.has(w.slot) ? w.slot : 'main-right';
        nextSlots[targetSlot].push(w.id);
        placed.add(w.id);
      }
    }
    homeLayout.slots = nextSlots;
  }

  function moveWidgetToSlot(wid, targetSlot, refWidgetId = '', position = 'before') {
    if (!wid || !VALID_SLOTS.has(targetSlot)) return;
    layoutRev += 1;
    syncDraftLayoutSlotsWithAllWidgets();
    for (const s of HOME_BENTO_SLOTS) {
      homeLayout.slots[s.id] = homeLayout.slots[s.id].filter((id) => id !== wid);
    }
    const targetArr = homeLayout.slots[targetSlot];
    if (refWidgetId && refWidgetId !== wid) {
      const idx = targetArr.indexOf(refWidgetId);
      if (idx >= 0) {
        targetArr.splice(position === 'after' ? idx + 1 : idx, 0, wid);
      } else {
        targetArr.push(wid);
      }
    } else {
      targetArr.push(wid);
    }

    const isCore = BUILTIN_NATIVE_WIDGET_IDS.has(wid);
    withFlipTransition(() => {
      if (isCore) {
        applyCardSizeAndOrderInPlace();
      } else {
        // Move dynamic card DOM node directly in-place (zero unmount/remount flicker!)
        const cardEl = hostEl.querySelector(`[data-canvas-wid="${CSS.escape(wid)}"]`);
        const slotEl = hostEl.querySelector(`[data-home-slot="${CSS.escape(targetSlot)}"]`);
        if (cardEl && slotEl) {
          const refEl = refWidgetId ? slotEl.querySelector(`[data-canvas-wid="${CSS.escape(refWidgetId)}"]`) : null;
          if (refEl && refEl !== cardEl) {
            if (position === 'after') refEl.after(cardEl);
            else slotEl.insertBefore(cardEl, refEl);
          } else {
            slotEl.appendChild(cardEl);
          }
          applyCardSizeAndOrderInPlace();
        } else {
          renderDynamicSlots();
          applyCardSizeAndOrderInPlace();
        }
      }
    });
    schedulePersistHomeLayout();
  }

  function updateWidgetSizeAndSpan(wid, { size, rowSpan } = {}) {
    if (!wid) return;
    const meta = getWidgetMetaById(wid);
    const allowed = Array.isArray(meta?.allowedSizes) && meta.allowedSizes.length ? meta.allowedSizes : ['sm', 'md', 'lg', 'full'];
    const curSize = getWidgetSize(wid, meta?.size || 'md');
    const curRow = getWidgetRowSpan(wid);
    let nextSize = curSize;
    let nextRow = curRow;

    if (size && allowed.includes(size)) {
      nextSize = size;
    }
    if (rowSpan !== undefined) {
      nextRow = Number(rowSpan) >= 2 ? 2 : 1;
    }
    if (nextSize === curSize && nextRow === curRow) return;

    layoutRev += 1;
    homeLayout.widgetSizes[wid] = nextSize;
    homeLayout.widgetProps[wid] = {
      ...(homeLayout.widgetProps[wid] || {}),
      colSpan: SIZE_META[nextSize]?.colSpan || 4,
      rowSpan: nextRow,
    };

    withFlipTransition(() => {
      applyCardSizeAndOrderInPlace();
    });
    schedulePersistHomeLayout();
  }

  function hideSingleWidget(wid) {
    if (!wid) return;
    layoutRev += 1;
    if (!homeLayout.hiddenWidgets.includes(wid)) {
      homeLayout.hiddenWidgets = [...homeLayout.hiddenWidgets, wid];
    }
    if (!BUILTIN_NATIVE_WIDGET_IDS.has(wid)) {
      const cleanupFn = nativeWidgetCleanups.get(wid);
      if (typeof cleanupFn === 'function') {
        try {
          cleanupFn();
        } catch {}
        nativeWidgetCleanups.delete(wid);
      }
    }
    withFlipTransition(() => {
      const cardEl = hostEl.querySelector(`[data-canvas-wid="${CSS.escape(wid)}"]`);
      if (cardEl) {
        if (BUILTIN_NATIVE_WIDGET_IDS.has(wid)) {
          cardEl.style.display = 'none';
        } else {
          cardEl.remove();
        }
      }
      applyCardSizeAndOrderInPlace();
    });
    schedulePersistHomeLayout();
    toast('已从首页隐藏该卡片（可在「选择展示卡片」随时恢复）', 'info');
  }

  async function fetchDynamicWidgetData(widget) {
    if (!widget || !widget.pluginId || !widget.id) return;
    try {
      const res = await apiGet(
        `/api/plugins/${encodeURIComponent(widget.pluginId)}/widget/${encodeURIComponent(widget.id)}/data`
      );
      if (isStale()) return;
      dynamicWidgetData.set(widget.id, res?.data ?? {});
      dynamicWidgetErrors.delete(widget.id);
    } catch (err) {
      if (isStale()) return;
      dynamicWidgetErrors.set(widget.id, err?.message || '数据加载失败');
    }
  }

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
    if (isStale()) return;
    const card = hostEl.querySelector('#homeNotesCard');
    if (card) card.classList.toggle('is-draft-active', isQuickDraftActive());
  }

  function syncNotesCountUi() {
    if (isStale()) return;
    const cntEl = hostEl.querySelector('#homeNotesCoverCnt');
    if (cntEl) cntEl.textContent = String(notesTotal);
  }

  function syncQuickComposerUi() {
    if (isStale()) return;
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
      if (isStale() || !res) return;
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
      if (!isStale()) {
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
      if (isStale()) return;
      try {
        const res = await uploadQuickImage(file);
        if (isStale() || !res?.url) continue;
        insertQuickImageIntoEditor(res.url, res.alt);
        okCount++;
      } catch {
        // uploadQuickImage already reported the error toast
      }
    }
    if (okCount > 0 && !isStale()) {
      toast(`已插入 ${okCount} 张图片`, 'ok');
    }
  }

  async function submitQuickNote() {
    if (isStale() || quickSaving || quickUploadingCount > 0) return;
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
      if (!isStale()) {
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
    if (isStale()) return;
    hostEl.querySelectorAll('[data-home-status-dot]').forEach((dot) => {
      const svcId = dot.getAttribute('data-home-status-dot') || '';
      const meta = getHomeStatusMeta(svcId);
      dot.className = `hp-status-dot is-home ${meta.cls}`;
      dot.title = meta.title;
      dot.setAttribute('aria-label', meta.title);
    });
  }

  async function loadHomePortalStatuses() {
    if (isStale() || !isPluginEnabled('portal')) return;
    try {
      const res = await apiGet('/api/portal/status');
      if (isStale()) return;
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
    if (isStale()) return;
    const portalOn = isPluginEnabled('portal');
    const pveOn = isPluginEnabled('pve');
    const notesOn = isPluginEnabled('personal-notes');
    const gwOn = isPluginEnabled('gateway') || portalOn;

    const [ovRes, portalRes, pveRes, gwRes, notesRes] = await Promise.allSettled([
      ctx.refreshOverview(),
      portalOn ? apiGet('/api/portal') : Promise.resolve(null),
      pveOn ? apiGet('/api/pve/overview') : Promise.resolve(null),
      gwOn ? apiGet('/api/gateway/routes') : Promise.resolve(null),
      notesOn ? apiGet('/api/personal/notes?status=active&limit=1') : Promise.resolve(null),
    ]);
    if (isStale()) return;
    if (ovRes.status === 'fulfilled' && ovRes.value) overview = ovRes.value;
    if (portalOn && portalRes.status === 'fulfilled' && portalRes.value) {
      portal = portalRes.value;
      ctx.store.set({ portalSummary: { total: portal.services?.length || 0 } });
    }
    if (pveOn && pveRes.status === 'fulfilled' && pveRes.value) {
      pveData = pveRes.value;
      const summary = pveData.summary || null;
      if (summary) ctx.store.set({ pveSummary: summary });
    }
    gwByDomain = new Map();
    if (gwOn && gwRes.status === 'fulfilled' && Array.isArray(gwRes.value?.routes)) {
      for (const rt of gwRes.value.routes) {
        const host = normalizeDomainHost(rt?.domain);
        if (host) gwByDomain.set(host, rt);
      }
    }
    if (notesOn && notesRes.status === 'fulfilled' && notesRes.value) {
      notesTotal = Number(notesRes.value.total || 0);
      ctx.store.set({ personalNotesSummary: { total: notesTotal } });
    }

    // Fetch data for enabled declarative template-card widgets in parallel (per-card error isolated)
    const dynWidgets = getDynamicSlotWidgets().filter((w) => w.renderMode === 'template-card');
    if (dynWidgets.length) {
      await Promise.allSettled(dynWidgets.map((w) => fetchDynamicWidgetData(w)));
      if (isStale()) return;
    }

    initialDataLoaded = true;
    render();
    if (portalOn && !isStale()) {
      loadHomePortalStatuses();
    }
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
    if (shellMounted || isStale()) return;
    hostEl.innerHTML = `
      <div class="home-page-stack" id="homePageStack">
        <div class="home-header-bar" id="homeHeaderBar">
          <div class="home-header-meta" id="homeHeaderMeta"></div>
          <div class="home-header-actions">
            <button type="button" class="btn btn-ghost btn-sm" id="btnHomeOpenPlugins" title="前往插件配置中心">插件中心</button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnHomeToggleEdit">编辑首页</button>
          </div>
        </div>

        <div class="home-edit-banner" id="homeEditBanner" style="display:none;">
          <div class="home-edit-banner-info">
            <span>✦ 首页布局编辑模式：拖动卡片调整槽位与顺序，拖动右下角手柄或点选尺寸芯片缩放大小</span>
          </div>
          <div class="home-edit-banner-actions">
            <button type="button" class="btn btn-primary btn-sm" id="btnHomeCardPicker">选择展示卡片</button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnHomeModalLayout">槽位清单编排</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btnHomeResetLayout">恢复默认</button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnHomeExitEdit">完成编辑</button>
          </div>
        </div>

        <!-- Slot 1: hero-kpi -->
        <div class="home-bento-slot home-slot-hero-kpi" id="homeSlotHeroKpi" data-home-slot="hero-kpi" data-slot-empty-label="顶部 KPI 栏 · 拖入卡片至此"></div>

        <div class="home-bento" id="homeMainBento">
          <!-- LEFT COLUMN (328px): 3 Independent Natural-Height Cards + main-left plugin slot -->
          <div class="home-col-left">
            <div id="homeColLeft" style="display:flex;flex-direction:column;gap:12px;"></div>
            <!-- Slot 2: main-left -->
            <div class="home-bento-slot home-slot-main-left" id="homeSlotMainLeft" data-home-slot="main-left" data-slot-empty-label="主栏左侧 · 拖入卡片至此"></div>
          </div>

          <!-- RIGHT COLUMN: Top Row (Services + Quick Notes Side Card) + main-right plugin slot + Larger 6-Card PVE Monitor -->
          <div class="home-col-right" id="homeColRight">
            <div class="home-top-row" id="homeTopRow">
              <!-- Top Card Left: Pinned Services Grid (Fixed Height + Clean Pagination) -->
              <section class="bento-card home-svc-card home-canvas-card" id="homeSvcCard" data-canvas-wid="portal-quick-links"></section>

              <!-- Top Card Right: 快速随手记（默认全幅罗小黑隐私封面，Hover / 聚焦 / 有草稿丝滑切换录入层） -->
              <section
                id="homeNotesCard"
                class="bento-card home-notes-card home-canvas-card is-cover-mode${isQuickDraftActive() ? ' is-draft-active' : ''}"
                data-canvas-wid="quick-notes"
                aria-label="快速随手记"
              >
                <div class="home-notes-edit-slot" id="homeNotesEditSlot"></div>
                <!-- Cover Layer: Full-bleed Luo Xiaohei illustration carousel + frosted bottom bar -->
                <div class="home-notes-cover">
                  <div class="home-notes-cover-slides" id="homeNotesCoverSlides">
                    <img
                      src="/assets/bg-xiaohei-notes.jpg"
                      alt="快速随手记"
                      class="home-notes-cover-img is-active"
                      loading="eager"
                    />
                  </div>
                  <div class="home-notes-cover-dots" id="homeNotesCoverDots" hidden></div>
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

            <!-- Slot 3: main-right -->
            <div class="home-bento-slot home-slot-main-right" id="homeSlotMainRight" data-home-slot="main-right" data-slot-empty-label="主栏右侧 · 拖入卡片至此"></div>

            <!-- Bottom Larger Card: PVE VMs & Containers (3x2 Spacious Ring Cards) -->
            <section class="bento-card home-pve-card home-canvas-card" id="homePveCard" data-canvas-wid="pve-live-grid"></section>
          </div>
        </div>

        <!-- Slot 4: full-bottom -->
        <div class="home-bento-slot home-slot-full-bottom" id="homeSlotFullBottom" data-home-slot="full-bottom" data-slot-empty-label="底部全宽区 · 拖入卡片至此"></div>
      </div>
    `;
    shellMounted = true;
    setupNotesCoverCarousel();

    // Bind header & edit mode toolbar controls
    hostEl.querySelector('#btnHomeOpenPlugins')?.addEventListener('click', () => {
      ctx.openSettings?.({ tab: 'plugins' });
    });
    hostEl.querySelector('#btnHomeToggleEdit')?.addEventListener('click', () => {
      const nextMode = !homeEditMode;
      homeEditMode = nextMode;
      if (!homeEditMode) {
        activeResizeCancel?.();
        isCanvasInteracting = false;
        draggedWidgetId = '';
        armedDragWid = '';
        flushPersistHomeLayout();
      }
      withFlipTransition(() => render());
      if (!homeEditMode && pendingPveRefreshAfterEdit) {
        pendingPveRefreshAfterEdit = false;
        renderLeftCol();
        renderPveCard();
        applyCardSizeAndOrderInPlace();
      }
    });
    hostEl.querySelector('#btnHomeExitEdit')?.addEventListener('click', () => {
      homeEditMode = false;
      activeResizeCancel?.();
      isCanvasInteracting = false;
      draggedWidgetId = '';
      armedDragWid = '';
      flushPersistHomeLayout();
      withFlipTransition(() => render());
      if (pendingPveRefreshAfterEdit) {
        pendingPveRefreshAfterEdit = false;
        renderLeftCol();
        renderPveCard();
        applyCardSizeAndOrderInPlace();
      }
    });
    hostEl.querySelector('#btnHomeCardPicker')?.addEventListener('click', () => {
      openPluginCardPicker({
        widgets: getCatalogWidgets(),
        hiddenWidgets: homeLayout.hiddenWidgets,
        toast,
        onToggleWidget: async (_wid, _visible, nextHidden) => {
          layoutRev += 1;
          homeLayout.hiddenWidgets = nextHidden;
          render();
          await persistHomeLayout(homeLayout, { silent: true });
        },
        onBatchApply: async (nextHidden) => {
          layoutRev += 1;
          homeLayout.hiddenWidgets = nextHidden;
          render();
          await persistHomeLayout(homeLayout, { silent: true });
        },
      });
    });
    hostEl.querySelector('#btnHomeModalLayout')?.addEventListener('click', () => {
      openHomeLayoutEditor({
        widgets: getCatalogWidgets(),
        layout: homeLayout,
        toast,
        onSave: async (nextLayout) => {
          await persistHomeLayout(nextLayout, { silent: true });
          render();
        },
        onReset: async () => {
          await resetHomeLayoutAll();
        },
      });
    });
    hostEl.querySelector('#btnHomeResetLayout')?.addEventListener('click', () => {
      resetHomeLayoutAll();
    });

    // Bind single delegated drag/drop/click/resize handlers ONCE on hostEl with AbortController cleanup
    if (!editDelegatedBound) {
      editDelegatedBound = true;
      const listenerOpts = editAbortController ? { signal: editAbortController.signal } : undefined;
      let dropHintEl = null;
      let dropHintPos = 'before';
      let dragOverRaf = 0;

      const clearDropHints = () => {
        if (dropHintEl) {
          dropHintEl.classList.remove('is-drop-before', 'is-drop-after');
          dropHintEl = null;
        }
        hostEl.querySelectorAll('.is-drag-over, .is-drop-before, .is-drop-after').forEach((el) => {
          el.classList.remove('is-drag-over', 'is-drop-before', 'is-drop-after');
        });
      };

      const isValidDropTarget = (movingId, targetCard, targetSlotEl) => {
        if (!movingId) return { ok: false };
        const movingIsCore = BUILTIN_NATIVE_WIDGET_IDS.has(movingId);
        if (movingIsCore) {
          // Core cards can only reorder among sibling core cards inside the same container (#homeColLeft or #homeTopRow)
          if (!targetCard) return { ok: false };
          const refWid = targetCard.getAttribute('data-canvas-wid') || '';
          if (!refWid || refWid === movingId || !BUILTIN_NATIVE_WIDGET_IDS.has(refWid)) return { ok: false };
          const movingEl = hostEl.querySelector(`[data-canvas-wid="${CSS.escape(movingId)}"]`);
          if (!movingEl || !movingEl.parentElement || movingEl.parentElement !== targetCard.parentElement) {
            return { ok: false };
          }
          const parentId = movingEl.parentElement.id;
          if (parentId !== 'homeColLeft' && parentId !== 'homeTopRow') return { ok: false };
          return { ok: true, kind: 'card', targetCard, slot: parentId === 'homeColLeft' ? 'main-left' : 'main-right' };
        }
        // Dynamic plugin cards can drop onto dynamic cards inside a slot or directly onto any [data-home-slot]
        if (targetCard) {
          const refWid = targetCard.getAttribute('data-canvas-wid') || '';
          const parentSlotEl = targetCard.closest('[data-home-slot]');
          if (refWid && refWid !== movingId && !BUILTIN_NATIVE_WIDGET_IDS.has(refWid) && parentSlotEl) {
            return { ok: true, kind: 'card', targetCard, slot: parentSlotEl.getAttribute('data-home-slot') };
          }
        }
        if (targetSlotEl) {
          const slot = targetSlotEl.getAttribute('data-home-slot');
          if (slot && VALID_SLOTS.has(slot)) {
            return { ok: true, kind: 'slot', targetSlotEl, slot };
          }
        }
        return { ok: false };
      };

      // Handle-gated dragging: arm draggable on pointerdown over .home-drag-handle (keep armed across pointercancel until pointerup/dragend)
      hostEl.addEventListener('pointerdown', (e) => {
        if (isStale() || !homeEditMode) return;
        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;

        // 1. Handle-gated drag arm
        const dragHandle = target.closest('.home-drag-handle');
        if (dragHandle) {
          const cardEl = dragHandle.closest('[data-canvas-wid]');
          const wid = cardEl?.getAttribute('data-canvas-wid') || '';
          if (cardEl && wid) {
            armedDragWid = wid;
            cardEl.setAttribute('draggable', 'true');
            const disarmOnUp = () => {
              if (!draggedWidgetId) {
                armedDragWid = '';
                cardEl.setAttribute('draggable', 'false');
              }
            };
            window.addEventListener('pointerup', disarmOnUp, { once: true });
          }
          return;
        }

        // 2. Android-launcher style corner pointer resize with smooth rubber-band ghost & discrete snap
        const handleEl = target.closest('[data-home-resize-handle]');
        if (!handleEl) return;
        e.preventDefault();
        e.stopPropagation();
        const wid = handleEl.getAttribute('data-home-resize-handle');
        const cardEl = handleEl.closest('[data-canvas-wid]');
        if (!wid || !cardEl) return;

        isCanvasInteracting = true;
        cardEl.setAttribute('draggable', 'false');
        try {
          handleEl.setPointerCapture(e.pointerId);
        } catch {}

        const stackEl = hostEl.querySelector('#homePageStack');
        stackEl?.classList.add('is-resizing-active');

        const rect = cardEl.getBoundingClientRect();
        const containerEl = cardEl.parentElement || hostEl;
        const containerW = Math.max(320, containerEl.getBoundingClientRect().width || 900);
        const isSingleColParent = containerEl.id === 'homeColLeft' || containerEl.classList.contains('home-slot-main-left');
        const meta = getWidgetMetaById(wid);
        const filteredAllowed = Array.isArray(meta?.allowedSizes)
          ? ['sm', 'md', 'lg', 'full'].filter((s) => meta.allowedSizes.includes(s))
          : [];
        const allowed = filteredAllowed.length ? filteredAllowed : ['sm', 'md', 'lg', 'full'];

        const startX = e.clientX;
        const startY = e.clientY;
        const startSize = getWidgetSize(wid, meta?.size || 'md');
        const startRow = getWidgetRowSpan(wid);
        let previewSize = allowed.includes(startSize) ? startSize : allowed[0];
        let previewRow = startRow;

        // Smooth rubber-band ghost outline
        const ghost = document.createElement('div');
        ghost.className = 'home-resize-ghost';
        ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        document.body.appendChild(ghost);

        const pill = document.createElement('div');
        pill.className = 'home-resize-preview-pill';
        document.body.appendChild(pill);

        const updateVisuals = (cx, cy, gw, gh) => {
          ghost.style.width = `${gw}px`;
          ghost.style.height = `${gh}px`;
          const sm = SIZE_META[previewSize] || SIZE_META.md;
          pill.textContent = `${sm.label} (${sm.colSpan}格) · ${previewRow}行`;
          const px = Math.min(window.innerWidth - 165, cx + 14);
          const py = Math.max(12, cy - 38);
          pill.style.transform = `translate3d(${px}px, ${py}px, 0)`;
        };
        updateVisuals(e.clientX, e.clientY, rect.width, rect.height);

        let rafId = 0;
        let lastEv = null;
        let finished = false;

        const processMove = () => {
          rafId = 0;
          if (finished || !lastEv) return;
          const ev = lastEv;
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          const nextW = Math.max(160, Math.min(containerW, rect.width + dx));
          const nextH = Math.max(120, Math.min(560, rect.height + dy));

          let candidateSize = previewSize;
          let candidateRow = startRow;
          if (isSingleColParent) {
            // Single-column rail: smooth vertical steps sm (1x) -> md (1x) -> lg (1x) -> lg (2x)
            if (nextH < 218 && allowed.includes('sm')) {
              candidateSize = 'sm';
              candidateRow = 1;
            } else if (nextH < 274 && allowed.includes('md')) {
              candidateSize = 'md';
              candidateRow = 1;
            } else if (nextH < 342 && allowed.includes('lg')) {
              candidateSize = 'lg';
              candidateRow = 1;
            } else {
              candidateSize = allowed.includes('lg') ? 'lg' : allowed[allowed.length - 1];
              candidateRow = 2;
            }
          } else {
            // Map horizontal ratio cleanly onto the widget's discrete allowedSizes
            const ratio = Math.max(0, Math.min(1, nextW / containerW));
            if (allowed.length === 1) {
              candidateSize = allowed[0];
            } else {
              const sizeAnchor = { sm: 0.28, md: 0.45, lg: 0.68, full: 0.94 };
              let best = allowed[0];
              let bestDist = Infinity;
              for (const s of allowed) {
                const dist = Math.abs(ratio - (sizeAnchor[s] ?? 0.5));
                if (dist < bestDist) {
                  bestDist = dist;
                  best = s;
                }
              }
              candidateSize = best;
            }
            if (startRow === 1 && dy > 62) candidateRow = 2;
            else if (startRow === 2 && dy < -52) candidateRow = 1;
          }

          if (candidateSize !== previewSize || candidateRow !== previewRow) {
            previewSize = candidateSize;
            previewRow = candidateRow;
            withFlipTransition(() => {
              cardEl.classList.remove('size-sm', 'size-md', 'size-lg', 'size-full');
              cardEl.classList.add(`size-${previewSize}`);
              cardEl.classList.toggle('row-span-2', previewRow >= 2);
              const innerHbw = cardEl.querySelector(':scope > .hbw-card');
              if (innerHbw) {
                innerHbw.classList.remove('size-sm', 'size-md', 'size-lg', 'size-full');
                innerHbw.classList.add(`size-${previewSize}`);
              }
            });
          }
          updateVisuals(ev.clientX, ev.clientY, nextW, nextH);
        };

        const onMove = (ev) => {
          lastEv = ev;
          if (!rafId) rafId = requestAnimationFrame(processMove);
        };

        const finishResize = (commit = true) => {
          if (finished) return;
          finished = true;
          activeResizeCancel = null;
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          try {
            handleEl.releasePointerCapture(e.pointerId);
          } catch {}
          ghost.remove();
          pill.remove();
          stackEl?.classList.remove('is-resizing-active');
          isCanvasInteracting = false;

          if (!isStale() && commit && (previewSize !== startSize || previewRow !== startRow)) {
            updateWidgetSizeAndSpan(wid, { size: previewSize, rowSpan: previewRow });
          } else if (!isStale()) {
            withFlipTransition(() => applyCardSizeAndOrderInPlace());
          }
        };

        activeResizeCancel = () => finishResize(false);
        const onUp = () => finishResize(true);
        const onCancel = () => finishResize(false);

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      }, listenerOpts);

      // Delegated click handler for edit overlay controls (size chips, 1x/2x, hide)
      hostEl.addEventListener('click', (e) => {
        if (isStale() || !homeEditMode) return;
        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;

        const sizeBtn = target.closest('[data-home-quick-size]');
        if (sizeBtn) {
          e.preventDefault();
          e.stopPropagation();
          const sz = sizeBtn.getAttribute('data-home-quick-size');
          const wid = sizeBtn.getAttribute('data-home-size-wid');
          if (wid && sz) updateWidgetSizeAndSpan(wid, { size: sz });
          return;
        }

        const rowBtn = target.closest('[data-home-rowspan-toggle]');
        if (rowBtn) {
          e.preventDefault();
          e.stopPropagation();
          const wid = rowBtn.getAttribute('data-home-rowspan-toggle');
          if (wid) {
            const nextRow = getWidgetRowSpan(wid) >= 2 ? 1 : 2;
            updateWidgetSizeAndSpan(wid, { rowSpan: nextRow });
          }
          return;
        }

        const hideBtn = target.closest('[data-home-hide-card]');
        if (hideBtn) {
          e.preventDefault();
          e.stopPropagation();
          const wid = hideBtn.getAttribute('data-home-hide-card');
          if (wid) hideSingleWidget(wid);
        }
      }, listenerOpts);

      // Delegated smooth HTML5 drag & drop with strict target validation & directional indicator
      hostEl.addEventListener('dragstart', (e) => {
        if (isStale() || !homeEditMode) return;
        const cardEl = e.target instanceof Element ? e.target.closest('[data-canvas-wid]') : null;
        const wid = cardEl?.getAttribute('data-canvas-wid') || '';
        if (!cardEl || !wid || (armedDragWid !== wid && cardEl.getAttribute('draggable') !== 'true')) {
          e.preventDefault();
          return;
        }
        draggedWidgetId = wid;
        isCanvasInteracting = true;
        cardEl.classList.add('is-dragging');
        try {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', wid);
        } catch {}
      }, listenerOpts);

      hostEl.addEventListener('dragend', () => {
        if (dragOverRaf) {
          cancelAnimationFrame(dragOverRaf);
          dragOverRaf = 0;
        }
        hostEl.querySelectorAll('.is-dragging, [data-canvas-wid]').forEach((el) => {
          el.classList.remove('is-dragging');
          el.setAttribute('draggable', 'false');
        });
        clearDropHints();
        draggedWidgetId = '';
        armedDragWid = '';
        isCanvasInteracting = false;
      }, listenerOpts);

      hostEl.addEventListener('dragover', (e) => {
        if (isStale() || !homeEditMode || !draggedWidgetId) return;
        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;

        const targetCard = target.closest('[data-canvas-wid]');
        const targetSlotEl = target.closest('[data-home-slot]');
        const check = isValidDropTarget(draggedWidgetId, targetCard, targetSlotEl);
        if (!check.ok) {
          clearDropHints();
          return;
        }

        e.preventDefault();
        try {
          e.dataTransfer.dropEffect = 'move';
        } catch {}

        const cx = e.clientX;
        const cy = e.clientY;
        if (dragOverRaf) cancelAnimationFrame(dragOverRaf);
        dragOverRaf = requestAnimationFrame(() => {
          dragOverRaf = 0;
          if (isStale() || !draggedWidgetId) return;
          if (check.kind === 'card' && check.targetCard) {
            hostEl.querySelectorAll('.home-bento-slot.is-drag-over').forEach((s) => s.classList.remove('is-drag-over'));
            const r = check.targetCard.getBoundingClientRect();
            const isVerticalList =
              check.targetCard.parentElement?.id === 'homeColLeft' ||
              check.targetCard.parentElement?.classList.contains('home-slot-main-left');
            const pos = isVerticalList
              ? cy > r.top + r.height / 2
                ? 'after'
                : 'before'
              : cx > r.left + r.width / 2
                ? 'after'
                : 'before';
            if (dropHintEl !== check.targetCard || dropHintPos !== pos) {
              if (dropHintEl) dropHintEl.classList.remove('is-drop-before', 'is-drop-after');
              dropHintEl = check.targetCard;
              dropHintPos = pos;
              check.targetCard.classList.add(pos === 'after' ? 'is-drop-after' : 'is-drop-before');
            }
          } else if (check.kind === 'slot' && check.targetSlotEl) {
            if (dropHintEl) {
              dropHintEl.classList.remove('is-drop-before', 'is-drop-after');
              dropHintEl = null;
            }
            hostEl.querySelectorAll('.home-bento-slot.is-drag-over').forEach((s) => {
              if (s !== check.targetSlotEl) s.classList.remove('is-drag-over');
            });
            check.targetSlotEl.classList.add('is-drag-over');
          }
        });
      }, listenerOpts);

      hostEl.addEventListener('dragleave', (e) => {
        if (isStale() || !homeEditMode || !draggedWidgetId) return;
        const rel = e.relatedTarget instanceof Node ? e.relatedTarget : null;
        if (!rel || !hostEl.contains(rel)) {
          clearDropHints();
        }
      }, listenerOpts);

      hostEl.addEventListener('drop', (e) => {
        if (isStale() || !homeEditMode || !draggedWidgetId) return;
        const target = e.target instanceof Element ? e.target : null;
        const targetCard = target?.closest('[data-canvas-wid]') || null;
        const targetSlotEl = target?.closest('[data-home-slot]') || null;
        const check = isValidDropTarget(draggedWidgetId, targetCard, targetSlotEl);
        if (!check.ok) {
          clearDropHints();
          return;
        }

        e.preventDefault();
        e.stopPropagation();

        const movingId = draggedWidgetId;
        const pos = check.kind === 'card' && dropHintEl === check.targetCard ? dropHintPos : 'before';
        clearDropHints();
        draggedWidgetId = '';
        armedDragWid = '';
        isCanvasInteracting = false;

        if (check.kind === 'card' && check.targetCard) {
          const refWid = check.targetCard.getAttribute('data-canvas-wid') || '';
          if (refWid && refWid !== movingId) {
            moveWidgetToSlot(movingId, check.slot, refWid, pos);
          }
          return;
        }

        if (check.kind === 'slot') {
          moveWidgetToSlot(movingId, check.slot, '', 'after');
        }
      }, listenerOpts);
    }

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
    if (isStale()) return;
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

    const showClockCard = !isWidgetHidden('core-mascot-clock');
    const showHealthCard = !isWidgetHidden('core-health-kpi');
    const showAlertsCard = !isWidgetHidden('core-alerts-activity');

    const clockStatusBits = [];
    if (isPluginEnabled('pve')) clockStatusBits.push(`PVE ${runningCount}/${allVms.length}`);
    if (isPluginEnabled('portal')) clockStatusBits.push(`服务 ${allPinned.length}`);
    const clockSubLine = clockStatusBits.join(' · ') || 'Kuro Hub 运行中';

    colLeft.innerHTML = `
      ${
        showClockCard
          ? `
      <!-- Card 1: Mascot Artwork + Frosted Clock Bar -->
      <section class="home-art-card home-canvas-card" data-canvas-wid="core-mascot-clock" aria-label="欢迎与时钟">
        ${homeEditMode ? renderCardEditOverlayHtml({ widgetId: 'core-mascot-clock', title: '时钟与全网状态', size: getWidgetSize('core-mascot-clock', 'md'), rowSpan: getWidgetRowSpan('core-mascot-clock'), allowedSizes: ['sm', 'md', 'lg'] }) : ''}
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
              ${esc(clockSubLine)}
            </div>
          </div>
        </div>
      </section>`
          : ''
      }

      ${
        showHealthCard
          ? `
      <!-- Card 2: Network & Security Health (2x2 Pastel KPIs + 24h Sparkline) -->
      <section class="bento-card home-health-card home-canvas-card" data-canvas-wid="core-health-kpi">
        ${homeEditMode ? renderCardEditOverlayHtml({ widgetId: 'core-health-kpi', title: '网络与安全健康', size: getWidgetSize('core-health-kpi', 'md'), rowSpan: getWidgetRowSpan('core-health-kpi'), allowedSizes: ['sm', 'md', 'lg'] }) : ''}
        <div class="home-card-head">
          <h2 class="home-card-title">网络与安全健康</h2>
          <button type="button" class="btn btn-ghost btn-sm" data-home-nav="logs">日志 ›</button>
        </div>
        <div class="hw-grid">
          ${
            isPluginEnabled('vps-sub')
              ? `<button type="button" class="hw-cell blue" data-home-nav="vps-sub">
                  <div class="hw-k">VPS 代理节点</div>
                  <div class="hw-v mono">${s.vpsOnline ?? '—'}/${s.vpsTotal ?? '—'}</div>
                </button>`
              : ''
          }
          ${
            isPluginEnabled('mesh')
              ? `<button type="button" class="hw-cell purple" data-home-nav="mesh">
                  <div class="hw-k">私有组网 Mesh</div>
                  <div class="hw-v mono">${s.meshOnline ?? '—'}/${s.meshTotal ?? '—'}</div>
                  <div class="hw-s">${Number(s.meshPendingRoutes ?? s.pendingRoutes ?? 0) > 0 ? `${s.meshPendingRoutes ?? s.pendingRoutes} 条待审批` : '路由已同步'}</div>
                </button>`
              : ''
          }
          ${
            isPluginEnabled('openlucky')
              ? `<button type="button" class="hw-cell green" data-home-nav="openlucky">
                  <div class="hw-k">反代与证书</div>
                  <div class="hw-v mono">${s.proxyTotal ?? '—'}</div>
                  <div class="hw-s">TLS ${s.certTotal ?? s.certsTotal ?? 0} 张</div>
                </button>`
              : ''
          }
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
      </section>`
          : ''
      }

      ${
        showAlertsCard
          ? `
      <!-- Card 3: Pending Alerts & Recent Activity -->
      <section class="bento-card home-alerts-card home-canvas-card" data-canvas-wid="core-alerts-activity">
        ${homeEditMode ? renderCardEditOverlayHtml({ widgetId: 'core-alerts-activity', title: '待处理与动态', size: getWidgetSize('core-alerts-activity', 'md'), rowSpan: getWidgetRowSpan('core-alerts-activity'), allowedSizes: ['sm', 'md', 'lg'] }) : ''}
        <div class="home-card-head">
          <h2 class="home-card-title">待处理与动态</h2>
          <button type="button" class="btn btn-ghost btn-sm" data-home-nav="logs">全部 ›</button>
        </div>`
          : ''
      }
        ${
          showAlertsCard
            ? `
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
      </section>`
            : ''
        }
    `;

    bindNavButtons(colLeft);
  }

  function renderSvcCard() {
    if (isStale()) return;
    const svcCard = hostEl.querySelector('#homeSvcCard');
    if (!svcCard) return;

    const showSvc = isPluginEnabled('portal') && !isWidgetHidden('portal-quick-links');
    svcCard.style.display = showSvc ? '' : 'none';
    if (!showSvc) return;

    // Portal services (pinned only on Homepage — fixed-height paged grid, no category tabs)
    const allPinned = (Array.isArray(portal?.services) ? portal.services : []).filter((item) => item.pinned !== false);
    const filteredSvcs = allPinned;
    const svcPages = Math.max(1, Math.ceil(filteredSvcs.length / HOME_SVC_PAGE_SIZE));
    svcPage = Math.max(1, Math.min(svcPages, svcPage));
    const pageSvcs = filteredSvcs.slice((svcPage - 1) * HOME_SVC_PAGE_SIZE, svcPage * HOME_SVC_PAGE_SIZE);

    svcCard.innerHTML = `
      ${homeEditMode ? renderCardEditOverlayHtml({ widgetId: 'portal-quick-links', title: '常用服务入口', size: getWidgetSize('portal-quick-links', 'lg'), rowSpan: getWidgetRowSpan('portal-quick-links'), allowedSizes: ['md', 'lg', 'full'] }) : ''}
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
          : !initialDataLoaded
            ? `<div class="empty-state" style="padding:20px 12px;">
                <div class="empty-state-title">正在加载常用服务…</div>
                <div class="empty-state-desc">正在同步首页服务入口与在线状态</div>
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
    if (isStale()) return;
    const pveCard = hostEl.querySelector('#homePveCard');
    if (!pveCard) return;

    const showPve = isPluginEnabled('pve') && !isWidgetHidden('pve-live-grid');
    pveCard.style.display = showPve ? '' : 'none';
    if (!showPve) return;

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
      ${homeEditMode ? renderCardEditOverlayHtml({ widgetId: 'pve-live-grid', title: 'PVE 虚拟机与容器', size: getWidgetSize('pve-live-grid', 'full'), rowSpan: getWidgetRowSpan('pve-live-grid'), allowedSizes: ['lg', 'full'] }) : ''}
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
                        ${renderMiniRing(m.memPct, m.memLabel, m.memSub, !m.memIsHostOnly && m.memPct !== null && m.memPct >= 80 ? 'var(--warn)' : 'var(--indigo)', m.memTitle)}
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
          : !initialDataLoaded
            ? `<div class="empty-state" style="padding:36px 16px;">
                <div class="empty-state-title">正在加载 PVE 实时状态…</div>
                <div class="empty-state-desc">正在同步主机虚拟机与容器监控数据</div>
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

  function syncNotesAndTopRowVisibility() {
    if (isStale()) return;
    const svcVisible = isPluginEnabled('portal') && !isWidgetHidden('portal-quick-links');
    const notesVisible = isPluginEnabled('personal-notes') && !isWidgetHidden('quick-notes');
    const notesCard = hostEl.querySelector('#homeNotesCard');
    const notesEditSlot = hostEl.querySelector('#homeNotesEditSlot');
    const topRow = hostEl.querySelector('#homeTopRow');

    if (notesCard) {
      notesCard.style.display = notesVisible ? '' : 'none';
    }
    if (notesEditSlot) {
      notesEditSlot.innerHTML =
        notesVisible && homeEditMode
          ? renderCardEditOverlayHtml({
              widgetId: 'quick-notes',
              title: '快速随手记',
              size: getWidgetSize('quick-notes', 'md'),
              rowSpan: getWidgetRowSpan('quick-notes'),
              allowedSizes: ['sm', 'md', 'lg'],
            })
          : '';
    }
    if (topRow) {
      topRow.classList.toggle('is-hidden', !svcVisible && !notesVisible);
      topRow.classList.toggle('is-single-col', svcVisible !== notesVisible);
    }
  }

  function cleanupNativeWidgets() {
    for (const fn of nativeWidgetCleanups.values()) {
      if (typeof fn === 'function') {
        try {
          fn();
        } catch {
          // ignore widget cleanup error
        }
      }
    }
    nativeWidgetCleanups.clear();
  }

  function renderDynamicSlots() {
    if (isStale()) return;
    cleanupNativeWidgets();

    const dynWidgets = getDynamicSlotWidgets();
    const slotMap = {
      'hero-kpi': hostEl.querySelector('#homeSlotHeroKpi'),
      'main-left': hostEl.querySelector('#homeSlotMainLeft'),
      'main-right': hostEl.querySelector('#homeSlotMainRight'),
      'full-bottom': hostEl.querySelector('#homeSlotFullBottom'),
    };

    const bySlot = {
      'hero-kpi': [],
      'main-left': [],
      'main-right': [],
      'full-bottom': [],
    };
    for (const w of dynWidgets) {
      bySlot[resolveWidgetSlot(w)].push(w);
    }

    for (const slotMeta of HOME_BENTO_SLOTS) {
      const slotEl = slotMap[slotMeta.id];
      if (!slotEl) continue;
      const list = sortBySlotOrder(bySlot[slotMeta.id], slotMeta.id);

      if (!list.length) {
        slotEl.innerHTML = '';
        continue;
      }

      slotEl.innerHTML = list
        .map((w) => {
          const effSize = getWidgetSize(w.id, w.size || 'md');
          const rowSpan = getWidgetRowSpan(w.id);
          const customEntry = String(w.entry || w.render?.entry || w.module || '').trim();
          const overlayHtml = homeEditMode
            ? renderCardEditOverlayHtml({
                widgetId: w.id,
                title: w.title || w.id,
                size: effSize,
                rowSpan,
                allowedSizes: w.allowedSizes || ['sm', 'md', 'lg', 'full'],
              })
            : '';

          // Zero-core-edit native-widget container
          if (w.renderMode === 'native-widget' && customEntry) {
            return `
              <section
                class="hbw-card home-canvas-card size-${esc(effSize)} ${rowSpan >= 2 ? 'row-span-2' : ''}"
                data-canvas-wid="${esc(w.id)}"
                data-native-widget-id="${esc(w.id)}"
              >
                ${overlayHtml}
                <div class="hbw-native-host" data-native-widget-host="${esc(w.id)}">
                  <div class="muted" style="font-size:12px;padding:8px 0;">正在加载插件卡片「${esc(w.title || w.id)}」…</div>
                </div>
              </section>
            `;
          }

          // Zero-code declarative template-card
          const widgetWithSize = { ...w, size: effSize };
          const cardHtml = renderTemplateCardHtml(widgetWithSize, dynamicWidgetData.get(w.id), {
            esc,
            error: dynamicWidgetErrors.get(w.id) || '',
            loading: !dynamicWidgetData.has(w.id) && !dynamicWidgetErrors.has(w.id),
          });
          // Wrap with canvas-card class, row-span, and edit overlay cleanly
          return `
            <div class="home-canvas-card size-${esc(effSize)} ${rowSpan >= 2 ? 'row-span-2' : ''}" data-canvas-wid="${esc(w.id)}">
              ${overlayHtml}
              ${cardHtml}
            </div>
          `;
        })
        .join('');

      // Bind template-card navigation, retry & action-panel MCP calls
      slotEl.querySelectorAll('[data-hbw-nav]').forEach((el) => {
        el.addEventListener('click', () => {
          const v = el.getAttribute('data-hbw-nav');
          if (v) ctx.navigate(v);
        });
      });
      slotEl.querySelectorAll('[data-hbw-retry]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const wid = btn.getAttribute('data-hbw-retry');
          const target = list.find((x) => x.id === wid);
          if (!target) return;
          await fetchDynamicWidgetData(target);
          renderDynamicSlots();
          bindCanvasEditInteractions();
        });
      });
      slotEl.querySelectorAll('[data-hbw-tool]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const toolName = btn.getAttribute('data-hbw-tool');
          const pluginId = btn.getAttribute('data-hbw-plugin');
          if (!toolName || !pluginId) return;
          btn.disabled = true;
          try {
            await apiPost(`/api/plugins/${encodeURIComponent(pluginId)}/mcp/test`, { toolName, args: {} });
            toast(`已执行操作：${toolName}`, 'ok');
          } catch (err) {
            toast(err?.message || `执行 ${toolName} 失败`, 'danger');
          } finally {
            btn.disabled = false;
          }
        });
      });

      // Dynamically import & mount custom native-widget entries (zero-core-edit guarantee)
      for (const w of list) {
        const customEntry = String(w.entry || w.render?.entry || w.module || '').trim();
        if (w.renderMode !== 'native-widget' || !customEntry) continue;
        const hostNode = slotEl.querySelector(`[data-native-widget-host="${CSS.escape(w.id)}"]`);
        if (!hostNode) continue;
        const safeEntry = safeUrl(customEntry, { allowRelative: true });
        if (!safeEntry) {
          hostNode.innerHTML = `<div class="hbw-error-box"><span>插件卡片入口路径不安全：${esc(customEntry)}</span></div>`;
          continue;
        }
        injectWidgetStyles(w.styles || w.render?.styles);
        import(safeEntry)
          .then(async (mod) => {
            if (isStale() || !hostNode.isConnected) return;
            const fn = typeof mod.renderWidget === 'function' ? mod.renderWidget : typeof mod.default === 'function' ? mod.default : null;
            if (!fn) {
              hostNode.innerHTML = `<div class="hbw-error-box"><span>模块 ${esc(safeEntry)} 未导出 renderWidget</span></div>`;
              return;
            }
            const cleanup = await fn(hostNode, { ...ctx, widget: w });
            if (isStale() || !hostNode.isConnected) {
              if (typeof cleanup === 'function') cleanup();
              return;
            }
            if (typeof cleanup === 'function') {
              nativeWidgetCleanups.set(w.id, cleanup);
            }
          })
          .catch((err) => {
            if (isStale() || !hostNode.isConnected) return;
            hostNode.innerHTML = `<div class="hbw-error-box"><span>加载卡片失败：${esc(err?.message || '模块加载错误')}</span></div>`;
          });
      }
    }
  }

  function bindCanvasEditInteractions() {
    if (isStale()) return;
    const stack = hostEl.querySelector('#homePageStack');
    const banner = hostEl.querySelector('#homeEditBanner');
    const editBtn = hostEl.querySelector('#btnHomeToggleEdit');
    if (stack) stack.classList.toggle('is-home-edit-mode', homeEditMode);
    if (banner) banner.style.display = homeEditMode ? 'flex' : 'none';
    if (editBtn) {
      editBtn.textContent = homeEditMode ? '完成编辑' : '编辑首页';
      editBtn.classList.toggle('btn-primary', homeEditMode);
      editBtn.classList.toggle('btn-tonal', !homeEditMode);
    }

    // Keep draggable false until pointerdown on .home-drag-handle (prevents accidental drag on chips/resize)
    hostEl.querySelectorAll('[data-canvas-wid]').forEach((cardEl) => {
      cardEl.setAttribute('draggable', 'false');
    });
    applyCardSizeAndOrderInPlace();
  }

  function render() {
    if (isStale()) return;
    ensureShell();
    renderLeftCol();
    renderSvcCard();
    syncNotesAndTopRowVisibility();
    renderPveCard();
    renderDynamicSlots();
    syncNotesCountUi();
    bindCanvasEditInteractions();
  }

  // Render initial shell/skeleton synchronously so cleanup is returned immediately
  render();

  // Live clock tick (15s)
  clockTimer = setInterval(() => {
    if (isStale() || document.hidden) return;
    const clk = formatClock();
    const cEl = hostEl.querySelector('#homeLiveClock');
    const dEl = hostEl.querySelector('#homeLiveDate');
    if (cEl) cEl.textContent = clk.time;
    if (dEl) dEl.textContent = clk.date;
  }, 15000);

  // Zero-404 protected PVE telemetry polling: ONLY started when `pve` plugin is enabled,
  // and paused automatically while `document.hidden` or Home Edit Mode is active!
  function startPvePoller() {
    if (isStale() || poller || !isPluginEnabled('pve')) return;
    poller = createPollingLoop({
      foregroundMs: 8000,
      backgroundMs: 30000,
      request: async () => {
        if (isStale() || document.hidden || !isPluginEnabled('pve')) return;
        const next = await apiGet('/api/pve/overview');
        if (isStale() || !next) return;
        pveData = next;
        if (next.summary) ctx.store.set({ pveSummary: next.summary });
        if (homeEditMode || isCanvasInteracting) {
          pendingPveRefreshAfterEdit = true;
          return;
        }
        ensureShell();
        renderLeftCol();
        renderPveCard();
        bindCanvasEditInteractions();
      },
      onError: () => {
        // silent background refresh error
      },
    });
    poller.start({ immediate: false });
  }

  // Non-blocking initial bootstrap + data load so navigating away mid-load can abort & clean up immediately
  (async () => {
    try {
      if (isStale()) return;
      if (!pluginsBootstrap) {
        const fetchedBootstrap = await apiGet('/api/plugins/bootstrap').catch(() => null);
        if (isStale()) return;
        if (fetchedBootstrap) {
          pluginsBootstrap = fetchedBootstrap;
          homeLayout = normalizeLocalHomeLayout(pluginsBootstrap?.homeLayout || {});
          setupNotesCoverCarousel();
        }
      }
      if (isStale()) return;
      await loadAll();
      if (isStale()) return;
      startPvePoller();
    } catch {
      // keep initial shell interactive even if initial bootstrap/loadAll fails
    }
  })();

  // Zero-click hover paste: when hovering over the revealed notes card without focusing another input,
  // pressing Ctrl+V directly pastes text and/or clipboard screenshots into the rich quick note editor.
  const onDocHoverPaste = (e) => {
    if (isStale()) return;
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

  const onPluginsUpdated = async () => {
    if (isStale()) return;
    const fresh = ctx.getPluginsBootstrap?.() || (await apiGet('/api/plugins/bootstrap').catch(() => null));
    if (fresh && !isStale()) {
      pluginsBootstrap = fresh;
      setupNotesCoverCarousel();
    }
  };
  window.addEventListener('kuro:plugins-updated', onPluginsUpdated);

  return () => {
    activeResizeCancel?.();
    editAbortController?.abort();
    flushPersistHomeLayout();
    destroyed = true;
    clearTimers();
    document.removeEventListener('paste', onDocHoverPaste);
    window.removeEventListener('kuro:plugins-updated', onPluginsUpdated);
    cleanupNativeWidgets();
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
