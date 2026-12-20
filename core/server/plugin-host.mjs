/**
 * Kuro Hub Microkernel — Core Plugin Host
 *
 * Manages the full plugin lifecycle across:
 *   1. Built-in plugins: `<rootDir>/plugins/<id>/manifest.mjs`
 *   2. External mounted extensions: `<extensionsDir>/<id>/manifest.{mjs,json}`
 *   3. User-created Web custom plugins stored in SQLite `custom_plugins`
 *
 * Coordinates CapabilityBus, MigrationLedger, McpHub, UI navigation overrides,
 * Home dashboard layout, declarative widget data fetching, HTTP service proxying,
 * and Agent-interactive proactive sources & webhooks.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertSafeOutboundTargetUrl } from '../../server/adapters/dsh.mjs';
import { redactSecrets } from '../../server/lib/secret-redaction.mjs';
import {
  EXTERNAL_EMITTABLE_STANDARD_EVENTS,
  STANDARD_PLUGIN_EVENTS,
  createCapabilityBus,
} from './capability-bus.mjs';
export { STANDARD_PLUGIN_EVENTS };
import { createMigrationLedger } from './migration-ledger.mjs';
import { createPluginDbManager } from './plugin-db-manager.mjs';
import {
  DEFAULT_EXTERNAL_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_CHARS,
  MCP_MODES,
  createMcpHub,
  extractJsonPath,
} from './mcp-hub.mjs';

export const VALID_PROTOCOLS = Object.freeze([
  'native-fullstack',
  'http-service',
  'iframe-embed',
  'mcp-only',
  'declarative-card',
]);
const PROTOCOL_SET = new Set(VALID_PROTOCOLS);

export const VALID_NAV_ZONES = Object.freeze([
  'panel-top',
  'panel-group',
  'panel-bottom',
  'chat-sidebar',
  'settings-tab',
  'hidden',
]);
const NAV_ZONE_SET = new Set(VALID_NAV_ZONES);
const PANEL_NAV_ZONES = new Set(['panel-group', 'panel-top', 'panel-bottom']);

export const PANEL_LAYOUT_STANDALONE_GROUP_ID = '__standalone__';
export const VALID_PANEL_GROUP_TONES = Object.freeze(['blue', 'teal', 'indigo', 'purple', 'green', 'amber']);
const PANEL_GROUP_TONE_SET = new Set(VALID_PANEL_GROUP_TONES);
const PANEL_GROUP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const PANEL_LAYOUT_CONFIG_ID = 'kuro_panel_nav_layout';

export const DEFAULT_PANEL_GROUPS = Object.freeze([
  { id: 'portal-assets', label: '导航与图标', tone: 'teal', order: 10 },
  { id: 'personal', label: '个人空间', tone: 'indigo', order: 20 },
  { id: 'net-compute', label: '网络与计算', tone: 'purple', order: 30 },
  { id: 'gateway-sec', label: '网关与安全', tone: 'green', order: 40 },
]);

export const BUILTIN_VIEW_DEFAULT_GROUP = Object.freeze({
  homepage: Object.freeze({ groupId: 'portal-assets', order: 10, standalone: false }),
  iconhub: Object.freeze({ groupId: 'portal-assets', order: 20, standalone: false }),
  notes: Object.freeze({ groupId: 'personal', order: 10, standalone: false }),
  ledger: Object.freeze({ groupId: 'personal', order: 20, standalone: false }),
  pve: Object.freeze({ groupId: 'net-compute', order: 10, standalone: false }),
  'vps-sub': Object.freeze({ groupId: 'net-compute', order: 20, standalone: false }),
  mesh: Object.freeze({ groupId: 'net-compute', order: 30, standalone: false }),
  openlucky: Object.freeze({ groupId: 'gateway-sec', order: 10, standalone: false }),
  logs: Object.freeze({ groupId: '__standalone__', order: 10, standalone: true }),
});

export const VALID_SETTINGS_UI_TABS = Object.freeze([
  'config',
  'appearance',
  'mcp',
  'agent',
  'overview',
]);
const SETTINGS_UI_TAB_SET = new Set(VALID_SETTINGS_UI_TABS);

export const VALID_ICON_TYPES = Object.freeze(['builtin', 'lucide', 'iconhub', 'url', 'emoji']);
const ICON_TYPE_SET = new Set(VALID_ICON_TYPES);

export const VALID_WIDGET_SLOTS = Object.freeze([
  'hero-kpi',
  'main-left',
  'main-right',
  'full-bottom',
]);
const WIDGET_SLOT_SET = new Set(VALID_WIDGET_SLOTS);

export const VALID_WIDGET_RENDER_MODES = Object.freeze([
  'template-card',
  'native-widget',
  'iframe-widget',
]);
const WIDGET_RENDER_MODE_SET = new Set(VALID_WIDGET_RENDER_MODES);

export const VALID_WIDGET_TEMPLATES = Object.freeze([
  'stat-kpi',
  'status-list',
  'quick-links',
  'sparkline-chart',
  'action-panel',
]);
const WIDGET_TEMPLATE_SET = new Set(VALID_WIDGET_TEMPLATES);

const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RESERVED_PLUGIN_IDS = new Set(['core', 'custom', 'bootstrap', 'all', '__proto__', 'constructor', 'prototype']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

const initializedHostDbs = new WeakSet();

function resolveSqlite(db) {
  const sqlite = db?.db ?? db;
  if (!sqlite || typeof sqlite.exec !== 'function' || typeof sqlite.prepare !== 'function') {
    throw new Error('createPluginHost requires a valid SQLite DatabaseSync or HubDatabase instance');
  }
  return sqlite;
}

function nowIso() {
  return new Date().toISOString();
}

function makeHttpError(statusCode, message, code = '', extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  if (extra && typeof extra === 'object') err.extra = extra;
  return err;
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw, (key, value) => (DANGEROUS_KEYS.has(key) ? undefined : value));
  } catch {
    return fallback;
  }
}

function normalizePluginId(raw) {
  const id = String(raw ?? '').trim().toLowerCase();
  if (!id || RESERVED_PLUGIN_IDS.has(id) || !SAFE_PLUGIN_ID_RE.test(id)) {
    return '';
  }
  return id;
}

function toStoragePluginId(pluginId) {
  const clean = String(pluginId ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+/, '');
  return clean.slice(0, 64) || 'plugin';
}

function normalizeStringArray(raw, { lower = false, max = 64 } = {}) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    let val = String(item ?? '').trim();
    if (lower) val = val.toLowerCase();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeIcon(raw, fallbackTone = 'teal') {
  if (!raw) {
    return { type: 'builtin', value: 'puzzle', tone: fallbackTone };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
      return { type: 'url', value: trimmed, tone: fallbackTone };
    }
    return { type: 'builtin', value: trimmed || 'puzzle', tone: fallbackTone };
  }
  const type = ICON_TYPE_SET.has(String(raw.type || '').trim().toLowerCase())
    ? String(raw.type).trim().toLowerCase()
    : 'builtin';
  return {
    type,
    value: String(raw.value ?? 'puzzle').trim().slice(0, 512),
    tone: String(raw.tone || fallbackTone || 'teal').trim().slice(0, 32),
  };
}

function normalizeNav(rawNav, { pluginId, name, shortName, tone }) {
  if (!rawNav || typeof rawNav !== 'object') {
    return {
      zone: 'hidden',
      group: null,
      order: 100,
      items: [],
    };
  }

  const zoneRaw = String(rawNav.zone || 'panel-group').trim().toLowerCase();
  const zone = NAV_ZONE_SET.has(zoneRaw) ? zoneRaw : 'panel-group';

  let group = null;
  if (typeof rawNav.group === 'string' && rawNav.group.trim()) {
    const gid = rawNav.group.trim().toLowerCase();
    group = { id: gid, label: rawNav.groupLabel || rawNav.group.trim(), order: 50 };
  } else if (rawNav.group && typeof rawNav.group === 'object') {
    const gid = String(rawNav.group.id || 'default').trim().toLowerCase();
    group = {
      id: gid || 'default',
      label: String(rawNav.group.label || rawNav.group.title || gid || '通用').trim(),
      order: Number.isFinite(Number(rawNav.group.order)) ? Number(rawNav.group.order) : 50,
    };
  }

  const baseOrder = Number.isFinite(Number(rawNav.order)) ? Number(rawNav.order) : 100;
  const rawItems = Array.isArray(rawNav.items) ? rawNav.items : [];
  const items = rawItems
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => {
      const view = String(item.view || item.viewId || item.id || pluginId).trim();
      const itemId = String(item.id || view || `${pluginId}-${idx}`).trim();
      const itemLabel = String(item.label || item.name || name || pluginId).trim();
      const itemZoneRaw = String(item.zone || '').trim().toLowerCase();
      const itemZone = NAV_ZONE_SET.has(itemZoneRaw) ? itemZoneRaw : '';
      return {
        id: itemId,
        view,
        zone: itemZone || null,
        label: itemLabel,
        shortLabel: String(item.shortLabel || item.shortName || shortName || itemLabel).trim(),
        aliases: normalizeStringArray(item.aliases, { lower: true }),
        order: Number.isFinite(Number(item.order)) ? Number(item.order) : baseOrder + idx,
        icon: normalizeIcon(item.icon, tone),
        badge: item.badge && typeof item.badge === 'object' ? { ...item.badge } : item.badge ? String(item.badge) : null,
        render: item.render && typeof item.render === 'object' ? { ...item.render } : item.render ? String(item.render) : null,
      };
    });

  return {
    zone,
    group,
    order: baseOrder,
    items,
  };
}

function normalizeHomeWidgets(rawWidgets, { pluginId, name }) {
  if (!Array.isArray(rawWidgets)) return [];
  const out = [];
  const seen = new Set();

  for (let i = 0; i < rawWidgets.length; i += 1) {
    const w = rawWidgets[i];
    if (!w || typeof w !== 'object') continue;
    const id = String(w.id || `${pluginId}-widget-${i + 1}`).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const slotRaw = String(w.slot || 'main-left').trim().toLowerCase();
    const slot = WIDGET_SLOT_SET.has(slotRaw) ? slotRaw : 'main-left';

    const renderModeRaw = String(w.renderMode || 'template-card').trim().toLowerCase();
    const renderMode = WIDGET_RENDER_MODE_SET.has(renderModeRaw) ? renderModeRaw : 'template-card';

    const templateRaw = String(w.template || 'status-list').trim().toLowerCase();
    const template = WIDGET_TEMPLATE_SET.has(templateRaw) ? templateRaw : 'status-list';

    const size = String(w.size || 'md').trim().toLowerCase();
    const allowedSizes = normalizeStringArray(w.allowedSizes, { lower: true });

    const refresh =
      w.refresh && typeof w.refresh === 'object'
        ? {
            intervalSec: Number.isFinite(Number(w.refresh.intervalSec))
              ? Math.max(0, Number(w.refresh.intervalSec))
              : Number.isFinite(Number(w.refresh.intervalMs))
                ? Math.max(0, Math.round(Number(w.refresh.intervalMs) / 1000))
                : 0,
            manual: w.refresh.manual !== false,
          }
        : {
            intervalSec: Number.isFinite(Number(w.refresh)) ? Math.max(0, Number(w.refresh)) : 0,
            manual: true,
          };

    out.push({
      id,
      pluginId,
      title: String(w.title || name || id).trim(),
      description: String(w.description || '').trim(),
      defaultEnabled: w.defaultEnabled !== false,
      slot,
      size,
      allowedSizes: allowedSizes.length > 0 ? allowedSizes : [size],
      renderMode,
      template,
      refresh,
      order: Number.isFinite(Number(w.order)) ? Number(w.order) : (i + 1) * 10,
      iframeUrl: String(w.iframeUrl || '').trim(),
      dataEndpoint: String(w.dataEndpoint || '').trim(),
      entry: String(w.entry || '').trim(),
      styles: normalizeStringArray(w.styles),
      clickTargetView: String(w.clickTargetView || '').trim(),
      dataSource: w.dataSource && typeof w.dataSource === 'object' ? { ...w.dataSource } : null,
      userPropsSchema: w.userPropsSchema && typeof w.userPropsSchema === 'object' ? w.userPropsSchema : null,
      defaultProps: w.defaultProps && typeof w.defaultProps === 'object' ? { ...w.defaultProps } : {},
      fetchData: typeof w.fetchData === 'function' ? w.fetchData : null,
    });
  }
  return out;
}

function normalizeMcpSpec(rawMcp, { pluginId, httpSpec }) {
  if (!rawMcp || typeof rawMcp !== 'object') {
    return {
      enabled: false,
      mode: 'none',
      namespace: pluginId.replace(/[^a-z0-9_]+/g, '_'),
      systemHint: '',
      legacyToolPrefixes: [],
      connection: {},
      policy: { scopeKey: `plugin:${pluginId}`, defaultRoles: ['chief'], defaultApprovalMode: 'auto' },
      tools: [],
      resources: [],
      prompts: [],
      actions: [],
    };
  }

  const rawMode = String(rawMcp.mode || '').trim().toLowerCase();
  let mode = rawMode === 'native' ? 'native' : MCP_MODES.includes(rawMode) ? rawMode : 'none';
  if (mode === 'none') {
    if (Array.isArray(rawMcp.actions) && rawMcp.actions.length > 0) {
      mode = 'http-action-bridge';
    } else if (rawMcp.connection?.url) {
      mode = 'external-endpoint';
    } else if (Array.isArray(rawMcp.tools) && rawMcp.tools.length > 0) {
      mode = 'in-process';
    }
  }

  const namespace = String(rawMcp.namespace || pluginId)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'plugin';

  const rawPolicy = rawMcp.policy && typeof rawMcp.policy === 'object' ? rawMcp.policy : {};
  const defaultRoles = normalizeStringArray(rawPolicy.defaultRoles ?? rawMcp.defaultRoles ?? ['chief'], { lower: true });

  const connection = {
    ...(httpSpec && typeof httpSpec === 'object' ? httpSpec : {}),
    ...(rawMcp.connection && typeof rawMcp.connection === 'object' ? rawMcp.connection : {}),
    ...(rawMcp.baseUrl ? { baseUrl: String(rawMcp.baseUrl).trim() } : {}),
    ...(rawMcp.secretRef ? { secretRef: String(rawMcp.secretRef).trim() } : {}),
  };

  return {
    enabled: rawMcp.enabled !== false && rawMcp.enabledByDefault !== false && mode !== 'none',
    mode,
    namespace,
    systemHint: String(rawMcp.systemHint || '').trim().slice(0, 600),
    legacyToolPrefixes: normalizeStringArray(rawMcp.legacyToolPrefixes, { lower: true }),
    maxOutputChars: Number.isFinite(Number(rawMcp.maxOutputChars))
      ? Number(rawMcp.maxOutputChars)
      : DEFAULT_MAX_OUTPUT_CHARS,
    connection,
    policy: {
      scopeKey: `plugin:${pluginId}`,
      defaultRoles: defaultRoles.length > 0 ? defaultRoles : ['chief'],
      defaultApprovalMode: String(rawPolicy.defaultApprovalMode || rawMcp.defaultApprovalMode || 'auto').trim().toLowerCase(),
      legacyScopes: normalizeStringArray(rawPolicy.legacyScopes, { lower: true }),
    },
    tools: Array.isArray(rawMcp.tools) ? rawMcp.tools : [],
    resources: Array.isArray(rawMcp.resources) ? rawMcp.resources : [],
    prompts: Array.isArray(rawMcp.prompts) ? rawMcp.prompts : [],
    actions: Array.isArray(rawMcp.actions) ? rawMcp.actions : [],
  };
}

function normalizeAgentSpec(rawAgent, { pluginId, name }) {
  const agent = rawAgent && typeof rawAgent === 'object' ? rawAgent : {};
  const rawProactive = agent.proactiveSource && typeof agent.proactiveSource === 'object' ? agent.proactiveSource : null;
  const triggerModeRaw = String(rawProactive?.triggerMode || 'poll').trim().toLowerCase();
  const triggerMode = ['poll', 'webhook', 'event'].includes(triggerModeRaw) ? triggerModeRaw : 'poll';

  const proactiveSource = rawProactive
    ? {
        enabled: rawProactive.enabled !== false,
        sourceId: String(rawProactive.sourceId || pluginId).trim(),
        label: String(rawProactive.label || name || pluginId).trim(),
        triggerMode,
        pollEndpoint: String(rawProactive.pollEndpoint || '').trim(),
        pollMethod: String(rawProactive.pollMethod || 'GET').trim().toUpperCase(),
        intervalSec: Number.isFinite(Number(rawProactive.intervalSec))
          ? Math.max(15, Number(rawProactive.intervalSec))
          : 300,
        dedupeKeyPath: String(rawProactive.dedupeKeyPath || 'id').trim(),
        itemsPath: String(rawProactive.itemsPath || '').trim(),
        titlePath: String(rawProactive.titlePath || 'title').trim(),
        summaryPath: String(rawProactive.summaryPath || 'summary').trim(),
        triagePromptHint: String(rawProactive.triagePromptHint || '').trim().slice(0, 1000),
        defaultAutonomy: String(rawProactive.defaultAutonomy || 'notify').trim().toLowerCase(),
        redlines: normalizeStringArray(rawProactive.redlines, { max: 32 }),
        webhookSecretRef: String(rawProactive.webhookSecretRef || '').trim(),
        webhookSignatureHeader: String(rawProactive.webhookSignatureHeader || '').trim(),
      }
    : null;

  const inboxActions = Array.isArray(agent.inboxActions)
    ? agent.inboxActions
        .filter((a) => a && typeof a === 'object' && (a.id || a.name))
        .map((a) => ({
          id: String(a.id || a.name).trim(),
          label: String(a.label || a.title || a.id || a.name).trim(),
          description: String(a.description || '').trim(),
          toolName: String(a.toolName || '').trim(),
          actionName: String(a.actionName || '').trim(),
          method: String(a.method || 'POST').trim().toUpperCase(),
          path: String(a.path || '').trim(),
          confirmRequired: a.confirmRequired !== false,
          tone: String(a.tone || 'blue').trim(),
        }))
    : [];

  const routingRaw = agent.routing && typeof agent.routing === 'object' ? agent.routing : {};
  const routing = {
    preferredRoles: normalizeStringArray(routingRaw.preferredRoles, { lower: true }),
    keywords: normalizeStringArray(routingRaw.keywords),
  };

  return {
    proactiveSource,
    inboxActions,
    routing,
    quickAskChips: Array.isArray(agent.quickAskChips) ? agent.quickAskChips : [],
    spotlightActions: Array.isArray(agent.spotlightActions) ? agent.spotlightActions : [],
  };
}

/**
 * Validate and normalize a plugin manifest object (built-in, extension, or custom).
 */
