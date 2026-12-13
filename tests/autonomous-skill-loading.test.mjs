import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import {
  ASSISTANT_ROOM_ID,
  assembleRoomContext,
  ensureAgentChatSchema,
  estimateTokens,
} from '../server/routes/agent-chat.mjs';
import { createMcpToken, getMcpToolsCatalog } from '../server/routes/mcp.mjs';
import {
  SKILL_TOOL_MCP_DEFS,
  SKILL_TOOL_OPENAI_DEFS,
  executeSkillTool,
  isSkillToolName,
} from '../server/lib/skill-tools.mjs';

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type'] && typeof body === 'object' && !Buffer.isBuffer(body)) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-json
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function postMcpRpc(port, rawToken, body, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(rawToken ? { Authorization: `Bearer ${rawToken}` } : {}),
    ...extraHeaders,
  };
  return sendHttp(port, {
    method: 'POST',
    path: '/api/mcp',
    headers,
    body,
  });
}

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(res.status, 200);
  const rawSetCookie = res.headers['set-cookie'];
  const first = Array.isArray(rawSetCookie) ? rawSetCookie[0] : rawSetCookie;
  assert.ok(first, 'expected Set-Cookie from login');
  return String(first).split(';')[0];
}

async function waitFor(predicate, timeoutMs = 6000, intervalMs = 35) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

function insertSkillRow(
  db,
  {
    id,
    name,
    command = '',
    category = 'general',
    description = '',
    instruction = '',
    enabled = 1,
    roleIds = [],
    source = 'custom',
    sourceUrl = '',
  }
) {
  ensureAgentChatSchema(db);
  const ts = new Date().toISOString();
  db.db
    .prepare(`
      INSERT INTO agent_chat_skills (
        id, name, command, category, description, instruction,
        enabled, role_ids_json, source, source_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      name,
      command,
      category,
      description,
      instruction,
      enabled ? 1 : 0,
      JSON.stringify(roleIds),
      source,
      sourceUrl,
      ts,
      ts
    );
}

// =============================================================================
// 1. Progressive-Disclosure Catalog: 20 bound skills all exposed with descriptions + guidance
// =============================================================================

test('assembleRoomContext exposes all 20 bound skills with descriptions and autonomous skill_load guidance', () => {
  const twentySkills = Array.from({ length: 20 }, (_, i) => {
    const n = i + 1;
    return {
      id: `sk-${n}`,
      name: `专长技能${n}`,
      command: `/skill${n}`,
      category: 'general',
      description: `适用场景第${n}号：当需要执行第${n}项专项诊断与规范输出时主动调用`,
      instruction: `这是第 ${n} 号技能的完整工作流规范：步骤A、步骤B、步骤C。`,
      enabled: true,
    };
  });

  const roles = BUILTIN_DSH_ROLES.map((r) =>
    r.id === 'chief' ? { ...r, skills: twentySkills } : r
  );
  const room = {
    id: 'room-twenty-skills',
    name: '全量技能目录测试',
    defaultRoleId: 'chief',
    memberRoleIds: ['chief'],
    contextBudgetTokens: 16000,
  };

  const assembled = assembleRoomContext({
    room,
    messages: [{ id: 'm1', senderType: 'user', content: '今天天气不错' }],
    roles,
    targetRoleId: 'chief',
    currentQuery: '今天天气不错',
  });

  const skillsText = assembled.roleSkillsText;
  assert.ok(skillsText.includes('[角色可用技能目录（未命中当前话题，仅按需触发）]'));
  assert.ok(skillsText.includes('skill_load'), 'must include autonomous skill_load guidance');
  assert.ok(skillsText.includes('/command'), 'must explain invoking even without /command');

  // All 20 skills must be present (previously truncated at 12!)
  for (let n = 1; n <= 20; n += 1) {
    assert.ok(
      skillsText.includes(`/skill${n}(专长技能${n})`),
      `expected skill #${n} in roleSkillsText`
    );
    assert.ok(
      skillsText.includes(`适用场景第${n}号`),
      `expected concise description for skill #${n} in roleSkillsText`
    );
  }
});

