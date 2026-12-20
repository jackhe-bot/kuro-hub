/**
 * HomeNet Hub — Declarative Generative UI Renderer
 * Apple macOS Sonoma / Linear Glass Aesthetic · Light & Dark Theme Adaptive
 *
 * Exports:
 *   - hasInteractiveGenUiBlocks(uiBlocks)
 *   - renderGenUiBlocksHtml(uiBlocks, { compact = false, acted = false, stale = false, msgId = '' } = {})
 *   - bindGenUiInteractions(rootEl, { onNavigate, onSendPrompt, onCopy, onClientAction, onFillComposer, onInteractiveActed } = {})
 *   - openWebMediaLightbox(items, startIdx = 0)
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
  edit:
    '<svg class="gui-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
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
  film:
    '<svg class="gui-ic gui-media-film-ic" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2.5"/><line x1="7" y1="3" x2="7" y2="21"/><line x1="17" y1="3" x2="17" y2="21"/><line x1="2" y1="9" x2="7" y2="9"/><line x1="2" y1="15" x2="7" y2="15"/><line x1="17" y1="9" x2="22" y2="9"/><line x1="17" y1="15" x2="22" y2="15"/></svg>',
  play:
    '<svg class="gui-ic gui-wm-play-ic" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.14-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z"/></svg>',
  chevronLeft:
    '<svg class="gui-ic" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
  chevronRight:
    '<svg class="gui-ic" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
  video:
    '<svg class="gui-ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="14" height="14" rx="2.5"/><polygon points="22 7 16 12 22 17 22 7"/></svg>',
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
  const prompt = String(raw.prompt ?? raw.message ?? raw.query ?? '').trim();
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
  if (actionType === 'edit' || actionType === 'compose' || actionType === 'prefill' || actionType === 'input') {
    actionType = 'fill';
  }

  const defaultVariant = actionType === 'fill' ? 'ghost' : raw.primary ? 'primary' : 'tonal';

  return {
    label,
    type: actionType,
    view,
    prompt: actionType === 'fill' ? prompt || value : prompt || (actionType === 'prompt' ? label : ''),
    value: value || (actionType === 'copy' ? label : ''),
    variant: String(raw.variant || raw.style || raw.tone || defaultVariant).toLowerCase(),
  };
}

function clientActionIcon(actionId) {
  if (actionId === 'pve.open_vnc') return ICONS.monitor;
  if (actionId === 'pve.open_terminal') return ICONS.terminal;
  if (actionId === 'pve.guest_power') return ICONS.power;
  if (actionId === 'view.navigate_target') return ICONS.arrowUpRight;
  return ICONS.sparkles;
}

function inactiveStatusText({ acted = false } = {}) {
  return acted ? '已操作' : '已响应';
}

function renderNormalizedActionButtonHtml(act, { small = false, disabled = false } = {}) {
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

  if (act.type === 'fill') {
    const fillPrompt = act.prompt || act.value || '';
    const attrs = [
      'type="button"',
      `class="gui-action-btn ${variantCls}${small ? ' is-sm' : ''} is-fill"`,
      'data-genui-action="fill"',
      `data-genui-label="${esc(act.label)}"`,
      `data-genui-prompt="${esc(fillPrompt)}"`,
    ];
    if (disabled) attrs.push('disabled', 'aria-disabled="true"');
    return `<button ${attrs.join(' ')}>${ICONS.edit}<span class="gui-action-label">${esc(act.label)}</span></button>`;
  }

  const icon =
    act.type === 'navigate'
      ? ICONS.arrowUpRight
      : act.type === 'copy'
        ? ICONS.copy
        : ICONS.sparkles;

  const isDisabled = Boolean(disabled && act.type === 'prompt');
  const attrs = [
    'type="button"',
    `class="gui-action-btn ${variantCls}${small ? ' is-sm' : ''}"`,
    `data-genui-action="${esc(act.type)}"`,
    `data-genui-label="${esc(act.label)}"`,
  ];
  if (act.view) attrs.push(`data-genui-view="${esc(act.view)}"`);
  if (act.prompt) attrs.push(`data-genui-prompt="${esc(act.prompt)}"`);
  if (act.value) attrs.push(`data-genui-value="${esc(act.value)}"`);
  if (isDisabled) attrs.push('disabled', 'aria-disabled="true"');

  return `<button ${attrs.join(' ')}>${icon}<span class="gui-action-label">${esc(act.label)}</span></button>`;
}

function renderActionButtonHtml(rawAction, opts = {}) {
  const act = normalizeAction(rawAction);
  return renderNormalizedActionButtonHtml(act, opts);
}

function renderBlockHeaderHtml(block, { statusBadge = '' } = {}) {
  const title = String(block.title || block.heading || '').trim();
  const badge = String(block.badge || block.tag || '').trim();
  const badgeTone = normTone(block.badgeTone || block.tone, 'accent');
  const headerAction = normalizeAction(block.action || block.headerAction);
  if (!title && !badge && !headerAction && !statusBadge) return '';

  const rightParts = [];
  if (statusBadge) {
    rightParts.push(`<span class="gui-acted-badge" data-genui-acted-badge="1">${esc(statusBadge)}</span>`);
  }
  if (headerAction) {
    rightParts.push(renderNormalizedActionButtonHtml(headerAction, { small: true }));
  }

  return `
    <header class="gui-head">
      <div class="gui-head-left">
        ${title ? `<h4 class="gui-title">${renderInlineHashLabels(title)}</h4>` : ''}
        ${badge ? `<span class="gui-pill tone-${badgeTone}">${esc(badge)}</span>` : ''}
      </div>
      ${rightParts.length ? `<div class="gui-head-right">${rightParts.join('')}</div>` : ''}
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

  const extractCellText = (cellVal) => {
    if (cellVal && typeof cellVal === 'object') {
      return String(cellVal.text ?? cellVal.label ?? cellVal.value ?? '');
    }
    return String(cellVal ?? '');
  };

  // Infer numeric right-alignment when not explicitly specified
  const colAligns = cols.map((col, cIdx) => {
    if (col.align === 'right' || col.align === 'center' || col.align === 'left') return col.align;
    const sample = normalizedRows.slice(0, 6).map((r) => extractCellText(r[cIdx]).trim()).filter(Boolean);
    if (sample.length && sample.every((v) => /^[+-]?[\d,.]+\s*(%|ms|s|MB|GB|GiB|TiB|KB|B|Mbps|次|条|个|台|元)?$/i.test(v))) {
      return 'right';
    }
    return 'left';
  });

  // Classify compact vs wide columns so short codes/badges stay tight while long descriptions get breathing room
  const colSizeClasses = cols.map((col, cIdx) => {
    const headerText = String(col.label ?? '').trim();
    const cellTexts = normalizedRows
      .map((r) => extractCellText(r[cIdx]).trim())
      .filter(Boolean);
    const maxCellLen = cellTexts.reduce((maxLen, txt) => Math.max(maxLen, txt.length), 0);
    const hasNewline = /[\r\n]/.test(headerText) || cellTexts.some((txt) => /[\r\n]/.test(txt));
    const shortCount = cellTexts.filter((txt) => txt.length <= 12).length;
    const isCompact =
      !hasNewline &&
      headerText.length <= 10 &&
      (cellTexts.length === 0 ||
        maxCellLen <= 14 ||
        (maxCellLen <= 16 && shortCount / cellTexts.length >= 0.8));
    if (isCompact) return 'is-compact';
    const isWide = maxCellLen >= 26;
    if (isWide) return 'is-wide';
    return '';
  });

  const searchable = block.searchable === true || (block.searchable !== false && normalizedRows.length >= 4);

  const theadHtml = cols
    .map((c, i) => {
      const sizeCls = colSizeClasses[i] ? ` ${colSizeClasses[i]}` : '';
      return `<th class="align-${colAligns[i]}${sizeCls}">${esc(c.label)}</th>`;
    })
    .join('');

  const tbodyHtml = normalizedRows
    .map((cells) => {
      const searchText = cells.map((v) => (v && typeof v === 'object' ? v.text ?? v.label ?? '' : v)).join(' ').toLowerCase();
      const tds = cells
        .map((cellVal, cIdx) => {
          const col = cols[cIdx];
          const align = colAligns[cIdx];
          const sizeCls = colSizeClasses[cIdx] ? ` ${colSizeClasses[cIdx]}` : '';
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
          return `<td class="align-${align}${isMono ? ' is-mono' : ''}${sizeCls}">${inner}</td>`;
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
 * 4. Comparison Block (2–3 Column Interactive Decision Cards)
 * ============================================================================ */
function renderComparisonBlock(block, renderOpts = {}) {
  const compact = Boolean(renderOpts?.compact);
  const isInactive = Boolean(renderOpts?.isInactive);
  const badgeText = isInactive ? inactiveStatusText(renderOpts) : '';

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

      const pickLabel =
        (act && act.type === 'prompt' && act.label) ||
        String(opt.pickLabel || opt.cta || '').trim() ||
        (rec ? '采用推荐方案' : '选择此方案');
      const pickPrompt =
        String(opt.prompt || '').trim() ||
        (act && act.type === 'prompt' && act.prompt) ||
        (name ? `选择「${name}」` : '选择此方案');
      const extraActionHtml =
        act && act.type !== 'prompt'
          ? renderNormalizedActionButtonHtml(act, { small: true, disabled: isInactive && act.type === 'fill' })
          : '';
      const pickBtnHtml = `
        <button
          type="button"
          class="gui-action-btn ${rec ? 'is-primary' : 'is-tonal'} is-sm gui-cmp-pick-btn"
          data-genui-action="comparison-pick"
          data-genui-prompt="${esc(pickPrompt)}"
          data-genui-label="${esc(name || pickLabel)}"
          ${isInactive ? 'disabled aria-disabled="true"' : ''}
        >${ICONS.check}<span class="gui-action-label">${esc(pickLabel)}</span></button>
      `;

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

          <div class="gui-cmp-foot">
            ${extraActionHtml}
            ${pickBtnHtml}
          </div>
        </article>
      `;
    })
    .filter(Boolean)
    .join('');

  if (!cardsHtml) return '';
  const hasHeader = Boolean(
    String(block.title || block.heading || '').trim() ||
    String(block.badge || block.tag || '').trim() ||
    normalizeAction(block.action || block.headerAction)
  );
  const fillPrompt = String(block.fillPrompt || '关于以上方案补充说明：');

  return `
    <section class="gui-block gui-block-comparison${isInactive ? ' is-acted' : ''}" data-genui-type="comparison">
      ${renderBlockHeaderHtml(block, { statusBadge: hasHeader ? badgeText : '' })}
      <div class="gui-cmp-grid" data-cols="${cols}">${cardsHtml}</div>
      <footer class="gui-cmp-block-foot">
        <span class="gui-cmp-foot-hint">点击方案直接发送，或补充偏好说明</span>
        <div class="gui-cmp-foot-actions">
          ${!hasHeader && badgeText ? `<span class="gui-acted-badge" data-genui-acted-badge="1">${esc(badgeText)}</span>` : ''}
          <button
            type="button"
            class="gui-action-btn is-ghost is-sm is-fill"
            data-genui-action="fill"
            data-genui-label="补充说明"
            data-genui-prompt="${esc(fillPrompt)}"
            ${isInactive ? 'disabled aria-disabled="true"' : ''}
          >${ICONS.edit}<span class="gui-action-label">补充说明</span></button>
        </div>
      </footer>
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
function renderActionsBlock(block, renderOpts = {}) {
  const raw = Array.isArray(block.actions)
    ? block.actions
    : Array.isArray(block.buttons)
      ? block.buttons
      : Array.isArray(block.items)
        ? block.items
        : [];
  const items = raw.map((a) => normalizeAction(a)).filter(Boolean);
  if (!items.length) return '';

  const hasPrompt = items.some((a) => a.type === 'prompt');
  const hasFillOrCustom = items.some(
    (a) => a.type === 'fill' || /补充说明|自定义|编辑|改字/.test(a.label)
  );
  if (hasPrompt && !hasFillOrCustom) {
    items.push({
      label: '补充说明',
      type: 'fill',
      view: '',
      prompt: String(block.fillPrompt || ''),
      value: '',
      variant: 'ghost',
    });
  }

  const hasDecisionControls = items.some((a) => a.type === 'prompt' || a.type === 'fill');
  const isInactive = Boolean(renderOpts?.isInactive && hasDecisionControls);
  const badgeText = isInactive ? inactiveStatusText(renderOpts) : '';

  const btnsHtml = items
    .map((act) =>
      renderNormalizedActionButtonHtml(act, {
        disabled: isInactive && (act.type === 'prompt' || act.type === 'fill'),
      })
    )
    .filter(Boolean)
    .join('');
  if (!btnsHtml) return '';

  const hasHeader = Boolean(
    String(block.title || block.heading || '').trim() ||
    String(block.badge || block.tag || '').trim() ||
    normalizeAction(block.action || block.headerAction)
  );

  return `
    <section class="gui-block gui-block-actions${isInactive ? ' is-acted' : ''}" data-genui-type="actions">
      ${renderBlockHeaderHtml(block, { statusBadge: hasHeader ? badgeText : '' })}
      <div class="gui-actions-row">
        ${btnsHtml}
        ${!hasHeader && badgeText ? `<span class="gui-acted-badge" data-genui-acted-badge="1">${esc(badgeText)}</span>` : ''}
      </div>
    </section>
  `;
}

/* ============================================================================
 * 7b. Choices Block (Single-Click Quick Choice & Multi-Question Interactive Form)
 * ============================================================================ */
function normalizeChoiceOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return [];
  const out = [];
  rawOptions.forEach((opt, idx) => {
    if (typeof opt === 'string') {
      const label = opt.trim();
      if (!label) return;
      out.push({
        id: `opt-${idx + 1}`,
        label,
        description: '',
        value: label,
        prompt: '',
        recommended: false,
        selected: false,
        badge: '',
        tone: '',
      });
      return;
    }
    if (!opt || typeof opt !== 'object' || Array.isArray(opt)) return;
    const label = String(opt.label || opt.name || opt.title || opt.text || opt.value || '').trim();
    if (!label) return;
    out.push({
      id: String(opt.id || `opt-${idx + 1}`).trim(),
      label,
      description: String(opt.description || opt.desc || opt.detail || opt.subtitle || opt.hint || '').trim(),
      value: String(opt.value || label).trim(),
      prompt: String(opt.prompt || opt.message || '').trim(),
      recommended: Boolean(opt.recommended || opt.recommend || opt.highlight || opt.featured || opt.default),
      selected: Boolean(opt.selected || opt.checked),
      badge: String(opt.badge || opt.tag || '').trim(),
      tone: String(opt.tone || opt.variant || '').trim().toLowerCase(),
    });
  });
  return out;
}

