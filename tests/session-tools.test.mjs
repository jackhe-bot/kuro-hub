import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  SESSION_TOOL_MCP_DEFS,
  SESSION_TOOL_OPENAI_DEFS,
  executeSessionTool,
  formatSessionLink,
} from '../server/lib/session-tools.mjs';
import {
  ASSISTANT_ROOM_ID,
  DEFAULT_ROOM_ID,
  dispatchSessionMessageFromTool,
  stopRoomInFlightTasks,
} from '../server/routes/agent-chat.mjs';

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

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(res.status, 200);
  const cookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected session cookie');
  return sess.split(';')[0];
}

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function createIsolatedHub({ gatewayUrl = '' } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-session-tools-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: gatewayUrl || '',
    MODEL_GATEWAY_API_KEY: gatewayUrl ? 'test-gw-key-1234' : '',
  });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);

    // Trigger bootstrap so default rooms (assistant, channel, DMs) are initialized
    const boot = await sendHttp(port, {
      method: 'GET',
      path: '/api/agent-chat/bootstrap',
      headers: { Cookie: cookie },
    });
    assert.equal(boot.status, 200);

    if (gatewayUrl) {
      app.dsh.saveConfig({
        enabled: false,
        modelGatewayUrl: gatewayUrl,
        modelGatewayKey: 'test-gw-key-1234',
        defaultAcpModel: 'antigravity/gemini-4-neon',
        demoMode: false,
      });
    }

    return {
      app,
      port,
      cookie,
      tmpDir,
      async close() {
        await app.stop();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await app.stop().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

function startToolLoopMockGateway({ rejectTools400 = false } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      body = rawBody;
    }
    requests.push({ method: req.method, url: req.url, body });

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
            { model_name: 'antigravity/gemini-4-hydrogen', litellm_params: { model: 'antigravity/gemini-4-hydrogen' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const hasTools = Array.isArray(body?.tools) && body.tools.length > 0;
      if (rejectTools400 && hasTools) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'This model does not support tools parameter' } }));
        return;
      }

      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const lastMsg = messages[messages.length - 1];
      const toolResultMsg = [...messages].reverse().find((m) => m.role === 'tool');
      const wantsStream = Boolean(body?.stream);
      const model = body?.model || 'antigravity/gemini-4-neon';

      // Case 1: Round 1 from main assistant -> invoke session_create tool_call
      const isTriggerPrompt =
        hasTools &&
        !toolResultMsg &&
        lastMsg?.role === 'user' &&
        String(lastMsg.content || '').includes('反代排障');

      if (isTriggerPrompt) {
        const argStr = JSON.stringify({ title: '反代排障', initialMessage: '查一下 502' });
        if (wantsStream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const c1 = {
            id: 'chatcmpl-tc-1',
            model,
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_session_create_1',
                      type: 'function',
                      function: { name: 'session_create', arguments: argStr.slice(0, 18) },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          };
          const c2 = {
            id: 'chatcmpl-tc-1',
            model,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { arguments: argStr.slice(18) },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          };
          const c3 = {
            id: 'chatcmpl-tc-1',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
          };
          res.write(`data: ${JSON.stringify(c1)}\n\n`);
          res.write(`data: ${JSON.stringify(c2)}\n\n`);
          res.write(`data: ${JSON.stringify(c3)}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-tc-1',
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_session_create_1',
                      type: 'function',
                      function: { name: 'session_create', arguments: argStr },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
          })
        );
        return;
      }

      // Case 2: Round 2 after receiving role='tool' result -> reply with clickable link
      let replyText = '收到，正在处理 502 排障检查。';
      if (toolResultMsg) {
        let parsedTool = {};
        try {
          parsedTool = JSON.parse(String(toolResultMsg.content || '{}'));
        } catch {
          parsedTool = {};
        }
        replyText = `已为你开启独立会话 ${parsedTool.link || '[反代排障](kuro-session://unknown)'} 并派发首条排障任务！`;
      } else if (rejectTools400) {
        replyText = '已自动回退为无工具直答模式，运行正常。';
      }

      if (wantsStream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-final',
            model,
            choices: [{ index: 0, delta: { content: replyText }, finish_reason: null }],
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-final',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-final',
          model,
          choices: [
            { index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('Session Tools Definitions & formatSessionLink helper', () => {
  assert.equal(SESSION_TOOL_OPENAI_DEFS.length, 5);
  assert.equal(SESSION_TOOL_MCP_DEFS.length, 5);
  assert.deepEqual(
    SESSION_TOOL_OPENAI_DEFS.map((d) => d.function.name),
    ['session_list', 'session_read', 'session_create', 'session_send', 'session_manage']
  );
  assert.deepEqual(
    SESSION_TOOL_MCP_DEFS.map((d) => d.name),
    ['hub_session_list', 'hub_session_read', 'hub_session_create', 'hub_session_send', 'hub_session_manage']
  );
  assert.equal(
    formatSessionLink('room-abc', '反代 [502] 排障'),
    '[反代 \\[502\\] 排障](kuro-session://room-abc)'
  );
});

test('Session Tools CRUD: list / read / create / send / manage (rename, pin, unpin, archive, unarchive, stop)', async () => {
  const hub = await createIsolatedHub();
  try {
    const { db, dsh } = hub.app;
    const chiefRoom = {
      id: ASSISTANT_ROOM_ID,
      kind: 'assistant',
      defaultRoleId: 'chief',
      sessionGroupId: ASSISTANT_ROOM_ID,
    };
    const chiefRole = { id: 'chief', name: '小黑' };
    const emittedEvents = [];
    const emitEvent = (ev, payload) => emittedEvents.push({ ev, payload });

    // 1. session_create without initialMessage
    const createdEmpty = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'hub_session_create', // verify hub_ prefix stripping
      args: { title: '网关巡检计划' },
      emitEvent,
    });
    assert.equal(createdEmpty.ok, true);
    assert.equal(createdEmpty.kind, 'assistant');
    assert.equal(createdEmpty.roleId, 'chief');
    assert.equal(createdEmpty.dispatched, false);
    assert.match(createdEmpty.roomId, /^room-assistant-s-/);
    assert.equal(createdEmpty.link, `[网关巡检计划](kuro-session://${createdEmpty.roomId})`);

    // 2. session_create with initialMessage for developer DM
    const dispatchedCalls = [];
    const createdWithMsg = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_create',
      args: { title: '前端样式优化', roleId: 'developer', initialMessage: '检查一下深色主题对比度' },
      emitEvent,
      dispatchMessage: async (p) => {
        dispatchedCalls.push(p);
        return dispatchSessionMessageFromTool({ db, dsh, ...p });
      },
    });
    assert.equal(createdWithMsg.ok, true);
    assert.equal(createdWithMsg.kind, 'dm');
    assert.equal(createdWithMsg.roleId, 'developer');
    assert.equal(createdWithMsg.dispatched, true);
    assert.ok(createdWithMsg.dispatchMsgId);
    assert.equal(dispatchedCalls.length, 1);
    assert.equal(dispatchedCalls[0].roomId, createdWithMsg.roomId);

    // 3. session_list (global)
    const listed = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'hub_session_list',
      args: { scope: 'all', query: '网关巡检' },
    });
    assert.equal(listed.ok, true);
    assert.equal(listed.total, 1);
    assert.equal(listed.sessions[0].roomId, createdEmpty.roomId);
    assert.equal(listed.sessions[0].settled, false);
    assert.equal(listed.sessions[0].link, createdEmpty.link);

    // 4. session_read (by titleQuery + divider fallback + 600-char truncation)
    const longText = 'A'.repeat(720);
    const ts1 = new Date(Date.now() - 3000).toISOString();
    const ts2 = new Date(Date.now() - 2000).toISOString();
    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'user', 'admin', 'admin', '', 1, ?, 'completed', '', 'null', '', '', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
      `)
      .run('msg-pre-div-1', createdEmpty.roomId, longText, ts1, ts1);
    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'divider', 'system', 'system', '', 1, '已清空上下文', 'completed', '', 'null', '', '', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
      `)
      .run('msg-div-1', createdEmpty.roomId, ts2, ts2);

    const readFallback = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_read',
      args: { titleQuery: '网关巡检计划' },
    });
    assert.equal(readFallback.ok, true);
    assert.equal(readFallback.note, 'from_archived_segment');
    assert.equal(readFallback.messageCount, 1);
    assert.equal(readFallback.messages[0].content.length, 600);
    assert.ok(readFallback.messages[0].content.endsWith('...'));

    // 5. session_manage: rename, pin, unpin, archive, unarchive
    const renamed = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: createdEmpty.roomId, action: 'rename', newTitle: '网关周度巡检' },
      emitEvent,
    });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.title, '网关周度巡检');
    assert.equal(renamed.link, `[网关周度巡检](kuro-session://${createdEmpty.roomId})`);

    const pinned = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: createdEmpty.roomId, action: 'pin' },
    });
    assert.equal(pinned.ok, true);
    assert.equal(db.db.prepare('SELECT pinned FROM agent_chat_rooms WHERE id = ?').get(createdEmpty.roomId).pinned, 1);

    const unpinned = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: createdEmpty.roomId, action: 'unpin' },
    });
    assert.equal(unpinned.ok, true);
    assert.equal(db.db.prepare('SELECT pinned FROM agent_chat_rooms WHERE id = ?').get(createdEmpty.roomId).pinned, 0);

    const archived = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: createdEmpty.roomId, action: 'archive' },
    });
    assert.equal(archived.ok, true);
    assert.equal(db.db.prepare('SELECT archived FROM agent_chat_rooms WHERE id = ?').get(createdEmpty.roomId).archived, 1);

    // 6. session_send to archived room auto-unarchives and dispatches!
    const sent = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_send',
      args: { roomId: createdEmpty.roomId, message: '补充检查证书到期时间' },
      emitEvent,
      dispatchMessage: (p) => dispatchSessionMessageFromTool({ db, dsh, ...p }),
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.dispatched, true);
    assert.ok(sent.messageId);
    assert.equal(db.db.prepare('SELECT archived FROM agent_chat_rooms WHERE id = ?').get(createdEmpty.roomId).archived, 0);

    // 7. session_manage(stop) cancels running/queued messages in target room
    const runTs = new Date().toISOString();
    db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', 1, '正在思考中…', 'running', '', 'null', '', '', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
      `)
      .run('msg-running-stop-test', createdEmpty.roomId, runTs, runTs);

    const stopped = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: createdEmpty.roomId, action: 'stop' },
      stopRoom: (rid) => stopRoomInFlightTasks(db, dsh, rid),
    });
    assert.equal(stopped.ok, true);
    assert.equal(stopped.cancelledCount, 1);
    const stoppedRow = db.db
      .prepare('SELECT status FROM agent_chat_messages WHERE id = ?')
      .get('msg-running-stop-test');
    assert.equal(stoppedRow.status, 'cancelled');
  } finally {
    await hub.close();
  }
});

test('Permission Boundary, Anti-Delete Safety Guard, and Anti-Recursion Guard', async () => {
  const hub = await createIsolatedHub();
  try {
    const { db, dsh } = hub.app;

    const chiefRoom = {
      id: ASSISTANT_ROOM_ID,
      kind: 'assistant',
      defaultRoleId: 'chief',
      sessionGroupId: ASSISTANT_ROOM_ID,
    };
    const chiefRole = { id: 'chief', name: '小黑' };

    const devRoom = {
      id: 'room-dm-developer',
      kind: 'dm',
      defaultRoleId: 'developer',
      sessionGroupId: 'room-dm-developer',
    };
    const devRole = { id: 'developer', name: '程序员' };

    // Developer creates its own session -> ALLOWED
    const devNew = await executeSessionTool({
      db,
      dsh,
      callerRoom: devRoom,
      callerRole: devRole,
      toolName: 'session_create',
      args: { title: '后端接口重构' },
    });
    assert.equal(devNew.ok, true);
    assert.equal(devNew.kind, 'dm');
    assert.equal(devNew.roleId, 'developer');

    // Seed another developer session so developer has at least 2 own sessions
    const devSecond = await executeSessionTool({
      db,
      dsh,
      callerRoom: devRoom,
      callerRole: devRole,
      toolName: 'session_create',
      args: { title: '数据库迁移排查' },
    });
    assert.equal(devSecond.ok, true);

    // Developer lists its own sessions -> ONLY sees developer DM sessions (no operator, no assistant, no #channel)
    const devList = await executeSessionTool({
      db,
      dsh,
      callerRoom: devRoom,
      callerRole: devRole,
      toolName: 'session_list',
      args: { scope: 'all' },
    });
    assert.equal(devList.ok, true);
    assert.ok(devList.sessions.length >= 2);
    assert.ok(devList.sessions.every((s) => s.kind === 'dm' && s.roleId === 'developer'));

    // Developer reads/manages/sends to its own session -> ALLOWED
    const devReadOwn = await executeSessionTool({
      db,
      dsh,
      callerRoom: devRoom,
      callerRole: devRole,
      toolName: 'session_read',
      args: { roomId: devNew.roomId },
    });
    assert.equal(devReadOwn.ok, true);

    const devRenameOwn = await executeSessionTool({
      db,
      dsh,
      callerRoom: devRoom,
      callerRole: devRole,
      toolName: 'session_manage',
      args: { roomId: devNew.roomId, action: 'rename', newTitle: '接口重构 V2' },
    });
    assert.equal(devRenameOwn.ok, true);

    // Seed an operator DM session via chief so we can verify cross-role isolation against a real DB room
    const opRoomSeed = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_create',
      args: { title: '运维机密会话', kind: 'dm', roleId: 'operator' },
    });
    assert.equal(opRoomSeed.ok, true);

    // Developer attempts to access operator DM, assistant, or #channel -> STRICTLY DENIED
    for (const forbiddenTarget of [opRoomSeed.roomId, ASSISTANT_ROOM_ID, DEFAULT_ROOM_ID]) {
      const rRead = await executeSessionTool({
        db,
        dsh,
        callerRoom: devRoom,
        callerRole: devRole,
        toolName: 'session_read',
        args: { roomId: forbiddenTarget },
      });
      assert.equal(rRead.ok, false);
      assert.match(rRead.error, /权限不足/);

      const rSend = await executeSessionTool({
        db,
        dsh,
        callerRoom: devRoom,
        callerRole: devRole,
        toolName: 'session_send',
        args: { roomId: forbiddenTarget, message: '越权测试' },
        dispatchMessage: (p) => dispatchSessionMessageFromTool({ db, dsh, ...p }),
      });
      assert.equal(rSend.ok, false);
      assert.match(rSend.error, /权限不足/);

      const rManage = await executeSessionTool({
        db,
        dsh,
        callerRoom: devRoom,
        callerRole: devRole,
        toolName: 'session_manage',
        args: { roomId: forbiddenTarget, action: 'archive' },
      });
      assert.equal(rManage.ok, false);
      assert.match(rManage.error, /权限不足/);
    }

    // Developer attempts to create a session for operator or assistant -> DENIED
    const devCreateOther = await executeSessionTool({
      db,
      dsh,
      callerRoom: devRoom,
      callerRole: devRole,
      toolName: 'session_create',
      args: { title: '越权运维会话', roleId: 'operator' },
    });
    assert.equal(devCreateOther.ok, false);
    assert.match(devCreateOther.error, /权限不足/);

    // Chief (小黑) has full global access across DM, assistant, and #channel
    const chiefListAll = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_list',
      args: { scope: 'all' },
    });
    assert.equal(chiefListAll.ok, true);
    assert.ok(chiefListAll.sessions.some((s) => s.kind === 'assistant'));
    assert.ok(chiefListAll.sessions.some((s) => s.kind === 'dm' && s.roleId === 'operator'));
    assert.ok(chiefListAll.sessions.some((s) => s.kind === 'channel'));

    // Safety guard: session_manage(action: 'delete') STRICTLY REJECTED for BOTH chief and developer
    const chiefDelete = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: devNew.roomId, action: 'delete' },
    });
    assert.equal(chiefDelete.ok, false);
    assert.match(chiefDelete.error, /不支持永久删除/);

    const devDelete = await executeSessionTool({
      db,
      dsh,
      callerRoom: devRoom,
      callerRole: devRole,
      toolName: 'session_manage',
      args: { roomId: devNew.roomId, action: 'delete' },
    });
    assert.equal(devDelete.ok, false);
    assert.match(devDelete.error, /不支持永久删除/);

    // Anti-recursion guard: session_send to callerRoom.id STRICTLY REJECTED
    const selfSend = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_send',
      args: { roomId: ASSISTANT_ROOM_ID, message: '自我递归测试' },
      dispatchMessage: (p) => dispatchSessionMessageFromTool({ db, dsh, ...p }),
    });
    assert.equal(selfSend.ok, false);
    assert.match(selfSend.error, /递归发消息/);
  } finally {
    await hub.close();
  }
});

test('T3-style Settled ("收起"): settle/unsettle via tool & HTTP PATCH, and auto-unsettle on new message', async () => {
  const hub = await createIsolatedHub();
  try {
    const { db, dsh } = hub.app;
    const chiefRoom = {
      id: ASSISTANT_ROOM_ID,
      kind: 'assistant',
      defaultRoleId: 'chief',
      sessionGroupId: ASSISTANT_ROOM_ID,
    };
    const chiefRole = { id: 'chief', name: '小黑' };

    // Create a fresh assistant session
    const created = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_create',
      args: { title: '待收起会话' },
    });
    assert.equal(created.ok, true);
    const sid = created.roomId;

    // 1. Settle via session_manage(action: 'settle')
    const settledEvents = [];
    const settleRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: sid, action: 'settle' },
      emitEvent: (ev, payload) => settledEvents.push({ ev, payload }),
    });
    assert.equal(settleRes.ok, true);
    assert.equal(settleRes.settled, true);
    assert.ok(settledEvents.some((e) => e.ev === 'room_updated' && e.payload.settled === true));

    // Verify DB & GET /api/agent-chat/sessions: settled=true, archived=false, still in active[]
    const sessRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/sessions?groupId=${encodeURIComponent(ASSISTANT_ROOM_ID)}`,
      headers: { Cookie: hub.cookie },
    });
    assert.equal(sessRes.status, 200);
    const activeItem = sessRes.json.active.find((s) => s.id === sid);
    assert.ok(activeItem, 'settled session must remain in active list (distinct from archived)');
    assert.equal(activeItem.settled, true);
    assert.equal(activeItem.archived, false);

    // 2. Unsettle via session_manage(action: 'unsettle')
    const unsettleRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: sid, action: 'unsettle' },
    });
    assert.equal(unsettleRes.ok, true);
    assert.equal(unsettleRes.settled, false);

    // 3. PATCH /api/agent-chat/rooms/:id { settled: true } -> sets settled without archiving
    const patchSettle = await sendHttp(hub.port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${encodeURIComponent(sid)}`,
      headers: { Cookie: hub.cookie },
      body: { settled: true },
    });
    assert.equal(patchSettle.status, 200);
    assert.equal(patchSettle.json.room.settled, true);
    assert.equal(patchSettle.json.room.archived, false);

    // 4. Sending a new HTTP message in a settled session automatically clears settled = false!
    const postMsg = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${encodeURIComponent(sid)}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '重新激活这条收起的会话' },
    });
    assert.equal(postMsg.status, 201);
    const afterPostRow = db.db
      .prepare('SELECT settled, archived FROM agent_chat_rooms WHERE id = ?')
      .get(sid);
    assert.equal(afterPostRow.settled, 0);
    assert.equal(afterPostRow.archived, 0);

    // 5. Archiving a settled session clears settled = 0 (mutual exclusivity)
    await sendHttp(hub.port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${encodeURIComponent(sid)}`,
      headers: { Cookie: hub.cookie },
      body: { settled: true },
    });
    const patchArchive = await sendHttp(hub.port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${encodeURIComponent(sid)}`,
      headers: { Cookie: hub.cookie },
      body: { archived: true },
    });
    assert.equal(patchArchive.status, 200);
    assert.equal(patchArchive.json.room.archived, true);
    assert.equal(patchArchive.json.room.settled, false);
  } finally {
    await hub.close();
  }
});

test('E2E Gateway Native tool_calls Loop: session_create + initialMessage dispatch + tool trace + clickable link', async () => {
  const mockGw = await startToolLoopMockGateway();
  const hub = await createIsolatedHub({ gatewayUrl: mockGw.url });
  try {
    const postRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: hub.cookie },
      body: {
        content: '帮我新建一个名为「反代排障」的独立会话，并在里面查一下 502',
        disableAutoSpawn: true,
      },
    });
    assert.equal(postRes.status, 201);
    const assistantMsgId = postRes.json.agentMessages?.[0]?.id;
    assert.ok(assistantMsgId, 'expected assistant agent message');

    // Wait for main assistant tool-calling loop to finish
    const completedMain = await waitFor(() => {
      const row = hub.app.db.db
        .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
        .get(assistantMsgId);
      return row && row.status === 'completed' ? row : null;
    });
    assert.ok(completedMain, 'expected main assistant reply to complete');

    // Verify newly created room exists in DB
    const newRoom = hub.app.db.db
      .prepare("SELECT * FROM agent_chat_rooms WHERE name = '反代排障' AND origin = 'agent_tool'")
      .get();
    assert.ok(newRoom, 'expected newly created room 「反代排障」 in DB');

    // Verify clickable kuro-session:// link in final assistant content
    const expectedLink = `[反代排障](kuro-session://${newRoom.id})`;
    assert.ok(
      completedMain.content.includes(expectedLink),
      `expected final reply "${completedMain.content}" to include "${expectedLink}"`
    );

    // Verify session_create trace recorded (and not duplicated)
    const traces = JSON.parse(completedMain.traces_json || '[]');
    const createTraces = traces.filter((t) => t.tool === 'session_create');
    assert.equal(createTraces.length, 1, 'expected exactly one session_create trace entry');
    assert.equal(createTraces[0].status, 'ok');

    // Verify initialMessage ('查一下 502') was dispatched into the new room and its reply completed
    const dispatchedUserMsg = hub.app.db.db
      .prepare("SELECT * FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'user'")
      .get(newRoom.id);
    assert.ok(dispatchedUserMsg, 'expected dispatched user message in new room');
    assert.equal(dispatchedUserMsg.content, '查一下 502');

    const dispatchedAgentMsg = await waitFor(() => {
      const row = hub.app.db.db
        .prepare("SELECT * FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent'")
        .get(newRoom.id);
      return row && row.status === 'completed' ? row : null;
    });
    assert.ok(dispatchedAgentMsg, 'expected dispatched room agent message to complete');

    // Verify gateway requests:
    // - Round 1 had tools (5 session defs + optional hub read defs)
    // - Round 2 had assistant tool_calls + role='tool' result
    // - Child dispatched room request had NO tools (fromSessionTool recursion guard!)
    const chatReqs = mockGw.requests.filter((r) => r.url === '/v1/chat/completions');
    const round1Req = chatReqs.find(
      (r) =>
        Array.isArray(r.body?.tools) &&
        r.body.tools.filter((t) => String(t?.function?.name || '').startsWith('session_')).length === 5 &&
        !r.body.messages.some((m) => m.role === 'tool')
    );
    const round2Req = chatReqs.find((r) => r.body?.messages?.some((m) => m.role === 'tool'));
    const childRoomReq = chatReqs.find((r) =>
      r.body?.messages?.some(
        (m) => m.role === 'user' && String(m.content || '').trim() === '查一下 502'
      )
    );
    assert.ok(round1Req, 'expected round 1 gateway request with 5 session tools');
    assert.ok(round2Req, 'expected round 2 gateway request carrying role=tool response');
    assert.ok(childRoomReq, 'expected dispatched child room gateway request');
    const childTools = Array.isArray(childRoomReq.body?.tools) ? childRoomReq.body.tools : [];
    const childSessionTools = childTools.filter((t) =>
      String(t?.function?.name || '').startsWith('session_')
    );
    const childHubReadTools = childTools.filter((t) =>
      String(t?.function?.name || '').startsWith('hub_')
    );
    assert.equal(
      childSessionTools.length,
      0,
      'dispatched child room must NOT receive session_* tools (max delegation depth = 1)'
    );
    assert.ok(
      childHubReadTools.length > 0,
      'P1-6: dispatched child room retains read-only hub_* tools'
    );
  } finally {
    await hub.close();
    await mockGw.close();
  }
});

