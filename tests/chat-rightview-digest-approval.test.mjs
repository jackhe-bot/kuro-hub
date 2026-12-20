import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  extractActiveChiefMission,
  renderSplitWorkbenchRightPaneHtml,
} from '../public/js/views/chief-mission-deck.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const AGENT_CHAT_JS = path.join(ROOT, 'public', 'js', 'views', 'agent-chat.js');
const AGENT_CHAT_CSS = path.join(ROOT, 'public', 'styles', 'agent-chat.css');

const jsSrc = fs.readFileSync(AGENT_CHAT_JS, 'utf8');
const cssSrc = fs.readFileSync(AGENT_CHAT_CSS, 'utf8');

test('agent-chat.js and chief-mission-deck.js pass node --check', () => {
  execFileSync(process.execPath, ['--check', AGENT_CHAT_JS], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public', 'js', 'views', 'chief-mission-deck.js')], {
    stdio: 'pipe',
  });
});

test('single-role group channel builds live collab mission and renders right pane instead of empty state', () => {
  const roles = [{ id: 'ops', name: '运维专员', avatar: 'ops' }];
  const messages = [
    { id: 'u1', senderType: 'user', content: '帮我查下机器负载', createdAt: '2026-12-20T10:00:00.000Z' },
    {
      id: 'a1',
      senderType: 'agent',
      roleId: 'ops',
      senderName: '运维专员',
      status: 'completed',
      thinkingText: '先检查 CPU 与内存，再检查磁盘占用',
      content: 'CPU 负载 18%，内存 42%，一切正常。',
      createdAt: '2026-12-20T10:00:05.000Z',
    },
  ];
  const mission = extractActiveChiefMission(messages, roles, null, {
    allowSingleRole: true,
    pinnedMsgId: 'a1',
    selectedRoleId: 'ops',
  });
  assert.ok(mission && mission.isChannelLiveCollab, 'single-role channel must build live collab mission');
  const html = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'ops',
    selectedMsgId: 'a1',
    messages,
  });
  assert.ok(html.includes('data-rs-msg-id="a1"'), 'right pane must render clickable target turn a1');
  assert.ok(html.includes('先检查 CPU 与内存'), 'right pane must contain the role thinking text');
});

test('pending DSH and redline approvals are exempt from mission fold and render actionable buttons in right pane', () => {
  const roles = [{ id: 'ops', name: '运维专员', avatar: 'ops' }];
  const messages = [
    { id: 'u1', senderType: 'user', content: '重启核心服务', createdAt: '2026-12-20T10:00:00.000Z' },
    {
      id: 'ap1',
      senderType: 'agent',
      roleId: 'ops',
      senderName: '运维专员',
      status: 'waiting_approval',
      content: '即将执行 systemctl restart homenet-hub，请确认。',
      approval: {
        state: 'pending',
        tool: 'dsh.exec',
        desc: '重启 homenet-hub 服务',
        digest: 'dg-001',
        scopes: ['once', 'session', 'all'],
      },
      createdAt: '2026-12-20T10:00:03.000Z',
    },
  ];
  const mission = extractActiveChiefMission(messages, roles, null, { allowSingleRole: true });
  assert.ok(mission, 'pending approval channel must build mission');
  assert.ok(!mission.foldedBatchMsgIds?.has('ap1'), 'pending DSH approval must never be hidden in foldedBatchMsgIds');
  const html = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'ops',
    selectedMsgId: 'ap1',
    messages,
  });
  assert.ok(html.includes('data-approve-btn="ap1"'), 'right pane must render approve/deny buttons');
  assert.ok(html.includes('data-approve-scope="ap1"'), 'right pane must render approval scope selector');
});

test('agent-chat.js shows full markdown by default (no destructive default digest collapse) and supports group-chat inline raw expand', () => {
  assert.ok(jsSrc.includes('const collapsedDigestMsgIds = new Set();'), 'digest collapse must be opt-in');
  assert.ok(jsSrc.includes('if (collapsedDigestMsgIds.has(m.id))'), 'default render must show full markdown instead of forced digest');
  assert.ok(jsSrc.includes('data-toggle-gc-brief-raw='), 'group-chat brief card must offer inline expand-raw button');
  assert.ok(jsSrc.includes('function toggleGcBriefRawInPlace('), 'toggleGcBriefRawInPlace helper must exist');
});

test('agent-chat.js fixes right-view subagent lockup, SSE approval statuses, approval busy lock, and Dock scope sync', () => {
  const openThinkBlock = jsSrc.slice(
    jsSrc.indexOf('function openGroupChatThinkInRightPane('),
    jsSrc.indexOf('async function handleDismissInteractionMsg(')
  );
  assert.ok(openThinkBlock.includes("activeCollabSubagentId = '';"), 'openGroupChatThinkInRightPane must clear activeCollabSubagentId');
  assert.ok(jsSrc.includes('const approveBusyMsgIds = new Set();'), 'handleApprove must guard against duplicate submissions');
  assert.ok(jsSrc.includes("const isApprovalStatusUpdate = ['waiting_approval', 'approval_required', 'denied'].includes(evStatusLower);"), 'SSE must not swallow approval status updates into thinking-only patch');
  assert.ok(jsSrc.includes('const cardScopeSel = msgId ? hostEl.querySelector(`[data-approve-scope="${escMid}"]`) : null;'), 'Composer Dock approve must respect selected card scope');
});

test('agent-chat.css fixes 961-1399px collapsed left rail, slide-over top offset, split min-width, and approval styles', () => {
  assert.ok(cssSrc.includes('.is-session-rail-collapsed .ac-pane-sessions'), 'collapsed left rail must hide cleanly at <=1399px');
  assert.ok(cssSrc.includes('top: 45px !important;'), 'slide-over drawer must sit below 44px stage header');
  assert.ok(cssSrc.includes('.ac-gc-brief-raw-btn'), 'inline group-chat raw expand button styles must exist');
  assert.ok(cssSrc.includes('.ac-mc-approval-card'), 'mission/right-pane approval card styles must exist');
});
