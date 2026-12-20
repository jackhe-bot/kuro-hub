import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createApp } from '../server/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function findHeadlessBrowserBinary() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function formatLocalIso(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ============================================================================
// 1. Static Contract & SVG Hygiene Verification
// ============================================================================

test('Notes redesign static contracts: dedicated stylesheet, SVG explicit dimensions, legacy clutter removed', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert.match(indexHtml, /\/styles\/notes\.css/, 'index.html must load /styles/notes.css');

  const notesCssPath = path.join(ROOT, 'public/styles/notes.css');
  assert.ok(fs.existsSync(notesCssPath), 'public/styles/notes.css must exist');
  const notesCss = fs.readFileSync(notesCssPath, 'utf8');
  for (const selector of [
    '.fn-layout',
    '.fn-rail-panel',
    '.fn-hm-grid',
    '.fn-composer-card',
    '.fn-masonry-grid',
    '.fn-timeline-stream',
    '.fn-card-actions',
    '.fn-load-more-btn',
    '[data-theme="dark"]',
    '@media (prefers-reduced-motion: reduce)',
  ]) {
    assert.ok(notesCss.includes(selector), `notes.css must define ${selector}`);
  }

  const notesJs = fs.readFileSync(path.join(ROOT, 'public/js/views/notes.js'), 'utf8');
  assert.doesNotMatch(notesJs, /from ['"]\.\.\/pagination\.js['"]/, 'notes.js must remove clunky pagination.js');
  assert.doesNotMatch(notesJs, /ps-right-compose-tab|btnOpenNoteComposerTab/, 'notes.js must remove duplicate floating right-edge tab');
  assert.doesNotMatch(notesJs, /ps-note-card-foot/, 'notes.js must remove permanent bottom card footer bar');

  // Verify EVERY inline <svg> in notes.js has explicit width and height attributes
  const svgTags = notesJs.match(/<svg\b[^>]*>/gi) || [];
  assert.ok(svgTags.length >= 10, `Expected inline SVG icons in notes.js, found ${svgTags.length}`);
  for (const tag of svgTags) {
    assert.match(tag, /\bwidth="\d+"/, `Inline SVG missing explicit width: ${tag}`);
    assert.match(tag, /\bheight="\d+"/, `Inline SVG missing explicit height: ${tag}`);
  }
});

// ============================================================================
// 2. Real Headless Edge/Chromium CDP End-to-End Verification (1440x900)
// ============================================================================

async function runNotesCdpFlow(baseUrl, { username, password, targetDateIso }) {
  const bin = findHeadlessBrowserBinary();
  assert.ok(bin, 'Expected Edge or Chrome binary for headless browser verification');

  const debugPort = 9422 + Math.floor(Math.random() * 400);
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-redesign-cdp-'));
  const proc = spawn(
    bin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${tmpProfile}`,
      `${baseUrl}/`,
    ],
    { stdio: 'ignore' }
  );

  try {
    let wsUrl = '';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try {
        const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (resp.ok) {
          const pages = await resp.json();
          const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
          if (page) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // wait for CDP startup
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, 'Failed to connect to headless browser CDP endpoint');

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let msgId = 0;
    const consoleErrors = [];
    const pageErrors = [];

    ws.addEventListener('message', (ev) => {
      const data = JSON.parse(String(ev.data));
      if (data.method === 'Runtime.consoleAPICalled' && data.params?.type === 'error') {
        consoleErrors.push(
          (data.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        );
      }
      if (data.method === 'Runtime.exceptionThrown') {
        pageErrors.push(data.params?.exceptionDetails?.exception?.description || data.params?.exceptionDetails?.text || 'exception');
      }
    });

    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++msgId;
        const onMsg = (ev) => {
          const data = JSON.parse(String(ev.data));
          if (data.id !== id) return;
          ws.removeEventListener('message', onMsg);
          if (data.error) reject(new Error(data.error.message || JSON.stringify(data.error)));
          else resolve(data.result);
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await sendCdp('Runtime.enable');
    await sendCdp('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Wait for page load
    const readyDeadline = Date.now() + 12000;
    while (Date.now() < readyDeadline) {
      const res = await sendCdp('Runtime.evaluate', {
        expression: 'document.readyState === "complete" && Boolean(document.getElementById("appRoot"))',
        returnByValue: true,
      });
      if (res?.result?.value === true) break;
      await new Promise((r) => setTimeout(r, 120));
    }

    const evalRes = await sendCdp('Runtime.evaluate', {
      expression: `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFor = async (fn, timeout = 8000) => {
          const end = Date.now() + timeout;
          while (Date.now() < end) {
            const val = fn();
            if (val) return val;
            await sleep(60);
          }
          return null;
        };

        // 1. Authenticate session directly via real API & navigate to #/notes
        const loginRes = await fetch('/api/auth/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: ${JSON.stringify(username)}, password: ${JSON.stringify(password)} }),
        });
        if (!loginRes.ok) throw new Error('Login failed: ' + loginRes.status);

        // Reload cleanly into #/notes so full app shell + motion.js + notes.css render identically to real user
        location.hash = '#/notes';
        location.reload();
        return { reloaded: true };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (evalRes.exceptionDetails) {
      throw new Error(`Login eval error: ${evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text}`);
    }

    // Wait for #fnNotesLayout and cards to render after reload
    const waitNotesDeadline = Date.now() + 15000;
    while (Date.now() < waitNotesDeadline) {
      const check = await sendCdp('Runtime.evaluate', {
        expression: 'Boolean(document.getElementById("fnNotesLayout") && document.querySelectorAll(".fn-card").length > 0)',
        returnByValue: true,
      });
      if (check?.result?.value === true) break;
      await new Promise((r) => setTimeout(r, 120));
    }

    const inspectRes = await sendCdp('Runtime.evaluate', {
      expression: `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitFrames = (n = 4) => new Promise((resolve) => {
          let left = n;
          const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
          requestAnimationFrame(step);
        });
        const waitFor = async (fn, timeout = 6000) => {
          const end = Date.now() + timeout;
          while (Date.now() < end) {
            const v = fn();
            if (v) return v;
            await sleep(50);
          }
          return null;
        };

        await waitFrames(6);

        // --- Initial Masonry & Left Rail Assertions ---
        const kpiNotes = document.getElementById('fnKpiNotes')?.textContent?.trim();
        const kpiDays = Number(document.getElementById('fnKpiDays')?.textContent?.trim() || 0);
        const kpiTags = Number(document.getElementById('fnKpiTags')?.textContent?.trim() || 0);
        const hmCells = document.querySelectorAll('.fn-hm-cell').length;
        const hmActiveCells = document.querySelectorAll('.fn-hm-cell[data-hm-level="1"], .fn-hm-cell[data-hm-level="2"], .fn-hm-cell[data-hm-level="3"], .fn-hm-cell[data-hm-level="4"]').length;
        const railTags = Array.from(document.querySelectorAll('#fnTagsList [data-rail-tag]')).map((b) => b.getAttribute('data-rail-tag'));
        const hasExportMd = Boolean(document.getElementById('btnExportNotesMd'));
        const hasExportJson = Boolean(document.getElementById('btnExportNotesJson'));
        const statusSegHasSlider = document.getElementById('fnStatusSeg')?.classList.contains('hn-has-slider') || false;
        const viewSegHasSlider = document.getElementById('fnViewModeSeg')?.classList.contains('hn-has-slider') || false;

        const masonryGrid = document.getElementById('fnMasonryGrid');
        const masonryCols = document.querySelectorAll('.fn-masonry-col').length;
        const initialCardCount = document.querySelectorAll('.fn-card').length;
        const feedRect = document.getElementById('fnFeedContainer').getBoundingClientRect();
        const firstCard = document.querySelector('.fn-card');
        const firstCardRect = firstCard.getBoundingClientRect();
        const firstActions = firstCard.querySelector('.fn-card-actions');
        const actionsRestOpacity = firstActions ? getComputedStyle(firstActions).opacity : '';
        const legacyFootCount = document.querySelectorAll('.ps-note-card-foot').length;
        const legacyRightTabCount = document.querySelectorAll('.ps-right-compose-tab, #btnOpenNoteComposerTab').length;
        const legacyPagerCount = document.querySelectorAll('.list-pager').length;
        const clampedCount = document.querySelectorAll('.fn-card-body-wrap.is-clamped').length;

        // --- Load More Pagination ---
        const loadMoreBtnTextBefore = document.getElementById('btnFnLoadMore')?.textContent?.trim() || '';
        document.getElementById('btnFnLoadMore')?.click();
        await waitFor(() => document.querySelectorAll('.fn-card').length === 27);
        const cardCountAfterLoadMore = document.querySelectorAll('.fn-card').length;

        // --- Quick-Capture Composer Ctrl+Enter ---
        const composerBody = document.getElementById('fnComposerBody');
        composerBody.focus();
        composerBody.value = '通过快捷框 Ctrl+Enter 保存的新灵感 #即时记录';
        composerBody.dispatchEvent(new Event('input', { bubbles: true }));
        composerBody.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
        await waitFor(() => document.getElementById('fnKpiNotes')?.textContent?.trim() === '28');
        await waitFrames(4);
        const afterCreate = {
          kpiNotes: document.getElementById('fnKpiNotes')?.textContent?.trim(),
          composerCleared: composerBody.value === '',
          firstCardText: document.querySelector('.fn-card')?.textContent || '',
          hasNewTagInRail: Boolean(document.querySelector('#fnTagsList [data-rail-tag="即时记录"]')),
        };

        // --- View Mode Switch to Timeline (max-width <= 760px) ---
        document.querySelector('#fnViewModeSeg [data-view-mode="timeline"]').click();
        await waitFrames(4);
        const timelineEl = document.getElementById('fnTimelineStream');
        const timelineRect = timelineEl ? timelineEl.getBoundingClientRect() : null;
        const timelineSliderTransform = document.querySelector('#fnViewModeSeg .hn-seg-slider')?.style.transform || '';

        // Switch back to masonry for remaining tests
        document.querySelector('#fnViewModeSeg [data-view-mode="masonry"]').click();
        await waitFrames(3);

        // --- Heatmap Date Filter ---
        const targetDate = ${JSON.stringify(targetDateIso)};
        const hmBtn = document.querySelector('.fn-hm-cell[data-hm-date="' + targetDate + '"]');
        hmBtn?.click();
        await waitFor(() => Boolean(document.getElementById('btnFnRailClearDate')));
        await sleep(120);
        const afterDateFilterCount = document.querySelectorAll('.fn-card').length;
        const activeDateChipText = document.getElementById('btnFnRailClearDate')?.textContent?.trim() || '';
        document.getElementById('btnFnRailClearDate')?.click();
        await waitFor(() => !document.getElementById('btnFnRailClearDate'));
        await sleep(120);

        // --- #Tag Filter ---
        const tagBtn = document.querySelector('#fnTagsList [data-rail-tag="收录"]');
        tagBtn?.click();
        await waitFor(() => Boolean(document.querySelector('[data-clear-filter="tag"]')));
        await sleep(120);
        const afterTagFilterCount = document.querySelectorAll('.fn-card').length;
        const tagFilterChipText = document.querySelector('[data-clear-filter="tag"]')?.textContent?.trim() || '';
        document.querySelector('[data-clear-filter="tag"]')?.click();
        await waitFor(() => !document.querySelector('[data-clear-filter="tag"]'));

        // --- IME-Safe Search Focus Preservation ---
        const searchEl = document.getElementById('fnNotesSearch');
        searchEl.focus();
        searchEl.value = '即时记录';
        searchEl.dispatchEvent(new Event('input', { bubbles: true }));
        await waitFor(() => document.getElementById('fnMatchedCount')?.textContent?.includes('共 1 条'));
        const searchKeptFocus = document.activeElement?.id === 'fnNotesSearch';
        const searchMatchedCount = document.querySelectorAll('.fn-card').length;

        // --- Dark Mode Parity ---
        document.documentElement.setAttribute('data-theme', 'dark');
        await waitFrames(2);
        const darkCardBg = getComputedStyle(document.querySelector('.fn-card')).backgroundColor;

        return {
          kpiNotes,
          kpiDays,
          kpiTags,
          hmCells,
          hmActiveCells,
          railTags,
          hasExportMd,
          hasExportJson,
          statusSegHasSlider,
          viewSegHasSlider,
          hasMasonryGrid: Boolean(masonryGrid),
          masonryCols,
          initialCardCount,
          feedWidth: Math.round(feedRect.width),
          firstCardWidth: Math.round(firstCardRect.width),
          actionsRestOpacity,
          legacyFootCount,
          legacyRightTabCount,
          legacyPagerCount,
          clampedCount,
          loadMoreBtnTextBefore,
          cardCountAfterLoadMore,
          afterCreate,
          timelineWidth: timelineRect ? Math.round(timelineRect.width) : 0,
          timelineSliderTransform,
          afterDateFilterCount,
          activeDateChipText,
          afterTagFilterCount,
          tagFilterChipText,
          searchKeptFocus,
          searchMatchedCount,
          darkCardBg,
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });

    ws.close();

    if (inspectRes.exceptionDetails) {
      throw new Error(`Inspection exception: ${inspectRes.exceptionDetails.exception?.description || inspectRes.exceptionDetails.text}`);
    }

    return {
      report: inspectRes.result?.value,
      consoleErrors,
      pageErrors,
    };
  } finally {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(tmpProfile, { recursive: true, force: true });
    } catch {
      // ignore temp lock
    }
  }
}

test('Real Headless Browser CDP: Blinko/flomo Notes layout, 16-week heatmap, Ctrl+Enter composer, masonry/timeline toggle, load more & filters', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-notes-redesign-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    webDistDir: '',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Seed 27 active notes across several dates + 1 archived note directly via real API
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'TestPassword123!' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const now = new Date();
    const threeDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3, 10, 30, 0);
    const tenDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 10, 14, 0, 0);
    const targetDateIso = formatLocalIso(threeDaysAgo);

    const postNote = async (payload) => {
      const r = await fetch(`${baseUrl}/api/personal/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 201);
      return (await r.json()).note;
    };

    // 2 notes on targetDateIso with #收录
    for (let i = 0; i < 2; i++) {
      await postNote({
        title: `收录摘抄 ${i + 1}`,
        body: `今天摘录了一段精炼的文字 #收录 #灵感`,
        occurredAt: new Date(threeDaysAgo.getTime() + i * 60000).toISOString(),
        location: '书房',
      });
    }

    // 1 long note to test masonry clamping
    await postNote({
      title: '超长架构复盘笔记',
      body: Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 段：关于苹果液态玻璃卡片排版、瀑布流密度控制与动效阻尼参数的详细记录。`).join('\n\n') + '\n\n#架构',
      occurredAt: new Date(now.getTime() - 2 * 3600 * 1000).toISOString(),
    });

    // 24 more notes on tenDaysAgo so total active = 27 (> BATCH_SIZE 24)
    for (let i = 0; i < 24; i++) {
      await postNote({
        title: i % 3 === 0 ? `随想 ${i + 1}` : '',
        body: `简短的一句话随手记录 #灵感 条目 ${i + 1}`,
        occurredAt: new Date(tenDaysAgo.getTime() + i * 60000).toISOString(),
      });
    }

    // 1 archived note
    const archNote = await postNote({
      title: '已归档旧笔记',
      body: '这条已经归档 #归档',
      occurredAt: tenDaysAgo.toISOString(),
    });
    const archRes = await fetch(`${baseUrl}/api/personal/notes/${encodeURIComponent(archNote.id)}/archive`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(archRes.status, 200);

    const { report, consoleErrors, pageErrors } = await runNotesCdpFlow(baseUrl, {
      username: 'admin',
      password: 'TestPassword123!',
      targetDateIso,
    });

    assert.deepEqual(pageErrors, [], `Expected zero uncaught page errors, got: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Expected zero console errors, got: ${consoleErrors.join('; ')}`);

    // Left rail KPI + 16-week heatmap + status .ios-seg + tags + export
    assert.equal(report.kpiNotes, '27');
    assert.ok(report.kpiDays >= 3, `Expected >= 3 active days, got ${report.kpiDays}`);
    assert.ok(report.kpiTags >= 3, `Expected >= 3 tags, got ${report.kpiTags}`);
    assert.equal(report.hmCells, 112, 'Expected 16*7 = 112 heatmap tiles');
    assert.ok(report.hmActiveCells >= 3, `Expected >= 3 lit heatmap squares, got ${report.hmActiveCells}`);
    assert.ok(report.railTags.includes('收录'), 'Expected #收录 in rail tags');
    assert.ok(report.railTags.includes('灵感'), 'Expected #灵感 in rail tags');
    assert.equal(report.hasExportMd, true);
    assert.equal(report.hasExportJson, true);
    assert.equal(report.statusSegHasSlider, true, 'Status .ios-seg must get motion.js sliding pill');
    assert.equal(report.viewSegHasSlider, true, 'View mode .ios-seg must get motion.js sliding pill');

    // Masonry default view (compact multi-column cards, hover-reveal actions, zero legacy clutter)
    assert.equal(report.hasMasonryGrid, true);
    assert.ok(report.masonryCols >= 2, `Expected >= 2 masonry columns on 1440px viewport, got ${report.masonryCols}`);
    assert.ok(
      report.firstCardWidth < report.feedWidth * 0.55 && report.firstCardWidth < 560,
      `Masonry card width (${report.firstCardWidth}px) must be compact vs feed width (${report.feedWidth}px)`
    );
    assert.equal(report.actionsRestOpacity, '0', 'Hover-reveal .fn-card-actions must be hidden (opacity: 0) at rest');
    assert.equal(report.legacyFootCount, 0, 'Must have ZERO legacy permanent bottom .ps-note-card-foot bars');
    assert.equal(report.legacyRightTabCount, 0, 'Must have ZERO duplicate right-edge floating tab');
    assert.equal(report.legacyPagerCount, 0, 'Must have ZERO clunky 10/20/50 pager');
    assert.ok(report.clampedCount >= 1, 'Long note in masonry mode must be clamped with expand button');

    // Load More pagination
    assert.equal(report.initialCardCount, 24);
    assert.match(report.loadMoreBtnTextBefore, /加载更多.*剩余 3 条/);
    assert.equal(report.cardCountAfterLoadMore, 27);

    // Quick-Capture Composer Ctrl+Enter
    assert.equal(report.afterCreate.kpiNotes, '28');
    assert.equal(report.afterCreate.composerCleared, true);
    assert.match(report.afterCreate.firstCardText, /通过快捷框 Ctrl\+Enter 保存的新灵感/);
    assert.equal(report.afterCreate.hasNewTagInRail, true);

    // Timeline view centered max-width <= 760px
    assert.ok(report.timelineWidth > 300 && report.timelineWidth <= 760, `Expected centered timeline width <= 760px, got ${report.timelineWidth}px`);
    assert.ok(report.timelineSliderTransform.includes('translate3d'), 'View switcher pill must slide via translate3d');

    // Heatmap date click filter
    assert.equal(report.afterDateFilterCount, 2, 'Clicking heatmap tile must filter to exact 2 notes on that date');
    assert.ok(report.activeDateChipText.includes(targetDateIso));

    // #Tag click filter
    assert.equal(report.afterTagFilterCount, 2, 'Clicking #收录 must filter to exact 2 notes');
    assert.ok(report.tagFilterChipText.includes('#收录'));

    // IME-safe search
    assert.equal(report.searchKeptFocus, true, 'Search input must never lose focus while typing');
    assert.equal(report.searchMatchedCount, 1);

    // Dark theme parity
    assert.notEqual(report.darkCardBg, 'rgb(255, 255, 255)', 'Dark theme card must use dark surface token');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
