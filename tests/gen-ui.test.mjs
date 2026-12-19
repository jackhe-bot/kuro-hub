import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import {
  GEN_UI_INTERACTIVE_PROMPT,
  GEN_UI_SYSTEM_PROMPT,
  MAX_UI_BLOCKS,
  extractGenUiFromText,
  panelCardsToGenUiBlocks,
  sanitizeGenUiBlocks,
} from '../server/lib/gen-ui.mjs';
import {
  bindGenUiInteractions,
  renderGenUiBlocksHtml,
} from '../public/js/gen-ui.js';
import {
  ASSISTANT_ROOM_ID,
  assembleRoomContext,
  resolveGenUiPromptMode,
  shouldInjectGenUiPrompt,
  shouldInjectInteractiveGenUiPrompt,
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
// 1. Unit tests: sanitizeGenUiBlocks & XSS stripping & 7 component types
// =============================================================================

test('sanitizeGenUiBlocks: validates all 7 component types, strips XSS/HTML, enforces max 4 blocks', () => {
  const sanitized = sanitizeGenUiBlocks([
    {
      type: 'metrics',
      title: '<b>系统指标</b><script>alert(1)</script>',
      tone: 'success',
      items: [
        { label: 'CPU', value: '24%', delta: '-3%', tone: 'ok' },
        { label: '', value: 'ignored' },
      ],
      action: { label: '打开 PVE', view: 'pve' },
    },
    {
      type: 'chart',
      chartType: 'bar',
      title: '内存对比',
      unit: '%',
      data: [
        { label: 'router', value: 60, tone: 'blue' },
        { label: 'bad', value: 'NaN' },
        { label: 'core', value: 80.123, tone: 'warn' },
      ],
    },
    {
      type: 'table',
      title: '节点列表',
      columns: [
        { key: 'name', label: '名称' },
        { key: 'status', label: '状态', align: 'right' },
      ],
      rows: [
        { name: '<img src=x onerror=alert(1)>pve-1', status: '运行中', secretExtra: 'dropped' },
      ],
      statusCol: 'status',
    },
    {
      type: 'unknown_evil',
      html: '<iframe src="evil"></iframe>',
    },
    {
      type: 'actions',
      title: '快捷动作',
      items: [
        { label: '跳转', kind: 'navigate', view: 'pve', tone: 'blue' },
        { label: '非法视图', kind: 'navigate', view: '../../etc/passwd' },
        { label: '复制', kind: 'copy', value: 'systemctl status nginx' },
      ],
    },
    {
      type: 'kv',
      title: '第 5 块应被上限截断',
      items: [{ label: 'K', value: 'V' }],
    },
  ]);

  assert.equal(sanitized.length, MAX_UI_BLOCKS);
  assert.equal(sanitized[0].type, 'metrics');
  assert.equal(sanitized[0].title, '系统指标');
  assert.equal(sanitized[0].tone, 'ok');
  assert.equal(sanitized[0].items.length, 1);

  assert.equal(sanitized[1].type, 'chart');
  assert.equal(sanitized[1].data.length, 2);
  assert.equal(sanitized[1].data[1].value, 80.12);

  assert.equal(sanitized[2].type, 'table');
  assert.equal(sanitized[2].rows[0].name, 'pve-1');
  assert.equal('secretExtra' in sanitized[2].rows[0], false);

  assert.equal(sanitized[3].type, 'actions');
  assert.equal(sanitized[3].items.length, 2);

  // Also test comparison, steps & kv directly
  const extra3 = sanitizeGenUiBlocks([
    {
      type: 'comparison',
      title: '方案对比',
      options: [{ name: '方案 A', recommended: true, pros: ['快'], cons: ['贵'], metrics: [{ label: '延迟', value: '12ms' }] }],
    },
    {
      type: 'steps',
      title: '排障步骤',
      items: [{ title: '查日志', status: 'done', owner: '运维员' }],
    },
    {
      type: 'kv',
      title: '配置摘要',
      items: [{ label: '端口', value: '4400', mono: true }],
    },
  ]);
  assert.deepEqual(extra3.map((b) => b.type), ['comparison', 'steps', 'kv']);
  assert.equal(extra3[2].items[0].mono, true);
});

// =============================================================================
// 2. Unit tests: extractGenUiFromText & panelCardsToGenUiBlocks & Prompt Injection
// =============================================================================

test('extractGenUiFromText: single/array fences, trailing comma tolerance, broken JSON stripping & chitchat', () => {
  // Single block with trailing comma
  const single = extractGenUiFromText(
    '巡检完成，状态正常。\n\n```genui\n{"type":"metrics","title":"健康度","items":[{"label":"在线","value":"4/4",},]}\n```'
  );
  assert.equal(single.cleanedContent, '巡检完成，状态正常。');
  assert.equal(single.uiBlocks.length, 1);
  assert.equal(single.uiBlocks[0].type, 'metrics');
  assert.equal(single.cleanedContent.includes('```'), false);

  // json:genui array with multiple blocks
  const multi = extractGenUiFromText(
    '```json:genui\n[{"type":"kv","items":[{"label":"Host","value":"192.168.31.12"}]},{"type":"actions","items":[{"label":"打开日志","kind":"navigate","view":"logs"}]}]\n```'
  );
  assert.equal(multi.uiBlocks.length, 2);
  assert.ok(multi.cleanedContent.length > 0, 'pure UI reply should receive clean minimal lead-in');

  // Malformed JSON -> stripped cleanly without crashing or leaking raw fence
  const broken = extractGenUiFromText('结论如下：\n```genui\n{ not valid json \n```');
  assert.equal(broken.cleanedContent, '结论如下：');
  assert.deepEqual(broken.uiBlocks, []);

  // Plain chitchat -> untouched & zero blocks
  const chitchat = extractGenUiFromText('你好呀，有什么可以帮你的？');
  assert.equal(chitchat.cleanedContent, '你好呀，有什么可以帮你的？');
  assert.deepEqual(chitchat.uiBlocks, []);
});

test('panelCardsToGenUiBlocks & assembleRoomContext GEN_UI_SYSTEM_PROMPT injection', () => {
  const blocks = panelCardsToGenUiBlocks([
    {
      view: 'pve',
      title: '虚拟机 PVE 实时状态',
      badge: '运行中 4/4',
      tone: 'ok',
      kpis: [
        { label: '在线节点', value: '1/1', sub: 'CPU 14% · 内存 61%', tone: 'ok' },
        { label: 'QEMU 虚拟机', value: '3/3', sub: '运行中', tone: 'blue' },
      ],
      chartType: 'bar',
      chartTitle: 'PVE 实例内存占用对比',
      chartUnit: '%',
      chartData: [
        { label: 'router-gateway', value: 60, tone: 'blue' },
        { label: 'core-services', value: 80, tone: 'warn' },
      ],
      items: [
        { name: 'router-gateway', meta: 'VMID 100', status: '运行中 · 内存 60%', tone: 'ok' },
      ],
      actionLabel: '打开虚拟机 PVE ↗',
      actionView: 'pve',
    },
  ]);

  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks.map((b) => b.type), ['metrics', 'chart', 'table', 'actions']);

  // assembleRoomContext auto-injects GEN_UI_SYSTEM_PROMPT for normal queries, skips for chitchat
  const normalCtx = assembleRoomContext({
    room: { id: ASSISTANT_ROOM_ID, name: '主助理', defaultRoleId: 'chief', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    currentQuery: '帮我分析下 PVE 宿主机内存占用趋势',
  });
  assert.ok(normalCtx.promptContext.includes('[Generative UI 声明式视图规范]'));

  const chitchatCtx = assembleRoomContext({
    room: { id: ASSISTANT_ROOM_ID, name: '主助理', defaultRoleId: 'chief', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    currentQuery: '你好',
  });
  assert.equal(chitchatCtx.promptContext.includes(GEN_UI_SYSTEM_PROMPT), false);
});

// =============================================================================
// 3. E2E HTTP: Model Gateway & Demo mode return sanitized meta.uiBlocks
// =============================================================================

test('E2E POST /messages: Model Gateway strips ```genui into meta.uiBlocks & Demo mode auto-generates uiBlocks', async () => {
  // Part A: Model Gateway emits ```genui fence
  const gwRequests = [];
  const mockGw = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    gwRequests.push({ url: req.url, body });
    const respond = (s, d) => {
      res.writeHead(s, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(d));
    };
    if (req.url === '/v1/models') return respond(200, { data: [{ id: 'deepseek/deepseek-chat' }] });
    if (req.url === '/v1/chat/completions') {
      const replyWithGenUi = [
        '已完成两组部署方案对比，推荐方案 A。',
        '',
        '```genui',
        JSON.stringify([
          {
            type: 'comparison',
            title: '反向代理选型对比',
            options: [
              { name: 'OpenLucky', recommended: true, tag: '当前已部署', summary: '可视化面板完善', pros: ['自动续签 SSL'], cons: [] },
              { name: '手写 Nginx', recommended: false, summary: '灵活但纯手工', pros: ['轻量'], cons: ['无图形告警'] },
            ],
          },
          {
            type: 'actions',
            title: '快捷跳转',
            items: [{ label: '打开反代与证书', kind: 'navigate', view: 'openlucky', tone: 'blue' }],
          },
        ]),
        '```',
      ].join('\n');
      return respond(200, {
        id: 'chatcmpl-genui-1',
        object: 'chat.completion',
        model: 'deepseek/deepseek-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: replyWithGenUi }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 180, completion_tokens: 90, total_tokens: 270 },
      });
    }
    respond(404, { error: 'not found' });
  });
  await new Promise((r) => mockGw.listen(0, '127.0.0.1', r));
  const gwUrl = `http://127.0.0.1:${mockGw.address().port}`;

  const dirGw = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-genui-gw-'));
  const appGw = createTestApp(dirGw, {
    DEMO_MODE: 'false',
    MODEL_GATEWAY_URL: gwUrl,
    MODEL_GATEWAY_API_KEY: 'sk-genui-test',
  });
  const { port: portGw } = await appGw.start();
  try {
    const cookie = await loginSession(portGw);
    const authHeaders = { Cookie: cookie };

    const sendRes = await sendHttp(portGw, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '帮我对比一下 OpenLucky 和手写 Nginx 哪个更适合家庭网络', disableAutoSpawn: true },
    });
    assert.equal(sendRes.status, 201);
    const msgId = sendRes.json.agentMessages[0].id;
    await sleep(140);

    // Verify gateway system prompt received GEN_UI_SYSTEM_PROMPT (may live in trailing dynamic system msg for KV cache)
    const chatReq = gwRequests.find((r) => r.url === '/v1/chat/completions');
    const allSysContent = (chatReq.body.messages || [])
      .filter((m) => m.role === 'system')
      .map((m) => String(m.content || ''))
      .join('\n\n');
    assert.ok(allSysContent.includes('[Generative UI 声明式视图规范]'));

    const poll = await sendHttp(portGw, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const done = poll.json.messages.find((m) => m.id === msgId);
    assert.equal(done.status, 'completed');
    assert.equal(done.content.includes('```genui'), false, 'raw genui fence must be stripped from content');
    assert.ok(done.content.includes('已完成两组部署方案对比'));
    assert.equal(done.uiBlocks.length, 2);
    assert.equal(done.meta.uiBlocks.length, 2);
    assert.equal(done.uiBlocks[0].type, 'comparison');
    assert.equal(done.uiBlocks[1].type, 'actions');
  } finally {
    await appGw.stop();
    await new Promise((r) => mockGw.close(r));
    fs.rmSync(dirGw, { recursive: true, force: true });
  }

  // Part B: Demo mode auto-generates uiBlocks for PVE status & comparison, zero blocks for "你好"
  const dirDemo = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-genui-demo-'));
  const appDemo = createTestApp(dirDemo, { DEMO_MODE: 'true' });
  const { port: portDemo } = await appDemo.start();
  try {
    const cookie = await loginSession(portDemo);
    const authHeaders = { Cookie: cookie };

    // 1) PVE query -> metrics + chart + table + actions
    const pveSend = await sendHttp(portDemo, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '帮我巡检当前 PVE 节点状态',
        pageContext: { view: 'pve', label: '虚拟机 PVE', enabled: true },
        disableAutoSpawn: true,
      },
    });
    assert.equal(pveSend.status, 201);
    const pveMsgId = pveSend.json.agentMessages[0].id;
    await sleep(100);

    const pvePoll = await sendHttp(portDemo, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const pveDone = pvePoll.json.messages.find((m) => m.id === pveMsgId);
    assert.equal(pveDone.status, 'completed');
    assert.ok(pveDone.uiBlocks.some((b) => b.type === 'metrics'));
    assert.ok(pveDone.uiBlocks.some((b) => b.type === 'chart'));
    assert.ok(pveDone.uiBlocks.some((b) => b.type === 'actions'));
    assert.ok(pveDone.panelCards.length >= 1, 'panelCards preserved for backwards compatibility');

    // 2) Chitchat "你好" -> zero uiBlocks
    const hiSend = await sendHttp(portDemo, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '你好', disableAutoSpawn: true },
    });
    assert.equal(hiSend.status, 201);
    const hiMsgId = hiSend.json.agentMessages[0].id;
    await sleep(100);
    const hiPoll = await sendHttp(portDemo, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const hiDone = hiPoll.json.messages.find((m) => m.id === hiMsgId);
    assert.equal(hiDone.status, 'completed');
    assert.deepEqual(hiDone.uiBlocks, []);
  } finally {
    await appDemo.stop();
    fs.rmSync(dirDemo, { recursive: true, force: true });
  }
});

