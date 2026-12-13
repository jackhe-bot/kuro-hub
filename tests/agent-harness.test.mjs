import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ApprovalGate,
  DEFAULT_MAX_LOOP_ROUNDS,
  DSH_DELEGATE_TOOL_DEF,
  DSH_DELEGATE_TOOL_NAME,
  HARNESS_EVENTS,
  SteeringQueue,
  assembleCacheFriendlyMessages,
  clipToolOutputForContext,
  consumeDshTaskExecution,
  createBuiltinLoopRuntime,
  createDshWorkerRuntime,
  createHarnessEventBus,
  createLocalAcpRuntime,
  createRuntimeRegistry,
  executeDshDelegateTool,
  projectHarnessEventToTrace,
  runAgentLoop,
} from '../core/server/agent-harness/index.mjs';
import { getAgentHarnessRuntimeStatus } from '../server/routes/agent-chat.mjs';

test('1. Built-in Agent Loop supports deep multi-round execution (>5 rounds) with cumulative usage', async () => {
  assert.ok(DEFAULT_MAX_LOOP_ROUNDS >= 20, 'Default round cap should support deep autonomous loops');

  let callCount = 0;
  const executedTools = [];
  const events = [];

  const out = await runAgentLoop({
    roomId: 'room-test',
    messageId: 'msg-deep',
    model: 'test/model',
    messages: [{ role: 'user', content: '执行 7 步深度检查' }],
    tools: [{ type: 'function', function: { name: 'inspect_step' } }],
    onEvent: (ev) => events.push(ev),
    modelCall: async ({ round }) => {
      callCount += 1;
      if (round < 7) {
        return {
          content: '',
          latencyMs: 50,
          usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
          toolCalls: [
            {
              id: `tc-${round}`,
              function: { name: 'inspect_step', arguments: JSON.stringify({ step: round + 1 }) },
            },
          ],
        };
      }
      return {
        content: '7 步深度检查全部完成。',
        latencyMs: 60,
        usage: { promptTokens: 200, completionTokens: 40, totalTokens: 240 },
        toolCalls: [],
      };
    },
    toolExecutor: async ({ toolName, args }) => {
      executedTools.push(`${toolName}#${args.step}`);
      return { result: { ok: true, summary: `step ${args.step} ok` } };
    },
  });

  assert.equal(out.aborted, false);
  assert.equal(callCount, 8);
  assert.equal(out.roundsExecuted, 8);
  assert.equal(executedTools.length, 7);
  assert.equal(out.result.content, '7 步深度检查全部完成。');
  assert.equal(out.usage.totalTokens, 7 * 120 + 240);
  assert.ok(events.some((e) => e.type === HARNESS_EVENTS.TURN_START));
  assert.ok(events.some((e) => e.type === HARNESS_EVENTS.TURN_END));
});

test('2. Repeat loop guard stops identical tool-call spin loops without crashing the turn', async () => {
  let execCalls = 0;
  const guardEvents = [];

  const out = await runAgentLoop({
    model: 'test/loop-guard',
    messages: [{ role: 'user', content: '查日志' }],
    tools: [{ type: 'function', function: { name: 'read_log' } }],
    repeatGuardLimit: 2,
    onEvent: (ev) => {
      if (ev.type === HARNESS_EVENTS.LOOP_GUARD_TRIGGERED) guardEvents.push(ev);
    },
    modelCall: async ({ round, messages }) => {
      const lastMsg = messages[messages.length - 1];
      if (lastMsg?.role === 'tool' && String(lastMsg.content).includes('loopGuardTriggered')) {
        return { content: '已收到熔断提示，直接汇总当前结论。', toolCalls: [] };
      }
      return {
        content: '',
        toolCalls: [
          {
            id: `tc-${round}`,
            function: { name: 'read_log', arguments: JSON.stringify({ path: '/var/log/app.log' }) },
          },
        ],
      };
    },
    toolExecutor: async () => {
      execCalls += 1;
      return { result: { ok: true, data: 'same output' } };
    },
  });

  assert.equal(execCalls, 2);
  assert.equal(guardEvents.length, 1);
  assert.match(out.result.content, /汇总当前结论/);
});

