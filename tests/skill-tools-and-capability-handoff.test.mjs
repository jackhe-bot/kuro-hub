import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import {
  ALL_SKILL_TOOL_MCP_DEFS,
  ALL_SKILL_TOOL_OPENAI_DEFS,
  SKILL_TOOL_SPECS,
  SKILL_WRITE_TOOL_MCP_DEFS,
  SKILL_WRITE_TOOL_OPENAI_DEFS,
  canWriteSkills,
  checkSelfAdminTokenCaptureGuard,
  executeSkillTool,
  isSkillToolName,
} from '../server/lib/skill-tools.mjs';
import {
  MAX_CAPABILITY_HANDOFF_DEPTH,
  buildSensitiveCredentialIronLawPrompt,
  channelHasCapableMember,
  detectActionableAgentRelayPlan,
  detectCapabilityRefusal,
  detectRequestedWriteCapability,
  ensureAgentChatSchema,
  getRoomById,
  maybeTriggerAgentMentionRelay,
  parseAndStripWorkflowDirectives,
  resolveCapableRole,
  sanitizeScheduleResultSeedMeta,
} from '../server/routes/agent-chat.mjs';
import { createMcpToken } from '../server/routes/mcp.mjs';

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
  return sendHttp(port, {
    method: 'POST',
    path: '/api/mcp',
    headers: {
      'Content-Type': 'application/json',
      ...(rawToken ? { Authorization: `Bearer ${rawToken}` } : {}),
      ...extraHeaders,
    },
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

function collectEmptyEnums(node, pathPrefix = '$', found = []) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node.enum)) {
    for (const val of node.enum) {
      if (val === '') {
        found.push(`${pathPrefix}.enum`);
      }
    }
  }
  for (const [k, v] of Object.entries(node)) {
    if (v && typeof v === 'object') {
      collectEmptyEnums(v, `${pathPrefix}.${k}`, found);
    }
  }
  return found;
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
    roleIds = ['*'],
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
// 1. skill_upsert Schema, Permission Checks, Backup Audit & Create/Update
// =============================================================================

test('skill_upsert schema has zero empty enum strings and proper write/readOnly metadata', () => {
  assert.equal(isSkillToolName('skill_upsert'), true);
  const spec = SKILL_TOOL_SPECS.find((s) => s.name === 'skill_upsert');
  assert.ok(spec, 'SKILL_TOOL_SPECS must contain skill_upsert');
  assert.equal(spec.scope, 'write');
  assert.equal(spec.readOnly, false);

  const mcpDef = SKILL_WRITE_TOOL_MCP_DEFS.find((d) => d.name === 'skill_upsert');
  assert.ok(mcpDef, 'SKILL_WRITE_TOOL_MCP_DEFS must contain skill_upsert');
  assert.equal(mcpDef.scope, 'write');
  assert.equal(mcpDef.annotations?.readOnlyHint, false);

  const openaiDef = SKILL_WRITE_TOOL_OPENAI_DEFS.find((d) => d.function?.name === 'skill_upsert');
  assert.ok(openaiDef, 'SKILL_WRITE_TOOL_OPENAI_DEFS must contain skill_upsert');

  for (const def of [...SKILL_TOOL_SPECS, ...ALL_SKILL_TOOL_OPENAI_DEFS, ...ALL_SKILL_TOOL_MCP_DEFS]) {
    const emptyEnums = collectEmptyEnums(def);
    assert.deepEqual(
      emptyEnums,
      [],
      `Schema for ${def.name || def.function?.name} must never contain empty string "" in any enum`
    );
  }
});

