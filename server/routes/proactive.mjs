import {
  readJsonBody,
  safeDecodeURIComponent,
  sendError,
  sendJson,
} from '../http-utils.mjs';
import {
  forkNotificationSession,
  listAssistantNotifications,
  markNotificationsRead,
  openNotificationSession,
  resolveNotifications,
} from '../lib/assistant-notifications.mjs';
import {
  applyInboxItemAction,
  askInboxItem,
  buildUnifiedInboxFeed,
  forkInboxItemToSession,
  investigateInboxItem,
} from '../lib/inbox-aggregator.mjs';
import {
  CONCERN_TEMPLATES,
  checkOverdueOpenLoops,
  clearOpenLoops,
  consolidateRoleMemorySummary,
  createConcern,
  createMemory,
  createOpenLoop,
  decideProposal,
  deleteConcern,
  deleteMemory,
  deleteOpenLoop,
  ensureProactiveSchema,
  generateDailyBriefing,
  getLatestBriefing,
  getProactiveConfig,
  getRoleMemoryProfile,
  isInDndWindow,
  listBriefings,
  listConcerns,
  listMemories,
  listOpenLoops,
  listProactiveEvents,
  listProposals,
  listRoleMemoryProfiles,
  runAssistantAutoFold,
  runProactiveScan,
  saveProactiveConfig,
  saveRoleMemoryProfile,
  updateConcern,
  updateMemory,
  updateOpenLoop,
} from '../lib/proactive-assistant.mjs';

function sendRouteError(res, err) {
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  const message = err?.message || '主动中枢请求处理失败';
  const extra = err?.extra && typeof err.extra === 'object' ? err.extra : {};
  if (status === 429 && extra.retryAfterSec) {
    return sendJson(
      res,
      429,
      { ok: false, error: message, ...extra },
      { 'Retry-After': String(extra.retryAfterSec) }
    );
  }
  return sendError(res, status, message, extra);
}

