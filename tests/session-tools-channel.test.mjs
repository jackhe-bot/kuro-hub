import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.mjs';
import { HubDatabase } from '../server/db.mjs';
import {
  SESSION_TOOL_MCP_DEFS,
  SESSION_TOOL_OPENAI_DEFS,
  executeSessionTool,
} from '../server/lib/session-tools.mjs';
import { ensureAgentChatSchema } from '../server/routes/agent-chat.mjs';

function createTestDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-session-channel-'));
  const config = loadConfig({
    skipDotEnv: true,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
  });
  const db = new HubDatabase(config);
  ensureAgentChatSchema(db);
  return {
    db,
    close() {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('hub_session_create schema exposes channel kind and memberRoleIds', () => {
  const mcpCreate = SESSION_TOOL_MCP_DEFS.find((t) => t.name === 'hub_session_create');
  assert.ok(mcpCreate, 'expected hub_session_create in SESSION_TOOL_MCP_DEFS');
  assert.deepEqual(mcpCreate.inputSchema.properties.kind.enum, ['channel', 'assistant', 'dm']);
  assert.equal(mcpCreate.inputSchema.properties.memberRoleIds.type, 'array');
  assert.equal(mcpCreate.inputSchema.properties.memberRoleIds.items.type, 'string');

  const openaiCreate = SESSION_TOOL_OPENAI_DEFS.find((t) => t.function.name === 'session_create');
  assert.ok(openaiCreate, 'expected session_create in SESSION_TOOL_OPENAI_DEFS');
  assert.deepEqual(
    openaiCreate.function.parameters.properties.kind.enum,
    ['channel', 'assistant', 'dm']
  );
  assert.equal(openaiCreate.function.parameters.properties.memberRoleIds.type, 'array');
});

test('chief creates real multi-role #channel with hub_session_create(kind="channel")', async () => {
  const ctx = createTestDb();
  try {
    const events = [];
    const emitEvent = (type, payload) => events.push({ type, payload });
    const dispatchedCalls = [];
    const dispatchMessage = async (payload) => {
      dispatchedCalls.push(payload);
      return { ok: true, messageId: 'msg-init-1' };
    };

    // 1. Custom memberRoleIds (omits chief & includes unknown role -> auto-prepends chief and drops unknown)
    const createdCustom = await executeSessionTool({
      db: ctx.db,
      callerRoom: { id: 'room-assistant-main', kind: 'assistant', permissionMode: 'full_access' },
      callerRole: { id: 'chief', name: '小黑' },
      toolName: 'hub_session_create',
      args: {
        title: '电视样式重构',
        kind: 'channel',
        memberRoleIds: ['developer', 'creator', 'nonexistent-role'],
        initialMessage: '先盘点当前电视样式组件与自定义需求',
      },
      emitEvent,
      dispatchMessage,
    });

    assert.equal(createdCustom.ok, true);
    assert.equal(createdCustom.kind, 'channel');
    assert.equal(createdCustom.title, '电视样式重构');
    assert.match(createdCustom.roomId, /^room_[0-9a-f]{12}$/);
    assert.equal(createdCustom.roleId, 'chief');
    assert.deepEqual(createdCustom.memberRoleIds, ['chief', 'developer', 'creator']);
    assert.equal(createdCustom.dispatched, true);
    assert.equal(createdCustom.dispatchMsgId, 'msg-init-1');
    assert.equal(
      createdCustom.link,
      `[电视样式重构](kuro-session://${createdCustom.roomId})`
    );

    // Verify SSE events emitted for immediate sidebar refresh
    assert.ok(
      events.some((e) => e.type === 'rooms_changed' && e.payload.roomId === createdCustom.roomId),
      'expected rooms_changed event for new channel'
    );
    assert.equal(dispatchedCalls.length, 1);
    assert.equal(dispatchedCalls[0].roomId, createdCustom.roomId);
    assert.equal(dispatchedCalls[0].content, '先盘点当前电视样式组件与自定义需求');

    // Verify persisted SQLite row
    const row = ctx.db.db
      .prepare('SELECT * FROM agent_chat_rooms WHERE id = ?')
      .get(createdCustom.roomId);
    assert.ok(row, 'expected channel row in agent_chat_rooms');
    assert.equal(row.kind, 'channel');
    assert.equal(row.origin, 'manual');
    assert.equal(row.session_group_id, '');
    assert.equal(row.parent_room_id, '');
    assert.equal(row.auto_egm_review, 1);
    assert.equal(row.default_role_id, 'chief');
    assert.equal(row.permission_mode, 'full_access');
    assert.deepEqual(JSON.parse(row.member_role_ids_json), ['chief', 'developer', 'creator']);

    // 2. Default memberRoleIds when omitted + optional roleId override
    const createdDefault = await executeSessionTool({
      db: ctx.db,
      callerRoom: null,
      callerRole: { id: 'chief', name: '小黑' },
      callerScope: 'global',
      toolName: 'hub_session_create',
      args: {
        title: '默认成员频道',
        kind: 'channel',
        roleId: 'researcher',
      },
      emitEvent,
    });

    assert.equal(createdDefault.ok, true);
    assert.equal(createdDefault.kind, 'channel');
    assert.equal(createdDefault.roleId, 'researcher');
    assert.deepEqual(createdDefault.memberRoleIds, [
      'chief',
      'developer',
      'operator',
      'reviewer',
      'researcher',
    ]);
    assert.equal(createdDefault.dispatched, false);

    // 3. Verify newly created channels appear in hub_session_list({ kind: 'channel' })
    const listed = await executeSessionTool({
      db: ctx.db,
      callerRoom: null,
      callerRole: { id: 'chief', name: '小黑' },
      callerScope: 'global',
      toolName: 'hub_session_list',
      args: { kind: 'channel' },
    });

    assert.equal(listed.ok, true);
    const listedIds = new Set(listed.sessions.map((s) => s.roomId));
    assert.ok(listedIds.has(createdCustom.roomId), 'custom channel must appear in channel list');
    assert.ok(listedIds.has(createdDefault.roomId), 'default channel must appear in channel list');
    assert.ok(listed.sessions.every((s) => s.kind === 'channel'));
  } finally {
    ctx.close();
  }
});

test('non-global specialist DM and inbox-isolated callers cannot create kind="channel"', async () => {
  const ctx = createTestDb();
  try {
    const beforeCount = ctx.db.db
      .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_rooms WHERE kind = 'channel'")
      .get().cnt;

    const devDenied = await executeSessionTool({
      db: ctx.db,
      callerRoom: {
        id: 'room-dm-developer',
        kind: 'dm',
        defaultRoleId: 'developer',
        sessionGroupId: 'room-dm-developer',
      },
      callerRole: { id: 'developer', name: '开发员' },
      toolName: 'hub_session_create',
      args: {
        title: '越权频道',
        kind: 'channel',
        memberRoleIds: ['chief', 'developer'],
      },
    });

    assert.equal(devDenied.ok, false);
    assert.match(devDenied.error, /权限不足/);

    const inboxDenied = await executeSessionTool({
      db: ctx.db,
      callerRoom: {
        id: 'room-inbox-task-1',
        kind: 'assistant',
        origin: 'inbox_task',
      },
      callerRole: { id: 'chief', name: '小黑' },
      toolName: 'hub_session_create',
      args: {
        title: '收件箱越权频道',
        kind: 'channel',
      },
    });

    assert.equal(inboxDenied.ok, false);
    assert.match(inboxDenied.error, /权限不足/);

    const afterCount = ctx.db.db
      .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_rooms WHERE kind = 'channel'")
      .get().cnt;
    assert.equal(afterCount, beforeCount);
  } finally {
    ctx.close();
  }
});

test('existing assistant and dm session creation remains unchanged', async () => {
  const ctx = createTestDb();
  try {
    const assistantRes = await executeSessionTool({
      db: ctx.db,
      callerRoom: { id: 'room-assistant-main', kind: 'assistant' },
      callerRole: { id: 'chief', name: '小黑' },
      toolName: 'hub_session_create',
      args: { title: '小黑独立话题', kind: 'assistant' },
    });

    assert.equal(assistantRes.ok, true);
    assert.equal(assistantRes.kind, 'assistant');
    assert.equal(assistantRes.roleId, 'chief');
    assert.match(assistantRes.roomId, /^room-assistant-s-/);
    assert.equal(assistantRes.memberRoleIds, undefined);

    const assistantRow = ctx.db.db
      .prepare('SELECT * FROM agent_chat_rooms WHERE id = ?')
      .get(assistantRes.roomId);
    assert.equal(assistantRow.origin, 'agent_tool');
    assert.equal(assistantRow.session_group_id, 'room-assistant-main');
    assert.equal(assistantRow.auto_egm_review, 1);

    const dmRes = await executeSessionTool({
      db: ctx.db,
      callerRoom: { id: 'room-assistant-main', kind: 'assistant' },
      callerRole: { id: 'chief', name: '小黑' },
      toolName: 'hub_session_create',
      args: { title: '开发员专项私聊', kind: 'dm', roleId: 'developer' },
    });

    assert.equal(dmRes.ok, true);
    assert.equal(dmRes.kind, 'dm');
    assert.equal(dmRes.roleId, 'developer');
    assert.match(dmRes.roomId, /^room-dm-developer-s-/);
    assert.equal(dmRes.memberRoleIds, undefined);

    const dmRow = ctx.db.db
      .prepare('SELECT * FROM agent_chat_rooms WHERE id = ?')
      .get(dmRes.roomId);
    assert.equal(dmRow.origin, 'agent_tool');
    assert.equal(dmRow.session_group_id, 'room-dm-developer');
    assert.equal(dmRow.auto_egm_review, 0);
    assert.deepEqual(JSON.parse(dmRow.member_role_ids_json), ['developer']);
  } finally {
    ctx.close();
  }
});

test('chief delegating from inside a #channel upgrades to spawned collaborative #channel instead of 1v1 DM', async () => {
  const ctx = createTestDb();
  try {
    const res1 = await executeSessionTool({
      db: ctx.db,
      callerRoom: { id: 'room_parent_001', kind: 'channel', permissionMode: 'full_access' },
      callerRole: { id: 'chief', name: '群管家' },
      toolName: 'session_create',
      args: {
        title: '第一批缺陷修复任务',
        roleId: 'developer',
        initialMessage: '请开始修复缺陷 1 和 2',
      },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.kind, 'channel');
    assert.match(res1.roomId, /^room_[0-9a-f]{12}$/);
    assert.equal(res1.roleId, 'developer');
    assert.deepEqual(res1.memberRoleIds, ['chief', 'developer']);

    const row1 = ctx.db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(res1.roomId);
    assert.equal(row1.kind, 'channel');
    assert.equal(row1.origin, 'assistant_spawn');
    assert.equal(row1.session_group_id, '');
    assert.equal(row1.parent_room_id, 'room_parent_001');
    assert.equal(row1.default_role_id, 'developer');

    const res2 = await executeSessionTool({
      db: ctx.db,
      callerRoom: { id: 'room_parent_001', kind: 'channel', permissionMode: 'full_access' },
      callerRole: { id: 'chief', name: '群管家' },
      toolName: 'session_create',
      args: {
        title: '第二批缺陷修复任务',
        kind: 'dm',
        roleId: 'developer',
      },
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.kind, 'channel');
    assert.match(res2.roomId, /^room_[0-9a-f]{12}$/);
    assert.deepEqual(res2.memberRoleIds, ['chief', 'developer']);
  } finally {
    ctx.close();
  }
});
