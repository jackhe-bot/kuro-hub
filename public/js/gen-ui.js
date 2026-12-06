/**
 * HomeNet Hub — Declarative Generative UI Renderer
 * Apple macOS Sonoma / Linear Glass Aesthetic · Light & Dark Theme Adaptive
 *
 * Exports:
 *   - renderGenUiBlocksHtml(uiBlocks, { compact = false } = {})
 *   - bindGenUiInteractions(rootEl, { onNavigate, onSendPrompt, onCopy } = {})
 *
 * Strictly CSP-safe (0 inline event handlers), 0 external chart libraries, 0 Emoji.
 */

const ICONS = {
  arrowUpRight:
    '<svg class="gui-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>',
  sparkles:
    '<svg class="gui-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/></svg>',
  copy:
    '<svg class="gui-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  check:
    '<svg class="gui-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  x:
    '<svg class="gui-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  alert:
    '<svg class="gui-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  search:
    '<svg class="gui-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  trendUp:
    '<svg class="gui-ic" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>',
  trendDown:
    '<svg class="gui-ic" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 17 13.5 8.5 8.5 13.5 2 7"/><polyline points="16 17 22 17 22 11"/></svg>',
  monitor:
    '<svg class="gui-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2.2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  terminal:
    '<svg class="gui-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  power:
    '<svg class="gui-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>',
};

const VALID_TONES = new Set(['accent', 'ok', 'warn', 'danger', 'indigo', 'teal', 'neutral']);

const CHART_PALETTE = [
  { key: 'accent', start: '#3b82f6', end: '#0ea5e9', solid: '#2563eb' },
  { key: 'indigo', start: '#6366f1', end: '#8b5cf6', solid: '#6366f1' },
  { key: 'teal', start: '#14b8a6', end: '#06b6d4', solid: '#0d9488' },
  { key: 'ok', start: '#10b981', end: '#34d399', solid: '#10b981' },
  { key: 'warn', start: '#f59e0b', end: '#fbbf24', solid: '#f59e0b' },
  { key: 'danger', start: '#ef4444', end: '#fb7185', solid: '#ef4444' },
  { key: 'slate', start: '#64748b', end: '#94a3b8', solid: '#64748b' },
];

let svgUidSeq = 0;
function nextSvgUid(prefix) {
  svgUidSeq = (svgUidSeq + 1) % 1000000;
  return `${prefix}_${svgUidSeq}_${Math.random().toString(36).slice(2, 6)}`;
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normTone(raw, fallback = 'neutral') {
  const t = String(raw || '').trim().toLowerCase();
  if (VALID_TONES.has(t)) return t;
  if (t === 'success' || t === 'green' || t === 'good' || t === 'positive') return 'ok';
  if (t === 'warning' || t === 'amber' || t === 'yellow') return 'warn';
  if (t === 'error' || t === 'red' || t === 'critical' || t === 'negative') return 'danger';
  if (t === 'blue' || t === 'primary' || t === 'info') return 'accent';
  if (t === 'purple' || t === 'violet') return 'indigo';
  if (t === 'cyan') return 'teal';
  return fallback;
}

function paletteForTone(tone, idx = 0) {
  const t = normTone(tone, '');
  if (t) {
    const found = CHART_PALETTE.find((p) => p.key === t);
    if (found) return found;
  }
  return CHART_PALETTE[idx % CHART_PALETTE.length];
}

function fmtCompactNum(val, unit = '') {
  const n = Number(val);
  if (!Number.isFinite(n)) return `${val ?? '—'}${unit ? ` ${unit}` : ''}`;
  let s;
  if (Math.abs(n) >= 1000000) s = `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  else if (Math.abs(n) >= 10000) s = `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  else if (Number.isInteger(n)) s = String(n);
  else s = n.toFixed(Math.abs(n) < 10 ? 2 : 1).replace(/\.?0+$/, '');
  return unit ? `${s}${unit.startsWith('%') ? '' : ' '}${unit}` : s;
}

function inferStatusTone(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/^(在线|运行中|正常|健康|已连接|已完成|成功|已启用|启用|已同步|通过|ok|online|running|healthy|active|connected|done|completed|passed|success|synced)$/.test(s)) {
    return 'ok';
  }
  if (/^(告警|警告|待审批|待处理|进行中|降级|即将到期|偏高|注意|warn|warning|pending|degraded|in_progress|paused|expiring)$/.test(s)) {
    return 'warn';
  }
  if (/^(离线|异常|错误|失败|危险|已熔断|已停止|已关机|阻断|停用|已过期|超额|offline|error|failed|danger|critical|stopped|exhausted|blocked|expired|down)$/.test(s)) {
    return 'danger';
  }
  if (/^(演示|演示模式|维护|同步中|demo|syncing|maintenance|beta)$/.test(s)) {
    return 'indigo';
  }
  return null;
}

function renderInlineHashLabels(rawText) {
  const str = String(rawText ?? '');
  if (!str) return '';
  const re = /(^|[\s,，。；;、()（）【】「」])#([0-9]+|[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})(?=$|[\s,，。；;、()（）【】「」!?！？])/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    const token = m[2];
    if (/^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(token) && /[a-fA-F]/.test(token)) {
      continue;
    }
    out += esc(str.slice(last, m.index));
    out += esc(m[1]);
    const isNum = /^\d+$/.test(token);
    out += `<span class="hn-hash-label ${isNum ? 'is-id' : 'is-tag'} is-sm"><span class="hn-hash-mark">#</span>${esc(token)}</span>`;
    last = m.index + m[0].length;
  }
  out += esc(str.slice(last));
  return out;
}

