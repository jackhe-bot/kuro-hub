import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const AGENT_CHAT_JS = path.join(ROOT, 'public/js/views/agent-chat.js');
const APP_JS = path.join(ROOT, 'public/js/app.js');
const INBOX_JS = path.join(ROOT, 'public/js/views/inbox.js');

const agentChatSrc = fs.readFileSync(AGENT_CHAT_JS, 'utf8');
const appSrc = fs.readFileSync(APP_JS, 'utf8');
const inboxSrc = fs.readFileSync(INBOX_JS, 'utf8');

function sliceBlock(src, startMarker, endMarker) {
  const startIdx = src.indexOf(startMarker);
  assert.notEqual(startIdx, -1, `Missing start marker: ${startMarker}`);
  const endIdx = src.indexOf(endMarker, startIdx + startMarker.length);
  assert.notEqual(endIdx, -1, `Missing end marker: ${endMarker}`);
  return src.slice(startIdx, endIdx);
}

// ============================================================================
// 1. Syntax Verification (`node --check`)
// ============================================================================

test('modified frontend modules pass `node --check` without syntax errors', () => {
  for (const filePath of [AGENT_CHAT_JS, APP_JS, INBOX_JS]) {
    assert.doesNotThrow(
      () => execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' }),
      `Expected valid JS syntax for ${path.relative(ROOT, filePath)}`
    );
  }
});

// ============================================================================
// 2. Schedule Form `autoArchiveWhenClear` Full Lifecycle Contract
// ============================================================================

