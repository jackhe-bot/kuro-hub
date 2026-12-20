import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AGENT_CHAT_PATH = path.join(REPO_ROOT, 'public', 'js', 'views', 'agent-chat.js');
const agentChatSource = fs.readFileSync(AGENT_CHAT_PATH, 'utf8');

function ensureBrowserStubs() {
  if (typeof globalThis.window === 'undefined') {
    const store = new Map();
    const storageStub = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(String(k), String(v));
      },
      removeItem: (k) => {
        store.delete(String(k));
      },
      clear: () => store.clear(),
    };
    globalThis.localStorage = storageStub;
    globalThis.sessionStorage = storageStub;
    globalThis.window = {
      location: { hash: '', origin: 'http://localhost:8787', pathname: '/', search: '', href: 'http://localhost:8787/' },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      innerWidth: 1440,
      innerHeight: 900,
    };
  }
  if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
      body: { classList: { add: () => {}, remove: () => {}, contains: () => false }, appendChild: () => {} },
      documentElement: { setAttribute: () => {}, getAttribute: () => '' },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      createElement: () => ({
        style: {},
        classList: { add: () => {}, remove: () => {}, toggle: () => {} },
        setAttribute: () => {},
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        remove: () => {},
      }),
    };
  }
  if (typeof globalThis.CustomEvent === 'undefined') {
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    };
  }
}

ensureBrowserStubs();
const { buildConversationOutlineItems, collectComposerDockItems } = await import('../public/js/views/agent-chat.js');

// ============================================================================
// 1. Syntax Verification & Core Guardrails
// ============================================================================

