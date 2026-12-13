/**
 * Kuro Hub Core Agent Harness — Native Steering Queue & Per-Tool Approval Gate
 *
 * Replaces coarse polling-based steering and task-wide stalls with:
 *   1. SteeringQueue: atomic drain between tool results or rounds directly into messages[].
 *   2. ApprovalGate: suspends a single high-risk tool call until approved/denied via UI API
 *      (with session-level allowlists, timeout safety, and AbortSignal cancellation).
 */

import { makeHarnessId } from './events.mjs';

export class SteeringQueue {
  constructor() {
    this._items = [];
  }

  push(note) {
    const text =
      typeof note === 'string' ? note.trim() : String(note?.text || '').trim();
    if (!text) return null;
    const item = {
      id: (typeof note === 'object' && note?.id) || makeHarnessId('steer'),
      text,
      userMsgId: (typeof note === 'object' && note?.userMsgId) || '',
      at: (typeof note === 'object' && note?.at) || new Date().toISOString(),
    };
    this._items.push(item);
    return item;
  }

  size() {
    return this._items.length;
  }

  hasPending() {
    return this._items.length > 0;
  }

  drain() {
    if (this._items.length === 0) return [];
    const batch = this._items.slice();
    this._items.length = 0;
    return batch;
  }
}

export function formatSteeringInjectionMessage(notes = [], { phase = 'after_tools' } = {}) {
  const valid = (Array.isArray(notes) ? notes : [])
    .map((n) => (typeof n === 'string' ? n.trim() : String(n?.text || '').trim()))
    .filter(Boolean);
  if (valid.length === 0) return '';
  const header =
    phase === 'after_tools'
      ? '[用户在你执行工具期间追加了以下新引导，请结合上述工具结果一并吸收并统一给出完整最终答复（同时覆盖原问题与最新引导，简洁自然，不要机械复述）]'
      : '[用户在你思考/作答期间追加了以下新引导，请直接吸收并统一给出完整最终答复（同时覆盖原问题与最新引导，简洁自然，不要机械复述）]';
  return `${header}\n${valid.map((t, i) => `${i + 1}. ${t}`).join('\n')}`;
}

export class ApprovalGate {
  constructor({ defaultTimeoutMs = 10 * 60 * 1000 } = {}) {
    this.defaultTimeoutMs = defaultTimeoutMs;
    this._pendingByMessage = new Map(); // messageId -> entry
    this._sessionAllowedTools = new Map(); // roomId -> Set<toolName | '*'>
  }

  isSessionPreApproved(roomId, toolName) {
    if (!roomId || !toolName) return false;
    const set = this._sessionAllowedTools.get(String(roomId));
    return Boolean(set && (set.has('*') || set.has(String(toolName))));
  }

  grantSessionTool(roomId, toolName) {
    if (!roomId) return;
    const key = String(roomId);
    if (!this._sessionAllowedTools.has(key)) {
      this._sessionAllowedTools.set(key, new Set());
    }
    this._sessionAllowedTools.get(key).add(String(toolName || '*'));
  }

  clearSessionGrants(roomId) {
    if (!roomId) return;
    this._sessionAllowedTools.delete(String(roomId));
  }

  hasPending(messageId) {
    return this._pendingByMessage.has(String(messageId || ''));
  }

  getPendingInfo(messageId) {
    const entry = this._pendingByMessage.get(String(messageId || ''));
    if (!entry) return null;
    return {
      approvalId: entry.approvalId,
      messageId: entry.messageId,
      roomId: entry.roomId,
      toolName: entry.toolName,
      toolLabel: entry.toolLabel,
      risk: entry.risk,
      summary: entry.summary,
      args: entry.args,
      createdAt: entry.createdAt,
    };
  }

  requestApproval({
    messageId,
    roomId = '',
    toolName = '',
    toolLabel = '',
    risk = 'high_risk',
    summary = '',
    args = {},
    timeoutMs = this.defaultTimeoutMs,
    signal = null,
  }) {
    const msgKey = String(messageId || makeHarnessId('msg'));
    if (this.isSessionPreApproved(roomId, toolName)) {
      return Promise.resolve({
        decision: 'approve',
        scope: 'session',
        preApproved: true,
        decidedBy: 'session_policy',
        decidedAt: new Date().toISOString(),
        note: '',
      });
    }

    if (signal?.aborted) {
      return Promise.resolve({
        decision: 'deny',
        scope: 'once',
        aborted: true,
        decidedBy: 'system',
        decidedAt: new Date().toISOString(),
        note: '任务已取消',
      });
    }

    return new Promise((resolve) => {
      const approvalId = makeHarnessId('apr');
      const createdAt = new Date().toISOString();
      let settled = false;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
        if (this._pendingByMessage.get(msgKey)?.approvalId === approvalId) {
          this._pendingByMessage.delete(msgKey);
        }
      };

      const finish = (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (result.decision === 'approve' && roomId) {
          if (result.scope === 'all') {
            this.grantSessionTool(roomId, '*');
          } else if (result.scope === 'session') {
            this.grantSessionTool(roomId, toolName);
          }
        }
        resolve(result);
      };

      const onAbort = () => {
        finish({
          decision: 'deny',
          scope: 'once',
          aborted: true,
          decidedBy: 'system',
          decidedAt: new Date().toISOString(),
          note: '任务已被中断取消',
        });
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer =
        Number.isFinite(timeoutMs) && timeoutMs > 0
          ? setTimeout(() => {
              finish({
                decision: 'deny',
                scope: 'once',
                timedOut: true,
                decidedBy: 'system',
                decidedAt: new Date().toISOString(),
                note: '等待人工审批超时，已自动拒绝',
              });
            }, timeoutMs)
          : null;
      timer?.unref?.();

      this._pendingByMessage.set(msgKey, {
        approvalId,
        messageId: msgKey,
        roomId,
        toolName,
        toolLabel: toolLabel || toolName,
        risk,
        summary,
        args,
        createdAt,
        finish,
      });
    });
  }

  resolve(messageId, { decision = 'deny', scope = 'once', note = '', decidedBy = 'admin' } = {}) {
    const entry = this._pendingByMessage.get(String(messageId || ''));
    if (!entry) return false;
    const normDecision = String(decision).toLowerCase() === 'approve' ? 'approve' : 'deny';
    const normScope = ['once', 'session', 'all'].includes(scope) ? scope : 'once';
    entry.finish({
      decision: normDecision,
      scope: normScope,
      note: String(note || '').slice(0, 500),
      decidedBy: String(decidedBy || 'admin'),
      decidedAt: new Date().toISOString(),
    });
    return true;
  }

  cancelAll(reason = 'system_shutdown') {
    for (const entry of Array.from(this._pendingByMessage.values())) {
      entry.finish({
        decision: 'deny',
        scope: 'once',
        aborted: true,
        decidedBy: 'system',
        decidedAt: new Date().toISOString(),
        note: reason,
      });
    }
    this._pendingByMessage.clear();
  }
}

export const defaultApprovalGate = new ApprovalGate();