test('skill_upsert enforces permissions, records skill_backup audit on update, and supports create + markdown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-skill-upsert-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-skill-upsert-token',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
  });

  try {
    ensureAgentChatSchema(app.db);
    insertSkillRow(app.db, {
      id: 'sk-ui-1',
      name: 'UI 设计规范',
      command: '/ui',
      category: 'design',
      description: '旧版 UI 视觉与布局规范',
      instruction: '旧版指令：使用基础暗色主题。',
      enabled: 1,
      roleIds: ['chief', 'developer'],
      sourceUrl: 'https://example.com/ui-v1',
    });

    // Permission checks
    assert.equal(canWriteSkills({ roleId: 'chief' }), true);
    assert.equal(canWriteSkills({ roleId: 'developer' }), true);
    assert.equal(canWriteSkills({ roleId: 'operator' }), true);
    assert.equal(canWriteSkills({ roleId: 'researcher' }), false);
    assert.equal(canWriteSkills({ roleId: 'chief', roomPermissionMode: 'sandbox' }), false);
    assert.equal(canWriteSkills({ roleId: 'custom_role', coreScopes: ['write'] }), true);

    // 1) Denied for researcher (read-only) with capability_handoff hint
    const deniedResearcher = executeSkillTool(
      'skill_upsert',
      { command: '/ui', instruction: '试图越权写入' },
      { db: app.db, roleId: 'researcher' }
    );
    assert.equal(deniedResearcher.ok, false);
    assert.equal(deniedResearcher.statusCode, 403);
    assert.match(deniedResearcher.error, /群管家|capability_handoff/);

    // 2) Denied in sandbox mode even for chief
    const deniedSandbox = executeSkillTool(
      'skill_upsert',
      { command: '/ui', instruction: '沙箱中禁止写入' },
      { db: app.db, roleId: 'chief', roomPermissionMode: 'sandbox', allowSkillWrite: true }
    );
    assert.equal(deniedSandbox.ok, false);
    assert.equal(deniedSandbox.statusCode, 403);
    assert.match(deniedSandbox.error, /沙箱|sandbox/i);

    // 3) Update existing skill by bare command ("ui") with automatic backup audit
    const updated = executeSkillTool(
      'skill_upsert',
      {
        command: 'ui',
        description: '新版 UI 视觉与无障碍规范',
        instruction: '新版指令：统一使用高对比度变量、毛玻璃层级与键盘可访问焦点环。',
        reason: '融合最新前端设计评审结论',
      },
      { db: app.db, roleId: 'chief', actor: 'chief' }
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.action, 'updated');
    assert.equal(updated.backupRecorded, true);
    assert.equal(updated.skill.id, 'sk-ui-1');
    assert.equal(updated.skill.command, '/ui');
    assert.equal(updated.skill.description, '新版 UI 视觉与无障碍规范');
    assert.match(updated.skill.instruction, /高对比度变量/);
    assert.deepEqual(updated.skill.roleIds, ['chief', 'developer']);

    // Verify backup audit entry stored the exact previous version
    const audits = app.db.db
      .prepare("SELECT action, target, detail FROM audit_logs WHERE target = 'sk-ui-1' ORDER BY id ASC")
      .all();
    const backupAudit = audits.find((a) => a.action === 'skill_backup');
    assert.ok(backupAudit, 'must record skill_backup audit before updating');
    const parsedBackup = JSON.parse(backupAudit.detail);
    assert.equal(parsedBackup.reason, '融合最新前端设计评审结论');
    assert.equal(parsedBackup.previous.id, 'sk-ui-1');
    assert.equal(parsedBackup.previous.instruction, '旧版指令：使用基础暗色主题。');
    assert.equal(parsedBackup.previous.description, '旧版 UI 视觉与布局规范');
    assert.ok(
      audits.some((a) => a.action === 'skill_upsert'),
      'must also record skill_upsert audit'
    );

    // 4) Create new skill via SKILL.md markdown
    const created = executeSkillTool(
      'skill_upsert',
      {
        markdown: [
          '---',
          'name: 架构评审清单',
          'command: arch-review',
          'category: coding',
          'description: 评审后端架构耦合与边界',
          '---',
          '# 架构评审清单',
          '1. 核查数据流与事务边界。',
          '2. 核查权限最小化原则。',
        ].join('\n'),
      },
      { db: app.db, roleId: 'developer' }
    );
    assert.equal(created.ok, true);
    assert.equal(created.action, 'created');
    assert.equal(created.skill.name, '架构评审清单');
    assert.equal(created.skill.command, '/arch-review');
    assert.equal(created.skill.category, 'coding');
    assert.deepEqual(created.skill.roleIds, ['*']);
    assert.match(created.skill.instruction, /核查权限最小化原则/);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 2. Anti-Admin-Token Guard (Unit + Prompt + MCP vault_request_secret)
// =============================================================================

test('Anti-admin-token guard blocks kuro_hub_admin_token & internal /api/agent-chat/ captures while allowing external secrets', async () => {
  // Unit guard checks
  assert.equal(
    checkSelfAdminTokenCaptureGuard({ secretKey: 'kuro_hub_admin_token' }).blocked,
    true
  );
  assert.equal(
    checkSelfAdminTokenCaptureGuard({ key: 'vault://kuro_hub_admin_token' }).blocked,
    true
  );
  assert.equal(
    checkSelfAdminTokenCaptureGuard({ targetKey: 'homenet_admin_token' }).blocked,
    true
  );
  assert.equal(
    checkSelfAdminTokenCaptureGuard({
      secretKey: 'my_custom_key',
      reason: '需要调用 PUT /api/agent-chat/skills/sk-1 更新技能',
    }).blocked,
    true
  );
  assert.equal(
    checkSelfAdminTokenCaptureGuard({
      secretKey: 'cloudflare_api_token',
      targetHost: 'api.cloudflare.com',
      reason: '刷新 DNS 解析记录',
    }).blocked,
    false
  );

  // Prompt iron law check
  const promptText = buildSensitiveCredentialIronLawPrompt({ roleId: 'chief', isMultiRole: true });
  assert.match(promptText, /kuro_hub_admin_token/);
  assert.match(promptText, /skill_upsert/);
  assert.match(promptText, /capability_handoff/);

  // MCP runtime E2E check for vault_request_secret & skill_upsert scope isolation
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-mcp-guard-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-mcp-guard-token',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
  });
  const { port } = await app.start();

  try {
    const rwToken = createMcpToken(app.db, {
      name: 'RW-Skill-Guard',
      scopes: ['read', 'write'],
    }).rawToken;
    const readToken = createMcpToken(app.db, {
      name: 'Read-Only-Guard',
      scopes: ['read'],
    }).rawToken;

    // 1) Read-only token must NOT see skill_upsert; RW token MUST see skill_upsert
    const readList = await postMcpRpc(port, readToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const readNames = new Set(readList.json.result.tools.map((t) => t.name));
    assert.equal(readNames.has('skill_upsert'), false);

    const rwList = await postMcpRpc(port, rwToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const rwNames = new Set(rwList.json.result.tools.map((t) => t.name));
    assert.equal(rwNames.has('skill_upsert'), true);

    // 2) MCP vault_request_secret rejects kuro_hub_admin_token capture
    const blockedRes = await postMcpRpc(port, rwToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'vault_request_secret',
        arguments: {
          secret_key: 'kuro_hub_admin_token',
          reason: '更新 /ui 技能',
        },
      },
    });
    assert.equal(blockedRes.status, 200);
    assert.equal(blockedRes.json.result.isError, true);
    const errPayload = JSON.parse(blockedRes.json.result.content[0].text);
    assert.match(errPayload.error, /skill_upsert/);
    assert.match(errPayload.error, /群管家/);

    // 3) MCP skill_upsert succeeds for chief (write scope)
    const createRes = await postMcpRpc(
      port,
      rwToken,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'skill_upsert',
          arguments: {
            name: 'MCP 新建技能',
            command: '/mcp-test',
            instruction: '通过原生 MCP skill_upsert 写入的指令正文。',
          },
        },
      },
      { 'X-Homenet-Role': 'chief' }
    );
    assert.equal(createRes.json.result.isError, false);
    const createdData = JSON.parse(createRes.json.result.content[0].text);
    assert.equal(createdData.ok, true);
    assert.equal(createdData.action, 'created');
    assert.equal(createdData.skill.command, '/mcp-test');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. detectCapabilityRefusal, resolveCapableRole & Directive Parsing
