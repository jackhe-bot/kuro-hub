/**
 * HomeNet Hub — Lightweight Reactive Store (Chat | Work Dual-Mode + Channels Sync)
 */

import { apiGet } from './api.js?v=20261205v9';

export const ASSISTANT_ROOM_ID = 'room-assistant-main';

export const AI_SPACE_VIEWS = new Set([
  'agent-chat',
  'agent-inbox',
  'agent-schedules',
  'agent-artifacts',
  'agent-usage',
  'agent-settings',
]);

const VIEW_ALIASES = {
  services: 'homepage',
  portal: 'home',
  overview: 'home',
  icons: 'iconhub',
  inbox: 'agent-inbox',
  schedules: 'agent-schedules',
  cron: 'agent-schedules',
  usage: 'agent-usage',
  quota: 'agent-usage',
  models: 'agent-usage',
  'model-gateway': 'agent-usage',
  'ai-settings': 'agent-settings',
  mcp: 'agent-settings',
  dsh: 'agent-settings',
  'agent-roles': 'agent-settings',
  artifacts: 'agent-artifacts',
  vault: 'agent-artifacts',
  skills: 'agent-settings',
  chatroom: 'agent-chat',
  agents: 'agent-chat',
  chat: 'agent-chat',
  work: 'home',
};

const VALID_VIEWS = new Set([
  // Work 业务控制平面
  'home',
  'homepage',
  'iconhub',
  'notes',
  'ledger',
  'pve',
  'vps-sub',
  'mesh',
  'openlucky',
  'logs',
  // Chat 大模块 (AI 协同工作空间)
  'agent-chat',
  'agent-inbox',
  'agent-schedules',
  'agent-artifacts',
  'agent-usage',
  'agent-settings',
]);

export function isSettingsHash(raw) {
  const key = String(raw || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
  return key === 'settings';
}

export function normalizeViewName(raw) {
  const key = String(raw || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
  const mapped = VIEW_ALIASES[key] || key;
  return VALID_VIEWS.has(mapped) ? mapped : 'home';
}

export function isSubagentRoom(room) {
  return Boolean(room && room.kind === 'subagent');
}

export function isAssistantRoom(room) {
  return Boolean(room && !isSubagentRoom(room) && (room.id === ASSISTANT_ROOM_ID || room.kind === 'assistant'));
}

export function isDmRoom(room) {
  return Boolean(
    room &&
      !isSubagentRoom(room) &&
      !isAssistantRoom(room) &&
      (room.kind === 'dm' || String(room.id || '').startsWith('room-dm-'))
  );
}

export function isSpawnedChannel(room) {
  return Boolean(
    room &&
      !isSubagentRoom(room) &&
      !isAssistantRoom(room) &&
      !isDmRoom(room) &&
      room.origin === 'assistant_spawn'
  );
}

export function buildSpaceStateForView(targetView, prevState = {}) {
  const inAi = AI_SPACE_VIEWS.has(targetView);
  if (inAi) {
    return {
      navSpace: 'ai',
      appMode: 'chat',
      lastAiView: targetView,
      lastInfraView: prevState.lastInfraView || 'home',
      lastBusinessView: prevState.lastInfraView || prevState.lastBusinessView || 'home',
      copilotOpen: false,
    };
  }
  return {
    navSpace: 'infra',
    appMode: 'work',
    lastInfraView: targetView,
    lastAiView: prevState.lastAiView || 'agent-chat',
    lastBusinessView: targetView,
  };
}

export function safeGetStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage restriction
  }
}

function readInitialView() {
  const hash = (window.location.hash || '').trim();
  if (!hash) return 'home';
  return normalizeViewName(hash);
}

