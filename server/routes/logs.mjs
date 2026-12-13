import { readJsonBody, safeDecodeURIComponent, sendError, sendJson } from '../http-utils.mjs';
import {
  getLogsOverview,
  listTaskLogs,
  listToolLogs,
  parseHoursParam,
} from '../lib/log-center.mjs';

export async function handleLogsRoutes(ctx) {
  const { req, res, pathname, url, db, scheduler, user } = ctx;
  const method = req.method;
  if (!user) return false;

  // GET /api/logs/overview — lightweight counts across all 4 tabs
  if (method === 'GET' && pathname === '/api/logs/overview') {
    const hours = parseHoursParam(url.searchParams.get('hours'), 24);
    const overview = getLogsOverview(db, { hours });
    return sendJson(res, 200, overview);
  }

  // GET /api/logs/tasks — aggregated module task execution logs
  if (method === 'GET' && pathname === '/api/logs/tasks') {
    const hours = parseHoursParam(url.searchParams.get('hours'), 24);
    const moduleFilter = url.searchParams.get('module') || 'all';
    const statusFilter = url.searchParams.get('status') || 'all';
    const search = url.searchParams.get('search') || '';
    const page = url.searchParams.get('page') || 1;
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const result = listTaskLogs(db, {
      hours,
      module: moduleFilter,
      status: statusFilter,
      search,
      page,
      limit,
    });
    return sendJson(res, 200, result);
  }

  // GET /api/logs/tools — aggregated MCP tool calls & Vault secret audit/request logs
  if (method === 'GET' && pathname === '/api/logs/tools') {
    const hours = parseHoursParam(url.searchParams.get('hours'), 24);
    const sourceFilter = url.searchParams.get('source') || 'all';
    const statusFilter = url.searchParams.get('status') || 'all';
    const search = url.searchParams.get('search') || '';
    const page = url.searchParams.get('page') || 1;
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const result = listToolLogs(db, {
      hours,
      source: sourceFilter,
      status: statusFilter,
      search,
      page,
      limit,
    });
    return sendJson(res, 200, result);
  }

  // GET /api/logs/unified
  if (method === 'GET' && pathname === '/api/logs/unified') {
    const rawHours = url.searchParams.get('hours');
    const hours =
      rawHours === null || rawHours === ''
        ? 24
        : rawHours === 'all' || rawHours === '0'
          ? 0
          : Math.max(0, Number(rawHours) || 24);
    const category = url.searchParams.get('category') || 'all';
    const source = url.searchParams.get('source') || 'all';
    const severity = url.searchParams.get('severity') || 'all';
    const retentionTier =
      url.searchParams.get('retention') || url.searchParams.get('retentionTier') || 'all';
    const search = url.searchParams.get('search') || '';
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 200)));
    const includeAudits = ['1', 'true', 'yes'].includes(
      String(url.searchParams.get('includeAudits') || '').toLowerCase()
    );
    const forceRefresh = ['1', 'true'].includes(
      String(url.searchParams.get('refresh') || '').toLowerCase()
    );

    if (scheduler && typeof scheduler.ingestExternalAnomalies === 'function') {
      await scheduler
        .ingestExternalAnomalies({
          hours: hours > 0 ? Math.min(720, hours) : 720,
          force: forceRefresh,
        })
        .catch(() => {});
    }

    const result = db.listSecurityEvents({
      hours,
      category,
      source,
      severity,
      retentionTier,
      search,
      host: url.searchParams.get('host') || '',
      statusCode: url.searchParams.get('statusCode') || '',
      limit,
      page: url.searchParams.get('page') || 1,
    });

    const auditPage = includeAudits ? db.auditPage({limit,page:url.searchParams.get('page')||1,search,hours}) : null;
    const audits = auditPage?.items || [];

    return sendJson(res, 200, {
      pagination: includeAudits ? auditPage : {page:result.page,limit:result.limit,total:result.total},
      hours: result.hours,
      retentionDays: result.retentionDays,
      summary: result.summary,
      items: result.items,
      audits,
    });
  }

  // Preview captures IDs so later arrivals are never included in a confirmed cleanup.
  if (method === 'POST' && pathname === '/api/logs/clear-preview') {
    const body = await readJsonBody(req);
    const f = body.filters || {};
    const filters = {hours:f.hours ?? 24, category:f.category || 'all', source:f.source || 'all', severity:f.severity || 'all', retentionTier:f.retention || 'all', host:f.host || '', statusCode:f.statusCode || '', search:f.search || ''};
    return sendJson(res, 200, db.previewSecurityEventClear(filters));
  }
  if (method === 'POST' && pathname === '/api/logs/clear') {
    const body = await readJsonBody(req);
    if (!Array.isArray(body.ids) || body.ids.length > 10000 || body.ids.some(id => typeof id !== 'string' || !id || id.length > 200)) return sendError(res, 400, '请选择有效的异常记录');
    const result = db.clearSecurityEvents(body.ids, {actor:user.username, reason:'手动清理当前筛选的普通异常'});
    db.addAudit({actor:user.username, module:'logs', action:'clear_security_events', target:'普通异常', detail:`从异常列表清理 ${result.cleared} 条，跳过 ${result.skipped} 条；保留原记录及去重标记`, status:'ok'});
    return sendJson(res, 200, {ok:true, ...result});
  }

  // POST /api/logs/prune
  if (method === 'POST' && pathname === '/api/logs/prune') {
    const stats = db.pruneExpiredLogs();
    db.addAudit({
      actor: user.username,
      module: 'logs',
      action: 'prune_expired_logs',
      target: `retention=${stats.retentionDays}d`,
      detail: `Pruned ${stats.prunedEvents} expired standard event(s) and ${stats.prunedAudits} old audit(s); kept ${stats.permanentKept} permanent/pinned event(s)`,
      status: 'ok',
    });
    return sendJson(res, 200, {
      ok: true,
      ...stats,
    });
  }

  // POST /api/logs/:id/pin
  const pinMatch = pathname.match(/^\/api\/logs\/([^/]+)\/pin$/);
  if (method === 'POST' && pinMatch) {
    const id = safeDecodeURIComponent(pinMatch[1]);
    const body = await readJsonBody(req);
    if (typeof body.pinned !== 'boolean') {
      return sendError(res, 400, 'pinned boolean is required');
    }
    const event = db.setSecurityEventPinned(id, body.pinned);
    if (!event) {
      return sendError(res, 404, 'Security event not found');
    }
    db.addAudit({
      actor: user.username,
      module: 'logs',
      action: body.pinned ? 'pin_security_event' : 'unpin_security_event',
      target: id,
      detail: `${body.pinned ? 'Pinned' : 'Unpinned'} event "${event.title}"`,
      status: 'ok',
    });
    return sendJson(res, 200, { ok: true, event });
  }

  return false;
}
