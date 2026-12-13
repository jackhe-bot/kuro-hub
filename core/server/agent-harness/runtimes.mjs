/**
 * Kuro Hub Core Agent Harness — Unified Runtime Registry & Pluggable Runtime Adapters
 *
 * Inverts the historical DSH-centric architecture:
 *   - `builtin_loop` is the first-class default AgentRuntime (full control, native streaming,
 *     per-tool approval, between-round steering, prompt-cache friendly context).
 *   - `dsh_worker` wraps native DSH as a pluggable heavy remote-execution runtime AND exposes
 *     `DSH_DELEGATE_TOOL_DEF` so the Built-in Loop can invoke DSH on demand as a tool
 *     (preferring SSE `/v1/tasks/:id/stream` when available, gracefully falling back to polling).
 *   - `local_acp` wraps the local warm ACP process pool under the same run/steer/abort contract.
 */

import { runAgentLoop } from './agent-loop.mjs';
import { HARNESS_EVENTS, makeHarnessId } from './events.mjs';

const TERMINAL_DSH_STATUSES = new Set([
  'completed',
  'failed',
  'error',
  'denied',
  'cancelled',
  'expired',
  'quota_limited',
  'timeout',
  'executor_unavailable',
]);

export const DSH_DELEGATE_TOOL_NAME = 'dsh_delegate';

export const DSH_DELEGATE_TOOL_DEF = Object.freeze({
  type: 'function',
  function: {
    name: DSH_DELEGATE_TOOL_NAME,
    description:
      '将需要宿主机 Shell、本地代码仓库读写、Git/CI 操作或长时间多步工程执行的工作委派给远程 DSH 重型执行器运行，并等待返回结构化执行结果。仅在需要真实宿主机/仓库操作且现有只读/会话工具无法完成时调用。',
    parameters: {
      type: 'object',
      properties: {
        role: {
          type: 'string',
          description: '目标执行角色（如 developer、operator、guardian、chief）',
        },
        prompt: {
          type: 'string',
          description: '清晰完整的执行指令，包含目标仓库/主机、验收标准与约束边界',
        },
        ttl: {
          type: 'integer',
          description: '任务超时秒数（默认 600，范围 60~3600）',
        },
      },
      required: ['prompt'],
    },
  },
});

export function isDshDelegateToolName(name) {
  return String(name || '').trim() === DSH_DELEGATE_TOOL_NAME;
}

/**
 * Consume a DSH task execution using SSE stream first when `dsh.streamTaskEvents` is supported,
 * seamlessly falling back to adaptive polling (`getTask` + `getTaskEvents`) otherwise.
 */
