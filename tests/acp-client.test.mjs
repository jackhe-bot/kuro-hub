import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AcpDispatchUncertainError,
  AcpPoolManager,
  clipTextUtf8,
  parseRelaxedJsonObject,
  selectAcpTier,
} from '../server/adapters/acp-client.mjs';

const MOCK_ACP_SCRIPT = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let currentModel = 'gemini-4-neon';
let currentThought = 'medium';
let setConfigCount = 0;
let activeTimer = null;
let activePromptId = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { agentCapabilities: { sessionCapabilities: { resume: true } } },
    });
    return;
  }
  if (msg.method === 'session/new' || msg.method === 'session/resume') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: msg.params.sessionId || 'sess-mock-001',
        configOptions: [
          { id: 'model', currentValue: currentModel, options: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'] },
          { id: 'thought_level', currentValue: currentThought, options: ['low', 'medium', 'high'] },
        ],
      },
    });
    return;
  }
  if (msg.method === 'session/set_config_option') {
    setConfigCount += 1;
    if (msg.params.configId === 'model') currentModel = msg.params.value;
    if (msg.params.configId === 'thought_level') currentThought = msg.params.value;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        configOptions: [
          { id: 'model', currentValue: currentModel },
          { id: 'thought_level', currentValue: currentThought },
        ],
      },
    });
    return;
  }
  if (msg.method === 'session/cancel') {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
      send({ jsonrpc: '2.0', id: activePromptId, result: { stopReason: 'cancelled' } });
      activePromptId = null;
    }
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = msg.params.prompt?.[0]?.text || '';
    if (text.includes('__CRASH_AFTER_DISPATCH__')) {
      process.stderr.write('simulated crash after prompt dispatch\\n');
      process.exit(2);
    }
    if (text.includes('__SLOW_CANCEL__')) {
      activePromptId = msg.id;
      send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'thinking slowly...' } } } });
      activeTimer = setTimeout(() => {
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        activeTimer = null;
      }, 5000);
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'plan step' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tc1', title: 'pve.metrics', status: 'running', rawInput: { node: 'pve-01' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed', rawOutput: { mem: 74 } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'echo:' + text + '|cfgCalls=' + setConfigCount } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`;

test('clipTextUtf8 preserves head and tail within byte budget & parseRelaxedJsonObject repairs stray braces', () => {
  const big = 'HEAD_MARKER_' + '中'.repeat(1200) + '_TAIL_MARKER';
  const clipped = clipTextUtf8(big, 300);
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 300);
  assert.ok(clipped.startsWith('HEAD_MARKER_'));
  assert.ok(clipped.endsWith('_TAIL_MARKER'));

  const repaired = parseRelaxedJsonObject('```json\n{"ok":true,"count":2}}}\n```');
  assert.deepEqual(repaired, { ok: true, count: 2 });

  assert.equal(selectAcpTier('hi', { isAuxTask: true }).thoughtLevel, 'low');
  assert.equal(selectAcpTier('请做一次完整的系统架构与根因深度分析').tier, 'deep');

  // Chief / 主助理小黑 floor: never drops below gemini-4-neon + high even on short greetings
  const chiefShort = selectAcpTier('你好', { roleId: 'chief' });
  assert.equal(chiefShort.tier, 'default');
  assert.equal(chiefShort.model, 'gemini-4-neon');
  assert.equal(chiefShort.thoughtLevel, 'high');

  const chiefDeep = selectAcpTier('请做一次完整的系统架构与根因深度分析', { roleId: 'chief' });
  assert.equal(chiefDeep.tier, 'deep');
  assert.equal(chiefDeep.model, 'gemini-4-carbon');
  assert.equal(chiefDeep.thoughtLevel, 'high');

  const chiefAux = selectAcpTier('你好', { isAuxTask: true, roleId: 'chief' });
  assert.equal(chiefAux.tier, 'fast');
  assert.equal(chiefAux.model, 'gemini-4-hydrogen');
  assert.equal(chiefAux.thoughtLevel, 'low');
});

test('AcpPoolManager: sessionPool reuse, incremental delta, skip redundant config RPC, xhigh downgrade, cancel & dispatch fence', async () => {
  const pool = new AcpPoolManager({ sessionPoolMax: 4, warmPoolMax: 2, idleTtlMs: 30_000 });
  const command = process.execPath;
  const args = ['-e', MOCK_ACP_SCRIPT];

  try {
    // Turn 1: fresh wire, same model & medium thought -> 0 redundant set_config_option calls!
    const chunks = [];
    const r1 = await pool.runPrompt({
      sessionKey: 'room-1:dev',
      command,
      args,
      model: 'gemini-4-neon',
      thoughtLevel: 'medium',
      fullPrompt: 'FULL_TURN_1',
      deltaPrompt: 'DELTA_1',
      prefixHash: 'hash-1',
      onChunk: (c) => chunks.push(c),
    });
    assert.equal(r1.wireSource, 'fresh');
    assert.equal(r1.usedIncrementalDelta, false);
    assert.equal(r1.traces.length, 1);
    assert.equal(r1.traces[0].status, 'ok');
    assert.equal(r1.thinkingText, 'plan step');
    assert.match(r1.text, /echo:FULL_TURN_1\|cfgCalls=0/);
    assert.equal(chunks.join(''), r1.text);
    assert.equal(pool.getStats().sessionPoolSize, 1);

    // Turn 2: reuses exact warm session wire + sends incremental delta only + auto-downgrades xhigh -> high
    const savedHash = pool.sessionState.get('room-1:dev').prefixHash;
    const r2 = await pool.runPrompt({
      sessionKey: 'room-1:dev',
      command,
      args,
      model: 'gemini-4-neon',
      thoughtLevel: 'xhigh',
      fullPrompt: 'FULL_SHOULD_NOT_SEND',
      deltaPrompt: 'ONLY_DELTA_2',
      prefixHash: savedHash,
    });
    assert.equal(r2.wireSource, 'session_pool');
    assert.equal(r2.usedIncrementalDelta, true);
    assert.equal(r2.confirmedThoughtLevel, 'high');
    assert.match(r2.text, /echo:ONLY_DELTA_2/);
    assert.equal(pool.getStats().deltaHits, 1);

    // Turn 3: Graceful `session/cancel` interrupts cleanly AND keeps wire alive in pool!
    const slowPromise = pool.runPrompt({
      runId: 'run-slow-cancel',
      sessionKey: 'room-1:dev',
      command,
      args,
      fullPrompt: '__SLOW_CANCEL__',
    });
    await new Promise((r) => setTimeout(r, 150));
    const cancelRes = await pool.cancelRun('run-slow-cancel', 2000);
    assert.equal(cancelRes.cancelled, true);
    assert.equal(cancelRes.method, 'session_cancel');
    const r3 = await slowPromise;
    assert.equal(r3.stopReason, 'cancelled');
    assert.equal(pool.getStats().sessionPoolSize, 1);

    // Turn 4: Crash AFTER `session/prompt` triggers AcpDispatchUncertainError (no silent replay)
    await assert.rejects(
      () =>
        pool.runPrompt({
          sessionKey: 'room-crash',
          command,
          args,
          fullPrompt: '__CRASH_AFTER_DISPATCH__',
        }),
      (err) => err instanceof AcpDispatchUncertainError && err.dispatchOutcomeUnknown === true
    );
  } finally {
    await pool.shutdown();
  }
});

test('AcpPoolManager: default idleTtlMs is 15 minutes (900_000ms) and prewarm + auto-replenish hits warm_pool_session with 0 init/session RPCs', async () => {
  const defaultPool = new AcpPoolManager();
  assert.equal(defaultPool.idleTtlMs, 900_000);
  assert.equal(defaultPool.enableAutoReplenish, true);
  await defaultPool.shutdown();

  const TRACKING_ACP_SCRIPT = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const rpcLog = [];
    let sessionSeq = 0;
    function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      rpcLog.push(msg.method);
      if (msg.method === 'initialize') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { agentCapabilities: { sessionCapabilities: { resume: true, load: true } } },
        });
      }
      if (msg.method === 'session/new') {
        sessionSeq += 1;
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: 'prewarm-sess-' + process.pid + '-' + sessionSeq,
            configOptions: [
              { id: 'model', currentValue: 'gemini-4-neon', options: ['gemini-4-neon'] },
              { id: 'thought_level', currentValue: 'medium', options: ['low', 'medium', 'high'] },
            ],
          },
        });
      }
      if (msg.method === 'session/prompt') {
        const snapshot = rpcLog.join(',');
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'rpcs=' + snapshot } } },
        });
        return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  const pool = new AcpPoolManager({ sessionPoolMax: 4, warmPoolMax: 2, enableAutoReplenish: true });
  const command = process.execPath;
  const args = ['-e', TRACKING_ACP_SCRIPT];

  try {
    // Concurrent prewarm calls deduplicate and never exceed count=1
    const [pw1, pw2] = await Promise.all([
      pool.prewarm({ command, args, count: 1, precreateSession: true }),
      pool.prewarm({ command, args, count: 1, precreateSession: true }),
    ]);
    assert.equal(pw1.failed, 0);
    assert.equal(pw2.failed, 0);
    assert.equal(pool.getStats().warmPoolSize, 1);

    // First runPrompt consumes prewarmed wire with pre-created session (0 initialize + 0 session/new during prompt!)
    const r1 = await pool.runPrompt({
      sessionKey: 'room-warm-1:dev',
      command,
      args,
      model: 'gemini-4-neon',
      thoughtLevel: 'medium',
      fullPrompt: 'HELLO_WARM_1',
    });
    assert.equal(r1.wireSource, 'warm_pool_session');
    assert.equal(r1.recoveryMethod, 'prewarmed');
    assert.equal(r1.text, 'rpcs=initialize,session/new,session/prompt');
    assert.equal(typeof r1.timings.totalMs, 'number');
    assert.equal(typeof r1.timings.spawnInitMs, 'number');
    assert.equal(typeof r1.timings.sessionMs, 'number');
    assert.equal(typeof r1.timings.configMs, 'number');
    assert.equal(typeof r1.timings.ttftMs, 'number');
    assert.equal(typeof r1.timings.promptMs, 'number');

    // Wait for background auto-replenishment to spawn a fresh spare wire
    const waitStart = Date.now();
    while (pool.getStats().warmPoolSize < 1 && Date.now() - waitStart < 5000) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(pool.getStats().warmPoolSize, 1);

    // Second runPrompt for a brand-new sessionKey ALSO hits warm_pool_session!
    const r2 = await pool.runPrompt({
      sessionKey: 'room-warm-2:dev',
      command,
      args,
      model: 'gemini-4-neon',
      thoughtLevel: 'medium',
      fullPrompt: 'HELLO_WARM_2',
    });
    assert.equal(r2.wireSource, 'warm_pool_session');
    assert.equal(r2.recoveryMethod, 'prewarmed');
    assert.notEqual(r2.sessionId, r1.sessionId);

    const stats = pool.getStats();
    assert.equal(stats.hits.warmPoolSession, 2);
    assert.equal(stats.recovery.prewarmed, 2);
    assert.equal(stats.hits.fresh, 0);

    // Graceful handling of failed prewarm (never throws unhandled rejection)
    const badRes = await pool.prewarm({
      command: process.execPath,
      args: ['-e', 'process.exit(1)'],
      count: 1,
      timeoutMs: 2000,
    });
    assert.equal(badRes.warmed, 0);
    assert.equal(badRes.failed, 1);
    assert.equal(badRes.poolSize, 0);
  } finally {
    await pool.shutdown();
  }
});

test('AcpPoolManager: 3-step session recovery (session/resume fails -> falls back to session/load, not session/new) & external nativeSessionId hydration', async () => {
  const RECOVERY_ACP_SCRIPT = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const rpcLog = [];
    function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      rpcLog.push(msg.method);
      if (msg.method === 'initialize') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { agentCapabilities: { sessionCapabilities: { resume: true, load: true } } },
        });
      }
      if (msg.method === 'session/resume') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32001, message: 'resume not cached in memory' },
        });
      }
      if (msg.method === 'session/load') {
        if (msg.params.sessionId === 'sess-expired') {
          return send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32002, message: 'session not found on disk' },
          });
        }
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: msg.params.sessionId,
            configOptions: [
              { id: 'model', currentValue: 'gemini-4-neon' },
              { id: 'thought_level', currentValue: 'medium' },
            ],
          },
        });
      }
      if (msg.method === 'session/new') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId: 'sess-brand-new' },
        });
      }
      if (msg.method === 'session/prompt') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            stopReason: 'end_turn',
            text: 'sid=' + msg.params.sessionId + '|rpcs=' + rpcLog.join(','),
          },
        });
      }
    });
  `;

  const command = process.execPath;
  const args = ['-e', RECOVERY_ACP_SCRIPT];

  // Simulate server restart: fresh AcpPoolManager receives persisted nativeSessionId from SQLite
  const poolAfterRestart = new AcpPoolManager({ sessionPoolMax: 4, warmPoolMax: 2 });
  try {
    const rLoad = await poolAfterRestart.runPrompt({
      sessionKey: 'room-restart:dev',
      nativeSessionId: 'sess-persisted-42',
      command,
      args,
      fullPrompt: 'CONTINUE_AFTER_RESTART',
    });
    assert.equal(rLoad.sessionId, 'sess-persisted-42');
    assert.equal(rLoad.recoveryMethod, 'load');
    assert.equal(rLoad.wireSource, 'fresh');
    // Note: no streaming chunk was sent, only result.text -> ttftMs must be null
    assert.equal(rLoad.timings.ttftMs, null);
    assert.equal(
      rLoad.text,
      'sid=sess-persisted-42|rpcs=initialize,session/resume,session/load,session/prompt'
    );

    // Next turn on same pool hits session_pool + in_memory with 0 recovery RPCs
    const rMem = await poolAfterRestart.runPrompt({
      sessionKey: 'room-restart:dev',
      nativeSessionId: 'sess-persisted-42',
      command,
      args,
      fullPrompt: 'TURN_2_IN_MEM',
    });
    assert.equal(rMem.wireSource, 'session_pool');
    assert.equal(rMem.recoveryMethod, 'in_memory');
    assert.equal(rMem.sessionId, 'sess-persisted-42');

    // When both resume AND load fail, falls back cleanly to session/new
    const rNew = await poolAfterRestart.runPrompt({
      sessionKey: 'room-expired:dev',
      nativeSessionId: 'sess-expired',
      command,
      args,
      fullPrompt: 'EXPIRED_SESSION',
    });
    assert.equal(rNew.sessionId, 'sess-brand-new');
    assert.equal(rNew.recoveryMethod, 'new');
    assert.match(rNew.text, /rpcs=initialize,session\/resume,session\/load,session\/new,session\/prompt/);

    const stats = poolAfterRestart.getStats();
    assert.equal(stats.recovery.load, 1);
    assert.equal(stats.recovery.inMemory, 1);
    assert.equal(stats.recovery.created, 1);
    assert.equal(stats.hits.fresh, 2);
    assert.equal(stats.hits.sessionPool, 1);
  } finally {
    await poolAfterRestart.shutdown();
  }
});