// =============================================================================
// 4. Checklist / multi_select / upgrade_review: Backend Sanitization & Prompt Spec
// =============================================================================

test('sanitizeGenUiBlocks & GEN_UI_SYSTEM_PROMPT: checklist / multi_select / upgrade_review schema, defaults, flat items & XSS stripping', () => {
  // System prompt documents checklist and backup -> upgrade -> self-test -> rollback SOP
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('checklist'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('upgrade_review'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('备份'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('可用性自测'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('回滚'));

  const sanitized = sanitizeGenUiBlocks([
    {
      type: 'checklist',
      title: '<b>家庭重要服务周检</b><script>alert(1)</script> · 升级确认清单',
      subtitle: '勾选希望由 Agent 执行升级的服务，未勾选的保持当前版本',
      submitLabel: '交由 Agent 升级已选服务',
      promptPrefix: '请先备份再升级，升级后自测，失败自动回滚：',
      groups: [
        {
          id: 'safe',
          title: '无明显兼容性风险（可批量勾选）',
          tone: 'ok',
          layout: 'compact',
          items: [
            {
              id: 'immich',
              label: 'Immich',
              meta: 'v1.124.0 → v1.125.2',
              description: '<img src=x onerror=alert(1)>小版本性能与图片索引修复',
              badge: '兼容',
              tone: 'ok',
              checked: false,
            },
            {
              id: 'vaultwarden',
              label: 'Vaultwarden',
              meta: 'v1.32.0 → v1.32.5',
              description: '安全补丁升级',
              checked: true,
              value: 'Vaultwarden (v1.32.0 → v1.32.5 / docker)',
            },
          ],
        },
        {
          id: 'risky',
          title: '存在潜在兼容性风险（逐项单独确认）',
          tone: 'warn',
          items: [
            {
              id: 'traefik',
              label: 'Traefik',
              meta: 'v2.11 → v3.2',
              description: '跨大版本升级，路由规则 HostRegexp 语法有变更',
              risk: '存在破坏性变更：需检查静态/动态路由配置语法兼容',
              badge: '有风险',
              tone: 'warn',
              checked: false,
            },
          ],
        },
      ],
    },
    {
      type: 'multi_select',
      title: '扁平列表测试',
      items: [
        { id: 'a', label: '服务 A', meta: '1.0 → 1.1', tone: 'ok' },
        { id: 'b', label: '服务 B', meta: '2.0 → 2.1', tone: 'ok' },
      ],
    },
    {
      type: 'upgrade_review',
      title: '升级复核默认 SOP',
      items: [
        { id: 'c', label: 'Jellyfin', meta: '10.9 → 10.10', risk: '数据库迁移不可逆', tone: 'danger' },
      ],
    },
  ]);

  assert.equal(sanitized.length, 3);
  assert.deepEqual(sanitized.map((b) => b.type), ['checklist', 'checklist', 'checklist']);

  // Block 0: grouped safe + risky
  const b0 = sanitized[0];
  assert.equal(b0.title, '家庭重要服务周检 · 升级确认清单');
  assert.equal(b0.submitLabel, '交由 Agent 升级已选服务');
  assert.equal(b0.promptPrefix, '请先备份再升级，升级后自测，失败自动回滚：');
  assert.equal(b0.groups.length, 2);

  const safeGroup = b0.groups[0];
  assert.equal(safeGroup.layout, 'compact');
  assert.equal(safeGroup.allowSelectAll, true, 'safe compact group defaults allowSelectAll to true');
  assert.equal(safeGroup.items[0].description, '小版本性能与图片索引修复');
  assert.equal(safeGroup.items[1].checked, true);
  assert.equal(safeGroup.items[1].value, 'Vaultwarden (v1.32.0 → v1.32.5 / docker)');

  const riskyGroup = b0.groups[1];
  assert.equal(riskyGroup.layout, 'cards', 'warn group defaults layout to cards');
  assert.equal(riskyGroup.allowSelectAll, false, 'warn/risky group defaults allowSelectAll to false');
  assert.equal(riskyGroup.items[0].risk, '存在破坏性变更：需检查静态/动态路由配置语法兼容');

  // Block 1: multi_select flat items auto-wrapped into single compact group
  const b1 = sanitized[1];
  assert.equal(b1.groups.length, 1);
  assert.equal(b1.groups[0].layout, 'compact');
  assert.equal(b1.groups[0].allowSelectAll, true);
  assert.equal(b1.groups[0].items.length, 2);

  // Block 2: upgrade_review with risky item auto-fills backup -> upgrade -> self-test -> rollback SOP
  const b2 = sanitized[2];
  assert.equal(b2.groups.length, 1);
  assert.equal(b2.groups[0].layout, 'cards');
  assert.equal(b2.groups[0].allowSelectAll, false);
  assert.ok(b2.promptPrefix.includes('备份'));
  assert.ok(b2.promptPrefix.includes('可用性自测'));
  assert.ok(b2.promptPrefix.includes('回滚'));

  // extractGenUiFromText parses ```genui checklist cleanly
  const extracted = extractGenUiFromText(
    '已完成周检。\n\n```genui\n' + JSON.stringify({
      type: 'upgrade_review',
      title: '周检升级确认',
      groups: [
        { id: 'safe', title: '无明显兼容性风险', tone: 'ok', items: [{ id: 's1', label: 'AdGuardHome', meta: 'v0.107.52 → v0.107.55' }] },
      ],
    }) + '\n```'
  );
  assert.equal(extracted.cleanedContent, '已完成周检。');
  assert.equal(extracted.uiBlocks.length, 1);
  assert.equal(extracted.uiBlocks[0].type, 'checklist');
  assert.equal(extracted.uiBlocks[0].groups[0].items[0].label, 'AdGuardHome');
});

// =============================================================================
// 5. Frontend Renderer & Interaction Delegation for Checklist Block
// =============================================================================

function createMockElement(tagName, { classes = [], attrs = {}, textContent = '', checked = false, disabled = false } = {}) {
  const classSet = new Set(classes);
  const attrMap = new Map(Object.entries(attrs));
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    children: [],
    textContent,
    checked,
    disabled,
    dataset: {},
    classList: {
      add: (...cs) => cs.forEach((c) => classSet.add(c)),
      remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) classSet.add(c);
        else classSet.delete(c);
      },
    },
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    matches(selector) {
      if (selector === '[data-genui-checklist-select-group]') return attrMap.has('data-genui-checklist-select-group');
      if (selector === '[data-genui-checklist-submit]') return attrMap.has('data-genui-checklist-submit');
      if (selector === '[data-genui-checklist-group]') return attrMap.has('data-genui-checklist-group');
      if (selector === '[data-genui-checklist-group-count]') return attrMap.has('data-genui-checklist-group-count');
      if (selector === '[data-genui-checklist-summary]') return attrMap.has('data-genui-checklist-summary');
      if (selector === '[data-genui-checklist-item-wrap]') return attrMap.has('data-genui-checklist-item-wrap');
      if (selector === 'input[data-genui-checklist-item]') return el.tagName === 'INPUT' && attrMap.has('data-genui-checklist-item');
      if (selector === '.gui-block[data-genui-type="checklist"]') {
        return classSet.has('gui-block') && attrMap.get('data-genui-type') === 'checklist';
      }
      if (selector === '.gui-action-label') return classSet.has('gui-action-label');
      if (selector === '[data-genui-action]') return attrMap.has('data-genui-action');
      if (selector === '[data-genui-table-filter]') return attrMap.has('data-genui-table-filter');
      return false;
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    async dispatch(type, target) {
      const fns = Array.from(listeners.get(type) || []);
      for (const fn of fns) {
        await fn({ target });
      }
    },
  };
  return el;
}

test('renderGenUiBlocksHtml & bindGenUiInteractions: checklist renders compact + standalone risk cards and dispatches grouped prompt', async () => {
  const sampleBlock = {
    type: 'checklist',
    title: '家庭重要服务周检 · 升级确认清单',
    subtitle: '勾选希望由 Agent 执行升级的服务，未勾选的保持当前版本',
    submitLabel: '交由 Agent 升级已选服务',
    promptPrefix: '请由运维/开发 Agent 协助升级我勾选的以下服务（升级前先备份、升级后可用性自测、失败自动回滚）：',
    groups: [
      {
        id: 'safe',
        title: '无明显兼容性风险（可批量勾选）',
        tone: 'ok',
        layout: 'compact',
        allowSelectAll: true,
        items: [
          {
            id: 'immich',
            label: 'Immich',
            meta: 'v1.124.0 → v1.125.2',
            description: '小版本性能与图片索引修复，无配置变更',
            badge: '兼容',
            tone: 'ok',
            checked: false,
          },
          {
            id: 'adguard',
            label: 'AdGuardHome',
            meta: 'v0.107.52 → v0.107.55',
            description: '安全与 DNS 缓存修复',
            badge: '兼容',
            tone: 'ok',
            checked: false,
          },
        ],
      },
      {
        id: 'risky',
        title: '存在潜在兼容性风险（逐项单独确认）',
        tone: 'warn',
        layout: 'cards',
        allowSelectAll: false,
        items: [
          {
            id: 'traefik',
            label: 'Traefik',
            meta: 'v2.11 → v3.2',
            description: '跨大版本升级，路由规则 HostRegexp 语法有变更',
            risk: '存在破坏性变更：需检查静态/动态路由配置语法兼容',
            badge: '有风险',
            tone: 'warn',
            checked: false,
          },
        ],
      },
    ],
  };

  // 1) Verify rendered HTML structure & CSP safety
  const html = renderGenUiBlocksHtml([sampleBlock]);
  assert.ok(html.includes('data-genui-type="checklist"'));
  assert.ok(html.includes('class="gui-checklist-list"'), 'safe group renders unified compact list');
  assert.ok(html.includes('class="gui-checklist-cards"'), 'risky group renders standalone cards');
  assert.ok(html.includes('class="gui-checklist-card tone-warn is-risky"'), 'risky service renders standalone risk card');
  assert.ok(html.includes('class="gui-checklist-risk-callout tone-warn"'), 'risky card includes dedicated risk callout box');
  assert.ok(html.includes('data-genui-checklist-select-group="safe"'), 'safe group includes select-all button');
  assert.equal(html.includes('data-genui-checklist-select-group="risky"'), false, 'risky group hides select-all button');
  assert.ok(html.includes('已选 0 / 3 项'));
  assert.ok(html.includes('交由 Agent 升级已选服务 (0)'));
  assert.equal(/\bon(?:click|change|input)=/i.test(html), false, 'strictly CSP-safe: 0 inline event handlers');

  // Also check alias multi_select with flat items
  const flatHtml = renderGenUiBlocksHtml([
    {
      type: 'multi_select',
      title: '快速多选',
      items: [{ id: 'x', label: 'Portainer', meta: '2.21 → 2.22', tone: 'ok' }],
    },
  ]);
  assert.ok(flatHtml.includes('data-genui-type="checklist"'));
  assert.ok(flatHtml.includes('Portainer'));

  // 2) Verify delegated interactions: select-all safe group -> check risky item -> submit prompt
  const root = createMockElement('div');
  const blockEl = createMockElement('section', {
    classes: ['gui-block', 'gui-block-checklist'],
    attrs: {
      'data-genui-type': 'checklist',
      'data-genui-checklist-submit-label': sampleBlock.submitLabel,
      'data-genui-checklist-prompt-prefix': sampleBlock.promptPrefix,
    },
  });
  root.appendChild(blockEl);

  const safeGroupEl = createMockElement('div', {
    attrs: {
      'data-genui-checklist-group': 'safe',
      'data-genui-checklist-group-title': '无明显兼容性风险（可批量勾选）',
      'data-genui-checklist-group-risky': '0',
    },
  });
  const safeCountEl = createMockElement('span', { attrs: { 'data-genui-checklist-group-count': '1' }, textContent: '0/2' });
  const safeSelectBtn = createMockElement('button', {
    attrs: { 'data-genui-checklist-select-group': 'safe', 'aria-pressed': 'false' },
    textContent: '全选本组',
  });
  const safeWrap1 = createMockElement('label', { attrs: { 'data-genui-checklist-item-wrap': '1' } });
  const safeInp1 = createMockElement('input', {
    attrs: {
      'data-genui-checklist-item': '1',
      'data-item-id': 'immich',
      'data-item-label': 'Immich',
      'data-item-meta': 'v1.124.0 → v1.125.2',
      'data-item-value': 'Immich (v1.124.0 → v1.125.2)',
      'data-item-risk': '',
      'data-item-risky': '0',
    },
  });
  safeWrap1.appendChild(safeInp1);
  const safeWrap2 = createMockElement('label', { attrs: { 'data-genui-checklist-item-wrap': '1' } });
  const safeInp2 = createMockElement('input', {
    attrs: {
      'data-genui-checklist-item': '1',
      'data-item-id': 'adguard',
      'data-item-label': 'AdGuardHome',
      'data-item-meta': 'v0.107.52 → v0.107.55',
      'data-item-value': 'AdGuardHome (v0.107.52 → v0.107.55)',
      'data-item-risk': '',
      'data-item-risky': '0',
    },
  });
  safeWrap2.appendChild(safeInp2);
  safeGroupEl.appendChild(safeCountEl);
  safeGroupEl.appendChild(safeSelectBtn);
  safeGroupEl.appendChild(safeWrap1);
  safeGroupEl.appendChild(safeWrap2);
  blockEl.appendChild(safeGroupEl);

  const riskyGroupEl = createMockElement('div', {
    attrs: {
      'data-genui-checklist-group': 'risky',
      'data-genui-checklist-group-title': '存在潜在兼容性风险（逐项单独确认）',
      'data-genui-checklist-group-risky': '1',
    },
  });
  const riskyCountEl = createMockElement('span', { attrs: { 'data-genui-checklist-group-count': '1' }, textContent: '0/1' });
  const riskyWrap = createMockElement('label', { attrs: { 'data-genui-checklist-item-wrap': '1' } });
  const riskyInp = createMockElement('input', {
    attrs: {
      'data-genui-checklist-item': '1',
      'data-item-id': 'traefik',
      'data-item-label': 'Traefik',
      'data-item-meta': 'v2.11 → v3.2',
      'data-item-value': 'Traefik (v2.11 → v3.2)',
      'data-item-risk': '存在破坏性变更：需检查静态/动态路由配置语法兼容',
      'data-item-risky': '1',
    },
  });
  riskyWrap.appendChild(riskyInp);
  riskyGroupEl.appendChild(riskyCountEl);
  riskyGroupEl.appendChild(riskyWrap);
  blockEl.appendChild(riskyGroupEl);

  const summaryEl = createMockElement('div', {
    attrs: { 'data-genui-checklist-summary': '1' },
    textContent: '已选 0 / 3 项',
  });
  const submitBtn = createMockElement('button', {
    attrs: {
      'data-genui-checklist-submit': '1',
      'data-genui-label': sampleBlock.submitLabel,
    },
    disabled: true,
  });
  const submitLabelSpan = createMockElement('span', {
    classes: ['gui-action-label'],
    textContent: `${sampleBlock.submitLabel} (0)`,
  });
  submitBtn.appendChild(submitLabelSpan);
  blockEl.appendChild(summaryEl);
  blockEl.appendChild(submitBtn);

  const sentPrompts = [];
  const cleanup = bindGenUiInteractions(root, {
    onSendPrompt(prompt, meta) {
      sentPrompts.push({ prompt, meta });
    },
  });

  try {
    // Clicking submit while disabled (0 selected) does nothing
    await root.dispatch('click', submitBtn);
    assert.equal(sentPrompts.length, 0);

    // Click "全选本组" on safe group
    await root.dispatch('click', safeSelectBtn);
    assert.equal(safeInp1.checked, true);
    assert.equal(safeInp2.checked, true);
    assert.equal(safeWrap1.classList.contains('is-checked'), true);
    assert.equal(safeCountEl.textContent, '2/2');
    assert.equal(safeSelectBtn.textContent, '取消全选');
    assert.equal(safeSelectBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(summaryEl.textContent, '已选 2 / 3 项');
    assert.equal(submitBtn.disabled, false);
    assert.equal(submitLabelSpan.textContent, '交由 Agent 升级已选服务 (2)');

    // Check the risky Traefik card
    riskyInp.checked = true;
    await root.dispatch('change', riskyInp);
    assert.equal(riskyWrap.classList.contains('is-checked'), true);
    assert.equal(riskyCountEl.textContent, '1/1');
    assert.equal(summaryEl.textContent, '已选 3 / 3 项（常规 2 项 · 含风险 1 项）');
    assert.equal(summaryEl.classList.contains('has-risky'), true);
    assert.equal(submitLabelSpan.textContent, '交由 Agent 升级已选服务 (3)');

    // Click submit -> invokes onSendPrompt with structured Chinese prompt & marks submitted
    await root.dispatch('click', submitBtn);
    assert.equal(sentPrompts.length, 1);
    const { prompt, meta } = sentPrompts[0];
    assert.equal(meta.label, sampleBlock.submitLabel);
    assert.equal(meta.el, submitBtn);
    assert.ok(prompt.startsWith(sampleBlock.promptPrefix));
    assert.ok(prompt.includes('无明显兼容性风险（可批量勾选）：'));
    assert.ok(prompt.includes('- Immich (v1.124.0 → v1.125.2)'));
    assert.ok(prompt.includes('- AdGuardHome (v0.107.52 → v0.107.55)'));
    assert.ok(prompt.includes('存在潜在兼容性风险（逐项单独确认）：'));
    assert.ok(prompt.includes('- Traefik (v2.11 → v3.2)【用户已确认风险并授权升级；已知风险：存在破坏性变更：需检查静态/动态路由配置语法兼容】'));
    assert.equal(submitBtn.classList.contains('is-submitted'), true);
    assert.equal(submitLabelSpan.textContent, '已提交给 Agent 执行 (3 项)');

    // Re-use: toggle safe group off -> clears submitted visual state and updates counts cleanly
    await root.dispatch('click', safeSelectBtn);
    assert.equal(safeInp1.checked, false);
    assert.equal(safeInp2.checked, false);
    assert.equal(safeSelectBtn.textContent, '全选本组');
    assert.equal(submitBtn.classList.contains('is-submitted'), false);
    assert.equal(summaryEl.textContent, '已选 1 / 3 项（含风险 1 项）');
    assert.equal(submitLabelSpan.textContent, '交由 Agent 升级已选服务 (1)');
  } finally {
    cleanup();
  }
});

// =============================================================================
// 6. Interactive GenUI: choices, actions (kind: "fill"), comparison prompt & Prompt Mode Routing
// =============================================================================

test('sanitizeGenUiBlocks & extractGenUiFromText: choices (multi-question, flat shorthand, aliases, caps & XSS)', () => {
  // Multi-question choices + XSS stripping + caps (6 questions, 8 options)
  const manyOptions = Array.from({ length: 10 }, (_, idx) => ({
    label: `选项 ${idx + 1}`,
    value: `opt_${idx + 1}`,
  }));
  const multiQuestions = [
    {
      id: 'q_style',
      question: '<b>偏好的电视卡片样式</b><script>alert(1)</script>',
      multi: false,
      options: [
        {
          label: '<img src=x onerror=alert(1)>紧凑深色玻璃',
          value: 'compact_dark',
          description: '<i>适合大屏客厅夜间观看</i>',
          recommended: true,
          prompt: '请采用紧凑深色玻璃风格改造电视页',
          tone: 'blue',
        },
        {
          label: '大海报卡片',
          value: 'poster_grid',
          description: '突出封面视觉',
          recommended: false,
        },
      ],
    },
    {
      id: 'q_extra',
      question: '附加优化项',
      multi: true,
      options: manyOptions,
    },
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `q_overflow_${i + 1}`,
      question: `溢出问题 ${i + 1}`,
      options: [{ label: '是', value: 'yes' }],
    })),
  ];

  const [multiBlock] = sanitizeGenUiBlocks([
    {
      type: 'choices',
      title: '<h2>电视页面样式确认</h2><script>evil()</script>',
      subtitle: '选择后我将直接开始修改',
      allowNote: false,
      questions: multiQuestions,
    },
  ]);

  assert.equal(multiBlock.type, 'choices');
  assert.equal(multiBlock.title, '电视页面样式确认');
  assert.equal(multiBlock.subtitle, '选择后我将直接开始修改');
  assert.equal(multiBlock.submitLabel, '确认提交');
  assert.equal(multiBlock.allowNote, false);
  assert.equal(multiBlock.notePlaceholder, '补充说明（可选）');
  assert.equal(multiBlock.questions.length, 6, 'questions capped at 6');
  assert.equal(multiBlock.questions[0].id, 'q_style');
  assert.equal(multiBlock.questions[0].question, '偏好的电视卡片样式');
  assert.equal(multiBlock.questions[0].multi, false);
  assert.equal(multiBlock.questions[0].options[0].label, '紧凑深色玻璃');
  assert.equal(multiBlock.questions[0].options[0].description, '适合大屏客厅夜间观看');
  assert.equal(multiBlock.questions[0].options[0].recommended, true);
  assert.equal(multiBlock.questions[0].options[0].prompt, '请采用紧凑深色玻璃风格改造电视页');
  assert.equal(multiBlock.questions[0].options[0].tone, 'blue');
  assert.equal(multiBlock.questions[0].options[1].recommended, false);
  assert.equal(multiBlock.questions[1].multi, true);
  assert.equal(multiBlock.questions[1].options.length, 8, 'options per question capped at 8');

  // Flat single-question shorthand & all aliases: choice / poll / questions / decision
  const aliasBlocks = sanitizeGenUiBlocks([
    {
      type: 'choice',
      title: '是否立即重启服务？',
      options: [
        { label: '立即重启', value: 'restart_now', recommended: true },
        { label: '稍后再说', value: 'later' },
      ],
    },
    {
      type: 'poll',
      title: '选择部署窗口',
      options: [{ label: '现在', value: 'now' }, { label: '凌晨 3 点', value: '03:00' }],
    },
    {
      type: 'questions',
      title: '快速确认',
      questions: [{ id: 'a', question: '保留原配置？', options: [{ label: '保留', value: 'keep' }] }],
    },
    {
      type: 'decision',
      title: '方案拍板',
      options: [{ label: '按推荐执行', value: 'rec', recommended: true }],
    },
  ]);

  assert.equal(aliasBlocks.length, 4);
  assert.deepEqual(
    aliasBlocks.map((b) => b.type),
    ['choices', 'choices', 'choices', 'choices']
  );
  assert.equal(aliasBlocks[0].allowNote, true, 'allowNote defaults to true');
  assert.equal(aliasBlocks[0].questions.length, 1, 'flat options normalized into 1-element questions array');
  assert.equal(aliasBlocks[0].questions[0].id, 'q1');
  assert.equal(aliasBlocks[0].questions[0].question, '是否立即重启服务？');
  assert.equal(aliasBlocks[0].questions[0].options.length, 2);
  assert.equal(aliasBlocks[0].questions[0].options[0].recommended, true);

  // extractGenUiFromText extracts ```genui choices fence cleanly
  const extracted = extractGenUiFromText(
    '请确认以下两个细节后我立刻动手：\n\n```genui\n' +
      JSON.stringify({
        type: 'choices',
        title: '样式确认',
        options: [
          { label: '方案 A（推荐）', value: 'A', recommended: true },
          { label: '方案 B', value: 'B' },
        ],
      }) +
      '\n```'
  );
  assert.equal(extracted.cleanedContent, '请确认以下两个细节后我立刻动手：');
  assert.equal(extracted.uiBlocks.length, 1);
  assert.equal(extracted.uiBlocks[0].type, 'choices');
  assert.equal(extracted.uiBlocks[0].questions.length, 1);
});

