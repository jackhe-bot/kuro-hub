import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALLOWED_CLIENT_ACTIONS,
  PENDING_ACTION_TTL_MS,
  buildAutoRunKey,
  canAutoRunClientAction,
  clearClientActionHandlers,
  consumePendingAction,
  enqueuePendingAction,
  executeClientAction,
  hasAutoExecutedAction,
  normalizeClientAction,
  peekPendingActions,
  pruneExpiredPendingActions,
  registerClientActionHandler,
  resetClientActionBridgeForTests,
} from '../public/js/client-action-bridge.js';
import { renderGenUiBlocksHtml } from '../public/js/gen-ui.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function installBrowserMocks({ hash = '#/agent-chat' } = {}) {
  const storage = createMemoryStorage();
  const prevWindow = globalThis.window;
  const prevSessionStorage = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;

  const mockWindow = {
    location: { hash },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };

  globalThis.window = mockWindow;
  globalThis.sessionStorage = storage;

  const auditCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    auditCalls.push({ url, method: init.method || 'GET', body });
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ ok: true }),
      text: async () => '{"ok":true}',
    };
  };

  return {
    storage,
    mockWindow,
    auditCalls,
    restore() {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
      if (prevSessionStorage === undefined) delete globalThis.sessionStorage;
      else globalThis.sessionStorage = prevSessionStorage;
      if (prevFetch === undefined) delete globalThis.fetch;
      else globalThis.fetch = prevFetch;
    },
  };
}

test('normalizeClientAction: sanitizes params, coerces #vmid and forces high-risk on pve.guest_power', () => {
  const vnc = normalizeClientAction({
    kind: 'client_action',
    actionId: 'PVE.OPEN_VNC',
    label: '打开 Windows 桌面',
    vmid: '#103',
    name: 'windows',
    autoRun: true,
    riskLevel: 'low',
  });
  assert.equal(vnc.actionId, 'pve.open_vnc');
  assert.equal(vnc.params.vmid, 103);
  assert.equal(vnc.params.name, 'windows');
  assert.equal(vnc.riskLevel, 'low');
  assert.equal(vnc.requiresConfirm, false);
  assert.equal(vnc.autoRun, true);

  // Even if an attacker/model claims riskLevel: 'low' + autoRun: true on guest_power, bridge forces high + confirm + no autoRun
  const power = normalizeClientAction({
    kind: 'client_action',
    actionId: 'pve.guest_power',
    label: '强制断电',
    params: { vmid: '103', powerAction: 'stop', name: 'windows' },
    riskLevel: 'low',
    autoRun: true,
  });
  assert.equal(power.actionId, 'pve.guest_power');
  assert.equal(power.params.vmid, 103);
  assert.equal(power.params.action, 'stop');
  assert.equal(power.riskLevel, 'high');
  assert.equal(power.requiresConfirm, true);
  assert.equal(power.autoRun, false);
});

test('whitelist enforcement: blocks non-whitelisted actions, shows toast, and reports blocked audit', async () => {
  const env = installBrowserMocks();
  resetClientActionBridgeForTests();
  try {
    assert.deepEqual(
      Array.from(ALLOWED_CLIENT_ACTIONS).sort(),
      ['pve.guest_power', 'pve.open_terminal', 'pve.open_vnc', 'view.navigate_target']
    );

    const toasts = [];
    const audits = [];
    const res = await executeClientAction(
      { kind: 'client_action', actionId: 'pve.destroy_vm', label: '销毁虚拟机', params: { vmid: 103 } },
      {
        triggerSource: 'click',
        roomId: 'room-assistant-main',
        messageId: 'msg-1',
        toastFn: (msg, tone) => toasts.push({ msg, tone }),
        auditFn: (rec) => audits.push(rec),
      }
    );

    assert.equal(res.ok, false);
    assert.equal(res.status, 'blocked');
    assert.equal(res.blocked, true);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].tone, 'danger');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(audits.length, 1);
    assert.equal(audits[0].status, 'blocked');
    assert.equal(audits[0].actionId, 'pve.destroy_vm');
  } finally {
    resetClientActionBridgeForTests();
    env.restore();
  }
});

