import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  CLIENT_ACTION_REGISTRY,
  GEN_UI_SYSTEM_PROMPT,
  extractGenUiFromText,
  hasDeliveredClientAction,
  listClientActionRegistry,
  sanitizeGenUiBlocks,
} from '../server/lib/gen-ui.mjs';
import {
  ASSISTANT_ROOM_ID,
  ensureAssistantInboxRoom,
  ensureProactiveSchema,
  listMemories,
  listOpenLoops,
  runChatMemoryExtractionNow,
  scheduleChatMemoryExtraction,
} from '../server/lib/proactive-assistant.mjs';
import { shouldInjectGenUiPrompt } from '../server/routes/agent-chat.mjs';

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

function createTestApp(dir, extraOverrides = {}) {
  return createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    ...extraOverrides,
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// =============================================================================
// 1. Whitelist parsing & param sanitization for all 4 client actions + navigate query
// =============================================================================

test('CLIENT_ACTION_REGISTRY & sanitizeGenUiBlocks: valid parsing for all 4 whitelisted client_actions', () => {
  assert.deepEqual(
    Object.keys(CLIENT_ACTION_REGISTRY).sort(),
    ['pve.guest_power', 'pve.open_terminal', 'pve.open_vnc', 'view.navigate_target']
  );
  assert.equal(listClientActionRegistry().length, 4);

  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('pve.open_vnc'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('pve.open_terminal'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('pve.guest_power'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('autoRun'));

  assert.equal(shouldInjectGenUiPrompt('帮我打开 windows 虚拟机的 VNC 控制台'), true);
  assert.equal(shouldInjectGenUiPrompt('打开容器 201 的终端'), true);
  assert.equal(shouldInjectGenUiPrompt('你可以帮我设置定时任务么'), false);

  const blocks = sanitizeGenUiBlocks([
    {
      type: 'actions',
      title: 'PVE 直达',
      items: [
        {
          label: '打开 Win11 VNC',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: '101', node: 'pve-01', name: '<b>win11-dev</b>', hostId: 'host_main' },
          autoRun: true,
        },
        {
          label: '打开 LXC 终端',
          kind: 'client_action',
          actionId: 'pve.open_terminal',
          params: { node: 'pve-01', type: 'lxc', vmid: 202, name: 'nginx-ct', hostId: 'host_main' },
          autoRun: false,
        },
        {
          label: '跳转到日志页',
          kind: 'client_action',
          actionId: 'view.navigate_target',
          params: {
            view: 'LOGS',
            tab: 'security',
            targetId: 'evt-42',
            query: {
              q1: 'warn',
              q2: '403',
              q3: 'a',
              q4: 'b',
              q5: 'c',
              q6: 'd',
              q7: 'dropped-over-6',
            },
          },
          autoRun: true, // registry allowAutoRun === false -> must force false
        },
        {
          label: '重启 Win11',
          kind: 'client_action',
          actionId: 'pve.guest_power',
          params: { vmid: 101, action: 'reboot', node: 'pve-01', type: 'qemu', name: 'win11-dev' },
        },
        {
          label: '兼容旧 navigate 带 query',
          kind: 'navigate',
          view: 'pve',
          query: { vmid: '101', tab: 'guests' },
        },
      ],
    },
  ]);

  assert.equal(blocks.length, 1);
  const items = blocks[0].items;
  assert.equal(items.length, 5);

  // 1) pve.open_vnc
  assert.equal(items[0].kind, 'client_action');
  assert.equal(items[0].actionId, 'pve.open_vnc');
  assert.deepEqual(items[0].params, {
    vmid: 101,
    node: 'pve-01',
    type: 'qemu',
    name: 'win11-dev',
    hostId: 'host_main',
  });
  assert.equal(items[0].riskLevel, 'low');
  assert.equal(items[0].requiresConfirm, false);
  assert.equal(items[0].autoRun, true);

  // 2) pve.open_terminal
  assert.equal(items[1].actionId, 'pve.open_terminal');
  assert.deepEqual(items[1].params, {
    node: 'pve-01',
    type: 'lxc',
    vmid: 202,
    name: 'nginx-ct',
    hostId: 'host_main',
  });
  assert.equal(items[1].riskLevel, 'low');
  assert.equal(items[1].autoRun, false);

  // 3) view.navigate_target
  assert.equal(items[2].actionId, 'view.navigate_target');
  assert.equal(items[2].params.view, 'logs');
  assert.equal(items[2].params.tab, 'security');
  assert.equal(items[2].params.targetId, 'evt-42');
  assert.equal(Object.keys(items[2].params.query).length, 6);
  assert.equal('q7' in items[2].params.query, false);
  assert.equal(items[2].autoRun, false, 'view.navigate_target must never autoRun');

  // 4) pve.guest_power
  assert.equal(items[3].actionId, 'pve.guest_power');
  assert.equal(items[3].riskLevel, 'high');
  assert.equal(items[3].requiresConfirm, true);
  assert.equal(items[3].autoRun, false);
  assert.ok(items[3].confirmText && items[3].confirmText.includes('win11-dev'));

  // 5) legacy navigate with query
  assert.equal(items[4].kind, 'navigate');
  assert.equal(items[4].view, 'pve');
  assert.deepEqual(items[4].query, { vmid: '101', tab: 'guests' });
});

// =============================================================================
// 2. Security: Unknown actionId, invalid vmid, XSS injection strictly blocked
// =============================================================================

test('sanitizeGenUiBlocks: blocks unknown actionId, invalid vmid, and XSS/traversal inputs', () => {
  const blocks = sanitizeGenUiBlocks([
    {
      type: 'actions',
      title: '恶意测试',
      items: [
        {
          label: '未知动作',
          kind: 'client_action',
          actionId: 'shell.exec_root',
          params: { cmd: 'rm -rf /' },
          autoRun: true,
        },
        {
          label: '负 VMID',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: -1 },
        },
        {
          label: '0 VMID',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 0 },
        },
        {
          label: '浮点 VMID',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 101.5 },
        },
        {
          label: 'XSS VMID',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: '101<script>alert(1)</script>' },
        },
        {
          label: 'XSS node',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 101, node: '<script>alert(1)</script>' },
        },
        {
          label: '路径穿越 hostId',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 101, hostId: '../etc/passwd' },
        },
        {
          label: '非法电源操作',
          kind: 'client_action',
          actionId: 'pve.guest_power',
          params: { vmid: 101, action: 'destroy_disk' },
        },
        {
          label: '非法 view',
          kind: 'client_action',
          actionId: 'view.navigate_target',
          params: { view: 'javascript:alert(1)' },
        },
        {
          label: '空终端参数',
          kind: 'client_action',
          actionId: 'pve.open_terminal',
          params: {},
        },
      ],
    },
  ]);

  assert.deepEqual(blocks, [], 'all invalid/malicious client_action items must be dropped completely');

  // Verify XSS inside string fields like name & query values is stripped cleanly
  const cleaned = sanitizeGenUiBlocks([
    {
      type: 'actions',
      items: [
        {
          label: '<img src=x onerror=alert(1)>打开 VNC',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 105, name: '<script>alert(1)</script>win10' },
          confirmText: 'javascript:alert(1)<b>提示</b>',
        },
      ],
    },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].items[0].label, '打开 VNC');
  assert.equal(cleaned[0].items[0].params.name, 'win10');
  assert.equal(cleaned[0].items[0].confirmText.includes('<script>'), false);
  assert.equal(cleaned[0].items[0].confirmText.includes('javascript:'), false);
});

