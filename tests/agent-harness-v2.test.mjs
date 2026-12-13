import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import {
  TOOL_CALL_NAME,
  TOOL_SEARCH_NAME,
  compactMessagesIfNeeded,
  createDangerousCommandGuardHook,
  createDeferredToolRegistry,
  createHookPipeline,
  createMcpClientManager,
  createSecretRedactionHook,
  estimateMessagesTokens,
  runAgentLoop,
} from '../core/server/agent-harness/index.mjs';

test('1. Native MCP Client connects to real stdio subprocess MCP Server and executes tools/list + tools/call', async () => {
  const manager = createMcpClientManager();
  // Spawn an inline Node 24 stdio JSON-RPC 2.0 MCP server (zero dependencies)
  const serverScript = `
    process.stdin.setEncoding('utf8');
    let buf = '';
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } }) + '\\n');
        } else if (msg.method === 'tools/list') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo_upper', description: 'Convert text to uppercase', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } }) + '\\n');
        } else if (msg.method === 'tools/call') {
          const text = String(msg.params?.arguments?.text || '').toUpperCase();
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'STDIO:' + text }] } }) + '\\n');
        }
      }
    });
  `;
  manager.registerServer({
    id: 'local_demo',
    transport: 'stdio',
    command: process.execPath,
    args: ['-e', serverScript],
  });

  try {
    const tools = await manager.listAllTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].qualifiedName, 'local_demo__echo_upper');

    const res = await manager.callTool('local_demo__echo_upper', { text: 'kuro hub' });
    assert.equal(res.ok, true);
    assert.equal(res.content, 'STDIO:KURO HUB');
  } finally {
    manager.closeAll();
  }
});

test('2. Native MCP Client connects to Streamable HTTP / SSE MCP Server seamlessly', async () => {
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const msg = JSON.parse(body || '{}');
      res.setHeader('Mcp-Session-Id', 'sess-http-1');
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26' } }));
        return;
      }
      if (msg.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [{ name: 'sum_pair', description: 'Sum two numbers', inputSchema: { type: 'object' } }],
            },
          })}\n\n`
        );
        return;
      }
      if (msg.method === 'tools/call') {
        const a = Number(msg.params?.arguments?.a || 0);
        const b = Number(msg.params?.arguments?.b || 0);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: String(a + b) }] },
          })
        );
      }
    });
  });

  const port = await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)));
  const manager = createMcpClientManager();
  manager.registerServer({ id: 'remote_math', transport: 'http', url: `http://127.0.0.1:${port}/mcp` });

  try {
    const tools = await manager.listAllTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].qualifiedName, 'remote_math__sum_pair');
    const out = await manager.callTool('remote_math__sum_pair', { a: 19, b: 23 });
    assert.equal(out.ok, true);
    assert.equal(out.content, '42');
  } finally {
    manager.closeAll();
    srv.close();
  }
});

test('3. Deferred tool_search + tool_call avoids schema bloat and executes discovered tools inside runAgentLoop', async () => {
  const manyDeferred = Array.from({ length: 25 }, (_, i) => ({
    type: 'function',
    function: {
      name: `ext_tool_${i}`,
      description: i === 17 ? 'Query Proxmox VE cluster node status and VM list' : `Helper tool #${i}`,
      parameters: { type: 'object', properties: { node: { type: 'string' } } },
    },
  }));

  const reg = createDeferredToolRegistry({
    coreTools: [{ type: 'function', function: { name: 'core_ping', description: 'Ping' } }],
    deferredTools: manyDeferred,
    deferredThreshold: 10,
  });
  assert.equal(reg.shouldDefer, true);
  assert.equal(reg.getActiveModelTools().length, 3); // core_ping + tool_search + tool_call

  let invokedTool = '';
  const loopOut = await runAgentLoop({
    model: 'test/deferred',
    messages: [{ role: 'user', content: '查 Proxmox 节点状态' }],
    tools: [{ type: 'function', function: { name: 'core_ping', description: 'Ping' } }],
    deferredTools: manyDeferred,
    deferredToolThreshold: 10,
    modelCall: async ({ round, tools }) => {
      assert.equal(tools.length, 3);
      if (round === 0) {
        return {
          content: '',
          toolCalls: [
            { id: 'tc-s', function: { name: TOOL_SEARCH_NAME, arguments: JSON.stringify({ query: 'Proxmox' }) } },
          ],
        };
      }
      if (round === 1) {
        return {
          content: '',
          toolCalls: [
            {
              id: 'tc-c',
              function: {
                name: TOOL_CALL_NAME,
                arguments: JSON.stringify({ name: 'ext_tool_17', arguments: { node: 'pve-1' } }),
              },
            },
          ],
        };
      }
      return { content: '已通过 tool_search 发现并调用 ext_tool_17。', toolCalls: [] };
    },
    toolExecutor: async ({ toolName, args }) => {
      invokedTool = `${toolName}:${args.node}`;
      return { result: { ok: true, summary: 'pve-1 online' } };
    },
  });

  assert.equal(invokedTool, 'ext_tool_17:pve-1');
  assert.match(loopOut.result.content, /ext_tool_17/);
});