function normalizeAction(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const label = String(raw.label || raw.text || raw.title || '').trim();
  if (!label) return null;
  const kindRaw = String(raw.kind || raw.action || raw.type || '').trim().toLowerCase();
  const actionId = String(raw.actionId || raw.clientActionId || '').trim().toLowerCase();

  if (kindRaw === 'client_action' || kindRaw === 'client-action' || actionId) {
    if (!actionId) return null;
    const rawRisk = String(raw.riskLevel || raw.risk || (actionId === 'pve.guest_power' ? 'high' : 'low'))
      .trim()
      .toLowerCase();
    const riskLevel = actionId === 'pve.guest_power'
      ? 'high'
      : ['low', 'medium', 'high'].includes(rawRisk)
        ? rawRisk
        : 'low';
    const requiresConfirm = Boolean(raw.requiresConfirm) || riskLevel === 'high';
    const autoRun = Boolean(raw.autoRun) && riskLevel === 'low' && !requiresConfirm;
    const params = raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params) ? { ...raw.params } : {};
    const fallbackParamKeys = ['hostId', 'node', 'type', 'vmid', 'name', 'view', 'tab', 'targetId', 'query', 'powerAction'];
    for (const k of fallbackParamKeys) {
      if (params[k] === undefined && raw[k] !== undefined && raw[k] !== null && raw[k] !== '') {
        params[k] = raw[k];
      }
    }
    const explicitVariant = String(raw.variant || raw.style || raw.tone || '').trim().toLowerCase();
    const variant = requiresConfirm
      ? explicitVariant === 'ghost'
        ? 'danger'
        : explicitVariant || 'danger'
      : explicitVariant === 'blue' || explicitVariant === 'accent' || explicitVariant === 'primary'
        ? 'primary'
        : explicitVariant || (actionId === 'pve.open_vnc' || actionId === 'pve.open_terminal' ? 'primary' : 'tonal');

    return {
      label,
      type: 'client_action',
      actionId,
      params,
      riskLevel,
      requiresConfirm,
      autoRun,
      confirmText: String(raw.confirmText || raw.impact || raw.description || '').trim(),
      variant,
    };
  }

  const view = String(raw.view || raw.target || raw.route || '').trim();
  const prompt = String(raw.prompt || raw.message || raw.query || '').trim();
  const value = String(raw.value ?? raw.copy ?? raw.textToCopy ?? '').trim();

  let actionType = kindRaw;
  if (!actionType) {
    if (view) actionType = 'navigate';
    else if (prompt) actionType = 'prompt';
    else if (value) actionType = 'copy';
    else actionType = 'prompt';
  }
  if (actionType === 'nav' || actionType === 'route' || actionType === 'open') actionType = 'navigate';
  if (actionType === 'ask' || actionType === 'send' || actionType === 'followup') actionType = 'prompt';

  return {
    label,
    type: actionType,
    view,
    prompt: prompt || (actionType === 'prompt' ? label : ''),
    value: value || (actionType === 'copy' ? label : ''),
    variant: String(raw.variant || raw.style || raw.tone || (raw.primary ? 'primary' : 'tonal')).toLowerCase(),
  };
}

function clientActionIcon(actionId) {
  if (actionId === 'pve.open_vnc') return ICONS.monitor;
  if (actionId === 'pve.open_terminal') return ICONS.terminal;
  if (actionId === 'pve.guest_power') return ICONS.power;
  if (actionId === 'view.navigate_target') return ICONS.arrowUpRight;
  return ICONS.sparkles;
}

function renderActionButtonHtml(rawAction, { small = false } = {}) {
  const act = normalizeAction(rawAction);
  if (!act) return '';
  const variantCls =
    act.variant === 'primary' || act.variant === 'accent' || act.variant === 'blue'
      ? 'is-primary'
      : act.variant === 'danger'
        ? 'is-danger'
        : act.variant === 'ghost'
          ? 'is-ghost'
          : 'is-tonal';

  if (act.type === 'client_action') {
    const isHighRisk = act.riskLevel === 'high' || act.requiresConfirm;
    const payload = {
      kind: 'client_action',
      actionId: act.actionId,
      label: act.label,
      params: act.params || {},
      riskLevel: act.riskLevel,
      requiresConfirm: act.requiresConfirm,
      autoRun: act.autoRun,
      ...(act.confirmText ? { confirmText: act.confirmText } : {}),
    };
    const attrs = [
      'type="button"',
      `class="gui-action-btn ${variantCls}${small ? ' is-sm' : ''} is-client-action${isHighRisk ? ' is-high-risk' : ''}"`,
      'data-genui-action="client_action"',
      `data-genui-action-id="${esc(act.actionId)}"`,
      `data-genui-risk="${esc(act.riskLevel)}"`,
      `data-genui-autorun="${act.autoRun ? '1' : '0'}"`,
      `data-genui-label="${esc(act.label)}"`,
      `data-genui-client-action="${esc(JSON.stringify(payload))}"`,
    ];
    const riskBadge = isHighRisk ? '<span class="gui-action-risk-badge">需确认</span>' : '';
    return `<button ${attrs.join(' ')}>${clientActionIcon(act.actionId)}<span class="gui-action-label">${esc(act.label)}</span>${riskBadge}</button>`;
  }

  const icon =
    act.type === 'navigate'
      ? ICONS.arrowUpRight
      : act.type === 'copy'
        ? ICONS.copy
        : ICONS.sparkles;

  const attrs = [
    `type="button"`,
    `class="gui-action-btn ${variantCls}${small ? ' is-sm' : ''}"`,
    `data-genui-action="${esc(act.type)}"`,
    `data-genui-label="${esc(act.label)}"`,
  ];
  if (act.view) attrs.push(`data-genui-view="${esc(act.view)}"`);
  if (act.prompt) attrs.push(`data-genui-prompt="${esc(act.prompt)}"`);
  if (act.value) attrs.push(`data-genui-value="${esc(act.value)}"`);

  return `<button ${attrs.join(' ')}>${icon}<span class="gui-action-label">${esc(act.label)}</span></button>`;
}

function renderBlockHeaderHtml(block) {
  const title = String(block.title || block.heading || '').trim();
  const badge = String(block.badge || block.tag || '').trim();
  const badgeTone = normTone(block.badgeTone || block.tone, 'accent');
  const headerAction = normalizeAction(block.action || block.headerAction);
  if (!title && !badge && !headerAction) return '';

  return `
    <header class="gui-head">
      <div class="gui-head-left">
        ${title ? `<h4 class="gui-title">${renderInlineHashLabels(title)}</h4>` : ''}
        ${badge ? `<span class="gui-pill tone-${badgeTone}">${esc(badge)}</span>` : ''}
      </div>
      ${headerAction ? `<div class="gui-head-right">${renderActionButtonHtml(headerAction, { small: true })}</div>` : ''}
    </header>
  `;
}