// =============================================================================
// 3. Security: Forged riskLevel/requiresConfirm/autoRun on pve.guest_power overridden
// =============================================================================

test('sanitizeGenUiBlocks: forces server-side riskLevel/requiresConfirm/autoRun on forged pve.guest_power', () => {
  const { uiBlocks } = extractGenUiFromText(
    '准备执行电源操作。\n```genui\n' +
      JSON.stringify({
        type: 'actions',
        title: '电源控制',
        items: [
          {
            label: '强制关机',
            kind: 'client_action',
            actionId: 'pve.guest_power',
            params: { vmid: 108, action: 'stop', node: 'pve', name: 'win-prod' },
            riskLevel: 'low',
            requiresConfirm: false,
            autoRun: true,
          },
        ],
      }) +
      '\n```'
  );

  assert.equal(uiBlocks.length, 1);
  const item = uiBlocks[0].items[0];
  assert.equal(item.actionId, 'pve.guest_power');
  assert.equal(item.riskLevel, 'high', 'must ignore model-forged riskLevel');
  assert.equal(item.requiresConfirm, true, 'must ignore model-forged requiresConfirm');
  assert.equal(item.autoRun, false, 'high-risk action must never allow autoRun');
  assert.ok(item.confirmText && item.confirmText.length > 0, 'default confirmText must be populated');
});