test('1. agent-chat.js passes node --check and preserves core repository guardrails', () => {
  assert.doesNotThrow(
    () => execFileSync(process.execPath, ['--check', AGENT_CHAT_PATH], { stdio: 'pipe' }),
    'agent-chat.js should pass node --check'
  );
  assert.ok(!/\bisDsh\b/.test(agentChatSource), 'must not reference isDsh');
  assert.ok(!agentChatSource.includes('192.168.31.12'), 'must not hardcode 192.168.31.12');
  const hardcodedImports = agentChatSource.match(/import\s+[\s\S]*?from\s+['"][^'"]*\.js\?v=[^'"]*['"]/g) || [];
  assert.equal(hardcodedImports.length, 0, 'must not carry hardcoded ?v= on static imports');
});

// ============================================================================
// 2. Pure Helper: buildConversationOutlineItems
// ============================================================================

test('2. buildConversationOutlineItems builds ordered outline, truncates text, filters dividers/blanks, and detects running/issue turns', () => {
  const msgs = [
    { id: 'div_0', senderType: 'divider', content: '--- 新话题 ---' },
    { id: 'u_empty', senderType: 'user', content: '   \n  ' },
    { id: 'u_sys', senderType: 'user', content: '系统分隔', meta: { systemDivider: true } },
    {
      id: 'u_1',
      senderType: 'user',
      content: '# 第一轮：排查家庭网络网关高延迟以及自动切换节点的问题分析清单\n第二行详细补充说明，用于验证预览截取六十个字符边界行为是否准确稳定工作。',
    },
    { id: 'a_1', senderType: 'agent', status: 'completed', content: '已完成初步诊断。' },
    { id: 'u_2', senderType: 'user', content: '第二轮：执行 **高危重启** 命令' },
    {
      id: 'a_2',
      senderType: 'agent',
      status: 'approval_required',
      approval: { state: 'pending', tool: 'router.reboot' },
      content: '等待审批',
    },
    { id: 'u_3', senderType: 'user', content: '第三轮：触发管家红线确认流程' },
    {
      id: 'a_3',
      senderType: 'agent',
      status: 'completed',
      meta: { pendingApproval: { risk: '清空规则', resolved: false } },
      content: '请确认红线操作',
    },
    { id: 'u_4', senderType: 'user', content: '第四轮：检查当前日志流' },
    { id: 'a_4', senderType: 'agent', status: 'running', content: '正在拉取日志…' },
  ];

  const items = buildConversationOutlineItems(msgs);
  assert.equal(items.length, 4, 'Should extract exactly 4 valid user turns');
  assert.deepEqual(
    items.map((x) => x.index),
    [1, 2, 3, 4],
    'Outline indices should be 1-based and strictly ordered'
  );
  assert.deepEqual(
    items.map((x) => x.msgId),
    ['u_1', 'u_2', 'u_3', 'u_4']
  );

  // Truncation checks (label <= 22 chars + ellipsis, preview <= 60 chars + ellipsis)
  assert.ok(items[0].label.endsWith('…'), 'Long first line should truncate with ellipsis');
  assert.equal(Array.from(items[0].label).length, 23, 'Label should be 22 chars + ellipsis');
  assert.ok(items[0].preview.endsWith('…'), 'Long preview should truncate with ellipsis');
  assert.equal(Array.from(items[0].preview).length, 61, 'Preview should be 60 chars + ellipsis');
  assert.equal(items[0].isRunning, false);
  assert.equal(items[0].hasIssue, false);

  // Turn 2: pending approval -> hasIssue = true
  assert.equal(items[1].label, '第二轮：执行 高危重启 命令');
  assert.equal(items[1].hasIssue, true);
  assert.equal(items[1].isRunning, false);

  // Turn 3: steward pending redline -> hasIssue = true
  assert.equal(items[2].hasIssue, true);
  assert.equal(items[2].isRunning, false);

  // Turn 4: running agent -> isRunning = true
  assert.equal(items[3].isRunning, true);
  assert.equal(items[3].hasIssue, false);
});

// ============================================================================
// 3. Pure Helper: collectComposerDockItems
// ============================================================================

test('3. collectComposerDockItems aggregates approvals, redlines, secrets, attention subagents, and queued followups accurately', () => {
  const emptyRes = collectComposerDockItems({
    messages: [],
    subagents: [],
    pendingSecretRequests: [],
    queuedFollowups: [],
    activeRoomId: 'room-1',
  });
  assert.equal(emptyRes.total, 0);
  assert.deepEqual(emptyRes.items, []);

  const queueMap = new Map([
    [
      'room-1',
      [
        { id: 'q1', text: '等上一轮跑完后，再帮我核对一下 DNS 分流规则是否生效', createdAt: '2026-12-20T10:00:00Z' },
        { id: 'q_blank', text: '   ', createdAt: '2026-12-20T10:01:00Z' },
      ],
    ],
  ]);

  const res = collectComposerDockItems({
    activeRoomId: 'room-1',
    messages: [
      {
        id: 'm_appr',
        roomId: 'room-1',
        senderType: 'agent',
        approval: { state: 'pending', tool: 'ssh.exec', desc: '重启核心代理服务', digest: 'dig-1', scope: 'once' },
      },
      {
        id: 'm_appr_done',
        roomId: 'room-1',
        senderType: 'agent',
        approval: { state: 'approved', tool: 'ssh.exec', desc: '已审批' },
      },
      {
        id: 'm_redline',
        roomId: 'room-1',
        senderType: 'agent',
        meta: {
          collabBatchId: 'batch-9',
          pendingApproval: { risk: '删除旧防火墙策略并应用新规则', resolved: false },
        },
      },
      {
        id: 'm_redline_done',
        roomId: 'room-1',
        senderType: 'agent',
        meta: {
          pendingApproval: { risk: '已处理红线', resolved: 'approved' },
        },
      },
      {
        id: 'm_other_room',
        roomId: 'room-other',
        senderType: 'agent',
        approval: { state: 'pending', tool: 'ignored.tool', desc: '其他房间' },
      },
    ],
    pendingSecretRequests: [
      { id: 'sec-1', roomId: 'room-1', status: 'pending', secretKey: 'cf_token', label: 'Cloudflare Token', reason: '更新 DNS 记录' },
      { id: 'sec-done', roomId: 'room-1', status: 'fulfilled', secretKey: 'old', label: 'Old' },
      { id: 'sec-other', roomId: 'room-other', status: 'pending', secretKey: 'other', label: 'Other' },
    ],
    subagents: [
      { id: 'sub-1', parentRoomId: 'room-1', name: '网络诊断子代理', pendingApprovalCount: 1, pendingInteractionCount: 2 },
      { id: 'sub-idle', parentRoomId: 'room-1', name: '空闲子代理', pendingApprovalCount: 0, pendingInteractionCount: 0 },
      { id: 'sub-other', parentRoomId: 'room-other', name: '其他房间的子代理', pendingApprovalCount: 1, pendingInteractionCount: 0 },
    ],
    queuedFollowups: queueMap,
  });

  assert.equal(res.approvals.length, 1);
  assert.equal(res.approvals[0].msgId, 'm_appr');
  assert.equal(res.approvals[0].tool, 'ssh.exec');

  assert.equal(res.redlines.length, 1);
  assert.equal(res.redlines[0].msgId, 'm_redline');
  assert.equal(res.redlines[0].batchId, 'batch-9');

  assert.equal(res.secrets.length, 1);
  assert.equal(res.secrets[0].requestId, 'sec-1');
  assert.equal(res.secrets[0].label, 'Cloudflare Token');

  assert.equal(res.subagents.length, 1);
  assert.equal(res.subagents[0].subagentId, 'sub-1');
  assert.equal(res.subagents[0].pendingTotal, 3);

  assert.equal(res.queued.length, 1);
  assert.equal(res.queued[0].id, 'q1');

  assert.equal(res.total, 5);
  assert.deepEqual(
    res.items.map((x) => x.kind),
    ['approval', 'redline', 'secret', 'subagent', 'queue']
  );
});

// ============================================================================
// 4. Source Contracts for All 4 Chat UX Upgrades
// ============================================================================

test('4a. OpenHands race isolation: AbortController cancels stale room fetch and silently ignores AbortError', () => {
  assert.match(agentChatSource, /let roomMsgsAbortController = null;/);
  assert.match(agentChatSource, /let roomMsgsFetchSeq = 0;/);
  assert.match(agentChatSource, /function abortInflightRoomMessagesFetch\(\)/);

  const fnStart = agentChatSource.indexOf('async function fetchRoomMessages(');
  const fnEnd = agentChatSource.indexOf('function normalizeServerSkill(', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, 'fetchRoomMessages block located');
  const fetchCode = agentChatSource.slice(fnStart, fnEnd);

  assert.match(fetchCode, /targetRoomId !== roomMsgsInflightRoomId/);
  assert.match(fetchCode, /abortInflightRoomMessagesFetch\(\)/);
  assert.match(fetchCode, /const mySeq = \+\+roomMsgsFetchSeq;/);
  assert.match(fetchCode, /new AbortController\(\)/);
  assert.match(fetchCode, /\/messages\$\{qs\}`\s*,\s*\{\s*signal\s*\}/);
  assert.match(fetchCode, /\/subagents`\s*,\s*\{\s*signal\s*\}/);
  assert.match(fetchCode, /\/todos`\s*,\s*\{\s*signal\s*\}/);
  assert.match(fetchCode, /err\?\.isAbort \|\| err\?\.name === 'AbortError' \|\| signal\?\.aborted/);
  assert.match(fetchCode, /if \(mySeq === roomMsgsFetchSeq\)/);

  // Verify called on room switches and teardown
  const selectStart = agentChatSource.indexOf('async function selectChannelInPlace(');
  const selectEnd = agentChatSource.indexOf('async function enterSubagentView(', selectStart);
  assert.match(agentChatSource.slice(selectStart, selectEnd), /abortInflightRoomMessagesFetch\(\)/);

  const navStart = agentChatSource.indexOf('async function applyPendingChatNavigation(');
  const navEnd = agentChatSource.indexOf('async function fetchBootstrap(', navStart);
  assert.match(agentChatSource.slice(navStart, navEnd), /abortInflightRoomMessagesFetch\(\)/);

  const destroyIdx = agentChatSource.lastIndexOf('destroyed = true;');
  assert.match(agentChatSource.slice(destroyIdx, destroyIdx + 240), /abortInflightRoomMessagesFetch\(\)/);
});

test('4b. Paseo subagent auto-fold and conversation outline rail contracts are wired in-place', () => {
  assert.match(agentChatSource, /const expandedSubagentFoldMsgIds = new Set\(\);/);
  assert.match(agentChatSource, /class="ac-sub-fold-wrap/);
  assert.match(agentChatSource, /data-sub-fold-msg=/);
  assert.match(agentChatSource, /data-sub-fold-toggle=/);
  assert.match(agentChatSource, /已完成 \$\{count\} 个子代理协作/);
  assert.match(agentChatSource, /e\.target\.closest\('\[data-sub-fold-toggle\]'\)/);

  assert.match(agentChatSource, /id="acOutlineRail"/);
  assert.match(agentChatSource, /kuro_ac_outline_collapsed/);
  assert.match(agentChatSource, /data-outline-toggle=/);
  assert.match(agentChatSource, /data-outline-msg-id=/);
  assert.match(agentChatSource, /is-outline-flash/);
  assert.match(agentChatSource, /syncOutlineRailInPlace\(\)/);
});

test('4c. Orca sticky topic reading bar contract is mounted and synced on scroll', () => {
  assert.match(agentChatSource, /id="acStickyTopicBar"/);
  assert.match(agentChatSource, /class="ac-sticky-topic-bar"/);
  assert.match(agentChatSource, /scrollTop > 260/);
  assert.match(agentChatSource, /scrollTop >= 180/);
  assert.match(agentChatSource, /ac-sticky-topic-meta/);
  assert.match(agentChatSource, /ac-sticky-topic-title/);
  assert.match(agentChatSource, /data-sticky-nav="top"/);
  assert.match(agentChatSource, /data-sticky-nav="bottom"/);
  assert.match(agentChatSource, /scheduleSyncStreamNavigationUi\(\)/);
});

test('4d. OpenClaw composer dock and queued followup contracts are mounted and auto-drained', () => {
  assert.match(agentChatSource, /id="acComposerDock"/);
  assert.match(agentChatSource, /class="ac-composer-dock"/);
  assert.match(agentChatSource, /id="acBtnQueueFollowup"/);
  assert.match(agentChatSource, /const queuedFollowupsByRoom = new Map\(\);/);
  assert.match(agentChatSource, /ac-dock-card is-approval/);
  assert.match(agentChatSource, /ac-dock-card is-redline/);
  assert.match(agentChatSource, /ac-dock-card is-secret/);
  assert.match(agentChatSource, /ac-dock-card is-subagent/);
  assert.match(agentChatSource, /ac-dock-card is-queue/);
  assert.match(agentChatSource, /function handleEnqueueFollowup\(\)/);
  assert.match(agentChatSource, /async function maybeDrainQueuedFollowup\(/);
  assert.match(agentChatSource, /drainingFollowupRoomId/);
  assert.match(agentChatSource, /syncComposerDockInPlace\(\)/);
});