function normalizeChoicesQuestions(block) {
  if (!block || typeof block !== 'object') return [];
  const rawQuestions = Array.isArray(block.questions) ? block.questions : null;
  if (rawQuestions && rawQuestions.length > 0) {
    const out = [];
    rawQuestions.forEach((q, qIdx) => {
      if (!q || typeof q !== 'object' || Array.isArray(q)) return;
      const options = normalizeChoiceOptions(q.options || q.choices || q.items);
      if (!options.length) return;
      const modeStr = String(q.mode || q.selection || q.type || '').trim().toLowerCase();
      const multi = Boolean(q.multi ?? q.multiple ?? (modeStr.includes('multi') || modeStr === 'checkbox'));
      out.push({
        id: String(q.id || `q-${qIdx + 1}`).trim(),
        question: String(q.question || q.title || q.label || q.text || '').trim(),
        multi,
        options,
      });
    });
    return out;
  }

  const flatOptions = normalizeChoiceOptions(block.options || block.choices || block.items);
  if (!flatOptions.length) return [];
  const modeStr = String(block.mode || block.selection || '').trim().toLowerCase();
  const multi = Boolean(block.multi ?? block.multiple ?? (modeStr.includes('multi') || modeStr === 'checkbox'));
  return [
    {
      id: String(block.id || 'q-1').trim(),
      question: String(block.question || block.prompt || '').trim(),
      multi,
      options: flatOptions,
    },
  ];
}

function formatChoicesSummaryText(totalQuestions, answeredQuestions, selectedCount, isSingleMulti) {
  if (isSingleMulti) {
    return `已选 ${selectedCount} 项`;
  }
  return `已选 ${answeredQuestions} / ${totalQuestions} 题`;
}

function renderChoicesBlock(block, renderOpts = {}) {
  const questions = normalizeChoicesQuestions(block);
  if (!questions.length) return '';

  const isInactive = Boolean(renderOpts?.isInactive);
  const badgeText = isInactive ? inactiveStatusText(renderOpts) : '';
  const blockTitle = String(block.title || block.heading || '').trim();
  const subtitle = String(block.subtitle || block.description || block.desc || '').trim();
  const hasHeader = Boolean(
    blockTitle ||
    String(block.badge || block.tag || '').trim() ||
    normalizeAction(block.action || block.headerAction)
  );
  const promptPrefix = String(block.promptPrefix || '').trim();
  const isInstant = questions.length === 1 && !questions[0].multi;

  if (isInstant) {
    const q = questions[0];
    const showQText = Boolean(q.question && q.question !== blockTitle);
    const fillPrompt = String(block.fillPrompt || '');

    const optionsHtml = q.options
      .map((opt) => {
        const instantPrompt = opt.prompt || (q.question ? `${q.question}：${opt.label}` : opt.label);
        const recPill = opt.recommended ? '<span class="gui-pill tone-accent">推荐</span>' : '';
        const extraBadge =
          opt.badge && opt.badge !== '推荐'
            ? `<span class="gui-pill tone-${normTone(opt.tone, 'neutral')}">${esc(opt.badge)}</span>`
            : '';
        return `
          <button
            type="button"
            class="gui-choice-opt is-instant${opt.recommended ? ' is-recommended' : ''}${opt.tone === 'danger' ? ' is-danger' : ''}"
            data-genui-choice-instant="1"
            data-genui-prompt="${esc(instantPrompt)}"
            data-genui-label="${esc(opt.label)}"
            aria-pressed="false"
            ${isInactive ? 'disabled aria-disabled="true"' : ''}
          >
            <span class="gui-choice-indicator is-radio" aria-hidden="true"></span>
            <span class="gui-choice-opt-main">
              <span class="gui-choice-opt-head">
                <span class="gui-choice-opt-label">${renderInlineHashLabels(opt.label)}</span>
                ${recPill}${extraBadge}
              </span>
              ${opt.description ? `<span class="gui-choice-opt-desc">${renderInlineHashLabels(opt.description)}</span>` : ''}
            </span>
          </button>
        `;
      })
      .join('');

    return `
      <section
        class="gui-block gui-block-choices is-instant-mode${isInactive ? ' is-acted' : ''}"
        data-genui-type="choices"
        data-genui-choices-mode="instant"
      >
        ${renderBlockHeaderHtml(block, { statusBadge: hasHeader ? badgeText : '' })}
        ${subtitle ? `<p class="gui-choice-subtitle">${renderInlineHashLabels(subtitle)}</p>` : ''}
        ${showQText ? `<div class="gui-choice-q-title is-solo">${renderInlineHashLabels(q.question)}</div>` : ''}
        <div class="gui-choice-options is-instant">${optionsHtml}</div>
        <footer class="gui-choice-footer is-instant">
          <span class="gui-choice-foot-hint">点击选项直接发送</span>
          <div class="gui-choice-footer-actions">
            ${!hasHeader && badgeText ? `<span class="gui-acted-badge" data-genui-acted-badge="1">${esc(badgeText)}</span>` : ''}
            <button
              type="button"
              class="gui-action-btn is-ghost is-sm is-fill"
              data-genui-action="fill"
              data-genui-label="补充说明"
              data-genui-prompt="${esc(fillPrompt)}"
              ${isInactive ? 'disabled aria-disabled="true"' : ''}
            >${ICONS.edit}<span class="gui-action-label">补充说明</span></button>
          </div>
        </footer>
      </section>
    `;
  }

  // Multi-question OR multi-select interactive card
  const isSingleMulti = questions.length === 1 && questions[0].multi;
  const allowNote = block.allowNote !== false;
  const submitLabel = String(block.submitLabel || block.actionLabel || '确认提交').trim();
  const notePlaceholder = String(block.notePlaceholder || '补充说明（可选）').trim();

  let answeredQuestions = 0;
  let totalSelected = 0;

  const questionsHtml = questions
    .map((q, qIdx) => {
      const selectedOpts = q.options.filter((o) => o.selected);
      if (selectedOpts.length > 0) {
        answeredQuestions += 1;
        totalSelected += selectedOpts.length;
      }
      const qDisplayText = q.question || (questions.length > 1 ? `问题 ${qIdx + 1}` : blockTitle);
      const showQHead = questions.length > 1 || Boolean(q.question && q.question !== blockTitle) || q.multi;

      const optionsHtml = q.options
        .map((opt) => {
          const recPill = opt.recommended ? '<span class="gui-pill tone-accent">推荐</span>' : '';
          const extraBadge =
            opt.badge && opt.badge !== '推荐'
              ? `<span class="gui-pill tone-${normTone(opt.tone, 'neutral')}">${esc(opt.badge)}</span>`
              : '';
          return `
            <button
              type="button"
              class="gui-choice-opt${opt.recommended ? ' is-recommended' : ''}${opt.selected ? ' is-selected' : ''}${opt.tone === 'danger' ? ' is-danger' : ''}"
              data-genui-choice-opt="1"
              data-opt-id="${esc(opt.id)}"
              data-opt-label="${esc(opt.label)}"
              data-opt-value="${esc(opt.value || opt.label)}"
              aria-pressed="${opt.selected ? 'true' : 'false'}"
              ${isInactive ? 'disabled aria-disabled="true"' : ''}
            >
              <span class="gui-choice-indicator ${q.multi ? 'is-checkbox' : 'is-radio'}" aria-hidden="true">${q.multi ? ICONS.check : ''}</span>
              <span class="gui-choice-opt-main">
                <span class="gui-choice-opt-head">
                  <span class="gui-choice-opt-label">${renderInlineHashLabels(opt.label)}</span>
                  ${recPill}${extraBadge}
                </span>
                ${opt.description ? `<span class="gui-choice-opt-desc">${renderInlineHashLabels(opt.description)}</span>` : ''}
              </span>
            </button>
          `;
        })
        .join('');

      return `
        <div
          class="gui-choice-q"
          data-genui-choice-q="1"
          data-q-id="${esc(q.id)}"
          data-q-text="${esc(qDisplayText)}"
          data-q-multi="${q.multi ? '1' : '0'}"
        >
          ${
            showQHead
              ? `<div class="gui-choice-q-head">
                  <div class="gui-choice-q-head-left">
                    ${questions.length > 1 ? `<span class="gui-choice-q-num">${qIdx + 1}.</span>` : ''}
                    ${qDisplayText && (questions.length > 1 || qDisplayText !== blockTitle) ? `<span class="gui-choice-q-title">${renderInlineHashLabels(qDisplayText)}</span>` : ''}
                  </div>
                  <span class="gui-choice-mode-pill">${q.multi ? '多选' : '单选'}</span>
                </div>`
              : ''
          }
          <div class="gui-choice-options">${optionsHtml}</div>
        </div>
      `;
    })
    .join('');

  const summaryText = formatChoicesSummaryText(questions.length, answeredQuestions, totalSelected, isSingleMulti);
  const submitDisabled = isInactive || totalSelected === 0;

  return `
    <section
      class="gui-block gui-block-choices is-form-mode${isInactive ? ' is-acted' : ''}"
      data-genui-type="choices"
      data-genui-choices-mode="form"
      data-genui-choices-total="${questions.length}"
      data-genui-choices-single-multi="${isSingleMulti ? '1' : '0'}"
      data-genui-choices-prompt-prefix="${esc(promptPrefix)}"
    >
      ${renderBlockHeaderHtml(block, { statusBadge: hasHeader ? badgeText : '' })}
      ${subtitle ? `<p class="gui-choice-subtitle">${renderInlineHashLabels(subtitle)}</p>` : ''}
      <div class="gui-choice-questions">${questionsHtml}</div>
      ${
        allowNote
          ? `<div class="gui-choice-note-wrap">
              <input
                type="text"
                class="gui-choice-note-input"
                data-genui-choice-note="1"
                placeholder="${esc(notePlaceholder)}"
                autocomplete="off"
                aria-label="补充说明"
                ${isInactive ? 'disabled aria-disabled="true"' : ''}
              />
            </div>`
          : ''
      }
      <footer class="gui-choice-footer">
        <span class="gui-choice-summary${totalSelected > 0 ? ' has-selection' : ''}" data-genui-choice-summary="1">${esc(summaryText)}</span>
        <div class="gui-choice-footer-actions">
          ${!hasHeader && badgeText ? `<span class="gui-acted-badge" data-genui-acted-badge="1">${esc(badgeText)}</span>` : ''}
          <button
            type="button"
            class="gui-action-btn is-ghost is-sm is-fill"
            data-genui-choice-fill="1"
            data-genui-label="填入输入框"
            ${isInactive ? 'disabled aria-disabled="true"' : ''}
          >${ICONS.edit}<span class="gui-action-label">填入输入框</span></button>
          <button
            type="button"
            class="gui-action-btn is-primary is-sm gui-choice-submit-btn"
            data-genui-choice-submit="1"
            data-genui-label="${esc(submitLabel)}"
            ${submitDisabled ? 'disabled' : ''}
          >${ICONS.check}<span class="gui-action-label">${esc(submitLabel)}</span></button>
        </div>
      </footer>
    </section>
  `;
}