test('AcpWire.ensureConfigOptions refreshes configOptions after model change before checking thought_level', async () => {
  const DYNAMIC_CFG_SCRIPT = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    let model = 'gemini-4-neon';
    let thought = 'medium';
    const setCalls = [];
    function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        return send({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } });
      }
      if (msg.method === 'session/new') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: 'sess-cfg-1',
            configOptions: [
              { id: 'model', currentValue: 'gemini-4-neon', options: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'] },
              // Initial model supports xhigh
              { id: 'thought_level', currentValue: 'medium', options: ['low', 'medium', 'high', 'xhigh'] },
            ],
          },
        });
      }
      if (msg.method === 'session/set_config_option') {
        setCalls.push(msg.params.configId + '=' + msg.params.value);
        if (msg.params.configId === 'model') {
          model = msg.params.value;
          if (model === 'gemini-4-carbon') {
            // Fresh options for carbon: xhigh NOT supported, currentValue reset to low
            thought = 'low';
            return send({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                configOptions: [
                  { id: 'model', currentValue: model },
                  { id: 'thought_level', currentValue: thought, options: ['low', 'medium', 'high'] },
                ],
              },
            });
          }
          if (model === 'gemini-4-hydrogen') {
            // Fresh options for hydrogen: currentValue is ALREADY 'low' -> thought_level RPC should be skipped!
            thought = 'low';
            return send({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                configOptions: [
                  { id: 'model', currentValue: model },
                  { id: 'thought_level', currentValue: 'low', options: ['low', 'medium'] },
                ],
              },
            });
          }
        }
        if (msg.params.configId === 'thought_level') {
          thought = msg.params.value;
          return send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              configOptions: [
                { id: 'model', currentValue: model },
                { id: 'thought_level', currentValue: thought, options: ['low', 'medium', 'high'] },
              ],
            },
          });
        }
      }
      if (msg.method === 'session/prompt') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'calls=' + setCalls.join(';') } } },
        });
        return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  const pool = new AcpPoolManager({ sessionPoolMax: 4, warmPoolMax: 2 });
  const command = process.execPath;
  const args = ['-e', DYNAMIC_CFG_SCRIPT];
  try {
    // Switching neon -> carbon must read FRESH thought_level options (no xhigh) and downgrade xhigh -> high
    const r1 = await pool.runPrompt({
      sessionKey: 'cfg-test-1',
      command,
      args,
      model: 'gemini-4-carbon',
      thoughtLevel: 'xhigh',
      fullPrompt: 'TEST_CARBON',
    });
    assert.equal(r1.confirmedModel, 'gemini-4-carbon');
    assert.equal(r1.confirmedThoughtLevel, 'high');
    assert.equal(r1.text, 'calls=model=gemini-4-carbon;thought_level=high');

    // Switching carbon -> hydrogen where fresh configOptions already have thought_level='low' skips thought_level RPC!
    const r2 = await pool.runPrompt({
      sessionKey: 'cfg-test-1',
      command,
      args,
      model: 'gemini-4-hydrogen',
      thoughtLevel: 'low',
      fullPrompt: 'TEST_HYDROGEN',
    });
    assert.equal(r2.confirmedModel, 'gemini-4-hydrogen');
    assert.equal(r2.confirmedThoughtLevel, 'low');
    assert.equal(r2.text, 'calls=model=gemini-4-carbon;thought_level=high;model=gemini-4-hydrogen');
  } finally {
    await pool.shutdown();
  }
});

