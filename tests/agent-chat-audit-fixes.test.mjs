import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AGENT_CHAT_PATH = path.join(REPO_ROOT, 'public', 'js', 'views', 'agent-chat.js');
const agentChatSource = fs.readFileSync(AGENT_CHAT_PATH, 'utf8');

// Minimal browser globals so agent-chat.js ESM module can be imported directly in Node.js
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
const agentChatMod = await import('../public/js/views/agent-chat.js');
const {
  renderMarkdownLite,
  renderInlineMarkdown,
  splitMarkdownTableRow,
  parseScheduleResultSeedMessage,
  renderScheduleResultSeedCardHtml,
} = agentChatMod;

// ============================================================================
// 1. Clean Top-Level Imports + Defensive Singleton State Guard
// ============================================================================

test('1. No hardcoded ?v= suffixes on JS imports & singleton guards initialized', () => {
  const staticImports = agentChatSource.match(/^import[\s\S]*?from\s+['"][^'"]+['"];/gm) || [];
  assert.ok(staticImports.length >= 10, 'Expected top-level static imports');
  for (const stmt of staticImports) {
    assert.ok(
      !/\.js\?v=/.test(stmt),
      `Static JS import must not carry hardcoded ?v= suffix: ${stmt}`
    );
  }
  const hardcodedDynamicJsImports = agentChatSource.match(/import\(\s*['"][^'"]*\.js\?v=[^'"]*['"]\s*\)/g) || [];
  assert.equal(hardcodedDynamicJsImports.length, 0, 'Dynamic JS imports must not hardcode ?v=');

  assert.ok(globalThis.__AC_HUB_SWR_CACHE__, '__AC_HUB_SWR_CACHE__ singleton should be set on globalThis');
  assert.ok(
    globalThis.__AC_HUB_SWR_CACHE__.messagesByRoom instanceof Map,
    '__AC_HUB_SWR_CACHE__.messagesByRoom should be a Map'
  );
  assert.ok(
    globalThis.__AC_PENDING_OPTIMISTIC__ instanceof Map,
    '__AC_PENDING_OPTIMISTIC__ singleton should be a Map on globalThis'
  );
});

// ============================================================================
// 2. P0-1 & P1-2: Scheduled Task Modal Fixes (Zero isDsh, Dead Listeners Removed)
// ============================================================================

test('2a. Zero references to undeclared isDsh & openScheduleFormModal builds HTML cleanly for local and dsh', () => {
  assert.ok(!/\bisDsh\b/.test(agentChatSource), 'agent-chat.js must not reference undeclared isDsh');

  const fnStart = agentChatSource.indexOf('function openScheduleFormModal()');
  assert.ok(fnStart > 0, 'openScheduleFormModal should exist');
  const fnEnd = agentChatSource.indexOf('function renderScheduleResultsWorkbench', fnStart);
  assert.ok(fnEnd > fnStart, 'openScheduleFormModal end marker found');
  const modalCode = agentChatSource.slice(fnStart, fnEnd);

  // Wrapped in try/catch with console.error + toast
  assert.match(modalCode, /try\s*\{/);
  assert.match(modalCode, /catch\s*\(err\)\s*\{[\s\S]*?console\.error\(\s*'\[agent-chat\] openScheduleFormModal failed:'/);
  assert.match(modalCode, /toast\(\s*'打开定时任务表单失败：'/);

  // Form validation fix: novalidate on #acSchedForm and NO required on #acSchedGoal
  assert.match(modalCode, /<form id="acSchedForm"[^>]*\bnovalidate\b/);
  const goalTagMatch = modalCode.match(/<textarea[^>]*id="acSchedGoal"[^>]*>/);
  assert.ok(goalTagMatch, '#acSchedGoal textarea should exist');
  assert.ok(!/\brequired\b/.test(goalTagMatch[0]), '#acSchedGoal must not have native required attribute');

  // Single scroll container .ac-sched-modal-body + consistent width min(780px, 94vw), no max-height:78vh
  assert.match(modalCode, /class="ac-sched-modal-body"/);
  assert.match(modalCode, /min\(780px,\s*94vw\)/);
  assert.ok(!/max-height:78vh/.test(modalCode), 'Redundant max-height:78vh inline style should be removed');

  // Backdrop mousedown tracking & Esc priority over unified-select and model picker
  assert.match(modalCode, /let backdropMouseDown = false;/);
  assert.match(modalCode, /backdrop\.addEventListener\('mousedown'/);
  assert.match(modalCode, /if \(e\.target === backdrop && backdropMouseDown\) close\(\)/);
  assert.match(modalCode, /\.unified-select-menu/);
  assert.match(modalCode, /\.us-panel\.open/);
  assert.match(modalCode, /\.ac-mp-pop/);

  // Execute buildFormHtml body directly in both local and dsh modes to guarantee zero ReferenceError
  const buildStart = modalCode.indexOf('const buildFormHtml = () => {');
  const buildEnd = modalCode.indexOf('const modalTitle =', buildStart);
  assert.ok(buildStart > 0 && buildEnd > buildStart, 'buildFormHtml body located');
  const buildSrc = modalCode.slice(buildStart, buildEnd);

  const runBuild = (draft) => {
    const runner = new Function(
      'schedFormDraft',
      'roles',
      'isDshLive',
      'SCHED_TEMPLATES',
      'AC_ICONS',
      'WEEKDAY_LABELS',
      'SCHED_MODEL_SPECIAL_OPTS',
      'schedFormMode',
      'schedFormEditingId',
      'schedFormBusy',
      'schedRunningKey',
      'esc',
      'tomorrowShanghaiYmd',
      'resolveRoleAvatarUrl',
      'roleBadgeText',
      'renderUnifiedModelTriggerHtml',
      `${buildSrc}\nreturn buildFormHtml();`
    );
    return runner(
      draft,
      [{ id: 'chief', name: '小黑', title: '群管家' }],
      false,
      [{ id: 'tpl1', label: '晨检' }],
      { home: '<svg></svg>' },
      ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
      [],
      'edit',
      'sched_1',
      false,
      '',
      (s) => String(s ?? ''),
      () => '2026-12-15',
      () => '',
      () => '小',
      () => '<input id="acSchedModel" />'
    );
  };

  const localHtml = runBuild({
    engine: 'local',
    name: '本地巡检',
    goal: '检查节点状态',
    scheduleType: 'daily',
    time: '09:00',
    roleId: 'chief',
    notifyPolicy: 'only_on_issue',
    alertEmail: 'ops@example.com',
    enabled: true,
  });
  assert.match(localHtml, /id="acSchedNotifyPolicy"/, 'Local schedule form should render notify policy');
  assert.match(localHtml, /id="acSchedAlertEmail"/, 'Local schedule form should render alert email');
  assert.match(localHtml, /id="acSchedRoleId"/, 'Local schedule form should render role selector');

  const dshHtml = runBuild({
    engine: 'dsh',
    name: 'DSH 汇总',
    goal: '汇总任务',
    freq: 'daily',
    kind: 'custom',
    time: '08:30',
    enabled: true,
  });
  assert.ok(!/id="acSchedNotifyPolicy"/.test(dshHtml), 'DSH schedule form should omit local notify policy');
  assert.match(dshHtml, /id="acSchedKind"/, 'DSH schedule form should render kind selector');
});

test('2b. Dead [data-sched-engine] & legacy inline schedule form listeners removed; real actions intact', () => {
  assert.ok(
    !/hostEl\.querySelectorAll\(\s*['"]\[data-sched-engine\]['"]\s*\)/.test(agentChatSource),
    'Dead [data-sched-engine] hijacking listener must be removed'
  );
  assert.ok(!/#acBtnSchedCancelTop/.test(agentChatSource), 'Dead #acBtnSchedCancelTop binding must be removed');
  assert.ok(!/#acBtnSchedCancelBottom/.test(agentChatSource), 'Dead #acBtnSchedCancelBottom binding must be removed');
  assert.ok(
    !/const schedFormEl = hostEl\.querySelector\('#acSchedForm'\)/.test(agentChatSource),
    'Dead inline #acSchedForm binding in hostEl must be removed'
  );

  // Active schedule list bindings must remain
  for (const sel of [
    '#acBtnSchedToggleForm',
    '#acBtnSchedEmptyNew',
    '[data-sched-run]',
    '[data-sched-toggle]',
    '[data-sched-runs]',
    '[data-sched-edit]',
    '[data-sched-del-ask]',
    '[data-sched-del-confirm]',
  ]) {
    assert.ok(agentChatSource.includes(sel), `Active schedule selector ${sel} must remain`);
  }

  // [data-sched-edit] fallback & warn toast
  assert.match(
    agentChatSource,
    /items\.find\(\(x\) => x\.id === id && x\.engine === eng\) \|\| items\.find\(\(x\) => x\.id === id\)/
  );
  assert.match(agentChatSource, /toast\('未找到对应的定时任务，请刷新列表重试', 'warn'\)/);

  // handleSubmitScheduleForm should not call render({ preserveFocus: false }) mid-submit
  const submitStart = agentChatSource.indexOf('async function handleSubmitScheduleForm()');
  const submitEnd = agentChatSource.indexOf('async function handleToggleSchedule', submitStart);
  const submitCode = agentChatSource.slice(submitStart, submitEnd);
  assert.ok(
    !/render\(\{\s*preserveFocus:\s*false\s*\}\)/.test(submitCode),
    'handleSubmitScheduleForm must not call redundant render({ preserveFocus: false }) while modal is submitting'
  );
});

// ============================================================================
// 3. P1-5: renderMarkdownLite 6 Edge Cases + Inline Code Bold Regression
// ============================================================================

test('3. renderMarkdownLite handles all 6 edge cases plus inline-code bold preservation', () => {
  // 1) H5 & H6 headers
  const headingHtml = renderMarkdownLite('##### Level Five\n###### Level Six');
  assert.match(headingHtml, /<h6 class="ac-md-h ac-md-h5">Level Five<\/h6>/);
  assert.match(headingHtml, /<h6 class="ac-md-h ac-md-h6">Level Six<\/h6>/);

  // 2) Line-based fenced code blocks: nested 4-backtick fence, ~~~ tilde fence, and inline ``` in prose
  const nestedFenceMd = [
    'Use ```inline``` safely in prose.',
    '',
    '````markdown',
    '```js',
    'const x = 1;',
    '```',
    '````',
    '',
    '~~~python',
    'print("hi")',
    '~~~',
  ].join('\n');
  const fenceHtml = renderMarkdownLite(nestedFenceMd);
  assert.equal((fenceHtml.match(/<div class="ac-code-block">/g) || []).length, 2, 'Exactly 2 fenced code blocks');
  assert.match(fenceHtml, /<span class="mono">markdown<\/span>/);
  assert.match(fenceHtml, /```js\nconst x = 1;\n```/);
  assert.match(fenceHtml, /<span class="mono">python<\/span>/);
  assert.match(fenceHtml, /print\(&quot;hi&quot;\)|print\("hi"\)/);

  // 3) GFM table cell splitter with escaped \| and pipe inside backticks
  const cells = splitMarkdownTableRow('| A \\| B | `a | b` | C |');
  assert.deepEqual(cells, ['A | B', '`a | b`', 'C']);

  const tableMd = [
    '| 表达式 | 说明 | 备注 |',
    '| --- | --- | --- |',
    '| `a | b` | A \\| B | 第一行<br>第二行<br/>第三行<br />第四行 |',
    '| `<br>` | 保留字面量 | OK |',
  ].join('\n');
  const tableHtml = renderMarkdownLite(tableMd);
  // 3) & 4) Escaped pipe + backtick pipe + <br> rendered as actual <br>, while `<br>` inside code stays escaped
  assert.match(tableHtml, /<code class="ac-inline-code">a \| b<\/code>/);
  assert.match(tableHtml, /<td[^>]*>A \| B<\/td>/);
  assert.match(tableHtml, /第一行<br>第二行<br>第三行<br>第四行/);
  assert.match(tableHtml, /<code class="ac-inline-code">&lt;br&gt;<\/code>/);

  // 5) Nested lists & <ol start="N"> preservation
  const nestedListMd = [
    '1. First step',
    '   - Sub bullet A',
    '   - Sub bullet B',
    '     1. Deep item',
    '2. Second step',
    '',
    '5. Resumed at five',
    '6. Six',
  ].join('\n');
  const listHtml = renderMarkdownLite(nestedListMd);
  assert.match(
    listHtml,
    /<ol class="ac-md-ol"><li>First step<ul class="ac-md-ul"><li>Sub bullet A<\/li><li>Sub bullet B<ol class="ac-md-ol"><li>Deep item<\/li><\/ol><\/li><\/ul><\/li><li>Second step<\/li><\/ol>/
  );
  assert.match(listHtml, /<ol class="ac-md-ol" start="5"><li>Resumed at five<\/li><li>Six<\/li><\/ol>/);

  // 6) Balanced parentheses in Markdown links
  const linkMd =
    'See [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)), [`api(v2)`](https://example.com/ref_(v2)), and [Doc](/docs/page_(1).html).';
  const linkHtml = renderMarkdownLite(linkMd);
  assert.match(linkHtml, /href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)"/);
  assert.match(linkHtml, /href="https:\/\/example\.com\/ref_\(v2\)"/);
  assert.match(linkHtml, /href="\/docs\/page_\(1\)\.html"/);

  // Regression from 911c696: bold wrapping inline code spans
  const boldCodeHtml = renderInlineMarkdown('**Title (`/cmd`)** and **`/waf`**');
  assert.match(boldCodeHtml, /<strong>Title \(<code class="ac-inline-code">\/cmd<\/code>\)<\/strong>/);
  assert.match(boldCodeHtml, /<strong><code class="ac-inline-code">\/waf<\/code><\/strong>/);
});

// ============================================================================
// 4. P1-1: Schedule Result Seed Card & Long User Message Collapsing
// ============================================================================

test('4. Schedule result seed detection, neutral card rendering, and follow-up payload limits', () => {
  // Structured meta.seedKind === 'schedule_result'
  const structuredMsg = {
    id: 'msg_seed_1',
    senderType: 'user',
    content: [
      '以下是定时任务「**每日全网巡检**」的无人值守执行结果，请完整阅读并记住上下文：',
      '',
      '- **执行时间**：2026-12-14 09:00 (Asia/Shanghai)',
      '- **执行状态**：已完成',
      '',
      '### 完整执行结果报告',
      '',
      '##### 巡检概览',
      '全部 12 个节点健康，无告警。',
    ].join('\n'),
    meta: {
      seedKind: 'schedule_result',
      scheduleRunId: 'run_42',
      taskName: '每日全网巡检',
      timeStr: '2026-12-14 09:00',
      statusLabel: '已完成',
      modelStr: 'gemini-4',
    },
  };

  const parsedStructured = parseScheduleResultSeedMessage(structuredMsg);
  assert.ok(parsedStructured);
  assert.equal(parsedStructured.taskName, '每日全网巡检');
  assert.equal(parsedStructured.timeStr, '2026-12-14 09:00');
  assert.equal(parsedStructured.statusLabel, '已完成');

  const collapsedCardHtml = renderScheduleResultSeedCardHtml(structuredMsg, { isExpanded: false });
  assert.match(collapsedCardHtml, /class="ac-sched-seed-card "/);
  assert.match(collapsedCardHtml, /data-seed-msg-id="msg_seed_1"/);
  assert.match(collapsedCardHtml, /📋 定时任务执行结果/);
  assert.match(collapsedCardHtml, /每日全网巡检/);
  assert.match(collapsedCardHtml, /data-toggle-long-msg="msg_seed_1"/);
  assert.match(collapsedCardHtml, /展开完整报告 ▼/);
  assert.match(collapsedCardHtml, /class="ac-sched-seed-preview"/);
  assert.ok(!/class="ac-sched-seed-body/.test(collapsedCardHtml));

  const expandedCardHtml = renderScheduleResultSeedCardHtml(structuredMsg, { isExpanded: true });
  assert.match(expandedCardHtml, /class="ac-sched-seed-card is-expanded"/);
  assert.match(expandedCardHtml, /收起报告 ▲/);
  assert.match(expandedCardHtml, /class="ac-sched-seed-body ac-md"/);
  assert.match(expandedCardHtml, /<h6 class="ac-md-h ac-md-h5">巡检概览<\/h6>/);

  // Legacy text fallback (no meta.seedKind)
  const legacyMsg = {
    id: 'msg_seed_legacy',
    senderType: 'user',
    content: [
      '以下是定时任务「**安全证书巡检**」的无人值守执行结果，请完整阅读：',
      '- **执行时间**：2026-12-10 08:00 (Asia/Shanghai)',
      '- **执行状态**：成功',
      '',
      '### 完整执行结果报告',
      '',
      '所有证书有效期 > 30 天。',
    ].join('\n'),
  };
  const parsedLegacy = parseScheduleResultSeedMessage(legacyMsg);
  assert.ok(parsedLegacy, 'Legacy schedule seed text should be detected');
  assert.equal(parsedLegacy.taskName, '安全证书巡检');
  assert.equal(parsedLegacy.timeStr, '2026-12-10 08:00');
  assert.equal(parsedLegacy.statusLabel, '成功');
  const legacyHtml = renderScheduleResultSeedCardHtml(legacyMsg, { isExpanded: false });
  assert.match(legacyHtml, /class="ac-sched-seed-card /);
  assert.match(legacyHtml, /安全证书巡检/);

  // Regular user message must NOT be misclassified as schedule seed
  const normalUserMsg = { id: 'msg_u1', senderType: 'user', content: '帮我查一下今天的日志' };
  assert.equal(parseScheduleResultSeedMessage(normalUserMsg), null);
  assert.equal(renderScheduleResultSeedCardHtml(normalUserMsg), '');

  // Verify startNewSessionFromScheduleRun upgrades (32000 budget, <= 19000 clamp, meta payload)
  const followStart = agentChatSource.indexOf('async function startNewSessionFromScheduleRun');
  const followEnd = agentChatSource.indexOf('async function fetchSchedules', followStart);
  const followCode = agentChatSource.slice(followStart, followEnd);
  assert.match(followCode, /contextBudgetTokens:\s*32000/);
  assert.match(followCode, /SEED_MAX_CHARS\s*=\s*19000/);
  assert.match(followCode, /seedKind:\s*'schedule_result'/);

  // Verify bubble class & default-collapsed long user message (> 1200 chars or > 24 lines)
  assert.match(agentChatSource, /isSchedSeedMsg \? ' ac-bubble-seed-card' : ''/);
  assert.match(agentChatSource, /isUser \? charLen > 1200 \|\| lineCount > 24 : charLen > 850 \|\| lineCount >= 14/);
  assert.match(agentChatSource, /const expandedLongMsgIds = new Set\(\);/);
});

// ============================================================================
// 5. P1-3, P1-4, IME Debounce Verification
// ============================================================================

test('5. Esc priority, per-room draft persistence, non-destructive slash commands, and IME search debounce', () => {
  // onMissionModalKeydown Esc guard
  const escStart = agentChatSource.indexOf('const onMissionModalKeydown = (e) => {');
  const escEnd = agentChatSource.indexOf("document.addEventListener('click', onDocClick);", escStart);
  const escCode = agentChatSource.slice(escStart, escEnd);
  assert.match(escCode, /mentionOpen \|\|[\s\S]*?skillMenuOpen \|\|[\s\S]*?btwOpen \|\|[\s\S]*?sessionPopOpen/);
  assert.match(escCode, /\.ac-sched-modal-backdrop/);
  assert.match(escCode, /\.ac-mp-pop/);

  // Per-room draft store backed by sessionStorage
  assert.match(agentChatSource, /const ROOM_DRAFTS_STORAGE_KEY = 'kuro_ac_room_drafts_v1';/);
  assert.match(agentChatSource, /const roomDraftsById = new Map\(\);/);
  assert.match(agentChatSource, /saveCurrentRoomComposerDraft\(prevRoomId\)/);
  assert.match(agentChatSource, /restoreRoomComposerDraft\(targetRoomId\)/);

  // Non-destructive /subagent and /btw
  const skillChoiceStart = agentChatSource.indexOf('function applySkillChoice(skillId)');
  const skillChoiceEnd = agentChatSource.indexOf('function bindSkillPopEvents', skillChoiceStart);
  const skillChoiceCode = agentChatSource.slice(skillChoiceStart, skillChoiceEnd);
  assert.ok(!/comp\.textContent = '\/subagent '/.test(skillChoiceCode), 'Must not destructively overwrite /subagent draft');
  assert.ok(!/comp\.textContent = '\/btw '/.test(skillChoiceCode), 'Must not destructively overwrite /btw draft');
  assert.match(skillChoiceCode, /applyNonDestructivePrefixCommand\('\/subagent'\)/);
  assert.match(skillChoiceCode, /applyNonDestructivePrefixCommand\('\/btw'\)/);

  // Skill & Role search IME + 150ms debounce
  const skillSearchStart = agentChatSource.indexOf("const skillSearchEl = hostEl.querySelector('#acSkillSearchInput');");
  const skillSearchBlock = agentChatSource.slice(skillSearchStart, skillSearchStart + 700);
  assert.match(skillSearchBlock, /if \(e\.isComposing \|\| isImeComposing\) return;/);
  assert.match(skillSearchBlock, /addEventListener\('compositionend'/);
  assert.match(skillSearchBlock, /150\);/);

  const roleSearchStart = agentChatSource.indexOf("const roleSearchEl = hostEl.querySelector('#acRoleSearchInput');");
  const roleSearchBlock = agentChatSource.slice(roleSearchStart, roleSearchStart + 700);
  assert.match(roleSearchBlock, /if \(e\.isComposing \|\| isImeComposing\) return;/);
  assert.match(roleSearchBlock, /addEventListener\('compositionend'/);
  assert.match(roleSearchBlock, /150\);/);
});
