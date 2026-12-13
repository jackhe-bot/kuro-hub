/**
 * Kuro Hub Core Agent Harness — Unified Typed Event Protocol
 *
 * All execution runtimes (Built-in Agent Loop, DSH Remote Worker, Local ACP)
 * emit events conforming to this canonical schema so persistence, SSE streaming,
 * trace rendering, steering, and approvals remain runtime-agnostic.
 */

import crypto from 'node:crypto';

export const HARNESS_EVENTS = Object.freeze({
  TURN_START: 'turn.start',
  THINKING_DELTA: 'thinking.delta',
  TEXT_DELTA: 'text.delta',
  STREAM_RESET: 'stream.reset',
  TOOL_CALL: 'tool.call',
  TOOL_APPROVAL_REQUIRED: 'tool.approval_required',
  TOOL_APPROVAL_RESOLVED: 'tool.approval_resolved',
  TOOL_RESULT: 'tool.result',
  STEERING_APPLIED: 'steering.applied',
  LOOP_GUARD_TRIGGERED: 'loop.guard_triggered',
  MODEL_HANDOFF: 'model.handoff',
  RUNTIME_FALLBACK: 'runtime.fallback',
  SUBAGENT_SPAWN: 'subagent.spawn',
  SUBAGENT_UPDATE: 'subagent.update',
  TURN_END: 'turn.end',
  TURN_ERROR: 'turn.error',
});

const VALID_EVENT_SET = new Set(Object.values(HARNESS_EVENTS));

export function makeHarnessId(prefix = 'hrn') {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function createHarnessEvent(type, payload = {}) {
  const safeType = VALID_EVENT_SET.has(type) ? type : HARNESS_EVENTS.TURN_ERROR;
  return {
    id: payload.id || makeHarnessId('ev'),
    type: safeType,
    at: payload.at || new Date().toISOString(),
    runtime: payload.runtime || 'builtin_loop',
    roomId: payload.roomId || '',
    messageId: payload.messageId || '',
    round: Number.isFinite(payload.round) ? payload.round : undefined,
    data: payload.data && typeof payload.data === 'object' ? payload.data : {},
  };
}

/**
 * Project a canonical harness event into the legacy `traces[]` item shape
 * consumed by existing Agent Chat UI & SQLite persistence.
 */
export function projectHarnessEventToTrace(event) {
  if (!event || typeof event !== 'object') return null;
  const d = event.data || {};
  const at = event.at || new Date().toISOString();

  switch (event.type) {
    case HARNESS_EVENTS.TOOL_RESULT:
      return {
        id: d.traceId || makeHarnessId('tr'),
        tool: String(d.toolName || 'tool'),
        name: String(d.toolLabel || d.toolName || 'tool'),
        status: d.ok ? 'ok' : 'error',
        elapsedMs: Number.isFinite(d.elapsedMs) ? d.elapsedMs : undefined,
        output: String(d.summary || (d.ok ? '执行完成' : d.error || '执行失败')).slice(0, 400),
        at,
      };
    case HARNESS_EVENTS.TOOL_APPROVAL_REQUIRED:
      return {
        id: makeHarnessId('tr'),
        tool: 'approval_gate',
        name: '工具执行审批',
        status: 'pending',
        output: `等待人工审批工具「${d.toolLabel || d.toolName || 'unknown'}」：${String(d.summary || '').slice(0, 200)}`,
        at,
      };
    case HARNESS_EVENTS.TOOL_APPROVAL_RESOLVED:
      return {
        id: makeHarnessId('tr'),
        tool: 'approval_decision',
        name: '审批决策',
        status: d.decision === 'approve' ? 'ok' : 'denied',
        output: `工具「${d.toolLabel || d.toolName || 'unknown'}」审批${d.decision === 'approve' ? '通过' : '拒绝'}（scope=${d.scope || 'once'}）`,
        at,
      };
    case HARNESS_EVENTS.STEERING_APPLIED:
      return {
        id: makeHarnessId('tr'),
        tool: 'steering',
        name: '中途纠偏',
        status: 'ok',
        output: `已即时吸收 ${Number(d.count || 1)} 条用户新引导：${String(d.latestText || '').slice(0, 140)}`,
        at,
      };
    case HARNESS_EVENTS.LOOP_GUARD_TRIGGERED:
      return {
        id: makeHarnessId('tr'),
        tool: 'loop_guard',
        name: '重复调用熔断',
        status: 'warn',
        output: `检测到连续 ${Number(d.repeatCount || 3)} 次重复调用 ${d.toolName || 'tool'}，已注入收敛引导`,
        at,
      };
    case HARNESS_EVENTS.MODEL_HANDOFF:
    case HARNESS_EVENTS.RUNTIME_FALLBACK:
      return {
        id: makeHarnessId('tr'),
        tool: 'model_switch',
        name: event.type === HARNESS_EVENTS.MODEL_HANDOFF ? '模型切流' : '运行时切换',
        status: 'ok',
        output: String(d.reason || `${d.from || ''} -> ${d.to || ''}`).slice(0, 240),
        at,
      };
    default:
      return null;
  }
}

export function createHarnessEventBus({ maxHistory = 120 } = {}) {
  const listeners = new Set();
  const history = [];

  return {
    on(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(type, payload = {}) {
      const ev = createHarnessEvent(type, payload);
      history.push(ev);
      if (history.length > maxHistory) {
        history.splice(0, history.length - maxHistory);
      }
      for (const fn of listeners) {
        try {
          fn(ev);
        } catch {
          // Never let a subscriber crash the agent loop
        }
      }
      return ev;
    },
    getHistory() {
      return [...history];
    },
    clear() {
      history.length = 0;
    },
  };
}