test('sanitizeGenUiBlocks: actions kind:"fill" (with/without prefill & aliases) and comparison option prompt', () => {
  const blocks = sanitizeGenUiBlocks([
    {
      type: 'actions',
      title: '确认与补充',
      items: [
        { label: '✓ 我已完成，继续执行', kind: 'prompt', prompt: '我已完成授权，请继续执行', tone: 'ok' },
        { label: '补充说明', kind: 'fill' },
        { label: '预填修改意见', kind: 'fill', prompt: '<b>我希望调整：</b>', tone: 'blue' },
        { label: '别名 type fill', type: 'fill', value: '补充细节：<script>x()</script>字体放大' },
        { label: '别名 prefill', kind: 'prefill', prompt: '' },
      ],
    },
    {
      type: 'comparison',
      title: '电视样式重构方案',
      options: [
        {
          name: '方案 A：原生大屏网格',
          recommended: true,
          tag: '推荐',
          summary: '高对比、遥控器焦点清晰',
          pros: ['低延迟'],
          cons: ['信息密度略低'],
          prompt: '<script>bad()</script>采用方案 A（原生大屏网格）并直接开始修改',
        },
        {
          name: '方案 B：紧凑列表',
          recommended: false,
          summary: '一屏展示更多频道',
        },
      ],
    },
  ]);

  assert.equal(blocks.length, 2);

  // Actions block
  const act = blocks[0];
  assert.equal(act.type, 'actions');
  assert.equal(act.items.length, 5);
  assert.equal(act.items[0].kind, 'prompt');
  assert.equal(act.items[0].tone, 'ok');
  assert.equal(act.items[1].kind, 'fill');
  assert.equal(act.items[1].prompt, '');
  assert.equal(act.items[2].kind, 'fill');
  assert.equal(act.items[2].prompt, '我希望调整：');
  assert.equal(act.items[2].tone, 'blue');
  assert.equal(act.items[3].kind, 'fill');
  assert.equal(act.items[3].prompt, '补充细节：字体放大');
  assert.equal(act.items[4].kind, 'fill');
  assert.equal(act.items[4].prompt, '');

  // Comparison block prompt preservation & sanitization
  const cmp = blocks[1];
  assert.equal(cmp.type, 'comparison');
  assert.equal(cmp.options[0].prompt, '采用方案 A（原生大屏网格）并直接开始修改');
  assert.equal('prompt' in cmp.options[1], false);
});

