import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server/index.mjs';
import {
  ASSISTANT_ROOM_ID,
  buildSubagentPromptGuidance,
  countPendingInteractiveMessages,
  ensureAgentChatSchema,
  getRoomById,
  listSubagentsForParent,
  recycleSubagentsForParentRoom,
} from '../server/routes/agent-chat.mjs';
import { createMcpToken, getMcpToolsCatalog } from '../server/routes/mcp.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sendHttp(port, { method = 'GET', path: reqPath, headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload =
      body === null || body === undefined
        ? null
        : typeof body === 'string' || Buffer.isBuffer(body)
          ? body
          : JSON.stringify(body);
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payload !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { hostname: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            json,
            text: buf.toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function postMcpRpc(port, token, payload, extraHeaders = {}) {
  return sendHttp(port, {
    method: 'POST',
    path: '/api/mcp',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: payload,
  });
}

async function waitForSubagentState(port, authHeaders, parentId, subagentId, targetStates, timeoutMs = 5000) {
  const targets = new Set(Array.isArray(targetStates) ? targetStates : [targetStates]);
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const res = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${encodeURIComponent(parentId)}/subagents?includeArchived=1`,
      headers: authHeaders,
    });
    const list = res.json?.subagents || [];
    const hit = list.find((s) => s.id === subagentId) || null;
    last = hit;
    if (hit && targets.has(hit.subagentState)) {
      return hit;
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  throw new Error(
    `Timed out waiting for subagent ${subagentId} state in [${[...targets].join(',')}], last=${last?.subagentState}`
  );
}

test('buildSubagentPromptGuidance emits main-room collaboration hints and depth=1 guard inside subagents', () => {
  const mainHint = buildSubagentPromptGuidance({
    room: { id: 'room-ch-1', kind: 'channel' },
    roleId: 'developer',
  });
  assert.match(mainHint, /hub_subagent_spawn_or_reuse/);
  assert.match(mainHint, /hub_subagent_list/);
  assert.match(mainHint, /hub_subagent_read/);
  assert.match(mainHint, /hub_subagent_send/);
  assert.match(mainHint, /3 个/);

  const subHint = buildSubagentPromptGuidance({
    room: { id: 'room-sub-1', kind: 'subagent' },
    roleId: 'researcher',
  });
  assert.match(subHint, /depth=1/);
  assert.match(subHint, /严禁再派生/);
});

test('Multi-member channel subagents, per-role cap=3, role-scoped hot cache, DELETE subagent & session recycling', async (t) => {
  const dataDir = makeTempDir('homenet-subagent-cache-');
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'StrongPassword!2026',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });

  t.after(async () => {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();

  // Verify owner_role_id column exists and schema migration is idempotent
  ensureAgentChatSchema(app.db);
  const roomCols = app.db.db
    .prepare('PRAGMA table_info(agent_chat_rooms)')
    .all()
    .map((c) => c.name);
  assert.ok(roomCols.includes('owner_role_id'), 'agent_chat_rooms must include owner_role_id column');

  // Login
  const loginRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username: 'admin', password: 'StrongPassword!2026' },
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const csrf = loginRes.json?.csrfToken || '';
  const authHeaders = { Cookie: cookie, 'X-CSRF-Token': csrf };

  // Create a multi-member channel
  const chRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/rooms',
    headers: authHeaders,
    body: {
      name: '全栈研发频道',
      defaultRoleId: 'developer',
      memberRoleIds: ['chief', 'developer', 'operator'],
    },
  });
  assert.equal(chRes.status, 201);
  const chRoomId = chRes.json.room.id;

  // 1. Channel now supports subagents & persists ownerRoleId
  const devSub1Res = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      ownerRoleId: 'developer',
      roleId: 'researcher',
      specialtyKey: 'repo-audit',
      title: '路由代码审计',
      prompt: '检查 agent-chat.mjs 的路由并发处理',
    },
  });
  assert.equal(devSub1Res.status, 201);
  assert.equal(devSub1Res.json.ok, true);
  assert.equal(devSub1Res.json.reused, false);
  const devSub1 = devSub1Res.json.subagent;
  assert.equal(devSub1.parentRoomId, chRoomId);
  assert.equal(devSub1.ownerRoleId, 'developer');
  assert.equal(devSub1.subagentRoleKey, 'repo-audit');
  assert.equal(devSub1Res.json.parentMessage?.meta?.delegatedSubagents?.[0]?.ownerRoleId, 'developer');

  await waitForSubagentState(port, authHeaders, chRoomId, devSub1.id, 'standby');

  // Channel subagents visible in GET /subagents, GET /messages, and /bootstrap subagentsByParent
  const chSubListRes = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
  });
  assert.equal(chSubListRes.status, 200);
  assert.equal(chSubListRes.json.subagents.some((s) => s.id === devSub1.id), true);

  const bootRes = await sendHttp(port, {
    path: '/api/agent-chat/bootstrap',
    headers: authHeaders,
  });
  assert.equal(bootRes.status, 200);
  assert.equal(
    bootRes.json.subagentsByParent?.[chRoomId]?.some((s) => s.id === devSub1.id),
    true
  );

  // 2. Depth=1 guard still rejects spawning inside a subagent
  const nestedRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(devSub1.id)}/subagents`,
    headers: authHeaders,
    body: { title: '套娃子代理', prompt: '禁止嵌套' },
  });
  assert.equal(nestedRes.status, 400);
  assert.match(nestedRes.json.error, /不支持在子代理内再嵌套派生子代理/);

  // 3. Role-scoped standby cache reuse:
  //    - operator with SAME specialtyKey='repo-audit' does NOT reuse developer's standby subagent
  //    - developer with SAME specialtyKey='repo-audit' DOES reuse developer's standby subagent
  const opSub1Res = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      ownerRoleId: 'operator',
      roleId: 'researcher',
      specialtyKey: 'repo-audit',
      title: '运维脚本审计',
      prompt: '检查 systemd 启动参数',
    },
  });
  assert.equal(opSub1Res.status, 201);
  assert.equal(opSub1Res.json.reused, false);
  assert.notEqual(opSub1Res.json.subagent.id, devSub1.id);
  assert.equal(opSub1Res.json.subagent.ownerRoleId, 'operator');
  await waitForSubagentState(port, authHeaders, chRoomId, opSub1Res.json.subagent.id, 'standby');

  const devReuseRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      ownerRoleId: 'developer',
      roleId: 'researcher',
      specialtyKey: 'repo-audit',
      prompt: '继续核对超时重试分支',
    },
  });
  assert.equal(devReuseRes.status, 201);
  assert.equal(devReuseRes.json.reused, true);
  assert.equal(devReuseRes.json.subagent.id, devSub1.id);
  assert.equal(devReuseRes.json.subagent.reuseCount, 1);
  await waitForSubagentState(port, authHeaders, chRoomId, devSub1.id, 'standby');

  // 4. Per-role concurrency cap = 3 while running
  app.db.db
    .prepare("INSERT OR REPLACE INTO agent_chat_config (key, value, updated_at) VALUES ('demo_exec_delay_ms', '4000', ?)")
    .run(new Date().toISOString());

  const runIds = [];
  for (let i = 1; i <= 3; i++) {
    const r = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
      headers: authHeaders,
      body: {
        ownerRoleId: 'developer',
        roleId: 'researcher',
        specialtyKey: `parallel-${i}`,
        title: `并行排查 ${i}`,
        prompt: `执行独立慢任务 #${i}`,
        forceNew: true,
      },
    });
    assert.equal(r.status, 201, `subagent #${i} should succeed`);
    assert.equal(r.json.subagent.subagentState, 'running');
    runIds.push(r.json.subagent.id);
  }

  // 4th concurrent running subagent for developer MUST fail with 409
  const capHitRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      ownerRoleId: 'developer',
      roleId: 'researcher',
      specialtyKey: 'parallel-4',
      title: '第 4 个并发',
      prompt: '应触发并发上限',
      forceNew: true,
    },
  });
  assert.equal(capHitRes.status, 409);
  assert.match(capHitRes.json.error, /已达上限（3 个）/);

  // Another role (operator) in the SAME channel is NOT blocked by developer's cap
  const opConcurrentRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      ownerRoleId: 'operator',
      roleId: 'operator',
      specialtyKey: 'ops-run',
      title: '运维独立慢任务',
      prompt: '运维同时运行不受开发员上限影响',
      forceNew: true,
    },
  });
  assert.equal(opConcurrentRes.status, 201);
  assert.equal(opConcurrentRes.json.subagent.subagentState, 'running');

  // 5. DELETE /api/agent-chat/rooms/:id/subagents/:subagentId cancels & archives and frees slot
  const delOneRes = await sendHttp(port, {
    method: 'DELETE',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents/${encodeURIComponent(runIds[0])}`,
    headers: authHeaders,
  });
  assert.equal(delOneRes.status, 200);
  assert.deepEqual(delOneRes.json, { ok: true, subagentId: runIds[0], archived: true });
  const deletedSubRoom = getRoomById(app.db, runIds[0]);
  assert.equal(deletedSubRoom.archived, true);
  assert.equal(deletedSubRoom.subagentState, 'cancelled');

  // 6. POST /api/agent-chat/rooms/:id/clear recycles all remaining non-archived subagents
  const clearRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/clear`,
    headers: authHeaders,
    body: { reason: '开启全新上下文' },
  });
  assert.equal(clearRes.status, 200);
  assert.ok(clearRes.json.recycledSubagents >= 4);
  assert.equal(listSubagentsForParent(app.db, chRoomId, { includeArchived: false }).length, 0);

  // Restore fast demo execution
  app.db.db
    .prepare("INSERT OR REPLACE INTO agent_chat_config (key, value, updated_at) VALUES ('demo_exec_delay_ms', '0', ?)")
    .run(new Date().toISOString());

  // 7. Parent archive recycles child subagents (including running ones)
  const freshSubRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      ownerRoleId: 'developer',
      specialtyKey: 'archive-test',
      title: '归档回收测试',
      prompt: '用于验证父频道归档时自动回收',
    },
  });
  assert.equal(freshSubRes.status, 201);
  const freshSubId = freshSubRes.json.subagent.id;
  await waitForSubagentState(port, authHeaders, chRoomId, freshSubId, 'standby');

  const archiveChRes = await sendHttp(port, {
    method: 'PATCH',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}`,
    headers: authHeaders,
    body: { archived: true },
  });
  assert.equal(archiveChRes.status, 200);
  assert.equal(listSubagentsForParent(app.db, chRoomId, { includeArchived: false }).length, 0);
  assert.equal(getRoomById(app.db, freshSubId).archived, true);

  // 8. Parent DELETE cascades cleanly with zero orphans
  const delChRes = await sendHttp(port, {
    method: 'DELETE',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}`,
    headers: authHeaders,
  });
  assert.equal(delChRes.status, 200);
  const remainingCount = app.db.db
    .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_rooms WHERE kind = 'subagent' AND parent_room_id = ?")
    .get(chRoomId)?.cnt;
  assert.equal(remainingCount, 0);
});