// =============================================================================

test('detectCapabilityRefusal catches real researcher refusal wording and avoids false positives', () => {
  // Exact real-world @调研员 refusal wording
  const realResearcherReply =
    '我当前角色（调研员）只有只读技能查询工具（skill_list / skill_load），没有技能写入工具，无法直接更新 /ui 技能。如需通过 PUT /api/agent-chat/skills 更新，需要授权凭据 kuro_hub_admin_token。';
  const r1 = detectCapabilityRefusal(realResearcherReply, [
    { tool: 'skill_load', status: 'ok' },
  ]);
  assert.equal(r1.detected, true);
  assert.equal(r1.requiredCapability, 'skill_write');
  assert.ok(r1.reason.length > 0);

  // Ops write refusal
  const r2 = detectCapabilityRefusal(
    '我当前角色无写入权限，无法直接重启 Docker 容器或修改 OpenLucky 反代规则，超出我的能力边界。',
    []
  );
  assert.equal(r2.detected, true);
  assert.equal(r2.requiredCapability, 'ops_write');

  // Code write refusal
  const r3 = detectCapabilityRefusal(
    '受限于当前只读权限，我无法直接修改仓库代码并提交 Git commit。',
    []
  );
  assert.equal(r3.detected, true);
  assert.equal(r3.requiredCapability, 'code_write');

  // Negative 1: normal completed informational reply
  const n1 = detectCapabilityRefusal(
    '我已经帮您完成调研：前端卡片建议使用 12px 圆角与柔和阴影，对比度保持在 4.5:1 以上。',
    []
  );
  assert.equal(n1.detected, false);

  // Negative 2: informational explanation of role architecture (no blocked action)
  const n2 = detectCapabilityRefusal(
    '在 Kuro Hub 权限设计中，调研员默认定位为只读角色，群管家与运维专员具备写权限。',
    []
  );
  assert.equal(n2.detected, false);

  // Negative 3: write tool actually succeeded during the turn
  const n3 = detectCapabilityRefusal(realResearcherReply, [
    { tool: 'skill_upsert', status: 'ok' },
  ]);
  assert.equal(n3.detected, false);
});

