/**
 * Kuro Hub Core Microkernel — Unified Periodic Job Scheduler
 *
 * Centralizes background interval timers with:
 * - Anti-reentrancy locking (skips overlapping ticks while a prior run is in-flight)
 * - Isolated sync/async error capture (one failing job never crashes the loop)
 * - Per-job telemetry (runCount, skipCount, errorCount, lastRunAt, lastDurationMs, lastError)
 * - Group-based lifecycle cleanup and manual trigger support
 *
 * Zero external dependencies (pure Node.js ESM).
 */

function nowIso() {
  return new Date().toISOString();
}

function formatError(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  return String(err.message || err);
}

/**
 * Create an isolated UnifiedScheduler instance.
 */
export function createUnifiedScheduler() {
  /** @type {Map<string, {
   *   id: string,
   *   group: string,
   *   intervalMs: number,
   *   handler: Function,
   *   unref: boolean,
   *   timer: ReturnType<typeof setInterval> | null,
   *   inFlight: boolean,
   *   runCount: number,
   *   skipCount: number,
   *   errorCount: number,
   *   lastRunAt: string | null,
   *   lastDurationMs: number | null,
   *   lastError: string | null,
   *   registeredAt: string,
   *   active: boolean
   * }>} */
  const jobs = new Map();

  async function executeEntry(entry) {
    if (!entry) {
      return { ok: false, skipped: false, error: 'Job entry not found' };
    }

    if (entry.inFlight) {
      entry.skipCount += 1;
      return {
        ok: true,
        id: entry.id,
        skipped: true,
        reason: 'in_flight',
      };
    }

    entry.inFlight = true;
    const startedAtMs = Date.now();
    entry.lastRunAt = nowIso();

    try {
      const result = await entry.handler();
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      entry.runCount += 1;
      entry.lastDurationMs = durationMs;
      entry.lastError = null;
      return {
        ok: true,
        id: entry.id,
        skipped: false,
        durationMs,
        result,
      };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const errMsg = formatError(err);
      entry.runCount += 1;
      entry.errorCount += 1;
      entry.lastDurationMs = durationMs;
      entry.lastError = errMsg;
      return {
        ok: false,
        id: entry.id,
        skipped: false,
        durationMs,
        error: errMsg,
      };
    } finally {
      entry.inFlight = false;
    }
  }

  function snapshotEntry(entry) {
    return {
      id: entry.id,
      group: entry.group,
      intervalMs: entry.intervalMs,
      inFlight: entry.inFlight,
      runCount: entry.runCount,
      skipCount: entry.skipCount,
      errorCount: entry.errorCount,
      lastRunAt: entry.lastRunAt,
      lastDurationMs: entry.lastDurationMs,
      lastError: entry.lastError,
      registeredAt: entry.registeredAt,
    };
  }

  /**
   * Register a periodic background job.
   * Re-registering an existing `id` cleanly replaces its prior timer.
   */
  function register({
    id,
    group = 'default',
    intervalMs,
    handler,
    runImmediately = false,
    unref = true,
  } = {}) {
    const cleanId = String(id ?? '').trim();
    if (!cleanId) {
      throw new Error('UnifiedScheduler.register requires a non-empty job id');
    }
    if (typeof handler !== 'function') {
      throw new Error(`UnifiedScheduler.register("${cleanId}") requires a handler function`);
    }
    const cleanInterval = Math.floor(Number(intervalMs));
    if (!Number.isFinite(cleanInterval) || cleanInterval <= 0) {
      throw new Error(`UnifiedScheduler.register("${cleanId}") requires a positive intervalMs`);
    }

    if (jobs.has(cleanId)) {
      unregister(cleanId);
    }

    const entry = {
      id: cleanId,
      group: String(group ?? 'default').trim() || 'default',
      intervalMs: cleanInterval,
      handler,
      unref: Boolean(unref),
      timer: null,
      inFlight: false,
      runCount: 0,
      skipCount: 0,
      errorCount: 0,
      lastRunAt: null,
      lastDurationMs: null,
      lastError: null,
      registeredAt: nowIso(),
      active: true,
    };

    const timer = setInterval(() => {
      if (!entry.active) return;
      executeEntry(entry).catch(() => {});
    }, cleanInterval);

    if (entry.unref && typeof timer.unref === 'function') {
      timer.unref();
    }
    entry.timer = timer;
    jobs.set(cleanId, entry);

    if (runImmediately) {
      executeEntry(entry).catch(() => {});
    }

    return snapshotEntry(entry);
  }

  /**
   * Stop and remove a single job by id.
   */
  function unregister(id) {
    const cleanId = String(id ?? '').trim();
    const entry = jobs.get(cleanId);
    if (!entry) return false;
    entry.active = false;
    if (entry.timer) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
    jobs.delete(cleanId);
    return true;
  }

  /**
   * Stop and remove all jobs belonging to `group`.
   */
  function unregisterGroup(group) {
    const cleanGroup = String(group ?? '').trim();
    if (!cleanGroup) return 0;
    let removed = 0;
    for (const [jobId, entry] of [...jobs.entries()]) {
      if (entry.group === cleanGroup) {
        if (unregister(jobId)) removed += 1;
      }
    }
    return removed;
  }

  /**
   * Trigger a registered job immediately (respecting anti-reentrancy lock).
   */
  async function triggerNow(id) {
    const cleanId = String(id ?? '').trim();
    const entry = jobs.get(cleanId);
    if (!entry) {
      return {
        ok: false,
        id: cleanId,
        skipped: false,
        missing: true,
        error: `Job "${cleanId}" is not registered`,
      };
    }
    return executeEntry(entry);
  }

  /**
   * Stop and clear all registered jobs.
   */
  function stopAll() {
    let stopped = 0;
    for (const jobId of [...jobs.keys()]) {
      if (unregister(jobId)) stopped += 1;
    }
    return stopped;
  }

  /**
   * Return an array of telemetry snapshots for all registered jobs.
   */
  function getSnapshot() {
    return [...jobs.values()].map(snapshotEntry);
  }

  return {
    register,
    unregister,
    unregisterGroup,
    triggerNow,
    stopAll,
    getSnapshot,
  };
}

export const defaultScheduler = createUnifiedScheduler();
