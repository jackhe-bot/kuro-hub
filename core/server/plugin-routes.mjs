/**
 * Kuro Hub Microkernel — Plugin Management, Panel Layout & Home Layout HTTP Routes
 *
 * Handles `/api/plugins/*`, `/api/panel-layout`, and `/api/home-layout`.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  SECURITY_HEADERS,
  readJsonBody,
  safeDecodeURIComponent,
  sendError,
  sendJson,
} from '../../server/http-utils.mjs';
import { EXTERNAL_EMITTABLE_STANDARD_EVENTS, STANDARD_PLUGIN_EVENTS } from './capability-bus.mjs';

const PLUGIN_ASSET_MIME_TYPES = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
});

function servePluginStaticAsset(res, method, pluginHost, pluginId, rawRelPath) {
  if (method !== 'GET' && method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed');
    return true;
  }

  let relPath = '';
  try {
    relPath = decodeURIComponent(String(rawRelPath || ''));
  } catch {
    sendError(res, 400, 'Malformed plugin asset path');
    return true;
  }

  const trimmed = relPath.replace(/^\/+/, '');
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    trimmed.includes('..')
  ) {
    sendError(res, 403, 'Forbidden plugin asset path');
    return true;
  }

  const segments = trimmed.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..' || seg.startsWith('.'))) {
    sendError(res, 403, 'Forbidden plugin asset path');
    return true;
  }

  const pluginDir = pluginHost.getPluginAssetDir(pluginId);
  if (!pluginDir) {
    sendError(res, 404, 'Plugin has no local asset directory');
    return true;
  }

  const publicRoot = path.resolve(pluginDir, 'public');
  if (!fs.existsSync(publicRoot)) {
    sendError(res, 404, 'Plugin asset not found');
    return true;
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(publicRoot);
    if (!fs.statSync(realRoot).isDirectory()) {
      sendError(res, 404, 'Plugin asset not found');
      return true;
    }
  } catch {
    sendError(res, 404, 'Plugin asset not found');
    return true;
  }

  const candidate = path.resolve(realRoot, ...segments);
  if (!candidate.startsWith(realRoot + path.sep)) {
    sendError(res, 403, 'Forbidden plugin asset path');
    return true;
  }
  if (!fs.existsSync(candidate)) {
    sendError(res, 404, 'Plugin asset not found');
    return true;
  }

  let realTarget;
  let stat;
  try {
    realTarget = fs.realpathSync(candidate);
    if (!realTarget.startsWith(realRoot + path.sep)) {
      sendError(res, 403, 'Forbidden plugin asset symlink target');
      return true;
    }
    stat = fs.statSync(realTarget);
    if (!stat.isFile()) {
      sendError(res, 404, 'Plugin asset not found');
      return true;
    }
  } catch {
    sendError(res, 404, 'Plugin asset not found');
    return true;
  }

  const ext = path.extname(realTarget).toLowerCase();
  const contentType = PLUGIN_ASSET_MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  };

  if (method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return true;
  }

  const content = fs.readFileSync(realTarget);
  res.writeHead(200, headers);
  res.end(content);
  return true;
}

const MAX_WEBHOOK_BYTES = 1024 * 1024;
const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sendRouteError(res, err) {
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  const message = err?.message || '插件请求处理失败';
  const code = err?.code || err?.extra?.code || undefined;
  const extra = {
    ...(err?.extra && typeof err.extra === 'object' ? err.extra : {}),
    ...(code ? { code } : {}),
    message,
  };
  return sendError(res, status, message, extra);
}

async function readRawAndJsonBody(req, maxBytes = MAX_WEBHOOK_BYTES) {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    const err = new Error('Request body too large');
    err.statusCode = 413;
    throw err;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request body too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const rawBody = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : '';
  if (!rawBody.trim()) {
    return { rawBody, body: {} };
  }
  try {
    const parsed = JSON.parse(rawBody, (key, value) => (DANGEROUS_JSON_KEYS.has(key) ? undefined : value));
    return { rawBody, body: parsed && typeof parsed === 'object' ? parsed : {} };
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
}

function recordAudit(db, actor, action, target, detail = '') {
  try {
    db?.addAudit?.({
      actor,
      module: 'plugins',
      action,
      target,
      detail: String(detail || '').slice(0, 400),
    });
  } catch {
    // ignore audit failures
  }
}

export async function handlePluginRoutes(ctx) {
  const { req, res, pathname, url, db, user, pluginHost, pluginHostReady } = ctx;
  const method = String(req.method || 'GET').toUpperCase();

  const isPluginPath = pathname === '/api/plugins' || pathname.startsWith('/api/plugins/');
  const isHomeLayoutPath = pathname === '/api/home-layout';
  const isPanelLayoutPath = pathname === '/api/panel-layout';
  const isPluginAssetPath = pathname.startsWith('/plugin-assets/');
  if (!isPluginPath && !isHomeLayoutPath && !isPanelLayoutPath && !isPluginAssetPath) {
    return false;
  }

  if (!pluginHost) {
    sendError(res, 503, 'PluginHost is not initialized');
    return true;
  }

  if (pluginHostReady && typeof pluginHostReady.then === 'function') {
    try {
      await pluginHostReady;
    } catch (err) {
      sendRouteError(res, err);
      return true;
    }
  }

  // Static plugin assets: GET/HEAD /plugin-assets/<pluginId>/*
  if (isPluginAssetPath) {
    const assetMatch = pathname.match(/^\/plugin-assets\/([^/]+)\/(.+)$/);
    if (!assetMatch) {
      sendError(res, 404, 'Plugin asset not found');
      return true;
    }
    try {
      const pluginId = safeDecodeURIComponent(assetMatch[1]);
      return servePluginStaticAsset(res, method, pluginHost, pluginId, assetMatch[2]);
    } catch (err) {
      sendRouteError(res, err);
      return true;
    }
  }

  // Webhook endpoint may be called externally using webhook secret authentication
  const webhookMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/webhook$/);
  if (webhookMatch && method === 'POST') {
    try {
      const pluginId = safeDecodeURIComponent(webhookMatch[1]);
      const { rawBody, body } = await readRawAndJsonBody(req);
      const event = await pluginHost.handleWebhookEvent(pluginId, body, req.headers || {}, {
        rawBody,
        authenticatedUser: user || null,
      });
      sendJson(res, 200, { ok: true, event });
      return true;
    } catch (err) {
      sendRouteError(res, err);
      return true;
    }
  }

  // Cross-process / external plugin event bridge: POST /api/plugins/:id/events
  const extEventMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/events$/);
  if (extEventMatch && method === 'POST') {
    try {
      const pluginId = safeDecodeURIComponent(extEventMatch[1]);
      const { rawBody, body } = await readRawAndJsonBody(req);
      const result = await pluginHost.dispatchExternalPluginEvent(pluginId, body, req.headers || {}, {
        rawBody,
        authenticatedUser: user || null,
      });
      sendJson(res, 200, result);
      return true;
    } catch (err) {
      sendRouteError(res, err);
      return true;
    }
  }

  if (!user) {
    sendError(res, 401, 'Authentication required');
    return true;
  }

  // Panel Layout read is available to any authenticated user
  if (isPanelLayoutPath && method === 'GET') {
    try {
      sendJson(res, 200, { ok: true, layout: pluginHost.getPanelLayout() });
      return true;
    } catch (err) {
      sendRouteError(res, err);
      return true;
    }
  }

  if (user.role && user.role !== 'admin') {
    sendError(res, 403, 'Admin privileges required');
    return true;
  }

  const actor = user.username || 'admin';

  try {
    // -------------------------------------------------------------------------
    // Panel Navigation Layout endpoints: /api/panel-layout (PUT / DELETE admin-only)
    // -------------------------------------------------------------------------
    if (isPanelLayoutPath) {
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const layout = pluginHost.updatePanelLayout(body.layout ?? body);
        recordAudit(db, actor, 'update_panel_layout', 'default', `groups=${layout.groups.length}`);
        sendJson(res, 200, { ok: true, layout, bootstrap: pluginHost.getBootstrapPayload() });
        return true;
      }
      if (method === 'DELETE') {
        const layout = pluginHost.resetPanelLayout();
        recordAudit(db, actor, 'reset_panel_layout', 'default');
        sendJson(res, 200, { ok: true, layout, bootstrap: pluginHost.getBootstrapPayload() });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // Home Layout endpoints: /api/home-layout
    // -------------------------------------------------------------------------
    if (isHomeLayoutPath) {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, layout: pluginHost.getHomeLayout() });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const layout = pluginHost.updateHomeLayout(body.layout ?? body);
        recordAudit(db, actor, 'update_home_layout', 'default');
        sendJson(res, 200, { ok: true, layout });
        return true;
      }
      if (method === 'DELETE') {
        const layout = pluginHost.resetHomeLayout();
        recordAudit(db, actor, 'reset_home_layout', 'default');
        sendJson(res, 200, { ok: true, layout });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // Bootstrap & Collection endpoints
    // -------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/plugins/bootstrap') {
      const bootstrap = pluginHost.getBootstrapPayload();
      sendJson(res, 200, { ok: true, ...bootstrap });
      return true;
    }

    if (method === 'GET' && pathname === '/api/plugins/health') {
      const health = await pluginHost.collectPluginHealth();
      sendJson(res, 200, { ok: true, ...health });
      return true;
    }

    if (method === 'GET' && pathname === '/api/plugins/capabilities') {
      sendJson(res, 200, {
        ok: true,
        capabilities: pluginHost.capabilityBus.listCapabilities(),
        standardEvents: STANDARD_PLUGIN_EVENTS,
        externalEmittableEvents: EXTERNAL_EMITTABLE_STANDARD_EVENTS,
        subscriptions:
          typeof pluginHost.capabilityBus.listEventSubscriptions === 'function'
            ? pluginHost.capabilityBus.listEventSubscriptions()
            : [],
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/plugins/rescan') {
      const result = await pluginHost.rescanExtensions();
      recordAudit(
        db,
        actor,
        'rescan_plugins',
        'extensions',
        `added=${result.added.join(',') || 'none'}, total=${result.total}`
      );
      sendJson(res, 200, {
        ok: true,
        ...result,
        plugins: pluginHost.listPlugins(),
        bootstrap: pluginHost.getBootstrapPayload(),
      });
      return true;
    }

    if (method === 'GET' && pathname === '/api/plugins') {
      const plugins = pluginHost.listPlugins();
      sendJson(res, 200, {
        ok: true,
        plugins,
        capabilities: pluginHost.capabilityBus.listCapabilities(),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // Custom Plugins CRUD: /api/plugins/custom, /api/plugins/custom/:id
    // -------------------------------------------------------------------------
    if (method === 'POST' && pathname === '/api/plugins/custom') {
      const body = await readJsonBody(req);
      const manifestPayload = body.manifest && typeof body.manifest === 'object' ? body.manifest : body;
      const plugin = await pluginHost.upsertCustomPlugin(manifestPayload, {
        secretValue: body.secretValue,
      });
      recordAudit(db, actor, 'create_custom_plugin', plugin.id, `protocol=${plugin.protocol}`);
      sendJson(res, 201, { ok: true, plugin });
      return true;
    }

    const customIdMatch = pathname.match(/^\/api\/plugins\/custom\/([^/]+)$/);
    if (customIdMatch) {
      const customId = safeDecodeURIComponent(customIdMatch[1]);
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const baseManifest = body.manifest && typeof body.manifest === 'object' ? body.manifest : body;
        const plugin = await pluginHost.upsertCustomPlugin(
          { ...baseManifest, id: customId },
          { secretValue: body.secretValue }
        );
        recordAudit(db, actor, 'update_custom_plugin', plugin.id, `protocol=${plugin.protocol}`);
        sendJson(res, 200, { ok: true, plugin });
        return true;
      }
      if (method === 'DELETE') {
        const result = await pluginHost.deleteCustomPlugin(customId);
        recordAudit(db, actor, 'delete_custom_plugin', customId);
        sendJson(res, 200, {
        ok: true,
        ...result,
        bootstrap: pluginHost.getBootstrapPayload(),
      });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // Plugin Proxy: /api/plugins/:id/proxy/*
    // -------------------------------------------------------------------------
    const proxyMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/proxy(?:\/(.*))?$/);
    if (proxyMatch) {
      const pluginId = safeDecodeURIComponent(proxyMatch[1]);
      const subPath = proxyMatch[2] ? safeDecodeURIComponent(proxyMatch[2]) : '';
      await pluginHost.executeProxyRequest(pluginId, subPath, req, res);
      return true;
    }

    // -------------------------------------------------------------------------
    // Widget Data: GET /api/plugins/:id/widget/:widgetId/data
    // -------------------------------------------------------------------------
    const widgetMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/widget\/([^/]+)\/data$/);
    if (widgetMatch && method === 'GET') {
      const pluginId = safeDecodeURIComponent(widgetMatch[1]);
      const widgetId = safeDecodeURIComponent(widgetMatch[2]);
      const query = url ? Object.fromEntries(url.searchParams.entries()) : {};
      const result = await pluginHost.executeDeclarativeWidgetData(pluginId, widgetId, { query });
      sendJson(res, 200, result);
      return true;
    }

    // -------------------------------------------------------------------------
    // MCP Sync & Test: /api/plugins/:id/mcp/{sync,test}
    // -------------------------------------------------------------------------
    const mcpSyncMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/mcp\/sync$/);
    if (mcpSyncMatch && method === 'POST') {
      const pluginId = safeDecodeURIComponent(mcpSyncMatch[1]);
      const body = await readJsonBody(req);
      const result = await pluginHost.mcpHub.syncExternalTools(pluginId, {
        force: body.force !== false,
      });
      recordAudit(db, actor, 'mcp_sync', pluginId, `tools=${result.tools?.length ?? 0}`);
      sendJson(res, 200, result);
      return true;
    }

    const mcpTestMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/mcp\/test$/);
    if (mcpTestMatch && method === 'POST') {
      const pluginId = safeDecodeURIComponent(mcpTestMatch[1]);
      const body = await readJsonBody(req);
      const toolName = String(body.toolName || body.tool || body.name || '').trim();
      if (!toolName) {
        sendError(res, 400, 'toolName is required');
        return true;
      }
      const result = await pluginHost.mcpHub.callTool(toolName, body.args || body.arguments || {}, {
        pluginId,
        roleId: body.roleId || '',
        allowedScopes: body.allowedScopes ?? null,
        actor,
      });
      sendJson(res, 200, result);
      return true;
    }

    // -------------------------------------------------------------------------
    // Per-Plugin Resource Sub-routes: readme, toggle, config, ui-override
    // -------------------------------------------------------------------------
    const readmeMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/readme$/);
    if (readmeMatch && method === 'GET') {
      const pluginId = safeDecodeURIComponent(readmeMatch[1]);
      const readme = pluginHost.getPluginReadme(pluginId);
      sendJson(res, 200, { ok: true, ...readme });
      return true;
    }

    const toggleMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/toggle$/);
    if (toggleMatch && method === 'POST') {
      const pluginId = safeDecodeURIComponent(toggleMatch[1]);
      const body = await readJsonBody(req);
      if (typeof body.enabled !== 'boolean') {
        sendError(res, 400, 'enabled (boolean) is required');
        return true;
      }
      const result = await pluginHost.setPluginEnabled(pluginId, body.enabled, {
        cascade: Boolean(body.cascade),
      });
      recordAudit(
        db,
        actor,
        body.enabled ? 'enable_plugin' : 'disable_plugin',
        pluginId,
        `cascade=${Boolean(body.cascade)}, affected=${result.affectedIds.join(',')}`
      );
      sendJson(res, 200, {
        ok: true,
        ...result,
        bootstrap: pluginHost.getBootstrapPayload(),
      });
      return true;
    }

    const configMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/config$/);
    if (configMatch && method === 'PUT') {
      const pluginId = safeDecodeURIComponent(configMatch[1]);
      const body = await readJsonBody(req);
      const plugin = await pluginHost.updatePluginConfig(pluginId, {
        config: body.config,
        mcpEnabled: body.mcpEnabled,
        mcpOverrides: body.mcpOverrides,
        agentOverrides: body.agentOverrides,
        secretValue: body.secretValue,
        clearSecret: Boolean(body.clearSecret),
      });
      recordAudit(db, actor, 'update_plugin_config', pluginId, `mcpEnabled=${plugin.mcpEnabled}`);
      sendJson(res, 200, { ok: true, plugin });
      return true;
    }

    const uiOverrideMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/ui-override$/);
    if (uiOverrideMatch) {
      const pluginId = safeDecodeURIComponent(uiOverrideMatch[1]);
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const uiOverride = pluginHost.updatePluginUiOverride(pluginId, body);
        recordAudit(db, actor, 'update_plugin_ui_override', pluginId);
        sendJson(res, 200, { ok: true, uiOverride });
        return true;
      }
      if (method === 'DELETE') {
        const result = pluginHost.resetPluginUiOverride(pluginId);
        recordAudit(db, actor, 'reset_plugin_ui_override', pluginId);
        sendJson(res, 200, {
        ok: true,
        ...result,
        bootstrap: pluginHost.getBootstrapPayload(),
      });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // Per-Plugin Isolated Storage: GET / DELETE /api/plugins/:id/storage
    // -------------------------------------------------------------------------
    const storageMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/storage$/);
    if (storageMatch) {
      const pluginId = safeDecodeURIComponent(storageMatch[1]);
      if (method === 'GET') {
        const storage = pluginHost.getPluginStorage(pluginId);
        sendJson(res, 200, { ok: true, storage });
        return true;
      }
      if (method === 'DELETE') {
        const plugin = pluginHost.getPlugin(pluginId);
        if (!plugin) {
          sendError(res, 404, `Plugin "${pluginId}" not found`, { code: 'PLUGIN_NOT_FOUND' });
          return true;
        }
        if (plugin.enabled) {
          sendError(
            res,
            409,
            `Cannot purge storage while plugin "${pluginId}" is enabled; disable it first`,
            { code: 'PLUGIN_ENABLED' }
          );
          return true;
        }
        const result = pluginHost.purgePluginStorage(pluginId);
        recordAudit(db, actor, 'purge_plugin_storage', pluginId, `purged=${Boolean(result.purged)}`);
        sendJson(res, 200, {
        ok: true,
        ...result,
        bootstrap: pluginHost.getBootstrapPayload(),
      });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // Single Plugin Detail: GET /api/plugins/:id
    // -------------------------------------------------------------------------
    const detailMatch = pathname.match(/^\/api\/plugins\/([^/]+)$/);
    if (detailMatch && method === 'GET') {
      const pluginId = safeDecodeURIComponent(detailMatch[1]);
      const plugin = pluginHost.getPlugin(pluginId);
      if (!plugin) {
        sendError(res, 404, `Plugin "${pluginId}" not found`, { code: 'PLUGIN_NOT_FOUND' });
        return true;
      }
      sendJson(res, 200, { ok: true, plugin });
      return true;
    }

    return false;
  } catch (err) {
    sendRouteError(res, err);
    return true;
  }
}