test('resolveCapableRole, parseAndStripWorkflowDirectives & detectActionableAgentRelayPlan handle capability_handoff', () => {
  assert.equal(
    resolveCapableRole({
      requiredCapability: 'skill_write',
      userText: '帮我更新 /ui 技能',
      enabledRoles: BUILTIN_DSH_ROLES,
    }),
    'chief'
  );
  assert.equal(
    resolveCapableRole({
      requiredCapability: 'skill_write',
      userText: '请 @开发员 更新 /ui 技能',
      enabledRoles: BUILTIN_DSH_ROLES,
    }),
    'developer'
  );
  assert.equal(
    resolveCapableRole({
      requiredCapability: 'ops_write',
      userText: '重启反代容器',
      enabledRoles: BUILTIN_DSH_ROLES,
    }),
    'operator'
  );
  assert.equal(
    resolveCapableRole({
      requiredCapability: 'code_write',
      userText: '修改代码修复 bug',
      enabledRoles: BUILTIN_DSH_ROLES,
    }),
    'developer'
  );
  assert.equal(
    resolveCapableRole({
      requiredCapability: 'ops_write',
      userText: '重启容器',
      enabledRoles: BUILTIN_DSH_ROLES.filter((r) => r.id !== 'operator'),
    }),
    'chief'
  );

  // Directive parsing preserves requiredCapability and strips tag
  const parsed = parseAndStripWorkflowDirectives(
    '我已整理好新版 /ui 技能草稿。\n[[HANDOFF_REQUEST:{"kind":"capability_handoff","targetRole":"chief","requiredCapability":"skill_write","reason":"更新 /ui 技能"}]]'
  );
  assert.equal(parsed.cleanedText, '我已整理好新版 /ui 技能草稿。');
  assert.deepEqual(parsed.handoffRequest, {
    kind: 'capability_handoff',
    targetRole: 'chief',
    requiredCapability: 'skill_write',
    reason: '更新 /ui 技能',
    resumeAfter: true,
  });

  // detectActionableAgentRelayPlan lifts allowedRoleIds restriction for capability_handoff
  const relayPlan = detectActionableAgentRelayPlan(parsed.cleanedText, {
    senderRoleId: 'researcher',
    roles: BUILTIN_DSH_ROLES,
    allowedRoleIds: ['researcher'], // chief NOT yet in room!
    handoffRequest: parsed.handoffRequest,
  });
  assert.ok(relayPlan, 'capability_handoff must bypass room member allowlist');
  assert.equal(relayPlan.targets[0].targetRoleId, 'chief');
  assert.equal(relayPlan.kind, 'capability_handoff');
});

