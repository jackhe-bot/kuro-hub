/**
 * Kuro Hub Agent Chat — Modularized DSH Live Sync Pure Helpers
 *
 * Extracted from the monolithic `server/routes/agent-chat.mjs` to keep
 * polling backoff, event sequence extraction, and incremental event merging
 * independently testable and reusable.
 */

export const NON_TIGHT_POLL_DSH_STATUSES_SQL =
  "('completed', 'failed', 'error', 'denied', 'cancelled', 'expired', 'quota_limited', 'approval_required', 'waiting_approval', 'timeout', 'executor_unavailable')";

export function computeLiveDshSyncDelayMs({
  now = Date.now(),
  startedAt = 0,
  lastDeltaAt = 0,
} = {}) {
  const refAt = Math.max(Number(startedAt) || 0, Number(lastDeltaAt) || 0);
  const elapsed = refAt > 0 ? Math.max(0, now - refAt) : 0;
  if (elapsed < 6000) return 250;
  if (elapsed < 25000) return 450;
  return 800;
}

export function getDshEventSeq(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const raw = ev.seq ?? ev.index ?? ev.id;
  if (raw === undefined || raw === null || raw === '') return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

export function mergeDshTaskEvents(cached, deltaEvents, queriedAfter = 0) {
  const prevRaw = Array.isArray(cached?.rawEvents) ? cached.rawEvents : [];
  let nextLastSeq =
    Number.isSafeInteger(cached?.lastSeq) && cached.lastSeq >= 0 ? cached.lastSeq : 0;
  if (!Array.isArray(deltaEvents) || deltaEvents.length === 0) {
    return { lastSeq: nextLastSeq, rawEvents: prevRaw, hasDelta: false };
  }

  const deltaHasNumericSeq = deltaEvents.some((ev) => getDshEventSeq(ev) !== null);
  if (queriedAfter === 0 && !deltaHasNumericSeq) {
    return { lastSeq: 0, rawEvents: [...deltaEvents], hasDelta: true };
  }

  const merged = [...prevRaw];
  const seqToIdx = new Map();
  const nonSeqKeys = new Set();
  for (let i = 0; i < merged.length; i++) {
    const ev = merged[i];
    const seq = getDshEventSeq(ev);
    if (seq !== null) {
      seqToIdx.set(seq, i);
      if (seq > nextLastSeq) nextLastSeq = seq;
    } else if (ev && typeof ev === 'object') {
      nonSeqKeys.add(
        ev.id ? `id:${ev.id}` : `${ev.at ?? ''}|${ev.status ?? ''}|${ev.detail ?? ''}`
      );
    }
  }

  for (const ev of deltaEvents) {
    if (!ev || typeof ev !== 'object') continue;
    const seq = getDshEventSeq(ev);
    if (seq !== null) {
      if (seqToIdx.has(seq)) {
        merged[seqToIdx.get(seq)] = ev;
      } else {
        seqToIdx.set(seq, merged.length);
        merged.push(ev);
      }
      if (seq > nextLastSeq) nextLastSeq = seq;
    } else {
      const key = ev.id ? `id:${ev.id}` : `${ev.at ?? ''}|${ev.status ?? ''}|${ev.detail ?? ''}`;
      if (!nonSeqKeys.has(key)) {
        nonSeqKeys.add(key);
        merged.push(ev);
      }
    }
  }

  return { lastSeq: nextLastSeq, rawEvents: merged, hasDelta: true };
}
