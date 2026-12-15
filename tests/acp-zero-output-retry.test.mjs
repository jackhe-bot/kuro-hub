import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  AcpDispatchUncertainError,
  AcpPoolManager,
  classifyAcpTransientError,
} from '../server/adapters/acp-client.mjs';

// Mock ACP agent: counts session/prompt attempts in $MOCK_COUNTER and fails the
// first $FAIL_TIMES attempts with mode $FAIL_MODE, then answers normally.
const MOCK = `
const fs = require('node:fs');
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const counter = process.env.MOCK_COUNTER;
const failTimes = Number(process.env.FAIL_TIMES || 0);
const mode = process.env.FAIL_MODE || 'crash';
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: { sessionCapabilities: { resume: true } } } });
  if (msg.method === 'session/new' || msg.method === 'session/resume') return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId || ('sess-' + process.pid), configOptions: [] } });
  if (msg.method === 'session/cancel') return;
  if (msg.method === 'session/prompt') {
    const n = Number(fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8') : 0) + 1;
    fs.writeFileSync(counter, String(n));
    fs.appendFileSync(counter + '.prompts', JSON.stringify(msg.params.prompt[0].text) + '\\n');
    if (n <= failTimes) {
      if (mode === 'crash') process.exit(3);
      if (mode === 'overloaded') return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'server_is_overloaded: 503 Service Unavailable' } });
      if (mode === 'ratelimit') return send({ jsonrpc: '2.0', id: msg.id, error: { code: 429, message: 'Too Many Requests' } });
      if (mode === 'badrequest') return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'invalid params' } });
      if (mode === 'partial') {
        send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'half an answer' } } } });
        setTimeout(() => process.exit(3), 30);
        return;
      }
      if (mode === 'tool_then_crash') {
        send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'shell.rm', status: 'running' } } });
        setTimeout(() => process.exit(3), 30);
        return;
      }
      if (mode === 'hang') return; // never respond -> RPC timeout
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'ok#' + n } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`;

function setup(failTimes, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-retry-'));
  const counter = path.join(dir, 'count');
  return {
    counter,
    attempts: () => Number(fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8') : 0),
    prompts: () =>
      fs.existsSync(`${counter}.prompts`)
        ? fs.readFileSync(`${counter}.prompts`, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
        : [],
    opts: {
      command: process.execPath,
      args: ['-e', MOCK],
      env: { MOCK_COUNTER: counter, FAIL_TIMES: String(failTimes), FAIL_MODE: mode },
    },
  };
}

const fastRetry = { maxRetries: 2, backoffMs: [20, 40] };

test('classifyAcpTransientError: whitelist only (crash / ECONNRESET / 429 / 5xx / overloaded), never timeouts', () => {
  const crash = new Error('ACP 进程提前退出 (code=3)');
  crash.name = 'AcpProcessCrashedError';
  assert.equal(classifyAcpTransientError(crash), 'process_crashed');
  assert.equal(classifyAcpTransientError(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })), 'econnreset');
  assert.equal(classifyAcpTransientError(Object.assign(new Error('Too Many Requests'), { code: 429 })), 'rate_limited');
  assert.equal(classifyAcpTransientError(new Error('503 Service Unavailable')), 'upstream_5xx');
  assert.equal(classifyAcpTransientError(new Error('server_is_overloaded')), 'overloaded');
  assert.equal(classifyAcpTransientError(new Error('ACP RPC 超时: session/prompt')), '');
  assert.equal(classifyAcpTransientError(Object.assign(new Error('invalid params'), { code: -32602 })), '');
  assert.equal(classifyAcpTransientError(null), '');
});

test('zero-output crash after dispatch is retried once on a fresh wire with the FULL prompt', async () => {
  const env = setup(1, 'crash');
  const pool = new AcpPoolManager({ zeroOutputRetry: fastRetry });
  try {
    const res = await pool.runPrompt({
      ...env.opts,
      sessionKey: 'room-r:dev',
      fullPrompt: 'FULL PROMPT',
      deltaPrompt: 'DELTA ONLY',
      prefixHash: 'p1',
    });
    assert.equal(res.text, 'ok#2');
    assert.equal(env.attempts(), 2);
    assert.deepEqual(env.prompts(), ['FULL PROMPT', 'FULL PROMPT']);
    assert.equal(res.retries.length, 1);
    assert.equal(res.retries[0].reason, 'process_crashed');
    assert.equal(res.retries[0].attempt, 1);
    assert.ok(res.traces.some((t) => t.name === 'acp_retry' && t.kind === 'retry'));
  } finally {
    await pool.shutdown();
  }
});