test('E2E Gateway HTTP 400 tools-unsupported fallback retries cleanly without tools', async () => {
  const mockGw = await startToolLoopMockGateway({ rejectTools400: true });
  const hub = await createIsolatedHub({ gatewayUrl: mockGw.url });
  try {
    const postRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: hub.cookie },
      body: {
        content: '检查一下当前网关配置是否正常',
        disableAutoSpawn: true,
      },
    });
    assert.equal(postRes.status, 201);
    const msgId = postRes.json.agentMessages?.[0]?.id;
    assert.ok(msgId);

    const done = await waitFor(() => {
      const row = hub.app.db.db
        .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
        .get(msgId);
      return row && row.status === 'completed' ? row : null;
    });
    assert.ok(done, 'expected message to succeed after automatic 400 fallback without tools');
    assert.match(done.content, /无工具直答模式/);

    const chatReqs = mockGw.requests.filter((r) => r.url === '/v1/chat/completions');
    assert.ok(chatReqs.length >= 2);
    assert.equal(Array.isArray(chatReqs[0].body?.tools), true);
    assert.equal(chatReqs[1].body?.tools, undefined);
  } finally {
    await hub.close();
    await mockGw.close();
  }
});

test('P1-5: inbox_task / inbox / room-chief-inbox callers are strictly isolated and never gain isGlobal access', async () => {
  const hub = await createIsolatedHub();
  try {
    const { db, dsh } = hub.app;
    const ts = new Date().toISOString();
    const insertRoom = db.db.prepare(`
      INSERT OR REPLACE INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
        idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
        dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
        archived, session_group_id, last_read_at, created_at, updated_at
      ) VALUES (?, ?, '', 'chief', '["chief"]', 1, 0, 12000, 180, 30, 'chief', '', '', ?, 0, ?, ?, ?, '', 0, ?, ?, ?, ?)
    `);

    const inboxTaskId = 'room-inbox-task-p15-a';
    const otherInboxTaskId = 'room-inbox-task-p15-b';
    const childSubagentId = 'room-subagent-p15-child';
    insertRoom.run(inboxTaskId, '收件箱追踪A', `conv-${inboxTaskId}`, 'assistant', 'inbox_task', '', 'room-chief-inbox', ts, ts, ts);
    insertRoom.run(otherInboxTaskId, '收件箱追踪B', `conv-${otherInboxTaskId}`, 'assistant', 'inbox_task', '', 'room-chief-inbox', ts, ts, ts);
    insertRoom.run(childSubagentId, '追踪A子代理', `conv-${childSubagentId}`, 'subagent', 'manual', inboxTaskId, '', ts, ts, ts);
    insertRoom.run('room-chief-inbox', '收件箱', 'conv-room-chief-inbox', 'assistant', 'inbox', '', 'room-chief-inbox', ts, ts, ts);
    insertRoom.run('room-dm-developer', '程序员 DM', 'conv-room-dm-developer', 'dm', 'manual', '', 'room-dm-developer', ts, ts, ts);

    const inboxCaller = {
      id: inboxTaskId,
      kind: 'assistant',
      origin: 'inbox_task',
      defaultRoleId: 'chief',
      sessionGroupId: 'room-chief-inbox',
    };
    const chiefRole = { id: 'chief', name: '小黑' };

    // 1. Even with scope='all', includeInboxTasks=true, and callerScope='global', inbox_task ONLY sees itself & its own child
    const listRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: inboxCaller,
      callerRole: chiefRole,
      callerScope: 'global',
      toolName: 'session_list',
      args: { scope: 'all', includeInboxTasks: true },
    });
    assert.equal(listRes.ok, true);
    const listedIds = listRes.sessions.map((s) => s.roomId).sort();
    assert.deepEqual(listedIds, [inboxTaskId, childSubagentId].sort());

    // 2. inbox_task cannot read, send, or manage other rooms (assistant main, #channel, DM, other inbox_task)
    for (const forbiddenId of [ASSISTANT_ROOM_ID, DEFAULT_ROOM_ID, 'room-dm-developer', otherInboxTaskId]) {
      const rRead = await executeSessionTool({
        db,
        dsh,
        callerRoom: inboxCaller,
        callerRole: chiefRole,
        toolName: 'session_read',
        args: { roomId: forbiddenId },
      });
      assert.equal(rRead.ok, false);
      assert.match(rRead.error, /权限不足/);

      const rManage = await executeSessionTool({
        db,
        dsh,
        callerRoom: inboxCaller,
        callerRole: chiefRole,
        toolName: 'session_manage',
        args: { roomId: forbiddenId, action: 'pin' },
      });
      assert.equal(rManage.ok, false);
      assert.match(rManage.error, /权限不足/);
    }

    // 3. inbox_task CAN read itself and its own child subagent
    const readSelf = await executeSessionTool({
      db,
      dsh,
      callerRoom: inboxCaller,
      callerRole: chiefRole,
      toolName: 'session_read',
      args: { roomId: inboxTaskId },
    });
    assert.equal(readSelf.ok, true);

    const readChild = await executeSessionTool({
      db,
      dsh,
      callerRoom: inboxCaller,
      callerRole: chiefRole,
      toolName: 'session_read',
      args: { roomId: childSubagentId },
    });
    assert.equal(readChild.ok, true);

    // 4. room-chief-inbox itself also cannot read room-assistant-main
    const chiefInboxReadMain = await executeSessionTool({
      db,
      dsh,
      callerRoom: { id: 'room-chief-inbox', kind: 'assistant', origin: 'inbox' },
      callerRole: chiefRole,
      toolName: 'session_read',
      args: { roomId: ASSISTANT_ROOM_ID },
    });
    assert.equal(chiefInboxReadMain.ok, false);
    assert.match(chiefInboxReadMain.error, /权限不足/);
  } finally {
    await hub.close();
  }
});