test('AcpPoolManager: onPermissionRequest hook, safe default cancel, and non-blocking error teardown', async () => {
  const PERM_AND_STUBBORN_SCRIPT = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    let pendingPromptId = null;
    function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        return send({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } });
      }
      if (msg.method === 'session/new') {
        return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-perm-1' } });
      }
      if (msg.method === 'session/prompt') {
        const text = msg.params.prompt?.[0]?.text || '';
        if (text.includes('__STUBBORN_ERROR__')) {
          // Keep process alive even after stdin EOF so blocking stop() would take 450-900ms
          setInterval(() => {}, 1000);
          return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'prompt failed' } });
        }
        pendingPromptId = msg.id;
        return send({
          jsonrpc: '2.0',
          id: 9001,
          method: 'session/request_permission',
          params: { toolCall: { title: 'shell.exec' }, options: [{ optionId: 'allow_once' }] },
        });
      }
      if (msg.id === 9001 && msg.result !== undefined && pendingPromptId !== null) {
        const pid = pendingPromptId;
        pendingPromptId = null;
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: JSON.stringify(msg.result) } } },
        });
        return send({ jsonrpc: '2.0', id: pid, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  const pool = new AcpPoolManager({ sessionPoolMax: 4, warmPoolMax: 2 });
  const command = process.execPath;
  const args = ['-e', PERM_AND_STUBBORN_SCRIPT];

  try {
    // 1. Default behavior without onPermissionRequest -> cancelled
    const rDefault = await pool.runPrompt({
      sessionKey: 'perm-default',
      command,
      args,
      fullPrompt: 'ASK_PERM',
    });
    assert.deepEqual(JSON.parse(rDefault.text), { outcome: { outcome: 'cancelled' } });

    // 2. Custom async onPermissionRequest -> selected
    let seenParams = null;
    const rCustom = await pool.runPrompt({
      sessionKey: 'perm-default',
      command,
      args,
      fullPrompt: 'ASK_PERM_ALLOW',
      onPermissionRequest: async (params) => {
        seenParams = params;
        return { outcome: { outcome: 'selected', optionId: 'allow_once' } };
      },
    });
    assert.equal(seenParams?.toolCall?.title, 'shell.exec');
    assert.deepEqual(JSON.parse(rCustom.text), { outcome: { outcome: 'selected', optionId: 'allow_once' } });

    // 3. Throwing onPermissionRequest -> safely falls back to cancelled
    const rThrow = await pool.runPrompt({
      sessionKey: 'perm-default',
      command,
      args,
      fullPrompt: 'ASK_PERM_THROW',
      onPermissionRequest: async () => {
        throw new Error('handler boom');
      },
    });
    assert.deepEqual(JSON.parse(rThrow.text), { outcome: { outcome: 'cancelled' } });

    // 4. Non-blocking error teardown: stubborn child ignores stdin EOF, yet error propagates immediately (< 350ms)
    const errStart = performance.now();
    await assert.rejects(
      () =>
        pool.runPrompt({
          sessionKey: 'perm-stubborn',
          command,
          args,
          fullPrompt: '__STUBBORN_ERROR__',
        }),
      (err) => err instanceof AcpDispatchUncertainError && err.dispatchOutcomeUnknown === true
    );
    const errElapsedMs = performance.now() - errStart;
    assert.ok(errElapsedMs < 350, `Expected non-blocking teardown (<350ms), got ${Math.round(errElapsedMs)}ms`);
  } finally {
    await pool.shutdown();
  }
});