test('idempotent auto-run guard: executes once per message, persists across sessionStorage reload, allows manual click', async () => {
  const env = installBrowserMocks();
  resetClientActionBridgeForTests();
  try {
    let openCalls = 0;
    registerClientActionHandler('pve.open_vnc', async (act) => {
      openCalls += 1;
      return { ok: true, detail: `opened ${act.params.vmid}` };
    });

    const action = {
      kind: 'client_action',
      actionId: 'pve.open_vnc',
      label: '打开 Windows VNC',
      params: { vmid: 103, name: 'windows' },
      riskLevel: 'low',
      autoRun: true,
    };
    const ctxBase = { roomId: 'room-assistant-main', messageId: 'msg-live-42', auditFn: () => {} };

    assert.equal(
      buildAutoRunKey({ roomId: 'room-assistant-main', messageId: 'msg-live-42', actionId: 'pve.open_vnc', vmid: 103 }),
      'room-assistant-main:msg-live-42:pve.open_vnc:103'
    );
    assert.equal(canAutoRunClientAction(action, ctxBase), true);

    // 1st auto execution -> succeeds
    const r1 = await executeClientAction(action, { ...ctxBase, triggerSource: 'auto' });
    assert.equal(r1.ok, true);
    assert.equal(openCalls, 1);
    assert.equal(hasAutoExecutedAction({ ...ctxBase, actionId: 'pve.open_vnc', vmid: 103 }), true);
    assert.equal(canAutoRunClientAction(action, ctxBase), false);

    // 2nd auto execution on same message -> skipped without popup
    const r2 = await executeClientAction(action, { ...ctxBase, triggerSource: 'auto' });
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 'skipped_duplicate');
    assert.equal(r2.skipped, true);
    assert.equal(openCalls, 1);

    // Simulate page refresh (wipe in-memory bridge Set while preserving sessionStorage)
    globalThis.__KURO_CLIENT_ACTION_BRIDGE__.autoExecuted.clear();
    globalThis.__KURO_CLIENT_ACTION_BRIDGE__.autoHydrated = false;
    assert.equal(canAutoRunClientAction(action, ctxBase), false);
    const r3 = await executeClientAction(action, { ...ctxBase, triggerSource: 'auto' });
    assert.equal(r3.status, 'skipped_duplicate');
    assert.equal(openCalls, 1);

    // Manual click on same message still works
    const r4 = await executeClientAction(action, { ...ctxBase, triggerSource: 'click' });
    assert.equal(r4.ok, true);
    assert.equal(openCalls, 2);
  } finally {
    resetClientActionBridgeForTests();
    env.restore();
  }
});

