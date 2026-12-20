import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const AGENT_CHAT_JS = path.join(ROOT, 'public', 'js', 'views', 'agent-chat.js');
const AGENT_CHAT_CSS = path.join(ROOT, 'public', 'styles', 'agent-chat.css');

const jsSrc = fs.readFileSync(AGENT_CHAT_JS, 'utf8');
const cssSrc = fs.readFileSync(AGENT_CHAT_CSS, 'utf8');

function sliceBlock(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `Missing start marker: ${startMarker}`);
  const e = endMarker ? src.indexOf(endMarker, s + startMarker.length) : src.length;
  assert.ok(e > s, `Missing end marker: ${endMarker}`);
  return src.slice(s, e);
}

test('agent-chat.js syntax check passes after session-switch transition additions', () => {
  execFileSync(process.execPath, ['--check', AGENT_CHAT_JS], { stdio: 'pipe' });
});

test('selectChannelInPlace renders loading skeleton / warm cache immediately before awaiting fetchRoomMessages', () => {
  const block = sliceBlock(jsSrc, 'async function selectChannelInPlace(', 'async function enterSubagentView(');
  const idxCachePrev = block.indexOf('cacheRoomMessagesSnapshot(prevRoomId, messages)');
  const idxLoadingFlag = block.indexOf('roomMessagesLoading = !hasWarmCache;');
  const idxImmediateRender = block.indexOf('render({ preserveFocus: false, scrollBottom: hasWarmCache ? shouldScrollToEnd : false });');
  const idxFetchMsgs = block.indexOf('await fetchRoomMessages(');

  assert.ok(idxCachePrev > 0, 'selectChannelInPlace must cache previous room messages before switching');
  assert.ok(idxLoadingFlag > idxCachePrev, 'selectChannelInPlace must set roomMessagesLoading based on SWR cache hit');
  assert.ok(idxImmediateRender > idxLoadingFlag, 'selectChannelInPlace must render skeleton or warm cache synchronously');
  assert.ok(idxFetchMsgs > idxImmediateRender, 'immediate transition render must occur BEFORE awaiting fetchRoomMessages');
  assert.match(block, /setStageLoadingBarActive\(true\)/, 'ensureRoomLoaded path must immediately activate stage loading bar');
});

test('applyPendingChatNavigation renders loading skeleton / warm cache immediately before awaiting fetchRoomMessages', () => {
  const block = sliceBlock(jsSrc, 'async function applyPendingChatNavigation()', 'async function fetchBootstrap(');
  assert.ok(block.includes('roomMessagesLoading = !hasPendingWarmCache;'), 'applyPendingChatNavigation must set roomMessagesLoading');
  const idxImmediateRender = block.indexOf('render({ preserveFocus: false, scrollBottom: !roomMessagesLoading && !targetJumpId });');
  const idxFetchMsgs = block.indexOf('await fetchRoomMessages(');
  assert.ok(idxImmediateRender > 0 && idxFetchMsgs > idxImmediateRender, 'applyPendingChatNavigation must render transition state before fetchRoomMessages');
});

test('fetchRoomMessages writes SWR cache and clears loading state cleanly on success, error, and finally', () => {
  const block = sliceBlock(jsSrc, 'async function fetchRoomMessages(', 'function normalizeServerSkill(');
  assert.ok(block.includes('cacheRoomMessagesSnapshot(reqRoomId, nextMsgs);'), 'fetchRoomMessages must populate SWR messagesByRoom cache');
  assert.ok(block.includes('roomMessagesLoading = false;'), 'fetchRoomMessages must clear roomMessagesLoading');
  assert.ok(block.includes('roomRevalidating = false;'), 'fetchRoomMessages must clear roomRevalidating');
  assert.ok(block.includes('setStageLoadingBarActive(false);'), 'fetchRoomMessages must hide stage loading bar on settle');
  assert.ok(block.includes('wasSkeletonLoading'), 'fetchRoomMessages catch path must recover from skeleton state on error');
});

test('computeStreamSignature includes loading bit so empty-room load always transitions out of skeleton', () => {
  const block = sliceBlock(jsSrc, 'function computeStreamSignature(', 'function addReplyQuoteInPlace(');
  assert.ok(block.includes('#load=${loadBit}'), 'computeStreamSignature must include #load=${loadBit}');
});

test('streamInnerHtml renders skeleton while roomMessagesLoading and preserves roomSwapAnimPending until real messages land', () => {
  const idxSkelFn = jsSrc.indexOf('const renderRoomLoadingSkeletonHtml = (targetRoom) =>');
  const idxIsLoading = jsSrc.indexOf('const isRoomLoadingNow = Boolean(roomMessagesLoading');
  const idxStreamInit = jsSrc.indexOf('let streamInnerHtml = skipStream');
  const idxSkelBranch = jsSrc.indexOf('? renderRoomLoadingSkeletonHtml(room)', idxStreamInit);
  const idxInboxEmptyBranch = jsSrc.indexOf("? renderInboxEmptyCardHtml('all')", idxStreamInit);
  assert.ok(idxSkelFn > 0, 'renderRoomLoadingSkeletonHtml helper must exist');
  assert.ok(idxIsLoading > idxSkelFn, 'isRoomLoadingNow guard must be computed');
  assert.ok(idxSkelBranch > idxStreamInit && idxSkelBranch < idxInboxEmptyBranch, 'loading skeleton must take priority over empty-state cards');

  const swapBlock = sliceBlock(
    jsSrc,
    'const streamAnimCls = !isRoomLoadingNow && roomSwapAnimPending',
    'const showSessionRail ='
  );
  assert.ok(swapBlock.includes('if (!isRoomLoadingNow) {\n      roomSwapAnimPending = false;\n    }'), 'roomSwapAnimPending must not be consumed while still showing skeleton');

  const inPlaceBlock = sliceBlock(jsSrc, 'function updateChatStageInPlace(', '// 2. Update subagent breadcrumb');
  assert.ok(inPlaceBlock.includes('triggerStreamSwapAnimation(streamEl)'), 'updateChatStageInPlace must replay entrance swap animation when skeleton transitions to messages');
});

test('all session-switch skeleton & progress bar CSS classes exist and respect reduced-motion', () => {
  const requiredClasses = [
    '.ac-stage-loading-bar',
    '.ac-stage-loading-bar.is-active',
    '.ac-stage-loading-track',
    '.ac-stream.is-room-exiting',
    '.ac-stream.is-room-loading',
    '.ac-stream-skeleton',
    '.ac-skel-row',
    '.ac-skel-avatar',
    '.ac-skel-body',
    '.ac-skel-meta',
    '.ac-skel-pill',
    '.ac-skel-bubble',
    '.ac-skel-line',
    '.ac-skel-code-block',
    '.ac-skel-status-chip',
    '.ac-skel-status-dot',
  ];
  for (const cls of requiredClasses) {
    assert.ok(cssSrc.includes(cls), `Missing CSS selector in agent-chat.css: ${cls}`);
  }
  assert.ok(cssSrc.includes('[data-theme="dark"] .ac-stream-skeleton'), 'Dark theme skeleton styling must exist');
  assert.ok(cssSrc.includes('@keyframes acStageLoadingSweep'), 'Top loading bar keyframe must exist');
  assert.ok(cssSrc.includes('@keyframes acSkelShimmerSweep'), 'Skeleton shimmer keyframe must exist');
  assert.ok(cssSrc.includes('.ac-stage-loading-track,') && cssSrc.includes('prefers-reduced-motion: reduce'), 'Reduced motion fallback must cover new animations');
});
