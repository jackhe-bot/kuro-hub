import {handleNative,upgradeNative} from './native-proxy.mjs';
import { handleServiceGateway, upgradeServiceGateway } from './service-gateway.mjs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import { HubDatabase } from './db.mjs';
import { AuthManager } from './auth.mjs';
import { HeadscaleAdapter } from './adapters/headscale.mjs';
import { HeadscaleDnsAdapter } from './adapters/headscale-dns.mjs';
import { OpenLuckyAdapter } from './adapters/openlucky.mjs';
import { WafAdapter } from './adapters/waf.mjs';
import { PveAdapter } from './adapters/pve.mjs';
import { DshAdapter } from './adapters/dsh.mjs';
import { VncProxyManager } from './vnc-proxy.mjs';
import { HubScheduler } from './scheduler.mjs';
import {
  sendError,
  sendText,
  serveStaticFile,
  verifyCsrfOrigin,
} from './http-utils.mjs';

import { handleAuthRoutes } from './routes/auth.mjs';
import { handleOverviewRoutes } from './routes/overview.mjs';
import { handleVpsSubRoutes } from './routes/vps-sub.mjs';
import { handleMeshRoutes } from './routes/mesh.mjs';
import { handleOpenLuckyRoutes } from './routes/openlucky.mjs';
import { handleLogsRoutes } from './routes/logs.mjs';
import { handlePveRoutes } from './routes/pve.mjs';
import { handlePortalRoutes } from './routes/portal.mjs';
import { handleIconHubEmbed, handleIconHubPublic, handleIconHubRoutes } from './routes/iconhub.mjs';
import { handleGatewayRoutes } from './routes/gateway.mjs';
import { createPersonalLockManager, handlePersonalRoutes } from './routes/personal.mjs';
import { cleanupAgentChatTimers, handleAgentChatRoutes } from './routes/agent-chat.mjs';
import { handleMcpAdminRoutes, handleMcpProtocolRoutes } from './routes/mcp.mjs';
import { handleProactiveRoutes } from './routes/proactive.mjs';
import { clearProactiveTimers, startProactiveEngine } from './lib/proactive-assistant.mjs';
import { handleBackupRoutes } from './routes/backup.mjs';
import { handleClientActionRoutes } from './routes/client-actions.mjs';
import { startBackupScheduler } from './lib/backup-manager.mjs';
import { emitAgentChatEvent } from './lib/agent-chat-events.mjs';

const PUBLIC_API_PREFIXES = [
  '/healthz',
  '/api/health',
  '/api/auth/',
  '/auth/oidc/',
  '/api/share/',
  '/sub/',
  '/api/webhook/usage',
];

