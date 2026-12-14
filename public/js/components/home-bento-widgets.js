/**
 * Kuro Hub — Home 4-Slot Bento Zero-Code Template Widgets & Visual Layout Editor
 *
 * Exports:
 *  - ensureHomeBentoStyles()
 *  - HOME_BENTO_SLOTS
 *  - renderTemplateCardHtml(widget, data, { esc })
 *  - openHomeLayoutEditor({ widgets, layout, onSave, onReset, toast })
 */

import { esc as defaultEsc, openDrawer, openModal, safeUrl, toast as defaultToast } from '../components.js';

const PM_CSS_ID = 'kuro-plugin-manager-css';
const PM_CSS_HREF = '/styles/plugin-manager.css';

export const SIZE_META = Object.freeze({
  sm: { label: '小', colSpan: 3 },
  md: { label: '中', colSpan: 4 },
  lg: { label: '大', colSpan: 6 },
  full: { label: '通栏', colSpan: 12 },
});

export const HOME_BENTO_SLOTS = Object.freeze([
  { id: 'hero-kpi', label: '顶部 KPI 栏', shortLabel: '顶部栏', desc: '全宽横向指标条，适合精简数值 KPI' },
  { id: 'main-left', label: '主栏 · 左侧', shortLabel: '主栏左侧', desc: '左侧垂直卡片列（328px 经典布局）' },
  { id: 'main-right', label: '主栏 · 右侧', shortLabel: '主栏右侧', desc: '右侧主内容区，适合列表、快捷入口与交互卡片' },
  { id: 'full-bottom', label: '底部全宽区', shortLabel: '底部全宽', desc: '12 列自适应底栏，支持 小 / 中 / 大 / 通栏 尺寸' },
]);

const SLOT_LABEL_MAP = new Map(HOME_BENTO_SLOTS.map((s) => [s.id, s.shortLabel || s.label]));

const VALID_SLOTS = new Set(HOME_BENTO_SLOTS.map((s) => s.id));
const ALL_SIZES = ['sm', 'md', 'lg', 'full'];

export function ensureHomeBentoStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(PM_CSS_ID)) return;
  const manifest = typeof window !== 'undefined' ? window.__KURO_ASSET_MANIFEST__ : null;
  const manifestMap =
    manifest && typeof manifest === 'object'
      ? manifest.assets && typeof manifest.assets === 'object'
        ? manifest.assets
        : manifest
      : null;
  const cssVer = manifestMap && typeof manifestMap[PM_CSS_HREF] === 'string' ? manifestMap[PM_CSS_HREF] : '';
  const link = document.createElement('link');
  link.id = PM_CSS_ID;
  link.rel = 'stylesheet';
  link.href = cssVer ? `${PM_CSS_HREF}?v=${encodeURIComponent(cssVer)}` : PM_CSS_HREF;
  document.head.appendChild(link);
}

function normalizeDotTone(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (['ok', 'online', 'running', 'healthy', 'success', 'up', 'active', 'green'].includes(s)) return 'ok';
  if (['warn', 'warning', 'degraded', 'pending', 'amber', 'yellow'].includes(s)) return 'warn';
  if (['danger', 'error', 'offline', 'down', 'critical', 'failed', 'stopped', 'red'].includes(s)) return 'danger';
  if (['info', 'blue', 'accent'].includes(s)) return 'info';
  return '';
}

function renderStatKpiBody(widget, data, esc) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data };
  const val = d.value ?? d.count ?? d.total ?? d.metric ?? d.primary ?? '—';
  const unit = d.unit ?? d.suffix ?? '';
  const delta = d.delta ?? d.change ?? d.trendLabel ?? '';
  const rawTrend = String(d.trend || '').toLowerCase();
  const deltaCls =
    rawTrend === 'up' || String(delta).trim().startsWith('+')
      ? 'is-up'
      : rawTrend === 'down' || String(delta).trim().startsWith('-')
        ? 'is-down'
        : 'is-flat';
  const sub = d.sublabel ?? d.subtitle ?? d.description ?? widget?.description ?? '';
  const metrics = Array.isArray(d.metrics) ? d.metrics.slice(0, 4) : [];

  return `
    <div class="hbw-stat-kpi">
      <div class="hbw-kpi-main">
        <div class="hbw-kpi-val">
          <span>${esc(val)}</span>${unit ? `<span class="hbw-kpi-unit">${esc(unit)}</span>` : ''}
        </div>
        ${delta !== '' && delta !== null && delta !== undefined ? `<span class="hbw-kpi-delta ${deltaCls}">${esc(delta)}</span>` : ''}
      </div>
      ${sub ? `<div class="hbw-kpi-sub">${esc(sub)}</div>` : ''}
      ${
        metrics.length
          ? `<div class="hbw-kpi-mini-grid">
              ${metrics
                .map(
                  (m) => `
                <div class="hbw-kpi-mini">
                  <div class="hbw-kpi-mini-k">${esc(m?.label ?? m?.name ?? '指标')}</div>
                  <div class="hbw-kpi-mini-v">${esc(m?.value ?? '—')}</div>
                </div>
              `
                )
                .join('')}
            </div>`
          : ''
      }
    </div>
  `;
}

