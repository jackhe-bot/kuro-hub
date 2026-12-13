import { readJsonBody, sendError, sendJson } from '../http-utils.mjs';

export async function handleCliUpdaterRoutes(ctx) {
  const { req, res, pathname, db, user, cliUpdater } = ctx;
  if (pathname !== '/api/cli-updater' && !pathname.startsWith('/api/cli-updater/')) {
    return false;
  }
  if (!user) {
    return sendError(res, 401, 'Authentication required');
  }
  if (user.role !== 'admin') {
    return sendError(res, 403, '需要管理员权限');
  }
  if (!cliUpdater) {
    return sendError(res, 503, 'CLI 升级服务尚未初始化');
  }

  const method = String(req.method || 'GET').toUpperCase();
  const actorName = user.username || 'admin';

  // GET /api/cli-updater/status
  if (pathname === '/api/cli-updater/status') {
    if (method !== 'GET') {
      return sendError(res, 405, 'Method not allowed');
    }
    const result = await cliUpdater.getStatus();
    return sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
  }

  // PUT /api/cli-updater/policy
  if (pathname === '/api/cli-updater/policy') {
    if (method !== 'PUT') {
      return sendError(res, 405, 'Method not allowed');
    }
    const body = await readJsonBody(req);
    const result = cliUpdater.updatePolicy(body);

    db?.addAudit?.({
      actor: actorName,
      module: 'cli_updater',
      action: 'update_policy',
      target: 'policy',
      detail: `enabled=${result.policy.enabled}, mode=${result.policy.scheduleMode}, hour=${result.policy.scheduleHour}:${result.policy.scheduleMinute}`,
      status: 'ok',
    });

    return sendJson(res, 200, result);
  }

  // POST /api/cli-updater/check
  if (pathname === '/api/cli-updater/check') {
    if (method !== 'POST') {
      return sendError(res, 405, 'Method not allowed');
    }
    const body = await readJsonBody(req);
    const cliId = String(body.cliId || '').trim();
    const result = await cliUpdater.runCheck({ cliId, trigger: 'manual' });

    db?.addAudit?.({
      actor: actorName,
      module: 'cli_updater',
      action: 'check',
      target: cliId || 'all',
      detail: `checked=${(result.clis || []).length}`,
      status: 'ok',
    });

    return sendJson(res, 200, result);
  }

  // POST /api/cli-updater/upgrade
  if (pathname === '/api/cli-updater/upgrade') {
    if (method !== 'POST') {
      return sendError(res, 405, 'Method not allowed');
    }
    const body = await readJsonBody(req);
    const cliId = String(body.cliId || '').trim();
    const force = Boolean(body.force);
    const result = await cliUpdater.runUpgrade({ cliId, force, trigger: 'manual' });

    db?.addAudit?.({
      actor: actorName,
      module: 'cli_updater',
      action: 'upgrade',
      target: cliId || 'unknown',
      detail: result.skippedBusy
        ? `skippedBusy=true, reason=${result.reason}`
        : result.ok
          ? `${result.previousVersion || '?'} -> ${result.newVersion || '?'}`
          : `failed, rolledBack=${Boolean(result.rolledBack)}, error=${result.error || ''}`,
      status: result.ok ? 'ok' : 'error',
    });

    return sendJson(res, result.ok ? 200 : 502, result);
  }

  // POST /api/cli-updater/rollback
  if (pathname === '/api/cli-updater/rollback') {
    if (method !== 'POST') {
      return sendError(res, 405, 'Method not allowed');
    }
    const body = await readJsonBody(req);
    const cliId = String(body.cliId || '').trim();
    const backupName = String(body.backupName || '').trim();
    const result = await cliUpdater.runRollback({
      cliId,
      backupName,
      trigger: 'manual',
    });

    db?.addAudit?.({
      actor: actorName,
      module: 'cli_updater',
      action: 'rollback',
      target: cliId || 'unknown',
      detail: result.ok
        ? `backup=${backupName}, version=${result.newVersion || '?'}`
        : `failed, backup=${backupName}, error=${result.error || ''}`,
      status: result.ok ? 'ok' : 'error',
    });

    return sendJson(res, result.ok ? 200 : 502, result);
  }

  return sendError(res, 404, `CLI Updater endpoint not found: ${method} ${pathname}`);
}