test('high-risk confirmation gate: blocks auto-run, cancels cleanly with cancelled audit, executes with confirmed audit', async () => {
  const env = installBrowserMocks();
  resetClientActionBridgeForTests();
  try {
    let executedParams = null;
    registerClientActionHandler('pve.guest_power', async (act) => {
      executedParams = act.params;
      return { ok: true, detail: 'power command sent' };
    });

    const powerAction = {
      kind: 'client_action',
      actionId: 'pve.guest_power',
      label: '重启 Windows',
      params: { vmid: 103, name: 'windows', action: 'reboot' },
      riskLevel: 'high',
      requiresConfirm: true,
    };

    // Auto-run attempt on high-risk action must be blocked
    const autoAttempt = await executeClientAction(powerAction, {
      triggerSource: 'auto',
      roomId: 'room-assistant-main',
      messageId: 'msg-hr-1',
      auditFn: () => {},
    });
    assert.equal(autoAttempt.ok, false);
    assert.equal(autoAttempt.status, 'blocked');
    assert.equal(executedParams, null);

    // Click -> user cancels confirmation modal
    const cancelAudits = [];
    const cancelledRes = await executeClientAction(powerAction, {
      triggerSource: 'click',
      roomId: 'room-assistant-main',
      messageId: 'msg-hr-1',
      confirmFn: async () => false,
      auditFn: (rec) => cancelAudits.push(rec),
    });
    assert.equal(cancelledRes.ok, false);
    assert.equal(cancelledRes.status, 'cancelled');
    assert.equal(cancelledRes.cancelled, true);
    assert.equal(executedParams, null);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(cancelAudits.length, 1);
    assert.equal(cancelAudits[0].triggerSource, 'cancelled');
    assert.equal(cancelAudits[0].status, 'cancelled');

    // Click -> user confirms modal
    const okAudits = [];
    const confirmedRes = await executeClientAction(powerAction, {
      triggerSource: 'click',
      roomId: 'room-assistant-main',
      messageId: 'msg-hr-1',
      confirmFn: async (act) => {
        assert.equal(act.actionId, 'pve.guest_power');
        assert.equal(act.params.vmid, 103);
        return true;
      },
      auditFn: (rec) => okAudits.push(rec),
    });
    assert.equal(confirmedRes.ok, true);
    assert.equal(confirmedRes.status, 'ok');
    assert.deepEqual(executedParams, { vmid: 103, name: 'windows', action: 'reboot' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(okAudits.length, 1);
    assert.equal(okAudits[0].triggerSource, 'confirmed');
    assert.equal(okAudits[0].status, 'ok');
  } finally {
    resetClientActionBridgeForTests();
    env.restore();
  }
});

test('cross-view PVE VNC dispatch: dynamically loads PVE module without navigating away from agent-chat, silent audit errors never fail UX', async () => {
  const env = installBrowserMocks({ hash: '#/agent-chat' });
  resetClientActionBridgeForTests();
  try {
    // Make /api/client-actions/audit fail with network error to verify silence
    globalThis.fetch = async () => {
      throw new Error('audit endpoint unavailable');
    };

    clearClientActionHandlers();
    let loaderCalls = 0;
    let receivedTarget = null;
    const res = await executeClientAction(
      {
        kind: 'client_action',
        actionId: 'pve.open_vnc',
        label: '打开 Windows 桌面',
        params: { name: 'windows' },
      },
      {
        triggerSource: 'click',
        roomId: 'room-assistant-main',
        messageId: 'msg-vnc-9',
        pveModuleLoader: async () => {
          loaderCalls += 1;
          return {
            openPveVncByTarget: async (target) => {
              receivedTarget = target;
              return { ok: true, detail: 'opened windows vnc' };
            },
          };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(loaderCalls, 1);
    assert.deepEqual(receivedTarget, { name: 'windows' });
    // User remains seamlessly on agent-chat without hash jump!
    assert.equal(env.mockWindow.location.hash, '#/agent-chat');

    // Error handling when target VM does not exist
    const toasts = [];
    const failRes = await executeClientAction(
      {
        kind: 'client_action',
        actionId: 'pve.open_vnc',
        label: '打开未知虚拟机',
        params: { vmid: 999, name: 'ghost-vm' },
      },
      {
        triggerSource: 'click',
        toastFn: (msg, tone) => toasts.push({ msg, tone }),
        pveModuleLoader: async () => ({
          openPveVncByTarget: async () => ({
            ok: false,
            error: '未找到名为「ghost-vm」或 VMID 999 的虚拟机，或当前无控制台权限',
          }),
        }),
      }
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.status, 'failed');
    assert.ok(failRes.error.includes('ghost-vm'));
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].tone, 'danger');
  } finally {
    resetClientActionBridgeForTests();
    env.restore();
  }
});

test('view.navigate_target & pendingAction queue: updates hash and enforces 30s TTL expiry', async () => {
  const env = installBrowserMocks({ hash: '#/agent-chat' });
  resetClientActionBridgeForTests();
  try {
    let navCalled = null;
    const res = await executeClientAction(
      {
        kind: 'client_action',
        actionId: 'view.navigate_target',
        label: '前往 PVE 存储页',
        params: { view: 'pve', tab: 'storage', targetId: 'local-lvm', query: 'iso' },
      },
      {
        triggerSource: 'click',
        navigate: (view, params) => {
          navCalled = { view, params };
        },
        auditFn: () => {},
      }
    );

    assert.equal(res.ok, true);
    assert.deepEqual(navCalled, { view: 'pve', params: { tab: 'storage', targetId: 'local-lvm', query: 'iso' } });
    assert.equal(env.mockWindow.location.hash, '#pve');

    const pending = consumePendingAction('pve');
    assert.ok(pending);
    assert.equal(pending.tab, 'storage');
    assert.equal(pending.targetId, 'local-lvm');
    assert.equal(pending.query, 'iso');
    // Consumed once
    assert.equal(consumePendingAction('pve'), null);

    // Verify 30s TTL pruning
    const t0 = 1_700_000_000_000;
    enqueuePendingAction({ view: 'pve', tab: 'tasks', query: 'backup' }, { now: t0, ttlMs: PENDING_ACTION_TTL_MS });
    assert.equal(peekPendingActions('pve', { now: t0 + 10_000 }).length, 1);
    assert.equal(pruneExpiredPendingActions(t0 + PENDING_ACTION_TTL_MS + 1), 0);
    assert.equal(consumePendingAction('pve', { now: t0 + PENDING_ACTION_TTL_MS + 1 }), null);
  } finally {
    resetClientActionBridgeForTests();
    env.restore();
  }
});

test('gen-ui.js renders kind === client_action pills with icons, high-risk badge and JSON payload', () => {
  const html = renderGenUiBlocksHtml([
    {
      type: 'actions',
      title: '快捷控制台操作',
      items: [
        {
          label: '打开 Windows 桌面',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 103, name: 'windows' },
          riskLevel: 'low',
          autoRun: true,
        },
        {
          label: '打开 LXC 终端',
          kind: 'client_action',
          actionId: 'pve.open_terminal',
          params: { vmid: 201, type: 'lxc' },
          riskLevel: 'low',
        },
        {
          label: '强制断电 Windows',
          kind: 'client_action',
          actionId: 'pve.guest_power',
          params: { vmid: 103, action: 'stop' },
          riskLevel: 'high',
          requiresConfirm: true,
        },
      ],
    },
  ]);

  assert.ok(html.includes('data-genui-action="client_action"'));
  assert.ok(html.includes('data-genui-action-id="pve.open_vnc"'));
  assert.ok(html.includes('data-genui-action-id="pve.open_terminal"'));
  assert.ok(html.includes('data-genui-action-id="pve.guest_power"'));
  assert.ok(html.includes('data-genui-autorun="1"'));
  assert.ok(html.includes('is-high-risk'));
  assert.ok(html.includes('gui-action-risk-badge'));
  assert.ok(html.includes('需确认'));
});
