import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server/index.mjs';
import {
  ASSISTANT_ROOM_ID,
  extractObservedAcpSubagents,
  parseSubagentSlashCommand,
  syncObservedAcpSubagents,
} from '../server/routes/agent-chat.mjs';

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
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders }, (res) => {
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
        resolve({ status: res.statusCode || 0, headers: res.headers, json, text: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function waitForSubagentState(port, authHeaders, parentId, subagentId, targetStates, timeoutMs = 4000) {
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

test('parseSubagentSlashCommand parses basic, @role, --new, and empty errors', () => {
  assert.deepEqual(parseSubagentSlashCommand('普通消息'), {
    matched: false,
    forceNew: false,
    roleRef: '',
    prompt: '',
    error: '',
  });
  assert.deepEqual(parseSubagentSlashCommand('/subagents 并非子代理命令'), {
    matched: false,
    forceNew: false,
    roleRef: '',
    prompt: '',
    error: '',
  });

  const basic = parseSubagentSlashCommand('/subagent 排查模型网关超时问题');
  assert.equal(basic.matched, true);
  assert.equal(basic.forceNew, false);
  assert.equal(basic.roleRef, '');
  assert.equal(basic.prompt, '排查模型网关超时问题');
  assert.equal(basic.error, '');

  const withRole = parseSubagentSlashCommand('/subagent @researcher 调研缓存策略');
  assert.equal(withRole.matched, true);
  assert.equal(withRole.forceNew, false);
  assert.equal(withRole.roleRef, 'researcher');
  assert.equal(withRole.prompt, '调研缓存策略');
  assert.equal(withRole.error, '');

  const newThenRole = parseSubagentSlashCommand('/subagent --new @开发员 重构路由逻辑');
  assert.equal(newThenRole.matched, true);
  assert.equal(newThenRole.forceNew, true);
  assert.equal(newThenRole.roleRef, '开发员');
  assert.equal(newThenRole.prompt, '重构路由逻辑');
  assert.equal(newThenRole.error, '');

  const roleThenNew = parseSubagentSlashCommand('/subagent @developer --new 补齐单测');
  assert.equal(roleThenNew.matched, true);
  assert.equal(roleThenNew.forceNew, true);
  assert.equal(roleThenNew.roleRef, 'developer');
  assert.equal(roleThenNew.prompt, '补齐单测');

  const empty1 = parseSubagentSlashCommand('/subagent');
  assert.equal(empty1.matched, true);
  assert.equal(empty1.prompt, '');
  assert.ok(empty1.error.length > 0);

  const empty2 = parseSubagentSlashCommand('/subagent --new @developer');
  assert.equal(empty2.matched, true);
  assert.equal(empty2.forceNew, true);
  assert.equal(empty2.roleRef, 'developer');
  assert.equal(empty2.prompt, '');
  assert.ok(empty2.error.length > 0);
});

test('extractObservedAcpSubagents parses structured & detail-text ACP events with dedupe and terminal states', () => {
  const events = [
    { seq: 1, status: 'running', detail: 'ordinary step without subagent', at: 1700000000 },
    {
      seq: 2,
      subagentId: 'sub-structured-1',
      subagent: {
        id: 'sub-structured-1',
        title: '代码调研员',
        role: 'researcher',
        model: 'claude-sonnet-4-5',
        status: 'running',
        detail: 'Reading server/routes/agent-chat.mjs',
      },
      at: 1700000001,
    },
    {
      seq: 3,
      tool: 'invoke_subagent',
      status: 'running',
      detail: 'id=sub-text-2 role=ops-check inspecting PVE nodes',
      at: 1700000002,
    },
    {
      seq: 4,
      subagentId: 'sub-structured-1',
      subagent: {
        id: 'sub-structured-1',
        status: 'completed',
        summary: 'Located 3 routing entry points and confirmed zero leaks.',
      },
      at: 1700000008,
    },
    {
      seq: 5,
      tool: 'delegate_task',
      status: 'completed',
      detail: 'id=sub-text-2 output=All 3 PVE nodes healthy (CPU < 35%)',
      at: 1700000010,
    },
    {
      seq: 6,
      status: 'running',
      detail: 'spawn_agent id=sub-live-3 role=guardian scanning WAF logs',
      at: 1700000012,
    },
  ];

  const observed = extractObservedAcpSubagents(events);
  assert.equal(observed.length, 3);

  const s1 = observed[0];
  assert.equal(s1.externalId, 'sub-structured-1');
  assert.equal(s1.title, '代码调研员');
  assert.equal(s1.roleKey, 'researcher');
  assert.equal(s1.model, 'claude-sonnet-4-5');
  assert.equal(s1.state, 'readonly');
  assert.match(s1.summary, /Located 3 routing entry points/);
  assert.ok(s1.startedAt);
  assert.ok(s1.finishedAt);

  const s2 = observed[1];
  assert.equal(s2.externalId, 'sub-text-2');
  assert.equal(s2.roleKey, 'ops-check');
  assert.equal(s2.state, 'readonly');
  assert.match(s2.summary, /All 3 PVE nodes healthy/);

  const s3 = observed[2];
  assert.equal(s3.externalId, 'sub-live-3');
  assert.equal(s3.roleKey, 'guardian');
  assert.equal(s3.state, 'running');
  assert.equal(s3.finishedAt, '');
});

test('Single-chat subagent full lifecycle: isolation, guardrails, reuse, stop, sync-parent, convert-native, cascade archive/delete', async (t) => {
  const dataDir = makeTempDir('homenet-subagents-test-');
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

  // Create DM room for developer
  const dmRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/dm',
    headers: authHeaders,
    body: { roleId: 'developer' },
  });
  assert.ok(dmRes.status === 200 || dmRes.status === 201);
  const dmRoomId = dmRes.json.room.id;

  // Create group channel room
  const chRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/rooms',
    headers: authHeaders,
    body: { name: '群聊隔离测试频道', defaultRoleId: 'developer', memberRoleIds: ['developer', 'operator'] },
  });
  assert.equal(chRes.status, 201);
  const chRoomId = chRes.json.room.id;

  // 1. Multi-member channel also supports subagent dispatch (201) and lists them on GET, while nested subagent under subagent is rejected (400)
  const chSubCreate = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
    body: { prompt: '检查路由' },
  });
  assert.equal(chSubCreate.status, 201);
  const chSubId = chSubCreate.json?.subagent?.id;
  assert.ok(chSubId);

  const chNestedReject = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(chSubId)}/subagents`,
    headers: authHeaders,
    body: { prompt: '禁止嵌套子代理' },
  });
  assert.equal(chNestedReject.status, 400);

  const chSubList = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(chRoomId)}/subagents`,
    headers: authHeaders,
  });
  assert.equal(chSubList.status, 200);
  assert.ok(chSubList.json.subagents.some((s) => s.id === chSubId));

  // 2. Create subagent under DM succeeds (201)
  const createSub1 = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      title: '代码调研员',
      roleId: 'researcher',
      prompt: '检查 model-router.mjs 的降级逻辑并给出结论',
      model: 'antigravity/gemini-4-neon',
    },
  });
  assert.equal(createSub1.status, 201);
  assert.equal(createSub1.json.ok, true);
  assert.equal(createSub1.json.reused, false);
  const sub1 = createSub1.json.subagent;
  assert.ok(sub1.id.startsWith('room-sub-'));
  assert.equal(sub1.kind, 'subagent');
  assert.equal(sub1.parentRoomId, dmRoomId);
  assert.equal(sub1.subagentSource, 'kuro_native');
  assert.equal(sub1.subagentRoleKey, 'researcher');
  assert.equal(sub1.reuseCount, 0);
  assert.equal(sub1.modelOverride, 'antigravity/gemini-4-neon');
  assert.ok(createSub1.json.parentMessage?.meta?.delegatedSubagents?.length === 1);

  // Wait for demo execution to finish and transition sub1 -> standby
  const settledSub1 = await waitForSubagentState(port, authHeaders, dmRoomId, sub1.id, 'standby');
  assert.equal(settledSub1.subagentState, 'standby');
  assert.ok(settledSub1.subagentSummary.length > 0);

  // 3. Top-level rooms isolation in /bootstrap and /rooms
  const bootRes = await sendHttp(port, {
    path: '/api/agent-chat/bootstrap',
    headers: authHeaders,
  });
  assert.equal(bootRes.status, 200);
  assert.equal(bootRes.json.rooms.some((r) => r.id === sub1.id), false);
  assert.equal(bootRes.json.rooms.some((r) => r.kind === 'subagent'), false);
  assert.ok(Array.isArray(bootRes.json.subagentsByParent[dmRoomId]));
  assert.equal(bootRes.json.subagentsByParent[dmRoomId].some((s) => s.id === sub1.id), true);

  const roomsRes = await sendHttp(port, {
    path: '/api/agent-chat/rooms',
    headers: authHeaders,
  });
  assert.equal(roomsRes.status, 200);
  assert.equal(roomsRes.json.rooms.some((r) => r.id === sub1.id), false);
  assert.equal(roomsRes.json.subagentsByParent[dmRoomId]?.some((s) => s.id === sub1.id), true);

  const roomsWithSubsRes = await sendHttp(port, {
    path: '/api/agent-chat/rooms?includeSubagents=1',
    headers: authHeaders,
  });
  assert.equal(roomsWithSubsRes.status, 200);
  assert.equal(roomsWithSubsRes.json.rooms.some((r) => r.id === sub1.id), true);

  // 4. GET /rooms/:id/messages enriches parent with `subagents` and subagent with `parentRoom` + `siblingSubagents`
  const parentMsgsRes = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/messages`,
    headers: authHeaders,
  });
  assert.equal(parentMsgsRes.status, 200);
  assert.ok(Array.isArray(parentMsgsRes.json.subagents));
  assert.equal(parentMsgsRes.json.subagents.some((s) => s.id === sub1.id), true);
  const delegationMsg = parentMsgsRes.json.messages.find((m) => m.id === createSub1.json.parentMessage.id);
  assert.equal(delegationMsg.meta.delegatedSubagents[0].state, 'standby');
  assert.ok(delegationMsg.meta.delegatedSubagents[0].summary.length > 0);

  const subMsgsRes = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub1.id)}/messages`,
    headers: authHeaders,
  });
  assert.equal(subMsgsRes.status, 200);
  assert.equal(subMsgsRes.json.parentRoom?.id, dmRoomId);
  assert.ok(Array.isArray(subMsgsRes.json.siblingSubagents));
  assert.equal(subMsgsRes.json.siblingSubagents.some((s) => s.id === sub1.id), true);

  // 5. Nested subagent under subagent rejected (400)
  const nestedRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub1.id)}/subagents`,
    headers: authHeaders,
    body: { prompt: '试图套娃派生孙代理' },
  });
  assert.equal(nestedRes.status, 400);
  assert.match(nestedRes.json.error, /不支持在子代理内再嵌套派生子代理/);

  const nestedSlashRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub1.id)}/messages`,
    headers: authHeaders,
    body: { content: '/subagent 试图通过斜杠命令套娃' },
  });
  assert.equal(nestedSlashRes.status, 400);

  // 6. Auto-reuse standby subagent increments reuseCount without creating duplicate row
  const autoReuseRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      roleId: 'researcher',
      prompt: '顺便核对第 2 个回退分支',
    },
  });
  assert.equal(autoReuseRes.status, 201);
  assert.equal(autoReuseRes.json.reused, true);
  assert.equal(autoReuseRes.json.subagent.id, sub1.id);
  assert.equal(autoReuseRes.json.subagent.reuseCount, 1);
  await waitForSubagentState(port, authHeaders, dmRoomId, sub1.id, 'standby');

  // 7. Explicit reuseSubagentId increments reuseCount -> 2
  const explicitReuseRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      reuseSubagentId: sub1.id,
      prompt: '再补充检查一下熔断冷却参数',
    },
  });
  assert.equal(explicitReuseRes.status, 201);
  assert.equal(explicitReuseRes.json.reused, true);
  assert.equal(explicitReuseRes.json.subagent.id, sub1.id);
  assert.equal(explicitReuseRes.json.subagent.reuseCount, 2);
  await waitForSubagentState(port, authHeaders, dmRoomId, sub1.id, 'standby');

  // 8. Direct follow-up message inside subagent room increments reuseCount -> 3
  const directFollowUpRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub1.id)}/messages`,
    headers: authHeaders,
    body: { content: '请列出所有触发降级的错误码' },
  });
  assert.equal(directFollowUpRes.status, 201);
  assert.equal(directFollowUpRes.json.room.reuseCount, 3);
  const afterFollowUp = await waitForSubagentState(port, authHeaders, dmRoomId, sub1.id, 'standby');
  assert.equal(afterFollowUp.reuseCount, 3);

  // Confirm still only 1 subagent under DM
  const listAfterReuse = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
  });
  assert.equal(listAfterReuse.json.subagents.length, 1);

  // 9. Slash command /subagent in Assistant room works (and --new forces a distinct subagent)
  const assistSlash = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(ASSISTANT_ROOM_ID)}/messages`,
    headers: authHeaders,
    body: { content: '/subagent --new @researcher 调研 PVE 监控指标' },
  });
  assert.equal(assistSlash.status, 201);
  assert.equal(assistSlash.json.subagent.parentRoomId, ASSISTANT_ROOM_ID);
  assert.equal(assistSlash.json.subagent.defaultRoleId, 'researcher');
  await waitForSubagentState(port, authHeaders, ASSISTANT_ROOM_ID, assistSlash.json.subagent.id, 'standby');

  // 10. Sync-parent writes summary to parent room and is idempotent on repeat calls
  const sync1 = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub1.id)}/sync-parent`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(sync1.status, 200);
  assert.equal(sync1.json.ok, true);
  assert.equal(sync1.json.alreadySynced, false);
  assert.equal(sync1.json.parentMessage.roomId, dmRoomId);
  assert.equal(sync1.json.parentMessage.meta.syncedFromSubagent.subagentId, sub1.id);
  assert.equal(sync1.json.parentMessage.meta.syncedFromSubagent.reuseCount, 3);

  const sync2 = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub1.id)}/sync-parent`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(sync2.status, 200);
  assert.equal(sync2.json.ok, true);
  assert.equal(sync2.json.alreadySynced, true);
  assert.equal(sync2.json.parentMessage.id, sync1.json.parentMessage.id);

  // 11. Stop running subagent transitions running -> cancelled (and rejects concurrent reuse with 409)
  app.db.db
    .prepare("INSERT OR REPLACE INTO agent_chat_config (key, value, updated_at) VALUES ('demo_exec_delay_ms', '4000', ?)")
    .run(new Date().toISOString());

  const slowSubRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
    body: {
      title: '慢任务子代理',
      roleId: 'operator',
      forceNew: true,
      prompt: '执行长耗时巡检',
    },
  });
  assert.equal(slowSubRes.status, 201);
  const sub2Id = slowSubRes.json.subagent.id;
  assert.equal(slowSubRes.json.subagent.subagentState, 'running');

  // Concurrent direct message & reuse while running must return 409
  const concurrentMsgRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub2Id)}/messages`,
    headers: authHeaders,
    body: { content: '还在跑就追问' },
  });
  assert.equal(concurrentMsgRes.status, 409);

  const concurrentReuseRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
    body: { reuseSubagentId: sub2Id, prompt: '试图并发复用' },
  });
  assert.equal(concurrentReuseRes.status, 409);

  // Stop sub2
  const stopRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub2Id)}/stop`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(stopRes.status, 200);
  assert.equal(stopRes.json.ok, true);
  assert.equal(stopRes.json.subagent.subagentState, 'cancelled');

  // Re-trigger sub2 and cancel via POST /api/agent-chat/messages/:msgId/cancel -> also transitions subagent to cancelled
  const restartSub2 = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub2Id)}/messages`,
    headers: authHeaders,
    body: { content: '再次慢速运行用于验证单消息取消' },
  });
  assert.equal(restartSub2.status, 201);
  const sub2RunningMsgId = restartSub2.json.agentMessages?.[0]?.id;
  assert.ok(sub2RunningMsgId);

  const cancelMsgRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/messages/${encodeURIComponent(sub2RunningMsgId)}/cancel`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(cancelMsgRes.status, 200);
  const afterCancelSub2 = await waitForSubagentState(port, authHeaders, dmRoomId, sub2Id, 'cancelled');
  assert.equal(afterCancelSub2.subagentState, 'cancelled');

  // Restore fast demo execution
  app.db.db
    .prepare("INSERT OR REPLACE INTO agent_chat_config (key, value, updated_at) VALUES ('demo_exec_delay_ms', '0', ?)")
    .run(new Date().toISOString());

  // 12. ACP observed subagent sync + read-only guard + convert-native
  const observedOnChannel = syncObservedAcpSubagents(app.db, {
    parentRoomId: chRoomId,
    parentMessageId: 'nonexistent',
    dshTaskId: 'task-ch',
    events: [{ seq: 1, subagentId: 'ch-sub-1', subagent: { title: '不应出现', status: 'completed' }, at: 1700000100 }],
  });
  assert.deepEqual(observedOnChannel, []);

  const anchorMsgId = createSub1.json.parentMessage.id;
  const observedOnDm = syncObservedAcpSubagents(app.db, {
    parentRoomId: dmRoomId,
    parentMessageId: anchorMsgId,
    dshTaskId: 'task-dm-1',
    events: [
      {
        seq: 1,
        subagentId: 'acp-sub-99',
        subagent: {
          title: '底层日志透视员',
          role: 'log-inspector',
          status: 'completed',
          summary: '在系统日志中发现 2 次上游 502 超时重试。',
          model: 'claude-sonnet-4-5',
        },
        at: 1700000200,
      },
    ],
    parentTerminal: true,
  });
  assert.equal(observedOnDm.length, 1);
  const acpSub = observedOnDm[0];
  assert.equal(acpSub.subagentSource, 'acp_observed');
  assert.equal(acpSub.subagentState, 'readonly');

  // Read-only acp_observed blocks direct messages and reuse
  const acpFollowUp = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(acpSub.id)}/messages`,
    headers: authHeaders,
    body: { content: '尝试直接追问 ACP 只读子代理' },
  });
  assert.equal(acpFollowUp.status, 400);
  assert.match(acpFollowUp.json.error, /只读透视/);

  const acpReuse = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
    body: { reuseSubagentId: acpSub.id, prompt: '尝试复用只读子代理' },
  });
  assert.equal(acpReuse.status, 400);
  assert.match(acpReuse.json.error, /转原生子代理继续/);

  // Convert acp_observed -> kuro_native (201)
  const convertRes = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(acpSub.id)}/convert-native`,
    headers: authHeaders,
    body: {},
  });
  assert.equal(convertRes.status, 201);
  assert.equal(convertRes.json.ok, true);
  const convertedSub = convertRes.json.subagent;
  assert.equal(convertedSub.kind, 'subagent');
  assert.equal(convertedSub.parentRoomId, dmRoomId);
  assert.equal(convertedSub.subagentSource, 'kuro_native');
  assert.equal(convertedSub.subagentState, 'standby');

  const convertedMsgsRes = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(convertedSub.id)}/messages`,
    headers: authHeaders,
  });
  assert.equal(convertedMsgsRes.status, 200);
  assert.equal(convertedMsgsRes.json.messages.length, 1);
  assert.match(convertedMsgsRes.json.messages[0].content, /上游 502 超时重试/);

  // Converted native subagent can immediately accept follow-up messages!
  const convertedFollowUp = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(convertedSub.id)}/messages`,
    headers: authHeaders,
    body: { content: '请基于那 2 次 502 给个超时配置建议' },
  });
  assert.equal(convertedFollowUp.status, 201);
  await waitForSubagentState(port, authHeaders, dmRoomId, convertedSub.id, 'standby');

  // 13. Cascade archive & unarchive when parent room is archived/unarchived
  const archiveParent = await sendHttp(port, {
    method: 'PATCH',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}`,
    headers: authHeaders,
    body: { archived: true },
  });
  assert.equal(archiveParent.status, 200);

  const activeSubsAfterArchive = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
  });
  assert.equal(activeSubsAfterArchive.json.subagents.length, 0);

  const allSubsAfterArchive = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents?includeArchived=1`,
    headers: authHeaders,
  });
  assert.ok(allSubsAfterArchive.json.subagents.length >= 3);
  assert.equal(allSubsAfterArchive.json.subagents.every((s) => s.archived === true), true);

  // Unarchive parent -> children unarchived too
  const unarchiveParent = await sendHttp(port, {
    method: 'PATCH',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}`,
    headers: authHeaders,
    body: { archived: false },
  });
  assert.equal(unarchiveParent.status, 200);
  const activeSubsAfterUnarchive = await sendHttp(port, {
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}/subagents`,
    headers: authHeaders,
  });
  assert.ok(activeSubsAfterUnarchive.json.subagents.length >= 3);

  // Direct delete of single subagent works
  const delSingleSub = await sendHttp(port, {
    method: 'DELETE',
    path: `/api/agent-chat/rooms/${encodeURIComponent(sub2Id)}`,
    headers: authHeaders,
  });
  assert.equal(delSingleSub.status, 200);
  assert.equal(delSingleSub.json.deletedId, sub2Id);

  // Cascade delete of parent DM removes all remaining child subagents with zero orphans
  const delParent = await sendHttp(port, {
    method: 'DELETE',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}`,
    headers: authHeaders,
  });
  assert.equal(delParent.status, 200);
  assert.ok(Array.isArray(delParent.json.deletedSubagentIds));
  assert.ok(delParent.json.deletedSubagentIds.length >= 2);

  const orphanCount = app.db.db
    .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_rooms WHERE kind = 'subagent' AND parent_room_id = ?")
    .get(dmRoomId)?.cnt;
  assert.equal(orphanCount, 0);
});