test('GEN_UI_INTERACTIVE_PROMPT, resolveGenUiPromptMode, shouldInjectInteractiveGenUiPrompt & assembleRoomContext', () => {
  // Prompt content assertions
  assert.ok(GEN_UI_INTERACTIVE_PROMPT.includes('actions'));
  assert.ok(GEN_UI_INTERACTIVE_PROMPT.includes('choices'));
  assert.ok(GEN_UI_INTERACTIVE_PROMPT.includes('comparison'));
  assert.ok(GEN_UI_INTERACTIVE_PROMPT.includes('checklist'));
  assert.ok(GEN_UI_INTERACTIVE_PROMPT.includes('fill'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('choices'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('fill'));

  // Casual greetings & empty -> 'none'
  for (const casual of ['', '   ', '你好', '谢谢', '早上好']) {
    assert.equal(shouldInjectInteractiveGenUiPrompt(casual), false, `expected false for casual "${casual}"`);
    assert.equal(resolveGenUiPromptMode(casual), 'none', `expected none for casual "${casual}"`);
  }

  // Substantive conversational / follow-up turns -> 'interactive'
  for (const interactiveQuery of ['可以，按照你推荐的走', '帮我改电视样式', '继续', '我已完成登录，下一步怎么做']) {
    assert.equal(shouldInjectGenUiPrompt(interactiveQuery), false, `expected full=false for "${interactiveQuery}"`);
    assert.equal(
      shouldInjectInteractiveGenUiPrompt(interactiveQuery),
      true,
      `expected interactive=true for "${interactiveQuery}"`
    );
    assert.equal(resolveGenUiPromptMode(interactiveQuery), 'interactive', `expected interactive for "${interactiveQuery}"`);
  }

  // Metrics / PVE / chart / comparison / panelCards -> 'full'
  assert.equal(resolveGenUiPromptMode('帮我分析下 PVE 宿主机内存占用趋势'), 'full');
  assert.equal(resolveGenUiPromptMode('对比方案 A 和方案 B 哪个更好'), 'full');
  assert.equal(resolveGenUiPromptMode('帮我改电视样式', { panelCards: [{ view: 'pve', title: 'PVE' }] }), 'full');
  assert.equal(resolveGenUiPromptMode('', { panelCards: [{ view: 'pve', title: 'PVE' }] }), 'full');

  // assembleRoomContext injects the right prompt per mode
  const interactiveCtx = assembleRoomContext({
    room: { id: ASSISTANT_ROOM_ID, name: '主助理', defaultRoleId: 'chief', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    currentQuery: '帮我改电视样式',
  });
  assert.ok(interactiveCtx.promptContext.includes('[互动确认 UI 规范]'));
  assert.equal(interactiveCtx.promptContext.includes('[Generative UI 声明式视图规范]'), false);

  const fullCtx = assembleRoomContext({
    room: { id: ASSISTANT_ROOM_ID, name: '主助理', defaultRoleId: 'chief', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    currentQuery: '帮我分析下 PVE 宿主机内存占用趋势',
  });
  assert.ok(fullCtx.promptContext.includes('[Generative UI 声明式视图规范]'));
  assert.equal(fullCtx.promptContext.includes('[互动确认 UI 规范]'), false);

  const casualCtx = assembleRoomContext({
    room: { id: ASSISTANT_ROOM_ID, name: '主助理', defaultRoleId: 'chief', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    currentQuery: '你好',
  });
  assert.equal(casualCtx.promptContext.includes('[Generative UI 声明式视图规范]'), false);
  assert.equal(casualCtx.promptContext.includes('[互动确认 UI 规范]'), false);
});

test('E2E POST /messages: conversational turn injects GEN_UI_INTERACTIVE_PROMPT and extracts choices + fill actions', async () => {
  const gwRequests = [];
  const mockGw = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    gwRequests.push({ url: req.url, body });
    const respond = (s, d) => {
      res.writeHead(s, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(d));
    };
    if (req.url === '/v1/models') return respond(200, { data: [{ id: 'deepseek/deepseek-chat' }] });
    if (req.url === '/v1/chat/completions') {
      const replyWithChoices = [
        '收到，开始前请确认电视页面的样式方向：',
        '',
        '```genui',
        JSON.stringify([
          {
            type: 'choices',
            title: '电视样式方向',
            questions: [
              {
                id: 'q1',
                question: '希望采用哪种卡片布局？',
                multi: false,
                options: [
                  { label: '大海报墙（推荐）', value: 'poster', recommended: true },
                  { label: '紧凑列表', value: 'list' },
                ],
              },
            ],
          },
          {
            type: 'actions',
            title: '快捷回复',
            items: [
              { label: '按你推荐的来', kind: 'prompt', prompt: '按你推荐的大海报墙来', tone: 'ok' },
              { label: '补充说明', kind: 'fill', prompt: '' },
            ],
          },
        ]),
        '```',
      ].join('\n');
      return respond(200, {
        id: 'chatcmpl-genui-interactive-1',
        object: 'chat.completion',
        model: 'deepseek/deepseek-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: replyWithChoices }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 140, completion_tokens: 80, total_tokens: 220 },
      });
    }
    respond(404, { error: 'not found' });
  });
  await new Promise((r) => mockGw.listen(0, '127.0.0.1', r));
  const gwUrl = `http://127.0.0.1:${mockGw.address().port}`;

  const dirGw = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-genui-int-'));
  const appGw = createTestApp(dirGw, {
    DEMO_MODE: 'false',
    MODEL_GATEWAY_URL: gwUrl,
    MODEL_GATEWAY_API_KEY: 'sk-genui-test',
  });
  const { port } = await appGw.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    const sendRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '帮我改电视样式', disableAutoSpawn: true },
    });
    assert.equal(sendRes.status, 201);
    const msgId = sendRes.json.agentMessages[0].id;
    await sleep(140);

    const chatReq = gwRequests.find((r) => r.url === '/v1/chat/completions');
    const allSysContent = (chatReq.body.messages || [])
      .filter((m) => m.role === 'system')
      .map((m) => String(m.content || ''))
      .join('\n\n');
    assert.ok(allSysContent.includes('[互动确认 UI 规范]'));
    assert.equal(allSysContent.includes('[Generative UI 声明式视图规范]'), false);

    const poll = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const done = poll.json.messages.find((m) => m.id === msgId);
    assert.equal(done.status, 'completed');
    assert.equal(done.uiBlocks.length, 2);
    assert.equal(done.uiBlocks[0].type, 'choices');
    assert.equal(done.uiBlocks[0].questions[0].options[0].recommended, true);
    assert.equal(done.uiBlocks[1].type, 'actions');
    assert.equal(done.uiBlocks[1].items[1].kind, 'fill');
    assert.equal(done.uiBlocks[1].items[1].prompt, '');
  } finally {
    await appGw.stop();
    await new Promise((r) => mockGw.close(r));
    fs.rmSync(dirGw, { recursive: true, force: true });
  }
});