function isPublicPath(pathname) {
  const lower = pathname.toLowerCase();
  for (const prefix of PUBLIC_API_PREFIXES) {
    if (lower === prefix || lower.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function hasForbiddenRawPath(rawUrlPath) {
  const raw = String(rawUrlPath || '');
  if (!raw) return false;
  if (
    raw.includes('\0') ||
    raw.includes('\\') ||
    /%00/i.test(raw) ||
    /%5c/i.test(raw) ||
    /(?:^|\/|%2f)\.\.(?:$|\/|%2f)/i.test(raw) ||
    /%2e%2e/i.test(raw)
  ) {
    return true;
  }
  return false;
}

export function createApp(configOverrides = {}) {
  const config = loadConfig(configOverrides);
  const db = new HubDatabase(config);
  const auth = new AuthManager(config, db);
  const headscale = new HeadscaleAdapter(config);
  const headscaleDns = new HeadscaleDnsAdapter(config);
  const openlucky = new OpenLuckyAdapter(config);
  const waf = new WafAdapter(config);
  const pve = new PveAdapter(config, db);
  const dsh = new DshAdapter(config, db);
  const vncProxy = new VncProxyManager(config);
  const scheduler = new HubScheduler(config, db, { openlucky, waf, pve, dsh });
  const proactiveEngine = startProactiveEngine(db, {
    onProactiveMessage: (msg) => {
      try {
        emitAgentChatEvent('message_created', { roomId: msg.roomId, messageId: msg.id });
        emitAgentChatEvent('rooms_changed', {
          roomId: msg.roomId,
          action: 'updated',
          at: msg.createdAt || new Date().toISOString(),
        });
      } catch {
        // ignore SSE emit errors
      }
    },
  });
  const backupScheduler = startBackupScheduler(db);
  const personalLock = createPersonalLockManager(db);
  const startedAt = Date.now();

  const server = http.createServer(async (req, res) => {
    try {
      // Host-based transparent auth gateway must run before Hub's own path/CSRF guards
      if (await handleServiceGateway(req, res, { config, db, auth })) {
        return;
      }

      const rawUrl = String(req.url || '/');
      const qIdx = rawUrl.indexOf('?');
      const rawPathPart = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);

      // Early block for null bytes, backslashes, and encoded directory traversal
      if (hasForbiddenRawPath(rawPathPart)) {
        return sendError(res, 403, 'Forbidden path');
      }

      // Collapse repeated slashes BEFORE URL parsing so `//api/overview` cannot be parsed as protocol-relative host `api`
      const collapsedPath = rawPathPart.replace(/\/{2,}/g, '/');
      const normalizedRawUrl =
        (collapsedPath.startsWith('/') ? collapsedPath : `/${collapsedPath}`) +
        (qIdx === -1 ? '' : rawUrl.slice(qIdx));

      let url;
      try {
        url = new URL(normalizedRawUrl, 'http://localhost');
      } catch {
        return sendError(res, 400, 'Malformed request URL');
      }
      if (url.origin !== 'http://localhost') {
        return sendError(res, 400, 'Invalid request target');
      }

      const pathname = url.pathname.replace(/\/{2,}/g, '/');
      const lowerPath = pathname.toLowerCase();

      // CSRF Origin/Referer protection for mutating browser requests (exempt machine webhook & token-authed MCP)
      if (lowerPath !== '/api/webhook/usage' && !(lowerPath === '/api/mcp' && !req.headers.cookie)) {
        const csrfCheck = verifyCsrfOrigin(req, config, db.getSettings());
        if (!csrfCheck.ok) {
          return sendError(res, 403, csrfCheck.reason || 'Cross-origin request forbidden');
        }
      }

      const user = auth.authenticateRequest(req);
      if(handleNative(req,res,{config,user,url}))return;

      const ctx = {
        req,
        res,
        url,
        pathname,
        config,
        db,
        auth,
        headscale,
        headscaleDns,
        openlucky,
        waf,
        pve,
        dsh,
        vncProxy,
        scheduler,
        personalLock,
        user,
        startedAt,
      };

      // 1. Auth routes (/api/auth/* & /auth/oidc/*)
      if (pathname.startsWith('/api/auth/') || pathname.startsWith('/auth/oidc/')) {
        const handled = await handleAuthRoutes(ctx);
        if (handled !== false) return;
      }

      // 2. Public / health / sub / share / webhook / iconhub public routes
      if (pathname.startsWith('/i/') || pathname.startsWith('/icons/')) {
        const handled = await handleIconHubPublic(ctx);
        if (handled !== false) return;
      }

      if (pathname === '/iconhub-embed' || pathname.startsWith('/iconhub-embed/')) {
        const handled = await handleIconHubEmbed(ctx);
        if (handled !== false) return;
      }

      if (pathname === '/healthz' || pathname === '/api/health') {
        const handled = await handleOverviewRoutes(ctx);
        if (handled !== false) return;
        return sendError(res, 405, 'Method not allowed');
      }

      if (
        pathname.startsWith('/sub/') ||
        pathname.startsWith('/api/share/') ||
        pathname === '/api/webhook/usage' || pathname === '/api/webhook/usage-snapshot'
      ) {
        const handled = await handleVpsSubRoutes(ctx);
        if (handled !== false) return;
      }

      if (pathname === '/api/mcp' || pathname === '/api/mcp/bridge.mjs') {
        const handled = await handleMcpProtocolRoutes(ctx);
        if (handled !== false) return;
      }

      // 3. Protected API gate (case-insensitive /api/ guard prevents /API/* bypasses)
      if (lowerPath === '/api' || lowerPath.startsWith('/api/')) {
        if (!user && !isPublicPath(pathname)) {
          return sendError(res, 401, 'Authentication required', {
            setupRequired: auth.isSetupRequired(),
          });
        }

        if (
          pathname === '/api/overview' ||
          pathname === '/api/settings' ||
          pathname === '/api/audit-logs' ||
          pathname === '/api/export-config'
        ) {
          const handled = await handleOverviewRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/vps/') || pathname.startsWith('/api/subscriptions') || /^\/api\/rule-(?:groups|templates)(?:\/|$)/.test(pathname)) {
          const handled = await handleVpsSubRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/mesh/')) {
          const handled = await handleMeshRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/openlucky/')) {
          const handled = await handleOpenLuckyRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/logs/')) {
          const handled = await handleLogsRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/pve/')) {
          const handled = await handlePveRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/portal' || pathname.startsWith('/api/portal/')) {
          const handled = await handlePortalRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/iconhub/')) {
          const handled = await handleIconHubRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/gateway/routes' || pathname.startsWith('/api/gateway/routes/')) {
          const handled = await handleGatewayRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/personal' || pathname.startsWith('/api/personal/')) {
          const handled = await handlePersonalRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/agent-chat' || pathname.startsWith('/api/agent-chat/')) {
          const handled = await handleAgentChatRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/mcp-admin' || pathname.startsWith('/api/mcp-admin/')) {
          const handled = await handleMcpAdminRoutes(ctx);
          if (handled !== false) return;
        }

        if (
          pathname === '/api/assistant' ||
          pathname.startsWith('/api/assistant/') ||
          pathname === '/api/proactive' ||
          pathname.startsWith('/api/proactive/') ||
          pathname === '/api/inbox' ||
          pathname.startsWith('/api/inbox/')
        ) {
          const handled = await handleProactiveRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/backup' || pathname.startsWith('/api/backup/')) {
          const handled = await handleBackupRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/client-actions' || pathname.startsWith('/api/client-actions/')) {
          const handled = await handleClientActionRoutes(ctx);
          if (handled !== false) return;
        }

        return sendError(res, 404, `API endpoint not found: ${req.method} ${pathname}`);
      }

      // 4. Static UI pages & assets (GET/HEAD only)
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname === '/' || pathname === '/index.html') {
          if (serveStaticFile(res, config.publicDir, 'index.html')) return;
          return sendText(
            res,
            200,
            '<!doctype html><html><head><meta charset="utf-8"><title>Kuro Hub</title></head><body><h1>Kuro Hub API is running</h1></body></html>',
            'text/html; charset=utf-8'
          );
        }

        if (/^\/share\/[^/]+$/.test(pathname)) {
          if (serveStaticFile(res, config.publicDir, 'share.html')) return;
          return sendText(
            res,
            200,
            '<!doctype html><html><head><meta charset="utf-8"><title>Kuro Hub Share</title></head><body><h1>Subscription Share</h1></body></html>',
            'text/html; charset=utf-8'
          );
        }

        // Decode safely and block path traversal / dotfiles
        let decodedPath;
        try {
          decodedPath = decodeURIComponent(pathname);
        } catch {
          return sendError(res, 400, 'Malformed request path');
        }
        if (
          decodedPath.includes('\0') ||
          decodedPath.includes('..') ||
          decodedPath.includes('\\')
        ) {
          return sendError(res, 403, 'Forbidden path');
        }
        if (serveStaticFile(res, config.publicDir, decodedPath)) return;
      }

      return sendError(res, 404, 'Not found');
    } catch (err) {
      const status = Number(err?.statusCode || 500);
      if (status >= 500 && !err?.statusCode) {
        console.error(`[Kuro Hub] Unhandled 500 on ${req.method} ${req.url}:`, err?.message || err);
      }
      const message =
        status >= 500 && !err?.statusCode
          ? 'Internal server error'
          : err?.errorCode || err?.message || 'Internal server error';
      const extra = {
        ...(err?.extra || {}),
        ...(err?.errorCode && err?.message ? { message: err.message } : {}),
      };
      if (!res.headersSent) {
        sendError(res, status, message, extra);
      } else {
        res.end();
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    if (upgradeServiceGateway(req, socket, head, { config, auth, db })) return;
    if(upgradeNative(req,socket,head,{config,auth,db}))return;
    vncProxy.handleUpgrade(req, socket, head, { auth, pve, config, db });
  });

  return {
    server,
    config,
    db,
    auth,
    headscale,
    headscaleDns,
    openlucky,
    waf,
    pve,
    dsh,
    vncProxy,
    scheduler,
    backupScheduler,
    personalLock,
    start() {
      scheduler.start();
      return new Promise((resolve) => {
        server.listen(config.port, config.host, () => {
          const addr = server.address();
          resolve({
            host: typeof addr === 'object' && addr ? addr.address : config.host,
            port: typeof addr === 'object' && addr ? addr.port : config.port,
          });
        });
      });
    },
    stop() {
      scheduler.stop();
      backupScheduler.stop();
      proactiveEngine.stop();
      clearProactiveTimers();
      vncProxy.stop();
      cleanupAgentChatTimers();
      return new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      });
    },
  };
}

const __filename = fileURLToPath(import.meta.url);
const isDirectMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectMain) {
  const app = createApp();
  app.start().then(({ host, port }) => {
    console.log(
      `[Kuro Hub] v${app.config.version} listening on http://${host}:${port} (mode=${app.config.demoMode ? 'demo' : 'live'}, setupRequired=${app.auth.isSetupRequired()})`
    );
  });

  const shutdown = async (signal) => {
    console.log(`[Kuro Hub] Received ${signal}, shutting down gracefully...`);
    await app.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
