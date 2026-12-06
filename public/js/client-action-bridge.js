/**
 * HomeNet Hub — Unified Frontend Client Action Bridge
 * Zero-dependency native ESM.
 *
 * Responsibilities:
 *  - Frontend defensive action whitelist (`pve.open_vnc`, `pve.open_terminal`,
 *    `view.navigate_target`, `pve.guest_power`).
 *  - Action handler registry (`registerClientActionHandler`) shared via singleton
 *    across module query-string cache-busters.
 *  - Cross-view `pendingAction` queue with 30s TTL auto-pruning.
 *  - Single-message idempotent auto-run guard (memory Set + sessionStorage)
 *    keyed by `${roomId}:${messageId}:${actionId}:${vmid || ''}`.
 *  - Forced high-risk / `requiresConfirm` modal confirmation gate on `#modalHost`.
 *  - Silent async audit reporting to `POST /api/client-actions/audit`.
 */

import { apiPost } from './api.js';
import { esc, toast, openModal, closeModal } from './components.js';

export const ALLOWED_CLIENT_ACTIONS = Object.freeze(
  new Set(['pve.open_vnc', 'pve.open_terminal', 'view.navigate_target', 'pve.guest_power'])
);

export const PENDING_ACTION_TTL_MS = 30_000;

const AUTO_EXECUTED_STORAGE_KEY = 'kuro.clientAction.autoExecuted';
const PENDING_QUEUE_STORAGE_KEY = 'kuro.clientAction.pendingQueue';
const MAX_STORED_AUTO_KEYS = 200;
const SAFE_VIEW_RE = /^[a-z0-9_-]{1,40}$/i;

const ACTION_META = Object.freeze({
  'pve.open_vnc': {
    title: '打开 PVE VNC 控制台',
    defaultRisk: 'low',
    requiresConfirm: false,
    defaultImpact: '将在当前页面直接弹出原生 VNC 桌面控制台，不会离开当前对话。',
  },
  'pve.open_terminal': {
    title: '打开 PVE Web 终端',
    defaultRisk: 'low',
    requiresConfirm: false,
    defaultImpact: '将在当前页面直接弹出原生 Web 终端，不会离开当前对话。',
  },
  'view.navigate_target': {
    title: '跳转至目标功能视图',
    defaultRisk: 'low',
    requiresConfirm: false,
    defaultImpact: '将切换当前主视图至指定功能页面。',
  },
  'pve.guest_power': {
    title: '执行 PVE 虚拟机电源操作',
    defaultRisk: 'high',
    requiresConfirm: true,
    defaultImpact: '该操作会直接改变虚拟机或容器的电源运行状态，可能影响正在运行的服务或导致未保存数据丢失。',
  },
});

const POWER_ACTION_LABELS = Object.freeze({
  start: '开机',
  shutdown: '优雅关机',
  reboot: '重启',
  stop: '强制断电 (Stop)',
  reset: '硬件重置 (Reset)',
  suspend: '挂起 (Suspend)',
  resume: '恢复 (Resume)',
});

function getBridgeState() {
  if (!globalThis.__KURO_CLIENT_ACTION_BRIDGE__) {
    globalThis.__KURO_CLIENT_ACTION_BRIDGE__ = {
      handlers: new Map(), // namespaceOrActionId -> fn
      autoExecuted: new Set(),
      autoHydrated: false,
      pendingQueue: [],
      pendingHydrated: false,
    };
  }
  return globalThis.__KURO_CLIENT_ACTION_BRIDGE__;
}

function getStorageSafe() {
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage) {
      return sessionStorage;
    }
  } catch {
    // ignore private browsing / restricted storage
  }
  return null;
}

function hydrateAutoExecuted(state) {
  if (state.autoHydrated) return;
  state.autoHydrated = true;
  const storage = getStorageSafe();
  if (!storage) return;
  try {
    const raw = storage.getItem(AUTO_EXECUTED_STORAGE_KEY);
    if (!raw) return;
    const list = JSON.parse(raw);
    if (Array.isArray(list)) {
      for (const k of list) {
        if (typeof k === 'string' && k) state.autoExecuted.add(k);
      }
    }
  } catch {
    // ignore corrupt storage
  }
}