function buildChoicesPrompt(block) {
  const prefix = String(block.getAttribute('data-genui-choices-prompt-prefix') || '').trim();
  const qEls = Array.from(block.querySelectorAll('[data-genui-choice-q]'));
  const lines = [];
  let answeredQuestions = 0;
  let selectedCount = 0;

  for (const qEl of qEls) {
    const selectedBtns = Array.from(qEl.querySelectorAll('[data-genui-choice-opt].is-selected'));
    if (!selectedBtns.length) continue;
    answeredQuestions += 1;
    selectedCount += selectedBtns.length;
    const labels = selectedBtns
      .map((btn) => String(btn.getAttribute('data-opt-label') || btn.getAttribute('data-opt-value') || '').trim())
      .filter(Boolean);
    if (!labels.length) continue;
    const qText = String(qEl.getAttribute('data-q-text') || '').trim();
    if (qText) {
      lines.push(`- ${qText}：${labels.join('、')}`);
    } else {
      lines.push(`- 已选择：${labels.join('、')}`);
    }
  }

  const noteInput = block.querySelector('[data-genui-choice-note]');
  const note = String(noteInput?.value || '').trim();
  if (note) {
    lines.push(`补充说明：${note}`);
  }

  const body = lines.join('\n');
  const prompt = body ? (prefix ? `${prefix}\n${body}` : body) : '';
  return { prompt, answeredQuestions, selectedCount, note };
}

function syncChoicesBlockState(block) {
  if (!block || block.classList.contains('is-acted')) return;
  const qEls = Array.from(block.querySelectorAll('[data-genui-choice-q]'));
  const isSingleMulti = block.getAttribute('data-genui-choices-single-multi') === '1';
  let answeredQuestions = 0;
  let selectedCount = 0;

  for (const qEl of qEls) {
    const selectedBtns = qEl.querySelectorAll('[data-genui-choice-opt].is-selected');
    if (selectedBtns.length > 0) {
      answeredQuestions += 1;
      selectedCount += selectedBtns.length;
    }
  }

  const noteInput = block.querySelector('[data-genui-choice-note]');
  const hasNote = Boolean(String(noteInput?.value || '').trim());

  const summaryEl = block.querySelector('[data-genui-choice-summary]');
  if (summaryEl) {
    summaryEl.textContent = formatChoicesSummaryText(qEls.length, answeredQuestions, selectedCount, isSingleMulti);
    summaryEl.classList.toggle('has-selection', selectedCount > 0 || hasNote);
  }

  const submitBtn = block.querySelector('[data-genui-choice-submit]');
  if (submitBtn) {
    submitBtn.disabled = selectedCount === 0 && !hasNote;
  }
}

/* ============================================================================
 * 8. Checklist Block (Grouped Multi-Select Confirmation & Agent Dispatch)
 * ============================================================================ */
function formatChecklistSummaryText(total, checkedTotal, safeChecked, riskyChecked) {
  if (riskyChecked > 0) {
    if (safeChecked > 0) {
      return `已选 ${checkedTotal} / ${total} 项（常规 ${safeChecked} 项 · 含风险 ${riskyChecked} 项）`;
    }
    return `已选 ${checkedTotal} / ${total} 项（含风险 ${riskyChecked} 项）`;
  }
  return `已选 ${checkedTotal} / ${total} 项`;
}

function normalizeChecklistGroups(block) {
  let rawGroups = [];
  if (Array.isArray(block.groups) && block.groups.length > 0) {
    rawGroups = block.groups;
  } else if (Array.isArray(block.items) && block.items.length > 0) {
    rawGroups = [
      {
        id: 'default',
        title: block.groupTitle || '',
        tone: block.groupTone ?? block.tone,
        layout: block.layout,
        allowSelectAll: block.allowSelectAll,
        items: block.items,
      },
    ];
  } else {
    return [];
  }

  const groups = [];
  rawGroups.forEach((g, gIdx) => {
    if (!g || typeof g !== 'object' || Array.isArray(g)) return;
    const rawItems = Array.isArray(g.items) ? g.items : [];
    const hasExplicitGroupTone = g.tone !== undefined && g.tone !== null && String(g.tone).trim() !== '';
    const explicitGroupTone = hasExplicitGroupTone ? normTone(g.tone, 'neutral') : '';

    const items = [];
    rawItems.forEach((it, iIdx) => {
      if (!it || typeof it !== 'object' || Array.isArray(it)) return;
      const label = String(it.label || it.name || it.title || '').trim();
      if (!label) return;
      const id = String(it.id || `item-${gIdx + 1}-${iIdx + 1}`).trim();
      const meta = String(it.meta || it.version || it.diff || '').trim();
      const description = String(it.description || it.desc || it.detail || it.summary || '').trim();
      const risk = String(it.risk || it.riskNote || it.warning || '').trim();
      const badge = String(it.badge || it.tag || '').trim();
      const defaultTone = risk ? 'warn' : explicitGroupTone || 'neutral';
      const tone = normTone(it.tone || it.status, defaultTone);
      const checked = Boolean(it.checked ?? it.selected);
      const value = String(it.value || '').trim() || `${label}${meta ? ` (${meta})` : ''}`;
      const isRisky = Boolean(risk) || tone === 'warn' || tone === 'danger';
      items.push({ id, label, meta, description, risk, badge, tone, checked, value, isRisky });
    });

    if (!items.length) return;

    const hasRiskyItem = items.some((it) => it.isRisky);
    const tone = explicitGroupTone || (hasRiskyItem ? 'warn' : 'neutral');
    const isRiskyGroup = tone === 'warn' || tone === 'danger' || hasRiskyItem;
    const rawLayout = String(g.layout || '').trim().toLowerCase();
    const layout =
      rawLayout === 'cards' || rawLayout === 'compact'
        ? rawLayout
        : isRiskyGroup
          ? 'cards'
          : 'compact';
    const allowSelectAll =
      g.allowSelectAll !== undefined && g.allowSelectAll !== null
        ? Boolean(g.allowSelectAll)
        : !(tone === 'warn' || tone === 'danger' || layout === 'cards');

    groups.push({
      id: String(g.id || `group-${groups.length + 1}`).trim(),
      title: String(g.title || g.label || g.name || '').trim(),
      tone,
      layout,
      allowSelectAll,
      isRiskyGroup,
      items,
    });
  });

  return groups;
}

function renderChecklistCheckboxHtml(item, group, disabled = false) {
  return `
    <input
      type="checkbox"
      class="gui-checklist-input"
      data-genui-checklist-item="1"
      data-item-id="${esc(item.id)}"
      data-item-label="${esc(item.label)}"
      data-item-meta="${esc(item.meta)}"
      data-item-value="${esc(item.value)}"
      data-item-risk="${esc(item.risk)}"
      data-item-risky="${item.isRisky ? '1' : '0'}"
      data-group-id="${esc(group.id)}"
      data-group-title="${esc(group.title)}"
      ${item.checked ? 'checked' : ''}
      ${disabled ? 'disabled aria-disabled="true"' : ''}
    />
    <span class="gui-checklist-box tone-${item.tone}" aria-hidden="true">${ICONS.check}</span>
  `;
}

function renderChecklistCardItemHtml(item, group, disabled = false) {
  const riskTone = item.tone === 'danger' ? 'danger' : 'warn';
  return `
    <label class="gui-checklist-card tone-${item.tone}${item.isRisky ? ' is-risky' : ''}${item.checked ? ' is-checked' : ''}" data-genui-checklist-item-wrap="1">
      <div class="gui-checklist-card-top">
        ${renderChecklistCheckboxHtml(item, group, disabled)}
        <div class="gui-checklist-item-main">
          <div class="gui-checklist-item-head">
            <span class="gui-checklist-item-name">${renderInlineHashLabels(item.label)}</span>
            ${item.meta ? `<span class="gui-checklist-meta-pill">${esc(item.meta)}</span>` : ''}
            ${item.badge ? `<span class="gui-pill tone-${item.tone}">${esc(item.badge)}</span>` : ''}
          </div>
          ${item.description ? `<div class="gui-checklist-item-desc">${renderInlineHashLabels(item.description)}</div>` : ''}
        </div>
      </div>
      ${
        item.risk
          ? `<div class="gui-checklist-risk-callout tone-${riskTone}">
              <span class="gui-checklist-risk-ic" aria-hidden="true">${ICONS.alert}</span>
              <span class="gui-checklist-risk-text">${renderInlineHashLabels(item.risk)}</span>
            </div>`
          : ''
      }
    </label>
  `;
}

function renderChecklistCompactRowHtml(item, group, disabled = false) {
  return `
    <label class="gui-checklist-row tone-${item.tone}${item.checked ? ' is-checked' : ''}" data-genui-checklist-item-wrap="1">
      ${renderChecklistCheckboxHtml(item, group, disabled)}
      <div class="gui-checklist-item-main">
        <div class="gui-checklist-item-head">
          <span class="gui-checklist-item-name">${renderInlineHashLabels(item.label)}</span>
          ${item.meta ? `<span class="gui-checklist-meta-pill">${esc(item.meta)}</span>` : ''}
          ${item.badge ? `<span class="gui-pill tone-${item.tone}">${esc(item.badge)}</span>` : ''}
        </div>
        ${item.description ? `<div class="gui-checklist-item-desc">${renderInlineHashLabels(item.description)}</div>` : ''}
      </div>
    </label>
  `;
}

const DEFAULT_UPGRADE_REVIEW_PROMPT_PREFIX =
  '请由运维/开发 Agent 协助升级我勾选的以下服务（严格执行安全升级 SOP：1. 升级前先做好完整备份/快照并记录原版本镜像；2. 逐项执行升级，未勾选的服务保持原版本不变；3. 升级后必须执行真实可用性自测，含健康检查与核心功能验证；4. 若自测不通过或服务异常，立即自动回滚到升级前版本并验证恢复可用）：';