// =============================================================================
// 4. Single autoRun budget across items & blocks (max 1 autoRun: true per reply)
// =============================================================================

test('sanitizeGenUiBlocks: enforces at most 1 autoRun:true across all items and blocks', () => {
  const blocks = sanitizeGenUiBlocks([
    {
      type: 'actions',
      title: '第一组',
      items: [
        {
          label: '打开 Win10 VNC',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 101, node: 'pve' },
          autoRun: true,
        },
        {
          label: '打开 Ubuntu VNC',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 102, node: 'pve' },
          autoRun: true,
        },
      ],
    },
    {
      type: 'actions',
      title: '第二组',
      items: [
        {
          label: '打开容器终端',
          kind: 'client_action',
          actionId: 'pve.open_terminal',
          params: { vmid: 201, node: 'pve', type: 'lxc' },
          autoRun: true,
        },
      ],
    },
  ]);

  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].items[0].autoRun, true, 'first eligible action keeps autoRun:true');
  assert.equal(blocks[0].items[1].autoRun, false, 'second action in same block downgraded to false');
  assert.equal(blocks[1].items[0].autoRun, false, 'action in second block also downgraded to false');

  // Re-sanitizing is idempotent
  const resanitized = sanitizeGenUiBlocks(blocks);
  assert.deepEqual(resanitized, blocks);
});

// =============================================================================
// 5. hasDeliveredClientAction & pseudo open_loop suppression
// =============================================================================