test('P1-6: session_send rejects acp_observed subagent, running subagent, and room-chief-inbox / origin=inbox', async () => {
  const hub = await createIsolatedHub();
  try {
    const { db, dsh } = hub.app;
    const ts = new Date().toISOString();
    const insertRoom = db.db.prepare(`
      INSERT OR REPLACE INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
        idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
        dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
        archived, session_group_id, subagent_source, subagent_state, last_read_at, created_at, updated_at
      ) VALUES (?, ?, '', 'developer', '["developer"]', 0, 0, 12000, 180, 30, 'developer', '', '', ?, 0, ?, ?, ?, '', 0, '', ?, ?, ?, ?, ?)
    `);

    insertRoom.run('room-sub-observed', '观测子代理', 'conv-sub-obs', 'subagent', 'manual', ASSISTANT_ROOM_ID, 'acp_observed', 'idle', ts, ts, ts);
    insertRoom.run('room-sub-busy', '运行中子代理', 'conv-sub-busy', 'subagent', 'manual', ASSISTANT_ROOM_ID, 'spawned', 'running', ts, ts, ts);
    insertRoom.run('room-sub-idle', '空闲子代理', 'conv-sub-idle', 'subagent', 'manual', ASSISTANT_ROOM_ID, 'spawned', 'idle', ts, ts, ts);
    insertRoom.run('room-chief-inbox', '收件箱', 'conv-chief-inbox', 'assistant', 'inbox', '', '', '', ts, ts, ts);
    insertRoom.run('room-inbox-task-ok', '追踪任务', 'conv-inbox-task-ok', 'assistant', 'inbox_task', '', '', '', ts, ts, ts);

    const chiefRoom = {
      id: ASSISTANT_ROOM_ID,
      kind: 'assistant',
      defaultRoleId: 'chief',
      sessionGroupId: ASSISTANT_ROOM_ID,
    };
    const chiefRole = { id: 'chief', name: '小黑' };

    let dispatchCount = 0;
    const mockDispatch = async ({ roomId }) => {
      dispatchCount += 1;
      return { ok: true, messageId: `msg-${roomId}-${dispatchCount}` };
    };

    const obsRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_send',
      args: { roomId: 'room-sub-observed', message: '你好' },
      dispatchMessage: mockDispatch,
    });
    assert.equal(obsRes.ok, false);
    assert.match(obsRes.error, /只读观测子代理|acp_observed/);

    const busyRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_send',
      args: { roomId: 'room-sub-busy', message: '继续' },
      dispatchMessage: mockDispatch,
    });
    assert.equal(busyRes.ok, false);
    assert.match(busyRes.error, /运行中/);

    const inboxRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_send',
      args: { roomId: 'room-chief-inbox', message: '发给收件箱' },
      dispatchMessage: mockDispatch,
    });
    assert.equal(inboxRes.ok, false);
    assert.match(inboxRes.error, /收件箱/);
    assert.equal(dispatchCount, 0);

    // Permitted idle non-observed subagent & normal inbox_task room still succeed
    const idleSubRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_send',
      args: { roomId: 'room-sub-idle', message: '追问一句' },
      dispatchMessage: mockDispatch,
    });
    assert.equal(idleSubRes.ok, true);

    const taskRes = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_send',
      args: { roomId: 'room-inbox-task-ok', message: '补充线索' },
      dispatchMessage: mockDispatch,
    });
    assert.equal(taskRes.ok, true);
    assert.equal(dispatchCount, 2);
  } finally {
    await hub.close();
  }
});