// =============================================================================
// 4. E2E Post-Reply Capability Handoff, Auto-Invite & maxHandoffDepth = 1 Loop Guard
// =============================================================================

test('maybeTriggerAgentMentionRelay auto-invites chief, dispatches capability_handoff, and enforces maxHandoffDepth=1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-cap-handoff-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-cap-handoff-token',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
  });

  try {
    ensureAgentChatSchema(app.db);
    const ts = new Date().toISOString();
    const roomId = 'room-cap-handoff-test';
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_rooms (
          id, name, description, kind, default_role_id, member_role_ids_json,
          continuous_window_sec, created_at, updated_at
        ) VALUES (?, ?, ?, 'channel', 'researcher', ?, 180, ?, ?)
      `)
      .run(roomId, '调研频道', '仅调研员的频道', JSON.stringify(['researcher']), ts, ts);

    // Insert user request + completed researcher refusal message
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, meta_json, traces_json, created_at, updated_at
        ) VALUES (?, ?, 'user', 'admin', 'admin', '', 1, ?, 'completed', '{}', '[]', ?, ?)
      `)
      .run('msg-user-1', roomId, '请把新的配色与字体层级更新到 /ui 技能里', ts, ts);

    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, meta_json, traces_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'researcher', '调研员', 'researcher', 1, ?, 'completed', ?, ?, ?, ?)
      `)
      .run(
        'msg-res-1',
        roomId,
        '我已整理好新版 /ui 规范草稿，但我当前角色（调研员）只有只读技能查询工具，没有技能写入工具，无法直接更新 /ui 技能。',
        JSON.stringify({ triggerMessageId: 'msg-user-1' }),
        JSON.stringify([{ tool: 'skill_load', status: 'ok' }]),
        ts,
        ts
      );

    // Trigger post-reply relay
    const dispatchedId = await maybeTriggerAgentMentionRelay({
      db: app.db,
      dsh: app.dsh,
      roomId,
      sourceMsgId: 'msg-res-1',
    });
    assert.ok(dispatchedId, 'must dispatch chief capability_handoff follow-up');

    // 1) chief must be auto-invited into room.memberRoleIds
    const updatedRoom = getRoomById(app.db, roomId);
    assert.ok(
      updatedRoom.memberRoleIds.includes('chief'),
      `expected chief to be auto-invited, got ${JSON.stringify(updatedRoom.memberRoleIds)}`
    );
    assert.ok(updatedRoom.memberRoleIds.includes('researcher'));

    // 2) Dispatched message must belong to chief with capabilityHandoffDepth === 1
    const followRow = app.db.db
      .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
      .get(dispatchedId);
    assert.ok(followRow);
    assert.equal(followRow.role_id, 'chief');
    assert.equal(followRow.route_mode, 'capability_handoff');
    const followMeta = JSON.parse(followRow.meta_json || '{}');
    assert.equal(followMeta.capabilityHandoffDepth, MAX_CAPABILITY_HANDOFF_DEPTH);
    assert.equal(followMeta.capabilityHandoffFrom, 'researcher');
    assert.equal(followMeta.requiredCapability, 'skill_write');

    // 3) Atomic claim prevents duplicate trigger on same source message
    const dupRes = await maybeTriggerAgentMentionRelay({
      db: app.db,
      dsh: app.dsh,
      roomId,
      sourceMsgId: 'msg-res-1',
    });
    assert.equal(dupRes, null, 're-triggering on already claimed source message must be a no-op');

    // 4) Hard loop guard: a depth=1 message completing with refusal text MUST NOT trigger depth=2
    app.db.db
      .prepare(
        "UPDATE agent_chat_messages SET status = 'completed', role_id = 'developer', content = ? WHERE id = ?"
      )
      .run('我当前只有只读权限，没有写入工具，无法直接更新 /ui 技能。', dispatchedId);

    const depth2Res = await maybeTriggerAgentMentionRelay({
      db: app.db,
      dsh: app.dsh,
      roomId,
      sourceMsgId: dispatchedId,
    });
    assert.equal(depth2Res, null, 'maxHandoffDepth=1 must prevent chained capability handoff loops');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 5. Gateway Role-Gated skill_upsert Exposure, Pre-Dispatch Auto-Join & Schedule Seed Meta
// =============================================================================

test('Gateway exposes skill_upsert only to authorized non-sandbox roles, Step 2b/2c broadens write capability, and POST /messages whitelists schedule_result seedMeta', async () => {
  // Unit check for sanitizeScheduleResultSeedMeta
  assert.equal(sanitizeScheduleResultSeedMeta({ seedKind: 'other', taskName: 'x' }), null);
  const sanitized = sanitizeScheduleResultSeedMeta({
    seedKind: 'schedule_result',
    scheduleRunId: 'run-99',
    taskName: '每日巡检\n报告',
    timeStr: '2026-12-14 08:00',
    statusLabel: '成功',
    modelStr: 'gpt-5',
    injectedAdminFlag: true,
    collabBatchId: 'evil-batch',
  });
  assert.deepEqual(sanitized, {
    seedKind: 'schedule_result',
    scheduleRunId: 'run-99',
    taskName: '每日巡检 报告',
    timeStr: '2026-12-14 08:00',
    statusLabel: '成功',
    modelStr: 'gpt-5',
  });
  assert.equal(detectRequestedWriteCapability('帮我更新 /ui 技能'), 'skill_write');
  assert.equal(channelHasCapableMember(['researcher'], 'skill_write'), false);
  assert.equal(channelHasCapableMember(['chief'], 'skill_write'), true);

  // Mock OpenAI Gateway server to capture body.tools for chief vs researcher vs sandbox
  const gwRequests = [];
  const mockGw = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        // ignore
      }
      gwRequests.push({ url: req.url, body });
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ data: [{ id: 'mock-gw-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        if (body?.stream === false) {
          res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
          res.end(
            JSON.stringify({
              id: 'cmpl-nonstream-1',
              model: body?.model || 'mock-gw-model',
              choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
            })
          );
          return;
        }
        const sse = [
          `data: ${JSON.stringify({
            id: 'cmpl-cap-1',
            model: body?.model || 'mock-gw-model',
            choices: [{ index: 0, delta: { role: 'assistant', content: '收到，已完成处理。' } }],
          })}`,
          `data: ${JSON.stringify({
            id: 'cmpl-cap-1',
            model: body?.model || 'mock-gw-model',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          })}`,
          'data: [DONE]',
          '',
        ].join('\n\n');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
        res.end(sse);
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => mockGw.listen(0, '127.0.0.1', resolve));
  const gwPort = mockGw.address().port;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-seed-and-gw-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-seed-gw-token',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    MODEL_GATEWAY_URL: `http://127.0.0.1:${gwPort}/v1`,
    MODEL_GATEWAY_API_KEY: 'mock-gw-key',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);

    // Create a channel with ONLY researcher
    const createRoomRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie },
      body: {
        name: '纯调研频道',
        kind: 'channel',
        defaultRoleId: 'researcher',
        memberRoleIds: ['researcher'],
      },
    });
    assert.equal(createRoomRes.status, 201);
    const channelId = createRoomRes.json.room.id;

    // 1) POST message with schedule_result seedMeta AND explicit @researcher -> researcher must NOT get skill_upsert
    gwRequests.length = 0;
    const msgRes1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: cookie },
      body: {
        content: '@调研员 帮我梳理一下定时任务结果里的重点',
        seedMeta: {
          seedKind: 'schedule_result',
          scheduleRunId: 'run-777',
          taskName: '每日巡检任务',
          timeStr: '2026-12-14 09:00',
          statusLabel: '成功',
          modelStr: 'mock-gw-model',
          evilField: 'should-be-dropped',
        },
      },
    });
    assert.equal(msgRes1.status, 201);
    const userMeta1 = msgRes1.json.userMessage.meta;
    assert.equal(userMeta1.seedKind, 'schedule_result');
    assert.equal(userMeta1.scheduleRunId, 'run-777');
    assert.equal(userMeta1.taskName, '每日巡检任务');
    assert.equal(userMeta1.timeStr, '2026-12-14 09:00');
    assert.equal(userMeta1.statusLabel, '成功');
    assert.equal(userMeta1.modelStr, 'mock-gw-model');
    assert.equal(userMeta1.evilField, undefined);

    const resCall = await waitFor(() =>
      gwRequests.find((r) => r.url === '/v1/chat/completions' && r.body?.stream !== false)
    );
    assert.ok(resCall, 'expected gateway call for researcher');
    const researcherTools = (resCall.body?.tools || []).map((t) => t.function?.name);
    assert.ok(researcherTools.includes('skill_list'));
    assert.ok(researcherTools.includes('skill_load'));
    assert.equal(
      researcherTools.includes('skill_upsert'),
      false,
      'researcher MUST NOT receive skill_upsert in gateway tools'
    );

    // Wait for researcher turn to finish before next send
    await waitFor(async () => {
      const m = await sendHttp(port, {
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (m.json?.messages || []).some(
        (x) => x.senderType === 'agent' && x.status === 'completed'
      );
    });

    // 2) Send skill-update message WITHOUT @mention into researcher-only channel -> Step 2b/2c auto-joins chief & chief gets skill_upsert!
    gwRequests.length = 0;
    const msgRes2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: cookie },
      body: {
        content: '请帮我更新 /ui 技能，把新的卡片阴影规范写进去',
      },
    });
    assert.equal(msgRes2.status, 201);
    assert.equal(msgRes2.json.routing.primaryRoleId, 'chief');
    assert.ok(
      msgRes2.json.room.memberRoleIds.includes('chief'),
      'Step 2c must auto-join chief when channel lacks skill_write capability'
    );

    const chiefCall = await waitFor(() =>
      gwRequests.find((r) => r.url === '/v1/chat/completions' && r.body?.stream !== false)
    );
    assert.ok(chiefCall, 'expected gateway call for chief');
    const chiefTools = (chiefCall.body?.tools || []).map((t) => t.function?.name);
    assert.ok(
      chiefTools.includes('skill_upsert'),
      'chief MUST receive skill_upsert in normal room gateway tools'
    );

    // 3) Switch room to sandbox mode -> even chief MUST NOT receive skill_upsert!
    await waitFor(async () => {
      const m = await sendHttp(port, {
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (m.json?.messages || []).every((x) => x.status !== 'running' && x.status !== 'queued');
    });

    const patchSandbox = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${channelId}`,
      headers: { Cookie: cookie },
      body: { permissionMode: 'sandbox' },
    });
    assert.equal(patchSandbox.status, 200);

    gwRequests.length = 0;
    const msgRes3 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: cookie },
      body: { content: '@群管家 查看当前技能目录' },
    });
    assert.equal(msgRes3.status, 201);

    const sandboxCall = await waitFor(() =>
      gwRequests.find((r) => r.url === '/v1/chat/completions' && r.body?.stream !== false)
    );
    assert.ok(sandboxCall, 'expected gateway call in sandbox mode');
    const sandboxTools = (sandboxCall.body?.tools || []).map((t) => t.function?.name);
    assert.equal(
      sandboxTools.includes('skill_upsert'),
      false,
      'chief MUST NOT receive skill_upsert in sandbox room'
    );
  } finally {
    await app.stop();
    await new Promise((resolve) => mockGw.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