for (const mode of ['overloaded', 'ratelimit']) {
  test(`zero-output upstream ${mode} error is retried and succeeds`, async () => {
    const env = setup(2, mode);
    const pool = new AcpPoolManager({ zeroOutputRetry: fastRetry });
    try {
      const res = await pool.runPrompt({ ...env.opts, sessionKey: `room-${mode}:dev`, fullPrompt: 'hi' });
      assert.equal(res.text, 'ok#3');
      assert.equal(res.retries.length, 2);
      assert.deepEqual(res.retries.map((r) => r.backoffMs), [20, 40]);
    } finally {
      await pool.shutdown();
    }
  });
}

for (const mode of ['partial', 'tool_then_crash', 'badrequest']) {
  test(`no retry when ${mode} (output already observed or non-whitelisted error)`, async () => {
    const env = setup(1, mode);
    const pool = new AcpPoolManager({ zeroOutputRetry: fastRetry });
    try {
      await assert.rejects(
        () => pool.runPrompt({ ...env.opts, sessionKey: `room-${mode}:dev`, fullPrompt: 'hi' }),
        (err) => {
          assert.ok(err instanceof AcpDispatchUncertainError);
          assert.equal(err.retryAttempts, 0);
          if (mode !== 'badrequest') assert.equal(err.zeroOutput, false);
          return true;
        }
      );
      assert.equal(env.attempts(), 1, 'must not replay');
    } finally {
      await pool.shutdown();
    }
  });
}

test('no retry on RPC timeout (upstream may still be executing side effects)', async () => {
  const env = setup(5, 'hang');
  const pool = new AcpPoolManager({ zeroOutputRetry: fastRetry });
  try {
    await assert.rejects(
      () => pool.runPrompt({ ...env.opts, sessionKey: 'room-hang:dev', fullPrompt: 'hi', timeoutMs: 2000 }),
      (err) => err instanceof AcpDispatchUncertainError && err.retryAttempts === 0
    );
    assert.equal(env.attempts(), 1);
  } finally {
    await pool.shutdown();
  }
});

test('retries are bounded: exhausting maxRetries surfaces AcpDispatchUncertainError with attempt count', async () => {
  const env = setup(10, 'crash');
  const pool = new AcpPoolManager({ zeroOutputRetry: fastRetry });
  try {
    await assert.rejects(
      () => pool.runPrompt({ ...env.opts, sessionKey: 'room-ex:dev', fullPrompt: 'hi' }),
      (err) => err instanceof AcpDispatchUncertainError && err.retryAttempts === 2 && err.zeroOutput === true
    );
    assert.equal(env.attempts(), 3);
  } finally {
    await pool.shutdown();
  }
});

test('cancelRun during retry backoff aborts without another attempt', async () => {
  const env = setup(10, 'crash');
  const pool = new AcpPoolManager({ zeroOutputRetry: { maxRetries: 2, backoffMs: [800, 800] } });
  try {
    const p = pool.runPrompt({ ...env.opts, runId: 'run-cancel', sessionKey: 'room-c:dev', fullPrompt: 'hi' });
    const deadline = Date.now() + 5000;
    while (env.attempts() < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 150));
    const c = await pool.cancelRun('run-cancel', 200);
    assert.equal(c.method, 'retry_backoff_cancelled');
    await assert.rejects(p, (err) => err instanceof AcpDispatchUncertainError && err.retryCancelled === true);
    assert.equal(env.attempts(), 1);
  } finally {
    await pool.shutdown();
  }
});

test('zeroOutputRetry.maxRetries=0 disables retry entirely', async () => {
  const env = setup(1, 'crash');
  const pool = new AcpPoolManager({ zeroOutputRetry: { maxRetries: 0 } });
  try {
    await assert.rejects(
      () => pool.runPrompt({ ...env.opts, sessionKey: 'room-off:dev', fullPrompt: 'hi' }),
      (err) => err instanceof AcpDispatchUncertainError
    );
    assert.equal(env.attempts(), 1);
  } finally {
    await pool.shutdown();
  }
});

test('describeAcpRetryOutcome renders failure notes for persisted message content', async () => {
  const { describeAcpRetryOutcome } = await import('../server/routes/agent-chat.mjs');
  const mk = (patch) => Object.assign(new AcpDispatchUncertainError('x'), patch);
  assert.match(describeAcpRetryOutcome(mk({ retryAttempts: 2, transientReason: 'overloaded', zeroOutput: true })), /已安全重试 2 次/);
  assert.match(describeAcpRetryOutcome(mk({ retryAttempts: 0, zeroOutput: false, transientReason: 'process_crashed' })), /未自动重试/);
  assert.match(describeAcpRetryOutcome(mk({ retryAttempts: 0, zeroOutput: true, transientReason: '' })), /非白名单/);
  assert.match(describeAcpRetryOutcome(mk({ retryAttempts: 0, retryCancelled: true })), /取消/);
  assert.equal(describeAcpRetryOutcome(new Error('plain')), '');
});