test('Unresolved interactive messages keep session workState=awaiting_user until dismissed, replied, or cleared', async (t) => {
  const dataDir = makeTempDir('homenet-pending-interaction-');
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'StrongPassword!2026',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });

  t.after(async () => {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();

  const loginRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username: 'admin', password: 'StrongPassword!2026' },
  });
  const cookie = (loginRes.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const csrf = loginRes.json?.csrfToken || '';
  const authHeaders = { Cookie: cookie, 'X-CSRF-Token': csrf };

  const dmRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/dm',
    headers: authHeaders,
    body: { roleId: 'developer' },
  });
  const roomId = dmRes.json.room.id;

  const insertMsg = app.db.db.prepare(`
    INSERT INTO agent_chat_messages (
      id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
      content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
      dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
      usage_json, meta_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'completed', '', 'null', '', '', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
  `);

  const baseMs = Date.now();
  const t1 = new Date(baseMs).toISOString();
  const t2 = new Date(baseMs + 1000).toISOString();
  const t3 = new Date(baseMs + 2000).toISOString();
  const t4 = new Date(baseMs + 3000).toISOString();

  // Non-blocking informational uiBlocks (metrics) should remain idle
  insertMsg.run(
    'msg-info-only',
    roomId,
    'agent',
    'developer',
    '开发员',
    'developer',
    '当前指标概览',
    JSON.stringify({ uiBlocks: [{ type: 'metrics', title: 'CPU', items: [{ label: 'Usage', value: '12%' }] }] }),
    t1,
    t1
  );
  assert.equal(countPendingInteractiveMessages(app.db, roomId), 0);
  assert.equal(getRoomById(app.db, roomId).workState, 'idle');

  // Blocking choice_card uiBlock -> pendingInteractionCount=1 & workState='awaiting_user'
  insertMsg.run(
    'msg-choice-1',
    roomId,
    'agent',
    'developer',
    '开发员',
    'developer',
    '请选择部署方案',
    JSON.stringify({ uiBlocks: [{ type: 'choice_card', title: '选择部署策略', options: ['蓝绿', '金丝雀'] }] }),
    t2,
    t2
  );
  const roomAwaiting = getRoomById(app.db, roomId);
  assert.equal(roomAwaiting.pendingInteractionCount, 1);
  assert.equal(roomAwaiting.workState, 'awaiting_user');

  // Verify enrichRoomsWithSessionStats (GET /api/agent-chat/rooms) matches
  const roomsListRes = await sendHttp(port, {
    path: '/api/agent-chat/rooms',
    headers: authHeaders,
  });
  const listedRoom = roomsListRes.json.rooms.find((r) => r.id === roomId);
  assert.equal(listedRoom?.pendingInteractionCount, 1);
  assert.equal(listedRoom?.workState, 'awaiting_user');

  // POST /api/agent-chat/rooms/:id/messages/:msgId/dismiss-interaction resolves it
  const dismissRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages/msg-choice-1/dismiss-interaction`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(dismissRes.status, 200);
  assert.deepEqual(dismissRes.json, {
    ok: true,
    roomId,
    messageId: 'msg-choice-1',
    interactionDismissed: true,
  });
  const roomAfterDismiss = getRoomById(app.db, roomId);
  assert.equal(roomAfterDismiss.pendingInteractionCount, 0);
  assert.equal(roomAfterDismiss.workState, 'idle');

  // Unresolved secretRequest keeps workState='awaiting_user' until a newer user message arrives
  insertMsg.run(
    'msg-secret-req',
    roomId,
    'agent',
    'guardian',
    '安全守卫',
    'guardian',
    '请提供目标主机的密钥',
    JSON.stringify({ secretRequest: { id: 'sreq-1', secretKey: 'prod_token', status: 'pending' } }),
    t3,
    t3
  );
  assert.equal(getRoomById(app.db, roomId).pendingInteractionCount, 1);
  assert.equal(getRoomById(app.db, roomId).workState, 'awaiting_user');

  // Newer user message resolves pending interaction
  insertMsg.run(
    'msg-user-reply',
    roomId,
    'user',
    'admin',
    'admin',
    '',
    '我已经填完凭据了，继续吧',
    '{}',
    t4,
    t4
  );
  assert.equal(getRoomById(app.db, roomId).pendingInteractionCount, 0);
  assert.equal(getRoomById(app.db, roomId).workState, 'idle');
});

test('MCP subagent tools: scope visibility, spawn_or_reuse, depth=1 guard, list, read, send & recycling', async (t) => {
  const dataDir = makeTempDir('homenet-mcp-subagents-');
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'StrongPassword!2026',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });

  t.after(async () => {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();

  // Verify catalog exposes all 4 subagent tools with <= 32 char names
  const catalog = getMcpToolsCatalog();
  const byName = new Map(catalog.map((tool) => [tool.name, tool]));
  assert.equal(byName.get('hub_subagent_spawn_or_reuse')?.scope, 'write');
  assert.equal(byName.get('hub_subagent_send')?.scope, 'write');
  assert.equal(byName.get('hub_subagent_list')?.scope, 'read');
  assert.equal(byName.get('hub_subagent_read')?.scope, 'read');
  for (const name of [
    'hub_subagent_spawn_or_reuse',
    'hub_subagent_send',
    'hub_subagent_list',
    'hub_subagent_read',
  ]) {
    assert.ok(name.length <= 32);
    assert.equal(byName.get(name)?.domain, 'agent_chat');
  }

  const readTok = createMcpToken(app.db, { name: 'Subagent-RO', scopes: ['read'] }).rawToken;
  const rwTok = createMcpToken(app.db, { name: 'Subagent-RW', scopes: ['read', 'write'] }).rawToken;

  // Read-only token sees list/read only, cannot see or call spawn/send
  const roListRes = await postMcpRpc(port, readTok, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const roNames = new Set((roListRes.json?.result?.tools || []).map((t) => t.name));
  assert.equal(roNames.has('hub_subagent_list'), true);
  assert.equal(roNames.has('hub_subagent_read'), true);
  assert.equal(roNames.has('hub_subagent_spawn_or_reuse'), false);
  assert.equal(roNames.has('hub_subagent_send'), false);

  const roDenyRes = await postMcpRpc(port, readTok, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'hub_subagent_spawn_or_reuse',
      arguments: { parentRoomId: ASSISTANT_ROOM_ID, title: '只读拒绝', prompt: '不应该成功' },
    },
  });
  assert.equal(roDenyRes.json?.result?.isError, true);

  // Read+Write token (as role chief) sees all 4 tools
  const rwListRes = await postMcpRpc(
    port,
    rwTok,
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { 'X-Homenet-Role': 'chief' }
  );
  const rwNames = new Set((rwListRes.json?.result?.tools || []).map((t) => t.name));
  assert.equal(rwNames.has('hub_subagent_spawn_or_reuse'), true);
  assert.equal(rwNames.has('hub_subagent_send'), true);
  assert.equal(rwNames.has('hub_subagent_list'), true);
  assert.equal(rwNames.has('hub_subagent_read'), true);

  // Login to create a multi-member channel for MCP subagent calls
  const loginRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username: 'admin', password: 'StrongPassword!2026' },
  });
  const cookie = (loginRes.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const csrf = loginRes.json?.csrfToken || '';
  const authHeaders = { Cookie: cookie, 'X-CSRF-Token': csrf };

  const chRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/rooms',
    headers: authHeaders,
    body: { name: 'MCP子代理测试频道', defaultRoleId: 'chief', memberRoleIds: ['chief', 'developer'] },
  });
  const chRoomId = chRes.json.room.id;

  // 1. hub_subagent_spawn_or_reuse creates a subagent inside channel
  const spawnRpc = await postMcpRpc(
    port,
    rwTok,
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'hub_subagent_spawn_or_reuse',
        arguments: {
          parentRoomId: chRoomId,
          ownerRoleId: 'chief',
          roleId: 'researcher',
          specialtyKey: 'log-check',
          title: '日志巡检子代理',
          prompt: '排查近 1 小时错误日志',
        },
      },
    },
    { 'X-Homenet-Role': 'chief' }
  );
  assert.equal(spawnRpc.json?.result?.isError, false);
  const spawnData = JSON.parse(spawnRpc.json.result.content[0].text);
  assert.equal(spawnData.ok, true);
  assert.equal(spawnData.reused, false);
  assert.equal(spawnData.ownerRoleId, 'chief');
  assert.equal(spawnData.specialtyKey, 'log-check');
  assert.equal(spawnData.reuseCount, 0);
  const subId = spawnData.subagentId;
  assert.ok(subId.startsWith('room-sub-'));

  // 2. Depth=1 guard via MCP rejects spawning inside a subagent
  const nestedRpc = await postMcpRpc(
    port,
    rwTok,
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'hub_subagent_spawn_or_reuse',
        arguments: {
          parentRoomId: subId,
          title: '嵌套子代理',
          prompt: '应当拒绝',
        },
      },
    },
    { 'X-Homenet-Role': 'chief' }
  );
  assert.equal(nestedRpc.json?.result?.isError, true);
  const nestedErr = JSON.parse(nestedRpc.json.result.content[0].text);
  assert.match(nestedErr.error, /不支持在子代理内再嵌套派生子代理/);

  // Wait until standby
  await waitForSubagentState(port, authHeaders, chRoomId, subId, 'standby');

  // 3. hub_subagent_list reports cachedCount=1 and supports ownerRoleId filtering
  const listRpc = await postMcpRpc(port, readTok, {
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'hub_subagent_list',
      arguments: { parentRoomId: chRoomId, ownerRoleId: 'chief' },
    },
  });
  assert.equal(listRpc.json?.result?.isError, false);
  const listData = JSON.parse(listRpc.json.result.content[0].text);
  assert.equal(listData.ok, true);
  assert.equal(listData.runningCount, 0);
  assert.equal(listData.cachedCount, 1);
  assert.equal(listData.subagents.length, 1);
  assert.equal(listData.subagents[0].id, subId);

  // 4. hub_subagent_read returns metadata + bounded recent messages
  const readRpc = await postMcpRpc(port, readTok, {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: {
      name: 'hub_subagent_read',
      arguments: { subagentId: subId, limit: 4 },
    },
  });
  assert.equal(readRpc.json?.result?.isError, false);
  const readData = JSON.parse(readRpc.json.result.content[0].text);
  assert.equal(readData.ok, true);
  assert.equal(readData.subagent.id, subId);
  assert.equal(readData.subagent.state, 'standby');
  assert.ok(readData.messages.length >= 2);
  assert.ok(readData.messages.length <= 4);

  // 5. hub_subagent_send wakes standby subagent and increments reuseCount -> 1
  const sendRpc = await postMcpRpc(
    port,
    rwTok,
    {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'hub_subagent_send',
        arguments: {
          subagentId: subId,
          message: '补充核对告警阈值',
        },
      },
    },
    { 'X-Homenet-Role': 'chief' }
  );
  assert.equal(sendRpc.json?.result?.isError, false);
  const sendData = JSON.parse(sendRpc.json.result.content[0].text);
  assert.equal(sendData.ok, true);
  assert.equal(sendData.subagentId, subId);
  assert.equal(sendData.reused, true);
  assert.equal(sendData.reuseCount, 1);

  await waitForSubagentState(port, authHeaders, chRoomId, subId, 'standby');

  // 6. Calling hub_subagent_spawn_or_reuse again with same ownerRoleId + specialtyKey auto-reuses -> reuseCount=2
  const reuseRpc = await postMcpRpc(
    port,
    rwTok,
    {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'hub_subagent_spawn_or_reuse',
        arguments: {
          parentRoomId: chRoomId,
          ownerRoleId: 'chief',
          roleId: 'researcher',
          specialtyKey: 'log-check',
          title: '日志巡检子代理',
          prompt: '再查一次最近 5 分钟日志',
        },
      },
    },
    { 'X-Homenet-Role': 'chief' }
  );
  assert.equal(reuseRpc.json?.result?.isError, false);
  const reuseData = JSON.parse(reuseRpc.json.result.content[0].text);
  assert.equal(reuseData.ok, true);
  assert.equal(reuseData.reused, true);
  assert.equal(reuseData.subagentId, subId);
  assert.equal(reuseData.reuseCount, 2);

  await waitForSubagentState(port, authHeaders, chRoomId, subId, 'standby');

  // 7. Direct recycleSubagentsForParentRoom archives cached subagents cleanly
  const recycled = recycleSubagentsForParentRoom(app.db, chRoomId, { reason: 'unit_close' });
  assert.equal(recycled.recycledCount, 1);
  assert.equal(recycled.cancelledCount, 0);
  assert.equal(getRoomById(app.db, subId).archived, true);
});

test('Retry message deletes old assistant replies (assistant retry, user retry with meta & contiguous fallback, POST replace) and broadcasts message_deleted SSE', async (t) => {
  const dataDir = makeTempDir('homenet-retry-delete-');
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'StrongPassword!2026',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });

  const { port } = await app.start();

  // Login
  const loginRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username: 'admin', password: 'StrongPassword!2026' },
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const csrf = loginRes.json?.csrfToken || '';
  const authHeaders = { Cookie: cookie, 'X-CSRF-Token': csrf };

  // Open SSE stream to capture message_deleted broadcasts
  const sseEvents = [];
  const sseReq = await new Promise((resolve, reject) => {
    let buf = '';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: 'GET',
        path: '/api/agent-chat/events',
        headers: { Accept: 'text/event-stream', Cookie: cookie },
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          let idx = buf.indexOf('\n\n');
          while (idx >= 0) {
            const raw = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let evName = 'message';
            const dataLines = [];
            for (const line of raw.split(/\r?\n/)) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              try {
                sseEvents.push({ event: evName, data: JSON.parse(dataLines.join('\n')) });
              } catch {
                sseEvents.push({ event: evName, data: dataLines.join('\n') });
              }
            }
            idx = buf.indexOf('\n\n');
          }
        });
        resolve(req);
      }
    );
    req.on('error', reject);
    req.end();
  });

  t.after(async () => {
    sseReq.destroy();
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // Create a room
  const roomRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/rooms',
    headers: authHeaders,
    body: {
      name: '重试删除验证房',
      defaultRoleId: 'developer',
      memberRoleIds: ['chief', 'developer', 'researcher'],
    },
  });
  assert.equal(roomRes.status, 201);
  const roomId = roomRes.json.room.id;

  const insertMsg = ({
    id,
    senderType,
    roleId = '',
    content = '',
    status = 'completed',
    replyToMsgId = '',
    meta = {},
    createdAt,
  }) => {
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'null', 'dm', 'dm', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        id,
        roomId,
        senderType,
        senderType === 'user' ? 'admin' : roleId || 'developer',
        senderType === 'user' ? 'admin' : roleId || 'developer',
        roleId,
        content,
        status,
        replyToMsgId,
        JSON.stringify(meta),
        createdAt,
        createdAt
      );
  };

  const baseMs = Date.now() - 60000;
  const iso = (offsetMs) => new Date(baseMs + offsetMs).toISOString();

  // Seed Turn 1 (Case A: assistant message retry)
  insertMsg({ id: 'u1', senderType: 'user', content: '检查网络延迟', createdAt: iso(1000) });
  insertMsg({
    id: 'a1-old',
    senderType: 'agent',
    roleId: 'developer',
    content: '旧回答 1',
    status: 'completed',
    replyToMsgId: 'u1',
    meta: { triggerMessageId: 'u1' },
    createdAt: iso(2000),
  });

  // Case A1: Retry completed assistant message -> old assistant reply deleted, user msg kept
  sseEvents.length = 0;
  const retryA1 = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages/a1-old/retry`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(retryA1.status, 200);
  assert.deepEqual(retryA1.json.deletedMessageIds, ['a1-old']);
  assert.equal(retryA1.json.cleanedFailedMsgId, 'a1-old');
  assert.equal(
    app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a1-old'),
    undefined
  );
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('u1'));
  await new Promise((r) => setTimeout(r, 40));
  const delEvA1 = sseEvents.find(
    (e) => e.event === 'message_deleted' && e.data?.messageId === 'a1-old'
  );
  assert.ok(delEvA1, 'expected message_deleted SSE for a1-old');
  assert.equal(delEvA1.data.roomId, roomId);
  assert.deepEqual(delEvA1.data.deletedIds, ['a1-old']);

  // Case A2: Retry an in-flight running assistant message -> cancelled & deleted
  insertMsg({
    id: 'a1-running',
    senderType: 'agent',
    roleId: 'developer',
    content: '正在执行中…',
    status: 'running',
    replyToMsgId: 'u1',
    meta: { triggerMessageId: 'u1' },
    createdAt: iso(2500),
  });
  const retryRunning = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages/a1-running/retry`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(retryRunning.status, 200);
  assert.deepEqual(retryRunning.json.deletedMessageIds, ['a1-running']);
  assert.equal(
    app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a1-running'),
    undefined
  );
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(
    sseEvents.some((e) => e.event === 'message_deleted' && e.data?.messageId === 'a1-running'),
    'expected message_deleted SSE for a1-running'
  );

  // Seed Turn 2 & Turn 3 (Case B1: user retry with metadata references + subsequent turn preserved)
  insertMsg({ id: 'u2', senderType: 'user', content: '分析路由表配置', createdAt: iso(3000) });
  insertMsg({
    id: 'a2-1',
    senderType: 'agent',
    roleId: 'developer',
    content: '旧多角色回复 1',
    meta: { triggerMessageId: 'u2' },
    createdAt: iso(4000),
  });
  insertMsg({
    id: 'a2-2',
    senderType: 'agent',
    roleId: 'researcher',
    content: '旧多角色回复 2',
    meta: { parentUserMessageId: 'u2' },
    createdAt: iso(4500),
  });
  insertMsg({ id: 'u3', senderType: 'user', content: '后续无关提问', createdAt: iso(5000) });
  insertMsg({
    id: 'a3-keep',
    senderType: 'agent',
    roleId: 'developer',
    content: '后续提问的回复必须保留',
    meta: { triggerMessageId: 'u3' },
    createdAt: iso(6000),
  });

  sseEvents.length = 0;
  const retryU2 = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages/u2/retry`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(retryU2.status, 200);
  assert.deepEqual(retryU2.json.deletedMessageIds.sort(), ['a2-1', 'a2-2']);
  assert.equal(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a2-1'), undefined);
  assert.equal(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a2-2'), undefined);
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('u2'));
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('u3'));
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a3-keep'));
  await new Promise((r) => setTimeout(r, 40));
  const delU2Events = sseEvents.filter((e) => e.event === 'message_deleted');
  assert.deepEqual(
    delU2Events.map((e) => e.data?.messageId).sort(),
    ['a2-1', 'a2-2']
  );

  // Seed Turn 4 & Turn 5 (Case B2: user retry contiguous fallback with no metadata/replyToMsgId)
  insertMsg({ id: 'u4', senderType: 'user', content: '无元数据旧提问', createdAt: iso(7000) });
  insertMsg({
    id: 'a4-legacy-1',
    senderType: 'agent',
    roleId: 'developer',
    content: '旧无元数据回复 1',
    replyToMsgId: '',
    meta: {},
    createdAt: iso(8000),
  });
  insertMsg({
    id: 'a4-legacy-2',
    senderType: 'assistant',
    roleId: 'researcher',
    content: '旧无元数据回复 2',
    replyToMsgId: '',
    meta: {},
    createdAt: iso(8500),
  });
  insertMsg({ id: 'u5', senderType: 'user', content: '下一轮用户提问', createdAt: iso(9000) });
  insertMsg({
    id: 'a5-keep',
    senderType: 'agent',
    roleId: 'developer',
    content: '下一轮回复不可误删',
    replyToMsgId: '',
    meta: {},
    createdAt: iso(10000),
  });

  const retryU4 = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages/u4/retry`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(retryU4.status, 200);
  assert.deepEqual(retryU4.json.deletedMessageIds.sort(), ['a4-legacy-1', 'a4-legacy-2']);
  assert.equal(
    app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a4-legacy-1'),
    undefined
  );
  assert.equal(
    app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a4-legacy-2'),
    undefined
  );
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('u4'));
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('u5'));
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a5-keep'));

  // Case C: POST /api/agent-chat/rooms/:id/messages with replaceMessageIds deletes only assistant rows
  sseEvents.length = 0;
  const postReplaceRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`,
    headers: authHeaders,
    body: {
      content: '重新发送并替换旧回复',
      replaceMessageIds: ['a5-keep', 'u5'],
      skipAutoDivider: true,
    },
  });
  assert.equal(postReplaceRes.status, 201);
  assert.deepEqual(postReplaceRes.json.deletedMessageIds, ['a5-keep']);
  assert.equal(
    app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('a5-keep'),
    undefined
  );
  assert.ok(app.db.db.prepare('SELECT id FROM agent_chat_messages WHERE id = ?').get('u5'));
  await new Promise((r) => setTimeout(r, 40));
  const delPostEv = sseEvents.find(
    (e) => e.event === 'message_deleted' && e.data?.messageId === 'a5-keep'
  );
  assert.ok(delPostEv, 'expected message_deleted SSE on POST /messages with replaceMessageIds');
  assert.deepEqual(delPostEv.data.deletedIds, ['a5-keep']);
});
