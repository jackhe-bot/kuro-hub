/**
 * Kuro Hub Core Agent Harness — First-Class Built-in Agent Loop Engine
 *
 * Upgrades the former 5-round gateway fast-chat loop into a full controllable harness:
 *   - Configurable deep round budget (default 24 rounds, up from 5)
 *   - Unified Tool Calling with UTF-8 head/tail output clipping
 *   - Consecutive identical tool-call loop guard (prevents runaway token burn)
 *   - Per-tool ApprovalGate suspension & resume without killing the turn
 *   - Native between-round & post-stream Steering injection directly into messages[]
 *   - Automatic HTTP 400 tool-unsupported fallback on round 0
 *   - Typed Harness Event emissions + cumulative usage accounting
 */

import crypto from 'node:crypto';
import { compactMessagesIfNeeded } from './compaction.mjs';
import { HARNESS_EVENTS, makeHarnessId, projectHarnessEventToTrace } from './events.mjs';
import { clipToolOutputForContext } from './prompt-cache.mjs';
import { formatSteeringInjectionMessage } from './steering-queue.mjs';
import { TOOL_CALL_NAME, TOOL_SEARCH_NAME, createDeferredToolRegistry } from './tool-search.mjs';

export const DEFAULT_MAX_LOOP_ROUNDS = 24;
export const DEFAULT_MAX_STEERING_FOLLOWUPS = 5;
export const DEFAULT_REPEAT_GUARD_LIMIT = 3;

function stableArgsSignature(toolName, args) {
  let serialized = '';
  try {
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      const sorted = {};
      for (const k of Object.keys(args).sort()) {
        sorted[k] = args[k];
      }
      serialized = JSON.stringify(sorted);
    } else {
      serialized = JSON.stringify(args ?? {});
    }
  } catch {
    serialized = String(args ?? '');
  }
  const digest = crypto.createHash('sha1').update(`${toolName}:${serialized}`).digest('hex');
  return `${toolName}:${digest.slice(0, 12)}`;
}

function parseToolCallArguments(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object') return rawArgs;
  if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

export function mergeUsageTotals(prev, next, fallbackModel = '') {
  if (!next || typeof next !== 'object') return prev || null;
  const p = prev || {};
  const promptTokens = Number(p.promptTokens || p.prompt_tokens || 0) + Number(next.promptTokens || next.prompt_tokens || 0);
  const completionTokens =
    Number(p.completionTokens || p.completion_tokens || 0) +
    Number(next.completionTokens || next.completion_tokens || 0);
  const totalTokens =
    Number(p.totalTokens || p.total_tokens || 0) +
    Number(next.totalTokens || next.total_tokens || 0) ||
    promptTokens + completionTokens;
  const cachedTokens =
    Number(p.cachedTokens || p.cached_tokens || 0) +
    Number(next.cachedTokens || next.cached_tokens || 0);
  return {
    ...p,
    ...next,
    model: next.model || p.model || fallbackModel,
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cachedTokens > 0 ? { cachedTokens } : {}),
  };
}

/**
 * Execute a full controllable Built-in Agent Loop.
 */