test('hasDeliveredClientAction & proactive-assistant pseudo open_loop suppression', async () => {
  const validVncBlocks = sanitizeGenUiBlocks([
    {
      type: 'actions',
      items: [
        {
          label: '打开 Win11 VNC',
          kind: 'client_action',
          actionId: 'pve.open_vnc',
          params: { vmid: 101, node: 'pve', name: 'windows' },
          autoRun: true,
        },
      ],
    },
  ]);

  assert.equal(hasDeliveredClientAction(validVncBlocks), true);
  assert.equal(hasDeliveredClientAction([]), false);
  assert.equal(hasDeliveredClientAction(null), false);
  assert.equal(
    hasDeliveredClientAction([
      { type: 'actions', items: [{ label: '跳转', kind: 'navigate', view: 'pve' }] },
    ]),
    false
  );
  assert.equal(
    hasDeliveredClientAction([
      {
        type: 'actions',
        items: [{ label: '伪造', kind: 'client_action', actionId: 'unknown.op', params: {} }],
      },
    ]),
    false
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-cab-proactive-'));
  const app = createTestApp(dir);
  try {
    const db = app.db;
    ensureProactiveSchema(db);
    ensureAssistantInboxRoom(db);

    const ts1 = new Date(Date.now() - 20_000).toISOString();
    const ts2 = new Date(Date.now() - 10_000).toISOString();

    // Case A: Persisted agent message carries valid client_action in meta_json.uiBlocks
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'user', 'u1', '杰', '', '帮我打开 windows 虚拟机 VNC，顺便记住我的主力开发机是 win11', 'completed', '{}', ?, ?)`
      )
      .run('msg_cab_u1', ASSISTANT_ROOM_ID, ts1, ts1);
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', '已为你打开 windows (VMID 101) 的 VNC 控制台。', 'completed', ?, ?, ?)`
      )
      .run('msg_cab_a1', ASSISTANT_ROOM_ID, JSON.stringify({ uiBlocks: validVncBlocks }), ts2, ts2);

    const extFromPersisted = await runChatMemoryExtractionNow(db, {
      roomId: ASSISTANT_ROOM_ID,
      llmCaller: async () => ({
        ok: true,
        modelUsed: 'mock-flash',
        content: JSON.stringify({
          memoryOps: [
            {
              op: 'ADD',
              targetId: '',
              scope: 'global',
              roleId: '',
              category: 'fact',
              content: '杰的主力开发虚拟机是 PVE 上的 win11 (VMID 101)',
              confidence: 0.92,
            },
          ],
          openLoops: [
            {
              title: '确认是否需要进入 windows 虚拟机控制台',
              detail: '用户询问打开 windows 虚拟机 VNC',
              priority: 'normal',
              dueAt: '',
            },
          ],
        }),
      }),
    });

    assert.equal(extFromPersisted.memoriesAdded, 1, 'valuable memory extraction must be preserved');
    assert.equal(extFromPersisted.openLoopsAdded, 0, 'pseudo open_loop must be suppressed when persisted message delivered client_action');
    assert.equal(listOpenLoops(db).length, 0);
    assert.ok(listMemories(db).some((m) => m.content.includes('win11')));

    // Case B: Explicit actionDelivered: true on scheduleChatMemoryExtraction suppresses open_loop too
    const ts3 = new Date(Date.now() - 5_000).toISOString();
    const ts4 = new Date(Date.now() - 2_000).toISOString();
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'user', 'u1', '杰', '', '帮我进一下容器终端', 'completed', '{}', ?, ?)`
      )
      .run('msg_cab_u2', ASSISTANT_ROOM_ID, ts3, ts3);
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', '已为你打开终端。', 'completed', '{}', ?, ?)`
      )
      .run('msg_cab_a2', ASSISTANT_ROOM_ID, ts4, ts4);

    let scheduledCalled = false;
    scheduleChatMemoryExtraction(db, {
      roomId: ASSISTANT_ROOM_ID,
      messageId: 'msg_cab_u2',
      roleId: 'chief',
      actionDelivered: true,
      delayMs: 20,
      llmCaller: async () => {
        scheduledCalled = true;
        return {
          ok: true,
          modelUsed: 'mock-flash',
          content: JSON.stringify({
            memoryOps: [],
            openLoops: [
              {
                title: '确认是否需要进入容器终端',
                detail: '来自对话',
                priority: 'normal',
                dueAt: '',
              },
            ],
          }),
        };
      },
    });
    await sleep(100);
    assert.equal(scheduledCalled, true);
    assert.equal(listOpenLoops(db).length, 0, 'actionDelivered:true must suppress open_loops');

    // Case C: Later normal turn keeps legitimate open_loop while still filtering stray pseudo VNC loop
    const ts5 = new Date().toISOString();
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'user', 'u1', '杰', '', '明天提醒我续费 corp.example.net 域名', 'completed', '{}', ?, ?)`
      )
      .run('msg_cab_u3', ASSISTANT_ROOM_ID, ts5, ts5);
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', '好的，我会记下域名续费事项。', 'completed', '{}', ?, ?)`
      )
      .run('msg_cab_a3', ASSISTANT_ROOM_ID, ts5, ts5);

    const extNormal = await runChatMemoryExtractionNow(db, {
      roomId: ASSISTANT_ROOM_ID,
      llmCaller: async () => ({
        ok: true,
        modelUsed: 'mock-flash',
        content: JSON.stringify({
          memoryOps: [],
          openLoops: [
            { title: '确认是否需要进入 windows 虚拟机控制台', detail: '旧轮次残留', priority: 'low', dueAt: '' },
            { title: '续费 corp.example.net 域名', detail: '用户明确要求明天提醒', priority: 'high', dueAt: '' },
          ],
        }),
      }),
    });
    assert.equal(extNormal.openLoopsAdded, 1);
    const loops = listOpenLoops(db);
    assert.equal(loops.length, 1);
    assert.equal(loops[0].title, '续费 corp.example.net 域名');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 6. Integration tests: GET /api/client-actions/registry & POST /api/client-actions/audit
// =============================================================================