function renderStatusListBody(widget, data, esc) {
  const items = Array.isArray(data)
    ? data
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.rows)
        ? data.rows
        : Array.isArray(data?.list)
          ? data.list
          : [];

  if (!items.length) {
    return `<div class="muted" style="font-size:12px;padding:10px 4px;">暂无状态条目</div>`;
  }

  return `
    <div class="hbw-status-list">
      ${items
        .slice(0, 8)
        .map((it) => {
          const item = it && typeof it === 'object' ? it : { title: String(it ?? '') };
          const tone = normalizeDotTone(item.status ?? item.level ?? item.tone ?? item.state);
          const title = item.title ?? item.name ?? item.label ?? item.id ?? '条目';
          const sub = item.subtitle ?? item.detail ?? item.summary ?? item.meta ?? '';
          const right = item.value ?? item.badge ?? item.statusLabel ?? item.status ?? '';
          return `
            <div class="hbw-status-row">
              <div class="hbw-status-left">
                <span class="pulse-dot ${tone}" aria-hidden="true"></span>
                <div style="min-width:0;flex:1;">
                  <div class="hbw-status-title">${esc(title)}</div>
                  ${sub ? `<div class="hbw-status-sub">${esc(sub)}</div>` : ''}
                </div>
              </div>
              ${right !== '' && right !== null && right !== undefined ? `<span class="hbw-status-right">${esc(right)}</span>` : ''}
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderQuickLinksBody(widget, data, esc) {
  const rawLinks = Array.isArray(data)
    ? data
    : Array.isArray(data?.links)
      ? data.links
      : Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.services)
          ? data.services
          : [];

  if (!rawLinks.length) {
    return `<div class="muted" style="font-size:12px;padding:10px 4px;">暂无快捷入口</div>`;
  }

  return `
    <div class="hbw-links-grid">
      ${rawLinks
        .slice(0, 12)
        .map((lk) => {
          const item = lk && typeof lk === 'object' ? lk : {};
          const name = item.name ?? item.label ?? item.title ?? '链接';
          const desc = item.description ?? item.subtitle ?? item.host ?? '';
          const href = safeUrl(item.href ?? item.url ?? '', { allowRelative: true });
          const iconSrc = safeUrl(item.icon ?? '', { allowRelative: true });
          const targetView = String(item.view ?? item.targetView ?? '').trim();
          const initials = String(name).slice(0, 2);
          const iconHtml = iconSrc
            ? `<img src="${esc(iconSrc)}" alt="${esc(name)}" loading="lazy" />`
            : `<span>${esc(item.emoji || initials)}</span>`;

          if (targetView) {
            return `
              <button type="button" class="hbw-link-tile" data-hbw-nav="${esc(targetView)}" title="${esc(name)}">
                <span class="hbw-link-ico">${iconHtml}</span>
                <span class="hbw-link-meta" style="text-align:left;">
                  <span class="hbw-link-name" style="display:block;">${esc(name)}</span>
                  ${desc ? `<span class="hbw-link-desc" style="display:block;">${esc(desc)}</span>` : ''}
                </span>
              </button>
            `;
          }

          return `
            <a class="hbw-link-tile" href="${esc(href || '#')}" ${href && !href.startsWith('#') ? 'target="_blank" rel="noopener noreferrer"' : ''} title="${esc(name)}">
              <span class="hbw-link-ico">${iconHtml}</span>
              <span class="hbw-link-meta">
                <div class="hbw-link-name">${esc(name)}</div>
                ${desc ? `<div class="hbw-link-desc">${esc(desc)}</div>` : ''}
              </span>
            </a>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderSparklineChartBody(widget, data, esc) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : { points: Array.isArray(data) ? data : [] };
  const rawPts = Array.isArray(d.points)
    ? d.points
    : Array.isArray(d.series)
      ? d.series
      : Array.isArray(d.values)
        ? d.values
        : [];
  const nums = rawPts
    .map((p) => {
      if (typeof p === 'number') return p;
      if (p && typeof p === 'object') {
        return Number(p.value ?? p.y ?? p.count ?? p.bytes ?? p.total ?? 0);
      }
      return Number(p);
    })
    .filter((n) => Number.isFinite(n));

  const unit = d.unit ?? '';
  const latest = d.current ?? d.latest ?? (nums.length ? nums[nums.length - 1] : '—');
  const minVal = nums.length ? Math.min(...nums) : 0;
  const maxVal = nums.length ? Math.max(...nums) : 0;
  const gradId = `hbwGrad_${String(widget?.id || 'spark').replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const w = 280;
  const h = 68;
  const padX = 4;
  const padY = 6;
  let svgInner = `<line x1="${padX}" y1="${h - 10}" x2="${w - padX}" y2="${h - 10}" stroke="var(--text-muted)" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.5"/>`;

  if (nums.length >= 2) {
    const span = maxVal - minVal || 1;
    const coords = nums.map((v, idx) => {
      const x = padX + (idx / (nums.length - 1)) * (w - padX * 2);
      const y = h - padY - ((v - minVal) / span) * (h - padY * 2);
      return [x, y];
    });
    const linePath = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L${coords[coords.length - 1][0].toFixed(1)},${(h - padY).toFixed(1)} L${coords[0][0].toFixed(1)},${(h - padY).toFixed(1)} Z`;
    const lastPt = coords[coords.length - 1];
    svgInner = `
      <defs>
        <linearGradient id="${esc(gradId)}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      <path d="${areaPath}" fill="url(#${esc(gradId)})"/>
      <path d="${linePath}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${lastPt[0].toFixed(1)}" cy="${lastPt[1].toFixed(1)}" r="3.5" fill="var(--accent)" stroke="var(--bg-card)" stroke-width="1.6"/>
    `;
  }

  return `
    <div class="hbw-sparkline-chart">
      <div class="hbw-spark-top">
        <div class="hbw-kpi-val" style="font-size:22px;">
          <span>${esc(latest)}</span>${unit ? `<span class="hbw-kpi-unit">${esc(unit)}</span>` : ''}
        </div>
        ${d.subtitle ? `<span class="muted" style="font-size:11.5px;">${esc(d.subtitle)}</span>` : ''}
      </div>
      <svg class="hbw-spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
        ${svgInner}
      </svg>
      <div class="hbw-spark-foot">
        <span>MIN ${esc(nums.length ? minVal : '—')}${unit ? ` ${esc(unit)}` : ''}</span>
        <span>${esc(d.rangeLabel || `${nums.length} 采样点`)}</span>
        <span>MAX ${esc(nums.length ? maxVal : '—')}${unit ? ` ${esc(unit)}` : ''}</span>
      </div>
    </div>
  `;
}

function renderActionPanelBody(widget, data, esc) {
  const d = data && typeof data === 'object' ? data : {};
  const desc = d.description ?? d.summary ?? widget?.description ?? '';
  const actions = Array.isArray(d.actions)
    ? d.actions
    : Array.isArray(widget?.defaultProps?.actions)
      ? widget.defaultProps.actions
      : [];

  return `
    <div class="hbw-action-panel">
      ${desc ? `<div class="hbw-action-desc">${esc(desc)}</div>` : ''}
      ${
        actions.length
          ? `<div class="hbw-action-btns">
              ${actions
                .slice(0, 8)
                .map((act, idx) => {
                  const tone = String(act?.tone || '').toLowerCase();
                  const btnCls =
                    tone === 'primary' || tone === 'blue'
                      ? 'btn-primary'
                      : tone === 'danger'
                        ? 'btn-danger'
                        : 'btn-tonal';
                  const href = safeUrl(act?.url || act?.href || '', { allowRelative: true });
                  const view = String(act?.view || '').trim();
                  const toolName = String(act?.toolName || '').trim();
                  const label = act?.label || act?.title || `操作 ${idx + 1}`;
                  if (view) {
                    return `<button type="button" class="btn ${btnCls} btn-sm" data-hbw-nav="${esc(view)}">${esc(label)}</button>`;
                  }
                  if (toolName) {
                    return `<button type="button" class="btn ${btnCls} btn-sm" data-hbw-tool="${esc(toolName)}" data-hbw-plugin="${esc(widget?.pluginId || '')}">${esc(label)}</button>`;
                  }
                  if (href) {
                    return `<a class="btn ${btnCls} btn-sm" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
                  }
                  return `<button type="button" class="btn ${btnCls} btn-sm" data-hbw-refresh="${esc(widget?.id || '')}">${esc(label)}</button>`;
                })
                .join('')}
            </div>`
          : `<div class="muted" style="font-size:12px;">暂未配置快捷操作</div>`
      }
    </div>
  `;
}