export async function consumeDshTaskExecution(
  dsh,
  taskId,
  {
    signal = null,
    pollIntervalsMs = [350, 600, 1000, 1600],
    maxWaitMs = 600_000,
    onEvent = null,
    onProgress = null,
  } = {}
) {
  const startedAt = Date.now();
  let lastSeq = 0;

  const emitProgress = (ev) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress(ev);
      } catch {
        // ignore listener errors
      }
    }
    if (typeof onEvent === 'function') {
      try {
        onEvent({
          id: makeHarnessId('ev'),
          type: HARNESS_EVENTS.SUBAGENT_UPDATE,
          at: new Date().toISOString(),
          runtime: 'dsh_worker',
          data: { taskId, ...ev },
        });
      } catch {
        // ignore
      }
    }
  };

  // Path 1: Native SSE stream if the DSH adapter/server supports streaming
  if (typeof dsh?.streamTaskEvents === 'function') {
    try {
      const streamResult = await dsh.streamTaskEvents(taskId, {
        signal,
        onEvent: (ev) => emitProgress(ev),
      });
      if (streamResult && typeof streamResult === 'object') {
        return {
          transport: 'sse',
          taskId,
          status: String(streamResult.status || 'completed'),
          answer: String(streamResult.answer || streamResult.result || streamResult.output || ''),
          raw: streamResult,
        };
      }
    } catch (sseErr) {
      if (signal?.aborted) throw sseErr;
      // Fall back transparently to adaptive polling if SSE endpoint is not enabled (e.g. 404/501)
    }
  }

  // Path 2: Adaptive backoff polling fallback
  let tick = 0;
  while (Date.now() - startedAt < maxWaitMs) {
    if (signal?.aborted) {
      if (typeof dsh?.cancelTask === 'function') {
        await dsh.cancelTask(taskId).catch(() => {});
      }
      return { transport: 'poll', taskId, status: 'cancelled', answer: '', aborted: true };
    }

    const [taskRes, eventsRes] = await Promise.allSettled([
      dsh.getTask(taskId),
      typeof dsh.getTaskEvents === 'function' ? dsh.getTaskEvents(taskId, lastSeq) : Promise.resolve([]),
    ]);

    if (eventsRes.status === 'fulfilled' && Array.isArray(eventsRes.value)) {
      for (const ev of eventsRes.value) {
        const seq = Number(ev?.seq ?? ev?.index ?? ev?.id);
        if (Number.isSafeInteger(seq) && seq > lastSeq) lastSeq = seq;
        emitProgress(ev);
      }
    }

    if (taskRes.status === 'fulfilled' && taskRes.value && typeof taskRes.value === 'object') {
      const taskData = taskRes.value;
      const status = String(taskData.status || 'running').toLowerCase();
      if (TERMINAL_DSH_STATUSES.has(status) || status === 'approval_required') {
        const answer = String(
          taskData.answer ||
            taskData.result?.answer ||
            taskData.result?.summary ||
            taskData.output ||
            taskData.error ||
            ''
        ).trim();
        return {
          transport: 'poll',
          taskId,
          status,
          answer,
          raw: taskData,
        };
      }
    }

    const delayMs = pollIntervalsMs[Math.min(tick, pollIntervalsMs.length - 1)];
    tick += 1;
    await new Promise((resolve) => {
      const t = setTimeout(resolve, delayMs);
      t.unref?.();
      if (signal) {
        const onAbort = () => {
          clearTimeout(t);
          resolve();
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  return {
    transport: 'poll',
    taskId,
    status: 'timeout',
    answer: `DSH 委派任务 ${taskId} 等待超时（>${Math.round(maxWaitMs / 1000)}s）`,
  };
}

/**
 * Execute `dsh_delegate` tool from inside the first-class Built-in Agent Loop.
 */
export async function executeDshDelegateTool(
  args = {},
  { dsh, defaultRole = 'developer', signal = null, onEvent = null, pollIntervalsMs } = {}
) {
  if (!dsh?.isLiveReady?.()) {
    return {
      ok: false,
      error: '远程 DSH 执行器当前未连接或未配置，无法执行宿主机委派任务。',
    };
  }
  const prompt = String(args?.prompt || '').trim();
  if (!prompt) {
    return { ok: false, error: 'dsh_delegate 缺少必填参数 prompt' };
  }
  const role = String(args?.role || defaultRole || 'developer').trim();
  const ttl = Math.max(60, Math.min(3600, Number(args?.ttl) || 600));

  const created = await dsh.createTask({ role, prompt, ttl });
  const taskId = String(
    created?.id || created?.task_id || created?.task?.id || created?.data?.id || ''
  ).trim();
  if (!taskId) {
    return { ok: false, error: 'DSH 未返回有效 task_id' };
  }

  if (typeof onEvent === 'function') {
    onEvent({
      id: makeHarnessId('ev'),
      type: HARNESS_EVENTS.SUBAGENT_SPAWN,
      at: new Date().toISOString(),
      runtime: 'dsh_worker',
      data: { taskId, role, promptPreview: prompt.slice(0, 120) },
    });
  }

  const outcome = await consumeDshTaskExecution(dsh, taskId, {
    signal,
    pollIntervalsMs,
    maxWaitMs: ttl * 1000,
    onEvent,
  });

  if (outcome.status === 'approval_required') {
    return {
      ok: false,
      taskId,
      status: outcome.status,
      transport: outcome.transport,
      requiresExternalApproval: true,
      summary: `DSH 任务 ${taskId} 触发高危操作审批，等待人工放行`,
      error: outcome.answer || `DSH 任务 ${taskId} 等待人工审批`,
    };
  }

  const ok = outcome.status === 'completed';
  return {
    ok,
    taskId,
    role,
    status: outcome.status,
    transport: outcome.transport,
    summary: ok
      ? `DSH (${role}) 已完成 (${outcome.transport})`
      : `DSH (${role}) 结束状态：${outcome.status}`,
    answer: outcome.answer,
    ...(ok ? {} : { error: outcome.answer || `DSH 任务失败 (${outcome.status})` }),
  };
}

/**
 * First-class Built-in Loop Runtime adapter.
 */
export function createBuiltinLoopRuntime() {
  return {
    id: 'builtin_loop',
    label: 'Built-in Agent Loop',
    priority: 100,
    capabilities: Object.freeze({
      streaming: true,
      nativeToolCalling: true,
      perToolApproval: true,
      betweenRoundSteering: true,
      promptCacheFriendly: true,
      offlineSelfContained: true,
    }),
    isAvailable: ({ modelCall }) => typeof modelCall === 'function',
    async run(options) {
      return runAgentLoop({ ...options, runtimeName: 'builtin_loop' });
    },
  };
}

/**
 * Pluggable DSH Remote Worker Runtime adapter.
 */
export function createDshWorkerRuntime({ dsh }) {
  return {
    id: 'dsh_worker',
    label: 'DSH Remote Worker',
    priority: 60,
    capabilities: Object.freeze({
      streaming: typeof dsh?.streamTaskEvents === 'function',
      nativeToolCalling: false,
      remoteHostExecution: true,
      teamOrchestration: true,
      offlineSelfContained: false,
    }),
    isAvailable: () => Boolean(dsh?.isLiveReady?.()),
    async run({ role = 'developer', prompt = '', ttl = 600, signal = null, onEvent = null, pollIntervalsMs }) {
      const res = await executeDshDelegateTool(
        { role, prompt, ttl },
        { dsh, defaultRole: role, signal, onEvent, pollIntervalsMs }
      );
      return {
        aborted: Boolean(signal?.aborted),
        result: {
          content: res.answer || res.error || '',
          status: res.status,
          taskId: res.taskId,
          transport: res.transport,
        },
        traces: [],
        roundsExecuted: 1,
        usage: null,
        latencyMs: 0,
      };
    },
    async steer(taskId, text) {
      if (!taskId || typeof dsh?.guideTask !== 'function') return { ok: false };
      await dsh.guideTask(taskId, text);
      return { ok: true };
    },
    async abort(taskId) {
      if (!taskId || typeof dsh?.cancelTask !== 'function') return { ok: false };
      await dsh.cancelTask(taskId);
      return { ok: true };
    },
  };
}

/**
 * Pluggable Local ACP Runtime adapter (wraps warm ACP client engine).
 */
export function createLocalAcpRuntime({ acpClient }) {
  return {
    id: 'local_acp',
    label: 'Local ACP Warm Pool',
    priority: 70,
    capabilities: Object.freeze({
      streaming: true,
      nativeToolCalling: true,
      localCliExecution: true,
      offlineSelfContained: true,
    }),
    isAvailable: () => Boolean(acpClient && typeof acpClient.executePrompt === 'function'),
    async run(options) {
      const res = await acpClient.executePrompt(options);
      return {
        aborted: Boolean(options?.signal?.aborted),
        result: res,
        traces: Array.isArray(res?.traces) ? res.traces : [],
        roundsExecuted: 1,
        usage: res?.usage || null,
        latencyMs: Number(res?.latencyMs || 0),
      };
    },
    async abort(sessionKey) {
      if (typeof acpClient?.cancelSession === 'function') {
        await acpClient.cancelSession(sessionKey);
        return { ok: true };
      }
      return { ok: false };
    },
  };
}

export function createRuntimeRegistry() {
  const runtimes = new Map();

  return {
    register(runtime) {
      if (!runtime || !runtime.id) {
        throw new Error('Runtime must have an id');
      }
      runtimes.set(runtime.id, runtime);
      return runtime;
    },
    unregister(id) {
      return runtimes.delete(String(id || ''));
    },
    get(id) {
      return runtimes.get(String(id || '')) || null;
    },
    list(ctx = {}) {
      return Array.from(runtimes.values())
        .map((rt) => ({
          id: rt.id,
          label: rt.label || rt.id,
          priority: Number(rt.priority || 0),
          available: typeof rt.isAvailable === 'function' ? Boolean(rt.isAvailable(ctx)) : true,
          capabilities: rt.capabilities || {},
        }))
        .sort((a, b) => b.priority - a.priority);
    },
    selectBest({ preferredId = '', requireHostExecution = false, ctx = {} } = {}) {
      if (preferredId && runtimes.has(preferredId)) {
        const pref = runtimes.get(preferredId);
        if (typeof pref.isAvailable !== 'function' || pref.isAvailable(ctx)) {
          return pref;
        }
      }
      const ordered = Array.from(runtimes.values()).sort(
        (a, b) => Number(b.priority || 0) - Number(a.priority || 0)
      );
      for (const rt of ordered) {
        const ok = typeof rt.isAvailable === 'function' ? Boolean(rt.isAvailable(ctx)) : true;
        if (!ok) continue;
        if (requireHostExecution && !rt.capabilities?.remoteHostExecution && !rt.capabilities?.localCliExecution) {
          continue;
        }
        return rt;
      }
      return null;
    },
  };
}
