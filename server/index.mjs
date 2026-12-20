import {handleNative,upgradeNative} from './native-proxy.mjs';
import { handleServiceGateway, upgradeServiceGateway } from './service-gateway.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import { HubDatabase, generateId } from './db.mjs';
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
  HTML_CSP,
  SECURITY_HEADERS,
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
import { handlePortalRoutes, listPortalIconRefs, rewritePortalIconRefs } from './routes/portal.mjs';
import { handleIconHubEmbed, handleIconHubPublic, handleIconHubRoutes } from './routes/iconhub.mjs';
import { handleGatewayRoutes } from './routes/gateway.mjs';
import { createPersonalLockManager, handlePersonalRoutes } from './routes/personal.mjs';
import {
  cleanupAgentChatTimers,
  ensureAgentChatSchema,
  handleAgentChatRoutes,
  scheduleLiveDshSyncPump,
} from './routes/agent-chat.mjs';
import { handleMcpAdminRoutes, handleMcpProtocolRoutes } from './routes/mcp.mjs';
import { handleProactiveRoutes } from './routes/proactive.mjs';
import {
  ASSISTANT_ROOM_ID,
  buildProactivePromptContext,
  clearProactiveTimers,
  startProactiveEngine,
} from './lib/proactive-assistant.mjs';
import { handleBackupRoutes } from './routes/backup.mjs';
import { handleClientActionRoutes } from './routes/client-actions.mjs';
import { handleVaultRoutes } from './routes/vault.mjs';
import { createVaultManager } from './lib/vault.mjs';
import { createModelGatewayManager } from './lib/model-gateway/registry.mjs';
import {
  createOpenAiCompatGatewayHandler,
  createStandaloneOpenAiCompatServer,
} from './lib/model-gateway/openai-compat-server.mjs';
import { handleModelGatewayRoutes } from './routes/model-gateway.mjs';
import { createPluginHost } from '../core/server/plugin-host.mjs';
import { handlePluginRoutes } from '../core/server/plugin-routes.mjs';
import {
  ASSET_MANIFEST_SCRIPT_PATH,
  buildHtmlCspWithImportMap,
  createAssetVersionCache,
  renderAssetManifestScript,
  rewriteHtmlAssetVersions,
} from '../core/server/asset-manifest.mjs';
import { handleCliUpdaterRoutes } from './routes/cli-updater.mjs';
import { createCliUpdaterController } from './lib/cli-updater.mjs';
import { startBackupScheduler } from './lib/backup-manager.mjs';
import { emitAgentChatEvent } from './lib/agent-chat-events.mjs';

const PUBLIC_API_PREFIXES = [
  '/livez',
  '/healthz',
  '/api/health',
  '/api/auth/',
  '/auth/oidc/',
  '/api/share/',
  '/sub/',
  '/api/webhook/usage',
];

const PLUGIN_EXTERNAL_CALLBACK_PATH_RE = /^\/api\/plugins\/[^/]+\/(?:webhook|events)$/i;