function createSingletonStoreCore() {
  const existing = globalThis.__HOMENET_STORE_SINGLETON__;
  if (existing && existing.store && existing.listeners) {
    return existing;
  }

  const initialView = readInitialView();
  const initialInAi = AI_SPACE_VIEWS.has(initialView);
  const savedChannelId = safeGetStorage('homenet.activeChannelId') || ASSISTANT_ROOM_ID;

  const core = {
    state: {
      authLoaded: false,
      authenticated: false,
      setupRequired: false,
      user: null,
      oidc: { enabled: false, providerName: 'SSO', loginUrl: '/auth/oidc/login' },
      app: {
        name: 'Kuro Hub',
        version: '1.0.0',
        baseUrl: '',
        openluckyPublicUrl: '',
        headplanePublicUrl: '',
        pvePublicUrl: '',
        demoMode: false,
      },
      currentView: initialView,
      navSpace: initialInAi ? 'ai' : 'infra',
      appMode: initialInAi ? 'chat' : 'work',
      lastInfraView: initialInAi ? 'home' : initialView,
      lastAiView: initialInAi ? initialView : 'agent-chat',
      lastBusinessView: initialInAi ? 'home' : initialView,
      routeParams: null,
      overview: null,
      overviewLoading: false,
      overviewUpdatedAt: 0,
      meshSummary: null,
      vpsSummary: null,
      openluckySummary: null,
      pveSummary: null,
      portalSummary: null,
      iconhubSummary: null,
      personalNotesSummary: null,
      aiSummary: null,
      aiEngineStatus: null,
      agentChatSummary: null,
      copilotSummary: null,
      copilotOpen: false,
      copilotContextAware: safeGetStorage('homenet.copilotCtx') !== '0',
      sidebarCollapsed: safeGetStorage('homenet.sidebarCollapsed') === '1',
      assistantRoomId: ASSISTANT_ROOM_ID,
      activeChannelId: savedChannelId,
      channelsList: [],
      rolesList: [],
    },
    listeners: new Set(),
    emit() {
      for (const fn of core.listeners) {
        try {
          fn(core.state);
        } catch (err) {
          console.error('[store] listener error:', err);
        }
      }
    },
    store: null,
  };

  core.store = {
    get() {
      return core.state;
    },

    set(partial) {
      if (partial && typeof partial.activeChannelId === 'string' && partial.activeChannelId) {
        safeSetStorage('homenet.activeChannelId', partial.activeChannelId);
      }
      core.state = { ...core.state, ...partial };
      core.emit();
    },

    subscribe(fn) {
      core.listeners.add(fn);
      return () => core.listeners.delete(fn);
    },

    consumeRouteParams() {
      const p = core.state.routeParams;
      if (p !== null) {
        core.state = { ...core.state, routeParams: null };
      }
      return p;
    },

    navigate(view, params = null) {
      if (isSettingsHash(view)) {
        window.dispatchEvent(new CustomEvent('homenet:open-settings', { detail: params || {} }));
        return;
      }
      const target = normalizeViewName(view);
      const spacePatch = buildSpaceStateForView(target, core.state);
      const nextChannelPatch = {};
      if (params && typeof params.roomId === 'string' && params.roomId) {
        nextChannelPatch.activeChannelId = params.roomId;
        safeSetStorage('homenet.activeChannelId', params.roomId);
      }
      const nextHash = `#/${target}`;
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
      core.state = {
        ...core.state,
        ...spacePatch,
        ...nextChannelPatch,
        currentView: target,
        routeParams: params || null,
      };
      core.emit();
    },
  };

  globalThis.__HOMENET_STORE_SINGLETON__ = core;
  return core;
}

const singletonCore = createSingletonStoreCore();

export const store = singletonCore.store;

export async function refreshAuth() {
  const data = await apiGet('/api/auth/status');
  store.set({
    authLoaded: true,
    authenticated: Boolean(data?.authenticated),
    setupRequired: Boolean(data?.setupRequired),
    user: data?.user || null,
    oidc: {
      enabled: Boolean(data?.oidc?.enabled),
      providerName: data?.oidc?.providerName || 'SSO',
      loginUrl: data?.oidc?.loginUrl || '/auth/oidc/login',
    },
    app: {
      name: data?.app?.name || 'Kuro Hub',
      version: data?.app?.version || '1.0.0',
      baseUrl: data?.app?.baseUrl || '',
      openluckyPublicUrl: data?.app?.openluckyPublicUrl || '',
      headplanePublicUrl: data?.app?.headplanePublicUrl || '',
      pvePublicUrl: data?.app?.pvePublicUrl || '',
      demoMode: Boolean(data?.app?.demoMode),
    },
  });
  return data;
}

export async function refreshOverview() {
  if (singletonCore._overviewPromise) {
    return singletonCore._overviewPromise;
  }
  store.set({ overviewLoading: true });
  const run = (async () => {
    try {
      const overview = await apiGet('/api/overview');
      const curState = store.get();
      const curApp = curState.app || {};
      const nextApp = { ...curApp };
      if (overview?.integrations?.openlucky?.publicUrl) {
        nextApp.openluckyPublicUrl = overview.integrations.openlucky.publicUrl;
      }
      if (overview?.integrations?.pve?.publicUrl) {
        nextApp.pvePublicUrl = overview.integrations.pve.publicUrl;
      }
      const s = overview?.summary || {};
      const patch = {
        overview,
        overviewLoading: false,
        overviewUpdatedAt: Date.now(),
        app: nextApp,
      };
      if (s.meshTotal !== undefined && overview?.integrations?.headscale?.status !== 'error') {
        const total = Number(s.meshTotal || 0);
        const online = Number(s.meshOnline || 0);
        patch.meshSummary = {
          total,
          online,
          offline: Math.max(0, total - online),
          approvedRoutes: Number(s.meshApprovedRoutes || 0),
          pendingRoutes: Number(s.meshPendingRoutes || 0),
        };
      }
      if (s.vpsTotal !== undefined) {
        patch.vpsSummary = {
          total: Number(s.vpsTotal || 0),
          online: Number(s.vpsOnline || 0),
        };
      }
      if (s.proxyTotal !== undefined && overview?.integrations?.openlucky?.status !== 'error') {
        patch.openluckySummary = {
          domainsTotal: Number(s.proxyTotal || 0),
        };
      }
      if (overview?.pveSummary && overview?.integrations?.pve?.status !== 'error') {
        patch.pveSummary = overview.pveSummary;
      }
      store.set(patch);
      return overview;
    } catch (err) {
      store.set({ overviewLoading: false });
      throw err;
    } finally {
      singletonCore._overviewPromise = null;
    }
  })();
  singletonCore._overviewPromise = run;
  return run;
}