export function validatePluginManifest(rawManifest) {
  if (!rawManifest || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) {
    throw makeHttpError(400, 'Plugin manifest must be an object', 'INVALID_MANIFEST');
  }

  const id = normalizePluginId(rawManifest.id);
  if (!id) {
    throw makeHttpError(
      400,
      `Invalid or reserved plugin id: "${rawManifest.id ?? ''}" (must match /^[a-z0-9][a-z0-9._-]{0,63}$/)`,
      'INVALID_PLUGIN_ID'
    );
  }

  const protocol = String(rawManifest.protocol || '').trim().toLowerCase();
  if (!PROTOCOL_SET.has(protocol)) {
    throw makeHttpError(
      400,
      `Invalid plugin protocol "${rawManifest.protocol ?? ''}". Allowed: ${VALID_PROTOCOLS.join(', ')}`,
      'INVALID_PROTOCOL'
    );
  }

  if (protocol === 'iframe-embed') {
    const iframeUrl = String(rawManifest.iframe?.url || rawManifest.iframeUrl || '').trim();
    if (iframeUrl && !iframeUrl.startsWith('/')) {
      assertSafeOutboundTargetUrl(iframeUrl, { allowPrivateLan: true });
    }
  }

  return { id, protocol };
}

export function normalizePluginManifest(rawManifest, { source = 'builtin', pluginDir = '' } = {}) {
  const { id, protocol } = validatePluginManifest(rawManifest);

  const name = String(rawManifest.name || id).trim().slice(0, 80);
  const shortName = String(rawManifest.shortName || name).trim().slice(0, 32);
  const tone = String(rawManifest.tone || 'teal').trim().slice(0, 32);
  const httpSpec =
    rawManifest.http && typeof rawManifest.http === 'object'
      ? { ...rawManifest.http }
      : rawManifest.service && typeof rawManifest.service === 'object'
        ? { ...rawManifest.service }
        : rawManifest.baseUrl
          ? { baseUrl: String(rawManifest.baseUrl).trim(), secretRef: String(rawManifest.secretRef || '').trim() }
          : {};

  const nav = normalizeNav(rawManifest.nav, { pluginId: id, name, shortName, tone });
  const homeWidgets = normalizeHomeWidgets(rawManifest.homeWidgets, { pluginId: id, name });
  const mcp = normalizeMcpSpec(rawManifest.mcp, { pluginId: id, httpSpec });
  const agent = normalizeAgentSpec(rawManifest.agent, { pluginId: id, name });

  const quickAskChips = [
    ...(Array.isArray(rawManifest.quickAskChips) ? rawManifest.quickAskChips : []),
    ...agent.quickAskChips,
  ].map((chip, idx) =>
    typeof chip === 'string'
      ? { id: `${id}-chip-${idx}`, pluginId: id, label: chip, prompt: chip }
      : { id: chip.id || `${id}-chip-${idx}`, pluginId: id, ...chip }
  );

  const spotlightActions = [
    ...(Array.isArray(rawManifest.spotlightActions) ? rawManifest.spotlightActions : []),
    ...agent.spotlightActions,
  ].map((act, idx) => ({
    id: act.id || `${id}-spot-${idx}`,
    pluginId: id,
    ...act,
  }));

  const iframe =
    rawManifest.iframe && typeof rawManifest.iframe === 'object'
      ? {
          url: String(rawManifest.iframe.url || '').trim(),
          sandbox: String(rawManifest.iframe.sandbox || 'allow-same-origin allow-scripts allow-forms allow-popups').trim(),
          allow: String(rawManifest.iframe.allow || '').trim(),
          height: String(rawManifest.iframe.height || '100%').trim(),
        }
      : rawManifest.iframeUrl
        ? {
            url: String(rawManifest.iframeUrl).trim(),
            sandbox: 'allow-same-origin allow-scripts allow-forms allow-popups',
            allow: '',
            height: '100%',
          }
        : null;

  const rawStorage = rawManifest.storage && typeof rawManifest.storage === 'object' ? rawManifest.storage : {};
  const rawStorageMode = String(rawStorage.mode || '').trim().toLowerCase();
  const explicitStorageMode =
    rawStorageMode === 'plugin-dir' || rawStorageMode === 'data-root' ? rawStorageMode : '';
  const storage = {
    mode: rawStorageMode === 'none' ? 'none' : explicitStorageMode || 'data-root',
    explicitMode: explicitStorageMode,
    sharedCoreDb: Boolean(rawStorage.sharedCoreDb),
  };

  const settingsUI = normalizeSettingsUI(rawManifest.settingsUI);

  const jobs = Array.isArray(rawManifest.jobs)
    ? rawManifest.jobs
        .filter(
          (j) =>
            j &&
            typeof j === 'object' &&
            typeof j.run === 'function' &&
            Number.isFinite(Number(j.intervalMs)) &&
            Number(j.intervalMs) > 0
        )
        .map((j, idx) => ({
          id: String(j.id || `${id}-job-${idx + 1}`).trim(),
          intervalMs: Math.max(1000, Math.floor(Number(j.intervalMs))),
          runOnBoot: Boolean(j.runOnBoot),
          run: j.run,
        }))
    : [];

  return {
    id,
    name,
    shortName,
    version: String(rawManifest.version || '1.0.0').trim().slice(0, 32),
    description: String(rawManifest.description || '').trim().slice(0, 1000),
    readme: typeof rawManifest.readme === 'string' ? rawManifest.readme : '',
    category: String(rawManifest.category || (source === 'custom' ? '自定义插件' : '系统插件')).trim().slice(0, 48),
    tone,
    author: String(rawManifest.author || (source === 'builtin' ? 'Kuro Hub' : 'User')).trim().slice(0, 64),
    protocol,
    source,
    pluginDir,
    defaultEnabled: rawManifest.defaultEnabled !== false,
    requires: normalizeStringArray(rawManifest.requires, { lower: true }),
    provides: normalizeStringArray(rawManifest.provides, { lower: true }),
    consumes: normalizeStringArray(rawManifest.consumes, { lower: true }),
    storage,
    routePrefixes: normalizeStringArray(rawManifest.routePrefixes, { max: 32 }),
    configSchema: rawManifest.configSchema && typeof rawManifest.configSchema === 'object' ? rawManifest.configSchema : null,
    defaultConfig: rawManifest.defaultConfig && typeof rawManifest.defaultConfig === 'object' ? { ...rawManifest.defaultConfig } : {},
    http: httpSpec,
    iframe,
    nav,
    settingsUI,
    homeWidgets,
    mcp,
    agent,
    quickAskChips,
    spotlightActions,
    migrations: Array.isArray(rawManifest.migrations) ? rawManifest.migrations : [],
    jobs,
    // Lifecycle hooks & optional capability provider objects (kept in memory, stripped when serializing)
    capabilities: rawManifest.capabilities && typeof rawManifest.capabilities === 'object' ? rawManifest.capabilities : null,
    registerCapabilities: typeof rawManifest.registerCapabilities === 'function' ? rawManifest.registerCapabilities : null,
    handleRoute: typeof rawManifest.handleRoute === 'function' ? rawManifest.handleRoute : null,
    handleUpgrade: typeof rawManifest.handleUpgrade === 'function' ? rawManifest.handleUpgrade : null,
    healthCheck: typeof rawManifest.healthCheck === 'function' ? rawManifest.healthCheck : null,
    onEnable: typeof rawManifest.onEnable === 'function' ? rawManifest.onEnable : null,
    onDisable: typeof rawManifest.onDisable === 'function' ? rawManifest.onDisable : null,
    onConfigChange: typeof rawManifest.onConfigChange === 'function' ? rawManifest.onConfigChange : null,
  };
}

/**
 * Strip non-serializable function hooks / internal paths from a manifest for API responses.
 */
function sanitizeManifestForApi(manifest) {
  return {
    id: manifest.id,
    name: manifest.name,
    shortName: manifest.shortName,
    version: manifest.version,
    description: manifest.description,
    category: manifest.category,
    tone: manifest.tone,
    author: manifest.author,
    protocol: manifest.protocol,
    source: manifest.source,
    defaultEnabled: manifest.defaultEnabled,
    requires: manifest.requires,
    provides: manifest.provides,
    consumes: manifest.consumes,
    storage: {
      mode: manifest.storage?.mode || 'data-root',
      sharedCoreDb: Boolean(manifest.storage?.sharedCoreDb),
    },
    routePrefixes: manifest.routePrefixes || [],
    jobCount: Array.isArray(manifest.jobs) ? manifest.jobs.length : 0,
    hasHealthCheck: Boolean(manifest.healthCheck),
    configSchema: manifest.configSchema,
    http: manifest.http
      ? {
          ...manifest.http,
          secretRef: manifest.http.secretRef || '',
        }
      : {},
    iframe: manifest.iframe,
    nav: manifest.nav,
    settingsUI: manifest.settingsUI,
    homeWidgets: manifest.homeWidgets.map(({ fetchData: _fn, ...rest }) => rest),
    mcp: {
      enabled: manifest.mcp.enabled,
      mode: manifest.mcp.mode,
      namespace: manifest.mcp.namespace,
      systemHint: manifest.mcp.systemHint,
      legacyToolPrefixes: manifest.mcp.legacyToolPrefixes || [],
      maxOutputChars: manifest.mcp.maxOutputChars,
      connection: {
        ...manifest.mcp.connection,
        secretRef: manifest.mcp.connection?.secretRef || '',
      },
      policy: manifest.mcp.policy,
      toolCount: manifest.mcp.tools.length + manifest.mcp.actions.length,
      actions: manifest.mcp.actions,
    },
    agent: manifest.agent,
    quickAskChips: manifest.quickAskChips,
    spotlightActions: manifest.spotlightActions,
  };
}

