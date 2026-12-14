/**
 * HTTP Routes for Dynamic Multi-Provider Model Gateway & Adaptive Quota Engine (`/api/model-gateway/*`).
 *
 * Supports both calling styles:
 *   - handleModelGatewayRoutes(req, res, pathname, url, ctx)
 *   - handleModelGatewayRoutes(ctx)
 */

import {
  readJsonBody,
  safeDecodeURIComponent,
  sendError,
  sendJson,
} from '../http-utils.mjs';
import {
  consumeCodexOAuthPkceSession,
  createCodexOAuthPkceSession,
  exchangeCodexOAuthCode,
  extractAuthCodeAndState,
  parseCodexAuthBundle,
  summarizeCodexAuthMeta,
} from '../lib/model-gateway/codex-oauth.mjs';

function logAudit(db, entry) {
  if (!db) return;
  try {
    if (typeof db.addAuditLog === 'function') {
      db.addAuditLog(entry);
    } else if (typeof db.addAudit === 'function') {
      db.addAudit(entry);
    }
  } catch {
    // non-blocking audit logging
  }
}

function normalizeRouteArgs(reqOrCtx, res, pathname, url, ctx) {
  if (
    res === undefined &&
    reqOrCtx &&
    typeof reqOrCtx === 'object' &&
    'req' in reqOrCtx &&
    'res' in reqOrCtx
  ) {
    return {
      req: reqOrCtx.req,
      res: reqOrCtx.res,
      pathname: String(reqOrCtx.pathname || ''),
      url: reqOrCtx.url,
      ctx: reqOrCtx,
    };
  }
  return {
    req: reqOrCtx,
    res,
    pathname: String(pathname || ''),
    url,
    ctx: ctx || {},
  };
}

