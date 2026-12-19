import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import {
  DEFAULT_ROOM_ID,
  acpPool,
  assembleRoomContext,
  configureLocalAcp,
  ensureAgentChatSchema,
} from '../server/routes/agent-chat.mjs';
import { fromShanghaiParts } from '../server/agent-schedules.mjs';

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
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printTurnAuditTable(title, rows) {
  console.log(`\n==================== ${title} ====================`);
  for (const r of rows) {
    console.log(
      `  [Turn ${String(r.turn).padStart(2, '0')}] role=${r.role.padEnd(10)} | mode=${r.mode.padEnd(12)} | reason=${r.reason.padEnd(20)} | divider=${r.divider ? 'YES' : 'NO '} | highAff=${String(r.highAff).padStart(2)} | sideCompressed=${String(r.sideCompressed).padStart(2)} | "${r.excerpt}"`
    );
  }
}

// =============================================================================
// 压测剧本 1：4 话题 10 轮交错穿插全链路压测
// (PVE 代码排障 ↔ Headscale DNS 调研 ↔ 办公周报穿插 ↔ WAF 安全风控 ↔ 无 @ 回切)
// =============================================================================

test('压测剧本 1：4 话题 10 轮真实交错穿插（防误斩分割线 + 180s 防串台 + 跨多轮无 @ 话题回切 + 旁支摘要隔离）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-interleave-s1-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    const createRoom = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: {
        name: '四话题十轮交错压测室',
        defaultRoleId: 'developer',
        contextBudgetTokens: 12000,
        continuousWindowSec: 180,
        idleSplitMinutes: 30,
      },
    });
    assert.equal(createRoom.status, 201);
    const roomId = createRoom.json.room.id;

    const baseMs = Date.parse('2026-12-04T14:00:00.000Z');
    const auditRows = [];

    const sendTurn = async (turnNo, offsetSec, content) => {
      const res = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/rooms/${roomId}/messages`,
        headers: authHeaders,
        body: { content, nowMs: baseMs + offsetSec * 1000 },
      });
      assert.equal(res.status, 201, `Turn ${turnNo} HTTP status should be 201`);
      // Wait for demo reply completion (~45ms) so next turn sees realistic completed Q&A pair
      await sleep(75);
      const agent = res.json.agentMessages[0];
      const audit = agent.meta?.contextAudit || {};
      auditRows.push({
        turn: turnNo,
        role: res.json.routing.primaryRoleId,
        mode: res.json.routing.routeMode,
        reason: res.json.routing.reason || res.json.routing.routeMode,
        divider: Boolean(res.json.dividerMessage),
        highAff: audit.highAffinityMessages ?? 0,
        sideCompressed: audit.compressedSideTurns ?? 0,
        excerpt: content.slice(0, 32),
      });
      return res.json;
    };

    // 第 1 轮：Topic A (PVE 研发代码排障)
    const r1 = await sendTurn(
      1,
      0,
      '@开发员 排查 PVE 虚拟机状态轮询在节点离线时的超时重连与指数退避逻辑'
    );
    assert.equal(r1.dividerMessage, null);
    assert.equal(r1.routing.primaryRoleId, 'developer');
    assert.equal(r1.routing.routeMode, 'mention');

    // 第 2 轮（10s 后穿插 Topic B Headscale DNS 调研）-> 断言绝不误插 auto_divider！
    const r2 = await sendTurn(
      2,
      10,
      '@调研员 调研 Headscale MagicDNS 与 Split DNS 在多子网路由下的解析优先级'
    );
    assert.equal(r2.dividerMessage, null, '10s 内穿插新话题绝不能误插全局硬分割线');
    assert.equal(r2.routing.primaryRoleId, 'researcher');
    assert.equal(r2.routing.routeMode, 'mention');

    // 第 3 轮（无 @ 指代追问 Topic B）-> 断言 180s 静默直通命中 researcher！
    const r3 = await sendTurn(3, 35, '那如果两个节点同时宣告同一个后缀怎么裁决？');
    assert.equal(r3.dividerMessage, null);
    assert.equal(r3.routing.primaryRoleId, 'researcher');
    assert.equal(r3.routing.routeMode, 'continuous');
    assert.equal(r3.routing.reason, 'continuous_window');

    // 第 4 轮（无 @ 突然穿插全新 Topic C 办公周报）-> 断言防串台跳出 researcher，准确路由到 office！
    const r4 = await sendTurn(4, 65, '帮我把今天的周会纪要和待办事项整理成周报提纲');
    assert.equal(r4.dividerMessage, null);
    assert.equal(r4.routing.primaryRoleId, 'office');
    assert.equal(r4.routing.reason, 'steward_topic_switch');

    // 第 5 轮（无 @ 跨 3 轮回切早期 Topic A PVE 话题）-> 断言智能回切 developer + 完整保留第 1 轮 PVE + 压缩第 2/3/4 轮旁支！
    const r5 = await sendTurn(
      5,
      95,
      'PVE 那个状态轮询重连如果连续失败 5 次，前端代码接口该怎么降级提示？'
    );
    assert.equal(r5.dividerMessage, null);
    assert.equal(r5.routing.primaryRoleId, 'developer');
    assert.equal(r5.routing.routeMode, 'topic_return');
    assert.equal(r5.routing.reason, 'topic_return');
    assert.equal(
      r5.agentMessages[0].meta.contextAudit.compressedSideTurns,
      3,
      '第 2/3 轮 DNS 与第 4 轮周报共 3 个旁支回合应被压缩'
    );

    // 直接调用 assembleRoomContext 核验第 5 轮发给 developer 的真实 Prompt 文本结构
    const roomAfterR5 = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
    });
    const msgsUpToR5User = roomAfterR5.json.messages.slice(0, -1); // 截至第 5 轮用户提问时刻
    const ctxR5 = assembleRoomContext({
      room: roomAfterR5.json.room,
      messages: msgsUpToR5User,
      roles: BUILTIN_DSH_ROLES,
      targetRoleId: 'developer',
      currentQuery: 'PVE 那个状态轮询重连如果连续失败 5 次，前端代码接口该怎么降级提示？',
      nowMs: baseMs + 95 * 1000,
    });
    // 1) 第 1 轮 PVE 原文完整保留
    assert.ok(
      ctxR5.promptContext.includes('排查 PVE 虚拟机状态轮询在节点离线时的超时重连与指数退避逻辑'),
      '第 1 轮 PVE 研发代码上下文必须完整保留'
    );
    // 2) 第 2/3/4 轮被压缩为单行 [旁支话题摘要 · @调研员] 与 [旁支话题摘要 · @办公助理]
    assert.ok(ctxR5.promptContext.includes('[旁支话题摘要 · @调研员]'));
    assert.ok(ctxR5.promptContext.includes('[旁支话题摘要 · @办公助理]'));
    // 3) 旁支回合的长正文/工具轨迹不会以完整 [调研员] / [办公助理] 块污染推理上下文
    assert.equal(ctxR5.promptContext.includes('[调研员]'), false);
    assert.equal(ctxR5.promptContext.includes('[办公助理]'), false);

    // 第 6 轮（无 @ 延续追问刚回切的 Topic A）-> 180s 静默直通 developer
    const r6 = await sendTurn(6, 120, '改成在接口返回 503 时附带缓存快照时间戳怎么改？');
    assert.equal(r6.dividerMessage, null);
    assert.equal(r6.routing.primaryRoleId, 'developer');
    assert.equal(r6.routing.reason, 'continuous_window');

    // 第 7 轮（无 @ 穿插第 4 个全新话题 Topic D 安全 WAF）-> 防串台切换唤醒 guardian
    const r7 = await sendTurn(
      7,
      150,
      '检查一下 WAF 防火墙最近的异常攻击拦截规则与密钥权限'
    );
    assert.equal(r7.dividerMessage, null);
    assert.equal(r7.routing.primaryRoleId, 'guardian');
    assert.equal(r7.routing.reason, 'steward_topic_switch');

    // 第 8 轮（无 @ 跨多轮回切 Topic B Headscale DNS）-> topic_return 命中 researcher
    const r8 = await sendTurn(
      8,
      185,
      'Headscale 那个 Split DNS 在多子网路由下怎么验证解析延迟？'
    );
    assert.equal(r8.dividerMessage, null);
    assert.equal(r8.routing.primaryRoleId, 'researcher');
    assert.equal(r8.routing.reason, 'topic_return');
    assert.equal(
      r8.agentMessages[0].meta.contextAudit.compressedSideTurns,
      5,
      '对于 researcher，3 轮 PVE + 1 轮周报 + 1 轮 WAF 共 5 个旁支回合应被压缩'
    );

    // 第 9 轮（无 @ 回切 Topic C 办公周报）-> topic_return 命中 office
    const r9 = await sendTurn(9, 215, '周会纪要和周报提纲里再加一栏下周排期表格');
    assert.equal(r9.dividerMessage, null);
    assert.equal(r9.routing.primaryRoleId, 'office');
    assert.equal(r9.routing.reason, 'topic_return');

    // 第 10 轮（无 @ 最终回切 Topic A PVE 退避与单测）-> topic_return 命中 developer，保留第 1/5/6 轮全部 PVE 上下文
    const r10 = await sendTurn(
      10,
      245,
      'PVE 虚拟机离线超时重连的指数退避上限设成 60 秒再补个单元测试'
    );
    assert.equal(r10.dividerMessage, null);
    assert.equal(r10.routing.primaryRoleId, 'developer');
    assert.equal(r10.routing.reason, 'topic_return');
    assert.equal(
      r10.agentMessages[0].meta.contextAudit.compressedSideTurns,
      6,
      '对于 developer，3 轮 DNS + 2 轮周报 + 1 轮 WAF 共 6 个旁支回合全部压缩'
    );

    const finalRoomRes = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
    });
    const dividers = finalRoomRes.json.messages.filter((m) => m.senderType === 'divider');
    assert.equal(dividers.length, 0, '10 轮高频跨话题穿插全程不应产生任何破坏性硬分割线');

    printTurnAuditTable('压测剧本 1：4 话题 10 轮交错穿插审计表', auditRows);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 压测剧本 2：同一角色运行中（In-Flight）连续三类穿插发问实测 (guide / parallel / interrupt_merge)
// =============================================================================

test('压测剧本 2：同一角色运行中（In-Flight）auto 模式三路语义精准判别（guide + parallel #2 + interrupt_merge 靶向纠偏）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-interleave-s2-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    ensureAgentChatSchema(app.db);
    // 放宽本测试房间 Demo 模拟执行时长至 650ms，以便稳定在真实 HTTP 往返中观测多任务并发运行态
    app.db.db
      .prepare(
        "INSERT INTO agent_chat_config (key, value, updated_at) VALUES ('demo_exec_delay_ms', '650', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .run(new Date().toISOString());

    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };
    const t0 = Date.parse('2026-12-04T15:00:00.000Z');

    // 启动任务 A1：developer #1 处于 running 状态（编写 OpenLucky 备份清理脚本）
    const a1Res = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '@开发员 编写 OpenLucky 备份清理脚本',
        inFlightPolicy: 'auto',
        nowMs: t0,
      },
    });
    assert.equal(a1Res.status, 201);
    assert.equal(a1Res.json.inFlightAction, 'normal');
    const devSeq1Id = a1Res.json.agentMessages[0].id;
    assert.equal(a1Res.json.agentMessages[0].roleId, 'developer');
    assert.equal(a1Res.json.agentMessages[0].subagentSeq, 1);
    assert.equal(a1Res.json.agentMessages[0].status, 'running');

    // 穿插 2a（补充条件，inFlightPolicy='auto'）-> 断言精准判定为 guide，不中断 #1！
    const step2a = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '补充一下：至少保留最近 30 份备份快照不要删',
        inFlightPolicy: 'auto',
        nowMs: t0 + 5000,
      },
    });
    assert.equal(step2a.status, 201);
    assert.equal(step2a.json.inFlightAction, 'guide');
    assert.equal(step2a.json.affectedMsgId, devSeq1Id);
    assert.equal(step2a.json.agentMessages[0].id, devSeq1Id);
    assert.equal(step2a.json.agentMessages[0].status, 'running');
    assert.equal(step2a.json.agentMessages[0].meta.guided_notes.length, 1);
    assert.ok(step2a.json.agentMessages[0].traces.some((tr) => tr.tool === 'guided_note'));

    // 穿插 2b（完全独立的第二项开发任务，inFlightPolicy='auto'）-> 断言精准判定为 parallel，派生 developer #2，绝不误杀 #1！
    const step2b = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '另外帮我写一个解析 vless 分享链接提取端口与 SNI 的纯函数',
        inFlightPolicy: 'auto',
        nowMs: t0 + 10000,
      },
    });
    assert.equal(step2b.status, 201);
    assert.equal(step2b.json.inFlightAction, 'parallel');
    const devSeq2OldId = step2b.json.agentMessages[0].id;
    assert.notEqual(devSeq2OldId, devSeq1Id);
    assert.equal(step2b.json.agentMessages[0].roleId, 'developer');
    assert.equal(step2b.json.agentMessages[0].subagentSeq, 2, '应自动派生并发子代理 #2');
    assert.equal(step2b.json.activeSubagents.length, 2, '#1 与 #2 应同时并发运行');

    // 穿插 2c（对 #2 中途推翻纠偏，甚至不传 replyToMsgId 仅凭语义词项也能精准锁定 #2！）
    const step2c = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '不对，停一下重来，不是 vless 是 hysteria2 链接格式',
        inFlightPolicy: 'auto',
        nowMs: t0 + 15000,
      },
    });
    assert.equal(step2c.status, 201);
    assert.equal(step2c.json.inFlightAction, 'interrupt_merge');
    assert.equal(step2c.json.affectedMsgId, devSeq2OldId, '纠偏应精准中止旧 #2 而绝不误伤 #1');
    const devSeq2NewId = step2c.json.agentMessages[0].id;
    assert.equal(step2c.json.agentMessages[0].subagentSeq, 2, '重跑任务应继承 #2 槽位序号');
    assert.equal(step2c.json.agentMessages[0].meta.interruptedMsgId, devSeq2OldId);
    assert.equal(step2c.json.agentMessages[0].meta.mergedPrompt, true);

    // 验证此刻 #1 依然处于 running，旧 #2 已为 cancelled，新 #2 处于 running
    const midPoll = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const mSeq1Mid = midPoll.json.messages.find((m) => m.id === devSeq1Id);
    const mSeq2OldMid = midPoll.json.messages.find((m) => m.id === devSeq2OldId);
    const mSeq2NewMid = midPoll.json.messages.find((m) => m.id === devSeq2NewId);
    assert.equal(mSeq1Mid.status, 'running', '原任务 #1 必须继续运行未被误杀');
    assert.equal(mSeq2OldMid.status, 'cancelled', '旧任务 #2 必须已被打断止损');
    assert.equal(mSeq2NewMid.status, 'running', '合并后的新任务 #2 正在运行');

    // 等待全部并发子代理执行完成
    await sleep(780);
    const donePoll = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const mSeq1Done = donePoll.json.messages.find((m) => m.id === devSeq1Id);
    const mSeq2NewDone = donePoll.json.messages.find((m) => m.id === devSeq2NewId);
    assert.equal(mSeq1Done.status, 'completed');
    assert.ok(
      mSeq1Done.content.includes('至少保留最近 30 份备份快照不要删'),
      '#1 完成内容应已吸收运行中 guide 补充条件'
    );
    assert.equal(mSeq2NewDone.status, 'completed');
    assert.ok(
      mSeq2NewDone.content.includes('hysteria2'),
      '新 #2 完成内容应已合并 hysteria2 纠偏指令'
    );

    console.log('\n==================== 压测剧本 2：In-Flight 三路语义判别审计 ====================');
    console.log(`  2a [补充条件] -> action=${step2a.json.inFlightAction} | target=#1 (${devSeq1Id}) | #1 status=${mSeq1Mid.status}`);
    console.log(`  2b [独立任务] -> action=${step2b.json.inFlightAction} | spawned=#2 (${devSeq2OldId}) | concurrent=${step2b.json.activeSubagents.length}`);
    console.log(`  2c [中途纠偏] -> action=${step2c.json.inFlightAction} | cancelled=#2(${devSeq2OldId}) -> rerun=#2(${devSeq2NewId}) | #1 untouched=true`);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 压测剧本 3：闲置超时自动画线后，通过 ↩ 引用回复 跨分割线精准回捞历史话题
// =============================================================================

test('压测剧本 3：45 分钟闲置触发 auto_divider 后，通过 ↩ 引用回复 跨分割线回捞 [引用锚点上下文]', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-interleave-s3-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };
    const t0 = Date.parse('2026-12-04T16:00:00.000Z');

    // 显式开启 30 分钟静默切分以验证 idle_timeout 分割线与跨分割线引用回捞
    const patchIdle = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}`,
      headers: authHeaders,
      body: { idleSplitMinutes: 30 },
    });
    assert.equal(patchIdle.status, 200);

    // 第 1 轮（分割线前）：向运维专员提问包含长尾深层参数（超过 48 字摘要截断区）的 ZFS 故障细节
    const m1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content:
          '@运维专员 排查 PVE 宿主机 ZFS 存储池 scrub 周期巡检期间出现的异常告警，特别是 ashift=12 配置下 fio 随机写延迟峰值飙升到 920ms 且慢盘阈值设为 350ms 的根因',
        nowMs: t0,
      },
    });
    assert.equal(m1.status, 201);
    const preDividerAgentId = m1.json.agentMessages[0].id;
    const preDividerUserId = m1.json.userMessage.id;
    await sleep(80);

    // 第 2 轮（闲置 45 分钟 >= 30 分钟后新起话题 D）-> 触发 idle_timeout 分割线
    const m2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '@创作者 帮我写一段家庭实验室年度架构升级的精简宣传海报标语',
        nowMs: t0 + 45 * 60 * 1000,
      },
    });
    assert.equal(m2.status, 201);
    assert.ok(m2.json.dividerMessage, '静默 45 分钟必须触发 auto_divider');
    assert.equal(m2.json.dividerMessage.routeReason, 'idle_timeout');
    await sleep(80);

    // 确认在无引用情况下，分割线前的深层细节（48 字摘要之外的 ashift=12 / 920ms / 350ms）已被分割线彻底隔离
    const pollAfterDiv = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const normalCtx = assembleRoomContext({
      room: pollAfterDiv.json.room,
      messages: pollAfterDiv.json.messages,
      roles: BUILTIN_DSH_ROLES,
      targetRoleId: 'creator',
      currentQuery: '把海报副标题再精简一点',
      nowMs: t0 + 46 * 60 * 1000,
    });
    assert.equal(
      normalCtx.promptContext.includes('ashift=12 配置下 fio 随机写延迟峰值飙升到 920ms'),
      false,
      '无引用回复时，分割线前的完整深层细节不应进入新话题上下文'
    );

    // 第 3 轮：用户对分割线之前的 preDividerAgentId 发起 ↩ 引用回复（replyToMsgId）！
    const m3 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '这里提到的慢盘阈值如果调到 500ms 会漏报坏道吗？',
        replyToMsgId: preDividerAgentId,
        nowMs: t0 + 47 * 60 * 1000,
      },
    });
    assert.equal(m3.status, 201);
    assert.equal(m3.json.dividerMessage, null, '引用回复绝不能再次插入分割线');
    assert.equal(m3.json.routing.primaryRoleId, 'operator', '跨线引用必须精准路由回原角色 operator');
    assert.equal(m3.json.routing.routeMode, 'quote');
    assert.equal(m3.json.routing.reason, 'quote_reply');

    const audit3 = m3.json.agentMessages[0].meta.contextAudit;
    assert.equal(audit3.crossDividerQuoteLoaded, true, '必须标记跨分割线回捞成功');
    assert.deepEqual(
      audit3.anchoredQuoteIds,
      [preDividerUserId, preDividerAgentId],
      '应同时回捞被引用消息及其紧邻的前一条提问消息'
    );

    // 直接核验 assembleRoomContext 生成的 [引用锚点上下文] 头部内容完整找回了 48 字摘要之外的深层细节！
    const pollAfterQuote = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const quoteCtx = assembleRoomContext({
      room: pollAfterQuote.json.room,
      messages: pollAfterQuote.json.messages.slice(0, -1),
      roles: BUILTIN_DSH_ROLES,
      targetRoleId: 'operator',
      currentQuery: '这里提到的慢盘阈值如果调到 500ms 会漏报坏道吗？',
      replyToMsgId: preDividerAgentId,
      nowMs: t0 + 47 * 60 * 1000,
    });
    assert.ok(quoteCtx.promptContext.includes('[引用锚点上下文]（已跨分割线精准回捞历史消息）'));
    assert.ok(
      quoteCtx.promptContext.includes('ashift=12 配置下 fio 随机写延迟峰值飙升到 920ms 且慢盘阈值设为 350ms'),
      '分割线之前的第 1 轮原始完整提问与回答必须被跨线回捞拼入 Prompt 头部'
    );

    console.log('\n==================== 压测剧本 3：跨分割线引用回捞审计 ====================');
    console.log(`  dividerId=${m2.json.dividerMessage.id} | quoteTarget=${preDividerAgentId} -> routedTo=${m3.json.routing.primaryRoleId} (${m3.json.routing.reason})`);
    console.log(`  crossDividerQuoteLoaded=${audit3.crossDividerQuoteLoaded} | anchoredIds=${JSON.stringify(audit3.anchoredQuoteIds)}`);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 压测剧本 4：双引擎定时任务 REST 全链路验证 + local_acp 并发槽位会话池隔离验证
// =============================================================================

const MOCK_LOCAL_ACP_SERVER = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let sessCounter = 0;
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { agentCapabilities: { sessionCapabilities: { resume: true } } },
    });
  }
  if (msg.method === 'session/new' || msg.method === 'session/resume') {
    const sid = msg.params.sessionId || ('native-sess-' + (++sessCounter) + '-' + process.pid);
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: sid,
        configOptions: [
          { id: 'model', currentValue: 'gemini-4-neon', options: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'] },
          { id: 'thought_level', currentValue: 'medium', options: ['low', 'medium', 'high'] },
        ],
      },
    });
  }
  if (msg.method === 'session/set_config_option') {
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { configOptions: [{ id: msg.params.configId, currentValue: msg.params.value }] },
    });
  }
  if (msg.method === 'session/prompt') {
    const promptText = msg.params.prompt?.[0]?.text || '';
    const delay = promptText.includes('OpenLucky') ? 160 : 60;
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { text: '[LOCAL_ACP_OK pid=' + process.pid + ' sid=' + msg.params.sessionId + '] ' + promptText.slice(-80) },
          },
        },
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }, delay);
  }
});
`;