// =============================================================================
// 2. Pre-matched /command with long ~600-token instruction is NOT truncated at 260 tokens
// =============================================================================

test('assembleRoomContext preserves 600-token matched /command instruction and hints skill_load when >1200 tokens', () => {
  const tailMarker600 = 'END_OF_600_TOKEN_CRITICAL_WORKFLOW_RULE';
  const body600 = `${'第一步必须严格检查架构边界、数据流向、异常降级与回滚约束，输出验证清单。'.repeat(18)} ${tailMarker600}`;
  const tok600 = estimateTokens(body600);
  assert.ok(tok600 > 450 && tok600 < 950, `expected ~600 tokens, got ${tok600}`);

  const tailMarker1500 = 'END_OF_1500_TOKEN_MEGA_RULE';
  const body1500 = `${'超长规范条目：需要依次完成上下文收集、方案对比、风险核查、证据留档与上线验收检查。'.repeat(45)} ${tailMarker1500}`;
  const tok1500 = estimateTokens(body1500);
  assert.ok(tok1500 > 1300, `expected >1300 tokens, got ${tok1500}`);

  const skills = [
    {
      id: 'sk-archify',
      name: '架构图绘制',
      command: '/archify',
      description: '绘制系统架构图与数据流图',
      instruction: body600,
      enabled: true,
    },
    {
      id: 'sk-mega',
      name: '超长规程',
      command: '/mega',
      description: '超长企业级发布规程',
      instruction: body1500,
      enabled: true,
    },
  ];

  const roles = BUILTIN_DSH_ROLES.map((r) =>
    r.id === 'developer' ? { ...r, skills } : r
  );
  const room = {
    id: 'room-long-skill',
    name: '长技能预注入测试',
    defaultRoleId: 'developer',
    memberRoleIds: ['developer'],
    contextBudgetTokens: 16000,
  };

  // Explicit /archify (~600 tokens) must NOT be truncated at old 260-token cap
  const ctx600 = assembleRoomContext({
    room,
    messages: [{ id: 'm1', senderType: 'user', content: '用 /archify 画一下系统架构图' }],
    roles,
    targetRoleId: 'developer',
    currentQuery: '用 /archify 画一下系统架构图',
  });
  assert.ok(
    ctx600.roleSkillsText.includes(tailMarker600),
    '600-token matched skill instruction must NOT be truncated at 260 tokens'
  );
  assert.equal(
    ctx600.roleSkillsText.includes('正文较长已截断'),
    false,
    '600-token skill should not show truncation hint'
  );

  // Explicit /mega (>1200 tokens) gets truncated at 1200 tokens WITH skill_load hint
  const ctx1500 = assembleRoomContext({
    room,
    messages: [{ id: 'm2', senderType: 'user', content: '执行 /mega 发布规程' }],
    roles,
    targetRoleId: 'developer',
    currentQuery: '执行 /mega 发布规程',
  });
  assert.equal(
    ctx1500.roleSkillsText.includes(tailMarker1500),
    false,
    '>1200-token skill should be truncated'
  );
  assert.ok(
    ctx1500.roleSkillsText.includes('（正文较长已截断，完整指令请调用 skill_load）'),
    'truncated matched skill must append skill_load hint'
  );
});

// =============================================================================
// 3. MCP tools/list & tools/call for skill_list / skill_load + X-Homenet-Role isolation
// =============================================================================