export function ensurePluginHostSchema(db) {
  const sqlite = resolveSqlite(db);
  if (initializedHostDbs.has(sqlite)) return;

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS plugin_states (
      plugin_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      mcp_enabled INTEGER NOT NULL DEFAULT 1,
      config_json TEXT NOT NULL DEFAULT '{}',
      mcp_overrides_json TEXT NOT NULL DEFAULT '{}',
      agent_overrides_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plugin_ui_overrides (
      plugin_id TEXT PRIMARY KEY,
      custom_name TEXT NOT NULL DEFAULT '',
      custom_short_name TEXT NOT NULL DEFAULT '',
      custom_zone TEXT NOT NULL DEFAULT '',
      custom_group_id TEXT NOT NULL DEFAULT '',
      custom_order INTEGER,
      custom_icon_json TEXT NOT NULL DEFAULT '',
      hidden_in_nav INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS home_layout_config (
      id TEXT PRIMARY KEY DEFAULT 'default',
      layout_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_plugins (
      id TEXT PRIMARY KEY,
      manifest_json TEXT NOT NULL,
      secret_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plugin_mcp_tools_cache (
      plugin_id TEXT PRIMARY KEY,
      tools_json TEXT NOT NULL DEFAULT '[]',
      synced_at TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS plugin_core_secrets (
      key_name TEXT PRIMARY KEY,
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  initializedHostDbs.add(sqlite);
}

/**
 * Minimal priority-0 fallback secret store registered by Core microkernel.
 * Automatically superseded whenever `plugins/vault` registers `secret-store` at priority 100.
 */
function createCoreFallbackSecretStore(sqlite, config = {}) {
  const seed = String(
    config?.vaultMasterKey ||
      process.env.HOMENET_VAULT_MASTER_KEY ||
      config?.jwtSecret ||
      config?.dataDir ||
      'kuro-hub-core-fallback-secret-key'
  );
  const keyBuf = crypto.scryptSync(seed, 'kuro-core-plugin-secret-v1', 32);

  function normKey(raw = '') {
    let s = String(raw ?? '').trim();
    if (/^vault:\/\//i.test(s)) s = s.slice('vault://'.length);
    return s
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, '_')
      .replace(/_{2,}/g, '_')
      .replace(/^[_.-]+|[_.-]+$/g, '')
      .slice(0, 64);
  }

  function storeSystemSecret(keyName, plaintext) {
    const k = normKey(keyName);
    if (!k) throw makeHttpError(400, 'Invalid secret key name');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
    const enc = Buffer.concat([cipher.update(String(plaintext ?? ''), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    sqlite
      .prepare(
        `INSERT INTO plugin_core_secrets (key_name, ciphertext, iv, auth_tag, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key_name) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           iv = excluded.iv,
           auth_tag = excluded.auth_tag,
           updated_at = excluded.updated_at`
      )
      .run(k, enc.toString('base64'), iv.toString('base64'), tag.toString('base64'), nowIso());
    return `vault://${k}`;
  }

  function resolveSecretRef(rawValue) {
    const str = String(rawValue ?? '').trim();
    if (!str) return '';
    if (!str.startsWith('vault://')) return str;
    const k = normKey(str);
    if (!k) return '';
    const row = sqlite
      .prepare('SELECT ciphertext, iv, auth_tag FROM plugin_core_secrets WHERE key_name = ? LIMIT 1')
      .get(k);
    if (!row) return '';
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, Buffer.from(row.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(row.auth_tag, 'base64'));
      return Buffer.concat([
        decipher.update(Buffer.from(row.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      return '';
    }
  }

  function deleteSystemSecret(refOrKey) {
    const k = normKey(refOrKey);
    if (!k) return false;
    const info = sqlite.prepare('DELETE FROM plugin_core_secrets WHERE key_name = ?').run(k);
    return Number(info?.changes || 0) > 0;
  }

  return {
    isVaultRef: (v) => typeof v === 'string' && v.startsWith('vault://'),
    storeSystemSecret,
    resolveSecretRef,
    deleteSystemSecret,
  };
}

function normalizeHomeLayoutPayload(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const rawSlots = input.slots && typeof input.slots === 'object' ? input.slots : {};
  const slots = {};
  for (const slotName of VALID_WIDGET_SLOTS) {
    slots[slotName] = normalizeStringArray(rawSlots[slotName], { max: 128 });
  }
  return {
    slots,
    hiddenWidgets: normalizeStringArray(input.hiddenWidgets, { max: 256 }),
    widgetSizes: input.widgetSizes && typeof input.widgetSizes === 'object' ? { ...input.widgetSizes } : {},
    widgetSpans: input.widgetSpans && typeof input.widgetSpans === 'object' ? { ...input.widgetSpans } : {},
    widgetProps: input.widgetProps && typeof input.widgetProps === 'object' ? { ...input.widgetProps } : {},
    cards: input.cards && typeof input.cards === 'object' ? { ...input.cards } : {},
  };
}

/**
 * Deterministic two-tier UI classification for every plugin:
 *   - 'panel'      ('可见面板插件'): contributes visible Panel views or iframe/declarative cards
 *   - 'background' ('后台能力插件'): headless capabilities, settings tabs, chat sidebar, MCP-only, etc.
 */
export function resolvePluginUiCategory(manifest) {
  if (!manifest || typeof manifest !== 'object') return 'background';
  const navZone = String(manifest.nav?.zone || '').trim().toLowerCase();
  if (PANEL_NAV_ZONES.has(navZone)) return 'panel';
  const protocol = String(manifest.protocol || '').trim().toLowerCase();
  if (protocol === 'iframe-embed' || protocol === 'declarative-card') return 'panel';
  if (Array.isArray(manifest.nav?.items)) {
    for (const item of manifest.nav.items) {
      const itemZone = String(item?.zone || '').trim().toLowerCase();
      if (PANEL_NAV_ZONES.has(itemZone)) return 'panel';
    }
  }
  return 'background';
}

function getUiCategoryLabel(uiCategory) {
  return uiCategory === 'panel' ? '可见面板插件' : '后台能力插件';
}

function normalizeSettingsUI(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { tabs: null, customPanels: [] };
  }

  let tabs = null;
  if (Array.isArray(raw.tabs)) {
    const cleaned = [];
    const seen = new Set();
    for (const item of raw.tabs) {
      const t = String(item ?? '').trim().toLowerCase();
      if (!t || !SETTINGS_UI_TAB_SET.has(t) || seen.has(t)) continue;
      seen.add(t);
      cleaned.push(t);
    }
    if (cleaned.length > 0) {
      tabs = cleaned;
    }
  }

  const customPanels = [];
  if (Array.isArray(raw.customPanels)) {
    const seenPanelIds = new Set();
    for (let i = 0; i < raw.customPanels.length; i += 1) {
      if (customPanels.length >= 16) break;
      const p = raw.customPanels[i];
      if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
      const id = String(p.id || `custom-panel-${i + 1}`)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '')
        .slice(0, 48);
      if (!id || DANGEROUS_KEYS.has(id) || seenPanelIds.has(id)) continue;
      const label = String(p.label ?? p.title ?? p.name ?? '').trim().slice(0, 48);
      if (!label) continue;
      seenPanelIds.add(id);
      customPanels.push({
        id,
        label,
        icon: String(p.icon || '').trim().slice(0, 32),
        order: Number.isFinite(Number(p.order)) ? Math.floor(Number(p.order)) : (i + 1) * 10,
        entry: String(p.entry || '').trim().slice(0, 256),
        description: String(p.description || '').trim().slice(0, 300),
        fields: Array.isArray(p.fields) ? p.fields.filter((f) => f && typeof f === 'object') : [],
      });
    }
    customPanels.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  return { tabs, customPanels };
}

export function resolvePluginSettingsUI(manifest, uiCategory = resolvePluginUiCategory(manifest), mcpPolicy = null) {
  const safeCategory = uiCategory === 'panel' ? 'panel' : 'background';
  const hasConfigFields = Array.isArray(manifest?.configSchema) && manifest.configSchema.length > 0;
  const storageMode = String(manifest?.storage?.mode || 'data-root').trim().toLowerCase();
  const hasIsolatedStorage = storageMode !== 'none' && !Boolean(manifest?.storage?.sharedCoreDb);
  const hasAppearance = safeCategory === 'panel';
  const mcpMode = String(manifest?.mcp?.mode || 'none').trim().toLowerCase();
  const hasMcp =
    (Boolean(mcpMode) && mcpMode !== 'none') ||
    manifest?.protocol === 'mcp-only' ||
    manifest?.protocol === 'http-service' ||
    Boolean(mcpPolicy && mcpPolicy.mode && mcpPolicy.mode !== 'none');
  const hasAgent =
    Boolean(manifest?.agent?.proactiveSource) ||
    (Array.isArray(manifest?.agent?.inboxActions) && manifest.agent.inboxActions.length > 0);

  const normalizedDeclared = normalizeSettingsUI(manifest?.settingsUI);
  let tabs;
  if (Array.isArray(normalizedDeclared.tabs) && normalizedDeclared.tabs.length > 0) {
    tabs = [...normalizedDeclared.tabs];
  } else {
    tabs = [];
    if (hasConfigFields || manifest?.protocol === 'http-service' || storageMode !== 'none') {
      tabs.push('config');
    }
    if (hasAppearance) {
      tabs.push('appearance');
    }
    if (hasMcp) {
      tabs.push('mcp');
    }
    if (hasAgent) {
      tabs.push('agent');
    }
    tabs.push('overview');
  }

  return {
    tabs,
    customPanels: normalizedDeclared.customPanels,
    sections: {
      hasConfigFields,
      hasIsolatedStorage,
      hasAppearance,
      hasMcp,
      hasAgent,
    },
  };
}

function sanitizePanelGroupId(rawId, fallbackSeed = 1) {
  const raw = String(rawId ?? '').trim().toLowerCase();
  let slug = raw
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
  if (slug && !PANEL_GROUP_ID_RE.test(slug)) {
    slug = `g-${slug}`.slice(0, 48);
  }
  if (!slug || slug === PANEL_LAYOUT_STANDALONE_GROUP_ID || DANGEROUS_KEYS.has(slug) || !PANEL_GROUP_ID_RE.test(slug)) {
    return `group-${fallbackSeed}`;
  }
  return slug;
}

export function normalizePanelLayoutPayload(raw) {
  const isUninitialized = raw === null || raw === undefined;
  if (!isUninitialized && (typeof raw !== 'object' || Array.isArray(raw))) {
    throw makeHttpError(400, 'Panel layout payload must be a JSON object', 'INVALID_PANEL_LAYOUT');
  }

  const input = isUninitialized ? {} : raw;
  if (input.groups !== undefined && !Array.isArray(input.groups)) {
    throw makeHttpError(400, 'panelLayout.groups must be an array', 'INVALID_PANEL_LAYOUT');
  }
  if (
    input.placements !== undefined &&
    (input.placements === null || typeof input.placements !== 'object' || Array.isArray(input.placements))
  ) {
    throw makeHttpError(400, 'panelLayout.placements must be a JSON object', 'INVALID_PANEL_LAYOUT');
  }

  const rawGroups = Array.isArray(input.groups)
    ? input.groups
    : DEFAULT_PANEL_GROUPS.map((g) => ({ ...g }));

  const seenIds = new Set();
  const stagedGroups = [];
  let autoCounter = 1;

  for (let i = 0; i < rawGroups.length; i += 1) {
    if (stagedGroups.length >= 32) break;
    const item = rawGroups[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;

    const label = String(item.label ?? item.title ?? item.name ?? '').trim().slice(0, 32);
    if (!label) continue;

    const hasExplicitId = String(item.id ?? '').trim().length > 0;
    let id = sanitizePanelGroupId(item.id, autoCounter);
    if (!hasExplicitId) {
      while (seenIds.has(id)) {
        autoCounter += 1;
        id = `group-${autoCounter}`;
      }
      autoCounter += 1;
    } else if (seenIds.has(id)) {
      continue;
    }

    seenIds.add(id);
    const rawTone = String(item.tone || '').trim().toLowerCase();
    const tone = PANEL_GROUP_TONE_SET.has(rawTone) ? rawTone : 'teal';
    const sortOrder = Number.isFinite(Number(item.order)) ? Number(item.order) : (i + 1) * 10;

    stagedGroups.push({ id, label, tone, sortOrder, origIdx: i });
  }

  stagedGroups.sort((a, b) => a.sortOrder - b.sortOrder || a.origIdx - b.origIdx);
  const groups = stagedGroups.map((g, idx) => ({
    id: g.id,
    label: g.label,
    tone: g.tone,
    order: (idx + 1) * 10,
  }));

  const validGroupIds = new Set(groups.map((g) => g.id));
  const rawPlacements = input.placements && typeof input.placements === 'object' ? input.placements : {};
  const placements = {};

  for (const [rawViewKey, rawPlacement] of Object.entries(rawPlacements)) {
    const viewKey = String(rawViewKey ?? '').trim().slice(0, 64);
    if (!viewKey || DANGEROUS_KEYS.has(viewKey)) continue;
    if (!rawPlacement || typeof rawPlacement !== 'object' || Array.isArray(rawPlacement)) continue;

    const rawGroupId = String(rawPlacement.groupId ?? '').trim().toLowerCase();
    const wantsStandalone = Boolean(rawPlacement.standalone) || rawGroupId === PANEL_LAYOUT_STANDALONE_GROUP_ID;
    const hasValidGroup = !wantsStandalone && Boolean(rawGroupId) && validGroupIds.has(rawGroupId);

    const groupId = hasValidGroup ? rawGroupId : PANEL_LAYOUT_STANDALONE_GROUP_ID;
    const standalone = !hasValidGroup;
    const order = Number.isFinite(Number(rawPlacement.order)) ? Math.floor(Number(rawPlacement.order)) : 100;
    const hidden = Boolean(rawPlacement.hidden);

    placements[viewKey] = {
      groupId,
      order,
      hidden,
      standalone,
    };
  }

  return {
    version: 1,
    groups,
    placements,
  };
}

function buildAuthHeadersForOutbound(httpSpec = {}, secretPlaintext = '') {
  const headers = {};
  if (httpSpec.headers && typeof httpSpec.headers === 'object') {
    for (const [k, v] of Object.entries(httpSpec.headers)) {
      const key = String(k || '').trim();
      if (!key || /[\r\n]/.test(key)) continue;
      let val = String(v ?? '');
      if (secretPlaintext && val.includes('{{secret}}')) {
        val = val.replaceAll('{{secret}}', secretPlaintext);
      }
      headers[key] = val;
    }
  }
  if (secretPlaintext) {
    const authType = String(httpSpec.authType || 'bearer').trim().toLowerCase();
    const customHeader = String(httpSpec.authHeader || '').trim();
    if (authType === 'none' || authType === 'query') {
      // noop
    } else if (authType === 'header' && customHeader) {
      const prefix = httpSpec.authPrefix !== undefined ? String(httpSpec.authPrefix) : '';
      headers[customHeader] = `${prefix}${secretPlaintext}`;
    } else if (authType === 'api-key' || authType === 'apikey') {
      headers[customHeader || 'X-API-Key'] = secretPlaintext;
    } else if (authType === 'basic') {
      const encoded = secretPlaintext.includes(':')
        ? Buffer.from(secretPlaintext, 'utf8').toString('base64')
        : secretPlaintext;
      headers[customHeader || 'Authorization'] = `Basic ${encoded}`;
    } else {
      const headerName = customHeader || 'Authorization';
      const prefix = httpSpec.authPrefix !== undefined ? String(httpSpec.authPrefix) : 'Bearer ';
      if (!headers[headerName]) {
        headers[headerName] = `${prefix}${secretPlaintext}`;
      }
    }
  }
  return headers;
}

function constantTimeStringEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createPluginHost({ config = {}, db, vault = null, rootDir = process.cwd(), hostServices = {} } = {}) {
  const sqlite = resolveSqlite(db);
  ensurePluginHostSchema(db);

  const resolvedRootDir = path.resolve(rootDir || process.cwd());
  const pluginsDir = path.resolve(config?.pluginsDir || path.join(resolvedRootDir, 'plugins'));
  const extensionsDir = path.resolve(config?.extensionsDir || path.join(resolvedRootDir, 'extensions'));

  const capabilityBus = createCapabilityBus();
  const migrationLedger = createMigrationLedger(db);
  const pluginDbManager = createPluginDbManager({
    dataDir: config?.dataDir,
    defaultStorageMode: config?.pluginDbStorageMode || process.env.PLUGIN_DB_STORAGE_MODE || 'data-root',
  });

  // Core registers a minimal secret-store fallback at priority 0.
  const coreFallbackSecretStore = createCoreFallbackSecretStore(sqlite, config);
  capabilityBus.register('secret-store', coreFallbackSecretStore, { pluginId: 'core', priority: 0 });

  // If a Vault manager is passed at boot, register it at priority 50
  // (allowing `plugins/vault` to upgrade to priority 100 seamlessly).
  if (vault && typeof vault.resolveSecretRef === 'function') {
    capabilityBus.register('secret-store', vault, { pluginId: 'vault-builtin', priority: 50 });
    if (typeof vault.issueSecretLease === 'function') {
      capabilityBus.register('secret-lease', vault, { pluginId: 'vault-builtin', priority: 50 });
    }
  }

  const mcpHub = createMcpHub({ db, vault, capabilityBus });

  /** @type {Map<string, { manifest: any, pluginDir: string, state: any, uiOverride: any, secretRef: string, hasReadme: boolean }>} */
  const plugins = new Map();

  /** @type {Map<string, Array<{ id: string, timer: any }>>} */
  const pluginJobTimers = new Map();

  /** @type {Set<(event: any) => any>} */
  const proactiveListeners = new Set();

  function getActiveSecretStore() {
    return capabilityBus.get('secret-store') || vault || coreFallbackSecretStore;
  }

  function resolveSecret(secretRef) {
    const raw = String(secretRef ?? '').trim();
    if (!raw) return '';
    const store = getActiveSecretStore();
    if (store && typeof store.resolveSecretRef === 'function') {
      return String(store.resolveSecretRef(raw) ?? '');
    }
    return raw.startsWith('vault://') ? '' : raw;
  }

  function storePluginSecret(pluginId, plaintext, label = '') {
    const store = getActiveSecretStore();
    const keyPath = `plugin/${pluginId}/secret`;
    if (store && typeof store.storeSystemSecret === 'function') {
      return store.storeSystemSecret(keyPath, plaintext, {
        label: label || `Plugin ${pluginId} Secret`,
        category: 'api_key',
        source: 'plugin_config',
      });
    }
    return coreFallbackSecretStore.storeSystemSecret(keyPath, plaintext);
  }

  function deletePluginSecret(secretRef) {
    if (!secretRef) return false;
    const store = getActiveSecretStore();
    if (store && typeof store.deleteSystemSecret === 'function') {
      try {
        return Boolean(store.deleteSystemSecret(secretRef));
      } catch {
        return false;
      }
    }
    return coreFallbackSecretStore.deleteSystemSecret(secretRef);
  }

  function parseEnvEnabledPlugins() {
    const raw = String(
      config?.enabledPlugins !== undefined && config?.enabledPlugins !== null && config?.enabledPlugins !== ''
        ? config.enabledPlugins
        : process.env.KURO_ENABLED_PLUGINS ?? ''
    ).trim();
    if (!raw) return null;
    const items = raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return items.length > 0 ? new Set(items) : null;
  }

  function readSavedPluginState(pluginId) {
    const row = sqlite
      .prepare(
        `SELECT plugin_id, enabled, mcp_enabled, config_json, mcp_overrides_json, agent_overrides_json, updated_at
         FROM plugin_states WHERE plugin_id = ? LIMIT 1`
      )
      .get(pluginId);
    if (!row) return null;
    return {
      enabled: Boolean(row.enabled),
      mcpEnabled: Boolean(row.mcp_enabled),
      config: safeJsonParse(row.config_json, {}),
      mcpOverrides: safeJsonParse(row.mcp_overrides_json, {}),
      agentOverrides: safeJsonParse(row.agent_overrides_json, {}),
      updatedAt: row.updated_at || '',
    };
  }

  function savePluginState(pluginId, state) {
    const ts = nowIso();
    sqlite
      .prepare(
        `INSERT INTO plugin_states (
          plugin_id, enabled, mcp_enabled, config_json, mcp_overrides_json, agent_overrides_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(plugin_id) DO UPDATE SET
          enabled = excluded.enabled,
          mcp_enabled = excluded.mcp_enabled,
          config_json = excluded.config_json,
          mcp_overrides_json = excluded.mcp_overrides_json,
          agent_overrides_json = excluded.agent_overrides_json,
          updated_at = excluded.updated_at`
      )
      .run(
        pluginId,
        state.enabled ? 1 : 0,
        state.mcpEnabled ? 1 : 0,
        JSON.stringify(state.config || {}),
        JSON.stringify(state.mcpOverrides || {}),
        JSON.stringify(state.agentOverrides || {}),
        ts
      );
    state.updatedAt = ts;
  }

  function readUiOverride(pluginId) {
    const row = sqlite
      .prepare(
        `SELECT plugin_id, custom_name, custom_short_name, custom_zone, custom_group_id,
                custom_order, custom_icon_json, hidden_in_nav, updated_at
         FROM plugin_ui_overrides WHERE plugin_id = ? LIMIT 1`
      )
      .get(pluginId);
    if (!row) return null;
    return {
      pluginId: row.plugin_id,
      customName: row.custom_name || '',
      customShortName: row.custom_short_name || '',
      customZone: row.custom_zone || '',
      customGroupId: row.custom_group_id || '',
      customOrder: row.custom_order !== null && row.custom_order !== undefined ? Number(row.custom_order) : null,
      customIcon: row.custom_icon_json ? safeJsonParse(row.custom_icon_json, null) : null,
      hiddenInNav: Boolean(row.hidden_in_nav),
      updatedAt: row.updated_at || '',
    };
  }

  function resolveStorageOptsForRecord(rec) {
    return {
      pluginDir: rec.pluginDir || rec.manifest.pluginDir || '',
      storageMode: rec.manifest.storage?.explicitMode || undefined,
      migrations: rec.manifest.migrations || [],
    };
  }

  function getPluginDb(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (!rec.state.enabled) {
      throw makeHttpError(409, `Plugin "${id}" is disabled`, 'PLUGIN_DISABLED');
    }
    const handle = pluginDbManager.openPluginDb(toStoragePluginId(id), resolveStorageOptsForRecord(rec));
    return handle.db;
  }

  function ensurePluginKvTable(pluginSqlite) {
    pluginSqlite.exec(`
      CREATE TABLE IF NOT EXISTS plugin_kv (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL DEFAULT 'null',
        updated_at TEXT NOT NULL
      );
    `);
  }

  function getPluginStorage(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    const opts = resolveStorageOptsForRecord(rec);
    const storageId = toStoragePluginId(id);
    const stats = pluginDbManager.getPluginDbStats(storageId, {
      pluginDir: opts.pluginDir,
      storageMode: opts.storageMode,
    });

    Object.defineProperties(stats, {
      setKv: {
        enumerable: false,
        configurable: true,
        value(key, value) {
          const kvKey = String(key ?? '').trim();
          if (!kvKey || rec.manifest.storage?.sharedCoreDb) return false;
          const wasOpen = Boolean(pluginDbManager.getOpenHandle(storageId));
          const handle = pluginDbManager.openPluginDb(storageId, opts);
          const pluginSqlite = handle?.db;
          if (!pluginSqlite) return false;
          ensurePluginKvTable(pluginSqlite);
          pluginSqlite
            .prepare(
              `INSERT INTO plugin_kv (key, value_json, updated_at)
               VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET
                 value_json = excluded.value_json,
                 updated_at = excluded.updated_at`
            )
            .run(kvKey, JSON.stringify(value ?? null), nowIso());
          if (!wasOpen && !rec.state.enabled) {
            pluginDbManager.closePluginDb(storageId);
          }
          return true;
        },
      },
      getKv: {
        enumerable: false,
        configurable: true,
        value(key, fallback = null) {
          const kvKey = String(key ?? '').trim();
          if (!kvKey || rec.manifest.storage?.sharedCoreDb) return fallback;
          const wasOpen = Boolean(pluginDbManager.getOpenHandle(storageId));
          const curStats = pluginDbManager.getPluginDbStats(storageId, {
            pluginDir: opts.pluginDir,
            storageMode: opts.storageMode,
          });
          if (!wasOpen && !curStats?.exists) return fallback;
          const handle = pluginDbManager.openPluginDb(storageId, opts);
          const pluginSqlite = handle?.db;
          if (!pluginSqlite) return fallback;
          try {
            const tbl = pluginSqlite
              .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_kv' LIMIT 1")
              .get();
            if (!tbl) return fallback;
            const row = pluginSqlite.prepare('SELECT value_json FROM plugin_kv WHERE key = ? LIMIT 1').get(kvKey);
            if (!row) return fallback;
            return safeJsonParse(row.value_json, fallback);
          } finally {
            if (!wasOpen && !rec.state.enabled) {
              pluginDbManager.closePluginDb(storageId);
            }
          }
        },
      },
    });

    return stats;
  }

  function readRuntimeEnvRaw(envName) {
    const key = String(envName || '').trim();
    if (!key) return undefined;
    switch (key) {
      case 'PVE_URL':
        return config?.pve?.url;
      case 'PVE_API_TOKEN':
        return config?.pve?.apiToken;
      case 'PVE_TLS_INSECURE':
        return config?.pve?.tlsInsecure;
      case 'PVE_PUBLIC_URL':
        return config?.pve?.publicUrl;
      case 'PVE_PROTECTED_VMIDS':
        return Array.isArray(config?.pve?.protectedVmids) && config.pve.protectedVmids.length > 0
          ? config.pve.protectedVmids.join(',')
          : '';
      case 'HEADSCALE_URL':
        return config?.headscale?.url;
      case 'HEADSCALE_CONTROL_URL':
        return config?.headscale?.controlUrl;
      case 'HEADSCALE_API_KEY':
        return config?.headscale?.apiKey;
      case 'HEADPLANE_PUBLIC_URL':
        return config?.headscale?.headplanePublicUrl;
      case 'OPENLUCKY_URL':
        return config?.openlucky?.url;
      case 'OPENLUCKY_USERNAME':
        return config?.openlucky?.username;
      case 'OPENLUCKY_PASSWORD':
        return config?.openlucky?.password;
      case 'OPENLUCKY_PUBLIC_URL':
        return config?.openlucky?.publicUrl;
      case 'OPENLUCKY_LAN_AUTH_HEADER':
        return config?.openlucky?.lanAuthHeader;
      case 'WAF_HEALTH_URL':
        return config?.waf?.healthUrl;
      case 'WAF_PUBLIC_URL':
        return config?.waf?.publicUrl;
      case 'WAF_ROUTES_FILE':
        return config?.waf?.routesFile;
      case 'WAF_SYNC_URL':
        return config?.waf?.syncUrl;
      case 'WAF_SYNC_TOKEN':
        return config?.waf?.syncToken;
      case 'DSH_URL':
        return config?.dsh?.url;
      case 'DSH_API_TOKEN':
        return config?.dsh?.apiToken;
      case 'DSH_TLS_INSECURE':
        return config?.dsh?.tlsInsecure;
      case 'MODEL_GATEWAY_URL':
        return config?.dsh?.modelGatewayUrl;
      case 'MODEL_GATEWAY_API_KEY':
        return config?.dsh?.modelGatewayKey;
      case 'DEEPSEEK_API_KEY':
        return config?.dsh?.deepseekApiKey;
      case 'ICONHUB_ENGINE_URL':
        return config?.iconhub?.engineUrl;
      case 'ICONHUB_ENGINE_TOKEN':
        return config?.iconhub?.engineToken;
      case 'CLI_UPDATER_URL':
        return config?.cliUpdater?.url;
      case 'CLI_UPDATER_TOKEN':
        return config?.cliUpdater?.token;
      case 'GMAIL_CONTROL_PLANE_URL':
        return config?.gmailControlPlane?.url;
      default:
        return process.env[key];
    }
  }

  function coerceSchemaRuntimeValue(raw, field) {
    if (raw === undefined || raw === null) return undefined;
    if (field?.type === 'boolean') {
      if (typeof raw === 'boolean') return raw;
      const norm = String(raw).trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(norm)) return true;
      if (['0', 'false', 'no', 'off'].includes(norm)) return false;
      return undefined;
    }
    if (field?.type === 'number') {
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    const str = String(raw).trim();
    return str ? str : undefined;
  }

  function stripSecretConfigFields(manifest, rawConfig = {}) {
    const out = rawConfig && typeof rawConfig === 'object' ? { ...rawConfig } : {};
    delete out.secretValue;
    delete out.rawSecret;
    const schema = Array.isArray(manifest?.configSchema) ? manifest.configSchema : [];
    for (const field of schema) {
      if (field?.secret && field.key) {
        delete out[field.key];
      }
    }
    return out;
  }

  function resolvePluginConfigView(record) {
    const { manifest, state, secretRef } = record;
    const schema = Array.isArray(manifest.configSchema) ? manifest.configSchema : [];
    const sanitizedConfig = stripSecretConfigFields(manifest, {
      ...manifest.defaultConfig,
      ...(state.config || {}),
    });

    let hasRuntimeSecret = false;
    for (const field of schema) {
      if (!field || !field.key) continue;
      if (field.secret) {
        delete sanitizedConfig[field.key];
        if (field.env) {
          const rawSecret = readRuntimeEnvRaw(field.env);
          if (typeof rawSecret === 'string' && rawSecret.trim().length > 0) {
            hasRuntimeSecret = true;
          }
        }
        continue;
      }

      const persistedVal = state.config?.[field.key];
      const hasPersisted = persistedVal !== undefined && persistedVal !== null && persistedVal !== '';
      if (!hasPersisted) {
        let runtimeVal = undefined;
        if (manifest.id === 'logs' && field.key === 'logRetentionDays') {
          try {
            const dbVal = db?.getSettings?.()?.logRetentionDays;
            if (Number.isFinite(Number(dbVal))) {
              runtimeVal = Number(dbVal);
            }
          } catch {
            // ignore settings read errors
          }
        } else if (field.env) {
          runtimeVal = coerceSchemaRuntimeValue(readRuntimeEnvRaw(field.env), field);
        }

        if (runtimeVal !== undefined) {
          sanitizedConfig[field.key] = runtimeVal;
        } else if (sanitizedConfig[field.key] === undefined && field.default !== undefined) {
          sanitizedConfig[field.key] = field.default;
        }
      }
    }

    const hasSecret = Boolean(secretRef || hasRuntimeSecret);
    const secretMask = hasSecret ? '••••••••' : '';
    return { sanitizedConfig, hasSecret, secretMask };
  }

  function purgePluginStorage(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (rec.state.enabled) {
      throw makeHttpError(
        409,
        `Cannot purge storage while plugin "${id}" is enabled; disable it first`,
        'PLUGIN_ENABLED'
      );
    }
    const opts = resolveStorageOptsForRecord(rec);
    const purged = pluginDbManager.purgePluginStorage(toStoragePluginId(id), {
      pluginDir: opts.pluginDir,
      storageMode: opts.storageMode,
    });
    return {
      pluginId: id,
      purged,
      storage: getPluginStorage(id),
    };
  }

  function getPluginAssetDir(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (!rec.state.enabled) {
      throw makeHttpError(403, `Plugin "${id}" is disabled`, 'PLUGIN_DISABLED');
    }
    return rec.pluginDir || rec.manifest.pluginDir || '';
  }

  function stopPluginJobs(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const entries = pluginJobTimers.get(id);
    if (!entries) return;
    for (const item of entries) {
      try {
        clearInterval(item.timer);
      } catch {
        // ignore clearInterval errors
      }
    }
    pluginJobTimers.delete(id);
  }

  function startPluginJobs(record) {
    const id = record.manifest.id;
    stopPluginJobs(id);
    if (!record.state.enabled) return;
    if (config?.enableScheduler === false) return;
    const jobs = Array.isArray(record.manifest.jobs) ? record.manifest.jobs : [];
    if (jobs.length === 0) return;

    const activeTimers = [];
    for (const job of jobs) {
      let inFlight = false;
      const runOnce = () => {
        if (inFlight || !record.state.enabled) return;
        inFlight = true;
        Promise.resolve()
          .then(() => job.run(makePluginRuntimeCtx(record)))
          .catch(() => {
            // isolate plugin background job errors
          })
          .finally(() => {
            inFlight = false;
          });
      };

      if (job.runOnBoot) {
        const bootTimer = setTimeout(runOnce, 0);
        bootTimer.unref?.();
      }
      const timer = setInterval(runOnce, Math.max(1000, Number(job.intervalMs) || 60_000));
      timer.unref?.();
      activeTimers.push({ id: job.id, timer });
    }
    pluginJobTimers.set(id, activeTimers);
  }

  function makePluginRuntimeCtx(record) {
    const id = record.manifest.id;
    return {
      pluginId: id,
      pluginDir: record.pluginDir || record.manifest.pluginDir || '',
      config: { ...record.manifest.defaultConfig, ...record.state.config },
      db,
      get pluginDb() {
        return getPluginDb(id);
      },
      getPluginDb: () => getPluginDb(id),
      get storage() {
        return getPluginStorage(id);
      },
      vault: getActiveSecretStore(),
      capabilityBus,
      events: capabilityBus.createScopedEvents(id),
      hostServices,
      isPluginEnabled,
      migrationLedger,
      mcpHub,
      resolveSecret,
      emitProactiveEvent,
    };
  }

  function registerCapabilitiesForRecord(record) {
    const { manifest } = record;
    const priority = manifest.source === 'builtin' ? 100 : manifest.source === 'extension' ? 80 : 60;
    if (manifest.capabilities && typeof manifest.capabilities === 'object') {
      for (const [cap, provider] of Object.entries(manifest.capabilities)) {
        if (provider !== null && provider !== undefined) {
          capabilityBus.register(cap, provider, { pluginId: manifest.id, priority });
        }
      }
    }
    if (typeof manifest.registerCapabilities === 'function') {
      manifest.registerCapabilities(capabilityBus, makePluginRuntimeCtx(record));
    }
  }

  function syncRecordToMcpHub(record) {
    const { manifest, state, secretRef } = record;
    const effectiveConfig = { ...manifest.defaultConfig, ...state.config };
    const mcpSpec = manifest.mcp;

    // Built-in `mode: 'native'` manifests declare metadata for static tools in server/routes/mcp.mjs;
    // do not register non-executable stub tools into McpHub unless they provide executable handlers/actions/endpoint.
    if (
      mcpSpec?.mode === 'native' &&
      !(Array.isArray(mcpSpec.actions) && mcpSpec.actions.length > 0) &&
      !mcpSpec.connection?.url &&
      !(Array.isArray(mcpSpec.tools) && mcpSpec.tools.some((t) => typeof t?.execute === 'function'))
    ) {
      mcpHub.unregisterPluginMcp(manifest.id);
      return;
    }

    const wrappedManifest =
      mcpSpec?.mode === 'in-process' && Array.isArray(mcpSpec.tools) && mcpSpec.tools.length > 0
        ? {
            ...manifest,
            mcp: {
              ...mcpSpec,
              tools: mcpSpec.tools.map((tool) =>
                tool && typeof tool.execute === 'function'
                  ? {
                      ...tool,
                      execute: (args, callCtx = {}) =>
                        tool.execute(args, {
                          ...makePluginRuntimeCtx(record),
                          ...callCtx,
                        }),
                    }
                  : tool
              ),
            },
          }
        : manifest;

    mcpHub.registerPluginMcp(manifest.id, wrappedManifest, {
      enabled: state.enabled,
      mcpEnabled: state.mcpEnabled,
      config: effectiveConfig,
      mcpOverrides: state.mcpOverrides,
      secretRef: secretRef || effectiveConfig.secretRef || manifest.mcp?.connection?.secretRef || manifest.http?.secretRef || '',
      source: manifest.source,
    });
  }

  function detectHasReadme(manifest) {
    if (manifest.source === 'custom') {
      return Boolean(manifest.readme || manifest.description);
    }
    if (!manifest.pluginDir) return false;
    try {
      const readmePath = path.join(manifest.pluginDir, 'README.md');
      return fs.existsSync(readmePath) && fs.statSync(readmePath).isFile();
    } catch {
      return false;
    }
  }

  async function mountPluginRecord(rawManifest, { source, pluginDir = '', secretRef = '' } = {}) {
    const manifest = normalizePluginManifest(rawManifest, { source, pluginDir });

    const savedState = readSavedPluginState(manifest.id);
    const envEnabled = parseEnvEnabledPlugins();
    const initialEnabled = savedState
      ? savedState.enabled
      : envEnabled
        ? envEnabled.has('*') || envEnabled.has(manifest.id)
        : manifest.defaultEnabled;

    const state = savedState || {
      enabled: initialEnabled,
      mcpEnabled: manifest.mcp?.enabled !== false,
      config: { ...manifest.defaultConfig },
      mcpOverrides: {},
      agentOverrides: {},
      updatedAt: '',
    };

    const effectiveSecretRef =
      secretRef ||
      String(state.config?.secretRef || manifest.mcp?.connection?.secretRef || manifest.http?.secretRef || '').trim();

    const record = {
      manifest,
      pluginDir: manifest.pluginDir,
      state,
      uiOverride: readUiOverride(manifest.id),
      secretRef: effectiveSecretRef,
      hasReadme: detectHasReadme(manifest),
    };

    // Execute idempotent plugin SQLite migrations if declared:
    // - default: physically isolated per-plugin SQLite via pluginDbManager (when enabled)
    // - opt-in sharedCoreDb: legacy migrationLedger on core SQLite
    if (manifest.migrations.length > 0) {
      if (manifest.storage?.sharedCoreDb) {
        migrationLedger.runPluginMigrations(manifest.id, manifest.migrations);
      } else if (state.enabled) {
        pluginDbManager.openPluginDb(toStoragePluginId(manifest.id), resolveStorageOptsForRecord(record));
      }
    }

    plugins.set(manifest.id, record);

    if (state.enabled) {
      registerCapabilitiesForRecord(record);
      if (typeof manifest.onEnable === 'function') {
        await manifest.onEnable(makePluginRuntimeCtx(record));
      }
      startPluginJobs(record);
    }

    syncRecordToMcpHub(record);

    if (savedState) {
      const savedKeys = Object.keys(savedState.config || {}).filter((k) => k !== 'secretRef');
      if (savedKeys.length > 0 || effectiveSecretRef) {
        const { sanitizedConfig: hydratedConfig } = resolvePluginConfigView(record);
        try {
          capabilityBus.emit('plugin:config:updated', {
            pluginId: manifest.id,
            config: { ...hydratedConfig },
            rawConfig: { ...(savedState.config || {}) },
            secretRef: effectiveSecretRef,
            clearSecret: false,
            resolveSecret: () => (effectiveSecretRef ? resolveSecret(effectiveSecretRef) : ''),
          });
        } catch {
          // isolate capabilityBus hydration errors
        }
      }
    }

    return record;
  }

  async function scanDirectoryForManifests(baseDir, source, { skipDirs = null } = {}) {
    const loaded = [];
    if (!baseDir || !fs.existsSync(baseDir)) return loaded;

    let entries = [];
    try {
      entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
      return loaded;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const dirent of entries) {
      if (!dirent.isDirectory()) continue;
      if (dirent.name === '_template' || dirent.name.startsWith('_') || dirent.name.startsWith('.')) {
        continue;
      }

      const dirPath = path.join(baseDir, dirent.name);
      if (skipDirs && skipDirs.has(path.resolve(dirPath))) {
        continue;
      }
      const mjsPath = path.join(dirPath, 'manifest.mjs');
      const jsonPath = path.join(dirPath, 'manifest.json');

      let rawManifest = null;
      if (fs.existsSync(mjsPath)) {
        const mod = await import(`${pathToFileURL(mjsPath).href}?t=${Date.now()}`);
        rawManifest = mod.default || mod.manifest || null;
      } else if (source === 'extension' && fs.existsSync(jsonPath)) {
        rawManifest = safeJsonParse(fs.readFileSync(jsonPath, 'utf8'), null);
      }

      if (!rawManifest) continue;
      if (!rawManifest.id) {
        rawManifest = { ...rawManifest, id: dirent.name };
      }
      loaded.push({ rawManifest, pluginDir: dirPath, source });
    }
    return loaded;
  }

  /**
   * Discover and load all plugins from:
   *   1. `<rootDir>/plugins/*\/manifest.mjs`
   *   2. `<extensionsDir>/*\/manifest.{mjs,json}`
   *   3. SQLite `custom_plugins`
   */
  async function loadAllPlugins() {
    const results = { loaded: [], errors: [] };

    // 1. Built-in plugins
    const builtinCandidates = await scanDirectoryForManifests(pluginsDir, 'builtin');
    // 2. External extensions
    const extensionCandidates = await scanDirectoryForManifests(extensionsDir, 'extension');

    for (const item of [...builtinCandidates, ...extensionCandidates]) {
      try {
        const rec = await mountPluginRecord(item.rawManifest, {
          source: item.source,
          pluginDir: item.pluginDir,
        });
        results.loaded.push(rec.manifest.id);
      } catch (err) {
        results.errors.push({
          pluginDir: item.pluginDir,
          source: item.source,
          error: err?.message || String(err),
        });
      }
    }

    // 3. SQLite custom plugins
    const customRows = sqlite
      .prepare('SELECT id, manifest_json, secret_ref, created_at, updated_at FROM custom_plugins ORDER BY created_at ASC')
      .all();

    for (const row of customRows) {
      try {
        const parsed = safeJsonParse(row.manifest_json, null);
        if (!parsed) continue;
        if (!parsed.id) parsed.id = row.id;
        const rec = await mountPluginRecord(parsed, {
          source: 'custom',
          secretRef: row.secret_ref || '',
        });
        results.loaded.push(rec.manifest.id);
      } catch (err) {
        results.errors.push({
          pluginId: row.id,
          source: 'custom',
          error: err?.message || String(err),
        });
      }
    }

    return results;
  }

  /**
   * Hot-rescan `plugins/` and `extensions/` for newly dropped plugin directories
   * that are not yet loaded, validating and mounting them dynamically.
   */
  async function rescanExtensions() {
    const loadedDirs = new Set();
    for (const rec of plugins.values()) {
      const dir = rec.pluginDir || rec.manifest?.pluginDir || '';
      if (dir) loadedDirs.add(path.resolve(dir));
    }

    const builtinCandidates = await scanDirectoryForManifests(pluginsDir, 'builtin', { skipDirs: loadedDirs });
    const extensionCandidates = await scanDirectoryForManifests(extensionsDir, 'extension', { skipDirs: loadedDirs });

    const added = [];
    const errors = [];

    for (const item of [...builtinCandidates, ...extensionCandidates]) {
      const candidateId = normalizePluginId(item.rawManifest?.id);
      if (candidateId && plugins.has(candidateId)) {
        continue;
      }
      try {
        const rec = await mountPluginRecord(item.rawManifest, {
          source: item.source,
          pluginDir: item.pluginDir,
        });
        added.push(rec.manifest.id);
      } catch (err) {
        errors.push({
          pluginDir: item.pluginDir,
          source: item.source,
          error: err?.message || String(err),
        });
      }
    }

    return {
      added,
      total: plugins.size,
      ...(errors.length > 0 ? { errors } : {}),
    };
  }

  function findDependents(pluginId, { enabledOnly = false } = {}) {
    const deps = [];
    for (const rec of plugins.values()) {
      if (rec.manifest.id === pluginId) continue;
      if (enabledOnly && !rec.state.enabled) continue;
      if (rec.manifest.requires.includes(pluginId)) {
        deps.push(rec.manifest.id);
      }
    }
    return deps;
  }

  function buildAgentSummary(record) {
    const { manifest, state } = record;
    const overrides = state.agentOverrides && typeof state.agentOverrides === 'object' ? state.agentOverrides : {};
    const baseSource = manifest.agent?.proactiveSource;
    const mergedProactive = baseSource
      ? {
          ...baseSource,
          ...(overrides.proactiveSource && typeof overrides.proactiveSource === 'object'
            ? overrides.proactiveSource
            : {}),
        }
      : null;

    return {
      hasProactiveSource: Boolean(mergedProactive),
      proactiveEnabled: Boolean(record.state.enabled && mergedProactive?.enabled),
      proactiveSource: mergedProactive,
      inboxActionsCount: manifest.agent?.inboxActions?.length || 0,
      inboxActions: manifest.agent?.inboxActions || [],
      routing: manifest.agent?.routing || { preferredRoles: [], keywords: [] },
    };
  }

  function serializePluginSummary(record, { detailed = false } = {}) {
    const { manifest, state, uiOverride, secretRef, hasReadme } = record;
    const { sanitizedConfig, hasSecret, secretMask } = resolvePluginConfigView(record);

    const rawMcpSummary = mcpHub.getPluginMcpSummary(manifest.id);
    const mcpSummary =
      rawMcpSummary ||
      (manifest.mcp?.mode === 'native'
        ? {
            pluginId: manifest.id,
            mode: 'native',
            namespace: manifest.mcp.namespace,
            scopeKey: manifest.mcp.policy?.scopeKey || `plugin:${manifest.id}`,
            enabled: Boolean(state.enabled && state.mcpEnabled),
            mcpEnabled: Boolean(state.mcpEnabled),
            defaultRoles: [...(manifest.mcp.policy?.defaultRoles || ['chief'])],
            defaultApprovalMode: manifest.mcp.policy?.defaultApprovalMode || 'auto',
            systemHint: manifest.mcp.systemHint || '',
            legacyToolPrefixes: [...(manifest.mcp.legacyToolPrefixes || [])],
            toolCount: manifest.mcp.tools.length,
            tools: manifest.mcp.tools.map((t) => ({
              fullName: t.legacyAlias || t.name,
              name: t.name,
              legacyName: t.legacyAlias || t.legacyName || '',
              title: t.title || t.name,
              description: t.description || '',
              riskLevel: t.riskLevel || 'low',
              approvalMode: t.approvalMode || 'auto',
            })),
            resourceCount: manifest.mcp.resources.length,
            promptCount: manifest.mcp.prompts.length,
          }
        : null);
    const agentSummary = buildAgentSummary(record);
    const dependents = findDependents(manifest.id);
    const storageOpts = resolveStorageOptsForRecord(record);
    const storage = pluginDbManager.getPluginDbStats(toStoragePluginId(manifest.id), {
      pluginDir: storageOpts.pluginDir,
      storageMode: storageOpts.storageMode,
    });

    const uiCategory = resolvePluginUiCategory(manifest);
    const uiCategoryLabel = getUiCategoryLabel(uiCategory);
    const settingsUI = resolvePluginSettingsUI(manifest, uiCategory, mcpSummary);

    const base = {
      id: manifest.id,
      name: manifest.name,
      shortName: manifest.shortName,
      version: manifest.version,
      description: manifest.description,
      category: manifest.category,
      uiCategory,
      uiCategoryLabel,
      settingsUI,
      tone: manifest.tone,
      author: manifest.author,
      source: manifest.source,
      protocol: manifest.protocol,
      enabled: state.enabled,
      mcpEnabled: state.mcpEnabled,
      defaultEnabled: manifest.defaultEnabled,
      requires: manifest.requires,
      provides: manifest.provides,
      consumes: manifest.consumes,
      dependents,
      nav: manifest.nav,
      uiOverride,
      homeWidgets: manifest.homeWidgets.map(({ fetchData: _fn, ...rest }) => rest),
      storage,
      mcpSummary,
      agentSummary,
      hasReadme,
      secretConfigured: hasSecret,
      hasSecret,
      secretMask,
      secretRef: secretRef || '',
      updatedAt: state.updatedAt || '',
    };

    if (!detailed) return base;

    return {
      ...base,
      manifest: sanitizeManifestForApi(manifest),
      config: sanitizedConfig,
      mcpOverrides: state.mcpOverrides || {},
      agentOverrides: state.agentOverrides || {},
      cachedMcpTools: manifest.mcp?.mode === 'external-endpoint' ? mcpHub.getCachedExternalTools(manifest.id) : null,
    };
  }

  function listPlugins() {
    return [...plugins.values()]
      .map((rec) => serializePluginSummary(rec, { detailed: false }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  function getPlugin(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) return null;
    return serializePluginSummary(rec, { detailed: true });
  }

  function isPluginEnabled(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    if (id === 'core') return true;
    const rec = plugins.get(id);
    return Boolean(rec && rec.state.enabled);
  }

  function getPluginReadme(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }

    if (rec.manifest.source === 'custom') {
      const content = rec.manifest.readme || rec.manifest.description || '';
      return {
        pluginId: id,
        source: 'custom',
        exists: Boolean(content),
        content,
      };
    }

    if (!rec.manifest.pluginDir) {
      return { pluginId: id, source: rec.manifest.source, exists: false, content: '' };
    }

    const resolvedDir = path.resolve(rec.manifest.pluginDir);
    const candidate = path.resolve(resolvedDir, 'README.md');
    if (!candidate.startsWith(resolvedDir + path.sep) || path.basename(candidate) !== 'README.md') {
      throw makeHttpError(403, 'Forbidden README path', 'FORBIDDEN_PATH');
    }

    if (!fs.existsSync(candidate)) {
      return { pluginId: id, source: rec.manifest.source, exists: false, content: '' };
    }

    const realDir = fs.realpathSync(resolvedDir);
    const realTarget = fs.realpathSync(candidate);
    if (!realTarget.startsWith(realDir + path.sep)) {
      throw makeHttpError(403, 'Forbidden README symlink target', 'FORBIDDEN_PATH');
    }

    const content = fs.readFileSync(realTarget, 'utf8');
    return {
      pluginId: id,
      source: rec.manifest.source,
      exists: true,
      content,
    };
  }

  async function applyEnableSingle(rec) {
    if (rec.state.enabled) return false;
    rec.state.enabled = true;
    savePluginState(rec.manifest.id, rec.state);
    if (!rec.manifest.storage?.sharedCoreDb && rec.manifest.migrations.length > 0) {
      pluginDbManager.openPluginDb(toStoragePluginId(rec.manifest.id), resolveStorageOptsForRecord(rec));
    }
    registerCapabilitiesForRecord(rec);
    syncRecordToMcpHub(rec);
    if (typeof rec.manifest.onEnable === 'function') {
      await rec.manifest.onEnable(makePluginRuntimeCtx(rec));
    }
    startPluginJobs(rec);
    capabilityBus.emit('plugin:enabled', {
      pluginId: rec.manifest.id,
      version: rec.manifest.version,
      source: rec.manifest.source,
      emittedAt: nowIso(),
    });
    return true;
  }

  async function applyDisableSingle(rec) {
    if (!rec.state.enabled) return false;
    rec.state.enabled = false;
    stopPluginJobs(rec.manifest.id);
    savePluginState(rec.manifest.id, rec.state);
    capabilityBus.unregisterByPlugin(rec.manifest.id);
    capabilityBus.removeListenersByPlugin(rec.manifest.id);
    syncRecordToMcpHub(rec);
    if (typeof rec.manifest.onDisable === 'function') {
      await rec.manifest.onDisable(makePluginRuntimeCtx(rec));
    }
    // Checkpoint WAL and close isolated SQLite handle cleanly while preserving data files on disk
    pluginDbManager.closePluginDb(toStoragePluginId(rec.manifest.id));
    capabilityBus.emit('plugin:disabled', {
      pluginId: rec.manifest.id,
      emittedAt: nowIso(),
    });
    return true;
  }

  async function setPluginEnabled(pluginId, enabled, { cascade = false } = {}) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    const targetEnabled = Boolean(enabled);
    const affectedIds = [];

    if (!targetEnabled) {
      // Collect transitive enabled dependents
      const toDisable = [];
      const visited = new Set([id]);
      const queue = [id];
      while (queue.length > 0) {
        const cur = queue.shift();
        const deps = findDependents(cur, { enabledOnly: true });
        for (const depId of deps) {
          if (!visited.has(depId)) {
            visited.add(depId);
            toDisable.push(depId);
            queue.push(depId);
          }
        }
      }

      if (toDisable.length > 0 && !cascade) {
        throw makeHttpError(
          409,
          `无法停用 "${id}"：以下已启用插件依赖它 (${toDisable.join(', ')})。可传入 cascade=true 一并停用。`,
          'PLUGIN_DEPENDENCY_BLOCKED',
          { dependents: toDisable }
        );
      }

      // Disable dependents first (reverse topological order)
      for (const depId of toDisable.reverse()) {
        const depRec = plugins.get(depId);
        if (depRec && (await applyDisableSingle(depRec))) {
          affectedIds.push(depId);
        }
      }
      if (await applyDisableSingle(rec)) {
        affectedIds.push(id);
      }
    } else {
      // Collect transitive missing or disabled requirements
      const missingUnknown = [];
      const disabledDeps = [];
      const visited = new Set([id]);
      const stack = [...rec.manifest.requires];

      while (stack.length > 0) {
        const reqId = stack.shift();
        if (visited.has(reqId)) continue;
        visited.add(reqId);
        const depRec = plugins.get(reqId);
        if (!depRec) {
          missingUnknown.push(reqId);
        } else if (!depRec.state.enabled) {
          disabledDeps.push(reqId);
          for (const subReq of depRec.manifest.requires) {
            if (!visited.has(subReq)) stack.push(subReq);
          }
        }
      }

      if (missingUnknown.length > 0) {
        throw makeHttpError(
          409,
          `无法启用 "${id}"：缺少必需依赖插件 (${missingUnknown.join(', ')})`,
          'PLUGIN_DEPENDENCY_MISSING',
          { missingDependencies: missingUnknown, disabledDependencies: disabledDeps }
        );
      }

      if (disabledDeps.length > 0 && !cascade) {
        throw makeHttpError(
          409,
          `无法启用 "${id}"：以下依赖插件当前未启用 (${disabledDeps.join(', ')})。可传入 cascade=true 一并启用。`,
          'PLUGIN_DEPENDENCY_DISABLED',
          { disabledDependencies: disabledDeps }
        );
      }

      for (const depId of disabledDeps.reverse()) {
        const depRec = plugins.get(depId);
        if (depRec && (await applyEnableSingle(depRec))) {
          affectedIds.push(depId);
        }
      }
      if (await applyEnableSingle(rec)) {
        affectedIds.push(id);
      }
    }

    return {
      plugin: serializePluginSummary(rec, { detailed: true }),
      affectedIds,
    };
  }

  async function updatePluginConfig(
    pluginId,
    { config: nextConfig, mcpEnabled, mcpOverrides, agentOverrides, secretValue, clearSecret = false } = {}
  ) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }

    let extractedSecretValue = secretValue;
    if (nextConfig !== undefined) {
      if (!nextConfig || typeof nextConfig !== 'object' || Array.isArray(nextConfig)) {
        throw makeHttpError(400, 'config must be a JSON object', 'INVALID_CONFIG');
      }
      const cleaned = { ...nextConfig };
      delete cleaned.secretValue;
      delete cleaned.rawSecret;
      const schema = Array.isArray(rec.manifest.configSchema) ? rec.manifest.configSchema : [];
      for (const field of schema) {
        if (field?.secret && field.key && Object.prototype.hasOwnProperty.call(cleaned, field.key)) {
          const candidate = cleaned[field.key];
          if (
            (!extractedSecretValue || typeof extractedSecretValue !== 'string') &&
            typeof candidate === 'string' &&
            candidate.length > 0 &&
            !candidate.startsWith('vault://')
          ) {
            extractedSecretValue = candidate;
          }
          delete cleaned[field.key];
        }
      }
      rec.state.config = { ...rec.state.config, ...cleaned };
    }

    if (typeof mcpEnabled === 'boolean') {
      rec.state.mcpEnabled = mcpEnabled;
    }

    if (mcpOverrides !== undefined) {
      if (!mcpOverrides || typeof mcpOverrides !== 'object' || Array.isArray(mcpOverrides)) {
        throw makeHttpError(400, 'mcpOverrides must be a JSON object', 'INVALID_MCP_OVERRIDES');
      }
      rec.state.mcpOverrides = { ...rec.state.mcpOverrides, ...mcpOverrides };
    }

    if (agentOverrides !== undefined) {
      if (!agentOverrides || typeof agentOverrides !== 'object' || Array.isArray(agentOverrides)) {
        throw makeHttpError(400, 'agentOverrides must be a JSON object', 'INVALID_AGENT_OVERRIDES');
      }
      rec.state.agentOverrides = { ...rec.state.agentOverrides, ...agentOverrides };
    }

    if (clearSecret) {
      if (rec.secretRef) {
        deletePluginSecret(rec.secretRef);
      }
      rec.secretRef = '';
      if (rec.state.config.secretRef) {
        delete rec.state.config.secretRef;
      }
      if (rec.manifest.source === 'custom') {
        sqlite.prepare('UPDATE custom_plugins SET secret_ref = ?, updated_at = ? WHERE id = ?').run('', nowIso(), id);
      }
    } else if (typeof extractedSecretValue === 'string' && extractedSecretValue.length > 0) {
      const vaultRef = storePluginSecret(id, extractedSecretValue, `${rec.manifest.name} 凭据`);
      rec.secretRef = vaultRef;
      rec.state.config = { ...rec.state.config, secretRef: vaultRef };
      if (rec.manifest.source === 'custom') {
        sqlite.prepare('UPDATE custom_plugins SET secret_ref = ?, updated_at = ? WHERE id = ?').run(vaultRef, nowIso(), id);
      }
    }

    const nonSecretConfig = stripSecretConfigFields(rec.manifest, rec.state.config);
    rec.state.config = nonSecretConfig;

    savePluginState(id, rec.state);
    try {
      const storage = getPluginStorage(id);
      if (storage && typeof storage.setKv === 'function') {
        const kvConfig = { ...nonSecretConfig };
        delete kvConfig.secretRef;
        storage.setKv('plugin_config', kvConfig);
      }
    } catch {
      // keep plugins_state update intact if isolated storage is unavailable
    }
    syncRecordToMcpHub(rec);

    const activeSecretRef = rec.secretRef || '';
    const { sanitizedConfig: effectiveConfig } = resolvePluginConfigView(rec);
    try {
      capabilityBus.emit('plugin:config:updated', {
        pluginId: id,
        config: { ...effectiveConfig },
        rawConfig: { ...nonSecretConfig },
        secretRef: activeSecretRef,
        clearSecret: Boolean(clearSecret),
        resolveSecret: () => (activeSecretRef ? resolveSecret(activeSecretRef) : ''),
      });
    } catch {
      // isolate capabilityBus listener errors
    }

    if (rec.state.enabled && typeof rec.manifest.onConfigChange === 'function') {
      await rec.manifest.onConfigChange(
        { ...rec.manifest.defaultConfig, ...rec.state.config },
        makePluginRuntimeCtx(rec)
      );
    }

    return serializePluginSummary(rec, { detailed: true });
  }

  function updatePluginUiOverride(pluginId, overridePayload = {}) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }

    const customZone = String(overridePayload.customZone ?? '').trim().toLowerCase();
    if (customZone && !NAV_ZONE_SET.has(customZone)) {
      throw makeHttpError(400, `Invalid customZone "${customZone}". Allowed: ${VALID_NAV_ZONES.join(', ')}`, 'INVALID_NAV_ZONE');
    }

    const customOrder =
      overridePayload.customOrder === null || overridePayload.customOrder === undefined || overridePayload.customOrder === ''
        ? null
        : Number(overridePayload.customOrder);
    if (customOrder !== null && !Number.isFinite(customOrder)) {
      throw makeHttpError(400, 'customOrder must be a finite number or null', 'INVALID_ORDER');
    }

    const customIcon = overridePayload.customIcon ? normalizeIcon(overridePayload.customIcon, rec.manifest.tone) : null;
    const ts = nowIso();
    const record = {
      pluginId: id,
      customName: String(overridePayload.customName ?? '').trim().slice(0, 80),
      customShortName: String(overridePayload.customShortName ?? '').trim().slice(0, 32),
      customZone,
      customGroupId: String(overridePayload.customGroupId ?? '').trim().toLowerCase().slice(0, 48),
      customOrder: customOrder !== null ? Math.floor(customOrder) : null,
      customIcon,
      hiddenInNav: Boolean(overridePayload.hiddenInNav),
      updatedAt: ts,
    };

    sqlite
      .prepare(
        `INSERT INTO plugin_ui_overrides (
          plugin_id, custom_name, custom_short_name, custom_zone, custom_group_id,
          custom_order, custom_icon_json, hidden_in_nav, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(plugin_id) DO UPDATE SET
          custom_name = excluded.custom_name,
          custom_short_name = excluded.custom_short_name,
          custom_zone = excluded.custom_zone,
          custom_group_id = excluded.custom_group_id,
          custom_order = excluded.custom_order,
          custom_icon_json = excluded.custom_icon_json,
          hidden_in_nav = excluded.hidden_in_nav,
          updated_at = excluded.updated_at`
      )
      .run(
        record.pluginId,
        record.customName,
        record.customShortName,
        record.customZone,
        record.customGroupId,
        record.customOrder,
        record.customIcon ? JSON.stringify(record.customIcon) : '',
        record.hiddenInNav ? 1 : 0,
        ts
      );

    rec.uiOverride = record;
    return record;
  }

  function resetPluginUiOverride(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    sqlite.prepare('DELETE FROM plugin_ui_overrides WHERE plugin_id = ?').run(id);
    rec.uiOverride = null;
    return { pluginId: id, reset: true };
  }

  async function upsertCustomPlugin(manifestPayload, { secretValue } = {}) {
    const normalized = normalizePluginManifest(manifestPayload, { source: 'custom' });
    const id = normalized.id;

    const existing = plugins.get(id);
    if (existing && existing.manifest.source !== 'custom') {
      throw makeHttpError(
        409,
        `Plugin id "${id}" belongs to a ${existing.manifest.source} plugin and cannot be overwritten as custom`,
        'PLUGIN_ID_CONFLICT'
      );
    }

    let secretRef = existing?.secretRef || normalized.mcp?.connection?.secretRef || normalized.http?.secretRef || '';
    if (typeof secretValue === 'string' && secretValue.length > 0) {
      secretRef = storePluginSecret(id, secretValue, `${normalized.name} 凭据`);
    }

    // Store sanitized manifest payload (never plaintext secrets)
    const storableManifest = {
      ...manifestPayload,
      id,
      protocol: normalized.protocol,
      ...(secretRef
        ? {
            http: { ...(manifestPayload.http || {}), secretRef },
            mcp: manifestPayload.mcp
              ? {
                  ...manifestPayload.mcp,
                  connection: { ...(manifestPayload.mcp.connection || {}), secretRef },
                }
              : undefined,
          }
        : {}),
    };
    delete storableManifest.secretValue;

    const ts = nowIso();
    sqlite
      .prepare(
        `INSERT INTO custom_plugins (id, manifest_json, secret_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           manifest_json = excluded.manifest_json,
           secret_ref = excluded.secret_ref,
           updated_at = excluded.updated_at`
      )
      .run(id, JSON.stringify(storableManifest), secretRef, ts, ts);

    const mounted = await mountPluginRecord(storableManifest, {
      source: 'custom',
      secretRef,
    });
    savePluginState(id, mounted.state);

    return serializePluginSummary(mounted, { detailed: true });
  }

  async function deleteCustomPlugin(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (rec.manifest.source !== 'custom') {
      throw makeHttpError(403, `Plugin "${id}" is a ${rec.manifest.source} plugin and cannot be deleted`, 'CANNOT_DELETE_NON_CUSTOM');
    }

    const enabledDeps = findDependents(id, { enabledOnly: true });
    if (enabledDeps.length > 0) {
      throw makeHttpError(
        409,
        `无法删除 "${id}"：以下已启用插件依赖它 (${enabledDeps.join(', ')})`,
        'PLUGIN_DEPENDENCY_BLOCKED',
        { dependents: enabledDeps }
      );
    }

    stopPluginJobs(id);
    if (rec.state.enabled && typeof rec.manifest.onDisable === 'function') {
      await rec.manifest.onDisable(makePluginRuntimeCtx(rec));
    }

    pluginDbManager.closePluginDb(toStoragePluginId(id));
    capabilityBus.unregisterByPlugin(id);
    capabilityBus.removeListenersByPlugin(id);
    mcpHub.unregisterPluginMcp(id);
    if (rec.secretRef) {
      deletePluginSecret(rec.secretRef);
    }

    plugins.delete(id);
    sqlite.prepare('DELETE FROM custom_plugins WHERE id = ?').run(id);
    sqlite.prepare('DELETE FROM plugin_states WHERE plugin_id = ?').run(id);
    sqlite.prepare('DELETE FROM plugin_ui_overrides WHERE plugin_id = ?').run(id);
    sqlite.prepare('DELETE FROM plugin_mcp_tools_cache WHERE plugin_id = ?').run(id);

    return { pluginId: id, deleted: true };
  }

  function getHomeLayout() {
    const row = sqlite
      .prepare("SELECT id, layout_json, updated_at FROM home_layout_config WHERE id = 'default' LIMIT 1")
      .get();
    if (!row) {
      return {
        id: 'default',
        ...normalizeHomeLayoutPayload({}),
        updatedAt: '',
      };
    }
    return {
      id: row.id,
      ...normalizeHomeLayoutPayload(safeJsonParse(row.layout_json, {})),
      updatedAt: row.updated_at || '',
    };
  }

  function updateHomeLayout(layout) {
    const normalized = normalizeHomeLayoutPayload(layout);
    const ts = nowIso();
    sqlite
      .prepare(
        `INSERT INTO home_layout_config (id, layout_json, updated_at)
         VALUES ('default', ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           layout_json = excluded.layout_json,
           updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(normalized), ts);

    return {
      id: 'default',
      ...normalized,
      updatedAt: ts,
    };
  }

  function resetHomeLayout() {
    sqlite.prepare("DELETE FROM home_layout_config WHERE id = 'default'").run();
    return getHomeLayout();
  }

  function readSavedPanelLayoutRow() {
    return sqlite
      .prepare('SELECT id, layout_json, updated_at FROM home_layout_config WHERE id = ? LIMIT 1')
      .get(PANEL_LAYOUT_CONFIG_ID);
  }

  function collectVisiblePanelViews() {
    const out = [];
    for (const rec of plugins.values()) {
      if (!rec.state.enabled) continue;
      const { manifest, uiOverride } = rec;
      const items = Array.isArray(manifest.nav?.items) ? manifest.nav.items : [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const isPrimary = i === 0;
        const effectiveZone =
          isPrimary || !item.zone
            ? uiOverride?.customZone || item.zone || manifest.nav.zone || 'hidden'
            : item.zone;
        if (!PANEL_NAV_ZONES.has(effectiveZone)) continue;
        const viewKey = String(item.view || item.id || manifest.id).trim();
        if (!viewKey || DANGEROUS_KEYS.has(viewKey)) continue;
        out.push({
          viewKey,
          pluginId: manifest.id,
          isPrimary,
          effectiveZone,
          item,
          manifest,
          uiOverride,
        });
      }
    }
    return out;
  }

  function getPanelLayout() {
    const row = readSavedPanelLayoutRow();
    const rawSaved = row ? safeJsonParse(row.layout_json, null) : null;
    const normalized = normalizePanelLayoutPayload(rawSaved);
    const validGroupIds = new Set(normalized.groups.map((g) => g.id));
    const mergedPlacements = { ...normalized.placements };

    for (const entry of collectVisiblePanelViews()) {
      const { viewKey, isPrimary, effectiveZone, item, manifest, uiOverride } = entry;
      if (Object.prototype.hasOwnProperty.call(mergedPlacements, viewKey)) continue;

      const builtinDefault = BUILTIN_VIEW_DEFAULT_GROUP[viewKey] || null;
      const defaultOrder =
        isPrimary && uiOverride?.customOrder !== null && uiOverride?.customOrder !== undefined
          ? uiOverride.customOrder
          : builtinDefault
            ? builtinDefault.order
            : Number.isFinite(Number(item.order))
              ? Math.floor(Number(item.order))
              : 100;
      const defaultHidden = Boolean(uiOverride?.hiddenInNav);

      let candidateGroupId = '';
      let wantsStandalone = false;

      if (isPrimary && uiOverride?.customGroupId) {
        candidateGroupId = String(uiOverride.customGroupId).trim().toLowerCase();
        wantsStandalone = candidateGroupId === PANEL_LAYOUT_STANDALONE_GROUP_ID;
      } else if (builtinDefault) {
        candidateGroupId = builtinDefault.groupId;
        wantsStandalone = Boolean(builtinDefault.standalone);
      } else if (effectiveZone === 'panel-top' || effectiveZone === 'panel-bottom') {
        candidateGroupId = PANEL_LAYOUT_STANDALONE_GROUP_ID;
        wantsStandalone = true;
      } else {
        candidateGroupId = String(manifest.nav?.group?.id || '').trim().toLowerCase();
        wantsStandalone = !candidateGroupId || candidateGroupId === PANEL_LAYOUT_STANDALONE_GROUP_ID;
      }

      const hasValidGroup = !wantsStandalone && Boolean(candidateGroupId) && validGroupIds.has(candidateGroupId);
      mergedPlacements[viewKey] = {
        groupId: hasValidGroup ? candidateGroupId : PANEL_LAYOUT_STANDALONE_GROUP_ID,
        order: defaultOrder,
        hidden: defaultHidden,
        standalone: !hasValidGroup,
      };
    }

    return {
      version: 1,
      groups: normalized.groups,
      placements: mergedPlacements,
      updatedAt: row?.updated_at || '',
    };
  }

  function reconcileUiOverridesFromPanelLayout(placements) {
    if (!placements || typeof placements !== 'object') return;
    const viewToRecord = new Map();
    for (const rec of plugins.values()) {
      const items = Array.isArray(rec.manifest.nav?.items) ? rec.manifest.nav.items : [];
      if (items.length === 0) continue;
      const primaryItem = items[0];
      const viewKey = String(primaryItem.view || primaryItem.id || rec.manifest.id).trim();
      if (viewKey && resolvePluginUiCategory(rec.manifest) === 'panel') {
        viewToRecord.set(viewKey, rec);
      }
    }

    for (const [viewKey, placement] of Object.entries(placements)) {
      const rec = viewToRecord.get(viewKey);
      if (!rec) continue;
      const existing = rec.uiOverride;
      const nextGroupId = placement.standalone ? '' : placement.groupId;
      const nextOrder = Number.isFinite(Number(placement.order)) ? Math.floor(Number(placement.order)) : null;
      const nextHidden = Boolean(placement.hidden);

      const hasChanges =
        !existing ||
        existing.customGroupId !== nextGroupId ||
        existing.customOrder !== nextOrder ||
        Boolean(existing.hiddenInNav) !== nextHidden;

      if (!hasChanges) continue;

      updatePluginUiOverride(rec.manifest.id, {
        customName: existing?.customName || '',
        customShortName: existing?.customShortName || '',
        customZone: existing?.customZone || '',
        customGroupId: nextGroupId,
        customOrder: nextOrder,
        customIcon: existing?.customIcon || null,
        hiddenInNav: nextHidden,
      });
    }
  }

  function updatePanelLayout(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw makeHttpError(400, 'Panel layout payload must be a JSON object', 'INVALID_PANEL_LAYOUT');
    }
    const existingRow = readSavedPanelLayoutRow();
    const existingRaw = existingRow ? safeJsonParse(existingRow.layout_json, null) : null;
    const mergedInput = {
      groups: payload.groups !== undefined ? payload.groups : existingRaw?.groups,
      placements: payload.placements !== undefined ? payload.placements : existingRaw?.placements,
    };
    const normalized = normalizePanelLayoutPayload(mergedInput);
    const ts = nowIso();
    sqlite
      .prepare(
        `INSERT INTO home_layout_config (id, layout_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           layout_json = excluded.layout_json,
           updated_at = excluded.updated_at`
      )
      .run(PANEL_LAYOUT_CONFIG_ID, JSON.stringify(normalized), ts);

    reconcileUiOverridesFromPanelLayout(normalized.placements);
    return getPanelLayout();
  }

  function resetPanelLayout() {
    sqlite.prepare('DELETE FROM home_layout_config WHERE id = ?').run(PANEL_LAYOUT_CONFIG_ID);
    for (const rec of plugins.values()) {
      if (resolvePluginUiCategory(rec.manifest) !== 'panel') continue;
      const existing = rec.uiOverride;
      if (!existing) continue;
      const hasPreservedOverride = Boolean(
        existing.customName || existing.customShortName || existing.customIcon || existing.customZone
      );
      if (!hasPreservedOverride) {
        resetPluginUiOverride(rec.manifest.id);
      } else {
        updatePluginUiOverride(rec.manifest.id, {
          customName: existing.customName,
          customShortName: existing.customShortName,
          customZone: existing.customZone,
          customGroupId: '',
          customOrder: null,
          customIcon: existing.customIcon,
          hiddenInNav: false,
        });
      }
    }
    return getPanelLayout();
  }

  function listProactiveSources() {
    const sources = [];
    for (const rec of plugins.values()) {
      if (!rec.state.enabled) continue;
      const agentSummary = buildAgentSummary(rec);
      if (!agentSummary.proactiveEnabled || !agentSummary.proactiveSource) continue;
      sources.push({
        pluginId: rec.manifest.id,
        pluginName: rec.manifest.name,
        source: rec.manifest.source,
        ...agentSummary.proactiveSource,
        inboxActions: agentSummary.inboxActions,
        routing: agentSummary.routing,
      });
    }
    sources.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
    return sources;
  }

  /**
   * Build the frontend bootstrap payload merging manifests + UI overrides + home layout.
   */
  function getBootstrapPayload() {
    const enabledPluginIds = [];
    const navGroupsMap = new Map();
    const views = [];
    const settingsTabs = [];
    const viewAliases = {};
    const homeWidgets = [];
    const quickAskChips = [];
    const spotlightActions = [];
    const inboxActionsMap = {};

    const homeLayout = getHomeLayout();
    const panelLayout = getPanelLayout();
    const panelGroupById = new Map((panelLayout.groups || []).map((g) => [g.id, g]));
    const hiddenWidgetSet = new Set(homeLayout.hiddenWidgets || []);

    for (const rec of plugins.values()) {
      if (!rec.state.enabled) continue;
      const { manifest, uiOverride } = rec;
      enabledPluginIds.push(manifest.id);

      // 1. Navigation & views (with UI override merge)
      const pluginEffectiveZone = uiOverride?.customZone || manifest.nav.zone || 'hidden';
      const baseGroupId = uiOverride?.customGroupId || manifest.nav.group?.id || pluginEffectiveZone;
      const baseGroupLabel =
        (manifest.nav.group && manifest.nav.group.id === baseGroupId && manifest.nav.group.label) ||
        manifest.category ||
        baseGroupId;
      const baseGroupOrder = manifest.nav.group?.order ?? 50;

      for (let i = 0; i < manifest.nav.items.length; i += 1) {
        const item = manifest.nav.items[i];
        const isPrimary = i === 0;
        const effectiveZone =
          isPrimary || !item.zone
            ? uiOverride?.customZone || item.zone || manifest.nav.zone || 'hidden'
            : item.zone;
        const isPanelItem = PANEL_NAV_ZONES.has(effectiveZone);
        const panelPlacement = isPanelItem ? panelLayout.placements?.[item.view] || null : null;
        const hiddenInNav = panelPlacement
          ? Boolean(panelPlacement.hidden) || effectiveZone === 'hidden'
          : Boolean(uiOverride?.hiddenInNav) || effectiveZone === 'hidden';
        const itemGroupId = panelPlacement
          ? panelPlacement.standalone
            ? PANEL_LAYOUT_STANDALONE_GROUP_ID
            : panelPlacement.groupId
          : effectiveZone === pluginEffectiveZone
            ? baseGroupId
            : uiOverride?.customGroupId || effectiveZone;
        const panelGroupMeta = panelPlacement && !panelPlacement.standalone ? panelGroupById.get(itemGroupId) || null : null;
        const zoneFallbackLabel =
          effectiveZone === 'chat-sidebar'
            ? 'Chat 侧边栏'
            : effectiveZone === 'settings-tab'
              ? '系统设置'
              : itemGroupId;
        const label = isPrimary && uiOverride?.customName ? uiOverride.customName : item.label;
        const shortLabel = isPrimary && uiOverride?.customShortName ? uiOverride.customShortName : item.shortLabel;
        const icon = isPrimary && uiOverride?.customIcon ? uiOverride.customIcon : item.icon;
        const order = panelPlacement
          ? panelPlacement.order
          : isPrimary && uiOverride?.customOrder !== null && uiOverride?.customOrder !== undefined
            ? uiOverride.customOrder
            : item.order;

        const viewDef = {
          id: item.id,
          view: item.view,
          viewId: item.view,
          pluginId: manifest.id,
          protocol: manifest.protocol,
          zone: effectiveZone,
          groupId: itemGroupId,
          label,
          name: label,
          shortLabel,
          shortName: shortLabel,
          icon,
          badge: item.badge,
          order,
          hiddenInNav,
          render: item.render,
          iframe: manifest.iframe,
        };
        views.push(viewDef);

        if (effectiveZone === 'settings-tab' && !hiddenInNav) {
          const resolvedSettingsUi = resolvePluginSettingsUI(
            manifest,
            resolvePluginUiCategory(manifest)
          );
          const firstCustomPanel = Array.isArray(resolvedSettingsUi?.customPanels)
            ? resolvedSettingsUi.customPanels[0] || null
            : null;
          const tabId = String(item.render?.tab || item.view || manifest.id).trim();
          settingsTabs.push({
            id: tabId,
            tabId,
            viewId: item.view,
            pluginId: manifest.id,
            pluginName: manifest.name,
            label,
            shortLabel,
            description: manifest.description || '',
            order,
            aliases: Array.isArray(item.aliases) ? [...item.aliases] : [],
            icon,
            module: String(item.render?.module || '').trim(),
            entry: String(item.render?.entry || firstCustomPanel?.entry || '').trim(),
            customPanelId: String(item.render?.customPanelId || firstCustomPanel?.id || '').trim(),
          });
        }

        for (const alias of item.aliases || []) {
          viewAliases[alias] = item.view;
        }

        if (!hiddenInNav) {
          const groupKey = `${effectiveZone}:${itemGroupId}`;
          if (!navGroupsMap.has(groupKey)) {
            navGroupsMap.set(groupKey, {
              id: itemGroupId,
              zone: effectiveZone,
              label: panelGroupMeta
                ? panelGroupMeta.label
                : effectiveZone === pluginEffectiveZone
                  ? baseGroupLabel
                  : zoneFallbackLabel,
              order: panelGroupMeta ? panelGroupMeta.order : baseGroupOrder,
              items: [],
            });
          }
          navGroupsMap.get(groupKey).items.push(viewDef);
        }
      }

      // Collect non-secret plugin config defaults + persisted values for widget rendering
      const publicPluginConfig = {};
      const cfgSchema = Array.isArray(manifest.configSchema) ? manifest.configSchema : [];
      const savedCfg = rec.state?.config && typeof rec.state.config === 'object' ? rec.state.config : {};
      for (const field of cfgSchema) {
        if (!field || !field.key || field.secret) continue;
        if (savedCfg[field.key] !== undefined && savedCfg[field.key] !== '') {
          publicPluginConfig[field.key] = savedCfg[field.key];
        } else if (field.default !== undefined) {
          publicPluginConfig[field.key] = field.default;
        }
      }

      // 2. Home widgets (merged with homeLayout sizes/props/hidden)
      for (const w of manifest.homeWidgets) {
        const { fetchData: _fn, ...cleanWidget } = w;
        const customSize = homeLayout.widgetSizes?.[w.id];
        const customProps = homeLayout.widgetProps?.[w.id];
        homeWidgets.push({
          ...cleanWidget,
          size: customSize || cleanWidget.size,
          userProps: { ...(cleanWidget.defaultProps || {}), ...(customProps || {}) },
          pluginConfig: publicPluginConfig,
          hidden: hiddenWidgetSet.has(w.id),
        });
      }

      // 3. Quick ask chips, spotlight actions, inbox actions
      quickAskChips.push(...manifest.quickAskChips);
      spotlightActions.push(...manifest.spotlightActions);
      if (manifest.agent?.inboxActions?.length) {
        inboxActionsMap[manifest.id] = manifest.agent.inboxActions;
      }
    }

    const navGroups = [...navGroupsMap.values()]
      .map((g) => ({
        ...g,
        items: g.items.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label)),
      }))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

    views.sort((a, b) => a.order - b.order || a.view.localeCompare(b.view));
    settingsTabs.sort((a, b) => a.order - b.order || a.tabId.localeCompare(b.tabId));
    homeWidgets.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    enabledPluginIds.sort();

    return {
      enabledPluginIds,
      capabilities: capabilityBus.listCapabilities(),
      navGroups,
      views,
      settingsTabs,
      viewAliases,
      homeWidgets,
      homeLayout,
      panelLayout,
      quickAskChips,
      spotlightActions,
      proactiveSources: listProactiveSources(),
      inboxActionsMap,
      mcpScopes: mcpHub.getPluginPolicies(),
    };
  }

  /**
   * Fetch data for a `declarative-card` / `http-service` / `native-widget` Home widget.
   */
  async function executeDeclarativeWidgetData(pluginId, widgetId, { query = {} } = {}) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (!rec.state.enabled) {
      throw makeHttpError(403, `Plugin "${id}" is disabled`, 'PLUGIN_DISABLED');
    }

    const widget = rec.manifest.homeWidgets.find((w) => w.id === widgetId);
    if (!widget) {
      throw makeHttpError(404, `Widget "${widgetId}" not found on plugin "${id}"`, 'WIDGET_NOT_FOUND');
    }

    if (typeof widget.fetchData === 'function') {
      const data = await widget.fetchData({
        ...makePluginRuntimeCtx(rec),
        widget,
        query,
      });
      return {
        ok: true,
        pluginId: id,
        widgetId: widget.id,
        template: widget.template,
        data,
        fetchedAt: nowIso(),
      };
    }

    const ds = widget.dataSource;
    if (!ds) {
      return {
        ok: true,
        pluginId: id,
        widgetId: widget.id,
        template: widget.template,
        data: widget.defaultProps || {},
        fetchedAt: nowIso(),
      };
    }

    if (ds.staticData !== undefined) {
      return {
        ok: true,
        pluginId: id,
        widgetId: widget.id,
        template: widget.template,
        data: ds.staticData,
        fetchedAt: nowIso(),
      };
    }

    const effectiveConfig = { ...rec.manifest.defaultConfig, ...rec.state.config };
    const baseUrl = String(effectiveConfig.baseUrl || rec.manifest.http?.baseUrl || rec.manifest.mcp?.connection?.baseUrl || '').trim();
    const rawTarget = ds.url
      ? String(ds.url).trim()
      : baseUrl
        ? `${baseUrl.replace(/\/+$/, '')}${String(ds.path || '/').startsWith('/') ? ds.path || '/' : `/${ds.path}`}`
        : '';

    if (!rawTarget) {
      throw makeHttpError(400, `Widget "${widgetId}" missing dataSource URL or plugin baseUrl`, 'MISSING_DATA_SOURCE_URL');
    }

    const allowPrivateLan = rec.manifest.http?.allowPrivateLan !== false;
    assertSafeOutboundTargetUrl(rawTarget, { allowPrivateLan });

    const secretRef = rec.secretRef || effectiveConfig.secretRef || rec.manifest.http?.secretRef || '';
    const secretPlaintext = resolveSecret(secretRef);
    const httpSpec = { ...rec.manifest.http, ...effectiveConfig };
    const headers = {
      Accept: 'application/json, text/plain;q=0.9',
      ...buildAuthHeadersForOutbound(httpSpec, secretPlaintext),
      ...(ds.headers && typeof ds.headers === 'object' ? ds.headers : {}),
    };

    const timeoutMs = Number(ds.timeoutMs || httpSpec.timeoutMs || DEFAULT_EXTERNAL_TIMEOUT_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(Math.max(timeoutMs, 1000), 60_000));

    try {
      const response = await fetch(rawTarget, {
        method: String(ds.method || 'GET').toUpperCase(),
        headers,
        redirect: 'error',
        signal: controller.signal,
      });

      const rawText = await response.text();
      if (!response.ok) {
        const safeErr = redactSecrets(rawText).slice(0, 300);
        throw makeHttpError(502, `Widget upstream returned HTTP ${response.status}: ${safeErr}`, 'WIDGET_UPSTREAM_ERROR');
      }

      let parsed = safeJsonParse(rawText, rawText);

      // Apply JSONPath extraction if fields / itemsPath / mapping configured
      let extracted = parsed;
      if (ds.itemsPath) {
        extracted = extractJsonPath(parsed, ds.itemsPath);
      }
      if (ds.fields && typeof ds.fields === 'object' && !Array.isArray(ds.fields)) {
        const mapped = {};
        for (const [fieldKey, jsonPath] of Object.entries(ds.fields)) {
          mapped[fieldKey] = extractJsonPath(parsed, String(jsonPath));
        }
        extracted = ds.itemsPath ? { items: extracted, fields: mapped } : mapped;
      }

      // Redact any secrets in serialized output
      const safeStr = redactSecrets(
        typeof extracted === 'string' ? extracted : JSON.stringify(extracted)
      );
      const finalData =
        typeof extracted === 'string'
          ? secretPlaintext
            ? safeStr.replaceAll(secretPlaintext, '[REDACTED:VAULT]')
            : safeStr
          : safeJsonParse(
              secretPlaintext && secretPlaintext.length >= 4
                ? safeStr.replaceAll(secretPlaintext, '[REDACTED:VAULT]')
                : safeStr,
              extracted
            );

      return {
        ok: true,
        pluginId: id,
        widgetId: widget.id,
        template: widget.template,
        data: finalData,
        fetchedAt: nowIso(),
      };
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        throw makeHttpError(504, `Widget upstream request timed out (${timeoutMs}ms)`, 'WIDGET_UPSTREAM_TIMEOUT');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Authenticated HTTP proxy for `http-service` plugins with SSRF protection & Vault injection.
   */
  async function executeProxyRequest(pluginId, subPath, req, res) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (!rec.state.enabled) {
      throw makeHttpError(403, `Plugin "${id}" is disabled`, 'PLUGIN_DISABLED');
    }

    const effectiveConfig = { ...rec.manifest.defaultConfig, ...rec.state.config };
    const baseUrl = String(effectiveConfig.baseUrl || rec.manifest.http?.baseUrl || '').trim().replace(/\/+$/, '');
    if (!baseUrl) {
      throw makeHttpError(400, `Plugin "${id}" has no baseUrl configured for proxying`, 'MISSING_BASE_URL');
    }

    const cleanSub = String(subPath || '').replace(/^\/+/, '');
    if (cleanSub.includes('..') || cleanSub.includes('\0') || cleanSub.includes('\\')) {
      throw makeHttpError(400, 'Invalid proxy sub-path', 'INVALID_PROXY_PATH');
    }

    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const targetUrl = `${baseUrl}/${cleanSub}${reqUrl.search || ''}`;
    const allowPrivateLan = rec.manifest.http?.allowPrivateLan !== false;
    assertSafeOutboundTargetUrl(targetUrl, { allowPrivateLan });

    const secretRef = rec.secretRef || effectiveConfig.secretRef || rec.manifest.http?.secretRef || '';
    const secretPlaintext = resolveSecret(secretRef);
    const httpSpec = { ...rec.manifest.http, ...effectiveConfig };

    const forwardHeaders = {};
    for (const [k, v] of Object.entries(req.headers || {})) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'cookie' || lower === 'authorization' || lower === 'x-admin-token') {
        continue;
      }
      if (typeof v === 'string') forwardHeaders[k] = v;
    }
    Object.assign(forwardHeaders, buildAuthHeadersForOutbound(httpSpec, secretPlaintext));

    const method = String(req.method || 'GET').toUpperCase();
    let bodyBuf = undefined;
    if (!['GET', 'HEAD'].includes(method)) {
      const chunks = [];
      let total = 0;
      const maxBytes = 4 * 1024 * 1024;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > maxBytes) {
          throw makeHttpError(413, 'Proxy request body too large', 'BODY_TOO_LARGE');
        }
        chunks.push(chunk);
      }
      if (chunks.length > 0) {
        bodyBuf = Buffer.concat(chunks);
      }
    }

    const timeoutMs = Number(httpSpec.timeoutMs || DEFAULT_EXTERNAL_TIMEOUT_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(Math.max(timeoutMs, 1000), 60_000));

    try {
      const upstream = await fetch(targetUrl, {
        method,
        headers: forwardHeaders,
        body: bodyBuf,
        redirect: 'error',
        signal: controller.signal,
      });

      const respHeaders = { 'Cache-Control': 'no-store' };
      const ct = upstream.headers.get('content-type');
      if (ct) respHeaders['Content-Type'] = ct;

      const arrBuf = await upstream.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      res.writeHead(upstream.status, respHeaders);
      res.end(buf);
      return true;
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        throw makeHttpError(504, `Proxy upstream timed out (${timeoutMs}ms)`, 'PROXY_TIMEOUT');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function onProactiveEvent(listener) {
    if (typeof listener !== 'function') return () => {};
    proactiveListeners.add(listener);
    return () => proactiveListeners.delete(listener);
  }

  async function emitProactiveEvent(event) {
    const listeners = [...proactiveListeners];
    for (const fn of listeners) {
      try {
        await fn(event);
      } catch {
        // isolate listener failures
      }
    }
    return event;
  }

  /**
   * Handle an inbound webhook event for Agent-interactive `triggerMode: 'webhook'` plugins.
   */
  async function handleWebhookEvent(pluginId, payload = {}, headers = {}, { rawBody = '', authenticatedUser = null } = {}) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (!rec.state.enabled) {
      throw makeHttpError(403, `Plugin "${id}" is disabled`, 'PLUGIN_DISABLED');
    }

    const agentSummary = buildAgentSummary(rec);
    const ps = agentSummary.proactiveSource;
    if (!ps || !ps.enabled || ps.triggerMode !== 'webhook') {
      throw makeHttpError(400, `Plugin "${id}" does not accept webhook proactive events`, 'WEBHOOK_NOT_ENABLED');
    }

    // Verify optional webhook secret (mandatory if unauthenticated caller!)
    const secretRef = ps.webhookSecretRef || rec.secretRef || '';
    const expectedSecret = resolveSecret(secretRef);
    if (expectedSecret) {
      const normHeaders = {};
      for (const [k, v] of Object.entries(headers || {})) {
        normHeaders[k.toLowerCase()] = String(v ?? '').trim();
      }
      const sigHeaderName = (ps.webhookSignatureHeader || 'x-hub-signature-256').toLowerCase();
      const presentedSig = normHeaders[sigHeaderName] || '';
      const presentedToken =
        normHeaders['x-plugin-webhook-secret'] ||
        normHeaders['x-webhook-secret'] ||
        (normHeaders.authorization?.startsWith('Bearer ') ? normHeaders.authorization.slice(7).trim() : '');

      let verified = false;
      if (presentedToken && constantTimeStringEqual(presentedToken, expectedSecret)) {
        verified = true;
      } else if (presentedSig && rawBody) {
        const hmacHex = crypto.createHmac('sha256', expectedSecret).update(rawBody, 'utf8').digest('hex');
        if (
          constantTimeStringEqual(presentedSig, `sha256=${hmacHex}`) ||
          constantTimeStringEqual(presentedSig, hmacHex)
        ) {
          verified = true;
        }
      }

      if (!verified && !authenticatedUser) {
        throw makeHttpError(401, 'Invalid webhook secret or signature', 'INVALID_WEBHOOK_SECRET');
      }
    } else if (!authenticatedUser) {
      throw makeHttpError(401, 'Webhook requires authentication or a configured webhook secret', 'WEBHOOK_AUTH_REQUIRED');
    }

    const dedupeVal = extractJsonPath(payload, ps.dedupeKeyPath || 'id');
    const titleVal = extractJsonPath(payload, ps.titlePath || 'title');
    const summaryVal = extractJsonPath(payload, ps.summaryPath || 'summary');

    const event = {
      id: `pevt_${crypto.randomBytes(6).toString('hex')}`,
      pluginId: id,
      sourceId: ps.sourceId || id,
      label: ps.label || rec.manifest.name,
      triggerMode: 'webhook',
      dedupeKey: String(dedupeVal ?? `${id}:${Date.now()}`).slice(0, 200),
      title: redactSecrets(String(titleVal || `${ps.label || rec.manifest.name} 新事件`)).slice(0, 240),
      summary: redactSecrets(String(summaryVal || JSON.stringify(payload))).slice(0, 1000),
      triagePromptHint: ps.triagePromptHint || '',
      defaultAutonomy: ps.defaultAutonomy || 'notify',
      redlines: ps.redlines || [],
      payload,
      receivedAt: nowIso(),
    };

    await emitProactiveEvent(event);
    return event;
  }

  /**
   * Cross-process / external plugin event bridge: POST /api/plugins/:id/events
   * Authenticates via admin session/Bearer or plugin secret/HMAC signature, enforces
   * event namespace isolation (`ext:<pluginId>:*` or domain standard events), and emits onto CapabilityBus.
   */
  async function dispatchExternalPluginEvent(
    pluginId,
    body = {},
    headers = {},
    { rawBody = '', authenticatedUser = null } = {}
  ) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const rec = plugins.get(id);
    if (!rec) {
      throw makeHttpError(404, `Plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (!rec.state.enabled) {
      throw makeHttpError(403, `Plugin "${id}" is disabled`, 'PLUGIN_DISABLED');
    }

    const isAdminUser = Boolean(authenticatedUser && (!authenticatedUser.role || authenticatedUser.role === 'admin'));
    if (!isAdminUser) {
      const ps = rec.manifest.agent?.proactiveSource || null;
      const secretRef =
        ps?.webhookSecretRef ||
        rec.secretRef ||
        rec.state?.config?.secretRef ||
        rec.manifest.http?.secretRef ||
        '';
      const expectedSecret = resolveSecret(secretRef);
      if (!expectedSecret) {
        throw makeHttpError(
          401,
          'External plugin event requires admin authentication or a configured plugin secret',
          'EVENT_AUTH_REQUIRED'
        );
      }
      const normHeaders = {};
      for (const [k, v] of Object.entries(headers || {})) {
        normHeaders[k.toLowerCase()] = String(v ?? '').trim();
      }
      const sigHeaderName = (ps?.webhookSignatureHeader || 'x-hub-signature-256').toLowerCase();
      const presentedSig = normHeaders[sigHeaderName] || '';
      const presentedToken =
        normHeaders['x-plugin-event-secret'] ||
        normHeaders['x-plugin-webhook-secret'] ||
        normHeaders['x-webhook-secret'] ||
        (normHeaders.authorization?.startsWith('Bearer ') ? normHeaders.authorization.slice(7).trim() : '');

      let verified = false;
      if (presentedToken && constantTimeStringEqual(presentedToken, expectedSecret)) {
        verified = true;
      } else if (presentedSig && rawBody) {
        const hmacHex = crypto.createHmac('sha256', expectedSecret).update(rawBody, 'utf8').digest('hex');
        if (
          constantTimeStringEqual(presentedSig, `sha256=${hmacHex}`) ||
          constantTimeStringEqual(presentedSig, hmacHex)
        ) {
          verified = true;
        }
      }
      if (!verified) {
        throw makeHttpError(401, 'Invalid plugin event secret or signature', 'INVALID_EVENT_SECRET');
      }
    }

    const eventName = String(body?.event ?? body?.type ?? '').trim().toLowerCase();
    if (!eventName || eventName.length > 128 || !/^[a-z0-9][a-z0-9._:-]*$/.test(eventName)) {
      throw makeHttpError(400, 'Invalid event name', 'INVALID_EVENT_NAME');
    }

    const allowedPrefix = `ext:${id}:`;
    const isAllowedStandard = EXTERNAL_EMITTABLE_STANDARD_EVENTS.includes(eventName);
    const isAllowedCustom = eventName.startsWith(allowedPrefix) && eventName.length > allowedPrefix.length;
    if (!isAllowedStandard && !isAllowedCustom) {
      throw makeHttpError(
        400,
        `Event "${eventName}" is not permitted for external plugin "${id}". Use "${allowedPrefix}<name>" or a domain standard event (${EXTERNAL_EMITTABLE_STANDARD_EVENTS.join(', ')}).`,
        'EVENT_NAMESPACE_DENIED'
      );
    }

    const rawPayload = body?.payload;
    const basePayload =
      rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
        ? { ...rawPayload }
        : rawPayload !== undefined
          ? { data: rawPayload }
          : {};
    const emittedAt = nowIso();
    const envelope = {
      ...basePayload,
      pluginId: id,
      sourcePluginId: id,
      source: 'external',
      event: eventName,
      emittedAt,
    };

    const delivered = capabilityBus.emit(eventName, envelope);
    return {
      ok: true,
      pluginId: id,
      event: eventName,
      delivered,
      emittedAt,
    };
  }

  function matchesRoutePrefixes(pathname, prefixes = []) {
    if (!Array.isArray(prefixes) || prefixes.length === 0) return true;
    const cleanPath = String(pathname || '');
    for (const rawPrefix of prefixes) {
      const prefix = String(rawPrefix || '').trim();
      if (!prefix) continue;
      if (
        cleanPath === prefix ||
        cleanPath.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)
      ) {
        return true;
      }
    }
    return false;
  }

  async function dispatchPluginRoute(ctx) {
    const pathname = String(ctx?.pathname || '');
    if (!pathname) return false;
    if (pathname === '/api/panel-layout') {
      const { handlePluginRoutes } = await import('./plugin-routes.mjs');
      const handled = await handlePluginRoutes(ctx);
      if (handled !== false && handled !== undefined) {
        return true;
      }
    }
    for (const rec of plugins.values()) {
      if (!rec.state.enabled || typeof rec.manifest.handleRoute !== 'function') continue;
      if (!matchesRoutePrefixes(pathname, rec.manifest.routePrefixes)) continue;
      const pluginCtx = makePluginRuntimeCtx(rec);
      const handled = await rec.manifest.handleRoute({ ...ctx, pluginCtx });
      if (handled !== false && handled !== undefined) {
        return true;
      }
      if (ctx?.res?.writableEnded || ctx?.res?.headersSent) {
        return true;
      }
    }
    return false;
  }

  function dispatchPluginUpgrade(req, socket, head, ctx = {}) {
    const rawUrl = String(req?.url || '/');
    const qIdx = rawUrl.indexOf('?');
    const pathname = (qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)).replace(/\/{2,}/g, '/');
    for (const rec of plugins.values()) {
      if (!rec.state.enabled || typeof rec.manifest.handleUpgrade !== 'function') continue;
      if (!matchesRoutePrefixes(pathname, rec.manifest.routePrefixes)) continue;
      const pluginCtx = makePluginRuntimeCtx(rec);
      const handled = rec.manifest.handleUpgrade(req, socket, head, { ...ctx, pathname, pluginCtx });
      if (handled) {
        return true;
      }
    }
    return false;
  }

  async function collectPluginHealth() {
    const items = [];
    const byId = {};
    for (const rec of plugins.values()) {
      const id = rec.manifest.id;
      if (!rec.state.enabled) {
        const entry = { pluginId: id, enabled: false, ok: true, status: 'disabled' };
        items.push(entry);
        byId[id] = entry;
        continue;
      }
      if (typeof rec.manifest.healthCheck !== 'function') {
        const entry = { pluginId: id, enabled: true, ok: true, status: 'healthy' };
        items.push(entry);
        byId[id] = entry;
        continue;
      }
      try {
        const detail = await rec.manifest.healthCheck(makePluginRuntimeCtx(rec));
        const ok = detail?.ok !== false;
        const entry = {
          pluginId: id,
          enabled: true,
          ok,
          status: String(detail?.status || (ok ? 'healthy' : 'degraded')),
          detail: detail && typeof detail === 'object' ? detail : { value: detail },
        };
        items.push(entry);
        byId[id] = entry;
      } catch (err) {
        const entry = {
          pluginId: id,
          enabled: true,
          ok: false,
          status: 'error',
          error: String(err?.message || err || 'Health check failed'),
        };
        items.push(entry);
        byId[id] = entry;
      }
    }
    items.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
    return {
      checkedAt: nowIso(),
      plugins: items,
      byId,
    };
  }

  function resolveLegacyToolPluginId(toolName) {
    const name = String(toolName ?? '').trim().toLowerCase();
    if (!name) return '';
    let bestPluginId = '';
    let bestPrefixLen = 0;
    for (const rec of plugins.values()) {
      const prefixes = rec.manifest.mcp?.legacyToolPrefixes;
      if (!Array.isArray(prefixes)) continue;
      for (const prefix of prefixes) {
        if (prefix && name.startsWith(prefix) && prefix.length > bestPrefixLen) {
          bestPluginId = rec.manifest.id;
          bestPrefixLen = prefix.length;
        }
      }
    }
    return bestPluginId;
  }

  function shutdown() {
    for (const id of [...pluginJobTimers.keys()]) {
      stopPluginJobs(id);
    }
    pluginDbManager.closeAll();
  }

  return {
    // Exposed microkernel subsystems
    capabilityBus,
    migrationLedger,
    pluginDbManager,
    mcpHub,

    // Discovery & lifecycle
    loadAllPlugins,
    rescanExtensions,
    listPlugins,
    getPlugin,
    getPluginDetail: getPlugin,
    getPluginReadme,
    isPluginEnabled,
    setPluginEnabled,
    updatePluginConfig,
    shutdown,

    // Per-plugin isolated SQLite storage & static assets
    getPluginDb,
    getPluginStorage,
    purgePluginStorage,
    getPluginAssetDir,

    // Generic plugin HTTP routes, WebSocket upgrades, health & legacy MCP tool ownership
    dispatchPluginRoute,
    dispatchPluginUpgrade,
    collectPluginHealth,
    resolveLegacyToolPluginId,

    // UI overrides, Home layout & Panel navigation layout
    updatePluginUiOverride,
    resetPluginUiOverride,
    getHomeLayout,
    updateHomeLayout,
    resetHomeLayout,
    getPanelLayout,
    updatePanelLayout,
    resetPanelLayout,
    getBootstrapPayload,

    // Custom plugins CRUD
    upsertCustomPlugin,
    deleteCustomPlugin,

    // Proactive sources, webhooks, cross-process events, declarative widgets & proxy
    listProactiveSources,
    onProactiveEvent,
    emitProactiveEvent,
    handleWebhookEvent,
    dispatchExternalPluginEvent,
    executeDeclarativeWidgetData,
    executeProxyRequest,
  };
}