test('3. Prompt-cache assembler keeps immutable prefix stable and clips oversized UTF-8 tool output cleanly', () => {
  const msgs1 = assembleCacheFriendlyMessages({
    staticSystemSections: ['你是 Kuro Hub 研发专家。', '系统安全铁律。'],
    dynamicContextSections: ['当前时间：2026-12-14 00:30:00'],
    historyTurns: [{ role: 'user', content: '上一轮问题' }],
    userMessage: { role: 'user', content: '本轮问题 A' },
  });
  const msgs2 = assembleCacheFriendlyMessages({
    staticSystemSections: ['你是 Kuro Hub 研发专家。', '系统安全铁律。'],
    dynamicContextSections: ['当前时间：2026-12-14 00:31:05'],
    historyTurns: [{ role: 'user', content: '上一轮问题' }],
    userMessage: { role: 'user', content: '本轮问题 B' },
  });

  // Prefix system message and older history remain byte-identical for KV cache hits
  assert.equal(msgs1[0].content, msgs2[0].content);
  assert.equal(msgs1[1].content, msgs2[1].content);
  assert.notEqual(msgs1[2].content, msgs2[2].content);

  const hugeChinese = '日志头部关键内容：' + '中文数据测试行\n'.repeat(2500) + '尾部致命异常: ECONNREFUSED';
  const clipped = clipToolOutputForContext(hugeChinese, { maxBytes: 2048 });
  assert.equal(clipped.clipped, true);
  assert.ok(clipped.finalBytes <= 2048);
  assert.ok(clipped.text.startsWith('日志头部关键内容：'));
  assert.ok(clipped.text.includes('尾部致命异常: ECONNREFUSED'));
  assert.ok(!clipped.text.includes('\uFFFD'));
});

test('4. Native SteeringQueue injects mid-flight user notes directly between tool rounds and post-response', async () => {
  const queue = new SteeringQueue();
  const seenUserInjections = [];

  const out = await runAgentLoop({
    model: 'test/steer',
    messages: [{ role: 'user', content: '先查状态' }],
    tools: [{ type: 'function', function: { name: 'check_status' } }],
    pullSteering: () => queue.drain(),
    modelCall: async ({ round, messages }) => {
      const injected = messages.filter(
        (m) => m.role === 'user' && String(m.content).includes('追加了以下新引导')
      );
      if (injected.length > seenUserInjections.length) {
        seenUserInjections.push(injected[injected.length - 1].content);
      }
      if (round === 0) {
        return {
          content: '',
          toolCalls: [{ id: 'tc-1', function: { name: 'check_status', arguments: '{}' } }],
        };
      }
      if (round === 1) {
        // User sends another steering note while assistant is finishing response
        queue.push({ text: '顺便把端口也列出来' });
        return { content: '初步答复', toolCalls: [] };
      }
      return { content: '最终答复（含状态与端口清单）', toolCalls: [] };
    },
    toolExecutor: async () => {
      queue.push({ text: '请用表格展示' });
      return { result: { ok: true, summary: 'all green' } };
    },
  });

  assert.equal(seenUserInjections.length, 2);
  assert.match(seenUserInjections[0], /请用表格展示/);
  assert.match(seenUserInjections[1], /顺便把端口也列出来/);
  assert.equal(out.result.content, '最终答复（含状态与端口清单）');
});

test('5. Per-tool ApprovalGate suspends single high-risk tool, resumes on approve/session-grant, and blocks on deny', async () => {
  const gate = new ApprovalGate();
  let dangerousExecCount = 0;

  const toolExec = async ({ toolName }) => {
    if (toolName === 'restart_vm') dangerousExecCount += 1;
    return { result: { ok: true, summary: `${toolName} done` } };
  };
  toolExec.inspect = (toolName) =>
    toolName === 'restart_vm'
      ? { requiresApproval: true, risk: 'high_risk', label: '重启虚拟机', summary: '重启 VM 101' }
      : null;

  // Case A: Approve with scope='session' -> executes and pre-approves subsequent call in same room
  const loopPromise = runAgentLoop({
    roomId: 'room-ops',
    messageId: 'msg-apr-1',
    model: 'test/apr',
    messages: [{ role: 'user', content: '重启 VM 101 两次' }],
    tools: [{ type: 'function', function: { name: 'restart_vm' } }],
    approvalGate: gate,
    onApprovalPending: () => {
      setTimeout(() => {
        assert.equal(gate.hasPending('msg-apr-1'), true);
        gate.resolve('msg-apr-1', { decision: 'approve', scope: 'session', decidedBy: 'jie' });
      }, 10);
    },
    modelCall: async ({ round }) => {
      if (round < 2) {
        return {
          content: '',
          toolCalls: [{ id: `tc-${round}`, function: { name: 'restart_vm', arguments: JSON.stringify({ step: round }) } }],
        };
      }
      return { content: '两次重启均已完成。', toolCalls: [] };
    },
    toolExecutor: toolExec,
  });

  const approvedOut = await loopPromise;
  assert.equal(dangerousExecCount, 2);
  assert.equal(approvedOut.result.content, '两次重启均已完成。');

  // Case B: Deny in a different room -> tool is NOT executed and model gets structured denial
  let deniedExec = false;
  const denyExec = async () => {
    deniedExec = true;
    return { result: { ok: true } };
  };
  denyExec.inspect = () => ({ requiresApproval: true, risk: 'high_risk', summary: '删除磁盘' });

  const denyOut = await runAgentLoop({
    roomId: 'room-deny',
    messageId: 'msg-apr-deny',
    model: 'test/apr',
    messages: [{ role: 'user', content: '删磁盘' }],
    tools: [{ type: 'function', function: { name: 'destroy_disk' } }],
    approvalGate: gate,
    onApprovalPending: () => {
      setTimeout(() => {
        gate.resolve('msg-apr-deny', { decision: 'deny', scope: 'once', note: '太危险了' });
      }, 10);
    },
    modelCall: async ({ round, messages }) => {
      if (round === 0) {
        return {
          content: '',
          toolCalls: [{ id: 'tc-deny', function: { name: 'destroy_disk', arguments: '{}' } }],
        };
      }
      const lastToolMsg = messages[messages.length - 1];
      assert.match(lastToolMsg.content, /deniedByUser/);
      assert.match(lastToolMsg.content, /太危险了/);
      return { content: '明白，已取消删除操作。', toolCalls: [] };
    },
    toolExecutor: denyExec,
  });

  assert.equal(deniedExec, false);
  assert.equal(denyOut.result.content, '明白，已取消删除操作。');
});

