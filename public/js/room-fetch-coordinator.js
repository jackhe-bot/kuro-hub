/**
 * Per-room fetch coordinator for the Agent Chat message stream.
 *
 * - Single-flight **per room** (not global): fetching room B never waits for room A.
 * - Switching rooms aborts stale room requests via AbortController.
 * - Same-room calls while in flight are merged into one queued follow-up refetch.
 * - `finish()` is keyed by the slot's AbortSignal so an aborted/stale slot can never
 *   clobber a newer slot for the same room.
 * Pure ES module (no DOM) so it is unit-testable under node:test.
 */

export function isAbortError(err) {
  return Boolean(err) && (err.name === 'AbortError' || err.aborted === true);
}

export function mergeQueuedFetchOpts(prev, next = {}) {
  const silent = prev ? Boolean(prev.silent) && Boolean(next.silent) : Boolean(next.silent);
  const scrollBottom = Boolean(prev?.scrollBottom || next.scrollBottom);
  const markRead =
    next.markRead !== null && next.markRead !== undefined
      ? Boolean(next.markRead)
      : prev && prev.markRead !== undefined
        ? prev.markRead
        : null;
  return { silent, scrollBottom, markRead };
}

export function createRoomFetchCoordinator({ AbortControllerImpl = globalThis.AbortController } = {}) {
  const slots = new Map(); // roomId -> { controller, promise, queuedOpts }

  return {
    isInflight(roomId) {
      return slots.has(roomId);
    },
    get(roomId) {
      return slots.get(roomId) || null;
    },
    size() {
      return slots.size;
    },
    /** Merge opts into the in-flight slot's queued refetch. Returns false if no slot. */
    queue(roomId, opts) {
      const slot = slots.get(roomId);
      if (!slot) return false;
      slot.queuedOpts = mergeQueuedFetchOpts(slot.queuedOpts, opts);
      return true;
    },
    /** Abort & release every slot whose room is not `keepRoomId`. Returns abort count. */
    abortOthers(keepRoomId) {
      let n = 0;
      for (const [rid, slot] of slots) {
        if (rid === keepRoomId) continue;
        slots.delete(rid);
        slot.queuedOpts = null;
        try {
          slot.controller.abort();
        } catch {
          /* ignore */
        }
        n++;
      }
      return n;
    },
    abortAll() {
      return this.abortOthers(Symbol('none'));
    },
    /** Start `task(signal)` for `roomId`; registers the slot synchronously. */
    run(roomId, task) {
      const controller = new AbortControllerImpl();
      const slot = { controller, promise: null, queuedOpts: null };
      slots.set(roomId, slot);
      slot.promise = (async () => task(controller.signal))();
      return slot;
    },
    /**
     * Release the slot owning `signal` and return its queued follow-up opts (or null).
     * No-op (returns null) if a newer slot already replaced it.
     */
    finish(roomId, signal) {
      const slot = slots.get(roomId);
      if (!slot || slot.controller.signal !== signal) return null;
      slots.delete(roomId);
      return slot.queuedOpts || null;
    },
  };
}