test('MCP exposes skill_list & skill_load (<=32 chars) and enforces X-Homenet-Role & enabled isolation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-auto-skill-mcp-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-admin-auto-skill-token',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
  });
  const { port } = await app.start();

  try {
    // Catalog sanity check
    const catalog = getMcpToolsCatalog();
    for (const name of ['skill_list', 'skill_load']) {
      assert.ok(name.length <= 32, `${name} must be <= 32 chars`);
      const entry = catalog.find((t) => t.name === name);
      assert.ok(entry, `MCP catalog must include ${name}`);
      assert.equal(entry.scope, 'read', `${name} must have read scope`);
    }
    assert.equal(SKILL_TOOL_MCP_DEFS.length, 2);

    const longInstruction = `完整未截断架构图技能指令：\n${'规则条款：严格校验节点拓扑、边标签与主题对比度。'.repeat(100)}\nFINAL_UNTRUNCATED_SENTINEL`;
    assert.ok(longInstruction.length > 2000);

    insertSkillRow(app.db, {
      id: 'sk-archify-1',
      name: 'Archify Diagram',
      command: '/archify',
      category: 'design',
      description: '绘制架构图与数据流图',
      instruction: longInstruction,
      enabled: 1,
      roleIds: ['developer', 'chief'],
      sourceUrl: 'https://example.com/skills/archify',
    });
    insertSkillRow(app.db, {
      id: 'sk-global-1',
      name: '全局代码规范',
      command: '/style',
      category: 'general',
      description: '所有角色共享的输出风格指南',
      instruction: '全局规范正文：保持结论先行、条理清晰。',
      enabled: 1,
      roleIds: ['*'],
    });
    insertSkillRow(app.db, {
      id: 'sk-ops-only',
      name: 'PVE 高危巡检',
      command: '/pve-audit',
      category: 'ops',
      description: '仅运维角色可用的宿主机诊断流程',
      instruction: '运维专属机密巡检指令。',
      enabled: 1,
      roleIds: ['operator'],
    });
    insertSkillRow(app.db, {
      id: 'sk-disabled',
      name: '已停用技能',
      command: '/legacy',
      category: 'general',
      description: '已被禁用的历史技能',
      instruction: '不应被加载的历史正文。',
      enabled: 0,
      roleIds: ['*'],
    });

    const readToken = createMcpToken(app.db, {
      name: 'Read-AutoSkill',
      scopes: ['read'],
    }).rawToken;

    // tools/list for read-only token includes skill_list and skill_load
    const listToolsRes = await postMcpRpc(port, readToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    assert.equal(listToolsRes.status, 200);
    const exposedNames = new Set(listToolsRes.json.result.tools.map((t) => t.name));
    assert.equal(exposedNames.has('skill_list'), true);
    assert.equal(exposedNames.has('skill_load'), true);

    // 1) Unrestricted token without X-Homenet-Role -> skill_list returns all 3 enabled skills (excludes disabled)
    const allListRes = await postMcpRpc(port, readToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'skill_list', arguments: {} },
    });
    assert.equal(allListRes.json.result.isError, false);
    const allListData = JSON.parse(allListRes.json.result.content[0].text);
    assert.equal(allListData.ok, true);
    assert.deepEqual(
      allListData.skills.map((s) => s.id).sort(),
      ['sk-archify-1', 'sk-global-1', 'sk-ops-only']
    );

    // 2) With X-Homenet-Role: developer -> sees developer + '*' skills ONLY (excludes sk-ops-only & sk-disabled)
    const devListRes = await postMcpRpc(
      port,
      readToken,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'skill_list', arguments: {} },
      },
      { 'X-Homenet-Role': 'developer' }
    );
    assert.equal(devListRes.json.result.isError, false);
    const devListData = JSON.parse(devListRes.json.result.content[0].text);
    assert.deepEqual(
      devListData.skills.map((s) => s.id).sort(),
      ['sk-archify-1', 'sk-global-1']
    );

    // 3) skill_load by '/cmd', 'cmd', exact 'id', and case-insensitive 'name' all return full untruncated instruction
    for (const [idx, query] of [
      '/archify',
      'archify',
      'sk-archify-1',
      'archify diagram',
    ].entries()) {
      const loadRes = await postMcpRpc(
        port,
        readToken,
        {
          jsonrpc: '2.0',
          id: 10 + idx,
          method: 'tools/call',
          params: { name: 'skill_load', arguments: { skill: query } },
        },
        { 'X-Homenet-Role': 'developer' }
      );
      assert.equal(loadRes.json.result.isError, false, `query "${query}" should succeed`);
      const payload = JSON.parse(loadRes.json.result.content[0].text);
      assert.equal(payload.id, 'sk-archify-1');
      assert.equal(payload.command, '/archify');
      assert.equal(payload.sourceUrl, 'https://example.com/skills/archify');
      assert.equal(
        payload.instruction,
        longInstruction,
        `query "${query}" must return FULL untruncated instruction`
      );
    }

    // 4) skill_load allows '*' global skill for developer
    const globalLoadRes = await postMcpRpc(
      port,
      readToken,
      {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: { name: 'skill_load', arguments: { skill: '/style' } },
      },
      { 'X-Homenet-Role': 'developer' }
    );
    assert.equal(globalLoadRes.json.result.isError, false);
    assert.equal(JSON.parse(globalLoadRes.json.result.content[0].text).id, 'sk-global-1');

    // 5) X-Homenet-Role: developer MUST be blocked from loading operator-only skill
    const unauthLoadRes = await postMcpRpc(
      port,
      readToken,
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: { name: 'skill_load', arguments: { skill: '/pve-audit' } },
      },
      { 'X-Homenet-Role': 'developer' }
    );
    assert.equal(unauthLoadRes.json.result.isError, true);
    const unauthPayload = JSON.parse(unauthLoadRes.json.result.content[0].text);
    assert.equal(unauthPayload.ok, false);
    assert.match(unauthPayload.error, /权限不足|未绑定/);

    // 6) Disabled skill MUST be blocked even for unrestricted caller
    const disabledLoadRes = await postMcpRpc(port, readToken, {
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: { name: 'skill_load', arguments: { skill: '/legacy' } },
    });
    assert.equal(disabledLoadRes.json.result.isError, true);
    const disabledPayload = JSON.parse(disabledLoadRes.json.result.content[0].text);
    assert.equal(disabledPayload.ok, false);
    assert.match(disabledPayload.error, /禁用/);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 4. Gateway Function Calling Registry & E2E Autonomous skill_load Execution
