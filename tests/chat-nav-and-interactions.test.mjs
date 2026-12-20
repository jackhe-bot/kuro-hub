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
const APP_PATH = path.join(REPO_ROOT, 'public', 'js', 'app.js');

const agentChatSrc = fs.readFileSync(AGENT_CHAT_PATH, 'utf8');
const appSrc = fs.readFileSync(APP_PATH, 'utf8');

function sliceBlock(src, startMarker, endMarker) {
  const startIdx = src.indexOf(startMarker);
  assert.notEqual(startIdx, -1, `Missing start marker: ${startMarker}`);
  const endIdx = src.indexOf(endMarker, startIdx + startMarker.length);
  assert.notEqual(endIdx, -1, `Missing end marker: ${endMarker}`);
  return src.slice(startIdx, endIdx);
}

// ============================================================================
// 1. Syntax Verification & Core Guardrails
// ============================================================================

test('1. agent-chat.js and app.js pass node --check without syntax errors', () => {
  for (const filePath of [AGENT_CHAT_PATH, APP_PATH]) {
    assert.doesNotThrow(
      () => execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' }),
      `${path.relative(REPO_ROOT, filePath)} should pass node --check`
    );
  }
  assert.ok(!/\bisDsh\b/.test(agentChatSrc), 'agent-chat.js must not reference undeclared isDsh');
  const hardcodedImports = agentChatSrc.match(/import\s+[\s\S]*?from\s+['"][^'"]*\.js\?v=[^'"]*['"]/g) || [];
  assert.equal(hardcodedImports.length, 0, 'agent-chat.js must not carry hardcoded ?v= on static imports');
});

// ============================================================================
// 2. P0: On-Demand Room Loading & Preservation for inbox_task / archived / subagent
// ============================================================================

test('2a. ensureRoomLoaded fetches /api/agent-chat/rooms/:id, pins viewed room, and activeRoom falls back to pinnedViewedRoomById', () => {
  assert.match(agentChatSrc, /const pinnedViewedRoomById = new Map\(\);/);

  const activeRoomBlock = sliceBlock(
    agentChatSrc,
    'function activeRoom()',
    'async function ensureRoomLoaded('
  );
  assert.match(activeRoomBlock, /getSubagentById\(activeRoomId\)/);
  assert.match(activeRoomBlock, /rooms\.find\(\(r\) => r\.id === activeRoomId\)/);
  assert.match(activeRoomBlock, /pinnedViewedRoomById\.get\(activeRoomId\)/);

  const ensureBlock = sliceBlock(
    agentChatSrc,
    'async function ensureRoomLoaded(roomId)',
    'function getRoomTypeForInspector('
  );
  assert.match(ensureBlock, /apiGet\(`\/api\/agent-chat\/rooms\/\$\{encodeURIComponent\(cleanId\)\}`\)/);
  assert.match(ensureBlock, /normalizeRoomContract\(/);
  assert.match(ensureBlock, /pinnedViewedRoomById\.set\(norm\.id,\s*norm\)/);
  assert.match(ensureBlock, /upsertSubagentRoom\(norm,\s*norm\.parentRoomId\)/);
  assert.match(ensureBlock, /rooms = \[\.\.\.rooms,\s*norm\]/);

  // Deleted rooms are pruned from pinnedViewedRoomById
  const pruneBlock = sliceBlock(
    agentChatSrc,
    'function pruneDeletedRoomLocally(',
    'function broadcastChannelsSync('
  );
  assert.match(pruneBlock, /pinnedViewedRoomById\.delete\(rid\)/);
});

test('2b. fetchBootstrap, applyPendingChatNavigation, selectChannelInPlace, and onExternalChannelsSync load & preserve special rooms', () => {
  // fetchBootstrap
  const bootBlock = sliceBlock(
    agentChatSrc,
    'async function fetchBootstrap(',
    'async function fetchRoomMessages('
  );
  assert.match(bootBlock, /r\.archived \|\| isInboxBoundTaskRoom\(r\) \|\| \(activeRoomId && r\.id === activeRoomId\)/);
  assert.match(bootBlock, /Boolean\(getSubagentById\(id\)\)/);
  assert.match(bootBlock, /Boolean\(pinnedViewedRoomById\.get\(id\)\)/);
  assert.match(bootBlock, /id === CHIEF_INBOX_ROOM_ID/);
  assert.match(bootBlock, /const bootCandidates = \[pendingRoomId,\s*activeRoomId,\s*storePreferredId\]/);
  const ensureIdx = bootBlock.indexOf('await ensureRoomLoaded(candId)');
  const resolveIdx = bootBlock.indexOf('activeRoomId = resolveInitialRoomId(');
  assert.ok(ensureIdx > 0 && resolveIdx > ensureIdx, 'ensureRoomLoaded must run before resolveInitialRoomId fallback');

  // applyPendingChatNavigation
  const pendingNavBlock = sliceBlock(
    agentChatSrc,
    'async function applyPendingChatNavigation()',
    'async function fetchBootstrap('
  );
  assert.match(pendingNavBlock, /await ensureRoomLoaded\(targetPendingId\)/);
  assert.match(pendingNavBlock, /Boolean\(getSubagentById\(targetPendingId\)\)/);
  assert.match(pendingNavBlock, /Boolean\(pinnedViewedRoomById\.get\(targetPendingId\)\)/);
  assert.match(pendingNavBlock, /targetPendingId === CHIEF_INBOX_ROOM_ID/);
  assert.doesNotMatch(pendingNavBlock, /apiGet\('\/api\/agent-chat\/bootstrap'\)/, 'applyPendingChatNavigation should not clobber rooms with unparameterized bootstrap');

  // selectChannelInPlace
  const selectBlock = sliceBlock(
    agentChatSrc,
    'async function selectChannelInPlace(',
    'async function enterSubagentView('
  );
  assert.match(selectBlock, /pendingRoomId = '';/);
  assert.match(selectBlock, /await ensureRoomLoaded\(targetRoomId\)/);
  assert.match(selectBlock, /r\.archived \|\| isInboxBoundTaskRoom\(r\) \|\| \(activeRoomId && r\.id === activeRoomId\)/);

  // onExternalChannelsSync
  const extSyncBlock = sliceBlock(
    agentChatSrc,
    'const onExternalChannelsSync = (e) => {',
    'const onAssistantMessagesUpdated = (e) => {'
  );
  const preserveMatches = extSyncBlock.match(/r\.archived \|\| isInboxBoundTaskRoom\(r\) \|\| \(activeRoomId && r\.id === activeRoomId\)/g) || [];
  assert.equal(preserveMatches.length, 2, 'Both unreadSync and non-unreadSync branches must preserve archived/inbox_task/active rooms');
  assert.match(extSyncBlock, /pinnedViewedRoomById\.get\(activeRoomId\)/);
});

test('2c. app.js background summary & unread sync preserve inbox_task/archived/subagent and never clobber active chat room', () => {
  const aiSummaryBlock = sliceBlock(
    appSrc,
    'async function refreshAiSummaryQuietly(',
    'function renderSidebarChannelRowHtml('
  );
  assert.match(
    aiSummaryBlock,
    /r\.archived \|\| r\.origin === 'inbox_task' \|\| isInboxBoundTaskRoom\(r\) \|\| r\.kind === 'subagent' \|\| isSubagentRoom\(r\)/
  );
  assert.match(aiSummaryBlock, /curState\.currentView === 'agent-chat'/);
  assert.match(aiSummaryBlock, /!isRecentlyDeletedRoom\(curState\.activeChannelId\)/);
  assert.match(aiSummaryBlock, /keepCurrentChatRoom \|\| rooms\.some\(\(r\) => r\.id === curState\.activeChannelId\)/);

  const unreadBlock = sliceBlock(
    appSrc,
    'async function refreshUnreadRoomsSummary(',
    'function scheduleUnreadRoomsPoll('
  );
  assert.match(
    unreadBlock,
    /r\.archived \|\| r\.origin === 'inbox_task' \|\| isInboxBoundTaskRoom\(r\) \|\| r\.kind === 'subagent' \|\| isSubagentRoom\(r\)/
  );
});

// ============================================================================
// 3. P0/P1: SWR Hydration Clears pendingRoomId & Skips Flash on Uncached Target
// ============================================================================

test('3. SWR hydration clears pendingRoomId on cache hit and skips eager assistant render on cache miss', () => {
  const swrBlock = sliceBlock(
    agentChatSrc,
    'let skipSwrInitialChatRender = false;',
    'return () => {'
  );
  assert.match(swrBlock, /const hasCachedRoom = \(id\) =>/);
  assert.match(swrBlock, /Boolean\(getSubagentById\(id\)\)/);
  assert.match(swrBlock, /Boolean\(pinnedViewedRoomById\.get\(id\)\)/);
  assert.match(swrBlock, /id === CHIEF_INBOX_ROOM_ID/);

  // Hit branch immediately clears pendingRoomId
  assert.match(
    swrBlock,
    /if \(hasCachedRoom\(pendingRoomId\)\) \{\s*activeRoomId = pendingRoomId;\s*pendingRoomId = '';/
  );
  // Miss branch skips SWR initial render
  assert.match(swrBlock, /else if \(pageMode === 'chat'\) \{\s*skipSwrInitialChatRender = true;/);
  // Chat boot branch checks !skipSwrInitialChatRender before rendering SWR
  assert.match(swrBlock, /if \(cachedBoot && !skipSwrInitialChatRender\)/);
});

// ============================================================================
// 4. P1: abortInflightRoomMessagesFetch Race Reset & /subagents + /todos Guards
// ============================================================================

test('4. abortInflightRoomMessagesFetch resets fetch lock/queue synchronously and runs before mySeq increment', () => {
  const abortBlock = sliceBlock(
    agentChatSrc,
    'function abortInflightRoomMessagesFetch()',
    'export function renderHashLabel('
  );
  assert.match(abortBlock, /roomMsgsFetchSeq \+= 1;/);
  assert.match(abortBlock, /fetchingRoomMsgs = false;/);
  assert.match(abortBlock, /refetchRoomMsgsQueued = null;/);
  assert.match(abortBlock, /roomMsgsInflightPromise = null;/);
  assert.match(abortBlock, /roomMsgsInflightRoomId = '';/);

  const fetchBlock = sliceBlock(
    agentChatSrc,
    'async function fetchRoomMessages(',
    'function normalizeServerSkill('
  );
  const reqRoomIdx = fetchBlock.indexOf('const reqRoomId = targetRoomId;');
  const abortCallIdx = fetchBlock.indexOf('abortInflightRoomMessagesFetch();', reqRoomIdx);
  const mySeqIdx = fetchBlock.indexOf('const mySeq = ++roomMsgsFetchSeq;', reqRoomIdx);
  assert.ok(
    reqRoomIdx > 0 && abortCallIdx > reqRoomIdx && mySeqIdx > abortCallIdx,
    'abortInflightRoomMessagesFetch() must execute before const mySeq = ++roomMsgsFetchSeq'
  );

  // /subagents & /todos callbacks check targetRoomId !== activeRoomId instead of mySeq !== roomMsgsFetchSeq
  const subagentsBlock = sliceBlock(fetchBlock, '/subagents`, { signal })', '.catch(() => {});');
  assert.match(subagentsBlock, /if \(destroyed \|\| targetRoomId !== activeRoomId \|\| !Array\.isArray\(sRes\?\.subagents\)\) return;/);
  assert.doesNotMatch(subagentsBlock, /mySeq !== roomMsgsFetchSeq/);

  const todosBlock = sliceBlock(fetchBlock, '/todos`, { signal })', '.catch(() => {});');
  assert.match(todosBlock, /if \(destroyed \|\| targetRoomId !== activeRoomId \|\| !Array\.isArray\(tRes\?\.todos\)\) return;/);
  assert.doesNotMatch(todosBlock, /mySeq === roomMsgsFetchSeq/);
});

// ============================================================================
// 5. P1/P2: Outline Default Collapsed, Non-Destructive Queue Drain & Entry Consistency
// ============================================================================

test('5a. Outline rail defaults to collapsed and persists explicit expand/collapse state', () => {
  const outlineInitBlock = sliceBlock(
    agentChatSrc,
    'let drainingFollowupRoomId =',
    'let activeOutlineMsgId ='
  );
  assert.match(outlineInitBlock, /let outlineRailCollapsed = true;/);
  assert.match(outlineInitBlock, /localStorage\.getItem\('kuro_ac_outline_collapsed'\) !== '0'/);
});

test('5b. maybeDrainQueuedFollowup uses handleSend({ overrideText, preserveComposer: true }) without clobbering user draft', () => {
  const drainBlock = sliceBlock(
    agentChatSrc,
    'async function maybeDrainQueuedFollowup(',
    'function syncComposerUiInPlace()'
  );
  assert.match(drainBlock, /await handleSend\(\{\s*overrideText:\s*nextItem\.text,\s*preserveComposer:\s*true\s*\}\);/);
  assert.doesNotMatch(drainBlock, /composerEl\.textContent\s*=/, 'maybeDrainQueuedFollowup must not overwrite #acComposer textContent');
  assert.doesNotMatch(drainBlock, /composerText\s*=/, 'maybeDrainQueuedFollowup must not overwrite composerText');
  assert.doesNotMatch(drainBlock, /composerHtml\s*=/, 'maybeDrainQueuedFollowup must not overwrite composerHtml');

  const handleSendBlock = sliceBlock(
    agentChatSrc,
    'async function handleSend(',
    'async function handleToggleRoomMember('
  );
  assert.match(handleSendBlock, /const overrideText = typeof sendOpts\.overrideText === 'string'/);
  assert.match(handleSendBlock, /const preserveComposer = Boolean\(sendOpts\.preserveComposer \|\| hasOverride\)/);
  assert.match(handleSendBlock, /if \(!preserveComposer\) \{\s*composerText = '';/);
  assert.match(handleSendBlock, /if \(!preserveComposer\) \{\s*composerText = rawText;/);
});

test('5c. returnToParentRoom, data-jump-session-room, Notification.onclick, and app.js entry points stay consistent', () => {
  // returnToParentRoom handles CHIEF_INBOX_ROOM_ID -> agent-inbox & ensureRoomLoaded
  const returnBlock = sliceBlock(
    agentChatSrc,
    'async function returnToParentRoom()',
    'async function applyPendingChatNavigation()'
  );
  assert.match(returnBlock, /if \(targetParentId === CHIEF_INBOX_ROOM_ID\)/);
  assert.match(returnBlock, /navigate\('agent-inbox'\)/);
  assert.match(returnBlock, /await ensureRoomLoaded\(targetParentId\)/);

  // data-jump-session-room includes includeInboxTasks=1 and ensureRoomLoaded
  const jumpBlock = sliceBlock(
    agentChatSrc,
    'const onHostSessionJumpClick = async (e) => {',
    'const onHostLightboxClick = (e) => {'
  );
  assert.match(jumpBlock, /includeArchived=1&includeSubagents=1&includeInboxTasks=1/);
  assert.match(jumpBlock, /await ensureRoomLoaded\(targetRoomId\)/);

  // Notification.onclick routes subagents via enterSubagentView
  const notifBlock = sliceBlock(
    agentChatSrc,
    'n.onclick = () => {',
    'let sessionPopTab ='
  );
  assert.match(notifBlock, /if \(isSubagentRoom\(targetRoom\)\)/);
  assert.match(notifBlock, /enterSubagentView\(targetRoom\.id/);

  // app.js floating drawer "在完整对话中打开" passes explicitSession: true
  const drawerOpenBlock = sliceBlock(
    appSrc,
    "document.getElementById('adBtnOpenInChat')?.addEventListener('click'",
    "const adFileInput = document.getElementById('adFileInput');"
  );
  assert.match(drawerOpenBlock, /handleSelectChannelFromShell\(ASSISTANT_ROOM_ID,/);
  assert.match(drawerOpenBlock, /explicitSession:\s*true/);

  // app.js #navChatAssistantMain & handleSelectChannelFromShell resolve preferred active assistant session
  const shellSelectBlock = sliceBlock(
    appSrc,
    'const LAST_ASSISTANT_SESSION_STORAGE_KEY =',
    '/* ============================================================================'
  );
  assert.match(shellSelectBlock, /kuro_ac_last_assistant_session_id/);
  assert.match(shellSelectBlock, /const preferredAsstId = resolvePreferredAssistantSessionId\(cur\)/);

  const navAsstBlock = sliceBlock(
    appSrc,
    "document.getElementById('navChatAssistantMain')?.addEventListener('click'",
    "document.getElementById('navChatInbox')?.addEventListener('click'"
  );
  assert.match(navAsstBlock, /const targetRoomId = resolvePreferredAssistantSessionId\(curState\);/);
});