test('6. DSH delegate works as a first-class tool (SSE preferred + adaptive poll fallback) & RuntimeRegistry prioritizes builtin_loop', async () => {
  // 6a. SSE transport preferred when adapter implements streamTaskEvents
  const sseDsh = {
    isLiveReady: () => true,
    createTask: async () => ({ id: 'task-sse-1' }),
    streamTaskEvents: async (tid, { onEvent }) => {
      onEvent({ status: 'running', detail: 'running tests' });
      return { status: 'completed', answer: `SSE 完成 ${tid}` };
    },
    getTask: async () => {
      throw new Error('Should not poll when SSE succeeds');
    },
  };
  const sseRes = await executeDshDelegateTool(
    { role: 'developer', prompt: '跑单测' },
    { dsh: sseDsh }
  );
  assert.equal(sseRes.ok, true);
  assert.equal(sseRes.transport, 'sse');
  assert.equal(sseRes.answer, 'SSE 完成 task-sse-1');

  // 6b. Automatic fallback to polling when SSE is unavailable
  let pollTicks = 0;
  const pollDsh = {
    isLiveReady: () => true,
    createTask: async () => ({ id: 'task-poll-2' }),
    getTask: async () => {
      pollTicks += 1;
      return pollTicks < 2
        ? { status: 'running' }
        : { status: 'completed', answer: '轮询兜底完成' };
    },
    getTaskEvents: async () => [{ seq: pollTicks, detail: `tick-${pollTicks}` }],
  };
  const pollRes = await consumeDshTaskExecution(pollDsh, 'task-poll-2', {
    pollIntervalsMs: [5, 5],
  });
  assert.equal(pollRes.transport, 'poll');
  assert.equal(pollRes.status, 'completed');
  assert.equal(pollRes.answer, '轮询兜底完成');
  assert.equal(pollTicks, 2);

  // 6c. RuntimeRegistry puts builtin_loop first, while keeping dsh_worker & local_acp pluggable
  const reg = createRuntimeRegistry();
  reg.register(createDshWorkerRuntime({ dsh: pollDsh }));
  reg.register(createLocalAcpRuntime({ acpClient: { executePrompt: async () => ({ content: 'ok' }) } }));
  reg.register(createBuiltinLoopRuntime());

  const best = reg.selectBest({ ctx: { modelCall: () => {} } });
  assert.equal(best.id, 'builtin_loop');
  const hostBest = reg.selectBest({ requireHostExecution: true, ctx: { modelCall: () => {} } });
  assert.equal(hostBest.id, 'local_acp');

  // 6d. Verify agent-chat integration export & event bus projection
  const status = getAgentHarnessRuntimeStatus({ dsh: pollDsh });
  assert.equal(status.primaryRuntime, 'builtin_loop');
  assert.equal(status.runtimes[0].id, 'builtin_loop');
  assert.equal(DSH_DELEGATE_TOOL_DEF.function.name, DSH_DELEGATE_TOOL_NAME);

  const bus = createHarnessEventBus();
  const ev = bus.emit(HARNESS_EVENTS.TOOL_RESULT, {
    data: { toolName: 'hub_status', ok: true, summary: 'healthy', elapsedMs: 12 },
  });
  const trace = projectHarnessEventToTrace(ev);
  assert.equal(trace.tool, 'hub_status');
  assert.equal(trace.status, 'ok');
});
