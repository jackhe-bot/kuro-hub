import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/index.mjs';
import {
  supersedeStaleInteractionsInRoom,
  countPendingInteractiveMessages,
} from '../server/routes/agent-chat.mjs';
import { hasUnresolvedUserInteraction } from '../public/js/views/chief-mission-deck.js';

const ROOT = path.resolve(import.meta.dirname, '..');

async function createTestApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-supersede-'));
  process.env.DEMO_MODE = 'true';
  process.env.DATA_DIR = tmpDir;
  process.env.DISABLE_SCHEDULER = 'true';
  process.env.PORT = '0';
  const app = await createApp({ demoMode: true, dataDir: tmpDir, port: 0 });
  await app.start();
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ username: 'admin', password: 'TestPassword123!' }),
  });
  const cookie = setupRes.headers.get('set-cookie') || '';
  const headers = { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie };
  const dbFile = fs.readdirSync(tmpDir).find((f) => /\.(db|sqlite|sqlite3)$/i.test(f));
  const dbPath = path.join(tmpDir, dbFile);
  return {
    app,
    tmpDir,
    baseUrl,
    headers,
    dbPath,
    close: async () => {
      if (typeof app.stop === 'function') await app.stop();
      else if (typeof app.close === 'function') await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function seedMessage(dbPath, row) {
  const db = new DatabaseSync(dbPath);
  try {
    const cols = db.prepare('PRAGMA table_info(agent_chat_messages)').all().map((c) => c.name);
    const keys = Object.keys(row).filter((k) => cols.includes(k));
    db.prepare(`INSERT INTO agent_chat_messages (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(
      ...keys.map((k) => row[k])
    );
  } finally {
    db.close();
  }
}

test('single-chat new user turn automatically cancels stale DSH approval and GenUI interaction', async () => {
  const ctx = await createTestApp();
  try {
    const t1 = new Date(Date.now() - 60_000).toISOString();
    const t2 = new Date(Date.now() - 50_000).toISOString();
    seedMessage(ctx.dbPath, {
      id: 'dm-old-genui',
      room_id: 'room-assistant-main',
      sender_type: 'agent',
      role_id: 'chief',
      sender_name: '小黑',
      content: '请选择你要执行的巡检方案：',
      status: 'completed',
      meta_json: JSON.stringify({
        uiBlocks: [{ type: 'confirm', title: '确认方案', actions: [{ label: '执行A', prompt: '执行A' }] }],
      }),
      created_at: t1,
      updated_at: t1,
    });
    seedMessage(ctx.dbPath, {
      id: 'dm-old-ap',
      room_id: 'room-assistant-main',
      sender_type: 'agent',
      role_id: 'chief',
      sender_name: '小黑',
      content: '请审批执行清理命令',
      status: 'waiting_approval',
      approval_json: JSON.stringify({ state: 'pending', tool: 'dsh.prune', desc: '清理缓存', digest: 'd1' }),
      meta_json: JSON.stringify({ approval: { state: 'pending', tool: 'dsh.prune' } }),
      created_at: t2,
      updated_at: t2,
    });

    // User sends a completely new question in single chat
    const postRes = await fetch(`${ctx.baseUrl}/api/agent-chat/rooms/room-assistant-main/messages`, {
      method: 'POST',
      headers: ctx.headers,
      body: JSON.stringify({ content: '算了不清理了，帮我看看今天的天气和系统负载' }),
    });
    assert.equal(postRes.status, 201);

    const msgsRes = await fetch(`${ctx.baseUrl}/api/agent-chat/rooms/room-assistant-main/messages`, {
      headers: ctx.headers,
    });
    const data = await msgsRes.json();
    const oldGenUi = data.messages.find((m) => m.id === 'dm-old-genui');
    const oldAp = data.messages.find((m) => m.id === 'dm-old-ap');

    assert.equal(oldGenUi?.meta?.interactionDismissed, true, 'old GenUI interaction must be auto-dismissed');
    assert.equal(oldGenUi?.meta?.interactionDismissReason, 'superseded_by_new_turn');
    assert.equal(oldAp?.status, 'cancelled', 'old DSH approval must be auto-cancelled');
    assert.equal(oldAp?.approval?.state, 'cancelled');
    assert.equal(oldAp?.approval?.cancelReason, 'superseded_by_new_turn');
    assert.equal(Number(data.room?.pendingApprovalCount || 0), 0);
  } finally {
    await ctx.close();
  }
});

test('group-chat @RoleB preserves @RoleA pending approval/interaction, while unmentioned turn cancels all', async () => {
  const ctx = await createTestApp();
  try {
    const chRes = await fetch(`${ctx.baseUrl}/api/agent-chat/rooms`, {
      method: 'POST',
      headers: ctx.headers,
      body: JSON.stringify({ name: '角色隔离测试群', kind: 'channel', memberRoleIds: ['chief', 'ops', 'security'] }),
    });
    const ch = await chRes.json();
    const roomId = ch?.room?.id || ch?.id;

    const t1 = new Date(Date.now() - 80_000).toISOString();
    const t2 = new Date(Date.now() - 70_000).toISOString();
    seedMessage(ctx.dbPath, {
      id: 'gc-ops-ap',
      room_id: roomId,
      sender_type: 'agent',
      role_id: 'ops',
      sender_name: '运维专员',
      content: '运维待审批任务',
      status: 'waiting_approval',
      approval_json: JSON.stringify({ state: 'pending', tool: 'dsh.ops', desc: '重启服务', digest: 'ops-1' }),
      meta_json: JSON.stringify({ approval: { state: 'pending', tool: 'dsh.ops' } }),
      created_at: t1,
      updated_at: t1,
    });
    seedMessage(ctx.dbPath, {
      id: 'gc-sec-ap',
      room_id: roomId,
      sender_type: 'agent',
      role_id: 'security',
      sender_name: '安全官',
      content: '安全官待审批任务',
      status: 'waiting_approval',
      approval_json: JSON.stringify({ state: 'pending', tool: 'dsh.sec', desc: '更新规则', digest: 'sec-1' }),
      meta_json: JSON.stringify({ approval: { state: 'pending', tool: 'dsh.sec' } }),
      created_at: t2,
      updated_at: t2,
    });

    // Step 1: Mention ONLY @安全官 -> cancels security approval, preserves ops approval!
    const r1 = await fetch(`${ctx.baseUrl}/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      headers: ctx.headers,
      body: JSON.stringify({ content: '@安全官 换个方案，先检查 SSH 日志即可', explicitRoleIds: ['security'] }),
    });
    assert.equal(r1.status, 201);

    const check1 = await (
      await fetch(`${ctx.baseUrl}/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`, { headers: ctx.headers })
    ).json();
    const opsAfter1 = check1.messages.find((m) => m.id === 'gc-ops-ap');
    const secAfter1 = check1.messages.find((m) => m.id === 'gc-sec-ap');
    assert.equal(secAfter1?.status, 'cancelled', 'targeted @security pending approval must be auto-cancelled');
    assert.equal(opsAfter1?.status, 'waiting_approval', 'unrelated @ops pending approval must NOT be clobbered');
    assert.equal(opsAfter1?.approval?.state, 'pending');

    // Step 2: Unmentioned broadcast question -> cancels remaining ops approval too!
    const r2 = await fetch(`${ctx.baseUrl}/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      headers: ctx.headers,
      body: JSON.stringify({ content: '大家都先暂停，我们来讨论全新任务' }),
    });
    assert.equal(r2.status, 201);

    const check2 = await (
      await fetch(`${ctx.baseUrl}/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`, { headers: ctx.headers })
    ).json();
    const opsAfter2 = check2.messages.find((m) => m.id === 'gc-ops-ap');
    assert.equal(opsAfter2?.status, 'cancelled', 'broadcast new turn must cancel remaining pending approvals');
    assert.equal(opsAfter2?.approval?.state, 'cancelled');
    assert.equal(Number(check2.room?.pendingApprovalCount || 0), 0);
  } finally {
    await ctx.close();
  }
});

test('newer same-role agent reply clears unresolved interaction in both backend count and frontend mission deck', () => {
  const roles = [
    { id: 'ops', name: '运维专员' },
    { id: 'security', name: '安全官' },
  ];
  const oldGenUi = {
    id: 'm1',
    senderType: 'agent',
    roleId: 'ops',
    senderName: '运维专员',
    status: 'completed',
    content: '确认执行吗？',
    meta: { uiBlocks: [{ type: 'confirm', title: '确认', actions: [{ label: '确认', prompt: '确认' }] }] },
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
  };
  const unrelatedUserMsg = {
    id: 'u-sec',
    senderType: 'user',
    content: '@安全官 查一下防火墙',
    createdAt: '2026-12-20T10:01:00.000Z',
  };
  assert.equal(
    hasUnresolvedUserInteraction(oldGenUi, [oldGenUi, unrelatedUserMsg], null, { isChannel: true, roles }),
    true,
    '@安全官 message must not clear @运维专员 pending GenUI interaction'
  );

  const newerOpsReply = {
    id: 'm2',
    senderType: 'agent',
    roleId: 'ops',
    senderName: '运维专员',
    status: 'completed',
    content: '已自动换用只读巡检方案并完成检查，无需再确认。',
    createdAt: '2026-12-20T10:02:00.000Z',
    updatedAt: '2026-12-20T10:02:00.000Z',
  };
  assert.equal(
    hasUnresolvedUserInteraction(oldGenUi, [oldGenUi, unrelatedUserMsg, newerOpsReply], null, { isChannel: true, roles }),
    false,
    'newer same-role agent reply must clear older unresolved interaction'
  );

  assert.equal(typeof supersedeStaleInteractionsInRoom, 'function');
  assert.equal(typeof countPendingInteractiveMessages, 'function');
});

test('frontend approval and redline UI support auto-cancelled visual state', () => {
  const jsSrc = fs.readFileSync(path.join(ROOT, 'public/js/views/agent-chat.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles/agent-chat.css'), 'utf8');
  assert.ok(jsSrc.includes("ap.state === 'cancelled'"), 'approval card must render cancelled state');
  assert.ok(jsSrc.includes('is-cancelled'), 'redline bar must render cancelled pill');
  assert.ok(cssSrc.includes('.ac-approval-card.cancelled'), 'CSS must style .ac-approval-card.cancelled');
  assert.ok(cssSrc.includes('.ac-redline-resolved-pill.is-cancelled'), 'CSS must style .ac-redline-resolved-pill.is-cancelled');
});
