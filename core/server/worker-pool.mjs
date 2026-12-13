/**
 * Kuro Hub Core Microkernel — Zero-Dependency Worker Thread Pool
 *
 * Manages a fixed-size pool of `node:worker_threads` workers executing
 * CPU-intensive and read-only SQLite offload tasks via `worker-task-runner.mjs`.
 *
 * Features:
 * - Bounded pool size & queued FIFO dispatch
 * - Per-task timeout enforcement with automatic worker termination & respawn
 * - Automatic respawn on unexpected worker crash/exit
 * - Idle worker `unref()` so an idle pool never blocks clean process exit
 * - Telemetry snapshot (`getStats()`) and clean async `destroy()`
 *
 * Zero external dependencies (pure Node.js 24 ESM).
 */

import { Worker } from 'node:worker_threads';

const DEFAULT_WORKER_SCRIPT = new URL('./worker-task-runner.mjs', import.meta.url);

function reconstructError(errPayload) {
  const err = new Error(errPayload?.message || 'Worker task failed');
  if (errPayload?.name) err.name = errPayload.name;
  if (errPayload?.code) err.code = errPayload.code;
  return err;
}

/**
 * Create a WorkerPool backed by `node:worker_threads`.
 */
export function createWorkerPool({
  size = 2,
  taskTimeoutMs = 15000,
  workerScript = DEFAULT_WORKER_SCRIPT,
  maxQueueSize = 1000,
} = {}) {
  const poolSize = Math.max(1, Math.floor(Number(size) || 2));
  const defaultTimeoutMs = Math.max(10, Math.floor(Number(taskTimeoutMs) || 15000));
  const queueLimit = Math.max(1, Math.floor(Number(maxQueueSize) || 1000));

  let destroyed = false;
  let nextTaskId = 1;

  const stats = {
    completed: 0,
    failed: 0,
    timedOut: 0,
    crashes: 0,
    respawns: 0,
    totalDurationMs: 0,
  };

  /** @type {Array<{
   *   slotId: number,
   *   worker: Worker | null,
   *   busy: boolean,
   *   currentTask: null | {
   *     id: number,
   *     taskType: string,
   *     payload: any,
   *     timeoutMs: number,
   *     startedAt: number,
   *     resolve: Function,
   *     reject: Function,
   *     timer: ReturnType<typeof setTimeout> | null,
   *   }
   * }>} */
  const slots = [];

  /** @type {Array<{
   *   id: number,
   *   taskType: string,
   *   payload: any,
   *   timeoutMs: number,
   *   resolve: Function,
   *   reject: Function,
   * }>} */
  const queue = [];

  /** @type {Set<Promise<any>>} */
  const pendingTerminations = new Set();

  function trackTermination(worker) {
    if (!worker) return Promise.resolve();
    const p = worker.terminate().catch(() => {});
    pendingTerminations.add(p);
    p.finally(() => {
      pendingTerminations.delete(p);
    });
    return p;
  }

  function spawnSlotWorker(slot) {
    if (destroyed) return;
    const worker = new Worker(workerScript, {
      workerData: { slotId: slot.slotId },
    });

    slot.worker = worker;
    slot.busy = false;
    slot.currentTask = null;

    // Keep idle workers from blocking graceful process exit
    if (typeof worker.unref === 'function') {
      worker.unref();
    }

    worker.on('message', (msg) => {
      if (slot.worker !== worker) return;
      const task = slot.currentTask;
      if (!task || msg?.id !== task.id) return;

      if (task.timer) {
        clearTimeout(task.timer);
        task.timer = null;
      }

      const durationMs = Math.max(0, Date.now() - task.startedAt);
      slot.currentTask = null;
      slot.busy = false;
      if (typeof worker.unref === 'function') {
        worker.unref();
      }

      if (msg.ok) {
        stats.completed += 1;
        stats.totalDurationMs += durationMs;
        task.resolve(msg.result);
      } else {
        stats.failed += 1;
        task.reject(reconstructError(msg.error));
      }

      dispatchNext();
    });

    worker.on('error', (err) => {
      if (slot.worker !== worker) return;
      const task = slot.currentTask;
      if (task) {
        if (task.timer) {
          clearTimeout(task.timer);
          task.timer = null;
        }
        slot.currentTask = null;
        slot.busy = false;
        stats.failed += 1;
        stats.crashes += 1;
        task.reject(err instanceof Error ? err : new Error(String(err)));
      } else {
        stats.crashes += 1;
      }

      slot.worker = null;
      if (!destroyed) {
        stats.respawns += 1;
        spawnSlotWorker(slot);
        dispatchNext();
      }
    });

    worker.on('exit', (code) => {
      if (slot.worker !== worker) return;
      const task = slot.currentTask;
      if (task) {
        if (task.timer) {
          clearTimeout(task.timer);
          task.timer = null;
        }
        slot.currentTask = null;
        slot.busy = false;
        stats.failed += 1;
        stats.crashes += 1;
        const exitErr = new Error(`Worker exited unexpectedly with code ${code}`);
        exitErr.code = 'ERR_WORKER_EXIT';
        task.reject(exitErr);
      } else if (!destroyed && code !== 0) {
        stats.crashes += 1;
      }

      slot.worker = null;
      if (!destroyed) {
        stats.respawns += 1;
        spawnSlotWorker(slot);
        dispatchNext();
      }
    });
  }

  function dispatchNext() {
    if (destroyed || queue.length === 0) return;

    for (const slot of slots) {
      if (queue.length === 0) break;
      if (slot.busy || !slot.worker) continue;

      const next = queue.shift();
      const worker = slot.worker;
      slot.busy = true;

      const activeTask = {
        ...next,
        startedAt: Date.now(),
        timer: null,
      };
      slot.currentTask = activeTask;

      if (typeof worker.ref === 'function') {
        worker.ref();
      }

      activeTask.timer = setTimeout(() => {
        if (slot.worker !== worker || slot.currentTask !== activeTask) return;

        slot.currentTask = null;
        slot.busy = false;
        slot.worker = null;

        stats.timedOut += 1;
        stats.failed += 1;

        const timeoutErr = new Error(
          `Worker task "${activeTask.taskType}" timed out after ${activeTask.timeoutMs}ms`
        );
        timeoutErr.code = 'ETIMEDOUT';
        activeTask.reject(timeoutErr);

        trackTermination(worker);

        if (!destroyed) {
          stats.respawns += 1;
          spawnSlotWorker(slot);
          dispatchNext();
        }
      }, activeTask.timeoutMs);

      if (typeof activeTask.timer.unref === 'function') {
        activeTask.timer.unref();
      }

      try {
        worker.postMessage({
          id: activeTask.id,
          taskType: activeTask.taskType,
          payload: activeTask.payload,
        });
      } catch (err) {
        if (activeTask.timer) {
          clearTimeout(activeTask.timer);
          activeTask.timer = null;
        }
        slot.currentTask = null;
        slot.busy = false;
        if (typeof worker.unref === 'function') {
          worker.unref();
        }
        stats.failed += 1;
        activeTask.reject(err);
      }
    }
  }

  for (let i = 0; i < poolSize; i += 1) {
    const slot = {
      slotId: i + 1,
      worker: null,
      busy: false,
      currentTask: null,
    };
    slots.push(slot);
    spawnSlotWorker(slot);
  }

  /**
   * Offload a task to an available worker thread.
   */
  function exec(taskType, payload, opts = {}) {
    if (destroyed) {
      return Promise.reject(new Error('WorkerPool has been destroyed'));
    }
    const cleanType = String(taskType ?? '').trim();
    if (!cleanType) {
      return Promise.reject(new Error('WorkerPool.exec requires a non-empty taskType'));
    }
    if (queue.length >= queueLimit) {
      const err = new Error(`WorkerPool queue limit reached (${queueLimit})`);
      err.code = 'ERR_QUEUE_FULL';
      return Promise.reject(err);
    }

    const effectiveTimeoutMs = Math.max(
      10,
      Math.floor(Number(opts?.timeoutMs) || defaultTimeoutMs)
    );

    return new Promise((resolve, reject) => {
      queue.push({
        id: nextTaskId++,
        taskType: cleanType,
        payload,
        timeoutMs: effectiveTimeoutMs,
        resolve,
        reject,
      });
      dispatchNext();
    });
  }

  /**
   * Return current worker pool health and execution statistics.
   */
  function getStats() {
    let activeWorkers = 0;
    let busyWorkers = 0;
    for (const slot of slots) {
      if (slot.worker) {
        activeWorkers += 1;
        if (slot.busy) busyWorkers += 1;
      }
    }
    const idleWorkers = Math.max(0, activeWorkers - busyWorkers);
    return {
      size: poolSize,
      activeWorkers,
      busyWorkers,
      idleWorkers,
      queuedTasks: queue.length,
      completed: stats.completed,
      failed: stats.failed,
      timedOut: stats.timedOut,
      crashes: stats.crashes,
      respawns: stats.respawns,
      avgDurationMs:
        stats.completed > 0
          ? Math.round((stats.totalDurationMs / stats.completed) * 100) / 100
          : 0,
      destroyed,
    };
  }

  /**
   * Gracefully shut down all workers and reject any pending tasks.
   */
  async function destroy() {
    if (destroyed) return;
    destroyed = true;

    const destroyErr = new Error('WorkerPool destroyed');
    destroyErr.code = 'ERR_POOL_DESTROYED';

    while (queue.length > 0) {
      const queued = queue.shift();
      queued.reject(destroyErr);
    }

    const terminations = [];
    for (const slot of slots) {
      if (slot.currentTask) {
        if (slot.currentTask.timer) {
          clearTimeout(slot.currentTask.timer);
          slot.currentTask.timer = null;
        }
        const inFlight = slot.currentTask;
        slot.currentTask = null;
        slot.busy = false;
        inFlight.reject(destroyErr);
      }
      if (slot.worker) {
        const w = slot.worker;
        slot.worker = null;
        terminations.push(trackTermination(w));
      }
    }

    await Promise.allSettled([...terminations, ...pendingTerminations]);
  }

  return {
    exec,
    getStats,
    destroy,
  };
}