export async function handleProactiveRoutes(ctx) {
  const { req, res, pathname, url, db, user, dsh, proactiveOptions } = ctx;
  const method = String(req.method || 'GET').toUpperCase();

  if (
    !pathname ||
    (!pathname.startsWith('/api/assistant/') &&
      !pathname.startsWith('/api/proactive/') &&
      pathname !== '/api/inbox' &&
      !pathname.startsWith('/api/inbox/'))
  ) {
    return false;
  }

  if (!user) {
    sendError(res, 401, '请先登录 Kuro Hub');
    return true;
  }

  ensureProactiveSchema(db);
  const actor = user.username || 'admin';
  const gmailCaller = proactiveOptions?.gmailCaller || null;
  const llmCaller = proactiveOptions?.llmCaller || null;
  const autonomousExecutor = proactiveOptions?.autonomousExecutor || null;

  const SCANNABLE_CONCERN_SOURCES = new Set(['notes', 'ledger', 'infra', 'gmail', 'open_loops']);
  const runSingleConcernScan = async (rawConcernId, body = {}) => {
    const concernId = String(rawConcernId || '').trim();
    const concern = concernId ? listConcerns(db).find((c) => c.id === concernId) : null;
    if (!concern) {
      sendError(res, 404, '巡检任务或动态行为规则不存在');
      return true;
    }
    const explicitSources =
      Array.isArray(body?.sources) && body.sources.length > 0 ? body.sources : null;
    const concernSources = Array.isArray(concern.sources)
      ? concern.sources
          .map((s) => String(s || '').trim().toLowerCase())
          .filter((s) => SCANNABLE_CONCERN_SOURCES.has(s))
      : [];
    const effectiveSources = explicitSources || (concernSources.length > 0 ? concernSources : null);

    const scanResult = await runProactiveScan(db, {
      sources: effectiveSources,
      manual: true,
      trigger: 'manual_single',
      gmailCaller,
      llmCaller,
      autonomousExecutor,
      dueConcernIds: [concern.id],
    });

    const checkedAt = new Date().toISOString();
    db.db
      .prepare('UPDATE assistant_concerns SET last_checked_at = ? WHERE id = ?')
      .run(checkedAt, concern.id);

    db.addAudit?.({
      actor,
      module: 'proactive_assistant',
      action: 'manual_single_concern_run',
      target: concern.id,
      detail: `title=${concern.title}, scanned=${scanResult.scanned}, digest=${scanResult.digestCount}, notified=${scanResult.notifiedCount}, failed=${(scanResult.failedSources || []).join(',') || 'none'}`,
    });

    sendJson(res, 200, {
      ...scanResult,
      ok: true,
      concernId: concern.id,
      title: concern.title,
      lastCheckedAt: checkedAt,
    });
    return true;
  };

  try {
    // 1. GET /api/assistant/brain/overview
    if (method === 'GET' && pathname === '/api/assistant/brain/overview') {
      checkOverdueOpenLoops(db);
      const rawRoleId = String(url?.searchParams?.get('roleId') || '').trim().toLowerCase();
      const activeRoleId = rawRoleId || 'chief';
      const config = getProactiveConfig(db);
      const concerns = listConcerns(db);
      const openLoops = listOpenLoops(db);
      const globalProfile = getRoleMemoryProfile(db, 'global');
      const roleProfile = activeRoleId === 'global' ? globalProfile : getRoleMemoryProfile(db, activeRoleId);
      const memories = rawRoleId
        ? activeRoleId === 'global'
          ? listMemories(db, { scope: 'global' })
          : listMemories(db, { roleId: activeRoleId, includeGlobal: true })
        : listMemories(db);
      const proposals = listProposals(db, { limit: 30 });
      const latestBriefing = getLatestBriefing(db);
      const inDnd = isInDndWindow(config);

      const stats = {
        activeConcerns: concerns.filter((c) => c.enabled).length,
        pausedConcerns: concerns.filter((c) => !c.enabled).length,
        openLoopsCount: openLoops.filter((l) => l.status === 'open' || l.status === 'due').length,
        dueOpenLoopsCount: openLoops.filter((l) => l.status === 'due').length,
        memoriesCount: memories.length,
        pinnedMemoriesCount: memories.filter((m) => m.pinned).length,
        pendingProposalsCount: proposals.filter((p) => p.status === 'pending').length,
        inDndWindow: inDnd,
        engineState: !config.enabled ? 'disabled' : inDnd ? 'dnd_quiet' : 'active',
        assistantAutoFoldEnabled: config.assistantAutoFoldEnabled,
        assistantAutoFoldDays: config.assistantAutoFoldDays,
        lastAutoFoldAt: config.lastAutoFoldAt,
        lastAutoFoldDate: config.lastAutoFoldDate,
        lastAutoFoldResult: config.lastAutoFoldResult,
      };

      sendJson(res, 200, {
        ok: true,
        config,
        concerns,
        templates: CONCERN_TEMPLATES,
        openLoops,
        memories,
        globalProfile,
        roleProfile,
        activeRoleId,
        proposals,
        latestBriefing,
        stats,
      });
      return true;
    }

    // 2. Concerns CRUD
    if (
      method === 'GET' &&
      (pathname === '/api/assistant/concerns' || pathname === '/api/assistant/proactive/concerns')
    ) {
      const ruleType = String(
        url?.searchParams?.get('ruleType') || url?.searchParams?.get('rule_type') || ''
      )
        .trim()
        .toLowerCase();
      const enabledOnlyRaw = String(url?.searchParams?.get('enabledOnly') || '').trim().toLowerCase();
      const enabledOnly =
        enabledOnlyRaw === '1' || enabledOnlyRaw === 'true' || enabledOnlyRaw === 'yes';
      const concerns = listConcerns(db, {
        ...(enabledOnly ? { enabledOnly: true } : {}),
        ...(ruleType ? { ruleType } : {}),
      });
      sendJson(res, 200, { ok: true, concerns, templates: CONCERN_TEMPLATES });
      return true;
    }

    if (
      method === 'POST' &&
      (pathname === '/api/assistant/concerns' || pathname === '/api/assistant/proactive/concerns')
    ) {
      const body = await readJsonBody(req);
      const concern = createConcern(db, body);
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'create_concern',
        target: concern.id,
        detail: concern.title,
      });
      sendJson(res, 201, { ok: true, concern });
      return true;
    }

    const concernMatch = pathname.match(/^\/api\/assistant\/(?:proactive\/)?concerns\/([^/]+)$/);
    if (concernMatch) {
      const id = safeDecodeURIComponent(concernMatch[1]);
      if (method === 'PATCH' || method === 'PUT') {
        const body = await readJsonBody(req);
        const concern = updateConcern(db, id, body);
        db.addAudit?.({
          actor,
          module: 'proactive_assistant',
          action: 'update_concern',
          target: concern.id,
          detail: `${concern.title} (${concern.status})`,
        });
        sendJson(res, 200, { ok: true, concern });
        return true;
      }
      if (method === 'DELETE') {
        const deleted = deleteConcern(db, id);
        db.addAudit?.({
          actor,
          module: 'proactive_assistant',
          action: 'delete_concern',
          target: deleted.id,
          detail: 'Soft-deleted concern',
        });
        sendJson(res, 200, { ok: true, id: deleted.id });
        return true;
      }
    }

    // 3. Memories CRUD
    if (method === 'GET' && pathname === '/api/assistant/memories') {
      const category = url?.searchParams?.get('category') || '';
      const q = url?.searchParams?.get('q') || '';
      const scope = url?.searchParams?.get('scope') || '';
      const roleId = url?.searchParams?.get('roleId') || '';
      const status = url?.searchParams?.get('status') || 'active';
      const includeGlobalRaw = String(url?.searchParams?.get('includeGlobal') || '').trim().toLowerCase();
      const includeGlobal = includeGlobalRaw === '1' || includeGlobalRaw === 'true' || includeGlobalRaw === 'yes';
      const limit = Number(url?.searchParams?.get('limit') || 100);
      const memories = listMemories(db, { category, q, scope, roleId, status, includeGlobal, limit });
      sendJson(res, 200, { ok: true, memories });
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/memories') {
      const body = await readJsonBody(req);
      const memory = createMemory(db, body);
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'create_memory',
        target: memory.id,
        detail: `${memory.scope}${memory.roleId ? `:${memory.roleId}` : ''}/${memory.category}: ${memory.content.slice(0, 60)}`,
      });
      sendJson(res, 201, { ok: true, memory });
      return true;
    }

    const memoryMatch = pathname.match(/^\/api\/assistant\/memories\/([^/]+)$/);
    if (memoryMatch) {
      const id = safeDecodeURIComponent(memoryMatch[1]);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const memory = updateMemory(db, id, body);
        db.addAudit?.({
          actor,
          module: 'proactive_assistant',
          action: 'update_memory',
          target: memory.id,
          detail: `scope=${memory.scope}${memory.roleId ? `:${memory.roleId}` : ''}, pinned=${memory.pinned}`,
        });
        sendJson(res, 200, { ok: true, memory });
        return true;
      }
      if (method === 'DELETE') {
        const deleted = deleteMemory(db, id);
        db.addAudit?.({
          actor,
          module: 'proactive_assistant',
          action: 'delete_memory',
          target: deleted.id,
          detail: 'Deleted memory',
        });
        sendJson(res, 200, { ok: true, id: deleted.id });
        return true;
      }
    }

    // 3b. Role Memory Profiles (Codex Two-Phase Consolidation)
    if (method === 'GET' && pathname === '/api/assistant/memory-profiles') {
      const roleId = String(url?.searchParams?.get('roleId') || '').trim();
      if (roleId) {
        const profile = getRoleMemoryProfile(db, roleId);
        sendJson(res, 200, { ok: true, profile, profiles: [profile] });
        return true;
      }
      const profiles = listRoleMemoryProfiles(db);
      sendJson(res, 200, { ok: true, profiles });
      return true;
    }

    const profileConsolidateMatch = pathname.match(/^\/api\/assistant\/memory-profiles\/([^/]+)\/consolidate$/);
    if (profileConsolidateMatch && method === 'POST') {
      const roleId = safeDecodeURIComponent(profileConsolidateMatch[1]);
      const body = await readJsonBody(req);
      const dryRun = Boolean(body.dryRun || body.preview);
      const approvedSummaryMd =
        typeof body.approvedSummaryMd === 'string' ? body.approvedSummaryMd : null;
      const result = await consolidateRoleMemorySummary(db, {
        roleId,
        force: Boolean(body.force),
        llmCaller,
        dryRun,
        approvedSummaryMd,
      });
      if (!dryRun) {
        db.addAudit?.({
          actor,
          module: 'proactive_assistant',
          action: 'consolidate_memory_profile',
          target: result.profile?.roleId || roleId,
          detail: `skipped=${Boolean(result.skipped)}, applied=${Boolean(result.applied)}, count=${result.profile?.sourceMemoryCount ?? 0}, model=${result.modelUsed || 'none'}`,
        });
      }
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    const profileMatch = pathname.match(/^\/api\/assistant\/memory-profiles\/([^/]+)$/);
    if (profileMatch && method === 'PUT') {
      const roleId = safeDecodeURIComponent(profileMatch[1]);
      const body = await readJsonBody(req);
      const profile = saveRoleMemoryProfile(db, roleId, {
        summaryMd: body.summaryMd !== undefined ? body.summaryMd : body.summary_md,
        locked: body.locked,
      });
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'save_memory_profile',
        target: profile.roleId,
        detail: `locked=${profile.locked}, len=${profile.summaryMd.length}`,
      });
      sendJson(res, 200, { ok: true, profile });
      return true;
    }

    // 4. Open Loops CRUD
    if (method === 'GET' && pathname === '/api/assistant/open-loops') {
      checkOverdueOpenLoops(db);
      const status = url?.searchParams?.get('status') || '';
      const openLoops = listOpenLoops(db, { status });
      sendJson(res, 200, { ok: true, openLoops });
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/open-loops') {
      const body = await readJsonBody(req);
      const openLoop = createOpenLoop(db, body);
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'create_open_loop',
        target: openLoop.id,
        detail: openLoop.title.slice(0, 80),
      });
      sendJson(res, 201, { ok: true, openLoop });
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/open-loops/clear') {
      const body = await readJsonBody(req);
      const result = clearOpenLoops(db, {
        resolution: body.resolution,
        triageLevel: body.triageLevel ?? body.triage_level ?? 'all',
        scope: body.scope || 'active',
      });
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'clear_open_loops',
        target: `${body.scope || 'active'}:${body.triageLevel ?? body.triage_level ?? 'all'}`,
        detail: `resolution=${body.resolution || 'default'}, cleared=${result.clearedCount}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    const loopMatch = pathname.match(/^\/api\/assistant\/open-loops\/([^/]+)$/);
    if (loopMatch) {
      const id = safeDecodeURIComponent(loopMatch[1]);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const openLoop = updateOpenLoop(db, id, body);
        db.addAudit?.({
          actor,
          module: 'proactive_assistant',
          action: 'update_open_loop',
          target: openLoop.id,
          detail: `status=${openLoop.status}`,
        });
        sendJson(res, 200, { ok: true, openLoop });
        return true;
      }
      if (method === 'DELETE') {
        const deleted = deleteOpenLoop(db, id);
        db.addAudit?.({
          actor,
          module: 'proactive_assistant',
          action: 'delete_open_loop',
          target: deleted.id,
          detail: 'Deleted open loop',
        });
        sendJson(res, 200, { ok: true, id: deleted.id });
        return true;
      }
    }

    // 5. Briefings
    if (method === 'GET' && pathname === '/api/assistant/briefing/latest') {
      const briefing = getLatestBriefing(db);
      sendJson(res, 200, { ok: true, briefing });
      return true;
    }

    if (method === 'GET' && pathname === '/api/assistant/briefings') {
      const limit = Number(url?.searchParams?.get('limit') || 20);
      const briefings = listBriefings(db, { limit });
      sendJson(res, 200, { ok: true, briefings });
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/briefing/generate') {
      const body = await readJsonBody(req);
      const briefing = await generateDailyBriefing(db, {
        kind: body.kind || 'manual',
        force: Boolean(body.force),
        gmailCaller,
        llmCaller,
      });
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'generate_briefing',
        target: briefing.id,
        detail: `${briefing.kind} (${briefing.status})`,
      });
      sendJson(res, 200, { ok: true, briefing });
      return true;
    }

    // 6. Proposals
    if (method === 'GET' && pathname === '/api/assistant/proposals') {
      const status = url?.searchParams?.get('status') || '';
      const limit = Number(url?.searchParams?.get('limit') || 50);
      const proposals = listProposals(db, { status, limit });
      sendJson(res, 200, { ok: true, proposals });
      return true;
    }

    const proposalDecideMatch = pathname.match(/^\/api\/assistant\/proposals\/([^/]+)\/decide$/);
    if (proposalDecideMatch && method === 'POST') {
      const id = safeDecodeURIComponent(proposalDecideMatch[1]);
      const body = await readJsonBody(req);
      const result = await decideProposal(db, id, {
        action: body.action,
        editedPayload: body.editedPayload ?? body.edited_payload ?? null,
        retry: Boolean(body.retry),
        actor,
        gmailCaller,
      });
      if (!result.ok) {
        sendJson(res, 502, {
          ok: false,
          error: result.error || '提案执行失败',
          proposal: result.proposal,
        });
        return true;
      }
      sendJson(res, 200, { ok: true, proposal: result.proposal });
      return true;
    }

    // 7. Proactive Config, Events, Auto-Fold & Manual Scan
    if (
      method === 'GET' &&
      (pathname === '/api/assistant/proactive/config' || pathname === '/api/proactive/settings')
    ) {
      const config = getProactiveConfig(db);
      const inDnd = isInDndWindow(config);
      sendJson(res, 200, {
        ok: true,
        config,
        inDndWindow: inDnd,
        engineState: !config.enabled ? 'disabled' : inDnd ? 'dnd_quiet' : 'active',
      });
      return true;
    }

    if (
      method === 'PUT' &&
      (pathname === '/api/assistant/proactive/config' || pathname === '/api/proactive/settings')
    ) {
      const body = await readJsonBody(req);
      const config = saveProactiveConfig(db, body);
      const inDnd = isInDndWindow(config);
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'update_config',
        target: 'assistant_proactive_config',
        detail: `enabled=${config.enabled}, policy=${config.triageModelPolicy}, dnd=${config.dndStart}-${config.dndEnd}, autoFold=${config.assistantAutoFoldEnabled}/${config.assistantAutoFoldDays}d`,
      });
      sendJson(res, 200, {
        ok: true,
        config,
        inDndWindow: inDnd,
        engineState: !config.enabled ? 'disabled' : inDnd ? 'dnd_quiet' : 'active',
      });
      return true;
    }

    if (
      method === 'POST' &&
      (pathname === '/api/assistant/proactive/auto-fold' || pathname === '/api/proactive/auto-fold')
    ) {
      const body = await readJsonBody(req);
      let daysOverride = null;
      if (body.days !== undefined && body.days !== null && body.days !== '') {
        const parsedDays = Number(body.days);
        if (!Number.isFinite(parsedDays)) {
          sendError(res, 400, 'days 参数须为有效数字（1 至 30 天）');
          return true;
        }
        daysOverride = Math.min(30, Math.max(1, Math.round(parsedDays)));
      }
      const result = await runAssistantAutoFold(db, {
        force: true,
        daysOverride,
        llmCaller,
      });
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'manual_auto_fold',
        target: 'assistant_rooms',
        detail: `days=${result.days}, rooms=${result.foldedRooms}, foldedDays=${result.foldedDays}, msgs=${result.foldedMessages}, mems=${result.memoriesExtracted}, skippedPending=${result.skippedPending}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    if (method === 'GET' && pathname === '/api/assistant/proactive/events') {
      const limit = Number(url?.searchParams?.get('limit') || 50);
      const source = url?.searchParams?.get('source') || '';
      const status = url?.searchParams?.get('status') || '';
      const events = listProactiveEvents(db, { limit, source, status });
      sendJson(res, 200, { ok: true, events });
      return true;
    }

    const runConcernMatch = pathname.match(/^\/api\/assistant\/(?:proactive\/)?concerns\/([^/]+)\/run$/);
    if (method === 'POST' && runConcernMatch) {
      const concernId = safeDecodeURIComponent(runConcernMatch[1]);
      const body = await readJsonBody(req);
      return await runSingleConcernScan(concernId, body);
    }

    if (method === 'POST' && pathname === '/api/assistant/proactive/scan') {
      const body = await readJsonBody(req);
      const requestedConcernId = String(body?.concernId || '').trim();
      if (requestedConcernId) {
        return await runSingleConcernScan(requestedConcernId, body);
      }
      const result = await runProactiveScan(db, {
        sources: Array.isArray(body.sources) ? body.sources : null,
        manual: true,
        gmailCaller,
        llmCaller,
        autonomousExecutor,
      });
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'manual_scan',
        target: 'proactive_engine',
        detail: `scanned=${result.scanned}, digest=${result.digestCount}, notified=${result.notifiedCount}, failed=${result.failedSources.join(',') || 'none'}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    // 8. Assistant Notification Center
    if (method === 'GET' && pathname === '/api/assistant/notifications') {
      const includeReadParam = url?.searchParams?.get('includeRead');
      const includeReadRaw = String(includeReadParam ?? '').trim().toLowerCase();
      const includeRead =
        includeReadParam === null || includeReadParam === undefined || includeReadRaw === ''
          ? true
          : !(includeReadRaw === '0' || includeReadRaw === 'false' || includeReadRaw === 'no');
      const includeResolvedRaw = String(url?.searchParams?.get('includeResolved') || '').trim().toLowerCase();
      const includeResolved =
        includeResolvedRaw === '1' || includeResolvedRaw === 'true' || includeResolvedRaw === 'yes';
      const limit = Number(url?.searchParams?.get('limit') || 60);
      const result = listAssistantNotifications(db, { includeRead, includeResolved, limit });
      sendJson(res, 200, result);
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/notifications/open-session') {
      const body = await readJsonBody(req);
      const result = openNotificationSession(db, body, actor);
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'open_notification_session',
        target: result.roomId,
        detail: `${String(body?.key || '')} (${result.created ? 'created' : 'reused'})`,
      });
      sendJson(res, 200, result);
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/notifications/fork-session') {
      const body = await readJsonBody(req);
      const result = forkNotificationSession(db, body, actor);
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'fork_notification_session',
        target: result.roomId,
        detail: `from=${String(body?.messageId || body?.key || 'card')}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/notifications/read') {
      const body = await readJsonBody(req);
      const result = markNotificationsRead(db, {
        key: body.key,
        all: Boolean(body.all),
        dismiss: Boolean(body.dismiss),
      });
      sendJson(res, 200, result);
      return true;
    }

    if (method === 'POST' && pathname === '/api/assistant/notifications/resolve') {
      const body = await readJsonBody(req);
      const result = resolveNotifications(db, {
        key: body.key,
        keys: Array.isArray(body.keys) ? body.keys : null,
        all: Boolean(body.all),
        triageLevel: body.triageLevel ?? body.triage_level ?? 'all',
        resolution: body.resolution || 'done',
      });
      db.addAudit?.({
        actor,
        module: 'proactive_assistant',
        action: 'resolve_notifications',
        target: body.all
          ? `all:${body.triageLevel ?? body.triage_level ?? 'all'}`
          : String(body.key || (Array.isArray(body.keys) ? body.keys.join(',') : '')).slice(0, 120),
        detail: `resolution=${body.resolution || 'done'}, affected=${result.affectedCount}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    // 9. Unified Inbox Workbench V2 (/api/inbox/*)
    if (method === 'GET' && pathname === '/api/inbox/feed') {
      const includeResolvedParam = url?.searchParams?.get('includeResolved');
      const includeResolvedRaw = String(includeResolvedParam ?? '').trim().toLowerCase();
      const includeResolved =
        includeResolvedParam === null || includeResolvedParam === undefined || includeResolvedRaw === ''
          ? true
          : !(includeResolvedRaw === '0' || includeResolvedRaw === 'false' || includeResolvedRaw === 'no');
      const limit = Number(url?.searchParams?.get('limit') || 100);
      const feed = buildUnifiedInboxFeed(db, { includeResolved, limit });
      sendJson(res, 200, feed);
      return true;
    }

    if (method === 'POST' && pathname === '/api/inbox/items/action') {
      const body = await readJsonBody(req);
      const result = await applyInboxItemAction(db, body, {
        gmailCaller,
        gmailCapabilities: proactiveOptions?.gmailCapabilities || null,
      });
      db.addAudit?.({
        actor,
        module: 'inbox_workbench',
        action: `inbox_item_${result.canonicalAction || result.action}`,
        target: result.keys.join(',').slice(0, 120),
        detail: `updated=${result.updatedCount}${result.archivedRoomIds?.length ? `, archived=${result.archivedRoomIds.join(',')}` : ''}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    const inboxItemActionMatch = pathname.match(/^\/api\/inbox\/items\/([^/]+)\/action$/);
    if (inboxItemActionMatch && method === 'POST') {
      const itemKey = safeDecodeURIComponent(inboxItemActionMatch[1]).trim();
      const body = await readJsonBody(req);
      const result = await applyInboxItemAction(
        db,
        {
          ...body,
          key: itemKey,
          keys: [itemKey],
        },
        {
          gmailCaller,
          gmailCapabilities: proactiveOptions?.gmailCapabilities || null,
        }
      );
      db.addAudit?.({
        actor,
        module: 'inbox_workbench',
        action: `inbox_item_${result.canonicalAction || result.action}`,
        target: itemKey.slice(0, 120),
        detail: `updated=${result.updatedCount}${result.archivedRoomIds?.length ? `, archived=${result.archivedRoomIds.join(',')}` : ''}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    const inboxAskMatch = pathname.match(/^\/api\/inbox\/items\/([^/]+)\/ask$/);
    if (inboxAskMatch && method === 'POST') {
      const itemKey = safeDecodeURIComponent(inboxAskMatch[1]).trim();
      const body = await readJsonBody(req);
      const result = await askInboxItem(db, itemKey, {
        prompt: body?.prompt ?? '',
        llmCaller,
        dsh,
      });
      db.addAudit?.({
        actor,
        module: 'inbox_workbench',
        action: 'inbox_item_ask',
        target: itemKey.slice(0, 120),
        detail: `model=${result.reply?.modelUsed || 'unknown'}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    const inboxInvestigateMatch = pathname.match(/^\/api\/inbox\/items\/([^/]+)\/investigate$/);
    if (inboxInvestigateMatch && method === 'POST') {
      const itemKey = safeDecodeURIComponent(inboxInvestigateMatch[1]).trim();
      const body = await readJsonBody(req);
      const result = await investigateInboxItem(db, itemKey, {
        prompt: body?.prompt ?? '',
        roleId: body?.roleId ?? 'researcher',
        modelOverride: body?.modelOverride ?? body?.model ?? '',
        dsh,
        ctx,
        actor,
      });
      db.addAudit?.({
        actor,
        module: 'inbox_workbench',
        action: 'inbox_item_investigate',
        target: `${itemKey.slice(0, 80)}->${result.roomId}`,
        detail: `subagent=${result.roomId}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    const inboxForkMatch = pathname.match(/^\/api\/inbox\/items\/([^/]+)\/(?:fork|open-chat)$/);
    if (inboxForkMatch && method === 'POST') {
      const itemKey = safeDecodeURIComponent(inboxForkMatch[1]).trim();
      const body = await readJsonBody(req);
      const result = forkInboxItemToSession(db, itemKey, {
        prompt: body?.prompt ?? '',
        actor,
      });
      db.addAudit?.({
        actor,
        module: 'inbox_workbench',
        action: pathname.endsWith('/open-chat') ? 'inbox_item_open_chat' : 'inbox_item_fork',
        target: `${itemKey.slice(0, 80)}->${result.roomId}`,
        detail: `carried=${result.carriedThreadCount}, todoId=${result.todoId || ''}, reused=${Boolean(result.reused)}`,
      });
      sendJson(res, 200, result);
      return true;
    }

    return false;
  } catch (err) {
    sendRouteError(res, err);
    return true;
  }
}