test('P2-1: resolveRoleInfo queries agent_chat_role_prefs when dsh adapter is absent', async () => {
  const hub = await createIsolatedHub();
  try {
    const { db } = hub.app;
    const ts = new Date().toISOString();
    const insertPref = db.db.prepare(`
      INSERT OR REPLACE INTO agent_chat_role_prefs (
        role_id, name, desc, definition, avatar, color, keywords_json,
        default_model, auto_model, allow_self_escalation, thought_level,
        enabled, is_custom, updated_at
      ) VALUES (?, ?, '', '', '', '', '[]', '', 1, 0, 'auto', ?, 1, ?)
    `);
    insertPref.run('custom-analyst', '数据分析师', 1, ts);
    insertPref.run('custom-disabled', '停用角色', 0, ts);

    const chiefRoom = {
      id: ASSISTANT_ROOM_ID,
      kind: 'assistant',
      defaultRoleId: 'chief',
      sessionGroupId: ASSISTANT_ROOM_ID,
    };
    const chiefRole = { id: 'chief', name: '小黑' };

    // dsh = null forces SQLite fallback via agent_chat_role_prefs
    const created = await executeSessionTool({
      db,
      dsh: null,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_create',
      args: { title: '季度指标拆解', kind: 'dm', roleId: 'custom-analyst' },
    });
    assert.equal(created.ok, true);
    assert.equal(created.roleId, 'custom-analyst');
    const row = db.db.prepare('SELECT description FROM agent_chat_rooms WHERE id = ?').get(created.roomId);
    assert.match(row.description, /数据分析师/);

    const disabledRes = await executeSessionTool({
      db,
      dsh: null,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_create',
      args: { title: '不应创建', kind: 'dm', roleId: 'custom-disabled' },
    });
    assert.equal(disabledRes.ok, false);
    assert.match(disabledRes.error, /已禁用/);
  } finally {
    await hub.close();
  }
});