test('压测剧本 4：双引擎定时任务 7 条 REST 全链路入房发言验证 + local_acp 会话池 #1/#2 槽位隔离压测', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-interleave-s4-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1. GET /api/agent-chat/schedules 初始包含内置自动种子任务（如 Skill GitHub 源定期检查）
    const listInit = await sendHttp(port, {
      path: '/api/agent-chat/schedules',
      headers: authHeaders,
    });
    assert.equal(listInit.status, 200);
    assert.equal(listInit.json.ok, true);
    const initialLocalCount = Number(listInit.json.summary.localCount || 0);
    assert.ok(initialLocalCount >= 0);

    // 2. POST /api/agent-chat/schedules 创建 targetType='room_message' 的本地 Cron 任务
    const baseMs = fromShanghaiParts(2026, 12, 4, 8, 50, 0);
    const createSched = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/schedules',
      headers: authHeaders,
      body: {
        engine: 'local',
        name: '早间集群健康播报',
        goal: '汇总 PVE 虚拟机负载、OpenLucky 证书剩余天数与 Headscale 在线节点并入房播报',
        scheduleType: 'cron',
        cronExpr: '0 9 * * 1-5',
        targetType: 'room_message',
        roomId: DEFAULT_ROOM_ID,
        roleId: 'operator',
        effort: 'medium',
        nowMs: baseMs,
      },
    });
    assert.equal(createSched.status, 200);
    assert.equal(createSched.json.ok, true);
    const schedId = createSched.json.schedule.id;
    assert.ok(schedId.startsWith('sched_'));
    assert.equal(createSched.json.schedules.summary.localCount, initialLocalCount + 1);

    // 3. POST /api/agent-chat/schedules/:id/run 立即执行并验证聊天室入房发言 + AI 回复
    const runNow = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/schedules/${schedId}/run`,
      headers: authHeaders,
      body: { engine: 'local' },
    });
    assert.equal(runNow.status, 200);
    assert.equal(runNow.json.ok, true);
    assert.equal(runNow.json.run.status, 'completed');
    assert.equal(runNow.json.run.roomId, DEFAULT_ROOM_ID);
    assert.ok(runNow.json.run.messageId, '入房定时任务必须记录生成的 AI 回复 messageId');
    const reportId = runNow.json.run.id;

    // 核验聊天室房间已收到「定时调度器」触发消息与「运维专员」AI 回复
    const roomMsgs = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    assert.equal(roomMsgs.status, 200);
    const schedTriggerMsg = roomMsgs.json.messages.find(
      (m) => m.senderType === 'user' && m.routeMode === 'schedule' && m.meta?.scheduleId === schedId
    );
    const schedAgentReply = roomMsgs.json.messages.find(
      (m) => m.id === runNow.json.run.messageId && m.senderType === 'agent'
    );
    assert.ok(schedTriggerMsg, '房间内必须存在定时调度器触发消息');
    assert.equal(schedTriggerMsg.senderName, '定时调度器');
    assert.ok(schedTriggerMsg.content.includes('早间集群健康播报'));
    assert.ok(schedAgentReply, '房间内必须存在对应的 AI 自动回复消息');
    assert.equal(schedAgentReply.roleId, 'operator');
    assert.equal(schedAgentReply.status, 'completed');

    // 4. GET /api/agent-chat/schedules/:id/runs 查询执行历史列表
    const runsList = await sendHttp(port, {
      path: `/api/agent-chat/schedules/${schedId}/runs?engine=local`,
      headers: authHeaders,
    });
    assert.equal(runsList.status, 200);
    assert.equal(runsList.json.items.length, 1);
    assert.equal(runsList.json.items[0].id, reportId);
    assert.equal(runsList.json.items[0].messageId, schedAgentReply.id);

    // 5. GET /api/agent-chat/schedule-runs/:reportId 查询单次执行详情
    const runDetail = await sendHttp(port, {
      path: `/api/agent-chat/schedule-runs/${reportId}?engine=local`,
      headers: authHeaders,
    });
    assert.equal(runDetail.status, 200);
    assert.equal(runDetail.json.detail.id, reportId);
    assert.ok(runDetail.json.detail.summary.includes('早间集群健康播报'));

    // 6. 验证 HubScheduler 到期自动触发入房回调 (setDispatchRoomHook 已由路由自动绑定) + toggle 开关
    const dueTick = await app.scheduler.runAgentSchedulesTick(fromShanghaiParts(2026, 12, 4, 9, 0, 5));
    assert.equal(dueTick.triggeredCount, 1, '到期 Cron 应通过已挂载的 dispatchRoomHook 自动入房触发');

    const toggleOff = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/schedules/${schedId}/toggle`,
      headers: authHeaders,
      body: { engine: 'local', enabled: false },
    });
    assert.equal(toggleOff.status, 200);
    assert.equal(toggleOff.json.schedule.enabled, false);

    // 7. DELETE /api/agent-chat/schedules/:id?engine=local 删除任务
    const delRes = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/schedules/${schedId}?engine=local`,
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);
    assert.equal(delRes.json.id, schedId);

    // 8. 接入 AcpPoolManager (executionMode === 'local_acp') 与并发子代理 #1/#2 会话槽位隔离实测
    configureLocalAcp({
      command: process.execPath,
      args: ['-e', MOCK_LOCAL_ACP_SERVER],
      timeoutMs: 15_000,
      onUnavailable: 'error',
    });

    const setLocalAcpCfg = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: { executionMode: 'local_acp' },
    });
    assert.equal(setLocalAcpCfg.status, 200);
    assert.equal(setLocalAcpCfg.json.config.executionMode, 'local_acp');

    const acpRoomRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: { name: 'LocalACP并发槽位验证房', defaultRoleId: 'developer' },
    });
    const acpRoomId = acpRoomRes.json.room.id;
    const acpT0 = Date.now();

    // 并发派发 developer #1 与独立任务 developer #2
    const p1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${acpRoomId}/messages`,
      headers: authHeaders,
      body: { content: '@开发员 编写 OpenLucky 证书巡检模块', inFlightPolicy: 'auto', nowMs: acpT0 },
    });
    const p2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${acpRoomId}/messages`,
      headers: authHeaders,
      body: {
        content: '另外帮我写一个解析 vless 分享链接提取端口与 SNI 的纯函数',
        inFlightPolicy: 'auto',
        nowMs: acpT0 + 100,
      },
    });
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 201);
    assert.equal(p2.json.inFlightAction, 'parallel');

    const key1 = p1.json.agentMessages[0].meta.acpSessionKey;
    const key2 = p2.json.agentMessages[0].meta.acpSessionKey;
    assert.equal(key1, `${acpRoomId}:developer:main:slot-1`);
    assert.equal(key2, `${acpRoomId}:developer:main:slot-2`);
    assert.notEqual(key1, key2, '同房间并发子代理 #1/#2 必须使用独立槽位 sessionKey 防止争抢 sessionId');

    await sleep(380);
    const acpDone = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${acpRoomId}/messages`,
      headers: authHeaders,
    });
    const done1 = acpDone.json.messages.find((m) => m.id === p1.json.agentMessages[0].id);
    const done2 = acpDone.json.messages.find((m) => m.id === p2.json.agentMessages[0].id);
    assert.equal(done1.status, 'completed');
    assert.equal(done2.status, 'completed');
    assert.ok(done1.content.includes('[LOCAL_ACP_OK'));
    assert.ok(done2.content.includes('[LOCAL_ACP_OK'));
    assert.notEqual(
      done1.meta.acpSessionId,
      done2.meta.acpSessionId,
      '并发槽位 #1 与 #2 应持有各自独立的底层 ACP 进程与 sessionId'
    );
    assert.ok(acpPool.getStats().sessionPoolSize >= 2);

    // 9. 验证本机 CLI 不可用时的平滑回退 (onUnavailable='fallback')
    configureLocalAcp({
      command: 'nonexistent-agy-binary-xyz-9999',
      args: ['acp'],
      timeoutMs: 3000,
      onUnavailable: 'fallback',
    });
    const fbRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${acpRoomId}/messages`,
      headers: authHeaders,
      body: { content: '@办公助理 整理今日巡检待办清单', nowMs: acpT0 + 5000 },
    });
    assert.equal(fbRes.status, 201);
    await sleep(160);
    const fbPoll = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${acpRoomId}/messages`,
      headers: authHeaders,
    });
    const fbMsg = fbPoll.json.messages.find((m) => m.id === fbRes.json.agentMessages[0].id);
    assert.equal(fbMsg.status, 'completed');
    assert.equal(fbMsg.meta.localAcpFallback, true);
    assert.ok(fbMsg.traces.some((tr) => tr.tool === 'local_acp_fallback'));

    console.log('\n==================== 压测剧本 4：定时任务 REST 全链路 + Local ACP 槽位隔离审计 ====================');
    console.log(`  Schedule ${schedId}: runNow=${reportId} + tickTriggered=${dueTick.triggeredCount} -> roomMsg=${schedAgentReply.id}`);
    console.log(`  LocalACP Slot #1: key=${key1} | sessionId=${done1.meta.acpSessionId}`);
    console.log(`  LocalACP Slot #2: key=${key2} | sessionId=${done2.meta.acpSessionId}`);
  } finally {
    configureLocalAcp(null);
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
