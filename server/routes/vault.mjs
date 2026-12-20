import {
  readJsonBody,
  safeDecodeURIComponent,
  sendError,
  sendJson,
} from '../http-utils.mjs';

export async function handleVaultRoutes(ctx) {
  const { req, res, pathname, url, db, user, vault } = ctx;
  if (pathname !== '/api/vault' && !pathname.startsWith('/api/vault/')) {
    return false;
  }
  if (!user) {
    return sendError(res, 401, 'Authentication required');
  }
  if (user.role !== 'admin') {
    return sendError(res, 403, '需要管理员权限');
  }
  if (!vault) {
    return sendError(res, 503, '密钥库服务尚未初始化');
  }

  const method = String(req.method || 'GET').toUpperCase();
  const actorName = user.username || 'admin';

  // GET / POST /api/vault/secrets
  if (pathname === '/api/vault/secrets') {
    if (method === 'GET') {
      const secrets = vault.listSecrets({
        category: url.searchParams.get('category') || '',
        search: url.searchParams.get('search') || '',
      });
      return sendJson(res, 200, { ok: true, total: secrets.length, secrets });
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const keyName = body.keyName !== undefined ? body.keyName : body.key_name;
      const targetHost = body.targetHost !== undefined ? body.targetHost : body.target_host;
      const authType = body.authType !== undefined ? body.authType : body.auth_type;
      const privateKey = body.privateKey !== undefined ? body.privateKey : body.private_key;
      const sshMeta = body.sshMeta !== undefined ? body.sshMeta : body.ssh_meta;
      const secret = vault.upsertSecret({
        keyName,
        value: body.value,
        label: body.label,
        category: body.category,
        description: body.description,
        targetHost,
        authType,
        username: body.username,
        port: body.port,
        password: body.password,
        privateKey,
        passphrase: body.passphrase,
        sshMeta,
        source: body.source || 'manual',
        actorRole: actorName,
        roomId: body.roomId || '',
        createdBy: actorName,
      });

      db?.addAudit?.({
        actor: actorName,
        module: 'vault',
        action: 'upsert_secret',
        target: secret.keyName,
        detail: `category=${secret.category}, preview=${secret.maskedPreview}`,
        status: 'ok',
      });

      return sendJson(res, 201, { ok: true, secret });
    }

    return sendError(res, 405, 'Method not allowed');
  }

  // POST /api/vault/secrets/:key/reveal
  const revealMatch = pathname.match(/^\/api\/vault\/secrets\/([^/]+)\/reveal$/);
  if (revealMatch) {
    if (method !== 'POST') {
      return sendError(res, 405, 'Method not allowed');
    }
    const key = safeDecodeURIComponent(revealMatch[1]).trim();
    const body = await readJsonBody(req);
    const revealed = vault.revealSecret(key, {
      actorRole: actorName,
      roomId: body.roomId || '',
      note: body.note || '管理员在密钥库管理页点击查看明文',
    });

    db?.addAudit?.({
      actor: actorName,
      module: 'vault',
      action: 'reveal_secret',
      target: revealed.keyName,
      detail: 'Admin revealed secret value in vault console',
      status: 'ok',
    });

    return sendJson(res, 200, { ok: true, secret: revealed }, { 'Cache-Control': 'no-store' });
  }

  // DELETE /api/vault/secrets/:key
  const secretKeyMatch = pathname.match(/^\/api\/vault\/secrets\/([^/]+)$/);
  if (secretKeyMatch) {
    const key = safeDecodeURIComponent(secretKeyMatch[1]).trim();
    if (method === 'DELETE') {
      const deleted = vault.deleteSecret(key, { actorRole: actorName });
      if (!deleted) {
        return sendError(res, 404, `密钥不存在: ${key}`);
      }
      db?.addAudit?.({
        actor: actorName,
        module: 'vault',
        action: 'delete_secret',
        target: key,
        detail: 'Deleted vault secret entry',
        status: 'ok',
      });
      return sendJson(res, 200, { ok: true, deleted: true, keyName: key });
    }
    return sendError(res, 405, 'Method not allowed');
  }

  // GET /api/vault/audit
  if (pathname === '/api/vault/audit') {
    if (method !== 'GET') {
      return sendError(res, 405, 'Method not allowed');
    }
    const logs = vault.listAuditLogs({
      limit: url.searchParams.get('limit') || '80',
      secretKey: url.searchParams.get('secretKey') || url.searchParams.get('key') || '',
    });
    return sendJson(res, 200, { ok: true, total: logs.length, logs });
  }

  // GET /api/vault/requests
  if (pathname === '/api/vault/requests') {
    if (method !== 'GET') {
      return sendError(res, 405, 'Method not allowed');
    }
    const requests = vault.listSecretRequests({
      roomId: url.searchParams.get('roomId') || '',
      status: url.searchParams.get('status') || '',
    });
    return sendJson(res, 200, { ok: true, total: requests.length, requests });
  }

  // POST /api/vault/requests/:id/fulfill
  const fulfillMatch = pathname.match(/^\/api\/vault\/requests\/([^/]+)\/fulfill$/);
  if (fulfillMatch) {
    if (method !== 'POST') {
      return sendError(res, 405, 'Method not allowed');
    }
    const requestId = safeDecodeURIComponent(fulfillMatch[1]).trim();
    const body = await readJsonBody(req);
    const result = vault.fulfillSecretRequest(requestId, {
      value: body.value,
      label: body.label,
      category: body.category,
      description: body.description,
      targetHost: body.targetHost !== undefined ? body.targetHost : body.target_host,
      authType: body.authType !== undefined ? body.authType : body.auth_type,
      username: body.username,
      port: body.port,
      password: body.password,
      privateKey: body.privateKey !== undefined ? body.privateKey : body.private_key,
      passphrase: body.passphrase,
      sshMeta: body.sshMeta !== undefined ? body.sshMeta : body.ssh_meta,
      actorRole: actorName,
    });

    db?.addAudit?.({
      actor: actorName,
      module: 'vault',
      action: 'fulfill_secret_request',
      target: result.request.secretKey,
      detail: `requestId=${requestId}, roomId=${result.request.roomId}`,
      status: 'ok',
    });

    const payload = {
      request: result.request,
      secretMeta: result.secretMeta,
      action: 'fulfilled',
    };
    await vault.emitResolved(payload);
    if (typeof ctx.onVaultRequestResolved === 'function') {
      try {
        await ctx.onVaultRequestResolved(payload);
      } catch {
        // isolate callback errors after vault storage succeeded
      }
    }

    return sendJson(res, 200, {
      ok: true,
      request: result.request,
      secretMeta: result.secretMeta,
    });
  }

  // POST /api/vault/requests/:id/cancel
  const cancelMatch = pathname.match(/^\/api\/vault\/requests\/([^/]+)\/cancel$/);
  if (cancelMatch) {
    if (method !== 'POST') {
      return sendError(res, 405, 'Method not allowed');
    }
    const requestId = safeDecodeURIComponent(cancelMatch[1]).trim();
    const body = await readJsonBody(req);
    const result = vault.cancelSecretRequest(requestId, {
      reason: body.reason || '',
      actorRole: actorName,
    });

    db?.addAudit?.({
      actor: actorName,
      module: 'vault',
      action: 'cancel_secret_request',
      target: result.request.secretKey,
      detail: `requestId=${requestId}, roomId=${result.request.roomId}`,
      status: 'ok',
    });

    const payload = {
      request: result.request,
      action: 'cancelled',
    };
    await vault.emitResolved(payload);
    if (typeof ctx.onVaultRequestResolved === 'function') {
      try {
        await ctx.onVaultRequestResolved(payload);
      } catch {
        // isolate callback errors
      }
    }

    return sendJson(res, 200, {
      ok: true,
      request: result.request,
    });
  }

  // POST /api/vault/migrate-notes
  if (pathname === '/api/vault/migrate-notes') {
    if (method !== 'POST') {
      return sendError(res, 405, 'Method not allowed');
    }
    const body = await readJsonBody(req);
    const noteIds = Array.isArray(body.noteIds) ? body.noteIds : [];
    const result = vault.migratePersonalNotesToVault(noteIds, { actorRole: actorName });

    db?.addAudit?.({
      actor: actorName,
      module: 'vault',
      action: 'migrate_personal_notes',
      target: `${result.migrated.length} secrets`,
      detail: `migrated=${result.migrated.length}, skipped=${result.skipped.length}`,
      status: 'ok',
    });

    return sendJson(res, 200, {
      ok: true,
      migrated: result.migrated,
      skipped: result.skipped,
    });
  }

  return sendError(res, 404, `Vault endpoint not found: ${method} ${pathname}`);
}