test('P2-2: session_list(scope=self) honors kind filter and session_manage rejects archive on singleton system rooms', async () => {
  const hub = await createIsolatedHub();
  try {
    const { db, dsh } = hub.app;
    const ts = new Date().toISOString();
    db.db
      .prepare(`
        INSERT OR REPLACE INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
          dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
          archived, session_group_id, last_read_at, created_at, updated_at
        ) VALUES ('room-chief-inbox', '收件箱', '', 'chief', '["chief"]', 1, 0, 12000, 180, 30, 'chief', '', '', 'conv-chief-inbox', 0, 'assistant', 'inbox', '', '', 0, 'room-chief-inbox', ?, ?, ?)
      `)
      .run(ts, ts, ts);

    const chiefRoom = {
      id: ASSISTANT_ROOM_ID,
      kind: 'assistant',
      defaultRoleId: 'chief',
      sessionGroupId: ASSISTANT_ROOM_ID,
    };
    const chiefRole = { id: 'chief', name: '小黑' };

    // 1. Global caller with scope='self' and kind='dm' MUST NOT return assistant rooms
    const selfDmOnly = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_list',
      args: { scope: 'self', kind: 'dm' },
    });
    assert.equal(selfDmOnly.ok, true);
    assert.equal(selfDmOnly.sessions.every((s) => s.kind === 'dm'), true);
    assert.equal(selfDmOnly.sessions.some((s) => s.roomId === ASSISTANT_ROOM_ID), false);

    // 2. Global caller in #channel with scope='self' and kind='channel' ONLY returns channel rooms (not assistant)
    const channelSelfOnly = await executeSessionTool({
      db,
      dsh,
      callerRoom: { id: DEFAULT_ROOM_ID, kind: 'channel' },
      callerRole: chiefRole,
      toolName: 'session_list',
      args: { scope: 'self', kind: 'channel' },
    });
    assert.equal(channelSelfOnly.ok, true);
    assert.ok(channelSelfOnly.sessions.length >= 1);
    assert.equal(channelSelfOnly.sessions.every((s) => s.kind === 'channel'), true);
    assert.equal(channelSelfOnly.sessions.some((s) => s.roomId === ASSISTANT_ROOM_ID), false);

    // 3. Archiving singleton system rooms room-assistant-main and room-chief-inbox is rejected
    const archiveMain = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: ASSISTANT_ROOM_ID, action: 'archive' },
    });
    assert.equal(archiveMain.ok, false);
    assert.match(archiveMain.error, /不支持归档/);
    assert.equal(
      db.db.prepare('SELECT archived FROM agent_chat_rooms WHERE id = ?').get(ASSISTANT_ROOM_ID).archived,
      0
    );

    const archiveInbox = await executeSessionTool({
      db,
      dsh,
      callerRoom: chiefRoom,
      callerRole: chiefRole,
      toolName: 'session_manage',
      args: { roomId: 'room-chief-inbox', action: 'archive' },
    });
    assert.equal(archiveInbox.ok, false);
    assert.match(archiveInbox.error, /不支持归档/);
    assert.equal(
      db.db.prepare('SELECT archived FROM agent_chat_rooms WHERE id = ?').get('room-chief-inbox').archived,
      0
    );
  } finally {
    await hub.close();
  }
});