function persistAutoExecuted(state) {
  const storage = getStorageSafe();
  if (!storage) return;
  try {
    const list = Array.from(state.autoExecuted).slice(-MAX_STORED_AUTO_KEYS);
    storage.setItem(AUTO_EXECUTED_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
}

function hydratePendingQueue(state) {
  if (state.pendingHydrated) return;
  state.pendingHydrated = true;
  const storage = getStorageSafe();
  if (!storage) return;
  try {
    const raw = storage.getItem(PENDING_QUEUE_STORAGE_KEY);
    if (!raw) return;
    const list = JSON.parse(raw);
    if (Array.isArray(list)) {
      state.pendingQueue = list.filter((it) => it && typeof it === 'object');
    }
  } catch {
    // ignore
  }
}

function persistPendingQueue(state) {
  const storage = getStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(PENDING_QUEUE_STORAGE_KEY, JSON.stringify(state.pendingQueue));
  } catch {
    // ignore
  }
}

function getCurrentViewSafe() {
  try {
    if (typeof window !== 'undefined' && window.location) {
      const hash = String(window.location.hash || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
      return hash || 'home';
    }
  } catch {
    // ignore
  }
  return '';
}

function cleanPlainParams(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Normalize raw action payload from genui actions block or programmatic caller.
 */
export function normalizeClientAction(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const actionId = String(raw.actionId || raw.clientActionId || raw.command || '')
    .trim()
    .toLowerCase();
  if (!actionId) return null;

  const meta = ACTION_META[actionId] || null;
  const params = cleanPlainParams(raw.params);

  // Merge flat fallback fields if caller passed params at top-level
  const fallbackKeys = ['hostId', 'node', 'type', 'vmid', 'name', 'view', 'tab', 'targetId', 'query', 'action', 'powerAction'];
  for (const key of fallbackKeys) {
    if (params[key] === undefined && raw[key] !== undefined && raw[key] !== null && raw[key] !== '') {
      if (typeof raw[key] === 'string' || typeof raw[key] === 'number' || typeof raw[key] === 'boolean') {
        params[key] = raw[key];
      }
    }
  }
  if (actionId === 'pve.guest_power' && !params.action && params.powerAction) {
    params.action = params.powerAction;
  }

  // Normalize vmid if numeric string like "103" or "#103"
  if (params.vmid !== undefined && params.vmid !== null && String(params.vmid).trim() !== '') {
    const cleaned = String(params.vmid).trim().replace(/^#/, '');
    if (/^\d+$/.test(cleaned)) {
      params.vmid = Number(cleaned);
    }
  }

  const rawRisk = String(raw.riskLevel || raw.risk || meta?.defaultRisk || 'low')
    .trim()
    .toLowerCase();
  let riskLevel = ['low', 'medium', 'high'].includes(rawRisk) ? rawRisk : 'low';
  if (actionId === 'pve.guest_power') {
    riskLevel = 'high';
  }

  const requiresConfirm = Boolean(raw.requiresConfirm) || riskLevel === 'high' || Boolean(meta?.requiresConfirm);
  const autoRun = Boolean(raw.autoRun) && riskLevel === 'low' && !requiresConfirm;

  const label = String(raw.label || raw.text || raw.title || meta?.title || actionId).trim();
  const confirmText = String(raw.confirmText || raw.impact || raw.description || '').trim();

  return {
    kind: 'client_action',
    actionId,
    label,
    params,
    riskLevel,
    requiresConfirm,
    autoRun,
    confirmText,
    tone: String(raw.tone || raw.variant || '').trim().toLowerCase(),
  };
}

/* ============================================================================
 * 1. Action Handler Registry
 * ============================================================================ */

export function registerClientActionHandler(namespaceOrActionId, handler) {
  const key = String(namespaceOrActionId || '').trim().toLowerCase();
  if (!key || typeof handler !== 'function') {
    return () => {};
  }
  const state = getBridgeState();
  state.handlers.set(key, handler);
  return () => {
    if (state.handlers.get(key) === handler) {
      state.handlers.delete(key);
    }
  };
}

export function unregisterClientActionHandler(namespaceOrActionId, handler = null) {
  const key = String(namespaceOrActionId || '').trim().toLowerCase();
  if (!key) return;
  const state = getBridgeState();
  if (!handler || state.handlers.get(key) === handler) {
    state.handlers.delete(key);
  }
}

export function getRegisteredClientActionHandler(actionId) {
  const key = String(actionId || '').trim().toLowerCase();
  if (!key) return null;
  const state = getBridgeState();
  if (state.handlers.has(key)) {
    return state.handlers.get(key);
  }
  const dotIdx = key.indexOf('.');
  if (dotIdx > 0) {
    const ns = key.slice(0, dotIdx);
    if (state.handlers.has(ns)) {
      return state.handlers.get(ns);
    }
  }
  return null;
}

export function clearClientActionHandlers() {
  const state = getBridgeState();
  state.handlers.clear();
}

/* ============================================================================
 * 2. Cross-View Pending Action Queue (30s TTL)
 * ============================================================================ */

export function pruneExpiredPendingActions(now = Date.now()) {
  const state = getBridgeState();
  hydratePendingQueue(state);
  const before = state.pendingQueue.length;
  state.pendingQueue = state.pendingQueue.filter(
    (entry) => entry && Number(entry.expiresAt) > now
  );
  if (state.pendingQueue.length !== before) {
    persistPendingQueue(state);
  }
  return state.pendingQueue.length;
}

export function enqueuePendingAction(entry, { ttlMs = PENDING_ACTION_TTL_MS, now = Date.now() } = {}) {
  if (!entry || typeof entry !== 'object') return null;
  const state = getBridgeState();
  hydratePendingQueue(state);
  pruneExpiredPendingActions(now);

  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : PENDING_ACTION_TTL_MS;
  const item = {
    id: `pa_${now}_${Math.random().toString(36).slice(2, 7)}`,
    view: String(entry.view || '').trim().toLowerCase(),
    actionId: String(entry.actionId || '').trim().toLowerCase(),
    tab: entry.tab ? String(entry.tab).trim() : '',
    targetId: entry.targetId !== undefined && entry.targetId !== null ? String(entry.targetId).trim() : '',
    query: entry.query ? String(entry.query).trim() : '',
    params: cleanPlainParams(entry.params),
    createdAt: now,
    expiresAt: now + ttl,
  };
  state.pendingQueue.push(item);
  // Cap queue size defensively
  if (state.pendingQueue.length > 32) {
    state.pendingQueue = state.pendingQueue.slice(-32);
  }
  persistPendingQueue(state);
  return item;
}

export function peekPendingActions(view = '', { now = Date.now() } = {}) {
  const state = getBridgeState();
  hydratePendingQueue(state);
  pruneExpiredPendingActions(now);
  const targetView = String(view || '').trim().toLowerCase();
  if (!targetView) return [...state.pendingQueue];
  return state.pendingQueue.filter((it) => it.view === targetView);
}

export function consumePendingAction(view = '', { now = Date.now() } = {}) {
  const state = getBridgeState();
  hydratePendingQueue(state);
  pruneExpiredPendingActions(now);
  const targetView = String(view || '').trim().toLowerCase();
  const idx = targetView
    ? state.pendingQueue.findIndex((it) => it.view === targetView)
    : state.pendingQueue.length > 0
      ? 0
      : -1;
  if (idx < 0) return null;
  const [matched] = state.pendingQueue.splice(idx, 1);
  persistPendingQueue(state);
  return matched || null;
}

/* ============================================================================
 * 3. Single-Message Idempotent Auto-Run Guard
 * ============================================================================ */

export function buildAutoRunKey({ roomId = '', messageId = '', actionId = '', vmid = '' } = {}) {
  const r = String(roomId ?? '').trim();
  const m = String(messageId ?? '').trim();
  const a = String(actionId ?? '').trim().toLowerCase();
  const v = vmid !== undefined && vmid !== null && String(vmid).trim() !== '' ? String(vmid).trim() : '';
  return `${r}:${m}:${a}:${v}`;
}

export function hasAutoExecutedAction(keyOrSpec) {
  const state = getBridgeState();
  hydrateAutoExecuted(state);
  const key = typeof keyOrSpec === 'string' ? keyOrSpec : buildAutoRunKey(keyOrSpec || {});
  if (!key) return false;
  return state.autoExecuted.has(key);
}

export function markAutoExecutedAction(keyOrSpec) {
  const state = getBridgeState();
  hydrateAutoExecuted(state);
  const key = typeof keyOrSpec === 'string' ? keyOrSpec : buildAutoRunKey(keyOrSpec || {});
  if (!key) return '';
  state.autoExecuted.add(key);
  if (state.autoExecuted.size > MAX_STORED_AUTO_KEYS) {
    const trimmed = Array.from(state.autoExecuted).slice(-MAX_STORED_AUTO_KEYS);
    state.autoExecuted = new Set(trimmed);
  }
  persistAutoExecuted(state);
  return key;
}

export function canAutoRunClientAction(rawAction, { roomId = '', messageId = '' } = {}) {
  const action = normalizeClientAction(rawAction);
  if (!action) return false;
  if (!ALLOWED_CLIENT_ACTIONS.has(action.actionId)) return false;
  if (!action.autoRun || action.riskLevel !== 'low' || action.requiresConfirm) return false;
  if (!String(messageId || '').trim()) return false;
  const key = buildAutoRunKey({
    roomId,
    messageId,
    actionId: action.actionId,
    vmid: action.params?.vmid ?? '',
  });
  return !hasAutoExecutedAction(key);
}

export function resetClientActionBridgeForTests() {
  const state = getBridgeState();
  state.handlers.clear();
  state.autoExecuted.clear();
  state.autoHydrated = false;
  state.pendingQueue = [];
  state.pendingHydrated = false;
  const storage = getStorageSafe();
  if (storage) {
    try {
      storage.removeItem(AUTO_EXECUTED_STORAGE_KEY);
      storage.removeItem(PENDING_QUEUE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

/* ============================================================================
 * 4. High-Risk Confirmation Modal & Silent Audit Reporter
 * ============================================================================ */

function describeTargetForConfirm(action) {
  const p = action.params || {};
  const parts = [];
  if (p.vmid !== undefined && p.vmid !== null && String(p.vmid).trim() !== '') {
    parts.push(`VMID #${p.vmid}`);
  }
  if (p.name) {
    parts.push(String(p.name));
  }
  if (p.node) {
    parts.push(`宿主机 ${p.node}`);
  }
  if (p.type) {
    parts.push(String(p.type).toUpperCase());
  }
  if (p.view) {
    parts.push(`视图 ${p.view}`);
  }
  return parts.length ? parts.join(' · ') : '未指定目标对象';
}

function describeOperationForConfirm(action) {
  if (action.actionId === 'pve.guest_power') {
    const act = String(action.params?.action || '').trim().toLowerCase();
    const actLabel = POWER_ACTION_LABELS[act] || act || '电源操作';
    return `${action.label || '虚拟机电源控制'}（${actLabel}）`;
  }
  return action.label || ACTION_META[action.actionId]?.title || action.actionId;
}

function describeImpactForConfirm(action) {
  if (action.confirmText) return action.confirmText;
  if (action.actionId === 'pve.guest_power') {
    const act = String(action.params?.action || '').trim().toLowerCase();
    if (act === 'stop' || act === 'reset') {
      return '强制断电或硬件重置等同于直接拔掉电源，可能导致未保存数据丢失或文件系统损坏。';
    }
    if (act === 'shutdown' || act === 'reboot' || act === 'suspend') {
      return '该操作会中断虚拟机当前运行状态及承载的网络服务，请确认无正在进行的关键任务后再继续。';
    }
    if (act === 'start' || act === 'resume') {
      return '将启动或恢复目标虚拟机并占用宿主机 CPU 与内存资源。';
    }
  }
  return ACTION_META[action.actionId]?.defaultImpact || '该操作属于高风险动作，请核对操作与目标对象后确认执行。';
}

function openHighRiskConfirmModal(action) {
  if (typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  const opName = describeOperationForConfirm(action);
  const targetLabel = describeTargetForConfirm(action);
  const impactText = describeImpactForConfirm(action);

  return new Promise((resolve) => {
    let settled = false;
    let escHandler = null;
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      if (escHandler && typeof window !== 'undefined') {
        window.removeEventListener('keydown', escHandler);
        escHandler = null;
      }
      closeModal(false);
      resolve(Boolean(confirmed));
    };

    const contentHtml = `
      <div class="cab-confirm-wrap">
        <div class="cab-confirm-banner">
          <div class="cab-confirm-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          </div>
          <div class="cab-confirm-banner-body">
            <div class="cab-confirm-banner-title">高风险动作需二次确认</div>
            <div class="cab-confirm-banner-desc">${esc(impactText)}</div>
          </div>
        </div>
        <div class="cab-confirm-meta">
          <div class="cab-confirm-row">
            <span class="cab-confirm-k">操作名称</span>
            <span class="cab-confirm-v">${esc(opName)}</span>
          </div>
          <div class="cab-confirm-row">
            <span class="cab-confirm-k">目标对象</span>
            <span class="cab-confirm-v mono">${esc(targetLabel)}</span>
          </div>
          <div class="cab-confirm-row">
            <span class="cab-confirm-k">动作标识</span>
            <span class="cab-confirm-v mono">${esc(action.actionId)}</span>
          </div>
        </div>
        <div class="cab-confirm-actions">
          <button type="button" class="btn btn-tonal" id="clientActionConfirmCancel">取消</button>
          <button type="button" class="btn btn-danger" id="clientActionConfirmOk">确认执行</button>
        </div>
      </div>
    `;

    openModal({
      title: '确认执行高风险操作',
      subtitle: targetLabel,
      width: 450,
      contentHtml,
      onMount(bodyEl) {
        bodyEl.querySelector('#clientActionConfirmCancel')?.addEventListener('click', () => finish(false));
        bodyEl.querySelector('#clientActionConfirmOk')?.addEventListener('click', () => finish(true));
        const backdrop = document.getElementById('activeModalBackdrop');
        const closeBtn = document.getElementById('activeModalClose');
        closeBtn?.addEventListener('click', () => finish(false));
        backdrop?.addEventListener('click', (e) => {
          if (e.target === backdrop) finish(false);
        });
        if (typeof window !== 'undefined') {
          escHandler = (e) => {
            if (e.key === 'Escape') finish(false);
          };
          window.addEventListener('keydown', escHandler);
        }
      },
    });
  });
}

function reportClientActionAudit(record, context = {}) {
  const payload = {
    actionId: String(record.actionId || ''),
    label: String(record.label || ''),
    params: record.params && typeof record.params === 'object' ? record.params : {},
    riskLevel: String(record.riskLevel || 'low'),
    requiresConfirm: Boolean(record.requiresConfirm),
    triggerSource: String(record.triggerSource || 'click'),
    status: String(record.status || 'ok'),
    roomId: String(record.roomId || ''),
    messageId: String(record.messageId || ''),
    currentView: String(record.currentView || getCurrentViewSafe()),
    error: String(record.error || ''),
    detail: String(record.detail || ''),
    timestamp: new Date().toISOString(),
  };

  if (typeof context.auditFn === 'function') {
    Promise.resolve()
      .then(() => context.auditFn(payload))
      .catch(() => {});
    return;
  }

  Promise.resolve()
    .then(() => apiPost('/api/client-actions/audit', payload))
    .catch(() => {
      // Audit failures must remain completely silent and never impact UX
    });
}

function notifyToast(msg, tone = 'info', context = {}) {
  if (!msg) return;
  if (typeof context.toastFn === 'function') {
    try {
      context.toastFn(msg, tone);
    } catch {
      // ignore
    }
    return;
  }
  if (typeof document !== 'undefined') {
    try {
      toast(msg, tone);
    } catch {
      // ignore
    }
  }
}

/* ============================================================================
 * 5. Built-in Dispatchers (Cross-View PVE Console + View Navigation)
 * ============================================================================ */

async function loadPveViewModule(context = {}) {
  if (typeof context.pveModuleLoader === 'function') {
    return await context.pveModuleLoader();
  }
  return await import('./views/pve.js?v=20261206v73');
}

async function executeBuiltInViewNavigate(action, context = {}) {
  const p = action.params || {};
  const rawView = String(p.view || '').trim().replace(/^#\/?/, '').toLowerCase();
  if (!rawView || !SAFE_VIEW_RE.test(rawView)) {
    return { ok: false, error: '目标视图标识无效或缺失，无法跳转' };
  }

  const hasExtra = Boolean(p.tab || p.targetId || p.query);
  if (hasExtra) {
    enqueuePendingAction({
      view: rawView,
      actionId: action.actionId,
      tab: p.tab || '',
      targetId: p.targetId ?? '',
      query: p.query || '',
      params: p,
    });
  }

  if (typeof context.navigate === 'function') {
    context.navigate(rawView, hasExtra ? { tab: p.tab, targetId: p.targetId, query: p.query } : null);
  }
  if (typeof window !== 'undefined' && window.location) {
    const nextHash = `#/${rawView}`;
    if (window.location.hash !== nextHash && window.location.hash !== `#${rawView}`) {
      window.location.hash = `#${rawView}`;
    }
  }
  return { ok: true, detail: `已跳转至视图 ${rawView}`, view: rawView };
}

async function dispatchPveActionCrossView(action, context = {}) {
  // Prefer already-registered handler (e.g. when already on PVE view or pve.js loaded)
  const existingHandler = getRegisteredClientActionHandler(action.actionId);
  if (typeof existingHandler === 'function') {
    return await existingHandler(action, context);
  }

  // Otherwise dynamically import pve.js without leaving current view (e.g. agent-chat)
  const pveMod = await loadPveViewModule(context);
  if (!pveMod) {
    return { ok: false, error: '无法加载 PVE 控制台模块' };
  }

  if (action.actionId === 'pve.open_vnc' && typeof pveMod.openPveVncByTarget === 'function') {
    return await pveMod.openPveVncByTarget(action.params || {});
  }
  if (action.actionId === 'pve.open_terminal' && typeof pveMod.openPveTerminalByTarget === 'function') {
    return await pveMod.openPveTerminalByTarget(action.params || {});
  }
  if (action.actionId === 'pve.guest_power' && typeof pveMod.executePveGuestPowerByTarget === 'function') {
    return await pveMod.executePveGuestPowerByTarget(action.params || {});
  }

  const handlerAfterLoad = getRegisteredClientActionHandler(action.actionId);
  if (typeof handlerAfterLoad === 'function') {
    return await handlerAfterLoad(action, context);
  }
  return { ok: false, error: `PVE 模块未提供动作处理器：${action.actionId}` };
}

/* ============================================================================
 * 6. Unified Execution Entry Point
 * ============================================================================ */

export async function executeClientAction(rawAction, context = {}) {
  const triggerSource = String(context.triggerSource || 'click').trim().toLowerCase() || 'click';
  const roomId = String(context.roomId || '').trim();
  const messageId = String(context.messageId || '').trim();
  const currentView = String(context.currentView || getCurrentViewSafe()).trim();

  const action = normalizeClientAction(rawAction);
  const rawActionId = String(action?.actionId || rawAction?.actionId || '').trim().toLowerCase();

  // 1. Defensive whitelist validation
  if (!action || !ALLOWED_CLIENT_ACTIONS.has(action.actionId)) {
    const errMsg = `已拦截未授权的客户端动作：${rawActionId || '未知动作'}`;
    notifyToast(errMsg, 'danger', context);
    reportClientActionAudit(
      {
        actionId: rawActionId,
        label: String(rawAction?.label || ''),
        params: cleanPlainParams(rawAction?.params),
        riskLevel: String(rawAction?.riskLevel || 'high'),
        requiresConfirm: true,
        triggerSource: triggerSource === 'auto' ? 'auto' : 'blocked',
        status: 'blocked',
        roomId,
        messageId,
        currentView,
        error: errMsg,
      },
      context
    );
    return { ok: false, status: 'blocked', blocked: true, actionId: rawActionId, error: errMsg };
  }

  // 2. Auto-run safety & idempotency guard
  if (triggerSource === 'auto') {
    if (!action.autoRun || action.riskLevel !== 'low' || action.requiresConfirm) {
      const errMsg = `高风险或需确认动作禁止自动执行：${action.actionId}`;
      reportClientActionAudit(
        {
          ...action,
          triggerSource: 'auto',
          status: 'blocked',
          roomId,
          messageId,
          currentView,
          error: errMsg,
        },
        context
      );
      return { ok: false, status: 'blocked', blocked: true, actionId: action.actionId, error: errMsg };
    }

    const autoKey = buildAutoRunKey({
      roomId,
      messageId,
      actionId: action.actionId,
      vmid: action.params?.vmid ?? '',
    });
    if (hasAutoExecutedAction(autoKey)) {
      return { ok: false, status: 'skipped_duplicate', skipped: true, actionId: action.actionId };
    }
    // Mark eagerly before async work to prevent concurrent duplicate popups
    markAutoExecutedAction(autoKey);
  }

  // 3. Forced confirmation modal for high-risk or requiresConfirm actions
  let effectiveTriggerSource = triggerSource;
  if (action.riskLevel === 'high' || action.requiresConfirm) {
    const confirmRunner =
      typeof context.confirmFn === 'function' ? context.confirmFn : openHighRiskConfirmModal;
    let confirmed = false;
    try {
      confirmed = Boolean(await confirmRunner(action, context));
    } catch {
      confirmed = false;
    }

    if (!confirmed) {
      reportClientActionAudit(
        {
          ...action,
          triggerSource: 'cancelled',
          status: 'cancelled',
          roomId,
          messageId,
          currentView,
          detail: '用户取消高风险动作确认',
        },
        context
      );
      return { ok: false, status: 'cancelled', cancelled: true, actionId: action.actionId };
    }
    effectiveTriggerSource = 'confirmed';
  }

  // 4. Dispatch to concrete handler
  try {
    let result;
    if (action.actionId === 'view.navigate_target') {
      const registered = getRegisteredClientActionHandler(action.actionId);
      result =
        typeof registered === 'function'
          ? await registered(action, context)
          : await executeBuiltInViewNavigate(action, context);
    } else if (action.actionId.startsWith('pve.')) {
      result = await dispatchPveActionCrossView(action, context);
    } else {
      const registered = getRegisteredClientActionHandler(action.actionId);
      if (typeof registered !== 'function') {
        throw new Error(`未找到动作处理器：${action.actionId}`);
      }
      result = await registered(action, context);
    }

    if (result && result.cancelled === true) {
      reportClientActionAudit(
        {
          ...action,
          triggerSource: 'cancelled',
          status: 'cancelled',
          roomId,
          messageId,
          currentView,
          detail: String(result.error || '操作已取消'),
        },
        context
      );
      return { ok: false, status: 'cancelled', cancelled: true, actionId: action.actionId, data: result };
    }

    if (result && result.ok === false) {
      const errMsg = String(result.error || '动作执行失败');
      notifyToast(errMsg, 'danger', context);
      reportClientActionAudit(
        {
          ...action,
          triggerSource: effectiveTriggerSource,
          status: 'failed',
          roomId,
          messageId,
          currentView,
          error: errMsg,
        },
        context
      );
      return { ok: false, status: 'failed', actionId: action.actionId, error: errMsg, data: result };
    }

    reportClientActionAudit(
      {
        ...action,
        triggerSource: effectiveTriggerSource,
        status: 'ok',
        roomId,
        messageId,
        currentView,
        detail: String(result?.detail || ''),
      },
      context
    );
    return { ok: true, status: 'ok', actionId: action.actionId, data: result || { ok: true } };
  } catch (err) {
    const errMsg = String(err?.message || '动作执行异常');
    notifyToast(errMsg, 'danger', context);
    reportClientActionAudit(
      {
        ...action,
        triggerSource: effectiveTriggerSource,
        status: 'failed',
        roomId,
        messageId,
        currentView,
        error: errMsg,
      },
      context
    );
    return { ok: false, status: 'failed', actionId: action.actionId, error: errMsg };
  }
}