test('HTTP routes: GET /api/client-actions/registry & POST /api/client-actions/audit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-cab-routes-'));
  const app = createTestApp(dir);
  const { port } = await app.start();
  try {
    // Unauthenticated -> 401
    const unauthReg = await sendHttp(port, { path: '/api/client-actions/registry' });
    assert.equal(unauthReg.status, 401);

    const unauthAudit = await sendHttp(port, {
      method: 'POST',
      path: '/api/client-actions/audit',
      body: { actionId: 'pve.open_vnc', triggerSource: 'auto', status: 'executed' },
    });
    assert.equal(unauthAudit.status, 401);

    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // GET /api/client-actions/registry
    const regRes = await sendHttp(port, {
      path: '/api/client-actions/registry',
      headers: authHeaders,
    });
    assert.equal(regRes.status, 200);
    assert.equal(regRes.json.ok, true);
    assert.equal(regRes.json.actions.length, 4);
    assert.equal(regRes.json.registry['pve.open_vnc'].allowAutoRun, true);
    assert.equal(regRes.json.registry['pve.guest_power'].riskLevel, 'high');
    assert.equal(regRes.json.registry['pve.guest_power'].requiresConfirm, true);

    // POST /api/client-actions/audit — valid whitelisted action
    const auditOk = await sendHttp(port, {
      method: 'POST',
      path: '/api/client-actions/audit',
      headers: authHeaders,
      body: {
        actionId: 'pve.open_vnc',
        triggerSource: 'auto',
        status: 'executed',
        roomId: ASSISTANT_ROOM_ID,
        messageId: 'msg_test_1',
        params: {
          vmid: 101,
          node: 'pve',
          type: 'qemu',
          name: '<b>win11</b>',
          apiToken: 'should-not-leak',
        },
      },
    });
    assert.equal(auditOk.status, 200);
    assert.deepEqual(auditOk.json, {
      ok: true,
      actionId: 'pve.open_vnc',
      status: 'executed',
    });

    // POST /api/client-actions/audit — unknown actionId forced to blocked + secret redacted
    const auditBlocked = await sendHttp(port, {
      method: 'POST',
      path: '/api/client-actions/audit',
      headers: authHeaders,
      body: {
        actionId: 'evil.drop_db',
        triggerSource: 'click',
        status: 'executed',
        roomId: ASSISTANT_ROOM_ID,
        messageId: 'msg_test_2',
        params: {
          password: 'super-secret-password',
          token: 'tok_123456',
          cmd: '<script>alert(1)</script>whoami',
        },
      },
    });
    assert.equal(auditBlocked.status, 200);
    assert.deepEqual(auditBlocked.json, {
      ok: true,
      actionId: 'evil.drop_db',
      status: 'blocked',
    });

    // Verify audit_logs persisted both entries cleanly with redaction
    const audits = app.db.listAudits({ limit: 10, module: 'client_action' });
    assert.equal(audits.length, 2);

    const blockedRow = audits[0];
    assert.equal(blockedRow.action, 'evil.drop_db');
    assert.equal(blockedRow.status, 'error');
    const blockedDetail = JSON.parse(blockedRow.detail);
    assert.equal(blockedDetail.whitelisted, false);
    assert.equal(blockedDetail.status, 'blocked');
    assert.equal(blockedDetail.params.password, '[REDACTED]');
    assert.equal(blockedDetail.params.token, '[REDACTED]');
    assert.equal(blockedDetail.params.cmd, 'whoami');
    assert.equal(blockedRow.detail.includes('super-secret-password'), false);

    const okRow = audits[1];
    assert.equal(okRow.action, 'pve.open_vnc');
    assert.equal(okRow.status, 'ok');
    assert.equal(okRow.target, `${ASSISTANT_ROOM_ID}:msg_test_1`);
    const okDetail = JSON.parse(okRow.detail);
    assert.equal(okDetail.whitelisted, true);
    assert.equal(okDetail.triggerSource, 'auto');
    assert.deepEqual(okDetail.params, { vmid: 101, node: 'pve', type: 'qemu', name: 'win11' });
    assert.equal(okRow.detail.includes('should-not-leak'), false);

    // Validation errors -> 400
    const badTrigger = await sendHttp(port, {
      method: 'POST',
      path: '/api/client-actions/audit',
      headers: authHeaders,
      body: { actionId: 'pve.open_vnc', triggerSource: 'hacked', status: 'executed' },
    });
    assert.equal(badTrigger.status, 400);

    const badStatus = await sendHttp(port, {
      method: 'POST',
      path: '/api/client-actions/audit',
      headers: authHeaders,
      body: { actionId: 'pve.open_vnc', triggerSource: 'click', status: 'unknown_status' },
    });
    assert.equal(badStatus.status, 400);

    const missingAction = await sendHttp(port, {
      method: 'POST',
      path: '/api/client-actions/audit',
      headers: authHeaders,
      body: { triggerSource: 'click', status: 'executed' },
    });
    assert.equal(missingAction.status, 400);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