export async function handleModelGatewayRoutes(reqOrCtx, resArg, pathnameArg, urlArg, ctxArg) {
  const { req, res, pathname, url, ctx } = normalizeRouteArgs(
    reqOrCtx,
    resArg,
    pathnameArg,
    urlArg,
    ctxArg
  );

  if (pathname !== '/api/model-gateway' && !pathname.startsWith('/api/model-gateway/')) {
    return false;
  }

  const user = ctx.user;
  if (!user) {
    sendError(res, 401, 'Authentication required');
    return true;
  }
  if (user.role !== 'admin') {
    sendError(res, 403, '需要管理员权限');
    return true;
  }

  const modelGateway = ctx.modelGateway;
  if (!modelGateway) {
    sendError(res, 503, '模型网关服务尚未初始化');
    return true;
  }

  const db = ctx.db;
  const method = String(req.method || 'GET').toUpperCase();
  const actorName = user.username || 'admin';

  try {
    // GET /api/model-gateway/presets
    if (pathname === '/api/model-gateway/presets') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const catalog = modelGateway.getPresets();
      sendJson(res, 200, {
        ok: true,
        protocols: catalog.protocols,
        slots: catalog.slots,
        presets: catalog.presets,
      });
      return true;
    }

    // GET / POST /api/model-gateway/providers
    if (pathname === '/api/model-gateway/providers') {
      if (method === 'GET') {
        const includeDisabled = url?.searchParams?.get('includeDisabled') !== '0';
        const includeModels = url?.searchParams?.get('includeModels') !== '0';
        const providers = modelGateway.listProviders({ includeDisabled, includeModels });
        sendJson(res, 200, {
          ok: true,
          total: providers.length,
          ready: modelGateway.isReady(),
          providers,
        });
        return true;
      }

      if (method === 'POST') {
        const body = await readJsonBody(req);
        const provider = modelGateway.upsertProvider(body);
        logAudit(db, {
          actor: actorName,
          module: 'model_gateway',
          action: 'create_provider',
          target: provider.id,
          detail: `name=${provider.name}, protocol=${provider.protocol}, preset=${provider.presetId}`,
          status: 'ok',
        });
        sendJson(res, 201, { ok: true, provider });
        return true;
      }

      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // POST /api/model-gateway/codex-oauth/start
    if (pathname === '/api/model-gateway/codex-oauth/start') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const session = createCodexOAuthPkceSession({
        redirectUri: body?.redirectUri,
        authorizeUrl: body?.authorizeUrl,
        clientId: body?.clientId,
        scope: body?.scope,
      });
      sendJson(res, 200, {
        ok: true,
        sessionId: session.sessionId,
        state: session.state,
        authorizeUrl: session.authorizeUrl,
        redirectUri: session.redirectUri,
        expiresAt: session.expiresAt,
      });
      return true;
    }

    // POST /api/model-gateway/codex-oauth/exchange
    if (pathname === '/api/model-gateway/codex-oauth/exchange') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const callbackInput =
        body?.callbackUrl !== undefined && String(body.callbackUrl).trim()
          ? body.callbackUrl
          : body?.code || '';
      const { code, state: parsedState } = extractAuthCodeAndState(callbackInput);
      const expectedState = parsedState || String(body?.state || '').trim();
      const session = consumeCodexOAuthPkceSession(body?.sessionId || '', expectedState);

      const providerId = String(body?.providerId || '').trim();
      let proxyUrl = body?.proxyUrl !== undefined ? String(body.proxyUrl || '').trim() : '';
      let tlsInsecure = Boolean(body?.tlsInsecure ?? false);
      if (providerId) {
        const existingProvider = modelGateway.getProvider(providerId, { includeModels: false });
        if (!existingProvider) {
          sendError(res, 404, `Provider 不存在: ${providerId}`);
          return true;
        }
        if (body?.proxyUrl === undefined && existingProvider.proxyUrl) {
          proxyUrl = existingProvider.proxyUrl;
        }
        if (body?.tlsInsecure === undefined) {
          tlsInsecure = Boolean(existingProvider.tlsInsecure);
        }
      }

      const bundle = await exchangeCodexOAuthCode({
        code,
        codeVerifier: session.codeVerifier,
        redirectUri: body?.redirectUri || session.redirectUri,
        proxyUrl,
        tokenUrl: body?.tokenUrl,
        clientId: body?.clientId,
        timeoutMs: body?.timeoutMs,
        tlsInsecure,
      });

      if (providerId) {
        const oauthMeta = modelGateway.updateProviderOAuthBundle(providerId, bundle);
        logAudit(db, {
          actor: actorName,
          module: 'model_gateway',
          action: 'codex_oauth_exchange',
          target: providerId,
          detail: `Saved Codex OAuth bundle (plan=${oauthMeta.planType || 'unknown'})`,
          status: 'ok',
        });
        sendJson(res, 200, {
          ok: true,
          providerId,
          oauthMeta,
        });
        return true;
      }

      const oauthMeta = summarizeCodexAuthMeta(bundle);
      logAudit(db, {
        actor: actorName,
        module: 'model_gateway',
        action: 'codex_oauth_exchange',
        target: 'draft',
        detail: `Exchanged Codex OAuth code for draft provider (plan=${oauthMeta.planType || 'unknown'})`,
        status: 'ok',
      });
      sendJson(res, 200, {
        ok: true,
        authBundleJson: JSON.stringify(bundle),
        oauthMeta,
      });
      return true;
    }

    // POST /api/model-gateway/codex-oauth/parse
    if (pathname === '/api/model-gateway/codex-oauth/parse') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const rawInput =
        body?.rawJson !== undefined
          ? body.rawJson
          : body?.bundle !== undefined
            ? body.bundle
            : body?.raw;
      const bundle = parseCodexAuthBundle(rawInput);
      const oauthMeta = summarizeCodexAuthMeta(bundle);
      sendJson(res, 200, {
        ok: true,
        oauthMeta,
      });
      return true;
    }

    // POST /api/model-gateway/providers/:id/refresh-oauth
    const refreshOAuthMatch = pathname.match(
      /^\/api\/model-gateway\/providers\/([^/]+)\/refresh-oauth$/
    );
    if (refreshOAuthMatch) {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const id = safeDecodeURIComponent(refreshOAuthMatch[1]).trim();
      const body = await readJsonBody(req);
      const result = await modelGateway.refreshProviderOAuth(id, body || {});
      logAudit(db, {
        actor: actorName,
        module: 'model_gateway',
        action: 'refresh_provider_oauth',
        target: id,
        detail: `Refreshed Codex OAuth token (plan=${result.oauthMeta?.planType || 'unknown'})`,
        status: 'ok',
      });
      sendJson(res, 200, {
        ok: true,
        providerId: id,
        oauthMeta: result.oauthMeta,
      });
      return true;
    }

    // POST /api/model-gateway/providers/test (unsaved draft OR existing provider by id)
    if (pathname === '/api/model-gateway/providers/test') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const result = await modelGateway.testProvider(body);
      sendJson(res, 200, { ok: true, result });
      return true;
    }

    // POST /api/model-gateway/providers/:id/test
    const testByIdMatch = pathname.match(/^\/api\/model-gateway\/providers\/([^/]+)\/test$/);
    if (testByIdMatch) {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const id = safeDecodeURIComponent(testByIdMatch[1]).trim();
      const body = await readJsonBody(req);
      const target =
        body && Object.keys(body).length > 0 ? { ...body, id } : id;
      const result = await modelGateway.testProvider(target);
      sendJson(res, 200, { ok: true, result });
      return true;
    }

    // POST /api/model-gateway/providers/:id/models/sync
    const syncModelsMatch = pathname.match(
      /^\/api\/model-gateway\/providers\/([^/]+)\/models\/sync$/
    );
    if (syncModelsMatch) {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const id = safeDecodeURIComponent(syncModelsMatch[1]).trim();
      const body = await readJsonBody(req);
      const syncResult = await modelGateway.syncProviderModels(id, {
        timeoutMs: body?.timeoutMs,
      });
      logAudit(db, {
        actor: actorName,
        module: 'model_gateway',
        action: 'sync_provider_models',
        target: id,
        detail: `discovered=${syncResult.discoveredCount}, added=${syncResult.added}, updated=${syncResult.updated}`,
        status: 'ok',
      });
      sendJson(res, 200, syncResult);
      return true;
    }

    // GET / POST /api/model-gateway/providers/:id/models
    const providerModelsMatch = pathname.match(
      /^\/api\/model-gateway\/providers\/([^/]+)\/models$/
    );
    if (providerModelsMatch) {
      const id = safeDecodeURIComponent(providerModelsMatch[1]).trim();
      const existing = modelGateway.getProvider(id, { includeModels: false });
      if (!existing) {
        sendError(res, 404, `Provider 不存在: ${id}`);
        return true;
      }

      if (method === 'GET') {
        const includeDisabled = url?.searchParams?.get('includeDisabled') !== '0';
        const models = modelGateway.listProviderModels(id, { includeDisabled });
        sendJson(res, 200, {
          ok: true,
          providerId: id,
          total: models.length,
          models,
        });
        return true;
      }

      if (method === 'POST') {
        const body = await readJsonBody(req);
        const model = modelGateway.upsertCatalogModel(id, body);
        logAudit(db, {
          actor: actorName,
          module: 'model_gateway',
          action: 'upsert_catalog_model',
          target: `${id}/${model.modelId}`,
          detail: `label=${model.label}, enabled=${model.enabled}`,
          status: 'ok',
        });
        sendJson(res, 201, { ok: true, model });
        return true;
      }

      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // DELETE /api/model-gateway/providers/:id/models/:modelId
    const deleteModelMatch = pathname.match(
      /^\/api\/model-gateway\/providers\/([^/]+)\/models\/(.+)$/
    );
    if (deleteModelMatch) {
      if (method !== 'DELETE') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const id = safeDecodeURIComponent(deleteModelMatch[1]).trim();
      const modelId = safeDecodeURIComponent(deleteModelMatch[2]).trim();
      const deleted = modelGateway.deleteCatalogModel(id, modelId);
      if (!deleted) {
        sendError(res, 404, `模型不存在: ${id}/${modelId}`);
        return true;
      }
      logAudit(db, {
        actor: actorName,
        module: 'model_gateway',
        action: 'delete_catalog_model',
        target: `${id}/${modelId}`,
        detail: 'Deleted model from provider catalog',
        status: 'ok',
      });
      sendJson(res, 200, { ok: true, deleted: true, providerId: id, modelId });
      return true;
    }

    // GET / PUT / DELETE /api/model-gateway/providers/:id
    const providerIdMatch = pathname.match(/^\/api\/model-gateway\/providers\/([^/]+)$/);
    if (providerIdMatch) {
      const id = safeDecodeURIComponent(providerIdMatch[1]).trim();

      if (method === 'GET') {
        const provider = modelGateway.getProvider(id, { includeModels: true });
        if (!provider) {
          sendError(res, 404, `Provider 不存在: ${id}`);
          return true;
        }
        sendJson(res, 200, { ok: true, provider });
        return true;
      }

      if (method === 'PUT') {
        const existing = modelGateway.getProvider(id, { includeModels: false });
        if (!existing) {
          sendError(res, 404, `Provider 不存在: ${id}`);
          return true;
        }
        const body = await readJsonBody(req);
        const provider = modelGateway.upsertProvider({ ...body, id });
        logAudit(db, {
          actor: actorName,
          module: 'model_gateway',
          action: 'update_provider',
          target: provider.id,
          detail: `name=${provider.name}, protocol=${provider.protocol}, enabled=${provider.enabled}`,
          status: 'ok',
        });
        sendJson(res, 200, { ok: true, provider });
        return true;
      }

      if (method === 'DELETE') {
        const deleted = modelGateway.deleteProvider(id);
        if (!deleted) {
          sendError(res, 404, `Provider 不存在: ${id}`);
          return true;
        }
        logAudit(db, {
          actor: actorName,
          module: 'model_gateway',
          action: 'delete_provider',
          target: id,
          detail: 'Deleted model provider and associated catalog',
          status: 'ok',
        });
        sendJson(res, 200, { ok: true, deleted: true, id });
        return true;
      }

      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // GET / PUT /api/model-gateway/slots
    if (pathname === '/api/model-gateway/slots') {
      if (method === 'GET') {
        const slots = modelGateway.getSlots();
        sendJson(res, 200, { ok: true, slots });
        return true;
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const slots = modelGateway.updateSlots(body);
        logAudit(db, {
          actor: actorName,
          module: 'model_gateway',
          action: 'update_slots',
          target: 'model_slots',
          detail: `Updated slots: ${Object.keys(body?.slots || body || {}).join(', ')}`,
          status: 'ok',
        });
        sendJson(res, 200, { ok: true, slots });
        return true;
      }

      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // GET /api/model-gateway/compat-status
    if (pathname === '/api/model-gateway/compat-status') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const standalone = ctx.compatGatewayServer?.getStatus?.() || {
        running: false,
        protocol: 'http',
        host: ctx.config?.modelGatewayCompat?.host || '0.0.0.0',
        port: Number(ctx.config?.modelGatewayCompat?.port || 0),
        tls: false,
      };
      const providers = modelGateway.listProviders({ includeDisabled: false, includeModels: true });
      const enabledModelIds = new Set();
      for (const p of providers) {
        for (const m of p.models || []) {
          if (m.enabled && m.modelId) enabledModelIds.add(m.modelId);
        }
      }
      sendJson(res, 200, {
        ok: true,
        mainPathPrefix: '/v1',
        endpoints: ['/v1/models', '/v1/chat/completions', '/v1/responses'],
        standalone,
        keyInfo: modelGateway.getCompatKeyInfo?.() || { configured: false, keyCount: 0, maskedHint: '' },
        enabledProvidersCount: providers.length,
        enabledModelsCount: enabledModelIds.size,
        transportPriority: ['openai-codex-oauth', 'direct', 'gateway', 'local', 'cli-acp-bridge'],
      });
      return true;
    }

    // POST /api/model-gateway/compat-key/rotate
    if (pathname === '/api/model-gateway/compat-key/rotate') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const rotated = modelGateway.rotateCompatApiKey(body?.customKey || '');
      logAudit(db, {
        actor: actorName,
        module: 'model_gateway',
        action: 'rotate_compat_api_key',
        target: 'compat_gateway',
        detail: `Rotated outbound OpenAI-compatible gateway API key (${rotated.keyInfo?.maskedHint || ''})`,
        status: 'ok',
      });
      sendJson(res, 200, {
        ok: true,
        apiKey: rotated.apiKey,
        keyInfo: rotated.keyInfo,
      });
      return true;
    }

    // GET /api/model-gateway/quotas
    if (pathname === '/api/model-gateway/quotas') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const rawDays = Number(url?.searchParams?.get('days') || 30);
      const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(365, Math.round(rawDays)) : 30;
      const refreshParam = String(url?.searchParams?.get('refresh') || '').trim().toLowerCase();
      const forceRefresh = refreshParam === '1' || refreshParam === 'true' || refreshParam === 'yes';

      const quotas = await modelGateway.getQuotas({ days, forceRefresh });
      sendJson(res, 200, { ok: true, ...quotas });
      return true;
    }

    return false;
  } catch (err) {
    const statusCode =
      Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
    sendError(res, statusCode, err?.message || '模型网关请求处理失败', err?.extra || {});
    return true;
  }
}