/* ============================================================================
 * 1. Metrics Block (2–4 Col Glass KPI Grid)
 * ============================================================================ */
function renderMetricsBlock(block, compact) {
  const rawItems = Array.isArray(block.items)
    ? block.items
    : Array.isArray(block.metrics)
      ? block.metrics
      : Array.isArray(block.cards)
        ? block.cards
        : [];
  if (!rawItems.length) return '';

  const cols = compact ? Math.min(2, rawItems.length) : Math.min(4, Math.max(2, rawItems.length));

  const cardsHtml = rawItems
    .map((item) => {
      if (!item || typeof item !== 'object') return '';
      const label = String(item.label || item.name || item.title || '').trim();
      const value = item.value ?? item.val ?? '—';
      const unit = String(item.unit || '').trim();
      const delta = String(item.delta || item.change || '').trim();
      const detail = String(item.detail || item.sub || item.note || item.hint || '').trim();
      const tone = normTone(item.tone || item.status, 'accent');
      const act = normalizeAction(item.action);

      let deltaTone = normTone(item.deltaTone || item.trend, '');
      let deltaIcon = '';
      if (delta) {
        const isPos = /^\+/.test(delta) || item.trend === 'up';
        const isNeg = /^-/.test(delta) || item.trend === 'down';
        if (!deltaTone) deltaTone = isPos ? 'ok' : isNeg ? 'danger' : 'neutral';
        if (isPos) deltaIcon = ICONS.trendUp;
        else if (isNeg) deltaIcon = ICONS.trendDown;
      }

      const tag = act ? 'button' : 'div';
      const clickAttrs = act
        ? `type="button" data-genui-action="${esc(act.type)}" data-genui-label="${esc(act.label)}"${act.view ? ` data-genui-view="${esc(act.view)}"` : ''}${act.prompt ? ` data-genui-prompt="${esc(act.prompt)}"` : ''}${act.value ? ` data-genui-value="${esc(act.value)}"` : ''}`
        : '';

      return `
        <${tag} class="gui-metric-tile tone-${tone}${act ? ' is-clickable' : ''}" ${clickAttrs}>
          <span class="gui-metric-bar" aria-hidden="true"></span>
          <div class="gui-metric-top">
            <span class="gui-metric-label">${renderInlineHashLabels(label)}</span>
            ${delta ? `<span class="gui-delta tone-${deltaTone}">${deltaIcon}<span>${esc(delta)}</span></span>` : ''}
          </div>
          <div class="gui-metric-val-row">
            <span class="gui-metric-val">${esc(value)}</span>
            ${unit ? `<span class="gui-metric-unit">${esc(unit)}</span>` : ''}
          </div>
          ${detail ? `<div class="gui-metric-detail">${renderInlineHashLabels(detail)}</div>` : ''}
        </${tag}>
      `;
    })
    .filter(Boolean)
    .join('');

  if (!cardsHtml) return '';
  return `
    <section class="gui-block gui-block-metrics" data-genui-type="metrics">
      ${renderBlockHeaderHtml(block)}
      <div class="gui-metrics-grid" data-cols="${cols}">${cardsHtml}</div>
    </section>
  `;
}

/* ============================================================================
 * 2. Chart Block (Pure Vector SVG: Bar / Line / Donut)
 * ============================================================================ */
function normalizeChartSeries(block) {
  const raw = Array.isArray(block.data)
    ? block.data
    : Array.isArray(block.series)
      ? block.series
      : Array.isArray(block.items)
        ? block.items
        : Array.isArray(block.points)
          ? block.points
          : [];
  return raw
    .map((d, idx) => {
      if (typeof d === 'number') {
        return { label: `#${idx + 1}`, value: d, tone: '' };
      }
      if (!d || typeof d !== 'object') return null;
      const val = Number(d.value ?? d.y ?? d.count ?? d.pct ?? d.amount ?? 0);
      if (!Number.isFinite(val)) return null;
      return {
        label: String(d.label ?? d.name ?? d.x ?? `#${idx + 1}`).trim(),
        value: val,
        displayValue: d.displayValue != null ? String(d.displayValue) : '',
        tone: String(d.tone || d.color || ''),
      };
    })
    .filter(Boolean);
}