function isPublicPath(pathname, method = '') {
  const lower = pathname.toLowerCase();
  for (const prefix of PUBLIC_API_PREFIXES) {
    if (lower === prefix || lower.startsWith(prefix)) {
      return true;
    }
  }
  if (PLUGIN_EXTERNAL_CALLBACK_PATH_RE.test(lower) && (!method || String(method).toUpperCase() === 'POST')) {
    return true;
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
  const vault = createVaultManager({ config, db });
  vault.syncRedactor();
  const modelGateway = createModelGatewayManager({ config, db, vault });
  const compatGatewayHandler = createOpenAiCompatGatewayHandler({
    modelGateway,
    getApiKeys: () => modelGateway.getCompatApiKeys(),
    allowUnauthenticated: Boolean(config.modelGatewayCompat?.allowUnauthenticated),
  });
  const compatGatewayServer =
    Number(config.modelGatewayCompat?.port || 0) > 0
      ? createStandaloneOpenAiCompatServer({
          modelGateway,
          host: config.modelGatewayCompat.host || '0.0.0.0',
          port: Number(config.modelGatewayCompat.port),
          tlsCertPath: config.modelGatewayCompat.tlsCertPath || '',
          tlsKeyPath: config.modelGatewayCompat.tlsKeyPath || '',
          getApiKeys: () => modelGateway.getCompatApiKeys(),
          allowUnauthenticated: Boolean(config.modelGatewayCompat.allowUnauthenticated),
        })
      : null;
  const pluginHostConfig = {
    ...config,
    ...(configOverrides?.pluginsDir || configOverrides?.PLUGINS_DIR || process.env.PLUGINS_DIR
      ? { pluginsDir: configOverrides?.pluginsDir || configOverrides?.PLUGINS_DIR || process.env.PLUGINS_DIR }
      : {}),
    ...(configOverrides?.extensionsDir ||
    configOverrides?.EXTENSIONS_DIR ||
    configOverrides?.KURO_EXTENSIONS_DIR ||
    process.env.KURO_EXTENSIONS_DIR ||
    process.env.EXTENSIONS_DIR ||
    config.extensionsDir
      ? {
          extensionsDir:
            configOverrides?.extensionsDir ||
            configOverrides?.EXTENSIONS_DIR ||
            configOverrides?.KURO_EXTENSIONS_DIR ||
            process.env.KURO_EXTENSIONS_DIR ||
            process.env.EXTENSIONS_DIR ||
            config.extensionsDir,
        }
      : {}),
    ...(configOverrides?.pluginDbStorageMode || configOverrides?.PLUGIN_DB_STORAGE_MODE || process.env.PLUGIN_DB_STORAGE_MODE
      ? {
          pluginDbStorageMode:
            configOverrides?.pluginDbStorageMode ||
            configOverrides?.PLUGIN_DB_STORAGE_MODE ||
            process.env.PLUGIN_DB_STORAGE_MODE,
        }
      : {}),
    ...(configOverrides?.enabledPlugins || configOverrides?.KURO_ENABLED_PLUGINS
      ? { enabledPlugins: configOverrides?.enabledPlugins || configOverrides?.KURO_ENABLED_PLUGINS }
      : {}),
  };
  const auth = new AuthManager(config, db);
  const headscale = new HeadscaleAdapter(config);
  const headscaleDns = new HeadscaleDnsAdapter(config);
  const openlucky = new OpenLuckyAdapter(config);
  const waf = new WafAdapter(config);
  const pve = new PveAdapter(config, db);

  const pluginHost = createPluginHost({
    config: pluginHostConfig,
    db,
    vault,
    rootDir: config.rootDir,
    hostServices: {
      vault,
      modelGateway,
      openlucky,
      listPortalIconRefs,
      rewritePortalIconRefs,
    },
  });
  const pluginHostReady = pluginHost
    .loadAllPlugins()
    .catch((err) => {
      console.error('[Kuro Hub] PluginHost boot failed:', err?.message || err);
      return { loaded: [], errors: [{ error: err?.message || String(err) }] };
    });

  // Live propagation of plugin config/secret updates into runtime config & adapters
  const toTrimmedUrl = (val) => String(val ?? '').trim().replace(/\/+$/, '');
  const toBoolLoose = (val) => {
    if (typeof val === 'boolean') return val;
    const norm = String(val ?? '').trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(norm)) return true;
    if (['0', 'false', 'no', 'off'].includes(norm)) return false;
    return undefined;
  };

  pluginHost.capabilityBus?.on?.('plugin:config:updated', (payload = {}) => {
    const pluginId = String(payload.pluginId || '').trim().toLowerCase();
    const cfg = payload.config && typeof payload.config === 'object' ? payload.config : {};
    const clearSecret = Boolean(payload.clearSecret);
    const getSecret = () => {
      try {
        return typeof payload.resolveSecret === 'function' ? String(payload.resolveSecret() || '').trim() : '';
      } catch {
        return '';
      }
    };

    try {
      if (pluginId === 'logs') {
        if (cfg.logRetentionDays !== undefined && cfg.logRetentionDays !== null && cfg.logRetentionDays !== '') {
          const n = Number(cfg.logRetentionDays);
          if (Number.isFinite(n)) {
            const clamped = Math.min(30, Math.max(1, Math.round(n)));
            db.updateSettings({ logRetentionDays: clamped });
          }
        }
        return;
      }

      if (pluginId === 'pve') {
        config.pve = config.pve || {};
        const nextUrl = toTrimmedUrl(cfg.pveUrl ?? cfg.url);
        if (nextUrl) config.pve.url = nextUrl;
        const nextPublicUrl = toTrimmedUrl(cfg.pvePublicUrl ?? cfg.publicUrl);
        if (nextPublicUrl) config.pve.publicUrl = nextPublicUrl;
        const nextTokenId = String(cfg.tokenId ?? '').trim();
        if (nextTokenId) config.pve.tokenId = nextTokenId;
        const nextTls = toBoolLoose(cfg.pveTlsInsecure ?? cfg.allowInsecureTls);
        if (nextTls !== undefined) {
          config.pve.tlsInsecure = nextTls;
          config.pve.allowInsecureTls = nextTls;
        }
        if (cfg.protectedVmids !== undefined) {
          const rawList = Array.isArray(cfg.protectedVmids)
            ? cfg.protectedVmids
            : String(cfg.protectedVmids || '').split(',');
          const parsedVmids = [];
          const seen = new Set();
          for (const item of rawList) {
            const s = String(item ?? '').trim();
            if (!/^\d+$/.test(s)) continue;
            const n = Number.parseInt(s, 10);
            if (Number.isInteger(n) && n >= 100 && n <= 999999999 && !seen.has(n)) {
              seen.add(n);
              parsedVmids.push(n);
            }
          }
          config.pve.protectedVmids = parsedVmids;
        }
        const secret = getSecret();
        if (secret) {
          config.pve.tokenSecret = secret;
          config.pve.apiToken =
            nextTokenId && !secret.includes('=') ? `${nextTokenId}=${secret}` : secret;
        } else if (clearSecret) {
          config.pve.tokenSecret = '';
          config.pve.apiToken = '';
        }
        return;
      }

      if (pluginId === 'mesh') {
        config.headscale = config.headscale || {};
        const nextUrl = toTrimmedUrl(cfg.headscaleUrl ?? cfg.url);
        if (nextUrl) {
          config.headscale.url = nextUrl;
          headscale.url = nextUrl;
        }
        const nextControlUrl = toTrimmedUrl(cfg.headscaleControlUrl ?? cfg.controlUrl);
        if (nextControlUrl) {
          config.headscale.controlUrl = nextControlUrl;
          headscale.controlUrl = nextControlUrl;
        } else if (nextUrl && !headscale.controlUrl) {
          headscale.controlUrl = nextUrl;
        }
        const nextPublicUrl = toTrimmedUrl(cfg.headplanePublicUrl ?? cfg.publicUrl);
        if (nextPublicUrl) {
          config.headscale.headplanePublicUrl = nextPublicUrl;
          config.headscale.publicUrl = nextPublicUrl;
          headscale.headplanePublicUrl = nextPublicUrl;
        }
        const secret = getSecret();
        if (secret) {
          config.headscale.apiKey = secret;
          headscale.apiKey = secret;
        } else if (clearSecret) {
          config.headscale.apiKey = '';
          headscale.apiKey = '';
        }
        headscale.isUnconfigured = !headscale.isDemo && !headscale.url;
        return;
      }

      if (pluginId === 'openlucky') {
        config.openlucky = config.openlucky || {};
        const nextUrl = toTrimmedUrl(cfg.openluckyUrl ?? cfg.url);
        if (nextUrl) {
          config.openlucky.url = nextUrl;
          openlucky.url = nextUrl;
        }
        const nextPublicUrl = toTrimmedUrl(cfg.openluckyPublicUrl ?? cfg.publicUrl);
        if (nextPublicUrl) {
          config.openlucky.publicUrl = nextPublicUrl;
          openlucky.publicUrl = nextPublicUrl;
        }
        const nextUser = String(cfg.openluckyUsername ?? cfg.username ?? '').trim();
        if (nextUser) {
          config.openlucky.username = nextUser;
          openlucky.username = nextUser;
        }
        const nextLanHeader = String(cfg.lanAuthHeader ?? '').trim();
        if (nextLanHeader) {
          config.openlucky.lanAuthHeader = nextLanHeader;
          openlucky.lanAuthHeader = nextLanHeader;
        }
        const secret = getSecret();
        if (secret) {
          config.openlucky.password = secret;
          config.openlucky.token = secret;
          openlucky.password = secret;
          openlucky._sessionCookie = '';
        } else if (clearSecret) {
          config.openlucky.password = '';
          config.openlucky.token = '';
          openlucky.password = '';
          openlucky._sessionCookie = '';
        }
        openlucky.isUnconfigured = !openlucky.isDemo && !openlucky.url;
        return;
      }

      if (pluginId === 'waf') {
        config.waf = config.waf || {};
        const nextHealthUrl = String(cfg.wafHealthUrl ?? cfg.healthUrl ?? '').trim();
        if (nextHealthUrl) {
          config.waf.healthUrl = nextHealthUrl;
          waf.healthUrl = nextHealthUrl;
        }
        const nextPublicUrl = toTrimmedUrl(cfg.wafPublicUrl ?? cfg.publicUrl);
        if (nextPublicUrl) {
          config.waf.publicUrl = nextPublicUrl;
          waf.publicUrl = nextPublicUrl;
        }
        const nextRoutesFile = String(cfg.wafRoutesFile ?? cfg.routesFile ?? '').trim();
        if (nextRoutesFile) {
          config.waf.routesFile = nextRoutesFile;
          waf.routesFile = nextRoutesFile;
        }
        const nextSyncUrl = String(cfg.wafSyncUrl ?? cfg.syncUrl ?? '').trim();
        if (nextSyncUrl) {
          config.waf.syncUrl = nextSyncUrl;
          waf.syncUrl = nextSyncUrl;
        }
        const secret = getSecret();
        if (secret) {
          config.waf.syncToken = secret;
          waf.syncToken = secret;
        } else if (clearSecret) {
          config.waf.syncToken = '';
          waf.syncToken = '';
        }
        waf.isLiveConfigured = Boolean(waf.healthUrl || waf.routesFile || waf.syncUrl);
        waf.isDemo = !waf.isLiveConfigured && Boolean(config.demoMode);
        return;
      }

      if (pluginId === 'personal-ledger') {
        if (cfg.pinAutoLockMinutes !== undefined && cfg.pinAutoLockMinutes !== null && cfg.pinAutoLockMinutes !== '') {
          personalLock?.setAutoLockMinutes?.(cfg.pinAutoLockMinutes);
        }
        return;
      }

      if (pluginId === 'vps-sub') {
        if (cfg.probeIntervalMin !== undefined && cfg.probeIntervalMin !== null && cfg.probeIntervalMin !== '') {
          const n = Number(cfg.probeIntervalMin);
          if (Number.isFinite(n)) {
            db.updateSettings({ probeIntervalMin: Math.min(1440, Math.max(0, Math.round(n))) });
          }
        }
        const secret = getSecret();
        if (secret) {
          config.webhookSecret = secret;
        } else if (clearSecret) {
          config.webhookSecret = '';
        }
        return;
      }

      if (pluginId === 'iconhub') {
        const nextEngineUrl = toTrimmedUrl(cfg.engineUrl ?? cfg.iconhubEngineUrl);
        if (nextEngineUrl) config.iconhubEngineUrl = nextEngineUrl;
        const secret = getSecret();
        if (secret) {
          config.iconhubEngineToken = secret;
        } else if (clearSecret) {
          config.iconhubEngineToken = '';
        }
      }
    } catch (err) {
      console.error(`[Kuro Hub] Failed to propagate plugin config for "${pluginId}":`, err?.message || err);
    }
  });
  const dsh = new DshAdapter(config, db, { vault, modelGateway });
  const vncProxy = new VncProxyManager(config);
  const scheduler = new HubScheduler(config, db, { openlucky, waf, pve, dsh, modelGateway, pluginHost });
  const autonomousExecutor = async ({ db: execDb, concern, event, directivePrompt, nowDate = new Date() }) => {
    if (!dsh?.isLiveReady?.()) {
      throw new Error('DSH 执行引擎未就绪，无法自动派发处理');
    }
    const targetDb = execDb || db;
    ensureAgentChatSchema(targetDb);

    const ts = (nowDate instanceof Date ? nowDate : new Date()).toISOString();
    const concernTitle = String(concern?.title || '自主规则').trim();
    const fullAutonomy = Boolean(concern?.fullAutonomy);
    const roomTitle = `自动处理 · ${concernTitle.slice(0, 24)}`;
    const combinedText = `${concernTitle} ${concern?.criteria || ''} ${event?.source || ''} ${event?.summary || ''}`;
    const targetRole = /\b(?:ci|cd|github|gitlab|actions|pipeline|workflow|repo|commit|branch|pr|mr|test|tests|lint|build|deploy|code|fix)\b|代码|仓库|构建|单测|流水线|修复分支|修复推送|自动排查与修复/i.test(
      combinedText
    )
      ? 'developer'
      : /\b(?:infra|502|503|504|403|waf|pve|vps|nginx|caddy|docker|container|mesh|headscale|openlucky|nas|disk|smart)\b|基础设施|反代|容器|宿主机|节点|网关|防火墙|磁盘/i.test(
            combinedText
          )
        ? 'operator'
        : 'chief';

    let autoProactiveBrainText = '';
    try {
      autoProactiveBrainText = buildProactivePromptContext(targetDb, {
        roleId: targetRole,
        query: String(directivePrompt || combinedText || ''),
        includeConcerns: targetRole === 'chief',
        maxChars: 1200,
      });
    } catch {
      autoProactiveBrainText = '';
    }
    const enrichedDirectivePrompt = autoProactiveBrainText
      ? `${autoProactiveBrainText}\n\n${directivePrompt}`
      : directivePrompt;

    const taskRes = await dsh.createTask({
      role: targetRole,
      prompt: enrichedDirectivePrompt,
      ttl: 7200,
    });
    const dshTaskId = String(
      taskRes?.id || taskRes?.task_id || taskRes?.task?.id || taskRes?.data?.id || taskRes?.data?.task_id || ''
    ).trim();

    const roomId = `room-chief-s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const roleNameMap = {
      developer: '研发专家',
      operator: '运维专家',
      chief: '小黑',
    };
    const memberRoles = targetRole === 'chief' ? ['chief'] : ['chief', targetRole];

    targetDb.db
      .prepare(
        `INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, dsh_conversation_id,
          pinned, kind, origin, parent_room_id, spawned_by_msg_id, session_group_id,
          archived, last_read_at, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          1, 0, 12000, 180,
          30, ?, ?, ?,
          0, 'assistant', 'inbox_task', ?, '', ?,
          0, '', ?, ?
        )`
      )
      .run(
        roomId,
        roomTitle,
        `由自主规则「${concernTitle}」${fullAutonomy ? '（最高自主权限）' : ''}自动派发的处理追踪会话`,
        targetRole,
        JSON.stringify(memberRoles),
        targetRole,
        ts,
        `conv-${roomId}`,
        ASSISTANT_ROOM_ID,
        ASSISTANT_ROOM_ID,
        ts,
        ts
      );

    const userMsgId = generateId('msg');
    const agentMsgId = generateId('msg');
    const agentTs = new Date(Date.parse(ts) + 1).toISOString();

    targetDb.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (
          ?, ?, 'user', 'kuro-auto', '自主调度', '', 1,
          ?, 'completed', '', 'null', 'auto_execute', ?,
          '', 0, '', '[]', 'null', 'null',
          'null', ?, ?, ?
        )`
      )
      .run(
        userMsgId,
        roomId,
        directivePrompt,
        `命中自主规则「${concernTitle}」`,
        JSON.stringify({
          autoExecuted: true,
          fullAutonomy,
          riskLevel: fullAutonomy ? 'full_autonomy_granted' : 'safe_reversible',
          concernId: concern?.id || '',
          eventId: event?.id || '',
          targetRole,
        }),
        ts,
        ts
      );

    targetDb.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (
          ?, ?, 'agent', ?, ?, ?, 1,
          ?, 'queued', ?, 'null', 'auto_execute', ?,
          ?, 0, '', '[]', 'null', 'null',
          'null', ?, ?, ?
        )`
      )
      .run(
        agentMsgId,
        roomId,
        targetRole,
        roleNameMap[targetRole] || targetRole,
        targetRole,
        `已按自主规则「${concernTitle}」${fullAutonomy ? '（最高自主权限）' : ''}派发给 ${targetRole} 执行处理中…`,
        userMsgId,
        `自主规则自动派发（${targetRole}${fullAutonomy ? ' · 最高自主权限' : ''}）`,
        dshTaskId,
        JSON.stringify({
          autoExecuted: true,
          fullAutonomy,
          riskLevel: fullAutonomy ? 'full_autonomy_granted' : 'safe_reversible',
          concernId: concern?.id || '',
          eventId: event?.id || '',
          dshTaskId,
          targetRole,
        }),
        agentTs,
        agentTs
      );

    try {
      emitAgentChatEvent('rooms_changed', {
        roomId,
        action: 'auto_execute_room_created',
        at: agentTs,
      });
      emitAgentChatEvent('message_created', {
        roomId,
        messageId: agentMsgId,
        at: agentTs,
      });
    } catch {
      // ignore SSE emit errors
    }

    if (dshTaskId) {
      scheduleLiveDshSyncPump(targetDb, dsh, { immediate: true });
    }

    return {
      actionTaken: 'dispatched_dsh_task',
      summary: fullAutonomy
        ? `已按最高自主权限自动派发 ${targetRole} 执行处理`
        : `已自动派发 ${targetRole} 执行处理`,
      targetRole,
      fullAutonomy,
      roomId,
      messageId: agentMsgId,
      dshTaskId,
    };
  };

  const proactiveEngine = startProactiveEngine(db, {
    modelGateway,
    vault,
    pluginHost,
    autonomousExecutor,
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
  const backupScheduler = startBackupScheduler(db, {
    isEnabled: () => pluginHost.isPluginEnabled('backup'),
  });
  const cliUpdater = createCliUpdaterController({ db, config });
  const personalLock = createPersonalLockManager(db);
  const assetVersionCache = createAssetVersionCache(config.publicDir);
  const startedAt = Date.now();

  const server = http.createServer(async (req, res) => {
    try {
      // Host-based transparent auth gateway must run before Hub's own path/CSRF guards
      if (pluginHost.isPluginEnabled('gateway') && (await handleServiceGateway(req, res, { config, db, auth }))) {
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

      // CSRF Origin/Referer protection for mutating browser requests (exempt machine webhooks/events, OpenAI /v1/* & token-authed MCP)
      const isPluginWebhookPath = PLUGIN_EXTERNAL_CALLBACK_PATH_RE.test(lowerPath);
      const isOpenAiCompatPath =
        lowerPath === '/v1/models' ||
        lowerPath === '/v1/chat/completions' ||
        lowerPath === '/v1/responses';
      if (
        lowerPath !== '/api/webhook/usage' &&
        !(isPluginWebhookPath && !req.headers.cookie) &&
        !(lowerPath === '/api/mcp' && !req.headers.cookie) &&
        !(isOpenAiCompatPath && !req.headers.cookie)
      ) {
        const csrfCheck = verifyCsrfOrigin(req, config, db.getSettings());
        if (!csrfCheck.ok) {
          return sendError(res, 403, csrfCheck.reason || 'Cross-origin request forbidden');
        }
      }

      if (isOpenAiCompatPath) {
        if (!pluginHost.isPluginEnabled('model-gateway')) {
          return sendError(res, 503, '模型网关插件已停用，请在「插件中心」启用后再调用', {
            code: 'PLUGIN_DISABLED',
            pluginId: 'model-gateway',
          });
        }
        await compatGatewayHandler(req, res);
        return;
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
        vault,
        modelGateway,
        compatGatewayServer,
        pluginHost,
        pluginHostReady,
        cliUpdater,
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

      if (pathname.startsWith('/plugin-assets/')) {
        const handled = await handlePluginRoutes(ctx);
        if (handled !== false) return;
      }

      if (pathname === '/iconhub-embed' || pathname.startsWith('/iconhub-embed/')) {
        const handled = await handleIconHubEmbed(ctx);
        if (handled !== false) return;
      }

      if (pathname === '/livez' || pathname === '/healthz' || pathname === '/api/health') {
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
        if (!user && !isPublicPath(pathname, req.method)) {
          return sendError(res, 401, 'Authentication required', {
            setupRequired: auth.isSetupRequired(),
          });
        }

        if (
          pathname === '/api/plugins' ||
          pathname.startsWith('/api/plugins/') ||
          pathname === '/api/home-layout' ||
          pathname === '/api/panel-layout'
        ) {
          const handled = await handlePluginRoutes(ctx);
          if (handled !== false) return;
        }

        if (
          pathname === '/api/overview' ||
          pathname === '/api/health/plugins' ||
          pathname === '/api/settings' ||
          pathname === '/api/audit-logs' ||
          pathname === '/api/export-config'
        ) {
          const handled = await handleOverviewRoutes(ctx);
          if (handled !== false) return;
        }

        const rejectIfPluginDisabled = (pluginId, label = pluginId) => {
          if (pluginHost && typeof pluginHost.isPluginEnabled === 'function' && !pluginHost.isPluginEnabled(pluginId)) {
            sendError(res, 503, `插件「${label}」当前已停用，请在「插件中心」启用后再使用`, {
              code: 'PLUGIN_DISABLED',
              pluginId,
            });
            return true;
          }
          return false;
        };

        if (pathname.startsWith('/api/vps/') || pathname.startsWith('/api/subscriptions') || /^\/api\/rule-(?:groups|templates)(?:\/|$)/.test(pathname)) {
          if (rejectIfPluginDisabled('vps-sub', '订阅与规则')) return;
          const handled = await handleVpsSubRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/mesh/')) {
          if (rejectIfPluginDisabled('mesh', '组网 Mesh')) return;
          const handled = await handleMeshRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/openlucky/')) {
          const isWafSubPath = pathname.startsWith('/api/openlucky/waf');
          const olOk = pluginHost.isPluginEnabled('openlucky');
          const wafOk = pluginHost.isPluginEnabled('waf');
          if (isWafSubPath ? (!olOk && !wafOk) : !olOk) {
            if (rejectIfPluginDisabled(isWafSubPath ? 'waf' : 'openlucky', isWafSubPath ? '应用防火墙 WAF' : '反代与证书 OpenLucky')) return;
          }
          const handled = await handleOpenLuckyRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/logs/')) {
          if (rejectIfPluginDisabled('logs', '日志中心')) return;
          const handled = await handleLogsRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/pve/')) {
          if (rejectIfPluginDisabled('pve', '虚拟机 PVE')) return;
          const handled = await handlePveRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/portal' || pathname.startsWith('/api/portal/')) {
          if (rejectIfPluginDisabled('portal', '门户导航')) return;
          const handled = await handlePortalRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname.startsWith('/api/iconhub/')) {
          if (rejectIfPluginDisabled('iconhub', 'IconHub 图标库')) return;
          const handled = await handleIconHubRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/gateway/routes' || pathname.startsWith('/api/gateway/routes/')) {
          if (rejectIfPluginDisabled('gateway', '服务网关')) return;
          const handled = await handleGatewayRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/personal' || pathname.startsWith('/api/personal/')) {
          const isLedgerPath = pathname.startsWith('/api/personal/ledger') || pathname.startsWith('/api/personal/pin');
          const isNotesPath = pathname.startsWith('/api/personal/notes');
          if (isLedgerPath && rejectIfPluginDisabled('personal-ledger', '往来账')) return;
          if (isNotesPath && rejectIfPluginDisabled('personal-notes', '随手记')) return;
          const handled = await handlePersonalRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/vault' || pathname.startsWith('/api/vault/')) {
          if (rejectIfPluginDisabled('vault', '密钥保险库 Vault')) return;
          const handled = await handleVaultRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/model-gateway' || pathname.startsWith('/api/model-gateway/')) {
          if (rejectIfPluginDisabled('model-gateway', '模型网关')) return;
          const handled = await handleModelGatewayRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/agent-chat' || pathname.startsWith('/api/agent-chat/')) {
          if (rejectIfPluginDisabled('agent-chat', 'AI 协同工作台')) return;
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
          if (rejectIfPluginDisabled('agent-chat', 'AI 协同工作台')) return;
          const handled = await handleProactiveRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/backup' || pathname.startsWith('/api/backup/')) {
          if (rejectIfPluginDisabled('backup', '快照与备份')) return;
          const handled = await handleBackupRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/client-actions' || pathname.startsWith('/api/client-actions/')) {
          const handled = await handleClientActionRoutes(ctx);
          if (handled !== false) return;
        }

        if (pathname === '/api/cli-updater' || pathname.startsWith('/api/cli-updater/')) {
          const handled = await handleCliUpdaterRoutes(ctx);
          if (handled !== false) return;
        }

        await pluginHostReady;
        if (await pluginHost.dispatchPluginRoute(ctx)) {
          return;
        }

        return sendError(res, 404, `API endpoint not found: ${req.method} ${pathname}`);
      }

      // 4. Static UI pages & assets (GET/HEAD only)
      if (req.method === 'GET' || req.method === 'HEAD') {
        const NO_CACHE_HTML_HEADERS = {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        };
        const serveHtmlNoCache = (relPath, { rewriteAssets = false } = {}) => {
          if (rewriteAssets) {
            const manifest = assetVersionCache.get();
            if (manifest) {
              const cleanRel = String(relPath || '').replace(/^\/+/, '');
              const resolvedRoot = path.resolve(config.publicDir);
              const target = path.resolve(resolvedRoot, cleanRel);
              if (
                (target === resolvedRoot || target.startsWith(resolvedRoot + path.sep)) &&
                fs.existsSync(target)
              ) {
                try {
                  const realRoot = fs.realpathSync(resolvedRoot);
                  const realTarget = fs.realpathSync(target);
                  if (
                    (realTarget === realRoot || realTarget.startsWith(realRoot + path.sep)) &&
                    fs.statSync(realTarget).isFile()
                  ) {
                    const rawHtml = fs.readFileSync(realTarget, 'utf8');
                    const rewritten = rewriteHtmlAssetVersions(rawHtml, manifest);
                    const buf = Buffer.from(rewritten, 'utf8');
                    res.writeHead(200, {
                      ...SECURITY_HEADERS,
                      'Content-Security-Policy': buildHtmlCspWithImportMap(HTML_CSP, manifest),
                      'Content-Type': 'text/html; charset=utf-8',
                      'Content-Length': buf.length,
                      ...NO_CACHE_HTML_HEADERS,
                    });
                    res.end(req.method === 'HEAD' ? undefined : buf);
                    return true;
                  }
                } catch {
                  // Fall through to standard static file serving on any unexpected I/O error
                }
              }
            }
          }
          const origWriteHead = res.writeHead.bind(res);
          res.writeHead = (statusCode, statusMessage, headers) => {
            const hasMsg = typeof statusMessage === 'string';
            const rawHeaders = hasMsg ? headers : statusMessage;
            const merged =
              rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)
                ? { ...rawHeaders, ...NO_CACHE_HTML_HEADERS }
                : NO_CACHE_HTML_HEADERS;
            return hasMsg
              ? origWriteHead(statusCode, statusMessage, merged)
              : origWriteHead(statusCode, merged);
          };
          try {
            return serveStaticFile(res, config.publicDir, relPath, req);
          } finally {
            res.writeHead = origWriteHead;
          }
        };

        if (pathname === ASSET_MANIFEST_SCRIPT_PATH) {
          const manifest = assetVersionCache.get();
          const jsBody = renderAssetManifestScript(manifest);
          const buf = Buffer.from(jsBody, 'utf8');
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'Content-Type': 'application/javascript; charset=utf-8',
            'Content-Length': buf.length,
            'Cache-Control': 'no-cache',
          });
          res.end(req.method === 'HEAD' ? undefined : buf);
          return;
        }

        if (pathname === '/asset-manifest.json') {
          const manifest = assetVersionCache.get();
          if (manifest) {
            const buf = Buffer.from(`${JSON.stringify(manifest)}\n`, 'utf8');
            res.writeHead(200, {
              ...SECURITY_HEADERS,
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': buf.length,
              'Cache-Control': 'no-cache',
            });
            res.end(req.method === 'HEAD' ? undefined : buf);
            return;
          }
        }

        const webDistDir = config.webDistDir ? path.resolve(config.webDistDir) : '';
        const hasWebDistIndex = Boolean(
          webDistDir && fs.existsSync(path.join(webDistDir, 'index.html'))
        );

        const serveWebDistHtmlNoCache = (relPath) => {
          if (!webDistDir) return false;
          const origWriteHead = res.writeHead.bind(res);
          res.writeHead = (statusCode, statusMessage, headers) => {
            const hasMsg = typeof statusMessage === 'string';
            const rawHeaders = hasMsg ? headers : statusMessage;
            const merged =
              rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)
                ? { ...rawHeaders, ...NO_CACHE_HTML_HEADERS }
                : NO_CACHE_HTML_HEADERS;
            return hasMsg
              ? origWriteHead(statusCode, statusMessage, merged)
              : origWriteHead(statusCode, merged);
          };
          try {
            return serveStaticFile(res, webDistDir, relPath, req);
          } finally {
            res.writeHead = origWriteHead;
          }
        };

        if (pathname === '/' || pathname === '/index.html') {
          if (hasWebDistIndex && serveWebDistHtmlNoCache('index.html')) return;
          if (serveHtmlNoCache('index.html', { rewriteAssets: true })) return;
          return sendText(
            res,
            200,
            '<!doctype html><html><head><meta charset="utf-8"><title>Kuro Hub</title></head><body><h1>Kuro Hub API is running</h1></body></html>',
            'text/html; charset=utf-8',
            NO_CACHE_HTML_HEADERS
          );
        }

        if (/^\/share\/[^/]+$/.test(pathname)) {
          if (serveHtmlNoCache('share.html', { rewriteAssets: true })) return;
          return sendText(
            res,
            200,
            '<!doctype html><html><head><meta charset="utf-8"><title>Kuro Hub Share</title></head><body><h1>Subscription Share</h1></body></html>',
            'text/html; charset=utf-8',
            NO_CACHE_HTML_HEADERS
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
        if (decodedPath.toLowerCase().endsWith('.html')) {
          const isEntryHtml = decodedPath === '/share.html' || decodedPath === '/index.html';
          if (decodedPath === '/index.html' && hasWebDistIndex && serveWebDistHtmlNoCache('index.html')) {
            return;
          }
          if (serveHtmlNoCache(decodedPath, { rewriteAssets: isEntryHtml })) return;
        } else if (
          (hasWebDistIndex && serveStaticFile(res, webDistDir, decodedPath, req)) ||
          serveStaticFile(res, config.publicDir, decodedPath, req)
        ) {
          return;
        }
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
    if (
      pluginHost.dispatchPluginUpgrade(req, socket, head, {
        config,
        auth,
        db,
        vault,
        modelGateway,
        compatGatewayServer,
        pluginHost,
      })
    ) {
      return;
    }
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
    vault,
    modelGateway,
    compatGatewayServer,
    pluginHost,
    pluginHostReady,
    cliUpdater,
    async start() {
      await pluginHostReady;
      ensureAgentChatSchema(db);
      scheduleLiveDshSyncPump(db, dsh, { immediate: true });
      scheduler.start();
      if (config.enableScheduler) {
        cliUpdater.startScheduler();
      }
      if (compatGatewayServer) {
        try {
          const st = await compatGatewayServer.start();
          console.log(
            `[Kuro Hub] OpenAI-compatible Model Gateway listening on ${st.protocol}://${st.host}:${st.port} (tls=${st.tls})`
          );
        } catch (err) {
          console.error('[Kuro Hub] Failed to start standalone OpenAI-compatible gateway:', err?.message || err);
        }
      }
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
      cliUpdater.stopScheduler();
      backupScheduler.stop();
      proactiveEngine.stop();
      clearProactiveTimers();
      vncProxy.stop();
      cleanupAgentChatTimers();
      vault.cleanupExpiredLeases();
      return new Promise((resolve) => {
        server.close(async () => {
          if (compatGatewayServer) {
            try {
              await compatGatewayServer.stop();
            } catch {
              // ignore standalone gateway close error
            }
          }
          try {
            await pluginHostReady;
          } catch {
            // ignore boot errors on shutdown
          }
          pluginHost.shutdown();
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