test('AcpPoolManager: precreateSession=false hits warm_pool, enableAutoReplenish=false disables refill, and resume recovery counter', async () => {
  const RESUME_OK_SCRIPT = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const rpcLog = [];
    function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      rpcLog.push(msg.method);
      if (msg.method === 'initialize') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { agentCapabilities: { sessionCapabilities: { resume: true, load: true } } },
        });
      }
      if (msg.method === 'session/resume') {
        if (msg.params.sessionId === 'sess-dead') {
          return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'gone' } });
        }
        return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId } });
      }
      if (msg.method === 'session/load') {
        return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: 'gone' } });
      }
      if (msg.method === 'session/new') {
        return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-prewarmed-99' } });
      }
      if (msg.method === 'session/prompt') {
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { stopReason: 'end_turn', text: 'sid=' + msg.params.sessionId + '|rpcs=' + rpcLog.join(',') },
        });
      }
    });
  `;

  const command = process.execPath;
  const args = ['-e', RESUME_OK_SCRIPT];

  const pool = new AcpPoolManager({ sessionPoolMax: 4, warmPoolMax: 2, enableAutoReplenish: false });
  try {
    // 1. precreateSession=false -> warm wire initialized only -> hits 'warm_pool' (not 'warm_pool_session')
    const pw = await pool.prewarm({ command, args, count: 1, precreateSession: false });
    assert.equal(pw.warmed, 1);
    assert.equal(pw.poolSize, 1);

    const r1 = await pool.runPrompt({
      sessionKey: 'no-precreate-1',
      nativeSessionId: 'sess-resume-77',
      command,
      args,
      fullPrompt: 'RESUME_ON_WARM_WIRE',
    });
    assert.equal(r1.wireSource, 'warm_pool');
    assert.equal(r1.recoveryMethod, 'resume');
    assert.equal(r1.sessionId, 'sess-resume-77');
    assert.equal(r1.text, 'sid=sess-resume-77|rpcs=initialize,session/resume,session/prompt');

    // enableAutoReplenish=false -> pool stays at 0
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(pool.getStats().warmPoolSize, 0);

    // 2. Prewarmed wire with precreateSession=true: when external nativeSessionId fails resume & load,
    //    falls through to reusing the pre-created warm session with 0 extra session/new RTTs!
    await pool.prewarm({ command, args, count: 1, precreateSession: true });
    const r2 = await pool.runPrompt({
      sessionKey: 'fallback-prewarm',
      nativeSessionId: 'sess-dead',
      command,
      args,
      fullPrompt: 'FALLBACK_TO_PREWARMED',
    });
    assert.equal(r2.wireSource, 'warm_pool_session');
    assert.equal(r2.recoveryMethod, 'prewarmed');
    assert.equal(r2.sessionId, 'sess-prewarmed-99');
    assert.equal(
      r2.text,
      'sid=sess-prewarmed-99|rpcs=initialize,session/new,session/resume,session/load,session/prompt'
    );

    const stats = pool.getStats();
    assert.equal(stats.hits.warmPool, 1);
    assert.equal(stats.hits.warmPoolSession, 1);
    assert.equal(stats.recovery.resume, 1);
    assert.equal(stats.recovery.prewarmed, 1);
  } finally {
    await pool.shutdown();
  }
});