function renderChecklistBlock(block, renderOpts = {}) {
  const groups = normalizeChecklistGroups(block);
  if (!groups.length) return '';

  const isInactive = Boolean(renderOpts?.isInactive);
  const badgeText = isInactive ? inactiveStatusText(renderOpts) : '';

  const rawType = String(block.type || block.kind || '').trim().toLowerCase();
  const subtitle = String(block.subtitle || block.description || block.desc || '').trim();
  const submitLabel = String(
    block.submitLabel || block.actionLabel || (rawType === 'upgrade_review' ? '交由 Agent 升级已选服务' : '交由 Agent 执行已选项')
  ).trim();
  const promptPrefix =
    String(block.promptPrefix || '').trim() ||
    (rawType === 'upgrade_review' ? DEFAULT_UPGRADE_REVIEW_PROMPT_PREFIX : '');

  let totalItems = 0;
  let checkedTotal = 0;
  let safeChecked = 0;
  let riskyChecked = 0;

  const groupsHtml = groups
    .map((group) => {
      const gTotal = group.items.length;
      const gChecked = group.items.filter((it) => it.checked).length;
      const allSelected = gTotal > 0 && gChecked === gTotal;

      for (const it of group.items) {
        totalItems += 1;
        if (it.checked) {
          checkedTotal += 1;
          if (it.isRisky) riskyChecked += 1;
          else safeChecked += 1;
        }
      }

      let bodyHtml = '';
      if (group.layout === 'cards') {
        bodyHtml = `<div class="gui-checklist-cards">${group.items.map((it) => renderChecklistCardItemHtml(it, group, isInactive)).join('')}</div>`;
      } else {
        // Keep safe items grouped in a unified compact list; any risky item stands out as an individual risk card.
        const chunks = [];
        let compactBuf = [];
        const flushCompact = () => {
          if (!compactBuf.length) return;
          chunks.push(
            `<div class="gui-checklist-list">${compactBuf.map((it) => renderChecklistCompactRowHtml(it, group, isInactive)).join('')}</div>`
          );
          compactBuf = [];
        };
        for (const it of group.items) {
          if (it.isRisky) {
            flushCompact();
            chunks.push(`<div class="gui-checklist-cards">${renderChecklistCardItemHtml(it, group, isInactive)}</div>`);
          } else {
            compactBuf.push(it);
          }
        }
        flushCompact();
        bodyHtml = chunks.join('');
      }

      const showGroupHead = Boolean(group.title) || group.allowSelectAll || groups.length > 1;
      const headHtml = showGroupHead
        ? `
          <div class="gui-checklist-group-head">
            <div class="gui-checklist-group-meta">
              <span class="gui-checklist-group-dot tone-${group.tone}" aria-hidden="true"></span>
              ${group.title ? `<h5 class="gui-checklist-group-title">${renderInlineHashLabels(group.title)}</h5>` : ''}
              <span class="gui-checklist-group-count" data-genui-checklist-group-count="1">${gChecked}/${gTotal}</span>
            </div>
            ${
              group.allowSelectAll
                ? `<button type="button" class="gui-checklist-select-btn${allSelected ? ' is-all-selected' : ''}" data-genui-checklist-select-group="${esc(group.id)}" aria-pressed="${allSelected ? 'true' : 'false'}"${isInactive ? ' disabled aria-disabled="true"' : ''}>${allSelected ? '取消全选' : '全选本组'}</button>`
                : ''
            }
          </div>
        `
        : '';

      return `
        <div
          class="gui-checklist-group tone-${group.tone} layout-${group.layout}"
          data-genui-checklist-group="${esc(group.id)}"
          data-genui-checklist-group-title="${esc(group.title)}"
          data-genui-checklist-group-risky="${group.isRiskyGroup ? '1' : '0'}"
        >
          ${headHtml}
          ${bodyHtml}
        </div>
      `;
    })
    .join('');

  const summaryText = formatChecklistSummaryText(totalItems, checkedTotal, safeChecked, riskyChecked);
  const hasHeader = Boolean(
    String(block.title || block.heading || '').trim() ||
    String(block.badge || block.tag || '').trim() ||
    normalizeAction(block.action || block.headerAction)
  );

  return `
    <section
      class="gui-block gui-block-checklist${isInactive ? ' is-acted' : ''}"
      data-genui-type="checklist"
      data-genui-checklist-submit-label="${esc(submitLabel)}"
      data-genui-checklist-prompt-prefix="${esc(promptPrefix)}"
    >
      ${renderBlockHeaderHtml(block, { statusBadge: hasHeader ? badgeText : '' })}
      ${subtitle ? `<p class="gui-checklist-subtitle">${renderInlineHashLabels(subtitle)}</p>` : ''}
      <div class="gui-checklist-groups">${groupsHtml}</div>
      <footer class="gui-checklist-footer">
        <div class="gui-checklist-summary${checkedTotal > 0 ? ' has-selection' : ''}${riskyChecked > 0 ? ' has-risky' : ''}" data-genui-checklist-summary="1">${esc(summaryText)}</div>
        <div class="gui-checklist-footer-actions">
          ${!hasHeader && badgeText ? `<span class="gui-acted-badge" data-genui-acted-badge="1">${esc(badgeText)}</span>` : ''}
          <button
            type="button"
            class="gui-action-btn is-primary gui-checklist-submit-btn"
            data-genui-checklist-submit="1"
            data-genui-label="${esc(submitLabel)}"
            ${isInactive || checkedTotal === 0 ? 'disabled' : ''}
          >
            ${ICONS.sparkles}
            <span class="gui-action-label">${esc(submitLabel)} (${checkedTotal})</span>
          </button>
        </div>
      </footer>
    </section>
  `;
}

function buildChecklistPrompt(block) {
  const prefix =
    String(block.getAttribute('data-genui-checklist-prompt-prefix') || '').trim() ||
    '请由 Agent 协助处理我勾选的以下项目：';

  const groupEls = Array.from(block.querySelectorAll('[data-genui-checklist-group]'));
  const sections = [];
  let checkedCount = 0;

  for (const groupEl of groupEls) {
    const inputs = Array.from(groupEl.querySelectorAll('input[data-genui-checklist-item]')).filter(
      (inp) => Boolean(inp.checked)
    );
    if (!inputs.length) continue;

    const groupTitle = String(groupEl.getAttribute('data-genui-checklist-group-title') || '').trim();
    const lines = inputs.map((inp) => {
      checkedCount += 1;
      const val =
        String(inp.getAttribute('data-item-value') || '').trim() ||
        String(inp.getAttribute('data-item-label') || '').trim();
      const risk = String(inp.getAttribute('data-item-risk') || '').trim();
      const isRisky = inp.getAttribute('data-item-risky') === '1';
      if (isRisky) {
        return `- ${val}【用户已确认风险并授权升级${risk ? `；已知风险：${risk}` : ''}】`;
      }
      return `- ${val}`;
    });

    if (groupTitle) {
      sections.push(`${groupTitle}：\n${lines.join('\n')}`);
    } else {
      sections.push(lines.join('\n'));
    }
  }

  return {
    checkedCount,
    prompt: sections.length ? `${prefix}\n\n${sections.join('\n\n')}` : '',
  };
}

const checklistSubmitTimers = new WeakMap();

function clearChecklistSubmitTimer(btn) {
  if (!btn) return;
  const prev = checklistSubmitTimers.get(btn);
  if (prev) {
    clearTimeout(prev);
    checklistSubmitTimers.delete(btn);
  }
}

function syncChecklistBlockState(block) {
  if (!block) return;
  const groupEls = Array.from(block.querySelectorAll('[data-genui-checklist-group]'));
  let total = 0;
  let checkedTotal = 0;
  let safeChecked = 0;
  let riskyChecked = 0;

  for (const groupEl of groupEls) {
    const inputs = Array.from(groupEl.querySelectorAll('input[data-genui-checklist-item]'));
    let gChecked = 0;
    for (const inp of inputs) {
      total += 1;
      const isChecked = Boolean(inp.checked);
      const wrap = inp.closest?.('[data-genui-checklist-item-wrap]');
      if (wrap) wrap.classList.toggle('is-checked', isChecked);
      if (isChecked) {
        gChecked += 1;
        checkedTotal += 1;
        if (inp.getAttribute('data-item-risky') === '1') riskyChecked += 1;
        else safeChecked += 1;
      }
    }

    const gCountEl = groupEl.querySelector('[data-genui-checklist-group-count]');
    if (gCountEl) gCountEl.textContent = `${gChecked}/${inputs.length}`;

    const selectBtn = groupEl.querySelector('[data-genui-checklist-select-group]');
    if (selectBtn) {
      const allSelected = inputs.length > 0 && gChecked === inputs.length;
      selectBtn.textContent = allSelected ? '取消全选' : '全选本组';
      selectBtn.setAttribute('aria-pressed', allSelected ? 'true' : 'false');
      selectBtn.classList.toggle('is-all-selected', allSelected);
    }
  }

  const summaryEl = block.querySelector('[data-genui-checklist-summary]');
  if (summaryEl) {
    summaryEl.textContent = formatChecklistSummaryText(total, checkedTotal, safeChecked, riskyChecked);
    summaryEl.classList.toggle('has-selection', checkedTotal > 0);
    summaryEl.classList.toggle('has-risky', riskyChecked > 0);
  }

  const submitBtn = block.querySelector('[data-genui-checklist-submit]');
  if (submitBtn) {
    clearChecklistSubmitTimer(submitBtn);
    submitBtn.classList.remove('is-submitted');
    submitBtn.disabled = checkedTotal === 0;
    const baseLabel =
      submitBtn.getAttribute('data-genui-label') ||
      block.getAttribute('data-genui-checklist-submit-label') ||
      '交由 Agent 执行已选项';
    const lblEl = submitBtn.querySelector('.gui-action-label');
    if (lblEl) lblEl.textContent = `${baseLabel} (${checkedTotal})`;
  }
}

/* ============================================================================
 * 9. Media Cards Block (Poster Gallery / Inventory / Ratings / Actions)
 * ============================================================================ */
const MEDIA_INVENTORY_STATE_TONE = Object.freeze({
  owned_best: 'ok',
  owned_upgradeable: 'teal',
  downloading: 'accent',
  subscribed: 'indigo',
  cloud_ready: 'warn',
  missing: 'neutral',
});

const MEDIA_TYPE_LABELS = Object.freeze({
  movie: '电影',
  tv: '剧集',
});

function isSafeMediaPosterUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > 512) return '';
  if (/[\s"'<>\\]/.test(s) || s.includes('..')) return '';
  if (
    s.startsWith('/api/media-hub/poster?') ||
    s.startsWith('/api/plugins/media-hub/poster?') ||
    (s.startsWith('/i/') && s.length > 3)
  ) {
    return s;
  }
  return '';
}

function renderMediaCardsBlock(block, idx = 0, renderOpts = {}) {
  const rawItems = Array.isArray(block.items)
    ? block.items
    : Array.isArray(block.cards)
      ? block.cards
      : Array.isArray(block.results)
        ? block.results
        : [];
  if (!rawItems.length) return '';

  const isInactive = Boolean(renderOpts?.isInactive);
  const badgeText = isInactive ? inactiveStatusText(renderOpts) : '';
  const layout = String(block.layout || '').trim().toLowerCase() === 'list' ? 'list' : 'grid';
  const subtitle = String(block.subtitle || block.description || block.desc || '').trim();

  const cardsHtml = rawItems
    .slice(0, 8)
    .map((item, cardIdx) => {
      if (!item || typeof item !== 'object') return '';
      const title = String(item.title || item.name || '').trim();
      if (!title) return '';
      const id = String(item.id || `media-${cardIdx + 1}`).trim();
      const tmdbId = Number.isInteger(Number(item.tmdbId)) && Number(item.tmdbId) > 0 ? Number(item.tmdbId) : 0;
      const mediaType = String(item.mediaType || item.media_type || 'other').trim().toLowerCase();
      const mediaTypeLabel = MEDIA_TYPE_LABELS[mediaType] || '';
      const originalTitle = String(item.originalTitle || item.original_title || '').trim();
      const year = item.year !== undefined && item.year !== null ? String(item.year).trim() : '';
      const posterUrl = isSafeMediaPosterUrl(item.posterUrl || item.poster_url || item.poster);
      const firstChar = Array.from(title)[0] || '影';

      const ratings = (Array.isArray(item.ratings) ? item.ratings : [])
        .filter((r) => r && typeof r === 'object' && String(r.source || '').trim() && String(r.score ?? '').trim())
        .slice(0, 3);
      const specs = (Array.isArray(item.specs) ? item.specs : [])
        .map((s) => String(s ?? '').trim())
        .filter(Boolean)
        .slice(0, 6);
      const inventory = (Array.isArray(item.inventory) ? item.inventory : [])
        .filter((inv) => inv && typeof inv === 'object' && String(inv.source || '').trim() && String(inv.label || '').trim())
        .slice(0, 5);
      const verdict = String(item.verdict || item.summary || '').trim();
      const actions = (Array.isArray(item.actions) ? item.actions : [])
        .map((a) => normalizeAction(a))
        .filter(Boolean)
        .slice(0, 3);

      const posterHtml = posterUrl
        ? `
          <div class="gui-media-poster">
            <img class="gui-media-poster-img" src="${esc(posterUrl)}" alt="${esc(title)}" loading="lazy" decoding="async" />
            <div class="gui-media-poster-fallback" hidden aria-hidden="true">
              ${ICONS.film}
              <span class="gui-media-poster-initial">${esc(firstChar)}</span>
            </div>
            ${mediaTypeLabel ? `<span class="gui-media-type-chip">${esc(mediaTypeLabel)}</span>` : ''}
          </div>
        `
        : `
          <div class="gui-media-poster is-fallback-only">
            <div class="gui-media-poster-fallback" aria-hidden="true">
              ${ICONS.film}
              <span class="gui-media-poster-initial">${esc(firstChar)}</span>
            </div>
            ${mediaTypeLabel ? `<span class="gui-media-type-chip">${esc(mediaTypeLabel)}</span>` : ''}
          </div>
        `;

      const ratingsHtml = ratings.length
        ? `<div class="gui-media-ratings">${ratings
            .map((r) => {
              const rTone = normTone(r.tone, 'neutral');
              return `<span class="gui-media-rating tone-${rTone}"><span class="gui-media-rating-src">${esc(r.source)}</span><strong class="gui-media-rating-score">${esc(r.score)}</strong></span>`;
            })
            .join('')}</div>`
        : '';

      const specsHtml = specs.length
        ? `<div class="gui-media-specs">${specs
            .map((sp) => `<span class="gui-media-spec-pill">${esc(sp)}</span>`)
            .join('')}</div>`
        : '';

      const inventoryHtml = inventory.length
        ? `<div class="gui-media-inventory">${inventory
            .map((inv) => {
              const st = String(inv.state || 'missing').trim().toLowerCase();
              const invTone = MEDIA_INVENTORY_STATE_TONE[st] || 'neutral';
              return `<span class="gui-media-inv-badge tone-${invTone}" data-inv-state="${esc(st)}"><i class="gui-status-dot" aria-hidden="true"></i><span class="gui-media-inv-src">${esc(inv.source)}</span><span class="gui-media-inv-label">${esc(inv.label)}</span></span>`;
            })
            .join('')}</div>`
        : '';

      const actionsHtml = actions.length
        ? `<div class="gui-media-actions">${actions
            .map((act) => renderNormalizedActionButtonHtml(act, { small: true, disabled: isInactive }))
            .join('')}</div>`
        : '';

      const metaSubParts = [];
      if (originalTitle && originalTitle !== title) metaSubParts.push(originalTitle);
      if (year) metaSubParts.push(year);
      const metaSubText = metaSubParts.join(' · ');

      return `
        <article class="gui-media-card" data-media-id="${esc(id)}"${tmdbId ? ` data-tmdb-id="${esc(tmdbId)}"` : ''}>
          ${posterHtml}
          <div class="gui-media-body">
            <div class="gui-media-head">
              <h5 class="gui-media-title">${renderInlineHashLabels(title)}</h5>
              ${metaSubText ? `<div class="gui-media-orig">${esc(metaSubText)}</div>` : ''}
            </div>
            ${ratingsHtml}
            ${specsHtml}
            ${inventoryHtml}
            ${verdict ? `<p class="gui-media-verdict">${renderInlineHashLabels(verdict)}</p>` : ''}
            ${actionsHtml}
          </div>
        </article>
      `;
    })
    .filter(Boolean)
    .join('');

  if (!cardsHtml) return '';

  const hasHeader = Boolean(
    String(block.title || block.heading || '').trim() ||
    String(block.badge || block.tag || '').trim() ||
    normalizeAction(block.action || block.headerAction)
  );
  const hasInteractiveActions = rawItems.some((item) => {
    const acts = Array.isArray(item?.actions) ? item.actions : [];
    return acts.some((a) => {
      const act = normalizeAction(a);
      return Boolean(act && (act.type === 'prompt' || act.type === 'fill' || act.type === 'client_action'));
    });
  });

  return `
    <section class="gui-block gui-block-media-cards${isInactive && hasInteractiveActions ? ' is-acted' : ''}" data-genui-type="media_cards" data-genui-block-idx="${esc(idx)}">
      ${renderBlockHeaderHtml(block, { statusBadge: hasHeader && hasInteractiveActions ? badgeText : '' })}
      ${subtitle ? `<p class="gui-media-subtitle">${renderInlineHashLabels(subtitle)}</p>` : ''}
      <div class="gui-media-grid${layout === 'list' ? ' is-list' : ''}">${cardsHtml}</div>
      ${!hasHeader && hasInteractiveActions && badgeText ? `<div class="gui-media-block-foot"><span class="gui-acted-badge" data-genui-acted-badge="1">${esc(badgeText)}</span></div>` : ''}
    </section>
  `;
}

/* ============================================================================
 * 10. Web Media Block (Doubao-style Image Gallery + 16:9 Playable Video Cards)
 * ============================================================================ */
const WEB_MEDIA_PLATFORM_LABELS = Object.freeze({
  bilibili: 'B站',
  youtube: 'YouTube',
  direct: '视频',
  web: '网页视频',
});

function isSafeExternalHttpUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > 2048 || /[\s"'<>\\]/.test(s)) return '';
  if (!/^https?:\/\/[^\s"'<>\\]+$/i.test(s)) return '';
  return s;
}

function isSafeWebMediaImageUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > 2048 || /[\s"'<>\\]/.test(s)) return '';
  if (/^(?:javascript|data|file|vbscript|blob):/i.test(s)) return '';
  if (s.startsWith('/api/') || (s.startsWith('/i/') && s.length > 3)) {
    return s.includes('..') ? '' : s;
  }
  return isSafeExternalHttpUrl(s);
}

function isAllowlistedVideoEmbedUrl(raw) {
  const s = isSafeExternalHttpUrl(raw);
  if (!s) return '';
  if (/^https:\/\/player\.bilibili\.com\/[^\s"'<>\\]+$/i.test(s)) return s;
  if (/^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{6,20}(?:[?#][^\s"'<>\\]*)?$/i.test(s)) return s;
  if (/^https:\/\/www\.youtube\.com\/embed\/[A-Za-z0-9_-]{6,20}(?:[?#][^\s"'<>\\]*)?$/i.test(s)) return s;
  return '';
}

function isSafeDirectVideoUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > 2048 || /[\s"'<>\\]/.test(s)) return '';
  if (/^(?:javascript|data|file|vbscript|blob):/i.test(s)) return '';
  const pathPart = s.split(/[?#]/)[0];
  if (!/\.(?:mp4|webm|mov)$/i.test(pathPart)) return '';
  if (s.startsWith('/api/')) return s.includes('..') ? '' : s;
  return /^https:\/\/[^\s"'<>\\]+$/i.test(s) ? s : '';
}

function extractWebMediaDomain(rawUrl, fallbackSource = '') {
  const cleanFallback = String(fallbackSource || '').trim();
  if (cleanFallback) return cleanFallback.slice(0, 48);
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (s.startsWith('/')) return '站内资源';
  try {
    const u = new URL(s);
    return u.hostname.replace(/^www\./i, '').slice(0, 48);
  } catch {
    return '';
  }
}

function deriveVideoEmbedFromUrl(rawUrl) {
  const s = isSafeExternalHttpUrl(rawUrl);
  if (!s) return null;
  const bvMatch = s.match(/(?:^|\/)(BV[0-9A-Za-z]{10,12})(?:[/?#]|$)/);
  if (/bilibili\.com/i.test(s) && bvMatch) {
    return {
      platform: 'bilibili',
      embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvMatch[1])}&high_quality=1&autoplay=1`,
    };
  }
  const ytWatchMatch = s.match(/(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&#/]|$)/i);
  if (ytWatchMatch) {
    return {
      platform: 'youtube',
      embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytWatchMatch[1])}?autoplay=1&rel=0`,
    };
  }
  if (isSafeDirectVideoUrl(s)) {
    return { platform: 'direct', embedUrl: s };
  }
  return null;
}

function normalizeWebMediaImage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const directUrl = isSafeWebMediaImageUrl(raw.url || raw.imageUrl || raw.src);
  const proxyUrl = isSafeWebMediaImageUrl(raw.proxyUrl || raw.proxy_url);
  const displaySrc = proxyUrl || directUrl;
  if (!displaySrc) return null;
  const fallbackSrc = directUrl && directUrl !== displaySrc ? directUrl : '';
  const sourceUrl = isSafeExternalHttpUrl(raw.sourceUrl || raw.source_url || raw.pageUrl || raw.page_url || directUrl);
  const title = String(raw.title || raw.alt || raw.caption || '').trim().slice(0, 140);
  const domain = extractWebMediaDomain(sourceUrl || directUrl || displaySrc, raw.source || raw.domain || raw.site);
  return {
    src: displaySrc,
    fallbackSrc,
    url: directUrl || displaySrc,
    title,
    domain,
    sourceUrl,
  };
}

function normalizeWebMediaVideo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawUrl = isSafeExternalHttpUrl(raw.url || raw.videoUrl || raw.sourceUrl || raw.source_url) || isSafeDirectVideoUrl(raw.url || raw.videoUrl);
  const sourceUrl = isSafeExternalHttpUrl(raw.sourceUrl || raw.source_url || raw.pageUrl || raw.page_url || raw.url);
  const rawEmbed = String(raw.embedUrl || raw.embed_url || '').trim();
  const explicitPlatform = String(raw.platform || '').trim().toLowerCase();

  let platform = ['bilibili', 'youtube', 'direct', 'web'].includes(explicitPlatform) ? explicitPlatform : '';
  let embedUrl = '';

  if (rawEmbed) {
    const allowEmbed = isAllowlistedVideoEmbedUrl(rawEmbed);
    if (allowEmbed) {
      embedUrl = allowEmbed;
      if (!platform) {
        platform = /bilibili\.com/i.test(allowEmbed) ? 'bilibili' : 'youtube';
      }
    } else {
      const directEmbed = isSafeDirectVideoUrl(rawEmbed);
      if (directEmbed) {
        embedUrl = directEmbed;
        platform = 'direct';
      }
    }
  }

  if (!embedUrl && (rawUrl || sourceUrl)) {
    const derived = deriveVideoEmbedFromUrl(rawUrl || sourceUrl);
    if (derived) {
      platform = platform && platform !== 'web' ? platform : derived.platform;
      embedUrl = derived.embedUrl;
    }
  }

  if (platform === 'bilibili' || platform === 'youtube') {
    embedUrl = isAllowlistedVideoEmbedUrl(embedUrl);
    if (!embedUrl) platform = 'web';
  } else if (platform === 'direct') {
    embedUrl = isSafeDirectVideoUrl(embedUrl || rawUrl);
    if (!embedUrl) platform = 'web';
  } else {
    platform = 'web';
    embedUrl = '';
  }

  const openHref = sourceUrl || rawUrl || '';
  if (!embedUrl && !openHref) return null;

  const proxyThumb = isSafeWebMediaImageUrl(raw.proxyThumbnail || raw.proxy_thumbnail || raw.proxyCover);
  const directThumb = isSafeWebMediaImageUrl(raw.thumbnail || raw.cover || raw.poster || raw.thumb);
  const coverSrc = proxyThumb || directThumb;
  const coverFallback = directThumb && directThumb !== coverSrc ? directThumb : '';
  const title = String(raw.title || raw.name || '').trim().slice(0, 140) || '网络视频';
  const duration = String(raw.duration || '').trim().slice(0, 24);
  const author = String(raw.author || raw.channel || raw.uploader || '').trim().slice(0, 60);
  const domain = extractWebMediaDomain(openHref || embedUrl, raw.source || raw.domain || raw.site);
  const platformLabel = WEB_MEDIA_PLATFORM_LABELS[platform] || '网页视频';

  return {
    title,
    platform,
    platformLabel,
    embedUrl,
    openHref,
    coverSrc,
    coverFallback,
    duration,
    author,
    domain,
  };
}

function renderWebMediaBlock(block, idx = 0) {
  const rawImages = Array.isArray(block.images)
    ? block.images
    : Array.isArray(block.photos)
      ? block.photos
      : [];
  const rawVideos = Array.isArray(block.videos) ? block.videos : [];

  const images = rawImages.map(normalizeWebMediaImage).filter(Boolean).slice(0, 12);
  const videos = rawVideos.map(normalizeWebMediaVideo).filter(Boolean).slice(0, 6);
  if (!images.length && !videos.length) return '';

  const groupId = nextSvgUid('wm');
  const subtitle = String(block.subtitle || block.description || block.desc || '').trim();
  const countParts = [];
  if (images.length) countParts.push(`${images.length} 张图`);
  if (videos.length) countParts.push(`${videos.length} 个视频`);
  const headerBlock =
    String(block.title || block.heading || '').trim() ||
    String(block.badge || block.tag || '').trim()
      ? block
      : { ...block, title: '相关图文与视频', badge: countParts.join(' · '), tone: 'accent' };

  const galleryPayload = images.map((img) => ({
    src: img.src,
    fallbackSrc: img.fallbackSrc,
    title: img.title,
    domain: img.domain,
    sourceUrl: img.sourceUrl,
  }));

  const imagesHtml = images.length
    ? `
      <div class="gui-web-media-images${images.length === 1 ? ' is-single' : images.length === 2 ? ' is-pair' : ''}" data-gui-wm-images-wrap="1">
        ${images
          .map((img, imgIdx) => {
            const caption = img.title || img.domain || '查看图片';
            return `
              <button
                type="button"
                class="gui-wm-img-card"
                data-gui-wm-lightbox-idx="${imgIdx}"
                data-gui-wm-group="${esc(groupId)}"
                title="${esc(caption)}"
              >
                <span class="gui-wm-img-frame">
                  <img
                    class="gui-wm-img"
                    src="${esc(img.src)}"
                    alt="${esc(img.title || '图片')}"
                    loading="lazy"
                    decoding="async"
                    referrerpolicy="no-referrer"
                    data-gui-wm-fallback-src="${esc(img.fallbackSrc)}"
                  />
                  ${img.domain ? `<span class="gui-wm-source-pill">${esc(img.domain)}</span>` : ''}
                </span>
                <span class="gui-wm-caption">${esc(caption)}</span>
              </button>
            `;
          })
          .join('')}
      </div>
    `
    : '';

  const videosHtml = videos.length
    ? `
      <div class="gui-web-media-videos${videos.length === 1 ? ' is-single' : ''}" data-gui-wm-videos-wrap="1">
        ${videos
          .map((vid) => {
            const metaText = [vid.author, vid.domain].filter(Boolean).join(' · ');
            const canEmbed = Boolean(vid.embedUrl && (vid.platform === 'bilibili' || vid.platform === 'youtube' || vid.platform === 'direct'));
            const coverHtml = vid.coverSrc
              ? `
                <img
                  class="gui-wm-vid-cover"
                  src="${esc(vid.coverSrc)}"
                  alt="${esc(vid.title)}"
                  loading="lazy"
                  decoding="async"
                  referrerpolicy="no-referrer"
                  data-gui-wm-fallback-src="${esc(vid.coverFallback)}"
                />
                <div class="gui-wm-vid-placeholder" hidden aria-hidden="true">${ICONS.video}<span>${esc(vid.platformLabel)}</span></div>
              `
              : `<div class="gui-wm-vid-placeholder" aria-hidden="true">${ICONS.video}<span>${esc(vid.platformLabel)}</span></div>`;

            return `
              <article class="gui-wm-vid-card">
                <div class="gui-wm-vid-stage">
                  ${coverHtml}
                  <div class="gui-wm-vid-scrim" aria-hidden="true"></div>
                  <span class="gui-wm-platform-pill is-${esc(vid.platform)}">${esc(vid.platformLabel)}</span>
                  ${vid.duration ? `<span class="gui-wm-duration-pill">${esc(vid.duration)}</span>` : ''}
                  <button
                    type="button"
                    class="gui-wm-play-btn"
                    data-gui-wm-play="1"
                    data-gui-wm-platform="${esc(vid.platform)}"
                    data-gui-wm-embed="${esc(vid.embedUrl)}"
                    data-gui-wm-url="${esc(vid.openHref)}"
                    data-gui-wm-title="${esc(vid.title)}"
                    title="${esc(canEmbed ? `点击播放：${vid.title}` : `前往原站观看：${vid.title}`)}"
                    aria-label="${esc(canEmbed ? `播放视频：${vid.title}` : `打开视频：${vid.title}`)}"
                  >${ICONS.play}</button>
                </div>
                <div class="gui-wm-vid-meta">
                  <h5 class="gui-wm-vid-title">${esc(vid.title)}</h5>
                  <div class="gui-wm-vid-sub">
                    <span class="gui-wm-vid-author">${esc(metaText || vid.platformLabel)}</span>
                    ${
                      vid.openHref
                        ? `<a class="gui-wm-ext-link" href="${esc(vid.openHref)}" target="_blank" rel="noopener noreferrer">原站观看 ${ICONS.arrowUpRight}</a>`
                        : ''
                    }
                  </div>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `
    : '';

  return `
    <section
      class="gui-block gui-block-web-media"
      data-genui-type="web_media"
      data-genui-block-idx="${esc(idx)}"
      data-gui-wm-group="${esc(groupId)}"
      data-gui-wm-gallery="${esc(JSON.stringify(galleryPayload))}"
    >
      ${renderBlockHeaderHtml(headerBlock)}
      ${subtitle ? `<p class="gui-wm-subtitle">${renderInlineHashLabels(subtitle)}</p>` : ''}
      ${imagesHtml}
      ${videosHtml}
    </section>
  `;
}

let activeWebMediaLightboxCleanup = null;

export function openWebMediaLightbox(items, startIdx = 0) {
  if (typeof document === 'undefined' || !document.body) return () => {};
  const list = (Array.isArray(items) ? items : [])
    .map((it) => {
      if (!it || typeof it !== 'object') return null;
      const src = isSafeWebMediaImageUrl(it.src || it.proxyUrl || it.url);
      if (!src) return null;
      const rawFallback = isSafeWebMediaImageUrl(it.fallbackSrc || it.url);
      const fallbackSrc = rawFallback && rawFallback !== src ? rawFallback : '';
      const sourceUrl = isSafeExternalHttpUrl(it.sourceUrl || it.pageUrl || it.url);
      const title = String(it.title || it.alt || '').trim();
      const domain = extractWebMediaDomain(sourceUrl || src, it.domain || it.source);
      return { src, fallbackSrc, sourceUrl, title, domain };
    })
    .filter(Boolean);

  if (!list.length) return () => {};

  if (typeof activeWebMediaLightboxCleanup === 'function') {
    activeWebMediaLightboxCleanup();
  }

  let curIdx = Math.max(0, Math.min(Number(startIdx) || 0, list.length - 1));
  const overlay = document.createElement('div');
  overlay.className = 'gui-wm-lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '图片预览');

  const multi = list.length > 1;
  overlay.innerHTML = `
    <div class="gui-wm-lb-topbar">
      <div class="gui-wm-lb-left">
        <span class="gui-wm-lb-counter" data-lb-counter="1"></span>
        <span class="gui-wm-lb-domain" data-lb-domain="1" hidden></span>
      </div>
      <div class="gui-wm-lb-right">
        <a class="gui-wm-lb-source-btn" data-lb-source="1" href="#" target="_blank" rel="noopener noreferrer" hidden>查看来源 ${ICONS.arrowUpRight}</a>
        <button type="button" class="gui-wm-lb-close-btn" data-lb-close="1" aria-label="关闭预览">${ICONS.x}</button>
      </div>
    </div>
    <div class="gui-wm-lb-stage" data-lb-backdrop="1">
      ${multi ? `<button type="button" class="gui-wm-lb-nav is-prev" data-lb-prev="1" aria-label="上一张">${ICONS.chevronLeft}</button>` : ''}
      <figure class="gui-wm-lb-figure">
        <img class="gui-wm-lb-img" data-lb-img="1" src="" alt="" referrerpolicy="no-referrer" />
        <div class="gui-wm-lb-error" data-lb-error="1" hidden>图片加载失败，请点击右上角「查看来源」访问原图</div>
      </figure>
      ${multi ? `<button type="button" class="gui-wm-lb-nav is-next" data-lb-next="1" aria-label="下一张">${ICONS.chevronRight}</button>` : ''}
    </div>
    <div class="gui-wm-lb-bottom">
      <div class="gui-wm-lb-caption" data-lb-caption="1"></div>
      ${
        multi
          ? `<div class="gui-wm-lb-thumbs" data-lb-thumbs="1">${list
              .map(
                (it, i) =>
                  `<button type="button" class="gui-wm-lb-thumb" data-lb-thumb-idx="${i}" aria-label="第 ${i + 1} 张"><img src="${esc(it.src)}" alt="" loading="lazy" referrerpolicy="no-referrer" /></button>`
              )
              .join('')}</div>`
          : ''
      }
    </div>
  `;

  const imgEl = overlay.querySelector('[data-lb-img="1"]');
  const errEl = overlay.querySelector('[data-lb-error="1"]');
  const counterEl = overlay.querySelector('[data-lb-counter="1"]');
  const domainEl = overlay.querySelector('[data-lb-domain="1"]');
  const sourceEl = overlay.querySelector('[data-lb-source="1"]');
  const captionEl = overlay.querySelector('[data-lb-caption="1"]');
  const thumbsWrap = overlay.querySelector('[data-lb-thumbs="1"]');

  const renderCurrent = () => {
    const item = list[curIdx];
    if (!item) return;
    if (counterEl) counterEl.textContent = `${curIdx + 1} / ${list.length}`;
    if (domainEl) {
      domainEl.textContent = item.domain || '';
      domainEl.hidden = !item.domain;
    }
    if (sourceEl) {
      if (item.sourceUrl) {
        sourceEl.href = item.sourceUrl;
        sourceEl.hidden = false;
      } else {
        sourceEl.removeAttribute('href');
        sourceEl.hidden = true;
      }
    }
    if (captionEl) {
      captionEl.textContent = item.title || item.domain || '图片预览';
    }
    if (errEl) errEl.hidden = true;
    if (imgEl) {
      delete imgEl.dataset.guiWmFallbackTried;
      imgEl.hidden = false;
      imgEl.src = item.src;
      imgEl.alt = item.title || '图片预览';
    }
    if (thumbsWrap) {
      for (const tb of thumbsWrap.querySelectorAll('[data-lb-thumb-idx]')) {
        const isCur = Number(tb.getAttribute('data-lb-thumb-idx')) === curIdx;
        tb.classList.toggle('is-active', isCur);
        tb.setAttribute('aria-current', isCur ? 'true' : 'false');
      }
    }
  };

  const step = (delta) => {
    if (list.length <= 1) return;
    curIdx = (curIdx + delta + list.length) % list.length;
    renderCurrent();
  };

  const close = () => {
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
    if (activeWebMediaLightboxCleanup === close) {
      activeWebMediaLightboxCleanup = null;
    }
  };

  const onKeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      step(1);
    }
  };

  imgEl?.addEventListener('error', () => {
    const item = list[curIdx];
    if (item?.fallbackSrc && imgEl.dataset.guiWmFallbackTried !== '1') {
      imgEl.dataset.guiWmFallbackTried = '1';
      imgEl.src = item.fallbackSrc;
      return;
    }
    imgEl.hidden = true;
    if (errEl) errEl.hidden = false;
  });

  overlay.addEventListener('click', (e) => {
    if (e.target?.closest?.('[data-lb-close="1"]')) {
      close();
      return;
    }
    if (e.target?.closest?.('[data-lb-prev="1"]')) {
      step(-1);
      return;
    }
    if (e.target?.closest?.('[data-lb-next="1"]')) {
      step(1);
      return;
    }
    const thumbBtn = e.target?.closest?.('[data-lb-thumb-idx]');
    if (thumbBtn) {
      const idxNum = Number(thumbBtn.getAttribute('data-lb-thumb-idx'));
      if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum < list.length) {
        curIdx = idxNum;
        renderCurrent();
      }
      return;
    }
    if (e.target === overlay || e.target?.getAttribute?.('data-lb-backdrop') === '1') {
      close();
    }
  });

  document.addEventListener('keydown', onKeydown);
  document.body.appendChild(overlay);
  activeWebMediaLightboxCleanup = close;
  renderCurrent();
  return close;
}

/* ============================================================================
 * Public API: hasInteractiveGenUiBlocks, renderGenUiBlocksHtml & bindGenUiInteractions
 * ============================================================================ */
export function hasInteractiveGenUiBlocks(uiBlocks) {
  const list = Array.isArray(uiBlocks) ? uiBlocks : uiBlocks && typeof uiBlocks === 'object' ? [uiBlocks] : [];
  for (const block of list) {
    if (!block || typeof block !== 'object') continue;
    const type = String(block.type || block.kind || '').trim().toLowerCase();
    if (type === 'choices' || type === 'choice' || type === 'poll' || type === 'questions' || type === 'decision') {
      if (normalizeChoicesQuestions(block).length > 0) return true;
      continue;
    }
    if (type === 'checklist' || type === 'multi_select' || type === 'upgrade_review') {
      if (normalizeChecklistGroups(block).length > 0) return true;
      continue;
    }
    if (type === 'comparison' || type === 'compare' || type === 'options') {
      const rawOptions = Array.isArray(block.options)
        ? block.options
        : Array.isArray(block.plans)
          ? block.plans
          : Array.isArray(block.items)
            ? block.items
            : [];
      if (rawOptions.some((o) => o && typeof o === 'object')) return true;
      continue;
    }
    if (type === 'media_cards' || type === 'media_gallery') {
      const rawItems = Array.isArray(block.items)
        ? block.items
        : Array.isArray(block.cards)
          ? block.cards
          : Array.isArray(block.results)
            ? block.results
            : [];
      const hasInteractiveAction = rawItems.some((card) => {
        if (!card || typeof card !== 'object') return false;
        const acts = Array.isArray(card.actions) ? card.actions : [];
        return acts.some((item) => {
          const act = normalizeAction(item);
          return Boolean(act && (act.type === 'prompt' || act.type === 'fill' || act.type === 'client_action'));
        });
      });
      if (hasInteractiveAction) return true;
      continue;
    }
    if (type === 'actions' || type === 'buttons') {
      const raw = Array.isArray(block.actions)
        ? block.actions
        : Array.isArray(block.buttons)
          ? block.buttons
          : Array.isArray(block.items)
            ? block.items
            : [];
      const hasInteractiveAction = raw.some((item) => {
        const act = normalizeAction(item);
        return Boolean(act && (act.type === 'prompt' || act.type === 'fill' || act.type === 'client_action'));
      });
      if (hasInteractiveAction) return true;
    }
  }
  return false;
}

function renderSingleBlock(block, renderOpts = {}, idx = 0) {
  if (!block || typeof block !== 'object') return '';
  const compact = Boolean(renderOpts?.compact);
  const type = String(block.type || block.kind || '').trim().toLowerCase();
  if (type === 'metrics' || type === 'kpi' || type === 'stats') return renderMetricsBlock(block, compact);
  if (type === 'chart' || type === 'bar' || type === 'line' || type === 'donut') {
    const normalized = type === 'chart' ? block : { ...block, chartType: type };
    return renderChartBlock(normalized, compact);
  }
  if (type === 'table' || type === 'grid') return renderTableBlock(block);
  if (type === 'comparison' || type === 'compare' || type === 'options') return renderComparisonBlock(block, renderOpts);
  if (type === 'steps' || type === 'timeline' || type === 'roadmap') return renderStepsBlock(block);
  if (type === 'kv' || type === 'properties' || type === 'details') return renderKvBlock(block, compact);
  if (type === 'actions' || type === 'buttons') return renderActionsBlock(block, renderOpts);
  if (type === 'choices' || type === 'choice' || type === 'poll' || type === 'questions' || type === 'decision') {
    return renderChoicesBlock(block, renderOpts);
  }
  if (type === 'checklist' || type === 'multi_select' || type === 'upgrade_review') {
    return renderChecklistBlock(block, renderOpts);
  }
  if (type === 'media_cards' || type === 'media_gallery') {
    return renderMediaCardsBlock(block, idx, renderOpts);
  }
  if (type === 'web_media' || type === 'web_gallery' || type === 'web_media_gallery') {
    return renderWebMediaBlock(block, idx);
  }
  return '';
}

export function renderGenUiBlocksHtml(uiBlocks, opts = {}) {
  const { compact = false, acted = false, stale = false, msgId = '' } = opts || {};
  const list = Array.isArray(uiBlocks) ? uiBlocks : uiBlocks && typeof uiBlocks === 'object' ? [uiBlocks] : [];
  if (!list.length) return '';

  const cleanMsgId = String(msgId || '').trim();
  const renderOpts = {
    compact: Boolean(compact),
    isInactive: Boolean(acted || stale),
    acted: Boolean(acted),
    stale: Boolean(stale),
    msgId: cleanMsgId,
  };

  const html = list.map((b, idx) => renderSingleBlock(b, renderOpts, idx)).filter(Boolean).join('');
  if (!html) return '';
  const msgIdAttr = cleanMsgId ? ` data-genui-msg-id="${esc(cleanMsgId)}"` : '';
  return `<div class="gui-stack gui-blocks${compact ? ' is-compact' : ''}" data-genui-root="1"${msgIdAttr}>${html}</div>`;
}

function getGenUiMsgId(el) {
  return (
    el?.closest?.('[data-genui-msg-id]')?.getAttribute('data-genui-msg-id') ||
    el?.closest?.('.gui-blocks, .gui-stack')?.dataset?.genuiMsgId ||
    el?.closest?.('[data-msg-id]')?.getAttribute('data-msg-id') ||
    ''
  );
}

function markBlockActed(block, badgeText = '已操作') {
  if (!block) return;
  block.classList.add('is-acted');

  const disableSelectors = [
    'button[data-genui-action="prompt"]',
    'button[data-genui-action="fill"]',
    'button[data-genui-action="comparison-pick"]',
    'button[data-genui-choice-instant]',
    'button[data-genui-choice-opt]',
    'button[data-genui-choice-submit]',
    'button[data-genui-choice-fill]',
    'input[data-genui-choice-note]',
  ].join(', ');

  for (const ctrl of block.querySelectorAll(disableSelectors)) {
    ctrl.disabled = true;
    ctrl.setAttribute('aria-disabled', 'true');
  }

  const existingBadge = block.querySelector('[data-genui-acted-badge]');
  if (existingBadge) {
    existingBadge.textContent = badgeText;
    return;
  }

  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return;
  }

  const badgeEl = document.createElement('span');
  badgeEl.className = 'gui-acted-badge';
  badgeEl.setAttribute('data-genui-acted-badge', '1');
  badgeEl.textContent = badgeText;

  const head = block.querySelector(':scope > .gui-head');
  if (head) {
    let right = head.querySelector('.gui-head-right');
    if (!right) {
      right = document.createElement('div');
      right.className = 'gui-head-right';
      head.appendChild(right);
    }
    right.prepend(badgeEl);
    return;
  }

  const targetContainer =
    block.querySelector('.gui-cmp-foot-actions') ||
    block.querySelector('.gui-choice-footer-actions') ||
    block.querySelector('.gui-checklist-footer-actions') ||
    block.querySelector('.gui-actions-row') ||
    block;
  targetContainer.appendChild(badgeEl);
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
const posterErrorBoundRoots = new WeakSet();

export function bindGenUiInteractions(
  rootEl,
  { onNavigate, onSendPrompt, onCopy, onClientAction, onFillComposer, onInteractiveActed } = {}
) {
  if (!rootEl || typeof rootEl.addEventListener !== 'function') return () => {};

  const nextHandlers = { onNavigate, onSendPrompt, onCopy, onClientAction, onFillComposer, onInteractiveActed };
  const existing = boundRoots.get(rootEl);
  if (existing) {
    existing.handlers = nextHandlers;
    return existing.cleanup;
  }

  const record = {
    handlers: nextHandlers,
    cleanup: () => {},
  };

  const handleClick = async (event) => {
    const {
      onNavigate: navCb,
      onSendPrompt: promptCb,
      onCopy: copyCb,
      onClientAction: clientActionCb,
      onFillComposer: fillCb,
      onInteractiveActed: actedCb,
    } = record.handlers;

    // 1. Choices: instant single-select click
    const instantChoiceBtn = event.target?.closest?.('[data-genui-choice-instant]');
    if (instantChoiceBtn && rootEl.contains(instantChoiceBtn)) {
      if (instantChoiceBtn.disabled) return;
      const block = instantChoiceBtn.closest('.gui-block[data-genui-type="choices"]');
      if (!block || block.classList.contains('is-acted')) return;

      const label = instantChoiceBtn.getAttribute('data-genui-label') || '';
      const prompt = instantChoiceBtn.getAttribute('data-genui-prompt') || label;
      if (!prompt) return;

      instantChoiceBtn.classList.add('is-selected');
      instantChoiceBtn.setAttribute('aria-pressed', 'true');
      markBlockActed(block, label ? `已选择：${label}` : '已选择');

      if (typeof promptCb === 'function') {
        promptCb(prompt, { label, el: instantChoiceBtn, type: 'choices' });
      }
      if (typeof actedCb === 'function') {
        actedCb(getGenUiMsgId(block), { type: 'choices', label, prompt, block });
      }
      return;
    }

    // 2. Choices: multi-question / multi-select option toggle
    const choiceOptBtn = event.target?.closest?.('[data-genui-choice-opt]');
    if (choiceOptBtn && rootEl.contains(choiceOptBtn)) {
      if (choiceOptBtn.disabled) return;
      const block = choiceOptBtn.closest('.gui-block[data-genui-type="choices"]');
      const qEl = choiceOptBtn.closest('[data-genui-choice-q]');
      if (!block || !qEl || block.classList.contains('is-acted')) return;

      const isMulti = qEl.getAttribute('data-q-multi') === '1';
      if (isMulti) {
        const nextSelected = !choiceOptBtn.classList.contains('is-selected');
        choiceOptBtn.classList.toggle('is-selected', nextSelected);
        choiceOptBtn.setAttribute('aria-pressed', nextSelected ? 'true' : 'false');
      } else {
        for (const sibling of qEl.querySelectorAll('[data-genui-choice-opt]')) {
          const isTarget = sibling === choiceOptBtn;
          sibling.classList.toggle('is-selected', isTarget);
          sibling.setAttribute('aria-pressed', isTarget ? 'true' : 'false');
        }
      }
      syncChoicesBlockState(block);
      return;
    }

    // 3. Choices: multi-question / multi-select submit
    const choiceSubmitBtn = event.target?.closest?.('[data-genui-choice-submit]');
    if (choiceSubmitBtn && rootEl.contains(choiceSubmitBtn)) {
      if (choiceSubmitBtn.disabled) return;
      const block = choiceSubmitBtn.closest('.gui-block[data-genui-type="choices"]');
      if (!block || block.classList.contains('is-acted')) return;

      const { prompt, answeredQuestions, selectedCount } = buildChoicesPrompt(block);
      if (!prompt) return;

      const label = choiceSubmitBtn.getAttribute('data-genui-label') || '确认提交';
      choiceSubmitBtn.classList.add('is-submitted');
      const lblEl = choiceSubmitBtn.querySelector('.gui-action-label');
      if (lblEl) lblEl.textContent = '已提交';
      markBlockActed(block, '已提交');

      if (typeof promptCb === 'function') {
        promptCb(prompt, { label, el: choiceSubmitBtn, type: 'choices', answeredQuestions, selectedCount });
      }
      if (typeof actedCb === 'function') {
        actedCb(getGenUiMsgId(block), { type: 'choices', label, prompt, block, answeredQuestions, selectedCount });
      }
      return;
    }

    // 4. Choices: fill composer with selected options + note
    const choiceFillBtn = event.target?.closest?.('[data-genui-choice-fill]');
    if (choiceFillBtn && rootEl.contains(choiceFillBtn)) {
      if (choiceFillBtn.disabled) return;
      const block = choiceFillBtn.closest('.gui-block[data-genui-type="choices"]');
      if (!block || block.classList.contains('is-acted')) return;

      const { prompt } = buildChoicesPrompt(block);
      if (typeof fillCb === 'function') {
        fillCb(prompt, { label: '填入输入框', block, el: choiceFillBtn });
      }
      return;
    }

    // 5. Checklist: select/deselect group
    const selectGroupBtn = event.target?.closest?.('[data-genui-checklist-select-group]');
    if (selectGroupBtn && rootEl.contains(selectGroupBtn)) {
      if (selectGroupBtn.disabled) return;
      const groupEl = selectGroupBtn.closest('[data-genui-checklist-group]');
      const block = selectGroupBtn.closest('.gui-block[data-genui-type="checklist"]');
      if (groupEl && block && !block.classList.contains('is-acted')) {
        const inputs = Array.from(groupEl.querySelectorAll('input[data-genui-checklist-item]'));
        const allChecked = inputs.length > 0 && inputs.every((inp) => Boolean(inp.checked));
        const nextChecked = !allChecked;
        for (const inp of inputs) {
          inp.checked = nextChecked;
        }
        syncChecklistBlockState(block);
      }
      return;
    }

    // 6. Checklist: submit selected items
    const submitChecklistBtn = event.target?.closest?.('[data-genui-checklist-submit]');
    if (submitChecklistBtn && rootEl.contains(submitChecklistBtn)) {
      if (submitChecklistBtn.disabled) return;
      const block = submitChecklistBtn.closest('.gui-block[data-genui-type="checklist"]');
      if (!block) return;
      const { checkedCount, prompt } = buildChecklistPrompt(block);
      if (checkedCount === 0 || !prompt) return;

      const label =
        submitChecklistBtn.getAttribute('data-genui-label') ||
        block.getAttribute('data-genui-checklist-submit-label') ||
        '交由 Agent 执行已选项';
      if (typeof promptCb === 'function') {
        promptCb(prompt, { label, el: submitChecklistBtn, type: 'checklist' });
      }
      if (typeof actedCb === 'function') {
        actedCb(getGenUiMsgId(block), { type: 'checklist', label, prompt, checkedCount, block });
      }

      clearChecklistSubmitTimer(submitChecklistBtn);
      submitChecklistBtn.classList.add('is-submitted');
      const lblEl = submitChecklistBtn.querySelector('.gui-action-label');
      if (lblEl) lblEl.textContent = `已提交给 Agent 执行 (${checkedCount} 项)`;
      const timer = setTimeout(() => {
        checklistSubmitTimers.delete(submitChecklistBtn);
        submitChecklistBtn.classList.remove('is-submitted');
        const currentCount = Array.from(block.querySelectorAll('input[data-genui-checklist-item]')).filter(
          (inp) => Boolean(inp.checked)
        ).length;
        submitChecklistBtn.disabled = block.classList.contains('is-acted') || currentCount === 0;
        if (lblEl) lblEl.textContent = `${label} (${currentCount})`;
      }, 2400);
      if (typeof timer?.unref === 'function') timer.unref();
      checklistSubmitTimers.set(submitChecklistBtn, timer);
      return;
    }

    // 6.5. Web Media: gallery image lightbox click
    const wmImgBtn = event.target?.closest?.('[data-gui-wm-lightbox-idx]');
    if (wmImgBtn && rootEl.contains(wmImgBtn)) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const block = wmImgBtn.closest('.gui-block[data-genui-type="web_media"]');
      const rawJson = block?.getAttribute?.('data-gui-wm-gallery') || '';
      const rawIdx = Number(wmImgBtn.getAttribute('data-gui-wm-lightbox-idx'));
      let gallery = [];
      try {
        const parsed = rawJson ? JSON.parse(rawJson) : [];
        if (Array.isArray(parsed)) gallery = parsed;
      } catch {
        gallery = [];
      }
      if (gallery.length) {
        const brokenIndices = new Set(
          Array.from(block?.querySelectorAll?.('.gui-wm-img-card.is-broken') || []).map((el) =>
            Number(el.getAttribute('data-gui-wm-lightbox-idx'))
          )
        );
        const visibleItems = [];
        let mappedStart = 0;
        gallery.forEach((item, i) => {
          if (brokenIndices.has(i)) return;
          if (i === rawIdx) mappedStart = visibleItems.length;
          visibleItems.push(item);
        });
        openWebMediaLightbox(visibleItems.length ? visibleItems : gallery, mappedStart);
      }
      return;
    }

    // 6.6. Web Media: inline Markdown image card click -> shared fullscreen lightbox
    const wmInlineImgBtn = event.target?.closest?.('[data-gui-wm-inline-img]');
    if (wmInlineImgBtn && rootEl.contains(wmInlineImgBtn)) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const scopeEl =
        wmInlineImgBtn.closest?.('.ac-msg-body, .ac-msg-text, .ac-digest-drawer-md, .gui-stack') || rootEl;
      const cardEls = Array.from(scopeEl.querySelectorAll?.('[data-gui-wm-inline-img]') || []).filter(
        (el) => !el.hidden && !el.classList?.contains?.('is-broken')
      );
      const targets = cardEls.length ? cardEls : [wmInlineImgBtn];
      const items = targets
        .map((el) => ({
          src: el.getAttribute('data-gui-wm-src') || '',
          fallbackSrc: el.getAttribute('data-gui-wm-fallback-src') || '',
          title: el.getAttribute('data-gui-wm-title') || '',
          domain: el.getAttribute('data-gui-wm-domain') || '',
          sourceUrl: el.getAttribute('data-gui-wm-source-url') || '',
        }))
        .filter((it) => Boolean(it.src));
      const clickedIdx = Math.max(0, targets.indexOf(wmInlineImgBtn));
      if (items.length) {
        openWebMediaLightbox(items, clickedIdx);
      }
      return;
    }

    // 6.7. Web Media: 16:9 video play button (allowlisted iframe / direct video / external tab)
    const wmPlayBtn = event.target?.closest?.('[data-gui-wm-play]');
    if (wmPlayBtn && rootEl.contains(wmPlayBtn)) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const platform = String(wmPlayBtn.getAttribute('data-gui-wm-platform') || 'web').trim().toLowerCase();
      const embedUrl = String(wmPlayBtn.getAttribute('data-gui-wm-embed') || '').trim();
      const openHref = String(wmPlayBtn.getAttribute('data-gui-wm-url') || '').trim();
      const vidTitle = String(wmPlayBtn.getAttribute('data-gui-wm-title') || '视频播放').trim();
      const stageEl = wmPlayBtn.closest?.('.gui-wm-vid-stage');

      if ((platform === 'bilibili' || platform === 'youtube') && stageEl) {
        const verifiedEmbed = isAllowlistedVideoEmbedUrl(embedUrl);
        if (verifiedEmbed) {
          stageEl.classList.add('is-playing');
          stageEl.innerHTML = `<iframe class="gui-wm-iframe" src="${esc(verifiedEmbed)}" title="${esc(vidTitle)}" allowfullscreen loading="lazy" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"></iframe>`;
          return;
        }
      }

      if (platform === 'direct' && stageEl) {
        const verifiedDirect = isSafeDirectVideoUrl(embedUrl || openHref);
        if (verifiedDirect) {
          stageEl.classList.add('is-playing');
          stageEl.innerHTML = `<video class="gui-wm-video" controls autoplay playsinline preload="metadata" src="${esc(verifiedDirect)}"></video>`;
          return;
        }
      }

      const safeExt = isSafeExternalHttpUrl(openHref || embedUrl);
      if (safeExt && typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(safeExt, '_blank', 'noopener,noreferrer');
      }
      return;
    }

    // 7. Standard actions (client_action, navigate, fill, comparison-pick, prompt, copy)
    const btn = event.target?.closest?.('[data-genui-action]');
    if (!btn || !rootEl.contains(btn)) return;

    const action = String(btn.getAttribute('data-genui-action') || '').trim().toLowerCase();
    const label = btn.getAttribute('data-genui-label') || '';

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
      const messageId = getGenUiMsgId(btn);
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

    if (action === 'fill') {
      if (btn.disabled) return;
      const prompt = btn.getAttribute('data-genui-prompt') || '';
      const block = btn.closest('.gui-block');
      if (typeof fillCb === 'function') {
        fillCb(prompt, { label, block, el: btn });
      }
      return;
    }

    if (action === 'comparison-pick') {
      if (btn.disabled) return;
      const block = btn.closest('.gui-block[data-genui-type="comparison"]');
      if (block && block.classList.contains('is-acted')) return;
      const prompt = btn.getAttribute('data-genui-prompt') || (label ? `选择「${label}」` : '选择此方案');
      if (!prompt) return;

      const card = btn.closest('.gui-cmp-card');
      if (card) card.classList.add('is-selected');
      if (block) {
        markBlockActed(block, label ? `已选择：${label}` : '已选择');
      }
      if (typeof promptCb === 'function') {
        promptCb(prompt, { label, el: btn, type: 'comparison' });
      }
      if (typeof actedCb === 'function') {
        actedCb(getGenUiMsgId(block || btn), { type: 'comparison', label, prompt, block });
      }
      return;
    }

    if (action === 'prompt') {
      if (btn.disabled) return;
      const block = btn.closest('.gui-block');
      const blockType = block?.getAttribute('data-genui-type') || '';
      const isSingleActBlock = blockType === 'actions';
      if (isSingleActBlock && block.classList.contains('is-acted')) return;
      if (blockType === 'media_cards' && btn.dataset?.mediaCardBusy === '1') return;

      const prompt = btn.getAttribute('data-genui-prompt') || label;
      if (!prompt) return;

      if (isSingleActBlock) {
        btn.classList.add('is-selected');
        markBlockActed(block, '已发送');
      } else if (blockType === 'media_cards') {
        // Brief per-button feedback only — never lock sibling movie cards in the wall
        if (btn.dataset) btn.dataset.mediaCardBusy = '1';
        btn.classList.add('is-selected');
        btn.disabled = true;
        const timer = setTimeout(() => {
          btn.disabled = false;
          btn.classList.remove('is-selected');
          if (btn.dataset) delete btn.dataset.mediaCardBusy;
        }, 900);
        if (typeof timer?.unref === 'function') timer.unref();
      }
      if (typeof promptCb === 'function') {
        promptCb(prompt, { label, el: btn, type: blockType || 'actions' });
      }
      if (typeof actedCb === 'function') {
        actedCb(getGenUiMsgId(block || btn), {
          type: blockType || 'actions',
          label,
          prompt,
          block,
        });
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
    const noteInput = event.target?.closest?.('[data-genui-choice-note]');
    if (noteInput && rootEl.contains(noteInput)) {
      const block = noteInput.closest('.gui-block[data-genui-type="choices"]');
      if (block) syncChoicesBlockState(block);
      return;
    }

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

  const handleKeydown = (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey) return;
    const noteInput = event.target?.closest?.('[data-genui-choice-note]');
    if (!noteInput || !rootEl.contains(noteInput)) return;
    const block = noteInput.closest('.gui-block[data-genui-type="choices"]');
    if (!block || block.classList.contains('is-acted')) return;
    const submitBtn = block.querySelector('[data-genui-choice-submit]');
    if (submitBtn && !submitBtn.disabled) {
      event.preventDefault();
      submitBtn.click();
    }
  };

  const handleChange = (event) => {
    const checkbox = event.target?.closest?.('input[data-genui-checklist-item]');
    if (!checkbox || !rootEl.contains(checkbox)) return;
    const block = checkbox.closest('.gui-block[data-genui-type="checklist"]');
    if (!block || block.classList.contains('is-acted')) return;
    syncChecklistBlockState(block);
  };

  const handleMediaPosterError = (event) => {
    const target = event?.target;
    if (!target || !rootEl.contains(target)) return;

    // 1) Media cards poster fallback
    const isPosterImg = Boolean(
      target.classList?.contains?.('gui-media-poster-img') ||
        target.matches?.('.gui-media-poster-img')
    );
    if (isPosterImg) {
      target.hidden = true;
      if (target.style) target.style.display = 'none';
      const posterBox = target.closest?.('.gui-media-poster');
      const fallback = posterBox?.querySelector?.('.gui-media-poster-fallback');
      if (fallback) {
        fallback.hidden = false;
        if (typeof fallback.removeAttribute === 'function') {
          fallback.removeAttribute('hidden');
        }
      }
      return;
    }

    // 2) Web Media gallery / inline Markdown image fallback & clean removal
    const isWmImg = Boolean(
      target.classList?.contains?.('gui-wm-img') ||
        target.classList?.contains?.('gui-wm-inline-img') ||
        target.matches?.('.gui-wm-img, .gui-wm-inline-img')
    );
    if (isWmImg) {
      const fallbackSrc = isSafeWebMediaImageUrl(target.getAttribute?.('data-gui-wm-fallback-src') || '');
      const curSrc = String(target.getAttribute?.('src') || target.src || '');
      if (fallbackSrc && fallbackSrc !== curSrc && target.dataset?.guiWmFallbackTried !== '1') {
        if (target.dataset) target.dataset.guiWmFallbackTried = '1';
        target.setAttribute?.('src', fallbackSrc);
        target.src = fallbackSrc;
        return;
      }
      const card = target.closest?.('.gui-wm-img-card, .gui-wm-inline-img-card');
      if (card) {
        card.classList?.add?.('is-broken');
        card.hidden = true;
        if (card.style) card.style.display = 'none';
        const strip = card.closest?.('[data-gui-wm-images-wrap="1"], .gui-wm-inline-strip');
        if (strip) {
          const remaining = Array.from(
            strip.querySelectorAll?.('.gui-wm-img-card, .gui-wm-inline-img-card') || []
          ).filter((el) => !el.hidden && !el.classList?.contains?.('is-broken'));
          if (remaining.length === 0) {
            strip.hidden = true;
            if (strip.style) strip.style.display = 'none';
            const wmBlock = strip.closest?.('.gui-block[data-genui-type="web_media"]');
            if (wmBlock && !wmBlock.querySelector?.('[data-gui-wm-videos-wrap="1"]')) {
              wmBlock.hidden = true;
              if (wmBlock.style) wmBlock.style.display = 'none';
            }
          }
        }
      } else {
        target.hidden = true;
        if (target.style) target.style.display = 'none';
      }
      return;
    }

    // 3) Web Media video cover fallback -> stylish dark cinema placeholder
    const isWmVidCover = Boolean(
      target.classList?.contains?.('gui-wm-vid-cover') ||
        target.matches?.('.gui-wm-vid-cover')
    );
    if (isWmVidCover) {
      const fallbackSrc = isSafeWebMediaImageUrl(target.getAttribute?.('data-gui-wm-fallback-src') || '');
      const curSrc = String(target.getAttribute?.('src') || target.src || '');
      if (fallbackSrc && fallbackSrc !== curSrc && target.dataset?.guiWmFallbackTried !== '1') {
        if (target.dataset) target.dataset.guiWmFallbackTried = '1';
        target.setAttribute?.('src', fallbackSrc);
        target.src = fallbackSrc;
        return;
      }
      target.hidden = true;
      if (target.style) target.style.display = 'none';
      const stage = target.closest?.('.gui-wm-vid-stage');
      const placeholder = stage?.querySelector?.('.gui-wm-vid-placeholder');
      if (placeholder) {
        placeholder.hidden = false;
        if (typeof placeholder.removeAttribute === 'function') {
          placeholder.removeAttribute('hidden');
        }
      }
    }
  };

  rootEl.addEventListener('click', handleClick);
  rootEl.addEventListener('input', handleInput);
  rootEl.addEventListener('keydown', handleKeydown);
  rootEl.addEventListener('change', handleChange);
  if (!posterErrorBoundRoots.has(rootEl)) {
    rootEl.addEventListener('error', handleMediaPosterError, true);
    posterErrorBoundRoots.add(rootEl);
  }

  record.cleanup = () => {
    rootEl.removeEventListener('click', handleClick);
    rootEl.removeEventListener('input', handleInput);
    rootEl.removeEventListener('keydown', handleKeydown);
    rootEl.removeEventListener('change', handleChange);
    if (posterErrorBoundRoots.has(rootEl)) {
      rootEl.removeEventListener('error', handleMediaPosterError, true);
      posterErrorBoundRoots.delete(rootEl);
    }
    boundRoots.delete(rootEl);
  };

  boundRoots.set(rootEl, record);
  return record.cleanup;
}