function renderBarChartSvg(items, unit, block, compact) {
  const maxVal = Math.max(0.0001, ...items.map((d) => Math.max(0, d.value)));
  const longestLabel = Math.max(...items.map((d) => d.label.length), 0);
  const orientation = String(block.orientation || '').toLowerCase();
  const useVertical =
    orientation === 'vertical' ||
    (orientation !== 'horizontal' && !compact && items.length <= 7 && longestLabel <= 8);

  const uid = nextSvgUid('gbar');

  if (useVertical) {
    const W = 540;
    const H = 200;
    const padL = 18;
    const padR = 18;
    const padT = 26;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = plotW / items.length;
    const barW = Math.min(44, Math.max(16, step * 0.54));

    const defs = items
      .map((d, i) => {
        const pal = paletteForTone(d.tone || block.tone, i);
        return `<linearGradient id="${uid}_${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${pal.start}"/><stop offset="100%" stop-color="${pal.end}" stop-opacity="0.82"/></linearGradient>`;
      })
      .join('');

    const gridLines = [0, 0.5, 1]
      .map((ratio) => {
        const y = (padT + plotH * (1 - ratio)).toFixed(1);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="gui-svg-grid" />`;
      })
      .join('');

    const bars = items
      .map((d, i) => {
        const ratio = Math.max(0, d.value) / maxVal;
        const bh = Math.max(4, ratio * plotH);
        const cx = padL + step * i + step / 2;
        const x = cx - barW / 2;
        const y = padT + plotH - bh;
        const valStr = d.displayValue || fmtCompactNum(d.value, unit);
        const shortLbl = d.label.length > 10 ? `${d.label.slice(0, 9)}…` : d.label;
        return `
          <g class="gui-svg-bar-group">
            <title>${esc(d.label)}: ${esc(valStr)}</title>
            <rect x="${x.toFixed(1)}" y="${padT}" width="${barW.toFixed(1)}" height="${plotH}" rx="7" class="gui-svg-track" />
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="7" fill="url(#${uid}_${i})" class="gui-svg-bar" />
            <text x="${cx.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" class="gui-svg-val">${esc(valStr)}</text>
            <text x="${cx.toFixed(1)}" y="${(H - 12).toFixed(1)}" text-anchor="middle" class="gui-svg-lbl">${esc(shortLbl)}</text>
          </g>
        `;
      })
      .join('');

    return `
      <div class="gui-chart-svg-wrap">
        <svg class="gui-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(block.title || '柱状图')}">
          <defs>${defs}</defs>
          ${gridLines}
          ${bars}
        </svg>
      </div>
    `;
  }

  // Horizontal crisp vector bar chart (ultra readable in both wide & compact layouts)
  const W = compact ? 380 : 540;
  const rowH = 30;
  const padT = 8;
  const padB = 6;
  const H = padT + items.length * rowH + padB;
  const labelW = compact ? 96 : 128;
  const valW = compact ? 64 : 78;
  const trackX = labelW + 10;
  const trackW = Math.max(80, W - trackX - valW - 10);

  const defs = items
    .map((d, i) => {
      const pal = paletteForTone(d.tone || block.tone, i);
      return `<linearGradient id="${uid}_${i}" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${pal.start}"/><stop offset="100%" stop-color="${pal.end}"/></linearGradient>`;
    })
    .join('');

  const rows = items
    .map((d, i) => {
      const ratio = Math.max(0, d.value) / maxVal;
      const bw = Math.max(6, ratio * trackW);
      const y = padT + i * rowH;
      const midY = y + rowH / 2;
      const barH = 12;
      const barY = midY - barH / 2;
      const valStr = d.displayValue || fmtCompactNum(d.value, unit);
      const maxChars = compact ? 11 : 15;
      const shortLbl = d.label.length > maxChars ? `${d.label.slice(0, maxChars - 1)}…` : d.label;
      return `
        <g class="gui-svg-bar-group">
          <title>${esc(d.label)}: ${esc(valStr)}</title>
          <text x="${labelW}" y="${(midY + 4).toFixed(1)}" text-anchor="end" class="gui-svg-lbl">${esc(shortLbl)}</text>
          <rect x="${trackX}" y="${barY.toFixed(1)}" width="${trackW}" height="${barH}" rx="6" class="gui-svg-track" />
          <rect x="${trackX}" y="${barY.toFixed(1)}" width="${bw.toFixed(1)}" height="${barH}" rx="6" fill="url(#${uid}_${i})" class="gui-svg-bar" />
          <text x="${(W - 4).toFixed(1)}" y="${(midY + 4).toFixed(1)}" text-anchor="end" class="gui-svg-val">${esc(valStr)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="gui-chart-svg-wrap">
      <svg class="gui-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(block.title || '柱状图')}">
        <defs>${defs}</defs>
        ${rows}
      </svg>
    </div>
  `;
}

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

function renderLineChartSvg(items, unit, block, compact) {
  const W = compact ? 380 : 540;
  const H = compact ? 168 : 196;
  const padL = 38;
  const padR = 18;
  const padT = 22;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = items.map((d) => d.value);
  const minRaw = Math.min(...vals);
  const maxRaw = Math.max(...vals);
  const minVal = minRaw > 0 && minRaw / Math.max(1, maxRaw) < 0.35 ? 0 : minRaw * 0.92;
  const maxVal = maxRaw === minVal ? minVal + 1 : maxRaw * 1.08;
  const span = maxVal - minVal;

  const pal = paletteForTone(block.tone, 0);
  const uid = nextSvgUid('gline');

  const pts = items.map((d, i) => {
    const x = items.length === 1 ? padL + plotW / 2 : padL + (i / (items.length - 1)) * plotW;
    const y = padT + plotH - ((d.value - minVal) / span) * plotH;
    return { ...d, x, y };
  });

  const linePath = buildSmoothPath(pts);
  const areaPath =
    pts.length > 1
      ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = padT + plotH * (1 - ratio);
      const tickVal = minVal + span * ratio;
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="gui-svg-grid" />
        <text x="${(padL - 6).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="gui-svg-axis">${esc(fmtCompactNum(tickVal))}</text>
      `;
    })
    .join('');

  const showEveryLabel = pts.length <= (compact ? 5 : 7);
  const maxIdx = vals.indexOf(maxRaw);

  const dotsHtml = pts
    .map((p, i) => {
      const valStr = p.displayValue || fmtCompactNum(p.value, unit);
      const showVal = pts.length <= 6 || i === pts.length - 1 || i === maxIdx;
      const showX = showEveryLabel || i === 0 || i === pts.length - 1 || i === Math.floor(pts.length / 2);
      const shortX = p.label.length > 9 ? `${p.label.slice(0, 8)}…` : p.label;
      return `
        <g class="gui-svg-pt-group">
          <title>${esc(p.label)}: ${esc(valStr)}</title>
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.2" fill="${pal.solid}" class="gui-svg-pt" />
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2" class="gui-svg-pt-core" />
          ${showVal ? `<text x="${p.x.toFixed(1)}" y="${(p.y - 9).toFixed(1)}" text-anchor="middle" class="gui-svg-val">${esc(valStr)}</text>` : ''}
          ${showX ? `<text x="${p.x.toFixed(1)}" y="${(H - 9).toFixed(1)}" text-anchor="middle" class="gui-svg-axis">${esc(shortX)}</text>` : ''}
        </g>
      `;
    })
    .join('');

  return `
    <div class="gui-chart-svg-wrap">
      <svg class="gui-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(block.title || '趋势图')}">
        <defs>
          <linearGradient id="${uid}_fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${pal.start}" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="${pal.end}" stop-opacity="0.01"/>
          </linearGradient>
          <linearGradient id="${uid}_stroke" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="${pal.start}"/>
            <stop offset="100%" stop-color="${pal.end}"/>
          </linearGradient>
        </defs>
        ${gridLines}
        ${areaPath ? `<path d="${areaPath}" fill="url(#${uid}_fill)" />` : ''}
        <path d="${linePath}" fill="none" stroke="url(#${uid}_stroke)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
        ${dotsHtml}
      </svg>
    </div>
  `;
}

function renderDonutChartSvg(items, unit, block, compact) {
  const total = items.reduce((acc, d) => acc + Math.max(0, d.value), 0);
  const safeTotal = total > 0 ? total : 1;
  const sz = compact ? 116 : 132;
  const stroke = compact ? 15 : 17;
  const r = (sz - stroke) / 2;
  const cx = sz / 2;
  const cy = sz / 2;
  const circ = 2 * Math.PI * r;
  const gapPx = items.length > 1 ? 2.6 : 0;

  let offsetAcc = 0;
  const slices = items
    .map((d, i) => {
      const frac = Math.max(0, d.value) / safeTotal;
      const segLen = Math.max(0, frac * circ - gapPx);
      const dashOffset = -offsetAcc;
      offsetAcc += frac * circ;
      const pal = paletteForTone(d.tone, i);
      const pct = Math.round(frac * 100);
      const valStr = d.displayValue || fmtCompactNum(d.value, unit);
      return `
        <circle
          cx="${cx}" cy="${cy}" r="${r.toFixed(2)}"
          fill="none"
          stroke="${pal.solid}"
          stroke-width="${stroke}"
          stroke-dasharray="${segLen.toFixed(2)} ${(circ - segLen).toFixed(2)}"
          stroke-dashoffset="${dashOffset.toFixed(2)}"
          transform="rotate(-90 ${cx} ${cy})"
          class="gui-svg-donut-slice"
        >
          <title>${esc(d.label)}: ${esc(valStr)} (${pct}%)</title>
        </circle>
      `;
    })
    .join('');

  const centerVal = block.centerValue != null ? String(block.centerValue) : fmtCompactNum(total, unit);
  const centerLabel = String(block.centerLabel || '总计');

  const legendHtml = items
    .map((d, i) => {
      const pal = paletteForTone(d.tone, i);
      const pct = Math.round((Math.max(0, d.value) / safeTotal) * 100);
      const valStr = d.displayValue || fmtCompactNum(d.value, unit);
      return `
        <div class="gui-donut-leg-row">
          <span class="gui-donut-leg-left">
            <i class="gui-donut-dot" style="background:${pal.solid};"></i>
            <span class="gui-donut-leg-name">${renderInlineHashLabels(d.label)}</span>
          </span>
          <span class="gui-donut-leg-right">
            <span class="gui-donut-leg-val">${esc(valStr)}</span>
            <span class="gui-donut-leg-pct">${pct}%</span>
          </span>
        </div>
      `;
    })
    .join('');

  return `
    <div class="gui-donut-layout">
      <div class="gui-donut-ring-wrap">
        <svg width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}" role="img" aria-label="${esc(block.title || '占比图')}">
          <circle cx="${cx}" cy="${cy}" r="${r.toFixed(2)}" fill="none" stroke-width="${stroke}" class="gui-svg-donut-track" />
          ${slices}
        </svg>
        <div class="gui-donut-center">
          <div class="gui-donut-center-val">${esc(centerVal)}</div>
          <div class="gui-donut-center-lbl">${esc(centerLabel)}</div>
        </div>
      </div>
      <div class="gui-donut-legend">${legendHtml}</div>
    </div>
  `;
}

function renderChartBlock(block, compact) {
  const items = normalizeChartSeries(block);
  if (!items.length) return '';
  const variant = String(block.chartType || block.variant || block.mode || 'bar').trim().toLowerCase();
  const unit = String(block.unit || '').trim();

  let chartHtml = '';
  if (variant === 'line' || variant === 'area') {
    chartHtml = renderLineChartSvg(items, unit, block, compact);
  } else if (variant === 'donut' || variant === 'pie' || variant === 'ring') {
    chartHtml = renderDonutChartSvg(items, unit, block, compact);
  } else {
    chartHtml = renderBarChartSvg(items, unit, block, compact);
  }

  return `
    <section class="gui-block gui-block-chart" data-genui-type="chart" data-chart-variant="${esc(variant)}">
      ${renderBlockHeaderHtml(block)}
      ${chartHtml}
    </section>
  `;
}

/* ============================================================================
 * 3. Table Block (Interactive Filter + Auto Status Pills + Hash Labels)
 * ============================================================================ */
function renderTableBlock(block) {
  const rawCols = Array.isArray(block.columns) ? block.columns : Array.isArray(block.headers) ? block.headers : [];
  const rawRows = Array.isArray(block.rows) ? block.rows : Array.isArray(block.items) ? block.items : [];
  if (!rawCols.length && !rawRows.length) return '';

  let cols = rawCols.map((c, idx) => {
    if (typeof c === 'string') return { key: c, label: c, idx };
    return {
      key: String(c.key ?? c.field ?? c.label ?? idx),
      label: String(c.label ?? c.title ?? c.key ?? ''),
      align: String(c.align || '').toLowerCase(),
      mono: Boolean(c.mono),
      kind: String(c.kind || c.type || '').toLowerCase(),
      idx,
    };
  });

  if (!cols.length && rawRows[0] && typeof rawRows[0] === 'object' && !Array.isArray(rawRows[0])) {
    cols = Object.keys(rawRows[0]).map((k, idx) => ({ key: k, label: k, align: '', mono: false, kind: '', idx }));
  }

  const normalizedRows = rawRows.map((row) => {
    if (Array.isArray(row)) {
      return cols.map((_, idx) => row[idx] ?? '');
    }
    if (row && typeof row === 'object') {
      return cols.map((col) => row[col.key] ?? row[col.label] ?? '');
    }
    return cols.map((_, idx) => (idx === 0 ? row : ''));
  });

  // Infer numeric right-alignment when not explicitly specified
  const colAligns = cols.map((col, cIdx) => {
    if (col.align === 'right' || col.align === 'center' || col.align === 'left') return col.align;
    const sample = normalizedRows.slice(0, 6).map((r) => String(r[cIdx] ?? '').trim()).filter(Boolean);
    if (sample.length && sample.every((v) => /^[+-]?[\d,.]+\s*(%|ms|s|MB|GB|GiB|TiB|KB|B|Mbps|次|条|个|台|元)?$/i.test(v))) {
      return 'right';
    }
    return 'left';
  });

  const searchable = block.searchable === true || (block.searchable !== false && normalizedRows.length >= 4);

  const theadHtml = cols
    .map((c, i) => `<th class="align-${colAligns[i]}">${esc(c.label)}</th>`)
    .join('');

  const tbodyHtml = normalizedRows
    .map((cells) => {
      const searchText = cells.map((v) => (v && typeof v === 'object' ? v.text ?? v.label ?? '' : v)).join(' ').toLowerCase();
      const tds = cells
        .map((cellVal, cIdx) => {
          const col = cols[cIdx];
          const align = colAligns[cIdx];
          let text = '';
          let explicitTone = '';
          if (cellVal && typeof cellVal === 'object') {
            text = String(cellVal.text ?? cellVal.label ?? cellVal.value ?? '');
            explicitTone = String(cellVal.tone || cellVal.status || '');
          } else {
            text = String(cellVal ?? '');
          }

          const isStatusCol = col.kind === 'status' || /状态|status|state|健康|结果/i.test(col.label);
          const inferredTone = explicitTone ? normTone(explicitTone, 'neutral') : isStatusCol ? inferStatusTone(text) : null;
          let inner;
          if (inferredTone && text.trim()) {
            inner = `<span class="gui-status-pill tone-${inferredTone}"><span class="gui-status-dot" aria-hidden="true"></span><span>${esc(text)}</span></span>`;
          } else {
            inner = renderInlineHashLabels(text || '—');
          }
          const isMono = col.mono || align === 'right';
          return `<td class="align-${align}${isMono ? ' is-mono' : ''}">${inner}</td>`;
        })
        .join('');
      return `<tr data-genui-row="${esc(searchText)}">${tds}</tr>`;
    })
    .join('');

  return `
    <section class="gui-block gui-block-table" data-genui-type="table">
      ${renderBlockHeaderHtml(block)}
      ${
        searchable
          ? `<div class="gui-table-toolbar">
              <div class="gui-table-search">
                ${ICONS.search}
                <input type="search" data-genui-table-filter="1" placeholder="筛选表格内容…" autocomplete="off" aria-label="筛选表格内容" />
              </div>
              <span class="gui-table-count" data-genui-table-count="1">${normalizedRows.length} 条</span>
            </div>`
          : ''
      }
      <div class="gui-table-scroll">
        <table class="gui-table">
          <thead><tr>${theadHtml}</tr></thead>
          <tbody>${tbodyHtml}</tbody>
        </table>
      </div>
      <div class="gui-table-empty" data-genui-table-empty="1" hidden>无匹配记录</div>
    </section>
  `;
}

/* ============================================================================
 * 4. Comparison Block (2–3 Column Decision Cards)
 * ============================================================================ */
function renderComparisonBlock(block, compact) {
  const rawOptions = Array.isArray(block.options)
    ? block.options
    : Array.isArray(block.plans)
      ? block.plans
      : Array.isArray(block.items)
        ? block.items
        : [];
  if (!rawOptions.length) return '';

  const cols = compact ? 1 : Math.min(3, Math.max(2, rawOptions.length));

  const cardsHtml = rawOptions
    .map((opt) => {
      if (!opt || typeof opt !== 'object') return '';
      const name = String(opt.name || opt.title || '').trim();
      const rec = Boolean(opt.recommended || opt.highlight || opt.featured);
      const badge = String(opt.badge || (rec ? '推荐' : '')).trim();
      const summary = String(opt.summary || opt.subtitle || opt.desc || '').trim();
      const metrics = Array.isArray(opt.metrics)
        ? opt.metrics
        : Array.isArray(opt.specs)
          ? opt.specs
          : [];
      const pros = Array.isArray(opt.pros) ? opt.pros : [];
      const cons = Array.isArray(opt.cons) ? opt.cons : [];
      const act = normalizeAction(opt.action);

      return `
        <article class="gui-cmp-card${rec ? ' is-recommended' : ''}">
          <div class="gui-cmp-head">
            <div class="gui-cmp-title-row">
              <h5 class="gui-cmp-name">${renderInlineHashLabels(name)}</h5>
              ${badge ? `<span class="gui-pill ${rec ? 'tone-accent' : 'tone-neutral'}">${esc(badge)}</span>` : ''}
            </div>
            ${summary ? `<p class="gui-cmp-summary">${renderInlineHashLabels(summary)}</p>` : ''}
          </div>

          ${
            metrics.length
              ? `<div class="gui-cmp-metrics">
                  ${metrics
                    .map((m) => {
                      const k = typeof m === 'string' ? m : m.label ?? m.key ?? '';
                      const v = typeof m === 'string' ? '' : m.value ?? '';
                      return `<div class="gui-cmp-metric-row"><span class="gui-cmp-mk">${esc(k)}</span><span class="gui-cmp-mv">${renderInlineHashLabels(v)}</span></div>`;
                    })
                    .join('')}
                </div>`
              : ''
          }

          ${
            pros.length || cons.length
              ? `<ul class="gui-cmp-list">
                  ${pros.map((p) => `<li class="is-pro"><span class="gui-cmp-mark">${ICONS.check}</span><span>${renderInlineHashLabels(p)}</span></li>`).join('')}
                  ${cons.map((c) => `<li class="is-con"><span class="gui-cmp-mark">${ICONS.x}</span><span>${renderInlineHashLabels(c)}</span></li>`).join('')}
                </ul>`
              : ''
          }

          ${act ? `<div class="gui-cmp-foot">${renderActionButtonHtml(act, { small: true })}</div>` : ''}
        </article>
      `;
    })
    .filter(Boolean)
    .join('');

  if (!cardsHtml) return '';
  return `
    <section class="gui-block gui-block-comparison" data-genui-type="comparison">
      ${renderBlockHeaderHtml(block)}
      <div class="gui-cmp-grid" data-cols="${cols}">${cardsHtml}</div>
    </section>
  `;
}

/* ============================================================================
 * 5. Steps Block (Vertical Diagnostic / Execution Timeline)
 * ============================================================================ */
function normStepStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (['done', 'completed', 'ok', 'success', 'passed', '已完成'].includes(s)) return 'done';
  if (['active', 'running', 'in_progress', 'current', '进行中'].includes(s)) return 'active';
  if (['warn', 'warning', 'blocked', '告警', '警告'].includes(s)) return 'warn';
  if (['error', 'failed', 'danger', '失败'].includes(s)) return 'error';
  return 'pending';
}

function renderStepsBlock(block) {
  const rawSteps = Array.isArray(block.steps) ? block.steps : Array.isArray(block.items) ? block.items : [];
  if (!rawSteps.length) return '';

  const itemsHtml = rawSteps
    .map((st, idx) => {
      if (!st || typeof st !== 'object') return '';
      const status = normStepStatus(st.status || st.state);
      const title = String(st.title || st.label || st.name || `步骤 ${idx + 1}`).trim();
      const desc = String(st.description || st.desc || st.detail || st.body || '').trim();
      const owner = String(st.owner || st.role || st.agent || '').trim();
      const meta = String(st.meta || st.duration || st.time || '').trim();
      const act = normalizeAction(st.action);

      const dotInner =
        status === 'done'
          ? ICONS.check
          : status === 'warn'
            ? ICONS.alert
            : status === 'error'
              ? ICONS.x
              : status === 'active'
                ? '<span class="gui-step-pulse" aria-hidden="true"></span>'
                : `<span class="gui-step-num">${idx + 1}</span>`;

      return `
        <li class="gui-step-item is-${status}">
          <div class="gui-step-rail" aria-hidden="true">
            <span class="gui-step-dot is-${status}">${dotInner}</span>
            <span class="gui-step-line"></span>
          </div>
          <div class="gui-step-body">
            <div class="gui-step-head">
              <span class="gui-step-title">${renderInlineHashLabels(title)}</span>
              ${owner ? `<span class="gui-pill tone-indigo">${esc(owner)}</span>` : ''}
              ${meta ? `<span class="gui-step-meta">${esc(meta)}</span>` : ''}
            </div>
            ${desc ? `<div class="gui-step-desc">${renderInlineHashLabels(desc)}</div>` : ''}
            ${act ? `<div class="gui-step-action">${renderActionButtonHtml(act, { small: true })}</div>` : ''}
          </div>
        </li>
      `;
    })
    .filter(Boolean)
    .join('');

  if (!itemsHtml) return '';
  return `
    <section class="gui-block gui-block-steps" data-genui-type="steps">
      ${renderBlockHeaderHtml(block)}
      <ol class="gui-steps-list">${itemsHtml}</ol>
    </section>
  `;
}

/* ============================================================================
 * 6. KV Block (Structured 2-Column Property Panel)
 * ============================================================================ */
function renderKvBlock(block, compact) {
  let entries = [];
  const raw = block.items || block.fields || block.entries || block.pairs || block.data;
  if (Array.isArray(raw)) {
    entries = raw
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        return {
          key: String(item.key ?? item.label ?? item.name ?? '').trim(),
          value: String(item.value ?? item.val ?? '').trim(),
          mono: Boolean(item.mono),
          tone: String(item.tone || item.status || ''),
          copyable: Boolean(item.copyable),
          full: Boolean(item.full || item.wide),
        };
      })
      .filter((e) => e && e.key);
  } else if (raw && typeof raw === 'object') {
    entries = Object.entries(raw).map(([k, v]) => ({
      key: String(k),
      value: String(v ?? ''),
      mono: /^[0-9a-zA-Z.:/_-]+$/.test(String(v ?? '')),
      tone: '',
      copyable: false,
      full: false,
    }));
  }

  if (!entries.length) return '';

  const cellsHtml = entries
    .map((e) => {
      const inferredTone = e.tone ? normTone(e.tone, 'neutral') : inferStatusTone(e.value);
      const valHtml =
        inferredTone && e.value
          ? `<span class="gui-status-pill tone-${inferredTone}"><span class="gui-status-dot" aria-hidden="true"></span><span>${esc(e.value)}</span></span>`
          : `<span class="gui-kv-val${e.mono ? ' is-mono' : ''}">${renderInlineHashLabels(e.value || '—')}</span>`;
      const copyBtn =
        e.copyable && e.value
          ? `<button type="button" class="gui-kv-copy" data-genui-action="copy" data-genui-value="${esc(e.value)}" data-genui-label="复制 ${esc(e.key)}" title="复制">${ICONS.copy}</button>`
          : '';
      return `
        <div class="gui-kv-cell${e.full || e.value.length > 44 ? ' is-full' : ''}">
          <div class="gui-kv-key">${esc(e.key)}</div>
          <div class="gui-kv-val-row">${valHtml}${copyBtn}</div>
        </div>
      `;
    })
    .join('');

  return `
    <section class="gui-block gui-block-kv" data-genui-type="kv">
      ${renderBlockHeaderHtml(block)}
      <div class="gui-kv-grid${compact ? ' is-compact' : ''}">${cellsHtml}</div>
    </section>
  `;
}

/* ============================================================================
 * 7. Actions Block (One-Click Linked Action Strip)
 * ============================================================================ */
function renderActionsBlock(block) {
  const raw = Array.isArray(block.actions)
    ? block.actions
    : Array.isArray(block.buttons)
      ? block.buttons
      : Array.isArray(block.items)
        ? block.items
        : [];
  const btnsHtml = raw.map((a) => renderActionButtonHtml(a)).filter(Boolean).join('');
  if (!btnsHtml) return '';

  return `
    <section class="gui-block gui-block-actions" data-genui-type="actions">
      ${renderBlockHeaderHtml(block)}
      <div class="gui-actions-row">${btnsHtml}</div>
    </section>
  `;
}

/* ============================================================================
 * Public API: renderGenUiBlocksHtml & bindGenUiInteractions
 * ============================================================================ */
function renderSingleBlock(block, compact) {
  if (!block || typeof block !== 'object') return '';
  const type = String(block.type || block.kind || '').trim().toLowerCase();
  if (type === 'metrics' || type === 'kpi' || type === 'stats') return renderMetricsBlock(block, compact);
  if (type === 'chart' || type === 'bar' || type === 'line' || type === 'donut') {
    const normalized = type === 'chart' ? block : { ...block, chartType: type };
    return renderChartBlock(normalized, compact);
  }
  if (type === 'table' || type === 'grid') return renderTableBlock(block);
  if (type === 'comparison' || type === 'compare' || type === 'options') return renderComparisonBlock(block, compact);
  if (type === 'steps' || type === 'timeline' || type === 'roadmap') return renderStepsBlock(block);
  if (type === 'kv' || type === 'properties' || type === 'details') return renderKvBlock(block, compact);
  if (type === 'actions' || type === 'buttons') return renderActionsBlock(block);
  return '';
}

export function renderGenUiBlocksHtml(uiBlocks, { compact = false } = {}) {
  const list = Array.isArray(uiBlocks) ? uiBlocks : uiBlocks && typeof uiBlocks === 'object' ? [uiBlocks] : [];
  if (!list.length) return '';

  const html = list.map((b) => renderSingleBlock(b, compact)).filter(Boolean).join('');
  if (!html) return '';
  return `<div class="gui-stack${compact ? ' is-compact' : ''}" data-genui-root="1">${html}</div>`;
}

async function copyTextSafe(value) {
  const text = String(value ?? '');
  if (!text) return false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to textarea fallback
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const boundRoots = new WeakMap();

export function bindGenUiInteractions(rootEl, { onNavigate, onSendPrompt, onCopy, onClientAction } = {}) {
  if (!rootEl || typeof rootEl.addEventListener !== 'function') return () => {};

  const existing = boundRoots.get(rootEl);
  if (existing) {
    existing.handlers = { onNavigate, onSendPrompt, onCopy, onClientAction };
    return existing.cleanup;
  }

  const record = {
    handlers: { onNavigate, onSendPrompt, onCopy, onClientAction },
    cleanup: () => {},
  };

  const handleClick = async (event) => {
    const btn = event.target?.closest?.('[data-genui-action]');
    if (!btn || !rootEl.contains(btn)) return;

    const action = String(btn.getAttribute('data-genui-action') || '').trim().toLowerCase();
    const label = btn.getAttribute('data-genui-label') || '';
    const {
      onNavigate: navCb,
      onSendPrompt: promptCb,
      onCopy: copyCb,
      onClientAction: clientActionCb,
    } = record.handlers;

    if (action === 'client_action') {
      if (btn.dataset.clientActionBusy === '1') return;
      const rawJson = btn.getAttribute('data-genui-client-action') || '';
      let parsed = null;
      try {
        parsed = rawJson ? JSON.parse(rawJson) : null;
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object') return;
      const messageId = btn.closest?.('[data-msg-id]')?.getAttribute('data-msg-id') || '';
      if (typeof clientActionCb === 'function') {
        await clientActionCb(parsed, { label, el: btn, messageId });
        return;
      }
      // Fallback when host (e.g. assistant drawer) did not supply custom callback
      btn.dataset.clientActionBusy = '1';
      btn.classList.add('is-loading');
      btn.disabled = true;
      const lblEl = btn.querySelector('.gui-action-label');
      const prevLabel = lblEl ? lblEl.textContent : label;
      if (lblEl) lblEl.textContent = '执行中…';
      try {
        const mod = await import('./client-action-bridge.js');
        const res = await mod.executeClientAction(parsed, {
          triggerSource: 'click',
          messageId,
          buttonEl: btn,
          navigate: navCb,
        });
        if (res?.ok && lblEl) {
          btn.classList.add('is-executed');
          lblEl.textContent =
            parsed.actionId === 'pve.open_vnc' || parsed.actionId === 'pve.open_terminal'
              ? '已打开 · 重新打开'
              : prevLabel;
        } else if (lblEl) {
          lblEl.textContent = prevLabel;
        }
      } catch {
        if (lblEl) lblEl.textContent = prevLabel;
      } finally {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        delete btn.dataset.clientActionBusy;
      }
      return;
    }

    if (action === 'navigate') {
      const view = btn.getAttribute('data-genui-view') || '';
      if (view && typeof navCb === 'function') {
        navCb(view, { label, el: btn });
      }
      return;
    }

    if (action === 'prompt') {
      const prompt = btn.getAttribute('data-genui-prompt') || label;
      if (prompt && typeof promptCb === 'function') {
        promptCb(prompt, { label, el: btn });
      }
      return;
    }

    if (action === 'copy') {
      const val = btn.getAttribute('data-genui-value') || '';
      if (!val) return;
      const ok = await copyTextSafe(val);
      if (ok) {
        btn.classList.add('is-copied');
        const lblEl = btn.querySelector('.gui-action-label');
        const prevText = lblEl ? lblEl.textContent : null;
        if (lblEl) lblEl.textContent = '已复制';
        setTimeout(() => {
          btn.classList.remove('is-copied');
          if (lblEl && prevText !== null) lblEl.textContent = prevText;
        }, 1500);
      }
      if (typeof copyCb === 'function') {
        copyCb(val, { ok, label, el: btn });
      }
    }
  };

  const handleInput = (event) => {
    const input = event.target?.closest?.('[data-genui-table-filter]');
    if (!input || !rootEl.contains(input)) return;
    const block = input.closest('.gui-block[data-genui-type="table"]');
    if (!block) return;

    const q = String(input.value || '').trim().toLowerCase();
    const rows = Array.from(block.querySelectorAll('tbody tr[data-genui-row]'));
    let visible = 0;
    for (const tr of rows) {
      const hay = tr.getAttribute('data-genui-row') || '';
      const matched = !q || hay.includes(q);
      tr.hidden = !matched;
      if (matched) visible++;
    }
    const countEl = block.querySelector('[data-genui-table-count]');
    if (countEl) {
      countEl.textContent = q ? `${visible} / ${rows.length} 条` : `${rows.length} 条`;
    }
    const emptyEl = block.querySelector('[data-genui-table-empty]');
    if (emptyEl) {
      emptyEl.hidden = visible > 0;
    }
  };

  rootEl.addEventListener('click', handleClick);
  rootEl.addEventListener('input', handleInput);

  record.cleanup = () => {
    rootEl.removeEventListener('click', handleClick);
    rootEl.removeEventListener('input', handleInput);
    boundRoots.delete(rootEl);
  };

  boundRoots.set(rootEl, record);
  return record.cleanup;
}