/**
 * Render a zero-code declarative template card HTML.
 * Supports: stat-kpi, status-list, quick-links, sparkline-chart, action-panel.
 */
export function renderTemplateCardHtml(widget, data, { esc = defaultEsc, error = '', loading = false } = {}) {
  const tpl = String(widget?.template || 'status-list').trim().toLowerCase();
  const size = ALL_SIZES.includes(String(widget?.size || '').toLowerCase()) ? String(widget.size).toLowerCase() : 'md';
  const title = widget?.title || widget?.id || '插件卡片';
  const pluginId = widget?.pluginId || '';
  const widgetId = widget?.id || '';

  let bodyHtml = '';
  if (loading) {
    bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:8px;padding:4px 0;">
        <div class="skeleton-row" style="width:45%;height:18px;border-radius:8px;"></div>
        <div class="skeleton-row" style="width:100%;height:34px;border-radius:10px;"></div>
      </div>
    `;
  } else if (error) {
    bodyHtml = `
      <div class="hbw-error-box">
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(error)}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-hbw-retry="${esc(widgetId)}" data-hbw-plugin="${esc(pluginId)}">重试</button>
      </div>
    `;
  } else if (tpl === 'stat-kpi') {
    bodyHtml = renderStatKpiBody(widget, data, esc);
  } else if (tpl === 'quick-links') {
    bodyHtml = renderQuickLinksBody(widget, data, esc);
  } else if (tpl === 'sparkline-chart') {
    bodyHtml = renderSparklineChartBody(widget, data, esc);
  } else if (tpl === 'action-panel') {
    bodyHtml = renderActionPanelBody(widget, data, esc);
  } else {
    bodyHtml = renderStatusListBody(widget, data, esc);
  }

  return `
    <section
      class="hbw-card size-${esc(size)}"
      data-hbw-widget="${esc(widgetId)}"
      data-hbw-plugin="${esc(pluginId)}"
      data-hbw-template="${esc(tpl)}"
    >
      <div class="hbw-head">
        <div class="hbw-title-wrap">
          <h3 class="hbw-title">${esc(title)}</h3>
          ${pluginId ? `<span class="pm-pill mono">${esc(pluginId)}</span>` : ''}
        </div>
        <div class="hbw-head-actions">
          ${
            widget?.refresh?.manual !== false
              ? `<button type="button" class="btn btn-ghost btn-sm" data-hbw-retry="${esc(widgetId)}" data-hbw-plugin="${esc(pluginId)}" title="刷新卡片数据" aria-label="刷新">↻</button>`
              : ''
          }
          ${
            widget?.clickTargetView
              ? `<button type="button" class="btn btn-ghost btn-sm" data-hbw-nav="${esc(widget.clickTargetView)}">查看 ›</button>`
              : ''
          }
        </div>
      </div>
      <div class="hbw-body">${bodyHtml}</div>
    </section>
  `;
}

/**
 * Open the Home Visual Layout Editor Modal.
 * Lets users toggle visibility, move cards between the 4 slots, reorder up/down,
 * pick card size (sm/md/lg/full), save via PUT /api/home-layout, or reset via DELETE /api/home-layout.
 */
export function openHomeLayoutEditor({ widgets = [], layout = {}, onSave, onReset, toast = defaultToast } = {}) {
  ensureHomeBentoStyles();

  const widgetMap = new Map();
  for (const w of Array.isArray(widgets) ? widgets : []) {
    if (!w || !w.id) continue;
    widgetMap.set(w.id, {
      id: w.id,
      title: w.title || w.id,
      pluginId: w.pluginId || 'core',
      isCore: Boolean(w.isCore),
      defaultSlot: VALID_SLOTS.has(w.slot) ? w.slot : 'main-right',
      defaultSize: ALL_SIZES.includes(w.size) ? w.size : 'md',
      allowedSizes: Array.isArray(w.allowedSizes) && w.allowedSizes.length
        ? w.allowedSizes.filter((s) => ALL_SIZES.includes(s))
        : ALL_SIZES,
      template: w.template || w.renderMode || 'native',
    });
  }

  // Initialize draft slots preserving saved order and appending any new widgets into their default slots
  const draftSlots = {
    'hero-kpi': [],
    'main-left': [],
    'main-right': [],
    'full-bottom': [],
  };
  const placed = new Set();
  const savedSlots = layout?.slots && typeof layout.slots === 'object' ? layout.slots : {};
  for (const slotMeta of HOME_BENTO_SLOTS) {
    const arr = Array.isArray(savedSlots[slotMeta.id]) ? savedSlots[slotMeta.id] : [];
    for (const wid of arr) {
      if (widgetMap.has(wid) && !placed.has(wid)) {
        draftSlots[slotMeta.id].push(wid);
        placed.add(wid);
      }
    }
  }
  for (const [wid, meta] of widgetMap.entries()) {
    if (!placed.has(wid)) {
      draftSlots[meta.defaultSlot].push(wid);
      placed.add(wid);
    }
  }

  const hiddenSet = new Set(Array.isArray(layout?.hiddenWidgets) ? layout.hiddenWidgets : []);
  const draftSizes = { ...(layout?.widgetSizes && typeof layout.widgetSizes === 'object' ? layout.widgetSizes : {}) };
  const draftProps = { ...(layout?.widgetProps && typeof layout.widgetProps === 'object' ? layout.widgetProps : {}) };

  let busy = false;

  openModal({
    title: '编辑首页布局',
    subtitle: '自由开关卡片显示、跨 4 槽位编排顺序并调整尺寸，停用插件的卡片将自动隐藏',
    width: 760,
    contentHtml: `<div id="hleModalContainer" class="hle-root"></div>`,
    onMount(bodyEl, { close }) {
      const container = bodyEl.querySelector('#hleModalContainer');
      if (!container) return;

      function renderEditor() {
        container.innerHTML = `
          <p class="hle-intro">
            提示：关闭某张卡片或停用对应插件时，首页 Bento 网格会自动重排且不留空洞。
          </p>
          ${HOME_BENTO_SLOTS.map((slot) => {
            const ids = draftSlots[slot.id] || [];
            return `
              <div class="hle-slot-section" data-hle-slot="${defaultEsc(slot.id)}">
                <div class="hle-slot-head">
                  <span class="hle-slot-title">${defaultEsc(slot.label)}</span>
                  <span class="muted" style="font-size:11px;">${defaultEsc(slot.desc)}</span>
                </div>
                ${
                  ids.length
                    ? ids
                        .map((wid, idx) => {
                          const meta = widgetMap.get(wid);
                          if (!meta) return '';
                          const isHidden = hiddenSet.has(wid);
                          const curSize = draftSizes[wid] || meta.defaultSize;
                          const sizes = meta.allowedSizes.length ? meta.allowedSizes : ALL_SIZES;
                          return `
                            <div class="hle-card-row ${isHidden ? 'is-hidden' : ''}" data-hle-wid="${defaultEsc(wid)}">
                              <div class="hle-card-info">
                                <label class="pm-switch" title="${isHidden ? '点击在首页显示' : '点击从首页隐藏'}">
                                  <input type="checkbox" data-hle-visible="${defaultEsc(wid)}" ${!isHidden ? 'checked' : ''} />
                                  <span class="pm-switch-track"></span>
                                </label>
                                <div style="min-width:0;">
                                  <div class="hle-card-name">${defaultEsc(meta.title)}</div>
                                  <div class="hle-card-meta mono">
                                    ${defaultEsc(meta.pluginId)} · ${defaultEsc(meta.template)}
                                  </div>
                                </div>
                              </div>
                              <div class="hle-card-ctrls">
                                <select class="hle-slot-select" data-hle-move-slot="${defaultEsc(wid)}" aria-label="切换槽位">
                                  ${HOME_BENTO_SLOTS.map(
                                    (opt) =>
                                      `<option value="${defaultEsc(opt.id)}" ${opt.id === slot.id ? 'selected' : ''}>${defaultEsc(opt.shortLabel || opt.label)}</option>`
                                  ).join('')}
                                </select>
                                <div class="hle-size-group" role="group" aria-label="卡片尺寸">
                                  ${sizes
                                    .map(
                                      (sz) => `
                                      <button
                                        type="button"
                                        class="hle-size-btn ${curSize === sz ? 'active' : ''}"
                                        data-hle-size-wid="${defaultEsc(wid)}"
                                        data-hle-size-val="${defaultEsc(sz)}"
                                        title="${defaultEsc(SIZE_META[sz]?.label || sz)}（${defaultEsc(SIZE_META[sz]?.colSpan || 4)}格）"
                                      >${defaultEsc(SIZE_META[sz]?.label || sz)}</button>
                                    `
                                    )
                                    .join('')}
                                </div>
                                <button
                                  type="button"
                                  class="hle-move-btn"
                                  data-hle-up="${defaultEsc(wid)}"
                                  data-hle-slot-id="${defaultEsc(slot.id)}"
                                  ${idx === 0 ? 'disabled' : ''}
                                  title="上移"
                                  aria-label="上移"
                                >↑</button>
                                <button
                                  type="button"
                                  class="hle-move-btn"
                                  data-hle-down="${defaultEsc(wid)}"
                                  data-hle-slot-id="${defaultEsc(slot.id)}"
                                  ${idx === ids.length - 1 ? 'disabled' : ''}
                                  title="下移"
                                  aria-label="下移"
                                >↓</button>
                              </div>
                            </div>
                          `;
                        })
                        .join('')
                    : `<div class="hle-slot-empty">此槽位暂无卡片，可在下方切换槽位移入</div>`
                }
              </div>
            `;
          }).join('')}

          <div class="pm-form-footer">
            <button type="button" class="btn btn-ghost btn-sm" id="btnHleReset" ${busy ? 'disabled' : ''}>恢复默认布局</button>
            <div class="pm-form-footer-right">
              <button type="button" class="btn btn-tonal btn-sm" id="btnHleCancel" ${busy ? 'disabled' : ''}>取消</button>
              <button type="button" class="btn btn-primary btn-sm" id="btnHleSave" ${busy ? 'disabled' : ''}>${busy ? '保存中…' : '保存首页布局'}</button>
            </div>
          </div>
        `;

        // Bind events
        container.querySelectorAll('[data-hle-visible]').forEach((chk) => {
          chk.addEventListener('change', () => {
            const wid = chk.getAttribute('data-hle-visible');
            if (!wid) return;
            if (chk.checked) hiddenSet.delete(wid);
            else hiddenSet.add(wid);
            renderEditor();
          });
        });

        container.querySelectorAll('[data-hle-move-slot]').forEach((sel) => {
          sel.addEventListener('change', () => {
            const wid = sel.getAttribute('data-hle-move-slot');
            const nextSlot = sel.value;
            if (!wid || !VALID_SLOTS.has(nextSlot)) return;
            for (const s of HOME_BENTO_SLOTS) {
              draftSlots[s.id] = draftSlots[s.id].filter((id) => id !== wid);
            }
            draftSlots[nextSlot].push(wid);
            renderEditor();
          });
        });

        container.querySelectorAll('[data-hle-size-wid]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const wid = btn.getAttribute('data-hle-size-wid');
            const sz = btn.getAttribute('data-hle-size-val');
            if (!wid || !sz) return;
            draftSizes[wid] = sz;
            renderEditor();
          });
        });

        container.querySelectorAll('[data-hle-up]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const wid = btn.getAttribute('data-hle-up');
            const slotId = btn.getAttribute('data-hle-slot-id');
            const arr = draftSlots[slotId];
            if (!arr) return;
            const i = arr.indexOf(wid);
            if (i > 0) {
              [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
              renderEditor();
            }
          });
        });

        container.querySelectorAll('[data-hle-down]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const wid = btn.getAttribute('data-hle-down');
            const slotId = btn.getAttribute('data-hle-slot-id');
            const arr = draftSlots[slotId];
            if (!arr) return;
            const i = arr.indexOf(wid);
            if (i >= 0 && i < arr.length - 1) {
              [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
              renderEditor();
            }
          });
        });

        container.querySelector('#btnHleCancel')?.addEventListener('click', () => close());

        container.querySelector('#btnHleReset')?.addEventListener('click', async () => {
          if (busy) return;
          busy = true;
          renderEditor();
          try {
            if (typeof onReset === 'function') {
              await onReset();
            }
            toast('已恢复默认首页布局', 'ok');
            close();
          } catch (err) {
            busy = false;
            toast(err?.message || '重置首页布局失败', 'danger');
            renderEditor();
          }
        });

        container.querySelector('#btnHleSave')?.addEventListener('click', async () => {
          if (busy) return;
          busy = true;
          renderEditor();
          try {
            const nextLayout = {
              slots: {
                'hero-kpi': [...draftSlots['hero-kpi']],
                'main-left': [...draftSlots['main-left']],
                'main-right': [...draftSlots['main-right']],
                'full-bottom': [...draftSlots['full-bottom']],
              },
              hiddenWidgets: [...hiddenSet],
              widgetSizes: { ...draftSizes },
              widgetProps: { ...draftProps },
            };
            if (typeof onSave === 'function') {
              await onSave(nextLayout);
            }
            toast('首页布局已保存并生效', 'ok');
            close();
          } catch (err) {
            busy = false;
            toast(err?.message || '保存首页布局失败', 'danger');
            renderEditor();
          }
        });
      }

      renderEditor();
    },
  });
}

/**
 * Render the interactive Edit Overlay & Bottom-Right Resize Handle for a Home Bento card.
 */
export function renderCardEditOverlayHtml({ widgetId, title, size = 'md', rowSpan = 1, allowedSizes = ALL_SIZES } = {}) {
  const sizes = Array.isArray(allowedSizes) && allowedSizes.length
    ? allowedSizes.filter((s) => ALL_SIZES.includes(s))
    : ALL_SIZES;
  const curSize = ALL_SIZES.includes(size) ? size : 'md';
  const curRow = Number(rowSpan) >= 2 ? 2 : 1;

  return `
    <div class="home-card-edit-overlay" data-edit-overlay-for="${defaultEsc(widgetId)}">
      <span class="home-drag-handle" data-home-drag-handle="${defaultEsc(widgetId)}" title="按住拖动调整位置或跨槽位移动">
        <span aria-hidden="true">⋮⋮</span>
        <span>${defaultEsc(title || widgetId)}</span>
      </span>
      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
        <div class="home-size-chips" role="group" aria-label="快捷尺寸">
          ${sizes
            .map(
              (sz) => `
              <button
                type="button"
                class="home-size-chip ${curSize === sz ? 'active' : ''}"
                data-home-quick-size="${defaultEsc(sz)}"
                data-home-size-wid="${defaultEsc(widgetId)}"
                title="设为${defaultEsc(SIZE_META[sz]?.label || sz)}"
              >${defaultEsc(SIZE_META[sz]?.label || sz)}</button>
            `
            )
            .join('')}
        </div>
        <button
          type="button"
          class="home-size-chip ${curRow === 2 ? 'active' : ''}"
          data-home-rowspan-toggle="${defaultEsc(widgetId)}"
          title="切换卡片高度（1x / 2x 行高）"
        >${curRow}x</button>
        <button
          type="button"
          class="hle-move-btn"
          data-home-hide-card="${defaultEsc(widgetId)}"
          title="从首页隐藏此卡片（不停用插件）"
          aria-label="隐藏此卡片"
        >×</button>
      </div>
    </div>
    <button
      type="button"
      class="home-resize-handle"
      data-home-resize-handle="${defaultEsc(widgetId)}"
      title="按住拖动调整卡片大小"
      aria-label="拖动调整卡片大小"
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>
    </button>
  `;
}

/**
 * Open the Plugin Card Picker Drawer ("选择展示卡片") grouped by plugin.
 * Lets users show/hide individual Home cards without disabling the underlying plugin.
 */
export function openPluginCardPicker({
  widgets = [],
  hiddenWidgets = [],
  onToggleWidget,
  onBatchApply,
  toast = defaultToast,
} = {}) {
  ensureHomeBentoStyles();

  const hiddenSet = new Set(Array.isArray(hiddenWidgets) ? hiddenWidgets : []);
  let query = '';
  let saving = false;

  const grouped = new Map();
  for (const w of Array.isArray(widgets) ? widgets : []) {
    if (!w || !w.id) continue;
    const pid = w.pluginId || 'core';
    if (!grouped.has(pid)) {
      grouped.set(pid, {
        pluginId: pid,
        pluginName: w.pluginName || (pid === 'core' ? '核心基础卡片' : pid),
        items: [],
      });
    }
    grouped.get(pid).items.push(w);
  }

  openDrawer({
    title: '选择首页展示卡片',
    subtitle: '按插件分组开关首页卡片展示；隐藏卡片不会停用插件本身',
    width: 520,
    contentHtml: `<div id="homeCardPickerHost"></div>`,
    onMount(bodyEl, { close }) {
      const host = bodyEl.querySelector('#homeCardPickerHost');
      if (!host) return;

      function renderPicker() {
        const q = query.trim().toLowerCase();
        const groups = [...grouped.values()]
          .map((g) => ({
            ...g,
            items: q
              ? g.items.filter(
                  (it) =>
                    String(it.title || '').toLowerCase().includes(q) ||
                    String(it.id || '').toLowerCase().includes(q) ||
                    String(g.pluginName || '').toLowerCase().includes(q) ||
                    String(g.pluginId || '').toLowerCase().includes(q)
                )
              : g.items,
          }))
          .filter((g) => g.items.length > 0);

        const totalCount = widgets.length;
        const visibleCount = widgets.filter((w) => w && !hiddenSet.has(w.id)).length;

        host.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
            <div class="pm-search-wrap" style="flex:1;min-width:180px;">
              <span class="pm-search-ico" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              </span>
              <input type="text" class="pm-search-input" id="pickerSearchInput" placeholder="搜索插件或卡片名称…" value="${defaultEsc(query)}" />
            </div>
            <span class="pm-stat-chip">已显示 <strong>${visibleCount}/${totalCount}</strong></span>
          </div>

          <div style="display:flex;flex-direction:column;gap:10px;">
            ${
              groups.length
                ? groups
                    .map(
                      (g) => `
                  <div class="pm-section" style="margin-bottom:0;">
                    <div class="pm-section-head">
                      <h4 class="pm-section-title">${defaultEsc(g.pluginName)}</h4>
                      <span class="pm-pill mono">${defaultEsc(g.pluginId)}</span>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:7px;">
                      ${g.items
                        .map((w) => {
                          const visible = !hiddenSet.has(w.id);
                          return `
                            <div class="hle-card-row ${visible ? '' : 'is-hidden'}">
                              <div style="min-width:0;flex:1;">
                                <div class="hle-card-name">${defaultEsc(w.title || w.id)}</div>
                                <div class="hle-card-meta">
                                  ${defaultEsc(w.description || `槽位：${SLOT_LABEL_MAP.get(w.slot || 'main-right') || w.slot || '主栏右侧'}`)}
                                </div>
                              </div>
                              <label class="pm-switch" title="${visible ? '在首页显示' : '已隐藏'}">
                                <input type="checkbox" data-picker-toggle="${defaultEsc(w.id)}" ${visible ? 'checked' : ''} ${saving ? 'disabled' : ''} />
                                <span class="pm-switch-track"></span>
                              </label>
                            </div>
                          `;
                        })
                        .join('')}
                    </div>
                  </div>
                `
                    )
                    .join('')
                : `<div class="hle-slot-empty">未找到匹配的卡片</div>`
            }
          </div>

          <div class="pm-form-footer" style="margin-top:16px;">
            <button type="button" class="btn btn-ghost btn-sm" id="btnPickerShowAll" ${saving ? 'disabled' : ''}>全部显示</button>
            <div class="pm-form-footer-right">
              <button type="button" class="btn btn-primary btn-sm" id="btnPickerDone">完成</button>
            </div>
          </div>
        `;

        const searchEl = host.querySelector('#pickerSearchInput');
        searchEl?.addEventListener('input', (e) => {
          query = e.target.value;
          const pos = e.target.selectionStart;
          renderPicker();
          const nextInput = host.querySelector('#pickerSearchInput');
          if (nextInput) {
            nextInput.focus();
            try {
              nextInput.setSelectionRange(pos, pos);
            } catch {}
          }
        });

        host.querySelectorAll('[data-picker-toggle]').forEach((chk) => {
          chk.addEventListener('change', async () => {
            const wid = chk.getAttribute('data-picker-toggle');
            if (!wid) return;
            const visible = Boolean(chk.checked);
            if (visible) hiddenSet.delete(wid);
            else hiddenSet.add(wid);
            try {
              if (typeof onToggleWidget === 'function') {
                await onToggleWidget(wid, visible, [...hiddenSet]);
              }
            } catch (err) {
              toast(err?.message || '更新卡片显示状态失败', 'danger');
            }
            renderPicker();
          });
        });

        host.querySelector('#btnPickerShowAll')?.addEventListener('click', async () => {
          if (saving) return;
          saving = true;
          hiddenSet.clear();
          renderPicker();
          try {
            if (typeof onBatchApply === 'function') {
              await onBatchApply([]);
            }
            toast('已恢复全部卡片显示', 'ok');
          } catch (err) {
            toast(err?.message || '更新失败', 'danger');
          } finally {
            saving = false;
            renderPicker();
          }
        });

        host.querySelector('#btnPickerDone')?.addEventListener('click', () => close());
      }

      renderPicker();
    },
  });
}