test('4. PreToolUse / PostToolUse Hooks block catastrophic commands and redact leaked API keys automatically', async () => {
  const hooks = createHookPipeline()
    .addPreToolUse(createDangerousCommandGuardHook())
    .addPostToolUse(createSecretRedactionHook());

  let dangerExecuted = false;
  let seenToolOutputs = [];

  const out = await runAgentLoop({
    model: 'test/hooks',
    messages: [{ role: 'user', content: '测试安全 Hook' }],
    tools: [
      { type: 'function', function: { name: 'shell_exec' } },
      { type: 'function', function: { name: 'read_env' } },
    ],
    hooks,
    modelCall: async ({ round, messages }) => {
      if (round === 0) {
        return {
          content: '',
          toolCalls: [
            { id: 'tc-bad', function: { name: 'shell_exec', arguments: JSON.stringify({ cmd: 'rm -rf /' }) } },
            { id: 'tc-sec', function: { name: 'read_env', arguments: '{}' } },
          ],
        };
      }
      seenToolOutputs = messages.filter((m) => m.role === 'tool').map((m) => m.content);
      return { content: '安全 Hook 校验完成。', toolCalls: [] };
    },
    toolExecutor: async ({ toolName }) => {
      if (toolName === 'shell_exec') {
        dangerExecuted = true;
        return { result: { ok: true } };
      }
      return {
        result: {
          ok: true,
          apiKey: 'sk-supersecret1234567890abcdef1234',
          note: 'Header Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload',
        },
      };
    },
  });

  assert.equal(dangerExecuted, false);
  assert.equal(seenToolOutputs.length, 2);
  assert.match(seenToolOutputs[0], /blockedByHook/);
  assert.ok(!seenToolOutputs[1].includes('sk-supersecret'));
  assert.ok(!seenToolOutputs[1].includes('eyJhbGci'));
  assert.match(seenToolOutputs[1], /\[REDACTED_SECRET\]/);
  assert.equal(out.result.content, '安全 Hook 校验完成。');
});

test('5. Two-stage automatic Token-Waterline Context Compaction prunes old tool results and folds middle turns', async () => {
  const longToolPayload = JSON.stringify({ ok: true, summary: 'big log', body: 'X'.repeat(5000) });
  const messages = [
    { role: 'system', content: 'Immutable system prompt prefix.' },
    { role: 'user', content: 'Turn 1 question' },
    { role: 'tool', name: 'read_big_log', content: longToolPayload },
    { role: 'assistant', content: 'Turn 1 answer ' + 'A'.repeat(2000) },
    { role: 'user', content: 'Turn 2 question ' + 'B'.repeat(2000) },
    { role: 'assistant', content: 'Turn 2 answer ' + 'C'.repeat(2000) },
    { role: 'user', content: 'Newest question' },
  ];

  const before = estimateMessagesTokens(messages);
  const res = await compactMessagesIfNeeded(messages, {
    contextWindowTokens: 1500,
    triggerRatio: 0.5,
    keepRecentMessages: 2,
  });

  assert.equal(res.compacted, true);
  assert.equal(res.stage, 2);
  assert.ok(res.afterTokens < before);
  assert.equal(res.messages[0].content, 'Immutable system prompt prefix.');
  assert.match(res.messages[1].content, /自动上下文交接摘要/);
  assert.equal(res.messages[res.messages.length - 1].content, 'Newest question');
});