// =============================================================================

test('Gateway function calling exposes skill_load & skill_list and executes with role enforcement', async () => {
  // Direct registry checks
  const openaiNames = SKILL_TOOL_OPENAI_DEFS.map((d) => d.function.name);
  assert.deepEqual(openaiNames, ['skill_list', 'skill_load']);
  assert.equal(isSkillToolName('skill_load'), true);
  assert.equal(isSkillToolName('skill_list'), true);
  assert.equal(isSkillToolName('session_list'), false);

  const gwRequests = [];
  const mockGw = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // ignore
      }
      gwRequests.push({ method: req.method, url: req.url, body });

      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ data: [{ id: 'mock-skill-model' }] }));
        return;
      }

      if (req.url === '/v1/chat/completions') {
        const hasToolReply = Array.isArray(body?.messages) && body.messages.some((m) => m.role === 'tool');
        if (!hasToolReply) {
          // Round 1: Model autonomously decides to call skill_load (valid) AND skill_load (unauthorized)
          const sse = [
            `data: ${JSON.stringify({
              id: 'cmpl-skill-1',
              model: body?.model || 'mock-skill-model',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_skill_ok',
                        type: 'function',
                        function: {
                          name: 'skill_load',
                          arguments: JSON.stringify({ skill: '/archify' }),
                        },
                      },
                      {
                        index: 1,
                        id: 'call_skill_denied',
                        type: 'function',
                        function: {
                          name: 'skill_load',
                          arguments: JSON.stringify({ skill: '/ops-secret' }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ].join('');
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
          res.end(sse);
          return;
        }

        // Round 2: Reply quoting sentinel from loaded skill
        const toolMsgs = body.messages.filter((m) => m.role === 'tool');
        const okToolPayload = JSON.parse(toolMsgs[0].content);
        const deniedToolPayload = JSON.parse(toolMsgs[1].content);
        const replyText = `已自主加载技能 ${okToolPayload.command}（含暗号：${
          okToolPayload.instruction.includes('GW_AUTOLOAD_SENTINEL') ? 'GW_AUTOLOAD_SENTINEL' : 'MISSING'
        }），越权技能拦截=${deniedToolPayload.ok === false}`;

        const sse = [
          `data: ${JSON.stringify({
            id: 'cmpl-skill-2',
            model: body?.model || 'mock-skill-model',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: replyText },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ].join('');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
        res.end(sse);
        return;
      }

      res.writeHead(404);
      res.end('not found');
    });
  });

  await new Promise((resolve) => mockGw.listen(0, '127.0.0.1', resolve));
  const gwPort = mockGw.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-auto-skill-gw-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    MODEL_GATEWAY_URL: `http://127.0.0.1:${gwPort}/v1`,
    MODEL_GATEWAY_API_KEY: 'test-gw-key',
  });
  const { port } = await app.start();

  try {
    ensureAgentChatSchema(app.db);

    insertSkillRow(app.db, {
      id: 'sk-gw-archify',
      name: '架构图绘制',
      command: '/archify',
      category: 'design',
      description: '当需要可视化系统拓扑或流程时使用',
      instruction: '完整架构图制作规范：GW_AUTOLOAD_SENTINEL — 必须输出分层节点与连线。',
      enabled: 1,
      roleIds: ['chief'],
    });
    insertSkillRow(app.db, {
      id: 'sk-gw-ops',
      name: '运维机密',
      command: '/ops-secret',
      category: 'ops',
      description: '仅运维角色可用',
      instruction: 'OPS_SECRET_DO_NOT_LEAK',
      enabled: 1,
      roleIds: ['operator'],
    });

    // Direct executeSkillTool role enforcement unit check
    const okUnit = executeSkillTool('skill_load', { skill: 'archify' }, { db: app.db, roleId: 'chief' });
    assert.equal(okUnit.ok, true);
    assert.ok(okUnit.instruction.includes('GW_AUTOLOAD_SENTINEL'));

    const deniedUnit = executeSkillTool(
      'skill_load',
      { skill: '/ops-secret' },
      { db: app.db, roleId: 'chief' }
    );
    assert.equal(deniedUnit.ok, false);
    assert.match(deniedUnit.error, /权限不足|未绑定/);

    // E2E Gateway flow: user does NOT type /archify
    const cookie = await loginSession(port);
    const postRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: cookie },
      body: {
        content: '帮我梳理一下订单与支付微服务的调用关系并画一张系统拓扑图',
        disableAutoSpawn: true,
      },
    });
    assert.equal(postRes.status, 201);
    const msgId = postRes.json.agentMessages?.[0]?.id;
    assert.ok(msgId);

    const completed = await waitFor(() => {
      const row = app.db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
      return row && row.status === 'completed' ? row : null;
    });
    assert.ok(completed, 'expected gateway message with autonomous skill_load to complete');
    assert.ok(
      completed.content.includes('GW_AUTOLOAD_SENTINEL'),
      `expected loaded skill sentinel in reply, got: ${completed.content}`
    );
    assert.ok(
      completed.content.includes('越权技能拦截=true'),
      `expected unauthorized skill to be blocked, got: ${completed.content}`
    );

    // Verify Gateway round 1 request included skill_load & skill_list in body.tools
    const chatReqs = gwRequests.filter((r) => r.url === '/v1/chat/completions');
    assert.ok(chatReqs.length >= 2, `expected >=2 gateway requests, got ${chatReqs.length}`);
    const toolNames = (chatReqs[0].body?.tools || []).map((t) => t?.function?.name);
    assert.ok(toolNames.includes('skill_list'), 'Gateway tools must include skill_list');
    assert.ok(toolNames.includes('skill_load'), 'Gateway tools must include skill_load');

    // Verify tool response did NOT leak operator-only instruction
    const round2ToolMsgs = chatReqs[1].body.messages.filter((m) => m.role === 'tool');
    assert.equal(round2ToolMsgs.length, 2);
    assert.equal(round2ToolMsgs[1].content.includes('OPS_SECRET_DO_NOT_LEAK'), false);
  } finally {
    await app.stop();
    mockGw.closeAllConnections?.();
    await new Promise((resolve) => mockGw.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