test('agent-chat.js wires autoArchiveWhenClear across draft, modal DOM, DOM sync, submit payload, and edit backfill', () => {
  const defaultDraftBlock = sliceBlock(
    agentChatSrc,
    'function createDefaultSchedDraft()',
    'let schedFormDraft = createDefaultSchedDraft();'
  );
  assert.match(defaultDraftBlock, /autoArchiveWhenClear:\s*true/);

  const modalNotifyBlock = sliceBlock(
    agentChatSrc,
    "curEng !== 'dsh'",
    'for="acSchedGoal"'
  );
  assert.match(modalNotifyBlock, /id="acSchedAutoArchiveWhenClear"/);
  assert.match(modalNotifyBlock, /schedFormDraft\.autoArchiveWhenClear !== false \? 'checked' : ''/);
  assert.match(modalNotifyBlock, /执行完无待处理项时自动归档/);

  const syncDomBlock = sliceBlock(
    agentChatSrc,
    'function syncSchedDraftFromDom(',
    'function emitSchedulesUnreadCount('
  );
  assert.match(syncDomBlock, /querySelector\('#acSchedAutoArchiveWhenClear'\)/);
  assert.match(syncDomBlock, /schedFormDraft\.autoArchiveWhenClear\s*=\s*Boolean\(/);

  const submitBlock = sliceBlock(
    agentChatSrc,
    'async function handleSubmitScheduleForm()',
    "const res = await apiPost('/api/agent-chat/schedules', payload);"
  );
  assert.match(submitBlock, /autoArchiveWhenClear:\s*schedFormDraft\.autoArchiveWhenClear !== false/);

  const editBackfillBlock = sliceBlock(
    agentChatSrc,
    "hostEl.querySelectorAll('[data-sched-edit]')",
    'openScheduleFormModal();'
  );
  assert.match(editBackfillBlock, /autoArchiveWhenClear:\s*item\.autoArchiveWhenClear !== false/);

  const resultCardBlock = sliceBlock(
    agentChatSrc,
    "run.outcome === 'issue_found'",
    'data-sched-res-restore='
  );
  assert.match(resultCardBlock, /run\.outcome === 'silent_ok'/);
  assert.match(resultCardBlock, /🔇 无待处理 · 已自动归档/);

  const restoreBtnBlock = sliceBlock(
    agentChatSrc,
    'data-sched-res-restore=',
    '</div>\n                          </div>'
  );
  assert.match(restoreBtnBlock, /↩ 放回待处理/);
});

// ============================================================================
// 3. Silent Auto-Archive Anti-Disturbance & Room Edge-Case Guards
// ============================================================================

test('agent-chat.js suppresses completion alerts/unread/chime for archived or scheduleAutoArchived/silentOk runs', () => {
  const completionBlock = sliceBlock(
    agentChatSrc,
    'function handleSessionCompletionSignal(',
    'let sessionPopTab ='
  );
  const earlyGuardIdx = completionBlock.indexOf('if (isSilentScheduleAutoArchived)');
  const unreadPatchIdx = completionBlock.indexOf('unreadCount:');
  const bannerIdx = completionBlock.indexOf('showSessionCompletionBanner(');
  const chimeIdx = completionBlock.indexOf('playSoftCompletionChime(');

  assert.ok(earlyGuardIdx > 0, 'Expected early guard for silent/archived schedule completion');
  assert.ok(earlyGuardIdx < unreadPatchIdx, 'Early guard must execute before incrementing unreadCount');
  assert.ok(earlyGuardIdx < bannerIdx, 'Early guard must execute before showing completion banner');
  assert.ok(earlyGuardIdx < chimeIdx, 'Early guard must execute before playing completion chime');
  assert.match(completionBlock, /preTargetRoom\?\.archived/);
  assert.match(completionBlock, /scheduleAutoArchived/);
  assert.match(completionBlock, /silentOk/);
  assert.match(completionBlock, /runningAlertSessionIds\.delete\(roomId\)/);
  assert.match(completionBlock, /completedAlertSessionIds\.delete\(roomId\)/);

  const callerBlock = sliceBlock(
    agentChatSrc,
    'const evSilentAutoArchived = Boolean(',
    'fetchSessionsForCurrentGroup({ silent: true });'
  );
  assert.match(callerBlock, /ev\.scheduleAutoArchived/);
  assert.match(callerBlock, /ev\.silentOk/);
  assert.match(callerBlock, /handleSessionCompletionSignal\(/);
  assert.match(callerBlock, /scheduleAutoArchived:\s*evSilentAutoArchived/);
});

test('agent-chat.js room_updated cleans alerts on archive and updates activeRoom archived banner', () => {
  const roomUpdatedBlock = sliceBlock(
    agentChatSrc,
    "if (ev.type === 'room_updated' && ev.roomId)",
    "if (ev.type === 'message_created' && ev.roomId)"
  );
  assert.match(roomUpdatedBlock, /if \(nextArchivedVal\)/);
  assert.match(roomUpdatedBlock, /completedAlertSessionIds\.delete\(evRoomId\)/);
  assert.match(roomUpdatedBlock, /runningAlertSessionIds\.delete\(evRoomId\)/);
  assert.match(roomUpdatedBlock, /evRoomId === activeRoomId && pageMode === 'chat'/);
  assert.match(roomUpdatedBlock, /render\(\{ preserveFocus: true \}\)/);
  assert.match(roomUpdatedBlock, /#acArchivedBanner/);
});

test('agent-chat.js findFollowupRoomForScheduleRun skips archived explicitRoomId rooms', () => {
  const followupBlock = sliceBlock(
    agentChatSrc,
    'function findFollowupRoomForScheduleRun(',
    'const legacyMatch = rooms.find('
  );
  assert.match(followupBlock, /if \(byId && !byId\.archived\) return byId;/);
  assert.match(followupBlock, /if \(byId && byId\.archived\) return null;/);
});

test('agent-chat.js handles schedules_changed silently in chat mode for autoArchived/silent_ok events', () => {
  const chatModeSseBlock = sliceBlock(
    agentChatSrc,
    "if (pageMode !== 'chat') return;\n\n    if (ev.type === 'schedules_changed')",
    "if (ev.type === 'vault_request_created')"
  );
  assert.match(chatModeSseBlock, /ev\.autoArchived \|\| ev\.outcome === 'silent_ok'/);
  assert.match(chatModeSseBlock, /emitSchedulesUnreadCount\(ev\.unreadResultsCount\)/);
  assert.match(chatModeSseBlock, /fetchSessionsForCurrentGroup\(\{ silent: true \}\)/);
  assert.doesNotMatch(chatModeSseBlock, /showSessionCompletionBanner|playSoftCompletionChime|toast\(/);
});

// ============================================================================
// 4. App & Inbox SSE Subscriptions and Unread Suppression
// ============================================================================

test('app.js subscribes to inbox_updated, refreshes notifications, and suppresses unread on silent auto-archived messages', () => {
  const domainEventsBlock = sliceBlock(
    appSrc,
    'const AGENT_CHAT_SSE_DOMAIN_EVENTS = [',
    '];'
  );
  assert.match(domainEventsBlock, /'inbox_updated'/);
  assert.match(domainEventsBlock, /'schedules_changed'/);

  const msgTerminalBlock = sliceBlock(
    appSrc,
    "(evType === 'message_updated' && isTerminalMsgStatus)",
    "else if (evType === 'rooms_changed' || evType === 'message_deleted')"
  );
  assert.match(msgTerminalBlock, /payload\.scheduleAutoArchived/);
  assert.match(msgTerminalBlock, /payload\.silentOk/);
  assert.match(msgTerminalBlock, /payload\.meta\?\.scheduleAutoArchived/);
  assert.match(msgTerminalBlock, /!isScheduleSilentAutoArchived/);

  const notifRefreshBlock = sliceBlock(
    appSrc,
    '// 1b. Assistant Notification Center refresh',
    '// 1c. Scheduled tasks unread results'
  );
  assert.match(notifRefreshBlock, /evType === 'inbox_updated'/);
  assert.match(notifRefreshBlock, /scheduleDebouncedNotifRefresh\(\)/);
});

test('inbox.js subscribes SSE_REFRESH_EVENTS to inbox_updated and schedules_changed', () => {
  const sseRefreshBlock = sliceBlock(
    inboxSrc,
    'const SSE_REFRESH_EVENTS = new Set([',
    ']);'
  );
  assert.match(sseRefreshBlock, /'inbox_updated'/);
  assert.match(sseRefreshBlock, /'schedules_changed'/);
});