export async function runAgentLoop({
  roomId = '',
  messageId = '',
  runtimeName = 'builtin_loop',
  model = '',
  messages = [],
  tools = [],
  deferredTools = [],
  deferredToolThreshold = 20,
  mcpClient = null,
  hooks = null,
  compaction = null,
  modelCall,
  toolExecutor,
  checkCancelled = null,
  pullSteering = null,
  approvalGate = null,
  signal = null,
  maxRounds = DEFAULT_MAX_LOOP_ROUNDS,
  maxSteeringFollowups = DEFAULT_MAX_STEERING_FOLLOWUPS,
  repeatGuardLimit = DEFAULT_REPEAT_GUARD_LIMIT,
  maxToolOutputBytes = 12 * 1024,
  onEvent = null,
  onTrace = null,
  onStreamReset = null,
  onApprovalPending = null,
  onApprovalResolved = null,
  onSteeringApplied = null,
} = {}) {
  if (typeof modelCall !== 'function') {
    throw new Error('runAgentLoop requires a modelCall function');
  }

  const emit = (type, data = {}, round = undefined) => {
    const ev = {
      id: makeHarnessId('ev'),
      type,
      at: new Date().toISOString(),
      runtime: runtimeName,
      roomId,
      messageId,
      round,
      data,
    };
    if (typeof onEvent === 'function') {
      try {
        onEvent(ev);
      } catch {
        // ignore listener errors
      }
    }
    return ev;
  };

  const pushTrace = (trace) => {
    if (!trace) return;
    traces.push(trace);
    if (typeof onTrace === 'function') {
      try {
        onTrace(trace);
      } catch {
        // ignore trace persistence errors
      }
    }
  };

  const isAborted = async () => {
    if (signal?.aborted) return true;
    if (typeof checkCancelled === 'function') {
      return Boolean(await checkCancelled());
    }
    return false;
  };

  const roundMessages = Array.isArray(messages) ? [...messages] : [];
  const traces = [];
  const hardMaxRounds = Math.max(1, Math.min(60, Number(maxRounds) || DEFAULT_MAX_LOOP_ROUNDS));
  const repeatCap = Math.max(2, Number(repeatGuardLimit) || DEFAULT_REPEAT_GUARD_LIMIT);

  // Build deferred tool registry when MCP/extension tools are supplied
  let mcpToolDefs = [];
  if (mcpClient && typeof mcpClient.listAllTools === 'function') {
    try {
      const remoteList = await mcpClient.listAllTools();
      mcpToolDefs = remoteList.map((t) => t.openaiDef).filter(Boolean);
    } catch {
      mcpToolDefs = [];
    }
  }
  const allDeferred = [
    ...(Array.isArray(deferredTools) ? deferredTools : []),
    ...mcpToolDefs,
  ];
  const toolRegistry = createDeferredToolRegistry({
    coreTools: Array.isArray(tools) ? tools : [],
    deferredTools: allDeferred,
    deferredThreshold: deferredToolThreshold,
  });
  const activeModelTools = toolRegistry.getActiveModelTools();

  let attemptUseTools = activeModelTools.length > 0;
  let retriedWithoutTools = false;
  let steeringFollowupCount = 0;
  let cumulativeUsage = null;
  let cumulativeLatencyMs = 0;
  let lastSignature = '';
  let consecutiveRepeatCount = 0;
  let finalStepRes = null;
  let roundsExecuted = 0;

  emit(HARNESS_EVENTS.TURN_START, {
    model,
    toolCount: attemptUseTools ? tools.length : 0,
    maxRounds: hardMaxRounds,
  });

  for (let round = 0; round < hardMaxRounds; round++) {
    if (await isAborted()) {
      return {
        aborted: true,
        result: null,
        traces,
        roundsExecuted,
        usage: cumulativeUsage,
        latencyMs: cumulativeLatencyMs,
      };
    }

    const passToolsThisRound = attemptUseTools && round < hardMaxRounds - 1;
    if (compaction && compaction.enabled !== false) {
      const compRes = await compactMessagesIfNeeded(roundMessages, compaction);
      if (compRes.compacted) {
        roundMessages.splice(0, roundMessages.length, ...compRes.messages);
      }
    }
    let receivedTextChunk = false;
    let stepRes;

    try {
      stepRes = await modelCall({
        round,
        messages: roundMessages,
        tools: passToolsThisRound ? activeModelTools : [],
        passTools: passToolsThisRound,
        signal,
        markTextChunk: () => {
          receivedTextChunk = true;
        },
      });
    } catch (err) {
      if (await isAborted()) {
        return {
          aborted: true,
          result: null,
          traces,
          roundsExecuted,
          usage: cumulativeUsage,
          latencyMs: cumulativeLatencyMs,
        };
      }
      const status = Number(err?.statusCode || err?.status || 0);
      if (passToolsThisRound && !retriedWithoutTools && !receivedTextChunk && status === 400) {
        attemptUseTools = false;
        retriedWithoutTools = true;
        round -= 1;
        continue;
      }
      emit(HARNESS_EVENTS.TURN_ERROR, {
        error: err?.message || String(err),
        statusCode: status,
      }, round);
      throw err;
    }

    roundsExecuted += 1;
    cumulativeLatencyMs += Number(stepRes?.latencyMs || 0);
    cumulativeUsage = mergeUsageTotals(cumulativeUsage, stepRes?.usage, stepRes?.model || model);

    const toolCalls = Array.isArray(stepRes?.toolCalls)
      ? stepRes.toolCalls.filter((tc) => tc && (tc.function?.name || tc.name))
      : [];

    if (passToolsThisRound && toolCalls.length > 0 && typeof toolExecutor === 'function') {
      roundMessages.push({
        role: 'assistant',
        content: typeof stepRes.content === 'string' ? stepRes.content : '',
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        if (await isAborted()) {
          return {
            aborted: true,
            result: null,
            traces,
            roundsExecuted,
            usage: cumulativeUsage,
            latencyMs: cumulativeLatencyMs,
          };
        }

        let fnName = String(tc?.function?.name || tc?.name || '').trim();
        let parsedArgs = parseToolCallArguments(tc?.function?.arguments ?? tc?.arguments);
        const callId = String(tc?.id || makeHarnessId('tc'));

        // Handle built-in deferred tool_search directly
        if (fnName === TOOL_SEARCH_NAME) {
          const searchRes = toolRegistry.search(parsedArgs?.query || '', {
            limit: parsedArgs?.limit,
          });
          const traceEntry = {
            id: makeHarnessId('tr'),
            tool: TOOL_SEARCH_NAME,
            name: '工具按需检索',
            status: 'ok',
            output: `检索 "${String(parsedArgs?.query || '').slice(0, 40)}" 命中 ${searchRes.matchedCount}/${searchRes.totalCatalogTools} 个工具`,
            at: new Date().toISOString(),
          };
          pushTrace(traceEntry);
          roundMessages.push({
            role: 'tool',
            tool_call_id: callId,
            name: fnName,
            content: JSON.stringify(searchRes),
          });
          continue;
        }

        // Unwrap deferred tool_call proxy -> target tool name + arguments
        if (fnName === TOOL_CALL_NAME) {
          const targetName = String(parsedArgs?.name || '').trim();
          const targetArgs =
            parsedArgs?.arguments && typeof parsedArgs.arguments === 'object'
              ? parsedArgs.arguments
              : {};
          if (!targetName || !toolRegistry.hasTool(targetName)) {
            roundMessages.push({
              role: 'tool',
              tool_call_id: callId,
              name: fnName,
              content: JSON.stringify({
                ok: false,
                error: `未找到延迟加载工具: ${targetName || '(empty)'}，请先调用 tool_search 确认准确工具名。`,
              }),
            });
            continue;
          }
          fnName = targetName;
          parsedArgs = targetArgs;
        }

        emit(HARNESS_EVENTS.TOOL_CALL, { toolName: fnName, args: parsedArgs, callId }, round);

        // Consecutive identical tool call loop guard
        const sig = stableArgsSignature(fnName, parsedArgs);
        if (sig === lastSignature) {
          consecutiveRepeatCount += 1;
        } else {
          lastSignature = sig;
          consecutiveRepeatCount = 1;
        }

        if (consecutiveRepeatCount > repeatCap) {
          const guardEv = emit(
            HARNESS_EVENTS.LOOP_GUARD_TRIGGERED,
            { toolName: fnName, repeatCount: consecutiveRepeatCount },
            round
          );
          pushTrace(projectHarnessEventToTrace(guardEv));
          roundMessages.push({
            role: 'tool',
            tool_call_id: callId,
            name: fnName,
            content: JSON.stringify({
              ok: false,
              loopGuardTriggered: true,
              error: `检测到你连续 ${consecutiveRepeatCount} 次以相同参数调用工具 ${fnName}。请停止重复尝试，改用其他工具或直接基于已有信息向用户总结当前结果与阻塞原因。`,
            }),
          });
          continue;
        }

        // PreToolUse Hook Pipeline (defense-in-depth guard / argument mutation / dynamic approval escalation)
        let toolMeta =
          typeof toolExecutor.inspect === 'function'
            ? await toolExecutor.inspect(fnName, parsedArgs)
            : null;
        if (hooks && typeof hooks.runPreToolUse === 'function') {
          const preRes = await hooks.runPreToolUse({
            roomId,
            messageId,
            toolName: fnName,
            args: parsedArgs,
            requiresApproval: Boolean(toolMeta?.requiresApproval),
            approvalSummary: toolMeta?.summary || '',
            approvalRisk: toolMeta?.risk || '',
          });
          if (!preRes.allowed) {
            roundMessages.push({
              role: 'tool',
              tool_call_id: callId,
              name: fnName,
              content: JSON.stringify({
                ok: false,
                blockedByHook: preRes.deniedBy || 'pre_hook',
                error: preRes.reason || '工具调用被安全 Hook 拦截',
              }),
            });
            continue;
          }
          parsedArgs = preRes.args;
          if (preRes.requiresApproval) {
            toolMeta = {
              ...(toolMeta || {}),
              requiresApproval: true,
              risk: preRes.approvalRisk || toolMeta?.risk || 'high_risk',
              summary: preRes.approvalSummary || toolMeta?.summary || `执行受控工具 ${fnName}`,
            };
          }
        }

        if (
          toolMeta?.requiresApproval &&
          approvalGate &&
          !approvalGate.isSessionPreApproved(roomId, fnName)
        ) {
          const approvalPromise = approvalGate.requestApproval({
            messageId,
            roomId,
            toolName: fnName,
            toolLabel: toolMeta.label || fnName,
            risk: toolMeta.risk || 'high_risk',
            summary: toolMeta.summary || `执行高风险工具 ${fnName}`,
            args: parsedArgs,
            signal,
          });

          const approvalEv = emit(
            HARNESS_EVENTS.TOOL_APPROVAL_REQUIRED,
            {
              toolName: fnName,
              toolLabel: toolMeta.label || fnName,
              risk: toolMeta.risk || 'high_risk',
              summary: toolMeta.summary || `执行高风险工具 ${fnName}`,
              args: parsedArgs,
            },
            round
          );
          pushTrace(projectHarnessEventToTrace(approvalEv));
          if (typeof onApprovalPending === 'function') {
            await onApprovalPending({
              toolName: fnName,
              toolLabel: toolMeta.label || fnName,
              risk: toolMeta.risk || 'high_risk',
              summary: toolMeta.summary || `执行高风险工具 ${fnName}`,
              args: parsedArgs,
            });
          }

          const decisionRes = await approvalPromise;

          const resolvedEv = emit(
            HARNESS_EVENTS.TOOL_APPROVAL_RESOLVED,
            {
              toolName: fnName,
              toolLabel: toolMeta.label || fnName,
              decision: decisionRes.decision,
              scope: decisionRes.scope,
              note: decisionRes.note || '',
              decidedBy: decisionRes.decidedBy || '',
            },
            round
          );
          pushTrace(projectHarnessEventToTrace(resolvedEv));
          if (typeof onApprovalResolved === 'function') {
            await onApprovalResolved(decisionRes, {
              toolName: fnName,
              toolLabel: toolMeta.label || fnName,
            });
          }

          if (decisionRes.decision !== 'approve') {
            roundMessages.push({
              role: 'tool',
              tool_call_id: callId,
              name: fnName,
              content: JSON.stringify({
                ok: false,
                deniedByUser: true,
                error: `人工审批已拒绝执行工具 ${fnName}${decisionRes.note ? `（原因：${decisionRes.note}）` : ''}。请尊重用户决定，不要强行重试。`,
              }),
            });
            continue;
          }
        }

        const toolStartedAt = Date.now();
        let execOut;
        try {
          if (mcpClient && fnName.includes('__') && typeof mcpClient.callTool === 'function') {
            const mcpRes = await mcpClient.callTool(fnName, parsedArgs, { signal });
            execOut = {
              result: mcpRes,
              trace: {
                id: makeHarnessId('tr'),
                tool: fnName,
                name: `MCP:${mcpRes.serverId || fnName}`,
                status: mcpRes.ok ? 'ok' : 'error',
                elapsedMs: Math.max(0, Date.now() - toolStartedAt),
                output: mcpRes.ok
                  ? `外部 MCP ${fnName} 执行成功（${Math.max(0, Date.now() - toolStartedAt)}ms）`
                  : `外部 MCP ${fnName} 失败：${String(mcpRes.error || '').slice(0, 140)}`,
                at: new Date().toISOString(),
              },
            };
          } else {
            execOut = await toolExecutor({
              toolName: fnName,
              args: parsedArgs,
              callId,
              round,
              signal,
            });
          }
        } catch (toolErr) {
          execOut = {
            result: { ok: false, error: toolErr?.message || String(toolErr) },
            trace: {
              id: makeHarnessId('tr'),
              tool: fnName,
              name: fnName,
              status: 'error',
              elapsedMs: Math.max(0, Date.now() - toolStartedAt),
              output: `${fnName} 执行异常：${String(toolErr?.message || toolErr).slice(0, 180)}`,
              at: new Date().toISOString(),
            },
          };
        }

        const elapsedMs = Math.max(0, Date.now() - toolStartedAt);
        let toolResult = execOut && 'result' in execOut ? execOut.result : execOut;
        if (hooks && typeof hooks.runPostToolUse === 'function') {
          toolResult = await hooks.runPostToolUse({
            roomId,
            messageId,
            toolName: fnName,
            args: parsedArgs,
            result: toolResult,
            elapsedMs,
          });
        }
        const customTrace = execOut?.trace || null;

        const resEv = emit(
          HARNESS_EVENTS.TOOL_RESULT,
          {
            toolName: fnName,
            toolLabel: customTrace?.name || fnName,
            ok: Boolean(toolResult?.ok !== false),
            elapsedMs,
            summary: customTrace?.output || toolResult?.summary || '',
            error: toolResult?.error || '',
          },
          round
        );
        pushTrace(customTrace || projectHarnessEventToTrace(resEv));

        const clipped = clipToolOutputForContext(toolResult, { maxBytes: maxToolOutputBytes });
        roundMessages.push({
          role: 'tool',
          tool_call_id: callId,
          name: fnName,
          content: clipped.text,
        });
      }

      // Check for mid-flight steering notes that arrived during tool execution
      if (await isAborted()) {
        return {
          aborted: true,
          result: null,
          traces,
          roundsExecuted,
          usage: cumulativeUsage,
          latencyMs: cumulativeLatencyMs,
        };
      }
      if (typeof pullSteering === 'function') {
        const steerBatch = await pullSteering({ phase: 'after_tools', round });
        if (Array.isArray(steerBatch) && steerBatch.length > 0) {
          const latestText = String(steerBatch[steerBatch.length - 1]?.text || '').trim();
          const steerEv = emit(
            HARNESS_EVENTS.STEERING_APPLIED,
            { phase: 'after_tools', count: steerBatch.length, latestText },
            round
          );
          if (typeof onSteeringApplied === 'function') {
            await onSteeringApplied(steerBatch, { phase: 'after_tools', event: steerEv });
          }
          roundMessages.push({
            role: 'user',
            content: formatSteeringInjectionMessage(steerBatch, { phase: 'after_tools' }),
          });
        }
      }

      continue;
    }

    // No tool calls in this round -> check if steering arrived while model was streaming
    if (await isAborted()) {
      return {
        aborted: true,
        result: null,
        traces,
        roundsExecuted,
        usage: cumulativeUsage,
        latencyMs: cumulativeLatencyMs,
      };
    }

    if (
      typeof pullSteering === 'function' &&
      steeringFollowupCount < maxSteeringFollowups &&
      round + 1 < hardMaxRounds
    ) {
      const steerBatch = await pullSteering({ phase: 'after_response', round });
      if (Array.isArray(steerBatch) && steerBatch.length > 0) {
        steeringFollowupCount += 1;
        const latestText = String(steerBatch[steerBatch.length - 1]?.text || '').trim();
        const steerEv = emit(
          HARNESS_EVENTS.STEERING_APPLIED,
          { phase: 'after_response', count: steerBatch.length, latestText },
          round
        );
        emit(HARNESS_EVENTS.STREAM_RESET, { reason: 'steering_followup' }, round);
        if (typeof onStreamReset === 'function') {
          await onStreamReset({ reason: 'steering_followup', steerBatch });
        }
        if (typeof onSteeringApplied === 'function') {
          await onSteeringApplied(steerBatch, { phase: 'after_response', event: steerEv });
        }
        roundMessages.push(
          {
            role: 'assistant',
            content: String(stepRes?.content || '').trim() || '（前序初步思考）',
          },
          {
            role: 'user',
            content: formatSteeringInjectionMessage(steerBatch, { phase: 'after_response' }),
          }
        );
        continue;
      }
    }

    finalStepRes = {
      ...stepRes,
      latencyMs: cumulativeLatencyMs || Number(stepRes?.latencyMs || 0),
      usage: cumulativeUsage || stepRes?.usage || null,
      roundsExecuted,
    };
    break;
  }

  if (!finalStepRes) {
    const err = new Error(`模型工具调用循环达到上限（${hardMaxRounds} 轮）仍未产出最终回复`);
    emit(HARNESS_EVENTS.TURN_ERROR, { error: err.message });
    throw err;
  }

  emit(HARNESS_EVENTS.TURN_END, {
    model: finalStepRes.model || model,
    roundsExecuted,
    toolCount: traces.length,
    latencyMs: finalStepRes.latencyMs,
    usage: finalStepRes.usage,
  });

  return {
    aborted: false,
    result: finalStepRes,
    traces,
    roundsExecuted,
    usage: finalStepRes.usage,
    latencyMs: finalStepRes.latencyMs,
  };
}
